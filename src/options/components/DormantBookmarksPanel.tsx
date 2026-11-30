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
  createEmptyBookmarkTagIndex,
  loadBookmarkTagIndex,
  type BookmarkTagIndex
} from '../../shared/bookmark-tags.js'
import { getBookmarkTree } from '../../shared/bookmarks-api.js'
import {
  archiveDormantBookmarks,
  buildDormantBookmarksReport,
  buildDormantHistoryUrlKey,
  collectDormantBookmarkInputs,
  DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE,
  DEFAULT_DORMANT_REVIEW_TAG,
  DORMANT_AGE_PRESETS,
  fetchHistoryStatsForBookmarks,
  findDormantArchiveFolderIds,
  findOrCreateDormantArchiveFolder,
  isHttpOrHttpsUrl,
  MS_PER_DAY,
  tagDormantBookmarks,
  trashDormantBookmarks,
  undoDormantOperation,
  type DormantAgePresetDays,
  type DormantBookmarkItem,
  type DormantHistoryStat,
  type DormantOperationUndoSnapshot,
  type DormantSortMode,
  type FetchHistoryStatsProgress
} from '../../shared/dormant-bookmarks.js'
import { ALL_FOLDERS_TARGET_ID, listSortableFolders } from '../../shared/folder-sorter.js'
import {
  loadNewTabActivityFromRepository,
  normalizeNewTabActivityRepositoryState,
  type NewTabActivityRepositoryRecord
} from '../../shared/repositories/activity-repository.js'
import { Badge } from '../../ui/base/Badge'
import { Button } from '../../ui/base/Button'
import { Checkbox, CheckboxControl } from '../../ui/base/Checkbox'
import {
  DialogBackdrop,
  DialogDescription,
  DialogOverlay,
  DialogPanel,
  DialogTitle
} from '../../ui/base/Dialog'
import { Input } from '../../ui/base/Input'
import { Select, type SelectOption } from '../../ui/base/Select'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { SwitchControl } from '../../ui/base/Switch'
import { cx } from '../../ui/base/utils'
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

export interface DormantBookmarksPanelProps {
  active?: boolean
}

type StatusTone = 'neutral' | 'success' | 'warning' | 'error'
type BusyAction = 'idle' | 'archiving' | 'tagging' | 'trashing' | 'undoing'
type HistoryPermissionState = 'checking' | 'prompt' | 'granted' | 'unavailable'

const ITEMS_PER_PAGE = 40
const MAX_FOLDER_INDENT_DEPTH = 4
const MAX_VISIBLE_TAGS = 3
const TRASH_CONFIRM_THRESHOLD = 5

const AGE_PRESET_LABELS: Readonly<Record<DormantAgePresetDays, string>> = {
  90: '90 天',
  180: '180 天',
  365: '1 年',
  730: '2 年'
}

const SORT_OPTIONS: SelectOption[] = [
  { value: 'dormant-desc', label: '沉睡最久优先' },
  { value: 'added-asc', label: '最早收藏优先' },
  { value: 'domain-asc', label: '按域名 A→Z' },
  { value: 'folder-asc', label: '按目录排序' }
]

const TOOLBAR_GRID_CLASS =
  'grid grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,0.85fr)] items-end gap-3 max-[960px]:grid-cols-2 max-[680px]:grid-cols-1'
const FIELD_CLASS = 'grid gap-1.5 min-w-0'
const FIELD_LABEL_CLASS = 'text-xs font-medium leading-4 text-ds-text-secondary'
const PRESET_ROW_CLASS =
  'mb-3.5 flex flex-wrap items-center justify-between gap-3 border-b border-ds-border-subtle pb-3.5'
const PRESET_GROUP_CLASS = 'inline-flex flex-wrap items-center gap-1.5'
const PRESET_BUTTON_BASE_CLASS =
  'inline-flex h-8 cursor-pointer items-center rounded-ds-sm border px-3 text-xs font-medium leading-none transition-colors duration-ds-fast ease-ds-standard focus-visible:outline-none focus-visible:border-ds-focus focus-visible:shadow-ds-focus disabled:pointer-events-none disabled:opacity-50'
const TOGGLE_BAR_CLASS =
  'mt-3.5 flex flex-wrap items-center justify-between gap-3 border-t border-ds-border-subtle pt-3.5'
const TOGGLE_GROUP_CLASS = 'flex flex-wrap items-center gap-x-5 gap-y-2.5'
const TOGGLE_ITEM_CLASS = 'inline-flex items-center gap-2 text-xs font-medium text-ds-text-primary'
const HISTORY_SLOT_CLASS = 'flex h-8 shrink-0 items-center justify-end gap-2'
const SUMMARY_GRID_CLASS =
  'options-interactive-surface m-0 mt-5 grid grid-cols-4 gap-px overflow-hidden rounded-ds-lg border border-ds-border-subtle bg-ds-border-subtle max-[960px]:grid-cols-2 max-[760px]:mt-4 max-[540px]:grid-cols-1'
const SUMMARY_CELL_CLASS = 'grid content-center gap-1.5 bg-ds-surface-1 px-5 py-4 max-[760px]:px-4'
const SUMMARY_LABEL_CLASS = 'block text-xs font-medium leading-4 text-ds-text-muted'
const SUMMARY_VALUE_CLASS =
  'm-0 text-xl font-semibold leading-tight tracking-[-0.02em] text-ds-text-primary tabular-nums'
const SELECTION_BAR_CLASS = `${OPTION_TOOL_PANEL_CLASS} grid gap-3.5`
const STATUS_CLASS =
  'm-0 mt-3 text-xs leading-[1.5] text-ds-text-secondary [overflow-wrap:anywhere]'
const TAG_CHIP_CLASS =
  'inline-flex max-w-full items-center gap-1 rounded-ds-xs border border-ds-border-subtle bg-ds-page/60 px-2 py-0.5 text-xs text-ds-text-secondary'

const RESTING_STATUS_RESERVE = [
  `勾选需要处理的沉睡书签后，可归档到「${DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE}」、打「${DEFAULT_DORMANT_REVIEW_TAG}」标签或移入回收站；执行前会自动创建恢复点，支持一键撤销。`
] as const

function isDormantSortMode(value: string | null): value is DormantSortMode {
  return (
    value === 'dormant-desc' ||
    value === 'added-asc' ||
    value === 'domain-asc' ||
    value === 'folder-asc'
  )
}

function formatCalendarDate(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return '未知日期'
  }
  const dateValue = new Date(timestamp)
  const year = dateValue.getFullYear()
  const month = String(dateValue.getMonth() + 1).padStart(2, '0')
  const day = String(dateValue.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function formatDormantDaysLabel(dormantDays: number): string {
  if (dormantDays >= 365) {
    const years = Math.floor(dormantDays / 365)
    const remainingMonths = Math.floor((dormantDays % 365) / 30)
    return remainingMonths > 0 ? `沉睡 ${years} 年 ${remainingMonths} 个月` : `沉睡 ${years} 年`
  }
  return `沉睡 ${dormantDays} 天`
}

function formatActivitySummary(item: DormantBookmarkItem): string {
  const unverifiedSuffix =
    item.historyVerification === 'unverified' ? ' · 历史未核验' : ''
  if (item.activitySource === 'history' && item.historyLastVisitTime > 0) {
    return `最近访问 ${formatCalendarDate(item.historyLastVisitTime)} · 共 ${item.historyVisitCount} 次`
  }
  if (item.activitySource === 'curator-activity' && item.activityLastOpenedAt > 0) {
    return `Curator 最近打开 ${formatCalendarDate(item.activityLastOpenedAt)}${unverifiedSuffix}`
  }
  return `收藏于 ${formatCalendarDate(item.dateAdded)}${unverifiedSuffix}`
}

function checkHistoryPermissionReadOnly(): Promise<HistoryPermissionState> {
  if (typeof chrome === 'undefined') {
    return Promise.resolve('unavailable')
  }
  if (typeof chrome.permissions?.contains === 'function') {
    return new Promise((resolve) => {
      try {
        chrome.permissions.contains({ permissions: ['history'] }, (granted) => {
          if (chrome.runtime?.lastError) {
            resolve('prompt')
            return
          }
          resolve(granted ? 'granted' : 'prompt')
        })
      } catch {
        resolve('unavailable')
      }
    })
  }
  if (typeof chrome.history?.search === 'function') {
    return Promise.resolve('granted')
  }
  return Promise.resolve('unavailable')
}

function requestHistoryPermissionImmediately(): Promise<{ granted: boolean; errorMessage: string }> {
  if (typeof chrome === 'undefined' || !chrome.permissions) {
    return Promise.resolve({
      granted: false,
      errorMessage: '当前环境不支持动态申请浏览历史权限。'
    })
  }
  if (typeof chrome.permissions.request !== 'function') {
    return Promise.resolve({
      granted: false,
      errorMessage: '当前浏览器不支持动态申请浏览历史权限。'
    })
  }
  return new Promise((resolve) => {
    try {
      chrome.permissions.request({ permissions: ['history'] }, (granted) => {
        const runtimeError = chrome.runtime?.lastError
        if (runtimeError) {
          resolve({
            granted: false,
            errorMessage: runtimeError.message || '申请浏览历史权限失败，请重试。'
          })
          return
        }
        resolve({
          granted: Boolean(granted),
          errorMessage: ''
        })
      })
    } catch (error) {
      resolve({
        granted: false,
        errorMessage:
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : '申请浏览历史权限失败，请重试。'
      })
    }
  })
}

export function DormantBookmarksPanel({ active = true }: DormantBookmarksPanelProps = {}) {
  const searchInputId = useId()

  const [bookmarkTree, setBookmarkTree] = useState<chrome.bookmarks.BookmarkTreeNode[]>([])
  const [tagIndex, setTagIndex] = useState<BookmarkTagIndex>(() => createEmptyBookmarkTagIndex())
  const [activityRecords, setActivityRecords] = useState<
    Record<string, NewTabActivityRepositoryRecord>
  >({})
  const [historyByUrlKey, setHistoryByUrlKey] = useState<Record<string, DormantHistoryStat> | null>(
    null
  )
  const [unverifiedHistoryUrlKeys, setUnverifiedHistoryUrlKeys] = useState<
    ReadonlySet<string> | undefined
  >(undefined)
  const [historyPermissionState, setHistoryPermissionState] =
    useState<HistoryPermissionState>('checking')
  const [historyLoading, setHistoryLoading] = useState<boolean>(false)
  const [historyProgress, setHistoryProgress] = useState<FetchHistoryStatsProgress | null>(null)
  const [requestingHistoryPermission, setRequestingHistoryPermission] = useState<boolean>(false)

  const [loading, setLoading] = useState<boolean>(active)
  const [hasLoadedOnce, setHasLoadedOnce] = useState<boolean>(false)
  const [loadError, setLoadError] = useState<string>('')
  const [busyAction, setBusyAction] = useState<BusyAction>('idle')
  const [statusMessage, setStatusMessage] = useState<string>('')
  const [statusTone, setStatusTone] = useState<StatusTone>('neutral')
  const [reportNow, setReportNow] = useState<number>(() => Date.now())

  const [minAgeDays, setMinAgeDays] = useState<DormantAgePresetDays>(180)
  const [scopeFolderId, setScopeFolderId] = useState<string>(ALL_FOLDERS_TARGET_ID)
  const [sortMode, setSortMode] = useState<DormantSortMode>('dormant-desc')
  const [searchQuery, setSearchQuery] = useState<string>('')
  const deferredSearchQuery = useDeferredValue(searchQuery)
  const [excludeTaggedOrNoted, setExcludeTaggedOrNoted] = useState<boolean>(false)
  const [neverVisitedOnly, setNeverVisitedOnly] = useState<boolean>(false)

  const [selection, setSelection] = useState(() => new Map<string, Pick<DormantBookmarkItem, 'url' | 'parentId'>>())
  const [currentPage, setCurrentPage] = useState<number>(1)
  const [lastUndo, setLastUndo] = useState<DormantOperationUndoSnapshot | null>(null)
  const [trashConfirmOpen, setTrashConfirmOpen] = useState<boolean>(false)

  const mountedRef = useRef(true)
  const mutatingRef = useRef(false)
  const cancelTrashRef = useRef<HTMLButtonElement | null>(null)
  const activeRef = useRef(active)
  const needsRefreshRef = useRef(true)
  const loadVersionRef = useRef(0)
  const historyVersionRef = useRef(0)
  const historyAbortControllerRef = useRef<AbortController | null>(null)
  const requestingHistoryPermissionRef = useRef(false)
  const bookmarkTreeRef = useRef<chrome.bookmarks.BookmarkTreeNode[]>([])
  const activityRecordsRef = useRef<Record<string, NewTabActivityRepositoryRecord>>({})
  const minAgeDaysRef = useRef<DormantAgePresetDays>(minAgeDays)
  const probedMinAgeDaysRef = useRef<number | null>(null)

  const loadHistoryForTree = useCallback(
    async (
      tree: readonly chrome.bookmarks.BookmarkTreeNode[],
      options?: {
        announceSuccess?: boolean
        minAgeDays?: DormantAgePresetDays
        activityByBookmarkId?: Record<string, NewTabActivityRepositoryRecord>
      }
    ) => {
      historyAbortControllerRef.current?.abort()
      const abortController = new AbortController()
      historyAbortControllerRef.current = abortController
      const currentHistoryVersion = ++historyVersionRef.current
      const effectiveMinAgeDays = options?.minAgeDays ?? minAgeDaysRef.current
      const effectiveActivityRecords =
        options?.activityByBookmarkId ?? activityRecordsRef.current
      const probeNow = Date.now()

      setHistoryLoading(true)
      setHistoryProgress(null)
      try {
        const excludedArchiveFolderIdSet = new Set(
          findDormantArchiveFolderIds(tree, DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE)
        )
        const allCandidates = collectDormantBookmarkInputs(tree).filter((candidate) => {
          if (excludedArchiveFolderIdSet.has(candidate.parentId)) {
            return false
          }
          if (
            Array.isArray(candidate.ancestorIds) &&
            candidate.ancestorIds.some((ancestorId) => excludedArchiveFolderIdSet.has(ancestorId))
          ) {
            return false
          }
          return true
        })
        const historyResult = await fetchHistoryStatsForBookmarks(allCandidates, undefined, {
          signal: abortController.signal,
          now: probeNow,
          minAgeDays: effectiveMinAgeDays,
          activityByBookmarkId: effectiveActivityRecords,
          onProgress: (progress) => {
            if (
              mountedRef.current &&
              !abortController.signal.aborted &&
              currentHistoryVersion === historyVersionRef.current
            ) {
              setHistoryProgress(progress)
            }
          }
        })
        if (
          !mountedRef.current ||
          abortController.signal.aborted ||
          currentHistoryVersion !== historyVersionRef.current
        ) {
          return
        }
        probedMinAgeDaysRef.current = effectiveMinAgeDays
        setHistoryByUrlKey(historyResult)
        setUnverifiedHistoryUrlKeys(historyResult.unverifiedUrlKeys)
        setReportNow(Date.now())
        if (options?.announceSuccess) {
          const matchedCount = Object.keys(historyResult).length
          let dormantUnverifiedCount = 0
          const countedUnverifiedKeys = new Set<string>()
          for (const candidate of allCandidates) {
            const activityLastOpenedAt =
              Number(effectiveActivityRecords[candidate.id]?.lastOpenedAt) || 0
            const knownActiveAt = Math.max(candidate.dateAdded, activityLastOpenedAt)
            const candidateAgeDays =
              knownActiveAt > 0 ? Math.floor((probeNow - knownActiveAt) / MS_PER_DAY) : 0
            if (candidateAgeDays < effectiveMinAgeDays) {
              continue
            }
            const urlKey = buildDormantHistoryUrlKey(candidate.url)
            if (
              urlKey &&
              !historyResult[urlKey] &&
              historyResult.unverifiedUrlKeys.has(urlKey) &&
              !countedUnverifiedKeys.has(urlKey)
            ) {
              countedUnverifiedKeys.add(urlKey)
              dormantUnverifiedCount += 1
            }
          }
          setStatusMessage(
            dormantUnverifiedCount > 0
              ? `已结合本地浏览历史完成识别（匹配到 ${matchedCount} 条有访问记录；另有 ${dormantUnverifiedCount} 条未能核验，已标为「历史未核验」，不会误判为从未访问）。`
              : `已结合本地浏览历史完成精准识别（匹配到 ${matchedCount} 条有访问记录的书签）。`
          )
          setStatusTone(dormantUnverifiedCount > 0 ? 'warning' : 'success')
        }
      } catch (error) {
        if (
          !mountedRef.current ||
          abortController.signal.aborted ||
          currentHistoryVersion !== historyVersionRef.current
        ) {
          return
        }
        probedMinAgeDaysRef.current = null
        setHistoryByUrlKey(null)
        setUnverifiedHistoryUrlKeys(undefined)
        setStatusMessage(
          error instanceof Error
            ? `读取本地浏览历史失败：${error.message}`
            : '读取本地浏览历史失败，当前将继续按收藏时间分析。'
        )
        setStatusTone('warning')
      } finally {
        if (mountedRef.current && currentHistoryVersion === historyVersionRef.current) {
          setHistoryLoading(false)
          setHistoryProgress(null)
        }
      }
    },
    []
  )

  const loadPanelData = useCallback(
    async (options?: { preserveStatus?: boolean; refreshHistory?: boolean }) => {
      const currentVersion = ++loadVersionRef.current
      setLoading(true)
      try {
        const [treeResult, tagResult, activityResult, permissionState] = await Promise.all([
          getBookmarkTree(),
          loadBookmarkTagIndex().catch(() => createEmptyBookmarkTagIndex()),
          loadNewTabActivityFromRepository(normalizeNewTabActivityRepositoryState).catch(() => ({
            pinnedIds: [],
            records: {}
          })),
          checkHistoryPermissionReadOnly()
        ])

        if (!mountedRef.current || currentVersion !== loadVersionRef.current) {
          return
        }

        const normalizedTree = Array.isArray(treeResult) ? treeResult : []
        needsRefreshRef.current = false
        bookmarkTreeRef.current = normalizedTree
        activityRecordsRef.current = activityResult.records
        setBookmarkTree(normalizedTree)
        setTagIndex(tagResult)
        setActivityRecords(activityResult.records)
        setHistoryPermissionState(permissionState)
        setReportNow(Date.now())
        setLoadError('')
        setHasLoadedOnce(true)

        if (!options?.preserveStatus) {
          setStatusMessage('')
          setStatusTone('neutral')
        }

        if (permissionState === 'granted') {
          if (options?.refreshHistory !== false) {
            void loadHistoryForTree(normalizedTree, {
              minAgeDays: minAgeDaysRef.current,
              activityByBookmarkId: activityResult.records
            })
          }
        } else {
          probedMinAgeDaysRef.current = null
          setHistoryByUrlKey(null)
          setUnverifiedHistoryUrlKeys(undefined)
          setNeverVisitedOnly(false)
        }
      } catch (error) {
        if (!mountedRef.current || currentVersion !== loadVersionRef.current) {
          return
        }
        const message = error instanceof Error ? error.message : '读取书签数据失败，请稍后重试。'
        setLoadError(message)
        setHasLoadedOnce(true)
        setStatusMessage(message)
        setStatusTone('error')
      } finally {
        if (mountedRef.current && currentVersion === loadVersionRef.current) {
          setLoading(false)
        }
      }
    },
    [loadHistoryForTree]
  )

  useEffect(() => {
    activeRef.current = active
    if (active && needsRefreshRef.current && !mutatingRef.current) {
      void loadPanelData({ preserveStatus: true })
    }
  }, [active, loadPanelData])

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
      void loadPanelData({ preserveStatus: true })
    })
    return () => {
      mountedRef.current = false
      loadVersionRef.current += 1
      historyVersionRef.current += 1
      historyAbortControllerRef.current?.abort()
      unsubscribe()
    }
  }, [loadPanelData])

  const sortableFolders = useMemo(() => listSortableFolders(bookmarkTree), [bookmarkTree])

  const effectiveScopeFolderId = useMemo(() => {
    if (scopeFolderId === ALL_FOLDERS_TARGET_ID) {
      return ALL_FOLDERS_TARGET_ID
    }
    const folderExists = sortableFolders.some(
      (folderOption) => folderOption.folderId === scopeFolderId
    )
    return folderExists ? scopeFolderId : ALL_FOLDERS_TARGET_ID
  }, [scopeFolderId, sortableFolders])

  const scopeSelectOptions = useMemo<SelectOption[]>(() => {
    const options: SelectOption[] = [{ value: ALL_FOLDERS_TARGET_ID, label: '全部目录' }]
    for (const folderOption of sortableFolders) {
      const indentPrefix =
        folderOption.depth > 0
          ? `${'\u00A0\u00A0'.repeat(Math.min(folderOption.depth, MAX_FOLDER_INDENT_DEPTH))}└ `
          : ''
      options.push({
        value: folderOption.folderId,
        label: `${indentPrefix}${folderOption.title}`
      })
    }
    return options
  }, [sortableFolders])

  const archiveFolderIds = useMemo(
    () => findDormantArchiveFolderIds(bookmarkTree, DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE),
    [bookmarkTree]
  )

  const scopedCandidates = useMemo(
    () =>
      collectDormantBookmarkInputs(bookmarkTree, {
        scopeFolderId: effectiveScopeFolderId
      }),
    [bookmarkTree, effectiveScopeFolderId]
  )

  const historyConnected = historyPermissionState === 'granted' && historyByUrlKey !== null

  useEffect(() => {
    minAgeDaysRef.current = minAgeDays
    if (
      historyPermissionState !== 'granted' ||
      historyByUrlKey === null ||
      mutatingRef.current ||
      bookmarkTreeRef.current.length === 0
    ) {
      return
    }
    if (
      probedMinAgeDaysRef.current !== null &&
      minAgeDays < probedMinAgeDaysRef.current &&
      unverifiedHistoryUrlKeys &&
      unverifiedHistoryUrlKeys.size > 0
    ) {
      void loadHistoryForTree(bookmarkTreeRef.current, {
        minAgeDays,
        activityByBookmarkId: activityRecordsRef.current
      })
    }
  }, [
    historyByUrlKey,
    historyPermissionState,
    loadHistoryForTree,
    minAgeDays,
    unverifiedHistoryUrlKeys
  ])

  const report = useMemo(
    () =>
      buildDormantBookmarksReport({
        bookmarks: scopedCandidates,
        now: reportNow,
        minAgeDays,
        activityByBookmarkId: activityRecords,
        historyByUrlKey,
        unverifiedHistoryUrlKeys,
        historyConnected,
        tagIndex,
        excludeFolderIds: archiveFolderIds,
        excludeTaggedOrNoted,
        neverVisitedOnly: historyConnected && neverVisitedOnly,
        query: deferredSearchQuery,
        sortMode
      }),
    [
    scopedCandidates,
    reportNow,
    minAgeDays,
    activityRecords,
    historyByUrlKey,
    unverifiedHistoryUrlKeys,
    historyConnected,
    tagIndex,
    archiveFolderIds,
    excludeTaggedOrNoted,
    neverVisitedOnly,
    deferredSearchQuery,
    sortMode
  ])

  const historyUnverifiedCount = report.summary.historyUnverifiedCount

  useEffect(() => {
    setCurrentPage(1)
  }, [
    minAgeDays,
    effectiveScopeFolderId,
    sortMode,
    deferredSearchQuery,
    excludeTaggedOrNoted,
    neverVisitedOnly,
    historyConnected
  ])

  const totalPages = Math.max(1, Math.ceil(report.items.length / ITEMS_PER_PAGE))
  const safePage = Math.min(currentPage, totalPages)
  const pageStartIndex = (safePage - 1) * ITEMS_PER_PAGE
  const pageItems = useMemo(
    () => report.items.slice(pageStartIndex, pageStartIndex + ITEMS_PER_PAGE),
    [report.items, pageStartIndex]
  )

  const reportItemById = useMemo(() => {
    const map = new Map<string, DormantBookmarkItem>()
    for (const item of report.items) {
      map.set(item.id, item)
    }
    return map
  }, [report.items])

  const selectedItems = useMemo(() => {
    const matched: DormantBookmarkItem[] = []
    for (const bookmarkId of selection.keys()) {
      const item = reportItemById.get(bookmarkId)
      if (item) {
        matched.push(item)
      }
    }
    return matched
  }, [selection, reportItemById])

  const selectedIdSet = useMemo(
    () => new Set(selectedItems.map((item) => item.id)),
    [selectedItems]
  )

  const allPageSelected =
    pageItems.length > 0 && pageItems.every((item) => selectedIdSet.has(item.id))
  const allFilteredSelected =
    report.items.length > 0 && report.items.every((item) => selectedIdSet.has(item.id))
  const hasSelection = selectedItems.length > 0
  const isBusy = busyAction !== 'idle' || loading

  const updateSelection = (items: readonly DormantBookmarkItem[], checked: boolean, replace = false) => {
    setSelection(previous => {
      const next = replace ? new Map<string, { url: string; parentId: string }>() : new Map(previous)
      for (const item of items) {
        if (checked) next.set(item.id, previous.get(item.id) ?? { url: item.url, parentId: item.parentId })
        else next.delete(item.id)
      }
      return next
    })
  }

  const handleClearSelection = () => setSelection(new Map())

  const handleRescan = async () => {
    if (mutatingRef.current || isBusy) {
      return
    }
    await loadPanelData({ preserveStatus: false, refreshHistory: true })
  }

  const handleRequestHistoryPermission = useCallback(() => {
    if (requestingHistoryPermissionRef.current) {
      return
    }
    const requestPromise = requestHistoryPermissionImmediately()
    requestingHistoryPermissionRef.current = true
    setRequestingHistoryPermission(true)

    void requestPromise.then((result) => {
      requestingHistoryPermissionRef.current = false
      if (!mountedRef.current) {
        return
      }
      setRequestingHistoryPermission(false)
      if (result.granted) {
        setHistoryPermissionState('granted')
        setStatusMessage('已授权读取本地浏览历史，正在精准匹配每条书签的访问记录…')
        setStatusTone('neutral')
        void loadHistoryForTree(bookmarkTreeRef.current, {
          announceSuccess: true,
          minAgeDays: minAgeDaysRef.current,
          activityByBookmarkId: activityRecordsRef.current
        })
        return
      }
      setHistoryPermissionState('prompt')
      setStatusMessage(
        result.errorMessage || '未授予浏览历史权限，当前将继续按收藏时间与 Curator 访问记录估算。'
      )
      setStatusTone(result.errorMessage ? 'error' : 'neutral')
    })
  }, [loadHistoryForTree])

  const handleArchiveSelected = async () => {
    if (mutatingRef.current || isBusy || !hasSelection) {
      return
    }

    mutatingRef.current = true
    setBusyAction('archiving')
    setStatusMessage(
      `正在创建自动备份并将 ${selectedItems.length} 条沉睡书签归档到「${DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE}」…`
    )
    setStatusTone('neutral')

    try {
      await createAutoBackupBeforeDangerousOperation({
        kind: 'batch-move',
        source: 'options',
        reason: `陈年书签归档到「${DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE}」（${selectedItems.length} 条）`,
        targetBookmarkIds: selectedItems.map((item) => item.id),
        estimatedChangeCount: selectedItems.length
      })

      const { archiveFolder, archiveResult } = await withSuppressedAutoBookmarkMutations(
        async () => {
          const latestTree = await getBookmarkTree()
          const resolvedArchiveFolder = await findOrCreateDormantArchiveFolder(
            latestTree,
            undefined,
            DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE
          )
          const resolvedArchiveResult = await archiveDormantBookmarks(
            selectedItems,
            resolvedArchiveFolder.folderId,
            {
              createdFolderId: resolvedArchiveFolder.createdFolderId
            }
          )
          return {
            archiveFolder: resolvedArchiveFolder,
            archiveResult: resolvedArchiveResult
          }
        },
        { reason: 'dormant-bookmarks-archive' }
      )
      if (!mountedRef.current) {
        return
      }

      if (archiveResult.undoSnapshot) {
        setLastUndo(archiveResult.undoSnapshot)
      }

      const details: string[] = []
      if (archiveResult.movedCount > 0) {
        details.push(
          `已将 ${archiveResult.movedCount} 条书签归档到「${archiveFolder.title}」`
        )
      }
      if (archiveResult.skippedAlreadyInTargetCount > 0) {
        details.push(`跳过已在归档夹的 ${archiveResult.skippedAlreadyInTargetCount} 条`)
      }
      if (archiveResult.skippedStaleCount > 0) {
        details.push(`跳过外部已变更的 ${archiveResult.skippedStaleCount} 条`)
      }
      if (archiveResult.failedCount > 0) {
        details.push(`${archiveResult.failedCount} 条归档失败`)
      }

      if (archiveResult.movedCount > 0 && archiveResult.failedCount === 0) {
        details.push('已自动备份并支持一键撤销')
        setStatusMessage(`${details.join('，')}。`)
        setStatusTone('success')
      } else if (archiveResult.failedCount > 0) {
        setStatusMessage(`${details.join('，')}。`)
        setStatusTone(archiveResult.movedCount > 0 ? 'warning' : 'error')
      } else {
        setStatusMessage(details.length > 0 ? `${details.join('，')}。` : '没有可归档的书签。')
        setStatusTone('neutral')
      }

      handleClearSelection()
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(error instanceof Error ? error.message : '归档沉睡书签失败，请稍后重试。')
      setStatusTone('error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setBusyAction('idle')
        await loadPanelData({ preserveStatus: true, refreshHistory: false })
      }
    }
  }

  const handleTagSelected = async () => {
    if (mutatingRef.current || isBusy || !hasSelection) {
      return
    }

    mutatingRef.current = true
    setBusyAction('tagging')
    setStatusMessage(
      `正在创建自动备份并为 ${selectedItems.length} 条书签添加「${DEFAULT_DORMANT_REVIEW_TAG}」标签…`
    )
    setStatusTone('neutral')

    try {
      await createAutoBackupBeforeDangerousOperation({
        kind: 'batch-tag-update',
        source: 'options',
        reason: `陈年书签批量添加「${DEFAULT_DORMANT_REVIEW_TAG}」标签（${selectedItems.length} 条）`,
        targetBookmarkIds: selectedItems.map((item) => item.id),
        estimatedChangeCount: selectedItems.length
      })

      const tagResult = await withSuppressedAutoBookmarkMutations(
        () => tagDormantBookmarks(selectedItems, DEFAULT_DORMANT_REVIEW_TAG),
        { reason: 'dormant-bookmarks-tag' }
      )
      if (!mountedRef.current) {
        return
      }

      if (tagResult.undoSnapshot) {
        setLastUndo(tagResult.undoSnapshot)
      }

      if (tagResult.updatedCount === 0) {
        setStatusMessage(
          tagResult.truncatedCount > 0
            ? `未写入新标签：${tagResult.truncatedCount} 条书签已达标签数量上限。`
            : `所选书签均已包含「${DEFAULT_DORMANT_REVIEW_TAG}」标签，无需重复添加。`
        )
        setStatusTone(tagResult.truncatedCount > 0 ? 'warning' : 'neutral')
      } else {
        const details: string[] = [
          `已为 ${tagResult.updatedCount} 条书签添加「${tagResult.tagName}」标签`
        ]
        if (tagResult.skippedCount > 0) {
          details.push(`跳过 ${tagResult.skippedCount} 条`)
        }
        if (tagResult.truncatedCount > 0) {
          details.push(`${tagResult.truncatedCount} 条已达标签上限`)
        }
        details.push('已自动备份并支持一键撤销')
        setStatusMessage(`${details.join('，')}。`)
        setStatusTone(tagResult.truncatedCount > 0 ? 'warning' : 'success')
      }

      handleClearSelection()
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
        await loadPanelData({ preserveStatus: true, refreshHistory: false })
      }
    }
  }

  const handleTrashSelected = async () => {
    if (mutatingRef.current || isBusy || !hasSelection) {
      return
    }

    const trashSelection = selectedItems.flatMap(({ id, title, index, folderPath }) => {
      const checked = selection.get(id)
      return checked ? [{ id, title, index, folderPath, ...checked }] : []
    })
    if (!trashSelection.length) return

    mutatingRef.current = true
    setBusyAction('trashing')
    setStatusMessage(
      `正在创建自动备份并将 ${trashSelection.length} 条沉睡书签移入回收站…`
    )
    setStatusTone('neutral')

    try {
      await createAutoBackupBeforeDangerousOperation({
        kind: 'batch-delete',
        source: 'options',
        reason: `陈年书签移入回收站（${trashSelection.length} 条）`,
        targetBookmarkIds: trashSelection.map(item => item.id),
        estimatedChangeCount: trashSelection.length
      })

      const trashResult = await withSuppressedAutoBookmarkMutations(
        () => trashDormantBookmarks(trashSelection),
        { reason: 'dormant-bookmarks-trash' }
      )
      if (!mountedRef.current) {
        return
      }

      setLastUndo(trashResult.undoSnapshot)
      const details: string[] = []
      if (trashResult.deletedCount) details.push(trashResult.recycleSyncPending
        ? `已删除 ${trashResult.deletedCount} 条书签` : `已将 ${trashResult.deletedCount} 条书签移入回收站`)
      if (trashResult.skippedCount) details.push(`${trashResult.skippedCount} 条已不在所选位置或网址已变，已跳过`)
      if (trashResult.readFailedCount) details.push(`${trashResult.readFailedCount} 条读取失败，请重新扫描后再选`)
      const removeFailed = trashResult.failedCount - trashResult.readFailedCount
      if (removeFailed) details.push(`${removeFailed} 条未能移入回收站`)
      if (trashResult.recycleSyncPending) details.push(trashResult.deletedCount
        ? '回收站记录尚未同步，存储恢复后可撤销已删除的条目' : '暂存记录待清理，没有删除书签')
      else if (trashResult.deletedCount) details.push('已自动备份并支持一键撤销')
      setStatusMessage(details.length ? details.join('；') + '。' : '没有可移入回收站的书签。')
      setStatusTone(trashResult.recycleSyncPending ? 'warning' : trashResult.failedCount ? (trashResult.deletedCount || trashResult.skippedCount ? 'warning' : 'error')
        : trashResult.skippedCount ? 'neutral' : trashResult.deletedCount ? 'success' : 'neutral')
      handleClearSelection()
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(error instanceof Error ? error.message : '移入回收站失败，请稍后重试。')
      setStatusTone('error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setBusyAction('idle')
        await loadPanelData({ preserveStatus: true, refreshHistory: false })
      }
    }
  }

  const handleUndoLastAction = async () => {
    if (mutatingRef.current || isBusy || !lastUndo) {
      return
    }

    const snapshotToUndo = lastUndo
    mutatingRef.current = true
    setBusyAction('undoing')
    setStatusMessage(`正在撤销「${snapshotToUndo.summary}」…`)
    setStatusTone('neutral')

    try {
      const undoResult = await withSuppressedAutoBookmarkMutations(
        () => undoDormantOperation(snapshotToUndo),
        { reason: 'dormant-bookmarks-undo' }
      )
      if (!mountedRef.current) {
        return
      }
      const remaining = undoResult.remainingRecycleIds
      setLastUndo(snapshotToUndo.kind === 'trash' && remaining?.length
        ? { ...snapshotToUndo, recycleIds: remaining, summary: `剩余 ${remaining.length} 条回收站书签` } : null)

      const details: string[] = []
      if (undoResult.restoredCount > 0) {
        details.push(`已恢复 ${undoResult.restoredCount} 条书签`)
      }
      if (undoResult.removedCreatedFolder) {
        details.push(`已清理新建的空「${DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE}」文件夹`)
      }
      if (undoResult.skippedCount > 0) {
        details.push(`跳过外部已改动的 ${undoResult.skippedCount} 条`)
      }
      if (undoResult.failedCount > 0) {
        details.push(remaining?.length ? `${remaining.length} 条未恢复，可再次撤销重试` : `${undoResult.failedCount} 条恢复失败`)
      }

      if (undoResult.failedCount > 0) {
        setStatusMessage(`${details.join('，')}。`)
        setStatusTone(undoResult.restoredCount > 0 ? 'warning' : 'error')
      } else if (undoResult.restoredCount > 0) {
        setStatusMessage(`${details.join('，')}。`)
        setStatusTone('success')
      } else {
        setStatusMessage(
          details.length > 0 ? `${details.join('，')}。` : '上次操作记录均已在外部发生变动，无需撤销。'
        )
        setStatusTone('neutral')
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
        await loadPanelData({ preserveStatus: true, refreshHistory: false })
      }
    }
  }

  const rangeStart = report.items.length === 0 ? 0 : pageStartIndex + 1
  const rangeEnd = Math.min(report.items.length, pageStartIndex + pageItems.length)
  const hasActiveFilters =
    Boolean(searchQuery.trim()) ||
    effectiveScopeFolderId !== ALL_FOLDERS_TARGET_ID ||
    excludeTaggedOrNoted ||
    (historyConnected && neverVisitedOnly)

  return (
    <div className="min-w-0">
      <section className={OPTION_TOOL_PANEL_CLASS} aria-label="陈年书签沉淀清理筛选条件">
        <div className={PRESET_ROW_CLASS}>
          <div className="flex flex-wrap items-center gap-2.5">
            <span className={FIELD_LABEL_CLASS}>沉睡时长</span>
            <div
              role="group"
              aria-label="沉睡时长阈值"
              className={PRESET_GROUP_CLASS}
            >
              {DORMANT_AGE_PRESETS.map((presetDays) => {
                const isSelected = minAgeDays === presetDays
                return (
                  <button
                    key={presetDays}
                    type="button"
                    aria-pressed={isSelected}
                    disabled={isBusy}
                    onClick={() => setMinAgeDays(presetDays)}
                    className={cx(
                      PRESET_BUTTON_BASE_CLASS,
                      isSelected
                        ? 'border-ds-accent-line bg-ds-accent-soft text-ds-accent-text'
                        : 'border-ds-border bg-ds-surface-2 text-ds-text-secondary hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary'
                    )}
                  >
                    {AGE_PRESET_LABELS[presetDays]}
                  </button>
                )
              })}
            </div>
          </div>

          <div className={HISTORY_SLOT_CLASS}>
            {historyPermissionState === 'granted' ? (
              <Badge
                tone={
                  historyLoading
                    ? 'neutral'
                    : historyUnverifiedCount > 0
                      ? 'warning'
                      : 'success'
                }
                className="tabular-nums"
                title={
                  !historyLoading && historyUnverifiedCount > 0
                    ? '部分书签因查询上限或接口异常未能核验，不会归入「从未访问」'
                    : undefined
                }
              >
                {historyLoading
                  ? historyProgress &&
                    historyProgress.phase === 'probe' &&
                    historyProgress.totalProbeCandidates > 0
                    ? `核验历史 ${historyProgress.probedCount}/${historyProgress.totalProbeCandidates}…`
                    : '正在同步本地历史…'
                  : historyUnverifiedCount > 0
                    ? `已结合本地历史 · ${historyUnverifiedCount} 条未核验`
                    : '已结合本地浏览历史'}
              </Badge>
            ) : historyPermissionState === 'prompt' ? (
              <Button
                size="sm"
                type="button"
                variant="secondary"
                disabled={requestingHistoryPermission}
                onClick={handleRequestHistoryPermission}
              >
                <Icon name="Sparkles" size={13} aria-hidden="true" />
                <span>{requestingHistoryPermission ? '请求授权中…' : '授权浏览历史'}</span>
              </Button>
            ) : historyPermissionState === 'checking' ? (
              <Badge tone="neutral">正在检查历史权限…</Badge>
            ) : (
              <Badge tone="neutral">按收藏时间估算</Badge>
            )}
          </div>
        </div>

        <div className={TOOLBAR_GRID_CLASS}>
          <div className={FIELD_CLASS}>
            <label htmlFor={searchInputId} className={FIELD_LABEL_CLASS}>
              搜索标题、域名、链接或标签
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
                placeholder="例如文档、github.com、待复查…"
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
          </div>

          <div className={FIELD_CLASS}>
            <span className={FIELD_LABEL_CLASS}>扫描目录范围</span>
            <Select
              ariaLabel="选择扫描目录范围"
              disabled={isBusy}
              searchable="auto"
              searchPlaceholder="搜索目录…"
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
              ariaLabel="选择沉睡书签排序方式"
              disabled={isBusy}
              options={SORT_OPTIONS}
              value={sortMode}
              triggerClassName="w-full"
              onValueChange={(nextValue) => {
                if (isDormantSortMode(nextValue)) {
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
                checked={excludeTaggedOrNoted}
                disabled={isBusy}
                aria-label="排除已有标签或笔记"
                onCheckedChange={(checked) => setExcludeTaggedOrNoted(Boolean(checked))}
              />
              <span>排除已有标签或笔记</span>
            </label>

            <label
              className={TOGGLE_ITEM_CLASS}
              title={
                !historyConnected
                  ? '授权本地浏览历史后可用'
                  : historyUnverifiedCount > 0
                    ? '仅显示已核验且从未访问的书签，自动排除「历史未核验」条目'
                    : undefined
              }
            >
              <SwitchControl
                checked={historyConnected && neverVisitedOnly}
                disabled={isBusy || !historyConnected}
                aria-label="仅看从未访问"
                onCheckedChange={(checked) => setNeverVisitedOnly(Boolean(checked))}
              />
              <span>仅看从未访问</span>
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

      <dl className={SUMMARY_GRID_CLASS} aria-label="沉睡书签统计">
        <div className={SUMMARY_CELL_CLASS}>
          <dt className={SUMMARY_LABEL_CLASS}>已扫描书签</dt>
          <dd className={SUMMARY_VALUE_CLASS}>{report.summary.scannedCount}</dd>
        </div>
        <div className={SUMMARY_CELL_CLASS}>
          <dt className={SUMMARY_LABEL_CLASS}>沉睡书签</dt>
          <dd className={SUMMARY_VALUE_CLASS}>{report.summary.dormantCount}</dd>
        </div>
        <div className={SUMMARY_CELL_CLASS}>
          <dt className={SUMMARY_LABEL_CLASS}>
            {historyConnected
              ? historyUnverifiedCount > 0
                ? '从未访问（已核验）'
                : '从未访问'
              : '已排除归档夹'}
          </dt>
          <dd className={SUMMARY_VALUE_CLASS}>
            {historyConnected
              ? report.summary.neverVisitedCount
              : report.summary.archivedFolderExcludedCount}
          </dd>
        </div>
        <div className={SUMMARY_CELL_CLASS}>
          <dt className={SUMMARY_LABEL_CLASS}>最长沉睡</dt>
          <dd className={SUMMARY_VALUE_CLASS}>
            {report.summary.oldestDormantDays > 0 ? `${report.summary.oldestDormantDays} 天` : '0 天'}
          </dd>
        </div>
      </dl>

      <StatusMessage
        className={STATUS_CLASS}
        reserve={RESTING_STATUS_RESERVE}
        tone={statusTone}
      >
        {statusMessage || RESTING_STATUS_RESERVE[0]}
      </StatusMessage>

      <section className={SELECTION_BAR_CLASS} aria-label="沉睡书签批量操作">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Icon
              name="Layers"
              size={15}
              className="shrink-0 text-ds-text-muted"
              aria-hidden="true"
            />
            <strong className="text-sm font-semibold text-ds-text-primary tabular-nums">
              已选 {selectedItems.length} 条书签
            </strong>
            {report.summary.archivedFolderExcludedCount > 0 ? (
              <span className="text-xs text-ds-text-muted">
                已自动排除「{DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE}」中{' '}
                {report.summary.archivedFolderExcludedCount} 条
              </span>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              type="button"
              variant="ghost"
              disabled={isBusy || pageItems.length === 0}
              onClick={() => updateSelection(pageItems, !allPageSelected)}
            >
              {allPageSelected ? '取消当前页全选' : '全选当前页'}
            </Button>
            {hasSelection ? (
              <Button
                size="sm"
                type="button"
                variant="ghost"
                disabled={isBusy}
                onClick={handleClearSelection}
              >
                清空选择
              </Button>
            ) : null}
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

        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            size="sm"
            type="button"
            variant="primary"
            disabled={isBusy || !hasSelection}
            onClick={() => void handleArchiveSelected()}
          >
            <Icon name="ArchiveRestore" size={14} aria-hidden="true" />
            <span>
              {busyAction === 'archiving'
                ? '归档中…'
                : `归档到「${DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE}」`}
            </span>
          </Button>

          <Button
            size="sm"
            type="button"
            variant="secondary"
            disabled={isBusy || !hasSelection}
            onClick={() => void handleTagSelected()}
          >
            <Icon name="Tag" size={14} aria-hidden="true" />
            <span>
              {busyAction === 'tagging'
                ? '添加标签中…'
                : `打「${DEFAULT_DORMANT_REVIEW_TAG}」标签`}
            </span>
          </Button>

          <Button
            size="sm"
            type="button"
            variant="danger"
            disabled={isBusy || !hasSelection}
            onClick={() => {
              if (selectedItems.length > TRASH_CONFIRM_THRESHOLD) {
                setTrashConfirmOpen(true)
                return
              }
              void handleTrashSelected()
            }}
          >
            <Icon name="Trash2" size={14} aria-hidden="true" />
            <span>{busyAction === 'trashing' ? '移入回收站中…' : '移入回收站'}</span>
          </Button>
        </div>
      </section>

      {loadError && !hasLoadedOnce ? (
        <div className="mt-5">
          <OptionEmptyState
            title="无法加载沉睡书签数据"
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
      ) : hasLoadedOnce && report.items.length === 0 ? (
        <div className="mt-5">
          <OptionEmptyState
            title={
              hasActiveFilters
                ? '当前筛选条件下没有沉睡书签'
                : `近 ${AGE_PRESET_LABELS[minAgeDays]} 以上暂无沉睡书签`
            }
            description={
              hasActiveFilters
                ? '可以重置搜索条件、放宽筛选开关或缩短沉睡时长阈值后再次查看。'
                : '书签保持活跃，或尝试切换到更短的沉睡时长阈值（例如 90 天）。'
            }
            actions={
              hasActiveFilters
                ? [
                    {
                      label: '重置筛选',
                      variant: 'secondary',
                      onClick: () => {
                        setSearchQuery('')
                        setScopeFolderId(ALL_FOLDERS_TARGET_ID)
                        setExcludeTaggedOrNoted(false)
                        setNeverVisitedOnly(false)
                      }
                    }
                  ]
                : minAgeDays > 90
                  ? [
                      {
                        label: '切换到 90 天',
                        variant: 'secondary',
                        onClick: () => setMinAgeDays(90)
                      }
                    ]
                  : []
            }
          />
        </div>
      ) : (
        <section className={OPTION_LIST_SECTION_CLASS} aria-label="沉睡书签列表">
          <div className={OPTION_LIST_HEADER_CLASS}>
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              <Checkbox
                checked={allPageSelected}
                disabled={isBusy || pageItems.length === 0}
                label={
                  <span className="text-xs font-medium text-ds-text-secondary">
                    当前页全选（{pageItems.length} 条）
                  </span>
                }
                onCheckedChange={(checked) => updateSelection(pageItems, Boolean(checked))}
              />
              <span className="text-xs text-ds-text-muted tabular-nums">
                {loading && !hasLoadedOnce
                  ? '正在扫描书签…'
                  : `显示第 ${rangeStart}–${rangeEnd} 条，共 ${report.items.length} 条沉睡书签`}
              </span>
            </div>

            {report.items.length > pageItems.length ? (
              <Button
                size="sm"
                type="button"
                variant="ghost"
                disabled={isBusy || allFilteredSelected}
                onClick={() => updateSelection(report.items, true, true)}
              >
                {allFilteredSelected
                  ? `已选中全部筛选结果 (${report.items.length})`
                  : `选中全部筛选结果 (${report.items.length})`}
              </Button>
            ) : null}
          </div>

          <ul className="m-0 list-none divide-y divide-ds-border-subtle p-0">
            {pageItems.map((item) => {
              const isSelected = selectedIdSet.has(item.id)
              const canOpen = isHttpOrHttpsUrl(item.url)
              const visibleTags = item.tags.slice(0, MAX_VISIBLE_TAGS)
              const hiddenTagCount = Math.max(0, item.tags.length - visibleTags.length)
              const isHistoryUnverified = item.historyVerification === 'unverified'

              return (
                <li key={item.id} className={OPTION_LIST_ROW_CLASS}>
                  <div className="flex min-w-0 items-start gap-3">
                    <CheckboxControl
                      checked={isSelected}
                      disabled={isBusy}
                      aria-label={`选择书签 ${item.title}`}
                      className={`${OPTION_RESULT_CHECKBOX_CLASS} mt-0.5`}
                      onCheckedChange={(checked) =>
                        updateSelection([item], Boolean(checked))
                      }
                    />

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <strong className="truncate text-sm font-semibold text-ds-text-primary">
                            {item.title}
                          </strong>
                          <Badge tone={item.dormantDays >= 365 ? 'warning' : 'neutral'}>
                            {formatDormantDaysLabel(item.dormantDays)}
                          </Badge>
                          {isHistoryUnverified ? (
                            <Badge
                              tone="neutral"
                              title="受浏览历史查询上限或接口异常影响未能核验，不会归入「从未访问」"
                            >
                              历史未核验
                            </Badge>
                          ) : item.neverVisited ? (
                            <Badge tone="warning">从未访问</Badge>
                          ) : null}
                          {item.hasNotes ? (
                            <Badge tone="neutral">
                              <Icon name="StickyNote" size={11} className="mr-1" aria-hidden="true" />
                              <span>有笔记</span>
                            </Badge>
                          ) : null}
                        </div>

                        {canOpen ? (
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex shrink-0 items-center gap-1 rounded-ds-xs px-1.5 py-1 text-xs text-ds-text-secondary transition-colors duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-none focus-visible:shadow-ds-focus"
                            aria-label={`在新标签页打开 ${item.title}`}
                          >
                            <Icon name="ExternalLink" size={12} aria-hidden="true" />
                            <span>打开</span>
                          </a>
                        ) : null}
                      </div>

                      <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ds-text-secondary">
                        <span className="inline-flex min-w-0 items-center gap-1 text-ds-text-muted">
                          <Icon
                            name="Folder"
                            size={12}
                            className="shrink-0"
                            aria-hidden="true"
                          />
                          <span className="truncate">{item.folderPath || '未分组'}</span>
                        </span>
                        {item.domain ? (
                          <span className="truncate font-mono text-xs text-ds-text-muted">
                            {item.domain}
                          </span>
                        ) : null}
                        <span className="text-xs text-ds-text-muted tabular-nums">
                          {formatActivitySummary(item)}
                        </span>
                      </div>

                      {visibleTags.length > 0 ? (
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          {visibleTags.map((tagLabel) => (
                            <span key={`${item.id}-${tagLabel}`} className={TAG_CHIP_CLASS}>
                              <Icon
                                name="Tag"
                                size={10}
                                className="shrink-0 text-ds-text-muted"
                                aria-hidden="true"
                              />
                              <span className="truncate">{tagLabel}</span>
                            </span>
                          ))}
                          {hiddenTagCount > 0 ? (
                            <span className={TAG_CHIP_CLASS}>+{hiddenTagCount}</span>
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

      <DialogOverlay
        className="pointer-events-none fixed inset-0 z-30 grid place-items-center p-5"
        open={trashConfirmOpen && hasSelection}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !isBusy) {
            setTrashConfirmOpen(false)
          }
        }}
        modal
        keepMounted={false}
      >
        <DialogBackdrop
          className={OPTIONS_MODAL_BACKDROP_CLASS}
          onClick={() => {
            if (!isBusy) {
              setTrashConfirmOpen(false)
            }
          }}
        />
        <DialogPanel
          layout="centered"
          className={OPTIONS_MODAL_PANEL_CLASS}
          aria-labelledby="dormant-trash-confirm-title"
          aria-describedby="dormant-trash-confirm-copy"
          initialFocus={() => cancelTrashRef.current || true}
        >
          <DialogTitle
            as="h2"
            id="dormant-trash-confirm-title"
            className={OPTIONS_MODAL_TITLE_CLASS}
          >
            确认移入回收站
          </DialogTitle>
          <DialogDescription
            id="dormant-trash-confirm-copy"
            className={OPTIONS_MODAL_COPY_CLASS}
          >
            将把已选的{' '}
            <strong className="font-semibold text-ds-text-primary tabular-nums">
              {selectedItems.length}
            </strong>{' '}
            条沉睡书签移入回收站。操作前会自动创建恢复点，并支持一键撤销。
          </DialogDescription>
          <div className={OPTIONS_MODAL_ACTIONS_CLASS}>
            <Button
              ref={cancelTrashRef}
              className={OPTIONS_MODAL_BUTTON_CLASS}
              type="button"
              variant="secondary"
              disabled={isBusy}
              onClick={() => setTrashConfirmOpen(false)}
            >
              取消
            </Button>
            <Button
              className={OPTIONS_MODAL_BUTTON_CLASS}
              type="button"
              variant="danger"
              disabled={isBusy}
              onClick={() => {
                setTrashConfirmOpen(false)
                void handleTrashSelected()
              }}
            >
              确认移入回收站 ({selectedItems.length})
            </Button>
          </div>
        </DialogPanel>
      </DialogOverlay>
    </div>
  )
}
