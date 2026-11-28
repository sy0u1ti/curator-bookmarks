import assert from 'node:assert/strict'
import test from 'node:test'
import type { InboxState, InboxUndoMove } from '../shared/inbox.js'
import { undoInboxAutoMove } from './inbox-undo.js'
import { collectRemovedBookmarkIds, createBookmarkRemovalQueue } from './bookmark-removal-queue.js'

function fixture() {
  const undo: InboxUndoMove = { bookmarkId: 'B', fromFolderId: 'inbox', toFolderId: 'organized', movedAt: 100, expiresAt: 1000 }
  const state: InboxState = { version: 1, folderId: 'inbox', items: [], lastUndoMove: undo }
  const bookmark = { id: 'B', parentId: 'organized', title: 'Bookmark B', url: 'https://example.test/B' }
  const moved: string[] = []
  const cleared: Array<string | undefined> = []
  const notified: string[] = []
  const dependencies = {
    loadState: async () => state,
    clearUndo: async (move: InboxUndoMove) => {
      if (state.lastUndoMove !== move) return false
      cleared.push(move.bookmarkId); delete state.lastUndoMove; return true
    },
    restoreUndo: async (move: InboxUndoMove) => {
      if (state.lastUndoMove) return false
      state.lastUndoMove = move; return true
    },
    getBookmark: async () => bookmark,
    moveBookmark: async (id: string, parentId: string) => { moved.push(id); bookmark.parentId = parentId; return bookmark },
    afterMove: async (move: InboxUndoMove) => { notified.push(move.bookmarkId) }
  }
  return { state, bookmark, moved, cleared, notified, dependencies }
}

test('clicking the older notification cannot undo or consume a newer bookmark move', async () => {
  const context = fixture()
  await assert.rejects(undoInboxAutoMove(context.dependencies, 'A', 200), /其他书签未受影响/)
  assert.deepEqual(context.moved, [])
  assert.deepEqual(context.cleared, [])
  assert.equal(context.state.lastUndoMove?.bookmarkId, 'B')
})

test('an earlier receipt cannot consume a later move of the same bookmark, even with identical timestamps and folders', async () => {
  const context = fixture()
  context.state.lastUndoMove!.moveId = 'second'
  for (const moveId of ['first', '', undefined, null]) {
    await assert.rejects(undoInboxAutoMove(context.dependencies, { moveId }, 200), /这次移动已失效/)
    assert.deepEqual(context.moved, [])
    assert.deepEqual(context.cleared, [])
  }
  await assert.rejects(undoInboxAutoMove(context.dependencies, 'B', 200), /其他书签未受影响/)
  assert.equal((await undoInboxAutoMove(context.dependencies, { moveId: 'second' }, 200)).bookmarkId, 'B')
  assert.deepEqual(context.moved, ['B'])
  await assert.rejects(undoInboxAutoMove(context.dependencies, { moveId: 'second' }, 200), /这次移动已失效/)
})

test('undo preserves a later manual folder change', async () => {
  const context = fixture()
  context.bookmark.parentId = 'manual-choice'
  await assert.rejects(undoInboxAutoMove(context.dependencies, 'B', 200), /保留当前整理结果/)
  assert.equal(context.bookmark.parentId, 'manual-choice')
  assert.deepEqual(context.moved, [])
  assert.deepEqual(context.cleared, ['B'])
})

test('the matching notification and the popup last-move action both restore the intended bookmark', async () => {
  for (const expectedId of ['B', undefined]) {
    const context = fixture()
    const result = await undoInboxAutoMove(context.dependencies, expectedId, 200)
    assert.deepEqual(result, { bookmarkId: 'B', parentId: 'inbox', title: 'Bookmark B' })
    assert.deepEqual(context.moved, ['B'])
    assert.deepEqual(context.cleared, ['B'])
    assert.deepEqual(context.notified, ['B'])
  }
})

test('expired moves do nothing and failed moves retain a retryable undo record', async () => {
  const expired = fixture()
  await assert.rejects(undoInboxAutoMove(expired.dependencies, 'B', 1001), /没有可撤销/)
  assert.deepEqual(expired.moved, [])
  const failed = fixture()
  failed.dependencies.moveBookmark = async () => { throw new Error('Chrome refused move') }
  await assert.rejects(undoInboxAutoMove(failed.dependencies, 'B', 200), /Chrome refused move/)
  assert.deepEqual(failed.moved, [])
  assert.equal(failed.state.lastUndoMove?.bookmarkId, 'B')
})

test('receipt-bound expiry, manual relocation and an actual Chrome refusal never undo a different move', async () => {
  const receipt = { moveId: 'current-move' }
  const expired = fixture()
  expired.state.lastUndoMove!.moveId = receipt.moveId
  await assert.rejects(undoInboxAutoMove(expired.dependencies, receipt, 1000), /这次移动已失效/)
  assert.deepEqual(expired.moved, [])
  const edited = fixture()
  edited.state.lastUndoMove!.moveId = receipt.moveId
  edited.bookmark.parentId = 'hand-picked'
  await assert.rejects(undoInboxAutoMove(edited.dependencies, receipt, 200), /已保留当前整理结果/)
  assert.deepEqual(edited.moved, [])
  const retry = fixture()
  retry.state.lastUndoMove!.moveId = receipt.moveId
  const move = retry.dependencies.moveBookmark
  retry.dependencies.moveBookmark = async () => { throw new Error('write refused') }
  await assert.rejects(undoInboxAutoMove(retry.dependencies, receipt, 200), /write refused/)
  assert.equal(retry.state.lastUndoMove?.moveId, receipt.moveId)
  retry.dependencies.moveBookmark = move
  await undoInboxAutoMove(retry.dependencies, receipt, 200)
  assert.deepEqual(retry.moved, ['B'])
  const ambiguous = fixture()
  ambiguous.state.lastUndoMove!.moveId = receipt.moveId
  ambiguous.dependencies.moveBookmark = async () => undefined
  await assert.rejects(undoInboxAutoMove(ambiguous.dependencies, receipt, 200), /回执无效/)
  assert.equal(ambiguous.state.lastUndoMove, undefined)
  assert.deepEqual(ambiguous.notified, [])
})

test('unconfirmed reads retain the exact receipt; manual changes during consumption are not overwritten', async () => {
  const sample = fixture()
  const original = sample.state.lastUndoMove!
  sample.dependencies.getBookmark = async () => { throw new Error('temporary lookup error') }
  await assert.rejects(undoInboxAutoMove(sample.dependencies, undefined, 200), /temporary lookup error/)
  assert.equal(sample.state.lastUndoMove, original)
  assert.deepEqual(sample.cleared, [])
  assert.deepEqual(sample.moved, [])
  const consume = sample.dependencies.clearUndo
  sample.dependencies.clearUndo = async entry => {
    const accepted = await consume(entry)
    sample.bookmark.parentId = 'chosen-during-storage-write'
    return accepted
  }
  sample.dependencies.getBookmark = async () => sample.bookmark
  await assert.rejects(undoInboxAutoMove(sample.dependencies, undefined, 200), /已保留当前整理结果/)
  assert.equal(sample.state.lastUndoMove, undefined)
  assert.deepEqual(sample.moved, [])
})

test('restoring a refused move cannot replace a newer receipt or rearm a move that took effect', async () => {
  const replaced = fixture()
  const newer = { ...replaced.state.lastUndoMove!, moveId: 'newer' }
  replaced.dependencies.moveBookmark = async () => { replaced.state.lastUndoMove = newer; throw new Error('refused') }
  await assert.rejects(undoInboxAutoMove(replaced.dependencies, undefined, 200), /未覆盖其他记录/)
  assert.equal(replaced.state.lastUndoMove, newer)
  const uncertain = fixture()
  uncertain.dependencies.moveBookmark = async () => { uncertain.bookmark.parentId = 'inbox'; throw new Error('uncertain') }
  await assert.rejects(undoInboxAutoMove(uncertain.dependencies, undefined, 200), /回执未恢复/)
  assert.equal(uncertain.state.lastUndoMove, undefined)
})

test('an unavailable storage write cannot authorize a physical undo', async () => {
  const sample = fixture()
  sample.state.lastUndoMove!.moveId = 'once'
  sample.dependencies.clearUndo = async () => { throw new Error('slot write refused') }
  await assert.rejects(undoInboxAutoMove(sample.dependencies, { moveId: 'once' }, 200), /slot write refused/)
  assert.deepEqual(sample.moved, [])
  assert.equal(sample.state.lastUndoMove?.moveId, 'once')
})

test('an executed move cannot replay after bookkeeping fails and the user moves the bookmark again', async () => {
  const sample = fixture()
  sample.state.lastUndoMove!.moveId = 'once'
  const clear = sample.dependencies.clearUndo
  sample.dependencies.clearUndo = async entry => {
    if (sample.bookmark.parentId === 'inbox') throw new Error('post-move storage refused')
    return clear(entry)
  }
  sample.dependencies.afterMove = async () => { throw new Error('post-move storage refused') }
  await assert.rejects(undoInboxAutoMove(sample.dependencies, { moveId: 'once' }, 200), /已移回原目录.*post-move storage refused/)
  assert.deepEqual(sample.moved, ['B'])
  sample.bookmark.parentId = 'organized'
  await assert.rejects(undoInboxAutoMove(sample.dependencies, undefined, 200), /没有可撤销/)
  await assert.rejects(undoInboxAutoMove(sample.dependencies, { moveId: 'once' }, 200), /这次移动已失效/)
  assert.deepEqual(sample.moved, ['B'])
  assert.equal(sample.bookmark.parentId, 'organized')
})

test('blank bookmark titles do not turn a successful undo into a failure', async () => {
  const sample = fixture()
  sample.bookmark.title = '   '
  const result = await undoInboxAutoMove(sample.dependencies, undefined, 200)
  assert.deepEqual(result, { bookmarkId: 'B', parentId: 'inbox', title: '未命名网页' })
})

test('one recursive folder-removal event cleans every descendant in a single batch', async () => {
  const ids = collectRemovedBookmarkIds('folder', { id: 'folder', children: [
    { id: 'A' }, { id: 'nested', children: [{ id: 'B' }, { id: 'C' }] }
  ] })
  const batches: string[][] = []
  const enqueue = createBookmarkRemovalQueue(async batch => { batches.push(batch) })
  await Promise.all([enqueue(ids), enqueue('B')])
  assert.equal(batches.length, 1)
  assert.deepEqual(new Set(batches[0]), new Set(['folder', 'nested', 'A', 'B', 'C']))
  assert.deepEqual(collectRemovedBookmarkIds('single'), ['single'])
})
