import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildSyncEngine } from './build.mjs'

async function withEngine(run) {
  const originalChrome = globalThis.chrome
  const originalTimeout = globalThis.setTimeout
  const timers = []
  const stored = {}
  const nodes = [
    { id: '0', title: '' },
    { id: '1', parentId: '0', title: 'Bookmarks Bar' },
    { id: '2', parentId: '1', title: 'QA' },
  ]
  globalThis.setTimeout = (...arguments_) => {
    const timer = originalTimeout(...arguments_)
    timers.push(timer)
    return timer
  }
  globalThis.chrome = {
    runtime: { id: 'qa-extension' },
    bookmarks: {
      async getTree() {
        return [{ ...nodes[0], children: [{ ...nodes[1], children: [{ ...nodes[2], children: [] }] }] }]
      },
      async get(id) {
        const node = nodes.find(node => node.id === id)
        if (!node) throw new Error('Folder not found')
        return [node]
      },
    },
    notifications: { clear: async () => true },
    storage: { local: {
      async get(keys) {
        if (typeof keys === 'string') return { [keys]: stored[keys] }
        if (Array.isArray(keys)) return Object.fromEntries(keys.map(key => [key, stored[key]]))
        return Object.fromEntries(Object.entries(keys).map(([key, fallback]) => [key, stored[key] ?? fallback]))
      },
      async set(values) { Object.assign(stored, structuredClone(values)) },
      async remove(keys) { for (const key of Array.isArray(keys) ? keys : [keys]) delete stored[key] },
    } },
  }
  try {
    const { code } = await buildSyncEngine()
    const { default: load } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
    const engine = load()
    await engine.start({ onLocalBookmarkCreate() {}, beforeLocalOverwrite: async () => {}, notificationIcon: 'fixture.png' })
    await run(engine, stored)
  } finally {
    for (const timer of timers) clearTimeout(timer)
    globalThis.setTimeout = originalTimeout
    globalThis.chrome = originalChrome
  }
}

test('Dropbox binds the account locally and rejects a different ID before replacing credentials', () =>
  withEngine(async (engine, stored) => {
    const settings = { type: 'dropbox', localRoot: '2', username: 'Same Name', bookmark_file: 'same.xbel' }
    const personal = { dropboxAccountId: 'dbid:personal', refreshToken: 'personal-token' }
    const work = { dropboxAccountId: 'dbid:work', refreshToken: 'work-token' }
    const first = await engine.createProfile({ ...settings, ...personal })
    const second = await engine.createProfile({ ...settings, ...work })
    const saved = id => JSON.parse(stored['curatorSync:accounts'])[id]
    await engine.updateProfile(first, { username: 'Renamed', dropboxAccountId: work.dropboxAccountId })
    assert.equal(saved(first).dropboxAccountId, personal.dropboxAccountId)
    assert.equal(saved(second).dropboxAccountId, work.dropboxAccountId)
    await assert.rejects(engine.updateProfile(first, work), /Dropbox 账号不一致/)
    await assert.rejects(engine.updateProfile(first, { refreshToken: 'unverified-token' }), /account_id/)
    assert.equal(saved(first).refreshToken, personal.refreshToken)
    await engine.updateProfile(first, { ...personal, refreshToken: 'renewed-token' })
    assert.equal(saved(first).refreshToken, 'renewed-token')
    const exported = await engine.exportProfiles([first])
    assert.equal(exported[0].refreshToken, null)
    assert.equal(exported[0].dropboxAccountId, undefined)
    const imported = await engine.importProfiles([{ ...exported[0], ...work }])
    assert.equal(saved(imported.ids[0]).dropboxAccountId, undefined)
    assert.equal(imported.incomplete.reason, 'authorization')
    stored['curatorSync:logs'] = ['dbid:personal', JSON.stringify({ account_id: 'dbid:other', dropboxAccountId: 'dbid:deleted' })]
    for (const anonymous of [false, true]) {
      const logs = await engine.getLogs(anonymous)
      assert.match(logs.join(' '), /###/)
      assert.doesNotMatch(logs.join(' '), /dbid:/)
    }
  }))

test('Linkwarden order defaults and explicit settings survive creation, updates, export and import', () =>
  withEngine(async (engine, stored) => {
    const settings = {
      type: 'linkwarden', url: 'https://fixture.invalid', localRoot: '2',
      serverFolder: 'Curator', password: 'fixture-token',
      enabled: false, syncIntervalEnabled: false, syncOnStartupEnabled: false,
    }
    const id = await engine.createProfile(settings)
    const saved = async profileId => (await engine.listProfiles()).find(profile => profile.id === profileId)
    assert.equal((await saved(id)).data.syncOrder, true)
    await engine.updateProfile(id, { syncOrder: false })
    assert.equal((await saved(id)).data.syncOrder, false)
    await engine.updateProfile(id, { label: 'Keep order disabled' })
    assert.equal((await saved(id)).data.syncOrder, false)
    const disabled = await engine.exportProfiles([id])
    assert.equal(disabled[0].syncOrder, false)
    const importedDisabled = await engine.importProfiles(disabled)
    assert.equal((await saved(importedDisabled.ids[0])).data.syncOrder, false)
    await engine.updateProfile(id, { syncOrder: true })
    const enabled = await engine.exportProfiles([id])
    const importedEnabled = await engine.importProfiles(enabled)
    assert.equal((await saved(importedEnabled.ids[0])).data.syncOrder, true)
    const { syncOrder, ...legacy } = enabled[0]
    const importedLegacy = await engine.importProfiles([legacy])
    assert.equal((await saved(importedLegacy.ids[0])).data.syncOrder, false)
    assert.equal((await saved(importedLegacy.ids[0])).data.localRoot, null)
    assert.equal((await saved(importedLegacy.ids[0])).data.enabled, false)
    const explicitlyDisabled = await engine.createProfile({ ...settings, syncOrder: false })
    assert.equal((await saved(explicitlyDisabled)).data.syncOrder, false)
    await engine.updateProfile(id, { syncOrder: 'false' })
    assert.equal((await saved(id)).data.syncOrder, true)

    // Tab sync profiles default ignorePinnedTabs to true on creation, preserve explicit false/updates,
    // and leave legacy imports without the field at false so existing profiles don't drop pinned tabs.
    const tabsSettings = {
      type: 'webdav', url: 'https://fixture.invalid/dav/', localRoot: 'tabs',
      username: 'qa', password: 'fixture-token', bookmark_file: 'tabs.xbel',
      enabled: false, syncIntervalEnabled: false, syncOnStartupEnabled: false,
    }
    const tabsId = await engine.createProfile(tabsSettings)
    assert.equal((await saved(tabsId)).data.ignorePinnedTabs, true)
    await engine.updateProfile(tabsId, { ignorePinnedTabs: false })
    assert.equal((await saved(tabsId)).data.ignorePinnedTabs, false)
    await engine.updateProfile(tabsId, { ignorePinnedTabs: 'true' })
    assert.equal((await saved(tabsId)).data.ignorePinnedTabs, false)
    const exportedTabsDisabled = await engine.exportProfiles([tabsId])
    assert.equal(exportedTabsDisabled[0].ignorePinnedTabs, false)
    const importedTabsDisabled = await engine.importProfiles(exportedTabsDisabled)
    assert.equal((await saved(importedTabsDisabled.ids[0])).data.ignorePinnedTabs, false)
    await engine.updateProfile(tabsId, { ignorePinnedTabs: true })
    const exportedTabsEnabled = await engine.exportProfiles([tabsId])
    assert.equal(exportedTabsEnabled[0].ignorePinnedTabs, true)
    const importedTabsEnabled = await engine.importProfiles(exportedTabsEnabled)
    assert.equal((await saved(importedTabsEnabled.ids[0])).data.ignorePinnedTabs, true)
    const { ignorePinnedTabs: _omitted, ...legacyTabs } = exportedTabsEnabled[0]
    const importedTabsLegacy = await engine.importProfiles([legacyTabs])
    assert.equal((await saved(importedTabsLegacy.ids[0])).data.ignorePinnedTabs, false)
    const tabsExplicitFalse = await engine.createProfile({ ...tabsSettings, ignorePinnedTabs: false })
    assert.equal((await saved(tabsExplicitFalse)).data.ignorePinnedTabs, false)

    // Reset delegates to account.reset() and clears ignoredBookmarks along with continuation/cache/mappings.
    const rawAccountsKey = 'curatorSync:accounts'
    const accountsMap = JSON.parse(stored[rawAccountsKey])
    accountsMap[tabsId].ignoredBookmarks = 3
    stored[rawAccountsKey] = JSON.stringify(accountsMap)
    stored[`curatorSync:bookmarks[${tabsId}].continuation`] = JSON.stringify({ strategy: 'default' })
    await engine.resetProfile(tabsId)
    assert.equal((await saved(tabsId)).data.ignoredBookmarks, 0)
    assert.equal(stored[`curatorSync:bookmarks[${tabsId}].continuation`], null)
  }))
