import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { launchIsolatedExtensionContext } from '../testing/isolated-browser.mjs'
import {
  createServiceWorkerErrorMonitor,
  isAllowedRealRunUrl,
  parseNetLogOutboundRequests,
  startLocalFixtureServer,
  startLocalOutboundBlockingProxy
} from '../../scripts/verify-real-run.mjs'

function toError(value) {
  return value instanceof Error ? value : new Error(String(value))
}

function formatError(value) {
  return value instanceof Error ? value.message : String(value)
}

function isExpectedClosingError(error, closing) {
  if (!closing) return false
  const message = formatError(error)
  return /Target page, context or browser has been closed|Target closed|Session closed|Browser has been closed/i.test(
    message
  )
}

async function auditNetLogFile({
  netLogPath,
  browserEngine,
  expectedLocalUrl,
  recordOutboundRequest,
  recordRuntimeError
}) {
  if (!netLogPath) {
    recordRuntimeError('Chromium netlog auditing requires a non-empty netLogPath')
    return
  }
  if (!existsSync(netLogPath)) {
    recordRuntimeError(`Chromium netlog missing after browser close: ${netLogPath}`)
    return
  }
  let netlog = null
  try {
    netlog = JSON.parse(await readFile(netLogPath, 'utf8'))
  } catch (error) {
    recordRuntimeError(`Failed to parse Chromium netlog (${netLogPath}): ${formatError(error)}`)
    return
  }
  if (!netlog || typeof netlog !== 'object' || !Array.isArray(netlog.events) || netlog.events.length === 0) {
    recordRuntimeError(`Chromium netlog has no recorded events: ${netLogPath}`)
    return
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

export async function runT18aIsolatedAudit({
  rootDir = process.cwd(),
  distDir = process.env.CURATOR_DIST_DIR || path.join(rootDir, 'dist'),
  startProxy = startLocalOutboundBlockingProxy,
  startFixture = startLocalFixtureServer,
  launchSession = launchIsolatedExtensionContext,
  createSwMonitor = createServiceWorkerErrorMonitor,
  auditNetLog = auditNetLogFile,
  visitProbe = true,
  runScenario
}) {
  const blockedOutbound = []
  const netLogViolations = []
  const runtimeErrors = []
  const cleanupErrors = []
  const pendingRoutes = new Set()
  const attachedPages = new WeakSet()

  let fixture = null
  let proxy = null
  let swMonitor = null
  let session = null
  let closing = false
  let hasPrimaryError = false
  let primaryError

  const trackRouteTask = (promise) => {
    const wrapped = Promise.resolve(promise)
      .catch((error) => {
        if (!isExpectedClosingError(error, closing)) {
          runtimeErrors.push(`route error: ${formatError(error)}`)
        }
      })
      .finally(() => {
        pendingRoutes.delete(wrapped)
      })
    pendingRoutes.add(wrapped)
    return wrapped
  }

  const attachPageListeners = (page) => {
    if (!page || attachedPages.has(page)) return
    attachedPages.add(page)
    page.on('pageerror', (error) => runtimeErrors.push(`pageerror (${page.url()}): ${error.message}`))
    page.on('console', (message) => {
      if (message.type() === 'error') {
        runtimeErrors.push(`console.error (${page.url()}): ${message.text()}`)
      }
    })
    page.on('websocket', (socket) => {
      const wsUrl = socket.url()
      if (!isAllowedRealRunUrl(wsUrl)) {
        blockedOutbound.push({ method: 'WEBSOCKET', url: wsUrl })
      }
    })
  }

  try {
    fixture = await startFixture({
      marker: 't18a-netlog-probe',
      title: 'T18a Local NetLog Probe'
    })
    proxy = await startProxy({
      onBlocked: (entry) => blockedOutbound.push(entry),
      onError: (error) => runtimeErrors.push(`proxy error: ${formatError(error)}`)
    })
    swMonitor = createSwMonitor(runtimeErrors)

    session = await launchSession({
      rootDir,
      distDir,
      runPrefix: 't18a-open-tabs',
      headless: true,
      enableNetLog: true,
      proxyServer: proxy.url,
      hostResolverRules: 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
      onContextCreated: async (context) => {
        for (const p of context.pages()) attachPageListeners(p)
        context.on('page', attachPageListeners)
        for (const worker of context.serviceWorkers()) swMonitor.attachWorker(worker)
        context.on('serviceworker', (worker) => swMonitor.attachWorker(worker))
        await swMonitor.attachBrowserCdp(context, { isClosing: () => closing })
      },
      onBeforeCleanup: async ({ netLogPath, browser }) => {
        try {
          if (!fixture.wasPageServed()) {
            runtimeErrors.push(`Exclusive local fixture probe was never served: ${fixture.url}`)
          }
        } catch (servedError) {
          cleanupErrors.push(toError(servedError))
        }
        await auditNetLog({
          netLogPath,
          browserEngine: browser?.engine,
          expectedLocalUrl: fixture.url,
          recordOutboundRequest: (url) => netLogViolations.push(url),
          recordRuntimeError: (message) => runtimeErrors.push(message)
        })
      }
    })

    if (visitProbe) {
      let probePage = null
      let probeReadError = null
      let probeCloseError = null
      try {
        probePage = await session.context.newPage()
        attachPageListeners(probePage)
        await probePage.goto(fixture.url, { waitUntil: 'domcontentloaded' })
        const title = await probePage.title()
        assert.match(title, /T18a Local NetLog Probe/)
      } catch (error) {
        probeReadError = toError(error)
      } finally {
        if (probePage) {
          try {
            await probePage.close()
          } catch (error) {
            probeCloseError = toError(error)
          }
        }
      }
      if (probeReadError && probeCloseError) {
        throw new AggregateError([probeReadError, probeCloseError], 'Probe visit and close both failed')
      }
      if (probeReadError) throw probeReadError
      if (probeCloseError) throw probeCloseError
    }

    await runScenario({ session, fixture, attachPageListeners, trackRouteTask })
  } catch (error) {
    hasPrimaryError = true
    primaryError = error
  } finally {
    if (session && swMonitor) {
      try {
        await swMonitor.collect(session.context)
      } catch (error) {
        cleanupErrors.push(toError(error))
      }
    }
    closing = true
    if (session) {
      try {
        await session.close()
      } catch (error) {
        cleanupErrors.push(toError(error))
      }
    }
    if (swMonitor) {
      try {
        await swMonitor.waitForPendingInstalls()
      } catch (error) {
        cleanupErrors.push(toError(error))
      }
    }
    while (pendingRoutes.size > 0) {
      const batch = [...pendingRoutes]
      await Promise.allSettled(batch)
    }
    if (proxy) {
      if (Array.isArray(proxy.blockedRequests) && proxy.blockedRequests.length > 0 && blockedOutbound.length === 0) {
        blockedOutbound.push(...proxy.blockedRequests)
      }
      try {
        await proxy.close()
      } catch (error) {
        cleanupErrors.push(toError(error))
      }
    }
    if (fixture) {
      try {
        await fixture.close()
      } catch (error) {
        cleanupErrors.push(toError(error))
      }
    }
  }

  const errors = []
  if (hasPrimaryError) errors.push(toError(primaryError))
  for (const err of cleanupErrors) errors.push(toError(err))
  if (runtimeErrors.length > 0) {
    errors.push(new Error(`Runtime/SW/console errors: ${runtimeErrors.join('; ')}`))
  }
  if (blockedOutbound.length > 0) {
    errors.push(new Error(`Blocked outbound proxy requests: ${JSON.stringify(blockedOutbound)}`))
  }
  if (netLogViolations.length > 0) {
    errors.push(new Error(`NetLog outbound violations: ${JSON.stringify(netLogViolations)}`))
  }
  if (errors.length === 1) throw errors[0]
  if (errors.length > 1) throw new AggregateError(errors, `Multiple audit failures (${errors.length})`)
}

export function createFakeContext() {
  const ctx = new EventEmitter()
  ctx.pages = () => []
  ctx.serviceWorkers = () => []
  ctx.newPage = async () => {
    const page = new EventEmitter()
    page.url = () => 'http://127.0.0.1/probe'
    page.goto = async () => {}
    page.title = async () => 'T18a Local NetLog Probe'
    page.close = async () => {}
    return page
  }
  return ctx
}

export function createMockHarnessDeps({
  served = true,
  servedThrows = false,
  closeThrows = false,
  onAudit = () => {}
} = {}) {
  const closed = []
  const order = []
  const ctx = createFakeContext()
  return {
    closed,
    order,
    startFixture: async () => ({
      url: 'http://127.0.0.1:41234/fixture/t18a',
      wasPageServed: () => {
        if (servedThrows) throw new Error('WAS_SERVED_THROW')
        return served
      },
      close: async () => {
        closed.push('fixture')
      }
    }),
    startProxy: async ({ onBlocked, onError }) => ({
      url: 'http://127.0.0.1:41235',
      blockedRequests: [],
      triggerBlocked: (entry) => onBlocked?.(entry),
      triggerError: (err) => onError?.(err),
      close: async () => {
        closed.push('proxy')
      }
    }),
    createSwMonitor: () => ({
      attachWorker: () => {},
      attachBrowserCdp: async () => {},
      collect: async () => {
        order.push('sw.collect')
      },
      waitForPendingInstalls: async () => {
        order.push('sw.wait')
      }
    }),
    launchSession: async ({ onContextCreated, onBeforeCleanup }) => {
      await onContextCreated(ctx)
      return {
        context: ctx,
        close: async () => {
          order.push('session.close')
          await onBeforeCleanup({ netLogPath: '/fake/netlog.json', browser: { engine: 'ego-lite' } })
          if (closeThrows) throw new Error('SESSION_CLOSE_FAIL')
        }
      }
    },
    auditNetLog: async (opts) => {
      onAudit(opts)
    }
  }
}

export async function installT18aPopupMocks(page, { tabs, groups = [], barTitle = '' }) {
  await page.addInitScript(
    ({ initialTabs, initialGroups, barTitle }) => {
      const liveTabs = initialTabs.map((t) => ({ ...t }))
      const liveGroups = initialGroups.map((g) => ({ ...g }))
      const calls = {
        bookmarksCreate: 0,
        bookmarksRemove: 0,
        bookmarksRemoveTree: 0,
        bookmarksUpdate: 0,
        bookmarksMove: 0,
        tabsRemove: 0,
        removedTabIds: []
      }
      const faults = {
        failNthBookmarkCreate: 0,
        bookmarkCreateCounter: 0,
        navigateTabOnFirstBookmarkCreate: null,
        setPendingUrlOnFirstBookmarkCreate: null,
        blockFolderRemove: false,
        deferRemoveOnce: false,
        releaseDeferredRemove: null,
        deferredRemoveStarted: false,
        failGetTreeOnce: false,
        deferGetTreeOnce: false,
        releaseDeferredGetTree: null
      }
      const createdFolderIds = new Set()
      window.__t18a = { liveTabs, liveGroups, calls, faults }

      if (typeof chrome !== 'undefined' && chrome.permissions) {
        const origContains = chrome.permissions.contains.bind(chrome.permissions)
        chrome.permissions.contains = (perms, cb) => {
          if (
            Array.isArray(perms?.permissions) &&
            (perms.permissions.includes('tabs') || perms.permissions.includes('tabGroups'))
          ) {
            if (cb) { cb(true); return }
            return Promise.resolve(true)
          }
          return origContains(perms, cb)
        }
      }

      if (typeof chrome !== 'undefined' && chrome.tabs) {
        chrome.tabs.query = (_queryInfo, cb) => {
          const list = liveTabs.map((t) => ({ ...t }))
          if (cb) { cb(list); return }
          return Promise.resolve(list)
        }
        chrome.tabs.get = (tabId, cb) => {
          const found = liveTabs.find((t) => t.id === tabId)
          if (!found) {
            const err = new Error(`No tab with id: ${tabId}`)
            if (cb) { throw err }
            return Promise.reject(err)
          }
          const copy = { ...found }
          if (cb) { cb(copy); return }
          return Promise.resolve(copy)
        }
        chrome.tabs.remove = (ids, cb) => {
          const list = Array.isArray(ids) ? ids : [ids]
          calls.tabsRemove += 1
          calls.removedTabIds.push(...list)
          for (const id of list) {
            const idx = liveTabs.findIndex((t) => t.id === id)
            if (idx >= 0) liveTabs.splice(idx, 1)
          }
          if (cb) { cb(); return }
          return Promise.resolve()
        }
      }

      if (typeof chrome !== 'undefined') {
        chrome.tabGroups = {
          ...(chrome.tabGroups || {}),
          query: (_info, cb) => {
            const list = liveGroups.map((g) => ({ ...g }))
            if (cb) { cb(list); return }
            return Promise.resolve(list)
          }
        }
      }

      if (typeof chrome !== 'undefined' && chrome.bookmarks) {
        const origCreate = chrome.bookmarks.create.bind(chrome.bookmarks)
        const origRemove = chrome.bookmarks.remove.bind(chrome.bookmarks)
        const origRemoveTree = chrome.bookmarks.removeTree.bind(chrome.bookmarks)
        const origUpdate = chrome.bookmarks.update.bind(chrome.bookmarks)
        const origMove = chrome.bookmarks.move.bind(chrome.bookmarks)
        const nativeGetTree = chrome.bookmarks.getTree.bind(chrome.bookmarks)
        // The browser names its root folders in its own language; barTitle pins that name on any machine.
        const withBarTitle = (tree) => {
          if (barTitle) tree[0].children[0].title = barTitle
          return tree
        }
        const origGetTree = (cb) => cb ? nativeGetTree((tree) => cb(withBarTitle(tree))) : nativeGetTree().then(withBarTitle)

        chrome.bookmarks.getTree = (cb) => {
          if (faults.failGetTreeOnce) {
            faults.failGetTreeOnce = false
            throw new Error('READ_TREE_FAIL')
          }
          if (faults.deferGetTreeOnce && cb) {
            faults.deferGetTreeOnce = false
            origGetTree((tree) => {
              faults.releaseDeferredGetTree = () => {
                faults.releaseDeferredGetTree = null
                cb(tree)
              }
            })
            return undefined
          }
          return cb ? origGetTree(cb) : origGetTree()
        }

        chrome.bookmarks.create = (details, cb) => {
          calls.bookmarksCreate += 1
          if (details && details.url) {
            faults.bookmarkCreateCounter += 1
            if (faults.failNthBookmarkCreate > 0 && faults.bookmarkCreateCounter === faults.failNthBookmarkCreate) {
              const err = new Error('TEST_INTERNAL_WRITE_FAILED')
              if (cb) { throw err }
              return Promise.reject(err)
            }
            if (faults.navigateTabOnFirstBookmarkCreate && faults.bookmarkCreateCounter === 1) {
              const { tabId, newUrl } = faults.navigateTabOnFirstBookmarkCreate
              const target = liveTabs.find((t) => t.id === tabId)
              if (target) target.url = newUrl
              faults.navigateTabOnFirstBookmarkCreate = null
            }
            if (faults.setPendingUrlOnFirstBookmarkCreate && faults.bookmarkCreateCounter === 1) {
              const { tabId, pendingUrl } = faults.setPendingUrlOnFirstBookmarkCreate
              const target = liveTabs.find((t) => t.id === tabId)
              if (target) target.pendingUrl = pendingUrl
              faults.setPendingUrlOnFirstBookmarkCreate = null
            }
          }
          const trackFolder = (node) => {
            if (node && !node.url && node.id) createdFolderIds.add(String(node.id))
            return node
          }
          if (cb) {
            return origCreate(details, (node) => cb(trackFolder(node)))
          }
          return Promise.resolve(origCreate(details)).then(trackFolder)
        }
        chrome.bookmarks.remove = (id, cb) => {
          calls.bookmarksRemove += 1
          if (faults.blockFolderRemove && createdFolderIds.has(String(id))) {
            const err = new Error('FOLDER_REMOVE_ERROR')
            if (cb) { throw err }
            return Promise.reject(err)
          }
          if (faults.deferRemoveOnce) {
            faults.deferRemoveOnce = false
            faults.deferredRemoveStarted = true
            const gate = new Promise((resolve) => {
              faults.releaseDeferredRemove = resolve
            })
            const run = gate.then(() => origRemove(id))
            if (cb) {
              void run.then(() => cb())
              return
            }
            return run
          }
          return cb ? origRemove(id, cb) : origRemove(id)
        }
        chrome.bookmarks.removeTree = (id, cb) => {
          calls.bookmarksRemoveTree += 1
          return cb ? origRemoveTree(id, cb) : origRemoveTree(id)
        }
        chrome.bookmarks.update = (id, changes, cb) => {
          calls.bookmarksUpdate += 1
          return cb ? origUpdate(id, changes, cb) : origUpdate(id, changes)
        }
        chrome.bookmarks.move = (id, dest, cb) => {
          calls.bookmarksMove += 1
          return cb ? origMove(id, dest, cb) : origMove(id, dest)
        }
      }
    },
    { initialTabs: tabs, initialGroups: groups, barTitle }
  )
}
