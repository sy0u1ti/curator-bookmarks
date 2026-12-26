import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  createIsolatedRunId,
  launchIsolatedExtensionContext
} from '../testing/isolated-browser.mjs'
import {
  createServiceWorkerErrorMonitor,
  isAllowedRealRunUrl,
  parseNetLogOutboundRequests,
  startLocalFixtureServer,
  startLocalOutboundBlockingProxy
} from '../../scripts/verify-real-run.mjs'

const LOCAL_ONLY_HOST_RESOLVER_RULES = 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'
const EXPECTED_TARGET_CLOSED_RE =
  /Target page, context or browser has been closed|Target closed|Browser has been closed|Connection closed|Session closed/i

export function formatError(error) {
  return error instanceof Error ? error.message : String(error)
}

export function clickThemeOptionSynchronously(optionValue) {
  const button = document.querySelector(
    `#options-theme-mode-control [role="radio"][data-theme-option="${optionValue}"]`
  )
  if (!button) {
    throw new Error(`Theme radio button not found for option: ${optionValue}`)
  }
  button.click()
  return {
    option: optionValue,
    theme: document.documentElement.dataset.theme,
    transitioning: document.documentElement.hasAttribute('data-theme-transitioning'),
    vtCalls: window.__t19VtCalls ?? 0
  }
}

export async function withManagedPage(context, fn) {
  const page = await context.newPage()
  let result
  let hasPrimaryError = false
  let primaryError
  let hasCloseError = false
  let closeError
  try {
    result = await fn(page)
  } catch (error) {
    hasPrimaryError = true
    primaryError = error
  } finally {
    try {
      await page.close()
    } catch (error) {
      hasCloseError = true
      closeError = error
    }
  }
  if (hasPrimaryError && hasCloseError) {
    const primaryObj = primaryError instanceof Error ? primaryError : new Error(String(primaryError))
    const closeObj = new Error(`app page close: ${formatError(closeError)}`, { cause: closeError })
    throw new AggregateError([primaryObj, closeObj], `${formatError(primaryObj)}\n${formatError(closeObj)}`)
  }
  if (hasPrimaryError) throw primaryError
  if (hasCloseError) throw new Error(`app page close: ${formatError(closeError)}`, { cause: closeError })
  return result
}

/** Holds matching requests until release(); always drains its handlers before unrouting them. */
export async function withRouteGate(page, pattern, fn) {
  const inFlight = new Set()
  const cleanupErrors = []
  let intercepted = 0
  let release = null
  const released = new Promise((resolve) => {
    release = resolve
  })
  const recordUnlessClosed = (error) => {
    if (!page.isClosed() || !isExpectedTargetClosedError(error)) cleanupErrors.push(error)
  }
  const continueWhenReleased = async (route) => {
    await released
    if (page.isClosed()) return
    try {
      await route.continue()
    } catch (error) {
      recordUnlessClosed(error)
    }
  }
  const handler = (route) => {
    intercepted += 1
    const task = continueWhenReleased(route).finally(() => inFlight.delete(task))
    inFlight.add(task)
    return task
  }

  await page.route(pattern, handler)
  let result
  let hasPrimaryError = false
  let primaryError
  try {
    result = await fn({ release, interceptedCount: () => intercepted })
  } catch (error) {
    hasPrimaryError = true
    primaryError = error
  }
  release()
  // Unrouting hands pending requests to the next handler, so none may still be pending here.
  while (inFlight.size > 0) await Promise.all(inFlight)
  if (!page.isClosed()) {
    try {
      await page.unroute(pattern, handler)
    } catch (error) {
      recordUnlessClosed(error)
    }
  }

  if (cleanupErrors.length === 0) {
    if (hasPrimaryError) throw primaryError
    return result
  }
  const errors = (hasPrimaryError ? [primaryError, ...cleanupErrors] : cleanupErrors).map((error) =>
    error instanceof Error ? error : new Error(String(error))
  )
  throw errors.length === 1 ? errors[0] : new AggregateError(errors, errors.map(formatError).join('\n'))
}

/**
 * Runs in the page. The ghost fades within ~80ms while React holds the resolved Suspense commit back for
 * ~300ms, so the running swap is paused from the first fallback frame until the arriving section commits.
 */
export function installSuspenseSwapHold(arrivingTitleId) {
  const hold = { held: false, released: false, heldTimers: 0 }
  window.__t19SwapHold = hold
  window.__t19HasArrivingSection = () =>
    [...document.querySelector('#options-main').querySelectorAll(':scope > section:not([hidden])')].some(
      (section) =>
        section.getAttribute('aria-labelledby') === arrivingTitleId && getComputedStyle(section).display !== 'none'
    )

  const main = document.querySelector('#options-main')
  const originalSetTimeout = window.setTimeout
  const scheduled = []
  window.setTimeout = (callback, delay, ...args) => {
    const id = originalSetTimeout.call(window, callback, delay, ...args)
    // The swap starts its animations first, then its own timer; earlier timers belong to the sections.
    if (document.querySelector('.options-section-ghost')?.getAnimations().length) {
      scheduled.push({ id, callback, delay, args })
    }
    return id
  }
  let animations = []
  let timers = []

  const observer = new MutationObserver(() => {
    const ghost = document.querySelector('.options-section-ghost')
    if (!hold.held && ghost && main.querySelector(':scope > output')) {
      animations = [...ghost.getAnimations(), ...main.getAnimations()]
      const swapMs = Math.max(
        ...animations.map((animation) => {
          const { delay, duration } = animation.effect.getTiming()
          return delay + duration
        })
      )
      // The product's safety timer outlasts the animations and would remove the paused ghost.
      timers = scheduled.filter((timer) => timer.delay > swapMs).slice(0, 1)
      window.setTimeout = originalSetTimeout
      for (const animation of animations) animation.pause()
      for (const timer of timers) window.clearTimeout(timer.id)
      hold.held = true
      hold.heldTimers = timers.length
    } else if (hold.held && !hold.released && window.__t19HasArrivingSection()) {
      hold.released = true
      observer.disconnect()
      for (const animation of animations) animation.play()
      for (const timer of timers) window.setTimeout(timer.callback, timer.delay, ...timer.args)
    }
  })
  observer.observe(main, { childList: true })
}

export async function resetLibraryState(page, spec) {
  const outcome = await page.evaluate(async (config) => {
    const fmt = (err) => (err instanceof Error ? err.message : String(err))
    const token = `t19-seed-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const beginResp = await chrome.runtime.sendMessage({
      type: 'curator:suppress-auto-bookmark-mutations',
      action: 'begin',
      token,
      reason: 't19-test-seed',
      ttlMs: 30_000,
      suppressRemovalCleanup: true
    })
    if (beginResp?.ok !== true) {
      return {
        hasPrimaryError: true,
        primaryError: `Failed to begin auto-mutation suppression: ${JSON.stringify(beginResp)}`,
        hasEndError: false,
        endError: null
      }
    }

    let hasPrimaryError = false
    let primaryError = null
    let hasEndError = false
    let endError = null
    try {
      const tree = await chrome.bookmarks.getTree()
      for (const root of tree) {
        for (const bar of root.children ?? []) {
          for (const child of [...(bar.children ?? [])]) {
            await chrome.bookmarks.removeTree(child.id)
          }
        }
      }

      const records = {}
      const now = Date.now()
      for (const item of config.bookmarks ?? []) {
        const created = await chrome.bookmarks.create({
          parentId: '1',
          title: item.title,
          url: item.url
        })
        if (item.manualTags?.length || item.aiTags?.length) {
          records[created.id] = {
            schemaVersion: 1,
            bookmarkId: created.id,
            url: item.url,
            normalizedUrl: item.url,
            duplicateKey: item.url,
            title: item.title,
            path: '书签栏',
            summary: '',
            contentType: 'article',
            topics: [],
            tags: item.aiTags ?? [],
            manualTags: item.manualTags ?? [],
            manualUpdatedAt: item.manualTags?.length ? now : undefined,
            aliases: [],
            confidence: 0.9,
            source: item.aiTags?.length ? 'ai_naming' : 'manual',
            model: 'test-model',
            extraction: { status: 'ok', source: 'test', warnings: [] },
            generatedAt: now,
            updatedAt: now
          }
        }
      }

      await new Promise((resolve, reject) => {
        const req = indexedDB.deleteDatabase('curatorData')
        req.onsuccess = () => resolve()
        req.onerror = () => reject(req.error || new Error('Failed to delete curatorData IDB'))
        req.onblocked = () => reject(new Error('Deleting curatorData IDB was blocked by an open connection'))
      })

      await chrome.storage.local.set({
        curatorBookmarkTagIndex: { version: 1, updatedAt: now, records },
        curatorBookmarkRoutingRules: config.routingRules ?? []
      })
    } catch (error) {
      hasPrimaryError = true
      primaryError = fmt(error)
    } finally {
      try {
        const endResp = await chrome.runtime.sendMessage({
          type: 'curator:suppress-auto-bookmark-mutations',
          action: 'end',
          token
        })
        if (endResp?.ok !== true) {
          throw new Error(`Failed to end auto-mutation suppression: ${JSON.stringify(endResp)}`)
        }
      } catch (error) {
        hasEndError = true
        endError = fmt(error)
      }
    }

    return { hasPrimaryError, primaryError, hasEndError, endError }
  }, spec)

  if (outcome?.hasPrimaryError && outcome?.hasEndError) {
    const primaryObj = new Error(String(outcome.primaryError))
    const endObj = new Error(String(outcome.endError))
    throw new AggregateError([primaryObj, endObj], `${primaryObj.message}\n${endObj.message}`)
  }
  if (outcome?.hasPrimaryError) throw new Error(String(outcome.primaryError))
  if (outcome?.hasEndError) throw new Error(String(outcome.endError))
}

function isExpectedTargetClosedError(error) {
  return EXPECTED_TARGET_CLOSED_RE.test(formatError(error))
}

async function auditNetLog({ netLogPath, browserEngine, expectedLocalUrl, recordOutbound, recordError }) {
  if (!netLogPath) {
    recordError('NetLog auditing enabled without netLogPath')
    return
  }
  if (!existsSync(netLogPath)) {
    recordError(`Chromium NetLog missing after browser close: ${netLogPath}`)
    return
  }
  let netlog
  try {
    netlog = JSON.parse(await readFile(netLogPath, 'utf8'))
  } catch (error) {
    recordError(`Failed to parse NetLog (${netLogPath}): ${formatError(error)}`)
    return
  }
  let forbidden = []
  try {
    forbidden = parseNetLogOutboundRequests(netlog, {
      allowEgoLiteBuiltInUpdateProbe: browserEngine === 'ego-lite',
      expectedLocalUrl
    })
  } catch (error) {
    recordError(`Invalid NetLog (${netLogPath}): ${formatError(error)}`)
    return
  }
  for (const url of forbidden) recordOutbound(url)
}

export async function withIsolatedT19Session(fn, deps = {}) {
  const rootDir = process.cwd()
  const distDir = process.env.CURATOR_DIST_DIR || path.join(rootDir, 'dist')
  const startProxy = deps.startProxy ?? startLocalOutboundBlockingProxy
  const startProbe = deps.startProbe ?? startLocalFixtureServer
  const launchContext = deps.launchContext ?? launchIsolatedExtensionContext
  const runId = createIsolatedRunId('t19')
  const outboundRequests = []
  const runtimeErrors = []
  const cleanupErrorObjects = []

  const recordOutbound = (target) => {
    if (target && !outboundRequests.includes(target)) outboundRequests.push(target)
  }
  const recordError = (detail) => {
    if (detail && !runtimeErrors.includes(detail)) runtimeErrors.push(detail)
  }

  const swMonitor = deps.swMonitor ?? createServiceWorkerErrorMonitor(runtimeErrors)
  const attachedPages = new WeakSet()
  const pendingRouteTasks = new Set()
  let outboundProxy = null
  let localProbe = null
  let session = null
  let closing = false

  const attachPageListeners = (page) => {
    if (attachedPages.has(page)) return
    attachedPages.add(page)
    page.on('pageerror', (error) => {
      recordError(`pageerror (${page.url()}): ${error.message}`)
    })
    page.on('console', (message) => {
      if (message.type() === 'error') {
        recordError(`console.error (${page.url()}): ${message.text()}`)
      }
    })
    page.on('websocket', (socket) => {
      const wsUrl = socket.url()
      if (!isAllowedRealRunUrl(wsUrl)) recordOutbound(wsUrl)
    })
  }

  let hasPrimaryError = false
  let primaryError
  try {
    outboundProxy = await startProxy({
      onBlocked: recordOutbound,
      onError: recordError
    })
    localProbe = await startProbe({ title: 'T19 NetLog Probe' })
    session = await launchContext({
      rootDir,
      distDir,
      runId,
      headless: true,
      proxyServer: outboundProxy.url,
      hostResolverRules: LOCAL_ONLY_HOST_RESOLVER_RULES,
      enableNetLog: true,
      beforeContextClose: () => swMonitor.suspendWorkers(),
      onBeforeCleanup: async ({ netLogPath, browser }) => {
        await auditNetLog({
          netLogPath,
          browserEngine: browser.engine,
          expectedLocalUrl: localProbe.url,
          recordOutbound,
          recordError
        })
      },
      onContextCreated: async (context) => {
        context.setDefaultTimeout(15_000)
        for (const page of context.pages()) attachPageListeners(page)
        context.on('page', attachPageListeners)
        for (const worker of context.serviceWorkers()) swMonitor.attachWorker(worker)
        context.on('serviceworker', (worker) => swMonitor.attachWorker(worker))
        await swMonitor.attachBrowserCdp(context, { isClosing: () => closing })

        await context.route('**/*', (route) => {
          const task = (async () => {
            const url = route.request().url()
            if (!isAllowedRealRunUrl(url)) {
              recordOutbound(url)
              try {
                await route.abort('blockedbyclient')
              } catch (error) {
                if (!closing || !isExpectedTargetClosedError(error)) {
                  recordError(`route.abort failed for ${url}: ${formatError(error)}`)
                }
              }
              return
            }
            try {
              await route.continue()
            } catch (error) {
              if (!closing || !isExpectedTargetClosedError(error)) {
                recordError(`route.continue failed for ${url}: ${formatError(error)}`)
              }
            }
          })()
          const handledTask = task.then(
            () => {
              pendingRouteTasks.delete(handledTask)
            },
            (error) => {
              pendingRouteTasks.delete(handledTask)
              cleanupErrorObjects.push(new Error(`route handler: ${formatError(error)}`, { cause: error }))
            }
          )
          pendingRouteTasks.add(handledTask)
          return handledTask
        })

        context.on('request', (request) => {
          const url = request.url()
          if (!isAllowedRealRunUrl(url)) recordOutbound(url)
        })
      }
    })

    swMonitor.attachWorker(session.serviceWorker)
    await swMonitor.waitForPendingInstalls()

    const probePage = await session.context.newPage()
    try {
      await probePage.goto(localProbe.url, { waitUntil: 'domcontentloaded' })
      assert.equal(localProbe.wasPageServed(), true, 'controlled local NetLog probe must be served')
    } finally {
      try {
        await probePage.close()
      } catch (error) {
        cleanupErrorObjects.push(new Error(`probe page close: ${formatError(error)}`, { cause: error }))
      }
    }

    await fn(session)
    try {
      await swMonitor.collect(session.context)
    } catch (error) {
      cleanupErrorObjects.push(new Error(`sw collect: ${formatError(error)}`, { cause: error }))
    }
  } catch (error) {
    hasPrimaryError = true
    primaryError = error
    if (session) {
      try {
        await swMonitor.collect(session.context)
      } catch (collectError) {
        cleanupErrorObjects.push(new Error(`sw collect: ${formatError(collectError)}`, { cause: collectError }))
      }
    }
  } finally {
    closing = true
    if (session) {
      try {
        await session.close()
      } catch (error) {
        cleanupErrorObjects.push(new Error(`browser cleanup: ${formatError(error)}`, { cause: error }))
      }
    }
    if (localProbe) {
      try {
        await localProbe.close()
      } catch (error) {
        cleanupErrorObjects.push(new Error(`local probe cleanup: ${formatError(error)}`, { cause: error }))
      }
    }
    if (outboundProxy) {
      try {
        await outboundProxy.close()
      } catch (error) {
        cleanupErrorObjects.push(new Error(`outbound proxy cleanup: ${formatError(error)}`, { cause: error }))
      }
    }
    try {
      await swMonitor.waitForPendingInstalls()
    } catch (error) {
      cleanupErrorObjects.push(new Error(`sw install drain: ${formatError(error)}`, { cause: error }))
    }
    const settledRoutes = await Promise.allSettled([...pendingRouteTasks])
    for (const outcome of settledRoutes) {
      if (outcome.status === 'rejected') {
        cleanupErrorObjects.push(new Error(`route drain: ${formatError(outcome.reason)}`, { cause: outcome.reason }))
      }
    }
  }

  const failures = []
  const errorObjects = []
  if (outboundRequests.length > 0) {
    const msg = `Unexpected outbound request(s) (${outboundRequests.length}): ${outboundRequests.join(', ')}`
    failures.push(msg)
    errorObjects.push(new Error(msg))
  }
  if (runtimeErrors.length > 0) {
    const msg = `Unexpected runtime/console/SW error(s) (${runtimeErrors.length}):\n${runtimeErrors.join('\n')}`
    failures.push(msg)
    errorObjects.push(new Error(msg))
  }
  if (hasPrimaryError) {
    failures.push(formatError(primaryError))
    errorObjects.push(primaryError instanceof Error ? primaryError : new Error(String(primaryError)))
  }
  if (cleanupErrorObjects.length > 0) {
    failures.push(`Cleanup failed: ${cleanupErrorObjects.map(formatError).join('; ')}`)
    errorObjects.push(...cleanupErrorObjects)
  }
  if (errorObjects.length > 1) {
    throw new AggregateError(errorObjects, failures.join('\n'))
  }
  if (errorObjects.length === 1) {
    throw errorObjects[0]
  }
}

/** Unit-test double for Playwright: unroute hands pending routes to the next handler, so a late continue() rejects. */
export function createRoutingPage() {
  const routes = []
  const pending = new Set()
  const handlerErrors = []
  const log = []
  let closed = false
  return {
    log,
    handlerErrors,
    routes,
    close: () => { closed = true },
    isClosed: () => closed,
    async route(pattern, handler) { routes.push({ pattern, handler }) },
    async unroute(pattern, handler) {
      log.push('unroute')
      for (let i = routes.length - 1; i >= 0; i -= 1) {
        if (routes[i].pattern === pattern && (!handler || routes[i].handler === handler)) routes.splice(i, 1)
      }
      pending.clear()
    },
    request(continueRoute = async () => {}) {
      const route = {
        async continue() {
          if (closed) throw new Error('Target page, context or browser has been closed')
          if (!pending.has(route)) throw new Error('Route is already handled!')
          await continueRoute()
          pending.delete(route)
          log.push('continued')
        }
      }
      pending.add(route)
      const settled = Promise.resolve(routes.at(-1).handler(route)).catch((error) => { handlerErrors.push(error) })
      return settled
    }
  }
}
