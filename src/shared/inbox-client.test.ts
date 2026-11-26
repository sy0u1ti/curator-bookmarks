import assert from 'node:assert/strict'
import test from 'node:test'
import {
  INBOX_MOVE_UNDOABLE_MESSAGE,
  canAcceptInboxItem,
  confirmInboxMoveUndoable,
  createInboxSerialRunner,
  filterLivePendingInboxItems,
  getInboxRecommendedFolderLabel,
  getOptionsInboxUrl,
  resolveInboxRowShortcut,
  sendInboxReview,
  sendInboxUndoLastMove
} from './inbox-client.js'

test('sendInboxReview sends accept/move/keep/retry payloads and validates response.ok', async () => {
  const sent: unknown[] = []
  const transport = async (message: unknown) => {
    sent.push(message)
    return { ok: true, result: '已移动，可撤销最近一次移动。' }
  }

  const acceptMsg = await sendInboxReview(
    { bookmarkId: 'b1', captureId: 'c1', action: 'accept' },
    transport
  )
  assert.equal(acceptMsg, '已移动，可撤销最近一次移动。')

  await sendInboxReview(
    { bookmarkId: 'b2', captureId: 'c2', action: 'move', folderId: 'f9', folderPath: '书签栏 / 前端' },
    transport
  )
  await sendInboxReview({ bookmarkId: 'b3', captureId: 'c3', action: 'keep' }, transport)
  await sendInboxReview({ bookmarkId: 'b4', captureId: 'c4', action: 'retry' }, transport)

  assert.deepEqual(sent, [
    { type: 'inbox:review', bookmarkId: 'b1', captureId: 'c1', action: 'accept' },
    { type: 'inbox:review', bookmarkId: 'b2', captureId: 'c2', action: 'move', folderId: 'f9', folderPath: '书签栏 / 前端' },
    { type: 'inbox:review', bookmarkId: 'b3', captureId: 'c3', action: 'keep' },
    { type: 'inbox:review', bookmarkId: 'b4', captureId: 'c4', action: 'retry' }
  ])

  await assert.rejects(
    () =>
      sendInboxReview(
        { bookmarkId: 'b5', captureId: 'c5', action: 'accept' },
        async () => ({ ok: false, error: '原书签已删除，可选择“结清待办”移除这条记录。' })
      ),
    /原书签已删除/
  )
})

test('sendInboxUndoLastMove returns restored target and exposes errors', async () => {
  const result = await sendInboxUndoLastMove(async (message) => {
    assert.deepEqual(message, { type: 'inbox:undo-last-move' })
    return { ok: true, result: { bookmarkId: 'b1', parentId: 'inbox-1', title: 'Example' } }
  })
  assert.deepEqual(result, { bookmarkId: 'b1', parentId: 'inbox-1', title: 'Example' })

  await assert.rejects(
    () => sendInboxUndoLastMove(async () => ({ ok: false, error: '没有可撤销的移动。' })),
    /没有可撤销的移动/
  )
})

test('createInboxSerialRunner blocks re-entrant calls and releases lock on failure', async () => {
  const runner = createInboxSerialRunner()
  let releaseFirst!: () => void
  const firstPromise = runner.run(
    () => new Promise<string>((resolve) => {
      releaseFirst = () => resolve('done')
    })
  )
  assert.equal(runner.isBusy(), true)

  const second = await runner.run(async () => 'reentrant')
  assert.deepEqual(second, { skipped: true })

  releaseFirst()
  const first = await firstPromise
  assert.deepEqual(first, { skipped: false, value: 'done' })
  assert.equal(runner.isBusy(), false)

  await assert.rejects(
    () => runner.run(async () => { throw new Error('BOOM') }),
    /BOOM/
  )
  assert.equal(runner.isBusy(), false)
})

test('helper predicates and options inbox URL match contract', () => {
  assert.equal(
    getOptionsInboxUrl((p) => 'chrome-extension://abc/' + p),
    'chrome-extension://abc/src/options/options.html#inbox'
  )
  assert.equal(getInboxRecommendedFolderLabel({ recommendedFolderPath: '书签栏 / 技术 / 前端开发' }), '前端开发')
  assert.equal(getInboxRecommendedFolderLabel({ recommendedFolderPath: '' }), '')
  assert.equal(canAcceptInboxItem({ status: 'analyzing', recommendedFolderPath: '前端' }), false)
  assert.equal(canAcceptInboxItem({ status: 'needs-review', recommendedFolderPath: '前端' }), true)
  assert.equal(canAcceptInboxItem({ status: 'captured', recommendedFolderPath: '' }), false)
})

test('confirmInboxMoveUndoable requires matching message and lastUndoMove bookmarkId', async () => {
  const withOtherUndo = async () => ({
    version: 1 as const,
    folderId: 'inbox-1',
    items: [],
    lastUndoMove: { bookmarkId: 'other-bm', fromFolderId: 'inbox-1', toFolderId: 'f1', movedAt: 1, expiresAt: 999999 }
  })
  const withMatchingUndo = async () => ({
    version: 1 as const,
    folderId: 'inbox-1',
    items: [],
    lastUndoMove: { bookmarkId: 'b1', fromFolderId: 'inbox-1', toFolderId: 'f1', movedAt: 1, expiresAt: 999999 }
  })
  assert.equal(await confirmInboxMoveUndoable('b1', '已保留在当前目录。', withMatchingUndo), false)
  assert.equal(await confirmInboxMoveUndoable('b1', INBOX_MOVE_UNDOABLE_MESSAGE, withOtherUndo), false)
  assert.equal(await confirmInboxMoveUndoable('b1', INBOX_MOVE_UNDOABLE_MESSAGE, withMatchingUndo), true)
})

test('filterLivePendingInboxItems excludes orphans and supports ArrowDown/ArrowUp shortcuts', () => {
  const items = [
    { captureId: 'c1', bookmarkId: 'live-1', url: 'https://a.test', title: 'A', inboxFolderId: 'i1', originalParentId: 'i1', status: 'needs-review' as const, createdAt: 1, updatedAt: 1 },
    { captureId: 'c2', bookmarkId: 'orphan-99', url: 'https://b.test', title: 'B', inboxFolderId: 'i1', originalParentId: 'i1', status: 'captured' as const, createdAt: 1, updatedAt: 1 },
    { captureId: 'c3', bookmarkId: 'live-2', url: 'https://c.test', title: 'C', inboxFolderId: 'i1', originalParentId: 'i1', status: 'kept' as const, createdAt: 1, updatedAt: 1 }
  ]
  const filtered = filterLivePendingInboxItems(items, new Set(['live-1', 'live-2']))
  assert.deepEqual(filtered.map((item) => item.bookmarkId), ['live-1'])
  const plain = { ctrlKey: false, metaKey: false, altKey: false }
  assert.equal(resolveInboxRowShortcut('ArrowDown', plain, items[0]), 'next')
  assert.equal(resolveInboxRowShortcut('ArrowUp', plain, items[0]), 'prev')
})
