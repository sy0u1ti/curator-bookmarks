import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'

const extensionPath = path.resolve('dist')
const profilePath = await mkdtemp(path.join(tmpdir(), 'curator-search-ac-'))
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
  const extensionId = new URL(worker.url()).host

  const seeded = await worker.evaluate(async () => {
    const tree = await chrome.bookmarks.getTree()
    const bar = tree[0]?.children?.[0]
    const fSpace = await chrome.bookmarks.create({ parentId: bar.id, title: '前端 开发' })
    const fOps = await chrome.bookmarks.create({ parentId: bar.id, title: '开源项目' })
    const b1 = await chrome.bookmarks.create({ parentId: fSpace.id, title: 'React Docs', url: 'https://react.dev/learn' })
    const b2 = await chrome.bookmarks.create({ parentId: fOps.id, title: 'Curator Repo', url: 'https://github.com/example/curator' })
    const b3 = await chrome.bookmarks.create({ parentId: fOps.id, title: 'Next.js Repo', url: 'https://github.com/vercel/next.js' })
    await chrome.storage.local.set({
      curatorBookmarkTagIndex: {
        version: 1,
        updatedAt: Date.now(),
        records: {
          'react.dev/learn': {
            schemaVersion: 1,
            bookmarkId: b1.id,
            url: b1.url,
            normalizedUrl: 'react.dev/learn',
            duplicateKey: 'react.dev/learn',
            title: b1.title,
            path: '书签栏 / 前端 开发',
            summary: '',
            contentType: '',
            topics: [],
            tags: ['frontend'],
            manualTags: ['React', '前端 工具'],
            notes: '核心框架笔记',
            aliases: [],
            confidence: 1,
            source: 'manual',
            model: '',
            extraction: { status: 'ok', source: 'manual', warnings: [] },
            generatedAt: Date.now(),
            updatedAt: Date.now()
          },
          'github.com/example/curator': {
            schemaVersion: 1,
            bookmarkId: b2.id,
            url: b2.url,
            normalizedUrl: 'github.com/example/curator',
            duplicateKey: 'github.com/example/curator',
            title: b2.title,
            path: '书签栏 / 开源项目',
            summary: '',
            contentType: '',
            topics: [],
            tags: ['github'],
            manualTags: ['React'],
            notes: '',
            aliases: [],
            confidence: 1,
            source: 'manual',
            model: '',
            extraction: { status: 'ok', source: 'manual', warnings: [] },
            generatedAt: Date.now(),
            updatedAt: Date.now()
          }
        }
      }
    })
    return { fSpace, fOps, b1, b2, b3 }
  })

  const errors = []
  const watchErrors = (page, label) => {
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !/Failed to load resource: net::ERR_/.test(msg.text())) {
        errors.push(`${label} console: ${msg.text()}`)
      }
    })
    page.on('pageerror', (err) => errors.push(`${label} pageerror: ${err.message}`))
  }

  // 1. Popup (800px & 420px narrow container): zero permanent bar, overlay non-reflow, keyboard flow, chip click removal
  const popup = await context.newPage()
  watchErrors(popup, 'popup')
  await popup.setViewportSize({ width: 800, height: 600 })
  await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, { waitUntil: 'domcontentloaded' })
  await popup.locator(`[data-bookmark-id="${seeded.b1.id}"]`).waitFor({ state: 'visible', timeout: 10_000 })

  const searchInput = popup.locator('#search-input')
  const listTopIdle = (await popup.locator('.t-skel-content .popup-workspace').boundingBox()).y
  assert.equal(await popup.locator('#popup-search-autocomplete').count(), 0, 'Autocomplete must not mount at idle')

  await searchInput.click()
  await searchInput.fill('react')
  await popup.waitForTimeout(80)
  assert.equal(await popup.locator('#popup-search-autocomplete').count(), 0, 'Plain text query must not open syntax autocomplete')
  const listTopPlain = (await popup.locator('.t-skel-content .popup-workspace').boundingBox()).y
  assert.ok(Math.abs(listTopPlain - listTopIdle) <= 1, 'Plain search must not add extra bar height')

  await searchInput.fill('tag:')
  const acBox = popup.locator('#popup-search-autocomplete')
  await acBox.waitFor({ state: 'visible', timeout: 4_000 })
  const listTopWithAc = (await popup.locator('.t-skel-content .popup-workspace').boundingBox()).y
  assert.ok(Math.abs(listTopWithAc - listTopIdle) <= 1, 'Autocomplete overlay must not push bookmark list down')

  const acMetrics = await popup.evaluate(() => {
    const box = document.getElementById('popup-search-autocomplete')
    const options = Array.from(box?.querySelectorAll('[role="option"]') || [])
    const first = options[0]
    return {
      count: options.length,
      outerRadius: box ? getComputedStyle(box).borderRadius : '',
      optionRadius: first ? getComputedStyle(first).borderRadius : '',
      optionHeight: first ? Math.round(first.getBoundingClientRect().height) : 0,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1
    }
  })
  assert.ok(acMetrics.count >= 1 && acMetrics.count <= 6, `Autocomplete must show 1..6 options: ${JSON.stringify(acMetrics)}`)
  assert.equal(acMetrics.optionHeight, 30, 'Autocomplete option height must be 30px')
  assert.equal(acMetrics.outerRadius, '12px', 'Autocomplete outer radius must be 12px')
  assert.equal(acMetrics.optionRadius, '8px', 'Autocomplete option concentric radius must be 8px')
  assert.equal(acMetrics.overflow, false, 'Popup autocomplete must have 0px horizontal overflow')

  // ArrowDown moves aria-activedescendant, Tab completes with trailing space
  const activeBefore = await searchInput.getAttribute('aria-activedescendant')
  assert.equal(activeBefore, 'popup-search-autocomplete-option-0')
  await popup.keyboard.press('ArrowDown')
  if (acMetrics.count > 1) {
    assert.equal(await searchInput.getAttribute('aria-activedescendant'), 'popup-search-autocomplete-option-1')
    await popup.keyboard.press('ArrowUp')
  }
  await popup.keyboard.press('Tab')
  await popup.waitForTimeout(80)
  const afterTab = await searchInput.inputValue()
  assert.equal(afterTab, 'tag:React ', `Tab must complete top tag with trailing space, got: ${afterTab}`)
  assert.equal(await popup.locator('#popup-search-autocomplete').count(), 0, 'Autocomplete must close after Tab completion')

  // Two-step Escape: 1st closes autocomplete preserving query, 2nd clears query
  await searchInput.fill('has:')
  await acBox.waitFor({ state: 'visible', timeout: 4_000 })
  await popup.keyboard.press('Escape')
  await popup.waitForTimeout(60)
  assert.equal(await popup.locator('#popup-search-autocomplete').count(), 0, '1st Escape must close autocomplete')
  assert.equal(await searchInput.inputValue(), 'has:', '1st Escape must not clear query')
  await popup.keyboard.press('Escape')
  await popup.waitForTimeout(80)
  assert.equal(await searchInput.inputValue(), '', '2nd Escape must clear query')

  // Quoted folder completion via Enter
  await searchInput.fill('in:前端')
  await acBox.waitFor({ state: 'visible', timeout: 4_000 })
  await popup.keyboard.press('Enter')
  await popup.waitForTimeout(80)
  assert.equal(await searchInput.inputValue(), 'in:"前端 开发" ', 'Folder with spaces must auto-quote on Enter')

  // Active chips stay visible and clickable even while autocomplete overlay is open
  await searchInput.fill('site:github.com tag:')
  await acBox.waitFor({ state: 'visible', timeout: 4_000 })
  const siteChipWhileOpen = popup.locator('#search-chips button[data-search-chip-removable="true"]').first()
  await siteChipWhileOpen.click()
  await popup.waitForTimeout(100)
  assert.equal(await searchInput.inputValue(), 'tag:', 'Active chip must remain clickable while autocomplete is open')

  // Removable chips: exact complete filter hides redundant autocomplete; click removes only target filter and restores focus
  await searchInput.fill('site:github.com has:notes')
  await popup.waitForTimeout(120)
  assert.equal(await popup.locator('#popup-search-autocomplete').count(), 0, 'Exact complete filter must not show redundant autocomplete')
  const removableChips = popup.locator('#search-chips button[data-search-chip-removable="true"]')
  assert.equal(await removableChips.count(), 2, 'Both syntax filters must render as clickable remove buttons')
  await removableChips.first().click()
  await popup.waitForTimeout(120)
  assert.equal(await searchInput.inputValue(), 'has:notes', 'Clicking site chip must remove only site filter')
  assert.equal(await popup.evaluate(() => document.activeElement?.id), 'search-input', 'Focus must return to search input after chip removal')

  await popup.close()

  // 2. Sidepanel (390px & 320px): autocomplete overlay & chip removal without overflow
  const sp = await context.newPage()
  watchErrors(sp, 'sidepanel')
  await sp.setViewportSize({ width: 390, height: 820 })
  await sp.goto(`chrome-extension://${extensionId}/src/sidepanel/sidepanel.html`, { waitUntil: 'domcontentloaded' })
  await sp.locator(`[data-bookmark-id="${seeded.b1.id}"]`).waitFor({ state: 'visible', timeout: 10_000 })
  const spInput = sp.locator('#search-input')
  await spInput.click()
  for (const width of [390, 320]) {
    await sp.setViewportSize({ width, height: 820 })
    await spInput.fill('sort:')
    await sp.locator('#popup-search-autocomplete').waitFor({ state: 'visible', timeout: 4_000 })
    assert.equal(await sp.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, `Sidepanel ${width}px autocomplete must not overflow`)
  }
  await sp.keyboard.press('Tab')
  await sp.waitForTimeout(80)
  assert.equal(await spInput.inputValue(), 'sort:recent ')
  await sp.close()

  // 2b. Options embedded bookmarks (1440 / 768 / 390px): autocomplete below chips without overflow
  const opt = await context.newPage()
  watchErrors(opt, 'options')
  await opt.setViewportSize({ width: 1440, height: 900 })
  await opt.goto(`chrome-extension://${extensionId}/src/options/options.html#bookmarks`, { waitUntil: 'domcontentloaded' })
  await opt.locator(`[data-bookmark-id="${seeded.b1.id}"]`).waitFor({ state: 'visible', timeout: 10_000 })
  const optInput = opt.locator('#search-input')
  await optInput.click()
  await optInput.fill('site:github.com tag:')
  await opt.locator('#popup-search-autocomplete').waitFor({ state: 'visible', timeout: 4_000 })
  await opt.locator('#search-chips button[data-search-chip-removable="true"]').first().click()
  await opt.waitForTimeout(100)
  assert.equal(await optInput.inputValue(), 'tag:', 'Options embedded search chip must stay clickable while autocomplete is open')
  for (const width of [1440, 768, 390]) {
    await opt.setViewportSize({ width, height: 820 })
    await optInput.click()
    await optInput.fill('has:')
    await opt.locator('#popup-search-autocomplete').waitFor({ state: 'visible', timeout: 4_000 })
    assert.equal(await opt.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, `Options ${width}px autocomplete must not overflow`)
  }
  await opt.close()

  // 3. New Tab (1440 / 768 / 390px): syntax autocomplete injected at top + clickable removable chips
  const nt = await context.newPage()
  watchErrors(nt, 'newtab')
  await nt.setViewportSize({ width: 1440, height: 900 })
  await nt.goto(`chrome-extension://${extensionId}/src/newtab/newtab.html`, { waitUntil: 'domcontentloaded' })
  const ntInput = nt.locator('input[aria-controls="newtab-search-suggestions"]')
  await ntInput.waitFor({ state: 'visible', timeout: 10_000 })
  await ntInput.click()
  await ntInput.fill('has:')
  const ntSyntaxOption = nt.locator('#newtab-search-suggestions [data-syntax-autocomplete="true"]').first()
  await ntSyntaxOption.waitFor({ state: 'visible', timeout: 4_000 })
  await nt.keyboard.press('Tab')
  await nt.waitForTimeout(120)
  assert.equal(await ntInput.inputValue(), 'has:notes ', 'New Tab Tab key must complete top syntax suggestion')

  const ntChip = nt.locator('[aria-label="当前搜索条件"] button[data-search-chip-removable="true"]').first()
  await ntChip.waitFor({ state: 'visible', timeout: 4_000 })
  await ntChip.click()
  await nt.waitForTimeout(120)
  assert.equal(await ntInput.inputValue(), '', 'Clicking New Tab search chip must remove filter')
  assert.equal(
    await nt.evaluate(() => document.activeElement?.getAttribute('aria-controls')),
    'newtab-search-suggestions',
    'New Tab chip removal must keep focus on search input'
  )

  await ntInput.fill('has:notes')
  await nt.waitForTimeout(180)
  assert.equal(await nt.locator('#newtab-search-suggestions [data-syntax-autocomplete="true"]').count(), 0, 'New Tab exact complete filter must not show redundant syntax autocomplete')

  // Mid-query cursor move into an earlier syntax token must trigger autocomplete and Tab-complete in place
  await ntInput.fill('site:github.com tag:r guide')
  await nt.waitForTimeout(120)
  await ntInput.evaluate((el) => {
    el.focus()
    el.setSelectionRange(21, 21)
  })
  await ntInput.dispatchEvent('keyup')
  await ntSyntaxOption.waitFor({ state: 'visible', timeout: 4_000 })
  await nt.keyboard.press('Tab')
  await nt.waitForTimeout(120)
  assert.equal(await ntInput.inputValue(), 'site:github.com tag:React guide', 'New Tab mid-query cursor autocomplete must complete token without altering trailing text')

  // Removing a chip when another complete filter remains must not erroneously re-open autocomplete on the trailing complete filter
  const ntFirstChip = nt.locator('[aria-label="当前搜索条件"] button[data-search-chip-removable="true"]').first()
  await ntFirstChip.waitFor({ state: 'visible', timeout: 4_000 })
  await ntFirstChip.click()
  await nt.waitForTimeout(140)
  assert.equal(await ntInput.inputValue(), 'tag:React guide')
  assert.equal(await nt.locator('#newtab-search-suggestions [data-syntax-autocomplete="true"]').count(), 0, 'New Tab chip removal must not reopen autocomplete for non-active trailing text')

  for (const width of [1440, 768, 390]) {
    await nt.setViewportSize({ width, height: 820 })
    await ntInput.click()
    await ntInput.fill('has:')
    await ntSyntaxOption.waitFor({ state: 'visible', timeout: 4_000 })
    const overflow = await nt.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)
    assert.equal(overflow, false, `New Tab ${width}px syntax autocomplete must have 0px horizontal overflow`)
  }
  await nt.close()

  assert.deepEqual(errors, [], `Unexpected console/page errors: ${errors.join('; ')}`)
  console.log('Target 19 (search syntax autocomplete & removable chips) browser tests passed.')
} finally {
  if (context) await context.close()
  await rm(profilePath, { recursive: true, force: true })
}
