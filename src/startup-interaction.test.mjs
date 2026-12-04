import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'

const extensionPath = path.resolve('dist')
const profilePath = await mkdtemp(path.join(tmpdir(), 'curator-startup-interaction-'))
let context

try {
  context = await chromium.launchPersistentContext(profilePath, {
    channel: 'chromium', headless: true,
    viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
  })
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
  const extensionId = new URL(worker.url()).host
  await worker.evaluate(async () => chrome.storage.local.set({
    curatorBookmarkNewTabBackgroundSettings: { type: 'color', color: '#101013', maskEnabled: false },
    curatorBookmarkNewTabFolderSettings: { selectedFolderIds: ['1'], browseMode: 'expanded' },
    curatorBookmarkOnboardingState: { completed: true }
  }))

  async function openSurface(surface) {
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(({ surface }) => {
      const metric = window.__startup = { treeReads: 0, faviconBuilds: 0, firstFaviconBuilds: null, openedTabs: [] }
      const bookmark = (id, parentId, index) => ({ id: String(id), parentId, index, title: `Bookmark ${id}`, url: `https://example.com/article/${id}` })
      const children = Array.from({ length: 40 }, (_, index) => bookmark(100 + index, '1', index))
      for (let folder = 0; folder < 24; folder++) {
        const id = String(1000 + folder)
        children.push({ id, parentId: '1', title: `Folder ${folder}`, children: Array.from({ length: 64 }, (_, index) => bookmark(10000 + folder * 100 + index, id, index)) })
      }
      const tree = [{ id: '0', title: '', children: [{ id: '1', parentId: '0', title: 'Bookmarks bar', children }, { id: '2', parentId: '0', title: 'Other bookmarks', children: [] }] }]
      const pending = []
      let released = false
      chrome.bookmarks.getTree = callback => {
        metric.treeReads++
        metric.firstTreeRead ??= performance.now()
        return new Promise(resolve => {
          const finish = () => { callback?.(tree); resolve(tree) }
          if (released) queueMicrotask(finish)
          else pending.push(finish)
        })
      }
      window.__releaseStartupTree = () => {
        released = true
        for (const finish of pending.splice(0)) finish()
      }
      const getURL = chrome.runtime.getURL.bind(chrome.runtime)
      chrome.runtime.getURL = resource => {
        if (resource === '/_favicon/') metric.faviconBuilds++
        return getURL(resource)
      }
      chrome.tabs.create = (options, callback) => {
        metric.openedTabs.push(options)
        const tab = { id: 123, ...options }
        callback?.(tab)
        return Promise.resolve(tab)
      }
      window.close = () => { metric.closed = true }
      new MutationObserver(() => {
        if (metric.firstFaviconBuilds === null && document.querySelector('.bookmark-tile')) {
          metric.firstFaviconBuilds = metric.faviconBuilds
        }
        const input = document.getElementById('popup-preboot-search-input')
        if (surface === 'popup' && input && !metric.prebootTyped) {
          metric.prebootTyped = true
          input.value = 'Bookmark 100'
          input.focus()
          input.setSelectionRange(4, 4)
        }
      }).observe(document, { childList: true, subtree: true })
    }, { surface })
    const targetUrl = surface === 'newtab'
      ? 'chrome://newtab/'
      : surface === 'sidepanel'
        ? `chrome-extension://${extensionId}/src/sidepanel/sidepanel.html`
        : `chrome-extension://${extensionId}/src/popup/popup.html`
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.__startup?.treeReads > 0)
    return { page, errors }
  }

  const newtab = await openSurface('newtab')
  await newtab.page.waitForFunction(() => performance.getEntriesByName('newtab.domContentLoaded').length > 0)
  assert.equal(await newtab.page.evaluate(() => window.__startup.treeReads), 1)
  assert.ok(await newtab.page.evaluate(() => window.__startup.firstTreeRead < performance.getEntriesByName('newtab.domContentLoaded')[0].startTime), 'Newtab must start its browser read before the React entry executes.')
  await newtab.page.evaluate(() => window.__releaseStartupTree())
  await newtab.page.locator('.bookmark-tile').first().waitFor()
  const newtabInitial = await newtab.page.evaluate(() => window.__startup)
  assert.equal(newtabInitial.treeReads, 1, 'Newtab must consume the preboot request without a duplicate read.')
  assert.ok(newtabInitial.firstFaviconBuilds <= 100, `Only the initial visible batch needs favicon URLs: ${JSON.stringify(newtabInitial)}`)
  await newtab.page.waitForTimeout(700)
  assert.equal(await newtab.page.locator('#newtab-settings-drawer').count(), 0, 'The unused settings drawer must remain unmounted after idle startup.')

  // This opens settings through the controller, without clicking the trigger
  // that requests the lazy host. It protects against a readiness deadlock.
  const search = newtab.page.locator('.newtab-search-input')
  await search.fill('/settings')
  await newtab.page.locator('.newtab-search-suggestion').filter({ hasText: '打开设置' }).click()
  await newtab.page.locator('#newtab-settings-drawer .settings-drawer-panel').waitFor({ state: 'visible' })
  await newtab.page.keyboard.press('Escape')
  await newtab.page.getByRole('button', { name: '打开设置', exact: true }).waitFor({ state: 'visible' })
  await newtab.page.getByRole('button', { name: '打开设置', exact: true }).click()
  await newtab.page.locator('#newtab-settings-drawer .settings-drawer-panel').waitFor({ state: 'visible' })
  assert.deepEqual(newtab.errors, [])
  await newtab.page.close()

  const popup = await openSurface('popup')
  const input = popup.page.locator('#search-input')
  await input.waitFor({ state: 'visible' })
  assert.equal(await input.inputValue(), 'Bookmark 100', 'React must adopt text entered in the classic preboot input.')
  assert.deepEqual(await input.evaluate(element => [element.selectionStart, element.selectionEnd]), [4, 4], 'Adoption must preserve the text cursor.')
  assert.equal(await popup.page.evaluate(() => document.activeElement?.id), 'search-input', 'The visible popup must retain keyboard focus while bookmark data is still loading.')
  assert.equal(await popup.page.evaluate(() => window.__startup.treeReads), 1)
  assert.ok(await popup.page.evaluate(() => window.__startup.firstTreeRead < performance.getEntriesByName('popup.domContentLoaded')[0].startTime), 'Popup must start its browser read before controller initialization.')

  // Actual input and caret edits work while the bookmark RPC is still pending.
  await popup.page.keyboard.press('End')
  await popup.page.keyboard.type('01234')
  assert.equal(await input.inputValue(), 'Bookmark 10001234', 'A burst of typing must not lose characters while the popup is opening.')
  for (let index = 0; index < 4; index++) await popup.page.keyboard.press('Backspace')
  assert.equal(await input.inputValue(), 'Bookmark 1000')
  await popup.page.evaluate(() => window.__releaseStartupTree())
  await popup.page.locator('#content .t-skel[data-state="ready"]').waitFor()
  await popup.page.waitForFunction(() => document.querySelector('#content')?.textContent.includes('Bookmark 10000'))
  assert.equal(await input.inputValue(), 'Bookmark 1000', 'Hydration must retain edits made while data was loading.')
  assert.equal(await popup.page.evaluate(() => window.__startup.treeReads), 1)
  await input.press('ArrowDown')
  await input.press('Enter')
  await popup.page.waitForFunction(() => window.__startup.openedTabs.length > 0)
  assert.match((await popup.page.evaluate(() => window.__startup.openedTabs))[0].url, /^https:\/\/example\.com\/article\/1000\d$/)
  assert.deepEqual(popup.errors, [])
  await popup.page.close()

  // Seed pending inbox items (2 live + 1 orphan) + enable Digest widget on New Tab:
  // verify single treeReads === 1 across New Tab, Sidepanel, and Popup plus topbar focus loop.
  const seededNow = Date.now()
  await worker.evaluate(async (now) => chrome.storage.local.set({
    curatorBookmarkNewTabModuleSettings: {
      clock: false,
      spaces: false,
      focus: false,
      notes: false,
      weather: false,
      countdown: false,
      digest: true,
      rss: false,
      reminders: false,
      quote: false,
      calculator: false
    },
    curatorBookmarkInboxState: {
      version: 1,
      folderId: '1',
      items: [
        {
          captureId: 'cap-live-1',
          bookmarkId: '100',
          url: 'https://example.com/article/100',
          title: 'Bookmark 100',
          inboxFolderId: '1',
          originalParentId: '1',
          status: 'needs-review',
          recommendedFolderId: '1000',
          recommendedFolderPath: 'Folder 0',
          createdAt: now - 1000,
          updatedAt: now
        },
        {
          captureId: 'cap-live-2',
          bookmarkId: '101',
          url: 'https://example.com/article/101',
          title: 'Bookmark 101',
          inboxFolderId: '1',
          originalParentId: '1',
          status: 'captured',
          createdAt: now - 2000,
          updatedAt: now - 500
        },
        {
          captureId: 'cap-orphan',
          bookmarkId: '999999',
          url: 'https://example.com/article/orphan',
          title: 'Orphan Bookmark',
          inboxFolderId: '1',
          originalParentId: '1',
          status: 'needs-review',
          createdAt: now - 3000,
          updatedAt: now - 1000
        }
      ],
      lastUndoMove: null
    }
  }), seededNow)

  const newtabInbox = await openSurface('newtab')
  await newtabInbox.page.evaluate(() => window.__releaseStartupTree())
  await newtabInbox.page.locator('#newtab-inbox-trigger').waitFor({ state: 'visible', timeout: 10_000 })
  await newtabInbox.page.locator('#newtab-inbox-trigger').click()
  await newtabInbox.page.locator('#newtab-inbox-popover').waitFor({ state: 'visible', timeout: 10_000 })
  await newtabInbox.page.waitForTimeout(300)
  assert.equal(await newtabInbox.page.evaluate(() => window.__startup.treeReads), 1, 'New Tab with Bookmark Inbox + pending inbox items must keep treeReads === 1')
  assert.deepEqual(newtabInbox.errors, [])
  await newtabInbox.page.close()

  const sidepanelInbox = await openSurface('sidepanel')
  assert.equal(await sidepanelInbox.page.evaluate(() => window.__startup.treeReads), 1, 'Sidepanel with pending inbox must keep treeReads === 1 before tree release')
  await sidepanelInbox.page.evaluate(() => window.__releaseStartupTree())
  await sidepanelInbox.page.locator('#content .t-skel[data-state="ready"]').waitFor()
  await sidepanelInbox.page.waitForFunction(() => (document.getElementById('popup-inbox-toggle')?.innerText || '').includes('2'), undefined, { timeout: 5_000 })
  assert.equal(await sidepanelInbox.page.evaluate(() => window.__startup.treeReads), 1, 'Sidepanel with pending inbox must keep treeReads === 1 after hydration')
  assert.deepEqual(sidepanelInbox.errors, [])
  await sidepanelInbox.page.close()

  const popupInbox = await openSurface('popup')
  assert.equal(await popupInbox.page.evaluate(() => window.__startup.treeReads), 1, 'Popup with pending inbox must keep treeReads === 1 before tree release')
  await popupInbox.page.evaluate(() => window.__releaseStartupTree())
  await popupInbox.page.locator('#content .t-skel[data-state="ready"]').waitFor()
  await popupInbox.page.waitForFunction(() => (document.getElementById('popup-inbox-toggle')?.innerText || '').includes('2'), undefined, { timeout: 5_000 })
  assert.equal(await popupInbox.page.evaluate(() => window.__startup.treeReads), 1, 'Popup with pending inbox must keep treeReads === 1 after hydration')

  // Topbar focus loop: Alt+B -> Row 1 -> m (move folder picker, still treeReads === 1) -> Esc -> ArrowUp (#search-input) -> ArrowDown (Row 1) -> ArrowUp -> Esc (keep #search-input focus) -> Alt+B -> ArrowUp -> type (auto-close) -> Alt+B toggle restore
  const inboxSearchInput = popupInbox.page.locator('#search-input')
  await inboxSearchInput.fill('')
  await inboxSearchInput.focus()
  await popupInbox.page.keyboard.press('Alt+b')
  const triage = popupInbox.page.locator('#popup-inbox-triage')
  await triage.waitFor({ state: 'visible', timeout: 5_000 })
  await popupInbox.page.waitForFunction(() => document.activeElement?.getAttribute('data-popup-inbox-row') === '100', undefined, { timeout: 5_000 })

  // Opening move folder popover reuses host selectableFolders without extra getTree()
  await popupInbox.page.keyboard.press('m')
  await popupInbox.page.locator('input[aria-label="搜索目标目录"]').waitFor({ state: 'visible', timeout: 5_000 })
  assert.equal(await popupInbox.page.evaluate(() => window.__startup.treeReads), 1, 'Opening inbox move-folder popover must reuse host folders with zero extra treeReads')
  await popupInbox.page.keyboard.press('Escape')
  await popupInbox.page.locator('input[aria-label="搜索目标目录"]').waitFor({ state: 'hidden', timeout: 5_000 })

  // ArrowUp on first triage row -> jumps to #search-input without closing triage; ArrowDown returns to Row 1
  await popupInbox.page.locator('[data-popup-inbox-row="100"]').focus()
  await popupInbox.page.keyboard.press('ArrowUp')
  await popupInbox.page.waitForFunction(() => document.activeElement?.id === 'search-input', undefined, { timeout: 3_000 })
  assert.equal(await triage.isVisible(), true, 'ArrowUp from row 1 to #search-input must keep triage visible')
  await popupInbox.page.keyboard.press('ArrowDown')
  await popupInbox.page.waitForFunction(() => document.activeElement?.getAttribute('data-popup-inbox-row') === '100', undefined, { timeout: 3_000 })

  // Escape from #search-input closes ONLY triage and retains focus on #search-input
  await popupInbox.page.keyboard.press('ArrowUp')
  await popupInbox.page.waitForFunction(() => document.activeElement?.id === 'search-input', undefined, { timeout: 3_000 })
  await popupInbox.page.keyboard.press('Escape')
  await triage.waitFor({ state: 'hidden', timeout: 3_000 })
  assert.equal(await popupInbox.page.evaluate(() => document.activeElement?.id), 'search-input', 'Escape on #search-input while triage is open must preserve #search-input focus')

  // Alt+B reopens; typing in #search-input auto-closes triage and surfaces search results
  await popupInbox.page.keyboard.press('Alt+b')
  await triage.waitFor({ state: 'visible', timeout: 3_000 })
  await popupInbox.page.waitForFunction(() => document.activeElement?.getAttribute('data-popup-inbox-row') === '100', undefined, { timeout: 3_000 })
  await popupInbox.page.keyboard.press('ArrowUp')
  await popupInbox.page.keyboard.type('Bookmark 100')
  await triage.waitFor({ state: 'hidden', timeout: 3_000 })
  await inboxSearchInput.fill('')

  // Alt+B open then Alt+B close restores focus to #popup-inbox-toggle
  await popupInbox.page.keyboard.press('Alt+b')
  await triage.waitFor({ state: 'visible', timeout: 3_000 })
  await popupInbox.page.keyboard.press('Alt+b')
  await triage.waitFor({ state: 'hidden', timeout: 3_000 })
  await popupInbox.page.waitForFunction(() => document.activeElement?.id === 'popup-inbox-toggle', undefined, { timeout: 3_000 })
  assert.equal(await popupInbox.page.evaluate(() => window.__startup.treeReads), 1)
  assert.deepEqual(popupInbox.errors, [])
  await popupInbox.page.close()
  console.log('Startup browser interactions passed: single treeReads === 1 across Popup/Sidepanel/New Tab with pending inbox, lazy favicons/settings, preboot caret, and topbar inbox focus loop.')
} finally {
  await context?.close()
  if (path.dirname(profilePath) === path.resolve(tmpdir()) && path.basename(profilePath).startsWith('curator-startup-interaction-')) {
    await rm(profilePath, { recursive: true, force: true })
  }
}
