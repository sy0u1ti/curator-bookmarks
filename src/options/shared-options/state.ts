import {
  AI_NAMING_DEFAULT_BASE_URL,
  AI_NAMING_DEFAULT_MODEL,
  AI_NAMING_DEFAULT_TIMEOUT_MS,
  AI_NAMING_DEFAULT_BATCH_SIZE
} from './constants.js'
import { getDefaultInboxSettings } from '../../shared/inbox.js'
import type { BookmarkAddHistoryEntry } from '../sections/bookmark-add-history.js'
import {
  DEFAULT_CONTENT_SNAPSHOT_SETTINGS,
  type ContentSnapshotIndex,
  type ContentSnapshotSettings
} from '../../shared/content-snapshots.js'
import type {
  AvailabilityResult,
  BookmarkRecord,
  FolderRecord
} from '../../shared/types.js'
import type { BookmarkTagIndex } from '../../shared/bookmark-tags.js'
import type { RecycleEntry } from '../../shared/recycle-bin.js'
import type { BackupRestorePreview, CuratorBackupFileV1 } from '../../shared/backup.js'
import type { ModelReasoningCapabilityMap, ReasoningEffortId } from '../../shared/ai-reasoning.js'
import type { AiApiStyle } from '../../shared/ai-provider-url.js'
import type { AiFolderDecision } from '../../shared/ai-runtime.js'
import type {
  BookmarkIgnoreRuleViewModel,
  DomainIgnoreRuleViewModel,
  FolderIgnoreRuleViewModel
} from '../components/ignore-rules-types.js'
import type {
  AvailabilityHistoryResultViewModel,
  AvailabilityHistoryRunViewModel
} from '../components/availability-history-types.js'
import type {
  DuplicateBookmarkViewModel,
  DuplicateGroupViewModel
} from '../components/duplicate-groups-types.js'

export interface OptionsConfirmDialogInput {
  title: string
  copy: string
  confirmLabel: string
  cancelLabel?: string
  holdToConfirm?: boolean
  tone?: string
}

export type OptionsConfirmHandler = (options: OptionsConfirmDialogInput) => Promise<boolean>

export type OptionsMutationLockRelease = () => void

export type OptionsMutationLockClaim = () => Promise<OptionsMutationLockRelease | null>

export interface IgnoreRulesStateData {
  bookmarks: BookmarkIgnoreRuleViewModel[]
  domains: DomainIgnoreRuleViewModel[]
  folders: FolderIgnoreRuleViewModel[]
  bookmarkIds: Set<string>
  domainValues: Set<string>
  folderIds: Set<string>
}

export interface HistoryRunScope {
  key: string
  type: 'all' | 'folder'
  folderId: string
  label: string
}

export type AvailabilityHistoryEntry = AvailabilityHistoryResultViewModel

export interface DetectionHistoryRunSummary {
  totalAbnormal: number
  newCount: number
  persistentCount: number
  recoveredCount: number
  reviewCount: number
  failedCount: number
}

export interface DetectionHistoryRun extends AvailabilityHistoryRunViewModel {
  scope: HistoryRunScope
  summary: DetectionHistoryRunSummary
}

export interface RedirectCacheEntry {
  id: string
  title: string
  url: string
  finalUrl: string
  displayUrl?: string
  path: string
  parentId: string
  index: number
  ancestorIds: string[]
  badgeText: string
  detail: string
  status: 'redirected'
}

export interface RedirectCacheState {
  savedAt: number
  scope: HistoryRunScope
  results: RedirectCacheEntry[]
}

export interface DuplicateFolderSummary {
  id: string
  title: string
  path: string
}

export interface DuplicateBookmarkItem extends BookmarkRecord {
  activity?: { lastOpenedAt?: number } | null
  newTabActivity?: { lastOpenedAt?: number } | null
  activityRecord?: { lastOpenedAt?: number } | null
}

export interface DuplicateRecommendationModel {
  kind: string
  label: string
  reason: string
  item: DuplicateBookmarkItem | null
}

export interface DuplicateGroupModel extends Omit<DuplicateGroupViewModel, 'folders' | 'items' | 'recommendation'> {
  key: string
  riskWeight: number
  items: DuplicateBookmarkItem[]
  folders: DuplicateFolderSummary[]
  recommendation: DuplicateRecommendationModel
}

export interface AiNamingSettingsState {
  baseUrl: string
  apiKey: string
  model: string
  customModels: string[]
  fetchedModels: string[]
  reasoningCapabilities: ModelReasoningCapabilityMap
  apiStyle: AiApiStyle
  timeoutMs: number
  batchSize: number
  reasoningEffort: ReasoningEffortId
  autoSelectHighConfidence: boolean
  allowRemoteParsing: boolean
  autoAnalyzeBookmarks: boolean
  systemPrompt: string
}

export type AiFolderDecisionModel = AiFolderDecision

export interface AiNamingResultModel {
  id: string
  currentTitle: string
  suggestedTitle: string
  status: string
  confidence: string
  confidenceScore: number | null
  summary: string
  contentType: string
  topics: string[]
  suggestedFolder: string
  folderDecision: AiFolderDecisionModel | null
  tags: string[]
  aliases: string[]
  extractionStatus: string
  extractionSource: string
  extractionWarnings: string[]
  reason: string
  detail?: string
  url: string
  displayUrl: string
  path: string
  domain: string
  ancestorIds: string[]
  parentId: string
  index: number
}

export interface AiRejectedSuggestionEntry {
  key: string
  bookmarkId: string
  url: string
  currentTitle: string
  suggestedTitle: string
  reason: string
  rejectedAt: number
}

export type DuplicateBookmarkLike = DuplicateBookmarkItem | DuplicateBookmarkViewModel

export function createEmptyIgnoreRules(): IgnoreRulesStateData {
  return {
    bookmarks: [],
    domains: [],
    folders: [],
    bookmarkIds: new Set<string>(),
    domainValues: new Set<string>(),
    folderIds: new Set<string>()
  }
}

export function createEmptyRedirectCache(): RedirectCacheState {
  return {
    savedAt: 0,
    scope: normalizeHistoryRunScope(),
    results: []
  }
}

export function createDefaultAiNamingSettings(): AiNamingSettingsState {
  return {
    baseUrl: AI_NAMING_DEFAULT_BASE_URL,
    apiKey: '',
    model: AI_NAMING_DEFAULT_MODEL,
    customModels: [],
    fetchedModels: [],
    reasoningCapabilities: {},
    apiStyle: 'auto',
    timeoutMs: AI_NAMING_DEFAULT_TIMEOUT_MS,
    batchSize: AI_NAMING_DEFAULT_BATCH_SIZE,
    reasoningEffort: 'default',
    autoSelectHighConfidence: true,
    allowRemoteParsing: false,
    autoAnalyzeBookmarks: false,
    systemPrompt: ''
  }
}

export function normalizeHistoryRunScope(
  scope: { type?: unknown; folderId?: unknown; label?: unknown } | null = null
): HistoryRunScope {
  if (!scope || typeof scope !== 'object') {
    return {
      key: 'all',
      type: 'all',
      folderId: '',
      label: '全部书签'
    }
  }

  const type = String(scope.type || 'all').trim() === 'folder' ? 'folder' : 'all'
  const folderId = type === 'folder' ? String(scope.folderId || '').trim() : ''
  const key = type === 'folder' && folderId ? `folder:${folderId}` : 'all'

  return {
    key,
    type,
    folderId,
    label: String(scope.label || (key === 'all' ? '全部书签' : '指定文件夹')).trim() || '全部书签'
  }
}

export const availabilityState = {
  catalogLoading: true,
  permissionPending: true,
  requestingPermission: false,
  storageLoading: true,
  probePermissionGranted: false,
  currentRunProbeEnabled: false,
  runSessionActive: false,
  running: false,
  retestingSelection: false,
  retestSelectionTotal: 0,
  retestSelectionCompleted: 0,
  retestSelectionProbeEnabled: false,
  paused: false,
  stopRequested: false,
  deleting: false,
  scopeFolderId: '',
  bookmarks: [] as BookmarkRecord[],
  allBookmarks: [] as BookmarkRecord[],
  allFolders: [] as FolderRecord[],
  bookmarkMap: new Map<string, BookmarkRecord>(),
  folderMap: new Map<string, FolderRecord>(),
  runQueue: [] as BookmarkRecord[],
  deletedBookmarkIds: new Set<string>(),
  checkedHealthyBookmarkIds: new Set<string>(),
  checkedHealthyBookmarkUrls: new Map<string, string>(),
  abortController: null as AbortController | null,
  activeNavigationCheckIds: new Set<string>(),
  requestOrigins: [] as string[],
  totalBookmarks: 0,
  eligibleBookmarks: 0,
  checkedBookmarks: 0,
  availableCount: 0,
  redirectedCount: 0,
  reviewCount: 0,
  failedCount: 0,
  ignoredCount: 0,
  skippedCount: 0,
  runTotalBookmarks: 0,
  runStartedAt: 0,
  reviewResults: [] as AvailabilityResult[],
  failedResults: [] as AvailabilityResult[],
  reviewResultsPage: 1,
  failedResultsPage: 1,
  redirectResults: [] as AvailabilityResult[],
  availabilityFilter: 'all',
  lastCompletedAt: 0,
  lastRunOutcome: '',
  lastError: '',
  lastErrorTone: 'error' as 'neutral' | 'error',
  settingsOpen: false,
  settingsStatus: '',
  settingsStatusTone: 'muted',
  settingsError: '',
  settingsSaving: false,
  settings: {
    concurrency: 2,
    navigationTimeoutMs: 30000
  }
}

export const managerState = {
  ignoreRules: createEmptyIgnoreRules(),
  historyRuns: [] as DetectionHistoryRun[],
  bookmarkAddHistory: [] as BookmarkAddHistoryEntry[],
  redirectCache: createEmptyRedirectCache(),
  previousHistoryMap: new Map<string, AvailabilityHistoryEntry>(),
  historyLastRunAt: 0,
  historyRecoveredResults: [] as AvailabilityHistoryEntry[],
  historyNewCount: 0,
  historyPersistentCount: 0,
  suppressedResults: [] as AvailabilityResult[],
  currentHistoryEntries: [] as AvailabilityHistoryEntry[],
  duplicateGroups: [] as DuplicateGroupModel[],
  duplicateStrategyStatus: '',
  recycleBin: [] as RecycleEntry[],
  selectedAvailabilityIds: new Set<string>(),
  selectedRedirectIds: new Set<string>(),
  redirectResultsPage: 1,
  selectedDuplicateIds: new Set<string>(),
  selectedRecycleIds: new Set<string>(),
  historyLogsCollapsed: false,
  scopeModalOpen: false,
  scopeModalSource: 'availability',
  scopeSearchQuery: '',
  scopeFolderActiveId: null as string | null,
  scopeExpandedFolderIds: new Set<string>(),
  moveModalOpen: false,
  moveSearchQuery: '',
  moveFolderActiveId: '',
  moveExpandedFolderIds: new Set<string>(),
  confirmModalOpen: false,
  confirmModalRequestId: 0,
  confirmModalHoldToConfirm: false,
  confirmModalTone: 'danger',
  confirmModalTitle: '确认操作？',
  confirmModalCopy: '请确认是否继续。',
  confirmModalConfirmLabel: '确认',
  confirmModalCancelLabel: '取消',
  aiRevealApiKey: false,
  shortcutCommands: [] as chrome.commands.Command[],
  shortcutStatus: 'loading',
  shortcutStatusTone: 'muted',
  inboxSettings: getDefaultInboxSettings(),
  inboxSettingsSaving: false,
  inboxSettingsStatus: '',
  inboxSettingsStatusTone: 'neutral' as 'neutral' | 'error'
}

export const contentSnapshotState = {
  settings: { ...DEFAULT_CONTENT_SNAPSHOT_SETTINGS } as ContentSnapshotSettings,
  index: { version: 1, updatedAt: 0, records: {} } as ContentSnapshotIndex,
  statusMessage: '',
  statusError: false,
  aiRunError: '',
  aiRunSavedCount: 0,
  aiRunFailedCount: 0
}

export const aiNamingState = {
  scopeFolderId: '',
  bookmarks: [] as BookmarkRecord[],
  requestOrigins: [] as string[],
  paused: false,
  pauseResolvers: [] as Array<() => void>,
  filterStatus: 'all',
  filterQuery: '',
  resultsPage: 1,
  expandedTagResultIds: new Set<string>(),
  pendingMoveResultIds: new Set<string>(),
  settingsDirty: false,
  settingsError: '',
  featureSwitchErrors: {} as Partial<Record<'autoAnalyzeBookmarks' | 'allowRemoteParsing', string>>,
  testingConnection: false,
  fetchingModels: false,
  lastFetchModelsAt: 0,
  lastFetchModelsError: '',
  lastFetchModelsCount: 0,
  running: false,
  stopRequested: false,
  abortController: null as AbortController | null,
  applying: false,
  requestingPermission: false,
  pendingFeatureSwitch: '',
  permissionGranted: false,
  permissionStateHydrated: false,
  remoteParserPermissionGranted: false,
  runStartedAt: 0,
  runTotalBookmarks: 0,
  checkedBookmarks: 0,
  completedBookmarkIds: new Set<string>(),
  eligibleBookmarks: 0,
  suggestedCount: 0,
  rejectedCount: 0,
  manualReviewCount: 0,
  unchangedCount: 0,
  failedCount: 0,
  results: [] as AiNamingResultModel[],
  rejectedSuggestions: [] as AiRejectedSuggestionEntry[],
  rejectedSuggestionKeys: new Set<string>(),
  selectedResultIds: new Set<string>(),
  tagIndex: {
    version: 1,
    updatedAt: 0,
    records: {}
  } as BookmarkTagIndex,
  tagDataStatus: '',
  tagDataStatusTone: 'neutral' as 'neutral' | 'error' | 'success',
  lastConnectivityTestAt: 0,
  lastConnectivityTestStatus: '',
  lastConnectivityTestMessage: '',
  lastCompletedAt: 0,
  lastRunOutcome: '',
  statusMessage: '',
  lastError: ''
}

export const aiNamingManagerState = {
  settings: createDefaultAiNamingSettings()
}

export const backupRestoreState = {
  reading: false,
  fileName: '',
  backup: null as CuratorBackupFileV1 | null,
  preview: null as BackupRestorePreview | null,
  restoring: false,
  exporting: false,
  exportStatus: '',
  status: '',
  operationKey: '',
  statusTone: 'neutral' as 'neutral' | 'error' | 'success',
  operationId: ''
}
