import {
  findInboxItemByBookmarkId,
  isInboxItemPending,
  updateInboxItem,
  type InboxAnalysisStage,
  type InboxItem
} from '../shared/inbox.js'

const INBOX_ANALYSIS_LOCK_PREFIX = 'curator:inbox-analysis-atomic:'
const activeControllers = new Map<string, AbortController>()
const fallbackLocks = new Map<string, Promise<unknown>>()

export function withInboxAnalysisAtomicLock<T>(bookmarkId: string, task: () => Promise<T>): Promise<T> {
  const key = INBOX_ANALYSIS_LOCK_PREFIX + bookmarkId
  const locks = globalThis.navigator?.locks
  if (locks) return locks.request(key, { mode: 'exclusive' }, task)
  const operation = (fallbackLocks.get(key) || Promise.resolve()).then(task)
  fallbackLocks.set(key, operation.then(() => undefined, () => undefined))
  return operation
}

/** Update guard: only the round that `item` belongs to may write, and only while it is analyzing. */
export function currentAnalysisOf(item: InboxItem) {
  return { captureId: item.captureId, expectedAnalysisVersion: item.analysisVersion ?? 0, requireAnalyzing: true }
}

/** Read-only check that `item` is still the round being analyzed; a newer round never counts. */
export async function isCurrentInboxAnalysis(item: InboxItem): Promise<boolean> {
  const current = await findInboxItemByBookmarkId(item.bookmarkId)
  return current?.captureId === item.captureId &&
    current.status === 'analyzing' &&
    (current.analysisVersion ?? 0) === (item.analysisVersion ?? 0)
}

export function registerActiveInboxAnalysis(bookmarkId: string, controller: AbortController): () => void {
  activeControllers.set(bookmarkId, controller)
  return () => {
    if (activeControllers.get(bookmarkId) === controller) activeControllers.delete(bookmarkId)
  }
}

export function abortActiveInboxAnalysis(bookmarkId: string): void {
  activeControllers.get(bookmarkId)?.abort()
}

/** Starts a new analysis round, or joins the round that capture or retry already opened. */
export function beginInboxAnalysis(bookmarkId: string): Promise<InboxItem | null> {
  return withInboxAnalysisAtomicLock(bookmarkId, async () => {
    const item = await findInboxItemByBookmarkId(bookmarkId)
    if (!item || !isInboxItemPending(item) || item.status === 'analyzing') return item
    return await updateInboxItem(bookmarkId, {
      status: 'analyzing',
      analysisStage: 'queued',
      analysisVersion: (item.analysisVersion ?? 0) + 1,
      lastError: ''
    }, item.captureId) ?? item
  })
}

/** Runs the commit only while this round still owns the item; resolves to whether it ran. */
export async function commitGuardedInboxAnalysis(item: InboxItem | null, commit: () => Promise<void>): Promise<boolean> {
  if (!item) {
    await commit()
    return true
  }
  return withInboxAnalysisAtomicLock(item.bookmarkId, async () => {
    if (!await isCurrentInboxAnalysis(item)) return false
    await commit()
    return true
  })
}

export function recordGuardedInboxAnalysisFailure(item: InboxItem, message: string): Promise<InboxItem | null> {
  return withInboxAnalysisAtomicLock(item.bookmarkId, () => updateInboxItem(item.bookmarkId, {
    status: 'failed',
    recommendedFolderId: '',
    recommendedFolderPath: '',
    recommendationReason: '',
    lastError: message
  }, currentAnalysisOf(item)))
}

export function updateGuardedInboxAnalysisStage(item: InboxItem, stage: InboxAnalysisStage): Promise<InboxItem | null> {
  return withInboxAnalysisAtomicLock(item.bookmarkId, () =>
    updateInboxItem(item.bookmarkId, { analysisStage: stage }, currentAnalysisOf(item)))
}
