import { getFreshBookmarkTree } from '../shared/bookmarks-api'
import {
  T18A_COPY,
  formatOpenTabsArchiveDoneMessage,
  formatT18aCopy,
  resolveLiveArchiveTargetIdentity,
  undoOpenTabsArchive,
  verifyLiveArchiveTargetFolder,
  type ArchiveTargetIdentity,
  type OpenTabsArchivePreview
} from '../shared/open-tabs-archive-undo'
import {
  archiveSelectedOpenTabs,
  extractArchiveOpenTabsFailure,
  queryCurrentWindowTabGroupsSafely,
  type OpenWindowTabItem
} from '../shared/open-tabs-workspace'
import {
  TAB_SESSIONS_ROOT_FOLDER_TITLE,
  buildTabSessionFolderTitle,
  type TabGroupLike
} from '../shared/tab-session-bookmarks'
import { popupActivities } from './popup-activity-store'
import { refreshPopupBookmarks } from './popup-controller'
import { dispatchPopupChromeAction, dispatchPopupContentAction } from './popup-controller-store'
import {
  commitOpenTabsArchiveSuccess,
  commitOpenTabsUndoResult,
  getPopupOpenTabsArchiveStoreState,
  releaseOpenTabsArchiveOperation,
  tryAcquireOpenTabsArchiveOperation,
  type PopupOpenTabsArchiveState
} from './popup-open-tabs-state'

export interface PendingOpenTabsArchive {
  parentId?: string
  targetFolderTitle: string
  targetIdentity?: ArchiveTargetIdentity
  folderTitle?: string
  createSubfolder: boolean
  tabGroups?: TabGroupLike[]
  tabGroupWarning?: string
  targetChangedHint?: string
}

export type ConfirmArchiveOutcome =
  | { outcome: 'busy' }
  | { outcome: 'archived' }
  | { outcome: 'retained' }
  | { outcome: 'target-missing'; error: string }
  | { outcome: 'target-changed'; updatedPending: PendingOpenTabsArchive }
  | { outcome: 'error'; error: string }

export async function buildPendingArchiveRequest(options: {
  parentId?: string
  folderTitle?: string
  folderPath?: string
  createSubfolder: boolean
}): Promise<PendingOpenTabsArchive | null> {
  if (getPopupOpenTabsArchiveStoreState().busyOperation !== null) {
    return null
  }
  const groupQuery = options.createSubfolder ? await queryCurrentWindowTabGroupsSafely() : null
  let targetIdentity: ArchiveTargetIdentity | undefined
  if (options.parentId) {
    try {
      targetIdentity = (await resolveLiveArchiveTargetIdentity(options.parentId)) ?? undefined
    } catch (reason) {
      console.warn('[PopupOpenTabsPanel] resolve live target identity failed', reason)
    }
  }
  const displayTarget = targetIdentity?.displayPath || options.folderPath || options.folderTitle ||
    (options.createSubfolder ? TAB_SESSIONS_ROOT_FOLDER_TITLE : '目标文件夹')
  return {
    parentId: options.parentId,
    targetFolderTitle: displayTarget,
    targetIdentity,
    folderTitle: options.createSubfolder ? buildTabSessionFolderTitle(new Date()) : undefined,
    createSubfolder: options.createSubfolder,
    tabGroups: groupQuery?.status === 'ok' ? groupQuery.groups : undefined,
    tabGroupWarning: groupQuery?.status === 'failed' ? groupQuery.warningMessage : undefined
  }
}

export async function confirmOpenTabsArchiveAction(options: {
  pendingArchive: PendingOpenTabsArchive
  archivePreview: OpenTabsArchivePreview
  selectedTabs: readonly OpenWindowTabItem[]
  closeAfterArchive: boolean
}): Promise<ConfirmArchiveOutcome> {
  const { pendingArchive, archivePreview, selectedTabs, closeAfterArchive } = options
  const opId = tryAcquireOpenTabsArchiveOperation('archive')
  if (opId === null) {
    return { outcome: 'busy' }
  }

  let confirmedTargetPath = pendingArchive.targetFolderTitle
  if (pendingArchive.parentId) {
    try {
      const expectedIdentity: ArchiveTargetIdentity = pendingArchive.targetIdentity ?? {
        title: pendingArchive.targetFolderTitle,
        ancestorTitles: [],
        displayPath: pendingArchive.targetFolderTitle
      }
      const check = await verifyLiveArchiveTargetFolder(pendingArchive.parentId, expectedIdentity)
      if (check.status === 'missing') {
        releaseOpenTabsArchiveOperation(opId)
        refreshPopupBookmarks()
        return { outcome: 'target-missing', error: check.error }
      }
      if (check.status === 'changed') {
        releaseOpenTabsArchiveOperation(opId)
        refreshPopupBookmarks()
        return {
          outcome: 'target-changed',
          updatedPending: {
            ...pendingArchive,
            targetFolderTitle: check.path,
            targetIdentity: check.identity,
            targetChangedHint: check.hint
          }
        }
      }
      confirmedTargetPath = check.path
    } catch (reason) {
      console.warn('[PopupOpenTabsPanel] live target folder verification failed', reason)
      releaseOpenTabsArchiveOperation(opId)
      return { outcome: 'error', error: T18A_COPY.T18A_ARCHIVE_WRITE_FAIL }
    }
  }

  try {
    const result = await archiveSelectedOpenTabs({
      tabs: selectedTabs,
      parentId: pendingArchive.parentId,
      folderTitle: pendingArchive.createSubfolder
        ? archivePreview.folderName
        : confirmedTargetPath,
      createSubfolder: pendingArchive.createSubfolder,
      closeArchivedTabs: closeAfterArchive,
      flattenTabGroups: Boolean(pendingArchive.tabGroupWarning),
      tabGroups: pendingArchive.tabGroups
    })
    const summaryMessage = formatOpenTabsArchiveDoneMessage(result)
    const hasCloseIssue = result.failedCloseCount > 0 || Boolean(result.closeError)
    commitOpenTabsArchiveSuccess(opId, {
      result,
      summaryMessage,
      tone: hasCloseIssue ? 'warning' : 'success'
    })
    refreshPopupBookmarks()
    popupActivities.publish({
      id: `open-tabs-archive-${Date.now()}`,
      type: hasCloseIssue ? 'info' : 'success',
      message: summaryMessage,
      detail: T18A_COPY.T18A_UNDO_SAFETY_NOTE
    })
    return { outcome: 'archived' }
  } catch (reason) {
    console.warn('[PopupOpenTabsPanel] archiveSelectedOpenTabs failed', reason)
    const failure = extractArchiveOpenTabsFailure(reason)
    if (failure?.kind === 'retained' && failure.retainedResult && failure.createdCount > 0) {
      const retainedSummary = formatT18aCopy(T18A_COPY.T18A_ARCHIVE_PARTIAL_FAIL_RETAINED, {
        createdCount: failure.createdCount
      })
      commitOpenTabsArchiveSuccess(opId, {
        result: failure.retainedResult,
        summaryMessage: retainedSummary,
        tone: 'warning'
      })
      refreshPopupBookmarks()
      popupActivities.publish({
        id: `open-tabs-archive-retained-${Date.now()}`,
        type: 'info',
        message: retainedSummary,
        detail: T18A_COPY.T18A_UNDO_SAFETY_NOTE
      })
      return { outcome: 'retained' }
    }
    if (
      failure?.kind === 'retained-folders' &&
      failure.retainedResult &&
      failure.retainedFolderCount > 0
    ) {
      const retainedFoldersSummary = formatT18aCopy(
        T18A_COPY.T18A_ARCHIVE_PARTIAL_FAIL_RETAINED_FOLDERS,
        { folderCount: failure.retainedFolderCount }
      )
      commitOpenTabsArchiveSuccess(opId, {
        result: failure.retainedResult,
        summaryMessage: retainedFoldersSummary,
        tone: 'warning'
      })
      refreshPopupBookmarks()
      popupActivities.publish({
        id: `open-tabs-archive-retained-folders-${Date.now()}`,
        type: 'info',
        message: retainedFoldersSummary,
        detail: T18A_COPY.T18A_UNDO_SAFETY_NOTE
      })
      return { outcome: 'retained' }
    }
    releaseOpenTabsArchiveOperation(opId)
    if (failure?.kind === 'rolled-back') {
      refreshPopupBookmarks()
      return { outcome: 'error', error: T18A_COPY.T18A_ARCHIVE_PARTIAL_FAIL_ROLLBACK }
    }
    return { outcome: 'error', error: T18A_COPY.T18A_ARCHIVE_WRITE_FAIL }
  }
}

export async function viewOpenTabsArchiveResultAction(
  targetFolderId: string,
  closePanel: () => void
): Promise<void> {
  if (!targetFolderId) return
  try {
    const tree = await getFreshBookmarkTree()
    const ancestorIds: string[] = []
    const collectAncestors = (
      nodes: readonly chrome.bookmarks.BookmarkTreeNode[],
      chain: string[]
    ): boolean => {
      for (const node of nodes) {
        if (String(node.id) === targetFolderId) {
          ancestorIds.push(...chain)
          return true
        }
        if (node.children?.length && collectAncestors(node.children, [...chain, String(node.id)])) {
          return true
        }
      }
      return false
    }
    collectAncestors(tree, [])
    for (const ancestorId of ancestorIds) {
      if (ancestorId && ancestorId !== '0') {
        dispatchPopupContentAction({ action: 'expand-folder-for-drop', folderId: ancestorId })
      }
    }
  } catch (reason) {
    console.warn('[PopupOpenTabsPanel] expand ancestors before viewing archive result failed', reason)
  }
  const searchEl =
    typeof document !== 'undefined'
      ? (document.getElementById('search-input') as HTMLInputElement | null)
      : null
  if (searchEl && searchEl.value.trim()) {
    dispatchPopupChromeAction('apply-search-query', '')
  }
  closePanel()
  dispatchPopupContentAction({ action: 'filter-folder', folderId: targetFolderId })
  refreshPopupBookmarks()
}

export async function undoOpenTabsArchiveAction(
  record: PopupOpenTabsArchiveState
): Promise<boolean> {
  const opId = tryAcquireOpenTabsArchiveOperation('undo', record.operationId)
  if (opId === null) return false
  try {
    const undoResult = await undoOpenTabsArchive(record.result)
    const committed = commitOpenTabsUndoResult(opId, record.operationId, undoResult)
    refreshPopupBookmarks()
    if (committed) {
      popupActivities.publish({
        id: `open-tabs-archive-undo-${Date.now()}`,
        type:
          undoResult.status === 'failed'
            ? 'error'
            : undoResult.status === 'conflict-protected' || undoResult.status === 'nothing-to-remove'
              ? 'info'
              : 'success',
        message: undoResult.message
      })
    }
    return true
  } catch (reason) {
    console.warn('[PopupOpenTabsPanel] undoOpenTabsArchive failed', reason)
    commitOpenTabsUndoResult(opId, record.operationId, {
      status: 'failed',
      message: T18A_COPY.T18A_UNDO_FAIL,
      removedBookmarkCount: 0,
      removedFolderCount: 0,
      keptBookmarkCount: 0,
      keptFolderCount: 0,
      retainedBookmarks: record.result.createdBookmarks,
      retainedFolderIds: record.result.createdFolderIds,
      error: reason instanceof Error ? reason.message : String(reason)
    })
    return true
  }
}
