import {
  BOOKMARK_TAG_NOTES_LIMIT,
  getEffectiveBookmarkTags,
  normalizeBookmarkNotes,
  normalizeBookmarkTagUrl,
  type BookmarkTagIndex,
  type BookmarkTagRecord
} from './bookmark-tags.js'
import { foldSearchDiacritics, parseSimpleFilterQuery } from './text.js'
import type { BookmarkRecord } from './types.js'

export interface BookmarkHighlightClip {
  quote: string
  fragmentUrl: string
  blockIndex: number
}

export interface BookmarkHighlightEntry {
  bookmarkId: string
  sourceRecordId: string
  fallbackOrphanIds: string[]
  title: string
  url: string
  domain: string
  path: string
  tags: string[]
  notes: string
  clips: BookmarkHighlightClip[]
  plainNotes: string
  updatedAt: number
  existsInBookmarks: boolean
}

export interface ResolvedHighlightStoredNotes {
  sourceRecordId: string
  notes: string
  orphanRecordIds: string[]
}

export type HighlightsFilterMode = 'all' | 'clips-only' | 'notes-only'
export type HighlightsSortMode = 'updated-desc' | 'clips-desc' | 'title-asc'

export interface HighlightsFilterOptions {
  mode: HighlightsFilterMode
  query: string
  tag: string
  sort: HighlightsSortMode
}

export interface ParsedBookmarkNotes {
  clips: BookmarkHighlightClip[]
  plainNotes: string
}

export interface HighlightTagCount {
  tag: string
  count: number
}

interface ParsedBlockResult {
  clip: BookmarkHighlightClip | null
  extraPlainText: string
}

export function parseSafeHttpUrl(candidateUrl: string): URL | null {
  if (typeof candidateUrl !== 'string') {
    return null
  }
  const trimmedUrl = candidateUrl.trim()
  if (
    !trimmedUrl ||
    /[\u0000-\u001F\u007F\s]/.test(trimmedUrl) ||
    !/^https?:\/\/[^/]/i.test(trimmedUrl)
  ) {
    return null
  }
  try {
    const parsedUrl = new URL(trimmedUrl)
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return null
    }
    return parsedUrl.hostname ? parsedUrl : null
  } catch {
    return null
  }
}

export function extractSafeDomain(rawUrl: string): string {
  const parsedUrl = parseSafeHttpUrl(rawUrl)
  if (!parsedUrl) {
    return ''
  }
  return parsedUrl.hostname.replace(/^www\./i, '').toLowerCase()
}

function splitNotesIntoBlocks(rawNotes: string): string[] {
  const normalized = String(rawNotes ?? '').replace(/\r\n?/g, '\n').trim()
  if (!normalized) {
    return []
  }
  return normalized
    .split(/\n[ \t]*\n+/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0)
}

function parseSingleNotesBlock(block: string, blockIndex: number): ParsedBlockResult {
  const lines = block.split('\n')
  const firstLine = lines[0] ?? ''
  if (!firstLine.trimStart().startsWith('>')) {
    return { clip: null, extraPlainText: block }
  }

  const quoteLines: string[] = []
  let lineCursor = 0
  while (lineCursor < lines.length && lines[lineCursor].trimStart().startsWith('>')) {
    quoteLines.push(lines[lineCursor].trimStart().replace(/^>[ \t]?/, '').trimEnd())
    lineCursor += 1
  }

  const quote = quoteLines.join('\n').trim()
  if (!quote) {
    return { clip: null, extraPlainText: block }
  }

  let fragmentUrl = ''
  const extraLines: string[] = []
  for (let extraIndex = lineCursor; extraIndex < lines.length; extraIndex += 1) {
    const rawLine = lines[extraIndex]
    const trimmedLine = rawLine.trim()
    if (!trimmedLine) {
      continue
    }
    if (!fragmentUrl && parseSafeHttpUrl(trimmedLine)) {
      fragmentUrl = trimmedLine
      continue
    }
    extraLines.push(rawLine.trimEnd())
  }

  return {
    clip: {
      quote,
      fragmentUrl,
      blockIndex
    },
    extraPlainText: extraLines.join('\n').trim()
  }
}

export function parseBookmarkNotesBlocks(rawNotes: string): ParsedBookmarkNotes {
  const blocks = splitNotesIntoBlocks(rawNotes)
  if (blocks.length === 0) {
    return { clips: [], plainNotes: '' }
  }

  const clips: BookmarkHighlightClip[] = []
  const plainBlocks: string[] = []

  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    const parsed = parseSingleNotesBlock(blocks[blockIndex], blockIndex)
    if (parsed.clip) {
      clips.push(parsed.clip)
    }
    if (parsed.extraPlainText) {
      plainBlocks.push(parsed.extraPlainText)
    }
  }

  return {
    clips,
    plainNotes: plainBlocks.join('\n\n')
  }
}

function resolveRecordUpdatedAt(record: BookmarkTagRecord | null | undefined): number {
  if (!record) {
    return 0
  }
  const notesUpdatedAt =
    typeof record.notesUpdatedAt === 'number' && Number.isFinite(record.notesUpdatedAt)
      ? record.notesUpdatedAt
      : 0
  const manualUpdatedAt =
    typeof record.manualUpdatedAt === 'number' && Number.isFinite(record.manualUpdatedAt)
      ? record.manualUpdatedAt
      : 0
  const updatedAt =
    typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)
      ? record.updatedAt
      : 0
  return notesUpdatedAt || manualUpdatedAt || updatedAt || 0
}

function compareTitles(leftTitle: string, rightTitle: string): number {
  return leftTitle.localeCompare(rightTitle, 'zh-CN', { sensitivity: 'base' })
}

function compareEntriesByUpdatedDesc(
  leftEntry: BookmarkHighlightEntry,
  rightEntry: BookmarkHighlightEntry
): number {
  if (rightEntry.updatedAt !== leftEntry.updatedAt) {
    return rightEntry.updatedAt - leftEntry.updatedAt
  }
  const titleDiff = compareTitles(leftEntry.title, rightEntry.title)
  if (titleDiff !== 0) {
    return titleDiff
  }
  return leftEntry.bookmarkId.localeCompare(rightEntry.bookmarkId)
}

interface OrphanRecordCandidate {
  recordId: string
  record: BookmarkTagRecord
  updatedAt: number
  notes: string
}

function compareOrphanCandidatesDesc(
  leftCandidate: OrphanRecordCandidate,
  rightCandidate: OrphanRecordCandidate
): number {
  if (rightCandidate.updatedAt !== leftCandidate.updatedAt) {
    return rightCandidate.updatedAt - leftCandidate.updatedAt
  }
  return leftCandidate.recordId.localeCompare(rightCandidate.recordId)
}

function collectRecordUrlKeys(url: string | undefined, normalizedUrl?: string | undefined): string[] {
  const keys = new Set<string>()
  const computedKey = normalizeBookmarkTagUrl(url)
  if (computedKey) {
    keys.add(computedKey)
  }
  const storedKey = String(normalizedUrl || '').trim()
  if (storedKey) {
    keys.add(storedKey)
  }
  return Array.from(keys)
}

export function resolveHighlightEntryStoredNotes(
  entry: Pick<BookmarkHighlightEntry, 'bookmarkId' | 'url'> & {
    normalizedUrl?: string
    fallbackOrphanIds?: readonly string[]
  },
  tagIndex: BookmarkTagIndex | null | undefined,
  liveBookmarkIds: ReadonlySet<string>
): ResolvedHighlightStoredNotes {
  const rawRecords = tagIndex?.records ?? {}
  const entryId = String(entry.bookmarkId || '').trim()
  let directRecord = entryId ? rawRecords[entryId] : undefined
  if (!directRecord && entryId) {
    for (const [recordKey, record] of Object.entries(rawRecords)) {
      if (!record || typeof record !== 'object') {
        continue
      }
      const canonicalId = String(record.bookmarkId || recordKey).trim()
      if (canonicalId === entryId) {
        directRecord = record
        break
      }
    }
  }

  const directNotes = normalizeBookmarkNotes(directRecord?.notes)
  if (directNotes) {
    return {
      sourceRecordId: entryId,
      notes: directNotes,
      orphanRecordIds: []
    }
  }

  const lookupKeySet = new Set(collectRecordUrlKeys(entry.url, entry.normalizedUrl))
  const trackedFallbackIds = new Set(
    (entry.fallbackOrphanIds ?? []).map((id) => String(id || '').trim()).filter(Boolean)
  )
  const matchingOrphans: OrphanRecordCandidate[] = []
  const seenOrphanIds = new Set<string>()

  for (const [recordKey, record] of Object.entries(rawRecords)) {
    if (!record || typeof record !== 'object') {
      continue
    }
    const recordId = String(record.bookmarkId || recordKey).trim()
    if (!recordId || recordId === entryId || seenOrphanIds.has(recordId)) {
      continue
    }
    if (liveBookmarkIds.has(recordId) || liveBookmarkIds.has(recordKey)) {
      continue
    }
    const recordNotes = normalizeBookmarkNotes(record.notes)
    if (!recordNotes) {
      continue
    }
    const recordUrlKeys = collectRecordUrlKeys(record.url, record.normalizedUrl)
    const urlMatched = recordUrlKeys.some((key) => lookupKeySet.has(key))
    const trackedMatched = trackedFallbackIds.has(recordId) || trackedFallbackIds.has(recordKey)
    if (!urlMatched && !trackedMatched) {
      continue
    }
    seenOrphanIds.add(recordId)
    matchingOrphans.push({
      recordId,
      record,
      updatedAt: resolveRecordUpdatedAt(record),
      notes: recordNotes
    })
  }

  if (matchingOrphans.length === 0) {
    return {
      sourceRecordId: entryId,
      notes: '',
      orphanRecordIds: []
    }
  }

  matchingOrphans.sort(compareOrphanCandidatesDesc)
  return {
    sourceRecordId: matchingOrphans[0].recordId,
    notes: matchingOrphans[0].notes,
    orphanRecordIds: matchingOrphans.map((candidate) => candidate.recordId)
  }
}

export function buildBookmarkHighlightEntries(
  bookmarks: readonly BookmarkRecord[],
  tagIndex: BookmarkTagIndex | null | undefined
): BookmarkHighlightEntry[] {
  const rawRecords = tagIndex?.records ?? {}
  const liveBookmarkIds = new Set<string>()
  for (const bookmark of bookmarks) {
    if (bookmark?.id) {
      liveBookmarkIds.add(String(bookmark.id))
    }
  }

  const recordsByBookmarkId = new Map<string, BookmarkTagRecord>()
  const fallbackOrphansByUrl = new Map<string, OrphanRecordCandidate[]>()

  for (const [recordKey, record] of Object.entries(rawRecords)) {
    if (!record || typeof record !== 'object') {
      continue
    }
    const canonicalId = String(record.bookmarkId || recordKey).trim()
    if (canonicalId) {
      recordsByBookmarkId.set(canonicalId, record)
    }
    if (recordKey && !recordsByBookmarkId.has(recordKey)) {
      recordsByBookmarkId.set(recordKey, record)
    }

    const normalizedNotes = normalizeBookmarkNotes(record.notes)
    if (!normalizedNotes) {
      continue
    }
    const ownedByLiveBookmark = liveBookmarkIds.has(canonicalId) || liveBookmarkIds.has(recordKey)
    if (ownedByLiveBookmark) {
      continue
    }
    const candidate: OrphanRecordCandidate = {
      recordId: canonicalId || recordKey,
      record,
      updatedAt: resolveRecordUpdatedAt(record),
      notes: normalizedNotes
    }
    const candidateUrlKeys = collectRecordUrlKeys(record.url, record.normalizedUrl)
    for (const urlKey of candidateUrlKeys) {
      const bucket = fallbackOrphansByUrl.get(urlKey)
      if (bucket) {
        bucket.push(candidate)
      } else {
        fallbackOrphansByUrl.set(urlKey, [candidate])
      }
    }
  }

  const matchedRecords = new Set<BookmarkTagRecord>()
  const entries: BookmarkHighlightEntry[] = []

  for (const bookmark of bookmarks) {
    const bookmarkId = String(bookmark.id || '').trim()
    if (!bookmarkId) {
      continue
    }

    const directRecord = recordsByBookmarkId.get(bookmarkId)
    const directNotes = normalizeBookmarkNotes(directRecord?.notes)
    let notesRecord: BookmarkTagRecord | undefined = directNotes ? directRecord : undefined
    let sourceRecordId = bookmarkId
    let fallbackOrphanIds: string[] = []

    if (!notesRecord) {
      const lookupKeys = collectRecordUrlKeys(bookmark.url, bookmark.normalizedUrl)
      const candidateByRecord = new Map<BookmarkTagRecord, OrphanRecordCandidate>()

      for (const lookupKey of lookupKeys) {
        const bucket = fallbackOrphansByUrl.get(lookupKey)
        if (!bucket) {
          continue
        }
        for (const candidate of bucket) {
          if (!matchedRecords.has(candidate.record)) {
            candidateByRecord.set(candidate.record, candidate)
          }
        }
      }

      if (candidateByRecord.size > 0) {
        const unclaimedOrphans = Array.from(candidateByRecord.values()).sort(
          compareOrphanCandidatesDesc
        )
        const newestOrphan = unclaimedOrphans[0]
        notesRecord = newestOrphan.record
        sourceRecordId = newestOrphan.recordId
        fallbackOrphanIds = Array.from(
          new Set(unclaimedOrphans.map((candidate) => candidate.recordId))
        )
        for (const candidate of unclaimedOrphans) {
          matchedRecords.add(candidate.record)
        }
      }
    }

    const resolvedNotes = normalizeBookmarkNotes(notesRecord?.notes)
    if (!resolvedNotes || !notesRecord) {
      continue
    }

    matchedRecords.add(notesRecord)
    if (directRecord) {
      matchedRecords.add(directRecord)
    }

    const parsedNotes = parseBookmarkNotesBlocks(resolvedNotes)
    const directTags = getEffectiveBookmarkTags(directRecord)
    const effectiveTags = directTags.length > 0 ? directTags : getEffectiveBookmarkTags(notesRecord)
    const resolvedDomain = extractSafeDomain(bookmark.url)
    const resolvedTitle = String(bookmark.title || '').trim() || resolvedDomain || String(bookmark.url || '').trim()

    entries.push({
      bookmarkId,
      sourceRecordId,
      fallbackOrphanIds,
      title: resolvedTitle,
      url: String(bookmark.url || '').trim(),
      domain: resolvedDomain,
      path: String(bookmark.path || notesRecord.path || '').trim(),
      tags: effectiveTags,
      notes: resolvedNotes,
      clips: parsedNotes.clips,
      plainNotes: parsedNotes.plainNotes,
      updatedAt: resolveRecordUpdatedAt(notesRecord),
      existsInBookmarks: true
    })
  }

  for (const [recordKey, record] of Object.entries(rawRecords)) {
    if (!record || typeof record !== 'object' || matchedRecords.has(record)) {
      continue
    }
    const recordId = String(record.bookmarkId || recordKey).trim()
    if (!recordId || liveBookmarkIds.has(recordId)) {
      continue
    }
    const resolvedNotes = normalizeBookmarkNotes(record.notes)
    if (!resolvedNotes) {
      continue
    }
    const recordUrl = String(record.url || '').trim()
    if (!parseSafeHttpUrl(recordUrl)) {
      continue
    }

    const parsedNotes = parseBookmarkNotesBlocks(resolvedNotes)
    const domain = extractSafeDomain(recordUrl)
    const title = String(record.title || '').trim() || domain || recordUrl

    entries.push({
      bookmarkId: recordId,
      sourceRecordId: recordId,
      fallbackOrphanIds: [],
      title,
      url: recordUrl,
      domain,
      path: String(record.path || '').trim(),
      tags: getEffectiveBookmarkTags(record),
      notes: resolvedNotes,
      clips: parsedNotes.clips,
      plainNotes: parsedNotes.plainNotes,
      updatedAt: resolveRecordUpdatedAt(record),
      existsInBookmarks: false
    })
  }

  return entries.sort(compareEntriesByUpdatedDesc)
}

export function filterBookmarkHighlightEntries(
  entries: readonly BookmarkHighlightEntry[],
  options: HighlightsFilterOptions
): BookmarkHighlightEntry[] {
  const { include, exclude } = parseSimpleFilterQuery(options.query)
  const hasQuery = include.length > 0 || exclude.length > 0
  const normalizedTag = String(options.tag ?? '').trim()

  const filtered = entries.filter((entry) => {
    if (options.mode === 'clips-only' && entry.clips.length === 0) {
      return false
    }
    if (
      options.mode === 'notes-only' &&
      (entry.clips.length > 0 || entry.plainNotes.trim().length === 0)
    ) {
      return false
    }
    if (normalizedTag && !entry.tags.includes(normalizedTag)) {
      return false
    }
    if (hasQuery) {
      const searchableFields = [
        entry.title,
        entry.url,
        entry.domain,
        entry.path,
        entry.notes,
        ...entry.tags
      ].map((fieldValue) => foldSearchDiacritics(fieldValue).toLowerCase())
      if (exclude.some((term) => searchableFields.some((field) => field.includes(term)))) {
        return false
      }
      if (!include.every((term) => searchableFields.some((field) => field.includes(term)))) {
        return false
      }
    }
    return true
  })

  const sorted = [...filtered]
  sorted.sort((leftEntry, rightEntry) => {
    if (options.sort === 'clips-desc') {
      if (rightEntry.clips.length !== leftEntry.clips.length) {
        return rightEntry.clips.length - leftEntry.clips.length
      }
      return compareEntriesByUpdatedDesc(leftEntry, rightEntry)
    }
    if (options.sort === 'title-asc') {
      const titleDiff = compareTitles(leftEntry.title, rightEntry.title)
      if (titleDiff !== 0) {
        return titleDiff
      }
      return compareEntriesByUpdatedDesc(leftEntry, rightEntry)
    }
    return compareEntriesByUpdatedDesc(leftEntry, rightEntry)
  })

  return sorted
}

export type ReplaceBookmarkPlainNotesResult =
  | { ok: true; notes: string; preservedClipCount: number }
  | { ok: false; error: string; maxPlainNotesLength: number }

function sanitizePlainNotesWithoutTruncating(value: string): string {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\t/g, ' ')
    .trim()
}

function formatClipBlockForStorage(clip: BookmarkHighlightClip): string {
  const quoted = clip.quote
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
  return clip.fragmentUrl ? `${quoted}\n${clip.fragmentUrl}` : quoted
}

export function replaceBookmarkPlainNotesPreservingClips(
  existingRawNotes: string,
  nextPlainNotes: string,
  limit = BOOKMARK_TAG_NOTES_LIMIT
): ReplaceBookmarkPlainNotesResult {
  const parsed = parseBookmarkNotesBlocks(existingRawNotes)
  const clipBlocks = parsed.clips.map(formatClipBlockForStorage)
  const cleanedPlain = sanitizePlainNotesWithoutTruncating(nextPlainNotes)
  const parts = cleanedPlain ? [...clipBlocks, cleanedPlain] : [...clipBlocks]
  const combined = parts.join('\n\n')
  const clipsSection = clipBlocks.join('\n\n')
  const separatorLength = clipBlocks.length > 0 ? 2 : 0
  const maxPlainNotesLength = Math.max(0, limit - clipsSection.length - separatorLength)

  if (combined.length > limit) {
    const error = clipBlocks.length > 0
      ? `笔记与已有 ${clipBlocks.length} 条摘录合计超过 ${limit} 字上限（当前还可输入 ${maxPlainNotesLength} 字），未保存以防截断摘录。`
      : `书签笔记不能超过 ${limit} 字（当前 ${combined.length} 字）。`
    return { ok: false, error, maxPlainNotesLength }
  }

  return { ok: true, notes: combined, preservedClipCount: clipBlocks.length }
}

export function removeHighlightClipFromNotes(rawNotes: string, blockIndex: number): string {
  const blocks = splitNotesIntoBlocks(rawNotes)
  if (!Number.isInteger(blockIndex) || blockIndex < 0 || blockIndex >= blocks.length) {
    return blocks.join('\n\n')
  }

  const targetParsed = parseSingleNotesBlock(blocks[blockIndex], blockIndex)
  if (!targetParsed.clip) {
    return blocks.join('\n\n')
  }

  const remainingBlocks: string[] = []
  for (let currentIndex = 0; currentIndex < blocks.length; currentIndex += 1) {
    if (currentIndex !== blockIndex) {
      remainingBlocks.push(blocks[currentIndex])
    } else if (targetParsed.extraPlainText) {
      remainingBlocks.push(targetParsed.extraPlainText)
    }
  }

  return remainingBlocks.join('\n\n').trim()
}

export function collectHighlightTags(
  entries: readonly BookmarkHighlightEntry[]
): HighlightTagCount[] {
  const countsByTag = new Map<string, number>()
  for (const entry of entries) {
    for (const tag of entry.tags) {
      countsByTag.set(tag, (countsByTag.get(tag) ?? 0) + 1)
    }
  }
  return [...countsByTag.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((leftTag, rightTag) => {
      if (rightTag.count !== leftTag.count) {
        return rightTag.count - leftTag.count
      }
      return compareTitles(leftTag.tag, rightTag.tag)
    })
}

function escapeMarkdownLinkLabel(rawLabel: string): string {
  return String(rawLabel ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n+/g, ' ')
    .trim()
    .replace(/([\\[\]()])/g, '\\$1')
}

function escapeMarkdownLinkUrl(rawUrl: string): string {
  return String(rawUrl ?? '')
    .trim()
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\[/g, '%5B')
    .replace(/\]/g, '%5D')
    .replace(/</g, '%3C')
    .replace(/>/g, '%3E')
    .replace(/\s/g, '%20')
}

function formatMarkdownTag(rawTag: string): string {
  return String(rawTag ?? '')
    .trim()
    .replace(/^#+/, '')
    .replace(/\s+/g, '-')
}

function formatExportTimestamp(timestamp: number): string {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) {
    return ''
  }
  const year = String(date.getFullYear())
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${year}-${month}-${day} ${hours}:${minutes}`
}

export function formatHighlightEntryToMarkdown(entry: BookmarkHighlightEntry): string {
  const lines: string[] = []
  const safeTitle = escapeMarkdownLinkLabel(entry.title || entry.url || '未命名书签')
  if (parseSafeHttpUrl(entry.url)) {
    lines.push(`## [${safeTitle}](${escapeMarkdownLinkUrl(entry.url)})`)
  } else {
    lines.push(`## ${safeTitle}`)
  }

  if (entry.tags.length > 0) {
    const formattedTags = entry.tags
      .map((tag) => formatMarkdownTag(tag))
      .filter((tag) => tag.length > 0)
      .map((tag) => `#${tag}`)
    if (formattedTags.length > 0) {
      lines.push('', formattedTags.join(' '))
    }
  }

  for (const clip of entry.clips) {
    const quotedLines = clip.quote
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n')
    lines.push('', quotedLines)
    if (parseSafeHttpUrl(clip.fragmentUrl)) {
      lines.push(`[定位原文高亮](${escapeMarkdownLinkUrl(clip.fragmentUrl)})`)
    }
  }

  if (entry.plainNotes.trim()) {
    lines.push('', entry.plainNotes.trim())
  }

  return lines.join('\n')
}

export function exportHighlightsToMarkdown(
  entries: readonly BookmarkHighlightEntry[],
  exportedAt = Date.now()
): string {
  const totalClips = entries.reduce((sum, entry) => sum + entry.clips.length, 0)
  const timestampText = formatExportTimestamp(exportedAt)
  const summaryParts = [
    timestampText ? `导出时间：${timestampText}` : '',
    `共 ${entries.length} 条书签笔记`,
    `${totalClips} 条网页摘录`
  ].filter((part) => part.length > 0)

  const sections: string[] = [
    '# Curator 书签摘录与笔记',
    summaryParts.join(' · ')
  ]

  for (const entry of entries) {
    sections.push(formatHighlightEntryToMarkdown(entry))
  }

  return `${sections.join('\n\n')}\n`
}
