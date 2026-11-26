import test from 'node:test'
import assert from 'node:assert/strict'
import {
  collectExpandedQuickSlotBookmarks,
  filterExpandedSectionsBySource,
  reconcileActiveSourceFolderId,
  resolveNextSourceFilterFolderId,
  resolveSourceFilterRailNextIndex
} from './source-filter-rail.js'

test('resolveNextSourceFilterFolderId solos clicked folder and restores all on second click or all-tab click', () => {
  assert.equal(resolveNextSourceFilterFolderId(null, 'f1'), 'f1')
  assert.equal(resolveNextSourceFilterFolderId('f1', 'f2'), 'f2')
  assert.equal(resolveNextSourceFilterFolderId('f2', 'f2'), null)
  assert.equal(resolveNextSourceFilterFolderId('f2', null), null)
  assert.equal(resolveNextSourceFilterFolderId('f2', '   '), null)
})

test('reconcileActiveSourceFolderId clears stale or deleted folder IDs automatically', () => {
  assert.equal(reconcileActiveSourceFolderId(null, ['f1', 'f2']), null)
  assert.equal(reconcileActiveSourceFolderId('f2', ['f1', 'f2']), 'f2')
  assert.equal(reconcileActiveSourceFolderId('deleted', ['f1', 'f2']), null)
})

test('filterExpandedSectionsBySource and collectExpandedQuickSlotBookmarks track active solo folder cleanly', () => {
  const sections = [
    { id: 'f1', bookmarks: [{ id: 'b1', url: 'https://a.example.com' }, { id: 'b2', url: 'https://b.example.com' }] },
    { id: 'f2', bookmarks: [{ id: 'b3', url: 'https://c.example.com' }, { id: 'folder-no-url' }] }
  ]
  assert.deepEqual(filterExpandedSectionsBySource(sections, null).map((s) => s.id), ['f1', 'f2'])
  assert.deepEqual(filterExpandedSectionsBySource(sections, 'f2').map((s) => s.id), ['f2'])
  assert.deepEqual(filterExpandedSectionsBySource(sections, 'missing').map((s) => s.id), ['f1', 'f2'])

  assert.deepEqual(collectExpandedQuickSlotBookmarks(sections, null).map((b) => b.id), ['b1', 'b2', 'b3'])
  assert.deepEqual(collectExpandedQuickSlotBookmarks(sections, 'f2').map((b) => b.id), ['b3'])
})

test('resolveSourceFilterRailNextIndex implements WAI-ARIA horizontal tablist wrapping navigation', () => {
  assert.equal(resolveSourceFilterRailNextIndex(0, 'ArrowRight', 4), 1)
  assert.equal(resolveSourceFilterRailNextIndex(3, 'ArrowRight', 4), 0)
  assert.equal(resolveSourceFilterRailNextIndex(0, 'ArrowLeft', 4), 3)
  assert.equal(resolveSourceFilterRailNextIndex(2, 'Home', 4), 0)
  assert.equal(resolveSourceFilterRailNextIndex(1, 'End', 4), 3)
  assert.equal(resolveSourceFilterRailNextIndex(1, 'Enter', 4), null)
  assert.equal(resolveSourceFilterRailNextIndex(0, 'ArrowRight', 0), null)
})
