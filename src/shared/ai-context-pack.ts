import { parseBookmarkNotesBlocks } from './bookmark-highlights.js'
import { createMemoryCache } from './cache.js'
import {
  getEffectiveBookmarkTags,
  loadBookmarkTagIndexReadOnly,
  normalizeBookmarkTagUrl,
  type BookmarkTagIndex,
  type BookmarkTagRecord
} from './bookmark-tags.js'
import {
  loadContentSnapshotIndex,
  readContentSnapshotFullTexts,
  type ContentSnapshotIndex,
  type ContentSnapshotRecord
} from './content-snapshots.js'

export type AiContextPackPreset = 'compact' | 'research' | 'writing'
export type AiContextPackFormat = 'markdown' | 'llms-txt'

export interface AiContextPackBookmarkInput {
  id: string
  title?: string
  url: string
  path?: string
  dateAdded?: number
}

export interface AiContextPackOptions {
  preset: AiContextPackPreset
  format: AiContextPackFormat
  includeTags: boolean
  includeSummary: boolean
  includeHighlights: boolean
  includeNotes: boolean
  includeFullText: boolean
  /** 0 means unlimited */
  maxCharsPerItem: number
  exportedAt?: Date
}

export interface AiContextPackMaterials {
  tagIndex: BookmarkTagIndex
  snapshotIndex: ContentSnapshotIndex
  fullTextBySnapshotId: Map<string, string>
}

export interface AiContextPackIndexMaterials {
  tagIndex: BookmarkTagIndex
  snapshotIndex: ContentSnapshotIndex
}

export interface AiContextPackLoadProgress {
  phase: 'indexes' | 'fulltext'
  loadedFullTexts: number
  totalFullTexts: number
}

export interface LoadAiContextPackMaterialsOptions {
  includeFullText?: boolean
  signal?: AbortSignal
  chunkSize?: number
  onIndexesReady?: (info: {
    tagIndex: BookmarkTagIndex
    snapshotIndex: ContentSnapshotIndex
    totalFullTexts: number
    missingFullTexts: number
  }) => void
  onProgress?: (progress: AiContextPackLoadProgress) => void
}

export interface BuildAiContextPackInput {
  scopeLabel: string
  bookmarks: readonly AiContextPackBookmarkInput[]
  materials?: Partial<AiContextPackMaterials>
  options: AiContextPackOptions
}

export interface BuildAiContextPackAsyncOptions {
  signal?: AbortSignal
  timeSliceMs?: number
}

export interface AiContextPackStats {
  itemCount: number
  withSummaryCount: number
  withHighlightsCount: number
  withNotesCount: number
  withFullTextCount: number
  truncatedItemCount: number
  charCount: number
  estimatedTokens: number
}

export interface AiContextPackResult {
  text: string
  filename: string
  stats: AiContextPackStats
}

export interface AiContextPackPreviewResult {
  previewText: string
  truncated: boolean
  shownChars: number
  totalChars: number
}

const DEFAULT_FULL_TEXT_CHUNK_SIZE = 3
const DEFAULT_BUILD_TIME_SLICE_MS = 8

function createAbortError(): Error {
  if (typeof DOMException === 'function') {
    return new DOMException('AI 资料打包已取消', 'AbortError')
  }
  const error = new Error('AI 资料打包已取消')
  error.name = 'AbortError'
  return error
}

export function isAiContextPackAbortError(error: unknown): boolean {
  return Boolean(
    error &&
    typeof error === 'object' &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  )
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError()
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    return Promise.reject(createAbortError())
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(createAbortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

function yieldToMainThread(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError())
  }
  return new Promise<void>((resolve, reject) => {
    let settled = false
    const onAbort = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(createAbortError())
    }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, 0)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()
}

export function getAiContextPackPresetOptions(
  preset: AiContextPackPreset,
  format: AiContextPackFormat = 'markdown'
): AiContextPackOptions {
  if (preset === 'research') {
    return {
      preset,
      format,
      includeTags: true,
      includeSummary: true,
      includeHighlights: true,
      includeNotes: true,
      includeFullText: true,
      maxCharsPerItem: 4000
    }
  }
  if (preset === 'writing') {
    return {
      preset,
      format,
      includeTags: true,
      includeSummary: true,
      includeHighlights: true,
      includeNotes: true,
      includeFullText: true,
      maxCharsPerItem: 2500
    }
  }
  return {
    preset: 'compact',
    format,
    includeTags: true,
    includeSummary: true,
    includeHighlights: true,
    includeNotes: true,
    includeFullText: false,
    maxCharsPerItem: 1500
  }
}

function isCjkCodeUnit(code: number): boolean {
  return (
    (code >= 0x3400 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0xac00 && code <= 0xd7af)
  )
}

function isAsciiAlnumCodeUnit(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122)
  )
}

/**
 * Single-pass zero-allocation token estimator matching CJK code units
 * and Latin/digit word sequences without creating giant regex match arrays.
 */
export function estimateAiTokenCount(text: string): number {
  const value = String(text || '')
  const len = value.length
  if (!len) return 0

  let cjkCount = 0
  let latinWords = 0
  let inLatinWord = false

  for (let i = 0; i < len; i += 1) {
    const code = value.charCodeAt(i)
    if (isCjkCodeUnit(code)) {
      cjkCount += 1
      inLatinWord = false
    } else if (isAsciiAlnumCodeUnit(code)) {
      if (!inLatinWord) {
        latinWords += 1
        inLatinWord = true
      }
    } else if (code === 39) {
      // Preserve contractions like don't inside one Latin word.
      if (!(inLatinWord && i + 1 < len && isAsciiAlnumCodeUnit(value.charCodeAt(i + 1)))) {
        inLatinWord = false
      }
    } else {
      inLatinWord = false
    }
  }

  const remainingChars = Math.max(0, len - cjkCount - latinWords * 5)
  return Math.max(1, Math.ceil(cjkCount * 1.35 + latinWords * 1.3 + remainingChars * 0.25))
}

export function formatAiTokenCountLabel(tokens: number): string {
  const safe = Math.max(0, Math.round(Number(tokens) || 0))
  if (safe >= 1000) {
    return `${(safe / 1000).toFixed(1)}k tokens`
  }
  return `${safe} tokens`
}

function collapseInline(value: unknown): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001F\u007F\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function cleanBlockText(value: unknown): string {
  const raw = String(value ?? '')
  if (!raw) return ''
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/^[^\S\n]+|[^\S\n]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function formatDateIso(date: Date): string {
  const y = String(date.getFullYear())
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function formatDateTimeLabel(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${formatDateIso(date)} ${hh}:${mm}`
}

export function buildAiContextPackFilename(
  scopeLabel: string,
  format: AiContextPackFormat,
  now = new Date()
): string {
  const safeScope = String(scopeLabel || 'bookmarks')
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 48) || 'bookmarks'
  const ext = format === 'llms-txt' ? 'txt' : 'md'
  return `curator-ai-context-${safeScope}-${formatDateIso(now)}.${ext}`
}

export function buildAiContextPackPreview(text: string, maxChars: number): AiContextPackPreviewResult {
  const value = String(text || '')
  const totalChars = value.length
  const limit = Math.max(0, Math.floor(Number(maxChars) || 0))
  if (!limit || totalChars <= limit) {
    return {
      previewText: value,
      truncated: false,
      shownChars: totalChars,
      totalChars
    }
  }
  const rawSlice = value.slice(0, limit)
  const minKeep = Math.floor(limit * 0.75)
  const lastBreak = rawSlice.lastIndexOf('\n')
  const snapped = lastBreak >= minKeep ? rawSlice.slice(0, lastBreak).trimEnd() : rawSlice.trimEnd()
  return {
    previewText: snapped,
    truncated: snapped.length < totalChars,
    shownChars: snapped.length,
    totalChars
  }
}

const tagUrlLookupCache = new WeakMap<BookmarkTagIndex, Map<string, BookmarkTagRecord>>()
const snapshotUrlLookupCache = new WeakMap<ContentSnapshotIndex, Map<string, ContentSnapshotRecord>>()
const preCleanedFullTextMaps = new WeakSet<ReadonlyMap<string, string>>()

function getTagUrlLookup(tagIndex: BookmarkTagIndex | undefined): Map<string, BookmarkTagRecord> {
  if (!tagIndex?.records) return new Map()
  const cached = tagUrlLookupCache.get(tagIndex)
  if (cached) return cached
  const lookup = new Map<string, BookmarkTagRecord>()
  for (const record of Object.values(tagIndex.records)) {
    const key = record.normalizedUrl || normalizeBookmarkTagUrl(record.url)
    if (key && !lookup.has(key)) {
      lookup.set(key, record)
    }
  }
  tagUrlLookupCache.set(tagIndex, lookup)
  return lookup
}

function getSnapshotUrlLookup(snapshotIndex: ContentSnapshotIndex | undefined): Map<string, ContentSnapshotRecord> {
  if (!snapshotIndex?.records) return new Map()
  const cached = snapshotUrlLookupCache.get(snapshotIndex)
  if (cached) return cached
  const lookup = new Map<string, ContentSnapshotRecord>()
  for (const record of Object.values(snapshotIndex.records)) {
    const key = normalizeBookmarkTagUrl(record.finalUrl || record.url)
    if (key && !lookup.has(key)) {
      lookup.set(key, record)
    }
  }
  snapshotUrlLookupCache.set(snapshotIndex, lookup)
  return lookup
}

function findTagRecordForBookmark(
  bookmark: AiContextPackBookmarkInput,
  tagIndex: BookmarkTagIndex | undefined,
  urlLookup: Map<string, BookmarkTagRecord>
): BookmarkTagRecord | null {
  if (!tagIndex) return null
  const direct = bookmark.id ? tagIndex.records[bookmark.id] : null
  if (direct) return direct
  const normalizedUrl = normalizeBookmarkTagUrl(bookmark.url)
  return normalizedUrl ? urlLookup.get(normalizedUrl) || null : null
}

function findSnapshotForBookmark(
  bookmark: AiContextPackBookmarkInput,
  snapshotIndex: ContentSnapshotIndex | undefined,
  urlLookup: Map<string, ContentSnapshotRecord>
): ContentSnapshotRecord | null {
  if (!snapshotIndex) return null
  const direct = bookmark.id ? snapshotIndex.records[bookmark.id] : null
  if (direct) return direct
  const normalizedUrl = normalizeBookmarkTagUrl(bookmark.url)
  return normalizedUrl ? urlLookup.get(normalizedUrl) || null : null
}

function resolveSnapshotFullText(
  record: ContentSnapshotRecord | null,
  fullTextBySnapshotId?: ReadonlyMap<string, string>
): string {
  if (!record) return ''
  if (record.fullTextStorage === 'local') {
    return cleanBlockText(record.fullText || '')
  }
  if (record.fullTextStorage === 'idb') {
    const key = String(record.fullTextRef || record.snapshotId || '').trim()
    if (!key) return ''
    const raw = fullTextBySnapshotId?.get(key) || ''
    if (!raw) return ''
    if (fullTextBySnapshotId && preCleanedFullTextMaps.has(fullTextBySnapshotId)) {
      return raw
    }
    return cleanBlockText(raw)
  }
  return ''
}

const aiContextPackIndexCache = createMemoryCache<'indexes', AiContextPackIndexMaterials>({
  maxEntries: 1,
  ttlMs: 30_000
})

export function loadAiContextPackIndexes(signal?: AbortSignal): Promise<AiContextPackIndexMaterials> {
  const loadPromise = aiContextPackIndexCache.getOrLoad('indexes', async () => {
    const [tagIndex, snapshotIndex] = await Promise.all([
      loadBookmarkTagIndexReadOnly(),
      loadContentSnapshotIndex()
    ])
    return { tagIndex, snapshotIndex }
  })
  return raceWithAbort(loadPromise, signal)
}

export function preloadAiContextPackIndexes(): void {
  void loadAiContextPackIndexes().catch(() => undefined)
}

const aiContextPackFullTextCache = createMemoryCache<string, string>({
  maxEntries: 400,
  ttlMs: 10 * 60 * 1000
})
const inFlightSnapshotLoads = new Map<string, Promise<string>>()

export function __resetAiContextPackCachesForTest(): void {
  aiContextPackIndexCache.clear()
  aiContextPackFullTextCache.clear()
  inFlightSnapshotLoads.clear()
}

function collectIdbSnapshotIdsForBookmarks(
  bookmarks: readonly AiContextPackBookmarkInput[],
  snapshotIndex: ContentSnapshotIndex
): string[] {
  const snapshotByUrl = getSnapshotUrlLookup(snapshotIndex)
  const seen = new Set<string>()
  const ids: string[] = []
  for (const bookmark of bookmarks) {
    const rec = findSnapshotForBookmark(bookmark, snapshotIndex, snapshotByUrl)
    if (rec && rec.fullTextStorage === 'idb') {
      const refId = String(rec.fullTextRef || rec.snapshotId || '').trim()
      if (refId && !seen.has(refId)) {
        seen.add(refId)
        ids.push(refId)
      }
    }
  }
  return ids
}

async function loadCachedAiContextPackFullTexts(
  snapshotIds: readonly string[],
  options: {
    signal?: AbortSignal
    chunkSize?: number
    onProgress?: (loaded: number, total: number) => void
  } = {}
): Promise<Map<string, string>> {
  const { signal, onProgress } = options
  const chunkSize = Math.max(1, Math.floor(Number(options.chunkSize) || DEFAULT_FULL_TEXT_CHUNK_SIZE))
  const uniqueIds = Array.from(new Set(snapshotIds.map((id) => String(id || '').trim()).filter(Boolean)))
  const result = new Map<string, string>()
  preCleanedFullTextMaps.add(result)

  if (!uniqueIds.length) {
    return result
  }

  throwIfAborted(signal)

  const pendingIds: string[] = []
  let loadedCount = 0

  for (const id of uniqueIds) {
    if (aiContextPackFullTextCache.has(id)) {
      result.set(id, aiContextPackFullTextCache.get(id) || '')
      loadedCount += 1
    } else {
      pendingIds.push(id)
    }
  }

  if (loadedCount > 0) {
    onProgress?.(loadedCount, uniqueIds.length)
  }

  for (let offset = 0; offset < pendingIds.length; offset += chunkSize) {
    throwIfAborted(signal)
    const slice = pendingIds.slice(offset, offset + chunkSize)
    const missingInSlice: string[] = []
    const sliceWaiters: Array<Promise<[string, string]>> = []

    for (const id of slice) {
      if (aiContextPackFullTextCache.has(id)) {
        result.set(id, aiContextPackFullTextCache.get(id) || '')
        loadedCount += 1
        continue
      }
      const existing = inFlightSnapshotLoads.get(id)
      if (existing) {
        sliceWaiters.push(existing.then((text) => [id, text] as [string, string]))
      } else {
        missingInSlice.push(id)
      }
    }

    if (missingInSlice.length) {
      const batchPromise = readContentSnapshotFullTexts(missingInSlice)
        .then((loaded) => {
          const cleaned = new Map<string, string>()
          for (const id of missingInSlice) {
            const text = cleanBlockText(loaded.get(id) || '')
            cleaned.set(id, text)
            aiContextPackFullTextCache.set(id, text)
          }
          return cleaned
        })
        .finally(() => {
          for (const id of missingInSlice) {
            inFlightSnapshotLoads.delete(id)
          }
        })

      for (const id of missingInSlice) {
        const perIdPromise = batchPromise.then((cleaned) => cleaned.get(id) || '')
        inFlightSnapshotLoads.set(id, perIdPromise)
        sliceWaiters.push(perIdPromise.then((text) => [id, text] as [string, string]))
      }
    }

    if (sliceWaiters.length) {
      const resolvedEntries = await raceWithAbort(Promise.all(sliceWaiters), signal)
      throwIfAborted(signal)
      for (const [id, text] of resolvedEntries) {
        result.set(id, text)
        loadedCount += 1
      }
    }

    onProgress?.(Math.min(loadedCount, uniqueIds.length), uniqueIds.length)

    if (offset + chunkSize < pendingIds.length) {
      await yieldToMainThread(signal)
    }
  }

  return result
}

export async function loadAiContextPackFullTextsForBookmarks(
  bookmarks: readonly AiContextPackBookmarkInput[],
  snapshotIndex: ContentSnapshotIndex,
  options: {
    signal?: AbortSignal
    chunkSize?: number
    onProgress?: (progress: AiContextPackLoadProgress) => void
  } = {}
): Promise<Map<string, string>> {
  const idbSnapshotIds = collectIdbSnapshotIdsForBookmarks(bookmarks, snapshotIndex)
  if (!idbSnapshotIds.length) {
    const empty = new Map<string, string>()
    preCleanedFullTextMaps.add(empty)
    return empty
  }
  return loadCachedAiContextPackFullTexts(idbSnapshotIds, {
    signal: options.signal,
    chunkSize: options.chunkSize,
    onProgress: (loadedFullTexts, totalFullTexts) => {
      options.onProgress?.({
        phase: 'fulltext',
        loadedFullTexts,
        totalFullTexts
      })
    }
  })
}

/**
 * Repomix-inspired boundary-aware truncation:
 * preserves both opening thesis (~70%) and concluding takeaways (~30%)
 * snapped to natural paragraph/sentence boundaries instead of blindly slicing mid-sentence.
 */
function truncateFullTextWithHeadAndTail(rawText: string, maxChars: number): string {
  const originalLength = rawText.length
  if (maxChars >= 300 && originalLength > maxChars + 80) {
    const headBudget = Math.floor(maxChars * 0.7)
    const tailBudget = Math.max(80, maxChars - headBudget)
    const headSlice = snapSliceEndToBoundary(rawText, headBudget)
    const tailSlice = snapSliceStartToBoundary(rawText, Math.max(headSlice.length + 1, originalLength - tailBudget))
    const omitted = Math.max(0, originalLength - headSlice.length - tailSlice.length)
    if (omitted > 20 && tailSlice.length >= 40) {
      return `${headSlice}\n\n[…中间省略 ${omitted} 字…]\n\n${tailSlice}\n\n…（正文已按单篇上限截断，原长 ${originalLength} 字）`
    }
  }
  const headOnly = snapSliceEndToBoundary(rawText, maxChars)
  return `${headOnly}\n\n…（正文已按单篇上限截断，原长 ${originalLength} 字）`
}

function snapSliceEndToBoundary(text: string, limit: number): string {
  const raw = text.slice(0, limit).trimEnd()
  const minKeep = Math.floor(limit * 0.72)
  const paraBreak = raw.lastIndexOf('\n\n')
  if (paraBreak >= minKeep) return raw.slice(0, paraBreak).trimEnd()
  for (let i = raw.length - 1; i >= minKeep; i -= 1) {
    const ch = raw[i]
    if (ch === '。' || ch === '！' || ch === '？' || ch === '.' || ch === '!' || ch === '?' || ch === '\n') {
      return raw.slice(0, i + 1).trimEnd()
    }
  }
  return raw
}

function snapSliceStartToBoundary(text: string, startOffset: number): string {
  const slice = text.slice(startOffset)
  const maxSkip = Math.floor(slice.length * 0.25)
  const paraBreak = slice.indexOf('\n\n')
  if (paraBreak >= 0 && paraBreak <= maxSkip) return slice.slice(paraBreak + 2).trimStart()
  for (let i = 0; i <= maxSkip; i += 1) {
    const ch = slice[i]
    if (ch === '。' || ch === '！' || ch === '？' || ch === '.' || ch === '!' || ch === '?' || ch === '\n') {
      return slice.slice(i + 1).trimStart()
    }
  }
  return slice.trimStart()
}

export async function loadAiContextPackMaterials(
  bookmarks: readonly AiContextPackBookmarkInput[],
  options: LoadAiContextPackMaterialsOptions = {}
): Promise<AiContextPackMaterials> {
  const { includeFullText = true, signal, chunkSize, onIndexesReady, onProgress } = options
  throwIfAborted(signal)
  onProgress?.({ phase: 'indexes', loadedFullTexts: 0, totalFullTexts: 0 })

  const { tagIndex, snapshotIndex } = await loadAiContextPackIndexes(signal)
  throwIfAborted(signal)

  const idbSnapshotIds = collectIdbSnapshotIdsForBookmarks(bookmarks, snapshotIndex)
  let missingFullTexts = 0
  for (const id of idbSnapshotIds) {
    if (!aiContextPackFullTextCache.has(id)) {
      missingFullTexts += 1
    }
  }

  onIndexesReady?.({
    tagIndex,
    snapshotIndex,
    totalFullTexts: idbSnapshotIds.length,
    missingFullTexts
  })

  if (!includeFullText || !idbSnapshotIds.length) {
    const empty = new Map<string, string>()
    preCleanedFullTextMaps.add(empty)
    return {
      tagIndex,
      snapshotIndex,
      fullTextBySnapshotId: empty
    }
  }

  const fullTextBySnapshotId = await loadCachedAiContextPackFullTexts(idbSnapshotIds, {
    signal,
    chunkSize,
    onProgress: (loadedFullTexts, totalFullTexts) => {
      onProgress?.({
        phase: 'fulltext',
        loadedFullTexts,
        totalFullTexts
      })
    }
  })

  throwIfAborted(signal)
  return {
    tagIndex,
    snapshotIndex,
    fullTextBySnapshotId
  }
}

function deduplicateValidBookmarks(
  bookmarks: readonly AiContextPackBookmarkInput[]
): AiContextPackBookmarkInput[] {
  const seenKeys = new Set<string>()
  const uniqueBookmarks: AiContextPackBookmarkInput[] = []
  for (const item of bookmarks) {
    const url = String(item?.url || '').trim()
    if (!url || !/^https?:\/\//i.test(url)) continue
    const dedupeKey = item.id ? `id:${item.id}` : `url:${normalizeBookmarkTagUrl(url) || url}`
    if (seenKeys.has(dedupeKey)) continue
    seenKeys.add(dedupeKey)
    uniqueBookmarks.push(item)
  }
  return uniqueBookmarks
}

export function countValidAiContextPackBookmarks(
  bookmarks: readonly AiContextPackBookmarkInput[]
): number {
  return deduplicateValidBookmarks(bookmarks).length
}

interface ResolvedPackItem {
  index: number
  title: string
  url: string
  path: string
  tags: string[]
  summary: string
  highlights: string[]
  plainNotes: string
  fullText: string
  originalFullTextLength: number
  truncated: boolean
}

interface PackBuildCounters {
  withSummaryCount: number
  withHighlightsCount: number
  withNotesCount: number
  withFullTextCount: number
  truncatedItemCount: number
}

function resolveBookmarkPackItem(
  bookmark: AiContextPackBookmarkInput,
  index: number,
  tagIndex: BookmarkTagIndex | undefined,
  tagByUrl: Map<string, BookmarkTagRecord>,
  snapshotIndex: ContentSnapshotIndex | undefined,
  snapshotByUrl: Map<string, ContentSnapshotRecord>,
  fullTextBySnapshotId: ReadonlyMap<string, string> | undefined,
  options: AiContextPackOptions,
  maxChars: number,
  counters: PackBuildCounters
): ResolvedPackItem {
  const tagRecord = findTagRecordForBookmark(bookmark, tagIndex, tagByUrl)
  const snapshotRecord = findSnapshotForBookmark(bookmark, snapshotIndex, snapshotByUrl)

  const title = collapseInline(bookmark.title || snapshotRecord?.title || tagRecord?.title || bookmark.url) || bookmark.url
  const url = String(bookmark.url || '').trim()
  const path = collapseInline(bookmark.path || '')
  const tags = options.includeTags && tagRecord ? getEffectiveBookmarkTags(tagRecord) : []
  const summary = options.includeSummary
    ? collapseInline(tagRecord?.summary || snapshotRecord?.summary || '')
    : ''

  const parsedNotes = (options.includeHighlights || options.includeNotes) && tagRecord?.notes
    ? parseBookmarkNotesBlocks(tagRecord.notes)
    : { clips: [], plainNotes: '' }
  const highlights = options.includeHighlights
    ? parsedNotes.clips.map((clip) => collapseInline(clip.quote)).filter(Boolean)
    : []
  const plainNotes = options.includeNotes ? cleanBlockText(parsedNotes.plainNotes) : ''

  const rawFullText = options.includeFullText
    ? resolveSnapshotFullText(snapshotRecord, fullTextBySnapshotId)
    : ''
  const originalFullTextLength = rawFullText.length
  let fullText = rawFullText
  let truncated = false
  if (maxChars > 0 && fullText.length > maxChars) {
    fullText = truncateFullTextWithHeadAndTail(rawFullText, maxChars)
    truncated = true
  }

  if (summary) counters.withSummaryCount += 1
  if (highlights.length > 0) counters.withHighlightsCount += 1
  if (plainNotes) counters.withNotesCount += 1
  if (rawFullText) counters.withFullTextCount += 1
  if (truncated) counters.truncatedItemCount += 1

  return {
    index,
    title,
    url,
    path,
    tags,
    summary,
    highlights,
    plainNotes,
    fullText,
    originalFullTextLength,
    truncated
  }
}

function appendLlmsTxtSourceLine(lines: string[], item: ResolvedPackItem): void {
  const metaParts: string[] = []
  if (item.summary) metaParts.push(item.summary)
  if (item.tags.length) metaParts.push(`标签: ${item.tags.join(', ')}`)
  if (item.highlights.length) metaParts.push(`摘录 ${item.highlights.length} 条`)
  const suffix = metaParts.length ? `: ${metaParts.join(' | ')}` : ''
  lines.push(`- [${item.index}] [${item.title}](${item.url})${suffix}`)
}

function appendLlmsTxtDetailLines(lines: string[], item: ResolvedPackItem): void {
  lines.push('')
  lines.push(`### [${item.index}] ${item.title}`)
  lines.push(`URL: ${item.url}`)
  if (item.highlights.length > 0) {
    lines.push('Highlights:')
    for (const quote of item.highlights) {
      lines.push(`> ${quote}`)
    }
  }
  if (item.plainNotes) {
    lines.push(`Notes: ${item.plainNotes}`)
  }
  if (item.fullText) {
    lines.push('')
    lines.push(item.fullText)
  }
}

function appendMarkdownItemLines(lines: string[], item: ResolvedPackItem): void {
  lines.push('')
  lines.push(`---`)
  lines.push('')
  lines.push(`## [${item.index}] ${item.title}`)
  lines.push(`- **链接**：${item.url}`)
  if (item.path) {
    lines.push(`- **目录**：${item.path}`)
  }
  if (item.tags.length > 0) {
    lines.push(`- **标签**：${item.tags.map((tag) => `\`#${tag}\``).join(' ')}`)
  }
  if (item.summary) {
    lines.push('')
    lines.push(`**摘要**：${item.summary}`)
  }
  if (item.highlights.length > 0) {
    lines.push('')
    lines.push('**划线摘录**：')
    for (const quote of item.highlights) {
      lines.push(`> ${quote}`)
    }
  }
  if (item.plainNotes) {
    lines.push('')
    lines.push('**个人笔记**：')
    lines.push(item.plainNotes)
  }
  if (item.fullText) {
    lines.push('')
    lines.push('**正文快照**：')
    lines.push('')
    lines.push(item.fullText)
  }
}

function pushHeaderLines(
  lines: string[],
  cleanScope: string,
  itemCount: number,
  counters: PackBuildCounters,
  options: AiContextPackOptions,
  exportedAt: Date
): void {
  if (options.format === 'llms-txt') {
    lines.push(`# ${cleanScope}`)
    lines.push('')
    lines.push(`> 由 Curator 本地书签工作区导出的 AI 参考资料（共 ${itemCount} 条，生成于 ${formatDateTimeLabel(exportedAt)}）。`)
    if (options.preset === 'writing') {
      lines.push('> 使用说明：回答或写作时请优先基于下方资料，引用观点请用 [编号] 标明对应来源。')
    }
    lines.push('')
    lines.push('## Sources')
    lines.push('')
  } else {
    lines.push(`# AI 参考资料包：${cleanScope}`)
    lines.push('')
    lines.push(`- **来源**：Curator 本地书签工作区`)
    lines.push(`- **资料数量**：${itemCount} 条（含摘要 ${counters.withSummaryCount} 条 · 含划线 ${counters.withHighlightsCount} 条 · 含正文快照 ${counters.withFullTextCount} 条）`)
    lines.push(`- **导出时间**：${formatDateTimeLabel(exportedAt)}`)

    if (options.preset === 'writing') {
      lines.push('')
      lines.push('> **给 AI 的说明**：请严格基于以下筛选后的个人收藏资料回答问题、提炼观点或协助写作；引用其中事实和观点时，请使用 `[1]`、`[2]` 标注来源编号，不要编造未在资料中出现的细节。')
    }
  }
}

function finalizeAiContextPack(
  lines: string[],
  cleanScope: string,
  itemCount: number,
  counters: PackBuildCounters,
  options: AiContextPackOptions,
  exportedAt: Date
): AiContextPackResult {
  const text = lines.join('\n').trim()
  const filename = buildAiContextPackFilename(cleanScope, options.format, exportedAt)
  const charCount = text.length
  const estimatedTokens = estimateAiTokenCount(text)

  return {
    text,
    filename,
    stats: {
      itemCount,
      withSummaryCount: counters.withSummaryCount,
      withHighlightsCount: counters.withHighlightsCount,
      withNotesCount: counters.withNotesCount,
      withFullTextCount: counters.withFullTextCount,
      truncatedItemCount: counters.truncatedItemCount,
      charCount,
      estimatedTokens
    }
  }
}

export function buildAiContextPack(input: BuildAiContextPackInput): AiContextPackResult {
  const { scopeLabel, options } = input
  const exportedAt = options.exportedAt ?? new Date()
  const tagIndex = input.materials?.tagIndex
  const snapshotIndex = input.materials?.snapshotIndex
  const fullTextBySnapshotId = input.materials?.fullTextBySnapshotId

  const tagByUrl = getTagUrlLookup(tagIndex)
  const snapshotByUrl = getSnapshotUrlLookup(snapshotIndex)
  const uniqueBookmarks = deduplicateValidBookmarks(input.bookmarks)

  const counters: PackBuildCounters = {
    withSummaryCount: 0,
    withHighlightsCount: 0,
    withNotesCount: 0,
    withFullTextCount: 0,
    truncatedItemCount: 0
  }

  const maxChars = Math.max(0, Math.floor(Number(options.maxCharsPerItem) || 0))
  const resolvedItems: ResolvedPackItem[] = uniqueBookmarks.map((bookmark, idx) =>
    resolveBookmarkPackItem(
      bookmark,
      idx + 1,
      tagIndex,
      tagByUrl,
      snapshotIndex,
      snapshotByUrl,
      fullTextBySnapshotId,
      options,
      maxChars,
      counters
    )
  )

  const cleanScope = collapseInline(scopeLabel) || '书签资料'
  const lines: string[] = []
  pushHeaderLines(lines, cleanScope, resolvedItems.length, counters, options, exportedAt)

  if (options.format === 'llms-txt') {
    for (const item of resolvedItems) {
      appendLlmsTxtSourceLine(lines, item)
    }
    const detailedItems = resolvedItems.filter(
      (item) => item.highlights.length > 0 || Boolean(item.plainNotes) || Boolean(item.fullText)
    )
    if (detailedItems.length > 0) {
      lines.push('')
      lines.push('## Reference Details')
      for (const item of detailedItems) {
        appendLlmsTxtDetailLines(lines, item)
      }
    }
  } else {
    for (const item of resolvedItems) {
      appendMarkdownItemLines(lines, item)
    }
  }

  return finalizeAiContextPack(lines, cleanScope, resolvedItems.length, counters, options, exportedAt)
}

export async function buildAiContextPackAsync(
  input: BuildAiContextPackInput,
  asyncOptions: BuildAiContextPackAsyncOptions = {}
): Promise<AiContextPackResult> {
  const { signal } = asyncOptions
  const timeSliceMs = Math.max(2, Number(asyncOptions.timeSliceMs) || DEFAULT_BUILD_TIME_SLICE_MS)
  throwIfAborted(signal)

  const { scopeLabel, options } = input
  const exportedAt = options.exportedAt ?? new Date()
  const tagIndex = input.materials?.tagIndex
  const snapshotIndex = input.materials?.snapshotIndex
  const fullTextBySnapshotId = input.materials?.fullTextBySnapshotId

  const tagByUrl = getTagUrlLookup(tagIndex)
  const snapshotByUrl = getSnapshotUrlLookup(snapshotIndex)
  const uniqueBookmarks = deduplicateValidBookmarks(input.bookmarks)

  const counters: PackBuildCounters = {
    withSummaryCount: 0,
    withHighlightsCount: 0,
    withNotesCount: 0,
    withFullTextCount: 0,
    truncatedItemCount: 0
  }

  const maxChars = Math.max(0, Math.floor(Number(options.maxCharsPerItem) || 0))
  const resolvedItems: ResolvedPackItem[] = new Array(uniqueBookmarks.length)

  let sliceStart = nowMs()
  for (let idx = 0; idx < uniqueBookmarks.length; idx += 1) {
    resolvedItems[idx] = resolveBookmarkPackItem(
      uniqueBookmarks[idx],
      idx + 1,
      tagIndex,
      tagByUrl,
      snapshotIndex,
      snapshotByUrl,
      fullTextBySnapshotId,
      options,
      maxChars,
      counters
    )
    if ((idx & 3) === 3) {
      throwIfAborted(signal)
      if (nowMs() - sliceStart >= timeSliceMs) {
        await yieldToMainThread(signal)
        sliceStart = nowMs()
      }
    }
  }

  throwIfAborted(signal)
  const cleanScope = collapseInline(scopeLabel) || '书签资料'
  const lines: string[] = []
  pushHeaderLines(lines, cleanScope, resolvedItems.length, counters, options, exportedAt)

  if (options.format === 'llms-txt') {
    for (let idx = 0; idx < resolvedItems.length; idx += 1) {
      appendLlmsTxtSourceLine(lines, resolvedItems[idx])
      if ((idx & 31) === 31 && nowMs() - sliceStart >= timeSliceMs) {
        await yieldToMainThread(signal)
        sliceStart = nowMs()
      }
    }
    const detailedItems = resolvedItems.filter(
      (item) => item.highlights.length > 0 || Boolean(item.plainNotes) || Boolean(item.fullText)
    )
    if (detailedItems.length > 0) {
      lines.push('')
      lines.push('## Reference Details')
      for (let idx = 0; idx < detailedItems.length; idx += 1) {
        appendLlmsTxtDetailLines(lines, detailedItems[idx])
        if ((idx & 7) === 7 && nowMs() - sliceStart >= timeSliceMs) {
          await yieldToMainThread(signal)
          sliceStart = nowMs()
        }
      }
    }
  } else {
    for (let idx = 0; idx < resolvedItems.length; idx += 1) {
      appendMarkdownItemLines(lines, resolvedItems[idx])
      if ((idx & 7) === 7 && nowMs() - sliceStart >= timeSliceMs) {
        await yieldToMainThread(signal)
        sliceStart = nowMs()
      }
    }
  }

  throwIfAborted(signal)
  if (nowMs() - sliceStart >= timeSliceMs) {
    await yieldToMainThread(signal)
  }

  return finalizeAiContextPack(lines, cleanScope, resolvedItems.length, counters, options, exportedAt)
}
