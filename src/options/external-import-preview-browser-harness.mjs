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
  /Target page, context or browser has been closed|Target closed|Browser has been closed|Connection closed|Session closed|Route is already handled/i

export function formatError(error) {
  return error instanceof Error ? error.message : String(error)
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

export async function withIsolatedOptionsSession(fn, deps = {}) {
  const rootDir = process.cwd()
  const distDir = process.env.CURATOR_DIST_DIR || path.join(rootDir, 'dist')
  const startProxy = deps.startProxy ?? startLocalOutboundBlockingProxy
  const startProbe = deps.startProbe ?? startLocalFixtureServer
  const launchContext = deps.launchContext ?? launchIsolatedExtensionContext
  const runId = createIsolatedRunId('t10b')
  const outboundRequests = []
  const runtimeErrors = []
  const cleanupErrorObjects = []

  const recordOutbound = (target) => {
    if (target && !outboundRequests.includes(target)) outboundRequests.push(target)
  }
  const recordError = (detail) => {
    if (detail && !runtimeErrors.includes(detail)) runtimeErrors.push(detail)
  }

  const swMonitor = (deps.createSwMonitor ?? createServiceWorkerErrorMonitor)(runtimeErrors)
  const attachedPages = new WeakSet()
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
  // Each step reports its own failure, so none can replace the primary error or skip a later step.
  const attemptCleanup = async (label, task) => {
    try {
      await task()
    } catch (error) {
      cleanupErrorObjects.push(new Error(`${label}: ${formatError(error)}`, { cause: error }))
    }
  }

  try {
    outboundProxy = await startProxy({
      onBlocked: recordOutbound,
      onError: recordError
    })
    localProbe = await startProbe({ title: 'T10b NetLog Probe' })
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

        await context.route('**/*', async (route) => {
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
        })

        context.on('request', (request) => {
          const url = request.url()
          if (!isAllowedRealRunUrl(url)) recordOutbound(url)
        })
      }
    })

    swMonitor.attachWorker(session.serviceWorker)
    await swMonitor.waitForPendingInstalls()

    // Trigger one controlled local probe request so NetLog is proven non-empty and active.
    const probePage = await session.context.newPage()
    try {
      await probePage.goto(localProbe.url, { waitUntil: 'domcontentloaded' })
      assert.equal(localProbe.wasPageServed(), true, 'controlled local NetLog probe must be served')
    } finally {
      await attemptCleanup('probe page cleanup', () => probePage.close())
    }

    await fn(session)
  } catch (error) {
    hasPrimaryError = true
    primaryError = error
  }

  if (session) await attemptCleanup('service worker error collection', () => swMonitor.collect(session.context))
  closing = true
  if (session) await attemptCleanup('browser cleanup', () => session.close())
  if (localProbe) await attemptCleanup('local probe cleanup', () => localProbe.close())
  if (outboundProxy) await attemptCleanup('outbound proxy cleanup', () => outboundProxy.close())
  await attemptCleanup('service worker install drain', () => swMonitor.waitForPendingInstalls())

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
