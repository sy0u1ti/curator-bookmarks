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
import { getBookmarkTree } from '../../shared/bookmarks-api.js'
import {
  collectComparableFolderOptions,
  compareBookmarkFolders,
  dedupeSharedBookmarksInB,
  hasUndoableFolderCompareChanges,
  mergeUniqueFromBIntoA,
  undoFolderCompareOperation,
  type ComparableFolderOption,
  type FolderCompareEntry,
  type FolderCompareMergeMode,
  type FolderCompareResult,
  type FolderCompareSharedExactPair,
  type FolderCompareSharedTitleDiffPair,
  type FolderCompareUndoSnapshot
} from '../../shared/folder-compare.js'
import { displayUrl } from '../../shared/text.js'
import { isSafeHttpUrl } from '../../shared/url-bulk-replace.js'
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
import { Select, type SelectOption } from '../../ui/base/Select'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { SwitchControl } from '../../ui/base/Switch'
import { ToggleGroup, type ToggleGroupItem } from '../../ui/base/ToggleGroup'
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
import {
  OPTIONS_MODAL_ACTIONS_CLASS,
  OPTIONS_MODAL_BACKDROP_CLASS,
  OPTIONS_MODAL_BUTTON_CLASS,
  OPTIONS_MODAL_COPY_CLASS,
  OPTIONS_MODAL_PANEL_CLASS,
  OPTIONS_MODAL_TITLE_CLASS
} from './options-modal-classes.js'

export interface FolderComparePanelProps {
  active?: boolean
}

type StatusTone = 'neutral' | 'success' | 'warning' | 'error'
type BusyAction = 'idle' | 'merging' | 'deduping' | 'undoing'
type CompareFilterBucket = 'all-diff' | 'only-b' | 'only-a' | 'shared-exact' | 'title-diff'

type CompareDisplayItem =
  | {
      kind: 'only-b'
      key: string
      entry: FolderCompareEntry
      selectableIds: string[]
      searchText: string
    }
  | {
      kind: 'only-a'
      key: string
      entry: FolderCompareEntry
      selectableIds: string[]
      searchText: string
    }
  | {
      kind: 'shared-exact'
      key: string
      pair: FolderCompareSharedExactPair
      selectableIds: string[]
      searchText: string
    }
  | {
      kind: 'title-diff'
      key: string
      pair: FolderCompareSharedTitleDiffPair
      selectableIds: string[]
      searchText: string
    }

const ITEMS_PER_PAGE = 50
const MAX_FOLDER_INDENT_DEPTH = 4

const SELECTOR_GRID_CLASS =
  'grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-3 max-[760px]:grid-cols-1'
const FIELD_CLASS = 'grid min-w-0 gap-1.5'
const FIELD_LABEL_CLASS = 'text-xs font-medium leading-4 text-ds-text-secondary'
const TOOLBAR_FOOTER_CLASS =
  'mt-3.5 flex flex-wrap items-center justify-between gap-3 border-t border-ds-border-subtle pt-3.5'
const TOGGLE_ITEM_CLASS = 'inline-flex items-center gap-2 text-xs font-medium text-ds-text-primary'
const ACTION_PANEL_CLASS = `${OPTION_TOOL_PANEL_CLASS} grid gap-3.5`
const ACTION_ROW_CLASS = 'flex flex-wrap items-center justify-between gap-3'
const ACTION_GROUP_CLASS = 'flex min-w-0 flex-wrap items-center gap-2'
const TOGGLE_GROUP_CLASS = 'w-fit max-w-full flex-wrap border-ds-border-subtle bg-ds-page/60'
const TOGGLE_ITEM_BUTTON_CLASS =
  'inline-flex min-h-[30px] cursor-pointer items-center justify-center gap-1.5 px-2.5 py-0 text-xs font-medium leading-none data-[pressed]:bg-ds-active data-[pressed]:text-ds-text-primary hover:bg-ds-hover/60 hover:text-ds-text-primary'
const STATUS_CLASS =
  'm-0 text-xs leading-[1.5] text-ds-text-secondary [overflow-wrap:anywhere]'
const FILTER_BAR_CLASS =
  'grid gap-3 border-b border-ds-border-subtle bg-ds-page/45 px-5 py-3.5 max-[760px]:px-4'
const FILTER_SEARCH_ROW_CLASS =
  'flex flex-wrap items-center justify-between gap-3'
const TITLE_DIFF_BOX_CLASS =
  'mt-2 grid gap-1.5 rounded-ds-sm border border-ds-border-subtle bg-ds-page/60 px-3 py-2 text-xs'
const FOLDER_CHIP_CLASS =
  'inline-flex max-w-full items-center gap-1 rounded-ds-xs border border-ds-border-subtle bg-ds-page/60 px-2 py-0.5 text-xs text-ds-text-secondary'

const RESTING_STATUS_RESERVE = [
  '请先勾选当前筛选列表中的条目或点击「全选当前筛选」后再执行合入/清理；操作前自动备份并支持一键撤销。',
  '检测到父子目录重叠：递归对比已自动排除子目录子树。'
] as const

function buildFolderSelectOptions(
  folders: readonly ComparableFolderOption[],
  recursive: boolean
): SelectOption[] {
  return folders.map((folderOption) => {
    const indentPrefix =
      folderOption.depth > 0
        ? '\u2002'.repeat(Math.min(folderOption.depth, MAX_FOLDER_INDENT_DEPTH))
        : ''
    const bookmarkCount = recursive
      ? folderOption.subtreeBookmarkCount
      : folderOption.directBookmarkCount
    return {
      value: folderOption.folderId,
      label: `${indentPrefix}${folderOption.path} (${bookmarkCount} 条)`
    }
  })
}

function pickDefaultFolderPair(
  folders: readonly ComparableFolderOption[]
): { folderAId: string; folderBId: string } {
  if (folders.length === 0) {
    return { folderAId: '', folderBId: '' }
  }
  if (folders.length === 1) {
    return { folderAId: folders[0].folderId, folderBId: folders[0].folderId }
  }
  const foldersWithDirectBookmarks = folders.filter(
    (folderOption) => folderOption.directBookmarkCount > 0
  )
  if (foldersWithDirectBookmarks.length >= 2) {
    return {
      folderAId: foldersWithDirectBookmarks[0].folderId,
      folderBId: foldersWithDirectBookmarks[1].folderId
    }
  }
  const foldersWithBookmarks = folders.filter(
    (folderOption) => folderOption.subtreeBookmarkCount > 0
  )
  if (foldersWithBookmarks.length >= 2) {
    return {
      folderAId: foldersWithBookmarks[0].folderId,
      folderBId: foldersWithBookmarks[1].folderId
    }
  }
  return {
    folderAId: folders[0].folderId,
    folderBId: folders[1].folderId
  }
}

function buildDisplayItems(
  compareResult: FolderCompareResult,
  bucket: CompareFilterBucket
): CompareDisplayItem[] {
  const items: CompareDisplayItem[] = []

  const pushOnlyB = () => {
    for (const entry of compareResult.onlyInB) {
      items.push({
        kind: 'only-b',
        key: `only-b:${entry.id}`,
        entry,
        selectableIds: [entry.id],
        searchText: `${entry.title}\n${entry.url}\n${entry.domain}\n${entry.folderPath}`.toLowerCase()
      })
    }
  }

  const pushTitleDiff = () => {
    for (const pair of compareResult.sharedTitleDiff) {
      const pathSegments = [
        ...pair.entriesInA.map((entry) => entry.folderPath),
        ...pair.entriesInB.map((entry) => entry.folderPath)
      ].join('\n')
      items.push({
        kind: 'title-diff',
        key: `title-diff:${pair.duplicateKey}`,
        pair,
        selectableIds: pair.entriesInB.map((entry) => entry.id),
        searchText: `${pair.titleInA}\n${pair.titleInB}\n${pair.url}\n${pair.domain}\n${pathSegments}`.toLowerCase()
      })
    }
  }

  const pushOnlyA = () => {
    for (const entry of compareResult.onlyInA) {
      items.push({
        kind: 'only-a',
        key: `only-a:${entry.id}`,
        entry,
        selectableIds: [],
        searchText: `${entry.title}\n${entry.url}\n${entry.domain}\n${entry.folderPath}`.toLowerCase()
      })
    }
  }

  const pushSharedExact = () => {
    for (const pair of compareResult.sharedExact) {
      const pathSegments = [
        ...pair.entriesInA.map((entry) => entry.folderPath),
        ...pair.entriesInB.map((entry) => entry.folderPath)
      ].join('\n')
      items.push({
        kind: 'shared-exact',
        key: `shared-exact:${pair.duplicateKey}`,
        pair,
        selectableIds: pair.entriesInB.map((entry) => entry.id),
        searchText: `${pair.title}\n${pair.url}\n${pair.domain}\n${pathSegments}`.toLowerCase()
      })
    }
  }

  if (bucket === 'all-diff') {
    pushOnlyB()
    pushTitleDiff()
    pushOnlyA()
  } else if (bucket === 'only-b') {
    pushOnlyB()
  } else if (bucket === 'only-a') {
    pushOnlyA()
  } else if (bucket === 'shared-exact') {
    pushSharedExact()
  } else {
    pushTitleDiff()
  }

  return items
}

function formatAncestorOverlapNotice(compareResult: FolderCompareResult): string {
  if (!compareResult.summary.hasAncestorOverlap) {
    return ''
  }
  if (compareResult.ancestorRelation === 'a-contains-b') {
    return '检测到父子目录重叠（文件夹 B 位于文件夹 A 内部）：递归对比已自动排除 B 子树，避免同一条书签与自身重复对比。'
  }
  return '检测到父子目录重叠（文件夹 A 位于文件夹 B 内部）：递归对比已自动排除 A 子树，避免同一条书签重复自吞。'
}

export function FolderComparePanel({ active = true }: FolderComparePanelProps) {
  const [bookmarkTree, setBookmarkTree] = useState<chrome.bookmarks.BookmarkTreeNode[]>([])
  const [folderAId, setFolderAId] = useState<string>('')
  const [folderBId, setFolderBId] = useState<string>('')
  const [recursive, setRecursive] = useState<boolean>(false)
  const [activeBucket, setActiveBucket] = useState<CompareFilterBucket>('all-diff')
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [mergeMode, setMergeMode] = useState<FolderCompareMergeMode>('move')
  const [selectedOnlyBIds, setSelectedOnlyBIds] = useState<Set<string>>(() => new Set())
  const [selectedSharedBIds, setSelectedSharedBIds] = useState<Set<string>>(() => new Set())
  const [currentPage, setCurrentPage] = useState<number>(1)
  const [loading, setLoading] = useState<boolean>(active)
  const [hasLoadedOnce, setHasLoadedOnce] = useState<boolean>(false)
  const [loadError, setLoadError] = useState<string>('')
  const [busyAction, setBusyAction] = useState<BusyAction>('idle')
  const [statusMessage, setStatusMessage] = useState<string>('')
  const [statusTone, setStatusTone] = useState<StatusTone>('neutral')
  const [undoSnapshot, setUndoSnapshot] = useState<FolderCompareUndoSnapshot | null>(null)
  const [dedupeConfirmOpen, setDedupeConfirmOpen] = useState<boolean>(false)

  const searchInputId = useId()
  const deferredSearchQuery = useDeferredValue(searchQuery)
  const cancelDedupeRef = useRef<HTMLButtonElement | null>(null)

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

  const folderOptions = useMemo(
    () => collectComparableFolderOptions(bookmarkTree),
    [bookmarkTree]
  )

  const defaultPair = useMemo(() => pickDefaultFolderPair(folderOptions), [folderOptions])

  const effectiveFolderAId = useMemo(() => {
    if (folderAId && folderOptions.some((option) => option.folderId === folderAId)) {
      return folderAId
    }
    return defaultPair.folderAId
  }, [defaultPair.folderAId, folderAId, folderOptions])

  const effectiveFolderBId = useMemo(() => {
    if (folderBId && folderOptions.some((option) => option.folderId === folderBId)) {
      return folderBId
    }
    if (defaultPair.folderBId && defaultPair.folderBId !== effectiveFolderAId) {
      return defaultPair.folderBId
    }
    const alternativeFolder = folderOptions.find(
      (option) => option.folderId !== effectiveFolderAId
    )
    return alternativeFolder ? alternativeFolder.folderId : defaultPair.folderBId
  }, [defaultPair.folderBId, effectiveFolderAId, folderBId, folderOptions])

  const folderSelectOptions = useMemo(
    () => buildFolderSelectOptions(folderOptions, recursive),
    [folderOptions, recursive]
  )

  const compareResult = useMemo<FolderCompareResult>(
    () => compareBookmarkFolders(bookmarkTree, effectiveFolderAId, effectiveFolderBId, { recursive }),
    [bookmarkTree, effectiveFolderAId, effectiveFolderBId, recursive]
  )

  const allSharedBEntries = useMemo<FolderCompareEntry[]>(() => {
    const entries: FolderCompareEntry[] = []
    for (const pair of compareResult.sharedExact) {
      entries.push(...pair.entriesInB)
    }
    for (const pair of compareResult.sharedTitleDiff) {
      entries.push(...pair.entriesInB)
    }
    return entries
  }, [compareResult.sharedExact, compareResult.sharedTitleDiff])

  const availableOnlyBIdSet = useMemo(
    () => new Set(compareResult.onlyInB.map((entry) => entry.id)),
    [compareResult.onlyInB]
  )

  const availableSharedBIdSet = useMemo(
    () => new Set(allSharedBEntries.map((entry) => entry.id)),
    [allSharedBEntries]
  )

  const effectiveSelectedOnlyBIds = useMemo(() => {
    const nextIds = new Set<string>()
    for (const selectedId of selectedOnlyBIds) {
      if (availableOnlyBIdSet.has(selectedId)) {
        nextIds.add(selectedId)
      }
    }
    return nextIds
  }, [availableOnlyBIdSet, selectedOnlyBIds])

  const effectiveSelectedSharedBIds = useMemo(() => {
    const nextIds = new Set<string>()
    for (const selectedId of selectedSharedBIds) {
      if (availableSharedBIdSet.has(selectedId)) {
        nextIds.add(selectedId)
      }
    }
    return nextIds
  }, [availableSharedBIdSet, selectedSharedBIds])

  const rawBucketItems = useMemo(
    () => buildDisplayItems(compareResult, activeBucket),
    [activeBucket, compareResult]
  )

  const normalizedSearchQuery = deferredSearchQuery.trim().toLowerCase()

  const filteredItems = useMemo(() => {
    if (!normalizedSearchQuery) {
      return rawBucketItems
    }
    return rawBucketItems.filter((item) => item.searchText.includes(normalizedSearchQuery))
  }, [normalizedSearchQuery, rawBucketItems])

  const visibleOnlyBEntries = useMemo(() => {
    const entries: FolderCompareEntry[] = []
    for (const item of filteredItems) {
      if (item.kind === 'only-b') {
        entries.push(item.entry)
      }
    }
    return entries
  }, [filteredItems])

  const visibleSharedExactBEntries = useMemo(() => {
    const entries: FolderCompareEntry[] = []
    for (const item of filteredItems) {
      if (item.kind === 'shared-exact') {
        entries.push(...item.pair.entriesInB)
      }
    }
    return entries
  }, [filteredItems])

  const visibleTitleDiffBEntries = useMemo(() => {
    const entries: FolderCompareEntry[] = []
    for (const item of filteredItems) {
      if (item.kind === 'title-diff') {
        entries.push(...item.pair.entriesInB)
      }
    }
    return entries
  }, [filteredItems])

  const visibleSharedBEntries = useMemo(
    () => [...visibleSharedExactBEntries, ...visibleTitleDiffBEntries],
    [visibleSharedExactBEntries, visibleTitleDiffBEntries]
  )

  const visibleOnlyBIdSet = useMemo(
    () => new Set(visibleOnlyBEntries.map((entry) => entry.id)),
    [visibleOnlyBEntries]
  )

  const visibleSharedBIdSet = useMemo(
    () => new Set(visibleSharedBEntries.map((entry) => entry.id)),
    [visibleSharedBEntries]
  )

  const visibleTitleDiffBIdSet = useMemo(
    () => new Set(visibleTitleDiffBEntries.map((entry) => entry.id)),
    [visibleTitleDiffBEntries]
  )

  const visibleSelectedOnlyBIds = useMemo(() => {
    const nextIds = new Set<string>()
    for (const selectedId of effectiveSelectedOnlyBIds) {
      if (visibleOnlyBIdSet.has(selectedId)) {
        nextIds.add(selectedId)
      }
    }
    return nextIds
  }, [effectiveSelectedOnlyBIds, visibleOnlyBIdSet])

  const visibleSelectedSharedBIds = useMemo(() => {
    const nextIds = new Set<string>()
    for (const selectedId of effectiveSelectedSharedBIds) {
      if (visibleSharedBIdSet.has(selectedId)) {
        nextIds.add(selectedId)
      }
    }
    return nextIds
  }, [effectiveSelectedSharedBIds, visibleSharedBIdSet])

  const targetMergeEntries = useMemo(
    () => visibleOnlyBEntries.filter((entry) => visibleSelectedOnlyBIds.has(entry.id)),
    [visibleOnlyBEntries, visibleSelectedOnlyBIds]
  )

  const targetDedupeEntries = useMemo(
    () => visibleSharedBEntries.filter((entry) => visibleSelectedSharedBIds.has(entry.id)),
    [visibleSharedBEntries, visibleSelectedSharedBIds]
  )

  const targetDedupeTitleDiffCount = useMemo(
    () => targetDedupeEntries.filter((entry) => visibleTitleDiffBIdSet.has(entry.id)).length,
    [targetDedupeEntries, visibleTitleDiffBIdSet]
  )

  useEffect(() => {
    setCurrentPage(1)
  }, [activeBucket, effectiveFolderAId, effectiveFolderBId, normalizedSearchQuery, recursive])

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / ITEMS_PER_PAGE))
  const safePage = Math.min(currentPage, totalPages)
  const pageStartIndex = (safePage - 1) * ITEMS_PER_PAGE
  const pageItems = useMemo(
    () => filteredItems.slice(pageStartIndex, pageStartIndex + ITEMS_PER_PAGE),
    [filteredItems, pageStartIndex]
  )

  const selectablePageItems = useMemo(
    () => pageItems.filter((item) => item.selectableIds.length > 0),
    [pageItems]
  )

  const selectableFilteredItems = useMemo(
    () => filteredItems.filter((item) => item.selectableIds.length > 0),
    [filteredItems]
  )

  const selectableFilteredEntryCount =
    visibleOnlyBEntries.length + visibleSharedBEntries.length

  const isItemSelected = useCallback(
    (item: CompareDisplayItem): boolean => {
      if (item.selectableIds.length === 0) {
        return false
      }
      const targetSet =
        item.kind === 'only-b' ? effectiveSelectedOnlyBIds : effectiveSelectedSharedBIds
      return item.selectableIds.every((bookmarkId) => targetSet.has(bookmarkId))
    },
    [effectiveSelectedOnlyBIds, effectiveSelectedSharedBIds]
  )

  const allSelectablePageItemsChecked =
    selectablePageItems.length > 0 &&
    selectablePageItems.every((item) => isItemSelected(item))

  const allSelectableFilteredChecked =
    selectableFilteredItems.length > 0 &&
    selectableFilteredItems.every((item) => isItemSelected(item))

  const totalSelectedCount =
    visibleSelectedOnlyBIds.size + visibleSelectedSharedBIds.size

  const isBusy = loading || busyAction !== 'idle'
  const hasUndoSnapshot = hasUndoableFolderCompareChanges(undoSnapshot)
  const ancestorOverlapNotice = formatAncestorOverlapNotice(compareResult)
  const hasComparablePair =
    Boolean(compareResult.folderA && compareResult.folderB) && !compareResult.isSameFolder

  const allDiffCount =
    compareResult.summary.onlyInBCount +
    compareResult.summary.onlyInACount +
    compareResult.summary.sharedTitleDiffCount

  const bucketTabs: ReadonlyArray<{
    bucket: CompareFilterBucket
    label: string
    count: number
  }> = [
    { bucket: 'all-diff', label: '全部差异', count: allDiffCount },
    { bucket: 'only-b', label: '仅在 B（可合入 A）', count: compareResult.summary.onlyInBCount },
    { bucket: 'only-a', label: '仅在 A', count: compareResult.summary.onlyInACount },
    { bucket: 'shared-exact', label: '两边共有', count: compareResult.summary.sharedExactCount },
    { bucket: 'title-diff', label: '标题冲突', count: compareResult.summary.sharedTitleDiffCount }
  ]

  const mergeModeToggleItems = useMemo<ToggleGroupItem[]>(
    () => [
      {
        value: 'move',
        label: (
          <>
            <Icon name="Move" size={13} aria-hidden="true" />
            <span>移动到 A</span>
          </>
        )
      },
      {
        value: 'copy',
        label: (
          <>
            <Icon name="Copy" size={13} aria-hidden="true" />
            <span>复制到 A</span>
          </>
        )
      }
    ],
    []
  )

  const bucketToggleItems = useMemo<ToggleGroupItem[]>(
    () =>
      bucketTabs.map((tab) => ({
        value: tab.bucket,
        label: (
          <>
            <span>{tab.label}</span>
            <span className="font-mono text-xs opacity-80 tabular-nums">{tab.count}</span>
          </>
        )
      })),
    [bucketTabs]
  )

  const handleSwapFolders = () => {
    if (isBusy) {
      return
    }
    setFolderAId(effectiveFolderBId)
    setFolderBId(effectiveFolderAId)
    setSelectedOnlyBIds(new Set())
    setSelectedSharedBIds(new Set())
  }

  const handleRescan = async () => {
    if (mutatingRef.current || isBusy) {
      return
    }
    await loadBookmarkTree({ preserveStatus: false })
  }

  const handleToggleItemSelection = (item: CompareDisplayItem, checked: boolean) => {
    if (item.selectableIds.length === 0) {
      return
    }
    if (item.kind === 'only-b') {
      setSelectedOnlyBIds((previousIds) => {
        const nextIds = new Set(previousIds)
        for (const bookmarkId of item.selectableIds) {
          if (checked) {
            nextIds.add(bookmarkId)
          } else {
            nextIds.delete(bookmarkId)
          }
        }
        return nextIds
      })
      return
    }
    setSelectedSharedBIds((previousIds) => {
      const nextIds = new Set(previousIds)
      for (const bookmarkId of item.selectableIds) {
        if (checked) {
          nextIds.add(bookmarkId)
        } else {
          nextIds.delete(bookmarkId)
        }
      }
      return nextIds
    })
  }

  const handleToggleSelectPage = (checked: boolean) => {
    const pageOnlyBIds: string[] = []
    const pageSharedBIds: string[] = []
    for (const item of selectablePageItems) {
      if (item.kind === 'only-b') {
        pageOnlyBIds.push(...item.selectableIds)
      } else {
        pageSharedBIds.push(...item.selectableIds)
      }
    }

    if (pageOnlyBIds.length > 0) {
      setSelectedOnlyBIds((previousIds) => {
        const nextIds = new Set(previousIds)
        for (const bookmarkId of pageOnlyBIds) {
          if (checked) {
            nextIds.add(bookmarkId)
          } else {
            nextIds.delete(bookmarkId)
          }
        }
        return nextIds
      })
    }

    if (pageSharedBIds.length > 0) {
      setSelectedSharedBIds((previousIds) => {
        const nextIds = new Set(previousIds)
        for (const bookmarkId of pageSharedBIds) {
          if (checked) {
            nextIds.add(bookmarkId)
          } else {
            nextIds.delete(bookmarkId)
          }
        }
        return nextIds
      })
    }
  }

  const handleClearSelection = () => {
    setSelectedOnlyBIds(new Set())
    setSelectedSharedBIds(new Set())
  }

  const handleSelectAllFiltered = () => {
    if (selectableFilteredItems.length === 0) {
      return
    }

    const filteredOnlyBIds = visibleOnlyBEntries.map((entry) => entry.id)
    const filteredSharedBIds = visibleSharedBEntries.map((entry) => entry.id)

    if (filteredOnlyBIds.length > 0) {
      setSelectedOnlyBIds((previousIds) => {
        const nextIds = new Set(previousIds)
        for (const bookmarkId of filteredOnlyBIds) {
          nextIds.add(bookmarkId)
        }
        return nextIds
      })
    }

    if (filteredSharedBIds.length > 0) {
      setSelectedSharedBIds((previousIds) => {
        const nextIds = new Set(previousIds)
        for (const bookmarkId of filteredSharedBIds) {
          nextIds.add(bookmarkId)
        }
        return nextIds
      })
    }
  }

  const handleMergeUniqueFromB = async () => {
    if (
      mutatingRef.current ||
      isBusy ||
      !hasComparablePair ||
      !compareResult.folderA ||
      !compareResult.folderB ||
      targetMergeEntries.length === 0
    ) {
      return
    }

    const folderA = compareResult.folderA
    const folderB = compareResult.folderB
    const entriesToMerge = targetMergeEntries.slice()
    const actionVerb = mergeMode === 'move' ? '移动' : '复制'

    mutatingRef.current = true
    setBusyAction('merging')
    setStatusMessage(
      `正在创建自动备份并将 ${entriesToMerge.length} 条 B 独有书签${actionVerb}到「${folderA.title}」…`
    )
    setStatusTone('neutral')

    try {
      await createAutoBackupBeforeDangerousOperation({
        kind: 'folder-cleanup-merge',
        source: 'options',
        reason: `文件夹对比合并（${actionVerb}）：${folderB.path} -> ${folderA.path}（${entriesToMerge.length} 条）`,
        targetFolderIds: [folderA.folderId, folderB.folderId],
        targetBookmarkIds: entriesToMerge.map((entry) => entry.id),
        estimatedChangeCount: entriesToMerge.length
      })

      const mergeResult = await withSuppressedAutoBookmarkMutations(
        () =>
          mergeUniqueFromBIntoA(
            {
              targetFolderAId: folderA.folderId,
              targetFolderAPath: folderA.path,
              sourceFolderBId: folderB.folderId,
              sourceFolderBPath: folderB.path,
              entriesFromB: entriesToMerge,
              mode: mergeMode
            },
            { suppressAutoMutations: false }
          ),
        { reason: 'folder-compare-merge' }
      )

      if (!mountedRef.current) {
        return
      }

      if (mergeResult.undoSnapshot) {
        setUndoSnapshot(mergeResult.undoSnapshot)
      }
      setSelectedOnlyBIds(new Set())

      const completedCount =
        mergeMode === 'move' ? mergeResult.movedCount : mergeResult.copiedCount
      const parts: string[] = []
      if (completedCount > 0) {
        parts.push(`已${actionVerb} ${completedCount} 条 B 独有书签到「${folderA.title}」`)
      }
      if (mergeMode === 'copy' && mergeResult.copiedMetadataCount > 0) {
        parts.push(`同步 ${mergeResult.copiedMetadataCount} 条标签/备注`)
      }
      if (mergeResult.skippedCount > 0) {
        parts.push(`跳过 ${mergeResult.skippedCount} 条已变化项`)
      }
      if (mergeResult.failedCount > 0) {
        parts.push(`${mergeResult.failedCount} 条处理失败`)
      }

      if (mergeResult.failedCount > 0) {
        setStatusMessage(`${parts.join('，')}。`)
        setStatusTone(completedCount > 0 ? 'warning' : 'error')
      } else if (completedCount === 0) {
        setStatusMessage('选中的 B 独有书签已发生变更或已在目标目录中，未执行写入。')
        setStatusTone('neutral')
      } else {
        setStatusMessage(`${parts.join('，')}，已自动备份并支持一键撤销。`)
        setStatusTone('success')
      }
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(
        error instanceof Error ? error.message : '合入 B 独有书签失败，请稍后重试。'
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

  const handleDedupeSharedInB = async () => {
    if (
      mutatingRef.current ||
      isBusy ||
      !hasComparablePair ||
      !compareResult.folderA ||
      !compareResult.folderB ||
      targetDedupeEntries.length === 0
    ) {
      return
    }

    const folderA = compareResult.folderA
    const folderB = compareResult.folderB
    const entriesToDedupe = targetDedupeEntries.slice()

    mutatingRef.current = true
    setBusyAction('deduping')
    setStatusMessage(
      `正在创建自动备份并将 ${entriesToDedupe.length} 条 B 中重复书签移入回收站…`
    )
    setStatusTone('neutral')

    try {
      await createAutoBackupBeforeDangerousOperation({
        kind: 'duplicate-cleanup',
        source: 'options',
        reason: `文件夹对比去重：清理「${folderB.path}」中与「${folderA.path}」重复的 ${entriesToDedupe.length} 条书签`,
        targetFolderIds: [folderB.folderId],
        targetBookmarkIds: entriesToDedupe.map((entry) => entry.id),
        estimatedChangeCount: entriesToDedupe.length
      })

      const selectedDuplicateKeys = new Set(entriesToDedupe.map((entry) => entry.duplicateKey))
      const keepEntriesInA: FolderCompareEntry[] = [
        ...compareResult.sharedExact.flatMap((pair) =>
          selectedDuplicateKeys.has(pair.duplicateKey) ? pair.entriesInA : []
        ),
        ...compareResult.sharedTitleDiff.flatMap((pair) =>
          selectedDuplicateKeys.has(pair.duplicateKey) ? pair.entriesInA : []
        )
      ]

      const dedupeResult = await withSuppressedAutoBookmarkMutations(
        () =>
          dedupeSharedBookmarksInB(
            {
              targetFolderAId: folderA.folderId,
              targetFolderAPath: folderA.path,
              sourceFolderBId: folderB.folderId,
              sourceFolderBPath: folderB.path,
              entriesInB: entriesToDedupe,
              keepEntriesInA,
              recycleSource: '文件夹对比去重'
            },
            { suppressAutoMutations: false }
          ),
        { reason: 'folder-compare-dedupe' }
      )

      if (!mountedRef.current) {
        return
      }

      if (dedupeResult.metadataMergeError) {
        setStatusMessage(`合并保留书签元数据失败，已中止删除：${dedupeResult.metadataMergeError}`)
        setStatusTone('error')
        return
      }

      if (dedupeResult.undoSnapshot) {
        setUndoSnapshot(dedupeResult.undoSnapshot)
      }
      setSelectedSharedBIds(new Set())

      const parts: string[] = []
      if (dedupeResult.dedupedCount > 0) {
        parts.push(`已将 ${dedupeResult.dedupedCount} 条 B 中重复书签移入回收站`)
      }
      if (dedupeResult.skippedCount > 0) {
        parts.push(`跳过 ${dedupeResult.skippedCount} 条已变化项`)
      }
      if (dedupeResult.failedCount > 0) {
        parts.push(`${dedupeResult.failedCount} 条清理失败`)
      }
      const mergeNoticeSuffix = dedupeResult.metadataMergeNotice ? ' ' + dedupeResult.metadataMergeNotice : ''

      if (dedupeResult.failedCount > 0) {
        setStatusMessage(`${parts.join('，')}。${mergeNoticeSuffix}`)
        setStatusTone(dedupeResult.dedupedCount > 0 ? 'warning' : 'error')
      } else if (dedupeResult.dedupedCount === 0) {
        setStatusMessage('选中的重复书签已在外部变化或移除，无需清理。')
        setStatusTone('neutral')
      } else {
        setStatusMessage(`${parts.join('，')}，已自动备份并支持一键撤销。${mergeNoticeSuffix}`)
        setStatusTone('success')
      }
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(
        error instanceof Error ? error.message : '清理 B 中重复书签失败，请稍后重试。'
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

  const handleUndoLastOperation = async () => {
    if (mutatingRef.current || isBusy || !undoSnapshot || !hasUndoSnapshot) {
      return
    }

    const snapshotToUndo = undoSnapshot
    mutatingRef.current = true
    setBusyAction('undoing')
    setStatusMessage('正在撤销上次对比操作并还原书签状态…')
    setStatusTone('neutral')

    try {
      const undoResult = await withSuppressedAutoBookmarkMutations(
        () => undoFolderCompareOperation(snapshotToUndo, { suppressAutoMutations: false }),
        { reason: 'folder-compare-undo' }
      )

      if (!mountedRef.current) {
        return
      }

      setUndoSnapshot(undoResult.remainingSnapshot)

      const parts: string[] = []
      if (undoResult.restoredMovedCount > 0) {
        parts.push(`已还原 ${undoResult.restoredMovedCount} 条移动书签`)
      }
      if (undoResult.removedCopiedCount > 0) {
        parts.push(`已删除 ${undoResult.removedCopiedCount} 条复制副本`)
      }
      if (undoResult.restoredDedupedCount > 0) {
        parts.push(`已从回收站恢复 ${undoResult.restoredDedupedCount} 条去重书签`)
      }
      if (undoResult.skippedCount > 0) {
        parts.push(`跳过 ${undoResult.skippedCount} 条已变更项`)
      }
      if (undoResult.failedCount > 0) {
        parts.push(`${undoResult.failedCount} 条撤销失败`)
      }
      if (undoResult.metadataRollbackError) {
        parts.push(`保留书签元数据回滚失败：${undoResult.metadataRollbackError}`)
      }

      if (undoResult.failedCount > 0 || undoResult.metadataRollbackError) {
        setStatusMessage(`${parts.join('，')}。`)
        setStatusTone(undoResult.restoredCount > 0 ? 'warning' : 'error')
      } else if (undoResult.restoredCount === 0) {
        setStatusMessage('上次操作涉及的书签已在外部变化或恢复，无需重复撤销。')
        setStatusTone('neutral')
      } else {
        setStatusMessage(`${parts.join('，')}。`)
        setStatusTone('success')
      }
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(
        error instanceof Error ? error.message : '撤销上次对比操作失败，请稍后重试。'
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

  const displayedStatusText =
    statusMessage || ancestorOverlapNotice || RESTING_STATUS_RESERVE[0]
  const displayedStatusTone: StatusTone = statusMessage
    ? statusTone
    : ancestorOverlapNotice
      ? 'warning'
      : 'neutral'

  const mergeButtonLabel =
    busyAction === 'merging'
      ? mergeMode === 'move'
        ? '正在移动合入…'
        : '正在复制合入…'
      : `合入 B 独有到 A (${targetMergeEntries.length})`

  const dedupeButtonLabel =
    busyAction === 'deduping'
      ? '正在清理重复…'
      : `清理 B 中重复项 (${targetDedupeEntries.length})`

  const rangeStart = filteredItems.length === 0 ? 0 : pageStartIndex + 1
  const rangeEnd = Math.min(filteredItems.length, pageStartIndex + pageItems.length)

  return (
    <div className="min-w-0">
      <section className={OPTION_TOOL_PANEL_CLASS} aria-label="文件夹对比目录选择">
        <div className={SELECTOR_GRID_CLASS}>
          <div className={FIELD_CLASS}>
            <span className={FIELD_LABEL_CLASS}>文件夹 A（保留基准）</span>
            <Select
              ariaLabel="选择文件夹 A（保留基准）"
              disabled={isBusy || folderSelectOptions.length === 0}
              options={folderSelectOptions}
              placeholder="选择保留基准文件夹"
              value={effectiveFolderAId}
              triggerClassName="w-full"
              onValueChange={(nextValue) => {
                setFolderAId(nextValue || '')
                setSelectedOnlyBIds(new Set())
                setSelectedSharedBIds(new Set())
              }}
            />
          </div>

          <Button
            size="icon"
            type="button"
            variant="secondary"
            disabled={isBusy || folderOptions.length < 2}
            aria-label="互换文件夹 A 与 B"
            title="互换文件夹 A 与 B"
            className="max-[760px]:justify-self-start"
            onClick={handleSwapFolders}
          >
            <Icon name="ArrowLeftRight" size={15} aria-hidden="true" />
          </Button>

          <div className={FIELD_CLASS}>
            <span className={FIELD_LABEL_CLASS}>文件夹 B（对比目录）</span>
            <Select
              ariaLabel="选择文件夹 B（对比目录）"
              disabled={isBusy || folderSelectOptions.length === 0}
              options={folderSelectOptions}
              placeholder="选择对比文件夹"
              value={effectiveFolderBId}
              triggerClassName="w-full"
              onValueChange={(nextValue) => {
                setFolderBId(nextValue || '')
                setSelectedOnlyBIds(new Set())
                setSelectedSharedBIds(new Set())
              }}
            />
          </div>
        </div>

        <div className={TOOLBAR_FOOTER_CLASS}>
          <div className="flex flex-wrap items-center gap-3">
            <label className={TOGGLE_ITEM_CLASS}>
              <SwitchControl
                checked={recursive}
                disabled={isBusy}
                aria-label="包含子文件夹"
                onCheckedChange={(checked) => {
                  setRecursive(Boolean(checked))
                  setSelectedOnlyBIds(new Set())
                  setSelectedSharedBIds(new Set())
                }}
              />
              <span>包含子文件夹</span>
            </label>

            {compareResult.summary.hasAncestorOverlap ? (
              <Badge tone="warning">
                <Icon name="AlertTriangle" size={12} className="mr-1 shrink-0" aria-hidden="true" />
                <span>父子目录重叠 · 已自动排除子目录子树</span>
              </Badge>
            ) : null}
          </div>

          <Button
            size="sm"
            type="button"
            variant="secondary"
            disabled={isBusy}
            onClick={() => void handleRescan()}
          >
            <Icon name="RefreshCw" size={14} aria-hidden="true" />
            <StableLabel text={loading ? '扫描中…' : '重新扫描'} reserve={['扫描中…', '重新扫描']} />
          </Button>
        </div>
      </section>

      <section className={ACTION_PANEL_CLASS} aria-label="智能合并与去重操作">
        <div className={ACTION_ROW_CLASS}>
          <div className={ACTION_GROUP_CLASS}>
            <span className={FIELD_LABEL_CLASS}>合并模式</span>
            <ToggleGroup
              aria-label="合并模式"
              value={mergeMode}
              items={mergeModeToggleItems}
              disabled={isBusy}
              className={TOGGLE_GROUP_CLASS}
              itemClassName={TOGGLE_ITEM_BUTTON_CLASS}
              onValueChange={(nextValues) => {
                const nextMode = nextValues[0]
                if (nextMode === 'move' || nextMode === 'copy') {
                  setMergeMode(nextMode)
                }
              }}
            />
          </div>

          <div className={ACTION_GROUP_CLASS}>
            <Button
              size="sm"
              type="button"
              variant="primary"
              disabled={isBusy || !hasComparablePair || targetMergeEntries.length === 0}
              onClick={() => void handleMergeUniqueFromB()}
            >
              <Icon name={mergeMode === 'move' ? 'Move' : 'Copy'} size={14} aria-hidden="true" />
              <span className="tabular-nums">{mergeButtonLabel}</span>
            </Button>

            <Button
              size="sm"
              type="button"
              variant="danger"
              disabled={isBusy || !hasComparablePair || targetDedupeEntries.length === 0}
              onClick={() => setDedupeConfirmOpen(true)}
            >
              <Icon name="Trash2" size={14} aria-hidden="true" />
              <span className="tabular-nums">{dedupeButtonLabel}</span>
            </Button>

            <Button
              size="sm"
              type="button"
              variant="secondary"
              disabled={isBusy || !hasUndoSnapshot}
              onClick={() => void handleUndoLastOperation()}
            >
              <Icon name="RotateCcw" size={14} aria-hidden="true" />
              <StableLabel text={busyAction === 'undoing' ? '正在撤销…' : '撤销上次操作'} reserve={['正在撤销…', '撤销上次操作']} />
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

      <section className={OPTION_LIST_SECTION_CLASS} aria-label="文件夹对比明细">
        <div className={FILTER_BAR_CLASS}>
          <ToggleGroup
            aria-label="对比结果分桶筛选"
            value={activeBucket}
            items={bucketToggleItems}
            disabled={isBusy}
            className={TOGGLE_GROUP_CLASS}
            itemClassName={TOGGLE_ITEM_BUTTON_CLASS}
            onValueChange={(nextValues) => {
              const nextBucket = nextValues[0]
              if (
                nextBucket === 'all-diff' ||
                nextBucket === 'only-b' ||
                nextBucket === 'only-a' ||
                nextBucket === 'shared-exact' ||
                nextBucket === 'title-diff'
              ) {
                setActiveBucket(nextBucket)
              }
            }}
          />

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
                placeholder="搜索标题、网址、域名或子目录路径…"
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

            <div className="flex min-h-8 flex-1 flex-wrap items-center justify-end gap-2 text-xs text-ds-text-secondary">
              {selectablePageItems.length > 0 ? (
                <div className="inline-flex h-8 items-center gap-2">
                  <CheckboxControl
                    checked={allSelectablePageItemsChecked}
                    disabled={isBusy}
                    unstyled
                    className={OPTION_RESULT_CHECKBOX_CLASS}
                    aria-label="全选当前页可操作书签"
                    onCheckedChange={(checked) => handleToggleSelectPage(Boolean(checked))}
                  />
                  <span aria-hidden="true">全选本页可操作项</span>
                </div>
              ) : null}

              {selectableFilteredEntryCount > 0 ? (
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  className="tabular-nums"
                  disabled={isBusy || allSelectableFilteredChecked}
                  onClick={handleSelectAllFiltered}
                >
                  {allSelectableFilteredChecked
                    ? `已全选当前筛选 (${selectableFilteredEntryCount})`
                    : `全选当前筛选 (${selectableFilteredEntryCount})`}
                </Button>
              ) : null}

              {totalSelectedCount > 0 ? (
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  className="tabular-nums"
                  disabled={isBusy}
                  onClick={handleClearSelection}
                >
                  清空已选 ({totalSelectedCount})
                </Button>
              ) : null}

              <span className="inline-flex h-8 min-w-[13ch] items-center justify-end tabular-nums text-ds-text-muted">
                {filteredItems.length > 0
                  ? `显示 ${rangeStart}-${rangeEnd} / 共 ${filteredItems.length} 项`
                  : '共 0 项'}
              </span>
            </div>
          </div>
        </div>

        {!hasLoadedOnce && loading ? (
          <div className="px-5 py-8 text-center text-xs text-ds-text-secondary">
            正在扫描书签目录结构…
          </div>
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
        ) : folderOptions.length < 2 ? (
          <div className="p-5">
            <OptionEmptyState
              embedded
              title="至少需要两个文件夹才能对比"
              description="当前书签库中可用文件夹不足两个，请先创建或整理目录后再进行对比。"
            />
          </div>
        ) : compareResult.isSameFolder ? (
          <div className="p-5">
            <OptionEmptyState
              embedded
              align="center"
              className="py-6"
              title="文件夹 A 与文件夹 B 相同"
              description="请选择两个不同的目录进行对比；你可以修改上方下拉选择或先整理目录结构。"
            />
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="p-5">
            <OptionEmptyState
              embedded
              align="center"
              className="py-6"
              title={
                normalizedSearchQuery
                  ? '没有匹配当前关键词的对比项'
                  : activeBucket === 'all-diff'
                    ? '两个文件夹没有差异项'
                    : '当前分类下没有书签'
              }
              description={
                normalizedSearchQuery
                  ? '可以清空搜索关键词或切换到其他分桶查看完整对比结果。'
                  : activeBucket === 'all-diff'
                    ? `「${compareResult.folderA?.title || 'A'}」与「${compareResult.folderB?.title || 'B'}」的链接和标题完全一致。`
                    : '切换到其他分类标签即可查看其余对比结果。'
              }
              actions={
                normalizedSearchQuery
                  ? [
                      {
                        label: '清空搜索',
                        variant: 'secondary',
                        onClick: () => setSearchQuery('')
                      }
                    ]
                  : undefined
              }
            />
          </div>
        ) : (
          <>
            <div className={OPTION_LIST_HEADER_CLASS}>
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-ds-text-secondary">
                <Icon name="Layers" size={14} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
                <span className="truncate font-medium text-ds-text-primary">
                  {compareResult.folderA?.path}
                </span>
                <span className="text-ds-text-muted">对比</span>
                <span className="truncate font-medium text-ds-text-primary">
                  {compareResult.folderB?.path}
                </span>
              </div>
              <Badge tone="neutral" className="tabular-nums">
                {recursive ? '含子文件夹' : '仅当前目录'}
              </Badge>
            </div>

            <ul className="m-0 list-none divide-y divide-ds-border-subtle p-0">
              {pageItems.map((item) => {
                const checked = isItemSelected(item)

                if (item.kind === 'only-b' || item.kind === 'only-a') {
                  const entry = item.entry
                  const isOnlyB = item.kind === 'only-b'
                  return (
                    <li key={item.key} className={OPTION_LIST_ROW_CLASS}>
                      <div className="flex min-w-0 items-start gap-3">
                        <div className="mt-0.5 flex size-[15px] shrink-0 items-center justify-center">
                          {isOnlyB ? (
                            <CheckboxControl
                              checked={checked}
                              disabled={isBusy}
                              unstyled
                              className={OPTION_RESULT_CHECKBOX_CLASS}
                              aria-label={`选择 B 独有书签 ${entry.title}`}
                              onCheckedChange={(nextChecked) =>
                                handleToggleItemSelection(item, Boolean(nextChecked))
                              }
                            />
                          ) : (
                            <Icon
                              name="Bookmark"
                              size={13}
                              className="text-ds-text-muted"
                              aria-hidden="true"
                            />
                          )}
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                              <Badge tone={isOnlyB ? 'success' : 'neutral'}>
                                {isOnlyB ? '仅在 B' : '仅在 A'}
                              </Badge>
                              <strong className="min-w-0 truncate text-sm font-medium text-ds-text-primary">
                                {entry.title}
                              </strong>
                            </div>

                            {isSafeHttpUrl(entry.url) ? (
                              <a
                                href={entry.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex shrink-0 items-center gap-1 rounded-ds-xs px-1.5 py-1 text-xs text-ds-text-secondary transition-colors duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-none focus-visible:shadow-ds-focus"
                                aria-label={`在新标签页打开 ${entry.title}`}
                              >
                                <Icon name="ExternalLink" size={12} aria-hidden="true" />
                                <span>打开</span>
                              </a>
                            ) : null}
                          </div>

                          <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-2 text-xs text-ds-text-muted">
                            <span className={FOLDER_CHIP_CLASS}>
                              <Icon name="Folder" size={11} className="shrink-0" aria-hidden="true" />
                              <span className="truncate">{entry.folderPath}</span>
                            </span>
                            <span className="min-w-0 truncate font-mono text-xs">
                              {displayUrl(entry.url)}
                            </span>
                          </div>
                        </div>
                      </div>
                    </li>
                  )
                }

                if (item.kind === 'shared-exact') {
                  const pair = item.pair
                  const totalCopies = pair.entriesInA.length + pair.entriesInB.length
                  return (
                    <li key={item.key} className={OPTION_LIST_ROW_CLASS}>
                      <div className="flex min-w-0 items-start gap-3">
                        <div className="mt-0.5 flex size-[15px] shrink-0 items-center justify-center">
                          <CheckboxControl
                            checked={checked}
                            disabled={isBusy}
                            unstyled
                            className={OPTION_RESULT_CHECKBOX_CLASS}
                            aria-label={`选择清理 B 中重复书签 ${pair.title}`}
                            onCheckedChange={(nextChecked) =>
                              handleToggleItemSelection(item, Boolean(nextChecked))
                            }
                          />
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                              <Badge tone="neutral">
                                <Icon
                                  name="CheckCircle2"
                                  size={11}
                                  className="mr-1 shrink-0"
                                  aria-hidden="true"
                                />
                                <span>两边共有</span>
                              </Badge>
                              {totalCopies > 2 ? (
                                <Badge tone="neutral" className="tabular-nums">
                                  A {pair.entriesInA.length} 条 · B {pair.entriesInB.length} 条
                                </Badge>
                              ) : null}
                              <strong className="min-w-0 truncate text-sm font-medium text-ds-text-primary">
                                {pair.title}
                              </strong>
                            </div>

                            {isSafeHttpUrl(pair.url) ? (
                              <a
                                href={pair.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex shrink-0 items-center gap-1 rounded-ds-xs px-1.5 py-1 text-xs text-ds-text-secondary transition-colors duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-none focus-visible:shadow-ds-focus"
                                aria-label={`在新标签页打开 ${pair.title}`}
                              >
                                <Icon name="ExternalLink" size={12} aria-hidden="true" />
                                <span>打开</span>
                              </a>
                            ) : null}
                          </div>

                          <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-2 text-xs text-ds-text-muted">
                            <span className={FOLDER_CHIP_CLASS}>
                              <span>A:</span>
                              <span className="truncate">{pair.entriesInA[0]?.folderPath}</span>
                            </span>
                            <span className={FOLDER_CHIP_CLASS}>
                              <span>B:</span>
                              <span className="truncate">{pair.entriesInB[0]?.folderPath}</span>
                            </span>
                            <span className="min-w-0 truncate font-mono text-xs">
                              {displayUrl(pair.url)}
                            </span>
                          </div>
                        </div>
                      </div>
                    </li>
                  )
                }

                const diffPair = item.pair
                return (
                  <li key={item.key} className={OPTION_LIST_ROW_CLASS}>
                    <div className="flex min-w-0 items-start gap-3">
                      <div className="mt-0.5 flex size-[15px] shrink-0 items-center justify-center">
                        <CheckboxControl
                          checked={checked}
                          disabled={isBusy}
                          unstyled
                          className={OPTION_RESULT_CHECKBOX_CLASS}
                          aria-label={`选择清理 B 中标题冲突重复项 ${diffPair.titleInB}`}
                          onCheckedChange={(nextChecked) =>
                            handleToggleItemSelection(item, Boolean(nextChecked))
                          }
                        />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                            <Badge tone="warning">标题冲突</Badge>
                            {diffPair.entriesInA.length > 1 || diffPair.entriesInB.length > 1 ? (
                              <Badge tone="neutral" className="tabular-nums">
                                A {diffPair.entriesInA.length} 条 · B {diffPair.entriesInB.length} 条
                              </Badge>
                            ) : null}
                            <span className="min-w-0 truncate font-mono text-xs text-ds-text-secondary">
                              {displayUrl(diffPair.url)}
                            </span>
                          </div>

                          {isSafeHttpUrl(diffPair.url) ? (
                            <a
                              href={diffPair.url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex shrink-0 items-center gap-1 rounded-ds-xs px-1.5 py-1 text-xs text-ds-text-secondary transition-colors duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-none focus-visible:shadow-ds-focus"
                              aria-label={`在新标签页打开 ${diffPair.titleInA}`}
                            >
                              <Icon name="ExternalLink" size={12} aria-hidden="true" />
                              <span>打开</span>
                            </a>
                          ) : null}
                        </div>

                        <div className={TITLE_DIFF_BOX_CLASS}>
                          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <Badge tone="neutral">A 标题</Badge>
                              <span className="min-w-0 flex-1 truncate font-medium text-ds-text-primary">
                                {diffPair.titleInA}
                              </span>
                            </div>
                            <span className="max-w-[240px] shrink-0 truncate text-xs text-ds-text-muted">
                              {diffPair.entriesInA[0]?.folderPath}
                            </span>
                          </div>

                          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <Badge tone="warning">B 标题</Badge>
                              <span className="min-w-0 flex-1 truncate font-medium text-ds-text-primary">
                                {diffPair.titleInB}
                              </span>
                            </div>
                            <span className="max-w-[240px] shrink-0 truncate text-xs text-ds-text-muted">
                              {diffPair.entriesInB[0]?.folderPath}
                            </span>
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
      </section>

      <DialogOverlay
        className="pointer-events-none fixed inset-0 z-30 grid place-items-center p-5"
        open={dedupeConfirmOpen && hasComparablePair && targetDedupeEntries.length > 0}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !isBusy) {
            setDedupeConfirmOpen(false)
          }
        }}
        modal
        keepMounted={false}
      >
        <DialogBackdrop
          className={OPTIONS_MODAL_BACKDROP_CLASS}
          onClick={() => {
            if (!isBusy) {
              setDedupeConfirmOpen(false)
            }
          }}
        />
        <DialogPanel
          layout="centered"
          className={OPTIONS_MODAL_PANEL_CLASS}
          aria-labelledby="folder-compare-dedupe-title"
          aria-describedby="folder-compare-dedupe-copy"
          initialFocus={() => cancelDedupeRef.current || true}
        >
          <DialogTitle
            as="h2"
            id="folder-compare-dedupe-title"
            className={OPTIONS_MODAL_TITLE_CLASS}
          >
            确认清理重复项
          </DialogTitle>
          <DialogDescription
            id="folder-compare-dedupe-copy"
            className={OPTIONS_MODAL_COPY_CLASS}
          >
            将把文件夹「{compareResult.folderB?.title || '文件夹 B'}」中{' '}
            <strong className="font-semibold text-ds-text-primary tabular-nums">
              {targetDedupeEntries.length}
            </strong>{' '}
            条重复书签移入回收站。操作前会自动创建恢复点并支持一键撤销。
          </DialogDescription>
          {targetDedupeTitleDiffCount > 0 ? (
            <p className="m-0 mt-3 rounded-ds-sm border border-ds-warning/35 bg-ds-warning-soft px-3 py-2 text-xs leading-relaxed text-ds-warning-text tabular-nums">
              其中包含 {targetDedupeTitleDiffCount}{' '}
              条标题冲突书签（文件夹 A 与 B 中标题不同）。标题保留策略：保留「
              {compareResult.folderA?.title || '文件夹 A'}」中的标题，移除「
              {compareResult.folderB?.title || '文件夹 B'}」侧对应条目（B 侧重命名标题将被移入回收站，仍可一键撤销恢复）。
            </p>
          ) : null}
          <div className={OPTIONS_MODAL_ACTIONS_CLASS}>
            <Button
              ref={cancelDedupeRef}
              className={OPTIONS_MODAL_BUTTON_CLASS}
              type="button"
              variant="secondary"
              disabled={isBusy}
              onClick={() => setDedupeConfirmOpen(false)}
            >
              取消
            </Button>
            <Button
              className={OPTIONS_MODAL_BUTTON_CLASS}
              type="button"
              variant="danger"
              disabled={isBusy}
              onClick={() => {
                setDedupeConfirmOpen(false)
                void handleDedupeSharedInB()
              }}
            >
              确认移入回收站 ({targetDedupeEntries.length})
            </Button>
          </div>
        </DialogPanel>
      </DialogOverlay>
    </div>
  )
}
