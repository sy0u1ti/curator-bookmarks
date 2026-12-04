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

test('normalizeNewTabModuleSettings defaults clock to false and ignores legacy card widget flags', () => {
  assert.equal(DEFAULT_NEW_TAB_MODULE_SETTINGS.clock, false)

  const fromMissing = normalizeNewTabModuleSettings(undefined)
  assert.deepEqual(fromMissing, { version: 2, clock: false })

  const enabled = normalizeNewTabModuleSettings({ clock: true, digest: true, spaces: true })
  assert.deepEqual(enabled, { version: 2, clock: true })
  assert.deepEqual(getVisibleNewTabModules(enabled), ['clock'])

  const disabled = normalizeNewTabModuleSettings({ clock: false, digest: true })
  assert.deepEqual(disabled, { version: 2, clock: false })
  assert.deepEqual(getVisibleNewTabModules(disabled), [])

  const rows = buildNewTabModuleSettingRows({ clock: true })
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.key, 'clock')
  assert.equal(rows[0]?.enabled, true)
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

test('Newtab bookmark inbox popover, custom bangs, and wallpaper gallery wiring stay intact', () => {
  const customBangsSection = readFileSync('src/newtab/components/CustomBangsSection.tsx', 'utf8')
  const settingsDrawer = readFileSync('src/newtab/components/SettingsDrawer.tsx', 'utf8')
  const inboxButton = readFileSync('src/newtab/components/NewtabBookmarkInboxButton.tsx', 'utf8')
  const inboxPanel = readFileSync('src/newtab/components/NewtabBookmarkInboxPanel.tsx', 'utf8')
  const contentHost = readFileSync('src/newtab/components/NewtabContentHost.tsx', 'utf8')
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
  assert.ok(settingsDrawer.includes('<ClockSettingsSection />'))
  assert.ok(!settingsDrawer.includes("['modules', '组件'"))
  assert.ok(inboxButton.includes('id="newtab-inbox-trigger"'))
  assert.ok(inboxButton.includes("import('./NewtabBookmarkInboxPanel')"))
  assert.ok(inboxPanel.includes('id="newtab-inbox-tab-inbox"'))
  assert.ok(inboxPanel.includes('id="newtab-inbox-tab-read-later"'))
  assert.ok(inboxPanel.includes('id="newtab-inbox-tab-reminders"'))
  assert.ok(contentHost.includes("import('./NewtabClockModule')"))
  assert.ok(controller.includes('openNewtabBookmarkInbox'))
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
