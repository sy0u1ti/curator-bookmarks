import assert from 'node:assert/strict'
import {
  applyTheme,
  assertBidirectionalTabLoop,
  assertNoFocusEscape,
  assertNoWarnings,
  assertOperableFocus,
  FOCUS_RING_THEMES,
  getLiveAnnouncement,
  getVisualStyleSnapshot,
  readLiveLog,
  startFocusEscapeMonitor,
  startLiveLog,
  stopLiveLog,
  treeItem,
  waitForFocusIndicatorChange,
  waitForLiveAnnouncement,
  waitForNextAnimationFrames
} from './aria-hidden-focus-browser-helpers.mjs'

const MODAL_LIVE_SELECTOR = 'div.sr-only[role="status"][aria-live="polite"][aria-atomic="true"]'
const ROUTING_LIVE_SELECTOR = '#rules span.sr-only[role="status"][aria-live="polite"][aria-atomic="true"]'
const SCOPE_DIALOG_SELECTOR = '[role="dialog"][aria-labelledby="scope-modal-title"]'
const MOVE_DIALOG_SELECTOR = '[role="dialog"][aria-labelledby="move-modal-title"]'

export async function runSettingsPopoverExactIdentityScenario(page, consoleWarnings) {
  await page.locator('nav [href="#availability"]').first().click()
  const settingsTrigger = page.locator('#settings-availability button', { hasText: '检测设置' }).first()
  await settingsTrigger.waitFor({ state: 'visible' })
  await settingsTrigger.evaluate((el) => {
    window.__t06ExactSettingsTrigger = el
  })
  await settingsTrigger.focus()
  await page.keyboard.press('Enter')

  const popover = page.locator('#availability-settings-popover')
  await popover.waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.activeElement?.id === 'availability-concurrency-input', null, { timeout: 4000 })

  await page.keyboard.press('Escape')
  await popover.waitFor({ state: 'hidden' })
  const exactIdentity = await page.evaluate(() => document.activeElement === window.__t06ExactSettingsTrigger)
  assert.equal(exactIdentity, true, 'Settings Popover Escape must return focus to exact original trigger button (===)')
  await assertOperableFocus(page, 'after settings popover single Escape')
  assertNoWarnings(consoleWarnings, 'settings popover Escape')
}

export async function runMoveModalRejectionAndLockedScenario(
  page,
  consoleWarnings,
  { fixture }
) {
  await page.locator('nav [href="#availability"]').first().click()
  const moveTrigger = page.locator('button[aria-label="批量移动可用性检测已选书签到文件夹"]').first()

  // MoveModal 0-selected rejection (delete selected bookmark while MoveModal is open).
  const rejectRowCheckbox = page.locator(`article[data-availability-result="${fixture.brokenRejectBookmarkId}"] [role="checkbox"]`).first()
  await rejectRowCheckbox.waitFor({ state: 'visible', timeout: 8000 })
  await rejectRowCheckbox.click()
  await moveTrigger.waitFor({ state: 'visible', timeout: 5000 })
  await page.waitForFunction(
    () => {
      const btn = document.querySelector('button[aria-label="批量移动可用性检测已选书签到文件夹"]')
      return Boolean(btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true')
    },
    null,
    { timeout: 5000 }
  )
  await moveTrigger.click()

  const moveDialog = page.locator(MOVE_DIALOG_SELECTOR)
  await moveDialog.waitFor({ state: 'visible' })

  // Remove the selected bookmark while MoveModal stays open so selectedResults becomes empty.
  await startLiveLog(page, MODAL_LIVE_SELECTOR)
  await page.evaluate(async (id) => {
    await chrome.bookmarks.remove(id)
  }, fixture.brokenRejectBookmarkId)

  await page.waitForFunction(
    () => !(document.getElementById('availability')?.textContent || '').includes('Broken Reject Fixture'),
    null,
    { timeout: 6000 }
  )

  await treeItem(moveDialog, fixture.barFolderId).click()
  await moveDialog.waitFor({ state: 'hidden' })
  await waitForNextAnimationFrames(page, 4)

  const moveRejectLog = await stopLiveLog(page)
  assert.equal(
    moveRejectLog.some((line) => line.includes('已选择文件夹')),
    false,
    `MoveModal 0-selected rejection must NEVER announce selection success, saw: ${JSON.stringify(moveRejectLog)}`
  )
  assert.equal(
    (await getLiveAnnouncement(page, MODAL_LIVE_SELECTOR)).includes('已选择文件夹'),
    false,
    'MoveModal 0-selected rejection must never leave a selection announcement in live region'
  )

  // Now select remaining broken bookmark, test unlocked empty + non-empty query bidirectional wrap, then Blocker #2 locked interleaving.
  const brokenRowCheckbox = page.locator(`article[data-availability-result="${fixture.brokenBookmarkId}"] [role="checkbox"]`).first()
  await brokenRowCheckbox.waitFor({ state: 'visible', timeout: 6000 })
  await brokenRowCheckbox.click()
  await moveTrigger.waitFor({ state: 'visible', timeout: 5000 })
  await moveTrigger.evaluate((el) => {
    window.__t06ExactMoveTrigger = el
  })
  await moveTrigger.focus()
  await page.keyboard.press('Enter')
  await moveDialog.waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.activeElement?.id === 'move-search-input', null, { timeout: 4000 })

  await assertBidirectionalTabLoop(
    page,
    MOVE_DIALOG_SELECTOR,
    'MoveModal (unlocked, empty query)',
    {
      expectedOrder: [
        'BUTTON:关闭文件夹选择器并返回原位置',
        'INPUT:move-search-input',
        'BUTTON:treeitem'
      ],
      minDistinctControls: 3
    }
  )

  // MoveModal unlocked non-empty-query bidirectional wrap.
  const moveSearchInput = page.locator('#move-search-input')
  await moveSearchInput.fill('Needle')
  await waitForLiveAnnouncement(page, MODAL_LIVE_SELECTOR, '找到 1 个匹配的文件夹', 'MoveModal filter Needle')
  await assertBidirectionalTabLoop(
    page,
    MOVE_DIALOG_SELECTOR,
    'MoveModal (unlocked, with query)',
    {
      expectedOrder: [
        'BUTTON:关闭文件夹选择器并返回原位置',
        'INPUT:move-search-input',
        'BUTTON:清空搜索词并返回输入框',
        'BUTTON:treeitem'
      ],
      minDistinctControls: 4
    }
  )
  await moveDialog.locator('button[aria-label="清空搜索词并返回输入框"]').click()
  await page.waitForFunction(() => document.activeElement?.id === 'move-search-input', null, { timeout: 4000 })

  // One Escape closes the unlocked dialog and returns focus to the same trigger.
  await page.keyboard.press('Escape')
  await moveDialog.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => document.activeElement === window.__t06ExactMoveTrigger, null, { timeout: 4000 })
  await assertOperableFocus(page, 'after unlocked MoveModal Escape')
  await page.keyboard.press('Enter')
  await moveDialog.waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.activeElement?.id === 'move-search-input', null, { timeout: 4000 })

  // Pause chrome.bookmarks.move so MoveModal enters locked state cleanly.
  await page.evaluate(() => {
    const origMove = chrome.bookmarks.move.bind(chrome.bookmarks)
    window.__t06RestoreBookmarksMove = () => {
      chrome.bookmarks.move = origMove
    }
    window.__t06PendingMoves = []
    chrome.bookmarks.move = (id, dest, cb) => {
      const promise = new Promise((resolve, reject) => {
        window.__t06PendingMoves.push(() => {
          Promise.resolve(origMove(id, dest)).then((res) => {
            cb?.(res)
            resolve(res)
          }, reject)
        })
      })
      return promise
    }
  })

  // Expand Bar -> Group while query is empty so Needle is directly clickable and Bar's collapse toggle stays visible when locked.
  const moveBarItem = treeItem(moveDialog, fixture.barFolderId)
  if ((await moveBarItem.getAttribute('aria-expanded')) !== 'true') {
    await moveBarItem.focus()
    await page.keyboard.press('ArrowRight')
  }
  const moveGroupItem = treeItem(moveDialog, fixture.groupFolderId)
  await moveGroupItem.waitFor({ state: 'visible', timeout: 4000 })
  if ((await moveGroupItem.getAttribute('aria-expanded')) !== 'true') {
    await moveGroupItem.focus()
    await page.keyboard.press('ArrowRight')
  }
  const moveNeedleItem = treeItem(moveDialog, fixture.needleFolderId)
  await moveNeedleItem.waitFor({ state: 'visible', timeout: 4000 })

  // Observe announcements and focus from before the lock starts until it is released.
  await startLiveLog(page, MODAL_LIVE_SELECTOR)
  await moveNeedleItem.focus()
  await startFocusEscapeMonitor(page, MOVE_DIALOG_SELECTOR)
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => window.__t06PendingMoves.length > 0, null, { timeout: 6000 })
  await page.waitForFunction((dialogSel) => {
    const items = Array.from(document.querySelectorAll(`${dialogSel} [role="treeitem"]`))
    return items.length > 0 && items.every((el) => el instanceof HTMLButtonElement && el.disabled)
  }, MOVE_DIALOG_SELECTOR, { timeout: 6000 })

  // Verify busy aria-label and that locked toggle button is disabled and cannot collapse/expand.
  const landing = await assertOperableFocus(page, 'MoveModal lock landing')
  assert.equal(landing.dialogRole, '批量移动书签', `Locking must keep focus inside MoveModal: ${JSON.stringify(landing)}`)
  assert.equal(landing.id, 'move-search-input', 'Locking must move focus from the disabled row to the search input')
  const lockedLabels = await moveDialog.locator('[role="treeitem"]').evaluateAll((items) =>
    items.map((item) => item.getAttribute('aria-label') || '')
  )
  assert.ok(lockedLabels.length > 0)
  for (const label of lockedLabels) {
    assert.match(label, /（不可选：检测或移动操作正在进行）$/, 'every locked row must state the busy reason')
  }
  const lockedBarInfo = await treeItem(moveDialog, fixture.barFolderId).evaluate((item) => ({
    expandedBefore: item.getAttribute('aria-expanded') || '',
    toggleDisabled: item.parentElement.querySelector('button[aria-label^="收起"], button[aria-label^="展开"]')?.disabled ?? null
  }))
  assert.equal(lockedBarInfo.toggleDisabled, true, 'Locked tree node toggle button must be disabled')

  // Locked Tab/Shift+Tab skips disabled treeitems.
  await assertBidirectionalTabLoop(
    page,
    MOVE_DIALOG_SELECTOR,
    'MoveModal (locked, empty query)',
    {
      expectedOrder: [
        'BUTTON:关闭文件夹选择器并返回原位置',
        'INPUT:move-search-input'
      ],
      minDistinctControls: 2
    }
  )

  // Interleave non-empty search, clear search, Cancel button, and Escape while locked -> pendingSelectionRef MUST survive!
  await moveSearchInput.fill('Needle')
  await waitForLiveAnnouncement(page, MODAL_LIVE_SELECTOR, '找到 1 个匹配的文件夹', 'MoveModal locked search')
  await assertBidirectionalTabLoop(
    page,
    MOVE_DIALOG_SELECTOR,
    'MoveModal (locked, with query)',
    {
      expectedOrder: [
        'BUTTON:关闭文件夹选择器并返回原位置',
        'INPUT:move-search-input',
        'BUTTON:清空搜索词并返回输入框'
      ],
      minDistinctControls: 3
    }
  )
  await moveDialog.locator('button[aria-label="清空搜索词并返回输入框"]').click()
  await page.waitForFunction(() => document.activeElement?.id === 'move-search-input', null, { timeout: 4000 })
  await moveDialog.locator('button[aria-label="关闭文件夹选择器并返回原位置"]').click()
  assert.equal(await moveDialog.isVisible(), true, 'Cancel button while MoveModal is locked must keep modal open')
  await page.keyboard.press('Escape')
  assert.equal(await moveDialog.isVisible(), true, 'Escape while MoveModal is locked must keep modal open')
  const expandedAfterLocked = await treeItem(moveDialog, fixture.barFolderId).getAttribute('aria-expanded')
  assert.equal(expandedAfterLocked, lockedBarInfo.expandedBefore, 'Locked Bar node expand state must remain unchanged')

  await waitForNextAnimationFrames(page, 3)
  await assertNoFocusEscape(page, 'MoveModal while locked')
  const lockedAnnouncements = await readLiveLog(page)
  assert.equal(
    lockedAnnouncements.some((line) => line.startsWith('已选择文件夹') || line.startsWith('已关闭弹窗')),
    false,
    `Locked MoveModal must not announce early: ${JSON.stringify(lockedAnnouncements)}`
  )

  assert.ok(
    await page.evaluate(() => window.__t06PendingMoves.length > 0),
    'chrome.bookmarks.move must still be held while the locked state is checked'
  )
  await page.evaluate(() => {
    const runners = window.__t06PendingMoves.splice(0)
    window.__t06RestoreBookmarksMove()
    for (const run of runners) run()
  })

  await moveDialog.waitFor({ state: 'hidden', timeout: 8000 })
  await waitForLiveAnnouncement(
    page,
    MODAL_LIVE_SELECTOR,
    `已选择文件夹「${fixture.paths.needle}」`,
    'MoveModal announces selection once after locked interleaving finishes'
  )
  await waitForNextAnimationFrames(page, 4)
  const releaseAnnouncements = await stopLiveLog(page)
  const selectionHits = releaseAnnouncements.filter((line) => line === `已选择文件夹「${fixture.paths.needle}」`)
  assert.equal(
    selectionHits.length,
    1,
    `Locked MoveModal release must announce selection exactly once, got: ${JSON.stringify(releaseAnnouncements)}`
  )
  await assertOperableFocus(page, 'after MoveModal locked completion')
  assertNoWarnings(consoleWarnings, 'MoveModal rejection and locked interleaving')
}

export async function runRoutingPickerAndThemeRingsScenario(page, consoleWarnings, { fixture }) {
  await page.locator('nav [href="#rules"]').first().click()
  await page.locator('#rules').waitFor({ state: 'visible', timeout: 8000 })
  const addRuleButton = page.locator('#rules-empty-new-rule, #rules-new-rule').first()
  await addRuleButton.waitFor({ state: 'visible', timeout: 8000 })
  await addRuleButton.click()
  const routingTrigger = page.locator('#rules button[aria-label="选择目标文件夹"]').first()
  await routingTrigger.waitFor({ state: 'visible', timeout: 8000 })
  await routingTrigger.evaluate((el) => {
    window.__t06ExactRoutingTrigger = el
  })

  // Light, dark, and forced-colors focus ring verification on trigger + popup option + ScopeModal treeitem.
  for (const theme of FOCUS_RING_THEMES) {
    await applyTheme(page, theme)

    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    })
    const beforeTrigger = await getVisualStyleSnapshot(routingTrigger)
    await routingTrigger.focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Shift+Tab')
    await waitForFocusIndicatorChange(routingTrigger, beforeTrigger, `RoutingFolderPicker trigger (${theme.name})`)
  }

  await applyTheme(page, FOCUS_RING_THEMES[0])

  // Open RoutingFolderPicker popup.
  await routingTrigger.focus()
  await page.keyboard.press('Enter')
  const popupSelector = '.base-select-popup[aria-label="选择文件夹"]'
  const routingPopup = page.locator(popupSelector)
  await routingPopup.waitFor({ state: 'visible' })

  await page.waitForFunction(
    (sel) => document.querySelector(sel)?.contains(document.activeElement),
    popupSelector,
    { timeout: 4000 }
  )
  assert.equal(
    await routingPopup.locator('[role="option"][aria-disabled="true"]').getAttribute('aria-label'),
    `${fixture.paths.slash}（不可选：名称里有 /，规则无法准确找到这个文件夹）`
  )

  // Routing empty-query single-input bidirectional Tab / Shift+Tab wrap.
  await assertBidirectionalTabLoop(
    page,
    popupSelector,
    'RoutingFolderPicker (empty query, single input)',
    {
      expectedOrder: ['INPUT:combobox'],
      minDistinctControls: 1
    }
  )

  // Non-empty query: 2-control wrap (input + clear button) + filter & clear behavior.
  const comboboxInput = routingPopup.locator('input[role="combobox"]')
  assert.equal(await routingPopup.locator('input[aria-label="搜索文件夹名称或路径"]').count(), 1)
  assert.equal(await comboboxInput.getAttribute('aria-label'), '搜索文件夹名称或路径')
  await comboboxInput.fill('Needle')
  await waitForLiveAnnouncement(page, ROUTING_LIVE_SELECTOR, '找到 1 个匹配的文件夹', 'RoutingFolderPicker filter Needle')
  await assertBidirectionalTabLoop(
    page,
    popupSelector,
    'RoutingFolderPicker (with query)',
    {
      expectedOrder: ['INPUT:combobox', 'BUTTON:清空搜索词并返回输入框'],
      minDistinctControls: 2
    }
  )

  await routingPopup.locator('button[aria-label="清空搜索词并返回输入框"]').click()
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'combobox', null, { timeout: 4000 })

  // One Escape closes the popup, returns focus to the same trigger, and leaves no filter announcement behind.
  await comboboxInput.fill('Needle')
  await waitForLiveAnnouncement(page, ROUTING_LIVE_SELECTOR, '找到 1 个匹配的文件夹', 'RoutingFolderPicker filter before Escape')
  await page.keyboard.press('Escape')
  await routingPopup.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => document.activeElement === window.__t06ExactRoutingTrigger, null, { timeout: 4000 })
  await page.waitForFunction(
    () => [...document.querySelectorAll('#rules .sr-only[role="status"][aria-live="polite"]')]
      .every((node) => (node.textContent || '').trim() === ''),
    null,
    { timeout: 4000 }
  )
  await page.keyboard.press('Enter')
  await routingPopup.waitFor({ state: 'visible' })

  // Select Needle and verify announcement + trigger update.
  await comboboxInput.fill('Needle')
  await waitForLiveAnnouncement(page, ROUTING_LIVE_SELECTOR, '找到 1 个匹配的文件夹', 'RoutingFolderPicker re-filter Needle')
  await routingPopup.locator('[role="option"]:not([aria-label^="新建文件夹"])', { hasText: /\/Needle$/ }).click()
  await routingPopup.waitFor({ state: 'hidden' })
  await waitForLiveAnnouncement(
    page,
    ROUTING_LIVE_SELECTOR,
    `已选择文件夹「${fixture.paths.needle}」`,
    'RoutingFolderPicker select Needle'
  )
  const updatedRoutingTrigger = page.locator('#rules button[aria-label^="当前已选文件夹："]').first()
  assert.equal(
    await updatedRoutingTrigger.getAttribute('aria-label'),
    `当前已选文件夹：${fixture.paths.needle}，点击更改`
  )

  await updatedRoutingTrigger.focus()
  await page.keyboard.press('Enter')
  await routingPopup.waitFor({ state: 'visible' })
  await comboboxInput.fill('常用工具集')
  await waitForLiveAnnouncement(page, ROUTING_LIVE_SELECTOR, '找到 1 个匹配的文件夹', 'RoutingFolderPicker filter tools folder')
  await routingPopup.locator('[role="option"]:not([aria-label^="新建文件夹"])', { hasText: /\/常用工具集$/ }).click()
  await routingPopup.waitFor({ state: 'hidden' })
  await waitForLiveAnnouncement(page, ROUTING_LIVE_SELECTOR, `已选择文件夹「${fixture.paths.tools}」`, 'RoutingFolderPicker select tools folder')
  assert.equal(await updatedRoutingTrigger.getAttribute('aria-label'), `当前已选文件夹：${fixture.paths.tools}，点击更改`)

  // Verify light, dark, and forced-colors focus rings on ScopeModal treeitem as well.
  await page.locator('nav [href="#availability"]').first().click()
  const scopeTrigger = page.locator('[data-scope-picker-trigger="availability"]').first()
  await scopeTrigger.focus()
  await page.keyboard.press('Enter')
  const scopeDialog = page.locator(SCOPE_DIALOG_SELECTOR)
  await scopeDialog.waitFor({ state: 'visible' })
  const firstTreeItem = scopeDialog.locator('[role="treeitem"]').first()
  for (const theme of FOCUS_RING_THEMES) {
    await applyTheme(page, theme)
    await page.locator('#scope-search-input').focus()
    const beforeItem = await getVisualStyleSnapshot(firstTreeItem)
    await page.keyboard.press('Tab')
    await waitForFocusIndicatorChange(firstTreeItem, beforeItem, `ScopeModal treeitem (${theme.name})`)
  }
  await page.emulateMedia({ colorScheme: 'light', forcedColors: 'none' })
  await page.keyboard.press('Escape')
  await scopeDialog.waitFor({ state: 'hidden' })
  assertNoWarnings(consoleWarnings, 'RoutingFolderPicker and theme focus rings')
}
