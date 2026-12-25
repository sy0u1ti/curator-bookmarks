/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createChromeStorage, loadEngineModules, withGlobals } from './test-support.mjs'

const engine = await loadEngineModules(`
  export { default as Nextcloud } from '../src/lib/adapters/NextcloudBookmarks'
  export { default as DefaultSync } from '../src/lib/strategies/Default'
  export { default as Mappings } from '../src/lib/Mappings'
  export { default as BrowserTree } from '../src/lib/browser/BrowserTree'
  export { Bookmark, Folder, ItemLocation } from '../src/lib/Tree'
`)
const { Bookmark, Folder, ItemLocation } = engine
const SERVER = ItemLocation.SERVER
const folder = (id, children = [], extra = {}) =>
  new Folder({ id, title: String(id), children, location: SERVER, loaded: true, ...extra })
const mark = (id, parentId, url, extra = {}) =>
  new Bookmark({ id: `${id};${parentId}`, parentId, title: url, url, location: SERVER, ...extra })

/** The adapter against a scripted server: `answer(method, path, body)` returns the parsed JSON */
function createAdapter(tree, answer = () => undefined) {
  const requests = []
  const adapter = new engine.Nextcloud({ ...engine.Nextcloud.getDefaultValues() })
  adapter.setHashSettings({ preserveOrder: true, hashFn: 'sha256', syncTags: true })
  adapter.sendRequest = async (method, path, _type, body) => {
    requests.push({ method, path, body })
    return answer(method, path, body) ?? { status: 'success', data: [] }
  }
  adapter.tree = tree
  tree?.createIndex()
  return { adapter, requests }
}

test('changing a url keeps the bookmark in its other folders', async () => {
  const tree = folder(-1, [
    folder(1, [mark(7, 1, 'https://old.test/')], { parentId: -1 }),
    folder(2, [mark(7, 2, 'https://old.test/')], { parentId: -1 }),
    folder(3, [], { parentId: -1 }),
  ])
  const { adapter, requests } = createAdapter(tree, (method, path) => method === 'GET' && path.endsWith('/7')
    ? { status: 'success', item: { id: 7, url: 'https://old.test/', title: 'x', tags: [], folders: [1, 2, 3] } } : undefined)
  await adapter.updateBookmark(mark(7, 1, 'https://new.test/', { tags: [] }))
  const update = requests.find(request => request.method === 'PUT')
  assert.equal(update.body.url, 'https://new.test/')
  assert.deepEqual(update.body.folders.map(Number).sort(), [1, 2], 'folder 3 no longer holds it, folder 2 still does')
})

test('ordering a folder names the children the sync ignores, at their old place', async () => {
  const tree = folder(-1, [folder(1, [
    mark(1, 1, 'https://a.test/'), mark(2, 1, 'sftp://ignored.test/'), mark(3, 1, 'https://b.test/'),
  ], { parentId: -1 })])
  const { adapter, requests } = createAdapter(tree)
  const order = ids => ids.map(id => ({ type: 'bookmark', id: `${id};1` }))
  await adapter.orderFolder(1, order([3, 1]))
  const sent = () => requests.at(-1).body.data.map(item => Number(item.id))
  assert.deepEqual([...sent()].sort(), [1, 2, 3], 'an incomplete list is refused by the server')
  assert.ok(sent().indexOf(3) < sent().indexOf(1))
  assert.deepEqual(tree.children[0].children.map(item => Number(String(item.id).split(';')[0])), sent())
  await adapter.orderFolder(1, order([1, 3]))
  assert.deepEqual(sent(), [1, 2, 3])
})

test('the tag listing is paged in an order that updates cannot change', async () => {
  const page = length => ({ status: 'success', data: Array.from({ length }, (_, id) => ({ id, url: `https://t.test/${id}`, title: '', tags: ['t'], folders: [1] })) })
  const sizes = []
  const { adapter, requests } = createAdapter(null, (_method, path) => {
    const limit = Number(new URLSearchParams(path.split('?')[1]).get('limit'))
    sizes.push(limit)
    return page(sizes.length === 1 ? limit : 1)
  })
  await adapter.getBookmarksList()
  assert.equal(requests.length, 2)
  for (const [index, { path }] of requests.entries()) {
    const query = new URLSearchParams(path.split('?')[1])
    assert.equal(query.get('sortby'), 'id')
    assert.equal(query.get('page'), String(index))
  }
})

test('creating a bookmark whose url exists adds its tags instead of replacing the list', async () => {
  const existing = { id: 7, url: 'https://same.test/', title: 'Server title', tags: ['old', 'shared'], folders: [1] }
  const tree = folder(-1, [folder(1, [mark(7, 1, existing.url)], { parentId: -1 }), folder(2, [], { parentId: -1 })])
  const { adapter, requests } = createAdapter(tree, (method, path) => {
    if (method === 'GET' && path.includes('?url=')) return { status: 'success', data: [existing] }
    if (method === 'GET') return { status: 'success', item: existing }
  })
  const id = await adapter.createBookmark(new Bookmark({ parentId: 2, title: 'Mine', url: existing.url, tags: ['new', 'shared'], location: SERVER }))
  assert.equal(id, '7;2')
  const { body } = requests.find(request => request.method === 'PUT')
  assert.deepEqual([...body.tags].sort(), ['new', 'old', 'shared'])
  assert.equal(body.title, 'Server title')
  assert.deepEqual(body.folders.map(Number).sort(), [1, 2])
})

test('server bookmarks the server would refuse from us are left out of the sync', async () => {
  const resource = {
    isAvailable: async () => true,
    getCapabilities: async () => ({ preserveOrder: false, hashFn: ['sha256'], syncTags: false }),
    setHashSettings() {},
  }
  const server = {
    ...resource,
    acceptsBookmark: bookmark => bookmark.url.startsWith('https:'),
    getBookmarksTree: async () => folder(-1, [folder(1, [
      mark(1, 1, 'https://a.test/'), mark(2, 1, 'sftp://refused.test/'),
    ], { parentId: -1 })]),
  }
  const local = { ...resource, getBookmarksTree: async () => new Folder({ id: 'l', title: '', children: [], location: ItemLocation.LOCAL }) }
  const mappings = new engine.Mappings({}, { folders: { ServerToLocal: {}, LocalToServer: {} }, bookmarks: { ServerToLocal: {}, LocalToServer: {} } })
  const sync = new engine.DefaultSync(mappings, local, server, async () => {})
  sync.setCacheTree(new Folder({ id: 'l', title: '', children: [], location: ItemLocation.LOCAL }))
  globalThis.__engineLogs = []
  await sync.prepareSync()
  assert.deepEqual(sync.serverTreeRoot.children[0].children.map(item => item.url), ['https://a.test/'])
  assert.match(JSON.stringify(globalThis.__engineLogs), /Ignoring 1 server bookmarks/)
})

test('only folders the browser reports as syncing count as synced by the browser', async () => {
  const nodes = { 1: { id: '1', syncing: true }, 2: { id: '2', syncing: false }, 3: { id: '3' } }
  const roots = children => ({ getTree: async () => [{ id: '0', children }], get: async id => { if (!nodes[id]) throw new Error('missing'); return [nodes[id]] } })
  const using = (children, run) => withGlobals({ chrome: { storage: createChromeStorage(), tabs: { query: async () => [] }, bookmarks: roots(children) } }, run)
  await using([], async () => {
    const answers = await Promise.all(['1', '2', '3', '404', 'tabs', '', null].map(id => engine.BrowserTree.isSyncedByBrowser(id)))
    assert.deepEqual(answers, [true, false, false, false, false, false, false])
    assert.equal(await engine.BrowserTree.getToolbarFolderId(), undefined)
  })
  await using([{ id: '9', folderType: 'bookmarks-bar' }, { id: '1' }], async () =>
    assert.equal(await engine.BrowserTree.getToolbarFolderId(), '9'))
  await using([{ id: '1' }, { id: '2' }], async () =>
    assert.equal(await engine.BrowserTree.getToolbarFolderId(), '1'))
})
