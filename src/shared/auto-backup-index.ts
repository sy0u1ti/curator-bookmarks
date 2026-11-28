import { AUTO_BACKUP_RETENTION_LIMIT, STORAGE_KEYS } from './constants.js'
import { getLocalStorage, setLocalStorage, withLocalStorageTransaction, type LocalStorageTransaction } from './storage.js'

export const AUTO_BACKUP_STAGED_CAPACITY = 16
const STAGE_LEASE_LOCK_PREFIX = 'curator:auto-backup-stage:'
const STAGED_CAPACITY_ERROR = '当前进行中的自动备份暂存已达上限，请等待已有操作完成后重试。'

export type DangerousOperationKind =
  | 'batch-delete' | 'batch-move' | 'duplicate-cleanup' | 'availability-cleanup'
  | 'folder-cleanup-delete' | 'folder-cleanup-merge' | 'folder-cleanup-move'
  | 'redirect-url-update' | 'batch-tag-update' | 'tag-import' | 'external-import'
  | 'restore' | 'sync-download'

export type AutoBackupStagePhase = 'staged' | 'writing'

export interface AutoBackupMutationBaseline {
  tagUpdatedAt: number
  tagCount: number
  tagFingerprint: string
  bookmarkUrlCount: number
}

export interface AutoBackupBeforeDangerousOperationOptions {
  kind: DangerousOperationKind
  source: 'options' | 'popup' | 'newtab' | 'service-worker'
  reason: string
  targetBookmarkIds?: string[]
  targetFolderIds?: string[]
  estimatedChangeCount?: number
  retentionLimit?: number
  now?: number
  allowSkipOnFailure?: boolean
  promoteOnLiveMutation?: boolean
  signal?: AbortSignal
}

export interface AutoBackupHookResult {
  backupId: string
  fileName: string
  createdAt: number
  skipped: boolean
  reason?: string
  sizeBytes?: number
  baselineTagUpdatedAt?: number
  baselineTagFingerprint?: string
}

export interface AutoBackupIndexEntry extends AutoBackupHookResult {
  kind: DangerousOperationKind
  source: AutoBackupBeforeDangerousOperationOptions['source']
  operationReason: string
  staged?: boolean
  stagePhase?: AutoBackupStagePhase
  retentionLimit?: number
  promoteOnLiveMutation?: boolean
  mutationBaseline?: AutoBackupMutationBaseline
  settlement?: 'discard'
  committedSeq?: number
}

export interface AutoBackupSettlementIntent {
  action: 'commit' | 'discard'
  retentionLimit: number
}

export type AutoBackupSettlementLedger = Record<string, AutoBackupSettlementIntent>

export interface StagedAutoBackupHandle {
  result: AutoBackupHookResult
  markWriteStarted: () => Promise<void>
  commit: () => Promise<void>
  discard: () => Promise<void>
}

export interface AutoBackupPayloadRecord {
  backupId: string
  createdAt: number
  fileName: string
  kind: DangerousOperationKind
  source: AutoBackupBeforeDangerousOperationOptions['source']
  operationReason: string
  targetBookmarkIds: string[]
  targetFolderIds: string[]
  estimatedChangeCount: number
  payload: unknown
}

export interface AutoBackupStoreAdapter {
  createPayload: (createdAt: number) => Promise<{
    payload: unknown
    sizeBytes: number
    baseline?: AutoBackupMutationBaseline
  }>
  putPayload: (record: AutoBackupPayloadRecord) => Promise<void>
  deletePayload: (backupId: string) => Promise<void>
  readSettlementLedger?: () => Promise<AutoBackupSettlementLedger>
  updateSettlementLedger?: (
    updater: (current: AutoBackupSettlementLedger) => AutoBackupSettlementLedger
  ) => Promise<void>
  hasPostStageMutation?: (entry: AutoBackupIndexEntry) => Promise<boolean>
  isStageLeaseHeld?: (backupId: string) => Promise<boolean>
}

export interface ReconcileAutoBackupOptions {
  strict?: boolean
}

interface StageLeaseController {
  bindHandle: (handle: StagedAutoBackupHandle) => void
  release: () => void
}

interface NodeStageLeaseRecord {
  ref: WeakRef<StagedAutoBackupHandle> | null
  released: boolean
}

const fallbackSettlementLedger = new Map<string, AutoBackupSettlementIntent>()
const activeNodeStageLeases = new Map<string, NodeStageLeaseRecord>()
const activeBrowserLeaseReleases = new Map<string, () => void>()
const stageLeaseRegistry = typeof FinalizationRegistry === 'function'
  ? new FinalizationRegistry<() => void>((release) => {
    try { release() } catch { /* Finalizer cleanup must never throw. */ }
  })
  : null

let reconcileQueue: Promise<void> = Promise.resolve()

export function __resetAutoBackupSettlementFallbackForTest(): void {
  fallbackSettlementLedger.clear()
  activeNodeStageLeases.clear()
  for (const release of [...activeBrowserLeaseReleases.values()]) release()
  activeBrowserLeaseReleases.clear()
}

function useBrowserWebLockLease(): boolean {
  return typeof document !== 'undefined' && Boolean(globalThis.navigator?.locks)
}

async function acquireStageLease(backupId: string, signal?: AbortSignal): Promise<StageLeaseController> {
  if (signal?.aborted) throw new Error('自动备份已取消。')
  let released = false
  let boundHandle: WeakRef<StagedAutoBackupHandle> | null = null

  if (useBrowserWebLockLease()) {
    const lockName = `${STAGE_LEASE_LOCK_PREFIX}${backupId}`
    let resolveHold: (() => void) | null = null
    let resolveAcquired: (() => void) | null = null
    let rejectAcquired: ((error: unknown) => void) | null = null
    const acquired = new Promise<void>((resolve, reject) => {
      resolveAcquired = resolve
      rejectAcquired = reject
    })
    const release = () => {
      if (released) return
      released = true
      activeBrowserLeaseReleases.delete(backupId)
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('pagehide', release)
        window.removeEventListener('unload', release)
      }
      signal?.removeEventListener('abort', release)
      const handle = boundHandle?.deref()
      if (handle && stageLeaseRegistry) stageLeaseRegistry.unregister(handle)
      boundHandle = null
      resolveHold?.()
      resolveHold = null
    }
    activeBrowserLeaseReleases.set(backupId, release)
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', release, { once: true })
      window.addEventListener('unload', release, { once: true })
    }
    signal?.addEventListener('abort', release, { once: true })

    void globalThis.navigator.locks.request(
      lockName,
      { mode: 'exclusive' },
      () => new Promise<void>((resolve) => {
        if (released) {
          resolveAcquired?.()
          resolve()
          return
        }
        resolveHold = resolve
        resolveAcquired?.()
      })
    ).catch((lockError) => { rejectAcquired?.(lockError) })

    try {
      await acquired
    } catch (lockError) {
      release()
      throw lockError
    }
    return {
      bindHandle(handle) {
        if (released) return
        boundHandle = typeof WeakRef === 'function' ? new WeakRef(handle) : null
        stageLeaseRegistry?.register(handle, release, handle)
      },
      release
    }
  }

  const record: NodeStageLeaseRecord = { ref: null, released: false }
  activeNodeStageLeases.set(backupId, record)
  const release = () => {
    if (released) return
    released = true
    record.released = true
    if (activeNodeStageLeases.get(backupId) === record) activeNodeStageLeases.delete(backupId)
    signal?.removeEventListener('abort', release)
    const handle = boundHandle?.deref()
    if (handle && stageLeaseRegistry) stageLeaseRegistry.unregister(handle)
    boundHandle = null
  }
  signal?.addEventListener('abort', release, { once: true })
  return {
    bindHandle(handle) {
      if (released) return
      const ref = typeof WeakRef === 'function' ? new WeakRef(handle) : null
      boundHandle = ref
      record.ref = ref
      stageLeaseRegistry?.register(handle, release, handle)
    },
    release
  }
}

async function isStageLeaseHeld(backupId: string, adapter: AutoBackupStoreAdapter): Promise<boolean> {
  if (adapter.isStageLeaseHeld) return Boolean(await adapter.isStageLeaseHeld(backupId))
  if (useBrowserWebLockLease()) {
    return globalThis.navigator.locks.request(
      `${STAGE_LEASE_LOCK_PREFIX}${backupId}`,
      { mode: 'exclusive', ifAvailable: true },
      (lock) => lock === null
    )
  }
  const record = activeNodeStageLeases.get(backupId)
  if (!record || record.released || (record.ref && !record.ref.deref())) {
    activeNodeStageLeases.delete(backupId)
    return false
  }
  return true
}

interface BaselineTagIndexLike {
  updatedAt?: number
  records?: Record<string, { updatedAt?: number; manualTags?: unknown; aiTags?: unknown; notes?: unknown } | undefined>
}

interface BaselineBookmarkNodeLike {
  url?: string
  children?: readonly BaselineBookmarkNodeLike[]
}

export function computeAutoBackupTagFingerprint(index: BaselineTagIndexLike | null | undefined): string {
  const records = index?.records || {}
  const keys = Object.keys(records).sort()
  let hash = 2166136261
  const mix = (value: string) => {
    for (let i = 0; i < value.length; i += 1) {
      hash ^= value.charCodeAt(i)
      hash = Math.imul(hash, 16777619)
    }
  }
  for (const key of keys) {
    const rec = records[key]
    if (!rec) continue
    mix(key); mix(' '); mix(String(rec.updatedAt || 0)); mix(' ')
    mix(Array.isArray(rec.manualTags) ? rec.manualTags.join('') : ''); mix(' ')
    mix(Array.isArray(rec.aiTags) ? rec.aiTags.join('') : ''); mix(' ')
    mix(String(rec.notes || '')); mix(' ')
  }
  return `${keys.length}:${(hash >>> 0).toString(16)}`
}

export function countAutoBackupBookmarkUrls(nodes: readonly BaselineBookmarkNodeLike[] | undefined): number {
  let count = 0
  for (const node of nodes || []) {
    if (typeof node.url === 'string' && node.url.trim()) count += 1
    else if (node.children?.length) count += countAutoBackupBookmarkUrls(node.children)
  }
  return count
}

export function buildAutoBackupMutationBaseline(
  tagIndex: BaselineTagIndexLike | null | undefined,
  tree: readonly BaselineBookmarkNodeLike[] | undefined
): AutoBackupMutationBaseline {
  return {
    tagUpdatedAt: Number(tagIndex?.updatedAt) || 0,
    tagCount: Object.keys(tagIndex?.records || {}).length,
    tagFingerprint: computeAutoBackupTagFingerprint(tagIndex),
    bookmarkUrlCount: countAutoBackupBookmarkUrls(tree)
  }
}

export function getBackupFileName(now = Date.now()): string {
  return `curator-backup-${new Date(now).toISOString().slice(0, 10)}.json`
}

function getCommittedSeq(entry: AutoBackupIndexEntry): number {
  return typeof entry.committedSeq === 'number' && Number.isSafeInteger(entry.committedSeq) && entry.committedSeq > 0
    ? entry.committedSeq
    : 0
}

export function compareCommittedAutoBackupEntries(left: AutoBackupIndexEntry, right: AutoBackupIndexEntry): number {
  const leftSeq = getCommittedSeq(left)
  const rightSeq = getCommittedSeq(right)
  if (leftSeq > 0 && rightSeq > 0) return rightSeq - leftSeq
  if (leftSeq > 0) return -1
  if (rightSeq > 0) return 1
  return Number(right.createdAt) - Number(left.createdAt)
}

function normalizeRetentionLimit(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.max(1, Math.floor(raw)) : AUTO_BACKUP_RETENTION_LIMIT
}

function normalizeSettlementIntent(raw: unknown): AutoBackupSettlementIntent | null {
  if (!raw || typeof raw !== 'object') return null
  const candidate = raw as Partial<AutoBackupSettlementIntent>
  if (candidate.action !== 'commit' && candidate.action !== 'discard') return null
  return { action: candidate.action, retentionLimit: normalizeRetentionLimit(candidate.retentionLimit) }
}

export function normalizeAutoBackupSettlementLedger(raw: unknown): AutoBackupSettlementLedger {
  if (!raw || typeof raw !== 'object') return {}
  const normalized: AutoBackupSettlementLedger = {}
  for (const [backupId, rawIntent] of Object.entries(raw as Record<string, unknown>)) {
    if (!backupId || typeof backupId !== 'string') continue
    const intent = normalizeSettlementIntent(rawIntent)
    if (intent) normalized[backupId] = intent
  }
  return normalized
}

function stripStagedMeta(entry: AutoBackupIndexEntry) {
  const {
    staged: _staged,
    stagePhase: _stagePhase,
    retentionLimit: _retentionLimit,
    promoteOnLiveMutation: _promoteOnLiveMutation,
    mutationBaseline: _mutationBaseline,
    settlement: _settlement,
    ...rest
  } = entry
  return rest
}

function toCommittedEntry(entry: AutoBackupIndexEntry, committedSeq: number): AutoBackupIndexEntry {
  return { ...stripStagedMeta(entry), committedSeq }
}

function toDiscardingEntry(entry: AutoBackupIndexEntry): AutoBackupIndexEntry {
  const { committedSeq: _committedSeq, ...rest } = stripStagedMeta(entry)
  return { ...rest, staged: true, settlement: 'discard' }
}

function partitionAutoBackupIndex(raw: unknown): {
  committed: AutoBackupIndexEntry[]
  activeStaged: AutoBackupIndexEntry[]
  discarding: AutoBackupIndexEntry[]
} {
  const entries = Array.isArray(raw) ? raw : []
  const committed: AutoBackupIndexEntry[] = []
  const activeStaged: AutoBackupIndexEntry[] = []
  const discarding: AutoBackupIndexEntry[] = []
  const seen = new Set<string>()
  for (const item of entries) {
    if (!item || typeof item !== 'object') continue
    const candidate = item as AutoBackupIndexEntry
    if (typeof candidate.backupId !== 'string' || !candidate.backupId.trim() || seen.has(candidate.backupId)) continue
    seen.add(candidate.backupId)
    if (candidate.settlement === 'discard') {
      discarding.push(toDiscardingEntry(candidate))
    } else if (candidate.staged === true) {
      activeStaged.push({ ...candidate, staged: true, stagePhase: candidate.stagePhase === 'writing' ? 'writing' : 'staged' })
    } else {
      committed.push(candidate)
    }
  }
  return { committed, activeStaged, discarding }
}

async function recordSettlementIntent(
  adapter: AutoBackupStoreAdapter,
  backupId: string,
  intent: AutoBackupSettlementIntent
): Promise<void> {
  if (adapter.updateSettlementLedger) {
    try {
      await adapter.updateSettlementLedger((current) => ({ ...current, [backupId]: intent }))
      fallbackSettlementLedger.delete(backupId)
      return
    } catch (ledgerError) {
      console.warn('[Curator] 写入自动恢复点结算账本失败，暂用内存兜底', ledgerError)
    }
  }
  fallbackSettlementLedger.set(backupId, intent)
}

async function clearSettlementIntent(
  adapter: AutoBackupStoreAdapter,
  backupId: string,
  options: { throwOnError?: boolean } = {}
): Promise<void> {
  fallbackSettlementLedger.delete(backupId)
  if (!adapter.updateSettlementLedger) return
  try {
    await adapter.updateSettlementLedger((current) => {
      if (!Object.prototype.hasOwnProperty.call(current, backupId)) return current
      const next = { ...current }
      delete next[backupId]
      return next
    })
  } catch (ledgerError) {
    console.warn('[Curator] 清理自动恢复点结算账本失败', ledgerError)
    if (options.throwOnError) throw ledgerError
  }
}

async function cleanupOrphanPayload(
  adapter: AutoBackupStoreAdapter,
  backupId: string,
  retentionLimit: number
): Promise<void> {
  try {
    await adapter.deletePayload(backupId)
  } catch (cleanupError) {
    console.warn('[Curator] 清理孤立自动备份载荷失败', cleanupError)
    await recordSettlementIntent(adapter, backupId, { action: 'discard', retentionLimit })
  }
}

async function loadCombinedSettlementLedger(adapter: AutoBackupStoreAdapter): Promise<{
  ledger: AutoBackupSettlementLedger
  persistedIds: Set<string>
  readError: unknown
}> {
  const combined: AutoBackupSettlementLedger = {}
  const persistedIds = new Set<string>()
  let readError: unknown = null
  if (adapter.readSettlementLedger) {
    try {
      const persisted = normalizeAutoBackupSettlementLedger(await adapter.readSettlementLedger())
      for (const [backupId, intent] of Object.entries(persisted)) {
        combined[backupId] = intent
        persistedIds.add(backupId)
      }
    } catch (error) {
      readError = error
    }
  }
  for (const [backupId, intent] of fallbackSettlementLedger.entries()) {
    combined[backupId] = intent
  }
  return { ledger: combined, persistedIds, readError }
}

function countPendingActiveStaged(activeStaged: readonly AutoBackupIndexEntry[], settledIds: ReadonlySet<string>): number {
  let count = 0
  for (const item of activeStaged) {
    if (!settledIds.has(item.backupId)) count += 1
  }
  return count
}

async function readSettledIntentIdsBestEffort(adapter: AutoBackupStoreAdapter): Promise<Set<string>> {
  const ids = new Set<string>(fallbackSettlementLedger.keys())
  if (adapter.readSettlementLedger) {
    try {
      const persisted = normalizeAutoBackupSettlementLedger(await adapter.readSettlementLedger())
      for (const id of Object.keys(persisted)) ids.add(id)
    } catch (readError) {
      console.warn('[Curator] 读取自动恢复点结算账本失败', readError)
    }
  }
  return ids
}

async function addStagedAutoBackupIndexEntry(entry: AutoBackupIndexEntry, settledIds: ReadonlySet<string>): Promise<void> {
  await withLocalStorageTransaction(async (transaction) => {
    const stored = await getLocalStorage([STORAGE_KEYS.autoBackupIndex])
    const { committed, activeStaged, discarding } = partitionAutoBackupIndex(stored[STORAGE_KEYS.autoBackupIndex])
    const filteredActive = activeStaged.filter((item) => item.backupId !== entry.backupId)
    if (countPendingActiveStaged(filteredActive, settledIds) >= AUTO_BACKUP_STAGED_CAPACITY) {
      throw new Error(STAGED_CAPACITY_ERROR)
    }
    const nextCommitted = committed.filter((item) => item.backupId !== entry.backupId)
    const nextDiscarding = discarding.filter((item) => item.backupId !== entry.backupId)
    const nextActiveStaged: AutoBackupIndexEntry[] = [{ ...entry, staged: true, stagePhase: 'staged' }, ...filteredActive]
    await setLocalStorage({ [STORAGE_KEYS.autoBackupIndex]: [...nextCommitted, ...nextActiveStaged, ...nextDiscarding] }, { transaction })
  })
}

async function markAutoBackupIndexEntryWriting(backupId: string): Promise<'writing' | 'committed'> {
  return withLocalStorageTransaction(async (transaction) => {
    const stored = await getLocalStorage([STORAGE_KEYS.autoBackupIndex])
    const { committed, activeStaged, discarding } = partitionAutoBackupIndex(stored[STORAGE_KEYS.autoBackupIndex])
    if (committed.some((item) => item.backupId === backupId)) return 'committed'
    const index = activeStaged.findIndex((item) => item.backupId === backupId)
    if (index === -1) throw new Error('自动恢复点暂存记录已失效，无法开始写入。')
    if (activeStaged[index].stagePhase === 'writing') return 'writing'
    const nextActiveStaged = activeStaged.map((item, idx) =>
      idx === index ? { ...item, staged: true, stagePhase: 'writing' as const } : item
    )
    await setLocalStorage({ [STORAGE_KEYS.autoBackupIndex]: [...committed, ...nextActiveStaged, ...discarding] }, { transaction })
    return 'writing'
  })
}

function splitCommittedRetention(
  allCommitted: AutoBackupIndexEntry[],
  retentionLimit: number,
  remainingDiscarding: AutoBackupIndexEntry[]
) {
  const keptCommitted = allCommitted.slice(0, retentionLimit)
  const prunedCommitted = allCommitted.slice(retentionLimit)
  return {
    keptCommitted,
    nextDiscarding: [...remainingDiscarding, ...prunedCommitted.map(toDiscardingEntry)],
    prunedIds: prunedCommitted.map((item) => item.backupId)
  }
}

async function promoteStagedAutoBackupIndexEntry(backupId: string, retentionLimit: number): Promise<string[]> {
  return withLocalStorageTransaction(async (transaction) => {
    const stored = await getLocalStorage([STORAGE_KEYS.autoBackupIndex])
    const { committed, activeStaged, discarding } = partitionAutoBackupIndex(stored[STORAGE_KEYS.autoBackupIndex])
    const remainingActiveStaged = activeStaged.filter((item) => item.backupId !== backupId)
    const remainingDiscarding = discarding.filter((item) => item.backupId !== backupId)
    const existingCommitted = committed.find((item) => item.backupId === backupId)
    let allCommitted: AutoBackupIndexEntry[]
    if (existingCommitted) {
      allCommitted = [...committed].sort(compareCommittedAutoBackupEntries)
    } else {
      const stagedEntry = activeStaged.find((item) => item.backupId === backupId)
      if (!stagedEntry) throw new Error('自动恢复点暂存记录已失效，无法确认恢复点。')
      const maxSeq = committed.reduce((max, item) => Math.max(max, getCommittedSeq(item)), 0)
      allCommitted = [toCommittedEntry(stagedEntry, maxSeq + 1), ...committed].sort(compareCommittedAutoBackupEntries)
    }
    const { keptCommitted, nextDiscarding, prunedIds } = splitCommittedRetention(allCommitted, retentionLimit, remainingDiscarding)
    await setLocalStorage({ [STORAGE_KEYS.autoBackupIndex]: [...keptCommitted, ...remainingActiveStaged, ...nextDiscarding] }, { transaction })
    return prunedIds
  })
}

async function markAutoBackupIndexEntryDiscarding(backupId: string): Promise<'marked' | 'missing'> {
  return withLocalStorageTransaction(async (transaction) => {
    const stored = await getLocalStorage([STORAGE_KEYS.autoBackupIndex])
    const { committed, activeStaged, discarding } = partitionAutoBackupIndex(stored[STORAGE_KEYS.autoBackupIndex])
    if (committed.some((item) => item.backupId === backupId)) throw new Error('自动恢复点已提交，无法撤回。')
    if (discarding.some((item) => item.backupId === backupId)) return 'marked'
    const stagedEntry = activeStaged.find((item) => item.backupId === backupId)
    if (!stagedEntry) return 'missing'
    const nextActiveStaged = activeStaged.filter((item) => item.backupId !== backupId)
    const nextDiscarding = [...discarding, toDiscardingEntry(stagedEntry)]
    await setLocalStorage({ [STORAGE_KEYS.autoBackupIndex]: [...committed, ...nextActiveStaged, ...nextDiscarding] }, { transaction })
    return 'marked'
  })
}

async function removeAutoBackupIndexEntryById(backupId: string, transaction?: LocalStorageTransaction): Promise<boolean> {
  if (!transaction) return withLocalStorageTransaction(active => removeAutoBackupIndexEntryById(backupId, active))
  const stored = await getLocalStorage([STORAGE_KEYS.autoBackupIndex])
  const entries = Array.isArray(stored[STORAGE_KEYS.autoBackupIndex]) ? stored[STORAGE_KEYS.autoBackupIndex] as AutoBackupIndexEntry[] : []
  const nextEntries = entries.filter((item) => !(item && typeof item === 'object' && item.backupId === backupId))
  if (nextEntries.length === entries.length) return false
  await setLocalStorage({ [STORAGE_KEYS.autoBackupIndex]: nextEntries }, { transaction })
  return true
}

async function appendCommittedAutoBackupIndexEntry(entry: AutoBackupIndexEntry, retentionLimit: number, transaction?: LocalStorageTransaction): Promise<string[]> {
  if (!transaction) return withLocalStorageTransaction(active => appendCommittedAutoBackupIndexEntry(entry, retentionLimit, active))
  const stored = await getLocalStorage([STORAGE_KEYS.autoBackupIndex])
  const { committed, activeStaged, discarding } = partitionAutoBackupIndex(stored[STORAGE_KEYS.autoBackupIndex])
  const filteredCommitted = committed.filter((item) => item.backupId !== entry.backupId)
  const filteredActiveStaged = activeStaged.filter((item) => item.backupId !== entry.backupId)
  const filteredDiscarding = discarding.filter((item) => item.backupId !== entry.backupId)
  const maxSeq = filteredCommitted.reduce((max, item) => Math.max(max, getCommittedSeq(item)), 0)
  const allCommitted = [toCommittedEntry(entry, maxSeq + 1), ...filteredCommitted].sort(compareCommittedAutoBackupEntries)
  const { keptCommitted, nextDiscarding, prunedIds } = splitCommittedRetention(allCommitted, retentionLimit, filteredDiscarding)
  await setLocalStorage({ [STORAGE_KEYS.autoBackupIndex]: [...keptCommitted, ...filteredActiveStaged, ...nextDiscarding] }, { transaction })
  return prunedIds
}

async function finalizeDiscardingBackupIds(
  backupIds: Iterable<string>,
  adapter: AutoBackupStoreAdapter,
  options: { clearLedgerIds?: ReadonlySet<string>; throwOnLedgerError?: boolean; transaction?: LocalStorageTransaction } = {}
): Promise<unknown> {
  let firstError: unknown = null
  for (const backupId of backupIds) {
    if (!backupId) continue
    try {
      await adapter.deletePayload(backupId)
      await removeAutoBackupIndexEntryById(backupId, options.transaction)
      if (options.clearLedgerIds?.has(backupId) || fallbackSettlementLedger.has(backupId)) {
        await clearSettlementIntent(adapter, backupId, { throwOnError: Boolean(options.throwOnLedgerError) })
      }
    } catch (error) {
      if (!firstError) firstError = error
    }
  }
  return firstError
}

async function buildAndPutAutoBackupPayload(
  options: AutoBackupBeforeDangerousOperationOptions,
  createdAt: number,
  retentionLimit: number,
  adapter: AutoBackupStoreAdapter
): Promise<{ result: AutoBackupHookResult; entry: AutoBackupIndexEntry }> {
  const { payload, sizeBytes, baseline } = await adapter.createPayload(createdAt)
  const backupId = `auto-${createdAt}-${Math.random().toString(36).slice(2, 8)}`
  const fileName = getBackupFileName(createdAt)
  await adapter.putPayload({
    backupId,
    createdAt,
    fileName,
    kind: options.kind,
    source: options.source,
    operationReason: options.reason,
    targetBookmarkIds: options.targetBookmarkIds || [],
    targetFolderIds: options.targetFolderIds || [],
    estimatedChangeCount: options.estimatedChangeCount || 0,
    payload
  })
  return {
    result: {
      backupId,
      fileName,
      createdAt,
      skipped: false,
      sizeBytes,
      ...(baseline ? { baselineTagUpdatedAt: baseline.tagUpdatedAt, baselineTagFingerprint: baseline.tagFingerprint } : {})
    },
    entry: {
      backupId,
      fileName,
      createdAt,
      skipped: false,
      sizeBytes,
      kind: options.kind,
      source: options.source,
      operationReason: options.reason,
      retentionLimit,
      ...(options.promoteOnLiveMutation === false ? { promoteOnLiveMutation: false } : {}),
      ...(baseline ? { mutationBaseline: baseline } : {})
    }
  }
}

function formatCommittedAutoBackupEntries(entries: unknown): AutoBackupIndexEntry[] {
  if (!Array.isArray(entries)) return []
  const seen = new Set<string>()
  return entries.filter((entry): entry is AutoBackupIndexEntry => {
    if (
      !entry || typeof entry !== 'object' || entry.staged === true || entry.settlement === 'discard' ||
      !/^auto-\d+-[a-z0-9]+$/i.test(String(entry.backupId || '')) ||
      !Number.isFinite(entry.createdAt) || !Number.isFinite(new Date(entry.createdAt).getTime()) ||
      entry.skipped || seen.has(entry.backupId)
    ) {
      return false
    }
    seen.add(entry.backupId)
    return true
  }).map((entry) => ({
    ...stripStagedMeta(entry),
    operationReason: typeof entry.operationReason === 'string' ? entry.operationReason.slice(0, 500) : '自动恢复点',
    fileName: getBackupFileName(entry.createdAt),
    sizeBytes: typeof entry.sizeBytes === 'number' && Number.isFinite(entry.sizeBytes) ? Math.max(0, entry.sizeBytes) : 0
  })).sort(compareCommittedAutoBackupEntries)
}

export async function listAutoBackupPoints(): Promise<AutoBackupIndexEntry[]> {
  const stored = await getLocalStorage([STORAGE_KEYS.autoBackupIndex])
  return formatCommittedAutoBackupEntries(stored[STORAGE_KEYS.autoBackupIndex])
}

async function runReconcileAutoBackupSettlementsInternal(
  adapter: AutoBackupStoreAdapter,
  options: ReconcileAutoBackupOptions
): Promise<void> {
  const stored = await getLocalStorage([STORAGE_KEYS.autoBackupIndex])
  const rawEntries = Array.isArray(stored[STORAGE_KEYS.autoBackupIndex]) ? stored[STORAGE_KEYS.autoBackupIndex] as AutoBackupIndexEntry[] : []
  const hasPendingIndexWork = rawEntries.some(
    (entry) => Boolean(entry && typeof entry === 'object' && (entry.staged === true || entry.settlement === 'discard'))
  )

  const { ledger, persistedIds, readError } = await loadCombinedSettlementLedger(adapter)
  let firstError: unknown = readError
  if (!hasPendingIndexWork && Object.keys(ledger).length === 0) {
    if (firstError) {
      if (options.strict) throw firstError
      console.warn('[Curator] 读取自动恢复点结算账本失败', firstError)
    }
    return
  }

  for (const [backupId, intent] of Object.entries(ledger)) {
    if (intent.action !== 'commit') continue
    try {
      const latestStored = await getLocalStorage([STORAGE_KEYS.autoBackupIndex])
      const { activeStaged } = partitionAutoBackupIndex(latestStored[STORAGE_KEYS.autoBackupIndex])
      if (activeStaged.some((item) => item.backupId === backupId)) {
        await promoteStagedAutoBackupIndexEntry(backupId, intent.retentionLimit)
      }
      fallbackSettlementLedger.delete(backupId)
      if (persistedIds.has(backupId)) {
        await clearSettlementIntent(adapter, backupId, { throwOnError: true })
      }
    } catch (error) {
      if (!firstError) firstError = error
    }
  }

  const failedDiscardIds = new Set<string>()
  try {
    const latestStored = await getLocalStorage([STORAGE_KEYS.autoBackupIndex])
    const { committed, discarding } = partitionAutoBackupIndex(latestStored[STORAGE_KEYS.autoBackupIndex])
    const committedIds = new Set(committed.map((item) => item.backupId))
    const discardIds = new Set<string>(discarding.map((item) => item.backupId))
    for (const [backupId, intent] of Object.entries(ledger)) {
      if (intent.action !== 'discard') continue
      if (committedIds.has(backupId)) {
        fallbackSettlementLedger.delete(backupId)
        if (persistedIds.has(backupId)) await clearSettlementIntent(adapter, backupId, { throwOnError: true })
        continue
      }
      discardIds.add(backupId)
    }
    for (const backupId of discardIds) {
      const err = await finalizeDiscardingBackupIds([backupId], adapter, { clearLedgerIds: persistedIds, throwOnLedgerError: true })
      if (err) {
        failedDiscardIds.add(backupId)
        if (!firstError) firstError = err
      }
    }
  } catch (error) {
    if (!firstError) firstError = error
  }

  const step3DiscardIds = new Set<string>()
  try {
    const latestStored = await getLocalStorage([STORAGE_KEYS.autoBackupIndex])
    const { activeStaged } = partitionAutoBackupIndex(latestStored[STORAGE_KEYS.autoBackupIndex])
    const unresolvedLedgerIds = new Set<string>([...Object.keys(ledger), ...fallbackSettlementLedger.keys()])
    for (const entry of activeStaged) {
      if (unresolvedLedgerIds.has(entry.backupId)) continue
      try {
        const leaseHeld = await isStageLeaseHeld(entry.backupId, adapter)
        if (entry.stagePhase === 'writing') {
          let shouldPromote = !leaseHeld
          if (!shouldPromote && entry.promoteOnLiveMutation !== false && adapter.hasPostStageMutation) {
            shouldPromote = await adapter.hasPostStageMutation(entry)
          }
          if (shouldPromote) {
            const prunedIds = await promoteStagedAutoBackupIndexEntry(entry.backupId, normalizeRetentionLimit(entry.retentionLimit))
            for (const prunedId of prunedIds) if (prunedId) step3DiscardIds.add(prunedId)
          }
        } else if (!leaseHeld) {
          const marked = await markAutoBackupIndexEntryDiscarding(entry.backupId)
          if (marked === 'marked') step3DiscardIds.add(entry.backupId)
        }
      } catch (entryError) {
        if (!firstError) firstError = entryError
      }
    }
  } catch (error) {
    if (!firstError) firstError = error
  }

  if (step3DiscardIds.size > 0) {
    const toFinalize = [...step3DiscardIds].filter((id) => !failedDiscardIds.has(id))
    const step4Error = await finalizeDiscardingBackupIds(toFinalize, adapter, { clearLedgerIds: persistedIds, throwOnLedgerError: true })
    if (step4Error && !firstError) firstError = step4Error
  }

  if (firstError) {
    if (options.strict) throw firstError
    console.warn('[Curator] 自动恢复点结算续办未完成', firstError)
  }
}

export function reconcileAutoBackupSettlementsWithStore(
  adapter: AutoBackupStoreAdapter,
  options: ReconcileAutoBackupOptions = {}
): Promise<void> {
  const next = reconcileQueue.then(
    () => runReconcileAutoBackupSettlementsInternal(adapter, options),
    () => runReconcileAutoBackupSettlementsInternal(adapter, options)
  )
  reconcileQueue = next.catch(() => {})
  return next
}

export async function listAutoBackupPointsWithStore(adapter: AutoBackupStoreAdapter): Promise<AutoBackupIndexEntry[]> {
  await reconcileAutoBackupSettlementsWithStore(adapter, { strict: false })
  const refreshed = await getLocalStorage([STORAGE_KEYS.autoBackupIndex])
  return formatCommittedAutoBackupEntries(refreshed[STORAGE_KEYS.autoBackupIndex])
}

export async function stageAutoBackupWithStore(
  options: AutoBackupBeforeDangerousOperationOptions,
  adapter: AutoBackupStoreAdapter
): Promise<StagedAutoBackupHandle> {
  const createdAt = options.now ?? Date.now()
  const retentionLimit = normalizeRetentionLimit(options.retentionLimit)

  try {
    await reconcileAutoBackupSettlementsWithStore(adapter, { strict: false })
    const preCheck = await getLocalStorage([STORAGE_KEYS.autoBackupIndex])
    const { activeStaged } = partitionAutoBackupIndex(preCheck[STORAGE_KEYS.autoBackupIndex])
    const settledIds = activeStaged.length > 0 ? await readSettledIntentIdsBestEffort(adapter) : new Set<string>()
    if (countPendingActiveStaged(activeStaged, settledIds) >= AUTO_BACKUP_STAGED_CAPACITY) {
      throw new Error(STAGED_CAPACITY_ERROR)
    }

    const { result, entry } = await buildAndPutAutoBackupPayload(options, createdAt, retentionLimit, adapter)
    let lease: StageLeaseController
    try {
      lease = await acquireStageLease(result.backupId, options.signal)
    } catch (leaseError) {
      await cleanupOrphanPayload(adapter, result.backupId, retentionLimit)
      throw leaseError
    }
    try {
      await addStagedAutoBackupIndexEntry(entry, settledIds)
    } catch (indexError) {
      lease.release()
      await cleanupOrphanPayload(adapter, result.backupId, retentionLimit)
      throw indexError
    }

    let state: 'staged' | 'committed' | 'discarded' = 'staged'
    let writeStarted = false
    let commitStarted = false
    let discardStarted = false
    let indexPromoted = false
    let markedDiscard = false
    let payloadDeleted = false
    let intentRecorded = false
    const pendingPruneIds = new Set<string>()
    let opQueue = Promise.resolve()
    const enqueue = (task: () => Promise<void>): Promise<void> => {
      const next = opQueue.then(task, task)
      opQueue = next.catch(() => {})
      return next
    }

    const handle: StagedAutoBackupHandle = {
      result,
      markWriteStarted() {
        return enqueue(async () => {
          if (state === 'committed' || indexPromoted) return
          if (state === 'discarded' || discardStarted) throw new Error('自动恢复点已撤回，无法开始写入。')
          if (writeStarted) return
          const outcome = await markAutoBackupIndexEntryWriting(result.backupId)
          if (outcome === 'committed') {
            indexPromoted = true
            state = 'committed'
            lease.release()
            return
          }
          writeStarted = true
        })
      },
      commit() {
        return enqueue(async () => {
          if (state === 'committed') return
          if (state === 'discarded' || discardStarted) throw new Error('自动恢复点已撤回，无法提交。')
          commitStarted = true
          if (!indexPromoted) {
            try {
              const prunedIds = await promoteStagedAutoBackupIndexEntry(result.backupId, retentionLimit)
              for (const prunedId of prunedIds) if (prunedId) pendingPruneIds.add(prunedId)
              indexPromoted = true
              lease.release()
              if (intentRecorded) {
                await clearSettlementIntent(adapter, result.backupId, { throwOnError: true })
                intentRecorded = false
              }
            } catch (promoteError) {
              if (!indexPromoted) {
                await recordSettlementIntent(adapter, result.backupId, { action: 'commit', retentionLimit })
                intentRecorded = true
                lease.release()
              }
              throw promoteError
            }
          } else if (intentRecorded) {
            await clearSettlementIntent(adapter, result.backupId, { throwOnError: true })
            intentRecorded = false
          }
          let firstDeleteError: unknown = null
          for (const prunedId of [...pendingPruneIds]) {
            try {
              await adapter.deletePayload(prunedId)
              await removeAutoBackupIndexEntryById(prunedId)
              pendingPruneIds.delete(prunedId)
            } catch (error) {
              if (!firstDeleteError) firstDeleteError = error
            }
          }
          if (firstDeleteError) throw firstDeleteError
          state = 'committed'
        })
      },
      discard() {
        return enqueue(async () => {
          if (state === 'discarded') return
          if (state === 'committed' || commitStarted || indexPromoted) throw new Error('自动恢复点已提交，无法撤回。')
          discardStarted = true
          if (!markedDiscard) {
            try {
              await markAutoBackupIndexEntryDiscarding(result.backupId)
              markedDiscard = true
              lease.release()
            } catch (markError) {
              await recordSettlementIntent(adapter, result.backupId, { action: 'discard', retentionLimit })
              intentRecorded = true
              lease.release()
              throw markError
            }
          }
          if (!payloadDeleted) {
            await adapter.deletePayload(result.backupId)
            payloadDeleted = true
          }
          try {
            await removeAutoBackupIndexEntryById(result.backupId)
          } catch (removeError) {
            await recordSettlementIntent(adapter, result.backupId, { action: 'discard', retentionLimit })
            intentRecorded = true
            throw removeError
          }
          if (intentRecorded) {
            await clearSettlementIntent(adapter, result.backupId, { throwOnError: true })
            intentRecorded = false
          }
          state = 'discarded'
        })
      }
    }

    lease.bindHandle(handle)
    return handle
  } catch (error) {
    const reason = error instanceof Error ? error.message : '自动备份失败'
    if (!options.allowSkipOnFailure) throw new Error(`自动备份失败，已停止执行高风险操作：${reason}`)
    return {
      result: { backupId: `failed-${createdAt}`, fileName: '', createdAt, skipped: true, reason },
      async markWriteStarted() {},
      async commit() {},
      async discard() {}
    }
  }
}

export async function createAutoBackupWithStore(
  options: AutoBackupBeforeDangerousOperationOptions,
  adapter: AutoBackupStoreAdapter,
  transaction?: LocalStorageTransaction
): Promise<AutoBackupHookResult> {
  const createdAt = options.now ?? Date.now()
  const retentionLimit = normalizeRetentionLimit(options.retentionLimit)

  try {
    if (!transaction) await reconcileAutoBackupSettlementsWithStore(adapter, { strict: false })
    const { result, entry } = await buildAndPutAutoBackupPayload(options, createdAt, retentionLimit, adapter)
    let prunedIds: string[]
    try {
      prunedIds = await appendCommittedAutoBackupIndexEntry(entry, retentionLimit, transaction)
    } catch (indexError) {
      await cleanupOrphanPayload(adapter, result.backupId, retentionLimit)
      throw indexError
    }
    if (prunedIds.length) {
      const pruneError = await finalizeDiscardingBackupIds(prunedIds, adapter, { transaction })
      if (pruneError) throw pruneError
    }
    return result
  } catch (error) {
    const reason = error instanceof Error ? error.message : '自动备份失败'
    if (!options.allowSkipOnFailure) throw new Error(`自动备份失败，已停止执行高风险操作：${reason}`)
    return { backupId: `failed-${createdAt}`, fileName: '', createdAt, skipped: true, reason }
  }
}
