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
  let scenarioSucceeded = false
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
        const served = fixture.wasPageServed()
        if (scenarioSucceeded && !served) {
          runtimeErrors.push(`Local fixture probe was not served: ${fixture.url}`)
        }
        await auditNetLog({
          netLogPath,
          browserEngine: browser?.engine,
          expectedLocalUrl: scenarioSucceeded || served ? fixture.url : null,
          recordOutboundRequest: (url) => netLogViolations.push(url),
          recordRuntimeError: (message) => runtimeErrors.push(message)
        })
      }
    })
    await runScenario({ session, fixture, attachPageListeners })
    scenarioSucceeded = true
  } catch (error) {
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
    primaryError,
    cleanupErrors,
    runtimeErrors,
    blockedOutbound,
    netLogViolations
  })
  if (combined) throw combined
}

async function installStorageRefreshHarness(
  page,
  { initialMode = 'hold', baseNowMs = new Date(2026, 3, 18, 12, 0, 0).getTime(), initialClockOffsetMs = 0, failMessage = '' } = {}
) {
  await page.addInitScript(({ mode, fixedBaseMs, clockOffsetMs, failError, persistedKey }) => {
    const origNow = Date.now.bind(Date)
    const startReal = origNow()
    let offsetMs = clockOffsetMs
    Date.now = () => fixedBaseMs + (origNow() - startReal) + offsetMs

    const pending = []
    const harness = {
      mode,
      failError,
      usageCalls: 0,
      persistedSetCalls: 0,
      persistedSetValues: [],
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

    const origSet = chrome.storage.local.set.bind(chrome.storage.local)
    chrome.storage.local.set = function patchedSet(items, ...args) {
      if (items && Object.prototype.hasOwnProperty.call(items, persistedKey)) {
        harness.persistedSetCalls += 1
        harness.persistedSetValues.push(items[persistedKey])
      }
      return origSet(items, ...args)
    }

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
  }, {
    mode: initialMode,
    fixedBaseMs: baseNowMs,
    clockOffsetMs: initialClockOffsetMs,
    failError: failMessage,
    persistedKey: PERSISTED_REFRESH_KEY
  })
}

async function readStorageCardMetrics(page) {
  return page.evaluate(({ cardSelector, buttonSelector, statusSelector }) => {
    const card = document.querySelector(cardSelector)
    const button = document.querySelector(buttonSelector)
    const status = document.querySelector(statusSelector)
    const statusLive = status?.querySelector('.curator-status-message-live')
    const summaryLive = card?.querySelector('.curator-status-message:not([data-storage-refresh-status]) .curator-status-message-live')
    const alertEl = card?.querySelector('[role="alert"]')
    const alertLive = alertEl?.querySelector('.curator-status-message-live') || alertEl
    const rowNodes = Array.from(card?.querySelectorAll('.options-inset-rows > div') || [])
    const firstRow = rowNodes[0] || null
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
      summaryText: summaryLive?.innerText?.trim() || '',
      statusText: (statusLive || status)?.innerText?.trim() || '',
      statusTone: status?.getAttribute('data-tone') ?? null,
      statusClipped: Boolean(
        statusLive &&
          (statusLive.scrollHeight > statusLive.clientHeight + 1 ||
            statusLive.scrollWidth > statusLive.clientWidth + 1)
      ),
      rows: rowNodes.map((row) => ({
        title: row.querySelector('strong')?.innerText?.trim() || '',
        detail: row.querySelector('p')?.innerText?.trim() || ''
      })),
      visibleCardText: card?.innerText || '',
      alertText: alertLive?.innerText?.trim() || ''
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
      const day1NoonMs = new Date(2026, 3, 18, 12, 0, 0).getTime()
      const day1ReopenMs = new Date(2026, 3, 18, 12, 5, 0).getTime()
      const day2MorningMs = new Date(2026, 3, 19, 9, 0, 0).getTime()

      const probePage = context.pages()[0] || await context.newPage()
      attachPageListeners(probePage)
      await probePage.goto(fixture.url, { waitUntil: 'domcontentloaded' })
      await probePage.close()
      assert.equal(fixture.wasPageServed(), true, 'local NetLog fixture probe page must be served')

      const openOptionsPage = async (opts) => {
        const p = await context.newPage()
        attachPageListeners(p)
        await p.setViewportSize({ width: 1280, height: 900 })
        await installStorageRefreshHarness(p, opts)
        await p.goto(optionsUrl, { waitUntil: 'domcontentloaded' })
        await p.waitForSelector(REFRESH_BUTTON)
        return p
      }
      const waitSettled = (p) =>
        p.waitForFunction((sel) => !document.querySelector(sel)?.hasAttribute('aria-busy'), STORAGE_CARD)
      const waitFailed = (p, expectedText = null) =>
        p.waitForFunction(
          ({ cardSel, statusSel, expected }) => {
            const card = document.querySelector(cardSel)
            const status = document.querySelector(statusSel)
            if (card?.hasAttribute('aria-busy') || status?.getAttribute('data-tone') !== 'error') return false
            if (!expected) return true
            const live = status.querySelector('.curator-status-message-live')
            return (live?.innerText?.trim() || '') === expected
          },
          { cardSel: STORAGE_CARD, statusSel: REFRESH_STATUS, expected: expectedText }
        )

      // 1. Initial load held: shows refreshing button (disabled) + refreshing status; release shows last refreshed timestamp.
      const page1 = await openOptionsPage({ initialMode: 'hold', baseNowMs: day1NoonMs })
      await page1.waitForFunction(() => window.__storageRefreshHarness?.pendingCount() === 1)

      const initialHeld = await readStorageCardMetrics(page1)
      assert.equal(initialHeld.ariaBusy, 'true')
      assert.equal(initialHeld.buttonText, '正在刷新…')
      assert.equal(initialHeld.buttonDisabled, true)
      assert.equal(initialHeld.statusText, '正在刷新…')
      assert.equal(initialHeld.statusTone, 'neutral')

      await page1.evaluate((usage) => window.__storageRefreshHarness.releaseNext(usage), FIXED_USAGE)
      await waitSettled(page1)

      const afterFirstLoad = await readStorageCardMetrics(page1)
      assert.equal(afterFirstLoad.buttonText, '刷新用量')
      assert.equal(afterFirstLoad.buttonDisabled, false)
      assert.match(afterFirstLoad.statusText, /^上次刷新：12:\d{2}:\d{2}$/)
      assert.equal(afterFirstLoad.statusTone, 'neutral')
      assert.equal(afterFirstLoad.alertText, '')
      assert.equal(afterFirstLoad.visibleCardText.includes('用量刷新失败'), false)
      assert.equal(afterFirstLoad.visibleCardText.includes('用量读取失败'), false)
      assert.equal(afterFirstLoad.summaryText, '配置与搜索索引约 4 KB，站点存储约 12 KB')
      assert.equal(afterFirstLoad.rows.length, 4)
      assert.equal(afterFirstLoad.rows[0].title, '同步数据')
      assert.match(afterFirstLoad.rows[0].detail, /1 项配置.*512 B.*128 B/)
      assert.equal(afterFirstLoad.rows[1].title, '自定义图标')
      assert.match(afterFirstLoad.rows[1].detail, /2 张.*2 KB.*1 张闲置/)
      assert.equal(afterFirstLoad.rows[2].title, '本地正文')
      assert.match(afterFirstLoad.rows[2].detail, /1 份.*1 KB/)
      assert.equal(afterFirstLoad.rows[3].title, '自动恢复点与无损压缩')
      assert.match(afterFirstLoad.rows[3].detail, /1 份恢复点.*1 KB.*2 KB/)
      const time1 = afterFirstLoad.statusText.replace('上次刷新：', '')
      const ts1 = await page1.evaluate(async (key) => (await chrome.storage.local.get(key))[key], PERSISTED_REFRESH_KEY)
      assert.equal(Number.isInteger(ts1) && ts1 > 0, true)
      assert.equal(await page1.evaluate(() => window.__storageRefreshHarness.persistedSetCalls), 1)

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
      await waitSettled(page1)

      const afterManualRefresh = await readStorageCardMetrics(page1)
      assert.equal(afterManualRefresh.buttonText, '刷新用量')
      assert.equal(afterManualRefresh.buttonDisabled, false)
      assert.match(afterManualRefresh.statusText, /^上次刷新：12:\d{2}:\d{2}$/)
      assert.equal(afterManualRefresh.statusTone, 'neutral')
      assert.equal(afterManualRefresh.summaryText, '配置与搜索索引约 4 KB，站点存储约 12 KB')
      const time2 = afterManualRefresh.statusText.replace('上次刷新：', '')
      assert.notEqual(time2, time1, `timestamp must advance even when usage bytes stay identical (${time1} -> ${time2})`)
      assertStableLayout('manual-refresh-done', afterFirstLoad, afterManualRefresh)

      const ts2 = await page1.evaluate(async (key) => (await chrome.storage.local.get(key))[key], PERSISTED_REFRESH_KEY)
      assert.ok(Number.isInteger(ts2) && ts2 > ts1, `persisted timestamp must advance (${ts1} -> ${ts2})`)
      assert.equal(await page1.evaluate(() => window.__storageRefreshHarness.persistedSetCalls), 2)

      // 3. Refresh failure preserves visible summary/rows, shows approved copy with last time, hides raw error, zero set calls.
      const setCallsBeforeFail = await page1.evaluate(() => window.__storageRefreshHarness.persistedSetCalls)
      await page1.evaluate(() => {
        window.__storageRefreshHarness.advanceClock(3000)
        window.__storageRefreshHarness.setMode('fail', 'INTERNAL_RAW_ERROR_DO_NOT_LEAK')
      })
      await page1.click(REFRESH_BUTTON)
      await waitFailed(page1)

      const afterExistingFail = await readStorageCardMetrics(page1)
      assert.equal(afterExistingFail.buttonText, '刷新用量')
      assert.equal(afterExistingFail.buttonDisabled, false)
      assert.equal(afterExistingFail.statusTone, 'error')
      assert.equal(afterExistingFail.statusText, `用量刷新失败，请稍后重试（上次刷新：${time2}）。`)
      assert.equal(afterExistingFail.statusClipped, false, 'failure status copy must not clip on desktop width')
      assert.equal(afterExistingFail.summaryText, afterManualRefresh.summaryText)
      assert.deepEqual(afterExistingFail.rows, afterManualRefresh.rows)
      assert.equal(afterExistingFail.visibleCardText.includes('INTERNAL_RAW_ERROR_DO_NOT_LEAK'), false)
      assertStableLayout('manual-refresh-failed', afterFirstLoad, afterExistingFail)

      const setCallsAfterFail = await page1.evaluate(() => window.__storageRefreshHarness.persistedSetCalls)
      assert.equal(setCallsAfterFail, setCallsBeforeFail, 'failed refresh must not call chrome.storage.local.set for timestamp')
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
      await waitSettled(page1)
      const afterReducedRefresh = await readStorageCardMetrics(page1)
      assert.equal(afterReducedRefresh.statusTone, 'neutral')
      assert.match(afterReducedRefresh.statusText, /^上次刷新：12:\d{2}:\d{2}$/)
      const timeAfterReduced = afterReducedRefresh.statusText.replace('上次刷新：', '')
      assert.notEqual(timeAfterReduced, time2)
      assertStableLayout('reduced-motion-done', afterFirstLoad, afterReducedRefresh)
      const tsAfterReduced = await page1.evaluate(async (key) => (await chrome.storage.local.get(key))[key], PERSISTED_REFRESH_KEY)
      assert.ok(Number.isInteger(tsAfterReduced) && tsAfterReduced > ts2)
      await page1.close()

      // 4. Same-day reopen: failure restores persisted HH:MM:SS without calling set; next success advances.
      const page2 = await openOptionsPage({ initialMode: 'hold', baseNowMs: day1ReopenMs })
      await page2.waitForFunction(() => window.__storageRefreshHarness?.pendingCount() === 1)
      const reopenHeld = await readStorageCardMetrics(page2)
      assert.equal(reopenHeld.buttonText, '正在刷新…')
      assert.equal(reopenHeld.statusText, '正在刷新…')

      const expectedReopenFail = `用量刷新失败，请稍后重试（上次刷新：${timeAfterReduced}）。`
      await page2.evaluate(() => window.__storageRefreshHarness.rejectNext('REOPEN_BACKEND_RAW_ERROR'))
      await waitFailed(page2, expectedReopenFail)
      const reopenFailed = await readStorageCardMetrics(page2)
      assert.equal(reopenFailed.statusText, expectedReopenFail)
      assert.equal(reopenFailed.visibleCardText.includes('REOPEN_BACKEND_RAW_ERROR'), false)
      assert.equal(await page2.evaluate(() => window.__storageRefreshHarness.persistedSetCalls), 0)

      await page2.evaluate(() => {
        window.__storageRefreshHarness.advanceClock(3000)
        window.__storageRefreshHarness.setMode('hold')
      })
      await page2.click(REFRESH_BUTTON)
      await page2.waitForFunction(() => window.__storageRefreshHarness?.pendingCount() === 1)
      await page2.evaluate((usage) => window.__storageRefreshHarness.releaseNext(usage), FIXED_USAGE)
      await waitSettled(page2)

      const reopenRecovered = await readStorageCardMetrics(page2)
      assert.equal(reopenRecovered.statusTone, 'neutral')
      assert.match(reopenRecovered.statusText, /^上次刷新：12:\d{2}:\d{2}$/)
      const time3 = reopenRecovered.statusText.replace('上次刷新：', '')
      assert.notEqual(time3, timeAfterReduced)
      const ts3 = await page2.evaluate(async (key) => (await chrome.storage.local.get(key))[key], PERSISTED_REFRESH_KEY)
      assert.ok(Number.isInteger(ts3) && ts3 > tsAfterReduced)
      await page2.close()

      // 5. Next-day reopen contrast: persisted Day-1 timestamp formats as MM-DD HH:MM:SS on failure with zero set calls.
      const expectedCrossDayFail = `用量刷新失败，请稍后重试（上次刷新：04-18 ${time3}）。`
      const pageCrossDay = await openOptionsPage({
        initialMode: 'fail',
        baseNowMs: day2MorningMs,
        failMessage: 'CROSS_DAY_RAW_ERR'
      })
      await waitFailed(pageCrossDay, expectedCrossDayFail)
      const crossDayFailed = await readStorageCardMetrics(pageCrossDay)
      assert.equal(crossDayFailed.statusText, expectedCrossDayFail)
      assert.equal(crossDayFailed.visibleCardText.includes('CROSS_DAY_RAW_ERR'), false)
      assert.equal(await pageCrossDay.evaluate(() => window.__storageRefreshHarness.persistedSetCalls), 0)
      await pageCrossDay.evaluate((key) => chrome.storage.local.remove(key), PERSISTED_REFRESH_KEY)
      await pageCrossDay.close()

      // 6. Cleared record + failing first load -> approved first-failure copy without raw error and zero set calls.
      const page3 = await openOptionsPage({
        initialMode: 'fail',
        baseNowMs: day2MorningMs + 60_000,
        failMessage: 'FIRST_LOAD_RAW_ENGLISH_ERR'
      })
      await waitFailed(page3)
      const firstLoadFailed = await readStorageCardMetrics(page3)
      assert.equal(firstLoadFailed.buttonText, '刷新用量')
      assert.equal(firstLoadFailed.buttonDisabled, false)
      assert.equal(firstLoadFailed.statusText, '用量读取失败，请点击「刷新用量」重试。')
      assert.equal(firstLoadFailed.visibleCardText.includes('FIRST_LOAD_RAW_ENGLISH_ERR'), false)
      assert.equal(await page3.evaluate(() => window.__storageRefreshHarness.persistedSetCalls), 0)

      await page3.evaluate(() => window.__storageRefreshHarness.setMode('hold'))
      await page3.click(REFRESH_BUTTON)
      await page3.waitForFunction(() => window.__storageRefreshHarness?.pendingCount() === 1)
      await page3.evaluate((usage) => window.__storageRefreshHarness.releaseNext(usage), FIXED_USAGE)
      await waitSettled(page3)

      const firstLoadRecovered = await readStorageCardMetrics(page3)
      assert.equal(firstLoadRecovered.statusTone, 'neutral')
      assert.equal(firstLoadRecovered.alertText, '')
      assert.match(firstLoadRecovered.statusText, /^上次刷新：09:\d{2}:\d{2}$/)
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

function createFakeAuditContext(workers = []) {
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
  return ctx
}

test('runStorageRefreshAuditLifecycle enforces SW snapshot collection and independently validates probe delivery and exact NetLog URL', async () => {
  const probeUrl = 'http://127.0.0.1:45679/fixture/probe'
  let evaluateCalls = 0
  const snapshotWorker = new EventEmitter()
  snapshotWorker.url = () => 'chrome-extension://fake-ext/sw.js'
  snapshotWorker.evaluate = async () => (++evaluateCalls === 1 ? undefined : { installed: true, errors: [{ seq: 1, detail: 'SW_SNAPSHOT_ERROR' }] })

  await assert.rejects(
    runStorageRefreshAuditLifecycle({
      startProxy: async () => ({ url: 'http://127.0.0.1:1', close: async () => {} }),
      startFixture: async () => ({ url: probeUrl, wasPageServed: () => true, close: async () => {} }),
      launchSession: async ({ onContextCreated, onBeforeCleanup }) => {
        const ctx = createFakeAuditContext([snapshotWorker])
        await onContextCreated(ctx)
        return {
          context: ctx,
          extensionId: 'fake-ext',
          close: async () => onBeforeCleanup({ netLogPath: '/fake/ok.json', browser: { engine: 'ego-lite' } })
        }
      },
      auditNetLog: async () => {},
      runScenario: async () => {}
    }),
    /SW_SNAPSHOT_ERROR/
  )

  await withIsolatedTempDir('storage-refresh-probe-matrix', async (tmpDir) => {
    const otherLocalNetLog = path.join(tmpDir, 'other-local.json')
    const exactProbeNetLog = path.join(tmpDir, 'exact-probe.json')
    const writeNetLog = (file, url) =>
      writeFile(file, JSON.stringify({ constants: { logEventTypes: { URL_REQUEST_START_JOB: 10 } }, events: [{ source: { id: 1 }, type: 10, phase: 1, params: { url } }] }), 'utf8')
    await writeNetLog(otherLocalNetLog, 'http://127.0.0.1:45679/other')
    await writeNetLog(exactProbeNetLog, probeUrl)

    const runProbeCase = ({ served, netLogPath }) =>
      runStorageRefreshAuditLifecycle({
        startProxy: async () => ({ url: 'http://127.0.0.1:1', close: async () => {} }),
        startFixture: async () => ({ url: probeUrl, wasPageServed: () => served, close: async () => {} }),
        launchSession: async ({ onContextCreated, onBeforeCleanup }) => {
          const ctx = createFakeAuditContext()
          await onContextCreated(ctx)
          return {
            context: ctx,
            extensionId: 'fake-ext',
            close: async () => onBeforeCleanup({ netLogPath, browser: { engine: 'ego-lite' } })
          }
        },
        runScenario: async () => {}
      })

    await assert.rejects(runProbeCase({ served: true, netLogPath: otherLocalNetLog }), (err) => {
      assert.match(err.message, /expected local fixture request/)
      assert.doesNotMatch(err.message, /Local fixture probe was not served/)
      return true
    })
    await assert.rejects(runProbeCase({ served: false, netLogPath: exactProbeNetLog }), (err) => {
      assert.match(err.message, /Local fixture probe was not served/)
      assert.doesNotMatch(err.message, /expected local fixture request/)
      return true
    })
    await assert.rejects(runProbeCase({ served: false, netLogPath: otherLocalNetLog }), (err) => {
      assert.match(err.message, /Local fixture probe was not served/)
      assert.match(err.message, /expected local fixture request/)
      return true
    })
    await runProbeCase({ served: true, netLogPath: exactProbeNetLog })
  })
})

test('runStorageRefreshAuditLifecycle aggregates main, SW snapshot, close, post-close SW install, proxy, and netlog errors via real callbacks', async () => {
  let resolveSlowSwInstall
  let pendingSwDrained = false
  let closeFinished = false
  let releasedAfterClose = false
  let workerEvalCalls = 0
  const existingWorker = new EventEmitter()
  existingWorker.url = () => 'chrome-extension://fake-ext/sw.js'
  existingWorker.evaluate = async () => (++workerEvalCalls === 1 ? undefined : { installed: true, errors: [{ seq: 1, detail: 'SW_SNAPSHOT_ERROR' }] })
  const fakeContext = createFakeAuditContext([existingWorker])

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
            lateWorker.url = () => 'chrome-extension://fake-ext/late-sw.js'
            lateWorker.evaluate = () =>
              new Promise((_, reject) => {
                resolveSlowSwInstall = () => {
                  releasedAfterClose = closeFinished
                  pendingSwDrained = true
                  reject(new Error('LATE_SW_INSTALL_ERR'))
                }
              })
            fakeContext.emit('serviceworker', lateWorker)

            await onBeforeCleanup({ netLogPath: '/fake/netlog.json', browser: { engine: 'ego-lite' } })
            closeFinished = true
            setImmediate(() => resolveSlowSwInstall?.())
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
      assert.match(messages, /SW_SNAPSHOT_ERROR/)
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
  assert.equal(releasedAfterClose, true)
})
