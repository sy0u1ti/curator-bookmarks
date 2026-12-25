import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { formatError } from '../../options/t19-browser-harness.mjs'
import {
  CHROMIUM_FALLBACK_ENV_KEY,
  EGO_LITE_ENV_KEY,
  cleanupIsolatedRunDir,
  createExclusiveIsolatedDir,
  createIsolatedRunId,
  launchIsolatedExtensionContext
} from '../../testing/isolated-browser.mjs'
import { assertOnlyPlannedLeak, captureError, evaluateInServiceWorker, withReminderSession } from './reminder-dialog-browser-harness.mjs'

// Simulated CI flags only ever reach the in-memory launcher below; no browser process starts in this file.
const SIMULATED_CI_ENV = { GITHUB_ACTIONS: 'true', [CHROMIUM_FALLBACK_ENV_KEY]: '1' }
const LOCAL_URL = 'http://127.0.0.1:4321/local-check'
const repoRoot = process.cwd()

function createMemoryLauncher({ close = async () => {}, serviceWorkers, waitForEvent } = {}) {
  const launches = []
  const state = { launches, routeHandler: null, runDir: '', closeCount: 0 }
  const worker = {
    url: () => 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/sw.js',
    on() {},
    evaluate: async () => ({ installed: true, errors: [] })
  }
  state.launcher = {
    async launchPersistentContext(profileDir, options) {
      launches.push(options)
      state.runDir = path.dirname(profileDir)
      return {
        setDefaultTimeout() {},
        browser: () => null,
        pages: () => [],
        serviceWorkers: serviceWorkers ?? (() => [worker]),
        waitForEvent,
        on() {},
        async route(_pattern, handler) { state.routeHandler = handler },
        async newPage() { return { goto: (url) => fetch(url), async close() {} } },
        close: () => {
          state.closeCount += 1
          return close(state)
        }
      }
    }
  }
  return state
}

async function withMemorySession(memory, fn, log = () => {}, { beforeRoutes, onBeforeCleanup = null } = {}) {
  const distDir = await createExclusiveIsolatedDir(repoRoot, createIsolatedRunId('rd-dist'))
  try {
    await writeFile(path.join(distDir, 'manifest.json'), '{}')
    await withReminderSession(fn, {
      beforeRoutes,
      launchOverrides: {
        distDir, env: SIMULATED_CI_ENV, platform: 'linux', fileExists: () => false,
        chromiumLauncher: memory.launcher, enableNetLog: false, onBeforeCleanup, log
      }
    })
  } finally {
    await cleanupIsolatedRunDir(distDir)
  }
}

const localRoute = (settle) => ({ request: () => ({ url: () => LOCAL_URL }), continue: settle, abort: settle })

test('T08a harness: the CI fallback contract launches bundled Chromium and logs its reason and probed paths', async () => {
  const memory = createMemoryLauncher()
  const logs = []
  let extensionId = ''
  await withMemorySession(memory, async (session) => {
    extensionId = session.extensionId
    assert.equal(session.browser.engine, 'chromium-fallback')
  }, (line) => logs.push(line))
  assert.equal(memory.launches.length, 1)
  assert.equal(memory.launches[0].channel, 'chromium')
  assert.equal(memory.launches[0].executablePath, undefined)
  assert.equal(extensionId, 'abcdefghijklmnopabcdefghijklmnop')
  assert.equal(logs.length, 1)
  assert.match(logs[0], /Ego Lite executable not found in standard paths; falling back to Playwright bundled Chromium in GitHub Actions/)
  assert.match(logs[0], /Probed paths: .*ego-lite/)
  assert.equal(existsSync(memory.runDir), false)
})

test('T08a harness: without both CI flags a missing Ego Lite never falls back to Chromium', async () => {
  const distDir = await createExclusiveIsolatedDir(repoRoot, createIsolatedRunId('rd-dist'))
  try {
    await writeFile(path.join(distDir, 'manifest.json'), '{}')
    for (const env of [{}, { GITHUB_ACTIONS: 'true' }, { [CHROMIUM_FALLBACK_ENV_KEY]: '1' }, { ...SIMULATED_CI_ENV, [EGO_LITE_ENV_KEY]: repoRoot }]) {
      const memory = createMemoryLauncher()
      const runId = createIsolatedRunId('rd')
      await assert.rejects(
        launchIsolatedExtensionContext({
          rootDir: repoRoot, distDir, runId, env, platform: 'linux', chromiumLauncher: memory.launcher,
          ...(env[EGO_LITE_ENV_KEY] ? {} : { fileExists: () => false })
        }),
        /Ego Lite executable not found|Invalid EGO_LITE_EXECUTABLE: executable file not found/
      )
      assert.deepEqual(memory.launches, [])
      assert.equal(existsSync(path.join(repoRoot, '.tmp-test', runId)), false, 'validation must precede the run directory')
    }
  } finally {
    await cleanupIsolatedRunDir(distDir)
  }
})

test('T08a harness: an exclusive run directory refuses reuse', async () => {
  const runId = createIsolatedRunId('rd-excl')
  const created = await createExclusiveIsolatedDir(repoRoot, runId)
  try {
    await assert.rejects(() => createExclusiveIsolatedDir(repoRoot, runId), /Refusing to reuse existing isolated directory/)
  } finally {
    await cleanupIsolatedRunDir(created)
  }
  assert.equal(existsSync(created), false)
})

test('T08a harness: primary and cleanup failures stay separate, and the run directory is removed', async () => {
  const memory = createMemoryLauncher({ close: async () => { throw new Error('simulated-close-failure') } })
  const primary = new Error('simulated-primary-failure')
  const error = await captureError(() => withMemorySession(memory, async () => { throw primary }))
  assert.ok(error instanceof AggregateError)
  assert.equal(error.errors.length, 2)
  assert.equal(error.errors[0], primary)
  assert.equal(formatError(error.errors[1]), 'browser cleanup: context close: simulated-close-failure')
  assert.notEqual(memory.runDir, '')
  assert.equal(existsSync(memory.runDir), false)
})

test('T08a harness: a startup probe that fails still closes the browser once, audits it and removes its directory', async () => {
  const waitFailure = new Error('simulated-worker-wait-failure')
  const evaluateFailure = new Error('simulated-worker-evaluate-failure')
  const failingStarts = [
    {
      primary: waitFailure,
      serviceWorkers: () => [],
      waitForEvent: async (event, options) => {
        assert.deepEqual([event, options], ['serviceworker', { timeout: 15_000 }])
        throw waitFailure
      }
    },
    {
      primary: evaluateFailure,
      serviceWorkers: () => [{ evaluate: async () => { throw evaluateFailure } }]
    }
  ]
  for (const { primary, ...start } of failingStarts) {
    for (const closeFails of [false, true]) {
      const memory = createMemoryLauncher({
        ...start,
        close: async () => { if (closeFails) throw new Error('simulated-close-failure') }
      })
      let audits = 0
      let ran = false
      const error = await captureError(() => withMemorySession(memory, async () => { ran = true }, undefined, {
        beforeRoutes: (context) => evaluateInServiceWorker(context, () => true),
        onBeforeCleanup: async () => { audits += 1 }
      }))
      assert.deepEqual([memory.closeCount, audits, ran, memory.routeHandler], [1, 1, false, null])
      assert.equal(existsSync(memory.runDir), false)
      if (closeFails) {
        assert.ok(error instanceof AggregateError)
        assert.equal(error.errors.length, 2)
        assert.equal(error.errors[0], primary)
        assert.match(formatError(error.errors[1]), /context close: simulated-close-failure/)
      } else {
        assert.equal(error, primary)
      }
    }
  }
})

test('T08a harness: the startup probe runs before any route is attached', async () => {
  const memory = createMemoryLauncher()
  let routeDuringProbe = 'not run'
  await withMemorySession(memory, async () => {}, undefined, {
    beforeRoutes: async (context) => {
      await evaluateInServiceWorker(context, () => true)
      routeDuringProbe = memory.routeHandler
    }
  })
  assert.equal(routeDuringProbe, null)
  assert.equal(typeof memory.routeHandler, 'function')
})

test('T08a harness: only a closed target excuses a route that fails during shutdown', async () => {
  const runWith = (message) => {
    const memory = createMemoryLauncher({
      // The handler is started here but deliberately not awaited, so close() cannot hide a missing drain.
      close: async (state) => { void state.routeHandler(localRoute(async () => { throw new Error(message) })) }
    })
    return captureError(() => withMemorySession(memory, async () => {}))
  }
  for (const message of ['Target page, context or browser has been closed', 'Target closed', 'Session closed']) {
    assert.equal(await runWith(`route.continue: ${message}`), null, message)
  }
  for (const message of ['Route is already handled!', 'Request is already handled!', 'unexpected-protocol-error']) {
    const error = await runWith(`route.continue: ${message}`)
    assert.equal(formatError(error),
      `Unexpected runtime/console/SW error(s) (1):\nroute.continue failed for ${LOCAL_URL}: route.continue: ${message}`)
  }
})

test('T08a harness: the verdict waits for route calls that settle after the browser has closed', async () => {
  for (const [url, method] of [[LOCAL_URL, 'continue'], ['https://late-leak-t08a.invalid/x', 'abort']]) {
    let rejectRoute = null
    let markClosed = null
    const closed = new Promise((resolve) => { markClosed = resolve })
    const memory = createMemoryLauncher({ close: async () => { markClosed() } })
    let settled = false
    const pending = captureError(() => withMemorySession(memory, async () => {
      const wait = () => new Promise((_resolve, reject) => { rejectRoute = reject })
      void memory.routeHandler({ ...localRoute(wait), request: () => ({ url: () => url }) })
    })).then((error) => { settled = true; return error })
    await closed
    // Loopback servers close within a few loop turns; the session must still be waiting for the route.
    for (let turn = 0; turn < 200; turn += 1) await new Promise((resolve) => setImmediate(resolve))
    assert.equal(settled, false, `${method} is still in flight`)
    rejectRoute(new Error('late-shutdown-error'))
    assert.match(formatError(await pending), new RegExp(`route\\.${method} failed for .*: late-shutdown-error`))
  }
})

test('T08a harness: a planned leak never hides a failed assertion, a cleanup failure or another target', () => {
  const outbound = (...urls) => new Error(`Unexpected outbound request(s) (${urls.length}): ${urls.join(', ')}`)
  const runtime = (...lines) => new Error(`Unexpected runtime/console/SW error(s) (${lines.length}):\n${lines.join('\n')}`)
  const join = (...errors) => new AggregateError(errors, errors.map(formatError).join('\n'))
  const planned = { outbound: ['https://a.test/'] }
  assertOnlyPlannedLeak(outbound('https://a.test/'), planned)
  assertOnlyPlannedLeak(join(outbound('https://a.test/'), runtime('console.error: blocked')), { ...planned, runtime: [/blocked/] })
  const succeeded = captureAssertion(() => assert.equal(false, true, 'the request succeeded'))
  for (const error of [
    null,
    succeeded,
    join(outbound('https://a.test/'), succeeded),
    join(outbound('https://a.test/'), new Error('Cleanup failed: browser cleanup: boom')),
    join(outbound('https://a.test/'), runtime('pageerror: boom')),
    outbound('https://a.test/', 'https://b.test/'),
    outbound('https://b.test/')
  ]) {
    assert.throws(() => assertOnlyPlannedLeak(error, planned), assert.AssertionError)
  }
  const withRuntime = { ...planned, runtime: [/blocked/] }
  assert.throws(() => assertOnlyPlannedLeak(outbound('https://a.test/'), withRuntime), assert.AssertionError)
  assert.throws(() => assertOnlyPlannedLeak(join(outbound('https://a.test/'), runtime('blocked', 'boom')), withRuntime), assert.AssertionError)
})

function captureAssertion(run) {
  try {
    run()
  } catch (error) {
    return error
  }
  return null
}
