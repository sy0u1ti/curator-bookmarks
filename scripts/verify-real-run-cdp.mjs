const SW_ERROR_PREFIX = '__CURATOR_VERIFY_SW_ERROR__:'
const CDP_CLOSED_ERROR_RE =
  /Target closed|No target with given id|Session closed|Connection closed|Target detached|Target destroyed/i
export const DEFAULT_CDP_COMMAND_TIMEOUT_MS = 10_000

function formatError(error) {
  return error instanceof Error ? error.message : String(error)
}

export function withTimeout(promise, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

function formatCdpRemoteArg(arg) {
  if (!arg || typeof arg !== 'object') return String(arg ?? '')
  if (Object.hasOwn(arg, 'value') && arg.value !== undefined) return String(arg.value)
  if (typeof arg.description === 'string') return arg.description
  return String(arg.type ?? '')
}

/**
 * Tracks all service worker error hooks, CDP startup replay, live console forwarding, and failures.
 */
export function createServiceWorkerErrorMonitor(
  runtimeErrors,
  { cdpCommandTimeoutMs = DEFAULT_CDP_COMMAND_TIMEOUT_MS } = {}
) {
  const attachedWorkers = new WeakSet()
  const workerSeenSeq = new WeakMap()
  const workerInstallFailed = new WeakSet()
  const pendingInstalls = new Set()
  const seenErrorSet = new Set(runtimeErrors)
  let suspendAttachedWorkers = async () => {}
  let runningSuspension = null

  const recordUniqueError = (detail) => {
    if (!detail || seenErrorSet.has(detail)) return
    seenErrorSet.add(detail)
    runtimeErrors.push(detail)
  }

  const recordSequencedError = (worker, seq, detail) => {
    let seen = workerSeenSeq.get(worker)
    if (!seen) {
      seen = new Set()
      workerSeenSeq.set(worker, seen)
    }
    if (seen.has(seq)) return
    seen.add(seq)
    recordUniqueError(detail)
  }

  const parsePrefixedSwError = (text) => {
    if (!text.startsWith(SW_ERROR_PREFIX)) return null
    const rest = text.slice(SW_ERROR_PREFIX.length)
    const colonIndex = rest.indexOf(':')
    const seq = colonIndex > 0 ? Number(rest.slice(0, colonIndex)) : Number.NaN
    if (Number.isInteger(seq) && seq > 0) {
      return { seq, detail: rest.slice(colonIndex + 1) }
    }
    return { seq: null, detail: rest }
  }

  const attachWorker = (worker) => {
    if (attachedWorkers.has(worker)) return
    attachedWorkers.add(worker)
    workerSeenSeq.set(worker, new Set())

    worker.on('console', (message) => {
      if (message.type() !== 'error') return
      const text = message.text()
      const parsed = parsePrefixedSwError(text)
      if (parsed) {
        if (parsed.seq !== null) recordSequencedError(worker, parsed.seq, parsed.detail)
        else recordUniqueError(parsed.detail)
        return
      }
      recordUniqueError(`service-worker console.error: ${text}`)
    })

    const installPromise = Promise.resolve()
      .then(() =>
        withTimeout(
          worker.evaluate((prefix) => {
            if (globalThis.__curatorVerifySwErrorHookInstalled) return
            globalThis.__curatorVerifySwErrorHookInstalled = true
            globalThis.__curatorVerifySwErrorSeq = 0
            const errors = (globalThis.__curatorVerifySwErrors = [])
            const report = (detail) => {
              const seq = ++globalThis.__curatorVerifySwErrorSeq
              errors.push({ seq, detail })
              console.error(`${prefix}${seq}:${detail}`)
            }
            self.addEventListener('error', (event) => {
              report(`service-worker error: ${event.message || String(event.error || event)}`)
            })
            self.addEventListener('unhandledrejection', (event) => {
              const reason = event.reason
              report(
                `service-worker unhandledrejection: ${reason instanceof Error ? reason.message : String(reason)}`
              )
            })
          }, SW_ERROR_PREFIX),
          cdpCommandTimeoutMs,
          `service-worker error-hook install (${worker.url()})`
        )
      )
      .catch((error) => {
        workerInstallFailed.add(worker)
        recordUniqueError(
          `service-worker error-hook install failed (${worker.url()}): ${formatError(error)}`
        )
      })
      .finally(() => {
        pendingInstalls.delete(installPromise)
      })

    pendingInstalls.add(installPromise)
  }

  const attachBrowserCdp = async (context, { isClosing = () => false } = {}) => {
    const browser = typeof context.browser === 'function' ? context.browser() : null
    if (!browser || typeof browser.newBrowserCDPSession !== 'function') return

    let cdp = null
    try {
      cdp = await withTimeout(
        browser.newBrowserCDPSession(),
        cdpCommandTimeoutMs,
        'CDP newBrowserCDPSession'
      )
    } catch (error) {
      recordUniqueError(`service-worker cdp session creation failed: ${formatError(error)}`)
      throw error
    }

    const pendingCdpCalls = new Map()
    const sessionToTargetId = new Map()
    const targetToSessionIds = new Map()
    const attachedTargetIds = new Set()
    const destroyedTargetIds = new Set()
    const pausedResolvers = new Map()
    const targetSessionIds = new Map()
    const liveWorkers = new Map()
    let nextMessageId = 1

    const settlePendingEntry = (key, entry, error) => {
      pendingCdpCalls.delete(key)
      clearTimeout(entry.timer)
      entry.reject(error)
    }

    const rejectPendingForSession = (sessionId, reason) => {
      const targetId = sessionToTargetId.get(sessionId)
      sessionToTargetId.delete(sessionId)
      if (targetId && targetToSessionIds.has(targetId)) {
        targetToSessionIds.get(targetId).delete(sessionId)
      }
      for (const [key, entry] of [...pendingCdpCalls.entries()]) {
        if (entry.sessionId === sessionId) {
          settlePendingEntry(key, entry, new Error(reason))
        }
      }
    }

    const rejectPendingForTarget = (targetId, reason) => {
      const sessions = targetToSessionIds.get(targetId)
      targetToSessionIds.delete(targetId)
      if (sessions) {
        for (const sessionId of [...sessions]) {
          rejectPendingForSession(sessionId, reason)
        }
      }
      for (const [key, entry] of [...pendingCdpCalls.entries()]) {
        if (entry.targetId === targetId) {
          settlePendingEntry(key, entry, new Error(reason))
        }
      }
    }

    const rejectAllPending = (reason) => {
      sessionToTargetId.clear()
      targetToSessionIds.clear()
      for (const [key, entry] of [...pendingCdpCalls.entries()]) {
        settlePendingEntry(key, entry, new Error(reason))
      }
    }

    if (typeof browser.once === 'function') {
      browser.once('disconnected', () => rejectAllPending('Session closed'))
    }
    if (typeof cdp.on === 'function') {
      cdp.on('close', () => rejectAllPending('Session closed'))
    }

    cdp.on('Target.detachedFromTarget', ({ sessionId, targetId } = {}) => {
      if (sessionId) rejectPendingForSession(sessionId, `Target detached (${sessionId})`)
      if (targetId) rejectPendingForTarget(targetId, `Target detached (${targetId})`)
    })

    cdp.on('Target.targetDestroyed', ({ targetId } = {}) => {
      if (!targetId) return
      destroyedTargetIds.add(targetId)
      liveWorkers.delete(targetId)
      rejectPendingForTarget(targetId, `Target destroyed (${targetId})`)
    })

    cdp.on('Target.receivedMessageFromTarget', ({ sessionId, message }) => {
      let msg = null
      try {
        msg = JSON.parse(message)
      } catch (error) {
        const detail = formatError(error)
        recordUniqueError(
          `service-worker cdp protocol parse failed (session ${sessionId ?? 'unknown'}): ${detail}`
        )
        if (sessionId) rejectPendingForSession(sessionId, `CDP protocol parse failed: ${detail}`)
        return
      }
      const key = `${sessionId}:${msg.id}`
      if (msg.id && pendingCdpCalls.has(key)) {
        const entry = pendingCdpCalls.get(key)
        pendingCdpCalls.delete(key)
        clearTimeout(entry.timer)
        if (msg.error) entry.reject(new Error(msg.error.message || 'CDP target command failed'))
        else entry.resolve(msg.result)
        return
      }
      if (msg.method === 'Debugger.paused') {
        pausedResolvers.get(sessionId)?.()
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args ?? []).map(formatCdpRemoteArg).join(' ')
        const parsed = parsePrefixedSwError(text)
        recordUniqueError(parsed ? parsed.detail : `service-worker console.error: ${text}`)
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const details = msg.params?.exceptionDetails
        const detail = details?.exception?.description || details?.text || 'Unknown exception'
        recordUniqueError(`service-worker exception: ${detail}`)
      } else if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
        recordUniqueError(`service-worker log.error: ${msg.params.entry.text ?? 'Unknown error'}`)
      }
    })

    const sendTargetAttach = (targetId) => {
      if (destroyedTargetIds.has(targetId)) {
        return Promise.reject(new Error(`Target destroyed (${targetId})`))
      }
      return new Promise((resolve, reject) => {
        const key = `attach:${targetId}:${nextMessageId++}`
        const timer = setTimeout(() => {
          if (!pendingCdpCalls.has(key)) return
          pendingCdpCalls.delete(key)
          reject(
            new Error(
              `CDP Target.attachToTarget (${targetId}) timed out after ${cdpCommandTimeoutMs}ms`
            )
          )
        }, cdpCommandTimeoutMs)
        if (typeof timer.unref === 'function') timer.unref()
        pendingCdpCalls.set(key, { sessionId: null, targetId, resolve, reject, timer })
        let sendPromise = null
        try {
          sendPromise = Promise.resolve(
            cdp.send('Target.attachToTarget', { targetId, flatten: false })
          )
        } catch (error) {
          if (pendingCdpCalls.has(key)) settlePendingEntry(key, pendingCdpCalls.get(key), error)
          return
        }
        sendPromise.then(
          (result) => {
            if (!pendingCdpCalls.has(key)) return
            pendingCdpCalls.delete(key)
            clearTimeout(timer)
            resolve(result)
          },
          (error) => {
            if (!pendingCdpCalls.has(key)) return
            settlePendingEntry(key, pendingCdpCalls.get(key), error)
          }
        )
      })
    }

    const sendToSession = (sessionId, targetId, method, params = {}) => {
      if (destroyedTargetIds.has(targetId)) {
        return Promise.reject(new Error(`Target destroyed (${targetId})`))
      }
      return new Promise((resolve, reject) => {
        const id = nextMessageId++
        const key = `${sessionId}:${id}`
        const timer = setTimeout(() => {
          if (!pendingCdpCalls.has(key)) return
          pendingCdpCalls.delete(key)
          reject(new Error(`CDP ${method} timed out after ${cdpCommandTimeoutMs}ms (${sessionId})`))
        }, cdpCommandTimeoutMs)
        if (typeof timer.unref === 'function') timer.unref()
        pendingCdpCalls.set(key, { sessionId, targetId, resolve, reject, timer })
        cdp
          .send('Target.sendMessageToTarget', {
            sessionId,
            message: JSON.stringify({ id, method, params })
          })
          .catch((error) => {
            if (!pendingCdpCalls.has(key)) return
            settlePendingEntry(key, pendingCdpCalls.get(key), error)
          })
      })
    }

    /** A lost debugging session proves nothing, so only the browser's own target records count as destroyed. */
    const isTargetDestroyed = async (targetId) => {
      if (destroyedTargetIds.has(targetId)) return true
      const { targetInfos } = await withTimeout(cdp.send('Target.getTargets'), cdpCommandTimeoutMs, 'CDP Target.getTargets')
      return !targetInfos.some((info) => info.targetId === targetId)
    }

    const hasSession = (targetId) => sessionToTargetId.get(targetSessionIds.get(targetId)) === targetId

    const pauseWorker = async (targetId) => {
      const sessionId = targetSessionIds.get(targetId)
      const assertSession = () => {
        if (!hasSession(targetId)) throw new Error('worker has no debugging session')
      }
      assertSession()
      const paused = new Promise((resolve) => pausedResolvers.set(sessionId, resolve))
      // Events of pages that just closed reach the worker before this answer, so their handlers run first.
      const answer = await sendToSession(sessionId, targetId, 'Runtime.evaluate', { expression: 'chrome.tabs.query({})', awaitPromise: true })
      if (answer.exceptionDetails) throw new Error(`extension API refused before pause: ${formatCdpRemoteArg(answer.exceptionDetails.exception)}`)
      await sendToSession(sessionId, targetId, 'Debugger.enable')
      await sendToSession(sessionId, targetId, 'Debugger.pause')
      const nextStatement = sendToSession(sessionId, targetId, 'Runtime.evaluate', { expression: '0' })
      await Promise.race([paused, nextStatement.then(() => { throw new Error('worker kept running after Debugger.pause') })])
      assertSession()
    }

    const reportUnlessDestroyed = async ({ targetId, url }, error) => {
      liveWorkers.delete(targetId)
      try {
        if (await isTargetDestroyed(targetId)) return
      } catch (lookupError) {
        recordUniqueError(`service-worker target lookup failed (${url}): ${formatError(lookupError)}`)
      }
      recordUniqueError(`service-worker suspend failed (${url}): ${formatError(error)}`)
    }

    const suspendWorker = async (worker) => {
      worker.suspended = true
      try {
        await pauseWorker(worker.targetId)
      } catch (error) {
        await reportUnlessDestroyed(worker, error)
      }
    }

    /** Repeats until one look finds no new worker, no pending attach and no paused worker without its session. */
    suspendAttachedWorkers = async () => {
      for (;;) {
        // No await may separate this check from the snapshot below, or a worker without its session slips in.
        while (pendingInstalls.size > 0) await waitForPendingInstalls()
        await Promise.all([...liveWorkers.values()].filter((worker) => !worker.suspended).map(suspendWorker))
        try {
          // The browser sends every earlier target event before this answer.
          const { targetInfos } = await withTimeout(cdp.send('Target.getTargets'), cdpCommandTimeoutMs, 'CDP Target.getTargets')
          for (const targetInfo of targetInfos) attachCdpTarget(targetInfo)
        } catch (error) {
          recordUniqueError(`service-worker suspend check failed: ${formatError(error)}`)
        }
        const lost = [...liveWorkers.values()].filter((worker) => worker.suspended && !hasSession(worker.targetId))
        const settled = [...liveWorkers.values()].every((worker) => worker.suspended)
        if (lost.length === 0 && settled && pendingInstalls.size === 0) return
        await Promise.all(lost.map((worker) => reportUnlessDestroyed(worker, new Error('paused worker has no debugging session any more'))))
      }
    }

    const attachCdpTarget = (targetInfo) => {
      if (targetInfo?.type !== 'service_worker' || attachedTargetIds.has(targetInfo.targetId)) return
      attachedTargetIds.add(targetInfo.targetId)
      liveWorkers.set(targetInfo.targetId, { targetId: targetInfo.targetId, url: targetInfo.url, suspended: false })
      const task = (async () => {
        const { sessionId } = await sendTargetAttach(targetInfo.targetId)
        if (destroyedTargetIds.has(targetInfo.targetId)) {
          throw new Error(`Target destroyed (${targetInfo.targetId})`)
        }
        sessionToTargetId.set(sessionId, targetInfo.targetId)
        targetSessionIds.set(targetInfo.targetId, sessionId)
        if (!targetToSessionIds.has(targetInfo.targetId)) {
          targetToSessionIds.set(targetInfo.targetId, new Set())
        }
        targetToSessionIds.get(targetInfo.targetId).add(sessionId)
        await sendToSession(sessionId, targetInfo.targetId, 'Runtime.enable')
        await sendToSession(sessionId, targetInfo.targetId, 'Log.enable')
      })()
        .catch((error) => {
          const message = formatError(error)
          if (isClosing() && CDP_CLOSED_ERROR_RE.test(message)) return
          liveWorkers.delete(targetInfo.targetId)
          recordUniqueError(`service-worker cdp attach failed (${targetInfo.url}): ${message}`)
        })
        .finally(() => {
          pendingInstalls.delete(task)
        })
      pendingInstalls.add(task)
    }

    cdp.on('Target.targetCreated', ({ targetInfo }) => attachCdpTarget(targetInfo))
    await withTimeout(
      cdp.send('Target.setDiscoverTargets', { discover: true }),
      cdpCommandTimeoutMs,
      'CDP Target.setDiscoverTargets'
    )
    const { targetInfos } = await withTimeout(
      cdp.send('Target.getTargets'),
      cdpCommandTimeoutMs,
      'CDP Target.getTargets'
    )
    for (const targetInfo of targetInfos) {
      attachCdpTarget(targetInfo)
    }
    await waitForPendingInstalls()
  }

  const waitForPendingInstalls = async () => {
    while (pendingInstalls.size > 0) {
      await Promise.all([...pendingInstalls])
    }
  }

  /**
   * Halts every attached worker, so none can issue an extension API call that a closing browser refuses.
   * Call it once all pages are closed: a worker halted earlier could no longer react to them.
   */
  const suspendWorkers = () => {
    runningSuspension ??= suspendAttachedWorkers().finally(() => { runningSuspension = null })
    return runningSuspension
  }

  const collect = async (context) => {
    await waitForPendingInstalls()
    for (const worker of context.serviceWorkers()) {
      attachWorker(worker)
    }
    await waitForPendingInstalls()

    for (const worker of context.serviceWorkers()) {
      if (workerInstallFailed.has(worker)) continue
      try {
        const snapshot = await withTimeout(
          worker.evaluate(() => {
            const installed = Boolean(globalThis.__curatorVerifySwErrorHookInstalled)
            const list = Array.isArray(globalThis.__curatorVerifySwErrors)
              ? [...globalThis.__curatorVerifySwErrors]
              : []
            globalThis.__curatorVerifySwErrors = []
            return { installed, errors: list }
          }),
          cdpCommandTimeoutMs,
          `service-worker error collection (${worker.url()})`
        )
        if (!snapshot?.installed) {
          recordUniqueError(
            `service-worker error-hook missing during collection (${worker.url()})`
          )
        }
        for (const item of snapshot?.errors ?? []) {
          if (item && typeof item === 'object' && Number.isInteger(item.seq)) {
            recordSequencedError(worker, item.seq, String(item.detail))
          } else {
            recordUniqueError(String(item))
          }
        }
      } catch (error) {
        recordUniqueError(
          `service-worker error collection failed (${worker.url()}): ${formatError(error)}`
        )
      }
    }
  }

  return { attachWorker, attachBrowserCdp, waitForPendingInstalls, suspendWorkers, collect }
}
