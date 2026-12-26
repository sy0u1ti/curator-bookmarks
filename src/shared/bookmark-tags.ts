import { STORAGE_KEYS } from './constants.js'
import {
  applyBookmarkTagRecordsDeltaInRepository,
  clearBookmarkTagIndexInRepository,
  configureBookmarkTagRepository,
  loadBookmarkTagIndexFromRepository,
  loadBookmarkTagIndexReadOnlyFromRepository,
  resetBookmarkTagRepositoryForTest,
  restoreBookmarkTagIndexInRepositoryStrict,
  saveBookmarkTagIndexToRepository,
  updateBookmarkTagIndexInRepository
} from './repositories/tag-repository.js'
import {
  withLocalStorageTransaction,
  type LocalStorageTransaction
} from './storage.js'
import { buildDuplicateKey } from './text.js'
import type { BookmarkRecord } from './types.js'

export const BOOKMARK_TAG_SCHEMA_VERSION = 1
export const BOOKMARK_TAG_INDEX_VERSION = 1
const BOOKMARK_TAG_SUMMARY_LIMIT = 500
export const BOOKMARK_TAG_NOTES_LIMIT = 1000
export const BOOKMARK_TAG_TOPICS_LIMIT = 8
export const BOOKMARK_TAG_TAGS_LIMIT = 12
export const BOOKMARK_TAG_ALIASES_LIMIT = 20
export const BOOKMARK_TAG_FIELD_LIMIT = 40
export const BOOKMARK_TAG_TAG_TEXT_LIMIT = 24
const BOOKMARK_TAG_INDEX_SAFE_BYTES = 4 * 1024 * 1024

const TRACKING_PARAM_NAMES = new Set([
  'fbclid',
  'gclid',
  'yclid',
  'mc_cid',
  'mc_eid',
  'spm',
  'igshid',
  'msclkid',
  'ref',
  'ref_src'
])

const GENERIC_TAG_VALUES = new Set([
  '网站',
  '网页',
  '页面',
  '内容',
  '文章页面',
  '工具类页面',
  '首页',
  '未分类',
  '其他'
])

let bookmarkTagIndexWriteQueue: Promise<unknown> = Promise.resolve()

export type BookmarkTagSource = 'ai_naming' | 'auto_analyze' | 'popup_smart' | 'imported' | 'manual'

export interface BookmarkTagExtraction {
  status: string
  source: string
  warnings: string[]
}

export interface BookmarkTagRecord {
  schemaVersion: 1
  bookmarkId: string
  url: string
  normalizedUrl: string
  duplicateKey: string
  title: string
  path: string
  summary: string
  contentType: string
  topics: string[]
  tags: string[]
  manualTags?: string[]
  manualUpdatedAt?: number
  notes?: string
  notesUpdatedAt?: number
  aliases: string[]
  confidence: number
  source: BookmarkTagSource
  model: string
  extraction: BookmarkTagExtraction
  generatedAt: number
  updatedAt: number
}

export interface BookmarkTagIndex {
  version: 1
  updatedAt: number
  records: Record<string, BookmarkTagRecord>
}

export interface BookmarkTagAnalysisInput {
  summary?: unknown
  contentType?: unknown
  content_type?: unknown
  topics?: unknown
  tags?: unknown
  aliases?: unknown
  confidence?: unknown
  model?: unknown
  extraction?: unknown
}

export type BookmarkTagTargetInput = Partial<BookmarkRecord> & {
  id?: unknown
  bookmarkId?: unknown
  title?: unknown
  url?: unknown
  path?: unknown
}

export interface BookmarkTagBuildInput {
  bookmark: BookmarkTagTargetInput
  analysis: BookmarkTagAnalysisInput
  source: BookmarkTagSource
  model?: unknown
  extraction?: unknown
  now?: number
}

export interface BookmarkManualMetadataPatch {
  manualTags?: unknown
  notes?: unknown
}

export interface BookmarkTagMutationUndoEntry {
  bookmarkId: string
  url: string
  title: string
  path: string
  previousManualTags?: string[]
  previousManualUpdatedAt?: number
  expectedManualUpdatedAt?: number
  hadRecord: boolean
}

export interface AddManualTagsDetailedResult {
  index: BookmarkTagIndex
  updatedBookmarkIds: string[]
  skippedBookmarkIds: string[]
  truncatedBookmarkIds: string[]
  undoEntries: BookmarkTagMutationUndoEntry[]
}

export interface BookmarkMetadataBackfillEntry {
  bookmark: BookmarkTagTargetInput
  manualTags?: unknown
  notes?: unknown
}

export interface BackfillBookmarkMetadataResult {
  index: BookmarkTagIndex
  updatedBookmarkIds: string[]
}

export interface BackfillBookmarkMetadataPreview {
  updatedBookmarkIds: string[]
  actionableEntries: BookmarkMetadataBackfillEntry[]
}

interface LiveBookmarkMetadataTarget {
  url: string
  title?: string
  path?: string
}

export interface BackfillMissingBookmarkMetadataOptions {
  resolveLiveBookmarks?: () => Promise<ReadonlyMap<string, LiveBookmarkMetadataTarget>>
}

export interface BookmarkTagRestoreScope {
  bookmarkIds?: Iterable<string>
  duplicateKeys?: Iterable<string>
}

interface BookmarkTagImportPayload {
  app?: string
  version?: number
  exportedAt?: number
  records?: unknown
}

export interface BookmarkTagImportResult {
  index: BookmarkTagIndex
  added: number
  overwritten: number
  skipped: number
  unmatched: number
}

type BookmarkTagImportBookmark = Partial<BookmarkRecord> & {
  id?: unknown
  url?: unknown
  title?: unknown
  path?: unknown
}

export function createEmptyBookmarkTagIndex(updatedAt = 0): BookmarkTagIndex {
  return {
    version: BOOKMARK_TAG_INDEX_VERSION,
    updatedAt,
    records: {}
  }
}

export function normalizeBookmarkTagIndex(rawIndex: unknown): BookmarkTagIndex {
  const source = rawIndex && typeof rawIndex === 'object'
    ? rawIndex as { updatedAt?: unknown; records?: unknown }
    : {}
  const rawRecords = source.records && typeof source.records === 'object'
    ? source.records as Record<string, unknown>
    : {}
  const records: Record<string, BookmarkTagRecord> = {}

  for (const [fallbackBookmarkId, rawRecord] of Object.entries(rawRecords)) {
    const record = normalizeBookmarkTagRecord(rawRecord, { bookmarkId: fallbackBookmarkId })
    if (record) {
      records[record.bookmarkId] = record
    }
  }

  return {
    version: BOOKMARK_TAG_INDEX_VERSION,
    updatedAt: normalizeTimestamp(source.updatedAt) || latestRecordUpdatedAt(records) || 0,
    records
  }
}

export function normalizeBookmarkTagRecord(
  rawRecord: unknown,
  fallback: Partial<BookmarkTagRecord> = {}
): BookmarkTagRecord | null {
  const source = rawRecord && typeof rawRecord === 'object'
    ? rawRecord as Record<string, unknown>
    : {}
  const bookmarkId = cleanText(source.bookmarkId ?? fallback.bookmarkId)
  const url = cleanText(source.url ?? fallback.url)

  if (!bookmarkId || !url) {
    return null
  }

  const normalizedUrl = normalizeBookmarkTagUrl(source.normalizedUrl ?? url)
  const duplicateKey = cleanText(source.duplicateKey) || buildBookmarkTagDuplicateKey(normalizedUrl || url)
  const generatedAt = normalizeTimestamp(source.generatedAt ?? fallback.generatedAt) || Date.now()
  const updatedAt = normalizeTimestamp(source.updatedAt ?? fallback.updatedAt) || generatedAt
  const hasManualTags = hasOwn(source, 'manualTags') || fallback.manualTags !== undefined
  const manualUpdatedAt = normalizeTimestamp(source.manualUpdatedAt ?? fallback.manualUpdatedAt) || updatedAt
  const hasNotes = hasOwn(source, 'notes') || fallback.notes !== undefined
  const notesUpdatedAt = normalizeTimestamp(source.notesUpdatedAt ?? fallback.notesUpdatedAt) || updatedAt

  const record: BookmarkTagRecord = {
    schemaVersion: BOOKMARK_TAG_SCHEMA_VERSION,
    bookmarkId,
    url,
    normalizedUrl,
    duplicateKey,
    title: cleanText(source.title ?? fallback.title, 180),
    path: cleanText(source.path ?? fallback.path, 240),
    summary: cleanText(source.summary ?? fallback.summary, BOOKMARK_TAG_SUMMARY_LIMIT),
    contentType: cleanText(source.contentType ?? source.content_type ?? fallback.contentType, BOOKMARK_TAG_FIELD_LIMIT),
    topics: normalizeTagTextList(source.topics ?? fallback.topics, BOOKMARK_TAG_TOPICS_LIMIT, BOOKMARK_TAG_FIELD_LIMIT),
    tags: normalizeBookmarkTags(source.tags ?? fallback.tags),
    aliases: normalizeTagTextList(source.aliases ?? fallback.aliases, BOOKMARK_TAG_ALIASES_LIMIT, BOOKMARK_TAG_FIELD_LIMIT),
    confidence: normalizeBookmarkTagConfidence(source.confidence ?? fallback.confidence),
    source: normalizeBookmarkTagSource(source.source ?? fallback.source),
    model: cleanText(source.model ?? fallback.model, 120),
    extraction: normalizeBookmarkTagExtraction(source.extraction ?? fallback.extraction),
    generatedAt,
    updatedAt
  }

  if (hasManualTags) {
    const manualTags = normalizeBookmarkTags(source.manualTags ?? fallback.manualTags)
    if (manualTags.length) {
      record.manualTags = manualTags
      record.manualUpdatedAt = manualUpdatedAt
    }
  }

  if (hasNotes) {
    const notes = normalizeBookmarkNotes(source.notes ?? fallback.notes)
    if (notes) {
      record.notes = notes
      record.notesUpdatedAt = notesUpdatedAt
    }
  }

  return record
}

export function buildBookmarkTagRecord({
  bookmark,
  analysis,
  source,
  model = '',
  extraction = null,
  now = Date.now()
}: BookmarkTagBuildInput): BookmarkTagRecord | null {
  const bookmarkId = cleanText(bookmark.bookmarkId ?? bookmark.id)
  const url = cleanText(bookmark.url)
  if (!bookmarkId || !url) {
    return null
  }

  return normalizeBookmarkTagRecord({
    schemaVersion: BOOKMARK_TAG_SCHEMA_VERSION,
    bookmarkId,
    url,
    normalizedUrl: normalizeBookmarkTagUrl(url),
    duplicateKey: buildBookmarkTagDuplicateKey(url),
    title: bookmark.title,
    path: bookmark.path,
    summary: analysis.summary,
    contentType: analysis.contentType ?? analysis.content_type,
    topics: analysis.topics,
    tags: analysis.tags,
    aliases: analysis.aliases,
    confidence: analysis.confidence,
    source,
    model: model || analysis.model,
    extraction: extraction || analysis.extraction,
    generatedAt: now,
    updatedAt: now
  })
}

export function hasUsefulBookmarkTagData(record: BookmarkTagRecord | null): record is BookmarkTagRecord {
  return Boolean(
    record &&
    (
      record.summary ||
      record.contentType ||
      record.topics.length ||
      record.tags.length ||
      Boolean(record.manualTags?.length) ||
      Boolean(record.notes) ||
      record.aliases.length
    )
  )
}

export function normalizeBookmarkNotes(
  value: unknown,
  limit = BOOKMARK_TAG_NOTES_LIMIT
): string {
  const text = String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\t/g, ' ')
    .trim()
  if (!text) {
    return ''
  }
  return text.length <= limit ? text : text.slice(0, limit).trim()
}

export function getEffectiveBookmarkTags(record: BookmarkTagRecord | null | undefined): string[] {
  if (!record) {
    return []
  }

  const manualTags = normalizeBookmarkTags(record.manualTags)
  if (manualTags.length) {
    return manualTags
  }

  return normalizeBookmarkTags(record.tags)
}

export function normalizeBookmarkTagUrl(value: unknown): string {
  const rawUrl = cleanText(value)
  try {
    const parsedUrl = new URL(rawUrl)
    parsedUrl.hostname = parsedUrl.hostname.toLowerCase()
    parsedUrl.hash = ''

    for (const key of [...parsedUrl.searchParams.keys()]) {
      const normalizedKey = key.toLowerCase()
      if (normalizedKey.startsWith('utm_') || TRACKING_PARAM_NAMES.has(normalizedKey)) {
        parsedUrl.searchParams.delete(key)
      }
    }

    const normalized = parsedUrl.toString().replace(/\/(?=$|\?)/, '')
    return normalized
  } catch {
    return rawUrl
      .replace(/#.*$/, '')
      .replace(/\/+$/, '')
      .toLowerCase()
  }
}

export function buildBookmarkTagDuplicateKey(value: unknown): string {
  return normalizeBookmarkTagUrl(value)
}

export function normalizeBookmarkTagConfidence(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return normalizeNumericConfidence(value)
  }

  const rawText = String(value ?? '').trim().toLowerCase()
  if (!rawText) {
    return 0
  }

  const fractionMatch = rawText.match(/^(-?\d+(?:\.\d+)?)\s*\/\s*100$/)
  if (fractionMatch) {
    return clampConfidence(Number(fractionMatch[1]) / 100)
  }

  const percentMatch = rawText.match(/^(-?\d+(?:\.\d+)?)\s*%$/)
  if (percentMatch) {
    return clampConfidence(Number(percentMatch[1]) / 100)
  }

  const numeric = Number(rawText)
  if (!Number.isFinite(numeric)) {
    return 0
  }

  return normalizeNumericConfidence(numeric)
}

export function normalizeTagTextList(rawList: unknown, limit: number, itemLimit = BOOKMARK_TAG_FIELD_LIMIT): string[] {
  const values = Array.isArray(rawList)
    ? rawList
    : typeof rawList === 'string'
      ? rawList.split(/[,，、\n]/)
      : []
  const seen = new Set<string>()
  const output: string[] = []

  for (const value of values) {
    const text = cleanText(value, itemLimit)
    const key = text.toLowerCase()
    if (!text || seen.has(key)) {
      continue
    }
    seen.add(key)
    output.push(text)
    if (output.length >= limit) {
      break
    }
  }

  return output
}

export function normalizeBookmarkTags(rawList: unknown, limit = BOOKMARK_TAG_TAGS_LIMIT): string[] {
  const values = Array.isArray(rawList)
    ? rawList
    : typeof rawList === 'string'
      ? rawList.split(/[,，、\n]/)
      : []
  const seen = new Set<string>()
  const output: string[] = []

  for (const value of values) {
    const candidates = splitCompositeTag(value)
    for (const candidate of candidates) {
      const text = cleanShortTag(candidate)
      const key = text.toLowerCase()
      if (!text || seen.has(key)) {
        continue
      }
      seen.add(key)
      output.push(text)
      if (output.length >= limit) {
        return output
      }
    }
  }

  return output
}

function estimateJsonSizeBytes(value: unknown): number {
  const json = JSON.stringify(value)
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(json).length
  }
  return json.length
}

export function assertBookmarkTagIndexWithinQuota(index: BookmarkTagIndex): void {
  const size = estimateJsonSizeBytes({
    [STORAGE_KEYS.bookmarkTagIndex]: index
  })
  if (size > BOOKMARK_TAG_INDEX_SAFE_BYTES) {
    throw new Error('标签库数据过大，已阻止写入。请先导出或清理标签数据后重试。')
  }
}

configureBookmarkTagRepository({
  normalizeIndex: normalizeBookmarkTagIndex,
  normalizeRecord: normalizeBookmarkTagRecord
})

export async function loadBookmarkTagIndex(
  { transaction = null }: { transaction?: LocalStorageTransaction | null } = {}
): Promise<BookmarkTagIndex> {
  if (!transaction) {
    return withLocalStorageTransaction((activeTransaction) => {
      return loadBookmarkTagIndex({ transaction: activeTransaction })
    })
  }

  return loadBookmarkTagIndexFromRepository(transaction)
}

export async function loadBookmarkTagIndexReadOnly(): Promise<BookmarkTagIndex> {
  return loadBookmarkTagIndexReadOnlyFromRepository()
}

export async function saveBookmarkTagIndex(
  index: BookmarkTagIndex,
  {
    transaction = null,
    updatedAt = Date.now()
  }: {
    transaction?: LocalStorageTransaction | null
    updatedAt?: number
  } = {}
): Promise<BookmarkTagIndex> {
  if (!transaction) {
    return withLocalStorageTransaction((activeTransaction) => {
      return saveBookmarkTagIndex(index, {
        transaction: activeTransaction,
        updatedAt
      })
    })
  }

  const normalized = normalizeBookmarkTagIndex({
    ...index,
    updatedAt
  })
  assertBookmarkTagIndexWithinQuota(normalized)
  return saveBookmarkTagIndexToRepository(normalized, transaction)
}

export async function restoreBookmarkTagIndexSnapshot(
  index: BookmarkTagIndex,
  { transaction = null }: { transaction?: LocalStorageTransaction | null } = {}
): Promise<BookmarkTagIndex> {
  if (!transaction) {
    return withLocalStorageTransaction((activeTransaction) => {
      return restoreBookmarkTagIndexSnapshot(index, { transaction: activeTransaction })
    })
  }

  const normalized = normalizeBookmarkTagIndex(index)
  assertBookmarkTagIndexWithinQuota(normalized)
  const restored = await restoreBookmarkTagIndexInRepositoryStrict(
    normalized,
    transaction
  )
  const verified = await loadBookmarkTagIndexFromRepository(transaction)
  if (
    buildBookmarkTagIndexVerificationSignature(verified) !==
    buildBookmarkTagIndexVerificationSignature(normalized)
  ) {
    throw new Error('标签数据回滚校验失败，已保留恢复日志以便重试。')
  }
  return restored
}

function buildBookmarkTagIndexVerificationSignature(index: BookmarkTagIndex): string {
  const normalized = normalizeBookmarkTagIndex(index)
  return JSON.stringify({
    version: normalized.version,
    updatedAt: normalized.updatedAt,
    records: Object.keys(normalized.records)
      .sort()
      .map((bookmarkId) => [bookmarkId, normalized.records[bookmarkId]])
  })
}

export async function clearBookmarkTagIndex(): Promise<void> {
  await withLocalStorageTransaction((transaction) => {
    return clearBookmarkTagIndexInRepository(transaction)
  })
}

export async function upsertBookmarkTagRecords(
  records: BookmarkTagRecord[]
): Promise<BookmarkTagIndex> {
  const normalizedRecords = Array.from(new Map(
    records.flatMap((record) => {
      const normalized = normalizeBookmarkTagRecord(record)
      return hasUsefulBookmarkTagData(normalized)
        ? [[normalized.bookmarkId, normalized] as const]
        : []
    })
  ).values())
  if (!normalizedRecords.length) {
    return loadBookmarkTagIndex()
  }

  const task = bookmarkTagIndexWriteQueue.then(async () => {
    const now = Date.now()
    return withLocalStorageTransaction(async (transaction) => {
      const current = await loadBookmarkTagIndexFromRepository(transaction)
      const upserts = normalizedRecords.map((normalizedRecord) => {
        const existingRecord = current.records[normalizedRecord.bookmarkId]
        const nextRecord: BookmarkTagRecord = {
          ...normalizedRecord,
          updatedAt: now
        }
        if (existingRecord?.manualTags?.length && normalizedRecord.manualTags === undefined) {
          nextRecord.manualTags = existingRecord.manualTags
          nextRecord.manualUpdatedAt = existingRecord.manualUpdatedAt
        }
        if (existingRecord?.notes && normalizedRecord.notes === undefined) {
          nextRecord.notes = existingRecord.notes
          nextRecord.notesUpdatedAt = existingRecord.notesUpdatedAt
        }
        return nextRecord
      })
      const nextIndexForQuota = normalizeBookmarkTagIndex({
        version: BOOKMARK_TAG_INDEX_VERSION,
        updatedAt: now,
        records: {
          ...current.records,
          ...Object.fromEntries(upserts.map((record) => [record.bookmarkId, record]))
        }
      })
      assertBookmarkTagIndexWithinQuota(nextIndexForQuota)

      return applyBookmarkTagRecordsDeltaInRepository(
        current,
        { upserts, updatedAt: now },
        transaction
      )
    })
  })

  bookmarkTagIndexWriteQueue = task.catch(() => {})
  return task
}

function updateBookmarkTagIndex(
  updater: (index: BookmarkTagIndex) => BookmarkTagIndex | Promise<BookmarkTagIndex>
): Promise<BookmarkTagIndex> {
  const task = bookmarkTagIndexWriteQueue.then(() => withLocalStorageTransaction((transaction) => (
    updateBookmarkTagIndexInRepository(async (current) => {
      const nextIndex = normalizeBookmarkTagIndex(await updater(current))
      assertBookmarkTagIndexWithinQuota(nextIndex)
      return nextIndex
    }, transaction)
  )))

  bookmarkTagIndexWriteQueue = task.catch(() => {})
  return task
}

export function __resetBookmarkTagRepositoryForTest(): void {
  bookmarkTagIndexWriteQueue = Promise.resolve()
  resetBookmarkTagRepositoryForTest()
}

export async function upsertBookmarkTagFromAnalysis(input: BookmarkTagBuildInput): Promise<BookmarkTagRecord | null> {
  const records = await upsertBookmarkTagsFromAnalysis([input])
  return records[0] || null
}

export async function upsertBookmarkTagsFromAnalysis(
  inputs: BookmarkTagBuildInput[]
): Promise<BookmarkTagRecord[]> {
  const records = Array.from(new Map(
    inputs.flatMap((input) => {
      const record = buildBookmarkTagRecord(input)
      return hasUsefulBookmarkTagData(record)
        ? [[record.bookmarkId, record] as const]
        : []
    })
  ).values())
  if (!records.length) {
    return []
  }

  const index = await upsertBookmarkTagRecords(records)
  return records.flatMap((record) => {
    const saved = index.records[record.bookmarkId]
    return saved ? [saved] : []
  })
}

export async function saveManualBookmarkTags(
  bookmark: BookmarkTagTargetInput,
  rawTags: unknown,
  now = Date.now()
): Promise<BookmarkTagIndex> {
  const bookmarkId = cleanText(bookmark.bookmarkId ?? bookmark.id)
  const url = cleanText(bookmark.url)
  if (!bookmarkId || !url) {
    throw new Error('无法保存标签：书签信息不完整。')
  }

  const manualTags = normalizeBookmarkTags(rawTags)
  if (!manualTags.length) {
    return clearManualBookmarkTags(bookmarkId)
  }

  return setBookmarkManualMetadata(bookmark, { manualTags }, now)
}

export async function setBookmarkNotes(
  target: BookmarkTagTargetInput | string,
  rawNotes: unknown,
  now = Date.now()
): Promise<BookmarkTagIndex> {
  return setBookmarkManualMetadata(target, { notes: rawNotes }, now)
}

export async function appendBookmarkNotes(
  target: BookmarkTagTargetInput,
  buildNextNotes: (existingNotes: string) => { appended: boolean; nextNotes: string },
  now = Date.now()
): Promise<{ appended: boolean; index: BookmarkTagIndex; notes: string }> {
  const resolvedTarget = resolveBookmarkTagTarget(target)
  if (!resolvedTarget.bookmarkId) {
    throw new Error('无法保存备注：书签信息不完整。')
  }

  let appended = false
  let finalNotes = ''

  const index = await updateBookmarkTagIndex((current) => {
    const existingRecord = current.records[resolvedTarget.bookmarkId]
    const existingNotes = normalizeBookmarkNotes(existingRecord?.notes)
    const buildResult = buildNextNotes(existingNotes)
    if (!buildResult.appended) {
      appended = false
      finalNotes = existingNotes
      return current
    }

    const nextNotes = normalizeBookmarkNotes(buildResult.nextNotes)
    const url = resolvedTarget.url || existingRecord?.url || ''
    if (!url) {
      throw new Error('无法保存备注：书签信息不完整。')
    }

    const baseRecord = existingRecord || createManualBaseTagRecord(
      resolvedTarget.bookmarkId,
      url,
      resolvedTarget.title,
      resolvedTarget.path,
      now
    )
    if (!baseRecord) {
      throw new Error('无法保存备注：标签记录无效。')
    }

    const notesChanged = existingNotes !== nextNotes
    const draftRecord: Record<string, unknown> = {
      ...baseRecord,
      bookmarkId: resolvedTarget.bookmarkId,
      url,
      normalizedUrl: normalizeBookmarkTagUrl(url),
      duplicateKey: buildBookmarkTagDuplicateKey(url),
      title: resolvedTarget.title || baseRecord.title,
      path: resolvedTarget.path || baseRecord.path,
      source: existingRecord?.source || 'manual',
      updatedAt: now
    }

    if (nextNotes) {
      draftRecord.notes = nextNotes
      draftRecord.notesUpdatedAt = notesChanged
        ? now
        : (existingRecord?.notesUpdatedAt || now)
    } else {
      delete draftRecord.notes
      delete draftRecord.notesUpdatedAt
    }

    const normalizedRecord = normalizeBookmarkTagRecord(draftRecord)
    const nextRecords = { ...current.records }
    if (hasUsefulBookmarkTagData(normalizedRecord)) {
      nextRecords[resolvedTarget.bookmarkId] = normalizedRecord
    } else {
      delete nextRecords[resolvedTarget.bookmarkId]
    }

    appended = true
    finalNotes = nextNotes

    return {
      version: BOOKMARK_TAG_INDEX_VERSION,
      updatedAt: now,
      records: nextRecords
    }
  })

  return { appended, index, notes: finalNotes }
}

export async function syncBookmarkTagRecordUrl(
  target: BookmarkTagTargetInput,
  now = Date.now()
): Promise<BookmarkTagIndex> {
  const resolvedTarget = resolveBookmarkTagTarget(target)
  if (!resolvedTarget.bookmarkId || !resolvedTarget.url) {
    return loadBookmarkTagIndex()
  }

  return updateBookmarkTagIndex((current) => {
    const existingRecord = current.records[resolvedTarget.bookmarkId]
    if (!existingRecord) {
      return current
    }

    const nextNormalizedUrl = normalizeBookmarkTagUrl(resolvedTarget.url)
    const nextDuplicateKey = buildBookmarkTagDuplicateKey(resolvedTarget.url)
    const nextTitle = resolvedTarget.title || existingRecord.title
    const nextPath = resolvedTarget.path || existingRecord.path
    if (
      existingRecord.url === resolvedTarget.url &&
      existingRecord.normalizedUrl === nextNormalizedUrl &&
      existingRecord.duplicateKey === nextDuplicateKey &&
      existingRecord.title === nextTitle &&
      existingRecord.path === nextPath
    ) {
      return current
    }

    const normalizedRecord = normalizeBookmarkTagRecord({
      ...existingRecord,
      url: resolvedTarget.url,
      normalizedUrl: nextNormalizedUrl,
      duplicateKey: nextDuplicateKey,
      title: nextTitle,
      path: nextPath,
      updatedAt: now
    })
    if (!normalizedRecord) {
      return current
    }

    return {
      version: BOOKMARK_TAG_INDEX_VERSION,
      updatedAt: now,
      records: {
        ...current.records,
        [resolvedTarget.bookmarkId]: normalizedRecord
      }
    }
  })
}

export function checkManualMetadataRevision(
  record: BookmarkTagRecord | undefined,
  expected: { manualTags?: string[]; notes?: string }
): void {
  if ((expected.manualTags !== undefined && !areTagListsIdentical(record?.manualTags, expected.manualTags)) ||
      (expected.notes !== undefined && normalizeBookmarkNotes(record?.notes) !== expected.notes)) {
    throw new Error('标签或备注已在别处更改，已保留最新版本。')
  }
}

export async function setBookmarkManualMetadata(
  target: BookmarkTagTargetInput | string,
  patch: BookmarkManualMetadataPatch,
  now = Date.now(),
  expected?: { manualTags?: string[]; notes?: string }
): Promise<BookmarkTagIndex> {
  const resolvedTarget = resolveBookmarkTagTarget(target)
  const hasManualTagsPatch = hasOwn(patch as Record<string, unknown>, 'manualTags')
  const hasNotesPatch = hasOwn(patch as Record<string, unknown>, 'notes')
  if (!hasManualTagsPatch && !hasNotesPatch) {
    return loadBookmarkTagIndex()
  }
  if (!resolvedTarget.bookmarkId) {
    throw new Error(hasNotesPatch && !hasManualTagsPatch ? '无法保存备注：书签信息不完整。' : '无法保存标签：书签信息不完整。')
  }

  const nextManualTags = hasManualTagsPatch ? normalizeBookmarkTags(patch.manualTags) : undefined
  const nextNotes = hasNotesPatch ? normalizeBookmarkNotes(patch.notes) : undefined

  return updateBookmarkTagIndex((current) => {
    const existingRecord = current.records[resolvedTarget.bookmarkId]
    if (expected) checkManualMetadataRevision(existingRecord, expected)
    const url = resolvedTarget.url || existingRecord?.url || ''
    const wantsAnyValue = Boolean(nextManualTags?.length) || Boolean(nextNotes)

    if (!existingRecord && !wantsAnyValue) {
      return current
    }
    if (!url) {
      throw new Error(hasNotesPatch && !hasManualTagsPatch ? '无法保存备注：书签信息不完整。' : '无法保存标签：书签信息不完整。')
    }

    const baseRecord = existingRecord || createManualBaseTagRecord(
      resolvedTarget.bookmarkId,
      url,
      resolvedTarget.title,
      resolvedTarget.path,
      now
    )
    if (!baseRecord) {
      throw new Error('无法保存标签：标签记录无效。')
    }

    const manualTagsChanged = hasManualTagsPatch &&
      !areTagListsIdentical(existingRecord?.manualTags, nextManualTags)
    const notesChanged = hasNotesPatch &&
      normalizeBookmarkNotes(existingRecord?.notes) !== nextNotes
    const identityChanged = Boolean(
      existingRecord && (
        (resolvedTarget.url && resolvedTarget.url !== existingRecord.url) ||
        (resolvedTarget.title && resolvedTarget.title !== existingRecord.title) ||
        (resolvedTarget.path && resolvedTarget.path !== existingRecord.path)
      )
    )
    if (existingRecord && !manualTagsChanged && !notesChanged && !identityChanged) {
      return current
    }

    const draftRecord: Record<string, unknown> = {
      ...baseRecord,
      bookmarkId: resolvedTarget.bookmarkId,
      url,
      normalizedUrl: normalizeBookmarkTagUrl(url),
      duplicateKey: buildBookmarkTagDuplicateKey(url),
      title: resolvedTarget.title || baseRecord.title,
      path: resolvedTarget.path || baseRecord.path,
      source: existingRecord?.source || 'manual',
      updatedAt: now
    }

    if (hasManualTagsPatch) {
      if (nextManualTags && nextManualTags.length) {
        draftRecord.manualTags = nextManualTags
        draftRecord.manualUpdatedAt = manualTagsChanged
          ? now
          : (existingRecord?.manualUpdatedAt || now)
      } else {
        delete draftRecord.manualTags
        delete draftRecord.manualUpdatedAt
      }
    }

    if (hasNotesPatch) {
      if (nextNotes) {
        draftRecord.notes = nextNotes
        draftRecord.notesUpdatedAt = notesChanged
          ? now
          : (existingRecord?.notesUpdatedAt || now)
      } else {
        delete draftRecord.notes
        delete draftRecord.notesUpdatedAt
      }
    }

    const normalizedRecord = normalizeBookmarkTagRecord(draftRecord)
    const nextRecords = { ...current.records }
    if (hasUsefulBookmarkTagData(normalizedRecord)) {
      nextRecords[resolvedTarget.bookmarkId] = normalizedRecord
    } else {
      delete nextRecords[resolvedTarget.bookmarkId]
    }

    return {
      version: BOOKMARK_TAG_INDEX_VERSION,
      updatedAt: now,
      records: nextRecords
    }
  })
}

export async function addManualTagsToBookmarksDetailed(
  targets: Array<BookmarkTagTargetInput | string>,
  rawTags: unknown,
  now = Date.now(),
  filterTargets?: (targets: readonly ResolvedBookmarkTagTarget[]) => Promise<readonly ResolvedBookmarkTagTarget[]>
): Promise<AddManualTagsDetailedResult> {
  const tagsToAdd = normalizeBookmarkTags(rawTags)
  const resolvedTargets = deduplicateBookmarkTagTargets(targets)
  if (!tagsToAdd.length || !resolvedTargets.length) {
    return {
      index: await loadBookmarkTagIndex(),
      updatedBookmarkIds: [],
      skippedBookmarkIds: resolvedTargets.map((target) => target.bookmarkId),
      truncatedBookmarkIds: [],
      undoEntries: []
    }
  }

  let updatedBookmarkIds: string[] = []
  let skippedBookmarkIds: string[] = []
  let truncatedBookmarkIds: string[] = []
  let undoEntries: BookmarkTagMutationUndoEntry[] = []

  const index = await updateBookmarkTagIndex(async (current) => {
    const liveTargets = filterTargets ? await filterTargets(resolvedTargets) : resolvedTargets
    let nextRecords = current.records
    updatedBookmarkIds = []
    skippedBookmarkIds = []
    truncatedBookmarkIds = []
    undoEntries = []

    for (const target of liveTargets) {
      const existingRecord = current.records[target.bookmarkId]
      const url = target.url || existingRecord?.url || ''
      if (!url) {
        skippedBookmarkIds.push(target.bookmarkId)
        continue
      }

      const hasExistingManualTags = Boolean(existingRecord?.manualTags?.length)
      const baseTags = hasExistingManualTags
        ? normalizeBookmarkTags(existingRecord?.manualTags)
        : getEffectiveBookmarkTags(existingRecord)
      const baseTagKeys = new Set(baseTags.map((tag) => tag.toLowerCase()))
      const newTagsToAdd = tagsToAdd.filter((tag) => !baseTagKeys.has(tag.toLowerCase()))

      if (!newTagsToAdd.length) {
        skippedBookmarkIds.push(target.bookmarkId)
        continue
      }

      const availableSlots = Math.max(0, BOOKMARK_TAG_TAGS_LIMIT - baseTags.length)
      if (availableSlots === 0) {
        truncatedBookmarkIds.push(target.bookmarkId)
        skippedBookmarkIds.push(target.bookmarkId)
        continue
      }

      if (newTagsToAdd.length > availableSlots) {
        truncatedBookmarkIds.push(target.bookmarkId)
      }

      const fittingTags = newTagsToAdd.slice(0, availableSlots)
      const mergedManualTags = normalizeBookmarkTags([...baseTags, ...fittingTags])
      if (
        !mergedManualTags.length ||
        (hasExistingManualTags && areTagListsIdentical(existingRecord?.manualTags, mergedManualTags))
      ) {
        skippedBookmarkIds.push(target.bookmarkId)
        continue
      }

      const baseRecord = existingRecord || createManualBaseTagRecord(
        target.bookmarkId,
        url,
        target.title,
        target.path,
        now
      )
      if (!baseRecord) {
        skippedBookmarkIds.push(target.bookmarkId)
        continue
      }

      const normalizedRecord = normalizeBookmarkTagRecord({
        ...baseRecord,
        bookmarkId: target.bookmarkId,
        url,
        normalizedUrl: normalizeBookmarkTagUrl(url),
        duplicateKey: buildBookmarkTagDuplicateKey(url),
        title: target.title || baseRecord.title,
        path: target.path || baseRecord.path,
        source: existingRecord?.source || 'manual',
        manualTags: mergedManualTags,
        manualUpdatedAt: now,
        updatedAt: now
      })
      if (!normalizedRecord) {
        skippedBookmarkIds.push(target.bookmarkId)
        continue
      }

      if (nextRecords === current.records) {
        nextRecords = { ...current.records }
      }
      nextRecords[target.bookmarkId] = normalizedRecord
      updatedBookmarkIds.push(target.bookmarkId)
      undoEntries.push({
        bookmarkId: target.bookmarkId,
        url,
        title: target.title || existingRecord?.title || '',
        path: target.path || existingRecord?.path || '',
        ...(hasExistingManualTags ? {
          previousManualTags: [...(existingRecord?.manualTags || [])],
          previousManualUpdatedAt: existingRecord?.manualUpdatedAt
        } : {}),
        expectedManualUpdatedAt: normalizedRecord.manualUpdatedAt,
        hadRecord: Boolean(existingRecord)
      })
    }

    if (nextRecords === current.records) {
      return current
    }

    return {
      version: BOOKMARK_TAG_INDEX_VERSION,
      updatedAt: now,
      records: nextRecords
    }
  })

  return {
    index,
    updatedBookmarkIds,
    skippedBookmarkIds,
    truncatedBookmarkIds,
    undoEntries
  }
}

export async function addManualTagsToBookmarks(
  targets: Array<BookmarkTagTargetInput | string>,
  rawTags: unknown,
  now = Date.now()
): Promise<BookmarkTagIndex> {
  const result = await addManualTagsToBookmarksDetailed(targets, rawTags, now)
  return result.index
}

export async function restoreManualTagsSnapshot(
  entries: readonly BookmarkTagMutationUndoEntry[],
  now = Date.now()
): Promise<BookmarkTagIndex> {
  if (!Array.isArray(entries) || !entries.length) {
    return loadBookmarkTagIndex()
  }

  return updateBookmarkTagIndex((current) => {
    let nextRecords = current.records

    for (const entry of entries) {
      const bookmarkId = cleanText(entry?.bookmarkId)
      if (!bookmarkId) {
        continue
      }

      const existingRecord = current.records[bookmarkId]
      if (
        entry.expectedManualUpdatedAt !== undefined &&
        existingRecord?.manualUpdatedAt !== entry.expectedManualUpdatedAt
      ) {
        continue
      }
      const previousManualTags = normalizeBookmarkTags(entry.previousManualTags)

      if (!existingRecord) {
        if (!previousManualTags.length) {
          continue
        }
        const url = cleanText(entry.url)
        if (!url) {
          continue
        }
        const baseRecord = createManualBaseTagRecord(
          bookmarkId,
          url,
          entry.title,
          entry.path,
          now
        )
        if (!baseRecord) {
          continue
        }
        const restoredRecord = normalizeBookmarkTagRecord({
          ...baseRecord,
          manualTags: previousManualTags,
          manualUpdatedAt: entry.previousManualUpdatedAt || now,
          updatedAt: now
        })
        if (!restoredRecord) {
          continue
        }
        if (nextRecords === current.records) {
          nextRecords = { ...current.records }
        }
        nextRecords[bookmarkId] = restoredRecord
        continue
      }

      const draftRecord: Record<string, unknown> = {
        ...existingRecord,
        updatedAt: now
      }
      if (previousManualTags.length) {
        draftRecord.manualTags = previousManualTags
        draftRecord.manualUpdatedAt = entry.previousManualUpdatedAt || now
      } else {
        delete draftRecord.manualTags
        delete draftRecord.manualUpdatedAt
      }

      const normalizedRecord = normalizeBookmarkTagRecord(draftRecord)
      if (nextRecords === current.records) {
        nextRecords = { ...current.records }
      }
      if (hasUsefulBookmarkTagData(normalizedRecord)) {
        nextRecords[bookmarkId] = normalizedRecord
      } else {
        delete nextRecords[bookmarkId]
      }
    }

    if (nextRecords === current.records) {
      return current
    }

    return {
      version: BOOKMARK_TAG_INDEX_VERSION,
      updatedAt: now,
      records: nextRecords
    }
  })
}

function computeMissingBookmarkMetadataBackfill(
  current: BookmarkTagIndex,
  entries: readonly BookmarkMetadataBackfillEntry[],
  now: number,
  liveBookmarksById?: ReadonlyMap<string, LiveBookmarkMetadataTarget>
): {
  nextRecords: Record<string, BookmarkTagRecord>
  changed: boolean
  updatedBookmarkIds: string[]
  actionableEntries: BookmarkMetadataBackfillEntry[]
} {
  let nextRecords = current.records
  const updatedIds = new Set<string>()
  const actionableEntries: BookmarkMetadataBackfillEntry[] = []

  for (const entry of entries) {
    const resolvedTarget = resolveBookmarkTagTarget(entry.bookmark)
    if (!resolvedTarget.bookmarkId) {
      continue
    }

    const incomingTags = normalizeBookmarkTags(entry.manualTags)
    const incomingNotes = normalizeBookmarkNotes(entry.notes)
    if (!incomingTags.length && !incomingNotes) {
      continue
    }

    const existingRecord = nextRecords[resolvedTarget.bookmarkId]
    const expectedUrl = resolvedTarget.url || existingRecord?.url || ''
    if (!expectedUrl) {
      continue
    }

    let url = expectedUrl
    let targetTitle = resolvedTarget.title
    let targetPath = resolvedTarget.path
    if (liveBookmarksById) {
      const liveTarget = liveBookmarksById.get(resolvedTarget.bookmarkId)
      const liveUrl = typeof liveTarget?.url === 'string' ? liveTarget.url.trim() : ''
      if (!liveUrl || buildDuplicateKey(liveUrl) !== buildDuplicateKey(expectedUrl)) {
        continue
      }
      url = liveUrl
      targetTitle = liveTarget?.title || targetTitle
      targetPath = liveTarget?.path || targetPath
    }

    const shouldBackfillTags = incomingTags.length > 0 && !normalizeBookmarkTags(existingRecord?.manualTags).length
    const shouldBackfillNotes = Boolean(incomingNotes) && !normalizeBookmarkNotes(existingRecord?.notes)
    if (!shouldBackfillTags && !shouldBackfillNotes) {
      continue
    }

    const baseRecord = existingRecord || createManualBaseTagRecord(
      resolvedTarget.bookmarkId,
      url,
      targetTitle,
      targetPath,
      now
    )
    if (!baseRecord) {
      continue
    }

    const normalizedRecord = normalizeBookmarkTagRecord({
      ...baseRecord,
      bookmarkId: resolvedTarget.bookmarkId,
      url,
      normalizedUrl: normalizeBookmarkTagUrl(url),
      duplicateKey: buildBookmarkTagDuplicateKey(url),
      title: existingRecord?.title || targetTitle || baseRecord.title,
      path: existingRecord?.path || targetPath || baseRecord.path,
      source: existingRecord?.source || 'imported',
      ...(shouldBackfillTags ? {
        manualTags: incomingTags,
        manualUpdatedAt: now
      } : {}),
      ...(shouldBackfillNotes ? {
        notes: incomingNotes,
        notesUpdatedAt: now
      } : {}),
      updatedAt: now
    })
    if (!hasUsefulBookmarkTagData(normalizedRecord)) {
      continue
    }

    if (nextRecords === current.records) {
      nextRecords = { ...current.records }
    }
    nextRecords[resolvedTarget.bookmarkId] = normalizedRecord
    updatedIds.add(resolvedTarget.bookmarkId)
    actionableEntries.push(entry)
  }

  return {
    nextRecords,
    changed: nextRecords !== current.records,
    updatedBookmarkIds: [...updatedIds],
    actionableEntries
  }
}

export async function previewMissingBookmarkMetadataBackfill(
  entries: readonly BookmarkMetadataBackfillEntry[],
  now = Date.now()
): Promise<BackfillBookmarkMetadataPreview> {
  if (!Array.isArray(entries) || !entries.length) {
    return {
      updatedBookmarkIds: [],
      actionableEntries: []
    }
  }
  await bookmarkTagIndexWriteQueue.catch(() => {})
  const current = await loadBookmarkTagIndexReadOnly()
  const planned = computeMissingBookmarkMetadataBackfill(current, entries, now)
  return {
    updatedBookmarkIds: planned.updatedBookmarkIds,
    actionableEntries: planned.actionableEntries
  }
}

export async function backfillMissingBookmarkMetadata(
  entries: readonly BookmarkMetadataBackfillEntry[],
  now = Date.now(),
  options?: BackfillMissingBookmarkMetadataOptions
): Promise<BackfillBookmarkMetadataResult> {
  if (!Array.isArray(entries) || !entries.length) {
    return {
      index: await loadBookmarkTagIndex(),
      updatedBookmarkIds: []
    }
  }

  let updatedBookmarkIds: string[] = []
  const task = bookmarkTagIndexWriteQueue.then(async () => {
    return withLocalStorageTransaction(async (transaction) => {
      const liveBookmarksById = options?.resolveLiveBookmarks
        ? await options.resolveLiveBookmarks()
        : undefined
      return updateBookmarkTagIndexInRepository((current) => {
        const computed = computeMissingBookmarkMetadataBackfill(current, entries, now, liveBookmarksById)
        updatedBookmarkIds = computed.updatedBookmarkIds
        if (!computed.changed) {
          return current
        }

        const nextIndex = normalizeBookmarkTagIndex({
          version: BOOKMARK_TAG_INDEX_VERSION,
          updatedAt: now,
          records: computed.nextRecords
        })
        assertBookmarkTagIndexWithinQuota(nextIndex)
        return nextIndex
      }, transaction)
    })
  })

  bookmarkTagIndexWriteQueue = task.catch(() => {})
  const index = await task

  return {
    index,
    updatedBookmarkIds
  }
}

export async function removeManualTagFromBookmarks(
  targets: Array<BookmarkTagTargetInput | string>,
  rawTag: unknown,
  now = Date.now()
): Promise<BookmarkTagIndex> {
  const removeKeys = new Set(
    normalizeBookmarkTags(rawTag).map((tag) => tag.toLowerCase())
  )
  const resolvedTargets = deduplicateBookmarkTagTargets(targets)
  if (!removeKeys.size || !resolvedTargets.length) {
    return loadBookmarkTagIndex()
  }

  return updateBookmarkTagIndex((current) => {
    let nextRecords = current.records

    for (const target of resolvedTargets) {
      const existingRecord = current.records[target.bookmarkId]
      if (!existingRecord?.manualTags?.length) {
        continue
      }

      const remainingTags = existingRecord.manualTags.filter(
        (tag) => !removeKeys.has(tag.toLowerCase())
      )
      if (remainingTags.length === existingRecord.manualTags.length) {
        continue
      }

      const draftRecord: Record<string, unknown> = {
        ...existingRecord,
        updatedAt: now
      }
      if (remainingTags.length) {
        draftRecord.manualTags = remainingTags
        draftRecord.manualUpdatedAt = now
      } else {
        delete draftRecord.manualTags
        delete draftRecord.manualUpdatedAt
      }

      const nextRecord = normalizeBookmarkTagRecord(draftRecord)
      if (nextRecords === current.records) {
        nextRecords = { ...current.records }
      }
      if (hasUsefulBookmarkTagData(nextRecord)) {
        nextRecords[target.bookmarkId] = nextRecord
      } else {
        delete nextRecords[target.bookmarkId]
      }
    }

    if (nextRecords === current.records) {
      return current
    }

    return {
      version: BOOKMARK_TAG_INDEX_VERSION,
      updatedAt: now,
      records: nextRecords
    }
  })
}

export function collectBookmarkLibraryTags(
  index: BookmarkTagIndex | null | undefined,
  limit = 40
): string[] {
  if (!index?.records) {
    return []
  }

  const tagStats = new Map<string, { label: string; count: number; manualCount: number }>()
  for (const record of Object.values(index.records)) {
    const seenForRecord = new Set<string>()
    const manualTags = Array.isArray(record.manualTags) ? record.manualTags : []
    const aiTags = Array.isArray(record.tags) ? record.tags : []

    for (const tag of manualTags) {
      const key = tag.toLowerCase()
      if (seenForRecord.has(key)) continue
      seenForRecord.add(key)
      const existing = tagStats.get(key)
      if (existing) {
        existing.count += 1
        existing.manualCount += 1
        if (existing.manualCount === 1) {
          existing.label = tag
        }
      } else {
        tagStats.set(key, { label: tag, count: 1, manualCount: 1 })
      }
    }

    for (const tag of aiTags) {
      const key = tag.toLowerCase()
      if (seenForRecord.has(key)) continue
      seenForRecord.add(key)
      const existing = tagStats.get(key)
      if (existing) {
        existing.count += 1
      } else {
        tagStats.set(key, { label: tag, count: 1, manualCount: 0 })
      }
    }
  }

  return [...tagStats.values()]
    .sort((left, right) => {
      if (right.manualCount !== left.manualCount) {
        return right.manualCount - left.manualCount
      }
      if (right.count !== left.count) {
        return right.count - left.count
      }
      return left.label.localeCompare(right.label, 'zh-Hans-CN')
    })
    .slice(0, Math.max(0, limit))
    .map((entry) => entry.label)
}

async function clearManualBookmarkTags(bookmarkId: unknown): Promise<BookmarkTagIndex> {
  const id = cleanText(bookmarkId)
  return updateBookmarkTagIndex((current) => {
    const existingRecord = id ? current.records[id] : null
    if (!id || !existingRecord || existingRecord.manualTags === undefined) {
      return current
    }

    const {
      manualTags: _manualTags,
      manualUpdatedAt: _manualUpdatedAt,
      ...recordWithoutManualTags
    } = existingRecord
    const nextRecord = normalizeBookmarkTagRecord({
      ...recordWithoutManualTags,
      updatedAt: Date.now()
    })
    const nextRecords = { ...current.records }
    if (hasUsefulBookmarkTagData(nextRecord)) {
      nextRecords[id] = nextRecord
    } else {
      delete nextRecords[id]
    }

    return {
      version: BOOKMARK_TAG_INDEX_VERSION,
      updatedAt: Date.now(),
      records: nextRecords
    }
  })
}

export async function removeBookmarkTagRecord(bookmarkId: unknown): Promise<BookmarkTagIndex> {
  return removeBookmarkTagRecords([bookmarkId])
}

export async function removeBookmarkTagRecords(bookmarkIds: unknown[]): Promise<BookmarkTagIndex> {
  const ids = new Set<string>()
  for (const bookmarkId of bookmarkIds) {
    const id = cleanText(bookmarkId)
    if (id) ids.add(id)
  }
  return updateBookmarkTagIndex((current) => {
    let nextRecords = current.records
    for (const id of ids) {
      if (!current.records[id]) {
        continue
      }
      if (nextRecords === current.records) {
        nextRecords = { ...current.records }
      }
      delete nextRecords[id]
    }
    if (nextRecords === current.records) {
      return current
    }

    return {
      version: BOOKMARK_TAG_INDEX_VERSION,
      updatedAt: Date.now(),
      records: nextRecords
    }
  })
}

export function buildBookmarkTagExport(
  index: BookmarkTagIndex,
  bookmarks: Array<Partial<BookmarkRecord> & { id?: unknown }> = []
): { app: 'curator-bookmarks'; version: 1; exportedAt: number; records: BookmarkTagRecord[] } {
  const validBookmarkIds = new Set(bookmarks.flatMap(bookmark => { const mappedResult = cleanText(bookmark.id); return mappedResult ? [mappedResult] : [] }))
  const records = Object.values(index.records).flatMap((combineValue) => ((record) => !validBookmarkIds.size || validBookmarkIds.has(record.bookmarkId))(combineValue) ? (record => { const mappedResult = normalizeBookmarkTagRecord(record); return mappedResult ? [mappedResult] : [] })(combineValue) : []) as BookmarkTagRecord[]

  return {
    app: 'curator-bookmarks',
    version: BOOKMARK_TAG_INDEX_VERSION,
    exportedAt: Date.now(),
    records
  }
}

export function mergeBookmarkTagImport(
  currentIndex: BookmarkTagIndex,
  payload: unknown,
  bookmarks: BookmarkTagImportBookmark[],
  options: {
    strategy?: 'merge' | 'restore'
    restoreScope?: BookmarkTagRestoreScope
  } = {}
): BookmarkTagImportResult {
  const current = normalizeBookmarkTagIndex(currentIndex)
  const strategy = options.strategy === 'restore' ? 'restore' : 'merge'
  const bookmarkMatch = buildBookmarkMatchMaps(bookmarks)
  const rawRecords = normalizeBookmarkTagImportRecords(payload)
  const nextRecords = { ...current.records }
  const restoreNow = Date.now()
  const restoredBookmarkIds = new Set<string>()
  const result: BookmarkTagImportResult = {
    index: {
      version: BOOKMARK_TAG_INDEX_VERSION,
      updatedAt: strategy === 'restore'
        ? Math.max(restoreNow, Number(current.updatedAt || 0) + 1)
        : restoreNow,
      records: nextRecords
    },
    added: 0,
    overwritten: 0,
    skipped: 0,
    unmatched: 0
  }

  for (const rawRecord of rawRecords) {
    const importedRecord = normalizeBookmarkTagRecord(rawRecord)
    if (!importedRecord) {
      result.skipped += 1
      continue
    }

    const matchedBookmark = findImportMatchedBookmark(importedRecord, bookmarkMatch)
    if (!matchedBookmark) {
      result.unmatched += 1
      continue
    }

    const bookmarkId = cleanText(matchedBookmark.id)
    const existing = nextRecords[bookmarkId]
    if (strategy === 'merge' && existing && importedRecord.updatedAt <= existing.updatedAt) {
      result.skipped += 1
      continue
    }

    const preserveManualTags = strategy === 'merge' && existing?.manualTags?.length && (
      !importedRecord.manualTags?.length ||
      Number(existing.manualUpdatedAt) >= Number(importedRecord.manualUpdatedAt)
    )
    const preserveNotes = strategy === 'merge' && Boolean(existing?.notes) && (
      !importedRecord.notes ||
      Number(existing.notesUpdatedAt) >= Number(importedRecord.notesUpdatedAt)
    )
    const monotonicRestoreTimestamp = strategy === 'restore'
      ? Math.max(
        restoreNow,
        Number(current.updatedAt || 0) + 1,
        Number(existing?.updatedAt || 0) + 1,
        Number(existing?.manualUpdatedAt || 0) + 1,
        Number(existing?.notesUpdatedAt || 0) + 1
      )
      : 0
    const normalizedRecord = normalizeBookmarkTagRecord({
      ...importedRecord,
      ...(preserveManualTags ? {
        manualTags: existing.manualTags,
        manualUpdatedAt: existing.manualUpdatedAt
      } : {}),
      ...(preserveNotes ? {
        notes: existing.notes,
        notesUpdatedAt: existing.notesUpdatedAt
      } : {}),
      ...(strategy === 'restore' ? {
        updatedAt: monotonicRestoreTimestamp,
        ...(importedRecord.manualTags?.length ? { manualUpdatedAt: monotonicRestoreTimestamp } : {}),
        ...(importedRecord.notes ? { notesUpdatedAt: monotonicRestoreTimestamp } : {})
      } : {}),
      bookmarkId,
      url: cleanText(matchedBookmark.url) || importedRecord.url,
      normalizedUrl: normalizeBookmarkTagUrl(cleanText(matchedBookmark.url) || importedRecord.url),
      duplicateKey: buildBookmarkTagDuplicateKey(cleanText(matchedBookmark.url) || importedRecord.url),
      title: cleanText(matchedBookmark.title) || importedRecord.title,
      path: cleanText(matchedBookmark.path) || importedRecord.path,
      source: strategy === 'restore'
        ? normalizeBookmarkTagSource(importedRecord.source)
        : 'imported'
    })

    if (!normalizedRecord) {
      result.skipped += 1
      continue
    }

    nextRecords[bookmarkId] = normalizedRecord
    restoredBookmarkIds.add(bookmarkId)
    if (existing) {
      result.overwritten += 1
    } else {
      result.added += 1
    }
  }

  if (strategy === 'restore') {
    const scopeBookmarkIds = new Set<string>()
    const scopeDuplicateKeys = new Set<string>()
    if (options.restoreScope) {
      for (const rawId of options.restoreScope.bookmarkIds || []) {
        const cleanedId = cleanText(rawId)
        if (cleanedId) {
          scopeBookmarkIds.add(cleanedId)
        }
      }
      for (const rawKey of options.restoreScope.duplicateKeys || []) {
        const cleanedKey = cleanText(rawKey)
        if (cleanedKey) {
          scopeDuplicateKeys.add(cleanedKey)
          scopeDuplicateKeys.add(buildDuplicateKey(cleanedKey))
          scopeDuplicateKeys.add(buildBookmarkTagDuplicateKey(cleanedKey))
        }
      }
    } else {
      for (const bookmark of bookmarks) {
        const bookmarkId = cleanText(bookmark.id)
        if (bookmarkId) {
          scopeBookmarkIds.add(bookmarkId)
        }
        const bookmarkUrl = cleanText(bookmark.url)
        if (bookmarkUrl) {
          scopeDuplicateKeys.add(buildDuplicateKey(bookmarkUrl))
          scopeDuplicateKeys.add(buildBookmarkTagDuplicateKey(bookmarkUrl))
        }
      }
    }

    for (const [bookmarkId, record] of Object.entries(nextRecords)) {
      if (restoredBookmarkIds.has(bookmarkId)) {
        continue
      }
      const matchedCurrentBookmark = bookmarkMatch.byId.get(bookmarkId)
      const candidateUrl = cleanText(matchedCurrentBookmark?.url) || record.url
      const inScopeById = scopeBookmarkIds.has(bookmarkId)
      const inScopeByKey = Boolean(scopeDuplicateKeys.size) && (
        scopeDuplicateKeys.has(record.duplicateKey) ||
        Boolean(
          candidateUrl && (
            scopeDuplicateKeys.has(buildDuplicateKey(candidateUrl)) ||
            scopeDuplicateKeys.has(buildBookmarkTagDuplicateKey(candidateUrl))
          )
        )
      )
      if (inScopeById || inScopeByKey) {
        delete nextRecords[bookmarkId]
      }
    }
  }

  result.index.updatedAt = strategy === 'restore'
    ? Math.max(Date.now(), Number(current.updatedAt || 0) + 1)
    : Date.now()
  assertBookmarkTagIndexWithinQuota(result.index)
  return result
}

function normalizeBookmarkTagImportRecords(payload: unknown): unknown[] {
  if (Array.isArray(payload)) {
    return payload
  }

  const source = payload && typeof payload === 'object'
    ? payload as BookmarkTagImportPayload
    : {}
  return Array.isArray(source.records) ? source.records : []
}

function buildBookmarkMatchMaps(
  bookmarks: BookmarkTagImportBookmark[]
): {
  byId: Map<string, BookmarkTagImportBookmark>
  byUrl: Map<string, BookmarkTagImportBookmark[]>
  byUrlAndPath: Map<string, BookmarkTagImportBookmark[]>
} {
  const byId = new Map<string, BookmarkTagImportBookmark>()
  const byUrl = new Map<string, BookmarkTagImportBookmark[]>()
  const byUrlAndPath = new Map<string, BookmarkTagImportBookmark[]>()

  for (const bookmark of bookmarks) {
    const id = cleanText(bookmark.id)
    const url = cleanText(bookmark.url)
    if (!id || !url) {
      continue
    }
    byId.set(id, bookmark)
    const urlKey = buildDuplicateKey(url)
    const urlMatches = byUrl.get(urlKey) || []
    urlMatches.push(bookmark)
    byUrl.set(urlKey, urlMatches)
    const pathKey = buildImportBookmarkPathKey(urlKey, bookmark.path)
    const pathMatches = byUrlAndPath.get(pathKey) || []
    pathMatches.push(bookmark)
    byUrlAndPath.set(pathKey, pathMatches)
  }

  return { byId, byUrl, byUrlAndPath }
}

function findImportMatchedBookmark(
  record: BookmarkTagRecord,
  maps: ReturnType<typeof buildBookmarkMatchMaps>
): BookmarkTagImportBookmark | null {
  // Bookmark IDs are local to a Chrome profile; exported lookup fields can also be stale.
  const urlKey = buildDuplicateKey(record.url)
  const idCandidate = maps.byId.get(record.bookmarkId)
  const idMatch = idCandidate && buildDuplicateKey(idCandidate.url) === urlKey
    ? idCandidate
    : null
  if (record.path) {
    const pathMatches = maps.byUrlAndPath.get(buildImportBookmarkPathKey(urlKey, record.path)) || []
    if (pathMatches.length) {
      return pathMatches.length === 1
        ? pathMatches[0]
        : idMatch && pathMatches.includes(idMatch) ? idMatch : null
    }
  }

  const urlMatches = maps.byUrl.get(urlKey) || []
  return idMatch || (urlMatches.length === 1 ? urlMatches[0] : null)
}

function buildImportBookmarkPathKey(urlKey: string, path: unknown): string {
  const normalizedPath = cleanText(path, 240)
    .replace(/\s*\/\s*/g, ' / ')
  return `${urlKey}\n${normalizedPath}`
}

function normalizeBookmarkTagSource(value: unknown): BookmarkTagSource {
  const source = String(value || '').trim()
  if (
    source === 'ai_naming' ||
    source === 'auto_analyze' ||
    source === 'popup_smart' ||
    source === 'imported' ||
    source === 'manual'
  ) {
    return source
  }
  return 'imported'
}

function hasOwn(source: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(source, key)
}

function normalizeBookmarkTagExtraction(value: unknown): BookmarkTagExtraction {
  const source = value && typeof value === 'object'
    ? value as { status?: unknown; source?: unknown; warnings?: unknown }
    : {}

  return {
    status: cleanText(source.status, 40),
    source: cleanText(source.source, 80),
    warnings: normalizeTagTextList(source.warnings, 4)
  }
}

function splitCompositeTag(value: unknown): string[] {
  const text = cleanText(value, 120)
    .replace(/^#+/, '')
    .replace(/^标签\s*[:：]\s*/i, '')
  if (!text) {
    return []
  }

  const rawPieces = /[,，、/|;；]/.test(text)
    ? text.split(/[,，、/|;；]+/)
    : [text]
  const pieces: string[] = []

  for (const piece of rawPieces) {
    const normalizedPiece = cleanText(piece, 80)
    if (!normalizedPiece) {
      continue
    }

    const compatibilityMatches = [...normalizedPiece.matchAll(/([A-Za-z0-9.+#-]+|[\u3400-\u9fff]{2,})\s*兼容/g)]
      .map((match) => `${match[1].trim()} 兼容`)
    if (compatibilityMatches.length >= 2) {
      pieces.push(...compatibilityMatches)
      continue
    }

    if (normalizedPiece.length >= 7 && /[与和及]/.test(normalizedPiece)) {
      pieces.push(...normalizedPiece.split(/[与和及]+/))
    } else {
      pieces.push(normalizedPiece)
    }
  }

  const expandedPieces: string[] = []
  for (const piece of pieces) {
    const textPiece = cleanText(piece, 80)
    if (!textPiece) {
      continue
    }

    if (textPiece.endsWith('博客') && textPiece.length > 4) {
      expandedPieces.push(textPiece.slice(0, -2), '博客')
      continue
    }

    expandedPieces.push(textPiece)
  }

  return expandedPieces
}

function cleanShortTag(value: unknown): string {
  let text = cleanText(value, 80)
    .replace(/^#+/, '')
    .replace(/^标签\s*[:：]\s*/i, '')
    .replace(/^(关于|有关)\s*/, '')
    .replace(/[。.!！?？]+$/g, '')
    .trim()

  if (!text || GENERIC_TAG_VALUES.has(text)) {
    return ''
  }

  if (looksLikeDescriptionTag(text)) {
    return ''
  }

  const words = text.split(/\s+/).filter(Boolean)
  if (/^[\x00-\x7F\s]+$/.test(text) && words.length > 3) {
    text = words.slice(0, 3).join(' ')
  }

  return cleanText(text, BOOKMARK_TAG_TAG_TEXT_LIMIT)
}

function looksLikeDescriptionTag(value: string): boolean {
  const text = String(value || '').trim()
  if (text.length < 14) {
    return false
  }

  return /^(一个|一种|用于|提供|支持|关于|记录|介绍)/.test(text) ||
    /[，。；：,.!?]/.test(text) ||
    /(页面|内容|文章).*(工具|服务|功能|系统)/.test(text)
}

function normalizeTimestamp(value: unknown): number {
  const timestamp = Number(value)
  return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : 0
}

function latestRecordUpdatedAt(records: Record<string, BookmarkTagRecord>): number {
  return Object.values(records).reduce((latest, record) => {
    return Math.max(latest, Number(record.updatedAt) || 0)
  }, 0)
}

function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) {
    return 0
  }
  return Math.max(0, Math.min(value, 1))
}

function normalizeNumericConfidence(value: number): number {
  if (!Number.isFinite(value)) {
    return 0
  }
  if (value > 1 && value <= 100) {
    return clampConfidence(value / 100)
  }
  return clampConfidence(value)
}

function cleanText(value: unknown, limit = 1000): string {
  const text = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length <= limit ? text : text.slice(0, limit).trim()
}

interface ResolvedBookmarkTagTarget {
  bookmarkId: string
  url: string
  title: string
  path: string
}

function resolveBookmarkTagTarget(target: BookmarkTagTargetInput | string): ResolvedBookmarkTagTarget {
  if (typeof target === 'string') {
    return {
      bookmarkId: cleanText(target),
      url: '',
      title: '',
      path: ''
    }
  }
  return {
    bookmarkId: cleanText(target?.bookmarkId ?? target?.id),
    url: cleanText(target?.url),
    title: cleanText(target?.title, 180),
    path: cleanText(target?.path, 240)
  }
}

function deduplicateBookmarkTagTargets(
  targets: Array<BookmarkTagTargetInput | string>
): ResolvedBookmarkTagTarget[] {
  const byId = new Map<string, ResolvedBookmarkTagTarget>()
  for (const rawTarget of targets) {
    const resolved = resolveBookmarkTagTarget(rawTarget)
    if (!resolved.bookmarkId) {
      continue
    }
    const existing = byId.get(resolved.bookmarkId)
    if (!existing) {
      byId.set(resolved.bookmarkId, resolved)
    } else if (!existing.url && resolved.url) {
      byId.set(resolved.bookmarkId, {
        bookmarkId: resolved.bookmarkId,
        url: resolved.url,
        title: resolved.title || existing.title,
        path: resolved.path || existing.path
      })
    }
  }
  return [...byId.values()]
}

function createManualBaseTagRecord(
  bookmarkId: string,
  url: string,
  title: string,
  path: string,
  now: number
): BookmarkTagRecord | null {
  return normalizeBookmarkTagRecord({
    schemaVersion: BOOKMARK_TAG_SCHEMA_VERSION,
    bookmarkId,
    url,
    normalizedUrl: normalizeBookmarkTagUrl(url),
    duplicateKey: buildBookmarkTagDuplicateKey(url),
    title,
    path,
    summary: '',
    contentType: '',
    topics: [],
    tags: [],
    aliases: [],
    confidence: 0,
    source: 'manual',
    model: '',
    extraction: { status: '', source: '', warnings: [] },
    generatedAt: now,
    updatedAt: now
  })
}

function areTagListsIdentical(
  left: string[] | undefined,
  right: string[] | undefined
): boolean {
  const normalizedLeft = left || []
  const normalizedRight = right || []
  if (normalizedLeft.length !== normalizedRight.length) {
    return false
  }
  for (let index = 0; index < normalizedLeft.length; index += 1) {
    if (normalizedLeft[index] !== normalizedRight[index]) {
      return false
    }
  }
  return true
}
