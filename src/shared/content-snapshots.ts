import { CONTENT_SNAPSHOT_LOCAL_TEXT_LIMIT, STORAGE_KEYS } from './constants.js'
import { compressUtf8Gzip, decompressUtf8Gzip } from './gzip-codec.js'
import {
  setLocalStorage,
  withLocalStorageTransaction
} from './storage.js'
import {
  applyContentSnapshotRecordsDeltaInRepository,
  loadContentSnapshotIndexFromRepository,
  resetContentSnapshotRepositoryForTest,
  updateContentSnapshotIndexInRepository
} from './repositories/snapshot-repository.js'
import {
  buildContentSnapshotSearchMap,
  cleanContentSnapshotText as cleanText,
  normalizeContentSnapshotIndex,
  normalizeContentSnapshotSettings,
  normalizeContentSnapshotTextList as normalizeTextList,
  truncateContentSnapshotText as truncateCleanText,
  type ContentSnapshotIndex,
  type ContentSnapshotRecord,
  type ContentSnapshotSettings
} from './content-snapshot-search.js'
import { normalizeText } from './text.js'
import type { BookmarkRecord } from './types.js'

export {
  DEFAULT_CONTENT_SNAPSHOT_SETTINGS,
  buildContentSnapshotSearchMap,
  buildContentSnapshotSearchText,
  loadContentSnapshotIndex,
  loadContentSnapshotSettings,
  normalizeContentSnapshotIndex,
  normalizeContentSnapshotSettings
} from './content-snapshot-search.js'
export type {
  ContentSnapshotIndex,
  ContentSnapshotRecord,
  ContentSnapshotSettings
} from './content-snapshot-search.js'

export const HEAVY_USER_DB_NAME = 'curatorBookmarkHeavyUserData'
export const HEAVY_USER_DB_VERSION = 2
export const CONTENT_FULL_TEXT_STORE = 'contentFullText'
export const AUTO_BACKUP_STORE = 'autoBackups'

let contentSnapshotIndexWriteQueue: Promise<unknown> = Promise.resolve()
interface ContentFullTextOperations {
  put: (record: ContentFullTextRecord) => Promise<void>
  putMany: (records: ContentFullTextRecord[]) => Promise<void>
  get: (snapshotId: string) => Promise<string>
  getMany: (snapshotIds: string[]) => Promise<Map<string, string>>
  delete: (snapshotId: string) => Promise<void>
  deleteMany: (snapshotIds: string[]) => Promise<void>
}

let contentFullTextOperations: ContentFullTextOperations = {
  put: putContentFullText,
  putMany: putContentFullTexts,
  get: getContentFullText,
  getMany: getContentFullTexts,
  delete: deleteContentFullText,
  deleteMany: deleteContentFullTexts
}

export interface ContentSnapshotSourceContext {
  finalUrl?: string
  title?: string
  description?: string
  ogDescription?: string
  canonicalUrl?: string
  headings?: string[]
  mainText?: string
  contentType?: string
  source?: string
  extractionStatus?: string
  contentLength?: number
  warnings?: string[]
}

export interface ContentFullTextRecord {
  snapshotId: string
  bookmarkId: string
  text: string
  bytes: number
  savedAt: number
}

interface StoredContentFullTextRecord {
  snapshotId: string
  bookmarkId: string
  text?: string
  encoding?: 'gzip'
  compressed?: Uint8Array
  bytes: number
  compressedBytes?: number
  savedAt: number
}

const FULL_TEXT_COMPRESSION_MIN_CHARS = 512

async function encodeStoredFullText(record: ContentFullTextRecord): Promise<StoredContentFullTextRecord> {
  const text = String(record.text || '')
  const rawBytes = Number.isFinite(record.bytes) && record.bytes > 0 ? record.bytes : estimateTextBytes(text)
  const compressed = await compressUtf8Gzip(text, FULL_TEXT_COMPRESSION_MIN_CHARS)
  if (compressed) {
    return {
      snapshotId: record.snapshotId,
      bookmarkId: record.bookmarkId,
      encoding: 'gzip',
      compressed,
      bytes: rawBytes,
      compressedBytes: compressed.byteLength,
      savedAt: record.savedAt
    }
  }
  return {
    snapshotId: record.snapshotId,
    bookmarkId: record.bookmarkId,
    text,
    bytes: rawBytes,
    savedAt: record.savedAt
  }
}

async function decodeStoredFullText(record: StoredContentFullTextRecord | undefined): Promise<string> {
  if (!record) return ''
  if (record.encoding === 'gzip' && record.compressed instanceof Uint8Array) {
    try {
      return cleanText(await decompressUtf8Gzip(record.compressed))
    } catch {
      return ''
    }
  }
  return cleanText(record.text || '')
}

export interface ContentSnapshotSaveInput {
  bookmark: Pick<BookmarkRecord, 'id' | 'url' | 'title'>
  context: ContentSnapshotSourceContext
  settings?: ContentSnapshotSettings
  now?: number
}

export async function saveContentSnapshotSettings(settings: unknown): Promise<ContentSnapshotSettings> {
  const normalized = normalizeContentSnapshotSettings(settings)
  await setLocalStorage({
    [STORAGE_KEYS.contentSnapshotSettings]: normalized
  })
  return normalized
}

export async function saveContentSnapshotFromContext({
  bookmark,
  context,
  settings,
  now = Date.now()
}: ContentSnapshotSaveInput): Promise<ContentSnapshotRecord | null> {
  const records = await saveContentSnapshotsFromContexts([{
    bookmark,
    context,
    settings,
    now
  }])
  return records[0] || null
}

export async function saveContentSnapshotsFromContexts(
  inputs: ContentSnapshotSaveInput[]
): Promise<ContentSnapshotRecord[]> {
  const entriesByBookmarkId = new Map<string, {
    record: ContentSnapshotRecord
    fullTextRecord: ContentFullTextRecord | null
  }>()
  for (const input of inputs) {
    const normalizedSettings = normalizeContentSnapshotSettings(input.settings)
    const bookmarkId = String(input.bookmark?.id || '').trim()
    if (!normalizedSettings.enabled || !bookmarkId) {
      continue
    }
    entriesByBookmarkId.set(bookmarkId, buildContentSnapshotRecord({
      bookmark: input.bookmark,
      context: input.context,
      settings: normalizedSettings,
      now: input.now ?? Date.now()
    }))
  }

  const entries = Array.from(entriesByBookmarkId.values())
  if (!entries.length) {
    return []
  }

  const task = contentSnapshotIndexWriteQueue.then(() => {
    return withLocalStorageTransaction(async (transaction) => {
      const current = await loadContentSnapshotIndexFromRepository(transaction)
      const records = entries.map((entry) => entry.record)
      const newFullTextRecords = entries.flatMap((entry) => (
        entry.fullTextRecord ? [entry.fullTextRecord] : []
      ))
      const existingFullTextRefs = new Set(
        Object.values(current.records).flatMap((record) => (
          record.fullTextStorage === 'idb' && record.fullTextRef
            ? [record.fullTextRef]
            : []
        ))
      )

      try {
        if (newFullTextRecords.length) {
          await contentFullTextOperations.putMany(newFullTextRecords)
        }
        const nextIndex = await applyContentSnapshotRecordsDeltaInRepository(
          current,
          {
            upserts: records,
            updatedAt: Math.max(...records.map((record) => record.extractedAt))
          },
          transaction
        )

        const retainedFullTextRefs = new Set(
          Object.values(nextIndex.records).flatMap((record) => (
            record.fullTextStorage === 'idb' && record.fullTextRef
              ? [record.fullTextRef]
              : []
          ))
        )
        const obsoleteFullTextRefs = Array.from(new Set(
          records.flatMap((record) => {
            const previous = current.records[record.bookmarkId]
            return previous?.fullTextStorage === 'idb' &&
              previous.fullTextRef &&
              previous.fullTextRef !== record.fullTextRef &&
              !retainedFullTextRefs.has(previous.fullTextRef)
              ? [previous.fullTextRef]
              : []
          })
        ))
        if (obsoleteFullTextRefs.length) {
          await contentFullTextOperations.deleteMany(obsoleteFullTextRefs).catch(() => {})
        }

        return records.flatMap((record) => {
          const saved = nextIndex.records[record.bookmarkId]
          return saved ? [saved] : []
        })
      } catch (error) {
        const uncommittedFullTextRefs = newFullTextRecords
          .map((record) => record.snapshotId)
          .filter((snapshotId) => !existingFullTextRefs.has(snapshotId))
        if (uncommittedFullTextRefs.length) {
          await contentFullTextOperations.deleteMany(uncommittedFullTextRefs).catch(() => {})
        }
        throw error
      }
    })
  })

  contentSnapshotIndexWriteQueue = task.catch(() => {})
  return task
}

export async function removeContentSnapshotForBookmark(bookmarkId: string, now = Date.now()): Promise<boolean> {
  return (await removeContentSnapshotsForBookmarks([bookmarkId], now)) > 0
}

export async function removeContentSnapshotsForBookmarks(bookmarkIds: string[], now = Date.now()): Promise<number> {
  const ids = new Set<string>()
  for (const bookmarkId of bookmarkIds) {
    const id = String(bookmarkId || '').trim()
    if (id) ids.add(id)
  }
  if (!ids.size) {
    return 0
  }

  const deletedFullTextRefs = new Set<string>()
  let removed = 0
  await updateContentSnapshotIndex((index) => {
    let records = index.records
    for (const id of ids) {
      const existing = index.records[id] || null
      if (!existing) {
        continue
      }
      if (existing.fullTextStorage === 'idb' && existing.fullTextRef) {
        deletedFullTextRefs.add(existing.fullTextRef)
      }
      if (records === index.records) {
        records = { ...index.records }
      }
      delete records[id]
      removed += 1
    }
    if (records === index.records) {
      return index
    }
    return {
      version: 1,
      updatedAt: now,
      records
    }
  })

  if (deletedFullTextRefs.size) {
    await contentFullTextOperations.deleteMany(Array.from(deletedFullTextRefs)).catch(() => {})
  }
  return removed
}

function updateContentSnapshotIndex(
  updater: (index: ContentSnapshotIndex) => ContentSnapshotIndex
): Promise<ContentSnapshotIndex> {
  const task = contentSnapshotIndexWriteQueue.then(async () => {
    return withLocalStorageTransaction((transaction) => {
      return updateContentSnapshotIndexInRepository((current) => {
        return normalizeContentSnapshotIndex(updater(current))
      }, transaction)
    })
  })

  contentSnapshotIndexWriteQueue = task.catch(() => {})
  return task
}

export function buildContentSnapshotRecord({
  bookmark,
  context,
  settings,
  now = Date.now()
}: {
  bookmark: Pick<BookmarkRecord, 'id' | 'url' | 'title'>
  context: ContentSnapshotSourceContext
  settings?: ContentSnapshotSettings
  now?: number
}): { record: ContentSnapshotRecord; fullTextRecord: ContentFullTextRecord | null } {
  const normalizedSettings = normalizeContentSnapshotSettings(settings)
  const bookmarkId = String(bookmark.id || '').trim()
  const snapshotId = `snapshot-${bookmarkId}-${now}`
  const mainText = cleanText(context.mainText || '')
  const fullTextBytes = estimateTextBytes(mainText)
  const shouldSaveFullText = normalizedSettings.saveFullText && Boolean(mainText)
  const useIndexedDb = shouldSaveFullText && fullTextBytes > CONTENT_SNAPSHOT_LOCAL_TEXT_LIMIT
  const summary = buildSnapshotSummary(context, mainText)

  const record: ContentSnapshotRecord = {
    snapshotId,
    bookmarkId,
    url: String(bookmark.url || '').trim(),
    title: cleanText(context.title || bookmark.title || ''),
    summary,
    headings: normalizeTextList(context.headings, 28, 120),
    canonicalUrl: String(context.canonicalUrl || '').trim(),
    finalUrl: String(context.finalUrl || bookmark.url || '').trim(),
    contentType: cleanText(context.contentType || inferContentTypeLabel(context)),
    source: cleanText(context.source || 'fallback'),
    extractionStatus: cleanText(context.extractionStatus || 'fallback'),
    extractedAt: now,
    hasFullText: shouldSaveFullText,
    fullTextBytes: shouldSaveFullText ? fullTextBytes : 0,
    fullTextStorage: shouldSaveFullText ? (useIndexedDb ? 'idb' : 'local') : 'none',
    fullText: shouldSaveFullText && !useIndexedDb ? mainText : undefined,
    fullTextRef: shouldSaveFullText && useIndexedDb ? snapshotId : undefined,
    warnings: normalizeTextList(context.warnings, 8, 160)
  }

  return {
    record,
    fullTextRecord: shouldSaveFullText && useIndexedDb
      ? {
          snapshotId,
          bookmarkId,
          text: mainText,
          bytes: fullTextBytes,
          savedAt: now
        }
      : null
  }
}

export async function buildContentSnapshotSearchMapWithFullText(
  index: ContentSnapshotIndex,
  options: { includeFullText?: boolean; isActive?: () => boolean } = {}
): Promise<Map<string, string>> {
  const searchMap = new Map<string, string>()
  const records = Object.values(index.records)
  for (let offset = 0; offset < records.length; offset += 128) {
    if (options.isActive && !options.isActive()) return searchMap
    const batch = records.slice(offset, offset + 128)
    const light = buildContentSnapshotSearchMap({ ...index, records: Object.fromEntries(batch.map(record => [record.bookmarkId, record])) }, options)
    const refs = options.includeFullText
      ? batch.filter(record => record.fullTextStorage === 'idb' && record.fullTextRef).map(record => record.fullTextRef!) : []
    const fullTexts = refs.length ? await contentFullTextOperations.getMany(refs) : new Map<string, string>()
    for (const record of batch) {
      const text = normalizeText(`${light.get(record.bookmarkId) || ''} ${fullTexts.get(record.fullTextRef || '') || ''}`)
      if (text) searchMap.set(record.bookmarkId, text)
    }
    if (offset + 128 < records.length) await new Promise<void>(resolve => setTimeout(resolve, 0))
  }
  return searchMap
}

/** Body-only data: light metadata is already indexed and must not be appended twice. */
export async function buildContentSnapshotFullTextMap(
  index: ContentSnapshotIndex,
  options: { isActive?: () => boolean } = {}
): Promise<Map<string, string>> {
  const output = new Map<string, string>()
  const records = Object.values(index.records)
  for (let offset = 0; offset < records.length; offset += 128) {
    if (options.isActive && !options.isActive()) return output
    const batch = records.slice(offset, offset + 128)
    const refs = batch.flatMap(record => record.fullTextStorage === 'idb' && record.fullTextRef ? [record.fullTextRef] : [])
    const texts = refs.length ? await contentFullTextOperations.getMany(refs) : new Map<string, string>()
    if (options.isActive && !options.isActive()) return output
    for (const record of batch) {
      const text = normalizeText(record.fullTextStorage === 'local' ? record.fullText : texts.get(record.fullTextRef || ''))
      if (text) output.set(record.bookmarkId, text)
    }
    if (offset + 128 < records.length) await new Promise<void>(resolve => setTimeout(resolve, 0))
  }
  return output
}

export async function putContentFullText(record: ContentFullTextRecord): Promise<void> {
  await putContentFullTexts([record])
}

export async function putContentFullTexts(records: ContentFullTextRecord[]): Promise<void> {
  const normalizedRecords = Array.from(new Map(
    records
      .filter((record) => String(record?.snapshotId || '').trim())
      .map((record) => [record.snapshotId, record] as const)
  ).values())
  if (!normalizedRecords.length) {
    return
  }
  // Compress outside the IDB transaction so async streams never auto-commit it.
  const encodedRecords = await Promise.all(normalizedRecords.map(encodeStoredFullText))
  const db = await openHeavyUserDb()
  try {
    await runStoreMutation(db, CONTENT_FULL_TEXT_STORE, (store) => {
      for (const record of encodedRecords) {
        store.put(record)
      }
    })
  } finally {
    db.close()
  }
}

export async function readContentSnapshotFullText(snapshotId: string): Promise<string> {
  const normalizedId = String(snapshotId || '').trim()
  if (!normalizedId) {
    return ''
  }
  return contentFullTextOperations.get(normalizedId)
}

export async function readContentSnapshotFullTexts(snapshotIds: readonly string[]): Promise<Map<string, string>> {
  const unique = Array.from(new Set(snapshotIds.map((id) => String(id || '').trim()).filter(Boolean)))
  if (!unique.length) {
    return new Map()
  }
  return contentFullTextOperations.getMany(unique)
}

export async function writeContentSnapshotFullTexts(records: ContentFullTextRecord[]): Promise<void> {
  if (!records.length) {
    return
  }
  await contentFullTextOperations.putMany(records)
}

export async function deleteContentSnapshotFullTexts(snapshotIds: string[]): Promise<void> {
  if (!snapshotIds.length) {
    return
  }
  await contentFullTextOperations.deleteMany(snapshotIds)
}

export async function getContentFullText(snapshotId: string, ownerId?: string): Promise<string> {
  if (!snapshotId) {
    return ''
  }
  const db = await openHeavyUserDb()
  let record: StoredContentFullTextRecord | undefined
  try {
    record = await runStoreValueRequest<StoredContentFullTextRecord | undefined>(
      db,
      CONTENT_FULL_TEXT_STORE,
      'readonly',
      (store) => store.get(snapshotId)
    )
  } finally {
    db.close()
  }
  if (ownerId && (record?.bookmarkId !== ownerId || record.snapshotId !== snapshotId)) return ''
  return await decodeStoredFullText(record)
}

export async function getContentFullTexts(snapshotIds: string[]): Promise<Map<string, string>> {
  const uniqueSnapshotIds = Array.from(new Set(
    snapshotIds.flatMap(snapshotId => { const mappedResult = String(snapshotId || '').trim(); return mappedResult ? [mappedResult] : [] })
  ))
  const fullTexts = new Map<string, string>()
  if (!uniqueSnapshotIds.length) {
    return fullTexts
  }

  const rawRecords: Array<[string, StoredContentFullTextRecord]> = []
  const db = await openHeavyUserDb()
  try {
    await runStoreValueBatchRequest<StoredContentFullTextRecord | undefined>(
      db,
      CONTENT_FULL_TEXT_STORE,
      uniqueSnapshotIds,
      (store, snapshotId) => store.get(snapshotId),
      (snapshotId, record) => {
        if (record) {
          rawRecords.push([snapshotId, record])
        }
      }
    )
  } finally {
    db.close()
  }
  const decoded = await Promise.all(
    rawRecords.map(async ([snapshotId, record]) => [snapshotId, await decodeStoredFullText(record)] as const)
  )
  for (const [snapshotId, text] of decoded) {
    if (text) {
      fullTexts.set(snapshotId, text)
    }
  }
  return fullTexts
}

export async function deleteContentFullText(snapshotId: string): Promise<void> {
  await deleteContentFullTexts([snapshotId])
}

export async function getContentFullTextStorageUsage(): Promise<{ count: number; bytes: number }> {
  const db = await openHeavyUserDb()
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(CONTENT_FULL_TEXT_STORE, 'readonly')
      const cursor = tx.objectStore(CONTENT_FULL_TEXT_STORE).openCursor()
      const usage = { count: 0, bytes: 0 }
      cursor.onsuccess = () => {
        if (!cursor.result) return
        usage.count++
        const value = cursor.result.value as StoredContentFullTextRecord
        usage.bytes += typeof value?.compressedBytes === 'number'
          ? value.compressedBytes
          : (typeof value?.bytes === 'number' && value.bytes > 0 ? value.bytes : estimateTextBytes(value?.text || ''))
        cursor.result.continue()
      }
      tx.oncomplete = () => resolve(usage)
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('正文用量读取失败。'))
    })
  } finally { db.close() }
}

export async function clearContentSnapshotFullTexts(): Promise<void> {
  await withLocalStorageTransaction(async transaction => {
    // Commit metadata first: a failed body deletion leaves only reclaimable bytes.
    // Writers use this same lock, so newly captured text cannot be deleted here.
    await updateContentSnapshotIndexInRepository(index => ({
      ...index,
      updatedAt: Date.now(),
      records: Object.fromEntries(Object.entries(index.records).map(([id, record]) => [id, {
        ...record, hasFullText: false, fullTextBytes: 0, fullTextStorage: 'none' as const,
        fullText: undefined, fullTextRef: undefined
      }]))
    }), transaction)
    const db = await openHeavyUserDb()
    try { await runStoreMutation(db, CONTENT_FULL_TEXT_STORE, store => { store.clear() }) }
    finally { db.close() }
  })
}

export async function deleteContentFullTexts(snapshotIds: string[]): Promise<void> {
  const normalizedSnapshotIds = Array.from(new Set(
    snapshotIds
      .map((snapshotId) => String(snapshotId || '').trim())
      .filter(Boolean)
  ))
  if (!normalizedSnapshotIds.length) {
    return
  }
  const db = await openHeavyUserDb()
  try {
    await runStoreMutation(db, CONTENT_FULL_TEXT_STORE, (store) => {
      for (const snapshotId of normalizedSnapshotIds) {
        store.delete(snapshotId)
      }
    })
  } finally {
    db.close()
  }
}

export interface ContentFullTextCompactionReport {
  prunedOrphans: number
  compactedRecords: number
  reclaimedBytes: number
}

export async function compactContentFullTextStorage(): Promise<ContentFullTextCompactionReport> {
  const index = await loadContentSnapshotIndexFromRepository()
  const activeRefs = new Set<string>()
  for (const record of Object.values(index.records)) {
    if (record.fullTextStorage === 'idb' && record.fullTextRef) {
      activeRefs.add(record.fullTextRef)
    }
  }

  const orphanIds: string[] = []
  const legacyRecords: ContentFullTextRecord[] = []
  const db = await openHeavyUserDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(CONTENT_FULL_TEXT_STORE, 'readonly')
      const cursor = tx.objectStore(CONTENT_FULL_TEXT_STORE).openCursor()
      cursor.onsuccess = () => {
        if (!cursor.result) return
        const value = cursor.result.value as StoredContentFullTextRecord | undefined
        const snapshotId = String(value?.snapshotId || cursor.result.key || '').trim()
        if (!snapshotId || !activeRefs.has(snapshotId)) {
          if (snapshotId) orphanIds.push(snapshotId)
        } else if (
          value &&
          value.encoding !== 'gzip' &&
          typeof value.text === 'string' &&
          value.text.length >= FULL_TEXT_COMPRESSION_MIN_CHARS
        ) {
          legacyRecords.push({
            snapshotId,
            bookmarkId: String(value.bookmarkId || ''),
            text: value.text,
            bytes: Number(value.bytes) > 0 ? Number(value.bytes) : estimateTextBytes(value.text),
            savedAt: Number(value.savedAt) || Date.now()
          })
        }
        cursor.result.continue()
      }
      tx.oncomplete = () => resolve()
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('正文存储整理失败。'))
    })
  } finally {
    db.close()
  }

  let reclaimedBytes = 0
  let compactedRecords = 0
  const encodedReplacements: StoredContentFullTextRecord[] = []
  for (const legacy of legacyRecords) {
    const encoded = await encodeStoredFullText(legacy)
    if (encoded.encoding === 'gzip' && typeof encoded.compressedBytes === 'number') {
      encodedReplacements.push(encoded)
      reclaimedBytes += Math.max(0, legacy.bytes - encoded.compressedBytes)
      compactedRecords += 1
    }
  }

  if (orphanIds.length || encodedReplacements.length) {
    const writeDb = await openHeavyUserDb()
    try {
      await runStoreMutation(writeDb, CONTENT_FULL_TEXT_STORE, (store) => {
        for (const orphanId of orphanIds) {
          store.delete(orphanId)
        }
        for (const record of encodedReplacements) {
          store.put(record)
        }
      })
    } finally {
      writeDb.close()
    }
  }

  return {
    prunedOrphans: orphanIds.length,
    compactedRecords,
    reclaimedBytes
  }
}

export function setContentFullTextOperationsForTest(
  operations: Partial<typeof contentFullTextOperations>
): () => void {
  const previous = contentFullTextOperations
  const nextOperations = {
    ...contentFullTextOperations,
    ...operations
  }
  if (operations.get && !operations.getMany) {
    nextOperations.getMany = (snapshotIds: string[]) => getContentFullTextsWithSingleReads(snapshotIds, nextOperations.get)
  }
  if (operations.put && !operations.putMany) {
    nextOperations.putMany = async (records: ContentFullTextRecord[]) => {
      for (const record of records) {
        await nextOperations.put(record)
      }
    }
  }
  if (operations.delete && !operations.deleteMany) {
    nextOperations.deleteMany = async (snapshotIds: string[]) => {
      for (const snapshotId of snapshotIds) {
        await nextOperations.delete(snapshotId)
      }
    }
  }
  contentFullTextOperations = nextOperations
  return () => {
    contentFullTextOperations = previous
  }
}

export function __resetContentSnapshotRepositoryForTest(): void {
  contentSnapshotIndexWriteQueue = Promise.resolve()
  resetContentSnapshotRepositoryForTest()
}

export function estimateTextBytes(value: unknown): number {
  const text = String(value || '')
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length
  }
  return text.length
}

async function getContentFullTextsWithSingleReads(
  snapshotIds: string[],
  getFullText: (snapshotId: string) => Promise<string>
): Promise<Map<string, string>> {
  const fullTexts = new Map<string, string>()
  const fullTextEntries = await Promise.all(snapshotIds.map(async (snapshotId) => {
    const fullText = await getFullText(snapshotId).catch(() => '')
    return { snapshotId, fullText }
  }))
  for (const { snapshotId, fullText } of fullTextEntries) {
    if (fullText) {
      fullTexts.set(snapshotId, fullText)
    }
  }
  return fullTexts
}

function buildSnapshotSummary(context: ContentSnapshotSourceContext, mainText: string): string {
  return truncateCleanText(
    context.description ||
      context.ogDescription ||
      mainText ||
      context.title ||
      '',
    700
  )
}

function inferContentTypeLabel(context: ContentSnapshotSourceContext): string {
  const source = String(context.source || '').toLowerCase()
  if (source === 'pdf') {
    return 'PDF'
  }
  if (source === 'github') {
    return 'GitHub README / 仓库'
  }
  if (source === 'youtube') {
    return 'YouTube 描述'
  }
  if (source === 'docs') {
    return '文档页'
  }
  return ''
}

function openHeavyUserDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(HEAVY_USER_DB_NAME, HEAVY_USER_DB_VERSION)
    request.addEventListener('upgradeneeded', () => {
      const db = request.result
      if (!db.objectStoreNames.contains(AUTO_BACKUP_STORE)) {
        db.createObjectStore(AUTO_BACKUP_STORE, { keyPath: 'backupId' })
      }
      if (!db.objectStoreNames.contains(CONTENT_FULL_TEXT_STORE)) {
        db.createObjectStore(CONTENT_FULL_TEXT_STORE, { keyPath: 'snapshotId' })
      }
    })
    request.addEventListener('success', () => resolve(request.result))
    request.addEventListener('error', () => reject(request.error || new Error('无法打开全文索引数据库。')))
  })
}

function runStoreMutation(
  db: IDBDatabase,
  storeName: string,
  mutate: (store: IDBObjectStore) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readwrite')
    const store = transaction.objectStore(storeName)
    try {
      mutate(store)
    } catch (error) {
      transaction.abort()
      reject(error)
      return
    }
    transaction.addEventListener('complete', () => resolve())
    transaction.addEventListener('error', () => reject(transaction.error || new Error('全文索引存储失败。')))
    transaction.addEventListener('abort', () => reject(transaction.error || new Error('全文索引存储中断。')))
  })
}

function runStoreValueRequest<T>(
  db: IDBDatabase,
  storeName: string,
  mode: IDBTransactionMode,
  createRequest: (store: IDBObjectStore) => IDBRequest
): Promise<T> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, mode)
    const store = transaction.objectStore(storeName)
    const request = createRequest(store)
    transaction.addEventListener('complete', () => resolve(request.result as T))
    transaction.addEventListener('error', () => reject(transaction.error || new Error('全文索引读取失败。')))
    transaction.addEventListener('abort', () => reject(transaction.error || new Error('全文索引读取中断。')))
  })
}

function runStoreValueBatchRequest<T>(
  db: IDBDatabase,
  storeName: string,
  snapshotIds: string[],
  createRequest: (store: IDBObjectStore, snapshotId: string) => IDBRequest,
  handleValue: (snapshotId: string, value: T) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readonly')
    const store = transaction.objectStore(storeName)

    for (const snapshotId of snapshotIds) {
      let request: IDBRequest
      try {
        request = createRequest(store, snapshotId)
      } catch {
        continue
      }
      request.addEventListener('success', () => {
        handleValue(snapshotId, request.result as T)
      })
      request.addEventListener('error', (event) => {
        // Skip a bad record without letting one request abort the whole readonly batch.
        event.preventDefault()
        event.stopPropagation()
      })
    }

    transaction.addEventListener('complete', () => resolve())
    transaction.addEventListener('error', () => reject(transaction.error || new Error('全文索引读取失败。')))
    transaction.addEventListener('abort', () => reject(transaction.error || new Error('全文索引读取中断。')))
  })
}
