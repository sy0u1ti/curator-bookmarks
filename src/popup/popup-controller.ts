import { useEffect } from 'react'
import { highlightRestoredItem } from '../ui/motion/restore-highlight.js'
import { actionFeedback, type ActionFeedback } from '../shared/action-feedback.js'
import {
  closeTransientPopup,
  isOptionsSurface,
  isSidePanelSurface,
  type BookmarkManagerTarget
} from '../shared/extension-surfaces.js'
import { getPopupSearchResultId, isPopupKeyboardHelpOpen, publishPopupSearchAccessibility, setPopupKeyboardHelpOpen } from './popup-workspace-state.js'
import { isPopupSyncOpen } from './popup-sync-state.js'
import { isPopupInboxOpen, setPopupInboxOpen } from './popup-inbox-state.js'
import { isPopupOpenTabsOpen, setPopupOpenTabsOpen } from './popup-open-tabs-state.js'
import {
  isPopupReadLaterOpen,
  restorePopupReadLaterFocus,
  setPopupReadLaterOpen
} from './popup-read-later-state.js'
import {
  closePopupQuickTag,
  isPopupQuickTagOpen,
  openPopupQuickTag,
  resetPopupQuickTagState,
  syncPopupQuickTagIndex
} from './popup-quick-tag-state.js'
import {
  collectTagInputCandidates,
  toggleTagSearchFilterQuery
} from '../shared/quick-tag-picker.js'
import {
  BOOKMARK_ROUTING_RULES_STORAGE_KEY,
  loadBookmarkRoutingRules,
  normalizeBookmarkRoutingRules,
  type BookmarkRoutingRule
} from '../shared/domain-rules.js'
import {
  collectWritableFoldersFromTree,
  computeRecommendedFolders,
  loadRecentTargetFolderIds,
  normalizeRecentTargetFolderIds,
  recordRecentTargetFolder,
  type RecommendedFolderItem
} from '../shared/folder-recommendations.js'
import { publishPopupLiveBookmarksSnapshot, resetPopupLiveBookmarksSnapshot } from './popup-live-bookmarks-store.js'
import { isPopupBookmarkQrOpen } from './popup-qr-store.js'
import {
  clearPopupAiContextPackPayload,
  closePopupAiContextPack,
  isPopupAiContextPackOpen,
  openPopupAiContextPack,
  restorePopupAiContextPackFocus
} from './popup-ai-context-store.js'
import {
  AUTO_ANALYZE_STATUS_ACTIVE_EXPIRE_MS,
  AUTO_ANALYZE_STATUS_FINAL_EXPIRE_MS,
  BOOKMARKS_BAR_ID,
  POPUP_COMMAND_INTENT_TTL_MS,
  ROOT_ID,
  STORAGE_KEYS
} from '../shared/constants.js'
import {
  extractBookmarkData,
  findBookmarksBar,
  findNodeById
} from '../shared/bookmark-tree.js'
import {
  formatBookmarkPath,
  formatFolderPath
} from '../shared/bookmark-path.js'
import {
  displayUrl,
  extractDomain,
  normalizeText
} from '../shared/text.js'
import { normalizeBookmarkSaveUrl } from '../shared/bookmark-save-url.js'
import {
  checkBookmarkRevision,
  createBookmark,
  createTab,
  getBookmarkById,
  getBookmarkTree,
  getFolderForSortUndo,
  getFreshBookmarkSubtree,
  getFreshBookmarkTree,
  moveBookmark,
  removeBookmark,
  updateBookmark
} from '../shared/bookmarks-api.js'
import { getLocalStorage, removeLocalStorage, setLocalStorage, withLocalStorageTransaction } from '../shared/storage.js'
import {
  formatBookmarkUrlSyncWarning,
  rollbackBookmarkUrlSync,
  syncBookmarkUrlChanges,
  type BookmarkUrlSyncRollback
} from '../shared/bookmark-url-sync.js'
import { requestBookmarkSave } from '../shared/messages.js'
import {
  READ_LATER_STORAGE_KEY,
  enqueueReadLaterItem,
  mutateReadLaterState,
  normalizeReadLaterState,
  normalizeReadLaterUrl,
  removeReadLaterItem,
  type ReadLaterItem
} from '../shared/read-later.js'
import {
  buildCanonicalBookmarkDuplicateKeyMap,
  countSameDomainBookmarks,
  findActiveReadLaterMatch,
  findCurrentPageBookmarkMatch,
  isSiteFilterActiveInQuery,
  resolveCleanHttpUrl,
  toggleSiteDomainFilterQuery
} from './current-page-context.js'
import {
  addManualTagsToBookmarksDetailed,
  collectBookmarkLibraryTags,
  getEffectiveBookmarkTags,
  loadBookmarkTagIndex,
  loadBookmarkTagIndexReadOnly,
  checkManualMetadataRevision,
  normalizeBookmarkNotes,
  normalizeBookmarkTags,
  restoreManualTagsSnapshot,
  setBookmarkManualMetadata,
  type BookmarkTagIndex,
  type BookmarkTagMutationUndoEntry
} from '../shared/bookmark-tags.js'
import {
  buildBookmarkCatalogSnapshot,
  type BookmarkCatalogSnapshot
} from '../shared/bookmark-catalog.js'
import {
  collectFolderBookmarkEntries,
  formatBookmarkAsMarkdown,
  formatBookmarksAsMarkdownList
} from '../shared/bookmark-markdown.js'
import {
  openBookmarksInChromeTabGroup,
  restoreTabSessionFolderInChrome,
  saveCurrentWindowTabsToChromeFolder
} from '../shared/tab-session-bookmarks.js'
import {
  MAX_POPUP_SEARCH_RESULTS,
  applyBookmarkActivityFrecency,
  deferSearchAccelerationWarmup,
  POPUP_SEARCH_ASYNC_THRESHOLD,
  getQueryTerms,
  normalizeQuery,
  searchBookmarks,
  searchBookmarksCooperatively,
  searchBookmarksFirstBatch,
  type PopupSearchBookmark,
  type PopupSearchResult
} from './search.js'
import { BOOKMARK_REMINDERS_STORAGE_KEY } from '../shared/bookmark-reminders.js'
import type { NewTabActivityRepositoryRecord } from '../shared/repositories/activity-repository.js'
import { parseSearchQuery, removeSearchChipFromQuery, type ParsedSearchQuery } from '../shared/search-query.js'
import { findSearchRecovery, SEARCH_RECOVERY_DELAY_MS, type SearchRecovery } from '../shared/search-recovery.js'
import { buildSearchAutocompleteSource } from '../shared/search-autocomplete.js'
import {
  loadBookmarkSearchStatusSets,
  queryUsesStatusSetsFilter,
  type BookmarkSearchStatusSets
} from '../shared/search-status-sets.js'
import {
  buildSelectedGroupTitle,
  enqueueSelectedBookmarksToReadLater,
  executeSelectedBookmarksGroupOpen
} from './popup-batch-open.js'
import {
  parseParameterizedBookmarkUrl,
  resolveFastPathQuicklinkMatch,
  type FastPathQuicklinkMatch,
  type ParameterizedBookmarkTemplate
} from '../shared/parameterized-bookmark.js'
import { searchDateBucket } from '../shared/search/date.js'
import { yieldSearchTask } from '../shared/search/scheduler.js'
import {
  buildPopupSearchRowPresentation,
  matchBookmarkOpenTab
} from './popup-row-presentation.js'
import { createOpenTabsTracker } from './open-tabs-permission.js'
import {
  DEFAULT_NEW_TAB_WORKSPACE_ID,
  getActiveNewTabWorkspace,
  normalizeNewTabWorkspaceSettings,
  toggleNewTabWorkspacePin
} from '../shared/newtab-workspace-settings.js'
import type { NaturalSearchPlan } from './natural-search.js'
import {
  buildLightPopupSearchIndex,
  buildLightPopupSearchIndexFromCatalog,
  enrichLightPopupSearchIndexWithPinyin,
  enrichExistingPopupSearchIndexWithSnapshotFullTextFromCatalog,
  loadPopupSearchIndexSnapshotState,
  patchLightPopupSearchIndexFromCatalog,
  shouldWarmPopupSnapshotFullText,
  type PopupSearchIndexSnapshotState
} from './search-index.js'
import { requiresPinyinTokens } from '../shared/search/pinyin-query.js'
import type { FolderRecord } from '../shared/types.js'
import { state, type PopupAutoAnalyzeStatus, type PopupSmartRecommendation } from './state.js'
import { bindBookmarkReload, hasBookmarkReload } from './popup-reload.js'
import { sendInboxUndoMove } from '../shared/inbox-client.js'
import { InboxUndoUnavailableError } from '../shared/inbox.js'
import { popupActivities } from './popup-activity-store.js'
import type { PopupActivity } from './popup-activity.js'
import {
  type PopupActionMenuViewModel,
  type PopupContentBookmarkRowViewModel,
  type PopupContentFolderRowViewModel,
  type PopupContentMainRowViewModel,
  type PopupContentRowViewModel,
  type PopupContentSearchResultViewModel,
  type PopupContentViewModel,
  type PopupEmptyActionViewModel,
  type PopupEmptyStateViewModel,
  type PopupFolderPickerState,
  type PopupFolderTreeOptionViewModel,
  type PopupModalErrorActionViewModel,
  type PopupSmartClassifierViewModel
} from './components/PopupViewModels.js'
import {
  dispatchPopupAutoAnalyzeStatusChange,
  dispatchPopupChromeChange,
  dispatchPopupQuicklinkView,
  dispatchPopupSearchFocusRequest,
  getPopupQuicklinkView,
  type PopupQuicklinkDisposition,
  dispatchPopupContentChange,
  getPopupContentSnapshot,
  getPopupModalsSnapshot,
  dispatchPopupFolderPickerChange,
  dispatchPopupModalsChange,
  dispatchPopupSearchAutocompleteSource,
  dispatchPopupSearchChipsChange,
  dispatchPopupSmartClassifierChange,
  registerPopupActionHandlers,
  rememberBookmarksBarTitle,
  resetPopupViewStore,
  type PopupAutoAnalyzeStatusActionDetail,
  type PopupAutoAnalyzeStatusView,
  type PopupChromeActionDetail,
  type PopupChromeView,
  type PopupContentActionDetail,
  type PopupFolderPickerActionDetail,
  type PopupModalActionDetail,
  type PopupModalsView,
  type PopupSearchChipView,
  type PopupSmartClassifierActionDetail,
  type PopupSmartClassifierTitleChangeDetail,
  type PopupActivityActionDetail
} from './popup-controller-store.js'
import { getPopupSmartClassifierRenderStatus } from './popup-smart-classifier-status.js'
import {
  getPopupCurrentPagePolicy,
  isPopupSmartClassifiableUrl,
  isPopupWebPageUrl
} from './popup-page-policy.js'
import {
  hydratePopupBaseData,
  hydratePopupDeferredEnhancements,
  waitForPopupShellPaint
} from './popup-hydration.js'
import { registerPopupBrowserEventActions } from './popup-browser-events-store.js'
import { getPopupSearchFocusPlan } from './popup-search-focus.js'
import { clampSidepanelFolderHeight, normalizePopupPreferences } from '../shared/popup-preferences.js'
import { readSidepanelFolderLayoutCache } from './sidepanel-folder-layout-cache.js'
import {
  collectFolderFilterVisibility,
  folderFilterMatchesTarget,
  folderFilterUsesPinyin,
  normalizeFolderFilterQuery,
  POPUP_FOLDER_FILTER_INPUT_ID,
  type PopupFolderFilterVisibility,
  type PopupFolderFilterTokens
} from './popup-folder-filter.js'
import {
  createPopupNavigationBatch,
  getBookmarkPaneKeyboardIndex,
  getFolderPaneKeyboardIndex,
  resolveOptionsDocumentKeydownScope,
  shouldBlurMainSearchForNavigation,
  shouldDelegatePopupDocumentNavigation,
  shouldFocusFolderFilterFromMainSearch,
  type OptionsDocumentKeyboardTargetInfo,
  type OptionsDocumentKeydownScope,
  type PopupKeyboardTargetInfo
} from './popup-keyboard-navigation.js'
import {
  getPopupEditBookmarkDraftState,
  getPopupEditBookmarkSavePlan,
  syncPopupEditBookmarkDraft
} from './edit-bookmark-draft.js'
import {
  getPopupBookmarkMoveDestinationIndex,
  reorderPopupBookmarkIds
} from './popup-bookmark-reorder.js'
import {
  collectFolderDescendantIds,
  computeMultiSelectToggle,
  computeSortedDirectBookmarkIds,
  countFolderSubtreeContents,
  getPopupFolderSortOption,
  isProtectedBookmarkFolder,
  planDirectBookmarkSortMoves,
  pruneSelectionToVisibleIds,
  validateFolderTitle,
  type PopupBookmarkSelection,
  type PopupFolderSortMode
} from './popup-folder-management.js'
import type { DeletedFolderBlueprint } from '../shared/recycle-bin.js'
import {
  getPopupPrebootSearchAdoptionQuery,
  readPopupPrebootSearchSnapshot
} from './popup-preboot-input.js'
import { mark as perfMark, measure as perfMeasure } from '../shared/perf.js'
import { writeClipboardText } from '../shared/clipboard.js'
import { runIdle } from '../shared/idle.js'
import { createPopupContentRowCache } from './popup-content-row-cache.js'
import { consumePopupActiveTab, consumePopupBookmarkTree } from './popup-startup-data.js'
import {
  SMART_LOADING_PROGRESS_COMPLETE_MS,
  SMART_LOADING_PROGRESS_FINISH_MS,
  SMART_LOADING_PROGRESS_SETTLE_HOLD_MS,
  SMART_LOADING_PROGRESS_TICK_MS,
  SMART_LOADING_STEP_COUNT,
  getSmartCheckpointProgress,
  getSmartDisplayProgress,
  getSmartEasedProgress,
  getSmartFinishProgress,
  getSmartProgressTarget,
  normalizeSmartLoadingStep
} from './smart-loading-progress.js'
import { cleanSmartText } from '../shared/ai-text.js'
import { normalizeSmartConfidence, normalizeSmartError } from './smart-text.js'
const NATURAL_SEARCH_DEBOUNCE_MS = 520
const VIEW_NOTICE_MS = 1800
const KEYBOARD_NAVIGATION_SETTLE_MS = 120
const POPUP_PINYIN_BATCH_SIZE = 250
const POPUP_DEFAULT_WORKSPACE_STORAGE = {
  activeWorkspaceId: DEFAULT_NEW_TAB_WORKSPACE_ID,
  workspaces: []
}
let popupDialogReturnFocusElement: HTMLElement | null = null
let popupDialogReturnFocusBookmarkId: string | null = null
let naturalSearchModulePromise: Promise<typeof import('./natural-search.js')> | null = null
let naturalSearchAiModulePromise: Promise<typeof import('./natural-search-ai.js')> | null = null
let aiSettingsModulePromise: Promise<typeof import('../options/sections/ai-settings.js')> | null = null
let smartClassifierModulePromise: Promise<typeof import('./smart-classifier.js')> | null = null
let recycleBinModulePromise: Promise<typeof import('../shared/recycle-bin.js')> | null = null
let activityRepositoryModulePromise: Promise<typeof import('../shared/repositories/activity-repository.js')> | null = null
let smartProgressTimer: number | null = null
let smartClassificationAbortController: AbortController | null = null
// 缓动的锚点：最近一次"真实进度"的数值与发生时刻，节拍器据此按经过时间推算显示值。
let smartProgressBase = 0
let smartProgressBaseAtMs = 0
let smartProgressFinishFrame: number | null = null
let popupRefreshRunId = 0
let popupSessionId = 0
let popupPreferencesVersion = 0
let popupAiConfigVersion = 0
let popupPinnedVersion = 0
let popupAutoAnalyzeStatusVersion = 0
let smartSaveVersion = 0
let currentTabHydrationPromise: Promise<void> | null = null
let currentTabHydrationRunId = 0
let popupMetadataRefreshTimer: ReturnType<typeof setTimeout> | undefined
let popupBookmarkCatalog: BookmarkCatalogSnapshot | null = null
let popupFolderBookmarkCounts = new Map<string, number>()
let unregisterPopupActionHandlers: (() => void) | null = null
let unregisterPopupBrowserEventActions: (() => void) | null = null
let queuedActiveResultIndex: number | null = null
let queuedActiveResultRepeat = false
let selectedSearchBookmarkId: string | null = null
let queuedActiveFolderIndex: number | null = null
let queuedActiveFolderRepeat = false
type BookmarkOpenDisposition = 'new-tab' | 'background' | 'current-tab'
let pendingSearchActivation: { query: string; folderId: string | null; bookmarkId: string | null; disposition: BookmarkOpenDisposition } | null = null
const resultNavigationBatch = createPopupNavigationBatch(flushQueuedActiveResultIndex)
const folderNavigationBatch = createPopupNavigationBatch(flushQueuedActiveFolderIndex)
let keyboardNavigationSettleTimer = 0
let popupActionStateVersion = 0
let popupSelectionVersion = 0
let popupReadLaterItems: ReadLaterItem[] = []
let popupReadLaterVersion = 0
let popupReadLaterPending = false
let popupCanonicalDuplicateKeyMap: Map<string, any> = new Map()
let currentPageMatchedViaTrackingClean = false
let editMetadataRequestId = 0
let openTabSearchRead: Promise<void> | null = null
let openTabSearchReady = false
let popupOpenTabsVersion = 0
const openTabsTracker = createOpenTabsTracker({
  onOpenTabsChange: () => {
    if (!openTabSearchReady) return
    popupOpenTabsVersion += 1
    if (state.debouncedQuery && (queryUsesOpenTabFilter(parseSearchQuery(state.debouncedQuery)) || queryUsesOpenTabFilter(state.naturalSearchPlan?.query))) {
      state.searchCache.clear()
      runSearch()
      render()
    }
  }
})

type CreatedMoveFolder = Pick<chrome.bookmarks.BookmarkTreeNode, 'id' | 'title' | 'parentId'>

type PopupUndoPayload =
  | { kind: 'folder-delete'; blueprint: DeletedFolderBlueprint }
  | {
      kind: 'folder-move'
      folderId: string
      folderTitle: string
      previousParentId: string
      destinationId: string
      previousIndex: number
      createdFolder?: CreatedMoveFolder
    }
  | { kind: 'folder-rename'; folderId: string; previousTitle: string; nextTitle: string }
  | {
      kind: 'bookmark-edit'
      bookmarkId: string
      previousTitle: string
      previousUrl: string
      previousParentId: string
      previousIndex: number
      previousManualTags: string[]
      previousNotes: string
      saved: { title?: string; url?: string; parentId?: string; manualTags?: string[]; notes?: string }
      titleChanged: boolean
      urlChanged: boolean
      parentChanged: boolean
      manualTagsChanged: boolean
      notesChanged: boolean
      urlSyncRollback?: BookmarkUrlSyncRollback
    }
  | { kind: 'batch-delete'; recycleIds: string[] }
  | {
      kind: 'batch-move'
      destinationId: string
      entries: Array<{ bookmarkId: string; parentId: string; index: number }>
      createdFolder?: CreatedMoveFolder
    }
  | {
      kind: 'batch-tag'
      entries: BookmarkTagMutationUndoEntry[]
      updatedCount: number
    }
  | { kind: 'folder-sort'; folderId: string; folderTitle: string; previousIds: string[]; sortedIds: string[] }

const popupUndoPayloads = new Map<string, PopupUndoPayload>()
const MAX_POPUP_UNDO_PAYLOADS = 12
const popupCopyFeedback = new Map<string, ActionFeedback>()
const treeBookmarkRowsCache = createPopupContentRowCache<PopupContentBookmarkRowViewModel>('active')
interface BookmarkRowMemo {
  row: PopupContentBookmarkRowViewModel
  depth: number
  active: boolean
  index: number
  selected: boolean
  actionStateVersion: number
  id: unknown
  title: unknown
  url: unknown
  displayUrl: unknown
  path: unknown
  parentId: unknown
  notes: string
  tags: readonly string[]
  tagIndex: BookmarkTagIndex | null
  openCount: number
  labelTitle: unknown
  labelDisplayUrl: unknown
}
// Tree rows are rebuilt after catalog enhancements and folder switches. A
// bookmark keeps its row object while everything the row shows is unchanged,
// so large folders skip rebuilding menus and view-model comparisons stay shallow.
const bookmarkRowMemos = new WeakMap<object, BookmarkRowMemo>()
const FORMATTED_BOOKMARK_PATH_CACHE_LIMIT = 2048
const formattedBookmarkPathCache = new Map<string, string>()
const searchResultRowsCache = createPopupContentRowCache<PopupContentSearchResultViewModel>('active')
const sidebarFolderRowsCache = createPopupContentRowCache<PopupContentFolderRowViewModel>('keyboardActive')
let editFolderPickerCache: { dependencies: unknown[]; value: PopupFolderPickerState } | null = null
// Folder names change rarely; tokenizing each one once keeps every keystroke in
// the small filter input free of pinyin work.
const folderFilterPinyinCache = new Map<string, PopupFolderFilterTokens | null>()
const FOLDER_FILTER_PINYIN_CACHE_LIMIT = 4000
let folderFilterPinyinGeneration = 0
let folderFilterPinyinPromise: Promise<void> | null = null
let folderFilterPinyinModule: typeof import('../shared/search/pinyin.js') | null = null
let folderFilterVisibilityDependencies: readonly unknown[] | null = null
let folderFilterVisibility: (PopupFolderFilterVisibility & { query: string }) | null = null
// Where the folder highlight lived before filtering started, so clearing the
// query does not strand the user in the folder pane.
let folderFilterRestorePane: 'bookmarks' | 'folders' | null = null
let folderFilterRestoreIndex = -1
interface PopupRefreshBaseData {
  refreshRunId: number
  rootNode: chrome.bookmarks.BookmarkTreeNode | null
  bookmarksBarNode: chrome.bookmarks.BookmarkTreeNode | null
  catalog: BookmarkCatalogSnapshot
  indexedBookmarks: ReturnType<typeof buildLightPopupSearchIndex>
  initialTab?: chrome.tabs.Tab | null
  initialTabHydrated?: boolean
  initialPinnedStorage?: Record<string, unknown> | null
}
interface PopupRefreshDeferredData {
  tagIndex: Awaited<ReturnType<typeof loadBookmarkTagIndex>> | null
  snapshotState: Awaited<ReturnType<typeof loadPopupSearchIndexSnapshotState>>
  activityRecords: Record<string, NewTabActivityRepositoryRecord> | null
}
function abortNaturalSearchRequest() {
  state.naturalSearchAbortController?.abort()
  state.naturalSearchAbortController = null
}
function abortSmartClassificationRequest() {
  smartClassificationAbortController?.abort()
  smartClassificationAbortController = null
}
function loadNaturalSearchModule(): Promise<typeof import('./natural-search.js')> {
  naturalSearchModulePromise ||= import('./natural-search.js')
  return naturalSearchModulePromise
}
function loadNaturalSearchAiModule(): Promise<typeof import('./natural-search-ai.js')> {
  naturalSearchAiModulePromise ||= import('./natural-search-ai.js')
  return naturalSearchAiModulePromise
}
function loadAiSettingsModule(): Promise<typeof import('../options/sections/ai-settings.js')> {
  aiSettingsModulePromise ||= import('../options/sections/ai-settings.js')
  return aiSettingsModulePromise
}
function loadSmartClassifierModule(): Promise<typeof import('./smart-classifier.js')> {
  smartClassifierModulePromise ||= import('./smart-classifier.js')
  return smartClassifierModulePromise
}
function loadRecycleBinModule(): Promise<typeof import('../shared/recycle-bin.js')> {
  recycleBinModulePromise ||= import('../shared/recycle-bin.js')
  return recycleBinModulePromise
}
function loadActivityRepositoryModule(): Promise<typeof import('../shared/repositories/activity-repository.js')> {
  activityRepositoryModulePromise ||= import('../shared/repositories/activity-repository.js')
  return activityRepositoryModulePromise
}
function rememberPopupUndoPayload(activityId: string, payload: PopupUndoPayload): void {
  popupUndoPayloads.set(activityId, payload)
  while (popupUndoPayloads.size > MAX_POPUP_UNDO_PAYLOADS) {
    const oldestKey = popupUndoPayloads.keys().next().value
    if (oldestKey === undefined) break
    popupUndoPayloads.delete(oldestKey)
  }
}
function discardOrphanedModalUndoPayload(action: PopupModalErrorActionViewModel | null): void {
  const activityId = action?.activityId
  if (!activityId || action.action !== 'undo-edit-bookmark') {
    return
  }
  if (popupActivities.get(activityId) || isPopupActionPending('undo-edit-bookmark', activityId)) {
    return
  }
  popupUndoPayloads.delete(activityId)
}
function clearModalError(): void {
  discardOrphanedModalUndoPayload(state.modalErrorAction)
  state.modalError = ''
  state.modalErrorAction = null
}
function setModalError(
  message: string,
  action: PopupModalErrorActionViewModel | null = null
): void {
  if (state.modalErrorAction?.activityId !== action?.activityId) {
    discardOrphanedModalUndoPayload(state.modalErrorAction)
  }
  state.modalError = message
  state.modalErrorAction = action
}
let popupActivityWriteQueue: Promise<void> = Promise.resolve()
let popupActivityRecords: Record<string, NewTabActivityRepositoryRecord> = {}
let popupActivityVersion = 0

function syncPopupActivityFrecencyOnBookmarks(): void {
  applyBookmarkActivityFrecency(state.allBookmarks, popupActivityRecords)
}

async function recordPopupBookmarkOpen(bookmark: { id?: string; title?: string; url?: string } | null | undefined): Promise<void> {
  const bookmarkId = String(bookmark?.id || '').trim()
  const url = String(bookmark?.url || '').trim()
  if (!bookmarkId || !url) return
  const queued = popupActivityWriteQueue.then(async () => {
    try {
      const repository = await loadActivityRepositoryModule()
      await withLocalStorageTransaction(async (transaction) => {
        const current = await repository.loadNewTabActivityFromRepository(
          repository.normalizeNewTabActivityRepositoryState,
          transaction
        )
        const existing = current.records[bookmarkId]
        const now = Date.now()
        const nextRecord = {
          bookmarkId,
          title: String(bookmark?.title || existing?.title || '').trim().slice(0, 160),
          url: url.slice(0, 2048),
          openCount: Math.min((existing?.openCount || 0) + 1, 9999),
          firstOpenedAt: existing?.firstOpenedAt || now,
          lastOpenedAt: Math.max((existing?.lastOpenedAt || 0) + 1, now)
        }
        await repository.upsertNewTabActivityRecordInRepository(
          current,
          nextRecord,
          repository.normalizeNewTabActivityRepositoryState,
          transaction
        )
        popupActivityRecords = { ...popupActivityRecords, [bookmarkId]: nextRecord }
        popupActivityVersion += 1
        syncPopupActivityFrecencyOnBookmarks()
        state.searchCache.clear()
      })
    } catch (error) {
      console.warn('[popup-controller] recordPopupBookmarkOpen failed', error)
    }
  })
  popupActivityWriteQueue = queued.then(() => {}, () => {})
  await queued
}

async function settlePopupBookmarkOpenRecord(
  bookmark: { id?: string; title?: string; url?: string } | null | undefined
): Promise<void> {
  await Promise.race([
    recordPopupBookmarkOpen(bookmark),
    new Promise<void>((resolve) => window.setTimeout(resolve, 250))
  ])
}
let popupControllerStarted = false
let pendingInitialPinnedStorage: {
  session: number
  promise: Promise<Record<string, unknown>>
} | null = null
let pendingInitialTagIndex: {
  session: number
  promise: Promise<BookmarkTagIndex | null>
} | null = null
let pendingBookmarkManagerTarget: BookmarkManagerTarget | null = null
let popupBaseRefreshInFlight = false
let popupMoveRoutingRules: BookmarkRoutingRule[] | null = null
let popupRecentTargetFolderIds: string[] | null = null
let popupMoveRecommendationLoadPromise: Promise<void> | null = null

function ensurePopupMoveRecommendationContext(): void {
  if (popupMoveRoutingRules !== null && popupRecentTargetFolderIds !== null) return
  if (popupMoveRecommendationLoadPromise) return
  const session = popupSessionId
  popupMoveRecommendationLoadPromise = Promise.all([
    popupMoveRoutingRules !== null ? Promise.resolve(popupMoveRoutingRules) : loadBookmarkRoutingRules(),
    popupRecentTargetFolderIds !== null ? Promise.resolve(popupRecentTargetFolderIds) : loadRecentTargetFolderIds()
  ]).then(([rules, recentIds]) => {
    if (session !== popupSessionId) return
    popupMoveRoutingRules = rules
    popupRecentTargetFolderIds = recentIds
    if ((rules.length > 0 || recentIds.length > 0) && isMoveDialogOpen()) renderModals()
  }).catch((error) => {
    console.warn('[popup-controller] load move recommendation context failed', error)
  }).finally(() => {
    if (session === popupSessionId) {
      popupMoveRecommendationLoadPromise = null
    }
  })
}

async function recordPopupRecentTargetFolder(folderId: string): Promise<void> {
  const normalizedId = String(folderId || '').trim()
  if (!normalizedId || normalizedId === ROOT_ID) return
  popupRecentTargetFolderIds = normalizeRecentTargetFolderIds([
    normalizedId,
    ...(popupRecentTargetFolderIds || [])
  ])
  const session = popupSessionId
  try {
    const next = await recordRecentTargetFolder(normalizedId)
    if (session === popupSessionId) {
      popupRecentTargetFolderIds = next
    }
  } catch (error) {
    console.warn('[popup-controller] record recent target folder failed', { folderId: normalizedId, error })
  }
}

function computePopupMoveRecommendations(
  targets: readonly { id?: string; title?: string; url?: string; domain?: string; parentId?: string }[],
  excludedFolderIds?: ReadonlySet<string>
): RecommendedFolderItem[] {
  if (state.moveCreateOpen || state.moveSearchQuery.trim() || !state.rawTreeRoot) {
    return []
  }
  const folders = collectWritableFoldersFromTree(state.rawTreeRoot.children || [])
  return computeRecommendedFolders({
    targets,
    folders,
    allBookmarks: state.allBookmarks,
    rules: popupMoveRoutingRules || [],
    recentFolderIds: popupRecentTargetFolderIds || [],
    excludedFolderIds
  })
}
const POPUP_COLD_START_STORAGE_KEYS = [
  STORAGE_KEYS.popupPreferences,
  STORAGE_KEYS.aiProviderSettings,
  STORAGE_KEYS.autoAnalyzeStatus,
  STORAGE_KEYS.newTabWorkspaceSettings,
  READ_LATER_STORAGE_KEY
] as const

export function usePopupController(): void {
  useEffect(() => startPopupController(), [])
}

export function startPopupController(): () => void {
  if (popupControllerStarted) {
    return cleanupPopupController
  }
  popupControllerStarted = true
  const session = ++popupSessionId
  const embeddedInOptions = isOptionsSurface()

  perfMark('popup.domContentLoaded')
  bindEvents()
  bindBookmarkReload(state, embeddedInOptions)
  if (isSidePanelSurface()) {
    seedSidepanelFolderLayoutFromCache()
  }
  if (!embeddedInOptions) {
    adoptInitialPopupPrebootSearchQuery()
  }
  render()
  perfMark('popup.firstRender')
  perfMeasure('popup.shellReady', 'popup.domContentLoaded', 'popup.firstRender')
  const coldStartStoragePromise = getLocalStorage([...POPUP_COLD_START_STORAGE_KEYS]).catch(() => null)
  pendingInitialPinnedStorage = { session, promise: coldStartStoragePromise.then((stored) => stored ?? {}) }
  pendingInitialTagIndex = { session, promise: loadBookmarkTagIndexReadOnly().catch(() => null) }
  // 偏好加载与书签加载并行。
  // hydratePopupPreferences 最终只得出两个布尔值（语义搜索开关及其 AI 是否已配置），
  // 书签列表不读它们。但它里的 AI 配置检查要动态 import natural-search-ai
  // 及其依赖的 ai-settings，整条 chunk 的拉取与求值一旦串在前面，
  // 首屏数据就要白等一百多毫秒。
  const initialNaturalSearchEnabled = state.naturalSearchEnabled
  const initialNaturalSearchAiConfigured = state.naturalSearchAiConfigured
  const initialSidepanelFolderCollapsed = state.sidepanelFolderCollapsed
  const initialSidepanelFolderHeight = state.sidepanelFolderHeight
  void hydratePopupPreferences(coldStartStoragePromise).finally(() => {
    if (session !== popupSessionId || !popupControllerStarted) return
    if (
      state.naturalSearchEnabled !== initialNaturalSearchEnabled ||
      state.naturalSearchAiConfigured !== initialNaturalSearchAiConfigured ||
      state.sidepanelFolderCollapsed !== initialSidepanelFolderCollapsed ||
      state.sidepanelFolderHeight !== initialSidepanelFolderHeight
    ) render()
  })
  void hydrateReadLaterState(coldStartStoragePromise)
  void refreshData({ initial: true, preserveSearch: true }).finally(() => {
    if (session !== popupSessionId || !popupControllerStarted) return
    perfMark('popup.interactive')
    perfMeasure('popup.totalInteractive', 'popup.domContentLoaded', 'popup.interactive')
    if (embeddedInOptions) {
      return
    }
    void consumePopupCommandIntent().then((handled) => {
      if (session !== popupSessionId || !popupControllerStarted) return
      if (!handled && !isSmartOverlayActive() && (document.activeElement === document.body || document.activeElement?.id === 'search-input')) {
        focusSearchInput()
      }
    })
  })
  if (!embeddedInOptions) {
    void hydrateAutoAnalyzeStatus(coldStartStoragePromise)
  }

  return cleanupPopupController
}

export function getPopupCurrentBookmarkManagerTarget(): BookmarkManagerTarget {
  const query = String(state.searchQuery || '').trim()
  const folderId = String(state.selectedFolderFilterId || '').trim()
  return {
    ...(folderId ? { folderId } : null),
    ...(query ? { query } : null)
  }
}

export function applyPopupBookmarkManagerTarget(target: BookmarkManagerTarget): void {
  const folderId = String(target.folderId || '').trim()
  const bookmarkId = String(target.bookmarkId || '').trim()
  const query = String(target.query || '').trim()
  if (!folderId && !bookmarkId && !query) {
    return
  }
  setPopupInboxOpen(false)
  setPopupReadLaterOpen(false)
  closePopupAiContextPack()
  pendingBookmarkManagerTarget = {
    ...(folderId ? { folderId } : null),
    ...(bookmarkId ? { bookmarkId } : null),
    ...(query ? { query } : null)
  }
  if (!state.isLoading && !popupBaseRefreshInFlight && state.rawTreeRoot) {
    flushPendingBookmarkManagerTarget()
  }
}

function flushPendingBookmarkManagerTarget(): void {
  const target = pendingBookmarkManagerTarget
  if (!target || !state.rawTreeRoot) {
    return
  }
  pendingBookmarkManagerTarget = null
  if (target.bookmarkId && state.bookmarkMap.has(target.bookmarkId)) {
    locateBookmarkFolder(target.bookmarkId)
    return
  }
  if (target.folderId && findNodeById(state.rawTreeRoot, target.folderId)) {
    cancelPendingSearchActivation()
    resetBookmarkReorderModeState()
    resetFolderFilterQuery()
    state.selectedFolderFilterId = target.folderId
    state.filteredBookmarksCacheKey = ''
    if (target.query) {
      setSearchQuery(target.query, { immediate: true })
    } else if (state.searchQuery || state.debouncedQuery) {
      setSearchQuery('', { immediate: true })
    }
    if (state.selectionMode) {
      prunePopupSelectionToCurrentView()
    }
    renderChrome()
    renderMainContent({ preserveScroll: false })
    scrollSidebarFolderIntoView(target.folderId)
    return
  }
  if (target.query) {
    setSearchQuery(target.query, { immediate: true })
  }
}

function bindEvents() {
  unregisterPopupActionHandlers = registerPopupActionHandlers({
    autoAnalyzeStatus: handleAutoAnalyzeStatusAction,
    chrome: handleChromeAction,
    content: handleContentAction,
    folderPicker: handleFolderPickerAction,
    modal: handleModalAction,
    smartClassifier: handleSmartClassifierAction,
    smartClassifierTitleChange: handleSmartClassifierTitleChange,
    activity: handleActivityAction
  })
  unregisterPopupBrowserEventActions?.()
  unregisterPopupBrowserEventActions = registerPopupBrowserEventActions({
    onDocumentKeyDown: handleDocumentKeydown,
    onPageHide: cleanupPopupController,
    onStorageChanged: handlePopupStorageChanged
  })
}

function adoptInitialPopupPrebootSearchQuery(): void {
  const snapshot = readPopupPrebootSearchSnapshot()
  const nextQuery = getPopupPrebootSearchAdoptionQuery(snapshot, state.searchQuery)

  if (nextQuery === state.searchQuery) {
    return
  }

  state.searchQuery = nextQuery
  state.debouncedQuery = nextQuery.trim()
}

function seedSidepanelFolderLayoutFromCache(): void {
  const cached = readSidepanelFolderLayoutCache()
  if (!cached) return
  state.sidepanelFolderCollapsed = cached.collapsed
  state.sidepanelFolderHeight = clampSidepanelFolderHeight(cached.height, window.innerHeight)
}

async function hydratePopupPreferences(prefetchedStoragePromise?: Promise<Record<string, unknown> | null>) {
  const version = ++popupPreferencesVersion
  let prefetchedStorage: Record<string, unknown> | null = null
  try {
    prefetchedStorage = prefetchedStoragePromise ? await prefetchedStoragePromise : null
    const stored = prefetchedStorage ?? await getLocalStorage([STORAGE_KEYS.popupPreferences])
    if (version !== popupPreferencesVersion) return
    const preferences = normalizePopupPreferences(stored[STORAGE_KEYS.popupPreferences])
    state.naturalSearchEnabled = preferences.naturalSearchEnabled
    state.sidepanelFolderCollapsed = preferences.sidepanelFolderCollapsed
    state.sidepanelFolderHeight = preferences.sidepanelFolderHeight
  } catch {
    return
  }
  const naturalSearchAiConfigured = await refreshNaturalSearchAiConfiguredState(prefetchedStorage ?? undefined)
  if (version !== popupPreferencesVersion) return
  if (state.naturalSearchAiConfigChecked && !naturalSearchAiConfigured && state.naturalSearchEnabled) {
    state.naturalSearchEnabled = false
    void savePopupPreferences().catch(() => {})
  }
}
async function hydrateReadLaterState(prefetchedStoragePromise?: Promise<Record<string, unknown> | null>) {
  const version = ++popupReadLaterVersion
  try {
    const prefetchedStorage = prefetchedStoragePromise ? await prefetchedStoragePromise : null
    const stored = prefetchedStorage ?? await getLocalStorage([READ_LATER_STORAGE_KEY])
    if (version !== popupReadLaterVersion || !popupControllerStarted) return
    popupReadLaterItems = normalizeReadLaterState(stored?.[READ_LATER_STORAGE_KEY]).items
    renderSmartClassifier()
  } catch (error) {
    console.warn('读取稍后阅读状态失败。', error)
  }
}
let popupSearchStatusSets: BookmarkSearchStatusSets | null = null
let popupSearchStatusSetsPromise: Promise<BookmarkSearchStatusSets> | null = null
let popupSearchStatusSetsVersion = 0
let pendingBatchOpenGroupBookmarkIds: string[] = []
let activePopupFastPathMatch: FastPathQuicklinkMatch | null = null
let searchRecovery: SearchRecovery | null = null
let recoveryTimer: number | undefined
let recoveryRunId = -1

function closePopupQuicklinkBar(options: { restoreFocus?: boolean } = {}): void {
  const current = getPopupQuicklinkView()
  if (!current) {
    return
  }
  const returnFocusTarget = options.restoreFocus ? current.returnFocusElement ?? null : null
  dispatchPopupQuicklinkView(null)
  if (options.restoreFocus) {
    window.requestAnimationFrame(() => {
      if (getPopupQuicklinkView()) return
      if (returnFocusTarget && returnFocusTarget.isConnected && !returnFocusTarget.closest('[hidden], [inert]')) {
        returnFocusTarget.focus({ preventScroll: true })
        return
      }
      focusSearchInput()
    })
  }
}

function openPopupQuicklinkBar(
  bookmark: { id?: string; title?: string; url?: string },
  template: ParameterizedBookmarkTemplate,
  disposition: PopupQuicklinkDisposition
): void {
  const bookmarkId = String(bookmark.id || '')
  if (!bookmarkId) {
    return
  }
  const returnFocusElement = document.activeElement instanceof HTMLElement ? document.activeElement : null
  setPopupInboxOpen(false)
  setPopupOpenTabsOpen(false)
  setPopupReadLaterOpen(false)
  closePopupAiContextPack()
  closePopupQuickTag()
  dispatchPopupQuicklinkView({
    bookmarkId,
    disposition,
    placeholders: template.placeholders,
    returnFocusElement,
    title: bookmark.title || '未命名书签',
    url: template.rawUrl,
    onCancel: () => {
      closePopupQuicklinkBar({ restoreFocus: true })
    },
    onSubmit: (expandedUrl, submitDisposition) => {
      closePopupQuicklinkBar({ restoreFocus: false })
      if (submitDisposition === 'current-tab') {
        void openBookmarkInCurrentTab(bookmarkId, expandedUrl)
        return
      }
      void openBookmark(bookmarkId, submitDisposition === 'background', expandedUrl)
    }
  })
}

function mergeFastPathMatchIntoResults(
  results: PopupSearchResult[],
  bookmarks: PopupSearchBookmark[],
  fastPathMatch: FastPathQuicklinkMatch | null
): PopupSearchResult[] {
  if (!fastPathMatch) {
    return results
  }
  const bookmark = bookmarks.find((item) => item.id === fastPathMatch.bookmarkId)
  if (!bookmark) {
    return results
  }
  const previewReason = `动态参数：${fastPathMatch.expandedUrl.replace(/^https?:\/\//i, '')}`
  const fastResult: PopupSearchResult = {
    ...bookmark,
    displayUrl: fastPathMatch.expandedUrl.replace(/^https?:\/\//i, ''),
    score: 1_000_000,
    matchReasons: [previewReason]
  }
  return [fastResult, ...results.filter((item) => item.id !== fastPathMatch.bookmarkId)]
}

function invalidatePopupSearchStatusSets(): void {
  popupSearchStatusSetsVersion += 1
  popupSearchStatusSets = null
  popupSearchStatusSetsPromise = null
  state.searchCache.clear()
}

function syncStatusSetsFlagsOnBookmarks(statusSets: BookmarkSearchStatusSets): void {
  for (const bookmark of state.allBookmarks) {
    bookmark.hasSnapshot = statusSets.snapshotIds.has(bookmark.id)
    bookmark.hasReminder = statusSets.reminderIds.has(bookmark.id)
    bookmark.inReadLater = statusSets.readLaterIds.has(bookmark.id)
    bookmark.isDuplicate = statusSets.duplicateIds.has(bookmark.id)
    bookmark.isBroken = statusSets.brokenIds.has(bookmark.id)
  }
}

function loadPopupSearchStatusSetsAsync(): Promise<BookmarkSearchStatusSets> {
  if (popupSearchStatusSets) {
    return Promise.resolve(popupSearchStatusSets)
  }
  if (popupSearchStatusSetsPromise) {
    return popupSearchStatusSetsPromise
  }
  const version = popupSearchStatusSetsVersion
  const session = popupSessionId
  const promise = loadBookmarkSearchStatusSets(state.allBookmarks)
    .then((sets) => {
      if (version === popupSearchStatusSetsVersion && session === popupSessionId) {
        popupSearchStatusSets = sets
        popupSearchStatusSetsPromise = null
        syncStatusSetsFlagsOnBookmarks(sets)
      }
      return sets
    })
    .catch((error) => {
      if (version === popupSearchStatusSetsVersion) {
        popupSearchStatusSetsPromise = null
      }
      throw error
    })
  popupSearchStatusSetsPromise = promise
  return promise
}

function ensurePopupSearchStatusSetsForQuery(parsed: ParsedSearchQuery): boolean {
  if (!queryUsesStatusSetsFilter(parsed)) {
    return true
  }
  if (popupSearchStatusSets) {
    syncStatusSetsFlagsOnBookmarks(popupSearchStatusSets)
    return true
  }
  const session = popupSessionId
  const version = popupSearchStatusSetsVersion
  const runId = state.searchRunId
  const isCurrent = () => session === popupSessionId && version === popupSearchStatusSetsVersion &&
    popupControllerStarted && state.searchRunId === runId && Boolean(state.debouncedQuery)
  void loadPopupSearchStatusSetsAsync()
    .then(() => {
      if (!isCurrent()) return
      state.searchCache.clear()
      runSearch()
      // Settle the pending caption and any Enter queued during the read.
      render()
    })
    .catch((error) => {
      if (!isCurrent()) return
      console.warn('[popup-controller] loadBookmarkSearchStatusSets failed', error)
      state.searchPending = false
      state.searchPreparationError = error instanceof Error ? error.message : '读取书签状态索引失败。'
      render()
    })
  return false
}

function waitForOpenTabSearch(): Promise<void> | null {
  if (openTabSearchReady) return null
  const session = popupSessionId
  return openTabSearchRead ??= openTabsTracker.start().then(() => {
    if (session === popupSessionId) openTabSearchReady = true
  }, error => {
    if (session === popupSessionId) openTabSearchRead = null
    console.warn('[Curator] 读取标签页筛选状态失败', error)
    throw error
  })
}
function syncOpenTabFlagsOnBookmarks(): void {
  const openTabsByNormalizedUrl = openTabsTracker.getOpenTabs()
  for (const bookmark of state.allBookmarks) {
    bookmark.openTab = Boolean(matchBookmarkOpenTab(bookmark.url, openTabsByNormalizedUrl))
  }
}
function queryUsesOpenTabFilter(parsed?: ParsedSearchQuery): boolean {
  return Boolean(parsed?.hasFilters?.includes('open') || parsed?.excludedHasFilters?.includes('open'))
}
async function savePopupPreferences() {
  await withLocalStorageTransaction(async (transaction) => {
    const stored = await getLocalStorage([STORAGE_KEYS.popupPreferences])
    const preferences = normalizePopupPreferences(stored[STORAGE_KEYS.popupPreferences])
    await setLocalStorage({
      [STORAGE_KEYS.popupPreferences]: {
        ...preferences,
        naturalSearchEnabled: state.naturalSearchEnabled,
        sidepanelFolderCollapsed: state.sidepanelFolderCollapsed,
        sidepanelFolderHeight: state.sidepanelFolderHeight
      }
    }, { transaction })
  })
}
async function refreshNaturalSearchAiConfiguredState(prefetchedStorage?: Record<string, unknown>): Promise<boolean> {
  const version = ++popupAiConfigVersion
  try {
    // An unconfigured popup can answer this without loading the AI runtime
    // and provider editor while its first interactive frame is being painted.
    const stored = prefetchedStorage ?? await getLocalStorage([STORAGE_KEYS.aiProviderSettings])
    if (version !== popupAiConfigVersion) return state.naturalSearchAiConfigured
    if (!stored[STORAGE_KEYS.aiProviderSettings]) {
      state.naturalSearchAiConfigured = false
      state.naturalSearchAiConfigChecked = true
      return false
    }
    const naturalSearchAi = await loadNaturalSearchAiModule()
    const settings = await naturalSearchAi.loadNaturalSearchAiProviderSettings()
    if (version !== popupAiConfigVersion) return state.naturalSearchAiConfigured
    const naturalSearchAiConfigured = naturalSearchAi.hasConfiguredNaturalSearchAiProvider(settings)
    state.naturalSearchAiConfigured = naturalSearchAiConfigured
    state.naturalSearchAiConfigChecked = true
    return naturalSearchAiConfigured
  } catch {
    if (version === popupAiConfigVersion) state.naturalSearchAiConfigChecked = false
    return state.naturalSearchAiConfigured
  }
}
async function openSettingsPage(target: Event | 'general' | 'ai-provider' | 'backup' = 'general') {
  const hash = target === 'ai-provider' ? 'ai-settings' : target === 'backup' ? 'backup' : 'general'
  try {
    if (isOptionsSurface() && typeof window !== 'undefined') {
      window.location.hash = `#${hash}`
      return
    }
    await chrome.tabs.create({
      url: chrome.runtime.getURL(`src/options/options.html#${hash}`)
    })
    closeTransientPopup()
  } catch (error) {
    showActivity({
      type: 'error',
      message: error instanceof Error ? error.message : '设置页打开失败，请稍后重试。'
    })
  }
}
async function openBookmarkHistoryPage() {
  try {
    if (isOptionsSurface() && typeof window !== 'undefined') {
      window.location.hash = '#bookmark-history'
      return
    }
    await chrome.tabs.create({
      url: chrome.runtime.getURL('src/options/options.html#bookmark-history')
    })
    closeTransientPopup()
  } catch (error) {
    showActivity({
      type: 'error',
      message: error instanceof Error ? error.message : '添加历史打开失败，请稍后重试。'
    })
  }
}
async function hydrateAutoAnalyzeStatus(prefetchedStoragePromise?: Promise<Record<string, unknown> | null>) {
  const version = ++popupAutoAnalyzeStatusVersion
  try {
    const prefetched = prefetchedStoragePromise ? await prefetchedStoragePromise : null
    const stored = prefetched ?? await getLocalStorage([STORAGE_KEYS.autoAnalyzeStatus])
    if (version !== popupAutoAnalyzeStatusVersion || !popupControllerStarted) return
    const currentStatus = normalizeAutoAnalyzeStatus(stored[STORAGE_KEYS.autoAnalyzeStatus])
    state.autoAnalyzeStatus = currentStatus
    renderAutoAnalyzeStatus()
    if (stored[STORAGE_KEYS.autoAnalyzeStatus] && !currentStatus) {
      await clearExpiredPopupAutoAnalyzeStatus(stored[STORAGE_KEYS.autoAnalyzeStatus])
    }
    await acknowledgeAutoAnalyzeBadge(currentStatus)
  } catch (error) {
  }
}
async function dismissAutoAnalyzeStatus() {
  const status = state.autoAnalyzeStatus
  popupAutoAnalyzeStatusVersion++
  try {
    await withLocalStorageTransaction(async transaction => {
      const stored = await getLocalStorage(STORAGE_KEYS.autoAnalyzeStatus)
      const current = stored[STORAGE_KEYS.autoAnalyzeStatus] as typeof status
      if (!status || !current || current.bookmarkId !== status.bookmarkId || current.updatedAt !== status.updatedAt || current.status !== status.status) return
      await removeLocalStorage([STORAGE_KEYS.autoAnalyzeStatus, STORAGE_KEYS.pendingAutoAnalyzeNotice], { transaction })
      // The worker owns the shared action badge and observes this storage change.
    })
  } catch (error) {
    showActivity({ type: 'error', message: error instanceof Error ? error.message : '提示关闭失败，请重试。' })
  }
}
async function acknowledgeAutoAnalyzeBadge(status = state.autoAnalyzeStatus) {
  if (!status) {
    return
  }
  try {
    await withLocalStorageTransaction(async transaction => {
      const stored = await getLocalStorage([STORAGE_KEYS.autoAnalyzeStatus])
      const currentStatus = normalizeAutoAnalyzeStatus(stored[STORAGE_KEYS.autoAnalyzeStatus])
      if (!currentStatus || currentStatus.bookmarkId !== status.bookmarkId || currentStatus.updatedAt !== status.updatedAt || currentStatus.status !== status.status) return
      if (currentStatus.badgeVisible) {
        await setLocalStorage({
          [STORAGE_KEYS.autoAnalyzeStatus]: { ...(stored[STORAGE_KEYS.autoAnalyzeStatus] as Record<string, unknown>), badgeVisible: false }
        }, { transaction })
      }
      // Storage changes notify the worker, the sole owner of the action badge.
    })
  } catch {
  }
}
async function clearExpiredPopupAutoAnalyzeStatus(expected: unknown): Promise<void> {
  await withLocalStorageTransaction(async transaction => {
    const stored = await getLocalStorage(STORAGE_KEYS.autoAnalyzeStatus)
    if (JSON.stringify(stored[STORAGE_KEYS.autoAnalyzeStatus]) !== JSON.stringify(expected)) return
    await removeLocalStorage(STORAGE_KEYS.autoAnalyzeStatus, { transaction })
    // The worker restores sync attention after this notice is removed.
  }).catch(() => {})
}
function handlePopupStorageChanged(
  changes: Record<string, chrome.storage.StorageChange>,
  areaName: string
) {
  if (areaName !== 'local') {
    return
  }
  if (changes[STORAGE_KEYS.recycleBin]) {
    const entries = changes[STORAGE_KEYS.recycleBin].newValue
    const validIds = new Set((Array.isArray(entries) ? entries : []).map(entry => String(entry.recycleId)))
    for (const activity of popupActivities.snapshot().items) {
      if (activity.recycleId && activity.type !== 'pending' && !validIds.has(activity.recycleId)) {
        popupActivities.remove(activity.id)
      }
    }
  }
  if ([
    STORAGE_KEYS.contentSnapshotIndex,
    STORAGE_KEYS.detectionHistory,
    STORAGE_KEYS.pendingAvailabilityResults,
    BOOKMARK_REMINDERS_STORAGE_KEY,
    READ_LATER_STORAGE_KEY
  ].some(key => changes[key])) {
    invalidatePopupSearchStatusSets()
    const usesStatusSets =
      queryUsesStatusSetsFilter(parseSearchQuery(state.debouncedQuery)) ||
      Boolean(state.naturalSearchPlan?.query && queryUsesStatusSetsFilter(state.naturalSearchPlan.query))
    if (state.debouncedQuery.trim() && usesStatusSets) {
      runSearch()
      renderMainContent()
    }
  }
  if ([STORAGE_KEYS.bookmarkTagIndex, STORAGE_KEYS.contentSnapshotIndex, STORAGE_KEYS.contentSnapshotSettings]
    .some(key => changes[key])) {
    pendingInitialTagIndex = null
    clearTimeout(popupMetadataRefreshTimer)
    popupMetadataRefreshTimer = setTimeout(() => {
      popupMetadataRefreshTimer = undefined
      refreshPopupBookmarks()
    }, 100)
  }
  if (changes[STORAGE_KEYS.newTabActivity]) {
    const session = popupSessionId
    void loadActivityRepositoryModule()
      .then((repo) => repo.loadNewTabActivityFromRepository(repo.normalizeNewTabActivityRepositoryState))
      .then((loaded) => {
        if (session !== popupSessionId || !popupControllerStarted) return
        popupActivityRecords = loaded.records
        popupActivityVersion += 1
        syncPopupActivityFrecencyOnBookmarks()
        state.searchCache.clear()
        if (state.debouncedQuery.trim()) runSearch()
        render()
      })
      .catch((error) => {
        console.warn('[popup-controller] reload activity on storage change failed', error)
      })
  }
  if (changes[STORAGE_KEYS.newTabWorkspaceSettings]) {
    pendingInitialPinnedStorage = null
    popupPinnedVersion += 1
    const settings = normalizeNewTabWorkspaceSettings(changes[STORAGE_KEYS.newTabWorkspaceSettings].newValue, {
      validBookmarkIds: state.bookmarkMap.keys()
    })
    state.newTabPinnedIds = new Set(getActiveNewTabWorkspace(settings).pinnedIds)
    renderSmartClassifier()
  }
  if (changes[READ_LATER_STORAGE_KEY]) {
    popupReadLaterVersion += 1
    popupReadLaterItems = normalizeReadLaterState(changes[READ_LATER_STORAGE_KEY].newValue).items
    renderSmartClassifier()
  }
  if (changes[BOOKMARK_ROUTING_RULES_STORAGE_KEY]) {
    popupMoveRoutingRules = normalizeBookmarkRoutingRules(changes[BOOKMARK_ROUTING_RULES_STORAGE_KEY].newValue)
    if (isMoveDialogOpen()) renderModals()
  }
  if (changes[STORAGE_KEYS.recentTargetFolderIds]) {
    popupRecentTargetFolderIds = normalizeRecentTargetFolderIds(changes[STORAGE_KEYS.recentTargetFolderIds].newValue)
    if (isMoveDialogOpen()) renderModals()
  }
  if (changes[STORAGE_KEYS.popupPreferences]) {
    const next = normalizePopupPreferences(changes[STORAGE_KEYS.popupPreferences].newValue)
    const naturalChanged = next.naturalSearchEnabled !== state.naturalSearchEnabled
    const sidepanelChanged =
      next.sidepanelFolderCollapsed !== state.sidepanelFolderCollapsed ||
      next.sidepanelFolderHeight !== state.sidepanelFolderHeight
    if (naturalChanged || sidepanelChanged) {
      popupPreferencesVersion += 1
      state.naturalSearchEnabled = next.naturalSearchEnabled
      state.sidepanelFolderCollapsed = next.sidepanelFolderCollapsed
      state.sidepanelFolderHeight = next.sidepanelFolderHeight
      if (naturalChanged) {
        abortNaturalSearchRequest()
        runSearch()
        render()
      } else {
        renderMainContent({ preserveScroll: true })
      }
    }
  }
  if (changes[STORAGE_KEYS.aiProviderSettings]) {
    popupAiConfigVersion += 1
    popupPreferencesVersion += 1
    // Invalidate the logical search run as well as the fetch.  Some paths can
    // still be awaiting storage/module work (or a cached plan) when settings
    // change, so aborting the current fetch alone is not enough to stop an old
    // reasoning configuration from committing results afterwards.
    state.searchRunId += 1
    abortNaturalSearchRequest()
    clearSearchCaches(true)
    state.naturalSearchPlan = null
    state.naturalSearchAiConfigChecked = false
    state.naturalSearchError = ''
    state.naturalSearchPending = false
    state.searchPending = false
    // 智能分类会先抓取页面再调用模型；设置在抓取期间变化时也必须让旧 run
    // 失效，避免“保存之后才发出”的请求仍携带旧推理强度。
    resetSmartClassification()
    runSearch()
    render()
  }
  const statusChange = changes[STORAGE_KEYS.autoAnalyzeStatus]
  if (statusChange) {
    popupAutoAnalyzeStatusVersion++
    const nextStatus = normalizeAutoAnalyzeStatus(statusChange.newValue)
    state.autoAnalyzeStatus = nextStatus
    renderAutoAnalyzeStatus()
    if (nextStatus?.badgeVisible) {
      void acknowledgeAutoAnalyzeBadge(nextStatus)
    }
    if (statusChange.newValue && !nextStatus) {
      void clearExpiredPopupAutoAnalyzeStatus(statusChange.newValue)
    }
  }
  const popupIntentChange = changes[STORAGE_KEYS.popupCommandIntent]
  if (popupIntentChange?.newValue) {
    void consumePopupCommandIntent(popupIntentChange.newValue)
  }
}
function handleAutoAnalyzeStatusAction(detail: PopupAutoAnalyzeStatusActionDetail) {
  const action = detail.action
  if (action === 'toggle') {
    state.autoAnalyzeCollapsed = !state.autoAnalyzeCollapsed
    renderAutoAnalyzeStatus()
    return
  }
  if (action === 'dismiss') {
    void dismissAutoAnalyzeStatus()
    return
  }
  if (action === 'history') {
    void openBookmarkHistoryPage()
  }
}

function handleChromeAction(detail: PopupChromeActionDetail) {
  const action = String(detail.action || '')
  if (action === 'open-settings') {
    void openSettingsPage()
    return
  }
  if (action === 'search-composition-start') {
    cancelPendingSearchActivation()
    return
  }
  if (action === 'search-change') {
    closePopupQuicklinkBar({ restoreFocus: false })
    setPopupInboxOpen(false)
    setPopupOpenTabsOpen(false)
    setPopupReadLaterOpen(false)
    closePopupAiContextPack()
    setSearchQuery(String(detail?.value || ''))
    return
  }
  if (action === 'apply-search-query') {
    closePopupQuicklinkBar({ restoreFocus: false })
    setPopupInboxOpen(false)
    setPopupOpenTabsOpen(false)
    setPopupReadLaterOpen(false)
    closePopupAiContextPack()
    setSearchQuery(String(detail?.value || ''), { immediate: true })
    focusSearchInput()
    return
  }
  if (action === 'clear-search') {
    closePopupQuicklinkBar({ restoreFocus: false })
    setPopupInboxOpen(false)
    setPopupOpenTabsOpen(false)
    setPopupReadLaterOpen(false)
    closePopupAiContextPack()
    setSearchQuery('', { immediate: true })
    showViewNotice('已清空搜索')
    focusSearchInput()
    return
  }
  if (action === 'toggle-natural-search') {
    setPopupInboxOpen(false)
    setPopupOpenTabsOpen(false)
    setPopupReadLaterOpen(false)
    closePopupAiContextPack()
    void toggleNaturalLanguageSearch(detail.returnFocusElement || null)
    return
  }
  if (action === 'show-mutation-notice') {
    const message = String(detail?.value || '').trim()
    if (message) {
      showMutationNotice(message)
    }
  }
}

function focusSearchInput({ select = false } = {}): void {
  dispatchPopupSearchFocusRequest(select)
}

function renderAutoAnalyzeStatus() {
  dispatchPopupAutoAnalyzeStatusChange(getAutoAnalyzeStatusViewModel())
}

function getAutoAnalyzeStatusViewModel(): PopupAutoAnalyzeStatusView {
  const status = state.autoAnalyzeStatus
  if (!status) {
    return {
      collapsed: true,
      detail: '',
      showHistory: false,
      status: null,
      title: ''
    }
  }

  const view = getAutoAnalyzeStatusView(status)
  return {
    id: `${status.bookmarkId}:${status.createdAt}`,
    subject: status.title,
    collapsed: state.autoAnalyzeCollapsed,
    detail: view.detail,
    showHistory: status.status === 'completed',
    status: status.status,
    title: view.title
  }
}
function getAutoAnalyzeStatusView(status: PopupAutoAnalyzeStatus) {
  const title = cleanSmartText(status.title || '新增书签', 44) || '新增书签'
  const folderPath = cleanSmartText(status.folderPath || '', 48)
  const error = cleanSmartText(status.error || '', 80)
  const detail = cleanSmartText(status.detail || '', 80)
  if (status.status === 'queued') {
    return {
      title: '已加入自动分析',
      detail: detail || `正在整理标签和命名：${title}`
    }
  }
  if (status.status === 'processing') {
    return {
      title: '自动分析进行中',
      detail: detail || `正在整理标签和命名：${title}`
    }
  }
  if (status.status === 'failed') {
    const retryHint = status.maxAttempts && status.attempts < status.maxAttempts
      ? `，稍后重试 ${status.attempts}/${status.maxAttempts}`
      : ''
    const failureMessage = detail || error || '可重试；若持续失败，请检查 AI 设置'
    return {
      title: '自动分析失败',
      detail: `${failureMessage}${retryHint}`.includes('AI 设置')
        ? `${failureMessage}${retryHint}`
        : `${failureMessage}${retryHint}；可重试或检查 AI 设置`
    }
  }
  return {
    title: '自动分析结果已保存',
    detail: detail || (folderPath ? `结果已保存到 ${folderPath}：${title}` : `结果已保存：${title}`)
  }
}
function normalizeAutoAnalyzeStatus(rawStatus: unknown): PopupAutoAnalyzeStatus | null {
  if (!rawStatus || typeof rawStatus !== 'object') {
    return null
  }
  const raw = rawStatus as Record<string, unknown>
  const status = String(raw.status || '').trim()
  if (!['queued', 'processing', 'completed', 'failed'].includes(status)) {
    return null
  }
  const bookmarkId = String(raw.bookmarkId || '').trim()
  if (!bookmarkId) {
    return null
  }
  const updatedAt = Number(raw.updatedAt) || Date.now()
  const createdAt = Number(raw.createdAt) || updatedAt
  const expiresAt = Number(raw.expiresAt) || updatedAt + getAutoAnalyzeStatusTtl(status)
  if (expiresAt <= Date.now()) {
    return null
  }
  return {
    status,
    bookmarkId,
    title: cleanSmartText(raw.title || '新增书签', 80) || '新增书签',
    url: String(raw.url || '').trim(),
    folderPath: cleanSmartText(raw.folderPath || '', 120),
    confidence: normalizeSmartConfidence(raw.confidence),
    error: cleanSmartText(raw.error || '', 160),
    detail: cleanSmartText(raw.detail || '', 160),
    attempts: Math.max(0, Math.round(Number(raw.attempts) || 0)),
    maxAttempts: Math.max(0, Math.round(Number(raw.maxAttempts) || 0)),
    badgeVisible: raw.badgeVisible !== false,
    createdAt,
    updatedAt,
    expiresAt
  }
}
function getAutoAnalyzeStatusTtl(status: string): number {
  return status === 'queued' || status === 'processing'
    ? AUTO_ANALYZE_STATUS_ACTIVE_EXPIRE_MS
    : AUTO_ANALYZE_STATUS_FINAL_EXPIRE_MS
}
interface PopupCommandIntent {
  action: 'search' | 'smart-classifier' | 'feedback'
  sourceCommand: string
  message: string
  tone: 'success' | 'warning' | 'danger' | 'info'
  createdAt: number
  expiresAt: number
}
async function consumePopupCommandIntent(rawIntent?: unknown): Promise<boolean> {
  const session = popupSessionId
  const intent = await withLocalStorageTransaction(async transaction => {
    const stored = await getLocalStorage(STORAGE_KEYS.popupCommandIntent)
    const source = stored[STORAGE_KEYS.popupCommandIntent]
    if (session !== popupSessionId || !popupControllerStarted || !source) return null
    if (rawIntent !== undefined && JSON.stringify(source) !== JSON.stringify(rawIntent)) return null
    await removeLocalStorage(STORAGE_KEYS.popupCommandIntent, { transaction })
    return normalizePopupCommandIntent(source)
  }).catch(() => null)
  if (!intent || session !== popupSessionId || !popupControllerStarted) return false
  if (intent.action === 'feedback') {
    showCommandFeedbackIntent(intent)
    return false
  }
  if (intent.action === 'smart-classifier') {
    await runSmartClassifierFromCommand(intent)
    return true
  }
  focusSearchFromCommand(intent)
  return true
}
function normalizePopupCommandIntent(rawIntent: unknown): PopupCommandIntent | null {
  if (!rawIntent || typeof rawIntent !== 'object') {
    return null
  }
  const raw = rawIntent as Record<string, unknown>
  const action = String(raw.action || '').trim()
  if (action !== 'search' && action !== 'smart-classifier' && action !== 'feedback') {
    return null
  }
  const tone = String(raw.tone || '').trim()
  const createdAt = Number(raw.createdAt) || Date.now()
  const expiresAt = Number(raw.expiresAt) || createdAt + POPUP_COMMAND_INTENT_TTL_MS
  if (expiresAt <= Date.now()) {
    return null
  }
  return {
    action,
    sourceCommand: String(raw.sourceCommand || '').trim(),
    message: cleanSmartText(raw.message || '', 120),
    tone: tone === 'success' || tone === 'warning' || tone === 'danger' || tone === 'info' ? tone : 'info',
    createdAt,
    expiresAt
  }
}
function showCommandFeedbackIntent(intent: PopupCommandIntent) {
  const message = intent.message || '快捷键操作已完成。'
  showViewNotice(message)
  showActivity({
    type: intent.tone === 'success' ? 'success' : 'error',
    message
  })
}
function focusSearchFromCommand(intent: PopupCommandIntent) {
  if (hasOpenModal()) {
    closeDialogs()
  }
  if (['loading', 'results', 'error', 'permission'].includes(state.smartStatus)) {
    resetSmartClassification()
  }
  render()
  window.requestAnimationFrame(() => {
    focusSearchInput(getPopupSearchFocusPlan('command-intent'))
    showViewNotice(intent.message || (state.searchQuery ? '已聚焦搜索框，可继续编辑查询' : '已聚焦搜索框，可直接输入'))
  })
}
async function runSmartClassifierFromCommand(intent: PopupCommandIntent) {
  await ensureCurrentTabStateHydrated()
  if (hasOpenModal()) {
    closeDialogs()
  }
  const currentUrl = String(state.currentTab?.url || '').trim()
  if (!isSmartClassifiableUrl(currentUrl)) {
    showActivity({
      type: 'error',
      message: '当前页面无法进行智能分类。'
    })
    focusSearchInput()
    return
  }
  if (state.smartStatus === 'unavailable') {
    state.smartStatus = 'idle'
  }
  render()
  showViewNotice(intent.message || '正在智能分类当前页面。')
  await classifyCurrentPage()
}
async function refreshData({ initial = false, preserveSearch = true } = {}) {
  const refreshRunId = popupRefreshRunId + 1
  popupRefreshRunId = refreshRunId
  popupBaseRefreshInFlight = true
  if (!initial && openTabSearchReady) {
    void openTabsTracker.refresh()
  }
  perfMark('popup.refreshData.start')
  // 已经向用户呈现过内容（会话快照或上一轮数据）时静默刷新：
  // 不再把可见内容拉回骨架 + 渐隐态，数据就绪后直接原地替换。
  state.isLoading = !state.hasPresentedContent
  state.loadError = ''
  state.searchMetadataPending = true
  render()
  try {
    const { deferredHydration } = await hydratePopupBaseData({
      loadBaseData: () => loadPopupBaseRefreshData(refreshRunId, { initial }),
      applyBaseData: (baseData) => {
        if (refreshRunId !== popupRefreshRunId) {
          return
        }
        popupBaseRefreshInFlight = false
        applyPopupBaseRefreshData(baseData, { initial, preserveSearch })
        perfMark('popup.refreshData.baseReady.end')
        perfMeasure('popup.refreshData.baseReady', 'popup.refreshData.start', 'popup.refreshData.baseReady.end')
      },
      startDeferredHydration: (baseData) => hydratePopupDeferredRefreshData(baseData)
    })
    void deferredHydration.catch((error) => {
      if (refreshRunId === popupRefreshRunId) {
        state.searchMetadataPending = false
        state.searchPreparationError = '搜索资料载入失败，请重新打开以重试。'
        cancelPendingSearchActivation()
        render()
      }
      console.warn('[Curator] popup 延后数据补齐失败', error)
    })
  } catch (error) {
    if (refreshRunId !== popupRefreshRunId) {
      return
    }
    state.searchRunId += 1
    state.searchPending = false
    state.naturalSearchPending = false
    state.searchMetadataPending = false
    state.loadError = error instanceof Error ? error.message : '书签加载失败，请稍后重试。'
    state.searchResults = []
  } finally {
    if (refreshRunId !== popupRefreshRunId) {
      return
    }
    popupBaseRefreshInFlight = false
    state.isLoading = false
    render()
  }
}
const POPUP_COLD_START_ACTIVE_TAB_WAIT_MS = 150
const POPUP_COLD_START_PINNED_WAIT_MS = 60
const POPUP_COLD_START_TAG_INDEX_WAIT_MS = 150

function waitForOptionalStartupValue<T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<{ ready: true; value: T } | { ready: false }> {
  return new Promise((resolve) => {
    let settled = false
    const timer = window.setTimeout(() => {
      if (settled) return
      settled = true
      resolve({ ready: false })
    }, timeoutMs)
    promise.then(
      (value) => {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        resolve({ ready: true, value })
      },
      () => {
        if (settled) return
        settled = true
        window.clearTimeout(timer)
        resolve({ ready: false })
      }
    )
  })
}

async function loadPopupBaseRefreshData(
  refreshRunId: number,
  { initial = false }: { initial?: boolean } = {}
): Promise<PopupRefreshBaseData> {
  const activeTabPromise = initial && !isOptionsSurface()
    ? waitForOptionalStartupValue(consumePopupActiveTab().catch(() => null), POPUP_COLD_START_ACTIVE_TAB_WAIT_MS)
    : Promise.resolve({ ready: false } as const)
  const initialPinnedEntry = initial && pendingInitialPinnedStorage && pendingInitialPinnedStorage.session === popupSessionId
    ? pendingInitialPinnedStorage
    : null
  const pinnedStoragePromise = initialPinnedEntry
    ? waitForOptionalStartupValue(initialPinnedEntry.promise, POPUP_COLD_START_PINNED_WAIT_MS)
    : Promise.resolve({ ready: false } as const)
  const initialTagIndex = initial && pendingInitialTagIndex && pendingInitialTagIndex.session === popupSessionId
    ? pendingInitialTagIndex.promise
    : null
  if (initialTagIndex) pendingInitialTagIndex = null
  const [tree, , activeTabResult, pinnedStorageResult] = await Promise.all([
    consumePopupBookmarkTree(),
    waitForPopupShellPaint(),
    activeTabPromise,
    pinnedStoragePromise
  ])
  const tagIndexResult = initialTagIndex
    ? await waitForOptionalStartupValue(initialTagIndex, POPUP_COLD_START_TAG_INDEX_WAIT_MS)
    : { ready: false } as const
  if (pinnedStorageResult.ready && pendingInitialPinnedStorage === initialPinnedEntry) {
    pendingInitialPinnedStorage = null
  }
  perfMark('popup.bookmarkTreeLoaded')
  const rootNode = Array.isArray(tree) ? tree[0] : tree
  const bookmarksBarNode = findBookmarksBar(rootNode)
  const catalog = buildBookmarkCatalogSnapshot({
    rootNode,
    tagIndex: (tagIndexResult.ready ? tagIndexResult.value : null) ?? state.searchTagIndex,
    snapshotState: state.searchSnapshotState,
    includeFullText: false
  })
  const indexedBookmarks = buildLightPopupSearchIndexFromCatalog(catalog)
  perfMark('popup.indexBuilt')
  perfMeasure('popup.indexBuildMs', 'popup.bookmarkTreeLoaded', 'popup.indexBuilt')
  return {
    refreshRunId,
    rootNode,
    bookmarksBarNode,
    catalog,
    indexedBookmarks,
    initialTab: activeTabResult.ready ? activeTabResult.value : undefined,
    initialTabHydrated: activeTabResult.ready,
    initialPinnedStorage: pinnedStorageResult.ready ? pinnedStorageResult.value : null
  }
}
function applyPopupBaseRefreshData(
  baseData: PopupRefreshBaseData,
  { initial, preserveSearch }: { initial: boolean; preserveSearch: boolean }
): void {
  state.rawTreeRoot = baseData.rootNode
  state.bookmarksBarNode = baseData.bookmarksBarNode
  rememberBookmarksBarTitle(String(baseData.bookmarksBarNode?.title || ''))
  applyPopupIndexedBookmarkData({
    catalog: baseData.catalog,
    indexedBookmarks: baseData.indexedBookmarks,
  })
  syncPopupExpandedFolderState(baseData.catalog.extracted, initial)
  reconcileBookmarkReorderModeAfterRefresh()
  resetSearchForPopupRefresh(preserveSearch)
  reconcileSelectionState()
  syncOpenEditModalBookmarkFields()
  if (pendingBookmarkManagerTarget) {
    flushPendingBookmarkManagerTarget()
  }
  if (baseData.initialPinnedStorage) {
    const settings = normalizeNewTabWorkspaceSettings(
      baseData.initialPinnedStorage[STORAGE_KEYS.newTabWorkspaceSettings] || POPUP_DEFAULT_WORKSPACE_STORAGE,
      { validBookmarkIds: state.bookmarkMap.keys() }
    )
    state.newTabPinnedIds = new Set(getActiveNewTabWorkspace(settings).pinnedIds)
  }
  if (baseData.initialTabHydrated) {
    state.currentTab = baseData.initialTab ?? null
    state.currentTabHydrated = true
    applyCurrentTabBookmarkMatch()
  } else if (state.currentTabHydrated) {
    applyCurrentTabBookmarkMatch()
  }
}
function applyPopupIndexedBookmarkData({
  catalog,
  indexedBookmarks,
}: {
  catalog: BookmarkCatalogSnapshot
  indexedBookmarks: ReturnType<typeof buildLightPopupSearchIndex>
}): void {
  state.allBookmarks = indexedBookmarks
  syncPopupActivityFrecencyOnBookmarks()
  invalidatePopupSearchStatusSets()
  state.allFolders = catalog.extracted.folders
  state.bookmarkMap = new Map(indexedBookmarks.map((bookmark) => [bookmark.id, bookmark]))
  publishPopupLiveBookmarksSnapshot(indexedBookmarks, catalog.extracted.folders)
  const activeQuicklink = getPopupQuicklinkView()
  if (activeQuicklink && !state.bookmarkMap.has(activeQuicklink.bookmarkId)) {
    closePopupQuicklinkBar({ restoreFocus: false })
  }
  state.bookmarkDuplicateKeyMap = buildPopupBookmarkDuplicateKeyMap(indexedBookmarks)
  popupCanonicalDuplicateKeyMap = buildCanonicalBookmarkDuplicateKeyMap(indexedBookmarks)
  popupFolderBookmarkCounts = buildPopupFolderBookmarkCounts(indexedBookmarks)
  state.folderMap = catalog.extracted.folderMap
  // Folder titles and paths may have changed; cached pinyin tokens would be stale.
  folderFilterPinyinCache.clear()
  popupBookmarkCatalog = catalog
  state.searchTagIndex = catalog.tagIndex
  syncPopupQuickTagIndex(catalog.tagIndex)
  publishPopupSearchAutocompleteSource()
  state.searchSnapshotState = catalog.snapshotState
  state.searchCache.setVersion(catalog.version)
  resetPopupSearchEnhancementReadiness()
  clearSearchCaches()
}

function applyPopupIndexedBookmarkEnhancements(catalog: BookmarkCatalogSnapshot): void {
  patchLightPopupSearchIndexFromCatalog(state.allBookmarks, catalog)
  clearPopupContentRowCaches()
  popupBookmarkCatalog = catalog
  state.searchTagIndex = catalog.tagIndex
  syncPopupQuickTagIndex(catalog.tagIndex)
  publishPopupSearchAutocompleteSource()
  state.searchSnapshotState = catalog.snapshotState
  state.searchCache.setVersion(catalog.version)
  resetPopupSearchEnhancementReadiness()
  clearSearchCaches()
}

function resetPopupSearchEnhancementReadiness(): void {
  state.searchSnapshotFullTextReady = false
  state.searchSnapshotFullTextPending = false
  state.searchSnapshotFullTextRunId += 1
  state.pinyinEnrichmentReady = false
  state.pinyinEnrichmentPending = false
  state.pinyinEnrichmentRunId += 1
  state.searchPreparationError = ''
}
function syncPopupExpandedFolderState(
  extracted: ReturnType<typeof extractBookmarkData>,
  initial: boolean
): void {
  const folderIds = new Set(extracted.folders.map((folder) => folder.id))
  const defaultExpanded = getDefaultExpandedFolders(state.bookmarksBarNode)
  const allExpanded = new Set(extracted.folders.map((folder) => folder.id))
  if (state.selectedFolderFilterId && !folderIds.has(state.selectedFolderFilterId)) {
    state.selectedFolderFilterId = null
  }
  if (initial && !hasBookmarkReload()) {
    state.expandedFolders = defaultExpanded
  } else {
    state.expandedFolders = new Set(
      [...state.expandedFolders].filter((folderId) => folderIds.has(folderId))
    )
  }
  if (initial) {
    state.moveExpandedFolders = allExpanded
  } else {
    state.moveExpandedFolders = new Set(
      [...state.moveExpandedFolders].filter((folderId) => folderIds.has(folderId))
    )
  }
}
function resetSearchForPopupRefresh(preserveSearch: boolean): void {
  if (preserveSearch) {
    const previousActiveIndex = state.activeResultIndex
    state.debouncedQuery = state.searchQuery.trim()
    runSearch()
    if (!state.debouncedQuery && previousActiveIndex >= 0) {
      const bookmarks = getKeyboardNavigationBookmarks()
      state.activeResultIndex = bookmarks.length
        ? Math.min(previousActiveIndex, bookmarks.length - 1)
        : -1
    }
    return
  }
  state.searchRunId += 1
  state.searchQuery = ''
  state.debouncedQuery = ''
  state.searchResults = []
  state.activeResultIndex = -1
  state.searchPending = false
  state.naturalSearchPending = false
  state.naturalSearchError = ''
  state.naturalSearchPlan = null
  abortNaturalSearchRequest()
  state.searchHighlightQuery = ''
}
function hydratePopupDeferredRefreshData(baseData: PopupRefreshBaseData): Promise<unknown> {
  const indexHydration = hydratePopupDeferredEnhancements({
    baseData,
    loadDeferredData: loadPopupSearchEnhancementData,
    applyDeferredData: applyPopupSearchEnhancementData
  })
  if (!baseData.initialTabHydrated) {
    const currentTabHydration = hydrateCurrentTabState(baseData.refreshRunId)
    currentTabHydrationPromise = currentTabHydration
    void currentTabHydration.then(() => {
      if (baseData.refreshRunId !== popupRefreshRunId) {
        return
      }
      render()
    }).finally(() => {
      if (currentTabHydrationPromise === currentTabHydration) {
        currentTabHydrationPromise = null
      }
    })
  }
  if (!baseData.initialPinnedStorage) {
    void hydrateNewTabPinnedState(baseData.refreshRunId).then(() => {
      if (baseData.refreshRunId !== popupRefreshRunId) {
        return
      }
      render()
    })
  }
  return indexHydration
}
async function loadPopupSearchEnhancementData(): Promise<PopupRefreshDeferredData> {
  const [tagIndex, snapshotState, activityState] = await Promise.all([
    loadBookmarkTagIndex().catch(() => null),
    loadPopupSearchIndexSnapshotState(),
    loadActivityRepositoryModule()
      .then((repo) => repo.loadNewTabActivityFromRepository(repo.normalizeNewTabActivityRepositoryState))
      .catch((error) => {
        console.warn('[popup-controller] loadNewTabActivity failed', error)
        return null
      })
  ])
  return { tagIndex, snapshotState, activityRecords: activityState ? activityState.records : null }
}
function applyPopupSearchEnhancementData(
  baseData: PopupRefreshBaseData,
  deferredData: PopupRefreshDeferredData
): void {
  if (baseData.refreshRunId !== popupRefreshRunId) {
    return
  }
  const catalog = buildBookmarkCatalogSnapshot({
    rootNode: baseData.rootNode,
    tagIndex: deferredData.tagIndex,
    snapshotState: deferredData.snapshotState,
    includeFullText: false,
    extracted: baseData.catalog.extracted
  })
  applyPopupIndexedBookmarkEnhancements(catalog)
  if (deferredData.activityRecords) {
    popupActivityRecords = deferredData.activityRecords
    popupActivityVersion += 1
    syncPopupActivityFrecencyOnBookmarks()
  }
  hydrateOpenEditModalMetadata(deferredData.tagIndex)
  state.searchMetadataPending = false
  perfMark('popup.searchIndexReady.end')
  perfMeasure('popup.searchIndexReady', 'popup.bookmarkTreeLoaded', 'popup.searchIndexReady.end')
  if (state.currentTab) {
    applyCurrentTabBookmarkMatch()
  }
  if (state.debouncedQuery) {
    runSearch()
  }
  render()
}
function schedulePinyinEnrichment(runId: number): void {
  if (state.pinyinEnrichmentReady || state.pinyinEnrichmentPending) {
    return
  }
  if (runId !== state.pinyinEnrichmentRunId) {
    return
  }
  if (!state.allBookmarks.length) {
    return
  }
  state.pinyinEnrichmentPending = true
  perfMark('popup.pinyinEnrichmentStart')
  const targets = state.allBookmarks
  const startEnrichment = () => {
    if (runId !== state.pinyinEnrichmentRunId) {
      return
    }
    enrichLightPopupSearchIndexWithPinyin(targets, {
      batchSize: POPUP_PINYIN_BATCH_SIZE,
      isActive: () => runId === state.pinyinEnrichmentRunId,
      yieldWork: yieldPopupPinyinWork
    })
      .then((result) => {
        if (runId !== state.pinyinEnrichmentRunId) {
          return
        }
        state.pinyinEnrichmentPending = false
        if (result.aborted) {
          return
        }
        state.pinyinEnrichmentReady = true
        perfMark('popup.pinyinEnrichmentReady')
        perfMeasure(
          'popup.pinyinEnrichmentMs',
          'popup.pinyinEnrichmentStart',
          'popup.pinyinEnrichmentReady'
        )
        clearSearchCaches()
        if (state.debouncedQuery || state.searchQuery) {
          runSearch()
        }
        render()
      })
      .catch((error) => {
        if (runId !== state.pinyinEnrichmentRunId) {
          return
        }
        state.pinyinEnrichmentPending = false
        state.searchPreparationError = '拼音索引读取失败，请重新输入以重试。'
        cancelPendingSearchActivation()
        render()
        console.warn('[Curator] 拼音索引补齐失败', error)
      })
  }
  // This work is requested by a foreground query, not speculative idle work.
  void yieldSearchTask().then(startEnrichment)
}

function yieldPopupPinyinWork(): Promise<void> {
  return yieldSearchTask()
}
function ensurePinyinEnrichmentForQuery(query: string | ParsedSearchQuery): void {
  if (state.pinyinEnrichmentReady || state.pinyinEnrichmentPending) {
    return
  }
  if (!state.allBookmarks.length) {
    return
  }
  if (!requiresPinyinTokens(query)) {
    return
  }
  if (state.allBookmarks.every(bookmark => bookmark.pinyinEnriched)) {
    state.pinyinEnrichmentReady = true
    return
  }
  schedulePinyinEnrichment(state.pinyinEnrichmentRunId)
}
async function hydrateCurrentTabState(refreshRunId = popupRefreshRunId) {
  if (refreshRunId !== popupRefreshRunId) {
    return
  }
  const contextRun = ++currentTabHydrationRunId
  const currentTab = await getActiveTab().catch(() => null)
  if (contextRun !== currentTabHydrationRunId || refreshRunId !== popupRefreshRunId) return
  if (isSidePanelSurface() && (currentTab?.id !== state.currentTab?.id || currentTab?.url !== state.currentTab?.url)) {
    if (state.smartFolderPickerOpen) {
      clearSmartFolderDraft()
      showViewNotice('当前网页已切换，请重新选择保存位置')
    }
    resetSmartClassification()
  }
  state.currentTab = currentTab
  state.currentTabHydrated = true
  applyCurrentTabBookmarkMatch()
}
export function refreshPopupCurrentTabContext(): void {
  if (!popupControllerStarted) return
  const task = hydrateCurrentTabState()
  currentTabHydrationPromise = task
  void task.then(() => { if (popupControllerStarted) render() }).finally(() => {
    if (currentTabHydrationPromise === task) currentTabHydrationPromise = null
  })
}
export function refreshPopupBookmarks(): void {
  if (popupControllerStarted) void refreshData({ preserveSearch: true })
}
async function ensureCurrentTabStateHydrated(): Promise<void> {
  await (currentTabHydrationPromise || hydrateCurrentTabState())
  // A persistent side panel can switch tabs during a metadata read.
  // Wait for the newest read before using that page's classification state.
  while (currentTabHydrationPromise) {
    const task = currentTabHydrationPromise
    await task
    if (task === currentTabHydrationPromise) break
  }
}
function applyCurrentTabBookmarkMatch() {
  const currentUrl = String(state.currentTab?.url || '').trim()
  const matched = findCurrentPageBookmarkMatch(
    currentUrl,
    state.bookmarkDuplicateKeyMap,
    popupCanonicalDuplicateKeyMap
  )
  state.currentPageBookmarkId = matched?.bookmark.id || null
  currentPageMatchedViaTrackingClean = Boolean(matched?.matchedViaTrackingClean)
  if (!isSmartClassifiableUrl(currentUrl)) {
    state.smartStatus = 'unavailable'
    state.smartRecommendations = []
    state.smartSelectedRecommendationId = ''
    return
  }
  if (!['loading', 'results', 'permission', 'saving'].includes(state.smartStatus)) {
    state.smartStatus = 'idle'
  }
}
async function hydrateNewTabPinnedState(refreshRunId = popupRefreshRunId) {
  if (refreshRunId !== popupRefreshRunId) return
  const version = ++popupPinnedVersion
  try {
    if (refreshRunId !== popupRefreshRunId) {
      return
    }
    let stored: Record<string, unknown>
    if (pendingInitialPinnedStorage && pendingInitialPinnedStorage.session === popupSessionId) {
      const initialRead = pendingInitialPinnedStorage.promise
      pendingInitialPinnedStorage = null
      stored = await initialRead
    } else {
      stored = await getLocalStorage([STORAGE_KEYS.newTabWorkspaceSettings])
    }
    if (refreshRunId !== popupRefreshRunId || version !== popupPinnedVersion) return
    const settings = normalizeNewTabWorkspaceSettings(
      stored[STORAGE_KEYS.newTabWorkspaceSettings] || POPUP_DEFAULT_WORKSPACE_STORAGE,
      { validBookmarkIds: state.bookmarkMap.keys() }
    )
    state.newTabPinnedIds = new Set(getActiveNewTabWorkspace(settings).pinnedIds)
  } catch {
    if (refreshRunId !== popupRefreshRunId || version !== popupPinnedVersion) {
      return
    }
    // A transient read failure must not erase a previously synchronized pin set.
  }
}
function buildPopupBookmarkDuplicateKeyMap(bookmarks: PopupSearchBookmark[]): Map<string, PopupSearchBookmark> {
  const map = new Map<string, PopupSearchBookmark>()
  for (const bookmark of bookmarks) {
    const duplicateKey = String(bookmark.duplicateKey || '').trim()
    if (duplicateKey && !map.has(duplicateKey)) {
      map.set(duplicateKey, bookmark)
    }
  }
  return map
}
function cleanupPopupController() {
  popupAutoAnalyzeStatusVersion++
  popupSessionId += 1
  pendingInitialPinnedStorage = null
  pendingInitialTagIndex = null
  pendingBookmarkManagerTarget = null
  popupBaseRefreshInFlight = false
  popupMoveRoutingRules = null
  popupRecentTargetFolderIds = null
  popupMoveRecommendationLoadPromise = null
  popupCopyFeedback.clear()
  popupPreferencesVersion += 1
  popupAiConfigVersion += 1
  popupPinnedVersion += 1
  smartSaveVersion += 1
  cancelPendingSearchActivation()
  clearTimeout(popupMetadataRefreshTimer)
  popupMetadataRefreshTimer = undefined
  popupRefreshRunId++
  currentTabHydrationRunId++
  setPopupKeyboardHelpOpen(false)
  setPopupOpenTabsOpen(false)
  setPopupReadLaterOpen(false)
  closePopupAiContextPack()
  clearPopupAiContextPackPayload()
  resetPopupQuickTagState()
  resetPopupLiveBookmarksSnapshot()
  publishPopupSearchAccessibility({ query: '', count: 0, activeId: '', pending: false })
  unregisterPopupActionHandlers?.()
  unregisterPopupActionHandlers = null
  unregisterPopupBrowserEventActions?.()
  unregisterPopupBrowserEventActions = null
  openTabsTracker.stop()
  openTabSearchRead = null
  openTabSearchReady = false
  invalidatePopupSearchStatusSets()
  pendingBatchOpenGroupBookmarkIds = []
  popupOpenTabsVersion = 0
  popupActivityRecords = {}
  popupActivityVersion = 0
  popupReadLaterItems = []
  popupReadLaterVersion += 1
  popupReadLaterPending = false
  popupCanonicalDuplicateKeyMap = new Map()
  currentPageMatchedViaTrackingClean = false
  popupControllerStarted = false
  state.searchRunId += 1
  resetPopupSearchEnhancementReadiness()
  abortNaturalSearchRequest()
  abortSmartClassificationRequest()
  stopSmartProgressTicker()
  clearQueuedKeyboardNavigation()
  clearTimeout(state.searchTimer ?? undefined)
  state.searchTimer = null
  clearViewNotice()
  clearEditDiscardGuard()
  popupActivities.reset()
  state.editTargetBookmarkId = null
  state.moveTargetBookmarkId = null
  state.moveTargetFolderId = null
  state.moveTargetBookmarkIds = []
  state.moveTargetMode = 'bookmark'
  resetFolderDialogState()
  resetMoveCreateState()
  resetBatchTagDialogState()
  state.selectionMode = false
  state.selectedBookmarkIds = new Set()
  state.selectionAnchorBookmarkId = ''
  state.bookmarkReorderMode = false
  editMetadataRequestId += 1
  clearModalError()
  renderModals()
  state.contentRenderedViewModel = null
  clearPopupContentRowCaches()
  folderFilterPinyinCache.clear()
  folderFilterVisibility = null
  folderFilterVisibilityDependencies = null
  folderFilterRestorePane = null
  folderFilterRestoreIndex = -1
  state.filteredBookmarksCacheKey = ''
  state.filteredBookmarksCache = []
  activePopupFastPathMatch = null
  resetPopupSessionStateForNextOpen()
  resetPopupViewStore()
  state.searchMetadataPending = false
  clearSearchCaches(true)
}

function resetPopupSessionStateForNextOpen() {
  resetSearchRecovery()
  state.editSaving = false
  state.editTargetBookmarkId = null
  state.moveTargetBookmarkId = null
  state.moveTargetMode = 'bookmark'
  state.moveTargetFolderId = null
  state.moveTargetBookmarkIds = []
  resetMoveCreateState()
  resetFolderDialogState()
  resetBatchTagDialogState()
  resetSelectionState()
  clearEditDraft()
  state.modalError = ''
  state.modalErrorAction = null
  state.batchActionBusy = false
  state.folderSortBusy = false
  popupUndoPayloads.clear()
  state.isLoading = true
  state.loadError = ''
  state.currentTab = null
  state.currentTabHydrated = false
  state.currentPageBookmarkId = null
  state.smartStatus = 'idle'
  state.smartError = ''
  state.smartStep = 0
  state.smartProgressPercent = 0
  state.smartSuggestedTitle = ''
  state.smartSummary = ''
  state.smartContentType = ''
  state.smartTopics = []
  state.smartTags = []
  state.smartAliases = []
  state.smartConfidence = 0
  state.smartModel = ''
  state.smartExtraction = { status: '', source: '', warnings: [] }
  state.smartRecommendations = []
  state.smartSelectedRecommendationId = ''
  clearSmartFolderDraft()
  state.smartSaving = false
  state.smartSaved = false
  state.smartPermissionRequest = null
  state.folderFilterQuery = ''
  state.folderFilterFocusRequestId = 0
  state.folderFilterFocusSelect = false
  state.keyboardPane = 'bookmarks'
  state.activeResultIndex = -1
  state.activeFolderKeyboardIndex = -1
  resetBookmarkReorderModeState()
  if (state.pendingActionIds.size) {
    state.pendingActionIds.clear()
    popupActionStateVersion += 1
  }
}
function maybeWarmPopupSnapshotFullTextForSearch() {
  if (
    state.searchSnapshotFullTextReady ||
    state.searchSnapshotFullTextPending ||
    !state.debouncedQuery.trim()
  ) {
    return
  }
  const snapshotState = state.searchSnapshotState
  const warmupRunId = state.searchSnapshotFullTextRunId + 1
  state.searchSnapshotFullTextRunId = warmupRunId
  if (!shouldWarmPopupSnapshotFullText(snapshotState)) {
    state.searchSnapshotFullTextPending = false
    state.searchSnapshotFullTextReady = false
    return
  }
  state.searchSnapshotFullTextPending = true
  void yieldSearchTask().then(() => warmPopupSnapshotFullTextIndex(snapshotState, warmupRunId)).catch(error => {
        if (state.searchSnapshotFullTextRunId !== warmupRunId) return
        state.searchSnapshotFullTextPending = false
        state.searchPreparationError = `正文索引读取失败，请重新输入以重试：${error instanceof Error ? error.message : '请重试'}`
        cancelPendingSearchActivation()
        render()
  })
}
async function warmPopupSnapshotFullTextIndex(
  snapshotState: PopupSearchIndexSnapshotState | null | undefined,
  warmupRunId: number
) {
  if (state.searchSnapshotFullTextRunId !== warmupRunId || !snapshotState?.index) {
    return
  }
  const catalog = buildBookmarkCatalogSnapshot({
    rootNode: state.rawTreeRoot,
    tagIndex: state.searchTagIndex,
    snapshotState,
    includeFullText: true,
    extracted: popupBookmarkCatalog?.extracted || null
  })

  if (state.searchSnapshotFullTextRunId !== warmupRunId) {
    return
  }
  await enrichExistingPopupSearchIndexWithSnapshotFullTextFromCatalog(state.allBookmarks, catalog, {
    isActive: () => state.searchSnapshotFullTextRunId === warmupRunId
  })

  if (state.searchSnapshotFullTextRunId !== warmupRunId) {
    return
  }

  popupBookmarkCatalog = catalog
  state.searchCache.setVersion(catalog.version)
  state.searchSnapshotFullTextReady = true
  state.searchSnapshotFullTextPending = false
  clearSearchCaches()
  if (state.debouncedQuery) {
    runSearch()
  }
  render()
}
function getActiveTab(): Promise<chrome.tabs.Tab | null> {
  return new Promise((resolve, reject) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const error = chrome.runtime.lastError
      if (error) {
        reject(new Error(error.message))
        return
      }
      resolve(tabs?.[0] || null)
    })
  })
}
function setSearchQuery(value: string, { immediate = false } = {}) {
  cancelPendingSearchActivation()
  if (String(value || '').trim() && isPopupOpenTabsOpen()) {
    setPopupOpenTabsOpen(false)
  }
  if (String(value || '').trim() && isPopupReadLaterOpen()) {
    setPopupReadLaterOpen(false)
  }
  if (String(value || '').trim() && isPopupAiContextPackOpen()) {
    closePopupAiContextPack()
  }
  if (String(value || '').trim() !== state.debouncedQuery) {
    state.searchRunId += 1
    abortNaturalSearchRequest()
    state.naturalSearchPlan = null
    state.searchResults = []
    clearQueuedKeyboardNavigation()
    state.activeResultIndex = -1
  }
  if (String(value || '').trim() && state.bookmarkReorderMode) {
    resetBookmarkReorderModeState()
  }
  if (state.selectionMode && String(value || '').trim() !== state.debouncedQuery) {
    prunePopupSelectionToCurrentView()
  }
  if (String(value || '').trim() && state.keyboardPane === 'folders') {
    clearQueuedKeyboardNavigation()
    state.keyboardPane = 'bookmarks'
    state.activeFolderKeyboardIndex = -1
    state.activeResultIndex = -1
  }
  state.searchQuery = value
  state.searchPreparationError = ''
  state.naturalSearchSetupRequired = false
  clearViewNotice()
  clearTimeout(state.searchTimer ?? undefined)
  state.searchTimer = null
  ensurePinyinEnrichmentForQuery(value)
  if (immediate || !state.naturalSearchEnabled || !String(value || '').trim()) {
    applyDebouncedSearchQuery(value)
    render()
    return
  }
  state.searchTimer = window.setTimeout(() => {
    state.searchTimer = null
    applyDebouncedSearchQuery(value)
    render()
  }, NATURAL_SEARCH_DEBOUNCE_MS)
  render()
}
function applyDebouncedSearchQuery(value: string): void {
  const nextQuery = value.trim()
  if (nextQuery !== state.debouncedQuery) {
    clearQueuedKeyboardNavigation()
    state.activeResultIndex = -1
  }
  state.debouncedQuery = nextQuery
  runSearch()
}
function syncActiveSearchResultIndex(): void {
  prunePopupSelectionToCurrentView()
  if (!state.debouncedQuery) {
    state.activeResultIndex = -1
    return
  }

  // Search results always own keyboard selection. Without this reset, a folder
  // row focused before searching can keep the workspace indicator in the sidebar.
  state.keyboardPane = 'bookmarks'
  state.activeFolderKeyboardIndex = -1

  if (!state.searchResults.length) {
    state.activeResultIndex = -1
    return
  }

  if (selectedSearchBookmarkId) {
    const selectedIndex = state.searchResults.findIndex(bookmark => bookmark.id === selectedSearchBookmarkId)
    if (selectedIndex >= 0) {
      state.activeResultIndex = selectedIndex
      if (queuedActiveResultIndex !== null) queuedActiveResultIndex = selectedIndex
      return
    }
    selectedSearchBookmarkId = null
    queuedActiveResultIndex = null
    state.activeResultIndex = 0
    return
  }

  if (state.activeResultIndex < 0) {
    state.activeResultIndex = 0
    return
  }
  state.activeResultIndex = Math.min(state.activeResultIndex, state.searchResults.length - 1)
}
async function toggleNaturalLanguageSearch(returnFocusElement: HTMLElement | null = null) {
  const version = ++popupPreferencesVersion
  cancelPendingSearchActivation()
  const enabled = !state.naturalSearchEnabled
  if (enabled) {
    const naturalSearchAiConfigured = await refreshNaturalSearchAiConfiguredState()
    if (version !== popupPreferencesVersion) return
    if (!state.naturalSearchAiConfigChecked) {
      showActivity({ type: 'error', message: 'AI 配置读取失败，请重试。' })
      return
    }
    if (!naturalSearchAiConfigured) {
      state.naturalSearchEnabled = false
      state.naturalSearchSetupRequired = false
      state.naturalSearchPending = false
      state.naturalSearchError = ''
      state.naturalSearchPlan = null
      state.searchHighlightQuery = ''
      abortNaturalSearchRequest()
      openAiProviderPromptDialog(returnFocusElement)
      void savePopupPreferences().catch(() => {})
      return
    }
  }
  state.naturalSearchEnabled = enabled
  state.naturalSearchSetupRequired = false
  state.naturalSearchPending = false
  state.naturalSearchError = ''
  state.naturalSearchPlan = null
  abortNaturalSearchRequest()
  state.searchHighlightQuery = ''
  state.searchRunId += 1
  render()
  void savePopupPreferences().catch(() => {})
  if (enabled) {
    await prepareNaturalLanguageSearchAi(version)
  }
  if (version !== popupPreferencesVersion) return
  if (state.naturalSearchEnabled !== enabled) {
    void savePopupPreferences().catch(() => {})
    return
  }
  setSearchQuery(state.searchQuery, { immediate: true })
  focusSearchInput()
}
async function prepareNaturalLanguageSearchAi(version = popupPreferencesVersion) {
  const configVersion = popupAiConfigVersion
  try {
    const naturalSearchAi = await loadNaturalSearchAiModule()
    const settings = await naturalSearchAi.loadNaturalSearchAiProviderSettings()
    if (version !== popupPreferencesVersion || configVersion !== popupAiConfigVersion) return
    if (!naturalSearchAi.hasConfiguredNaturalSearchAiProvider(settings)) {
      state.naturalSearchAiConfigured = false
      state.naturalSearchEnabled = false
      state.naturalSearchError = ''
      openAiProviderPromptDialog()
      return
    }
    state.naturalSearchAiConfigured = true
    state.naturalSearchAiConfigChecked = true
    naturalSearchAi.validateNaturalSearchAiProvider(settings)
    await naturalSearchAi.ensureNaturalSearchAiPermissions(settings, { interactive: true })
  } catch {
    if (version !== popupPreferencesVersion || configVersion !== popupAiConfigVersion) return
    state.naturalSearchError = 'AI 未就绪，请检查 AI 服务配置或授权。'
  }
}
function resetSearchRecovery() {
  window.clearTimeout(recoveryTimer)
  recoveryTimer = undefined
  searchRecovery = null
  recoveryRunId = -1
}

function scheduleSearchRecovery() {
  const runId = state.searchRunId
  if (recoveryRunId === runId || !state.allBookmarks.length || state.searchPreparationError) return
  const query = state.debouncedQuery
  const inFolder = Boolean(state.selectedFolderFilterId)
  if (!inFolder && !parseSearchQuery(query).chips.length) return
  recoveryRunId = runId
  const session = popupSessionId
  const isCurrent = () => session === popupSessionId && popupControllerStarted &&
    runId === state.searchRunId && !state.searchResults.length && !isPopupSearchPending()
  recoveryTimer = window.setTimeout(() => {
    void findSearchRecovery({
      query,
      inFolder,
      limit: MAX_POPUP_SEARCH_RESULTS,
      isCurrent,
      search: (candidate, clearFolder) => searchBookmarksCooperatively(
        candidate, clearFolder ? state.allBookmarks : getFilteredBookmarks(), { isActive: isCurrent, yieldWork }
      )
    }).then(recovery => {
      if (!recovery || !isCurrent()) return
      searchRecovery = recovery
      renderMainContent()
    }).catch(() => {
      // An interrupted preview must not replace the original search state.
    })
  }, SEARCH_RECOVERY_DELAY_MS)
}

function runSearch() {
  resetSearchRecovery()
  const query = state.debouncedQuery
  const parsed = parseSearchQuery(query)
  const normalizedQuery = normalizeQuery(query)
  const runId = state.searchRunId + 1
  state.searchRunId = runId
  state.searchHighlightQuery = normalizedQuery
  state.naturalSearchSetupRequired = false
  state.naturalSearchError = ''
  if (!normalizedQuery) {
    activePopupFastPathMatch = null
    state.searchResults = []
    state.activeResultIndex = -1
    state.searchPending = false
    state.naturalSearchPending = false
    state.naturalSearchPlan = null
    state.filteredBookmarksCacheKey = ''
    state.filteredBookmarksCache = []
    abortNaturalSearchRequest()
    return
  }
  // Searches are also rerun after preboot adoption and deferred index patches,
  // so the canonical search path must re-arm any invalidated pinyin enrichment.
  ensurePinyinEnrichmentForQuery(parsed)
  maybeWarmPopupSnapshotFullTextForSearch()
  if (state.naturalSearchEnabled) {
    runNaturalSearch(query, normalizedQuery, runId)
    return
  }
  abortNaturalSearchRequest()
  state.naturalSearchPending = false
  state.naturalSearchPlan = null
  try {
    if (queryUsesOpenTabFilter(parsed)) {
      const firstRead = waitForOpenTabSearch()
      if (firstRead) {
        state.searchPending = true
        state.searchResults = []
        syncActiveSearchResultIndex()
        void firstRead.then(() => {
          if (runId !== state.searchRunId) return
          runSearch()
          render()
        }, error => {
          if (runId !== state.searchRunId) return
          state.searchPending = false
          state.searchPreparationError = error instanceof Error ? error.message : '读取标签页筛选状态失败。'
          render()
        })
        return
      }
      syncOpenTabFlagsOnBookmarks()
    }
    const cacheKey = getSearchCacheKey(normalizedQuery)
    const cachedResults = state.searchCache.get(cacheKey)
    if (!ensurePopupSearchStatusSetsForQuery(parsed)) {
      state.searchPending = true
      state.searchResults = []
      syncActiveSearchResultIndex()
      return
    }
    const bookmarks = getFilteredBookmarks()
    const fastPathMatch = resolveFastPathQuicklinkMatch(query, bookmarks)
    activePopupFastPathMatch = fastPathMatch
    if (cachedResults) {
      state.searchPending = false
      state.searchResults = mergeFastPathMatchIntoResults(cachedResults, bookmarks, fastPathMatch).slice(0, MAX_POPUP_SEARCH_RESULTS)
      syncActiveSearchResultIndex()
      return
    }
    if (bookmarks.length < POPUP_SEARCH_ASYNC_THRESHOLD) {
      const results = mergeFastPathMatchIntoResults(searchBookmarks(parsed, bookmarks), bookmarks, fastPathMatch)
      cacheSearchResults(cacheKey, results)
      state.searchPending = false
      state.searchResults = results.slice(0, MAX_POPUP_SEARCH_RESULTS)
      syncActiveSearchResultIndex()
      return
    }
    state.searchPending = true
    state.searchResults = []
    syncActiveSearchResultIndex()
    const firstBatch = searchBookmarksFirstBatch(
      parsed,
      bookmarks,
      MAX_POPUP_SEARCH_RESULTS
    )
    if (firstBatch.complete) {
      const merged = mergeFastPathMatchIntoResults(firstBatch.results, bookmarks, fastPathMatch)
      cacheSearchResults(cacheKey, merged)
      state.searchPending = false
      state.searchResults = merged.slice(0, MAX_POPUP_SEARCH_RESULTS)
      syncActiveSearchResultIndex()
      return
    }
    const mergedFirst = mergeFastPathMatchIntoResults(firstBatch.results, bookmarks, fastPathMatch)
    if (mergedFirst.length) {
      state.searchResults = mergedFirst.slice(0, MAX_POPUP_SEARCH_RESULTS)
      syncActiveSearchResultIndex()
      render()
    }
    searchBookmarksCooperatively(parsed, bookmarks, {
      isActive: () => state.searchRunId === runId,
      yieldWork
    })
      .then((results) => {
        if (state.searchRunId !== runId) {
          return
        }
        const merged = mergeFastPathMatchIntoResults(results, bookmarks, fastPathMatch)
        cacheSearchResults(cacheKey, merged)
        state.searchPending = false
        state.searchResults = merged.slice(0, MAX_POPUP_SEARCH_RESULTS)
        syncActiveSearchResultIndex()
        render()
      })
      .catch((error) => {
        if (state.searchRunId !== runId) {
          return
        }
        state.searchPending = false
        state.searchResults = []
        syncActiveSearchResultIndex()
        state.searchPreparationError = error instanceof Error ? error.message : '查询失败，请重试。'
        render()
      })
  } catch (error) {
    state.searchPending = false
    state.searchResults = []
    syncActiveSearchResultIndex()
    state.searchPreparationError = error instanceof Error ? error.message : '查询失败，请重试。'
  }
}
async function runNaturalSearch(query: string, normalizedQuery: string, runId: number) {
  abortNaturalSearchRequest()
  const controller = new AbortController()
  state.naturalSearchAbortController = controller
  const cacheKey = getSearchCacheKey(`natural:${getNaturalSearchDateBucket()}:${normalizedQuery}`)
  const planCacheKey = getNaturalSearchPlanCacheKey(normalizedQuery)
  const cachedResults = state.searchCache.get(cacheKey)
  // Even cached results need asynchronous provider/plan validation. Publish
  // only this query's provisional rows and keep activation pending until then.
  state.naturalSearchPlan = null
  state.searchPending = true
  state.naturalSearchPending = true
  state.searchResults = cachedResults ? cachedResults.slice(0, MAX_POPUP_SEARCH_RESULTS) : []
  syncActiveSearchResultIndex()
  try {
    if (state.searchRunId !== runId) {
      return
    }
    const naturalSearch = await loadNaturalSearchModule()
    if (cachedResults) {
      if (state.searchRunId !== runId) {
        return
      }
      const cachedPlanResult = await resolveCachedNaturalSearchPlan(
        query,
        planCacheKey,
        naturalSearch,
        runId
      )
      if (state.searchRunId !== runId) {
        return
      }
      if (cachedPlanResult.canReuseResults) {
        state.naturalSearchPlan = cachedPlanResult.plan
        state.searchHighlightQuery = cachedPlanResult.plan.highlightQuery || normalizedQuery
        state.searchPending = false
        state.naturalSearchPending = false
        state.searchResults = cachedResults.slice(0, MAX_POPUP_SEARCH_RESULTS)
        syncActiveSearchResultIndex()
        render()
        return
      }
      state.searchCache.delete(cacheKey)
      state.searchPending = true
      state.naturalSearchPending = true
      state.searchResults = []
      syncActiveSearchResultIndex()
    }
    if (state.searchRunId !== runId) {
      return
    }
    const plan = await resolveNaturalSearchPlan(query, normalizedQuery, naturalSearch, {
      signal: controller.signal,
      runId
    })
    if (state.searchRunId !== runId) {
      return
    }
    state.naturalSearchPlan = plan
    state.searchHighlightQuery = plan.highlightQuery || normalizedQuery
    if (queryUsesOpenTabFilter(plan.query)) {
      const firstRead = waitForOpenTabSearch()
      if (firstRead) {
        await firstRead
        if (state.searchRunId !== runId) return
      }
      syncOpenTabFlagsOnBookmarks()
    }
    if (queryUsesStatusSetsFilter(plan.query)) {
      await loadPopupSearchStatusSetsAsync()
      if (state.searchRunId !== runId) return
    }
    ensurePinyinEnrichmentForQuery(plan.query)
    const filteredBookmarks = getFilteredBookmarks()
    const fastPathMatch = resolveFastPathQuicklinkMatch(query, filteredBookmarks)
    activePopupFastPathMatch = fastPathMatch
    const rawResults = await naturalSearch.searchNaturalBookmarksCooperatively(plan, filteredBookmarks, {
      isActive: () => state.searchRunId === runId, yieldWork
    })
    const searchRunStillCurrent = state.searchRunId === runId
    if (!searchRunStillCurrent) {
      return
    }
    const results = mergeFastPathMatchIntoResults(rawResults, filteredBookmarks, fastPathMatch)
    cacheSearchResults(cacheKey, results)
    state.searchPending = false
    state.naturalSearchPending = false
    state.searchResults = results.slice(0, MAX_POPUP_SEARCH_RESULTS)
    syncActiveSearchResultIndex()
    render()
  } catch (error) {
    if (
      state.searchRunId !== runId ||
      controller.signal.aborted ||
      (error instanceof Error && error.message === 'search-cancelled')
    ) {
      return
    }
    state.searchPending = false
    state.naturalSearchPending = false
    state.searchResults = []
    syncActiveSearchResultIndex()
    if (error instanceof Error && error.message === 'ai-provider-not-configured') {
      state.naturalSearchEnabled = false
      state.naturalSearchPlan = null
      state.naturalSearchError = ''
      state.searchHighlightQuery = normalizedQuery
      runSearch()
      render()
      return
    }
    state.loadError = error instanceof Error ? error.message : 'AI 搜索失败，请重试。'
    render()
  } finally {
    if (state.naturalSearchAbortController === controller) {
      state.naturalSearchAbortController = null
    }
  }
}
async function resolveCachedNaturalSearchPlan(
  query: string,
  planCacheKey: string,
  naturalSearch: typeof import('./natural-search.js'),
  runId: number
): Promise<{ plan: NaturalSearchPlan; canReuseResults: boolean }> {
  const localPlan = naturalSearch.buildLocalNaturalSearchPlan(query)
  const cachedPlan = state.naturalSearchPlanCache.get(planCacheKey)
  if (!cachedPlan || cachedPlan.source !== 'ai') {
    return { plan: localPlan, canReuseResults: false }
  }
  try {
    const naturalSearchAi = await loadNaturalSearchAiModule()
    const settings = await naturalSearchAi.loadNaturalSearchAiProviderSettings()
    if (state.searchRunId !== runId) {
      return { plan: localPlan, canReuseResults: false }
    }
    if (naturalSearchAi.hasConfiguredNaturalSearchAiProvider(settings)) {
      return { plan: cachedPlan, canReuseResults: true }
    }
  } catch {
    // Fall through to local parsing when provider settings cannot be read.
  }
  if (state.searchRunId !== runId) {
    return { plan: localPlan, canReuseResults: false }
  }
  state.naturalSearchPlanCache.delete(planCacheKey)
  state.naturalSearchAiConfigured = false
  state.naturalSearchAiConfigChecked = true
  state.naturalSearchEnabled = false
  state.naturalSearchError = ''
  void savePopupPreferences().catch(() => {})
  openAiProviderPromptDialog()
  return { plan: localPlan, canReuseResults: false }
}
async function resolveNaturalSearchPlan(
  query: string,
  normalizedQuery: string,
  naturalSearch: typeof import('./natural-search.js'),
  options: { signal?: AbortSignal | null; runId: number }
): Promise<NaturalSearchPlan> {
  const cacheKey = getNaturalSearchPlanCacheKey(normalizedQuery)
  const localPlan = naturalSearch.buildLocalNaturalSearchPlan(query)
  let settings
  try {
    const naturalSearchAi = await loadNaturalSearchAiModule()
    settings = await naturalSearchAi.loadNaturalSearchAiProviderSettings()
    if (state.searchRunId !== options.runId || options.signal?.aborted) {
      return localPlan
    }
  } catch (error) {
    if (
      state.searchRunId !== options.runId ||
      options.signal?.aborted
    ) {
      throw error
    }
    const naturalSearchAi = await loadNaturalSearchAiModule()
    if (state.searchRunId !== options.runId || options.signal?.aborted) {
      throw error
    }
    state.naturalSearchError = naturalSearchAi.normalizeNaturalSearchAiError(error)
    return localPlan
  }
  const naturalSearchAi = await loadNaturalSearchAiModule()
  if (state.searchRunId !== options.runId || options.signal?.aborted) {
    return localPlan
  }
  if (!naturalSearchAi.hasConfiguredNaturalSearchAiProvider(settings)) {
    state.naturalSearchAiConfigured = false
    state.naturalSearchAiConfigChecked = true
    state.naturalSearchEnabled = false
    state.naturalSearchError = ''
    void savePopupPreferences().catch(() => {})
    openAiProviderPromptDialog()
    throw new Error('ai-provider-not-configured')
  }
  state.naturalSearchAiConfigured = true
  state.naturalSearchAiConfigChecked = true
  const cachedPlan = state.naturalSearchPlanCache.get(cacheKey)
  if (cachedPlan) {
    return cachedPlan
  }
  try {
    const plan = await naturalSearchAi.requestNaturalSearchAiPlan({
      query,
      localPlan,
      settings,
      signal: options.signal
    })
    if (state.searchRunId !== options.runId || options.signal?.aborted) {
      return localPlan
    }
    state.naturalSearchError = ''
    state.naturalSearchPlanCache.set(cacheKey, plan)
    return plan
  } catch (error) {
    if (
      state.searchRunId !== options.runId ||
      options.signal?.aborted
    ) {
      throw error
    }
    state.naturalSearchError = naturalSearchAi.normalizeNaturalSearchAiError(error)
    return localPlan
  }
}
function render() {
  renderChrome()
  renderAutoAnalyzeStatus()
  renderSmartClassifier()
  renderMainContent()
  renderModals()
  flushPendingSearchActivation()
}

export function cancelPendingSearchActivation(): void {
  pendingSearchActivation = null
}

function isPopupSearchPending(): boolean {
  const queryText = state.searchQuery.trim()
  if (!queryText && !state.debouncedQuery) return false
  // Backspace can restore the previous text while its results are still cleared.
  if (state.searchTimer !== null || queryText !== state.debouncedQuery) return true
  const query = state.naturalSearchPlan?.query || parseSearchQuery(state.debouncedQuery)
  return state.searchMetadataPending || state.searchPending || state.naturalSearchPending || state.searchSnapshotFullTextPending ||
    (state.pinyinEnrichmentPending && requiresPinyinTokens(query))
}

function flushPendingSearchActivation(): void {
  const intent = pendingSearchActivation
  if (!intent) return
  if (
    intent.query !== state.searchQuery.trim() || intent.query !== state.debouncedQuery ||
    intent.folderId !== state.selectedFolderFilterId || hasOpenModal() || isPopupKeyboardHelpOpen() || isPopupSyncOpen() || isPopupInboxOpen() || isPopupReadLaterOpen() || isPopupAiContextPackOpen() || hasBlockingPopupActionPending()
  ) {
    cancelPendingSearchActivation()
    return
  }
  if (state.isLoading || isPopupSearchPending()) return
  if (state.searchPreparationError) { cancelPendingSearchActivation(); return }
  cancelPendingSearchActivation()
  const result = intent.bookmarkId
    ? state.searchResults.find((bookmark) => bookmark.id === intent.bookmarkId)
    : state.searchResults[0]
  if (result) activateBookmark(result.id, intent.disposition)
}
function renderChrome() {
  dispatchPopupChromeChange(getPopupChromeViewModel())
  renderSearchTools()
}

function hasBlockingMainError(): boolean {
  const hasQuery = Boolean(state.searchQuery.trim())
  if (hasQuery && state.searchPreparationError) {
    return true
  }
  if (!hasQuery && !state.isLoading && state.loadError) {
    const selectedFolder = getSelectedFolderNode()
    return state.selectedFolderFilterId
      ? !selectedFolder || !getFilteredBookmarks().length
      : !state.allBookmarks.length
  }
  return false
}

function getPopupChromeViewModel(): PopupChromeView {
  const naturalSearchPending = state.naturalSearchPending
  const viewCaptionPending = !state.viewNoticeMessage && isPopupSearchPending()
  return {
    loadError: hasBlockingMainError() ? '' : (state.searchPreparationError || state.loadError),
    search: {
      ariaLabel: getSearchInputAriaLabel(),
      clearVisible: Boolean(state.searchQuery),
      fallback: isNaturalSearchLocalFallback(),
      label: getNaturalSearchToggleText(),
      notConfigured: !state.naturalSearchAiConfigured && !state.naturalSearchEnabled,
      pending: naturalSearchPending,
      placeholder: getSearchInputPlaceholder(),
      pressed: state.naturalSearchEnabled,
      query: state.searchQuery,
      title: getNaturalSearchToggleTitle(naturalSearchPending)
    },
    viewCaption: getViewCaptionText(viewCaptionPending),
    viewCaptionPending
  }
}
function publishPopupSearchAutocompleteSource() {
  dispatchPopupSearchAutocompleteSource(
    buildSearchAutocompleteSource({
      bookmarks: state.allBookmarks,
      folders: state.allFolders.map((folder) => ({
        id: folder.id,
        title: folder.title,
        path: folder.path,
        count: popupFolderBookmarkCounts.get(folder.id) || 0
      })),
      tagIndex: state.searchTagIndex
    })
  )
}
function renderSearchTools() {
  const isNaturalPlan = state.naturalSearchPlan?.rawQuery === normalizeQuery(state.searchQuery)
  const parsed = isNaturalPlan ? state.naturalSearchPlan!.query : parseSearchQuery(state.searchQuery)
  const rawQuery = state.searchQuery
  const literalParsed = isNaturalPlan ? parseSearchQuery(rawQuery) : parsed
  const chips = parsed.chips
  dispatchPopupSearchChipsChange(
    chips.map((chip, index): PopupSearchChipView => {
      const literalChip = literalParsed.chips[index]
      let removeQuery: string | undefined
      if (literalChip && literalChip.kind === chip.kind && literalChip.value === chip.value) {
        const nextQuery = removeSearchChipFromQuery(rawQuery, index)
        if (nextQuery !== rawQuery) removeQuery = nextQuery
      }
      return {
        kind: String(chip.kind || ''),
        label: String(chip.label || ''),
        removeQuery,
        value: String(chip.value || '')
      }
    })
  )
}
function getSearchInputPlaceholder() {
  return state.naturalSearchEnabled ? 'AI 语义搜索' : '关键词搜索'
}
function getSearchInputAriaLabel() {
  return state.naturalSearchEnabled
    ? 'AI 语义搜索书签'
    : '关键词搜索书签标题、网址、标签或高级语法'
}
function isNaturalSearchLocalFallback() {
  return Boolean(state.naturalSearchEnabled && state.naturalSearchError)
}
function getNaturalSearchToggleText() {
  if (!state.naturalSearchEnabled) {
    return '语义'
  }
  if (state.naturalSearchPending) {
    return '思考中'
  }
  return 'AI'
}
function getNaturalSearchToggleTitle(isPending: boolean) {
  if (!state.naturalSearchEnabled) {
    return state.naturalSearchAiConfigured
      ? '开启 AI 语义搜索'
      : '需要先配置 AI 服务'
  }
  if (isPending) {
    return '正在用 AI 理解搜索意图，点击关闭'
  }
  return state.naturalSearchError || 'AI 已改写查询；点击关闭语义搜索'
}
// The pane header owns the current folder/result title and count. The caption
// only carries what the header cannot: transient notices, in-flight search
// state, and how a semantic query was interpreted.
function getViewCaptionText(pending: boolean): string {
  if (state.viewNoticeMessage) {
    return state.viewNoticeMessage
  }
  if (!state.searchQuery.trim()) return ''
  if (state.searchSnapshotFullTextPending) return '正文检索中…'
  if (state.naturalSearchEnabled) {
    return pending
      ? getNaturalSearchPendingCaption()
      : getNaturalSearchResultCaption()
  }
  return pending ? '本地搜索中…' : ''
}
function getNaturalSearchPendingCaption() {
  return 'AI 语义搜索解析中…'
}
function getNaturalSearchResultCaption() {
  const plan = state.naturalSearchPlan
  const modeLabel = plan?.source === 'ai' ? 'AI 改写后匹配' : '本地匹配'
  const statusLabel = getNaturalSearchStatusLabelFallback(plan)
  const detail = statusLabel.replace(/^(AI 解析|本地解析)(，)?/, '').trim()
  return detail ? `${modeLabel}，${detail}` : modeLabel
}
function getNaturalSearchStatusLabelFallback(plan: NaturalSearchPlan | null): string {
  if (!plan) {
    return '自然语言搜索'
  }
  const parts = [plan.source === 'ai' ? 'AI 解析' : '本地解析']
  if (plan.dateRange?.label) {
    parts.push(plan.dateRange.label)
  }
  const keywordSummary = getNaturalKeywordSummaryFallback(plan)
  if (keywordSummary) {
    parts.push(`关键词 ${keywordSummary}`)
  }
  const exclusionSummary = formatNaturalTermsFallback(plan.excludedTerms, 2)
  if (exclusionSummary) {
    parts.push(`排除 ${exclusionSummary}`)
  }
  return parts.join('，')
}
function getNaturalKeywordSummaryFallback(plan: NaturalSearchPlan): string {
  const excludedTerms = new Set(plan.excludedTerms)
  const terms = getQueryTerms(plan.highlightQuery)
    .filter((term) => !excludedTerms.has(term))
  return formatNaturalTermsFallback(terms, 3)
}
function formatNaturalTermsFallback(terms: string[], limit: number): string {
  const uniqueTerms = [...new Set(terms)]
  const visibleTerms = uniqueTerms
    .slice(0, Math.max(1, limit)).flatMap(term => { const mappedResult = cleanSmartText(term, 20); return mappedResult ? [mappedResult] : [] })
  if (!visibleTerms.length) {
    return ''
  }
  const suffix = uniqueTerms.length > visibleTerms.length ? ` 等 ${uniqueTerms.length} 个` : ''
  return `${visibleTerms.join(' / ')}${suffix}`
}
function showViewNotice(message: unknown, { durationMs = VIEW_NOTICE_MS } = {}) {
  const normalizedMessage = cleanViewNotice(message)
  if (!normalizedMessage) {
    return
  }
  clearViewNotice()
  state.viewNoticeMessage = normalizedMessage
  renderChrome()
  state.viewNoticeTimer = window.setTimeout(() => {
    if (state.viewNoticeMessage === normalizedMessage) {
      state.viewNoticeMessage = ''
      renderChrome()
    }
    state.viewNoticeTimer = null
  }, durationMs)
}
function showMutationNotice(message: string): void {
  showActivity({ type: 'success', message })
}

function clearViewNotice() {
  if (state.viewNoticeTimer) {
    window.clearTimeout(state.viewNoticeTimer)
    state.viewNoticeTimer = null
  }
  state.viewNoticeMessage = ''
}
function showMutationNoticeWithUndo({
  action,
  id,
  message,
  subject
}: {
  action: string
  id: string
  message: string
  subject?: string
}): void {
  showActivity({
    id,
    type: 'success',
    message,
    subject,
    action,
    actionLabel: '撤销'
  })
}
function cleanViewNotice(value: unknown): string {
  const text = String(value || '').replace(/\s+/g, ' ').trim()
  if (text.length <= 72) {
    return text
  }
  return `${text.slice(0, 71).trim()}…`
}
function getPopupActionKey(action: string, targetId: unknown = ''): string {
  return `${String(action || 'action')}:${String(targetId || 'global')}`
}
function isPopupActionPending(action: string, targetId: unknown = ''): boolean {
  // Rows ask for every action of every bookmark; skip building keys when idle.
  if (!state.pendingActionIds.size) return false
  return state.pendingActionIds.has(getPopupActionKey(action, targetId))
}
function setPopupActionPending(action: string, targetId: unknown, pending: boolean) {
  const key = getPopupActionKey(action, targetId)
  if (state.pendingActionIds.has(key) === Boolean(pending)) return
  if (pending) {
    state.pendingActionIds.add(key)
  } else {
    state.pendingActionIds.delete(key)
  }
  popupActionStateVersion += 1
}
function hasBlockingPopupActionPending() {
  for (const key of state.pendingActionIds) {
    if (
      key.startsWith('move:') ||
      key.startsWith('edit:') ||
      key.startsWith('delete:') ||
      key.startsWith('undo-delete:') ||
      key.startsWith('folder-') ||
      key.startsWith('batch-') ||
      key.startsWith('undo-') ||
      key.startsWith('save-current-page:')
    ) {
      return true
    }
  }
  return false
}
function renderSmartClassifier() {
  const currentUrl = String(state.currentTab?.url || '').trim()
  const status = getPopupSmartClassifierRenderStatus({
    currentTabHydrated: state.currentTabHydrated,
    currentUrl,
    isLoading: state.isLoading,
    smartStatus: state.smartStatus
  })

  dispatchPopupSmartClassifierChange(getPopupSmartClassifierViewModel(status))
}
function getPopupSmartClassifierViewModel(
  status: PopupSmartClassifierViewModel['status']
): PopupSmartClassifierViewModel {
  const step = normalizeSmartLoadingStep(state.smartStep)
  const targetProgress = getSmartProgressTarget(step)
  const progress = status === 'loading'
    ? getSmartDisplayProgress(state.smartProgressPercent, step)
    : targetProgress

  return {
    error: state.smartError || '',
    loadingLabel: getSmartLoadingLabel(),
    loadingProgress: progress,
    loadingStep: step,
    loadingStepCount: SMART_LOADING_STEP_COUNT,
    page: getPopupSmartPageViewModel(),
    permissionOrigins: Array.isArray(state.smartPermissionRequest?.origins)
      ? [...new Set(state.smartPermissionRequest.origins)].flatMap((combineValue, combineIndex, combineArray) => { if (!(Boolean)(combineValue)) return []; const combinedResult = (formatPermissionOrigin)(combineValue); return [combinedResult] })
      : [],
    recommendations: getPopupSmartRecommendationViewModels(),
    saved: state.smartSaved,
    saving: state.smartSaving,
    status,
    suggestedTitle: state.smartSuggestedTitle || getCurrentPageTitle()
  }
}

function getPopupSmartPageViewModel() {
  const title = getCurrentPageTitle()
  const url = String(state.currentTab?.url || '').trim()
  const favicon = String(state.currentTab?.favIconUrl || '')
  const bookmark = state.currentPageBookmarkId
    ? state.bookmarkMap.get(state.currentPageBookmarkId)
    : null
  const pagePolicy = getPopupCurrentPagePolicy(url)

  if (!pagePolicy.isWebPage) {
    return null
  }

  const sameDomain = countSameDomainBookmarks(url, state.allBookmarks)
  const sameDomainActive =
    sameDomain.count > 0 && isSiteFilterActiveInQuery(state.searchQuery, sameDomain.domain)
  const canReadLater = Boolean(normalizeReadLaterUrl(url))
  const readLaterQueued = Boolean(canReadLater && findActiveReadLaterMatch(url, popupReadLaterItems))

  if (!bookmark) {
    return {
      bookmarked: false,
      canClassify: pagePolicy.canClassify,
      canReadLater,
      classificationStatusTitle: pagePolicy.classificationMessage,
      fallbackIcon: getSmartFallbackIconLabel(title),
      favicon,
      matchedViaTrackingClean: false,
      pinLabel: '',
      pinPending: false,
      pinned: false,
      readLaterPending: popupReadLaterPending,
      readLaterQueued,
      sameDomain: sameDomain.domain,
      sameDomainActive,
      sameDomainCount: sameDomain.count,
      status: pagePolicy.canClassify ? '未保存' : '未保存，仅可手动保存',
      statusTitle: pagePolicy.classificationMessage,
      title
    }
  }

  const pinned = state.newTabPinnedIds.has(String(bookmark.id))
  const formattedPath = bookmark.path ? formatBookmarkPath(bookmark.path) : ''
  const baseStatus = formattedPath ? `已保存到 ${formattedPath}` : '已保存'
  return {
    bookmarked: true,
    canClassify: pagePolicy.canClassify,
    canReadLater,
    classificationStatusTitle: pagePolicy.classificationMessage,
    fallbackIcon: getSmartFallbackIconLabel(title),
    favicon,
    matchedViaTrackingClean: currentPageMatchedViaTrackingClean,
    pinLabel: pinned ? '已固定' : '固定',
    pinPending: isPopupActionPending('pin-newtab', bookmark.id),
    pinned,
    readLaterPending: popupReadLaterPending,
    readLaterQueued,
    sameDomain: sameDomain.domain,
    sameDomainActive,
    sameDomainCount: sameDomain.count,
    status: currentPageMatchedViaTrackingClean ? `${baseStatus} · 已去追踪` : baseStatus,
    statusTitle: currentPageMatchedViaTrackingClean
      ? `${formattedPath ? formattedPath + ' · ' : ''}已忽略追踪参数匹配到同源书签`
      : bookmark.path || '',
    title
  }
}

function getPopupSmartRecommendationViewModels() {
  const selectedId = state.smartSelectedRecommendationId
  return (state.smartRecommendations || []).map((recommendation) => {
    const path = recommendation.path || recommendation.title || ''
    const formattedPath = formatBookmarkPath(path) || path
    return {
      confidence: Math.round(Math.max(0, Math.min(Number(recommendation.confidence) || 0, 1)) * 100),
      id: String(recommendation.id || ''),
      isNew: recommendation.kind === 'new',
      scoreLabel: recommendation.scoreLabel,
      path: formattedPath || '未归档路径',
      reason: recommendation.reason,
      selected: recommendation.id === selectedId,
      title: recommendation.title || path || '未命名文件夹'
    }
  })
}
function renderMainContent({ preserveScroll, navigation }: { preserveScroll?: boolean; navigation?: 'repeat' } = {}) {
  const hasQuery = Boolean(state.searchQuery.trim())
  const pending = isPopupSearchPending()
  const showNaturalSearchSetup =
    state.naturalSearchSetupRequired &&
    !state.isLoading &&
    !pending &&
    !state.naturalSearchPending
  const showSearchLoading =
    hasQuery &&
    pending &&
    !state.searchResults.length &&
    !state.isLoading
  const showEmptySearch =
    hasQuery &&
    !pending &&
    !state.searchResults.length &&
    !state.isLoading
  const selectedFolder = getSelectedFolderNode()
  const showEmptyTree =
    !hasQuery &&
    !state.isLoading &&
    (state.selectedFolderFilterId
      ? !selectedFolder || !getFilteredBookmarks().length
      : !state.allBookmarks.length)
  const emptyState = getPopupEmptyStateViewModel({
    showEmptySearch,
    showEmptyTree,
    showNaturalSearchSetup
  })
  let mainState: PopupContentViewModel['mainState'] | undefined

  if (hasQuery && state.searchPreparationError) {
    mainState = {
      kind: 'error',
      title: '搜索暂不可用',
      label: state.searchPreparationError,
      actions: [
        { action: 'retry-load', label: '重试', primary: true },
        { action: 'clear-query', label: '清空搜索' }
      ]
    }
  } else if (!hasQuery && !state.isLoading && state.loadError && showEmptyTree) {
    mainState = {
      kind: 'error',
      title: '无法读取书签',
      label: state.loadError,
      actions: [{ action: 'retry-load', label: '重试', primary: true }]
    }
  } else if (!state.isLoading && showSearchLoading) {
    mainState = {
      kind: 'loading',
      label: state.naturalSearchEnabled ? '正在用 AI 理解搜索意图…' : '正在搜索书签…'
    }
  } else if (showNaturalSearchSetup) {
    mainState = {
      kind: 'natural-setup',
      state: emptyState
    }
  } else if (showEmptySearch) {
    mainState = {
      kind: 'search-empty',
      state: emptyState
    }
  } else if (showEmptyTree) {
    mainState = {
      kind: 'empty',
      state: emptyState
    }
  }

  // There is no scroll position to preserve until real content has appeared.
  // Reading scrollTop on the empty shell forces layout during controller boot.
  const shouldPreserveScroll = state.hasPresentedContent &&
    (preserveScroll ?? (isPopupSyncOpen() || isPopupInboxOpen() || isPopupAiContextPackOpen() || !hasQuery || Boolean(state.isLoading)))
  const hasSearchRows = hasQuery && !state.isLoading && !mainState
  const activeSearchResult = hasSearchRows ? state.searchResults[state.activeResultIndex] : null
  publishPopupSearchAccessibility({
    query: state.debouncedQuery,
    count: hasSearchRows ? state.searchResults.length : 0,
    activeId: activeSearchResult ? getPopupSearchResultId(activeSearchResult.id) : '',
    pending
  })
  replaceContentViewModel(getPopupContentViewModel({ loading: state.isLoading, mainState, searchMode: hasQuery }), {
    preserveScroll: shouldPreserveScroll,
    navigation
  })
}

function getPopupEmptyStateViewModel({
  showEmptySearch,
  showEmptyTree,
  showNaturalSearchSetup
}: {
  showEmptySearch: boolean
  showEmptyTree: boolean
  showNaturalSearchSetup: boolean
}): PopupEmptyStateViewModel {
  if (showNaturalSearchSetup) {
    return { kind: 'natural-setup' }
  }

  if (showEmptyTree) {
    const canSave = !isOptionsSurface() && !state.currentPageBookmarkId && isPopupWebPageUrl(state.currentTab?.url)
    const inFolder = Boolean(state.selectedFolderFilterId)
    const actions: PopupEmptyActionViewModel[] = []
    if (canSave) actions.push({ action: 'save-page', label: '保存当前页', primary: true })
    if (inFolder && state.allBookmarks.length) {
      actions.push({ action: 'clear-filter', label: '查看全部书签' })
    } else {
      actions.push({ action: 'open-backup', label: '导入书签' })
    }
    return {
      kind: 'library',
      title: inFolder ? '这个文件夹还没有书签' : '还没有书签',
      hint: canSave ? '保存当前网页，稍后就能在这里搜到它。'
        : state.allBookmarks.length ? '把书签移到这个文件夹，就能在这里看到它们。' : '可以在「数据与备份」中导入已有收藏。',
      actions
    }
  }

  if (!showEmptySearch) {
    return { kind: 'none' }
  }

  const naturalSearchActive = state.naturalSearchEnabled
  const hasFolderFilter = Boolean(state.selectedFolderFilterId)
  const title = naturalSearchActive
    ? (hasFolderFilter ? '当前文件夹未匹配 AI 语义条件' : '未找到符合 AI 语义条件的书签')
    : (hasFolderFilter ? '当前文件夹未找到相关书签' : '未找到相关书签')
  if (!naturalSearchActive) scheduleSearchRecovery()
  const actions: PopupEmptyActionViewModel[] = []
  let hint = '试试更短的关键词，或输入标题的拼音首字母。'
  if (searchRecovery) {
    hint = searchRecovery.description
    actions.push({
      action: searchRecovery.clearFolder ? 'clear-filter' : 'apply-recovery',
      label: searchRecovery.actionLabel,
      primary: true
    })
  } else if (hasFolderFilter) {
    hint = '可以保留搜索内容，查找其他文件夹。'
    actions.push({ action: 'clear-filter', label: '搜索全部书签', primary: true })
  } else if (naturalSearchActive) {
    hint = '可以用原来的关键词再找一次。'
    actions.push({ action: 'toggle-natural', label: '改用普通搜索', primary: true })
  } else if (parseSearchQuery(state.debouncedQuery).chips.length) {
    hint = '试试移除上方的一个筛选条件。'
  }
  actions.push({ action: 'clear-query', label: '清空搜索' })
  return {
    actions,
    hint,
    kind: 'search',
    title
  }
}
/**
 * 视图模型的结构等值比较。
 *
 * 这里原本是 `JSON.stringify(nextViewModel)` 再比字符串：为了判断「要不要重
 * 渲染」，先把整棵视图模型序列化一遍，代价比它想省下的渲染还大，而且每次
 * 都要分配一个大字符串。改成短路比较后语义不变（视图模型是可 JSON 序列化
 * 的纯数据），但遇到第一处差异就返回，且不产生中间字符串。
 */
function isSameContentViewModel(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true
  }
  if (typeof left !== typeof right || left === null || right === null) {
    return false
  }
  if (typeof left !== 'object') {
    return false
  }

  const leftIsArray = Array.isArray(left)
  if (leftIsArray !== Array.isArray(right)) {
    return false
  }

  if (leftIsArray) {
    const leftArray = left as unknown[]
    const rightArray = right as unknown[]
    if (leftArray.length !== rightArray.length) {
      return false
    }
    for (let index = 0; index < leftArray.length; index += 1) {
      if (!isSameContentViewModel(leftArray[index], rightArray[index])) {
        return false
      }
    }
    return true
  }

  const leftKeys = Object.keys(left as object)
  const rightKeys = Object.keys(right as object)
  if (leftKeys.length !== rightKeys.length) {
    return false
  }
  for (const key of leftKeys) {
    if (!Object.prototype.hasOwnProperty.call(right, key)) {
      return false
    }
    if (!isSameContentViewModel(
      (left as Record<string, unknown>)[key],
      (right as Record<string, unknown>)[key]
    )) {
      return false
    }
  }
  return true
}

function replaceContentViewModel(
  rawViewModel: PopupContentViewModel,
  { preserveScroll = false, navigation }: { preserveScroll?: boolean; navigation?: 'repeat' } = {}
) {
  const activeTagFilters = /[:：]/.test(state.searchQuery)
    ? parseSearchQuery(state.searchQuery).tagFilters
    : undefined
  const nextViewModel: PopupContentViewModel = activeTagFilters?.length
    ? { ...rawViewModel, activeTagFilters }
    : rawViewModel
  if (!nextViewModel.loading && ((nextViewModel.rows?.length ?? 0) || (nextViewModel.mainRows?.length ?? 0) || (nextViewModel.sidebarRows?.length ?? 0))) {
    state.hasPresentedContent = true
  }
  if (
    state.contentRenderedViewModel &&
    isSameContentViewModel(state.contentRenderedViewModel, nextViewModel)
  ) {
    return
  }

  state.contentRenderedViewModel = nextViewModel
  dispatchPopupContentChange(nextViewModel, { preserveScroll, navigation })
}

function renderSelection({
  preserveScroll = false, navigation
}: { preserveScroll?: boolean; navigation?: 'repeat' } = {}): void {
  const previous = state.contentRenderedViewModel as PopupContentViewModel | null
  if (!previous || previous.loading) {
    renderMainContent({ preserveScroll, navigation })
    return
  }
  const keyboardPane = state.keyboardPane
  const activeResultIndex = keyboardPane === 'bookmarks' ? state.activeResultIndex : -1
  const activeFolderIndex = keyboardPane === 'folders' ? state.activeFolderKeyboardIndex : -1
  const previousIndex = keyboardPane === 'folders' ? previous.activeFolderIndex : previous.activeResultIndex
  const index = keyboardPane === 'folders' ? activeFolderIndex : activeResultIndex
  const direction = previous.keyboardPane === keyboardPane && previousIndex !== undefined
    ? Math.sign(index - previousIndex) as -1 | 0 | 1 : 0
  if (previous.keyboardPane === keyboardPane && previous.activeResultIndex === activeResultIndex &&
    previous.activeFolderIndex === activeFolderIndex && getPopupContentSnapshot().navigation === navigation) return
  // Selection is two indices, not a new catalog, menus, concatenated rows or a
  // deep equality pass over thousands of bookmark and folder records.
  const next = { ...previous, keyboardPane, activeResultIndex, activeFolderIndex }
  state.contentRenderedViewModel = next
  if (state.debouncedQuery) {
    publishPopupSearchAccessibility({
      query: state.debouncedQuery, count: state.searchResults.length,
      activeId: activeResultIndex >= 0 ? getPopupSearchResultId(state.searchResults[activeResultIndex]?.id || '') : '',
      pending: isPopupSearchPending()
    })
  }
  dispatchPopupContentChange(next, { preserveScroll, navigation, selectionOnly: true, direction })
}

function getPopupContentViewModel({
  loading = false,
  mainState,
  searchMode
}: {
  loading?: boolean
  mainState?: PopupContentViewModel['mainState']
  searchMode: boolean
}): PopupContentViewModel {
  const selectedFolder = getSelectedFolderNode()
  const sidebarRows = getSidebarFolderRows()
  const currentRootTitle = selectedFolder ? (selectedFolder.title || '未命名文件夹') : '全部书签'
  const reorder = selectedFolder ? getPopupBookmarkReorderViewModel(selectedFolder) : undefined
  const folderFilter = getPopupFolderFilterViewModel(sidebarRows)
  const folderManagement = getPopupFolderManagementViewModel(selectedFolder)

  if (searchMode) {
    const mainRows = getSearchResultRows()
    const selection = getPopupSelectionViewModel(mainRows, false)
    return {
      activeResultIndex: state.keyboardPane === 'bookmarks' ? state.activeResultIndex : -1,
      activeFolderIndex: state.keyboardPane === 'folders' ? state.activeFolderKeyboardIndex : -1,
      emptyLabel: '未找到相关书签',
      folderFilter,
      folderManagement,
      keyboardPane: state.keyboardPane,
      loading,
      mainState,
      mainRows,
      meta: `${mainRows.length} 条`,
      mode: 'search',
      rows: mainRows,
      selection,
      sidebarRows,
      sidepanelFolderCollapsed: state.sidepanelFolderCollapsed,
      sidepanelFolderHeight: state.sidepanelFolderHeight,
      title: state.naturalSearchEnabled ? 'AI 匹配结果' : '搜索结果'
    }
  }

  const reorderActive = Boolean(reorder?.active)
  const mainRows = reorderActive && selectedFolder ? getBookmarkReorderRows(selectedFolder) : getTreeBookmarkRows()
  const selection = getPopupSelectionViewModel(mainRows, reorderActive)
  const previousView = state.contentRenderedViewModel
  const rows = previousView?.mode === 'tree' &&
    previousView.mainRows === mainRows && previousView.sidebarRows === sidebarRows
    ? previousView.rows
    : [...sidebarRows, ...mainRows]
  const directCount = folderManagement.directBookmarkCount
  const meta = reorderActive && reorder
    ? `${reorder.folderTitle}：${mainRows.length} 个直属书签`
    : selectedFolder && mainRows.length > directCount
      ? `${mainRows.length} 个书签 · 直属 ${directCount}`
      : `${mainRows.length} 个书签`
  return {
    activeResultIndex: state.keyboardPane === 'bookmarks' ? state.activeResultIndex : -1,
    activeFolderIndex: state.keyboardPane === 'folders' ? state.activeFolderKeyboardIndex : -1,
    emptyLabel: selectedFolder ? '当前文件夹下暂无书签' : '暂无书签',
    folderFilter,
    folderManagement,
    keyboardPane: state.keyboardPane,
    loading,
    mainState,
    mainRows,
    meta,
    mode: 'tree',
    reorder,
    rows,
    selection,
    sidebarRows,
    sidepanelFolderCollapsed: state.sidepanelFolderCollapsed,
    sidepanelFolderHeight: state.sidepanelFolderHeight,
    title: reorderActive ? '调整顺序' : currentRootTitle
  }
}

function getPopupFolderManagementViewModel(
  selectedFolder: chrome.bookmarks.BookmarkTreeNode | null | undefined
): NonNullable<PopupContentViewModel['folderManagement']> {
  const defaultCreateParentId = String(state.bookmarksBarNode?.id || getSidebarRootFolders()[0]?.id || '')
  if (!selectedFolder) {
    return {
      canCreate: Boolean(defaultCreateParentId),
      canManage: false,
      canSort: false,
      directBookmarkCount: 0,
      folderId: '',
      folderPath: '全部书签',
      folderTitle: '全部书签',
      isAllBookmarksScope: true,
      sortBusy: state.folderSortBusy
    }
  }
  const folderId = String(selectedFolder.id || '')
  const folderInfo = folderId ? state.folderMap.get(folderId) : null
  const directBookmarkCount = getDirectBookmarkRecords(selectedFolder).length
  const folderTitle = selectedFolder.title || folderInfo?.title || '未命名文件夹'
  const folderPath = folderInfo ? formatFolderPath(folderInfo, state.folderMap) || folderTitle : folderTitle
  const canManage = Boolean(selectedFolder && !isProtectedBookmarkFolder(selectedFolder))
  return {
    canCreate: Boolean(folderId),
    canManage,
    canSort: directBookmarkCount > 1,
    directBookmarkCount,
    folderId,
    folderPath,
    folderTitle,
    isAllBookmarksScope: false,
    sortBusy: state.folderSortBusy
  }
}

function getPopupSelectionViewModel(
  mainRows: readonly PopupContentMainRowViewModel[],
  reorderActive: boolean
): NonNullable<PopupContentViewModel['selection']> {
  const totalCount = mainRows.length
  let selectedCount = 0
  if (state.selectionMode && !reorderActive && state.selectedBookmarkIds.size) {
    for (const row of mainRows) {
      if (state.selectedBookmarkIds.has(row.bookmarkId)) {
        selectedCount += 1
      }
    }
  }
  return {
    active: Boolean(state.selectionMode && !reorderActive),
    allSelected: totalCount > 0 && selectedCount === totalCount,
    anchorId: state.selectionAnchorBookmarkId,
    busy: state.batchActionBusy,
    canEnter: !reorderActive && totalCount > 0,
    selectedCount,
    totalCount
  }
}

function getPopupFolderFilterViewModel(
  sidebarRows: PopupContentFolderRowViewModel[]
): NonNullable<PopupContentViewModel['folderFilter']> {
  const query = state.folderFilterQuery
  return {
    ariaLabel: '筛选文件夹',
    clearVisible: Boolean(query),
    focusRequestId: state.folderFilterFocusRequestId,
    focusSelect: state.folderFilterFocusSelect,
    placeholder: '筛选文件夹',
    query,
    // Only direct matches count: dimmed ancestors and the pinned root are tree
    // scaffolding, not results, so "N 个匹配文件夹" stays truthful.
    resultCount: query
      ? sidebarRows.filter((row) => !row.root && !row.dimmed).length
      : sidebarRows.length
  }
}

function getPopupBookmarkReorderViewModel(
  currentRoot: chrome.bookmarks.BookmarkTreeNode | null | undefined
): NonNullable<PopupContentViewModel['reorder']> {
  const directBookmarks = getDirectBookmarkRecords(currentRoot)
  const folderId = String(currentRoot?.id || '')
  const folderTitle = currentRoot?.title || '书签栏'
  const active = Boolean(
    state.bookmarkReorderMode &&
    folderId &&
    state.bookmarkReorderFolderId === folderId
  )

  return {
    active,
    announcement: active ? state.bookmarkReorderAnnouncement : '',
    busy: active && state.bookmarkReorderBusy,
    canEnter: directBookmarks.length > 1,
    directCount: directBookmarks.length,
    folderId,
    folderTitle
  }
}

function getSidebarRootFolders(): chrome.bookmarks.BookmarkTreeNode[] {
  const roots = (state.rawTreeRoot?.children || []).filter((node) => !node.url)
  if (roots.length) {
    return roots
  }
  return state.bookmarksBarNode ? [state.bookmarksBarNode] : []
}

function getSidebarFolderRows(): PopupContentFolderRowViewModel[] {
  const rootFolders = getSidebarRootFolders()
  if (!rootFolders.length) {
    return []
  }

  return sidebarFolderRowsCache.getRows(
    [
      state.rawTreeRoot,
      state.bookmarksBarNode,
      state.folderMap,
      popupFolderBookmarkCounts,
      state.allBookmarks.length,
      state.selectedFolderFilterId,
      getFolderFilterVisibility()
    ],
    () => buildFilteredSidebarFolderRows(rootFolders),
    -1
  )
}

function buildFilteredSidebarFolderRows(
  rootFolders: chrome.bookmarks.BookmarkTreeNode[]
): PopupContentFolderRowViewModel[] {
  const visibility = getFolderFilterVisibility()
  const allRow: PopupContentFolderRowViewModel = {
    active: !state.selectedFolderFilterId,
    canManage: false,
    dimmed: Boolean(visibility),
    keyboardActive: false,
    countLabel: String(state.allBookmarks.length),
    depth: 0,
    expanded: true,
    folderId: 'all',
    index: -1,
    kind: 'folder',
    root: true,
    subtitle: `全部书签 · ${state.allBookmarks.length} 个书签`,
    title: '全部书签',
    toggleLabel: '全部书签'
  }
  const treeRows = rootFolders.flatMap((rootFolder) => {
    if (visibility && !visibility.visible.has(String(rootFolder.id || ''))) {
      return []
    }
    return buildSidebarFolderRows(rootFolder, 0, visibility)
  })
  return [allRow, ...treeRows].map((row, index) => ({ ...row, index }))
}

/**
 * Which folder rows survive the filter. A folder stays visible when it matches
 * or when a descendant matches, so the tree keeps its hierarchy; only the
 * direct matches are undimmed. Returns null while the query is empty.
 */
function getFolderFilterVisibility(): (PopupFolderFilterVisibility & { query: string }) | null {
  const query = normalizeFolderFilterQuery(state.folderFilterQuery)
  const rootFolders = getSidebarRootFolders()
  if (!query || !rootFolders.length) {
    return null
  }

  const usesPinyin = folderFilterUsesPinyin(query)
  if (usesPinyin && !folderFilterPinyinModule) {
    void loadFolderFilterPinyin()
  }
  const dependencies = [
    state.rawTreeRoot,
    state.bookmarksBarNode,
    state.folderMap,
    query,
    usesPinyin ? folderFilterPinyinGeneration : 0
  ]
  if (
    folderFilterVisibility &&
    folderFilterVisibilityDependencies &&
    folderFilterVisibilityDependencies.length === dependencies.length &&
    dependencies.every((value, index) => Object.is(value, folderFilterVisibilityDependencies?.[index]))
  ) {
    return folderFilterVisibility
  }

  const syntheticRoot: chrome.bookmarks.BookmarkTreeNode = {
    id: 'all',
    title: '全部书签',
    syncing: false,
    children: rootFolders
  }
  const { matched, visible } = collectFolderFilterVisibility(syntheticRoot, (node) => {
    const nodeId = String(node?.id || '')
    if (nodeId === 'all') {
      return false
    }
    const folder = state.folderMap.get(nodeId)
    return folderFilterMatchesTarget(
      {
        normalizedPath: folder?.normalizedPath || normalizeText(node?.title || ''),
        normalizedTitle: folder?.normalizedTitle || normalizeText(node?.title || '')
      },
      query,
      usesPinyin ? getFolderFilterPinyinTokens(folder) : null
    )
  })
  folderFilterVisibilityDependencies = dependencies
  folderFilterVisibility = { matched, query, visible }
  return folderFilterVisibility
}

function getFolderFilterPinyinTokens(folder: FolderRecord | null | undefined): PopupFolderFilterTokens | null {
  if (!folder || !folderFilterPinyinModule) {
    return null
  }
  const cached = folderFilterPinyinCache.get(folder.id)
  if (cached !== undefined) {
    return cached
  }
  const tokens = folderFilterPinyinModule.buildPinyinTokensSync([folder.title, folder.path])
  const normalized = tokens.full.length || tokens.initials.length ? tokens : null
  if (folderFilterPinyinCache.size >= FOLDER_FILTER_PINYIN_CACHE_LIMIT) {
    folderFilterPinyinCache.clear()
  }
  folderFilterPinyinCache.set(folder.id, normalized)
  return normalized
}

function loadFolderFilterPinyin(): Promise<void> {
  folderFilterPinyinPromise ||= import('../shared/search/pinyin.js')
    .then((module) => {
      folderFilterPinyinModule = module
      folderFilterPinyinGeneration += 1
      folderFilterPinyinCache.clear()
      renderMainContent({ preserveScroll: true })
    })
    .catch((error) => {
      folderFilterPinyinPromise = null
      console.warn('[Curator] 文件夹拼音匹配加载失败', error)
    })
  return folderFilterPinyinPromise
}

function buildSidebarFolderRows(
  node: chrome.bookmarks.BookmarkTreeNode,
  depth: number,
  visibility: (PopupFolderFilterVisibility & { query: string }) | null
): PopupContentFolderRowViewModel[] {
  const children = Array.isArray(node.children) ? node.children : []
  const isExpanded = true
  const folderInfo = state.folderMap.get(node.id)
  const folderId = String(node.id || '')
  const toggleLabel = getPopupFolderToggleLabel(
    isExpanded ? '折叠文件夹' : '展开文件夹',
    folderInfo ? formatFolderPath(folderInfo, state.folderMap) || folderInfo.title : node.title
  )

  const currentRow: PopupContentRowViewModel = {
    active: state.selectedFolderFilterId === folderId,
    canManage: !isProtectedBookmarkFolder(node),
    dimmed: Boolean(visibility && !visibility.matched.has(folderId)),
    keyboardActive: false,
    countLabel: getSidebarFolderCountLabel(node, folderInfo, false),
    depth,
    expanded: isExpanded,
    folderId,
    index: -1,
    kind: 'folder',
    root: false,
    subtitle: describeFolder(folderInfo),
    title: node.title || '未命名文件夹',
    toggleLabel
  }

  const childRows = isExpanded
    ? children.flatMap((child) => {
        if (child.url) {
          return []
        }

        if (visibility && !visibility.visible.has(String(child.id || ''))) {
          return []
        }

        return buildSidebarFolderRows(child, depth + 1, visibility)
      })
    : []

  return [currentRow, ...childRows]
}

function getSidebarFolderCountLabel(
  node: chrome.bookmarks.BookmarkTreeNode | null | undefined,
  _folderInfo: FolderRecord | undefined,
  isPinnedRoot: boolean
): string {
  const folderId = String(node?.id || '')
  const count = isPinnedRoot
    ? state.allBookmarks.length
    : (popupFolderBookmarkCounts.get(folderId) || 0)
  return String(count)
}

function buildPopupFolderBookmarkCounts(
  bookmarks: PopupSearchBookmark[]
): Map<string, number> {
  const counts = new Map<string, number>()
  for (const bookmark of bookmarks) {
    for (const folderId of bookmark.ancestorIds) {
      counts.set(folderId, (counts.get(folderId) || 0) + 1)
    }
  }
  return counts
}

function getDirectBookmarkRecords(
  folderNode: chrome.bookmarks.BookmarkTreeNode | null | undefined
): PopupSearchBookmark[] {
  const bookmarks: PopupSearchBookmark[] = []
  for (const child of folderNode?.children || []) {
    if (!child.url) continue
    const bookmark = state.bookmarkMap.get(String(child.id || ''))
    if (bookmark) bookmarks.push(bookmark)
  }
  return bookmarks
}

function getBookmarkReorderRows(
  currentRoot = getCurrentTreeRoot()
): PopupContentBookmarkRowViewModel[] {
  const directBookmarks = getDirectBookmarkRecords(currentRoot)
  const directBookmarkById = new Map(directBookmarks.map((bookmark) => [String(bookmark.id), bookmark]))
  const orderedIds: string[] = []
  const orderedIdSet = new Set<string>()
  for (const bookmarkId of state.bookmarkReorderOrderIds) {
    if (!directBookmarkById.has(bookmarkId)) continue
    orderedIds.push(bookmarkId)
    orderedIdSet.add(bookmarkId)
  }
  for (const bookmark of directBookmarks) {
    const bookmarkId = String(bookmark.id)
    if (orderedIdSet.has(bookmarkId)) continue
    orderedIds.push(bookmarkId)
    orderedIdSet.add(bookmarkId)
  }
  state.bookmarkReorderOrderIds = orderedIds

  const rows: PopupContentBookmarkRowViewModel[] = []
  for (let index = 0; index < orderedIds.length; index += 1) {
    const bookmark = directBookmarkById.get(orderedIds[index])
    if (bookmark) rows.push(buildBookmarkRowViewModel(bookmark, 1, false, index))
  }
  return rows
}

function getTreeBookmarkRows(): PopupContentBookmarkRowViewModel[] {
  const selectedFolder = getSelectedFolderNode()
  const rootId = String(selectedFolder?.id || 'all')
  const bookmarks = getFilteredBookmarks()
  if (!bookmarks.length) {
    return []
  }
  const baseDepth = selectedFolder ? (state.folderMap.get(rootId)?.depth || 1) : 1
  return treeBookmarkRowsCache.getRows(
    [bookmarks, rootId, baseDepth, state.bookmarkMap, state.searchTagIndex, popupActionStateVersion, popupSelectionVersion, popupActivityVersion],
    () => bookmarks.map((bookmark, index) => {
      const depth = Math.max(1, Number(bookmark.ancestorIds?.length || baseDepth) - baseDepth + 1)
      return buildBookmarkRowViewModel(bookmark, depth, false, index)
    }),
    -1
  )
}

function clearPopupContentRowCaches(): void {
  treeBookmarkRowsCache.clear()
  searchResultRowsCache.clear()
  sidebarFolderRowsCache.clear()
  editFolderPickerCache = null
}

const EMPTY_ROW_TAGS: readonly string[] = Object.freeze([])
function getBookmarkRowTagsPreview(bookmarkId: unknown): readonly string[] {
  const id = String(bookmarkId || '').trim()
  if (!id || !state.searchTagIndex) return EMPTY_ROW_TAGS
  const tags = getEffectiveBookmarkTags(state.searchTagIndex.records?.[id])
  return tags.length ? tags : EMPTY_ROW_TAGS
}
function buildBookmarkRowViewModel(
  bookmark: PopupSearchBookmark,
  depth: number,
  active = false,
  index = -1
): PopupContentBookmarkRowViewModel {
  const labelSource = state.bookmarkMap.get(String(bookmark.id || ''))
  const selected = Boolean(state.selectionMode && state.selectedBookmarkIds.has(String(bookmark.id || '')))
  const notes = getBookmarkRowNotesPreview(bookmark.id)
  const tags = getBookmarkRowTagsPreview(bookmark.id)
  const openCount = Number(labelSource?.openCount ?? bookmark.openCount ?? 0)
  const memo = bookmarkRowMemos.get(bookmark)
  // Compared field by field: this runs for every row of large folders.
  if (
    memo &&
    memo.depth === depth &&
    memo.active === active &&
    memo.index === index &&
    memo.selected === selected &&
    memo.actionStateVersion === popupActionStateVersion &&
    memo.id === bookmark.id &&
    memo.title === bookmark.title &&
    memo.url === bookmark.url &&
    memo.displayUrl === bookmark.displayUrl &&
    memo.path === bookmark.path &&
    memo.parentId === bookmark.parentId &&
    memo.notes === notes &&
    memo.tagIndex === state.searchTagIndex &&
    memo.openCount === openCount &&
    memo.labelTitle === labelSource?.title &&
    memo.labelDisplayUrl === labelSource?.displayUrl
  ) {
    return memo.row
  }

  const row: PopupContentBookmarkRowViewModel = {
    active,
    bookmarkId: String(bookmark.id || ''),
    depth,
    displayUrl: bookmark.displayUrl || '',
    index,
    kind: 'bookmark',
    menu: buildActionMenuViewModel(bookmark.id),
    menuLabel: getBookmarkActionMenuLabel(bookmark),
    notes: notes || undefined,
    openCount: openCount > 0 ? openCount : undefined,
    parentId: String(bookmark.parentId || ''),
    path: getFormattedBookmarkPath(bookmark.path) || bookmark.path || '',
    selected,
    tags: tags.length ? tags : undefined,
    title: bookmark.title || '未命名书签',
    url: bookmark.url || ''
  }
  bookmarkRowMemos.set(bookmark, {
    row,
    depth,
    active,
    index,
    selected,
    actionStateVersion: popupActionStateVersion,
    id: bookmark.id,
    title: bookmark.title,
    url: bookmark.url,
    displayUrl: bookmark.displayUrl,
    path: bookmark.path,
    parentId: bookmark.parentId,
    notes,
    tags,
    tagIndex: state.searchTagIndex,
    openCount,
    labelTitle: labelSource?.title,
    labelDisplayUrl: labelSource?.displayUrl
  })
  return row
}

function getFormattedBookmarkPath(path: unknown): string {
  const key = String(path || '')
  let formatted = formattedBookmarkPathCache.get(key)
  if (formatted === undefined) {
    formatted = formatBookmarkPath(key)
    if (formattedBookmarkPathCache.size >= FORMATTED_BOOKMARK_PATH_CACHE_LIMIT) {
      formattedBookmarkPathCache.clear()
    }
    formattedBookmarkPathCache.set(key, formatted)
  }
  return formatted
}

function getSearchResultRows(): PopupContentSearchResultViewModel[] {
  const parsedHighlight = state.naturalSearchPlan?.query || parseSearchQuery(state.debouncedQuery)
  const highlightQuery = parsedHighlight.textTerms.join(' ')
  const literalKey = parsedHighlight.literalTerms.join('\u0000')
  const scopeFolderId = state.selectedFolderFilterId || ''
  return searchResultRowsCache.getRows(
    [state.searchResults, highlightQuery, literalKey, scopeFolderId, state.bookmarkMap, state.searchTagIndex, popupActionStateVersion, popupSelectionVersion, popupActivityVersion],
    () => state.searchResults.map((bookmark, index) => {
      const notes = getBookmarkRowNotesPreview(bookmark.id)
      const tags = getBookmarkRowTagsPreview(bookmark.id)
      const presentation = buildPopupSearchRowPresentation({
        title: bookmark.title || '未命名书签',
        url: bookmark.url || '',
        displayUrl: bookmark.displayUrl,
        path: bookmark.path,
        parentId: String(bookmark.parentId || ''),
        scopeFolderId,
        query: highlightQuery,
        literalTerms: parsedHighlight.literalTerms,
        matchEvidence: bookmark.matchEvidence,
        matchReasons: bookmark.matchReasons || []
      })
      const reasonTokens = presentation.reasonTokens
      const reasonTitle = Array.isArray(bookmark.matchReasons) && bookmark.matchReasons.length
        ? bookmark.matchReasons.join('；')
        : ''

      return {
        active: false,
        bookmarkId: String(bookmark.id || ''),
        depth: 0,
        displayUrl: bookmark.displayUrl || '',
        highlightQuery,
        index,
        kind: 'result',
        menu: buildActionMenuViewModel(bookmark.id),
        menuLabel: getBookmarkActionMenuLabel(bookmark),
        notes: notes || undefined,
        openCount: bookmark.openCount && bookmark.openCount > 0 ? bookmark.openCount : undefined,
        parentId: String(bookmark.parentId || ''),
        path: bookmark.path || '未归档路径',
        reasonLabel: reasonTokens.length ? `命中原因：${reasonTokens.join('、')}` : '',
        reasonTitle,
        reasonTokens,
        presentation,
        selected: Boolean(state.selectionMode && state.selectedBookmarkIds.has(String(bookmark.id || ''))),
        tags: tags.length ? tags : undefined,
        title: bookmark.title || '未命名书签',
        url: bookmark.url || ''
      }
    }),
    -1
  )
}
function getBookmarkActionMenuLabel(bookmark: { title?: string } | null | undefined) {
  const title = cleanSmartText(bookmark?.title || '未命名书签', 48)
  return `打开 ${title} 的操作菜单`
}
function getBookmarkActionTitle(bookmarkId: unknown) {
  const bookmark = state.bookmarkMap.get(String(bookmarkId || ''))
  return cleanSmartText(bookmark?.title || bookmark?.displayUrl || bookmarkId || '未命名书签', 48)
}
function formatBookmarkActionLabel(action: string, title: string) {
  return `${action}：${title || '未命名书签'}`
}
function getPopupFolderToggleLabel(action: string, folderPath: unknown) {
  const target = cleanSmartText(folderPath || '未命名文件夹', 72)
  return `${action}：${target || '未命名文件夹'}`
}
function buildActionMenuViewModel(bookmarkId: string): PopupActionMenuViewModel {
  const menuBusy = hasBlockingPopupActionPending()
  const copyBusy = isPopupActionPending('copy-url', bookmarkId)
  const openBusy = isPopupActionPending('open-current-tab', bookmarkId)
  const editBusy = isPopupActionPending('edit', bookmarkId)
  const deleteBusy = isPopupActionPending('delete', bookmarkId)
  const actionTitle = getBookmarkActionTitle(bookmarkId)
  const editLabel = formatBookmarkActionLabel('编辑书签', actionTitle)
  const copyLabel = formatBookmarkActionLabel('复制书签链接', actionTitle)
  const openLabel = formatBookmarkActionLabel('当前页打开书签', actionTitle)
  const deleteLabel = formatBookmarkActionLabel('删除书签', actionTitle)

  return {
    items: [
      {
        action: 'edit',
        ariaLabel: editLabel,
        bookmarkId: String(bookmarkId || ''),
        danger: false,
        disabled: menuBusy || editBusy,
        label: '编辑'
      },
      {
        action: 'copy-url',
        ariaLabel: copyLabel,
        bookmarkId: String(bookmarkId || ''),
        danger: false,
        disabled: copyBusy,
        label: '复制链接',
        feedback: popupCopyFeedback.get(String(bookmarkId))
      },
      {
        action: 'open-current-tab',
        ariaLabel: openLabel,
        bookmarkId: String(bookmarkId || ''),
        danger: false,
        disabled: menuBusy || openBusy,
        label: '当前页打开'
      },
      {
        action: 'delete',
        ariaLabel: deleteLabel,
        bookmarkId: String(bookmarkId || ''),
        danger: true,
        disabled: menuBusy || deleteBusy,
        label: '删除'
      }
    ]
  }
}
function renderModals() {
  if (hasOpenModal()) {
    closePopupQuicklinkBar({ restoreFocus: false })
    closePopupQuickTag()
    setPopupOpenTabsOpen(false)
    setPopupReadLaterOpen(false)
    closePopupAiContextPack()
  }
  const viewModel = getPopupModalsViewModel()
  // Release focus before React makes the outgoing surface inert and Base UI
  // hides the background. Saving a bookmark can also close the dialog here.
  if (viewModel.open !== getPopupModalsSnapshot().open) {
    const focused = document.activeElement
    if (focused instanceof HTMLElement && focused.closest(viewModel.open ? '#popup-app-shell' : '#modal-backdrop')) {
      focused.blur()
    }
  }
  popupActivities.pause('modal', viewModel.open)
  dispatchPopupModalsChange(viewModel)
}

function getPopupModalsViewModel(): PopupModalsView {
  return {
    error: state.modalError,
    errorAction: state.modalErrorAction,
    active: getActivePopupModal(),
    aiProvider: getAiProviderPromptModalView(),
    batchTag: getBatchTagModalView(),
    edit: getEditModalView(),
    folder: getFolderDialogView(),
    move: getMoveModalView(),
    open: hasOpenModal(),
    smartFolder: getSmartFolderModalView()
  }
}

function getActivePopupModal(): PopupModalsView['active'] {
  if (isMoveDialogOpen()) {
    return 'move'
  }
  if (state.folderDialogMode) {
    return 'folder'
  }
  if (state.smartFolderPickerOpen) {
    return 'smart-folder'
  }
  if (state.aiProviderPromptOpen) {
    return 'ai-provider'
  }
  if (state.batchTagTargetBookmarkIds.length) {
    return 'batch-tag'
  }
  if (state.editTargetBookmarkId) {
    return 'edit'
  }
  return null
}

function isMoveDialogOpen(): boolean {
  if (state.moveTargetMode === 'folder') {
    return Boolean(state.moveTargetFolderId && state.folderMap.has(state.moveTargetFolderId))
  }
  if (state.moveTargetMode === 'batch') {
    return state.moveTargetBookmarkIds.length > 0
  }
  return Boolean(state.moveTargetBookmarkId && state.bookmarkMap.has(state.moveTargetBookmarkId))
}

function getFolderDialogView(): PopupModalsView['folder'] {
  const mode = state.folderDialogMode
  if (!mode) {
    return {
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
    }
  }

  const targetNode = findNodeById(state.rawTreeRoot, state.folderDialogTargetId)
  const targetFolder = state.folderMap.get(state.folderDialogTargetId)
  const targetTitle = targetNode?.title || targetFolder?.title || '书签栏'
  const targetPath = targetFolder ? formatFolderPath(targetFolder, state.folderMap) || targetTitle : targetTitle
  const saving = state.folderDialogSaving || hasBlockingPopupActionPending()

  if (mode === 'delete') {
    const counts = countFolderSubtreeContents(targetNode)
    return {
      bookmarkCount: counts.bookmarkCount,
      error: state.folderDialogError,
      mode,
      open: true,
      parentChanged: false,
      parentPath: '',
      parentPickerOpen: false,
      parentQuery: '',
      saving,
      saveDisabled: saving || !targetNode || isProtectedBookmarkFolder(targetNode),
      saveLabel: saving ? '删除中…' : '确认删除',
      subfolderCount: counts.subfolderCount,
      targetPath,
      targetTitle,
      title: targetTitle
    }
  }

  const validation = validateFolderTitle(state.folderDialogTitle)
  const unchanged = mode === 'rename' && validation.ok && validation.title === targetTitle.trim()
  if (mode === 'create' && state.folderDialogPickerOpen) {
    dispatchPopupFolderPickerChange('folder-create', getCreateFolderParentPickerState())
  }
  return {
    bookmarkCount: 0,
    error: state.folderDialogError,
    mode,
    open: true,
    parentChanged: mode === 'create' && Boolean(
      state.folderDialogInitialTargetId &&
      state.folderDialogTargetId !== state.folderDialogInitialTargetId
    ),
    parentPath: mode === 'create' ? targetPath : '',
    parentPickerOpen: mode === 'create' && state.folderDialogPickerOpen,
    parentQuery: mode === 'create' ? state.folderDialogSearchQuery : '',
    saving,
    saveDisabled: saving || !validation.ok || unchanged,
    saveLabel: mode === 'create'
      ? (saving ? '创建中…' : '创建')
      : (saving ? '保存中…' : '保存'),
    subfolderCount: 0,
    targetPath,
    targetTitle,
    title: state.folderDialogTitle
  }
}

function getMoveModalView(): PopupModalsView['move'] {
  const createValidation = validateFolderTitle(state.moveCreateTitle)
  const createParentFolder = state.moveCreateParentId
    ? state.folderMap.get(state.moveCreateParentId)
    : null
  const createParentPath = createParentFolder
    ? formatFolderPath(createParentFolder, state.folderMap) || createParentFolder.title || '书签栏'
    : (state.bookmarksBarNode?.title || '书签栏')
  const createFields = {
    createError: state.moveCreateError,
    createOpen: state.moveCreateOpen,
    createParentId: state.moveCreateParentId,
    createParentPath,
    createSaveDisabled:
      state.moveCreateSaving ||
      hasBlockingPopupActionPending() ||
      !state.moveCreateParentId ||
      !createValidation.ok,
    createSaving: state.moveCreateSaving,
    createTitle: state.moveCreateTitle
  }
  if (state.moveTargetMode === 'folder') {
    const folderId = String(state.moveTargetFolderId || '')
    const folderNode = folderId ? findNodeById(state.rawTreeRoot, folderId) : null
    const folderInfo = folderId ? state.folderMap.get(folderId) : null
    if (folderNode && folderInfo) {
      dispatchPopupFolderPickerChange('move', getMoveFolderForFolderPickerState(folderNode))
    }
    return {
      ...createFields,
      busy: state.moveCreateSaving || isPopupActionPending('folder-move', folderId),
      cardLabel: '当前文件夹',
      heading: '移动文件夹',
      mode: 'folder',
      open: Boolean(folderNode && folderInfo),
      path: folderInfo ? formatFolderPath(folderInfo, state.folderMap) || folderInfo.title : '',
      query: state.moveSearchQuery,
      recommendations: folderNode
        ? computePopupMoveRecommendations(
            [],
            new Set([
              ...getMoveBlockedFolderIds(),
              String(folderNode.parentId || '')
            ].filter(Boolean))
          )
        : [],
      title: folderNode?.title || folderInfo?.title || ''
    }
  }
  if (state.moveTargetMode === 'batch') {
    const ids = state.moveTargetBookmarkIds.filter((id) => state.bookmarkMap.has(id))
    if (ids.length) {
      dispatchPopupFolderPickerChange('move', getBatchMoveFolderPickerState(ids))
    }
    const batchTargets = ids
      .map((id) => state.bookmarkMap.get(id))
      .filter((item): item is PopupSearchBookmark => Boolean(item))
    const firstBookmark = batchTargets[0] || null
    const parentIds = new Set(batchTargets.map((item) => String(item.parentId || '')))
    const sharedPath = parentIds.size === 1 && firstBookmark
      ? formatBookmarkPath(firstBookmark.path) || '未归档路径'
      : '来自多个文件夹'
    return {
      ...createFields,
      busy: state.moveCreateSaving || state.batchActionBusy,
      cardLabel: '批量移动',
      heading: '批量移动书签',
      mode: 'batch',
      open: ids.length > 0,
      path: sharedPath,
      query: state.moveSearchQuery,
      recommendations: computePopupMoveRecommendations(batchTargets),
      title: `已选择 ${ids.length} 个书签`
    }
  }
  const bookmark = state.moveTargetBookmarkId
    ? state.bookmarkMap.get(state.moveTargetBookmarkId)
    : null
  if (bookmark) {
    dispatchPopupFolderPickerChange('move', getMoveFolderPickerState(bookmark))
  }
  return {
    ...createFields,
    busy: state.moveCreateSaving || Boolean(bookmark && isPopupActionPending('move', bookmark.id)),
    cardLabel: '当前书签',
    heading: '移动书签',
    mode: 'bookmark',
    open: Boolean(bookmark),
    path: bookmark ? formatBookmarkPath(bookmark.path) || '未归档路径' : '',
    query: state.moveSearchQuery,
    recommendations: bookmark ? computePopupMoveRecommendations([bookmark]) : [],
    title: bookmark?.title || ''
  }
}

function getSmartFolderModalView(): PopupModalsView['smartFolder'] {
  if (state.smartFolderPickerOpen) {
    dispatchPopupFolderPickerChange('smart', getSmartFolderPickerState())
  }
  const folder = state.folderMap.get(state.smartFolderParentId)
  return {
    open: state.smartFolderPickerOpen,
    query: state.smartFolderSearchQuery,
    title: state.smartFolderDraftTitle,
    urlLabel: displayUrl(state.currentTab?.url || ''),
    selectedPath: folder ? formatFolderPath(folder, state.folderMap) || folder.title : '',
    error: state.smartFolderError || (!state.smartFolderDraftTitle.trim() ? '请输入书签名称' : ''),
    saving: state.smartSaving,
    saveDisabled: state.smartSaving || hasBlockingPopupActionPending() || !folder || !state.smartFolderDraftTitle.trim(),
   saveLabel: state.currentPageBookmarkId ? '保存更改' : '保存书签'
  }
}

function getAiProviderPromptModalView(): PopupModalsView['aiProvider'] {
  return {
    open: state.aiProviderPromptOpen
  }
}

function getEditModalView(): PopupModalsView['edit'] {
  const bookmark = state.editTargetBookmarkId
    ? state.bookmarkMap.get(state.editTargetBookmarkId)
    : null
  const open = Boolean(bookmark)
  if (!bookmark) {
    return {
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
      open,
      path: '',
      pathChanged: false,
      saveDisabled: true,
      saveLabel: '未修改',
      tagAlreadyAdded: '',
      tagCandidates: [],
      tagCreateCandidate: null,
      tagInput: '',
      tagLimitReached: false,
      tagsDisabled: false,
      title: '',
      titleDisabled: false,
      url: '',
      urlDisabled: false
    }
  }
  if (state.editDraftBookmarkId !== bookmark.id) {
    resetEditDraft(bookmark)
  }
  const draftFolder = state.editDraftParentId ? state.folderMap.get(state.editDraftParentId) : null
  const draftPath = draftFolder
    ? formatFolderPath(draftFolder, state.folderMap) || draftFolder.title
    : bookmark.path || '未归档路径'
  // Keep the current tree intact while the disclosure closes. Clearing it
  // changes the intrinsic height midway through the accordion transition.
  if (state.editFolderPickerOpen) {
    dispatchPopupFolderPickerChange('edit', getEditFolderPickerState(bookmark))
  }
  const bookmarkId = state.editTargetBookmarkId || state.editDraftBookmarkId
  const modalUndoPending = Boolean(
    state.modalErrorAction?.action === 'undo-edit-bookmark' &&
    state.modalErrorAction.activityId &&
    isPopupActionPending('undo-edit-bookmark', state.modalErrorAction.activityId)
  )
  const saving = state.editSaving || modalUndoPending || isPopupActionPending('edit', bookmarkId || '')
  const dirty = Boolean(state.editDraftDirty)
  const metadataLoaded = Boolean(state.editMetadataLoaded)
  const tagCandidateState = metadataLoaded
    ? collectTagInputCandidates(
        state.searchTagIndex,
        getEditBookmarkTagRecord(bookmark.id),
        state.editDraftManualTags,
        state.editDraftTagInput,
        40
      )
    : { candidates: [], createCandidate: null, alreadyAddedTag: '', limitReached: false }
  return {
    cancelDisabled: saving,
    closeDisabled: saving,
    dirty,
    folderPickerOpen: state.editFolderPickerOpen,
    folderQuery: state.editFolderSearchQuery,
    folderSearchDisabled: saving,
    manualTags: state.editDraftManualTags,
    metadataLoaded,
    notes: state.editDraftNotes,
    notesDisabled: saving || !metadataLoaded,
    open,
    path: draftPath || '未归档路径',
    pathChanged: state.editDraftParentId !== state.editDraftBaseParentId,
    saveDisabled: saving || !dirty,
   saveLabel: '保存',
    tagAlreadyAdded: tagCandidateState.alreadyAddedTag,
    tagCandidates: tagCandidateState.candidates,
    tagCreateCandidate: tagCandidateState.createCandidate,
    tagInput: state.editDraftTagInput,
    tagLimitReached: tagCandidateState.limitReached,
    tagsDisabled: saving || !metadataLoaded,
    title: state.editDraftTitle,
    titleDisabled: saving,
    url: state.editDraftUrl,
    urlDisabled: saving
  }
}

function getBookmarkRowNotesPreview(bookmarkId: unknown): string {
  const id = String(bookmarkId || '').trim()
  if (!id) return ''
  const rawNotes = state.searchTagIndex?.records?.[id]?.notes
  if (!rawNotes) return ''
  return rawNotes.replace(/\s+/g, ' ').trim()
}

function getEditBookmarkTagRecord(bookmarkId: unknown) {
  const id = String(bookmarkId || '').trim()
  if (!id) return null
  return state.searchTagIndex?.records?.[id] || null
}

function getBatchTagModalView(): PopupModalsView['batchTag'] {
  const bookmarkCount = state.batchTagTargetBookmarkIds.length
  const open = bookmarkCount > 0
  if (!open) {
    return {
      bookmarkCount: 0,
      error: '',
      input: '',
      libraryTags: [],
      open: false,
      saveDisabled: true,
      saveLabel: '添加标签',
      saving: false,
      tags: []
    }
  }

  const saving = state.batchTagSaving || state.batchActionBusy || hasBlockingPopupActionPending()
  const pendingTags = normalizeBookmarkTags([...state.batchTagDraftTags, state.batchTagInput])
  const query = normalizeText(state.batchTagInput)
  const libraryTags = collectBookmarkLibraryTags(state.searchTagIndex, 20).filter((tag) => {
    return !query || normalizeText(tag).includes(query)
  })

  return {
    bookmarkCount,
    error: state.batchTagError,
    input: state.batchTagInput,
    libraryTags,
    open: true,
    saveDisabled: saving || !pendingTags.length,
    saveLabel: saving ? '保存中…' : '添加标签',
    saving,
    tags: state.batchTagDraftTags
  }
}

function resetBatchTagDialogState(): void {
  state.batchTagTargetBookmarkIds = []
  state.batchTagDraftTags = []
  state.batchTagInput = ''
  state.batchTagError = ''
  state.batchTagSaving = false
}

function splitTagInputByDelimiters(value: string): { committed: string[]; remaining: string } {
  if (!/[,，、\n]/.test(value)) {
    return { committed: [], remaining: value }
  }
  const segments = value.split(/[,，、\n]/)
  const remaining = segments.pop() ?? ''
  return {
    committed: normalizeBookmarkTags(segments),
    remaining
  }
}

function applyUpdatedBookmarkTagIndexLocally(nextTagIndex: BookmarkTagIndex): void {
  state.searchTagIndex = nextTagIndex
  syncPopupQuickTagIndex(nextTagIndex)
  if (state.rawTreeRoot) {
    const catalog = buildBookmarkCatalogSnapshot({
      rootNode: state.rawTreeRoot,
      tagIndex: nextTagIndex,
      snapshotState: state.searchSnapshotState,
      includeFullText: false,
      extracted: popupBookmarkCatalog?.extracted || null
    })
    applyPopupIndexedBookmarkEnhancements(catalog)
  } else {
    clearPopupContentRowCaches()
    clearSearchCaches()
  }
  if (state.debouncedQuery) {
    runSearch()
  }
}

function resetEditDraft(bookmark: PopupSearchBookmark | null | undefined) {
  clearEditDiscardGuard()
  const metadataLoaded = state.searchTagIndex !== null
  const tagRecord = metadataLoaded ? getEditBookmarkTagRecord(bookmark?.id) : null
  const baseManualTags = [...(tagRecord?.manualTags || [])]
  const baseNotes = normalizeBookmarkNotes(tagRecord?.notes)
  const baseTitle = String(bookmark?.title || '')
  const baseUrl = String(bookmark?.url || '')
  const baseParentId = String(bookmark?.parentId || '')
  state.editDraftBookmarkId = String(bookmark?.id || '')
  state.editDraftBaseTitle = baseTitle
  state.editDraftBaseUrl = baseUrl
  state.editDraftBaseParentId = baseParentId
  state.editDraftTitle = baseTitle
  state.editDraftUrl = baseUrl
  state.editDraftParentId = baseParentId
  state.editMetadataLoaded = metadataLoaded
  state.editDraftBaseManualTags = baseManualTags
  state.editDraftBaseNotes = baseNotes
  state.editDraftManualTags = [...baseManualTags]
  state.editDraftTagInput = ''
  state.editDraftNotes = baseNotes
  state.editTagsDirty = false
  state.editNotesDirty = false
  state.editFolderPickerOpen = false
  state.editFolderSearchQuery = ''
  state.editDraftDirty = false
  state.editSaving = false
}
function clearEditDraft() {
  clearEditDiscardGuard()
  state.editDraftBookmarkId = ''
  state.editDraftBaseTitle = ''
  state.editDraftBaseUrl = ''
  state.editDraftBaseParentId = ''
  state.editDraftTitle = ''
  state.editDraftUrl = ''
  state.editDraftParentId = ''
  state.editMetadataLoaded = false
  state.editDraftBaseManualTags = []
  state.editDraftBaseNotes = ''
  state.editDraftManualTags = []
  state.editDraftTagInput = ''
  state.editDraftNotes = ''
  state.editTagsDirty = false
  state.editNotesDirty = false
  state.editFolderPickerOpen = false
  state.editFolderSearchQuery = ''
  state.editDraftDirty = false
  state.editSaving = false
}
function syncOpenEditModalBookmarkFields(): void {
  if (!state.editTargetBookmarkId || state.editSaving) {
    return
  }
  const targetId = String(state.editTargetBookmarkId)
  if (state.editDraftBookmarkId !== targetId) {
    return
  }
  const latestBookmark = state.bookmarkMap.get(targetId)
  if (!latestBookmark) {
    return
  }
  const synced = syncPopupEditBookmarkDraft(
    {
      baseTitle: state.editDraftBaseTitle,
      baseUrl: state.editDraftBaseUrl,
      baseParentId: state.editDraftBaseParentId,
      baseManualTags: state.editDraftBaseManualTags,
      baseNotes: state.editDraftBaseNotes,
      draftTitle: state.editDraftTitle,
      draftUrl: state.editDraftUrl,
      draftParentId: state.editDraftParentId,
      draftManualTags: state.editDraftManualTags,
      draftTagInput: state.editDraftTagInput,
      draftNotes: state.editDraftNotes,
      tagsDirty: state.editTagsDirty,
      notesDirty: state.editNotesDirty
    },
    {
      title: latestBookmark.title,
      url: latestBookmark.url,
      parentId: latestBookmark.parentId,
      syncBookmarkFields: true
    }
  )
  if (!synced.changed) {
    return
  }
  state.editDraftBaseTitle = synced.baseTitle
  state.editDraftBaseUrl = synced.baseUrl
  state.editDraftBaseParentId = synced.baseParentId
  state.editDraftTitle = synced.draftTitle
  state.editDraftUrl = synced.draftUrl
  state.editDraftParentId = synced.draftParentId
  state.editDraftDirty = isCurrentEditDraftDirty()
  editFolderPickerCache = null
  dispatchPopupFolderPickerChange('edit', getEditFolderPickerState(latestBookmark))
  renderModals()
}
function hydrateOpenEditModalMetadata(loadedTagIndex: BookmarkTagIndex | null): void {
  if (!loadedTagIndex || !state.editTargetBookmarkId || state.editSaving) {
    return
  }
  const targetId = String(state.editTargetBookmarkId)
  if (state.editDraftBookmarkId !== targetId) {
    return
  }
  const wasMetadataLoaded = Boolean(state.editMetadataLoaded)
  const loadedRecord = loadedTagIndex.records[targetId]
  const synced = syncPopupEditBookmarkDraft(
    {
      baseTitle: state.editDraftBaseTitle,
      baseUrl: state.editDraftBaseUrl,
      baseParentId: state.editDraftBaseParentId,
      baseManualTags: state.editDraftBaseManualTags,
      baseNotes: state.editDraftBaseNotes,
      draftTitle: state.editDraftTitle,
      draftUrl: state.editDraftUrl,
      draftParentId: state.editDraftParentId,
      draftManualTags: state.editDraftManualTags,
      draftTagInput: state.editDraftTagInput,
      draftNotes: state.editDraftNotes,
      tagsDirty: state.editTagsDirty,
      notesDirty: state.editNotesDirty
    },
    {
      manualTags: loadedRecord?.manualTags || [],
      notes: loadedRecord?.notes || '',
      syncMetadataFields: true
    }
  )
  state.editMetadataLoaded = true
  state.editDraftBaseManualTags = synced.baseManualTags
  state.editDraftBaseNotes = synced.baseNotes
  state.editDraftManualTags = synced.draftManualTags
  state.editDraftTagInput = synced.draftTagInput
  state.editDraftNotes = synced.draftNotes
  let clearedRetryError = false
  if (state.modalErrorAction?.action === 'retry-edit-metadata') {
    clearModalError()
    clearedRetryError = true
  }
  state.editDraftDirty = isCurrentEditDraftDirty()
  if (!wasMetadataLoaded || synced.changed || clearedRetryError) {
    renderModals()
  }
}
function updateEditDraftField(field: 'title' | 'url', value: string) {
  if (!state.editTargetBookmarkId || state.editSaving) {
    return
  }
  state.editDraftBookmarkId = String(state.editTargetBookmarkId)
  if (field === 'title') {
    state.editDraftTitle = value
  } else {
    state.editDraftUrl = value
  }
  state.editDraftDirty = isCurrentEditDraftDirty()
  clearEditDiscardGuard()
  renderModals()
}
function updateEditTagInput(value: string) {
  if (!state.editTargetBookmarkId || state.editSaving || !state.editMetadataLoaded) {
    return
  }
  state.editDraftBookmarkId = String(state.editTargetBookmarkId)
  state.editTagsDirty = true
  const { committed, remaining } = splitTagInputByDelimiters(value)
  if (committed.length) {
    state.editDraftManualTags = normalizeBookmarkTags([...state.editDraftManualTags, ...committed])
  }
  state.editDraftTagInput = remaining
  state.editDraftDirty = isCurrentEditDraftDirty()
  clearEditDiscardGuard()
  renderModals()
}
function commitEditTagInput() {
  if (!state.editTargetBookmarkId || state.editSaving || !state.editMetadataLoaded) {
    return
  }
  const pendingTags = normalizeBookmarkTags(state.editDraftTagInput)
  state.editDraftBookmarkId = String(state.editTargetBookmarkId)
  state.editTagsDirty = true
  if (pendingTags.length) {
    state.editDraftManualTags = normalizeBookmarkTags([...state.editDraftManualTags, ...pendingTags])
  }
  state.editDraftTagInput = ''
  state.editDraftDirty = isCurrentEditDraftDirty()
  clearEditDiscardGuard()
  renderModals()
}
function addEditManualTag(rawTag: string) {
  if (!state.editTargetBookmarkId || state.editSaving || !state.editMetadataLoaded) {
    return
  }
  const addedTags = normalizeBookmarkTags(rawTag)
  if (!addedTags.length) {
    return
  }
  state.editDraftBookmarkId = String(state.editTargetBookmarkId)
  state.editTagsDirty = true
  state.editDraftManualTags = normalizeBookmarkTags([...state.editDraftManualTags, ...addedTags])
  state.editDraftTagInput = ''
  state.editDraftDirty = isCurrentEditDraftDirty()
  clearEditDiscardGuard()
  renderModals()
}
function removeEditManualTag(rawTag: string) {
  if (!state.editTargetBookmarkId || state.editSaving || !state.editMetadataLoaded) {
    return
  }
  const targetKey = String(rawTag || '').trim().toLowerCase()
  if (!targetKey) {
    return
  }
  state.editDraftBookmarkId = String(state.editTargetBookmarkId)
  state.editTagsDirty = true
  state.editDraftManualTags = state.editDraftManualTags.filter(
    (tag) => tag.toLowerCase() !== targetKey
  )
  state.editDraftDirty = isCurrentEditDraftDirty()
  clearEditDiscardGuard()
  renderModals()
}
function updateEditNotes(value: string) {
  if (!state.editTargetBookmarkId || state.editSaving || !state.editMetadataLoaded) {
    return
  }
  state.editDraftBookmarkId = String(state.editTargetBookmarkId)
  state.editNotesDirty = true
  state.editDraftNotes = value
  state.editDraftDirty = isCurrentEditDraftDirty()
  clearEditDiscardGuard()
  renderModals()
}
function updateBatchTagInput(value: string) {
  if (!state.batchTagTargetBookmarkIds.length || state.batchTagSaving) {
    return
  }
  const { committed, remaining } = splitTagInputByDelimiters(value)
  if (committed.length) {
    state.batchTagDraftTags = normalizeBookmarkTags([...state.batchTagDraftTags, ...committed])
  }
  state.batchTagInput = remaining
  state.batchTagError = ''
  renderModals()
}
function commitBatchTagInput() {
  if (!state.batchTagTargetBookmarkIds.length || state.batchTagSaving) {
    return
  }
  const pendingTags = normalizeBookmarkTags(state.batchTagInput)
  if (pendingTags.length) {
    state.batchTagDraftTags = normalizeBookmarkTags([...state.batchTagDraftTags, ...pendingTags])
  }
  state.batchTagInput = ''
  state.batchTagError = ''
  renderModals()
}
function toggleBatchTag(rawTag: string) {
  if (!state.batchTagTargetBookmarkIds.length || state.batchTagSaving) {
    return
  }
  const normalizedTag = normalizeBookmarkTags(rawTag)[0]
  if (!normalizedTag) {
    return
  }
  const targetKey = normalizedTag.toLowerCase()
  const exists = state.batchTagDraftTags.some((tag) => tag.toLowerCase() === targetKey)
  state.batchTagDraftTags = exists
    ? state.batchTagDraftTags.filter((tag) => tag.toLowerCase() !== targetKey)
    : normalizeBookmarkTags([...state.batchTagDraftTags, normalizedTag])
  state.batchTagError = ''
  renderModals()
}
function removeBatchTag(rawTag: string) {
  if (!state.batchTagTargetBookmarkIds.length || state.batchTagSaving) {
    return
  }
  const targetKey = String(rawTag || '').trim().toLowerCase()
  if (!targetKey) {
    return
  }
  state.batchTagDraftTags = state.batchTagDraftTags.filter((tag) => tag.toLowerCase() !== targetKey)
  state.batchTagError = ''
  renderModals()
}
function clearEditDiscardGuard() {
  if (state.editDiscardTimer) {
    window.clearTimeout(state.editDiscardTimer)
    state.editDiscardTimer = null
  }
  state.editDiscardArmed = false
}
function shouldBlockDirtyEditClose() {
  if (!state.editTargetBookmarkId || !state.editDraftDirty) {
    return false
  }
  if (state.editDiscardArmed) {
    clearEditDiscardGuard()
    return false
  }
  state.editDiscardArmed = true
  showActivity({
    type: 'info',
    message: '编辑尚未保存，再次取消将放弃修改。'
  })
  state.editDiscardTimer = window.setTimeout(() => {
    state.editDiscardArmed = false
    state.editDiscardTimer = null
  }, 1800)
  return true
}
function isCurrentEditDraftDirty() {
  if (!state.editTargetBookmarkId || !state.bookmarkMap.has(state.editTargetBookmarkId)) {
    return false
  }
  return (
    getPopupEditBookmarkDraftState({
      bookmark: {
        title: state.editDraftBaseTitle,
        url: state.editDraftBaseUrl,
        parentId: state.editDraftBaseParentId,
        manualTags: state.editDraftBaseManualTags,
        notes: state.editDraftBaseNotes
      },
      draftTitle: state.editDraftTitle,
      draftUrl: state.editDraftUrl,
      draftParentId: state.editDraftParentId,
      draftManualTags: state.editDraftManualTags,
      draftTagInput: state.editDraftTagInput,
      draftNotes: state.editDraftNotes,
      metadataLoaded: state.editMetadataLoaded
    }).dirty
  )
}
function getMoveFolderPickerState(bookmark: PopupSearchBookmark): PopupFolderPickerState {
  const roots = (state.rawTreeRoot?.children || []).filter((node) => !node.url)
  const query = normalizeText(state.moveSearchQuery)
  const createParentId = state.moveCreateOpen ? state.moveCreateParentId : ''
  const treeOptions = roots.flatMap((node) => buildMoveFolderNodeViewModels(node, 0, query, bookmark, createParentId))

  return {
    empty: treeOptions.length ? null : { message: '未找到相关文件夹' },
    mode: 'move',
    query: state.moveSearchQuery,
    treeOptions
  }
}

function getMoveFolderForFolderPickerState(
  folderNode: chrome.bookmarks.BookmarkTreeNode
): PopupFolderPickerState {
  const roots = (state.rawTreeRoot?.children || []).filter((node) => !node.url)
  const query = normalizeText(state.moveSearchQuery)
  const blockedIds = collectFolderDescendantIds(folderNode)
  const currentParentId = String(folderNode.parentId || '')
  const busy = state.moveCreateSaving || isPopupActionPending('folder-move', String(folderNode.id || ''))
  const createParentId = state.moveCreateOpen ? state.moveCreateParentId : ''
  const treeOptions = roots.flatMap((node) =>
    buildGenericMoveFolderNodeViewModels(node, 0, query, {
      blockedIds,
      busy,
      createParentId,
      currentParentId
    })
  )
  return {
    empty: treeOptions.length ? null : { message: '未找到相关文件夹' },
    mode: 'move',
    query: state.moveSearchQuery,
    treeOptions
  }
}

function getBatchMoveFolderPickerState(bookmarkIds: readonly string[]): PopupFolderPickerState {
  const roots = (state.rawTreeRoot?.children || []).filter((node) => !node.url)
  const query = normalizeText(state.moveSearchQuery)
  const parentIds = new Set(bookmarkIds.map((id) => String(state.bookmarkMap.get(id)?.parentId || '')).filter(Boolean))
  const currentParentId = parentIds.size === 1 ? [...parentIds][0] : ''
  const createParentId = state.moveCreateOpen ? state.moveCreateParentId : ''
  const treeOptions = roots.flatMap((node) =>
    buildGenericMoveFolderNodeViewModels(node, 0, query, {
      blockedIds: new Set<string>(),
      busy: state.moveCreateSaving || state.batchActionBusy,
      createParentId,
      currentParentId
    })
  )
  return {
    empty: treeOptions.length ? null : { message: '未找到相关文件夹' },
    mode: 'move',
    query: state.moveSearchQuery,
    treeOptions
  }
}

function buildGenericMoveFolderNodeViewModels(
  node: chrome.bookmarks.BookmarkTreeNode,
  depth: number,
  query: string,
  options: {
    blockedIds: ReadonlySet<string>
    busy: boolean
    createParentId?: string
    currentParentId: string
  }
): PopupFolderTreeOptionViewModel[] {
  if (node.id === ROOT_ID) {
    return []
  }

  const folder = state.folderMap.get(node.id)
  if (!folder) {
    return []
  }

  const childFolders = (node.children || []).filter((child) => !child.url)
  const isFilterMode = Boolean(query)
  const childOptions = childFolders.flatMap((child) =>
    buildGenericMoveFolderNodeViewModels(child, depth + 1, query, options)
  )

  const matchesCurrent =
    !query ||
    folder.normalizedTitle.includes(query) ||
    folder.normalizedPath.includes(query)

  if (isFilterMode && !matchesCurrent && !childOptions.length) {
    return []
  }

  const folderId = String(node.id || '')
  const isExpanded = isFilterMode || state.moveExpandedFolders.has(folderId)
  const isBlocked = options.blockedIds.has(folderId)
  const inCreateMode = Boolean(options.createParentId)
  const isSelectedCreateParent = Boolean(inCreateMode && options.createParentId === folderId)
  const isCurrentFolder = !inCreateMode && Boolean(options.currentParentId && options.currentParentId === folderId)
  const folderPath = formatFolderPath(folder, state.folderMap) || folder.title || '未命名文件夹'
  const toggleLabel = getPopupFolderToggleLabel(isExpanded ? '折叠文件夹' : '展开文件夹', folderPath)
  const badges = isBlocked
    ? [{ label: '不可移入', muted: true }]
    : isSelectedCreateParent
      ? [{ label: '新建于此' }]
      : isCurrentFolder
        ? [{ label: '当前位置' }]
        : []

  return [
    {
      badges,
      depth,
      disabled: options.busy || isBlocked,
      expanded: isExpanded,
      hasChildren: Boolean(childFolders.length),
      id: folderId,
      mode: 'move',
      path: folderPath,
      rowCurrent: isSelectedCreateParent || isCurrentFolder,
      selected: isSelectedCreateParent || isCurrentFolder,
      title: folder.title || '未命名文件夹',
      toggleLabel
    },
    ...(isExpanded ? childOptions : [])
  ]
}

function getCreateFolderParentPickerState(): PopupFolderPickerState {
  const roots = (state.rawTreeRoot?.children || []).filter((node) => !node.url)
  const query = normalizeText(state.folderDialogSearchQuery)
  const treeOptions = roots.flatMap((node) => buildCreateFolderParentNodeViewModels(node, 0, query))
  return {
    empty: treeOptions.length ? null : { message: '未找到相关文件夹' },
    mode: 'folder-create',
    query: state.folderDialogSearchQuery,
    treeOptions
  }
}

function buildCreateFolderParentNodeViewModels(
  node: chrome.bookmarks.BookmarkTreeNode,
  depth: number,
  query: string
): PopupFolderTreeOptionViewModel[] {
  if (node.id === ROOT_ID) {
    return []
  }
  const folder = state.folderMap.get(node.id)
  if (!folder) {
    return []
  }
  const childFolders = (node.children || []).filter((child) => !child.url)
  const isFilterMode = Boolean(query)
  const childOptions = childFolders.flatMap((child) =>
    buildCreateFolderParentNodeViewModels(child, depth + 1, query)
  )
  const matchesCurrent =
    !query ||
    folder.normalizedTitle.includes(query) ||
    folder.normalizedPath.includes(query)
  if (isFilterMode && !matchesCurrent && !childOptions.length) {
    return []
  }
  const folderId = String(node.id || '')
  const isExpanded = isFilterMode || state.moveExpandedFolders.has(folderId)
  const isSelected = state.folderDialogTargetId === folderId
  const folderPath = formatFolderPath(folder, state.folderMap) || folder.title || '未命名文件夹'
  const toggleLabel = getPopupFolderToggleLabel(isExpanded ? '折叠文件夹' : '展开文件夹', folderPath)
  return [
    {
      badges: isSelected ? [{ label: '当前位置' }] : [],
      depth,
      disabled: state.folderDialogSaving,
      expanded: isExpanded,
      hasChildren: Boolean(childFolders.length),
      id: folderId,
      mode: 'folder-create',
      path: folderPath,
      rowCurrent: isSelected,
      selected: isSelected,
      title: folder.title || '未命名文件夹',
      toggleLabel
    },
    ...(isExpanded ? childOptions : [])
  ]
}

function getEditFolderPickerState(bookmark: PopupSearchBookmark): PopupFolderPickerState {
  const dependencies = [
    state.rawTreeRoot, state.folderMap, state.moveExpandedFolders,
    state.editFolderSearchQuery, state.editDraftParentId, state.editSaving,
    bookmark.id, bookmark.parentId, popupActionStateVersion
  ]
  if (editFolderPickerCache?.dependencies.every((value, index) => Object.is(value, dependencies[index]))) {
    return editFolderPickerCache.value
  }
  const roots = (state.rawTreeRoot?.children || []).filter((node) => !node.url)
  const query = normalizeText(state.editFolderSearchQuery)
  const treeOptions = roots.flatMap((node) => buildEditFolderNodeViewModels(node, 0, query, bookmark))

  const value: PopupFolderPickerState = {
    empty: treeOptions.length ? null : { message: '未找到相关文件夹' },
    mode: 'edit',
    query: state.editFolderSearchQuery,
    treeOptions
  }
  editFolderPickerCache = { dependencies, value }
  return value
}

function getSmartFolderPickerState(): PopupFolderPickerState {
  const roots = (state.rawTreeRoot?.children || []).filter((node) => !node.url)
  const query = normalizeText(state.smartFolderSearchQuery)
  const treeOptions = roots.flatMap((node) => buildSmartFolderNodeViewModels(node, 0, query))

  return {
    empty: treeOptions.length ? null : { message: '未找到相关文件夹' },
    mode: 'smart',
    query: state.smartFolderSearchQuery,
    treeOptions
  }
}

function buildSmartFolderNodeViewModels(
  node: chrome.bookmarks.BookmarkTreeNode,
  depth: number,
  query: string
): PopupFolderTreeOptionViewModel[] {
  if (node.id === ROOT_ID) {
    return []
  }

  const folder = state.folderMap.get(node.id)
  if (!folder) {
    return []
  }

  const childFolders = (node.children || []).filter((child) => !child.url)
  const isFilterMode = Boolean(query)
  const childOptions = childFolders.flatMap((child) => buildSmartFolderNodeViewModels(child, depth + 1, query))
  const matchesCurrent =
    !query ||
    folder.normalizedTitle.includes(query) ||
    folder.normalizedPath.includes(query)

  if (isFilterMode && !matchesCurrent && !childOptions.length) {
    return []
  }

  const isExpanded = isFilterMode || state.moveExpandedFolders.has(node.id)
  const saving = state.smartSaving || isPopupActionPending('save-current-page', node.id)
  const selected = state.smartFolderParentId === node.id
  const folderPath = formatFolderPath(folder, state.folderMap) || folder.title || '未命名文件夹'
  const toggleLabel = getPopupFolderToggleLabel(isExpanded ? '折叠文件夹' : '展开文件夹', folderPath)

  return [
    {
      badges: [],
      depth,
      disabled: saving,
      expanded: isExpanded,
      hasChildren: Boolean(childFolders.length),
      id: String(node.id || ''),
      mode: 'smart',
      path: folderPath,
      rowCurrent: selected,
      selected,
      title: folder.title || '未命名文件夹',
      toggleLabel
    },
    ...(isExpanded ? childOptions : [])
  ]
}

function buildMoveFolderNodeViewModels(
  node: chrome.bookmarks.BookmarkTreeNode,
  depth: number,
  query: string,
  bookmark: PopupSearchBookmark,
  createParentId = ''
): PopupFolderTreeOptionViewModel[] {
  if (node.id === ROOT_ID) {
    return []
  }

  const folder = state.folderMap.get(node.id)
  if (!folder) {
    return []
  }

  const childFolders = (node.children || []).filter((child) => !child.url)
  const isFilterMode = Boolean(query)
  const childOptions = childFolders.flatMap((child) =>
    buildMoveFolderNodeViewModels(child, depth + 1, query, bookmark, createParentId)
  )

  const matchesCurrent =
    !query ||
    folder.normalizedTitle.includes(query) ||
    folder.normalizedPath.includes(query)

  if (isFilterMode && !matchesCurrent && !childOptions.length) {
    return []
  }

  const isExpanded = isFilterMode || state.moveExpandedFolders.has(node.id)
  const folderId = String(node.id || '')
  const inCreateMode = Boolean(createParentId)
  const isSelectedCreateParent = Boolean(inCreateMode && createParentId === folderId)
  const isCurrentFolder = !inCreateMode && bookmark.parentId === folderId
  const moving = state.moveCreateSaving || isPopupActionPending('move', bookmark.id)
  const folderPath = formatFolderPath(folder, state.folderMap) || folder.title || '未命名文件夹'
  const toggleLabel = getPopupFolderToggleLabel(isExpanded ? '折叠文件夹' : '展开文件夹', folderPath)
  const badges = isSelectedCreateParent
    ? [{ label: '新建于此' }]
    : isCurrentFolder
      ? [{ label: '当前位置' }]
      : []

  return [
    {
      badges,
      depth,
      disabled: moving,
      expanded: isExpanded,
      hasChildren: Boolean(childFolders.length),
      id: folderId,
      mode: 'move',
      path: folderPath,
      rowCurrent: isSelectedCreateParent || isCurrentFolder,
      selected: isSelectedCreateParent || isCurrentFolder,
      title: folder.title || '未命名文件夹',
      toggleLabel
    },
    ...(isExpanded ? childOptions : [])
  ]
}

function buildEditFolderNodeViewModels(
  node: chrome.bookmarks.BookmarkTreeNode,
  depth: number,
  query: string,
  bookmark: PopupSearchBookmark
): PopupFolderTreeOptionViewModel[] {
  if (node.id === ROOT_ID) {
    return []
  }

  const folder = state.folderMap.get(node.id)
  if (!folder) {
    return []
  }

  const childFolders = (node.children || []).filter((child) => !child.url)
  const isFilterMode = Boolean(query)
  const childOptions = childFolders.flatMap((child) => buildEditFolderNodeViewModels(child, depth + 1, query, bookmark))

  const matchesCurrent =
    !query ||
    folder.normalizedTitle.includes(query) ||
    folder.normalizedPath.includes(query)

  if (isFilterMode && !matchesCurrent && !childOptions.length) {
    return []
  }

  const isExpanded = isFilterMode || state.moveExpandedFolders.has(node.id)
  const isSelectedFolder = state.editDraftParentId === node.id
  const isOriginalFolder = bookmark.parentId === node.id
  const saving = state.editSaving || isPopupActionPending('edit', bookmark.id)
  const folderPath = formatFolderPath(folder, state.folderMap) || folder.title || '未命名文件夹'
  const toggleLabel = getPopupFolderToggleLabel(isExpanded ? '折叠文件夹' : '展开文件夹', folderPath)

  return [
    {
      badges: !isSelectedFolder && isOriginalFolder ? [{ label: '原位置', muted: true }] : [],
      depth,
      disabled: saving,
      expanded: isExpanded,
      hasChildren: Boolean(childFolders.length),
      id: String(node.id || ''),
      mode: 'edit',
      path: folderPath,
      rowCurrent: isSelectedFolder,
      selected: isSelectedFolder,
      title: folder.title || '未命名文件夹',
      toggleLabel
    },
    ...(isExpanded ? childOptions : [])
  ]
}
function handleSmartClassifierAction(detail: PopupSmartClassifierActionDetail) {
  if (detail.action === 'current-page') {
    handleCurrentPageQuickAction(detail.currentPageAction || '', detail.returnFocusElement || null)
    return
  }
  if (detail.action === 'recommendation') {
    const nextRecommendationId = detail.recommendationId || ''
    if (nextRecommendationId !== state.smartSelectedRecommendationId) {
      state.smartSaved = false
    }
    state.smartSelectedRecommendationId = nextRecommendationId
    renderSmartClassifier()
    return
  }
  const action = detail.action || ''
  if (action === 'classify') {
    classifyCurrentPage()
    return
  }
  if (action === 'grant-permission') {
    grantSmartPermissionAndClassify()
    return
  }
  if (action === 'open-ai-settings') {
    void openSettingsPage('ai-provider')
    return
  }
  if (action === 'manual-folder') {
    openSmartFolderDialog(detail.returnFocusElement || null)
    return
  }
  if (action === 'reset') {
    resetSmartClassification()
    return
  }
  if (action === 'exit') {
    resetSmartClassification()
    return
  }
  if (action === 'save') {
    saveSmartRecommendation()
  }
}
async function toggleCurrentPageReadLater() {
  if (popupReadLaterPending) return
  const currentUrl = String(state.currentTab?.url || '').trim()
  if (!normalizeReadLaterUrl(currentUrl)) {
    showActivity({ type: 'error', message: '当前页面不支持稍后阅读。' })
    return
  }
  const session = popupSessionId
  popupReadLaterPending = true
  renderSmartClassifier()
  try {
    const existing = findActiveReadLaterMatch(currentUrl, popupReadLaterItems)
    if (existing) {
      const removed = await mutateReadLaterState((currentState) => ({
        nextState: removeReadLaterItem(currentState, existing.id),
        shouldPersist: true
      }))
      if (session !== popupSessionId || !popupControllerStarted) return
      if (!removed.ok) {
        console.warn('移出稍后阅读失败。', removed.error)
        showActivity({ type: 'error', message: '移出稍后阅读失败', detail: removed.error })
        return
      }
      popupReadLaterItems = removed.state.items
      showActivity({ id: 'popup-read-later', type: 'success', message: '已移出稍后阅读' })
      return
    }
    const cleanUrl = resolveCleanHttpUrl(currentUrl)
    const added = await enqueueReadLaterItem({
      url: cleanUrl,
      title: getCurrentPageTitle(),
      ...(state.currentPageBookmarkId ? { bookmarkId: state.currentPageBookmarkId } : {})
    })
    if (session !== popupSessionId || !popupControllerStarted) return
    if (!added.ok) {
      console.warn('加入稍后阅读失败。', added.error)
      showActivity({ type: 'error', message: '加入稍后阅读失败', detail: added.error })
      return
    }
    popupReadLaterItems = added.state.items
    showActivity({ id: 'popup-read-later', type: 'success', message: '已加入稍后阅读' })
  } catch (error) {
    if (session !== popupSessionId || !popupControllerStarted) return
    const detail = error instanceof Error && error.message.trim() ? error.message.trim() : '稍后阅读状态更新失败'
    console.warn('更新稍后阅读状态失败。', error)
    showActivity({ type: 'error', message: '稍后阅读操作失败', detail })
  } finally {
    if (session === popupSessionId) {
      popupReadLaterPending = false
      if (popupControllerStarted) renderSmartClassifier()
    }
  }
}
function handleCurrentPageQuickAction(action: string, returnFocusElement: HTMLElement | null = null) {
  if (action === 'filter-site') {
    const currentUrl = String(state.currentTab?.url || '').trim()
    const { domain, count } = countSameDomainBookmarks(currentUrl, state.allBookmarks)
    if (!domain || count === 0) return
    const { nextQuery } = toggleSiteDomainFilterQuery(state.searchQuery, domain)
    setPopupInboxOpen(false)
    setPopupOpenTabsOpen(false)
    setPopupReadLaterOpen(false)
    closePopupAiContextPack()
    closePopupQuicklinkBar({ restoreFocus: false })
    closePopupQuickTag()
    setSearchQuery(nextQuery, { immediate: true })
    return
  }
  if (action === 'toggle-read-later') {
    void toggleCurrentPageReadLater()
    return
  }
  const bookmarkId = state.currentPageBookmarkId
  if (action === 'save') {
    openSmartFolderDialog(returnFocusElement)
    return
  }
  if (!bookmarkId) {
    showActivity({ type: 'error', message: '当前页面尚未保存。' })
    return
  }
  if (action === 'edit') {
    openEditDialog(bookmarkId, returnFocusElement)
    return
  }
  if (action === 'pin-newtab') {
    void pinCurrentPageToNewTab(bookmarkId)
  }
}
function handleSmartClassifierTitleChange(detail: PopupSmartClassifierTitleChangeDetail) {
  state.smartSuggestedTitle = String(detail.title || '')
  state.smartSaved = false
}
function handleContentAction(detail: PopupContentActionDetail) {
  if (detail.action === 'interrupt-keyboard-navigation') {
    const result = queuedActiveResultIndex
    const folder = queuedActiveFolderIndex
    clearQueuedKeyboardNavigation(false)
    if (result !== null) {
      state.keyboardPane = 'bookmarks'
      state.activeResultIndex = result
      state.activeFolderKeyboardIndex = -1
    } else if (folder !== null) {
      state.keyboardPane = 'folders'
      state.activeFolderKeyboardIndex = folder
    }
    deferSearchAccelerationWarmup()
    if (state.contentRenderedViewModel) renderSelection({ preserveScroll: true })
    return
  }
  if (detail.action === 'enter-bookmark-reorder') {
    enterBookmarkReorderMode()
    return
  }
  if (detail.action === 'enter-selection-mode') {
    enterSelectionMode()
    return
  }
  if (detail.action === 'exit-selection-mode') {
    exitSelectionMode()
    return
  }
  if (detail.action === 'toggle-select-bookmark') {
    toggleBookmarkSelection(detail.bookmarkId || '', Boolean(detail.shiftKey))
    return
  }
  if (detail.action === 'swipe-select-bookmarks') {
    if (detail.swipeSelection) applyBookmarkSwipeSelection(detail.swipeSelection)
    return
  }
  if (detail.action === 'toggle-select-all') {
    toggleSelectAllVisibleBookmarks()
    return
  }
  if (detail.action === 'clear-selection') {
    clearBookmarkSelection()
    return
  }
  if (detail.action === 'filter-tag') {
    const tag = String(detail.value || '').trim()
    if (!tag) return
    const { nextQuery } = toggleTagSearchFilterQuery(state.searchQuery, tag)
    setPopupInboxOpen(false)
    setPopupOpenTabsOpen(false)
    setPopupReadLaterOpen(false)
    closePopupAiContextPack()
    closePopupQuicklinkBar({ restoreFocus: false })
    closePopupQuickTag()
    setSearchQuery(nextQuery, { immediate: true })
    return
  }
  if (detail.action === 'tag-index-updated' && detail.tagIndex) {
    applyUpdatedBookmarkTagIndexLocally(detail.tagIndex)
    render()
    return
  }
  if (detail.action === 'batch-move-selected') {
    openBatchMoveDialog(detail.returnFocusElement || null)
    return
  }
  if (detail.action === 'batch-tag-selected') {
    openBatchTagDialog(detail.returnFocusElement || null)
    return
  }
  if (detail.action === 'batch-open-group-selected') {
    void openSelectedBookmarksInTabGroup({ allowOverLimit: false })
    return
  }
  if (detail.action === 'batch-read-later-selected') {
    void addSelectedBookmarksToReadLater()
    return
  }
  if (detail.action === 'batch-ai-context-selected') {
    openSelectedBookmarksAiContextPack()
    return
  }
  if (detail.action === 'batch-copy-markdown-selected') {
    void copySelectedBookmarksMarkdown()
    return
  }
  if (detail.action === 'batch-delete-selected') {
    void deleteSelectedBookmarks()
    return
  }
  if (detail.action === 'folder-open-tab-group') {
    void openFolderBookmarksInTabGroup(detail.folderId || '')
    return
  }
  if (detail.action === 'folder-ai-context') {
    openFolderBookmarksAiContextPack(detail.folderId || '')
    return
  }
  if (detail.action === 'folder-copy-markdown') {
    void copyFolderBookmarksMarkdown(detail.folderId || '')
    return
  }
  if (detail.action === 'folder-save-window-tabs') {
    void saveWindowTabsToBookmarkFolder(detail.folderId || '')
    return
  }
  if (detail.action === 'folder-create') {
    openCreateFolderDialog(detail.folderId || '', detail.returnFocusElement || null)
    return
  }
  if (detail.action === 'folder-rename') {
    openRenameFolderDialog(detail.folderId || '', detail.returnFocusElement || null)
    return
  }
  if (detail.action === 'folder-move') {
    openMoveFolderDialog(detail.folderId || '', detail.returnFocusElement || null)
    return
  }
  if (detail.action === 'folder-delete') {
    openDeleteFolderDialog(detail.folderId || '', detail.returnFocusElement || null)
    return
  }
  if (detail.action === 'folder-sort' && detail.sortMode) {
    void sortFolderBookmarks(detail.folderId || '', detail.sortMode)
    return
  }
  if (detail.action === 'folder-filter-change') {
    setFolderFilterQuery(String(detail.value || ''))
    return
  }
  if (detail.action === 'clear-folder-filter') {
    clearFolderFilterQuery({ focus: true })
    return
  }
  if (detail.action === 'focus-folder-filter') {
    focusFolderFilter({ select: Boolean(detail.value) })
    return
  }
  if (detail.action === 'folder-filter-escape') {
    if (state.folderFilterQuery) {
      clearFolderFilterQuery()
      return
    }
    // Empty field: leave the filter and return to the bookmark list.
    exitFolderFilterToBookmarks()
    switchKeyboardToBookmarks()
    return
  }
  if (detail.action === 'folder-filter-apply') {
    applyFolderFilterKeyboardHighlight()
    return
  }
  if (detail.action === 'folder-filter-move') {
    if (detail.exitOnEmpty && !state.folderFilterQuery) {
      if (Number(detail.index) < 0) {
        focusSearchInput()
        return
      }
      exitEmptyFolderFilterToTree(Number(detail.index))
      return
    }
    moveFolderFilterHighlight(Number(detail.index), detail.repeat)
    return
  }
  if (detail.action === 'exit-bookmark-reorder') {
    exitBookmarkReorderMode()
    return
  }
  if (detail.action === 'reorder-bookmark') {
    void reorderBookmarkWithinCurrentFolder(detail.bookmarkId || '', Number(detail.index))
    return
  }
  if (detail.action === 'filter-folder') {
    const folderId = detail.folderId || ''
    applyFolderFilter(folderId === 'all' ? null : folderId, { focusSearch: false })
    return
  }
  if (detail.action === 'keyboard-navigate') {
    handlePopupNavigationKey(detail.menuAction || '', { repeat: detail.repeat })
    return
  }
  if (detail.action === 'set-active-folder') {
    activateFolderKeyboardIndex(Number(detail.index))
    return
  }
  if (detail.action === 'set-active-result') {
    activateResultKeyboardIndex(Number(detail.index))
    return
  }
  if (detail.action === 'toggle-folder') {
    toggleFolder(detail.folderId || '')
    return
  }
  if (detail.action === 'expand-folder-for-drop') {
    const folderId = String(detail.folderId || '').trim()
    if (folderId && !state.expandedFolders.has(folderId)) {
      state.expandedFolders.add(folderId)
      renderMainContent({ preserveScroll: true })
    }
    return
  }
  if (detail.action === 'move-bookmarks-to-folder') {
    const bookmarkIds = Array.isArray(detail.bookmarkIds) ? detail.bookmarkIds : []
    const targetFolderId = String(detail.folderId || '').trim()
    if (bookmarkIds.length > 0 && targetFolderId) {
      void moveBookmarksToFolder(bookmarkIds, targetFolderId, {
        closeDialog: false,
        exitSelection: state.selectionMode
      })
    }
    return
  }
  if (detail.action === 'update-sidepanel-folder-prefs') {
    let changed = false
    if (typeof detail.collapsed === 'boolean' && detail.collapsed !== state.sidepanelFolderCollapsed) {
      state.sidepanelFolderCollapsed = detail.collapsed
      changed = true
    }
    if (detail.height !== undefined) {
      const nextHeight = detail.height === null
        ? null
        : clampSidepanelFolderHeight(detail.height, typeof window !== 'undefined' ? window.innerHeight : undefined)
      if (nextHeight !== state.sidepanelFolderHeight) {
        state.sidepanelFolderHeight = nextHeight
        changed = true
      }
    }
    if (changed) {
      popupPreferencesVersion += 1
      renderMainContent({ preserveScroll: true })
      void savePopupPreferences().catch((error) => {
        console.error('[Curator] 保存侧边栏文件夹布局偏好失败', error)
      })
    }
    return
  }
  if (detail.action === 'menu-action') {
    const bookmarkId = detail.bookmarkId || ''
    const action = detail.menuAction || ''
    if (action === 'open-background') {
      void openBookmark(bookmarkId, true)
      return
    }
    if (action === 'edit') {
      openEditDialog(bookmarkId, detail.returnFocusElement)
      return
    }
    if (action === 'move') {
      openMoveDialog(bookmarkId, detail.returnFocusElement)
      return
    }
    if (action === 'copy-url') {
      void copyBookmarkUrl(bookmarkId)
      return
    }
    if (action === 'copy-markdown') {
      void copyBookmarkMarkdown(bookmarkId)
      return
    }
    if (action === 'read-later') {
      void addBookmarkToReadLater(bookmarkId)
      return
    }
    if (action === 'open-current-tab') {
      void openBookmarkInCurrentTab(bookmarkId)
      return
    }
    if (action === 'delete') {
      void deleteBookmark(bookmarkId)
    }
    return
  }
  if (detail.action === 'open-bookmark') {
    void openBookmark(detail.bookmarkId || '')
    return
  }
  if (detail.action === 'locate-bookmark-folder') {
    locateBookmarkFolder(detail.bookmarkId || '')
    return
  }
  if (detail.action === 'select-bookmark-from-context') {
    enterSelectionModeWithBookmark(detail.bookmarkId || '')
    return
  }
  if (detail.action === 'empty-action') {
    handleEmptySearchAction(detail.emptyAction || '')
  }
}
function handleEmptySearchAction(action: string) {
  if (action === 'save-page') {
    if (!state.currentPageBookmarkId) openSmartFolderDialog()
    return
  }
  if (action === 'open-backup') {
    void openSettingsPage('backup')
    return
  }
  if (action === 'retry-load') {
    void refreshData({ preserveSearch: true })
    return
  }
  if (action === 'clear-query') {
    setSearchQuery('', { immediate: true })
    showViewNotice('已清空搜索')
    focusSearchInput()
    return
  }
  if (action === 'clear-filter') {
    clearFolderFilter()
    return
  }
  if (action === 'apply-recovery') {
    if (!searchRecovery || recoveryRunId !== state.searchRunId || isPopupSearchPending()) return
    setSearchQuery(searchRecovery.query, { immediate: true })
    focusSearchInput()
    return
  }
  if (action === 'toggle-natural') {
    void toggleNaturalLanguageSearch()
    return
  }
  if (action === 'open-ai-settings') {
    closeDialogs({ force: true })
    void openSettingsPage('ai-provider')
    return
  }
  if (action === 'dismiss-natural-setup') {
    state.naturalSearchSetupRequired = false
    state.naturalSearchEnabled = false
    render()
    focusSearchInput()
  }
}
function handleFolderPickerAction(detail: PopupFolderPickerActionDetail) {
  if (!detail.mode || !detail.folderId) {
    return
  }

  if (detail.mode === 'move') {
    handleMoveFolderPickerAction(detail)
    return
  }
  if (detail.mode === 'smart') {
    handleSmartFolderPickerAction(detail)
    return
  }
  if (detail.mode === 'folder-create') {
    handleCreateFolderParentPickerAction(detail)
    return
  }
  handleEditFolderPickerAction(detail)
}

function handleModalAction(detail: PopupModalActionDetail) {
  const action = String(detail.action || '')
  const value = String(detail.value || '')
  if (
    (action.endsWith('-change') || action.startsWith('save-')) &&
    !(action.endsWith('-change') && state.modalErrorAction?.action === 'retry-edit-metadata')
  ) {
    clearModalError()
  }

  if (action === 'modal-error-action') {
    handleModalErrorAction()
    return
  }
  if (action === 'close') {
    closeDialogs()
    return
  }
  if (action === 'open-ai-settings') {
    closeDialogs({ force: true })
    void openSettingsPage('ai-provider')
    return
  }
  if (action === 'move-query-change') {
    state.moveSearchQuery = value
    renderModals()
    return
  }
  if (action === 'move-create-open') {
    if (state.moveCreateSaving || hasBlockingPopupActionPending()) return
    state.moveCreateOpen = true
    state.moveCreateTitle = state.moveSearchQuery.trim()
    state.moveSearchQuery = ''
    state.moveCreateParentId = resolveDefaultMoveCreateParentId()
    state.moveCreateError = ''
    clearModalError()
    renderModals()
    return
  }
  if (action === 'move-create-close') {
    if (state.moveCreateSaving) return
    resetMoveCreateState()
    renderModals()
    return
  }
  if (action === 'move-create-title-change') {
    if (!state.moveCreateOpen || state.moveCreateSaving) return
    state.moveCreateTitle = value
    state.moveCreateError = ''
    renderModals()
    return
  }
  if (action === 'move-create-submit') {
    void createFolderAndMove()
    return
  }
  if (action === 'folder-title-change') {
    if (!state.folderDialogMode || state.folderDialogSaving) return
    state.folderDialogTitle = value
    state.folderDialogError = ''
    renderModals()
    return
  }
  if (action === 'folder-parent-picker-toggle') {
    if (state.folderDialogMode !== 'create' || state.folderDialogSaving) return
    state.folderDialogPickerOpen = !state.folderDialogPickerOpen
    if (!state.folderDialogPickerOpen) {
      state.folderDialogSearchQuery = ''
    }
    renderModals()
    return
  }
  if (action === 'folder-parent-query-change') {
    if (state.folderDialogMode !== 'create' || state.folderDialogSaving) return
    state.folderDialogSearchQuery = value
    renderModals()
    return
  }
  if (action === 'save-folder-dialog') {
    void saveFolderDialog()
    return
  }
  if (action === 'smart-folder-query-change') {
    if (!state.smartFolderPickerOpen || state.smartSaving) return
    state.smartFolderSearchQuery = value
    renderModals()
    return
  }
  if (action === 'smart-folder-title-change') {
    if (!state.smartFolderPickerOpen || state.smartSaving) return
    state.smartFolderDraftTitle = value
    state.smartFolderError = ''
    renderModals()
    return
  }
  if (action === 'save-smart-folder') {
    if (!state.smartFolderPickerOpen || getSmartFolderModalView().saveDisabled) return
    void saveCurrentPageViaWorker(
      { parentId: state.smartFolderParentId },
      { title: state.smartFolderDraftTitle }
    )
    return
  }
  if (action === 'edit-folder-query-change') {
    state.editFolderSearchQuery = value
    renderModals()
    return
  }
  if (action === 'edit-title-change') {
    updateEditDraftField('title', value)
    return
  }
  if (action === 'edit-url-change') {
    updateEditDraftField('url', value)
    return
  }
  if (action === 'edit-tag-input-change') {
    updateEditTagInput(value)
    return
  }
  if (action === 'edit-tag-commit') {
    commitEditTagInput()
    return
  }
  if (action === 'edit-tag-add') {
    addEditManualTag(value)
    return
  }
  if (action === 'edit-tag-remove') {
    removeEditManualTag(value)
    return
  }
  if (action === 'edit-notes-change') {
    updateEditNotes(value)
    return
  }
  if (action === 'edit-folder-picker-change') {
    setEditFolderPickerOpen(value === 'true')
    return
  }
  if (action === 'edit-toggle-folder-picker') {
    setEditFolderPickerOpen(!state.editFolderPickerOpen)
    return
  }
  if (action === 'save-edit') {
    void saveEditedBookmark()
    return
  }
  if (action === 'batch-tag-input-change') {
    updateBatchTagInput(value)
    return
  }
  if (action === 'batch-tag-commit') {
    commitBatchTagInput()
    return
  }
  if (action === 'batch-tag-toggle') {
    toggleBatchTag(value)
    return
  }
  if (action === 'batch-tag-remove') {
    removeBatchTag(value)
    return
  }
  if (action === 'save-batch-tag') {
    void applyBatchTagsToSelectedBookmarks()
    return
  }
}

function handleModalErrorAction(): void {
  const modalAction = state.modalErrorAction
  if (!modalAction || modalAction.disabled) {
    return
  }
  if (modalAction.action === 'retry-edit-metadata') {
    loadEditModalMetadata()
    return
  }
  if (modalAction.action === 'undo-edit-bookmark' && modalAction.activityId) {
    void undoEditBookmark(
      {
        id: modalAction.activityId,
        type: 'error',
        message: state.modalError || '撤销修改',
        action: 'undo-edit-bookmark',
        actionLabel: modalAction.label
      },
      { fromModal: true }
    )
  }
}

function handleMoveFolderPickerAction(detail: PopupFolderPickerActionDetail) {
  if (detail.action === 'toggle' && !state.moveSearchQuery.trim()) {
    toggleMoveFolder(detail.folderId)
    return
  }
  if (detail.action === 'select') {
    if (state.moveCreateOpen) {
      if (state.moveCreateSaving || !state.folderMap.has(detail.folderId) || detail.folderId === ROOT_ID) {
        return
      }
      if (getMoveBlockedFolderIds().has(detail.folderId)) {
        return
      }
      state.moveCreateParentId = detail.folderId
      state.moveCreateError = ''
      renderModals()
      return
    }
    if (state.moveTargetMode === 'folder') {
      void moveFolderToParent(detail.folderId)
      return
    }
    if (state.moveTargetMode === 'batch') {
      void moveSelectedBookmarksToFolder(detail.folderId)
      return
    }
    void moveBookmarkToFolder(detail.folderId)
  }
}

function handleCreateFolderParentPickerAction(detail: PopupFolderPickerActionDetail) {
  if (state.folderDialogMode !== 'create' || state.folderDialogSaving) {
    return
  }
  if (detail.action === 'toggle' && !state.folderDialogSearchQuery.trim()) {
    toggleMoveFolder(detail.folderId)
    return
  }
  if (detail.action === 'select') {
    if (!state.folderMap.has(detail.folderId) || detail.folderId === ROOT_ID) {
      return
    }
    state.folderDialogTargetId = detail.folderId
    state.folderDialogPickerOpen = false
    state.folderDialogSearchQuery = ''
    state.folderDialogError = ''
    renderModals()
  }
}

function handleSmartFolderPickerAction(detail: PopupFolderPickerActionDetail) {
  if (!state.smartFolderPickerOpen || state.smartSaving || hasBlockingPopupActionPending()) return
  if (detail.action === 'toggle' && !state.smartFolderSearchQuery.trim()) {
    toggleMoveFolder(detail.folderId)
    return
  }
  if (detail.action === 'select') {
    if (!state.folderMap.has(detail.folderId) || detail.folderId === ROOT_ID) return
    state.smartFolderParentId = detail.folderId
    state.smartFolderError = ''
    renderModals()
  }
}

function handleEditFolderPickerAction(detail: PopupFolderPickerActionDetail) {
  if (detail.action === 'toggle' && !state.editFolderSearchQuery.trim()) {
    toggleEditFolder(detail.folderId)
    return
  }
  if (detail.action === 'select') {
    selectEditDraftFolder(detail.folderId)
  }
}
function setEditFolderPickerOpen(open: boolean) {
  if (!state.editTargetBookmarkId || state.editSaving || hasBlockingPopupActionPending()) {
    return
  }
  state.editFolderPickerOpen = open
  if (!open) return
  const bookmark = state.bookmarkMap.get(state.editTargetBookmarkId)
  if (bookmark) {
    dispatchPopupFolderPickerChange('edit', getEditFolderPickerState(bookmark))
  }
}
function selectEditDraftFolder(folderId: string) {
  const bookmark = state.editTargetBookmarkId
    ? state.bookmarkMap.get(state.editTargetBookmarkId)
    : null
  if (!bookmark || state.editSaving || !folderId || !state.folderMap.has(folderId)) {
    return
  }
  state.editDraftBookmarkId = String(bookmark.id)
  state.editDraftParentId = folderId
  state.editFolderPickerOpen = false
  state.editFolderSearchQuery = ''
  state.editDraftDirty = isCurrentEditDraftDirty()
  clearEditDiscardGuard()
  renderModals()
}
const OPEN_FLOATING_OVERLAY_SELECTOR = [
  '#search-help-popover[data-open]:not([data-ending-style])',
  '.curator-overlay-panel--popover[data-open]:not([data-ending-style])',
  '.curator-overlay-panel--menu[data-open]:not([data-ending-style])',
  '[role="menu"][data-open]:not([data-ending-style])',
  '[role="listbox"][data-open]:not([data-ending-style])',
  '[role="dialog"][data-open]:not([data-ending-style])',
  '[role="alertdialog"][data-open]:not([data-ending-style])',
  '#popup-folder-context-menu',
  '#popup-bookmark-context-menu',
  '#options-mobile-navigation[aria-hidden="false"]'
].join(', ')

function isPassiveHoverPeekOverlay(overlay: Element | null, activeElement: Element | null): boolean {
  if (!overlay) return false
  const peekEl =
    overlay.id === 'bookmark-peek-popover'
      ? overlay
      : typeof overlay.querySelector === 'function'
        ? overlay.querySelector('#bookmark-peek-popover')
        : null
  if (!peekEl || typeof peekEl.getAttribute !== 'function') return false
  if (peekEl.getAttribute('data-peek-trigger') !== 'hover') return false
  if (activeElement && typeof peekEl.contains === 'function' && peekEl.contains(activeElement)) {
    return false
  }
  return true
}

function hasOpenFloatingOverlay(): boolean {
  if (isPopupQuickTagOpen()) {
    return true
  }
  if (typeof document === 'undefined') {
    return false
  }
  const activeElement = document.activeElement ?? null
  if (typeof document.querySelectorAll === 'function') {
    for (const overlay of document.querySelectorAll(OPEN_FLOATING_OVERLAY_SELECTOR)) {
      if (!isPassiveHoverPeekOverlay(overlay, activeElement)) {
        return true
      }
    }
    return false
  }
  if (typeof document.querySelector !== 'function') {
    return false
  }
  const first = document.querySelector(OPEN_FLOATING_OVERLAY_SELECTOR)
  return Boolean(first && !isPassiveHoverPeekOverlay(first, activeElement))
}

function getOptionsDocumentKeyboardTargetInfo(
  target: EventTarget | null,
  targetInfo: PopupKeyboardTargetInfo
): OptionsDocumentKeyboardTargetInfo {
  if (
    target === null ||
    (typeof window !== 'undefined' && target === window) ||
    (typeof document !== 'undefined' && (
      target === document ||
      target === document.body ||
      target === document.documentElement
    ))
  ) {
    return {
      insidePopupRoot: false,
      isDocumentSurface: true,
      insideActiveBookmarksMain: false,
      activeBookmarksNavLink: false,
      editable: false,
      interactive: false
    }
  }

  if (typeof Element === 'undefined' || !(target instanceof Element)) {
    return {
      insidePopupRoot: false,
      isDocumentSurface: false,
      insideActiveBookmarksMain: false,
      activeBookmarksNavLink: false,
      editable: targetInfo.editable,
      interactive: targetInfo.interactive
    }
  }

  const insidePopupRoot = Boolean(target.closest('#popup-root'))
  const optionsMain = target.closest('#options-main')
  const insideActiveBookmarksMain = Boolean(
    optionsMain && optionsMain.getAttribute('data-section-key') === 'bookmarks'
  )
  const activeBookmarksNavLink = Boolean(
    target.closest('aside[aria-label="设置导航"] a[data-options-section="bookmarks"][aria-current="page"]')
  )

  return {
    insidePopupRoot,
    isDocumentSurface: false,
    insideActiveBookmarksMain,
    activeBookmarksNavLink,
    editable: targetInfo.editable,
    interactive: targetInfo.interactive
  }
}

function focusEmbeddedBookmarkShell(previousTarget: EventTarget | null): void {
  const shell = typeof document !== 'undefined' && typeof document.getElementById === 'function'
    ? document.getElementById('popup-app-shell')
    : null
  if (
    typeof HTMLElement !== 'undefined' &&
    shell instanceof HTMLElement &&
    shell.hasAttribute('tabindex')
  ) {
    shell.focus({ preventScroll: true })
    return
  }
  blurKeyboardEventTarget(previousTarget)
}

function handleDocumentKeydown(event: KeyboardEvent) {
  const targetInfo = getPopupKeyboardTargetInfo(event.target)
  let optionsScope: OptionsDocumentKeydownScope = 'allow'
  if (isOptionsSurface()) {
    optionsScope = resolveOptionsDocumentKeydownScope(
      event.key,
      getOptionsDocumentKeyboardTargetInfo(event.target, targetInfo),
      event
    )
    if (optionsScope === 'ignore') {
      return
    }
    if (document.getElementById('options-mobile-navigation')?.getAttribute('aria-hidden') === 'false') {
      return
    }
  }
  const composing = event.isComposing || event.keyCode === 229
  if (event.key !== 'Enter' || composing) cancelPendingSearchActivation()
  if (composing) {
    return
  }
  if (event.defaultPrevented) {
    return
  }
  if (isPopupSyncOpen() || isPopupInboxOpen()) return
  if (
    isPopupBookmarkQrOpen() ||
    document.getElementById('bookmark-qr-dialog') ||
    document.getElementById('bookmark-reminder-dialog') ||
    document.getElementById('bookmark-snapshot-dialog') ||
    document.getElementById('popup-tab-group-confirm-dialog')
  ) {
    return
  }
  if (isPopupKeyboardHelpOpen()) {
    if (event.key === 'Escape') { event.preventDefault(); setPopupKeyboardHelpOpen(false) }
    return
  }
  if (event.target instanceof HTMLElement && event.target.closest('#popup-keyboard-help-dialog')) return
  if (!hasOpenModal() && hasOpenFloatingOverlay()) {
    return
  }
  if (optionsScope === 'activate-bookmarks-from-nav') {
    if (hasOpenModal() || isSmartOverlayActive()) {
      return
    }
    if (!getKeyboardNavigationBookmarks().length) {
      return
    }
    if (state.keyboardPane !== 'bookmarks') {
      state.keyboardPane = 'bookmarks'
      state.activeFolderKeyboardIndex = -1
    }
    if (handlePopupNavigationKey(event.key, event)) {
      event.preventDefault()
      focusEmbeddedBookmarkShell(event.target)
    }
    return
  }
  if (!hasOpenModal() && !isSmartOverlayActive() && (
    ((event.ctrlKey || event.metaKey) && event.key === '/') ||
    (event.key === '?' && !event.ctrlKey && !event.metaKey && !isEditableTarget(event.target))
  )) {
    event.preventDefault()
    setPopupKeyboardHelpOpen(true)
    return
  }
  if (event.key === 'Escape') {
    if (handleEscapeAction()) {
      event.preventDefault()
    }
    return
  }
  if (hasOpenModal()) {
    return
  }
  if (getPopupQuicklinkView()) {
    return
  }
  if (
    !event.repeat &&
    !isSmartOverlayActive() &&
    !isPopupSyncOpen() &&
    !isPopupKeyboardHelpOpen() &&
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    event.code === 'KeyO'
  ) {
    const searchInput = typeof document !== 'undefined' ? document.getElementById('search-input') : null
    const rect = searchInput?.getBoundingClientRect()
    if (searchInput && searchInput.isConnected && !searchInput.closest('[hidden]') && rect && rect.width > 0 && rect.height > 0) {
      event.preventDefault()
      const nextOpen = !isPopupOpenTabsOpen()
      if (nextOpen) {
        setPopupInboxOpen(false)
        setPopupReadLaterOpen(false)
        closePopupAiContextPack()
        closePopupQuickTag()
      }
      setPopupOpenTabsOpen(nextOpen)
      if (!nextOpen) {
        window.requestAnimationFrame(() => {
          document.getElementById('search-input')?.focus({ preventScroll: true })
        })
      }
      return
    }
  }
  if (isPopupOpenTabsOpen()) {
    const isCommandSearch = (event.ctrlKey || event.metaKey) && String(event.key || '').toLowerCase() === 'k'
    if (isCommandSearch && handleSearchFocusShortcut(event)) {
      setPopupOpenTabsOpen(false)
    }
    return
  }
  if (isPopupReadLaterOpen()) {
    const isCommandSearch =
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey &&
      String(event.key || '').toLowerCase() === 'k'
    if (isCommandSearch && handleSearchFocusShortcut(event)) {
      setPopupReadLaterOpen(false)
    }
    return
  }
  if (isPopupAiContextPackOpen()) {
    const isCommandSearch =
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey &&
      String(event.key || '').toLowerCase() === 'k'
    if (isCommandSearch && handleSearchFocusShortcut(event)) {
      closePopupAiContextPack()
    }
    return
  }
  if (
    !isOptionsSurface() &&
    !isSmartOverlayActive() &&
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    (event.code === 'KeyL' || event.code === 'KeyS')
  ) {
    const currentUrl = String(state.currentTab?.url || '').trim()
    if (getPopupCurrentPagePolicy(currentUrl).isWebPage) {
      if (event.code === 'KeyL' && normalizeReadLaterUrl(currentUrl)) {
        event.preventDefault()
        handleCurrentPageQuickAction('toggle-read-later')
        return
      }
      if (event.code === 'KeyS' && countSameDomainBookmarks(currentUrl, state.allBookmarks).count > 0) {
        event.preventDefault()
        handleCurrentPageQuickAction('filter-site')
        return
      }
    }
  }
  if (handleFolderFilterFocusShortcut(event)) {
    return
  }
  if (handleSearchFocusShortcut(event)) {
    return
  }
  if (event.key === 'F2' && !isSmartOverlayActive() && !state.searchPending && !state.naturalSearchPending) {
    if (state.keyboardPane === 'folders' && !state.debouncedQuery) {
      const sidebarRows = getSidebarFolderRows()
      const folderRow = sidebarRows[queuedActiveFolderIndex ?? state.activeFolderKeyboardIndex]
      if (folderRow?.canManage) {
        event.preventDefault()
        openRenameFolderDialog(folderRow.folderId, event.target instanceof HTMLElement ? event.target : null)
        return
      }
    }
    const bookmark = getKeyboardNavigationBookmarks()[queuedActiveResultIndex ?? state.activeResultIndex]
    if (bookmark) { event.preventDefault(); openEditDialog(bookmark.id, event.target instanceof HTMLElement ? event.target : null) }
    return
  }
  if (
    !event.repeat &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    !event.isComposing &&
    (event.code === 'KeyT' || String(event.key || '').toLowerCase() === 't') &&
    !isEditableTarget(event.target) &&
    !isSmartOverlayActive() &&
    !state.selectionMode &&
    !state.bookmarkReorderMode &&
    !isPopupInboxOpen() &&
    !isPopupReadLaterOpen() &&
    !isPopupAiContextPackOpen() &&
    !isPopupSyncOpen() &&
    !isPopupKeyboardHelpOpen() &&
    !isPopupQuickTagOpen() &&
    !state.searchPending &&
    !state.naturalSearchPending &&
    state.keyboardPane === 'bookmarks'
  ) {
    const focusedBookmarkId =
      event.target instanceof HTMLElement
        ? (event.target.closest('[data-bookmark-id]') as HTMLElement | null)?.dataset.bookmarkId || ''
        : ''
    if (targetInfo.interactive && !focusedBookmarkId) {
      return
    }
    const bookmark =
      (focusedBookmarkId ? state.bookmarkMap.get(focusedBookmarkId) : null) ||
      getKeyboardNavigationBookmarks()[queuedActiveResultIndex ?? state.activeResultIndex]
    if (bookmark && typeof document !== 'undefined') {
      const selector = `.t-skel-content [data-bookmark-id="${CSS.escape(String(bookmark.id))}"]`
      const anchor = document.querySelector<HTMLElement>(selector)
      const rect = anchor?.getBoundingClientRect()
      if (anchor && anchor.isConnected && !anchor.closest('[hidden]') && rect && rect.width > 0 && rect.height > 0) {
        event.preventDefault()
        const returnFocusElement =
          (focusedBookmarkId && event.target instanceof HTMLElement ? event.target : null) ||
          anchor.querySelector<HTMLElement>('.popup-list-button') ||
          anchor
        openPopupQuickTag(
          {
            bookmarkId: String(bookmark.id),
            title: bookmark.title || '未命名书签',
            url: bookmark.url || '',
            path: bookmark.path || '',
            anchorElement: anchor,
            returnFocusElement
          },
          state.searchTagIndex
        )
        return
      }
    }
  }
  if (
    state.selectionMode &&
    (event.ctrlKey || event.metaKey) &&
    String(event.key || '').toLowerCase() === 'a' &&
    !isEditableTarget(event.target)
  ) {
    event.preventDefault()
    selectAllVisibleBookmarks()
    return
  }
  if (
    state.selectionMode &&
    !state.bookmarkReorderMode &&
    !event.repeat &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    String(event.key || '').toLowerCase() === 'g' &&
    !targetInfo.editable
  ) {
    event.preventDefault()
    void openSelectedBookmarksInTabGroup({ allowOverLimit: false })
    return
  }

  if (
    state.selectionMode &&
    event.key === ' ' &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !targetInfo.editable &&
    !targetInfo.interactive &&
    state.keyboardPane === 'bookmarks'
  ) {
    const bookmark = getKeyboardNavigationBookmarks()[queuedActiveResultIndex ?? state.activeResultIndex]
    if (bookmark) {
      event.preventDefault()
      toggleBookmarkSelection(bookmark.id, Boolean(event.shiftKey))
      return
    }
  }
  if (shouldFocusFolderFilterFromMainSearch(event.key, targetInfo, state.searchQuery)) {
    event.preventDefault()
    focusFolderFilter()
    showViewNotice('已聚焦文件夹筛选，可直接输入')
    return
  }
  if (shouldDelegatePopupDocumentNavigation(event.key, targetInfo)) {
    return
  }
  if (shouldBlurMainSearchForNavigation(event.key, targetInfo) && !(targetInfo.mainSearchInput && state.searchQuery.trim())) {
    blurKeyboardEventTarget(event.target)
  }

  if (handlePopupNavigationKey(event.key, event)) {
    event.preventDefault()
  }
}
function handleEscapeAction() {
  cancelPendingSearchActivation()
  if (hasOpenModal()) {
    if (state.moveCreateOpen && !state.moveCreateSaving) {
      resetMoveCreateState()
      renderModals()
      return true
    }
    if (state.folderDialogMode === 'create' && state.folderDialogPickerOpen && !state.folderDialogSaving) {
      state.folderDialogPickerOpen = false
      state.folderDialogSearchQuery = ''
      renderModals()
      return true
    }
    closeDialogs()
    return true
  }
  if (isPopupOpenTabsOpen()) {
    setPopupOpenTabsOpen(false)
    return true
  }
  if (isPopupReadLaterOpen()) {
    setPopupReadLaterOpen(false)
    restorePopupReadLaterFocus()
    return true
  }
  if (isPopupAiContextPackOpen()) {
    const keepSearchFocus =
      typeof document !== 'undefined' &&
      document.activeElement instanceof HTMLElement &&
      Boolean(document.activeElement.closest('#search-input'))
    closePopupAiContextPack()
    if (!keepSearchFocus) {
      restorePopupAiContextPackFocus()
    }
    return true
  }
  if (isPopupQuickTagOpen()) {
    closePopupQuickTag()
    return true
  }
  if (getPopupQuicklinkView()) {
    closePopupQuicklinkBar({ restoreFocus: true })
    return true
  }
  if (state.bookmarkReorderMode) {
    exitBookmarkReorderMode()
    return true
  }
  if (state.selectionMode) {
    exitSelectionMode()
    return true
  }
  if (['loading', 'results', 'error', 'permission'].includes(state.smartStatus)) {
    resetSmartClassification()
    return true
  }
  if (state.folderFilterQuery) {
    clearFolderFilterQuery()
    showViewNotice('已清除文件夹筛选')
    return true
  }
  if (state.keyboardPane === 'folders') {
    switchKeyboardToBookmarks()
    showViewNotice('已返回书签列表')
    return true
  }
  if (state.searchQuery) {
    setSearchQuery('', { immediate: true })
    showViewNotice('已清空搜索')
    return true
  }
  if (state.selectedFolderFilterId) {
    applyFolderFilter(null, { focusSearch: false })
    return true
  }
  return false
}
function handleSearchFocusShortcut(event: KeyboardEvent) {
  const key = String(event.key || '')
  const isCommandSearch = (event.ctrlKey || event.metaKey) && key.toLowerCase() === 'k'
  const isSlashSearch = key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey
  if (
    isCommandSearch &&
    isOptionsSurface() &&
    typeof document !== 'undefined' &&
    typeof document.getElementById === 'function' &&
    document.getElementById('options-settings-search')
  ) {
    return false
  }
  if ((!isCommandSearch && !isSlashSearch) || (!isCommandSearch && isEditableTarget(event.target))) {
    return false
  }
  if (isSmartOverlayActive()) {
    return false
  }
  event.preventDefault()
  renderMainContent()
  focusSearchInput(getPopupSearchFocusPlan('in-page-shortcut'))
  showViewNotice(state.searchQuery ? '已聚焦搜索框，可继续编辑查询' : '已聚焦搜索框，可直接输入')
  return true
}

/**
 * Ctrl/⌘+F focuses the folder filter, mirroring the browser's find shortcut.
 * The main search owns Ctrl/⌘+K, so the two never compete.
 */
function handleFolderFilterFocusShortcut(event: KeyboardEvent): boolean {
  if (!(event.ctrlKey || event.metaKey) || String(event.key || '').toLowerCase() !== 'f') {
    return false
  }
  if (isSmartOverlayActive()) {
    return false
  }
  event.preventDefault()
  focusFolderFilter({ select: true })
  showViewNotice('已聚焦文件夹筛选，可直接输入')
  return true
}
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  return Boolean(target.closest('input, textarea, [contenteditable="true"]'))
}
function getPopupKeyboardTargetInfo(target: EventTarget | null): PopupKeyboardTargetInfo {
  if (!(target instanceof HTMLElement)) {
    return {
      editable: false,
      interactive: false,
      mainSearchInput: false
    }
  }

  const mainSearchInput = Boolean(target.closest('#search-input'))
  const editable = isEditableTarget(target)
  const interactive = Boolean(
    target.closest('button, a[href], input, textarea, select, [contenteditable="true"], [role="treeitem"]')
  )

  return {
    editable,
    interactive,
    mainSearchInput
  }
}
function blurKeyboardEventTarget(target: EventTarget | null): void {
  if (target instanceof HTMLElement) {
    target.blur()
  }
}
function handlePopupNavigationKey(key: string, modifiers: { altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; repeat?: boolean; shiftKey?: boolean } = {}): boolean {
  const disposition: BookmarkOpenDisposition = modifiers.altKey ? 'current-tab' : modifiers.ctrlKey || modifiers.metaKey ? 'background' : 'new-tab'
  if (key === 'Enter') {
    // A fast Enter can arrive before the debounce applies the latest input.
    // Refresh that query first, and never activate a provisional async result.
    const queryChanged = state.searchQuery.trim() !== state.debouncedQuery
    if (queryChanged || state.searchTimer !== null) {
      setSearchQuery(state.searchQuery, { immediate: true })
    }
    if (state.searchPreparationError) return true
    if (isPopupSearchPending()) {
      pendingSearchActivation = {
        query: state.debouncedQuery,
        folderId: state.selectedFolderFilterId,
        disposition,
        // Automatic preview highlighting is not a selection. Only preserve a
        // bookmark the user chose; otherwise Enter follows the final ranking.
        bookmarkId: queryChanged ? null : selectedSearchBookmarkId
      }
      return true
    }
  }

  if ((key === 'ArrowLeft' || key === 'ArrowRight') && !state.debouncedQuery) {
    const sidebarRows = getSidebarFolderRows()
    if (!sidebarRows.length) {
      return false
    }
    if (key === 'ArrowLeft') {
      // One step further left than the folder pane is the filter that narrows
      // it, so ← walks bookmarks → folders → filter.
      if (state.keyboardPane === 'folders') {
        focusFolderFilter()
      } else {
        switchKeyboardToFolders(sidebarRows)
      }
    } else {
      switchKeyboardToBookmarks()
    }
    return true
  }

  if ((key === 'ArrowDown' || key === 'ArrowUp') && state.keyboardPane === 'folders' && !state.debouncedQuery) {
    queueActiveFolderDelta(key === 'ArrowDown' ? 1 : -1, modifiers.repeat)
    return true
  }

  if (key === 'Enter' && state.keyboardPane === 'folders' && !state.debouncedQuery) {
    const sidebarRows = getSidebarFolderRows()
    const folderIndex = queuedActiveFolderIndex ?? state.activeFolderKeyboardIndex
    if (folderIndex < 0 || folderIndex >= sidebarRows.length) {
      return false
    }

    const row = sidebarRows[folderIndex]
    applyFolderFilter(row.root ? null : row.folderId, { focusSearch: false })
    switchKeyboardToBookmarks()
    return true
  }

  const keyboardBookmarks = getKeyboardNavigationBookmarks()
  if (!keyboardBookmarks.length) {
    return false
  }
  if (key === 'ArrowDown') {
    queueActiveResultDelta(1, modifiers.repeat)
    return true
  }
  if (key === 'ArrowUp') {
    queueActiveResultDelta(-1, modifiers.repeat)
    return true
  }
  if (key === 'Enter') {
    const activeIndex = queuedActiveResultIndex ?? state.activeResultIndex
    if (activeIndex < 0) {
      return false
    }

    const activeBookmark = keyboardBookmarks[activeIndex]
    if (!activeBookmark) {
      return false
    }

    if (state.selectionMode) {
      toggleBookmarkSelection(activeBookmark.id, Boolean(modifiers.shiftKey))
      return true
    }

    activateBookmark(activeBookmark.id, disposition)
    return true
  }
  if (key === 'Escape') {
    return handleEscapeAction()
  }

  return false
}

async function undoInboxMoveFromActivity(activity: PopupActivity): Promise<void> {
  if (isPopupActionPending('undo-inbox-move', activity.id)) {
    return
  }
  const session = popupSessionId
  setPopupActionPending('undo-inbox-move', activity.id, true)
  popupActivities.publish({
    ...activity,
    type: 'pending',
    message: '正在撤销移动…',
    action: '',
    actionLabel: ''
  })
  let restored = false
  try {
    await sendInboxUndoMove(activity.id)
    restored = true
    if (session !== popupSessionId) {
      return
    }
    await refreshData({ preserveSearch: true })
    if (session !== popupSessionId) {
      return
    }
    popupActivities.publish({
      id: activity.id,
      source: 'operation',
      type: 'success',
      message: '已撤销移动'
    })
  } catch (error) {
    if (session !== popupSessionId) {
      return
    }
    const detail = error instanceof Error && error.message.trim()
      ? error.message.trim()
      : '撤销移动失败，请重试。'
    popupActivities.publish({
      id: activity.id,
      source: 'operation',
      type: 'error',
      message: restored ? '已撤销移动，但刷新失败' : '撤销失败',
      detail,
      ...(!restored && !(error instanceof InboxUndoUnavailableError) ? { action: 'undo-inbox-move', actionLabel: '重试撤销' } : {})
    })
  } finally {
    if (session === popupSessionId) {
      setPopupActionPending('undo-inbox-move', activity.id, false)
    }
  }
}

function handleActivityAction(detail: PopupActivityActionDetail) {
  const activityId = String(detail?.activityId || '')
  const action = String(detail?.action || '')
  const activity = popupActivities.get(activityId)
  if (!activity || activity.type === 'pending') return
  if (action === 'undo-delete' && activity.recycleId) {
    void undoDelete(activity)
    return
  }
  if (action === 'undo-delete-folder') {
    void undoDeleteFolder(activity)
    return
  }
  if (action === 'undo-delete-batch') {
    void undoBatchDelete(activity)
    return
  }
  if (action === 'undo-move-batch') {
    void undoBatchMove(activity)
    return
  }
  if (action === 'undo-batch-tag') {
    void undoBatchTag(activity)
    return
  }
  if (action === 'undo-edit-bookmark') {
    void undoEditBookmark(activity)
    return
  }
  if (action === 'undo-move-folder') {
    void undoMoveFolder(activity)
    return
  }
  if (action === 'undo-rename-folder') {
    void undoRenameFolder(activity)
    return
  }
  if (action === 'undo-sort-folder') {
    void undoFolderSort(activity)
    return
  }
  if (action === 'undo-inbox-move' && activity.action === action) {
    void undoInboxMoveFromActivity(activity)
    return
  }
  if (action === 'confirm-batch-open-group') {
    const bookmarkIds = pendingBatchOpenGroupBookmarkIds.slice()
    pendingBatchOpenGroupBookmarkIds = []
    popupActivities.remove(activity.id)
    void openSelectedBookmarksInTabGroup({ allowOverLimit: true, bookmarkIds })
    return
  }
  if (action === 'open-bookmark-history') {
    void openBookmarkHistoryPage()
  } else if (action === 'open-ai-settings') {
    void openSettingsPage('ai-provider')
  } else if (action === 'retry-load') {
    const session = popupSessionId
    popupActivities.publish({ ...activity, type: 'pending', message: '正在重新读取…' })
    void refreshData({ preserveSearch: true }).finally(() => {
      if (session !== popupSessionId) return
      const error = state.searchPreparationError || state.loadError
      if (error) popupActivities.publish({ ...activity, type: 'error', detail: error })
      else popupActivities.publish({ id: activityId, type: 'success', message: '已重新读取', duration: 1500 })
    })
  }
}
function toggleFolder(folderId: string) {
  if (!folderId) {
    return
  }
  const wasExpanded = state.expandedFolders.has(folderId)
  if (wasExpanded) {
    state.expandedFolders.delete(folderId)
  } else {
    state.expandedFolders.add(folderId)
  }
  renderMainContent()
  showViewNotice(`${wasExpanded ? '已折叠' : '已展开'}：${getFolderNoticeLabel(folderId)}`)
}
function getFolderNoticeLabel(folderId: string) {
  const folder = state.folderMap.get(folderId)
  return folder?.path || folder?.title || '文件夹'
}
function toggleMoveFolder(folderId: string) {
  if (!folderId) {
    return
  }
  const expanded = new Set(state.moveExpandedFolders)
  if (expanded.has(folderId)) {
    expanded.delete(folderId)
  } else {
    expanded.add(folderId)
  }
  state.moveExpandedFolders = expanded
  renderModals()
}
function toggleEditFolder(folderId: string) {
  if (!folderId) {
    return
  }
  const expanded = new Set(state.moveExpandedFolders)
  if (expanded.has(folderId)) {
    expanded.delete(folderId)
  } else {
    expanded.add(folderId)
  }
  state.moveExpandedFolders = expanded
  const bookmark = state.editTargetBookmarkId
    ? state.bookmarkMap.get(state.editTargetBookmarkId)
    : null
  if (bookmark) {
    dispatchPopupFolderPickerChange('edit', getEditFolderPickerState(bookmark))
  }
}
function openMoveDialog(bookmarkId: string, returnFocusElement: HTMLElement | null = null) {
  closePopupQuicklinkBar({ restoreFocus: false })
  if (hasBlockingPopupActionPending()) {
    return
  }
  if (shouldBlockDirtyEditClose()) {
    return
  }
  clearModalError()
  rememberDialogReturnFocus(returnFocusElement)
  editMetadataRequestId += 1
  state.editTargetBookmarkId = null
  resetFolderDialogState()
  resetBatchTagDialogState()
  state.moveTargetMode = 'bookmark'
  state.moveTargetFolderId = null
  state.moveTargetBookmarkIds = []
  state.moveTargetBookmarkId = bookmarkId
  state.moveSearchQuery = ''
  resetMoveCreateState()
  ensurePopupMoveRecommendationContext()
  render()
}
function loadEditModalMetadata(): void {
  if (!state.editTargetBookmarkId || state.editSaving || state.editMetadataLoaded) {
    return
  }
  if (state.searchTagIndex) {
    if (state.modalErrorAction?.action === 'retry-edit-metadata') {
      clearModalError()
    }
    hydrateOpenEditModalMetadata(state.searchTagIndex)
    return
  }
  const requestId = ++editMetadataRequestId
  const session = popupSessionId
  const targetBookmarkId = String(state.editTargetBookmarkId)
  if (state.modalErrorAction?.action === 'retry-edit-metadata') {
    setModalError(state.modalError, {
      ...state.modalErrorAction,
      disabled: true,
      label: '重试中…'
    })
    renderModals()
  }
  void loadBookmarkTagIndex()
    .then((loadedTagIndex) => {
      if (
        session !== popupSessionId ||
        requestId !== editMetadataRequestId ||
        String(state.editTargetBookmarkId || '') !== targetBookmarkId
      ) {
        return
      }
      applyUpdatedBookmarkTagIndexLocally(loadedTagIndex)
      renderMainContent({ preserveScroll: true })
      if (state.modalErrorAction?.action === 'retry-edit-metadata') {
        clearModalError()
      }
      hydrateOpenEditModalMetadata(loadedTagIndex)
    })
    .catch((error) => {
      if (
        session !== popupSessionId ||
        requestId !== editMetadataRequestId ||
        String(state.editTargetBookmarkId || '') !== targetBookmarkId ||
        state.editMetadataLoaded
      ) {
        return
      }
      const detail = error instanceof Error && error.message ? `：${error.message}` : ''
      setModalError(`标签和备注加载失败${detail}`, {
        action: 'retry-edit-metadata',
        activityId: '',
        label: '重试加载'
      })
      renderModals()
    })
}
function openEditDialog(bookmarkId: string, returnFocusElement: HTMLElement | null = null) {
  closePopupQuicklinkBar({ restoreFocus: false })
  if (hasBlockingPopupActionPending()) {
    return
  }
  if (shouldBlockDirtyEditClose()) {
    return
  }
  const bookmark = state.bookmarkMap.get(String(bookmarkId || ''))
  if (!bookmark) {
    return
  }
  clearModalError()
  rememberDialogReturnFocus(returnFocusElement)
  state.moveTargetBookmarkId = null
  state.moveTargetMode = 'bookmark'
  state.moveTargetFolderId = null
  state.moveTargetBookmarkIds = []
  resetFolderDialogState()
  resetBatchTagDialogState()
  editMetadataRequestId += 1
  state.editTargetBookmarkId = bookmarkId
  resetEditDraft(bookmark)
  // Prepare only the bounded visible window during the dialog's entrance,
  // so the first disclosure click does not have to mount the folder controls.
  dispatchPopupFolderPickerChange('edit', getEditFolderPickerState(bookmark))
  render()
  if (!state.searchTagIndex) {
    loadEditModalMetadata()
  }
}
function closeDialogs(options: { force?: boolean } | Event = {}) {
  const force = (options as { force?: boolean })?.force === true
  if (!force && (state.editSaving || state.folderDialogSaving || state.moveCreateSaving || state.batchTagSaving || hasBlockingPopupActionPending())) {
    return
  }
  if (!force && shouldBlockDirtyEditClose()) {
    return
  }
  state.moveTargetBookmarkId = null
  state.moveTargetMode = 'bookmark'
  state.moveTargetFolderId = null
  state.moveTargetBookmarkIds = []
  state.moveSearchQuery = ''
  editMetadataRequestId += 1
  clearModalError()
  resetMoveCreateState()
  resetFolderDialogState()
  resetBatchTagDialogState()
  clearSmartFolderDraft()
  state.aiProviderPromptOpen = false
  state.editTargetBookmarkId = null
  clearEditDraft()
  render()
  // Escape can beat the first lazy import, before a dialog owns final focus.
  if (!document.getElementById('modal-backdrop')) {
    window.requestAnimationFrame(() => {
      const target = resolvePopupDialogReturnFocus()
      if (target) target.focus({ preventScroll: true })
    })
  }
}

function resetBookmarkReorderModeState() {
  state.bookmarkReorderMode = false
  state.bookmarkReorderFolderId = ''
  state.bookmarkReorderOrderIds = []
  state.bookmarkReorderBusy = false
  state.bookmarkReorderAnnouncement = ''
}

function enterBookmarkReorderMode() {
  closePopupQuicklinkBar({ restoreFocus: false })
  if (state.debouncedQuery || state.searchQuery.trim()) {
    showViewNotice('清空搜索后再调整书签顺序')
    return
  }

  const currentRoot = getSelectedFolderNode()
  if (!currentRoot) {
    showViewNotice('请先在左侧选择具体文件夹后再调整顺序')
    return
  }
  const directBookmarks = getDirectBookmarkRecords(currentRoot)
  if (!currentRoot || directBookmarks.length < 2) {
    showViewNotice('当前文件夹至少需要 2 个直属书签才能排序')
    return
  }

  if (state.selectionMode) {
    resetSelectionState()
  }
  state.bookmarkReorderMode = true
  state.bookmarkReorderFolderId = String(currentRoot.id || '')
  state.bookmarkReorderOrderIds = directBookmarks.map((bookmark) => String(bookmark.id))
  state.bookmarkReorderBusy = false
  state.bookmarkReorderAnnouncement = `正在调整「${currentRoot.title || '书签栏'}」中的书签顺序`
  state.activeResultIndex = -1
  state.keyboardPane = 'bookmarks'
  clearQueuedKeyboardNavigation()
  renderMainContent({ preserveScroll: false })
  showViewNotice('排序模式只调整当前文件夹的直属书签')
}

function exitBookmarkReorderMode() {
  if (!state.bookmarkReorderMode) {
    return
  }
  resetBookmarkReorderModeState()
  renderMainContent({ preserveScroll: false })
  showViewNotice('已退出排序模式')
}

function reconcileBookmarkReorderModeAfterRefresh() {
  if (!state.bookmarkReorderMode || !state.bookmarkReorderFolderId) {
    return
  }

  const folderNode = findNodeById(state.rawTreeRoot, state.bookmarkReorderFolderId)
  if (!folderNode || folderNode.url) {
    resetBookmarkReorderModeState()
    return
  }

  state.bookmarkReorderOrderIds = getDirectBookmarkRecords(folderNode)
    .map((bookmark) => String(bookmark.id))
}

async function reorderBookmarkWithinCurrentFolder(bookmarkId: string, requestedIndex: number) {
  if (
    !state.bookmarkReorderMode ||
    state.bookmarkReorderBusy ||
    !state.bookmarkReorderFolderId
  ) {
    return
  }

  const folderId = state.bookmarkReorderFolderId
  const folderNode = findNodeById(state.rawTreeRoot, folderId)
  const currentIds = [...state.bookmarkReorderOrderIds]
  const sourceIndex = currentIds.indexOf(bookmarkId)
  if (!folderNode || folderNode.url || sourceIndex < 0 || !Number.isFinite(requestedIndex)) {
    return
  }

  const targetIndex = Math.max(0, Math.min(Math.trunc(requestedIndex), currentIds.length - 1))
  const bookmark = state.bookmarkMap.get(bookmarkId)
  const bookmarkTitle = bookmark?.title || '未命名书签'
  if (sourceIndex === targetIndex) {
    state.bookmarkReorderAnnouncement = requestedIndex < sourceIndex
      ? `${bookmarkTitle} 已在当前文件夹最前面`
      : `${bookmarkTitle} 已在当前文件夹最后面`
    renderMainContent({ preserveScroll: true })
    return
  }

  const destinationIndex = getPopupBookmarkMoveDestinationIndex(
    folderNode.children,
    bookmarkId,
    targetIndex
  )
  if (destinationIndex === null) {
    return
  }

  const nextIds = reorderPopupBookmarkIds(currentIds, bookmarkId, targetIndex)
  state.bookmarkReorderOrderIds = nextIds
  state.bookmarkReorderBusy = true
  state.bookmarkReorderAnnouncement = `正在移动 ${bookmarkTitle}`
  renderMainContent({ preserveScroll: true })

  try {
    await moveBookmark(bookmarkId, folderId, destinationIndex)
    await refreshData({ preserveSearch: true })
    if (state.bookmarkReorderMode && state.bookmarkReorderFolderId === folderId) {
      state.bookmarkReorderAnnouncement = `${bookmarkTitle} 已移动到第 ${targetIndex + 1} 位，共 ${nextIds.length} 个`
    }
  } catch (error) {
    if (state.bookmarkReorderMode && state.bookmarkReorderFolderId === folderId) {
      state.bookmarkReorderOrderIds = currentIds
      state.bookmarkReorderAnnouncement = `${bookmarkTitle} 顺序保存失败，已恢复原位置`
    }
    showActivity({
      type: 'error',
      message: error instanceof Error ? `顺序保存失败：${error.message}` : '顺序保存失败，已恢复原位置'
    })
  } finally {
    state.bookmarkReorderBusy = false
    renderMainContent({ preserveScroll: true })
  }
}

function applyFolderFilter(folderId: string | null, { focusSearch = true } = {}) {
  cancelPendingSearchActivation()
  resetBookmarkReorderModeState()
  state.selectedFolderFilterId = folderId
  const navigatingFolders = state.keyboardPane === 'folders'
  resetFolderFilterQuery()
  if (navigatingFolders) {
    state.keyboardPane = 'folders'
    state.activeFolderKeyboardIndex = getFolderPaneKeyboardIndex(getSidebarFolderRows(), folderId)
  }
  if (state.selectionMode) {
    prunePopupSelectionToCurrentView()
  }
  clearViewNotice()
  runSearch()
  render()
  if (focusSearch) {
    focusSearchInput()
  }
}
function clearFolderFilter() {
  if (!state.selectedFolderFilterId) {
    return
  }
  applyFolderFilter(null)
}

function setFolderFilterQuery(value: string): void {
  const nextQuery = String(value || '')
  if (nextQuery === state.folderFilterQuery) {
    return
  }
  if (!nextQuery) {
    // Backspacing to empty is the same gesture as the clear button.
    if (resetFolderFilterQuery()) {
      renderMainContent({ preserveScroll: true })
    }
    return
  }
  if (nextQuery && folderFilterRestorePane === null) {
    // Remember where the highlight was so clearing the filter puts it back.
    folderFilterRestorePane = state.keyboardPane
    folderFilterRestoreIndex = state.activeFolderKeyboardIndex
  }
  state.folderFilterQuery = nextQuery
  syncFolderFilterHighlight()
  renderMainContent({ preserveScroll: true })
}

function clearFolderFilterQuery({ focus = false } = {}): void {
  if (resetFolderFilterQuery()) {
    renderMainContent({ preserveScroll: true })
  }
  if (focus) {
    focusFolderFilter()
  }
}

/** Drop the query and hand the folder highlight back to where it came from. */
function resetFolderFilterQuery(): boolean {
  if (!state.folderFilterQuery && folderFilterRestorePane === null) {
    return false
  }
  state.folderFilterQuery = ''
  if (folderFilterRestorePane !== null) {
    state.keyboardPane = folderFilterRestorePane
    state.activeFolderKeyboardIndex = folderFilterRestorePane === 'folders'
      ? folderFilterRestoreIndex
      : -1
    folderFilterRestorePane = null
    folderFilterRestoreIndex = -1
  }
  return true
}

function focusFolderFilter({ select = false } = {}): void {
  state.folderFilterFocusSelect = select
  state.folderFilterFocusRequestId += 1
  renderMainContent({ preserveScroll: true })
}

/**
 * While filtering, the folder pane owns the highlight so ↑↓ walks the matches.
 */
function syncFolderFilterHighlight(): void {
  const sidebarRows = getSidebarFolderRows()
  if (!state.folderFilterQuery) {
    return
  }

  state.keyboardPane = 'folders'
  state.activeFolderKeyboardIndex = getFolderFilterSelectableIndexes(sidebarRows)[0] ?? -1
}

/** Indices of rows the filter actually matched; dimmed ancestors are skipped. */
function getFolderFilterSelectableIndexes(sidebarRows: PopupContentFolderRowViewModel[]): number[] {
  const indexes: number[] = []
  sidebarRows.forEach((row, index) => {
    if (!row.dimmed) {
      indexes.push(index)
    }
  })
  return indexes
}

function moveFolderFilterHighlight(delta: number, repeat = false): void {
  if (!state.folderFilterQuery || !Number.isFinite(delta)) {
    return
  }
  const sidebarRows = getSidebarFolderRows()
  const selectable = getFolderFilterSelectableIndexes(sidebarRows)
  if (!selectable.length) {
    return
  }

  const current = selectable.indexOf(state.activeFolderKeyboardIndex)
  const nextIndex = current < 0
    ? (delta < 0 ? selectable.length - 1 : 0)
    : Math.max(0, Math.min(current + (delta < 0 ? -1 : 1), selectable.length - 1))
  if (selectable[nextIndex] === state.activeFolderKeyboardIndex) {
    return
  }
  state.keyboardPane = 'folders'
  state.activeFolderKeyboardIndex = selectable[nextIndex]
  markKeyboardNavigationActive()
  renderSelection({ preserveScroll: false, navigation: repeat ? 'repeat' : undefined })
}

/**
 * An empty filter's ↓ enters the tree at its first row. ↑ is handled earlier
 * by returning focus to the main search.
 */
function exitEmptyFolderFilterToTree(delta: number): void {
  if (!Number.isFinite(delta)) {
    return
  }

  const sidebarRows = getSidebarFolderRows()
  if (!sidebarRows.length) {
    return
  }

  state.keyboardPane = 'folders'
  state.activeFolderKeyboardIndex = delta < 0 ? sidebarRows.length - 1 : 0
  renderMainContent({ preserveScroll: false })
  window.requestAnimationFrame(() => {
    const tree = document.querySelector<HTMLElement>('.t-skel-content .popup-folder-tree')
    const row = tree?.querySelector<HTMLElement>(
      `[data-folder-row-id="${CSS.escape(sidebarRows[state.activeFolderKeyboardIndex]?.folderId || '')}"] button`
    )
    row?.focus({ preventScroll: true })
  })
}

function applyFolderFilterKeyboardHighlight(): void {
  const sidebarRows = getSidebarFolderRows()
  const row = sidebarRows[state.activeFolderKeyboardIndex]
  if (!row || row.dimmed) {
    return
  }
  applyFolderFilter(row.root ? null : row.folderId, { focusSearch: false })
  // The query is gone; leave the field so ↑↓/Enter drive the narrowed list.
  exitFolderFilterToBookmarks()
  switchKeyboardToBookmarks()
}

function exitFolderFilterToBookmarks(): void {
  const input = document.getElementById(POPUP_FOLDER_FILTER_INPUT_ID)
  if (input instanceof HTMLElement) {
    input.blur()
  }
}
function openSmartFolderDialog(returnFocusElement: HTMLElement | null = null) {
  if (hasBlockingPopupActionPending()) {
    return
  }
  if (shouldBlockDirtyEditClose()) {
    return
  }
  if (!isPopupWebPageUrl(state.currentTab?.url)) {
    showActivity({ type: 'error', message: '当前页面无法保存为普通网页书签。' })
    return
  }
  rememberDialogReturnFocus(returnFocusElement)
  state.moveTargetBookmarkId = null
  editMetadataRequestId += 1
  state.editTargetBookmarkId = null
  state.smartFolderPickerOpen = true
  state.smartFolderSearchQuery = ''
  state.smartFolderError = ''
  const bookmark = state.currentPageBookmarkId ? state.bookmarkMap.get(state.currentPageBookmarkId) : null
  const recommendation = state.smartRecommendations.find((item) => item.id === state.smartSelectedRecommendationId)
  state.smartFolderDraftTitle = state.smartSuggestedTitle || bookmark?.title || getCurrentPageTitle()
  state.smartFolderParentId = [
    bookmark?.parentId,
    recommendation?.folderId,
    state.selectedFolderFilterId,
    state.bookmarksBarNode?.id,
    ...state.allFolders.map((folder) => folder.id)
  ].find((id) => id && id !== ROOT_ID && state.folderMap.has(id)) || ''
  // Keep the default destination visible even when its ancestors were collapsed.
  state.moveExpandedFolders = new Set(state.moveExpandedFolders)
  let selectedNode = findNodeById(state.rawTreeRoot, state.smartFolderParentId)
  while (selectedNode?.parentId && selectedNode.parentId !== ROOT_ID) {
    state.moveExpandedFolders.add(selectedNode.parentId)
    selectedNode = findNodeById(state.rawTreeRoot, selectedNode.parentId)
  }
  render()
}
function clearSmartFolderDraft() {
  state.smartFolderPickerOpen = false
  state.smartFolderSearchQuery = ''
  state.smartFolderDraftTitle = ''
  state.smartFolderParentId = ''
  state.smartFolderError = ''
}
function openAiProviderPromptDialog(returnFocusElement: HTMLElement | null = null) {
  if (hasBlockingPopupActionPending()) {
    return
  }
  if (shouldBlockDirtyEditClose()) {
    return
  }
  rememberDialogReturnFocus(returnFocusElement)
  state.moveTargetBookmarkId = null
  clearSmartFolderDraft()
  editMetadataRequestId += 1
  state.editTargetBookmarkId = null
  state.aiProviderPromptOpen = true
  render()
}
function rememberDialogReturnFocus(preferredElement: HTMLElement | null = null) {
  clearModalError()
  popupDialogReturnFocusElement = preferredElement instanceof HTMLElement
    ? preferredElement
    : null
  popupDialogReturnFocusBookmarkId = preferredElement?.closest<HTMLElement>('[data-bookmark-id]')?.dataset.bookmarkId || null
}
export function resolvePopupDialogReturnFocus(): HTMLElement | false {
  if (hasOpenModal()) return false
  const returnElement = popupDialogReturnFocusElement
  const bookmarkId = popupDialogReturnFocusBookmarkId
  popupDialogReturnFocusElement = null
  popupDialogReturnFocusBookmarkId = null
  const focused = document.activeElement
  if (isSmartOverlayActive() || (focused && focused !== document.body && !focused.closest('#modal-backdrop'))) {
    return false
  }
  const available = (element: HTMLElement | null): element is HTMLElement =>
    !!element?.isConnected && !element.closest('[inert], [hidden], [aria-hidden="true"], :disabled')
  const sameBookmark = !bookmarkId ||
    returnElement?.closest<HTMLElement>('[data-bookmark-id]')?.dataset.bookmarkId === bookmarkId
  if (sameBookmark && available(returnElement)) return returnElement
  if (bookmarkId) {
    const replacement = document.querySelector<HTMLElement>(
      `.t-skel-content [data-bookmark-id="${CSS.escape(bookmarkId)}"] .popup-list-button`
    )
    if (available(replacement)) return replacement
  }
  const search = document.getElementById('search-input')
  return available(search) ? search : false
}
function isSmartOverlayActive(): boolean {
  const currentUrl = String(state.currentTab?.url || '').trim()
  return isSmartClassifiableUrl(currentUrl) &&
    ['loading', 'results', 'error', 'permission'].includes(state.smartStatus)
}
function resetSmartClassification() {
  smartSaveVersion += 1
  abortSmartClassificationRequest()
  state.smartRunId += 1
  stopSmartProgressTicker()
  state.smartStatus = 'idle'
  state.smartError = ''
  state.smartStep = 0
  state.smartProgressPercent = 0
  state.smartSuggestedTitle = ''
  state.smartSummary = ''
  state.smartContentType = ''
  state.smartTopics = []
  state.smartTags = []
  state.smartAliases = []
  state.smartConfidence = 0
  state.smartModel = ''
  state.smartExtraction = { status: '', source: '', warnings: [] }
  state.smartRecommendations = []
  state.smartSelectedRecommendationId = ''
  state.smartSaving = false
  state.smartSaved = false
  state.smartPermissionRequest = null
  renderSmartClassifier()
}
async function classifyCurrentPage({ requestMissingPermissions = false } = {}) {
  if (state.smartStatus === 'loading' || state.smartSaving) {
    return
  }
  const currentUrl = String(state.currentTab?.url || '').trim()
  if (!isSmartClassifiableUrl(currentUrl)) {
    showActivity({ type: 'error', message: '当前页面无法进行智能分类。' })
    return
  }
  abortSmartClassificationRequest()
  const controller = new AbortController()
  const currentTitle = getCurrentPageTitle()
  smartClassificationAbortController = controller
  const runId = state.smartRunId + 1
  state.smartRunId = runId
  state.smartStatus = 'loading'
  state.smartError = ''
  state.smartStep = 1
  state.smartProgressPercent = 0
  state.smartRecommendations = []
  state.smartSelectedRecommendationId = ''
  state.smartSaved = false
  state.smartSuggestedTitle = currentTitle
  state.smartContentType = ''
  state.smartTopics = []
  state.smartTags = []
  state.smartAliases = []
  state.smartConfidence = 0
  state.smartModel = ''
  state.smartExtraction = { status: '', source: '', warnings: [] }
  state.smartPermissionRequest = null
  renderSmartClassifier()
  startSmartProgressTicker(runId)
  try {
    const smartClassifier = await loadSmartClassifierModule()
    updateSmartProgressCheckpoint(runId, 1, 0.08)
    const settings = await loadAiProviderSettings()
    const settingsRunStillCurrent = state.smartRunId === runId
    if (!settingsRunStillCurrent) return
    updateSmartProgressCheckpoint(runId, 1, 0.12)
    smartClassifier.validateSmartAiSettings(settings)
    const validationRunStillCurrent = state.smartRunId === runId
    if (!validationRunStillCurrent) return
    await smartClassifier.ensureSmartClassifyPermissions(settings, {
      interactive: requestMissingPermissions
    })
    const permissionsRunStillCurrent = state.smartRunId === runId
    if (!permissionsRunStillCurrent) return
    updateSmartProgressCheckpoint(runId, 1, 0.18)
    const pageContext = await smartClassifier.buildCurrentPageContext({
      currentUrl,
      currentTitle,
      settings,
      signal: controller.signal,
      onProgress: (checkpoint) => updateSmartProgressCheckpoint(runId, 1, checkpoint)
    })
    const contextRunStillCurrent = state.smartRunId === runId
    if (!contextRunStillCurrent) return
    if (!advanceSmartProgressStage(runId, 2)) return
    const aiResult = await smartClassifier.requestSmartClassification({
      settings,
      pageContext,
      currentUrl,
      currentTitle,
      allFolders: state.allFolders,
      bookmarkId: state.currentPageBookmarkId || undefined,
      signal: controller.signal,
      onProgress: (checkpoint) => updateSmartProgressCheckpoint(runId, 2, checkpoint)
    })
    const classificationRunStillCurrent = state.smartRunId === runId
    if (!classificationRunStillCurrent) return
    if (!advanceSmartProgressStage(runId, 3)) return
    updateSmartProgressCheckpoint(runId, 3, 0.18)
    const { choices, selectedId } = smartClassifier.buildSmartFolderChoices(aiResult, state.folderMap, state.bookmarksBarNode?.id)
    updateSmartProgressCheckpoint(runId, 3, 0.58)
    state.smartSuggestedTitle = aiResult.title
    state.smartSummary = aiResult.summary
    state.smartContentType = aiResult.contentType
    state.smartTopics = aiResult.topics
    state.smartTags = aiResult.tags
    state.smartAliases = aiResult.aliases
    state.smartConfidence = aiResult.confidence
    state.smartModel = settings.model
    state.smartExtraction = smartClassifier.buildSmartExtractionSnapshot(pageContext)
    state.smartRecommendations = choices
    state.smartSelectedRecommendationId = selectedId
    if (state.smartRunId !== runId) return
    await runSmartProgressFinish(runId)
    if (!isSmartLoadingRunActive(runId)) return
    state.smartStatus = 'results'
    renderSmartClassifier()
  } catch (error) {
    if (state.smartRunId !== runId || controller.signal.aborted) return
    stopSmartProgressTicker()
    if (isSmartPermissionRequiredError(error)) {
      state.smartStatus = 'permission'
      state.smartPermissionRequest = error.smartPermissionRequest
      state.smartError = error.message
      renderSmartClassifier()
      return
    }
    state.smartStatus = 'error'
    state.smartError = normalizeSmartError(error)
    renderSmartClassifier()
  } finally {
    if (smartClassificationAbortController === controller) {
      smartClassificationAbortController = null
    }
  }
}
function advanceSmartProgressStage(runId: number, nextStep: number): boolean {
  if (!isSmartLoadingRunActive(runId)) {
    return false
  }

  const step = normalizeSmartLoadingStep(nextStep)
  state.smartStep = step
  state.smartProgressPercent = Math.max(
    state.smartProgressPercent,
    getSmartCheckpointProgress(step, 0)
  )
  anchorSmartProgress(state.smartProgressPercent)
  renderSmartClassifier()
  return true
}
function updateSmartProgressCheckpoint(runId: number, rawStep: number, checkpoint: number): void {
  if (!isSmartLoadingRunActive(runId)) {
    return
  }
  const step = normalizeSmartLoadingStep(rawStep)
  if (state.smartStep !== step) {
    return
  }
  const nextProgress = getSmartCheckpointProgress(step, checkpoint)
  if (nextProgress <= state.smartProgressPercent) {
    return
  }
  state.smartProgressPercent = nextProgress
  anchorSmartProgress(nextProgress)
  renderSmartClassifier()
}
function isSmartLoadingRunActive(runId: number): boolean {
  return state.smartRunId === runId && state.smartStatus === 'loading'
}
async function grantSmartPermissionAndClassify() {
  if (state.smartStatus === 'loading' || state.smartSaving) {
    return
  }
  const origins = Array.isArray(state.smartPermissionRequest?.origins)
    ? [...new Set(state.smartPermissionRequest.origins)].filter(Boolean)
    : []
  if (!origins.length) {
    await classifyCurrentPage({ requestMissingPermissions: true })
    return
  }
  try {
    const smartClassifier = await loadSmartClassifierModule()
    const granted = await smartClassifier.requestPermissions({ origins })
    if (!granted) {
      throw smartClassifier.createSmartPermissionRequiredError(origins, '未完成 AI 服务授权，暂时无法智能分类。')
    }
    await classifyCurrentPage()
  } catch (error) {
    if (isSmartPermissionRequiredError(error)) {
      state.smartStatus = 'permission'
      state.smartPermissionRequest = error.smartPermissionRequest
      state.smartError = error.message
    } else {
      state.smartStatus = 'permission'
      state.smartPermissionRequest = { origins }
      state.smartError = normalizeSmartError(error)
    }
    renderSmartClassifier()
  }
}
async function saveSmartRecommendation() {
  const recommendation = state.smartRecommendations.find((item) => item.id === state.smartSelectedRecommendationId)
  if (!recommendation || state.smartSaving || state.smartSaved) {
    return
  }
  await saveCurrentPageToSmartRecommendation(recommendation)
}
async function saveCurrentPageToSmartRecommendation(recommendation: PopupSmartRecommendation) {
  if (recommendation.kind === 'new') {
    await saveCurrentPageViaWorker({
      folderPath: recommendation.path
    }, { closeModal: false })
    return
  }
  await saveCurrentPageToFolder(recommendation.folderId || '', { closeModal: false })
}
async function saveCurrentPageToFolder(folderId: string, { closeModal = true } = {}) {
  await saveCurrentPageViaWorker({ parentId: folderId }, { closeModal })
}
async function saveCurrentPageViaWorker(
  { parentId = '', folderPath = '' } = {},
  { closeModal = true, title }: { closeModal?: boolean; title?: string } = {}
) {
  const actionTargetId = parentId || folderPath || 'current-page'
  if (state.smartSaving || isPopupActionPending('save-current-page', actionTargetId)) {
    return
  }
  let savedWithoutRefresh = false
  const session = popupSessionId
  const saveVersion = ++smartSaveVersion
  const sourceTab = state.currentTab
  const isSourceCurrent = () => session === popupSessionId && saveVersion === smartSaveVersion &&
    state.currentTab?.id === sourceTab?.id && state.currentTab?.url === sourceTab?.url
  try {
    setPopupActionPending('save-current-page', actionTargetId, true)
    state.smartSaving = true
    state.smartSaved = false
    state.smartFolderError = ''
    renderSmartSaveSurfaces()
    const currentUrl = String(state.currentTab?.url || '').trim()
    if (!isPopupWebPageUrl(currentUrl)) {
      throw new Error('当前页面不是可保存的普通网页。')
    }
    if (!parentId && !folderPath) {
      throw new Error('未找到可保存的目标文件夹。')
    }
    // Manual names must reach Chrome intact; the AI display-title limit is not
    // a bookmark-title limit.
    const nextTitle = String(title ?? state.smartSuggestedTitle).trim() || getCurrentPageTitle()
    const existingBookmark = state.currentPageBookmarkId
      ? state.bookmarkMap.get(state.currentPageBookmarkId)
      : null
    const savedBookmark = await requestBookmarkSave({
      parentId,
      folderPath,
      bookmarkId: existingBookmark?.id || state.currentPageBookmarkId || '',
      title: nextTitle,
      url: currentUrl,
      analysis: {
        summary: state.smartSummary,
        contentType: state.smartContentType,
        topics: state.smartTopics,
        tags: state.smartTags,
        aliases: state.smartAliases,
        confidence: state.smartConfidence,
        model: state.smartModel,
        extraction: state.smartExtraction
      }
    })
    if (session !== popupSessionId) return
    if (!isSourceCurrent()) {
      showActivity({ type: 'success', message: getSmartSaveSuccessMessage(savedBookmark, { parentId, folderPath }) })
      await refreshData({ preserveSearch: true })
      savedWithoutRefresh = true
      return
    }
    state.currentPageBookmarkId = savedBookmark.bookmarkId || state.currentPageBookmarkId
    await finishSmartSave({
      message: getSmartSaveSuccessMessage(savedBookmark, { parentId, folderPath }),
      closeModal,
      isCurrent: isSourceCurrent
    })
    savedWithoutRefresh = true
  } catch (error) {
    if (session !== popupSessionId) return
    if (isSourceCurrent()) {
      state.smartSaving = false
      state.smartSaved = false
      if (state.smartFolderPickerOpen) {
        state.smartFolderError = error instanceof Error ? `保存失败：${error.message}` : '保存失败，请稍后重试。'
      }
    }
    showActivity({
      type: 'error',
      message: error instanceof Error ? `保存失败：${error.message}` : '保存失败，请稍后重试。'
    })
  } finally {
    if (session === popupSessionId) {
      setPopupActionPending('save-current-page', actionTargetId, false)
      if (isSourceCurrent()) state.smartSaving = false
      if (!savedWithoutRefresh) renderSmartSaveSurfaces()
    }
  }
}
function renderSmartSaveSurfaces() {
  renderSmartClassifier()
  renderModals()
}
async function pinCurrentPageToNewTab(bookmarkId: string) {
  const bookmark = state.bookmarkMap.get(String(bookmarkId || ''))
  if (!bookmark?.url || isPopupActionPending('pin-newtab', bookmark.id)) {
    return
  }
  const session = popupSessionId
  try {
    setPopupActionPending('pin-newtab', bookmark.id, true)
    renderSmartClassifier()
    const nextSettings = await withLocalStorageTransaction(async transaction => {
      const stored = await getLocalStorage([STORAGE_KEYS.newTabWorkspaceSettings])
      const currentSettings = normalizeNewTabWorkspaceSettings(
        stored[STORAGE_KEYS.newTabWorkspaceSettings] || POPUP_DEFAULT_WORKSPACE_STORAGE
      )
      const workspace = getActiveNewTabWorkspace(currentSettings)
      const next = toggleNewTabWorkspacePin(currentSettings, workspace.id, bookmark.id)
      await setLocalStorage({ [STORAGE_KEYS.newTabWorkspaceSettings]: next }, { transaction })
      return next
    })
    if (session !== popupSessionId) return
    const pinned = getActiveNewTabWorkspace(nextSettings).pinnedIds.includes(bookmark.id)
    state.newTabPinnedIds = new Set(getActiveNewTabWorkspace(nextSettings).pinnedIds)
    void chrome.runtime?.sendMessage?.({
      type: 'curator:newtab-speed-dial-state',
      bookmarkId: bookmark.id,
      pinned: Boolean(pinned)
    }).catch(() => {})
  } catch (error) {
    if (session !== popupSessionId) return
    showActivity({
      type: 'error',
      message: error instanceof Error ? `固定失败：${error.message}` : '固定到 newtab 失败，请稍后重试。'
    })
  } finally {
    if (session === popupSessionId) {
      setPopupActionPending('pin-newtab', bookmark.id, false)
      renderSmartClassifier()
    }
  }
}
async function finishSmartSave({
  message,
  closeModal = true,
  isCurrent = () => true
}: {
  message: string
  closeModal?: boolean
  isCurrent?: () => boolean
}) {
  state.smartRunId += 1
  stopSmartProgressTicker()
  state.smartSaving = false
  state.smartSaved = true
  state.smartStatus = 'idle'
  state.smartError = ''
  state.smartStep = 0
  state.smartProgressPercent = 0
  state.smartSuggestedTitle = ''
  state.smartSummary = ''
  state.smartContentType = ''
  state.smartTopics = []
  state.smartTags = []
  state.smartAliases = []
  state.smartConfidence = 0
  state.smartModel = ''
  state.smartExtraction = { status: '', source: '', warnings: [] }
  state.smartRecommendations = []
  state.smartSelectedRecommendationId = ''
  state.smartPermissionRequest = null
  const savedFromDialog = state.smartFolderPickerOpen
  if (savedFromDialog) {
    // The save button is replaced by the confirmation. Return to search instead.
    popupDialogReturnFocusElement = null
    popupDialogReturnFocusBookmarkId = null
  }
  if (closeModal || savedFromDialog) {
    clearSmartFolderDraft()
  }
  renderSmartSaveSurfaces()
  showActivity({ type: 'success', message })
  await refreshData({ preserveSearch: true })
  if (!isCurrent()) return
  if (state.loadError) showViewNotice('已保存，书签列表刷新失败，请重新读取')
  if (savedFromDialog) return
  window.requestAnimationFrame(() => {
    if (isCurrent() && !hasOpenModal()) {
      focusSearchInput()
    }
  })
}
function getSmartSaveSuccessMessage(
  savedBookmark: { metadataWarning?: string; parentId?: string } | null | undefined,
  { parentId = '', folderPath = '' } = {}
) {
  if (savedBookmark?.metadataWarning) return savedBookmark.metadataWarning
  const folderLabel = cleanSmartText(
    folderPath ||
      state.folderMap.get(savedBookmark?.parentId || parentId)?.path ||
      state.folderMap.get(parentId)?.path ||
      '',
    48
  )
  return folderLabel ? `已保存到 ${folderLabel}` : '保存成功'
}
async function moveBookmarkToFolder(folderId: string) {
  const bookmark = state.moveTargetBookmarkId
    ? state.bookmarkMap.get(state.moveTargetBookmarkId)
    : null
  if (!bookmark || !folderId || isPopupActionPending('move', bookmark?.id || '')) {
    return
  }
  if (bookmark.parentId === folderId) {
    showMutationNotice('书签已在当前文件夹中')
    return
  }
  const movedTitle = bookmark.title
  const currentNode = findNodeById(state.rawTreeRoot, String(bookmark.id || ''))
  const previousParentId = String(currentNode?.parentId || bookmark.parentId || '')
  const previousIndex = typeof currentNode?.index === 'number' ? currentNode.index : 0
  const targetTitle = state.folderMap.get(String(folderId))?.title || '目标目录'
  const session = popupSessionId
  setPopupActionPending('move', bookmark.id, true)
  renderModals()
  try {
    checkBookmarkRevision(await getBookmarkById(bookmark.id), { parentId: previousParentId })
    await moveBookmark(bookmark.id, folderId)
    await recordPopupRecentTargetFolder(folderId)
    if (session !== popupSessionId) return
    closeDialogs({ force: true })
    await refreshData({ preserveSearch: true })
    if (session === popupSessionId) {
      if (previousParentId) {
        const activityId = `bookmark-move-${bookmark.id}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
        rememberPopupUndoPayload(activityId, {
          kind: 'batch-move',
          destinationId: folderId,
          entries: [{ bookmarkId: String(bookmark.id), parentId: previousParentId, index: previousIndex }]
        })
        showMutationNoticeWithUndo({
          id: activityId,
          message: `已移动「${movedTitle}」到 ${targetTitle}`,
          subject: movedTitle,
          action: 'undo-move-batch'
        })
      } else {
        showMutationNotice(`已移动「${movedTitle}」到 ${targetTitle}`)
      }
    }
  } catch (error) {
    if (session !== popupSessionId) return
    await refreshData({ preserveSearch: true }).catch((refreshError) => {
      console.warn('[popup-controller] refresh after bookmark move failure failed', refreshError)
    })
    if (session !== popupSessionId) return
    showActivity({
      type: 'error',
      message: error instanceof Error ? `移动失败：${error.message}` : '移动失败，请稍后重试。'
    })
  } finally {
    if (session === popupSessionId) {
      setPopupActionPending('move', bookmark.id, false)
      renderModals()
    }
  }
}
async function saveEditedBookmark() {
  const bookmark = state.editTargetBookmarkId
    ? state.bookmarkMap.get(state.editTargetBookmarkId)
    : null
  if (
    !bookmark ||
    state.editSaving ||
    hasBlockingPopupActionPending() ||
    isPopupActionPending('edit', bookmark?.id || '')
  ) {
    return
  }
  const metadataLoaded = Boolean(state.editMetadataLoaded)
  const previousManualTags = [...state.editDraftBaseManualTags]
  const previousNotes = state.editDraftBaseNotes
  const baseTitle = state.editDraftBaseTitle
  const baseUrl = state.editDraftBaseUrl
  const baseParentId = state.editDraftBaseParentId
  const savePlan = getPopupEditBookmarkSavePlan({
    bookmark: {
      title: state.editDraftBaseTitle,
      url: state.editDraftBaseUrl,
      parentId: state.editDraftBaseParentId,
      manualTags: previousManualTags,
      notes: previousNotes
    },
    draftTitle: state.editDraftTitle,
    draftUrl: state.editDraftUrl,
    draftParentId: state.editDraftParentId,
    draftManualTags: state.editDraftManualTags,
    draftTagInput: state.editDraftTagInput,
    draftNotes: state.editDraftNotes,
    metadataLoaded
  })
  state.editDraftDirty = savePlan.dirty
  if (!state.editDraftDirty) {
    renderModals()
    return
  }
  const trimmedUrl = String(state.editDraftUrl).trim()
  if (savePlan.urlChanged || !trimmedUrl) {
    if (!trimmedUrl) {
      showActivity({
        type: 'error',
        message: '网址不能为空'
      })
      return
    }
    try {
      new URL(trimmedUrl)
    } catch (error) {
      showActivity({
        type: 'error',
        message: '请输入有效的网址'
      })
      return
    }
  }
  state.editSaving = true
  const session = popupSessionId
  const currentNode = findNodeById(state.rawTreeRoot, String(bookmark.id || ''))
  let previousTitle = String(currentNode?.title ?? bookmark.title ?? state.editDraftBaseTitle)
  let previousUrl = String(currentNode?.url ?? bookmark.url ?? state.editDraftBaseUrl)
  let previousParentId = String(currentNode?.parentId || bookmark.parentId || state.editDraftBaseParentId || '')
  let previousIndex = typeof currentNode?.index === 'number' ? currentNode.index : 0
  let resolvedPreviousManualTags = [...previousManualTags]
  let resolvedPreviousNotes = previousNotes
  let displayTitle = (
    savePlan.titleChanged
      ? String(savePlan.updateChanges?.title || '').trim() || '未命名书签'
      : previousTitle
  ).trim() || '未命名书签'
  const targetFolder = savePlan.parentChanged && savePlan.parentId
    ? state.folderMap.get(String(savePlan.parentId)) || null
    : null
  const targetFolderTitle = targetFolder?.title || (savePlan.parentChanged && savePlan.parentId ? '目标目录' : '')
  setPopupActionPending('edit', bookmark.id, true)
  renderModals()
  let detailsSaved = false
  let movedSaved = false
  let savedTagIndex: BookmarkTagIndex | null = null
  const saved: Extract<PopupUndoPayload, { kind: 'bookmark-edit' }>['saved'] = {}
  const expectedMetadata = {
    manualTags: savePlan.manualTagsChanged ? previousManualTags : undefined,
    notes: savePlan.notesChanged ? previousNotes : undefined
  }
  try {
    const [liveNode, latestTagIndex] = await Promise.all([
      getBookmarkById(bookmark.id),
      savePlan.metadataPatch ? loadBookmarkTagIndex() : Promise.resolve(state.searchTagIndex)
    ])
    if (session !== popupSessionId) return
    const expectedTitle = liveNode?.title === '' && baseTitle === '未命名书签' ? '' : baseTitle
    checkBookmarkRevision(liveNode, {
      title: savePlan.titleChanged ? expectedTitle : undefined,
      url: savePlan.urlChanged || savePlan.metadataPatch ? baseUrl : undefined,
      parentId: savePlan.parentChanged ? baseParentId : undefined
    })
    if (savePlan.metadataPatch) checkManualMetadataRevision(latestTagIndex?.records[bookmark.id], expectedMetadata)
    previousTitle = String(liveNode?.title ?? bookmark.title ?? state.editDraftBaseTitle)
    previousUrl = String(liveNode?.url ?? bookmark.url ?? state.editDraftBaseUrl)
    previousParentId = String(liveNode?.parentId || bookmark.parentId || state.editDraftBaseParentId || '')
    previousIndex = typeof liveNode?.index === 'number' ? liveNode.index : previousIndex
    if (latestTagIndex) {
      const latestTagRecord = latestTagIndex.records[String(bookmark.id || '')] || null
      resolvedPreviousManualTags = [...(latestTagRecord?.manualTags || [])]
      resolvedPreviousNotes = normalizeBookmarkNotes(latestTagRecord?.notes)
    }
    const effectiveTitle = savePlan.titleChanged
      ? String(savePlan.updateChanges?.title || '').trim() || '未命名书签'
      : previousTitle
    let effectiveUrl = savePlan.urlChanged
      ? String(savePlan.updateChanges?.url || trimmedUrl)
      : previousUrl
    displayTitle = effectiveTitle.trim() || '未命名书签'
    const currentLiveFolder = previousParentId ? state.folderMap.get(previousParentId) || null : null
    const nextPath = targetFolder
      ? formatFolderPath(targetFolder, state.folderMap) || targetFolder.title
      : (currentLiveFolder
          ? formatFolderPath(currentLiveFolder, state.folderMap) || currentLiveFolder.title
          : bookmark.path || '')

    if (savePlan.updateChanges) {
      const updated = await updateBookmark(bookmark.id, savePlan.updateChanges)
      if (savePlan.titleChanged) saved.title = updated.title
      if (savePlan.urlChanged) {
        effectiveUrl = updated.url || effectiveUrl
        saved.url = effectiveUrl
      }
      detailsSaved = true
    }
    if (savePlan.parentChanged && savePlan.parentId) {
      await moveBookmark(bookmark.id, savePlan.parentId)
      saved.parentId = savePlan.parentId
      movedSaved = true
    }
    if (savePlan.metadataPatch) {
      savedTagIndex = await setBookmarkManualMetadata(
        {
          id: bookmark.id,
          title: effectiveTitle,
          url: effectiveUrl,
          path: nextPath
        },
        savePlan.metadataPatch,
        Date.now(),
        expectedMetadata
      )
      if (savePlan.manualTagsChanged) saved.manualTags = savePlan.manualTags
      if (savePlan.notesChanged) saved.notes = savePlan.notes
    }
    let urlSyncRollback: BookmarkUrlSyncRollback | undefined
    let urlSyncWarning = ''
    if (savePlan.urlChanged) {
      try {
        const urlSyncResult = await syncBookmarkUrlChanges(
          [
            {
              bookmarkId: String(bookmark.id),
              previousUrl,
              nextUrl: effectiveUrl,
              title: effectiveTitle,
              path: nextPath
            }
          ],
          { mode: 'manual-edit', skipTagSync: Boolean(savePlan.metadataPatch) }
        )
        urlSyncRollback = urlSyncResult.rollback
        if (!savedTagIndex && urlSyncResult.tagIndex) {
          savedTagIndex = urlSyncResult.tagIndex
        }
      } catch (syncError) {
        console.warn('[Curator] 编辑书签网址后同步关联存储失败', syncError)
        urlSyncWarning = formatBookmarkUrlSyncWarning(syncError, '但关联链接同步失败')
      }
    }
    if (session !== popupSessionId) return
    state.editSaving = false
    setPopupActionPending('edit', bookmark.id, false)
    closeDialogs({ force: true })
    if (savePlan.updateChanges || savePlan.parentChanged) {
      await refreshData({ preserveSearch: true })
      if (session !== popupSessionId) return
      if (savedTagIndex) {
        applyUpdatedBookmarkTagIndexLocally(savedTagIndex)
        renderMainContent({ preserveScroll: true })
      }
    } else if (savedTagIndex) {
      applyUpdatedBookmarkTagIndexLocally(savedTagIndex)
      render()
    }
    if (session === popupSessionId) {
      const activityId = `bookmark-edit-${bookmark.id}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
      rememberPopupUndoPayload(activityId, {
        kind: 'bookmark-edit',
        bookmarkId: String(bookmark.id),
        saved,
        previousTitle,
        previousUrl,
        previousParentId,
        previousIndex,
        previousManualTags: resolvedPreviousManualTags,
        previousNotes: resolvedPreviousNotes,
        titleChanged: savePlan.titleChanged,
        urlChanged: savePlan.urlChanged,
        parentChanged: Boolean(savePlan.parentChanged && savePlan.parentId),
        manualTagsChanged: savePlan.manualTagsChanged,
        notesChanged: savePlan.notesChanged,
        urlSyncRollback
      })
      const baseMessage = savePlan.parentChanged && targetFolderTitle
        ? (savePlan.updateChanges
            ? `已更新并移动：${displayTitle} → ${targetFolderTitle}`
            : `已更新：${displayTitle} 已移至 ${targetFolderTitle}`)
        : `已更新：${displayTitle}`
      const message = urlSyncWarning ? `${baseMessage}（${urlSyncWarning}）` : baseMessage
      showMutationNoticeWithUndo({
        id: activityId,
        message,
        subject: displayTitle,
        action: 'undo-edit-bookmark'
      })
    }
  } catch (error) {
    if (session !== popupSessionId) return
    const errorMessage = error instanceof Error ? error.message : '请稍后重试。'
    const detailsStepLabel = savePlan.titleChanged && savePlan.urlChanged
      ? '名称和网址'
      : savePlan.titleChanged
        ? '名称'
        : '网址'
    const succeededSteps: string[] = []
    if (detailsSaved) {
      succeededSteps.push(detailsStepLabel)
    }
    if (movedSaved) {
      succeededSteps.push('目录移动')
    }
    const failedStepLabel = savePlan.updateChanges && !detailsSaved
      ? detailsStepLabel
      : savePlan.parentChanged && savePlan.parentId && !movedSaved
        ? '目录移动'
        : savePlan.manualTagsChanged && savePlan.notesChanged
          ? '标签和备注'
          : savePlan.manualTagsChanged
            ? '标签'
            : '备注'
    if (succeededSteps.length > 0) {
      const titleSaved = Boolean(detailsSaved && savePlan.titleChanged)
      const urlSaved = Boolean(detailsSaved && savePlan.urlChanged)
      if (titleSaved && savePlan.updateChanges?.title !== undefined) {
        state.editDraftBaseTitle = savePlan.updateChanges.title
        state.editDraftTitle = savePlan.updateChanges.title
      }
      if (urlSaved && saved.url !== undefined) {
        state.editDraftBaseUrl = saved.url
        state.editDraftUrl = saved.url
      }
      if (movedSaved && savePlan.parentId) {
        state.editDraftBaseParentId = savePlan.parentId
      }
      state.editDraftDirty = isCurrentEditDraftDirty()
      const activityId = `bookmark-edit-${bookmark.id}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
      rememberPopupUndoPayload(activityId, {
        kind: 'bookmark-edit',
        bookmarkId: String(bookmark.id),
        saved,
        previousTitle,
        previousUrl,
        previousParentId,
        previousIndex,
        previousManualTags: resolvedPreviousManualTags,
        previousNotes: resolvedPreviousNotes,
        titleChanged: titleSaved,
        urlChanged: urlSaved,
        parentChanged: movedSaved,
        manualTagsChanged: false,
        notesChanged: false
      })
      await refreshData({ preserveSearch: true }).catch(() => {})
      if (session !== popupSessionId) return
      showActivity({
        id: activityId,
        type: 'error',
        message: `${succeededSteps.join('与')}已保存，但${failedStepLabel}保存失败：${errorMessage}`,
        subject: displayTitle,
        action: 'undo-edit-bookmark',
        actionLabel: '撤销已保存部分'
      })
    } else {
      showActivity({
        type: 'error',
        message: `保存${failedStepLabel}失败：${errorMessage}`
      })
    }
  } finally {
    if (session === popupSessionId) {
      state.editSaving = false
      setPopupActionPending('edit', bookmark.id, false)
      renderModals()
    }
  }
}
async function deleteBookmark(bookmarkId: string) {
  if (getPopupQuicklinkView()?.bookmarkId === bookmarkId) {
    closePopupQuicklinkBar({ restoreFocus: false })
  }
  const bookmark = bookmarkId ? state.bookmarkMap.get(bookmarkId) : null
  if (!bookmark || hasBlockingPopupActionPending() || isPopupActionPending('delete', bookmark.id)) {
    return
  }
  const session = popupSessionId
  setPopupActionPending('delete', bookmark.id, true)
  render()
  try {
    const recycleBin = await loadRecycleBinModule()
    const recycleId = `recycle-${bookmark.id}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
    const deleted = await recycleBin.deleteBookmarkToRecycle(bookmark.id, {
      recycleId,
      bookmarkId: String(bookmark.id),
      title: bookmark.title,
      url: bookmark.url,
      parentId: String(bookmark.parentId || ''),
      index: Number.isFinite(Number(bookmark.index)) ? Number(bookmark.index) : 0,
      path: bookmark.path || '',
      source: '弹窗删除',
      deletedAt: Date.now()
    }, {
      expectedUrl: bookmark.url
    })
    if (!deleted) {
      throw new Error('书签已更改或移动，已取消删除。')
    }
    if (session !== popupSessionId) return
    showActivity({
      id: recycleId,
      type: 'success',
      message: `已删除 ${bookmark.title}`,
      subject: bookmark.title,
      action: 'undo-delete',
      actionLabel: '撤销',
      recycleId
    })
    await refreshData({ preserveSearch: true })
  } catch (error) {
    if (session !== popupSessionId) return
    showActivity({
      type: 'error',
      message: error instanceof Error ? `删除失败：${error.message}` : '删除失败，请稍后重试。'
    })
  } finally {
    if (session === popupSessionId) {
      setPopupActionPending('delete', bookmark.id, false)
      render()
    }
  }
}
async function undoDelete(activity: PopupActivity) {
  const recycleId = activity.recycleId!
  if (isPopupActionPending('undo-delete', recycleId)) {
    return
  }
  const session = popupSessionId
  setPopupActionPending('undo-delete', recycleId, true)
  popupActivities.publish({
    ...activity, type: 'pending', message: `正在恢复 ${activity.subject || '书签'}`
  })
  try {
    const recycleBin = await loadRecycleBinModule()
    const restored = await recycleBin.restoreBookmarkFromRecycleEntry(recycleId)
    if (session !== popupSessionId) return
    await refreshData({ preserveSearch: true })
    if (session !== popupSessionId) return
    highlightRestoredItem(restored.id)
    popupActivities.publish({
      id: activity.id, type: 'success', message: `已恢复 ${activity.subject || '书签'}`,
      duration: 1500
    })
  } catch (error) {
    if (session !== popupSessionId) return
    const recoverable = await loadRecycleBinModule()
      .then(module => module.loadRecycleBinEntries())
      .then(entries => entries.some(entry => entry.recycleId === recycleId))
      .catch(() => true)
    if (session !== popupSessionId) return
    popupActivities.publish({
      ...activity,
      type: 'error',
      message: `恢复失败：${activity.subject || '书签'}`,
      detail: error instanceof Error ? error.message : '请稍后重试。',
      action: recoverable ? 'undo-delete' : '',
      actionLabel: recoverable ? '重试' : '',
      recycleId: recoverable ? recycleId : undefined
    })
  } finally {
    if (session === popupSessionId) setPopupActionPending('undo-delete', recycleId, false)
  }
}
function activateBookmark(bookmarkId: string, disposition: BookmarkOpenDisposition): void {
  if (disposition === 'current-tab') void openBookmarkInCurrentTab(bookmarkId)
  else void openBookmark(bookmarkId, disposition === 'background')
}
async function openBookmark(bookmarkId: string, background = false, resolvedUrl?: string) {
  cancelPendingSearchActivation()
  const bookmark = state.bookmarkMap.get(bookmarkId)
  if (!bookmark?.url || hasBlockingPopupActionPending()) {
    return
  }
  let targetUrl = resolvedUrl || ''
  if (!targetUrl) {
    if (
      activePopupFastPathMatch &&
      activePopupFastPathMatch.bookmarkId === bookmarkId &&
      state.searchQuery.trim()
    ) {
      targetUrl = activePopupFastPathMatch.expandedUrl
    } else {
      const template = parseParameterizedBookmarkUrl(bookmark.url)
      if (template) {
        openPopupQuicklinkBar(bookmark, template, background ? 'background' : 'foreground')
        return
      }
      targetUrl = bookmark.url
    }
  }
  try {
    await createTab({ url: targetUrl, active: !background })
    if (background) {
      void recordPopupBookmarkOpen(bookmark)
      showActivity({ type: 'success', message: '已在后台打开' })
    } else {
      await settlePopupBookmarkOpenRecord(bookmark)
      closeTransientPopup()
    }
  } catch (error) {
    console.warn('Popup 打开书签失败。', error)
    showActivity({
      type: 'error',
      message: error instanceof Error ? `打开失败：${error.message}` : '打开失败，请稍后重试。'
    })
  }
}
async function openBookmarkInCurrentTab(bookmarkId: string, resolvedUrl?: string) {
  cancelPendingSearchActivation()
  const bookmark = state.bookmarkMap.get(bookmarkId)
  if (!bookmark?.url || hasBlockingPopupActionPending() || isPopupActionPending('open-current-tab', bookmarkId)) {
    return
  }
  let targetUrl = resolvedUrl || ''
  if (!targetUrl) {
    if (
      activePopupFastPathMatch &&
      activePopupFastPathMatch.bookmarkId === bookmarkId &&
      state.searchQuery.trim()
    ) {
      targetUrl = activePopupFastPathMatch.expandedUrl
    } else {
      const template = parseParameterizedBookmarkUrl(bookmark.url)
      if (template) {
        openPopupQuicklinkBar(bookmark, template, 'current-tab')
        return
      }
      targetUrl = bookmark.url
    }
  }
  setPopupActionPending('open-current-tab', bookmarkId, true)
  try {
    await updateCurrentTabUrl(targetUrl)
    await settlePopupBookmarkOpenRecord(bookmark)
    closeTransientPopup()
  } catch (error) {
    console.warn('Popup 在当前标签页打开书签失败。', error)
    showActivity({
      type: 'error',
      message: error instanceof Error ? `打开失败：${error.message}` : '打开失败，请稍后重试。'
    })
  } finally {
    setPopupActionPending('open-current-tab', bookmarkId, false)
  }
}
function resetMoveCreateState(): void {
  state.moveCreateOpen = false
  state.moveCreateTitle = ''
  state.moveCreateParentId = ''
  state.moveCreateError = ''
  state.moveCreateSaving = false
}

function getMoveBlockedFolderIds(): Set<string> {
  if (state.moveTargetMode !== 'folder' || !state.moveTargetFolderId) {
    return new Set()
  }
  const folderNode = findNodeById(state.rawTreeRoot, state.moveTargetFolderId)
  return folderNode ? collectFolderDescendantIds(folderNode) : new Set()
}

function resolveDefaultMoveCreateParentId(): string {
  const blocked = getMoveBlockedFolderIds()
  const candidates: string[] = []
  if (state.selectedFolderFilterId) {
    candidates.push(String(state.selectedFolderFilterId))
  }
  if (state.moveTargetMode === 'bookmark' && state.moveTargetBookmarkId) {
    const bookmark = state.bookmarkMap.get(state.moveTargetBookmarkId)
    if (bookmark?.parentId) {
      candidates.push(String(bookmark.parentId))
    }
  }
  if (state.bookmarksBarNode?.id) {
    candidates.push(String(state.bookmarksBarNode.id))
  }
  for (const root of getSidebarRootFolders()) {
    if (root.id) {
      candidates.push(String(root.id))
    }
  }
  for (const candidate of candidates) {
    if (candidate && candidate !== ROOT_ID && state.folderMap.has(candidate) && !blocked.has(candidate)) {
      return candidate
    }
  }
  return ''
}

function scrollSidebarFolderIntoView(folderId: string): void {
  const targetId = String(folderId || '')
  if (!targetId) return
  window.requestAnimationFrame(() => {
    const folderRow = document.querySelector<HTMLElement>(
      `.t-skel-content .popup-folder-tree [data-folder-row-id="${CSS.escape(targetId)}"]`
    )
    folderRow?.scrollIntoView({ block: 'nearest' })
  })
}

async function removeEmptyCreatedFolderForUndo(created: CreatedMoveFolder): Promise<void> {
  if (!created.id || created.id === ROOT_ID) return
  try {
    const folderNode = await getFreshBookmarkSubtree(created.id)
    if (
      folderNode &&
      folderNode.title === created.title &&
      folderNode.parentId === created.parentId &&
      !folderNode.url &&
      !isProtectedBookmarkFolder(folderNode) &&
      (!folderNode.children || folderNode.children.length === 0)
    ) {
      await removeBookmark(created.id)
    }
  } catch {
    // Ignore cleanup errors if folder was already removed or modified elsewhere.
  }
}

function resetFolderDialogState(): void {
  state.folderDialogMode = null
  state.folderDeleteSnapshot = null
  state.folderDialogTargetId = ''
  state.folderDialogInitialTargetId = ''
  state.folderDialogInitialTitle = ''
  state.folderDialogTitle = ''
  state.folderDialogError = ''
  state.folderDialogSaving = false
  state.folderDialogPickerOpen = false
  state.folderDialogSearchQuery = ''
}

function resetSelectionState(): void {
  const changed = state.selectionMode || state.selectedBookmarkIds.size > 0 || Boolean(state.selectionAnchorBookmarkId)
  state.selectionMode = false
  state.selectedBookmarkIds = new Set()
  state.selectionAnchorBookmarkId = ''
  if (changed) {
    popupSelectionVersion += 1
  }
}

function getVisibleSelectionBookmarkIds(): string[] {
  if (state.debouncedQuery) {
    return state.searchResults.map((bookmark) => String(bookmark.id || ''))
  }
  return getFilteredBookmarks().map((bookmark) => String(bookmark.id || ''))
}

function prunePopupSelectionToCurrentView(): void {
  if (!state.selectionMode || !state.selectedBookmarkIds.size) {
    return
  }
  const visibleIds = getVisibleSelectionBookmarkIds()
  const next = pruneSelectionToVisibleIds(state.selectedBookmarkIds, visibleIds)
  if (next !== state.selectedBookmarkIds) {
    state.selectedBookmarkIds = next
    if (state.selectionAnchorBookmarkId && !next.has(state.selectionAnchorBookmarkId)) {
      state.selectionAnchorBookmarkId = ''
    }
    popupSelectionVersion += 1
  }
}

function reconcileSelectionState(): void {
  if (!state.selectionMode) {
    return
  }
  if (state.bookmarkReorderMode) {
    resetSelectionState()
    return
  }
  const visibleIds = getVisibleSelectionBookmarkIds().filter((id) => state.bookmarkMap.has(id))
  const next = pruneSelectionToVisibleIds(state.selectedBookmarkIds, visibleIds)
  if (next !== state.selectedBookmarkIds) {
    state.selectedBookmarkIds = next
    if (state.selectionAnchorBookmarkId && !next.has(state.selectionAnchorBookmarkId)) {
      state.selectionAnchorBookmarkId = ''
    }
    popupSelectionVersion += 1
  }
}

function locateBookmarkFolder(bookmarkId: string): void {
  const bookmark = state.bookmarkMap.get(String(bookmarkId || ''))
  const parentId = String(bookmark?.parentId || '')
  if (!bookmark || !parentId || !findNodeById(state.rawTreeRoot, parentId)) {
    return
  }
  cancelPendingSearchActivation()
  resetBookmarkReorderModeState()
  resetFolderFilterQuery()
  state.selectedFolderFilterId = parentId
  state.filteredBookmarksCacheKey = ''
  if (state.searchQuery || state.debouncedQuery) {
    setSearchQuery('', { immediate: true })
  }
  if (state.selectionMode) {
    prunePopupSelectionToCurrentView()
  }
  const bookmarks = getFilteredBookmarks()
  const targetIndex = bookmarks.findIndex((item) => String(item.id) === String(bookmark.id))
  clearQueuedKeyboardNavigation()
  state.keyboardPane = 'bookmarks'
  state.activeResultIndex = targetIndex >= 0 ? targetIndex : (bookmarks.length ? 0 : -1)
  renderChrome()
  renderMainContent({ preserveScroll: false })
  const folder = state.folderMap.get(parentId)
  showViewNotice(`已定位到「${folder?.path || folder?.title || '所在文件夹'}」`)
  scrollSidebarFolderIntoView(parentId)
}

function enterSelectionMode(): void {
  closePopupQuicklinkBar({ restoreFocus: false })
  if (state.bookmarkReorderMode) {
    resetBookmarkReorderModeState()
  }
  const visibleIds = getVisibleSelectionBookmarkIds()
  if (!visibleIds.length) {
    showViewNotice('当前没有可选择的书签')
    return
  }
  state.selectionMode = true
  state.selectedBookmarkIds = new Set()
  state.selectionAnchorBookmarkId = ''
  popupSelectionVersion += 1
  if (state.viewNoticeMessage) {
    clearViewNotice()
    renderChrome()
  }
  renderMainContent({ preserveScroll: true })
}

function enterSelectionModeWithBookmark(bookmarkId: string): void {
  closePopupQuicklinkBar({ restoreFocus: false })
  const id = String(bookmarkId || '')
  if (!id || state.batchActionBusy) {
    return
  }
  if (state.bookmarkReorderMode) {
    resetBookmarkReorderModeState()
  }
  const visibleIds = getVisibleSelectionBookmarkIds()
  if (!visibleIds.includes(id)) {
    return
  }
  if (!state.selectionMode) {
    state.selectionMode = true
    state.selectedBookmarkIds = new Set([id])
    state.selectionAnchorBookmarkId = id
    popupSelectionVersion += 1
    if (state.viewNoticeMessage) {
      clearViewNotice()
      renderChrome()
    }
    renderMainContent({ preserveScroll: true })
    return
  }
  toggleBookmarkSelection(id, false)
}

function exitSelectionMode(): void {
  if (!state.selectionMode) {
    return
  }
  resetSelectionState()
  if (state.viewNoticeMessage) {
    clearViewNotice()
    renderChrome()
  }
  renderMainContent({ preserveScroll: true })
}

function toggleBookmarkSelection(bookmarkId: string, shiftKey = false): void {
  if (!state.selectionMode || state.batchActionBusy) {
    return
  }
  const visibleIds = getVisibleSelectionBookmarkIds()
  const result = computeMultiSelectToggle(
    state.selectedBookmarkIds,
    visibleIds,
    bookmarkId,
    state.selectionAnchorBookmarkId,
    shiftKey
  )
  state.selectedBookmarkIds = result.selectedIds
  state.selectionAnchorBookmarkId = result.anchorId
  popupSelectionVersion += 1
  renderMainContent({ preserveScroll: true })
}

function applyBookmarkSwipeSelection(result: PopupBookmarkSelection): void {
  if (!state.selectionMode || state.batchActionBusy) {
    return
  }
  if (
    result.selectedIds.size === state.selectedBookmarkIds.size &&
    [...result.selectedIds].every((id) => state.selectedBookmarkIds.has(id)) &&
    result.anchorId === state.selectionAnchorBookmarkId
  ) {
    return
  }
  state.selectedBookmarkIds = result.selectedIds
  state.selectionAnchorBookmarkId = result.anchorId
  popupSelectionVersion += 1
  renderMainContent({ preserveScroll: true })
}

function selectAllVisibleBookmarks(): void {
  if (!state.selectionMode || state.batchActionBusy) {
    return
  }
  const visibleIds = getVisibleSelectionBookmarkIds()
  if (!visibleIds.length) return
  state.selectedBookmarkIds = new Set(visibleIds)
  state.selectionAnchorBookmarkId = visibleIds[visibleIds.length - 1] || ''
  popupSelectionVersion += 1
  renderMainContent({ preserveScroll: true })
}

function clearBookmarkSelection(): void {
  if (!state.selectionMode || state.batchActionBusy || !state.selectedBookmarkIds.size) {
    return
  }
  state.selectedBookmarkIds = new Set()
  state.selectionAnchorBookmarkId = ''
  popupSelectionVersion += 1
  renderMainContent({ preserveScroll: true })
}

function toggleSelectAllVisibleBookmarks(): void {
  if (!state.selectionMode || state.batchActionBusy) {
    return
  }
  const visibleIds = getVisibleSelectionBookmarkIds()
  const selectedVisibleCount = visibleIds.filter((id) => state.selectedBookmarkIds.has(id)).length
  if (visibleIds.length > 0 && selectedVisibleCount === visibleIds.length) {
    clearBookmarkSelection()
  } else {
    selectAllVisibleBookmarks()
  }
}

function openBatchMoveDialog(returnFocusElement: HTMLElement | null = null): void {
  if (hasBlockingPopupActionPending() || state.batchActionBusy) {
    return
  }
  if (shouldBlockDirtyEditClose()) {
    return
  }
  const orderedSelectedIds = getVisibleSelectionBookmarkIds().filter((id) =>
    state.selectedBookmarkIds.has(id) && state.bookmarkMap.has(id)
  )
  if (!orderedSelectedIds.length) {
    showViewNotice('请先选择要移动的书签')
    return
  }
  rememberDialogReturnFocus(returnFocusElement)
  editMetadataRequestId += 1
  state.editTargetBookmarkId = null
  resetFolderDialogState()
  resetBatchTagDialogState()
  state.moveTargetMode = 'batch'
  state.moveTargetBookmarkId = null
  state.moveTargetFolderId = null
  state.moveTargetBookmarkIds = orderedSelectedIds
  state.moveSearchQuery = ''
  resetMoveCreateState()
  ensurePopupMoveRecommendationContext()
  render()
}

function openBatchTagDialog(returnFocusElement: HTMLElement | null = null): void {
  if (hasBlockingPopupActionPending() || state.batchActionBusy) {
    return
  }
  if (shouldBlockDirtyEditClose()) {
    return
  }
  const orderedSelectedIds = getVisibleSelectionBookmarkIds().filter((id) =>
    state.selectedBookmarkIds.has(id) && state.bookmarkMap.has(id)
  )
  if (!orderedSelectedIds.length) {
    showViewNotice('请先选择要打标签的书签')
    return
  }
  rememberDialogReturnFocus(returnFocusElement)
  editMetadataRequestId += 1
  state.editTargetBookmarkId = null
  state.moveTargetBookmarkId = null
  state.moveTargetFolderId = null
  state.moveTargetBookmarkIds = []
  state.moveTargetMode = 'bookmark'
  resetFolderDialogState()
  resetMoveCreateState()
  state.batchTagTargetBookmarkIds = orderedSelectedIds
  state.batchTagDraftTags = []
  state.batchTagInput = ''
  state.batchTagError = ''
  state.batchTagSaving = false
  render()
  if (!state.searchTagIndex) {
    const session = popupSessionId
    void loadBookmarkTagIndex().then((loadedTagIndex) => {
      if (session !== popupSessionId) return
      state.searchTagIndex = loadedTagIndex
      publishPopupSearchAutocompleteSource()
      if (state.batchTagTargetBookmarkIds.length) {
        renderModals()
      }
    }).catch(() => {})
  }
}

async function applyBatchTagsToSelectedBookmarks(): Promise<void> {
  if (!state.batchTagTargetBookmarkIds.length || state.batchTagSaving || state.batchActionBusy || hasBlockingPopupActionPending()) {
    return
  }
  const tagsToApply = normalizeBookmarkTags([...state.batchTagDraftTags, state.batchTagInput])
  if (!tagsToApply.length) {
    state.batchTagError = '请输入或选择至少一个标签'
    renderModals()
    return
  }
  const targetBookmarks = state.batchTagTargetBookmarkIds
    .map((id) => state.bookmarkMap.get(id))
    .filter((bookmark): bookmark is PopupSearchBookmark => Boolean(bookmark))
  if (!targetBookmarks.length) {
    closeDialogs({ force: true })
    return
  }

  const session = popupSessionId
  state.batchTagSaving = true
  state.batchTagError = ''
  state.batchActionBusy = true
  setPopupActionPending('batch-tag', 'selection', true)
  renderModals()
  renderMainContent({ preserveScroll: true })

  try {
    const result = await addManualTagsToBookmarksDetailed(targetBookmarks, tagsToApply)
    if (session !== popupSessionId) return
    state.batchTagSaving = false
    state.batchActionBusy = false
    setPopupActionPending('batch-tag', 'selection', false)
    applyUpdatedBookmarkTagIndexLocally(result.index)
    closeDialogs({ force: true })
    exitSelectionMode()
    const updatedCount = result.updatedBookmarkIds.length
    const truncatedCount = result.truncatedBookmarkIds.length
    const truncatedSet = new Set(result.truncatedBookmarkIds)
    const unchangedCount = result.skippedBookmarkIds.filter(
      (bookmarkId) => !truncatedSet.has(bookmarkId)
    ).length
    if (updatedCount === 0) {
      if (truncatedCount > 0) {
        showMutationNotice(`所选 ${targetBookmarks.length} 个书签已达 12 标签上限，未新增标签`)
      } else {
        showMutationNotice(`所选 ${targetBookmarks.length} 个书签已包含这些标签，无需重复添加`)
      }
    } else {
      const detailParts: string[] = []
      if (truncatedCount > 0) {
        detailParts.push(`${truncatedCount} 个因 12 标签上限被截断`)
      }
      if (unchangedCount > 0) {
        detailParts.push(`${unchangedCount} 个已包含相同标签`)
      }
      const message = detailParts.length > 0
        ? `已为 ${updatedCount} 个书签添加标签（${detailParts.join('，')}）`
        : `已为 ${updatedCount} 个书签添加 ${tagsToApply.length} 个标签`
      if (result.undoEntries.length > 0) {
        const activityId = `batch-tag-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
        rememberPopupUndoPayload(activityId, {
          kind: 'batch-tag',
          entries: result.undoEntries,
          updatedCount
        })
        showMutationNoticeWithUndo({
          id: activityId,
          message,
          action: 'undo-batch-tag'
        })
      } else {
        showMutationNotice(message)
      }
    }
  } catch (error) {
    if (session !== popupSessionId) return
    state.batchTagError = error instanceof Error ? `批量添加标签失败：${error.message}` : '批量添加标签失败，请稍后重试。'
    renderModals()
  } finally {
    if (session === popupSessionId) {
      state.batchTagSaving = false
      state.batchActionBusy = false
      setPopupActionPending('batch-tag', 'selection', false)
      render()
    }
  }
}

type MovedBookmark = Extract<PopupUndoPayload, { kind: 'batch-move' }>['entries'][number]

async function moveBookmarkBatch(
  targets: readonly PopupSearchBookmark[],
  destinationId: string,
  moved: MovedBookmark[]
): Promise<void> {
  // Snapshot all indices before the first move shifts the remaining siblings.
  const entries = targets.map(bookmark => ({
    bookmarkId: String(bookmark.id),
    parentId: String(bookmark.parentId || ''),
    index: Number.isFinite(Number(bookmark.index)) ? Math.trunc(Number(bookmark.index)) : 0
  }))
  for (const entry of entries) {
    checkBookmarkRevision(await getBookmarkById(entry.bookmarkId), { parentId: entry.parentId })
    await moveBookmark(entry.bookmarkId, destinationId)
    moved.push(entry)
  }
}

async function reportInterruptedMove(
  entries: MovedBookmark[],
  destinationId: string,
  total: number,
  error: unknown,
  createdFolder?: CreatedMoveFolder
): Promise<void> {
  const session = popupSessionId
  for (const entry of entries) state.selectedBookmarkIds.delete(entry.bookmarkId)
  if (hasOpenModal()) closeDialogs({ force: true })
  const id = `batch-move-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  rememberPopupUndoPayload(id, { kind: 'batch-move', destinationId, entries, createdFolder })
  await refreshData({ preserveSearch: true }).catch(refreshError => {
    console.warn('[popup-controller] refresh after batch move failure failed', refreshError)
  })
  if (session !== popupSessionId) return
  const remaining = total - entries.length
  showActivity({
    id,
    type: 'error',
    message: remaining
      ? `已移动 ${entries.length} 个书签，还有 ${remaining} 个未移动`
      : `已移动 ${entries.length} 个书签，刷新失败`,
    detail: error instanceof Error ? error.message : '请稍后重试。',
    action: 'undo-move-batch',
    actionLabel: '撤销'
  })
}

async function moveBookmarksToFolder(
  bookmarkIds: readonly string[],
  targetFolderId: string,
  { closeDialog = false, exitSelection = false }: { closeDialog?: boolean; exitSelection?: boolean } = {}
): Promise<void> {
  const targetId = String(targetFolderId || '').trim()
  if (!targetId || state.batchActionBusy || hasBlockingPopupActionPending()) {
    return
  }
  const orderedBookmarks = bookmarkIds
    .map((id) => state.bookmarkMap.get(String(id || '')))
    .filter((bookmark): bookmark is PopupSearchBookmark => Boolean(bookmark))
  if (!orderedBookmarks.length) {
    if (closeDialog) closeDialogs({ force: true })
    return
  }

  const toMove = orderedBookmarks.filter((bookmark) => String(bookmark.parentId || '') !== targetId)
  if (!toMove.length) {
    showMutationNotice(orderedBookmarks.length === 1 ? '书签已在目标文件夹中' : '所选书签已在当前文件夹中')
    return
  }

  const targetFolder = state.folderMap.get(targetId)
  const targetLabel = targetFolder?.title || '目标文件夹'

  const session = popupSessionId
  state.batchActionBusy = true
  setPopupActionPending('batch-move', 'selection', true)
  renderModals()
  renderMainContent({ preserveScroll: true })

  const movedEntries: MovedBookmark[] = []
  try {
    await moveBookmarkBatch(toMove, targetId, movedEntries)
    if (movedEntries.length > 0) await recordPopupRecentTargetFolder(targetId)
    if (session !== popupSessionId) return
    if (closeDialog) closeDialogs({ force: true })
    if (exitSelection) exitSelectionMode()
    await refreshData({ preserveSearch: true })
    if (session !== popupSessionId) return
    const activityId = `batch-move-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
    rememberPopupUndoPayload(activityId, { kind: 'batch-move', entries: movedEntries, destinationId: targetId })
    showActivity({
      id: activityId,
      type: 'success',
      message: movedEntries.length === 1
        ? `已移动到「${targetLabel}」`
        : `已移动 ${movedEntries.length} 个书签到「${targetLabel}」`,
      subject: movedEntries.length === 1 ? (toMove[0]?.title || '书签') : `${movedEntries.length} 个书签`,
      action: 'undo-move-batch',
      actionLabel: '撤销'
    })
  } catch (error) {
    if (session !== popupSessionId) return
    if (movedEntries.length) {
      await reportInterruptedMove(movedEntries, targetId, toMove.length, error)
      return
    }
    await refreshData({ preserveSearch: true }).catch((refreshError) => {
      console.warn('[popup-controller] refresh after batch move failure failed', refreshError)
    })
    if (session !== popupSessionId) return
    showActivity({
      type: 'error',
      message: error instanceof Error ? `移动失败：${error.message}` : '移动失败，请稍后重试。'
    })
  } finally {
    if (session === popupSessionId) {
      state.batchActionBusy = false
      setPopupActionPending('batch-move', 'selection', false)
      render()
    }
  }
}

async function moveSelectedBookmarksToFolder(targetFolderId: string): Promise<void> {
  await moveBookmarksToFolder(state.moveTargetBookmarkIds, targetFolderId, {
    closeDialog: true,
    exitSelection: true
  })
}

async function deleteSelectedBookmarks(): Promise<void> {
  if (state.batchActionBusy || hasBlockingPopupActionPending()) {
    return
  }
  const orderedBookmarks = getVisibleSelectionBookmarkIds()
    .filter((id) => state.selectedBookmarkIds.has(id))
    .map((id) => state.bookmarkMap.get(id))
    .filter((bookmark): bookmark is PopupSearchBookmark => Boolean(bookmark))
  if (!orderedBookmarks.length) {
    showViewNotice('请先选择要删除的书签')
    return
  }

  const session = popupSessionId
  state.batchActionBusy = true
  setPopupActionPending('batch-delete', 'selection', true)
  renderMainContent({ preserveScroll: true })

  try {
    const recycleBin = await loadRecycleBinModule()
    const result = await recycleBin.deleteBookmarksBatchToRecycle(
      orderedBookmarks.map((bookmark) => ({
        bookmarkId: String(bookmark.id),
        title: bookmark.title || '未命名书签',
        url: bookmark.url,
        parentId: String(bookmark.parentId || ''),
        index: Number.isFinite(Number(bookmark.index)) ? Math.trunc(Number(bookmark.index)) : 0,
        path: bookmark.path || ''
      })),
      '弹窗批量删除',
      { requireSelectedParent: true, requireSelectedTitle: true }
    )
    if (session !== popupSessionId) return
    exitSelectionMode()
    await refreshData({ preserveSearch: true })
    if (session !== popupSessionId) return
    if (!result.deletedIds.length) {
      showActivity({ type: 'error', message: '选中的书签已变化或无法删除，已取消本次批量删除。' })
      return
    }
    const activityId = `batch-delete-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
    rememberPopupUndoPayload(activityId, { kind: 'batch-delete', recycleIds: result.recycleIds })
    const countText = `${result.deletedIds.length} 个书签`
    const skippedCount = (result.skippedCount || 0) + result.failedCount
    showActivity({
      id: activityId,
      type: result.recycleSyncPending ? 'error' : 'success',
      message: skippedCount
        ? `已删除 ${countText}（${skippedCount} 个已跳过）`
        : `已删除 ${countText}`,
      detail: result.recycleSyncPending ? '回收站记录待同步，请保留当前页面并重试。' : '',
      subject: countText,
      action: 'undo-delete-batch',
      actionLabel: '撤销'
    })
  } catch (error) {
    if (session !== popupSessionId) return
    showActivity({
      type: 'error',
      message: error instanceof Error ? `批量删除失败：${error.message}` : '批量删除失败，请稍后重试。'
    })
  } finally {
    if (session === popupSessionId) {
      state.batchActionBusy = false
      setPopupActionPending('batch-delete', 'selection', false)
      renderMainContent({ preserveScroll: true })
    }
  }
}

function openCreateFolderDialog(
  parentFolderId = '',
  returnFocusElement: HTMLElement | null = null
): void {
  if (hasBlockingPopupActionPending() || shouldBlockDirtyEditClose()) {
    return
  }
  const requestedId = String(parentFolderId || '').trim()
  const targetId = requestedId && requestedId !== 'all'
    ? requestedId
    : String(getSelectedFolderNode()?.id || state.bookmarksBarNode?.id || getSidebarRootFolders()[0]?.id || '').trim()
  const targetNode = findNodeById(state.rawTreeRoot, targetId)
  if (!targetNode || targetNode.url) {
    showActivity({ type: 'error', message: '找不到可用于新建文件夹的目录。' })
    return
  }
  rememberDialogReturnFocus(returnFocusElement)
  editMetadataRequestId += 1
  state.editTargetBookmarkId = null
  state.moveTargetBookmarkId = null
  state.moveTargetFolderId = null
  state.moveTargetBookmarkIds = []
  state.moveTargetMode = 'bookmark'
  resetBatchTagDialogState()
  state.folderDialogMode = 'create'
  state.folderDialogTargetId = String(targetNode.id)
  state.folderDialogInitialTargetId = String(targetNode.id)
  state.folderDialogTitle = ''
  state.folderDialogError = ''
  state.folderDialogSaving = false
  state.folderDialogPickerOpen = false
  state.folderDialogSearchQuery = ''
  dispatchPopupFolderPickerChange('folder-create', getCreateFolderParentPickerState())
  render()
}

function openRenameFolderDialog(
  folderId = '',
  returnFocusElement: HTMLElement | null = null
): void {
  if (hasBlockingPopupActionPending() || shouldBlockDirtyEditClose()) {
    return
  }
  const targetId = String(folderId || getSelectedFolderNode()?.id || '').trim()
  const targetNode = findNodeById(state.rawTreeRoot, targetId)
  if (!targetNode || isProtectedBookmarkFolder(targetNode)) {
    showViewNotice('系统根文件夹不支持重命名')
    return
  }
  rememberDialogReturnFocus(returnFocusElement)
  editMetadataRequestId += 1
  state.editTargetBookmarkId = null
  state.moveTargetBookmarkId = null
  state.moveTargetFolderId = null
  state.moveTargetBookmarkIds = []
  state.moveTargetMode = 'bookmark'
  resetBatchTagDialogState()
  state.folderDialogMode = 'rename'
  state.folderDialogTargetId = String(targetNode.id)
  state.folderDialogInitialTitle = String(targetNode.title || '')
  state.folderDialogTitle = state.folderDialogInitialTitle
  state.folderDialogError = ''
  state.folderDialogSaving = false
  render()
}

function openMoveFolderDialog(
  folderId = '',
  returnFocusElement: HTMLElement | null = null
): void {
  if (hasBlockingPopupActionPending() || shouldBlockDirtyEditClose()) {
    return
  }
  const targetId = String(folderId || getSelectedFolderNode()?.id || '').trim()
  const targetNode = findNodeById(state.rawTreeRoot, targetId)
  if (!targetNode || isProtectedBookmarkFolder(targetNode)) {
    showViewNotice('系统根文件夹不支持移动')
    return
  }
  rememberDialogReturnFocus(returnFocusElement)
  editMetadataRequestId += 1
  state.editTargetBookmarkId = null
  resetFolderDialogState()
  resetBatchTagDialogState()
  state.moveTargetMode = 'folder'
  state.moveTargetBookmarkId = null
  state.moveTargetBookmarkIds = []
  state.moveTargetFolderId = String(targetNode.id)
  state.moveSearchQuery = ''
  resetMoveCreateState()
  ensurePopupMoveRecommendationContext()
  render()
}

function openDeleteFolderDialog(
  folderId = '',
  returnFocusElement: HTMLElement | null = null
): void {
  if (hasBlockingPopupActionPending() || shouldBlockDirtyEditClose()) {
    return
  }
  const targetId = String(folderId || getSelectedFolderNode()?.id || '').trim()
  const targetNode = findNodeById(state.rawTreeRoot, targetId)
  if (!targetNode || isProtectedBookmarkFolder(targetNode)) {
    showViewNotice('系统根文件夹不支持删除')
    return
  }
  rememberDialogReturnFocus(returnFocusElement)
  editMetadataRequestId += 1
  state.editTargetBookmarkId = null
  state.moveTargetBookmarkId = null
  state.moveTargetFolderId = null
  state.moveTargetBookmarkIds = []
  state.moveTargetMode = 'bookmark'
  resetBatchTagDialogState()
  state.folderDialogMode = 'delete'
  state.folderDeleteSnapshot = structuredClone(targetNode)
  state.folderDialogTargetId = String(targetNode.id)
  state.folderDialogTitle = String(targetNode.title || '')
  state.folderDialogError = ''
  state.folderDialogSaving = false
  render()
}

async function saveFolderDialog(): Promise<void> {
  const mode = state.folderDialogMode
  const targetId = state.folderDialogTargetId
  if (!mode || !targetId || state.folderDialogSaving || hasBlockingPopupActionPending()) {
    return
  }
  const targetNode = findNodeById(state.rawTreeRoot, targetId)
  if (!targetNode || targetNode.url) {
    state.folderDialogError = '目标文件夹已不存在，请刷新后重试。'
    renderModals()
    return
  }

  if (mode === 'create' || mode === 'rename') {
    const validation = validateFolderTitle(state.folderDialogTitle)
    if ('error' in validation) {
      state.folderDialogError = validation.error
      renderModals()
      return
    }
    if (mode === 'rename' && isProtectedBookmarkFolder(targetNode)) {
      state.folderDialogError = '系统根文件夹不支持重命名。'
      renderModals()
      return
    }

    const session = popupSessionId
    state.folderDialogSaving = true
    setPopupActionPending(`folder-${mode}`, targetId, true)
    renderModals()
    try {
      if (mode === 'create') {
        const created = await createBookmark({
          parentId: targetId,
          title: validation.title
        })
        if (session !== popupSessionId) return
        closeDialogs({ force: true })
        state.selectedFolderFilterId = String(created.id || '') || state.selectedFolderFilterId
        await refreshData({ preserveSearch: true })
        if (session === popupSessionId) {
          showMutationNotice(`已新建文件夹：${validation.title}`)
          scrollSidebarFolderIntoView(String(created.id || ''))
        }
      } else {
        const previousTitle = state.folderDialogInitialTitle
        if (validation.title === previousTitle) {
          closeDialogs({ force: true })
          showMutationNotice('文件夹名称未变化')
          return
        }
        checkBookmarkRevision(await getBookmarkById(targetId), { title: previousTitle })
        await updateBookmark(targetId, { title: validation.title })
        if (session !== popupSessionId) return
        closeDialogs({ force: true })
        await refreshData({ preserveSearch: true })
        if (session === popupSessionId) {
          const activityId = `folder-rename-${targetId}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
          rememberPopupUndoPayload(activityId, {
            kind: 'folder-rename',
            folderId: targetId,
            previousTitle,
            nextTitle: validation.title
          })
          showMutationNoticeWithUndo({
            id: activityId,
            message: `已重命名：${validation.title}`,
            subject: validation.title,
            action: 'undo-rename-folder'
          })
        }
      }
    } catch (error) {
      if (session !== popupSessionId) return
      state.folderDialogError = error instanceof Error ? error.message : '操作失败，请稍后重试。'
      renderModals()
    } finally {
      if (session === popupSessionId) {
        state.folderDialogSaving = false
        setPopupActionPending(`folder-${mode}`, targetId, false)
        renderModals()
      }
    }
    return
  }

  if (mode === 'delete') {
    const snapshot = state.folderDeleteSnapshot
    if (!snapshot || snapshot.id !== targetId || isProtectedBookmarkFolder(targetNode)) {
      state.folderDialogError = '系统根文件夹不支持删除。'
      renderModals()
      return
    }
    const folderInfo = state.folderMap.get(targetId)
    const folderTitle = targetNode.title || folderInfo?.title || '未命名文件夹'
    const folderPath = folderInfo ? formatFolderPath(folderInfo, state.folderMap) || folderTitle : folderTitle
    const parentId = String(targetNode.parentId || '')
    const deletedIds = collectFolderDescendantIds(targetNode)

    const session = popupSessionId
    state.folderDialogSaving = true
    setPopupActionPending('folder-delete', targetId, true)
    renderModals()
    try {
      const recycleBin = await loadRecycleBinModule()
      const result = await recycleBin.deleteFolderTreeToRecycle(snapshot, {
        path: folderPath,
        source: '弹窗删除文件夹'
      })
      if (session !== popupSessionId) return
      closeDialogs({ force: true })
      if (state.selectedFolderFilterId && deletedIds.has(state.selectedFolderFilterId)) {
        state.selectedFolderFilterId = parentId && parentId !== ROOT_ID
          ? parentId
          : null
      }
      await refreshData({ preserveSearch: true })
      if (session !== popupSessionId) return
      const activityId = `folder-delete-${targetId}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
      rememberPopupUndoPayload(activityId, { kind: 'folder-delete', blueprint: result.blueprint })
      showActivity({
        id: activityId,
        type: 'success',
        message: result.bookmarkCount
          ? `已删除文件夹 ${folderTitle}（含 ${result.bookmarkCount} 个书签）`
          : `已删除文件夹 ${folderTitle}`,
        subject: folderTitle,
        action: 'undo-delete-folder',
        actionLabel: '撤销'
      })
    } catch (error) {
      if (session !== popupSessionId) return
      state.folderDialogError = error instanceof Error ? error.message : '删除文件夹失败，请稍后重试。'
      renderModals()
    } finally {
      if (session === popupSessionId) {
        state.folderDialogSaving = false
        setPopupActionPending('folder-delete', targetId, false)
        renderModals()
      }
    }
  }
}

async function moveFolderToParent(targetParentId: string): Promise<void> {
  const folderId = String(state.moveTargetFolderId || '').trim()
  const destinationId = String(targetParentId || '').trim()
  const folderNode = folderId ? findNodeById(state.rawTreeRoot, folderId) : null
  if (!folderNode || !destinationId || isProtectedBookmarkFolder(folderNode) || isPopupActionPending('folder-move', folderId)) {
    return
  }
  if (String(folderNode.parentId || '') === destinationId) {
    showMutationNotice('文件夹已在当前目录中')
    return
  }
  if (collectFolderDescendantIds(folderNode).has(destinationId)) {
    setModalError('不能将文件夹移动到自身或其子文件夹内。')
    renderModals()
    return
  }

  const folderTitle = folderNode.title || '未命名文件夹'
  const previousParentId = String(folderNode.parentId || '')
  const previousIndex = typeof folderNode.index === 'number' ? folderNode.index : 0
  const targetTitle = state.folderMap.get(destinationId)?.title || '目标目录'
  const session = popupSessionId
  setPopupActionPending('folder-move', folderId, true)
  renderModals()
  try {
    checkBookmarkRevision(await getBookmarkById(folderId), { parentId: previousParentId })
    await moveBookmark(folderId, destinationId)
    await recordPopupRecentTargetFolder(destinationId)
    if (session !== popupSessionId) return
    closeDialogs({ force: true })
    await refreshData({ preserveSearch: true })
    if (session === popupSessionId) {
      if (previousParentId) {
        const activityId = `folder-move-${folderId}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
        rememberPopupUndoPayload(activityId, {
          kind: 'folder-move',
          folderId,
          folderTitle,
          previousParentId,
          destinationId,
          previousIndex
        })
        showMutationNoticeWithUndo({
          id: activityId,
          message: `已移动「${folderTitle}」到 ${targetTitle}`,
          subject: folderTitle,
          action: 'undo-move-folder'
        })
      } else {
        showMutationNotice(`已移动「${folderTitle}」到 ${targetTitle}`)
      }
    }
  } catch (error) {
    if (session !== popupSessionId) return
    await refreshData({ preserveSearch: true }).catch((refreshError) => {
      console.warn('[popup-controller] refresh after folder move failure failed', refreshError)
    })
    if (session !== popupSessionId) return
    showActivity({
      type: 'error',
      message: error instanceof Error ? `移动文件夹失败：${error.message}` : '移动文件夹失败，请稍后重试。'
    })
  } finally {
    if (session === popupSessionId) {
      setPopupActionPending('folder-move', folderId, false)
      renderModals()
    }
  }
}

async function createFolderAndMove(): Promise<void> {
  if (!state.moveCreateOpen || state.moveCreateSaving || hasBlockingPopupActionPending()) {
    return
  }
  const validation = validateFolderTitle(state.moveCreateTitle)
  if ('error' in validation) {
    state.moveCreateError = validation.error
    renderModals()
    return
  }
  const parentId = String(state.moveCreateParentId || '').trim()
  const parentNode = parentId ? findNodeById(state.rawTreeRoot, parentId) : null
  if (!parentNode || parentNode.url || parentId === ROOT_ID) {
    state.moveCreateError = '目标位置已不存在，请重新选择。'
    renderModals()
    return
  }
  if (getMoveBlockedFolderIds().has(parentId)) {
    state.moveCreateError = '不能在当前移动的文件夹及其子目录内新建。'
    renderModals()
    return
  }

  const session = popupSessionId
  const mode = state.moveTargetMode
  const bookmark = mode === 'bookmark' && state.moveTargetBookmarkId
    ? state.bookmarkMap.get(state.moveTargetBookmarkId)
    : null
  const batchBookmarks = mode === 'batch'
    ? state.moveTargetBookmarkIds
        .map((id) => state.bookmarkMap.get(id))
        .filter((item): item is PopupSearchBookmark => Boolean(item))
    : []
  const movingFolder = mode === 'folder' && state.moveTargetFolderId
    ? findNodeById(state.rawTreeRoot, state.moveTargetFolderId)
    : null

  if (
    (mode === 'bookmark' && !bookmark) ||
    (mode === 'batch' && !batchBookmarks.length) ||
    (mode === 'folder' && (!movingFolder || isProtectedBookmarkFolder(movingFolder)))
  ) {
    closeDialogs({ force: true })
    return
  }

  state.moveCreateSaving = true
  state.moveCreateError = ''
  setPopupActionPending('move-create', parentId, true)
  renderModals()
  let createdFolder: CreatedMoveFolder | undefined
  const targets = mode === 'batch' ? batchBookmarks : (bookmark ? [bookmark] : [])
  const movedEntries: MovedBookmark[] = []
  try {
    const created = await createBookmark({ parentId, title: validation.title })
    const newFolderId = String(created.id || '')
    if (!newFolderId) {
      throw new Error('新建文件夹失败。')
    }
    createdFolder = { id: newFolderId, title: created.title, parentId: created.parentId }
    if (session !== popupSessionId) return

    if (mode === 'folder' && movingFolder) {
      const folderId = String(movingFolder.id)
      const folderTitle = movingFolder.title || '未命名文件夹'
      const previousParentId = String(movingFolder.parentId || '')
      const previousIndex = typeof movingFolder.index === 'number' ? movingFolder.index : 0
      checkBookmarkRevision(await getBookmarkById(folderId), { parentId: previousParentId })
      await moveBookmark(folderId, newFolderId)
      await recordPopupRecentTargetFolder(newFolderId)
      if (session !== popupSessionId) return
      closeDialogs({ force: true })
      await refreshData({ preserveSearch: true })
      if (session !== popupSessionId) return
      scrollSidebarFolderIntoView(newFolderId)
      const activityId = `folder-move-${folderId}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
      if (previousParentId) {
        rememberPopupUndoPayload(activityId, {
          kind: 'folder-move',
          folderId,
          folderTitle,
          previousParentId,
          destinationId: newFolderId,
          previousIndex,
          createdFolder
        })
        showMutationNoticeWithUndo({
          id: activityId,
          message: `已新建「${validation.title}」并移入「${folderTitle}」`,
          subject: folderTitle,
          action: 'undo-move-folder'
        })
      } else {
        showMutationNotice(`已新建「${validation.title}」并移入「${folderTitle}」`)
      }
      return
    }

    await moveBookmarkBatch(targets, newFolderId, movedEntries)
    if (movedEntries.length > 0) await recordPopupRecentTargetFolder(newFolderId)
    if (session !== popupSessionId) return
    closeDialogs({ force: true })
    if (mode === 'batch') {
      exitSelectionMode()
    }
    await refreshData({ preserveSearch: true })
    if (session !== popupSessionId) return
    scrollSidebarFolderIntoView(newFolderId)
    const activityId = `move-create-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
    const validUndoEntries = movedEntries.filter((entry) => Boolean(entry.parentId))
    const message = mode === 'batch'
      ? `已新建「${validation.title}」并移入 ${movedEntries.length} 个书签`
      : `已新建「${validation.title}」并移入「${targets[0]?.title || '书签'}」`
    if (validUndoEntries.length) {
      rememberPopupUndoPayload(activityId, {
        kind: 'batch-move',
        entries: validUndoEntries,
        destinationId: newFolderId,
        createdFolder
      })
      showMutationNoticeWithUndo({
        id: activityId,
        message,
        subject: validation.title,
        action: 'undo-move-batch'
      })
    } else {
      showMutationNotice(message)
    }
  } catch (error) {
    if (session !== popupSessionId) return
    if (createdFolder) {
      if (movedEntries.length) {
        await reportInterruptedMove(movedEntries, createdFolder.id, targets.length, error, createdFolder)
        return
      }
      await removeEmptyCreatedFolderForUndo(createdFolder)
      await refreshData({ preserveSearch: true })
      if (session !== popupSessionId) return
    }
    state.moveCreateError = error instanceof Error ? error.message : '新建并移入失败，请稍后重试。'
    renderModals()
  } finally {
    if (session === popupSessionId) {
      state.moveCreateSaving = false
      setPopupActionPending('move-create', parentId, false)
      renderModals()
    }
  }
}

async function sortFolderBookmarks(folderId: string, mode: PopupFolderSortMode): Promise<void> {
  if (state.folderSortBusy || hasBlockingPopupActionPending()) {
    return
  }
  const resolvedFolderId = String(folderId || getSelectedFolderNode()?.id || '').trim()
  const folderNode = findNodeById(state.rawTreeRoot, resolvedFolderId)
  if (!folderNode || folderNode.url) {
    showActivity({ type: 'error', message: '找不到要排序的文件夹。' })
    return
  }
  const directBookmarks = getDirectBookmarkRecords(folderNode)
  if (directBookmarks.length < 2) {
    showViewNotice('当前文件夹至少需要 2 个直属书签才能排序')
    return
  }

  const session = popupSessionId
  const folderTitle = folderNode.title || '书签栏'
  const sortOption = getPopupFolderSortOption(mode)
  state.folderSortBusy = true
  setPopupActionPending('folder-sort', resolvedFolderId, true)
  renderMainContent({ preserveScroll: true })

  try {
    let activityRecords: Record<string, import('../shared/repositories/activity-repository.js').NewTabActivityRepositoryRecord> = {}
    if (mode === 'frequency-desc') {
      const repository = await loadActivityRepositoryModule()
      const loaded = await repository.loadNewTabActivityFromRepository(
        repository.normalizeNewTabActivityRepositoryState
      )
      activityRecords = loaded.records || {}
    }
    if (session !== popupSessionId) return

    const latestFolder = await getFreshBookmarkSubtree(resolvedFolderId)
    if (!latestFolder || latestFolder.url) {
      throw new Error('目标文件夹已变化，请稍后重试。')
    }
    const latestDirectBookmarks = (latestFolder.children || [])
      .filter((child) => Boolean(child.url))
      .map((child) => ({
        id: String(child.id || ''),
        title: child.title || '',
        url: child.url || '',
        dateAdded: child.dateAdded
      }))
    const previousIds = latestDirectBookmarks.map((bookmark) => bookmark.id)
    const { orderedIds, matchedActivityCount } = computeSortedDirectBookmarkIds(
      latestDirectBookmarks,
      mode,
      activityRecords
    )
    const moves = planDirectBookmarkSortMoves(latestFolder.children, orderedIds)
    if (!moves.length) {
      showMutationNotice(
        mode === 'frequency-desc' && matchedActivityCount === 0
          ? '暂无点击记录，当前顺序未变化'
          : `「${folderTitle}」已按${sortOption.shortLabel}排好序`
      )
      return
    }

    for (const move of moves) {
      await moveBookmark(move.bookmarkId, resolvedFolderId, move.index)
    }
    if (session !== popupSessionId) return
    await refreshData({ preserveSearch: true })
    if (session !== popupSessionId) return

    const activityId = `folder-sort-${resolvedFolderId}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
    rememberPopupUndoPayload(activityId, {
      kind: 'folder-sort',
      folderId: resolvedFolderId,
      folderTitle,
      previousIds,
      sortedIds: orderedIds
    })
    showActivity({
      id: activityId,
      type: 'success',
      message: mode === 'frequency-desc' && matchedActivityCount === 0
        ? `暂无访问记录，已按最近收藏排序「${folderTitle}」`
        : `已按${sortOption.shortLabel}排序「${folderTitle}」`,
      subject: folderTitle,
      action: 'undo-sort-folder',
      actionLabel: '撤销'
    })
  } catch (error) {
    if (session !== popupSessionId) return
    showActivity({
      type: 'error',
      message: error instanceof Error ? `排序失败：${error.message}` : '文件夹排序失败，请稍后重试。'
    })
  } finally {
    if (session === popupSessionId) {
      state.folderSortBusy = false
      setPopupActionPending('folder-sort', resolvedFolderId, false)
      renderMainContent({ preserveScroll: true })
    }
  }
}

async function undoDeleteFolder(activity: PopupActivity): Promise<void> {
  const payload = popupUndoPayloads.get(activity.id)
  if (!payload || payload.kind !== 'folder-delete' || isPopupActionPending('undo-folder', activity.id)) {
    return
  }
  const session = popupSessionId
  setPopupActionPending('undo-folder', activity.id, true)
  popupActivities.publish({
    ...activity,
    type: 'pending',
    message: `正在恢复文件夹 ${payload.blueprint.title}`
  })
  try {
    const recycleBin = await loadRecycleBinModule()
    let referenceWarning = ''
    const restored = await recycleBin.restoreFolderTreeFromUndo(payload.blueprint, {
      onReferenceWarning: detail => { referenceWarning = detail }
    })
    if (session !== popupSessionId) return
    popupUndoPayloads.delete(activity.id)
    state.selectedFolderFilterId = String(restored.id || '') || state.selectedFolderFilterId
    await refreshData({ preserveSearch: true })
    if (session !== popupSessionId) return
    highlightRestoredItem(restored.id)
    popupActivities.publish({
      id: activity.id,
      type: referenceWarning ? 'error' : 'success',
      message: referenceWarning ? '文件夹已恢复，部分设置需要重新选择文件夹' : `已恢复文件夹 ${payload.blueprint.title}`,
      detail: referenceWarning,
      duration: referenceWarning ? 6000 : 1800
    })
  } catch (error) {
    if (session !== popupSessionId) return
    popupActivities.publish({
      ...activity,
      type: 'error',
      message: `恢复失败：${payload.blueprint.title}`,
      detail: error instanceof Error ? error.message : '请稍后重试。'
    })
  } finally {
    if (session === popupSessionId) {
      setPopupActionPending('undo-folder', activity.id, false)
    }
  }
}

async function undoBatchDelete(activity: PopupActivity): Promise<void> {
  const payload = popupUndoPayloads.get(activity.id)
  if (!payload || payload.kind !== 'batch-delete' || isPopupActionPending('undo-batch-delete', activity.id)) {
    return
  }
  const session = popupSessionId
  setPopupActionPending('undo-batch-delete', activity.id, true)
  popupActivities.publish({
    ...activity,
    type: 'pending',
    message: `正在恢复 ${activity.subject || '书签'}`
  })
  try {
    const recycleBin = await loadRecycleBinModule()
    const result = await recycleBin.restoreBookmarksBatchFromRecycle(payload.recycleIds)
    if (session !== popupSessionId) return
    if (result.remainingRecycleIds.length) {
      rememberPopupUndoPayload(activity.id, { kind: 'batch-delete', recycleIds: result.remainingRecycleIds })
    } else {
      popupUndoPayloads.delete(activity.id)
    }
    await refreshData({ preserveSearch: true })
    if (session !== popupSessionId) return
    popupActivities.publish({
      id: activity.id,
      type: result.failedCount ? 'error' : 'success',
      message: result.failedCount
        ? `已恢复 ${result.restoredCount} 个书签，${result.failedCount} 个未恢复`
        : `已恢复 ${result.restoredCount} 个书签`,
      action: result.remainingRecycleIds.length ? 'undo-delete-batch' : '',
      actionLabel: result.remainingRecycleIds.length ? '重试' : '',
      duration: result.failedCount ? undefined : 1800
    })
  } catch (error) {
    if (session !== popupSessionId) return
    popupActivities.publish({
      ...activity,
      type: 'error',
      message: '批量恢复失败',
      detail: error instanceof Error ? error.message : '请稍后重试。'
    })
  } finally {
    if (session === popupSessionId) {
      setPopupActionPending('undo-batch-delete', activity.id, false)
    }
  }
}

async function undoBatchMove(activity: PopupActivity): Promise<void> {
  const payload = popupUndoPayloads.get(activity.id)
  if (!payload || payload.kind !== 'batch-move' || isPopupActionPending('undo-batch-move', activity.id)) {
    return
  }
  const session = popupSessionId
  setPopupActionPending('undo-batch-move', activity.id, true)
  popupActivities.publish({
    ...activity,
    type: 'pending',
    message: '正在还原移动位置…'
  })
  try {
    const ordered = [...payload.entries].sort((left, right) => {
      const parentCmp = left.parentId.localeCompare(right.parentId)
      return parentCmp !== 0 ? parentCmp : left.index - right.index
    })
    let restoredCount = 0
    const [root] = await getFreshBookmarkTree()
    const parentSizes = new Map<string, number>()
    for (const entry of ordered) {
      if (!parentSizes.has(entry.parentId)) {
        const parentNode = findNodeById(root, entry.parentId)
        if (!parentNode || parentNode.url) continue
        parentSizes.set(entry.parentId, parentNode.children?.length || 0)
      }
      try {
        const current = await getBookmarkById(entry.bookmarkId)
        if (current?.parentId !== payload.destinationId) continue
        const maxIndex = parentSizes.get(entry.parentId)!
        await moveBookmark(entry.bookmarkId, entry.parentId, Math.max(0, Math.min(entry.index, maxIndex)))
        parentSizes.set(entry.parentId, maxIndex + 1)
        restoredCount += 1
      } catch {
        // Skip bookmarks removed or modified elsewhere.
      }
    }
    if (session !== popupSessionId) return
    if (payload.createdFolder) {
      await removeEmptyCreatedFolderForUndo(payload.createdFolder)
      if (session !== popupSessionId) return
    }
    popupUndoPayloads.delete(activity.id)
    await refreshData({ preserveSearch: true })
    if (session !== popupSessionId) return
    const skipped = ordered.length - restoredCount
    popupActivities.publish({
      id: activity.id,
      type: skipped ? 'error' : 'success',
      message: skipped ? `已还原 ${restoredCount} 个书签，跳过 ${skipped} 个` : `已还原 ${restoredCount} 个书签的位置`,
      detail: skipped ? '部分书签已移动、已删除或无法移回原文件夹。' : '',
      duration: skipped ? 5000 : 1800
    })
  } catch (error) {
    if (session !== popupSessionId) return
    popupActivities.publish({
      ...activity,
      type: 'error',
      message: '撤销移动失败',
      detail: error instanceof Error ? error.message : '请稍后重试。'
    })
  } finally {
    if (session === popupSessionId) {
      setPopupActionPending('undo-batch-move', activity.id, false)
    }
  }
}

async function undoBatchTag(activity: PopupActivity): Promise<void> {
  const payload = popupUndoPayloads.get(activity.id)
  if (!payload || payload.kind !== 'batch-tag' || isPopupActionPending('undo-batch-tag', activity.id)) {
    return
  }
  const session = popupSessionId
  setPopupActionPending('undo-batch-tag', activity.id, true)
  popupActivities.publish({
    ...activity,
    type: 'pending',
    message: `正在撤销 ${payload.updatedCount} 个书签的标签变更…`
  })
  try {
    const restoredTagIndex = await restoreManualTagsSnapshot(payload.entries)
    if (session !== popupSessionId) return
    popupUndoPayloads.delete(activity.id)
    applyUpdatedBookmarkTagIndexLocally(restoredTagIndex)
    render()
    popupActivities.publish({
      id: activity.id,
      type: 'success',
      message: `已撤销 ${payload.updatedCount} 个书签的标签变更`,
      duration: 1800
    })
  } catch (error) {
    if (session !== popupSessionId) return
    popupActivities.publish({
      ...activity,
      type: 'error',
      message: '撤销批量标签失败',
      detail: error instanceof Error ? error.message : '请稍后重试。'
    })
  } finally {
    if (session === popupSessionId) {
      setPopupActionPending('undo-batch-tag', activity.id, false)
    }
  }
}

async function undoEditBookmark(
  activity: PopupActivity,
  options: { fromModal?: boolean } = {}
): Promise<void> {
  const payload = popupUndoPayloads.get(activity.id)
  if (!payload || payload.kind !== 'bookmark-edit' || isPopupActionPending('undo-edit-bookmark', activity.id)) {
    return
  }
  const fromModal = Boolean(options.fromModal)
  const session = popupSessionId
  setPopupActionPending('undo-edit-bookmark', activity.id, true)
  if (fromModal && hasOpenModal()) {
    if (state.modalErrorAction?.activityId === activity.id) {
      state.modalErrorAction = {
        ...state.modalErrorAction,
        disabled: true,
        label: '还原中…'
      }
    }
    renderModals()
  } else {
    popupActivities.publish({
      ...activity,
      type: 'pending',
      message: `正在还原「${payload.previousTitle || '书签'}」…`
    })
  }
  try {
    const hasMetadataChanges = payload.manualTagsChanged || payload.notesChanged
    const [currentNode, originalParent, tagIndex] = await Promise.all([
      getBookmarkById(payload.bookmarkId),
      payload.parentChanged ? getFreshBookmarkSubtree(payload.previousParentId) : null,
      hasMetadataChanges ? loadBookmarkTagIndex() : null
    ])
    if (session !== popupSessionId) return
    if (!currentNode || !currentNode.url) {
      throw new Error('目标书签已不存在。')
    }
    checkBookmarkRevision(currentNode, payload.saved)
    if (payload.parentChanged && (!originalParent || originalParent.url)) {
      throw new Error('原文件夹已不存在，无法还原位置。')
    }
    if (hasMetadataChanges) checkManualMetadataRevision(tagIndex?.records[payload.bookmarkId], payload.saved)
    const hasDetailChanges = payload.titleChanged || payload.urlChanged
    const restoredTitle = payload.titleChanged ? payload.previousTitle : currentNode.title
    const restoredUrl = payload.urlChanged ? payload.previousUrl : currentNode.url
    if (currentNode.title !== restoredTitle || currentNode.url !== restoredUrl) {
      await updateBookmark(payload.bookmarkId, {
        ...(payload.titleChanged ? { title: payload.previousTitle } : {}),
        ...(payload.urlChanged ? { url: payload.previousUrl } : {})
      })
      // If a later step fails, a retry should recognize our own partial undo.
      if (payload.titleChanged) payload.saved.title = payload.previousTitle
      if (payload.urlChanged) payload.saved.url = payload.previousUrl
    }
    if (originalParent && currentNode.parentId !== payload.previousParentId) {
      const maxIndex = originalParent.children?.length || 0
      await moveBookmark(
        payload.bookmarkId,
        payload.previousParentId,
        Math.max(0, Math.min(payload.previousIndex, maxIndex))
      )
      payload.saved.parentId = payload.previousParentId
    }
    let restoredTagIndex: BookmarkTagIndex | null = null
    if (hasMetadataChanges) {
      restoredTagIndex = await setBookmarkManualMetadata(
        {
          id: payload.bookmarkId,
          title: restoredTitle,
          url: restoredUrl
        },
        {
          ...(payload.manualTagsChanged ? { manualTags: payload.previousManualTags } : {}),
          ...(payload.notesChanged ? { notes: payload.previousNotes } : {})
        },
        Date.now(),
        payload.saved
      )
    }
    let undoUrlSyncWarning = ''
    if (payload.urlChanged) {
      try {
        const skipTagSync = Boolean(payload.manualTagsChanged || payload.notesChanged)
        const rollbackResult = payload.urlSyncRollback
          ? await rollbackBookmarkUrlSync(payload.urlSyncRollback, {
              bookmarkIds: [payload.bookmarkId],
              skipTagSync
            })
          : await syncBookmarkUrlChanges(
              [
                {
                  bookmarkId: payload.bookmarkId,
                  previousUrl: currentNode.url,
                  nextUrl: payload.previousUrl,
                  title: restoredTitle
                }
              ],
              { mode: 'manual-edit', skipTagSync }
            )
        if (!restoredTagIndex && rollbackResult.tagIndex) {
          restoredTagIndex = rollbackResult.tagIndex
        }
      } catch (syncError) {
        console.warn('[Curator] 撤销书签网址修改后回退关联存储失败', syncError)
        undoUrlSyncWarning = formatBookmarkUrlSyncWarning(syncError, '但关联链接回退失败')
      }
    }
    if (session !== popupSessionId) return
    popupUndoPayloads.delete(activity.id)
    if (
      state.editTargetBookmarkId === payload.bookmarkId &&
      state.editDraftBookmarkId === payload.bookmarkId
    ) {
      if (payload.titleChanged) {
        state.editDraftBaseTitle = payload.previousTitle
      }
      if (payload.urlChanged) {
        state.editDraftBaseUrl = payload.previousUrl
      }
      if (payload.parentChanged) {
        state.editDraftBaseParentId = payload.previousParentId
      }
      state.editDraftDirty = isCurrentEditDraftDirty()
    }
    if (hasDetailChanges || payload.parentChanged) {
      await refreshData({ preserveSearch: true })
      if (session !== popupSessionId) return
      if (restoredTagIndex) {
        applyUpdatedBookmarkTagIndexLocally(restoredTagIndex)
        renderMainContent({ preserveScroll: true })
      }
    } else if (restoredTagIndex) {
      applyUpdatedBookmarkTagIndexLocally(restoredTagIndex)
      render()
    }
    if (session !== popupSessionId) return
    const baseSuccessMessage = payload.parentChanged && !hasDetailChanges
      ? `已还原「${payload.previousTitle || '书签'}」的位置`
      : `已撤销对「${payload.previousTitle || '书签'}」的修改`
    const successMessage = undoUrlSyncWarning ? `${baseSuccessMessage}（${undoUrlSyncWarning}）` : baseSuccessMessage
    if (fromModal && hasOpenModal()) {
      if (state.modalErrorAction?.activityId === activity.id) {
        clearModalError()
      }
      renderModals()
      showViewNotice(successMessage)
    } else {
      popupActivities.publish({
        id: activity.id,
        type: 'success',
        message: successMessage,
        duration: 1800
      })
    }
  } catch (error) {
    if (session !== popupSessionId) return
    const detail = error instanceof Error ? error.message : '请稍后重试。'
    if (fromModal && hasOpenModal()) {
      setModalError(`撤销修改失败：${detail}`, {
        action: 'undo-edit-bookmark',
        activityId: activity.id,
        label: '重试撤销'
      })
      renderModals()
    } else {
      popupActivities.publish({
        ...activity,
        type: 'error',
        message: '撤销修改失败',
        detail
      })
    }
  } finally {
    if (session === popupSessionId) {
      setPopupActionPending('undo-edit-bookmark', activity.id, false)
      if (fromModal && hasOpenModal()) {
        renderModals()
      }
    }
  }
}

async function undoMoveFolder(activity: PopupActivity): Promise<void> {
  const payload = popupUndoPayloads.get(activity.id)
  if (!payload || payload.kind !== 'folder-move' || isPopupActionPending('undo-move-folder', activity.id)) {
    return
  }
  const session = popupSessionId
  setPopupActionPending('undo-move-folder', activity.id, true)
  popupActivities.publish({
    ...activity,
    type: 'pending',
    message: `正在还原「${payload.folderTitle}」的位置…`
  })
  try {
    const [root] = await getBookmarkTree()
    const folderNode = findNodeById(root, payload.folderId)
    const previousParent = findNodeById(root, payload.previousParentId)
    if (!folderNode || folderNode.url) {
      throw new Error('目标文件夹已不存在。')
    }
    checkBookmarkRevision(folderNode, { parentId: payload.destinationId })
    if (!previousParent || previousParent.url) {
      throw new Error('原上级文件夹已不存在。')
    }
    if (collectFolderDescendantIds(folderNode).has(payload.previousParentId)) {
      throw new Error('无法将文件夹还原到自身或其子文件夹内。')
    }
    const maxIndex = previousParent.children?.length || 0
    await moveBookmark(
      payload.folderId,
      payload.previousParentId,
      Math.max(0, Math.min(payload.previousIndex, maxIndex))
    )
    if (session !== popupSessionId) return
    if (payload.createdFolder) {
      await removeEmptyCreatedFolderForUndo(payload.createdFolder)
      if (session !== popupSessionId) return
    }
    popupUndoPayloads.delete(activity.id)
    await refreshData({ preserveSearch: true })
    if (session !== popupSessionId) return
    popupActivities.publish({
      id: activity.id,
      type: 'success',
      message: `已还原「${payload.folderTitle}」的位置`,
      duration: 1800
    })
  } catch (error) {
    if (session !== popupSessionId) return
    popupActivities.publish({
      ...activity,
      type: 'error',
      message: '撤销移动文件夹失败',
      detail: error instanceof Error ? error.message : '请稍后重试。'
    })
  } finally {
    if (session === popupSessionId) {
      setPopupActionPending('undo-move-folder', activity.id, false)
    }
  }
}

async function undoRenameFolder(activity: PopupActivity): Promise<void> {
  const payload = popupUndoPayloads.get(activity.id)
  if (!payload || payload.kind !== 'folder-rename' || isPopupActionPending('undo-rename-folder', activity.id)) {
    return
  }
  const session = popupSessionId
  setPopupActionPending('undo-rename-folder', activity.id, true)
  popupActivities.publish({
    ...activity,
    type: 'pending',
    message: `正在还原文件夹名称…`
  })
  try {
    const folderNode = await getBookmarkById(payload.folderId)
    if (!folderNode || folderNode.url) {
      throw new Error('目标文件夹已不存在。')
    }
    checkBookmarkRevision(folderNode, { title: payload.nextTitle })
    await updateBookmark(payload.folderId, { title: payload.previousTitle })
    if (session !== popupSessionId) return
    popupUndoPayloads.delete(activity.id)
    await refreshData({ preserveSearch: true })
    if (session !== popupSessionId) return
    popupActivities.publish({
      id: activity.id,
      type: 'success',
      message: `已还原文件夹名称：${payload.previousTitle}`,
      duration: 1800
    })
  } catch (error) {
    if (session !== popupSessionId) return
    popupActivities.publish({
      ...activity,
      type: 'error',
      message: '撤销重命名失败',
      detail: error instanceof Error ? error.message : '请稍后重试。'
    })
  } finally {
    if (session === popupSessionId) {
      setPopupActionPending('undo-rename-folder', activity.id, false)
    }
  }
}

async function undoFolderSort(activity: PopupActivity): Promise<void> {
  const payload = popupUndoPayloads.get(activity.id)
  if (!payload || payload.kind !== 'folder-sort' || isPopupActionPending('undo-folder-sort', activity.id)) {
    return
  }
  const session = popupSessionId
  setPopupActionPending('undo-folder-sort', activity.id, true)
  popupActivities.publish({
    ...activity,
    type: 'pending',
    message: `正在还原「${payload.folderTitle}」的顺序…`
  })
  try {
    const folderNode = await getFolderForSortUndo(payload.folderId, payload.sortedIds)
    const moves = planDirectBookmarkSortMoves(folderNode.children, payload.previousIds)
    for (const move of moves) {
      await moveBookmark(move.bookmarkId, payload.folderId, move.index)
    }
    if (session !== popupSessionId) return
    popupUndoPayloads.delete(activity.id)
    await refreshData({ preserveSearch: true })
    if (session !== popupSessionId) return
    popupActivities.publish({
      id: activity.id,
      type: 'success',
      message: `已还原「${payload.folderTitle}」的顺序`,
      duration: 1800
    })
  } catch (error) {
    if (session !== popupSessionId) return
    popupActivities.publish({
      ...activity,
      type: 'error',
      message: `还原顺序失败：${payload.folderTitle}`,
      detail: error instanceof Error ? error.message : '请稍后重试。'
    })
  } finally {
    if (session === popupSessionId) {
      setPopupActionPending('undo-folder-sort', activity.id, false)
    }
  }
}
async function updateCurrentTabUrl(url: string): Promise<chrome.tabs.Tab | undefined> {
  // Resolve the active tab at the action boundary: the side panel may have
  // stayed open while the user switched tabs since the last hydration.
  const currentTab = await getActiveTab()
  const tabId = currentTab?.id
  if (typeof tabId !== 'number' || !Number.isInteger(tabId)) {
    throw new Error('当前标签页不可用，请切换网页后重试。')
  }
  return new Promise((resolve, reject) => {
    const updateProperties = { url }
    const callback = (tab?: chrome.tabs.Tab) => {
      const error = chrome.runtime.lastError
      if (error) {
        reject(new Error(error.message))
        return
      }
      resolve(tab)
    }
    chrome.tabs.update(tabId, updateProperties, callback)
  })
}
async function copyBookmarkUrl(bookmarkId: string) {
  const bookmark = state.bookmarkMap.get(bookmarkId)
  if (isPopupActionPending('copy-url', bookmarkId)) {
    return
  }
  if (!bookmark?.url) {
    popupCopyFeedback.set(String(bookmarkId), actionFeedback('error'))
    popupActionStateVersion += 1
    renderMainContent({ preserveScroll: true })
    showActivity({
      type: 'error',
      message: '复制失败：书签链接不存在。'
    })
    return
  }
  const session = popupSessionId
  popupCopyFeedback.set(String(bookmarkId), actionFeedback('pending'))
  setPopupActionPending('copy-url', bookmarkId, true)
  renderMainContent({ preserveScroll: true })
  try {
    await writeClipboardText(bookmark.url)
    if (session !== popupSessionId) return
    popupCopyFeedback.set(String(bookmarkId), actionFeedback('success'))
  } catch (error) {
    if (session !== popupSessionId) return
    popupCopyFeedback.set(String(bookmarkId), actionFeedback('error'))
    showActivity({
      type: 'error',
      message: error instanceof Error ? `复制失败：${error.message}` : '复制失败，请手动复制链接。'
    })
  } finally {
    if (session === popupSessionId) {
      setPopupActionPending('copy-url', bookmarkId, false)
      renderMainContent({ preserveScroll: true })
    }
  }
}

async function copyBookmarkMarkdown(bookmarkId: string): Promise<void> {
  const bookmark = state.bookmarkMap.get(bookmarkId)
  const markdown = bookmark?.url ? formatBookmarkAsMarkdown(bookmark) : ''
  if (!markdown) {
    showActivity({
      type: 'error',
      message: '复制失败：书签链接不存在。'
    })
    return
  }
  const session = popupSessionId
  try {
    await writeClipboardText(markdown)
    if (session !== popupSessionId) return
    showMutationNotice('已复制 Markdown 链接')
  } catch (error) {
    if (session !== popupSessionId) return
    showActivity({
      type: 'error',
      message: error instanceof Error ? `复制失败：${error.message}` : '复制失败，请手动复制。'
    })
  }
}

let popupReadLaterWriteChain: Promise<void> = Promise.resolve()

function addBookmarkToReadLater(bookmarkId: string): Promise<void> {
  const bookmark = state.bookmarkMap.get(bookmarkId)
  if (!bookmark?.url) {
    showActivity({
      type: 'error',
      message: '加入失败：书签链接不存在。'
    })
    return Promise.resolve()
  }
  const session = popupSessionId
  const task = popupReadLaterWriteChain.catch(() => undefined).then(async () => {
    const result = await enqueueReadLaterItem({
      url: bookmark.url,
      title: bookmark.title,
      bookmarkId: bookmark.id
    })
    if (session !== popupSessionId) return
    if (!result.ok || !result.item) {
      showActivity({
        type: 'error',
        message: result.error || '加入稍后阅读失败，请重试。'
      })
      return
    }
    showMutationNotice(
      result.duplicate ? '已在稍后阅读清单顶部' : '已加入稍后阅读清单'
    )
  })
  popupReadLaterWriteChain = task.catch(() => undefined)
  return task
}

async function openSelectedBookmarksInTabGroup(options: {
  allowOverLimit?: boolean
  bookmarkIds?: string[]
} = {}): Promise<void> {
  if (state.batchActionBusy || hasBlockingPopupActionPending()) {
    return
  }
  const sourceIds = options.bookmarkIds?.length
    ? options.bookmarkIds
    : getVisibleSelectionBookmarkIds().filter((id) => state.selectedBookmarkIds.has(id))
  const orderedBookmarks = sourceIds
    .map((id) => state.bookmarkMap.get(id))
    .filter((bookmark): bookmark is PopupSearchBookmark => Boolean(bookmark?.url))
  if (!orderedBookmarks.length) {
    showViewNotice('请先选择要成组打开的书签')
    return
  }
  const session = popupSessionId
  state.batchActionBusy = true
  setPopupActionPending('batch-open-group', 'selection', true)
  renderMainContent({ preserveScroll: true })
  try {
    const groupTitle = buildSelectedGroupTitle(state.debouncedQuery || state.searchQuery, orderedBookmarks.length)
    const result = await executeSelectedBookmarksGroupOpen(
      {
        bookmarks: orderedBookmarks,
        groupTitle,
        allowOverLimit: Boolean(options.allowOverLimit)
      },
      { createTab }
    )
    if (session !== popupSessionId) return
    if (result.status === 'empty') {
      showViewNotice('所选书签不含可打开的网页链接')
      return
    }
    if (result.status === 'confirm-required') {
      pendingBatchOpenGroupBookmarkIds = orderedBookmarks.map((b) => b.id)
      showActivity({
        id: 'confirm-batch-open-group',
        type: 'info',
        message: `将同时打开 ${result.totalSaveableCount} 个标签页（超过默认 ${result.maxTabs} 个上限）`,
        action: 'confirm-batch-open-group',
        actionLabel: '确认全部打开',
        duration: 12000
      })
      return
    }
    if (result.openedCount === 0) {
      showActivity({
        type: 'error',
        message: '成组打开失败：未能创建任何标签页。'
      })
      return
    }
    if (result.grouped) {
      const failSuffix = result.failedCount > 0 ? `（${result.failedCount} 个失败）` : ''
      showMutationNotice(`已在标签页组「${groupTitle}」打开 ${result.openedCount} 个书签${failSuffix}`)
    } else {
      showActivity({
        type: 'info',
        message: `已普通打开 ${result.openedCount} 个书签`,
        detail: result.groupError || '标签页组 API 不可用，已回退普通标签页打开'
      })
    }
  } catch (error) {
    if (session !== popupSessionId) return
    console.warn('[popup-controller] openSelectedBookmarksInTabGroup failed', error)
    showActivity({
      type: 'error',
      message: error instanceof Error ? `成组打开失败：${error.message}` : '成组打开失败，请重试。'
    })
  } finally {
    if (session === popupSessionId) {
      state.batchActionBusy = false
      setPopupActionPending('batch-open-group', 'selection', false)
      renderMainContent({ preserveScroll: true })
    }
  }
}

async function addSelectedBookmarksToReadLater(): Promise<void> {
  if (state.batchActionBusy || hasBlockingPopupActionPending()) {
    return
  }
  const orderedBookmarks = getVisibleSelectionBookmarkIds()
    .filter((id) => state.selectedBookmarkIds.has(id))
    .map((id) => state.bookmarkMap.get(id))
    .filter((bookmark): bookmark is PopupSearchBookmark => Boolean(bookmark?.url))
  if (!orderedBookmarks.length) {
    showViewNotice('请先选择要加入稍后阅读的书签')
    return
  }
  const session = popupSessionId
  state.batchActionBusy = true
  setPopupActionPending('batch-read-later', 'selection', true)
  renderMainContent({ preserveScroll: true })
  try {
    const result = await enqueueSelectedBookmarksToReadLater(orderedBookmarks)
    if (session !== popupSessionId) return
    if (result.addedCount > 0) {
      const dupHint = result.duplicateCount > 0 ? `，${result.duplicateCount} 条已在队列` : ''
      showMutationNotice(`已加入 ${result.addedCount} 条稍后阅读${dupHint}`)
    } else if (result.duplicateCount > 0) {
      showViewNotice(`所选 ${result.duplicateCount} 条书签均已在稍后阅读队列`)
    } else {
      showViewNotice('所选书签不含可加入稍后阅读的网页链接')
    }
  } catch (error) {
    if (session !== popupSessionId) return
    console.warn('[popup-controller] addSelectedBookmarksToReadLater failed', error)
    showActivity({
      type: 'error',
      message: error instanceof Error ? `批量加入稍后阅读失败：${error.message}` : '批量加入稍后阅读失败，请重试。'
    })
  } finally {
    if (session === popupSessionId) {
      state.batchActionBusy = false
      setPopupActionPending('batch-read-later', 'selection', false)
      renderMainContent({ preserveScroll: true })
    }
  }
}

function toAiContextPackItems(
  bookmarks: readonly { id?: string; title?: string; url?: string; path?: string; dateAdded?: number }[]
) {
  return bookmarks
    .filter((bookmark) => Boolean(bookmark?.url && /^https?:\/\//i.test(String(bookmark.url))))
    .map((bookmark) => ({
      id: String(bookmark.id || ''),
      title: String(bookmark.title || ''),
      url: String(bookmark.url || ''),
      path: bookmark.path ? String(bookmark.path) : undefined,
      dateAdded: bookmark.dateAdded
    }))
}

function openSelectedBookmarksAiContextPack(): void {
  const orderedBookmarks = getVisibleSelectionBookmarkIds()
    .filter((id) => state.selectedBookmarkIds.has(id))
    .map((id) => state.bookmarkMap.get(id))
    .filter((bookmark): bookmark is PopupSearchBookmark => Boolean(bookmark?.url))
  const items = toAiContextPackItems(orderedBookmarks)
  if (!items.length) {
    showViewNotice('请先选择要打包给 AI 的书签')
    return
  }
  closePopupQuicklinkBar({ restoreFocus: false })
  openPopupAiContextPack({
    scopeLabel: `已选 ${items.length} 条书签`,
    bookmarks: items
  })
}

function openFolderBookmarksAiContextPack(folderId: string): void {
  const folderNode = folderId ? findNodeById(state.rawTreeRoot, folderId) : null
  if (!folderNode) {
    showViewNotice('当前文件夹没有可打包的书签')
    return
  }
  const entries = collectFolderBookmarkEntries(folderNode, { recursive: true })
  const items = toAiContextPackItems(
    entries.map((entry) => {
      const mapped = entry.id ? state.bookmarkMap.get(String(entry.id)) : null
      return {
        id: String(entry.id || mapped?.id || ''),
        title: entry.title || mapped?.title || '',
        url: entry.url || mapped?.url || '',
        path: mapped?.path || ''
      }
    })
  )
  if (!items.length) {
    showViewNotice('当前文件夹没有可打包的书签')
    return
  }
  const folderTitle = String(folderNode.title || '当前文件夹').trim() || '当前文件夹'
  closePopupQuicklinkBar({ restoreFocus: false })
  openPopupAiContextPack({
    scopeLabel: `文件夹「${folderTitle}」`,
    bookmarks: items
  })
}

export function openCurrentPopupViewAiContextPack(): void {
  if (state.selectionMode && state.selectedBookmarkIds.size > 0) {
    openSelectedBookmarksAiContextPack()
    return
  }
  const query = String(state.searchQuery || '').trim()
  if (query) {
    const visibleIds = getVisibleSelectionBookmarkIds()
    const visibleItems = toAiContextPackItems(
      visibleIds
        .map((id) => state.bookmarkMap.get(id))
        .filter((bookmark): bookmark is PopupSearchBookmark => Boolean(bookmark?.url))
    )
    if (!visibleItems.length) {
      showViewNotice('当前搜索结果里没有可打包的书签')
      return
    }
    closePopupQuicklinkBar({ restoreFocus: false })
    openPopupAiContextPack({
      scopeLabel: `搜索「${query}」`,
      bookmarks: visibleItems
    })
    return
  }
  if (state.selectedFolderFilterId) {
    openFolderBookmarksAiContextPack(state.selectedFolderFilterId)
    return
  }
  const visibleIds = getVisibleSelectionBookmarkIds()
  const fallbackBookmarks = visibleIds.length > 0
    ? visibleIds
        .map((id) => state.bookmarkMap.get(id))
        .filter((bookmark): bookmark is PopupSearchBookmark => Boolean(bookmark?.url))
    : Array.from(state.bookmarkMap.values())
  const items = toAiContextPackItems(fallbackBookmarks)
  if (!items.length) {
    showViewNotice('当前列表没有可打包的书签')
    return
  }
  closePopupQuicklinkBar({ restoreFocus: false })
  openPopupAiContextPack({
    scopeLabel: '当前书签列表',
    bookmarks: items
  })
}

async function copySelectedBookmarksMarkdown(): Promise<void> {
  const orderedBookmarks = getVisibleSelectionBookmarkIds()
    .filter((id) => state.selectedBookmarkIds.has(id))
    .map((id) => state.bookmarkMap.get(id))
    .filter((bookmark): bookmark is PopupSearchBookmark => Boolean(bookmark?.url))
  if (!orderedBookmarks.length) {
    showViewNotice('请先选择要复制的书签')
    return
  }
  const session = popupSessionId
  try {
    await writeClipboardText(formatBookmarksAsMarkdownList(orderedBookmarks))
    if (session !== popupSessionId) return
    showMutationNotice(`已复制 ${orderedBookmarks.length} 条 Markdown 书签`)
  } catch (error) {
    if (session !== popupSessionId) return
    showActivity({
      type: 'error',
      message: error instanceof Error ? `复制失败：${error.message}` : '复制失败，请重试。'
    })
  }
}

function folderHasBookmarkSubfolders(
  folderNode: chrome.bookmarks.BookmarkTreeNode | null | undefined
): boolean {
  if (!folderNode || !Array.isArray(folderNode.children)) {
    return false
  }
  return folderNode.children.some(
    (child) => !child.url && collectFolderBookmarkEntries(child, { recursive: true }).length > 0
  )
}

function formatPopupFolderTreeAsMarkdown(
  folderNode: chrome.bookmarks.BookmarkTreeNode
): { markdown: string; count: number } {
  const blocks: string[] = []
  let totalCount = 0

  const visitFolder = (
    node: chrome.bookmarks.BookmarkTreeNode,
    headingLevel: number,
    includeHeading: boolean
  ): void => {
    const children = Array.isArray(node.children) ? node.children : []
    const directLinks: string[] = []
    const childFolders: chrome.bookmarks.BookmarkTreeNode[] = []

    for (const child of children) {
      if (!child) continue
      if (typeof child.url === 'string') {
        const formatted = formatBookmarkAsMarkdown({ title: child.title, url: child.url })
        if (formatted) {
          directLinks.push(`- ${formatted}`)
          totalCount += 1
        }
      } else if (collectFolderBookmarkEntries(child, { recursive: true }).length > 0) {
        childFolders.push(child)
      }
    }

    if (!directLinks.length && !childFolders.length) {
      return
    }

    if (includeHeading) {
      const cleanedTitle = String(node.title || '未命名文件夹').replace(/\s+/g, ' ').trim() || '未命名文件夹'
      const clampedLevel = Math.min(Math.max(headingLevel, 2), 6)
      blocks.push(`${'#'.repeat(clampedLevel)} ${cleanedTitle}`)
    }

    if (directLinks.length) {
      blocks.push(directLinks.join('\n'))
    }

    for (const childFolder of childFolders) {
      visitFolder(childFolder, includeHeading ? headingLevel + 1 : 2, true)
    }
  }

  const hasSubfolders = folderHasBookmarkSubfolders(folderNode)
  visitFolder(folderNode, 2, hasSubfolders)
  return {
    markdown: blocks.join('\n\n'),
    count: totalCount
  }
}

async function copyFolderBookmarksMarkdown(folderId: string): Promise<void> {
  const folderNode = folderId ? findNodeById(state.rawTreeRoot, folderId) : null
  if (!folderNode) {
    showViewNotice('当前文件夹没有可复制的书签')
    return
  }
  const { markdown, count } = formatPopupFolderTreeAsMarkdown(folderNode)
  if (!count || !markdown) {
    showViewNotice('当前文件夹没有可复制的书签')
    return
  }
  const session = popupSessionId
  try {
    await writeClipboardText(markdown)
    if (session !== popupSessionId) return
    showMutationNotice(`已复制 ${count} 条 Markdown 书签`)
  } catch (error) {
    if (session !== popupSessionId) return
    showActivity({
      type: 'error',
      message: error instanceof Error ? `复制失败：${error.message}` : '复制失败，请重试。'
    })
  }
}

async function openFolderBookmarksInTabGroup(folderId: string): Promise<void> {
  const folderNode = folderId ? findNodeById(state.rawTreeRoot, folderId) : null
  if (!folderNode) {
    showViewNotice('当前文件夹没有可打开的网页书签')
    return
  }
  const folderTitle = String(folderNode.title || '未命名文件夹').trim() || '未命名文件夹'
  const hasSubfolders = folderHasBookmarkSubfolders(folderNode)
  const directEntries = hasSubfolders ? [] : collectFolderBookmarkEntries(folderNode, { recursive: false })
  if (!hasSubfolders && !directEntries.length) {
    showViewNotice('当前文件夹没有可打开的网页书签')
    return
  }
  const session = popupSessionId
  try {
    if (hasSubfolders) {
      const restored = await restoreTabSessionFolderInChrome(
        { folder: folderNode },
        createTab
      )
      if (session !== popupSessionId) return
      if (!restored.openedCount) {
        showViewNotice('当前文件夹没有可打开的网页书签')
        return
      }
      const groupedCount =
        restored.groups.filter((group) => group.grouped).length +
        (restored.ungroupedOpenedCount > 0 && restored.ungroupedGrouped ? 1 : 0)
      const suffix = restored.truncatedCount > 0 ? `（已跳过超出上限的 ${restored.truncatedCount} 项）` : ''
      showMutationNotice(
        groupedCount > 1
          ? `已按 ${groupedCount} 个标签页组打开 ${restored.openedCount} 个书签${suffix}`
          : groupedCount === 1
            ? `已在标签页组打开 ${restored.openedCount} 个书签${suffix}`
            : `已后台打开 ${restored.openedCount} 个书签${suffix}`
      )
    } else {
      const result = await openBookmarksInChromeTabGroup(
        { bookmarks: directEntries, groupTitle: folderTitle },
        createTab
      )
      if (session !== popupSessionId) return
      if (!result.openedCount) {
        showViewNotice('当前文件夹没有可打开的网页书签')
        return
      }
      const suffix = result.truncatedCount > 0 ? `（已跳过超出上限的 ${result.truncatedCount} 项）` : ''
      showMutationNotice(
        result.grouped
          ? `已在标签页组打开 ${result.openedCount} 个书签${suffix}`
          : `已后台打开 ${result.openedCount} 个书签${suffix}`
      )
    }
  } catch (error) {
    if (session !== popupSessionId) return
    showActivity({
      type: 'error',
      message: error instanceof Error ? `批量打开失败：${error.message}` : '批量打开失败，请重试。'
    })
  }
}

async function saveWindowTabsToBookmarkFolder(folderId: string): Promise<void> {
  const targetParentId = folderId && folderId !== 'all' && folderId !== ROOT_ID
    ? folderId
    : (findBookmarksBar(state.rawTreeRoot)?.id || BOOKMARKS_BAR_ID)
  const session = popupSessionId
  try {
    const result = await saveCurrentWindowTabsToChromeFolder(
      { parentId: targetParentId },
      createBookmark,
      removeBookmark
    )
    if (session !== popupSessionId) return
    await refreshData({ preserveSearch: true })
    if (session !== popupSessionId) return
    showMutationNotice(`已保存 ${result.savedCount} 个标签页到「${result.folderTitle}」`)
  } catch (error) {
    if (session !== popupSessionId) return
    await refreshData({ preserveSearch: true }).catch(() => {})
    if (session !== popupSessionId) return
    showActivity({
      type: 'error',
      message: error instanceof Error ? error.message : '保存当前窗口标签页失败，请重试。'
    })
  }
}
async function loadAiProviderSettings() {
  const [stored, { normalizeAiNamingSettings }] = await Promise.all([
    getLocalStorage([STORAGE_KEYS.aiProviderSettings]),
    loadAiSettingsModule()
  ])
  return normalizeAiNamingSettings(stored[STORAGE_KEYS.aiProviderSettings])
}
function isSmartPermissionRequiredError(
  error: unknown
): error is Error & { smartPermissionRequest: { origins?: string[] } } {
  return Boolean(
    error &&
    typeof error === 'object' &&
    'smartPermissionRequest' in error &&
    (error as { smartPermissionRequest?: { origins?: string[] } }).smartPermissionRequest?.origins
  )
}
function formatPermissionOrigin(origin: unknown): string {
  return String(origin || '').replace(/\/\*$/, '')
}
function queueActiveResultDelta(delta: number, repeat = false) {
  const keyboardBookmarks = getKeyboardNavigationBookmarks()
  if (!keyboardBookmarks.length) {
    return
  }

  const baseIndex = queuedActiveResultIndex ?? state.activeResultIndex
  const nextIndex = baseIndex < 0
    ? (delta < 0 ? keyboardBookmarks.length - 1 : 0)
    : Math.max(0, Math.min(baseIndex + delta, keyboardBookmarks.length - 1))
  selectedSearchBookmarkId = state.debouncedQuery ? keyboardBookmarks[nextIndex]?.id || null : null
  const shouldActivateBookmarkPane = state.keyboardPane !== 'bookmarks' || state.activeFolderKeyboardIndex >= 0
  if (nextIndex === baseIndex && !shouldActivateBookmarkPane) {
    return
  }

  markKeyboardNavigationActive()
  queuedActiveResultIndex = nextIndex
  queuedActiveResultRepeat = repeat
  // Coalesce a burst before rendering, not at the next display frame. rAF
  // scheduling here adds a frame of latency before the preserved glide starts.
  if (!repeat) {
    resultNavigationBatch.flush()
    return
  }
  resultNavigationBatch.schedule()
}
function flushQueuedActiveResultIndex() {
  const nextIndex = queuedActiveResultIndex
  const repeat = queuedActiveResultRepeat
  queuedActiveResultIndex = null
  queuedActiveResultRepeat = false
  if (nextIndex === null) {
    return
  }

  setActiveResultIndex(nextIndex, repeat)
}
function markKeyboardNavigationActive() {
  deferSearchAccelerationWarmup()
  const shell = document.getElementById('popup-app-shell')
  if (shell && shell.dataset.keyboardNav !== 'true') shell.dataset.keyboardNav = 'true'
  if (keyboardNavigationSettleTimer) {
    window.clearTimeout(keyboardNavigationSettleTimer)
  }

  keyboardNavigationSettleTimer = window.setTimeout(() => {
    keyboardNavigationSettleTimer = 0
    document.getElementById('popup-app-shell')?.removeAttribute('data-keyboard-nav')
    if (popupControllerStarted && getPopupContentSnapshot().navigation === 'repeat') {
      renderSelection({ preserveScroll: true })
    }
  }, KEYBOARD_NAVIGATION_SETTLE_MS)
}
function clearQueuedKeyboardNavigation(resetSearchSelection = true) {
  if (resetSearchSelection) selectedSearchBookmarkId = null
  resultNavigationBatch.cancel()
  queuedActiveResultIndex = null
  queuedActiveResultRepeat = false
  folderNavigationBatch.cancel()
  queuedActiveFolderIndex = null
  queuedActiveFolderRepeat = false
  if (keyboardNavigationSettleTimer) {
    window.clearTimeout(keyboardNavigationSettleTimer)
    keyboardNavigationSettleTimer = 0
  }
  document.getElementById('popup-app-shell')?.removeAttribute('data-keyboard-nav')
}
function switchKeyboardToFolders(sidebarRows: PopupContentFolderRowViewModel[]) {
  clearQueuedKeyboardNavigation()
  state.keyboardPane = 'folders'
  state.activeFolderKeyboardIndex = getFolderPaneKeyboardIndex(sidebarRows, state.selectedFolderFilterId)
  markKeyboardNavigationActive()
  renderSelection({ preserveScroll: false })
}
function switchKeyboardToBookmarks() {
  clearQueuedKeyboardNavigation()
  const keyboardBookmarks = getKeyboardNavigationBookmarks()
  state.keyboardPane = 'bookmarks'
  state.activeResultIndex = getBookmarkPaneKeyboardIndex(state.activeResultIndex, keyboardBookmarks.length)
  state.activeFolderKeyboardIndex = -1
  markKeyboardNavigationActive()
  renderSelection({ preserveScroll: false })
}
function queueActiveFolderDelta(delta: number, repeat = false) {
  const sidebarRows = getSidebarFolderRows()
  if (!sidebarRows.length) {
    return
  }
  const baseIndex = queuedActiveFolderIndex ?? state.activeFolderKeyboardIndex
  const nextIndex = baseIndex < 0
    ? (delta < 0 ? sidebarRows.length - 1 : 0)
    : Math.max(0, Math.min(baseIndex + delta, sidebarRows.length - 1))
  if (nextIndex === baseIndex) {
    return
  }
  markKeyboardNavigationActive()
  queuedActiveFolderIndex = nextIndex
  queuedActiveFolderRepeat = repeat
  if (!repeat) {
    folderNavigationBatch.flush()
    return
  }
  folderNavigationBatch.schedule()
}
function flushQueuedActiveFolderIndex() {
  const nextIndex = queuedActiveFolderIndex
  const repeat = queuedActiveFolderRepeat
  queuedActiveFolderIndex = null
  queuedActiveFolderRepeat = false
  if (nextIndex === null) {
    return
  }
  setActiveFolderKeyboardIndex(nextIndex, repeat)
}
function setActiveFolderKeyboardIndex(nextIndex: number, repeat = false) {
  const sidebarRows = getSidebarFolderRows()
  if (!sidebarRows.length) {
    return
  }
  const clampedIndex = Math.max(0, Math.min(nextIndex, sidebarRows.length - 1))
  if (clampedIndex === state.activeFolderKeyboardIndex) {
    return
  }
  state.activeFolderKeyboardIndex = clampedIndex
  renderSelection({ preserveScroll: false, navigation: repeat ? 'repeat' : undefined })
}
function activateFolderKeyboardIndex(nextIndex: number) {
  const sidebarRows = getSidebarFolderRows()
  if (!sidebarRows.length || !Number.isFinite(nextIndex)) {
    return
  }

  const clampedIndex = Math.max(0, Math.min(Math.trunc(nextIndex), sidebarRows.length - 1))
  if (state.keyboardPane === 'folders' && clampedIndex === state.activeFolderKeyboardIndex) {
    return
  }

  state.keyboardPane = 'folders'
  state.activeFolderKeyboardIndex = clampedIndex
  renderSelection({ preserveScroll: true })
}
function setActiveResultIndex(nextIndex: number, repeat = false) {
  const keyboardBookmarks = getKeyboardNavigationBookmarks()
  if (!keyboardBookmarks.length) {
    return
  }
  const clampedIndex = Math.max(0, Math.min(nextIndex, keyboardBookmarks.length - 1))
  selectedSearchBookmarkId = state.debouncedQuery ? keyboardBookmarks[clampedIndex]?.id || null : null
  const shouldActivateBookmarkPane = state.keyboardPane !== 'bookmarks' || state.activeFolderKeyboardIndex >= 0
  if (clampedIndex === state.activeResultIndex && !shouldActivateBookmarkPane) {
    return
  }
  const previousIndex = state.activeResultIndex
  state.keyboardPane = 'bookmarks'
  state.activeFolderKeyboardIndex = -1
  state.activeResultIndex = clampedIndex
  updateActiveSearchResult(previousIndex, clampedIndex)
  renderSelection({ preserveScroll: false, navigation: repeat ? 'repeat' : undefined })
}
function activateResultKeyboardIndex(nextIndex: number) {
  const keyboardBookmarks = getKeyboardNavigationBookmarks()
  if (!keyboardBookmarks.length || !Number.isFinite(nextIndex)) {
    return
  }

  const clampedIndex = Math.max(0, Math.min(Math.trunc(nextIndex), keyboardBookmarks.length - 1))
  selectedSearchBookmarkId = state.debouncedQuery ? keyboardBookmarks[clampedIndex]?.id || null : null
  const shouldActivateBookmarkPane = state.keyboardPane !== 'bookmarks' || state.activeFolderKeyboardIndex >= 0
  if (!shouldActivateBookmarkPane && clampedIndex === state.activeResultIndex) {
    return
  }

  const previousIndex = state.activeResultIndex
  state.keyboardPane = 'bookmarks'
  state.activeFolderKeyboardIndex = -1
  state.activeResultIndex = clampedIndex
  updateActiveSearchResult(previousIndex, clampedIndex)
  renderSelection({ preserveScroll: true })
}
function getKeyboardNavigationBookmarks() {
  if (state.debouncedQuery) {
    return state.searchResults
  }
  if (state.bookmarkReorderMode) {
    return state.bookmarkReorderOrderIds
      .map((bookmarkId) => state.bookmarkMap.get(bookmarkId))
      .filter((bookmark): bookmark is NonNullable<typeof bookmark> => Boolean(bookmark))
  }
  return getFilteredBookmarks()
}
function updateActiveSearchResult(previousIndex: number, nextIndex: number) {
  void previousIndex
  void nextIndex
}
function getSelectedFolderNode(): chrome.bookmarks.BookmarkTreeNode | null {
  if (!state.selectedFolderFilterId) {
    return null
  }
  return findNodeById(state.rawTreeRoot, state.selectedFolderFilterId) || null
}
function getCurrentTreeRoot() {
  if (state.selectedFolderFilterId) {
    return findNodeById(state.rawTreeRoot, state.selectedFolderFilterId) || state.bookmarksBarNode
  }
  return state.bookmarksBarNode
}
function getFilteredBookmarks() {
  const cacheKey = state.selectedFolderFilterId || 'all'
  if (state.filteredBookmarksCacheKey === cacheKey) {
    return state.filteredBookmarksCache
  }
  const bookmarks = getFilteredBookmarksForFolder(state.selectedFolderFilterId)
  state.filteredBookmarksCacheKey = cacheKey
  state.filteredBookmarksCache = bookmarks
  return bookmarks
}
function getFilteredBookmarksForFolder(folderId: string | null) {
  return folderId
    ? state.allBookmarks.filter((bookmark) => bookmark.ancestorIds.includes(folderId))
    : state.allBookmarks
}
function getSearchCacheKey(normalizedQuery: string) {
  return `${searchDateBucket()}\u0000${state.selectedFolderFilterId || 'all'}\u0000${popupOpenTabsVersion}\u0000${popupSearchStatusSetsVersion}\u0000${popupActivityVersion}\u0000${normalizedQuery}`
}
function getNaturalSearchDateBucket() {
  return formatLocalDate(Date.now())
}
function getNaturalSearchPlanCacheKey(normalizedQuery: string) {
  return `${getNaturalSearchDateBucket()}\u0000${normalizedQuery}`
}
function cacheSearchResults(cacheKey: string, results: PopupSearchResult[]) {
  if (state.searchMetadataPending || state.searchSnapshotFullTextPending || state.pinyinEnrichmentPending || state.searchPreparationError || state.naturalSearchError) return
  state.searchCache.set(cacheKey, results)
}
function clearSearchCaches(clearPlans = false) {
  state.searchCache.clear()
  if (clearPlans) state.naturalSearchPlanCache.clear()
  state.filteredBookmarksCacheKey = ''
  state.filteredBookmarksCache = []
}
function yieldWork() {
  return yieldSearchTask()
}
function formatLocalDate(value: number | string | Date) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return ''
  }
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}
function isSmartClassifiableUrl(url: string) {
  return isPopupSmartClassifiableUrl(url)
}
function getCurrentPageTitle() {
  return String(state.currentTab?.title || '').trim() || '未命名网页'
}
function getSmartFallbackIconLabel(title: string) {
  const normalized = String(title || '').trim()
  return normalized ? normalized.slice(0, 1).toUpperCase() : 'C'
}
function getSmartLoadingLabel() {
  if (state.smartStep <= 1) {
    return '读取网页内容…'
  }
  if (state.smartStep === 2) {
    return 'AI 正在比较网页和文件夹用途…'
  }
  return '匹配已有文件夹…'
}
function startSmartProgressTicker(runId: number) {
  stopSmartProgressTicker()
  anchorSmartProgress(state.smartProgressPercent)
  if (prefersReducedMotionForSmartProgress()) {
    return
  }

  const tick = () => {
    if (!isSmartLoadingRunActive(runId)) {
      smartProgressTimer = null
      return
    }

    const nextProgress = getSmartEasedProgress(
      state.smartStep,
      smartProgressBase,
      performance.now() - smartProgressBaseAtMs
    )
    if (nextProgress > state.smartProgressPercent) {
      state.smartProgressPercent = nextProgress
      renderSmartClassifier()
    }

    smartProgressTimer = window.setTimeout(tick, SMART_LOADING_PROGRESS_TICK_MS)
  }

  smartProgressTimer = window.setTimeout(tick, SMART_LOADING_PROGRESS_TICK_MS)
}
function prefersReducedMotionForSmartProgress(): boolean {
  return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
}
// 每次拿到真实进度就重新落锚，缓动从新数值重新起步（又快又平滑）而不是接着旧曲线的尾巴爬。
function anchorSmartProgress(progress: number): void {
  smartProgressBase = progress
  smartProgressBaseAtMs = performance.now()
}
function stopSmartProgressTicker() {
  cancelSmartProgressFinish()
  if (smartProgressTimer === null) {
    return
  }
  window.clearTimeout(smartProgressTimer)
  smartProgressTimer = null
}
function cancelSmartProgressFinish() {
  if (smartProgressFinishFrame === null) {
    return
  }
  window.cancelAnimationFrame(smartProgressFinishFrame)
  smartProgressFinishFrame = null
}
// 收尾：从当前值 ease-out 补到 100%，再让完成态停留一拍，替代原来的瞬间跳满。
function runSmartProgressFinish(runId: number): Promise<void> {
  stopSmartProgressTicker()

  const from = getSmartDisplayProgress(state.smartProgressPercent, state.smartStep)
  if (prefersReducedMotionForSmartProgress() || from >= 100) {
    state.smartProgressPercent = 100
    renderSmartClassifier()
    return waitForSmartProgressCompletion()
  }

  return new Promise((resolve) => {
    const startedAtMs = performance.now()
    const step = () => {
      if (!isSmartLoadingRunActive(runId)) {
        smartProgressFinishFrame = null
        resolve()
        return
      }

      const ratio = Math.min(1, (performance.now() - startedAtMs) / SMART_LOADING_PROGRESS_FINISH_MS)
      state.smartProgressPercent = getSmartFinishProgress(from, ratio)
      renderSmartClassifier()

      if (ratio >= 1) {
        smartProgressFinishFrame = null
        window.setTimeout(resolve, SMART_LOADING_PROGRESS_SETTLE_HOLD_MS)
        return
      }

      smartProgressFinishFrame = window.requestAnimationFrame(step)
    }

    smartProgressFinishFrame = window.requestAnimationFrame(step)
  })
}
function waitForSmartProgressCompletion() {
  return new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        window.setTimeout(resolve, SMART_LOADING_PROGRESS_COMPLETE_MS)
      })
    })
  })
}
function hasOpenModal() {
  return Boolean(
    isMoveDialogOpen() ||
      state.folderDialogMode ||
      state.smartFolderPickerOpen ||
      state.aiProviderPromptOpen ||
      state.batchTagTargetBookmarkIds.length ||
      state.editTargetBookmarkId
  )
}
function getDefaultExpandedFolders(node: chrome.bookmarks.BookmarkTreeNode | null | undefined): Set<string> {
  if (!node || node.url) {
    return new Set<string>()
  }
  return new Set([node.id])
}
function describeFolder(folder: FolderRecord | null | undefined): string {
  if (!folder) {
    return '文件夹'
  }
  const parts: string[] = []
  if (folder.folderCount) {
    parts.push(`${folder.folderCount} 个文件夹`)
  }
  if (folder.bookmarkCount) {
    parts.push(`${folder.bookmarkCount} 个书签`)
  }
  return parts.join('，') || '空文件夹'
}
function isSupportedModalErrorAction(action: string | undefined): boolean {
  if (!action) {
    return false
  }
  if (action === 'retry-edit-metadata' || action === 'undo-edit-bookmark') {
    return Boolean(state.editTargetBookmarkId)
  }
  return false
}

function showActivity(input: Omit<PopupActivity, 'id' | 'type'> & { id?: string; type?: PopupActivity['type'] }) {
  if (input.type === 'error' && hasOpenModal()) {
    if (!input.action) {
      setModalError(input.detail || input.message, null)
      renderModals()
      return
    }
    if (isSupportedModalErrorAction(input.action)) {
      setModalError(input.detail || input.message, {
        action: input.action,
        activityId: input.id || '',
        label: input.actionLabel || '重试'
      })
      renderModals()
      return
    }
  }
  popupActivities.publish({
    ...input,
    id: input.id || `activity-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    type: input.type || 'success',
    ...(input.type === 'error' && !input.detail ? {
      message: input.message.includes('：') ? input.message.split('：')[0] : '操作未完成',
      detail: input.message
    } : {})
  })
}
