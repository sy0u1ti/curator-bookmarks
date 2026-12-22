import type { BookmarkRecord } from '../shared/types.js'
import {
  normalizeSearchTextCompact,
  normalizeText,
  stripCommonUrlPrefix
} from '../shared/text.js'
import { createTopKCollector } from '../shared/search/topk.js'
import {
  MAX_FRECENCY_BOOST,
  compareByFrecency,
  computeBookmarkFrecencyBoost,
  resolveBookmarkFrecencyBoost,
  type BookmarkActivityMetrics
} from '../shared/search/frecency.js'
import { getEffectiveBookmarkTags, type BookmarkTagRecord } from '../shared/bookmark-tags.js'
import { bookmarkHasHighlightClips } from '../shared/search-status-sets.js'
import {
  buildSearchTextQuery,
  matchesParsedSearchQuery,
  matchesSearchSiteFilter,
  parseSearchQuery,
  type ParsedSearchQuery
} from '../shared/search-query.js'
import type { PinyinSearchFields, PinyinTokens } from '../shared/search/pinyin.js'
import { findPinyinMatchIndex } from '../shared/search/pinyin-match.js'
import type { SearchMatchEvidence } from '../shared/search/match-evidence.js'
import { yieldSearchTask } from '../shared/search/scheduler.js'
import { isSearchContentForBookmark } from '../shared/search/content-identity.js'
import { getSearchHighlightTerms, getPinyinEvidenceText } from '../shared/search/highlight.js'
import { canRecoverTitleTerm, chineseTitleFragmentCost, findChineseTitleFragment, findTitleAbbreviation, getApproximateTokenCost, getTitleWords, titleAbbreviationCost } from '../shared/search/fuzzy-title.js'
import {
  buildContentSnapshotSearchText,
  type ContentSnapshotRecord
} from '../shared/content-snapshot-search.js'

export const MAX_POPUP_SEARCH_RESULTS = 20
export const POPUP_SEARCH_ASYNC_THRESHOLD = 1200
const SEARCH_PREFILTER_THRESHOLD = 64
const FIRST_BATCH_MAX_SCAN_WITH_RESULTS = 8000
const INDEXED_TERM_CACHE_LIMIT = 256
const RECOVERED_POSTING_CACHE_BUDGET = 250_000
const MAX_TITLE_DOMAIN_BOOST = 320
const URL_STRUCTURE_PATTERN = /[/?#:@%\\]/
export type BookmarkSearchQuery = string | ParsedSearchQuery

export interface PopupSearchBookmark extends BookmarkRecord {
  normalizedPath: string
  tagSummary: string
  tagNotes: string
  tagContentType: string
  tagTopics: string[]
  tagTags: string[]
  tagAliases: string[]
  tagPinyinFull: string[]
  tagPinyinInitials: string[]
  searchText: string
  fullText?: string
  openTab?: boolean
  hasSnapshot?: boolean
  hasHighlights?: boolean
  hasReminder?: boolean
  inReadLater?: boolean
  isDuplicate?: boolean
  isBroken?: boolean
  openCount?: number
  lastOpenedAt?: number
  frecencyBoost?: number
  pinyinEnriched?: boolean
  pinyinBaseSearchText?: string
  pinyinFields?: PinyinSearchFields
}

export interface PopupSearchResult extends PopupSearchBookmark {
  score: number
  matchReasons: string[]
  matchEvidence?: SearchMatchEvidence[]
}

export interface CooperativeSearchOptions {
  isActive: () => boolean
  yieldWork?: () => Promise<unknown>
}

interface ParsedPopupSearchQuery extends ParsedSearchQuery {
  normalizedQuery: string
  recencyHint: boolean
  hasStructuredFilters: boolean
  compactQuery: string
  compactDomainQuery: string
  domainTerms: Set<string>
  termCompacts: string[]
  literalTermFlags: boolean[]
  domainEvidenceCache: Map<string, DomainQueryEvidence>
  phraseTerms: string[]
  approximateTerms?: string[][]
  approximateDistances?: Map<string, number>[]
  recoveryScoreCeiling?: number
  siteMatchCache: Map<string, boolean>
  excludedSiteMatchCache: Map<string, boolean>
  groups?: Array<{ term: string; variants: ParsedPopupSearchQuery[] }>
  resolvedGroups?: Map<string, ParsedPopupSearchQuery>
}

interface DomainQueryEvidence {
  score: number
  termWeights: number[]
  termBoosts: number[]
  maximumCorroboration: number
}

interface CompactSearchField {
  value: string
  label: string
  weight: number
  titlePinyin?: boolean
  initials?: boolean
  pinyinStarts?: readonly number[] | null
}

// Per-bookmark derived text that only depends on the indexed fields. Scoring
// used to rebuild it for every bookmark on every keystroke; with 10k bookmarks
// that regex work dominated each search pass. Entries are validated against the
// source fields they were built from, so in-place patches (catalog refresh,
// pinyin enrichment) naturally invalidate them.
interface PopupSearchBookmarkDerived {
  normalizedTitle: string
  normalizedUrl: string
  domain: string | undefined
  normalizedPath: string
  tagSummary: string
  tagNotes: string
  tagContentType: string
  tagAliases: string[]
  tagTags: string[]
  tagTopics: string[]
  tagPinyinFull: string[]
  tagPinyinInitials: string[]
  normalizedDomain: string
  compactUrl: string
  compactFields: CompactSearchField[]
  contextScoreCeiling: number
  searchText: string
  compactSearchText: string
  pinyinFields: PinyinSearchFields | undefined
  titlePinyinFields: CompactSearchField[]
  contextPinyinFields: CompactSearchField[]
  approximateTokens: string[] | null
  titleWords: string[]
  titleApproximateTokens: string[]
}

interface CompactBitsetPosting {
  readonly isBitset: true
  readonly words: Uint32Array
  readonly length: number
}

type ArrayPostingList = number[] | Uint16Array | Uint32Array
type PostingList = ArrayPostingList | CompactBitsetPosting

interface SearchAccelerationIndex {
  length: number
  identity: PopupSearchBookmark[]
  gramPostings: Map<number, PostingList>
  shortPostings: Map<number, PostingList>
  termPostingCache: Map<string, PostingList>
  lightTermPostingCache: Map<string, PostingList>
  tokenPostings: Map<string, PostingList>
  tokenGrams: Map<string, string[]>
  tokensByLength: Map<number, string[]>
  fuzzyTermCache: Map<string, Map<string, number>>
  recoveredTermCache: Map<string, RecoveredSearchTerm>
  recoveredPostingCount: number
  bookmarks: PopupSearchBookmark[]
  titlePostings: Map<number, PostingList>
  titlePrefixTop: Map<string, number[]>
  titlePrefixScores: Map<string, number[]>
  titlePinyinPrefixTop: Map<string, number[]>
  titlePinyinPrefixScores: Map<string, number[]>
  titleAltPrefixSet: Set<string>
  exactTitles: Map<string, number | number[]>
  titleTermCache: Map<string, PostingList>
  bodyPostings: Map<number, PostingList>
  bodyCharPostings: Map<number, PostingList>
  bodyTermPostingCache: Map<string, PostingList>
  bodyBookmarkIds: ArrayPostingList
  initialMaxFrecencyBoost: number
}

const EMPTY_STRING_ARRAY: string[] = Object.freeze([]) as unknown as string[]
const CJK_SOURCE_PATTERN = /[㐀-鿿]/
const NON_ASCII_PREFIX_PATTERN = /[^\x00-\x7F]/
const DEDUP_TABLE_MASK = 4095
const bodyDedupStamp = new Int32Array(4096)
const bodyDedupKey = new Float64Array(4096)
let bodyDedupEpoch = 1
const lightDedupStamp = new Int32Array(4096)
const lightDedupKey = new Float64Array(4096)
let lightDedupEpoch = 1
const bodyAsciiCharSeen = new Uint32Array(4)

function isBitsetPosting(list: PostingList): list is CompactBitsetPosting {
  return (list as CompactBitsetPosting).isBitset === true
}

function popcount32(value: number): number {
  let x = value - ((value >>> 1) & 0x55555555)
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333)
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24
}

function forEachPostingId(list: PostingList, visitor: (id: number) => boolean | void): void {
  if (isBitsetPosting(list)) {
    const words = list.words
    for (let wordIndex = 0; wordIndex < words.length; wordIndex += 1) {
      let word = words[wordIndex]
      if (!word) continue
      const base = wordIndex << 5
      while (word !== 0) {
        const lsb = word & -word
        const bit = 31 - Math.clz32(lsb)
        if (visitor(base | bit) === false) return
        word ^= lsb
      }
    }
    return
  }
  for (let i = 0; i < list.length; i += 1) {
    if (visitor(list[i]) === false) return
  }
}

function postingContainsId(list: PostingList, targetId: number): boolean {
  if (isBitsetPosting(list)) {
    const wordIndex = targetId >>> 5
    return wordIndex < list.words.length && ((list.words[wordIndex] & (1 << (targetId & 31))) !== 0)
  }
  let low = 0
  let high = list.length - 1
  while (low <= high) {
    const mid = (low + high) >>> 1
    const value = list[mid]
    if (value === targetId) return true
    if (value < targetId) low = mid + 1
    else high = mid - 1
  }
  return false
}

function packTrigramKey(c0: number, c1: number, c2: number): number {
  if ((c0 | c1 | c2) < 128) return (c0 << 14) | (c1 << 7) | c2
  return c0 * 4294967296 + c1 * 65536 + c2 + 2097152
}

function packShort1Key(c0: number): number {
  return c0
}

function packShort2Key(c0: number, c1: number): number {
  if ((c0 | c1) < 128) return 65536 + ((c0 << 7) | c1)
  return 81920 + c0 * 65536 + c1
}

function packUnified1Key(c0: number): number {
  return c0
}

function packUnified2Key(c0: number, c1: number): number {
  if ((c0 | c1) < 128) return 65536 + ((c0 << 7) | c1)
  return 2179072 + c0 * 65536 + c1
}

function packUnified3Key(c0: number, c1: number, c2: number): number {
  if ((c0 | c1 | c2) < 128) return 81920 + ((c0 << 14) | (c1 << 7) | c2)
  return 4297146368 + c0 * 4294967296 + c1 * 65536 + c2
}

function nextBodyDedupEpoch(): number {
  bodyDedupEpoch += 1
  if (bodyDedupEpoch >= 0x7fffffff) {
    bodyDedupStamp.fill(0)
    bodyDedupEpoch = 1
  }
  return bodyDedupEpoch
}

function nextLightDedupEpoch(): number {
  lightDedupEpoch += 1
  if (lightDedupEpoch >= 0x7fffffff) {
    lightDedupStamp.fill(0)
    lightDedupEpoch = 1
  }
  return lightDedupEpoch
}

interface RecoveredSearchTerm {
  postings: PostingList
  minimumCost: number
}

interface RankedSearchBookmark {
  bookmark: PopupSearchBookmark
  score: number
}

const DERIVED_CACHE_LIMIT = 2048
const TITLE_PREFIX_MAX_LENGTH = 16
const derivedCache = new Map<PopupSearchBookmark, PopupSearchBookmarkDerived>()
const accelerationIndexes = new WeakMap<PopupSearchBookmark[], SearchAccelerationIndex>()
const buildingIndexes = new WeakMap<PopupSearchBookmark[], { index: SearchAccelerationIndex | null; next: number }>()
const compactTermCache = new Map<string, string>()
const COMPACT_TERM_CACHE_LIMIT = 512
const searchPathCollator = new Intl.Collator('zh-Hans-CN')
const EMPTY_PINYIN_FIELDS: PinyinSearchFields = {
  title: { full: [], initials: [], runs: [] }, path: { full: [], initials: [], runs: [] }, metadata: { full: [], initials: [], runs: [] }
}

export function warmSearchAcceleration(bookmarks: PopupSearchBookmark[]): void {
  if (bookmarks.length >= SEARCH_PREFILTER_THRESHOLD) {
    buildingIndexes.delete(bookmarks)
    const index = createSearchAccelerationIndex(bookmarks)
    addBookmarksToSearchAccelerationIndex(index, bookmarks, 0, bookmarks.length)
    finalizeSearchAccelerationIndex(index)
    accelerationIndexes.set(bookmarks, index)
  }
}

export function invalidateSearchAccelerationForBookmarks(
  bookmarks: PopupSearchBookmark[]
): void {
  accelerationIndexes.delete(bookmarks)
  buildingIndexes.delete(bookmarks)
  scheduledAccelerationWarmups.delete(bookmarks)
}

const scheduledAccelerationWarmups = new WeakSet<PopupSearchBookmark[]>()
const ACCELERATION_WARM_CHUNK_SIZE = 32
let accelerationWarmupPausedUntil = 0

export function deferSearchAccelerationWarmup(durationMs = 180): void {
  accelerationWarmupPausedUntil = Math.max(accelerationWarmupPausedUntil, performance.now() + durationMs)
}

function requestSearchIdle(callback: () => void, timeout = 5000): void {
  const requestIdle = (globalThis as { requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number }).requestIdleCallback
  if (typeof requestIdle === 'function') requestIdle(callback, { timeout })
  else setTimeout(callback, 0)
}

export function scheduleSearchAccelerationWarmup(bookmarks: PopupSearchBookmark[]): void {
  if (bookmarks.length < SEARCH_PREFILTER_THRESHOLD || accelerationIndexes.has(bookmarks) || buildingIndexes.has(bookmarks) || scheduledAccelerationWarmups.has(bookmarks)) {
    return
  }
  scheduledAccelerationWarmups.add(bookmarks)
  const state = {
    index: null as SearchAccelerationIndex | null,
    next: 0,
    order: sortBookmarksCooperatively(bookmarks)
  }
  buildingIndexes.set(bookmarks, state)

  const warmChunk = () => {
    if (buildingIndexes.get(bookmarks) !== state) {
      return
    }
    const inputDelay = accelerationWarmupPausedUntil - performance.now()
    if (inputDelay > 0) {
      setTimeout(() => requestSearchIdle(warmChunk), inputDelay + 1)
      return
    }
    const deadline = performance.now() + 4
    while (!state.index) {
      const step = state.order.next()
      if (step.done) state.index = createSearchAccelerationIndex(bookmarks, step.value)
      if (!state.index && performance.now() >= deadline) {
        requestSearchIdle(warmChunk)
        return
      }
    }
    do {
      const end = Math.min(bookmarks.length, state.next + ACCELERATION_WARM_CHUNK_SIZE)
      addBookmarksToSearchAccelerationIndex(state.index, bookmarks, state.next, end)
      state.next = end
    } while (state.next < bookmarks.length && performance.now() < deadline)
    if (state.next < bookmarks.length) {
      requestSearchIdle(warmChunk)
      return
    }
    buildingIndexes.delete(bookmarks)
    scheduledAccelerationWarmups.delete(bookmarks)
    finalizeSearchAccelerationIndex(state.index)
    accelerationIndexes.set(bookmarks, state.index)
  }

  requestSearchIdle(warmChunk)
}

function* sortBookmarksCooperatively(bookmarks: PopupSearchBookmark[]): Generator<void, PopupSearchBookmark[]> {
  let sorted: PopupSearchBookmark[] = []
  const chunk = 256
  for (let start = 0; start < bookmarks.length; start += chunk) {
    sorted.push(...bookmarks.slice(start, start + chunk).sort(compareBookmarkOrder))
    yield
  }
  for (let width = chunk; width < sorted.length; width *= 2) {
    const merged: PopupSearchBookmark[] = []
    for (let start = 0; start < sorted.length; start += width * 2) {
      const middle = Math.min(start + width, sorted.length)
      const end = Math.min(start + width * 2, sorted.length)
      let left = start
      let right = middle
      while (left < middle || right < end) {
        merged.push(right >= end || (left < middle && compareBookmarkOrder(sorted[left], sorted[right]) <= 0)
          ? sorted[left++] : sorted[right++])
        if (merged.length % chunk === 0) yield
      }
    }
    sorted = merged
  }
  return sorted
}

function getCompactTerm(term: string): string {
  const cached = compactTermCache.get(term)
  if (cached !== undefined) {
    return cached
  }
  if (compactTermCache.size >= COMPACT_TERM_CACHE_LIMIT) {
    compactTermCache.clear()
  }
  const compact = normalizeSearchTextCompact(term)
  compactTermCache.set(term, compact)
  return compact
}

function getBookmarkDerived(bookmark: PopupSearchBookmark): PopupSearchBookmarkDerived {
  const cached = derivedCache.get(bookmark)
  if (
    cached &&
    cached.normalizedTitle === bookmark.normalizedTitle &&
    cached.normalizedUrl === bookmark.normalizedUrl &&
    cached.domain === bookmark.domain &&
    cached.normalizedPath === bookmark.normalizedPath &&
    cached.tagSummary === bookmark.tagSummary &&
    cached.tagNotes === bookmark.tagNotes &&
    cached.tagContentType === bookmark.tagContentType &&
    cached.tagAliases === bookmark.tagAliases &&
    cached.tagTags === bookmark.tagTags &&
    cached.tagTopics === bookmark.tagTopics &&
    cached.tagPinyinFull === bookmark.tagPinyinFull &&
    cached.tagPinyinInitials === bookmark.tagPinyinInitials &&
    cached.pinyinFields === bookmark.pinyinFields &&
    cached.searchText === bookmark.searchText
  ) {
    return cached
  }

  const compactFields = buildCompactSearchFields(bookmark)
  const compactSearchText = buildCompactSearchText(compactFields.filter(field => field.pinyinStarts === undefined))
  const titlePinyinFields = compactFields.filter(field => field.titlePinyin)
  let contextScoreCeiling = 0
  for (let index = 3; index < compactFields.length; index++) {
    const field = compactFields[index]
    if (!field.titlePinyin && field.value) contextScoreCeiling = Math.max(contextScoreCeiling, field.weight * 8)
  }
  const titleWords = getTitleWords(bookmark.title)
  const derived: PopupSearchBookmarkDerived = {
    normalizedTitle: bookmark.normalizedTitle,
    normalizedUrl: bookmark.normalizedUrl,
    domain: bookmark.domain,
    normalizedPath: bookmark.normalizedPath,
    tagSummary: bookmark.tagSummary,
    tagNotes: bookmark.tagNotes,
    tagContentType: bookmark.tagContentType,
    tagAliases: bookmark.tagAliases,
    tagTags: bookmark.tagTags,
    tagTopics: bookmark.tagTopics,
    tagPinyinFull: bookmark.tagPinyinFull,
    tagPinyinInitials: bookmark.tagPinyinInitials,
    searchText: bookmark.searchText,
    normalizedDomain: normalizeText(bookmark.domain || ''),
    compactUrl: normalizeSearchTextCompact(bookmark.normalizedUrl),
    compactFields,
    contextScoreCeiling,
    compactSearchText,
    pinyinFields: bookmark.pinyinFields,
    titlePinyinFields,
    contextPinyinFields: compactFields.filter(field => field.pinyinStarts !== undefined && !field.titlePinyin),
    titleWords,
    titleApproximateTokens: [...new Set([
      ...titleWords,
      ...(bookmark.normalizedTitle.match(/[a-z][a-z0-9]{2,}/g) || []),
      ...(bookmark.pinyinFields?.title.full || [])
    ])],
    approximateTokens: null
  }
  if (derivedCache.size >= DERIVED_CACHE_LIMIT) {
    const oldest = derivedCache.keys().next().value
    if (oldest) derivedCache.delete(oldest)
  }
  derivedCache.set(bookmark, derived)
  return derived
}

export function indexBookmarkForSearch(
  bookmark: BookmarkRecord,
  tagRecord: BookmarkTagRecord | null = null,
  snapshotRecord: ContentSnapshotRecord | null = null,
  options: { includeFullText?: boolean } = {}
): PopupSearchBookmark {
  const contentTags = isSearchContentForBookmark(bookmark, tagRecord) ? tagRecord : null
  const manualTags = tagRecord?.manualTags || []
  const rawTagNotes = String(tagRecord?.notes || '')
  const hasHighlights = bookmarkHasHighlightClips(rawTagNotes)
  const tagNotes = normalizeText(rawTagNotes)
  tagRecord = contentTags
  snapshotRecord = isSearchContentForBookmark(bookmark, snapshotRecord) ? snapshotRecord : null
  const normalizedPath = normalizeText(bookmark.path || '')
  const normalizedDomain = normalizeText(bookmark.domain || '')
  const tagSummary = normalizeText(tagRecord?.summary || '')
  const tagContentType = normalizeText(tagRecord?.contentType || snapshotRecord?.contentType || '')
  const tagTopics = normalizeSearchList(tagRecord?.topics)
  const tagTags = normalizeSearchList(contentTags ? getEffectiveBookmarkTags(contentTags) : manualTags)
  const tagAliases = normalizeSearchList(tagRecord?.aliases)
  const snapshotSearchText = buildContentSnapshotSearchText(snapshotRecord)
  let hasPinyinSource = CJK_SOURCE_PATTERN.test(bookmark.title) || CJK_SOURCE_PATTERN.test(bookmark.path)
  if (!hasPinyinSource && tagTopics.length) {
    for (let i = 0; i < tagTopics.length; i += 1) {
      if (CJK_SOURCE_PATTERN.test(tagTopics[i])) { hasPinyinSource = true; break }
    }
  }
  if (!hasPinyinSource && tagTags.length) {
    for (let i = 0; i < tagTags.length; i += 1) {
      if (CJK_SOURCE_PATTERN.test(tagTags[i])) { hasPinyinSource = true; break }
    }
  }
  if (!hasPinyinSource && tagAliases.length) {
    for (let i = 0; i < tagAliases.length; i += 1) {
      if (CJK_SOURCE_PATTERN.test(tagAliases[i])) { hasPinyinSource = true; break }
    }
  }

  let searchText = bookmark.normalizedTitle
  if (bookmark.normalizedUrl) searchText = searchText ? `${searchText}\u0000${bookmark.normalizedUrl}` : bookmark.normalizedUrl
  if (normalizedPath) searchText = searchText ? `${searchText}\u0000${normalizedPath}` : normalizedPath
  if (normalizedDomain) searchText = searchText ? `${searchText}\u0000${normalizedDomain}` : normalizedDomain
  if (tagContentType) searchText = searchText ? `${searchText}\u0000${tagContentType}` : tagContentType
  for (let i = 0; i < tagTopics.length; i += 1) searchText = searchText ? `${searchText}\u0000${tagTopics[i]}` : tagTopics[i]
  for (let i = 0; i < tagTags.length; i += 1) searchText = searchText ? `${searchText}\u0000${tagTags[i]}` : tagTags[i]
  for (let i = 0; i < tagAliases.length; i += 1) searchText = searchText ? `${searchText}\u0000${tagAliases[i]}` : tagAliases[i]
  if (tagSummary) searchText = searchText ? `${searchText}\u0000${tagSummary}` : tagSummary
  if (tagNotes) searchText = searchText ? `${searchText}\u0000${tagNotes}` : tagNotes
  if (snapshotSearchText) searchText = searchText ? `${searchText}\u0000${snapshotSearchText}` : snapshotSearchText

  return {
    ...bookmark,
    normalizedPath,
    tagSummary,
    tagNotes,
    tagContentType,
    tagTopics,
    tagTags,
    tagAliases,
    tagPinyinFull: EMPTY_STRING_ARRAY,
    tagPinyinInitials: EMPTY_STRING_ARRAY,
    pinyinFields: hasPinyinSource ? undefined : EMPTY_PINYIN_FIELDS,
    pinyinBaseSearchText: undefined,
    pinyinEnriched: !hasPinyinSource,
    hasSnapshot: Boolean(snapshotRecord?.snapshotId),
    hasHighlights,
    searchText,
    fullText: options.includeFullText && snapshotRecord?.fullTextStorage === 'local' ? normalizeText(snapshotRecord.fullText) : ''
  }
}

export function searchBookmarks(
  query: BookmarkSearchQuery,
  bookmarks: PopupSearchBookmark[]
): PopupSearchResult[] {
  return searchBookmarksWithLimit(query, bookmarks, MAX_POPUP_SEARCH_RESULTS)
}

export function searchBookmarksTopK(
  query: BookmarkSearchQuery,
  bookmarks: PopupSearchBookmark[],
  limit: number,
  offset = 0
): PopupSearchResult[] {
  const safeLimit = Math.max(0, Math.floor(Number(limit) || 0))
  const safeOffset = Math.max(0, Math.floor(Number(offset) || 0))
  if (!safeLimit) {
    return []
  }

  return searchBookmarksWithLimit(query, bookmarks, safeLimit + safeOffset)
    .slice(safeOffset, safeOffset + safeLimit)
}

export interface PopupSearchFirstBatch {
  results: PopupSearchResult[]
  scanned: number
  complete: boolean
}

export function searchBookmarksFirstBatch(
  query: BookmarkSearchQuery,
  bookmarks: PopupSearchBookmark[],
  limit = MAX_POPUP_SEARCH_RESULTS
): PopupSearchFirstBatch {
  const safeLimit = Math.max(0, Math.floor(Number(limit) || 0))
  const parsedQuery = parsePopupSearchQuery(query)
  if (!safeLimit) {
    return { results: [], scanned: 0, complete: false }
  }

  const indexedCandidates = getIndexedSearchCandidates(bookmarks, parsedQuery, safeLimit)
  if (indexedCandidates) {
    const results = searchRankedCandidates(indexedCandidates, parsedQuery, safeLimit)
    return {
      results,
      scanned: indexedCandidates.length,
      complete: true
    }
  }
  if (!canUseFastFirstBatch(parsedQuery)) {
    return { results: [], scanned: 0, complete: false }
  }

  const topResults = createTopKCollector<PopupSearchResult>(safeLimit, compareSearchResults)
  const terms = getCandidateRequiredTerms(parsedQuery).filter(Boolean)
  let scanned = 0

  for (const bookmark of bookmarks) {
    if (topResults.size >= safeLimit && scanned >= FIRST_BATCH_MAX_SCAN_WITH_RESULTS) break
    scanned += 1
    if (!matchesFastFirstBatchCandidate(bookmark, parsedQuery, terms)) {
      continue
    }

    const score = getQuickSearchScore(bookmark, parsedQuery, terms)
    if (score > 0) {
      topResults.add({
        ...bookmark,
        score,
        matchReasons: []
      })
    }

  }

  const ranked = topResults.sortedValues()
  // A weak URL/path preview can be replaced by a better fuzzy title. Do not
  // let a quick Enter latch onto that provisional bookmark while ranking runs.
  if (shouldRecoverSearch(parsedQuery, ranked)) return { results: [], scanned, complete: false }
  return {
    results: searchRankedCandidates(ranked.map(bookmark => ({ bookmark, score: bookmark.score })), parsedQuery, safeLimit),
    scanned,
    complete: scanned >= bookmarks.length
  }
}

function searchBookmarksWithLimit(
  query: BookmarkSearchQuery,
  bookmarks: PopupSearchBookmark[],
  limit: number
): PopupSearchResult[] {
  const parsedQuery = parsePopupSearchQuery(query)
  const indexedCandidates = getIndexedSearchCandidates(bookmarks, parsedQuery, limit)
  if (indexedCandidates) {
    return searchRankedCandidates(indexedCandidates, parsedQuery, limit)
  }

  return searchCandidatesWithLimit(bookmarks, parsedQuery, limit)
}

function searchCandidatesWithLimit(
  candidates: PopupSearchBookmark[],
  parsedQuery: ParsedPopupSearchQuery,
  limit: number
): PopupSearchResult[] {
  const topResults = createTopKCollector<RankedSearchBookmark>(limit, rankedComparator(parsedQuery))
  const terms = getCandidateRequiredTerms(parsedQuery).filter(Boolean)
  for (const bookmark of candidates) {
    const score = getQuickSearchScore(bookmark, parsedQuery, terms)
    if (score > 0) topResults.add({ bookmark, score })
  }
  if (!shouldRecoverSearch(parsedQuery, topResults.sortedValues())) {
    return searchRankedCandidates(topResults.sortedValues(), parsedQuery, limit)
  }
  // During background index construction, preserve typo recovery without
  // blocking the input on construction of the whole inverted index.
  return scoreFallbackCandidates(candidates, parsedQuery, limit)
}

function scoreFallbackCandidates(
  candidates: PopupSearchBookmark[],
  parsedQuery: ParsedPopupSearchQuery,
  limit: number
): PopupSearchResult[] {
  const tokens = new Set<string>()
  if (getRecoveryTerms(parsedQuery).some(isApproximateLatinTerm)) {
    for (const bookmark of candidates) {
      for (const token of collectApproximateSearchTokens(bookmark)) tokens.add(token)
    }
  }
  prepareScanApproximateTerms(parsedQuery, tokens)
  const terms = getCandidateRequiredTerms(parsedQuery).filter(Boolean)
  const collector = createTopKCollector<RankedSearchBookmark>(limit, rankedComparator(parsedQuery))
  for (const bookmark of candidates) {
    const score = getQuickSearchScore(bookmark, parsedQuery, terms)
    if (score > 0) collector.add({ bookmark, score })
  }
  return searchRankedCandidates(collector.sortedValues(), parsedQuery, limit)
}

function prepareScanApproximateTerms(parsedQuery: ParsedPopupSearchQuery, tokens: Set<string>): void {
  for (const group of parsedQuery.groups || []) {
    for (const variant of group.variants) prepareScanApproximateTerms(variant, tokens)
  }
  parsedQuery.resolvedGroups?.clear()
  parsedQuery.approximateDistances = getCandidateRequiredTerms(parsedQuery).filter(Boolean).map(term => {
    const matches = new Map<string, number>()
    if (!isApproximateLatinTerm(term) || term.length > 48 || parsedQuery.phraseTerms.includes(term)) return matches
    for (const token of tokens) {
      const cost = getApproximateTokenCost(term, token)
      if (cost !== null) matches.set(token, cost)
    }
    return matches
  })
  parsedQuery.approximateTerms = parsedQuery.approximateDistances.map(matches => [...matches.keys()])
}

function shouldRecoverSearch(parsedQuery: ParsedPopupSearchQuery, results: { score: number }[]): boolean {
  if (results[0]?.score >= 1480) return false
  const terms = getCandidateRequiredTerms(parsedQuery).filter(Boolean)
  return terms.length > 0 && terms.length <= 6 && getRecoveryTerms(parsedQuery).some(term =>
    !parsedQuery.phraseTerms.includes(term) && (isApproximateLatinTerm(term) || canRecoverTitleTerm(term))
  )
}

function getRecoveryTerms(parsed: ParsedPopupSearchQuery): string[] {
  return parsed.groups ? parsed.groups.flatMap(group => group.variants.flatMap(variant => variant.textTerms)) : parsed.textTerms
}

function searchRankedCandidates(
  candidates: RankedSearchBookmark[],
  parsedQuery: ParsedPopupSearchQuery,
  limit: number
): PopupSearchResult[] {
  const safeLimit = Math.max(0, Math.floor(Number(limit) || 0))
  if (!safeLimit) {
    return []
  }

  // Every candidate uses the same relevance score. Only visible results need
  // human-readable explanations; building those strings dominated query time.
  const terms = getCandidateRequiredTerms(parsedQuery).filter(Boolean)
  return candidates.slice(0, safeLimit).map(candidate => {
    const reasons: string[] = []
    const matchEvidence: SearchMatchEvidence[] = []
    getQuickSearchScore(candidate.bookmark, parsedQuery, terms, undefined, false, reasons, matchEvidence)
    for (const item of matchEvidence) {
      item.literal = parsedQuery.phraseTerms.includes(item.term)
      item.text = getEvidenceHighlightText(candidate.bookmark, item)
    }
    return {
      ...candidate.bookmark,
      score: candidate.score,
      matchEvidence,
      matchReasons: reasons.length ? prioritizeSearchReasons(reasons, 3) : [`命中：本地索引 ${parsedQuery.normalizedQuery}`]
    }
  })
}

function compareRankedSearchBookmarks(
  left: RankedSearchBookmark,
  right: RankedSearchBookmark
): number {
  if (right.score !== left.score) {
    return right.score - left.score
  }
  return compareBookmarkOrder(left.bookmark, right.bookmark)
}

const bookmarksMaxFrecencyBoost = new WeakMap<PopupSearchBookmark[], { generation: number; maxBoost: number }>()
let frecencyMutationGeneration = 0
let globalMaxFrecencyBoost = 0

export function applyBookmarkActivityFrecency(
  bookmarks: PopupSearchBookmark[],
  records: Readonly<Record<string, BookmarkActivityMetrics>> | null | undefined,
  now = Date.now()
): number {
  let maxBoost = 0
  for (const bookmark of bookmarks) {
    const record = records?.[bookmark.id]
    const openCount = Number(record?.openCount || 0)
    if (Number.isFinite(openCount) && openCount > 0) {
      const lastOpenedAt = Number(record?.lastOpenedAt || 0)
      const boost = computeBookmarkFrecencyBoost({ openCount, lastOpenedAt }, now)
      bookmark.openCount = Math.floor(openCount)
      bookmark.lastOpenedAt = Number.isFinite(lastOpenedAt) && lastOpenedAt > 0 ? lastOpenedAt : undefined
      bookmark.frecencyBoost = boost
      if (boost > maxBoost) maxBoost = boost
    } else {
      bookmark.openCount = undefined
      bookmark.lastOpenedAt = undefined
      bookmark.frecencyBoost = 0
    }
  }
  frecencyMutationGeneration += 1
  if (maxBoost > globalMaxFrecencyBoost) globalMaxFrecencyBoost = maxBoost
  bookmarksMaxFrecencyBoost.set(bookmarks, { generation: frecencyMutationGeneration, maxBoost })
  return maxBoost
}

function getBookmarkFrecencyBoost(bookmark: PopupSearchBookmark): number {
  if (bookmark.frecencyBoost === undefined && !bookmark.openCount) return 0
  return resolveBookmarkFrecencyBoost(bookmark)
}

function getDatasetMaxFrecencyBoost(bookmarks: PopupSearchBookmark[], index: SearchAccelerationIndex): number {
  if (globalMaxFrecencyBoost === 0) {
    return index.initialMaxFrecencyBoost
  }
  const cached = bookmarksMaxFrecencyBoost.get(bookmarks)
  if (cached && cached.generation === frecencyMutationGeneration) {
    return cached.maxBoost
  }
  let maxBoost = 0
  for (const bookmark of bookmarks) {
    const boost = getBookmarkFrecencyBoost(bookmark)
    if (boost > maxBoost) maxBoost = boost
  }
  bookmarksMaxFrecencyBoost.set(bookmarks, { generation: frecencyMutationGeneration, maxBoost })
  return maxBoost
}

function rankedComparator(parsed: ParsedPopupSearchQuery): typeof compareRankedSearchBookmarks {
  if (parsed.sort === 'recent') {
    return (left, right) => Number(right.bookmark.dateAdded || 0) - Number(left.bookmark.dateAdded || 0) || compareRankedSearchBookmarks(left, right)
  }
  if (parsed.sort === 'frequent') {
    return (left, right) => compareByFrecency(left.bookmark, right.bookmark) || compareRankedSearchBookmarks(left, right)
  }
  return compareRankedSearchBookmarks
}

function getEvidenceHighlightText(bookmark: PopupSearchBookmark, evidence: SearchMatchEvidence): string[] {
  const { field, term, literal } = evidence
  if (field === '站点') return getSearchHighlightTerms(bookmark.domain || '', [term], literal)
  if (field.startsWith('文件夹')) return field === '文件夹拼音' || field === '文件夹首字母'
    ? getPinyinEvidenceText(bookmark.pinyinFields?.path, term, field.endsWith('首字母'))
    : getSearchHighlightTerms(bookmark.path, [term], literal)
  if (!field.startsWith('标题')) return []
  const title = bookmark.title
  if (field === '标题拼音' || field === '标题首字母') return getPinyinEvidenceText(bookmark.pinyinFields?.title, term, field.endsWith('首字母'))
  if (field === '标题片段') return getSearchHighlightTerms(title, findChineseTitleFragment(normalizeSearchTextCompact(title), term)?.terms || [])
  if (field === '标题缩写') return getSearchHighlightTerms(title, findTitleAbbreviation(getTitleWords(title), term)?.terms || [])
  if (field === '标题近似') {
    const tokens = getBookmarkDerived(bookmark).titleApproximateTokens
    const matches = tokens.flatMap(token => {
      const cost = getApproximateTokenCost(term, token)
      return cost === null ? [] : [{ token, cost }]
    }).sort((a, b) => a.cost - b.cost)
    const token = matches[0]?.token
    return token ? [...getSearchHighlightTerms(title, [token]), ...getPinyinEvidenceText(bookmark.pinyinFields?.title, token, false)] : []
  }
  return getSearchHighlightTerms(title, [term], literal)
}

export function compareBookmarkSearchResults(left: PopupSearchResult, right: PopupSearchResult, sort: ParsedSearchQuery['sort'] = 'relevance'): number {
  if (sort === 'recent') return Number(right.dateAdded || 0) - Number(left.dateAdded || 0) || compareSearchResults(left, right)
  if (sort === 'frequent') return compareByFrecency(left, right) || compareSearchResults(left, right)
  return compareSearchResults(left, right)
}

export async function searchBookmarksCooperatively(
  query: BookmarkSearchQuery,
  bookmarks: PopupSearchBookmark[],
  options: CooperativeSearchOptions,
  limit = MAX_POPUP_SEARCH_RESULTS
): Promise<PopupSearchResult[]> {
  assertSearchActive(options)
  const parsedQuery = parsePopupSearchQuery(query)
  const indexed = getIndexedSearchCandidates(bookmarks, parsedQuery, limit)
  if (indexed) return searchRankedCandidates(indexed, parsedQuery, limit)
  const collector = createTopKCollector<RankedSearchBookmark>(limit, rankedComparator(parsedQuery))
  const terms = getCandidateRequiredTerms(parsedQuery).filter(Boolean)
  await processSearchChunks(bookmarks, options, bookmark => {
    const score = getQuickSearchScore(bookmark, parsedQuery, terms)
    if (score > 0) collector.add({ bookmark, score })
  })
  if (!shouldRecoverSearch(parsedQuery, collector.sortedValues())) {
    return searchRankedCandidates(collector.sortedValues(), parsedQuery, limit)
  }
  const tokens = new Set<string>()
  if (getRecoveryTerms(parsedQuery).some(isApproximateLatinTerm)) {
    await processSearchChunks(bookmarks, options, bookmark => {
      for (const token of collectApproximateSearchTokens(bookmark)) tokens.add(token)
    })
  }
  prepareScanApproximateTerms(parsedQuery, tokens)
  const recovered = createTopKCollector<RankedSearchBookmark>(limit, rankedComparator(parsedQuery))
  await processSearchChunks(bookmarks, options, bookmark => {
    const score = getQuickSearchScore(bookmark, parsedQuery, terms)
    if (score > 0) recovered.add({ bookmark, score })
  })
  return searchRankedCandidates(recovered.sortedValues(), parsedQuery, limit)
}

async function processSearchChunks<T>(
  items: T[],
  options: CooperativeSearchOptions,
  processItem: (item: T, index: number) => void,
  start = 0
): Promise<void> {
  let deadline = performance.now() + 4
  for (let index = start; index < items.length; index++) {
    assertSearchActive(options)
    processItem(items[index], index)
    if ((index + 1) % 32 === 0 && index + 1 < items.length && performance.now() >= deadline) {
      await yieldSearchWork(options)
      assertSearchActive(options)
      deadline = performance.now() + 4
    }
  }
}

export function getQueryTerms(query: string): string[] {
  return [...new Set(String(query || '').split(/\s+/).filter(Boolean))]
}

export function normalizeQuery(value: unknown): string {
  return normalizeText(stripCommonUrlPrefix(value))
}

function parsePopupSearchQuery(query: BookmarkSearchQuery): ParsedPopupSearchQuery {
  const parsed = typeof query === 'string' ? parseSearchQuery(query) : query
  const excludedTerms = parsed.excludedTerms
  const recencyHint = parsed.recencyHint
  const textTerms = parsed.textTerms
  const tagFilters = parsed.tagFilters ?? []
  const hasFilters = parsed.hasFilters ?? []
  const excludedSiteFilters = parsed.excludedSiteFilters ?? []
  const excludedFolderFilters = parsed.excludedFolderFilters ?? []
  const excludedTagFilters = parsed.excludedTagFilters ?? []
  const excludedHasFilters = parsed.excludedHasFilters ?? []
  const normalizedQuery = buildSearchTextQuery({ ...parsed, textTerms, excludedTerms })
  const hasStructuredFilters = Boolean(
    parsed.siteFilters.length ||
    parsed.urlFilters.length ||
    parsed.folderFilters.length ||
    parsed.typeFilters.length ||
    tagFilters.length ||
    hasFilters.length ||
    excludedTerms.length ||
    excludedSiteFilters.length ||
    excludedFolderFilters.length ||
    excludedTagFilters.length ||
    excludedHasFilters.length ||
    parsed.dateRange || parsed.sort === 'recent' || parsed.sort === 'frequent'
  )
  const compactQuery = normalizeSearchTextCompact(normalizedQuery)
  const output: ParsedPopupSearchQuery = {
    ...parsed,
    tagFilters,
    hasFilters,
    excludedSiteFilters,
    excludedFolderFilters,
    excludedTagFilters,
    excludedHasFilters,
    textTerms,
    excludedTerms,
    normalizedQuery,
    recencyHint,
    hasStructuredFilters,
    compactQuery,
    compactDomainQuery: URL_STRUCTURE_PATTERN.test(normalizedQuery.normalize('NFKC')) ? '' : compactQuery,
    domainTerms: new Set(textTerms.filter(term => !URL_STRUCTURE_PATTERN.test(term.normalize('NFKC')))),
    termCompacts: textTerms.map(getCompactTerm),
    literalTermFlags: textTerms.map(term => parsed.literalTerms.includes(term)),
    domainEvidenceCache: new Map(),
    phraseTerms: parsed.literalTerms,
    siteMatchCache: new Map(),
    excludedSiteMatchCache: new Map(),
    groups: undefined,
    resolvedGroups: undefined
  }
  if (parsed.termGroups?.some(group => group.alternatives.length > 1)) {
    output.groups = parsed.termGroups.map(group => ({
      term: group.term,
      variants: group.alternatives.map(term => parsePopupSearchQuery({
        ...parsed, termGroups: undefined, rawQuery: term,
        textTerms: group.literal ? [term] : term.split(/\s+/).filter(Boolean),
        literalTerms: group.literal ? [term] : [],
        siteFilters: [], urlFilters: [], folderFilters: [], typeFilters: [], tagFilters: [], hasFilters: [], excludedTerms: [],
        excludedSiteFilters: [], excludedFolderFilters: [], excludedTagFilters: [], excludedHasFilters: [],
        dateRange: null, sort: 'relevance', recencyHint: false, chips: []
      }))
    }))
    output.resolvedGroups = new Map()
  }
  return output
}

function canUseFastFirstBatch(parsedQuery: ParsedPopupSearchQuery): boolean {
  if (
    !parsedQuery.normalizedQuery ||
    parsedQuery.hasStructuredFilters ||
    parsedQuery.recencyHint || parsedQuery.groups
  ) {
    return false
  }

  return true
}

function matchesFastFirstBatchCandidate(
  bookmark: PopupSearchBookmark,
  parsedQuery: ParsedPopupSearchQuery,
  terms: string[]
): boolean {
  if (!terms.length || !matchesRequiredPhraseTerms(bookmark, parsedQuery)) {
    return false
  }

  return terms.every((term) => matchesSearchCandidateText(bookmark, term))
}

function getQuickSearchScore(
  bookmark: PopupSearchBookmark,
  parsedQuery: ParsedPopupSearchQuery,
  terms: string[],
  preparedDerived?: PopupSearchBookmarkDerived,
  filtersChecked = false,
  reasons?: string[],
  matchEvidence?: SearchMatchEvidence[]
): number {
  if ((!filtersChecked && !matchesSearchCandidateFilters(bookmark, parsedQuery)) || !matchesRequiredPhraseTerms(bookmark, parsedQuery)) return 0
  if (parsedQuery.groups) return getGroupedSearchScore(bookmark, parsedQuery, preparedDerived, reasons, matchEvidence)
  const query = parsedQuery.normalizedQuery
  const derived = preparedDerived || getBookmarkDerived(bookmark)
  if (reasons) {
    matchesStructuredFilters(bookmark, parsedQuery, reasons)
    if (parsedQuery.sort === 'recent') addReason(reasons, '排序：最近添加优先')
    else if (parsedQuery.sort === 'frequent') addReason(reasons, '排序：常用优先')
    else if (parsedQuery.recencyHint) addReason(reasons, '排序：相关性，偏向最近')
  }
  const frecencyBoost = getBookmarkFrecencyBoost(bookmark)
  if (!query) {
    return parsedQuery.hasStructuredFilters || parsedQuery.recencyHint
      ? 1 + (parsedQuery.recencyHint ? getBookmarkRecencyBoost(bookmark) : 0) + frecencyBoost
      : 0
  }

  let termScore = 0
  let typoCount = 0
  let recoveryCost = 0
  let corroboration = 0
  let allTitleTerms = true
  let allIdentityTerms = true
  const domainEvidence = getDomainQueryEvidence(derived, parsedQuery, terms)
  for (let termIndex = 0; termIndex < terms.length; termIndex++) {
    const term = terms[termIndex]
    const compact = parsedQuery.termCompacts[termIndex]
    const literal = parsedQuery.literalTermFlags[termIndex]
    const titleMatch = bookmark.normalizedTitle.includes(term)
    const compactTitleMatch = Boolean(!titleMatch && !literal && compact && derived.compactFields[0].value.includes(compact))
    const titlePinyinMatch = Boolean(!titleMatch && !compactTitleMatch && !literal && compact &&
      derived.titlePinyinFields.some(field => findPinyinMatchIndex(field.value, compact, field.pinyinStarts!) >= 0))
    const directTitleMatch = titleMatch || compactTitleMatch || titlePinyinMatch
    const domainWeight = domainEvidence.termWeights[termIndex]
    const checkUrl = !domainWeight && (!directTitleMatch || Boolean(reasons))
    const urlMatch = checkUrl && bookmark.normalizedUrl.includes(term)
    const compactUrlMatch = Boolean(checkUrl && !urlMatch && !literal && compact && derived.compactUrl.includes(compact))
    let weight = 0
    if (titleMatch) weight = 320
    else if (compactTitleMatch || titlePinyinMatch) weight = 280
    else if (domainWeight) weight = domainWeight
    else if (urlMatch) weight = 180
    else if (compactUrlMatch) weight = 160
    else if (!literal && compact && (derived.compactSearchText.includes(compact) ||
      derived.contextPinyinFields.some(field => findPinyinMatchIndex(field.value, compact, field.pinyinStarts!) >= 0))) weight = 120
    else if (hasBookmarkLiteralTerm(bookmark, term)) weight = 40
    let titleTerm = weight >= 280
    let recoveredLabel = ''
    if (weight < 280 && parsedQuery.approximateTerms && !literal) {
      const recovery = recoverSearchTerm(bookmark, derived, parsedQuery, term, termIndex)
      if (recovery && (!weight || recovery.title)) {
        weight = recovery.title ? 280 : 40
        titleTerm = recovery.title
        typoCount++
        recoveryCost += recovery.cost
        recoveredLabel = recovery.label
      }
    }
    if (!weight) return 0
    allTitleTerms &&= titleTerm
    allIdentityTerms &&= titleTerm || domainWeight > 0
    termScore += weight
    if (titleTerm && !recoveredLabel) {
      corroboration += domainEvidence.termBoosts[termIndex]
    }
    if (reasons) {
      if (recoveredLabel) addFieldMatchReason(reasons, recoveredLabel, term, matchEvidence)
      else if (titleMatch || compactTitleMatch) addFieldMatchReason(reasons, '标题', term, matchEvidence)
      else if (titlePinyinMatch) {
        const field = getBestTitlePinyinField(derived, compact)
        if (field) addFieldMatchReason(reasons, field.label, term, matchEvidence)
      }
      if (domainWeight) addFieldMatchReason(reasons, '站点', term, matchEvidence)
      else if (urlMatch || compactUrlMatch) addFieldMatchReason(reasons, '网址', term, matchEvidence)
      if (!titleTerm && !domainWeight && !urlMatch && !compactUrlMatch && !recoveredLabel) {
        addFieldMatchReason(reasons, getContextMatchLabel(bookmark, derived, term, literal ? '' : compact), term, matchEvidence)
      }
    }
  }
  if (reasons && terms.length > 1) addReason(reasons, buildQueryCoverageReason(terms))
  if (typoCount) {
    return Math.max(1, (allTitleTerms ? 1320 : 500) - recoveryCost * 40 +
      (parsedQuery.recencyHint ? getBookmarkRecencyBoost(bookmark) : 0) + frecencyBoost)
  }

  // Keep match-quality tiers, then add bounded independent title/host evidence.
  // The hostname inside a URL and repeated tags must never count as new fields.
  const compactQuery = parsedQuery.phraseTerms.length ? '' : parsedQuery.compactQuery
  let score = Math.max(
    getTitleTextScore(bookmark.normalizedTitle, derived.compactFields[0].value, query, compactQuery),
    domainEvidence.score
  )
  for (let fieldIndex = 3; fieldIndex < derived.compactFields.length; fieldIndex++) {
    const field = derived.compactFields[fieldIndex]
    const ceiling = field.titlePinyin ? (field.initials ? 2400 : 3600) : field.weight * 8
    if (score >= ceiling) continue
    score = Math.max(score, field.titlePinyin
      ? getTitlePinyinFieldScore(field, compactQuery)
      : compactFieldScore(field, compactQuery, field.weight * 8, field.weight * 5, field.weight * 3))
  }
  if (score < 1000) score = Math.max(score, relevanceFieldScore(bookmark.normalizedUrl, query, 1000, 800, 600))
  if (score < 900) score = Math.max(score, relevanceFieldScore(derived.compactUrl, compactQuery, 900, 700, 500))
  score += termScore / Math.max(1, terms.length)
  if (terms.length > 1) {
    if (allTitleTerms) score = Math.max(score, 1600 + termScore / terms.length)
    else if (allIdentityTerms) score = Math.max(score, 1500 + termScore / terms.length)
    score += scoreOrderedTermProximity(bookmark.normalizedTitle, terms)
  }
  score += corroboration / Math.max(1, terms.length)
  if (parsedQuery.recencyHint) score += getBookmarkRecencyBoost(bookmark)
  score += frecencyBoost
  return Math.max(1, score)
}

function getGroupedSearchScore(
  bookmark: PopupSearchBookmark, parsed: ParsedPopupSearchQuery, prepared?: PopupSearchBookmarkDerived,
  reasons?: string[], evidence?: SearchMatchEvidence[]
): number {
  const derived = prepared || getBookmarkDerived(bookmark)
  const selected: ParsedPopupSearchQuery[] = []
  let changes = 0
  for (const group of parsed.groups!) {
    let best: ParsedPopupSearchQuery | undefined
    let bestScore = 0
    for (const variant of group.variants) {
      const score = getQuickSearchScore(bookmark, variant, variant.textTerms, derived, true)
      if (score > bestScore) { best = variant; bestScore = score }
    }
    if (!best) return 0
    selected.push(best)
    if (best.normalizedQuery !== group.term) changes++
  }
  const key = selected.map(variant => variant.normalizedQuery).join('\u0000')
  let resolved = parsed.resolvedGroups!.get(key)
  if (!resolved) {
    resolved = parsePopupSearchQuery({ ...parsed, termGroups: undefined, textTerms: selected.flatMap(variant => variant.textTerms) })
    if (parsed.approximateTerms) {
      resolved.approximateDistances = selected.flatMap(variant => variant.approximateDistances || variant.textTerms.map(() => new Map<string, number>()))
      resolved.approximateTerms = resolved.approximateDistances.map(variants => [...variants.keys()])
    }
    if (parsed.resolvedGroups!.size < 256) parsed.resolvedGroups!.set(key, resolved)
  }
  // Every original concept is covered before computing a single complete-intent
  // score. A broad one-word expansion never contributes an exact-title bonus alone.
  const score = getQuickSearchScore(bookmark, resolved, resolved.textTerms, derived, true, reasons, evidence)
  return score > 0 ? Math.max(1, score - changes * 80 / Math.max(1, selected.length)) : 0
}

function getDomainQueryEvidence(
  derived: PopupSearchBookmarkDerived, parsedQuery: ParsedPopupSearchQuery, terms: string[]
): DomainQueryEvidence {
  const cached = parsedQuery.domainEvidenceCache.get(derived.normalizedDomain)
  if (cached) return cached
  const domain = derived.normalizedDomain
  const compactDomain = derived.compactFields[2].value
  const termWeights: number[] = []
  const termBoosts: number[] = []
  for (let index = 0; index < terms.length; index++) {
    const term = terms[index]
    const compact = !parsedQuery.literalTermFlags[index] && parsedQuery.domainTerms.has(term)
      ? parsedQuery.termCompacts[index] : ''
    const weight = domain.includes(term) ? 220 : compact && compactDomain.includes(compact) ? 200 : 0
    termWeights.push(weight)
    termBoosts.push(weight ? getDomainCorroborationScore(derived, term, compact) : 0)
  }
  // Many bookmarks share a host. Cache only query-local host evidence, not
  // result scores, so titles, filters, exclusions and live updates stay independent.
  const evidence = {
    score: Math.max(
      relevanceFieldScore(domain, parsedQuery.normalizedQuery, 1500, 1150, 900),
      relevanceFieldScore(compactDomain, parsedQuery.phraseTerms.length ? '' : parsedQuery.compactDomainQuery, 1300, 1000, 700)
    ),
    termWeights,
    termBoosts,
    maximumCorroboration: termBoosts.reduce((sum, score) => sum + score, 0) / Math.max(1, terms.length)
  }
  parsedQuery.domainEvidenceCache.set(domain, evidence)
  return evidence
}

function getDomainCorroborationScoreRaw(domain: string, compactDomain: string, term: string, compact: string): number {
  if (!domain) return 0
  let index = domain.indexOf(term)
  if (index < 0 && compact && compact !== term) {
    const compatibleTerm = normalizeText(term.normalize('NFKC'))
    if (compatibleTerm !== term) {
      term = compatibleTerm
      index = domain.indexOf(term)
    }
  }
  if (index < 0) return compact && compactDomain.includes(compact) ? 160 : 0
  let best = 0
  while (index >= 0) {
    const startsLabel = index === 0 || /[.-]/.test(domain[index - 1])
    const end = index + term.length
    const endsLabel = end === domain.length || /[.-]/.test(domain[end])
    const score = startsLabel ? (endsLabel ? MAX_TITLE_DOMAIN_BOOST : 280) : 140
    best = Math.max(best, score)
    if (best === MAX_TITLE_DOMAIN_BOOST) break
    index = domain.indexOf(term, index + 1)
  }
  return best
}

function getDomainCorroborationScore(derived: PopupSearchBookmarkDerived, term: string, compact: string): number {
  return getDomainCorroborationScoreRaw(derived.normalizedDomain, derived.compactFields[2].value, term, compact)
}

function addFieldMatchReason(reasons: string[], label: string, term: string, evidence?: SearchMatchEvidence[]): void {
  // Human-readable reasons are capped/deduplicated. The UI needs every term's
  // actual field so it never reconstructs evidence from a shortened label.
  evidence?.push({ field: label, term })
  const prefix = `命中：${label} `
  if (!reasons.some(reason => reason.startsWith(prefix))) addReason(reasons, `${prefix}${term}`)
}

function getContextMatchLabel(
  bookmark: PopupSearchBookmark, derived: PopupSearchBookmarkDerived, term: string, compact: string
): string {
  let best: CompactSearchField | undefined
  let bestScore = 0
  if (compact) {
    for (const field of derived.compactFields.slice(3)) {
      if (field.titlePinyin) continue
      const score = compactFieldScore(field, compact, field.weight * 8, field.weight * 5, field.weight * 3)
      if (score > bestScore) {
        best = field
        bestScore = score
      }
    }
  }
  if (best) return best.label.replace(/^紧凑/, '')
  if (bookmark.tagAliases.some(value => value.includes(term))) return '别名'
  if (bookmark.tagTags.some(value => value.includes(term))) return '标签'
  if (bookmark.tagTopics.some(value => value.includes(term))) return '主题'
  if (bookmark.normalizedPath.includes(term)) return '文件夹'
  if (bookmark.tagNotes.includes(term)) return '备注'
  if (bookmark.tagSummary.includes(term)) return '摘要'
  if (bookmark.tagContentType.includes(term)) return '类型'
  return '网页内容'
}

function recoverSearchTerm(
  bookmark: PopupSearchBookmark,
  derived: PopupSearchBookmarkDerived,
  parsedQuery: ParsedPopupSearchQuery,
  term: string,
  termIndex: number
): { cost: number; title: boolean; label: string } | null {
  const variants = parsedQuery.approximateDistances?.[termIndex]
  let titleCost = Infinity
  for (const token of derived.titleApproximateTokens) {
    titleCost = Math.min(titleCost, variants?.get(token) ?? Infinity)
  }
  if (Number.isFinite(titleCost)) return { cost: titleCost, title: true, label: '标题近似' }
  const fragmentCost = chineseTitleFragmentCost(derived.compactFields[0].value, term)
  if (fragmentCost !== null) return { cost: fragmentCost, title: true, label: '标题片段' }
  const abbreviationCost = titleAbbreviationCost(derived.titleWords, term)
  if (abbreviationCost !== null) return { cost: abbreviationCost, title: true, label: '标题缩写' }
  let contextCost = Infinity
  if (variants?.size) {
    for (const token of collectApproximateSearchTokens(bookmark)) {
      contextCost = Math.min(contextCost, variants.get(token) ?? Infinity)
    }
  }
  return Number.isFinite(contextCost) ? { cost: contextCost, title: false, label: '近似' } : null
}

function relevanceFieldScore(value: string, query: string, exact: number, prefix: number, substring: number): number {
  if (!value || !query) return 0
  if (value === query) return exact
  if (value.startsWith(query)) return prefix + getBoundaryMatchBonus(value, 0, query.length, 40)
  let index = value.indexOf(query)
  let best = 0
  while (index >= 0) {
    best = Math.max(best, substring + getBoundaryMatchBonus(value, index, query.length, 40) - Math.min(index, 100))
    index = value.indexOf(query, index + 1)
  }
  return best
}

function getTitleTextScore(title: string, compactTitle: string, query: string, compactQuery: string): number {
  const literalScore = relevanceFieldScore(title, query, 5000, 2600, 1600)
  if (!compactQuery || literalScore >= 3600) return literalScore
  if (!literalScore) return relevanceFieldScore(compactTitle, compactQuery, 3600, 2200, 1300)
  if (compactTitle === compactQuery) return Math.max(literalScore, 3600)
  // A compact infix cannot beat any literal title hit. Only an exact or
  // compact-prefix match can improve it; avoid scanning the same title twice.
  if (literalScore >= 2240 || !compactTitle.startsWith(compactQuery)) return literalScore
  return Math.max(literalScore, 2200 + getBoundaryMatchBonus(compactTitle, 0, compactQuery.length, 40))
}

function getTitlePinyinFieldScore(field: CompactSearchField, query: string): number {
  // Short initials can coincide with ordinary words (e.g. "any"). Keep them
  // discoverable without letting an accidental acronym outrank a literal prefix.
  return field.initials
    ? compactFieldScore(field, query, 2400, 2000, 1300)
    : compactFieldScore(field, query, 3600, 2200, 1300)
}

function compactFieldScore(field: CompactSearchField, query: string, exact: number, prefix: number, substring: number): number {
  if (field.pinyinStarts === undefined) return relevanceFieldScore(field.value, query, exact, prefix, substring)
  let index = findPinyinMatchIndex(field.value, query, field.pinyinStarts)
  if (index < 0) return 0
  if (field.value === query) return exact
  if (index === 0) return prefix + getBoundaryMatchBonus(field.value, 0, query.length, 40)
  let best = 0
  while (index >= 0) {
    best = Math.max(best, substring + getBoundaryMatchBonus(field.value, index, query.length, 40) - Math.min(index, 100))
    index = findPinyinMatchIndex(field.value, query, field.pinyinStarts, index + 1)
  }
  return best
}

function getBestTitlePinyinField(derived: PopupSearchBookmarkDerived, query: string): CompactSearchField | undefined {
  let best: CompactSearchField | undefined
  let bestScore = 0
  for (const field of derived.titlePinyinFields) {
    const score = getTitlePinyinFieldScore(field, query)
    if (score > bestScore) {
      best = field
      bestScore = score
    }
  }
  return best
}

function getTitlePinyinScore(derived: PopupSearchBookmarkDerived, query: string): number {
  let score = 0
  for (const field of derived.titlePinyinFields) {
    score = Math.max(score, getTitlePinyinFieldScore(field, query))
  }
  return score
}

function rankIndexedCandidates(
  bookmarks: PopupSearchBookmark[],
  candidateIndexes: PostingList,
  parsedQuery: ParsedPopupSearchQuery,
  terms: string[],
  limit: number,
  options?: {
    nonExactScoreCeiling?: number
    precheckedIds?: ReadonlySet<number>
    excludedPostings?: PostingList[]
    hasAltPrefix?: boolean
  }
): RankedSearchBookmark[] {
  const collector = createTopKCollector<RankedSearchBookmark>(limit, rankedComparator(parsedQuery))
  const hasExcludedTerms = parsedQuery.excludedTerms.length > 0
  const excludedPostings = options?.excludedPostings
  const isCustomSort = parsedQuery.sort === 'recent' || parsedQuery.sort === 'frequent'
  const canUseUpperBound = Boolean(
    parsedQuery.normalizedQuery && !parsedQuery.approximateTerms && !parsedQuery.groups && !isCustomSort
  )
  const nonExactCeiling = options?.nonExactScoreCeiling
  const precheckedIds = options?.precheckedIds

  const passesExcluded = (bookmark: PopupSearchBookmark, bookmarkIndex: number): boolean => {
    if (!hasExcludedTerms) return true
    if (excludedPostings) {
      for (let i = 0; i < excludedPostings.length; i += 1) {
        if (postingContainsId(excludedPostings[i], bookmarkIndex) &&
          hasBookmarkLiteralTerm(bookmark, parsedQuery.excludedTerms[i])) {
          return false
        }
      }
      return true
    }
    return matchesExcludedTermsFilter(bookmark, parsedQuery)
  }

  forEachPostingId(candidateIndexes, (bookmarkIndex) => {
    if (precheckedIds?.has(bookmarkIndex)) return
    // With no direct matches, every result pays at least one recovery step.
    // Postings follow the final tie order, so a full heap at that ceiling is final.
    if (parsedQuery.recoveryScoreCeiling !== undefined && collector.size >= limit &&
      collector.worst!.score >= parsedQuery.recoveryScoreCeiling) return false
    const bookmark = bookmarks[bookmarkIndex]
    const worst = collector.size >= limit ? collector.worst : undefined
    if (worst && nonExactCeiling !== undefined &&
      (worst.score > nonExactCeiling || (worst.score === nonExactCeiling && compareBookmarkOrder(bookmark, worst.bookmark) >= 0))) {
      return false
    }
    if (!matchesCheapCandidateFilters(bookmark, parsedQuery)) return
    if (worst && canUseUpperBound) {
      const query = parsedQuery.normalizedQuery
      const compactQuery = parsedQuery.phraseTerms.length ? '' : parsedQuery.compactQuery
      const compactTerm = terms.length === 1 ? parsedQuery.termCompacts[0] : ''
      const literalTerm = terms.length === 1 && parsedQuery.literalTermFlags[0]
      // Zero-allocation fast upper bound before materializing getBookmarkDerived:
      // if raw title + cached domain evidence already cannot beat worst, skip
      // allocating compactFields / regexes / derivedCache entries altogether.
      if (
        terms.length === 1 &&
        !derivedCache.has(bookmark) &&
        (!bookmark.pinyinFields || bookmark.pinyinFields === EMPTY_PINYIN_FIELDS) &&
        !bookmark.tagPinyinFull.length &&
        !bookmark.tagPinyinInitials.length
      ) {
        const rawTitleScore = relevanceFieldScore(bookmark.normalizedTitle, query, 5000, 2600, 1600)
        const maxPossibleCompactTitle = compactQuery
          ? (options?.hasAltPrefix ? 3600 : 1340)
          : 0
        const maxContext = bookmark.tagAliases.length ? 1040
          : bookmark.tagTags.length ? 960
            : bookmark.tagTopics.length ? 800
              : bookmark.normalizedPath ? 640
                : bookmark.tagNotes ? 760 : 0
        const domainKey = bookmark.domain ? bookmark.domain.toLowerCase() : ''
        const cachedDomain = parsedQuery.domainEvidenceCache.get(domainKey)
        const domainFieldBound = cachedDomain ? cachedDomain.score : 1500
        const domainCorrobBound = cachedDomain ? cachedDomain.termBoosts[0] : MAX_TITLE_DOMAIN_BOOST
        const fastFieldBound = Math.max(rawTitleScore, maxPossibleCompactTitle, domainFieldBound, maxContext, 1000)
        const fastTermBound = rawTitleScore > 0 ? 320 : 280
        const fastUpper = fastFieldBound + fastTermBound + domainCorrobBound +
          (parsedQuery.recencyHint ? 120 : 0) + getBookmarkFrecencyBoost(bookmark)
        if (fastUpper < worst.score || (fastUpper === worst.score && compareBookmarkOrder(bookmark, worst.bookmark) >= 0)) {
          return
        }
      }
      const derived = getBookmarkDerived(bookmark)
      // Bound metadata by this bookmark's actual fields BEFORE scanning fullText
      // for excluded terms. If the score bound already loses, skip exclusion scans too.
      const domainEvidence = getDomainQueryEvidence(derived, parsedQuery, terms)
      const termBound = terms.length === 1
        ? bookmark.normalizedTitle.includes(terms[0]) ? 320
          : !literalTerm && compactTerm && derived.compactFields[0].value.includes(compactTerm) ? 280
            : !literalTerm && compactTerm && derived.titlePinyinFields.some(field => findPinyinMatchIndex(field.value, compactTerm, field.pinyinStarts!) >= 0) ? 280
            : domainEvidence.termWeights[0] ? domainEvidence.termWeights[0]
                : bookmark.normalizedUrl.includes(terms[0]) ? 180
                  : !literalTerm && compactTerm && derived.compactUrl.includes(compactTerm) ? 160 : 120
        : 320
      const corroborationBound = terms.length === 1
        ? termBound >= 280 ? domainEvidence.termBoosts[0] : 0
        : domainEvidence.maximumCorroboration
      let fieldBound = Math.max(
        getTitleTextScore(bookmark.normalizedTitle, derived.compactFields[0].value, query, compactQuery),
        getTitlePinyinScore(derived, compactQuery),
        domainEvidence.score,
        derived.contextScoreCeiling,
        terms.length > 1 ? 1600 : 0
      )
      if (fieldBound < 1000) fieldBound = Math.max(fieldBound, relevanceFieldScore(bookmark.normalizedUrl, query, 1000, 800, 600))
      if (fieldBound < 900) fieldBound = Math.max(fieldBound, relevanceFieldScore(derived.compactUrl, compactQuery, 900, 700, 500))
      const upperBound = fieldBound + termBound + corroborationBound +
        (terms.length > 1 ? scoreOrderedTermProximity(bookmark.normalizedTitle, terms) : 0) + (parsedQuery.recencyHint ? 120 : 0) + getBookmarkFrecencyBoost(bookmark)
      if (upperBound < worst.score || (upperBound === worst.score && compareBookmarkOrder(bookmark, worst.bookmark) >= 0)) return
      if (!passesExcluded(bookmark, bookmarkIndex)) return
      const score = getQuickSearchScore(bookmark, parsedQuery, terms, derived, true)
      if (score > 0) collector.add({ bookmark, score })
      return
    }
    if (!passesExcluded(bookmark, bookmarkIndex)) return
    const derived = getBookmarkDerived(bookmark)
    const score = getQuickSearchScore(bookmark, parsedQuery, terms, derived, true)
    if (score > 0) collector.add({ bookmark, score })
  })
  return collector.sortedValues()
}

function buildCompactSearchFields(bookmark: PopupSearchBookmark): CompactSearchField[] {
  return [
    { value: normalizeSearchTextCompact(bookmark.normalizedTitle), label: '紧凑标题', weight: 240 },
    { value: normalizeSearchTextCompact(bookmark.normalizedUrl), label: '紧凑网址', weight: 170 },
    { value: normalizeSearchTextCompact(bookmark.domain || ''), label: '紧凑站点', weight: 210 },
    { value: normalizeSearchTextCompact(bookmark.normalizedPath), label: '紧凑文件夹', weight: 80 },
    ...bookmark.tagAliases.map((value) => ({
      value: normalizeSearchTextCompact(value),
      label: '紧凑别名',
      weight: 130
    })),
    ...bookmark.tagTags.map((value) => ({
      value: normalizeSearchTextCompact(value),
      label: '紧凑标签',
      weight: 120
    })),
    ...bookmark.tagTopics.map((value) => ({
      value: normalizeSearchTextCompact(value),
      label: '紧凑主题',
      weight: 100
    })),
    ...(bookmark.tagNotes ? [{
      value: normalizeSearchTextCompact(bookmark.tagNotes),
      label: '紧凑备注',
      weight: 95
    }] : []),
    ...(bookmark.pinyinFields ? [
      ...buildCompactPinyinFields(bookmark.pinyinFields.title, '标题', 240, true),
      ...buildCompactPinyinFields(bookmark.pinyinFields.path, '文件夹', 40),
      ...buildCompactPinyinFields(bookmark.pinyinFields.metadata, '标签', 100)
    ] : buildCompactPinyinFields({ full: bookmark.tagPinyinFull, initials: bookmark.tagPinyinInitials }, '', 100))
  ]
}

function buildCompactPinyinFields(tokens: PinyinTokens, source: string, weight: number, titlePinyin = false): CompactSearchField[] {
  if (tokens.runs) {
    return tokens.runs.flatMap(run => [
      { value: run.full, label: `${source}拼音`, weight, titlePinyin, pinyinStarts: run.syllableStarts },
      { value: run.initials, label: `${source}首字母`, weight, titlePinyin, pinyinStarts: null, initials: true }
    ])
  }
  return [
    // Legacy tokens have no recoverable internal boundaries; their start is
    // safe until the normal enrichment step supplies source-aware runs.
    ...tokens.full.map(value => ({ value: normalizeSearchTextCompact(value), label: `${source}拼音`, weight, titlePinyin, pinyinStarts: [0] })),
    ...tokens.initials.map(value => ({ value: normalizeSearchTextCompact(value), label: `${source}首字母`, weight, titlePinyin, pinyinStarts: null, initials: true }))
  ]
}

function buildCompactSearchText(fields: CompactSearchField[]): string {
  return fields
    .map((field) => field.value)
    .filter(Boolean)
    .join('\u0000')
}

function matchesStructuredFilters(
  bookmark: PopupSearchBookmark,
  parsedQuery: ParsedPopupSearchQuery,
  reasons: string[]
): boolean {
  if (!parsedQuery.hasStructuredFilters) {
    return true
  }

  if (!matchesParsedSearchQuery(parsedQuery, {
    searchText: `${getBookmarkLiteralSearchText(bookmark)}\u0000${bookmark.fullText || ''}`,
    domain: bookmark.domain,
    url: bookmark.normalizedUrl,
    path: bookmark.path,
    type: bookmark.tagContentType,
    tags: bookmark.tagTags,
    notes: bookmark.tagNotes,
    open: Boolean(bookmark.openTab),
    hasSnapshot: Boolean(bookmark.hasSnapshot),
    hasHighlights: Boolean(bookmark.hasHighlights),
    hasReminder: Boolean(bookmark.hasReminder),
    inReadLater: Boolean(bookmark.inReadLater),
    isDuplicate: Boolean(bookmark.isDuplicate),
    isBroken: Boolean(bookmark.isBroken),
    dateAdded: bookmark.dateAdded
  })) {
    return false
  }

  if (parsedQuery.siteFilters.length) {
    const domain = getBookmarkDerived(bookmark).normalizedDomain
    const url = bookmark.normalizedUrl || ''
    const matchedSite = parsedQuery.siteFilters.find((filter) =>
      matchesSearchSiteFilter(filter, domain, url)
    )
    if (!matchedSite) {
      return false
    }
    addReason(reasons, `筛选：站点 ${matchedSite}`)
  }

  if (parsedQuery.urlFilters.length) {
    const matchedUrl = parsedQuery.urlFilters.find((filter) => bookmark.normalizedUrl.includes(filter))
    if (matchedUrl) {
      addReason(reasons, `筛选：网址 ${matchedUrl}`)
    }
  }

  if (parsedQuery.folderFilters.length) {
    const matchedFolder = parsedQuery.folderFilters.find((filter) =>
      bookmark.normalizedPath.includes(filter)
    )
    if (!matchedFolder) {
      return false
    }
    addReason(reasons, `筛选：文件夹 ${matchedFolder}`)
  }

  if (parsedQuery.typeFilters.length) {
    const matchedType = parsedQuery.typeFilters.find((filter) =>
      bookmark.tagContentType.includes(filter)
    )
    if (!matchedType) {
      return false
    }
    addReason(reasons, `筛选：类型 ${matchedType}`)
  }

  const tagFilters = parsedQuery.tagFilters ?? []
  const hasFilters = parsedQuery.hasFilters ?? []
  const excludedSiteFilters = parsedQuery.excludedSiteFilters ?? []
  const excludedFolderFilters = parsedQuery.excludedFolderFilters ?? []
  const excludedTagFilters = parsedQuery.excludedTagFilters ?? []
  const excludedHasFilters = parsedQuery.excludedHasFilters ?? []

  if (tagFilters.length) {
    const effectiveTags = bookmark.tagTags.map((tag) => tag.replace(/^#+/, '').trim()).filter(Boolean)
    const allTagsMatched = tagFilters.every((filter) =>
      effectiveTags.some((tag) => tag.includes(filter))
    )
    if (!allTagsMatched) {
      return false
    }
    for (const filter of tagFilters) {
      addReason(reasons, `筛选：标签 ${filter}`)
    }
  }

  if (hasFilters.includes('tags')) {
    addReason(reasons, '筛选：含标签')
  }

  if (hasFilters.includes('untagged')) {
    addReason(reasons, '筛选：未打标签')
  }

  if (hasFilters.includes('notes')) {
    addReason(reasons, '筛选：含笔记')
  }

  if (hasFilters.includes('open')) {
    addReason(reasons, '筛选：已打开')
  }

  if (hasFilters.includes('snapshot')) {
    addReason(reasons, '筛选：含离线快照')
  }

  if (hasFilters.includes('highlights')) {
    addReason(reasons, '筛选：含划词摘录')
  }

  if (hasFilters.includes('reminder')) {
    addReason(reasons, '筛选：含定时提醒')
  }

  if (hasFilters.includes('read-later')) {
    addReason(reasons, '筛选：稍后阅读')
  }

  if (hasFilters.includes('duplicate')) {
    addReason(reasons, '筛选：重复书签')
  }

  if (hasFilters.includes('broken')) {
    addReason(reasons, '筛选：失效链接')
  }

  if (excludedSiteFilters.length) {
    addReason(reasons, `排除：站点 ${excludedSiteFilters.join('、')}`)
  }
  if (excludedFolderFilters.length) {
    addReason(reasons, `排除：文件夹 ${excludedFolderFilters.join('、')}`)
  }

  if (excludedTagFilters.length) {
    addReason(reasons, `排除：标签 ${excludedTagFilters.join('、')}`)
  }

  if (excludedHasFilters.includes('tags')) {
    addReason(reasons, '排除：含标签')
  }

  if (excludedHasFilters.includes('untagged')) {
    addReason(reasons, '排除：未打标签')
  }

  if (excludedHasFilters.includes('open')) {
    addReason(reasons, '排除：已打开')
  }

  if (excludedHasFilters.includes('notes')) {
    addReason(reasons, '排除：含笔记')
  }

  if (excludedHasFilters.includes('snapshot')) {
    addReason(reasons, '排除：有快照')
  }

  if (excludedHasFilters.includes('highlights')) {
    addReason(reasons, '排除：有摘录')
  }

  if (excludedHasFilters.includes('reminder')) {
    addReason(reasons, '排除：有提醒')
  }

  if (excludedHasFilters.includes('read-later')) {
    addReason(reasons, '排除：稍后阅读')
  }

  if (excludedHasFilters.includes('duplicate')) {
    addReason(reasons, '排除：重复项')
  }

  if (excludedHasFilters.includes('broken')) {
    addReason(reasons, '排除：失效链接')
  }

  if (parsedQuery.excludedTerms.length) {
    addReason(reasons, `排除：${parsedQuery.excludedTerms.join('、')}`)
  }

  if (parsedQuery.dateRange) {
    addReason(reasons, `筛选：${parsedQuery.dateRange.label}`)
  }

  return true
}

function matchesRequiredPhraseTerms(
  bookmark: PopupSearchBookmark,
  parsedQuery: ParsedPopupSearchQuery
): boolean {
  const phraseTerms = parsedQuery.phraseTerms
  if (!phraseTerms.length) {
    return true
  }

  return phraseTerms.every((term) => hasBookmarkLiteralTerm(bookmark, term))
}

function isApproximateLatinTerm(term: string): boolean {
  return /^[a-z0-9][a-z0-9+.#-]{3,}$/i.test(term)
}

function collectApproximateSearchTokens(bookmark: PopupSearchBookmark): string[] {
  const derived = getBookmarkDerived(bookmark)
  if (derived.approximateTokens) {
    return derived.approximateTokens
  }

  const values = [
    bookmark.normalizedTitle,
    bookmark.normalizedUrl,
    derived.normalizedDomain,
    bookmark.normalizedPath,
    bookmark.tagSummary,
    bookmark.tagNotes,
    bookmark.tagContentType,
    ...bookmark.tagTopics,
    ...bookmark.tagTags,
    ...bookmark.tagAliases,
    ...derived.titleApproximateTokens
  ]
  const tokens = new Set<string>()

  for (const value of values) {
    const matches = String(value || '').match(/[a-z][a-z0-9]{2,}/gi) || []
    for (const match of matches) {
      const token = normalizeText(match)
      if (token.length >= 3 && token.length <= 48) {
        tokens.add(token)
      }
    }
  }

  derived.approximateTokens = [...tokens]
  return derived.approximateTokens
}

function getApproximateDistanceLimit(term: string): number {
  return term.length >= 8 ? 2 : 1
}

function normalizeSearchList(values: unknown): string[] {
  if (!Array.isArray(values) || !values.length) {
    return EMPTY_STRING_ARRAY
  }
  const seen = new Set<string>()
  const output: string[] = []
  for (let i = 0; i < values.length; i += 1) {
    const normalized = normalizeText(values[i])
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized)
      output.push(normalized)
    }
  }
  return output.length ? output : EMPTY_STRING_ARRAY
}

function addReason(reasons: string[], reason: string): void {
  const text = normalizeReasonText(reason)
  if (text && !reasons.includes(text)) {
    reasons.push(text)
  }
}

function normalizeReasonText(reason: string): string {
  const text = String(reason || '').replace(/\s+/g, ' ').trim()
  return text
}

function prioritizeSearchReasons(reasons: string[], limit: number): string[] {
  const visibleLimit = Math.max(0, limit)
  if (!visibleLimit || reasons.length <= visibleLimit) {
    return reasons.slice(0, visibleLimit)
  }

  // Query chips already show filters. Preserve the evidence that explains why
  // this particular result ranks here before spending slots on shared filters.
  const fieldReasons = reasons.filter(reason => reason.startsWith('命中：'))
  const explicitReasons = reasons.filter(isExplicitSearchReason)
  const supportingReasons = reasons.filter(reason => !reason.startsWith('命中：') && !isExplicitSearchReason(reason))
  return [...fieldReasons, ...explicitReasons, ...supportingReasons].slice(0, visibleLimit)
}

function isExplicitSearchReason(reason: string): boolean {
  return /^(筛选|排除|排序)：/.test(reason)
}

function buildQueryCoverageReason(queryTerms: string[]): string {
  const termSummary = formatReasonTerms(queryTerms)
  return termSummary ? `匹配：包含全部关键词 ${termSummary}` : ''
}

function formatReasonTerms(terms: string[]): string {
  const uniqueTerms = [...new Set(terms.flatMap(term => { const mappedResult = normalizeText(term); return mappedResult ? [mappedResult] : [] }))]
  const visibleTerms = uniqueTerms.slice(0, 4)
  if (!visibleTerms.length) {
    return ''
  }

  const suffix = uniqueTerms.length > visibleTerms.length ? ` 等 ${uniqueTerms.length} 个` : ''
  return `${visibleTerms.join(' / ')}${suffix}`
}

function getBookmarkRecencyBoost(bookmark: PopupSearchBookmark): number {
  const dateAdded = Number(bookmark.dateAdded)
  if (!Number.isFinite(dateAdded) || dateAdded <= 0) {
    return 0
  }

  const ageDays = Math.max(0, (Date.now() - dateAdded) / (24 * 60 * 60 * 1000))
  if (ageDays <= 7) {
    return 120
  }
  if (ageDays <= 30) {
    return 90
  }
  if (ageDays <= 90) {
    return 58
  }
  if (ageDays <= 180) {
    return 30
  }
  return 8
}

function getCandidateRequiredTerms(parsedQuery: ParsedPopupSearchQuery): string[] {
  return parsedQuery.textTerms.length
    ? parsedQuery.textTerms
    : [parsedQuery.normalizedQuery]
}

function createSearchAccelerationIndex(
  bookmarks: PopupSearchBookmark[],
  ordered = bookmarks.slice().sort(compareBookmarkOrder)
): SearchAccelerationIndex {
  return {
    length: bookmarks.length,
    identity: bookmarks,
    gramPostings: new Map(),
    shortPostings: new Map(),
    termPostingCache: new Map(),
    lightTermPostingCache: new Map(),
    tokenPostings: new Map(),
    tokenGrams: new Map(),
    tokensByLength: new Map(),
    fuzzyTermCache: new Map(),
    recoveredTermCache: new Map(),
    recoveredPostingCount: 0,
    bookmarks: ordered,
    titlePostings: new Map(),
    titlePrefixTop: new Map(),
    titlePrefixScores: new Map(),
    titlePinyinPrefixTop: new Map(),
    titlePinyinPrefixScores: new Map(),
    titleAltPrefixSet: new Set(),
    exactTitles: new Map(),
    titleTermCache: new Map(),
    bodyPostings: new Map(),
    bodyCharPostings: new Map(),
    bodyTermPostingCache: new Map(),
    bodyBookmarkIds: [],
    initialMaxFrecencyBoost: ordered.reduce((max, bookmark) => Math.max(max, getBookmarkFrecencyBoost(bookmark)), 0)
  }
}

function addCompactExactTitle(exactTitles: Map<string, number | number[]>, key: string, bookmarkIndex: number): void {
  if (!key) return
  const existing = exactTitles.get(key)
  if (existing === undefined) {
    exactTitles.set(key, bookmarkIndex)
  } else if (typeof existing === 'number') {
    if (existing !== bookmarkIndex) exactTitles.set(key, [existing, bookmarkIndex])
  } else if (existing[existing.length - 1] !== bookmarkIndex) {
    existing.push(bookmarkIndex)
  }
}

function readCompactExactTitle(exactTitles: Map<string, number | number[]>, key: string): number[] {
  const existing = exactTitles.get(key)
  if (existing === undefined) return []
  return typeof existing === 'number' ? [existing] : existing
}

function compactSinglePostingList(
  list: number[],
  docCount: number,
  sharedAllDocs?: ArrayPostingList
): PostingList {
  const len = list.length
  if (
    sharedAllDocs &&
    len > 0 &&
    len === sharedAllDocs.length &&
    list[0] === sharedAllDocs[0] &&
    list[len - 1] === sharedAllDocs[len - 1]
  ) {
    return sharedAllDocs
  }
  if (len < 16) return list
  const useUint16 = docCount <= 65535
  const wordCount = (docCount + 31) >>> 5
  const elemBytes = useUint16 ? 2 : 4
  if (len * elemBytes > wordCount * 4 + 32) {
    const words = new Uint32Array(wordCount)
    for (let i = 0; i < len; i += 1) {
      const id = list[i]
      words[id >>> 5] |= 1 << (id & 31)
    }
    return { isBitset: true, words, length: len }
  }
  return useUint16 ? Uint16Array.from(list) : Uint32Array.from(list)
}

function compactPostingMap<K>(
  map: Map<K, PostingList>,
  docCount: number,
  sharedAllDocs?: ArrayPostingList
): void {
  for (const [key, list] of map) {
    if (Array.isArray(list)) {
      const compacted = compactSinglePostingList(list, docCount, sharedAllDocs)
      if (compacted !== list) {
        map.set(key, compacted)
      }
    }
  }
}

function finalizeSearchAccelerationIndex(index: SearchAccelerationIndex): void {
  const docCount = index.bookmarks.length
  index.titlePrefixScores.clear()
  index.titlePinyinPrefixScores.clear()
  if (Array.isArray(index.bodyBookmarkIds) && index.bodyBookmarkIds.length >= 16) {
    index.bodyBookmarkIds = docCount <= 65535
      ? Uint16Array.from(index.bodyBookmarkIds)
      : Uint32Array.from(index.bodyBookmarkIds)
  }
  const sharedBodyAll = index.bodyBookmarkIds.length >= 16 ? index.bodyBookmarkIds : undefined
  compactPostingMap(index.gramPostings, docCount)
  compactPostingMap(index.shortPostings, docCount)
  compactPostingMap(index.titlePostings, docCount)
  compactPostingMap(index.tokenPostings, docCount)
  compactPostingMap(index.bodyPostings, docCount, sharedBodyAll)
  compactPostingMap(index.bodyCharPostings, docCount, sharedBodyAll)
}

function addUnifiedNgrams(postings: Map<number, PostingList>, text: string, bookmarkIndex: number): void {
  const len = text.length
  if (!len) return
  let c0 = text.charCodeAt(0)
  addIndexPosting(postings, packUnified1Key(c0), bookmarkIndex)
  if (len === 1) return
  let c1 = text.charCodeAt(1)
  addIndexPosting(postings, packUnified2Key(c0, c1), bookmarkIndex)
  addIndexPosting(postings, packUnified1Key(c1), bookmarkIndex)
  for (let i = 2; i < len; i += 1) {
    const c2 = text.charCodeAt(i)
    addIndexPosting(postings, packUnified3Key(c0, c1, c2), bookmarkIndex)
    addIndexPosting(postings, packUnified2Key(c1, c2), bookmarkIndex)
    addIndexPosting(postings, packUnified1Key(c2), bookmarkIndex)
    c0 = c1
    c1 = c2
  }
}

function addSplitNgramsDedup(
  gramPostings: Map<number, PostingList>,
  shortPostings: Map<number, PostingList>,
  text: string,
  bookmarkIndex: number,
  epoch: number
): void {
  const len = text.length
  if (!len) return
  let c0 = text.charCodeAt(0)
  addIndexPosting(shortPostings, packShort1Key(c0), bookmarkIndex)
  if (len === 1) return
  let c1 = text.charCodeAt(1)
  addIndexPosting(shortPostings, packShort2Key(c0, c1), bookmarkIndex)
  addIndexPosting(shortPostings, packShort1Key(c1), bookmarkIndex)
  for (let i = 2; i < len; i += 1) {
    const c2 = text.charCodeAt(i)
    const triKey = packTrigramKey(c0, c1, c2)
    const slot = (triKey <= 2097151
      ? (triKey ^ (triKey >>> 11))
      : Math.imul(triKey | 0, 2654435761) >>> 20) & DEDUP_TABLE_MASK
    if (lightDedupStamp[slot] !== epoch || lightDedupKey[slot] !== triKey) {
      lightDedupStamp[slot] = epoch
      lightDedupKey[slot] = triKey
      addIndexPosting(gramPostings, triKey, bookmarkIndex)
    }
    addIndexPosting(shortPostings, packShort2Key(c1, c2), bookmarkIndex)
    addIndexPosting(shortPostings, packShort1Key(c2), bookmarkIndex)
    c0 = c1
    c1 = c2
  }
}

function addBodyNgramsAndChars(
  bodyPostings: Map<number, PostingList>,
  bodyCharPostings: Map<number, PostingList>,
  fullText: string,
  bookmarkIndex: number
): void {
  const len = fullText.length
  if (!len) return
  const epoch = nextBodyDedupEpoch()
  bodyAsciiCharSeen[0] = 0
  bodyAsciiCharSeen[1] = 0
  bodyAsciiCharSeen[2] = 0
  bodyAsciiCharSeen[3] = 0

  let c0 = fullText.charCodeAt(0)
  if (c0 < 128) {
    bodyAsciiCharSeen[c0 >>> 5] |= 1 << (c0 & 31)
    addIndexPosting(bodyCharPostings, c0, bookmarkIndex)
  } else {
    const ck = c0 + 300_000_000_000_000
    const cs = (c0 ^ (c0 >>> 7)) & DEDUP_TABLE_MASK
    bodyDedupStamp[cs] = epoch
    bodyDedupKey[cs] = ck
    addIndexPosting(bodyCharPostings, c0, bookmarkIndex)
  }
  if (len === 1) return

  let c1 = fullText.charCodeAt(1)
  if (c1 < 128) {
    const w = c1 >>> 5
    const b = 1 << (c1 & 31)
    if ((bodyAsciiCharSeen[w] & b) === 0) {
      bodyAsciiCharSeen[w] |= b
      addIndexPosting(bodyCharPostings, c1, bookmarkIndex)
    }
  } else {
    const ck = c1 + 300_000_000_000_000
    const cs = (c1 ^ (c1 >>> 7)) & DEDUP_TABLE_MASK
    if (bodyDedupStamp[cs] !== epoch || bodyDedupKey[cs] !== ck) {
      bodyDedupStamp[cs] = epoch
      bodyDedupKey[cs] = ck
      addIndexPosting(bodyCharPostings, c1, bookmarkIndex)
    }
  }

  for (let i = 2; i < len; i += 1) {
    const c2 = fullText.charCodeAt(i)
    if (c2 < 128) {
      const w = c2 >>> 5
      const b = 1 << (c2 & 31)
      if ((bodyAsciiCharSeen[w] & b) === 0) {
        bodyAsciiCharSeen[w] |= b
        addIndexPosting(bodyCharPostings, c2, bookmarkIndex)
      }
    } else {
      const ck = c2 + 300_000_000_000_000
      const cs = (c2 ^ (c2 >>> 7)) & DEDUP_TABLE_MASK
      if (bodyDedupStamp[cs] !== epoch || bodyDedupKey[cs] !== ck) {
        bodyDedupStamp[cs] = epoch
        bodyDedupKey[cs] = ck
        addIndexPosting(bodyCharPostings, c2, bookmarkIndex)
      }
    }
    const key = (c0 | c1 | c2) < 128
      ? ((c0 << 14) | (c1 << 7) | c2)
      : (c0 * 4294967296 + c1 * 65536 + c2 + 2097152)
    const slot = (key <= 2097151
      ? (key ^ (key >>> 11))
      : Math.imul(key | 0, 2654435761) >>> 20) & DEDUP_TABLE_MASK
    if (bodyDedupStamp[slot] !== epoch || bodyDedupKey[slot] !== key) {
      bodyDedupStamp[slot] = epoch
      bodyDedupKey[slot] = key
      addIndexPosting(bodyPostings, key, bookmarkIndex)
    }
    c0 = c1
    c1 = c2
  }
}

function collectRawPinyinValues(tokens: PinyinTokens, out: string[]): void {
  if (tokens.runs) {
    for (const run of tokens.runs) {
      if (run.full) out.push(run.full)
      if (run.initials) out.push(run.initials)
    }
    return
  }
  for (const value of tokens.full) {
    const compact = normalizeSearchTextCompact(value)
    if (compact) out.push(compact)
  }
  for (const value of tokens.initials) {
    const compact = normalizeSearchTextCompact(value)
    if (compact) out.push(compact)
  }
}

function registerApproxToken(index: SearchAccelerationIndex, token: string, bookmarkIndex: number): void {
  if (token.length < 3 || token.length > 48) return
  let list = index.tokenPostings.get(token)
  if (!list) {
    list = [bookmarkIndex]
    index.tokenPostings.set(token, list)
    let byLength = index.tokensByLength.get(token.length)
    if (!byLength) {
      byLength = []
      index.tokensByLength.set(token.length, byLength)
    }
    byLength.push(token)
    const grams = new Set<string>()
    for (let offset = 0; offset + 2 <= token.length; offset++) grams.add(token.slice(offset, offset + 2))
    for (const gram of grams) {
      let tokens = index.tokenGrams.get(gram)
      if (!tokens) {
        tokens = []
        index.tokenGrams.set(gram, tokens)
      }
      tokens.push(token)
    }
  } else if (Array.isArray(list) && list[list.length - 1] !== bookmarkIndex) {
    list.push(bookmarkIndex)
  }
}

function indexApproxTokensFromText(index: SearchAccelerationIndex, text: string, bookmarkIndex: number): void {
  const len = text.length
  if (len < 3) return
  let i = 0
  while (i < len) {
    const ch = text.charCodeAt(i)
    const isLower = ch >= 97 && ch <= 122
    const isUpper = ch >= 65 && ch <= 90
    if (isLower || isUpper) {
      const start = i
      let hasUpper = isUpper
      i += 1
      while (i < len) {
        const next = text.charCodeAt(i)
        if ((next >= 97 && next <= 122) || (next >= 48 && next <= 57)) {
          i += 1
        } else if (next >= 65 && next <= 90) {
          hasUpper = true
          i += 1
        } else {
          break
        }
      }
      const tokenLen = i - start
      if (tokenLen >= 3 && tokenLen <= 48) {
        const slice = text.slice(start, i)
        registerApproxToken(index, hasUpper ? slice.toLowerCase() : slice, bookmarkIndex)
      }
    } else {
      i += 1
    }
  }
}

function addBookmarksToSearchAccelerationIndex(
  index: SearchAccelerationIndex,
  bookmarks: PopupSearchBookmark[],
  start: number,
  end: number
): void {
  const { titlePostings, exactTitles, gramPostings, shortPostings, bodyPostings, bodyCharPostings } = index
  const titlePinyinValues: string[] = []
  const extraPinyinValues: string[] = []
  for (let bookmarkIndex = start; bookmarkIndex < end; bookmarkIndex += 1) {
    const bookmark = index.bookmarks[bookmarkIndex]
    const normalizedTitle = bookmark.normalizedTitle
    const compactTitle = normalizeSearchTextCompact(normalizedTitle)
    const normalizedDomain = bookmark.domain ? normalizeText(bookmark.domain) : ''
    const compactDomain = normalizedDomain ? normalizeSearchTextCompact(normalizedDomain) : ''
    const compactUrl = normalizeSearchTextCompact(bookmark.normalizedUrl)
    const compactPath = bookmark.normalizedPath ? normalizeSearchTextCompact(bookmark.normalizedPath) : ''
    const lightEpoch = nextLightDedupEpoch()

    titlePinyinValues.length = 0
    if (bookmark.pinyinFields) {
      collectRawPinyinValues(bookmark.pinyinFields.title, titlePinyinValues)
    }

    if (normalizedTitle) {
      addUnifiedNgrams(titlePostings, normalizedTitle, bookmarkIndex)
      addCompactExactTitle(exactTitles, normalizedTitle, bookmarkIndex)
    }
    if (compactTitle && compactTitle !== normalizedTitle) {
      addUnifiedNgrams(titlePostings, compactTitle, bookmarkIndex)
      addCompactExactTitle(exactTitles, compactTitle, bookmarkIndex)
    }
    for (let i = 0; i < titlePinyinValues.length; i += 1) {
      const py = titlePinyinValues[i]
      if (py !== normalizedTitle && py !== compactTitle) {
        addUnifiedNgrams(titlePostings, py, bookmarkIndex)
        if (py.length > TITLE_PREFIX_MAX_LENGTH) {
          addCompactExactTitle(exactTitles, py, bookmarkIndex)
        }
      }
    }

    const maxPrefix = Math.min(TITLE_PREFIX_MAX_LENGTH, normalizedTitle.length)
    let firstWordLen = 0
    for (let length = 1; length <= maxPrefix; length += 1) {
      const ch = normalizedTitle.charCodeAt(length - 1)
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13) break
      firstWordLen = length
      const prefix = normalizedTitle.slice(0, length)
      addTitlePrefixCandidate(index, prefix, bookmarkIndex, normalizedTitle, normalizedDomain, compactDomain)
    }
    if (compactTitle && compactTitle !== normalizedTitle) {
      const maxAltPrefix = Math.min(TITLE_PREFIX_MAX_LENGTH, compactTitle.length)
      for (let length = 1; length <= maxAltPrefix; length += 1) {
        if (length <= firstWordLen && compactTitle.charCodeAt(length - 1) === normalizedTitle.charCodeAt(length - 1) &&
          compactTitle.slice(0, length) === normalizedTitle.slice(0, length)) {
          continue
        }
        index.titleAltPrefixSet.add(compactTitle.slice(0, length))
      }
    }
    if (bookmark.pinyinFields) {
      const titlePinyin = bookmark.pinyinFields.title
      if (titlePinyin.runs) {
        for (let r = 0; r < titlePinyin.runs.length; r += 1) {
          const run = titlePinyin.runs[r]
          if (run.full) {
            const maxPy = Math.min(TITLE_PREFIX_MAX_LENGTH, run.full.length)
            for (let length = 1; length <= maxPy; length += 1) {
              addTitlePinyinPrefixCandidate(index, run.full.slice(0, length), bookmarkIndex, run.full, false, normalizedDomain, compactDomain)
            }
          }
          if (run.initials) {
            const maxInit = Math.min(TITLE_PREFIX_MAX_LENGTH, run.initials.length)
            for (let length = 1; length <= maxInit; length += 1) {
              addTitlePinyinPrefixCandidate(index, run.initials.slice(0, length), bookmarkIndex, run.initials, true, normalizedDomain, compactDomain)
            }
          }
        }
      } else {
        for (let i = 0; i < titlePinyin.full.length; i += 1) {
          const full = normalizeSearchTextCompact(titlePinyin.full[i])
          const maxPy = Math.min(TITLE_PREFIX_MAX_LENGTH, full.length)
          for (let length = 1; length <= maxPy; length += 1) {
            addTitlePinyinPrefixCandidate(index, full.slice(0, length), bookmarkIndex, full, false, normalizedDomain, compactDomain)
          }
        }
        for (let i = 0; i < titlePinyin.initials.length; i += 1) {
          const init = normalizeSearchTextCompact(titlePinyin.initials[i])
          const maxInit = Math.min(TITLE_PREFIX_MAX_LENGTH, init.length)
          for (let length = 1; length <= maxInit; length += 1) {
            addTitlePinyinPrefixCandidate(index, init.slice(0, length), bookmarkIndex, init, true, normalizedDomain, compactDomain)
          }
        }
      }
    }

    if (compactTitle) addSplitNgramsDedup(gramPostings, shortPostings, compactTitle, bookmarkIndex, lightEpoch)
    if (compactUrl) addSplitNgramsDedup(gramPostings, shortPostings, compactUrl, bookmarkIndex, lightEpoch)
    if (compactDomain && !compactUrl.includes(compactDomain)) {
      addSplitNgramsDedup(gramPostings, shortPostings, compactDomain, bookmarkIndex, lightEpoch)
    }
    if (compactPath) addSplitNgramsDedup(gramPostings, shortPostings, compactPath, bookmarkIndex, lightEpoch)
    for (const value of bookmark.tagAliases) {
      const compact = normalizeSearchTextCompact(value)
      if (compact) addSplitNgramsDedup(gramPostings, shortPostings, compact, bookmarkIndex, lightEpoch)
    }
    for (const value of bookmark.tagTags) {
      const compact = normalizeSearchTextCompact(value)
      if (compact) addSplitNgramsDedup(gramPostings, shortPostings, compact, bookmarkIndex, lightEpoch)
    }
    for (const value of bookmark.tagTopics) {
      const compact = normalizeSearchTextCompact(value)
      if (compact) addSplitNgramsDedup(gramPostings, shortPostings, compact, bookmarkIndex, lightEpoch)
    }
    if (bookmark.tagNotes) {
      const compact = normalizeSearchTextCompact(bookmark.tagNotes)
      if (compact) addSplitNgramsDedup(gramPostings, shortPostings, compact, bookmarkIndex, lightEpoch)
    }
    for (let i = 0; i < titlePinyinValues.length; i += 1) {
      addSplitNgramsDedup(gramPostings, shortPostings, titlePinyinValues[i], bookmarkIndex, lightEpoch)
    }
    extraPinyinValues.length = 0
    if (bookmark.pinyinFields) {
      collectRawPinyinValues(bookmark.pinyinFields.path, extraPinyinValues)
      collectRawPinyinValues(bookmark.pinyinFields.metadata, extraPinyinValues)
    } else if (bookmark.tagPinyinFull.length || bookmark.tagPinyinInitials.length) {
      collectRawPinyinValues({ full: bookmark.tagPinyinFull, initials: bookmark.tagPinyinInitials }, extraPinyinValues)
    }
    for (let i = 0; i < extraPinyinValues.length; i += 1) {
      addSplitNgramsDedup(gramPostings, shortPostings, extraPinyinValues[i], bookmarkIndex, lightEpoch)
    }

    const literalText = getBookmarkLiteralSearchText(bookmark)
    if (literalText) {
      addSplitNgramsDedup(gramPostings, shortPostings, literalText, bookmarkIndex, lightEpoch)
    }
    if (bookmark.fullText) {
      (index.bodyBookmarkIds as number[]).push(bookmarkIndex)
      addBodyNgramsAndChars(bodyPostings, bodyCharPostings, bookmark.fullText, bookmarkIndex)
    }

    indexApproxTokensFromText(index, normalizedTitle, bookmarkIndex)
    indexApproxTokensFromText(index, bookmark.normalizedUrl, bookmarkIndex)
    if (normalizedDomain && !bookmark.normalizedUrl.includes(normalizedDomain)) {
      indexApproxTokensFromText(index, normalizedDomain, bookmarkIndex)
    }
    indexApproxTokensFromText(index, bookmark.normalizedPath, bookmarkIndex)
    if (bookmark.tagSummary) indexApproxTokensFromText(index, bookmark.tagSummary, bookmarkIndex)
    if (bookmark.tagNotes) indexApproxTokensFromText(index, bookmark.tagNotes, bookmarkIndex)
    if (bookmark.tagContentType) indexApproxTokensFromText(index, bookmark.tagContentType, bookmarkIndex)
    for (const value of bookmark.tagTopics) indexApproxTokensFromText(index, value, bookmarkIndex)
    for (const value of bookmark.tagTags) indexApproxTokensFromText(index, value, bookmarkIndex)
    for (const value of bookmark.tagAliases) indexApproxTokensFromText(index, value, bookmarkIndex)
    if (bookmark.title && bookmark.title !== normalizedTitle) {
      for (const word of getTitleWords(bookmark.title)) {
        indexApproxTokensFromText(index, word, bookmarkIndex)
      }
    }
    if (bookmark.pinyinFields) {
      for (const py of bookmark.pinyinFields.title.full) {
        indexApproxTokensFromText(index, py, bookmarkIndex)
      }
    }
  }
}

function addTitlePrefixCandidate(
  index: SearchAccelerationIndex,
  prefix: string,
  bookmarkIndex: number,
  normalizedTitle: string,
  normalizedDomain: string,
  compactDomain: string
): void {
  let top = index.titlePrefixTop.get(prefix)
  let scores = index.titlePrefixScores.get(prefix)
  if (!top || !scores) {
    top = []
    scores = []
    index.titlePrefixTop.set(prefix, top)
    index.titlePrefixScores.set(prefix, scores)
  }
  const baseTitleScore = prefix.length === normalizedTitle.length
    ? 5000
    : 2600 + getBoundaryMatchBonus(normalizedTitle, 0, prefix.length, 40)
  const baseScore = baseTitleScore + 320
  if (top.length >= MAX_POPUP_SEARCH_RESULTS && baseScore + MAX_TITLE_DOMAIN_BOOST <= scores[scores.length - 1]) {
    return
  }
  const normalizedPrefix = NON_ASCII_PREFIX_PATTERN.test(prefix) ? prefix.normalize('NFKC') : prefix
  const compact = URL_STRUCTURE_PATTERN.test(normalizedPrefix) ? '' : getCompactTerm(prefix)
  const score = baseScore +
    getDomainCorroborationScoreRaw(normalizedDomain, compactDomain, prefix, compact)
  if (top.length >= MAX_POPUP_SEARCH_RESULTS && score <= scores[scores.length - 1]) return
  // Input IDs already follow the tie order; insert only strictly better scores.
  // Unlike posting lists, this bounded cache follows relevance, not recency.
  let position = top.length
  while (position > 0 && score > scores[position - 1]) position--
  top.splice(position, 0, bookmarkIndex)
  scores.splice(position, 0, score)
  if (top.length > MAX_POPUP_SEARCH_RESULTS) {
    top.pop()
    scores.pop()
  }
}

function addTitlePinyinPrefixCandidate(
  index: SearchAccelerationIndex,
  prefix: string,
  bookmarkIndex: number,
  fullValue: string,
  initials: boolean,
  normalizedDomain: string,
  compactDomain: string
): void {
  let top = index.titlePinyinPrefixTop.get(prefix)
  let scores = index.titlePinyinPrefixScores.get(prefix)
  if (!top || !scores) {
    top = []
    scores = []
    index.titlePinyinPrefixTop.set(prefix, top)
    index.titlePinyinPrefixScores.set(prefix, scores)
  }
  const baseFieldScore = prefix.length === fullValue.length
    ? (initials ? 2400 : 3600)
    : (initials ? 2000 : 2200) + getBoundaryMatchBonus(fullValue, 0, prefix.length, 40)
  const baseScore = baseFieldScore + 280
  if (top.length >= MAX_POPUP_SEARCH_RESULTS && baseScore + MAX_TITLE_DOMAIN_BOOST <= scores[scores.length - 1]) {
    return
  }
  const score = baseScore +
    (normalizedDomain ? getDomainCorroborationScoreRaw(normalizedDomain, compactDomain, prefix, prefix) : 0)
  if (top.length >= MAX_POPUP_SEARCH_RESULTS && score <= scores[scores.length - 1]) return
  let position = top.length
  while (position > 0 && score > scores[position - 1]) position--
  top.splice(position, 0, bookmarkIndex)
  scores.splice(position, 0, score)
  if (top.length > MAX_POPUP_SEARCH_RESULTS) {
    top.pop()
    scores.pop()
  }
}

function getSearchAccelerationIndex(
  bookmarks: PopupSearchBookmark[]
): SearchAccelerationIndex | null {
  const cached = accelerationIndexes.get(bookmarks)
  if (cached && cached.identity === bookmarks && cached.length === bookmarks.length) {
    return cached
  }
  if (cached) invalidateSearchAccelerationForBookmarks(bookmarks)
  scheduleSearchAccelerationWarmup(bookmarks)
  return null
}

function addIndexPosting(
  postings: Map<number, PostingList>,
  key: number,
  bookmarkIndex: number
): void {
  let list = postings.get(key) as number[] | undefined
  if (!list) {
    postings.set(key, [bookmarkIndex])
    return
  }
  if (list[list.length - 1] !== bookmarkIndex) {
    list.push(bookmarkIndex)
  }
}

function getIndexedSearchCandidates(
  bookmarks: PopupSearchBookmark[],
  parsedQuery: ParsedPopupSearchQuery,
  limit: number
): RankedSearchBookmark[] | null {
  if (bookmarks.length < SEARCH_PREFILTER_THRESHOLD) return null
  const terms = getCandidateRequiredTerms(parsedQuery).filter(Boolean)
  const index = getSearchAccelerationIndex(bookmarks)
  if (!index) return null
  if (parsedQuery.groups) {
    const candidatesForGroups = (recover: boolean) => intersectPostingLists(parsedQuery.groups!.map(group => mergePostingLists(group.variants.map(variant => {
      if (recover) {
        variant.approximateDistances = variant.textTerms.map(term => variant.phraseTerms.includes(term) ? new Map<string, number>() : getApproximateIndexedTerms(index, term))
        variant.approximateTerms = variant.approximateDistances.map(variants => [...variants.keys()])
      }
      return intersectPostingLists(variant.textTerms.map(term => recover && !variant.phraseTerms.includes(term)
        ? getRecoveredTermPostings(index, term).postings : getTermPostings(index, term)))
    }))))
    const direct = rankIndexedCandidates(index.bookmarks, candidatesForGroups(false), parsedQuery, terms, limit)
    if (!shouldRecoverSearch(parsedQuery, direct)) return direct
    parsedQuery.approximateTerms = []
    parsedQuery.resolvedGroups?.clear()
    return rankIndexedCandidates(index.bookmarks, candidatesForGroups(true), parsedQuery, terms, limit)
  }
  const maxFrecencyBoost = getDatasetMaxFrecencyBoost(bookmarks, index)
  const isCustomSort = parsedQuery.sort === 'recent' || parsedQuery.sort === 'frequent'
  if (terms.length === 1 && !parsedQuery.phraseTerms.length && !parsedQuery.hasStructuredFilters &&
    !parsedQuery.recencyHint && !isCustomSort && maxFrecencyBoost === 0 && limit <= MAX_POPUP_SEARCH_RESULTS) {
    const term = terms[0]
    const prefixIds = index.titlePrefixTop.get(term)
    if (prefixIds?.length) {
      const prefixSet = new Set<number>(prefixIds)
      for (const id of readCompactExactTitle(index.exactTitles, term)) prefixSet.add(id)
      for (const id of readCompactExactTitle(index.exactTitles, parsedQuery.compactQuery)) prefixSet.add(id)
      const pyPrefixForLiteral = parsedQuery.compactQuery && parsedQuery.compactQuery.length <= TITLE_PREFIX_MAX_LENGTH
        ? index.titlePinyinPrefixTop.get(parsedQuery.compactQuery)
        : undefined
      if (pyPrefixForLiteral) {
        for (const id of pyPrefixForLiteral) prefixSet.add(id)
      }
      const prefix = [...prefixSet]
      const prefixResults = rankIndexedCandidates(index.bookmarks, prefix, parsedQuery, terms, limit)
      // Prefixes retain their best title/host evidence, not just the newest IDs.
      // Exact raw/compact/pinyin titles are checked separately. The other tiers,
      // including bounded corroboration, cannot reach the raw-prefix floor.
      if (prefixResults.length >= limit && prefixResults[limit - 1].score >= 2920) return prefixResults
    } else if (
      term.length <= TITLE_PREFIX_MAX_LENGTH &&
      !index.titleAltPrefixSet.has(term) &&
      (!parsedQuery.compactQuery || !index.titleAltPrefixSet.has(parsedQuery.compactQuery))
    ) {
      const pyKey = parsedQuery.compactQuery || term
      const pyPrefixIds = pyKey.length <= TITLE_PREFIX_MAX_LENGTH ? index.titlePinyinPrefixTop.get(pyKey) : undefined
      if (pyPrefixIds?.length) {
        const pySet = new Set<number>(pyPrefixIds)
        for (const id of readCompactExactTitle(index.exactTitles, term)) pySet.add(id)
        for (const id of readCompactExactTitle(index.exactTitles, pyKey)) pySet.add(id)
        const pyResults = rankIndexedCandidates(index.bookmarks, [...pySet], parsedQuery, terms, limit)
        // Without literal or compact title prefixes, any candidate outside
        // exactTitles + titlePinyinPrefixTop is capped at substring + term + domain = 2280.
        if (pyResults.length >= limit && pyResults[limit - 1].score > 2280) return pyResults
      }
    }
  }
  const excludedPostings = parsedQuery.excludedTerms.length
    ? parsedQuery.excludedTerms.map(term => getTermPostings(index, term))
    : undefined
  if (terms.length && !isCustomSort) {
    const titleLists = terms.map(term => getTitleTermPostings(index, term))
    const titleCandidates = intersectPostingLists(titleLists)
    let titleResults: RankedSearchBookmark[]
    if (terms.length === 1 && titleCandidates.length > limit * 2) {
      const term = terms[0]
      const exactSet = new Set<number>()
      for (const id of readCompactExactTitle(index.exactTitles, term)) exactSet.add(id)
      if (!parsedQuery.phraseTerms.length && parsedQuery.compactQuery) {
        for (const id of readCompactExactTitle(index.exactTitles, parsedQuery.compactQuery)) exactSet.add(id)
      }
      const hasLiteralPrefix = term.length > TITLE_PREFIX_MAX_LENGTH || index.titlePrefixTop.has(term)
      const compactKey = parsedQuery.phraseTerms.length ? '' : parsedQuery.compactQuery
      const hasAltPrefix = Boolean(compactKey) && (
        compactKey.length > TITLE_PREFIX_MAX_LENGTH ||
        index.titleAltPrefixSet.has(compactKey)
      )
      const hasPinyinPrefix = Boolean(compactKey) && (
        compactKey.length > TITLE_PREFIX_MAX_LENGTH ||
        index.titlePinyinPrefixTop.has(compactKey)
      )
      const maxNonExactTitleBase = hasPinyinPrefix ? 3600 : hasLiteralPrefix ? 2640 : hasAltPrefix ? 2240 : 1640
      const nonExactCeiling = maxNonExactTitleBase + 320 + MAX_TITLE_DOMAIN_BOOST + (parsedQuery.recencyHint ? 120 : 0) + maxFrecencyBoost
      if (exactSet.size === 0) {
        titleResults = rankIndexedCandidates(index.bookmarks, titleCandidates, parsedQuery, terms, limit, {
          nonExactScoreCeiling: nonExactCeiling,
          excludedPostings,
          hasAltPrefix
        })
      } else {
        const exactIds = [...exactSet].sort((a, b) => a - b)
        const exactRanked = rankIndexedCandidates(index.bookmarks, exactIds, parsedQuery, terms, limit, {
          excludedPostings
        })
        if (exactRanked.length >= limit && exactRanked[limit - 1].score > nonExactCeiling) {
          titleResults = exactRanked
        } else {
          const restRanked = rankIndexedCandidates(index.bookmarks, titleCandidates, parsedQuery, terms, limit, {
            nonExactScoreCeiling: nonExactCeiling,
            precheckedIds: exactSet,
            excludedPostings,
            hasAltPrefix
          })
          const merged = createTopKCollector<RankedSearchBookmark>(limit, rankedComparator(parsedQuery))
          for (const item of exactRanked) merged.add(item)
          for (const item of restRanked) merged.add(item)
          titleResults = merged.sortedValues()
        }
      }
    } else {
      titleResults = rankIndexedCandidates(index.bookmarks, titleCandidates, parsedQuery, terms, limit, {
        excludedPostings
      })
    }
    const partialTitleBoost = MAX_TITLE_DOMAIN_BOOST * (terms.length - 1) / terms.length
    const otherFieldBound = 1820 + partialTitleBoost + (terms.length > 1 ? 48 : 0) + (parsedQuery.recencyHint ? 120 : 0) + maxFrecencyBoost
    if (titleResults.length >= limit && titleResults[limit - 1].score > otherFieldBound) return titleResults
  }
  let direct: RankedSearchBookmark[]
  if (terms.length === 1 && !isCustomSort && index.bodyBookmarkIds.length > 0) {
    // Two-tier light-vs-body ranking: score metadata matches first, then scan
    // body-only matches without materializing derived metadata and stop as soon
    // as the top-K heap is saturated at the exact body-only score ceiling.
    const term = terms[0]
    const lightCandidates = getLightTermPostings(index, term)
    const collector = createTopKCollector<RankedSearchBookmark>(limit, rankedComparator(parsedQuery))
    if (lightCandidates.length > 0) {
      const lightRanked = rankIndexedCandidates(index.bookmarks, lightCandidates, parsedQuery, terms, limit, {
        excludedPostings
      })
      for (const item of lightRanked) collector.add(item)
    }
    const bodyOnlyCeiling = 40 + (parsedQuery.recencyHint ? 120 : 0) + maxFrecencyBoost
    const needBody = collector.size < limit || collector.worst!.score <= bodyOnlyCeiling
    if (needBody) {
      const bodyCandidates = getBodyTermPostings(index, term)
      const hasLight = lightCandidates.length > 0
      const hasExcludedTerms = parsedQuery.excludedTerms.length > 0
      const extraPhrases = parsedQuery.phraseTerms.filter(phrase => phrase !== term)
      forEachPostingId(bodyCandidates, (bookmarkIndex) => {
        const bookmark = index.bookmarks[bookmarkIndex]
        if (collector.size >= limit) {
          const worst = collector.worst!
          if (worst.score > bodyOnlyCeiling ||
            (worst.score === bodyOnlyCeiling && compareBookmarkOrder(bookmark, worst.bookmark) >= 0)) {
            return false
          }
        }
        if (hasLight && postingContainsId(lightCandidates, bookmarkIndex)) return
        if (!matchesCheapCandidateFilters(bookmark, parsedQuery)) return
        const fullText = bookmark.fullText
        if (!fullText || !fullText.includes(term)) return
        if (extraPhrases.length && !extraPhrases.every(phrase => hasBookmarkLiteralTerm(bookmark, phrase))) return
        if (hasExcludedTerms) {
          if (excludedPostings) {
            for (let i = 0; i < excludedPostings.length; i += 1) {
              if (postingContainsId(excludedPostings[i], bookmarkIndex) &&
                hasBookmarkLiteralTerm(bookmark, parsedQuery.excludedTerms[i])) {
                return
              }
            }
          } else if (!matchesExcludedTermsFilter(bookmark, parsedQuery)) {
            return
          }
        }
        const score = 40 + (parsedQuery.recencyHint ? getBookmarkRecencyBoost(bookmark) : 0) + getBookmarkFrecencyBoost(bookmark)
        collector.add({ bookmark, score })
      })
    }
    direct = collector.sortedValues()
  } else {
    const postings = terms.map(term => getTermPostings(index, term))
    const candidates = terms.length
      ? intersectPostingLists(postings)
      : bookmarks.map((_bookmark, id) => id)
    direct = rankIndexedCandidates(index.bookmarks, candidates, parsedQuery, terms, limit, {
      excludedPostings
    })
  }
  if (!shouldRecoverSearch(parsedQuery, direct)) return direct
  // Recover misspellings through a vocabulary index, including errors in the
  // first letters. Never weaken quoted phrases or any structured filters.
  const postings = terms.map(term => getTermPostings(index, term))
  parsedQuery.approximateDistances = terms.map(term =>
    parsedQuery.phraseTerms.includes(term) ? new Map<string, number>() : getApproximateIndexedTerms(index, term)
  )
  parsedQuery.approximateTerms = parsedQuery.approximateDistances.map(matches => [...matches.keys()])
  const expanded = terms.map((term, termIndex) => parsedQuery.phraseTerms.includes(term)
    ? { postings: postings[termIndex], minimumCost: Infinity }
    : getRecoveredTermPostings(index, term))
  if (!direct.length && !isCustomSort) {
    const minimumCost = Math.min(...expanded.map(term => term.minimumCost))
    parsedQuery.recoveryScoreCeiling = 1320 - minimumCost * 40 + (parsedQuery.recencyHint ? 120 : 0) + maxFrecencyBoost
  }
  return rankIndexedCandidates(index.bookmarks, intersectPostingLists(expanded.map(term => term.postings)), parsedQuery, terms, limit)
}

function getRecoveredTermPostings(index: SearchAccelerationIndex, term: string): RecoveredSearchTerm {
  const cached = index.recoveredTermCache.get(term)
  if (cached) return cached

  const lists: PostingList[] = [getTermPostings(index, term)]
  let minimumCost = Infinity
  for (const [token, cost] of getApproximateIndexedTerms(index, term)) {
    lists.push(index.tokenPostings.get(token) || [])
    minimumCost = Math.min(minimumCost, cost)
  }
  if (canRecoverTitleTerm(term)) {
    const titleCandidates = intersectPostingLists([...new Set(term)].map(char => {
      const key = char.length === 1
        ? packUnified1Key(char.charCodeAt(0))
        : packUnified2Key(char.charCodeAt(0), char.charCodeAt(1))
      return index.titlePostings.get(key) || []
    }))
    if (/^[a-z][a-z0-9]*$/.test(term)) {
      // Abbreviations use at least two words. Keep this cheap bound instead of
      // validating every possible abbreviation on a first, uncached query.
      lists.push(titleCandidates)
      if (titleCandidates.length) minimumCost = Math.min(minimumCost, 2)
    } else {
      const recoveredTitles: number[] = []
      forEachPostingId(titleCandidates, (id) => {
        const bookmark = index.bookmarks[id]
        const derived = getBookmarkDerived(bookmark)
        // Literal titles already have postings and pay no recovery cost.
        if (derived.compactFields[0].value.includes(term)) return
        const cost = chineseTitleFragmentCost(derived.compactFields[0].value, term)
        if (cost === null) return
        recoveredTitles.push(id)
        minimumCost = Math.min(minimumCost, cost)
      })
      lists.push(recoveredTitles)
    }
  }
  const recovered = { postings: mergePostingLists(lists), minimumCost }
  // Cache term expansion, not final query results: filters, combinations and
  // ranking still run for each request. Bound both entry count and retained IDs.
  if (recovered.postings.length <= RECOVERED_POSTING_CACHE_BUDGET) {
    index.recoveredTermCache.set(term, recovered)
    index.recoveredPostingCount += recovered.postings.length
    while (index.recoveredTermCache.size > INDEXED_TERM_CACHE_LIMIT ||
      index.recoveredPostingCount > RECOVERED_POSTING_CACHE_BUDGET) {
      const oldest = index.recoveredTermCache.keys().next().value!
      index.recoveredPostingCount -= index.recoveredTermCache.get(oldest)!.postings.length
      index.recoveredTermCache.delete(oldest)
    }
  }
  return recovered
}

function getTitleTermPostings(index: SearchAccelerationIndex, term: string): PostingList {
  const cached = index.titleTermCache.get(term)
  if (cached) return cached
  const compact = getCompactTerm(term)
  const raw = getUnifiedGramPostings(index.titlePostings, term)
  const postings = compact && compact !== term
    ? mergePostingLists([raw, getUnifiedGramPostings(index.titlePostings, compact)])
    : raw
  index.titleTermCache.set(term, postings)
  prunePostingCache(index.titleTermCache)
  return postings
}

function intersectPostingLists(postingLists: PostingList[]): PostingList {
  if (!postingLists.length) return []
  if (postingLists.length === 1) return postingLists[0]

  const arrays: ArrayPostingList[] = []
  const bitsets: CompactBitsetPosting[] = []
  for (let i = 0; i < postingLists.length; i += 1) {
    const list = postingLists[i]
    if (!list.length) return []
    if (isBitsetPosting(list)) bitsets.push(list)
    else arrays.push(list)
  }

  if (arrays.length === 0) {
    // Bitset-only intersection: tight bitwise AND loop.
    bitsets.sort((a, b) => a.length - b.length)
    let wordCount = bitsets[0].words.length
    for (let i = 1; i < bitsets.length; i += 1) {
      if (bitsets[i].words.length < wordCount) wordCount = bitsets[i].words.length
    }
    const out = new Uint32Array(wordCount)
    let count = 0
    for (let w = 0; w < wordCount; w += 1) {
      let word = bitsets[0].words[w]
      for (let b = 1; b < bitsets.length && word !== 0; b += 1) {
        word &= bitsets[b].words[w]
      }
      out[w] = word
      if (word !== 0) count += popcount32(word)
    }
    if (count === 0) return []
    if (count <= wordCount) {
      const sparse: number[] = []
      for (let w = 0; w < wordCount; w += 1) {
        let word = out[w]
        const base = w << 5
        while (word !== 0) {
          const lsb = word & -word
          sparse.push(base | (31 - Math.clz32(lsb)))
          word ^= lsb
        }
      }
      return sparse
    }
    return { isBitset: true, words: out, length: count }
  }

  arrays.sort((left, right) => left.length - right.length)
  const firstPostings = arrays[0]
  const remainingArrays = arrays.slice(1)
  const intersections: number[] = []
  const cursors = remainingArrays.length ? new Int32Array(remainingArrays.length) : null

  for (let idx = 0; idx < firstPostings.length; idx += 1) {
    const bookmarkIndex = firstPostings[idx]
    let matches = true
    if (bitsets.length) {
      const wordIdx = bookmarkIndex >>> 5
      const bitMask = 1 << (bookmarkIndex & 31)
      for (let b = 0; b < bitsets.length; b += 1) {
        const words = bitsets[b].words
        if (wordIdx >= words.length || (words[wordIdx] & bitMask) === 0) {
          matches = false
          break
        }
      }
      if (!matches) continue
    }
    if (cursors) {
      for (let listIndex = 0; listIndex < remainingArrays.length; listIndex += 1) {
        const postings = remainingArrays[listIndex]
        let cursor = cursors[listIndex]
        const postingsLen = postings.length
        // Gallop / binary search when the target list is much larger than remaining scan.
        if (cursor < postingsLen && postings[cursor] < bookmarkIndex) {
          if (postingsLen - cursor > 32) {
            let step = 1
            let hi = cursor + step
            while (hi < postingsLen && postings[hi] < bookmarkIndex) {
              cursor = hi
              step <<= 1
              hi = cursor + step
            }
            let lo = cursor + 1
            hi = Math.min(hi, postingsLen - 1)
            while (lo <= hi) {
              const mid = (lo + hi) >>> 1
              if (postings[mid] < bookmarkIndex) lo = mid + 1
              else hi = mid - 1
            }
            cursor = lo
          } else {
            while (cursor < postingsLen && postings[cursor] < bookmarkIndex) {
              cursor += 1
            }
          }
        }
        cursors[listIndex] = cursor
        if (cursor >= postingsLen || postings[cursor] !== bookmarkIndex) {
          matches = false
          break
        }
      }
    }
    if (matches) {
      intersections.push(bookmarkIndex)
    }
  }

  return intersections
}

function getLightTermPostings(index: SearchAccelerationIndex, term: string): PostingList {
  const cached = index.lightTermPostingCache.get(term)
  if (cached) return cached
  const compact = getCompactTerm(term)
  const raw = getSplitGramPostings(index.gramPostings, index.shortPostings, term)
  const postings = compact && compact !== term
    ? mergePostingLists([raw, getSplitGramPostings(index.gramPostings, index.shortPostings, compact)])
    : raw
  index.lightTermPostingCache.set(term, postings)
  prunePostingCache(index.lightTermPostingCache)
  return postings
}

function getBodyTermPostings(index: SearchAccelerationIndex, text: string): PostingList {
  const len = text.length
  if (!len || !index.bodyBookmarkIds.length) return []
  const cached = index.bodyTermPostingCache.get(text)
  if (cached) return cached
  let result: PostingList
  if (len === 1) {
    result = index.bodyCharPostings.get(text.charCodeAt(0)) || []
  } else if (len === 2) {
    const c0 = text.charCodeAt(0)
    const c1 = text.charCodeAt(1)
    const list0 = index.bodyCharPostings.get(c0)
    if (!list0) {
      result = []
    } else if (c0 === c1) {
      result = list0
    } else {
      const list1 = index.bodyCharPostings.get(c1)
      result = list1 ? (list0 === list1 ? list0 : intersectPostingLists([list0, list1])) : []
    }
  } else {
    result = getTrigramOnlyPostings(index.bodyPostings, text)
  }
  index.bodyTermPostingCache.set(text, result)
  prunePostingCache(index.bodyTermPostingCache)
  return result
}

function getTermPostings(index: SearchAccelerationIndex, term: string): PostingList {
  const cached = index.termPostingCache.get(term)
  if (cached) return cached
  const compact = getCompactTerm(term)
  const raw = getTextPostings(index, term)
  const postings = compact && compact !== term
    ? mergePostingLists([raw, getTextPostings(index, compact)])
    : raw
  index.termPostingCache.set(term, postings)
  prunePostingCache(index.termPostingCache)
  return postings
}

function getTextPostings(index: SearchAccelerationIndex, text: string): PostingList {
  return mergePostingLists([
    getSplitGramPostings(index.gramPostings, index.shortPostings, text),
    getBodyTermPostings(index, text)
  ])
}

function getTrigramOnlyPostings(grams: Map<number, PostingList>, text: string): PostingList {
  const len = text.length
  if (len < 3) return []
  const lists: PostingList[] = []
  const seen = new Set<number>()
  let c0 = text.charCodeAt(0)
  let c1 = text.charCodeAt(1)
  for (let i = 2; i < len; i += 1) {
    const c2 = text.charCodeAt(i)
    const key = packTrigramKey(c0, c1, c2)
    c0 = c1
    c1 = c2
    if (seen.has(key)) continue
    seen.add(key)
    const list = grams.get(key)
    if (!list) return []
    if (lists.indexOf(list) === -1) lists.push(list)
  }
  return intersectPostingLists(lists)
}

function getSplitGramPostings(
  grams: Map<number, PostingList>,
  shorts: Map<number, PostingList>,
  text: string
): PostingList {
  const len = text.length
  if (!len) return []
  if (len === 1) return shorts.get(packShort1Key(text.charCodeAt(0))) || []
  if (len === 2) return shorts.get(packShort2Key(text.charCodeAt(0), text.charCodeAt(1))) || []
  return getTrigramOnlyPostings(grams, text)
}

function getUnifiedGramPostings(postings: Map<number, PostingList>, text: string): PostingList {
  const len = text.length
  if (!len) return []
  if (len === 1) return postings.get(packUnified1Key(text.charCodeAt(0))) || []
  if (len === 2) return postings.get(packUnified2Key(text.charCodeAt(0), text.charCodeAt(1))) || []
  const lists: PostingList[] = []
  const seen = new Set<number>()
  let c0 = text.charCodeAt(0)
  let c1 = text.charCodeAt(1)
  for (let i = 2; i < len; i += 1) {
    const c2 = text.charCodeAt(i)
    const key = packUnified3Key(c0, c1, c2)
    c0 = c1
    c1 = c2
    if (seen.has(key)) continue
    seen.add(key)
    const list = postings.get(key)
    if (!list) return []
    if (lists.indexOf(list) === -1) lists.push(list)
  }
  return intersectPostingLists(lists)
}

function mergeTwoBitsets(a: CompactBitsetPosting, b: CompactBitsetPosting): CompactBitsetPosting {
  const maxLen = Math.max(a.words.length, b.words.length)
  const out = new Uint32Array(maxLen)
  let count = 0
  for (let w = 0; w < maxLen; w += 1) {
    const word = (w < a.words.length ? a.words[w] : 0) | (w < b.words.length ? b.words[w] : 0)
    out[w] = word
    if (word !== 0) count += popcount32(word)
  }
  return { isBitset: true, words: out, length: count }
}

function mergeBitsetAndArray(bitset: CompactBitsetPosting, array: ArrayPostingList): CompactBitsetPosting {
  const maxId = array.length ? array[array.length - 1] : 0
  const neededWords = Math.max(bitset.words.length, (maxId >>> 5) + 1)
  const out = new Uint32Array(neededWords)
  out.set(bitset.words)
  let added = 0
  for (let i = 0; i < array.length; i += 1) {
    const id = array[i]
    const w = id >>> 5
    const bit = 1 << (id & 31)
    if ((out[w] & bit) === 0) {
      out[w] |= bit
      added += 1
    }
  }
  return { isBitset: true, words: out, length: bitset.length + added }
}

function mergeTwoSortedPostings(a: PostingList, b: PostingList): PostingList {
  if (isBitsetPosting(a)) {
    return isBitsetPosting(b) ? mergeTwoBitsets(a, b) : mergeBitsetAndArray(a, b)
  }
  if (isBitsetPosting(b)) {
    return mergeBitsetAndArray(b, a)
  }
  const out: number[] = []
  let i = 0
  let j = 0
  const lenA = a.length
  const lenB = b.length
  while (i < lenA && j < lenB) {
    const va = a[i]
    const vb = b[j]
    if (va < vb) {
      out.push(va)
      i += 1
    } else if (vb < va) {
      out.push(vb)
      j += 1
    } else {
      out.push(va)
      i += 1
      j += 1
    }
  }
  while (i < lenA) out.push(a[i++])
  while (j < lenB) out.push(b[j++])
  return out
}

function mergePostingLists(lists: PostingList[]): PostingList {
  const nonempty = lists.filter(list => list.length)
  if (nonempty.length <= 1) return nonempty[0] || []
  if (nonempty.length === 2) return mergeTwoSortedPostings(nonempty[0], nonempty[1])
  let acc: PostingList = nonempty[0]
  for (let i = 1; i < nonempty.length; i += 1) {
    acc = mergeTwoSortedPostings(acc, nonempty[i])
  }
  return acc
}

function getApproximateIndexedTerms(index: SearchAccelerationIndex, term: string): Map<string, number> {
  if (!isApproximateLatinTerm(term) || term.length > 48) return new Map()
  const cached = index.fuzzyTermCache.get(term)
  if (cached) return cached
  const limit = getApproximateDistanceLimit(term)
  const candidates = new Set<string>()
  if (term.length - 1 <= limit * 3) {
    for (let length = term.length - limit; length <= term.length + limit; length++) {
      for (const token of index.tokensByLength.get(length) || []) candidates.add(token)
    }
  }
  for (let offset = 0; offset + 2 <= term.length; offset++) {
    for (const token of index.tokenGrams.get(term.slice(offset, offset + 2)) || []) candidates.add(token)
  }
  const matches = new Map<string, number>()
  for (const token of candidates) {
    const cost = getApproximateTokenCost(term, token)
    if (cost !== null) matches.set(token, cost)
  }
  index.fuzzyTermCache.set(term, matches)
  prunePostingCache(index.fuzzyTermCache)
  return matches
}

function prunePostingCache<T>(cache: Map<string, T>): void {
  while (cache.size > INDEXED_TERM_CACHE_LIMIT) {
    const oldestKey = cache.keys().next().value
    if (!oldestKey) {
      break
    }
    cache.delete(oldestKey)
  }
}

function matchesCheapCandidateFilters(
  bookmark: PopupSearchBookmark,
  parsedQuery: ParsedPopupSearchQuery
): boolean {
  if (!parsedQuery.hasStructuredFilters) {
    return true
  }

  if (parsedQuery.siteFilters.length) {
    const key = bookmark.domain || bookmark.normalizedUrl
    let matches = parsedQuery.siteMatchCache.get(key)
    if (matches === undefined) {
      matches = parsedQuery.siteFilters.some(filter => matchesSearchSiteFilter(filter, bookmark.domain || '', bookmark.normalizedUrl))
      parsedQuery.siteMatchCache.set(key, matches)
    }
    if (!matches) return false
  }
  const excludedSiteFilters = parsedQuery.excludedSiteFilters ?? []
  if (excludedSiteFilters.length) {
    const key = bookmark.domain || bookmark.normalizedUrl
    let excluded = parsedQuery.excludedSiteMatchCache.get(key)
    if (excluded === undefined) {
      excluded = excludedSiteFilters.some(filter => matchesSearchSiteFilter(filter, bookmark.domain || '', bookmark.normalizedUrl))
      parsedQuery.excludedSiteMatchCache.set(key, excluded)
    }
    if (excluded) return false
  }
  if (parsedQuery.urlFilters.length && !parsedQuery.urlFilters.some(filter => bookmark.normalizedUrl.includes(filter))) return false
  if (parsedQuery.folderFilters.length && !parsedQuery.folderFilters.some(filter => bookmark.normalizedPath.includes(filter))) return false
  const excludedFolderFilters = parsedQuery.excludedFolderFilters ?? []
  if (excludedFolderFilters.length && excludedFolderFilters.some(filter => bookmark.normalizedPath.includes(filter))) return false
  if (parsedQuery.typeFilters.length && !parsedQuery.typeFilters.some(filter => bookmark.tagContentType.includes(filter))) return false
  const tagFilters = parsedQuery.tagFilters ?? []
  const hasFilters = parsedQuery.hasFilters ?? []
  const excludedTagFilters = parsedQuery.excludedTagFilters ?? []
  const excludedHasFilters = parsedQuery.excludedHasFilters ?? []
  if (
    tagFilters.length ||
    excludedTagFilters.length ||
    hasFilters.includes('tags') ||
    hasFilters.includes('untagged') ||
    excludedHasFilters.includes('tags') ||
    excludedHasFilters.includes('untagged')
  ) {
    const effectiveTags = bookmark.tagTags.map((tag) => tag.replace(/^#+/, '').trim()).filter(Boolean)
    if (tagFilters.length && !tagFilters.every(filter => effectiveTags.some(tag => tag.includes(filter)))) return false
    if (excludedTagFilters.length && excludedTagFilters.some(filter => effectiveTags.some(tag => tag.includes(filter)))) return false
    if (hasFilters.includes('tags') && effectiveTags.length === 0) return false
    if (hasFilters.includes('untagged') && effectiveTags.length > 0) return false
    if (excludedHasFilters.includes('tags') && effectiveTags.length > 0) return false
    if (excludedHasFilters.includes('untagged') && effectiveTags.length === 0) return false
  }
  if (hasFilters.includes('notes') && !bookmark.tagNotes.trim()) return false
  if (excludedHasFilters.includes('notes') && Boolean(bookmark.tagNotes.trim())) return false
  if (hasFilters.includes('open') && !bookmark.openTab) return false
  if (excludedHasFilters.includes('open') && Boolean(bookmark.openTab)) return false
  if (hasFilters.includes('snapshot') && !bookmark.hasSnapshot) return false
  if (excludedHasFilters.includes('snapshot') && Boolean(bookmark.hasSnapshot)) return false
  if (hasFilters.includes('highlights') && !bookmark.hasHighlights) return false
  if (excludedHasFilters.includes('highlights') && Boolean(bookmark.hasHighlights)) return false
  if (hasFilters.includes('reminder') && !bookmark.hasReminder) return false
  if (excludedHasFilters.includes('reminder') && Boolean(bookmark.hasReminder)) return false
  if (hasFilters.includes('read-later') && !bookmark.inReadLater) return false
  if (excludedHasFilters.includes('read-later') && Boolean(bookmark.inReadLater)) return false
  if (hasFilters.includes('duplicate') && !bookmark.isDuplicate) return false
  if (excludedHasFilters.includes('duplicate') && Boolean(bookmark.isDuplicate)) return false
  if (hasFilters.includes('broken') && !bookmark.isBroken) return false
  if (excludedHasFilters.includes('broken') && Boolean(bookmark.isBroken)) return false
  if (parsedQuery.dateRange) {
    const date = Number(bookmark.dateAdded)
    if (!Number.isFinite(date) || date < parsedQuery.dateRange.from || date >= parsedQuery.dateRange.to) return false
  }
  return true
}

function matchesExcludedTermsFilter(
  bookmark: PopupSearchBookmark,
  parsedQuery: ParsedPopupSearchQuery
): boolean {
  return !parsedQuery.excludedTerms.some(term => hasBookmarkLiteralTerm(bookmark, term))
}

function matchesSearchCandidateFilters(
  bookmark: PopupSearchBookmark,
  parsedQuery: ParsedPopupSearchQuery
): boolean {
  return matchesCheapCandidateFilters(bookmark, parsedQuery) &&
    matchesExcludedTermsFilter(bookmark, parsedQuery)
}

function getBookmarkSearchText(bookmark: PopupSearchBookmark): string {
  return bookmark.searchText || `${bookmark.normalizedTitle} ${bookmark.normalizedUrl}`
}

function getBookmarkLiteralSearchText(bookmark: PopupSearchBookmark): string {
  return bookmark.pinyinBaseSearchText ?? getBookmarkSearchText(bookmark)
}

function hasBookmarkLiteralTerm(bookmark: PopupSearchBookmark, term: string): boolean {
  return getBookmarkLiteralSearchText(bookmark).includes(term) || Boolean(bookmark.fullText?.includes(term))
}

function matchesSearchCandidateText(bookmark: PopupSearchBookmark, term: string): boolean {
  if (!term) {
    return true
  }

  if (hasBookmarkLiteralTerm(bookmark, term)) {
    return true
  }

  const compactTerm = getCompactTerm(term)
  if (!compactTerm) {
    return false
  }

  const derived = getBookmarkDerived(bookmark)
  return derived.compactSearchText.includes(compactTerm) ||
    derived.titlePinyinFields.some(field => findPinyinMatchIndex(field.value, compactTerm, field.pinyinStarts!) >= 0) ||
    derived.contextPinyinFields.some(field => findPinyinMatchIndex(field.value, compactTerm, field.pinyinStarts!) >= 0)
}

function getBoundaryMatchBonus(text: string, index: number, length: number, maxBonus: number): number {
  if (!text || !Number.isFinite(index) || !Number.isFinite(length) || maxBonus <= 0) {
    return 0
  }

  const start = Math.max(0, index)
  const end = Math.max(start, index + length)
  const leftBoundary = start <= 0 || isSearchBoundaryChar(text[start - 1] || '')
  const rightBoundary = end >= text.length || isSearchBoundaryChar(text[end] || '')

  if (leftBoundary && rightBoundary) {
    return maxBonus
  }
  if (leftBoundary || rightBoundary) {
    return Math.round(maxBonus * 0.6)
  }
  return 0
}

function isSearchBoundaryChar(value: string): boolean {
  return !/[a-z0-9]/i.test(value)
}

function scoreOrderedTermProximity(text: string, terms: string[]): number {
  const orderedTerms = terms
  if (!text || orderedTerms.length < 2) {
    return 0
  }

  let searchStart = 0
  let firstIndex = -1
  let lastEnd = -1

  for (const term of orderedTerms) {
    const index = text.indexOf(term, searchStart)
    if (index === -1) {
      return 0
    }

    if (firstIndex === -1) {
      firstIndex = index
    }
    lastEnd = index + term.length
    searchStart = index + term.length
  }

  const span = Math.max(1, lastEnd - firstIndex)
  return Math.max(0, 48 - Math.min(span, 48))
}

function compareSearchResults(left: PopupSearchResult, right: PopupSearchResult): number {
  if (right.score !== left.score) {
    return right.score - left.score
  }

  return compareBookmarkOrder(left, right)
}

function compareBookmarkOrder(left: PopupSearchBookmark, right: PopupSearchBookmark): number {
  const dateDelta = Number(right.dateAdded || 0) - Number(left.dateAdded || 0)
  if (dateDelta !== 0) {
    return dateDelta
  }

  if (left.title.length !== right.title.length) {
    return left.title.length - right.title.length
  }

  const pathOrder = searchPathCollator.compare(left.path, right.path)
  if (pathOrder) return pathOrder
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

function assertSearchActive(options: CooperativeSearchOptions): void {
  if (!options.isActive()) {
    throw new Error('search-cancelled')
  }
}

function yieldSearchWork(options: CooperativeSearchOptions): Promise<unknown> {
  if (options.yieldWork) {
    return options.yieldWork()
  }

  return yieldSearchTask()
}
