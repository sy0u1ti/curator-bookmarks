import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runVerify } from './verify.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TMP_TEST_ROOT = path.join(REPO_ROOT, '.tmp-test')
const REPO_KNIP_CONFIG_PATH = path.join(REPO_ROOT, 'knip.json')
const REPO_KNIP_SCRIPT = path.resolve(
  path.dirname(createRequire(import.meta.url).resolve('knip')),
  '..',
  'bin',
  'knip.js'
)

const ALLOWED_ENTRY_GLOBS = new Set([
  'scripts/*.verify.test.mjs',
  'src/**/*.verify.test.mjs',
  'src/**/*.verify.browser.test.mjs'
])

const REQUIRED_EXACT_ENTRIES = [
  'vite.config.ts',
  'src/service-worker/service-worker.ts!',
  'src/popup/main.tsx!',
  'src/options/main.tsx!',
  'src/newtab/main.tsx!',
  'src/sidepanel/main.tsx!',
  'src/archive/main.tsx!',
  'scripts/verify.mjs',
  'scripts/verify-real-run.mjs'
]

const REQUIRED_EXACT_IGNORES = [
  'src/vendor/**',
  '.cindy-worktrees/**',
  '.tmp-test/**',
  'dist/**'
]

function hasGlobMeta(pattern) {
  return /[*?[\]{}]/.test(pattern)
}

function assertStrictKnipConfig(config) {
  assert.equal(
    config.includeEntryExports,
    true,
    'knip.json must enable includeEntryExports: true'
  )

  const entries = Array.isArray(config.entry) ? config.entry : []
  const seenGlobs = new Set()
  for (const rawEntry of entries) {
    assert.equal(typeof rawEntry, 'string', 'knip.json entry items must be strings')
    const normalized = rawEntry.replace(/!$/, '')
    if (hasGlobMeta(normalized)) {
      assert.ok(
        ALLOWED_ENTRY_GLOBS.has(normalized),
        `knip.json entry contains disallowed glob wildcard "${rawEntry}"`
      )
      seenGlobs.add(normalized)
    }
  }

  for (const requiredGlob of ALLOWED_ENTRY_GLOBS) {
    assert.ok(
      seenGlobs.has(requiredGlob),
      `knip.json entry must include exact verify test glob "${requiredGlob}"`
    )
  }

  for (const requiredEntry of REQUIRED_EXACT_ENTRIES) {
    assert.ok(
      entries.includes(requiredEntry),
      `knip.json entry must explicitly list "${requiredEntry}"`
    )
  }

  const ignores = Array.isArray(config.ignore) ? config.ignore : []
  assert.deepEqual(
    [...ignores].sort(),
    [...REQUIRED_EXACT_IGNORES].sort(),
    'knip.json ignore must match the exact 4 allowed directories without extra exemptions'
  )
}

function spawnCaptured(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.on('error', reject)
    child.on('close', (code, signal) => {
      resolve({ code: signal ? 1 : (code ?? 1), signal: signal ?? null, stdout, stderr })
    })
  })
}

async function withIsolatedFixtureWorkspace(callback) {
  await mkdir(TMP_TEST_ROOT, { recursive: true })
  const fixtureRoot = await mkdtemp(path.join(TMP_TEST_ROOT, 'check-unused-fixture-'))
  let testError = null
  let cleanupError = null
  let outcome
  try {
    outcome = await callback(fixtureRoot)
  } catch (error) {
    testError = error
  } finally {
    try {
      await rm(fixtureRoot, { recursive: true, force: true })
    } catch (error) {
      cleanupError = error
    }
  }
  if (testError && cleanupError) {
    throw new AggregateError([testError, cleanupError], 'Fixture test and cleanup both failed')
  }
  if (testError) throw testError
  if (cleanupError) throw cleanupError
  return outcome
}

async function writeFixtureFile(rootDir, segments, content) {
  const target = path.join(rootDir, ...segments)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, content, 'utf8')
  return target
}

async function writeRealConfigFixtureRepo(fixtureRoot) {
  const rawKnipConfig = await readFile(REPO_KNIP_CONFIG_PATH, 'utf8')
  const parsedConfig = JSON.parse(rawKnipConfig)

  await writeFixtureFile(fixtureRoot, ['knip.json'], rawKnipConfig)
  await writeFixtureFile(
    fixtureRoot,
    ['package.json'],
    JSON.stringify({
      name: 'curator-unused-real-config-fixture',
      private: true,
      type: 'module',
      scripts: {
        verify: 'node scripts/verify.mjs',
        'test:verify-concurrency': 'node scripts/verify-concurrent-worktrees.mjs',
        'test:worker-size': 'node scripts/check-worker-size.mjs',
        'bench:ai-folders': 'node scripts/bench-ai-folders.mjs'
      }
    })
  )
  await writeFixtureFile(
    fixtureRoot,
    ['tsconfig.json'],
    JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'bundler',
        jsx: 'react-jsx',
        strict: true,
        noEmit: true
      },
      include: ['src'],
      exclude: ['.cindy-worktrees']
    })
  )

  const entries = Array.isArray(parsedConfig.entry) ? parsedConfig.entry : []
  for (const rawEntry of entries) {
    const cleanPath = String(rawEntry).replace(/!$/, '')
    if (hasGlobMeta(cleanPath)) continue
    await writeFixtureFile(fixtureRoot, cleanPath.split('/'), "console.log('entry')\n")
  }

  await writeFixtureFile(
    fixtureRoot,
    ['src', 'shared', 'used-helper.ts'],
    'export function usedHelper(value: number) {\n  return value + 1\n}\n'
  )
  await writeFixtureFile(
    fixtureRoot,
    ['src', 'options', 'main.tsx'],
    "import { usedHelper } from '../shared/used-helper.js'\nconsole.log(usedHelper(1))\n"
  )
  await writeFixtureFile(
    fixtureRoot,
    ['scripts', 'verify.mjs'],
    'export function runVerify() {\n  return true\n}\n'
  )
  await writeFixtureFile(
    fixtureRoot,
    ['scripts', 'verify.verify.test.mjs'],
    "import { runVerify } from './verify.mjs'\nconsole.log(runVerify())\n"
  )
  await writeFixtureFile(
    fixtureRoot,
    ['src', 'service-worker', 'alarm-scheduling.verify.test.mjs'],
    "console.log('verify unit ok')\n"
  )
  await writeFixtureFile(
    fixtureRoot,
    ['src', 'shared', 'sample.verify.browser.test.mjs'],
    "console.log('verify browser ok')\n"
  )
}

async function runMechanicalKnipViaVerify(fixtureRoot) {
  let knipInvocations = 0
  let knipOutput = ''
  const result = await runVerify({
    rootDir: fixtureRoot,
    log: () => {},
    exec: async (command, args, options) => {
      if (args.at(-1) === 'build') {
        await writeFixtureFile(
          fixtureRoot,
          ['dist', 'manifest.json'],
          JSON.stringify({ manifest_version: 3, name: 'Curator', version: '1.0.0' })
        )
        return { code: 0, signal: null }
      }
      if (command === process.execPath && path.basename(args[0] ?? '') === 'knip.js') {
        assert.equal(options.shell, false, 'knip must be invoked without a shell')
        knipInvocations += 1
        const captured = await spawnCaptured(command, args, options)
        knipOutput += `${captured.stdout}\n${captured.stderr}`
        return { code: captured.code, signal: captured.signal }
      }
      return { code: 0, signal: null }
    }
  })
  return { result, knipInvocations, knipOutput }
}

test('repo knip.json enforces includeEntryExports, exact glob allowlist, and exact ignore list', async () => {
  const realConfig = JSON.parse(await readFile(REPO_KNIP_CONFIG_PATH, 'utf8'))
  assertStrictKnipConfig(realConfig)
})

test('strict knip.json validation rejects broad wildcards, relaxed ignore, or missing includeEntryExports', async () => {
  const realConfig = JSON.parse(await readFile(REPO_KNIP_CONFIG_PATH, 'utf8'))
  assertStrictKnipConfig(realConfig)

  for (const badGlob of [
    'scripts/*.mjs',
    'scripts/*',
    'scripts/**',
    'src/**/*',
    'src/**/*.verify*.test.mjs'
  ]) {
    assert.throws(
      () => assertStrictKnipConfig({ ...realConfig, entry: [...realConfig.entry, badGlob] }),
      /disallowed glob wildcard/,
      `assertStrictKnipConfig must reject "${badGlob}"`
    )
  }

  assert.throws(
    () => assertStrictKnipConfig({ ...realConfig, ignore: [...realConfig.ignore, 'src/dead/**'] }),
    /exact 4 allowed directories/
  )

  assert.throws(
    () => assertStrictKnipConfig({ ...realConfig, includeEntryExports: false }),
    /includeEntryExports: true/
  )
})

test('mechanical-rules fails non-zero when src contains an orphan file using real knip.json', async () => {
  await withIsolatedFixtureWorkspace(async (fixtureRoot) => {
    await writeRealConfigFixtureRepo(fixtureRoot)
    await writeFixtureFile(fixtureRoot, ['src', 'orphan.ts'], 'export const deadFileValue = 1\n')

    const { result, knipInvocations, knipOutput } = await runMechanicalKnipViaVerify(fixtureRoot)
    assert.equal(knipInvocations, 1, 'verify mechanical-rules stage must run knip')
    assert.equal(result.ok, false)
    assert.notEqual(result.exitCode, 0)
    assert.equal(result.failedStage, 'mechanical-rules')
    assert.match(knipOutput, /src\/orphan\.ts/)
  })
})

test('mechanical-rules fails non-zero when a normal src module contains an unused export using real knip.json', async () => {
  await withIsolatedFixtureWorkspace(async (fixtureRoot) => {
    await writeRealConfigFixtureRepo(fixtureRoot)
    await writeFixtureFile(
      fixtureRoot,
      ['src', 'shared', 'used-helper.ts'],
      [
        'export function usedHelper(value: number) {',
        '  return value + 1',
        '}',
        'export const deadExportedSymbol = 42',
        ''
      ].join('\n')
    )

    const { result, knipInvocations, knipOutput } = await runMechanicalKnipViaVerify(fixtureRoot)
    assert.equal(knipInvocations, 1, 'verify mechanical-rules stage must run knip')
    assert.equal(result.ok, false)
    assert.notEqual(result.exitCode, 0)
    assert.equal(result.failedStage, 'mechanical-rules')
    assert.match(knipOutput, /deadExportedSymbol/)
  })
})

test('mechanical-rules fails non-zero when entry file src/options/main.tsx contains an unused export using real knip.json', async () => {
  await withIsolatedFixtureWorkspace(async (fixtureRoot) => {
    await writeRealConfigFixtureRepo(fixtureRoot)
    await writeFixtureFile(
      fixtureRoot,
      ['src', 'options', 'main.tsx'],
      [
        "import { usedHelper } from '../shared/used-helper.js'",
        'console.log(usedHelper(1))',
        'export const deadOptionsEntryExport = 1',
        ''
      ].join('\n')
    )

    const { result, knipInvocations, knipOutput } = await runMechanicalKnipViaVerify(fixtureRoot)
    assert.equal(knipInvocations, 1, 'verify mechanical-rules stage must run knip')
    assert.equal(result.ok, false)
    assert.notEqual(result.exitCode, 0)
    assert.equal(result.failedStage, 'mechanical-rules')
    assert.match(knipOutput, /deadOptionsEntryExport/)
  })
})

test('mechanical-rules fails non-zero when entry file scripts/verify.mjs contains an unused export using real knip.json', async () => {
  await withIsolatedFixtureWorkspace(async (fixtureRoot) => {
    await writeRealConfigFixtureRepo(fixtureRoot)
    await writeFixtureFile(
      fixtureRoot,
      ['scripts', 'verify.mjs'],
      [
        'export function runVerify() {',
        '  return true',
        '}',
        'export const deadVerifyEntryExport = 1',
        ''
      ].join('\n')
    )

    const { result, knipInvocations, knipOutput } = await runMechanicalKnipViaVerify(fixtureRoot)
    assert.equal(knipInvocations, 1, 'verify mechanical-rules stage must run knip')
    assert.equal(result.ok, false)
    assert.notEqual(result.exitCode, 0)
    assert.equal(result.failedStage, 'mechanical-rules')
    assert.match(knipOutput, /deadVerifyEntryExport/)
  })
})

test('mechanical-rules fails non-zero when scripts contains an orphan script using real knip.json', async () => {
  await withIsolatedFixtureWorkspace(async (fixtureRoot) => {
    await writeRealConfigFixtureRepo(fixtureRoot)
    await writeFixtureFile(
      fixtureRoot,
      ['scripts', 'orphan-script.mjs'],
      "console.log('unused script')\n"
    )

    const { result, knipInvocations, knipOutput } = await runMechanicalKnipViaVerify(fixtureRoot)
    assert.equal(knipInvocations, 1, 'verify mechanical-rules stage must run knip')
    assert.equal(result.ok, false)
    assert.notEqual(result.exitCode, 0)
    assert.equal(result.failedStage, 'mechanical-rules')
    assert.match(knipOutput, /scripts\/orphan-script\.mjs/)
  })
})

test('mechanical-rules passes when orphan files exist only under .cindy-worktrees using real knip.json', async () => {
  await withIsolatedFixtureWorkspace(async (fixtureRoot) => {
    await writeRealConfigFixtureRepo(fixtureRoot)
    await writeFixtureFile(
      fixtureRoot,
      ['.cindy-worktrees', 'other-task', 'src', 'orphan.ts'],
      'export const ignoredOrphan = 1\n'
    )
    await writeFixtureFile(
      fixtureRoot,
      ['.cindy-worktrees', 'other-task', 'scripts', 'orphan.mjs'],
      "console.log('ignored orphan script')\n"
    )

    const { result, knipInvocations, knipOutput } = await runMechanicalKnipViaVerify(fixtureRoot)
    assert.equal(knipInvocations, 1, 'verify mechanical-rules stage must run knip')
    assert.equal(result.ok, true, `Expected clean fixture to pass knip:\n${knipOutput}`)
    assert.equal(result.exitCode, 0)
  })
})

test('clean repository passes knip with zero unused issues', async () => {
  const captured = await spawnCaptured(process.execPath, [REPO_KNIP_SCRIPT], {
    cwd: REPO_ROOT,
    env: process.env
  })
  assert.equal(
    captured.code,
    0,
    `Expected clean repository to pass knip, got exit ${captured.code}:\n${captured.stdout}\n${captured.stderr}`
  )
})
