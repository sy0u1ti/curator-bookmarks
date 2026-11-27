import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import {
  AUTO_BACKUP_STAGED_CAPACITY,
  __resetAutoBackupSettlementFallbackForTest,
  createAutoBackupWithStore,
  listAutoBackupPoints,
  listAutoBackupPointsWithStore,
  reconcileAutoBackupSettlementsWithStore,
  stageAutoBackupWithStore,
  type AutoBackupIndexEntry,
  type AutoBackupPayloadRecord,
  type AutoBackupSettlementLedger,
  type AutoBackupStoreAdapter
} from './auto-backup-index.js'
import { STORAGE_KEYS } from './constants.js'

let storageState: Record<string, unknown> = {}
let payloadStore = new Map<string, AutoBackupPayloadRecord>()
let beforeStorageSet: ((items: Record<string, unknown>) => void) | null = null
let beforeDeletePayload: ((backupId: string) => void) | null = null

function installMockChromeStorage() {
  storageState = {}
  payloadStore = new Map()
  beforeStorageSet = null
  beforeDeletePayload = null
  ;(globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: { lastError: undefined },
    storage: {
      local: {
        get(keys: string | string[] | null, cb: (items: Record<string, unknown>) => void) {
          const out: Record<string, unknown> = {}
          const list = Array.isArray(keys) ? keys : keys === null ? Object.keys(storageState) : [keys]
          for (const key of list) {
            if (Object.prototype.hasOwnProperty.call(storageState, key)) {
              out[key] = structuredClone(storageState[key])
            }
          }
          cb(out)
        },
        set(items: Record<string, unknown>, cb: () => void) {
          try {
            beforeStorageSet?.(items)
          } catch (error) {
            ;(globalThis as unknown as { chrome: { runtime: { lastError?: { message: string } } } }).chrome.runtime.lastError = {
              message: error instanceof Error ? error.message : String(error)
            }
            cb()
            ;(globalThis as unknown as { chrome: { runtime: { lastError?: { message: string } } } }).chrome.runtime.lastError = undefined
            return
          }
          Object.assign(storageState, structuredClone(items))
          cb()
        },
        remove(keys: string | string[], cb: () => void) {
          for (const key of Array.isArray(keys) ? keys : [keys]) {
            delete storageState[key]
          }
          cb()
        }
      }
    }
  }
}

function createAdapter(): AutoBackupStoreAdapter {
  return {
    async createPayload(createdAt: number) {
      return { payload: { createdAt }, sizeBytes: 128 }
    },
    async putPayload(record: AutoBackupPayloadRecord) {
      payloadStore.set(record.backupId, structuredClone(record))
    },
    async deletePayload(backupId: string) {
      beforeDeletePayload?.(backupId)
      payloadStore.delete(backupId)
    }
  }
}

function seedLegacyPoints(timestamps: number[]): string[] {
  const ids: string[] = []
  const indexEntries: AutoBackupIndexEntry[] = []
  timestamps.forEach((createdAt, idx) => {
    const id = `auto-${createdAt}-seed0${idx + 1}`
    ids.push(id)
    indexEntries.push({
      backupId: id,
      fileName: `seed-${idx + 1}.json`,
      createdAt,
      skipped: false,
      sizeBytes: 100,
      kind: 'external-import',
      source: 'options',
      operationReason: `seed ${idx + 1}`
    })
    payloadStore.set(id, {
      backupId: id,
      createdAt,
      fileName: `seed-${idx + 1}.json`,
      kind: 'external-import',
      source: 'options',
      operationReason: `seed ${idx + 1}`,
      targetBookmarkIds: [],
      targetFolderIds: [],
      estimatedChangeCount: 1,
      payload: { seed: idx + 1 }
    })
  })
  storageState[STORAGE_KEYS.autoBackupIndex] = indexEntries
  return ids
}

beforeEach(() => {
  __resetAutoBackupSettlementFallbackForTest()
  installMockChromeStorage()
})

test('concurrent multi-tab staging isolates staged entries and discarding both preserves all 5 committed points', async () => {
  const seedIds = seedLegacyPoints([1000, 2000, 3000, 4000, 5000])
  const adapter = createAdapter()

  const tabA = await stageAutoBackupWithStore({
    kind: 'external-import',
    source: 'options',
    reason: 'tab A',
    now: 6000
  }, adapter)
  const tabB = await stageAutoBackupWithStore({
    kind: 'external-import',
    source: 'options',
    reason: 'tab B',
    now: 7000
  }, adapter)

  // Neither staged point appears in visible list, and all 5 existing committed points remain intact
  assert.deepEqual((await listAutoBackupPoints()).map((p) => p.backupId), [...seedIds].reverse())
  assert.equal(payloadStore.size, 7)

  await tabA.discard()
  await tabB.discard()

  assert.deepEqual((await listAutoBackupPoints()).map((p) => p.backupId), [...seedIds].reverse())
  assert.deepEqual([...payloadStore.keys()].sort(), [...seedIds].sort())
  const rawStored = storageState[STORAGE_KEYS.autoBackupIndex] as AutoBackupIndexEntry[]
  assert.equal(rawStored.length, 5)
  assert.equal(rawStored.some((entry) => entry.staged === true), false)
})

test('commit and direct create retain newly committed point at index 0 even when existing points have future timestamps', async () => {
  const futureBase = Date.now() + 86_400_000
  const futureIds = seedLegacyPoints([
    futureBase + 1000,
    futureBase + 2000,
    futureBase + 3000,
    futureBase + 4000,
    futureBase + 5000
  ])
  const adapter = createAdapter()

  // Another tab holds an in-flight staged point while we commit a clock-rolled-back point
  const otherTabStaged = await stageAutoBackupWithStore({
    kind: 'external-import',
    source: 'options',
    reason: 'concurrent staged',
    now: 1000
  }, adapter)

  const currentImport = await stageAutoBackupWithStore({
    kind: 'external-import',
    source: 'options',
    reason: 'clock rollback import',
    now: 2000
  }, adapter)
  await currentImport.commit()

  const afterFirstCommit = await listAutoBackupPoints()
  assert.equal(afterFirstCommit.length, 5)
  assert.equal(afterFirstCommit[0]?.backupId, currentImport.result.backupId)
  assert.equal(afterFirstCommit[0]?.committedSeq, 1)
  assert.equal(afterFirstCommit.some((p) => p.backupId === futureIds[0]), false)
  assert.equal(payloadStore.has(futureIds[0]), false)
  assert.equal(payloadStore.has(otherTabStaged.result.backupId), true)

  // Direct create with an even earlier timestamp still ranks ahead via committedSeq = 2 and preserves otherTabStaged
  const direct = await createAutoBackupWithStore({
    kind: 'batch-delete',
    source: 'options',
    reason: 'direct earlier clock',
    now: 500
  }, adapter)
  const afterDirect = await listAutoBackupPoints()
  assert.equal(afterDirect.length, 5)
  assert.equal(afterDirect[0]?.backupId, direct.backupId)
  assert.equal(afterDirect[0]?.committedSeq, 2)
  assert.equal(afterDirect[1]?.backupId, currentImport.result.backupId)
  assert.equal(afterDirect.some((p) => p.backupId === futureIds[1]), false)
  assert.equal(payloadStore.has(otherTabStaged.result.backupId), true)

  await otherTabStaged.discard()
  assert.equal(payloadStore.has(otherTabStaged.result.backupId), false)
  assert.equal((await listAutoBackupPoints()).length, 5)
})

test('staged commit and discard remain retryable after index or payload deletion failures', async () => {
  const seedIds = seedLegacyPoints([1000, 2000, 3000, 4000, 5000])
  const adapter = createAdapter()

  // 1. Commit fails on index write, then fails on prune deletePayload, then retry finishes cleanly
  const handleCommit = await stageAutoBackupWithStore({
    kind: 'external-import',
    source: 'options',
    reason: 'retryable commit',
    now: 6000
  }, adapter)

  let failIndexOnce = true
  beforeStorageSet = () => {
    if (failIndexOnce) {
      failIndexOnce = false
      throw new Error('storage-busy')
    }
  }
  await assert.rejects(() => handleCommit.commit(), /storage-busy/)
  beforeStorageSet = null
  // Still staged because Step 1 failed
  assert.equal((await listAutoBackupPoints()).some((p) => p.backupId === handleCommit.result.backupId), false)

  let failDeleteOnce = true
  beforeDeletePayload = () => {
    if (failDeleteOnce) {
      failDeleteOnce = false
      throw new Error('idb-delete-busy')
    }
  }
  await assert.rejects(() => handleCommit.commit(), /idb-delete-busy/)
  beforeDeletePayload = null
  // Step 1 succeeded (promoted with seq=1), Step 2 left seedIds[0] pending
  const midPoints = await listAutoBackupPoints()
  assert.equal(midPoints[0]?.backupId, handleCommit.result.backupId)
  assert.equal(midPoints[0]?.committedSeq, 1)
  assert.equal(payloadStore.has(seedIds[0]), true)
  // Calling discard after Step 1 promoted must reject
  await assert.rejects(() => handleCommit.discard(), /已提交|无法撤回/)

  // Retry commit finishes Step 2 without re-bumping committedSeq
  await handleCommit.commit()
  assert.equal(payloadStore.has(seedIds[0]), false)
  assert.equal((await listAutoBackupPoints())[0]?.committedSeq, 1)
  // Idempotent no-op after settled
  await handleCommit.commit()

  // 2. Discard fails on index write, then fails on deletePayload, then retry finishes cleanly
  const handleDiscard = await stageAutoBackupWithStore({
    kind: 'external-import',
    source: 'options',
    reason: 'retryable discard',
    now: 7000
  }, adapter)

  let failDiscardIndex = true
  beforeStorageSet = () => {
    if (failDiscardIndex) {
      failDiscardIndex = false
      throw new Error('discard-index-fail')
    }
  }
  await assert.rejects(() => handleDiscard.discard(), /discard-index-fail/)
  beforeStorageSet = null

  let failDiscardPayload = true
  beforeDeletePayload = () => {
    if (failDiscardPayload) {
      failDiscardPayload = false
      throw new Error('discard-idb-fail')
    }
  }
  await assert.rejects(() => handleDiscard.discard(), /discard-idb-fail/)
  beforeDeletePayload = null
  assert.equal(payloadStore.has(handleDiscard.result.backupId), true)
  // Calling commit after Step 1 removed index entry must reject
  await assert.rejects(() => handleDiscard.commit(), /已撤回|无法提交/)

  await handleDiscard.discard()
  assert.equal(payloadStore.has(handleDiscard.result.backupId), false)
  await handleDiscard.discard()
  assert.equal((await listAutoBackupPoints()).length, 5)
})

test('stageAutoBackupWithStore cleans up orphan payload when index write fails', async () => {
  const seedIds = seedLegacyPoints([1000, 2000])
  const adapter = createAdapter()
  beforeStorageSet = () => {
    throw new Error('quota-exceeded')
  }
  await assert.rejects(
    () => stageAutoBackupWithStore({ kind: 'external-import', source: 'options', reason: 'orphan test', now: 3000 }, adapter),
    /自动备份失败.*quota-exceeded/
  )
  beforeStorageSet = null
  assert.deepEqual([...payloadStore.keys()].sort(), [...seedIds].sort())
  assert.deepEqual((await listAutoBackupPoints()).map((p) => p.backupId), [...seedIds].reverse())
})

test('rejects 17th active staged backup without evicting active #1 and allows #1 to commit later', async () => {
  const adapter = createAdapter()
  const handles = []
  for (let i = 1; i <= AUTO_BACKUP_STAGED_CAPACITY; i += 1) {
    handles.push(await stageAutoBackupWithStore({
      kind: 'external-import',
      source: 'options',
      reason: `active-${i}`,
      now: 1000 + i
    }, adapter))
  }
  assert.equal(payloadStore.size, AUTO_BACKUP_STAGED_CAPACITY)

  await assert.rejects(
    () => stageAutoBackupWithStore({ kind: 'external-import', source: 'options', reason: 'active-17', now: 9999 }, adapter),
    /暂存已达上限/
  )
  assert.equal(payloadStore.size, AUTO_BACKUP_STAGED_CAPACITY)
  assert.equal(payloadStore.has(handles[0].result.backupId), true)

  // First active handle still commits cleanly and frees a slot
  await handles[0].commit()
  const committed = await listAutoBackupPoints()
  assert.equal(committed.length, 1)
  assert.equal(committed[0]?.backupId, handles[0].result.backupId)

  const replacement = await stageAutoBackupWithStore({
    kind: 'external-import',
    source: 'options',
    reason: 'active-replacement',
    now: 10000
  }, adapter)
  assert.equal(payloadStore.has(replacement.result.backupId), true)
})

test('persisted settlement ledger and discard markers reconcile dropped handles across contexts', async () => {
  const seedIds = seedLegacyPoints([1000, 2000, 3000, 4000, 5000])
  let persistedLedger: AutoBackupSettlementLedger | null = null
  const ledgerAdapter: AutoBackupStoreAdapter = {
    ...createAdapter(),
    async readSettlementLedger() {
      return persistedLedger ? structuredClone(persistedLedger) : {}
    },
    async updateSettlementLedger(updater) {
      const next = updater(persistedLedger ? structuredClone(persistedLedger) : {})
      persistedLedger = Object.keys(next).length ? structuredClone(next) : null
    }
  }

  // Case A: commit Step 1 index write fails -> handle dropped -> later listAutoBackupPointsWithStore promotes & clears ledger
  const droppedCommit = await stageAutoBackupWithStore({
    kind: 'external-import',
    source: 'options',
    reason: 'dropped-commit',
    now: 6000
  }, ledgerAdapter)
  beforeStorageSet = () => { throw new Error('local-write-down') }
  await assert.rejects(() => droppedCommit.commit(), /local-write-down/)
  // While still down, best-effort list returns existing 5 without crashing
  assert.equal((await listAutoBackupPointsWithStore(ledgerAdapter)).length, 5)
  const ledgerAfterFail = persistedLedger as AutoBackupSettlementLedger | null
  assert.equal(ledgerAfterFail?.[droppedCommit.result.backupId]?.action, 'commit')

  // Fault clears: another context calls listAutoBackupPointsWithStore (no original handle!)
  beforeStorageSet = null
  const healedPoints = await listAutoBackupPointsWithStore(ledgerAdapter)
  assert.equal(healedPoints.length, 5)
  assert.equal(healedPoints[0]?.backupId, droppedCommit.result.backupId)
  assert.equal(payloadStore.has(seedIds[0]), false)
  assert.equal(persistedLedger, null)

  // Case B: discard Step 2 deletePayload fails -> handle dropped -> reconcile deletes orphan payload & index marker
  const droppedDiscard = await stageAutoBackupWithStore({
    kind: 'external-import',
    source: 'options',
    reason: 'dropped-discard',
    now: 7000
  }, ledgerAdapter)
  beforeDeletePayload = () => { throw new Error('idb-delete-down') }
  await assert.rejects(() => droppedDiscard.discard(), /idb-delete-down/)
  assert.equal(payloadStore.has(droppedDiscard.result.backupId), true)
  assert.equal((await listAutoBackupPointsWithStore(ledgerAdapter)).length, 5)

  beforeDeletePayload = null
  await reconcileAutoBackupSettlementsWithStore(ledgerAdapter, { strict: true })
  assert.equal(payloadStore.has(droppedDiscard.result.backupId), false)
  assert.equal(persistedLedger, null)
  const rawAfter = storageState[STORAGE_KEYS.autoBackupIndex] as AutoBackupIndexEntry[]
  assert.equal(rawAfter.length, 5)
  assert.equal(rawAfter.some((e) => e.staged === true || e.settlement === 'discard'), false)
})

test('reconcile distinguishes dead pre-write staged slots from dead or mutated writing entries', async () => {
  const liveLeaseSet = new Set<string>()
  let mutated = false
  const adapter: AutoBackupStoreAdapter = {
    ...createAdapter(),
    async isStageLeaseHeld(backupId) { return liveLeaseSet.has(backupId) },
    async hasPostStageMutation() { return mutated }
  }

  // 16 pre-write contexts start alive, then all 16 die before markWriteStarted
  for (let i = 1; i <= AUTO_BACKUP_STAGED_CAPACITY; i += 1) {
    const h = await stageAutoBackupWithStore({ kind: 'external-import', source: 'options', reason: `dead-pre-${i}`, now: 1000 + i }, adapter)
    liveLeaseSet.add(h.result.backupId)
  }
  assert.equal(payloadStore.size, AUTO_BACKUP_STAGED_CAPACITY)
  liveLeaseSet.clear()
  await reconcileAutoBackupSettlementsWithStore(adapter, { strict: true })
  assert.equal(payloadStore.size, 0)
  assert.deepEqual(await listAutoBackupPoints(), [])

  // Writing entry with dead lease promotes immediately
  const deadWriter = await stageAutoBackupWithStore({ kind: 'external-import', source: 'options', reason: 'dead-writer', now: 2000 }, adapter)
  liveLeaseSet.add(deadWriter.result.backupId)
  await deadWriter.markWriteStarted()
  liveLeaseSet.delete(deadWriter.result.backupId)
  const afterDeadWriter = await listAutoBackupPointsWithStore(adapter)
  assert.equal(afterDeadWriter.length, 1)
  assert.equal(afterDeadWriter[0]?.backupId, deadWriter.result.backupId)

  // Writing entry with alive lease + persisted mutation also promotes immediately
  const hungWriter = await stageAutoBackupWithStore({ kind: 'external-import', source: 'options', reason: 'hung-writer', now: 3000 }, adapter)
  liveLeaseSet.add(hungWriter.result.backupId)
  await hungWriter.markWriteStarted()
  mutated = false
  assert.equal((await listAutoBackupPointsWithStore(adapter)).length, 1)
  mutated = true
  const afterMutated = await listAutoBackupPointsWithStore(adapter)
  assert.equal(afterMutated.length, 2)
  assert.equal(afterMutated[0]?.backupId, hungWriter.result.backupId)
  // Idempotent if hung writer later wakes and calls commit()
  await hungWriter.commit()
  assert.equal((await listAutoBackupPointsWithStore(adapter)).length, 2)
})

test('standalone IDB ledger heals via listAutoBackupPoints, strict reconcile surfaces ledger delete errors, and memory fallback survives ledger read errors', async () => {
  let persistedLedger: AutoBackupSettlementLedger | null = null
  let failLedgerRead = false
  let failLedgerWrite = false
  let failLedgerDelete = false
  const adapter: AutoBackupStoreAdapter = {
    ...createAdapter(),
    async readSettlementLedger() {
      if (failLedgerRead) throw new Error('ledger-read-down')
      return persistedLedger ? structuredClone(persistedLedger) : {}
    },
    async updateSettlementLedger(updater) {
      if (failLedgerWrite) throw new Error('ledger-write-down')
      const next = updater(persistedLedger ? structuredClone(persistedLedger) : {})
      if (Object.keys(next).length === 0 && persistedLedger && failLedgerDelete) {
        throw new Error('ledger-delete-down')
      }
      persistedLedger = Object.keys(next).length ? structuredClone(next) : null
    }
  }

  // Case 3A + 3B: stage index write fails + orphan delete fails -> standalone IDB ledger (0 index entries)
  beforeStorageSet = () => { throw new Error('index-write-down') }
  beforeDeletePayload = () => { throw new Error('orphan-delete-down') }
  await assert.rejects(
    () => stageAutoBackupWithStore({ kind: 'external-import', source: 'options', reason: 'orphan-ledger', now: 4000 }, adapter),
    /index-write-down/
  )
  beforeStorageSet = null
  beforeDeletePayload = null
  assert.equal(payloadStore.size, 1)
  assert.deepEqual(storageState[STORAGE_KEYS.autoBackupIndex] ?? [], [])

  // Strict reconcile must reject if deleting the ledger key fails
  failLedgerDelete = true
  await assert.rejects(() => reconcileAutoBackupSettlementsWithStore(adapter, { strict: true }), /ledger-delete-down/)
  failLedgerDelete = false

  // Normal listAutoBackupPointsWithStore discovers standalone ledger and cleans both payload and ledger
  assert.deepEqual(await listAutoBackupPointsWithStore(adapter), [])
  assert.equal(payloadStore.size, 0)
  assert.equal(persistedLedger, null)

  // Case 4: commit index write + ledger write both fail (memory fallback), then local storage recovers while ledger read stays down
  const fallbackHandle = await stageAutoBackupWithStore({ kind: 'external-import', source: 'options', reason: 'mem-fallback', now: 5000 }, adapter)
  await fallbackHandle.markWriteStarted()
  beforeStorageSet = () => { throw new Error('local-down') }
  failLedgerWrite = true
  await assert.rejects(() => fallbackHandle.commit(), /local-down/)
  beforeStorageSet = null
  failLedgerWrite = false
  failLedgerRead = true

  const promoted = await listAutoBackupPointsWithStore(adapter)
  assert.equal(promoted.length, 1)
  assert.equal(promoted[0]?.backupId, fallbackHandle.result.backupId)
})

test('promoteOnLiveMutation=false keeps alive writing entries staged across unrelated external mutations while still promoting dead leases and exposing baseline metadata', async () => {
  const liveLeaseSet = new Set<string>()
  let mutated = false
  const baseAdapter = createAdapter()
  const adapter: AutoBackupStoreAdapter = {
    ...baseAdapter,
    async createPayload(createdAt) {
      const created = await baseAdapter.createPayload(createdAt)
      return {
        ...created,
        baseline: { tagUpdatedAt: 1710000123456, tagCount: 2, tagFingerprint: '2:abcd', bookmarkUrlCount: 5 }
      }
    },
    async isStageLeaseHeld(backupId) { return liveLeaseSet.has(backupId) },
    async hasPostStageMutation() { return mutated }
  }

  // Seed 5 committed recovery points (retention limit = 5)
  const seededIds: string[] = []
  for (let i = 1; i <= 5; i += 1) {
    const h = await stageAutoBackupWithStore({ kind: 'batch-move', source: 'options', reason: `seed-${i}`, now: 1000 + i }, adapter)
    await h.commit()
    seededIds.push(h.result.backupId)
  }

  // Stage with promoteOnLiveMutation: false, mark writing while alive, simulate concurrent mutation + listAutoBackupPoints
  const batch = await stageAutoBackupWithStore(
    { kind: 'batch-move', source: 'options', reason: 'no-live-promote', now: 2000, promoteOnLiveMutation: false },
    adapter
  )
  assert.equal(batch.result.baselineTagUpdatedAt, 1710000123456)
  assert.equal(batch.result.baselineTagFingerprint, '2:abcd')
  liveLeaseSet.add(batch.result.backupId)
  await batch.markWriteStarted()

  mutated = true
  const duringLiveMutation = await listAutoBackupPointsWithStore(adapter)
  assert.equal(duringLiveMutation.length, 5)
  assert.deepEqual(duringLiveMutation.map((e) => e.backupId).sort(), [...seededIds].sort())

  // Zero-write completion discards cleanly without evicting any of the 5 seeded points
  await batch.discard()
  liveLeaseSet.delete(batch.result.backupId)
  const afterDiscard = await listAutoBackupPointsWithStore(adapter)
  assert.equal(afterDiscard.length, 5)
  assert.deepEqual(afterDiscard.map((e) => e.backupId).sort(), [...seededIds].sort())

  // Dead lease on a promoteOnLiveMutation=false writing entry STILL promotes for crash recovery and strips staging metadata
  const crashed = await stageAutoBackupWithStore(
    { kind: 'batch-move', source: 'options', reason: 'crashed-writer', now: 3000, promoteOnLiveMutation: false },
    adapter
  )
  liveLeaseSet.add(crashed.result.backupId)
  await crashed.markWriteStarted()
  liveLeaseSet.delete(crashed.result.backupId)
  const afterCrash = await listAutoBackupPointsWithStore(adapter)
  assert.equal(afterCrash.length, 5)
  assert.equal(afterCrash[0]?.backupId, crashed.result.backupId)
  assert.equal('promoteOnLiveMutation' in (afterCrash[0] as unknown as Record<string, unknown>), false)
})
