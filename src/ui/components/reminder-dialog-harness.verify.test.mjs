import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { formatError } from '../../options/t19-browser-harness.mjs'
import {
  CHROMIUM_FALLBACK_ENV_KEY,
  EGO_LITE_ENV_KEY,
  cleanupIsolatedRunDir,
  createExclusiveIsolatedDir,
  createIsolatedRunId,
  launchIsolatedExtensionContext
} from '../../testing/isolated-browser.mjs'
import { createServiceWorkerErrorMonitor } from '../../../scripts/verify-real-run-cdp.mjs'
import { MemoryBrowser, SHUTDOWN_ERROR } from '../../../scripts/verify-real-run-fakes.mjs'
import {
  assertOnlyPlannedLeak,
  captureError,
  evaluateInAllServiceWorkers,
  evaluateInServiceWorker,
  lastTabLeakPrelude,
  probeBeforeContextClose,
  withReminderSession
} from './reminder-dialog-browser-harness.mjs'

// Simulated CI flags only ever reach the in-memory launcher below; no browser process starts in this file.
const SIMULATED_CI_ENV = { GITHUB_ACTIONS: 'true', [CHROMIUM_FALLBACK_ENV_KEY]: '1' }
const LOCAL_URL = 'http://127.0.0.1:4321/local-check'
const repoRoot = process.cwd()

function createMemoryLauncher({ close = async () => {}, serviceWorkers, waitForEvent, browser = null, pages = [] } = {}) {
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
        browser: () => browser,
        pages: () => pages.filter((page) => !page.isClosed()),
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

/** A page whose close() returns before the page is gone, exactly like page.close({ runBeforeUnload: true }). */
class MemoryPage extends EventEmitter {
  closed = false

  constructor(onClosed) {
    super()
    this.onClosed = onClosed
  }

  url() { return 'about:blank' }

  isClosed() { return this.closed }

  waitForEvent(name) { return new Promise((resolve) => this.once(name, resolve)) }

  async close() {
    setImmediate(() => {
      this.closed = true
      this.onClosed()
      this.emit('close', this)
    })
  }
}

const runWithMemoryBrowser = (browser, fn = async () => {}, launcher = {}, onLauncher = () => {}) => {
  const memory = createMemoryLauncher({ browser, close: async () => browser.shutDown(), ...launcher })
  onLauncher(memory)
  return captureError(() => withMemorySession(memory, fn)).then((error) => ({ error, memory }))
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

test('T08a harness: every service worker is stopped before the browser shuts down under its startup work', async () => {
  const browser = new MemoryBrowser(['first-profile', 'second-profile'])
  const { error, memory } = await runWithMemoryBrowser(browser)
  assert.equal(error, null, formatError(error))
  assert.deepEqual([...browser.workers.values()], ['paused', 'paused'])
  assert.equal(memory.closeCount, 1)

  const failure = new Error('simulated-primary-failure')
  const failing = new MemoryBrowser(['only'])
  assert.equal((await runWithMemoryBrowser(failing, async () => { throw failure })).error, failure)
  assert.deepEqual([...failing.workers.values()], ['paused'])
})

test('T08a harness: stopping workers keeps reporting real errors, late workers and workers that will not stop', async () => {
  const prefix = 'Unexpected runtime/console/SW error(s) (1):\n'
  const during = new MemoryBrowser(['boom'], { onPause: (id, self) => { self.throwIn(id, 'real-startup-failure'); return 'paused' } })
  assert.equal(formatError((await runWithMemoryBrowser(during)).error), `${prefix}service-worker exception: Error: real-startup-failure`)

  // The very text of the shutdown race is still an error while the session is running.
  const early = new MemoryBrowser(['early'])
  const earlyRun = await runWithMemoryBrowser(early, async () => early.throwIn('early', SHUTDOWN_ERROR))
  assert.equal(formatError(earlyRun.error), `${prefix}service-worker exception: Error: ${SHUTDOWN_ERROR}`)

  const late = new MemoryBrowser(['first'])
  late.shutDown = () => {
    late.workers.set('late', 'running')
    late.cdp.emit('Target.targetCreated', { targetInfo: late.target('late') })
    setImmediate(() => late.throwIn('late', 'late-worker-failure'))
  }
  assert.equal(formatError((await runWithMemoryBrowser(late)).error), `${prefix}service-worker exception: Error: late-worker-failure`)

  const stubborn = await runWithMemoryBrowser(new MemoryBrowser(['stubborn'], { onPause: () => 'ignored' }))
  assert.match(formatError(stubborn.error), /service-worker suspend failed .*stubborn.*kept running/)
  assert.equal(stubborn.memory.closeCount, 1, 'the browser must still be closed')

  const gone = await runWithMemoryBrowser(new MemoryBrowser(['gone'], { onPause: () => 'destroyed' }))
  assert.equal(gone.error, null, formatError(gone.error))
})

test('T08a harness: only the armed last tab triggers the probe, regardless of the window flag', () => {
  const leakUrl = 'https://onremoved-leak-t08a.invalid/bye'
  for (const isWindowClosing of [false, true]) {
    const requests = []
    let onRemoved
    const worker = {
      chrome: { tabs: { onRemoved: { addListener(listener) { onRemoved = listener } } } },
      fetch: async (url) => { requests.push(url) }
    }
    runInNewContext(lastTabLeakPrelude(leakUrl), worker)
    onRemoved(42, { isWindowClosing: false })
    worker.__lastTabId = 41
    onRemoved(42, { isWindowClosing })
    assert.deepEqual(requests, [])
    assert.throws(() => onRemoved(41, { isWindowClosing }), /onremoved-failure-t08a/)
    assert.deepEqual(requests, [leakUrl])
  }
})

test('T08a harness: a running service worker that fails or leaks while the last pages close is still audited', async () => {
  const leakUrl = 'https://onremoved-leak-t08a.invalid/bye'
  const browser = new MemoryBrowser(['worker'])
  let memory = null
  const page = new MemoryPage(() => {
    browser.undelivered.push((id) => {
      browser.throwIn(id, 'onRemoved-failure')
      void memory.routeHandler({ ...localRoute(async () => {}), request: () => ({ url: () => leakUrl }) })
    })
  })
  const run = await runWithMemoryBrowser(browser, async () => {}, {
    pages: [page],
    close: async (state) => { assert.equal(state, memory); browser.shutDown() }
  }, (created) => { memory = created })
  assert.ok(run.error instanceof AggregateError, 'both failures must be reported')
  assert.deepEqual(run.error.errors.map(formatError), [
    `Unexpected outbound request(s) (1): ${leakUrl}`,
    'Unexpected runtime/console/SW error(s) (1):\nservice-worker exception: Error: onRemoved-failure'
  ])
  assert.equal(page.isClosed(), true)
  assert.deepEqual([...browser.workers.values()], ['paused'], 'the worker must be stopped once the pages are gone')
})

test('property: a service worker that starts at any microtask after the last page closed is stopped without a false alarm', async () => {
  let turns = 0
  for (; ; turns += 1) {
    const browser = new MemoryBrowser(['worker'])
    const { error, memory } = await runWithMemoryBrowser(browser, async () => {}, { pages: [new MemoryPage(() => void browser.startLate('late', turns))] })
    assert.equal(memory.closeCount, 1)
    if (!browser.noticed) break
    assert.equal(error, null, `${turns} microtasks: ${formatError(error)}`)
    assert.deepEqual([...browser.workers], [['worker', 'paused'], ['late', 'paused']], `${turns} microtasks`)
  }
  assert.ok(turns >= 5, `only ${turns} start times were before the last look`)
})

test('T08a harness: a page or a worker that cannot be stopped never keeps the browser open or hides an error', async () => {
  const page = new MemoryPage(() => {})
  page.close = async () => { throw new Error('simulated-page-close-failure') }
  const { error, memory } = await runWithMemoryBrowser(
    new MemoryBrowser(['stubborn'], { onPause: () => 'ignored' }),
    async () => {},
    { pages: [page], close: async () => { throw new Error('simulated-context-close-failure') } }
  )
  assert.equal(memory.closeCount, 1)
  assert.match(formatError(error), /service-worker suspend failed .*stubborn.*kept running/)
  assert.match(formatError(error), /page close: simulated-page-close-failure; context close: simulated-context-close-failure/)
  assert.equal(existsSync(memory.runDir), false)
})

test('T08a harness: a page opened while another one closes is closed and audited before the workers stop', async () => {
  const browser = new MemoryBrowser(['worker'])
  const failing = new MemoryPage(() => {})
  let attempts = 0
  failing.close = async () => { attempts += 1; throw new Error('simulated-page-close-failure') }
  const second = new MemoryPage(() => browser.undelivered.push((id) => browser.throwIn(id, 'second-onRemoved-failure')))
  const pages = [failing, new MemoryPage(() => pages.push(second))]
  let secondClosedFirst = null
  browser.onPause = () => { secondClosedFirst = second.isClosed(); return 'paused' }
  const { error, memory } = await runWithMemoryBrowser(browser, async () => {}, { pages })
  assert.equal(secondClosedFirst, true, 'the second page must be gone before the worker stops')
  assert.match(formatError(error), /service-worker exception: Error: second-onRemoved-failure/)
  assert.match(formatError(error), /page close: simulated-page-close-failure/)
  assert.deepEqual([attempts, memory.closeCount], [1, 1], 'a page that fails to close must not be retried')
})

test('T08a harness: a page opened while the workers are being stopped is reported', async () => {
  const pages = []
  const browser = new MemoryBrowser(['worker'], { onPause: () => { pages.push(new MemoryPage(() => {})); return 'paused' } })
  const { error, memory } = await runWithMemoryBrowser(browser, async () => {}, { pages })
  assert.match(formatError(error), /page opened after the audited page closing: about:blank/)
  assert.equal(memory.closeCount, 1)
})

test('T08a harness: only a closed-target error is excused when a page is already closed', async () => {
  const closeWith = async (message) => {
    const page = new MemoryPage(() => {})
    page.close = async () => { page.closed = true; throw new Error(message) }
    return (await runWithMemoryBrowser(new MemoryBrowser(['worker']), async () => {}, { pages: [page] })).error
  }
  assert.equal(await closeWith('page.close: Target page, context or browser has been closed'), null)
  assert.match(formatError(await closeWith('unrelated-page-close-failure')), /page close: unrelated-page-close-failure/)
})

test('T08a harness: a probe before the context closes never skips the real close or hides an error', async () => {
  for (const [probeFails, closeFails] of [[false, false], [true, false], [false, true], [true, true]]) {
    const probeError = new Error('probe-failure')
    const closeError = new Error('close-failure')
    const calls = []
    const context = { async close(options) { calls.push(options); if (closeFails) throw closeError } }
    probeBeforeContextClose(context, async () => { if (probeFails) throw probeError })
    const error = await captureError(() => context.close('options'))
    assert.deepEqual(calls, ['options'], 'the real close must run exactly once')
    const expected = [...(probeFails ? [probeError] : []), ...(closeFails ? [closeError] : [])]
    assert.deepEqual(error instanceof AggregateError ? error.errors : error === null ? [] : [error], expected)
  }
})

test('T08a harness: a worker that never answers fails within the deadline and is no planned leak', { timeout: 5_000 }, async () => {
  const memory = createMemoryLauncher()
  const silent = { serviceWorkers: () => [{ url: () => 'silent.js', evaluate: () => new Promise(() => {}) }] }
  const error = await captureError(() => withMemorySession(memory, async () => {
    void memory.routeHandler({ ...localRoute(async () => {}), request: () => ({ url: () => 'https://a.test/' }) })
    await evaluateInAllServiceWorkers(silent, () => true, { timeoutMs: 20 })
  }))
  assert.match(formatError(error), /silent\.js.*timed out after 20ms/)
  assert.throws(() => assertOnlyPlannedLeak(error, { outbound: ['https://a.test/'] }), assert.AssertionError)
  assert.equal(memory.closeCount, 1)
})

test('T08a harness: losing the debugging session is not mistaken for a destroyed worker', async () => {
  const losses = {
    detached: (id, self) => self.cdp.emit('Target.detachedFromTarget', { sessionId: `session-${id}`, targetId: id }),
    'connection closed': (_id, self) => self.cdp.emit('close'),
    'protocol error': (id, self) => self.answerWithError(id, 'Session closed')
  }
  for (const [label, lose] of Object.entries(losses)) {
    const browser = new MemoryBrowser(['orphan'], { onPause: (id, self) => { lose(id, self); return 'silent' } })
    const { error, memory } = await runWithMemoryBrowser(browser)
    assert.match(formatError(error), /service-worker suspend failed .*orphan/, label)
    assert.equal(memory.closeCount, 1, label)
    assert.equal(existsSync(memory.runDir), false, label)
  }

  const lostEarlier = new MemoryBrowser(['early-orphan'])
  const early = await runWithMemoryBrowser(lostEarlier, async () => losses.detached('early-orphan', lostEarlier))
  assert.match(formatError(early.error), /service-worker suspend failed .*early-orphan/)

  // Gone from the browser's own target list counts as destroyed even without a targetDestroyed event.
  const vanished = new MemoryBrowser(['vanished'], {
    onPause: (id, self) => { self.workers.delete(id); losses.detached(id, self); return 'silent' }
  })
  assert.equal((await runWithMemoryBrowser(vanished)).error, null)
})

test('T08a harness: stopping workers twice at once is harmless', async () => {
  const browser = new MemoryBrowser(['twice'])
  const errors = []
  const monitor = createServiceWorkerErrorMonitor(errors)
  await monitor.attachBrowserCdp({ browser: () => browser, serviceWorkers: () => [] })
  await Promise.all([monitor.suspendWorkers(), monitor.suspendWorkers()])
  await monitor.suspendWorkers()
  assert.deepEqual([errors, browser.workers.get('twice')], [[], 'paused'])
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
