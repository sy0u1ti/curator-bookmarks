import assert from 'node:assert/strict'
import {
  applyTheme,
  assertBidirectionalTabLoop,
  assertDistinctActiveFocusRing,
  assertNoWarnings,
  assertOperableFocus,
  FOCUS_RING_THEMES,
  readActiveVsSelectedRowVisual,
  readLiveTexts,
  startLiveLog,
  stopLiveLog,
  treeItem,
  waitForLiveAnnouncement,
  waitForNextAnimationFrames
} from './aria-hidden-focus-browser-helpers.mjs'

const ANY_LIVE_SELECTOR = '.sr-only[role="status"][aria-live="polite"]'
const MODAL_LIVE_SELECTOR = 'div.sr-only[role="status"][aria-live="polite"][aria-atomic="true"]'
const SCOPE_DIALOG_SELECTOR = '[role="dialog"][aria-labelledby="scope-modal-title"]'

async function chooseScope(page, trigger, dialog, folderId) {
  await trigger.focus()
  await page.keyboard.press('Enter')
  await dialog.waitFor({ state: 'visible' })
  await treeItem(dialog, folderId).click()
  await dialog.waitFor({ state: 'hidden' })
}

async function assertSelectedScopeId(page, trigger, dialog, folderId, label) {
  await trigger.focus()
  await page.keyboard.press('Enter')
  await dialog.waitFor({ state: 'visible' })
  const selected = await dialog.locator('[role="treeitem"][aria-selected="true"]').evaluateAll((items) =>
    items.map((item) => item.closest('[data-folder-picker-row-key]').getAttribute('data-folder-picker-row-key'))
  )
  assert.deepEqual(selected, [folderId || '__root__'], `${label}: actual scope id`)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
}

async function assertRefusedAiScopeStaysSilent(
  page,
  trigger,
  dialog,
  { clickedId, keptId, releaseAvailabilityScan, label }
) {
  await startLiveLog(page, MODAL_LIVE_SELECTOR)
  await chooseScope(page, trigger, dialog, clickedId)
  await waitForLiveAnnouncement(page, MODAL_LIVE_SELECTOR, '已关闭弹窗，焦点返回「选择书签智能分析范围」', label)
  await assertOperableFocus(page, label)
  await releaseAvailabilityScan()
  await page.locator('nav [href="#ai"]').first().click()
  await trigger.waitFor({ state: 'visible' })
  await waitForNextAnimationFrames(page, 4)
  const lines = await stopLiveLog(page)
  assert.equal(
    lines.some((line) => line.includes('已选择文件夹')),
    false,
    `${label}: a refused scope must never be announced, even after unlock: ${JSON.stringify(lines)}`
  )
  await assertSelectedScopeId(page, trigger, dialog, keptId, label)
}

export async function runScopeModalKeyboardAndA11yScenario(page, consoleWarnings, { fixture }) {
  await page.locator('nav [href="#availability"]').first().click()
  const scopeTrigger = page.locator('[data-scope-picker-trigger="availability"]').first()
  await scopeTrigger.waitFor({ state: 'visible' })
  await scopeTrigger.evaluate((el) => {
    window.__t06ExactScopeTrigger = el
  })
  assert.equal(await scopeTrigger.getAttribute('aria-label'), '选择目标文件夹')

  await scopeTrigger.focus()
  await page.keyboard.press('Enter')

  const scopeDialog = page.locator(SCOPE_DIALOG_SELECTOR)
  await scopeDialog.waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.activeElement?.id === 'scope-search-input', null, { timeout: 4000 })

  assert.equal(
    await page.locator('#scope-folder-results [aria-live], #move-folder-results [aria-live]').count(),
    0,
    'FolderPickerResults inside OptionsModals must use the parent single live region'
  )
  assert.equal(await page.locator(MODAL_LIVE_SELECTOR).count(), 1, 'OptionsModals must own exactly one live region')
  assert.equal(await page.locator('#scope-search-input').getAttribute('aria-label'), '搜索文件夹名称或路径')
  assert.equal(
    await page.locator('#scope-folder-results').getAttribute('aria-label'),
    '文件夹列表，可用上下方向键切换，左右方向键展开或收起，按回车确认'
  )
  assert.equal(await scopeDialog.locator('button[aria-label="关闭文件夹选择器并返回原位置"]').count(), 1)

  await assertBidirectionalTabLoop(
    page,
    SCOPE_DIALOG_SELECTOR,
    'ScopeModal (empty query)',
    {
      expectedOrder: [
        'BUTTON:关闭文件夹选择器并返回原位置',
        'INPUT:scope-search-input',
        'BUTTON:treeitem'
      ],
      minDistinctControls: 3
    }
  )

  // Verify expand / collapse polite announcements via treeitem keyboard arrows.
  const barTreeItem = treeItem(scopeDialog, fixture.barFolderId)
  await barTreeItem.focus()
  const initiallyExpanded = (await barTreeItem.getAttribute('aria-expanded')) === 'true'
  if (initiallyExpanded) {
    await page.keyboard.press('ArrowLeft')
    await waitForLiveAnnouncement(page, MODAL_LIVE_SELECTOR, '已收起「Bar」', 'ScopeModal collapse Bar')
    await page.keyboard.press('ArrowRight')
    await waitForLiveAnnouncement(page, MODAL_LIVE_SELECTOR, '已展开「Bar」，包含 1 个子文件夹', 'ScopeModal expand Bar')
  } else {
    await page.keyboard.press('ArrowRight')
    await waitForLiveAnnouncement(page, MODAL_LIVE_SELECTOR, '已展开「Bar」，包含 1 个子文件夹', 'ScopeModal expand Bar')
    await page.keyboard.press('ArrowLeft')
    await waitForLiveAnnouncement(page, MODAL_LIVE_SELECTOR, '已收起「Bar」', 'ScopeModal collapse Bar')
    await page.keyboard.press('ArrowRight')
    await waitForLiveAnnouncement(page, MODAL_LIVE_SELECTOR, '已展开「Bar」，包含 1 个子文件夹', 'ScopeModal re-expand Bar')
  }

  // The toggle button announces the same copy as the keyboard arrows.
  await scopeDialog.locator('button[aria-label="收起文件夹「Bar」"]').click()
  await waitForLiveAnnouncement(page, MODAL_LIVE_SELECTOR, '已收起「Bar」', 'ScopeModal toggle button collapse')
  await scopeDialog.locator('button[aria-label="展开文件夹「Bar」"]').click()
  await waitForLiveAnnouncement(page, MODAL_LIVE_SELECTOR, '已展开「Bar」，包含 1 个子文件夹', 'ScopeModal toggle button expand')

  // Verify direct-match search count, 4-control non-empty-query Tab/Shift+Tab loop, and clear search behavior.
  const searchInput = page.locator('#scope-search-input')
  await searchInput.fill('Needle')
  await waitForLiveAnnouncement(page, MODAL_LIVE_SELECTOR, '找到 1 个匹配的文件夹', 'ScopeModal filter Needle')
  assert.deepEqual(
    await readLiveTexts(page, ANY_LIVE_SELECTOR),
    ['找到 1 个匹配的文件夹'],
    'filtering must announce only the match count, never an automatic expand'
  )
  await assertBidirectionalTabLoop(
    page,
    SCOPE_DIALOG_SELECTOR,
    'ScopeModal (with query)',
    {
      expectedOrder: [
        'BUTTON:关闭文件夹选择器并返回原位置',
        'INPUT:scope-search-input',
        'BUTTON:清空搜索词并返回输入框',
        'BUTTON:treeitem'
      ],
      minDistinctControls: 4
    }
  )

  await searchInput.fill('definitely-no-folder-match')
  await waitForLiveAnnouncement(page, MODAL_LIVE_SELECTOR, '没有匹配的文件夹，可修改关键词或清空筛选', 'ScopeModal zero matches')
  await scopeDialog.locator('label button[aria-label="清空搜索词并返回输入框"]').click()
  await page.waitForFunction(() => document.activeElement?.id === 'scope-search-input', null, { timeout: 4000 })
  assert.equal(await searchInput.inputValue(), '', 'Clearing ScopeModal search must empty input')
  await page.waitForFunction(
    (sel) => (document.querySelector(sel)?.textContent || '') === '' &&
      [...document.querySelectorAll('.sr-only[role="status"][aria-live="polite"]')]
        .every((node) => !/找到 \d+ 个匹配的文件夹|没有匹配的文件夹/.test(node.textContent || '')),
    MODAL_LIVE_SELECTOR,
    { timeout: 4000 }
  )

  // Focused-item-removed recovery while modal stays open.
  const ephemeralId = await page.evaluate(async (parentId) => {
    const created = await chrome.bookmarks.create({ parentId, title: 'EphemeralFocusTarget' })
    return created.id
  }, fixture.barFolderId)
  const ephemeralItem = scopeDialog.locator('[role="treeitem"]', { hasText: 'EphemeralFocusTarget' }).first()
  await ephemeralItem.waitFor({ state: 'visible', timeout: 6000 })
  await ephemeralItem.focus()
  await page.waitForFunction(
    () => (document.activeElement?.textContent || '').includes('EphemeralFocusTarget'),
    null,
    { timeout: 3000 }
  )
  await page.evaluate(async (id) => {
    await chrome.bookmarks.remove(id)
  }, ephemeralId)
  await ephemeralItem.waitFor({ state: 'detached', timeout: 6000 })
  await waitForNextAnimationFrames(page, 3)
  const recovered = await assertOperableFocus(page, 'ScopeModal focused-item-removed recovery')
  assert.equal(
    recovered.dialogRole,
    '选择筛选文件夹',
    `Focus after removing focused treeitem must recover inside ScopeModal, got ${JSON.stringify(recovered)}`
  )

  // Single Escape closes modal and returns focus strictly to original trigger.
  await page.keyboard.press('Escape')
  await scopeDialog.waitFor({ state: 'hidden' })
  await waitForLiveAnnouncement(
    page,
    MODAL_LIVE_SELECTOR,
    '已关闭弹窗，焦点返回「选择目标文件夹」',
    'ScopeModal single Escape close'
  )
  const exactTrigger = await page.evaluate(() => document.activeElement === window.__t06ExactScopeTrigger)
  assert.equal(exactTrigger, true, 'ScopeModal Escape must return focus strictly to availability scope trigger')
  await assertOperableFocus(page, 'after ScopeModal Escape')
  assertNoWarnings(consoleWarnings, 'ScopeModal keyboard and a11y scenario')
}

export async function runScopeModalAiRejectionScenario(
  page,
  consoleWarnings,
  { fixture, startAndHoldAvailabilityScan, releaseAvailabilityScan }
) {
  // AI ScopeModal selection rejected while availability scan is running -> NEVER announce "已选择文件夹".
  await startAndHoldAvailabilityScan()

  await page.locator('nav [href="#ai"]').first().click()
  const aiScopeTrigger = page.locator('button[aria-label="选择书签智能分析范围"]').first()
  await aiScopeTrigger.waitFor({ state: 'visible' })
  const beforeText = (await aiScopeTrigger.innerText()).trim()
  assert.match(beforeText, /全部书签/)

  await aiScopeTrigger.focus()
  await page.keyboard.press('Enter')
  const scopeDialog = page.locator(SCOPE_DIALOG_SELECTOR)
  await scopeDialog.waitFor({ state: 'visible' })

  await startLiveLog(page, MODAL_LIVE_SELECTOR)
  await treeItem(scopeDialog, fixture.barFolderId).click()
  await scopeDialog.waitFor({ state: 'hidden' })
  await waitForLiveAnnouncement(
    page,
    MODAL_LIVE_SELECTOR,
    '已关闭弹窗，焦点返回「选择书签智能分析范围」',
    'AI ScopeModal rejected during availability scan'
  )
  await waitForNextAnimationFrames(page, 4)

  const afterRejectedText = (await aiScopeTrigger.innerText()).trim()
  assert.match(afterRejectedText, /全部书签/, 'AI scope must remain unchanged when rejected during availability scan')
  const rejectedAnnouncements = await stopLiveLog(page)
  assert.equal(
    rejectedAnnouncements.some((line) => line.includes('已选择文件夹')),
    false,
    `Rejected AI ScopeModal must NEVER announce selection success, saw: ${JSON.stringify(rejectedAnnouncements)}`
  )
  await assertOperableFocus(page, 'after rejected AI ScopeModal close')

  // Re-selecting the current scope while locked is refused too, and must stay silent after the lock is released.
  await assertRefusedAiScopeStaysSilent(page, aiScopeTrigger, scopeDialog, {
    clickedId: '',
    keptId: '',
    releaseAvailabilityScan,
    label: 'locked re-selection of all bookmarks'
  })

  // Two folders share one path, so only the folder id tells an accepted choice from a refused one.
  await page.locator('nav [href="#ai"]').first().click()
  await aiScopeTrigger.waitFor({ state: 'visible' })
  await chooseScope(page, aiScopeTrigger, scopeDialog, fixture.twinFolderIds[0])
  await waitForLiveAnnouncement(page, MODAL_LIVE_SELECTOR, `已选择文件夹「${fixture.paths.twin}」`, 'AI ScopeModal select first twin')
  await startAndHoldAvailabilityScan()
  await page.locator('nav [href="#ai"]').first().click()
  await aiScopeTrigger.waitFor({ state: 'visible' })
  await assertRefusedAiScopeStaysSilent(page, aiScopeTrigger, scopeDialog, {
    clickedId: fixture.twinFolderIds[1],
    keptId: fixture.twinFolderIds[0],
    releaseAvailabilityScan,
    label: 'locked selection of a same-path folder'
  })
  await page.locator('nav [href="#ai"]').first().click()
  await aiScopeTrigger.waitFor({ state: 'visible' })
  await chooseScope(page, aiScopeTrigger, scopeDialog, fixture.twinFolderIds[1])
  await waitForLiveAnnouncement(page, MODAL_LIVE_SELECTOR, `已选择文件夹「${fixture.paths.twin}」`, 'unlocked same-path selection')
  await assertSelectedScopeId(page, aiScopeTrigger, scopeDialog, fixture.twinFolderIds[1], 'unlocked same-path selection')

  // Scope changes are accepted again, so a positive AI scope update announces success.

  await page.locator('nav [href="#ai"]').first().click()
  await aiScopeTrigger.waitFor({ state: 'visible' })
  await aiScopeTrigger.focus()
  await page.keyboard.press('Enter')
  await scopeDialog.waitFor({ state: 'visible' })
  await treeItem(scopeDialog, fixture.barFolderId).click()
  await scopeDialog.waitFor({ state: 'hidden' })
  await page.waitForFunction(
    (label) => (document.querySelector('button[aria-label="选择书签智能分析范围"]')?.textContent || '').includes(label),
    fixture.paths.bar,
    { timeout: 6000 }
  )
  await waitForLiveAnnouncement(
    page,
    MODAL_LIVE_SELECTOR,
    `已选择文件夹「${fixture.paths.bar}」`,
    'AI ScopeModal accepted selection after scan finishes'
  )

  // Reset AI scope back to 全部书签.
  await aiScopeTrigger.focus()
  await page.keyboard.press('Enter')
  await scopeDialog.waitFor({ state: 'visible' })
  await treeItem(scopeDialog, '').click()
  await scopeDialog.waitFor({ state: 'hidden' })
  await waitForLiveAnnouncement(
    page,
    MODAL_LIVE_SELECTOR,
    '已选择文件夹「全部书签」',
    'AI ScopeModal reset to all bookmarks'
  )

  // Also verify positive availability ScopeModal selection + reset via scope-picker-store snapshot confirmation.
  await page.locator('nav [href="#availability"]').first().click()
  const availScopeTrigger = page.locator('[data-scope-picker-trigger="availability"]').first()
  await availScopeTrigger.waitFor({ state: 'visible' })
  await availScopeTrigger.focus()
  await page.keyboard.press('Enter')
  await scopeDialog.waitFor({ state: 'visible' })
  await treeItem(scopeDialog, fixture.barFolderId).click()
  await scopeDialog.waitFor({ state: 'hidden' })
  await waitForLiveAnnouncement(
    page,
    MODAL_LIVE_SELECTOR,
    `已选择文件夹「${fixture.paths.bar}」`,
    'Availability ScopeModal select Bar'
  )
  assert.equal(await availScopeTrigger.getAttribute('aria-label'), `当前已选文件夹：${fixture.paths.bar}，点击更改`)

  await availScopeTrigger.focus()
  await page.keyboard.press('Enter')
  await scopeDialog.waitFor({ state: 'visible' })
  await treeItem(scopeDialog, '').click()
  await scopeDialog.waitFor({ state: 'hidden' })
  await waitForLiveAnnouncement(
    page,
    MODAL_LIVE_SELECTOR,
    '已选择文件夹「全部书签」',
    'Availability ScopeModal reset to all bookmarks'
  )
  assert.equal(await availScopeTrigger.getAttribute('aria-label'), '选择目标文件夹')
  assertNoWarnings(consoleWarnings, 'AI & Availability ScopeModal rejection and positive selection')
}

/** Arrow keys + Enter confirm a folder, announce it, and return focus to the same trigger. */
export async function runScopeKeyboardConfirmScenario(page, consoleWarnings, { fixture }) {
  await page.locator('nav [href="#availability"]').first().click()
  const scopeTrigger = page.locator('[data-scope-picker-trigger="availability"]').first()
  await scopeTrigger.waitFor({ state: 'visible' })
  await scopeTrigger.evaluate((el) => {
    window.__t06ExactScopeTrigger = el
  })
  await scopeTrigger.focus()
  const scopeDialog = page.locator(SCOPE_DIALOG_SELECTOR)
  await page.keyboard.press('Enter')
  await scopeDialog.waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.activeElement?.id === 'scope-search-input', null, { timeout: 4000 })
  await page.keyboard.press('ArrowDown')
  await page.waitForFunction(
    () => document.activeElement?.closest('[data-folder-picker-row-key]')?.getAttribute('data-folder-picker-row-key') === '__root__',
    null,
    { timeout: 4000 }
  )
  await page.keyboard.press('ArrowDown')
  await page.waitForFunction(
    (id) => document.activeElement?.closest('[data-folder-picker-row-key]')?.getAttribute('data-folder-picker-row-key') === id,
    fixture.rootFolderId,
    { timeout: 4000 }
  )
  await page.keyboard.press('Enter')
  await scopeDialog.waitFor({ state: 'hidden' })
  await waitForLiveAnnouncement(page, MODAL_LIVE_SELECTOR, `已选择文件夹「${fixture.paths.root}」`, 'ScopeModal keyboard confirm')
  await page.waitForFunction(() => document.activeElement === window.__t06ExactScopeTrigger, null, { timeout: 4000 })
  assert.equal(await scopeTrigger.getAttribute('aria-label'), `当前已选文件夹：${fixture.paths.root}，点击更改`)
  await chooseScope(page, scopeTrigger, scopeDialog, '')
  await waitForLiveAnnouncement(page, MODAL_LIVE_SELECTOR, '已选择文件夹「全部书签」', 'ScopeModal reset after keyboard confirm')
  assertNoWarnings(consoleWarnings, 'ScopeModal keyboard confirm')
}

/** Moves the active row away from the selected row and compares both rows in every theme. */
export async function runActiveVersusSelectedRowRingScenario(page, consoleWarnings) {
  await page.locator('nav [href="#availability"]').first().click()
  await page.locator('[data-scope-picker-trigger="availability"]').first().focus()
  await page.keyboard.press('Enter')
  const scopeDialog = page.locator(SCOPE_DIALOG_SELECTOR)
  await scopeDialog.waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.activeElement?.id === 'scope-search-input', null, { timeout: 4000 })
  await page.keyboard.press('Tab')
  await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'treeitem', null, { timeout: 4000 })
  await page.keyboard.press('ArrowDown')
  await page.waitForFunction(() => {
    const active = document.activeElement
    return active?.getAttribute('role') === 'treeitem' && active.getAttribute('aria-selected') === 'false'
  }, null, { timeout: 4000 })
  for (const theme of FOCUS_RING_THEMES) {
    await applyTheme(page, theme)
    assertDistinctActiveFocusRing(await readActiveVsSelectedRowVisual(page, '#scope-folder-results'), theme.name)
  }
  await applyTheme(page, FOCUS_RING_THEMES[0])
  await page.keyboard.press('Escape')
  await scopeDialog.waitFor({ state: 'hidden' })
  assertNoWarnings(consoleWarnings, 'active versus selected row rings')
}

async function assertActiveRowInsideTree(page, label) {
  const geometry = await page.evaluate(() => {
    const row = document.activeElement
    const tree = row?.closest('[role="tree"]')
    if (!tree || row.getAttribute('role') !== 'treeitem') return null
    const box = tree.getBoundingClientRect()
    const top = box.top + tree.clientTop
    const rect = row.getBoundingClientRect()
    return { viewport: [top, top + tree.clientHeight], row: [rect.top, rect.bottom] }
  })
  assert.ok(geometry, `${label}: focus must land on a treeitem`)
  assert.ok(
    geometry.row[0] >= geometry.viewport[0] - 0.5 && geometry.row[1] <= geometry.viewport[1] + 0.5,
    `${label}: the active row must be visible inside the tree: ${JSON.stringify(geometry)}`
  )
}

/** Tab and Shift+Tab into a long, scrolled-away tree must reveal the active row inside the tree only. */
export async function runLongTreeTabRevealScenario(page, consoleWarnings, { fixture }) {
  const createdIds = await page.evaluate(async (parentId) => {
    const ids = []
    for (let index = 1; index <= 30; index += 1) {
      ids.push((await chrome.bookmarks.create({ parentId, title: `Long ${String(index).padStart(2, '0')}` })).id)
    }
    return ids
  }, fixture.rootFolderId)
  await page.locator('nav [href="#availability"]').first().click()
  const scopeTrigger = page.locator('[data-scope-picker-trigger="availability"]').first()
  await scopeTrigger.focus()
  await page.keyboard.press('Enter')
  const scopeDialog = page.locator(SCOPE_DIALOG_SELECTOR)
  await scopeDialog.waitFor({ state: 'visible' })
  await treeItem(scopeDialog, createdIds[createdIds.length - 1]).waitFor({ state: 'attached', timeout: 6000 })
  const scrollTreeToBottom = () => page.evaluate(() => {
    const tree = document.getElementById('scope-folder-results')
    tree.scrollTop = tree.scrollHeight
    return { scrollTop: tree.scrollTop, pageY: window.scrollY }
  })

  for (const { from, key } of [
    { from: '#scope-search-input', key: 'Tab' },
    { from: 'button[aria-label="关闭文件夹选择器并返回原位置"]', key: 'Shift+Tab' }
  ]) {
    await scopeDialog.locator(from).focus()
    const before = await scrollTreeToBottom()
    assert.ok(before.scrollTop > 400, `${key}: the long tree must scroll far enough to hide the active row`)
    await page.keyboard.press(key)
    await assertActiveRowInsideTree(page, `long tree ${key}`)
    assert.equal(await page.evaluate(() => window.scrollY), before.pageY, `${key}: revealing the row must not scroll the page`)
  }

  await page.keyboard.press('Escape')
  await scopeDialog.waitFor({ state: 'hidden' })
  await page.evaluate(async (ids) => {
    for (const id of ids) await chrome.bookmarks.remove(id)
  }, createdIds)
  assertNoWarnings(consoleWarnings, 'long tree Tab reveal')
}
