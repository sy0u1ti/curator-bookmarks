import {
  createUiViewStoreSlice,
  useUiViewStoreSlice
} from '../shared/ui-view-store.js'
import type { RecommendedFolderItem } from '../shared/folder-recommendations.js'
import type { BookmarkUrlPlaceholder } from '../shared/parameterized-bookmark.js'
import {
  EMPTY_SEARCH_AUTOCOMPLETE_SOURCE,
  type SearchAutocompleteSource
} from '../shared/search-autocomplete.js'
import type {
  PopupContentViewModel,
  PopupFolderPickerState,
  PopupSmartClassifierViewModel
} from './components/PopupViewModels'
import type { PopupFolderSortMode } from './popup-folder-management'

export interface PopupAutoAnalyzeStatusView {
  id?: string
  subject?: string
  collapsed: boolean
  detail: string
  showHistory: boolean
  status: string | null
  title: string
}

export interface PopupAutoAnalyzeStatusActionDetail {
  action: string
}

export interface PopupSearchChipView {
  kind: string
  label: string
  removeQuery?: string
  value?: string
}

export interface PopupContentChangeDetail {
  preserveScroll: boolean
  navigation?: 'repeat'
  selectionOnly?: boolean
  direction?: -1 | 0 | 1
  state: PopupContentViewModel
}

export interface PopupContentActionDetail {
  action: string
  baseSelectedIds?: string[]
  bookmarkId?: string
  bookmarkIds?: string[]
  collapsed?: boolean
  height?: number | null
  emptyAction?: string
  exitOnEmpty?: boolean
  folderId?: string
  index?: number
  menuAction?: string
  repeat?: boolean
  returnFocusElement?: HTMLElement | null
  shiftKey?: boolean
  sortMode?: PopupFolderSortMode
  startBookmarkId?: string
  tabId?: number
  tagIndex?: import('../shared/bookmark-tags').BookmarkTagIndex
  targetSelected?: boolean
  value?: string
  windowId?: number
}

export interface PopupContentResultHoverDetail {
  index: number
}

export interface PopupSmartClassifierActionDetail {
  action: string
  currentPageAction?: string
  recommendationId?: string
  returnFocusElement?: HTMLElement | null
}

export interface PopupSmartClassifierTitleChangeDetail {
  title: string
}

export interface PopupFolderPickerActionDetail {
  action: 'select' | 'toggle'
  folderId: string
  mode: PopupFolderPickerState['mode']
}

export interface PopupChromeView {
  loadError: string
  search: {
    ariaLabel: string
    clearVisible: boolean
    fallback: boolean
    label: string
    notConfigured: boolean
    pending: boolean
    placeholder: string
    pressed: boolean
    query: string
    title: string
  }
  viewCaption: string
}

export interface PopupChromeActionDetail {
  action: string
  returnFocusElement?: HTMLElement | null
  value?: string
}

export interface PopupSearchFocusRequestDetail {
  select: boolean
}

export type PopupQuicklinkDisposition = 'foreground' | 'background' | 'current-tab'

export interface PopupQuicklinkView {
  bookmarkId: string
  disposition: PopupQuicklinkDisposition
  placeholders: BookmarkUrlPlaceholder[]
  returnFocusElement?: HTMLElement | null
  title: string
  url: string
  onCancel: () => void
  onSubmit: (expandedUrl: string, disposition: PopupQuicklinkDisposition) => void
}

export interface PopupModalsView {
  error?: string
  active: 'move' | 'smart-folder' | 'ai-provider' | 'edit' | 'folder' | 'batch-tag' | null
  aiProvider: {
    open: boolean
  }
  batchTag: {
    bookmarkCount: number
    error: string
    input: string
    libraryTags: string[]
    open: boolean
    saveDisabled: boolean
    saveLabel: string
    saving: boolean
    tags: string[]
  }
  edit: {
    cancelDisabled: boolean
    closeDisabled: boolean
    dirty: boolean
    folderPickerOpen: boolean
    folderQuery: string
    folderSearchDisabled: boolean
    manualTags: string[]
    metadataLoaded: boolean
    notes: string
    notesDisabled: boolean
    open: boolean
    path: string
    pathChanged: boolean
    saveDisabled: boolean
    saveLabel: string
    suggestedTags: string[]
    tagInput: string
    tagsDisabled: boolean
    title: string
    titleDisabled: boolean
    url: string
    urlDisabled: boolean
  }
  folder: {
    bookmarkCount: number
    error: string
    mode: 'create' | 'rename' | 'delete' | null
    open: boolean
    parentChanged: boolean
    parentPath: string
    parentPickerOpen: boolean
    parentQuery: string
    saving: boolean
    saveDisabled: boolean
    saveLabel: string
    subfolderCount: number
    targetPath: string
    targetTitle: string
    title: string
  }
  move: {
    busy: boolean
    cardLabel: string
    createError: string
    createOpen: boolean
    createParentId: string
    createParentPath: string
    createSaveDisabled: boolean
    createSaving: boolean
    createTitle: string
    heading: string
    mode: 'bookmark' | 'batch' | 'folder'
    open: boolean
    path: string
    query: string
    recommendations: RecommendedFolderItem[]
    title: string
  }
  open: boolean
  smartFolder: {
    open: boolean
    query: string
    title: string
    urlLabel: string
    selectedPath: string
    error: string
    saving: boolean
    saveDisabled: boolean
    saveLabel: string
  }
}

export interface PopupModalActionDetail {
  action: string
  value?: string
}

export interface PopupActivityActionDetail {
  action: string
  activityId: string
}

export const EMPTY_POPUP_AUTO_ANALYZE_STATUS: PopupAutoAnalyzeStatusView = {
  collapsed: true,
  detail: '',
  showHistory: false,
  status: null,
  title: ''
}

// Chrome localizes the bookmarks bar title, and the first frame renders before
// the tree loads. Start from the last loaded title so the caption, and the
// toolbar wrapping it decides in a narrow side panel, does not change on load.
const BOOKMARKS_BAR_TITLE_STORAGE_KEY = 'curatorPopupBookmarksBarTitle'
const storedBookmarksBarTitle = readStoredBookmarksBarTitle()

function readStoredBookmarksBarTitle(): string {
  try {
    return globalThis.localStorage?.getItem(BOOKMARKS_BAR_TITLE_STORAGE_KEY) || ''
  } catch {
    return ''
  }
}

export function getInitialBookmarksBarTitle(): string {
  return storedBookmarksBarTitle || '书签栏'
}

export function rememberBookmarksBarTitle(title: string): void {
  if (!title) {
    return
  }
  try {
    if (globalThis.localStorage?.getItem(BOOKMARKS_BAR_TITLE_STORAGE_KEY) !== title) {
      globalThis.localStorage?.setItem(BOOKMARKS_BAR_TITLE_STORAGE_KEY, title)
    }
  } catch {
    // Storage can be unavailable; the caption then starts from the default.
  }
}

export const EMPTY_POPUP_CHROME_VIEW: PopupChromeView = {
  loadError: '',
  search: {
    ariaLabel: '关键词搜索书签标题、网址、标签或高级语法',
    clearVisible: false,
    fallback: false,
    label: '语义',
    notConfigured: true,
    pending: false,
    placeholder: '关键词搜索',
    pressed: false,
    query: '',
    title: 'AI 语义搜索：需要先配置 AI 服务'
  },
  viewCaption: ''
}

export const EMPTY_POPUP_CONTENT_CHANGE_DETAIL: PopupContentChangeDetail = {
  preserveScroll: false,
  state: {
    loading: true,
    rows: [],
    title: '全部书签'
  }
}

export const EMPTY_POPUP_MODALS_VIEW: PopupModalsView = {
  active: null,
  aiProvider: { open: false },
  batchTag: {
    bookmarkCount: 0,
    error: '',
    input: '',
    libraryTags: [],
    open: false,
    saveDisabled: true,
    saveLabel: '添加标签',
    saving: false,
    tags: []
  },
  edit: {
    cancelDisabled: false,
    closeDisabled: false,
    dirty: false,
    folderPickerOpen: false,
    folderQuery: '',
    folderSearchDisabled: false,
    manualTags: [],
    metadataLoaded: false,
    notes: '',
    notesDisabled: false,
    open: false,
    path: '',
    pathChanged: false,
    saveDisabled: true,
    saveLabel: '未修改',
    suggestedTags: [],
    tagInput: '',
    tagsDisabled: false,
    title: '',
    titleDisabled: false,
    url: '',
    urlDisabled: false
  },
  folder: {
    bookmarkCount: 0,
    error: '',
    mode: null,
    open: false,
    parentChanged: false,
    parentPath: '',
    parentPickerOpen: false,
    parentQuery: '',
    saving: false,
    saveDisabled: true,
    saveLabel: '创建',
    subfolderCount: 0,
    targetPath: '',
    targetTitle: '',
    title: ''
  },
  move: {
    busy: false,
    cardLabel: '当前书签',
    createError: '',
    createOpen: false,
    createParentId: '',
    createParentPath: '',
    createSaveDisabled: true,
    createSaving: false,
    createTitle: '',
    heading: '移动书签',
    mode: 'bookmark',
    open: false,
    path: '',
    query: '',
    recommendations: [],
    title: ''
  },
  open: false,
  smartFolder: {
    open: false,
    query: '',
    title: '',
    urlLabel: '',
    selectedPath: '',
    error: '',
    saving: false,
    saveDisabled: true,
    saveLabel: '保存书签'
  }
}

export const EMPTY_POPUP_SMART_CLASSIFIER: PopupSmartClassifierViewModel = {
  error: '',
  loadingLabel: '',
  loadingProgress: 0,
  loadingStep: 1,
  loadingStepCount: 3,
  page: null,
  permissionOrigins: [],
  recommendations: [],
  saved: false,
  saving: false,
  status: 'idle',
  suggestedTitle: ''
}

export function getEmptyPopupFolderPickerState(mode: PopupFolderPickerState['mode']): PopupFolderPickerState {
  return {
    empty: null,
    mode,
    query: '',
    treeOptions: []
  }
}

interface PopupSearchFocusRequestState extends PopupSearchFocusRequestDetail {
  id: number
}

interface PopupViewStoreSnapshot {
  autoAnalyzeStatus: PopupAutoAnalyzeStatusView
  chrome: PopupChromeView
  content: PopupContentChangeDetail
  folderPickers: Record<PopupFolderPickerState['mode'], PopupFolderPickerState>
  modals: PopupModalsView
  openTabsPermissionGranted: boolean
  quicklink: PopupQuicklinkView | null
  searchAutocompleteSource: SearchAutocompleteSource
  searchChips: PopupSearchChipView[]
  searchFocusRequest: PopupSearchFocusRequestState
  smartClassifier: PopupSmartClassifierViewModel
}

interface PopupActionHandlers {
  autoAnalyzeStatus?: (detail: PopupAutoAnalyzeStatusActionDetail) => void
  chrome?: (detail: PopupChromeActionDetail) => void
  content?: (detail: PopupContentActionDetail) => void
  contentResultHover?: (detail: PopupContentResultHoverDetail) => void
  folderPicker?: (detail: PopupFolderPickerActionDetail) => void
  modal?: (detail: PopupModalActionDetail) => void
  smartClassifier?: (detail: PopupSmartClassifierActionDetail) => void
  smartClassifierTitleChange?: (detail: PopupSmartClassifierTitleChangeDetail) => void
  activity?: (detail: PopupActivityActionDetail) => void
}

const popupContentChangeListeners = new Set<(detail: PopupContentChangeDetail) => void>()
let popupActionHandlers: PopupActionHandlers = {}

function createInitialPopupViewStoreSnapshot(): PopupViewStoreSnapshot {
  return {
    autoAnalyzeStatus: { ...EMPTY_POPUP_AUTO_ANALYZE_STATUS },
    chrome: {
      ...EMPTY_POPUP_CHROME_VIEW,
      search: { ...EMPTY_POPUP_CHROME_VIEW.search }
    },
    content: {
      preserveScroll: EMPTY_POPUP_CONTENT_CHANGE_DETAIL.preserveScroll,
      state: { ...EMPTY_POPUP_CONTENT_CHANGE_DETAIL.state }
    },
    folderPickers: {
      edit: getEmptyPopupFolderPickerState('edit'),
      'folder-create': getEmptyPopupFolderPickerState('folder-create'),
      move: getEmptyPopupFolderPickerState('move'),
      smart: getEmptyPopupFolderPickerState('smart')
    },
    modals: {
      ...EMPTY_POPUP_MODALS_VIEW,
      aiProvider: { ...EMPTY_POPUP_MODALS_VIEW.aiProvider },
      edit: { ...EMPTY_POPUP_MODALS_VIEW.edit },
      folder: { ...EMPTY_POPUP_MODALS_VIEW.folder },
      move: { ...EMPTY_POPUP_MODALS_VIEW.move },
      smartFolder: { ...EMPTY_POPUP_MODALS_VIEW.smartFolder }
    },
    openTabsPermissionGranted: false,
    quicklink: null,
    searchAutocompleteSource: EMPTY_SEARCH_AUTOCOMPLETE_SOURCE,
    searchChips: [],
    searchFocusRequest: { id: 0, select: false },
    smartClassifier: {
      ...EMPTY_POPUP_SMART_CLASSIFIER,
      permissionOrigins: [],
      recommendations: []
    }
  }
}

const popupViewStore = createUiViewStoreSlice(
  'popup',
  'root',
  createInitialPopupViewStoreSnapshot()
)

function updatePopupViewStore(nextSnapshot: Partial<PopupViewStoreSnapshot>): void {
  popupViewStore.setState((snapshot) => ({
    ...snapshot,
    ...nextSnapshot
  }))
}

export function resetPopupViewStore(): void {
  const snapshot = createInitialPopupViewStoreSnapshot()
  popupViewStore.setState(snapshot)
  popupContentChangeListeners.forEach((listener) => listener(snapshot.content))
}

export function getPopupSmartClassifierSnapshot(): PopupSmartClassifierViewModel {
  return popupViewStore.getState().smartClassifier
}

export function getPopupContentSnapshot(): PopupContentChangeDetail {
  return popupViewStore.getState().content
}

export function subscribePopupContentChange(listener: (detail: PopupContentChangeDetail) => void): () => void {
  popupContentChangeListeners.add(listener)
  listener(popupViewStore.getState().content)
  return () => popupContentChangeListeners.delete(listener)
}

export function registerPopupActionHandlers(handlers: PopupActionHandlers): () => void {
  popupActionHandlers = { ...popupActionHandlers, ...handlers }
  return () => {
    for (const key of Object.keys(handlers) as Array<keyof PopupActionHandlers>) {
      if (popupActionHandlers[key] === handlers[key]) {
        delete popupActionHandlers[key]
      }
    }
  }
}

export function usePopupAutoAnalyzeStatusView(): PopupAutoAnalyzeStatusView {
  return useUiViewStoreSlice(popupViewStore, (snapshot) => snapshot.autoAnalyzeStatus)
}

export function usePopupChromeView(): PopupChromeView {
  return useUiViewStoreSlice(popupViewStore, (snapshot) => snapshot.chrome)
}

export function usePopupFolderPickerState(mode: PopupFolderPickerState['mode']): PopupFolderPickerState {
  return useUiViewStoreSlice(popupViewStore, (snapshot) => snapshot.folderPickers[mode])
}

export function usePopupModalsView(): PopupModalsView {
  return useUiViewStoreSlice(popupViewStore, (snapshot) => snapshot.modals)
}

export function getPopupQuicklinkView(): PopupQuicklinkView | null {
  return popupViewStore.getState().quicklink
}

export function usePopupQuicklinkView(): PopupQuicklinkView | null {
  return useUiViewStoreSlice(popupViewStore, (snapshot) => snapshot.quicklink)
}

export function usePopupSearchAutocompleteSource(): SearchAutocompleteSource {
  return useUiViewStoreSlice(popupViewStore, (snapshot) => snapshot.searchAutocompleteSource)
}

export function dispatchPopupSearchAutocompleteSource(source: SearchAutocompleteSource): void {
  updatePopupViewStore({ searchAutocompleteSource: source })
}

export function dispatchPopupQuicklinkView(quicklink: PopupQuicklinkView | null): void {
  updatePopupViewStore({ quicklink })
}

export function usePopupOpenTabsPermissionGranted(): boolean {
  return useUiViewStoreSlice(popupViewStore, (snapshot) => snapshot.openTabsPermissionGranted)
}

export function usePopupSearchChips(): PopupSearchChipView[] {
  return useUiViewStoreSlice(popupViewStore, (snapshot) => snapshot.searchChips)
}

export function usePopupSearchFocusRequest(): PopupSearchFocusRequestState {
  return useUiViewStoreSlice(popupViewStore, (snapshot) => snapshot.searchFocusRequest)
}

export function usePopupSmartClassifierView(): PopupSmartClassifierViewModel {
  return useUiViewStoreSlice(popupViewStore, (snapshot) => snapshot.smartClassifier)
}

export function dispatchPopupAutoAnalyzeStatusChange(state: PopupAutoAnalyzeStatusView): void {
  updatePopupViewStore({ autoAnalyzeStatus: { ...state } })
}

export function dispatchPopupAutoAnalyzeStatusAction(action: string): void {
  popupActionHandlers.autoAnalyzeStatus?.({ action })
}

export function dispatchPopupOpenTabsPermissionChange(granted: boolean): void {
  if (popupViewStore.getState().openTabsPermissionGranted === granted) {
    return
  }
  updatePopupViewStore({ openTabsPermissionGranted: granted })
}

export function dispatchPopupSearchChipsChange(chips: PopupSearchChipView[]): void {
  updatePopupViewStore({ searchChips: chips.map((chip) => ({ ...chip })) })
}

export function dispatchPopupContentChange(
  state: PopupContentViewModel,
  options: { preserveScroll?: boolean; navigation?: 'repeat'; selectionOnly?: boolean; direction?: -1 | 0 | 1 } = {}
): void {
  const detail: PopupContentChangeDetail = {
    preserveScroll: Boolean(options.preserveScroll),
    ...(options.navigation ? { navigation: options.navigation } : {}),
    ...(options.selectionOnly ? { selectionOnly: true, direction: options.direction || 0 } : {}),
    state: { ...state }
  }
  updatePopupViewStore({ content: detail })
  popupContentChangeListeners.forEach((listener) => listener(detail))
}

export function dispatchPopupContentAction(detail: PopupContentActionDetail): void {
  popupActionHandlers.content?.({ ...detail })
}

export function dispatchPopupContentResultHover(index: number): void {
  popupActionHandlers.contentResultHover?.({ index })
}

export function dispatchPopupSmartClassifierChange(state: PopupSmartClassifierViewModel): void {
  updatePopupViewStore({ smartClassifier: { ...state } })
}

export function dispatchPopupSmartClassifierAction(detail: PopupSmartClassifierActionDetail): void {
  popupActionHandlers.smartClassifier?.({ ...detail })
}

export function dispatchPopupSmartClassifierTitleChange(title: string): void {
  popupActionHandlers.smartClassifierTitleChange?.({ title })
}

export function dispatchPopupFolderPickerChange(
  mode: PopupFolderPickerState['mode'],
  state: PopupFolderPickerState
): void {
  const current = popupViewStore.getState().folderPickers[mode]
  if (current.treeOptions === state.treeOptions && current.query === state.query && current.empty === state.empty) {
    return
  }
  updatePopupViewStore({
    folderPickers: {
      ...popupViewStore.getState().folderPickers,
      [mode]: { ...state }
    }
  })
}

export function dispatchPopupFolderPickerAction(detail: PopupFolderPickerActionDetail): void {
  popupActionHandlers.folderPicker?.({ ...detail })
}

export function dispatchPopupChromeChange(state: PopupChromeView): void {
  updatePopupViewStore({ chrome: { ...state, search: { ...state.search } } })
}

export function dispatchPopupChromeAction(
  action: string,
  value?: string,
  returnFocusElement?: HTMLElement | null
): void {
  popupActionHandlers.chrome?.({ action, value, returnFocusElement })
}

export function dispatchPopupSearchFocusRequest(select = false): void {
  const currentRequest = popupViewStore.getState().searchFocusRequest
  updatePopupViewStore({
    searchFocusRequest: {
      id: currentRequest.id + 1,
      select
    }
  })
}

export function dispatchPopupModalsChange(state: PopupModalsView): void {
  updatePopupViewStore({ modals: { ...state } })
}

export function dispatchPopupModalAction(action: string, value?: string): void {
  popupActionHandlers.modal?.({ action, value })
}

export function dispatchPopupActivityAction(activityId: string, action: string): void {
  popupActionHandlers.activity?.({ action, activityId })
}
