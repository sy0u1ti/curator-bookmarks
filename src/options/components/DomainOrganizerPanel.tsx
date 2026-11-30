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
import { createAutoBackupBeforeDangerousOperation } from '../../shared/backup.js'
import {
  addManualTagsToBookmarksDetailed,
  normalizeBookmarkTags,
  restoreManualTagsSnapshot,
  type BookmarkTagMutationUndoEntry
} from '../../shared/bookmark-tags.js'
import { createBookmark, getBookmarkTree } from '../../shared/bookmarks-api.js'
import { BOOKMARKS_BAR_ID } from '../../shared/constants.js'
import {
  applyDomainMoveToFolder,
  filterAndSortDomainClusters,
  findDirectChildFolderByTitle,
  planDomainMoveToFolder,
  removeEmptyBookmarkFolderIfUnused,
  scanBookmarksByDomain,
  suggestMultiClusterFolderName,
  undoDomainMoveToFolder,
  type DomainCluster,
  type DomainClusterSortMode,
  type DomainMoveUndoEntry
} from '../../shared/domain-organizer.js'
import { ALL_FOLDERS_TARGET_ID, listSortableFolders } from '../../shared/folder-sorter.js'
import { Badge } from '../../ui/base/Badge'
import { Button } from '../../ui/base/Button'
import { Checkbox, CheckboxControl } from '../../ui/base/Checkbox'
import { Input } from '../../ui/base/Input'
import { Popover } from '../../ui/base/Popover'
import { Select, type SelectOption } from '../../ui/base/Select'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { SwitchControl } from '../../ui/base/Switch'
import { Icon } from '../../ui/icons/Icon'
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

export interface DomainOrganizerPanelProps {
  active?: boolean
}

type StatusTone = 'neutral' | 'success' | 'warning' | 'error'
type BusyAction = 'idle' | 'tagging' | 'moving' | 'undoing'

type DomainOrganizerUndoState =
  | {
      kind: 'tags'
      entries: BookmarkTagMutationUndoEntry[]
      summary: string
    }
  | {
      kind: 'move'
      entries: DomainMoveUndoEntry[]
      summary: string
      createdFolderId?: string
    }

const CREATE_NEW_FOLDER_VALUE = '__create_new__'
const CLUSTERS_PER_PAGE = 50
const EXPANDED_CLUSTER_PAGE_SIZE = 60
const MAX_FOLDER_INDENT_DEPTH = 4
const MAX_VISIBLE_FOLDER_CHIPS = 3

const SORT_OPTIONS: SelectOption[] = [
  { value: 'count-desc', label: '书签最多' },
  { value: 'scattered-desc', label: '最分散优先' },
  { value: 'domain-asc', label: '域名 A→Z' }
]

const TOOLBAR_GRID_CLASS =
  'grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,0.8fr)] items-end gap-3 max-[960px]:grid-cols-2 max-[680px]:grid-cols-1'
const FIELD_CLASS = 'grid gap-1.5 min-w-0'
const FIELD_LABEL_CLASS = 'text-xs font-medium leading-4 text-ds-text-secondary'
const TOGGLE_BAR_CLASS =
  'mt-3.5 flex flex-wrap items-center justify-between gap-3 border-t border-ds-border-subtle pt-3.5'
const TOGGLE_GROUP_CLASS = 'flex flex-wrap items-center gap-x-5 gap-y-2.5'
const TOGGLE_ITEM_CLASS = 'inline-flex items-center gap-2 text-xs font-medium text-ds-text-primary'
const STAT_PILL_ROW_CLASS =
  'mt-4 flex flex-wrap items-center justify-between gap-2.5'
const STAT_PILL_GROUP_CLASS = 'flex flex-wrap items-center gap-2'
const STAT_PILL_CLASS =
  'inline-flex items-center gap-1.5 rounded-ds-full border border-ds-border-subtle bg-ds-surface-1 px-2.5 py-1 text-xs text-ds-text-secondary tabular-nums'
const SELECTION_BAR_CLASS = `${OPTION_TOOL_PANEL_CLASS} grid gap-4`
const SELECTION_ACTION_GRID_CLASS =
  'grid grid-cols-2 gap-4 max-[960px]:grid-cols-1'
const SELECTION_CARD_CLASS =
  'grid content-start gap-2.5 rounded-ds-sm border border-ds-border-subtle bg-ds-page/60 p-3.5'
const STATUS_CLASS =
  'm-0 min-w-0 flex-1 text-xs leading-[1.5] text-ds-text-secondary [overflow-wrap:anywhere]'
const FOLDER_CHIP_CLASS =
  'inline-flex max-w-full items-center gap-1 rounded-ds-xs border border-ds-border-subtle bg-ds-page/60 px-2 py-0.5 text-xs text-ds-text-secondary'
const EXPANDED_BOX_CLASS =
  'mt-3 max-h-[260px] overflow-y-auto rounded-ds-sm border border-ds-border-subtle bg-ds-page/60 divide-y divide-ds-border-subtle'

const RESTING_STATUS_RESERVE = [
  '选择域名后可批量打标或归拢，支持一键撤销。'
] as const

function parseBatchTagsInput(rawInput: string): string[] {
  const tokens = String(rawInput || '')
    .split(/[,，、;；\s]+/g)
    .map((token) => token.trim())
    .filter(Boolean)
  return normalizeBookmarkTags(tokens)
}

function isDomainClusterSortMode(value: string | null): value is DomainClusterSortMode {
  return value === 'count-desc' || value === 'scattered-desc' || value === 'domain-asc'
}

export function DomainOrganizerPanel({ active = true }: DomainOrganizerPanelProps = {}) {
  const searchInputId = useId()
  const tagInputId = useId()
  const newFolderNameInputId = useId()

  const [bookmarkTree, setBookmarkTree] = useState<chrome.bookmarks.BookmarkTreeNode[]>([])
  const [loading, setLoading] = useState<boolean>(active)
  const [hasLoadedOnce, setHasLoadedOnce] = useState<boolean>(false)
  const [loadError, setLoadError] = useState<string>('')
  const [busyAction, setBusyAction] = useState<BusyAction>('idle')
  const [statusMessage, setStatusMessage] = useState<string>('')
  const [statusTone, setStatusTone] = useState<StatusTone>('neutral')

  const [searchQuery, setSearchQuery] = useState<string>('')
  const deferredSearchQuery = useDeferredValue(searchQuery)
  const [scopeFolderId, setScopeFolderId] = useState<string>(ALL_FOLDERS_TARGET_ID)
  const [sortMode, setSortMode] = useState<DomainClusterSortMode>('count-desc')
  const [onlyScattered, setOnlyScattered] = useState<boolean>(false)
  const [includeSingleBookmarks, setIncludeSingleBookmarks] = useState<boolean>(false)
  const [mergeSubdomains, setMergeSubdomains] = useState<boolean>(true)

  const [selectedDomains, setSelectedDomains] = useState<Set<string>>(() => new Set())
  const [expandedDomains, setExpandedDomains] = useState<Set<string>>(() => new Set())
  const [expandedVisibleCounts, setExpandedVisibleCounts] = useState<Record<string, number>>({})
  const [currentPage, setCurrentPage] = useState<number>(1)

  const [tagInput, setTagInput] = useState<string>('')
  const [targetFolderId, setTargetFolderId] = useState<string>(CREATE_NEW_FOLDER_VALUE)
  const [newFolderParentId, setNewFolderParentId] = useState<string>(BOOKMARKS_BAR_ID)
  const [newFolderName, setNewFolderName] = useState<string>('')
  const [newFolderPopoverOpen, setNewFolderPopoverOpen] = useState<boolean>(false)
  const [lastUndo, setLastUndo] = useState<DomainOrganizerUndoState | null>(null)

  const mountedRef = useRef(true)
  const mutatingRef = useRef(false)
  const loadVersionRef = useRef(0)
  const activeRef = useRef(active)
  const needsRefreshRef = useRef(true)
  const tagInputEditedManuallyRef = useRef(false)
  const newFolderNameEditedManuallyRef = useRef(false)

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

  const sortableFolders = useMemo(() => listSortableFolders(bookmarkTree), [bookmarkTree])

  const topLevelFolders = useMemo(
    () => sortableFolders.filter((folderOption) => folderOption.depth === 0),
    [sortableFolders]
  )

  const effectiveScopeFolderId = useMemo(() => {
    if (scopeFolderId === ALL_FOLDERS_TARGET_ID) {
      return ALL_FOLDERS_TARGET_ID
    }
    const folderExists = sortableFolders.some(
      (folderOption) => folderOption.folderId === scopeFolderId
    )
    return folderExists ? scopeFolderId : ALL_FOLDERS_TARGET_ID
  }, [scopeFolderId, sortableFolders])

  const effectiveTargetFolderId = useMemo(() => {
    if (targetFolderId === CREATE_NEW_FOLDER_VALUE) {
      return CREATE_NEW_FOLDER_VALUE
    }
    const folderExists = sortableFolders.some(
      (folderOption) => folderOption.folderId === targetFolderId
    )
    return folderExists ? targetFolderId : CREATE_NEW_FOLDER_VALUE
  }, [sortableFolders, targetFolderId])

  const effectiveNewFolderParentId = useMemo(() => {
    if (topLevelFolders.some((folderOption) => folderOption.folderId === newFolderParentId)) {
      return newFolderParentId
    }
    const bookmarksBar = topLevelFolders.find(
      (folderOption) => folderOption.folderId === BOOKMARKS_BAR_ID
    )
    return bookmarksBar?.folderId ?? topLevelFolders[0]?.folderId ?? BOOKMARKS_BAR_ID
  }, [newFolderParentId, topLevelFolders])

  const scopeSelectOptions = useMemo<SelectOption[]>(() => {
    return [
      {
        value: ALL_FOLDERS_TARGET_ID,
        label: `全部文件夹 (${sortableFolders.length} 个目录)`
      },
      ...sortableFolders.map((folderOption) => {
        const indentPrefix =
          folderOption.depth > 0
            ? '\u2002'.repeat(Math.min(folderOption.depth, MAX_FOLDER_INDENT_DEPTH))
            : ''
        return {
          value: folderOption.folderId,
          label: `${indentPrefix}${folderOption.path}`
        }
      })
    ]
  }, [sortableFolders])

  const targetFolderOptions = useMemo<SelectOption[]>(() => {
    return [
      {
        value: CREATE_NEW_FOLDER_VALUE,
        label: '新建文件夹…'
      },
      ...sortableFolders.map((folderOption) => {
        const indentPrefix =
          folderOption.depth > 0
            ? '\u2002'.repeat(Math.min(folderOption.depth, MAX_FOLDER_INDENT_DEPTH))
            : ''
        return {
          value: folderOption.folderId,
          label: `${indentPrefix}${folderOption.path}`
        }
      })
    ]
  }, [sortableFolders])

  const newFolderParentOptions = useMemo<SelectOption[]>(() => {
    if (topLevelFolders.length === 0) {
      return [{ value: BOOKMARKS_BAR_ID, label: '书签栏' }]
    }
    return topLevelFolders.map((folderOption) => ({
      value: folderOption.folderId,
      label: folderOption.title
    }))
  }, [topLevelFolders])

  const scanResult = useMemo(
    () =>
      scanBookmarksByDomain(bookmarkTree, {
        scopeFolderId:
          effectiveScopeFolderId === ALL_FOLDERS_TARGET_ID
            ? undefined
            : effectiveScopeFolderId,
        minCount: includeSingleBookmarks ? 1 : 2,
        mergeSubdomains
      }),
    [bookmarkTree, effectiveScopeFolderId, includeSingleBookmarks, mergeSubdomains]
  )

  const filteredClusters = useMemo(
    () =>
      filterAndSortDomainClusters(scanResult.clusters, {
        query: deferredSearchQuery,
        onlyScattered,
        sortMode
      }),
    [deferredSearchQuery, onlyScattered, scanResult.clusters, sortMode]
  )

  const availableDomainSet = useMemo(
    () => new Set(scanResult.clusters.map((cluster) => cluster.domain)),
    [scanResult.clusters]
  )

  const effectiveSelectedDomains = useMemo(() => {
    const nextSelection = new Set<string>()
    for (const domain of selectedDomains) {
      if (availableDomainSet.has(domain)) {
        nextSelection.add(domain)
      }
    }
    return nextSelection
  }, [availableDomainSet, selectedDomains])

  const selectedClusters = useMemo(
    () =>
      scanResult.clusters.filter((cluster) =>
        effectiveSelectedDomains.has(cluster.domain)
      ),
    [effectiveSelectedDomains, scanResult.clusters]
  )

  const selectedBookmarkCount = useMemo(
    () => selectedClusters.reduce((total, cluster) => total + cluster.count, 0),
    [selectedClusters]
  )

  const singleSelectedCluster: DomainCluster | null =
    selectedClusters.length === 1 ? selectedClusters[0] : null

  useEffect(() => {
    if (!tagInputEditedManuallyRef.current) {
      if (singleSelectedCluster?.suggestedTag) {
        setTagInput(singleSelectedCluster.suggestedTag)
      } else if (selectedClusters.length === 0) {
        setTagInput('')
      }
    }

    if (!newFolderNameEditedManuallyRef.current) {
      setNewFolderName(suggestMultiClusterFolderName(selectedClusters))
    }
  }, [
    selectedClusters,
    singleSelectedCluster?.domain,
    singleSelectedCluster?.suggestedFolderName,
    singleSelectedCluster?.suggestedTag
  ])

  useEffect(() => {
    setCurrentPage(1)
    setExpandedVisibleCounts({})
  }, [
    deferredSearchQuery,
    effectiveScopeFolderId,
    includeSingleBookmarks,
    mergeSubdomains,
    onlyScattered,
    sortMode
  ])

  const totalPages = Math.max(1, Math.ceil(filteredClusters.length / CLUSTERS_PER_PAGE))
  const safePage = Math.min(currentPage, totalPages)
  const pageStartIndex = (safePage - 1) * CLUSTERS_PER_PAGE
  const pageClusters = useMemo(
    () => filteredClusters.slice(pageStartIndex, pageStartIndex + CLUSTERS_PER_PAGE),
    [filteredClusters, pageStartIndex]
  )

  const allPageSelected =
    pageClusters.length > 0 &&
    pageClusters.every((cluster) => effectiveSelectedDomains.has(cluster.domain))

  const parsedBatchTags = useMemo(() => parseBatchTagsInput(tagInput), [tagInput])
  const isBusy = loading || busyAction !== 'idle'
  const hasSelection = selectedClusters.length > 0
  const isCreatingNewFolder = effectiveTargetFolderId === CREATE_NEW_FOLDER_VALUE

  const handleToggleDomainSelection = (domain: string, checked: boolean) => {
    setSelectedDomains((previousSelection) => {
      const nextSelection = new Set(previousSelection)
      if (checked) {
        nextSelection.add(domain)
      } else {
        nextSelection.delete(domain)
      }
      return nextSelection
    })
  }

  const handleToggleSelectPage = (checked: boolean) => {
    setSelectedDomains((previousSelection) => {
      const nextSelection = new Set(previousSelection)
      for (const cluster of pageClusters) {
        if (checked) {
          nextSelection.add(cluster.domain)
        } else {
          nextSelection.delete(cluster.domain)
        }
      }
      return nextSelection
    })
  }

  const handleClearSelection = () => {
    setSelectedDomains(new Set())
    setNewFolderPopoverOpen(false)
    tagInputEditedManuallyRef.current = false
    newFolderNameEditedManuallyRef.current = false
  }

  const handleToggleExpandDomain = (domain: string) => {
    const currentlyExpanded = expandedDomains.has(domain)
    setExpandedDomains((previousExpanded) => {
      const nextExpanded = new Set(previousExpanded)
      if (currentlyExpanded) {
        nextExpanded.delete(domain)
      } else {
        nextExpanded.add(domain)
      }
      return nextExpanded
    })
    if (currentlyExpanded) {
      setExpandedVisibleCounts((previousCounts) => {
        if (!(domain in previousCounts)) {
          return previousCounts
        }
        const nextCounts = { ...previousCounts }
        delete nextCounts[domain]
        return nextCounts
      })
    }
  }

  const handleRescan = async () => {
    if (mutatingRef.current || isBusy) {
      return
    }
    await loadBookmarkTree({ preserveStatus: false })
  }

  const handleBatchAddTags = async () => {
    if (mutatingRef.current || isBusy || !hasSelection) {
      return
    }
    if (parsedBatchTags.length === 0) {
      setStatusMessage('请先输入至少一个有效标签（可用逗号或空格分隔多个标签）。')
      setStatusTone('warning')
      return
    }

    const targets: Array<{
      bookmarkId: string
      url: string
      title: string
      path: string
    }> = []
    const seenBookmarkIds = new Set<string>()
    for (const cluster of selectedClusters) {
      for (const bookmark of cluster.bookmarks) {
        if (seenBookmarkIds.has(bookmark.id)) {
          continue
        }
        seenBookmarkIds.add(bookmark.id)
        targets.push({
          bookmarkId: bookmark.id,
          url: bookmark.url,
          title: bookmark.title,
          path: bookmark.folderPath
        })
      }
    }

    if (targets.length === 0) {
      setStatusMessage('当前已选域名下没有可写入标签的书签。')
      setStatusTone('neutral')
      return
    }

    mutatingRef.current = true
    setBusyAction('tagging')
    setStatusMessage(
      `正在创建自动备份并为 ${selectedClusters.length} 个域名（${targets.length} 条书签）批量添加标签…`
    )
    setStatusTone('neutral')

    try {
      await createAutoBackupBeforeDangerousOperation({
        kind: 'batch-tag-update',
        source: 'options',
        reason: `按域名批量打标签（${selectedClusters.length} 个域名，${targets.length} 条书签：${parsedBatchTags.join('、')}）`,
        targetBookmarkIds: targets.map((target) => target.bookmarkId),
        estimatedChangeCount: targets.length
      })

      const tagResult = await addManualTagsToBookmarksDetailed(targets, parsedBatchTags)
      if (!mountedRef.current) {
        return
      }

      if (tagResult.undoEntries.length > 0) {
        setLastUndo({
          kind: 'tags',
          entries: tagResult.undoEntries,
          summary: `${tagResult.updatedBookmarkIds.length} 条书签的批量标签`
        })
      }

      const updatedCount = tagResult.updatedBookmarkIds.length
      const skippedCount = tagResult.skippedBookmarkIds.length
      const truncatedCount = tagResult.truncatedBookmarkIds.length

      if (updatedCount === 0) {
        setStatusMessage(
          truncatedCount > 0
            ? `未写入新标签：${truncatedCount} 条书签已达标签数量上限。`
            : '所选书签已包含这些标签，无需重复添加。'
        )
        setStatusTone(truncatedCount > 0 ? 'warning' : 'neutral')
      } else {
        const details: string[] = [`已为 ${updatedCount} 条书签添加标签「${parsedBatchTags.join('、')}」`]
        if (skippedCount > 0) {
          details.push(`跳过 ${skippedCount} 条`)
        }
        if (truncatedCount > 0) {
          details.push(`${truncatedCount} 条已达标签上限`)
        }
        details.push('已自动备份并支持一键撤销')
        setStatusMessage(`${details.join('，')}。`)
        setStatusTone(truncatedCount > 0 ? 'warning' : 'success')
      }
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(error instanceof Error ? error.message : '批量添加标签失败，请稍后重试。')
      setStatusTone('error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setBusyAction('idle')
      }
    }
  }

  const handleBatchMove = async () => {
    if (mutatingRef.current || isBusy || !hasSelection) {
      return
    }

    const creatingNew = effectiveTargetFolderId === CREATE_NEW_FOLDER_VALUE
    const trimmedNewFolderName = newFolderName.trim()
    if (creatingNew && !trimmedNewFolderName) {
      setNewFolderPopoverOpen(true)
      setStatusMessage('请先填写要新建的目标文件夹名称。')
      setStatusTone('warning')
      return
    }
    setNewFolderPopoverOpen(false)

    if (!creatingNew) {
      const previewPlan = planDomainMoveToFolder(
        selectedClusters,
        effectiveSelectedDomains,
        effectiveTargetFolderId
      )
      if (previewPlan.moves.length === 0) {
        setStatusMessage('所选域名的书签已全部位于目标文件夹中，无需移动。')
        setStatusTone('neutral')
        return
      }
    }

    const targetFolderLabel = creatingNew
      ? trimmedNewFolderName
      : sortableFolders.find(
          (folderOption) => folderOption.folderId === effectiveTargetFolderId
        )?.path || '目标文件夹'

    mutatingRef.current = true
    setBusyAction('moving')
    setStatusMessage(
      `正在创建自动备份并将 ${selectedClusters.length} 个域名的书签归拢到「${targetFolderLabel}」…`
    )
    setStatusTone('neutral')

    try {
      const targetBookmarkIds = selectedClusters.flatMap((cluster) =>
        cluster.bookmarks.map((bookmark) => bookmark.id)
      )

      await createAutoBackupBeforeDangerousOperation({
        kind: 'batch-move',
        source: 'options',
        reason: `按域名归拢移动（${selectedClusters.length} 个域名，目标：${targetFolderLabel}）`,
        targetBookmarkIds,
        targetFolderIds: [
          creatingNew ? effectiveNewFolderParentId : effectiveTargetFolderId
        ],
        estimatedChangeCount: selectedBookmarkCount
      })

      let resolvedTargetFolderId = effectiveTargetFolderId
      let newlyCreatedFolderId: string | undefined
      let reusedExistingFolder = false
      if (creatingNew) {
        const existingSiblingFolder = await findDirectChildFolderByTitle(
          effectiveNewFolderParentId,
          trimmedNewFolderName
        )
        if (existingSiblingFolder) {
          resolvedTargetFolderId = String(existingSiblingFolder.id)
          reusedExistingFolder = true
        } else {
          const createdFolder = await withSuppressedAutoBookmarkMutations(
            () =>
              createBookmark({
                parentId: effectiveNewFolderParentId,
                title: trimmedNewFolderName
              }),
            { reason: 'domain-organizer-create-folder' }
          )
          resolvedTargetFolderId = String(createdFolder.id)
          newlyCreatedFolderId = resolvedTargetFolderId
        }
      }

      const movePlan = planDomainMoveToFolder(
        selectedClusters,
        effectiveSelectedDomains,
        resolvedTargetFolderId
      )

      const applyResult = await applyDomainMoveToFolder(movePlan.moves)
      if (applyResult.movedCount === 0 && newlyCreatedFolderId) {
        await removeEmptyBookmarkFolderIfUnused(newlyCreatedFolderId)
        newlyCreatedFolderId = undefined
      }
      if (!mountedRef.current) {
        return
      }

      if (applyResult.undoEntries.length > 0) {
        setLastUndo({
          kind: 'move',
          entries: applyResult.undoEntries,
          summary: `${applyResult.movedCount} 条书签的归拢移动`,
          createdFolderId: newlyCreatedFolderId
        })
      }

      const summaryParts: string[] = []
      if (applyResult.movedCount > 0) {
        summaryParts.push(
          reusedExistingFolder
            ? `已复用同名文件夹「${targetFolderLabel}」并归拢 ${applyResult.movedCount} 条书签`
            : `已将 ${applyResult.movedCount} 条书签归拢到「${targetFolderLabel}」`
        )
      }
      if (movePlan.skippedAlreadyInTarget > 0) {
        summaryParts.push(`跳过已在目标文件夹的 ${movePlan.skippedAlreadyInTarget} 条`)
      }
      if (applyResult.skippedStaleCount > 0) {
        summaryParts.push(`跳过已发生变更的 ${applyResult.skippedStaleCount} 条`)
      }
      if (applyResult.failedCount > 0) {
        summaryParts.push(`${applyResult.failedCount} 条移动失败`)
      }

      if (applyResult.movedCount === 0 && applyResult.failedCount === 0) {
        setStatusMessage(
          summaryParts.length > 0 ? `${summaryParts.join('，')}。` : '没有需要移动的书签。'
        )
        setStatusTone('neutral')
      } else if (applyResult.failedCount > 0) {
        setStatusMessage(`${summaryParts.join('，')}。`)
        setStatusTone(applyResult.movedCount > 0 ? 'warning' : 'error')
      } else {
        summaryParts.push('已自动备份并支持一键撤销')
        setStatusMessage(`${summaryParts.join('，')}。`)
        setStatusTone('success')
      }

      if (creatingNew && applyResult.movedCount > 0) {
        newFolderNameEditedManuallyRef.current = false
      }
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(error instanceof Error ? error.message : '归拢移动书签失败，请稍后重试。')
      setStatusTone('error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setBusyAction('idle')
        await loadBookmarkTree({ preserveStatus: true })
      }
    }
  }

  const handleUndoLastAction = async () => {
    if (mutatingRef.current || isBusy || !lastUndo) {
      return
    }

    const undoSnapshot = lastUndo
    mutatingRef.current = true
    setBusyAction('undoing')
    setStatusMessage(`正在撤销上次操作（${undoSnapshot.summary}）…`)
    setStatusTone('neutral')

    try {
      if (undoSnapshot.kind === 'tags') {
        await restoreManualTagsSnapshot(undoSnapshot.entries)
        if (!mountedRef.current) {
          return
        }
        setLastUndo(null)
        setStatusMessage(`已撤销上次批量打标签（恢复 ${undoSnapshot.entries.length} 条书签标签状态）。`)
        setStatusTone('success')
      } else {
        const undoResult = await undoDomainMoveToFolder(undoSnapshot.entries)
        let removedEmptyCreatedFolder = false
        if (undoSnapshot.createdFolderId && undoResult.failedCount === 0) {
          removedEmptyCreatedFolder = await removeEmptyBookmarkFolderIfUnused(
            undoSnapshot.createdFolderId
          )
        }
        if (!mountedRef.current) {
          return
        }
        if (undoResult.failedCount === 0) {
          setLastUndo(null)
        }
        if (removedEmptyCreatedFolder && targetFolderId === undoSnapshot.createdFolderId) {
          setTargetFolderId(CREATE_NEW_FOLDER_VALUE)
        }
        const parts: string[] = []
        if (undoResult.restoredCount > 0) {
          parts.push(`已将 ${undoResult.restoredCount} 条书签恢复至原文件夹`)
        }
        if (removedEmptyCreatedFolder) {
          parts.push('并清理了新建的空文件夹')
        }
        if (undoResult.skippedCount > 0) {
          parts.push(`跳过 ${undoResult.skippedCount} 条已变更项`)
        }
        if (undoResult.failedCount > 0) {
          parts.push(`${undoResult.failedCount} 条恢复失败`)
        }
        if (undoResult.failedCount > 0) {
          setStatusMessage(`${parts.join('，')}。`)
          setStatusTone(undoResult.restoredCount > 0 ? 'warning' : 'error')
        } else if (undoResult.restoredCount === 0) {
          setStatusMessage('书签位置已与移动前一致或已在外部调整，无需恢复。')
          setStatusTone('neutral')
        } else {
          setStatusMessage(`${parts.join('，')}。`)
          setStatusTone('success')
        }
      }
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(error instanceof Error ? error.message : '撤销上次操作失败，请稍后重试。')
      setStatusTone('error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setBusyAction('idle')
        await loadBookmarkTree({ preserveStatus: true })
      }
    }
  }

  const rangeStart = filteredClusters.length === 0 ? 0 : pageStartIndex + 1
  const rangeEnd = Math.min(filteredClusters.length, pageStartIndex + pageClusters.length)

  return (
    <div className="min-w-0">
      <section className={OPTION_TOOL_PANEL_CLASS} aria-label="按域名批量整理筛选工具栏">
        <div className={TOOLBAR_GRID_CLASS}>
          <div className={FIELD_CLASS}>
            <label htmlFor={searchInputId} className={FIELD_LABEL_CLASS}>
              搜索域名、标题或文件夹
            </label>
            <div className="relative flex items-center">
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
                placeholder="例如 github.com、知乎、前端…"
                className="w-full pl-8"
                onChange={(event) => setSearchQuery(event.target.value)}
              />
            </div>
          </div>

          <div className={FIELD_CLASS}>
            <span className={FIELD_LABEL_CLASS}>扫描目录范围</span>
            <Select
              ariaLabel="选择扫描目录范围"
              searchable="auto"
              searchPlaceholder="搜索目录…"
              disabled={isBusy}
              options={scopeSelectOptions}
              value={effectiveScopeFolderId}
              triggerClassName="w-full"
              onValueChange={(nextValue) => {
                setScopeFolderId(nextValue || ALL_FOLDERS_TARGET_ID)
              }}
            />
          </div>

          <div className={FIELD_CLASS}>
            <span className={FIELD_LABEL_CLASS}>排序方式</span>
            <Select
              ariaLabel="选择域名排序方式"
              disabled={isBusy}
              options={SORT_OPTIONS}
              value={sortMode}
              triggerClassName="w-full"
              onValueChange={(nextValue) => {
                if (isDomainClusterSortMode(nextValue)) {
                  setSortMode(nextValue)
                }
              }}
            />
          </div>
        </div>

        <div className={TOGGLE_BAR_CLASS}>
          <div className={TOGGLE_GROUP_CLASS}>
            <label className={TOGGLE_ITEM_CLASS}>
              <SwitchControl
                checked={onlyScattered}
                disabled={isBusy}
                aria-label="仅看跨夹分散域名"
                onCheckedChange={(checked) => setOnlyScattered(Boolean(checked))}
              />
              <span>仅看跨夹分散域名</span>
            </label>

            <label className={TOGGLE_ITEM_CLASS}>
              <SwitchControl
                checked={includeSingleBookmarks}
                disabled={isBusy}
                aria-label="含单个书签"
                onCheckedChange={(checked) => setIncludeSingleBookmarks(Boolean(checked))}
              />
              <span>含单个书签</span>
            </label>

            <label className={TOGGLE_ITEM_CLASS}>
              <SwitchControl
                checked={mergeSubdomains}
                disabled={isBusy}
                aria-label="合并子域名"
                onCheckedChange={(checked) => setMergeSubdomains(Boolean(checked))}
              />
              <span>合并子域名</span>
            </label>
          </div>

          <Button
            size="sm"
            type="button"
            variant="ghost"
            disabled={isBusy}
            onClick={() => void handleRescan()}
          >
            <Icon name="RefreshCw" size={14} aria-hidden="true" />
            <span>重新扫描</span>
          </Button>
        </div>
      </section>

      <div className={STAT_PILL_ROW_CLASS}>
        <div className={STAT_PILL_GROUP_CLASS} aria-label="域名聚类统计">
          <span className={STAT_PILL_CLASS}>
            <span>总域名</span>
            <strong className="font-semibold text-ds-text-primary">{scanResult.domainCount}</strong>
          </span>
          <span className={STAT_PILL_CLASS}>
            <span>跨夹分散</span>
            <strong className="font-semibold text-ds-text-primary">
              {scanResult.scatteredDomainCount}
            </strong>
          </span>
        </div>

        <StatusMessage
          className={STATUS_CLASS}
          reserve={RESTING_STATUS_RESERVE}
          tone={statusTone}
        >
          {statusMessage || RESTING_STATUS_RESERVE[0]}
        </StatusMessage>
      </div>

      <section className={SELECTION_BAR_CLASS} aria-label="所选域名批量操作">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Icon name="Layers" size={15} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
            <strong className="text-sm font-semibold text-ds-text-primary tabular-nums">
              已选 {selectedClusters.length} 个域名（{selectedBookmarkCount} 条书签）
            </strong>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              type="button"
              variant="ghost"
              disabled={isBusy || !hasSelection}
              onClick={handleClearSelection}
            >
              清空选择
            </Button>
            <Button
              size="sm"
              type="button"
              variant="secondary"
              disabled={isBusy || !lastUndo}
              onClick={() => void handleUndoLastAction()}
            >
              <Icon name="RotateCcw" size={14} aria-hidden="true" />
              <span>{busyAction === 'undoing' ? '正在撤销…' : '撤销上次操作'}</span>
            </Button>
          </div>
        </div>

        <div className={SELECTION_ACTION_GRID_CLASS}>
          <div className={SELECTION_CARD_CLASS}>
            <div className="flex min-h-7 flex-wrap items-center justify-between gap-2">
              <label
                htmlFor={tagInputId}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-ds-text-primary"
              >
                <Icon name="Tag" size={13} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
                <span>批量打标签</span>
              </label>
              {singleSelectedCluster?.suggestedTag &&
              tagInput.trim() !== singleSelectedCluster.suggestedTag ? (
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  disabled={isBusy}
                  onClick={() => {
                    tagInputEditedManuallyRef.current = false
                    setTagInput(singleSelectedCluster.suggestedTag)
                  }}
                >
                  填入推荐：{singleSelectedCluster.suggestedTag}
                </Button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Input
                id={tagInputId}
                type="text"
                value={tagInput}
                disabled={isBusy || !hasSelection}
                placeholder="输入标签，逗号或空格分隔"
                className="min-w-[160px] flex-1"
                onChange={(event) => {
                  const nextValue = event.target.value
                  tagInputEditedManuallyRef.current = nextValue.trim().length > 0
                  setTagInput(nextValue)
                }}
              />
              <Button
                size="sm"
                type="button"
                variant="primary"
                disabled={isBusy || !hasSelection || parsedBatchTags.length === 0}
                onClick={() => void handleBatchAddTags()}
              >
                <Icon name="Tag" size={13} aria-hidden="true" />
                <span>{busyAction === 'tagging' ? '添加中…' : '添加标签'}</span>
              </Button>
            </div>
          </div>

          <div className={SELECTION_CARD_CLASS}>
            <div className="flex min-h-7 items-center justify-between gap-2">
              <div className="inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold text-ds-text-primary">
                <Icon name="FolderPlus" size={13} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
                <span>归拢到文件夹</span>
              </div>
              {isCreatingNewFolder && hasSelection && newFolderName.trim() ? (
                <span
                  className="truncate text-xs text-ds-text-muted"
                  title={`新建：${newFolderName.trim()}`}
                >
                  新建：{newFolderName.trim()}
                </span>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Select
                ariaLabel="选择归拢目标文件夹"
                searchable="auto"
                searchPlaceholder="搜索目标文件夹…"
                disabled={isBusy || !hasSelection}
                options={targetFolderOptions}
                value={effectiveTargetFolderId}
                triggerClassName="min-w-[160px] flex-1"
                onValueChange={(nextValue) => {
                  const resolvedValue = nextValue || CREATE_NEW_FOLDER_VALUE
                  setTargetFolderId(resolvedValue)
                  if (resolvedValue === CREATE_NEW_FOLDER_VALUE && hasSelection) {
                    setNewFolderPopoverOpen(true)
                  } else {
                    setNewFolderPopoverOpen(false)
                  }
                }}
              />
              <Popover
                open={newFolderPopoverOpen && isCreatingNewFolder && hasSelection}
                onOpenChange={(nextOpen) => setNewFolderPopoverOpen(nextOpen)}
                title="新建目标文件夹"
                align="end"
                showArrow={false}
                collisionPadding={16}
                popupClassName="w-[min(90vw,300px)]"
                trigger={
                  <Button
                    size="sm"
                    type="button"
                    variant="secondary"
                    disabled={isBusy || !hasSelection || !isCreatingNewFolder}
                    aria-label="设置新建文件夹名称与上级目录"
                  >
                    <Icon name="FolderPlus" size={13} aria-hidden="true" />
                    <span>新夹设置</span>
                  </Button>
                }
              >
                <div className="grid gap-3 pt-1">
                  <div className={FIELD_CLASS}>
                    <span className={FIELD_LABEL_CLASS}>上级目录</span>
                    <Select
                      ariaLabel="选择新建文件夹的上级位置"
                      disabled={isBusy || !hasSelection}
                      options={newFolderParentOptions}
                      value={effectiveNewFolderParentId}
                      triggerClassName="w-full"
                      onValueChange={(nextValue) => {
                        setNewFolderParentId(nextValue || BOOKMARKS_BAR_ID)
                      }}
                    />
                  </div>
                  <div className={FIELD_CLASS}>
                    <label htmlFor={newFolderNameInputId} className={FIELD_LABEL_CLASS}>
                      文件夹名称
                    </label>
                    <Input
                      id={newFolderNameInputId}
                      type="text"
                      aria-label="新建目标文件夹名称"
                      value={newFolderName}
                      disabled={isBusy || !hasSelection}
                      placeholder="新文件夹名称"
                      className="w-full"
                      onChange={(event) => {
                        const nextValue = event.target.value
                        newFolderNameEditedManuallyRef.current = nextValue.trim().length > 0
                        setNewFolderName(nextValue)
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          setNewFolderPopoverOpen(false)
                        }
                      }}
                    />
                  </div>
                  <div className="flex justify-end">
                    <Button
                      size="sm"
                      type="button"
                      variant="secondary"
                      onClick={() => setNewFolderPopoverOpen(false)}
                    >
                      完成
                    </Button>
                  </div>
                </div>
              </Popover>
              <Button
                size="sm"
                type="button"
                variant="primary"
                disabled={
                  isBusy ||
                  !hasSelection ||
                  (isCreatingNewFolder && !newFolderName.trim())
                }
                onClick={() => void handleBatchMove()}
              >
                <Icon name="ArrowRight" size={13} aria-hidden="true" />
                <span>{busyAction === 'moving' ? '移动中…' : '归拢移动'}</span>
              </Button>
            </div>
          </div>
        </div>
      </section>

      {loadError && !hasLoadedOnce ? (
        <div className="mt-5">
          <OptionEmptyState
            title="无法加载书签目录"
            description={loadError}
            actions={[
              {
                label: '重新扫描',
                variant: 'primary',
                onClick: () => void handleRescan()
              }
            ]}
          />
        </div>
      ) : hasLoadedOnce && filteredClusters.length === 0 ? (
        <div className="mt-5">
          <OptionEmptyState
            title={
              scanResult.domainCount === 0
                ? '当前范围内没有可聚类的域名'
                : '没有符合筛选条件的域名'
            }
            description={
              scanResult.domainCount === 0
                ? '可以切换“含单个书签”或扩大扫描目录范围后再次查看。'
                : '请调整搜索关键词、关闭“仅看跨夹分散域名”或切换目录范围。'
            }
            actions={
              searchQuery || onlyScattered || !includeSingleBookmarks
                ? [
                    {
                      label: '重置筛选',
                      variant: 'secondary',
                      onClick: () => {
                        setSearchQuery('')
                        setOnlyScattered(false)
                        if (scanResult.domainCount === 0) {
                          setIncludeSingleBookmarks(true)
                        }
                      }
                    }
                  ]
                : undefined
            }
          />
        </div>
      ) : (
        <section className={OPTION_LIST_SECTION_CLASS} aria-label="域名分组列表">
          <div className={OPTION_LIST_HEADER_CLASS}>
            <div className="flex min-w-0 items-center gap-3">
              <Checkbox
                checked={allPageSelected}
                disabled={isBusy || pageClusters.length === 0}
                className={OPTION_RESULT_CHECKBOX_CLASS}
                labelClassName="cursor-pointer text-xs font-medium text-ds-text-primary"
                label="全选本页"
                onCheckedChange={(checked) => handleToggleSelectPage(Boolean(checked))}
              />
              <span className="text-xs text-ds-text-muted tabular-nums">
                {loading && !hasLoadedOnce
                  ? '正在扫描书签域名…'
                  : `显示第 ${rangeStart}–${rangeEnd} 个，共 ${filteredClusters.length} 个域名`}
              </span>
            </div>

            {filteredClusters.length > pageClusters.length ? (
              <Button
                size="sm"
                type="button"
                variant="ghost"
                disabled={isBusy}
                onClick={() => {
                  setSelectedDomains(
                    new Set(filteredClusters.map((cluster) => cluster.domain))
                  )
                }}
              >
                选中全部筛选结果（{filteredClusters.length}）
              </Button>
            ) : null}
          </div>

          <ul className="m-0 list-none divide-y divide-ds-border-subtle p-0">
            {pageClusters.map((cluster) => {
              const isSelected = effectiveSelectedDomains.has(cluster.domain)
              const isExpanded = expandedDomains.has(cluster.domain)
              const visibleFolderPaths = cluster.folderPaths.slice(0, MAX_VISIBLE_FOLDER_CHIPS)
              const hiddenFolderCount = cluster.folderPaths.length - visibleFolderPaths.length
              const expandedLimit =
                expandedVisibleCounts[cluster.domain] ?? EXPANDED_CLUSTER_PAGE_SIZE
              const visibleClusterBookmarks = isExpanded
                ? cluster.bookmarks.slice(0, expandedLimit)
                : []
              const remainingClusterBookmarkCount = isExpanded
                ? Math.max(0, cluster.bookmarks.length - visibleClusterBookmarks.length)
                : 0

              return (
                <li key={cluster.domain} className={OPTION_LIST_ROW_CLASS}>
                  <div className="flex min-w-0 items-start gap-3">
                    <div className="pt-0.5">
                      <CheckboxControl
                        checked={isSelected}
                        disabled={isBusy}
                        className={OPTION_RESULT_CHECKBOX_CLASS}
                        aria-label={`选择域名 ${cluster.domain}`}
                        onCheckedChange={(checked) =>
                          handleToggleDomainSelection(cluster.domain, Boolean(checked))
                        }
                      />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <Icon
                            name="Globe"
                            size={14}
                            className="shrink-0 text-ds-text-muted"
                            aria-hidden="true"
                          />
                          <strong className="truncate text-sm font-semibold text-ds-text-primary">
                            {cluster.domain}
                          </strong>
                          <Badge tone="neutral" className="tabular-nums">
                            {cluster.count} 条
                          </Badge>
                          {cluster.isScattered ? (
                            <Badge tone="warning" className="tabular-nums">
                              分散在 {cluster.folderCount} 个文件夹
                            </Badge>
                          ) : null}
                          {cluster.suggestedTag ? (
                            <Badge tone="neutral">
                              推荐：{cluster.suggestedTag}
                            </Badge>
                          ) : null}
                        </div>

                        <Button
                          size="sm"
                          type="button"
                          variant="ghost"
                          aria-expanded={isExpanded}
                          aria-label={
                            isExpanded
                              ? `收起 ${cluster.domain} 的书签列表`
                              : `展开 ${cluster.domain} 的书签列表`
                          }
                          onClick={() => handleToggleExpandDomain(cluster.domain)}
                        >
                          <span>{isExpanded ? '收起' : '展开'}</span>
                        </Button>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {visibleFolderPaths.map((folderPath) => (
                          <span
                            key={`${cluster.domain}-${folderPath}`}
                            className={FOLDER_CHIP_CLASS}
                          >
                            <Icon
                              name="Folder"
                              size={11}
                              className="shrink-0 text-ds-text-muted"
                              aria-hidden="true"
                            />
                            <span className="truncate">{folderPath}</span>
                          </span>
                        ))}
                        {hiddenFolderCount > 0 ? (
                          <span className={FOLDER_CHIP_CLASS}>
                            +{hiddenFolderCount} 个文件夹
                          </span>
                        ) : null}
                      </div>

                      {isExpanded ? (
                        <div className={EXPANDED_BOX_CLASS}>
                          <ul className="m-0 list-none divide-y divide-ds-border-subtle p-0">
                            {visibleClusterBookmarks.map((bookmark) => (
                              <li
                                key={bookmark.id}
                                className="flex min-w-0 items-center justify-between gap-3 px-3 py-2 text-xs"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="truncate font-medium text-ds-text-primary">
                                    {bookmark.title}
                                  </div>
                                  <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-2 text-xs text-ds-text-muted">
                                    <span className="truncate">{bookmark.folderPath}</span>
                                    <span className="truncate font-mono">{bookmark.url}</span>
                                  </div>
                                </div>
                                <a
                                  href={bookmark.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex shrink-0 items-center gap-1 rounded-ds-xs px-1.5 py-1 text-xs text-ds-text-secondary transition-colors duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-none focus-visible:shadow-ds-focus"
                                  aria-label={`在新标签页打开 ${bookmark.title}`}
                                >
                                  <Icon name="ExternalLink" size={12} aria-hidden="true" />
                                  <span>打开</span>
                                </a>
                              </li>
                            ))}
                          </ul>
                          {remainingClusterBookmarkCount > 0 ? (
                            <div className="flex items-center justify-center px-3 py-2">
                              <Button
                                size="sm"
                                type="button"
                                variant="ghost"
                                onClick={() =>
                                  setExpandedVisibleCounts((previousCounts) => ({
                                    ...previousCounts,
                                    [cluster.domain]: expandedLimit + EXPANDED_CLUSTER_PAGE_SIZE
                                  }))
                                }
                              >
                                显示更多（剩余 {remainingClusterBookmarkCount} 条）
                              </Button>
                            </div>
                          ) : null}
                        </div>
                      ) : null}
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
        </section>
      )}
    </div>
  )
}
