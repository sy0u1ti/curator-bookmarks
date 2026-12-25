/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createChromeStorage, loadEngineModules, withGlobals } from './test-support.mjs'

const { Account, LocalTabs } = await loadEngineModules(`
  export { default as Account } from '../src/lib/Account'
  export { default as LocalTabs } from '../src/lib/LocalTabs'
`)

/** Windows, groups and tabs with the session ids a browser hands out, and replaces on every restart */
class Browser {
  windows = []
  groups = []
  tabs = []
  constructor(nextId) { this.nextId = nextId }

  openWindow(urls) {
    const id = this.nextId++
    this.windows.push(id)
    for (const url of urls) this.openTab(id, url)
    return id
  }
  openTab(windowId, url, groupId = -1) {
    const tab = { id: this.nextId++, windowId, groupId, url, title: url, pinned: false, incognito: false }
    this.tabs.push(tab)
    this.settle()
    return tab
  }
  openGroup(windowId, title, urls) {
    const id = this.nextId++
    this.groups.push({ id, windowId, title })
    for (const url of urls) this.openTab(windowId, url, id)
    return id
  }
  settle() {
    this.groups = this.groups.filter(group => this.tabs.some(tab => tab.groupId === group.id))
    this.windows = this.windows.filter(id => this.tabs.some(tab => tab.windowId === id))
    for (const id of this.windows) this.tabs.filter(tab => tab.windowId === id).forEach((tab, index) => { tab.index = index })
  }
  close(match) {
    this.tabs = this.tabs.filter(tab => !match(tab))
    this.settle()
  }
  restart({ restore = true, reverse = false } = {}) {
    if (!restore) {
      this.windows = []; this.groups = []; this.tabs = []
      this.openWindow(['https://start.test/'])
      return
    }
    const fresh = new Map([...this.windows, ...this.groups.map(group => group.id)].map(id => [id, this.nextId++]))
    this.windows = this.windows.map(id => fresh.get(id))
    if (reverse) this.windows.reverse()
    this.groups = this.groups.map(group => ({ ...group, id: fresh.get(group.id), windowId: fresh.get(group.windowId) }))
    this.tabs = this.tabs.map(tab => ({ ...tab, id: this.nextId++, windowId: fresh.get(tab.windowId), groupId: fresh.get(tab.groupId) ?? -1 }))
    this.settle()
  }
  urls() { return this.tabs.map(tab => tab.url).sort() }
  find(list, id, kind) {
    const item = list.find(entry => entry.id === id)
    if (!item) throw new Error(`No ${kind} with id: ${id}.`)
    return item
  }
  move(moved, windowId, index) {
    const ids = new Set(moved.map(tab => tab.id))
    const rest = this.tabs.filter(tab => !ids.has(tab.id))
    const before = rest.filter(tab => tab.windowId === windowId)[index]
    rest.splice(index >= 0 && before ? rest.indexOf(before) : rest.length, 0, ...moved)
    this.tabs = rest
    this.settle()
  }
  api() {
    const tab = id => this.find(this.tabs, id, 'tab')
    const group = id => this.find(this.groups, id, 'group')
    return {
      tabs: {
        query: async (filter = {}) => structuredClone(this.windows.flatMap(id => this.tabs.filter(entry => entry.windowId === id))
          .filter(entry => ['windowId', 'groupId', 'pinned'].every(key => filter[key] === undefined || entry[key] === filter[key]))),
        get: async id => ({ ...tab(id) }),
        create: async ({ windowId = this.windows[0], url }) => {
          if (!this.windows.includes(windowId)) throw new Error(`No window with id: ${windowId}.`)
          return { ...this.openTab(windowId, url) }
        },
        update: async (id, { url }) => { tab(id).url = url },
        remove: async ids => this.close(entry => [].concat(ids).includes(entry.id)),
        move: async (id, { windowId, index }) => {
          const moved = tab(id)
          if (windowId !== undefined && windowId !== moved.windowId) Object.assign(moved, { windowId, groupId: -1 })
          this.move([moved], moved.windowId, index)
          return { ...moved }
        },
        group: async ({ tabIds, groupId, createProperties }) => {
          const moved = [].concat(tabIds).map(tab)
          if (groupId === undefined) {
            groupId = this.nextId++
            this.groups.push({ id: groupId, windowId: createProperties?.windowId ?? moved[0].windowId, title: '' })
          }
          for (const entry of moved) Object.assign(entry, { groupId, windowId: group(groupId).windowId })
          this.settle()
          return groupId
        },
        ungroup: async ids => { for (const id of [].concat(ids)) tab(id).groupId = -1; this.settle() },
        onUpdated: { addListener: listener => setTimeout(listener, 0), removeListener() {} },
      },
      tabGroups: {
        query: async () => structuredClone(this.groups),
        get: async id => ({ ...group(id) }),
        update: async (id, { title }) => { group(id).title = title },
        move: async (id, { index }) => this.move(this.tabs.filter(entry => entry.groupId === id), group(id).windowId, index),
      },
      windows: {
        create: async ({ url } = {}) => {
          const id = this.openWindow([url ?? 'https://home.test/'])
          return { id, tabs: structuredClone(this.tabs.filter(entry => entry.windowId === id)) }
        },
        remove: async id => this.close(entry => entry.windowId === id),
      },
    }
  }
}

/** Two browsers sync their tabs through one file on a server */
async function withTwoBrowsers(run) {
  const storage = createChromeStorage()
  await withGlobals({ chrome: { storage, i18n: {} } }, async () => {
    const clients = {}
    let snapshotId
    const use = name => Object.assign(globalThis.chrome, clients[name].browser.api())
    for (const [name, firstId] of [['A', 1000], ['B', 5000]]) {
      const account = await Account.create({ type: 'fake-file-snapshot', localRoot: 'tabs', strategy: 'default', failsafe: false, enabled: false, snapshotId })
      snapshotId = account.server.snapshotId
      clients[name] = { browser: new Browser(firstId), account }
      const tabs = new LocalTabs({})
      account.getResource = async () => tabs
    }
    const sync = async (...names) => {
      for (const name of names) {
        use(name)
        await clients[name].account.sync()
        assert.ok(!clients[name].account.getData().error, `sync of ${name}: ${clients[name].account.getData().error}`)
      }
    }
    const restart = async (name, options) => {
      clients[name].browser.restart(options)
      await clients[name].account.setData({ rematchTabs: true })
      const tabs = new LocalTabs({})
      clients[name].account.getResource = async () => tabs
    }
    await run({ A: clients.A.browser, B: clients.B.browser, accounts: { A: clients.A.account, B: clients.B.account }, sync, restart, use })
  })
}

const url = name => `https://${name}.test/`

test('a tab closed elsewhere while this browser was closed does not come back', () =>
  withTwoBrowsers(async ({ A, B, accounts, sync, restart, use }) => {
    A.openWindow([url('a1'), url('a2'), url('a3')])
    B.openWindow([url('b1')])
    await sync('A', 'B', 'A')
    assert.deepEqual(A.urls(), [url('a1'), url('a2'), url('a3'), url('b1')])
    assert.deepEqual(B.urls(), A.urls())
    A.close(tab => tab.url === url('a2'))
    await sync('A')
    await restart('B')
    use('B')
    assert.deepEqual(await accounts.B.detectChanges(), { local: 1, server: 0 })
    assert.equal(accounts.B.getData().rematchTabs, true, 'a check must not consume the rematch')
    await sync('B', 'A')
    assert.deepEqual(B.urls(), [url('a1'), url('a3'), url('b1')])
    assert.deepEqual(A.urls(), B.urls())
    assert.equal(accounts.B.getData().rematchTabs, false)
  }))

test('restarts, reordered windows and a tab navigated on the way out create no duplicates', () =>
  withTwoBrowsers(async ({ A, B, sync, restart }) => {
    A.openWindow([url('w1'), url('w2')])
    A.openWindow([url('x1'), url('x2')])
    B.openWindow([url('b1')])
    await sync('A', 'B', 'A')
    const before = A.urls()
    await restart('A', { reverse: true })
    await restart('B')
    await sync('A', 'B', 'A')
    assert.deepEqual(A.urls(), before)
    assert.deepEqual(B.urls(), before)
    assert.equal(A.windows.length, 2)
    A.tabs.find(tab => tab.url === url('x2')).url = url('x3')
    await restart('A')
    await sync('A', 'B')
    assert.deepEqual(A.urls(), before.map(item => item === url('x2') ? url('x3') : item).sort())
    assert.deepEqual(B.urls(), A.urls())
  }))

test('starting without the old session closes nothing on the other device', () =>
  withTwoBrowsers(async ({ A, B, sync, restart }) => {
    A.openWindow([url('a1'), url('a2')])
    B.openWindow([url('b1')])
    await sync('A', 'B', 'A')
    const before = B.urls()
    await restart('A', { restore: false })
    await sync('A', 'B')
    assert.deepEqual(B.urls(), [...before, url('start')].sort())
    assert.deepEqual(A.urls(), B.urls())
  }))

test('an unnamed group stays one unnamed group, and new windows leak no placeholder', () =>
  withTwoBrowsers(async ({ A, B, sync, restart }) => {
    const window = A.openWindow([url('a1')])
    A.openGroup(window, '', [url('g1'), url('g2')])
    A.openWindow([url('w1'), url('w2')])
    B.openWindow([url('b1')])
    await sync('A', 'B', 'A')
    assert.equal(B.windows.length, 2)
    const windowOf = (browser, name) => browser.tabs.find(tab => tab.url === url(name)).windowId
    assert.equal(windowOf(B, 'w1'), windowOf(B, 'w2'), 'tabs must open in the window they belong to')
    assert.notEqual(windowOf(B, 'w1'), windowOf(B, 'b1'))
    await restart('A')
    await sync('A', 'B', 'A')
    for (const browser of [A, B]) {
      assert.deepEqual(browser.groups.map(group => group.title), [''])
      assert.deepEqual(browser.urls(), [url('a1'), url('b1'), url('g1'), url('g2'), url('w1'), url('w2')])
    }
  }))

test('a sync that fails halfway is completed by the next one without duplicates', () =>
  withTwoBrowsers(async ({ A, B, accounts, sync, use }) => {
    A.openWindow([url('a1'), url('a2'), url('a3'), url('a4'), url('a5'), url('a6'), url('a7')])
    B.openWindow([url('b1')])
    await sync('A')
    use('B')
    const create = globalThis.chrome.tabs.create
    let attempts = 0
    globalThis.chrome.tabs.create = async details => {
      if (++attempts === 2) throw new Error('TRANSIENT_CREATE_FAIL')
      return create(details)
    }
    await accounts.B.sync()
    assert.ok(accounts.B.getData().error, 'the failure must be reported')
    await sync('B', 'A', 'B')
    const expected = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'b1'].map(url)
    assert.deepEqual(A.urls(), expected)
    assert.deepEqual(B.urls(), expected)
  }))
