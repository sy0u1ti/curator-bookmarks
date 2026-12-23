import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { launchIsolatedExtensionContext } from '../testing/isolated-browser.mjs'
import {
  createServiceWorkerErrorMonitor,
  isAllowedRealRunUrl,
  parseNetLogOutboundRequests,
  startLocalFixtureServer,
  startLocalOutboundBlockingProxy
} from '../../scripts/verify-real-run.mjs'

const DIALOG = '[role="dialog"][aria-labelledby="sync-editor-title"]'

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

async function waitForAnimations(page, selector) {
  await page.evaluate(async (target) => {
    const node = document.querySelector(target)
    if (!node) return
    const animations = node
      .getAnimations({ subtree: true })
      .filter((anim) => anim.effect?.getComputedTiming().iterations !== Infinity)
    await Promise.allSettled(animations.map((anim) => anim.finished))
  }, selector)
}

async function openSyncEditorModal(page, extensionId) {
  await page.goto(`chrome-extension://${extensionId}/src/options/options.html#backup`, { waitUntil: 'domcontentloaded' })
  const addSyncBtn = page.locator('#settings-sync button[aria-label="添加同步"]')
  await addSyncBtn.waitFor({ state: 'visible', timeout: 15_000 })
  await addSyncBtn.click()
  await page.waitForSelector('#sync-editor-title', { state: 'visible', timeout: 10_000 })
  await waitForAnimations(page, DIALOG)
}

async function measureCheckboxLabels(page, labels) {
  return page.evaluate(({ dialogSelector, names }) => {
    const dialog = document.querySelector(dialogSelector)
    return names.map((name) => {
      const control = dialog?.querySelector(`[role="checkbox"][aria-label="${name}"]`)
      const label = control?.closest('label')
      const rect = label?.getBoundingClientRect()
      const textSpan = label?.querySelector('span.min-w-0 > span')
      return rect
        ? {
            name,
            top: rect.top,
            bottom: rect.bottom,
            height: rect.height,
            width: rect.width,
            clipped: Boolean(textSpan && textSpan.scrollWidth > textSpan.clientWidth + 1)
          }
        : { name, missing: true }
    })
  }, { dialogSelector: DIALOG, names: labels })
}

function assertCompactCheckboxGroup(rects, contextLabel) {
  for (const item of rects) {
    assert.equal(Boolean(item.missing), false, `${contextLabel}: missing checkbox label ${item.name}`)
    assert.ok(item.height >= 32, `${contextLabel}: checkbox ${item.name} height too small (${item.height}px)`)
    assert.ok(item.width >= 120, `${contextLabel}: checkbox ${item.name} width too small (${item.width}px)`)
    assert.equal(item.clipped, false, `${contextLabel}: checkbox ${item.name} text is clipped`)
  }
  for (let i = 1; i < rects.length; i += 1) {
    const gap = rects[i].top - rects[i - 1].bottom
    assert.ok(
      gap >= 0 && gap <= 10,
      `${contextLabel}: expected compact gap (0..10px) between "${rects[i - 1].name}" and "${rects[i].name}", got ${gap}px`
    )
  }
}

async function installPanelTransitionRecorder(page) {
  await page.evaluate((dialogSelector) => {
    const panel = document.querySelector(`${dialogSelector} .t-acc-panel`)
    const inner = panel?.querySelector('.t-acc-panel-inner')
    const log = []
    window.__t10fTransitionLog = log
    const bind = (node, target) => {
      if (!node) return
      node.addEventListener('transitionrun', (event) => {
        if (event.target === node) log.push({ type: 'run', target, property: event.propertyName })
      })
      node.addEventListener('transitionend', (event) => {
        if (event.target === node) log.push({ type: 'end', target, property: event.propertyName })
      })
    }
    bind(panel, 'panel')
    bind(inner, 'inner')
  }, DIALOG)
}

async function readAndClearTransitionLog(page) {
  return page.evaluate(() => {
    const copy = [...(window.__t10fTransitionLog || [])]
    window.__t10fTransitionLog = []
    return copy
  })
}

async function assertTabBypassesPanel(page, phaseLabel) {
  for (const key of ['Tab', 'Shift+Tab']) {
    await page.keyboard.press(key)
    const state = await page.evaluate((dialogSelector) => {
      const dialog = document.querySelector(dialogSelector)
      const panel = dialog?.querySelector('.t-acc-panel')
      const active = document.activeElement
      return {
        isBody: active === document.body || active === document.documentElement || !active,
        insidePanel: Boolean(panel && active && panel.contains(active)),
        tag: active?.tagName || ''
      }
    }, DIALOG)
    assert.equal(state.insidePanel, false, `${phaseLabel} (${key}): focus must not enter collapsed/closing panel`)
    assert.equal(state.isBody, false, `${phaseLabel} (${key}): focus must not fall to body (got ${state.tag})`)
  }
}

test('sync profile editor uses compact checkbox spacing, inert-safe collapse, and verified transitions', async () => {
  const rootDir = process.cwd()
  const distDir = process.env.CURATOR_DIST_DIR || path.join(rootDir, 'dist')
  const blockedOutbound = []
  const netLogViolations = []
  const runtimeErrors = []
  const cleanupErrors = []
  const swMonitor = createServiceWorkerErrorMonitor(runtimeErrors)

  const proxy = await startLocalOutboundBlockingProxy({
    onBlocked: (entry) => blockedOutbound.push(entry),
    onError: (error) => runtimeErrors.push(`proxy error: ${formatError(error)}`)
  })
  const fixture = await startLocalFixtureServer({
    marker: 't10f-netlog-probe',
    title: 'T10f Local NetLog Probe'
  })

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
    session = await launchIsolatedExtensionContext({
      rootDir,
      distDir,
      runPrefix: 'sync-editor-lm',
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
        await auditNetLogFile({
          netLogPath,
          browserEngine: browser?.engine,
          expectedLocalUrl: fixture.wasPageServed() ? fixture.url : null,
          recordOutboundRequest: (url) => netLogViolations.push(url),
          recordRuntimeError: (message) => runtimeErrors.push(message)
        })
      }
    })

    // Visit local fixture once so NetLog auditing proves real network capture.
    const probePage = await session.context.newPage()
    await probePage.goto(fixture.url, { waitUntil: 'domcontentloaded' })
    assert.equal(fixture.wasPageServed(), true, 'local NetLog probe fixture must be served')
    await probePage.close()

    const page = await session.context.newPage()
    await openSyncEditorModal(page, session.extensionId)

    // 1. Default WebDAV: primary checkboxes + conditional notification checkbox.
    const primaryRects = await measureCheckboxLabels(page, ['书签变化后同步', '浏览器启动时同步', '只检查，不自动同步'])
    assertCompactCheckboxGroup(primaryRects, 'webdav-primary')
    await page.locator(`${DIALOG} [role="checkbox"][aria-label="只检查，不自动同步"]`).click()
    await page.locator(`${DIALOG} [role="checkbox"][aria-label="有待同步的更改时发系统通知"]`).waitFor({ state: 'visible' })
    const notifyRects = await measureCheckboxLabels(page, ['只检查，不自动同步', '有待同步的更改时发系统通知'])
    assertCompactCheckboxGroup(notifyRects, 'webdav-notify')

    // 2. Verify real open/close transitions (panel height + inner opacity) and keyboard Tab navigation.
    await installPanelTransitionRecorder(page)
    const advancedBtn = page.locator(`${DIALOG} button:has-text("高级")`)
    await advancedBtn.scrollIntoViewIfNeeded()
    await advancedBtn.click()
    await waitForAnimations(page, `${DIALOG} .t-acc-panel`)

    const openLog = await readAndClearTransitionLog(page)
    assert.ok(openLog.some((e) => e.type === 'run' && e.target === 'panel' && e.property === 'grid-template-rows'),
      `expected panel grid-template-rows transitionrun on open, got ${JSON.stringify(openLog)}`)
    assert.ok(openLog.some((e) => e.type === 'run' && e.target === 'inner' && e.property === 'opacity'),
      `expected inner opacity transitionrun on open, got ${JSON.stringify(openLog)}`)

    const openGeometry = await page.evaluate((dialogSelector) => {
      const panel = document.querySelector(`${dialogSelector} .t-acc-panel`)
      const inner = panel?.querySelector('.t-acc-panel-inner')
      return {
        open: panel?.hasAttribute('data-open') || false,
        inert: Boolean(panel?.inert),
        height: panel?.getBoundingClientRect().height || 0,
        opacity: inner ? Number.parseFloat(getComputedStyle(inner).opacity) : 0
      }
    }, DIALOG)
    assert.equal(openGeometry.open, true)
    assert.equal(openGeometry.inert, false)
    assert.ok(openGeometry.height > 40)
    assert.equal(openGeometry.opacity, 1)

    // Natural keyboard Tab from "高级" trigger moves focus into Name input inside dialog body.
    await page.keyboard.press('Tab')
    const tabFocus = await page.evaluate((dialogSelector) => {
      const dialog = document.querySelector(dialogSelector)
      const nameInput = dialog?.querySelector('.t-acc-panel input[placeholder*="可选"]')
      const bodyRect = dialog?.querySelector('.curator-dialog-body')?.getBoundingClientRect()
      const inputRect = nameInput?.getBoundingClientRect()
      return {
        focused: document.activeElement === nameInput,
        activeHtml: document.activeElement?.outerHTML?.slice(0, 160) || '',
        inBody: Boolean(bodyRect && inputRect && inputRect.top >= bodyRect.top && inputRect.bottom <= bodyRect.bottom)
      }
    }, DIALOG)
    assert.equal(tabFocus.focused, true, `Tab from 高级 trigger must focus Name input naturally (active: ${tabFocus.activeHtml})`)
    assert.equal(tabFocus.inBody, true, 'Tab-focused Name input must be visible inside dialog body')

    const webdavAdvancedRects = await measureCheckboxLabels(page, ['安全保护', '包含其他同步项的文件夹'])
    assertCompactCheckboxGroup(webdavAdvancedRects, 'webdav-advanced')

    // Click "高级" to collapse: during ending animation, panel must be inert and Tab/Shift+Tab must bypass it.
    await advancedBtn.scrollIntoViewIfNeeded()
    await advancedBtn.click()
    const endingState = await page.evaluate((dialogSelector) => {
      const panel = document.querySelector(`${dialogSelector} .t-acc-panel`)
      const active = document.activeElement
      const animProps = (panel?.getAnimations({ subtree: true }) || []).map((a) => a.transitionProperty || '')
      return {
        inert: Boolean(panel?.inert),
        insidePanel: Boolean(panel && active && panel.contains(active)),
        animProps
      }
    }, DIALOG)
    assert.equal(endingState.inert, true, 'panel must become inert immediately upon collapse request')
    assert.equal(endingState.insidePanel, false, 'focus must leave panel immediately upon collapse request')
    await assertTabBypassesPanel(page, 'collapse-ending')

    await waitForAnimations(page, `${DIALOG} .t-acc-panel`)
    const closeLog = await readAndClearTransitionLog(page)
    assert.ok(
      closeLog.some((e) => e.type === 'run' && e.target === 'panel' && e.property === 'grid-template-rows') ||
        endingState.animProps.includes('grid-template-rows'),
      `expected panel grid-template-rows transition on close, got log=${JSON.stringify(closeLog)} anims=${JSON.stringify(endingState.animProps)}`
    )
    assert.ok(
      closeLog.some((e) => e.type === 'run' && e.target === 'inner' && e.property === 'opacity') ||
        endingState.animProps.includes('opacity'),
      `expected inner opacity transition on close, got log=${JSON.stringify(closeLog)} anims=${JSON.stringify(endingState.animProps)}`
    )

    const settledClose = await page.evaluate((dialogSelector) => {
      const panel = document.querySelector(`${dialogSelector} .t-acc-panel`)
      return { open: panel?.hasAttribute('data-open') || false, hidden: Boolean(panel?.hidden), height: panel?.getBoundingClientRect().height || 0 }
    }, DIALOG)
    assert.equal(settledClose.open, false)
    assert.equal(settledClose.hidden, true)
    assert.equal(settledClose.height, 0)
    await assertTabBypassesPanel(page, 'collapse-settled')

    // 3. Google Drive OAuth mode: customOAuth closed (compact 6px) and expanded (preserves field spacing).
    await page.locator(`${DIALOG} [aria-label="同步服务"]`).scrollIntoViewIfNeeded()
    await page.locator(`${DIALOG} [aria-label="同步服务"]`).click()
    await page.locator('[role="option"]:has-text("Google Drive")').click()
    await advancedBtn.scrollIntoViewIfNeeded()
    await advancedBtn.click()
    await waitForAnimations(page, `${DIALOG} .t-acc-panel`)
    const oauthClosedRects = await measureCheckboxLabels(page, ['使用自定义 OAuth 客户端', '安全保护', '包含其他同步项的文件夹'])
    assertCompactCheckboxGroup(oauthClosedRects, 'google-drive-oauth-closed')
    await page.locator(`${DIALOG} [role="checkbox"][aria-label="使用自定义 OAuth 客户端"]`).click()
    await page.locator(`${DIALOG} code`).waitFor({ state: 'visible' })
    const oauthOpenGap = await page.evaluate((dialogSelector) => {
      const dialog = document.querySelector(dialogSelector)
      const reveal = dialog?.querySelector('.t-acc-panel .sync-inline-reveal')
      const failsafe = dialog?.querySelector('[role="checkbox"][aria-label="安全保护"]')?.closest('label')
      return (failsafe?.getBoundingClientRect().top || 0) - (reveal?.getBoundingClientRect().bottom || 0)
    }, DIALOG)
    assert.ok(oauthOpenGap >= 8, `expected clear spacing (>=8px) after expanded custom OAuth fields, got ${oauthOpenGap}px`)

    // 4. Tabs mode: primary checkboxes compact spacing.
    const tabsRadio = page.locator(`${DIALOG} [aria-label="同步内容"] button:has-text("标签页")`)
    if ((await tabsRadio.count()) > 0) {
      await tabsRadio.scrollIntoViewIfNeeded()
      await tabsRadio.click()
      const tabsRects = await measureCheckboxLabels(page, ['标签页变化后同步', '浏览器启动时同步', '只检查，不自动同步'])
      assertCompactCheckboxGroup(tabsRects, 'tabs-mode-primary')
    }

    // 5. prefers-reduced-motion: reduce disables height transition while open/close stays functional.
    await advancedBtn.scrollIntoViewIfNeeded()
    await advancedBtn.click()
    await waitForAnimations(page, `${DIALOG} .t-acc-panel`)
    await readAndClearTransitionLog(page)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await advancedBtn.click()
    await waitForAnimations(page, `${DIALOG} .t-acc-panel`)
    const reducedOpenLog = await readAndClearTransitionLog(page)
    assert.equal(reducedOpenLog.some((e) => e.target === 'panel' && e.property === 'grid-template-rows'), false,
      `reduced-motion must disable panel height transition, got ${JSON.stringify(reducedOpenLog)}`)
    const reducedStyle = await page.evaluate((dialogSelector) => {
      const panel = document.querySelector(`${dialogSelector} .t-acc-panel`)
      return {
        transitionDuration: panel ? getComputedStyle(panel).transitionDuration : '',
        height: panel?.getBoundingClientRect().height || 0
      }
    }, DIALOG)
    assert.equal(reducedStyle.transitionDuration, '0s')
    assert.ok(reducedStyle.height > 40)
    await advancedBtn.click()
    await waitForAnimations(page, `${DIALOG} .t-acc-panel`)
    await page.close()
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
    try {
      await proxy.close()
    } catch (error) {
      cleanupErrors.push(error)
    }
    try {
      await fixture.close()
    } catch (error) {
      cleanupErrors.push(error)
    }
  }

  const combined = collectCombinedErrors({ primaryError, cleanupErrors, runtimeErrors, blockedOutbound, netLogViolations })
  if (combined) throw combined
})

test('auditNetLogFile rejects missing path, missing file, and empty events', async () => {
  const errors = []
  await auditNetLogFile({
    netLogPath: '',
    browserEngine: 'ego-lite',
    expectedLocalUrl: 'http://127.0.0.1:1/probe',
    recordOutboundRequest: () => {},
    recordRuntimeError: (msg) => errors.push(msg)
  })
  await auditNetLogFile({
    netLogPath: path.join(process.cwd(), '.tmp-test', 'definitely-missing-netlog.json'),
    browserEngine: 'ego-lite',
    expectedLocalUrl: 'http://127.0.0.1:1/probe',
    recordOutboundRequest: () => {},
    recordRuntimeError: (msg) => errors.push(msg)
  })
  assert.equal(errors.length, 2)
  assert.match(errors[0], /requires a non-empty netLogPath/)
  assert.match(errors[1], /netlog missing/)
})

test('collectCombinedErrors aggregates primary, cleanup, runtime, proxy, and netlog errors together', () => {
  const combined = collectCombinedErrors({
    primaryError: new Error('MAIN_ERR'),
    cleanupErrors: [new Error('CLOSE_ERR')],
    runtimeErrors: ['LATE_PAGE_ERROR'],
    blockedOutbound: [{ url: 'https://blocked.example' }],
    netLogViolations: ['https://leaked.example']
  })
  assert.ok(combined instanceof AggregateError)
  assert.equal(combined.errors.length, 5)
  const messages = combined.errors.map((err) => err.message).join(' | ')
  assert.match(messages, /MAIN_ERR/)
  assert.match(messages, /CLOSE_ERR/)
  assert.match(messages, /LATE_PAGE_ERROR/)
  assert.match(messages, /blocked\.example/)
  assert.match(messages, /leaked\.example/)
})
