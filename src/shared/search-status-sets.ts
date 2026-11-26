import { parseBookmarkNotesBlocks } from './bookmark-highlights.js'
import {
  BOOKMARK_REMINDERS_STORAGE_KEY,
  buildReminderUrlMatchKey,
  normalizeBookmarkRemindersState
} from './bookmark-reminders.js'
import { STORAGE_KEYS } from './constants.js'
import { loadContentSnapshotIndex, normalizeContentSnapshotIndex } from './content-snapshot-search.js'
import {
  READ_LATER_STORAGE_KEY,
  normalizeReadLaterState,
  normalizeReadLaterUrl
} from './read-later.js'
import { isSearchContentForBookmark } from './search/content-identity.js'
import { parseSearchQuery, type ParsedSearchQuery, type SearchHasFilter } from './search-query.js'
import { getLocalStorage } from './storage.js'
import { extractUrlIdentity } from './text.js'
import { cleanTrackingUrl } from './url-cleaner.js'

export interface BookmarkSearchStatusTarget {
  id: string
  url?: string
}

export interface BookmarkSearchStatusSets {
  snapshotIds: ReadonlySet<string>
  reminderIds: ReadonlySet<string>
  readLaterIds: ReadonlySet<string>
  brokenIds: ReadonlySet<string>
  duplicateIds: ReadonlySet<string>
}

export const EMPTY_BOOKMARK_SEARCH_STATUS_SETS: BookmarkSearchStatusSets = {
  snapshotIds: new Set<string>(),
  reminderIds: new Set<string>(),
  readLaterIds: new Set<string>(),
  brokenIds: new Set<string>(),
  duplicateIds: new Set<string>()
}

const STATUS_SET_FILTERS = new Set<SearchHasFilter>(['snapshot', 'reminder', 'read-later', 'broken', 'duplicate'])

export function bookmarkHasHighlightClips(rawNotes: unknown): boolean {
  const text = String(rawNotes ?? '')
  if (!text.trim()) return false
  return parseBookmarkNotesBlocks(text).clips.length > 0
}

export function queryUsesStatusSetsFilter(
  parsed: Pick<ParsedSearchQuery, 'hasFilters' | 'excludedHasFilters'>
): boolean {
  for (const filter of parsed.hasFilters || []) {
    if (STATUS_SET_FILTERS.has(filter)) return true
  }
  for (const filter of parsed.excludedHasFilters || []) {
    if (STATUS_SET_FILTERS.has(filter)) return true
  }
  return false
}

const QUERY_TOKEN_PATTERN = /[^\s"'“”‘’]*(?:"[^"]*"|'[^']*'|“[^”]*”|‘[^’]*’)[^\s"'“”‘’]*|\S+/g

export function toggleSearchHasFilterInQuery(
  currentQuery: string,
  targetFilter: SearchHasFilter,
  canonicalToken: string
): string {
  const trimmed = String(currentQuery || '').trim()
  const parsed = parseSearchQuery(trimmed)
  if (parsed.hasFilters.includes(targetFilter)) {
    const tokens = trimmed.match(QUERY_TOKEN_PATTERN) || []
    const kept: string[] = []
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index]
      if (parseSearchQuery(token).hasFilters.includes(targetFilter)) {
        continue
      }
      if (
        /[:：]$/.test(token) &&
        index + 1 < tokens.length &&
        parseSearchQuery(`${token} ${tokens[index + 1]}`).hasFilters.includes(targetFilter)
      ) {
        index += 1
        continue
      }
      kept.push(token)
    }
    return kept.join(' ')
  }
  return trimmed ? `${trimmed} ${canonicalToken}` : canonicalToken
}

function buildCanonicalDuplicateKey(rawUrl: unknown): string {
  const trimmed = String(rawUrl ?? '').trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
  } catch {
    return ''
  }
  const cleaned = cleanTrackingUrl(trimmed).cleanedUrl
  return extractUrlIdentity(cleaned).duplicateKey
}

export function collectCanonicalDuplicateBookmarkIds(
  bookmarks: readonly BookmarkSearchStatusTarget[]
): Set<string> {
  const grouped = new Map<string, string[]>()
  for (const bookmark of bookmarks) {
    const id = String(bookmark?.id || '').trim()
    if (!id) continue
    const key = buildCanonicalDuplicateKey(bookmark.url)
    if (!key) continue
    const ids = grouped.get(key)
    if (ids) ids.push(id)
    else grouped.set(key, [id])
  }
  const duplicates = new Set<string>()
  for (const ids of grouped.values()) {
    if (ids.length < 2) continue
    for (const id of ids) duplicates.add(id)
  }
  return duplicates
}

export function collectSnapshotBookmarkIds(
  rawSnapshotIndex: unknown,
  bookmarks?: readonly BookmarkSearchStatusTarget[]
): Set<string> {
  const normalized = normalizeContentSnapshotIndex(rawSnapshotIndex)
  const snapshotIds = new Set<string>()
  if (!bookmarks) {
    for (const [bookmarkId, record] of Object.entries(normalized.records)) {
      if (record.snapshotId && bookmarkId) snapshotIds.add(bookmarkId)
    }
    return snapshotIds
  }
  for (const bookmark of bookmarks) {
    const id = String(bookmark?.id || '').trim()
    if (!id) continue
    const record = normalized.records[id]
    if (!record?.snapshotId) continue
    if (!bookmark.url || isSearchContentForBookmark({ url: bookmark.url }, record)) {
      snapshotIds.add(id)
    }
  }
  return snapshotIds
}

export function collectReminderBookmarkIds(
  rawRemindersState: unknown,
  bookmarks: readonly BookmarkSearchStatusTarget[]
): Set<string> {
  const normalized = normalizeBookmarkRemindersState(rawRemindersState)
  const directIds = new Set<string>()
  const urlKeys = new Set<string>()
  const canonicalKeys = new Set<string>()
  for (const item of normalized.items) {
    if (item.status !== 'pending') continue
    if (item.bookmarkId) directIds.add(item.bookmarkId)
    const urlKey = buildReminderUrlMatchKey(item.url)
    if (urlKey) urlKeys.add(urlKey)
    const canonicalKey = buildCanonicalDuplicateKey(item.url)
    if (canonicalKey) canonicalKeys.add(canonicalKey)
  }
  const matched = new Set<string>()
  if (!directIds.size && !urlKeys.size && !canonicalKeys.size) return matched
  for (const bookmark of bookmarks) {
    const id = String(bookmark?.id || '').trim()
    if (!id) continue
    if (directIds.has(id)) {
      matched.add(id)
      continue
    }
    const urlKey = bookmark.url ? buildReminderUrlMatchKey(bookmark.url) : ''
    if (urlKey && urlKeys.has(urlKey)) {
      matched.add(id)
      continue
    }
    const canonicalKey = bookmark.url ? buildCanonicalDuplicateKey(bookmark.url) : ''
    if (canonicalKey && canonicalKeys.has(canonicalKey)) {
      matched.add(id)
    }
  }
  return matched
}

function isBrokenEntryStatus(status: unknown): boolean {
  const normalized = String(status ?? '').trim().toLowerCase()
  return normalized === 'failed' || normalized === 'broken'
}

export function collectBrokenBookmarkIds(
  rawDetectionHistory: unknown,
  rawPendingResults?: unknown
): Set<string> {
  const brokenIds = new Set<string>()
  const runs = Array.isArray(rawDetectionHistory)
    ? rawDetectionHistory
    : rawDetectionHistory && typeof rawDetectionHistory === 'object' && Array.isArray((rawDetectionHistory as { runs?: unknown }).runs)
      ? (rawDetectionHistory as { runs: unknown[] }).runs
      : []

  let latestRun: Record<string, unknown> | null = null
  let latestCompletedAt = Number.NEGATIVE_INFINITY
  for (const candidate of runs) {
    if (!candidate || typeof candidate !== 'object') continue
    const run = candidate as Record<string, unknown>
    const completedAt = Number(run.completedAt) || 0
    if (!latestRun || completedAt > latestCompletedAt) {
      latestRun = run
      latestCompletedAt = completedAt
    }
  }

  if (latestRun) {
    const recovered = new Set<string>()
    if (Array.isArray(latestRun.recoveredResults)) {
      for (const entry of latestRun.recoveredResults) {
        const id = String((entry as { id?: unknown })?.id || '').trim()
        if (id) recovered.add(id)
      }
    }
    if (Array.isArray(latestRun.results)) {
      for (const entry of latestRun.results) {
        if (!entry || typeof entry !== 'object') continue
        const item = entry as { id?: unknown; status?: unknown }
        const id = String(item.id || '').trim()
        if (id && isBrokenEntryStatus(item.status) && !recovered.has(id)) {
          brokenIds.add(id)
        }
      }
    }
  }

  const pendingEntries = Array.isArray(rawPendingResults)
    ? rawPendingResults
    : rawPendingResults && typeof rawPendingResults === 'object' && Array.isArray((rawPendingResults as { results?: unknown }).results)
      ? (rawPendingResults as { results: unknown[] }).results
      : []
  for (const entry of pendingEntries) {
    if (!entry || typeof entry !== 'object') continue
    const item = entry as { id?: unknown; status?: unknown }
    const id = String(item.id || '').trim()
    if (id && isBrokenEntryStatus(item.status)) {
      brokenIds.add(id)
    }
  }
  return brokenIds
}

export function collectReadLaterBookmarkIds(
  rawReadLaterState: unknown,
  bookmarks: readonly BookmarkSearchStatusTarget[]
): Set<string> {
  const normalized = normalizeReadLaterState(rawReadLaterState)
  const directIds = new Set<string>()
  const canonicalKeys = new Set<string>()
  const duplicateKeys = new Set<string>()
  for (const item of normalized.items) {
    if (item.readAt !== null) continue
    if (item.bookmarkId) directIds.add(item.bookmarkId)
    const canonical = normalizeReadLaterUrl(item.url)?.canonicalKey
    if (canonical) canonicalKeys.add(canonical)
    const duplicateKey = buildCanonicalDuplicateKey(item.url)
    if (duplicateKey) duplicateKeys.add(duplicateKey)
  }
  const matched = new Set<string>()
  if (!directIds.size && !canonicalKeys.size && !duplicateKeys.size) return matched
  for (const bookmark of bookmarks) {
    const id = String(bookmark?.id || '').trim()
    if (!id) continue
    if (directIds.has(id)) {
      matched.add(id)
      continue
    }
    const canonical = bookmark.url ? normalizeReadLaterUrl(bookmark.url)?.canonicalKey : ''
    if (canonical && canonicalKeys.has(canonical)) {
      matched.add(id)
      continue
    }
    const duplicateKey = bookmark.url ? buildCanonicalDuplicateKey(bookmark.url) : ''
    if (duplicateKey && duplicateKeys.has(duplicateKey)) {
      matched.add(id)
    }
  }
  return matched
}

export function buildBookmarkSearchStatusSetsFromRaw(input: {
  bookmarks: readonly BookmarkSearchStatusTarget[]
  snapshotIndex?: unknown
  remindersState?: unknown
  readLaterState?: unknown
  detectionHistory?: unknown
  pendingAvailabilityResults?: unknown
}): BookmarkSearchStatusSets {
  return {
    snapshotIds: collectSnapshotBookmarkIds(input.snapshotIndex, input.bookmarks),
    reminderIds: collectReminderBookmarkIds(input.remindersState, input.bookmarks),
    readLaterIds: collectReadLaterBookmarkIds(input.readLaterState, input.bookmarks),
    brokenIds: collectBrokenBookmarkIds(input.detectionHistory, input.pendingAvailabilityResults),
    duplicateIds: collectCanonicalDuplicateBookmarkIds(input.bookmarks)
  }
}

export async function loadBookmarkSearchStatusSets(
  bookmarks: readonly BookmarkSearchStatusTarget[]
): Promise<BookmarkSearchStatusSets> {
  const [stored, snapshotIndex] = await Promise.all([
    getLocalStorage([
      STORAGE_KEYS.detectionHistory,
      STORAGE_KEYS.pendingAvailabilityResults,
      BOOKMARK_REMINDERS_STORAGE_KEY,
      READ_LATER_STORAGE_KEY
    ]),
    loadContentSnapshotIndex()
  ])
  return buildBookmarkSearchStatusSetsFromRaw({
    bookmarks,
    snapshotIndex,
    remindersState: stored[BOOKMARK_REMINDERS_STORAGE_KEY],
    readLaterState: stored[READ_LATER_STORAGE_KEY],
    detectionHistory: stored[STORAGE_KEYS.detectionHistory],
    pendingAvailabilityResults: stored[STORAGE_KEYS.pendingAvailabilityResults]
  })
}
