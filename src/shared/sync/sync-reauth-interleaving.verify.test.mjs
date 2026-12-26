/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildSyncEngine } from '../../vendor/floccus/curator/build.mjs'
import { withGlobals } from '../../vendor/floccus/curator/test-support.mjs'

const ACCOUNTS = 'curatorSync:accounts'
const CLIENTS = 'curatorSync:oauthClients'
const REDIRECT = 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/'
const STALE_ERROR = 'E031：登录已失效，请重新登录。'
const BUSY = /^(这项同步正在运行，请先取消或等待完成。|这项同步正在完成其他操作，请稍后重试。)$/
const ORDERS_PER_CASE = 60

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
const nextTurn = globalThis.setImmediate

function randomFrom(seed) {
  let state = seed + 1
  return (limit) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff
    return (state >>> 8) % limit
  }
}

const profile = (type, name) => ({
  type, localRoot: '2', bookmark_file: `${name}.xbel`, label: name, username: `old-${name}`, refreshToken: `old-token-${name}`,
  ...(type === 'dropbox' ? { dropboxAccountId: 'dbid:personal' } : {}),
  enabled: true, syncIntervalEnabled: true, syncInterval: 15,
  error: STALE_ERROR, errorCount: 2, isTransientError: false, scheduled: false, syncing: false,
})

/** Once holding, every storage call waits until the test lets it through, so the seed alone decides the order. */
async function withEngine(run) {
  const stored = {}
  const waiting = []
  const timers = new Map()
  const control = { holding: false, launch: null, refuseDelete: null, cancelled: false, token: {}, account: {}, accountBody: undefined }
  const gate = () => control.holding ? new Promise(resolve => waiting.push(resolve)) : undefined
  const setTimer = (callback, delay) => {
    const id = Symbol('timer')
    timers.set(id, { callback, delay })
    return id
  }
  const node = { id: '2', parentId: '1', title: 'QA' }
  await withGlobals({
    setTimeout: setTimer,
    clearTimeout: id => timers.delete(id),
    // As while a backup is restored: a due profile stays scheduled instead of starting a real sync.
    navigator: { onLine: true, locks: { request: async (_name, _options, task) => task(null) } },
    chrome: {
      runtime: { id: 'qa-extension' },
      bookmarks: { getTree: async () => [{ id: '0', title: '', children: [{ id: '1', parentId: '0', title: 'Bar', children: [node] }] }], get: async () => [node] },
      notifications: { clear: async () => true },
      identity: {
        getRedirectURL: () => REDIRECT,
        async launchWebAuthFlow({ url }) {
          await control.launch?.()
          if (control.cancelled) throw new Error('The user did not approve access.')
          return `${REDIRECT}?code=code&state=${new URL(url).searchParams.get('state')}`
        },
      },
      storage: { local: {
        async get(keys) {
          await gate()
          const wanted = typeof keys === 'string' ? { [keys]: undefined } : Array.isArray(keys) ? Object.fromEntries(keys.map(key => [key])) : keys
          return structuredClone(Object.fromEntries(Object.entries(wanted).map(([key, fallback]) => [key, stored[key] ?? fallback])))
        },
        async set(values) {
          await gate()
          const id = control.refuseDelete
          if (id && values[ACCOUNTS] && !(id in JSON.parse(values[ACCOUNTS]))) throw new Error('delete refused')
          Object.assign(stored, structuredClone(values))
        },
        async remove(keys) {
          await gate()
          for (const key of [keys].flat()) delete stored[key]
        },
      } },
    },
    fetch: async (url) => String(url).endsWith('/token')
      ? Response.json({ access_token: 'fixture-access', refresh_token: 'new-token', ...control.token })
      : Response.json(control.accountBody !== undefined ? control.accountBody : { user: { displayName: 'new-user' }, account_id: 'dbid:personal', name: { display_name: 'new-user' }, ...control.account }),
  }, async () => {
    const engine = load()
    await engine.start({ onLocalBookmarkCreate() {}, beforeLocalOverwrite: async () => {}, notificationIcon: 'fixture.png' })
    const read = () => JSON.parse(stored[ACCOUNTS])
    const seed = (accounts) => { stored[ACCOUNTS] = JSON.stringify(accounts) }
    /**
     * Lets one waiting call through at a time, in seeded order, until everything has finished. The second operation
     * starts after a seeded number of the login's own storage calls, which covers every point of its commit.
     */
    const settle = async (login, startOther, pick, after = pick(9)) => {
      let done = false
      let loggedIn = false
      let results
      login.catch(() => {}).finally(() => { loggedIn = true })
      for (let turn = 0, released = 0; !done; turn++) {
        assert.ok(turn < 20_000, 'the operations are deadlocked')
        await new Promise(resolve => nextTurn(resolve))
        if (!results && (loggedIn || released >= after)) {
          results = Promise.allSettled([login, startOther()]).finally(() => { done = true })
          continue
        }
        if (waiting.length) {
          released++
          waiting.splice(pick(waiting.length), 1)[0]()
          continue
        }
        // Only the short wait of a deletion is due; the scheduler's own timers would start new work.
        for (const [id, timer] of [...timers]) {
          if (timer.delay > 100) continue
          timers.delete(id)
          timer.callback()
        }
      }
      return results
    }
    /** How often a login has asked the scheduler to look again; each request leaves its own timer behind. */
    const kicks = () => [...timers.values()].filter(timer => timer.delay === 3000).length
    await run({ engine, stored, control, read, seed, settle, kicks })
  })
}

const operations = {
  cancel: (engine, id) => engine.cancel(id),
  'refused delete': (engine, id, control) => { control.refuseDelete = id; return engine.deleteProfile(id) },
  delete: (engine, id) => engine.deleteProfile(id),
  'sync all': engine => engine.syncAll(),
  rename: (engine, id) => engine.updateProfile(id, { label: 'renamed' }),
  reset: (engine, id) => engine.resetProfile(id),
}

function assertReauthorized(data, type, label) {
  assert.deepEqual(
    [data.refreshToken, data.username, data.error, data.errorCount, data.isTransientError],
    ['new-token', 'new-user', null, 0, false], label
  )
  if (type === 'dropbox') assert.equal(data.dropboxAccountId, 'dbid:personal', label)
}

for (const type of ['google-drive', 'dropbox']) {
  const custom = type === 'dropbox' ? { clientId: 'custom' } : { clientId: 'custom', clientSecret: 'custom-secret' }
  for (const [name, operate] of Object.entries(operations)) {
    for (const on of ['target', 'sibling']) {
      test(`${type}: ${name} on the ${on} in any order never brings back what a new login replaced`, async () => {
        const succeeded = new Set()
        await withEngine(async ({ engine, stored, control, read, seed, settle }) => {
          for (let order = 0; order < ORDERS_PER_CASE; order++) {
            const pick = randomFrom(order)
            const label = `order ${order}`
            const client = order % 2 ? { ...custom, clientId: `custom-${order}` } : undefined
            Object.assign(control, { holding: false, refuseDelete: null })
            seed({ target: profile(type, 'target'), sibling: profile(type, 'sibling'), other: profile('webdav', 'other') })
            await engine.listProfiles()
            const before = read()
            // The other operation starts at the consent page, before anything of the login is stored.
            const opened = new Promise(resolve => { control.launch = () => { control.holding = true; resolve() } })
            const login = engine.authorize(type, client, 'target')
            await opened
            const [loginResult, otherResult] = await settle(login, () => operate(engine, on, control), pick)
            control.holding = false

            const after = read()
            if (loginResult.status === 'fulfilled') {
              succeeded.add(client ? 'another client' : 'same client')
              if (after.target) assertReauthorized(after.target, type, label)
              if (client && after.sibling) assert.equal(after.sibling.refreshToken, null, `${label}: a token of the old client returned`)
              if (client) assert.equal(stored[CLIENTS][type].clientId, client.clientId, label)
            } else {
              assert.match(loginResult.reason.message, name === 'delete' && on === 'target' ? /这项同步已不存在。|这项同步正在运行/ : BUSY, label)
              if (after.target) assert.equal(after.target.refreshToken, before.target.refreshToken, label)
              if (after.target && name !== 'reset') assert.equal(after.target.error, STALE_ERROR, label)
              if (after.sibling) assert.equal(after.sibling.refreshToken, before.sibling.refreshToken, label)
            }
            if (name === 'delete' && otherResult.status === 'fulfilled') assert.equal(on in after, false, `${label}: a deleted profile returned`)
            if (name === 'refused delete') assert.ok(after[on] && otherResult.status === 'rejected', label)
            if (name === 'rename' && otherResult.status === 'fulfilled') assert.equal(after[on].label, 'renamed', label)
            if (otherResult.status === 'rejected') assert.match(otherResult.reason.message, name === 'refused delete' ? /delete refused/ : BUSY, label)
            if (name !== 'sync all') assert.deepEqual(after.other, before.other, label)
          }
        })
        assert.deepEqual([...succeeded].sort(), ['another client', 'same client'], 'the orders must include logins that succeed')
      })
    }
  }

  test(`${type}: a cancelled login keeps the old login and error whatever else runs`, async () => {
    await withEngine(async ({ engine, control, read, seed, settle }) => {
      for (const [index, operate] of [operations.cancel, operations['sync all'], operations.rename].entries()) {
        seed({ target: profile(type, 'target'), sibling: profile(type, 'sibling') })
        Object.assign(control, { cancelled: true, holding: true, launch: null })
        const [login] = await settle(engine.authorize(type, custom, 'target'), () => operate(engine, 'target', control), randomFrom(index), index)
        control.holding = false
        assert.equal(login.status, 'rejected')
        const { target, sibling } = read()
        assert.deepEqual(
          [target.refreshToken, target.username, target.error, target.errorCount, sibling.refreshToken],
          ['old-token-target', 'old-target', STALE_ERROR, 2, 'old-token-sibling']
        )
      }
    })
  })
}

for (const type of ['google-drive', 'dropbox']) test(`${type}: a schedule change waiting behind the commit of a new login keeps the login and still takes effect`, async () => {
  for (const name of ['cancel', 'sync all', 'refused delete']) {
    await withEngine(async ({ engine, stored, control, read, seed }) => {
      seed({ target: { ...profile(type, 'target'), scheduled: name !== 'sync all' }, sibling: profile(type, 'sibling') })
      await engine.listProfiles()
      const { set } = chrome.storage.local
      let release
      const committing = new Promise((resolve) => {
        chrome.storage.local.set = async (values) => {
          if (values[CLIENTS]) {
            chrome.storage.local.set = set
            resolve()
            await new Promise(done => { release = done })
          }
          return set(values)
        }
      })
      const login = engine.authorize(type, { clientId: 'custom', ...(type === 'google-drive' ? { clientSecret: 'custom-secret' } : {}) }, 'target')
      await committing
      const work = Promise.allSettled([login, operations[name](engine, 'target', control)])
      // The other operation has read the old profile and queued its write by the time the commit goes through.
      await new Promise(resolve => nextTurn(resolve))
      release()
      const [loginResult] = await work
      assert.equal(loginResult.status, 'fulfilled', name)
      assertReauthorized(read().target, type, name)
      assert.equal(read().sibling.refreshToken, null, name)
      assert.equal(Boolean(read().target.scheduled), name === 'sync all', name)
      assert.equal(stored[CLIENTS][type].clientId, 'custom', name)
    })
  }
})

const MISMATCH = { message: '授权响应校验失败，请重新连接。' }

for (const type of ['google-drive', 'dropbox']) {
  const secret = type === 'google-drive' ? { clientSecret: 'custom-secret' } : {}
  const form = (login, changes) => ({
    type, localRoot: '2', bookmark_file: 'created.xbel', enabled: false, syncIntervalEnabled: false,
    username: login.username, refreshToken: login.refreshToken, oauthClientId: login.clientId,
    ...(type === 'dropbox' ? { dropboxAccountId: login.dropboxAccountId } : {}), ...changes,
  })
  const created = accounts => Object.values(accounts).filter(data => data.bookmark_file === 'created.xbel')

  test(`${type}: a new profile never stores a login of a client that was replaced meanwhile, in any order`, async () => {
    const outcomes = new Set()
    await withEngine(async ({ engine, stored, control, read, seed, settle }) => {
      for (let order = 0; order < ORDERS_PER_CASE; order++) {
        delete stored[CLIENTS]
        seed(order % 3 ? { target: profile(type, 'target') } : {})
        Object.assign(control, { holding: false, launch: null, token: { refresh_token: 'first-client-token' } })
        const login = await engine.authorize(type)
        // In half of the orders the consent page stays open while the profile is being created.
        const early = order % 2 === 1
        const pick = randomFrom(order)
        let leaveConsent
        const consent = new Promise(resolve => { leaveConsent = resolve })
        const opened = new Promise(resolve => { control.launch = () => { control.holding = true; resolve(); return early ? consent : undefined } })
        const create = () => {
          if (early) void (async () => { for (let turns = pick(12); turns; turns--) await new Promise(resolve => nextTurn(resolve)); leaveConsent() })()
          return engine.createProfile(form(login))
        }
        control.token = { refresh_token: 'new-token' }
        const replaced = engine.authorize(type, { clientId: 'custom', ...secret }, order % 3 ? 'target' : undefined)
        await opened
        const [other, creation] = await settle(replaced, create, pick, early ? 0 : undefined)
        control.holding = false
        outcomes.add(creation.status)
        assert.equal(other.status, 'fulfilled', `order ${order}`)
        assert.equal(stored[CLIENTS][type].clientId, 'custom')
        if (creation.status === 'rejected') assert.deepEqual([creation.reason.message, created(read())], [MISMATCH.message, []], `order ${order}`)
        else assert.deepEqual(created(read()).map(data => data.refreshToken), [null], `order ${order}: a token of the old client was stored`)
        if (order % 3) assertReauthorized(read().target, type, `order ${order}`)
      }
    })
    assert.deepEqual([...outcomes].sort(), ['fulfilled', 'rejected'], 'the orders must cover both a creation before and after the change')
  })

  for (const [action, on] of [
    ...['cancel', 'refused delete'].flatMap(action => ['created', 'target', 'sibling'].map(on => [action, on])), ['sync all', 'every'],
  ]) {
    test(`${type}: creating a profile during ${action} on the ${on} profile and a change of the client never keeps an old login`, async () => {
      const outcomes = new Set()
      await withEngine(async ({ engine, stored, control, read, seed, settle }) => {
        for (let order = 0; order < ORDERS_PER_CASE; order++) {
          const pick = randomFrom(order)
          const label = `order ${order}`
          const id = order % 3 ? undefined : 'target'
          delete stored[CLIENTS]
          seed({ target: profile(type, 'target'), sibling: profile(type, 'sibling') })
          Object.assign(control, { holding: false, launch: null, refuseDelete: null, token: { refresh_token: 'first-client-token' } })
          await engine.listProfiles()
          const login = await engine.authorize(type)
          // The consent page closes, and the other operation starts, at seeded moments around the creation.
          let leaveConsent
          const consent = new Promise(resolve => { leaveConsent = resolve })
          const opened = new Promise(resolve => { control.launch = () => { control.holding = true; resolve(); return consent } })
          control.token = { refresh_token: 'new-token' }
          const replaced = engine.authorize(type, { clientId: 'custom', ...secret }, id)
          await opened
          const start = () => {
            const afterTurns = async (turns, run) => { for (; turns; turns--) await new Promise(resolve => nextTurn(resolve)); return run() }
            void afterTurns(pick(12), leaveConsent)
            const operate = profileId => afterTurns(pick(12), () => operations[action](engine, profileId, control))
            const creation = engine.createProfile(form(login))
            const operation = on === 'created' ? creation.then(operate, () => 'not created') : operate(on)
            return Promise.allSettled([creation, operation])
          }
          const [change, { value: [creation, operation] }] = await settle(replaced, start, pick, 0)
          control.holding = false

          const after = read()
          const tokens = created(after).map(data => data.refreshToken)
          outcomes.add(`${change.status}, ${creation.status}`)
          if (change.status === 'fulfilled') {
            assert.equal(stored[CLIENTS][type].clientId, 'custom', label)
            if (creation.status === 'rejected') assert.deepEqual([creation.reason.message, tokens], [MISMATCH.message, []], label)
            else assert.deepEqual(tokens, [null], `${label}: the created profile kept a login of the old client`)
            assert.equal(after.sibling.refreshToken, null, `${label}: the sibling kept a login of the old client`)
            if (id) assertReauthorized(after.target, type, label)
            else assert.deepEqual([after.target.refreshToken, after.target.error], [null, STALE_ERROR], `${label}: the target kept a login of the old client`)
          } else {
            assert.match(change.reason.message, BUSY, label)
            assert.equal(stored[CLIENTS], undefined, label)
            assert.deepEqual(
              [creation.status, tokens, after.target.refreshToken, after.sibling.refreshToken],
              ['fulfilled', ['first-client-token'], 'old-token-target', 'old-token-sibling'], label
            )
          }
          if (operation.status === 'rejected') assert.match(operation.reason.message, action === 'refused delete' ? /^delete refused$/ : BUSY, label)
          else assert.ok(action !== 'refused delete' || operation.value === 'not created', label)
        }
      })
      for (const outcome of ['fulfilled, fulfilled', 'fulfilled, rejected']) {
        assert.ok(outcomes.has(outcome), `the orders must create the profile both before and after the change: ${[...outcomes].join('; ')}`)
      }
    })
  }

  test(`${type}: a token is stored only with the client that issued it`, async () => {
    await withEngine(async ({ engine, stored, control, read, seed }) => {
      seed({ target: profile(type, 'target') })
      const login = await engine.authorize(type)
      assert.equal(login.clientId, type === 'dropbox' ? 'publisher-dropbox' : 'publisher-google')
      control.token = { refresh_token: 'second-token' }
      const second = await engine.authorize(type, { clientId: 'custom', ...secret })
      const before = structuredClone(stored)
      for (const oauthClientId of [login.clientId, undefined, '', 'other', {}]) {
        await assert.rejects(engine.createProfile(form(login, { oauthClientId })), MISMATCH)
        await assert.rejects(engine.updateProfile('target', form(login, { oauthClientId })), MISMATCH)
      }
      assert.deepEqual(stored, before, 'a refused login must not change anything')
      const id = await engine.createProfile(form(second))
      assert.equal(read()[id].refreshToken, 'second-token')
      assert.equal('oauthClientId' in read()[id], false)
      await engine.updateProfile('target', form(second))
      assert.equal(read().target.refreshToken, 'second-token')
    })
  })

  const name = value => type === 'dropbox' ? { name: value } : { user: value }
  const nameField = type === 'dropbox' ? 'display_name' : 'displayName'
  const failed = `无法取得 ${type === 'dropbox' ? 'Dropbox' : 'Google'} 账号授权，请重新登录。`
  const unreadable = '账号信息读取失败，请重新连接。'
  const malformed = [
    ...['   ', '\n\t', {}, ['token'], 7, true, null, ''].map(refresh_token => [{ token: { refresh_token } }, failed]),
    ...['   ', {}, 7].map(access_token => [{ token: { access_token } }, failed]),
    ...[{}, ['name'], 7, 0, false].map(value => [{ account: name({ [nameField]: value }) }, unreadable]),
    ...['text', 7, ['name']].map(value => [{ account: name(value) }, unreadable]),
  ]

  test(`${type}: a malformed login response changes nothing, with the same or another client`, async () => {
    await withEngine(async ({ engine, stored, control, seed }) => {
      seed({ target: profile(type, 'target'), sibling: profile(type, 'sibling') })
      const before = structuredClone(stored)
      const settings = await engine.getOAuthSettings()
      const { set } = chrome.storage.local
      const writes = []
      chrome.storage.local.set = async (values) => { writes.push(Object.keys(values)); return set(values) }
      for (const [response, message] of malformed) {
        for (const client of [undefined, { clientId: 'custom', ...secret }]) {
          for (const id of ['target', undefined]) {
            Object.assign(control, { token: {}, account: {} }, response)
            await assert.rejects(engine.authorize(type, client, id), { message }, JSON.stringify(response))
          }
        }
      }
      assert.deepEqual(writes, [])
      assert.deepEqual(stored, before)
      assert.deepEqual(await engine.getOAuthSettings(), settings, 'the client in use must not change')
    })
  })

  for (const accountBody of [null, [], [{ user: {}, name: {} }], 'text', '', true, false, 7, 0]) {
    test(`${type}: an account answer of ${JSON.stringify(accountBody)} instead of an object changes nothing`, async () => {
      await withEngine(async ({ engine, stored, control, seed, kicks }) => {
        seed({ target: profile(type, 'target'), sibling: profile(type, 'sibling') })
        const before = structuredClone(stored)
        const settings = await engine.getOAuthSettings()
        const kicked = kicks()
        const { set } = chrome.storage.local
        const writes = []
        chrome.storage.local.set = async (values) => { writes.push(Object.keys(values)); return set(values) }
        Object.assign(control, { accountBody })
        for (const client of [undefined, { clientId: 'custom', ...secret }]) {
          for (const id of ['target', undefined]) {
            const [login] = await Promise.allSettled([engine.authorize(type, client, id)])
            assert.deepEqual([login.status, login.reason?.message, writes], ['rejected', unreadable, []], `client ${client?.clientId}, profile ${id}`)
          }
        }
        assert.deepEqual(stored, before)
        assert.deepEqual(await engine.getOAuthSettings(), settings, 'the client in use must not change')
        assert.equal(kicks(), kicked, 'a refused login must not start the scheduler')
      })
    })
  }

  test(`${type}: a login without a display name is valid`, async () => {
    for (const account of [name(undefined), name({}), name(null), name({ [nameField]: '' }), name({ [nameField]: null })]) {
      await withEngine(async ({ engine, control, read, seed, kicks }) => {
        seed({ target: profile(type, 'target') })
        Object.assign(control, { account })
        const kicked = kicks()
        assert.equal((await engine.authorize(type, undefined, 'target')).username, '')
        const { refreshToken, username, error, errorCount } = read().target
        assert.deepEqual([refreshToken, username, error, errorCount], ['new-token', '', null, 0], JSON.stringify(account))
        assert.equal(kicks(), kicked + 1)
      })
    }
  })
}
