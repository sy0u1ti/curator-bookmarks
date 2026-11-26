import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'

const extensionPath = path.resolve('dist')
const profilePath = await mkdtemp(path.join(tmpdir(), 'curator-move-rec-'))
const shotDir = process.env.CURATOR_MOVE_REC_SHOT_DIR ? path.resolve(process.env.CURATOR_MOVE_REC_SHOT_DIR) : ''
let context

try {
  context = await chromium.launchPersistentContext(profilePath, {
    channel: 'chromium',
    headless: process.env.CURATOR_HEADLESS === '1',
    viewport: { width: 800, height: 640 },
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`
    ]
  })

  const worker = context.serviceWorkers()[0]
    ?? await context.waitForEvent('serviceworker', { timeout: 6_000 })
  const extensionId = new URL(worker.url()).host

  const seeded = await worker.evaluate(async () => {
    const inbox = await chrome.bookmarks.create({ parentId: '1', title: '待分拣区' })
    const ruleFolder = await chrome.bookmarks.create({ parentId: '1', title: '技术文档与研发架构长期归档资料夹' })
    const domainFolder = await chrome.bookmarks.create({ parentId: '1', title: 'GitHub 收藏' })
    const recentFolder = await chrome.bookmarks.create({ parentId: '1', title: '最近常用设计夹' })
    const deletedLaterFolder = await chrome.bookmarks.create({ parentId: '1', title: '稍后外部删除夹' })

    // 2 existing github.com bookmarks in domainFolder (100% share)
    await chrome.bookmarks.create({ parentId: domainFolder.id, title: 'GitHub Repo A', url: 'https://github.com/org/repo-a' })
    await chrome.bookmarks.create({ parentId: domainFolder.id, title: 'GitHub Repo B', url: 'https://github.com/org/repo-b' })

    const plainBm = await chrome.bookmarks.create({
      parentId: inbox.id,
      title: 'Unique Plain Bookmark',
      url: 'https://unique-unmatched.example/article'
    })
    const ghBm1 = await chrome.bookmarks.create({
      parentId: inbox.id,
      title: 'Curator Repo One',
      url: 'https://github.com/makecindy/cindy'
    })
    const ghBm2 = await chrome.bookmarks.create({
      parentId: inbox.id,
      title: 'Curator Repo Two',
      url: 'https://github.com/makecindy/curator'
    })
    const newtabBm = await chrome.bookmarks.create({
      parentId: inbox.id,
      title: 'NewTab Move Subject',
      url: 'https://github.com/makecindy/newtab-target'
    })

    await chrome.storage.local.set({
      curatorBookmarkAiNamingSettings: { autoAnalyzeBookmarks: false },
      curatorBookmarkContentSnapshotSettings: { enabled: false },
      curatorBookmarkNewTabFolderSettings: { selectedFolderIds: [inbox.id], browseMode: 'expanded' },
      curatorBookmarkNewTabBackgroundSettings: { type: 'color', color: '#101013' }
    })

    return {
      inboxId: inbox.id,
      ruleFolderId: ruleFolder.id,
      ruleFolderTitle: ruleFolder.title,
      domainFolderId: domainFolder.id,
      recentFolderId: recentFolder.id,
      deletedLaterFolderId: deletedLaterFolder.id,
      plainId: plainBm.id,
      ghId1: ghBm1.id,
      ghId2: ghBm2.id,
      newtabId: newtabBm.id
    }
  })

  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (err) => errors.push('pageerror: ' + err.message))

  async function openMoveModalFor(bookmarkTitle, bookmarkId) {
    await page.locator('#search-input').fill(bookmarkTitle)
    const row = page.locator(`[data-bookmark-id="${bookmarkId}"]`).first()
    await row.waitFor({ state: 'visible', timeout: 5_000 })
    await row.scrollIntoViewIfNeeded()
    await page.waitForTimeout(120)
    await row.click({ button: 'right', position: { x: 48, y: 20 } })
    const moveBtn = page.locator('[data-bookmark-context-action="move"]')
    await moveBtn.waitFor({ state: 'visible', timeout: 4_000 })
    await moveBtn.click()
    await page.locator('#move-search-input').waitFor({ state: 'visible', timeout: 5_000 })
  }

  // 1. Popup 800px: Zero-recommendation case must NOT mount recommendation bar
  await page.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, { waitUntil: 'domcontentloaded' })
  await page.locator('#search-input').waitFor({ state: 'visible', timeout: 6_000 })
  await page.waitForTimeout(250)
  await openMoveModalFor('Unique Plain Bookmark', seeded.plainId)
  await page.waitForTimeout(200)
  assert.equal(await page.locator('#move-recommended-folders').count(), 0, 'Zero recommendations must not mount container')
  await page.keyboard.press('Escape')
  await page.locator('#move-search-input').waitFor({ state: 'hidden', timeout: 4_000 })

  // Seed routing rule + recent target folder
  await worker.evaluate(async ({ ruleFolderTitle, recentFolderId }) => {
    await chrome.storage.local.set({
      curatorBookmarkRoutingRules: [{
        id: 'r-gh',
        enabled: true,
        name: 'GitHub 规则',
        field: 'domain',
        operator: 'equals',
        pattern: 'github.com',
        targetFolderPath: ruleFolderTitle,
        addTags: [],
        createdAt: Date.now()
      }],
      curatorBookmarkRecentTargetFolderIds: [recentFolderId, 'stale-deleted-id']
    })
  }, { ruleFolderTitle: seeded.ruleFolderTitle, recentFolderId: seeded.recentFolderId })

  // 2. Popup 800px: Rule + Same-Domain + Recent order, query hides bar, Alt+1 moves immediately
  await openMoveModalFor('Curator Repo One', seeded.ghId1)
  await page.locator('#move-recommended-folders').waitFor({ state: 'visible', timeout: 5_000 })
  const popupRecs = await page.evaluate(() => {
    const dialog = document.querySelector('#move-search-input')?.closest('[role="dialog"]')
    const pills = [...document.querySelectorAll('#move-recommended-folders [data-move-recommendation-folder-id]')]
    return {
      items: pills.map((p) => ({
        id: p.getAttribute('data-move-recommendation-folder-id'),
        reason: p.getAttribute('data-move-recommendation-reason'),
        width: Math.round(p.getBoundingClientRect().width),
        height: Math.round(p.getBoundingClientRect().height)
      })),
      overflowX: dialog ? dialog.scrollWidth > dialog.clientWidth + 1 : true
    }
  })
  console.log('POPUP 800px MOVE RECS:', JSON.stringify(popupRecs))
  assert.deepEqual(
    popupRecs.items.map((x) => ({ id: x.id, reason: x.reason })),
    [
      { id: seeded.ruleFolderId, reason: 'rule' },
      { id: seeded.domainFolderId, reason: 'domain' },
      { id: seeded.recentFolderId, reason: 'recent' }
    ]
  )
  assert.equal(popupRecs.overflowX, false, 'Popup 800px move modal must not overflow horizontally')
  if (shotDir) await page.screenshot({ path: path.join(shotDir, 'move-rec-popup-800.png') })

  // Typing search query hides recommendation bar; clearing restores it
  await page.locator('#move-search-input').fill('GitHub')
  await page.locator('#move-recommended-folders').waitFor({ state: 'hidden', timeout: 3_000 })
  await page.locator('#move-search-input').fill('')
  await page.locator('#move-recommended-folders').waitFor({ state: 'visible', timeout: 3_000 })

  // Alt+1 moves directly to top recommendation (ruleFolderId) and records recentTargetFolderIds
  await page.keyboard.press('Alt+1')
  await page.locator('#move-search-input').waitFor({ state: 'hidden', timeout: 5_000 })
  const movedCheck = await worker.evaluate(async (id) => {
    const [node] = await chrome.bookmarks.get(id)
    const stored = await chrome.storage.local.get('curatorBookmarkRecentTargetFolderIds')
    return { parentId: node?.parentId, recent: stored.curatorBookmarkRecentTargetFolderIds }
  }, seeded.ghId1)
  assert.equal(movedCheck.parentId, seeded.ruleFolderId, 'Alt+1 must move bookmark to first recommended folder')
  assert.equal(movedCheck.recent[0], seeded.ruleFolderId, 'Moved target folder must be recorded at head of recentTargetFolderIds')

  // 3a. External folder deletion automatically removes stale recommendation pill from MoveModal
  await worker.evaluate(async ({ deletedId, recentId }) => {
    await chrome.storage.local.set({ curatorBookmarkRecentTargetFolderIds: [deletedId, recentId] })
  }, { deletedId: seeded.deletedLaterFolderId, recentId: seeded.recentFolderId })
  await openMoveModalFor('Unique Plain Bookmark', seeded.plainId)
  const staleRecBtn = page.locator(`#move-recommended-folders [data-move-recommendation-folder-id="${seeded.deletedLaterFolderId}"]`)
  await staleRecBtn.waitFor({ state: 'visible', timeout: 5_000 })
  await worker.evaluate(async (deletedId) => {
    await chrome.bookmarks.removeTree(deletedId)
  }, seeded.deletedLaterFolderId)
  await staleRecBtn.waitFor({ state: 'hidden', timeout: 5_000 })

  // 3b. Move API error surfaces explicitly in modal feedback without swallowing error
  await page.evaluate(() => {
    const origMove = chrome.bookmarks.move.bind(chrome.bookmarks)
    window.__restoreMoveApi = () => { chrome.bookmarks.move = origMove }
    chrome.bookmarks.move = () => { throw new Error('Simulated move API failure') }
  })
  await page.locator(`#move-recommended-folders [data-move-recommendation-folder-id="${seeded.recentFolderId}"]`).click()
  await page.waitForFunction(() => {
    const dlg = document.querySelector('#move-search-input')?.closest('[role="dialog"]')
    return Boolean(dlg && /Simulated move API failure/.test(dlg.textContent || ''))
  }, { timeout: 5_000 })
  await page.evaluate(() => { window.__restoreMoveApi?.() })
  await page.keyboard.press('Escape')
  await page.locator('#move-search-input').waitFor({ state: 'hidden', timeout: 4_000 })

  // Restore recent folder for responsive checks
  await worker.evaluate(async (recentId) => {
    await chrome.storage.local.set({ curatorBookmarkRecentTargetFolderIds: [recentId] })
  }, seeded.recentFolderId)

  // 4. Sidepanel 390px and ultra-narrow 320px: zero horizontal overflow + truncated long folder names
  for (const vp of [
    { label: 'SIDEPANEL 390px', width: 390, height: 660, shot: 'move-rec-sidepanel-390.png' },
    { label: 'SIDEPANEL 320px', width: 320, height: 600, shot: 'move-rec-sidepanel-320.png' }
  ]) {
    await page.setViewportSize({ width: vp.width, height: vp.height })
    await page.goto(`chrome-extension://${extensionId}/src/sidepanel/sidepanel.html`, { waitUntil: 'domcontentloaded' })
    await page.locator('#search-input').waitFor({ state: 'visible', timeout: 6_000 })
    await page.waitForTimeout(250)
    await openMoveModalFor('Curator Repo Two', seeded.ghId2)
    await page.locator('#move-recommended-folders').waitFor({ state: 'visible', timeout: 5_000 })
    const metrics = await page.evaluate(() => {
      const dialog = document.querySelector('#move-search-input')?.closest('[role="dialog"]')
      const bar = document.getElementById('move-recommended-folders')
      return {
        count: bar?.querySelectorAll('[data-move-recommendation-folder-id]').length || 0,
        dialogOverflowX: dialog ? dialog.scrollWidth > dialog.clientWidth + 1 : true,
        barOverflowX: bar ? bar.scrollWidth > bar.clientWidth + 1 : true,
        pageOverflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
      }
    })
    console.log(vp.label + ' MOVE RECS:', JSON.stringify(metrics))
    assert.equal(metrics.count, 3)
    assert.equal(metrics.dialogOverflowX, false, vp.label + ' dialog overflow')
    assert.equal(metrics.barOverflowX, false, vp.label + ' bar overflow')
    assert.equal(metrics.pageOverflowX, false, vp.label + ' page overflow')
    if (shotDir) await page.screenshot({ path: path.join(shotDir, vp.shot) })
    await page.keyboard.press('Escape')
    await page.locator('#move-search-input').waitFor({ state: 'hidden', timeout: 4_000 })
  }

  // 5. Options #bookmarks at 1440px and 768px
  for (const width of [1440, 768]) {
    await page.setViewportSize({ width, height: 820 })
    await page.goto(`chrome-extension://${extensionId}/src/options/options.html?vp=${width}#bookmarks`, { waitUntil: 'domcontentloaded' })
    await page.locator('#search-input').waitFor({ state: 'visible', timeout: 8_000 })
    await page.waitForTimeout(350)
    await openMoveModalFor('Curator Repo Two', seeded.ghId2)
    await page.locator('#move-recommended-folders').waitFor({ state: 'visible', timeout: 5_000 })
    console.log('OPTIONS ' + width + 'px MOVE MODAL OPENED')
    const optOverflow = await page.evaluate(() => {
      const dialog = document.querySelector('#move-search-input')?.closest('[role="dialog"]')
      return dialog ? dialog.scrollWidth > dialog.clientWidth + 1 : true
    })
    assert.equal(optOverflow, false, `Options ${width}px move modal must not overflow`)
    await page.keyboard.press('Escape')
    await page.locator('#move-search-input').waitFor({ state: 'hidden', timeout: 4_000 })
  }

  // 6. New Tab 1440px right-click "移动到" submenu shows recommendations + divider & moves on click
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`chrome-extension://${extensionId}/src/newtab/newtab.html`, { waitUntil: 'domcontentloaded' })
  const tile = page.locator(`.bookmark-tile[data-bookmark-id="${seeded.newtabId}"]`).first()
  await tile.waitFor({ state: 'visible', timeout: 8_000 })
  await tile.click({ button: 'right' })
  const moveItem = page.getByRole('menuitem', { name: '移动书签：NewTab Move Subject', exact: true })
  await moveItem.waitFor({ state: 'visible', timeout: 5_000 })
  await page.waitForTimeout(250)
  await moveItem.hover()
  const recRuleMenuItem = page.getByRole('menuitem', {
    name: `推荐移动到：${seeded.ruleFolderTitle}（规则）`,
    exact: true
  })
  await recRuleMenuItem.waitFor({ state: 'visible', timeout: 5_000 })
  const recDomainMenuItem = page.getByRole('menuitem', {
    name: '推荐移动到：GitHub 收藏（同域）',
    exact: true
  })
  await recDomainMenuItem.waitFor({ state: 'visible', timeout: 5_000 })
  const submenuMetrics = await page.evaluate(() => {
    const popup = document.querySelector('[role="menu"][aria-label*="移动书签"]')
    if (!popup) return null
    const items = [...popup.querySelectorAll('[role="menuitem"]')]
    const seps = popup.querySelectorAll('[role="separator"]')
    return {
      firstThreeLabels: items.slice(0, 3).map((el) => el.getAttribute('aria-label')),
      separatorCount: seps.length,
      overflowX: popup.scrollWidth > popup.clientWidth + 1
    }
  })
  console.log('NEWTAB 1440px MOVE SUBMENU:', JSON.stringify(submenuMetrics))
  assert.ok(submenuMetrics && submenuMetrics.separatorCount >= 1, 'New Tab move submenu must separate recommendations with a divider')
  assert.equal(submenuMetrics.overflowX, false, 'New Tab move submenu must not overflow horizontally')
  if (shotDir) await page.screenshot({ path: path.join(shotDir, 'move-rec-newtab-1440.png') })

  await recDomainMenuItem.click()
  await page.waitForFunction(async (id) => true, seeded.newtabId)
  await page.waitForTimeout(350)
  const newtabMoved = await worker.evaluate(async (id) => {
    const [node] = await chrome.bookmarks.get(id)
    const stored = await chrome.storage.local.get('curatorBookmarkRecentTargetFolderIds')
    return { parentId: node?.parentId, recent: stored.curatorBookmarkRecentTargetFolderIds }
  }, seeded.newtabId)
  assert.equal(newtabMoved.parentId, seeded.domainFolderId, 'Clicking New Tab recommended submenu item must move bookmark')
  assert.equal(newtabMoved.recent[0], seeded.domainFolderId, 'New Tab move must update recentTargetFolderIds')

  assert.deepEqual(errors, [], 'Unexpected runtime errors: ' + errors.join('; '))
  console.log('POPUP & NEWTAB MOVE RECOMMENDATIONS BROWSER TEST PASSED.')
} finally {
  await context?.close()
  await rm(profilePath, { recursive: true, force: true })
}
