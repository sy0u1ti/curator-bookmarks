import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'

const extensionPath = path.resolve('dist')
const profilePath = await mkdtemp(path.join(tmpdir(), 'curator-source-rail-'))
let context

try {
  context = await chromium.launchPersistentContext(profilePath, {
    channel: 'chromium',
    headless: true,
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`
    ]
  })
  let [worker] = context.serviceWorkers()
  if (!worker) worker = await context.waitForEvent('serviceworker', { timeout: 10_000 })

  const seeded = await worker.evaluate(async () => {
    const tree = await chrome.bookmarks.getTree()
    const bar = tree[0]?.children?.[0]
    const fWork = await chrome.bookmarks.create({ parentId: bar.id, title: '工作台' })
    const fDocs = await chrome.bookmarks.create({ parentId: bar.id, title: '学习文档' })
    const fDesign = await chrome.bookmarks.create({ parentId: bar.id, title: '设计灵感' })
    const fExtra1 = await chrome.bookmarks.create({ parentId: bar.id, title: '工具仓库合集' })
    const fExtra2 = await chrome.bookmarks.create({ parentId: bar.id, title: '架构参考资料' })
    const bWork1 = await chrome.bookmarks.create({ parentId: fWork.id, title: 'Work Alpha', url: 'https://work-alpha.example.com/' })
    const bWork2 = await chrome.bookmarks.create({ parentId: fWork.id, title: 'Work Beta', url: 'https://work-beta.example.com/' })
    const bDocs1 = await chrome.bookmarks.create({ parentId: fDocs.id, title: 'Docs Prime', url: 'https://docs-prime.example.com/' })
    const bDesign1 = await chrome.bookmarks.create({ parentId: fDesign.id, title: 'Design Spec', url: 'https://design-spec.example.com/' })
    await chrome.bookmarks.create({ parentId: fExtra1.id, title: 'Tools Hub', url: 'https://tools-hub.example.com/' })
    await chrome.bookmarks.create({ parentId: fExtra2.id, title: 'Arch Notes', url: 'https://arch-notes.example.com/' })
    await chrome.storage.local.set({
      curatorBookmarkOnboardingState: { completed: true },
      curatorBookmarkNewTabBackgroundSettings: { type: 'color', color: '#101013', maskEnabled: false },
      curatorBookmarkNewTabGeneralSettings: { showSourceNavigation: true, openInNewTab: true },
      curatorBookmarkNewTabSearchSettings: { openInNewTab: true },
      curatorBookmarkNewTabFolderSettings: {
        browseMode: 'expanded',
        selectedFolderIds: [fWork.id, fDocs.id, fDesign.id, fExtra1.id, fExtra2.id],
        folderOrderIds: [fWork.id, fDocs.id, fDesign.id, fExtra1.id, fExtra2.id],
        hideFolderNames: false
      }
    })
    return { fWork, fDocs, fDesign, fExtra1, fExtra2, bWork1, bWork2, bDocs1, bDesign1 }
  })

  const errors = []
  const nt = await context.newPage()
  nt.on('console', (msg) => {
    if (msg.type() === 'error' && !/Failed to load resource: net::ERR_/.test(msg.text())) {
      errors.push(`newtab console: ${msg.text()}`)
    }
  })
  nt.on('pageerror', (err) => errors.push(`newtab pageerror: ${err.message}`))

  await nt.setViewportSize({ width: 1440, height: 900 })
  await nt.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  const tablist = nt.locator('[role="tablist"][aria-label="来源目录筛选"]')
  await tablist.waitFor({ state: 'visible', timeout: 10_000 })

  // 1. Single-row 32px capsule rail + sliding indicator + total count
  const initialRail = await nt.evaluate(() => {
    const list = document.querySelector('[role="tablist"][aria-label="来源目录筛选"]')
    const indicator = list?.querySelector('[data-source-filter-indicator="true"]')
    const allTab = list?.querySelector('[data-source-filter-id="all"]')
    const sections = document.querySelectorAll('.bookmark-folder-section')
    return {
      railHeight: list ? Math.round(list.getBoundingClientRect().height) : 0,
      indicatorWidth: indicator ? Math.round(indicator.getBoundingClientRect().width) : 0,
      allSelected: allTab?.getAttribute('aria-selected'),
      allText: allTab?.textContent || '',
      sectionCount: sections.length
    }
  })
  assert.ok(initialRail.railHeight <= 36, `Rail must be compact single row (~32px), got ${initialRail.railHeight}`)
  assert.ok(initialRail.indicatorWidth > 20, `Sliding glass indicator must measure active tab width, got ${initialRail.indicatorWidth}`)
  assert.equal(initialRail.allSelected, 'true')
  assert.ok(initialRail.allText.includes('6'), `All tab must display total count 6, got ${initialRail.allText}`)
  assert.equal(initialRail.sectionCount, 5)

  // 2. Single-click solo filter + second-click restore all
  const docsTab = nt.locator(`[data-source-filter-id="${seeded.fDocs.id}"]`)
  await docsTab.click()
  await nt.waitForFunction(
    (docsId) => {
      const sections = [...document.querySelectorAll('.bookmark-folder-section')]
      return sections.length === 1 && sections[0].getAttribute('data-folder-section-id') === docsId
    },
    seeded.fDocs.id,
    { timeout: 5_000 }
  )
  assert.equal(await docsTab.getAttribute('aria-selected'), 'true')

  // Alt+1 launches the solo-filtered folder's first bookmark
  await nt.evaluate(() => {
    window.__openedAltUrls = []
    window.open = (url) => { window.__openedAltUrls.push(String(url || '')); return null }
  })
  await nt.evaluate(() => (document.activeElement)?.blur?.())
  await nt.keyboard.press('Alt+1')
  await nt.waitForFunction(() => (window.__openedAltUrls || []).length === 1, undefined, { timeout: 3_000 })
  const altUrls = await nt.evaluate(() => window.__openedAltUrls)
  assert.equal(altUrls[0], 'https://docs-prime.example.com/', 'Alt+1 must open first bookmark of solo-filtered folder')

  // Second click on active chip restores all sections
  await docsTab.click()
  await nt.waitForFunction(() => document.querySelectorAll('.bookmark-folder-section').length === 5, undefined, { timeout: 5_000 })

  // 3. WAI-ARIA keyboard navigation (ArrowRight, End, repeated End no-op, Home)
  const allTab = nt.locator('[data-source-filter-id="all"]')
  await allTab.focus()
  await nt.keyboard.press('ArrowRight')
  await nt.waitForFunction((workId) => document.querySelector(`[data-source-filter-id="${workId}"]`)?.getAttribute('aria-selected') === 'true', seeded.fWork.id, { timeout: 4_000 })
  await nt.keyboard.press('End')
  await nt.waitForFunction(() => {
    const tabs = [...document.querySelectorAll('[role="tablist"][aria-label="来源目录筛选"] [role="tab"]')]
    return tabs.at(-1)?.getAttribute('aria-selected') === 'true'
  }, undefined, { timeout: 4_000 })
  // Pressing End again at End must stay selected (not toggle back to All)
  await nt.keyboard.press('End')
  await nt.waitForTimeout(80)
  const stillAtEnd = await nt.evaluate(() => {
    const tabs = [...document.querySelectorAll('[role="tablist"][aria-label="来源目录筛选"] [role="tab"]')]
    return tabs.at(-1)?.getAttribute('aria-selected') === 'true'
  })
  assert.equal(stillAtEnd, true, 'Repeated End at last tab must not toggle filter off')
  await nt.keyboard.press('Home')
  await nt.waitForFunction(() => document.querySelector('[data-source-filter-id="all"]')?.getAttribute('aria-selected') === 'true', undefined, { timeout: 4_000 })

  // 4. Alt+Click keeps all sections visible (scroll jump instead of solo filter)
  await nt.locator(`[data-source-filter-id="${seeded.fDesign.id}"]`).click({ modifiers: ['Alt'] })
  await nt.waitForTimeout(100)
  assert.equal(await nt.locator('.bookmark-folder-section').count(), 5, 'Alt+Click must keep all sections visible')

  // 5. Drag bookmark tile from Work onto Docs top capsule chip [data-folder-drop-id] to move cross-folder
  await nt.locator(`[data-source-filter-id="${seeded.fWork.id}"]`).click()
  await nt.waitForFunction(() => document.querySelectorAll('.bookmark-folder-section').length === 1, undefined, { timeout: 4_000 })
  const tileBox = await nt.locator(`.bookmark-tile[data-bookmark-id="${seeded.bWork2.id}"]`).boundingBox()
  const docsChipBox = await docsTab.boundingBox()
  const workChipBox = await nt.locator(`[data-source-filter-id="${seeded.fWork.id}"]`).boundingBox()
  assert.ok(tileBox && docsChipBox && workChipBox, 'Tile and rail chips must have valid bounding boxes')

  await nt.mouse.move(tileBox.x + tileBox.width / 2, tileBox.y + tileBox.height / 2)
  await nt.mouse.down()
  await nt.mouse.move(tileBox.x + tileBox.width / 2 + 12, tileBox.y + tileBox.height / 2 + 12, { steps: 4 })
  // Hovering own source parent chip must NOT highlight data-drop-over
  await nt.mouse.move(workChipBox.x + workChipBox.width / 2, workChipBox.y + workChipBox.height / 2, { steps: 6 })
  const ownChipDropOver = await nt.locator(`[data-source-filter-id="${seeded.fWork.id}"]`).getAttribute('data-drop-over')
  assert.equal(ownChipDropOver, null, 'Own parent folder chip must reject bookmark drop highlight')
  // Hovering target Docs chip must highlight data-drop-over="true"
  await nt.mouse.move(docsChipBox.x + docsChipBox.width / 2, docsChipBox.y + docsChipBox.height / 2, { steps: 6 })
  const targetChipDropOver = await docsTab.getAttribute('data-drop-over')
  assert.equal(targetChipDropOver, 'true', 'Target folder chip must highlight data-drop-over on drag hover')
  await nt.mouse.up()

  // Confirm bookmark actually moved to Docs folder in Chrome bookmarks & badge updated
  await nt.waitForFunction(
    (docsId) => (document.querySelector(`[data-source-filter-id="${docsId}"]`)?.textContent || '').includes('2'),
    seeded.fDocs.id,
    { timeout: 6_000 }
  )
  const movedParentId = await worker.evaluate(async (id) => {
    const [node] = await chrome.bookmarks.get(id)
    return node?.parentId || ''
  }, seeded.bWork2.id)
  assert.equal(movedParentId, seeded.fDocs.id, 'Dropping onto top capsule chip must move bookmark into target folder')

  // 5b. Solo-filtered non-first folder header must ignore pointer drag & keyboard reorder without mutating persisted order
  const expectedOrder = [seeded.fWork.id, seeded.fDocs.id, seeded.fDesign.id, seeded.fExtra1.id, seeded.fExtra2.id]
  await nt.locator(`[data-source-filter-id="${seeded.fDesign.id}"]`).click()
  await nt.waitForFunction(
    (id) => {
      const sections = [...document.querySelectorAll('.bookmark-folder-section')]
      return sections.length === 1 && sections[0]?.getAttribute('data-folder-section-id') === id
    },
    seeded.fDesign.id,
    { timeout: 4_000 }
  )
  const headerBox = await nt.locator('.bookmark-folder-section .folder-section-header').first().boundingBox()
  assert.ok(headerBox, 'Solo-filtered folder section header must exist')
  await nt.mouse.move(headerBox.x + headerBox.width / 2, headerBox.y + headerBox.height / 2)
  await nt.mouse.down()
  await nt.mouse.move(headerBox.x + headerBox.width / 2, headerBox.y + headerBox.height / 2 + 40, { steps: 6 })
  await nt.mouse.up()
  await nt.locator('.bookmark-folder-section .folder-section-header').first().focus()
  await nt.keyboard.press('Alt+ArrowUp')
  await nt.waitForTimeout(160)
  const persistedOrderAfterSoloDrag = await worker.evaluate(async () => {
    const data = await chrome.storage.local.get('curatorBookmarkNewTabFolderSettings')
    return data.curatorBookmarkNewTabFolderSettings?.selectedFolderIds || []
  })
  assert.deepEqual(persistedOrderAfterSoloDrag, expectedOrder, 'Solo-filtered folder drag/keyboard reorder must not mutate global folder order')

  // 5c. Keyboard switching source filter must dismiss anchored bookmark context menu without pointerdown
  await nt.locator(`.bookmark-tile[data-bookmark-id="${seeded.bDesign1.id}"]`).click({ button: 'right' })
  const bookmarkMenu = nt.locator('.bookmark-menu-surface')
  await bookmarkMenu.waitFor({ state: 'visible', timeout: 4_000 })
  await nt.evaluate((id) => {
    document.querySelector(`[data-source-filter-id="${id}"]`)?.focus()
  }, seeded.fDesign.id)
  await nt.keyboard.press('Home')
  await nt.waitForFunction(
    () =>
      document.querySelector('[data-source-filter-id="all"]')?.getAttribute('aria-selected') === 'true' &&
      document.querySelectorAll('.bookmark-menu-surface').length === 0,
    undefined,
    { timeout: 4_000 }
  )
  assert.equal(await bookmarkMenu.count(), 0, 'Keyboard rail switch must close dangling anchored bookmark menu')

  // 6. Responsive 768px & 390px: 0px page overflow + single-row horizontally scrollable rail
  for (const width of [768, 390]) {
    await nt.setViewportSize({ width, height: 820 })
    await nt.waitForTimeout(100)
    const layout = await nt.evaluate(() => {
      const list = document.querySelector('[role="tablist"][aria-label="来源目录筛选"]')
      const tabs = [...(list?.querySelectorAll('[role="tab"]') || [])]
      const tops = tabs.map((t) => Math.round(t.getBoundingClientRect().top))
      return {
        pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        railHeight: list ? Math.round(list.getBoundingClientRect().height) : 0,
        maxTopDelta: tops.length ? Math.max(...tops) - Math.min(...tops) : 0
      }
    })
    assert.equal(layout.pageOverflow, false, `New Tab ${width}px must have 0px horizontal page overflow`)
    assert.ok(layout.railHeight <= 36, `New Tab ${width}px rail must stay single-row (~32px), got ${layout.railHeight}`)
    assert.ok(layout.maxTopDelta <= 4, `New Tab ${width}px rail chips must stay on one row, delta=${layout.maxTopDelta}`)
  }

  assert.deepEqual(errors, [], `Unexpected console/page errors: ${errors.join('; ')}`)
  console.log('Target 14 (New Tab source folder capsule filter rail + top drop targets) browser tests passed.')
} finally {
  if (context) await context.close()
  await rm(profilePath, { recursive: true, force: true })
}
