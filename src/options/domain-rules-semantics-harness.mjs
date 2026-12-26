import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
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

function formatError(error) {
  if (error instanceof Error) return error.stack || error.message
  return String(error)
}

export async function auditNetLogFile({
  netLogPath,
  browserEngine,
  expectedLocalUrl = null,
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

function collectCombinedErrors({
  hasPrimaryError = false,
  primaryError = null,
  cleanupErrors = [],
  runtimeErrors = [],
  blockedOutbound = [],
  netLogViolations = []
}) {
  const errors = []
  if (hasPrimaryError) errors.push(primaryError)
  for (const cleanupError of cleanupErrors) {
    errors.push(cleanupError instanceof Error ? cleanupError : new Error(String(cleanupError)))
  }
  if (runtimeErrors.length > 0) {
    errors.push(new Error(`Runtime/SW/probe errors: ${runtimeErrors.join('; ')}`))
  }
  if (blockedOutbound.length > 0) {
    errors.push(new Error(`Blocked outbound proxy requests: ${JSON.stringify(blockedOutbound)}`))
  }
  if (netLogViolations.length > 0) {
    errors.push(new Error(`NetLog outbound violations: ${JSON.stringify(netLogViolations)}`))
  }
  if (errors.length === 0) return { hasError: false, error: null }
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
  let primaryError = null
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

export async function runDomainRulesAuditLifecycle({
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
  const swMonitor = createSwMonitor(runtimeErrors)

  let proxy = null
  let fixture = null
  let session = null
  let closing = false
  let hasPrimaryError = false
  let primaryError = null
  const cleanupErrors = []

  const attachedPages = new WeakSet()
  const attachPageListeners = (page) => {
    if (!page || attachedPages.has(page)) return
    attachedPages.add(page)
    page.on('pageerror', (error) => runtimeErrors.push(`pageerror (${page.url()}): ${error.message}`))
    page.on('console', (message) => {
      if (message.type() === 'error') runtimeErrors.push(`console.error (${page.url()}): ${message.text()}`)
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
    fixture = await startFixture({
      marker: 't12b-netlog-probe',
      title: 'T12b Local NetLog Probe'
    })
    session = await launchSession({
      rootDir,
      distDir,
      runPrefix: 'domain-rules-t12b',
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
        let served = false
        let servedCheckError = null
        try {
          served = Boolean(fixture.wasPageServed())
        } catch (error) {
          servedCheckError = error
          runtimeErrors.push(`Local fixture probe status check failed: ${formatError(error)}`)
        }
        if (!servedCheckError && !served) {
          runtimeErrors.push(`Local fixture probe was not served: ${fixture.url}`)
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
    await runScenario({ session, fixture, attachPageListeners })
  } catch (error) {
    hasPrimaryError = true
    primaryError = error
  } finally {
    if (session) {
      try {
        await swMonitor.collect(session.context)
      } catch (error) {
        cleanupErrors.push(error)
      }
    }
    closing = true
    if (session) {
      try {
        await session.close()
      } catch (error) {
        cleanupErrors.push(error)
      }
    }
    try {
      await swMonitor.waitForPendingInstalls()
    } catch (error) {
      cleanupErrors.push(error)
    }
    if (proxy) {
      try {
        await proxy.close()
      } catch (error) {
        cleanupErrors.push(error)
      }
    }
    if (fixture) {
      try {
        await fixture.close()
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

  return { blockedOutbound, netLogViolations, runtimeErrors }
}

/** Fully open means nothing clipped, nothing scrolled inside and no transition left on the disclosure around `node`. */
function isDisclosureOpenAt(node) {
  const inner = node.closest('.t-acc-panel-inner')
  return inner.scrollTop === 0 && inner.scrollHeight - inner.clientHeight <= 1 &&
    getComputedStyle(inner).opacity === '1' &&
    [inner, inner.parentElement].every((element) => element.getAnimations().length === 0)
}

export function isDisclosureSettled(content) {
  return content.evaluate(isDisclosureOpenAt)
}

export async function waitForDisclosureSettled(content) {
  await content.page().waitForFunction(isDisclosureOpenAt, await content.elementHandle())
}

/** Measures in one frame; `y` adds back every ancestor scroll, so only a real layout shift can change it. */
export function measureFormLayout(form, selectors) {
  return form.evaluate((root, entries) => Object.fromEntries(entries.map(([name, selector]) => {
    const element = root.querySelector(selector)
    const rect = element.getBoundingClientRect()
    let scrolled = 0
    for (let node = element.parentElement; node; node = node.parentElement) scrolled += node.scrollTop
    return [name, {
      y: rect.y + scrolled,
      viewportY: rect.y,
      inForm: rect.y - root.getBoundingClientRect().y,
      height: rect.height,
      clipped: Math.max(0, ...[element, ...element.children].map((node) => node.scrollHeight - node.clientHeight))
    }]
  })), Object.entries(selectors))
}

/** Runs in the page: pauses the menu's exit once it starts as `window.__menuExit`, which rejects after `limitMs`. */
export function holdMenuExit(popup, limitMs) {
  window.__menuExit = new Promise((resolve, reject) => {
    let frame = 0
    const limit = setTimeout(() => {
      cancelAnimationFrame(frame)
      reject(new Error(`The menu did not start an animated exit within ${limitMs}ms`))
    }, limitMs)
    const settle = (exits) => {
      clearTimeout(limit)
      resolve(exits)
    }
    const hold = () => {
      if (!popup.isConnected) return settle([])
      const exits = popup.hasAttribute('data-ending-style') ? popup.getAnimations() : []
      if (!exits.length) {
        frame = requestAnimationFrame(hold)
        return
      }
      exits.forEach((item) => item.pause())
      settle(exits)
    }
    hold()
  })
  // The awaiting evaluate reports the rejection; this only avoids a duplicate unhandled one.
  window.__menuExit.catch(() => {})
}
