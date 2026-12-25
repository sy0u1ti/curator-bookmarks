import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  cleanupIsolatedRunDir,
  createExclusiveIsolatedDir,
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

export const formatError = (error) => (error instanceof Error ? error.message : String(error))

export function createDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function auditNetLogFile({
  netLogPath,
  browserEngine,
  expectedLocalUrl,
  recordOutboundRequest,
  recordRuntimeError
}) {
  if (!netLogPath) return recordRuntimeError('Chromium netlog auditing requires a non-empty netLogPath')
  if (!existsSync(netLogPath)) return recordRuntimeError(`Chromium netlog missing after browser close: ${netLogPath}`)
  let netlog = null
  try {
    netlog = JSON.parse(await readFile(netLogPath, 'utf8'))
  } catch (error) {
    return recordRuntimeError(`Failed to parse Chromium netlog (${netLogPath}): ${formatError(error)}`)
  }
  if (!netlog || typeof netlog !== 'object' || !Array.isArray(netlog.events) || netlog.events.length === 0) {
    return recordRuntimeError(`Chromium netlog has no recorded events: ${netLogPath}`)
  }
  try {
    const forbiddenUrls = parseNetLogOutboundRequests(netlog, {
      allowEgoLiteBuiltInUpdateProbe: browserEngine === 'ego-lite',
      expectedLocalUrl
    })
    for (const url of forbiddenUrls) recordOutboundRequest(url)
  } catch (error) {
    recordRuntimeError(`Invalid Chromium netlog (${netLogPath}): ${formatError(error)}`)
  }
}

function collectCombinedErrors({
  hasPrimaryError = false,
  primaryError = undefined,
  cleanupErrors = [],
  runtimeErrors = [],
  blockedOutbound = [],
  netLogViolations = []
}) {
  const errors = []
  if (hasPrimaryError) errors.push(primaryError)
  for (const err of cleanupErrors) errors.push(err instanceof Error ? err : new Error(String(err)))
  if (runtimeErrors.length > 0) errors.push(new Error(`Runtime/SW/console errors: ${runtimeErrors.join('; ')}`))
  if (blockedOutbound.length > 0) errors.push(new Error(`Blocked outbound proxy requests: ${JSON.stringify(blockedOutbound)}`))
  if (netLogViolations.length > 0) errors.push(new Error(`NetLog outbound violations: ${JSON.stringify(netLogViolations)}`))
  if (errors.length === 0) return { hasError: false, error: undefined }
  return {
    hasError: true,
    error: errors.length === 1 ? errors[0] : new AggregateError(errors, `Multiple failures (${errors.length})`)
  }
}

export async function withIsolatedTempDir(
  prefix,
  fn,
  {
    createDir = () => createExclusiveIsolatedDir(process.cwd(), createIsolatedRunId(prefix)),
    cleanupDir = cleanupIsolatedRunDir
  } = {}
) {
  let tmpDir = null
  let result
  let hasPrimaryError = false
  let primaryError
  const cleanupErrors = []
  try {
    tmpDir = await createDir()
    result = await fn(tmpDir)
  } catch (error) {
    hasPrimaryError = true
    primaryError = error
  } finally {
    if (tmpDir !== null) {
      try {
        await cleanupDir(tmpDir)
      } catch (error) {
        cleanupErrors.push(error)
      }
    }
  }
  const combined = collectCombinedErrors({ hasPrimaryError, primaryError, cleanupErrors })
  if (combined.hasError) throw combined.error
  return result
}

export async function runAvailabilityRerunAuditLifecycle({
  rootDir = process.cwd(),
  distDir = process.env.CURATOR_DIST_DIR || path.join(rootDir, 'dist'),
  startProxy = startLocalOutboundBlockingProxy,
  startFixture = startLocalFixtureServer,
  launchSession = launchIsolatedExtensionContext,
  createSwMonitor = createServiceWorkerErrorMonitor,
  auditNetLog = auditNetLogFile,
  runScenario
}) {
  const blockedOutbound = []
  const netLogViolations = []
  const runtimeErrors = []
  const cleanupErrors = []
  const swMonitor = createSwMonitor(runtimeErrors)

  let proxy = null
  let fixture = null
  let session = null
  let appPage = null
  let probePage = null
  let closing = false
  let hasPrimaryError = false
  let primaryError
  const attachedPages = new WeakSet()

  const attachPageListeners = (page) => {
    if (attachedPages.has(page)) return
    attachedPages.add(page)
    page.on('pageerror', (error) => runtimeErrors.push(`pageerror(${page.url()}): ${formatError(error)}`))
    page.on('console', (msg) => {
      if (msg.type() === 'error') runtimeErrors.push(`console.error(${page.url()}): ${msg.text()}`)
    })
    page.on('websocket', (socket) => {
      const wsUrl = socket.url()
      if (!isAllowedRealRunUrl(wsUrl)) blockedOutbound.push({ method: 'WEBSOCKET', url: wsUrl })
    })
  }

  try {
    proxy = await startProxy({
      onBlocked: (entry) => blockedOutbound.push(entry),
      onError: (error) => runtimeErrors.push(`proxy error: ${formatError(error)}`)
    })
    fixture = await startFixture({ marker: 't11a-netlog-probe', title: 'T11a Local NetLog Probe' })
    session = await launchSession({
      rootDir,
      distDir,
      runPrefix: 'availability-rerun',
      headless: true,
      enableNetLog: true,
      proxyServer: proxy.url,
      hostResolverRules: 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
      onContextCreated: async (context) => {
        for (const existingPage of context.pages()) attachPageListeners(existingPage)
        context.on('page', attachPageListeners)
        for (const worker of context.serviceWorkers()) swMonitor.attachWorker(worker)
        context.on('serviceworker', (worker) => swMonitor.attachWorker(worker))
        await swMonitor.attachBrowserCdp(context, { isClosing: () => closing })
      },
      onBeforeCleanup: async ({ netLogPath, browser }) => {
        if (fixture && !fixture.wasPageServed?.()) {
          runtimeErrors.push(`Local fixture probe was not served: ${fixture.url}`)
        }
        await auditNetLog({
          netLogPath,
          browserEngine: browser?.engine,
          expectedLocalUrl: fixture ? fixture.url : null,
          recordOutboundRequest: (url) => netLogViolations.push(url),
          recordRuntimeError: (message) => runtimeErrors.push(message)
        })
      }
    })

    const openManagedPage = async (kind) => {
      const page = await session.context.newPage()
      attachPageListeners(page)
      if (kind === 'probe') probePage = page
      else appPage = page
      return page
    }

    await runScenario({ session, fixture, proxy, openManagedPage })
  } catch (error) {
    hasPrimaryError = true
    primaryError = error
  } finally {
    for (const [label, targetPage] of [['probe page', probePage], ['app page', appPage]]) {
      if (!targetPage) continue
      try {
        if (typeof targetPage.isClosed !== 'function' || !targetPage.isClosed()) await targetPage.close()
      } catch (error) {
        cleanupErrors.push(new Error(`Failed to close ${label}: ${formatError(error)}`, { cause: error }))
      }
    }
    if (session?.context) {
      try {
        await swMonitor.collect(session.context)
      } catch (error) {
        cleanupErrors.push(error)
      }
    }
    closing = true
    for (const step of [
      () => session?.close(),
      () => swMonitor.waitForPendingInstalls(),
      () => fixture?.close(),
      () => proxy?.close()
    ]) {
      try {
        await step()
      } catch (error) {
        cleanupErrors.push(error)
      }
    }
  }

  const combined = collectCombinedErrors({
    hasPrimaryError,
    primaryError,
    cleanupErrors,
    runtimeErrors,
    blockedOutbound,
    netLogViolations
  })
  if (combined.hasError) throw combined.error
}

export function writeFakeNetLog(file, urls) {
  const list = Array.isArray(urls) ? urls : [urls]
  return writeFile(
    file,
    JSON.stringify({
      constants: { logEventTypes: { URL_REQUEST_START_JOB: 10 } },
      events: list.map((url, idx) => ({ source: { id: idx + 1 }, type: 10, phase: 1, params: { url } }))
    }),
    'utf8'
  )
}

export function createFakeAuditContext({
  fixtureUrl,
  netLogPath,
  wasPageServed,
  workers = [],
  onProbeClose = async () => {},
  onAppClose = async () => {},
  onSessionClose = async () => {}
}) {
  const events = []
  const ctx = new EventEmitter()
  ctx.pages = () => []
  ctx.serviceWorkers = () => workers
  ctx.browser = () => ({
    newBrowserCDPSession: async () => {
      const cdp = new EventEmitter()
      cdp.send = async (method) => (method === 'Target.getTargets' ? { targetInfos: [] } : {})
      cdp.detach = async () => {}
      return cdp
    }
  })
  let created = 0
  ctx.newPage = async () => {
    created += 1
    const isProbe = created === 1
    const fakePage = new EventEmitter()
    fakePage.url = () => (isProbe ? fixtureUrl : 'chrome-extension://fake-ext/src/options/options.html')
    let closed = false
    fakePage.isClosed = () => closed
    fakePage.close = async () => {
      events.push(isProbe ? 'close-probe-page' : 'close-app-page')
      closed = true
      await (isProbe ? onProbeClose() : onAppClose())
    }
    return fakePage
  }
  return {
    events,
    options: {
      startProxy: async () => ({ url: 'http://127.0.0.1:1', close: async () => {} }),
      startFixture: async () => ({ url: fixtureUrl, wasPageServed: () => wasPageServed, close: async () => {} }),
      launchSession: async ({ onContextCreated, onBeforeCleanup }) => {
        await onContextCreated(ctx)
        return {
          context: ctx,
          extensionId: 'fake-ext',
          close: async () => {
            events.push('session.close')
            try {
              await onSessionClose()
            } finally {
              await onBeforeCleanup({ netLogPath, browser: { engine: 'ego-lite' } })
            }
          }
        }
      }
    }
  }
}

export async function installAvailabilityTestHarness(page) {
  await page.addInitScript(() => {
    const addedListeners = new Set()
    const removedListeners = new Set()
    const requestHistory = []
    let grantedOrigins = []
    let getAllError = ''
    let requestMode = 'allow'
    let pendingRequest = null
    let bookmarkWriteCount = 0
    let holdContains = false
    let heldContains = null
    const containsHistory = []

    const makeCallback = (cb, value) => {
      if (typeof cb === 'function') queueMicrotask(() => cb(value))
      return Promise.resolve(value)
    }

    const origBookmarks = chrome.bookmarks
    for (const method of ['create', 'update', 'remove', 'removeTree', 'move']) {
      if (typeof origBookmarks?.[method] !== 'function') continue
      const bound = origBookmarks[method].bind(origBookmarks)
      origBookmarks[method] = (...args) => {
        bookmarkWriteCount += 1
        return bound(...args)
      }
    }

    const hasPattern = (origin) => {
      if (grantedOrigins.includes('<all_urls>') || grantedOrigins.includes('*://*/*')) return true
      if (grantedOrigins.includes('http://*/*') && grantedOrigins.includes('https://*/*')) return true
      return grantedOrigins.includes(origin)
    }

    const makeEvent = (set) => ({
      addListener: (fn) => set.add(fn),
      removeListener: (fn) => set.delete(fn),
      hasListener: (fn) => set.has(fn)
    })
    const patchedPermissions = Object.create(chrome.permissions, {
      getAll: {
        configurable: true,
        value: (cb) => {
          if (getAllError) throw new Error(getAllError)
          return makeCallback(cb, { permissions: [], origins: grantedOrigins.slice() })
        }
      },
      contains: {
        configurable: true,
        value: (query, cb) => {
          const origins = Array.isArray(query?.origins) ? query.origins : []
          containsHistory.push(origins.slice())
          if (holdContains) {
            holdContains = false
            heldContains = cb
            return undefined
          }
          return makeCallback(cb, origins.length > 0 && origins.every(hasPattern))
        }
      },
      request: {
        configurable: true,
        value: (query, cb) => {
          const origins = Array.isArray(query?.origins) ? query.origins.slice() : []
          requestHistory.push(origins.slice())
          const finish = (granted) => {
            if (granted) grantedOrigins = [...new Set([...grantedOrigins, ...origins])]
            if (typeof cb === 'function') cb(granted)
          }
          if (requestMode === 'deny') return makeCallback(cb, false)
          if (requestMode === 'hold') {
            return new Promise((resolve) => {
              pendingRequest = {
                origins,
                resolve: (granted) => {
                  pendingRequest = null
                  finish(granted)
                  resolve(granted)
                }
              }
            })
          }
          finish(true)
          return Promise.resolve(true)
        }
      },
      onAdded: { configurable: true, value: makeEvent(addedListeners) },
      onRemoved: { configurable: true, value: makeEvent(removedListeners) }
    })
    Object.defineProperty(chrome, 'permissions', { configurable: true, get: () => patchedPermissions })

    const origSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime)
    const deliverDelayed = (cb, payload, delayMs) =>
      cb
        ? (setTimeout(() => cb(payload), delayMs), undefined)
        : new Promise((resolve) => setTimeout(() => resolve(payload), delayMs))
    chrome.runtime.sendMessage = (message, ...rest) => {
      const cb = typeof rest[rest.length - 1] === 'function' ? rest[rest.length - 1] : null
      if (message?.type === 'availability:navigate' || message?.type === 'availability:probe') {
        const url = String(message.url || '')
        const isMissing = url.includes('gamma.example.net')
        const isUngrantedRedirect =
          url.includes('beta.example.net') && !hasPattern('https://redirect-target.example.org/*')
        const redirectTarget = 'https://redirect-target.example.org/landing'
        const statusCode = isMissing ? 404 : isUngrantedRedirect ? 302 : 200
        const result = isUngrantedRedirect
          ? { status: 'review', finalUrl: redirectTarget, detail: '目标重定向站点尚未授权', errorCode: 'ungranted-redirect' }
          : { status: isMissing ? 'failed' : 'available', finalUrl: url, detail: `HTTP ${statusCode}`, errorCode: isMissing ? 'http-404' : '' }
        if (message.type === 'availability:navigate') {
          result.networkEvidence = {
            requestSent: true,
            requestedUrl: url,
            statusUrl: url,
            method: 'GET',
            statusCode,
            finalResponseObserved: !isUngrantedRedirect,
            redirects: isUngrantedRedirect ? [{ from: url, to: redirectTarget, statusCode: 302 }] : [],
            timing: {}
          }
        }
        return deliverDelayed(cb, { ok: true, result }, message.type === 'availability:navigate' ? 15 : 10)
      }
      if (message?.type === 'availability:cancel') return makeCallback(cb, { ok: true })
      return origSendMessage(message, ...rest)
    }

    window.__t11aHarness = {
      setGetAllError(message) {
        getAllError = String(message || '')
      },
      setGrantedOrigins(nextOrigins, eventType = 'added') {
        const prev = new Set(grantedOrigins)
        grantedOrigins = [...nextOrigins]
        const next = new Set(grantedOrigins)
        const listeners = eventType === 'added' ? addedListeners : eventType === 'removed' ? removedListeners : null
        if (!listeners) return
        const diff = eventType === 'added'
          ? [...next].filter((origin) => !prev.has(origin))
          : [...prev].filter((origin) => !next.has(origin))
        for (const fn of listeners) fn({ permissions: [], origins: diff })
      },
      setRequestMode: (mode) => { requestMode = mode },
      hasPendingRequest: () => Boolean(pendingRequest),
      getLastRequestedOrigins: () => (requestHistory.length ? requestHistory[requestHistory.length - 1] : []),
      releasePendingRequest(granted) {
        if (!pendingRequest) throw new Error('No pending permission request to release')
        pendingRequest.resolve(Boolean(granted))
      },
      getContainsHistory: () => containsHistory.flat(),
      resetContainsHistory: () => { containsHistory.length = 0 },
      holdNextContains: () => { holdContains = true },
      hasHeldContains: () => Boolean(heldContains),
      releaseHeldContains(granted) {
        const release = heldContains
        heldContains = null
        release(Boolean(granted))
      },
      getBookmarkWriteCount: () => bookmarkWriteCount,
      resetBookmarkWriteCount: () => { bookmarkWriteCount = 0 }
    }
  })
}
