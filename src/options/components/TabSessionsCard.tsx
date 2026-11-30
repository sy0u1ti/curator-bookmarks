import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { withSuppressedAutoBookmarkMutations } from '../../shared/auto-mutation-suppression.js'
import { createAutoBackupBeforeDangerousOperation } from '../../shared/backup.js'
import {
  createBookmark,
  createTab,
  getFreshBookmarkTree,
  moveBookmark,
  removeBookmark,
  removeBookmarkTree,
  updateBookmark
} from '../../shared/bookmarks-api.js'
import { formatDateTime } from '../../shared/format.js'
import {
  deleteFolderTreeToRecycle,
  restoreFolderTreeFromUndo,
  type DeletedFolderBlueprint,
  type RestoreFolderTreeUndoFailureSummary
} from '../../shared/recycle-bin.js'
import {
  DEFAULT_MAX_FOLDER_OPEN_TABS,
  captureTabSessionSubtreeSnapshot,
  collectSavedTabSessions,
  appendCleanupFailureToError,
  confirmTabSessionsRootClaim,
  acquireTabSessionsRootForRecycleRestore,
  moveSessionFolderIntoSessionsRoot,
  releaseProvisionalClaimWithoutDeleting,
  rollbackTabSessionsRootClaim,
  type CleanupFailureDetail,
  type ProvisionalRootClaim,
  findTabSessionFolderInTree,
  isTabSessionsRootFolderTitle,
  isTimestampedTabSessionTitle,
  restoreDeletedTabSessionSubtree,
  restoreTabSessionFolderInChrome,
  saveCurrentWindowTabsToSessionsRoot,
  type DeletedTabSessionSubtreeSnapshot,
  type RestoreDeletedTabSessionSubtreeResult,
  type RestoreTabSessionFolderResult,
  type SavedTabSessionSummary,
  type SavedTabSessionTab,
  type TabSessionBookmarkNode
} from '../../shared/tab-session-bookmarks.js'
import { AiProviderCard } from '../../ui/ai/AiProviderCard'
import { Badge } from '../../ui/base/Badge'
import { Button } from '../../ui/base/Button'
import { EmptyState } from '../../ui/base/EmptyState'
import { Input } from '../../ui/base/Input'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { Icon } from '../../ui/icons/Icon'
import { subscribeToBookmarkLibraryChanges } from '../sections/power-toolbox.js'
import {
  AI_SETTINGS_BODY_CLASS,
  AI_SETTINGS_CARD_CLASS,
  AI_SETTINGS_HEADER_CLASS,
  AI_SETTINGS_SUBTITLE_CLASS,
  AI_SETTINGS_TITLE_CLASS
} from './ai-settings-card-classes.js'
import { BACKUP_CARD_COPY_CLASS } from './BackupRow.js'
import { dismissOptionsUndoToast, showOptionsUndoToast } from './options-undo-toast-store.js'

type SessionStatusTone = 'neutral' | 'success' | 'warning' | 'error'

interface DeletedTabSessionUndoEntry {
  snapshot: DeletedTabSessionSubtreeSnapshot
  recycleBlueprint?: DeletedFolderBlueprint
}

const DEFAULT_DESCRIPTION_COPY =
  '把当前窗口标签页与分组保存为书签快照，随时按组一键恢复'

const EMPTY_SESSIONS_COPY =
  '还没有保存的标签页快照，点击右上角即可保存当前窗口'

const LOAD_ERROR_BODY_COPY =
  '暂未能读取快照列表，可点击右上角「重试」再次加载。'

const MAX_PREVIEW_TABS_PER_SECTION = 40

const SESSION_LIST_CLASS =
  'm-0 flex list-none flex-col divide-y divide-ds-border-subtle p-0'

const SESSION_ITEM_CLASS =
  'px-5 py-4 transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-hover/35 max-[760px]:px-4'

const SESSION_ROW_CLASS =
  'grid grid-cols-[minmax(0,1fr)_auto] items-start gap-4 max-[680px]:grid-cols-1 max-[680px]:gap-3'

const SESSION_ACTIONS_CLASS =
  'flex min-w-0 flex-wrap items-center justify-end gap-2 max-[680px]:justify-start'

const RESTORE_BUTTON_CLASS =
  'border-ds-accent-line/60 bg-ds-accent-soft text-ds-accent-text hover:border-ds-accent hover:bg-ds-accent hover:text-ds-accent-contrast'

const PREVIEW_PANEL_CLASS =
  'mt-3 overflow-hidden rounded-ds-sm border border-ds-border-subtle bg-ds-page/60'

const PREVIEW_SCROLL_CLASS =
  'max-h-[260px] divide-y divide-ds-border-subtle overflow-y-auto'

const PREVIEW_GROUP_HEADER_CLASS =
  'flex items-center justify-between gap-2 bg-ds-surface-1/75 px-3 py-2 text-xs'

const PREVIEW_TAB_LINK_CLASS =
  'flex min-w-0 items-center justify-between gap-3 px-3 py-2 text-left no-underline transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-hover/50 focus-visible:outline-none focus-visible:shadow-ds-focus'

function hasChromeBookmarksApi(): boolean {
  return typeof chrome !== 'undefined' && typeof chrome.bookmarks?.getTree === 'function'
}

function indexFolderNodes(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[]
): Map<string, chrome.bookmarks.BookmarkTreeNode> {
  const folderMap = new Map<string, chrome.bookmarks.BookmarkTreeNode>()
  const pendingNodes: chrome.bookmarks.BookmarkTreeNode[] = [...tree]

  while (pendingNodes.length > 0) {
    const currentNode = pendingNodes.pop()
    if (!currentNode || currentNode.url) {
      continue
    }
    const normalizedId = String(currentNode.id ?? '').trim()
    if (normalizedId) {
      folderMap.set(normalizedId, currentNode)
    }
    if (Array.isArray(currentNode.children)) {
      for (const childNode of currentNode.children) {
        if (childNode && !childNode.url) {
          pendingNodes.push(childNode)
        }
      }
    }
  }

  return folderMap
}

function buildFallbackFolderNode(session: SavedTabSessionSummary): TabSessionBookmarkNode {
  const children: TabSessionBookmarkNode[] = [
    ...session.ungroupedTabs.map((tab) => ({
      id: tab.id,
      title: tab.title,
      url: tab.url
    })),
    ...session.groups.map((group) => ({
      id: group.id,
      title: group.title,
      children: group.tabs.map((tab) => ({
        id: tab.id,
        title: tab.title,
        url: tab.url
      }))
    }))
  ]

  return {
    id: session.folderId,
    parentId: session.parentId,
    title: session.title,
    dateAdded: session.dateAdded,
    children
  }
}

function collectSessionBookmarkIds(session: SavedTabSessionSummary): string[] {
  const bookmarkIds: string[] = []
  for (const tab of session.ungroupedTabs) {
    if (tab.id) {
      bookmarkIds.push(tab.id)
    }
  }
  for (const group of session.groups) {
    for (const tab of group.tabs) {
      if (tab.id) {
        bookmarkIds.push(tab.id)
      }
    }
  }
  return bookmarkIds
}

function formatUndoDeleteFeedback(
  snapshot: DeletedTabSessionSubtreeSnapshot,
  result: RestoreDeletedTabSessionSubtreeResult
): { message: string; tone: SessionStatusTone } {
  const partialNotes: string[] = []
  if (result.failedBookmarkCount > 0) {
    partialNotes.push(`${result.failedBookmarkCount} 个标签页未能恢复`)
  }
  if (result.failedSubfolderCount > 0) {
    partialNotes.push(`${result.failedSubfolderCount} 个分组未能恢复`)
  }
  if (result.usedFallbackParent) {
    partialNotes.push('原目录已变更，已放入默认快照目录')
  }
  const baseSummary = `已撤销删除，恢复快照「${snapshot.title}」（${result.restoredBookmarkCount} 个标签页）`
  if (partialNotes.length > 0) {
    return {
      tone: result.failedBookmarkCount > 0 || result.failedSubfolderCount > 0 ? 'warning' : 'success',
      message: `${baseSummary}；${partialNotes.join('，')}。`
    }
  }
  return {
    tone: 'success',
    message: `${baseSummary}。`
  }
}

function formatSaveFeedback(result: {
  folderTitle: string
  savedCount: number
  skippedCount: number
  groupCount?: number
}): string {
  const groupSuffix =
    typeof result.groupCount === 'number' && result.groupCount > 0
      ? `（含 ${result.groupCount} 个分组）`
      : ''
  const skippedSuffix =
    result.skippedCount > 0
      ? `，已跳过 ${result.skippedCount} 个系统页或重复页`
      : ''
  return `已保存 ${result.savedCount} 个标签页${groupSuffix}到「${result.folderTitle}」${skippedSuffix}。`
}

function formatRestoreFeedback(
  sessionTitle: string,
  result: RestoreTabSessionFolderResult
): { message: string; tone: SessionStatusTone } {
  const failedCount = result.failedCount ?? 0
  if (result.openedCount === 0) {
    if (failedCount > 0) {
      return {
        tone: 'error',
        message: `恢复快照「${sessionTitle}」失败，${failedCount} 个标签页无法打开。`
      }
    }
    return {
      tone: 'warning',
      message: `快照「${sessionTitle}」没有可打开的网页标签页。`
    }
  }

  const groupedCount =
    result.groups.filter((group) => group.grouped).length +
    (result.ungroupedOpenedCount > 0 && result.ungroupedGrouped ? 1 : 0)

  const summaryPrefix =
    groupedCount > 1
      ? `已按 ${groupedCount} 个分组恢复 ${result.openedCount} 个标签页`
      : groupedCount === 1
        ? `已在标签页组恢复 ${result.openedCount} 个标签页`
        : `已在后台恢复 ${result.openedCount} 个标签页`

  const extraNotes: string[] = []
  if (failedCount > 0) {
    extraNotes.push(`另有 ${failedCount} 个标签页打开失败`)
  }
  if (result.truncatedCount > 0) {
    extraNotes.push(`单次上限 ${DEFAULT_MAX_FOLDER_OPEN_TABS} 个，已跳过其余 ${result.truncatedCount} 个`)
  }
  if (extraNotes.length > 0) {
    return {
      tone: 'warning',
      message: `${summaryPrefix}（${extraNotes.join('；')}）。`
    }
  }

  return {
    tone: 'success',
    message: `${summaryPrefix}（来自「${sessionTitle}」）。`
  }
}

function renderPreviewTabRows(tabs: readonly SavedTabSessionTab[], sectionKey: string) {
  const visibleTabs = tabs.slice(0, MAX_PREVIEW_TABS_PER_SECTION)
  const hiddenCount = Math.max(0, tabs.length - visibleTabs.length)

  return (
    <ul className="m-0 flex list-none flex-col divide-y divide-ds-border-subtle/70 p-0">
      {visibleTabs.map((tab, tabIndex) => (
        <li key={tab.id || `${sectionKey}-${tabIndex}-${tab.url}`}>
          <a
            href={tab.url}
            target="_blank"
            rel="noopener noreferrer"
            className={PREVIEW_TAB_LINK_CLASS}
            title={`${tab.title} — ${tab.url}`}
          >
            <span className="min-w-0 truncate text-xs text-ds-text-primary">
              {tab.title}
            </span>
            <span className="max-w-[40%] shrink-0 truncate font-mono text-xs text-ds-text-muted">
              {tab.domain}
            </span>
          </a>
        </li>
      ))}
      {hiddenCount > 0 ? (
        <li className="px-3 py-2 text-xs text-ds-text-muted">
          其余 {hiddenCount} 个标签页已折叠，恢复时仍会按顺序读取。
        </li>
      ) : null}
    </ul>
  )
}

export interface TabSessionsCardProps {
  active?: boolean
}

export function TabSessionsCard({ active = true }: TabSessionsCardProps = {}) {
  const [sessions, setSessions] = useState<SavedTabSessionSummary[]>([])
  const [loading, setLoading] = useState(active)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [statusMessage, setStatusMessage] = useState('')
  const [statusTone, setStatusTone] = useState<SessionStatusTone>('neutral')
  const [saving, setSaving] = useState(false)
  const [restoringFolderId, setRestoringFolderId] = useState<string | null>(null)
  const [deletingFolderId, setDeletingFolderId] = useState<string | null>(null)
  const [undoingDelete, setUndoingDelete] = useState(false)
  const [lastDeletedSnapshot, setLastDeletedSnapshot] =
    useState<DeletedTabSessionUndoEntry | null>(null)
  const [pendingDeleteFolderId, setPendingDeleteFolderId] = useState<string | null>(null)
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [savingRename, setSavingRename] = useState(false)
  const [expandedFolderIds, setExpandedFolderIds] = useState<Set<string>>(() => new Set())

  const mountedRef = useRef(true)
  const activeRef = useRef(active)
  const hasLoadedOnceRef = useRef(false)
  const needsRefreshRef = useRef(false)
  const loadGenerationRef = useRef(0)
  const folderNodesRef = useRef<Map<string, chrome.bookmarks.BookmarkTreeNode>>(new Map())
  const mutationBusyRef = useRef(false)
  const executeUndoDeleteRef = useRef<
    ((entry: DeletedTabSessionUndoEntry, source?: 'toast' | 'button') => Promise<void>) | null
  >(null)

  const loadSessions = useCallback(async (options?: { silent?: boolean }) => {
    const requestGeneration = ++loadGenerationRef.current

    if (!hasChromeBookmarksApi()) {
      if (mountedRef.current && requestGeneration === loadGenerationRef.current) {
        hasLoadedOnceRef.current = true
        needsRefreshRef.current = false
        setLoadError('当前环境不可访问浏览器书签接口，无法读取快照。')
        setLoading(false)
        setRefreshing(false)
      }
      return
    }

    if (!options?.silent) {
      setRefreshing(true)
    }

    try {
      const tree = await getFreshBookmarkTree()
      if (!mountedRef.current || requestGeneration !== loadGenerationRef.current) {
        return
      }

      folderNodesRef.current = indexFolderNodes(tree)
      hasLoadedOnceRef.current = true
      needsRefreshRef.current = false
      const nextSessions = collectSavedTabSessions(tree)
      const validFolderIds = new Set(nextSessions.map((session) => session.folderId))

      setSessions(nextSessions)
      setLoadError('')
      setExpandedFolderIds((previousExpanded) => {
        let changed = false
        const nextExpanded = new Set<string>()
        for (const folderId of previousExpanded) {
          if (validFolderIds.has(folderId)) {
            nextExpanded.add(folderId)
          } else {
            changed = true
          }
        }
        return changed ? nextExpanded : previousExpanded
      })
      setPendingDeleteFolderId((currentId) =>
        currentId && validFolderIds.has(currentId) ? currentId : null
      )
      setRenamingFolderId((currentId) =>
        currentId && validFolderIds.has(currentId) ? currentId : null
      )
    } catch (error) {
      if (!mountedRef.current || requestGeneration !== loadGenerationRef.current) {
        return
      }
      hasLoadedOnceRef.current = true
      const detail = error instanceof Error ? error.message : '读取标签页快照失败，请重试。'
      setLoadError(detail)
    } finally {
      if (mountedRef.current && requestGeneration === loadGenerationRef.current) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true

    const unsubscribe = subscribeToBookmarkLibraryChanges(() => {
      if (!mountedRef.current || mutationBusyRef.current) {
        return
      }
      if (!activeRef.current) {
        needsRefreshRef.current = true
        return
      }
      void loadSessions({ silent: true })
    })

    return () => {
      mountedRef.current = false
      loadGenerationRef.current += 1
      unsubscribe()
    }
  }, [loadSessions])

  useEffect(() => {
    activeRef.current = active
    if (!active) {
      return
    }
    if (!hasLoadedOnceRef.current) {
      setLoading(true)
      void loadSessions()
      return
    }
    if (needsRefreshRef.current && !mutationBusyRef.current) {
      needsRefreshRef.current = false
      void loadSessions({ silent: true })
    }
  }, [active, loadSessions])

  const handleManualRefresh = useCallback(() => {
    setStatusMessage('')
    setStatusTone('neutral')
    void loadSessions()
  }, [loadSessions])

  const handleSaveCurrentWindow = useCallback(() => {
    if (mutationBusyRef.current) {
      return
    }
    if (!hasChromeBookmarksApi()) {
      setStatusMessage('当前环境不可访问浏览器书签接口，无法保存快照。')
      setStatusTone('error')
      return
    }

    mutationBusyRef.current = true
    setSaving(true)
    setPendingDeleteFolderId(null)
    setRenamingFolderId(null)
    setStatusMessage('正在保存当前窗口标签页…')
    setStatusTone('neutral')

    const savePromise = saveCurrentWindowTabsToSessionsRoot(
      {},
      {
        createBookmark,
        removeBookmark,
        getBookmarkTree: getFreshBookmarkTree
      }
    )

    void savePromise
      .then(async (result) => {
        if (!mountedRef.current) {
          return
        }
        await loadSessions({ silent: true })
        if (!mountedRef.current) {
          return
        }
        setStatusMessage(formatSaveFeedback(result))
        setStatusTone('success')
      })
      .catch(async (error) => {
        if (!mountedRef.current) {
          return
        }
        const detail = error instanceof Error ? error.message : '保存当前窗口标签页失败，请重试。'
        setStatusMessage(detail)
        setStatusTone('error')
        await loadSessions({ silent: true }).catch((reloadError) => {
          console.warn('[Curator] 操作失败后刷新标签页快照列表失败', reloadError)
        })
      })
      .finally(() => {
        mutationBusyRef.current = false
        if (mountedRef.current) {
          setSaving(false)
        }
      })
  }, [loadSessions])

  const handleRestoreSession = useCallback((session: SavedTabSessionSummary) => {
    if (mutationBusyRef.current) {
      return
    }
    if (typeof chrome === 'undefined' || typeof chrome.tabs?.create !== 'function') {
      setStatusMessage('当前环境不可打开浏览器标签页，无法恢复快照。')
      setStatusTone('error')
      return
    }

    const folderNode: TabSessionBookmarkNode =
      folderNodesRef.current.get(session.folderId) ?? buildFallbackFolderNode(session)

    mutationBusyRef.current = true
    setRestoringFolderId(session.folderId)
    setPendingDeleteFolderId(null)
    setStatusMessage(`正在恢复「${session.title}」…`)
    setStatusTone('neutral')

    const restorePromise = restoreTabSessionFolderInChrome(
      {
        folder: folderNode,
        maxTabs: DEFAULT_MAX_FOLDER_OPEN_TABS
      },
      createTab
    )

    void restorePromise
      .then((result) => {
        if (!mountedRef.current) {
          return
        }
        const feedback = formatRestoreFeedback(session.title, result)
        setStatusMessage(feedback.message)
        setStatusTone(feedback.tone)
      })
      .catch((error) => {
        if (!mountedRef.current) {
          return
        }
        const detail = error instanceof Error ? error.message : '恢复快照失败，请重试。'
        setStatusMessage(`恢复「${session.title}」失败：${detail}`)
        setStatusTone('error')
      })
      .finally(() => {
        mutationBusyRef.current = false
        if (mountedRef.current) {
          setRestoringFolderId(null)
        }
      })
  }, [])

  const executeUndoDelete = useCallback(
    async (
      undoEntry: DeletedTabSessionUndoEntry,
      source: 'toast' | 'button' = 'button'
    ) => {
      const { snapshot, recycleBlueprint } = undoEntry
      if (mutationBusyRef.current) {
        showOptionsUndoToast({
          title: '当前有其他快照操作进行中',
          detail: '请待当前操作完成后再点击撤销恢复。',
          tone: 'error',
          onUndo: () => executeUndoDeleteRef.current?.(undoEntry, 'toast')
        })
        return
      }
      if (!hasChromeBookmarksApi()) {
        const message = '当前环境不可访问浏览器书签接口，无法撤销删除。'
        if (mountedRef.current) {
          setStatusMessage(message)
          setStatusTone('error')
        }
        showOptionsUndoToast({
          title: `恢复快照「${snapshot.title}」失败`,
          detail: message,
          tone: 'error'
        })
        return
      }

      if (source === 'button') {
        dismissOptionsUndoToast()
      }

      mutationBusyRef.current = true
      if (mountedRef.current) {
        setUndoingDelete(true)
        setPendingDeleteFolderId(null)
        setRenamingFolderId(null)
        setStatusMessage(`正在撤销删除并恢复快照「${snapshot.title}」…`)
        setStatusTone('neutral')
      }

      try {
        let feedback: { message: string; tone: SessionStatusTone }
        if (recycleBlueprint) {
          await withSuppressedAutoBookmarkMutations(
            async () => {
              let provisionalRootClaim: ProvisionalRootClaim | null = null
              let resolvedRootFolderId = ''
              let failureSummary: RestoreFolderTreeUndoFailureSummary | null = null
              try {
                await restoreFolderTreeFromUndo(recycleBlueprint, {
                  progressKey: recycleBlueprint,
                  deferCleanupErrorFormatting: true,
                  prepareRootSessionFolder: snapshot.inSnapshotRoot
                    ? async ({ blueprint, reusableProgress }) => {
                        const acquired = await acquireTabSessionsRootForRecycleRestore(
                          {
                            expectedParentId: blueprint.parentId,
                            sessionTitle: blueprint.title || '未命名文件夹',
                            destinationIndex: blueprint.index,
                            reusableProgress
                          },
                          {
                            getBookmarkTree: getFreshBookmarkTree,
                            createBookmark,
                            removeBookmark
                          }
                        )
                        resolvedRootFolderId = acquired.parent.id
                        provisionalRootClaim = acquired.provisionalClaim
                        return {
                          tree: acquired.tree,
                          parent: acquired.parent,
                          restoredRoot: acquired.restoredRoot,
                          reusedRoot: acquired.reusedRoot
                        }
                      }
                    : undefined,
                  onFailureSummary: (summary) => {
                    failureSummary = summary
                  }
                })
                await confirmTabSessionsRootClaim(provisionalRootClaim, resolvedRootFolderId)
              } catch (restoreError) {
                const summary = failureSummary as RestoreFolderTreeUndoFailureSummary | null
                const combinedFailedCleanups: CleanupFailureDetail[] = summary
                  ? [...summary.failedCleanups]
                  : []
                if (
                  summary &&
                  (summary.restoredBookmarkCount > 0 || summary.rootSessionStatus === 'non-empty')
                ) {
                  await confirmTabSessionsRootClaim(provisionalRootClaim, resolvedRootFolderId)
                } else if (provisionalRootClaim) {
                  if (summary?.rootSessionStatus === 'failed') {
                    await releaseProvisionalClaimWithoutDeleting(provisionalRootClaim)
                    console.warn(
                      `[Curator] 因恢复失败的空快照目录未能清理，保留新建空根目录「${provisionalRootClaim.folderTitle}」`
                    )
                    combinedFailedCleanups.push({ title: provisionalRootClaim.folderTitle })
                  } else {
                    const cleanup = await rollbackTabSessionsRootClaim(
                      provisionalRootClaim,
                      { removeBookmark, getBookmarkTree: getFreshBookmarkTree },
                      {
                        ignoreRemovedChildIds: summary?.cleanedRestoredRootId
                          ? [summary.cleanedRestoredRootId]
                          : []
                      }
                    )
                    if (cleanup.status === 'failed') {
                      combinedFailedCleanups.push({
                        title: cleanup.folderTitle,
                        error: cleanup.error
                      })
                    }
                  }
                }
                if (combinedFailedCleanups.length > 0) {
                  throw appendCleanupFailureToError(restoreError, combinedFailedCleanups)
                }
                throw restoreError
              }
            },
            { reason: 'tab-session-delete-undo' }
          )
          const groupSuffix = snapshot.subfolderCount > 0 ? `、${snapshot.subfolderCount} 个分组` : ''
          feedback = {
            message: `已从回收站恢复快照「${snapshot.title}」（含 ${snapshot.bookmarkCount} 个标签页${groupSuffix}及关联元数据）。`,
            tone: 'success'
          }
        } else {
          const restoreResult = await withSuppressedAutoBookmarkMutations(
            () =>
              restoreDeletedTabSessionSubtree(snapshot, {
                createBookmark,
                getBookmarkTree: getFreshBookmarkTree,
                removeBookmark
              }),
            { reason: 'tab-session-delete-undo' }
          )
          feedback = formatUndoDeleteFeedback(snapshot, restoreResult)
        }
        if (mountedRef.current) {
          setLastDeletedSnapshot((currentEntry) =>
            currentEntry === undoEntry ? null : currentEntry
          )
          if (activeRef.current) {
            await loadSessions({ silent: true })
          } else {
            needsRefreshRef.current = true
          }
          if (mountedRef.current) {
            setStatusMessage(feedback.message)
            setStatusTone(feedback.tone)
          }
        }
        if (!mountedRef.current || !activeRef.current || feedback.tone === 'warning') {
          showOptionsUndoToast({
            title:
              feedback.tone === 'warning'
                ? `快照「${snapshot.title}」部分恢复`
                : `已恢复快照「${snapshot.title}」`,
            detail: feedback.message,
            tone: feedback.tone === 'warning' ? 'error' : 'success'
          })
        }
      } catch (undoError) {
        console.warn('[Curator] 撤销删除标签页快照失败', undoError)
        const undoDetail =
          undoError instanceof Error ? undoError.message : '恢复快照失败，请重试。'
        if (mountedRef.current) {
          setStatusMessage(`恢复快照「${snapshot.title}」失败：${undoDetail}`)
          setStatusTone('error')
        }
        showOptionsUndoToast({
          title: `恢复快照「${snapshot.title}」失败`,
          detail: undoDetail,
          tone: 'error',
          onUndo: () => executeUndoDeleteRef.current?.(undoEntry, 'toast')
        })
      } finally {
        mutationBusyRef.current = false
        if (mountedRef.current) {
          setUndoingDelete(false)
        }
      }
    },
    [loadSessions]
  )

  executeUndoDeleteRef.current = executeUndoDelete

  const handleConfirmDelete = useCallback(
    async (session: SavedTabSessionSummary) => {
      if (mutationBusyRef.current) {
        return
      }
      if (!hasChromeBookmarksApi()) {
        setStatusMessage('当前环境不可访问浏览器书签接口，无法删除快照。')
        setStatusTone('error')
        return
      }

      mutationBusyRef.current = true
      setDeletingFolderId(session.folderId)
      setPendingDeleteFolderId(null)
      setRenamingFolderId(null)
      setStatusMessage(`正在删除快照「${session.title}」…`)
      setStatusTone('neutral')

      try {
        const latestTree = await getFreshBookmarkTree()
        const locatedFolder = findTabSessionFolderInTree(latestTree, session.folderId)
        if (!locatedFolder) {
          if (mountedRef.current) {
            await loadSessions({ silent: true })
            if (mountedRef.current) {
              setStatusMessage(`快照「${session.title}」已不存在或已被移除。`)
              setStatusTone('warning')
            }
          }
          return
        }

        const capturedSnapshot = captureTabSessionSubtreeSnapshot(locatedFolder.node, {
          fallbackTitle: session.title,
          fallbackParentId: locatedFolder.parentId || session.parentId,
          fallbackIndex: locatedFolder.index,
          inSnapshotRoot: session.inSnapshotRoot
        })

        const targetBookmarkIds = collectSessionBookmarkIds(session)
        const targetFolderIds = [
          session.folderId,
          ...session.groups.map((group) => group.id).filter(Boolean)
        ]

        dismissOptionsUndoToast()

        await createAutoBackupBeforeDangerousOperation({
          kind: 'folder-cleanup-delete',
          source: 'options',
          reason: `删除标签页快照：${session.title}`,
          targetBookmarkIds,
          targetFolderIds,
          estimatedChangeCount: Math.max(1, targetBookmarkIds.length + targetFolderIds.length)
        })

        const folderNodeForRecycle: chrome.bookmarks.BookmarkTreeNode = {
          ...(locatedFolder.node as chrome.bookmarks.BookmarkTreeNode),
          id: String(locatedFolder.node.id || session.folderId),
          title: String(locatedFolder.node.title || session.title),
          parentId: String(locatedFolder.node.parentId || locatedFolder.parentId || session.parentId || ''),
          index: typeof locatedFolder.node.index === 'number' ? locatedFolder.node.index : locatedFolder.index
        }
        const recycleDeleteResult = await withSuppressedAutoBookmarkMutations(
          () =>
            deleteFolderTreeToRecycle(folderNodeForRecycle, {
              path: session.folderPath || capturedSnapshot.title,
              source: '删除标签页快照'
            }),
          { reason: 'tab-session-delete' }
        )

        const deletedTabCount =
          recycleDeleteResult.bookmarkCount || capturedSnapshot.bookmarkCount || session.totalTabCount
        const undoEntry: DeletedTabSessionUndoEntry = {
          snapshot: capturedSnapshot,
          recycleBlueprint: recycleDeleteResult.blueprint
        }
        if (!mountedRef.current) {
          return
        }
        setLastDeletedSnapshot(undoEntry)
        await loadSessions({ silent: true })
        if (!mountedRef.current) {
          return
        }
        setStatusMessage(
          `已将快照「${capturedSnapshot.title}」（含 ${deletedTabCount} 个标签页）移入回收站，可一键撤销或稍后在回收站恢复。`
        )
        setStatusTone('success')
        showOptionsUndoToast({
          title: `已将快照「${capturedSnapshot.title}」移入回收站`,
          detail: `共 ${deletedTabCount} 个标签页，可一键撤销恢复目录与关联元数据，或稍后在回收站找回。`,
          onUndo: () => executeUndoDeleteRef.current?.(undoEntry, 'toast')
        })
      } catch (error) {
        console.warn('[Curator] 删除标签页快照并移入回收站失败', error)
        if (!mountedRef.current) {
          return
        }
        const detail = error instanceof Error ? error.message : '删除快照失败，请重试。'
        setStatusMessage(`删除「${session.title}」失败：${detail}`)
        setStatusTone('error')
        await loadSessions({ silent: true }).catch((reloadError) => {
          console.warn('[Curator] 操作失败后刷新标签页快照列表失败', reloadError)
        })
      } finally {
        mutationBusyRef.current = false
        if (mountedRef.current) {
          setDeletingFolderId(null)
        }
      }
    },
    [loadSessions]
  )

  const handleStartRename = useCallback((session: SavedTabSessionSummary) => {
    setPendingDeleteFolderId(null)
    setRenamingFolderId(session.folderId)
    setRenameDraft(session.title)
  }, [])

  const handleCancelRename = useCallback(() => {
    setRenamingFolderId(null)
    setRenameDraft('')
  }, [])

  const handleCommitRename = useCallback(
    async (session: SavedTabSessionSummary, event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      if (mutationBusyRef.current) {
        return
      }

      const trimmedTitle = renameDraft.trim()
      if (!trimmedTitle) {
        setStatusMessage('快照名称不能为空。')
        setStatusTone('warning')
        return
      }

      if (trimmedTitle === session.title) {
        setRenamingFolderId(null)
        setRenameDraft('')
        return
      }

      if (isTabSessionsRootFolderTitle(trimmedTitle)) {
        setStatusMessage('不能使用保留目录名「标签页快照」，请换一个名称。')
        setStatusTone('error')
        return
      }

      if (!hasChromeBookmarksApi()) {
        setStatusMessage('当前环境不可访问浏览器书签接口，无法重命名快照。')
        setStatusTone('error')
        return
      }

      mutationBusyRef.current = true
      setSavingRename(true)
      setStatusMessage(`正在重命名快照「${session.title}」…`)
      setStatusTone('neutral')

      try {
        let movedToSnapshotRoot = false
        const needsMoveToSnapshotRoot =
          !session.inSnapshotRoot && !isTimestampedTabSessionTitle(trimmedTitle)
        await withSuppressedAutoBookmarkMutations(
          async () => {
            if (needsMoveToSnapshotRoot) {
              movedToSnapshotRoot = await moveSessionFolderIntoSessionsRoot(
                {
                  folderId: session.folderId,
                  currentParentId: session.parentId
                },
                {
                  getBookmarkTree: getFreshBookmarkTree,
                  createBookmark,
                  moveBookmark,
                  removeBookmark
                }
              )
            }
            await updateBookmark(session.folderId, { title: trimmedTitle })
          },
          { reason: 'tab-session-rename' }
        )
        if (!mountedRef.current) {
          return
        }
        setRenamingFolderId(null)
        setRenameDraft('')
        await loadSessions({ silent: true })
        if (!mountedRef.current) {
          return
        }
        setStatusMessage(
          movedToSnapshotRoot
            ? `已将快照重命名为「${trimmedTitle}」并归入「标签页快照」目录。`
            : `已将快照重命名为「${trimmedTitle}」。`
        )
        setStatusTone('success')
      } catch (error) {
        try {
          await loadSessions({ silent: true })
        } catch {
          // Keep the original rename error visible to the user.
        }
        if (!mountedRef.current) {
          return
        }
        const detail = error instanceof Error ? error.message : '重命名快照失败，请重试。'
        setStatusMessage(`重命名失败：${detail}`)
        setStatusTone('error')
      } finally {
        mutationBusyRef.current = false
        if (mountedRef.current) {
          setSavingRename(false)
        }
      }
    },
    [loadSessions, renameDraft]
  )

  const handleToggleExpand = useCallback((folderId: string) => {
    setExpandedFolderIds((previousExpanded) => {
      const nextExpanded = new Set(previousExpanded)
      if (nextExpanded.has(folderId)) {
        nextExpanded.delete(folderId)
      } else {
        nextExpanded.add(folderId)
      }
      return nextExpanded
    })
  }, [])

  const isActionBusy =
    saving ||
    restoringFolderId !== null ||
    deletingFolderId !== null ||
    undoingDelete ||
    savingRename
  const isCardBusy = loading || refreshing || isActionBusy

  const effectiveStatusMessage =
    loadError || statusMessage || DEFAULT_DESCRIPTION_COPY
  const effectiveStatusTone: SessionStatusTone = loadError
    ? 'error'
    : statusMessage
      ? statusTone
      : 'neutral'

  return (
    <AiProviderCard
      as="section"
      id="settings-tab-sessions"
      aria-labelledby="tab-sessions-title"
      aria-busy={isCardBusy || undefined}
      className={AI_SETTINGS_CARD_CLASS}
      title={
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 id="tab-sessions-title" className={AI_SETTINGS_TITLE_CLASS}>
            标签页会话快照
          </h2>
          {!loading && sessions.length > 0 ? (
            <Badge tone="neutral" className="tabular-nums">
              {sessions.length} 份
            </Badge>
          ) : null}
        </div>
      }
      description={
        <StatusMessage
          id="tab-sessions-status"
          className={AI_SETTINGS_SUBTITLE_CLASS}
          reserve={[DEFAULT_DESCRIPTION_COPY]}
          tone={effectiveStatusTone}
        >
          {effectiveStatusMessage}
        </StatusMessage>
      }
      status={
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {lastDeletedSnapshot ? (
            <Button
              id="tab-sessions-undo-delete"
              size="sm"
              variant="secondary"
              disabled={isActionBusy}
              aria-label={`撤销删除快照：${lastDeletedSnapshot.snapshot.title}`}
              onClick={() => void executeUndoDelete(lastDeletedSnapshot, 'button')}
            >
              <Icon name="RotateCcw" size={14} aria-hidden="true" />
              <StableLabel
                reserve={['撤销删除', '正在恢复…']}
                text={undoingDelete ? '正在恢复…' : '撤销删除'}
              />
            </Button>
          ) : null}
          <Button
            id="tab-sessions-save-current"
            size="sm"
            variant="secondary"
            disabled={isActionBusy}
            onClick={handleSaveCurrentWindow}
          >
            <Icon name="Save" size={14} aria-hidden="true" />
            <StableLabel
              reserve={['保存当前窗口', '正在保存…']}
              text={saving ? '正在保存…' : '保存当前窗口'}
            />
          </Button>
          <Button
            id="tab-sessions-refresh"
            size="sm"
            variant={loadError ? 'secondary' : 'ghost'}
            disabled={isCardBusy}
            aria-label={loadError ? '重试读取标签页会话快照' : '刷新标签页会话快照'}
            onClick={handleManualRefresh}
          >
            <Icon name="RefreshCw" size={14} className={refreshing ? 'animate-spin motion-reduce:animate-none' : undefined} aria-hidden="true" />
            <StableLabel reserve={['刷新', '重试']} text={loadError ? '重试' : '刷新'} />
          </Button>
        </div>
      }
      headerClassName={AI_SETTINGS_HEADER_CLASS}
      copyClassName={BACKUP_CARD_COPY_CLASS}
      iconName={false}
      bodyClassName={sessions.length > 0 ? AI_SETTINGS_BODY_CLASS : 'px-6 py-4 max-[760px]:px-4'}
    >
      {loading && sessions.length === 0 ? (
        <div className="grid gap-3 py-1" aria-hidden="true">
          <div className="curator-skeleton-shimmer h-10 rounded-ds-sm bg-ds-surface-2" />
          <div className="curator-skeleton-shimmer h-10 rounded-ds-sm bg-ds-surface-2/70" />
        </div>
      ) : !loading && loadError && sessions.length === 0 ? (
        <EmptyState
          size="inline"
          icon="AlertTriangle"
          title={LOAD_ERROR_BODY_COPY}
          className="px-0 py-1"
        />
      ) : !loading && !loadError && sessions.length === 0 ? (
        <EmptyState
          size="inline"
          icon="Layers"
          title={EMPTY_SESSIONS_COPY}
          className="px-0 py-1"
        />
      ) : sessions.length > 0 ? (
        <ul className={SESSION_LIST_CLASS} aria-label="已保存的标签页会话快照">
            {sessions.map((session) => {
              const isExpanded = expandedFolderIds.has(session.folderId)
              const isRestoringThis = restoringFolderId === session.folderId
              const isDeletingThis = deletingFolderId === session.folderId
              const isPendingDelete = pendingDeleteFolderId === session.folderId
              const isRenamingThis = renamingFolderId === session.folderId
              const previewPanelId = `tab-session-preview-${session.folderId}`

              return (
                <li key={session.folderId} className={SESSION_ITEM_CLASS}>
                  <div className={SESSION_ROW_CLASS}>
                    <div className="min-w-0">
                      {isRenamingThis ? (
                        <form
                          className="flex min-w-0 flex-wrap items-center gap-2"
                          onSubmit={(event) => void handleCommitRename(session, event)}
                        >
                          <Input
                            size="sm"
                            autoFocus
                            value={renameDraft}
                            disabled={savingRename}
                            aria-label="编辑快照名称"
                            className="min-w-[160px] flex-1"
                            onChange={(event) => setRenameDraft(event.currentTarget.value)}
                            onKeyDown={(event) => {
                              if (event.nativeEvent.isComposing || event.keyCode === 229) {
                                return
                              }
                              if (event.key === 'Escape') {
                                event.preventDefault()
                                handleCancelRename()
                              }
                            }}
                          />
                          <Button
                            size="sm"
                            type="submit"
                            variant="primary"
                            disabled={savingRename || !renameDraft.trim()}
                          >
                            {savingRename ? '保存中…' : '保存'}
                          </Button>
                          <Button
                            size="sm"
                            type="button"
                            variant="ghost"
                            disabled={savingRename}
                            onClick={handleCancelRename}
                          >
                            取消
                          </Button>
                        </form>
                      ) : (
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span
                            className="min-w-0 text-sm font-medium leading-[1.4] text-ds-text-primary [overflow-wrap:anywhere]"
                            title={session.folderPath}
                          >
                            {session.title}
                          </span>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            disabled={isActionBusy}
                            aria-label={`重命名快照：${session.title}`}
                            title="重命名快照"
                            onClick={() => handleStartRename(session)}
                          >
                            <Icon name="Pencil" size={13} aria-hidden="true" />
                          </Button>
                        </div>
                      )}

                      <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs tabular-nums text-ds-text-muted">
                        {session.dateAdded > 0 ? (
                          <time dateTime={new Date(session.dateAdded).toISOString()}>
                            {formatDateTime(session.dateAdded)}
                          </time>
                        ) : (
                          <span>保存时间未知</span>
                        )}
                        <span aria-hidden="true">·</span>
                        <span>{session.totalTabCount} 个标签页</span>
                        {session.groups.length > 0 ? (
                          <Badge tone="neutral" className="tabular-nums">
                            {session.groups.length} 个分组
                          </Badge>
                        ) : null}
                      </div>
                    </div>

                    <div className={SESSION_ACTIONS_CLASS}>
                      {isPendingDelete ? (
                        <>
                          <Button
                            size="sm"
                            variant="danger"
                            disabled={isActionBusy}
                            aria-label={`确认删除快照：${session.title}`}
                            onClick={() => void handleConfirmDelete(session)}
                          >
                            <Icon name="Trash2" size={14} aria-hidden="true" />
                            <span>确认删除</span>
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={isActionBusy}
                            onClick={() => setPendingDeleteFolderId(null)}
                          >
                            取消
                          </Button>
                        </>
                      ) : (
                        <>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={isDeletingThis}
                            aria-expanded={isExpanded}
                            aria-controls={previewPanelId}
                            onClick={() => handleToggleExpand(session.folderId)}
                          >
                            <Icon
                              name={isExpanded ? 'FolderOpen' : 'Folder'}
                              size={14}
                              aria-hidden="true"
                            />
                            <StableLabel
                              reserve={['展开明细', '收起']}
                              text={isExpanded ? '收起' : '展开明细'}
                            />
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            className={RESTORE_BUTTON_CLASS}
                            disabled={isActionBusy}
                            aria-label={`一键恢复快照：${session.title}`}
                            onClick={() => handleRestoreSession(session)}
                          >
                            <Icon name="RotateCcw" size={14} aria-hidden="true" />
                            <StableLabel
                              reserve={['一键恢复', '正在恢复…']}
                              text={isRestoringThis ? '正在恢复…' : '一键恢复'}
                            />
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="text-ds-text-secondary hover:bg-ds-danger-soft hover:text-ds-danger-text"
                            disabled={isActionBusy}
                            aria-label={`删除快照：${session.title}`}
                            onClick={() => {
                              setRenamingFolderId(null)
                              setPendingDeleteFolderId(session.folderId)
                            }}
                          >
                            <Icon name="Trash2" size={14} aria-hidden="true" />
                            <span>{isDeletingThis ? '删除中…' : '删除'}</span>
                          </Button>
                        </>
                      )}
                    </div>
                  </div>

                  {isExpanded ? (
                    <div id={previewPanelId} className={PREVIEW_PANEL_CLASS}>
                      <div className={PREVIEW_SCROLL_CLASS}>
                        {session.groups.map((group, groupIndex) => (
                          <div key={group.id || `group-${groupIndex}-${group.title}`}>
                            <div className={PREVIEW_GROUP_HEADER_CLASS}>
                              <span className="flex min-w-0 items-center gap-1.5 font-medium text-ds-text-primary">
                                <Icon
                                  name="Layers"
                                  size={13}
                                  aria-hidden="true"
                                  className="shrink-0 text-ds-text-secondary"
                                />
                                <span className="truncate">{group.title}</span>
                              </span>
                              <span className="shrink-0 tabular-nums text-ds-text-muted">
                                {group.tabs.length} 个标签页
                              </span>
                            </div>
                            {renderPreviewTabRows(group.tabs, `group-${group.id || groupIndex}`)}
                          </div>
                        ))}

                        {session.ungroupedTabs.length > 0 ? (
                          <div>
                            {session.groups.length > 0 ? (
                              <div className={PREVIEW_GROUP_HEADER_CLASS}>
                                <span className="flex min-w-0 items-center gap-1.5 font-medium text-ds-text-secondary">
                                  <Icon
                                    name="Folder"
                                    size={13}
                                    aria-hidden="true"
                                    className="shrink-0 text-ds-text-muted"
                                  />
                                  <span className="truncate">未分组标签页</span>
                                </span>
                                <span className="shrink-0 tabular-nums text-ds-text-muted">
                                  {session.ungroupedTabs.length} 个标签页
                                </span>
                              </div>
                            ) : null}
                            {renderPreviewTabRows(session.ungroupedTabs, 'ungrouped')}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </li>
              )
            })}
        </ul>
      ) : null}
    </AiProviderCard>
  )
}
