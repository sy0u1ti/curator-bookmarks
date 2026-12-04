import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'

const extensionPath = path.resolve('dist')
const profilePath = await mkdtemp(path.join(tmpdir(), 'curator-inbox-triage-'))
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
    const inboxFolder = await chrome.bookmarks.create({ parentId: '1', title: '待整理' })
    const frontendFolder = await chrome.bookmarks.create({ parentId: '1', title: '前端开发' })
    const toolsFolder = await chrome.bookmarks.create({ parentId: '1', title: '效率工具' })

    const b1 = await chrome.bookmarks.create({
      parentId: inboxFolder.id,
      title: 'React 19 Compiler Guide',
      url: 'https://react.example.test/compiler'
    })
    const b2 = await chrome.bookmarks.create({
      parentId: inboxFolder.id,
      title: 'Linear Triage Workflow Notes',
      url: 'https://linear.example.test/triage'
    })
    const b3 = await chrome.bookmarks.create({
      parentId: inboxFolder.id,
      title: 'CSS Container Queries Deep Dive',
      url: 'https://css.example.test/container-queries'
    })
    const now = Date.now()
    await chrome.storage.local.set({
      curatorBookmarkInboxState: {
        version: 1,
        folderId: inboxFolder.id,
        items: [
          {
            captureId: 'cap-1',
            bookmarkId: b1.id,
            url: b1.url,
            title: b1.title,
            inboxFolderId: inboxFolder.id,
            originalParentId: inboxFolder.id,
            recommendedFolderId: frontendFolder.id,
            recommendedFolderPath: '书签栏 / 前端开发',
            status: 'needs-review',
            createdAt: now - 3000,
            updatedAt: now - 1000
          },
          {
            captureId: 'cap-2',
            bookmarkId: b2.id,
            url: b2.url,
            title: b2.title,
            inboxFolderId: inboxFolder.id,
            originalParentId: inboxFolder.id,
            status: 'captured',
            createdAt: now - 2000,
            updatedAt: now - 2000
          },
          {
            captureId: 'cap-3',
            bookmarkId: b3.id,
            url: b3.url,
            title: b3.title,
            inboxFolderId: inboxFolder.id,
            originalParentId: inboxFolder.id,
            status: 'failed',
            lastError: '网络超时',
            createdAt: now - 1000,
            updatedAt: now - 3000
          },
          {
            captureId: 'cap-orphan',
            bookmarkId: '999999',
            url: 'https://deleted.example.test/orphan',
            title: 'Orphan Deleted Bookmark',
            inboxFolderId: inboxFolder.id,
            originalParentId: inboxFolder.id,
            status: 'needs-review',
            createdAt: now - 500,
            updatedAt: now - 500
          }
        ]
      },
      curatorBookmarkNewTabModuleSettings: {
        version: 2,
        clock: false,
        digest: true,
        placement: { digest: 'below' },
        size: { digest: 'md' }
      }
    })
    return {
      inboxFolderId: inboxFolder.id,
      frontendFolderId: frontendFolder.id,
      toolsFolderId: toolsFolder.id,
      b1Id: b1.id,
      b2Id: b2.id,
      b3Id: b3.id
    }
  })

  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !/Failed to load resource: net::ERR_/.test(msg.text())) {
      errors.push(`console: ${msg.text()}`)
    }
  })

  // 1. Popup 800px: pill visible, open triage with zero layout shift, keyboard A accept + Undo in PopupActivityHost + Move picker + Keep
  await page.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, { waitUntil: 'domcontentloaded' })
  const pill = page.locator('#popup-inbox-toggle')
  await pill.waitFor({ state: 'visible', timeout: 6_000 })
  const pillText = await pill.innerText()
  assert.ok(pillText.includes('3'), `Inbox pill must show 3 pending: ${pillText}`)

  const shellHeightBefore = await page.locator('#popup-app-shell').evaluate((el) => Math.round(el.getBoundingClientRect().height))
  await pill.click()
  const triage = page.locator('#popup-inbox-triage')
  await triage.waitFor({ state: 'visible', timeout: 5_000 })
  const shellHeightAfter = await page.locator('#popup-app-shell').evaluate((el) => Math.round(el.getBoundingClientRect().height))
  assert.equal(shellHeightAfter, shellHeightBefore, 'Opening popup inbox triage must not jump shell height')

  // Opening triage must auto-focus row 1; test ArrowDown/ArrowUp then 'a' without manual row1.focus()
  const row1 = page.locator(`[data-popup-inbox-row="${seeded.b1Id}"]`)
  await row1.waitFor({ state: 'visible', timeout: 5_000 })
  await page.waitForFunction((id) => document.activeElement?.getAttribute('data-popup-inbox-row') === id, seeded.b1Id, { timeout: 5_000 })
  await page.keyboard.press('ArrowDown')
  await page.waitForFunction((id) => document.activeElement?.getAttribute('data-popup-inbox-row') === id, seeded.b2Id, { timeout: 5_000 })
  await page.keyboard.press('ArrowUp')
  await page.waitForFunction((id) => document.activeElement?.getAttribute('data-popup-inbox-row') === id, seeded.b1Id, { timeout: 5_000 })
  await page.keyboard.press('a')
  await page.waitForFunction(() => (document.getElementById('popup-inbox-toggle')?.innerText || '').includes('2'), { timeout: 5_000 })

  const b1ParentAfterAccept = await worker.evaluate(async (id) => (await chrome.bookmarks.get(id))[0]?.parentId, seeded.b1Id)
  assert.equal(b1ParentAfterAccept, seeded.frontendFolderId, 'Accept shortcut must move bookmark to recommended folder')

  // Click Undo in PopupActivityHost
  const undoBtn = page.getByRole('button', { name: '撤销', exact: true }).first()
  await undoBtn.waitFor({ state: 'visible', timeout: 5_000 })
  await undoBtn.click()
  await page.waitForFunction(() => (document.getElementById('popup-inbox-toggle')?.innerText || '').includes('3'), { timeout: 5_000 })
  const b1ParentAfterUndo = await worker.evaluate(async (id) => (await chrome.bookmarks.get(id))[0]?.parentId, seeded.b1Id)
  assert.equal(b1ParentAfterUndo, seeded.inboxFolderId, 'Undo button must move bookmark back to Inbox folder')

  // Use FolderOpen picker on row 2 to move to 效率工具
  const row2MoveBtn = page.locator(`[data-popup-inbox-row="${seeded.b2Id}"] [data-popup-inbox-action="move"]`)
  await row2MoveBtn.click()
  const folderSearch = page.getByPlaceholder('搜索目标目录…')
  await folderSearch.waitFor({ state: 'visible', timeout: 5_000 })
  await folderSearch.fill('效率工具')
  await page.locator(`[data-select-folder="${seeded.toolsFolderId}"]`).first().click()
  await page.waitForFunction(() => (document.getElementById('popup-inbox-toggle')?.innerText || '').includes('2'), { timeout: 5_000 })
  const b2Parent = await worker.evaluate(async (id) => (await chrome.bookmarks.get(id))[0]?.parentId, seeded.b2Id)
  assert.equal(b2Parent, seeded.toolsFolderId, 'Folder picker must move bookmark to selected folder')

  // Escape closes triage panel cleanly
  await page.keyboard.press('Escape')
  await triage.waitFor({ state: 'hidden', timeout: 5_000 })

  // Reopen triage and verify top-bar search button closes triage so results are never covered
  await pill.click()
  await triage.waitFor({ state: 'visible', timeout: 5_000 })
  await page.locator('#natural-search-toggle').click()
  await triage.waitFor({ state: 'hidden', timeout: 5_000 })

  // 2. Sidepanel 390px narrow layout: buttons stay single-line without wrapping or overflowing
  await page.setViewportSize({ width: 390, height: 640 })
  await page.goto(`chrome-extension://${extensionId}/src/sidepanel/sidepanel.html`, { waitUntil: 'domcontentloaded' })
  await pill.waitFor({ state: 'visible', timeout: 6_000 })
  await pill.click()
  await triage.waitFor({ state: 'visible', timeout: 5_000 })
  const narrowMetrics = await page.evaluate((b1Id) => {
    const panel = document.getElementById('popup-inbox-triage')
    const row = document.querySelector(`[data-popup-inbox-row="${b1Id}"]`)
    if (!panel || !row) return null
    const actions = Array.from(row.querySelectorAll('[data-popup-inbox-action]')).map((el) => el.getBoundingClientRect())
    const titleEl = row.querySelector('button span span')
    const titleRect = titleEl ? titleEl.getBoundingClientRect() : null
    return {
      overflowX: panel.scrollWidth > panel.clientWidth + 1,
      actionCount: actions.length,
      sameLine: actions.length === 3 && Math.abs(actions[0].top - actions[2].top) <= 1,
      titleWidth: titleRect ? Math.round(titleRect.width) : 0
    }
  }, seeded.b1Id)
  console.log('SIDEPANEL 390px INBOX TRIAGE:', JSON.stringify(narrowMetrics))
  assert.ok(narrowMetrics && !narrowMetrics.overflowX && narrowMetrics.sameLine && narrowMetrics.titleWidth >= 70, `Narrow sidepanel triage layout failed: ${JSON.stringify(narrowMetrics)}`)

  // 3. New Tab 1440px Bookmark Inbox Popover: accept + undo overlay with zero height jump
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await page.locator('#newtab-inbox-trigger').waitFor({ state: 'visible', timeout: 10_000 })
  await page.locator('#newtab-inbox-trigger').click()
  const inboxPopover = page.locator('#newtab-inbox-popover')
  await inboxPopover.waitFor({ state: 'visible', timeout: 10_000 })
  await page.locator('#newtab-inbox-tab-inbox').click()
  const ntRow1 = page.locator(`[data-digest-inbox-row="${seeded.b1Id}"]`)
  await ntRow1.waitFor({ state: 'visible', timeout: 6_000 })

  const ntRowCount = await inboxPopover.locator('[data-digest-inbox-row]').count()
  assert.equal(ntRowCount, 2, 'NewTab Bookmark Inbox must exclude deleted orphan bookmark and show only 2 live items')
  const cardHeightBefore = await inboxPopover.evaluate((el) => Math.round(el.getBoundingClientRect().height))
  await ntRow1.locator('[data-digest-inbox-action="accept"]').click()
  const ntUndoBtn = inboxPopover.getByRole('button', { name: '撤销', exact: true })
  await ntUndoBtn.waitFor({ state: 'visible', timeout: 5_000 })
  const cardHeightDuringToast = await inboxPopover.evaluate((el) => Math.round(el.getBoundingClientRect().height))
  assert.ok(Math.abs(cardHeightDuringToast - cardHeightBefore) <= 1, `NewTab toast must not change popover height: ${cardHeightBefore} -> ${cardHeightDuringToast}`)

  await ntUndoBtn.click()
  await ntRow1.waitFor({ state: 'visible', timeout: 5_000 })
  console.log('NEWTAB BOOKMARK INBOX TRIAGE + UNDO PASSED:', JSON.stringify({ cardHeightBefore, cardHeightDuringToast }))

  assert.deepEqual(errors, [], `Unexpected runtime errors: ${errors.join('; ')}`)
  console.log('INBOX TRIAGE CROSS-SURFACE BROWSER TEST PASSED.')
} finally {
  await context?.close()
  await rm(profilePath, { recursive: true, force: true })
}
