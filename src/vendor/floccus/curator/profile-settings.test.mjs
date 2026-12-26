import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { buildSyncEngine } from './build.mjs'

const syncStateBundle = await build({
  stdin: {
    contents: [
      "export { getSyncToolbarState } from './src/shared/sync/sync-toolbar-state.ts'",
      "export { summarizeSyncStatus } from './src/shared/sync/sync-status.ts'",
      "export { isSyncDue } from './src/vendor/floccus/src/lib/SyncSchedule.ts'",
    ].join('\n'),
    resolveDir: process.cwd(),
  },
  bundle: true, write: false, format: 'esm', platform: 'node',
})
const { getSyncToolbarState, summarizeSyncStatus, isSyncDue } = await import(
  `data:text/javascript;base64,${Buffer.from(syncStateBundle.outputFiles[0].text).toString('base64')}`
)

async function withEngine(run, options = {}) {
  const originalChrome = globalThis.chrome
  const originalFetch = globalThis.fetch
  const originalTimeout = globalThis.setTimeout
  const timers = []
  const timerDelays = []
  const stored = {}
  const redirect = 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/'
  const oauthState = {
    launches: 0,
    refreshToken: 'renewed-refresh',
    googleUser: 'Renewed Google',
    dropboxUser: 'Renewed Dropbox',
    dropboxAccountId: 'dbid:personal',
    onLaunch: null,
    onStorageGet: null,
    onStorageSet: null,
  }
  const nodes = [
    { id: '0', title: '' },
    { id: '1', parentId: '0', title: 'Bookmarks Bar' },
    { id: '2', parentId: '1', title: 'QA' },
    { id: '3', parentId: '1', title: 'QA-2' },
  ]
  globalThis.setTimeout = (...arguments_) => {
    timerDelays.push(arguments_[1])
    const timer = originalTimeout(...arguments_)
    timers.push(timer)
    return timer
  }
  globalThis.chrome = {
    runtime: { id: 'qa-extension' },
    bookmarks: {
      async getTree() {
        return [{ ...nodes[0], children: [{ ...nodes[1], children: [{ ...nodes[2], children: [] }, { ...nodes[3], children: [] }] }] }]
      },
      async get(id) {
        const node = nodes.find(node => node.id === id)
        if (!node) throw new Error('Folder not found')
        return [node]
      },
    },
    notifications: { clear: async () => true },
    identity: {
      getRedirectURL: () => redirect,
      async launchWebAuthFlow({ url }) {
        oauthState.launches++
        if (oauthState.onLaunch) await oauthState.onLaunch({ url, stored })
        const auth = new URL(url)
        return `${redirect}?code=code&state=${auth.searchParams.get('state')}`
      },
    },
    storage: { local: {
      async get(keys) {
        if (oauthState.onStorageGet) await oauthState.onStorageGet(keys)
        if (typeof keys === 'string') return { [keys]: stored[keys] }
        if (Array.isArray(keys)) return Object.fromEntries(keys.map(key => [key, stored[key]]))
        return Object.fromEntries(Object.entries(keys).map(([key, fallback]) => [key, stored[key] ?? fallback]))
      },
      async set(values) {
        if (oauthState.onStorageSet) await oauthState.onStorageSet(values)
        Object.assign(stored, structuredClone(values))
      },
      async remove(keys) { for (const key of Array.isArray(keys) ? keys : [keys]) delete stored[key] },
    } },
  }
  if (options.oauth) globalThis.fetch = async (url) => {
    if (String(url).endsWith('/token')) {
      return Response.json({ access_token: 'fixture-access', refresh_token: oauthState.refreshToken })
    }
    if (String(url).includes('googleapis.com')) {
      return Response.json({ user: { displayName: oauthState.googleUser } })
    }
    return Response.json({ account_id: oauthState.dropboxAccountId, name: { display_name: oauthState.dropboxUser } })
  }
  try {
    const { code } = await buildSyncEngine(options.oauth ? { oauth: options.oauth } : undefined)
    const { default: load } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
    const engine = load()
    await engine.start({ onLocalBookmarkCreate() {}, beforeLocalOverwrite: async () => {}, notificationIcon: 'fixture.png' })
    await run(engine, stored, { timers, timerDelays, oauthState })
  } finally {
    for (const timer of timers) clearTimeout(timer)
    globalThis.setTimeout = originalTimeout
    globalThis.fetch = originalFetch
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

test('changing the encryption passphrase, and only that, forgets that the file was encrypted', () =>
  withEngine(async (engine, stored) => {
    const key = 'curatorSync:accounts'
    const saved = id => JSON.parse(stored[key])[id]
    const mark = id => {
      const accounts = JSON.parse(stored[key])
      accounts[id].e2eeFile = 'marked'
      stored[key] = JSON.stringify(accounts)
    }
    const base = { localRoot: '2', url: 'https://fixture.invalid/', bookmark_file: 'a.xbel', enabled: false, syncIntervalEnabled: false }
    for (const [type, extra, field, unrelated] of [
      ['webdav', { username: 'qa', password: 'login', passphrase: 'one' }, 'passphrase', { password: 'new-login' }],
      ['s3', { bucket: 'qa', username: 'qa', password: 'login', passphrase: 'one' }, 'passphrase', { password: 'new-login' }],
      ['google-drive', { refreshToken: 'token', password: 'one' }, 'password', { label: 'Renamed' }],
      ['dropbox', { refreshToken: 'token', dropboxAccountId: 'dbid:qa', password: 'one' }, 'password', { label: 'Renamed' }],
    ]) {
      const id = await engine.createProfile({ ...base, ...extra, type })
      for (const value of ['two', '']) {
        mark(id)
        await engine.updateProfile(id, unrelated)
        assert.equal(saved(id).e2eeFile, 'marked', type)
        await engine.updateProfile(id, { [field]: value })
        assert.equal(saved(id).e2eeFile, null, `${type} ${field}=${value}`)
      }
      mark(id)
      const view = (await engine.listProfiles()).find(profile => profile.id === id)
      assert.equal('e2eeFile' in view.data, false)
      if (type === 'dropbox') assert.equal(saved(id).dropboxAccountId, 'dbid:qa')
    }
  }))

test('a folder inside the bookmarks file is validated, redacted and resets the profile only when it changes', () =>
  withEngine(async (engine, stored) => {
    const settings = { type: 'webdav', localRoot: '2', url: 'https://fixture.invalid/', bookmark_file: 'a.xbel', enabled: false, syncIntervalEnabled: false }
    const invalid = { message: '文件内文件夹需要以“/”开头，且不能以“/”结尾。' }
    for (const bookmark_file_folder of ['工作', '/工作/', '工作/', '//']) {
      await assert.rejects(engine.createProfile({ ...settings, bookmark_file_folder }), invalid)
      await assert.rejects(engine.importProfiles([{ ...settings, bookmark_file_folder }]), invalid)
    }
    const id = await engine.createProfile({ ...settings, bookmark_file_folder: ' /工作/文档 ' })
    const cacheKey = `curatorSync:bookmarks[${id}].cache`
    const folder = () => JSON.parse(stored['curatorSync:accounts'])[id].bookmark_file_folder
    assert.equal(folder(), '/工作/文档')
    const resets = async bookmark_file_folder => {
      stored[cacheKey] = 'from the last sync'
      await engine.updateProfile(id, { bookmark_file_folder })
      return stored[cacheKey] !== 'from the last sync'
    }
    assert.equal(await resets('/工作/文档'), false)
    await assert.rejects(resets('工作'), invalid)
    assert.equal(stored[cacheKey], 'from the last sync')
    assert.equal(await resets('/个人'), true)
    assert.equal(await resets(''), true)
    assert.equal(await resets('/'), false)
    assert.equal(await resets('/工作/文档'), true)
    const [exported] = await engine.exportProfiles([id])
    assert.equal(exported.bookmark_file_folder, '/工作/文档')
    stored['curatorSync:logs'] = [JSON.stringify({ bookmark_file_folder: '/别处', e2eeFile: '["webdav","https://fixture.invalid/","a.xbel"]' }), 'at /工作/文档']
    assert.doesNotMatch((await engine.getLogs(true)).join(' '), /工作|别处|a\.xbel/)
  }))

test('a folder setting that is not text is refused everywhere before anything is stored or requested', async () => {
  const originalFetch = globalThis.fetch
  let requests = 0
  globalThis.fetch = async () => { requests++; return new Response('', { status: 207 }) }
  try {
    await withEngine(async (engine, stored) => {
      const settings = { localRoot: '2', bookmark_file: 'a.xbel', enabled: false, syncIntervalEnabled: false }
      const services = [
        { ...settings, type: 'webdav', url: 'https://fixture.invalid/' },
        { ...settings, type: 's3', url: 'https://fixture.invalid/', bucket: 'qa', username: 'key', password: 'secret' },
      ]
      const invalid = { message: '文件内文件夹需要以“/”开头，且不能以“/”结尾。' }
      const ids = []
      for (const service of services) ids.push(await engine.createProfile({ ...service, bookmark_file_folder: '/Work' }))
      const before = structuredClone(stored)
      for (const bookmark_file_folder of [false, {}, ['/Work'], 123, null, 'bad/']) {
        for (const [index, service] of services.entries()) {
          const input = { ...service, bookmark_file_folder }
          await assert.rejects(engine.createProfile(input), invalid)
          await assert.rejects(engine.updateProfile(ids[index], { bookmark_file_folder }), invalid)
          await assert.rejects(engine.importProfiles([service, input]), invalid)
          await assert.rejects(engine.testConnection(input), invalid)
          await assert.rejects(engine.testConnection({ bookmark_file_folder }, ids[index]), invalid)
        }
      }
      assert.equal(requests, 0)
      assert.deepEqual(stored, before)

      await engine.updateProfile(ids[0], { bookmark_file_folder: undefined })
      const saved = () => JSON.parse(stored['curatorSync:accounts'])
      assert.equal(saved()[ids[0]].bookmark_file_folder, '/Work', 'an absent field leaves the setting alone')
      const legacy = await engine.importProfiles([services[0], { ...services[0], bookmark_file_folder: '/Work' }])
      assert.deepEqual(legacy.ids.map(id => saved()[id].bookmark_file_folder || ''), ['', '/Work'])
      await engine.testConnection({ ...services[0], bookmark_file_folder: '/Work' })
      assert.equal(requests, 1)
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('an export never contains the bookkeeping of this device', () =>
  withEngine(async (engine, stored) => {
    const key = 'curatorSync:accounts'
    const id = await engine.createProfile({ type: 'webdav', localRoot: 'tabs', url: 'https://fixture.invalid/', bookmark_file: 'a.xbel', enabled: false, syncIntervalEnabled: false })
    const accounts = JSON.parse(stored[key])
    Object.assign(accounts[id], { e2eeFile: 'e2ee-test', rematchTabs: true })
    stored[key] = JSON.stringify(accounts)
    const view = (await engine.listProfiles()).find(profile => profile.id === id)
    const [exported] = await engine.exportProfiles([id])
    for (const data of [view.data, exported]) {
      assert.equal('e2eeFile' in data, false)
      assert.equal('rematchTabs' in data, false)
      assert.equal(data.bookmark_file, 'a.xbel')
    }
    assert.equal(JSON.parse(stored[key])[id].e2eeFile, 'e2ee-test', 'the profile itself stays protected')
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

test('updateProfile clears stale error on credential or connection changes and preserves it on label-only edits', () =>
  withEngine(async (engine, stored) => {
    const now = 2_000_000
    const seedError = (id) => {
      const accounts = JSON.parse(stored['curatorSync:accounts'])
      accounts[id].error = 'E031：登录凭据已失效，请更新设置。'
      accounts[id].errorCount = 2
      accounts[id].isTransientError = false
      accounts[id].lastSync = now - 20 * 60 * 1000
      stored['curatorSync:accounts'] = JSON.stringify(accounts)
    }
    const read = id => JSON.parse(stored['curatorSync:accounts'])[id]

    const webdavId = await engine.createProfile({
      type: 'webdav',
      url: 'https://dav.example.invalid/remote/',
      localRoot: '2',
      username: 'alice',
      password: 'old-password',
      bookmark_file: 'bookmarks.xbel',
      bookmark_file_type: 'xbel',
      enabled: true,
      syncIntervalEnabled: true,
      syncInterval: 15,
      syncOnStartupEnabled: false,
    })
    seedError(webdavId)

    await engine.updateProfile(webdavId, { label: 'Renamed WebDAV' })
    assert.equal(read(webdavId).error, 'E031：登录凭据已失效，请更新设置。')
    assert.equal(read(webdavId).errorCount, 2)
    assert.equal(read(webdavId).isTransientError, false)

    await engine.updateProfile(webdavId, {
      type: 'webdav',
      label: 'Renamed WebDAV Again',
      url: 'https://dav.example.invalid/remote/',
      localRoot: '2',
      username: 'alice',
      bookmark_file: 'bookmarks.xbel',
      bookmark_file_type: 'xbel',
      includeCredentials: false,
      allowRedirects: false,
      enabled: true,
      syncIntervalEnabled: true,
      syncInterval: 15,
      syncOnStartupEnabled: false,
    })
    assert.equal(read(webdavId).error, 'E031：登录凭据已失效，请更新设置。')
    assert.equal(read(webdavId).errorCount, 2)
    assert.equal(read(webdavId).isTransientError, false)
    assert.equal(getSyncToolbarState(stored['curatorSync:accounts'], now).text, '!')
    assert.equal(summarizeSyncStatus(stored['curatorSync:accounts'], now).tone, 'error')
    assert.equal(isSyncDue(read(webdavId), now), false)

    for (const patch of [
      { password: 'new-password' },
      { passphrase: 'new-passphrase' },
      { url: 'https://dav2.example.invalid/remote/' },
      { username: 'bob' },
      { localRoot: '3' },
      { bookmark_file: 'next.xbel' },
      { bookmark_file_type: 'html' },
      { includeCredentials: true },
      { allowRedirects: true },
    ]) {
      seedError(webdavId)
      await engine.updateProfile(webdavId, patch)
      const current = read(webdavId)
      assert.equal(current.error, null, `expected error cleared for ${Object.keys(patch).join(',')}`)
      assert.equal(current.errorCount, 0)
      assert.equal(current.isTransientError, false)
      assert.equal(getSyncToolbarState(stored['curatorSync:accounts'], now).text, '')
      assert.notEqual(summarizeSyncStatus(stored['curatorSync:accounts'], now).state, 'attention')
      assert.equal(isSyncDue(current, now), true)
    }

    const s3Id = await engine.createProfile({
      type: 's3',
      url: 'https://s3.example.invalid/',
      region: 'us-east-1',
      bucket: 'marks',
      pathStyle: true,
      username: 'ak',
      password: 'sk',
      localRoot: '2',
      bookmark_file: 'bookmarks.xbel',
      enabled: false,
      syncIntervalEnabled: false,
      syncOnStartupEnabled: false,
    })
    for (const patch of [{ bucket: 'marks-2' }, { region: 'ap-east-1' }, { pathStyle: false }]) {
      seedError(s3Id)
      await engine.updateProfile(s3Id, patch)
      assert.equal(read(s3Id).error, null)
      assert.equal(read(s3Id).errorCount, 0)
      assert.equal(read(s3Id).isTransientError, false)
    }

    const gitId = await engine.createProfile({
      type: 'git',
      url: 'https://git.example.invalid/repo.git',
      branch: 'main',
      username: 'git-user',
      password: 'pat',
      localRoot: '2',
      bookmark_file: 'bookmarks.xbel',
      enabled: false,
      syncIntervalEnabled: false,
      syncOnStartupEnabled: false,
    })
    seedError(gitId)
    await engine.updateProfile(gitId, { branch: 'dev' })
    assert.equal(read(gitId).error, null)
    assert.equal(read(gitId).errorCount, 0)

    const ncId = await engine.createProfile({
      type: 'nextcloud-bookmarks',
      url: 'https://nc.example.invalid/',
      serverRoot: '/',
      username: 'nc',
      password: 'pw',
      localRoot: '2',
      enabled: false,
      syncIntervalEnabled: false,
      syncOnStartupEnabled: false,
    })
    seedError(ncId)
    await engine.updateProfile(ncId, { serverRoot: '/work' })
    assert.equal(read(ncId).error, null)

    const lwId = await engine.createProfile({
      type: 'linkwarden',
      url: 'https://lw.example.invalid/',
      serverFolder: 'Curator',
      password: 'token',
      localRoot: '2',
      enabled: false,
      syncIntervalEnabled: false,
      syncOnStartupEnabled: false,
    })
    seedError(lwId)
    await engine.updateProfile(lwId, { serverFolder: 'Curator-2' })
    assert.equal(read(lwId).error, null)

    const driveId = await engine.createProfile({
      type: 'google-drive',
      localRoot: '2',
      username: 'Old Drive',
      refreshToken: 'token-1',
      password: 'enc-1',
      bookmark_file: 'bookmarks.xbel',
      enabled: true,
      syncIntervalEnabled: true,
      syncInterval: 15,
      syncOnStartupEnabled: false,
    })
    seedError(driveId)
    await engine.updateProfile(driveId, { label: 'Same Token Rename', refreshToken: 'token-1' })
    assert.equal(read(driveId).error, 'E031：登录凭据已失效，请更新设置。')
    assert.equal(read(driveId).errorCount, 2)
    assert.equal(read(driveId).isTransientError, false)
    assert.equal(getSyncToolbarState(stored['curatorSync:accounts'], now).text, '!')
    assert.equal(isSyncDue(read(driveId), now), false)

    await engine.updateProfile(driveId, { label: 'Same Passphrase Rename', password: 'enc-1' })
    assert.equal(read(driveId).error, 'E031：登录凭据已失效，请更新设置。')
    assert.equal(read(driveId).errorCount, 2)

    await engine.updateProfile(driveId, { password: '' })
    assert.equal(read(driveId).error, null)
    assert.equal(read(driveId).errorCount, 0)

    seedError(driveId)
    await engine.updateProfile(driveId, { label: 'Empty Passphrase Still Empty', password: '' })
    assert.equal(read(driveId).error, 'E031：登录凭据已失效，请更新设置。')
    assert.equal(read(driveId).errorCount, 2)

    await engine.updateProfile(driveId, { refreshToken: 'token-2' })
    assert.equal(read(driveId).error, null)
    assert.equal(read(driveId).errorCount, 0)
    assert.equal(read(driveId).isTransientError, false)

    seedError(driveId)
    await engine.updateProfile(driveId, { refreshToken: null })
    assert.equal(read(driveId).error, null)
    assert.equal(read(driveId).errorCount, 0)

    seedError(webdavId)
    await engine.updateProfile(webdavId, { label: 'Same Password Rename', password: 'new-password', passphrase: 'new-passphrase' })
    assert.equal(read(webdavId).error, 'E031：登录凭据已失效，请更新设置。')
    assert.equal(read(webdavId).errorCount, 2)

    await engine.updateProfile(webdavId, { passphrase: '' })
    assert.equal(read(webdavId).error, null)
    assert.equal(read(webdavId).errorCount, 0)

    seedError(webdavId)
    await engine.updateProfile(webdavId, { password: '' })
    assert.equal(read(webdavId).error, null)
    assert.equal(read(webdavId).errorCount, 0)
  }))

test('authorize with started controller persists re-auth via maintainProfile, kicks schedule, and guards syncing or deleted profiles', () =>
  withEngine(
    async (engine, stored, { timers, oauthState }) => {
      const read = id => JSON.parse(stored['curatorSync:accounts'])[id]
      const driveId = await engine.createProfile({
        type: 'google-drive',
        localRoot: '2',
        username: 'Old Drive',
        refreshToken: 'old-drive-token',
        oauthClientId: 'publisher-google',
        bookmark_file: 'bookmarks.xbel',
        enabled: true,
        syncIntervalEnabled: true,
        syncInterval: 15,
        syncOnStartupEnabled: false,
      })
      const siblingId = await engine.createProfile({
        type: 'google-drive',
        localRoot: '3',
        username: 'Sibling Drive',
        refreshToken: 'sibling-token',
        oauthClientId: 'publisher-google',
        bookmark_file: 'sibling.xbel',
        enabled: false,
        syncIntervalEnabled: false,
        syncOnStartupEnabled: false,
      })
      const accounts = JSON.parse(stored['curatorSync:accounts'])
      accounts[driveId].error = 'E031：Google Drive 登录已失效，请重新连接 Google 账号。'
      accounts[driveId].errorCount = 2
      accounts[driveId].isTransientError = false
      stored['curatorSync:accounts'] = JSON.stringify(accounts)

      const timersBefore = timers.length
      oauthState.refreshToken = 'reauth-drive-token'
      oauthState.googleUser = 'Fresh Drive User'
      await engine.authorize('google-drive', { clientId: 'custom-google', clientSecret: 'custom-secret' }, driveId)
      assert.ok(timers.length > timersBefore, 're-auth should trigger controller.kick()')
      assert.equal(read(siblingId).refreshToken, null)
      assert.equal(read(driveId).refreshToken, 'reauth-drive-token')
      assert.equal(read(driveId).username, 'Fresh Drive User')
      assert.equal(read(driveId).error, null)
      assert.equal(read(driveId).errorCount, 0)
      assert.equal(read(driveId).isTransientError, false)

      const syncingMap = JSON.parse(stored['curatorSync:accounts'])
      syncingMap[driveId].syncing = 0.5
      stored['curatorSync:accounts'] = JSON.stringify(syncingMap)
      const launchesBeforeBusy = oauthState.launches
      await assert.rejects(
        () => engine.authorize('google-drive', undefined, driveId),
        /这项同步正在运行，请先取消或等待完成。/
      )
      assert.equal(oauthState.launches, launchesBeforeBusy)

      const idleMap = JSON.parse(stored['curatorSync:accounts'])
      idleMap[driveId].syncing = false
      stored['curatorSync:accounts'] = JSON.stringify(idleMap)
      oauthState.onLaunch = async () => {
        await engine.deleteProfile(driveId)
      }
      await assert.rejects(() => engine.authorize('google-drive', undefined, driveId))
      assert.equal(Object.hasOwn(JSON.parse(stored['curatorSync:accounts']), driveId), false)

      // Interleaving: pause deleteProfile inside accounts lock read, let authorize finish OAuth, then release delete.
      const racedId = await engine.createProfile({
        type: 'google-drive',
        localRoot: '2',
        username: 'Race Drive',
        refreshToken: 'race-old-token',
        oauthClientId: 'custom-google',
        bookmark_file: 'race.xbel',
        enabled: false,
        syncIntervalEnabled: false,
        syncOnStartupEnabled: false,
      })
      const accountsBeforeRace = JSON.parse(stored['curatorSync:accounts'])
      accountsBeforeRace[racedId].error = 'E031：race stale error'
      accountsBeforeRace[racedId].errorCount = 1
      accountsBeforeRace[siblingId].refreshToken = 'sibling-live-token'
      stored['curatorSync:accounts'] = JSON.stringify(accountsBeforeRace)

      const accountWrites = []
      oauthState.onStorageSet = async (values) => {
        if ('curatorSync:accounts' in values) {
          accountWrites.push(Object.hasOwn(JSON.parse(values['curatorSync:accounts']), racedId))
        }
      }
      let releaseLaunch
      const launchReached = new Promise((resolve) => {
        oauthState.onLaunch = async () => {
          resolve()
          await new Promise((done) => { releaseLaunch = done })
        }
      })
      const authPromise = engine.authorize('google-drive', { clientId: 'race-client', clientSecret: 'race-secret' }, racedId)
      await launchReached

      // Pause the 4th accounts read (inside deleteAccountData's changeEntry lock after Account.get & cancelSync).
      let pauseDeleteRead = true
      let deleteReads = 0
      let releaseDeleteRead
      const deletePausedInLock = new Promise((resolve) => {
        oauthState.onStorageGet = async (keys) => {
          if (pauseDeleteRead && keys === 'curatorSync:accounts') {
            deleteReads++
            if (deleteReads === 4) {
              pauseDeleteRead = false
              resolve()
              await new Promise((done) => { releaseDeleteRead = done })
            }
          }
        }
      })
      const deletePromise = engine.deleteProfile(racedId)
      await deletePausedInLock

      releaseLaunch()
      // Let authorize progress up to the commit/accounts lock while deleteProfile holds storageLock('accounts').
      for (let tick = 0; tick < 20; tick++) await Promise.resolve()
      releaseDeleteRead()

      await deletePromise
      await assert.rejects(() => authPromise, /这项同步已不存在。/)
      assert.equal(Object.hasOwn(JSON.parse(stored['curatorSync:accounts']), racedId), false)
      assert.equal(accountWrites.at(-1), false, 'deleted profile must never be resurrected by late authorize write')
      assert.equal(read(siblingId).refreshToken, 'sibling-live-token')
      assert.notEqual(stored['curatorSync:oauthClients']?.['google-drive']?.clientId, 'race-client')
    },
    {
      oauth: {
        extensionId: 'qa-extension',
        clients: {
          'google-drive': { clientId: 'publisher-google', clientSecret: 'publisher-secret' },
          dropbox: { clientId: 'publisher-dropbox' },
        },
      },
    }
  ))

test('changedClient serializes with sibling updateProfile, guards busy siblings, writes atomically, and avoids post-write reads', () =>
  withEngine(
    async (engine, stored, { timerDelays, oauthState }) => {
      const read = id => JSON.parse(stored['curatorSync:accounts'])[id]
      const targetId = await engine.createProfile({
        type: 'google-drive',
        localRoot: '2',
        label: 'Target Drive',
        username: 'Old Target',
        refreshToken: 'target-old-token',
        oauthClientId: 'publisher-google',
        bookmark_file: 'target.xbel',
        enabled: true,
        syncIntervalEnabled: true,
        syncInterval: 15,
        syncOnStartupEnabled: false,
      })
      const siblingId = await engine.createProfile({
        type: 'google-drive',
        localRoot: '2',
        label: 'Original Sibling',
        username: 'Sibling User',
        refreshToken: 'sibling-old-token',
        oauthClientId: 'publisher-google',
        bookmark_file: 'sibling.xbel',
        enabled: false,
        syncIntervalEnabled: false,
        syncOnStartupEnabled: false,
      })
      const setAccounts = (mutator) => {
        const map = JSON.parse(stored['curatorSync:accounts'])
        mutator(map)
        stored['curatorSync:accounts'] = JSON.stringify(map)
      }
      setAccounts((map) => {
        map[targetId].error = 'E031：stale target error'
        map[targetId].errorCount = 2
        map[targetId].isTransientError = false
      })
      // Warm Account.cache for both target and sibling.
      await engine.listProfiles()

      // Blocker #1A: Pause accounts write during changedClient while sibling concurrently renames via updateProfile.
      let releaseAuthWrite
      let authWritePaused = false
      const authWriteHit = new Promise((resolve) => {
        oauthState.onStorageSet = async (values) => {
          if (!authWritePaused && 'curatorSync:accounts' in values) {
            authWritePaused = true
            resolve(Object.keys(values))
            await new Promise((done) => { releaseAuthWrite = done })
          }
        }
      })
      oauthState.refreshToken = 'custom-a-token'
      oauthState.googleUser = 'Custom A User'
      const authPromise = engine.authorize('google-drive', { clientId: 'custom-a', clientSecret: 'secret-a' }, targetId)
      const atomicWriteKeys = await authWriteHit
      assert.equal(atomicWriteKeys.includes('curatorSync:accounts'), true)
      assert.equal(atomicWriteKeys.includes('curatorSync:oauthClients'), true, 'accounts and oauthClients must commit in one storage.local.set call')

      const siblingUpdatePromise = engine.updateProfile(siblingId, { label: 'Sibling Renamed During Auth' })
      for (let tick = 0; tick < 12; tick++) await Promise.resolve()
      releaseAuthWrite()

      await Promise.all([authPromise, siblingUpdatePromise])
      assert.equal(read(siblingId).label, 'Sibling Renamed During Auth', 'sibling rename must be preserved')
      assert.equal(read(siblingId).refreshToken, null, 'sibling old refreshToken must stay cleared after concurrent updateProfile')
      assert.equal(read(targetId).refreshToken, 'custom-a-token')
      assert.equal(read(targetId).error, null)
      assert.equal(stored['curatorSync:oauthClients']?.['google-drive']?.clientId, 'custom-a')

      // Blocker #1B: Busy/syncing sibling rejects changedClient both pre-OAuth and mid-OAuth with zero writes.
      oauthState.onStorageSet = null
      setAccounts((map) => {
        map[siblingId].refreshToken = 'sibling-busy-token'
        map[siblingId].syncing = 0.4
      })
      const launchesBeforeBusy = oauthState.launches
      await assert.rejects(
        () => engine.authorize('google-drive', { clientId: 'custom-busy-pre', clientSecret: 'secret-busy' }, targetId),
        /这项同步正在运行，请先取消或等待完成。/
      )
      assert.equal(oauthState.launches, launchesBeforeBusy)
      assert.equal(read(siblingId).refreshToken, 'sibling-busy-token')
      assert.equal(stored['curatorSync:oauthClients']?.['google-drive']?.clientId, 'custom-a')

      setAccounts((map) => { map[siblingId].syncing = false })
      oauthState.onLaunch = async () => {
        setAccounts((map) => { map[siblingId].syncing = 0.5 })
      }
      await assert.rejects(
        () => engine.authorize('google-drive', { clientId: 'custom-busy-mid', clientSecret: 'secret-busy' }, targetId),
        /这项同步正在运行，请先取消或等待完成。/
      )
      oauthState.onLaunch = null
      assert.equal(read(siblingId).refreshToken, 'sibling-busy-token')
      assert.equal(stored['curatorSync:oauthClients']?.['google-drive']?.clientId, 'custom-a')
      setAccounts((map) => { map[siblingId].syncing = false })

      // Blocker #2: Client write failure while sibling concurrently renames must keep rename and preserve original client/tokens.
      let releaseFailWrite
      let failWriteHit = false
      const failWritePaused = new Promise((resolve) => {
        oauthState.onStorageSet = async (values) => {
          if (!failWriteHit && 'curatorSync:oauthClients' in values) {
            failWriteHit = true
            resolve()
            await new Promise((done) => { releaseFailWrite = done })
            throw new Error('oauthClients atomic write failed')
          }
        }
      })
      oauthState.refreshToken = 'failed-client-token'
      const failingAuth = engine.authorize('google-drive', { clientId: 'custom-fail', clientSecret: 'secret-fail' }, targetId)
      await failWritePaused
      const concurrentRename = engine.updateProfile(siblingId, { label: 'Kept After Client Fail' })
      for (let tick = 0; tick < 12; tick++) await Promise.resolve()
      releaseFailWrite()

      await assert.rejects(() => failingAuth, /oauthClients atomic write failed/)
      await concurrentRename
      assert.equal(read(siblingId).label, 'Kept After Client Fail', 'concurrent sibling rename must not be overwritten by rollback')
      assert.equal(read(siblingId).refreshToken, 'sibling-busy-token')
      assert.equal(read(targetId).refreshToken, 'custom-a-token')
      assert.equal(stored['curatorSync:oauthClients']?.['google-drive']?.clientId, 'custom-a')

      // Blocker #3: Injecting a storage read failure immediately after commit write must not fail authorize or skip kick().
      let commitWriteDone = false
      let postWriteReadCount = 0
      oauthState.onStorageSet = async (values) => {
        if ('curatorSync:accounts' in values && 'curatorSync:oauthClients' in values) {
          commitWriteDone = true
        }
      }
      oauthState.onStorageGet = async (keys) => {
        if (commitWriteDone && keys === 'curatorSync:accounts') {
          postWriteReadCount++
          throw new Error('post-write accounts read rejected')
        }
      }
      const kicksBefore = timerDelays.filter(delay => delay === 3000).length
      oauthState.refreshToken = 'post-write-no-read-token'
      oauthState.googleUser = 'No Post Read User'
      const postReadResult = await engine.authorize('google-drive', { clientId: 'custom-c', clientSecret: 'secret-c' }, targetId)
      assert.equal(postReadResult.refreshToken, 'post-write-no-read-token')
      assert.equal(postWriteReadCount, 0, 'authorize must sync cache from committed data without extra post-write storage reads')
      assert.ok(timerDelays.filter(delay => delay === 3000).length > kicksBefore, 'controller.kick() must be invoked after commit')
      assert.equal(read(targetId).refreshToken, 'post-write-no-read-token')
      assert.equal(read(targetId).username, 'No Post Read User')
      assert.equal(read(siblingId).refreshToken, null)
      assert.equal(stored['curatorSync:oauthClients']?.['google-drive']?.clientId, 'custom-c')
      oauthState.onStorageGet = null
      oauthState.onStorageSet = null
    },
    {
      oauth: {
        extensionId: 'qa-extension',
        clients: {
          'google-drive': { clientId: 'publisher-google', clientSecret: 'publisher-secret' },
          dropbox: { clientId: 'publisher-dropbox' },
        },
      },
    }
  ))
