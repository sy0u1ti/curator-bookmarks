import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'

const extensionPath = path.resolve('dist')
const profilePath = await mkdtemp(path.join(tmpdir(), 'curator-newtab-widgets-'))
let context

async function waitForLayoutSettle(page) {
  await page.locator('#newtab-react-root').waitFor({ state: 'attached', timeout: 15_000 })
  await page.waitForFunction(() => {
    const slot = document.querySelector('.newtab-search-slot')
    return slot instanceof HTMLElement && slot.dataset.searchLayoutReady === 'true'
  }, { timeout: 15_000 })
  await page.waitForTimeout(350)
}

async function seedBookmarks(worker, count = 15) {
  return worker.evaluate(async (bookmarkCount) => {
    const folder = await chrome.bookmarks.create({ parentId: '1', title: 'QA Bookmarks' })
    for (let i = 1; i <= bookmarkCount; i += 1) {
      await chrome.bookmarks.create({
        parentId: folder.id,
        title: `Bookmark ${i}`,
        url: `https://example-${i}.test/page`
      })
    }
    return folder.id
  }, count)
}

async function applySettings(worker, folderId, moduleSettings) {
  await worker.evaluate(async ({ folderId: fid, mod }) => {
    await chrome.storage.local.set({
      curatorBookmarkOnboardingState: { version: 1, completed: true, completedAt: Date.now() },
      curatorBookmarkNewTabFolderSettings: {
        selectedFolderIds: [fid],
        hideFolderNames: false,
        browseMode: 'flat'
      },
      curatorBookmarkNewTabIconSettings: {
        pageWidth: 78,
        columnGap: 16,
        rowGap: 12,
        folderGap: 20,
        tileWidth: 184,
        iconShellSize: 32,
        preset: 'comfortable',
        layoutMode: 'fixed',
        columns: 5,
        showTitles: true,
        titleLines: 1,
        verticalCenter: true
      },
      curatorBookmarkNewTabSearchSettings: {
        enabled: true,
        webSearchEnabled: true,
        autoVerticalCenter: true,
        width: 44,
        height: 40,
        offsetY: 0
      },
      curatorBookmarkNewTabModuleSettings: mod
    })
  }, { folderId, mod: moduleSettings })
}

async function measureGeometry(page) {
  return page.evaluate(() => {
    const rectOf = (sel) => {
      const el = document.querySelector(sel)
      if (!(el instanceof HTMLElement)) return null
      const r = el.getBoundingClientRect()
      return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height) }
    }
    const shell = document.querySelector('.newtab-shell')
    const pageEl = document.querySelector('.newtab-page')
    const slot = document.querySelector('.newtab-search-slot')
    return {
      shellScrollTop: shell ? Math.round(shell.scrollTop) : 0,
      pageTop: pageEl ? Math.round(pageEl.getBoundingClientRect().top) : 0,
      pageBottom: pageEl ? Math.round(pageEl.getBoundingClientRect().bottom) : 0,
      viewportHeight: window.innerHeight,
      searchOffsetCss: slot instanceof HTMLElement ? slot.style.getPropertyValue('--search-offset-y') : '',
      effectiveCenter: pageEl instanceof HTMLElement ? pageEl.dataset.effectiveIconVerticalCenter : '',
      search: rectOf('.newtab-search-slot'),
      bookmarks: rectOf('.newtab-content'),
      digest: rectOf('[data-widget-module="digest"]'),
      spaces: rectOf('[data-widget-module="spaces"]'),
      aboveZone: rectOf('[data-widget-zone="above"]'),
      belowZone: rectOf('[data-widget-zone="below"]'),
      footerZone: rectOf('[data-widget-zone="footer"]'),
      belowGuide: rectOf('[data-widget-empty-drop-guide="below"]'),
      footerGuide: rectOf('[data-widget-empty-drop-guide="footer"]'),
      dragging: document.body.classList.contains('newtab-widget-dragging')
    }
  })
}

try {
  context = await chromium.launchPersistentContext(profilePath, {
    channel: 'chromium',
    headless: process.env.CURATOR_HEADLESS === '1',
    viewport: { width: 1600, height: 1000 },
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`
    ]
  })

  const worker = context.serviceWorkers()[0]
    ?? await context.waitForEvent('serviceworker', { timeout: 15_000 })
  const folderId = await seedBookmarks(worker, 15)

  const page = await context.newPage()
  const errors = []
  page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource: net::ERR_/.test(msg.text())) errors.push(`console: ${msg.text()}`) })
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))

  // Scenario 1: Image 1 -> 2 -> 3 (2 widgets in above, long-press drag must cause 0px shift during and after drag, and uniform heights)
  await applySettings(worker, folderId, {
    version: 2,
    digest: true,
    spaces: true,
    placement: { digest: 'above', spaces: 'above' },
    size: { digest: 'md', spaces: 'md' }
  })
  await page.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await waitForLayoutSettle(page)
  await page.locator('[data-widget-module="digest"] .newtab-widget-card').waitFor({ state: 'visible', timeout: 10_000 })
  await page.locator('[data-widget-module="spaces"] .newtab-widget-card').waitFor({ state: 'visible', timeout: 10_000 })
  await page.waitForTimeout(300)

  const beforeDrag = await measureGeometry(page)
  console.log('SCENARIO 1 BEFORE:', JSON.stringify(beforeDrag))
  assert.ok(beforeDrag.digest && beforeDrag.spaces && beforeDrag.search && beforeDrag.bookmarks)
  assert.ok(
    Math.abs(beforeDrag.digest.height - beforeDrag.spaces.height) <= 1,
    `Digest (${beforeDrag.digest.height}) and Spaces (${beforeDrag.spaces.height}) must share uniform height`
  )
  assert.ok(beforeDrag.search.bottom <= beforeDrag.aboveZone.top + 1, 'Search must stay above above-zone')
  assert.ok(beforeDrag.aboveZone.bottom <= beforeDrag.bookmarks.top + 1, 'Above-zone must not overlap bookmarks')

  // Long-press on Digest header to activate widget drag
  const handleBox = await page.locator('[data-widget-module="digest"] [data-widget-drag-handle]').boundingBox()
  assert.ok(handleBox, 'Digest drag handle must exist')
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2)
  await page.mouse.down()
  await page.waitForFunction(() => document.body.classList.contains('newtab-widget-dragging'), { timeout: 5000 })
  await page.waitForTimeout(250)

  const duringDrag = await measureGeometry(page)
  console.log('SCENARIO 1 DURING:', JSON.stringify(duringDrag))
  assert.equal(duringDrag.dragging, true)
  assert.ok(duringDrag.belowGuide && duringDrag.footerGuide, 'Empty zone overlay drop guides must render during drag')
  assert.ok(
    Math.abs(duringDrag.search.top - beforeDrag.search.top) <= 1,
    `Search jumped during drag: before=${beforeDrag.search.top}, during=${duringDrag.search.top}`
  )
  assert.ok(
    Math.abs(duringDrag.bookmarks.top - beforeDrag.bookmarks.top) <= 1,
    `Bookmarks jumped during drag: before=${beforeDrag.bookmarks.top}, during=${duringDrag.bookmarks.top}`
  )
  assert.ok(
    Math.abs(duringDrag.spaces.top - beforeDrag.spaces.top) <= 1,
    `Sibling widget jumped during drag: before=${beforeDrag.spaces.top}, during=${duringDrag.spaces.top}`
  )
  assert.equal(duringDrag.shellScrollTop, beforeDrag.shellScrollTop, 'Scroll position must not shift during drag')

  await page.mouse.up()
  await page.waitForFunction(() => !document.body.classList.contains('newtab-widget-dragging'), { timeout: 5000 })
  await page.waitForTimeout(350)

  const afterDrag = await measureGeometry(page)
  console.log('SCENARIO 1 AFTER:', JSON.stringify(afterDrag))
  assert.ok(
    Math.abs(afterDrag.search.top - beforeDrag.search.top) <= 1,
    `Search did not recover after drag: before=${beforeDrag.search.top}, after=${afterDrag.search.top}`
  )
  assert.ok(
    Math.abs(afterDrag.bookmarks.top - beforeDrag.bookmarks.top) <= 1,
    `Bookmarks did not recover after drag: before=${beforeDrag.bookmarks.top}, after=${afterDrag.bookmarks.top}`
  )
  assert.ok(
    Math.abs(afterDrag.digest.top - beforeDrag.digest.top) <= 1,
    `Digest did not recover after drag: before=${beforeDrag.digest.top}, after=${afterDrag.digest.top}`
  )


  // Scenario 1b: Actually drag digest from above -> below via empty drop overlay
  const handleBox2 = await page.locator('[data-widget-module="digest"] [data-widget-drag-handle]').boundingBox()
  assert.ok(handleBox2)
  await page.mouse.move(handleBox2.x + handleBox2.width / 2, handleBox2.y + handleBox2.height / 2)
  await page.mouse.down()
  await page.waitForFunction(() => document.body.classList.contains('newtab-widget-dragging'), { timeout: 5000 })
  await page.waitForTimeout(150)
  const belowGuideBox = await page.locator('[data-widget-empty-drop-guide="below"]').boundingBox()
  assert.ok(belowGuideBox, 'Below empty overlay guide must be reachable')
  await page.mouse.move(belowGuideBox.x + belowGuideBox.width / 2, belowGuideBox.y + belowGuideBox.height / 2, { steps: 10 })
  await page.waitForTimeout(120)
  await page.mouse.up()
  await page.waitForFunction(() => !document.body.classList.contains('newtab-widget-dragging'), { timeout: 5000 })
  await page.locator('[data-widget-zone="below"] [data-widget-module="digest"]').waitFor({ state: 'visible', timeout: 5000 })
  await page.waitForTimeout(250)
  const afterCrossDrop = await measureGeometry(page)
  console.log('SCENARIO 1B AFTER CROSS DROP:', JSON.stringify({
    searchTop: afterCrossDrop.search?.top,
    bookmarksTop: afterCrossDrop.bookmarks?.top,
    belowTop: afterCrossDrop.belowZone?.top
  }))
  assert.ok(afterCrossDrop.search && afterCrossDrop.aboveZone && afterCrossDrop.bookmarks && afterCrossDrop.belowZone)
  assert.ok(afterCrossDrop.search.bottom <= afterCrossDrop.aboveZone.top + 1)
  assert.ok(afterCrossDrop.aboveZone.bottom <= afterCrossDrop.bookmarks.top + 1)
  assert.ok(afterCrossDrop.bookmarks.bottom < afterCrossDrop.belowZone.top)

  // Scenario 2: Search dropdown z-index stays above above-zone widgets
  await page.locator('.newtab-search-input').click()
  await page.locator('.newtab-search-input').fill('Bookmark')
  await page.locator('.newtab-search-suggestions-panel').waitFor({ state: 'visible', timeout: 5000 })
  await page.waitForTimeout(150)
  const stackCheck = await page.evaluate(() => {
    const slot = document.querySelector('.newtab-search-slot')
    const panel = document.querySelector('.newtab-search-suggestions-panel')
    const zone = document.querySelector('[data-widget-zone="above"]')
    const panelRect = panel?.getBoundingClientRect()
    const hit = panelRect ? document.elementFromPoint(panelRect.left + panelRect.width / 2, panelRect.top + 20) : null
    return {
      slotZ: slot ? Number(getComputedStyle(slot).zIndex) : 0,
      zoneZ: zone ? Number(getComputedStyle(zone).zIndex) : 0,
      hitInsideSearch: Boolean(hit && slot?.contains(hit))
    }
  })
  console.log('SCENARIO 2 STACK:', JSON.stringify(stackCheck))
  assert.ok(stackCheck.slotZ > stackCheck.zoneZ && stackCheck.hitInsideSearch, `Search dropdown must paint above above-zone widgets: ${JSON.stringify(stackCheck)}`)

  // Scenario 3: Image 4 (widget in below -> search auto vertical center must stay centered, not slammed onto bookmarks)
  await applySettings(worker, folderId, {
    version: 2,
    spaces: true,
    placement: { spaces: 'below' },
    size: { spaces: 'md' }
  })
  await page.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await waitForLayoutSettle(page)
  await page.locator('[data-widget-module="spaces"] .newtab-widget-card').waitFor({ state: 'visible', timeout: 10_000 })
  await page.waitForTimeout(300)

  const belowGeom = await measureGeometry(page)
  console.log('SCENARIO 3 BELOW:', JSON.stringify(belowGeom))
  assert.ok(belowGeom.search && belowGeom.bookmarks && belowGeom.belowZone)
  const gapAboveSearchBelow = belowGeom.search.top - belowGeom.pageTop
  const gapSearchToBookmarksBelow = belowGeom.bookmarks.top - belowGeom.search.bottom
  assert.ok(
    gapSearchToBookmarksBelow >= 30,
    `Search must not slam into bookmarks with below widget: gapAbove=${gapAboveSearchBelow}, gapBelow=${gapSearchToBookmarksBelow}`
  )
  assert.ok(
    Math.abs(gapAboveSearchBelow - gapSearchToBookmarksBelow) <= 30,
    `Search must be balanced between page top and bookmarks: gapAbove=${gapAboveSearchBelow}, gapBelow=${gapSearchToBookmarksBelow}`
  )
  assert.ok(belowGeom.bookmarks.bottom < belowGeom.belowZone.top, 'Bookmarks must not overlap below widget')

  // Scenario 4: widget in footer -> search auto vertical center must also stay centered
  await applySettings(worker, folderId, {
    version: 2,
    spaces: true,
    placement: { spaces: 'footer' },
    size: { spaces: 'md' }
  })
  await page.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await waitForLayoutSettle(page)
  await page.locator('[data-widget-module="spaces"] .newtab-widget-card').waitFor({ state: 'visible', timeout: 10_000 })
  await page.waitForTimeout(300)

  const footerGeom = await measureGeometry(page)
  console.log('SCENARIO 4 FOOTER:', JSON.stringify(footerGeom))
  assert.ok(footerGeom.search && footerGeom.bookmarks && footerGeom.footerZone)
  const gapAboveSearchFooter = footerGeom.search.top - footerGeom.pageTop
  const gapSearchToBookmarksFooter = footerGeom.bookmarks.top - footerGeom.search.bottom
  assert.ok(
    gapSearchToBookmarksFooter >= 30,
    `Search must not slam into bookmarks with footer widget: gapAbove=${gapAboveSearchFooter}, gapBelow=${gapSearchToBookmarksFooter}`
  )
  assert.ok(
    Math.abs(gapAboveSearchFooter - gapSearchToBookmarksFooter) <= 30,
    `Search must stay balanced with footer widget: gapAbove=${gapAboveSearchFooter}, gapBelow=${gapSearchToBookmarksFooter}`
  )
  assert.ok(footerGeom.bookmarks.bottom <= footerGeom.footerZone.top, 'Bookmarks must not overlap footer widget')

  // Scenario 5: Uniform height across 5 diverse widgets + SettingsDrawer size sync & revert + Escape resize keeps drawer open
  await applySettings(worker, folderId, {
    version: 2,
    digest: true,
    spaces: true,
    quote: true,
    weather: true,
    notes: true,
    placement: { digest: 'below', spaces: 'below', quote: 'below', weather: 'below', notes: 'below' },
    size: { digest: 'md', spaces: 'md', quote: 'sm', weather: 'sm', notes: 'sm' }
  })
  await page.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await waitForLayoutSettle(page)
  await page.locator('[data-widget-module="notes"] .newtab-widget-card').waitFor({ state: 'visible', timeout: 10_000 })
  await page.waitForTimeout(300)

  const cardHeights = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-widget-zone="below"] .newtab-widget-card')).map((el) => ({
      id: el.id,
      height: Math.round(el.getBoundingClientRect().height)
    }))
  )
  console.log('SCENARIO 5 HEIGHTS:', JSON.stringify(cardHeights))
  assert.equal(cardHeights.length, 5)
  const firstHeight = cardHeights[0].height
  for (const item of cardHeights) {
    assert.ok(Math.abs(item.height - firstHeight) <= 1, `All widgets must share uniform height: ${JSON.stringify(cardHeights)}`)
  }

  // Open SettingsDrawer -> 组件 tab -> switch spaces md -> lg -> md
  await page.locator('#newtab-settings-trigger').click()
  await page.getByRole('tab', { name: '组件' }).click()
  const lgBtn = page.locator('[data-module-size-key="spaces"][data-module-size-value="lg"]')
  const mdBtn = page.locator('[data-module-size-key="spaces"][data-module-size-value="md"]')
  await lgBtn.waitFor({ state: 'visible', timeout: 5000 })
  assert.equal(await mdBtn.getAttribute('aria-pressed'), 'true')
  await lgBtn.click()
  await page.waitForTimeout(200)
  assert.equal(await lgBtn.getAttribute('aria-pressed'), 'true', 'Drawer must highlight lg after selecting lg')
  assert.equal(await page.locator('[data-widget-module="spaces"]').getAttribute('data-widget-size'), 'lg')
  await mdBtn.click()
  await page.waitForTimeout(200)
  assert.equal(await mdBtn.getAttribute('aria-pressed'), 'true', 'Drawer must allow reverting back to default md')
  assert.equal(await page.locator('[data-widget-module="spaces"]').getAttribute('data-widget-size'), 'md')

  // Dragging right-edge resize handle + pressing Escape must NOT close the SettingsDrawer
  const resizeHandle = page.locator('[data-widget-resize-handle="spaces"]')
  const rhBox = await resizeHandle.boundingBox()
  assert.ok(rhBox, 'Resize handle must be visible on desktop')
  await page.mouse.move(rhBox.x + rhBox.width / 2, rhBox.y + rhBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(rhBox.x + 120, rhBox.y + rhBox.height / 2)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await page.waitForTimeout(150)
  assert.equal(
    await page.locator('#newtab-settings-drawer').getAttribute('aria-hidden'),
    'false',
    'Escape during widget resize must cancel resize without closing SettingsDrawer'
  )


  // Scenario 5b: Non-modal desktop SettingsDrawer open must still allow long-press widget drag
  const digestHandle = await page.locator('[data-widget-module="spaces"] [data-widget-drag-handle]').boundingBox()
  assert.ok(digestHandle, 'Digest handle visible alongside open desktop drawer')
  await page.mouse.move(digestHandle.x + 28, digestHandle.y + digestHandle.height / 2)
  await page.mouse.down()
  await page.waitForFunction(() => document.body.classList.contains('newtab-widget-dragging'), { timeout: 5000 })
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await page.waitForFunction(() => !document.body.classList.contains('newtab-widget-dragging'), { timeout: 5000 })
  assert.equal(await page.locator('#newtab-settings-drawer').getAttribute('aria-hidden'), 'false', 'Escape cancelling drag must not close SettingsDrawer')

  // Scenario 5c: Alt+ArrowLeft and Alt+[ inside Notes textarea must NOT steal focus or resize/move card
  await page.locator('#newtab-settings-close').click({ timeout: 4000 })
  await page.waitForFunction(() => document.querySelector('#newtab-settings-drawer')?.getAttribute('aria-hidden') === 'true', { timeout: 5000 })
  const notesTextarea = page.locator('[data-widget-module="notes"] textarea').first()
  await notesTextarea.scrollIntoViewIfNeeded()
  await notesTextarea.waitFor({ state: 'visible', timeout: 5000 })
  await notesTextarea.click({ timeout: 4000 })
  await notesTextarea.fill('hello world')
  const notesSizeBefore = await page.locator('[data-widget-module="notes"]').getAttribute('data-widget-size')
  await page.keyboard.press('Alt+ArrowLeft')
  await page.keyboard.press('Alt+BracketRight')
  await page.waitForTimeout(150)
  const notesSizeAfter = await page.locator('[data-widget-module="notes"]').getAttribute('data-widget-size')
  const stillFocusedTextarea = await page.evaluate(() => document.activeElement?.tagName === 'TEXTAREA')
  assert.equal(notesSizeAfter, notesSizeBefore, 'Alt+] inside textarea must not resize widget')
  assert.equal(stillFocusedTextarea, true, 'Alt+ArrowLeft inside textarea must not steal focus to card')

  // Scenario 5d: Same-zone Alt+Arrow reorder must keep search box layoutReady and visible
  const belowKeysBefore = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-widget-zone="below"] [data-widget-module]')).map((el) => el.getAttribute('data-widget-module'))
  )
  assert.equal(belowKeysBefore[0], 'spaces')
  assert.equal(belowKeysBefore[1], 'digest')
  const digestCard = page.locator('[data-widget-module="digest"]').first()
  await digestCard.focus()
  await page.keyboard.press('Alt+ArrowLeft')
  await page.waitForTimeout(260)
  const afterAltMove = await page.evaluate(() => {
    const keys = Array.from(document.querySelectorAll('[data-widget-zone="below"] [data-widget-module]')).map((el) => el.getAttribute('data-widget-module'))
    const slot = document.querySelector('.newtab-search-slot')
    const cs = slot ? getComputedStyle(slot) : null
    return {
      keys,
      ready: slot?.getAttribute('data-search-layout-ready'),
      visibility: cs?.visibility,
      opacity: cs?.opacity
    }
  })
  console.log('SCENARIO 5d ALT-ARROW REORDER:', JSON.stringify(afterAltMove))
  assert.equal(afterAltMove.keys[0], 'digest', 'Alt+ArrowLeft must move digest before spaces')
  assert.equal(afterAltMove.ready, 'true', 'Search slot must stay layoutReady after same-zone Alt+Arrow reorder')
  assert.equal(afterAltMove.visibility, 'visible', 'Search slot must stay visible after same-zone Alt+Arrow reorder')
  assert.equal(afterAltMove.opacity, '1', 'Search slot opacity must remain 1 after same-zone Alt+Arrow reorder')

  // Scenario 5e: Scrolled .newtab-shell (scrollTop > 0) + widget resize must NOT jump --search-offset-y
  await page.setViewportSize({ width: 1280, height: 640 })
  await waitForLayoutSettle(page)
  const beforeScrollOffset = await page.evaluate(() => {
    const shell = document.querySelector('.newtab-shell')
    const slot = document.querySelector('.newtab-search-slot')
    return {
      offsetY: Number.parseFloat(slot?.style.getPropertyValue('--search-offset-y') || '0'),
      maxScroll: shell ? shell.scrollHeight - shell.clientHeight : 0
    }
  })
  assert.ok(beforeScrollOffset.maxScroll >= 80, 'Viewport 1280x640 with 5 below widgets must be scrollable')
  const appliedScrollTop = await page.evaluate(() => {
    const shell = document.querySelector('.newtab-shell')
    if (!shell) return 0
    shell.scrollTop = Math.min(220, Math.max(100, shell.scrollHeight - shell.clientHeight))
    return shell.scrollTop
  })
  assert.ok(appliedScrollTop >= 80, 'Shell must actually scroll down before resizing widget')
  await page.evaluate(() => { document.querySelector('[data-widget-module="quote"]')?.focus({ preventScroll: true }) })
  await page.keyboard.press('Alt+BracketRight')
  await page.waitForTimeout(300)
  const afterScrolledResize = await page.evaluate(() => {
    const shell = document.querySelector('.newtab-shell')
    const slot = document.querySelector('.newtab-search-slot')
    const cs = slot ? getComputedStyle(slot) : null
    return {
      scrollTop: shell?.scrollTop ?? 0,
      offsetY: Number.parseFloat(slot?.style.getPropertyValue('--search-offset-y') || '0'),
      quoteSize: document.querySelector('[data-widget-module="quote"]')?.getAttribute('data-widget-size'),
      ready: slot?.getAttribute('data-search-layout-ready'),
      visibility: cs?.visibility
    }
  })
  console.log('SCENARIO 5e SCROLLED RESIZE:', JSON.stringify({ before: beforeScrollOffset, after: afterScrolledResize }))
  assert.equal(afterScrolledResize.quoteSize, 'md', 'Alt+] must resize quote widget from sm to md')
  assert.equal(afterScrolledResize.ready, 'true', 'Search slot must stay layoutReady after scrolled resize')
  assert.equal(afterScrolledResize.visibility, 'visible', 'Search slot must stay visible after scrolled resize')
  assert.ok(
    Math.abs(afterScrolledResize.offsetY - beforeScrollOffset.offsetY) <= 4,
    `Scrolled widget resize must not jump --search-offset-y: before=${beforeScrollOffset.offsetY}, after=${afterScrolledResize.offsetY}`
  )
  await page.setViewportSize({ width: 1280, height: 840 })

  // Scenario 6: iconVerticalCenter=false + search autoVerticalCenter=true must NOT slam search +240px down
  await worker.evaluate(async () => {
    const stored = await chrome.storage.local.get('curatorBookmarkNewTabIconSettings')
    await chrome.storage.local.set({
      curatorBookmarkNewTabIconSettings: {
        ...stored.curatorBookmarkNewTabIconSettings,
        verticalCenter: false
      }
    })
  })
  await page.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await waitForLayoutSettle(page)
  const topAlignedGeom = await measureGeometry(page)
  console.log('SCENARIO 6 TOP-ALIGNED:', JSON.stringify({
    searchOffsetCss: topAlignedGeom.searchOffsetCss,
    searchTop: topAlignedGeom.search?.top,
    pageTop: topAlignedGeom.pageTop
  }))
  assert.equal(topAlignedGeom.searchOffsetCss, '0px', 'Top-aligned bookmarks must keep search at 0px offset instead of +240px')

  assert.deepEqual(errors, [], `Unexpected console/page errors: ${errors.join('; ')}`)
  console.log('ALL NEWTAB WIDGET LAYOUT BROWSER SCENARIOS PASSED.')
} finally {
  await context?.close()
  await rm(profilePath, { recursive: true, force: true })
}
