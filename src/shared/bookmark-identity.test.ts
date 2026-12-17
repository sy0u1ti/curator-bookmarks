import assert from 'node:assert/strict'
import test from 'node:test'
import { buildDuplicateGroups } from '../options/sections/duplicates.js'
import { shouldReuseBookmarkForSave } from '../service-worker/save-guards.js'
import { normalizeBookmarkInputUrl, normalizeBookmarkSaveUrl } from './bookmark-save-url.js'
import { buildBookmarkCatalogSnapshot } from './bookmark-catalog.js'
import { collectBookmarkIds, extractBookmarkData, extractBookmarkFolders, readBookmarkFolder } from './bookmark-tree.js'
import { buildDuplicateKey } from './text.js'

const distinctUrls = [
  ['http://example.com/guide', 'https://example.com/guide'],
  ['https://example.com/guide', 'https://www.example.com/guide'],
  ['https://example.com:8443/guide', 'https://example.com/guide'],
  ['https://example.com/Guide', 'https://example.com/guide'],
  ['https://example.com/guide', 'https://example.com/guide/'],
  ['https://example.com/?id=AbC', 'https://example.com/?id=abc'],
  ['https://example.com/?a=1&b=2', 'https://example.com/?b=2&a=1'],
  ['https://example.com/#/inbox', 'https://example.com/#/archive'],
  ['https://example.com/guide#install', 'https://example.com/guide#usage'],
  ['file:///C:/Docs/Guide.html', 'file:///D:/Docs/Guide.html'],
  ['javascript:alert("A")', 'javascript:alert("a")']
] as const

test('cleanup and quick save preserve every meaningful part of a bookmark URL', () => {
  for (const [left, right] of distinctUrls) {
    assert.notEqual(buildDuplicateKey(left), buildDuplicateKey(right), `${left} and ${right}`)
    assert.equal(shouldReuseBookmarkForSave(left, right), false, `Saving ${right} must not reuse ${left}`)
  }
})

test('URL identity still normalizes host case, default ports and the implicit root path', () => {
  assert.equal(buildDuplicateKey('https://EXAMPLE.com:443'), buildDuplicateKey('https://example.com/'))
  assert.equal(buildDuplicateKey('http://EXAMPLE.com:80/a'), buildDuplicateKey('http://example.com/a'))
  assert.equal(normalizeBookmarkSaveUrl('example.com/Guide'), buildDuplicateKey('https://example.com/Guide'))
  assert.equal(shouldReuseBookmarkForSave('', ''), false)
  assert.notEqual(buildDuplicateKey('invalid/Case'), buildDuplicateKey('invalid/case'))
})

test('new tab bookmark inputs reject malformed hosts and preserve spaces in paths', () => {
  for (const value of ['not a url', 'https://bad%20host', 'javascript:alert(1)', 'file:///tmp/readme']) {
    assert.throws(() => normalizeBookmarkInputUrl(value), /请输入有效链接/)
  }
  assert.equal(normalizeBookmarkInputUrl('  example.com/docs/first page  '), 'https://example.com/docs/first%20page')
  assert.equal(normalizeBookmarkInputUrl('localhost:8080/docs'), 'https://localhost:8080/docs')
  assert.equal(normalizeBookmarkInputUrl('http://localhost:8080/'), 'http://localhost:8080/')
})

test('the real cleanup catalog groups exact URL copies without suggesting distinct resources for removal', () => {
  const urls = [...new Set(distinctUrls.flat()), 'https://EXAMPLE.com:443/guide']
  const root: chrome.bookmarks.BookmarkTreeNode = {
    id: '0', title: '', syncing: false, children: [{
      id: '1', title: '书签栏', syncing: false, children: urls.map((url, index) => ({
        id: String(index + 10), parentId: '1', title: `Resource ${index}`, url, dateAdded: index, syncing: false
      }))
    }]
  }
  const groups = buildDuplicateGroups(extractBookmarkData(root).bookmarks)
  assert.equal(groups.length, 1)
  assert.deepEqual(new Set(groups[0].items.map(item => item.url)), new Set([
    'https://example.com/guide', 'https://EXAMPLE.com:443/guide'
  ]))
})

test('folder-only and complete reads agree on unnamed and managed paths without changing search versions', () => {
  const node = (id: string, title: string, fields: Partial<chrome.bookmarks.BookmarkTreeNode> = {}): chrome.bookmarks.BookmarkTreeNode =>
    ({ id, title, syncing: false, ...fields })
  const leaf = node('11', 'first', { url: 'https://example.org/A' })
  const root = node('0', '', { children: [
    node('1', '栏', { children: [leaf, node('2', '', { children: [node('12', '', { url: 'https://example.org/B' })] })] }),
    node('3', '托管', { folderType: 'managed', children: [
      node('4', '项目', { children: [node('13', 'last', { url: 'https://example.org/C' })] })
    ] })
  ] })
  const snapshot = buildBookmarkCatalogSnapshot({ rootNode: root })
  assert.equal(snapshot.version, 'bookmark-catalog-v2::light::snapshot-disabled::3::4::0::0::mt8dor::15qrvnc')
  const first = snapshot.extracted
  const only = extractBookmarkFolders(root)
  assert.deepEqual(only.folders, first.folders)
  assert.deepEqual(only.folderMap, first.folderMap)
  assert.equal(only.folderMap.get('4')?.unmodifiable, 'managed')
  assert.deepEqual(only.folders.map(folder => [folder.path, folder.bookmarkCount, folder.folderCount]), [
    ['栏', 1, 1], ['栏', 1, 0], ['托管', 0, 1], ['托管 / 项目', 1, 0]
  ])
  assert.deepEqual([...collectBookmarkIds(root)], ['11', '12', '13'])
  assert.equal(extractBookmarkData(root).bookmarks[0], first.bookmarks[0])
  leaf.title = 'changed'
  const next = extractBookmarkData(root)
  assert.notEqual(next.bookmarks[0], first.bookmarks[0])
  assert.notEqual(next.catalogVersionFingerprint.bookmarkHash, first.catalogVersionFingerprint.bookmarkHash)
  assert.equal(next.bookmarks[0].normalizedTitle, 'changed')
})

test('folder-only reads skip bookmark metadata and path checks stop at a missing or cyclic ancestor', async () => {
  const root: chrome.bookmarks.BookmarkTreeNode = { id: '0', syncing: false, title: '', children: [{
    id: '1', title: 'Bar', syncing: false, children: [{
      id: '2', syncing: false, url: 'https://example.org/', get title(): string { throw new Error('unexpected metadata read') }
    }]
  }] }
  assert.equal(extractBookmarkFolders(root).folders[0].bookmarkCount, 1)
  assert.equal(await readBookmarkFolder('2', async () => null), null)
  const getNode = async (id: string) => ({ id, title: id, syncing: false, parentId: id === '1' ? '2' : '1' })
  assert.equal(await readBookmarkFolder('2', getNode), null)
  const folder = await readBookmarkFolder('2', async id => ({
    id, title: id === '1' ? 'Managed' : '', syncing: false, parentId: id === '1' ? '0' : '1',
    unmodifiable: id === '1' ? 'managed' : undefined
  }))
  assert.deepEqual(folder, { title: '未命名文件夹', path: 'Managed', managed: true })
})
