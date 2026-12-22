export interface RunIdleOptions {
  timeout?: number
  signal?: AbortSignal
  priority?: 'background' | 'user-visible'
}

interface PrioritizedTaskScheduler {
  postTask?: <T>(
    callback: () => T,
    options?: { priority?: 'user-blocking' | 'user-visible' | 'background'; signal?: AbortSignal; delay?: number }
  ) => Promise<T>
}

/**
 * Schedules low-priority work across both Window and Service Worker runtimes.
 * Uses `requestIdleCallback` in windows (preserving deadline `timeout`), falls
 * back to Chrome's WICG Prioritized Task Scheduling API (`scheduler.postTask`)
 * in workers or when `priority: 'user-visible'` is requested, and degrades
 * cleanly to `setTimeout` with leak-free AbortSignal cancellation.
 */
export function scheduleIdle(callback: () => void, options: RunIdleOptions = {}): () => void {
  const { signal, priority = 'background', timeout } = options
  if (signal?.aborted) {
    return () => undefined
  }

  let finished = false
  let cancelImpl = () => {}

  const cleanupSignal = () => {
    signal?.removeEventListener('abort', cancel)
  }

  const runOnce = () => {
    if (finished || signal?.aborted) return
    finished = true
    cleanupSignal()
    callback()
  }

  const cancel = () => {
    if (finished) return
    finished = true
    cleanupSignal()
    cancelImpl()
  }

  signal?.addEventListener('abort', cancel, { once: true })

  const runtime = globalThis as typeof globalThis & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number
    cancelIdleCallback?: (id: number) => void
    scheduler?: PrioritizedTaskScheduler
  }

  if (priority !== 'user-visible' && typeof runtime.requestIdleCallback === 'function') {
    const id = runtime.requestIdleCallback(
      runOnce,
      timeout != null ? { timeout } : undefined
    )
    cancelImpl = () => runtime.cancelIdleCallback?.(id)
    return cancel
  }

  if (typeof runtime.scheduler?.postTask === 'function') {
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null
    const stopFallback = () => {
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer)
        fallbackTimer = null
      }
    }
    if (timeout != null && timeout >= 0) {
      fallbackTimer = setTimeout(() => {
        fallbackTimer = null
        controller?.abort()
        runOnce()
      }, timeout)
    }
    void runtime.scheduler
      .postTask(
        () => {
          stopFallback()
          runOnce()
        },
        {
          priority,
          signal: controller?.signal
        }
      )
      .catch(() => {
        // Ignore AbortError when cancelled by caller or timeout escalation.
      })
    cancelImpl = () => {
      stopFallback()
      controller?.abort()
    }
    return cancel
  }

  const timer = setTimeout(runOnce, priority === 'user-visible' ? 0 : 50)
  cancelImpl = () => clearTimeout(timer)
  return cancel
}

export function runIdle(callback: () => void, options: RunIdleOptions = {}): void {
  scheduleIdle(callback, options)
}