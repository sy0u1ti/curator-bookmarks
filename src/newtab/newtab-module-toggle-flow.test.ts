import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  DEFAULT_NEW_TAB_MODULE_SETTINGS,
  NEW_TAB_MODULE_SETTING_KEYS,
  buildNewTabModuleSettingRows,
  getNewTabUtilityModulesSignature,
  getVisibleNewTabModules,
  normalizeNewTabModuleSettings
} from './module-settings.js'
import {
  dispatchNewtabModuleSettingToggle,
  dispatchNewtabModuleSettingsView,
  registerNewtabModuleSettingsActions
} from './newtab-module-settings-store.js'
import {
  closeNewtabBookmarkInbox,
  dispatchNewtabBookmarkInboxContext,
  getNewtabBookmarkInboxView,
  openNewtabBookmarkInbox,
  setNewtabBookmarkInboxTab
} from './newtab-inbox-popover-store.js'

test('module-settings keeps only minimal clock and safely normalizes legacy card settings', () => {
  assert.deepEqual(NEW_TAB_MODULE_SETTING_KEYS, ['clock'])
  assert.deepEqual(DEFAULT_NEW_TAB_MODULE_SETTINGS, { version: 2, clock: false })

  assert.deepEqual(normalizeNewTabModuleSettings(null), { version: 2, clock: false })
  assert.deepEqual(
    normalizeNewTabModuleSettings({
      version: 2,
      clock: true,
      spaces: true,
      digest: true,
      reminders: true,
      rss: true,
      focus: true,
      countdown: true,
      worldClock: true,
      weather: true,
      notes: true,
      calculator: true,
      quote: true
    }),
    { version: 2, clock: true }
  )

  assert.deepEqual(getVisibleNewTabModules({ clock: false }), [])
  assert.deepEqual(getVisibleNewTabModules({ clock: true }), ['clock'])
  assert.equal(getNewTabUtilityModulesSignature({ clock: false }), '')
  assert.equal(getNewTabUtilityModulesSignature({ clock: true }), 'clock')

  const rows = buildNewTabModuleSettingRows({ clock: true })
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.key, 'clock')
  assert.equal(rows[0]?.enabled, true)
})

test('module-settings store toggles clock cleanly', () => {
  let state = normalizeNewTabModuleSettings(null)
  const cleanup = registerNewtabModuleSettingsActions({
    onToggle: (key, enabled) => {
      state = normalizeNewTabModuleSettings({ ...state, [key]: enabled })
      dispatchNewtabModuleSettingsView({ rows: buildNewTabModuleSettingRows(state) })
    }
  })

  try {
    dispatchNewtabModuleSettingToggle('clock', true)
    assert.equal(state.clock, true)

    dispatchNewtabModuleSettingToggle('clock', false)
    assert.equal(state.clock, false)
  } finally {
    cleanup()
  }
})

test('bookmark inbox popover store opens targeted tabs and shares bookmark context', () => {
  closeNewtabBookmarkInbox()
  assert.equal(getNewtabBookmarkInboxView().open, false)

  dispatchNewtabBookmarkInboxContext({
    bookmarks: [{ id: 'b1', title: 'Example', url: 'https://example.com' }],
    openInNewTab: true
  })
  assert.equal(getNewtabBookmarkInboxView().bookmarks.length, 1)
  assert.equal(getNewtabBookmarkInboxView().openInNewTab, true)

  openNewtabBookmarkInbox('read-later')
  assert.equal(getNewtabBookmarkInboxView().open, true)
  assert.equal(getNewtabBookmarkInboxView().activeTab, 'read-later')

  setNewtabBookmarkInboxTab('reminders')
  assert.equal(getNewtabBookmarkInboxView().activeTab, 'reminders')

  closeNewtabBookmarkInbox()
  assert.equal(getNewtabBookmarkInboxView().open, false)
})

test('NewtabApp, SettingsDrawer, and NewtabContentHost remove legacy widget dock and expose bookmark inbox trigger', () => {
  const newtabApp = readFileSync('src/newtab/NewtabApp.tsx', 'utf8')
  const settingsDrawer = readFileSync('src/newtab/components/SettingsDrawer.tsx', 'utf8')
  const contentHost = readFileSync('src/newtab/components/NewtabContentHost.tsx', 'utf8')
  const controller = readFileSync('src/newtab/newtab-controller.ts', 'utf8')

  assert.ok(newtabApp.includes('<NewtabBookmarkInboxButton'))
  assert.ok(!newtabApp.includes('focus-audio-store'))
  assert.ok(!settingsDrawer.includes('data-settings-group="modules"'))
  assert.ok(settingsDrawer.includes('data-module-setting-toggle="clock"'))
  assert.ok(!contentHost.includes('widgets-dock'))
  assert.ok(!contentHost.includes('NewtabSpacesModule'))
  assert.ok(!controller.includes('newtab-widget-drag'))
  assert.ok(!controller.includes('newtab-speed-dial-store'))
})
