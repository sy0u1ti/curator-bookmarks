import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import {
  computeBookmarkLibraryOverview,
  type BookmarkLibraryInsights,
  type StaleBookmarksSummary
} from '../../shared/bookmark-insights.js'
import { loadBookmarkTagIndex } from '../../shared/bookmark-tags.js'
import { extractBookmarkData } from '../../shared/bookmark-tree.js'
import { getBookmarkTree } from '../../shared/bookmarks-api.js'
import { getLocalStorage } from '../../shared/storage.js'
import { STORAGE_KEYS } from '../../shared/constants.js'
import { collectNewTabShortcutFolderIds } from '../../shared/duplicate-scope.js'
import { buildBookmarkManagerHash } from '../../shared/extension-surfaces.js'
import { isSafeHttpUrl } from '../../shared/url-bulk-replace.js'
import { Badge, type BadgeTone } from '../../ui/base/Badge'
import { Button } from '../../ui/base/Button'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { Icon } from '../../ui/icons/Icon'
import type { IconName } from '../../ui/icons/icon-map'
import {
  navigateToOptionsSectionHash,
  readOptionsSectionAnchor,
  readOptionsSectionKey,
  subscribeToOptionsSectionChanges
} from '../options-section-store.js'
import { captureOptionsNavigationSource } from '../options-title-continuity'
import {
  subscribeToBookmarkLibraryChanges
} from '../sections/power-toolbox.js'
import {
  OPTION_LIST_HEADER_CLASS,
  OPTION_LIST_ROW_CLASS,
  OPTION_LIST_SECTION_CLASS,
  OPTION_PANEL_CLASS,
  OPTION_TOOL_PANEL_CLASS
} from './option-layout-classes.js'
import { OptionEmptyState } from './OptionEmptyState.js'
import { OptionPanelHeader } from './OptionPanelHeader.js'
import {
  OptionsSegmentedTabs,
  OptionsSubPanelLoading,
  type OptionsSegmentedTabItem
} from './OptionsSegmentedTabs.js'
import { useDirectionalPanelEntrance } from '../../ui/motion/useTabSlideDirection'

const LazyTagManagerPanel = lazy(() =>
  import('./TagManagerPanel.js').then((module) => ({ default: module.TagManagerPanel }))
)
const LazyHighlightsLibraryPanel = lazy(() =>
  import('./HighlightsLibraryPanel.js').then((module) => ({
    default: module.HighlightsLibraryPanel
  }))
)

interface InsightsViewData {
  insights: BookmarkLibraryInsights
  staleSummary: StaleBookmarksSummary
  trackingUrlCount: number
  trackingParamCount: number
  loadedAt: number
}

export interface BookmarkInsightsSectionProps {
  active?: boolean
}

const TAG_STORAGE_DEBOUNCE_MS = 180

interface MaintenanceShortcut {
  id: string
  label: string
  detail: string
  countLabel: string
  hash: string
  icon: IconName
  tone: BadgeTone
}

interface FolderTreeMetrics {
  directBookmarkCount: number
  subtreeBookmarkCount: number
  childFolderCount: number
}

function collectFolderTreeMetrics(
  nodes: readonly chrome.bookmarks.BookmarkTreeNode[]
): Map<string, FolderTreeMetrics> {
  const metricsById = new Map<string, FolderTreeMetrics>()

  function walkNode(node: chrome.bookmarks.BookmarkTreeNode): number {
    if (node.url) {
      return 1
    }

    let directBookmarkCount = 0
    let subtreeBookmarkCount = 0
    let childFolderCount = 0

    for (const childNode of node.children || []) {
      if (childNode.url) {
        directBookmarkCount += 1
        subtreeBookmarkCount += 1
      } else {
        childFolderCount += 1
        subtreeBookmarkCount += walkNode(childNode)
      }
    }

    metricsById.set(String(node.id), {
      directBookmarkCount,
      subtreeBookmarkCount,
      childFolderCount
    })
    return subtreeBookmarkCount
  }

  for (const rootNode of nodes) {
    walkNode(rootNode)
  }

  return metricsById
}

const TOOLBAR_CLASS =
  'mt-5 flex flex-wrap items-center justify-between gap-3 max-[760px]:mt-4'
type InsightsTab = 'overview' | 'tags' | 'highlights'
const INSIGHTS_TAB_ORDER: readonly InsightsTab[] = ['overview', 'tags', 'highlights']
const INSIGHTS_TAB_ITEMS: readonly OptionsSegmentedTabItem<InsightsTab>[] = [
  {
    value: 'overview',
    label: '健康总览',
    tabId: 'insights-tab-overview',
    panelId: 'insights-overview-panel'
  },
  {
    value: 'tags',
    label: '标签管理',
    tabId: 'insights-tab-tags',
    panelId: 'insights-tags-panel'
  },
  {
    value: 'highlights',
    label: '摘录与笔记',
    tabId: 'insights-tab-highlights',
    panelId: 'insights-highlights-panel'
  }
]

function resolveInsightsTabFromAnchor(anchor: string): InsightsTab {
  if (anchor === 'tags') {
    return 'tags'
  }
  if (anchor === 'highlights') {
    return 'highlights'
  }
  return 'overview'
}
const STATUS_TEXT_CLASS =
  'm-0 min-w-0 flex-1 text-xs leading-[1.5] text-ds-text-secondary [overflow-wrap:anywhere]'
const KPI_GRID_CLASS =
  'options-interactive-surface m-0 mt-5 grid grid-cols-5 gap-px overflow-hidden rounded-ds-lg border border-ds-border-subtle bg-ds-border-subtle max-[960px]:grid-cols-3 max-[600px]:grid-cols-2'
const KPI_CELL_CLASS =
  'grid content-start gap-1.5 bg-ds-surface-1 px-5 py-4 transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-surface-2/60 max-[760px]:px-4'
const KPI_LABEL_CLASS = 'block text-xs font-medium leading-4 text-ds-text-muted'
const KPI_VALUE_CLASS =
  'm-0 text-2xl font-semibold leading-none tracking-[-0.03em] text-ds-text-primary tabular-nums'
const KPI_META_CLASS = 'm-0 text-xs leading-4 text-ds-text-secondary tabular-nums'
const HEALTH_CARD_CLASS = `${OPTION_TOOL_PANEL_CLASS} mt-5`
const SHORTCUT_GRID_CLASS =
  'mt-4 grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3 max-[760px]:grid-cols-1'
const SHORTCUT_BUTTON_CLASS = [
  'group flex min-w-0 items-center justify-between gap-3 rounded-ds-md border border-transparent bg-ds-surface-2/65 px-4 py-3 text-left shadow-[inset_0_1px_0_rgba(255,255,255,0.045)]',
  'transition-[background-color,border-color,box-shadow] duration-ds-fast ease-ds-standard hover:border-ds-border-subtle hover:bg-ds-surface-2 hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]',
  'focus-visible:outline-none focus-visible:border-ds-focus focus-visible:shadow-ds-focus'
].join(' ')
const TWO_COL_GRID_CLASS =
  'mt-5 grid grid-cols-2 gap-5 max-[960px]:grid-cols-1 max-[760px]:gap-4'
const RANK_BUTTON_CLASS = [
  'block w-full min-w-0 bg-transparent px-5 py-3 text-left transition-colors duration-ds-fast ease-ds-standard',
  'hover:bg-ds-hover/50 focus-visible:outline-none focus-visible:bg-ds-hover/70 max-[760px]:px-4'
].join(' ')

const DEFAULT_STATUS_TEXT = '数据基于本地书签树与标签索引实时计算。'
const RESTING_STATUS_RESERVE = [
  `上次刷新 00:00:00 · ${DEFAULT_STATUS_TEXT}`
] as const

function getHealthMeta(score: number): {
  label: string
  tone: BadgeTone
  barClass: string
} {
  if (score >= 80) {
    return {
      label: '状态健康',
      tone: 'success',
      barClass: 'bg-ds-success'
    }
  }
  if (score >= 55) {
    return {
      label: '建议维护',
      tone: 'warning',
      barClass: 'bg-ds-warning'
    }
  }
  return {
    label: '需要整理',
    tone: 'danger',
    barClass: 'bg-ds-danger'
  }
}

function formatLoadedTime(timestamp: number): string {
  const date = new Date(timestamp)
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  const seconds = String(date.getSeconds()).padStart(2, '0')
  return `上次刷新 ${hours}:${minutes}:${seconds}`
}

function formatShortMonthLabel(monthKey: string): string {
  const parts = monthKey.split('-')
  if (parts.length !== 2) {
    return monthKey
  }
  return `${parts[0].slice(2)}/${parts[1]}`
}

const SKELETON_KPI_ITEMS = [0, 1, 2, 3, 4] as const
const SKELETON_RANK_ROWS = [0, 1, 2, 3, 4] as const
const SKELETON_MONTH_BARS = [42, 68, 52, 84, 60, 74, 48, 90, 56, 66, 78, 62] as const
const SKELETON_STALE_ROWS = [0, 1, 2, 3] as const

function InsightsOverviewSkeleton() {
  return (
    <div aria-hidden="true" data-insights-skeleton="true">
      <section className={`${HEALTH_CARD_CLASS} min-h-[168px]`}>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3.5">
            <div className="curator-skeleton-shimmer size-11 shrink-0 rounded-ds-sm bg-ds-surface-2" />
            <div className="grid gap-2">
              <div className="curator-skeleton-shimmer h-4 w-32 rounded-ds-xs bg-ds-surface-2" />
              <div className="curator-skeleton-shimmer h-3 w-56 rounded-ds-xs bg-ds-surface-2" />
            </div>
          </div>
          <div className="h-8 w-20 rounded-ds-xs bg-ds-surface-2" />
        </div>
        <div className="mt-4 h-2 w-full rounded-full bg-ds-surface-3" />
        <div className="mt-4 border-t border-ds-border-subtle pt-4">
          <div className="h-3.5 w-24 rounded-ds-xs bg-ds-surface-2" />
          <div className={SHORTCUT_GRID_CLASS}>
            <div className="h-[58px] rounded-ds-sm border border-ds-border-subtle bg-ds-surface-2/50" />
            <div className="h-[58px] rounded-ds-sm border border-ds-border-subtle bg-ds-surface-2/50" />
          </div>
        </div>
      </section>

      <div className={KPI_GRID_CLASS}>
        {SKELETON_KPI_ITEMS.map((itemIndex) => (
          <div key={itemIndex} className={`${KPI_CELL_CLASS} min-h-[96px]`}>
            <div className="curator-skeleton-shimmer h-3 w-16 rounded-ds-xs bg-ds-surface-2" />
            <div className="curator-skeleton-shimmer h-7 w-14 rounded-ds-xs bg-ds-surface-2" />
            <div className="curator-skeleton-shimmer h-3 w-20 rounded-ds-xs bg-ds-surface-2" />
          </div>
        ))}
      </div>

      <div className={TWO_COL_GRID_CLASS}>
        {[0, 1].map((panelIndex) => (
          <section key={panelIndex} className={`${OPTION_LIST_SECTION_CLASS} mt-0 min-h-[348px]`}>
            <div className={OPTION_LIST_HEADER_CLASS}>
              <div className="grid gap-1.5">
                <div className="h-4 w-24 rounded-ds-xs bg-ds-surface-2" />
                <div className="h-3 w-40 rounded-ds-xs bg-ds-surface-2" />
              </div>
              <div className="h-5 w-12 rounded-ds-full bg-ds-surface-2" />
            </div>
            <div className="flex flex-col divide-y divide-ds-border-subtle">
              {SKELETON_RANK_ROWS.map((rowIndex) => (
                <div key={rowIndex} className="grid gap-2 px-5 py-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="h-3.5 w-36 rounded-ds-xs bg-ds-surface-2" />
                    <div className="h-3 w-14 rounded-ds-xs bg-ds-surface-2" />
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-ds-surface-3" />
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>

      <section className={`${OPTION_TOOL_PANEL_CLASS} min-h-[212px]`}>
        <div className="flex items-center justify-between gap-2">
          <div className="grid gap-1.5">
            <div className="h-4 w-24 rounded-ds-xs bg-ds-surface-2" />
            <div className="h-3 w-36 rounded-ds-xs bg-ds-surface-2" />
          </div>
          <div className="h-3.5 w-20 rounded-ds-xs bg-ds-surface-2" />
        </div>
        <div className="mt-4 grid grid-cols-12 items-end gap-2 pt-3">
          {SKELETON_MONTH_BARS.map((barHeight, barIndex) => (
            <div key={barIndex} className="flex flex-col items-center gap-1.5">
              <div className="flex h-[112px] w-full items-end">
                <div
                  className="w-full rounded-t-ds-xs bg-ds-surface-2"
                  style={{ height: `${barHeight}%` }}
                />
              </div>
              <div className="h-3 w-8 rounded-ds-xs bg-ds-surface-2" />
            </div>
          ))}
        </div>
      </section>

      <section className={`${OPTION_LIST_SECTION_CLASS} min-h-[296px]`}>
        <div className={OPTION_LIST_HEADER_CLASS}>
          <div className="grid gap-1.5">
            <div className="h-4 w-28 rounded-ds-xs bg-ds-surface-2" />
            <div className="h-3 w-52 rounded-ds-xs bg-ds-surface-2" />
          </div>
          <div className="h-5 w-16 rounded-ds-full bg-ds-surface-2" />
        </div>
        <div className="flex flex-col divide-y divide-ds-border-subtle">
          {SKELETON_STALE_ROWS.map((rowIndex) => (
            <div
              key={rowIndex}
              className="flex items-center justify-between gap-3 px-5 py-3.5 max-[760px]:px-4"
            >
              <div className="grid min-w-0 flex-1 gap-1.5">
                <div className="h-3.5 w-48 rounded-ds-xs bg-ds-surface-2" />
                <div className="h-3 w-32 rounded-ds-xs bg-ds-surface-2" />
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <div className="h-5 w-14 rounded-ds-full bg-ds-surface-2" />
                <div className="h-7 w-16 rounded-ds-sm bg-ds-surface-2" />
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}

export function BookmarkInsightsSection({ active = true }: BookmarkInsightsSectionProps = {}) {
  const initialAnchor = readOptionsSectionKey() === 'insights' ? readOptionsSectionAnchor() : ''
  const initialTab = resolveInsightsTabFromAnchor(initialAnchor)
  const [activeTab, setActiveTab] = useState<InsightsTab>(initialTab)
  const [hasVisitedOverview, setHasVisitedOverview] = useState<boolean>(
    () => initialTab === 'overview'
  )
  const [hasVisitedTags, setHasVisitedTags] = useState<boolean>(
    () => initialTab === 'tags'
  )
  const [hasVisitedHighlights, setHasVisitedHighlights] = useState<boolean>(
    () => initialTab === 'highlights'
  )
  const [viewData, setViewData] = useState<InsightsViewData | null>(null)
  const [loading, setLoading] = useState(
    () => active && initialTab === 'overview'
  )
  const [errorMessage, setErrorMessage] = useState('')
  const scanVersionRef = useRef(0)
  const mountedRef = useRef(true)
  const hasViewDataRef = useRef(false)
  const isOverviewActiveRef = useRef<boolean>(active && activeTab === 'overview')
  const needsOverviewRefreshRef = useRef(true)
  const tagStorageDebounceTimerRef = useRef<number | null>(null)
  hasViewDataRef.current = viewData !== null

  const isOverviewActive = active && activeTab === 'overview'
  const isTagsActive = active && activeTab === 'tags'
  const isHighlightsActive = active && activeTab === 'highlights'

  useEffect(() => {
    const syncTabFromHash = () => {
      if (readOptionsSectionKey() !== 'insights') {
        return
      }
      const anchor = readOptionsSectionAnchor()
      if (anchor === 'tags') {
        setActiveTab('tags')
        setHasVisitedTags(true)
      } else if (anchor === 'highlights') {
        setActiveTab('highlights')
        setHasVisitedHighlights(true)
      } else if (!anchor || anchor === 'overview') {
        setActiveTab('overview')
        setHasVisitedOverview(true)
        if (!hasViewDataRef.current && needsOverviewRefreshRef.current) {
          setLoading(true)
        }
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

  const handleSelectTab = useCallback((nextTab: InsightsTab) => {
    setActiveTab(nextTab)
    if (nextTab === 'tags') {
      setHasVisitedTags(true)
    } else if (nextTab === 'highlights') {
      setHasVisitedHighlights(true)
    } else {
      setHasVisitedOverview(true)
      if (!hasViewDataRef.current && needsOverviewRefreshRef.current) {
        setLoading(true)
      }
    }
    const nextHash =
      nextTab === 'tags'
        ? '#insights:tags'
        : nextTab === 'highlights'
          ? '#insights:highlights'
          : '#insights'
    navigateToOptionsSectionHash(nextHash, { revealTarget: false })
  }, [])

  const loadInsights = useCallback(async () => {
    const currentScanVersion = ++scanVersionRef.current
    setLoading(true)
    setErrorMessage('')
    try {
      const [tree, tagIndex, newTabStorage] = await Promise.all([
        getBookmarkTree(),
        loadBookmarkTagIndex(),
        getLocalStorage([STORAGE_KEYS.newTabFolderSettings])
      ])
      if (!mountedRef.current || currentScanVersion !== scanVersionRef.current) {
        return
      }
      const extracted = extractBookmarkData(tree[0])
      const loadedAt = Date.now()
      const { bookmarks, folders } = extracted
      const folderMetricsById = collectFolderTreeMetrics(tree)
      const mappedFolders = folders.map((folder) => {
        const treeMetrics = folderMetricsById.get(folder.id)
        const directBookmarkCount = treeMetrics?.directBookmarkCount ?? folder.bookmarkCount
        const subtreeBookmarkCount = treeMetrics?.subtreeBookmarkCount ?? folder.bookmarkCount
        const childFolderCount = treeMetrics?.childFolderCount ?? folder.folderCount
        return {
          id: folder.id,
          title: folder.title,
          path: folder.path,
          depth: folder.depth,
          bookmarkCount: directBookmarkCount,
          directBookmarkCount,
          subtreeBookmarkCount,
          childFolderCount
        }
      })

      const overview = computeBookmarkLibraryOverview({
        bookmarks,
        folders: mappedFolders,
        duplicateExcludedFolderIds: collectNewTabShortcutFolderIds(
          tree[0],
          newTabStorage[STORAGE_KEYS.newTabFolderSettings]
        ),
        tagRecords: tagIndex.records,
        now: loadedAt
      })

      setViewData({
        insights: overview.insights,
        staleSummary: overview.staleSummary,
        trackingUrlCount: overview.trackingUrlCount,
        trackingParamCount: overview.trackingParamCount,
        loadedAt
      })
      needsOverviewRefreshRef.current = false
    } catch (error) {
      if (!mountedRef.current || currentScanVersion !== scanVersionRef.current) {
        return
      }
      setErrorMessage(error instanceof Error ? error.message : '书签库洞察计算失败，请稍后重试。')
    } finally {
      if (mountedRef.current && currentScanVersion === scanVersionRef.current) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    const unsubscribe = subscribeToBookmarkLibraryChanges(() => {
      if (!mountedRef.current) {
        return
      }
      if (isOverviewActiveRef.current) {
        void loadInsights()
      } else {
        needsOverviewRefreshRef.current = true
      }
    })

    const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome
    const storageOnChanged = chromeApi?.storage?.onChanged
    const handleStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (
        !mountedRef.current ||
        areaName !== 'local' ||
        !(STORAGE_KEYS.bookmarkTagIndex in changes)
      ) {
        return
      }
      if (!isOverviewActiveRef.current) {
        needsOverviewRefreshRef.current = true
        return
      }
      if (tagStorageDebounceTimerRef.current !== null) {
        window.clearTimeout(tagStorageDebounceTimerRef.current)
      }
      tagStorageDebounceTimerRef.current = window.setTimeout(() => {
        tagStorageDebounceTimerRef.current = null
        if (!mountedRef.current) {
          return
        }
        if (isOverviewActiveRef.current) {
          void loadInsights()
        } else {
          needsOverviewRefreshRef.current = true
        }
      }, TAG_STORAGE_DEBOUNCE_MS)
    }
    storageOnChanged?.addListener(handleStorageChange)

    return () => {
      mountedRef.current = false
      scanVersionRef.current += 1
      if (tagStorageDebounceTimerRef.current !== null) {
        window.clearTimeout(tagStorageDebounceTimerRef.current)
        tagStorageDebounceTimerRef.current = null
      }
      unsubscribe()
      storageOnChanged?.removeListener(handleStorageChange)
    }
  }, [loadInsights])

  useEffect(() => {
    isOverviewActiveRef.current = isOverviewActive
    if (isOverviewActive) {
      setHasVisitedOverview(true)
      if (needsOverviewRefreshRef.current) {
        needsOverviewRefreshRef.current = false
        void loadInsights()
      }
    } else if (isTagsActive) {
      setHasVisitedTags(true)
    } else if (isHighlightsActive) {
      setHasVisitedHighlights(true)
    }
  }, [isHighlightsActive, isOverviewActive, isTagsActive, loadInsights])

  const insights = viewData?.insights ?? null
  const healthMeta = getHealthMeta(insights?.healthScore ?? 0)

  const shortcuts: MaintenanceShortcut[] = []
  if (insights) {
    if (insights.duplicateBookmarkCount > 0) {
      shortcuts.push({
        id: 'duplicates',
        label: '重复书签',
        detail: '合并或清理重复收藏项',
        countLabel: `${insights.duplicateGroupCount} 组 · ${insights.duplicateBookmarkCount} 条`,
        hash: '#duplicates',
        icon: 'Copy',
        tone: 'warning'
      })
    }
    if ((viewData?.trackingUrlCount ?? 0) > 0) {
      shortcuts.push({
        id: 'url-cleaner',
        label: '追踪参数链接',
        detail: `可移除 ${viewData?.trackingParamCount ?? 0} 个追踪参数`,
        countLabel: `${viewData?.trackingUrlCount ?? 0} 条待净化`,
        hash: '#url-cleaner',
        icon: 'Sparkles',
        tone: 'warning'
      })
    }
    if (insights.emptyFolderCount > 0) {
      shortcuts.push({
        id: 'empty-folders',
        label: '空文件夹',
        detail: '一键清理空目录、展开套娃与合并同名夹',
        countLabel: `${insights.emptyFolderCount} 个空目录`,
        hash: '#url-cleaner:structure',
        icon: 'Folder',
        tone: 'neutral'
      })
    }
    if (insights.insecureHttpCount > 0) {
      shortcuts.push({
        id: 'availability',
        label: 'HTTP 与失效检测',
        detail: '检查失效链接及 HTTPS 升级',
        countLabel: `${insights.insecureHttpCount} 条 HTTP`,
        hash: '#availability',
        icon: 'AlertTriangle',
        tone: 'warning'
      })
    }
    if (insights.untaggedCount > 0) {
      shortcuts.push({
        id: 'rules',
        label: '未打标签书签',
        detail: '用自动归类规则批量补充标签',
        countLabel: `${insights.untaggedCount} 条未打标`,
        hash: '#rules',
        icon: 'Tag',
        tone: 'neutral'
      })
    }
  }

  const topDomainMax = insights?.topDomains[0]?.count ?? 1
  const largestFolderMax = insights?.largestFolders[0]?.count ?? 1
  const monthlyGrowth = insights?.monthlyGrowth ?? []
  const staleCount = viewData?.staleSummary.staleCount ?? 0
  const staleBookmarks = viewData?.staleSummary.staleBookmarks ?? []
  const monthlyGrowthMax = monthlyGrowth.reduce(
    (highest, item) => (item.count > highest ? item.count : highest),
    1
  )

  const statusText = errorMessage
    ? errorMessage
    : loading && !viewData
      ? '正在统计书签库数据…'
      : viewData
        ? `${formatLoadedTime(viewData.loadedAt)} · ${DEFAULT_STATUS_TEXT}`
        : DEFAULT_STATUS_TEXT

  const statusTone = errorMessage ? 'error' : 'neutral'
  const insightsTabContentRef = useRef<HTMLDivElement | null>(null)
  useDirectionalPanelEntrance(insightsTabContentRef, activeTab, INSIGHTS_TAB_ORDER)

  return (
    <div>
      <OptionsSegmentedTabs
        ariaLabel="书签库洞察视图"
        value={activeTab}
        items={INSIGHTS_TAB_ITEMS}
        onValueChange={handleSelectTab}
      />

      <div ref={insightsTabContentRef} className="flow-root">

      <div
        id="insights-tags-panel"
        role="tabpanel"
        aria-labelledby="insights-tab-tags"
        className="flow-root outline-none"
        hidden={activeTab !== 'tags'}
      >
        {hasVisitedTags ? (
          <Suspense fallback={<OptionsSubPanelLoading spacing="compact" />}>
            <LazyTagManagerPanel active={isTagsActive} />
          </Suspense>
        ) : null}
      </div>

      <div
        id="insights-highlights-panel"
        role="tabpanel"
        aria-labelledby="insights-tab-highlights"
        className="flow-root outline-none"
        hidden={activeTab !== 'highlights'}
      >
        {hasVisitedHighlights ? (
          <Suspense fallback={<OptionsSubPanelLoading spacing="compact" />}>
            <LazyHighlightsLibraryPanel active={isHighlightsActive} />
          </Suspense>
        ) : null}
      </div>

      <div
        id="insights-overview-panel"
        role="tabpanel"
        aria-labelledby="insights-tab-overview"
        className="flow-root outline-none"
        hidden={activeTab !== 'overview'}
      >
        {hasVisitedOverview ? (
          <>
      <div className={TOOLBAR_CLASS}>
        <StatusMessage
          className={STATUS_TEXT_CLASS}
          reserve={RESTING_STATUS_RESERVE}
          tone={statusTone}
        >
          {statusText}
        </StatusMessage>
        <Button
          size="sm"
          type="button"
          variant="secondary"
          disabled={loading}
          onClick={() => void loadInsights()}
        >
          <Icon name="RefreshCw" size={14} aria-hidden="true" />
          <StableLabel reserve={['刷新洞察', '正在刷新…']} text={loading ? '正在刷新…' : '刷新洞察'} />
        </Button>
      </div>

      {!loading && errorMessage && !insights ? (
        <div className="mt-5">
          <OptionEmptyState
            title="无法读取书签库统计"
            description={errorMessage}
            actions={[
              {
                label: '重新加载',
                onClick: () => void loadInsights(),
                variant: 'primary'
              }
            ]}
          />
        </div>
      ) : null}

      {loading && !insights ? <InsightsOverviewSkeleton /> : null}

      {insights && insights.totalBookmarks === 0 && insights.totalFolders === 0 ? (
        <div className="mt-5">
          <OptionEmptyState
            title="当前书签库为空"
            description="收藏或导入书签后，这里会展示健康度评分、高频域名、目录规模与月度收藏趋势。"
            actions={[
              {
                label: '打开全部书签',
                onClick: () => navigateToOptionsSectionHash('#bookmarks'),
                variant: 'primary'
              }
            ]}
          />
        </div>
      ) : null}

      {insights && (insights.totalBookmarks > 0 || insights.totalFolders > 0) ? (
        <>
          <section className={HEALTH_CARD_CLASS} aria-label="书签库健康度概览">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex min-w-0 items-center gap-3.5">
                <div className="flex size-11 shrink-0 items-center justify-center rounded-ds-sm border border-ds-border-subtle bg-ds-surface-2 text-ds-text-primary">
                  <Icon name="Gauge" size={20} aria-hidden="true" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="m-0 text-[18px] font-semibold tracking-[-0.02em] text-ds-text-primary">书签库健康度</h2>
                    <Badge tone={healthMeta.tone}>{healthMeta.label}</Badge>
                  </div>
                  <p className="m-0 mt-1 text-xs leading-5 text-ds-text-secondary">
                    综合重复率、空文件夹、HTTPS 占比与标签覆盖率计算。
                  </p>
                </div>
              </div>
              <div className="flex items-baseline gap-1 tabular-nums">
                <span className="text-[32px] font-semibold leading-none tracking-[-0.04em] text-ds-text-primary">
                  {insights.healthScore}
                </span>
                <span className="text-xs font-medium text-ds-text-muted">/ 100</span>
              </div>
            </div>

            <div
              className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-ds-surface-3"
              role="progressbar"
              aria-label="书签库健康度评分"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={insights.healthScore}
            >
              <div
                className={`h-full w-full origin-left rounded-full transition-transform duration-ds-standard ease-ds-standard motion-reduce:transition-none ${healthMeta.barClass}`}
                style={{ transform: `scaleX(${Math.max(0, Math.min(100, insights.healthScore)) / 100})` }}
              />
            </div>

            <div className="mt-4 border-t border-ds-border-subtle pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-ds-text-secondary">快捷维护入口</span>
                {shortcuts.length === 0 ? (
                  <div className="flex items-center gap-2 text-xs text-ds-success-text">
                    <Icon name="CheckCircle2" size={14} aria-hidden="true" />
                    <span>未发现重复、追踪参数或空目录问题</span>
                    <Button
                      size="sm"
                      type="button"
                      variant="ghost"
                      onClick={() => navigateToOptionsSectionHash('#availability')}
                    >
                      失效检测
                    </Button>
                  </div>
                ) : null}
              </div>

              {shortcuts.length > 0 ? (
                <div className={SHORTCUT_GRID_CLASS}>
                  {shortcuts.map((shortcut) => (
                    <button
                      key={shortcut.id}
                      type="button"
                      className={SHORTCUT_BUTTON_CLASS}
                      onClick={(event) => {
                        captureOptionsNavigationSource(event.currentTarget)
                        navigateToOptionsSectionHash(shortcut.hash)
                      }}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-ds-xs bg-ds-surface-2 text-ds-text-secondary">
                          <Icon name={shortcut.icon} size={15} aria-hidden="true" />
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-[13px] font-medium text-ds-text-primary">
                            {shortcut.label}
                          </span>
                          <span className="block truncate text-xs text-ds-text-muted">
                            {shortcut.detail}
                          </span>
                        </span>
                      </span>
                      <Badge tone={shortcut.tone} className="shrink-0 tabular-nums">
                        {shortcut.countLabel}
                      </Badge>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          </section>

          <dl className={KPI_GRID_CLASS}>
            <div className={KPI_CELL_CLASS}>
              <dt className={KPI_LABEL_CLASS}>总书签数</dt>
              <dd className={KPI_VALUE_CLASS}>{insights.totalBookmarks}</dd>
              <dd className={KPI_META_CLASS}>HTTP {insights.insecureHttpCount} 条</dd>
            </div>
            <div className={KPI_CELL_CLASS}>
              <dt className={KPI_LABEL_CLASS}>文件夹数</dt>
              <dd className={KPI_VALUE_CLASS}>{insights.totalFolders}</dd>
              <dd className={KPI_META_CLASS}>最深 {insights.maxFolderDepth} 层</dd>
            </div>
            <div className={KPI_CELL_CLASS}>
              <dt className={KPI_LABEL_CLASS}>独立域名</dt>
              <dd className={KPI_VALUE_CLASS}>{insights.uniqueDomains}</dd>
              <dd className={KPI_META_CLASS}>去重站点来源</dd>
            </div>
            <div className={KPI_CELL_CLASS}>
              <dt className={KPI_LABEL_CLASS}>标签覆盖率</dt>
              <dd className={KPI_VALUE_CLASS}>{insights.tagCoveragePercent}%</dd>
              <dd className={KPI_META_CLASS}>已打标 {insights.taggedCount} 条</dd>
            </div>
            <div className={KPI_CELL_CLASS}>
              <dt className={KPI_LABEL_CLASS}>近 30 天新增</dt>
              <dd className={KPI_VALUE_CLASS}>{insights.addedLast30Days}</dd>
              <dd className={KPI_META_CLASS}>最近收藏活跃度</dd>
            </div>
          </dl>

          <div className={TWO_COL_GRID_CLASS}>
            <section className={`${OPTION_LIST_SECTION_CLASS} mt-0`} aria-labelledby="insights-top-domains-title">
              <div className={OPTION_LIST_HEADER_CLASS}>
                <div className="min-w-0">
                  <h2 id="insights-top-domains-title" className="m-0 text-sm font-semibold text-ds-text-primary">
                    高频域名排行
                  </h2>
                  <p className="m-0 mt-0.5 text-xs text-ds-text-muted">
                    点击任意域名在全部书签中筛选
                  </p>
                </div>
                <Badge tone="neutral" className="tabular-nums">
                  Top {insights.topDomains.length}
                </Badge>
              </div>

              {insights.topDomains.length === 0 ? (
                <div className="px-5 py-6 text-xs text-ds-text-secondary">暂无可统计的域名数据。</div>
              ) : (
                <ul className="m-0 flex max-h-[380px] list-none flex-col divide-y divide-ds-border-subtle overflow-y-auto p-0">
                  {insights.topDomains.map((domainItem, index) => {
                    const widthPercent = Math.max(
                      6,
                      Math.round((domainItem.count / topDomainMax) * 100)
                    )
                    return (
                      <li key={domainItem.domain}>
                        <button
                          type="button"
                          className={RANK_BUTTON_CLASS}
                          onClick={() =>
                            navigateToOptionsSectionHash(
                              buildBookmarkManagerHash({ query: `domain:${domainItem.domain}` })
                            )
                          }
                        >
                          <div className="flex min-w-0 items-center justify-between gap-3">
                            <span className="flex min-w-0 items-center gap-2">
                              <span className="w-5 shrink-0 text-xs font-medium text-ds-text-muted tabular-nums">
                                {index + 1}
                              </span>
                              <Icon name="Globe" size={14} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
                              <span className="truncate text-[13px] font-medium text-ds-text-primary">
                                {domainItem.domain}
                              </span>
                            </span>
                            <span className="shrink-0 text-xs text-ds-text-secondary tabular-nums">
                              {domainItem.count} · {domainItem.percentage}%
                            </span>
                          </div>
                          <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-ds-surface-3">
                            <div
                              className={`options-insights-bar h-full w-full rounded-full ${index === 0 ? 'bg-ds-text-primary/65' : 'bg-ds-text-secondary/35'}`}
                              style={{ transform: `scaleX(${(widthPercent / 100).toFixed(4)})` }}
                            />
                          </div>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>

            <section className={`${OPTION_LIST_SECTION_CLASS} mt-0`} aria-labelledby="insights-largest-folders-title">
              <div className={OPTION_LIST_HEADER_CLASS}>
                <div className="min-w-0">
                  <h2 id="insights-largest-folders-title" className="m-0 text-sm font-semibold text-ds-text-primary">
                    最大文件夹
                  </h2>
                  <p className="m-0 mt-0.5 text-xs text-ds-text-muted">
                    点击文件夹定位到对应目录
                  </p>
                </div>
                <Badge tone="neutral" className="tabular-nums">
                  Top {insights.largestFolders.length}
                </Badge>
              </div>

              {insights.largestFolders.length === 0 ? (
                <div className="px-5 py-6 text-xs text-ds-text-secondary">暂无包含书签的文件夹。</div>
              ) : (
                <ul className="m-0 flex max-h-[380px] list-none flex-col divide-y divide-ds-border-subtle overflow-y-auto p-0">
                  {insights.largestFolders.map((folderItem, index) => {
                    const widthPercent = Math.max(
                      6,
                      Math.round((folderItem.count / largestFolderMax) * 100)
                    )
                    return (
                      <li key={folderItem.id}>
                        <button
                          type="button"
                          className={RANK_BUTTON_CLASS}
                          onClick={() =>
                            navigateToOptionsSectionHash(
                              buildBookmarkManagerHash({ folderId: folderItem.id })
                            )
                          }
                        >
                          <div className="flex min-w-0 items-center justify-between gap-3">
                            <span className="flex min-w-0 items-center gap-2">
                              <span className="w-5 shrink-0 text-xs font-medium text-ds-text-muted tabular-nums">
                                {index + 1}
                              </span>
                              <Icon name="Folder" size={14} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
                              <span className="truncate text-[13px] font-medium text-ds-text-primary">
                                {folderItem.title}
                              </span>
                            </span>
                            <span className="shrink-0 text-xs text-ds-text-secondary tabular-nums">
                              {folderItem.count} 条
                            </span>
                          </div>
                          <div className="mt-1 truncate pl-7 text-xs text-ds-text-muted">
                            {folderItem.path}
                          </div>
                          <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-ds-surface-3">
                            <div
                              className={`options-insights-bar h-full w-full rounded-full ${index === 0 ? 'bg-ds-text-primary/65' : 'bg-ds-text-secondary/35'}`}
                              style={{ transform: `scaleX(${(widthPercent / 100).toFixed(4)})` }}
                            />
                          </div>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
          </div>

          <section className={OPTION_TOOL_PANEL_CLASS} aria-labelledby="insights-monthly-growth-title">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 id="insights-monthly-growth-title" className="m-0 text-sm font-semibold text-ds-text-primary">
                  月度收藏趋势
                </h2>
                <p className="m-0 mt-0.5 text-xs text-ds-text-muted">
                  最近 {monthlyGrowth.length} 个有新增记录的月份
                </p>
              </div>
              <span className="text-xs text-ds-text-secondary tabular-nums">
                峰值 {monthlyGrowth.length > 0 ? monthlyGrowthMax : 0} 条/月
              </span>
            </div>

            {monthlyGrowth.length === 0 ? (
              <p className="m-0 mt-4 text-xs text-ds-text-secondary">
                当前书签缺少有效添加时间，暂无法绘制月度趋势。
              </p>
            ) : (
              <div className="mt-4 overflow-x-auto pb-1">
                <div
                  className="grid min-w-[320px] items-end gap-2"
                  style={{
                    gridTemplateColumns: `repeat(${monthlyGrowth.length}, minmax(36px, 1fr))`
                  }}
                >
                  {monthlyGrowth.map((monthStat, index) => {
                    const barHeightRatio = Math.max(
                      0.08,
                      Math.min(1, monthStat.count / monthlyGrowthMax)
                    )
                    const isLatest = index === monthlyGrowth.length - 1
                    return (
                      <div
                        key={monthStat.month}
                        className="flex min-w-0 flex-col items-center gap-1.5"
                        title={`${monthStat.month}：新增 ${monthStat.count} 条`}
                      >
                        <span className="text-xs font-medium text-ds-text-secondary tabular-nums">
                          {monthStat.count}
                        </span>
                        <div className="flex h-28 w-full items-end overflow-hidden rounded-ds-xs bg-ds-surface-2 px-1.5 pb-1 pt-2">
                          <div
                            className={`options-insights-bar-vertical h-full w-full rounded-ds-xs ${isLatest ? 'bg-ds-accent' : 'bg-ds-text-secondary/50'}`}
                            style={{
                              transform: `scaleY(${barHeightRatio.toFixed(4)})`,
                              transitionDelay: `${Math.min(index, 11) * 20}ms`
                            }}
                          />
                        </div>
                        <span className="truncate text-xs text-ds-text-muted tabular-nums">
                          {formatShortMonthLabel(monthStat.month)}
                        </span>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </section>

          <section className={OPTION_LIST_SECTION_CLASS} aria-labelledby="insights-stale-bookmarks-title">
            <div className={OPTION_LIST_HEADER_CLASS}>
              <div className="flex min-w-0 items-center gap-2.5">
                <Icon name="Clock" size={16} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
                <div className="min-w-0">
                  <h2 id="insights-stale-bookmarks-title" className="m-0 text-sm font-semibold text-ds-text-primary">
                    尘封书签（超过 180 天）
                  </h2>
                  <p className="m-0 mt-0.5 text-xs text-ds-text-muted">
                    {staleCount > 0
                      ? `按收藏时间由旧到新展示最早的 ${staleBookmarks.length} 条，便于回看或清理`
                      : '超过 180 天未整理的早期收藏会出现在这里'}
                  </p>
                </div>
              </div>
              <Badge tone={staleCount > 0 ? 'warning' : 'neutral'} className="tabular-nums">
                {staleCount} 条
              </Badge>
            </div>

            {staleBookmarks.length === 0 ? (
              <div className="px-5 py-6 text-xs text-ds-text-secondary">
                暂无超过 180 天的尘封书签。
              </div>
            ) : (
              <ul className="m-0 flex max-h-[380px] list-none flex-col divide-y divide-ds-border-subtle overflow-y-auto p-0">
                {staleBookmarks.map((staleItem) => {
                  const canOpenStaleLink = isSafeHttpUrl(staleItem.url)
                  return (
                  <li key={staleItem.id} className={OPTION_LIST_ROW_CLASS}>
                    <div className="flex min-w-0 items-center justify-between gap-3 max-[760px]:flex-col max-[760px]:items-start">
                      <div className="min-w-0 flex-1">
                        {canOpenStaleLink ? (
                          <a
                            href={staleItem.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex max-w-full items-center gap-1.5 rounded-ds-xs text-[13px] font-medium leading-5 text-ds-text-primary no-underline hover:underline focus-visible:outline-none focus-visible:shadow-ds-focus"
                          >
                            <span className="truncate">{staleItem.title}</span>
                            <Icon
                              name="ExternalLink"
                              size={12}
                              className="shrink-0 text-ds-text-muted"
                              aria-hidden="true"
                            />
                          </a>
                        ) : (
                          <span className="block truncate text-[13px] font-medium leading-5 text-ds-text-primary">
                            {staleItem.title}
                          </span>
                        )}
                        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ds-text-muted">
                          {staleItem.domain ? (
                            <span className="inline-flex min-w-0 items-center gap-1">
                              <Icon name="Globe" size={12} className="shrink-0" aria-hidden="true" />
                              <span className="truncate">{staleItem.domain}</span>
                            </span>
                          ) : null}
                          {staleItem.folderPath ? (
                            <span className="inline-flex min-w-0 items-center gap-1">
                              <Icon name="Folder" size={12} className="shrink-0" aria-hidden="true" />
                              <span className="truncate">{staleItem.folderPath}</span>
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <Badge tone="neutral" className="tabular-nums">
                          {staleItem.ageDays} 天前
                        </Badge>
                        <Button
                          size="sm"
                          type="button"
                          variant="ghost"
                          onClick={() =>
                            navigateToOptionsSectionHash(
                              staleItem.domain
                                ? buildBookmarkManagerHash({ query: `domain:${staleItem.domain}` })
                                : buildBookmarkManagerHash({ bookmarkId: staleItem.id })
                            )
                          }
                        >
                          <Icon name="Search" size={12} aria-hidden="true" />
                          <span>{staleItem.domain ? '筛选同域名' : '定位'}</span>
                        </Button>
                      </div>
                    </div>
                  </li>
                  )
                })}
              </ul>
            )}
          </section>
        </>
      ) : null}
          </>
        ) : null}
      </div>
      </div>
    </div>
  )
}

export function BookmarkInsightsPanel({ hidden }: { hidden: boolean }) {
  return (
    <section id="insights" className={OPTION_PANEL_CLASS} aria-labelledby="insights-title" hidden={hidden}>
      <OptionPanelHeader titleId="insights-title" title="书签库洞察" />
      <BookmarkInsightsSection active={!hidden} />
    </section>
  )
}
