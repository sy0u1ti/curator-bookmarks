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

export const T12A_SCOPE_GROUP_ARIA = '整理范围'
export const T12A_SCOPE_ALL_ARIA = '整理范围：全部书签，按已启用规则扫描书签库中的全部书签'
export const T12A_SCOPE_INBOX_ARIA = '整理范围：待整理，仅扫描待整理清单中的书签'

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
  const runId = createIsolatedRunId('t12a')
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

  let primaryError = null
  try {
    outboundProxy = await startProxy({
      onBlocked: recordOutbound,
      onError: recordError
    })
    localProbe = await startProbe({ title: 'T12a NetLog Probe' })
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
          pendingRouteTasks.add(task)
          task.finally(() => pendingRouteTasks.delete(task))
          return task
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
  if (primaryError) {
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

export async function measureScopeToggleAlignment(page) {
  return page.evaluate((groupAria) => {
    const group = document.querySelector(`[aria-label="${groupAria}"]`)
    if (!group) throw new Error(`Toggle group "${groupAria}" not found`)
    const groupRect = group.getBoundingClientRect()
    const groupStyle = getComputedStyle(group)
    const borderTop = parseFloat(groupStyle.borderTopWidth) || 0
    const borderBottom = parseFloat(groupStyle.borderBottomWidth) || 0
    const padTop = parseFloat(groupStyle.paddingTop) || 0
    const padBottom = parseFloat(groupStyle.paddingBottom) || 0
    const innerTop = groupRect.top + borderTop + padTop
    const innerBottom = groupRect.bottom - borderBottom - padBottom
    const innerCenterY = (innerTop + innerBottom) / 2
    const groupCenterY = (groupRect.top + groupRect.bottom) / 2
    const pillStyle = getComputedStyle(group, '::before')
    const rootZoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1
    const pillHeight = (parseFloat(pillStyle.height) || 0) * rootZoom

    const buttons = Array.from(group.querySelectorAll('button'))
    return {
      groupRect: {
        top: groupRect.top,
        bottom: groupRect.bottom,
        height: groupRect.height,
        centerY: groupCenterY,
        innerHeight: innerBottom - innerTop,
        innerCenterY,
        pillHeight
      },
      items: buttons.map((button) => {
        const btnRect = button.getBoundingClientRect()
        const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT)
        let textNode = walker.nextNode()
        while (textNode && !textNode.nodeValue?.trim()) {
          textNode = walker.nextNode()
        }
        if (!textNode) throw new Error(`Button "${button.textContent}" has no text node`)
        const range = document.createRange()
        range.selectNodeContents(textNode)
        const textRect = range.getBoundingClientRect()
        const textCenterY = (textRect.top + textRect.bottom) / 2
        const btnCenterY = (btnRect.top + btnRect.bottom) / 2
        const style = getComputedStyle(button)
        return {
          text: (button.textContent || '').trim(),
          ariaLabel: button.getAttribute('aria-label') || '',
          pressed: button.getAttribute('aria-pressed') === 'true',
          btnHeight: btnRect.height,
          btnTop: btnRect.top,
          btnBottom: btnRect.bottom,
          btnCenterY,
          textTop: textRect.top,
          textBottom: textRect.bottom,
          textHeight: textRect.height,
          textCenterY,
          deltaTextVsBtn: textCenterY - btnCenterY,
          deltaTextVsGroup: textCenterY - groupCenterY,
          deltaBtnVsInner: btnCenterY - innerCenterY,
          overflowsGroup: btnRect.bottom > groupRect.bottom + 0.5 || btnRect.top < groupRect.top - 0.5,
          display: style.display,
          paddingTop: style.paddingTop,
          paddingBottom: style.paddingBottom,
          lineHeight: style.lineHeight,
          fontSize: style.fontSize
        }
      })
    }
  }, T12A_SCOPE_GROUP_ARIA)
}

export function assertAligned(measurement, label) {
  assert.equal(measurement.items.length, 2, `${label}: expected 2 scope buttons`)
  if (measurement.groupRect.pillHeight > 0) {
    for (const item of measurement.items) {
      assert.ok(
        Math.abs(item.btnHeight - measurement.groupRect.pillHeight) <= 1,
        `${label} [${item.text}]: button height (${item.btnHeight.toFixed(2)}px) diverges from sliding indicator pill (${measurement.groupRect.pillHeight.toFixed(2)}px)`
      )
    }
  }
  for (const item of measurement.items) {
    assert.equal(
      item.overflowsGroup,
      false,
      `${label} [${item.text}, pressed=${item.pressed}]: button (${item.btnTop.toFixed(2)}..${item.btnBottom.toFixed(2)}) overflows group (${measurement.groupRect.top.toFixed(2)}..${measurement.groupRect.bottom.toFixed(2)})`
    )
    assert.ok(
      Math.abs(item.deltaTextVsBtn) <= 1,
      `${label} [${item.text}, pressed=${item.pressed}]: text-vs-button vertical delta ${item.deltaTextVsBtn.toFixed(2)}px exceeds 1px`
    )
    assert.ok(
      Math.abs(item.deltaTextVsGroup) <= 1,
      `${label} [${item.text}, pressed=${item.pressed}]: text-vs-group vertical delta ${item.deltaTextVsGroup.toFixed(2)}px exceeds 1px`
    )
    assert.ok(
      Math.abs(item.deltaBtnVsInner) <= 1,
      `${label} [${item.text}, pressed=${item.pressed}]: button-vs-inner-track vertical delta ${item.deltaBtnVsInner.toFixed(2)}px exceeds 1px`
    )
  }
}
