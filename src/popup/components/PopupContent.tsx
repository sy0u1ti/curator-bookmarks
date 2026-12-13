import {
  createContext,
  lazy,
  memo,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type ReactNode
} from 'react'
import { createPortal } from 'react-dom'
import { PopupSelectionDock } from './PopupSelectionDock'
import { PopupRowSelectSlot } from './PopupRowSelectSlot'
import { formatOpenCountBadge } from '../../shared/search/frecency'
import { Button } from '../../ui/base/Button'
import { CloseButton } from '../../ui/base/CloseButton'
import {
  DialogBackdrop,
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPanel,
  DialogTitle
} from '../../ui/base/Dialog'
import { EmptyState } from '../../ui/base/EmptyState'
import { ErrorState } from '../../ui/base/ErrorState'
import { OptionActionsMenu, type OptionMenuAction } from '../../ui/base/OptionActionsMenu'
import { StableLabel } from '../../ui/base/StatusMessage'
import { StatusButton } from '../../ui/actions/StatusButton'
import { COPY_ACTION_LABELS } from '../../ui/actions/ActionFeedback'
import { IDLE_ACTION_FEEDBACK } from '../../shared/action-feedback'
import { Input } from '../../ui/base/Input'
import { Icon, type IconName } from '../../ui/icons/Icon'
import {
  buildChromeFaviconUrl,
  getBookmarkInitial,
  getBookmarkInitialStyle,
  matchesChromeDefaultFavicon
} from '../../shared/favicon-cache'
import { cx } from '../../ui/base/utils'
import { getMotionDurationMs, prefersReducedMotion } from '../../shared/motion'
import { computeMenuAnchorOrigin } from '../../shared/anchor-origin'
import { isKeyboardMotionInput } from '../../ui/motion/continuity'
import { MenuHighlightTracker } from '../../ui/motion/MenuHighlightTracker'
import { MotionPanel } from '../../ui/motion/MotionPanel'
import { createDragVelocity, dragScale } from '../../ui/motion/drag-motion'
import { observeDisclosureFlow } from '../../ui/motion/disclosure-flow'
import { useListFlip } from '../../ui/motion/useListFlip'
import { HighlightedText } from '../../ui/base/HighlightedText'
import { isShareableQrUrl } from '../../shared/qr-url'
import { isParameterizedBookmarkUrl } from '../../shared/parameterized-bookmark'
import { normalizeReadLaterUrl } from '../../shared/read-later'
import { formatReminderRelativeLabel, normalizeSafeReminderUrl } from '../../shared/bookmark-reminders'
import { STORAGE_KEYS } from '../../shared/constants'
import { loadContentSnapshotBookmarkIdSet } from '../../shared/content-snapshot-reader'
import { setPopupBookmarkQrOpen } from '../popup-qr-store'

const LazyBookmarkQrDialog = lazy(() =>
  import('../../ui/components/BookmarkQrDialog').then((module) => ({
    default: module.BookmarkQrDialog
  }))
)

const LazyBookmarkReminderDialog = lazy(() =>
  import('../../ui/components/BookmarkReminderDialog').then((module) => ({
    default: module.BookmarkReminderDialog
  }))
)
const LazyBookmarkSnapshotDialog = lazy(() =>
  import('../../ui/components/BookmarkSnapshotDialog').then((module) => ({
    default: module.BookmarkSnapshotDialog
  }))
)
import { PopupEmptyState } from './PopupEmptyState'
import type { BookmarkTagIndex } from '../../shared/bookmark-tags'
import { openPopupQuickTag } from '../popup-quick-tag-state'
import { PopupBookmarkPeekHost } from './PopupBookmarkPeekHost'
import { PopupQuickTagHost } from './PopupQuickTagHost'
import { PopupScrollToTop } from './PopupScrollToTop'
import { getPopupVirtualRange, getPopupHeldRange, includePopupVirtualSelection, POPUP_VIRTUAL_OVERSCAN } from '../popup-virtual-window'
import {
  subscribeNoPopupNavigation,
  usePopupNavigationStore,
  usePopupRowNavigation
} from '../popup-navigation-view-store'
import { getPopupBookmarkReorderTargetIndex } from '../popup-bookmark-reorder'
import {
  getPopupBookmarkDomain,
  getPopupFolderLabel,
  POPUP_BOOKMARK_ROW_HEIGHT
} from '../popup-row-presentation'
import { PopupDragGhost } from './PopupDragGhost'
import { MemoPopupFolderRow, PopupFolderPane } from './PopupFolderPane'
import { SidepanelFolderSplitter } from './SidepanelFolderSplitter'
import { readSidepanelFolderLayoutCache, writeSidepanelFolderLayoutCache, type SidepanelFolderLayoutCache } from '../sidepanel-folder-layout-cache'
import { resolveSidepanelAutoExpandOnDrag, usePopupBookmarkFolderDrop } from '../popup-folder-drop'
import {
  POPUP_FOLDER_SORT_OPTIONS,
  type PopupFolderSortMode
} from '../popup-folder-management'
import { isPopupContentNavigationKey } from '../popup-keyboard-navigation'
import { getPopupSearchGridAria, getPopupSearchResultId } from '../popup-workspace-state'
import { dispatchPopupChromeAction, usePopupChromeView } from '../popup-controller-store'
import { isOptionsSurface, isSidePanelSurface } from '../../shared/extension-surfaces'
import {
  folderCardClass,
  folderMainClass,
  folderRowClass,
  getFolderDepthStyle
} from './popup-folder-tree-styles'
import type {
  PopupActionMenuViewModel,
  PopupContentBookmarkRowViewModel,
  PopupContentFolderRowViewModel,
  PopupContentMainRowViewModel,
  PopupContentSearchResultViewModel,
  PopupContentViewModel,
  PopupFolderManagementViewModel,
  PopupSelectionViewModel
} from './PopupViewModels'

export interface PopupHostEnvironment {
  embeddedInOptions: boolean
  portalContainer?: HTMLElement | null
  onOpenSnapshotSettings?: () => void
}

const PopupHostEnvironmentContext = createContext<PopupHostEnvironment>({
  embeddedInOptions: false,
  portalContainer: null
})

export function PopupHostEnvironmentProvider({
  embeddedInOptions,
  portalContainer = null,
  onOpenSnapshotSettings,
  children
}: PopupHostEnvironment & { children: ReactNode }) {
  const value = useMemo(
    () => ({ embeddedInOptions, portalContainer, onOpenSnapshotSettings }),
    [embeddedInOptions, portalContainer, onOpenSnapshotSettings]
  )
  return (
    <PopupHostEnvironmentContext.Provider value={value}>
      {children}
    </PopupHostEnvironmentContext.Provider>
  )
}

const FOLDER_OPEN_TAB_GROUP_CONFIRM_THRESHOLD = 10

export interface PopupContentActionHandlers {
  onBookmarkLocateFolder?: (bookmarkId: string) => void
  onBookmarkOpen?: (bookmarkId: string) => void
  onBookmarkSelectFromContext?: (bookmarkId: string) => void
  onBookmarkSwipeSelect?: (
    startBookmarkId: string,
    endBookmarkId: string,
    targetSelected: boolean,
    baseSelectedIds: string[]
  ) => void
  onBookmarkToggleSelect?: (bookmarkId: string, shiftKey?: boolean) => void
  onBatchAddReadLaterSelected?: () => void
  onBatchCopyMarkdownSelected?: () => void
  onBatchDeleteSelected?: () => void
  onBatchMoveSelected?: (returnFocusElement?: HTMLElement | null) => void
  onBatchOpenGroupSelected?: () => void
  onBatchTagSelected?: (returnFocusElement?: HTMLElement | null) => void
  onClearSelection?: () => void
  onEmptyAction?: (action: string) => void
  onFilterTag?: (tag: string) => void
  onTagIndexChange?: (nextIndex: BookmarkTagIndex) => void
  onFolderCopyMarkdown?: (folderId: string) => void
  onFolderCreate?: (folderId: string, returnFocusElement?: HTMLElement | null) => void
  onFolderDelete?: (folderId: string, returnFocusElement?: HTMLElement | null) => void
  onFolderFilterApply?: () => void
  onFolderFilterChange?: (value: string) => void
  onFolderFilterClear?: () => void
  onFolderFilterEscape?: () => void
  onFolderFilterMove?: (delta: number, exitOnEmpty?: boolean, repeat?: boolean) => void
  onFolderFilter?: (folderId: string) => void
  onFolderFocus?: (index: number) => void
  onFolderMove?: (folderId: string, returnFocusElement?: HTMLElement | null) => void
  onFolderOpenTabGroup?: (folderId: string) => void
  onFolderRename?: (folderId: string, returnFocusElement?: HTMLElement | null) => void
  onFolderSaveWindowTabs?: (folderId: string) => void
  onFolderSort?: (folderId: string, sortMode: PopupFolderSortMode) => void
  onExpandFolderForDrop?: (folderId: string) => void
  onMoveBookmarksToFolder?: (bookmarkIds: string[], targetFolderId: string) => void
  onSidepanelFolderPrefsChange?: (patch: { collapsed?: boolean; height?: number | null }) => void
  onKeyboardNavigate?: (key: string, repeat?: boolean) => boolean
  onMenuAction?: (bookmarkId: string, action: string, returnFocusElement?: HTMLElement | null) => void
  onBookmarkReorder?: (bookmarkId: string, index: number) => void
  onReorderModeChange?: (active: boolean) => void
  onRowFocus?: (index: number) => void
  onResultHover?: (index: number) => void
  onSelectionModeChange?: (active: boolean) => void
  onToggleSelectAll?: () => void
}

const POPUP_CONTENT_SKELETON_FOLDER_ROWS = [
  { depth: 0, width: 0.44, count: 0.24 },
  { depth: 1, width: 0.52, count: 0.22 },
  { depth: 2, width: 0.62, count: 0.2 },
  { depth: 2, width: 0.48, count: 0.18 },
  { depth: 2, width: 0.56, count: 0.16 },
  { depth: 2, width: 0.42, count: 0.2 },
  { depth: 2, width: 0.66, count: 0.16 },
  { depth: 2, width: 0.46, count: 0.18 },
  { depth: 2, width: 0.54, count: 0.22 },
  { depth: 1, width: 0.64, count: 0.2 },
  { depth: 1, width: 0.48, count: 0.18 }
] as const

const POPUP_CONTENT_SKELETON_BOOKMARK_ROWS = [
  { title: '116px', url: '176px' },
  { title: '154px', url: '208px' },
  { title: '98px', url: '156px' },
  { title: '168px', url: '196px' },
  { title: '128px', url: '164px' },
  { title: '146px', url: '188px' },
  { title: '112px', url: '152px' }
] as const
const POPUP_CONTENT_SKELETON_ACTION_COUNT = 5

const workspaceShellClass =
  't-skel popup-t-skel popup-workspace-reveal relative h-full min-h-0'
const workspaceLayerClass = 'absolute inset-0 min-h-0'
const workspaceBackdropLayerClass = cx(
  workspaceLayerClass,
  'popup-workspace-backdrop pointer-events-none z-0 [contain:layout_paint]'
)
const workspaceSkeletonLayerClass = cx(
  workspaceLayerClass,
  't-skel-skeleton pointer-events-none z-[1] [contain:layout_paint]'
)
const workspaceContentLayerClass = cx(
  workspaceLayerClass,
  't-skel-content z-[2] [contain:layout_paint]'
)
const workspaceContentLoadingClass = 'pointer-events-none'
const workspaceClass =
  'popup-workspace relative grid h-full min-h-0 grid-cols-[221px_minmax(0,1fr)] gap-2 @max-[620px]/popup:grid-cols-[minmax(0,1fr)] @max-[620px]/popup:grid-rows-[minmax(108px,36%)_minmax(0,1fr)]'
const workspacePlaceholderClass = 'pointer-events-none'
const paneClass =
  'popup-surface flex min-h-0 min-w-0 flex-col overflow-hidden border-0 bg-ds-surface-1'
const mainPaneClass = cx(paneClass, 'popup-main-pane relative bg-ds-surface-1')
const skeletonMainPaneClass = cx(paneClass, 'popup-main-pane-skeleton relative bg-ds-surface-1')
const paneHeaderClass =
  'flex h-[42px] min-h-[42px] flex-none items-center justify-between gap-2 border-b border-ds-border-subtle px-[11px] text-xs font-semibold text-ds-text-primary'
const paneHeaderTitleClass = 'min-w-0 truncate'
const paneTitleMetaClass = 'font-medium text-ds-text-muted'
const paneCaptionClass = 'ml-auto min-w-0 truncate text-right font-medium text-ds-text-secondary'
const paneHeaderActionsClass = 'popup-pane-header-actions inline-flex flex-none items-center'
const paneHeaderActionClass = [
  'inline-flex h-7 flex-none items-center gap-1.5 rounded-ds-sm border border-transparent bg-transparent px-2 text-xs font-semibold text-ds-text-secondary outline-none',
  'transition-[border-color,background-color,color,scale,opacity] duration-ds-fast ease-ds-standard',
  'hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary focus-visible:border-ds-border-hover focus-visible:bg-ds-hover focus-visible:text-ds-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1',
  'active:scale-[var(--ds-press-scale)] disabled:cursor-default disabled:opacity-40'
].join(' ')
const paneHeaderActionActiveClass =
  'border-ds-accent/45 bg-ds-accent-soft text-ds-accent-text hover:border-ds-accent/65 hover:bg-ds-accent-soft hover:text-ds-accent-text'
const paneHeaderIconActionClass = [
  'inline-flex h-7 w-7 flex-none items-center justify-center rounded-ds-sm border border-transparent bg-transparent p-0 text-ds-text-secondary outline-none',
  'transition-[border-color,background-color,color,scale,opacity] duration-ds-fast ease-ds-standard',
  'hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary focus-visible:border-ds-border-hover focus-visible:bg-ds-hover focus-visible:text-ds-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1',
  'active:scale-[var(--ds-press-scale)] disabled:cursor-default disabled:opacity-40'
].join(' ')
const folderPaneHeaderClass = cx(paneHeaderClass, 'gap-1.5 px-[10px]')
const folderTreeClass =
  'popup-folder-tree ds-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-2 [scrollbar-gutter:stable]'
const mainListClass =
  'popup-main-list ds-scrollbar relative m-0 min-h-0 flex-1 list-none overflow-x-hidden overflow-y-auto p-2 [scrollbar-gutter:stable]'
// The filter lives in the existing 42px pane header, so it adds no height and
// no new pane. Geometry matches the folder rows' 34px rhythm, not the 40px
// main search shell, which would make the header grow.
const folderFilterShellClass = [
  'popup-folder-filter group/filter relative flex h-7 min-h-7 w-full min-w-0 items-center gap-1 rounded-ds-sm border border-transparent bg-ds-text-primary/[0.055] ds-inset-menu pl-1.5 pr-1.5 data-[has-value=true]:pr-6 text-ds-text-primary',
  'shadow-[0_0_0_3px_transparent] transition-[background-color,border-color] duration-ds-fast ease-ds-standard',
  'hover:border-ds-border hover:bg-ds-text-primary/[0.085]',
  'focus-within:border-ds-border-hover focus-within:bg-ds-text-primary/[0.085] focus-within:shadow-[0_0_0_3px_var(--ds-accent-soft)]'
].join(' ')
const folderFilterIconClass =
  'pointer-events-none flex-none text-ds-text-muted transition-colors duration-ds-fast ease-ds-standard group-focus-within/filter:text-ds-text-secondary'
const folderFilterEmptyClass =
  'grid place-items-center rounded-ds-sm px-3 py-6 text-center text-xs leading-[1.55] text-ds-text-muted'
const mainRowClass =
  'popup-main-row relative z-[1] grid min-h-[var(--popup-bookmark-row-height)] grid-cols-[minmax(0,1fr)] items-center border-t border-ds-border-subtle py-1'
const virtualSpacerClass = 'pointer-events-none block w-full'
const POPUP_FOLDER_ROW_HEIGHT = 34
const SIDEPANEL_DEFAULT_FOLDER_HEIGHT = 58 + 5 * POPUP_FOLDER_ROW_HEIGHT
const POPUP_VIRTUALIZATION_THRESHOLD = 24
const activeResultIndicatorClass = 'popup-active-result-indicator'
const rootFolderBranchClass =
  'relative inline-grid h-2 w-2 flex-none place-items-center justify-self-center rounded-full border border-ds-text-muted/60 bg-transparent'
const listButtonClass = [
  'popup-list-button flex min-h-12 w-full min-w-0 items-center gap-2.5 rounded-ds-sm border border-transparent bg-transparent text-left text-ds-text-primary outline-none',
  'transition-[border-color,background-color,color,scale] duration-ds-fast ease-ds-standard',
  'hover:border-ds-border-hover hover:bg-ds-hover focus-visible:border-ds-border-hover focus-visible:bg-ds-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1 active:scale-[0.993]'
].join(' ')
const listButtonBaseStyle: CSSProperties = {
  padding: '6px var(--popup-row-copy-rest-inset) 6px calc(var(--popup-row-label-inset) - var(--ds-stroke-width))'
}
const rowMainClass = 'popup-row-copy grid w-full min-w-0 gap-0.5'
const rowTitleClass =
  'min-w-0 truncate text-left text-[13px] font-semibold leading-tight text-ds-text-primary'
const rowSubtitleClass =
  'min-w-0 truncate text-left text-xs font-medium leading-tight text-ds-text-muted'
const rowMetadataClass = 'flex min-w-0 items-center gap-1.5 text-xs font-medium leading-tight text-ds-text-muted'
const rowDomainClass = 'min-w-0 truncate'
const rowFolderClass = 'min-w-0 max-w-[50%] truncate'
const rowNoteClass = 'inline-flex min-w-0 max-w-[44%] items-center gap-1 text-ds-text-secondary'
const rowTagChipClass = 'inline-flex h-4 max-w-[84px] shrink-0 cursor-pointer items-center overflow-hidden rounded-ds-xs border border-ds-border-subtle bg-ds-surface-3 px-1 text-[10px] font-medium leading-none text-ds-text-secondary transition-colors duration-ds-fast hover:border-ds-accent/45 hover:bg-ds-accent-soft hover:text-ds-accent-text'
const rowTagChipActiveClass = 'border-ds-accent/55 bg-ds-accent-soft text-ds-accent-text'
const resultCopyClass = 'popup-row-copy grid w-full min-w-0 gap-0.5'
const resultMatchReasonsClass = 'min-w-0 truncate text-xs font-medium leading-[14px] text-ds-text-secondary'
const rowActionsClass = 'popup-row-actions'
const rowActionRailClass = 'popup-row-actions-menu'
const rowActionButtonClass = [
  'inline-flex h-7 w-7 flex-none items-center justify-center rounded-ds-sm border-0 bg-ds-surface-3 text-ds-text-primary outline-none',
  'transition-[background-color,color,scale,opacity] duration-ds-fast ease-ds-standard',
  'hover:bg-ds-active hover:text-ds-accent-hover focus-visible:bg-ds-active focus-visible:text-ds-accent-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1',
  'active:scale-[var(--ds-press-scale)] motion-reduce:active:scale-100 disabled:cursor-default disabled:opacity-45'
].join(' ')
const rowActionTriggerClass = cx(
  'inline-flex h-7 w-7 flex-none items-center justify-center rounded-ds-sm border-0 bg-transparent text-ds-text-muted opacity-45 outline-none',
  'transition-[background-color,color,scale,opacity] duration-ds-fast ease-ds-standard',
  'hover:bg-ds-surface-3 hover:text-ds-text-primary hover:opacity-100 focus-visible:bg-ds-surface-3 focus-visible:text-ds-text-primary focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1',
  'active:scale-[var(--ds-press-scale)] motion-reduce:active:scale-100 disabled:cursor-default disabled:opacity-40',
  'popup-row-actions-trigger'
)
const rowActionDangerClass =
  'hover:bg-ds-danger-soft hover:text-ds-danger-text focus-visible:bg-ds-danger-soft focus-visible:text-ds-danger-text'
const parameterizedRowBadgeClass =
  'ml-1.5 inline-flex h-4 shrink-0 items-center rounded-ds-xs border border-ds-border-subtle bg-ds-surface-3 px-1 font-mono text-[10px] font-medium leading-none text-ds-text-secondary'
const openCountBadgeClass =
  'ml-1.5 inline-flex h-4 shrink-0 items-center rounded-ds-xs bg-ds-surface-3 px-1 font-mono text-[10px] leading-none text-ds-text-muted @max-[400px]/popup:hidden'
const rowReorderHandleClass = [
  'popup-bookmark-reorder-handle absolute right-[7px] top-1/2 z-[3] inline-flex h-10 w-10 -translate-y-1/2 touch-none select-none items-center justify-center rounded-ds-sm border border-transparent bg-transparent text-ds-text-muted outline-none',
  'transition-[border-color,background-color,color,opacity] duration-ds-fast ease-ds-standard',
  'cursor-grab hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary focus-visible:border-ds-border-hover focus-visible:bg-ds-hover focus-visible:text-ds-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1',
  'active:cursor-grabbing disabled:cursor-default disabled:opacity-40'
].join(' ')
const compactStateClass =
  'grid min-h-[90px] place-items-center px-4 py-3 text-center text-xs leading-[1.55] text-ds-text-muted'
const mainStateClass = cx(compactStateClass, 'min-h-full p-[18px]')
const skeletonBarBaseClass =
  'popup-skeleton-pulse rounded-full bg-[var(--ds-skeleton-fill)]'
const skeletonBarClass = cx(
  skeletonBarBaseClass,
  'block h-[9px] w-[calc(var(--skeleton-width,0.7)*100%)]'
)
const skeletonTextBarClass = cx(skeletonBarBaseClass, 'block max-w-full')
const skeletonDotClass =
  'popup-skeleton-pulse block h-7 w-7 rounded-ds-sm bg-[var(--ds-skeleton-fill-subtle)]'
const skeletonFolderTitleClass = cx(skeletonBarClass, 'min-w-[54px]')
const skeletonFolderCountClass =
  cx(skeletonBarClass, 'max-w-[30px] min-w-4 justify-self-end')
const skeletonHeaderMetaClass = cx(skeletonBarBaseClass, 'inline-block h-[8px] w-[64px] align-[0.5px]')
const skeletonBookmarkTitleClass = cx(skeletonTextBarClass, 'h-[10px]')
const skeletonBookmarkUrlClass = cx(skeletonTextBarClass, 'h-[7px] opacity-75')
const skeletonFolderBranchPlaceholderClass = 'inline-block h-2.5 w-2.5 flex-none'
const skeletonBookmarkTitleLineClass = cx(rowTitleClass, 'flex h-4 items-center')
const skeletonBookmarkSubtitleLineClass = cx(rowSubtitleClass, 'flex h-[15px] items-center')
const skeletonActionButtonClass = skeletonDotClass
const searchSkeletonClass = 'grid w-[min(100%,390px)] gap-3 self-stretch'
const searchSkeletonRowClass = 'grid gap-2 rounded-ds-sm bg-ds-text-primary/[0.018] px-[9px] py-2'
const POPUP_REORDER_MOUSE_THRESHOLD_PX = 6
const POPUP_REORDER_TOUCH_CANCEL_THRESHOLD_PX = 10
const POPUP_REORDER_LONG_PRESS_MS = 320
const POPUP_REORDER_AUTO_SCROLL_EDGE_PX = 36
const POPUP_REORDER_AUTO_SCROLL_MAX_PX = 13

function getBookmarkButtonStyle(): CSSProperties {
  return listButtonBaseStyle
}

interface PopupBookmarkReorderRowProps {
  busy: boolean
  dragging: boolean
  pending: boolean
  rippleDelayMs: number
  shiftY: number
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void
  onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => void
}

interface PopupBookmarkDragSession {
  bookmarkId: string
  clientX: number
  clientY: number
  displayUrl: string
  handle: HTMLButtonElement
  height: number
  offsetX: number
  offsetY: number
  path: string
  phase: 'pending' | 'dragging'
  pointerId: number
  pointerType: string
  rowLeft: number
  sourceIndex: number
  startX: number
  startY: number
  targetIndex: number
  title: string
  width: number
}

interface PopupBookmarkDragView {
  easing?: string
  scale: number
  bookmarkId: string
  displayUrl: string
  height: number
  left: number
  path: string
  phase: 'pending' | 'dragging' | 'settling'
  sourceIndex: number
  targetIndex: number
  title: string
  width: number
  top: number
}

function usePopupBookmarkReorderDrag({
  active,
  busy,
  mainListRef,
  onCommit,
  rowCount
}: {
  active: boolean
  busy: boolean
  mainListRef?: RefObject<HTMLDivElement | null>
  onCommit?: (bookmarkId: string, index: number) => void
  rowCount: number
}) {
  const sessionRef = useRef<PopupBookmarkDragSession | null>(null)
  const velocity = useMemo(createDragVelocity, [])
  const longPressTimerRef = useRef(0)
  const autoScrollFrameRef = useRef(0)
  const settleTimerRef = useRef(0)
  const [view, setView] = useState<PopupBookmarkDragView | null>(null)

  const stopAutoScroll = useCallback(() => {
    window.cancelAnimationFrame(autoScrollFrameRef.current)
    autoScrollFrameRef.current = 0
  }, [])

  const releasePointer = useCallback((session: PopupBookmarkDragSession | null) => {
    if (!session) return
    try {
      if (session.handle.hasPointerCapture(session.pointerId)) {
        session.handle.releasePointerCapture(session.pointerId)
      }
    } catch {
      // The pointer may already be released when the popup loses focus.
    }
  }, [])

  const clearSession = useCallback((clearView = true) => {
    window.clearTimeout(longPressTimerRef.current)
    longPressTimerRef.current = 0
    window.clearTimeout(settleTimerRef.current)
    settleTimerRef.current = 0
    stopAutoScroll()
    releasePointer(sessionRef.current)
    sessionRef.current = null
    if (clearView) {
      setView(null)
    }
  }, [releasePointer, stopAutoScroll])

  const resolveTargetIndex = useCallback((pointerY: number, sourceIndex: number): number => {
    const list = mainListRef?.current
    if (!list) return sourceIndex
    const rect = list.getBoundingClientRect()
    const paddingTop = Number.parseFloat(window.getComputedStyle(list).paddingTop) || 0
    return getPopupBookmarkReorderTargetIndex({
      containerTop: rect.top,
      paddingTop,
      pointerY,
      rowCount,
      rowHeight: POPUP_BOOKMARK_ROW_HEIGHT,
      scrollTop: list.scrollTop,
      sourceIndex
    })
  }, [mainListRef, rowCount])

  const toDragView = useCallback((session: PopupBookmarkDragSession): PopupBookmarkDragView => {
    const scale = dragScale()
    return {
      bookmarkId: session.bookmarkId,
      displayUrl: session.displayUrl,
      height: session.height,
      left: session.clientX - session.offsetX * scale,
      path: session.path,
      phase: session.phase,
      scale,
      sourceIndex: session.sourceIndex,
      targetIndex: session.targetIndex,
      title: session.title,
      top: session.clientY - session.offsetY * scale,
      width: session.width
    }
  }, [])

  const scheduleAutoScroll = useCallback(() => {
    if (autoScrollFrameRef.current) return

    const tick = () => {
      const session = sessionRef.current
      const list = mainListRef?.current
      if (!session || session.phase !== 'dragging' || !list) {
        autoScrollFrameRef.current = 0
        return
      }

      const rect = list.getBoundingClientRect()
      const distanceFromTop = session.clientY - rect.top
      const distanceFromBottom = rect.bottom - session.clientY
      let velocity = 0
      if (distanceFromTop < POPUP_REORDER_AUTO_SCROLL_EDGE_PX) {
        const intensity = 1 - Math.max(0, distanceFromTop) / POPUP_REORDER_AUTO_SCROLL_EDGE_PX
        velocity = -Math.ceil(POPUP_REORDER_AUTO_SCROLL_MAX_PX * intensity)
      } else if (distanceFromBottom < POPUP_REORDER_AUTO_SCROLL_EDGE_PX) {
        const intensity = 1 - Math.max(0, distanceFromBottom) / POPUP_REORDER_AUTO_SCROLL_EDGE_PX
        velocity = Math.ceil(POPUP_REORDER_AUTO_SCROLL_MAX_PX * intensity)
      }

      if (velocity) {
        const previousScrollTop = list.scrollTop
        list.scrollTop = Math.max(0, Math.min(
          previousScrollTop + velocity,
          Math.max(0, list.scrollHeight - list.clientHeight)
        ))
        if (list.scrollTop !== previousScrollTop) {
          session.targetIndex = resolveTargetIndex(session.clientY, session.sourceIndex)
          setView(toDragView(session))
        }
      }

      autoScrollFrameRef.current = window.requestAnimationFrame(tick)
    }

    autoScrollFrameRef.current = window.requestAnimationFrame(tick)
  }, [mainListRef, resolveTargetIndex, toDragView])

  const beginDrag = useCallback(() => {
    const session = sessionRef.current
    if (!session || session.phase === 'dragging') return
    window.clearTimeout(longPressTimerRef.current)
    longPressTimerRef.current = 0
    session.phase = 'dragging'
    session.targetIndex = resolveTargetIndex(session.clientY, session.sourceIndex)
    try {
      session.handle.setPointerCapture(session.pointerId)
    } catch {
      // Synthetic pointers and released touch contacts may not be capturable.
    }
    setView(toDragView(session))
    scheduleAutoScroll()
  }, [resolveTargetIndex, scheduleAutoScroll, toDragView])

  const cancelDrag = useCallback(() => {
    clearSession(true)
  }, [clearSession])

  const settleDrag = useCallback((session: PopupBookmarkDragSession) => {
    const list = mainListRef?.current
    const listRect = list?.getBoundingClientRect()
    const listStyle = list ? window.getComputedStyle(list) : null
    const paddingTop = Number.parseFloat(listStyle?.paddingTop || '') || 0
    const paddingLeft = Number.parseFloat(listStyle?.paddingLeft || '') || 0
    const targetLeft = listRect ? listRect.left + paddingLeft : session.rowLeft
    const targetTop = listRect && list
      ? listRect.top + paddingTop + session.targetIndex * POPUP_BOOKMARK_ROW_HEIGHT - list.scrollTop
      : session.clientY - session.offsetY

    releasePointer(session)
    stopAutoScroll()
    window.clearTimeout(longPressTimerRef.current)
    longPressTimerRef.current = 0
    sessionRef.current = null
    const preview = toDragView(session)
    const settleDuration = prefersReducedMotion() ? 1 : getMotionDurationMs('--drag-settle-dur', 160)
    setView({
      ...preview,
      scale: 1,
      easing: velocity.easing(targetLeft - preview.left, targetTop - preview.top, settleDuration),
      left: targetLeft,
      phase: 'settling',
      top: targetTop
    })

    if (session.targetIndex !== session.sourceIndex) {
      onCommit?.(session.bookmarkId, session.targetIndex)
    }

    settleTimerRef.current = window.setTimeout(() => {
      settleTimerRef.current = 0
      setView(null)
    }, settleDuration)
  }, [mainListRef, onCommit, releasePointer, stopAutoScroll, toDragView, velocity])

  const dragListenersActive = view?.phase === 'pending' || view?.phase === 'dragging'

  useLayoutEffect(() => {
    if (!dragListenersActive) return
    const handlePointerMove = (event: PointerEvent) => {
      const session = sessionRef.current
      if (!session || event.pointerId !== session.pointerId) return
      velocity.sample(event.clientX, event.clientY)
      session.clientX = event.clientX
      session.clientY = event.clientY

      if (session.phase === 'pending') {
        const distance = Math.hypot(event.clientX - session.startX, event.clientY - session.startY)
        if (session.pointerType === 'mouse') {
          if (distance < POPUP_REORDER_MOUSE_THRESHOLD_PX) return
          beginDrag()
        } else {
          if (distance >= POPUP_REORDER_TOUCH_CANCEL_THRESHOLD_PX) {
            cancelDrag()
          }
          return
        }
      }

      const activeSession = sessionRef.current
      if (!activeSession || activeSession.phase !== 'dragging') return
      event.preventDefault()
      activeSession.targetIndex = resolveTargetIndex(event.clientY, activeSession.sourceIndex)
      setView(toDragView(activeSession))
    }

    const handlePointerUp = (event: PointerEvent) => {
      const session = sessionRef.current
      if (!session || event.pointerId !== session.pointerId) return
      if (session.phase === 'dragging') {
        event.preventDefault()
        session.clientX = event.clientX
        session.clientY = event.clientY
        session.targetIndex = resolveTargetIndex(event.clientY, session.sourceIndex)
        settleDrag(session)
        return
      }
      cancelDrag()
    }

    const handlePointerCancel = (event: PointerEvent) => {
      if (sessionRef.current?.pointerId === event.pointerId) {
        cancelDrag()
      }
    }

    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && sessionRef.current) {
        event.preventDefault()
        event.stopPropagation()
        cancelDrag()
      }
    }

    window.addEventListener('pointermove', handlePointerMove, { passive: false })
    window.addEventListener('pointerup', handlePointerUp, { passive: false })
    window.addEventListener('pointercancel', handlePointerCancel)
    window.addEventListener('keydown', handleKeyDown, true)
    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerCancel)
      window.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [beginDrag, cancelDrag, dragListenersActive, resolveTargetIndex, settleDrag, toDragView])

  useEffect(() => {
    if (!active || (busy && sessionRef.current)) {
      cancelDrag()
    }
  }, [active, busy, cancelDrag])

  useEffect(() => {
    return () => {
      window.clearTimeout(longPressTimerRef.current)
      window.clearTimeout(settleTimerRef.current)
      window.cancelAnimationFrame(autoScrollFrameRef.current)
      releasePointer(sessionRef.current)
      sessionRef.current = null
    }
  }, [releasePointer])

  const startDrag = useCallback((
    row: PopupContentBookmarkRowViewModel,
    event: ReactPointerEvent<HTMLButtonElement>
  ) => {
    if (!active || busy || rowCount < 2 || (event.pointerType === 'mouse' && event.button !== 0)) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    clearSession(true)

    const rowElement = event.currentTarget.closest<HTMLElement>('.popup-main-row')
    if (!rowElement) return
    const rect = rowElement.getBoundingClientRect()
    event.currentTarget.focus({ preventScroll: true })
    velocity.reset()
    velocity.sample(event.clientX, event.clientY)
    const session: PopupBookmarkDragSession = {
      bookmarkId: row.bookmarkId,
      clientX: event.clientX,
      clientY: event.clientY,
      displayUrl: getPopupBookmarkDomain(row.url, row.displayUrl),
      handle: event.currentTarget,
      height: rect.height || POPUP_BOOKMARK_ROW_HEIGHT,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
      path: row.path || '',
      phase: 'pending',
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      rowLeft: rect.left,
      sourceIndex: row.index,
      startX: event.clientX,
      startY: event.clientY,
      targetIndex: row.index,
      title: row.title,
      width: rect.width
    }
    sessionRef.current = session
    setView(toDragView(session))

    if (event.pointerType !== 'mouse') {
      longPressTimerRef.current = window.setTimeout(() => {
        beginDrag()
      }, POPUP_REORDER_LONG_PRESS_MS)
    }
  }, [active, beginDrag, busy, clearSession, rowCount, toDragView])

  const getRowProps = useCallback((row: PopupContentBookmarkRowViewModel): PopupBookmarkReorderRowProps => {
    let shiftY = 0
    let rippleDelayMs = 0
    if (view?.phase === 'dragging') {
      const distance = Math.abs(row.index - view.targetIndex)
      rippleDelayMs = Math.min(5, distance) * 22
      if (view.targetIndex < view.sourceIndex && row.index >= view.targetIndex && row.index < view.sourceIndex) {
        shiftY = POPUP_BOOKMARK_ROW_HEIGHT
      } else if (view.targetIndex > view.sourceIndex && row.index > view.sourceIndex && row.index <= view.targetIndex) {
        shiftY = -POPUP_BOOKMARK_ROW_HEIGHT
      } else if (view.targetIndex !== view.sourceIndex && row.index !== view.sourceIndex && distance > 0 && distance <= 2) {
        const lean = Math.round(5 * Math.pow(0.7, distance - 1))
        shiftY = row.index < view.targetIndex ? -lean : lean
      }
    }

    return {
      busy,
      dragging: view?.phase === 'dragging' && view.bookmarkId === row.bookmarkId,
      pending: view?.phase === 'pending' && view.bookmarkId === row.bookmarkId,
      rippleDelayMs,
      shiftY,
      onKeyDown: (event) => {
        if (!event.altKey || event.ctrlKey || event.metaKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        if (!busy) {
          onCommit?.(row.bookmarkId, row.index + (event.key === 'ArrowUp' ? -1 : 1))
        }
      },
      onPointerDown: (event) => startDrag(row, event)
    }
  }, [busy, onCommit, startDrag, view])

  const ghost = view && view.phase !== 'pending' && typeof document !== 'undefined'
    ? createPortal(
        <div
          className="popup-bookmark-drag-ghost"
          data-settling={view.phase === 'settling' ? 'true' : undefined}
          aria-hidden="true"
          style={{
            height: `${view.height}px`,
            transform: `translate3d(${view.left}px, ${view.top}px, 0) scale(${view.scale})`,
            transitionTimingFunction: view.easing,
            width: `${view.width}px`
          }}
        >
          <span className={rowMainClass}>
            <span className={rowTitleClass}>{view.title}</span>
            <span className={rowSubtitleClass}>{view.displayUrl}</span>
          </span>
          <Icon name="GripVertical" size={16} aria-hidden="true" />
        </div>,
        document.body
      )
    : null

  const insertionIndex =
    view?.phase === 'dragging' && view.targetIndex !== view.sourceIndex
      ? view.targetIndex
      : null

  return {
    dragging: view?.phase === 'dragging',
    getRowProps,
    ghost,
    insertionIndex
  }
}

const POPUP_SWIPE_SELECT_THRESHOLD_PX = 6
const POPUP_SWIPE_AUTO_SCROLL_TOP_EDGE_PX = 44
const POPUP_SWIPE_AUTO_SCROLL_BOTTOM_EDGE_PX = 76
const POPUP_SWIPE_AUTO_SCROLL_MAX_PX = 16

interface PopupBookmarkSwipeSelectSession {
  activated: boolean
  baseSelectedIds: string[]
  clientY: number
  hasAutoScrolled: boolean
  lastIndex: number
  pointerId: number
  pointerType: string
  startBookmarkId: string
  startIndex: number
  startY: number
  startedInBottomEdge: boolean
  startedInTopEdge: boolean
  targetSelected: boolean
}

function resolveSwipeSelectRowIndex(
  list: HTMLElement,
  rows: readonly PopupContentMainRowViewModel[],
  clientY: number
): number {
  if (!rows.length) {
    return -1
  }
  const rect = list.getBoundingClientRect()
  const paddingTop = Number.parseFloat(window.getComputedStyle(list).paddingTop || '') || 0
  const clampedClientY = Math.max(rect.top + paddingTop, Math.min(rect.bottom - 1, clientY))
  const contentY = Math.max(0, list.scrollTop + (clampedClientY - rect.top) - paddingTop)
  if (rows[0]?.kind === 'bookmark') {
    return Math.max(0, Math.min(rows.length - 1, Math.floor(contentY / POPUP_BOOKMARK_ROW_HEIGHT)))
  }
  let offset = 0
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]
    const rowHeight = row.kind === 'result' ? row.presentation.rowHeight : POPUP_BOOKMARK_ROW_HEIGHT
    if (contentY < offset + rowHeight) {
      return index
    }
    offset += rowHeight
  }
  return rows.length - 1
}

function usePopupBookmarkSwipeSelect({
  active,
  busy,
  mainListRef,
  onSwipeSelect,
  rows
}: {
  active: boolean
  busy: boolean
  mainListRef?: RefObject<HTMLDivElement | null>
  onSwipeSelect?: PopupContentActionHandlers['onBookmarkSwipeSelect']
  rows: readonly PopupContentMainRowViewModel[]
}) {
  const sessionRef = useRef<PopupBookmarkSwipeSelectSession | null>(null)
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const onSwipeSelectRef = useRef(onSwipeSelect)
  onSwipeSelectRef.current = onSwipeSelect
  const autoScrollFrameRef = useRef(0)
  const suppressClickCleanupRef = useRef<(() => void) | null>(null)
  const [listening, setListening] = useState(false)
  const [swiping, setSwiping] = useState(false)

  const stopAutoScroll = useCallback(() => {
    if (autoScrollFrameRef.current) {
      window.cancelAnimationFrame(autoScrollFrameRef.current)
      autoScrollFrameRef.current = 0
    }
  }, [])

  const armSuppressTrailingClick = useCallback(() => {
    suppressClickCleanupRef.current?.()
    let timerId = 0
    const cleanup = () => {
      window.removeEventListener('click', handleClickCapture, true)
      if (timerId) {
        window.clearTimeout(timerId)
        timerId = 0
      }
      if (suppressClickCleanupRef.current === cleanup) {
        suppressClickCleanupRef.current = null
      }
    }
    const handleClickCapture = (clickEvent: MouseEvent) => {
      clickEvent.preventDefault()
      clickEvent.stopPropagation()
      cleanup()
    }
    window.addEventListener('click', handleClickCapture, true)
    timerId = window.setTimeout(cleanup, 0)
    suppressClickCleanupRef.current = cleanup
  }, [])

  const applyAtClientY = useCallback((session: PopupBookmarkSwipeSelectSession, clientY: number) => {
    const list = mainListRef?.current
    const currentRows = rowsRef.current
    if (!list || !currentRows.length) {
      return
    }
    const hoveredIndex = resolveSwipeSelectRowIndex(list, currentRows, clientY)
    if (hoveredIndex < 0) {
      return
    }
    const targetRow = currentRows[hoveredIndex]
    if (!targetRow) {
      return
    }
    if (!session.activated) {
      const movedEnough = hoveredIndex !== session.startIndex || Math.abs(clientY - session.startY) >= POPUP_SWIPE_SELECT_THRESHOLD_PX
      if (!movedEnough) {
        return
      }
      session.activated = true
      session.lastIndex = hoveredIndex
      setSwiping(true)
      onSwipeSelectRef.current?.(
        session.startBookmarkId,
        targetRow.bookmarkId,
        session.targetSelected,
        session.baseSelectedIds
      )
      return
    }
    if (hoveredIndex !== session.lastIndex) {
      session.lastIndex = hoveredIndex
      onSwipeSelectRef.current?.(
        session.startBookmarkId,
        targetRow.bookmarkId,
        session.targetSelected,
        session.baseSelectedIds
      )
    }
  }, [mainListRef])

  const scheduleAutoScroll = useCallback(() => {
    if (autoScrollFrameRef.current) {
      return
    }
    const tick = () => {
      const session = sessionRef.current
      const list = mainListRef?.current
      if (!session || !session.activated || !list) {
        autoScrollFrameRef.current = 0
        return
      }
      const rect = list.getBoundingClientRect()
      const distanceFromTop = session.clientY - rect.top
      const distanceFromBottom = rect.bottom - session.clientY
      let velocity = 0
      const blockTopScroll = session.startedInTopEdge && session.clientY > session.startY && !session.hasAutoScrolled
      const blockBottomScroll = session.startedInBottomEdge && session.clientY < session.startY && !session.hasAutoScrolled
      if (distanceFromTop < POPUP_SWIPE_AUTO_SCROLL_TOP_EDGE_PX && !blockTopScroll) {
        const intensity = 1 - Math.max(0, distanceFromTop) / POPUP_SWIPE_AUTO_SCROLL_TOP_EDGE_PX
        velocity = -Math.ceil(POPUP_SWIPE_AUTO_SCROLL_MAX_PX * intensity)
      } else if (distanceFromBottom < POPUP_SWIPE_AUTO_SCROLL_BOTTOM_EDGE_PX && !blockBottomScroll) {
        const intensity = 1 - Math.max(0, distanceFromBottom) / POPUP_SWIPE_AUTO_SCROLL_BOTTOM_EDGE_PX
        velocity = Math.ceil(POPUP_SWIPE_AUTO_SCROLL_MAX_PX * intensity)
      }
      if (velocity) {
        const previousScrollTop = list.scrollTop
        const maxScrollTop = Math.max(0, list.scrollHeight - list.clientHeight)
        list.scrollTop = Math.max(0, Math.min(previousScrollTop + velocity, maxScrollTop))
        if (list.scrollTop !== previousScrollTop) {
          session.hasAutoScrolled = true
          applyAtClientY(session, session.clientY)
        }
      }
      autoScrollFrameRef.current = window.requestAnimationFrame(tick)
    }
    autoScrollFrameRef.current = window.requestAnimationFrame(tick)
  }, [applyAtClientY, mainListRef])

  const endSession = useCallback((suppressClick: boolean) => {
    stopAutoScroll()
    sessionRef.current = null
    setListening(false)
    setSwiping(false)
    if (suppressClick) {
      armSuppressTrailingClick()
    }
  }, [armSuppressTrailingClick, stopAutoScroll])

  useEffect(() => {
    if (!active || busy) {
      if (sessionRef.current) {
        endSession(false)
      }
    }
  }, [active, busy, endSession])

  useEffect(() => () => {
    stopAutoScroll()
    suppressClickCleanupRef.current?.()
  }, [stopAutoScroll])

  useLayoutEffect(() => {
    if (!listening) {
      return
    }
    const handlePointerMove = (event: PointerEvent) => {
      const session = sessionRef.current
      if (!session || event.pointerId !== session.pointerId) {
        return
      }
      if (session.pointerType === 'mouse' && (event.buttons & 1) === 0) {
        endSession(session.activated)
        return
      }
      session.clientY = event.clientY
      const wasActivated = session.activated
      applyAtClientY(session, event.clientY)
      if (session.activated) {
        event.preventDefault()
        if (!wasActivated) {
          scheduleAutoScroll()
        }
      }
    }
    const handlePointerUp = (event: PointerEvent) => {
      const session = sessionRef.current
      if (!session || event.pointerId !== session.pointerId) {
        return
      }
      if (session.activated) {
        event.preventDefault()
        applyAtClientY(session, event.clientY)
        endSession(true)
        return
      }
      endSession(false)
    }
    const handlePointerCancel = (event: PointerEvent) => {
      const session = sessionRef.current
      if (!session || event.pointerId !== session.pointerId) {
        return
      }
      endSession(session.activated)
    }
    const handleWindowBlur = () => {
      const session = sessionRef.current
      if (!session) {
        return
      }
      endSession(session.activated)
    }
    window.addEventListener('pointermove', handlePointerMove, { passive: false })
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerCancel)
    window.addEventListener('blur', handleWindowBlur)
    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerCancel)
      window.removeEventListener('blur', handleWindowBlur)
    }
  }, [applyAtClientY, endSession, listening, scheduleAutoScroll])

  const onListPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!active || busy || event.button !== 0) {
      return
    }
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
      return
    }
    const target = event.target instanceof Element ? event.target : null
    if (!target) {
      return
    }
    if (event.pointerType === 'touch' && !target.closest('.popup-row-checkbox')) {
      return
    }
    const rowElement = target.closest<HTMLElement>('[data-bookmark-id][data-popup-row-index]')
    if (!rowElement) {
      return
    }
    const startIndex = Number(rowElement.dataset.popupRowIndex)
    const startBookmarkId = rowElement.dataset.bookmarkId || ''
    const currentRows = rowsRef.current
    if (!Number.isInteger(startIndex) || startIndex < 0 || startIndex >= currentRows.length) {
      return
    }
    const startRow = currentRows[startIndex]
    if (!startRow || startRow.bookmarkId !== startBookmarkId) {
      return
    }
    // Dragging an already-selected row body initiates batch drag-to-folder; checkbox stays swipe-select.
    if (startRow.selected && !target.closest('.popup-row-checkbox')) {
      return
    }
    const baseSelectedIds = currentRows
      .filter((row) => Boolean(row.selected))
      .map((row) => row.bookmarkId)
    const listRect = mainListRef?.current?.getBoundingClientRect()
    sessionRef.current = {
      activated: false,
      baseSelectedIds,
      clientY: event.clientY,
      hasAutoScrolled: false,
      lastIndex: startIndex,
      pointerId: event.pointerId,
      pointerType: event.pointerType || 'mouse',
      startBookmarkId,
      startIndex,
      startY: event.clientY,
      startedInBottomEdge: Boolean(listRect && listRect.bottom - event.clientY < POPUP_SWIPE_AUTO_SCROLL_BOTTOM_EDGE_PX),
      startedInTopEdge: Boolean(listRect && event.clientY - listRect.top < POPUP_SWIPE_AUTO_SCROLL_TOP_EDGE_PX),
      targetSelected: !startRow.selected
    }
    setListening(true)
  }, [active, busy, mainListRef])

  return {
    onListPointerDown,
    swiping
  }
}

// Transient notices and in-flight search state share the pane header with the
// title instead of reserving a separate row that is empty most of the time.
function PaneCaption() {
  const { viewCaption } = usePopupChromeView()
  return (
    <span id="view-caption" className={paneCaptionClass} role="status" aria-live="polite" title={viewCaption || undefined}>
      {viewCaption}
    </span>
  )
}

export function PopupContent({
  activeResultIndicatorRef,
  activeResultRef: activeResultRefProp,
  activeFolderRef,
  folderTreeRef,
  workspaceRef,
  handlers,
  mainListRef: mainListRefProp,
  onRowsLayout,
  retainingSearchRows = false,
  revealActiveRow = true,
  heldDirection = 0,
  state
}: {
  activeResultIndicatorRef?: RefObject<HTMLDivElement | null>
  activeResultRef?: RefObject<HTMLLIElement | null>
  activeFolderRef?: RefObject<HTMLDivElement | null>
  folderTreeRef?: RefObject<HTMLDivElement | null>
  workspaceRef?: RefObject<HTMLDivElement | null>
  handlers?: PopupContentActionHandlers
  mainListRef?: RefObject<HTMLDivElement | null>
  onRowsLayout?: () => void
  retainingSearchRows?: boolean
  revealActiveRow?: boolean
  heldDirection?: -1 | 0 | 1
  state: PopupContentViewModel
}) {
  const fallbackMainListRef = useRef<HTMLDivElement | null>(null)
  const fallbackActiveResultRef = useRef<HTMLLIElement | null>(null)
  const mainListRef = mainListRefProp ?? fallbackMainListRef
  const activeResultRef = activeResultRefProp ?? fallbackActiveResultRef
  const navigation = usePopupNavigationStore()
  const selection = navigation?.getSnapshot().state
  const sidebarRows = state.sidebarRows || state.rows.filter((row): row is PopupContentFolderRowViewModel => row.kind === 'folder')
  const mainRows = state.mainRows || state.rows.filter((row): row is PopupContentMainRowViewModel => row.kind !== 'folder')
  const mode = state.mode || (mainRows.some((row) => row.kind === 'result') ? 'search' : 'tree')
  const title = state.title || (mode === 'search' ? '搜索结果' : '全部书签')
  const meta = state.meta || `${mainRows.length} 条`
  const isLoading = Boolean(state.loading)
  const workspaceReveal = useDecoupledWorkspaceReveal(isLoading)
  const scrollLayerRef = usePopupScrollLayer(isLoading)
  const reorderActive = Boolean(state.reorder?.active && mode === 'tree')
  const multiSelect = state.selection
  const multiSelectActive = Boolean(multiSelect?.active && !reorderActive)
  const folderManagement = state.folderManagement
  const hostEnvironment = useContext(PopupHostEnvironmentContext)
  const embeddedInOptions = hostEnvironment.embeddedInOptions || isOptionsSurface()
  const resolvedPortalContainer =
    hostEnvironment.portalContainer ??
    (!embeddedInOptions && typeof document !== 'undefined'
      ? (document.getElementById('popup-root') ?? undefined)
      : undefined)
  const [folderContextMenu, setFolderContextMenu] = useState<PopupFolderContextMenuState | null>(null)
  const [bookmarkContextMenu, setBookmarkContextMenu] = useState<PopupBookmarkContextMenuState | null>(null)
  const [qrTarget, setQrTarget] = useState<{
    bookmarkId?: string
    title: string
    url: string
    triggerElement?: HTMLElement | null
  } | null>(null)
  const [qrDialogMounted, setQrDialogMounted] = useState(false)
  const [qrSurfaceMounted, setQrSurfaceMounted] = useState(false)
  const [reminderTarget, setReminderTarget] = useState<{
    bookmarkId: string
    title: string
    url: string
    triggerElement?: HTMLElement | null
  } | null>(null)
  const [reminderDialogMounted, setReminderDialogMounted] = useState(false)
  const [reminderSurfaceMounted, setReminderSurfaceMounted] = useState(false)
  const [snapshotBookmarkIds, setSnapshotBookmarkIds] = useState<Set<string>>(() => new Set())
  const [snapshotTarget, setSnapshotTarget] = useState<{
    bookmarkId: string
    title: string
    url: string
    highlightQuery?: string
    triggerElement?: HTMLElement | null
  } | null>(null)
  const [snapshotDialogMounted, setSnapshotDialogMounted] = useState(false)
  const [snapshotSurfaceMounted, setSnapshotSurfaceMounted] = useState(false)
  const [tabGroupConfirm, setTabGroupConfirm] = useState<{
    folderId: string
    folderTitle: string
    tabCount: number
    triggerElement?: HTMLElement | null
  } | null>(null)

  const restoreTargetFocus = useCallback((triggerElement?: HTMLElement | null) => {
    if (!triggerElement) {
      return
    }
    window.requestAnimationFrame(() => {
      if (triggerElement.isConnected) {
        triggerElement.focus({ preventScroll: true })
      }
    })
  }, [])

  useEffect(() => {
    if (qrTarget && !qrDialogMounted) {
      setQrDialogMounted(true)
    }
    if (!qrTarget) {
      setQrSurfaceMounted(false)
    }
  }, [qrTarget, qrDialogMounted])

  useEffect(() => {
    let active = true
    const refreshSnapshots = () => {
      void loadContentSnapshotBookmarkIdSet()
        .then((ids) => { if (active) setSnapshotBookmarkIds(ids) })
        .catch((error) => { console.warn('读取本地快照索引失败。', error) })
    }
    refreshSnapshots()
    const listener = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName === 'local' && STORAGE_KEYS.contentSnapshotIndex in changes) refreshSnapshots()
    }
    chrome.storage?.onChanged?.addListener(listener)
    return () => {
      active = false
      chrome.storage?.onChanged?.removeListener(listener)
    }
  }, [])

  useEffect(() => {
    if (reminderTarget && !reminderDialogMounted) {
      setReminderDialogMounted(true)
    }
    if (!reminderTarget) {
      setReminderSurfaceMounted(false)
    }
  }, [reminderTarget, reminderDialogMounted])

  useEffect(() => {
    if (snapshotTarget && !snapshotDialogMounted) {
      setSnapshotDialogMounted(true)
    }
    if (!snapshotTarget) {
      setSnapshotSurfaceMounted(false)
    }
  }, [snapshotTarget, snapshotDialogMounted])

  useEffect(() => {
    setPopupBookmarkQrOpen(qrSurfaceMounted || reminderSurfaceMounted || snapshotSurfaceMounted || tabGroupConfirm !== null)
    return () => {
      setPopupBookmarkQrOpen(false)
    }
  }, [qrSurfaceMounted, reminderSurfaceMounted, snapshotSurfaceMounted, tabGroupConfirm])

  useEffect(() => {
    const pendingQr = qrTarget !== null && !qrSurfaceMounted
    const pendingReminder = reminderTarget !== null && !reminderSurfaceMounted
    const pendingSnapshot = snapshotTarget !== null && !snapshotSurfaceMounted
    if (!pendingQr && !pendingReminder && !pendingSnapshot) {
      return
    }
    const handlePendingEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (pendingQr) {
        const triggerElement = qrTarget?.triggerElement
        setQrTarget(null)
        restoreTargetFocus(triggerElement)
      }
      if (pendingReminder) {
        const triggerElement = reminderTarget?.triggerElement
        setReminderTarget(null)
        restoreTargetFocus(triggerElement)
      }
      if (pendingSnapshot) {
        const triggerElement = snapshotTarget?.triggerElement
        setSnapshotTarget(null)
        restoreTargetFocus(triggerElement)
      }
    }
    document.addEventListener('keydown', handlePendingEscape, true)
    return () => {
      document.removeEventListener('keydown', handlePendingEscape, true)
    }
  }, [qrTarget, qrSurfaceMounted, reminderTarget, reminderSurfaceMounted, snapshotTarget, snapshotSurfaceMounted, restoreTargetFocus])
  const openFolderContextMenu = useCallback((
    row: PopupContentFolderRowViewModel,
    clientX: number,
    clientY: number,
    triggerElement: HTMLElement | null
  ) => {
    setBookmarkContextMenu(null)
    setFolderContextMenu({
      canManage: Boolean(row.canManage),
      folderId: row.folderId,
      isRootAll: Boolean(row.root),
      title: row.title,
      triggerElement,
      x: clientX,
      y: clientY
    })
  }, [])
  const closeFolderContextMenu = useCallback((restoreFocus = false) => {
    setFolderContextMenu((current) => {
      if (restoreFocus && current?.triggerElement?.isConnected) {
        window.requestAnimationFrame(() => current.triggerElement?.focus({ preventScroll: true }))
      }
      return null
    })
  }, [])
  const openBookmarkContextMenu = useCallback((
    row: PopupContentMainRowViewModel,
    clientX: number,
    clientY: number,
    triggerElement: HTMLElement | null
  ) => {
    setFolderContextMenu(null)
    setBookmarkContextMenu({
      anchorRect: null,
      bookmarkId: row.bookmarkId,
      highlightQuery: row.kind === 'result' ? row.highlightQuery : '',
      isSearch: row.kind === 'result',
      openedFromTrigger: false,
      parentId: String(row.parentId || ''),
      selected: Boolean(row.selected),
      title: row.title,
      triggerElement,
      url: row.url,
      x: clientX,
      y: clientY
    })
  }, [])
  const toggleBookmarkContextMenuFromTrigger = useCallback((
    row: PopupContentMainRowViewModel,
    triggerElement: HTMLElement
  ) => {
    setFolderContextMenu(null)
    setBookmarkContextMenu((current) => {
      if (current && current.openedFromTrigger && current.bookmarkId === row.bookmarkId) {
        return null
      }
      const rect = triggerElement.getBoundingClientRect()
      return {
        anchorRect: {
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height
        },
        bookmarkId: row.bookmarkId,
        highlightQuery: row.kind === 'result' ? row.highlightQuery : '',
        isSearch: row.kind === 'result',
        openedFromTrigger: true,
        parentId: String(row.parentId || ''),
        selected: Boolean(row.selected),
        title: row.title,
        triggerElement,
        url: row.url,
        x: rect.right,
        y: rect.bottom + 4
      }
    })
  }, [])
  const closeBookmarkContextMenu = useCallback((restoreFocus = false) => {
    setBookmarkContextMenu((current) => {
      if (restoreFocus && current?.triggerElement?.isConnected) {
        window.requestAnimationFrame(() => current.triggerElement?.focus({ preventScroll: true }))
      }
      return null
    })
  }, [])
  const resolveFolderTabCount = useCallback((folderId: string): number => {
    const sidebarMatch = sidebarRows.find((row) => !row.root && row.folderId === folderId)
    if (sidebarMatch) {
      const parsedCount = Number.parseInt(sidebarMatch.countLabel, 10)
      if (Number.isFinite(parsedCount)) {
        return parsedCount
      }
    }
    if (folderManagement && folderManagement.folderId === folderId) {
      return Math.max(folderManagement.directBookmarkCount, mode === 'tree' ? mainRows.length : 0)
    }
    return 0
  }, [folderManagement, mainRows.length, mode, sidebarRows])
  const requestFolderOpenTabGroup = useCallback((
    folderId: string,
    folderTitle: string,
    triggerElement?: HTMLElement | null
  ) => {
    const tabCount = resolveFolderTabCount(folderId)
    if (tabCount > FOLDER_OPEN_TAB_GROUP_CONFIRM_THRESHOLD) {
      setTabGroupConfirm({
        folderId,
        folderTitle: folderTitle || '未命名文件夹',
        tabCount,
        triggerElement
      })
      return
    }
    handlers?.onFolderOpenTabGroup?.(folderId)
  }, [handlers, resolveFolderTabCount])
  const folderSortMenuActions = useMemo<OptionMenuAction[]>(() => {
    if (!folderManagement) return []
    return POPUP_FOLDER_SORT_OPTIONS.map((option) => ({
      id: `sort-${option.mode}`,
      label: option.label,
      disabled: folderManagement.sortBusy || !folderManagement.canSort,
      onSelect: () => handlers?.onFolderSort?.(folderManagement.folderId, option.mode)
    }))
  }, [folderManagement, handlers])
  const folderManageMenuActions = useMemo<OptionMenuAction[]>(() => {
    if (!folderManagement) return []
    const resolveTrigger = () => document.getElementById('popup-folder-actions-menu')
    const actions: OptionMenuAction[] = [
      {
        id: 'folder-open-tab-group',
        label: '在标签页组中打开',
        icon: 'ExternalLink',
        onSelect: () =>
          requestFolderOpenTabGroup(
            folderManagement.folderId,
            folderManagement.folderTitle,
            resolveTrigger()
          )
      },
      {
        id: 'folder-save-window-tabs',
        label: '保存当前窗口标签页',
        icon: 'Layers',
        disabled: !folderManagement.canCreate,
        onSelect: () => handlers?.onFolderSaveWindowTabs?.(folderManagement.folderId)
      },
      {
        id: 'folder-copy-markdown',
        label: '复制为 Markdown',
        icon: 'FileText',
        onSelect: () => handlers?.onFolderCopyMarkdown?.(folderManagement.folderId)
      },
      {
        id: 'folder-create',
        label: '新建子文件夹',
        icon: 'FolderPlus',
        separatorBefore: true,
        disabled: !folderManagement.canCreate,
        onSelect: () => handlers?.onFolderCreate?.(folderManagement.folderId, resolveTrigger())
      }
    ]
    if (folderManagement.canManage) {
      actions.push(
        {
          id: 'folder-rename',
          label: '重命名文件夹',
          icon: 'Pencil',
          onSelect: () => handlers?.onFolderRename?.(folderManagement.folderId, resolveTrigger())
        },
        {
          id: 'folder-move',
          label: '移动文件夹…',
          icon: 'Move',
          onSelect: () => handlers?.onFolderMove?.(folderManagement.folderId, resolveTrigger())
        },
        {
          id: 'folder-delete',
          label: '删除文件夹',
          icon: 'Trash2',
          danger: true,
          separatorBefore: true,
          onSelect: () => handlers?.onFolderDelete?.(folderManagement.folderId, resolveTrigger())
        }
      )
    }
    return actions
  }, [folderManagement, handlers, requestFolderOpenTabGroup])
  const reorderDrag = usePopupBookmarkReorderDrag({
    active: reorderActive,
    busy: Boolean(state.reorder?.busy),
    mainListRef,
    onCommit: handlers?.onBookmarkReorder,
    rowCount: mainRows.length
  })
  const swipeSelect = usePopupBookmarkSwipeSelect({
    active: multiSelectActive && !reorderActive && !state.mainState,
    busy: Boolean(multiSelect?.busy),
    mainListRef,
    onSwipeSelect: handlers?.onBookmarkSwipeSelect,
    rows: mainRows
  })
  const sidePanel = isSidePanelSurface()
  const folderPaneRef = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (sidePanel && folderPaneRef.current) return observeDisclosureFlow(folderPaneRef.current, true)
  }, [sidePanel, isLoading])
  const [splitterDragging, setSplitterDragging] = useState(false)
  const [pendingSidepanelHeight, setPendingSidepanelHeight] = useState<number | null | undefined>(undefined)
  const [pendingSidepanelCollapsed, setPendingSidepanelCollapsed] = useState<boolean | undefined>(undefined)
  useEffect(() => {
    setPendingSidepanelHeight(undefined)
  }, [state.sidepanelFolderHeight])
  useEffect(() => {
    setPendingSidepanelCollapsed(undefined)
  }, [state.sidepanelFolderCollapsed])
  const handleSidepanelCollapsedChange = useCallback((nextCollapsed: boolean) => {
    setPendingSidepanelCollapsed(nextCollapsed)
    handlers?.onSidepanelFolderPrefsChange?.({ collapsed: nextCollapsed })
  }, [handlers])
  const persistedSidepanelCollapsed = pendingSidepanelCollapsed ?? Boolean(state.sidepanelFolderCollapsed)
  const folderDrop = usePopupBookmarkFolderDrop({
    busy: Boolean(multiSelect?.busy || state.reorder?.busy),
    enabled: !isLoading && !reorderActive && !state.mainState && mainRows.length > 0,
    folderRows: sidebarRows,
    folderTreeRef,
    mainRows,
    onDropBookmarks: handlers?.onMoveBookmarksToFolder,
    onExpandFolder: handlers?.onExpandFolderForDrop,
    selectionMode: multiSelectActive
  })
  const tempExpandedForDrag = resolveSidepanelAutoExpandOnDrag(sidePanel, persistedSidepanelCollapsed, folderDrop.dragging)
  const effectiveSidepanelCollapsed = sidePanel ? (tempExpandedForDrag ? false : persistedSidepanelCollapsed) : false
  const effectiveSidepanelHeight = pendingSidepanelHeight !== undefined
    ? pendingSidepanelHeight
    : (state.sidepanelFolderHeight ?? null)
  const sidepanelLayoutCache = useMemo(() => (sidePanel ? readSidepanelFolderLayoutCache() : null), [sidePanel])
  const cachedSidepanelHeight = isLoading ? (sidepanelLayoutCache?.height ?? null) : null
  const resolvedSidepanelFolderHeight = effectiveSidepanelHeight
    ?? cachedSidepanelHeight
    ?? SIDEPANEL_DEFAULT_FOLDER_HEIGHT
  const sidepanelWorkspaceStyle = useMemo(() => ({
    '--sidepanel-folder-height': `${resolvedSidepanelFolderHeight}px`,
    '--sidepanel-folder-max-height': (effectiveSidepanelHeight !== null || cachedSidepanelHeight !== null) ? '58dvh' : '46%'
  }) as CSSProperties, [cachedSidepanelHeight, effectiveSidepanelHeight, resolvedSidepanelFolderHeight])
  const folderFilterQuery = state.folderFilter?.query || ''
  const sidepanelFolderRowsCachedRef = useRef(false)
  useEffect(() => {
    if (!sidePanel || isLoading) return
    const layout: Partial<SidepanelFolderLayoutCache> = {
      collapsed: Boolean(state.sidepanelFolderCollapsed),
      height: state.sidepanelFolderHeight ?? null
    }
    if (!sidepanelFolderRowsCachedRef.current && !folderFilterQuery) {
      layout.rows = sidebarRows.length
      sidepanelFolderRowsCachedRef.current = true
    }
    writeSidepanelFolderLayoutCache(layout)
  }, [folderFilterQuery, isLoading, sidePanel, sidebarRows.length, state.sidepanelFolderCollapsed, state.sidepanelFolderHeight])
  const activeMainIndex = selection?.activeResultIndex ?? state.activeResultIndex ?? mainRows.findIndex((row) => row.active)
  const activeFolderIndex = selection?.activeFolderIndex ?? state.activeFolderIndex ?? sidebarRows.findIndex((row) => row.keyboardActive)
  const mainWindowed = mode === 'tree' && !state.mainState && mainRows.length > POPUP_VIRTUALIZATION_THRESHOLD
  const foldersWindowed = sidebarRows.length > POPUP_VIRTUALIZATION_THRESHOLD
  const mainWindow = useFixedRowWindow({
    pane: 'bookmarks',
    activeIndex: activeMainIndex,
    revealVersion: state,
    revealActiveRow,
    heldDirection: state.keyboardPane === 'folders' ? 0 : heldDirection,
    containerRef: mainListRef,
    enabled: mainWindowed,
    rowCount: mainRows.length,
    rowHeight: POPUP_BOOKMARK_ROW_HEIGHT
  })
  const folderWindow = useFixedRowWindow({
    pane: 'folders',
    activeIndex: activeFolderIndex,
    revealVersion: state,
    revealActiveRow,
    heldDirection: state.keyboardPane === 'folders' ? heldDirection : 0,
    containerRef: folderTreeRef,
    enabled: foldersWindowed,
    rowCount: sidebarRows.length,
    rowHeight: POPUP_FOLDER_ROW_HEIGHT
  })
  const visibleSidebarRows = useMemo(() => sidebarRows.slice(folderWindow.start, folderWindow.end).map(row =>
    navigation || Boolean(row.keyboardActive) === (row.index === activeFolderIndex) ? row : { ...row, keyboardActive: row.index === activeFolderIndex }),
  [activeFolderIndex, folderWindow.end, folderWindow.start, navigation, sidebarRows])
  const visibleMainRows = useMemo(() => mainRows.slice(mainWindow.start, mainWindow.end).map(row =>
    navigation || Boolean(row.active) === (row.index === activeMainIndex) ? row : { ...row, active: row.index === activeMainIndex }),
  [activeMainIndex, mainRows, mainWindow.end, mainWindow.start, navigation])

  // Tree edits move rows between slots. Search can reorder the entire list
  // per keystroke, so keep its rows at their final coordinates for selection
  // and scroll measurements. Only newly mounted results fade in.
  const rowSignature = useMemo(
    () => visibleMainRows.map(row => row.bookmarkId).join('|'),
    [visibleMainRows]
  )
  useListFlip(mainListRef, {
    idAttribute: 'data-popup-row-key',
    itemSelector: '[data-popup-row-key]',
    signature: rowSignature,
    keyboardDuration: 120,
    disabled: mode === 'search' || retainingSearchRows || isLoading || Boolean(state.mainState) || reorderActive
  })

  useLayoutEffect(() => {
    // Scroll listeners run before a virtual window commits. Reconnect the
    // indicator to a selected row that has just returned to the mounted window.
    onRowsLayout?.()
  }, [folderWindow.end, folderWindow.start, mainWindow.end, mainWindow.start, onRowsLayout])

  return (
    <div
      className={cx(workspaceShellClass, workspaceReveal.revealed ? 'is-revealed' : '')}
      data-state={isLoading ? 'loading' : 'ready'}
      style={{ '--popup-bookmark-row-height': `${POPUP_BOOKMARK_ROW_HEIGHT}px` } as CSSProperties}
      ref={scrollLayerRef}
      aria-busy={isLoading ? 'true' : 'false'}
      data-squircle-subtree="off"
    >
      <div className={workspaceSkeletonLayerClass} aria-hidden="true">
        <MemoPopupContentSkeleton
          folderCollapsed={sidePanel && effectiveSidepanelCollapsed}
          mode={mode}
          style={sidepanelWorkspaceStyle}
          title={title}
        />
      </div>
      <div className={cx(workspaceContentLayerClass, isLoading ? workspaceContentLoadingClass : '')}>
        <div
          className={workspaceClass}
          ref={workspaceRef}
          data-has-splitter={sidePanel ? 'true' : undefined}
          data-splitter-dragging={splitterDragging ? 'true' : undefined}
          data-folder-dragging={folderDrop.dragging ? 'true' : undefined}
          data-folder-motion={workspaceReveal.settled ? 'ready' : undefined}
          style={sidepanelWorkspaceStyle}
        >
          <PopupFolderPane
            activeIndex={activeFolderIndex}
            collapsedPreference={persistedSidepanelCollapsed}
            filter={state.folderFilter}
            folderManagement={folderManagement}
            folderPaneRef={folderPaneRef}
            folderTreeRef={folderTreeRef}
            handlers={handlers}
            onCollapsedChange={handleSidepanelCollapsedChange}
            tempExpandedForDrag={tempExpandedForDrag}
          >
              {folderWindow.before > 0 ? (
                <div
                  className={virtualSpacerClass}
                  style={{ height: `${folderWindow.before}px` }}
                  role="presentation"
                  aria-hidden="true"
                />
              ) : null}
              <div className="popup-row-layer" role="presentation">
              {visibleSidebarRows.map((row) => (
                <MemoPopupFolderRow
                  activeFolderRef={activeFolderRef}
                  dropOver={folderDrop.dropTargetFolderId === row.folderId}
                  handlers={handlers}
                  onContextMenu={openFolderContextMenu}
                  onFolderFilter={handlers?.onFolderFilter}
                  row={row}
                  key={`folder:${row.folderId}`}
                />
              ))}
              </div>
              {folderWindow.after > 0 ? (
                <div
                  className={virtualSpacerClass}
                  style={{ height: `${folderWindow.after}px` }}
                  role="presentation"
                  aria-hidden="true"
                />
              ) : null}
              {/* role=tree may only contain treeitems, so the visual empty
                  message is hidden from the accessibility tree; the header's
                  live region announces the same result to screen readers. */}
              {state.folderFilter?.query && state.folderFilter.resultCount === 0 ? (
                <div className={folderFilterEmptyClass} data-folder-filter-empty="" role="presentation" aria-hidden="true">未找到文件夹</div>
              ) : null}
          </PopupFolderPane>
          {sidePanel ? (
            <SidepanelFolderSplitter
              collapsed={persistedSidepanelCollapsed || tempExpandedForDrag}
              currentHeight={effectiveSidepanelHeight}
              folderPaneRef={folderPaneRef}
              onDraggingChange={setSplitterDragging}
              onHeightPreview={(height) => setPendingSidepanelHeight(height)}
              onHeightCommit={(height) => {
                setPendingSidepanelHeight(height)
                handlers?.onSidepanelFolderPrefsChange?.({ height })
              }}
            />
          ) : null}
          <section
            className={mainPaneClass}
            aria-label={title}
            aria-busy={retainingSearchRows || state.mainState?.kind === 'loading' || undefined}
            data-reorder-mode={reorderActive ? 'true' : undefined}
            data-reorder-dragging={reorderDrag.dragging ? 'true' : undefined}
            data-selection-mode={multiSelectActive ? 'true' : undefined}
            data-swipe-selecting={swipeSelect.swiping ? 'true' : undefined}
          >
            <header className={paneHeaderClass}>
              <span className={paneHeaderTitleClass} title={`${title} · ${meta}`}>
                {title} <span className={paneTitleMetaClass}>· <span className="t-number-value">{meta}</span></span>
              </span>
              <PaneCaption />
              <div className={paneHeaderActionsClass} inert={retainingSearchRows}>
                <PopupScrollToTop
                  listRef={mainListRef}
                  suppressed={isLoading || reorderActive || reorderDrag.dragging || Boolean(state.mainState)}
                  syncKey={`${mode}:${title}:${mainRows.length}`}
                />
                <div className="inline-flex flex-none items-center gap-1">
                {mode === 'tree' && folderManagement && !folderManagement.isAllBookmarksScope && !reorderActive && !multiSelectActive ? (
                  <>
                    <OptionActionsMenu
                      triggerId="popup-folder-sort-menu"
                      label="一键排序当前文件夹"
                      triggerTitle={folderManagement.canSort
                        ? `一键排序「${folderManagement.folderTitle}」中的直属书签`
                        : '当前文件夹至少需要 2 个直属书签'}
                      icon="ArrowUpDown"
                      iconSize={14}
                      iconOnly
                      disabled={folderManagement.sortBusy || !folderManagement.canSort}
                      triggerClassName={paneHeaderIconActionClass}
                      popupWidthClass="w-[236px] max-w-[calc(100vw_-_24px)]"
                      actions={folderSortMenuActions}
                    />
                    <OptionActionsMenu
                      triggerId="popup-folder-actions-menu"
                      label="当前文件夹操作"
                      triggerTitle="当前文件夹操作"
                      icon="MoreHorizontal"
                      iconSize={14}
                      iconOnly
                      triggerClassName={paneHeaderIconActionClass}
                      popupWidthClass="w-[196px] max-w-[calc(100vw_-_24px)]"
                      actions={folderManageMenuActions}
                    />
                  </>
                ) : null}
                {mode === 'tree' && state.reorder && !multiSelectActive ? (
                  <Button
                    className={paneHeaderActionClass}
                    type="button"
                    aria-pressed={state.reorder.active}
                    disabled={state.reorder.busy || (!state.reorder.active && !state.reorder.canEnter)}
                    title={state.reorder.active
                      ? '完成书签排序'
                      : state.reorder.canEnter
                        ? `调整「${state.reorder.folderTitle}」中的直属书签顺序`
                        : '当前文件夹至少需要 2 个直属书签'}
                    onClick={() => handlers?.onReorderModeChange?.(!state.reorder?.active)}
                    unstyled
                  >
                    <Icon name={state.reorder.active ? 'Check' : 'GripVertical'} size={14} aria-hidden="true" />
                    <StableLabel align="start" text={state.reorder.active ? '完成排序' : '调整顺序'} reserve={['完成排序', '调整顺序']} />
                  </Button>
                ) : null}
                {multiSelect ? (
                  <Button
                    id="popup-selection-mode-toggle"
                    className={cx(
                      paneHeaderActionClass,
                      multiSelectActive ? paneHeaderActionActiveClass : '',
                      '@max-[520px]/popup:w-7 @max-[520px]/popup:justify-center @max-[520px]/popup:px-0'
                    )}
                    type="button"
                    aria-label={multiSelectActive ? '退出多选' : '多选书签'}
                    aria-pressed={multiSelectActive}
                    disabled={multiSelect.busy || reorderActive || (!multiSelectActive && !multiSelect.canEnter)}
                    title={multiSelectActive
                      ? '退出多选模式 (Esc)'
                      : reorderActive
                        ? '完成排序后才能多选'
                        : multiSelect.canEnter
                          ? '多选书签进行批量移动或删除'
                          : '当前列表没有可选择的书签'}
                    onClick={() => handlers?.onSelectionModeChange?.(!multiSelectActive)}
                    unstyled
                  >
                    <Icon name="ListChecks" size={14} aria-hidden="true" />
                    <StableLabel
                      align="start"
                      className="@max-[520px]/popup:hidden"
                      text={multiSelectActive ? '退出多选' : '多选'}
                      reserve={['退出多选', '多选']}
                    />
                  </Button>
                ) : null}
                </div>
              </div>
            </header>
            <div
              id="popup-search-results"
              role="list"
              {...getPopupSearchGridAria(mode, mainRows.length, Boolean(state.mainState))}
              className={mainListClass}
              inert={retainingSearchRows}
              data-swipe-selecting={swipeSelect.swiping ? 'true' : undefined}
              ref={mainListRef}
              onPointerDown={(event) => {
                swipeSelect.onListPointerDown(event)
                folderDrop.onListPointerDown(event)
              }}
              aria-label={mode === 'search' ? '书签搜索结果' : reorderActive ? `${state.reorder?.folderTitle || '当前文件夹'}直属书签排序` : undefined}
            >
              {state.mainState ? (
                <ul className="m-0 h-full list-none p-0" role="presentation">
                  <PopupMainStatePanel onEmptyAction={handlers?.onEmptyAction} state={state.mainState} />
                </ul>
              ) : mainRows.length ? (
                <>
                  {mainWindow.before > 0 ? (
                    <div
                      className={virtualSpacerClass}
                      style={{ height: `${mainWindow.before}px` }}
                      role="presentation"
                      aria-hidden="true"
                    />
                  ) : null}
                  <ul className="popup-row-layer relative m-0 list-none p-0" role="presentation">
                  {reorderActive && reorderDrag.insertionIndex !== null ? (
                    <li
                      className="popup-reorder-insertion-line"
                      aria-hidden="true"
                      role="presentation"
                      style={{
                        transform: `translate3d(0, ${reorderDrag.insertionIndex * POPUP_BOOKMARK_ROW_HEIGHT + Math.round(POPUP_BOOKMARK_ROW_HEIGHT / 2) - mainWindow.before}px, 0)`
                      }}
                    />
                  ) : null}
                  {visibleMainRows.map((row) => {
                    const rowContextMenuOpen = Boolean(
                      bookmarkContextMenu?.openedFromTrigger && bookmarkContextMenu.bookmarkId === row.bookmarkId
                    )
                    const activeTagKey = state.activeTagFilters?.length ? state.activeTagFilters.join('\u0000') : ''
                    if (row.kind === 'bookmark') {
                      return (
                        <MemoPopupBookmarkRow
                          activeResultRef={activeResultRef}
                          activeTagKey={activeTagKey}
                          contextMenuOpen={rowContextMenuOpen}
                          handlers={handlers}
                          onContextMenu={openBookmarkContextMenu}
                          onToggleContextMenu={toggleBookmarkContextMenuFromTrigger}
                          reorder={reorderActive ? reorderDrag.getRowProps(row) : undefined}
                          scopeFolderId={state.reorder?.folderId}
                          selectionMode={multiSelectActive}
                          deferActions={Boolean(heldDirection && row.active)}
                          row={row}
                          key={`bookmark:${row.bookmarkId}`}
                        />
                      )
                    }
                    return (
                      <MemoPopupSearchResultRow
                        activeResultRef={activeResultRef}
                        activeTagKey={activeTagKey}
                        contextMenuOpen={rowContextMenuOpen}
                        handlers={handlers}
                        onContextMenu={openBookmarkContextMenu}
                        onToggleContextMenu={toggleBookmarkContextMenuFromTrigger}
                        selectionMode={multiSelectActive}
                        deferActions={Boolean(heldDirection && row.active)}
                        row={row}
                        key={`result:${row.bookmarkId}`}
                      />
                    )
                  })}
                  </ul>
                  {mainWindow.after > 0 ? (
                    <div
                      className={virtualSpacerClass}
                      style={{ height: `${mainWindow.after}px` }}
                      role="presentation"
                      aria-hidden="true"
                    />
                  ) : null}
                </>
              ) : (
                <ul className="m-0 list-none p-0" role="presentation">
                  <li className={compactStateClass}>
                    <EmptyState size="card" icon="Inbox" title={state.emptyLabel || '暂无可展示书签'} className="p-0" />
                  </li>
                </ul>
              )}
            </div>
            {reorderActive ? (
              <p className="sr-only" aria-live="polite" aria-atomic="true">
                {state.reorder?.announcement}
              </p>
            ) : null}
            <PopupSelectionDock open={Boolean(multiSelectActive && multiSelect)} handlers={handlers} selection={multiSelect} />
          </section>
          {/* Workspace-level indicator — slides freely across both panes */}
          <div
            className={activeResultIndicatorClass}
            data-motion-keyboard="preserve"
            aria-hidden="true"
            ref={activeResultIndicatorRef}
            role="presentation"
          ></div>
          {reorderDrag.ghost}
          <PopupDragGhost ghostRef={folderDrop.ghostElementRef} preview={folderDrop.preview} />
          {folderContextMenu ? (
            <PopupFolderContextMenu
              key={`${folderContextMenu.folderId}:${folderContextMenu.x}:${folderContextMenu.y}`}
              handlers={handlers}
              menu={folderContextMenu}
              onClose={closeFolderContextMenu}
              onRequestOpenTabGroup={requestFolderOpenTabGroup}
            />
          ) : null}
          {bookmarkContextMenu ? (
            <PopupBookmarkContextMenu
              key={`${bookmarkContextMenu.bookmarkId}:${bookmarkContextMenu.x}:${bookmarkContextMenu.y}`}
              handlers={handlers}
              menu={bookmarkContextMenu}
              multiSelectActive={multiSelectActive}
              onClose={closeBookmarkContextMenu}
              hasSnapshot={snapshotBookmarkIds.has(bookmarkContextMenu.bookmarkId)}
              onOpenQr={setQrTarget}
              onOpenReminder={setReminderTarget}
              onOpenSnapshot={setSnapshotTarget}
              scopeFolderId={state.reorder?.folderId}
            />
          ) : null}
        </div>
      </div>
      {workspaceReveal.settled ? null : (
        <div className={workspaceBackdropLayerClass} aria-hidden="true">
          <MemoPopupWorkspaceBackdrop
            folderCollapsed={sidePanel && effectiveSidepanelCollapsed}
            mode={mode}
            style={sidepanelWorkspaceStyle}
            title={title}
          />
        </div>
      )}
      {qrDialogMounted ? (
        <Suspense fallback={null}>
          <LazyBookmarkQrDialog
            open={qrTarget !== null}
            onOpenChange={(nextOpen) => {
              if (!nextOpen) {
                const triggerElement = qrTarget?.triggerElement
                setQrTarget(null)
                restoreTargetFocus(triggerElement)
              }
            }}
            onMountedChange={setQrSurfaceMounted}
            portalContainer={resolvedPortalContainer}
            bookmarkId={qrTarget?.bookmarkId}
            sourceElement={qrTarget?.triggerElement ?? null}
            title={qrTarget?.title ?? ''}
            url={qrTarget?.url ?? ''}
            compact={!embeddedInOptions}
          />
        </Suspense>
      ) : null}
      {reminderDialogMounted ? (
        <Suspense fallback={null}>
          <LazyBookmarkReminderDialog
            open={reminderTarget !== null}
            onOpenChange={(nextOpen) => {
              if (!nextOpen) {
                const triggerElement = reminderTarget?.triggerElement
                setReminderTarget(null)
                restoreTargetFocus(triggerElement)
              }
            }}
            onMountedChange={setReminderSurfaceMounted}
            onScheduled={(item, updatedExisting) => {
              dispatchPopupChromeAction(
                'show-mutation-notice',
                `${updatedExisting ? '已更新回看提醒' : '已设定回看提醒'}：${formatReminderRelativeLabel(item.remindAt)}`
              )
            }}
            portalContainer={resolvedPortalContainer}
            bookmarkId={reminderTarget?.bookmarkId}
            sourceElement={reminderTarget?.triggerElement ?? null}
            title={reminderTarget?.title ?? ''}
            url={reminderTarget?.url ?? ''}
            compact={!embeddedInOptions}
          />
        </Suspense>
      ) : null}
      {snapshotDialogMounted ? (
        <Suspense fallback={null}>
          <LazyBookmarkSnapshotDialog
            open={snapshotTarget !== null}
            onOpenChange={(nextOpen) => {
              if (!nextOpen) {
                const triggerElement = snapshotTarget?.triggerElement
                setSnapshotTarget(null)
                restoreTargetFocus(triggerElement)
              }
            }}
            onMountedChange={setSnapshotSurfaceMounted}
            portalContainer={resolvedPortalContainer}
            bookmarkId={snapshotTarget?.bookmarkId ?? ''}
            title={snapshotTarget?.title ?? ''}
            url={snapshotTarget?.url ?? ''}
            highlightQuery={snapshotTarget?.highlightQuery ?? ''}
            compact={!embeddedInOptions}
            onOpenAiSettings={
              hostEnvironment.onOpenSnapshotSettings
                ? () => {
                    setSnapshotTarget(null)
                    hostEnvironment.onOpenSnapshotSettings?.()
                  }
                : undefined
            }
          />
        </Suspense>
      ) : null}
      <PopupBookmarkPeekHost
        activeResultRef={activeResultRef}
        contextMenuOpen={Boolean(bookmarkContextMenu || folderContextMenu)}
        dialogOpen={Boolean(qrTarget || reminderTarget || snapshotTarget || tabGroupConfirm)}
        highlightQuery={mainRows[0]?.kind === 'result' ? mainRows[0].highlightQuery : ''}
        mainListRef={mainListRef}
        mainRows={mainRows}
        portalContainer={resolvedPortalContainer ?? null}
        reorderActive={reorderActive}
        selectionMode={multiSelectActive}
        onFilterTag={(tag) => handlers?.onFilterTag?.(tag)}
        onOpenQuickTag={(bookmark) => openPopupQuickTag(bookmark)}
        onOpenReminder={(bookmark) => setReminderTarget(bookmark)}
        onOpenSnapshot={(target) => setSnapshotTarget(target)}
        onRestoreFocus={restoreTargetFocus}
      />
      <PopupQuickTagHost
        contextMenuOpen={Boolean(bookmarkContextMenu || folderContextMenu)}
        dialogOpen={Boolean(qrTarget || reminderTarget || snapshotTarget || tabGroupConfirm)}
        mainListRef={mainListRef}
        mainRows={mainRows}
        portalContainer={resolvedPortalContainer ?? null}
        reorderActive={reorderActive}
        selectionMode={multiSelectActive}
        onTagIndexChange={(nextIndex) => handlers?.onTagIndexChange?.(nextIndex)}
        onRestoreFocus={restoreTargetFocus}
      />
      {tabGroupConfirm ? (
        <DialogOverlay
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen) {
              const triggerElement = tabGroupConfirm.triggerElement
              setTabGroupConfirm(null)
              restoreTargetFocus(triggerElement)
            }
          }}
          modal
          keepMounted={false}
          portalContainer={resolvedPortalContainer}
          className="fixed inset-0 z-[10100] flex items-center justify-center"
        >
          <DialogBackdrop className="absolute inset-0 bg-ds-overlay" />
          <DialogPanel
            id="popup-tab-group-confirm-dialog"
            className="relative z-10 flex max-h-[calc(100%_-_24px)] w-full max-w-[min(340px,calc(100%_-_24px))] flex-col overflow-hidden rounded-ds-card border border-ds-border bg-ds-surface-2 ds-inset-card text-ds-text-primary shadow-ds-dialog outline-none"
          >
            <DialogHeader className="flex shrink-0 items-center justify-between gap-2 pb-3">
              <DialogTitle
                as="h2"
                className="m-0 min-w-0 truncate text-base font-semibold leading-snug text-ds-text-primary"
              >
                在标签页组中打开
              </DialogTitle>
              <CloseButton
                label="关闭批量打开确认弹窗"
                variant="ghost"
                size="icon-sm"
                iconSize={16}
                onClick={() => {
                  const triggerElement = tabGroupConfirm.triggerElement
                  setTabGroupConfirm(null)
                  restoreTargetFocus(triggerElement)
                }}
              />
            </DialogHeader>
            <DialogBody className="ds-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain text-xs leading-relaxed text-ds-text-secondary">
              <p className="m-0">
                即将打开「{tabGroupConfirm.folderTitle}」内的 {tabGroupConfirm.tabCount} 个标签页，是否继续？
              </p>
            </DialogBody>
            <DialogFooter className="mt-4 flex shrink-0 items-center justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  const triggerElement = tabGroupConfirm.triggerElement
                  setTabGroupConfirm(null)
                  restoreTargetFocus(triggerElement)
                }}
              >
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                variant="primary"
                className="tabular-nums"
                onClick={() => {
                  const targetFolderId = tabGroupConfirm.folderId
                  setTabGroupConfirm(null)
                  handlers?.onFolderOpenTabGroup?.(targetFolderId)
                }}
              >
                继续打开 ({tabGroupConfirm.tabCount})
              </Button>
            </DialogFooter>
          </DialogPanel>
        </DialogOverlay>
      ) : null}
    </div>
  )
}

export const MemoPopupContent = memo(PopupContent)

function useDecoupledWorkspaceReveal(loading: boolean): { revealed: boolean; settled: boolean } {
  const [revealed, setRevealed] = useState(!loading)
  const [settled, setSettled] = useState(!loading)

  useLayoutEffect(() => {
    if (loading) {
      setRevealed(false)
      setSettled(false)
      return
    }
    if (prefersReducedMotion() || document.documentElement.dataset.motionInput === 'keyboard') {
      setRevealed(true)
      setSettled(true)
    }
  }, [loading])

  useEffect(() => {
    if (loading || revealed) {
      return
    }
    let firstFrame = 0
    let secondFrame = 0
    firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        setRevealed(true)
      })
    })
    return () => {
      window.cancelAnimationFrame(firstFrame)
      window.cancelAnimationFrame(secondFrame)
    }
  }, [loading, revealed])

  useEffect(() => {
    if (loading || !revealed || settled) {
      return
    }
    const durationMs = getMotionDurationMs('--reveal-dur', 240)
    if (durationMs <= 1) {
      setSettled(true)
      return
    }
    const timer = window.setTimeout(() => {
      setSettled(true)
    }, durationMs + 60)
    return () => window.clearTimeout(timer)
  }, [loading, revealed, settled])

  return { revealed: !loading && revealed, settled: !loading && settled }
}

function usePopupScrollLayer(loading: boolean): RefObject<HTMLDivElement | null> {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const promotedRef = useRef(false)
  useEffect(() => {
    if (loading || promotedRef.current) return
    // Allocate scrolling surfaces once the initial dissolve and input settle.
    // This GPU work must yield to the first wheel/keystroke, even when JS is idle.
    const quietDelay = getMotionDurationMs('--reveal-dur', 240)
    const warmupUntil = performance.now() + 1000
    let timer = 0
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'scroll'] as const
    const cleanup = () => {
      window.clearTimeout(timer)
      for (const event of events) window.removeEventListener(event, schedule, { capture: true })
    }
    const schedule = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        const root = rootRef.current
        if (root) {
          root.dataset.scrollReady = 'true'
          promotedRef.current = true
        }
        cleanup()
      }, Math.max(quietDelay, warmupUntil - performance.now()))
    }
    for (const event of events) window.addEventListener(event, schedule, { capture: true, passive: true })
    schedule()
    return cleanup
  }, [loading])
  return rootRef
}

interface FixedRowWindow {
  after: number
  before: number
  end: number
  start: number
}

function useFixedRowWindow({
  pane,
  activeIndex,
  revealVersion,
  revealActiveRow,
  heldDirection,
  containerRef,
  enabled,
  rowCount,
  rowHeight
}: {
  pane: 'bookmarks' | 'folders'
  activeIndex: number
  revealVersion: PopupContentViewModel
  revealActiveRow: boolean
  heldDirection: -1 | 0 | 1
  containerRef?: RefObject<HTMLElement | null>
  enabled: boolean
  rowCount: number
  rowHeight: number
}): FixedRowWindow {
  const navigation = usePopupNavigationStore()
  const initialVisibleCount = pane === 'folders' ? 12 : 7
  const initialOverscan = Math.max(POPUP_VIRTUAL_OVERSCAN, initialVisibleCount)
  // Scroll pixels are not render state. Only publish a new window when rows
  // enter or leave the overscan; both panes share this component.
  const [rowWindow, setRowWindow] = useState({ start: 0, count: initialVisibleCount + initialOverscan * 2 })
  const windowRef = useRef(rowWindow)
  const heldDirectionRef = useRef(heldDirection)
  const revealedVersionRef = useRef<PopupContentViewModel | null>(null)
  const viewportRef = useRef({ height: rowHeight * initialVisibleCount, paddingTop: 0 })
  // Rows are adjacent (no gap), so the first painted row's height is the true
  // pitch. Measuring it keeps the spacers exact when a larger browser font
  // size or a wrapped title makes rows taller than the design constant.
  const [measuredPitch, setMeasuredPitch] = useState(0)
  const measuredPitchRef = useRef(0)
  const pitch = measuredPitch > 0 ? measuredPitch : rowHeight
  const consumedNavigationRef = useRef<ReturnType<NonNullable<typeof navigation>['getSnapshot']> | null>(null)
  const getNavigationRange = useCallback(() => {
    if (!navigation || !enabled) return null
    const snapshot = navigation.getSnapshot()
    if (consumedNavigationRef.current !== snapshot) {
      consumedNavigationRef.current = snapshot
      const selectedIndex = pane === 'folders' ? snapshot.state.activeFolderIndex : snapshot.state.activeResultIndex
      const direction = snapshot.navigation === 'repeat' && (snapshot.state.keyboardPane || 'bookmarks') === pane
        ? snapshot.direction || 0 : 0
      heldDirectionRef.current = direction
      const current = windowRef.current
      const next = direction && selectedIndex !== undefined && selectedIndex >= 0
        ? getPopupHeldRange({
            activeIndex: selectedIndex, direction, rowCount, pitch, previous: current,
            viewportHeight: viewportRef.current.height, paddingTop: viewportRef.current.paddingTop
          })
        : !snapshot.preserveScroll && selectedIndex !== undefined
          ? includePopupVirtualSelection(current, selectedIndex, rowCount) : current
      if (current.start !== next.start || current.count !== next.count) windowRef.current = next
    }
    // A stable range snapshot lets React skip the entire list on most repeats.
    const start = Math.min(windowRef.current.start, Math.max(0, rowCount - windowRef.current.count))
    if (start !== windowRef.current.start) windowRef.current = { ...windowRef.current, start }
    return windowRef.current
  }, [enabled, navigation, pane, pitch, rowCount])
  const navigationRange = useSyncExternalStore(
    navigation?.subscribe || subscribeNoPopupNavigation, getNavigationRange, getNavigationRange
  )
  useLayoutEffect(() => { heldDirectionRef.current = heldDirection }, [heldDirection])
  const measureRowPitch = useCallback(() => {
    const container = containerRef?.current
    if (!container) return null
    const row = container.querySelector<HTMLElement>('[data-popup-row-index]')
    if (!row) return null
    const height = Math.round(row.getBoundingClientRect().height)
    if (height > 0 && height !== measuredPitchRef.current) {
      measuredPitchRef.current = height
      setMeasuredPitch(height)
    }
    return row
  }, [containerRef])
  const measureViewport = useCallback(() => {
    const container = containerRef?.current
    if (!container) return
    if (heldDirectionRef.current) return
    const current = windowRef.current
    const next = getPopupVirtualRange({
      previous: current,
      rowCount,
      pitch,
      scrollTop: container.scrollTop,
      viewportHeight: viewportRef.current.height,
      paddingTop: viewportRef.current.paddingTop
    })
    if (current.start === next.start && current.count === next.count) return
    windowRef.current = next
    setRowWindow(next)
  }, [containerRef, pitch, rowCount])

  useLayoutEffect(() => {
    if (!enabled) return
    const container = containerRef?.current
    if (!container) return

    const resize = () => {
      viewportRef.current = {
        height: container.clientHeight || pitch * 8,
        paddingTop: Number.parseFloat(getComputedStyle(container).paddingTop) || 0
      }
      measureRowPitch()
      measureViewport()
    }
    resize()
    container.addEventListener('scroll', measureViewport, { passive: true })
    const observer = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(resize)
    observer?.observe(container)
    return () => {
      container.removeEventListener('scroll', measureViewport)
      observer?.disconnect()
    }
  }, [containerRef, enabled, measureRowPitch, measureViewport, pitch, rowCount])

  useLayoutEffect(() => {
    if (enabled && !heldDirection) measureViewport()
  }, [enabled, heldDirection, measureViewport])

  const clampedRange = {
    start: Math.min(windowRef.current.start, Math.max(0, rowCount - windowRef.current.count)),
    count: windowRef.current.count
  }
  const range = navigationRange || (heldDirection && activeIndex >= 0
    ? getPopupHeldRange({ activeIndex, direction: heldDirection, rowCount, pitch,
        viewportHeight: viewportRef.current.height, paddingTop: viewportRef.current.paddingTop, previous: clampedRange })
    : revealActiveRow && revealedVersionRef.current !== revealVersion
      ? includePopupVirtualSelection(clampedRange, activeIndex, rowCount)
      : clampedRange)

  useLayoutEffect(() => {
    const container = containerRef?.current
    if (!enabled || heldDirection || !container || typeof ResizeObserver === 'undefined') return
    const row = container.querySelector<HTMLElement>('[data-popup-row-index]')
    if (!row) return
    const observer = new ResizeObserver(([entry]) => {
      const height = Math.round(entry.borderBoxSize[0]?.blockSize || 0)
      if (height > 0 && height !== measuredPitchRef.current) {
        measuredPitchRef.current = height
        setMeasuredPitch(height)
      }
    })
    observer.observe(row)
    return () => observer.disconnect()
  }, [containerRef, enabled, heldDirection, range.start])

  // Mount a distant target before the host measures it. This hook owns only
  // the render window; the content host is the sole scroll-reveal writer.
  useLayoutEffect(() => {
    revealedVersionRef.current = revealVersion
    if (enabled && (range.start !== windowRef.current.start || range.count !== windowRef.current.count)) {
      windowRef.current = range
    }
  }, [enabled, range.start, range.count, revealVersion])

  if (!enabled) {
    return { after: 0, before: 0, end: rowCount, start: 0 }
  }

  // Data may shrink before the resize/scroll event arrives. Clamp immediately
  // so removing a folder's tail never leaves an empty, oversized spacer.
  const start = range.start
  const end = Math.min(rowCount, start + range.count)
  return {
    after: Math.max(0, (rowCount - end) * pitch),
    before: start * pitch,
    end,
    start
  }
}

function PopupWorkspaceBackdrop({
  folderCollapsed = false,
  mode,
  style,
  title
}: {
  folderCollapsed?: boolean
  mode: 'search' | 'tree'
  style?: CSSProperties
  title: string
}) {
  return (
    <div className={cx(workspaceClass, workspacePlaceholderClass)} data-folder-collapsed={folderCollapsed ? 'true' : undefined} style={style}>
      <div className={paneClass}>
        <header className={folderPaneHeaderClass}>
          <span className="shrink-0">全部文件夹</span>
          <div className={cx(folderFilterShellClass, 'pointer-events-none')}>
            <Icon name="Search" className={folderFilterIconClass} size={13} aria-hidden="true" />
            <span className="min-w-0 flex-auto truncate text-xs font-normal leading-[1.3] text-ds-text-muted">
              筛选文件夹
            </span>
          </div>
          <span className="inline-flex h-7 w-7 flex-none" aria-hidden="true" />
        </header>
      </div>
      <div className={skeletonMainPaneClass}>
        <header className={paneHeaderClass}>
          <span className={paneHeaderTitleClass}>
            {title} <span className={paneTitleMetaClass}>·</span>
          </span>
          {mode === 'tree' ? (
            <span className={cx(paneHeaderActionClass, 'pointer-events-none opacity-40')}>
              <Icon name="GripVertical" size={14} aria-hidden="true" />
              <span>调整顺序</span>
            </span>
          ) : null}
        </header>
      </div>
    </div>
  )
}

const MemoPopupWorkspaceBackdrop = memo(PopupWorkspaceBackdrop)

function PopupContentSkeleton({
  folderCollapsed = false,
  mode,
  style,
  title
}: {
  folderCollapsed?: boolean
  mode: 'search' | 'tree'
  style?: CSSProperties
  title: string
}) {
  return (
    <div className={cx(workspaceClass, workspacePlaceholderClass)} data-folder-collapsed={folderCollapsed ? 'true' : undefined} style={style}>
      <aside className={paneClass} aria-label="文件夹树加载占位">
        <header className={paneHeaderClass}>
          <span className="invisible shrink-0">全部文件夹</span>
        </header>
        <div className={folderTreeClass} role="presentation">
          {POPUP_CONTENT_SKELETON_FOLDER_ROWS.map((row, index) => (
            <div
              className={folderRowClass}
              style={{ '--depth': row.depth } as CSSProperties}
              key={`folder-skeleton:${index}`}
            >
              <div className={cx(folderCardClass, 'cursor-default')} style={getFolderDepthStyle(row.depth)}>
                {row.depth === 0 ? (
                  <span className={cx(rootFolderBranchClass, 'popup-skeleton-pulse')} data-origin="center" aria-hidden="true"></span>
                ) : (
                  <span className={skeletonFolderBranchPlaceholderClass} aria-hidden="true"></span>
                )}
                <span className={folderMainClass}>
                  <span className={skeletonFolderTitleClass} style={{ '--skeleton-width': row.width } as CSSProperties}></span>
                  <span className={skeletonFolderCountClass} data-origin="right" style={{ '--skeleton-width': row.count } as CSSProperties}></span>
                </span>
              </div>
            </div>
          ))}
        </div>
      </aside>
      <section className={skeletonMainPaneClass} aria-label={`${title}加载占位`}>
        <header className={paneHeaderClass}>
          <span className={paneHeaderTitleClass}>
            <span className="invisible">{title} · </span>
            <span className={skeletonHeaderMetaClass}></span>
          </span>
        </header>
        <ul className={mainListClass} role="presentation">
          {POPUP_CONTENT_SKELETON_BOOKMARK_ROWS.map((row, index) => (
            <li
              className={cx(mainRowClass, index === 0 && 'border-t-0')}
              key={`bookmark-skeleton:${index}:${row.title}:${row.url}`}
              style={{ height: POPUP_BOOKMARK_ROW_HEIGHT }}
            >
              <div className={cx(listButtonClass, 'cursor-default')} style={getBookmarkButtonStyle()}>
                <span className={rowMainClass}>
                  <span className={skeletonBookmarkTitleLineClass}>
                    <span className={skeletonBookmarkTitleClass} style={{ width: row.title }}></span>
                  </span>
                  <span className={skeletonBookmarkSubtitleLineClass}>
                    <span className={skeletonBookmarkUrlClass} style={{ width: row.url }}></span>
                  </span>
                </span>
              </div>
              <PopupSkeletonRowActions expanded={false} />
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

function PopupSkeletonRowActions({ expanded }: { expanded: boolean }) {
  return (
    <div
      className={cx(rowActionsClass, 'opacity-80')}
      data-active={expanded ? 'true' : undefined}
      data-open={expanded ? 'true' : 'false'}
    >
      {expanded ? (
        <div className={rowActionRailClass}>
          {Array.from({ length: POPUP_CONTENT_SKELETON_ACTION_COUNT }, (_, index) => (
            <span className={skeletonActionButtonClass} key={`bookmark-skeleton-action:${index}`}></span>
          ))}
        </div>
      ) : null}
      <span className={cx(skeletonActionButtonClass, 'popup-row-actions-trigger')} data-origin="center"></span>
    </div>
  )
}

function PopupMainStatePanel({
  onEmptyAction,
  state
}: {
  onEmptyAction?: (action: string) => void
  state: NonNullable<PopupContentViewModel['mainState']>
}) {
  if (state.kind === 'loading') {
    return (
      <li className={mainStateClass} aria-live="polite">
        <PopupMainLoadingSkeleton label={state.label || '正在搜索书签…'} />
      </li>
    )
  }

  if (state.kind === 'error') {
    return (
      <li className={mainStateClass}>
        <ErrorState
          size="compact"
          title={state.title || '读取失败'}
          detail={state.label}
          actions={state.actions?.length ? (
            <>
              {state.actions.map((action) => (
                <Button
                  key={action.action}
                  size="sm"
                  type="button"
                  variant={action.primary ? 'primary' : 'secondary'}
                  onClick={() => onEmptyAction?.(action.action)}
                >
                  {action.label}
                </Button>
              ))}
            </>
          ) : undefined}
        />
      </li>
    )
  }

  if (state.kind === 'natural-setup' || state.kind === 'search-empty') {
    return (
      <li className={mainStateClass}>
        <PopupEmptyState onAction={onEmptyAction} state={state.state || { kind: 'none' }} />
      </li>
    )
  }

  return (
    <li className={mainStateClass}>
      <EmptyState size="card" icon="Inbox" title={state.label || '暂无可展示书签'} className="p-0" />
    </li>
  )
}

function PopupMainLoadingSkeleton({ label }: { label: string }) {
  return (
    <div className={searchSkeletonClass} aria-label="搜索中">
      {[0.82, 0.66, 0.74].map((width, index) => (
        <div className={searchSkeletonRowClass} key={`search-skeleton:${index}`}>
          <span className={skeletonBookmarkTitleClass} style={{ '--skeleton-width': width } as CSSProperties}></span>
          <span className={skeletonBookmarkUrlClass} style={{ '--skeleton-width': 0.46 + index * 0.08 } as CSSProperties}></span>
        </div>
      ))}
    </div>
  )
}

function useRowFlag(id: string) {
  const [flag, setFlag] = useState({ id, value: false })
  const setValue = useCallback((value: boolean) => setFlag(current =>
    current.id === id && current.value === value ? current : { id, value }
  ), [id])
  // A recycled DOM slot must not inherit another bookmark's menu or hover.
  return [flag.id === id && flag.value, setValue] as const
}

function hasPointerIntent(event: ReactPointerEvent<HTMLElement>): boolean {
  return Boolean(event.movementX || event.movementY) || document.documentElement.dataset.motionInput !== 'keyboard'
}

function getOptionsBookmarkFaviconSrc(url: string): string {
  if (!url || !/^https?:\/\//i.test(url)) {
    return ''
  }
  if (typeof chrome === 'undefined' || typeof chrome.runtime?.getURL !== 'function') {
    return ''
  }
  try {
    return buildChromeFaviconUrl(chrome.runtime.getURL('/_favicon/'), url)
  } catch {
    return ''
  }
}

function PopupBookmarkFavicon({ title, url }: { title: string; url: string }) {
  const src = getOptionsBookmarkFaviconSrc(url)
  const initial = getBookmarkInitial(title || url)
  const [readySrc, setReadySrc] = useState('')
  const ready = Boolean(src && readySrc === src)
  return (
    <span className="popup-bookmark-favicon relative" aria-hidden="true">
      <span
        className={cx('absolute grid size-4 place-items-center rounded-ds-xs text-[10px] font-bold leading-none transition-opacity duration-ds-fast motion-reduce:transition-none', ready && 'opacity-0')}
        style={getBookmarkInitialStyle(initial)}
      >
        {initial}
      </span>
      {src ? (
        <img
          key={src}
          src={src}
          alt=""
          width={16}
          height={16}
          draggable={false}
          loading="lazy"
          decoding="async"
          className={cx('block size-4 rounded-ds-xs object-contain transition-opacity duration-ds-fast motion-reduce:transition-none', !ready && 'opacity-0')}
          onLoad={event => {
            const image = event.currentTarget
            setReadySrc(src)
            void matchesChromeDefaultFavicon(src, image).then(placeholder => {
              if (placeholder && image.isConnected && image.getAttribute('src') === src) setReadySrc('')
            })
          }}
          onError={() => setReadySrc('')}
        />
      ) : null}
    </span>
  )
}

function PopupBookmarkRow({
  activeResultRef,
  activeTagKey = '',
  contextMenuOpen = false,
  handlers,
  onContextMenu,
  onToggleContextMenu,
  reorder,
  scopeFolderId,
  selectionMode = false,
  deferActions: fallbackDeferActions = false,
  row
}: {
  activeResultRef?: RefObject<HTMLLIElement | null>
  contextMenuOpen?: boolean
  handlers?: PopupContentActionHandlers
  onContextMenu?: (
    row: PopupContentMainRowViewModel,
    clientX: number,
    clientY: number,
    triggerElement: HTMLElement | null
  ) => void
  onToggleContextMenu?: (row: PopupContentMainRowViewModel, triggerElement: HTMLElement) => void
  activeTagKey?: string
  reorder?: PopupBookmarkReorderRowProps
  scopeFolderId?: string
  selectionMode?: boolean
  deferActions?: boolean
  row: PopupContentBookmarkRowViewModel
}) {
  const { active, deferActions } = usePopupRowNavigation('bookmarks', row.index, Boolean(row.active), fallbackDeferActions)
  const selected = Boolean(selectionMode && row.selected)
  const optionsSurface = isOptionsSurface()
  const style = {
    '--depth': row.depth,
    '--reorder-ripple-delay': reorder?.rippleDelayMs ? `${reorder.rippleDelayMs}ms` : '0ms',
    height: `${POPUP_BOOKMARK_ROW_HEIGHT}px`,
    transform: reorder?.shiftY ? `translate3d(0, ${reorder.shiftY}px, 0)` : undefined
  } as CSSProperties
  const [actionsMounted, setActionsMounted] = useRowFlag(row.bookmarkId)

  return (
    <li
      className={cx(mainRowClass, row.index === 0 && 'border-t-0')}
      data-active={active ? 'true' : undefined}
      data-bookmark-id={row.bookmarkId}
      data-popup-row-key={row.bookmarkId}
      data-popup-row-index={row.index}
      data-reorder-source={reorder?.dragging ? 'true' : undefined}
      data-reorder-shift={reorder?.shiftY ? 'true' : undefined}
      data-selected={selected ? 'true' : undefined}
      onFocusCapture={() => setActionsMounted(true)}
      onPointerEnter={event => { if (hasPointerIntent(event)) setActionsMounted(true) }}
      onPointerMove={event => { if (!actionsMounted && (event.movementX || event.movementY)) setActionsMounted(true) }}
      ref={active ? activeResultRef : undefined}
      style={style}
    >
      <Button
        className={cx(
          listButtonClass,
          reorder ? 'popup-reorder-row-content' : '',
          selectionMode ? 'popup-select-row-button' : ''
        )}
        type="button"
        data-active={active ? 'true' : undefined}
        data-selected={selected ? 'true' : undefined}
        aria-pressed={selectionMode ? selected : undefined}
        disabled={Boolean(reorder)}
        style={getBookmarkButtonStyle()}
        onFocus={() => {
          if (!reorder) handlers?.onRowFocus?.(row.index)
        }}
        onKeyDown={(event) => {
          if (selectionMode && !event.altKey && !event.ctrlKey && !event.metaKey && (event.key === ' ' || event.key === 'Enter')) {
            event.preventDefault()
            event.stopPropagation()
            handlers?.onBookmarkToggleSelect?.(row.bookmarkId, event.shiftKey)
            return
          }
          if (activateModifiedBookmark(event, row.bookmarkId, handlers)) return
          if (!reorder) handleContentNavigationKeyDown(event, handlers)
        }}
        onClick={(event) => {
          const tagChip = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-popup-tag-chip]')
          if (tagChip && !selectionMode && !reorder) {
            const tag = tagChip.dataset.popupTagChip
            if (tag) {
              event.stopPropagation()
              handlers?.onFilterTag?.(tag)
              return
            }
          }
          if (selectionMode) {
            handlers?.onBookmarkToggleSelect?.(row.bookmarkId, event.shiftKey)
            return
          }
          if (!reorder) handlers?.onBookmarkOpen?.(row.bookmarkId)
        }}
        onContextMenu={(event: ReactMouseEvent<HTMLButtonElement>) => {
          if (reorder) return
          event.preventDefault()
          event.stopPropagation()
          onContextMenu?.(row, event.clientX, event.clientY, event.currentTarget)
        }}
        unstyled
      >
        <PopupRowSelectSlot
          leading={optionsSurface ? <PopupBookmarkFavicon title={row.title} url={row.url} /> : null}
          selected={selected}
          selectionMode={selectionMode}
        />
        <span className={rowMainClass}>
          <span className="flex min-w-0 items-center">
            <span className={rowTitleClass} title={row.title}>{row.title}</span>
            {isParameterizedBookmarkUrl(row.url) ? (
              <span className={parameterizedRowBadgeClass} data-parameterized-badge="true" title="参数化动态书签">{'{…}'}</span>
            ) : null}
            {formatOpenCountBadge(row.openCount) ? (
              <span className={openCountBadgeClass} data-open-count-badge={row.openCount} title={`已打开 ${row.openCount} 次`}>{formatOpenCountBadge(row.openCount)}</span>
            ) : null}
          </span>
          <PopupRowMetadata
            activeTagKey={activeTagKey}
            domain={getPopupBookmarkDomain(row.url, row.displayUrl)}
            folder={row.parentId === scopeFolderId ? '' : getPopupFolderLabel(row.path)}
            notes={row.notes}
            path={row.path}
            tags={row.tags}
            url={row.url}
          />
        </span>
      </Button>
      {reorder ? (
        <Button
          className={rowReorderHandleClass}
          type="button"
          aria-label={`调整 ${row.title} 的顺序，当前第 ${row.index + 1} 位`}
          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
          data-drag-pending={reorder.pending ? 'true' : undefined}
          data-dragging={reorder.dragging ? 'true' : undefined}
          disabled={reorder.busy}
          title="按住拖动；也可按 Alt 加上下方向键调整"
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
          }}
          onKeyDown={reorder.onKeyDown}
          onPointerDown={reorder.onPointerDown}
          unstyled
        >
          <Icon name="GripVertical" size={16} aria-hidden="true" />
        </Button>
      ) : !selectionMode ? (
        <PopupRowActions
          active={active}
          bookmarkId={row.bookmarkId}
          contextMenuOpen={contextMenuOpen}
          label={row.menuLabel}
          mountQuickActions={actionsMounted || (active && !deferActions)}
          menu={row.menu}
          onMenuAction={handlers?.onMenuAction}
          onToggleContextMenu={
            onToggleContextMenu ? (triggerElement) => onToggleContextMenu(row, triggerElement) : undefined
          }
        />
      ) : null}
    </li>
  )
}

function PopupSearchResultRow({
  activeResultRef,
  activeTagKey = '',
  contextMenuOpen = false,
  handlers,
  onContextMenu,
  onToggleContextMenu,
  selectionMode = false,
  deferActions: fallbackDeferActions = false,
  row
}: {
  activeResultRef?: RefObject<HTMLLIElement | null>
  contextMenuOpen?: boolean
  handlers?: PopupContentActionHandlers
  onContextMenu?: (
    row: PopupContentMainRowViewModel,
    clientX: number,
    clientY: number,
    triggerElement: HTMLElement | null
  ) => void
  onToggleContextMenu?: (row: PopupContentMainRowViewModel, triggerElement: HTMLElement) => void
  activeTagKey?: string
  selectionMode?: boolean
  deferActions?: boolean
  row: PopupContentSearchResultViewModel
}) {
  const { active, deferActions } = usePopupRowNavigation('bookmarks', row.index, Boolean(row.active), fallbackDeferActions)
  const selected = Boolean(selectionMode && row.selected)
  const optionsSurface = isOptionsSurface()
  const [actionsMounted, setActionsMounted] = useRowFlag(row.bookmarkId)
  const { presentation } = row
  const reasons = presentation.reasonTokens
  const style = {
    height: presentation.rowHeight
  } as CSSProperties

  return (
    <li
      className={cx(mainRowClass, row.index === 0 && 'border-t-0')}
      style={style}
      id={getPopupSearchResultId(row.bookmarkId)}
      role="row"
      aria-rowindex={row.index + 1}
      aria-selected={selectionMode ? selected : active}
      aria-label={`${row.title}，${row.displayUrl}，${row.path || ''}`}
      aria-description={row.reasonTitle || undefined}
      data-active={active ? 'true' : undefined}
      data-bookmark-id={row.bookmarkId}
      data-popup-row-key={row.bookmarkId}
      data-popup-row-index={row.index}
      data-selected={selected ? 'true' : undefined}
      onFocusCapture={() => setActionsMounted(true)}
      onPointerEnter={event => { if (hasPointerIntent(event)) setActionsMounted(true) }}
      onPointerMove={event => { if (!actionsMounted && (event.movementX || event.movementY)) setActionsMounted(true) }}
      ref={active ? activeResultRef : undefined}
    >
      <div role="gridcell" className="min-w-0">
      <Button
        className={cx(listButtonClass, selectionMode ? 'popup-select-row-button' : '')}
        type="button"
        data-active={active ? 'true' : undefined}
        data-selected={selected ? 'true' : undefined}
        aria-pressed={selectionMode ? selected : undefined}
        style={{ ...getBookmarkButtonStyle(), ...(reasons.length ? { paddingBlock: 4 } : {}) }}
        onFocus={() => handlers?.onRowFocus?.(row.index)}
        onKeyDown={(event) => {
          if (selectionMode && !event.altKey && !event.ctrlKey && !event.metaKey && (event.key === ' ' || event.key === 'Enter')) {
            event.preventDefault()
            event.stopPropagation()
            handlers?.onBookmarkToggleSelect?.(row.bookmarkId, event.shiftKey)
            return
          }
          if (activateModifiedBookmark(event, row.bookmarkId, handlers)) return
          handleContentNavigationKeyDown(event, handlers)
        }}
        onClick={(event) => {
          const tagChip = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-popup-tag-chip]')
          if (tagChip && !selectionMode) {
            const tag = tagChip.dataset.popupTagChip
            if (tag) {
              event.stopPropagation()
              handlers?.onFilterTag?.(tag)
              return
            }
          }
          if (selectionMode) {
            handlers?.onBookmarkToggleSelect?.(row.bookmarkId, event.shiftKey)
            return
          }
          handlers?.onBookmarkOpen?.(row.bookmarkId)
        }}
        onContextMenu={(event: ReactMouseEvent<HTMLButtonElement>) => {
          event.preventDefault()
          event.stopPropagation()
          onContextMenu?.(row, event.clientX, event.clientY, event.currentTarget)
        }}
        onPointerOver={event => { if (hasPointerIntent(event)) handlers?.onResultHover?.(row.index) }}
        onPointerMove={event => {
          if (!active && (event.movementX || event.movementY)) handlers?.onResultHover?.(row.index)
        }}
        unstyled
      >
        <PopupRowSelectSlot
          leading={optionsSurface ? <PopupBookmarkFavicon title={row.title} url={row.url} /> : null}
          selected={selected}
          selectionMode={selectionMode}
        />
        <span className={resultCopyClass}>
          <span className="flex min-w-0 items-center">
            <span className={rowTitleClass} title={row.title}>
              <HighlightedText terms={presentation.titleTerms} text={row.title} />
            </span>
            {isParameterizedBookmarkUrl(row.url) ? (
              <span className={parameterizedRowBadgeClass} data-parameterized-badge="true" title="参数化动态书签">{'{…}'}</span>
            ) : null}
            {formatOpenCountBadge(row.openCount) ? (
              <span className={openCountBadgeClass} data-open-count-badge={row.openCount} title={`已打开 ${row.openCount} 次`}>{formatOpenCountBadge(row.openCount)}</span>
            ) : null}
          </span>
          <PopupRowMetadata
            activeTagKey={activeTagKey}
            domain={<HighlightedText terms={presentation.domainTerms} text={presentation.domain} />}
            folder={presentation.folder ? <HighlightedText terms={presentation.folderTerms} text={presentation.folder} /> : null}
            notes={row.notes}
            path={row.path}
            tags={row.tags}
            url={row.url}
          />
          {reasons.length ? (
            <span className={resultMatchReasonsClass} title={row.reasonTitle} aria-label={row.reasonLabel}>
              {reasons.join('；')}
            </span>
          ) : null}
        </span>
      </Button>
      </div>
      <div role="gridcell" className="popup-result-actions-cell">
      {!selectionMode ? (
        <PopupRowActions
          active={active}
          bookmarkId={row.bookmarkId}
          contextMenuOpen={contextMenuOpen}
          label={row.menuLabel}
          mountQuickActions={actionsMounted || (active && !deferActions)}
          menu={row.menu}
          onMenuAction={handlers?.onMenuAction}
          onToggleContextMenu={
            onToggleContextMenu ? (triggerElement) => onToggleContextMenu(row, triggerElement) : undefined
          }
          title="操作菜单"
        />
      ) : null}
      </div>
    </li>
  )
}

function PopupRowMetadata({
  activeTagKey = '',
  domain,
  folder,
  notes,
  path,
  tags,
  url
}: {
  activeTagKey?: string
  domain: ReactNode
  folder: ReactNode
  notes?: string
  path?: string
  tags?: readonly string[]
  url: string
}) {
  const visibleTags = tags?.length ? tags.slice(0, 2) : null
  const activeTagList = activeTagKey ? activeTagKey.split('\u0000') : null
  return (
    <span className={rowMetadataClass} title={[url, path, notes].filter(Boolean).join('\n')}>
      <span className={rowDomainClass} title={url}>{domain}</span>
      {folder ? (
        <>
          <span className="shrink-0" aria-hidden="true">·</span>
          <span className={rowFolderClass} title={path}>{folder}</span>
        </>
      ) : null}
      {visibleTags ? (
        <span className="inline-flex min-w-0 shrink-0 items-center gap-1">
          {visibleTags.map((tag, index) => {
            const isActive = Boolean(activeTagList?.includes(tag.toLowerCase()))
            return (
              <span
                key={tag}
                data-popup-tag-chip={tag}
                data-active={isActive ? 'true' : undefined}
                title={isActive ? `取消筛选 #${tag}` : `按 #${tag} 筛选`}
                className={cx(
                  rowTagChipClass,
                  isActive && rowTagChipActiveClass,
                  index === 1 && '@max-[400px]/popup:hidden'
                )}
              >
                <span className="min-w-0 truncate">#{tag}</span>
              </span>
            )
          })}
        </span>
      ) : null}
      {notes ? (
        <>
          <span className="shrink-0" aria-hidden="true">·</span>
          <span className={rowNoteClass} title={notes}>
            <Icon name="StickyNote" size={11} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
            <span className="min-w-0 truncate">{notes}</span>
          </span>
        </>
      ) : null}
    </span>
  )
}

const MemoPopupContentSkeleton = memo(PopupContentSkeleton)
const MemoPopupBookmarkRow = memo(PopupBookmarkRow, arePopupBookmarkRowPropsEqual)
const MemoPopupSearchResultRow = memo(PopupSearchResultRow, arePopupSearchResultRowPropsEqual)

function arePopupBookmarkRowPropsEqual(
  previous: {
    activeResultRef?: RefObject<HTMLLIElement | null>
    activeTagKey?: string
    contextMenuOpen?: boolean
    handlers?: PopupContentActionHandlers
    onContextMenu?: (
      row: PopupContentMainRowViewModel,
      clientX: number,
      clientY: number,
      triggerElement: HTMLElement | null
    ) => void
    onToggleContextMenu?: (row: PopupContentMainRowViewModel, triggerElement: HTMLElement) => void
    reorder?: PopupBookmarkReorderRowProps
    scopeFolderId?: string
    selectionMode?: boolean
    deferActions?: boolean
    row: PopupContentBookmarkRowViewModel
  },
  next: {
    activeResultRef?: RefObject<HTMLLIElement | null>
    contextMenuOpen?: boolean
    handlers?: PopupContentActionHandlers
    onContextMenu?: (
      row: PopupContentMainRowViewModel,
      clientX: number,
      clientY: number,
      triggerElement: HTMLElement | null
    ) => void
    onToggleContextMenu?: (row: PopupContentMainRowViewModel, triggerElement: HTMLElement) => void
    activeTagKey?: string
    reorder?: PopupBookmarkReorderRowProps
    scopeFolderId?: string
    selectionMode?: boolean
    deferActions?: boolean
    row: PopupContentBookmarkRowViewModel
  }
) {
  return previous.activeResultRef === next.activeResultRef &&
    previous.activeTagKey === next.activeTagKey &&
    previous.contextMenuOpen === next.contextMenuOpen &&
    previous.deferActions === next.deferActions &&
    previous.handlers === next.handlers &&
    previous.onContextMenu === next.onContextMenu &&
    previous.onToggleContextMenu === next.onToggleContextMenu &&
    previous.reorder === next.reorder &&
    previous.scopeFolderId === next.scopeFolderId &&
    previous.selectionMode === next.selectionMode &&
    areBookmarkRowsEqual(previous.row, next.row)
}

function arePopupSearchResultRowPropsEqual(
  previous: {
    activeResultRef?: RefObject<HTMLLIElement | null>
    activeTagKey?: string
    contextMenuOpen?: boolean
    handlers?: PopupContentActionHandlers
    onContextMenu?: (
      row: PopupContentMainRowViewModel,
      clientX: number,
      clientY: number,
      triggerElement: HTMLElement | null
    ) => void
    onToggleContextMenu?: (row: PopupContentMainRowViewModel, triggerElement: HTMLElement) => void
    selectionMode?: boolean
    deferActions?: boolean
    row: PopupContentSearchResultViewModel
  },
  next: {
    activeResultRef?: RefObject<HTMLLIElement | null>
    contextMenuOpen?: boolean
    handlers?: PopupContentActionHandlers
    onContextMenu?: (
      row: PopupContentMainRowViewModel,
      clientX: number,
      clientY: number,
      triggerElement: HTMLElement | null
    ) => void
    onToggleContextMenu?: (row: PopupContentMainRowViewModel, triggerElement: HTMLElement) => void
    activeTagKey?: string
    selectionMode?: boolean
    deferActions?: boolean
    row: PopupContentSearchResultViewModel
  }
) {
  return previous.activeResultRef === next.activeResultRef &&
    previous.activeTagKey === next.activeTagKey &&
    previous.contextMenuOpen === next.contextMenuOpen &&
    previous.deferActions === next.deferActions &&
    previous.handlers === next.handlers &&
    previous.onContextMenu === next.onContextMenu &&
    previous.onToggleContextMenu === next.onToggleContextMenu &&
    previous.selectionMode === next.selectionMode &&
    areSearchResultRowsEqual(previous.row, next.row)
}

function areBookmarkRowsEqual(
  previous: PopupContentBookmarkRowViewModel,
  next: PopupContentBookmarkRowViewModel
) {
  if (previous === next) return true
  return Boolean(previous.active) === Boolean(next.active) &&
    Boolean(previous.selected) === Boolean(next.selected) &&
    previous.bookmarkId === next.bookmarkId &&
    previous.depth === next.depth &&
    previous.displayUrl === next.displayUrl &&
    previous.index === next.index &&
    previous.menuLabel === next.menuLabel &&
    previous.notes === next.notes &&
    Number(previous.openCount || 0) === Number(next.openCount || 0) &&
    previous.parentId === next.parentId &&
    previous.path === next.path &&
    previous.title === next.title &&
    previous.url === next.url &&
    areStringArraysEqual(previous.tags, next.tags) &&
    areActionMenusEqual(previous.menu, next.menu)
}

function areSearchResultRowsEqual(
  previous: PopupContentSearchResultViewModel,
  next: PopupContentSearchResultViewModel
) {
  if (previous === next) return true
  return previous.active === next.active &&
    Boolean(previous.selected) === Boolean(next.selected) &&
    previous.bookmarkId === next.bookmarkId &&
    previous.depth === next.depth &&
    previous.displayUrl === next.displayUrl &&
    previous.highlightQuery === next.highlightQuery &&
    previous.index === next.index &&
    previous.menuLabel === next.menuLabel &&
    previous.notes === next.notes &&
    Number(previous.openCount || 0) === Number(next.openCount || 0) &&
    previous.parentId === next.parentId &&
    previous.path === next.path &&
    previous.reasonLabel === next.reasonLabel &&
    previous.reasonTitle === next.reasonTitle &&
    previous.presentation === next.presentation &&
    previous.title === next.title &&
    previous.url === next.url &&
    areStringArraysEqual(previous.tags, next.tags) &&
    areStringArraysEqual(previous.reasonTokens, next.reasonTokens) &&
    areActionMenusEqual(previous.menu, next.menu)
}

function areActionMenusEqual(
  previous: PopupActionMenuViewModel,
  next: PopupActionMenuViewModel
) {
  return previous.items.length === next.items.length && previous.items.every((item, index) => {
    const nextItem = next.items[index]
    return item.action === nextItem.action &&
      item.ariaLabel === nextItem.ariaLabel &&
      item.bookmarkId === nextItem.bookmarkId &&
      item.danger === nextItem.danger &&
      item.disabled === nextItem.disabled &&
      item.feedback === nextItem.feedback &&
      item.label === nextItem.label
  })
}

function areStringArraysEqual(previous: readonly string[] | undefined, next: readonly string[] | undefined) {
  if (previous === next) return true
  if (!previous || !next) return !previous?.length && !next?.length
  return previous.length === next.length && previous.every((item, index) => item === next[index])
}

function activateModifiedBookmark(event: KeyboardEvent<HTMLButtonElement>, bookmarkId: string, handlers?: PopupContentActionHandlers): boolean {
  if (event.nativeEvent.isComposing || event.key !== 'Enter' || (!event.ctrlKey && !event.metaKey && !event.altKey)) return false
  event.preventDefault()
  event.stopPropagation()
  handlers?.onMenuAction?.(bookmarkId, event.altKey ? 'open-current-tab' : 'open-background', event.currentTarget)
  return true
}

function handleContentNavigationKeyDown(
  event: KeyboardEvent<HTMLElement>,
  handlers?: PopupContentActionHandlers
): void {
  if (event.altKey || event.ctrlKey || event.metaKey) {
    return
  }

  if (!isPopupContentNavigationKey(event.key)) {
    return
  }

  if (handlers?.onKeyboardNavigate?.(event.key, event.repeat)) {
    event.preventDefault()
  }
}

interface PopupRowActionsProps {
  active?: boolean
  bookmarkId: string
  contextMenuOpen?: boolean
  label: string
  mountQuickActions: boolean
  menu: PopupActionMenuViewModel
  onMenuAction?: (bookmarkId: string, action: string, returnFocusElement?: HTMLElement | null) => void
  onToggleContextMenu?: (triggerElement: HTMLElement) => void
  title?: string
}

function PopupRowActions({
  active = false,
  bookmarkId,
  contextMenuOpen = false,
  label,
  mountQuickActions,
  menu,
  onMenuAction,
  onToggleContextMenu,
  title
}: PopupRowActionsProps) {
  const [focusExpanded, setFocusExpanded] = useRowFlag(bookmarkId)
  const [pinnedExpanded, setPinnedExpanded] = useRowFlag(bookmarkId)
  const [forcedCollapsed, setForcedCollapsed] = useRowFlag(bookmarkId)
  const quickActions = mountQuickActions
    ? menu.items.filter((item) => {
        return ['edit', 'copy-url', 'open-current-tab', 'delete'].includes(item.action)
      })
    : []
  const expanded = (active || focusExpanded || pinnedExpanded || contextMenuOpen) && !forcedCollapsed
  const triggerLabel = title || label || '显示书签快捷操作'

  return (
    <div
      className={rowActionsClass}
      aria-label="书签快捷操作"
      data-active={active ? 'true' : undefined}
      data-collapsed={forcedCollapsed ? 'true' : undefined}
      data-open={expanded ? 'true' : 'false'}
      data-pinned={(pinnedExpanded || contextMenuOpen) && !forcedCollapsed ? 'true' : undefined}
      onBlur={(event) => {
        const nextTarget = event.relatedTarget
        if (!(nextTarget instanceof Node) || !event.currentTarget.contains(nextTarget)) {
          setFocusExpanded(false)
        }
      }}
      onFocus={() => {
        if (!forcedCollapsed) {
          setFocusExpanded(true)
        }
      }}
      onPointerLeave={() => setForcedCollapsed(false)}
    >
      <div className={rowActionRailClass}>
        {quickActions.map((item) => item.action === 'copy-url' ? (
          <StatusButton
            key={`${item.bookmarkId}:${item.action}`}
            className={rowActionButtonClass}
            type="button"
            aria-label={item.ariaLabel}
            data-bookmark-menu-action={item.action}
            feedback={item.feedback || IDLE_ACTION_FEEDBACK}
            icon="Copy"
            labels={COPY_ACTION_LABELS}
            iconOnly
            disabled={item.disabled}
            tabIndex={expanded ? undefined : -1}
            onClick={(event) => {
              onMenuAction?.(item.bookmarkId, item.action, event.currentTarget)
              setFocusExpanded(true)
            }}
            unstyled
          />
        ) : (
          <Button
            className={cx(rowActionButtonClass, item.danger ? rowActionDangerClass : '')}
            type="button"
            aria-label={item.ariaLabel}
            data-bookmark-menu-action={item.action}
            title={item.label}
            disabled={item.disabled}
            tabIndex={expanded ? undefined : -1}
            onClick={(event) => {
              onMenuAction?.(item.bookmarkId, item.action, event.currentTarget)
              setFocusExpanded(false)
            }}
            key={`${item.bookmarkId}:${item.action}`}
            unstyled
          >
            <Icon name={getPopupActionIconName(item.action)} size={14} aria-hidden="true" />
          </Button>
        ))}
      </div>
      <Button
        className={rowActionTriggerClass}
        type="button"
        aria-label={triggerLabel}
        aria-haspopup="menu"
        aria-expanded={contextMenuOpen || expanded}
        aria-pressed={contextMenuOpen || (pinnedExpanded && !forcedCollapsed)}
        title={triggerLabel}
        onClick={(event) => {
          if (contextMenuOpen) {
            onToggleContextMenu?.(event.currentTarget)
            setPinnedExpanded(false)
            setFocusExpanded(false)
            setForcedCollapsed(true)
            event.currentTarget.blur()
            return
          }
          if (!onToggleContextMenu && pinnedExpanded && !forcedCollapsed) {
            setPinnedExpanded(false)
            setFocusExpanded(false)
            setForcedCollapsed(true)
            event.currentTarget.blur()
            return
          }

          setPinnedExpanded(true)
          setForcedCollapsed(false)
          onToggleContextMenu?.(event.currentTarget)
        }}
        unstyled
      >
        <Icon name="MoreHorizontal" size={14} aria-hidden="true" />
      </Button>
    </div>
  )
}

function getPopupActionIconName(action: string): IconName {
  if (action === 'edit') {
    return 'Pencil'
  }
  if (action === 'copy-url') {
    return 'Copy'
  }
  if (action === 'delete') {
    return 'Trash2'
  }
  return 'ExternalLink'
}

interface PopupContextMenuLayout {
  enterX: number
  enterY: number
  left: number
  maxHeight: number | null
  origin: string
  top: number
}

function computePointerContextMenuLayout(
  x: number,
  y: number,
  rectWidth: number,
  rectHeight: number
): PopupContextMenuLayout {
  const containerWidth = document.documentElement.clientWidth || window.innerWidth
  const containerHeight = document.documentElement.clientHeight || window.innerHeight
  const padding = containerWidth <= 420 ? 8 : 12
  const maxHeight = Math.max(120, Math.floor(containerHeight - padding * 2))
  const clampedHeight = Math.min(rectHeight, maxHeight)

  let nextLeft: number
  if (x + rectWidth + padding <= containerWidth) {
    nextLeft = Math.max(padding, x)
  } else if (x - rectWidth >= padding) {
    nextLeft = Math.min(containerWidth - rectWidth - padding, x - rectWidth)
  } else {
    nextLeft = Math.max(padding, Math.min(x, containerWidth - rectWidth - padding))
  }

  let nextTop: number
  if (y + clampedHeight + padding <= containerHeight) {
    nextTop = Math.max(padding, y)
  } else if (y - clampedHeight >= padding) {
    nextTop = Math.min(containerHeight - clampedHeight - padding, y - clampedHeight)
  } else {
    nextTop = Math.max(padding, Math.min(y, containerHeight - clampedHeight - padding))
  }

  const roundedLeft = Math.round(nextLeft)
  const roundedTop = Math.round(nextTop)
  const anchor = computeMenuAnchorOrigin(
    { x, y },
    { left: roundedLeft, top: roundedTop, width: rectWidth, height: clampedHeight },
    6
  )

  return {
    left: roundedLeft,
    top: roundedTop,
    maxHeight,
    origin: anchor.origin,
    enterX: anchor.enterX,
    enterY: anchor.enterY
  }
}

function syncContextMenuHighlightedItem(container: HTMLElement | null, target: HTMLElement | null): void {
  if (!container) return
  const items = container.querySelectorAll<HTMLElement>('[role="menuitem"]')
  for (const item of items) {
    if (item === target && !item.hasAttribute('disabled')) {
      item.setAttribute('data-highlighted', 'true')
    } else {
      item.removeAttribute('data-highlighted')
    }
  }
}

interface PopupFolderContextMenuState {
  canManage: boolean
  folderId: string
  isRootAll?: boolean
  title: string
  triggerElement: HTMLElement | null
  x: number
  y: number
}

const POPUP_CONTEXT_MENU_ITEM_CLASS =
  'curator-menu-item relative z-[1] flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-ds-sm px-2.5 py-2 text-left text-[13px] font-medium text-ds-text-primary outline-none'
const POPUP_CONTEXT_MENU_DANGER_ITEM_CLASS =
  'curator-menu-item relative z-[1] flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-ds-sm px-2.5 py-2 text-left text-[13px] font-medium text-ds-danger-text outline-none'

function PopupFolderContextMenu({
  handlers,
  menu,
  onClose,
  onRequestOpenTabGroup
}: {
  handlers?: PopupContentActionHandlers
  menu: PopupFolderContextMenuState
  onClose: (restoreFocus?: boolean) => void
  onRequestOpenTabGroup?: (folderId: string, folderTitle: string, triggerElement?: HTMLElement | null) => void
}) {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [starting, setStarting] = useState(() => !isKeyboardMotionInput())
  const [layout, setLayout] = useState<PopupContextMenuLayout>({
    left: menu.x,
    top: menu.y,
    maxHeight: null,
    origin: '0px 0px',
    enterX: 0,
    enterY: -4
  })

  useLayoutEffect(() => {
    const element = menuRef.current
    if (!element) return
    const width = element.offsetWidth || element.getBoundingClientRect().width
    const height = element.offsetHeight || element.getBoundingClientRect().height
    setLayout(computePointerContextMenuLayout(menu.x, menu.y, width, height))
    const firstItem = element.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
    firstItem?.focus({ preventScroll: true })
    syncContextMenuHighlightedItem(element, firstItem)
    const frameId = window.requestAnimationFrame(() => {
      setStarting(false)
    })
    return () => {
      window.cancelAnimationFrame(frameId)
    }
  }, [menu.folderId, menu.x, menu.y])

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Node && menuRef.current?.contains(target)) {
        return
      }
      onClose(false)
    }
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose(true)
        return
      }
      const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') || [])]
      if (!items.length) return
      const currentIndex = items.findIndex((item) => item === document.activeElement)
      const focusMenuItem = (item: HTMLButtonElement | undefined) => {
        if (!item) return
        item.focus({ preventScroll: true })
        item.scrollIntoView({ block: 'nearest' })
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        focusMenuItem(items[(currentIndex + 1 + items.length) % items.length])
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        focusMenuItem(items[(currentIndex - 1 + items.length) % items.length])
      } else if (event.key === 'Home') {
        event.preventDefault()
        focusMenuItem(items[0])
      } else if (event.key === 'End') {
        event.preventDefault()
        focusMenuItem(items[items.length - 1])
      }
    }
    const handleDismiss = () => onClose(false)
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown, true)
    window.addEventListener('blur', handleDismiss)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown, true)
      window.removeEventListener('blur', handleDismiss)
    }
  }, [onClose])

  useEffect(() => {
    const handleScroll = (event: Event) => {
      const target = event.target
      if (target instanceof Node && menuRef.current?.contains(target)) {
        return
      }
      onClose(false)
    }
    let attached = false
    let innerFrameId = 0
    const outerFrameId = window.requestAnimationFrame(() => {
      innerFrameId = window.requestAnimationFrame(() => {
        attached = true
        window.addEventListener('scroll', handleScroll, true)
      })
    })
    return () => {
      window.cancelAnimationFrame(outerFrameId)
      if (innerFrameId) {
        window.cancelAnimationFrame(innerFrameId)
      }
      if (attached) {
        window.removeEventListener('scroll', handleScroll, true)
      }
    }
  }, [menu.folderId, menu.x, menu.y, onClose])

  if (typeof document === 'undefined') return null

  const runAction = (callback: () => void) => {
    onClose(false)
    callback()
  }

  return createPortal(
    <MotionPanel
      ref={menuRef}
      variant="menu"
      id="popup-folder-context-menu"
      role="menu"
      aria-label={`文件夹「${menu.title}」操作`}
      data-starting-style={starting ? '' : undefined}
      onMouseMove={(event) => {
        const item = (event.target as HTMLElement | null)?.closest<HTMLElement>('[role="menuitem"]')
        if (item) syncContextMenuHighlightedItem(menuRef.current, item)
      }}
      onMouseLeave={() => {
        const active =
          document.activeElement instanceof HTMLElement && menuRef.current?.contains(document.activeElement)
            ? document.activeElement.closest<HTMLElement>('[role="menuitem"]')
            : null
        syncContextMenuHighlightedItem(menuRef.current, active)
      }}
      onFocusCapture={(event) => {
        const item = (event.target as HTMLElement | null)?.closest<HTMLElement>('[role="menuitem"]')
        if (item) syncContextMenuHighlightedItem(menuRef.current, item)
      }}
      className="popup-folder-context-menu curator-menu-has-highlight ds-scrollbar fixed z-[10000] max-h-[calc(100%_-_16px)] w-[192px] max-w-[calc(100%_-_16px)] overflow-y-auto overscroll-contain rounded-ds-menu border border-ds-border bg-ds-surface-2 ds-inset-menu [filter:var(--ds-filter-popover)] outline-none"
      style={{
        left: `${layout.left}px`,
        top: `${layout.top}px`,
        ...(layout.maxHeight !== null ? { maxHeight: `min(calc(100% - 16px), ${layout.maxHeight}px)` } : null),
        '--transform-origin': layout.origin,
        '--curator-overlay-enter-x': `${layout.enterX}px`,
        '--curator-overlay-enter-y': `${layout.enterY}px`
      } as CSSProperties}
    >
      <MenuHighlightTracker containerRef={menuRef} selector='[data-highlighted="true"]' syncKey={`${menu.folderId}:${starting ? 0 : 1}`} />
      <button
        type="button"
        role="menuitem"
        data-folder-context-action="create"
        className={POPUP_CONTEXT_MENU_ITEM_CLASS}
        onClick={() => runAction(() => handlers?.onFolderCreate?.(menu.folderId, menu.triggerElement))}
      >
        <Icon name="FolderPlus" size={14} aria-hidden="true" className="shrink-0" />
        <span>{menu.isRootAll ? '新建文件夹' : '新建子文件夹'}</span>
      </button>
      <button
        type="button"
        role="menuitem"
        data-folder-context-action="save-window-tabs"
        className={POPUP_CONTEXT_MENU_ITEM_CLASS}
        onClick={() => runAction(() => handlers?.onFolderSaveWindowTabs?.(menu.folderId))}
      >
        <Icon name="Layers" size={14} aria-hidden="true" className="shrink-0" />
        <span>保存窗口标签页</span>
      </button>
      {!menu.isRootAll ? (
        <>
          <button
            type="button"
            role="menuitem"
            data-folder-context-action="open-tab-group"
            className={POPUP_CONTEXT_MENU_ITEM_CLASS}
            onClick={() =>
              runAction(() => {
                if (onRequestOpenTabGroup) {
                  onRequestOpenTabGroup(menu.folderId, menu.title, menu.triggerElement)
                } else {
                  handlers?.onFolderOpenTabGroup?.(menu.folderId)
                }
              })
            }
          >
            <Icon name="ExternalLink" size={14} aria-hidden="true" className="shrink-0" />
            <span>标签页组打开</span>
          </button>
          <button
            type="button"
            role="menuitem"
            data-folder-context-action="copy-markdown"
            className={POPUP_CONTEXT_MENU_ITEM_CLASS}
            onClick={() => runAction(() => handlers?.onFolderCopyMarkdown?.(menu.folderId))}
          >
            <Icon name="FileText" size={14} aria-hidden="true" className="shrink-0" />
            <span>复制为 Markdown</span>
          </button>
        </>
      ) : null}
      {menu.canManage ? (
        <>
          <div role="separator" className="my-1 h-px bg-ds-border-subtle" />
          <button
            type="button"
            role="menuitem"
            data-folder-context-action="rename"
            className={POPUP_CONTEXT_MENU_ITEM_CLASS}
            onClick={() => runAction(() => handlers?.onFolderRename?.(menu.folderId, menu.triggerElement))}
          >
            <Icon name="Pencil" size={14} aria-hidden="true" className="shrink-0" />
            <span>重命名</span>
          </button>
          <button
            type="button"
            role="menuitem"
            data-folder-context-action="move"
            className={POPUP_CONTEXT_MENU_ITEM_CLASS}
            onClick={() => runAction(() => handlers?.onFolderMove?.(menu.folderId, menu.triggerElement))}
          >
            <Icon name="Move" size={14} aria-hidden="true" className="shrink-0" />
            <span>移动到…</span>
          </button>
          <div role="separator" className="my-1 h-px bg-ds-border-subtle" />
          <button
            type="button"
            role="menuitem"
            data-danger="true"
            data-folder-context-action="delete"
            className={POPUP_CONTEXT_MENU_DANGER_ITEM_CLASS}
            onClick={() => runAction(() => handlers?.onFolderDelete?.(menu.folderId, menu.triggerElement))}
          >
            <Icon name="Trash2" size={14} aria-hidden="true" className="shrink-0" />
            <span>删除文件夹</span>
          </button>
        </>
      ) : null}
    </MotionPanel>,
    document.body
  )
}

interface PopupBookmarkContextMenuState {
  anchorRect?: {
    left: number
    top: number
    right: number
    bottom: number
    width: number
    height: number
  } | null
  bookmarkId: string
  highlightQuery?: string
  isSearch: boolean
  openedFromTrigger?: boolean
  parentId: string
  selected: boolean
  title: string
  triggerElement: HTMLElement | null
  url: string
  x: number
  y: number
}

function PopupBookmarkContextMenu({
  handlers,
  menu,
  multiSelectActive,
  onClose,
  hasSnapshot = false,
  onOpenQr,
  onOpenReminder,
  onOpenSnapshot,
  scopeFolderId
}: {
  handlers?: PopupContentActionHandlers
  menu: PopupBookmarkContextMenuState
  multiSelectActive: boolean
  onClose: (restoreFocus?: boolean) => void
  hasSnapshot?: boolean
  onOpenQr?: (target: { bookmarkId?: string; title: string; url: string; triggerElement?: HTMLElement | null }) => void
  onOpenSnapshot?: (target: { bookmarkId: string; title: string; url: string; highlightQuery?: string; triggerElement?: HTMLElement | null }) => void
  onOpenReminder?: (target: {
    bookmarkId: string
    title: string
    url: string
    triggerElement?: HTMLElement | null
  }) => void
  scopeFolderId?: string
}) {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [starting, setStarting] = useState(() => !isKeyboardMotionInput())
  const [layout, setLayout] = useState<PopupContextMenuLayout>({
    left: menu.x,
    top: menu.y,
    maxHeight: null,
    origin: '0px 0px',
    enterX: 0,
    enterY: -4
  })

  useLayoutEffect(() => {
    const element = menuRef.current
    if (!element) return
    const width = element.offsetWidth || element.getBoundingClientRect().width
    const height = element.offsetHeight || element.getBoundingClientRect().height
    const containerWidth = document.documentElement.clientWidth || window.innerWidth
    const containerHeight = document.documentElement.clientHeight || window.innerHeight
    const padding = containerWidth <= 420 ? 8 : 12
    const gap = 6
    if (menu.anchorRect) {
      const desiredLeft = menu.anchorRect.right - width
      const nextLeft = Math.max(padding, Math.min(desiredLeft, containerWidth - width - padding))
      const spaceBelow = containerHeight - menu.anchorRect.bottom - gap - padding
      const spaceAbove = menu.anchorRect.top - gap - padding
      const placeBelow = spaceBelow >= height || spaceBelow >= spaceAbove
      const availableHeight = Math.max(120, Math.floor(placeBelow ? spaceBelow : spaceAbove))
      const clampedHeight = Math.min(height, availableHeight)
      const nextTop = placeBelow
        ? Math.max(padding, Math.min(menu.anchorRect.bottom + gap, containerHeight - clampedHeight - padding))
        : Math.max(padding, menu.anchorRect.top - gap - clampedHeight)
      const roundedLeft = Math.round(nextLeft)
      const roundedTop = Math.round(nextTop)
      const anchor = computeMenuAnchorOrigin(
        {
          x: menu.anchorRect.left + menu.anchorRect.width / 2,
          y: placeBelow ? menu.anchorRect.bottom : menu.anchorRect.top
        },
        { left: roundedLeft, top: roundedTop, width, height: clampedHeight },
        6
      )
      setLayout({
        left: roundedLeft,
        top: roundedTop,
        maxHeight: availableHeight,
        origin: anchor.origin,
        enterX: anchor.enterX,
        enterY: anchor.enterY
      })
    } else {
      setLayout(computePointerContextMenuLayout(menu.x, menu.y, width, height))
    }
    const firstItem = element.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
    firstItem?.focus({ preventScroll: true })
    syncContextMenuHighlightedItem(element, firstItem)
    const frameId = window.requestAnimationFrame(() => {
      setStarting(false)
    })
    return () => {
      window.cancelAnimationFrame(frameId)
    }
  }, [menu.anchorRect, menu.bookmarkId, menu.x, menu.y])

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Node && menuRef.current?.contains(target)) {
        return
      }
      if (
        menu.openedFromTrigger &&
        menu.triggerElement &&
        target instanceof Node &&
        menu.triggerElement.contains(target)
      ) {
        return
      }
      onClose(false)
    }
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      const element = menuRef.current
      if (!element) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose(true)
        return
      }
      const items = Array.from(element.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'))
      if (!items.length) return
      const activeIndex = items.indexOf(document.activeElement as HTMLButtonElement)
      const focusMenuItem = (item: HTMLButtonElement | undefined) => {
        if (!item) return
        item.focus({ preventScroll: true })
        item.scrollIntoView({ block: 'nearest' })
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        focusMenuItem(items[(activeIndex + 1 + items.length) % items.length])
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        focusMenuItem(items[(activeIndex - 1 + items.length) % items.length])
      } else if (event.key === 'Home') {
        event.preventDefault()
        focusMenuItem(items[0])
      } else if (event.key === 'End') {
        event.preventDefault()
        focusMenuItem(items[items.length - 1])
      }
    }
    const handleDismiss = () => onClose(false)
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown, true)
    window.addEventListener('blur', handleDismiss)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown, true)
      window.removeEventListener('blur', handleDismiss)
    }
  }, [menu.openedFromTrigger, menu.triggerElement, onClose])

  useEffect(() => {
    const handleScroll = (event: Event) => {
      const target = event.target
      if (target instanceof Node && menuRef.current?.contains(target)) {
        return
      }
      onClose(false)
    }
    let attached = false
    let innerFrameId = 0
    const outerFrameId = window.requestAnimationFrame(() => {
      innerFrameId = window.requestAnimationFrame(() => {
        attached = true
        window.addEventListener('scroll', handleScroll, true)
      })
    })
    return () => {
      window.cancelAnimationFrame(outerFrameId)
      if (innerFrameId) {
        window.cancelAnimationFrame(innerFrameId)
      }
      if (attached) {
        window.removeEventListener('scroll', handleScroll, true)
      }
    }
  }, [menu.bookmarkId, menu.x, menu.y, onClose])

  if (typeof document === 'undefined') return null

  const canLocate = Boolean(menu.parentId && (menu.isSearch || !scopeFolderId || menu.parentId !== scopeFolderId))
  const canShareQr = isShareableQrUrl(menu.url)
  const canReadLater = Boolean(normalizeReadLaterUrl(menu.url))
  const canScheduleReminder = Boolean(normalizeSafeReminderUrl(menu.url))
  const runAction = (callback: () => void) => {
    onClose(false)
    callback()
  }

  return createPortal(
    <MotionPanel
      ref={menuRef}
      variant="menu"
      id="popup-bookmark-context-menu"
      role="menu"
      aria-label={`书签「${menu.title}」操作`}
      data-starting-style={starting ? '' : undefined}
      onMouseMove={(event) => {
        const item = (event.target as HTMLElement | null)?.closest<HTMLElement>('[role="menuitem"]')
        if (item) syncContextMenuHighlightedItem(menuRef.current, item)
      }}
      onMouseLeave={() => {
        const active =
          document.activeElement instanceof HTMLElement && menuRef.current?.contains(document.activeElement)
            ? document.activeElement.closest<HTMLElement>('[role="menuitem"]')
            : null
        syncContextMenuHighlightedItem(menuRef.current, active)
      }}
      onFocusCapture={(event) => {
        const item = (event.target as HTMLElement | null)?.closest<HTMLElement>('[role="menuitem"]')
        if (item) syncContextMenuHighlightedItem(menuRef.current, item)
      }}
      className="popup-folder-context-menu curator-menu-has-highlight ds-scrollbar fixed z-[10000] max-h-[calc(100%_-_16px)] w-[196px] max-w-[calc(100%_-_16px)] overflow-y-auto overscroll-contain rounded-ds-menu border border-ds-border bg-ds-surface-2 ds-inset-menu [filter:var(--ds-filter-popover)] outline-none"
      style={{
        left: `${layout.left}px`,
        top: `${layout.top}px`,
        ...(layout.maxHeight !== null ? { maxHeight: `min(calc(100% - 16px), ${layout.maxHeight}px)` } : null),
        '--transform-origin': layout.origin,
        '--curator-overlay-enter-x': `${layout.enterX}px`,
        '--curator-overlay-enter-y': `${layout.enterY}px`
      } as CSSProperties}
    >
      <MenuHighlightTracker containerRef={menuRef} selector='[data-highlighted="true"]' syncKey={`${menu.bookmarkId}:${starting ? 0 : 1}`} />
      <button
        type="button"
        role="menuitem"
        data-bookmark-context-action="open"
        className={POPUP_CONTEXT_MENU_ITEM_CLASS}
        onClick={() => runAction(() => handlers?.onBookmarkOpen?.(menu.bookmarkId))}
      >
        <Icon name="ExternalLink" size={14} aria-hidden="true" className="shrink-0" />
        <span>在新标签页打开</span>
      </button>
      <button
        type="button"
        role="menuitem"
        data-bookmark-context-action="open-background"
        className={POPUP_CONTEXT_MENU_ITEM_CLASS}
        onClick={() => runAction(() => handlers?.onMenuAction?.(menu.bookmarkId, 'open-background', menu.triggerElement))}
      >
        <Icon name="ExternalLink" size={14} aria-hidden="true" className="shrink-0" />
        <span>在后台打开</span>
      </button>
      <button
        type="button"
        role="menuitem"
        data-bookmark-context-action="open-current-tab"
        className={POPUP_CONTEXT_MENU_ITEM_CLASS}
        onClick={() => runAction(() => handlers?.onMenuAction?.(menu.bookmarkId, 'open-current-tab', menu.triggerElement))}
      >
        <Icon name="ExternalLink" size={14} aria-hidden="true" className="shrink-0" />
        <span>在当前页打开</span>
      </button>
      <div role="separator" className="my-1 h-px bg-ds-border-subtle" />
      {canLocate ? (
        <button
          type="button"
          role="menuitem"
          data-bookmark-context-action="locate-folder"
          className={POPUP_CONTEXT_MENU_ITEM_CLASS}
          onClick={() => runAction(() => handlers?.onBookmarkLocateFolder?.(menu.bookmarkId))}
        >
          <Icon name="FolderOpen" size={14} aria-hidden="true" className="shrink-0" />
          <span>定位所在文件夹</span>
        </button>
      ) : null}
      <button
        type="button"
        role="menuitem"
        data-bookmark-context-action="move"
        className={POPUP_CONTEXT_MENU_ITEM_CLASS}
        onClick={() => runAction(() => handlers?.onMenuAction?.(menu.bookmarkId, 'move', menu.triggerElement))}
      >
        <Icon name="Move" size={14} aria-hidden="true" className="shrink-0" />
        <span>移动到…</span>
      </button>
      <button
        type="button"
        role="menuitem"
        data-bookmark-context-action="edit"
        className={POPUP_CONTEXT_MENU_ITEM_CLASS}
        onClick={() => runAction(() => handlers?.onMenuAction?.(menu.bookmarkId, 'edit', menu.triggerElement))}
      >
        <Icon name="Pencil" size={14} aria-hidden="true" className="shrink-0" />
        <span>编辑</span>
      </button>
      <button
        type="button"
        role="menuitem"
        data-bookmark-context-action="copy-url"
        className={POPUP_CONTEXT_MENU_ITEM_CLASS}
        onClick={() => runAction(() => handlers?.onMenuAction?.(menu.bookmarkId, 'copy-url', menu.triggerElement))}
      >
        <Icon name="Copy" size={14} aria-hidden="true" className="shrink-0" />
        <span>复制链接</span>
      </button>
      {canShareQr ? (
        <button
          type="button"
          role="menuitem"
          data-bookmark-context-action="qr-code"
          className={POPUP_CONTEXT_MENU_ITEM_CLASS}
          onClick={() =>
            runAction(() =>
              onOpenQr?.({
                bookmarkId: menu.bookmarkId,
                title: menu.title || menu.url,
                url: menu.url,
                triggerElement: menu.triggerElement
              })
            )
          }
        >
          <Icon name="QrCode" size={14} aria-hidden="true" className="shrink-0" />
          <span>手机扫码</span>
        </button>
      ) : null}
      {canReadLater ? (
        <button
          type="button"
          role="menuitem"
          data-bookmark-context-action="read-later"
          className={POPUP_CONTEXT_MENU_ITEM_CLASS}
          onClick={() => runAction(() => handlers?.onMenuAction?.(menu.bookmarkId, 'read-later', menu.triggerElement))}
        >
          <Icon name="Clock" size={14} aria-hidden="true" className="shrink-0" />
          <span>加入稍后阅读</span>
        </button>
      ) : null}
      {canScheduleReminder ? (
        <button
          type="button"
          role="menuitem"
          data-bookmark-context-action="schedule-reminder"
          className={POPUP_CONTEXT_MENU_ITEM_CLASS}
          onClick={() =>
            runAction(() =>
              onOpenReminder?.({
                bookmarkId: menu.bookmarkId,
                title: menu.title,
                url: menu.url,
                triggerElement: menu.triggerElement
              })
            )
          }
        >
          <Icon name="Bell" size={14} aria-hidden="true" className="shrink-0" />
          <span>定时回看提醒</span>
        </button>
      ) : null}
      {hasSnapshot ? (
        <button
          type="button"
          role="menuitem"
          data-bookmark-context-action="read-snapshot"
          className={POPUP_CONTEXT_MENU_ITEM_CLASS}
          onClick={() =>
            runAction(() =>
              onOpenSnapshot?.({
                bookmarkId: menu.bookmarkId,
                title: menu.title,
                url: menu.url,
                highlightQuery: menu.highlightQuery,
                triggerElement: menu.triggerElement
              })
            )
          }
        >
          <Icon name="FileText" size={14} aria-hidden="true" className="shrink-0" />
          <span>阅读本地快照</span>
        </button>
      ) : null}
      <button
        type="button"
        role="menuitem"
        data-bookmark-context-action="copy-markdown"
        className={POPUP_CONTEXT_MENU_ITEM_CLASS}
        onClick={() => runAction(() => handlers?.onMenuAction?.(menu.bookmarkId, 'copy-markdown', menu.triggerElement))}
      >
        <Icon name="FileText" size={14} aria-hidden="true" className="shrink-0" />
        <span>复制为 Markdown</span>
      </button>
      <button
        type="button"
        role="menuitem"
        data-bookmark-context-action="select"
        className={POPUP_CONTEXT_MENU_ITEM_CLASS}
        onClick={() => runAction(() => handlers?.onBookmarkSelectFromContext?.(menu.bookmarkId))}
      >
        <Icon name="ListChecks" size={14} aria-hidden="true" className="shrink-0" />
        <span>{multiSelectActive ? (menu.selected ? '取消选中' : '选中此书签') : '多选此书签'}</span>
      </button>
      <div role="separator" className="my-1 h-px bg-ds-border-subtle" />
      <button
        type="button"
        role="menuitem"
        data-danger="true"
        data-bookmark-context-action="delete"
        className={POPUP_CONTEXT_MENU_DANGER_ITEM_CLASS}
        onClick={() => runAction(() => handlers?.onMenuAction?.(menu.bookmarkId, 'delete', menu.triggerElement))}
      >
        <Icon name="Trash2" size={14} aria-hidden="true" className="shrink-0" />
        <span>删除</span>
      </button>
    </MotionPanel>,
    document.body
  )
}


