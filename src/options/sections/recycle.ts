import {
  BOOKMARKS_BAR_ID,
} from '../../shared/constants.js'
import {
  createBookmark,
  getBookmarkById,
  getBookmarkTree
} from '../../shared/bookmarks-api.js'
import { extractBookmarkFolders } from '../../shared/bookmark-tree.js'
import { readConfirmedRecycleView, syncDormantRecycle } from '../../shared/dormant-recycle-journal.js'
import { resolveRecoveryFolder } from '../../shared/recovery-references.js'
import {
  deleteBookmarkToRecycle,
  mergeRecycleEntries,
  RECYCLE_RESTORE_ROLLBACK_FAILED_CODE,
  RECYCLE_RESTORE_SOURCE_EXISTS_CODE,
  removeRecycleEntries,
  restoreBookmarkFromRecycleEntry,
  type RecycleEntry
} from '../../shared/recycle-bin.js'
import { createAutoBackupBeforeDangerousOperation, type DangerousOperationKind } from '../../shared/backup.js'
import {
  availabilityState,
  managerState,
  type OptionsConfirmHandler,
  type OptionsMutationLockClaim
} from '../shared-options/state.js'
import { isInteractionLocked, syncSelectionSet } from '../shared-options/utils.js'
import { buildBookmarkManagerHash } from '../../shared/extension-surfaces.js'
import { publishRecycleBin } from '../components/recycle-bin-store.js'
import type { RecycleBinState, RecycleRestoreFeedback } from '../components/recycle-bin-types.js'
import { publishRecycleControls } from '../components/recycle-controls-store.js'
import { dismissOptionsUndoToast, showOptionsUndoToast } from '../components/options-undo-toast-store.js'
import { navigateToOptionsSectionHash } from '../options-section-store.js'
import {
  formatRecycleBatchRestoreAllFallback,
  formatRecycleBatchRestoreInterrupted,
  formatRecycleBatchRestorePartialSkip,
  formatRecycleBatchRestoreSuccess,
  formatRecycleBatchRestoreWithFallback,
  formatRecycleRestoreSingleNotice,
  formatRecycleTargetPath,
  T14A_HANDOFF_COPY
} from '../components/inbox-recycle-handoff-copy.js'
import type { BookmarkTagRecord } from '../../shared/bookmark-tags.js'

export interface RecycleSectionCallbacks {
  claimAvailabilityMutationLock?: OptionsMutationLockClaim
  confirm?: OptionsConfirmHandler
  hydrateAvailabilityCatalog?: (options?: { preserveResults?: boolean; throwOnError?: boolean }) => Promise<unknown>
  removeDeletedResultsFromState?: (bookmarkIds: string[]) => void
  renderAvailabilitySection: () => void
  saveRedirectCache?: () => Promise<void>
}

export function normalizeRecycleBin(rawEntries: unknown): RecycleEntry[] {
  if (!Array.isArray(rawEntries)) {
    return []
  }

  return rawEntries.flatMap((combineValue) => {
    const entry = combineValue && typeof combineValue === 'object'
      ? combineValue as Record<string, unknown>
      : null
    const combinedResult: RecycleEntry = {
      recycleId: String(entry?.recycleId || '').trim(),
      bookmarkId: String(entry?.bookmarkId || '').trim(),
      title: String(entry?.title || '未命名书签').trim() || '未命名书签',
      url: String(entry?.url || '').trim(),
      parentId: String(entry?.parentId || '').trim(),
      index: Number.isFinite(Number(entry?.index)) ? Number(entry?.index) : 0,
      path: String(entry?.path || '').trim(),
      ...(entry?.tagRecord && typeof entry.tagRecord === 'object' ? { tagRecord: entry.tagRecord as BookmarkTagRecord } : {}),
      ...(typeof entry?.customIcon === 'string' ? { customIcon: entry.customIcon } : {}),
      source: String(entry?.source || '删除').trim() || '删除',
      deletedAt: Number(entry?.deletedAt) || Date.now()
    }
    return combinedResult.recycleId && combinedResult.url ? [combinedResult] : []
  })
    .sort((left, right) => right.deletedAt - left.deletedAt)
}

function buildRecycleEntry(
  bookmark: { id: string | number; title?: string; url?: string; parentId?: string; index?: number; path?: string },
  source: string
): RecycleEntry {
  return {
    recycleId: `recycle-${bookmark.id}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    bookmarkId: String(bookmark.id),
    title: bookmark.title || '未命名书签',
    url: bookmark.url || '',
    parentId: String(bookmark.parentId || ''),
    index: Number.isFinite(Number(bookmark.index)) ? Number(bookmark.index) : 0,
    path: bookmark.path || '',
    source,
    deletedAt: Date.now()
  }
}

let recycleStatus: RecycleBinState['status'] = 'loading'
let readVersion = 0
let activeRead: Promise<void> | null = null
let activeSync: Promise<void> | null = null
let lastRestoreFeedback: RecycleRestoreFeedback | null = null
let restoreFeedbackSeq = 0

export function dismissRecycleRestoreFeedback(): void {
  if (!lastRestoreFeedback) return
  lastRestoreFeedback = null
  renderRecycleSection()
}

export function renderRecycleSection() {
  syncSelectionSet(
    managerState.selectedRecycleIds,
    new Set(managerState.recycleBin.map((entry) => String(entry.recycleId)))
  )

  publishRecycleControls({
    busy: availabilityState.deleting,
    entryCount: managerState.recycleBin.length,
    locked: isInteractionLocked(),
    selectedCount: managerState.selectedRecycleIds.size
  })

  publishRecycleBin({
    entries: managerState.recycleBin.map((entry) => ({
      bookmarkId: String(entry.bookmarkId || ''),
      deletedAt: Number(entry.deletedAt) || 0,
      index: typeof entry.index === 'number' && Number.isFinite(entry.index) ? entry.index : 0,
      parentId: String(entry.parentId || ''),
      path: String(entry.path || ''),
      recycleId: String(entry.recycleId || ''),
      source: typeof entry.source === 'string' && entry.source ? entry.source : '删除',
      title: String(entry.title || '未命名书签'),
      url: String(entry.url || '')
    })),
    restoreFeedback: lastRestoreFeedback,
    selectedIds: new Set(managerState.selectedRecycleIds),
    status: recycleStatus,
    disabled: isInteractionLocked()
  })
}

export function clearRecycleSelection(callbacks: Pick<RecycleSectionCallbacks, 'renderAvailabilitySection'>) {
  managerState.selectedRecycleIds.clear()
  callbacks.renderAvailabilitySection()
}

export function toggleRecycleEntrySelection(
  recycleId: unknown,
  checked: boolean | undefined,
  callbacks: Pick<RecycleSectionCallbacks, 'renderAvailabilitySection'>
) {
  const normalizedRecycleId = String(recycleId || '').trim()
  if (isInteractionLocked() || !normalizedRecycleId) {
    return
  }

  if (checked === true) {
    managerState.selectedRecycleIds.add(normalizedRecycleId)
  } else if (checked === false) {
    managerState.selectedRecycleIds.delete(normalizedRecycleId)
  } else if (managerState.selectedRecycleIds.has(normalizedRecycleId)) {
    managerState.selectedRecycleIds.delete(normalizedRecycleId)
  } else {
    managerState.selectedRecycleIds.add(normalizedRecycleId)
  }
  callbacks.renderAvailabilitySection()
}

export function clearRecycleEntry(recycleId: unknown, callbacks: RecycleSectionCallbacks) {
  const normalizedRecycleId = String(recycleId || '').trim()
  if (isInteractionLocked() || !normalizedRecycleId) {
    return
  }

  void clearRecycleEntriesByIds([normalizedRecycleId], callbacks, { skipConfirm: true })
}

export function restoreRecycleEntry(recycleId: unknown, callbacks: RecycleSectionCallbacks) {
  const normalizedRecycleId = String(recycleId || '').trim()
  if (isInteractionLocked() || !normalizedRecycleId) {
    return
  }

  restoreRecycleEntriesByIds([normalizedRecycleId], callbacks)
}

async function clearRecycleEntriesByIds(
  recycleIds: unknown[],
  callbacks: RecycleSectionCallbacks,
  options?: { skipConfirm?: boolean }
) {
  const targetSet = new Set<string>(recycleIds.flatMap(id => { const mappedResult = String(id); return mappedResult ? [mappedResult] : [] }))
  const targetEntries = managerState.recycleBin.filter((entry) => {
    return targetSet.has(String(entry.recycleId))
  })

  if (!targetEntries.length || isInteractionLocked()) {
    return
  }

  const confirmed = options?.skipConfirm || !callbacks.confirm
    ? true
    : await callbacks.confirm({
        title: targetEntries.length === 1
          ? '清除这条回收站记录？'
          : `清除 ${targetEntries.length} 条回收站记录？`,
        copy: '这只会从扩展回收站中移除记录，之后无法再从扩展内恢复；不会再次修改 Chrome 书签。',
        confirmLabel: '清除记录',
        tone: 'danger'
      })
  if (!confirmed) {
    return
  }
  if (isInteractionLocked()) {
    return
  }

  const releaseMutationLock = await callbacks.claimAvailabilityMutationLock?.()
  if (!releaseMutationLock) {
    return
  }
  const lockedTargetEntries = managerState.recycleBin.filter((entry) => {
    return targetSet.has(String(entry.recycleId))
  })
  if (!lockedTargetEntries.length) {
    releaseMutationLock()
    return
  }

  availabilityState.deleting = true
  availabilityState.lastError = ''
  callbacks.renderAvailabilitySection()

  try {
    await removeRecycleEntries([...targetSet])
    managerState.recycleBin = managerState.recycleBin.filter((entry) => {
      return !targetSet.has(String(entry.recycleId))
    })
    for (const recycleId of targetSet) {
      managerState.selectedRecycleIds.delete(recycleId)
    }
    try {
      await refreshRecycleBinState()
      availabilityState.lastError = lockedTargetEntries.length === 1
        ? '已清除 1 条回收站记录。'
        : `已清除 ${lockedTargetEntries.length} 条回收站记录。`
    } catch (error) {
      const detail = error instanceof Error ? `：${error.message}` : ''
      availabilityState.lastError = `已清除 ${lockedTargetEntries.length} 条回收站记录，但刷新本地状态失败${detail}。`
    }
  } catch (error) {
    availabilityState.lastError =
      error instanceof Error ? `回收站记录清除失败：${error.message}` : '回收站记录清除失败。'
  } finally {
    availabilityState.deleting = false
    releaseMutationLock()
    callbacks.renderAvailabilitySection()
  }
}

export function selectAllRecycleEntries(callbacks: Pick<RecycleSectionCallbacks, 'renderAvailabilitySection'>) {
  if (isInteractionLocked()) {
    return
  }

  managerState.selectedRecycleIds = new Set(
    managerState.recycleBin.map((entry) => String(entry.recycleId))
  )
  callbacks.renderAvailabilitySection()
}

export async function restoreSelectedRecycleEntries(callbacks: RecycleSectionCallbacks) {
  if (!managerState.selectedRecycleIds.size || isInteractionLocked()) {
    return
  }

  await restoreRecycleEntriesByIds([...managerState.selectedRecycleIds], callbacks)
}

export async function clearSelectedRecycleEntries(callbacks: RecycleSectionCallbacks) {
  if (!managerState.selectedRecycleIds.size || isInteractionLocked()) {
    return
  }

  await clearRecycleEntriesByIds([...managerState.selectedRecycleIds], callbacks)
}

export interface RestoredRecycleEntryInfo {
  recycleId: string
  oldBookmarkId: string
  newBookmarkId: string
  title: string
  url: string
}

export interface DeleteBookmarksBeforeDeleteHookResult {
  notice?: string
  onRollback?: () => Promise<void>
  onPartialCommit?: (removedIds: string[]) => Promise<string | void>
  onAfterUndoRestore?: (restoredEntries: RestoredRecycleEntryInfo[]) => Promise<void>
}

export interface DeleteBookmarksToRecycleOptions {
  notice?: string
  beforeDelete?: () => Promise<DeleteBookmarksBeforeDeleteHookResult | void>
}

export interface DeleteBookmarksToRecycleResult {
  aborted: boolean
  removedIds: string[]
  skippedIds: string[]
}

async function restoreRecycleEntriesByIds(
  recycleIds: unknown[],
  callbacks: RecycleSectionCallbacks,
  {
    fromUndo = false,
    onAfterRestore
  }: {
    fromUndo?: boolean
    onAfterRestore?: (restoredEntries: RestoredRecycleEntryInfo[]) => Promise<void>
  } = {}
) {
  const targetSet = new Set<string>(recycleIds.flatMap(id => { const mappedResult = String(id); return mappedResult ? [mappedResult] : [] }))
  if (isInteractionLocked()) {
    if (fromUndo) {
      availabilityState.lastError = '有任务正在运行，暂时无法撤销；可稍后在回收站恢复。'
      callbacks.renderAvailabilitySection()
    }
    return
  }

  const releaseMutationLock = await callbacks.claimAvailabilityMutationLock?.()
  if (!releaseMutationLock) {
    if (fromUndo) {
      availabilityState.lastError = '书签正在被其他页面使用，暂时无法撤销；可稍后在回收站恢复。'
      callbacks.renderAvailabilitySection()
    }
    return
  }
  const targetEntries = managerState.recycleBin.filter((entry) => {
    return targetSet.has(String(entry.recycleId))
  })
  if (!targetEntries.length) {
    releaseMutationLock()
    return
  }

  availabilityState.deleting = true
  availabilityState.lastError = ''
  callbacks.renderAvailabilitySection()

  let committedRestoredCount = 0
  let fallbackRestoredCount = 0
  let skippedSourceExistsCount = 0
  let fallbackTargetLabel = '书签栏'
  let restoreError: unknown = null
  const reconciliationWarnings: string[] = []
  const committedRecycleIds = new Set<string>()
  const restoredEntries: RestoredRecycleEntryInfo[] = []
  const restoredParentIds = new Set<string>()
  let singleRestoredInfo: {
    title: string
    targetLabel: string
    usedFallback: boolean
    newBookmarkId: string
  } | null = null

  try {
    const currentTree = await getBookmarkTree()
    const currentFolders = extractBookmarkFolders(currentTree[0]).folderMap
    const fallbackRootFolder = currentFolders.get(BOOKMARKS_BAR_ID)
    fallbackTargetLabel = formatRecycleTargetPath(fallbackRootFolder?.path || fallbackRootFolder?.title || '书签栏')
    const folderChildCountById = new Map<string, number>()
    const stack = [...currentTree]
    while (stack.length) {
      const node = stack.pop()!
      if (Array.isArray(node.children)) {
        folderChildCountById.set(String(node.id), node.children.length)
        stack.push(...node.children)
      }
    }

    await runRecycleEntriesSequentially(targetEntries, async (entry) => {
      const resolvedOriginalParentId = resolveRecoveryFolder(String(entry.parentId || ''), String(entry.path || ''), currentFolders)
      const usedFallback = !resolvedOriginalParentId
      const targetParentId = resolvedOriginalParentId || BOOKMARKS_BAR_ID
      const childCount = folderChildCountById.get(targetParentId) ?? 0

      let createdBookmark: chrome.bookmarks.BookmarkTreeNode
      try {
        createdBookmark = await restoreBookmarkFromRecycleEntry(
          String(entry.recycleId),
          () => createBookmark({
            parentId: targetParentId,
            index: typeof entry.index === 'number' && Number.isFinite(entry.index) ? Math.max(0, Math.min(entry.index, childCount)) : undefined,
            title: entry.title,
            url: entry.url
          })
        )
      } catch (entryError) {
        const entryErrorCode = getRecycleErrorCode(entryError)
        if (targetEntries.length > 1 && entryErrorCode === RECYCLE_RESTORE_SOURCE_EXISTS_CODE) {
          committedRecycleIds.add(String(entry.recycleId))
          skippedSourceExistsCount += 1
          return
        }
        throw entryError
      }

      folderChildCountById.set(targetParentId, childCount + 1)
      committedRecycleIds.add(String(entry.recycleId))
      restoredParentIds.add(targetParentId)
      const targetFolder = currentFolders.get(targetParentId)
      const targetLabel = formatRecycleTargetPath(
        targetFolder?.path || targetFolder?.title || (usedFallback ? fallbackTargetLabel : entry.path || fallbackTargetLabel)
      )
      if (usedFallback) {
        fallbackRestoredCount += 1
        fallbackTargetLabel = targetLabel
      }
      const newBookmarkId = String(createdBookmark?.id || '')
      const restoredTitle = String(createdBookmark?.title || entry.title || '')
      if (targetEntries.length === 1) {
        singleRestoredInfo = { title: restoredTitle, targetLabel, usedFallback, newBookmarkId }
      }
      restoredEntries.push({
        recycleId: String(entry.recycleId),
        oldBookmarkId: String(entry.bookmarkId || ''),
        newBookmarkId,
        title: restoredTitle,
        url: String(createdBookmark?.url || entry.url || '')
      })
      committedRestoredCount += 1
    })
  } catch (error) {
    restoreError = error
  } finally {
    if (committedRecycleIds.size) {
      managerState.recycleBin = managerState.recycleBin.filter((entry) => {
        return !committedRecycleIds.has(String(entry.recycleId))
      })
      committedRecycleIds.forEach((recycleId) => {
        managerState.selectedRecycleIds.delete(recycleId)
      })
    }

    if (restoredEntries.length && onAfterRestore) {
      try {
        await onAfterRestore(restoredEntries)
      } catch (error) {
        console.warn('[Curator] 重复书签元数据撤销还原失败', error)
        reconciliationWarnings.push(error instanceof Error ? `保留项元数据还原失败：${error.message}` : '保留项元数据还原失败')
      }
    }

    try {
      await Promise.all([
        refreshRecycleBinState(),
        callbacks.hydrateAvailabilityCatalog?.({ preserveResults: true, throwOnError: true })
      ])
    } catch (error) {
      reconciliationWarnings.push(
        error instanceof Error ? `目录刷新失败：${error.message}` : '目录刷新失败'
      )
    }

    const batchViewHash = restoredParentIds.size === 1
      ? buildBookmarkManagerHash({ folderId: [...restoredParentIds][0] })
      : buildBookmarkManagerHash()

    if (restoreError) {
      const errorCode = getRecycleErrorCode(restoreError)
      if (targetEntries.length > 1 && errorCode !== RECYCLE_RESTORE_ROLLBACK_FAILED_CODE) {
        console.warn('[Curator] 回收站批量恢复中断', restoreError)
        const remainingCount = Math.max(0, targetEntries.length - committedRestoredCount - skippedSourceExistsCount)
        const notice = formatRecycleBatchRestoreInterrupted(committedRestoredCount, remainingCount)
        const linkLabel = committedRestoredCount > 0 ? T14A_HANDOFF_COPY.T14A_RECYCLE_RESTORE_VIEW_FOLDER_LINK : undefined
        const targetHash = committedRestoredCount > 0 ? batchViewHash : undefined
        availabilityState.lastError = notice
        if (!fromUndo) {
          lastRestoreFeedback = { id: `recycle-feedback-${++restoreFeedbackSeq}`, message: notice, tone: 'warning', linkLabel, targetHash }
          showOptionsUndoToast({
            title: notice,
            tone: 'error',
            actionLabel: linkLabel,
            onAction: targetHash ? () => navigateToOptionsSectionHash(targetHash) : undefined
          })
        }
      } else if (committedRestoredCount === 0) {
        const detail = restoreError instanceof Error ? `：${restoreError.message}` : ''
        if (errorCode === RECYCLE_RESTORE_SOURCE_EXISTS_CODE) {
          availabilityState.lastError = restoreError instanceof Error
            ? restoreError.message
            : '原书签仍然存在，已取消重复恢复。'
        } else if (errorCode === RECYCLE_RESTORE_ROLLBACK_FAILED_CODE) {
          availabilityState.lastError =
            `恢复未提交${detail} 自动回滚也失败，可能已经创建了书签且回收站记录仍保留；` +
            '请先检查目标文件夹，不要立即重试。'
        } else {
          availabilityState.lastError =
            `恢复未提交${detail} 已撤销本次恢复，未创建重复书签。`
        }
        if (!fromUndo) lastRestoreFeedback = null
      } else {
        console.warn('[Curator] 回收站恢复中断', restoreError)
        const remainingCount = Math.max(0, targetEntries.length - committedRestoredCount - skippedSourceExistsCount)
        availabilityState.lastError = formatRecycleBatchRestoreInterrupted(committedRestoredCount, remainingCount)
      }
    } else if (fromUndo) {
      availabilityState.lastError = ''
      showOptionsUndoToast({ title: `已恢复 ${committedRestoredCount} 条书签` })
    } else if (targetEntries.length === 1 && singleRestoredInfo) {
      const info: { title: string; targetLabel: string; usedFallback: boolean; newBookmarkId: string } = singleRestoredInfo
      const notice = formatRecycleRestoreSingleNotice(info.title, info.targetLabel, info.usedFallback)
      const linkLabel = T14A_HANDOFF_COPY.T14A_RECYCLE_RESTORE_VIEW_LINK
      const targetHash = info.newBookmarkId ? buildBookmarkManagerHash({ bookmarkId: info.newBookmarkId }) : buildBookmarkManagerHash()
      availabilityState.lastError = notice
      lastRestoreFeedback = { id: `recycle-feedback-${++restoreFeedbackSeq}`, message: notice, tone: 'success', linkLabel, targetHash }
      showOptionsUndoToast({
        title: notice,
        actionLabel: linkLabel,
        onAction: () => navigateToOptionsSectionHash(targetHash)
      })
    } else {
      const notice = skippedSourceExistsCount > 0
        ? formatRecycleBatchRestorePartialSkip(committedRestoredCount, skippedSourceExistsCount)
        : fallbackRestoredCount === 0
          ? formatRecycleBatchRestoreSuccess(committedRestoredCount)
          : fallbackRestoredCount === committedRestoredCount
            ? formatRecycleBatchRestoreAllFallback(committedRestoredCount, fallbackTargetLabel)
            : formatRecycleBatchRestoreWithFallback(committedRestoredCount, fallbackRestoredCount, fallbackTargetLabel)
      const linkLabel = committedRestoredCount > 0 ? T14A_HANDOFF_COPY.T14A_RECYCLE_RESTORE_VIEW_FOLDER_LINK : undefined
      const targetHash = committedRestoredCount > 0 ? batchViewHash : undefined
      availabilityState.lastError = notice
      lastRestoreFeedback = { id: `recycle-feedback-${++restoreFeedbackSeq}`, message: notice, tone: 'success', linkLabel, targetHash }
      showOptionsUndoToast({
        title: notice,
        actionLabel: linkLabel,
        onAction: targetHash ? () => navigateToOptionsSectionHash(targetHash) : undefined
      })
    }
    if (restoreError && fromUndo) dismissOptionsUndoToast()
    if (reconciliationWarnings.length) {
      availabilityState.lastError += ` 但本地状态同步未完全成功：${reconciliationWarnings.join('；')}。`
    }
    availabilityState.deleting = false
    releaseMutationLock()
    renderRecycleSection()
    callbacks.renderAvailabilitySection()
  }
}

function getRecycleErrorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code || '')
    : ''
}

function runRecycleEntriesSequentially<T>(items: T[], task: (item: T, index: number) => Promise<void>): Promise<void> {
  return items.reduce<Promise<void>>((chain, item, index) => {
    return chain.then(() => task(item, index))
  }, Promise.resolve())
}

export async function clearRecycleBin(callbacks: RecycleSectionCallbacks) {
  if (!managerState.recycleBin.length || isInteractionLocked()) {
    return
  }
  const recycleIds = managerState.recycleBin.map((entry) => String(entry.recycleId))
  const confirmed = callbacks.confirm
    ? await callbacks.confirm({
        title: `清空 ${managerState.recycleBin.length} 条回收站记录？`,
        copy: '这些回收站记录会被永久移除，之后无法再从扩展内恢复。',
        confirmLabel: '清空回收站',
        holdToConfirm: true,
        tone: 'danger'
      })
    : true
  if (!confirmed) {
    return
  }
  if (isInteractionLocked()) {
    return
  }

  const releaseMutationLock = await callbacks.claimAvailabilityMutationLock?.()
  if (!releaseMutationLock) {
    return
  }
  if (!recycleIds.length) {
    releaseMutationLock()
    return
  }
  availabilityState.deleting = true
  availabilityState.lastError = ''
  callbacks.renderAvailabilitySection()

  try {
    await removeRecycleEntries(recycleIds)
    const removedIds = new Set(recycleIds)
    managerState.recycleBin = managerState.recycleBin.filter(entry => !removedIds.has(String(entry.recycleId)))
    recycleIds.forEach(id => managerState.selectedRecycleIds.delete(id))
    try {
      await refreshRecycleBinState()
      availabilityState.lastError = managerState.recycleBin.length ? '已清除确认时的回收站记录，新加入的记录已保留。' : '已清空回收站记录。'
    } catch (error) {
      const detail = error instanceof Error ? `：${error.message}` : ''
      availabilityState.lastError = `已清空回收站记录，但刷新本地状态失败${detail}。`
    }
  } catch (error) {
    availabilityState.lastError =
      error instanceof Error ? `清空回收站失败：${error.message}` : '清空回收站失败。'
  } finally {
    availabilityState.deleting = false
    releaseMutationLock()
    callbacks.renderAvailabilitySection()
  }
}

export async function deleteBookmarksToRecycle(
  bookmarkCandidates: unknown[],
  source: string,
  callbacks: RecycleSectionCallbacks,
  { notice = '', beforeDelete }: DeleteBookmarksToRecycleOptions = {}
): Promise<DeleteBookmarksToRecycleResult> {
  const candidateMap = new Map<string, { id: string; expectedUrl: string }>()
  for (const candidate of Array.isArray(bookmarkCandidates) ? bookmarkCandidates : []) {
    const candidateRecord = candidate && typeof candidate === 'object'
      ? candidate as { id?: unknown; expectedUrl?: unknown }
      : { id: candidate }
    const id = String(candidateRecord.id || '').trim()
    const expectedUrl = String(candidateRecord.expectedUrl || '').trim()
    if (id && expectedUrl) {
      candidateMap.set(id, { id, expectedUrl })
    }
  }
  const uniqueCandidates = [...candidateMap.values()]
  if (!uniqueCandidates.length || isInteractionLocked()) {
    return { aborted: false, removedIds: [], skippedIds: [] }
  }

  const releaseMutationLock = await callbacks.claimAvailabilityMutationLock?.()
  if (!releaseMutationLock) {
    return { aborted: false, removedIds: [], skippedIds: [] }
  }
  availabilityState.deleting = true
  availabilityState.lastError = ''
  callbacks.renderAvailabilitySection()

  const removedIds: string[] = []
  const skippedIds: string[] = []
  const recycleEntries: RecycleEntry[] = []
  let beforeDeleteResult: DeleteBookmarksBeforeDeleteHookResult | null = null
  let beforeDeleteError: unknown = null
  let removalError: unknown = null
  let effectiveNotice = notice
  const reconciliationWarnings: string[] = []

  try {
    if (beforeDelete) {
      try {
        beforeDeleteResult = (await beforeDelete()) || null
        if (beforeDeleteResult?.notice) effectiveNotice = [notice, beforeDeleteResult.notice].filter(Boolean).join(' ')
      } catch (error) {
        beforeDeleteError = error
        throw error
      }
    }
    await createAutoBackupBeforeDangerousOperation({
      kind: inferDeleteBackupKind(source),
      source: 'options',
      reason: source || '删除书签前自动备份',
      targetBookmarkIds: uniqueCandidates.map((candidate) => candidate.id),
      estimatedChangeCount: uniqueCandidates.length
    })
    await runRecycleEntriesSequentially(uniqueCandidates, async (candidate) => {
      const bookmarkId = candidate.id
      const latestBookmark = await getBookmarkById(bookmarkId)
      if (
        !latestBookmark?.url ||
        candidate.expectedUrl !== String(latestBookmark.url)
      ) {
        skippedIds.push(bookmarkId)
        return
      }

      const recycleEntry = buildRecycleEntry(latestBookmark, source)
      const deleted = await deleteBookmarkToRecycle(
        bookmarkId,
        recycleEntry,
        { expectedUrl: candidate.expectedUrl }
      )
      if (!deleted) {
        skippedIds.push(bookmarkId)
        return
      }
      removedIds.push(bookmarkId)
      recycleEntries.push(recycleEntry)
    })
  } catch (error) {
    if (!beforeDeleteError) removalError = error
  } finally {
    if (!beforeDeleteError && !removedIds.length && beforeDeleteResult?.onRollback) {
      try {
        await beforeDeleteResult.onRollback()
      } catch (rollbackError) {
        console.warn('[Curator] 删除前预处理回滚失败', rollbackError)
        reconciliationWarnings.push(rollbackError instanceof Error ? `元数据回滚失败：${rollbackError.message}` : '元数据回滚失败')
      }
    }
    if (removedIds.length) {
      if (beforeDeleteResult?.onPartialCommit) {
        try {
          const updatedNotice = await beforeDeleteResult.onPartialCommit(removedIds)
          if (typeof updatedNotice === 'string') effectiveNotice = [notice, updatedNotice].filter(Boolean).join(' ')
        } catch (partialError) {
          console.warn('[Curator] 未删除分组元数据回滚失败', partialError)
          reconciliationWarnings.push(partialError instanceof Error ? `未删除分组元数据回滚失败：${partialError.message}` : '未删除分组元数据回滚失败')
        }
      }
      managerState.recycleBin = mergeRecycleEntries(
        recycleEntries as RecycleEntry[],
        managerState.recycleBin as RecycleEntry[]
      )
      try {
        await refreshRecycleBinState()
      } catch (error) {
        reconciliationWarnings.push(
          error instanceof Error ? `回收站刷新失败：${error.message}` : '回收站刷新失败'
        )
      }
      try {
        callbacks.removeDeletedResultsFromState?.(removedIds)
        await callbacks.hydrateAvailabilityCatalog?.({ preserveResults: true })
      } catch (error) {
        reconciliationWarnings.push(
          error instanceof Error ? `目录刷新失败：${error.message}` : '目录刷新失败'
        )
      }
      try {
        await callbacks.saveRedirectCache?.()
      } catch (error) {
        reconciliationWarnings.push(
          error instanceof Error ? `缓存保存失败：${error.message}` : '缓存保存失败'
        )
      }
    }

    try {
      if (beforeDeleteError) {
        availabilityState.lastError = beforeDeleteError instanceof Error ? beforeDeleteError.message : '删除前预处理失败，已中止删除。'
      } else if (removalError) {
        availabilityState.lastError =
          removalError instanceof Error
            ? `删除过程中断，已删除 ${removedIds.length} 条：${removalError.message}`
            : `删除过程中断，已删除 ${removedIds.length} 条。`
      } else if (removedIds.length) {
        availabilityState.lastError = ''
        const recycleIds = recycleEntries.map((entry) => String(entry.recycleId))
        showOptionsUndoToast({
          title: `已删除 ${removedIds.length} 条书签`,
          detail: [effectiveNotice, skippedIds.length ? `${skippedIds.length} 条已变化或不存在，未删除。` : ''].filter(Boolean).join(' '),
          onUndo: () => restoreRecycleEntriesByIds(recycleIds, callbacks, { fromUndo: true, onAfterRestore: beforeDeleteResult?.onAfterUndoRestore })
        })
      } else if (skippedIds.length) {
        availabilityState.lastError = `${skippedIds.length} 条书签因 URL 已变化或已不存在而跳过，未执行删除。`
      }

      if (reconciliationWarnings.length) {
        availabilityState.lastError = `${availabilityState.lastError || `已删除 ${removedIds.length} 条书签。`} 但本地状态同步未完全成功：${reconciliationWarnings.join('；')}。`
      }
    } finally {
      availabilityState.deleting = false
      releaseMutationLock()
      callbacks.renderAvailabilitySection()
    }
  }

  return { aborted: Boolean(beforeDeleteError), removedIds, skippedIds }
}

export function refreshRecycleBinState(): Promise<void> {
  readVersion++
  return activeRead ??= readLatestRecycleBin()
}

async function readLatestRecycleBin(): Promise<void> {
  try {
    while (true) {
      const version = readVersion
      try {
        const view = await readConfirmedRecycleView()
        if (version !== readVersion) continue
        managerState.recycleBin = normalizeRecycleBin(view.entries)
        recycleStatus = view.pendingSync ? 'pending-sync' : 'ready'
      } catch (error) {
        if (version !== readVersion) continue
        recycleStatus = 'read-error'
        renderRecycleSection()
        throw error
      }
      renderRecycleSection()
      return
    }
  } finally {
    activeRead = null
  }
}

export function syncRecycleBinState(): Promise<void> {
  if (activeSync) return activeSync
  const version = readVersion
  activeSync = syncDormantRecycle().catch(error => {
    console.warn('[Curator] 回收站暂时无法同步陈年书签记录。', error)
  }).then(async () => {
    if (version === readVersion) await refreshRecycleBinState()
  }).finally(() => { activeSync = null })
  return activeSync
}

function inferDeleteBackupKind(source: string): DangerousOperationKind {
  if (/重复/.test(source)) {
    return 'duplicate-cleanup'
  }
  if (/可用性检测|异常|坏链|高置信/.test(source)) {
    return 'availability-cleanup'
  }
  return 'batch-delete'
}
