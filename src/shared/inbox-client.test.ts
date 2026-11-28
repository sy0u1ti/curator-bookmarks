import assert from 'node:assert/strict'
import test from 'node:test'
import { clearInboxUndoMove, InboxUndoUnavailableError, loadInboxState, recordInboxUndoMove, restoreInboxUndoMove } from './inbox.js'
import {
  canAcceptInboxItem,
  createInboxSerialRunner,
  filterLivePendingInboxItems,
  getInboxRecommendedFolderLabel,
  getOptionsInboxUrl,
  resolveInboxRowShortcut,
  sendInboxReview,
  sendInboxUndoLastMove,
  sendInboxUndoMove
} from './inbox-client.js'

test('sendInboxReview sends accept/move/keep/retry payloads and validates response.ok', async () => {
  const sent: unknown[] = []
  const receipt = { message: '已移动，可撤销这次移动。', undo: { moveId: 'move-1', toFolderId: 'f9' } }
  const transport = async (message: unknown) => {
    sent.push(message)
    return { ok: true, result: receipt }
  }

  const acceptMsg = await sendInboxReview(
    { bookmarkId: 'b1', captureId: 'c1', action: 'accept' },
    transport
  )
  assert.deepEqual(acceptMsg, receipt)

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

test('receipt-bound undo cannot become global undo or use a missing receipt', async () => {
  const seen: unknown[] = []
  const rejectUndo = async (message: unknown) => {
    seen.push(message)
    return { ok: false, undoUnavailable: true, error: '这次移动已失效' }
  }
  await assert.rejects(sendInboxUndoMove('move-1', rejectUndo), InboxUndoUnavailableError)
  await assert.rejects(sendInboxUndoMove('', rejectUndo), InboxUndoUnavailableError)
  assert.deepEqual(seen, [{ type: 'inbox:undo-move', moveId: 'move-1' }])
  await assert.rejects(sendInboxUndoMove('move-1', async () => ({ ok: true, result: {} })), /撤销回执无效/)
  const request = { bookmarkId: 'b1', captureId: 'c1', action: 'accept' as const }
  for (const result of [undefined, 'old message', { message: 'moved', undo: {} }, { message: 'moved', undo: { moveId: '', toFolderId: 'f1' } }]) {
    await assert.rejects(sendInboxReview(request, async () => ({ ok: true, result })), /回执无效/)
  }
})

test('identical moves at the same time persist distinct receipts; stale cleanup keeps the newer one', async context => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
  context.after(() => {
    if (previous) Object.defineProperty(globalThis, 'chrome', previous)
    else Reflect.deleteProperty(globalThis, 'chrome')
  })
  const store: Record<string, unknown> = {}
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: { runtime: {}, storage: { local: {
    get: (_keys: unknown, callback: (value: unknown) => void) => callback(structuredClone(store)),
    set: (payload: Record<string, unknown>, callback: () => void) => { Object.assign(store, structuredClone(payload)); callback() }
  } } } })
  const move = { bookmarkId: 'b1', fromFolderId: 'inbox', toFolderId: 'f1', movedAt: Date.now() }
  const first = await recordInboxUndoMove(move)
  const old = (await loadInboxState()).lastUndoMove!
  assert.equal(old.moveId, first)
  const second = await recordInboxUndoMove(move)
  assert.notEqual(first, second)
  assert.equal(await clearInboxUndoMove(old), false)
  assert.equal(await restoreInboxUndoMove(old), false)
  const current = (await loadInboxState()).lastUndoMove!
  assert.equal(current.moveId, second)
  assert.equal(await clearInboxUndoMove(current), true)
  assert.equal((await loadInboxState()).lastUndoMove, undefined)
  assert.equal(await restoreInboxUndoMove(current), true)
  assert.deepEqual((await loadInboxState()).lastUndoMove, current)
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
