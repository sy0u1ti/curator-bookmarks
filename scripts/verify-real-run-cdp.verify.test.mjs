import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {
  createServiceWorkerErrorMonitor,
  runVerifyRealRun
} from './verify-real-run.mjs'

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
