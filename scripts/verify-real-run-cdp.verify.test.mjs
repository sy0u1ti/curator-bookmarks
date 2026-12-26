import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {
  createServiceWorkerErrorMonitor,
  runVerifyRealRun
} from './verify-real-run.mjs'
import { MemoryBrowser } from './verify-real-run-fakes.mjs'

function createFakeNeverResolvingCdpContext() {
  const emitter = new EventEmitter()
  let closed = false
  const fakeBrowser = {
    once() {},
    newBrowserCDPSession: () => new Promise(() => {})
  }
  const fakeContext = {
    browser: () => fakeBrowser,
    setDefaultTimeout() {},
    pages: () => [],
    serviceWorkers: () => [],
    on(event, handler) {
      emitter.on(event, handler)
    },
    once(event, handler) {
      emitter.once(event, handler)
    },
    off(event, handler) {
      emitter.off(event, handler)
    },
    route: async () => {},
    async close() {
      closed = true
      emitter.emit('close')
    },
    isClosed: () => closed
  }
  return fakeContext
}

test('newBrowserCDPSession hang times out via cdpCommandTimeoutMs, records error, and cleans up in finally', async () => {
  // 1. Direct attachBrowserCdp must reject promptly and record the error.
  const directErrors = []
  const monitor = createServiceWorkerErrorMonitor(directErrors, { cdpCommandTimeoutMs: 120 })
  const directContext = createFakeNeverResolvingCdpContext()

  const directOutcome = await Promise.race([
    monitor
      .attachBrowserCdp(directContext, { isClosing: () => false })
      .then(() => ({ status: 'resolved' }))
      .catch((error) => ({ status: 'rejected', error })),
    new Promise((resolve) => setTimeout(() => resolve({ status: 'hung' }), 1000))
  ])
  assert.equal(directOutcome.status, 'rejected', 'attachBrowserCdp must reject when newBrowserCDPSession hangs')
  assert.match(String(directOutcome.error?.message ?? directOutcome.error), /timed out/i)
  assert.ok(
    directErrors.some((msg) => /newBrowserCDPSession/i.test(msg) && /timed out/i.test(msg)),
    `Expected timeout error recorded in runtimeErrors, got: ${JSON.stringify(directErrors)}`
  )

  // 2. Full runVerifyRealRun must abort promptly on newBrowserCDPSession hang and clean up browser & runDir.
  const runId = `cdp-hang-${Date.now().toString(36)}`
  const runDir = path.join(process.cwd(), '.tmp-test', runId)
  const fakeContext = createFakeNeverResolvingCdpContext()
  const fakeLauncher = {
    async launchPersistentContext() {
      return fakeContext
    }
  }

  const runOutcome = await Promise.race([
    runVerifyRealRun({
      rootDir: process.cwd(),
      runId,
      cdpCommandTimeoutMs: 120,
      chromiumLauncher: fakeLauncher,
      log: () => {}
    })
      .then(() => ({ status: 'resolved' }))
      .catch((error) => ({ status: 'rejected', error })),
    new Promise((resolve) => setTimeout(() => resolve({ status: 'hung' }), 2000))
  ])
  assert.equal(runOutcome.status, 'rejected', 'runVerifyRealRun must reject when newBrowserCDPSession hangs')
  assert.match(String(runOutcome.error?.message ?? runOutcome.error), /newBrowserCDPSession.*timed out/i)
  assert.equal(fakeContext.isClosed(), true, 'Browser context must be closed in finally after CDP session timeout')
  assert.equal(existsSync(runDir), false, 'Isolated runDir must be removed in finally after CDP session timeout')
})

test('Target.targetDestroyed before Target.attachToTarget returns sessionId rejects immediately without waiting for timeout', async () => {
  const cdpErrors = []
  // Large timeout (5s) guarantees that settling within < 400ms proves immediate rejection on targetDestroyed.
  const cdpMonitor = createServiceWorkerErrorMonitor(cdpErrors, { cdpCommandTimeoutMs: 5000 })
  const listeners = new Map()
  const fakeCdp = {
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event).add(handler)
    },
    emit(event, payload) {
      for (const handler of listeners.get(event) ?? []) handler(payload)
    },
    send(method, params) {
      if (method === 'Target.setDiscoverTargets') return Promise.resolve({})
      if (method === 'Target.getTargets') {
        return Promise.resolve({
          targetInfos: [
            {
              targetId: 'sw-pre-session',
              type: 'service_worker',
              url: 'chrome-extension://id/pre-session.js'
            }
          ]
        })
      }
      if (method === 'Target.attachToTarget' && params?.targetId === 'sw-pre-session') {
        setImmediate(() => {
          fakeCdp.emit('Target.targetDestroyed', { targetId: 'sw-pre-session' })
        })
        return new Promise(() => {})
      }
      return Promise.resolve({})
    }
  }
  const fakeContext = {
    browser: () => ({ once: () => {}, newBrowserCDPSession: async () => fakeCdp })
  }

  const startedAt = Date.now()
  const outcome = await Promise.race([
    cdpMonitor.attachBrowserCdp(fakeContext, { isClosing: () => false }).then(() => 'settled'),
    new Promise((resolve) => setTimeout(() => resolve('waited-for-timeout'), 500))
  ])
  const elapsedMs = Date.now() - startedAt

  assert.equal(
    outcome,
    'settled',
    `Expected immediate rejection on Target.targetDestroyed before sessionId, got "${outcome}" after ${elapsedMs}ms`
  )
  assert.ok(
    cdpErrors.some((msg) => msg.includes('Target destroyed (sw-pre-session)')),
    `Expected Target destroyed error recorded, got: ${JSON.stringify(cdpErrors)}`
  )
})

async function suspendMemoryWorkers(browser) {
  const errors = []
  const monitor = createServiceWorkerErrorMonitor(errors)
  await monitor.attachBrowserCdp({ browser: () => browser }, { isClosing: () => true })
  await monitor.suspendWorkers()
  return errors
}

/** Confirms the pause of a worker only after something else has happened in the browser. */
const pauseAfter = (workerId, happen) => (id, browser) => {
  if (id !== workerId) return 'paused'
  setImmediate(() => {
    happen(browser)
    browser.workers.set(id, 'paused')
    browser.emitFrom(id, { method: 'Debugger.paused', params: {} })
  })
  return 'silent'
}

test('suspendWorkers reports a paused worker whose debugging session is lost while another worker is still pausing', async () => {
  const loseFirst = (browser) => browser.cdp.emit('Target.detachedFromTarget', { sessionId: 'session-first', targetId: 'first' })
  const resumed = new MemoryBrowser(['first', 'second'], {
    onPause: pauseAfter('second', (browser) => { browser.workers.set('first', 'running'); loseFirst(browser) })
  })
  const errors = await suspendMemoryWorkers(resumed)
  assert.equal(errors.length, 1, JSON.stringify(errors))
  assert.match(errors[0], /service-worker suspend failed .*first\.js.*no debugging session/)

  const destroyed = new MemoryBrowser(['first', 'second'], {
    onPause: pauseAfter('second', (browser) => { browser.workers.delete('first'); loseFirst(browser) })
  })
  assert.deepEqual(await suspendMemoryWorkers(destroyed), [])
})

test('property: suspendWorkers stops two workers that start at any microtasks of its run, without a false alarm', async () => {
  const run = async (middleTurns, lateTurns) => {
    const errors = []
    const browser = new MemoryBrowser(['first'])
    const monitor = createServiceWorkerErrorMonitor(errors)
    await monitor.attachBrowserCdp({ browser: () => browser }, { isClosing: () => true })
    await Promise.all([
      monitor.suspendWorkers(),
      browser.startLate('middle', middleTurns).then(() => browser.startLate('late', lateTurns))
    ])
    await new Promise((resolve) => setImmediate(resolve))
    const label = `middle after ${middleTurns}, late ${lateTurns} later`
    assert.deepEqual(errors, [], label)
    // A worker that starts after the last look cannot be stopped any more.
    if (!browser.noticed) return false
    assert.deepEqual([...browser.workers], [['first', 'paused'], ['middle', 'paused'], ['late', 'paused']], label)
    return true
  }
  let runs = 0
  let middleTurns = 0
  for (; await run(middleTurns, 0); middleTurns += 1) {
    let lateTurns = 1
    while (await run(middleTurns, lateTurns)) lateTurns += 1
    runs += lateTurns
  }
  assert.ok(middleTurns >= 5 && runs >= 50, `only ${middleTurns} middle starts and ${runs} runs were before the last look`)
})

test('suspendWorkers also stops a worker that appears while it is pausing the others, or reports it', async () => {
  const addLate = (browser) => {
    browser.workers.set('late', 'running')
    browser.cdp.emit('Target.targetCreated', { targetInfo: browser.target('late') })
  }
  const stopped = new MemoryBrowser(['first'], { onPause: pauseAfter('first', addLate) })
  assert.deepEqual(await suspendMemoryWorkers(stopped), [])
  assert.deepEqual([...stopped.workers], [['first', 'paused'], ['late', 'paused']])

  const pauseFirst = pauseAfter('first', addLate)
  const stubborn = new MemoryBrowser(['first'], { onPause: (id, browser) => (id === 'late' ? 'ignored' : pauseFirst(id, browser)) })
  assert.match((await suspendMemoryWorkers(stubborn)).join(), /service-worker suspend failed .*late\.js.*kept running/)

  const unattachable = new MemoryBrowser(['first'], { onPause: pauseFirst })
  const send = unattachable.cdp.send
  unattachable.cdp.send = async (method, params) => {
    if (method === 'Target.attachToTarget' && params.targetId === 'late') throw new Error('Session closed')
    return send(method, params)
  }
  assert.match((await suspendMemoryWorkers(unattachable)).join(), /service-worker suspend failed .*late\.js/)
})
