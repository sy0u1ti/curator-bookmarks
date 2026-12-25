import { scrollAreaRef } from '../ui/base/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '../ui/base/Button'
import { Checkbox } from '../ui/base/Checkbox'
import { EmptyState } from '../ui/base/EmptyState'
import { Input } from '../ui/base/Input'
import { Select, type SelectOption } from '../ui/base/Select'
import { StableLabel, StatusMessage } from '../ui/base/StatusMessage'
import { StatusPill, type StatusPillTone } from '../ui/base/StatusPill'
import { Surface } from '../ui/base/Surface'
import { ToggleGroup } from '../ui/base/ToggleGroup'
import { Icon } from '../ui/icons/Icon'
import { MotionDisclosure } from '../ui/motion/MotionDisclosure'
import { RollingNumber } from '../ui/motion/RollingNumber'
import { extractBookmarkData } from '../shared/bookmark-tree'
import { getBookmarkTree } from '../shared/bookmarks-api'
import { loadContentSnapshotIndex } from '../shared/content-snapshots'
import { downloadBlobFile } from '../shared/download'
import { buildOriginPatternForLiveTab } from '../shared/live-tab-capture'
import { extractDomain } from '../shared/text'
import { type ArchiveChapterInput, type BundleArchiveFormat } from './archive-formats'
import { ArchiveBundleResultCard } from './ArchiveBundleResultCard'
import {
  executeBundleBuild,
  executeRedownloadBundle,
  executeRetryFailedBundle
} from './archive-bundle-execution'
import {
  T09B_COPY,
  applyCachedChapterTitle,
  areAllVisibleItemsSelected,
  canRetryFailedBundle,
  canSubmitBundleBuild,
  countRetryableFailures,
  createBookmarkFolderDraftItems,
  createBundleRunGuard,
  createOpenTabDraftItems,
  filterBundleItems,
  formatCopyTemplate,
  formatLinkOnlyReasonLine,
  formatSelectionSummary,
  isSameArchivePageUrl,
  moveBundleItem,
  removeBundleItemAndSync,
  sanitizePanelError,
  toggleVisibleItemsSelection,
  type BundleDraftItem,
  type BundleGeneratedArtifact,
  type BundleItemExtractionStatus,
  type BundleResultBanner,
  type BundleSourceMode
} from './archive-bundle-helpers'
import {
  extractSingleBundleItem,
  prepareExtractionResources,
  queryCurrentWindowHttpTabs,
  requestOriginsInGesture,
  requestTabsPermissionInGesture
} from './archive-bundle-runtime'

interface FolderOptionRecord {
  id: string
  path: string
  bookmarkCount: number
}

const SOURCE_ITEMS = [
  { value: 'open-tabs', label: '当前打开标签页' },
  { value: 'bookmark-folder', label: '书签文件夹' }
]

const FORMAT_ITEMS = [
  { value: 'bundle-html', label: '单文件 HTML' },
  { value: 'bundle-markdown', label: '合集 Markdown' }
]

const ITEM_STATUS_RESERVE = [
  T09B_COPY.itemStatusFullText,
  T09B_COPY.itemStatusLinkOnly,
  T09B_COPY.itemStatusExtracting
] as const

function getItemPillConfig(status: BundleItemExtractionStatus): { text: string; tone: StatusPillTone } {
  if (status === 'full-text') return { text: T09B_COPY.itemStatusFullText, tone: 'success' }
  if (status === 'link-only') return { text: T09B_COPY.itemStatusLinkOnly, tone: 'warning' }
  return { text: T09B_COPY.itemStatusExtracting, tone: 'neutral' }
}

export function ArchiveBundlePanel() {
  const [sourceMode, setSourceMode] = useState<BundleSourceMode>('open-tabs')
  const [format, setFormat] = useState<BundleArchiveFormat>('bundle-html')
  const [bundleTitle, setBundleTitle] = useState('网页归档合集')
  const [searchQuery, setSearchQuery] = useState('')
  const [items, setItems] = useState<BundleDraftItem[]>([])
  const [folders, setFolders] = useState<FolderOptionRecord[]>([])
  const [selectedFolderId, setSelectedFolderId] = useState('')
  const [loading, setLoading] = useState(false)
  const [building, setBuilding] = useState(false)
  const [retryingFailed, setRetryingFailed] = useState(false)
  const [progressText, setProgressText] = useState('')
  const [error, setError] = useState('')
  const [resultBanner, setResultBanner] = useState<BundleResultBanner | null>(null)
  const [hasGeneratedPayload, setHasGeneratedPayload] = useState(false)
  const [retryableFailedCount, setRetryableFailedCount] = useState(0)
  const [needsTabsPermission, setNeedsTabsPermission] = useState(false)

  const loadGuardRef = useRef(createBundleRunGuard())
  const buildGuardRef = useRef(createBundleRunGuard())
  const loadingRef = useRef(false)
  const busyRef = useRef(false)
  const itemsRef = useRef<BundleDraftItem[]>([])
  const cachedChaptersRef = useRef(new Map<string, ArchiveChapterInput>())
  const lastBundleItemsRef = useRef<BundleDraftItem[]>([])
  const generatedPayloadRef = useRef<BundleGeneratedArtifact | null>(null)
  const folderCatalogRef = useRef<{
    folders: FolderOptionRecord[]
    bookmarksByFolderId: Map<string, BundleDraftItem[]>
  } | null>(null)

  const updateItemsState = useCallback((updater: (prev: BundleDraftItem[]) => BundleDraftItem[]) => {
    setItems((prev) => {
      const next = updater(prev)
      itemsRef.current = next
      return next
    })
  }, [])

  const setItemsDirect = useCallback((next: BundleDraftItem[]) => {
    itemsRef.current = next
    setItems(next)
  }, [])

  const setLastBundleItems = useCallback((next: BundleDraftItem[]) => {
    lastBundleItemsRef.current = next
    setRetryableFailedCount(countRetryableFailures(next))
  }, [])

  const setLoadingState = useCallback((next: boolean) => {
    loadingRef.current = next
    setLoading(next)
  }, [])

  const invalidateBuildRuns = useCallback((clearCache: boolean) => {
    buildGuardRef.current.invalidate()
    busyRef.current = false
    setBuilding(false)
    setRetryingFailed(false)
    setProgressText('')
    setResultBanner(null)
    setError('')
    generatedPayloadRef.current = null
    setHasGeneratedPayload(false)
    if (clearCache) {
      cachedChaptersRef.current.clear()
      setLastBundleItems([])
    }
  }, [setLastBundleItems])

  const clearFolderCatalog = useCallback(() => {
    folderCatalogRef.current = null
    setFolders([])
    setSelectedFolderId('')
  }, [])

  const applySelectedFolderItems = useCallback((folderId: string) => {
    const catalog = folderCatalogRef.current
    if (!catalog || !folderId) {
      setItemsDirect([])
      return
    }
    const chosen = catalog.folders.find((f) => f.id === folderId)
    if (chosen) {
      setBundleTitle(chosen.path.split('/').pop()?.trim() || chosen.path)
    }
    setItemsDirect((catalog.bookmarksByFolderId.get(folderId) || []).map((item) => ({ ...item })))
  }, [setItemsDirect])

  const loadOpenTabs = useCallback(async (requestPermissionIfNeeded = false) => {
    invalidateBuildRuns(true)
    const loadRunId = loadGuardRef.current.nextRunId()
    setLoadingState(true)
    setItemsDirect([])
    setSearchQuery('')
    try {
      if (requestPermissionIfNeeded) {
        const perm = await requestTabsPermissionInGesture()
        if (!loadGuardRef.current.isActive(loadRunId)) return
        if (perm.apiError) {
          setError(T09B_COPY.permissionApiFailed)
          return
        }
      }
      const tabs = await queryCurrentWindowHttpTabs()
      if (!loadGuardRef.current.isActive(loadRunId)) return
      if (tabs.length === 0) {
        setNeedsTabsPermission(true)
        setItemsDirect([])
      } else {
        setNeedsTabsPermission(false)
        setItemsDirect(createOpenTabDraftItems(tabs))
      }
    } catch (reason) {
      if (!loadGuardRef.current.isActive(loadRunId)) return
      setError(sanitizePanelError(reason, '读取当前窗口标签页失败。'))
    } finally {
      if (loadGuardRef.current.isActive(loadRunId)) {
        setLoadingState(false)
      }
    }
  }, [invalidateBuildRuns, setItemsDirect, setLoadingState])

  const loadFolderOptions = useCallback(async () => {
    invalidateBuildRuns(true)
    const loadRunId = loadGuardRef.current.nextRunId()
    clearFolderCatalog()
    setLoadingState(true)
    setItemsDirect([])
    setSearchQuery('')
    try {
      const [tree, snapshotIndex] = await Promise.all([
        getBookmarkTree(),
        loadContentSnapshotIndex()
      ])
      if (!loadGuardRef.current.isActive(loadRunId)) return
      const root = tree[0]
      if (!root) {
        folderCatalogRef.current = null
        setFolders([])
        setSelectedFolderId('')
        setItemsDirect([])
        return
      }
      const extracted = extractBookmarkData(root)
      const snapshotFlags: Record<string, boolean> = {}
      const rawByFolderId = new Map<string, Array<{ id: string; title: string; url: string; folderPath?: string }>>()
      for (const bm of extracted.bookmarks) {
        if (!/^https?:\/\//i.test(bm.url)) continue
        const snap = snapshotIndex.records[bm.id]
        snapshotFlags[bm.id] = Boolean(
          snap && isSameArchivePageUrl(bm.url, snap.url) && (snap.hasFullText || snap.summary)
        )
        const bucket = rawByFolderId.get(bm.parentId) || []
        bucket.push({ id: bm.id, title: bm.title, url: bm.url, folderPath: bm.path })
        rawByFolderId.set(bm.parentId, bucket)
      }
      const bookmarksByFolderId = new Map<string, BundleDraftItem[]>()
      for (const [folderId, rawList] of rawByFolderId.entries()) {
        bookmarksByFolderId.set(folderId, createBookmarkFolderDraftItems(rawList, snapshotFlags))
      }
      const list: FolderOptionRecord[] = extracted.folders
        .map((folder) => ({
          id: folder.id,
          path: folder.path || folder.title || '未命名文件夹',
          bookmarkCount: bookmarksByFolderId.get(folder.id)?.length || 0
        }))
        .filter((folder) => folder.bookmarkCount > 0)
      folderCatalogRef.current = { folders: list, bookmarksByFolderId }
      setFolders(list)
      setSelectedFolderId((prevId) => {
        const nextId = prevId && list.some((f) => f.id === prevId) ? prevId : (list[0]?.id || '')
        if (nextId) {
          const chosen = list.find((f) => f.id === nextId)
          if (chosen) setBundleTitle(chosen.path.split('/').pop()?.trim() || chosen.path)
          setItemsDirect((bookmarksByFolderId.get(nextId) || []).map((item) => ({ ...item })))
        } else {
          setItemsDirect([])
        }
        return nextId
      })
    } catch (reason) {
      if (!loadGuardRef.current.isActive(loadRunId)) return
      clearFolderCatalog()
      setItemsDirect([])
      setError(sanitizePanelError(reason, '读取书签文件夹失败。'))
    } finally {
      if (loadGuardRef.current.isActive(loadRunId)) {
        setLoadingState(false)
      }
    }
  }, [clearFolderCatalog, invalidateBuildRuns, setItemsDirect, setLoadingState])

  useEffect(() => {
    if (sourceMode === 'open-tabs') {
      void loadOpenTabs(false)
    } else {
      void loadFolderOptions()
    }
  }, [sourceMode, loadOpenTabs, loadFolderOptions])

  const folderSelectOptions: SelectOption[] = useMemo(
    () => folders.map((f) => ({ value: f.id, label: `${f.path}（${f.bookmarkCount} 条）` })),
    [folders]
  )

  const selectedItems = useMemo(() => items.filter((item) => item.selected), [items])
  const visibleItems = useMemo(() => filterBundleItems(items, searchQuery), [items, searchQuery])
  const visibleIds = useMemo(() => visibleItems.map((item) => item.id), [visibleItems])
  const allVisibleSelected = useMemo(() => areAllVisibleItemsSelected(visibleItems), [visibleItems])
  const hasSearchQuery = searchQuery.trim().length > 0
  const isBusy = building || retryingFailed
  const canSubmit = canSubmitBundleBuild({ loading, busy: isBusy, selectedCount: selectedItems.length })

  const updateItemExtractionState = useCallback((
    id: string,
    extractionStatus: BundleItemExtractionStatus,
    failureReason: string
  ) => {
    updateItemsState((prev) => prev.map((row) => (
      row.id === id ? { ...row, extractionStatus, failureReason } : row
    )))
  }, [updateItemsState])

  const resolveLatestTitle = useCallback((id: string, fallbackTitle: string) => {
    const live = itemsRef.current.find((row) => row.id === id)
    return live ? live.title : fallbackTitle
  }, [])

  const handleToggleAll = () => {
    if (loading || isBusy || visibleIds.length === 0) return
    updateItemsState((prev) => toggleVisibleItemsSelection(prev, visibleIds))
  }

  const handleMove = (id: string, delta: -1 | 1) => {
    if (loading || isBusy) return
    updateItemsState((prev) => moveBundleItem(prev, id, delta, visibleIds))
  }

  const handleRemove = (id: string) => {
    if (loading || isBusy) return
    const synced = removeBundleItemAndSync({
      items: itemsRef.current,
      lastBundleItems: lastBundleItemsRef.current,
      cachedChapters: cachedChaptersRef.current,
      resultBanner,
      generatedPayload: generatedPayloadRef.current,
      id
    })
    setLastBundleItems(synced.lastBundleItems)
    generatedPayloadRef.current = synced.generatedPayload
    setHasGeneratedPayload(Boolean(synced.generatedPayload))
    setResultBanner(synced.resultBanner)
    setItemsDirect(synced.items)
  }

  const handleRename = (id: string, nextTitle: string) => {
    if (loading || isBusy) return
    applyCachedChapterTitle(cachedChaptersRef.current, id, nextTitle)
    lastBundleItemsRef.current = lastBundleItemsRef.current.map((row) => (
      row.id === id ? { ...row, title: nextTitle } : row
    ))
    updateItemsState((prev) => prev.map((item) => (item.id === id ? { ...item, title: nextTitle } : item)))
  }

  const handleBuildBundle = async () => {
    const currentSelected = itemsRef.current.filter((item) => item.selected)
    if (!canSubmitBundleBuild({ loading: loadingRef.current, busy: busyRef.current, selectedCount: currentSelected.length })) {
      return
    }
    const buildRunId = buildGuardRef.current.nextRunId()
    busyRef.current = true
    setBuilding(true)
    setRetryingFailed(false)
    setError('')
    setResultBanner(null)
    generatedPayloadRef.current = null
    setHasGeneratedPayload(false)
    setLastBundleItems([])
    setProgressText(`准备打包 ${currentSelected.length} 篇页面…`)

    const targetSnapshot = currentSelected.map((item) => ({ ...item }))
    const targetIds = new Set(targetSnapshot.map((item) => item.id))
    updateItemsState((prev) => prev.map((row) => (
      targetIds.has(row.id) ? { ...row, extractionStatus: 'idle', failureReason: '' } : row
    )))

    try {
      if (sourceMode === 'open-tabs') {
        const origins = targetSnapshot
          .map((item) => buildOriginPatternForLiveTab(item.url))
          .filter(Boolean)
        const perm = await requestOriginsInGesture(origins)
        if (!buildGuardRef.current.isActive(buildRunId)) return
        if (perm.apiError) {
          setError(T09B_COPY.permissionApiFailed)
          setProgressText('')
          return
        }
      }

      const resources = await prepareExtractionResources(targetSnapshot)
      if (!buildGuardRef.current.isActive(buildRunId)) return

      const outcome = await executeBundleBuild({
        runId: buildRunId,
        isRunActive: buildGuardRef.current.isActive,
        items: targetSnapshot,
        bundleTitle,
        format,
        cachedChapters: cachedChaptersRef.current,
        resolveLatestTitle,
        onItemState: (id, status, failureReason) => {
          if (!buildGuardRef.current.isActive(buildRunId)) return
          updateItemExtractionState(id, status, failureReason)
        },
        extractItem: async (item, index, total) => {
          setProgressText(`正在采集第 ${index + 1} / ${total} 篇：${item.title.slice(0, 24)}…`)
          return extractSingleBundleItem(item, resources)
        },
        triggerDownload: (payload) => {
          downloadBlobFile(payload.filename, new Blob([payload.content], { type: payload.mime }))
        }
      })

      if (outcome.stale || !outcome.banner || !outcome.updatedItems) return
      if (!buildGuardRef.current.isActive(buildRunId)) return
      setLastBundleItems(outcome.updatedItems)
      generatedPayloadRef.current = outcome.generatedPayload
      setHasGeneratedPayload(Boolean(outcome.generatedPayload))
      setResultBanner(outcome.banner)
      setProgressText('')
    } catch (reason) {
      if (!buildGuardRef.current.isActive(buildRunId)) return
      setError(sanitizePanelError(reason, '打包归档合集失败，请重试。'))
      setProgressText('')
    } finally {
      if (buildGuardRef.current.isActive(buildRunId)) {
        busyRef.current = false
        setBuilding(false)
      }
    }
  }

  const handleRetryFailed = async () => {
    if (!canRetryFailedBundle({
      loading: loadingRef.current,
      busy: busyRef.current,
      retryableFailedCount: countRetryableFailures(lastBundleItemsRef.current)
    })) {
      return
    }
    const liveById = new Map(itemsRef.current.map((item) => [item.id, item] as const))
    const retryBundleEntries = lastBundleItemsRef.current.map((entry) => {
      const live = liveById.get(entry.id)
      return live ? { ...entry, title: live.title } : { ...entry }
    })
    const failedTargets = retryBundleEntries.filter((entry) => entry.extractionStatus === 'link-only')
    if (failedTargets.length === 0) return

    const buildRunId = buildGuardRef.current.nextRunId()
    busyRef.current = true
    setRetryingFailed(true)
    setError('')
    setProgressText(formatCopyTemplate(T09B_COPY.retryPreparing, { count: failedTargets.length }))

    try {
      const failedOpenTabOrigins = failedTargets
        .filter((item) => item.sourceKind === 'open-tab')
        .map((item) => buildOriginPatternForLiveTab(item.url))
        .filter(Boolean)
      if (failedOpenTabOrigins.length > 0) {
        const perm = await requestOriginsInGesture(failedOpenTabOrigins)
        if (!buildGuardRef.current.isActive(buildRunId)) return
        if (perm.apiError) {
          setError(T09B_COPY.permissionApiFailed)
          setProgressText('')
          return
        }
      }

      const resources = await prepareExtractionResources(failedTargets)
      if (!buildGuardRef.current.isActive(buildRunId)) return

      const outcome = await executeRetryFailedBundle({
        runId: buildRunId,
        isRunActive: buildGuardRef.current.isActive,
        bundleItems: retryBundleEntries,
        bundleTitle,
        format,
        cachedChapters: cachedChaptersRef.current,
        resolveLatestTitle,
        previousBanner: resultBanner,
        previousGeneratedPayload: generatedPayloadRef.current,
        onItemState: (id, status, failureReason) => {
          if (!buildGuardRef.current.isActive(buildRunId)) return
          updateItemExtractionState(id, status, failureReason)
        },
        extractItem: async (item, index, total) => {
          setProgressText(formatCopyTemplate(T09B_COPY.retryProgress, {
            current: index + 1,
            total,
            title: item.title.slice(0, 24)
          }))
          return extractSingleBundleItem(item, resources)
        },
        triggerDownload: (payload) => {
          downloadBlobFile(payload.filename, new Blob([payload.content], { type: payload.mime }))
        }
      })

      if (outcome.stale || !outcome.banner || !outcome.updatedItems) return
      if (!buildGuardRef.current.isActive(buildRunId)) return
      setLastBundleItems(outcome.updatedItems)
      generatedPayloadRef.current = outcome.generatedPayload
      setHasGeneratedPayload(Boolean(outcome.generatedPayload))
      setResultBanner(outcome.banner)
      setProgressText('')
    } catch (reason) {
      if (!buildGuardRef.current.isActive(buildRunId)) return
      setError(sanitizePanelError(reason, T09B_COPY.retryUnexpectedFailed))
      setProgressText('')
    } finally {
      if (buildGuardRef.current.isActive(buildRunId)) {
        busyRef.current = false
        setRetryingFailed(false)
      }
    }
  }

  const handleRedownload = async () => {
    const payload = generatedPayloadRef.current
    if (loadingRef.current || busyRef.current || !payload) return
    const buildRunId = buildGuardRef.current.nextRunId()
    busyRef.current = true
    setError('')
    try {
      const outcome = await executeRedownloadBundle({
        generatedPayload: payload,
        triggerDownload: (target) => {
          downloadBlobFile(target.filename, new Blob([target.content], { type: target.mime }))
        }
      })
      if (!buildGuardRef.current.isActive(buildRunId)) return
      generatedPayloadRef.current = outcome.generatedPayload
      setHasGeneratedPayload(Boolean(outcome.generatedPayload))
      setResultBanner(outcome.banner)
    } finally {
      if (buildGuardRef.current.isActive(buildRunId)) {
        busyRef.current = false
      }
    }
  }

  return (
    <Surface as="section" className="@container/bundle grid min-w-0 grid-cols-1 gap-5 rounded-ds-lg bg-ds-surface-1 p-4 sm:p-6" aria-label="多页带目录打包归档">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="shrink-0 text-xs font-medium text-ds-text-secondary">打包来源</span>
          <ToggleGroup
            slidingIndicator
            value={sourceMode}
            onValueChange={(vals) => {
              const next = vals[0]
              if ((next === 'open-tabs' || next === 'bookmark-folder') && next !== sourceMode) {
                loadGuardRef.current.invalidate()
                invalidateBuildRuns(true)
                clearFolderCatalog()
                setLoadingState(true)
                setItemsDirect([])
                setSearchQuery('')
                setSourceMode(next)
              }
            }}
            items={SOURCE_ITEMS}
            className="max-w-full @max-[360px]/bundle:w-full"
            itemClassName="whitespace-nowrap @max-[360px]/bundle:px-1"
            aria-label="选择打包来源"
          />
        </div>
        <span className="text-xs text-ds-text-muted">导出前支持勾选、改章节名和上下调整顺序</span>
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-3">
        <div className="grid grid-cols-1 gap-3 @min-[500px]/bundle:grid-cols-2">
          <label className="grid gap-1 text-xs font-medium text-ds-text-secondary">
            <span>合集标题</span>
            <Input
              id="archive-bundle-title"
              value={bundleTitle}
              disabled={isBusy}
              onChange={(event) => setBundleTitle(event.target.value)}
              placeholder="例如：架构研究资料合集"
            />
          </label>
          <div className="grid gap-1 text-xs font-medium text-ds-text-secondary">
            <span>导出格式</span>
            <ToggleGroup
              slidingIndicator
              value={format}
              onValueChange={(vals) => {
                const next = vals[0]
                if ((next === 'bundle-html' || next === 'bundle-markdown') && next !== format) {
                  invalidateBuildRuns(false)
                  updateItemsState((prev) => prev.map((row) => (
                    row.extractionStatus === 'extracting' ? { ...row, extractionStatus: 'idle' } : row
                  )))
                  setFormat(next)
                }
              }}
              items={FORMAT_ITEMS}
              className="grid h-9 w-full grid-cols-2"
              itemClassName="justify-center whitespace-nowrap px-1 text-xs"
              aria-label="选择合集导出格式"
            />
          </div>
        </div>

        {sourceMode === 'bookmark-folder' ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-ds-text-secondary">选择文件夹</span>
            <Select
              id="archive-bundle-folder-select"
              ariaLabel="选择要打包的书签文件夹"
              disabled={loading || isBusy}
              value={selectedFolderId}
              options={folderSelectOptions.length ? folderSelectOptions : [{ value: '', label: '暂无可用文件夹' }]}
              onValueChange={(nextId) => {
                const resolved = String(nextId || '')
                loadGuardRef.current.invalidate()
                invalidateBuildRuns(true)
                setSearchQuery('')
                setSelectedFolderId(resolved)
                applySelectedFolderItems(resolved)
              }}
              className="min-w-0 flex-[1_1_220px]"
            />
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-ds-text-muted">
              {needsTabsPermission
                ? '尚未读取到其他标签页，点击右侧按钮授权读取当前窗口标签页列表。'
                : T09B_COPY.defaultUnselectedHint}
            </span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={loading || isBusy}
              onClick={() => void loadOpenTabs(true)}
            >
              <Icon name="RefreshCw" size={13} aria-hidden="true" />
              <StableLabel
                text={needsTabsPermission ? '授权并读取标签页' : '刷新标签页列表'}
                reserve={['授权并读取标签页', '刷新标签页列表']}
              />
            </Button>
          </div>
        )}
      </div>

      <div className="relative grid min-w-0 grid-cols-1 gap-2">
        {sourceMode === 'bookmark-folder' && items.length > 0 ? (
          <p className="m-0 text-xs text-ds-text-muted">{T09B_COPY.defaultUnselectedHint}</p>
        ) : null}

        {!loading && items.length > 0 ? (
          <div className="relative min-w-0">
            <span className="pointer-events-none absolute inset-y-0 start-3 flex items-center text-ds-text-muted" aria-hidden="true">
              <Icon name="Search" size={14} />
            </span>
            <Input
              id="archive-bundle-search"
              size="sm"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={T09B_COPY.searchPlaceholder}
              aria-label={T09B_COPY.searchAria}
              className="ps-8 pe-20 text-xs"
            />
            {searchQuery.length > 0 ? (
              <Button
                id="archive-bundle-search-clear"
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setSearchQuery('')}
                className="absolute end-1 top-1/2 h-6 -translate-y-1/2 whitespace-nowrap px-2 text-xs"
              >
                {T09B_COPY.searchClearButton}
              </Button>
            ) : null}
          </div>
        ) : null}

        <div className="flex items-baseline justify-between gap-2">
          <span
            data-bundle-selection-summary="true"
            className="text-xs font-medium tabular-nums text-ds-text-secondary"
          >
            <RollingNumber
              text={formatSelectionSummary(selectedItems.length, items.length)}
              numericValue={selectedItems.length || items.length}
            />
          </span>
          {items.length > 0 ? (
            <Button
              id="archive-bundle-toggle-all"
              type="button"
              size="sm"
              variant="ghost"
              disabled={loading || visibleItems.length === 0 || isBusy}
              className="shrink-0 whitespace-nowrap"
              onClick={handleToggleAll}
            >
              <StableLabel
                text={allVisibleSelected ? '取消全选' : '全选'}
                reserve={['取消全选', '全选']}
              />
            </Button>
          ) : null}
        </div>

        {loading ? (
          <div className="py-3 text-xs text-ds-text-muted">
            正在加载页面清单…
          </div>
        ) : items.length === 0 ? (
          <div className="py-3 text-xs text-ds-text-muted">
            {sourceMode === 'open-tabs'
              ? '当前窗口暂无可打包的 HTTP/HTTPS 标签页。'
              : '该文件夹暂无可打包的书签。'}
          </div>
        ) : hasSearchQuery && visibleItems.length === 0 ? (
          <EmptyState
            size="card"
            icon="Search"
            live
            title={T09B_COPY.searchEmptyTitle}
            description={formatCopyTemplate(T09B_COPY.searchEmptyDesc, { query: searchQuery.trim() })}
            actions={
              <Button type="button" size="sm" variant="secondary" onClick={() => setSearchQuery('')}>
                {T09B_COPY.searchClearButton}
              </Button>
            }
          />
        ) : (
          <ul
            ref={scrollAreaRef}
            aria-label="合集章节"
            className="ds-scrollbar m-0 grid max-h-[320px] min-w-0 grid-cols-1 list-none divide-y divide-ds-border-subtle overflow-y-auto overscroll-contain p-0"
          >
            {visibleItems.map((item, visibleIndex) => {
              const pill = getItemPillConfig(item.extractionStatus)
              const reasonLine = item.extractionStatus === 'link-only' && item.failureReason
                ? formatLinkOnlyReasonLine(item.failureReason)
                : ''
              return (
                <li
                  key={item.id}
                  data-bundle-item-id={item.id}
                  data-extraction-status={item.extractionStatus}
                  className="grid min-w-0 grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 py-2.5 ps-1 @max-[410px]/bundle:grid-cols-[auto_auto_minmax(0,1fr)] @max-[410px]/bundle:items-baseline"
                >
                  <Checkbox
                    id={`bundle-item-${item.id}`}
                    checked={item.selected}
                    disabled={loading || isBusy}
                    onCheckedChange={(checked) =>
                      updateItemsState((prev) =>
                        prev.map((row) => (row.id === item.id ? { ...row, selected: Boolean(checked) } : row))
                      )
                    }
                    aria-label={`选择 ${item.title}`}
                  />
                  <span className="min-w-5 text-end font-mono text-xs tabular-nums text-ds-text-muted">
                    {String(visibleIndex + 1).padStart(2, '0')}
                  </span>
                  <div className="grid min-w-0 grid-cols-1 gap-1">
                    <input
                      type="text"
                      value={item.title}
                      title={item.title}
                      disabled={loading || isBusy}
                      aria-label={`第 ${visibleIndex + 1} 篇章节标题`}
                      onChange={(event) => handleRename(item.id, event.target.value)}
                      className="h-7 w-full min-w-0 rounded-ds-xs border border-transparent bg-transparent px-1 text-xs font-medium text-ds-text-primary outline-none transition-colors duration-ds-fast hover:border-ds-border-subtle focus:border-ds-accent focus:bg-ds-app disabled:opacity-60"
                    />
                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 ps-1 text-[11px] text-ds-text-muted">
                      <span className="min-w-0 [overflow-wrap:anywhere]">{extractDomain(item.url)}</span>
                      {item.folderPath ? (
                        <span className="min-w-0 [overflow-wrap:anywhere]">{item.folderPath}</span>
                      ) : null}
                      <span className="text-[11px] text-ds-text-secondary">
                        {item.sourceKind === 'open-tab'
                          ? '打开标签页实时抓取'
                          : item.hasLocalSnapshot
                            ? '含本地快照'
                            : '仅链接/摘要'}
                      </span>
                    </div>
                    <MotionDisclosure open={item.extractionStatus !== 'idle'}>
                      <div className="grid gap-1 ps-1 pt-0.5">
                        <div>
                          <StatusPill
                            tone={pill.tone}
                            text={pill.text}
                            reserve={ITEM_STATUS_RESERVE}
                            title={reasonLine || undefined}
                          />
                        </div>
                        {reasonLine ? (
                          <p className="m-0 text-[11px] leading-snug text-ds-warning-text [overflow-wrap:anywhere]">
                            {reasonLine}
                          </p>
                        ) : null}
                      </div>
                    </MotionDisclosure>
                  </div>
                  <div className="flex items-center justify-self-end gap-1 @max-[410px]/bundle:col-span-full">
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      disabled={visibleIndex === 0 || loading || isBusy}
                      title="上移"
                      aria-label={`上移第 ${visibleIndex + 1} 篇`}
                      onClick={() => handleMove(item.id, -1)}
                    >
                      <Icon name="ArrowUp" size={13} aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      disabled={visibleIndex === visibleItems.length - 1 || loading || isBusy}
                      title="下移"
                      aria-label={`下移第 ${visibleIndex + 1} 篇`}
                      onClick={() => handleMove(item.id, 1)}
                    >
                      <Icon name="ArrowDown" size={13} aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      disabled={loading || isBusy}
                      title="移除"
                      aria-label={`移除第 ${visibleIndex + 1} 篇`}
                      onClick={() => handleRemove(item.id)}
                    >
                      <Icon name="X" size={13} aria-hidden="true" />
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <ArchiveBundleResultCard
        resultBanner={resultBanner}
        hasGeneratedPayload={hasGeneratedPayload}
        retryableFailedCount={retryableFailedCount}
        loading={loading}
        isBusy={isBusy}
        retryingFailed={retryingFailed}
        onRedownload={() => void handleRedownload()}
        onRetryFailed={() => void handleRetryFailed()}
      />

      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-t border-ds-border-subtle pt-4 @max-[420px]/bundle:grid-cols-1">
        <div className="min-w-0">
          <StatusMessage
            lines={2}
            tone={error ? 'error' : 'neutral'}
            className="text-xs"
          >
            {error
              ? error
              : progressText
                ? progressText
                : '共享样式去重封装，全程本地生成不上传任何服务器。'}
          </StatusMessage>
        </div>
        <Button
          id="archive-bundle-export-btn"
          className="justify-self-end"
          type="button"
          variant="primary"
          disabled={!canSubmit}
          onClick={() => void handleBuildBundle()}
        >
          <span className="t-icon-swap" data-state={building ? 'b' : 'a'}>
            <span className="t-icon" data-icon="a"><Icon name="Download" size={14} aria-hidden="true" /></span>
            <span className="t-icon" data-icon="b"><Icon name="LoaderCircle" size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /></span>
          </span>
          <StableLabel text={building ? '正在打包合集…' : '打包并下载合集'} reserve={['正在打包合集…', '打包并下载合集']} />
        </Button>
      </div>
    </Surface>
  )
}
