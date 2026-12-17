import type { FolderRecord } from '../shared/types.js'
import { createMemoryCache, type MemoryCache } from '../shared/cache.js'
import type { BookmarkTagIndex } from '../shared/bookmark-tags.js'
import type {
  PopupContentViewModel,
  PopupModalErrorActionViewModel
} from './components/PopupViewModels.js'
import type { NaturalSearchPlan } from './natural-search.js'
import type { PopupSmartRecommendation } from './smart-folder-choices.js'
import type { PopupSearchIndexSnapshotState } from './search-index.js'
import type { PopupSearchBookmark, PopupSearchResult } from './search.js'

const SEARCH_CACHE_LIMIT = 40
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000

export type { PopupSmartRecommendation } from './smart-folder-choices.js'

export interface PopupAutoAnalyzeStatus {
  status: string
  bookmarkId: string
  title: string
  url: string
  folderPath: string
  confidence: number
  error: string
  detail: string
  attempts: number
  maxAttempts: number
  badgeVisible: boolean
  createdAt: number
  updatedAt: number
  expiresAt: number
}

export interface PopupState {
  isLoading: boolean
  loadError: string
  rawTreeRoot: chrome.bookmarks.BookmarkTreeNode | null
  bookmarksBarNode: chrome.bookmarks.BookmarkTreeNode | null
  allBookmarks: PopupSearchBookmark[]
  allFolders: FolderRecord[]
  bookmarkMap: Map<string, PopupSearchBookmark>
  bookmarkDuplicateKeyMap: Map<string, PopupSearchBookmark>
  folderMap: Map<string, FolderRecord>
  expandedFolders: Set<string>
  moveExpandedFolders: Set<string>
  searchQuery: string
  debouncedQuery: string
  selectedFolderFilterId: string | null
  bookmarkReorderMode: boolean
  bookmarkReorderFolderId: string
  bookmarkReorderOrderIds: string[]
  bookmarkReorderBusy: boolean
  bookmarkReorderAnnouncement: string
  selectionMode: boolean
  selectedBookmarkIds: Set<string>
  selectionAnchorBookmarkId: string
  batchActionBusy: boolean
  folderSortBusy: boolean
  viewNoticeMessage: string
  viewNoticeTimer: number | null
  searchResults: PopupSearchResult[]
  activeResultIndex: number
  keyboardPane: 'bookmarks' | 'folders'
  activeFolderKeyboardIndex: number
  folderFilterQuery: string
  folderFilterFocusRequestId: number
  folderFilterFocusSelect: boolean
  searchTimer: number | null
  searchRunId: number
  searchPending: boolean
  searchPreparationError: string
  searchMetadataPending: boolean
  searchCache: MemoryCache<string, PopupSearchResult[]>
  searchTagIndex: BookmarkTagIndex | null
  searchSnapshotState: PopupSearchIndexSnapshotState | null
  searchSnapshotFullTextReady: boolean
  searchSnapshotFullTextPending: boolean
  searchSnapshotFullTextRunId: number
  pinyinEnrichmentReady: boolean
  pinyinEnrichmentPending: boolean
  pinyinEnrichmentRunId: number
  naturalSearchEnabled: boolean
  sidepanelFolderCollapsed: boolean
  sidepanelFolderHeight: number | null
  naturalSearchAiConfigured: boolean
  naturalSearchAiConfigChecked: boolean
  naturalSearchSetupRequired: boolean
  aiProviderPromptOpen: boolean
  naturalSearchPending: boolean
  naturalSearchError: string
  naturalSearchPlan: NaturalSearchPlan | null
  naturalSearchAbortController: AbortController | null
  naturalSearchPlanCache: MemoryCache<string, NaturalSearchPlan>
  searchHighlightQuery: string
  filteredBookmarksCacheKey: string
  filteredBookmarksCache: PopupSearchBookmark[]
  contentRenderedViewModel: PopupContentViewModel | null
  hasPresentedContent: boolean
  searchChipsRenderSignature: string
  moveTargetBookmarkId: string | null
  moveTargetMode: 'bookmark' | 'batch' | 'folder'
  moveTargetFolderId: string | null
  moveTargetBookmarkIds: string[]
  moveSearchQuery: string
  moveCreateOpen: boolean
  moveCreateTitle: string
  moveCreateParentId: string
  moveCreateError: string
  moveCreateSaving: boolean
  folderDialogMode: 'create' | 'rename' | 'delete' | null
  folderDialogTargetId: string
  folderDeleteSnapshot: chrome.bookmarks.BookmarkTreeNode | null
  folderDialogInitialTargetId: string
  folderDialogInitialTitle: string
  folderDialogTitle: string
  folderDialogError: string
  folderDialogSaving: boolean
  folderDialogPickerOpen: boolean
  folderDialogSearchQuery: string
  editTargetBookmarkId: string | null
  editDraftBookmarkId: string
  editDraftBaseTitle: string
  editDraftBaseUrl: string
  editDraftBaseParentId: string
  editDraftTitle: string
  editDraftUrl: string
  editDraftParentId: string
  editMetadataLoaded: boolean
  editDraftBaseManualTags: string[]
  editDraftBaseNotes: string
  editDraftManualTags: string[]
  editDraftTagInput: string
  editDraftNotes: string
  editTagsDirty: boolean
  editNotesDirty: boolean
  editFolderPickerOpen: boolean
  editFolderSearchQuery: string
  editDraftDirty: boolean
  editDiscardArmed: boolean
  editDiscardTimer: number | null
  editSaving: boolean
  batchTagTargetBookmarkIds: string[]
  batchTagDraftTags: string[]
  batchTagInput: string
  batchTagError: string
  batchTagSaving: boolean
  pendingActionIds: Set<string>
  currentTab: chrome.tabs.Tab | null
  currentTabHydrated: boolean
  currentPageBookmarkId: string | null
  newTabPinnedIds: Set<string>
  smartStatus: string
  smartError: string
  smartStep: number
  smartProgressPercent: number
  smartSuggestedTitle: string
  smartSummary: string
  smartContentType: string
  smartTopics: string[]
  smartTags: string[]
  smartAliases: string[]
  smartConfidence: number
  smartModel: string
  smartExtraction: { status: string; source: string; warnings: string[] }
  smartRecommendations: PopupSmartRecommendation[]
  smartSelectedRecommendationId: string
  smartFolderPickerOpen: boolean
  smartFolderSearchQuery: string
  smartFolderDraftTitle: string
  smartFolderParentId: string
  smartFolderError: string
  smartSaving: boolean
  smartSaved: boolean
  smartRunId: number
  smartPermissionRequest: { origins?: string[] } | null
  autoAnalyzeStatus: PopupAutoAnalyzeStatus | null
  autoAnalyzeCollapsed: boolean
  modalError: string
  modalErrorAction: PopupModalErrorActionViewModel | null
}

export const state: PopupState = {
  isLoading: true,
  loadError: '',
  rawTreeRoot: null,
  bookmarksBarNode: null,
  allBookmarks: [],
  allFolders: [],
  bookmarkMap: new Map(),
  bookmarkDuplicateKeyMap: new Map(),
  folderMap: new Map(),
  expandedFolders: new Set(),
  moveExpandedFolders: new Set(),
  searchQuery: '',
  debouncedQuery: '',
  selectedFolderFilterId: null,
  bookmarkReorderMode: false,
  bookmarkReorderFolderId: '',
  bookmarkReorderOrderIds: [],
  bookmarkReorderBusy: false,
  bookmarkReorderAnnouncement: '',
  selectionMode: false,
  selectedBookmarkIds: new Set(),
  selectionAnchorBookmarkId: '',
  batchActionBusy: false,
  folderSortBusy: false,
  viewNoticeMessage: '',
  viewNoticeTimer: null,
  searchResults: [],
  activeResultIndex: -1,
  keyboardPane: 'bookmarks',
  activeFolderKeyboardIndex: -1,
  folderFilterQuery: '',
  folderFilterFocusRequestId: 0,
  folderFilterFocusSelect: false,
  searchTimer: null,
  searchRunId: 0,
  searchPending: false,
  searchPreparationError: '',
  searchMetadataPending: false,
  searchCache: createMemoryCache<string, PopupSearchResult[]>({
    maxEntries: SEARCH_CACHE_LIMIT,
    ttlMs: SEARCH_CACHE_TTL_MS,
    version: 'popup-search-v1'
  }),
  searchTagIndex: null,
  searchSnapshotState: null,
  searchSnapshotFullTextReady: false,
  searchSnapshotFullTextPending: false,
  searchSnapshotFullTextRunId: 0,
  pinyinEnrichmentReady: false,
  pinyinEnrichmentPending: false,
  pinyinEnrichmentRunId: 0,
  naturalSearchEnabled: false,
  sidepanelFolderCollapsed: false,
  sidepanelFolderHeight: null,
  naturalSearchAiConfigured: false,
  naturalSearchAiConfigChecked: false,
  naturalSearchSetupRequired: false,
  aiProviderPromptOpen: false,
  naturalSearchPending: false,
  naturalSearchError: '',
  naturalSearchPlan: null,
  naturalSearchAbortController: null,
  naturalSearchPlanCache: createMemoryCache<string, NaturalSearchPlan>({
    maxEntries: SEARCH_CACHE_LIMIT,
    ttlMs: SEARCH_CACHE_TTL_MS,
    version: 'popup-natural-search-plan-v1'
  }),
  searchHighlightQuery: '',
  filteredBookmarksCacheKey: '',
  filteredBookmarksCache: [],
  contentRenderedViewModel: null,
  hasPresentedContent: false,
  searchChipsRenderSignature: '',
  moveTargetBookmarkId: null,
  moveTargetMode: 'bookmark',
  moveTargetFolderId: null,
  moveTargetBookmarkIds: [],
  moveSearchQuery: '',
  moveCreateOpen: false,
  moveCreateTitle: '',
  moveCreateParentId: '',
  moveCreateError: '',
  moveCreateSaving: false,
  folderDialogMode: null,
  folderDialogTargetId: '',
  folderDeleteSnapshot: null,
  folderDialogInitialTargetId: '',
  folderDialogInitialTitle: '',
  folderDialogTitle: '',
  folderDialogError: '',
  folderDialogSaving: false,
  folderDialogPickerOpen: false,
  folderDialogSearchQuery: '',
  editTargetBookmarkId: null,
  editDraftBookmarkId: '',
  editDraftBaseTitle: '',
  editDraftBaseUrl: '',
  editDraftBaseParentId: '',
  editDraftTitle: '',
  editDraftUrl: '',
  editDraftParentId: '',
  editMetadataLoaded: false,
  editDraftBaseManualTags: [],
  editDraftBaseNotes: '',
  editDraftManualTags: [],
  editDraftTagInput: '',
  editDraftNotes: '',
  editTagsDirty: false,
  editNotesDirty: false,
  editFolderPickerOpen: false,
  editFolderSearchQuery: '',
  editDraftDirty: false,
  editDiscardArmed: false,
  editDiscardTimer: null,
  editSaving: false,
  batchTagTargetBookmarkIds: [],
  batchTagDraftTags: [],
  batchTagInput: '',
  batchTagError: '',
  batchTagSaving: false,
  pendingActionIds: new Set(),
  currentTab: null,
  currentTabHydrated: false,
  currentPageBookmarkId: null,
  newTabPinnedIds: new Set(),
  smartStatus: 'idle',
  smartError: '',
  smartStep: 0,
  smartProgressPercent: 0,
  smartSuggestedTitle: '',
  smartSummary: '',
  smartContentType: '',
  smartTopics: [],
  smartTags: [],
  smartAliases: [],
  smartConfidence: 0,
  smartModel: '',
  smartExtraction: { status: '', source: '', warnings: [] },
  smartRecommendations: [],
  smartSelectedRecommendationId: '',
  smartFolderPickerOpen: false,
  smartFolderSearchQuery: '',
  smartFolderDraftTitle: '',
  smartFolderParentId: '',
  smartFolderError: '',
  smartSaving: false,
  smartSaved: false,
  smartRunId: 0,
  smartPermissionRequest: null,
  autoAnalyzeStatus: null,
  autoAnalyzeCollapsed: true,
  modalError: '',
  modalErrorAction: null
}
