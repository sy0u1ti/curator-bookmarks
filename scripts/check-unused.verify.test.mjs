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
const REPO_KNIP_SCRIPT = path.resolve(
  path.dirname(createRequire(import.meta.url).resolve('knip')),
  '..',
  'bin',
  'knip.js'
)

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

async function writeCleanFixtureRepo(fixtureRoot) {
  await writeFixtureFile(
    fixtureRoot,
    ['package.json'],
    JSON.stringify({
      name: 'curator-unused-fixture',
      private: true,
      type: 'module',
      scripts: {
        allowed: 'node scripts/allowed.mjs'
      }
    })
  )
  await writeFixtureFile(
    fixtureRoot,
    ['tsconfig.json'],
    JSON.stringify({
      compilerOptions: { target: 'ES2022', module: 'ESNext', strict: true, noEmit: true },
      include: ['src'],
      exclude: ['.cindy-worktrees']
    })
  )
  await writeFixtureFile(
    fixtureRoot,
    ['knip.json'],
    JSON.stringify({
      entry: ['src/main.ts!', 'scripts/*.verify.test.mjs'],
      project: ['src/**/*.{ts,tsx,js,mjs,css}', 'scripts/**/*.{ts,js,mjs}'],
      ignore: ['src/vendor/**', '.cindy-worktrees/**', '.tmp-test/**', 'dist/**']
    })
  )
  await writeFixtureFile(
    fixtureRoot,
    ['src', 'used.ts'],
    'export function usedHelper(value: number) {\n  return value + 1\n}\n'
  )
  await writeFixtureFile(
    fixtureRoot,
    ['src', 'main.ts'],
    "import { usedHelper } from './used.js'\nconsole.log(usedHelper(1))\n"
  )
  await writeFixtureFile(
    fixtureRoot,
    ['scripts', 'allowed.mjs'],
    "console.log('allowed script')\n"
  )
  await writeFixtureFile(
    fixtureRoot,
    ['scripts', 'gate.verify.test.mjs'],
    "console.log('verify test ok')\n"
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

test('repo knip.json uses an exact whitelist without broad scripts/* or src/**/* wildcards', async () => {
  const config = JSON.parse(await readFile(path.join(REPO_ROOT, 'knip.json'), 'utf8'))
  const entries = Array.isArray(config.entry) ? config.entry : []
  const ignores = Array.isArray(config.ignore) ? config.ignore : []
  const forbiddenWildcards = new Set(['scripts/*', 'scripts/**', 'src/*', 'src/**', 'src/**/*'])

  for (const entry of entries) {
    assert.equal(
      forbiddenWildcards.has(entry),
      false,
      `knip.json entry must not use broad wildcard "${entry}"`
    )
  }
  for (const requiredIgnore of ['src/vendor/**', '.cindy-worktrees/**', '.tmp-test/**', 'dist/**']) {
    assert.ok(
      ignores.includes(requiredIgnore),
      `knip.json ignore must include "${requiredIgnore}"`
    )
  }
})

test('mechanical-rules fails non-zero when src contains an orphan file', async () => {
  await withIsolatedFixtureWorkspace(async (fixtureRoot) => {
    await writeCleanFixtureRepo(fixtureRoot)
    await writeFixtureFile(
      fixtureRoot,
      ['src', 'orphan.ts'],
      'export const deadFileValue = 1\n'
    )

    const { result, knipInvocations, knipOutput } = await runMechanicalKnipViaVerify(fixtureRoot)
    assert.equal(knipInvocations, 1, 'verify mechanical-rules stage must run knip')
    assert.equal(result.ok, false)
    assert.notEqual(result.exitCode, 0)
    assert.equal(result.failedStage, 'mechanical-rules')
    assert.match(knipOutput, /src\/orphan\.ts/)
  })
})

test('mechanical-rules fails non-zero when src contains an unused export', async () => {
  await withIsolatedFixtureWorkspace(async (fixtureRoot) => {
    await writeCleanFixtureRepo(fixtureRoot)
    await writeFixtureFile(
      fixtureRoot,
      ['src', 'used.ts'],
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

test('mechanical-rules fails non-zero when scripts contains an orphan script', async () => {
  await withIsolatedFixtureWorkspace(async (fixtureRoot) => {
    await writeCleanFixtureRepo(fixtureRoot)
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

test('mechanical-rules passes when orphan files exist only under .cindy-worktrees', async () => {
  await withIsolatedFixtureWorkspace(async (fixtureRoot) => {
    await writeCleanFixtureRepo(fixtureRoot)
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

    const { result, knipInvocations } = await runMechanicalKnipViaVerify(fixtureRoot)
    assert.equal(knipInvocations, 1, 'verify mechanical-rules stage must run knip')
    assert.equal(result.ok, true)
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
