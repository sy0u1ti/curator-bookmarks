/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { build } from 'esbuild'
import { buildSyncEngine } from './build.mjs'

const result = await build({ entryPoints: ['src/vendor/floccus/curator/oauth.ts'], bundle: true, write: false, format: 'esm', platform: 'node' })
const { authorizeOAuth } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)
const syncStateResult = await build({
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
  `data:text/javascript;base64,${Buffer.from(syncStateResult.outputFiles[0].text).toString('base64')}`
)
const redirect = 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/'
const client = { clientId: 'fixture-client', clientSecret: 'fixture-secret' }

async function scenario(type, options = {}, run = authorizeOAuth) {
  const originalChrome = globalThis.chrome
  const originalFetch = globalThis.fetch
  const calls = []
  let auth
  globalThis.chrome = { identity: {
    getRedirectURL: () => redirect,
    launchWebAuthFlow: async ({ url, interactive }) => {
      assert.equal(interactive, true)
      auth = new URL(url)
      if (options.cancel) throw new Error('The user did not approve access.')
      return options.callback?.(auth) ?? `${redirect}?code=fixture-code&state=${auth.searchParams.get('state')}`
    }
  } }
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    if (String(url).endsWith('/token')) {
      const params = new URLSearchParams(init.body)
      assert.equal(auth.searchParams.get('code_challenge_method'), 'S256')
      assert.equal(auth.searchParams.get('code_challenge'), createHash('sha256').update(params.get('code_verifier')).digest('base64url'))
      assert.equal(params.get('redirect_uri'), redirect)
      assert.equal(params.get('client_id'), client.clientId)
      assert.equal(params.get('client_secret'), type === 'google-drive' ? client.clientSecret : null)
      return Response.json(options.credentials ?? { access_token: 'fixture-access', refresh_token: 'fixture-refresh' }, { status: options.tokenStatus ?? 200 })
    }
    if (type === 'dropbox') {
      assert.equal(init.method, 'POST')
      assert.equal(init.headers['Content-Type'], 'application/json')
      assert.equal(init.body, 'null', 'Dropbox requires a JSON null request body for current_account')
    }
    return Response.json(options.account ?? (type === 'google-drive'
      ? { user: { displayName: 'Test Google' } }
      : { account_id: 'dbid:personal', name: { display_name: 'Test Dropbox' } }))
  }
  try {
    return await run(type, client, calls)
  } finally {
    globalThis.chrome = originalChrome
    globalThis.fetch = originalFetch
  }
}

for (const provider of ['google-drive', 'dropbox']) {
  test(`${provider}: S256 authorization, token exchange and account lookup`, async () => {
    assert.deepEqual(await scenario(provider), {
      refreshToken: 'fixture-refresh', username: provider === 'google-drive' ? 'Test Google' : 'Test Dropbox',
      ...(provider === 'dropbox' ? { dropboxAccountId: 'dbid:personal' } : {})
    })
  })
}

test('Dropbox workspaces with identical email and display name keep distinct account IDs', async () => {
  const shared = { name: { display_name: 'Same Name' }, email: 'shared@example.invalid' }
  for (const account_id of ['dbid:personal', 'dbid:work']) {
    const login = await scenario('dropbox', { account: { ...shared, account_id } })
    assert.deepEqual(login, { refreshToken: 'fixture-refresh', username: 'Same Name', dropboxAccountId: account_id })
  }
  for (const account_id of [undefined, null, '', '   ', 123]) {
    await assert.rejects(scenario('dropbox', { account: { ...shared, account_id } }), /account_id/)
  }
  await assert.rejects(scenario('dropbox', {
    credentials: { access_token: 'access', refresh_token: 'refresh', account_id: 'dbid:work' }
  }), /Dropbox 账号不一致/)
})

test('wrong callback origin, path and state are rejected before any token request', async () => {
  for (const callback of [
    auth => `https://other.chromiumapp.org/?code=fixture-code&state=${auth.searchParams.get('state')}`,
    auth => `${redirect}other?code=fixture-code&state=${auth.searchParams.get('state')}`,
    () => `${redirect}?code=fixture-code&state=wrong`
  ]) {
    await scenario('google-drive', { callback }, async (type, client, calls) => {
      await assert.rejects(() => authorizeOAuth(type, client), /校验失败/)
      assert.equal(calls.length, 0)
    })
  }
})

test('closing or declining consent never exchanges a code', async () => {
  for (const options of [
    { cancel: true },
    { callback: auth => `${redirect}?error=access_denied&state=${auth.searchParams.get('state')}` }
  ]) {
    await scenario('google-drive', options, async (type, client, calls) => {
      await assert.rejects(() => authorizeOAuth(type, client), /已取消 Google 登录/)
      assert.equal(calls.length, 0)
    })
  }
})

test('token errors identify publisher setup without leaking provider response text', async () => {
  await scenario('google-drive', {
    tokenStatus: 401, credentials: { error: 'invalid_client', error_description: 'private-provider-detail' }
  }, async (type, client) => {
    await assert.rejects(() => authorizeOAuth(type, client), error => {
      assert.match(error.message, /扩展发行方/)
      assert.doesNotMatch(error.message, /private-provider-detail/)
      return true
    })
  })
  await assert.rejects(() => scenario('dropbox', { credentials: { access_token: 'without-refresh' } }), /重新登录/)
})

test('the real engine uses bundled clients, commits custom clients only after success and checks its extension identity', async () => {
  const { code } = await buildSyncEngine({
    oauth: {
      extensionId: 'qa-extension',
      clients: {
        'google-drive': { clientId: 'publisher-google', clientSecret: 'publisher-secret' },
        dropbox: { clientId: 'publisher-dropbox' }
      }
    }
  })
  const load = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default
  const originalChrome = globalThis.chrome
  const originalFetch = globalThis.fetch
  const stored = {}
  let cancel = false
  let logins = 0
  const tokens = []
  globalThis.chrome = {
    runtime: { id: 'qa-extension' },
    storage: { local: {
      async get(keys) {
        if (typeof keys === 'string') return { [keys]: stored[keys] }
        if (Array.isArray(keys)) return Object.fromEntries(keys.map(key => [key, stored[key]]))
        return Object.fromEntries(Object.entries(keys).map(([key, fallback]) => [key, stored[key] ?? fallback]))
      },
      async set(values) { Object.assign(stored, structuredClone(values)) },
      async remove(keys) { for (const key of Array.isArray(keys) ? keys : [keys]) delete stored[key] }
    } },
    identity: {
      getRedirectURL: () => redirect,
      async launchWebAuthFlow({ url }) {
        logins++
        if (cancel) throw new Error('The user did not approve access.')
        const auth = new URL(url)
        return `${redirect}?code=code&state=${auth.searchParams.get('state')}`
      }
    }
  }
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith('/token')) {
      tokens.push(new URLSearchParams(init.body))
      return Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh' })
    }
    return Response.json({ user: { displayName: 'Fixture' }, name: { display_name: 'Fixture' }, account_id: 'dbid:work' })
  }
  try {
    const engine = load()
    const settings = await engine.getOAuthSettings()
    assert.equal(settings.clients['google-drive'].source, 'bundled')
    assert.equal(settings.clients['google-drive'].available, true)
    assert.doesNotMatch(JSON.stringify(settings), /publisher-secret/)
    await engine.authorize('google-drive')
    assert.equal(tokens.at(-1).get('client_id'), 'publisher-google')
    assert.equal(tokens.at(-1).get('client_secret'), 'publisher-secret')
    assert.equal((await engine.authorize('dropbox')).dropboxAccountId, 'dbid:work')
    assert.equal(tokens.at(-1).get('client_id'), 'publisher-dropbox')
    assert.equal(stored['curatorSync:oauthClients'], undefined, 'default login must not convert publisher settings into custom overrides')

    cancel = true
    await assert.rejects(() => engine.authorize('google-drive', { clientId: 'custom-google', clientSecret: 'custom-secret' }), /已取消/)
    assert.equal((await engine.getOAuthSettings()).clients['google-drive'].source, 'bundled')
    cancel = false
    await engine.authorize('google-drive', { clientId: 'custom-google', clientSecret: 'custom-secret' })
    assert.equal(stored['curatorSync:oauthClients']['google-drive'].clientId, 'custom-google')
    assert.equal((await engine.getOAuthSettings()).clients['google-drive'].source, 'custom')
    const before = logins
    await assert.rejects(() => engine.authorize('google-drive', { clientId: 'different-client' }), /这个 Google 客户端的密钥/)
    assert.equal(logins, before, 'a secret must never be reused for a different client id')
    await engine.authorize('google-drive')
    assert.equal(tokens.at(-1).get('client_id'), 'custom-google', 'existing custom installations remain usable')

    delete stored['curatorSync:oauthClients']
    globalThis.chrome.runtime.id = 'another-extension'
    assert.equal((await engine.getOAuthSettings()).clients['google-drive'].available, false)
    await assert.rejects(() => engine.authorize('google-drive'), /扩展身份不一致/)
  } finally {
    globalThis.chrome = originalChrome
    globalThis.fetch = originalFetch
  }
})

async function withOAuthEngine(run, options = {}) {
  const { code } = await buildSyncEngine({
    oauth: {
      extensionId: 'qa-extension',
      clients: {
        'google-drive': { clientId: 'publisher-google', clientSecret: 'publisher-secret' },
        dropbox: { clientId: 'publisher-dropbox' },
      },
    },
  })
  const load = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default
  const originalChrome = globalThis.chrome
  const originalFetch = globalThis.fetch
  const stored = {}
  const state = {
    launches: 0,
    cancel: false,
    failToken: false,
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
  ]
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
    storage: { local: {
      async get(keys) {
        if (state.onStorageGet) await state.onStorageGet(keys)
        if (typeof keys === 'string') return { [keys]: stored[keys] }
        if (Array.isArray(keys)) return Object.fromEntries(keys.map(key => [key, stored[key]]))
        return Object.fromEntries(Object.entries(keys).map(([key, fallback]) => [key, stored[key] ?? fallback]))
      },
      async set(values) {
        if (state.onStorageSet) await state.onStorageSet(values)
        Object.assign(stored, structuredClone(values))
      },
      async remove(keys) { for (const key of Array.isArray(keys) ? keys : [keys]) delete stored[key] },
    } },
    identity: {
      getRedirectURL: () => redirect,
      async launchWebAuthFlow({ url }) {
        state.launches++
        if (state.onLaunch) await state.onLaunch({ url, stored })
        if (state.cancel) throw new Error('The user did not approve access.')
        const auth = new URL(url)
        return `${redirect}?code=code&state=${auth.searchParams.get('state')}`
      },
    },
  }
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/token')) {
      if (state.failToken) {
        return Response.json({ error: 'invalid_grant' }, { status: 400 })
      }
      return Response.json({ access_token: 'fixture-access', refresh_token: state.refreshToken })
    }
    if (String(url).includes('googleapis.com')) {
      return Response.json({ user: { displayName: state.googleUser } })
    }
    return Response.json({ account_id: state.dropboxAccountId, name: { display_name: state.dropboxUser } })
  }
  const readAccounts = () => JSON.parse(stored['curatorSync:accounts'] || '{}')
  const writeAccounts = (accounts) => { stored['curatorSync:accounts'] = JSON.stringify(accounts) }
  try {
    const engine = load()
    if (options.start) {
      await engine.start({ onLocalBookmarkCreate() {}, beforeLocalOverwrite: async () => {}, notificationIcon: 'fixture.png' })
    }
    await run({ engine, stored, state, readAccounts, writeAccounts })
  } finally {
    globalThis.chrome = originalChrome
    globalThis.fetch = originalFetch
  }
}

for (const adapter of ['google-drive', 'dropbox']) {
  test(`${adapter}: re-authorizing an errored profile persists new credentials, clears errors and unblocks toolbar/popup/schedule`, () =>
    withOAuthEngine(async ({ engine, stored, state, readAccounts, writeAccounts }) => {
      const staleError = adapter === 'google-drive'
        ? 'E031：Google Drive 登录已失效，请重新连接 Google 账号。'
        : 'E031：Dropbox 登录已失效，请重新连接 Dropbox 账号。'
      const now = 2_000_000
      writeAccounts({
        acc1: {
          type: adapter,
          localRoot: '2',
          bookmark_file: 'bookmarks.xbel',
          username: 'Old User',
          refreshToken: 'stale-refresh',
          ...(adapter === 'dropbox' ? { dropboxAccountId: 'dbid:personal' } : {}),
          enabled: true,
          syncIntervalEnabled: true,
          syncInterval: 15,
          lastSync: now - 20 * 60 * 1000,
          error: staleError,
          errorCount: 2,
          isTransientError: false,
        },
      })
      assert.equal(getSyncToolbarState(stored['curatorSync:accounts'], now).text, '!')
      assert.equal(summarizeSyncStatus(stored['curatorSync:accounts'], now).state, 'attention')
      assert.equal(summarizeSyncStatus(stored['curatorSync:accounts'], now).tone, 'error')
      assert.equal(isSyncDue(readAccounts().acc1, now), false)

      state.refreshToken = 'fresh-refresh-token'
      const authResult = await engine.authorize(adapter, undefined, 'acc1')
      assert.equal(authResult.refreshToken, 'fresh-refresh-token')

      const updated = readAccounts().acc1
      assert.equal(updated.refreshToken, 'fresh-refresh-token')
      assert.equal(updated.username, adapter === 'google-drive' ? 'Renewed Google' : 'Renewed Dropbox')
      if (adapter === 'dropbox') assert.equal(updated.dropboxAccountId, 'dbid:personal')
      assert.equal(updated.error, null)
      assert.equal(updated.errorCount, 0)
      assert.equal(updated.isTransientError, false)

      assert.equal(getSyncToolbarState(stored['curatorSync:accounts'], now).text, '')
      const summary = summarizeSyncStatus(stored['curatorSync:accounts'], now)
      assert.notEqual(summary.state, 'attention')
      assert.notEqual(summary.tone, 'error')
      assert.equal(isSyncDue(updated, now), true)
    }))
}

test('re-authorizing with changedClient clears sibling refreshToken while keeping target new token and cleared error', () =>
  withOAuthEngine(async ({ engine, state, readAccounts, writeAccounts }) => {
    writeAccounts({
      target: {
        type: 'google-drive',
        localRoot: '2',
        bookmark_file: 'bookmarks.xbel',
        username: 'Old Target',
        refreshToken: 'old-target-token',
        error: 'E031：Google Drive 登录已失效，请重新连接 Google 账号。',
        errorCount: 2,
        isTransientError: false,
      },
      sibling: {
        type: 'google-drive',
        localRoot: '2',
        bookmark_file: 'other.xbel',
        username: 'Sibling User',
        refreshToken: 'sibling-old-token',
        error: null,
        errorCount: 0,
        isTransientError: false,
      },
      otherProvider: {
        type: 'dropbox',
        localRoot: '2',
        bookmark_file: 'dropbox.xbel',
        username: 'Dropbox User',
        dropboxAccountId: 'dbid:personal',
        refreshToken: 'dropbox-untouched-token',
      },
    })
    state.refreshToken = 'custom-client-new-token'
    state.googleUser = 'Custom Target'
    await engine.authorize('google-drive', { clientId: 'custom-google-id', clientSecret: 'custom-google-secret' }, 'target')

    const accounts = readAccounts()
    assert.equal(accounts.sibling.refreshToken, null)
    assert.equal(accounts.otherProvider.refreshToken, 'dropbox-untouched-token')
    assert.equal(accounts.target.refreshToken, 'custom-client-new-token')
    assert.equal(accounts.target.username, 'Custom Target')
    assert.equal(accounts.target.error, null)
    assert.equal(accounts.target.errorCount, 0)
    assert.equal(accounts.target.isTransientError, false)
  }))

test('failed, cancelled, or mismatched Dropbox re-auth preserves existing credentials and error', () =>
  withOAuthEngine(async ({ engine, state, readAccounts, writeAccounts }) => {
    const initial = {
      type: 'dropbox',
      localRoot: '2',
      bookmark_file: 'bookmarks.xbel',
      username: 'Original Dropbox',
      dropboxAccountId: 'dbid:personal',
      refreshToken: 'original-token',
      error: 'E031：Dropbox 登录已失效，请重新连接 Dropbox 账号。',
      errorCount: 2,
      isTransientError: false,
    }
    writeAccounts({ db1: initial })

    state.cancel = true
    await assert.rejects(() => engine.authorize('dropbox', undefined, 'db1'), /已取消 Dropbox 登录/)
    assert.deepEqual(readAccounts().db1, initial)

    state.cancel = false
    state.failToken = true
    await assert.rejects(() => engine.authorize('dropbox', undefined, 'db1'), /无法取得 Dropbox 账号授权/)
    assert.deepEqual(readAccounts().db1, initial)

    state.failToken = false
    state.dropboxAccountId = 'dbid:different-workspace'
    await assert.rejects(() => engine.authorize('dropbox', undefined, 'db1'), /Dropbox 账号不一致/)
    assert.deepEqual(readAccounts().db1, initial)
  }))

test('re-auth rejects syncing profiles before OAuth and never resurrects profiles deleted during OAuth', () =>
  withOAuthEngine(async ({ engine, state, readAccounts, writeAccounts }) => {
    writeAccounts({
      busy: {
        type: 'google-drive',
        localRoot: '2',
        bookmark_file: 'bookmarks.xbel',
        username: 'Busy User',
        refreshToken: 'old-token',
        syncing: 0.4,
        error: 'E031：old error',
        errorCount: 1,
      },
      wrongType: {
        type: 'dropbox',
        localRoot: '2',
        bookmark_file: 'bookmarks.xbel',
        dropboxAccountId: 'dbid:personal',
        refreshToken: 'db-token',
      },
      ephemeral: {
        type: 'google-drive',
        localRoot: '2',
        bookmark_file: 'bookmarks.xbel',
        username: 'Soon Deleted',
        refreshToken: 'old-ephemeral',
        error: 'E031：old error',
        errorCount: 2,
      },
    })

    await assert.rejects(() => engine.authorize('google-drive', undefined, 'busy'), /这项同步正在运行，请先取消或等待完成。/)
    await assert.rejects(
      () => engine.authorize('google-drive', undefined, 'wrongType'),
      { message: '目标同步配置的同步方式与本次登录方式不一致，未更新授权，请重新打开对应配置再登录。' }
    )
    await assert.rejects(() => engine.authorize('google-drive', undefined, 'missing-id'))
    assert.equal(state.launches, 0)
    assert.equal(readAccounts().busy.refreshToken, 'old-token')
    assert.equal(readAccounts().busy.error, 'E031：old error')

    state.onLaunch = async () => {
      const accounts = readAccounts()
      delete accounts.ephemeral
      writeAccounts(accounts)
    }
    await assert.rejects(() => engine.authorize('google-drive', undefined, 'ephemeral'))
    assert.equal(Object.hasOwn(readAccounts(), 'ephemeral'), false, 'deleted profile must not be resurrected')
  }))

test('concurrent authorize calls acquire exclusive lock before the first await and release on early failure', () =>
  withOAuthEngine(async ({ engine, stored, state, readAccounts, writeAccounts }) => {
    writeAccounts({
      acc1: {
        type: 'google-drive',
        localRoot: '2',
        bookmark_file: 'bookmarks.xbel',
        username: 'Old User',
        refreshToken: 'stale-token',
        error: 'E031：old error',
        errorCount: 2,
        isTransientError: false,
      },
    })
    let releaseFirstRead
    const firstReadPaused = new Promise((resolve) => {
      let seen = false
      state.onStorageGet = async (keys) => {
        if (!seen && (keys === 'curatorSync:oauthClients' || (Array.isArray(keys) && keys.includes('curatorSync:oauthClients')))) {
          seen = true
          resolve()
          await new Promise((done) => { releaseFirstRead = done })
        }
      }
    })
    state.refreshToken = 'default-client-token'
    state.googleUser = 'Default Client User'
    const first = engine.authorize('google-drive', undefined, 'acc1')
    await firstReadPaused
    const second = engine.authorize('google-drive', { clientId: 'custom-b', clientSecret: 'secret-b' }, 'acc1')
    await assert.rejects(() => second, /已有账号正在授权/)
    releaseFirstRead()
    const result = await first
    assert.equal(result.refreshToken, 'default-client-token')
    assert.equal(state.launches, 1)
    assert.equal(stored['curatorSync:oauthClients'], undefined)
    assert.equal(readAccounts().acc1.refreshToken, 'default-client-token')
    assert.equal(readAccounts().acc1.error, null)

    state.onStorageGet = null
    await assert.rejects(() => engine.authorize('google-drive', undefined, 'missing-id'), /已不存在/)
    state.refreshToken = 'after-early-error-token'
    await engine.authorize('google-drive', undefined, 'acc1')
    assert.equal(readAccounts().acc1.refreshToken, 'after-early-error-token')
  }))

test('changedClient re-auth rolls back or skips client and sibling writes on storage rejection or mid-OAuth busy', () =>
  withOAuthEngine(async ({ engine, stored, state, readAccounts, writeAccounts }) => {
    const seed = () => {
      delete stored['curatorSync:oauthClients']
      writeAccounts({
        target: {
          type: 'google-drive',
          localRoot: '2',
          bookmark_file: 'bookmarks.xbel',
          username: 'Old Target',
          refreshToken: 'old-target-token',
          error: 'E031：stale error',
          errorCount: 2,
          isTransientError: false,
        },
        sibling: {
          type: 'google-drive',
          localRoot: '2',
          bookmark_file: 'sibling.xbel',
          username: 'Sibling User',
          refreshToken: 'sibling-token',
          error: null,
          errorCount: 0,
          isTransientError: false,
        },
      })
    }

    // Reject accounts write: neither client config nor sibling token may change.
    seed()
    state.onStorageSet = async (values) => {
      if ('curatorSync:accounts' in values) throw new Error('accounts write rejected')
    }
    await assert.rejects(
      () => engine.authorize('google-drive', { clientId: 'custom-1', clientSecret: 'secret-1' }, 'target'),
      /accounts write rejected/
    )
    assert.equal(stored['curatorSync:oauthClients'], undefined)
    assert.equal((await engine.getOAuthSettings()).clients['google-drive'].clientId, 'publisher-google')
    assert.equal(readAccounts().sibling.refreshToken, 'sibling-token')
    assert.equal(readAccounts().target.refreshToken, 'old-target-token')
    assert.equal(readAccounts().target.error, 'E031：stale error')

    // Reject oauthClients write after accounts write: accounts must roll back cleanly.
    seed()
    state.onStorageSet = async (values) => {
      if ('curatorSync:oauthClients' in values) throw new Error('oauthClients write rejected')
    }
    await assert.rejects(
      () => engine.authorize('google-drive', { clientId: 'custom-2', clientSecret: 'secret-2' }, 'target'),
      /oauthClients write rejected/
    )
    assert.equal(stored['curatorSync:oauthClients'], undefined)
    assert.equal((await engine.getOAuthSettings()).clients['google-drive'].clientId, 'publisher-google')
    assert.equal(readAccounts().sibling.refreshToken, 'sibling-token')
    assert.equal(readAccounts().target.refreshToken, 'old-target-token')
    assert.equal(readAccounts().target.error, 'E031：stale error')
    assert.equal(readAccounts().target.errorCount, 2)

    // Target becomes busy mid-OAuth: neither client config nor sibling token may change.
    seed()
    state.onStorageSet = null
    state.onLaunch = async () => {
      const accounts = readAccounts()
      accounts.target.syncing = 0.6
      writeAccounts(accounts)
    }
    await assert.rejects(
      () => engine.authorize('google-drive', { clientId: 'custom-3', clientSecret: 'secret-3' }, 'target'),
      /这项同步正在运行，请先取消或等待完成。/
    )
    assert.equal(stored['curatorSync:oauthClients'], undefined)
    assert.equal((await engine.getOAuthSettings()).clients['google-drive'].clientId, 'publisher-google')
    assert.equal(readAccounts().sibling.refreshToken, 'sibling-token')
    assert.equal(readAccounts().target.refreshToken, 'old-target-token')
  }))
