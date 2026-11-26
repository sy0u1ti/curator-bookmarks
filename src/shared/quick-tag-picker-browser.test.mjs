import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'

const extensionPath = path.resolve('dist')
const tmpRoot = path.resolve('.tmp-test')
await mkdir(tmpRoot, { recursive: true })
const profilePath = await mkdtemp(path.join(tmpRoot, 'quick-tag-picker-'))
let context

try {
  context = await chromium.launchPersistentContext(profilePath, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1280, height: 860 },
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
  })
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'))
  const extensionId = new URL(worker.url()).host

  const seeded = await worker.evaluate(async () => {
    const tree = await chrome.bookmarks.getTree()
    const bar = tree[0]?.children?.[0]
    const b1 = await chrome.bookmarks.create({
      parentId: bar.id,
      title: 'React 架构演进指南',
      url: 'https://react-arch.example.test/guide'
    })
    const b2 = await chrome.bookmarks.create({
      parentId: bar.id,
      title: '浏览器渲染管线笔记',
      url: 'https://browser-render.example.test/pipeline'
    })
    const subFolder = await chrome.bookmarks.create({
      parentId: bar.id,
      title: '右键互斥目录'
    })
    const now = Date.now()
    await chrome.storage.local.set({
      curatorBookmarkOnboardingState: { completed: true },
      curatorBookmarkNewTabBackgroundSettings: { type: 'color', color: '#101013', maskEnabled: false },
      'curatorBookmarkTagIndex': {
        version: 1,
        updatedAt: now,
        records: {
          [b1.id]: {
            schemaVersion: 1,
            bookmarkId: b1.id,
            url: b1.url,
            normalizedUrl: b1.url,
            duplicateKey: 'react-arch.example.test/guide',
            title: b1.title,
            path: bar.title || '书签栏',
            summary: '',
            contentType: '',
            topics: [],
            tags: [],
            manualTags: ['前端', '架构', '性能'],
            manualUpdatedAt: now,
            aliases: [],
            confidence: 1,
            source: 'manual',
            model: '',
            extraction: { status: 'ok', source: 'manual', warnings: [] },
            generatedAt: now,
            updatedAt: now
          }
        }
      }
    })
    return { b1Id: b1.id, b2Id: b2.id, folderId: subFolder.id }
  })

  const errors = []
  const attachListeners = (p, label) => {
    p.on('console', (msg) => {
      if (msg.type() === 'error' && !/Failed to load resource: net::ERR_/.test(msg.text())) {
        errors.push(`${label} console: ${msg.text()}`)
      }
    })
    p.on('pageerror', (err) => errors.push(`${label} pageerror: ${err.message}`))
  }

  // 1. Popup (800px): inline #tag micro-badges, click-to-filter, T shortcut, create/toggle/Escape
  const popup = await context.newPage()
  attachListeners(popup, 'popup')
  await popup.setViewportSize({ width: 800, height: 640 })
  await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, { waitUntil: 'domcontentloaded' })
  const row1 = popup.locator(`.t-skel-content [data-bookmark-id="${seeded.b1Id}"]`)
  await row1.waitFor({ state: 'visible', timeout: 10_000 })

  // Verify max 2 inline #tag chips rendered and row height locked at 60px
  const row1Chips = row1.locator('[data-popup-tag-chip]')
  await row1Chips.first().waitFor({ state: 'visible', timeout: 5_000 })
  assert.equal(await row1Chips.count(), 2, 'Bookmark row must render at most 2 inline #tag chips')
  const row1Metrics = await row1.evaluate((el) => ({
    height: Math.round(el.getBoundingClientRect().height),
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 1
  }))
  assert.equal(row1Metrics.height, 60, `Tree row height must stay locked at 60px, got ${row1Metrics.height}`)
  assert.equal(row1Metrics.overflowX, false, 'Popup 800px must have 0px horizontal overflow')

  // Clicking #前端 chip filters search bar with tag:前端 without opening a new tab
  const pagesBeforeClick = context.pages().length
  await row1.locator('[data-popup-tag-chip="前端"]').click()
  const searchInput = popup.locator('#search-input')
  await popup.waitForFunction(
    () => (document.getElementById('search-input')?.value || '').includes('tag:前端'),
    undefined,
    { timeout: 5_000 }
  )
  assert.equal(context.pages().length, pagesBeforeClick, 'Clicking #tag chip must not open the bookmark URL')
  await popup.locator(`.t-skel-content [data-bookmark-id="${seeded.b1Id}"] [data-popup-tag-chip="前端"][data-active="true"]`).waitFor({ state: 'visible', timeout: 5_000 })
  assert.equal(await popup.locator(`.t-skel-content [data-bookmark-id="${seeded.b2Id}"]`).count(), 0, 'Untagged bookmark should be filtered out')

  // Pressing T inside #search-input types 't' and does NOT open quick tag popover
  await searchInput.focus()
  await popup.keyboard.press('t')
  await popup.waitForTimeout(80)
  assert.equal(await popup.locator('#bookmark-quick-tag-popover').count(), 0, 'T inside search input must not open quick tag popover')
  await popup.keyboard.press('Backspace')

  // Clicking active #前端 chip again toggles filter off
  await popup.locator(`.t-skel-content [data-bookmark-id="${seeded.b1Id}"] [data-popup-tag-chip="前端"]`).click()
  await popup.waitForFunction(
    () => !(document.getElementById('search-input')?.value || '').includes('tag:前端'),
    undefined,
    { timeout: 5_000 }
  )
  await popup.locator(`.t-skel-content [data-bookmark-id="${seeded.b2Id}"]`).waitFor({ state: 'visible', timeout: 5_000 })

  // Pressing T while focused on topbar interactive button (#open-settings) must NOT open popover
  await popup.locator('#open-settings').focus()
  await popup.keyboard.press('t')
  await popup.waitForTimeout(80)
  assert.equal(await popup.locator('#bookmark-quick-tag-popover').count(), 0, 'T on topbar button must not open quick tag popover')

  // Real main path: #search-input -> ArrowDown (activeElement becomes body) -> T -> Escape restores focus to bookmark row button
  await searchInput.focus()
  await popup.keyboard.press('ArrowDown')
  await popup.waitForTimeout(80)
  await popup.keyboard.press('t')
  const navPopover = popup.locator('#bookmark-quick-tag-popover')
  await navPopover.waitFor({ state: 'visible', timeout: 5_000 })
  await popup.keyboard.press('Escape')
  await navPopover.waitFor({ state: 'hidden', timeout: 3_000 })
  await popup.waitForTimeout(80)
  const arrowDownRestored = await popup.evaluate(() => ({
    isRowButton: Boolean(document.activeElement?.classList?.contains('popup-list-button')),
    bookmarkId: document.activeElement?.closest('[data-bookmark-id]')?.getAttribute('data-bookmark-id') || ''
  }))
  assert.equal(arrowDownRestored.isRowButton, true, `ArrowDown -> T -> Escape must focus .popup-list-button, got ${JSON.stringify(arrowDownRestored)}`)
  assert.ok(arrowDownRestored.bookmarkId, 'ArrowDown -> T -> Escape must focus an active bookmark row')

  // Navigate to untagged bookmark b2 and press T to open quick tag popover
  const row2Button = popup.locator(`.t-skel-content [data-bookmark-id="${seeded.b2Id}"] .popup-list-button`)
  await row2Button.focus()
  await popup.keyboard.press('t')
  const popover = popup.locator('#bookmark-quick-tag-popover')
  await popover.waitFor({ state: 'visible', timeout: 5_000 })
  const tagInput = popup.locator('#bookmark-quick-tag-input')
  assert.equal(await tagInput.evaluate((el) => document.activeElement === el), true, 'Quick tag input must receive focus')

  // Create new tag via Enter and toggle existing tag via Space
  await tagInput.fill('渲染引擎')
  await popover.locator('[data-quick-tag-create="true"]').waitFor({ state: 'visible', timeout: 3_000 })
  await popup.keyboard.press('Enter')
  await popup.locator(`.t-skel-content [data-bookmark-id="${seeded.b2Id}"] [data-popup-tag-chip="渲染引擎"]`).waitFor({ state: 'visible', timeout: 5_000 })
  assert.equal(await tagInput.inputValue(), '', 'Input clears after creating tag')
  assert.equal(await popover.locator('[data-quick-tag-count="true"]').innerText(), '1/12')

  // Toggle an existing library tag ('前端') via click
  await popover.locator('[data-quick-tag-option="前端"]').click()
  await popup.locator(`.t-skel-content [data-bookmark-id="${seeded.b2Id}"] [data-popup-tag-chip="前端"]`).waitFor({ state: 'visible', timeout: 5_000 })
  assert.equal(await popover.locator('[data-quick-tag-count="true"]').innerText(), '2/12')

  // Escape closes ONLY popover and restores focus to row2Button
  await popup.keyboard.press('Escape')
  await popover.waitFor({ state: 'hidden', timeout: 3_000 })
  await popup.waitForTimeout(80)
  const restoredFocusId = await popup.evaluate(() => document.activeElement?.closest('[data-bookmark-id]')?.getAttribute('data-bookmark-id'))
  assert.equal(restoredFocusId, seeded.b2Id, 'Escape must restore focus to triggering bookmark row')

  // 2. Sidepanel (390px & 360px): max 1 visible #tag chip per row, 0px horizontal overflow, popover fits viewport
  const sidepanel = await context.newPage()
  attachListeners(sidepanel, 'sidepanel')
  for (const width of [390, 360]) {
    await sidepanel.setViewportSize({ width, height: 820 })
    if (width === 390) {
      await sidepanel.goto(`chrome-extension://${extensionId}/src/sidepanel/sidepanel.html`, { waitUntil: 'domcontentloaded' })
    }
    const spRow1 = sidepanel.locator(`.t-skel-content [data-bookmark-id="${seeded.b1Id}"]`)
    await spRow1.waitFor({ state: 'visible', timeout: 10_000 })
    await sidepanel.waitForTimeout(80)
    const narrowAudit = await spRow1.evaluate((el) => {
      const chips = [...el.querySelectorAll('[data-popup-tag-chip]')]
      const visibleChips = chips.filter((chip) => getComputedStyle(chip).display !== 'none' && chip.getBoundingClientRect().width > 0)
      return {
        visibleCount: visibleChips.length,
        rowHeight: Math.round(el.getBoundingClientRect().height),
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 1
      }
    })
    assert.equal(narrowAudit.visibleCount, 1, `Sidepanel ${width}px must show at most 1 visible #tag chip, got ${narrowAudit.visibleCount}`)
    assert.equal(narrowAudit.rowHeight, 60, `Sidepanel ${width}px row height must stay 60px, got ${narrowAudit.rowHeight}`)
    assert.equal(narrowAudit.overflowX, false, `Sidepanel ${width}px must have 0px overflow`)

    await spRow1.locator('.popup-list-button').focus()
    await sidepanel.keyboard.press('t')
    const spPopover = sidepanel.locator('#bookmark-quick-tag-popover')
    await spPopover.waitFor({ state: 'visible', timeout: 5_000 })
    const popBox = await spPopover.boundingBox()
    assert.ok(popBox && popBox.x >= 0 && popBox.x + popBox.width <= width + 1, `Sidepanel ${width}px quick tag popover out of bounds: ${JSON.stringify(popBox)}`)
    await sidepanel.keyboard.press('Escape')
    await spPopover.waitFor({ state: 'hidden', timeout: 3_000 })
  }

  // 3. New Tab (1440px): right-click bookmark tile -> 快速标签 -> glass popover persists tags
  const newtab = await context.newPage()
  attachListeners(newtab, 'newtab')
  await newtab.setViewportSize({ width: 1440, height: 900 })
  await newtab.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  const tile = newtab.locator(`[data-bookmark-id="${seeded.b2Id}"]`).first()
  await tile.waitFor({ state: 'visible', timeout: 10_000 })
  await tile.click({ button: 'right' })
  const quickTagMenuItem = newtab.locator('.bookmark-edit-menu button', { hasText: '快速标签' }).first()
  await quickTagMenuItem.waitFor({ state: 'visible', timeout: 5_000 })
  await quickTagMenuItem.click()
  const ntPopover = newtab.locator('#bookmark-quick-tag-popover')
  await ntPopover.waitFor({ state: 'visible', timeout: 5_000 })
  assert.equal(await ntPopover.locator('[data-quick-tag-option="渲染引擎"]').getAttribute('data-checked'), 'true', 'New Tab must reflect tags saved in Popup')
  const ntInput = newtab.locator('#bookmark-quick-tag-input')
  await ntInput.fill('新标签页收藏')
  await newtab.keyboard.press('Enter')
  await ntPopover.locator('[data-quick-tag-option="新标签页收藏"][data-checked="true"]').waitFor({ state: 'visible', timeout: 5_000 })
  // Right-clicking a folder while quick tag popover is open must close quick tag popover (no z-index overlap)
  const folderTile = newtab.locator(`[data-folder-id="${seeded.folderId}"]`).first()
  if (await folderTile.isVisible().catch(() => false)) {
    await folderTile.click({ button: 'right' })
    await ntPopover.waitFor({ state: 'hidden', timeout: 3_000 })
    await newtab.keyboard.press('Escape')
  } else {
    await newtab.keyboard.press('Escape')
    await ntPopover.waitFor({ state: 'hidden', timeout: 3_000 })
  }

  // Verify true IndexedDB persistence & cross-surface reload hydration back in Popup
  await newtab.waitForTimeout(150)
  await popup.reload({ waitUntil: 'domcontentloaded' })
  const reloadedRow2 = popup.locator(`.t-skel-content [data-bookmark-id="${seeded.b2Id}"]`)
  await reloadedRow2.waitFor({ state: 'visible', timeout: 10_000 })
  await reloadedRow2.locator('.popup-list-button').focus()
  await popup.keyboard.press('t')
  const reloadedPopover = popup.locator('#bookmark-quick-tag-popover')
  await reloadedPopover.waitFor({ state: 'visible', timeout: 5_000 })
  await popup.waitForFunction(
    () => document.querySelector('#bookmark-quick-tag-popover [data-quick-tag-count]')?.textContent === '3/12',
    undefined,
    { timeout: 5_000 }
  )
  for (const tag of ['渲染引擎', '前端', '新标签页收藏']) {
    assert.equal(
      await reloadedPopover.locator(`[data-quick-tag-option="${tag}"]`).getAttribute('data-checked'),
      'true',
      `Tag ${tag} must persist across New Tab -> Popup reload`
    )
  }
  await popup.keyboard.press('Escape')
  await reloadedPopover.waitFor({ state: 'hidden', timeout: 3_000 })

  assert.deepEqual(errors, [], `Unexpected console/page errors: ${errors.join('; ')}`)
  console.log('Cross-surface quick tag picker & inline #tag badges browser tests passed.')
} finally {
  if (context) await context.close()
  await rm(profilePath, { recursive: true, force: true })
}
