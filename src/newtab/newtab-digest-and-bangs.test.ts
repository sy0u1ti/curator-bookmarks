import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  DEFAULT_NEW_TAB_MODULE_SETTINGS,
  buildNewTabModuleSettingRows,
  getVisibleNewTabModules,
  normalizeNewTabModuleSettings
} from './module-settings.js'
import {
  formatDigestRelativeDateLabel,
  getRecentlyAddedBookmarks,
  pickRediscoverBookmarks,
  type NewtabDigestBookmarkLike
} from './newtab-widgets-data.js'
import {
  MAX_CUSTOM_BANGS,
  isValidCustomBangKey,
  normalizeCustomBangKey,
  normalizeCustomBangUrlTemplate,
  removeCustomSearchBangRecord,
  toNewtabSearchBangs,
  upsertCustomSearchBangRecord,
  type CustomSearchBangRecord
} from './custom-bangs.js'
import { resolveNewtabInstantSearch } from './search-instant.js'

const DAY_MS = 24 * 60 * 60 * 1000
const FIXED_NOW = new Date(2026, 5, 15, 12, 0, 0).getTime()

test('normalizeNewTabModuleSettings defaults digest to false and honors explicit values', () => {
  assert.equal(DEFAULT_NEW_TAB_MODULE_SETTINGS.digest, false)
  assert.ok(DEFAULT_NEW_TAB_MODULE_SETTINGS.order.includes('digest'))

  const fromMissing = normalizeNewTabModuleSettings(undefined)
  assert.equal(fromMissing.digest, false)
  assert.ok(fromMissing.order.includes('digest'))

  const enabled = normalizeNewTabModuleSettings({ digest: true })
  assert.equal(enabled.digest, true)
  assert.deepEqual(getVisibleNewTabModules({ digest: true, speedDial: false }), ['digest'])

  const disabled = normalizeNewTabModuleSettings({ digest: false })
  assert.equal(disabled.digest, false)

  const rows = buildNewTabModuleSettingRows({ digest: true })
  const digestRow = rows.find((row) => row.key === 'digest')
  assert.ok(digestRow)
  assert.equal(digestRow.enabled, true)
  assert.equal(digestRow.label, '书签动态')
  assert.equal(rows.some((row) => String(row.key) === 'rediscover'), false)

  const migratedLegacy = normalizeNewTabModuleSettings({
    rediscover: true,
    order: ['clock', 'search', 'rediscover', 'speedDial']
  } as unknown as Record<string, unknown>)
  assert.equal(migratedLegacy.digest, true)
  assert.ok(migratedLegacy.order.includes('digest'))
  assert.equal(migratedLegacy.order.filter((key) => key === 'digest').length, 1)
})

test('normalizeNewTabModuleSettings lets explicit digest value and order override legacy rediscover', () => {
  const explicitFalseWins = normalizeNewTabModuleSettings({
    digest: false,
    rediscover: true
  } as unknown as Record<string, unknown>)
  assert.equal(explicitFalseWins.digest, false)

  const legacyOnlyMigrates = normalizeNewTabModuleSettings({
    rediscover: true
  } as unknown as Record<string, unknown>)
  assert.equal(legacyOnlyMigrates.digest, true)

  const explicitOrderWins = normalizeNewTabModuleSettings({
    order: ['rediscover', 'clock', 'digest']
  } as unknown as Record<string, unknown>)
  assert.equal(explicitOrderWins.order.filter((key) => key === 'digest').length, 1)
  assert.ok(
    explicitOrderWins.order.indexOf('digest') > explicitOrderWins.order.indexOf('clock'),
    `Expected digest after clock, got ${JSON.stringify(explicitOrderWins.order)}`
  )
  assert.deepEqual(explicitOrderWins.order.slice(0, 2), ['clock', 'digest'])
})

test('pickRediscoverBookmarks filters >30d bookmarks, cycles deterministically, and ignores invalid URLs', () => {
  const bookmarks: NewtabDigestBookmarkLike[] = [
    { id: 'old-1', title: 'Old One', url: 'https://one.example.com/a', dateAdded: FIXED_NOW - 40 * DAY_MS },
    { id: 'old-2', title: 'Old Two', url: 'https://two.example.com/b', dateAdded: FIXED_NOW - 55 * DAY_MS },
    { id: 'old-3', title: 'Old Three', url: 'https://three.example.com/c', dateAdded: FIXED_NOW - 70 * DAY_MS },
    { id: 'old-4', title: 'Old Four', url: 'https://four.example.com/d', dateAdded: FIXED_NOW - 90 * DAY_MS },
    { id: 'old-5', title: 'Old Five', url: 'https://five.example.com/e', dateAdded: FIXED_NOW - 120 * DAY_MS },
    { id: 'old-6', title: 'Old Six', url: 'https://six.example.com/f', dateAdded: FIXED_NOW - 180 * DAY_MS },
    { id: 'recent-1', title: 'Recent One', url: 'https://recent.example.com/1', dateAdded: FIXED_NOW - 2 * DAY_MS },
    { id: 'recent-2', title: 'Recent Two', url: 'https://recent.example.com/2', dateAdded: FIXED_NOW - 10 * DAY_MS },
    { id: 'chrome-internal', title: 'Settings', url: 'chrome://settings', dateAdded: FIXED_NOW - 200 * DAY_MS },
    { id: 'folder-only', title: 'Folder' }
  ]

  const batchZeroA = pickRediscoverBookmarks(bookmarks, { now: FIXED_NOW, seed: 42, rotation: 0 })
  const batchZeroB = pickRediscoverBookmarks(bookmarks, { now: FIXED_NOW, seed: 42, rotation: 0 })
  assert.equal(batchZeroA.length, 3)
  assert.deepEqual(
    batchZeroA.map((item) => item.id),
    batchZeroB.map((item) => item.id)
  )
  assert.ok(batchZeroA.every((item) => item.id.startsWith('old-')))

  const batchOne = pickRediscoverBookmarks(bookmarks, { now: FIXED_NOW, seed: 42, rotation: 1 })
  assert.equal(batchOne.length, 3)
  const combinedIds = new Set([...batchZeroA, ...batchOne].map((item) => item.id))
  assert.equal(combinedIds.size, 6)

  const batchTwo = pickRediscoverBookmarks(bookmarks, { now: FIXED_NOW, seed: 42, rotation: 2 })
  assert.deepEqual(
    batchTwo.map((item) => item.id),
    batchZeroA.map((item) => item.id)
  )

  const differentSeed = pickRediscoverBookmarks(bookmarks, { now: FIXED_NOW, seed: 999, rotation: 0 })
  assert.equal(differentSeed.length, 3)
  assert.notDeepEqual(
    differentSeed.map((item) => item.id),
    batchZeroA.map((item) => item.id)
  )
})

test('pickRediscoverBookmarks gracefully falls back to older bookmarks on small or recent lists', () => {
  assert.deepEqual(pickRediscoverBookmarks([], { now: FIXED_NOW }), [])

  const recentBookmarks: NewtabDigestBookmarkLike[] = [
    { id: 'r-newest', title: 'Today', url: 'https://a.example.com', dateAdded: FIXED_NOW - 1 * DAY_MS },
    { id: 'r-mid', title: 'Ten Days', url: 'https://b.example.com', dateAdded: FIXED_NOW - 10 * DAY_MS },
    { id: 'r-oldest', title: 'Twenty Days', url: 'https://c.example.com', dateAdded: FIXED_NOW - 20 * DAY_MS },
    { id: 'r-second', title: 'Fifteen Days', url: 'https://d.example.com', dateAdded: FIXED_NOW - 15 * DAY_MS }
  ]

  const fallbackBatch = pickRediscoverBookmarks(recentBookmarks, { now: FIXED_NOW, rotation: 0 })
  assert.deepEqual(
    fallbackBatch.map((item) => item.id),
    ['r-oldest', 'r-second', 'r-mid']
  )

  const rotatedFallback = pickRediscoverBookmarks(recentBookmarks, { now: FIXED_NOW, rotation: 1 })
  assert.equal(rotatedFallback.length, 3)
  assert.ok(rotatedFallback.some((item) => item.id === 'r-newest'))

  const tinyList: NewtabDigestBookmarkLike[] = [
    { id: 'only-one', title: 'Solo', url: 'https://solo.example.com', dateAdded: FIXED_NOW - 5 * DAY_MS }
  ]
  const tinyResult = pickRediscoverBookmarks(tinyList, { now: FIXED_NOW, limit: 3 })
  assert.equal(tinyResult.length, 1)
  assert.equal(tinyResult[0]?.id, 'only-one')
})

test('getRecentlyAddedBookmarks sorts descending, enforces limit, and formats relative dates', () => {
  const fortyFiveDaysAgo = new Date(2026, 4, 1, 12, 0, 0).getTime()
  const bookmarks: NewtabDigestBookmarkLike[] = [
    { id: 'b-old', title: 'May First', url: 'https://may.example.com', dateAdded: fortyFiveDaysAgo },
    { id: 'b-2w', title: 'Two Weeks', url: 'https://twoweeks.example.com', dateAdded: FIXED_NOW - 14 * DAY_MS },
    { id: 'b-3d', title: 'Three Days', url: 'https://threedays.example.com', dateAdded: FIXED_NOW - 3 * DAY_MS },
    { id: 'b-today', title: 'Today', url: 'https://www.today.example.com/news', dateAdded: FIXED_NOW - 2 * 60 * 60 * 1000 },
    { id: 'b-yesterday', title: 'Yesterday', url: 'https://yesterday.example.com', dateAdded: FIXED_NOW - 1 * DAY_MS },
    { id: 'b-extra', title: 'Extra Older', url: 'https://extra.example.com', dateAdded: FIXED_NOW - 90 * DAY_MS }
  ]

  const topFive = getRecentlyAddedBookmarks(bookmarks, 5, FIXED_NOW)
  assert.equal(topFive.length, 5)
  assert.deepEqual(
    topFive.map((item) => item.id),
    ['b-today', 'b-yesterday', 'b-3d', 'b-2w', 'b-old']
  )
  assert.equal(topFive[0]?.domain, 'today.example.com')
  assert.deepEqual(
    topFive.map((item) => item.relativeDateLabel),
    ['今天', '昨天', '3 天前', '2 周前', '2026-05-01']
  )

  const topTwo = getRecentlyAddedBookmarks(bookmarks, 2, FIXED_NOW)
  assert.deepEqual(
    topTwo.map((item) => item.id),
    ['b-today', 'b-yesterday']
  )

  assert.equal(formatDigestRelativeDateLabel(0, FIXED_NOW), '')
  assert.equal(formatDigestRelativeDateLabel(FIXED_NOW, FIXED_NOW), '今天')
})

test('CustomBangManager validation and mutation helpers validate, overwrite/prevent duplicates, and integrate with search', () => {
  assert.equal(isValidCustomBangKey('!Docs12'), true)
  assert.equal(isValidCustomBangKey(''), false)
  assert.equal(isValidCustomBangKey('toolongkey123'), false)
  assert.equal(isValidCustomBangKey('bad-key'), false)
  assert.equal(normalizeCustomBangKey('  !GH  '), 'gh')
  assert.equal(
    normalizeCustomBangUrlTemplate('https://docs.example.com/search'),
    'https://docs.example.com/search?q={q}'
  )
  assert.equal(
    normalizeCustomBangUrlTemplate('https://docs.example.com/search?scope=all'),
    'https://docs.example.com/search?scope=all&q={q}'
  )
  assert.equal(normalizeCustomBangUrlTemplate('javascript:alert(1)'), '')

  const badKey = upsertCustomSearchBangRecord([], {
    key: 'bad key!',
    label: 'Bad',
    urlTemplate: 'https://example.com/search?q={q}'
  })
  assert.equal(badKey.ok, false)
  if ('error' in badKey) assert.equal(badKey.field, 'key')

  const badUrl = upsertCustomSearchBangRecord([], {
    key: 'docs',
    label: 'Docs',
    urlTemplate: 'ftp://example.com/search'
  })
  assert.equal(badUrl.ok, false)
  if ('error' in badUrl) assert.equal(badUrl.field, 'url')

  const added = upsertCustomSearchBangRecord([], {
    key: '!Docs',
    label: '团队文档',
    urlTemplate: 'https://docs.example.com/search'
  })
  assert.equal(added.ok, true)
  if ('error' in added) return
  assert.equal(added.overwritten, false)
  assert.equal(added.record.key, 'docs')
  assert.equal(added.record.urlTemplate, 'https://docs.example.com/search?q={q}')

  const prevented = upsertCustomSearchBangRecord(
    added.records,
    { key: 'docs', label: 'Duplicate', urlTemplate: 'https://other.example.com/?q={q}' },
    { allowOverwrite: false }
  )
  assert.equal(prevented.ok, false)
  if ('error' in prevented) assert.equal(prevented.field, 'key')

  const overwritten = upsertCustomSearchBangRecord(added.records, {
    key: 'docs',
    label: '研发文档',
    urlTemplate: 'https://wiki.example.com/find?text={q}'
  })
  assert.equal(overwritten.ok, true)
  if ('error' in overwritten) return
  assert.equal(overwritten.overwritten, true)
  assert.equal(overwritten.previousLabel, '团队文档')
  assert.equal(overwritten.records.length, 1)
  assert.equal(overwritten.records[0]?.label, '研发文档')

  const instantHits = resolveNewtabInstantSearch('!docs roadmap', toNewtabSearchBangs(overwritten.records))
  assert.equal(instantHits.length, 1)
  assert.equal(instantHits[0]?.kind, 'bang')
  if (instantHits[0]?.kind === 'bang') {
    assert.equal(instantHits[0].url, 'https://wiki.example.com/find?text=roadmap')
  }

  const fullRecords: CustomSearchBangRecord[] = Array.from({ length: MAX_CUSTOM_BANGS }, (_, index) => ({
    key: `k${index}`,
    label: `Rule ${index}`,
    urlTemplate: `https://example.com/${index}?q={q}`
  }))
  const atLimit = upsertCustomSearchBangRecord(fullRecords, {
    key: 'extra',
    label: 'Overflow',
    urlTemplate: 'https://overflow.example.com/?q={q}'
  })
  assert.equal(atLimit.ok, false)
  if ('error' in atLimit) assert.equal(atLimit.field, 'limit')

  const afterDelete = removeCustomSearchBangRecord(overwritten.records, '!docs')
  assert.equal(afterDelete.length, 0)
})

test('Track B UI wiring preserves required selectors, lazy loading, and command palette actions', () => {
  const customBangsSection = readFileSync('src/newtab/components/CustomBangsSection.tsx', 'utf8')
  const settingsDrawer = readFileSync('src/newtab/components/SettingsDrawer.tsx', 'utf8')
  const digestModule = readFileSync('src/newtab/components/NewtabDigestModule.tsx', 'utf8')
  const contentHost = readFileSync('src/newtab/components/NewtabContentHost.tsx', 'utf8')
  const spacesModule = readFileSync('src/newtab/components/NewtabSpacesModule.tsx', 'utf8')
  const controller = readFileSync('src/newtab/newtab-controller.ts', 'utf8')

  for (const elementId of [
    'newtab-custom-bang-trigger',
    'newtab-custom-bang-name',
    'newtab-custom-bang-url',
    'newtab-custom-bang-add',
    'newtab-custom-bang-status'
  ]) {
    assert.ok(
      customBangsSection.includes(`id="${elementId}"`),
      `Missing #${elementId} in CustomBangsSection.tsx`
    )
  }
  assert.ok(settingsDrawer.includes('<CustomBangsSection />'))
  assert.ok(digestModule.includes('id="newtab-digest-module"'))
  assert.ok(digestModule.includes('id="newtab-digest-shuffle"'))
  assert.ok(contentHost.includes("import('./NewtabDigestModule')"))
  assert.ok(spacesModule.includes('id="newtab-speed-dial-open-group"'))
  assert.ok(spacesModule.includes('title="以标签页组打开全部固定入口"'))
  assert.ok(controller.includes('切换书签动态'))
  assert.ok(controller.includes('以标签页组打开固定入口'))
  assert.ok(controller.includes('保存当前窗口标签页到书签'))
  assert.ok(customBangsSection.includes("import { NEWTAB_SEARCH_BANGS } from '../search-instant'"))
  assert.ok(customBangsSection.includes('NEWTAB_SEARCH_BANGS.map'))
  assert.ok(controller.includes('refreshNewTabSearchSuggestionsAfterCustomBangsChange'))
  assert.ok(controller.includes("state.backgroundSettings.type !== 'urls'"))
  assert.ok(controller.includes('backgroundSettingsMutationVersion !== startMutationVersion'))

  const galleryModal = readFileSync('src/newtab/components/WallpaperGalleryModal.tsx', 'utf8')
  assert.ok(galleryModal.includes('toggleWallpaperFavorite'))
  assert.ok(galleryModal.includes('fallbackFullIds'))
  assert.ok(galleryModal.includes('图片暂不可用'))
  assert.ok(galleryModal.includes('loadWallpaperFavorites'))
})
