import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'

const extensionPath = path.resolve('dist')
const tmpRoot = path.resolve('.tmp-test')
await mkdir(tmpRoot, { recursive: true })
const profilePath = await mkdtemp(path.join(tmpRoot, 'open-tabs-workspace-'))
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
    const folder = await chrome.bookmarks.create({ parentId: bar.id, title: '技术文档' })
    const subFolder = await chrome.bookmarks.create({ parentId: folder.id, title: '前端子集' })
    await chrome.bookmarks.create({
      parentId: folder.id,
      title: 'React Learn',
      url: 'https://react.dev/learn'
    })
    await chrome.bookmarks.create({
      parentId: subFolder.id,
      title: 'MDN Docs',
      url: 'https://developer.mozilla.org/'
    })
    await chrome.storage.local.set({
      curatorBookmarkOnboardingState: { completed: true },
      curatorBookmarkNewTabBackgroundSettings: { type: 'color', color: '#101013', maskEnabled: false }
    })
    return { folderId: folder.id }
  })

  const errors = []
  const attach = (p, label) => {
    p.on('console', (msg) => {
      if (msg.type() === 'error' && !/Failed to load resource: net::ERR_/.test(msg.text())) {
        errors.push(`${label} console: ${msg.text()}`)
      }
    })
    p.on('pageerror', (err) => errors.push(`${label} pageerror: ${err.message}`))
  }

  // 1. Real ungranted optional tabs permission state in Popup & New Tab (also verify opaque overlay and zero skeleton flash)
  const popupUnperm = await context.newPage()
  attach(popupUnperm, 'popup-unperm')
  await popupUnperm.setViewportSize({ width: 800, height: 640 })
  await popupUnperm.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, { waitUntil: 'domcontentloaded' })
  await popupUnperm.locator('#search-input').waitFor({ state: 'visible', timeout: 10_000 })
  await popupUnperm.keyboard.press('Alt+o')
  await popupUnperm.locator('#popup-open-tabs-panel').waitFor({ state: 'visible', timeout: 5_000 })
  const unpermSurfaceCheck = await popupUnperm.evaluate(() => {
    const layer = document.querySelector('.popup-overlay-layer')
    const panel = document.getElementById('popup-open-tabs-panel')
    return {
      layerBg: layer ? getComputedStyle(layer).backgroundColor : '',
      panelBg: panel ? getComputedStyle(panel).backgroundColor : '',
      skeletonCount: panel ? panel.querySelectorAll('.curator-skeleton-shimmer, [role="status"]').length : -1
    }
  })
  assert.notEqual(unpermSurfaceCheck.layerBg, 'rgba(0, 0, 0, 0)', 'Overlay layer must paint an opaque surface')
  assert.equal(unpermSurfaceCheck.panelBg, unpermSurfaceCheck.layerBg, 'Panel surface must match overlay layer')
  assert.equal(unpermSurfaceCheck.skeletonCount, 0, 'Open Tabs panel must not render a loading skeleton')
  await popupUnperm.locator('#popup-open-tabs-grant-btn').waitFor({ state: 'visible', timeout: 5_000 })
  await popupUnperm.keyboard.press('Escape')
  await popupUnperm.locator('#popup-open-tabs-panel').waitFor({ state: 'hidden', timeout: 3_000 })
  await popupUnperm.close()

  const newtabUnperm = await context.newPage()
  attach(newtabUnperm, 'newtab-unperm')
  await newtabUnperm.setViewportSize({ width: 1440, height: 900 })
  await newtabUnperm.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await newtabUnperm.locator('.newtab-search-input').waitFor({ state: 'visible', timeout: 10_000 })
  await newtabUnperm.keyboard.press('Alt+o')
  await newtabUnperm.locator('#newtab-open-tabs-lens').waitFor({ state: 'visible', timeout: 5_000 })
  await newtabUnperm.locator('#newtab-open-tabs-grant-btn').waitFor({ state: 'visible', timeout: 5_000 })
  await newtabUnperm.keyboard.press('Escape')
  await newtabUnperm.locator('#newtab-open-tabs-lens').waitFor({ state: 'hidden', timeout: 3_000 })
  await newtabUnperm.close()

  // Helper to install granted tabs API shim on test pages while preserving REAL chrome.bookmarks & chrome.storage
  const installTabsShim = async (page) => {
    await page.addInitScript(() => {
      const mockTabs = [
        { id: 501, windowId: 7, title: 'React Learn Docs', url: 'https://react.dev/learn?utm_source=nav&fbclid=abc', active: true, pinned: false },
        { id: 502, windowId: 7, title: 'Linear Changelog', url: 'https://linear.app/changelog', active: false, pinned: false },
        { id: 503, windowId: 7, title: 'Raycast Blog', url: 'https://raycast.com/blog', active: false, pinned: false },
        { id: 504, windowId: 7, title: 'Extensions', url: 'chrome://extensions', active: false, pinned: false }
      ]
      window.__tabActions = { activated: [], removed: [] }
      if (typeof chrome !== 'undefined' && chrome.permissions) {
        const origContains = chrome.permissions.contains.bind(chrome.permissions)
        chrome.permissions.contains = (perms, cb) => {
          if (Array.isArray(perms?.permissions) && perms.permissions.includes('tabs')) {
            if (cb) { cb(true); return }
            return Promise.resolve(true)
          }
          return origContains(perms, cb)
        }
      }
      if (typeof chrome !== 'undefined' && chrome.tabs) {
        chrome.tabs.query = (queryInfo, cb) => {
          const list = [...mockTabs]
          if (cb) { cb(list); return }
          return Promise.resolve(list)
        }
        chrome.tabs.update = (tabId, props) => {
          window.__tabActions.activated.push({ tabId, props })
          return Promise.resolve({ id: tabId })
        }
        chrome.tabs.remove = (ids) => {
          const list = Array.isArray(ids) ? ids : [ids]
          window.__tabActions.removed.push(...list)
          for (const id of list) {
            const idx = mockTabs.findIndex((t) => t.id === id)
            if (idx >= 0) mockTabs.splice(idx, 1)
          }
          return Promise.resolve()
        }
      }
      if (typeof chrome !== 'undefined' && chrome.windows) {
        chrome.windows.update = () => Promise.resolve({})
      }
    })
  }

  // 2. Popup (800px) & Sidepanel (390px/360px): canonical badge, filter+Enter switch, selective archive + close
  const popup = await context.newPage()
  attach(popup, 'popup-granted')
  await installTabsShim(popup)
  await popup.setViewportSize({ width: 800, height: 640 })
  await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, { waitUntil: 'domcontentloaded' })
  await popup.locator('#popup-open-tabs-toggle').waitFor({ state: 'visible', timeout: 10_000 })
  // Wait briefly for post-paint open-tabs warmup, then verify zero-skeleton instant first frame on click
  await popup.waitForTimeout(120)
  await popup.evaluate(() => {
    window.__sawOpenTabsSkeleton = false
    const observer = new MutationObserver(() => {
      const stage = document.querySelector('.popup-overlay-stage')
      if (stage?.querySelector('.curator-skeleton-shimmer, [role="status"][aria-label*="标签页"]')) {
        window.__sawOpenTabsSkeleton = true
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
    window.__stopOpenTabsSkeletonObserver = () => observer.disconnect()
  })
  await popup.locator('#popup-open-tabs-toggle').click()
  const firstFrameRowCount = await popup.evaluate(() => document.querySelectorAll('[data-open-tab-row]').length)
  assert.equal(firstFrameRowCount, 3, 'Pre-warmed Open Tabs panel must render all 3 rows on the very first click frame')
  await popup.locator('[data-open-tab-row="501"]').waitFor({ state: 'visible', timeout: 5_000 })
  const sawSkeleton = await popup.evaluate(() => {
    window.__stopOpenTabsSkeletonObserver?.()
    return window.__sawOpenTabsSkeleton
  })
  assert.equal(sawSkeleton, false, 'Open Tabs panel must never flash a loading skeleton')

  // Internal chrome://extensions tab filtered out -> exactly 3 saveable tabs
  assert.equal(await popup.locator('[data-open-tab-row]').count(), 3, 'Must list 3 saveable HTTP(S) tabs')
  // Tracking-stripped canonical match marks tab 501 as 已收藏
  assert.equal(await popup.locator('[data-open-tab-row="501"] [data-open-tab-bookmarked="true"]').count(), 1)
  assert.equal(await popup.locator('[data-open-tab-row="502"] [data-open-tab-bookmarked="true"]').count(), 0)

  // Filter narrows rows cleanly
  await popup.locator('#popup-open-tabs-filter').fill('raycast')
  assert.equal(await popup.locator('[data-open-tab-row]').count(), 1)

  // Ctrl+K closes open tabs panel and focuses main search input
  await popup.keyboard.press('Control+k')
  await popup.locator('#popup-open-tabs-panel').waitFor({ state: 'hidden', timeout: 3_000 })
  assert.equal(await popup.evaluate(() => document.activeElement?.id), 'search-input', 'Ctrl+K must focus main #search-input')

  // Clearing an existing #search-input query via #clear-search while panel is open must dismiss panel
  await popup.locator('#search-input').fill('react')
  await popup.locator('#popup-open-tabs-toggle').click()
  await popup.locator('#popup-open-tabs-panel').waitFor({ state: 'visible', timeout: 5_000 })
  await popup.locator('#clear-search').click()
  await popup.locator('#popup-open-tabs-panel').waitFor({ state: 'hidden', timeout: 3_000 })
  assert.equal(await popup.locator('#search-input').inputValue(), '', '#clear-search must empty search query')

  // Re-open panel, select 502 & 503, verify nested folder tree collapse/expand + zero-depth search, then archive to 技术文档
  await popup.locator('#popup-open-tabs-toggle').click()
  await popup.locator('[data-open-tab-row="501"]').waitFor({ state: 'visible', timeout: 5_000 })
  await popup.locator('[data-open-tab-select="502"]').click()
  await popup.locator('[data-open-tab-select="503"]').click()
  await popup.locator('#popup-open-tabs-close-toggle').click()
  await popup.locator('#popup-open-tabs-archive-trigger').click()
  await popup.locator('#popup-open-tabs-folder-popover', { hasText: '前端子集' }).waitFor({ state: 'visible', timeout: 5_000 })
  await popup.locator('#popup-open-tabs-folder-popover button[aria-label="收起 技术文档"]').click()
  await popup.locator('#popup-open-tabs-folder-popover button', { hasText: '前端子集' }).waitFor({ state: 'hidden', timeout: 3_000 })
  await popup.locator('#popup-open-tabs-folder-popover input[aria-label="搜索目标文件夹"]').fill('前端子集')
  const matchedChild = popup.locator('#popup-open-tabs-folder-popover button', { hasText: '前端子集' }).first()
  await matchedChild.waitFor({ state: 'visible', timeout: 3_000 })
  const searchPadding = await matchedChild.evaluate((el) => el.style.paddingLeft)
  assert.equal(searchPadding, '8px', 'Filtered nested folder must flatten depth to 0')
  await popup.locator('#popup-open-tabs-folder-popover input[aria-label="搜索目标文件夹"]').fill('')
  await popup.locator('#popup-open-tabs-folder-popover button[aria-label="展开 技术文档"]').click()
  await popup.locator('#popup-open-tabs-folder-popover button', { hasText: '前端子集' }).waitFor({ state: 'visible', timeout: 3_000 })
  await popup.locator('#popup-open-tabs-folder-popover button', { hasText: '技术文档' }).first().click()
  await popup.waitForFunction(() => document.querySelectorAll('[data-open-tab-row]').length === 1, undefined, { timeout: 5_000 })

  const removedIds = await popup.evaluate(() => window.__tabActions.removed)
  assert.deepEqual(removedIds, [502, 503], 'Only the 2 archived tabs must be closed')
  const archivedChildren = await worker.evaluate(async (folderId) => {
    const children = await chrome.bookmarks.getChildren(folderId)
    return children.map((c) => c.url)
  }, seeded.folderId)
  assert.ok(archivedChildren.includes('https://linear.app/changelog') && archivedChildren.includes('https://raycast.com/blog'))
  await popup.close()

  // Sidepanel 390px & 360px 0px overflow audit
  const sp = await context.newPage()
  attach(sp, 'sidepanel')
  await installTabsShim(sp)
  await sp.setViewportSize({ width: 390, height: 820 })
  await sp.goto(`chrome-extension://${extensionId}/src/sidepanel/sidepanel.html`, { waitUntil: 'domcontentloaded' })
  await sp.locator('#popup-open-tabs-toggle').waitFor({ state: 'visible', timeout: 10_000 })
  await sp.locator('#popup-open-tabs-toggle').click()
  await sp.locator('[data-open-tab-row="501"]').waitFor({ state: 'visible', timeout: 5_000 })
  await sp.locator('#popup-open-tabs-filter').fill('raycast')
  await sp.keyboard.press('Enter')
  await sp.waitForTimeout(100)
  const spActivated = await sp.evaluate(() => window.__tabActions.activated)
  assert.equal(spActivated[0]?.tabId, 503, 'Enter on filtered tab in Sidepanel must activate tab 503')
  await sp.locator('#popup-open-tabs-filter').fill('')
  for (const width of [390, 360]) {
    await sp.setViewportSize({ width, height: 820 })
    await sp.waitForTimeout(80)
    const overflow = await sp.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
    assert.equal(overflow, false, `Sidepanel open tabs panel at ${width}px must have 0px overflow`)
  }
  await sp.close()

  // 3. New Tab /tabs lens & Alt+O (1440px, 768px, 390px)
  const nt = await context.newPage()
  attach(nt, 'newtab-granted')
  await installTabsShim(nt)
  await nt.setViewportSize({ width: 1440, height: 900 })
  await nt.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await nt.locator('.newtab-search-input').waitFor({ state: 'visible', timeout: 10_000 })
  await nt.keyboard.press('Alt+o')
  await nt.locator('#newtab-open-tabs-lens').waitFor({ state: 'visible', timeout: 5_000 })
  await nt.locator('[data-newtab-open-tab="501"]').waitFor({ state: 'visible', timeout: 5_000 })
  assert.equal(await nt.locator('[data-newtab-open-tab]').count(), 3)

  // Type filter after /tabs -> narrows to Linear
  await nt.locator('.newtab-search-input').fill('/tabs linear')
  await nt.waitForFunction(() => document.querySelectorAll('[data-newtab-open-tab]').length === 1, undefined, { timeout: 3_000 })
  // Click Read-Later icon button
  await nt.locator('[data-newtab-open-tab="502"] [data-newtab-open-tab-action="read-later"]').click()
  await nt.waitForTimeout(150)
  const rlStored = await worker.evaluate(async () => {
    const data = await chrome.storage.local.get('curatorBookmarkReadLaterQueue')
    return (data?.curatorBookmarkReadLaterQueue?.items || []).map((i) => i.url)
  })
  assert.ok(rlStored.includes('https://linear.app/changelog'), `Read-later item must persist, got ${JSON.stringify(rlStored)}`)

  // Archive all filtered tabs via header pill -> must refresh bookmarks and immediately flag tab 502 as bookmarked
  await nt.locator('#newtab-open-tabs-archive-all').click()
  await nt.locator('[data-newtab-open-tab="502"] [data-newtab-open-tab-bookmarked="true"]').waitFor({ state: 'visible', timeout: 5_000 })

  // Clear button must immediately exit /tabs lens and Enter must not switch a tab
  await nt.locator('button[aria-label="清空搜索"]').click()
  await nt.locator('#newtab-open-tabs-lens').waitFor({ state: 'hidden', timeout: 3_000 })
  await nt.keyboard.press('Enter')
  await nt.waitForTimeout(100)
  assert.deepEqual(await nt.evaluate(() => window.__tabActions.activated), [], 'Enter after clearing /tabs must not switch tabs')

  // Backspace/empty fill must also exit /tabs lens
  await nt.keyboard.press('Alt+o')
  await nt.locator('#newtab-open-tabs-lens').waitFor({ state: 'visible', timeout: 5_000 })
  await nt.locator('.newtab-search-input').fill('')
  await nt.locator('#newtab-open-tabs-lens').waitFor({ state: 'hidden', timeout: 3_000 })

  // Enabling Privacy Shield while /tabs lens is open must immediately hide open tabs
  await nt.keyboard.press('Alt+o')
  await nt.locator('#newtab-open-tabs-lens').waitFor({ state: 'visible', timeout: 5_000 })
  await nt.evaluate(() => (document.activeElement)?.blur?.())
  await nt.keyboard.press('Alt+p')
  await nt.locator('#newtab-open-tabs-lens').waitFor({ state: 'hidden', timeout: 3_000 })
  // Pressing Alt+O while Privacy Shield is active must keep open tabs hidden
  await nt.keyboard.press('Alt+o')
  await nt.waitForTimeout(100)
  assert.equal(await nt.locator('#newtab-open-tabs-lens').count(), 0, 'Alt+O must not open /tabs under Privacy Shield')
  // Turning Privacy Shield off restores /tabs lens automatically for the existing /tabs query
  await nt.keyboard.press('Alt+p')
  await nt.locator('#newtab-open-tabs-lens').waitFor({ state: 'visible', timeout: 5_000 })

  // Responsive check at 768px & 390px
  for (const width of [768, 390]) {
    await nt.setViewportSize({ width, height: 840 })
    await nt.waitForTimeout(80)
    const overflow = await nt.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
    assert.equal(overflow, false, `New Tab /tabs lens at ${width}px must have 0px overflow`)
  }

  assert.deepEqual(errors, [], `Unexpected console/page errors: ${errors.join('; ')}`)
  console.log('Cross-surface Open Tabs Workspace (/tabs & Alt+O) browser tests passed.')
} finally {
  if (context) await context.close()
  await rm(profilePath, { recursive: true, force: true })
}
