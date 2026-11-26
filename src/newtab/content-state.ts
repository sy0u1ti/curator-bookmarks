import type { BookmarkTagIndex, BookmarkTagRecord } from '../shared/bookmark-tags.js'
import type {
  ContentSnapshotIndex,
  ContentSnapshotRecord
} from '../shared/content-snapshots.js'
import type { BookmarkRecord } from '../shared/types.js'
import type { NaturalSearchPlan } from '../popup/natural-search.js'
import { applyBookmarkActivityFrecency, indexBookmarkForSearch, searchBookmarksTopK } from '../popup/search-lookup.js'
import type { BookmarkActivityMetrics } from '../shared/search/frecency.js'
import { extractDomain } from '../shared/text.js'
import { parseSearchQuery, type ParsedSearchQuery } from '../shared/search-query.js'
import { queryUsesStatusSetsFilter, type BookmarkSearchStatusSets } from '../shared/search-status-sets.js'
import { isSearchContentForBookmark } from '../shared/search/content-identity.js'
import type { PopupSearchBookmark } from '../popup/search.js'
import { requiresPinyinTokens } from '../shared/search/pinyin-query.js'
import {
  invalidateSearchAccelerationForBookmarks,
  scheduleSearchAccelerationWarmup
} from '../popup/search.js'
import type { NewtabDigestBookmarkLike } from './newtab-widgets-data.js'
import type {
  NewTabConsolidatedModuleKey,
  NewTabMigratedSubTabHints,
  NewTabModuleSettingKey,
  NewTabWidgetPlacementMap,
  NewTabWidgetSizeMap
} from './module-settings.js'
import type { NewTabWorkspaceSettings } from '../shared/newtab-workspace-settings.js'

export type NewTabContentState =
  | { type: 'loading' }
  | { type: 'error'; message: string }
  | { type: 'missing-folder'; reason: 'none-selected' | 'selected-unavailable' }
  | { type: 'bookmarks' }

export interface ResolveNewTabContentStateInput {
  loading: boolean
  error: string
  selectedFolderCount: number
  visibleFolderCount: number
}

export interface NewTabOnboardingModule {
  id: 'onboarding'
  kind: 'onboarding'
  onOpenFolderSettings: () => void
  onSkip: () => void
  placement: 'utility'
}

export interface NewTabSearchModule {
  id: 'search'
  kind: 'search'
  placement: 'utility'
}

export interface NewTabClockModule {
  id: 'clock'
  kind: 'clock'
  placement: 'utility'
}

export interface NewTabWidgetsDockModule {
  id: 'widgets-dock'
  kind: 'widgets-dock'
  placement: 'utility'
  moduleOrder?: readonly NewTabModuleSettingKey[]
  widgetPlacement?: Partial<NewTabWidgetPlacementMap>
  widgetSize?: Partial<NewTabWidgetSizeMap>
  initialSubTabHints?: NewTabMigratedSubTabHints
  onConsumeInitialTabHint?: (module: NewTabConsolidatedModuleKey) => void
  showClock?: boolean
  showWorldClock?: boolean
  showWeather?: boolean
  showSpaces: boolean
  showNotes: boolean
  showFocus: boolean
  showCountdown?: boolean
  showDigest: boolean
  showRss?: boolean
  showReminders?: boolean
  showQuote?: boolean
  showCalculator?: boolean
  sharedBookmarks?: readonly NewtabDigestBookmarkLike[]
  spaceBookmarks?: readonly NewtabDigestBookmarkLike[]
  digestBookmarks?: readonly NewtabDigestBookmarkLike[]
  openInNewTab?: boolean
  openSpaceInNewTab?: boolean
  openRssInNewTab?: boolean
  openRemindersInNewTab?: boolean
  openDigestInNewTab?: boolean
  workspaceSettings?: NewTabWorkspaceSettings
  onRecordDigestOpen?: (bookmarkId: string) => void
  onBookmarkCreated?: () => void
  onOpenInbox: () => void
}

export interface NewTabBookmarksModule {
  id: 'bookmarks'
  iconVerticalCenter: boolean
  kind: 'bookmarks'
  placement: 'primary'
}

export interface NewTabLoadingModule {
  kind: 'loading'
  id: 'state'
  label: string
  placement: 'primary'
}

export interface NewTabMissingFolderModule extends MissingFolderViewOptions {
  kind: 'missing-folder'
  id: 'state'
  placement: 'primary'
}

export type NewTabPageModule =
  | NewTabBookmarksModule
  | NewTabClockModule
  | NewTabLoadingModule
  | NewTabMissingFolderModule
  | NewTabOnboardingModule
  | NewTabSearchModule
  | NewTabWidgetsDockModule

export interface NewTabPageOptions {
  modules: NewTabPageModule[]
}

export interface NewTabPageView {
  contentState: 'bookmarks' | 'empty'
  hasSearch: boolean
  iconVerticalCenter: string
  modules: NewTabPageModule[]
  primaryCollisionOffsetY: number
  type: 'page'
}

export interface NewTabStateView {
  action?: () => void
  actionLabel?: string
  message: string
  type: 'state'
}

export type NewTabContentView = NewTabPageView | NewTabStateView

export interface NewTabSearchIndexBookmark {
  id: string
  title?: string
  url?: string
  dateAdded?: number
}

export interface NewTabSearchIndexSection {
  title: string
  path: string
  bookmarks: NewTabSearchIndexBookmark[]
}

export interface NewTabSearchIndexSource {
  bookmarks: BookmarkRecord[]
  tagIndex?: BookmarkTagIndex | null
  snapshotIndex?: ContentSnapshotIndex | null
}

export interface NewTabSourceNavigationSection {
  id: string
  title: string
  path: string
  bookmarks: NewTabSearchIndexBookmark[]
}

export interface NewTabSourceNavigationItem {
  id: string
  anchorId: string
  title: string
  path: string
  bookmarkCount: number
}

export interface NewTabSearchIndexEntry {
  id: string
  title: string
  url: string
  folderTitle: string
  folderPath: string
  normalizedTitle: string
  normalizedUrl: string
  normalizedFolderTitle: string
  order: number
  sourceDateAdded?: number
  sourceBookmark?: BookmarkRecord
  sourceTagRecord?: BookmarkTagRecord | null
  sourceSnapshotRecord?: ContentSnapshotRecord | null
}

export interface NewTabPopupSearchSourceEntry {
  entryId: string
  bookmark: BookmarkRecord
  tagRecord: BookmarkTagRecord | null
  snapshotRecord: ContentSnapshotRecord | null
}

export interface NewTabPreparedSearchIndex {
  fullTextEnabled?: boolean
  fullTextReady?: boolean
  fullTextPromise?: Promise<void>
  entries: NewTabSearchIndexEntry[]
  entriesById: Map<string, NewTabSearchIndexEntry>
  popupSearchEntries: NewTabPopupSearchSourceEntry[]
  popupSearchBookmarks?: PopupSearchBookmark[]
  popupSearchPinyinReady?: boolean
  popupSearchPinyinPromise?: Promise<void>
  supportsPopupSearch: boolean
}

export interface SearchBookmarkSuggestion {
  id: string
  title: string
  url: string
  expandedUrl?: string
  folderTitle: string
  folderPath: string
  score: number
  order: number
}

export interface PortalBookmarkActivityRecord {
  bookmarkId: string
  openCount: number
  lastOpenedAt: number
}

export interface PortalBookmarkSourceItem {
  id: string
  title?: string
  url?: string
  dateAdded?: number
}

export interface BookmarkTreeSourceItem extends PortalBookmarkSourceItem {
  children?: BookmarkTreeSourceItem[]
}

export interface MissingFolderViewOptions {
  creatingFolder: boolean
  reason: 'none-selected' | 'selected-unavailable'
  onCreateFolder: () => void
  onOpenFolderSettings: () => void
}

export interface VerticalCenterCollisionOffsetInput {
  utilityBottom: number
  contentTop: number
  minimumGap?: number
}

export interface AdaptiveSearchOffsetBoundsInput {
  currentOffsetY: number
  searchTop: number
  searchBottom: number
  viewportTop: number
  viewportBottom: number
  previousModuleBottom?: number
  primaryContentTop?: number
  minimumGap?: number
  minimumRange?: number
  absoluteMin?: number
  absoluteMax?: number
}

export interface AdaptiveSearchOffsetBounds {
  min: number
  max: number
}

export interface AutoCenteredSearchOffsetInput {
  currentOffsetY: number
  searchTop: number
  searchBottom: number
  viewportTop: number
  viewportBottom: number
  previousModuleBottom?: number
  nextModuleTop?: number
  minimumGap?: number
  minOffsetY?: number
  maxOffsetY?: number
  fallbackOffsetY?: number
}

const DEFAULT_VERTICAL_CENTER_COLLISION_GAP = 12
const DEFAULT_ADAPTIVE_SEARCH_OFFSET_GAP = 12
const DEFAULT_ADAPTIVE_SEARCH_OFFSET_MINIMUM_RANGE = 24
const DEFAULT_ADAPTIVE_SEARCH_OFFSET_MIN = -240
const DEFAULT_ADAPTIVE_SEARCH_OFFSET_MAX = 240

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const numericValue = Number(value)
  if (!Number.isFinite(numericValue)) {
    return fallback
  }
  return Math.max(min, Math.min(max, Math.round(numericValue)))
}

export function getVerticalCenterCollisionOffset({
  utilityBottom,
  contentTop,
  minimumGap = DEFAULT_VERTICAL_CENTER_COLLISION_GAP
}: VerticalCenterCollisionOffsetInput): number {
  const requiredTop = utilityBottom + Math.max(0, minimumGap)
  const offset = Math.ceil(requiredTop - contentTop)
  if (!Number.isFinite(offset)) {
    return 0
  }
  return Math.max(0, offset)
}

export function getAdaptiveSearchOffsetBounds({
  currentOffsetY,
  searchTop,
  searchBottom,
  viewportTop,
  viewportBottom,
  previousModuleBottom,
  primaryContentTop,
  minimumGap = DEFAULT_ADAPTIVE_SEARCH_OFFSET_GAP,
  minimumRange = DEFAULT_ADAPTIVE_SEARCH_OFFSET_MINIMUM_RANGE,
  absoluteMin = DEFAULT_ADAPTIVE_SEARCH_OFFSET_MIN,
  absoluteMax = DEFAULT_ADAPTIVE_SEARCH_OFFSET_MAX
}: AdaptiveSearchOffsetBoundsInput): AdaptiveSearchOffsetBounds {
  const safeGap = Math.max(0, minimumGap)
  const minBound = Math.min(absoluteMin, absoluteMax)
  const maxBound = Math.max(absoluteMin, absoluteMax)
  const currentOffset = Number.isFinite(currentOffsetY) ? currentOffsetY : 0
  const safeViewportTop = Number.isFinite(viewportTop) ? viewportTop : 0
  const safeViewportBottom = Number.isFinite(viewportBottom) ? viewportBottom : safeViewportTop
  const topCandidates = [safeViewportTop + safeGap]

  if (Number.isFinite(previousModuleBottom)) {
    topCandidates.push(Number(previousModuleBottom) + safeGap)
  }

  const bottomCandidates = [safeViewportBottom - safeGap]
  if (Number.isFinite(primaryContentTop)) {
    bottomCandidates.push(Number(primaryContentTop) - safeGap)
  }

  const minimumTop = Math.max(...topCandidates)
  const maximumBottom = Math.min(...bottomCandidates)
  const measuredMin = Math.floor(currentOffset + minimumTop - searchTop)
  const measuredMax = Math.ceil(currentOffset + maximumBottom - searchBottom)

  if (!Number.isFinite(measuredMin) || !Number.isFinite(measuredMax)) {
    const fallback = Math.min(maxBound, Math.max(minBound, currentOffset))
    return { min: fallback, max: fallback }
  }

  const min = Math.min(maxBound, Math.max(minBound, measuredMin))
  const max = Math.min(maxBound, Math.max(minBound, measuredMax))
  if (max < min) {
    const fallback = Math.min(maxBound, Math.max(minBound, currentOffset))
    const halfRange = Math.max(1, Math.ceil(minimumRange / 2))
    return {
      min: Math.max(minBound, fallback - halfRange),
      max: Math.min(maxBound, fallback + halfRange)
    }
  }

  return { min, max }
}

export function getAutoCenteredSearchOffsetY({
  currentOffsetY,
  searchTop,
  searchBottom,
  viewportTop,
  viewportBottom,
  previousModuleBottom,
  nextModuleTop,
  minimumGap = DEFAULT_ADAPTIVE_SEARCH_OFFSET_GAP,
  minOffsetY = DEFAULT_ADAPTIVE_SEARCH_OFFSET_MIN,
  maxOffsetY = DEFAULT_ADAPTIVE_SEARCH_OFFSET_MAX,
  fallbackOffsetY = currentOffsetY
}: AutoCenteredSearchOffsetInput): number {
  const min = Math.min(minOffsetY, maxOffsetY)
  const max = Math.max(minOffsetY, maxOffsetY)
  const fallback = clampNumber(fallbackOffsetY, min, max, 0)
  const safeGap = Math.max(0, minimumGap)
  const safeViewportTop = Number.isFinite(viewportTop) ? viewportTop : 0
  const safeViewportBottom = Number.isFinite(viewportBottom) ? viewportBottom : safeViewportTop
  const topCandidates = [safeViewportTop + safeGap]
  const bottomCandidates = [safeViewportBottom - safeGap]

  if (Number.isFinite(previousModuleBottom)) {
    topCandidates.push(Number(previousModuleBottom) + safeGap)
  }
  if (Number.isFinite(nextModuleTop)) {
    bottomCandidates.push(Number(nextModuleTop) - safeGap)
  }

  const availableTop = Math.max(...topCandidates)
  const availableBottom = Math.min(...bottomCandidates)
  const searchHeight = searchBottom - searchTop

  if (
    !Number.isFinite(currentOffsetY) ||
    !Number.isFinite(searchTop) ||
    !Number.isFinite(searchBottom) ||
    !Number.isFinite(searchHeight) ||
    searchHeight <= 0 ||
    !Number.isFinite(availableTop) ||
    !Number.isFinite(availableBottom) ||
    availableBottom <= availableTop
  ) {
    return fallback
  }

  const centeredTop = availableTop + ((availableBottom - availableTop - searchHeight) / 2)
  const offset = Math.round(currentOffsetY + centeredTop - searchTop)
  return clampNumber(offset, min, max, fallback)
}

export interface BlockCenteredSearchOffsetInput {
  baseSearchTop: number
  blockHeight: number
  availableTop: number
  availableBottom: number
  minOffsetY?: number
  maxOffsetY?: number
}

export function getBlockCenteredSearchOffsetY({
  baseSearchTop,
  blockHeight,
  availableTop,
  availableBottom,
  minOffsetY = DEFAULT_ADAPTIVE_SEARCH_OFFSET_MIN,
  maxOffsetY = DEFAULT_ADAPTIVE_SEARCH_OFFSET_MAX
}: BlockCenteredSearchOffsetInput): number {
  const min = Math.min(minOffsetY, maxOffsetY)
  const max = Math.max(minOffsetY, maxOffsetY)
  if (
    !Number.isFinite(baseSearchTop) ||
    !Number.isFinite(blockHeight) ||
    blockHeight <= 0 ||
    !Number.isFinite(availableTop) ||
    !Number.isFinite(availableBottom)
  ) {
    return clampNumber(0, min, max, 0)
  }
  const availableHeight = availableBottom - availableTop
  if (availableHeight < blockHeight) {
    return clampNumber(0, min, max, 0)
  }
  const centeredTop = availableTop + ((availableHeight - blockHeight) / 2)
  return clampNumber(Math.round(centeredTop - baseSearchTop), min, max, 0)
}

export interface FlowCenteredSearchOffsetInput {
  baseSearchTop: number
  availableTop: number
  baseFreeSpace: number
  minOffsetY?: number
  maxOffsetY?: number
}

export function getFlowCenteredSearchOffsetY({
  baseSearchTop,
  availableTop,
  baseFreeSpace,
  minOffsetY = DEFAULT_ADAPTIVE_SEARCH_OFFSET_MIN,
  maxOffsetY = DEFAULT_ADAPTIVE_SEARCH_OFFSET_MAX
}: FlowCenteredSearchOffsetInput): number {
  const min = Math.min(minOffsetY, maxOffsetY)
  const max = Math.max(minOffsetY, maxOffsetY)
  if (
    !Number.isFinite(baseSearchTop) ||
    !Number.isFinite(availableTop) ||
    !Number.isFinite(baseFreeSpace) ||
    baseFreeSpace <= 0
  ) {
    return clampNumber(0, min, max, 0)
  }
  const topOffsetFromAvailable = baseSearchTop - availableTop
  const solvedOffset = Math.round((baseFreeSpace / 2 - topOffsetFromAvailable) / 1.5)
  const boundedMax = Math.min(max, Math.floor(baseFreeSpace))
  return clampNumber(Math.max(0, solvedOffset), min, Math.max(min, boundedMax), 0)
}

export function resolveNewTabContentState(
  input: ResolveNewTabContentStateInput
): NewTabContentState {
  if (input.loading) {
    return { type: 'loading' }
  }

  if (input.error) {
    return { type: 'error', message: input.error }
  }

  if (!input.visibleFolderCount) {
    return {
      type: 'missing-folder',
      reason: input.selectedFolderCount > 0 ? 'selected-unavailable' : 'none-selected'
    }
  }

  return { type: 'bookmarks' }
}

export interface NewTabSearchSuggestionOptions {
  now?: number
  openTabMatcher?: (url: string) => boolean
  statusSets?: BookmarkSearchStatusSets
  activityRecords?: Readonly<Record<string, BookmarkActivityMetrics>> | null
  naturalSearchPlan?: NaturalSearchPlan | null
}

export function buildNewTabSearchIndex(
  source: NewTabSearchIndexSection[] | NewTabSearchIndexSource
): NewTabSearchIndexEntry[] {
  if (!Array.isArray(source)) {
    return buildNewTabSearchIndexFromBookmarks(source)
  }

  const entries: NewTabSearchIndexEntry[] = []
  let order = 0

  for (const section of source) {
    const folderTitle = section.title || '未命名文件夹'
    const folderPath = section.path || section.title || ''
    const normalizedFolderTitle = normalizeNewTabSearchText(folderTitle)

    for (const bookmark of section.bookmarks) {
      const url = String(bookmark.url || '').trim()
      if (!url) {
        continue
      }

      const title = String(bookmark.title || '').trim() || url
      entries.push({
        id: String(bookmark.id),
        title,
        url,
        folderTitle,
        folderPath,
        normalizedTitle: normalizeNewTabSearchText(title),
        normalizedUrl: normalizeNewTabSearchText(url),
        normalizedFolderTitle,
        order,
        sourceDateAdded: Number(bookmark.dateAdded) || 0
      })
      order += 1
    }
  }

  return entries
}

export function prepareNewTabSearchIndex(index: NewTabSearchIndexEntry[], fullTextEnabled = false): NewTabPreparedSearchIndex {
  const entriesById = new Map<string, NewTabSearchIndexEntry>()
  const popupSearchEntries: NewTabPopupSearchSourceEntry[] = []
  let supportsPopupSearch = true

  for (const entry of index) {
    entriesById.set(entry.id, entry)
    if (!entry.sourceBookmark) {
      supportsPopupSearch = false
      continue
    }
    popupSearchEntries.push({
      entryId: entry.id,
      bookmark: entry.sourceBookmark,
      tagRecord: entry.sourceTagRecord || null,
      snapshotRecord: entry.sourceSnapshotRecord || null
    })
  }

  const prepared: NewTabPreparedSearchIndex = {
    entries: index,
    fullTextEnabled,
    fullTextReady: !fullTextEnabled || !popupSearchEntries.some(({ bookmark, snapshotRecord }) =>
      isSearchContentForBookmark(bookmark, snapshotRecord) && (
        (snapshotRecord?.fullTextStorage === 'local' && Boolean(snapshotRecord.fullText)) ||
        (snapshotRecord?.fullTextStorage === 'idb' && Boolean(snapshotRecord.fullTextRef))
      )
    ),
    entriesById,
    popupSearchEntries,
    supportsPopupSearch
  }
  return prepared
}

// Entries are pure projections of an extracted record and its tag and snapshot
// records, and extraction reuses unchanged records. After a bookmark event only
// changed bookmarks are re-indexed; the rest keep their entry.
const bookmarkSearchEntries = new WeakMap<BookmarkRecord, {
  tagRecord: BookmarkTagRecord | null
  snapshotRecord: ContentSnapshotRecord | null
  entry: NewTabSearchIndexEntry
}>()

function buildNewTabSearchIndexFromBookmarks({
  bookmarks,
  tagIndex = null,
  snapshotIndex = null
}: NewTabSearchIndexSource): NewTabSearchIndexEntry[] {
  const tagRecords = tagIndex?.records || {}
  const snapshotRecords = snapshotIndex?.records || {}
  // Bookmarks share folder paths and domains, and each entry normalizes its
  // title and URL for a field and again for its search text. Normalize every
  // distinct string once per build.
  const normalizedText = new Map<string, string>()
  const normalize = (value: string): string => {
    let normalized = normalizedText.get(value)
    if (normalized === undefined) {
      normalized = normalizeNewTabSearchText(value)
      normalizedText.set(value, normalized)
    }
    return normalized
  }
  const folderTitles = new Map<string, string>()

  return bookmarks
    .map((bookmark, order): NewTabSearchIndexEntry | null => {
      const url = String(bookmark.url || '').trim()
      if (!url) {
        return null
      }

      const tagRecord = tagRecords[bookmark.id] || null
      const snapshotRecord = snapshotRecords[bookmark.id] || null
      const cached = bookmarkSearchEntries.get(bookmark)
      if (cached && cached.tagRecord === tagRecord && cached.snapshotRecord === snapshotRecord) {
        return cached.entry.order === order ? cached.entry : { ...cached.entry, order }
      }

      const title = String(bookmark.title || '').trim() || url
      const folderPath = String(bookmark.path || '').trim()
      let folderTitle = folderTitles.get(folderPath)
      if (folderTitle === undefined) {
        folderTitle = getNewTabSearchFolderTitle(folderPath)
        folderTitles.set(folderPath, folderTitle)
      }
      const entry: NewTabSearchIndexEntry = {
        id: String(bookmark.id),
        title,
        url,
        folderTitle,
        folderPath,
        normalizedTitle: normalize(bookmark.normalizedTitle || title),
        normalizedUrl: normalize(bookmark.normalizedUrl || url),
        normalizedFolderTitle: normalize(folderTitle),
        order,
        sourceDateAdded: Number(bookmark.dateAdded) || 0,
        sourceBookmark: bookmark,
        sourceTagRecord: tagRecord,
        sourceSnapshotRecord: snapshotRecord
      }
      bookmarkSearchEntries.set(bookmark, { tagRecord, snapshotRecord, entry })
      return entry
    })
    .filter((entry): entry is NewTabSearchIndexEntry => Boolean(entry))
}

function getNewTabSearchFolderTitle(path: string): string {
  const parts = String(path || '').split('/').flatMap(part => { const mappedResult = part.trim(); return mappedResult ? [mappedResult] : [] })
  return parts.at(-1) || '未归档路径'
}

export function buildNewTabSourceNavigationItems(
  sections: NewTabSourceNavigationSection[]
): NewTabSourceNavigationItem[] {
  return sections
    .map((section) => {
      const id = String(section.id || '').trim()
      if (!id) {
        return null
      }

      const title = String(section.title || '').trim() || '未命名文件夹'
      return {
        id,
        anchorId: getNewTabSourceAnchorId(id),
        title,
        path: String(section.path || title).trim() || title,
        bookmarkCount: section.bookmarks.filter((bookmark) => String(bookmark.url || '').trim()).length
      }
    })
    .filter((item): item is NewTabSourceNavigationItem => Boolean(item))
}

export function getNewTabSourceAnchorId(sourceId: string): string {
  const normalizedId = String(sourceId || '').trim()
  const safeId = normalizedId
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return `newtab-source-${safeId || 'folder'}`
}

function applyOpenTabMatcherIfNeeded(
  parsed: ReturnType<typeof parseSearchQuery>,
  popupBookmarks: PopupSearchBookmark[],
  openTabMatcher?: (url: string) => boolean
): void {
  if (!parsed.hasFilters.includes('open') && !parsed.excludedHasFilters?.includes('open')) {
    return
  }
  for (const bookmark of popupBookmarks) {
    bookmark.openTab = Boolean(openTabMatcher?.(bookmark.url))
  }
}

function applyStatusSetsIfNeeded(
  parsed: ReturnType<typeof parseSearchQuery>,
  popupBookmarks: PopupSearchBookmark[],
  statusSets?: BookmarkSearchStatusSets
): void {
  if (!statusSets || !queryUsesStatusSetsFilter(parsed)) {
    return
  }
  for (const bookmark of popupBookmarks) {
    bookmark.hasSnapshot = statusSets.snapshotIds.has(bookmark.id)
    bookmark.hasReminder = statusSets.reminderIds.has(bookmark.id)
    bookmark.inReadLater = statusSets.readLaterIds.has(bookmark.id)
    bookmark.isDuplicate = statusSets.duplicateIds.has(bookmark.id)
    bookmark.isBroken = statusSets.brokenIds.has(bookmark.id)
  }
}

function getSearchBookmarkSuggestionsFromIndex(
  query: string,
  index: NewTabSearchIndexEntry[] | NewTabPreparedSearchIndex,
  limit: number,
  options: NewTabSearchSuggestionOptions = {}
): SearchBookmarkSuggestion[] {
  const normalizedQuery = normalizeNewTabSearchText(query)
  if (!normalizedQuery || limit <= 0) {
    return []
  }

  const preparedIndex = Array.isArray(index) ? prepareNewTabSearchIndex(index) : index
  const parsed = parseSearchQuery(query, options.now)
  const popupBookmarks = preparedIndex.popupSearchBookmarks ||= getFallbackPopupSearchBookmarks(preparedIndex.entries)
  applyOpenTabMatcherIfNeeded(parsed, popupBookmarks, options.openTabMatcher)
  applyStatusSetsIfNeeded(parsed, popupBookmarks, options.statusSets)
  applyBookmarkActivityFrecency(popupBookmarks, options.activityRecords, options.now)
  const results = searchBookmarksTopK(parsed, popupBookmarks, limit)
  return results
    .map((result) => getSuggestionFromFallbackPopupResult(preparedIndex, result.id, result.score))
    .filter((suggestion): suggestion is SearchBookmarkSuggestion => Boolean(suggestion))
}

const scheduledPreparedSearchWarmups = new WeakSet<NewTabPreparedSearchIndex>()

export function schedulePreparedNewTabSearchWarmup(index: NewTabPreparedSearchIndex): void {
  if (!index.supportsPopupSearch || !index.popupSearchEntries.length || scheduledPreparedSearchWarmups.has(index)) {
    return
  }
  scheduledPreparedSearchWarmups.add(index)
  const warm = () => {
    scheduledPreparedSearchWarmups.delete(index)
    const bookmarks = getPreparedPopupSearchBookmarks(index, indexBookmarkForSearch)
    scheduleSearchAccelerationWarmup(bookmarks)
    void ensureNewTabSnapshotFullText(index).then(() => {
      return ensurePopupBookmarksHavePinyinIfNeeded('pinyin', index, getPreparedPopupSearchBookmarks(index, indexBookmarkForSearch))
    }).catch(() => {
      // A foreground query retries optional full-text/pinyin preparation.
    })
  }
  const requestIdle = (globalThis as { requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number }).requestIdleCallback
  if (typeof requestIdle === 'function') requestIdle(warm, { timeout: 800 })
  else setTimeout(warm, 0)
}

export async function getPopupSearchBookmarkSuggestionsFromIndex(
  query: string,
  index: NewTabSearchIndexEntry[] | NewTabPreparedSearchIndex,
  limit: number,
  options: NewTabSearchSuggestionOptions = {}
): Promise<SearchBookmarkSuggestion[]> {
  const normalizedQuery = normalizeNewTabSearchText(query)
  if (!normalizedQuery || limit <= 0) {
    return []
  }

  const preparedIndex = Array.isArray(index) ? prepareNewTabSearchIndex(index) : index
  const parsed = parseSearchQuery(query, options.now)
  await ensureNewTabSnapshotFullText(preparedIndex)
  const popupBookmarks = getPreparedPopupSearchBookmarks(preparedIndex, indexBookmarkForSearch)
  applyOpenTabMatcherIfNeeded(parsed, popupBookmarks, options.openTabMatcher)
  applyStatusSetsIfNeeded(parsed, popupBookmarks, options.statusSets)
  applyBookmarkActivityFrecency(popupBookmarks, options.activityRecords, options.now)
  await ensurePopupBookmarksHavePinyinIfNeeded(parsed, preparedIndex, popupBookmarks)

  return searchBookmarksTopK(parsed, popupBookmarks, limit)
    .map((result) => getSuggestionFromPopupResult(preparedIndex, result.id, result.score))
    .filter((suggestion): suggestion is SearchBookmarkSuggestion => Boolean(suggestion))
}

export async function getNaturalSearchBookmarkSuggestionsFromIndex(
  query: string,
  index: NewTabSearchIndexEntry[] | NewTabPreparedSearchIndex,
  limit: number,
  options: NewTabSearchSuggestionOptions = {}
): Promise<SearchBookmarkSuggestion[]> {
  const normalizedQuery = normalizeNewTabSearchText(query)
  if (!normalizedQuery || limit <= 0) {
    return []
  }

  const preparedIndex = Array.isArray(index) ? prepareNewTabSearchIndex(index) : index
  const { buildLocalNaturalSearchPlan, searchNaturalBookmarks } = await import('../popup/natural-search.js')

  const plan = options.naturalSearchPlan || buildLocalNaturalSearchPlan(query, options.now)
  await ensureNewTabSnapshotFullText(preparedIndex)
  const popupBookmarks = getPreparedPopupSearchBookmarks(preparedIndex, indexBookmarkForSearch)
  applyOpenTabMatcherIfNeeded(plan.query, popupBookmarks, options.openTabMatcher)
  applyStatusSetsIfNeeded(plan.query, popupBookmarks, options.statusSets)
  applyBookmarkActivityFrecency(popupBookmarks, options.activityRecords, options.now)
  await ensurePopupBookmarksHavePinyinIfNeeded(plan.query, preparedIndex, popupBookmarks)
  return searchNaturalBookmarks(plan, popupBookmarks, limit)
    .map((result) => getSuggestionFromPopupResult(preparedIndex, result.id, result.score))
    .filter((suggestion): suggestion is SearchBookmarkSuggestion => Boolean(suggestion))
    .slice(0, limit)
}

async function ensureNewTabSnapshotFullText(index: NewTabPreparedSearchIndex): Promise<void> {
  if (!index.fullTextEnabled || index.fullTextReady) return
  if (!index.fullTextPromise) {
    index.fullTextPromise = (async () => {
      const { buildContentSnapshotFullTextMap } = await import('../shared/content-snapshots.js')
      const records = Object.fromEntries(index.popupSearchEntries.flatMap(entry => isSearchContentForBookmark(entry.bookmark, entry.snapshotRecord) ? [[entry.bookmark.id, entry.snapshotRecord!]] : []))
      const text = await buildContentSnapshotFullTextMap({ version: 1, updatedAt: 0, records })
      const bookmarks = getPreparedPopupSearchBookmarks(index, indexBookmarkForSearch)
      for (const bookmark of bookmarks) bookmark.fullText = text.get(bookmark.id) || ''
      index.fullTextReady = true
      invalidateSearchAccelerationForBookmarks(bookmarks)
      scheduleSearchAccelerationWarmup(bookmarks)
    })().catch(error => { index.fullTextPromise = undefined; throw error })
  }
  await index.fullTextPromise
}

// Search entries for an unchanged record, tag and snapshot are carried over to
// the next prepared index, keeping their pinyin tokens and derived search data.
const popupSearchBookmarksByRecord = new WeakMap<BookmarkRecord, {
  tagRecord: BookmarkTagRecord | null
  snapshotRecord: ContentSnapshotRecord | null
  bookmark: PopupSearchBookmark
}>()

function getPreparedPopupSearchBookmarks(
  index: NewTabPreparedSearchIndex,
  indexBookmarkForSearch: typeof import('../popup/search-lookup.js').indexBookmarkForSearch
): PopupSearchBookmark[] {
  if (index.popupSearchBookmarks) {
    return index.popupSearchBookmarks
  }
  if (!index.supportsPopupSearch) {
    index.popupSearchBookmarks = getFallbackPopupSearchBookmarks(index.entries)
    scheduleSearchAccelerationWarmup(index.popupSearchBookmarks)
    return index.popupSearchBookmarks
  }

  index.popupSearchBookmarks = index.popupSearchEntries.map((entry) =>
    index.fullTextEnabled
      ? { ...getPopupSearchBookmark(entry, indexBookmarkForSearch), fullText: '' }
      : getPopupSearchBookmark(entry, indexBookmarkForSearch)
  )
  scheduleSearchAccelerationWarmup(index.popupSearchBookmarks)
  return index.popupSearchBookmarks
}

function getPopupSearchBookmark(
  entry: NewTabPopupSearchSourceEntry,
  indexBookmarkForSearch: typeof import('../popup/search-lookup.js').indexBookmarkForSearch
): PopupSearchBookmark {
  const tagRecord = entry.tagRecord || null
  const snapshotRecord = entry.snapshotRecord || null
  const cached = popupSearchBookmarksByRecord.get(entry.bookmark)
  if (cached && cached.tagRecord === tagRecord && cached.snapshotRecord === snapshotRecord) {
    return cached.bookmark
  }
  const bookmark = indexBookmarkForSearch(entry.bookmark, tagRecord, snapshotRecord, {
    includeFullText: false
  })
  popupSearchBookmarksByRecord.set(entry.bookmark, { tagRecord, snapshotRecord, bookmark })
  return bookmark
}

async function ensurePopupBookmarksHavePinyinIfNeeded(
  query: string | ParsedSearchQuery,
  index: NewTabPreparedSearchIndex,
  popupBookmarks: PopupSearchBookmark[]
): Promise<void> {
  if (index.popupSearchPinyinReady) {
    return
  }
  if (!query) {
    return
  }
  if (!requiresPinyinTokens(query)) {
    return
  }
  if (popupBookmarks.every(bookmark => bookmark.pinyinEnriched)) {
    index.popupSearchPinyinReady = true
    return
  }
  if (!index.popupSearchPinyinPromise) {
    index.popupSearchPinyinPromise = (async () => {
      const { enrichPinyinTokensCooperatively } = await import('../shared/search/pinyin.js')
      invalidateSearchAccelerationForBookmarks(popupBookmarks)
      await enrichPinyinTokensCooperatively(popupBookmarks, {
        onProgress: () => invalidateSearchAccelerationForBookmarks(popupBookmarks)
      })
      scheduleSearchAccelerationWarmup(popupBookmarks)
      if (index.popupSearchBookmarks === popupBookmarks) index.popupSearchPinyinReady = true
    })().finally(() => { index.popupSearchPinyinPromise = undefined })
  }
  await index.popupSearchPinyinPromise
}

function getSuggestionFromPopupResult(
  index: NewTabPreparedSearchIndex,
  resultId: string,
  score: number
): SearchBookmarkSuggestion | null {
  const entry = index.entriesById.get(resultId)
  if (!entry) {
    return null
  }

  return {
    id: entry.id,
    title: entry.title,
    url: entry.url,
    folderTitle: entry.folderTitle,
    folderPath: entry.folderPath,
    score,
    order: entry.order
  }
}

function getSuggestionFromFallbackPopupResult(
  index: NewTabPreparedSearchIndex,
  resultId: string,
  score: number
): SearchBookmarkSuggestion | null {
  const entry = index.entriesById.get(resultId)
  if (!entry) {
    return null
  }

  return {
    id: entry.id,
    title: entry.title,
    url: entry.url,
    folderTitle: entry.folderTitle,
    folderPath: entry.folderPath,
    score,
    order: entry.order
  }
}

function getFallbackPopupSearchBookmarks(entries: NewTabSearchIndexEntry[]): PopupSearchBookmark[] {
  return entries.map((entry) => {
    const url = String(entry.url || '').trim()
    const title = String(entry.title || '').trim() || url
    const folderPath = String(entry.folderPath || '').trim()
    const domain = extractDomain(url)
    const normalizedTitle = normalizeNewTabSearchText(title)
    const normalizedUrl = normalizeNewTabSearchText(url)
    const normalizedFolderPath = normalizeNewTabSearchText(folderPath)

    return {
      id: entry.id,
      title,
      url,
      displayUrl: url,
      normalizedTitle,
      normalizedUrl,
      duplicateKey: normalizedUrl || normalizedTitle || entry.id,
      domain,
      path: folderPath,
      ancestorIds: [],
      parentId: '',
      index: entry.order,
      dateAdded: Number(entry.sourceDateAdded || entry.sourceBookmark?.dateAdded) || 0,
      normalizedPath: normalizedFolderPath,
      tagSummary: '',
      tagContentType: '',
      tagTopics: [],
      tagTags: [],
      tagAliases: [],
      tagPinyinFull: [],
      tagPinyinInitials: [],
      searchText: [
        title,
        url,
        domain,
        entry.folderTitle,
        folderPath
      ].flatMap(value => { const mappedResult = normalizeNewTabSearchText(String(value || '')); return mappedResult ? [mappedResult] : [] })
        .join('\u0000')
    } as PopupSearchBookmark
  })
}

export function collectPortalBookmarkSourceItems(
  rootNode: BookmarkTreeSourceItem | null | undefined
): PortalBookmarkSourceItem[] {
  const bookmarks: PortalBookmarkSourceItem[] = []
  if (!rootNode) {
    return bookmarks
  }

  const walk = (node: BookmarkTreeSourceItem): void => {
    if (String(node.url || '').trim()) {
      bookmarks.push(node)
      return
    }

    for (const child of node.children || []) {
      walk(child)
    }
  }

  walk(rootNode)
  return bookmarks
}

// NFKC leaves ASCII text unchanged, and most URLs and many titles are ASCII.
const NON_ASCII_TEXT_RE = /[^\x00-\x7f]/

export function normalizeNewTabSearchText(value: string): string {
  const text = String(value || '')
  return (NON_ASCII_TEXT_RE.test(text) ? text.normalize('NFKC') : text)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

export function createNewTabPage({ modules }: NewTabPageOptions): NewTabPageView {
  const bookmarkModule = modules.find(
    (module): module is NewTabBookmarksModule => module.kind === 'bookmarks'
  )

  return {
    contentState: bookmarkModule ? 'bookmarks' : 'empty',
    hasSearch: modules.some((module) => module.id === 'search'),
    iconVerticalCenter: bookmarkModule ? String(bookmarkModule.iconVerticalCenter) : 'false',
    modules,
    primaryCollisionOffsetY: 0,
    type: 'page'
  }
}

export function createMissingFolderView({
  creatingFolder,
  reason,
  onCreateFolder,
  onOpenFolderSettings
}: MissingFolderViewOptions): NewTabMissingFolderModule {
  return {
    creatingFolder,
    id: 'state',
    kind: 'missing-folder',
    placement: 'primary',
    reason,
    onCreateFolder,
    onOpenFolderSettings
  }
}

export function createStateView(message: string, actionLabel = '', action?: () => void): NewTabStateView {
  return { action, actionLabel, message, type: 'state' }
}

export function createLoadingStateView(label = '正在加载书签'): NewTabLoadingModule {
  return {
    id: 'state',
    kind: 'loading',
    label,
    placement: 'primary'
  }
}
