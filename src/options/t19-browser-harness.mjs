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
