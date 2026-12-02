import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { withSuppressedAutoBookmarkMutations } from '../../shared/auto-mutation-suppression.js'
import { createAutoBackupBeforeDangerousOperation } from '../../shared/backup.js'
import { getBookmarkTree, updateBookmark } from '../../shared/bookmarks-api.js'
import { getLocalStorage, setLocalStorage } from '../../shared/storage.js'
import {
  formatBookmarkUrlSyncWarning,
  rollbackBookmarkUrlSync,
  syncBookmarkUrlChanges,
  type BookmarkUrlSyncRollback
} from '../../shared/bookmark-url-sync.js'
import { buildDuplicateKey } from '../../shared/text.js'
import {
  AUTO_CLEAN_ON_CREATE_STORAGE_KEY,
  scanBookmarksForTrackingUrls,
  type BookmarkUrlCleanCandidate
} from '../../shared/url-cleaner.js'
import { Badge } from '../../ui/base/Badge'
import { Button } from '../../ui/base/Button'
import { CheckboxControl } from '../../ui/base/Checkbox'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { SwitchControl } from '../../ui/base/Switch'
import { Icon } from '../../ui/icons/Icon'
import {
  loadPowerToolboxBookmarksOnlySnapshot,
  reconcileUrlCleanerSelection,
  subscribeToBookmarkLibraryChanges
} from '../sections/power-toolbox.js'
import {
  navigateToOptionsSectionHash,
  readOptionsSectionAnchor,
  readOptionsSectionKey,
  subscribeToOptionsSectionChanges
} from '../options-section-store.js'
import {
  OPTION_COPY_CLASS,
  OPTION_COPY_TEXT_CLASS,
  OPTION_COPY_TITLE_CLASS,
  OPTION_LIST_HEADER_CLASS,
  OPTION_LIST_ROW_CLASS,
  OPTION_LIST_SECTION_CLASS,
  OPTION_PANEL_CLASS,
  OPTION_ROW_CLASS
} from './option-layout-classes.js'
import { OptionEmptyState } from './OptionEmptyState.js'
import { OptionPanelHeader } from './OptionPanelHeader.js'
import {
  OptionsSegmentedTabs,
  OptionsSubPanelLoading,
  type OptionsSegmentedTabItem
} from './OptionsSegmentedTabs.js'

const LazyUrlBulkReplacePanel = lazy(() =>
  import('./UrlBulkReplacePanel.js').then((module) => ({ default: module.UrlBulkReplacePanel }))
)
const LazyTitleCleanerPanel = lazy(() =>
  import('./TitleCleanerPanel.js').then((module) => ({ default: module.TitleCleanerPanel }))
)
const LazyFolderSortPanel = lazy(() =>
  import('./FolderSortPanel.js').then((module) => ({ default: module.FolderSortPanel }))
)
const LazyFolderComparePanel = lazy(() =>
  import('./FolderComparePanel.js').then((module) => ({ default: module.FolderComparePanel }))
)
const LazyDormantBookmarksPanel = lazy(() =>
  import('./DormantBookmarksPanel.js').then((module) => ({ default: module.DormantBookmarksPanel }))
)
const LazyFolderStructureCleanerPanel = lazy(() =>
  import('./FolderStructureCleanerPanel.js').then((module) => ({
    default: module.FolderStructureCleanerPanel
  }))
)

interface CleanedUndoEntry {
  bookmarkId: string
  title: string
  originalUrl: string
  cleanedUrl: string
}

type StatusTone = 'neutral' | 'success' | 'warning' | 'error'
type UrlCleanerTab =
  | 'tracking'
  | 'replace'
  | 'titles'
  | 'sort'
  | 'compare'
  | 'dormant'
  | 'structure'

const URL_CLEANER_TAB_ITEMS: readonly OptionsSegmentedTabItem<UrlCleanerTab>[] = [
  {
    value: 'tracking',
    label: '追踪参数净化',
    tabId: 'url-cleaner-tab-tracking',
    panelId: 'url-cleaner-tracking-panel'
  },
  {
    value: 'replace',
    label: '批量查找替换',
    tabId: 'url-cleaner-tab-replace',
    panelId: 'url-bulk-replace-panel'
  },
  {
    value: 'titles',
    label: '标题噪音净化',
    tabId: 'url-cleaner-tab-titles',
    panelId: 'url-title-cleaner-panel'
  },
  {
    value: 'sort',
    label: '文件夹排序',
    tabId: 'url-cleaner-tab-sort',
    panelId: 'url-folder-sort-panel'
  },
  {
    value: 'compare',
    label: '文件夹对比',
    tabId: 'url-cleaner-tab-compare',
    panelId: 'url-folder-compare-panel'
  },
  {
    value: 'dormant',
    label: '陈年书签',
    tabId: 'url-cleaner-tab-dormant',
    panelId: 'url-dormant-bookmarks-panel'
  },
  {
    value: 'structure',
    label: '目录结构瘦身',
    tabId: 'url-cleaner-tab-structure',
    panelId: 'url-folder-structure-panel'
  }
]

function resolveUrlCleanerTabFromAnchor(anchor: string): UrlCleanerTab {
  if (anchor === 'replace') return 'replace'
  if (anchor === 'titles') return 'titles'
  if (anchor === 'sort') return 'sort'
  if (anchor === 'compare') return 'compare'
  if (anchor === 'dormant') return 'dormant'
  if (anchor === 'structure') return 'structure'
  if (anchor === 'tracking' || anchor === 'auto-clean') return 'tracking'
  return 'tracking'
}

const CLEAN_BATCH_CHUNK_SIZE = 50

const SUMMARY_GRID_CLASS =
  'options-interactive-surface m-0 mt-5 grid grid-cols-4 gap-px overflow-hidden rounded-ds-lg border border-ds-border-subtle bg-ds-border-subtle max-[760px]:mt-4 max-[760px]:grid-cols-2'
const SUMMARY_CELL_CLASS = 'grid content-center gap-1.5 bg-ds-surface-1 px-5 py-4 max-[760px]:px-4'
const SUMMARY_LABEL_CLASS = 'block text-xs font-medium leading-4 text-ds-text-muted'
const SUMMARY_VALUE_CLASS =
  'm-0 text-2xl font-semibold leading-none tracking-[-0.03em] text-ds-text-primary tabular-nums'
const ACTION_BAR_CLASS =
  'mt-5 flex flex-wrap items-center justify-between gap-3 max-[760px]:mt-4'
const ACTION_GROUP_CLASS = 'flex min-w-0 flex-wrap items-center gap-2'
const STATUS_CLASS =
  'm-0 mt-3 text-xs leading-[1.5] text-ds-text-secondary tabular-nums [overflow-wrap:anywhere]'
const DIFF_BOX_CLASS =
  'mt-3 grid gap-1.5 rounded-ds-sm bg-ds-app/85 px-3.5 py-2.5 text-xs'
const AUTO_CLEAN_PANEL_CLASS =
  'options-interactive-surface curator-motion-surface mt-5 rounded-ds-lg border border-ds-border-subtle bg-ds-surface-1 max-[760px]:mt-4'

const RESTING_STATUS_RESERVE = ['净化前会自动创建恢复点，支持一键撤销本次更改。'] as const

function indexLiveBookmarksById(
  nodes: readonly chrome.bookmarks.BookmarkTreeNode[]
): Map<string, chrome.bookmarks.BookmarkTreeNode> {
  const bookmarkMap = new Map<string, chrome.bookmarks.BookmarkTreeNode>()
  const stack: chrome.bookmarks.BookmarkTreeNode[] = [...nodes]
  while (stack.length > 0) {
    const currentNode = stack.pop()
    if (!currentNode) {
      continue
    }
    if (currentNode.url) {
      bookmarkMap.set(currentNode.id, currentNode)
    }
    if (currentNode.children && currentNode.children.length > 0) {
      for (const childNode of currentNode.children) {
        stack.push(childNode)
      }
    }
  }
  return bookmarkMap
}

export function UrlCleanerSection({ active = true }: { active?: boolean } = {}) {
  const initialAnchor = readOptionsSectionKey() === 'url-cleaner' ? readOptionsSectionAnchor() : ''
  const initialTab = resolveUrlCleanerTabFromAnchor(initialAnchor)
  const [activeTab, setActiveTab] = useState<UrlCleanerTab>(() => initialTab)
  const [hasVisitedTracking, setHasVisitedTracking] = useState<boolean>(
    () => initialTab === 'tracking'
  )
  const [hasVisitedReplace, setHasVisitedReplace] = useState<boolean>(
    () => initialTab === 'replace'
  )
  const [hasVisitedTitles, setHasVisitedTitles] = useState<boolean>(
    () => initialTab === 'titles'
  )
  const [hasVisitedSort, setHasVisitedSort] = useState<boolean>(
    () => initialTab === 'sort'
  )
  const [hasVisitedCompare, setHasVisitedCompare] = useState<boolean>(
    () => initialTab === 'compare'
  )
  const [hasVisitedDormant, setHasVisitedDormant] = useState<boolean>(
    () => initialTab === 'dormant'
  )
  const [hasVisitedStructure, setHasVisitedStructure] = useState<boolean>(
    () => initialTab === 'structure'
  )
  const [candidates, setCandidates] = useState<BookmarkUrlCleanCandidate[]>([])
  const [totalScanned, setTotalScanned] = useState(0)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [visibleLimit, setVisibleLimit] = useState(100)
  const [loading, setLoading] = useState(() => active && initialTab === 'tracking')
  const [busyAction, setBusyAction] = useState<'idle' | 'cleaning' | 'undoing'>('idle')
  const [stoppingClean, setStoppingClean] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')
  const [statusTone, setStatusTone] = useState<StatusTone>('neutral')
  const [lastCleanedBatch, setLastCleanedBatch] = useState<CleanedUndoEntry[]>([])
  const [lastCleanSyncRollback, setLastCleanSyncRollback] = useState<BookmarkUrlSyncRollback | null>(null)
  const [autoCleanOnCreate, setAutoCleanOnCreate] = useState(false)
  const [autoCleanReady, setAutoCleanReady] = useState(false)
  const [autoCleanSaving, setAutoCleanSaving] = useState(false)
  const mutatingRef = useRef(false)
  const stopRequestedRef = useRef(false)
  const scanVersionRef = useRef(0)
  const hasInitializedSelectionRef = useRef(false)
  const mountedRef = useRef(true)
  const sectionActiveRef = useRef(active)
  const activeTabRef = useRef<UrlCleanerTab>(activeTab)
  const needsTrackingRefreshRef = useRef(true)
  const hasScannedOnceRef = useRef(false)

  useEffect(() => {
    const syncTabFromHash = () => {
      if (readOptionsSectionKey() !== 'url-cleaner') {
        return
      }
      const anchor = readOptionsSectionAnchor()
      if (anchor === 'replace') {
        setActiveTab('replace')
        setHasVisitedReplace(true)
      } else if (anchor === 'titles') {
        setActiveTab('titles')
        setHasVisitedTitles(true)
      } else if (anchor === 'sort') {
        setActiveTab('sort')
        setHasVisitedSort(true)
      } else if (anchor === 'compare') {
        setActiveTab('compare')
        setHasVisitedCompare(true)
      } else if (anchor === 'dormant') {
        setActiveTab('dormant')
        setHasVisitedDormant(true)
      } else if (anchor === 'structure') {
        setActiveTab('structure')
        setHasVisitedStructure(true)
      } else if (!anchor || anchor === 'tracking' || anchor === 'auto-clean') {
        setActiveTab('tracking')
        setHasVisitedTracking(true)
      }
    }
    const unsubscribe = subscribeToOptionsSectionChanges(syncTabFromHash)
    window.addEventListener('popstate', syncTabFromHash)
    window.addEventListener('hashchange', syncTabFromHash)
    return () => {
      unsubscribe()
      window.removeEventListener('popstate', syncTabFromHash)
      window.removeEventListener('hashchange', syncTabFromHash)
    }
  }, [])

  const handleSelectTab = useCallback((nextTab: UrlCleanerTab) => {
    setActiveTab(nextTab)
    if (nextTab === 'replace') {
      setHasVisitedReplace(true)
    } else if (nextTab === 'titles') {
      setHasVisitedTitles(true)
    } else if (nextTab === 'sort') {
      setHasVisitedSort(true)
    } else if (nextTab === 'compare') {
      setHasVisitedCompare(true)
    } else if (nextTab === 'dormant') {
      setHasVisitedDormant(true)
    } else if (nextTab === 'structure') {
      setHasVisitedStructure(true)
    } else {
      setHasVisitedTracking(true)
    }
    navigateToOptionsSectionHash(
      nextTab === 'replace'
        ? '#url-cleaner:replace'
        : nextTab === 'titles'
          ? '#url-cleaner:titles'
          : nextTab === 'sort'
            ? '#url-cleaner:sort'
            : nextTab === 'compare'
              ? '#url-cleaner:compare'
              : nextTab === 'dormant'
                ? '#url-cleaner:dormant'
                : nextTab === 'structure'
                  ? '#url-cleaner:structure'
                  : '#url-cleaner',
      { revealTarget: false }
    )
  }, [])

  const scanLibrary = useCallback(async (options?: { preserveStatus?: boolean }) => {
    const currentScanVersion = ++scanVersionRef.current
    setLoading(true)
    try {
      const snapshot = await loadPowerToolboxBookmarksOnlySnapshot()
      if (!mountedRef.current || currentScanVersion !== scanVersionRef.current) {
        return
      }
      const bookmarks = snapshot.extracted.bookmarks
      const nextCandidates = scanBookmarksForTrackingUrls(bookmarks)
      const nextCandidateIds = nextCandidates.map((candidate) => candidate.bookmarkId)
      const conflictingCandidateIds = new Set(
        nextCandidates
          .filter((candidate) => Boolean(candidate.duplicateConflict))
          .map((candidate) => candidate.bookmarkId)
      )
      hasScannedOnceRef.current = true
      needsTrackingRefreshRef.current = false
      setTotalScanned(bookmarks.length)
      setCandidates(nextCandidates)
      const initialized = hasInitializedSelectionRef.current
      hasInitializedSelectionRef.current = true
      setSelectedIds((previousSelected) =>
        reconcileUrlCleanerSelection(
          previousSelected,
          nextCandidateIds,
          initialized,
          conflictingCandidateIds
        )
      )
      if (!options?.preserveStatus) {
        setStatusMessage('')
        setStatusTone('neutral')
      }
    } catch (error) {
      if (!mountedRef.current || currentScanVersion !== scanVersionRef.current) {
        return
      }
      setStatusMessage(error instanceof Error ? error.message : '扫描追踪参数失败，请稍后重试。')
      setStatusTone('error')
    } finally {
      if (mountedRef.current && currentScanVersion === scanVersionRef.current) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    const unsubscribe = subscribeToBookmarkLibraryChanges(() => {
      if (!mountedRef.current || mutatingRef.current) {
        return
      }
      if (sectionActiveRef.current && activeTabRef.current === 'tracking') {
        void scanLibrary({ preserveStatus: true })
      } else {
        needsTrackingRefreshRef.current = true
      }
    })
    return () => {
      mountedRef.current = false
      stopRequestedRef.current = true
      scanVersionRef.current += 1
      unsubscribe()
    }
  }, [scanLibrary])

  useEffect(() => {
    sectionActiveRef.current = active
    activeTabRef.current = activeTab
    if (activeTab === 'tracking') {
      setHasVisitedTracking(true)
      if (active && needsTrackingRefreshRef.current && !mutatingRef.current) {
        void scanLibrary({ preserveStatus: hasScannedOnceRef.current })
      }
    } else if (activeTab === 'replace') {
      setHasVisitedReplace(true)
    } else if (activeTab === 'titles') {
      setHasVisitedTitles(true)
    } else if (activeTab === 'sort') {
      setHasVisitedSort(true)
    } else if (activeTab === 'compare') {
      setHasVisitedCompare(true)
    } else if (activeTab === 'dormant') {
      setHasVisitedDormant(true)
    } else if (activeTab === 'structure') {
      setHasVisitedStructure(true)
    }
  }, [active, activeTab, scanLibrary])

  useEffect(() => {
    let cancelled = false
    void getLocalStorage([AUTO_CLEAN_ON_CREATE_STORAGE_KEY])
      .then((stored) => {
        if (!cancelled) {
          setAutoCleanOnCreate(stored[AUTO_CLEAN_ON_CREATE_STORAGE_KEY] === true)
          setAutoCleanReady(true)
        }
      })
      .catch((error) => {
        console.warn('[Curator] 读取自动净化开关状态失败', error)
        if (!cancelled) {
          setAutoCleanReady(true)
        }
      })

    const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome
    const storageOnChanged = chromeApi?.storage?.onChanged
    const handleStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (!mountedRef.current || areaName !== 'local' || !(AUTO_CLEAN_ON_CREATE_STORAGE_KEY in changes)) {
        return
      }
      setAutoCleanOnCreate(changes[AUTO_CLEAN_ON_CREATE_STORAGE_KEY]?.newValue === true)
    }

    storageOnChanged?.addListener(handleStorageChange)
    return () => {
      cancelled = true
      storageOnChanged?.removeListener(handleStorageChange)
    }
  }, [])

  const handleToggleAutoCleanOnCreate = async (nextChecked: boolean) => {
    if (autoCleanSaving) {
      return
    }
    const previousValue = autoCleanOnCreate
    setAutoCleanOnCreate(nextChecked)
    setAutoCleanSaving(true)
    try {
      await setLocalStorage({ [AUTO_CLEAN_ON_CREATE_STORAGE_KEY]: nextChecked })
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setAutoCleanOnCreate(previousValue)
      setStatusMessage(
        error instanceof Error ? error.message : '保存自动净化设置失败，请稍后重试。'
      )
      setStatusTone('error')
    } finally {
      if (mountedRef.current) {
        setAutoCleanSaving(false)
      }
    }
  }

  const totalRemovableParams = useMemo(
    () => candidates.reduce((total, candidate) => total + candidate.removedParams.length, 0),
    [candidates]
  )

  const selectableCandidates = useMemo(
    () => candidates.filter((candidate) => !candidate.duplicateConflict),
    [candidates]
  )

  const selectedCandidates = useMemo(
    () => selectableCandidates.filter((candidate) => selectedIds.has(candidate.bookmarkId)),
    [selectableCandidates, selectedIds]
  )

  const isBusy = loading || busyAction !== 'idle'
  const allSelected =
    selectableCandidates.length > 0 && selectedCandidates.length === selectableCandidates.length

  const handleToggleItem = (bookmarkId: string, checked: boolean) => {
    const targetCandidate = candidates.find((candidate) => candidate.bookmarkId === bookmarkId)
    if (targetCandidate?.duplicateConflict) {
      return
    }
    setSelectedIds((previous) => {
      const next = new Set(previous)
      if (checked) {
        next.add(bookmarkId)
      } else {
        next.delete(bookmarkId)
      }
      return next
    })
  }

  const handleSelectAll = () => {
    setSelectedIds(new Set(selectableCandidates.map((candidate) => candidate.bookmarkId)))
  }

  const handleClearSelection = () => {
    setSelectedIds(new Set())
  }

  const handleStopClean = () => {
    if (busyAction !== 'cleaning' || stopRequestedRef.current) {
      return
    }
    stopRequestedRef.current = true
    setStoppingClean(true)
    setStatusMessage('正在停止当前批量净化…')
    setStatusTone('neutral')
  }

  const handleCleanSelected = async () => {
    if (mutatingRef.current || isBusy || selectedCandidates.length === 0) {
      return
    }

    const targets = selectedCandidates.slice()
    const totalCount = targets.length
    stopRequestedRef.current = false
    setStoppingClean(false)
    mutatingRef.current = true
    setBusyAction('cleaning')
    setStatusMessage(`正在创建自动备份并准备净化 ${totalCount.toLocaleString()} 条链接…`)
    setStatusTone('neutral')

    const cleanedEntries: CleanedUndoEntry[] = []
    let removedParamCount = 0
    let staleCount = 0
    let duplicateConflictCount = 0
    let failedCount = 0
    let processedCount = 0
    let stoppedEarly = false

    try {
      await createAutoBackupBeforeDangerousOperation({
        kind: 'redirect-url-update',
        source: 'options',
        reason: `URL 追踪参数净化：批量净化 ${totalCount} 条链接`,
        targetBookmarkIds: targets.map((candidate) => candidate.bookmarkId),
        estimatedChangeCount: totalCount
      })

      if (stopRequestedRef.current || !mountedRef.current) {
        stoppedEarly = true
      } else {
        const liveTree = await getBookmarkTree()
        const liveBookmarkById = indexLiveBookmarksById(liveTree)
        const existingKeyToIds = new Map<string, Set<string>>()
        for (const liveBookmark of liveBookmarkById.values()) {
          if (!liveBookmark.url) {
            continue
          }
          const urlKey = buildDuplicateKey(liveBookmark.url)
          if (!urlKey) {
            continue
          }
          let bookmarkIds = existingKeyToIds.get(urlKey)
          if (!bookmarkIds) {
            bookmarkIds = new Set<string>()
            existingKeyToIds.set(urlKey, bookmarkIds)
          }
          bookmarkIds.add(liveBookmark.id)
        }

        if (mountedRef.current) {
          setStatusMessage(`正在净化 0 / ${totalCount.toLocaleString()}…`)
        }

        await withSuppressedAutoBookmarkMutations(
          async () => {
            for (
              let chunkStart = 0;
              chunkStart < totalCount;
              chunkStart += CLEAN_BATCH_CHUNK_SIZE
            ) {
              if (stopRequestedRef.current || !mountedRef.current) {
                stoppedEarly = true
                break
              }
              const chunk = targets.slice(chunkStart, chunkStart + CLEAN_BATCH_CHUNK_SIZE)
              for (const candidate of chunk) {
                if (stopRequestedRef.current || !mountedRef.current) {
                  stoppedEarly = true
                  break
                }
                processedCount += 1
                try {
                  const currentBookmark = liveBookmarkById.get(candidate.bookmarkId)
                  if (!currentBookmark || currentBookmark.url !== candidate.originalUrl) {
                    staleCount += 1
                    continue
                  }
                  const originalKey = buildDuplicateKey(candidate.originalUrl)
                  const cleanedKey = buildDuplicateKey(candidate.cleanedUrl)
                  const existingIdsForTarget = cleanedKey
                    ? existingKeyToIds.get(cleanedKey)
                    : undefined
                  const hasDuplicateTarget = Boolean(
                    existingIdsForTarget &&
                      (existingIdsForTarget.size > 1 ||
                        !existingIdsForTarget.has(candidate.bookmarkId))
                  )
                  if (hasDuplicateTarget) {
                    duplicateConflictCount += 1
                    continue
                  }
                  await updateBookmark(candidate.bookmarkId, { url: candidate.cleanedUrl })
                  liveBookmarkById.set(candidate.bookmarkId, {
                    ...currentBookmark,
                    url: candidate.cleanedUrl
                  })
                  if (originalKey) {
                    const oldKeyIds = existingKeyToIds.get(originalKey)
                    if (oldKeyIds) {
                      oldKeyIds.delete(candidate.bookmarkId)
                      if (oldKeyIds.size === 0) {
                        existingKeyToIds.delete(originalKey)
                      }
                    }
                  }
                  if (cleanedKey) {
                    let nextKeyIds = existingKeyToIds.get(cleanedKey)
                    if (!nextKeyIds) {
                      nextKeyIds = new Set<string>()
                      existingKeyToIds.set(cleanedKey, nextKeyIds)
                    }
                    nextKeyIds.add(candidate.bookmarkId)
                  }
                  cleanedEntries.push({
                    bookmarkId: candidate.bookmarkId,
                    title: candidate.title,
                    originalUrl: candidate.originalUrl,
                    cleanedUrl: candidate.cleanedUrl
                  })
                  removedParamCount += candidate.removedParams.length
                } catch (updateError) {
                  console.warn('[Curator] 批量净化单条书签链接失败', updateError)
                  failedCount += 1
                }
              }
              if (mountedRef.current && !stoppedEarly) {
                setStatusMessage(
                  `正在净化 ${processedCount.toLocaleString()} / ${totalCount.toLocaleString()}…`
                )
              }
              if (!stoppedEarly && chunkStart + CLEAN_BATCH_CHUNK_SIZE < totalCount) {
                await new Promise((resolve) => window.setTimeout(resolve, 0))
              }
            }
          },
          { reason: 'url-cleaner-batch-clean' }
        )
      }

      let auxSyncWarning = ''
      let nextSyncRollback: BookmarkUrlSyncRollback | null = null
      if (cleanedEntries.length > 0) {
        try {
          const syncResult = await syncBookmarkUrlChanges(
            cleanedEntries.map((entry) => ({
              bookmarkId: entry.bookmarkId,
              previousUrl: entry.originalUrl,
              nextUrl: entry.cleanedUrl,
              title: entry.title
            })),
            { mode: 'preserve-snapshot' }
          )
          nextSyncRollback = syncResult.rollback
        } catch (syncError) {
          console.warn('[Curator] 批量净化链接后同步关联存储失败', syncError)
          auxSyncWarning = formatBookmarkUrlSyncWarning(syncError, '标签/快照/提醒/稍后阅读同步失败')
        }
      }

      if (!mountedRef.current) {
        return
      }

      if (cleanedEntries.length > 0) {
        setLastCleanedBatch(cleanedEntries)
        setLastCleanSyncRollback(nextSyncRollback)
      }

      if (stoppedEarly) {
        const detailParts: string[] = [
          `已停止净化（已处理 ${processedCount.toLocaleString()} / ${totalCount.toLocaleString()}）`,
          `已净化 ${cleanedEntries.length} 条链接（移除 ${removedParamCount} 个参数）`
        ]
        if (duplicateConflictCount > 0) {
          detailParts.push(`跳过 ${duplicateConflictCount} 条目标重复`)
        }
        if (staleCount > 0) {
          detailParts.push(`跳过 ${staleCount} 条已变更`)
        }
        if (failedCount > 0) {
          detailParts.push(`${failedCount} 条失败`)
        }
        if (cleanedEntries.length > 0) {
          detailParts.push('已保留撤销快照')
        }
        if (auxSyncWarning) {
          detailParts.push(auxSyncWarning)
        }
        setStatusMessage(`${detailParts.join('，')}。`)
        setStatusTone(cleanedEntries.length > 0 || failedCount > 0 || auxSyncWarning ? 'warning' : 'neutral')
      } else if (duplicateConflictCount > 0 || staleCount > 0 || failedCount > 0 || auxSyncWarning) {
        const detailParts: string[] = [
          `已净化 ${cleanedEntries.length} 条链接（移除 ${removedParamCount} 个参数）`
        ]
        if (duplicateConflictCount > 0) {
          detailParts.push(`已跳过 ${duplicateConflictCount} 条目标重复的书签`)
        }
        if (staleCount > 0) {
          detailParts.push(`已跳过 ${staleCount} 条已变更或已删除的书签`)
        }
        if (failedCount > 0) {
          detailParts.push(`另有 ${failedCount} 条更新失败`)
        }
        if (auxSyncWarning) {
          detailParts.push(auxSyncWarning)
        }
        setStatusMessage(`${detailParts.join('，')}。`)
        setStatusTone('warning')
      } else {
        setStatusMessage(
          `已净化 ${cleanedEntries.length} 条链接，共移除 ${removedParamCount} 个追踪参数，并已自动创建恢复点。`
        )
        setStatusTone('success')
      }
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(error instanceof Error ? error.message : '批量净化链接失败，请稍后重试。')
      setStatusTone('error')
    } finally {
      stopRequestedRef.current = false
      mutatingRef.current = false
      if (mountedRef.current) {
        setStoppingClean(false)
        setBusyAction('idle')
        await scanLibrary({ preserveStatus: true })
      }
    }
  }

  const handleUndoLastClean = async () => {
    if (mutatingRef.current || isBusy || lastCleanedBatch.length === 0) {
      return
    }

    mutatingRef.current = true
    setBusyAction('undoing')
    const batchToUndo = lastCleanedBatch
    const rollbackToApply = lastCleanSyncRollback
    setStatusMessage(`正在撤销上次净化的 ${batchToUndo.length} 条链接…`)
    setStatusTone('neutral')

    const restoredEntries: CleanedUndoEntry[] = []
    const failedEntries: CleanedUndoEntry[] = []
    let conflictCount = 0

    try {
      const liveTree = await getBookmarkTree()
      const liveBookmarkById = indexLiveBookmarksById(liveTree)
      await withSuppressedAutoBookmarkMutations(
        async () => {
          for (const entry of batchToUndo) {
            try {
              const currentBookmark = liveBookmarkById.get(entry.bookmarkId)
              if (!currentBookmark || currentBookmark.url !== entry.cleanedUrl) {
                conflictCount += 1
                continue
              }
              await updateBookmark(entry.bookmarkId, { url: entry.originalUrl })
              restoredEntries.push(entry)
            } catch (undoError) {
              console.warn('[Curator] 撤销净化恢复单条书签链接失败', undoError)
              failedEntries.push(entry)
            }
          }
        },
        { reason: 'url-cleaner-batch-undo' }
      )

      let auxSyncWarning = ''
      if (restoredEntries.length > 0) {
        try {
          if (rollbackToApply) {
            await rollbackBookmarkUrlSync(rollbackToApply, {
              bookmarkIds: restoredEntries.map((entry) => entry.bookmarkId)
            })
          } else {
            await syncBookmarkUrlChanges(
              restoredEntries.map((entry) => ({
                bookmarkId: entry.bookmarkId,
                previousUrl: entry.cleanedUrl,
                nextUrl: entry.originalUrl,
                title: entry.title
              })),
              { mode: 'preserve-snapshot' }
            )
          }
        } catch (syncError) {
          console.warn('[Curator] 撤销净化后回退关联存储失败', syncError)
          auxSyncWarning = formatBookmarkUrlSyncWarning(syncError, '标签/快照/提醒/稍后阅读回退失败')
        }
      }

      if (!mountedRef.current) {
        return
      }

      const restoredCount = restoredEntries.length
      const failedCount = failedEntries.length
      setLastCleanedBatch(failedEntries)
      if (failedEntries.length === 0) {
        setLastCleanSyncRollback(null)
      }
      if (conflictCount > 0 || failedCount > 0 || auxSyncWarning) {
        const detailParts: string[] = [`已恢复 ${restoredCount} 条原始链接`]
        if (conflictCount > 0) {
          detailParts.push(`已跳过 ${conflictCount} 条已变更或已删除的书签`)
        }
        if (failedCount > 0) {
          detailParts.push(`另有 ${failedCount} 条恢复失败`)
        }
        if (auxSyncWarning) {
          detailParts.push(auxSyncWarning)
        }
        setStatusMessage(`${detailParts.join('，')}。`)
        setStatusTone('warning')
      } else {
        setStatusMessage(`已撤销本次净化，恢复 ${restoredCount} 条原始链接。`)
        setStatusTone('success')
      }
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(error instanceof Error ? error.message : '撤销净化失败，请稍后重试。')
      setStatusTone('error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setBusyAction('idle')
        await scanLibrary({ preserveStatus: true })
      }
    }
  }

  const visibleStatusText = statusMessage || RESTING_STATUS_RESERVE[0]

  return (
    <div>
      <OptionsSegmentedTabs
        ariaLabel="整理与净化工具模式"
        value={activeTab}
        items={URL_CLEANER_TAB_ITEMS}
        onValueChange={handleSelectTab}
      />

      <div
        id="url-bulk-replace-panel"
        role="tabpanel"
        aria-labelledby="url-cleaner-tab-replace"
        className="flow-root outline-none"
        hidden={activeTab !== 'replace'}
      >
        {hasVisitedReplace ? (
          <Suspense fallback={<OptionsSubPanelLoading />}>
            <LazyUrlBulkReplacePanel active={active && activeTab === 'replace'} />
          </Suspense>
        ) : null}
      </div>

      <div
        id="url-title-cleaner-panel"
        role="tabpanel"
        aria-labelledby="url-cleaner-tab-titles"
        className="flow-root outline-none"
        hidden={activeTab !== 'titles'}
      >
        {hasVisitedTitles ? (
          <Suspense fallback={<OptionsSubPanelLoading />}>
            <LazyTitleCleanerPanel active={active && activeTab === 'titles'} />
          </Suspense>
        ) : null}
      </div>

      <div
        id="url-folder-sort-panel"
        role="tabpanel"
        aria-labelledby="url-cleaner-tab-sort"
        className="flow-root outline-none"
        hidden={activeTab !== 'sort'}
      >
        {hasVisitedSort ? (
          <Suspense fallback={<OptionsSubPanelLoading />}>
            <LazyFolderSortPanel active={active && activeTab === 'sort'} />
          </Suspense>
        ) : null}
      </div>

      <div
        id="url-folder-compare-panel"
        role="tabpanel"
        aria-labelledby="url-cleaner-tab-compare"
        className="flow-root outline-none"
        hidden={activeTab !== 'compare'}
      >
        {hasVisitedCompare ? (
          <Suspense fallback={<OptionsSubPanelLoading />}>
            <LazyFolderComparePanel active={active && activeTab === 'compare'} />
          </Suspense>
        ) : null}
      </div>

      <div
        id="url-dormant-bookmarks-panel"
        role="tabpanel"
        aria-labelledby="url-cleaner-tab-dormant"
        className="flow-root outline-none"
        hidden={activeTab !== 'dormant'}
      >
        {hasVisitedDormant ? (
          <Suspense fallback={<OptionsSubPanelLoading />}>
            <LazyDormantBookmarksPanel active={active && activeTab === 'dormant'} />
          </Suspense>
        ) : null}
      </div>

      <div
        id="url-folder-structure-panel"
        role="tabpanel"
        aria-labelledby="url-cleaner-tab-structure"
        className="flow-root outline-none"
        hidden={activeTab !== 'structure'}
      >
        {hasVisitedStructure ? (
          <Suspense fallback={<OptionsSubPanelLoading />}>
            <LazyFolderStructureCleanerPanel active={active && activeTab === 'structure'} />
          </Suspense>
        ) : null}
      </div>

      <div
        id="url-cleaner-tracking-panel"
        role="tabpanel"
        aria-labelledby="url-cleaner-tab-tracking"
        className="flow-root outline-none"
        hidden={activeTab !== 'tracking'}
      >
        {hasVisitedTracking ? (
          <>
      <dl className={SUMMARY_GRID_CLASS}>
        <div className={SUMMARY_CELL_CLASS}>
          <dt className={SUMMARY_LABEL_CLASS}>待净化链接</dt>
          <dd className={SUMMARY_VALUE_CLASS}>{candidates.length}</dd>
        </div>
        <div className={SUMMARY_CELL_CLASS}>
          <dt className={SUMMARY_LABEL_CLASS}>可移除追踪参数</dt>
          <dd className={SUMMARY_VALUE_CLASS}>{totalRemovableParams}</dd>
        </div>
        <div className={SUMMARY_CELL_CLASS}>
          <dt className={SUMMARY_LABEL_CLASS}>当前已选</dt>
          <dd className={SUMMARY_VALUE_CLASS}>{selectedCandidates.length}</dd>
        </div>
        <div className={SUMMARY_CELL_CLASS}>
          <dt className={SUMMARY_LABEL_CLASS}>已扫描书签</dt>
          <dd className={SUMMARY_VALUE_CLASS}>{totalScanned}</dd>
        </div>
      </dl>

      <section className={AUTO_CLEAN_PANEL_CLASS} aria-label="自动净化设置">
        <div className={OPTION_ROW_CLASS}>
          <div className={OPTION_COPY_CLASS}>
            <label
              htmlFor="url-cleaner-auto-clean-toggle"
              className={`${OPTION_COPY_TITLE_CLASS} cursor-pointer`}
            >
              收藏新书签时自动净化追踪参数
            </label>
            <p id="url-cleaner-auto-clean-desc" className={OPTION_COPY_TEXT_CLASS}>
              新建书签时自动移除 utm_*、fbclid、spm 等常见追踪参数
            </p>
          </div>
          <SwitchControl
            id="url-cleaner-auto-clean-toggle"
            aria-label="收藏新书签时自动净化追踪参数"
            aria-describedby="url-cleaner-auto-clean-desc"
            checked={autoCleanOnCreate}
            disabled={!autoCleanReady || autoCleanSaving}
            onCheckedChange={(checked) => void handleToggleAutoCleanOnCreate(Boolean(checked))}
          />
        </div>
      </section>

      <div className={ACTION_BAR_CLASS}>
        <div className={ACTION_GROUP_CLASS}>
          <Button
            size="sm"
            type="button"
            variant="primary"
            disabled={isBusy || selectedCandidates.length === 0}
            onClick={() => void handleCleanSelected()}
          >
            <Icon name="Sparkles" size={14} aria-hidden="true" />
            <span className="tabular-nums">
              {busyAction === 'cleaning'
                ? '正在净化…'
                : `一键净化选中链接 (${selectedCandidates.length})`}
            </span>
          </Button>
          {busyAction === 'cleaning' ? (
            <Button
              size="sm"
              type="button"
              variant="secondary"
              disabled={stoppingClean}
              onClick={handleStopClean}
            >
              <Icon name="X" size={14} aria-hidden="true" />
              <StableLabel reserve={['停止', '正在停止…']} text={stoppingClean ? '正在停止…' : '停止'} />
            </Button>
          ) : null}
          {lastCleanedBatch.length > 0 ? (
            <Button
              size="sm"
              type="button"
              variant="secondary"
              disabled={isBusy}
              onClick={() => void handleUndoLastClean()}
            >
              <Icon name="RotateCcw" size={14} aria-hidden="true" />
              <span>
                {busyAction === 'undoing'
                  ? '正在撤销…'
                  : `撤销本次净化 (${lastCleanedBatch.length})`}
              </span>
            </Button>
          ) : null}
        </div>

        <div className={ACTION_GROUP_CLASS}>
          {candidates.length > 0 ? (
            <>
              <Button
                size="sm"
                type="button"
                variant="ghost"
                disabled={isBusy || selectableCandidates.length === 0 || allSelected}
                onClick={handleSelectAll}
              >
                全选
              </Button>
              <Button
                size="sm"
                type="button"
                variant="ghost"
                disabled={isBusy || selectedCandidates.length === 0}
                onClick={handleClearSelection}
              >
                取消全选
              </Button>
            </>
          ) : null}
          <Button
            size="sm"
            type="button"
            variant="secondary"
            disabled={isBusy}
            onClick={() => void scanLibrary()}
          >
            <Icon name="RefreshCw" size={14} aria-hidden="true" />
            <StableLabel reserve={['重新扫描', '扫描中…']} text={loading ? '扫描中…' : '重新扫描'} />
          </Button>
        </div>
      </div>

      <StatusMessage
        className={STATUS_CLASS}
        reserve={RESTING_STATUS_RESERVE}
        tone={statusTone}
      >
        {visibleStatusText}
      </StatusMessage>

      {!loading && candidates.length === 0 ? (
        <div className="mt-5">
          <OptionEmptyState
            title="所有书签链接都很干净"
            description={`已扫描 ${totalScanned} 条书签，未检测到 utm_、spm_id_from、fbclid、gclid 等常见追踪参数。`}
            actions={
              lastCleanedBatch.length > 0
                ? [
                    {
                      label: `撤销本次净化 (${lastCleanedBatch.length})`,
                      onClick: () => void handleUndoLastClean(),
                      variant: 'secondary'
                    }
                  ]
                : []
            }
          />
        </div>
      ) : null}

      {candidates.length > 0 ? (
        <section className={OPTION_LIST_SECTION_CLASS} aria-labelledby="url-cleaner-list-title">
          <div className={OPTION_LIST_HEADER_CLASS}>
            <div className="min-w-0">
              <h2 id="url-cleaner-list-title" className="m-0 text-sm font-semibold text-ds-text-primary">
                待净化书签列表
              </h2>
              <p className="m-0 mt-0.5 text-xs text-ds-text-muted">
                勾选要移除追踪参数的书签，保留正常业务查询参数与锚点。
              </p>
            </div>
            <Badge tone="warning" className="tabular-nums">
              {candidates.length} 条可净化
            </Badge>
          </div>

          <ul className="m-0 flex max-h-[540px] list-none flex-col divide-y divide-ds-border-subtle overflow-y-auto p-0">
            {candidates.slice(0, visibleLimit).map((candidate) => {
              const isDuplicateConflict = Boolean(candidate.duplicateConflict)
              const isSelected = !isDuplicateConflict && selectedIds.has(candidate.bookmarkId)
              return (
                <li key={candidate.bookmarkId} className={OPTION_LIST_ROW_CLASS}>
                  <div className="flex min-w-0 items-start gap-3">
                    <div className="pt-0.5">
                      <CheckboxControl
                        checked={isSelected}
                        disabled={isBusy || isDuplicateConflict}
                        aria-label={`选择净化书签：${candidate.title}`}
                        onCheckedChange={(checked) =>
                          handleToggleItem(candidate.bookmarkId, Boolean(checked))
                        }
                      />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <strong className="block truncate text-[14px] font-semibold leading-5 text-ds-text-primary">
                            {candidate.title}
                          </strong>
                          {candidate.path ? (
                            <span className="mt-0.5 flex items-center gap-1 truncate text-xs text-ds-text-muted">
                              <Icon name="Folder" size={12} className="shrink-0" aria-hidden="true" />
                              <span className="truncate">{candidate.path}</span>
                            </span>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {isDuplicateConflict ? (
                            <Badge
                              tone="warning"
                              title={
                                candidate.duplicateConflict === 'existing'
                                  ? '净化后的链接与现有书签重复，已自动跳过'
                                  : '与本次另一条待净化书签目标链接相同，已自动跳过'
                              }
                            >
                              目标重复
                            </Badge>
                          ) : null}
                          {candidate.removedParams.map((paramName, paramIndex) => (
                            <Badge
                              key={`${candidate.bookmarkId}-${paramName}-${paramIndex}`}
                              tone="warning"
                              className="font-mono text-xs"
                            >
                              -{paramName}
                            </Badge>
                          ))}
                        </div>
                      </div>

                      <div className={DIFF_BOX_CLASS}>
                        <div className="min-w-0 break-all font-mono text-xs leading-4 text-ds-text-muted line-through">
                          {candidate.originalUrl}
                        </div>
                        <div className="flex min-w-0 items-start gap-1.5 font-mono text-xs leading-4 text-ds-text-primary">
                          <Icon
                            name="ArrowRight"
                            size={12}
                            className="mt-0.5 shrink-0 text-ds-success-text"
                            aria-hidden="true"
                          />
                          <span className="min-w-0 break-all">{candidate.cleanedUrl}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
          {candidates.length > visibleLimit ? (
            <div className="flex items-center justify-center border-t border-ds-border-subtle px-4 py-2.5">
              <Button
                size="sm"
                type="button"
                variant="ghost"
                onClick={() => setVisibleLimit((current) => current + 100)}
              >
                加载更多（剩余 {candidates.length - visibleLimit} 条）
              </Button>
            </div>
          ) : null}
        </section>
      ) : null}
          </>
        ) : null}
      </div>
    </div>
  )
}

export function UrlCleanerPanel({ hidden }: { hidden: boolean }) {
  return (
    <section id="url-cleaner" className={OPTION_PANEL_CLASS} aria-labelledby="url-cleaner-title" hidden={hidden}>
      <OptionPanelHeader titleId="url-cleaner-title" title="整理与净化工具" />
      <UrlCleanerSection active={!hidden} />
    </section>
  )
}
