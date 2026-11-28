import { InboxUndoUnavailableError, type InboxState, type InboxUndoMove } from '../shared/inbox.js'
import type { InboxUndoLastMoveResult } from '../shared/messages.js'

type UndoBookmark = Pick<chrome.bookmarks.BookmarkTreeNode, 'id' | 'parentId' | 'title' | 'url'>

interface InboxUndoDependencies {
  loadState: () => Promise<InboxState>
  clearUndo: (move: InboxUndoMove) => Promise<boolean>
  restoreUndo: (move: InboxUndoMove) => Promise<boolean>
  getBookmark: (bookmarkId: string) => Promise<UndoBookmark | null>
  moveBookmark: (bookmarkId: string, parentId: string) => Promise<UndoBookmark>
  afterMove: (undoMove: InboxUndoMove) => Promise<void>
}

export async function undoInboxAutoMove(
  dependencies: InboxUndoDependencies,
  expected?: string | { moveId: string },
  now?: number
): Promise<InboxUndoLastMoveResult> {
  const { lastUndoMove: undoMove } = await dependencies.loadState()
  if (typeof expected === 'string' && (!expected || undoMove?.bookmarkId !== expected || undoMove.moveId)) {
    throw new InboxUndoUnavailableError('这条通知对应的移动已无法撤销；其他书签未受影响。')
  }
  if (expected !== undefined && typeof expected !== 'string' &&
      (!expected || typeof expected.moveId !== 'string' || !expected.moveId || expected.moveId !== undoMove?.moveId)) {
    throw new InboxUndoUnavailableError('这次移动已失效，未更改书签。')
  }
  const expired = () => !undoMove || undoMove.expiresAt <= (now ?? Date.now())
  const expiryMessage = expected && typeof expected !== 'string' ? '这次移动已失效，撤销时间已过。' : '没有可撤销的自动移动。'
  if (!undoMove || expired()) {
    if (undoMove) await dependencies.clearUndo(undoMove)
    throw new InboxUndoUnavailableError(expiryMessage)
  }

  const readTarget = async () => {
    const bookmark = await dependencies.getBookmark(undoMove.bookmarkId)
    if (bookmark === null) throw new InboxUndoUnavailableError('原书签已不存在，无法撤销。')
    if (bookmark?.id !== undoMove.bookmarkId || !bookmark.url || !bookmark.parentId) {
      throw new Error('未能确认书签当前位置，请重试。')
    }
    if (bookmark.parentId !== undoMove.toFolderId) {
      throw new InboxUndoUnavailableError('书签位置已被修改，已保留当前整理结果。')
    }
    if (expired()) throw new InboxUndoUnavailableError(expiryMessage)
    return bookmark
  }
  try {
    await readTarget()
  } catch (error) {
    if (error instanceof InboxUndoUnavailableError) await dependencies.clearUndo(undoMove)
    throw error
  }

  if (!await dependencies.clearUndo(undoMove)) throw new InboxUndoUnavailableError('这次移动已失效，未更改书签。')
  let bookmark: UndoBookmark
  let movedNode: UndoBookmark
  let moveRequested = false
  try {
    bookmark = await readTarget()
    moveRequested = true
    movedNode = await dependencies.moveBookmark(undoMove.bookmarkId, undoMove.fromFolderId)
  } catch (error) {
    if (error instanceof InboxUndoUnavailableError) throw error
    const detail = error instanceof Error ? error.message : '未能撤销移动。'
    if (moveRequested) {
      try {
        await readTarget()
      } catch (checkError) {
        throw new InboxUndoUnavailableError(`撤销回执未恢复：${detail}；${checkError instanceof Error ? checkError.message : '请核对书签位置。'}`)
      }
    }
    let restored: boolean
    try {
      restored = await dependencies.restoreUndo(undoMove)
    } catch (restoreError) {
      throw new InboxUndoUnavailableError(`撤销未完成：${detail}；恢复重试回执失败：${restoreError instanceof Error ? restoreError.message : '请核对书签位置。'}`)
    }
    if (!restored) throw new InboxUndoUnavailableError(`撤销未完成：${detail}；这次移动已失效，未覆盖其他记录。`)
    throw error
  }
  if (movedNode?.id !== undoMove.bookmarkId || movedNode.parentId !== undoMove.fromFolderId) {
    throw new InboxUndoUnavailableError('撤销移动回执无效，无法确认结果。为避免重复移动，请刷新列表核对。')
  }
  try {
    await dependencies.afterMove(undoMove)
  } catch (error) {
    throw new InboxUndoUnavailableError(`书签已移回原目录，但撤销记录更新失败：${error instanceof Error ? error.message : '请刷新列表核对。'}`)
  }
  return {
    bookmarkId: movedNode.id,
    parentId: movedNode.parentId,
    title: (typeof movedNode.title === 'string' && movedNode.title.trim()) || (typeof bookmark.title === 'string' && bookmark.title.trim()) || '未命名网页'
  }
}
