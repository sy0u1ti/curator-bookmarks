import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'

const extensionPath = path.resolve('dist')
const profilePath = await mkdtemp(path.join(tmpdir(), 'curator-frecency-'))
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
    const folder = await chrome.bookmarks.create({ parentId: bar.id, title: 'Frecency验收' })
    const bRecent = await chrome.bookmarks.create({ parentId: folder.id, title: 'Alpha Recent', url: 'https://recent.example.com/a' })
    const bMedium = await chrome.bookmarks.create({ parentId: folder.id, title: 'Alpha Medium', url: 'https://medium.example.com/b' })
    const bHeavy = await chrome.bookmarks.create({ parentId: folder.id, title: 'Alpha Heavy', url: 'https://heavy.example.com/deep-slug-target' })
    const now = Date.now()
    await chrome.storage.local.set({
      curatorBookmarkOnboardingState: { completed: true },
      curatorBookmarkNewTabBackgroundSettings: { type: 'color', color: '#101013', maskEnabled: false },
      curatorBookmarkNewTabActivity: {
        pinnedIds: [],
        records: {
          [bHeavy.id]: { bookmarkId: bHeavy.id, title: bHeavy.title, url: bHeavy.url, openCount: 12, firstOpenedAt: now - 86_400_000, lastOpenedAt: now },
          [bMedium.id]: { bookmarkId: bMedium.id, title: bMedium.title, url: bMedium.url, openCount: 4, firstOpenedAt: now - 86_400_000, lastOpenedAt: now - 3600_000 }
        }
      }
    })
    return { folder, bRecent, bMedium, bHeavy }
  })

  const errors = []
  const attach = (page, label) => {
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !/Failed to load resource: net::ERR_/.test(msg.text())) {
        errors.push(`${label} console: ${msg.text()}`)
      }
    })
    page.on('pageerror', (err) => errors.push(`${label} pageerror: ${err.message}`))
  }

  // 1. Popup (800px): frecency ranking, monochrome ×N badge, sort:frequent chip, fixed 68px row height
  const popup = await context.newPage()
  attach(popup, 'popup')
  await popup.setViewportSize({ width: 800, height: 640 })
  await popup.goto(`chrome-extension://${extensionId}/src/popup/popup.html`, { waitUntil: 'domcontentloaded' })
  await popup.locator('#search-input').waitFor({ state: 'visible', timeout: 10_000 })

  await popup.locator('#search-input').fill('Alpha')
  await popup.waitForFunction(
    (expectedIds) => {
      const rows = [...document.querySelectorAll('#popup-search-results [data-bookmark-id]')]
      if (rows.length !== expectedIds.length) return false
      const ids = rows.map((el) => el.getAttribute('data-bookmark-id'))
      return expectedIds.every((id, i) => ids[i] === id) && Boolean(rows[0].querySelector('[data-open-count-badge="12"]'))
    },
    [seeded.bHeavy.id, seeded.bMedium.id, seeded.bRecent.id],
    { timeout: 8_000 }
  )

  const popupGeometry = await popup.evaluate(() => {
    const row = document.querySelector('#popup-search-results [role="row"]')
    const badge = row?.querySelector('[data-open-count-badge="12"]')
    return {
      rowHeight: row ? Math.round(row.getBoundingClientRect().height) : 0,
      badgeText: badge?.textContent || '',
      badgeVisible: badge ? getComputedStyle(badge).display !== 'none' : false,
      badgeHeight: badge ? Math.round(badge.getBoundingClientRect().height) : 0,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1
    }
  })
  assert.equal(popupGeometry.rowHeight, 60, `Compact search row must stay 60px, got ${popupGeometry.rowHeight}`)
  assert.equal(popupGeometry.badgeText, '×12')
  assert.equal(popupGeometry.badgeVisible, true)
  assert.ok(popupGeometry.badgeHeight <= 18, `Badge height must stay compact (~16px), got ${popupGeometry.badgeHeight}`)
  assert.equal(popupGeometry.overflow, false)

  await popup.locator('#search-input').fill('sort:frequent')
  await popup.waitForFunction(
    (heavyId) => {
      const first = document.querySelector('#popup-search-results [data-bookmark-id]')
      const chips = document.getElementById('search-chips')?.textContent || ''
      return first?.getAttribute('data-bookmark-id') === heavyId && chips.includes('排序：常用')
    },
    seeded.bHeavy.id,
    { timeout: 6_000 }
  )
  const detailRowHeight = await popup.evaluate(() => {
    const row = document.querySelector('#popup-search-results [role="row"]')
    return row ? Math.round(row.getBoundingClientRect().height) : 0
  })
  assert.equal(detailRowHeight, 60, `sort:frequent row must stay 60px, got ${detailRowHeight}`)
  await popup.locator('#search-input').fill('deep-slug-target')
  await popup.waitForFunction(() => {
    const rows = document.querySelectorAll('#popup-search-results [role="row"]')
    return rows.length === 1 && (rows[0].textContent || '').includes('网址命中') && Boolean(rows[0].querySelector('[data-open-count-badge="12"]'))
  }, undefined, { timeout: 6_000 })
  const urlMatchRowHeight = await popup.evaluate(() => {
    const row = document.querySelector('#popup-search-results [role="row"]')
    return row ? Math.round(row.getBoundingClientRect().height) : 0
  })
  assert.equal(urlMatchRowHeight, 60, `Search row with match reason + ×N badge must stay uniform 60px, got ${urlMatchRowHeight}`)
  await popup.close()

  // 2. Sidepanel (360px / 320px): ×N badge hidden under @max-[400px]/popup:hidden and 0px overflow
  const sp = await context.newPage()
  attach(sp, 'sidepanel')
  await sp.setViewportSize({ width: 360, height: 820 })
  await sp.goto(`chrome-extension://${extensionId}/src/sidepanel/sidepanel.html`, { waitUntil: 'domcontentloaded' })
  await sp.locator('#search-input').waitFor({ state: 'visible', timeout: 10_000 })
  await sp.locator('#search-input').fill('Alpha')
  await sp.waitForFunction(
    (heavyId) => Boolean(document.querySelector(`#popup-search-results [data-bookmark-id="${heavyId}"] [data-open-count-badge="12"]`)),
    seeded.bHeavy.id,
    { timeout: 8_000 }
  )
  for (const width of [360, 320]) {
    await sp.setViewportSize({ width, height: 820 })
    await sp.waitForTimeout(80)
    const spState = await sp.evaluate(() => {
      const badge = document.querySelector('[data-open-count-badge="12"]')
      return {
        badgeDisplay: badge ? getComputedStyle(badge).display : 'missing',
        overflow: document.documentElement.scrollWidth > window.innerWidth + 1
      }
    })
    assert.equal(spState.badgeDisplay, 'none', `Sidepanel ${width}px must hide ×N badge`)
    assert.equal(spState.overflow, false, `Sidepanel ${width}px must have 0px overflow`)
  }
  await sp.close()

  // 3. New Tab (1440px): frecency ranking, sort:frequent chip, and live cross-tab activity re-ranking
  const nt = await context.newPage()
  attach(nt, 'newtab')
  await nt.setViewportSize({ width: 1440, height: 900 })
  await nt.goto('chrome://newtab/', { waitUntil: 'domcontentloaded' })
  await nt.locator('.newtab-search-input').waitFor({ state: 'visible', timeout: 10_000 })
  await nt.locator('.newtab-search-input').click()
  await nt.locator('.newtab-search-input').fill('Alpha')
  await nt.waitForFunction(
    () => {
      const items = [...document.querySelectorAll('.newtab-search-suggestion')]
      return items.length === 3 && (items[0].textContent || '').includes('Alpha Heavy') && (items[1].textContent || '').includes('Alpha Medium')
    },
    undefined,
    { timeout: 8_000 }
  )

  await nt.locator('.newtab-search-input').fill('sort:frequent')
  await nt.waitForFunction(
    () => {
      const first = document.querySelector('.newtab-search-suggestion')
      const chips = document.querySelector('.newtab-search-chips')?.textContent || ''
      return (first?.textContent || '').includes('Alpha Heavy') && chips.includes('排序：常用')
    },
    undefined,
    { timeout: 8_000 }
  )

  // Live activity write from external surface promotes Alpha Recent to #1 without retyping
  await worker.evaluate(async ({ bRecent, bHeavy, bMedium }) => {
    const now = Date.now()
    await chrome.storage.local.set({
      curatorBookmarkNewTabActivity: {
        pinnedIds: [],
        records: {
          [bRecent.id]: { bookmarkId: bRecent.id, title: bRecent.title, url: bRecent.url, openCount: 40, firstOpenedAt: now - 1000, lastOpenedAt: now },
          [bHeavy.id]: { bookmarkId: bHeavy.id, title: bHeavy.title, url: bHeavy.url, openCount: 12, firstOpenedAt: now - 86_400_000, lastOpenedAt: now - 86_400_000 },
          [bMedium.id]: { bookmarkId: bMedium.id, title: bMedium.title, url: bMedium.url, openCount: 4, firstOpenedAt: now - 86_400_000, lastOpenedAt: now - 86_400_000 }
        }
      }
    })
  }, { bRecent: seeded.bRecent, bHeavy: seeded.bHeavy, bMedium: seeded.bMedium })

  await nt.waitForFunction(
    () => (document.querySelector('.newtab-search-suggestion')?.textContent || '').includes('Alpha Recent'),
    undefined,
    { timeout: 8_000 }
  )
  await nt.close()

  assert.deepEqual(errors, [], `Unexpected console/page errors: ${errors.join('; ')}`)
  console.log('Target 13 (frecency ranking, sort:frequent, monochrome ×N badge, live cross-surface sync) browser tests passed.')
} finally {
  if (context) await context.close()
  await rm(profilePath, { recursive: true, force: true })
}
