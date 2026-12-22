import { NewtabGlassSurface } from './NewtabGlassSurface'
import { EmptyFolder } from './NewtabBookmarkEmptyState'
import { NewtabSourceFilterRail } from './NewtabSourceFilterRail'
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent
} from 'react'
import { Icon } from '../../ui/icons/Icon'
import { Button } from '../../ui/base/Button'
import { getMotionAwareScrollBehavior, shouldSkipMotion } from '../../shared/motion'
import { NumberPop } from '../../ui/motion/NumberPop'
import {
  CONTINUITY_EASE_SETTLE,
  getExpansionTiming,
  readBoxRect,
  type BoxRect
} from '../../ui/motion/continuity'
import { useGridLayoutFlip } from '../../ui/motion/useGridLayoutFlip'
import { useModeSwapEntrance } from '../../ui/motion/useTabSlideDirection'
import {
  type BookmarkContentStyleState,
  type BookmarkContentViewModel,
  type BookmarkBreadcrumbItemViewModel,
  type BookmarkFolderGridViewModel,
  type BookmarkFolderSectionViewModel,
  type BookmarkNavigationViewModel,
  type BookmarkTileViewModel,
  type FolderSectionHeaderState,
  type PortalPanelState,
  type QuickAccessPanelState,
  setNewtabBookmarkFolderHeaderNode,
  setNewtabBookmarkFolderSectionNode,
  setNewtabBookmarkGridNode,
  setNewtabBookmarkTileIconNode,
  setNewtabBookmarkTileNode,
  useNewtabBookmarkContentView
} from '../newtab-bookmark-content-store'
import { useNewtabDragUiView, type NewtabDragUiView } from '../newtab-drag-ui-store'
import { useNewtabFolderSourceView } from '../newtab-folder-source-store'
import {
  clearNewtabBookmarkPrebootSnapshot,
  hideNewtabBookmarkPreboot,
  scheduleNewtabBookmarkPrebootHandoff,
  writeNewtabBookmarkPrebootSnapshotFromView
} from '../newtab-bookmark-preboot'
import { NEWTAB_FAVICON_SETTLED_EVENT } from '../newtab-favicon-readiness'
import { getNewtabPrivacyMode } from '../newtab-privacy-store'
import { BookmarkIconShell } from './BookmarkIconShell'
import {
  BOOKMARK_DRAG_HANDLE_CLASS,
  BOOKMARK_MENU_TRIGGER_CLASS,
  getBookmarkTileClass,
  getBookmarkTitleClass
} from './bookmarkTileClasses'
import { BookmarkFolderCard } from './NewtabBookmarkFolderCard'
import { animateFolderIcons, readFolderIcons, revealBookmarkTiles, useBookmarkGlint } from './bookmarkMotion'
import { getGridWindowPadding, useBookmarkGridWindow } from './useBookmarkGridWindow'
import {
  FOLDER_SECTION_COUNT_CLASS,
  FOLDER_SECTION_TITLE_CLASS,
  getFolderSectionHeaderRowClass,
  getFolderSectionHeaderClass
} from './folderSectionClasses'
import {
  BOOKMARK_FOLDER_SECTIONS_CLASS,
  getBookmarkGridClass,
  getNewtabContentClass
} from './newtabLayoutClasses'

const BOOKMARK_PREBOOT_SNAPSHOT_LOAD_WAIT_MS = 500
const BOOKMARK_NAVIGATION_CLASS = 'bookmark-navigation grid w-full content-start gap-3'
const BOOKMARK_BREADCRUMB_CLASS = 'bookmark-breadcrumb inline-flex max-w-full flex-wrap items-center gap-1 justify-self-start'
const BOOKMARK_BREADCRUMB_LABEL_CLASS = 'bookmark-breadcrumb-label min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-xs font-[640] leading-none'
const BOOKMARK_BREADCRUMB_SEP_CLASS = 'text-[var(--ui-text-secondary)]'
const BOOKMARK_BREADCRUMB_BUTTON_BASE_CLASS = 'curator-motion-chip bookmark-breadcrumb-item inline-flex h-[26px] max-w-[min(200px,100%)] items-center gap-1 rounded-[var(--ui-radius-control)] border border-[var(--newtab-glass-stroke)] [border-width:var(--newtab-glass-stroke-width)] bg-[var(--newtab-glass-bg-fill)] px-2 leading-none text-[var(--ui-text-primary)] shadow-none [filter:var(--newtab-glass-drop)] [-webkit-backdrop-filter:var(--newtab-glass-backdrop-filter)] [backdrop-filter:var(--newtab-glass-backdrop-filter)] hover:border-[var(--newtab-glass-slider-fill)] hover:text-[var(--ui-text-primary)] focus-visible:border-[var(--newtab-glass-slider-fill)] focus-visible:text-[var(--ui-text-primary)] focus-visible:[outline:2px_solid_var(--ui-focus-ring-soft)] focus-visible:outline-offset-0'
const BOOKMARK_BREADCRUMB_BUTTON_CURRENT_CLASS = 'border-[var(--newtab-glass-slider-fill)] bg-[var(--newtab-glass-slider-fill)] text-[var(--ui-text-primary)] cursor-default'
const FOLDER_SECTION_ADD_CLASS = 'curator-compact-hit-target curator-motion-chip folder-section-add inline-flex h-[22px] min-h-[22px] w-[22px] min-w-[22px] flex-none items-center justify-center gap-0 rounded-ds-sm border border-transparent [border-width:var(--newtab-glass-stroke-width)] bg-transparent p-0 leading-none text-[var(--ui-text-secondary)] opacity-35 cursor-pointer shadow-none transition-[opacity,background-color,border-color,color,transform] duration-ds-fast ease-ds-standard group-hover/bookmark-folder-section:opacity-100 hover:border-[var(--newtab-glass-stroke)] hover:bg-[var(--newtab-glass-bg-fill)] hover:text-[var(--ui-text-primary)] focus-visible:opacity-100 focus-visible:border-[var(--newtab-glass-slider-fill)] focus-visible:bg-[var(--newtab-glass-bg-fill)] focus-visible:text-[var(--ui-text-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-[var(--ui-focus-ring)]'
// 曾用 CSS paint containment（content_visibility 占位 + intrinsic-size 估高）做离屏分组
// 优化，但它让离屏分组首帧按 320px 假高占位、下一帧塌缩到真实高度，整页竖向重排——
// 书签卡片被往上拽即"形变"。现在由 useBookmarkGridWindow 做行级窗口化（可见行 +
// overscan 挂载、padding 撑高、远端卸载），那层 containment 是冗余，移除后首帧即真实
// 高度。transform 过渡也一并移除，避免分组位置被动画插值；仅保留 opacity 过渡。
const BOOKMARK_FOLDER_SECTION_CLASS = 'bookmark-folder-section group/bookmark-folder-section grid w-full content-start items-start justify-items-stretch gap-1.5 [scroll-margin-top:clamp(28px,5vh,48px)] [transition:opacity_var(--ui-motion-standard)_var(--ui-ease-standard)] focus:bg-transparent focus:[box-shadow:none] focus:[outline:0] focus-visible:bg-transparent focus-visible:[box-shadow:none] focus-visible:[outline:0]'
const BOOKMARK_FOLDER_SECTION_DRAGGING_CLASS = 'dragging-folder opacity-[0.54]'
const BOOKMARK_REORDER_STATUS_CLASS = 'bookmark-reorder-status mt-1.5 mb-0 text-xs font-[650] leading-[1.4]'
const BOOKMARK_REORDER_STATUS_WARNING_CLASS = 'text-ds-warning-text'
const BOOKMARK_REORDER_STATUS_SUCCESS_CLASS = 'text-ds-success-text'
const BOOKMARK_REORDER_STATUS_ERROR_CLASS = 'text-ds-danger-text'

const PORTAL_PANEL_CLASS = 'newtab-portal quick-only [--portal-card-min-height:42px] [--portal-card-gap:8px] mb-[18px] grid w-full grid-cols-1 items-stretch gap-3 rounded-ds-lg border border-[var(--newtab-glass-stroke)] [border-width:var(--newtab-glass-stroke-width)] bg-[var(--newtab-glass-bg-fill)] ds-inset-panel shadow-none [filter:var(--newtab-glass-drop)] [-webkit-backdrop-filter:var(--newtab-glass-backdrop-filter)] [backdrop-filter:var(--newtab-glass-backdrop-filter)]'
const QUICK_ACCESS_CLASS = 'newtab-quick-access grid w-full content-stretch gap-[var(--portal-card-gap)]'
const QUICK_GROUP_CLASS = 'newtab-quick-group grid min-w-0 grid-cols-[minmax(0,1fr)] items-start gap-2.5'
const QUICK_HEADING_CLASS = 'newtab-quick-heading flex [min-height:auto] items-center whitespace-nowrap px-0.5 text-xs font-[700] leading-[1.2] text-[var(--ui-text-primary)]'
const QUICK_LIST_CLASS = 'newtab-quick-list grid min-w-0 grid-cols-[repeat(auto-fill,minmax(136px,1fr))] auto-rows-[minmax(var(--portal-card-min-height),1fr)] gap-[var(--portal-card-gap)]'
const QUICK_LINK_CLASS = 'newtab-quick-link grid min-h-[var(--portal-card-min-height)] min-w-0 grid-cols-[24px_minmax(0,1fr)] items-center gap-[7px] rounded-[var(--ui-radius-control)] border border-[var(--ui-divider)] bg-[rgba(21,21,22,0.64)] py-1 pr-2 pl-[5px] text-[var(--ui-text-primary)] no-underline shadow-[0_1px_2px_rgba(0,0,0,0.16),inset_0_1px_0_rgba(255,255,255,0.075)] transition-[border-color,background-color,color,box-shadow,translate,transform] duration-[var(--ui-motion-fast)] ease-[var(--ui-ease-standard)] hover:border-[var(--ui-divider-strong)] hover:bg-[rgba(31,32,35,0.72)] hover:text-[var(--ui-text-primary)] hover:no-underline focus-visible:border-[var(--ui-divider-strong)] focus-visible:bg-[rgba(31,32,35,0.72)] focus-visible:text-[var(--ui-text-primary)] focus-visible:no-underline focus-visible:outline-none'
const QUICK_MARK_CLASS = 'newtab-quick-mark grid h-6 w-6 place-items-center rounded-ds-xs text-xs font-extrabold leading-none'
const QUICK_MARK_DEFAULT_CLASS = 'bg-[var(--ui-surface-hover)] text-[var(--ui-text-primary)]'
const QUICK_MARK_PINNED_CLASS = 'bg-[var(--ui-surface-selected)] text-[var(--ui-text-primary)]'
const QUICK_COPY_CLASS = 'newtab-quick-copy grid min-w-0 gap-0.5'
const QUICK_COPY_TITLE_CLASS = 'min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-xs font-[720] leading-[1.15]'
const QUICK_COPY_DETAIL_CLASS = 'newtab-quick-copy-detail min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-xs font-[560] leading-[1.25] text-[var(--ui-text-secondary)]'

// One media listener for the grid. A tile only needs the control its primary
// pointer can use, including when the device changes while the page is open.
const CoarsePointerContext = createContext(false)

export function NewtabBookmarkContent({ hasSearch = false }: { hasSearch?: boolean }) {
  const state = useNewtabBookmarkContentView()
  const [pointerQuery] = useState(() => typeof window === 'undefined' ? null : window.matchMedia?.('(pointer: coarse)'))
  const [coarsePointer, setCoarsePointer] = useState(() => Boolean(pointerQuery?.matches))
  useEffect(() => {
    if (!pointerQuery) return
    const sync = () => setCoarsePointer(pointerQuery.matches)
    pointerQuery.addEventListener('change', sync)
    return () => pointerQuery.removeEventListener('change', sync)
  }, [pointerQuery])
  if (!state) {
    return null
  }

  return (
    <CoarsePointerContext.Provider value={coarsePointer}>
      <BookmarkContent hasSearch={hasSearch} state={state} />
    </CoarsePointerContext.Provider>
  )
}

function BookmarkContent({
  hasSearch,
  state
}: {
  hasSearch: boolean
  state: BookmarkContentViewModel
}) {
  const dragUi = useNewtabDragUiView()
  const folderSource = useNewtabFolderSourceView()
  const [prebootHandoffStatus, setPrebootHandoffStatus] = useState<'checking' | 'ready' | 'timeout'>('checking')
  const sectionsRootRef = useRef<HTMLDivElement | null>(null)
  const browseStageRef = useRef<HTMLDivElement | null>(null)
  useBookmarkGlint(browseStageRef)
  const sectionRefs = useRef(new Map<string, HTMLElement>())
  const gridMetricsKey = useMemo(
    () => `${state.content.layoutMode}:${state.content.columns}:${state.content.columnGap}:${state.content.rowGap}:${state.content.tileWidth}:${state.content.iconShellSize}:${state.content.showTitles}:${state.content.titleLines}`,
    [state.content.layoutMode, state.content.columns, state.content.columnGap, state.content.rowGap, state.content.tileWidth, state.content.iconShellSize, state.content.showTitles, state.content.titleLines]
  )
  const setSectionElement = useCallback((anchorId: string, element: HTMLElement | null) => {
    if (element) {
      sectionRefs.current.set(anchorId, element)
      return
    }
    sectionRefs.current.delete(anchorId)
  }, [])
  const focusSource = useCallback((anchorId: string) => {
    const section = sectionRefs.current.get(anchorId)
    if (!section) {
      return
    }
    section.scrollIntoView({ block: 'start', behavior: getMotionAwareScrollBehavior('smooth') })
    section.focus({ preventScroll: true })
  }, [])

  useLayoutEffect(() => {
    return scheduleNewtabBookmarkPrebootHandoff({
      onFinish: (result) => {
        setPrebootHandoffStatus(result === 'timeout' ? 'timeout' : 'ready')
      }
    })
  }, [])

  useEffect(() => {
    if (prebootHandoffStatus !== 'ready') {
      return
    }

    let cancelled = false
    let loadWaitTimer = 0
    let pageReadyHandled = false
    let revealFrame = 0
    let settleFrame = 0
    const writeSnapshot = () => {
      if (cancelled) {
        return
      }
      if (getNewtabPrivacyMode()) {
        clearNewtabBookmarkPrebootSnapshot()
        hideNewtabBookmarkPreboot({ clearSnapshot: true })
        return
      }
      // 导航模式的根层是文件夹卡片、层级可变，与快照的「展开网格」结构不兼容。
      // 此模式不写快照并清空旧快照，避免切换模式后刷新回放陈旧的展开结构（=形变）。
      // 阶段1 已保证导航视图 React 首帧稳定，无需 preboot 遮盖。
      if (state.browseMode === 'navigation') {
        clearNewtabBookmarkPrebootSnapshot()
        hideNewtabBookmarkPreboot({ clearSnapshot: true })
        return
      }
      if (state.sourceNavigation?.activeFolderId) {
        return
      }
      revealFrame = window.requestAnimationFrame(() => {
        settleFrame = window.requestAnimationFrame(() => {
          if (cancelled || getNewtabPrivacyMode()) {
            clearNewtabBookmarkPrebootSnapshot()
            hideNewtabBookmarkPreboot({ clearSnapshot: true })
            return
          }
          const snapshot = writeNewtabBookmarkPrebootSnapshotFromView(state, {
            sectionsElement: sectionsRootRef.current,
            viewportHeight: window.innerHeight,
            viewportWidth: window.innerWidth
          })
          if (!snapshot) {
            hideNewtabBookmarkPreboot({ clearSnapshot: true })
          }
        })
      })
    }
    const writeAfterFontsReady = () => {
      if (pageReadyHandled) {
        return
      }
      pageReadyHandled = true
      window.clearTimeout(loadWaitTimer)
      loadWaitTimer = 0
      window.removeEventListener('load', writeAfterFontsReady)
      void document.fonts.ready.then(writeSnapshot, writeSnapshot)
    }

    if (document.readyState === 'complete') {
      writeAfterFontsReady()
    } else {
      window.addEventListener('load', writeAfterFontsReady, { once: true })
      loadWaitTimer = window.setTimeout(
        writeAfterFontsReady,
        BOOKMARK_PREBOOT_SNAPSHOT_LOAD_WAIT_MS
      )
    }

    let faviconRefreshTimer = 0
    const handleFaviconSettled = () => {
      if (cancelled || !pageReadyHandled) return
      window.clearTimeout(faviconRefreshTimer)
      faviconRefreshTimer = window.setTimeout(() => {
        faviconRefreshTimer = 0
        writeSnapshot()
      }, 220)
    }
    window.addEventListener(NEWTAB_FAVICON_SETTLED_EVENT, handleFaviconSettled)

    return () => {
      cancelled = true
      window.clearTimeout(loadWaitTimer)
      window.clearTimeout(faviconRefreshTimer)
      window.removeEventListener('load', writeAfterFontsReady)
      window.removeEventListener(NEWTAB_FAVICON_SETTLED_EVENT, handleFaviconSettled)
      window.cancelAnimationFrame(revealFrame)
      window.cancelAnimationFrame(settleFrame)
    }
  }, [prebootHandoffStatus, state])

  // Filter from the pressed chip. Only reordering should move whole sections.
  const sourceOrder = useMemo(
    () => state.sourceNavigation ? ['__all__', ...state.sourceNavigation.items.map(item => item.id)] : [],
    [state.sourceNavigation]
  )
  const disableSectionMotion = prebootHandoffStatus === 'checking' || dragUi.folderOrderDragging || dragUi.bookmarkDragging
  const dragAnnouncement = useMemo(() => {
    if (dragUi.bookmarkDragging) {
      const draggedBookmark = state.sections
        .flatMap((section) => section.grid?.items ?? [])
        .find((item) => item.dragging)
      return draggedBookmark ? '正在拖拽书签「' + draggedBookmark.title + '」。使用 Alt 加方向键调整顺序。' : '正在拖拽书签。使用 Alt 加方向键调整顺序。'
    }
    if (dragUi.folderOrderDragging) {
      const draggedFolder = state.sections.find((section) => section.dragging)
      const folderTitle = draggedFolder?.title || '未命名文件夹'
      return '正在拖拽文件夹「' + folderTitle + '」。使用 Alt 加上下方向键调整顺序。'
    }
    return ''
  }, [dragUi.bookmarkDragging, dragUi.folderOrderDragging, state.sections])
  const activeSource = state.sourceNavigation?.activeFolderId
  const previousSource = useRef(activeSource)
  useLayoutEffect(() => {
    const changed = previousSource.current !== activeSource
    previousSource.current = activeSource
    const sections = sectionsRootRef.current
    if (!changed || !sections || disableSectionMotion || shouldSkipMotion()) return
    const origin = readBoxRect(browseStageRef.current?.querySelector('[data-source-filter-id][aria-selected="true"]'))
    if (!origin) return
    const animations = revealBookmarkTiles(sections, origin)
    return () => animations.forEach(animation => animation.cancel())
  }, [activeSource, disableSectionMotion])
  useGridLayoutFlip(sectionsRootRef, {
    idAttribute: 'data-folder-section-id',
    itemSelector: ':scope > [data-folder-section-id]',
    layoutKey: (state.sourceNavigation ? sourceOrder : state.sections.map(section => section.folderId)).join(','),
    disabled: disableSectionMotion || Boolean(state.sourceNavigation?.activeFolderId),
    duration: 240,
    keyboardDuration: 150
  })

  useModeSwapEntrance(browseStageRef, state.browseMode, {
    disabled: prebootHandoffStatus === 'checking'
  })

  return (
    <section
      className={getNewtabContentClass({ hasSearch, layoutMode: state.content.layoutMode })}
      style={createBookmarkContentStyle(state.content)}
      data-icon-layout-mode={state.content.layoutMode}
      data-icon-show-titles={String(state.content.showTitles)}
      data-icon-vertical-center={String(state.content.verticalCenter)}
      data-browse-mode={state.browseMode}
      aria-busy={state.content.reordering ? 'true' : 'false'}
    >
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {dragAnnouncement}
      </div>
      {state.portal ? <PortalPanel state={state.portal} /> : null}
      <div ref={browseStageRef} className="grid w-full min-w-0 content-start gap-[inherit]">
      {state.browseMode === 'navigation' && state.navigation ? (
        <BookmarkNavigationView
          dragUi={dragUi}
          fixedLayout={state.content.layoutMode === 'fixed'}
          metricsKey={gridMetricsKey}
          navigation={state.navigation}
          showTitles={state.content.showTitles}
        />
      ) : (
        <>
          {state.sourceNavigation ? (
            <NewtabSourceFilterRail onFocusSource={focusSource} state={state.sourceNavigation} />
          ) : null}
          <div className={BOOKMARK_FOLDER_SECTIONS_CLASS} ref={sectionsRootRef}>
            {state.sections.map((section) => (
              <BookmarkFolderSection
                dragUi={dragUi}
                fixedLayout={state.content.layoutMode === 'fixed'}
                hideFolderNames={folderSource.hideFolderNames}
                metricsKey={gridMetricsKey}
                section={section}
                showTitles={state.content.showTitles}
                onSectionRef={setSectionElement}
                key={section.folderId}
              />
            ))}
          </div>
        </>
      )}
      </div>
      {state.reorderStatus ? (
        <div className="pointer-events-none fixed inset-x-4 bottom-6 z-[170] flex justify-center">
          <p
            className={`${getBookmarkReorderStatusClass(state.reorderStatus.tone)} mt-0 rounded-full border border-[var(--newtab-glass-stroke)] bg-[var(--newtab-glass-bg-popup)] px-3.5 py-1.5 shadow-ds-popover [backdrop-filter:var(--newtab-glass-filter-popup)]`}
            data-tone={state.reorderStatus.tone}
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            {state.reorderStatus.message}
          </p>
        </div>
      ) : null}
    </section>
  )
}

function getBookmarkBreadcrumbButtonClass(isLast: boolean): string {
  return isLast
    ? `${BOOKMARK_BREADCRUMB_BUTTON_BASE_CLASS} ${BOOKMARK_BREADCRUMB_BUTTON_CURRENT_CLASS}`
    : BOOKMARK_BREADCRUMB_BUTTON_BASE_CLASS
}

function getBookmarkReorderStatusClass(tone: string): string {
  if (tone === 'success') {
    return `${BOOKMARK_REORDER_STATUS_CLASS} ${BOOKMARK_REORDER_STATUS_SUCCESS_CLASS}`
  }
  if (tone === 'error') {
    return `${BOOKMARK_REORDER_STATUS_CLASS} ${BOOKMARK_REORDER_STATUS_ERROR_CLASS}`
  }
  return `${BOOKMARK_REORDER_STATUS_CLASS} ${BOOKMARK_REORDER_STATUS_WARNING_CLASS}`
}

function createBookmarkContentStyle(state: BookmarkContentStyleState): CSSProperties {
  return {
    '--icon-page-width': `${state.pageWidth}px`,
    '--icon-column-gap': `${state.columnGap}px`,
    '--icon-row-gap': `${state.rowGap}px`,
    '--icon-folder-gap': `${state.folderGap}px`,
    '--icon-tile-width': `${state.tileWidth}px`,
    '--icon-shell-size': `${state.iconShellSize}px`,
    '--icon-fixed-grid-width': `${state.fixedGridWidth}px`,
    '--icon-columns': String(state.columns),
    '--icon-title-lines': String(state.titleLines)
  } as CSSProperties
}

function BookmarkFolderSection({
  dragUi,
  fixedLayout,
  hideFolderNames,
  metricsKey,
  onSectionRef,
  section,
  showTitles,
}: {
  dragUi: NewtabDragUiView
  fixedLayout: boolean
  hideFolderNames: boolean
  metricsKey: string
  onSectionRef: (anchorId: string, element: HTMLElement | null) => void
  section: BookmarkFolderSectionViewModel
  showTitles: boolean
}) {
  const className = section.dragging
    ? `${BOOKMARK_FOLDER_SECTION_CLASS} ${BOOKMARK_FOLDER_SECTION_DRAGGING_CLASS}`
    : BOOKMARK_FOLDER_SECTION_CLASS
  const sectionRef = useCallback((element: HTMLElement | null) => {
    onSectionRef(section.anchorId, element)
    setNewtabBookmarkFolderSectionNode(section.folderId, element)
  }, [onSectionRef, section.anchorId, section.folderId])

  return (
    <section
      className={className}
      id={section.anchorId}
      data-folder-section-id={section.folderId}
      ref={sectionRef}
      tabIndex={-1}
    >
      <div className={getFolderSectionHeaderRowClass({
        forceVisible: dragUi.folderOrderDragging || dragUi.bookmarkDragging,
        hideNames: hideFolderNames
      })}>
        <FolderSectionHeader pending={dragUi.folderPendingId === section.folderId} state={{
          bookmarkCount: section.bookmarkCount,
          dragging: section.dragging,
          folderId: section.folderId,
          path: section.path,
          onAddBookmark: section.onAddBookmark,
          onClick: section.onClick,
          onContextMenu: section.onContextMenu,
          onDragPointerDown: section.onDragPointerDown,
          onReorderKeyDown: section.onReorderKeyDown,
          title: section.title
        }} />
      </div>
      {section.grid ? (
        <BookmarkFolderGrid dragUi={dragUi} fixedLayout={fixedLayout} grid={section.grid} metricsKey={metricsKey} showTitles={showTitles} title={section.title} />
      ) : (
        <EmptyFolder state={section} />
      )}
    </section>
  )
}

function BookmarkFolderGrid({
  dragUi,
  fixedLayout,
  grid,
  metricsKey,
  showTitles,
  title
}: {
  dragUi: NewtabDragUiView
  fixedLayout: boolean
  grid: BookmarkFolderGridViewModel
  metricsKey: string
  showTitles: boolean
  title: string
}) {
  const totalCount = grid.items.length
  const initialVisibleCount = getInitialVisibleCount(grid)
  const gridNodeRef = useRef<HTMLElement | null>(null)
  const registerGridNode = useCallback((element: HTMLElement | null) => {
    gridNodeRef.current = element
    setNewtabBookmarkGridNode(grid.folderId, element)
  }, [grid.folderId])
  const { gridWindow, setGridElement } = useBookmarkGridWindow({
    dragging: dragUi.bookmarkDragging || dragUi.folderOrderDragging,
    initialWindowSize: initialVisibleCount,
    metricsKey,
    onGridElement: registerGridNode,
    totalSlots: totalCount
  })

  useEffect(() => {
    return () => {
      setNewtabBookmarkGridNode(grid.folderId, null)
    }
  }, [grid.folderId])

  const visibleItems = useMemo(
    () => grid.items.slice(gridWindow.start, gridWindow.end),
    [grid.items, gridWindow.end, gridWindow.start]
  )
  const itemsOrderKey = useMemo(
    () => grid.items.map((item) => item.id).join(','),
    [grid.items]
  )
  useGridLayoutFlip(gridNodeRef, {
    idAttribute: 'data-bookmark-id',
    itemSelector: ':scope > [data-bookmark-id]',
    layoutKey: itemsOrderKey,
    disabled:
      dragUi.bookmarkDragging ||
      dragUi.folderOrderDragging ||
      dragUi.previewInitializing,
    duration: 240,
    keyboardDuration: 150
  })

  return (
    <nav
      className={getBookmarkGridClass({ fixedLayout })}
      data-bookmark-grid-folder-id={grid.folderId}
      aria-label={grid.ariaLabel}
      aria-busy={grid.busy ? 'true' : 'false'}
      ref={setGridElement}
      style={getGridWindowPadding(gridWindow, totalCount)}
    >
      {visibleItems.map((item) => (
        <BookmarkTile
          dragActive={dragUi.bookmarkDragging}
          pending={dragUi.bookmarkPendingId === item.id}
          previewInitializing={dragUi.previewInitializing}
          state={item}
          showTitles={showTitles}
          key={item.id}
        />
      ))}
    </nav>
  )
}

function getInitialVisibleCount(grid: BookmarkFolderGridViewModel): number {
  return Math.min(grid.items.length, Math.max(0, grid.initialVisibleCount))
}

const BookmarkTile = memo(function BookmarkTile({
  dragActive,
  pending,
  previewInitializing,
  state,
  showTitles
}: {
  dragActive: boolean
  pending: boolean
  previewInitializing: boolean
  state: BookmarkTileViewModel
  showTitles: boolean
}) {
  const coarsePointer = useContext(CoarsePointerContext)
  const setTileRef = useCallback((element: HTMLAnchorElement | null) => {
    setNewtabBookmarkTileNode(state.id, element)
  }, [state.id])
  const setIconRef = useCallback((element: HTMLSpanElement | null) => {
    setNewtabBookmarkTileIconNode(state.id, element)
  }, [state.id])
  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLAnchorElement>) => {
    if (event.pointerType === 'mouse') {
      state.onDragPointerDown(event)
    }
  }, [state])

  return (
    <NewtabGlassSurface as="a"
      className={getBookmarkTileClass({
        dragActive,
        dragging: state.dragging,
        previewInitializing,
        showTitles
      })}
      href={state.url}
      title={state.title}
      draggable={false}
      data-bookmark-id={state.id}
      data-folder-id={state.folderId}
      aria-haspopup={state.parameterized ? 'dialog' : undefined}
      aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight Alt+Shift+ArrowLeft Alt+Shift+ArrowRight"
      aria-label={`${state.title}。按 Alt 加方向键调整顺序，按 Alt+Shift 加左右方向键移动到相邻来源文件夹`}
      onClick={state.onNavigate}
      onContextMenu={state.onContextMenu}
      onKeyDown={state.onReorderKeyDown}
      onPointerDown={handlePointerDown}
      ref={setTileRef}
      style={state.style}
    >
      <BookmarkIconShell
        customIcon={state.customIcon}
        fallbackLabel={state.fallbackLabel}
        favicon={state.favicon}
        parameterized={state.parameterized}
        ref={setIconRef}
      />
      <span className={getBookmarkTitleClass()} hidden={!showTitles}>{state.title}</span>
      <span
        className={coarsePointer ? BOOKMARK_DRAG_HANDLE_CLASS : BOOKMARK_MENU_TRIGGER_CLASS}
        data-bookmark-menu-trigger={coarsePointer ? undefined : ''}
        data-bookmark-drag-handle={coarsePointer ? '' : undefined}
        data-drag-pending={coarsePointer && pending ? 'true' : undefined}
        aria-hidden="true"
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          if (!coarsePointer) state.onOpenMenu(event)
        }}
        onPointerDown={(event) => {
          event.preventDefault()
          event.stopPropagation()
          if (coarsePointer) state.onDragPointerDown(event)
        }}
      >
        <Icon name={coarsePointer ? 'Move' : 'MoreHorizontal'} size={15} aria-hidden="true" />
      </span>
    </NewtabGlassSurface>
  )
})

function folderLabel(button: HTMLElement | null) {
  const label = button?.querySelector<HTMLElement>('.bookmark-breadcrumb-label, .bookmark-title:not([hidden])')
  return label ?? button
}

function folderOrigin(button: HTMLElement | null) {
  const label = folderLabel(button)
  const box = readBoxRect(label)
  if (!label || !box) return null
  return { ...box, font: parseFloat(getComputedStyle(label).fontSize) }
}

function BookmarkNavigationView({
  dragUi,
  fixedLayout,
  metricsKey,
  navigation,
  showTitles
}: {
  dragUi: NewtabDragUiView
  fixedLayout: boolean
  metricsKey: string
  navigation: BookmarkNavigationViewModel
  showTitles: boolean
}) {
  const folderCardCount = navigation.folderCards.length
  const totalBookmarks = navigation.items.length
  // Cards and tiles share one uniform grid: the window indexes the combined
  // slot list (folder cards first), so both are windowed together.
  const totalSlots = folderCardCount + totalBookmarks
  const initialVisibleCount = Math.min(totalBookmarks, Math.max(0, navigation.initialVisibleCount))
  const navRootRef = useRef<HTMLDivElement | null>(null)
  const navGridRef = useRef<HTMLElement | null>(null)
  const lastFolderIdRef = useRef(navigation.folderId)
  const pendingNavTransitionRef = useRef<{
    direction: 'enter' | 'back'
    folderId: string
    sourceRect: (BoxRect & { font: number }) | null
    icons: ReturnType<typeof readFolderIcons>
  } | null>(null)

  const registerGridNode = useCallback((element: HTMLElement | null) => {
    navGridRef.current = element
    if (navigation.folderId) {
      setNewtabBookmarkGridNode(navigation.folderId, element)
    }
  }, [navigation.folderId])
  const { gridWindow: measuredWindow, setGridElement } = useBookmarkGridWindow({
    dragging:
      dragUi.bookmarkDragging ||
      dragUi.folderOrderDragging,
    initialWindowSize: folderCardCount + initialVisibleCount,
    metricsKey: `${navigation.folderId}:${metricsKey}`,
    onGridElement: registerGridNode,
    totalSlots
  })
  // A folder change replaces the entire slot list. The previous folder's
  // scroll window cannot supply the destinations for the first frame.
  const gridWindow = lastFolderIdRef.current === navigation.folderId
    ? measuredWindow
    : { ...measuredWindow, start: 0, end: folderCardCount + initialVisibleCount }

  const navOrderKey = useMemo(() => navigation.folderId + ':' + navigation.items.map(item => item.id).join(','),
    [navigation.folderId, navigation.items])
  useGridLayoutFlip(navGridRef, {
    idAttribute: 'data-bookmark-id',
    itemSelector: ':scope > [data-bookmark-id]',
    layoutKey: navOrderKey,
    disabled: dragUi.bookmarkDragging || dragUi.previewInitializing || dragUi.folderOrderDragging
  })

  useEffect(() => {
    const folderId = navigation.folderId
    if (!folderId) {
      return
    }
    return () => {
      setNewtabBookmarkGridNode(folderId, null)
    }
  }, [navigation.folderId])

  useLayoutEffect(() => {
    if (lastFolderIdRef.current === navigation.folderId) return
    lastFolderIdRef.current = navigation.folderId
    const pending = pendingNavTransitionRef.current
    pendingNavTransitionRef.current = null
    const root = navRootRef.current
    if (!pending || !root) return
    const entering = pending.direction === 'enter'
    const selector = entering ? '[data-breadcrumb-current]' : '[data-folder-card-id="' + CSS.escape(pending.folderId) + '"]'
    const target = root.querySelector<HTMLElement>(selector)
    const focus = target ?? root.querySelector<HTMLElement>('[data-breadcrumb-current], [data-folder-card-id], [data-bookmark-id]')
    focus?.focus({ preventScroll: true })
    focus?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    const { reduced, duration } = getExpansionTiming()
    const animations: Animation[] = []
    const from = pending.sourceRect
    const label = folderLabel(target)
    const to = folderOrigin(target)
    const grid = navGridRef.current ?? root.querySelector<HTMLElement>('.bookmark-folder-empty-state')
    if (shouldSkipMotion()) {
      if (reduced && grid) {
        const fade = grid.animate([{ opacity: .25 }, { opacity: 1 }], { duration })
        return () => fade.cancel()
      }
      return
    }
    const destinations = readFolderIcons(entering ? grid : target, !entering)
    if (target && label && from && to && label !== target) {
      const horizontal = from.left - to.left
      const vertical = from.top + from.height / 2 - to.top - to.height / 2
      const scale = from.font / to.font
      animations.push(label.animate([
        { transform: 'translate3d(' + horizontal + 'px, ' + vertical + 'px, 0) scale(' + scale + ')', transformOrigin: 'left center' },
        { transform: 'none', transformOrigin: 'left center' }
      ], { duration, easing: CONTINUITY_EASE_SETTLE }))
      const elevated = { zIndex: 20, overflow: 'visible' }
      animations.push(target.animate([elevated, elevated], { duration }))
    }
    if (grid) {
      const origin = entering ? from : to
      if (origin && navGridRef.current) {
        animations.push(...revealBookmarkTiles(grid, origin, target))
      } else {
        animations.push(grid.animate([{ opacity: 0 }, { opacity: 1 }], { duration }))
      }
    }
    animations.push(...animateFolderIcons(pending.icons, destinations, entering, duration + 70))
    return () => animations.forEach(animation => animation.cancel())
  }, [navigation.folderId])

  const handleBeforeOpenFolder = useCallback((folderId: string, element: HTMLElement) => {
    pendingNavTransitionRef.current = {
      direction: 'enter', folderId, sourceRect: folderOrigin(element), icons: readFolderIcons(element, true)
    }
  }, [])

  const handleBeforeBreadcrumbBack = (index: number) => {
    const folderId = navigation.breadcrumb[index + 1]?.folderId
    if (!folderId) return
    const crumb = navRootRef.current?.querySelector<HTMLElement>('[data-breadcrumb-id="' + CSS.escape(folderId) + '"]')
    pendingNavTransitionRef.current = {
      direction: 'back', folderId, sourceRect: folderOrigin(crumb ?? null), icons: readFolderIcons(navGridRef.current, false)
    }
  }

  const visibleFolderCards = useMemo(
    () => navigation.folderCards.slice(gridWindow.start, Math.min(gridWindow.end, folderCardCount)),
    [folderCardCount, gridWindow.end, gridWindow.start, navigation.folderCards]
  )
  const visibleItems = useMemo(() => {
    const start = Math.max(0, gridWindow.start - folderCardCount)
    const end = Math.max(0, gridWindow.end - folderCardCount)
    return navigation.items.slice(start, end)
  }, [folderCardCount, gridWindow.end, gridWindow.start, navigation.items])
  const isEmpty = folderCardCount === 0 && totalBookmarks === 0

  return (
    <div ref={navRootRef} className={BOOKMARK_NAVIGATION_CLASS}>
      {navigation.breadcrumb.length > 1 ? (
        <nav className={BOOKMARK_BREADCRUMB_CLASS} aria-label="书签导航路径">
          {navigation.breadcrumb.map((crumb, index) => (
            <BookmarkBreadcrumbItem
              crumb={crumb}
              isLast={index === navigation.breadcrumb.length - 1}
              onBeforeNavigate={index < navigation.breadcrumb.length - 1 ? () => handleBeforeBreadcrumbBack(index) : undefined}
              key={crumb.folderId || 'root'}
            />
          ))}
        </nav>
      ) : null}
      {isEmpty ? (
        <EmptyFolder state={navigation} standalone />
      ) : (
        <nav
          className={getBookmarkGridClass({ fixedLayout })}
          data-bookmark-grid-folder-id={navigation.folderId || undefined}
          aria-label={navigation.ariaLabel}
          ref={setGridElement}
          style={getGridWindowPadding(gridWindow, totalSlots)}
        >
          {visibleFolderCards.map((folder) => (
            <BookmarkFolderCard
              folder={folder}
              showTitles={showTitles}
              onBeforeOpen={(element) => handleBeforeOpenFolder(folder.folderId, element)}
              key={`folder-${folder.folderId}`}
            />
          ))}
          {visibleItems.map((item) => (
            <BookmarkTile
              dragActive={dragUi.bookmarkDragging}
              pending={dragUi.bookmarkPendingId === item.id}
              previewInitializing={dragUi.previewInitializing}
              state={item}
              showTitles={showTitles}
              key={item.id}
            />
          ))}
        </nav>
      )}
    </div>
  )
}

function BookmarkBreadcrumbItem({
  crumb,
  isLast,
  onBeforeNavigate
}: {
  crumb: BookmarkBreadcrumbItemViewModel
  isLast: boolean
  onBeforeNavigate?: () => void
}) {
  return (
    <>
      <NewtabGlassSurface as={Button} tone="chip"
        className={getBookmarkBreadcrumbButtonClass(isLast)}
        type="button"
        data-folder-drop-id={!isLast && crumb.folderId ? crumb.folderId : undefined}
        data-breadcrumb-id={crumb.folderId || undefined}
        data-breadcrumb-current={isLast ? 'true' : undefined}
        aria-current={isLast ? 'page' : undefined}
        onClick={(event) => {
          onBeforeNavigate?.()
          crumb.onNavigate(event)
        }}
        unstyled
      >
        {crumb.folderId ? null : <Icon name="Bookmark" size={13} aria-hidden="true" />}
        <span className={BOOKMARK_BREADCRUMB_LABEL_CLASS}>{crumb.title}</span>
      </NewtabGlassSurface>
      {isLast ? null : <span className={BOOKMARK_BREADCRUMB_SEP_CLASS} aria-hidden="true">/</span>}
    </>
  )
}

function PortalPanel({ state }: { state: PortalPanelState }) {
  return (
    <NewtabGlassSurface as="section" className={PORTAL_PANEL_CLASS} aria-label="Curator 常用和新近添加书签">
      <section className={QUICK_ACCESS_CLASS} aria-label="Curator 常用和新近添加书签">
        <QuickAccessPanel state={state.quickAccess} />
      </section>
    </NewtabGlassSurface>
  )
}

function QuickAccessPanel({ state }: { state: QuickAccessPanelState }) {
  return (
    <>
      {state.groups.map((group) => (
        <section className={QUICK_GROUP_CLASS} aria-label={`${group.label}书签`} key={group.label}>
          <div className={QUICK_HEADING_CLASS}>{group.label}</div>
          <div className={QUICK_LIST_CLASS}>
            {group.items.map((item) => (
              <NewtabGlassSurface
                as="a"
                tone="chip"
                className={QUICK_LINK_CLASS}
                href={item.url}
                title={`${item.title} · ${item.detail}`}
                draggable={false}
                data-bookmark-id={item.id}
                data-quick-reason={item.reason}
                onClick={item.onNavigate}
                onContextMenu={item.onContextMenu}
                key={item.id}
              >
                <span className={getQuickAccessMarkClass(item.reason)} aria-hidden="true">{item.badge}</span>
                <span className={QUICK_COPY_CLASS}>
                  <strong className={QUICK_COPY_TITLE_CLASS}>{item.title}</strong>
                  <span className={QUICK_COPY_DETAIL_CLASS}>{item.detail}</span>
                </span>
              </NewtabGlassSurface>
            ))}
          </div>
        </section>
      ))}
    </>
  )
}

function getQuickAccessMarkClass(reason: string): string {
  return reason === 'pinned'
    ? `${QUICK_MARK_CLASS} ${QUICK_MARK_PINNED_CLASS}`
    : `${QUICK_MARK_CLASS} ${QUICK_MARK_DEFAULT_CLASS}`
}

function FolderSectionHeader({ pending, state }: { pending: boolean; state: FolderSectionHeaderState }) {
  const displayTitle = state.title || '未命名文件夹'
  const addTitle = `添加书签到「${displayTitle}」`
  const setHeaderRef = useCallback((element: HTMLButtonElement | null) => {
    setNewtabBookmarkFolderHeaderNode(state.folderId, element)
  }, [state.folderId])
  const handlePointerDown = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    state.onDragPointerDown(event)
  }, [state])

  useEffect(() => {
    return () => {
      setNewtabBookmarkFolderHeaderNode(state.folderId, null)
    }
  }, [state.folderId])

  return (
    <>
      <NewtabGlassSurface as={Button} tone="chip"
        className={getFolderSectionHeaderClass({ dragging: state.dragging, pending })}
        type="button"
        data-folder-drag-handle={state.folderId}
        title={state.path || state.title}
        aria-label={`${state.title}，长按拖拽调整文件夹顺序`}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        onClick={state.onClick}
        onContextMenu={state.onContextMenu}
        onKeyDown={state.onReorderKeyDown}
        onPointerDown={handlePointerDown}
        ref={setHeaderRef}
        unstyled
      >
        <span className={FOLDER_SECTION_TITLE_CLASS}>{displayTitle}</span>
        <span className={FOLDER_SECTION_COUNT_CLASS}>
          <NumberPop text={state.bookmarkCount} />
        </span>
      </NewtabGlassSurface>
      <NewtabGlassSurface as={Button} tone="chip"
        className={FOLDER_SECTION_ADD_CLASS}
        type="button"
        aria-haspopup="dialog"
        data-add-bookmark-folder-id={state.folderId}
        title={addTitle}
        aria-label={addTitle}
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          state.onAddBookmark(event.currentTarget, state.folderId)
        }}
        onPointerDown={(event) => {
          event.stopPropagation()
        }}
        unstyled
      >
        <Icon name="Plus" size={12} strokeWidth={2} aria-hidden="true" />
      </NewtabGlassSurface>
    </>
  )
}


