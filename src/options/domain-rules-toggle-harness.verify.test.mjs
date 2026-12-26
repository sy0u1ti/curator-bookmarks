import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatError, withIsolatedOptionsSession } from './domain-rules-toggle-harness.mjs'

test('T12a harness: waits on external gate after close and SW drain before catching late Route is already handled rejection', async () => {
  let triggerRoute = null
  let rejectRoute = null
  let closeDone = false
  let swDrainCount = 0
  let resolveAfterPostCloseSwDrain = null
  const postCloseSwDrainReached = new Promise((resolve) => {
    resolveAfterPostCloseSwDrain = resolve
  })
  let sessionSettled = false

  const mockSwMonitor = {
    attachWorker() {},
    async attachBrowserCdp() {},
    async waitForPendingInstalls() {
      swDrainCount += 1
      if (closeDone) resolveAfterPostCloseSwDrain()
    },
    async collect() {}
  }

  const runPromise = withIsolatedOptionsSession(
    async () => {
      triggerRoute({
        request: () => ({ url: () => 'http://127.0.0.1:1/local' }),
        continue: () => new Promise((_resolve, reject) => { rejectRoute = reject })
      })
    },
    {
      swMonitor: mockSwMonitor,
      startProxy: async () => ({ url: 'http://127.0.0.1:0', async close() {} }),
      startProbe: async () => ({ url: 'http://127.0.0.1:0/probe', wasPageServed: () => true, async close() {} }),
      launchContext: async ({ onContextCreated }) => {
        const fakeContext = {
          setDefaultTimeout() {},
          pages: () => [],
          serviceWorkers: () => [],
          on() {},
          async route(_pattern, handler) { triggerRoute = handler },
          async newPage() {
            return { async goto() {}, async close() {} }
          }
        }
        await onContextCreated(fakeContext)
        return {
          context: fakeContext,
          serviceWorker: {},
          async close() {
            closeDone = true
          }
        }
      }
    }
  )
  runPromise.then(
    () => { sessionSettled = true },
    () => { sessionSettled = true }
  )

  await postCloseSwDrainReached
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(closeDone, true, 'session.close() must have completed')
  assert.ok(swDrainCount >= 2, 'post-close SW install drain must have completed')
  assert.equal(sessionSettled, false, 'session wrapper must stay pending until in-flight route settles')

  rejectRoute(new Error('Route is already handled'))
  let caught = null
  try {
    await runPromise
  } catch (error) {
    caught = error
  }
  assert.ok(caught instanceof Error, 'late route rejection must fail session')
  assert.ok(formatError(caught).includes('Route is already handled'), `expected Route is already handled, got: ${formatError(caught)}`)
})

test('T12a harness: preserves primary error alongside probe close and sw collect failures in AggregateError', async () => {
  let caught = null
  const mockSwMonitor = {
    attachWorker() {},
    async attachBrowserCdp() {},
    async waitForPendingInstalls() {},
    async collect() { throw new Error('sw-collect-err') }
  }
  try {
    await withIsolatedOptionsSession(
      async () => {},
      {
        swMonitor: mockSwMonitor,
        startProxy: async () => ({ url: 'http://127.0.0.1:0', async close() {} }),
        startProbe: async () => ({ url: 'http://127.0.0.1:0/probe', wasPageServed: () => true, async close() {} }),
        launchContext: async ({ onContextCreated }) => {
          const fakeContext = {
            setDefaultTimeout() {},
            pages: () => [],
            serviceWorkers: () => [],
            on() {},
            async route() {},
            async newPage() {
              return {
                async goto() { throw new Error('probe-goto-err') },
                async close() { throw new Error('probe-close-err') }
              }
            }
          }
          await onContextCreated(fakeContext)
          return { context: fakeContext, serviceWorker: {}, async close() {} }
        }
      }
    )
  } catch (error) {
    caught = error
  }
  assert.ok(caught instanceof AggregateError, `expected AggregateError, got: ${caught}`)
  const msgs = caught.errors.map(formatError)
  assert.ok(msgs.some((m) => m.includes('probe-goto-err')), `missing probe-goto-err in ${msgs}`)
  assert.ok(msgs.some((m) => m.includes('probe-close-err')), `missing probe-close-err in ${msgs}`)
  assert.ok(msgs.some((m) => m.includes('sw-collect-err')), `missing sw-collect-err in ${msgs}`)
})

test('T12a harness: cleans up first resource when second startup fails and preserves AggregateError', async () => {
  let proxyClosed = false
  let caught = null
  try {
    await withIsolatedOptionsSession(
      async () => {},
      {
        startProxy: async () => ({
          url: 'http://127.0.0.1:0',
          async close() {
            proxyClosed = true
            throw new Error('proxy-close-err')
          }
        }),
        startProbe: async () => {
          throw new Error('probe-start-err')
        }
      }
    )
  } catch (error) {
    caught = error
  }
  assert.equal(proxyClosed, true)
  assert.ok(caught instanceof AggregateError)
  const msgs = caught.errors.map(formatError)
  assert.ok(msgs.some((m) => m.includes('probe-start-err')))
  assert.ok(msgs.some((m) => m.includes('proxy-close-err')))
})
