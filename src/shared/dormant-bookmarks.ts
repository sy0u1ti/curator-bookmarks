import { withSuppressedAutoBookmarkMutations } from './auto-mutation-suppression.js'
import { syncDormantRecycle } from './dormant-recycle-journal.js'
import {
  addManualTagsToBookmarksDetailed,
  getEffectiveBookmarkTags,
  loadBookmarkTagIndex,
  normalizeBookmarkNotes,
  normalizeBookmarkTags,
  restoreManualTagsSnapshot,
  type AddManualTagsDetailedResult,
  type BookmarkTagIndex,
  type BookmarkTagMutationUndoEntry,
  type BookmarkTagTargetInput
} from './bookmark-tags.js'
import {
  createBookmark,
  getBookmarkById,
  moveBookmark,
  removeBookmark
} from './bookmarks-api.js'
import { BOOKMARKS_BAR_ID, ROOT_ID } from './constants.js'
import {
  deleteBookmarksBatchToRecycle,
  restoreBookmarksBatchFromRecycle,
  type BatchRecycleBookmarkInput
} from './recycle-bin.js'
import { buildDuplicateKey, extractDomain } from './text.js'

export const DORMANT_AGE_PRESETS = [90, 180, 365, 730] as const
export type DormantAgePresetDays = (typeof DORMANT_AGE_PRESETS)[number]

export const DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE = '陈年归档'
export const DEFAULT_DORMANT_REVIEW_TAG = '待复查'
export const OTHER_BOOKMARKS_FOLDER_ID = '2'
export const MS_PER_DAY = 86_400_000

const DEFAULT_HISTORY_MAX_RESULTS = 5000
const DEFAULT_HISTORY_BATCH_SIZE = 25
const DEFAULT_HISTORY_MAX_PROBE_COUNT = 2500
const DEFAULT_HISTORY_TIMEOUT_MS = 25_000
const DEFAULT_HISTORY_YIELD_SLICE_MS = 12
const MAX_TREE_DEPTH = 64
const RACE_FALLBACK_SENTINEL = Symbol('dormant-history-race-fallback')
const unverifiedUrlKeysByStatsObject = new WeakMap<object, ReadonlySet<string>>()

export type DormantSortMode = 'dormant-desc' | 'added-asc' | 'domain-asc' | 'folder-asc'
export type DormantActivitySource = 'history' | 'curator-activity' | 'date-added'
export type DormantHistoryVerificationStatus = 'verified' | 'unverified' | 'not-connected'

export interface DormantBookmarkInput {
  id: string
  title: string
  url: string
  parentId: string
  index: number
  folderPath: string
  dateAdded: number
  ancestorIds?: readonly string[]
}

export interface DormantBookmarkActivityRecord {
  lastOpenedAt?: number
  openCount?: number
  clickCount?: number
}

export interface DormantHistoryStat {
  lastVisitTime: number
  visitCount: number
}

export interface DormantBookmarkItem {
  id: string
  title: string
  url: string
  domain: string
  parentId: string
  index: number
  folderPath: string
  dateAdded: number
  lastActiveAt: number
  dormantDays: number
  activitySource: DormantActivitySource
  neverVisited: boolean
  historyVerification: DormantHistoryVerificationStatus
  historyUnverified: boolean
  historyVisitCount: number
  historyLastVisitTime: number
  activityClickCount: number
  activityLastOpenedAt: number
  tags: string[]
  hasNotes: boolean
  notes: string
}

export interface DormantBookmarksSummary {
  scannedCount: number
  dormantCount: number
  neverVisitedCount: number
  historyUnverifiedCount: number
  oldestDormantDays: number
  archivedFolderExcludedCount: number
}

export interface DormantBookmarksReport {
  items: DormantBookmarkItem[]
  summary: DormantBookmarksSummary
}

export interface BuildDormantBookmarksReportInput {
  bookmarks: readonly DormantBookmarkInput[]
  now?: number
  minAgeDays: number
  activityByBookmarkId?: Readonly<Record<string, DormantBookmarkActivityRecord>> | null
  historyByUrlKey?:
    | Readonly<Record<string, DormantHistoryStat>>
    | ReadonlyMap<string, DormantHistoryStat>
    | null
  unverifiedHistoryUrlKeys?: ReadonlySet<string> | null
  historyConnected?: boolean
  tagIndex?: BookmarkTagIndex | null
  excludeFolderIds?: readonly string[] | ReadonlySet<string>
  archiveFolderTitle?: string
  excludeTaggedOrNoted?: boolean
  neverVisitedOnly?: boolean
  query?: string
  sortMode?: DormantSortMode
}

export interface DormantHistoryApi {
  search?: (
    query: chrome.history.HistoryQuery,
    callback?: (results: chrome.history.HistoryItem[]) => void
  ) => Promise<chrome.history.HistoryItem[]> | void
  getVisits?: (
    details: chrome.history.UrlDetails,
    callback?: (results: chrome.history.VisitItem[]) => void
  ) => Promise<chrome.history.VisitItem[]> | void
}

export type DormantHistoryTargetInput =
  | string
  | (Pick<DormantBookmarkInput, 'url'> & Partial<Pick<DormantBookmarkInput, 'id' | 'dateAdded'>>)

export interface FetchHistoryStatsProgress {
  phase: 'search' | 'probe' | 'done'
  probedCount: number
  totalProbeCandidates: number
  matchedCount: number
  unverifiedCount: number
}

export type FetchHistoryStatsResult = Record<string, DormantHistoryStat> & {
  readonly unverifiedUrlKeys: Set<string>
}

export interface FetchHistoryStatsOptions {
  startTime?: number
  maxResults?: number
  batchSize?: number
  maxProbeCount?: number
  timeoutMs?: number
  signal?: AbortSignal
  now?: number
  minAgeDays?: number
  activityByBookmarkId?: Readonly<Record<string, DormantBookmarkActivityRecord>> | null
  candidates?: readonly DormantBookmarkInput[]
  onProgress?: (progress: FetchHistoryStatsProgress) => void
}

export interface FindOrCreateDormantArchiveFolderDeps {
  createBookmark?: (
    payload: chrome.bookmarks.CreateDetails
  ) => Promise<chrome.bookmarks.BookmarkTreeNode>
  getChildren?: (folderId: string) => Promise<chrome.bookmarks.BookmarkTreeNode[]>
}

export interface FindOrCreateDormantArchiveFolderResult {
  folderId: string
  parentId: string
  title: string
  created: boolean
  createdFolderId?: string
}

export interface DormantArchiveUndoEntry {
  bookmarkId: string
  title: string
  url: string
  originalParentId: string
  originalIndex: number
  targetFolderId: string
}

export type DormantOperationUndoSnapshot =
  | {
      kind: 'archive'
      entries: DormantArchiveUndoEntry[]
      targetFolderId: string
      createdFolderId?: string
      summary: string
    }
  | {
      kind: 'trash'
      recycleIds: string[]
      recycleSyncPending?: boolean
      summary: string
    }
  | {
      kind: 'tag'
      entries: BookmarkTagMutationUndoEntry[]
      tagName: string
      summary: string
    }

export interface ArchiveDormantBookmarksDeps {
  createdFolderId?: string
  getBookmarkById?: (bookmarkId: string) => Promise<chrome.bookmarks.BookmarkTreeNode | null>
  moveBookmark?: (
    bookmarkId: string,
    parentId: string,
    index?: number
  ) => Promise<chrome.bookmarks.BookmarkTreeNode | void>
  getChildren?: (folderId: string) => Promise<chrome.bookmarks.BookmarkTreeNode[]>
  removeBookmark?: (bookmarkId: string) => Promise<void>
}

export interface ArchiveDormantBookmarksResult {
  movedCount: number
  skippedAlreadyInTargetCount: number
  skippedStaleCount: number
  failedCount: number
  undoSnapshot: DormantOperationUndoSnapshot | null
}

export interface TrashDormantBookmarksDeps {
  source?: string
  deleteBookmarksBatchToRecycle?: typeof deleteBookmarksBatchToRecycle
}

export interface TrashDormantBookmarksResult {
  deletedIds: string[]
  deletedCount: number
  failedCount: number
  skippedCount: number
  readFailedCount: number
  recycleSyncPending?: boolean
  recycleIds: string[]
  undoSnapshot: DormantOperationUndoSnapshot | null
}

export interface TagDormantBookmarksDeps {
  now?: number
  addManualTagsToBookmarksDetailed?: (
    targets: Array<BookmarkTagTargetInput | string>,
    rawTags: unknown,
    now?: number
  ) => Promise<AddManualTagsDetailedResult>
}

export interface TagDormantBookmarksResult {
  tagName: string
  updatedCount: number
  skippedCount: number
  truncatedCount: number
  undoSnapshot: DormantOperationUndoSnapshot | null
}

export interface UndoDormantOperationDeps {
  now?: number
  getBookmarkById?: (bookmarkId: string) => Promise<chrome.bookmarks.BookmarkTreeNode | null>
  moveBookmark?: (
    bookmarkId: string,
    parentId: string,
    index?: number
  ) => Promise<chrome.bookmarks.BookmarkTreeNode | void>
  getChildren?: (folderId: string) => Promise<chrome.bookmarks.BookmarkTreeNode[]>
  removeBookmark?: (bookmarkId: string) => Promise<void>
  restoreBookmarksBatchFromRecycle?: (
    recycleIds: readonly string[]
  ) => Promise<{ failedCount: number; skippedCount?: number; remainingRecycleIds: string[]; restoredCount: number }>
  restoreManualTagsSnapshot?: (
    entries: readonly BookmarkTagMutationUndoEntry[],
    now?: number
  ) => Promise<BookmarkTagIndex>
  loadBookmarkTagIndex?: () => Promise<BookmarkTagIndex>
}

export interface UndoDormantOperationResult {
  kind: DormantOperationUndoSnapshot['kind']
  restoredCount: number
  skippedCount: number
  failedCount: number
  removedCreatedFolder: boolean
  remainingRecycleIds?: string[]
}

function normalizePositiveTimestamp(value: unknown): number {
  const numeric = Number(value)
  return Number.isFinite(numeric) && numeric > 0 ? numeric : 0
}

function normalizeNonNegativeInt(value: unknown): number {
  const numeric = Number(value)
  return Number.isFinite(numeric) && numeric > 0 ? Math.floor(numeric) : 0
}

export function isHttpOrHttpsUrl(rawUrl: unknown): boolean {
  const trimmed = String(rawUrl ?? '').trim()
  if (!trimmed) {
    return false
  }
  try {
    const parsedUrl = new URL(trimmed)
    return parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:'
  } catch {
    return false
  }
}

export function buildDormantHistoryUrlKey(rawUrl: unknown): string {
  const trimmed = String(rawUrl ?? '').trim()
  if (!trimmed) {
    return ''
  }
  const duplicateKey = buildDuplicateKey(trimmed)
  try {
    const parsedUrl = new URL(duplicateKey)
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return ''
    }
    const normalizedPathname = parsedUrl.pathname.replace(/\/+$/, '')
    const normalizedHash = parsedUrl.hash === '#' ? '' : parsedUrl.hash
    return `${parsedUrl.protocol}//${parsedUrl.host}${normalizedPathname}${parsedUrl.search}${normalizedHash}`
  } catch {
    return ''
  }
}

function getTopLevelContainers(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[]
): chrome.bookmarks.BookmarkTreeNode[] {
  if (!Array.isArray(tree) || tree.length === 0) {
    return []
  }

  const containers: chrome.bookmarks.BookmarkTreeNode[] = []
  for (const rootNode of tree) {
    if (!rootNode || rootNode.url) {
      continue
    }
    if (String(rootNode.id) === ROOT_ID) {
      for (const childNode of rootNode.children || []) {
        if (childNode && !childNode.url) {
          containers.push(childNode)
        }
      }
      continue
    }
    containers.push(rootNode)
  }
  return containers
}

export function findDormantArchiveFolderIds(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[],
  folderTitle: string = DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE
): string[] {
  const normalizedTitle = String(folderTitle || DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE)
    .trim()
    .toLowerCase()
  if (!normalizedTitle) {
    return []
  }

  const matchedIds: string[] = []
  const seenIds = new Set<string>()
  const topLevelContainers = getTopLevelContainers(tree)

  for (const container of topLevelContainers) {
    for (const childNode of container.children || []) {
      if (!childNode || childNode.url) {
        continue
      }
      const childTitle = String(childNode.title || '').trim().toLowerCase()
      const childId = String(childNode.id || '').trim()
      if (childId && childTitle === normalizedTitle && !seenIds.has(childId)) {
        seenIds.add(childId)
        matchedIds.push(childId)
      }
    }
  }

  return matchedIds
}

export function collectDormantBookmarkInputs(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[],
  options: { scopeFolderId?: string } = {}
): DormantBookmarkInput[] {
  const normalizedScopeFolderId = String(options.scopeFolderId || '').trim()
  const useScopeFilter =
    Boolean(normalizedScopeFolderId) &&
    normalizedScopeFolderId !== 'all' &&
    normalizedScopeFolderId !== ROOT_ID

  const results: DormantBookmarkInput[] = []
  const visitedIds = new Set<string>()
  const topLevelContainers = getTopLevelContainers(tree)

  const visitFolder = (
    folderNode: chrome.bookmarks.BookmarkTreeNode,
    ancestorIds: string[],
    parentPath: string,
    inScope: boolean,
    depth: number
  ) => {
    if (depth > MAX_TREE_DEPTH) {
      return
    }
    const folderId = String(folderNode.id || '').trim()
    if (!folderId || visitedIds.has(folderId)) {
      return
    }
    visitedIds.add(folderId)

    const folderTitle = String(folderNode.title || '').trim() || '未命名文件夹'
    const currentPath = parentPath ? `${parentPath} / ${folderTitle}` : folderTitle
    const currentAncestorIds = [...ancestorIds, folderId]
    const nextInScope = inScope || !useScopeFilter || folderId === normalizedScopeFolderId

    const children = folderNode.children || []
    for (let childPosition = 0; childPosition < children.length; childPosition += 1) {
      const childNode = children[childPosition]
      if (!childNode) {
        continue
      }
      if (childNode.url) {
        if (!nextInScope) {
          continue
        }
        const bookmarkId = String(childNode.id || '').trim()
        const bookmarkUrl = String(childNode.url || '').trim()
        if (!bookmarkId || !bookmarkUrl) {
          continue
        }
        results.push({
          id: bookmarkId,
          title: String(childNode.title || '').trim() || bookmarkUrl,
          url: bookmarkUrl,
          parentId: String(childNode.parentId || folderId),
          index: typeof childNode.index === 'number' ? childNode.index : childPosition,
          folderPath: currentPath,
          dateAdded: normalizePositiveTimestamp(childNode.dateAdded),
          ancestorIds: currentAncestorIds
        })
      } else {
        visitFolder(childNode, currentAncestorIds, currentPath, nextInScope, depth + 1)
      }
    }
  }

  for (const container of topLevelContainers) {
    visitFolder(container, [], '', false, 0)
  }

  return results
}

function normalizeHistoryMap(
  historyByUrlKey:
    | Readonly<Record<string, DormantHistoryStat>>
    | ReadonlyMap<string, DormantHistoryStat>
    | null
    | undefined
): Map<string, DormantHistoryStat> {
  const normalizedMap = new Map<string, DormantHistoryStat>()
  if (!historyByUrlKey) {
    return normalizedMap
  }

  const entries: Array<[string, DormantHistoryStat]> =
    historyByUrlKey instanceof Map
      ? [...historyByUrlKey.entries()]
      : Object.entries(historyByUrlKey)

  for (const [rawKey, rawStat] of entries) {
    if (!rawStat || typeof rawStat !== 'object') {
      continue
    }
    const canonicalKey = buildDormantHistoryUrlKey(rawKey)
    if (!canonicalKey) {
      continue
    }
    const lastVisitTime = normalizePositiveTimestamp(rawStat.lastVisitTime)
    const rawVisitCount = normalizeNonNegativeInt(rawStat.visitCount)
    const visitCount = rawVisitCount > 0 ? rawVisitCount : lastVisitTime > 0 ? 1 : 0
    if (lastVisitTime === 0 && visitCount === 0) {
      continue
    }

    const existing = normalizedMap.get(canonicalKey)
    if (existing) {
      normalizedMap.set(canonicalKey, {
        lastVisitTime: Math.max(existing.lastVisitTime, lastVisitTime),
        visitCount: existing.visitCount + visitCount
      })
    } else {
      normalizedMap.set(canonicalKey, {
        lastVisitTime,
        visitCount
      })
    }
  }

  return normalizedMap
}

function folderPathContainsSegment(folderPath: string, targetSegmentLower: string): boolean {
  if (!folderPath || !targetSegmentLower) {
    return false
  }
  const segments = folderPath.split(/\s*(?:\/|>)\s*/)
  return segments.some((segment) => segment.trim().toLowerCase() === targetSegmentLower)
}

function matchesSearchQuery(item: DormantBookmarkItem, normalizedQuery: string): boolean {
  if (!normalizedQuery) {
    return true
  }
  const tokens = normalizedQuery.split(/\s+/).filter(Boolean)
  if (tokens.length === 0) {
    return true
  }

  const searchableText = [
    item.title,
    item.url,
    item.domain,
    item.folderPath,
    item.notes,
    ...item.tags
  ]
    .join(' ')
    .toLowerCase()

  return tokens.every((token) => searchableText.includes(token))
}

function compareDormantItems(
  leftItem: DormantBookmarkItem,
  rightItem: DormantBookmarkItem,
  sortMode: DormantSortMode
): number {
  if (sortMode === 'added-asc') {
    const addedDiff = leftItem.dateAdded - rightItem.dateAdded
    if (addedDiff !== 0) {
      return addedDiff
    }
    const dormantDiff = rightItem.dormantDays - leftItem.dormantDays
    if (dormantDiff !== 0) {
      return dormantDiff
    }
  } else if (sortMode === 'domain-asc') {
    const domainDiff = leftItem.domain.localeCompare(rightItem.domain, 'zh-Hans-CN')
    if (domainDiff !== 0) {
      return domainDiff
    }
    const dormantDiff = rightItem.dormantDays - leftItem.dormantDays
    if (dormantDiff !== 0) {
      return dormantDiff
    }
  } else if (sortMode === 'folder-asc') {
    const folderDiff = leftItem.folderPath.localeCompare(rightItem.folderPath, 'zh-Hans-CN')
    if (folderDiff !== 0) {
      return folderDiff
    }
    const dormantDiff = rightItem.dormantDays - leftItem.dormantDays
    if (dormantDiff !== 0) {
      return dormantDiff
    }
  } else {
    const dormantDiff = rightItem.dormantDays - leftItem.dormantDays
    if (dormantDiff !== 0) {
      return dormantDiff
    }
    const lastActiveDiff = leftItem.lastActiveAt - rightItem.lastActiveAt
    if (lastActiveDiff !== 0) {
      return lastActiveDiff
    }
    const addedDiff = leftItem.dateAdded - rightItem.dateAdded
    if (addedDiff !== 0) {
      return addedDiff
    }
  }

  const titleDiff = leftItem.title.localeCompare(rightItem.title, 'zh-Hans-CN')
  if (titleDiff !== 0) {
    return titleDiff
  }
  return leftItem.id.localeCompare(rightItem.id)
}

function createFetchHistoryStatsResult(
  statsByUrlKey: Record<string, DormantHistoryStat>,
  unverifiedUrlKeys: Set<string>
): FetchHistoryStatsResult {
  Object.defineProperty(statsByUrlKey, 'unverifiedUrlKeys', {
    value: unverifiedUrlKeys,
    enumerable: false,
    writable: false,
    configurable: true
  })
  unverifiedUrlKeysByStatsObject.set(statsByUrlKey, unverifiedUrlKeys)
  return statsByUrlKey as FetchHistoryStatsResult
}

function resolveAttachedUnverifiedHistoryUrlKeys(
  rawHistory:
    | Readonly<Record<string, DormantHistoryStat>>
    | ReadonlyMap<string, DormantHistoryStat>
    | null
    | undefined
): ReadonlySet<string> | undefined {
  if (!rawHistory || typeof rawHistory !== 'object') {
    return undefined
  }
  const fromWeakMap = unverifiedUrlKeysByStatsObject.get(rawHistory)
  if (fromWeakMap) {
    return fromWeakMap
  }
  const maybeAttached = (rawHistory as { unverifiedUrlKeys?: unknown }).unverifiedUrlKeys
  if (maybeAttached instanceof Set) {
    return maybeAttached as ReadonlySet<string>
  }
  return undefined
}

function normalizeUnverifiedHistoryUrlKeySet(
  rawKeys: ReadonlySet<string> | null | undefined
): Set<string> {
  const normalized = new Set<string>()
  if (!rawKeys) {
    return normalized
  }
  for (const rawKey of rawKeys) {
    const normalizedKey = buildDormantHistoryUrlKey(rawKey) || String(rawKey || '').trim()
    if (normalizedKey) {
      normalized.add(normalizedKey)
    }
  }
  return normalized
}

export function buildDormantBookmarksReport(
  input: BuildDormantBookmarksReportInput
): DormantBookmarksReport {
  const bookmarks = Array.isArray(input.bookmarks) ? input.bookmarks : []
  const referenceNow = normalizePositiveTimestamp(input.now) || Date.now()
  const effectiveMinAgeDays = Math.max(0, Math.floor(Number(input.minAgeDays) || 0))
  const historyConnected =
    input.historyConnected !== undefined
      ? Boolean(input.historyConnected)
      : input.historyByUrlKey !== undefined && input.historyByUrlKey !== null
  const normalizedHistoryMap = historyConnected
    ? normalizeHistoryMap(input.historyByUrlKey)
    : new Map<string, DormantHistoryStat>()
  const rawUnverifiedKeys =
    input.unverifiedHistoryUrlKeys !== undefined
      ? input.unverifiedHistoryUrlKeys
      : resolveAttachedUnverifiedHistoryUrlKeys(input.historyByUrlKey)
  const normalizedUnverifiedUrlKeys = historyConnected
    ? normalizeUnverifiedHistoryUrlKeySet(rawUnverifiedKeys)
    : new Set<string>()
  const activityByBookmarkId = input.activityByBookmarkId || {}
  const tagRecords = input.tagIndex?.records || {}
  const excludeTaggedOrNoted = Boolean(input.excludeTaggedOrNoted)
  const neverVisitedOnly = Boolean(input.neverVisitedOnly)
  const normalizedQuery = String(input.query || '').trim().toLowerCase()
  const sortMode: DormantSortMode = input.sortMode || 'dormant-desc'

  const hasExplicitExcludeFolderIds = input.excludeFolderIds !== undefined
  const excludeFolderSet = new Set<string>()
  if (input.excludeFolderIds) {
    for (const folderId of input.excludeFolderIds) {
      const normalizedFolderId = String(folderId || '').trim()
      if (normalizedFolderId) {
        excludeFolderSet.add(normalizedFolderId)
      }
    }
  }
  const archiveFolderTitleLower = String(
    input.archiveFolderTitle ?? DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE
  )
    .trim()
    .toLowerCase()

  let scannedCount = 0
  let archivedFolderExcludedCount = 0
  const items: DormantBookmarkItem[] = []

  for (const bookmark of bookmarks) {
    if (!bookmark) {
      continue
    }
    const bookmarkId = String(bookmark.id || '').trim()
    const bookmarkUrl = String(bookmark.url || '').trim()
    if (!bookmarkId || !bookmarkUrl) {
      continue
    }

    const parentId = String(bookmark.parentId || '').trim()
    const folderPath = String(bookmark.folderPath || '').trim()
    const ancestorIds = Array.isArray(bookmark.ancestorIds) ? bookmark.ancestorIds : []

    const excludedByFolderId =
      excludeFolderSet.has(parentId) ||
      ancestorIds.some((ancestorId) => excludeFolderSet.has(String(ancestorId || '').trim()))
    const excludedByArchiveTitle =
      !hasExplicitExcludeFolderIds &&
      Boolean(archiveFolderTitleLower) &&
      folderPathContainsSegment(folderPath, archiveFolderTitleLower)

    if (excludedByFolderId || excludedByArchiveTitle) {
      archivedFolderExcludedCount += 1
      continue
    }

    scannedCount += 1

    const tagRecord = tagRecords[bookmarkId]
    const tags = getEffectiveBookmarkTags(tagRecord)
    const notes = normalizeBookmarkNotes(tagRecord?.notes)
    const hasNotes = notes.length > 0

    if (excludeTaggedOrNoted && (tags.length > 0 || hasNotes)) {
      continue
    }

    const dateAdded = normalizePositiveTimestamp(bookmark.dateAdded)
    const activityRecord = activityByBookmarkId[bookmarkId]
    const activityLastOpenedAt = normalizePositiveTimestamp(activityRecord?.lastOpenedAt)
    const activityClickCount = normalizeNonNegativeInt(
      activityRecord?.clickCount ?? activityRecord?.openCount
    )

    const historyUrlKey = historyConnected ? buildDormantHistoryUrlKey(bookmarkUrl) : ''
    const historyStat = historyUrlKey ? normalizedHistoryMap.get(historyUrlKey) : undefined
    const historyLastVisitTime = historyStat ? historyStat.lastVisitTime : 0
    const historyVisitCount = historyStat ? historyStat.visitCount : 0
    const historyUnverified = Boolean(
      historyConnected &&
        historyUrlKey &&
        !historyStat &&
        normalizedUnverifiedUrlKeys.has(historyUrlKey)
    )
    const historyVerification: DormantHistoryVerificationStatus =
      !historyConnected || !historyUrlKey
        ? 'not-connected'
        : historyUnverified
          ? 'unverified'
          : 'verified'

    const lastActiveAt = Math.max(
      dateAdded,
      activityLastOpenedAt,
      historyConnected ? historyLastVisitTime : 0
    )
    if (lastActiveAt <= 0) {
      continue
    }

    let activitySource: DormantActivitySource = 'date-added'
    if (
      historyConnected &&
      historyLastVisitTime > 0 &&
      historyLastVisitTime >= activityLastOpenedAt &&
      historyLastVisitTime >= dateAdded
    ) {
      activitySource = 'history'
    } else if (activityLastOpenedAt > 0 && activityLastOpenedAt >= dateAdded) {
      activitySource = 'curator-activity'
    }

    const canTrackInHistory = Boolean(historyUrlKey)
    const neverVisited =
      historyConnected &&
      canTrackInHistory &&
      !historyUnverified &&
      historyVisitCount === 0 &&
      historyLastVisitTime === 0 &&
      activityClickCount === 0 &&
      activityLastOpenedAt === 0

    const dormantDays = Math.max(0, Math.floor((referenceNow - lastActiveAt) / MS_PER_DAY))
    if (dormantDays < effectiveMinAgeDays) {
      continue
    }
    if (neverVisitedOnly && !neverVisited) {
      continue
    }

    const item: DormantBookmarkItem = {
      id: bookmarkId,
      title: String(bookmark.title || '').trim() || bookmarkUrl,
      url: bookmarkUrl,
      domain: extractDomain(bookmarkUrl),
      parentId,
      index: normalizeNonNegativeInt(bookmark.index),
      folderPath,
      dateAdded,
      lastActiveAt,
      dormantDays,
      activitySource,
      neverVisited,
      historyVerification,
      historyUnverified,
      historyVisitCount,
      historyLastVisitTime,
      activityClickCount,
      activityLastOpenedAt,
      tags,
      hasNotes,
      notes
    }

    if (!matchesSearchQuery(item, normalizedQuery)) {
      continue
    }

    items.push(item)
  }

  items.sort((leftItem, rightItem) => compareDormantItems(leftItem, rightItem, sortMode))

  let neverVisitedCount = 0
  let historyUnverifiedCount = 0
  let oldestDormantDays = 0
  for (const item of items) {
    if (item.neverVisited) {
      neverVisitedCount += 1
    }
    if (item.historyUnverified) {
      historyUnverifiedCount += 1
    }
    if (item.dormantDays > oldestDormantDays) {
      oldestDormantDays = item.dormantDays
    }
  }

  return {
    items,
    summary: {
      scannedCount,
      dormantCount: items.length,
      neverVisitedCount,
      historyUnverifiedCount,
      oldestDormantDays,
      archivedFolderExcludedCount
    }
  }
}

function invokeHistorySearch(
  historyApi: DormantHistoryApi,
  query: chrome.history.HistoryQuery
): Promise<chrome.history.HistoryItem[]> {
  if (typeof historyApi.search !== 'function') {
    return Promise.resolve([])
  }
  return new Promise((resolve, reject) => {
    let settled = false
    const finishResolve = (items: chrome.history.HistoryItem[] | undefined) => {
      if (settled) {
        return
      }
      settled = true
      const runtimeError = typeof chrome !== 'undefined' ? chrome.runtime?.lastError : undefined
      if (runtimeError) {
        reject(new Error(runtimeError.message || '读取本地浏览历史失败'))
        return
      }
      resolve(Array.isArray(items) ? items : [])
    }
    const finishReject = (error: unknown) => {
      if (settled) {
        return
      }
      settled = true
      reject(error instanceof Error ? error : new Error('读取本地浏览历史失败'))
    }

    try {
      const maybePromise = historyApi.search!(query, finishResolve)
      if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
        ;(maybePromise as Promise<chrome.history.HistoryItem[]>).then(
          (items) => {
            if (!settled) {
              settled = true
              resolve(Array.isArray(items) ? items : [])
            }
          },
          finishReject
        )
      }
    } catch (error) {
      finishReject(error)
    }
  })
}

function invokeHistoryGetVisits(
  historyApi: DormantHistoryApi,
  details: chrome.history.UrlDetails
): Promise<chrome.history.VisitItem[]> {
  if (typeof historyApi.getVisits !== 'function') {
    return Promise.resolve([])
  }
  return new Promise((resolve, reject) => {
    let settled = false
    const finishResolve = (visits: chrome.history.VisitItem[] | undefined) => {
      if (settled) {
        return
      }
      settled = true
      const runtimeError = typeof chrome !== 'undefined' ? chrome.runtime?.lastError : undefined
      if (runtimeError) {
        reject(new Error(runtimeError.message || '查询页面访问记录失败'))
        return
      }
      resolve(Array.isArray(visits) ? visits : [])
    }
    const finishReject = (error: unknown) => {
      if (settled) {
        return
      }
      settled = true
      reject(error instanceof Error ? error : new Error('查询页面访问记录失败'))
    }

    try {
      const maybePromise = historyApi.getVisits!(details, finishResolve)
      if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
        ;(maybePromise as Promise<chrome.history.VisitItem[]>).then(
          (visits) => {
            if (!settled) {
              settled = true
              resolve(Array.isArray(visits) ? visits : [])
            }
          },
          finishReject
        )
      }
    } catch (error) {
      finishReject(error)
    }
  })
}

function raceWithTimeoutAndAbort<ResultType>(
  operationPromise: Promise<ResultType>,
  fallbackValue: ResultType,
  remainingMs: number,
  signal?: AbortSignal
): Promise<ResultType> {
  if (signal?.aborted || remainingMs <= 0) {
    return Promise.resolve(fallbackValue)
  }

  return new Promise((resolve, reject) => {
    let settled = false
    let timerId: ReturnType<typeof setTimeout> | null = null

    const cleanup = () => {
      if (timerId !== null) {
        clearTimeout(timerId)
        timerId = null
      }
      if (signal) {
        signal.removeEventListener('abort', handleAbort)
      }
    }

    const handleAbort = () => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      resolve(fallbackValue)
    }

    if (signal) {
      signal.addEventListener('abort', handleAbort, { once: true })
    }

    timerId = setTimeout(() => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      resolve(fallbackValue)
    }, remainingMs)

    operationPromise.then(
      (result) => {
        if (settled) {
          return
        }
        settled = true
        cleanup()
        resolve(result)
      },
      (error) => {
        if (settled) {
          return
        }
        settled = true
        cleanup()
        reject(error)
      }
    )
  })
}

function yieldToEventLoop(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    let settled = false
    let timerId: ReturnType<typeof setTimeout> | null = null

    const finish = () => {
      if (settled) {
        return
      }
      settled = true
      if (timerId !== null) {
        clearTimeout(timerId)
        timerId = null
      }
      if (signal) {
        signal.removeEventListener('abort', finish)
      }
      resolve()
    }

    if (signal) {
      signal.addEventListener('abort', finish, { once: true })
    }
    timerId = setTimeout(finish, 0)
  })
}

export async function fetchHistoryStatsForBookmarks(
  urls: readonly DormantHistoryTargetInput[],
  historyApi?: DormantHistoryApi | null,
  options: FetchHistoryStatsOptions = {}
): Promise<FetchHistoryStatsResult> {
  const effectiveHistoryApi =
    historyApi ?? (typeof chrome !== 'undefined' ? (chrome.history as DormantHistoryApi) : null)
  const signal = options.signal
  const statsByUrlKey: Record<string, DormantHistoryStat> = {}
  const unverifiedUrlKeys = new Set<string>()

  interface TargetProbeMetadata {
    originalUrl: string
    hasStructuredCandidate: boolean
    needsProbe: boolean
    oldestKnownActiveAt: number
  }

  const referenceNow = normalizePositiveTimestamp(options.now) || Date.now()
  const hasAgeFilter =
    options.minAgeDays !== undefined &&
    Number.isFinite(Number(options.minAgeDays)) &&
    Math.floor(Number(options.minAgeDays)) > 0
  const effectiveMinAgeDays = hasAgeFilter
    ? Math.max(0, Math.floor(Number(options.minAgeDays)))
    : 0
  const activityByBookmarkId = options.activityByBookmarkId || {}

  const targetMetaByKey = new Map<string, TargetProbeMetadata>()

  const registerTargetInput = (target: DormantHistoryTargetInput) => {
    const rawUrl = typeof target === 'string' ? target : target?.url
    if (!isHttpOrHttpsUrl(rawUrl)) {
      return
    }
    const trimmedUrl = String(rawUrl).trim()
    const normalizedKey = buildDormantHistoryUrlKey(trimmedUrl)
    if (!normalizedKey) {
      return
    }

    const isStructured = typeof target === 'object' && target !== null
    const bookmarkId = isStructured ? String(target.id || '').trim() : ''
    const dateAdded = isStructured ? normalizePositiveTimestamp(target.dateAdded) : 0
    const activityLastOpenedAt = bookmarkId
      ? normalizePositiveTimestamp(activityByBookmarkId[bookmarkId]?.lastOpenedAt)
      : 0
    const knownActiveAt = Math.max(dateAdded, activityLastOpenedAt)

    let qualifiesForProbe = true
    if (hasAgeFilter && knownActiveAt > 0) {
      const dormantDays = Math.max(0, Math.floor((referenceNow - knownActiveAt) / MS_PER_DAY))
      qualifiesForProbe = dormantDays >= effectiveMinAgeDays
    }

    const existing = targetMetaByKey.get(normalizedKey)
    if (!existing) {
      targetMetaByKey.set(normalizedKey, {
        originalUrl: trimmedUrl,
        hasStructuredCandidate: isStructured && knownActiveAt > 0,
        needsProbe: qualifiesForProbe,
        oldestKnownActiveAt: knownActiveAt > 0 ? knownActiveAt : Number.MAX_SAFE_INTEGER
      })
      return
    }

    if (isStructured && knownActiveAt > 0) {
      if (!existing.hasStructuredCandidate) {
        existing.hasStructuredCandidate = true
        existing.needsProbe = qualifiesForProbe
        existing.oldestKnownActiveAt = knownActiveAt
      } else {
        existing.needsProbe = existing.needsProbe || qualifiesForProbe
        existing.oldestKnownActiveAt = Math.min(existing.oldestKnownActiveAt, knownActiveAt)
      }
    }
  }

  for (const target of urls || []) {
    registerTargetInput(target)
  }
  for (const candidate of options.candidates || []) {
    registerTargetInput(candidate)
  }

  if (!effectiveHistoryApi || targetMetaByKey.size === 0) {
    return createFetchHistoryStatsResult(statsByUrlKey, unverifiedUrlKeys)
  }

  if (signal?.aborted) {
    for (const urlKey of targetMetaByKey.keys()) {
      unverifiedUrlKeys.add(urlKey)
    }
    return createFetchHistoryStatsResult(statsByUrlKey, unverifiedUrlKeys)
  }

  const reportProgress = (
    phase: FetchHistoryStatsProgress['phase'],
    probedCount: number,
    totalProbeCandidates: number,
    unverifiedCount: number
  ) => {
    if (typeof options.onProgress !== 'function') {
      return
    }
    try {
      options.onProgress({
        phase,
        probedCount,
        totalProbeCandidates,
        matchedCount: Object.keys(statsByUrlKey).length,
        unverifiedCount
      })
    } catch {
    }
  }

  const maxResults = Math.max(
    1,
    Math.floor(Number(options.maxResults) || DEFAULT_HISTORY_MAX_RESULTS)
  )
  const startTime = Math.max(0, Number(options.startTime) || 0)
  const batchSize = Math.max(1, Math.floor(Number(options.batchSize) || DEFAULT_HISTORY_BATCH_SIZE))
  const maxProbeCount = Math.max(
    0,
    Math.floor(
      options.maxProbeCount !== undefined ? options.maxProbeCount : DEFAULT_HISTORY_MAX_PROBE_COUNT
    )
  )
  const timeoutMs = Math.max(
    100,
    Math.floor(Number(options.timeoutMs) || DEFAULT_HISTORY_TIMEOUT_MS)
  )
  const deadline = Date.now() + timeoutMs

  const mergeStat = (urlKey: string, lastVisitTime: number, visitCount: number) => {
    const cleanTime = normalizePositiveTimestamp(lastVisitTime)
    const cleanCount = normalizeNonNegativeInt(visitCount)
    const effectiveCount = cleanCount > 0 ? cleanCount : cleanTime > 0 ? 1 : 0
    if (cleanTime === 0 && effectiveCount === 0) {
      return
    }
    const existing = statsByUrlKey[urlKey]
    if (existing) {
      statsByUrlKey[urlKey] = {
        lastVisitTime: Math.max(existing.lastVisitTime, cleanTime),
        visitCount: existing.visitCount + effectiveCount
      }
    } else {
      statsByUrlKey[urlKey] = {
        lastVisitTime: cleanTime,
        visitCount: effectiveCount
      }
    }
  }

  let shouldProbeUnmatched = typeof effectiveHistoryApi.search !== 'function'
  let searchTimedOutOrAborted = false
  const verifiedUrlKeys = new Set<string>()

  if (typeof effectiveHistoryApi.search === 'function') {
    reportProgress('search', 0, 0, 0)
    const remainingMs = deadline - Date.now()
    const searchOutcome = await raceWithTimeoutAndAbort<
      chrome.history.HistoryItem[] | typeof RACE_FALLBACK_SENTINEL
    >(
      invokeHistorySearch(effectiveHistoryApi, {
        text: '',
        startTime,
        maxResults
      }),
      RACE_FALLBACK_SENTINEL,
      remainingMs,
      signal
    )

    if (searchOutcome === RACE_FALLBACK_SENTINEL || signal?.aborted) {
      shouldProbeUnmatched = true
      searchTimedOutOrAborted = true
    } else {
      for (const historyItem of searchOutcome) {
        if (!historyItem?.url || !isHttpOrHttpsUrl(historyItem.url)) {
          continue
        }
        const urlKey = buildDormantHistoryUrlKey(historyItem.url)
        if (!urlKey || !targetMetaByKey.has(urlKey)) {
          continue
        }
        mergeStat(
          urlKey,
          Number(historyItem.lastVisitTime) || 0,
          Number(historyItem.visitCount) || 0
        )
        verifiedUrlKeys.add(urlKey)
      }

      if (searchOutcome.length >= maxResults || startTime > 0) {
        shouldProbeUnmatched = true
      } else {
        for (const urlKey of targetMetaByKey.keys()) {
          verifiedUrlKeys.add(urlKey)
        }
      }
    }
  }

  let probedCount = 0
  let totalProbeCandidates = 0
  let fetchFinished = false

  if (
    shouldProbeUnmatched &&
    !searchTimedOutOrAborted &&
    typeof effectiveHistoryApi.getVisits === 'function' &&
    maxProbeCount > 0 &&
    !signal?.aborted
  ) {
    const filteredProbeCandidates: Array<{
      urlKey: string
      originalUrl: string
      oldestKnownActiveAt: number
      originalOrder: number
    }> = []
    let candidateOrder = 0
    for (const [urlKey, meta] of targetMetaByKey.entries()) {
      if (!statsByUrlKey[urlKey] && meta.needsProbe) {
        filteredProbeCandidates.push({
          urlKey,
          originalUrl: meta.originalUrl,
          oldestKnownActiveAt: meta.oldestKnownActiveAt,
          originalOrder: candidateOrder
        })
        candidateOrder += 1
      }
    }

    if (hasAgeFilter) {
      filteredProbeCandidates.sort((leftCandidate, rightCandidate) => {
        const activeDiff = leftCandidate.oldestKnownActiveAt - rightCandidate.oldestKnownActiveAt
        if (activeDiff !== 0) {
          return activeDiff
        }
        return leftCandidate.originalOrder - rightCandidate.originalOrder
      })
    }

    const entriesToProbe = filteredProbeCandidates.slice(0, maxProbeCount)
    totalProbeCandidates = entriesToProbe.length
    reportProgress(
      'probe',
      0,
      totalProbeCandidates,
      Math.max(0, targetMetaByKey.size - verifiedUrlKeys.size)
    )

    let lastYieldAt = Date.now()
    let completedBatches = 0

    for (let batchStart = 0; batchStart < entriesToProbe.length; batchStart += batchSize) {
      const remainingMs = deadline - Date.now()
      if (signal?.aborted || remainingMs <= 0) {
        break
      }

      const batch = entriesToProbe.slice(batchStart, batchStart + batchSize)
      const batchPromise = Promise.all(
        batch.map(async ({ urlKey, originalUrl }) => {
          try {
            const visits = await invokeHistoryGetVisits(effectiveHistoryApi, { url: originalUrl })
            if (fetchFinished) {
              return
            }
            if (visits.length > 0) {
              let latestVisitTime = 0
              for (const visit of visits) {
                const visitTime = normalizePositiveTimestamp(visit?.visitTime)
                if (visitTime > latestVisitTime) {
                  latestVisitTime = visitTime
                }
              }
              mergeStat(urlKey, latestVisitTime, visits.length)
            }
            verifiedUrlKeys.add(urlKey)
            probedCount += 1
          } catch {
            return
          }
        })
      )

      const batchOutcome = await raceWithTimeoutAndAbort<void | typeof RACE_FALLBACK_SENTINEL>(
        batchPromise.then(() => undefined),
        RACE_FALLBACK_SENTINEL,
        remainingMs,
        signal
      )
      if (batchOutcome === RACE_FALLBACK_SENTINEL && signal?.aborted) {
        await Promise.resolve()
        await Promise.resolve()
      }
      reportProgress(
        'probe',
        probedCount,
        totalProbeCandidates,
        Math.max(0, targetMetaByKey.size - verifiedUrlKeys.size)
      )
      if (batchOutcome === RACE_FALLBACK_SENTINEL) {
        break
      }

      completedBatches += 1
      const hasMoreBatches = batchStart + batchSize < entriesToProbe.length
      if (
        hasMoreBatches &&
        !signal?.aborted &&
        deadline - Date.now() > 0 &&
        (Date.now() - lastYieldAt >= DEFAULT_HISTORY_YIELD_SLICE_MS || completedBatches % 4 === 0)
      ) {
        await yieldToEventLoop(signal)
        lastYieldAt = Date.now()
      }
    }
  }

  fetchFinished = true

  if (shouldProbeUnmatched) {
    for (const urlKey of targetMetaByKey.keys()) {
      if (!verifiedUrlKeys.has(urlKey)) {
        unverifiedUrlKeys.add(urlKey)
      }
    }
  }

  reportProgress('done', probedCount, totalProbeCandidates, unverifiedUrlKeys.size)
  return createFetchHistoryStatsResult(statsByUrlKey, unverifiedUrlKeys)
}

async function getDefaultFolderChildren(
  folderId: string
): Promise<chrome.bookmarks.BookmarkTreeNode[]> {
  return new Promise((resolve, reject) => {
    chrome.bookmarks.getChildren(folderId, (children) => {
      const runtimeError = chrome.runtime.lastError
      if (runtimeError) {
        reject(new Error(runtimeError.message))
        return
      }
      resolve(Array.isArray(children) ? children : [])
    })
  })
}

async function removeEmptyFolderIfUnused(
  folderId: string,
  deps: {
    getBookmarkById?: (bookmarkId: string) => Promise<chrome.bookmarks.BookmarkTreeNode | null>
    getChildren?: (folderId: string) => Promise<chrome.bookmarks.BookmarkTreeNode[]>
    removeBookmark?: (bookmarkId: string) => Promise<void>
  }
): Promise<boolean> {
  const normalizedFolderId = String(folderId || '').trim()
  if (!normalizedFolderId) {
    return false
  }
  const getBookmarkByIdFn = deps.getBookmarkById ?? getBookmarkById
  const getChildrenFn = deps.getChildren ?? getDefaultFolderChildren
  const removeBookmarkFn = deps.removeBookmark ?? removeBookmark

  try {
    const folderNode = await getBookmarkByIdFn(normalizedFolderId)
    if (!folderNode || Boolean(folderNode.url)) {
      return false
    }
    const children = await getChildrenFn(normalizedFolderId)
    if (children.length > 0) {
      return false
    }
    await removeBookmarkFn(normalizedFolderId)
    return true
  } catch {
    return false
  }
}

export async function findOrCreateDormantArchiveFolder(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[],
  targetParentId?: string,
  folderTitle: string = DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE,
  deps: FindOrCreateDormantArchiveFolderDeps = {}
): Promise<FindOrCreateDormantArchiveFolderResult> {
  const normalizedTitle =
    String(folderTitle || DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE).trim() ||
    DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE
  const normalizedTitleLower = normalizedTitle.toLowerCase()
  const normalizedRequestedParentId = String(targetParentId || '').trim()

  const topLevelContainers = getTopLevelContainers(tree)
  const containerById = new Map<string, chrome.bookmarks.BookmarkTreeNode>()
  for (const container of topLevelContainers) {
    const containerId = String(container.id || '').trim()
    if (containerId) {
      containerById.set(containerId, container)
    }
  }

  const findDirectChildMatch = async (
    container: chrome.bookmarks.BookmarkTreeNode
  ): Promise<chrome.bookmarks.BookmarkTreeNode | null> => {
    const directChildren = Array.isArray(container.children)
      ? container.children
      : deps.getChildren
        ? await deps.getChildren(String(container.id))
        : []
    for (const childNode of directChildren) {
      if (
        childNode &&
        !childNode.url &&
        String(childNode.title || '').trim().toLowerCase() === normalizedTitleLower
      ) {
        return childNode
      }
    }
    return null
  }

  let targetContainer: chrome.bookmarks.BookmarkTreeNode | undefined

  if (normalizedRequestedParentId) {
    targetContainer = containerById.get(normalizedRequestedParentId)
    if (targetContainer) {
      const existing = await findDirectChildMatch(targetContainer)
      if (existing) {
        return {
          folderId: String(existing.id),
          parentId: String(targetContainer.id),
          title: String(existing.title || '').trim() || normalizedTitle,
          created: false
        }
      }
    }
  } else {
    const preferredOrder: chrome.bookmarks.BookmarkTreeNode[] = []
    const otherBookmarks = containerById.get(OTHER_BOOKMARKS_FOLDER_ID)
    const bookmarksBar = containerById.get(BOOKMARKS_BAR_ID)
    if (otherBookmarks) {
      preferredOrder.push(otherBookmarks)
    }
    if (bookmarksBar) {
      preferredOrder.push(bookmarksBar)
    }
    for (const container of topLevelContainers) {
      if (container !== otherBookmarks && container !== bookmarksBar) {
        preferredOrder.push(container)
      }
    }

    for (const candidateContainer of preferredOrder) {
      const existing = await findDirectChildMatch(candidateContainer)
      if (existing) {
        return {
          folderId: String(existing.id),
          parentId: String(candidateContainer.id),
          title: String(existing.title || '').trim() || normalizedTitle,
          created: false
        }
      }
    }

    targetContainer = preferredOrder[0]
  }

  const resolvedParentId =
    String(targetContainer?.id || '').trim() ||
    containerById.get(OTHER_BOOKMARKS_FOLDER_ID)?.id ||
    containerById.get(BOOKMARKS_BAR_ID)?.id ||
    topLevelContainers[0]?.id ||
    normalizedRequestedParentId

  if (!resolvedParentId) {
    throw new Error('找不到可用的顶级书签目录，无法创建归档文件夹。')
  }

  const createBookmarkFn = deps.createBookmark ?? createBookmark
  const createdFolder = await withSuppressedAutoBookmarkMutations(
    () =>
      createBookmarkFn({
        parentId: resolvedParentId,
        title: normalizedTitle
      }),
    { reason: 'dormant-bookmarks-create-archive-folder' }
  )

  const createdFolderId = String(createdFolder.id)
  return {
    folderId: createdFolderId,
    parentId: resolvedParentId,
    title: String(createdFolder.title || '').trim() || normalizedTitle,
    created: true,
    createdFolderId
  }
}

export async function archiveDormantBookmarks(
  selectedItems: readonly Pick<DormantBookmarkItem, 'id' | 'title' | 'url' | 'parentId' | 'index'>[],
  targetFolderId: string,
  deps: ArchiveDormantBookmarksDeps = {}
): Promise<ArchiveDormantBookmarksResult> {
  const normalizedTargetFolderId = String(targetFolderId || '').trim()
  if (!normalizedTargetFolderId || !Array.isArray(selectedItems) || selectedItems.length === 0) {
    return {
      movedCount: 0,
      skippedAlreadyInTargetCount: 0,
      skippedStaleCount: 0,
      failedCount: 0,
      undoSnapshot: null
    }
  }

  const getBookmarkByIdFn = deps.getBookmarkById ?? getBookmarkById
  const moveBookmarkFn = deps.moveBookmark ?? moveBookmark

  const uniqueItems: Array<
    Pick<DormantBookmarkItem, 'id' | 'title' | 'url' | 'parentId' | 'index'>
  > = []
  const seenIds = new Set<string>()
  for (const item of selectedItems) {
    const bookmarkId = String(item?.id || '').trim()
    if (!bookmarkId || seenIds.has(bookmarkId)) {
      continue
    }
    seenIds.add(bookmarkId)
    uniqueItems.push(item)
  }

  if (uniqueItems.length === 0) {
    return {
      movedCount: 0,
      skippedAlreadyInTargetCount: 0,
      skippedStaleCount: 0,
      failedCount: 0,
      undoSnapshot: null
    }
  }

  return withSuppressedAutoBookmarkMutations(
    async () => {
      let movedCount = 0
      let skippedAlreadyInTargetCount = 0
      let skippedStaleCount = 0
      let failedCount = 0
      const undoEntries: DormantArchiveUndoEntry[] = []

      const verifiedMoves: Array<{
        bookmarkId: string
        title: string
        url: string
        originalParentId: string
        originalIndex: number
      }> = []

      for (const item of uniqueItems) {
        const bookmarkId = String(item.id).trim()
        try {
          const liveBookmark = await getBookmarkByIdFn(bookmarkId)
          if (!liveBookmark || !liveBookmark.url) {
            skippedStaleCount += 1
            continue
          }
          if (item.url && liveBookmark.url !== item.url) {
            skippedStaleCount += 1
            continue
          }
          const liveParentId = String(liveBookmark.parentId ?? '').trim()
          if (liveParentId === normalizedTargetFolderId) {
            skippedAlreadyInTargetCount += 1
            continue
          }
          if (item.parentId && liveParentId && liveParentId !== String(item.parentId).trim()) {
            skippedStaleCount += 1
            continue
          }
          const originalIndex =
            typeof liveBookmark.index === 'number' && Number.isFinite(liveBookmark.index)
              ? Math.floor(liveBookmark.index)
              : normalizeNonNegativeInt(item.index)

          verifiedMoves.push({
            bookmarkId,
            title: String(liveBookmark.title || item.title || '').trim() || liveBookmark.url,
            url: liveBookmark.url,
            originalParentId: liveParentId || String(item.parentId || '').trim(),
            originalIndex
          })
        } catch {
          failedCount += 1
        }
      }

      for (const moveTarget of verifiedMoves) {
        try {
          await moveBookmarkFn(moveTarget.bookmarkId, normalizedTargetFolderId)
          movedCount += 1
          undoEntries.push({
            bookmarkId: moveTarget.bookmarkId,
            title: moveTarget.title,
            url: moveTarget.url,
            originalParentId: moveTarget.originalParentId,
            originalIndex: moveTarget.originalIndex,
            targetFolderId: normalizedTargetFolderId
          })
        } catch {
          failedCount += 1
        }
      }

      if (movedCount === 0 && deps.createdFolderId) {
        await removeEmptyFolderIfUnused(deps.createdFolderId, deps)
      }

      const undoSnapshot: DormantOperationUndoSnapshot | null =
        undoEntries.length > 0
          ? {
              kind: 'archive',
              entries: undoEntries,
              targetFolderId: normalizedTargetFolderId,
              ...(deps.createdFolderId ? { createdFolderId: deps.createdFolderId } : {}),
              summary: `${movedCount} 条沉睡书签的归档移动`
            }
          : null

      return {
        movedCount,
        skippedAlreadyInTargetCount,
        skippedStaleCount,
        failedCount,
        undoSnapshot
      }
    },
    { reason: 'dormant-bookmarks-archive' }
  )
}

export async function trashDormantBookmarks(
  selectedItems: readonly Pick<
    DormantBookmarkItem,
    'id' | 'title' | 'url' | 'parentId' | 'index' | 'folderPath'
  >[],
  deps: TrashDormantBookmarksDeps = {}
): Promise<TrashDormantBookmarksResult> {
  if (!Array.isArray(selectedItems) || selectedItems.length === 0) {
    return {
      deletedIds: [],
      deletedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      readFailedCount: 0,
      recycleIds: [],
      undoSnapshot: null
    }
  }

  const batchInputs: BatchRecycleBookmarkInput[] = []
  const seenIds = new Set<string>()
  for (const item of selectedItems) {
    const bookmarkId = String(item?.id || '').trim()
    const bookmarkUrl = String(item?.url || '').trim()
    if (!bookmarkId || !bookmarkUrl || seenIds.has(bookmarkId)) {
      continue
    }
    seenIds.add(bookmarkId)
    batchInputs.push({
      bookmarkId,
      title: String(item.title || '').trim() || bookmarkUrl,
      url: bookmarkUrl,
      parentId: String(item.parentId || '').trim(),
      index: normalizeNonNegativeInt(item.index),
      path: String(item.folderPath || '').trim()
    })
  }

  if (batchInputs.length === 0) {
    return {
      deletedIds: [],
      deletedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      readFailedCount: 0,
      recycleIds: [],
      undoSnapshot: null
    }
  }

  const deleteBatchFn = deps.deleteBookmarksBatchToRecycle ?? deleteBookmarksBatchToRecycle
  const sourceLabel = String(deps.source || '').trim() || '陈年书签清理'

  return withSuppressedAutoBookmarkMutations(
    async () => {
      const result = await deleteBatchFn(batchInputs, sourceLabel, { requireSelectedParent: true })
      const deletedIds = Array.isArray(result.deletedIds) ? result.deletedIds : []
      const recycleIds = Array.isArray(result.recycleIds) ? result.recycleIds : []
      const failedCount = normalizeNonNegativeInt(result.failedCount)

      const undoSnapshot: DormantOperationUndoSnapshot | null =
        recycleIds.length > 0
          ? {
              kind: 'trash',
              recycleIds,
              ...(result.recycleSyncPending && { recycleSyncPending: true }),
              summary: `${deletedIds.length} 条沉睡书签移入回收站`
            }
          : null

      return {
        deletedIds,
        deletedCount: deletedIds.length,
        failedCount,
        skippedCount: normalizeNonNegativeInt(result.skippedCount),
        readFailedCount: normalizeNonNegativeInt(result.readFailedCount),
        ...(result.recycleSyncPending && { recycleSyncPending: true }),
        recycleIds,
        undoSnapshot
      }
    },
    { reason: 'dormant-bookmarks-trash' }
  )
}

export async function tagDormantBookmarks(
  selectedItems: readonly Pick<DormantBookmarkItem, 'id' | 'title' | 'url' | 'folderPath'>[],
  tagName: string = DEFAULT_DORMANT_REVIEW_TAG,
  deps: TagDormantBookmarksDeps = {}
): Promise<TagDormantBookmarksResult> {
  const normalizedTags = normalizeBookmarkTags(tagName)
  const resolvedTagLabel = normalizedTags.join('、')
  if (normalizedTags.length === 0 || !Array.isArray(selectedItems) || selectedItems.length === 0) {
    return {
      tagName: resolvedTagLabel,
      updatedCount: 0,
      skippedCount: 0,
      truncatedCount: 0,
      undoSnapshot: null
    }
  }

  const targets: BookmarkTagTargetInput[] = []
  const seenIds = new Set<string>()
  for (const item of selectedItems) {
    const bookmarkId = String(item?.id || '').trim()
    const bookmarkUrl = String(item?.url || '').trim()
    if (!bookmarkId || !bookmarkUrl || seenIds.has(bookmarkId)) {
      continue
    }
    seenIds.add(bookmarkId)
    targets.push({
      bookmarkId,
      url: bookmarkUrl,
      title: String(item.title || '').trim() || bookmarkUrl,
      path: String(item.folderPath || '').trim()
    })
  }

  if (targets.length === 0) {
    return {
      tagName: resolvedTagLabel,
      updatedCount: 0,
      skippedCount: 0,
      truncatedCount: 0,
      undoSnapshot: null
    }
  }

  const addTagsFn = deps.addManualTagsToBookmarksDetailed ?? addManualTagsToBookmarksDetailed

  return withSuppressedAutoBookmarkMutations(
    async () => {
      const result = await addTagsFn(targets, normalizedTags, deps.now)
      const updatedCount = result.updatedBookmarkIds.length
      const skippedCount = result.skippedBookmarkIds.length
      const truncatedCount = result.truncatedBookmarkIds.length
      const undoEntries = Array.isArray(result.undoEntries) ? result.undoEntries : []

      const undoSnapshot: DormantOperationUndoSnapshot | null =
        undoEntries.length > 0
          ? {
              kind: 'tag',
              entries: undoEntries,
              tagName: resolvedTagLabel,
              summary: `${updatedCount} 条沉睡书签的「${resolvedTagLabel}」标签`
            }
          : null

      return {
        tagName: resolvedTagLabel,
        updatedCount,
        skippedCount,
        truncatedCount,
        undoSnapshot
      }
    },
    { reason: 'dormant-bookmarks-tag' }
  )
}

export async function undoDormantOperation(
  snapshot: DormantOperationUndoSnapshot | null | undefined,
  deps: UndoDormantOperationDeps = {}
): Promise<UndoDormantOperationResult> {
  if (!snapshot) {
    return {
      kind: 'archive',
      restoredCount: 0,
      skippedCount: 0,
      failedCount: 0,
      removedCreatedFolder: false
    }
  }

  return withSuppressedAutoBookmarkMutations(
    async () => {
      if (snapshot.kind === 'archive') {
        const getBookmarkByIdFn = deps.getBookmarkById ?? getBookmarkById
        const moveBookmarkFn = deps.moveBookmark ?? moveBookmark
        const getChildrenFn = deps.getChildren ?? getDefaultFolderChildren

        const groupedByParent = new Map<
          string,
          Array<{ entry: DormantArchiveUndoEntry; originalOrder: number }>
        >()
        for (let entryIndex = 0; entryIndex < snapshot.entries.length; entryIndex += 1) {
          const entry = snapshot.entries[entryIndex]
          const parentKey = String(entry.originalParentId || '').trim()
          const existingGroup = groupedByParent.get(parentKey)
          if (existingGroup) {
            existingGroup.push({ entry, originalOrder: entryIndex })
          } else {
            groupedByParent.set(parentKey, [{ entry, originalOrder: entryIndex }])
          }
        }

        let restoredCount = 0
        let skippedCount = 0
        let failedCount = 0

        for (const [parentId, groupItems] of groupedByParent.entries()) {
          if (!parentId) {
            skippedCount += groupItems.length
            continue
          }

          const orderedGroup = groupItems.slice().sort((leftItem, rightItem) => {
            const indexDiff = leftItem.entry.originalIndex - rightItem.entry.originalIndex
            if (indexDiff !== 0) {
              return indexDiff
            }
            return leftItem.originalOrder - rightItem.originalOrder
          })

          for (const { entry } of orderedGroup) {
            try {
              const liveBookmark = await getBookmarkByIdFn(entry.bookmarkId)
              if (!liveBookmark) {
                skippedCount += 1
                continue
              }
              if (entry.url && liveBookmark.url !== entry.url) {
                skippedCount += 1
                continue
              }
              const currentParentId = String(liveBookmark.parentId ?? '').trim()
              if (currentParentId === parentId) {
                skippedCount += 1
                continue
              }
              if (entry.targetFolderId && currentParentId !== entry.targetFolderId) {
                skippedCount += 1
                continue
              }

              const currentChildren = await getChildrenFn(parentId)
              const targetIndexRaw = Number.isFinite(entry.originalIndex)
                ? Math.floor(entry.originalIndex)
                : currentChildren.length
              const clampedIndex = Math.max(0, Math.min(currentChildren.length, targetIndexRaw))

              await moveBookmarkFn(entry.bookmarkId, parentId, clampedIndex)
              restoredCount += 1
            } catch {
              failedCount += 1
            }
          }
        }

        const removedCreatedFolder = snapshot.createdFolderId
          ? await removeEmptyFolderIfUnused(snapshot.createdFolderId, deps)
          : false

        return {
          kind: 'archive',
          restoredCount,
          skippedCount,
          failedCount,
          removedCreatedFolder
        }
      }

      if (snapshot.kind === 'trash') {
        if (snapshot.recycleSyncPending) {
          try { await syncDormantRecycle(snapshot.recycleIds) } catch {
            throw new Error('回收站记录尚未同步，未恢复任何书签。存储恢复后可再次撤销。')
          }
        }
        const restoreBatchFn =
          deps.restoreBookmarksBatchFromRecycle ?? restoreBookmarksBatchFromRecycle
        const restoreResult = await restoreBatchFn(snapshot.recycleIds)
        return {
          kind: 'trash',
          restoredCount: normalizeNonNegativeInt(restoreResult.restoredCount),
          skippedCount: normalizeNonNegativeInt(restoreResult.skippedCount),
          failedCount: normalizeNonNegativeInt(restoreResult.failedCount),
          remainingRecycleIds: restoreResult.remainingRecycleIds,
          removedCreatedFolder: false
        }
      }

      const restoreTagsFn = deps.restoreManualTagsSnapshot ?? restoreManualTagsSnapshot
      const canInspectTagIndexBeforeUndo =
        typeof deps.loadBookmarkTagIndex === 'function' ||
        deps.restoreManualTagsSnapshot === undefined

      let beforeIndex: BookmarkTagIndex | null = null
      if (canInspectTagIndexBeforeUndo) {
        const loadIndexFn = deps.loadBookmarkTagIndex ?? (() => loadBookmarkTagIndex())
        try {
          beforeIndex = await loadIndexFn()
        } catch {
          beforeIndex = null
        }
      }

      await restoreTagsFn(snapshot.entries, deps.now)

      if (!beforeIndex) {
        return {
          kind: 'tag',
          restoredCount: snapshot.entries.length,
          skippedCount: 0,
          failedCount: 0,
          removedCreatedFolder: false
        }
      }

      let restoredCount = 0
      let skippedCount = 0
      for (const entry of snapshot.entries) {
        const bookmarkId = String(entry.bookmarkId || '').trim()
        if (!bookmarkId) {
          skippedCount += 1
          continue
        }
        const beforeRecord = beforeIndex.records[bookmarkId]
        if (
          entry.expectedManualUpdatedAt !== undefined &&
          beforeRecord?.manualUpdatedAt !== entry.expectedManualUpdatedAt
        ) {
          skippedCount += 1
        } else {
          restoredCount += 1
        }
      }

      return {
        kind: 'tag',
        restoredCount,
        skippedCount,
        failedCount: 0,
        removedCreatedFolder: false
      }
    },
    { reason: 'dormant-bookmarks-undo' }
  )
}
