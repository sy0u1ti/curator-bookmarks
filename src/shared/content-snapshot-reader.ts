import { parseBookmarkNotesBlocks } from './bookmark-highlights.js'
import {
  loadBookmarkTagIndex,
  normalizeBookmarkTagUrl,
  type BookmarkTagIndex
} from './bookmark-tags.js'
import {
  loadContentSnapshotIndex,
  type ContentSnapshotIndex,
  type ContentSnapshotRecord
} from './content-snapshot-search.js'
import { readContentSnapshotFullText } from './content-snapshots.js'
import { normalizeText } from './text.js'

export interface SnapshotParagraph {
  id: string
  text: string
  headingIndex: number | null
  matched: boolean
}

export interface SnapshotHeadingAnchor {
  index: number
  label: string
  paragraphId: string | null
}

export type BookmarkSnapshotReadStatus = 'ready' | 'summary-only' | 'empty'

export interface BookmarkSnapshotDetail {
  status: BookmarkSnapshotReadStatus
  bookmarkId: string
  record: ContentSnapshotRecord | null
  title: string
  url: string
  sourceLabel: string
  extractedDateLabel: string
  headings: SnapshotHeadingAnchor[]
  summary: string
  fullText: string
  paragraphs: SnapshotParagraph[]
  copyText: string
  highlightTerms: string[]
  firstMatchedParagraphId: string | null
  matchedParagraphIds: string[]
  matchedCount: number
  estimatedReadMinutes: number
  savedHighlights: string[]
  warnings: string[]
}

export interface SnapshotTextSegment {
  text: string
  kind: 'plain' | 'saved' | 'search' | 'both'
}

export interface LoadBookmarkSnapshotDetailOptions {
  highlightQuery?: string
  fallbackTitle?: string
  fallbackUrl?: string
  loadIndex?: () => Promise<ContentSnapshotIndex>
  loadFullText?: (snapshotId: string) => Promise<string>
  loadTagIndex?: () => Promise<BookmarkTagIndex>
}

export function formatSnapshotSourceLabel(source: unknown): string {
  const normalized = String(source || '').trim().toLowerCase()
  if (!normalized) return ''
  if (normalized === 'live-tab') return '当前页面直抓'
  if (normalized === 'direct-fetch') return '公开抓取'
  if (normalized === 'jina-reader') return '辅助解析'
  if (normalized === 'combined') return '组合抓取'
  return ''
}

export function isSafeSnapshotExternalUrl(rawUrl: string): boolean {
  const trimmed = String(rawUrl || '').trim()
  if (!/^https?:\/\//i.test(trimmed)) {
    return false
  }
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export function getSnapshotFaviconSrc(url: string): string {
  if (!isSafeSnapshotExternalUrl(url)) {
    return ''
  }
  if (typeof chrome === 'undefined' || typeof chrome.runtime?.getURL !== 'function') {
    return ''
  }
  try {
    const endpoint = chrome.runtime.getURL('/_favicon/')
    const parsed = new URL(endpoint)
    parsed.searchParams.set('pageUrl', url)
    parsed.searchParams.set('size', '32')
    return parsed.toString()
  } catch {
    return ''
  }
}

const CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/g
const LATIN_WORD_RE = /[A-Za-z0-9]+(?:'[A-Za-z0-9]+)*/g

export function estimateSnapshotReadMinutes(rawText: string): number {
  const cleaned = String(rawText || '').trim()
  if (!cleaned) {
    return 0
  }
  const cjkCount = cleaned.match(CJK_CHAR_RE)?.length ?? 0
  const latinWords = cleaned.match(LATIN_WORD_RE)?.length ?? 0
  const minutes = cjkCount / 300 + latinWords / 220
  return Math.max(1, Math.ceil(minutes))
}

export function findMatchedParagraphIds(
  paragraphs: readonly SnapshotParagraph[],
  terms: readonly string[]
): string[] {
  const lowerTerms = terms.map((term) => String(term || '').trim().toLowerCase()).filter(Boolean)
  if (!lowerTerms.length) {
    return []
  }
  const ids: string[] = []
  for (const paragraph of paragraphs) {
    if (countTermMatches(paragraph.text, lowerTerms) > 0) {
      ids.push(paragraph.id)
    }
  }
  return ids
}

function collectTermRanges(lowerText: string, needles: readonly string[]): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  const normalized = needles
    .map((needle) => String(needle || '').trim().toLowerCase())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
  for (const needle of normalized) {
    let from = 0
    while (from < lowerText.length) {
      const idx = lowerText.indexOf(needle, from)
      if (idx === -1) break
      ranges.push([idx, idx + needle.length])
      from = idx + needle.length
    }
  }
  return ranges
}

export function splitParagraphWithHighlights(
  text: string,
  savedHighlights: readonly string[],
  searchTerms: readonly string[]
): SnapshotTextSegment[] {
  const safeText = String(text || '')
  if (!safeText) {
    return []
  }
  const lowerText = safeText.toLowerCase()
  const savedRanges = collectTermRanges(lowerText, savedHighlights)
  const searchRanges = collectTermRanges(lowerText, searchTerms)
  if (!savedRanges.length && !searchRanges.length) {
    return [{ text: safeText, kind: 'plain' }]
  }

  const boundarySet = new Set<number>([0, safeText.length])
  for (const [start, end] of savedRanges) {
    boundarySet.add(start)
    boundarySet.add(end)
  }
  for (const [start, end] of searchRanges) {
    boundarySet.add(start)
    boundarySet.add(end)
  }
  const boundaries = Array.from(boundarySet).sort((a, b) => a - b)

  const segments: SnapshotTextSegment[] = []
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const start = boundaries[i]
    const end = boundaries[i + 1]
    if (end <= start) continue
    const inSaved = savedRanges.some(([s, e]) => s <= start && end <= e)
    const inSearch = searchRanges.some(([s, e]) => s <= start && end <= e)
    const kind: SnapshotTextSegment['kind'] =
      inSaved && inSearch ? 'both' : inSearch ? 'search' : inSaved ? 'saved' : 'plain'
    const slice = safeText.slice(start, end)
    const prev = segments[segments.length - 1]
    if (prev && prev.kind === kind) {
      prev.text += slice
    } else {
      segments.push({ text: slice, kind })
    }
  }
  return segments
}

function resolveSavedHighlightsFromTagIndex(
  tagIndex: BookmarkTagIndex | null | undefined,
  bookmarkId: string,
  url: string
): string[] {
  const records = tagIndex?.records
  if (!records) {
    return []
  }
  const normalizedUrl = normalizeBookmarkTagUrl(url)
  const record =
    (bookmarkId && records[bookmarkId]) ||
    (normalizedUrl
      ? Object.values(records).find((item) => item && normalizeBookmarkTagUrl(item.url) === normalizedUrl)
      : undefined)
  if (!record?.notes) {
    return []
  }
  const parsed = parseBookmarkNotesBlocks(record.notes)
  return Array.from(new Set(parsed.clips.map((clip) => clip.quote.trim()).filter(Boolean)))
}

async function readSavedHighlightsSafely(
  bookmarkId: string,
  url: string,
  loadTagIndex?: () => Promise<BookmarkTagIndex>
): Promise<string[]> {
  if (!loadTagIndex && (typeof chrome === 'undefined' || !chrome.storage?.local)) {
    return []
  }
  try {
    const tagIndex = await (loadTagIndex ?? loadBookmarkTagIndex)()
    return resolveSavedHighlightsFromTagIndex(tagIndex, bookmarkId, url)
  } catch (error) {
    console.warn('[SnapshotReader] 读取已存书签摘录失败。', error)
    return []
  }
}

export function formatSnapshotExtractedDate(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return ''
  }
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) {
    return ''
  }
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function extractSnapshotHighlightTerms(query: string): string[] {
  const normalized = normalizeText(query)
  if (!normalized) {
    return []
  }
  return [...new Set(normalized.split(/\s+/).filter(Boolean))]
}

function countTermMatches(text: string, lowerTerms: readonly string[]): number {
  if (!lowerTerms.length || !text) {
    return 0
  }
  const lower = text.toLowerCase()
  let count = 0
  for (const term of lowerTerms) {
    let offset = 0
    while (offset < lower.length) {
      const hit = lower.indexOf(term, offset)
      if (hit === -1) {
        break
      }
      count += 1
      offset = hit + term.length
    }
  }
  return count
}

function isAsciiWordChar(ch: string | undefined): boolean {
  return Boolean(ch && /[a-z0-9]/i.test(ch))
}

function stripLeadingHeadingDecorators(text: string): string {
  return text
    .replace(/^(?:#{1,6}\s+|(?:\d+(?:\.\d+)*|[一二三四五六七八九十]+)[\.、\)\s]\s*|[-*•]\s+)/, '')
    .trim()
}

function paragraphStartsWithHeading(paragraphText: string, cleanHeadingLower: string): boolean {
  const candidates = [
    paragraphText.trim().toLowerCase(),
    stripLeadingHeadingDecorators(paragraphText).toLowerCase()
  ]
  const endsWithAscii = isAsciiWordChar(cleanHeadingLower[cleanHeadingLower.length - 1])
  for (const candidate of candidates) {
    if (!candidate.startsWith(cleanHeadingLower)) {
      continue
    }
    const nextChar = candidate[cleanHeadingLower.length]
    if (!nextChar || !endsWithAscii || !isAsciiWordChar(nextChar)) {
      return true
    }
  }
  return false
}

function getSingleLineHeadingBoundaryScore(
  text: string,
  start: number,
  end: number,
  cleanHeadingLower: string
): number {
  const prev = start > 0 ? text[start - 1] : ''
  const next = end < text.length ? text[end] : ''
  if (isAsciiWordChar(cleanHeadingLower[0]) && isAsciiWordChar(prev)) {
    return 0
  }
  if (isAsciiWordChar(cleanHeadingLower[cleanHeadingLower.length - 1]) && isAsciiWordChar(next)) {
    return 0
  }
  const prevOk = start === 0 || /[\s\u3002\uff01\uff1f.!?;:\uff1a\uff1b]/.test(prev)
  const nextOk = end === text.length || /[\s:\uff1a\u2014\-\u2013(\uff08]/.test(next)
  if (!prevOk) {
    return 0
  }
  if (nextOk) {
    return start === 0 || /\s/.test(prev) ? 2 : 1
  }
  return 0
}

interface OrderedCandidate {
  pos: number
  end: number
  score: number
}

function collectSingleLineHeadingCandidates(
  lowerBody: string,
  cleanHeadingLower: string
): OrderedCandidate[] {
  const out: OrderedCandidate[] = []
  let offset = 0
  while (offset < lowerBody.length && out.length < 24) {
    const found = lowerBody.indexOf(cleanHeadingLower, offset)
    if (found === -1) {
      break
    }
    const end = found + cleanHeadingLower.length
    const score = getSingleLineHeadingBoundaryScore(lowerBody, found, end, cleanHeadingLower)
    if (score > 0) {
      out.push({ pos: found, end, score })
    }
    offset = found + Math.max(1, cleanHeadingLower.length)
  }
  return out
}

function selectBestOrderedMatches(
  candidateLists: readonly (readonly OrderedCandidate[])[]
): Array<OrderedCandidate | null> {
  const count = candidateLists.length
  const result: Array<OrderedCandidate | null> = Array.from({ length: count }, () => null)
  type State = { matched: number; score: number; end: number; pick: OrderedCandidate | null; prevIdx: number }
  const layers: State[][] = []
  let prevStates: State[] = [{ matched: 0, score: 0, end: -1, pick: null, prevIdx: -1 }]

  for (let h = 0; h < count; h += 1) {
    const nextStates: State[] = prevStates.map((st, idx) => ({
      matched: st.matched,
      score: st.score,
      end: st.end,
      pick: null,
      prevIdx: idx
    }))
    for (const cand of candidateLists[h]) {
      let bestPrevIdx = -1
      let bestMatched = -1
      let bestScore = -1
      for (let i = 0; i < prevStates.length; i += 1) {
        const st = prevStates[i]
        if (cand.pos < st.end) {
          continue
        }
        const m = st.matched + 1
        const sc = st.score + cand.score
        if (m > bestMatched || (m === bestMatched && sc > bestScore)) {
          bestMatched = m
          bestScore = sc
          bestPrevIdx = i
        }
      }
      if (bestPrevIdx >= 0) {
        nextStates.push({
          matched: bestMatched,
          score: bestScore,
          end: cand.end,
          pick: cand,
          prevIdx: bestPrevIdx
        })
      }
    }
    // Keep Pareto-best state per end offset so layers stay bounded and deterministic.
    const byEnd = new Map<number, State>()
    for (const st of nextStates) {
      const existing = byEnd.get(st.end)
      if (
        !existing ||
        st.matched > existing.matched ||
        (st.matched === existing.matched && st.score > existing.score)
      ) {
        byEnd.set(st.end, st)
      }
    }
    const pruned = [...byEnd.values()].sort((a, b) => a.end - b.end)
    layers.push(pruned)
    prevStates = pruned
  }

  let bestIdx = 0
  for (let i = 1; i < prevStates.length; i += 1) {
    const a = prevStates[i]
    const b = prevStates[bestIdx]
    if (a.matched > b.matched || (a.matched === b.matched && a.score > b.score)) {
      bestIdx = i
    }
  }
  let cursor = bestIdx
  for (let h = count - 1; h >= 0; h -= 1) {
    const st = layers[h][cursor]
    result[h] = st.pick
    cursor = st.prevIdx
  }
  return result
}

export function splitSnapshotParagraphs(rawText: string, headings: readonly string[] = []): string[] {
  const normalized = String(rawText || '').replace(/\r\n?/g, '\n').trim()
  if (!normalized) {
    return []
  }

  if (normalized.includes('\n')) {
    return normalized
      .split(/\n+/)
      .map((segment) => segment.replace(/[ \t]+/g, ' ').trim())
      .filter(Boolean)
  }

  const singleBlock = normalized.replace(/[ \t]+/g, ' ').trim()
  if (!headings.length) {
    return splitLongSnapshotSegment(singleBlock)
  }

  const lowerBody = singleBlock.toLowerCase()
  const candidateLists = headings.map((heading) => {
    const cleanHeading = heading.trim()
    return cleanHeading.length < 2 ? [] : collectSingleLineHeadingCandidates(lowerBody, cleanHeading.toLowerCase())
  })
  const chosen = selectBestOrderedMatches(candidateLists)
  const splitOffsets = new Set<number>([0])
  for (const match of chosen) {
    if (match && match.pos > 0) {
      splitOffsets.add(match.pos)
    }
  }

  const sortedOffsets = [...splitOffsets].sort((left, right) => left - right)
  const segments: string[] = []
  for (let index = 0; index < sortedOffsets.length; index += 1) {
    const start = sortedOffsets[index]
    const end = sortedOffsets[index + 1] ?? singleBlock.length
    const slice = singleBlock.slice(start, end).trim()
    if (slice) {
      segments.push(slice)
    }
  }
  const baseSegments = segments.length ? segments : [singleBlock]
  return baseSegments.flatMap(splitLongSnapshotSegment)
}

function splitLongSnapshotSegment(segment: string): string[] {
  if (segment.length <= 360) {
    return [segment]
  }
  const parts: string[] = []
  let rest = segment
  while (rest.length > 360) {
    let cut = -1
    for (let i = 240; i <= Math.min(380, rest.length - 1); i += 1) {
      const ch = rest[i]
      if (ch === "\u3002" || ch === "\uff01" || ch === "\uff1f" || ((ch === "." || ch === "!" || ch === "?") && rest[i + 1] === " ")) {
        cut = i + 1
        break
      }
    }
    if (cut <= 0) break
    parts.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest) parts.push(rest)
  return parts.length ? parts : [segment]
}

export function splitLeadingHeadingFromParagraph(
  paragraphText: string,
  headingLabel: string
): { heading: string; body: string } | null {
  const cleanHeading = String(headingLabel || '').trim()
  if (!cleanHeading) {
    return null
  }
  const text = String(paragraphText || '')
  if (text.length < cleanHeading.length) {
    return null
  }
  if (text.slice(0, cleanHeading.length).toLowerCase() !== cleanHeading.toLowerCase()) {
    return null
  }
  const rest = text.slice(cleanHeading.length)
  if (!rest.trim()) {
    return { heading: text.trim(), body: '' }
  }
  if (!/^[\s:：\-–—·]/.test(rest)) {
    return null
  }
  const trimmedBody = rest.replace(/^[\s:：\-–—·]+/, '').trim()
  return {
    heading: text.slice(0, cleanHeading.length).trim(),
    body: trimmedBody
  }
}

export function buildSnapshotReaderSegments(
  rawText: string,
  headings: readonly string[],
  highlightTerms: readonly string[]
): {
  paragraphs: SnapshotParagraph[]
  anchors: SnapshotHeadingAnchor[]
  firstMatchedParagraphId: string | null
  matchedParagraphIds: string[]
  matchedCount: number
} {
  const rawParagraphs = splitSnapshotParagraphs(rawText, headings)
  const lowerTerms = highlightTerms.map((term) => term.toLowerCase()).filter(Boolean)
  const anchors: SnapshotHeadingAnchor[] = headings.map((label, index) => ({
    index,
    label,
    paragraphId: null
  }))

  let firstMatchedParagraphId: string | null = null
  const matchedParagraphIds: string[] = []
  let matchedCount = 0

  const paragraphs: SnapshotParagraph[] = rawParagraphs.map((text, index) => {
    const id = `snapshot-paragraph-${index}`
    const hits = countTermMatches(text, lowerTerms)
    const matched = hits > 0
    if (matched) {
      matchedCount += hits
      matchedParagraphIds.push(id)
      if (!firstMatchedParagraphId) {
        firstMatchedParagraphId = id
      }
    }
    return {
      id,
      text,
      headingIndex: null,
      matched
    }
  })

  const lowerParagraphs = paragraphs.map((paragraph) => paragraph.text.toLowerCase())
  const paragraphCandidates = anchors.map((anchor) => {
    const cleanHeading = anchor.label.trim()
    if (!cleanHeading) {
      return [] as OrderedCandidate[]
    }
    const lowerHeading = cleanHeading.toLowerCase()
    const matches: OrderedCandidate[] = []
    for (let p = 0; p < paragraphs.length; p += 1) {
      if (paragraphStartsWithHeading(paragraphs[p].text, lowerHeading)) {
        matches.push({ pos: p, end: p + 1, score: 2 })
      } else if (lowerParagraphs[p].includes(lowerHeading)) {
        matches.push({ pos: p, end: p + 1, score: 1 })
      }
    }
    return matches
  })
  const chosenAnchors = selectBestOrderedMatches(paragraphCandidates)
  for (let h = 0; h < anchors.length; h += 1) {
    const match = chosenAnchors[h]
    if (match) {
      const paragraph = paragraphs[match.pos]
      anchors[h].paragraphId = paragraph.id
      paragraph.headingIndex = h
    }
  }

  return {
    paragraphs,
    anchors,
    firstMatchedParagraphId,
    matchedParagraphIds,
    matchedCount
  }
}

export async function loadBookmarkSnapshotDetail(
  bookmarkId: string,
  options: LoadBookmarkSnapshotDetailOptions = {}
): Promise<BookmarkSnapshotDetail> {
  const normalizedBookmarkId = String(bookmarkId || '').trim()
  const highlightTerms = extractSnapshotHighlightTerms(options.highlightQuery || '')
  const fallbackTitle = String(options.fallbackTitle || '').trim()
  const fallbackUrl = String(options.fallbackUrl || '').trim()

  if (!normalizedBookmarkId) {
    return {
      status: 'empty',
      bookmarkId: '',
      record: null,
      title: fallbackTitle,
      url: fallbackUrl,
      sourceLabel: '',
      extractedDateLabel: '',
      headings: [],
      summary: '',
      fullText: '',
      paragraphs: [],
      copyText: '',
      highlightTerms,
      firstMatchedParagraphId: null,
      matchedParagraphIds: [],
      matchedCount: 0,
      estimatedReadMinutes: 0,
      savedHighlights: [],
      warnings: []
    }
  }

  const index = await (options.loadIndex ?? loadContentSnapshotIndex)()
  const record = index.records[normalizedBookmarkId] || null
  if (!record) {
    const savedHighlights = await readSavedHighlightsSafely(
      normalizedBookmarkId,
      fallbackUrl,
      options.loadTagIndex
    )
    return {
      status: 'empty',
      bookmarkId: normalizedBookmarkId,
      record: null,
      title: fallbackTitle,
      url: fallbackUrl,
      sourceLabel: '',
      extractedDateLabel: '',
      headings: [],
      summary: '',
      fullText: '',
      paragraphs: [],
      copyText: '',
      highlightTerms,
      firstMatchedParagraphId: null,
      matchedParagraphIds: [],
      matchedCount: 0,
      estimatedReadMinutes: 0,
      savedHighlights,
      warnings: []
    }
  }

  let fullText = ''
  if (record.fullTextStorage === 'local') {
    fullText = String(record.fullText || '').trim()
  } else if (record.fullTextStorage === 'idb') {
    const fullTextId = String(record.fullTextRef || record.snapshotId || '').trim()
    fullText = String(await (options.loadFullText ?? readContentSnapshotFullText)(fullTextId) || '').trim()
  }

  const summary = String(record.summary || '').trim()
  const resolvedTitle = record.title || fallbackTitle || record.finalUrl || record.url || fallbackUrl || '未命名书签'
  const resolvedUrl = record.finalUrl || record.url || fallbackUrl
  const sourceLabel = formatSnapshotSourceLabel(record.source)
  const extractedDateLabel = formatSnapshotExtractedDate(record.extractedAt)
  const savedHighlights = await readSavedHighlightsSafely(
    normalizedBookmarkId,
    resolvedUrl,
    options.loadTagIndex
  )

  if (fullText) {
    const built = buildSnapshotReaderSegments(fullText, record.headings || [], highlightTerms)
    return {
      status: 'ready',
      bookmarkId: normalizedBookmarkId,
      record,
      title: resolvedTitle,
      url: resolvedUrl,
      sourceLabel,
      extractedDateLabel,
      headings: built.anchors,
      summary,
      fullText,
      paragraphs: built.paragraphs,
      copyText: fullText,
      highlightTerms,
      firstMatchedParagraphId: built.firstMatchedParagraphId,
      matchedParagraphIds: built.matchedParagraphIds,
      matchedCount: built.matchedCount,
      estimatedReadMinutes: estimateSnapshotReadMinutes(fullText),
      savedHighlights,
      warnings: record.warnings || []
    }
  }

  if (summary) {
    const built = buildSnapshotReaderSegments(summary, record.headings || [], highlightTerms)
    return {
      status: 'summary-only',
      bookmarkId: normalizedBookmarkId,
      record,
      title: resolvedTitle,
      url: resolvedUrl,
      sourceLabel,
      extractedDateLabel,
      headings: built.anchors,
      summary,
      fullText: '',
      paragraphs: built.paragraphs,
      copyText: summary,
      highlightTerms,
      firstMatchedParagraphId: built.firstMatchedParagraphId,
      matchedParagraphIds: built.matchedParagraphIds,
      matchedCount: built.matchedCount,
      estimatedReadMinutes: estimateSnapshotReadMinutes(summary),
      savedHighlights,
      warnings: record.warnings || []
    }
  }

  return {
    status: 'empty',
    bookmarkId: normalizedBookmarkId,
    record,
    title: resolvedTitle,
    url: resolvedUrl,
    sourceLabel,
    extractedDateLabel,
    headings: (record.headings || []).map((label, index) => ({ index, label, paragraphId: null })),
    summary: '',
    fullText: '',
    paragraphs: [],
    copyText: '',
    highlightTerms,
    firstMatchedParagraphId: null,
    matchedParagraphIds: [],
    matchedCount: 0,
    estimatedReadMinutes: 0,
    savedHighlights,
    warnings: record.warnings || []
  }
}

export const SNAPSHOT_READING_PROGRESS_STORAGE_KEY = 'curator:snapshot-reading-progress:v1'
export const SNAPSHOT_READING_PROGRESS_MAX_ENTRIES = 64
const SNAPSHOT_PROGRESS_MIN_RATIO = 0.03
const SNAPSHOT_PROGRESS_DONE_RATIO = 0.98

interface StoredReadingProgressEntry {
  ratio: number
  updatedAt: number
}

function readReadingProgressMap(
  storage?: Pick<Storage, 'getItem'> | null
): Record<string, StoredReadingProgressEntry> {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null)
    const raw = store?.getItem(SNAPSHOT_READING_PROGRESS_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const clean: Record<string, StoredReadingProgressEntry> = {}
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!id || !value || typeof value !== 'object') continue
      const ratio = Number((value as StoredReadingProgressEntry).ratio)
      const updatedAt = Number((value as StoredReadingProgressEntry).updatedAt)
      if (Number.isFinite(ratio) && ratio >= SNAPSHOT_PROGRESS_MIN_RATIO && ratio < SNAPSHOT_PROGRESS_DONE_RATIO) {
        clean[id] = { ratio, updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0 }
      }
    }
    return clean
  } catch {
    return {}
  }
}

export function readSnapshotReadingProgress(
  bookmarkId: string,
  storage?: Pick<Storage, 'getItem'> | null
): number | null {
  const id = String(bookmarkId || '').trim()
  if (!id) return null
  const entry = readReadingProgressMap(storage)[id]
  return entry ? entry.ratio : null
}

export function writeSnapshotReadingProgress(
  bookmarkId: string,
  ratio: number,
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null,
  now = Date.now()
): void {
  const id = String(bookmarkId || '').trim()
  if (!id || !Number.isFinite(ratio)) return
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : null)
    if (!store) return
    const map = readReadingProgressMap(store)
    if (ratio < SNAPSHOT_PROGRESS_MIN_RATIO || ratio >= SNAPSHOT_PROGRESS_DONE_RATIO) {
      if (!(id in map)) return
      delete map[id]
    } else {
      map[id] = { ratio: Math.round(ratio * 1000) / 1000, updatedAt: now }
      const entries = Object.entries(map)
      if (entries.length > SNAPSHOT_READING_PROGRESS_MAX_ENTRIES) {
        entries.sort((left, right) => right[1].updatedAt - left[1].updatedAt)
        const trimmed: Record<string, StoredReadingProgressEntry> = {}
        for (const [key, value] of entries.slice(0, SNAPSHOT_READING_PROGRESS_MAX_ENTRIES)) {
          trimmed[key] = value
        }
        store.setItem(SNAPSHOT_READING_PROGRESS_STORAGE_KEY, JSON.stringify(trimmed))
        return
      }
    }
    store.setItem(SNAPSHOT_READING_PROGRESS_STORAGE_KEY, JSON.stringify(map))
  } catch {
    // Ignore storage quota or sandbox errors.
  }
}

export function resolveAdjacentHeadingAnchor(
  anchors: readonly SnapshotHeadingAnchor[],
  primaryIndex: number | null,
  direction: 1 | -1
): SnapshotHeadingAnchor | null {
  const linked = anchors.filter((anchor) => Boolean(anchor.paragraphId))
  if (linked.length === 0) return null
  if (primaryIndex === null) {
    return direction > 0 ? linked[0] : linked[linked.length - 1]
  }
  const currentPos = linked.findIndex((anchor) => anchor.index === primaryIndex)
  if (currentPos === -1) {
    return direction > 0
      ? (linked.find((anchor) => anchor.index > primaryIndex) ?? linked[linked.length - 1])
      : ([...linked].reverse().find((anchor) => anchor.index < primaryIndex) ?? linked[0])
  }
  const nextPos = Math.max(0, Math.min(linked.length - 1, currentPos + direction))
  return linked[nextPos] ?? null
}

export async function loadContentSnapshotBookmarkIdSet(
  loadIndex: () => Promise<ContentSnapshotIndex> = loadContentSnapshotIndex
): Promise<Set<string>> {
  const index = await loadIndex()
  const ids = new Set<string>()
  for (const [bookmarkId, record] of Object.entries(index.records || {})) {
    if (!record) continue
    const hasText =
      record.fullTextStorage === 'idb' ||
      Boolean(String(record.fullText || '').trim()) ||
      Boolean(String(record.summary || '').trim())
    if (hasText) {
      ids.add(bookmarkId)
    }
  }
  return ids
}
