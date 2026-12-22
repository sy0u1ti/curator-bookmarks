import {
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState
} from 'react'
import { withSuppressedAutoBookmarkMutations } from '../../shared/auto-mutation-suppression.js'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import {
  captureRecentTargetFolderIdsSnapshotDetailed,
  collectFolderReferenceMappingsFromCleanResult,
  migrateFolderReferencesAfterCleanup,
  readRecreatedFolderAliasesFromJournal,
  restoreFolderReferencesAfterUndo,
  type FolderReferenceMigrationSnapshot
} from '../../shared/backup-restore-sync.js'
import { createAutoBackupBeforeDangerousOperation } from '../../shared/backup.js'
import { getBookmarkTree } from '../../shared/bookmarks-api.js'
import {
  applyFolderStructureClean,
  hasUndoableFolderStructureCleanChanges,
  scanFolderStructureIssues,
  undoFolderStructureClean,
  type DuplicateSiblingGroupIssue,
  type EmptyFolderIssue,
  type FolderStructureIssue,
  type FolderStructureIssueKind,
  type FolderStructureScanPlan,
  type FolderStructureUndoSnapshot,
  type WrapperChainIssue
} from '../../shared/folder-structure-cleaner.js'
import { Badge } from '../../ui/base/Badge'
import { Button } from '../../ui/base/Button'
import { CheckboxControl } from '../../ui/base/Checkbox'
import {
  DialogBackdrop,
  DialogDescription,
  DialogOverlay,
  DialogPanel,
  DialogTitle
} from '../../ui/base/Dialog'
import { Input } from '../../ui/base/Input'
import { SkeletonList } from '../../ui/base/SkeletonList'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { ToggleGroup, type ToggleGroupItem } from '../../ui/base/ToggleGroup'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { useListExit } from '../../ui/motion/useListExit'
import { useSlidingPillIndicator } from '../../ui/motion/useSlidingPillIndicator'
import { useDirectionalPanelEntrance } from '../../ui/motion/useTabSlideDirection'
import { subscribeToBookmarkLibraryChanges } from '../sections/power-toolbox.js'
import {
  OPTION_LIST_HEADER_CLASS,
  OPTION_LIST_ROW_CLASS,
  OPTION_LIST_SECTION_CLASS,
  OPTION_PAGINATION_CLASS,
  OPTION_PAGINATION_PAGE_VALUE_CLASS,
  OPTION_RESULT_CHECKBOX_CLASS,
  OPTION_TOOL_PANEL_CLASS
} from './option-layout-classes.js'
import { OptionEmptyState } from './OptionEmptyState.js'
import {
  OPTIONS_MODAL_ACTIONS_CLASS,
  OPTIONS_MODAL_BACKDROP_CLASS,
  OPTIONS_MODAL_BUTTON_CLASS,
  OPTIONS_MODAL_COPY_CLASS,
  OPTIONS_MODAL_PANEL_CLASS,
  OPTIONS_MODAL_TITLE_CLASS
} from './options-modal-classes.js'

export interface FolderStructureCleanerPanelProps {
  active?: boolean
}

type StatusTone = 'neutral' | 'success' | 'warning' | 'error'
type BusyAction = 'idle' | 'cleaning' | 'undoing'
type CleanerFilterTab = 'all' | FolderStructureIssueKind

interface IndexedIssueItem {
  issue: FolderStructureIssue
  searchText: string
}

const ITEMS_PER_PAGE = 50
const CLEANER_TAB_ORDER: readonly CleanerFilterTab[] = ['all', 'empty', 'wrapper', 'duplicate-sibling']

const ACTION_PANEL_CLASS = `${OPTION_TOOL_PANEL_CLASS} grid gap-3.5`
const ACTION_ROW_CLASS = 'flex flex-wrap items-center justify-between gap-3'
const ACTION_GROUP_CLASS = 'flex min-w-0 flex-wrap items-center gap-2'
const STATUS_CLASS = 'text-xs leading-5 text-ds-text-secondary'
const FILTER_HEADER_CLASS = `${OPTION_LIST_HEADER_CLASS} flex-col items-stretch gap-3 max-[760px]:items-stretch`
const TOGGLE_CONTAINER_CLASS =
  'relative isolate inline-flex w-fit max-w-full rounded-ds-menu border border-ds-border-subtle bg-[var(--ds-segment-track-bg)] shadow-[var(--ds-shadow-trough)]'
const TOGGLE_GROUP_CLASS = 'relative z-[1] inline-flex max-w-full flex-wrap items-center gap-1 ds-inset-menu'
const TOGGLE_ITEM_BUTTON_CLASS =
  'inline-flex min-h-[30px] touch-manipulation select-none cursor-pointer items-center justify-center gap-1.5 rounded-ds-sm px-2.5 py-0 text-xs font-medium leading-none text-ds-text-secondary outline-none transition-[background-color,color,box-shadow,transform] duration-ds-fast ease-ds-standard hover:bg-ds-hover/60 hover:text-ds-text-primary data-[pressed]:text-ds-text-primary focus-visible:shadow-ds-focus active:scale-[var(--ds-press-scale)] disabled:opacity-45 motion-reduce:transition-none motion-reduce:active:scale-100'
const FILTER_SEARCH_ROW_CLASS = 'flex flex-wrap items-center justify-between gap-3'
const DETAIL_BOX_CLASS =
  'mt-2 grid gap-1.5 rounded-ds-sm border border-ds-border-subtle bg-ds-page/60 px-3 py-2 text-xs'
const PATH_CHIP_CLASS =
  'inline-flex max-w-full items-center gap-1 rounded-ds-xs border border-ds-border-subtle bg-ds-page/60 px-2 py-0.5 text-xs text-ds-text-secondary'

const RESTING_STATUS_RESERVE = [
  '执行前自动备份并跳过系统目录，支持一键撤销。'
] as const

function buildSearchText(issue: FolderStructureIssue): string {
  if (issue.kind === 'empty') {
    return [
      issue.title,
      issue.path,
      issue.parentPath,
      issue.descendantTitles.join(' '),
      issue.previewDescription
    ]
      .join('\n')
      .toLowerCase()
  }
  if (issue.kind === 'wrapper') {
    return [
      issue.targetTitle,
      issue.beforePath,
      issue.afterPath,
      issue.wrapperFolders.map((wrapper) => wrapper.title).join(' '),
      issue.previewDescription
    ]
      .join('\n')
      .toLowerCase()
  }
  return [
    issue.displayTitle,
    issue.parentPath,
    issue.keeper.title,
    issue.duplicates.map((duplicate) => duplicate.title).join(' '),
    issue.previewDescription
  ]
    .join('\n')
    .toLowerCase()
}

function collectTargetFolderIdsForBackup(issues: readonly FolderStructureIssue[]): string[] {
  const folderIdSet = new Set<string>()
  for (const issue of issues) {
    if (issue.kind === 'empty') {
      folderIdSet.add(issue.folderId)
    } else if (issue.kind === 'wrapper') {
      folderIdSet.add(issue.targetFolderId)
      for (const wrapper of issue.wrapperFolders) {
        folderIdSet.add(wrapper.folderId)
      }
    } else {
      folderIdSet.add(issue.keeper.folderId)
      for (const duplicate of issue.duplicates) {
        folderIdSet.add(duplicate.folderId)
      }
    }
  }
  return Array.from(folderIdSet)
}

function estimateChangeCountForBackup(issues: readonly FolderStructureIssue[]): number {
  let totalChanges = 0
  for (const issue of issues) {
    if (issue.kind === 'empty') {
      totalChanges += issue.totalEmptyFolderCount
    } else if (issue.kind === 'wrapper') {
      totalChanges += issue.chainDepth + 1
    } else {
      totalChanges += issue.duplicateFolderCount + issue.totalMovedChildCount
    }
  }
  return totalChanges
}

function renderEmptyIssueBody(issue: EmptyFolderIssue) {
  return (
    <div className="min-w-0 flex-1">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Badge tone="neutral">
          {issue.nestedEmptyFolderCount > 0
            ? `嵌套空目录 ×${issue.totalEmptyFolderCount}`
            : '空文件夹'}
        </Badge>
        <strong className="min-w-0 truncate text-sm font-semibold text-ds-text-primary">
          {issue.title}
        </strong>
      </div>

      <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-2 text-xs text-ds-text-secondary">
        <span className={PATH_CHIP_CLASS}>
          <Icon name="Folder" size={11} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
          <span className="truncate">{issue.path}</span>
        </span>
        <span className="text-xs text-ds-text-muted">0 条书签</span>
      </div>

      {issue.nestedEmptyFolderCount > 0 ? (
        <div className={DETAIL_BOX_CLASS}>
          <span className="text-ds-text-secondary">
            将连同内部 {issue.nestedEmptyFolderCount} 个空子目录一并清理
            {issue.descendantTitles.length > 0
              ? `（含 ${issue.descendantTitles.join('、')}${
                  issue.nestedEmptyFolderCount > issue.descendantTitles.length ? ' 等' : ''
                }）`
              : ''}
          </span>
        </div>
      ) : null}
    </div>
  )
}

function renderWrapperIssueBody(issue: WrapperChainIssue) {
  return (
    <div className="min-w-0 flex-1">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Badge tone="warning">套娃展开 · {issue.chainDepth} 层</Badge>
        <strong className="min-w-0 truncate text-sm font-semibold text-ds-text-primary">
          {issue.targetTitle}
        </strong>
        <Badge tone="neutral" className="tabular-nums">
          {issue.targetSubtreeBookmarkCount} 条书签
        </Badge>
      </div>

      <div className={DETAIL_BOX_CLASS}>
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-ds-text-secondary">
          <span className="inline-flex min-w-0 items-center gap-1">
            <Icon
              name="Layers"
              size={12}
              className="shrink-0 text-ds-text-muted"
              aria-hidden="true"
            />
            <span className="truncate">{issue.beforePath}</span>
          </span>
          <Icon
            name="ArrowRight"
            size={12}
            className="shrink-0 text-ds-text-muted"
            aria-hidden="true"
          />
          <span className="inline-flex min-w-0 items-center gap-1 font-medium text-ds-text-primary">
            <Icon
              name="FolderOpen"
              size={12}
              className="shrink-0 text-ds-text-secondary"
              aria-hidden="true"
            />
            <span className="truncate">{issue.afterPath}</span>
          </span>
        </div>
        <span className="text-xs text-ds-text-muted">
          移除外层包装：{issue.wrapperFolders.map((wrapper) => `「${wrapper.title}」`).join(' / ')}
        </span>
      </div>
    </div>
  )
}

function renderDuplicateSiblingIssueBody(issue: DuplicateSiblingGroupIssue) {
  return (
    <div className="min-w-0 flex-1">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Badge tone="warning">同名合并 · {issue.duplicateFolderCount} 个重复</Badge>
        <strong className="min-w-0 truncate text-sm font-semibold text-ds-text-primary">
          {issue.displayTitle}
        </strong>
        <span className={PATH_CHIP_CLASS}>
          <Icon name="Folder" size={11} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
          <span className="truncate">{issue.parentPath}</span>
        </span>
      </div>

      <div className={DETAIL_BOX_CLASS}>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Badge tone="success">保留主夹</Badge>
            <span className="min-w-0 truncate font-medium text-ds-text-primary">
              {issue.keeper.title}
            </span>
          </div>
          <span className="shrink-0 text-xs text-ds-text-muted tabular-nums">
            现有 {issue.keeper.subtreeBookmarkCount} 条书签
          </span>
        </div>

        {issue.duplicates.map((duplicate) => (
          <div
            key={duplicate.folderId}
            className="flex min-w-0 flex-wrap items-center justify-between gap-2"
          >
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Badge tone="neutral">合入并移除</Badge>
              <span className="min-w-0 truncate text-ds-text-secondary">{duplicate.title}</span>
            </div>
            <span className="shrink-0 text-xs text-ds-text-muted tabular-nums">
              迁入 {duplicate.directChildCount} 项（{duplicate.subtreeBookmarkCount} 条书签）
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function FolderStructureCleanerPanel({
  active = true
}: FolderStructureCleanerPanelProps = {}) {
  const [bookmarkTree, setBookmarkTree] = useState<chrome.bookmarks.BookmarkTreeNode[]>([])
  const [activeTab, setActiveTab] = useState<CleanerFilterTab>('all')
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [selectedIssueIds, setSelectedIssueIds] = useState<Set<string>>(() => new Set())
  const [currentPage, setCurrentPage] = useState<number>(1)
  const [loading, setLoading] = useState<boolean>(active)
  const [hasLoadedOnce, setHasLoadedOnce] = useState<boolean>(false)
  const [loadError, setLoadError] = useState<string>('')
  const [busyAction, setBusyAction] = useState<BusyAction>('idle')
  const [statusMessage, setStatusMessage] = useState<string>('')
  const [statusTone, setStatusTone] = useState<StatusTone>('neutral')
  const [undoSnapshot, setUndoSnapshot] = useState<FolderStructureUndoSnapshot | null>(null)
  const [referenceUndoSnapshot, setReferenceUndoSnapshot] = useState<FolderReferenceMigrationSnapshot | null>(null)
  const [cleanConfirmOpen, setCleanConfirmOpen] = useState<boolean>(false)

  const searchInputId = useId()
  const deferredSearchQuery = useDeferredValue(searchQuery)
  const cancelCleanRef = useRef<HTMLButtonElement | null>(null)

  const mountedRef = useRef(true)
  const mutatingRef = useRef(false)
  const loadVersionRef = useRef(0)
  const activeRef = useRef(active)
  const needsRefreshRef = useRef(true)

  const loadBookmarkTree = useCallback(async (options?: { preserveStatus?: boolean }) => {
    const currentVersion = ++loadVersionRef.current
    setLoading(true)
    try {
      const tree = await getBookmarkTree()
      if (!mountedRef.current || currentVersion !== loadVersionRef.current) {
        return
      }
      needsRefreshRef.current = false
      setBookmarkTree(Array.isArray(tree) ? tree : [])
      setLoadError('')
      setHasLoadedOnce(true)
      if (!options?.preserveStatus) {
        setStatusMessage('')
        setStatusTone('neutral')
      }
    } catch (error) {
      if (!mountedRef.current || currentVersion !== loadVersionRef.current) {
        return
      }
      const message = error instanceof Error ? error.message : '读取书签树失败，请稍后重试。'
      setLoadError(message)
      setHasLoadedOnce(true)
      setStatusMessage(message)
      setStatusTone('error')
    } finally {
      if (mountedRef.current && currentVersion === loadVersionRef.current) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    activeRef.current = active
    if (active && needsRefreshRef.current && !mutatingRef.current) {
      void loadBookmarkTree({ preserveStatus: true })
    }
  }, [active, loadBookmarkTree])

  useEffect(() => {
    mountedRef.current = true
    const unsubscribe = subscribeToBookmarkLibraryChanges(() => {
      if (!mountedRef.current || mutatingRef.current) {
        return
      }
      if (!activeRef.current) {
        needsRefreshRef.current = true
        return
      }
      void loadBookmarkTree({ preserveStatus: true })
    })
    return () => {
      mountedRef.current = false
      loadVersionRef.current += 1
      unsubscribe()
    }
  }, [loadBookmarkTree])

  const scanPlan = useMemo<FolderStructureScanPlan>(
    () => scanFolderStructureIssues(bookmarkTree),
    [bookmarkTree]
  )

  const indexedIssues = useMemo<IndexedIssueItem[]>(
    () =>
      scanPlan.allIssues.map((issue) => ({
        issue,
        searchText: buildSearchText(issue)
      })),
    [scanPlan.allIssues]
  )

  const availableIssueIdSet = useMemo(
    () => new Set(scanPlan.allIssues.map((issue) => issue.id)),
    [scanPlan.allIssues]
  )

  const effectiveSelectedIds = useMemo(() => {
    const nextSelected = new Set<string>()
    for (const candidateId of selectedIssueIds) {
      if (availableIssueIdSet.has(candidateId)) {
        nextSelected.add(candidateId)
      }
    }
    return nextSelected
  }, [availableIssueIdSet, selectedIssueIds])

  const selectedIssues = useMemo(
    () => scanPlan.allIssues.filter((issue) => effectiveSelectedIds.has(issue.id)),
    [effectiveSelectedIds, scanPlan.allIssues]
  )

  const selectedCleanSummary = useMemo(() => {
    let emptyFolderCount = 0
    let wrapperChainCount = 0
    let wrapperFolderCount = 0
    let duplicateGroupCount = 0
    let duplicateFolderCount = 0
    for (const issue of selectedIssues) {
      if (issue.kind === 'empty') {
        emptyFolderCount += issue.totalEmptyFolderCount
      } else if (issue.kind === 'wrapper') {
        wrapperChainCount += 1
        wrapperFolderCount += issue.wrapperFolders.length
      } else {
        duplicateGroupCount += 1
        duplicateFolderCount += issue.duplicateFolderCount
      }
    }
    return {
      emptyFolderCount,
      wrapperChainCount,
      wrapperFolderCount,
      duplicateGroupCount,
      duplicateFolderCount,
      totalFoldersToRemove: emptyFolderCount + wrapperFolderCount + duplicateFolderCount,
      estimatedChangeCount: estimateChangeCountForBackup(selectedIssues)
    }
  }, [selectedIssues])

  const normalizedSearchQuery = deferredSearchQuery.trim().toLowerCase()

  const filteredItems = useMemo(() => {
    return indexedIssues.filter((indexedItem) => {
      if (activeTab !== 'all' && indexedItem.issue.kind !== activeTab) {
        return false
      }
      if (normalizedSearchQuery && !indexedItem.searchText.includes(normalizedSearchQuery)) {
        return false
      }
      return true
    })
  }, [activeTab, indexedIssues, normalizedSearchQuery])

  useEffect(() => {
    setCurrentPage(1)
  }, [activeTab, normalizedSearchQuery])

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / ITEMS_PER_PAGE))
  const safePage = Math.min(currentPage, totalPages)
  const pageStartIndex = (safePage - 1) * ITEMS_PER_PAGE
  const pageItems = useMemo(
    () => filteredItems.slice(pageStartIndex, pageStartIndex + ITEMS_PER_PAGE),
    [filteredItems, pageStartIndex]
  )
  const pageEntries = useListExit(
    pageItems,
    ({ issue }) => issue.id,
    `${activeTab}:${safePage}:${normalizedSearchQuery}`
  )
  const filterTabsContainerRef = useRef<HTMLDivElement | null>(null)
  const filterTabContentRef = useRef<HTMLDivElement | null>(null)
  const filterLayoutKey = `${scanPlan.summary.totalIssues}:${scanPlan.summary.emptyFolderIssueCount}:${scanPlan.summary.wrapperChainCount}:${scanPlan.summary.duplicateSiblingGroupCount}`
  const filterPill = useSlidingPillIndicator(filterTabsContainerRef, activeTab, {
    activeSelector: '[data-pressed]',
    layoutKey: filterLayoutKey
  })
  useDirectionalPanelEntrance(filterTabContentRef, activeTab, CLEANER_TAB_ORDER)

  const allFilteredSelected =
    filteredItems.length > 0 &&
    filteredItems.every((indexedItem) => effectiveSelectedIds.has(indexedItem.issue.id))

  const isBusy = loading || busyAction !== 'idle'
  const hasPendingReferenceUndo = Boolean(
    referenceUndoSnapshot &&
    Object.keys(referenceUndoSnapshot.pendingRecreatedFolderIdMap || {}).length > 0
  )
  const hasUndoSnapshot =
    hasUndoableFolderStructureCleanChanges(undoSnapshot) || hasPendingReferenceUndo

  const filterTabs: ReadonlyArray<{
    tab: CleanerFilterTab
    label: string
    count: number
  }> = [
    { tab: 'all', label: '全部', count: scanPlan.summary.totalIssues },
    { tab: 'empty', label: '空文件夹', count: scanPlan.summary.emptyFolderIssueCount },
    { tab: 'wrapper', label: '套娃展开', count: scanPlan.summary.wrapperChainCount },
    {
      tab: 'duplicate-sibling',
      label: '同名合并',
      count: scanPlan.summary.duplicateSiblingGroupCount
    }
  ]

  const filterToggleItems = useMemo<ToggleGroupItem[]>(
    () =>
      filterTabs.map((tabItem) => ({
        value: tabItem.tab,
        label: (
          <>
            <span>{tabItem.label}</span>
            <span className="font-mono text-xs text-ds-text-muted tabular-nums"><RollingNumber text={tabItem.count} /></span>
          </>
        )
      })),
    [filterTabs]
  )

  const handleRescan = async () => {
    if (mutatingRef.current || isBusy) {
      return
    }
    await loadBookmarkTree({ preserveStatus: false })
  }

  const handleToggleIssue = (issueId: string, checked: boolean) => {
    setSelectedIssueIds((previousIds) => {
      const nextIds = new Set(previousIds)
      if (checked) {
        nextIds.add(issueId)
      } else {
        nextIds.delete(issueId)
      }
      return nextIds
    })
  }

  const handleSelectAllFiltered = () => {
    if (filteredItems.length === 0) {
      return
    }
    setSelectedIssueIds((previousIds) => {
      const nextIds = new Set(previousIds)
      for (const indexedItem of filteredItems) {
        nextIds.add(indexedItem.issue.id)
      }
      return nextIds
    })
  }

  const handleClearSelection = () => {
    setSelectedIssueIds(new Set())
  }

  const handleApplyClean = async () => {
    if (mutatingRef.current || isBusy || selectedIssues.length === 0) {
      return
    }

    const issuesToClean = selectedIssues.slice()
    const selectedIdList = issuesToClean.map((issue) => issue.id)
    const targetFolderIds = collectTargetFolderIdsForBackup(issuesToClean)
    const estimatedChangeCount = estimateChangeCountForBackup(issuesToClean)

    mutatingRef.current = true
    setBusyAction('cleaning')
    setStatusMessage(`正在创建自动备份并瘦身 ${issuesToClean.length} 项目录结构问题…`)
    setStatusTone('neutral')

    try {
      await createAutoBackupBeforeDangerousOperation({
        kind: 'folder-cleanup-delete',
        source: 'options',
        reason: `文件夹结构瘦身（${issuesToClean.length} 项优化，涉及 ${estimatedChangeCount} 处目录变更）`,
        targetFolderIds,
        estimatedChangeCount
      })

      const preRecentSnapshot = await captureRecentTargetFolderIdsSnapshotDetailed()
      const applyResult = await withSuppressedAutoBookmarkMutations(
        () => applyFolderStructureClean(scanPlan, selectedIdList, { suppressAutoMutations: false }),
        { reason: 'folder-structure-cleaner-apply' }
      )

      const refMappings = collectFolderReferenceMappingsFromCleanResult(
        applyResult.undoSnapshot,
        applyResult.partiallyRemovedEmptyFolderIds
      )
      const refMigration = refMappings.length > 0
        ? await migrateFolderReferencesAfterCleanup({
            mappings: refMappings,
            preOperationRecentTargetFolderIds: preRecentSnapshot.ids,
            preOperationRecentReadError: preRecentSnapshot.error
          })
        : null

      if (!mountedRef.current) {
        return
      }

      if (applyResult.undoSnapshot) {
        setUndoSnapshot(applyResult.undoSnapshot)
        setReferenceUndoSnapshot(refMigration?.snapshot ?? null)
      }
      setSelectedIssueIds(new Set())

      const summaryParts: string[] = []
      if (applyResult.removedEmptyFolderCount > 0) {
        summaryParts.push(`清理 ${applyResult.removedEmptyFolderCount} 个空文件夹`)
      }
      if (applyResult.unwrappedChainCount > 0) {
        summaryParts.push(
          `展开 ${applyResult.unwrappedChainCount} 条套娃链（移除 ${applyResult.removedWrapperFolderCount} 层包装）`
        )
      }
      if (applyResult.mergedDuplicateGroupCount > 0) {
        summaryParts.push(
          `合并 ${applyResult.mergedDuplicateGroupCount} 组同名夹（移除 ${applyResult.removedDuplicateFolderCount} 个重复夹）`
        )
      }
      if (applyResult.skippedCount > 0) {
        summaryParts.push(`跳过 ${applyResult.skippedCount} 项已变更目录`)
      }
      if (applyResult.failedCount > 0) {
        summaryParts.push(`${applyResult.failedCount} 项执行失败`)
      }
      const refWarning = refMigration && refMigration.errors.length > 0
        ? `部分目录引用同步失败（${refMigration.errors.join('；')}）`
        : ''
      if (refWarning) {
        summaryParts.push(refWarning)
      }

      if (applyResult.failedCount > 0) {
        setStatusMessage(`${summaryParts.join('，')}。`)
        setStatusTone(applyResult.appliedCount > 0 || Boolean(applyResult.undoSnapshot) ? 'warning' : 'error')
      } else if (applyResult.appliedCount === 0) {
        setStatusMessage(refWarning ? `未执行完整目录改动，且${refWarning}。` : '选中的目录在扫描后已被外部修改或清理，未执行改动。')
        setStatusTone(refWarning ? 'warning' : 'neutral')
      } else if (refWarning) {
        setStatusMessage(`已完成结构瘦身：${summaryParts.join('，')}。可随时点击「撤销上次瘦身」。`)
        setStatusTone('warning')
      } else {
        setStatusMessage(`已完成结构瘦身：${summaryParts.join('，')}。可随时点击「撤销上次瘦身」。`)
        setStatusTone('success')
      }
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(
        error instanceof Error ? error.message : '执行文件夹结构瘦身失败，请稍后重试。'
      )
      setStatusTone('error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setBusyAction('idle')
        await loadBookmarkTree({ preserveStatus: true })
      }
    }
  }

  const handleUndoClean = async () => {
    if (mutatingRef.current || isBusy || !hasUndoSnapshot) {
      return
    }

    const snapshotToRestore = undoSnapshot
    const refSnapshotToRestore = referenceUndoSnapshot
    const hasTreeUndo = hasUndoableFolderStructureCleanChanges(snapshotToRestore)
    mutatingRef.current = true
    setBusyAction('undoing')
    setStatusMessage(hasTreeUndo ? '正在撤销上次瘦身并还原目录层级与位置…' : '正在重试恢复上次瘦身的目录引用…')
    setStatusTone('neutral')

    try {
      const journalAliases = hasTreeUndo ? await readRecreatedFolderAliasesFromJournal() : {}
      const undoResult = hasTreeUndo
        ? await withSuppressedAutoBookmarkMutations(
            () => undoFolderStructureClean(snapshotToRestore, { suppressAutoMutations: false, initialAliasMap: journalAliases }),
            { reason: 'folder-structure-cleaner-undo' }
          )
        : {
            restoredOperationCount: 0,
            recreatedFolderCount: 0,
            movedBackChildCount: 0,
            skippedCount: 0,
            failedCount: 0,
            remainingSnapshot: null,
            recreatedFolderIdMap: {} as Record<string, string>
          }

      const hasPendingAliases = Boolean(
        refSnapshotToRestore &&
        Object.keys(refSnapshotToRestore.pendingRecreatedFolderIdMap || {}).length > 0
      )
      const shouldRestoreReferences = Boolean(
        refSnapshotToRestore &&
        ((undoResult.recreatedFolderIdMap && Object.keys(undoResult.recreatedFolderIdMap).length > 0) ||
          hasPendingAliases)
      )
      const refRestore = shouldRestoreReferences
        ? await restoreFolderReferencesAfterUndo({
            snapshot: refSnapshotToRestore,
            recreatedFolderIdMap: undoResult.recreatedFolderIdMap || {}
          })
        : null

      if (!mountedRef.current) {
        return
      }

      const nextTreeUndo = undoResult.remainingSnapshot
      const candidateRefUndo = refRestore ? refRestore.remainingSnapshot : refSnapshotToRestore
      const candidateHasPendingAliases = Boolean(
        candidateRefUndo &&
        Object.keys(candidateRefUndo.pendingRecreatedFolderIdMap || {}).length > 0
      )
      setUndoSnapshot(nextTreeUndo)
      setReferenceUndoSnapshot(
        nextTreeUndo ? candidateRefUndo : candidateHasPendingAliases ? candidateRefUndo : null
      )

      const summaryParts: string[] = []
      if (undoResult.recreatedFolderCount > 0) {
        summaryParts.push(`已重建 ${undoResult.recreatedFolderCount} 个目录`)
      }
      if (undoResult.movedBackChildCount > 0) {
        summaryParts.push(`已还原 ${undoResult.movedBackChildCount} 个书签或子目录`)
      }
      if (undoResult.skippedCount > 0) {
        summaryParts.push(`跳过 ${undoResult.skippedCount} 项已在外部变更的条目`)
      }
      if (undoResult.failedCount > 0) {
        summaryParts.push(`${undoResult.failedCount} 项撤销失败`)
      }
      const refRestoreWarning = refRestore && refRestore.errors.length > 0
        ? `部分目录引用恢复失败（${refRestore.errors.join('；')}）`
        : ''
      if (refRestoreWarning) {
        summaryParts.push(refRestoreWarning)
      }

      if (!hasTreeUndo) {
        if (refRestoreWarning) {
          setStatusMessage(`${refRestoreWarning}。可再次点击「撤销上次瘦身」重试。`)
          setStatusTone('warning')
        } else if (refRestore?.changed) {
          setStatusMessage('已恢复上次瘦身的目录引用。')
          setStatusTone('success')
        } else {
          setStatusMessage('上次瘦身涉及的目录引用已是最新，无需重复恢复。')
          setStatusTone('neutral')
        }
      } else if (undoResult.failedCount > 0) {
        setStatusMessage(`${summaryParts.join('，')}。`)
        setStatusTone(undoResult.restoredOperationCount > 0 || Boolean(refRestore?.changed) ? 'warning' : 'error')
      } else if (undoResult.restoredOperationCount === 0) {
        if (refRestoreWarning) {
          setStatusMessage(`${refRestoreWarning}。`)
          setStatusTone('warning')
        } else if (refRestore?.changed) {
          setStatusMessage('已恢复上次瘦身的目录引用。')
          setStatusTone('success')
        } else {
          setStatusMessage('上次瘦身涉及的目录已在外部变更或恢复，无需重复撤销。')
          setStatusTone('neutral')
        }
      } else if (refRestoreWarning) {
        setStatusMessage(`已撤销上次瘦身：${summaryParts.join('，')}。`)
        setStatusTone('warning')
      } else {
        setStatusMessage(`已撤销上次瘦身：${summaryParts.join('，')}。`)
        setStatusTone('success')
      }
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(
        error instanceof Error ? error.message : '撤销上次文件夹瘦身失败，请稍后重试。'
      )
      setStatusTone('error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setBusyAction('idle')
        await loadBookmarkTree({ preserveStatus: true })
      }
    }
  }

  const displayedStatusText = statusMessage || RESTING_STATUS_RESERVE[0]
  const displayedStatusTone: StatusTone = statusMessage ? statusTone : 'neutral'

  const cleanButtonLabel =
    busyAction === 'cleaning'
      ? '正在瘦身结构…'
      : `一键瘦身选中项 (${effectiveSelectedIds.size})`

  const rangeStart = filteredItems.length === 0 ? 0 : pageStartIndex + 1
  const rangeEnd = Math.min(filteredItems.length, pageStartIndex + pageItems.length)

  return (
    <div className="min-w-0">
      <section className={ACTION_PANEL_CLASS} aria-label="文件夹结构瘦身操作栏">
        <div className={ACTION_ROW_CLASS}>
          <div className={ACTION_GROUP_CLASS}>
            <Button
              size="sm"
              type="button"
              variant="primary"
              disabled={isBusy || effectiveSelectedIds.size === 0}
              onClick={() => setCleanConfirmOpen(true)}
            >
              <Icon name="Sparkles" size={14} aria-hidden="true" />
              <StableLabel
                className="tabular-nums"
                text={cleanButtonLabel}
                reserve={['正在瘦身结构…', `一键瘦身选中项 (${effectiveSelectedIds.size})`]}
              />
            </Button>

            <Button
              size="sm"
              type="button"
              variant="secondary"
              disabled={isBusy || !hasUndoSnapshot}
              onClick={() => void handleUndoClean()}
            >
              <Icon name="RotateCcw" size={14} aria-hidden="true" />
              <StableLabel
                text={busyAction === 'undoing' ? '正在撤销瘦身…' : '撤销上次瘦身'}
                reserve={['正在撤销瘦身…', '撤销上次瘦身']}
              />
            </Button>
          </div>

          <div className={ACTION_GROUP_CLASS}>
            <Button
              size="sm"
              type="button"
              variant="ghost"
              disabled={isBusy}
              onClick={() => void handleRescan()}
            >
              <Icon name="RefreshCw" size={14} aria-hidden="true" />
              <StableLabel
                text={loading ? '扫描中…' : '重新扫描'}
                reserve={['扫描中…', '重新扫描']}
              />
            </Button>
          </div>
        </div>

        <StatusMessage
          className={STATUS_CLASS}
          reserve={RESTING_STATUS_RESERVE}
          tone={displayedStatusTone}
        >
          {displayedStatusText}
        </StatusMessage>
      </section>

      <section className={OPTION_LIST_SECTION_CLASS} aria-label="文件夹结构问题明细">
        <div className={FILTER_HEADER_CLASS}>
          <div ref={filterTabsContainerRef} className={TOGGLE_CONTAINER_CLASS}>
            {filterPill.visible ? (
              <span
                ref={filterPill.pillRef}
                aria-hidden="true"
                data-folder-cleaner-tab-indicator="true"
                className="pointer-events-none absolute top-0 left-0 z-0 rounded-ds-sm bg-[var(--ds-segment-pill-bg)] shadow-[var(--ds-shadow-segment-pill)]"
                style={filterPill.pillStyle}
              />
            ) : null}
            <ToggleGroup
              aria-label="结构问题分类筛选"
              unstyled
              value={activeTab}
              items={filterToggleItems}
              disabled={isBusy}
              className={TOGGLE_GROUP_CLASS}
              itemClassName={cx(
                TOGGLE_ITEM_BUTTON_CLASS,
                filterPill.visible
                  ? 'data-[pressed]:bg-transparent data-[pressed]:shadow-none'
                  : 'data-[pressed]:bg-[var(--ds-segment-pill-bg)] data-[pressed]:shadow-[var(--ds-shadow-segment-pill)]'
              )}
              onValueChange={(nextValues) => {
                const nextTab = nextValues[0]
                if (
                  nextTab === 'all' ||
                  nextTab === 'empty' ||
                  nextTab === 'wrapper' ||
                  nextTab === 'duplicate-sibling'
                ) {
                  setActiveTab(nextTab)
                }
              }}
            />
          </div>

          <div className={FILTER_SEARCH_ROW_CLASS}>
            <div className="relative flex min-w-[220px] flex-1 max-w-[420px] items-center">
              <Icon
                name="Search"
                size={14}
                className="pointer-events-none absolute left-3 text-ds-text-muted"
                aria-hidden="true"
              />
              <Input
                id={searchInputId}
                type="text"
                inputMode="search"
                value={searchQuery}
                disabled={loading}
                placeholder="搜索文件夹名称或目录路径…"
                className="w-full pl-8"
                onChange={(event) => setSearchQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
                  if (searchQuery) {
                    event.preventDefault()
                    setSearchQuery('')
                  } else {
                    event.currentTarget.blur()
                  }
                }}
              />
            </div>

            <div className="flex min-h-8 flex-wrap items-center gap-2 text-xs text-ds-text-secondary">
              <Button
                size="sm"
                type="button"
                variant="ghost"
                className="tabular-nums"
                disabled={isBusy || filteredItems.length === 0 || allFilteredSelected}
                onClick={handleSelectAllFiltered}
              >
                全选 (<span className="inline-block min-w-[2ch] text-center">{filteredItems.length}</span>)
              </Button>

              <Button
                size="sm"
                type="button"
                variant="ghost"
                className="tabular-nums"
                disabled={isBusy || effectiveSelectedIds.size === 0}
                onClick={handleClearSelection}
              >
                取消全选 (<span className="inline-block min-w-[2ch] text-center">{effectiveSelectedIds.size}</span>)
              </Button>

              <span className="tabular-nums text-ds-text-muted">
                {filteredItems.length > 0
                  ? `显示 ${rangeStart}-${rangeEnd} / 共 ${filteredItems.length} 项`
                  : '共 0 项'}
              </span>
            </div>
          </div>
        </div>

        <div ref={filterTabContentRef} className="min-w-0 overflow-x-clip">
        {!hasLoadedOnce && loading ? (
          <SkeletonList
            variant="rows"
            rows={4}
            label="正在扫描书签目录结构…"
            className="p-5"
          />
        ) : loadError ? (
          <div className="p-5">
            <OptionEmptyState
              embedded
              title="书签目录读取失败"
              description={loadError}
              actions={[
                {
                  label: '重试扫描',
                  variant: 'secondary',
                  onClick: () => void handleRescan()
                }
              ]}
            />
          </div>
        ) : scanPlan.summary.totalIssues === 0 && pageEntries.length === 0 ? (
          <div className="p-5">
            <OptionEmptyState
              embedded
              align="center"
              className="py-6"
              title="书签目录结构已很整洁"
              description={`共扫描 ${scanPlan.summary.scannedFolderCount} 个用户文件夹，未发现空文件夹、单层套娃链或同名重复夹。`}
            />
          </div>
        ) : filteredItems.length === 0 && pageEntries.length === 0 ? (
          <div className="p-5">
            <OptionEmptyState
              embedded
              align="center"
              className="py-6"
              title="当前筛选条件下无匹配项"
              description="可以切换上方分类标签或清空搜索关键词查看全部结构问题。"
              actions={[
                {
                  label: '重置筛选',
                  variant: 'secondary',
                  onClick: () => {
                    setActiveTab('all')
                    setSearchQuery('')
                  }
                }
              ]}
            />
          </div>
        ) : (
          <>
            <ul className="m-0 list-none divide-y divide-ds-border-subtle p-0">
              {pageEntries.map((entry) => {
                const { issue } = entry.item
                const isChecked = effectiveSelectedIds.has(issue.id)
                const checkboxLabel =
                  issue.kind === 'empty'
                    ? `选择清理空文件夹 ${issue.path}`
                    : issue.kind === 'wrapper'
                      ? `选择展开套娃目录 ${issue.beforePath}`
                      : `选择合并同名重复夹 ${issue.parentPath} / ${issue.displayTitle}`

                return (
                  <li key={entry.key} className="list-none">
                    <div
                      ref={entry.ref}
                      className="t-list-exit"
                      data-exiting={entry.exiting ? 'true' : 'false'}
                      inert={entry.exiting || undefined}
                      aria-hidden={entry.exiting || undefined}
                    >
                      <div className="t-list-exit-inner">
                        <div className={OPTION_LIST_ROW_CLASS}>
                          <div className="flex min-w-0 items-start gap-3">
                            <div className="pt-0.5">
                              <CheckboxControl
                                checked={isChecked}
                                disabled={isBusy || entry.exiting}
                                unstyled
                                className={OPTION_RESULT_CHECKBOX_CLASS}
                                aria-label={checkboxLabel}
                                onCheckedChange={(nextChecked) =>
                                  handleToggleIssue(issue.id, Boolean(nextChecked))
                                }
                              />
                            </div>

                            {issue.kind === 'empty'
                              ? renderEmptyIssueBody(issue)
                              : issue.kind === 'wrapper'
                                ? renderWrapperIssueBody(issue)
                                : renderDuplicateSiblingIssueBody(issue)}
                          </div>
                        </div>
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>

            {totalPages > 1 ? (
              <div className={`${OPTION_PAGINATION_CLASS} border-t border-ds-border-subtle px-5 py-3`}>
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  disabled={isBusy || safePage <= 1}
                  onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
                >
                  上一页
                </Button>
                <span className={OPTION_PAGINATION_PAGE_VALUE_CLASS}>
                  {safePage} / {totalPages}
                </span>
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  disabled={isBusy || safePage >= totalPages}
                  onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))}
                >
                  下一页
                </Button>
              </div>
            ) : null}
          </>
        )}
        </div>
      </section>

      <DialogOverlay
        className="pointer-events-none fixed inset-0 z-30 grid place-items-center p-5"
        open={cleanConfirmOpen && selectedIssues.length > 0}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !isBusy) {
            setCleanConfirmOpen(false)
          }
        }}
        modal
        keepMounted={false}
      >
        <DialogBackdrop
          className={OPTIONS_MODAL_BACKDROP_CLASS}
          onClick={() => {
            if (!isBusy) {
              setCleanConfirmOpen(false)
            }
          }}
        />
        <DialogPanel
          layout="centered"
          className={OPTIONS_MODAL_PANEL_CLASS}
          aria-labelledby="folder-structure-clean-title"
          aria-describedby="folder-structure-clean-copy"
          initialFocus={() => cancelCleanRef.current || true}
        >
          <DialogTitle
            as="h2"
            id="folder-structure-clean-title"
            className={OPTIONS_MODAL_TITLE_CLASS}
          >
            确认执行目录瘦身
          </DialogTitle>
          <DialogDescription
            id="folder-structure-clean-copy"
            className={OPTIONS_MODAL_COPY_CLASS}
          >
            即将处理{' '}
            <strong className="font-semibold text-ds-text-primary tabular-nums">
              {selectedIssues.length}
            </strong>{' '}
            项结构问题，预计移除{' '}
            <strong className="font-semibold text-ds-text-primary tabular-nums">
              {selectedCleanSummary.totalFoldersToRemove}
            </strong>{' '}
            个冗余目录（涉及 {selectedCleanSummary.estimatedChangeCount} 处变更）。操作前会自动创建恢复点并支持一键撤销。
          </DialogDescription>
          <ul className="m-0 mt-3 grid gap-1 pl-4 text-xs leading-relaxed text-ds-text-secondary tabular-nums">
            {selectedCleanSummary.emptyFolderCount > 0 ? (
              <li>删除 {selectedCleanSummary.emptyFolderCount} 个空文件夹</li>
            ) : null}
            {selectedCleanSummary.wrapperChainCount > 0 ? (
              <li>
                展开 {selectedCleanSummary.wrapperChainCount} 条套娃链（移除{' '}
                {selectedCleanSummary.wrapperFolderCount} 层包装）
              </li>
            ) : null}
            {selectedCleanSummary.duplicateGroupCount > 0 ? (
              <li>
                合并 {selectedCleanSummary.duplicateGroupCount} 组同名重复夹（移除{' '}
                {selectedCleanSummary.duplicateFolderCount} 个重复夹）
              </li>
            ) : null}
          </ul>
          <div className={OPTIONS_MODAL_ACTIONS_CLASS}>
            <Button
              ref={cancelCleanRef}
              className={OPTIONS_MODAL_BUTTON_CLASS}
              type="button"
              variant="secondary"
              disabled={isBusy}
              onClick={() => setCleanConfirmOpen(false)}
            >
              取消
            </Button>
            <Button
              className={OPTIONS_MODAL_BUTTON_CLASS}
              type="button"
              variant="danger"
              disabled={isBusy}
              onClick={() => {
                setCleanConfirmOpen(false)
                void handleApplyClean()
              }}
            >
              确认执行瘦身 ({selectedIssues.length})
            </Button>
          </div>
        </DialogPanel>
      </DialogOverlay>
    </div>
  )
}
