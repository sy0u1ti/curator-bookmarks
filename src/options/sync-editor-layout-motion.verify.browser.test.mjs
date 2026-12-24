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

export async function runSyncEditorAuditLifecycle({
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
      marker: 't10f-netlog-probe',
      title: 'T10f Local NetLog Probe'
    })
    session = await launchSession({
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
        await auditNetLog({
          netLogPath,
          browserEngine: browser?.engine,
          expectedLocalUrl: fixture.wasPageServed() ? fixture.url : null,
          recordOutboundRequest: (url) => netLogViolations.push(url),
          recordRuntimeError: (message) => runtimeErrors.push(message)
        })
      }
    })
    await runScenario({ session, fixture })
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

  const combined = collectCombinedErrors({ primaryError, cleanupErrors, runtimeErrors, blockedOutbound, netLogViolations })
  if (combined) throw combined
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
    const log = window.__t10fTransitionLog
    if (!Array.isArray(log)) return []
    return log.splice(0, log.length)
  })
}

function assertHeightAndOpacityTransitions(log, phaseLabel) {
  for (const [target, property] of [['panel', 'grid-template-rows'], ['inner', 'opacity']]) {
    assert.ok(
      log.some((e) => e.type === 'run' && e.target === target && e.property === property),
      `${phaseLabel}: expected ${target} ${property} transitionrun, got ${JSON.stringify(log)}`
    )
    assert.ok(
      log.some((e) => e.type === 'end' && e.target === target && e.property === property),
      `${phaseLabel}: expected ${target} ${property} transitionend, got ${JSON.stringify(log)}`
    )
  }
}

async function assertTabFocusesNameInput(page, phaseLabel) {
  await page.keyboard.press('Tab')
  const state = await page.evaluate((dialogSelector) => {
    const dialog = document.querySelector(dialogSelector)
    const nameInput = dialog?.querySelector('.t-acc-panel input[placeholder*="可选"]')
    const bodyRect = dialog?.querySelector('.curator-dialog-body')?.getBoundingClientRect()
    const inputRect = nameInput?.getBoundingClientRect()
    return {
      focused: document.activeElement === nameInput,
      inBody: Boolean(bodyRect && inputRect && inputRect.top >= bodyRect.top && inputRect.bottom <= bodyRect.bottom)
    }
  }, DIALOG)
  assert.equal(state.focused, true, `${phaseLabel}: Tab from 高级 trigger must focus Name input`)
  assert.equal(state.inBody, true, `${phaseLabel}: Tab-focused Name input must be visible inside dialog body`)
}

async function assertTabBypassesPanel(page, phaseLabel, { requireEndingActive = false, expectedNextButtonText = '取消' } = {}) {
  const startOnTrigger = await page.evaluate((dialogSelector) => {
    const dialog = document.querySelector(dialogSelector)
    const trigger = [...(dialog?.querySelectorAll('button') || [])].find((btn) => btn.textContent?.trim() === '高级')
    return Boolean(trigger && document.activeElement === trigger)
  }, DIALOG)
  assert.equal(startOnTrigger, true, `${phaseLabel}: keyboard traversal must start from 高级 trigger`)

  const steps = [
    { key: 'Tab', expectNext: true },
    { key: 'Shift+Tab', expectNext: false }
  ]
  for (const step of steps) {
    const beforeEnding = await page.evaluate((dialogSelector) => {
      const panel = document.querySelector(`${dialogSelector} .t-acc-panel`)
      return Boolean(
        panel?.hasAttribute('data-ending-style') &&
          panel.getAnimations({ subtree: true }).some((anim) => anim.playState === 'running')
      )
    }, DIALOG)
    await page.keyboard.press(step.key)
    const state = await page.evaluate((dialogSelector) => {
      const dialog = document.querySelector(dialogSelector)
      const panel = dialog?.querySelector('.t-acc-panel')
      const trigger = [...(dialog?.querySelectorAll('button') || [])].find((btn) => btn.textContent?.trim() === '高级')
      const active = document.activeElement
      return {
        isBody: active === document.body || active === document.documentElement || !active,
        insidePanel: Boolean(panel && active && panel.contains(active)),
        onTrigger: Boolean(trigger && active === trigger),
        activeText: active?.textContent?.trim() || '',
        endingActive: Boolean(
          panel?.hasAttribute('data-ending-style') &&
            panel.getAnimations({ subtree: true }).some((anim) => anim.playState === 'running')
        ),
        tag: active?.tagName || ''
      }
    }, DIALOG)
    if (requireEndingActive) {
      assert.equal(
        beforeEnding && state.endingActive,
        true,
        `${phaseLabel} (${step.key}): collapse ending animation must stay running across keystroke`
      )
    }
    assert.equal(state.insidePanel, false, `${phaseLabel} (${step.key}): focus must not enter collapsed/closing panel`)
    assert.equal(state.isBody, false, `${phaseLabel} (${step.key}): focus must not fall to body (got ${state.tag})`)
    if (step.expectNext) {
      assert.equal(state.onTrigger, false, `${phaseLabel} (Tab): focus must advance past 高级 trigger instead of staying put`)
      assert.equal(
        state.activeText,
        expectedNextButtonText,
        `${phaseLabel} (Tab): focus must land on "${expectedNextButtonText}" button, got "${state.activeText}" (${state.tag})`
      )
    } else {
      assert.equal(
        state.onTrigger,
        true,
        `${phaseLabel} (Shift+Tab): focus must return to 高级 trigger, got "${state.activeText}" (${state.tag})`
      )
    }
  }
}

test('sync profile editor uses compact checkbox spacing, inert-safe collapse, and verified transitions', async () => {
  await runSyncEditorAuditLifecycle({
    runScenario: async ({ session, fixture }) => {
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

      // 2. Verify real open/close transitions (run + end) and natural keyboard focus handling.
      await installPanelTransitionRecorder(page)
      const advancedBtn = page.locator(`${DIALOG} button:has-text("高级")`)
      await advancedBtn.scrollIntoViewIfNeeded()
      await advancedBtn.click()
      await waitForAnimations(page, `${DIALOG} .t-acc-panel`)
      const openLog = await readAndClearTransitionLog(page)
      assertHeightAndOpacityTransitions(openLog, 'normal-open')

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

      await assertTabFocusesNameInput(page, 'normal-open')
      const webdavAdvancedRects = await measureCheckboxLabels(page, ['安全保护', '包含其他同步项的文件夹'])
      assertCompactCheckboxGroup(webdavAdvancedRects, 'webdav-advanced')

      // Restore pointer modality without moving focus off Name input, then trigger non-focus-stealing collapse.
      await page.mouse.move(10, 10)
      const collapseStart = await page.evaluate(async (dialogSelector) => {
        const dialog = document.querySelector(dialogSelector)
        const trigger = [...(dialog?.querySelectorAll('button') || [])].find((btn) => btn.textContent?.trim() === '高级')
        const panel = dialog?.querySelector('.t-acc-panel')
        const nameInput = dialog?.querySelector('.t-acc-panel input[placeholder*="可选"]')
        const focusedBeforeCollapse = document.activeElement === nameInput
        trigger?.click()
        const focusReturnedSynchronously = document.activeElement === trigger
        await new Promise((resolve) => requestAnimationFrame(resolve))
        await new Promise((resolve) => requestAnimationFrame(resolve))
        const anims = panel?.getAnimations({ subtree: true }) || []
        for (const anim of anims) anim.playbackRate = 0.05
        return {
          focusedBeforeCollapse,
          focusReturnedSynchronously,
          inert: Boolean(panel?.inert),
          focusReturnedToTrigger: document.activeElement === trigger,
          attrs: {
            open: panel?.hasAttribute('data-open'),
            ending: panel?.hasAttribute('data-ending-style'),
            hidden: panel?.hidden,
            height: panel?.getBoundingClientRect().height,
            anims: anims.map((a) => ({ prop: a.transitionProperty, state: a.playState }))
          },
          endingActive: Boolean(panel?.hasAttribute('data-ending-style') && anims.some((a) => a.playState === 'running'))
        }
      }, DIALOG)
      assert.equal(collapseStart.focusedBeforeCollapse, true, 'Name input must still hold focus right before collapse click')
      assert.equal(collapseStart.focusReturnedSynchronously, true, 'focus must return synchronously to 高级 trigger upon collapse click')
      assert.equal(collapseStart.inert, true, 'panel must become inert immediately upon collapse request')
      assert.equal(collapseStart.focusReturnedToTrigger, true, 'focus must remain on 高级 trigger after collapse commit')
      assert.equal(collapseStart.endingActive, true, `collapse ending transition must be running after trigger click: ${JSON.stringify(collapseStart)}`)
      await assertTabBypassesPanel(page, 'collapse-ending', { requireEndingActive: true })

      await page.evaluate((dialogSelector) => {
        const panel = document.querySelector(`${dialogSelector} .t-acc-panel`)
        for (const anim of panel?.getAnimations({ subtree: true }) || []) anim.playbackRate = 1
      }, DIALOG)
      await waitForAnimations(page, `${DIALOG} .t-acc-panel`)
      const closeLog = await readAndClearTransitionLog(page)
      assertHeightAndOpacityTransitions(closeLog, 'normal-close')

      const settledClose = await page.evaluate((dialogSelector) => {
        const panel = document.querySelector(`${dialogSelector} .t-acc-panel`)
        return {
          open: panel?.hasAttribute('data-open') || false,
          hidden: Boolean(panel?.hidden),
          inert: Boolean(panel?.inert),
          height: panel?.getBoundingClientRect().height || 0
        }
      }, DIALOG)
      assert.equal(settledClose.open, false)
      assert.equal(settledClose.hidden, true)
      assert.equal(settledClose.inert, true)
      assert.equal(settledClose.height, 0)
      await assertTabBypassesPanel(page, 'collapse-settled')

      // 3. Google Drive OAuth mode: customOAuth closed (compact 6px) and expanded (preserves field spacing).
      await page.locator(`${DIALOG} [aria-label="同步服务"]`).scrollIntoViewIfNeeded()
      await page.locator(`${DIALOG} [aria-label="同步服务"]`).click()
      await page.locator('[role="option"]:has-text("Google Drive")').click()
      await advancedBtn.scrollIntoViewIfNeeded()
      await advancedBtn.click()
      await waitForAnimations(page, `${DIALOG} .t-acc-panel`)
      await readAndClearTransitionLog(page)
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

      // 4. Tabs mode via "要同步的本地文件夹" -> "标签页（所有普通窗口）" (no conditional skip).
      const folderSelect = page.locator(`${DIALOG} [aria-label="要同步的本地文件夹"]`)
      await folderSelect.scrollIntoViewIfNeeded()
      await folderSelect.click()
      const tabsOption = page.locator('[role="option"]:has-text("标签页（所有普通窗口）")')
      await tabsOption.waitFor({ state: 'visible', timeout: 10_000 })
      await tabsOption.click()
      await page.locator(`${DIALOG} [role="checkbox"][aria-label="标签页变化后同步"]`).waitFor({ state: 'visible', timeout: 10_000 })
      const tabsRects = await measureCheckboxLabels(page, ['标签页变化后同步', '浏览器启动时同步', '只检查，不自动同步'])
      assertCompactCheckboxGroup(tabsRects, 'tabs-mode-primary')

      // 5. prefers-reduced-motion: reduce disables height transitions in both directions while keeping focus/collapse intact.
      await advancedBtn.scrollIntoViewIfNeeded()
      await advancedBtn.click()
      await waitForAnimations(page, `${DIALOG} .t-acc-panel`)
      await readAndClearTransitionLog(page)

      await page.emulateMedia({ reducedMotion: 'reduce' })
      await advancedBtn.click()
      await waitForAnimations(page, `${DIALOG} .t-acc-panel`)
      const reducedOpenLog = await readAndClearTransitionLog(page)
      assert.equal(
        reducedOpenLog.some((e) => e.target === 'panel' && e.property === 'grid-template-rows'),
        false,
        `reduced-motion open must disable panel height transition, got ${JSON.stringify(reducedOpenLog)}`
      )
      const reducedOpenState = await page.evaluate((dialogSelector) => {
        const panel = document.querySelector(`${dialogSelector} .t-acc-panel`)
        return {
          open: panel?.hasAttribute('data-open') || false,
          inert: Boolean(panel?.inert),
          transitionDuration: panel ? getComputedStyle(panel).transitionDuration : '',
          height: panel?.getBoundingClientRect().height || 0
        }
      }, DIALOG)
      assert.equal(reducedOpenState.open, true)
      assert.equal(reducedOpenState.inert, false)
      assert.equal(reducedOpenState.transitionDuration, '0s')
      assert.ok(reducedOpenState.height > 40)
      await assertTabFocusesNameInput(page, 'reduced-motion-open')
      await page.mouse.move(10, 10)

      const reducedCollapseStart = await page.evaluate(async (dialogSelector) => {
        const dialog = document.querySelector(dialogSelector)
        const trigger = [...(dialog?.querySelectorAll('button') || [])].find((btn) => btn.textContent?.trim() === '高级')
        const panel = dialog?.querySelector('.t-acc-panel')
        const nameInput = dialog?.querySelector('.t-acc-panel input[placeholder*="可选"]')
        const focusedBeforeCollapse = document.activeElement === nameInput
        trigger?.click()
        const focusReturnedSynchronously = document.activeElement === trigger
        await new Promise((resolve) => requestAnimationFrame(resolve))
        return {
          focusedBeforeCollapse,
          focusReturnedSynchronously,
          inert: Boolean(panel?.inert),
          focusReturnedToTrigger: document.activeElement === trigger
        }
      }, DIALOG)
      assert.equal(reducedCollapseStart.focusedBeforeCollapse, true)
      assert.equal(reducedCollapseStart.focusReturnedSynchronously, true)
      assert.equal(reducedCollapseStart.inert, true)
      assert.equal(reducedCollapseStart.focusReturnedToTrigger, true)
      await waitForAnimations(page, `${DIALOG} .t-acc-panel`)
      const reducedCloseLog = await readAndClearTransitionLog(page)
      assert.equal(
        reducedCloseLog.some((e) => e.target === 'panel' && e.property === 'grid-template-rows'),
        false,
        `reduced-motion close must disable panel height transition, got ${JSON.stringify(reducedCloseLog)}`
      )
      const reducedClosedState = await page.evaluate((dialogSelector) => {
        const panel = document.querySelector(`${dialogSelector} .t-acc-panel`)
        return {
          open: panel?.hasAttribute('data-open') || false,
          hidden: Boolean(panel?.hidden),
          inert: Boolean(panel?.inert),
          height: panel?.getBoundingClientRect().height || 0
        }
      }, DIALOG)
      assert.equal(reducedClosedState.open, false)
      assert.equal(reducedClosedState.hidden, true)
      assert.equal(reducedClosedState.inert, true)
      assert.equal(reducedClosedState.height, 0)
      await assertTabBypassesPanel(page, 'reduced-motion-collapsed')

      await page.close()
    }
  })
})

test('runSyncEditorAuditLifecycle cleans up acquired proxy and aggregates errors when fixture start fails', async () => {
  let proxyCloseCalls = 0
  let launchCalls = 0
  await assert.rejects(
    runSyncEditorAuditLifecycle({
      startProxy: async () => ({
        url: 'http://127.0.0.1:43210',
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
      const messages = error.errors.map((e) => e.message).join(' | ')
      assert.match(messages, /FIXTURE_START_FAILED/)
      assert.match(messages, /PROXY_CLOSE_FAILED/)
      return true
    }
  )
  assert.equal(proxyCloseCalls, 1)
  assert.equal(launchCalls, 0)
})

test('auditNetLogFile rejects missing path, missing file, bad JSON, empty events, missing probe, and accepts valid probe', async () => {
  const probeUrl = 'http://127.0.0.1:45678/fixture/probe'
  await withIsolatedTempDir('netlog-audit', async (tmpDir) => {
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
        events: [{ source: { id: 1 }, type: 10, phase: 1, params: { url: 'http://127.0.0.1:45678/other' } }]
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
      assert.equal(runtimeErrors.length, 1, `${item.label}: expected 1 error, got ${JSON.stringify(runtimeErrors)}`)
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
      'netlog-dual-fail',
      async () => {
        throw new Error('PRIMARY_NETLOG_ASSERT_ERR')
      },
      {
        createDir: async () => '/fake/tmp-netlog-dir',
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
      'netlog-cleanup-only-fail',
      async () => 'ok',
      {
        createDir: async () => '/fake/tmp-netlog-dir-2',
        cleanupDir: async () => {
          throw new Error('CLEANUP_ONLY_ERROR')
        }
      }
    ),
    /CLEANUP_ONLY_ERROR/
  )
})

test('runSyncEditorAuditLifecycle aggregates main, close, late page/SW, proxy, and netlog errors via real callbacks', async () => {
  const fakeContext = new EventEmitter()
  const fakePage = new EventEmitter()
  fakePage.url = () => 'chrome-extension://fake/src/options/options.html'
  fakeContext.pages = () => [fakePage]
  fakeContext.serviceWorkers = () => []
  fakeContext.browser = () => null

  let proxyHooks = null
  let resolveLateWorker = null
  const lateWorkerGate = new Promise((resolve) => {
    resolveLateWorker = resolve
  })

  await assert.rejects(
    runSyncEditorAuditLifecycle({
      startProxy: async (hooks) => {
        proxyHooks = hooks
        return { url: 'http://127.0.0.1:41111', close: async () => {} }
      },
      startFixture: async () => ({
        url: 'http://127.0.0.1:41112/fixture/probe',
        wasPageServed: () => true,
        close: async () => {
          throw new Error('FIXTURE_CLOSE_ERR')
        }
      }),
      launchSession: async ({ onContextCreated, onBeforeCleanup }) => {
        await onContextCreated(fakeContext)
        return {
          context: fakeContext,
          extensionId: 'fake',
          close: async () => {
            fakePage.emit('pageerror', new Error('LATE_PAGE_ERROR'))
            const lateWorker = Object.assign(new EventEmitter(), {
              url: () => 'chrome-extension://fake/service-worker-loader.js',
              evaluate: async () => {
                await lateWorkerGate
                throw new Error('LATE_SW_INSTALL_ERR')
              }
            })
            fakeContext.emit('serviceworker', lateWorker)
            proxyHooks.onError(new Error('PROXY_SOCKET_ERR'))
            proxyHooks.onBlocked({ method: 'CONNECT', url: 'https://blocked.example:443' })
            await onBeforeCleanup({ netLogPath: 'fake-netlog.json', browser: { engine: 'ego-lite' } })
            queueMicrotask(() => resolveLateWorker())
          }
        }
      },
      auditNetLog: async ({ recordOutboundRequest }) => {
        recordOutboundRequest('https://leaked.example/ping')
      },
      runScenario: async () => {
        throw new Error('MAIN_SCENARIO_ERR')
      }
    }),
    (error) => {
      assert.ok(error instanceof AggregateError)
      assert.equal(error.errors.length, 5)
      const messages = error.errors.map((err) => err.message).join(' | ')
      assert.match(messages, /MAIN_SCENARIO_ERR/)
      assert.match(messages, /FIXTURE_CLOSE_ERR/)
      assert.match(messages, /LATE_PAGE_ERROR/)
      assert.match(messages, /LATE_SW_INSTALL_ERR/)
      assert.match(messages, /PROXY_SOCKET_ERR/)
      assert.match(messages, /blocked\.example/)
      assert.match(messages, /leaked\.example/)
      return true
    }
  )
})
