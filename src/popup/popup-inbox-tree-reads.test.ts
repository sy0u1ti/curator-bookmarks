import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  buildInboxSelectableFoldersFromList,
  buildLiveBookmarkIdSetFromItems,
  filterLivePendingInboxItems
} from '../shared/inbox-client.js'
import {
  getPopupLiveBookmarksSnapshot,
  publishPopupLiveBookmarksSnapshot,
  resetPopupLiveBookmarksSnapshot
} from './popup-live-bookmarks-store.js'

test('popup-live-bookmarks-store publishes and resets live bookmark IDs and selectable folders with zero tree reads', () => {
  resetPopupLiveBookmarksSnapshot()
  const initial = getPopupLiveBookmarksSnapshot()
  assert.equal(initial.ready, false)
  assert.equal(initial.liveBookmarkIds, null)
  assert.deepEqual(initial.selectableFolders, [])

  publishPopupLiveBookmarksSnapshot(
    [
      { id: 'b1' },
      { id: 'b2' },
      { id: '' },
      { id: null }
    ],
    [
      { id: 'f1', title: '前端', path: '书签栏/前端', depth: 1, folderCount: 2 },
      { id: 'f2', title: '', path: '', depth: 2, folderCount: 0 }
    ]
  )

  const published = getPopupLiveBookmarksSnapshot()
  assert.equal(published.ready, true)
  assert.deepEqual([...(published.liveBookmarkIds ?? [])], ['b1', 'b2'])
  assert.equal(published.selectableFolders.length, 2)
  assert.equal(published.selectableFolders[0]?.id, 'f1')
  assert.equal(published.selectableFolders[1]?.title, '未命名文件夹')

  const filteredFolders = buildInboxSelectableFoldersFromList(
    [
      { id: 'inbox-1', title: '待整理', path: '待整理', depth: 0, folderCount: 0 },
      { id: 'f1', title: '前端', path: '前端', depth: 0, folderCount: 0 }
    ],
    'inbox-1'
  )
  assert.deepEqual(filteredFolders.map((folder) => folder.id), ['f1'])

  const pending = filterLivePendingInboxItems(
    [
      { captureId: 'c1', bookmarkId: 'b1', url: 'https://a.test', title: 'A', inboxFolderId: 'i1', originalParentId: 'i1', status: 'needs-review', createdAt: 1, updatedAt: 1 },
      { captureId: 'c2', bookmarkId: 'deleted-9', url: 'https://b.test', title: 'B', inboxFolderId: 'i1', originalParentId: 'i1', status: 'captured', createdAt: 1, updatedAt: 1 }
    ],
    published.liveBookmarkIds
  )
  assert.deepEqual(pending.map((item) => item.bookmarkId), ['b1'])

  resetPopupLiveBookmarksSnapshot()
  assert.equal(getPopupLiveBookmarksSnapshot().ready, false)
  assert.equal(getPopupLiveBookmarksSnapshot().liveBookmarkIds, null)
})

test('buildLiveBookmarkIdSetFromItems deduplicates and ignores missing ids', () => {
  const ids = buildLiveBookmarkIdSetFromItems([{ id: '10' }, { id: '10' }, { id: '20' }, {}, { id: '' }])
  assert.deepEqual([...ids], ['10', '20'])
})

test('PopupInboxBar and DigestInboxTab converge cold-start bookmark tree reads and avoid duplicate bookmark listeners', () => {
  const popupInboxSrc = readFileSync('src/popup/components/PopupInboxBar.tsx', 'utf8')
  const digestInboxSrc = readFileSync('src/newtab/components/widgets/DigestInboxTab.tsx', 'utf8')

  assert.equal(popupInboxSrc.includes('loadLiveBookmarkIdSet'), false, 'PopupInboxBar must never trigger its own bookmark tree read')
  assert.equal(popupInboxSrc.includes('chrome.bookmarks'), false, 'PopupInboxBar must consume popup-live-bookmarks-store instead of registering duplicate chrome.bookmarks listeners')
  assert.ok(popupInboxSrc.includes('usePopupLiveBookmarksSnapshot'), 'PopupInboxBar must read live bookmarks from host store')
  assert.ok(popupInboxSrc.includes("event.code !== 'KeyB'"), 'PopupInboxBar must expose conflict-free Alt+B shortcut')

  assert.ok(digestInboxSrc.includes('buildLiveBookmarkIdSetFromItems(bookmarks)'), 'DigestInboxTab must derive liveBookmarkIds from host bookmarks')
  assert.ok(digestInboxSrc.includes('!hasHostBookmarks && state.items.some(isInboxItemPending)'), 'DigestInboxTab must only fallback to loadLiveBookmarkIdSet when host bookmarks are absent and pending items exist')
  assert.ok(digestInboxSrc.includes("!hasHostBookmarks && typeof chrome !== 'undefined' ? chrome.bookmarks : undefined"), "DigestInboxTab must skip duplicate chrome.bookmarks listeners when host bookmarks are supplied")
})
