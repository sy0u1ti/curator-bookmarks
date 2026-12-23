import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { launchIsolatedExtensionContext } from '../testing/isolated-browser.mjs'
import {
  parseNetLogOutboundRequests,
  startLocalOutboundBlockingProxy
} from '../../scripts/verify-real-run.mjs'

const DIALOG = '[role="dialog"][aria-labelledby="sync-editor-title"]'

function parseMaxDurationMs(rawDuration) {
  return String(rawDuration || '')
    .split(',')
    .map((part) => part.trim())
    .reduce((max, token) => {
      if (token.endsWith('ms')) return Math.max(max, Number.parseFloat(token) || 0)
      if (token.endsWith('s')) return Math.max(max, (Number.parseFloat(token) || 0) * 1000)
      return max
    }, 0)
}

async function waitForPanelAnimations(page) {
  await page.evaluate(async (dialogSelector) => {
    const panel = document.querySelector(`${dialogSelector} .t-acc-panel`)
    if (!panel) return
    const animations = panel
      .getAnimations({ subtree: true })
      .filter((anim) => anim.effect?.getComputedTiming().iterations !== Infinity)
    await Promise.allSettled(animations.map((anim) => anim.finished))
  }, DIALOG)
}

async function openSyncEditorModal(page, extensionId) {
  await page.goto(`chrome-extension://${extensionId}/src/options/options.html#backup`, { waitUntil: 'domcontentloaded' })
  const addSyncBtn = page.locator('#settings-sync button[aria-label="添加同步"]')
  await addSyncBtn.waitFor({ state: 'visible', timeout: 15_000 })
  await addSyncBtn.click()
  await page.waitForSelector('#sync-editor-title', { state: 'visible', timeout: 10_000 })
  await page.evaluate(async (dialogSelector) => {
    const dialog = document.querySelector(dialogSelector)
    if (!dialog) return
    const animations = dialog
      .getAnimations({ subtree: true })
      .filter((anim) => anim.effect?.getComputedTiming().iterations !== Infinity)
    await Promise.allSettled(animations.map((anim) => anim.finished))
  }, DIALOG)
}

async function measureCheckboxLabels(page, labels) {
  return page.evaluate(({ dialogSelector, names }) => {
    const dialog = document.querySelector(dialogSelector)
    return names.map((name) => {
      const control = dialog?.querySelector(`[role="checkbox"][aria-label="${name}"]`)
      const label = control?.closest('label')
      const rect = label?.getBoundingClientRect()
      return rect
        ? { name, top: rect.top, bottom: rect.bottom, height: rect.height, width: rect.width }
        : { name, missing: true }
    })
  }, { dialogSelector: DIALOG, names: labels })
}

test('sync profile editor uses compact checkbox spacing and smooth advanced disclosure motion', async () => {
  const rootDir = process.cwd()
  const distDir = process.env.CURATOR_DIST_DIR || path.join(rootDir, 'dist')
  const blockedOutbound = []
  const netLogViolations = []
  const pageErrors = []

  const proxy = await startLocalOutboundBlockingProxy({
    onBlocked: (entry) => blockedOutbound.push(entry)
  })

  let session = null
  let primaryError = null
  try {
    session = await launchIsolatedExtensionContext({
      rootDir,
      distDir,
      runPrefix: 'sync-editor-lm',
      headless: true,
      enableNetLog: true,
      proxyServer: proxy.url,
      hostResolverRules: 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
      onBeforeCleanup: async ({ netLogPath, browser }) => {
        if (!netLogPath) return
        const rawNetLog = await readFile(netLogPath, 'utf8')
        const forbiddenUrls = parseNetLogOutboundRequests(JSON.parse(rawNetLog), {
          allowEgoLiteBuiltInUpdateProbe: browser?.engine === 'ego-lite'
        })
        netLogViolations.push(...forbiddenUrls)
      }
    })

    const page = await session.context.newPage()
    page.on('pageerror', (error) => pageErrors.push(error.message))

    await openSyncEditorModal(page, session.extensionId)

    // 1. Verify primary sync option checkboxes have compact spacing without overlap/clipping.
    const primaryLabels = ['书签变化后同步', '浏览器启动时同步', '只检查，不自动同步']
    const primaryRects = await measureCheckboxLabels(page, primaryLabels)
    for (const item of primaryRects) {
      assert.equal(Boolean(item.missing), false, `missing checkbox label: ${item.name}`)
      assert.ok(item.height >= 32, `checkbox label height too small for ${item.name}: ${item.height}`)
    }
    const gap1 = primaryRects[1].top - primaryRects[0].bottom
    const gap2 = primaryRects[2].top - primaryRects[1].bottom
    assert.ok(gap1 >= 0 && gap1 <= 10, `expected compact gap1 (0..10px), got ${gap1}px`)
    assert.ok(gap2 >= 0 && gap2 <= 10, `expected compact gap2 (0..10px), got ${gap2}px`)

    // Reveal conditional notification checkbox and verify its gap is equally compact.
    await page.locator(`${DIALOG} [role="checkbox"][aria-label="只检查，不自动同步"]`).click()
    await page.locator(`${DIALOG} [role="checkbox"][aria-label="有待同步的更改时发系统通知"]`).waitFor({ state: 'visible' })
    const withNotifyRects = await measureCheckboxLabels(page, ['只检查，不自动同步', '有待同步的更改时发系统通知'])
    const notifyGap = withNotifyRects[1].top - withNotifyRects[0].bottom
    assert.ok(notifyGap >= 0 && notifyGap <= 10, `expected compact notifyGap (0..10px), got ${notifyGap}px`)

    // 2. Verify "高级" disclosure expands and collapses with real CSS transitions.
    const advancedBtn = page.locator(`${DIALOG} button:has-text("高级")`)
    await advancedBtn.scrollIntoViewIfNeeded()
    await advancedBtn.click()
    await page.locator(`${DIALOG} [role="checkbox"][aria-label="安全保护"]`).waitFor({ state: 'visible' })

    const openTransition = await page.evaluate((dialogSelector) => {
      const panel = document.querySelector(`${dialogSelector} .t-acc-panel`)
      const style = panel ? getComputedStyle(panel) : null
      return {
        inlineTransition: panel?.style.transition || '',
        transitionProperty: style?.transitionProperty || '',
        transitionDuration: style?.transitionDuration || ''
      }
    }, DIALOG)
    assert.notEqual(openTransition.inlineTransition, 'none', 'advanced panel must not hardcode inline transition: none')
    assert.match(openTransition.transitionProperty, /grid-template-rows/, `expected grid-template-rows transition, got: ${openTransition.transitionProperty}`)
    assert.ok(parseMaxDurationMs(openTransition.transitionDuration) > 0, `expected positive transition duration, got: ${openTransition.transitionDuration}`)

    await waitForPanelAnimations(page)

    // Verify expanded content is visible, focusable, and advanced checkboxes are compact.
    const expandedCheck = await page.evaluate((dialogSelector) => {
      const dialog = document.querySelector(dialogSelector)
      const panel = dialog?.querySelector('.t-acc-panel')
      const nameInput = dialog?.querySelector('input[placeholder*="可选"]')
      nameInput?.scrollIntoView({ block: 'center' })
      nameInput?.focus()
      const bodyRect = dialog?.querySelector('.curator-dialog-body')?.getBoundingClientRect()
      const inputRect = nameInput?.getBoundingClientRect()
      return {
        panelHeight: panel?.getBoundingClientRect().height || 0,
        focused: document.activeElement === nameInput,
        inBody: Boolean(bodyRect && inputRect && inputRect.top >= bodyRect.top && inputRect.bottom <= bodyRect.bottom)
      }
    }, DIALOG)
    assert.ok(expandedCheck.panelHeight > 40, `expected expanded panel height > 40, got ${expandedCheck.panelHeight}`)
    assert.equal(expandedCheck.focused, true, 'expected advanced name input to receive focus')
    assert.equal(expandedCheck.inBody, true, 'expected focused advanced input to be visible inside dialog body')

    const advancedCheckboxRects = await measureCheckboxLabels(page, ['安全保护', '包含其他同步项的文件夹'])
    const advancedGap = advancedCheckboxRects[1].top - advancedCheckboxRects[0].bottom
    assert.ok(advancedGap >= 0 && advancedGap <= 10, `expected compact advanced checkbox gap (0..10px), got ${advancedGap}px`)

    // Collapse "高级" and verify it closes cleanly.
    await advancedBtn.scrollIntoViewIfNeeded()
    await advancedBtn.click()
    await waitForPanelAnimations(page)
    const collapsedState = await page.evaluate((dialogSelector) => {
      const panel = document.querySelector(`${dialogSelector} .t-acc-panel`)
      return {
        open: panel?.hasAttribute('data-open') || false,
        height: panel ? panel.getBoundingClientRect().height : 0
      }
    }, DIALOG)
    assert.equal(collapsedState.open, false, 'expected advanced panel to lose data-open after collapse')
    assert.equal(collapsedState.height, 0, `expected collapsed panel height 0, got ${collapsedState.height}`)

    // 3. Verify prefers-reduced-motion: reduce expands and collapses reliably without errors.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await advancedBtn.click()
    await page.locator(`${DIALOG} [role="checkbox"][aria-label="安全保护"]`).waitFor({ state: 'visible' })
    const reducedOpen = await page.evaluate((dialogSelector) => {
      const panel = document.querySelector(`${dialogSelector} .t-acc-panel`)
      const input = document.querySelector(`${dialogSelector} input[placeholder*="可选"]`)
      input?.focus()
      return {
        height: panel?.getBoundingClientRect().height || 0,
        focused: document.activeElement === input
      }
    }, DIALOG)
    assert.ok(reducedOpen.height > 40, `expected reduced-motion expanded height > 40, got ${reducedOpen.height}`)
    assert.equal(reducedOpen.focused, true, 'expected focusable input under reduced-motion')

    await advancedBtn.scrollIntoViewIfNeeded()
    await advancedBtn.click()
    await waitForPanelAnimations(page)
    const reducedCollapsed = await page.evaluate((dialogSelector) => {
      const panel = document.querySelector(`${dialogSelector} .t-acc-panel`)
      return { open: panel?.hasAttribute('data-open') || false, height: panel ? panel.getBoundingClientRect().height : 0 }
    }, DIALOG)
    assert.equal(reducedCollapsed.open, false, 'expected reduced-motion collapse to clear data-open')
    assert.equal(reducedCollapsed.height, 0, `expected reduced-motion collapsed height 0, got ${reducedCollapsed.height}`)

    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`)
    await page.close()
  } catch (error) {
    primaryError = error
  } finally {
    const cleanupErrors = []
    if (session) {
      try {
        await session.close()
      } catch (error) {
        cleanupErrors.push(error)
      }
    }
    try {
      await proxy.close()
    } catch (error) {
      cleanupErrors.push(error)
    }
    if (primaryError && cleanupErrors.length > 0) {
      throw new AggregateError([primaryError, ...cleanupErrors], 'Test and cleanup failed')
    }
    if (primaryError) throw primaryError
    if (cleanupErrors.length > 0) {
      throw cleanupErrors.length === 1 ? cleanupErrors[0] : new AggregateError(cleanupErrors, 'Cleanup failed')
    }
  }

  assert.deepEqual(blockedOutbound, [], `unexpected outbound proxy requests: ${JSON.stringify(blockedOutbound)}`)
  assert.deepEqual(netLogViolations, [], `unexpected NetLog outbound requests: ${JSON.stringify(netLogViolations)}`)
})
