import { formatBookmarkPath } from './bookmark-path.js'
import { extractBookmarkData } from './bookmark-tree.js'
import { getBookmarkTree } from './bookmarks-api.js'
import { InboxUndoUnavailableError, isInboxItemPending, type InboxItem } from './inbox.js'
import type { InboxReviewMessage, InboxReviewResult, InboxUndoMoveMessage, InboxUndoLastMoveMessage, InboxUndoLastMoveResult } from './messages.js'

export type InboxReviewActionPayload = Omit<InboxReviewMessage, 'type'>
export type InboxRuntimeTransport = (
  message: InboxReviewMessage | InboxUndoLastMoveMessage | InboxUndoMoveMessage
) => Promise<unknown>

interface RuntimeEnvelope<TResult = unknown> {
  ok?: boolean
  result?: TResult
  error?: string
  undoUnavailable?: boolean
}

export interface InboxSelectableFolder {
  id: string
  title: string
  path: string
  depth: number
  folderCount: number
}

export interface InboxSerialRunner {
  isBusy: () => boolean
  run: <T>(task: () => Promise<T>) => Promise<{ skipped: true } | { skipped: false; value: T }>
}

function getDefaultTransport(): InboxRuntimeTransport {
  return async (message) => {
    if (typeof chrome === 'undefined' || typeof chrome.runtime?.sendMessage !== 'function') {
      throw new Error('扩展后台通道不可用，请刷新后重试。')
    }
    return chrome.runtime.sendMessage(message)
  }
}

function extractEnvelopeError(response: unknown, fallback: string): string {
  if (response && typeof response === 'object' && 'error' in response) {
    const text = String((response as RuntimeEnvelope).error || '').trim()
    if (text) {
      return text
    }
  }
  return fallback
}

export async function sendInboxReview(
  action: InboxReviewActionPayload,
  transport: InboxRuntimeTransport = getDefaultTransport()
): Promise<InboxReviewResult> {
  const response = await transport({
    type: 'inbox:review',
    ...action
  }) as RuntimeEnvelope<InboxReviewResult> | undefined
  if (!response || response.ok !== true) {
    throw new Error(extractEnvelopeError(response, '待整理操作失败，请重试。'))
  }
  const result = response.result
  if (!result || typeof result.message !== 'string' || !result.message.trim() ||
      (result.undo !== undefined && (!result.undo || typeof result.undo.moveId !== 'string' || !result.undo.moveId.trim() ||
        typeof result.undo.toFolderId !== 'string' || !result.undo.toFolderId.trim()))) {
    throw new Error('待整理操作回执无效，请刷新列表核对。')
  }
  return result
}

export async function sendInboxUndoLastMove(
  transport: InboxRuntimeTransport = getDefaultTransport()
): Promise<InboxUndoLastMoveResult> {
  return sendUndo({ type: 'inbox:undo-last-move' }, transport)
}

export async function sendInboxUndoMove(moveId: string, transport: InboxRuntimeTransport = getDefaultTransport()): Promise<InboxUndoLastMoveResult> {
  if (typeof moveId !== 'string' || !moveId.trim()) throw new InboxUndoUnavailableError('这次移动已失效，未更改书签。')
  return sendUndo({ type: 'inbox:undo-move', moveId }, transport)
}

async function sendUndo(message: InboxUndoMoveMessage | InboxUndoLastMoveMessage, transport: InboxRuntimeTransport): Promise<InboxUndoLastMoveResult> {
  const response = await transport(message) as RuntimeEnvelope<InboxUndoLastMoveResult> | undefined
  if (!response || response.ok !== true || !response.result) {
    const detail = extractEnvelopeError(response, '撤销移动失败，请重试。')
    if (response?.undoUnavailable === true) throw new InboxUndoUnavailableError(detail)
    throw new Error(detail)
  }
  const { bookmarkId, parentId, title } = response.result
  if (![bookmarkId, parentId].every(value => typeof value === 'string' && value.trim())) {
    throw new Error('撤销回执无效，请刷新列表核对。')
  }
  return { bookmarkId, parentId, title: typeof title === 'string' && title.trim() ? title.trim() : '未命名网页' }
}

export function createInboxSerialRunner(): InboxSerialRunner {
  let busy = false
  return {
    isBusy: () => busy,
    run: async <T>(task: () => Promise<T>) => {
      if (busy) {
        return { skipped: true as const }
      }
      busy = true
      try {
        const value = await task()
        return { skipped: false as const, value }
      } finally {
        busy = false
      }
    }
  }
}

export function getOptionsInboxUrl(
  getUrl: ((path: string) => string) | undefined =
    typeof chrome !== 'undefined' && typeof chrome.runtime?.getURL === 'function'
      ? (path) => chrome.runtime.getURL(path)
      : undefined
): string {
  if (getUrl) {
    return getUrl('src/options/options.html#inbox')
  }
  return '#inbox'
}

export function getInboxRecommendedFolderPath(
  item: Pick<InboxItem, 'recommendedFolderPath'>
): string {
  return formatBookmarkPath(String(item.recommendedFolderPath || '').trim())
}

export function getInboxRecommendedFolderLabel(
  item: Pick<InboxItem, 'recommendedFolderPath'>
): string {
  const formatted = getInboxRecommendedFolderPath(item)
  if (!formatted) {
    return ''
  }
  const segments = formatted.split(/[/>]/).map((part) => part.trim()).filter(Boolean)
  return segments[segments.length - 1] || formatted
}

export function canAcceptInboxItem(
  item: Pick<InboxItem, 'status' | 'recommendedFolderId' | 'recommendedFolderPath'>
): boolean {
  if (item.status === 'analyzing') {
    return false
  }
  return Boolean(item.recommendedFolderId || String(item.recommendedFolderPath || '').trim())
}

export interface InboxSelectableFolderLike {
  id: string
  title?: string
  path?: string
  depth: number
  folderCount: number
}

export function buildInboxSelectableFoldersFromList(
  folders: ReadonlyArray<InboxSelectableFolderLike>,
  excludeFolderId = ''
): InboxSelectableFolder[] {
  return folders
    .filter((folder) => !excludeFolderId || folder.id !== excludeFolderId)
    .map((folder) => ({
      id: folder.id,
      title: folder.title || '未命名文件夹',
      path: formatBookmarkPath(folder.path || folder.title || '未命名文件夹'),
      depth: folder.depth,
      folderCount: folder.folderCount
    }))
}

export function buildLiveBookmarkIdSetFromItems(
  items: ReadonlyArray<{ id?: string | null }>
): Set<string> {
  const ids = new Set<string>()
  for (const item of items) {
    if (item && typeof item.id === 'string' && item.id) {
      ids.add(item.id)
    }
  }
  return ids
}

export async function loadInboxSelectableFolders(
  excludeFolderId = ''
): Promise<InboxSelectableFolder[]> {
  const tree = await getBookmarkTree()
  const { folders } = extractBookmarkData(tree[0])
  return buildInboxSelectableFoldersFromList(folders, excludeFolderId)
}

export async function loadLiveBookmarkIdSet(): Promise<Set<string>> {
  const tree = await getBookmarkTree()
  const { bookmarkMap } = extractBookmarkData(tree[0])
  return new Set(bookmarkMap.keys())
}

export function filterLivePendingInboxItems(
  items: readonly InboxItem[],
  liveBookmarkIds: ReadonlySet<string> | null
): InboxItem[] {
  return items.filter(
    (item) => isInboxItemPending(item) && (liveBookmarkIds === null || liveBookmarkIds.has(item.bookmarkId))
  )
}

export type InboxRowShortcutAction = 'open' | 'accept' | 'move' | 'keep' | 'undo' | 'next' | 'prev' | null

export function resolveInboxRowShortcut(
  key: string,
  modifiers: { ctrlKey: boolean; metaKey: boolean; altKey: boolean },
  item: Pick<InboxItem, 'status' | 'recommendedFolderId' | 'recommendedFolderPath'>
): InboxRowShortcutAction {
  if (modifiers.altKey) {
    return null
  }
  const lower = key.toLowerCase()
  if ((modifiers.ctrlKey || modifiers.metaKey) && lower === 'z') {
    return 'undo'
  }
  if (modifiers.ctrlKey || modifiers.metaKey) {
    return null
  }
  if (key === 'ArrowDown') {
    return 'next'
  }
  if (key === 'ArrowUp') {
    return 'prev'
  }
  if (key === 'Enter') {
    return 'open'
  }
  if (lower === 'a') {
    return canAcceptInboxItem(item) ? 'accept' : null
  }
  if (lower === 'm') {
    return item.status === 'analyzing' ? null : 'move'
  }
  if (lower === 'e') {
    return 'keep'
  }
  return null
}

export function formatInboxMoveSuccessToast(folderLabel: string): string {
  const clean = folderLabel.trim()
  return clean ? `已移入「${clean}」` : '已移入目标目录'
}
