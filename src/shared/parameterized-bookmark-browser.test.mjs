import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { chromium } from 'playwright'

const extensionPath = path.resolve('dist')
const tmpRoot = path.resolve('.tmp-test')
await mkdir(tmpRoot, { recursive: true })
const profilePath = await mkdtemp(path.join(tmpRoot, 'param-bookmark-'))
let context
let server

try {
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><title>QA ${req.url}</title><h1>${req.url}</h1>`)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`

  context = await chromium.launchPersistentContext(profilePath, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 800, height: 640 },
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`
    ]
  })

  let [worker] = context.serviceWorkers()
  if (!worker) {
    worker = await context.waitForEvent('serviceworker', { timeout: 15_000 })
  }
  const extensionId = new URL(worker.url()).host

  await worker.evaluate(async (origin) => {
    await chrome.storage.local.set({
      curatorBookmarkOnboardingState: { version: 1, completed: true, completedAt: Date.now() },
      curatorBookmarkContentSnapshotSettings: { autoCaptureOnBookmarkCreate: false, fullTextEnabled: false },
      curatorBookmarkNewTabSearchSettings: {
        enabled: true,
        webSearchEnabled: true,
        autoVerticalCenter: false,
        width: 44,
        height: 40,
        offsetY: 0
      },
      curatorBookmarkNewTabFolderSettings: {
        browseMode: 'expanded',
        sourceIds: ['1']
      }
    })
    await chrome.bookmarks.create({ parentId: '1', title: 'Linear', url: `${origin}/issue/{ticket}` })
    await chrome.bookmarks.create({ parentId: '1', title: 'Code Search', url: `${origin}/search?q=%s` })
    await chrome.bookmarks.create({ parentId: '1', title: 'Repo Issue', url: `${origin}/{org}/{repo}` })
    await chrome.bookmarks.create({ parentId: '1', title: 'Static Docs', url: `${origin}/static` })
  }, baseUrl)

  const page = await context.newPage()
  const errors = []
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !/Failed to load resource: net::ERR_/.test(msg.text())) {
      errors.push(`console: ${msg.text()}`)
    }
  })
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))

  // Scenario 1: 800px Popup badges, 0px reflow quicklink bar, inline validation, Ctrl+Enter launch, Esc restore, fast-path 1-Enter
  await page.setViewportSize({ width: 800, height: 640 })
  await page.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, { waitUntil: 'domcontentloaded' })
  await page.locator('.popup-main-row').first().waitFor({ state: 'visible', timeout: 10_000 })

  const badgeCount = await page.locator('[data-parameterized-badge="true"]').count()
  assert.equal(badgeCount, 3, `Expected exactly 3 parameterized badges in Popup, got ${badgeCount}`)

  const contentTopBefore = await page.evaluate(() => document.getElementById('content')?.getBoundingClientRect().top || 0)
  await page.locator('.popup-main-row button', { hasText: 'Linear' }).first().click()
  const quicklinkBar = page.locator('#popup-quicklink-bar')
  await quicklinkBar.waitFor({ state: 'visible', timeout: 5_000 })
  const contentTopWithBar = await page.evaluate(() => document.getElementById('content')?.getBoundingClientRect().top || 0)
  assert.ok(Math.abs(contentTopWithBar - contentTopBefore) <= 1, `PopupQuicklinkBar caused reflow: before=${contentTopBefore}, after=${contentTopWithBar}`)

  const ticketInput = quicklinkBar.locator('[data-quicklink-input="ticket"]')
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-quicklink-input') === 'ticket', undefined, { timeout: 5_000 })
  // The obscured search input must be inert while the quicklink bar overlays it; search filters live in
  // the island and only exist while a filter is applied, and then they must be inert too.
  const underlyingInert = await page.evaluate(() => {
    const searchWrap = document.getElementById('search-input')?.closest('[inert]')
    const chips = document.getElementById('search-chips')
    return Boolean(searchWrap && (!chips || chips.closest('[inert]')))
  })
  assert.equal(underlyingInert, true, 'Obscured search input and any search filters must be inert while PopupQuicklinkBar is open')

  // Empty submit -> inline error with 0px reflow
  await ticketInput.press('Enter')
  const quicklinkErr = page.locator('#popup-quicklink-error')
  await quicklinkErr.waitFor({ state: 'visible', timeout: 5_000 })
  assert.ok((await quicklinkErr.textContent())?.includes('ticket'))
  const contentTopWithErr = await page.evaluate(() => document.getElementById('content')?.getBoundingClientRect().top || 0)
  assert.ok(Math.abs(contentTopWithErr - contentTopBefore) <= 1, 'Inline quicklink error must not reflow list')

  // Escape closes bar cleanly
  await page.keyboard.press('Escape')
  await quicklinkBar.waitFor({ state: 'hidden', timeout: 5_000 })

  // Re-open, enter ENG-402, Ctrl+Enter opens expanded URL in background tab
  await page.locator('.popup-main-row button', { hasText: 'Linear' }).first().click()
  await quicklinkBar.waitFor({ state: 'visible', timeout: 5_000 })
  await ticketInput.fill('ENG-402')
  const [openedTab1] = await Promise.all([
    context.waitForEvent('page', { timeout: 8_000 }),
    ticketInput.press('Control+Enter')
  ])
  await openedTab1.waitForLoadState('domcontentloaded')
  assert.equal(openedTab1.url(), `${baseUrl}/issue/ENG-402`)
  await openedTab1.close()
  await quicklinkBar.waitFor({ state: 'detached', timeout: 5_000 })

  // Fast-path: typing "linear PROJ-99" + Ctrl+Enter opens directly without quicklink bar
  const searchInput = page.locator('#search-input')
  await searchInput.fill('linear PROJ-99')
  await page.locator('.popup-main-row', { hasText: 'ENG-402' }).waitFor({ state: 'hidden' }).catch(() => undefined)
  await page.waitForFunction(
    (expected) => (document.getElementById('content')?.textContent || '').includes(expected),
    'PROJ-99',
    { timeout: 6_000 }
  )
  const [openedTab2] = await Promise.all([
    context.waitForEvent('page', { timeout: 8_000 }),
    searchInput.press('Control+Enter')
  ])
  await openedTab2.waitForLoadState('domcontentloaded')
  assert.equal(openedTab2.url(), `${baseUrl}/issue/PROJ-99`)
  await openedTab2.close()
  assert.equal(await quicklinkBar.count(), 0, 'Fast-path launch must not open PopupQuicklinkBar')

  // Scenario 2: 390px Sidepanel multi-placeholder bar with zero horizontal overflow
  await page.setViewportSize({ width: 390, height: 720 })
  await page.goto(`chrome-extension://${extensionId}/src/sidepanel/sidepanel.html`, { waitUntil: 'domcontentloaded' })
  await page.locator('.popup-main-row button', { hasText: 'Repo Issue' }).first().click()
  await quicklinkBar.waitFor({ state: 'visible', timeout: 5_000 })
  const sidepanelOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
  assert.equal(sidepanelOverflow, false, 'Sidepanel quicklink bar must have zero horizontal overflow at 390px')
  await quicklinkBar.locator('[data-quicklink-input="org"]').fill('openai')
  await quicklinkBar.locator('[data-quicklink-input="repo"]').fill('codex')
  const [openedTab3] = await Promise.all([
    context.waitForEvent('page', { timeout: 8_000 }),
    quicklinkBar.locator('[data-quicklink-input="repo"]').press('Control+Enter')
  ])
  await openedTab3.waitForLoadState('domcontentloaded')
  assert.equal(openedTab3.url(), `${baseUrl}/openai/codex`)
  await openedTab3.close()

  // Scenario 3: 1440px New Tab tile badge, anchored glass popover, validation, Ctrl+Enter launch, Escape, fast-path search & suggestion click
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => performance.getEntriesByName('newtab.searchReady', 'mark').length > 0, undefined, { timeout: 15_000 })
  const linearTile = page.locator('a.bookmark-tile', { hasText: 'Linear' }).first()
  await linearTile.waitFor({ state: 'visible', timeout: 10_000 })
  assert.equal(await linearTile.locator('[data-parameterized-badge="true"]').count(), 1, 'Parameterized New Tab tile must display {…} badge')
  const staticTile = page.locator('a.bookmark-tile', { hasText: 'Static Docs' }).first()
  assert.equal(await staticTile.locator('[data-parameterized-badge="true"]').count(), 0, 'Static New Tab tile must not display {…} badge')

  // Click Linear tile -> glass popover opens without navigating away
  await linearTile.click()
  const ntPopover = page.locator('#newtab-quicklink-popover')
  await ntPopover.waitFor({ state: 'visible', timeout: 5_000 })
  assert.ok(page.url().startsWith('chrome://newtab') || page.url().includes('/src/newtab/newtab.html'), 'Expected to stay on New Tab, got ' + page.url())
  const ntTicketInput = ntPopover.locator('[data-newtab-quicklink-input="ticket"]')
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-newtab-quicklink-input') === 'ticket', undefined, { timeout: 5_000 })

  // Empty submit shows inline error
  await ntTicketInput.press('Enter')
  await page.locator('#newtab-quicklink-error').waitFor({ state: 'visible', timeout: 5_000 })

  // Fill NT-77 + Ctrl+Enter opens expanded URL in new tab
  await ntTicketInput.fill('NT-77')
  const [openedTab4] = await Promise.all([
    context.waitForEvent('page', { timeout: 8_000 }),
    ntTicketInput.press('Control+Enter')
  ])
  await openedTab4.waitForLoadState('domcontentloaded')
  assert.equal(openedTab4.url(), `${baseUrl}/issue/NT-77`)
  await openedTab4.close()
  await ntPopover.waitFor({ state: 'hidden', timeout: 5_000 })

  // Click Code Search tile -> Esc closes popover and restores focus
  const codeTile = page.locator('a.bookmark-tile', { hasText: 'Code Search' }).first()
  await codeTile.click()
  await ntPopover.waitFor({ state: 'visible', timeout: 5_000 })
  await page.keyboard.press('Escape')
  await ntPopover.waitFor({ state: 'hidden', timeout: 5_000 })

  // New Tab Search fast-path suggestion for "linear QUICK-8": auto-highlighted & direct Ctrl+Enter + plain Enter launch
  const ntSearchInput = page.locator('.newtab-search-input')
  await ntSearchInput.click()
  await ntSearchInput.fill('linear QUICK-8')
  const fastSuggestion = page.locator('.newtab-search-suggestion', { hasText: 'QUICK-8' }).first()
  await fastSuggestion.waitFor({ state: 'visible', timeout: 6_000 })
  await page.waitForFunction(
    () => document.querySelector('.newtab-search-suggestion')?.classList.contains('active') === true,
    undefined,
    { timeout: 5_000 }
  )
  const [fastTabCtrl] = await Promise.all([
    context.waitForEvent('page', { timeout: 8_000 }),
    ntSearchInput.press('Control+Enter')
  ])
  await fastTabCtrl.waitForLoadState('domcontentloaded')
  assert.equal(fastTabCtrl.url(), `${baseUrl}/issue/QUICK-8`)
  await fastTabCtrl.close()

  // Direct plain Enter on New Tab fast-path (when openInNewTab is enabled) opens expanded URL in 1 keystroke
  await worker.evaluate(async () => {
    const stored = await chrome.storage.local.get('curatorBookmarkNewTabSearchSettings')
    await chrome.storage.local.set({
      curatorBookmarkNewTabSearchSettings: {
        ...(stored.curatorBookmarkNewTabSearchSettings || {}),
        openInNewTab: true
      }
    })
  })
  await page.waitForTimeout(150)
  await ntSearchInput.click()
  await ntSearchInput.fill('linear QUICK-9')
  await page.locator('.newtab-search-suggestion', { hasText: 'QUICK-9' }).first().waitFor({ state: 'visible', timeout: 6_000 })
  const [fastTabEnter] = await Promise.all([
    context.waitForEvent('page', { timeout: 8_000 }),
    ntSearchInput.press('Enter')
  ])
  await fastTabEnter.waitForLoadState('domcontentloaded')
  assert.equal(fastTabEnter.url(), `${baseUrl}/issue/QUICK-9`)
  await fastTabEnter.close()

  // New Tab Search selecting parameterized suggestion without argument opens popover
  await ntSearchInput.fill('Linear')
  const plainSuggestion = page.locator('.newtab-search-suggestion', { hasText: 'Linear' }).first()
  await plainSuggestion.waitFor({ state: 'visible', timeout: 6_000 })
  await plainSuggestion.click()
  await ntPopover.waitFor({ state: 'visible', timeout: 5_000 })
  await page.keyboard.press('Escape')
  await ntPopover.waitFor({ state: 'hidden', timeout: 5_000 })

  // Scenario 4: 768px New Tab zero horizontal overflow with popover open
  await page.setViewportSize({ width: 768, height: 900 })
  await linearTile.click()
  await ntPopover.waitFor({ state: 'visible', timeout: 5_000 })
  const nt768Audit = await page.evaluate(() => {
    const rect = document.getElementById('newtab-quicklink-popover')?.getBoundingClientRect()
    return {
      overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      inViewport: Boolean(rect && rect.left >= 0 && rect.right <= window.innerWidth + 1)
    }
  })
  assert.equal(nt768Audit.overflowX, false, 'New Tab quicklink popover must not cause horizontal overflow at 768px')
  assert.equal(nt768Audit.inViewport, true, 'New Tab quicklink popover must stay inside 768px viewport')

  assert.deepEqual(errors, [], `Unexpected errors: ${errors.join('; ')}`)
  console.log('Parameterized dynamic bookmarks browser tests passed.')
} finally {
  if (context) await context.close()
  if (server) await new Promise((resolve) => server.close(resolve))
  await rm(profilePath, { recursive: true, force: true })
}
