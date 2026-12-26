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
  CURATOR_DATA_STORE_MAX_PREV_REVISIONS,
  CURATOR_DATA_STORES,
  type CuratorDataStoreMeta,
  applyCuratorDataStoreDeltaWithMeta,
  isCuratorDataDbAvailable,
  readCuratorDataStoreWithMeta,
  readExistingCuratorDataStoreWithMeta,
  resetCuratorDataDbForTest,
  replaceCuratorDataStoreWithMeta
} from './curator-data-db.js'

const BOOKMARK_TAG_REPOSITORY_META_KEY = 'bookmarkTags'
let bookmarkTagRevisionSequence = 0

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
  const state = await loadBookmarkTagIndexStateFromRepository(transaction)
  return state.index
}

export async function loadBookmarkTagIndexReadOnlyFromRepository(): Promise<BookmarkTagIndex> {
  const state = await loadBookmarkTagIndexStateFromRepository(undefined, { readOnly: true })
  return state.index
}

async function loadBookmarkTagIndexStateFromRepository(
  transaction?: LocalStorageTransaction,
  options: { readOnly?: boolean } = {}
): Promise<{ index: BookmarkTagIndex; idbSynced: boolean }> {
  const readOnly = options.readOnly === true
  const { normalizeIndex } = requireBookmarkTagRepositoryNormalizers()
  const idbResult = await readBookmarkTagIndexFromIndexedDb({ readOnly })
  let localResult: LocalTagIndexReadResult
  try {
    localResult = await readBookmarkTagIndexFromLocalStorage()
  } catch (error) {
    const reason = classifyBookmarkTagErrorReason(error)
    console.warn('[Curator] 读取本地标签状态失败', {
      stage: 'tag-repository:read-local-fallback',
      reason
    })
    throw createTagRepositoryError('tag-repository:read-local-fallback', '无法读取本地标签与备注状态，请重试。', reason)
  }

  if (localResult.status === 'corrupt') {
    console.warn('[Curator] 本地标签副本校验失败', {
      stage: 'tag-repository:verify-local-copy',
      reason: localResult.reason
    })
    throw createTagRepositoryError('tag-repository:local-corrupt', '本地标签与备注副本已损坏，无法安全读取，请重试。', localResult.reason)
  }

  if (idbResult.status === 'ready') {
    const idbRecordCount = Object.keys(idbResult.index.records).length
    const idbUpdatedAt = Number(idbResult.index.updatedAt)
    if (localResult.status === 'migrated-marker') {
      const markerOutcome = verifyMigratedMarkerAgainstIndexedDb(idbResult, localResult)
      if (markerOutcome === 'conflict') {
        const markerReason = localResult.recordCount !== idbRecordCount
          ? 'indexeddb-count-mismatch-against-marker'
          : 'indexeddb-revision-stale-against-marker'
        console.warn('[Curator] 标签主库与本地迁移标记不一致', {
          stage: 'tag-repository:verify-migrated-marker',
          reason: markerReason,
          expectedRecordCount: localResult.recordCount,
          actualRecordCount: idbRecordCount
        })
        throw createTagRepositoryError('tag-repository:marker-conflict', '标签与备注主库记录与本地迁移标记不一致，无法安全读取，请重试。', markerReason)
      }
      if (markerOutcome === 'repair-stale-marker' && !readOnly) {
        await repairStaleBookmarkTagMarker({
          updatedAt: idbUpdatedAt,
          recordCount: idbRecordCount,
          revision: idbResult.revision ?? undefined,
          commitSeq: idbResult.commitSeq ?? undefined
        }, transaction)
      }
    }
    if (localResult.status === 'full' && localResult.explicitUpdatedAt > idbUpdatedAt) {
      if (readOnly) {
        return { index: localResult.index, idbSynced: false }
      }
      const idbSynced = await migrateBookmarkTagIndexToIndexedDb(localResult.index, transaction)
      return { index: localResult.index, idbSynced }
    }
    return { index: idbResult.index, idbSynced: true }
  }

  if (localResult.status === 'full') {
    if (idbResult.status === 'incomplete') {
      const canReconcile = canReconcileIncompleteIdbWithLocal(idbResult, localResult)
      if (!canReconcile) {
        console.warn('[Curator] 标签主库记录不完整且本地副本无法校验覆盖', {
          stage: 'tag-repository:verify-indexeddb-completeness',
          reason: idbResult.reason,
          expectedRecordCount: idbResult.expectedCount,
          actualRecordCount: idbResult.actualCount
        })
        throw createTagRepositoryError('tag-repository:indexeddb-incomplete', '标签与备注数据记录不完整，无法安全读取，请重试。', idbResult.reason)
      }
    }
    if (idbResult.status === 'error') {
      console.warn('[Curator] 标签主库读取失败，已回退本地完整副本', {
        stage: 'tag-repository:fallback-local-copy',
        reason: classifyBookmarkTagErrorReason(idbResult.error)
      })
      return { index: localResult.index, idbSynced: false }
    }
    if (!readOnly && isCuratorDataDbAvailable()) {
      const idbSynced = await migrateBookmarkTagIndexToIndexedDb(localResult.index, transaction)
      return { index: localResult.index, idbSynced }
    }
    return { index: localResult.index, idbSynced: false }
  }

  if (idbResult.status === 'error') {
    const reason = classifyBookmarkTagErrorReason(idbResult.error)
    console.warn('[Curator] 标签主库读取失败且无本地完整副本', {
      stage: 'tag-repository:read-indexeddb',
      reason,
      localState: localResult.status,
      expectedRecordCount: localResult.status === 'migrated-marker' ? localResult.recordCount : undefined
    })
    throw createTagRepositoryError('tag-repository:read-indexeddb', '无法读取标签与备注数据，请重试。', reason)
  }

  if (idbResult.status === 'incomplete') {
    console.warn('[Curator] 标签主库记录不完整且无本地完整副本', {
      stage: 'tag-repository:verify-indexeddb-completeness',
      reason: idbResult.reason,
      expectedRecordCount: idbResult.expectedCount,
      actualRecordCount: idbResult.actualCount,
      localState: localResult.status
    })
    throw createTagRepositoryError('tag-repository:indexeddb-incomplete', '标签与备注数据记录不完整，无法安全读取，请重试。', idbResult.reason)
  }

  if (localResult.status === 'migrated-marker' && localResult.recordCount > 0) {
    const reason = idbResult.status === 'unavailable'
      ? 'indexeddb-unavailable'
      : 'indexeddb-metadata-missing'
    console.warn('[Curator] 标签迁移标记存在但主库缺少对应记录', {
      stage: 'tag-repository:verify-migrated-marker',
      reason,
      expectedRecordCount: localResult.recordCount
    })
    throw createTagRepositoryError(
      idbResult.status === 'unavailable'
        ? 'tag-repository:indexeddb-unavailable'
        : 'tag-repository:indexeddb-missing-metadata',
      idbResult.status === 'unavailable'
        ? '标签与备注主库当前不可用，无法读取已迁移数据，请重试。'
        : '标签与备注主库缺少已迁移记录，无法安全读取，请重试。',
      reason
    )
  }

  return { index: normalizeIndex(null), idbSynced: idbResult.status === 'empty' }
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
    const committedMeta = await replaceBookmarkTagIndexInIndexedDb(normalized)
    await compactBookmarkTagIndexLocalStorageWithMeta(committedMeta, transaction).catch(() => {})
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

  const committedMeta = await replaceBookmarkTagIndexInIndexedDb(normalized)
  await compactBookmarkTagIndexLocalStorageWithMeta(committedMeta, transaction)
  return normalized
}

export async function updateBookmarkTagIndexInRepository(
  updater: (index: BookmarkTagIndex) => BookmarkTagIndex | Promise<BookmarkTagIndex>,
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
  const { index: current, idbSynced } = await loadBookmarkTagIndexStateFromRepository(transaction)
  const nextIndex = normalizeIndex(await updater(current))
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
    if (delta.replaceAll || !idbSynced) {
      const committedMeta = await replaceBookmarkTagIndexInIndexedDb(nextIndex)
      await compactBookmarkTagIndexLocalStorageWithMeta(committedMeta, transaction).catch(() => {})
    } else {
      const committedMeta = await applyCuratorDataStoreDeltaWithMeta(
        CURATOR_DATA_STORES.bookmarkTags,
        delta.upserts,
        delta.deletedIds,
        buildBookmarkTagRepositoryMeta(nextIndex)
      )
      await compactBookmarkTagIndexLocalStorageWithMeta(committedMeta, transaction, [...delta.upserts.map(row => row.bookmarkId), ...delta.deletedIds]).catch(() => {})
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
    const localResult = await readBookmarkTagIndexFromLocalStorage()
    if (localResult.status === 'full') {
      const committedMeta = await replaceBookmarkTagIndexInIndexedDb(nextIndex)
      await compactBookmarkTagIndexLocalStorageWithMeta(committedMeta, transaction).catch(() => {})
    } else {
      const committedMeta = await applyCuratorDataStoreDeltaWithMeta(
        CURATOR_DATA_STORES.bookmarkTags,
        normalizedUpserts,
        normalizedDeletedIds,
        buildBookmarkTagRepositoryMeta(nextIndex)
      )
      await compactBookmarkTagIndexLocalStorageWithMeta(committedMeta, transaction, [...normalizedUpserts.map(row => row.bookmarkId), ...normalizedDeletedIds]).catch(() => {})
    }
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

type IndexedDbTagIndexReadResult =
  | { status: 'unavailable' }
  | { status: 'empty' }
  | {
      status: 'ready'
      index: BookmarkTagIndex
      revision: string | null
      commitSeq: number | null
      prevRevisions: string[]
    }
  | {
      status: 'incomplete'
      updatedAt: number
      metaUpdatedAt: number | null
      metaValid: boolean
      expectedCount: number
      actualCount: number
      reason: 'indexeddb-incomplete-records' | 'indexeddb-orphan-records'
      survivingRecords: Record<string, BookmarkTagRecord>
      allRowsValid: boolean
    }
  | { status: 'error'; error: unknown }

type LocalTagIndexReadResult =
  | { status: 'absent' }
  | { status: 'full'; index: BookmarkTagIndex; explicitUpdatedAt: number }
  | { status: 'migrated-marker'; recordCount: number; updatedAt: number; revision: string | null; commitSeq: number | null }
  | { status: 'corrupt'; updatedAt: number; reason: string }

async function readBookmarkTagIndexFromIndexedDb(
  options: { readOnly?: boolean } = {}
): Promise<IndexedDbTagIndexReadResult> {
  const { normalizeIndex, normalizeRecord } = requireBookmarkTagRepositoryNormalizers()
  if (!isCuratorDataDbAvailable()) {
    return { status: 'unavailable' }
  }

  let readResult: { meta: CuratorDataStoreMeta | null; records: BookmarkTagRecord[]; storedCount: number }
  try {
    if (options.readOnly) {
      const existing = await readExistingCuratorDataStoreWithMeta<BookmarkTagRecord>(
        CURATOR_DATA_STORES.bookmarkTags,
        BOOKMARK_TAG_REPOSITORY_META_KEY
      )
      if (!existing) {
        return { status: 'empty' }
      }
      readResult = existing
    } else {
      readResult = await readCuratorDataStoreWithMeta<BookmarkTagRecord>(
        CURATOR_DATA_STORES.bookmarkTags,
        BOOKMARK_TAG_REPOSITORY_META_KEY
      )
    }
  } catch (error) {
    return { status: 'error', error }
  }

  const { meta, records: storedRecords } = readResult
  if (!meta) {
    if (storedRecords.length > 0) {
      const { records, allValid } = parseValidatedIndexedDbRows(storedRecords, normalizeRecord)
      return {
        status: 'incomplete',
        updatedAt: 0,
        metaUpdatedAt: null,
        metaValid: false,
        expectedCount: storedRecords.length,
        actualCount: Object.keys(records).length,
        reason: 'indexeddb-orphan-records',
        survivingRecords: records,
        allRowsValid: allValid && Object.keys(records).length === storedRecords.length
      }
    }
    return { status: 'empty' }
  }

  const metaCountValid = typeof meta.recordCount === 'number' && Number.isSafeInteger(meta.recordCount) && meta.recordCount >= 0
  const metaUpdatedAtValid = typeof meta.updatedAt === 'number' && Number.isFinite(meta.updatedAt) && meta.updatedAt >= 0
  const metaRevisionValid = meta.revision === undefined || meta.revision === null || (typeof meta.revision === 'string' && meta.revision.trim().length > 0)
  const metaRevision = typeof meta.revision === 'string' && meta.revision.trim() ? meta.revision.trim() : null
  const metaCommitSeqValid = meta.commitSeq === undefined || meta.commitSeq === null || (typeof meta.commitSeq === 'number' && Number.isSafeInteger(meta.commitSeq) && meta.commitSeq >= 1)
  const metaCommitSeq = typeof meta.commitSeq === 'number' && Number.isSafeInteger(meta.commitSeq) && meta.commitSeq >= 1 ? meta.commitSeq : null
  const metaPrevRevisionsValid = meta.prevRevisions === undefined || meta.prevRevisions === null || (Array.isArray(meta.prevRevisions) && meta.prevRevisions.every((item) => typeof item === 'string' && item.trim().length > 0))
  const metaPrevRevisions = metaPrevRevisionsValid && Array.isArray(meta.prevRevisions)
    ? meta.prevRevisions.map((item) => item.trim())
    : []
  const metaValid = metaCountValid && metaUpdatedAtValid && metaRevisionValid && metaCommitSeqValid && metaPrevRevisionsValid
  const { records, allValid } = parseValidatedIndexedDbRows(storedRecords, normalizeRecord)
  const validCount = Object.keys(records).length
  const allRowsValid = allValid && validCount === storedRecords.length
  if (!metaValid || !allRowsValid || storedRecords.length !== meta.recordCount) {
    return {
      status: 'incomplete',
      updatedAt: metaUpdatedAtValid ? meta.updatedAt : 0,
      metaUpdatedAt: metaUpdatedAtValid ? meta.updatedAt : null,
      metaValid,
      expectedCount: metaCountValid ? Math.max(meta.recordCount, storedRecords.length) : storedRecords.length,
      actualCount: validCount,
      reason: 'indexeddb-incomplete-records',
      survivingRecords: records,
      allRowsValid
    }
  }

  return {
    status: 'ready',
    index: normalizeIndex({
      version: 1,
      updatedAt: meta.updatedAt,
      records
    }),
    revision: metaRevision,
    commitSeq: metaCommitSeq,
    prevRevisions: metaPrevRevisions
  }
}

async function readBookmarkTagIndexFromLocalStorage(): Promise<LocalTagIndexReadResult> {
  const { normalizeIndex, normalizeRecord } = requireBookmarkTagRepositoryNormalizers()
  const stored = await getLocalStorage([STORAGE_KEYS.bookmarkTagIndex])
  const rawIndex = stored[STORAGE_KEYS.bookmarkTagIndex]
  if (rawIndex === undefined || rawIndex === null) return { status: 'absent' }
  if (!isPlainObject(rawIndex)) return { status: 'corrupt', updatedAt: 0, reason: 'local-index-not-object' }
  const candidate = rawIndex as { migratedTo?: unknown; records?: unknown; recordCount?: unknown; updatedAt?: unknown; revision?: unknown; commitSeq?: unknown }
  if (candidate.updatedAt !== undefined && candidate.updatedAt !== null && (typeof candidate.updatedAt !== 'number' || !Number.isFinite(candidate.updatedAt) || candidate.updatedAt < 0)) {
    return { status: 'corrupt', updatedAt: 0, reason: 'local-updated-at-invalid' }
  }
  const containerUpdatedAt = typeof candidate.updatedAt === 'number' ? candidate.updatedAt : 0

  if (candidate.migratedTo !== undefined && candidate.migratedTo !== null && candidate.migratedTo !== 'indexedDB') {
    return { status: 'corrupt', updatedAt: containerUpdatedAt, reason: 'local-migrated-to-invalid' }
  }
  if (candidate.migratedTo === 'indexedDB') {
    const hasValidEmptyRecords = candidate.records === undefined || candidate.records === null || (isPlainObject(candidate.records) && Object.keys(candidate.records).length === 0)
    if (!hasValidEmptyRecords) return { status: 'corrupt', updatedAt: containerUpdatedAt, reason: 'local-migrated-records-invalid' }
    if (typeof candidate.recordCount !== 'number' || !Number.isSafeInteger(candidate.recordCount) || candidate.recordCount < 0) {
      return { status: 'corrupt', updatedAt: containerUpdatedAt, reason: 'local-migrated-record-count-invalid' }
    }
    if (candidate.revision !== undefined && candidate.revision !== null && (typeof candidate.revision !== 'string' || !candidate.revision.trim())) {
      return { status: 'corrupt', updatedAt: containerUpdatedAt, reason: 'local-migrated-revision-invalid' }
    }
    if (candidate.commitSeq !== undefined && candidate.commitSeq !== null && (typeof candidate.commitSeq !== 'number' || !Number.isSafeInteger(candidate.commitSeq) || candidate.commitSeq < 1)) {
      return { status: 'corrupt', updatedAt: containerUpdatedAt, reason: 'local-migrated-commit-seq-invalid' }
    }
    const revision = typeof candidate.revision === 'string' && candidate.revision.trim() ? candidate.revision.trim() : null
    const commitSeq = typeof candidate.commitSeq === 'number' && Number.isSafeInteger(candidate.commitSeq) && candidate.commitSeq >= 1 ? candidate.commitSeq : null
    return { status: 'migrated-marker', recordCount: candidate.recordCount, updatedAt: containerUpdatedAt, revision, commitSeq }
  }

  if (!isPlainObject(candidate.records)) return { status: 'corrupt', updatedAt: containerUpdatedAt, reason: 'local-records-container-invalid' }
  const rawEntries = Object.entries(candidate.records)
  if (candidate.recordCount !== undefined && candidate.recordCount !== null && (typeof candidate.recordCount !== 'number' || !Number.isSafeInteger(candidate.recordCount) || candidate.recordCount !== rawEntries.length)) {
    return { status: 'corrupt', updatedAt: containerUpdatedAt, reason: 'local-record-count-mismatch' }
  }

  let fallbackRowUpdatedAt = 0
  const validatedRecords: Record<string, BookmarkTagRecord> = {}
  for (const [fallbackBookmarkId, rawRecord] of rawEntries) {
    if (!validateRawBookmarkTagRecord(rawRecord, fallbackBookmarkId)) return { status: 'corrupt', updatedAt: containerUpdatedAt, reason: 'local-record-entry-invalid' }
    const normalizedRecord = normalizeRecord(rawRecord, { bookmarkId: fallbackBookmarkId })
    if (!normalizedRecord) return { status: 'corrupt', updatedAt: containerUpdatedAt, reason: 'local-record-entry-dropped' }
    validatedRecords[normalizedRecord.bookmarkId] = normalizedRecord
    if (containerUpdatedAt === 0) {
      const recordSource = rawRecord as Record<string, unknown>
      const rowUpdatedAt = typeof recordSource.updatedAt === 'number' && Number.isFinite(recordSource.updatedAt) && recordSource.updatedAt > 0
        ? recordSource.updatedAt
        : (typeof recordSource.generatedAt === 'number' && Number.isFinite(recordSource.generatedAt) && recordSource.generatedAt > 0 ? recordSource.generatedAt : 0)
      if (rowUpdatedAt > fallbackRowUpdatedAt) fallbackRowUpdatedAt = rowUpdatedAt
    }
  }
  if (Object.keys(validatedRecords).length < rawEntries.length) return { status: 'corrupt', updatedAt: containerUpdatedAt, reason: 'local-record-count-mismatch' }
  const explicitUpdatedAt = containerUpdatedAt > 0 ? containerUpdatedAt : fallbackRowUpdatedAt
  const normalizedIndex = normalizeIndex(rawIndex)
  if (explicitUpdatedAt > 0) normalizedIndex.updatedAt = explicitUpdatedAt
  return { status: 'full', index: normalizedIndex, explicitUpdatedAt }
}

function canReconcileIncompleteIdbWithLocal(
  idbResult: Extract<IndexedDbTagIndexReadResult, { status: 'incomplete' }>,
  localResult: Extract<LocalTagIndexReadResult, { status: 'full' }>
): boolean {
  if (!idbResult.allRowsValid) {
    return false
  }
  const localRecords = localResult.index.records
  const localCount = Object.keys(localRecords).length
  const idbSurvivingCount = Object.keys(idbResult.survivingRecords).length
  const coversAllPhysicalRows = localCoversSurvivingIdbRecords(localRecords, idbResult.survivingRecords)
  const exactPhysicalMatch = idbSurvivingCount > 0 && localCount === idbSurvivingCount && coversAllPhysicalRows

  if (idbResult.reason === 'indexeddb-orphan-records' || !idbResult.metaValid) {
    return exactPhysicalMatch
  }
  if (idbResult.metaUpdatedAt !== null && idbResult.metaUpdatedAt > 0 && localResult.explicitUpdatedAt > idbResult.metaUpdatedAt) {
    return true
  }
  return localResult.explicitUpdatedAt === idbResult.updatedAt &&
    localCount === idbResult.expectedCount &&
    coversAllPhysicalRows
}

function verifyMigratedMarkerAgainstIndexedDb(
  idbResult: Extract<IndexedDbTagIndexReadResult, { status: 'ready' }>,
  localResult: Extract<LocalTagIndexReadResult, { status: 'migrated-marker' }>
): 'match' | 'repair-stale-marker' | 'conflict' {
  const idbRecordCount = Object.keys(idbResult.index.records).length
  const idbUpdatedAt = Number(idbResult.index.updatedAt)

  if (localResult.commitSeq !== null && idbResult.commitSeq !== null) {
    if (localResult.commitSeq > idbResult.commitSeq) {
      return 'conflict'
    }
    if (localResult.commitSeq === idbResult.commitSeq) {
      const countMatches = localResult.recordCount === idbRecordCount
      const revisionMatches = (localResult.revision === null && idbResult.revision === null) ||
        (localResult.revision !== null && localResult.revision === idbResult.revision)
      return countMatches && revisionMatches ? 'match' : 'conflict'
    }
    if (localResult.revision === null) {
      return 'conflict'
    }
    const lineageMatches = idbResult.prevRevisions.includes(localResult.revision)
    const seqDistance = idbResult.commitSeq - localResult.commitSeq
    if (lineageMatches || (seqDistance > CURATOR_DATA_STORE_MAX_PREV_REVISIONS && idbResult.prevRevisions.length >= CURATOR_DATA_STORE_MAX_PREV_REVISIONS)) {
      return 'repair-stale-marker'
    }
    return 'conflict'
  }

  if (localResult.commitSeq !== null && idbResult.commitSeq === null) {
    return 'conflict'
  }

  if (localResult.updatedAt < idbUpdatedAt) {
    return idbResult.commitSeq !== null ? 'repair-stale-marker' : 'match'
  }

  const countMismatch = localResult.recordCount !== idbRecordCount
  const revisionMismatch = localResult.revision !== null
    ? localResult.revision !== idbResult.revision
    : localResult.updatedAt > idbUpdatedAt
  return countMismatch || revisionMismatch ? 'conflict' : 'match'
}

async function repairStaleBookmarkTagMarker(
  idbMeta: {
    updatedAt: number
    recordCount: number
    revision?: string
    commitSeq?: number
  },
  transaction?: LocalStorageTransaction
): Promise<void> {
  const applyRepair = async (activeTransaction: LocalStorageTransaction) => {
    const latestLocal = await readBookmarkTagIndexFromLocalStorage()
    if (latestLocal.status !== 'migrated-marker') {
      return
    }
    const stillStale = typeof idbMeta.commitSeq === 'number'
      ? (latestLocal.commitSeq === null
        ? latestLocal.updatedAt < idbMeta.updatedAt
        : latestLocal.commitSeq < idbMeta.commitSeq)
      : false
    if (stillStale) {
      await compactBookmarkTagIndexLocalStorageWithMeta(idbMeta, activeTransaction)
    }
  }
  try {
    if (transaction) {
      await applyRepair(transaction)
    } else {
      await withLocalStorageTransaction(applyRepair)
    }
  } catch (error) {
    console.warn('[Curator] 修复落后本地标签标记失败', {
      stage: 'tag-repository:repair-stale-marker',
      reason: classifyBookmarkTagErrorReason(error)
    })
  }
}

function parseValidatedIndexedDbRows(
  storedRecords: BookmarkTagRecord[],
  normalizeRecord: NormalizeBookmarkTagRecord
): { records: Record<string, BookmarkTagRecord>; allValid: boolean } {
  const records: Record<string, BookmarkTagRecord> = {}
  let allValid = true
  for (const rawRecord of storedRecords) {
    if (!validateRawBookmarkTagRecord(rawRecord)) {
      allValid = false
      continue
    }
    const record = normalizeRecord(rawRecord)
    if (!record || Object.prototype.hasOwnProperty.call(records, record.bookmarkId)) {
      allValid = false
      continue
    }
    records[record.bookmarkId] = record
  }
  return { records, allValid }
}

function localCoversSurvivingIdbRecords(
  localRecords: Record<string, BookmarkTagRecord>,
  survivingIdbRecords: Record<string, BookmarkTagRecord>
): boolean {
  for (const [bookmarkId, idbRecord] of Object.entries(survivingIdbRecords)) {
    if (!areBookmarkTagRecordBusinessFieldsEquivalent(idbRecord, localRecords[bookmarkId])) {
      return false
    }
  }
  return true
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

const isOptionalString = (value: unknown): boolean => value === undefined || value === null || typeof value === 'string'
const isOptionalTimestamp = (value: unknown): boolean => value === undefined || value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0)

function isOptionalStringList(value: unknown): boolean {
  if (value === undefined || value === null || typeof value === 'string') return true
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isOptionalConfidence(value: unknown): boolean {
  if (value === undefined || value === null) return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value !== 'string') return false
  const rawText = value.trim().toLowerCase()
  if (!rawText) return true
  if (/^(-?\d+(?:\.\d+)?)\s*\/\s*100$/.test(rawText) || /^(-?\d+(?:\.\d+)?)\s*%$/.test(rawText)) return true
  return Number.isFinite(Number(rawText))
}

function validateRawBookmarkTagRecord(rawRecord: unknown, expectedBookmarkId?: string): boolean {
  if (!isPlainObject(rawRecord) || typeof rawRecord.url !== 'string' || !rawRecord.url.trim()) return false
  if (expectedBookmarkId !== undefined) {
    const trimmedKey = expectedBookmarkId.trim()
    if (!trimmedKey) return false
    if (rawRecord.bookmarkId !== undefined && rawRecord.bookmarkId !== null && (typeof rawRecord.bookmarkId !== 'string' || rawRecord.bookmarkId.trim() !== trimmedKey)) return false
  } else if (typeof rawRecord.bookmarkId !== 'string' || !rawRecord.bookmarkId.trim()) return false

  const scalarTextFields = ['normalizedUrl', 'duplicateKey', 'title', 'path', 'summary', 'contentType', 'content_type', 'notes', 'model', 'source'] as const
  if (scalarTextFields.some((field) => !isOptionalString(rawRecord[field]))) return false
  const listFields = ['tags', 'manualTags', 'topics', 'aliases'] as const
  if (listFields.some((field) => !isOptionalStringList(rawRecord[field]))) return false

  if (rawRecord.extraction !== undefined && rawRecord.extraction !== null) {
    if (!isPlainObject(rawRecord.extraction) || !isOptionalString(rawRecord.extraction.status) || !isOptionalString(rawRecord.extraction.source) || !isOptionalStringList(rawRecord.extraction.warnings)) {
      return false
    }
  }

  const timestampFields = ['generatedAt', 'updatedAt', 'manualUpdatedAt', 'notesUpdatedAt'] as const
  if (timestampFields.some((field) => !isOptionalTimestamp(rawRecord[field]))) return false
  return isOptionalConfidence(rawRecord.confidence)
}

function createTagRepositoryError(
  code: string,
  message: string,
  detailReason?: string
): Error & { code: string; detailReason?: string } {
  return Object.assign(new Error(message), detailReason ? { code, detailReason } : { code })
}

async function migrateBookmarkTagIndexToIndexedDb(
  index: BookmarkTagIndex,
  transaction?: LocalStorageTransaction
): Promise<boolean> {
  let committedMeta: CuratorDataStoreMeta
  try {
    committedMeta = await replaceBookmarkTagIndexInIndexedDb(index)
  } catch (error) {
    console.warn('[Curator] 同步本地标签副本到主库失败', {
      stage: 'tag-repository:migrate-local-to-indexeddb',
      reason: classifyBookmarkTagErrorReason(error)
    })
    return false
  }
  await compactBookmarkTagIndexLocalStorageWithMeta(committedMeta, transaction, []).catch((error) => {
    console.warn('[Curator] 压缩本地标签副本失败', {
      stage: 'tag-repository:compact-local-copy',
      reason: classifyBookmarkTagErrorReason(error)
    })
  })
  return true
}

async function replaceBookmarkTagIndexInIndexedDb(index: BookmarkTagIndex): Promise<CuratorDataStoreMeta> {
  const meta = buildBookmarkTagRepositoryMeta(index)
  return replaceCuratorDataStoreWithMeta(
    CURATOR_DATA_STORES.bookmarkTags,
    Object.values(index.records),
    meta
  )
}

function buildBookmarkTagRepositoryMeta(index: BookmarkTagIndex) {
  bookmarkTagRevisionSequence += 1
  const now = Date.now()
  return {
    key: BOOKMARK_TAG_REPOSITORY_META_KEY,
    version: 1 as const,
    updatedAt: Number(index.updatedAt) || 0,
    recordCount: Object.keys(index.records || {}).length,
    migratedAt: now,
    compactedAt: now,
    revision: now.toString(36) + '-' + bookmarkTagRevisionSequence.toString(36) + '-' + Math.random().toString(36).slice(2, 8)
  }
}

async function compactBookmarkTagIndexLocalStorageWithMeta(
  meta: {
    updatedAt: number
    recordCount: number
    revision?: string
    commitSeq?: number
  },
  transaction?: LocalStorageTransaction,
  changedBookmarkIds?: string[]
): Promise<void> {
  await setLocalStorage({
    [STORAGE_KEYS.bookmarkTagIndex]: {
      ...(changedBookmarkIds ? { changedBookmarkIds } : {}),
      version: 1,
      updatedAt: Number(meta.updatedAt) || 0,
      records: {},
      migratedTo: 'indexedDB',
      repository: BOOKMARK_TAG_REPOSITORY_META_KEY,
      recordCount: Number(meta.recordCount) || 0,
      compactedAt: Date.now(),
      ...(meta.revision ? { revision: meta.revision } : {}),
      ...(typeof meta.commitSeq === 'number' && Number.isSafeInteger(meta.commitSeq) && meta.commitSeq >= 1
        ? { commitSeq: meta.commitSeq }
        : {})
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
    areBookmarkTagRecordBusinessFieldsEquivalent(left, right)
}

function areBookmarkTagRecordBusinessFieldsEquivalent(
  left: BookmarkTagRecord | undefined,
  right: BookmarkTagRecord | undefined
): boolean {
  if (left === right) {
    return true
  }
  if (!left || !right) {
    return false
  }

  return left.url === right.url &&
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

const TAG_REPOSITORY_ERROR_CODES: ReadonlySet<string> = new Set([
  'tag-repository:read-local-fallback', 'tag-repository:local-corrupt', 'tag-repository:marker-conflict',
  'tag-repository:indexeddb-incomplete', 'tag-repository:read-indexeddb', 'tag-repository:indexeddb-unavailable',
  'tag-repository:indexeddb-missing-metadata'
])
const STANDARD_STORAGE_ERROR_NAMES: ReadonlySet<string> = new Set([
  'AbortError', 'ConstraintError', 'DataCloneError', 'DataError', 'InvalidStateError', 'NotFoundError',
  'QuotaExceededError', 'ReadOnlyError', 'SecurityError', 'TransactionInactiveError', 'UnknownError', 'VersionError', 'TimeoutError'
])
const STANDARD_EXPORT_ERROR_NAMES: ReadonlySet<string> = new Set([
  ...STANDARD_STORAGE_ERROR_NAMES, 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'DOMException'
])

export function classifyBookmarkTagErrorReason(
  error: unknown,
  options?: { allowGenericErrorNames?: boolean; fallback?: string }
): string {
  const fallback = options?.fallback ?? 'storage-read-error'
  if (!error || typeof error !== 'object') {
    return fallback
  }
  const rawCode = typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code.trim()
    : ''
  if (rawCode) {
    return TAG_REPOSITORY_ERROR_CODES.has(rawCode) ? rawCode : fallback
  }
  const rawName = typeof (error as { name?: unknown }).name === 'string'
    ? (error as { name: string }).name.trim()
    : ''
  const allowedNames = options?.allowGenericErrorNames
    ? STANDARD_EXPORT_ERROR_NAMES
    : STANDARD_STORAGE_ERROR_NAMES
  return allowedNames.has(rawName) ? rawName : fallback
}
