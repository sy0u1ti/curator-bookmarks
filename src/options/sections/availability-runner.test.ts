import assert from 'node:assert/strict'
import { createAvailabilityRunScheduler, runAvailabilityQueue } from './availability-runner.js'
import { scheduleIdle } from '../../shared/idle.js'

const url = 'https://example.com/path'
let now = 1_000
const scheduler = createAvailabilityRunScheduler({
  now: () => now,
  profile: {
    concurrency: 2,
    domainConcurrency: 1,
    timeoutCooldownMs: 3_500,
    throttleCooldownMs: 8_000,
    maxCooldownMs: 15_000,
    pollIntervalMs: 250
  }
})

const heldLease = scheduler.tryAcquire(url)
assert.ok(heldLease, 'the test should hold the same-domain item lease')
scheduler.recordOutcome(url, { kind: 'timeout', timedOut: true })
assert.equal(
  scheduler.getCooldownDelay(url),
  3_500,
  'timeout outcomes should expose the full domain cooldown'
)

const cooldownWaits: number[] = []
assert.equal(
  await scheduler.waitForCooldown(url, {
    wait: async (ms) => {
      cooldownWaits.push(ms)
      now += ms
    }
  }),
  true,
  'cooldown should complete when the domain becomes eligible'
)
assert.deepEqual(
  cooldownWaits,
  [3_500],
  'same-item cooldown waits should sleep to the deadline instead of polling'
)
heldLease.release()

scheduler.recordOutcome(url, { kind: 'throttle', statusCode: 429 })
const aborted = new AbortController()
aborted.abort()
let abortedWaitCalled = false
assert.equal(
  await scheduler.waitForCooldown(url, {
    signal: aborted.signal,
    wait: async () => {
      abortedWaitCalled = true
    }
  }),
  false,
  'an aborted cooldown wait should stop before another request stage'
)
assert.equal(abortedWaitCalled, false, 'pre-aborted waits must not schedule a timer')

const activeAbortScheduler = createAvailabilityRunScheduler({
  profile: {
    timeoutCooldownMs: 5_000
  }
})
activeAbortScheduler.recordOutcome(url, { kind: 'timeout' })
const activeAbort = new AbortController()
const activeAbortWait = activeAbortScheduler.waitForCooldown(url, {
  signal: activeAbort.signal
})
activeAbort.abort()
assert.equal(
  await activeAbortWait,
  false,
  'an in-flight cooldown timer should resolve as cancelled when its signal aborts'
)

assert.equal(
  await scheduler.waitForCooldown(url, {
    shouldContinue: () => false,
    wait: async () => {
      throw new Error('should not wait after cancellation')
    }
  }),
  false,
  'cooperative cancellation should stop a cooldown wait'
)

// LPT max-heap domain scheduling: a heavy domain placed at the tail of items
// must start immediately alongside single-URL domains to eliminate straggler tail latency.
{
  const lptScheduler = createAvailabilityRunScheduler({
    profile: { concurrency: 2, domainConcurrency: 1 }
  })
  const items = [
    'https://single-1.example.test/a',
    'https://single-2.example.test/b',
    'https://single-3.example.test/c',
    'https://heavy.example.test/1',
    'https://heavy.example.test/2',
    'https://heavy.example.test/3',
    'https://heavy.example.test/4'
  ]
  const startedOrder: string[] = []
  await runAvailabilityQueue({
    items,
    scheduler: lptScheduler,
    getUrl: (item) => item,
    processItem: async (item) => {
      startedOrder.push(item)
      await new Promise((resolve) => setTimeout(resolve, 1))
    }
  })
  assert.equal(
    startedOrder[0],
    'https://heavy.example.test/1',
    'heaviest domain bucket must start first even when appearing at the end of items'
  )
  assert.equal(
    startedOrder[1],
    'https://single-1.example.test/a',
    'second worker should pick the next eligible domain in deterministic order while heavy domain is busy'
  )
  assert.equal(startedOrder.length, items.length)
}

// Idle scheduler: respects AbortSignal and prefers scheduler.postTask when requestIdleCallback is absent
{
  const preAborted = new AbortController()
  preAborted.abort()
  let ranPreAborted = false
  scheduleIdle(() => { ranPreAborted = true }, { signal: preAborted.signal })

  const originalRic = (globalThis as { requestIdleCallback?: unknown }).requestIdleCallback
  const originalScheduler = (globalThis as { scheduler?: unknown }).scheduler
  let postedPriority = ''
  let postTaskAborted = false
  let ranCancelled = false
  try {
    ;(globalThis as { requestIdleCallback?: unknown }).requestIdleCallback = undefined
    ;(globalThis as { scheduler?: unknown }).scheduler = {
      postTask: (cb: () => void, opts?: { priority?: string; signal?: AbortSignal }) => {
        postedPriority = opts?.priority || ''
        return new Promise<void>((resolve, reject) => {
          const onAbort = () => {
            postTaskAborted = true
            reject(new DOMException('Aborted', 'AbortError'))
          }
          if (opts?.signal?.aborted) { onAbort(); return }
          opts?.signal?.addEventListener('abort', onAbort, { once: true })
          setTimeout(() => {
            opts?.signal?.removeEventListener('abort', onAbort)
            cb()
            resolve()
          }, 5)
        })
      }
    }
    const cancelController = new AbortController()
    scheduleIdle(() => { ranCancelled = true }, { signal: cancelController.signal })
    cancelController.abort()
    assert.equal(postedPriority, 'background')
    assert.equal(postTaskAborted, true)

    let ranPosted = false
    await new Promise<void>((resolve) => {
      scheduleIdle(() => { ranPosted = true; resolve() }, { priority: 'user-visible' })
    })
    assert.equal(postedPriority, 'user-visible')
    assert.equal(ranPosted, true)
    assert.equal(ranPreAborted, false)
    assert.equal(ranCancelled, false)
  } finally {
    ;(globalThis as { requestIdleCallback?: unknown }).requestIdleCallback = originalRic
    ;(globalThis as { scheduler?: unknown }).scheduler = originalScheduler
  }
}

console.log('Availability runner tests passed.')
