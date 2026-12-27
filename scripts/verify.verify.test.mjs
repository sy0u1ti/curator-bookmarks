import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  ISOLATED_BUILD_ENV,
  assertIsolatedBuildManifest,
  discoverScriptVerifyTests,
  discoverVerifyTests,
  resolveNpmCommand,
  runCommand,
  runLocalVerify,
  runStages,
  runVerify,
  toPosixRelative
} from './verify.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TMP_TEST_ROOT = path.join(REPO_ROOT, '.tmp-test')

async function withFixtureWorkspace(callback) {
  await mkdir(TMP_TEST_ROOT, { recursive: true })
  const fixtureRoot = await mkdtemp(path.join(TMP_TEST_ROOT, 'verify-fixture-'))
  try {
    return await callback(fixtureRoot)
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true })
  }
}

async function writeFixtureFile(rootDir, segments, content) {
  const target = path.join(rootDir, ...segments)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, content, 'utf8')
  return target
}

async function writeCleanManifest(rootDir, extra = {}) {
  return writeFixtureFile(
    rootDir,
    ['dist', 'manifest.json'],
    JSON.stringify({ manifest_version: 3, name: 'Curator', version: '1.0.0', ...extra })
  )
}

test('runStages stops immediately on non-zero exit code and propagates it', async () => {
  for (const failingIndex of [0, 2, 5]) {
    const called = []
    const expectedCode = failingIndex + 2
    const stages = Array.from({ length: 6 }, (_, index) => ({
      name: `stage-${index + 1}`,
      async run() {
        called.push(index)
        return index === failingIndex ? expectedCode : 0
      }
    }))

    const result = await runStages(stages, { log: () => {} })
    assert.equal(result.ok, false)
    assert.equal(result.exitCode, expectedCode)
    assert.equal(result.failedStage, `stage-${failingIndex + 1}`)
    assert.deepEqual(
      called,
      Array.from({ length: failingIndex + 1 }, (_, index) => index)
    )
  }
})

test('runVerify runs all 6 stages in strict order and skips lint duplicate typecheck', async () => {
  await withFixtureWorkspace(async (fixtureRoot) => {
    await mkdir(path.join(fixtureRoot, 'src'), { recursive: true })
    await mkdir(path.join(fixtureRoot, 'scripts'), { recursive: true })
    const invocations = []
    const logs = []

    const result = await runVerify({
      rootDir: fixtureRoot,
      env: {
        ...process.env,
        EGO_LITE_EXECUTABLE: '/custom/ego-lite',
        CURATOR_ALLOW_CHROMIUM_FALLBACK: '1'
      },
      log: (line) => logs.push(line),
      exec: async (command, args, options) => {
        invocations.push({ command, args, cwd: options.cwd, env: options.env })
        if (args.at(-1) === 'build') await writeCleanManifest(fixtureRoot)
        return { code: 0, signal: null }
      }
    })

    assert.equal(result.ok, true)
    assert.equal(result.exitCode, 0)
    assert.deepEqual(result.executedStages, [
      'format-and-lint',
      'typecheck',
      'build',
      'test',
      'real-run',
      'mechanical-rules'
    ])
    assert.ok(
      logs.includes(
        '[verify] format: skipped (N/A — no formatter configured; LF enforced via .gitattributes)'
      )
    )
    assert.equal(invocations.length, 12)
    assert.equal(
      toPosixRelative(fixtureRoot, invocations[0].args[0]),
      'src/styles/corners.test.mjs'
    )
    assert.equal(
      toPosixRelative(fixtureRoot, invocations[1].args[0]),
      'src/styles/design-contracts.test.mjs'
    )
    assert.equal(
      toPosixRelative(fixtureRoot, invocations[2].args[0]),
      'src/ui/motion/continuity-contracts.test.mjs'
    )
    assert.deepEqual(invocations[3].args.slice(-2), ['run', 'typecheck'])
    assert.deepEqual(invocations[4].args.slice(-2), ['run', 'build'])
    assert.deepEqual(invocations[5].args.slice(-2), ['run', 'test:core'])
    assert.deepEqual(invocations[6].args.slice(-2), ['run', 'test:search'])
    assert.equal(logs.filter((line) => line.startsWith('[verify] stage time:')).length, 6)
    assert.ok(logs.some((line) => /^\[verify\] total time: \d+ms$/.test(line)))
    assert.equal(
      toPosixRelative(fixtureRoot, invocations[7].args[0]),
      'scripts/verify-real-run.mjs'
    )
    assert.equal(invocations[7].env.CURATOR_HEADLESS, '1')
    assert.equal(invocations[7].env.EGO_LITE_EXECUTABLE, '/custom/ego-lite')
    assert.equal(invocations[7].env.CURATOR_ALLOW_CHROMIUM_FALLBACK, '1')
    assert.equal(
      toPosixRelative(fixtureRoot, invocations[8].args[0]),
      'scripts/check-worker-size.mjs'
    )
    assert.equal(
      toPosixRelative(fixtureRoot, invocations[9].args[0]),
      'scripts/check-file-lines.mjs'
    )
    assert.deepEqual(invocations[9].args.slice(1), ['--verify-base'])
    assert.ok(invocations[10].args.includes('--noUnusedLocals'))
    assert.ok(invocations[10].args.includes('--noUnusedParameters'))
    assert.equal(path.basename(invocations[11].args[0]), 'knip.js')
  })
})

test('default verification uses the visible local gate and requires a space before starting', async () => {
  const { scripts } = JSON.parse(await readFile(path.join(REPO_ROOT, 'package.json'), 'utf8'))
  assert.equal(scripts.verify, scripts['verify:local'])
  assert.equal(scripts.verify, 'node scripts/verify.mjs --local')
  assert.equal(scripts['verify:isolated'], 'node scripts/verify.mjs --isolated')
})

test('visible local verification uses only the requested Ego space, never the standalone browser suites', async () => {
  await withFixtureWorkspace(async (rootDir) => {
    await writeFixtureFile(rootDir, ['scripts', 'verify-real-run.verify.test.mjs'], '')
    await writeFixtureFile(rootDir, ['src', 'unit.verify.test.mjs'], '')
    await writeFixtureFile(rootDir, ['src', 'full.verify.browser.test.mjs'], '')
    const calls = []
    const logs = []
    const options = {
      rootDir,
      log: (line) => logs.push(line),
      exec: async (command, args) => {
        if (args.at(-1) === 'build') await writeCleanManifest(rootDir)
        calls.push(args)
        return { code: 0 }
      }
    }
    await assert.rejects(runLocalVerify(options), /--space/)
    assert.equal(calls.length, 0)
    const local = await runLocalVerify({ ...options, space: 3 })
    assert.equal(local.ok, true)
    assert.ok(logs.some((line) => line.includes('not full verify')))
    assert.ok(logs.some((line) => line.includes('verify:isolated') && line.includes('1 isolated browser files')))
    assert.ok(calls.some(([file]) => file.endsWith('unit.verify.test.mjs')))
    assert.ok(calls.some(([file]) => file.endsWith('check-worker-size.mjs')))
    assert.deepEqual(calls.filter(([file]) => file.endsWith('extension-bookmark-management-browser.test.mjs')), [
      [path.join(rootDir, 'src', 'extension-bookmark-management-browser.test.mjs'), '--space', '3', '--temporary-output']
    ])
    const isolated = ['verify-real-run.verify.test.mjs', 'full.verify.browser.test.mjs', 'verify-real-run.mjs']
    for (const name of isolated) assert.equal(calls.some(([file]) => file.endsWith(name)), false)
    calls.length = 0
    const full = await runVerify(options)
    assert.equal(full.ok, true)
    for (const name of isolated) assert.equal(calls.filter(([file]) => file.endsWith(name)).length, 1)
  })
})

test('an unavailable or user-controlled space fails before the build or QA installation', async () => {
  await withFixtureWorkspace(async (rootDir) => {
    await mkdir(path.join(rootDir, 'src'))
    for (const unavailableAt of [1, 2]) {
      let checks = 0
      const commands = []
      const result = await runLocalVerify({
        rootDir,
        space: 37,
        log: () => {},
        exec: async (_command, args) => {
          commands.push(args)
          if (args[0] === 'nodejs') {
            assert.match(args[2], /listTaskSpaces/)
            assert.match(args[2], /37/)
            assert.match(args[2], /ownership/)
            if (++checks === unavailableAt) return { code: 5 }
          }
          if (args.at(-1) === 'build') await writeCleanManifest(rootDir)
          return { code: 0 }
        }
      })
      assert.equal(result.exitCode, 5)
      assert.equal(checks, unavailableAt)
      assert.equal(commands[0][0], 'nodejs')
      assert.equal(commands.at(-1)[0], 'nodejs')
      assert.equal(commands.some(([file]) => file.endsWith('extension-bookmark-management-browser.test.mjs')), false)
      if (unavailableAt === 1) assert.equal(commands.length, 1)
    }
  })
})

test('core, search and independent gate suites overlap but finish before browser work', async () => {
  await withFixtureWorkspace(async (rootDir) => {
    await writeFixtureFile(rootDir, ['scripts', 'rules.verify.test.mjs'], '')
    await writeFixtureFile(rootDir, ['src', 'full.verify.browser.test.mjs'], '')
    const running = new Set()
    let overlap = 0
    const result = await runVerify({
      rootDir,
      testWorkers: 3,
      log: () => {},
      exec: async (_command, args) => {
        if (args.at(-1) === 'build') await writeCleanManifest(rootDir)
        const name = path.basename(args.at(-1))
        if (['test:core', 'test:search', 'rules.verify.test.mjs'].includes(name)) {
          running.add(name)
          overlap = Math.max(overlap, running.size)
          await new Promise((resolve) => setImmediate(resolve))
          running.delete(name)
        }
        if (name === 'full.verify.browser.test.mjs') assert.equal(running.size, 0)
        return { code: 0 }
      }
    })
    assert.equal(result.ok, true)
    assert.equal(overlap, 3)
  })
})

test('parallel browser tests stop assigning work on failure and drain in-flight cleanup', async () => {
  await withFixtureWorkspace(async (fixtureRoot) => {
    const names = ['first', 'second', 'third'].map((name) => name + '.verify.browser.test.mjs')
    for (const name of names) await writeFixtureFile(fixtureRoot, ['src', name], '')
    for (const failLaunch of [false, true]) {
      const started = []
      const logs = []
      let drained = false
      const execution = runVerify({
        rootDir: fixtureRoot,
        browserWorkers: 2,
        log: (line) => logs.push(line),
        exec: async (_command, args) => {
          if (args.at(-1) === 'build') await writeCleanManifest(fixtureRoot)
          if (!args[0].endsWith('.verify.browser.test.mjs')) return { code: 0 }
          started.push(path.basename(args[0]))
          if (started.length === 1) {
            await new Promise((resolve) => setImmediate(resolve))
            assert.equal(started.length, 2)
            drained = true
            return { code: 0 }
          }
          if (failLaunch) throw new Error('browser launch failed')
          return { code: 7 }
        }
      })
      if (failLaunch) {
        await assert.rejects(execution, /browser launch failed/)
      } else {
        const result = await execution
        assert.equal(result.failedStage, 'test')
        assert.equal(result.exitCode, 7)
      }
      assert.deepEqual(started, names.slice(0, 2))
      assert.equal(drained, true)
      assert.ok(logs.some((line) => line.startsWith('[verify] total time:')))
      assert.ok(logs.some((line) => line.includes('second.verify.browser.test.mjs') && line.includes('failed')))
    }
  })
})

test('runVerify aborts mechanical-rules when real-run stage fails', async () => {
  await withFixtureWorkspace(async (fixtureRoot) => {
    await mkdir(path.join(fixtureRoot, 'src'), { recursive: true })
    await mkdir(path.join(fixtureRoot, 'scripts'), { recursive: true })
    const invocations = []

    const result = await runVerify({
      rootDir: fixtureRoot,
      log: () => {},
      exec: async (_command, args) => {
        invocations.push(args)
        if (args.at(-1) === 'build') await writeCleanManifest(fixtureRoot)
        if (toPosixRelative(fixtureRoot, args[0] ?? '') === 'scripts/verify-real-run.mjs') {
          return { code: 4, signal: null }
        }
        return { code: 0, signal: null }
      }
    })

    assert.equal(result.ok, false)
    assert.equal(result.exitCode, 4)
    assert.equal(result.failedStage, 'real-run')
    assert.deepEqual(result.executedStages, [
      'format-and-lint',
      'typecheck',
      'build',
      'test',
      'real-run'
    ])
    assert.equal(invocations.length, 8)
  })
})

test('runVerify aborts remaining stages when a stage command fails', async () => {
  await withFixtureWorkspace(async (fixtureRoot) => {
    await mkdir(path.join(fixtureRoot, 'src'), { recursive: true })
    const seen = []

    const result = await runVerify({
      rootDir: fixtureRoot,
      log: () => {},
      exec: async (_command, args) => {
        seen.push(args.join(' '))
        if (args.includes('typecheck')) return { code: 3, signal: null }
        return { code: 0, signal: null }
      }
    })

    assert.equal(result.ok, false)
    assert.equal(result.exitCode, 3)
    assert.equal(result.failedStage, 'typecheck')
    assert.deepEqual(result.executedStages, ['format-and-lint', 'typecheck'])
    assert.equal(seen.length, 4)
  })
})

test('scanner and verify never scan or execute .cindy-worktrees or skipped directories', async () => {
  await withFixtureWorkspace(async (fixtureRoot) => {
    const sentinelMarker = path.join(fixtureRoot, 'sentinel-executed.flag')
    const sentinelSource = [
      "import { writeFileSync } from 'node:fs'",
      `writeFileSync(${JSON.stringify(sentinelMarker)}, 'ran')`,
      "throw new Error('sentinel must never execute')"
    ].join('\n')

    await writeFixtureFile(
      fixtureRoot,
      ['.cindy-worktrees', '_verify-sentinel', 'bad.verify.test.mjs'],
      sentinelSource
    )
    await writeFixtureFile(
      fixtureRoot,
      ['src', '.cindy-worktrees', '_verify-sentinel', 'bad.verify.test.mjs'],
      sentinelSource
    )
    await writeFixtureFile(
      fixtureRoot,
      ['scripts', '.cindy-worktrees', '_verify-sentinel', 'bad.verify.test.mjs'],
      sentinelSource
    )
    await writeFixtureFile(
      fixtureRoot,
      ['scripts', 'nested', 'ignored.verify.test.mjs'],
      sentinelSource
    )
    for (const skipped of ['node_modules', 'dist', '.git', '.tmp-test', 'vendor']) {
      await writeFixtureFile(
        fixtureRoot,
        ['src', skipped, 'nested', 'ignored.verify.test.mjs'],
        sentinelSource
      )
      await writeFixtureFile(
        fixtureRoot,
        ['src', skipped, 'nested', 'ignored.verify.browser.test.mjs'],
        sentinelSource
      )
    }

    const okMarker = path.join(fixtureRoot, 'ok-ran.flag')
    const okTestPath = await writeFixtureFile(
      fixtureRoot,
      ['src', 'feature', 'ok.verify.test.mjs'],
      [
        "import assert from 'node:assert/strict'",
        "import { writeFileSync } from 'node:fs'",
        'assert.equal(1 + 1, 2)',
        `writeFileSync(${JSON.stringify(okMarker)}, 'ok')`
      ].join('\n')
    )
    const scriptMarker = path.join(fixtureRoot, 'script-ok-ran.flag')
    const scriptTestPath = await writeFixtureFile(
      fixtureRoot,
      ['scripts', 'gate.verify.test.mjs'],
      [
        "import assert from 'node:assert/strict'",
        "import { writeFileSync } from 'node:fs'",
        'assert.equal(2 + 2, 4)',
        `writeFileSync(${JSON.stringify(scriptMarker)}, 'ok')`
      ].join('\n')
    )

    const rootScan = await discoverVerifyTests(fixtureRoot, fixtureRoot)
    assert.deepEqual(
      rootScan.unitTests.map((file) => toPosixRelative(fixtureRoot, file)),
      ['scripts/gate.verify.test.mjs', 'scripts/nested/ignored.verify.test.mjs', 'src/feature/ok.verify.test.mjs']
    )
    assert.deepEqual(rootScan.browserTests, [])

    const scriptsScan = await discoverScriptVerifyTests(path.join(fixtureRoot, 'scripts'), fixtureRoot)
    assert.deepEqual(scriptsScan, [scriptTestPath])

    const srcScan = await discoverVerifyTests(path.join(fixtureRoot, 'src'), fixtureRoot)
    assert.deepEqual(srcScan.unitTests, [okTestPath])
    assert.deepEqual(srcScan.browserTests, [])

    const seenExecArgs = []
    const result = await runVerify({
      rootDir: fixtureRoot,
      log: () => {},
      exec: async (command, args, options) => {
        seenExecArgs.push(...args)
        if (args.at(-1) === 'build') {
          await writeCleanManifest(fixtureRoot)
          return { code: 0, signal: null }
        }
        const target = args[0] ?? ''
        if (
          command === process.execPath &&
          (target.endsWith('.verify.test.mjs') || target.endsWith('.verify.browser.test.mjs'))
        ) {
          return runCommand(command, args, { ...options, stdio: 'pipe' })
        }
        return { code: 0, signal: null }
      }
    })

    assert.equal(result.ok, true)
    assert.equal(result.exitCode, 0)
    assert.equal(existsSync(okMarker), true)
    assert.equal(existsSync(scriptMarker), true)
    assert.equal(existsSync(sentinelMarker), false)
    assert.equal(
      seenExecArgs.some((arg) => {
        const rel = toPosixRelative(fixtureRoot, arg)
        return rel.includes('.cindy-worktrees') || rel.includes('_verify-sentinel')
      }),
      false
    )
  })
})

test('discovery sorts scripts, src unit, and src browser verify tests stably with zero overlap and injects CURATOR_HEADLESS', async () => {
  await withFixtureWorkspace(async (fixtureRoot) => {
    const runOrder = []
    const headlessMarker = path.join(fixtureRoot, 'headless-value.txt')

    await writeFixtureFile(
      fixtureRoot,
      ['scripts', 'z-check.verify.test.mjs'],
      "import assert from 'node:assert/strict'\nassert.equal(3, 3)\n"
    )
    await writeFixtureFile(
      fixtureRoot,
      ['scripts', 'a-check.verify.test.mjs'],
      "import assert from 'node:assert/strict'\nassert.equal(1, 1)\n"
    )
    await writeFixtureFile(
      fixtureRoot,
      ['scripts', 'regular.test.mjs'],
      'throw new Error("skip")\n'
    )
    await writeFixtureFile(
      fixtureRoot,
      ['src', 'z', 'last.verify.test.mjs'],
      "import assert from 'node:assert/strict'\nassert.equal(2, 2)\n"
    )
    await writeFixtureFile(
      fixtureRoot,
      ['src', 'a', 'first.verify.test.mjs'],
      "import assert from 'node:assert/strict'\nassert.equal(1, 1)\n"
    )
    await writeFixtureFile(
      fixtureRoot,
      ['src', 'b', 'second.verify.browser.test.mjs'],
      "import assert from 'node:assert/strict'\nassert.equal(process.env.CURATOR_HEADLESS, '1')\n"
    )
    await writeFixtureFile(
      fixtureRoot,
      ['src', 'a', 'first.verify.browser.test.mjs'],
      [
        "import assert from 'node:assert/strict'",
        "import { writeFileSync } from 'node:fs'",
        "assert.equal(process.env.CURATOR_HEADLESS, '1')",
        `writeFileSync(${JSON.stringify(headlessMarker)}, String(process.env.CURATOR_HEADLESS))`
      ].join('\n')
    )
    await writeFixtureFile(fixtureRoot, ['src', 'a', 'regular.test.mjs'], 'throw new Error("skip")\n')

    const scriptTests = await discoverScriptVerifyTests(path.join(fixtureRoot, 'scripts'), fixtureRoot)
    const { unitTests, browserTests } = await discoverVerifyTests(
      path.join(fixtureRoot, 'src'),
      fixtureRoot
    )
    const scriptRels = scriptTests.map((file) => toPosixRelative(fixtureRoot, file))
    const unitRels = unitTests.map((file) => toPosixRelative(fixtureRoot, file))
    const browserRels = browserTests.map((file) => toPosixRelative(fixtureRoot, file))

    assert.deepEqual(scriptRels, ['scripts/a-check.verify.test.mjs', 'scripts/z-check.verify.test.mjs'])
    assert.deepEqual(unitRels, ['src/a/first.verify.test.mjs', 'src/z/last.verify.test.mjs'])
    assert.deepEqual(browserRels, [
      'src/a/first.verify.browser.test.mjs',
      'src/b/second.verify.browser.test.mjs'
    ])
    const allRels = [...scriptRels, ...unitRels, ...browserRels]
    assert.equal(new Set(allRels).size, allRels.length)

    const discoveredSet = new Set([...scriptTests, ...unitTests, ...browserTests])
    const result = await runVerify({
      rootDir: fixtureRoot,
      testWorkers: 1,
      log: () => {},
      exec: async (command, args, options) => {
        if (args.at(-1) === 'build') {
          await writeCleanManifest(fixtureRoot)
          return { code: 0, signal: null }
        }
        if (command === process.execPath && discoveredSet.has(args[0])) {
          runOrder.push(toPosixRelative(fixtureRoot, args[0]))
          return runCommand(command, args, { ...options, stdio: 'pipe' })
        }
        return { code: 0, signal: null }
      }
    })

    assert.equal(result.ok, true)
    assert.deepEqual(runOrder, [
      'scripts/a-check.verify.test.mjs',
      'scripts/z-check.verify.test.mjs',
      'src/a/first.verify.test.mjs',
      'src/z/last.verify.test.mjs',
      'src/a/first.verify.browser.test.mjs',
      'src/b/second.verify.browser.test.mjs'
    ])
    assert.equal(existsSync(headlessMarker), true)
  })
})

test('a failing *.verify.test.mjs causes verify to fail with non-zero exit code and abort later tests', async () => {
  await withFixtureWorkspace(async (fixtureRoot) => {
    const laterMarker = path.join(fixtureRoot, 'later-ran.flag')
    const failingTest = await writeFixtureFile(
      fixtureRoot,
      ['src', 'a', 'failing.verify.test.mjs'],
      [
        "import assert from 'node:assert/strict'",
        "import { test } from 'node:test'",
        "test('intentional failure', () => { assert.equal(1, 2) })"
      ].join('\n')
    )
    const laterTest = await writeFixtureFile(
      fixtureRoot,
      ['src', 'z', 'later.verify.test.mjs'],
      [
        "import { writeFileSync } from 'node:fs'",
        `writeFileSync(${JSON.stringify(laterMarker)}, 'should-not-run')`
      ].join('\n')
    )

    const discoveredSet = new Set([failingTest, laterTest])
    const result = await runVerify({
      rootDir: fixtureRoot,
      log: () => {},
      exec: async (command, args, options) => {
        if (args.at(-1) === 'build') {
          await writeCleanManifest(fixtureRoot)
          return { code: 0, signal: null }
        }
        if (command === process.execPath && discoveredSet.has(args[0])) {
          return runCommand(command, args, { ...options, stdio: 'pipe' })
        }
        return { code: 0, signal: null }
      }
    })

    assert.equal(result.ok, false)
    assert.notEqual(result.exitCode, 0)
    assert.equal(result.failedStage, 'test')
    assert.deepEqual(result.executedStages, ['format-and-lint', 'typecheck', 'build', 'test'])
    assert.equal(existsSync(laterMarker), false)
  })
})

test('build stage injects isolated env and rejects dist/manifest.json with leaked key', async () => {
  await withFixtureWorkspace(async (fixtureRoot) => {
    await mkdir(path.join(fixtureRoot, 'src'), { recursive: true })
    let capturedBuildEnv = null

    const leakedResult = await runVerify({
      rootDir: fixtureRoot,
      env: {
        ...process.env,
        CURATOR_EXTENSION_PUBLIC_KEY: 'leaked-public-key',
        CURATOR_DEVELOPMENT_EXTENSION_ID: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        CURATOR_GOOGLE_CLIENT_ID: 'leaked.apps.googleusercontent.com',
        CURATOR_GOOGLE_CLIENT_SECRET: 'leaked-secret',
        CURATOR_DROPBOX_CLIENT_ID: 'leakedDropbox'
      },
      log: () => {},
      exec: async (_command, args, options) => {
        if (args.at(-1) === 'build') {
          capturedBuildEnv = options.env
          await writeCleanManifest(fixtureRoot, { key: 'LEAKED_KEY_VALUE' })
        }
        return { code: 0, signal: null }
      }
    })

    assert.ok(capturedBuildEnv)
    for (const [name, expected] of Object.entries(ISOLATED_BUILD_ENV)) {
      assert.equal(capturedBuildEnv[name], expected, `build env ${name} must be isolated`)
    }
    assert.equal(leakedResult.ok, false)
    assert.equal(leakedResult.exitCode, 1)
    assert.equal(leakedResult.failedStage, 'build')
    assert.deepEqual(leakedResult.executedStages, ['format-and-lint', 'typecheck', 'build'])

    await assert.rejects(() => assertIsolatedBuildManifest(fixtureRoot), /must not contain "key"/)
    await writeCleanManifest(fixtureRoot)
    await assert.doesNotReject(() => assertIsolatedBuildManifest(fixtureRoot))
  })
})

test('vite.config.ts ignores local .env.local completely when CURATOR_IGNORE_LOCAL_ENV=1', async () => {
  await withFixtureWorkspace(async (fixtureRoot) => {
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const testPublicKey = publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
    const sentinelValue = 'local-vite-verify-sentinel'
    await writeFixtureFile(
      fixtureRoot,
      ['.env.local'],
      [
        `CURATOR_EXTENSION_PUBLIC_KEY=${testPublicKey}`,
        `VITE_VERIFY_SENTINEL=${sentinelValue}`
      ].join('\n') + '\n'
    )

    const viteEntryUrl = import.meta.resolve('vite')
    const viteConfigPath = path.join(REPO_ROOT, 'vite.config.ts')
    const probeScript = await writeFixtureFile(
      fixtureRoot,
      ['probe-vite-config.mjs'],
      [
        "import fs from 'node:fs'",
        "import { writeFile } from 'node:fs/promises'",
        "import path from 'node:path'",
        'let envLocalReads = 0',
        'const originalReadFileSync = fs.readFileSync',
        'fs.readFileSync = function patchedReadFileSync(filePath, ...rest) {',
        "  if (typeof filePath === 'string' && path.basename(filePath) === '.env.local') envLocalReads += 1",
        '  return originalReadFileSync.call(this, filePath, ...rest)',
        '}',
        `const { resolveConfig } = await import(${JSON.stringify(viteEntryUrl)})`,
        `const resolved = await resolveConfig({ configFile: ${JSON.stringify(viteConfigPath)}, logLevel: 'silent' }, 'build', 'production')`,
        "const crxManifest = resolved.plugins.find((plugin) => plugin.name === 'crx:optionsProvider')?.api?.crx?.options?.manifest",
        'const buildEnvLocalReads = envLocalReads',
        `const devResolved = await resolveConfig({ configFile: ${JSON.stringify(viteConfigPath)}, logLevel: 'silent' }, 'serve', 'development')`,
        'const outputPath = process.argv[2]',
        'await writeFile(outputPath, JSON.stringify({',
        '  envDir: resolved.envDir,',
        '  devEnvDir: devResolved.envDir,',
        "  hasViteSentinel: Object.hasOwn(resolved.env, 'VITE_VERIFY_SENTINEL'),",
        '  viteSentinel: resolved.env.VITE_VERIFY_SENTINEL ?? null,',
        "  hasManifestKey: Boolean(crxManifest && Object.hasOwn(crxManifest, 'key')),",
        '  manifestKey: crxManifest?.key ?? null,',
        '  envLocalReads: buildEnvLocalReads',
        '}), \'utf8\')'
      ].join('\n')
    )

    const cleanEnv = { ...process.env }
    delete cleanEnv.CURATOR_IGNORE_LOCAL_ENV
    delete cleanEnv.CURATOR_EXTENSION_PUBLIC_KEY
    delete cleanEnv.CURATOR_DEVELOPMENT_EXTENSION_ID
    delete cleanEnv.CURATOR_GOOGLE_CLIENT_ID
    delete cleanEnv.CURATOR_GOOGLE_CLIENT_SECRET
    delete cleanEnv.CURATOR_DROPBOX_CLIENT_ID
    delete cleanEnv.VITE_VERIFY_SENTINEL

    const unisolatedOut = path.join(fixtureRoot, 'unisolated.json')
    const unisolatedRun = await runCommand(process.execPath, [probeScript, unisolatedOut], {
      cwd: fixtureRoot,
      env: cleanEnv,
      stdio: 'pipe'
    })
    assert.equal(unisolatedRun.code, 0)
    const unisolated = JSON.parse(await readFile(unisolatedOut, 'utf8'))
    assert.notEqual(unisolated.envDir, false)
    assert.notEqual(unisolated.devEnvDir, false)
    assert.equal(unisolated.hasViteSentinel, true)
    assert.equal(unisolated.viteSentinel, sentinelValue)
    assert.equal(unisolated.hasManifestKey, true)
    assert.equal(unisolated.manifestKey, testPublicKey)
    assert.ok(unisolated.envLocalReads > 0)

    const isolatedOut = path.join(fixtureRoot, 'isolated.json')
    const isolatedRun = await runCommand(process.execPath, [probeScript, isolatedOut], {
      cwd: fixtureRoot,
      env: { ...cleanEnv, CURATOR_IGNORE_LOCAL_ENV: '1' },
      stdio: 'pipe'
    })
    assert.equal(isolatedRun.code, 0)
    const isolated = JSON.parse(await readFile(isolatedOut, 'utf8'))
    assert.equal(isolated.envDir, false)
    assert.equal(isolated.hasViteSentinel, false)
    assert.equal(isolated.viteSentinel, null)
    assert.equal(isolated.hasManifestKey, false)
    assert.equal(isolated.manifestKey, null)
    assert.equal(isolated.envLocalReads, 0)
  })
})

test('resolveNpmCommand resolves npm cross-platform without hardcoded shell prefixes', async () => {
  await withFixtureWorkspace(async (fixtureRoot) => {
    const fakeNpmCli = await writeFixtureFile(fixtureRoot, ['npm-cli.js'], '// stub\n')
    const viaEnv = resolveNpmCommand(
      ['run', 'build'],
      { npm_execpath: fakeNpmCli },
      'win32',
      process.execPath
    )
    assert.deepEqual(viaEnv, {
      command: process.execPath,
      args: [fakeNpmCli, 'run', 'build'],
      shell: false
    })

    const missingExec = path.join(fixtureRoot, 'missing-node', 'node')
    const posixFallback = resolveNpmCommand(['test'], {}, 'linux', missingExec)
    assert.deepEqual(posixFallback, { command: 'npm', args: ['test'], shell: false })

    const winFallback = resolveNpmCommand(['test'], {}, 'win32', missingExec)
    assert.deepEqual(winFallback, { command: 'npm.cmd', args: ['test'], shell: true })
  })
})

async function runMechanicalUnusedFixture(sampleSource) {
  return withFixtureWorkspace(async (fixtureRoot) => {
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
      ['.cindy-worktrees', 'other', 'src', 'ignored.ts'],
      'const ignoredUnused = 1\nexport function ignoredFn(unusedArg: string) { return 0 }\n'
    )
    await writeFixtureFile(fixtureRoot, ['src', 'sample.ts'], sampleSource)

    const runMechanicalExec = async (command, args, options) => {
      if (args.at(-1) === 'build') {
        await writeCleanManifest(fixtureRoot)
        return { code: 0, signal: null }
      }
      if (command === process.execPath && args.includes('--noUnusedLocals')) {
        return runCommand(command, args, { ...options, stdio: 'pipe' })
      }
      return { code: 0, signal: null }
    }

    return runVerify({
      rootDir: fixtureRoot,
      log: () => {},
      exec: runMechanicalExec
    })
  })
}

test('mechanical-rules stage fails non-zero when src contains only an unused local', async () => {
  const result = await runMechanicalUnusedFixture(
    'const unusedLocal = 42\nexport function sample(value: number) { return value + 1 }\n'
  )
  assert.equal(result.ok, false, 'mechanical-rules must fail on an unused local variable')
  assert.notEqual(result.exitCode, 0)
  assert.equal(result.failedStage, 'mechanical-rules')
})

test('mechanical-rules stage fails non-zero when src contains only an unused parameter', async () => {
  const result = await runMechanicalUnusedFixture(
    'export function sample(unusedParam: number) { return 1 }\n'
  )
  assert.equal(result.ok, false, 'mechanical-rules must fail on an unused parameter')
  assert.notEqual(result.exitCode, 0)
  assert.equal(result.failedStage, 'mechanical-rules')
})

test('mechanical-rules stage passes when src is clean even with unused code under .cindy-worktrees', async () => {
  const result = await runMechanicalUnusedFixture(
    'export function sample(value: number) { return value + 1 }\n'
  )
  assert.equal(result.ok, true, 'mechanical-rules must pass when src has no unused locals/parameters')
  assert.equal(result.exitCode, 0)
})
