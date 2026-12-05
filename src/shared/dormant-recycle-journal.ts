import { STORAGE_KEYS } from './constants.js'
import type { RecycleEntry } from './recycle-bin.js'
import { getLocalStorage, setLocalStorage, withLocalStorageTransaction, type LocalStorageTransaction } from './storage.js'

interface DormantRecycleBatch {
  id: string
  phase: 'prepared' | 'confirmed'
  entries: RecycleEntry[]
}

const key = STORAGE_KEYS.dormantRecycleJournal
export const DORMANT_RECYCLE_ID_PREFIX = 'dormant-recycle-'
export const RECYCLE_RESTORE_SCOPE_CHANGED = 'backup-recycle-scope-changed'
const liveReceipts = new Map<string, ReadonlySet<string>>()

function readRecycleStorage(keys: string | string[]) {
  return getLocalStorage(keys, { requireSnapshot: true })
}

function batchesFrom(raw: unknown): DormantRecycleBatch[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.some(batch => !batch || typeof batch.id !== 'string' || !batch.id ||
    !['prepared', 'confirmed'].includes(batch.phase) || !Array.isArray(batch.entries) ||
    batch.entries.some((entry: RecycleEntry) => typeof entry?.recycleId !== 'string' || !entry.recycleId.trim() || !entry.bookmarkId || !entry.url))) {
    throw new Error('无法读取陈年书签的回收暂存记录。')
  }
  return raw
}

function confirmedRows(batch: DormantRecycleBatch) {
  if (batch.phase === 'confirmed') return batch.entries
  const known = liveReceipts.get(batch.id)
  return known ? batch.entries.filter(entry => known.has(entry.recycleId)) : null
}

export async function stageDormantRecycle(entries: RecycleEntry[], transaction: LocalStorageTransaction) {
  const batches = batchesFrom((await readRecycleStorage(key))[key])
  const existing = new Set(batches.map(batch => batch.id))
  for (const id of liveReceipts.keys()) if (!existing.has(id)) liveReceipts.delete(id)
  const batch: DormantRecycleBatch = { id: entries[0].recycleId, phase: 'prepared', entries }
  if (batches.some(item => item.id === batch.id)) throw new Error('回收暂存编号重复，未删除书签。')
  await setLocalStorage({ [key]: [...batches, batch] }, { transaction })
  return batch.id
}

function readyBatches(batches: DormantRecycleBatch[], ids?: ReadonlySet<string>, batchId?: string) {
  return batches.flatMap(batch => {
    if (batchId !== undefined && batch.id !== batchId) return []
    const entries = confirmedRows(batch)
    return entries && (!ids || entries.some(entry => ids.has(entry.recycleId))) ? [{ id: batch.id, entries }] : []
  })
}

function addConfirmed(existing: RecycleEntry[], added: RecycleEntry[]) {
  const seen = new Set<string>()
  const first = (entry: RecycleEntry) => {
    const id = typeof entry?.recycleId === 'string' ? entry.recycleId.trim() : ''
    if (!id) return true
    if (seen.has(id)) return false
    seen.add(id)
    return true
  }
  const publicRows = existing.filter(first)
  const fresh = added.filter(first)
  return fresh.length ? [...fresh, ...publicRows] : publicRows.length === existing.length ? existing : publicRows
}

export function confirmedRecycleView(stored: Record<string, unknown>) {
  const existing = stored[STORAGE_KEYS.recycleBin] === undefined ? [] : stored[STORAGE_KEYS.recycleBin]
  if (!Array.isArray(existing)) throw new Error('无法核对现有回收站记录。')
  const rows = readyBatches(batchesFrom(stored[key])).flatMap(batch => batch.entries)
  return { entries: addConfirmed(existing, rows), pendingSync: rows.length > 0 }
}

export async function readConfirmedRecycleView() {
  return confirmedRecycleView(await readRecycleStorage([STORAGE_KEYS.recycleBin, key]))
}

export function isRecycleReplacementScope(value: unknown): value is string[] {
  return Array.isArray(value) && Array.from(value).every((id, index) => typeof id === 'string'
    && id.length > 0 && id.trim() === id && (index === 0 || value[index - 1] < id))
}

const syncFirst = '有已删除的书签尚未同步。请先在执行清理的页面同步回收记录，再重新确认恢复。'

export function recycleReplacementIds(stored: Record<string, unknown>): string[] {
  const batches = batchesFrom(stored[key])
  const durable = confirmedRecycleView({ ...stored, [key]: batches.filter(batch => batch.phase === 'confirmed') })
  const ids = new Set(durable.entries.map(entry => {
    if (typeof entry?.recycleId !== 'string' || !entry.recycleId.trim()) throw new Error('有回收记录缺少编号，未能核对完整恢复的范围。')
    return entry.recycleId.trim()
  }))
  if (batches.some(batch => batch.phase === 'prepared' && confirmedRows(batch)?.some(entry => !ids.has(entry.recycleId.trim())))) {
    throw new Error(syncFirst)
  }
  return [...ids].sort()
}

export async function assertRecycleReplacementScope(expected: unknown): Promise<void> {
  if (!isRecycleReplacementScope(expected)) throw new Error('缺少有效的回收站范围确认，未执行恢复。')
  const stored = await readRecycleStorage([STORAGE_KEYS.recycleBin, key])
  const current = recycleReplacementIds(stored)
  if (current.length === expected.length && current.every((id, index) => id === expected[index])) return
  throw Object.assign(new Error('回收站记录已变化，上次确认未执行。请核对当前记录后重新确认。'), { code: RECYCLE_RESTORE_SCOPE_CHANGED })
}

export function keepUnresolvedRecyclePreparations(stored: Record<string, unknown>, bookmarks: readonly { id: string; url: string }[]) {
  const prepared = batchesFrom(stored[key]).filter(batch => batch.phase === 'prepared')
  if (!prepared.length) return []
  const replaced = new Set(recycleReplacementIds(stored))
  const urls = new Map(bookmarks.map(bookmark => [bookmark.id, bookmark.url]))
  return prepared.flatMap(batch => {
    const entries = batch.entries.filter(entry => !replaced.has(entry.recycleId.trim()) && (!entry.bookmarkId || urls.get(entry.bookmarkId) !== entry.url))
    return entries.length ? [{ ...batch, entries }] : []
  })
}

async function publish(transaction: LocalStorageTransaction, ids?: ReadonlySet<string>, batchId?: string) {
  const batches = batchesFrom((await readRecycleStorage(key))[key])
  const ready = readyBatches(batches, ids, batchId)
  if (!ready.length) return
  const finished = new Set(ready.map(batch => batch.id))
  const patch: Record<string, unknown> = { [key]: batches.filter(batch => !finished.has(batch.id)) }
  const added = ready.flatMap(batch => batch.entries)
  if (added.length) {
    const stored = await readRecycleStorage(STORAGE_KEYS.recycleBin)
    const existing = stored[STORAGE_KEYS.recycleBin] === undefined ? [] : stored[STORAGE_KEYS.recycleBin]
    if (!Array.isArray(existing)) throw new Error('无法核对现有回收站记录。')
    const next = addConfirmed(existing, added)
    if (next !== existing) patch[STORAGE_KEYS.recycleBin] = next
  }
  await setLocalStorage(patch, { transaction })
  for (const id of finished) liveReceipts.delete(id)
}

export async function finishDormantRecycle(batchId: string, deleted: readonly string[], transaction: LocalStorageTransaction) {
  liveReceipts.set(batchId, new Set(deleted))
  try { await publish(transaction, undefined, batchId); liveReceipts.delete(batchId); return true } catch (error) {
    console.warn('[Curator] 陈年书签回收记录首次同步失败。', error)
  }
  try {
    const batches = batchesFrom((await readRecycleStorage(key))[key])
    const batch = batches.find(item => item.id === batchId)
    if (!batch) { liveReceipts.delete(batchId); return true }
    const entries = confirmedRows(batch)!
    await setLocalStorage({ [key]: batches.flatMap(item => item !== batch ? [item] : entries.length
      ? [{ ...batch, phase: 'confirmed' as const, entries }] : []) }, { transaction })
    liveReceipts.delete(batchId)
  } catch (error) { console.warn('[Curator] 已删除的书签保留本页回执，等待回收记录同步。', error) }
  try { await publish(transaction, undefined, batchId); liveReceipts.delete(batchId); return true } catch (error) {
    console.warn('[Curator] 陈年书签回收记录仍待同步。', error)
    return false
  }
}

export async function syncDormantRecycle(ids?: readonly string[], transaction?: LocalStorageTransaction): Promise<void> {
  if (ids && !ids.some(id => id.startsWith(DORMANT_RECYCLE_ID_PREFIX))) return
  const targets = ids ? new Set(ids) : undefined
  if (transaction) return publish(transaction, targets)
  const stored = await readRecycleStorage(key)
  if (!readyBatches(batchesFrom(stored[key]), targets).length) return
  return withLocalStorageTransaction(active => publish(active, targets))
}
