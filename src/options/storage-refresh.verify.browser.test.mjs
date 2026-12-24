import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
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

const STORAGE_CARD = '#settings-storage'
const REFRESH_BUTTON = `${STORAGE_CARD} button[aria-label="刷新用量"]`
const REFRESH_STATUS = `${STORAGE_CARD} [data-storage-refresh-status="true"]`
const PERSISTED_REFRESH_KEY = 'curatorBookmarkStorageUsageRefreshedAt'

const FIXED_USAGE = {
  localBytes: 4096,
  originBytes: 12288,
  icons: { count: 2, bytes: 2048, unused: 1, removed: 0 },
  missingIcons: 0,
  autoBackups: { count: 1, bytes: 1024, rawBytes: 2048 },
  sync: { profiles: 1, bytes: 512, logBytes: 128, logLines: 2 },
  fullText: { count: 1, bytes: 1024 }
}

function formatError(error) {
  return error instanceof Error ? error.message : String(error)
}

export async function auditNetLogFile({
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

export function collectCombinedErrors({
  primaryError = null,
  cleanupErrors = [],
  runtimeErrors = [],
  blockedOutbound = [],
  netLogViolations = []
}) {
  const errors = []
  if (primaryError) errors.push(primaryError instanceof Error ? primaryError : new Error(String(primaryError)))
  for (const err of cleanupErrors) errors.push(err instanceof Error ? err : new Error(String(err)))
  if (runtimeErrors.length > 0) errors.push(new Error(`Runtime/SW/console errors: ${runtimeErrors.join('; ')}`))
  if (blockedOutbound.length > 0) errors.push(new Error(`Blocked outbound proxy requests: ${JSON.stringify(blockedOutbound)}`))
  if (netLogViolations.length > 0) errors.push(new Error(`NetLog outbound violations: ${JSON.stringify(netLogViolations)}`))
  if (errors.length === 0) return null
  return errors.length === 1 ? errors[0] : new AggregateError(errors, `Multiple failures (${errors.length})`)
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
  let primaryError = null
  const cleanupErrors = []
  try {
    tmpDir = await createDir()
    result = await fn(tmpDir)
  } catch (error) {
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
  const combined = collectCombinedErrors({ primaryError, cleanupErrors })
  if (combined) throw combined
  return result
}

export async function runStorageRefreshAuditLifecycle({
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
  let closing = false
  let primaryError = null
  const attachedPages = new WeakSet()

  const attachPageListeners = (page) => {
    if (attachedPages.has(page)) return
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
      marker: 't10c-netlog-probe',
      title: 'T10c Local NetLog Probe'
    })
    session = await launchSession({
      rootDir,
      distDir,
      runPrefix: 'storage-refresh',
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
        await auditNetLog({
          netLogPath,
          browserEngine: browser?.engine,
          expectedLocalUrl: fixture.wasPageServed() ? fixture.url : null,
          recordOutboundRequest: (url) => netLogViolations.push(url),
          recordRuntimeError: (message) => runtimeErrors.push(message)
        })
      }
    })
    await runScenario({ session, fixture, attachPageListeners })
  } catch (error) {
    primaryError = error
  } finally {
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
    primaryError,
    cleanupErrors,
    runtimeErrors,
    blockedOutbound,
    netLogViolations
  })
  if (combined) throw combined
}

async function installStorageRefreshHarness(page, { initialMode = 'hold', initialClockOffsetMs = 0, failMessage = '' } = {}) {
  await page.addInitScript(({ mode, clockOffsetMs, failError }) => {
    const origNow = Date.now.bind(Date)
    let offsetMs = clockOffsetMs
    Date.now = () => origNow() + offsetMs

    const pending = []
    const harness = {
      mode,
      failError,
      usageCalls: 0,
      pendingCount: () => pending.length,
      advanceClock: (deltaMs) => {
        offsetMs += deltaMs
      },
      setMode: (nextMode, nextFailError = '') => {
        harness.mode = nextMode
        harness.failError = nextFailError
      },
      releaseNext: (payload) => {
        const entry = pending.shift()
        if (!entry) throw new Error('No pending storage:usage request to release')
        entry.resolve({ ok: true, result: payload })
      },
      rejectNext: (errorMessage) => {
        const entry = pending.shift()
        if (!entry) throw new Error('No pending storage:usage request to reject')
        entry.resolve({ ok: false, error: errorMessage })
      }
    }
    window.__storageRefreshHarness = harness

    const origSend = chrome.runtime.sendMessage.bind(chrome.runtime)
    chrome.runtime.sendMessage = function patchedSend(message, ...args) {
      if (message && message.type === 'storage:usage') {
        harness.usageCalls += 1
        const cb = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null
        const deliver = (reply) => {
          if (cb) {
            queueMicrotask(() => cb(reply))
            return undefined
          }
          return Promise.resolve(reply)
        }
        if (harness.mode === 'fail') {
          return deliver({ ok: false, error: harness.failError || 'RAW_STORAGE_USAGE_FAILURE' })
        }
        if (harness.mode === 'hold') {
          let resolveReply
          const promise = new Promise((resolve) => {
            resolveReply = resolve
          })
          pending.push({
            resolve: (reply) => {
              if (cb) queueMicrotask(() => cb(reply))
              resolveReply(reply)
            }
          })
          return cb ? undefined : promise
        }
      }
      return origSend(message, ...args)
    }
  }, { mode: initialMode, clockOffsetMs: initialClockOffsetMs, failError: failMessage })
}

async function readStorageCardMetrics(page) {
  return page.evaluate(({ cardSelector, buttonSelector, statusSelector }) => {
    const card = document.querySelector(cardSelector)
    const button = document.querySelector(buttonSelector)
    const status = document.querySelector(statusSelector)
    const statusLive = status?.querySelector('.curator-status-message-live')
    const alertEl = card?.querySelector('[role="alert"]')
    const alertLive = alertEl?.querySelector('.curator-status-message-live') || alertEl
    const firstRow = card?.querySelector('.options-inset-rows > div')
    const toBox = (el) => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    }
    return {
      card: toBox(card),
      button: toBox(button),
      status: toBox(status),
      firstRow: toBox(firstRow),
      buttonText: button?.textContent?.trim() || '',
      buttonDisabled: Boolean(button?.disabled),
      ariaBusy: card?.getAttribute('aria-busy') ?? null,
      statusText: (statusLive || status)?.textContent?.trim() || '',
      statusTone: status?.getAttribute('data-tone') ?? null,
      statusClipped: Boolean(
        statusLive &&
          (statusLive.scrollHeight > statusLive.clientHeight + 1 ||
            statusLive.scrollWidth > statusLive.clientWidth + 1)
      ),
      cardText: card?.textContent || '',
      alertText: alertLive?.textContent?.trim() || ''
    }
  }, { cardSelector: STORAGE_CARD, buttonSelector: REFRESH_BUTTON, statusSelector: REFRESH_STATUS })
}

function assertStableLayout(label, before, after) {
  assert.ok(before.card && after.card, `${label}: storage card must be rendered`)
  assert.ok(before.button && after.button, `${label}: refresh button must be rendered`)
  assert.ok(before.status && after.status, `${label}: refresh status slot must be rendered`)
  assert.ok(before.firstRow && after.firstRow, `${label}: first storage row must be rendered`)
  assert.ok(
    Math.abs(after.card.height - before.card.height) <= 1,
    `${label}: card height shifted from ${before.card.height} to ${after.card.height}`
  )
  assert.ok(
    Math.abs(after.button.width - before.button.width) <= 1,
    `${label}: button width shifted from ${before.button.width} to ${after.button.width}`
  )
  assert.ok(
    Math.abs(after.button.x - before.button.x) <= 1,
    `${label}: button x shifted from ${before.button.x} to ${after.button.x}`
  )
  assert.ok(
    Math.abs(after.status.height - before.status.height) <= 1,
    `${label}: status height shifted from ${before.status.height} to ${after.status.height}`
  )
  assert.ok(
    Math.abs(after.firstRow.y - before.firstRow.y) <= 1,
    `${label}: first row y shifted from ${before.firstRow.y} to ${after.firstRow.y}`
  )
}

test('storage usage refresh shows refreshing state, updates persistent second-level timestamp with zero layout shift, and handles failure/reopen paths', async () => {
  await runStorageRefreshAuditLifecycle({
    runScenario: async ({ session, fixture, attachPageListeners }) => {
      const { context, extensionId } = session
      const optionsUrl = `chrome-extension://${extensionId}/src/options/options.html#backup`

      const probePage = context.pages()[0] || await context.newPage()
      attachPageListeners(probePage)
      await probePage.goto(fixture.url, { waitUntil: 'domcontentloaded' })
      await probePage.close()

      // 1. Initial load held: shows refreshing button (disabled) + refreshing status; release shows last refreshed timestamp.
      const page1 = await context.newPage()
      attachPageListeners(page1)
      await page1.setViewportSize({ width: 1280, height: 900 })
      await installStorageRefreshHarness(page1, { initialMode: 'hold', initialClockOffsetMs: 0 })
      await page1.goto(optionsUrl, { waitUntil: 'domcontentloaded' })
      await page1.waitForSelector(REFRESH_BUTTON)
      await page1.waitForFunction(() => window.__storageRefreshHarness?.pendingCount() === 1)

      const initialHeld = await readStorageCardMetrics(page1)
      assert.equal(initialHeld.ariaBusy, 'true')
      assert.equal(initialHeld.buttonText, '正在刷新…')
      assert.equal(initialHeld.buttonDisabled, true)
      assert.equal(initialHeld.statusText, '正在刷新…')
      assert.equal(initialHeld.statusTone, 'neutral')

      await page1.evaluate((usage) => window.__storageRefreshHarness.releaseNext(usage), FIXED_USAGE)
      await page1.waitForFunction((sel) => !document.querySelector(sel)?.hasAttribute('aria-busy'), STORAGE_CARD)

      const afterFirstLoad = await readStorageCardMetrics(page1)
      assert.equal(afterFirstLoad.buttonText, '刷新用量')
      assert.equal(afterFirstLoad.buttonDisabled, false)
      assert.match(afterFirstLoad.statusText, /^上次刷新：\d{2}:\d{2}:\d{2}$/)
      assert.equal(afterFirstLoad.statusTone, 'neutral')
      assert.equal(afterFirstLoad.alertText, '')
      assert.equal(afterFirstLoad.cardText.includes('用量刷新失败'), false)
      assert.equal(afterFirstLoad.cardText.includes('用量读取失败'), false)
      assert.match(afterFirstLoad.cardText, /配置与搜索索引约 4 KB，站点存储约 12 KB/)
      const time1 = afterFirstLoad.statusText.replace('上次刷新：', '')
      const ts1 = await page1.evaluate(async (key) => (await chrome.storage.local.get(key))[key], PERSISTED_REFRESH_KEY)
      assert.equal(typeof ts1, 'number')
      assert.ok(ts1 > 0)

      // 2. Manual refresh with identical byte payload + >=2s clock advance: zero layout shift and timestamp visibly advances.
      await page1.evaluate(() => {
        window.__storageRefreshHarness.advanceClock(3000)
        window.__storageRefreshHarness.setMode('hold')
      })
      await page1.click(REFRESH_BUTTON)
      await page1.waitForFunction(() => window.__storageRefreshHarness?.pendingCount() === 1)

      const manualHeld = await readStorageCardMetrics(page1)
      assert.equal(manualHeld.ariaBusy, 'true')
      assert.equal(manualHeld.buttonText, '正在刷新…')
      assert.equal(manualHeld.buttonDisabled, true)
      assert.equal(manualHeld.statusText, '正在刷新…')
      assertStableLayout('manual-refresh-held', afterFirstLoad, manualHeld)

      // Verify disabled button blocks duplicate click while in flight.
      const callsBeforeDuplicateClick = await page1.evaluate(() => window.__storageRefreshHarness.usageCalls)
      await page1.evaluate((sel) => document.querySelector(sel)?.click(), REFRESH_BUTTON)
      assert.equal(
        await page1.evaluate(() => window.__storageRefreshHarness.usageCalls),
        callsBeforeDuplicateClick,
        'disabled refresh button must block duplicate in-flight clicks'
      )

      await page1.evaluate((usage) => window.__storageRefreshHarness.releaseNext(usage), FIXED_USAGE)
      await page1.waitForFunction((sel) => !document.querySelector(sel)?.hasAttribute('aria-busy'), STORAGE_CARD)

      const afterManualRefresh = await readStorageCardMetrics(page1)
      assert.equal(afterManualRefresh.buttonText, '刷新用量')
      assert.equal(afterManualRefresh.buttonDisabled, false)
      assert.match(afterManualRefresh.statusText, /^上次刷新：\d{2}:\d{2}:\d{2}$/)
      assert.equal(afterManualRefresh.statusTone, 'neutral')
      assert.match(afterManualRefresh.cardText, /配置与搜索索引约 4 KB，站点存储约 12 KB/)
      const time2 = afterManualRefresh.statusText.replace('上次刷新：', '')
      assert.notEqual(time2, time1, `timestamp must advance even when usage bytes stay identical (${time1} -> ${time2})`)
      assertStableLayout('manual-refresh-done', afterFirstLoad, afterManualRefresh)

      const ts2 = await page1.evaluate(async (key) => (await chrome.storage.local.get(key))[key], PERSISTED_REFRESH_KEY)
      assert.ok(typeof ts2 === 'number' && ts2 > ts1, `persisted timestamp must advance (${ts1} -> ${ts2})`)

      // 3. Refresh failure with existing record preserves old usage, shows approved copy with last time, hides raw error.
      await page1.evaluate(() => {
        window.__storageRefreshHarness.advanceClock(3000)
        window.__storageRefreshHarness.setMode('fail', 'INTERNAL_RAW_ERROR_DO_NOT_LEAK')
      })
      await page1.click(REFRESH_BUTTON)
      await page1.waitForFunction(
        ({ cardSel, statusSel }) =>
          !document.querySelector(cardSel)?.hasAttribute('aria-busy') &&
          document.querySelector(statusSel)?.getAttribute('data-tone') === 'error',
        { cardSel: STORAGE_CARD, statusSel: REFRESH_STATUS }
      )

      const afterExistingFail = await readStorageCardMetrics(page1)
      assert.equal(afterExistingFail.buttonText, '刷新用量')
      assert.equal(afterExistingFail.buttonDisabled, false)
      assert.equal(afterExistingFail.statusTone, 'error')
      assert.equal(afterExistingFail.statusText, `用量刷新失败，请稍后重试（上次刷新：${time2}）。`)
      assert.equal(afterExistingFail.statusClipped, false, 'failure status copy must not clip on desktop width')
      assert.match(afterExistingFail.cardText, /配置与搜索索引约 4 KB，站点存储约 12 KB/)
      assert.equal(afterExistingFail.cardText.includes('INTERNAL_RAW_ERROR_DO_NOT_LEAK'), false)
      assertStableLayout('manual-refresh-failed', afterFirstLoad, afterExistingFail)

      const tsAfterFail = await page1.evaluate(async (key) => (await chrome.storage.local.get(key))[key], PERSISTED_REFRESH_KEY)
      assert.equal(tsAfterFail, ts2, 'failed refresh must never overwrite persisted last refreshed timestamp')

      // Verify prefers-reduced-motion: reduce keeps zero layout shift and advances timestamp cleanly.
      await page1.emulateMedia({ reducedMotion: 'reduce' })
      await page1.evaluate(() => {
        window.__storageRefreshHarness.advanceClock(3000)
        window.__storageRefreshHarness.setMode('hold')
      })
      await page1.click(REFRESH_BUTTON)
      await page1.waitForFunction(() => window.__storageRefreshHarness?.pendingCount() === 1)
      const reducedHeld = await readStorageCardMetrics(page1)
      assert.equal(reducedHeld.buttonText, '正在刷新…')
      assert.equal(reducedHeld.statusText, '正在刷新…')
      assertStableLayout('reduced-motion-held', afterFirstLoad, reducedHeld)
      await page1.evaluate((usage) => window.__storageRefreshHarness.releaseNext(usage), FIXED_USAGE)
      await page1.waitForFunction((sel) => !document.querySelector(sel)?.hasAttribute('aria-busy'), STORAGE_CARD)
      const afterReducedRefresh = await readStorageCardMetrics(page1)
      assert.equal(afterReducedRefresh.statusTone, 'neutral')
      assert.match(afterReducedRefresh.statusText, /^上次刷新：\d{2}:\d{2}:\d{2}$/)
      const timeAfterReduced = afterReducedRefresh.statusText.replace('上次刷新：', '')
      assert.notEqual(timeAfterReduced, time2)
      assertStableLayout('reduced-motion-done', afterFirstLoad, afterReducedRefresh)
      const tsAfterReduced = await page1.evaluate(async (key) => (await chrome.storage.local.get(key))[key], PERSISTED_REFRESH_KEY)
      assert.ok(typeof tsAfterReduced === 'number' && tsAfterReduced > ts2)
      await page1.close()

      // 4. Reopen options.html#backup: failure on new load restores persisted timestamp; next success advances.
      const page2 = await context.newPage()
      attachPageListeners(page2)
      await page2.setViewportSize({ width: 1280, height: 900 })
      await installStorageRefreshHarness(page2, { initialMode: 'hold', initialClockOffsetMs: 12000 })
      await page2.goto(optionsUrl, { waitUntil: 'domcontentloaded' })
      await page2.waitForSelector(REFRESH_BUTTON)
      await page2.waitForFunction(() => window.__storageRefreshHarness?.pendingCount() === 1)

      const reopenHeld = await readStorageCardMetrics(page2)
      assert.equal(reopenHeld.buttonText, '正在刷新…')
      assert.equal(reopenHeld.statusText, '正在刷新…')

      await page2.evaluate(() => window.__storageRefreshHarness.rejectNext('REOPEN_BACKEND_RAW_ERROR'))
      await page2.waitForFunction(
        ({ cardSel, statusSel }) =>
          !document.querySelector(cardSel)?.hasAttribute('aria-busy') &&
          document.querySelector(statusSel)?.getAttribute('data-tone') === 'error',
        { cardSel: STORAGE_CARD, statusSel: REFRESH_STATUS }
      )

      const reopenFailed = await readStorageCardMetrics(page2)
      assert.equal(reopenFailed.statusText, `用量刷新失败，请稍后重试（上次刷新：${timeAfterReduced}）。`)
      assert.equal(reopenFailed.cardText.includes('REOPEN_BACKEND_RAW_ERROR'), false)

      await page2.evaluate(() => {
        window.__storageRefreshHarness.advanceClock(3000)
        window.__storageRefreshHarness.setMode('hold')
      })
      await page2.click(REFRESH_BUTTON)
      await page2.waitForFunction(() => window.__storageRefreshHarness?.pendingCount() === 1)
      await page2.evaluate((usage) => window.__storageRefreshHarness.releaseNext(usage), FIXED_USAGE)
      await page2.waitForFunction((sel) => !document.querySelector(sel)?.hasAttribute('aria-busy'), STORAGE_CARD)

      const reopenRecovered = await readStorageCardMetrics(page2)
      assert.equal(reopenRecovered.statusTone, 'neutral')
      assert.match(reopenRecovered.statusText, /^上次刷新：\d{2}:\d{2}:\d{2}$/)
      const time3 = reopenRecovered.statusText.replace('上次刷新：', '')
      assert.notEqual(time3, timeAfterReduced)
      const ts3 = await page2.evaluate(async (key) => (await chrome.storage.local.get(key))[key], PERSISTED_REFRESH_KEY)
      assert.ok(typeof ts3 === 'number' && ts3 > tsAfterReduced)

      // 5. Clear persisted record and reopen with failing first load -> approved first-failure copy without raw error.
      await page2.evaluate((key) => chrome.storage.local.remove(key), PERSISTED_REFRESH_KEY)
      await page2.close()

      const page3 = await context.newPage()
      attachPageListeners(page3)
      await page3.setViewportSize({ width: 1280, height: 900 })
      await installStorageRefreshHarness(page3, {
        initialMode: 'fail',
        initialClockOffsetMs: 15000,
        failMessage: 'FIRST_LOAD_RAW_ENGLISH_ERR'
      })
      await page3.goto(optionsUrl, { waitUntil: 'domcontentloaded' })
      await page3.waitForSelector(REFRESH_BUTTON)
      await page3.waitForFunction(
        ({ cardSel, statusSel }) =>
          !document.querySelector(cardSel)?.hasAttribute('aria-busy') &&
          document.querySelector(statusSel)?.getAttribute('data-tone') === 'error',
        { cardSel: STORAGE_CARD, statusSel: REFRESH_STATUS }
      )

      const firstLoadFailed = await readStorageCardMetrics(page3)
      assert.equal(firstLoadFailed.buttonText, '刷新用量')
      assert.equal(firstLoadFailed.buttonDisabled, false)
      assert.equal(firstLoadFailed.statusText, '用量读取失败，请点击「刷新用量」重试。')
      assert.equal(firstLoadFailed.cardText.includes('FIRST_LOAD_RAW_ENGLISH_ERR'), false)

      await page3.evaluate(() => window.__storageRefreshHarness.setMode('hold'))
      await page3.click(REFRESH_BUTTON)
      await page3.waitForFunction(() => window.__storageRefreshHarness?.pendingCount() === 1)
      await page3.evaluate((usage) => window.__storageRefreshHarness.releaseNext(usage), FIXED_USAGE)
      await page3.waitForFunction((sel) => !document.querySelector(sel)?.hasAttribute('aria-busy'), STORAGE_CARD)

      const firstLoadRecovered = await readStorageCardMetrics(page3)
      assert.equal(firstLoadRecovered.statusTone, 'neutral')
      assert.equal(firstLoadRecovered.alertText, '')
      assert.match(firstLoadRecovered.statusText, /^上次刷新：\d{2}:\d{2}:\d{2}$/)
      await page3.close()
    }
  })
})

test('runStorageRefreshAuditLifecycle cleans up acquired proxy and aggregates errors when fixture start fails', async () => {
  let proxyCloseCalls = 0
  let launchCalls = 0
  await assert.rejects(
    runStorageRefreshAuditLifecycle({
      startProxy: async () => ({
        url: 'http://127.0.0.1:1',
        close: async () => {
          proxyCloseCalls += 1
          throw new Error('PROXY_CLOSE_FAILED')
        }
      }),
      startFixture: async () => {
        throw new Error('FIXTURE_START_FAILED')
      },
      launchSession: async () => {
        launchCalls += 1
        throw new Error('SHOULD_NOT_LAUNCH')
      },
      runScenario: async () => {}
    }),
    (error) => {
      assert.ok(error instanceof AggregateError)
      const messages = error.errors.map((err) => err.message).join(' | ')
      assert.match(messages, /FIXTURE_START_FAILED/)
      assert.match(messages, /PROXY_CLOSE_FAILED/)
      return true
    }
  )
  assert.equal(proxyCloseCalls, 1)
  assert.equal(launchCalls, 0)
})

test('auditNetLogFile rejects missing path, missing file, bad JSON, empty events, missing probe, and accepts valid probe', async () => {
  const probeUrl = 'http://127.0.0.1:45679/fixture/probe'
  await withIsolatedTempDir('storage-refresh-netlog', async (tmpDir) => {
    const badJsonPath = path.join(tmpDir, 'bad.json')
    const emptyEventsPath = path.join(tmpDir, 'empty-events.json')
    const missingProbePath = path.join(tmpDir, 'missing-probe.json')
    const validPath = path.join(tmpDir, 'valid.json')
    await writeFile(badJsonPath, '{broken', 'utf8')
    await writeFile(emptyEventsPath, JSON.stringify({ constants: { logEventTypes: { URL_REQUEST_START_JOB: 10 } }, events: [] }), 'utf8')
    await writeFile(
      missingProbePath,
      JSON.stringify({
        constants: { logEventTypes: { URL_REQUEST_START_JOB: 10 } },
        events: [{ source: { id: 1 }, type: 10, phase: 1, params: { url: 'http://127.0.0.1:45679/other' } }]
      }),
      'utf8'
    )
    await writeFile(
      validPath,
      JSON.stringify({
        constants: { logEventTypes: { URL_REQUEST_START_JOB: 10 } },
        events: [{ source: { id: 1 }, type: 10, phase: 1, params: { url: probeUrl } }]
      }),
      'utf8'
    )

    const cases = [
      { label: 'empty-path', file: '', pattern: /requires a non-empty netLogPath/ },
      { label: 'missing-file', file: path.join(tmpDir, 'absent.json'), pattern: /netlog missing/ },
      { label: 'invalid-json', file: badJsonPath, pattern: /Failed to parse Chromium netlog/ },
      { label: 'empty-events', file: emptyEventsPath, pattern: /no recorded events/ },
      { label: 'missing-probe', file: missingProbePath, pattern: /expected local fixture request/ }
    ]
    for (const item of cases) {
      const runtimeErrors = []
      await auditNetLogFile({
        netLogPath: item.file,
        browserEngine: 'ego-lite',
        expectedLocalUrl: probeUrl,
        recordOutboundRequest: () => {},
        recordRuntimeError: (msg) => runtimeErrors.push(msg)
      })
      assert.equal(runtimeErrors.length, 1, `${item.label}: expected 1 error`)
      assert.match(runtimeErrors[0], item.pattern)
    }

    const validErrors = []
    const validOutbound = []
    await auditNetLogFile({
      netLogPath: validPath,
      browserEngine: 'ego-lite',
      expectedLocalUrl: probeUrl,
      recordOutboundRequest: (url) => validOutbound.push(url),
      recordRuntimeError: (msg) => validErrors.push(msg)
    })
    assert.deepEqual(validErrors, [])
    assert.deepEqual(validOutbound, [])
  })
})

test('withIsolatedTempDir preserves both primary assertion failure and cleanup error in AggregateError', async () => {
  let cleanupCalls = 0
  await assert.rejects(
    withIsolatedTempDir(
      'storage-refresh-dual-fail',
      async () => {
        throw new Error('PRIMARY_NETLOG_ASSERT_ERR')
      },
      {
        createDir: async () => '/fake/tmp-storage-netlog',
        cleanupDir: async () => {
          cleanupCalls += 1
          throw new Error('CLEANUP_NETLOG_ERROR')
        }
      }
    ),
    (error) => {
      assert.ok(error instanceof AggregateError)
      const messages = error.errors.map((err) => err.message).join(' | ')
      assert.match(messages, /PRIMARY_NETLOG_ASSERT_ERR/)
      assert.match(messages, /CLEANUP_NETLOG_ERROR/)
      return true
    }
  )
  assert.equal(cleanupCalls, 1)

  await assert.rejects(
    withIsolatedTempDir(
      'storage-refresh-cleanup-only',
      async () => 'ok',
      {
        createDir: async () => '/fake/tmp-storage-netlog-2',
        cleanupDir: async () => {
          throw new Error('CLEANUP_ONLY_ERROR')
        }
      }
    ),
    /CLEANUP_ONLY_ERROR/
  )
})

test('runStorageRefreshAuditLifecycle aggregates main, close, late page/SW, proxy, and netlog errors via real callbacks', async () => {
  let resolveSlowSwInstall
  let pendingSwDrained = false
  const fakeContext = new EventEmitter()
  fakeContext.pages = () => []
  fakeContext.serviceWorkers = () => []
  fakeContext.browser = () => ({
    newBrowserCDPSession: async () => {
      const cdp = new EventEmitter()
      cdp.send = async (method) => {
        if (method === 'Target.getTargets') return { targetInfos: [] }
        return {}
      }
      cdp.detach = async () => {}
      return cdp
    }
  })

  await assert.rejects(
    runStorageRefreshAuditLifecycle({
      startProxy: async ({ onBlocked, onError }) => ({
        url: 'http://127.0.0.1:1',
        close: async () => {
          onBlocked({ method: 'GET', url: 'https://blocked.example/a' })
          onError(new Error('PROXY_SOCKET_ERR'))
        }
      }),
      startFixture: async () => ({
        url: 'http://127.0.0.1:2/fixture/probe',
        wasPageServed: () => true,
        close: async () => {
          throw new Error('FIXTURE_CLOSE_ERR')
        }
      }),
      launchSession: async ({ onContextCreated, onBeforeCleanup }) => {
        await onContextCreated(fakeContext)
        return {
          context: fakeContext,
          extensionId: 'fake-ext',
          close: async () => {
            const latePage = new EventEmitter()
            latePage.url = () => 'chrome-extension://fake-ext/options.html'
            fakeContext.emit('page', latePage)
            latePage.emit('pageerror', new Error('LATE_PAGE_ERROR'))

            const lateWorker = new EventEmitter()
            lateWorker.url = () => 'chrome-extension://fake-ext/sw.js'
            lateWorker.evaluate = () =>
              new Promise((_, reject) => {
                resolveSlowSwInstall = () => {
                  pendingSwDrained = true
                  reject(new Error('LATE_SW_INSTALL_ERR'))
                }
              })
            fakeContext.emit('serviceworker', lateWorker)
            queueMicrotask(() => resolveSlowSwInstall?.())

            await onBeforeCleanup({ netLogPath: '/fake/netlog.json', browser: { engine: 'ego-lite' } })
          }
        }
      },
      auditNetLog: async ({ recordOutboundRequest }) => {
        recordOutboundRequest('https://leaked.example/netlog')
      },
      runScenario: async () => {
        throw new Error('MAIN_SCENARIO_ERR')
      }
    }),
    (error) => {
      assert.ok(error instanceof AggregateError)
      const messages = error.errors.map((err) => err.message).join(' | ')
      assert.match(messages, /MAIN_SCENARIO_ERR/)
      assert.match(messages, /FIXTURE_CLOSE_ERR/)
      assert.match(messages, /LATE_PAGE_ERROR/)
      assert.match(messages, /LATE_SW_INSTALL_ERR/)
      assert.match(messages, /PROXY_SOCKET_ERR/)
      assert.match(messages, /https:\/\/blocked\.example\/a/)
      assert.match(messages, /https:\/\/leaked\.example\/netlog/)
      return true
    }
  )
  assert.equal(pendingSwDrained, true)
})
