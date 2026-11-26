import type { PopupOpenTabInfo, PopupSearchRowPresentation } from '../popup-row-presentation'

export interface PopupEmptyActionViewModel {
  action: string
  label: string
  primary?: boolean
}

export interface PopupModalErrorActionViewModel {
  action: string
  activityId: string
  disabled?: boolean
  label: string
}

declare module '../popup-controller-store' {
  interface PopupModalsView {
    errorAction?: PopupModalErrorActionViewModel | null
  }
}

export type PopupEmptyStateViewModel =
  | { kind: 'none' }
  | { kind: 'message'; message: string }
  | { kind: 'natural-setup' }
  | {
      actions: PopupEmptyActionViewModel[]
      hint: string
      kind: 'search'
      title: string
    }

export interface PopupFolderTreeOptionViewModel {
  badges: Array<{ label: string; muted?: boolean }>
  disabled: boolean
  expanded: boolean
  hasChildren: boolean
  id: string
  mode: 'move' | 'smart' | 'edit' | 'folder-create'
  path: string
  rowCurrent: boolean
  selected: boolean
  title: string
  toggleLabel: string
  depth: number
}

export interface PopupFolderPickerState {
  empty: {
    action?: string
    actionLabel?: string
    detail?: string
    message?: string
    title?: string
  } | null
  mode: 'move' | 'smart' | 'edit' | 'folder-create'
  query: string
  treeOptions?: PopupFolderTreeOptionViewModel[]
}

export interface PopupActionMenuItemViewModel {
  action: string
  ariaLabel: string
  bookmarkId: string
  danger: boolean
  disabled: boolean
  label: string
  feedback?: import('../../shared/action-feedback').ActionFeedback
}

export interface PopupActionMenuViewModel {
  items: PopupActionMenuItemViewModel[]
}

export interface PopupContentBookmarkRowViewModel {
  active?: boolean
  bookmarkId: string
  depth: number
  displayUrl: string
  index: number
  kind: 'bookmark'
  menu: PopupActionMenuViewModel
  menuLabel: string
  notes?: string
  openCount?: number
  openTab?: PopupOpenTabInfo | null
  parentId: string
  path?: string
  selected?: boolean
  tags?: readonly string[]
  title: string
  url: string
}

export interface PopupContentFolderRowViewModel {
  active?: boolean
  canManage?: boolean
  /** Kept only as an ancestor of a match; the row itself does not match. */
  dimmed?: boolean
  keyboardActive?: boolean
  countLabel: string
  depth: number
  expanded: boolean
  folderId: string
  index: number
  kind: 'folder'
  root: boolean
  subtitle: string
  title: string
  toggleLabel: string
}

export interface PopupContentSearchResultViewModel {
  active: boolean
  bookmarkId: string
  depth: number
  displayUrl: string
  highlightQuery: string
  index: number
  kind: 'result'
  menu: PopupActionMenuViewModel
  menuLabel: string
  notes?: string
  openCount?: number
  openTab?: PopupOpenTabInfo | null
  parentId?: string
  path: string
  reasonLabel: string
  reasonTitle: string
  reasonTokens: string[]
  presentation: PopupSearchRowPresentation
  selected?: boolean
  tags?: readonly string[]
  title: string
  url: string
}

export type PopupContentRowViewModel =
  | PopupContentBookmarkRowViewModel
  | PopupContentFolderRowViewModel
  | PopupContentSearchResultViewModel

export type PopupContentMainRowViewModel =
  | PopupContentBookmarkRowViewModel
  | PopupContentSearchResultViewModel

export interface PopupBookmarkReorderViewModel {
  active: boolean
  announcement: string
  busy: boolean
  canEnter: boolean
  directCount: number
  folderId: string
  folderTitle: string
}

export interface PopupSelectionViewModel {
  active: boolean
  allSelected: boolean
  busy: boolean
  canEnter: boolean
  selectedCount: number
  totalCount: number
}

export interface PopupFolderManagementViewModel {
  canCreate: boolean
  canManage: boolean
  canSort: boolean
  directBookmarkCount: number
  folderId: string
  folderPath: string
  folderTitle: string
  isAllBookmarksScope?: boolean
  sortBusy: boolean
}

export interface PopupContentViewModel {
  activeResultIndex?: number
  activeFolderIndex?: number
  activeTagFilters?: readonly string[]
  emptyLabel?: string
  folderFilter?: {
    ariaLabel: string
    clearVisible: boolean
    focusRequestId: number
    focusSelect: boolean
    placeholder: string
    query: string
    resultCount: number
  }
  folderManagement?: PopupFolderManagementViewModel
  keyboardPane?: 'bookmarks' | 'folders'
  loading?: boolean
  mainState?: {
    kind: 'empty' | 'error' | 'loading' | 'natural-setup' | 'search-empty'
    actions?: Array<{ action: string; label: string; primary?: boolean }>
    label?: string
    title?: string
    state?: PopupEmptyStateViewModel
  }
  mainRows?: PopupContentMainRowViewModel[]
  meta?: string
  mode?: 'search' | 'tree'
  reorder?: PopupBookmarkReorderViewModel
  rows: PopupContentRowViewModel[]
  selection?: PopupSelectionViewModel
  sidebarRows?: PopupContentFolderRowViewModel[]
  sidepanelFolderCollapsed?: boolean
  sidepanelFolderHeight?: number | null
  title?: string
}

export interface PopupSmartPageViewModel {
  bookmarked: boolean
  canClassify: boolean
  canReadLater?: boolean
  classificationStatusTitle: string
  favicon: string
  matchedViaTrackingClean?: boolean
  pinLabel: string
  pinPending: boolean
  pinned: boolean
  readLaterPending?: boolean
  readLaterQueued?: boolean
  sameDomain?: string
  sameDomainActive?: boolean
  sameDomainCount?: number
  status: string
  statusTitle: string
  title: string
  fallbackIcon: string
}

export interface PopupSmartRecommendationViewModel {
  confidence: number
  id: string
  isNew: boolean
  selected: boolean
  title: string
  path: string
}

export interface PopupSmartClassifierViewModel {
  error: string
  loadingLabel: string
  loadingProgress: number
  loadingStep: number
  loadingStepCount: number
  page: PopupSmartPageViewModel | null
  permissionOrigins: string[]
  recommendations: PopupSmartRecommendationViewModel[]
  saved: boolean
  saving: boolean
  status: 'hidden' | 'idle' | 'page-loading' | 'loading' | 'results' | 'error' | 'permission'
  suggestedTitle: string
}
