import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'

const extensionPath = path.resolve('dist')
const tmpRoot = path.resolve('.tmp-test')
await mkdir(tmpRoot, { recursive: true })
const profilePath = await mkdtemp(path.join(tmpRoot, 'current-page-ctx-'))
let context

try {
  context = await chromium.launchPersistentContext(profilePath, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 800, height: 640 },
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
  })
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'))
  const extensionId = new URL(worker.url()).host

  await worker.evaluate(async () => {
    const folder = await chrome.bookmarks.create({ parentId: '1', title: '技术资料' })
    await chrome.bookmarks.create({
      parentId: folder.id,
      title: 'Canonical Article 1',
      url: 'https://qa-target8.test/post?id=1'
    })
    await chrome.bookmarks.create({
      parentId: folder.id,
      title: 'Second Same Site Guide',
      url: 'https://qa-target8.test/other'
    })
    await chrome.bookmarks.create({
      parentId: '1',
      title: 'Unrelated Domain Bookmark',
      url: 'https://other-site.test/doc'
    })
    await chrome.storage.local.set({
      curatorBookmarkOnboardingState: { completed: true },
      curatorBookmarkNewTabBackgroundSettings: { type: 'color', color: '#101013', maskEnabled: false },
      curatorBookmarkNewTabModuleSettings: {
        clock: false,
        spaces: true,
        focus: false,
        notes: false,
        weather: false,
        countdown: false,
        digest: false,
        rss: false,
        reminders: false,
        quote: false,
        calculator: false
      }
    })
  })

  async function openMockedPage(urlPath, activeTabUrl, activeTabTitle, viewport) {
    const page = await context.newPage()
    const errors = []
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !/Failed to load resource: net::ERR_/.test(msg.text())) {
        errors.push(`console: ${msg.text()}`)
      }
    })
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
    await page.setViewportSize(viewport)
    await page.addInitScript(({ url, title }) => {
      const mockTab = { id: 777, url, title, active: true, windowId: 1 }
      const origQuery = chrome.tabs.query.bind(chrome.tabs)
      chrome.tabs.query = (queryInfo, callback) => {
        if (queryInfo && queryInfo.active) {
          if (typeof callback === 'function') {
            callback([mockTab])
            return
          }
          return Promise.resolve([mockTab])
        }
        return origQuery(queryInfo, callback)
      }
    }, { url: activeTabUrl, title: activeTabTitle })
    await page.goto(`chrome-extension://${extensionId}/${urlPath}`, { waitUntil: 'domcontentloaded' })
    await page.locator('#content .t-skel[data-state="ready"]').waitFor({ timeout: 10_000 })
    return { page, errors }
  }

  // Scenario 1: 800px Popup tracking-free canonical dedup + same-domain pill + read-later toggle & Alt+S / Alt+L
  const trackedPopup = await openMockedPage(
    'src/popup/popup.html',
    'https://qa-target8.test/post?id=1&utm_source=twitter&fbclid=xyz999',
    'Canonical Article 1 (Tracked)',
    { width: 800, height: 640 }
  )
  const page1 = trackedPopup.page
  const editBtn = page1.locator('[data-current-page-action="edit"]')
  await editBtn.waitFor({ state: 'visible', timeout: 8_000 })
  assert.equal(await page1.locator('[data-current-page-action="save"]').count(), 0, 'Tracking-param URL must dedup against clean saved bookmark')
  const statusText = await page1.locator('.popup-page-content').innerText()
  assert.ok(statusText.includes('已保存到') && statusText.includes('已去追踪'), `Expected de-tracked saved status, got: ${statusText}`)

  const sitePill = page1.locator('[data-current-page-action="filter-site"]')
  await sitePill.waitFor({ state: 'visible', timeout: 5_000 })
  assert.ok((await sitePill.innerText()).includes('同站 2'), 'Same-domain pill must show count 2')
  assert.equal(await sitePill.getAttribute('aria-pressed'), 'false')

  // Click same-domain pill -> site:qa-target8.test filter active. While a filter applies, the island
  // trades the current page for the filter, so the pill turns into the removable site filter.
  await sitePill.click()
  await page1.waitForFunction(() => document.getElementById('search-input')?.value === 'site:qa-target8.test', undefined, { timeout: 5_000 })
  await page1.locator('#popup-activity #search-chips [data-search-chip-kind="site"]').waitFor({ state: 'visible', timeout: 5_000 })
  await sitePill.waitFor({ state: 'detached', timeout: 5_000 })
  await page1.waitForFunction(
    () => {
      const text = document.getElementById('content')?.innerText || ''
      return text.includes('Canonical Article 1') && text.includes('Second Same Site Guide') && !text.includes('Unrelated Domain Bookmark')
    },
    undefined,
    { timeout: 5_000 }
  )

  // Alt+S toggles same-domain filter off cleanly and brings the current page back
  await page1.keyboard.press('Alt+s')
  await page1.waitForFunction(() => document.getElementById('search-input')?.value === '', undefined, { timeout: 5_000 })
  await sitePill.waitFor({ state: 'visible', timeout: 5_000 })
  assert.equal(await sitePill.getAttribute('aria-pressed'), 'false')
  assert.deepEqual(trackedPopup.errors, [])
  await page1.close()

  // Scenario 2: Distinct business query param (?id=2) must NOT falsely dedup + one-click Read-Later & New Tab live sync + 0px reflow
  const distinctPopup = await openMockedPage(
    'src/popup/popup.html',
    'https://qa-target8.test/post?id=2&utm_campaign=launch',
    'Distinct Business Param Article 2',
    { width: 800, height: 640 }
  )
  const page2 = distinctPopup.page
  await page2.locator('[data-current-page-action="save"]').waitFor({ state: 'visible', timeout: 8_000 })
  assert.equal(await page2.locator('[data-current-page-action="edit"]').count(), 0, 'Distinct business param ?id=2 must stay unbookmarked')

  const readLaterBtn = page2.locator('[data-current-page-action="toggle-read-later"]')
  await readLaterBtn.waitFor({ state: 'visible', timeout: 5_000 })
  assert.equal(await readLaterBtn.getAttribute('aria-pressed'), 'false')

  const heightBefore = await page2.evaluate(() => Math.round(document.querySelector('.popup-page-reveal')?.getBoundingClientRect().height || 0))
  await readLaterBtn.click()
  await page2.waitForFunction(() => document.querySelector('[data-current-page-action="toggle-read-later"]')?.getAttribute('aria-pressed') === 'true', undefined, { timeout: 5_000 })
  const heightAfter = await page2.evaluate(() => Math.round(document.querySelector('.popup-page-reveal')?.getBoundingClientRect().height || 0))
  assert.equal(heightAfter, heightBefore, `Read-later toggle must cause 0px height reflow: ${heightBefore} -> ${heightAfter}`)

  // Verify stored Read-Later entry has clean URL without utm_campaign
  const storedItems = await worker.evaluate(async () => {
    const res = await chrome.storage.local.get('curatorBookmarkReadLaterQueue')
    return res.curatorBookmarkReadLaterQueue?.items || []
  })
  assert.equal(storedItems.length, 1)
  assert.equal(storedItems[0].url, 'https://qa-target8.test/post?id=2', 'Read-later enqueue must strip tracking query params')

  // Verify live sync in New Tab Bookmark Inbox Read-Later tab
  const newtabPage = await context.newPage()
  await newtabPage.setViewportSize({ width: 1440, height: 900 })
  await newtabPage.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await newtabPage.locator('#newtab-inbox-trigger').waitFor({ state: 'visible', timeout: 10_000 })
  await newtabPage.locator('#newtab-inbox-trigger').click()
  await newtabPage.locator('#newtab-inbox-tab-read-later').waitFor({ state: 'visible', timeout: 10_000 })
  await newtabPage.locator('#newtab-inbox-tab-read-later').click()
  await newtabPage.locator('#newtab-inbox-popover', { hasText: 'Distinct Business Param Article 2' }).waitFor({ state: 'visible', timeout: 5_000 })
  await newtabPage.close()

  // External removal in storage flips Popup button reactively back to aria-pressed="false"
  await worker.evaluate(async () => {
    await chrome.storage.local.set({
      curatorBookmarkReadLaterQueue: { version: 1, items: [], updatedAt: Date.now() }
    })
  })
  await page2.waitForFunction(() => document.querySelector('[data-current-page-action="toggle-read-later"]')?.getAttribute('aria-pressed') === 'false', undefined, { timeout: 5_000 })

  // Alt+L toggles read-later on & off via keyboard
  await page2.keyboard.press('Alt+l')
  await page2.waitForFunction(() => document.querySelector('[data-current-page-action="toggle-read-later"]')?.getAttribute('aria-pressed') === 'true', undefined, { timeout: 5_000 })
  await page2.keyboard.press('Alt+l')
  await page2.waitForFunction(() => document.querySelector('[data-current-page-action="toggle-read-later"]')?.getAttribute('aria-pressed') === 'false', undefined, { timeout: 5_000 })
  assert.deepEqual(distinctPopup.errors, [])
  await page2.close()

  // Scenario 3: 380px narrow Popup & 390px Sidepanel layout audit (0px overflow, aligned controls)
  for (const [label, urlPath, width] of [
    ['Popup 800px', 'src/popup/popup.html', 800],
    ['Sidepanel 390px', 'src/sidepanel/sidepanel.html', 390],
    ['Sidepanel 360px', 'src/sidepanel/sidepanel.html', 360]
  ]) {
    const narrow = await openMockedPage(
      urlPath,
      'https://qa-target8.test/post?id=1&utm_source=narrow',
      'Very Long Technical Documentation Title For Narrow Container Check',
      { width, height: 700 }
    )
    const p = narrow.page
    await p.locator('[data-current-page-action="filter-site"]').waitFor({ state: 'visible', timeout: 8_000 })
    await p.locator('[data-current-page-action="toggle-read-later"]').waitFor({ state: 'visible', timeout: 5_000 })
    const audit = await p.evaluate(() => {
      const pill = document.querySelector('[data-current-page-action="filter-site"]')?.getBoundingClientRect()
      const clock = document.querySelector('[data-current-page-action="toggle-read-later"]')?.getBoundingClientRect()
      const toolbar = document.querySelector('.popup-page-actions > [role="toolbar"]')?.getBoundingClientRect()
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
        pillInView: Boolean(pill && pill.right <= window.innerWidth + 1 && pill.height <= 22),
        clockInView: Boolean(clock && clock.right <= window.innerWidth + 1 && Math.abs(clock.height - 28) <= 2),
        sameActionLine: Boolean(clock && toolbar && Math.abs(clock.top - toolbar.top) <= 2)
      }
    })
    assert.equal(audit.overflowX, false, `${label} must have 0px horizontal overflow: ${JSON.stringify(audit)}`)
    assert.equal(audit.pillInView, true, `${label} same-domain pill must fit cleanly: ${JSON.stringify(audit)}`)
    assert.equal(audit.clockInView, true, `${label} read-later button must fit cleanly: ${JSON.stringify(audit)}`)
    assert.equal(audit.sameActionLine, true, `${label} read-later button must align on the same line as toolbar: ${JSON.stringify(audit)}`)
    assert.deepEqual(narrow.errors, [])
    await p.close()
  }

  console.log('Current page smart capture bar upgrade browser tests passed.')
} finally {
  if (context) await context.close()
  await rm(profilePath, { recursive: true, force: true })
}
