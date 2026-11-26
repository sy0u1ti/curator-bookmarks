import { STORAGE_KEYS } from '../constants.js'
import {
  getLocalStorage,
  removeLocalStorage,
  setLocalStorage,
  withLocalStorageTransaction,
  type LocalStorageTransaction
} from '../storage.js'
import type {
  BookmarkTagIndex,
  BookmarkTagRecord
} from '../bookmark-tags.js'
import {
  CURATOR_DATA_STORES,
  applyCuratorDataStoreDeltaWithMeta,
  isCuratorDataDbAvailable,
  readCuratorDataStoreWithMeta,
  resetCuratorDataDbForTest,
  replaceCuratorDataStoreWithMeta
} from './curator-data-db.js'

const BOOKMARK_TAG_REPOSITORY_META_KEY = 'bookmarkTags'

type NormalizeBookmarkTagIndex = (rawIndex: unknown) => BookmarkTagIndex
type NormalizeBookmarkTagRecord = (rawRecord: unknown, fallback?: Partial<BookmarkTagRecord>) => BookmarkTagRecord | null

interface BookmarkTagRepositoryNormalizers {
  normalizeIndex: NormalizeBookmarkTagIndex
  normalizeRecord: NormalizeBookmarkTagRecord
}

let normalizers: BookmarkTagRepositoryNormalizers | null = null

export function configureBookmarkTagRepository(normalizerConfig: BookmarkTagRepositoryNormalizers): void {
  normalizers = normalizerConfig
}

export async function loadBookmarkTagIndexFromRepository(
  transaction?: LocalStorageTransaction
): Promise<BookmarkTagIndex> {
  const { normalizeIndex } = requireBookmarkTagRepositoryNormalizers()
  const idbIndex = await loadBookmarkTagIndexFromIndexedDb().catch(() => null)
  if (idbIndex) {
    const localIndex = await loadBookmarkTagIndexFromLocalStorage().catch(() => null)
    if (localIndex && Number(localIndex.updatedAt) > Number(idbIndex.updatedAt)) {
      await migrateBookmarkTagIndexToIndexedDb(localIndex, transaction).catch(() => {})
      return localIndex
    }
    return idbIndex
  }

  const localIndex = await loadBookmarkTagIndexFromLocalStorage()
  if (localIndex && isCuratorDataDbAvailable()) {
    await migrateBookmarkTagIndexToIndexedDb(localIndex, transaction).catch(() => {})
  }
  return normalizeIndex(localIndex)
}

export async function saveBookmarkTagIndexToRepository(
  index: BookmarkTagIndex,
  transaction?: LocalStorageTransaction
): Promise<BookmarkTagIndex> {
  const { normalizeIndex } = requireBookmarkTagRepositoryNormalizers()
  const normalized = normalizeIndex(index)
  if (!isCuratorDataDbAvailable()) {
    await writeBookmarkTagIndexToLocalStorage(normalized, transaction)
    return normalized
  }

  try {
    await replaceBookmarkTagIndexInIndexedDb(normalized)
    await compactBookmarkTagIndexLocalStorage(normalized, transaction).catch(() => {})
  } catch {
    await writeBookmarkTagIndexToLocalStorage(normalized, transaction)
  }
  return normalized
}

export async function restoreBookmarkTagIndexInRepositoryStrict(
  index: BookmarkTagIndex,
  transaction?: LocalStorageTransaction
): Promise<BookmarkTagIndex> {
  const { normalizeIndex } = requireBookmarkTagRepositoryNormalizers()
  const normalized = normalizeIndex(index)
  if (!isCuratorDataDbAvailable()) {
    await writeBookmarkTagIndexToLocalStorage(normalized, transaction)
    return normalized
  }

  await replaceBookmarkTagIndexInIndexedDb(normalized)
  await compactBookmarkTagIndexLocalStorage(normalized, transaction)
  return normalized
}

export async function updateBookmarkTagIndexInRepository(
  updater: (index: BookmarkTagIndex) => BookmarkTagIndex,
  transaction?: LocalStorageTransaction
): Promise<BookmarkTagIndex> {
  // Read-modify-write must not interleave with another writer: without a
  // transaction (callers that already hold the lock pass one) the whole cycle
  // is serialized here, so a concurrent upsert cannot be lost.
  if (!transaction) {
    return withLocalStorageTransaction((activeTransaction) => {
      return updateBookmarkTagIndexInRepository(updater, activeTransaction)
    })
  }
  const { normalizeIndex } = requireBookmarkTagRepositoryNormalizers()
  const current = await loadBookmarkTagIndexFromRepository(transaction)
  const nextIndex = normalizeIndex(updater(current))
  const delta = diffBookmarkTagIndexes(current, nextIndex)
  if (!delta.upserts.length && !delta.deletedIds.length) {
    return current
  }
  nextIndex.updatedAt = Math.max(Number(nextIndex.updatedAt) || 0, (Number(current.updatedAt) || 0) + 1)

  if (!isCuratorDataDbAvailable()) {
    await writeBookmarkTagIndexToLocalStorage(nextIndex, transaction)
    return nextIndex
  }

  try {
    if (delta.replaceAll) {
      await replaceBookmarkTagIndexInIndexedDb(nextIndex)
      await compactBookmarkTagIndexLocalStorage(nextIndex, transaction).catch(() => {})
    } else {
      const committedMeta = await applyCuratorDataStoreDeltaWithMeta(
        CURATOR_DATA_STORES.bookmarkTags,
        delta.upserts,
        delta.deletedIds,
        buildBookmarkTagRepositoryMeta(nextIndex)
      )
      await compactBookmarkTagIndexLocalStorageWithMeta(committedMeta, transaction).catch(() => {})
    }
  } catch {
    await writeBookmarkTagIndexToLocalStorage(nextIndex, transaction)
  }
  return nextIndex
}

export async function applyBookmarkTagRecordsDeltaInRepository(
  current: BookmarkTagIndex,
  {
    upserts,
    deletedIds = [],
    updatedAt = Date.now()
  }: {
    upserts: BookmarkTagRecord[]
    deletedIds?: string[]
    updatedAt?: number
  },
  transaction?: LocalStorageTransaction
): Promise<BookmarkTagIndex> {
  const { normalizeIndex, normalizeRecord } = requireBookmarkTagRepositoryNormalizers()
  const normalizedCurrent = normalizeIndex(current)
  const normalizedUpserts = dedupeBookmarkTagRecords(
    upserts.flatMap((record) => {
      const normalized = normalizeRecord(record)
      return normalized ? [normalized] : []
    })
  )
  const upsertIds = new Set(normalizedUpserts.map((record) => record.bookmarkId))
  const normalizedDeletedIds = Array.from(new Set(
    deletedIds
      .map((id) => String(id || '').trim())
      .filter((id) => id && !upsertIds.has(id))
  ))
  if (!normalizedUpserts.length && !normalizedDeletedIds.length) {
    return normalizedCurrent
  }
  const nextRecords = { ...normalizedCurrent.records }
  for (const id of normalizedDeletedIds) {
    delete nextRecords[id]
  }
  for (const record of normalizedUpserts) {
    nextRecords[record.bookmarkId] = record
  }
  const nextIndex = normalizeIndex({
    version: 1,
    updatedAt: Math.max(
      Number(updatedAt) || 0,
      (Number(normalizedCurrent.updatedAt) || 0) + 1
    ),
    records: nextRecords
  })

  if (!isCuratorDataDbAvailable()) {
    await writeBookmarkTagIndexToLocalStorage(nextIndex, transaction)
    return nextIndex
  }

  try {
    const committedMeta = await applyCuratorDataStoreDeltaWithMeta(
      CURATOR_DATA_STORES.bookmarkTags,
      normalizedUpserts,
      normalizedDeletedIds,
      buildBookmarkTagRepositoryMeta(nextIndex)
    )
    await compactBookmarkTagIndexLocalStorageWithMeta(committedMeta, transaction).catch(() => {})
  } catch {
    await writeBookmarkTagIndexToLocalStorage(nextIndex, transaction)
  }
  return nextIndex
}

export async function clearBookmarkTagIndexInRepository(
  transaction?: LocalStorageTransaction
): Promise<void> {
  if (isCuratorDataDbAvailable()) {
    await replaceBookmarkTagIndexInIndexedDb({
      version: 1,
      updatedAt: Date.now(),
      records: {}
    })
  }
  await removeLocalStorage(STORAGE_KEYS.bookmarkTagIndex, { transaction })
}

export function resetBookmarkTagRepositoryForTest(): void {
  resetCuratorDataDbForTest()
}

async function loadBookmarkTagIndexFromIndexedDb(): Promise<BookmarkTagIndex | null> {
  const { normalizeIndex, normalizeRecord } = requireBookmarkTagRepositoryNormalizers()
  if (!isCuratorDataDbAvailable()) {
    return null
  }

  const { meta, records: storedRecords } = await readCuratorDataStoreWithMeta<BookmarkTagRecord>(
    CURATOR_DATA_STORES.bookmarkTags,
    BOOKMARK_TAG_REPOSITORY_META_KEY
  )
  if (!meta) {
    return null
  }

  const records: Record<string, BookmarkTagRecord> = {}
  if (storedRecords.length < meta.recordCount) {
    return null
  }
  for (const rawRecord of storedRecords) {
    const record = normalizeRecord(rawRecord)
    if (record) {
      records[record.bookmarkId] = record
    }
  }

  return normalizeIndex({
    version: 1,
    updatedAt: meta.updatedAt,
    records
  })
}

async function loadBookmarkTagIndexFromLocalStorage(): Promise<BookmarkTagIndex | null> {
  const { normalizeIndex } = requireBookmarkTagRepositoryNormalizers()
  const stored = await getLocalStorage([STORAGE_KEYS.bookmarkTagIndex])
  const rawIndex = stored[STORAGE_KEYS.bookmarkTagIndex]
  if (!rawIndex || typeof rawIndex !== 'object') return null
  const candidate = rawIndex as { migratedTo?: string; records?: unknown }
  if (
    candidate.migratedTo === 'indexedDB' &&
    (!candidate.records ||
      (typeof candidate.records === 'object' &&
        !Array.isArray(candidate.records) &&
        Object.keys(candidate.records).length === 0))
  ) {
    return null
  }
  const index = normalizeIndex(rawIndex)
  // Compaction writes metadata with empty records. A real empty fallback is
  // different: it records a successful deletion while IndexedDB was unavailable.
  if ((rawIndex as { migratedTo?: string }).migratedTo === 'indexedDB' && !Object.keys(index.records).length) {
    return null
  }
  return index
}

async function migrateBookmarkTagIndexToIndexedDb(
  index: BookmarkTagIndex,
  transaction?: LocalStorageTransaction
): Promise<void> {
  await replaceBookmarkTagIndexInIndexedDb(index)
  await compactBookmarkTagIndexLocalStorage(index, transaction).catch(() => {})
}

async function replaceBookmarkTagIndexInIndexedDb(index: BookmarkTagIndex): Promise<void> {
  await replaceCuratorDataStoreWithMeta(
    CURATOR_DATA_STORES.bookmarkTags,
    Object.values(index.records),
    buildBookmarkTagRepositoryMeta(index)
  )
}

function buildBookmarkTagRepositoryMeta(index: BookmarkTagIndex) {
  return {
    key: BOOKMARK_TAG_REPOSITORY_META_KEY,
    version: 1 as const,
    updatedAt: Number(index.updatedAt) || 0,
    recordCount: Object.keys(index.records || {}).length,
    migratedAt: Date.now(),
    compactedAt: Date.now()
  }
}

async function compactBookmarkTagIndexLocalStorage(
  index: BookmarkTagIndex,
  transaction?: LocalStorageTransaction
): Promise<void> {
  await compactBookmarkTagIndexLocalStorageWithMeta(
    buildBookmarkTagRepositoryMeta(index),
    transaction
  )
}

async function compactBookmarkTagIndexLocalStorageWithMeta(
  meta: {
    updatedAt: number
    recordCount: number
  },
  transaction?: LocalStorageTransaction
): Promise<void> {
  await setLocalStorage({
    [STORAGE_KEYS.bookmarkTagIndex]: {
      version: 1,
      updatedAt: Number(meta.updatedAt) || 0,
      records: {},
      migratedTo: 'indexedDB',
      repository: BOOKMARK_TAG_REPOSITORY_META_KEY,
      recordCount: Number(meta.recordCount) || 0,
      compactedAt: Date.now()
    }
  }, { transaction })
}

async function writeBookmarkTagIndexToLocalStorage(
  index: BookmarkTagIndex,
  transaction?: LocalStorageTransaction
): Promise<void> {
  await setLocalStorage({
    [STORAGE_KEYS.bookmarkTagIndex]: index
  }, { transaction })
}

function diffBookmarkTagIndexes(
  current: BookmarkTagIndex,
  nextIndex: BookmarkTagIndex
): {
  replaceAll: boolean
  upserts: BookmarkTagRecord[]
  deletedIds: string[]
} {
  const currentRecords = current.records || {}
  const nextRecords = nextIndex.records || {}
  const currentIds = Object.keys(currentRecords)
  const nextIds = Object.keys(nextRecords)
  const upserts: BookmarkTagRecord[] = []
  const deletedIds: string[] = []

  for (const id of nextIds) {
    if (!areBookmarkTagRecordsEquivalent(currentRecords[id], nextRecords[id])) {
      upserts.push(nextRecords[id])
    }
  }
  for (const id of currentIds) {
    if (!(id in nextRecords)) {
      deletedIds.push(id)
    }
  }

  return {
    replaceAll: upserts.length + deletedIds.length > Math.max(250, Math.ceil(nextIds.length * 0.4)),
    upserts,
    deletedIds
  }
}

function areBookmarkTagRecordsEquivalent(
  left: BookmarkTagRecord | undefined,
  right: BookmarkTagRecord | undefined
): boolean {
  if (left === right) {
    return true
  }
  if (!left || !right) {
    return false
  }

  return left.schemaVersion === right.schemaVersion &&
    left.bookmarkId === right.bookmarkId &&
    left.updatedAt === right.updatedAt &&
    left.generatedAt === right.generatedAt &&
    left.manualUpdatedAt === right.manualUpdatedAt &&
    left.notesUpdatedAt === right.notesUpdatedAt &&
    left.url === right.url &&
    left.normalizedUrl === right.normalizedUrl &&
    left.duplicateKey === right.duplicateKey &&
    left.title === right.title &&
    left.path === right.path &&
    left.summary === right.summary &&
    left.notes === right.notes &&
    left.contentType === right.contentType &&
    left.source === right.source &&
    left.model === right.model &&
    left.confidence === right.confidence &&
    left.extraction.status === right.extraction.status &&
    left.extraction.source === right.extraction.source &&
    areStringArraysEqual(left.extraction.warnings, right.extraction.warnings) &&
    areStringArraysEqual(left.topics, right.topics) &&
    areStringArraysEqual(left.tags, right.tags) &&
    areStringArraysEqual(left.manualTags, right.manualTags) &&
    areStringArraysEqual(left.aliases, right.aliases)
}

function areStringArraysEqual(left: string[] | undefined, right: string[] | undefined): boolean {
  if (left === right) return true
  if (!left || !right || left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

function dedupeBookmarkTagRecords(records: BookmarkTagRecord[]): BookmarkTagRecord[] {
  const recordsByBookmarkId = new Map<string, BookmarkTagRecord>()
  for (const record of records) {
    recordsByBookmarkId.set(record.bookmarkId, record)
  }
  return Array.from(recordsByBookmarkId.values())
}

function requireBookmarkTagRepositoryNormalizers(): BookmarkTagRepositoryNormalizers {
  if (!normalizers) {
    throw new Error('Bookmark tag repository normalizers are not configured.')
  }
  return normalizers
}
