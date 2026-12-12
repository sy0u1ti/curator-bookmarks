import { buildProfiledAiFolderCandidates, emptyFolderProfileIndex, findSupportedFolder, fitAiFolderPayload, folderQuery, prepareFolder, restoreFolderIndex, type FolderSignal, type FolderTarget, type PreparedFolder } from './ai-folder-profiles.js'
import { canIndexFolderMember, readUploadPolicy } from './ai-folder-evidence.js'
import type { AiFolderEvidence, AiFolderMember } from './ai-folder-evidence.js'
import { buildDuplicateKey } from './text.js'
import { FOLDER_INDEX_STATUS_CHANNEL } from './constants.js'

export const FOLDER_INDEX_DB = 'curatorAiFolderProfiles-v1'
export { FOLDER_INDEX_STATUS_CHANNEL }
const stores = ['members', 'folders', 'signals', 'dirty', 'meta']
const COVERAGE = 'memberCoverage-v1'
const POLICY = 'indexerPolicy'
type Coverage = { withContent: number; missingPermission: number }
const emptyCoverage = (): Coverage => ({ withContent: 0, missingPermission: 0 })
export type FolderIndexPolicy = { mode: 'active' | 'disabled' | 'local-only' | 'unconfigured'; autoCapture: boolean } | { mode: 'retry'; autoCapture?: never }
export interface GlobalFolderIndexStatus {
  state: 'ready' | 'preparing' | 'awaiting-sync' | 'paused' | 'unconfigured' | 'disabled' | 'empty' | 'unavailable'
  counts: { total: number; processed: number; pending: number; withContent: number | null; missingPermission: number | null } | null
  autoCapture: boolean | null
  pausedFor: 'local-only' | 'retry' | null
}
type Evidence = AiFolderEvidence & { missingOrigin?: string }
interface MemberRow extends AiFolderMember {
  urlKey: string; origin: string; pending: number; token: string; data?: Pick<Evidence, 'excerpt' | 'topics' | 'missingOrigin'>
}
function rowEvidence(row: MemberRow): Evidence[] {
  const { id, title, url, parentId, data } = row
  return data ? [{ id, title, url, parentId, ...data }] : []
}
type Job = { member: AiFolderMember; token: string }
interface Dirty { folderId: string; ready: number; token: string }
export interface FolderChanges {
  replaceMembers?: AiFolderMember[]; upsert?: AiFolderMember[]; removeIds?: string[]; removeFolderIds?: string[]
  refreshIds?: string[]; refreshOrigins?: string[]; refreshAll?: boolean
}

let connection: Promise<IDBDatabase> | undefined
function database(): Promise<IDBDatabase> {
  return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(FOLDER_INDEX_DB, 1)
    open.onupgradeneeded = () => {
      const db = open.result
      const members = db.createObjectStore('members', { keyPath: 'id' })
      for (const key of ['parentId', 'urlKey', 'origin', 'pending']) members.createIndex(key, key)
      members.createIndex('folderJobs', ['parentId', 'pending'])
      db.createObjectStore('folders', { keyPath: 'folderId' })
      const signals = db.createObjectStore('signals', { keyPath: ['term', 'folderId'] })
      signals.createIndex('folderId', 'folderId')
      signals.createIndex('term', 'term')
      db.createObjectStore('dirty', { keyPath: 'folderId' }).createIndex('ready', 'ready')
      db.createObjectStore('meta').put(emptyCoverage(), COVERAGE)
    }
    open.onsuccess = () => {
      const db = open.result
      db.onversionchange = () => { db.close(); connection = undefined }
      resolve(db)
    }
    open.onerror = () => reject(open.error)
  }).catch(error => { connection = undefined; throw error })
}

function req<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error) })
}

async function transact<T>(names: string[], mode: IDBTransactionMode, run: (tx: IDBTransaction) => Promise<T>) {
  const tx = (await database()).transaction(names, mode)
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error || new Error('文件夹索引事务中断。'))
  })
  const work = run(tx).catch(error => { try { tx.abort() } catch {} throw error })
  const [value] = await Promise.all([work, done])
  return value
}

async function writeIndex(names: string[], run: (tx: IDBTransaction) => Promise<boolean>) {
  if (!await transact(names, 'readwrite', run) || typeof BroadcastChannel === 'undefined') return
  let channel: BroadcastChannel | undefined
  try {
    channel = new BroadcastChannel(FOLDER_INDEX_STATUS_CHANNEL)
    channel.postMessage(null)
  } catch {} finally { channel?.close() }
}

function tally(coverage: Coverage, row: Pick<MemberRow, 'pending' | 'data'> | undefined, delta: number) {
  if (row?.pending !== 0) return
  if (typeof row.data?.excerpt === 'string' && row.data.excerpt.trim()) coverage.withContent += delta
  else if (row.data?.missingOrigin) coverage.missingPermission += delta
}

async function saveCoverageDelta(tx: IDBTransaction, delta: Coverage) {
  if (!delta.withContent && !delta.missingPermission) return
  const meta = tx.objectStore('meta'), previous = await req<Coverage | undefined>(meta.get(COVERAGE))
  if (previous) meta.put({ withContent: previous.withContent + delta.withContent, missingPermission: previous.missingPermission + delta.missingPermission }, COVERAGE)
}

function countLegacyCoverage(tx: IDBTransaction): Promise<Coverage> {
  const counts = emptyCoverage(), cursor = tx.objectStore('members').index('pending').openCursor(0)
  return new Promise((resolve, reject) => {
    cursor.onerror = () => reject(cursor.error)
    cursor.onsuccess = () => {
      const entry = cursor.result
      if (!entry) { resolve(counts); return }
      tally(counts, entry.value, 1)
      entry.continue()
    }
  })
}

function resetIndex(tx: IDBTransaction) {
  for (const name of stores) tx.objectStore(name).clear()
  tx.objectStore('meta').put(emptyCoverage(), COVERAGE)
}

export async function setFolderIndexPolicy(policy: FolderIndexPolicy) {
  await writeIndex(stores, async tx => {
    const meta = tx.objectStore('meta'), previous = await req<FolderIndexPolicy | undefined>(meta.get(POLICY))
    const changed = previous?.mode !== policy.mode || previous.autoCapture !== policy.autoCapture
    if (changed) {
      if (policy.mode !== 'active' && policy.mode !== 'retry') resetIndex(tx)
      meta.put(policy.mode === 'retry' ? { mode: 'retry' } : { mode: policy.mode, autoCapture: policy.autoCapture }, POLICY)
    }
    if (policy.mode === 'active' && !await req(meta.get(COVERAGE))) {
      meta.put(await countLegacyCoverage(tx), COVERAGE)
      return true
    }
    return changed
  })
}

const statusStores = ['members', 'dirty', 'meta']

async function statusIn(tx: IDBTransaction): Promise<GlobalFolderIndexStatus> {
  const members = tx.objectStore('members'), meta = tx.objectStore('meta')
  const [total, pending, dirty, initialized, coverage, policy] = await Promise.all([
    req(members.count()), req(members.index('pending').count(1)), req(tx.objectStore('dirty').count()),
    req(meta.get('initialized')), req<Coverage | undefined>(meta.get(COVERAGE)), req<FolderIndexPolicy | undefined>(meta.get(POLICY))
  ])
  const counts = initialized === true ? { total, processed: total - pending, pending, withContent: coverage?.withContent ?? null, missingPermission: coverage?.missingPermission ?? null } : null
  const mode = policy?.mode, pausedFor = mode === 'local-only' || mode === 'retry' ? mode : null
  const state = mode === 'disabled' || mode === 'unconfigured' ? mode : pausedFor ? 'paused'
    : !mode || (counts && !coverage) ? 'awaiting-sync' : !counts ? 'preparing' : !total ? 'empty' : pending || dirty ? 'preparing' : 'ready'
  return { state, counts, pausedFor, autoCapture: policy?.autoCapture ?? null }
}

export function readFolderIndexStatus() {
  return transact(statusStores, 'readonly', statusIn)
}

function isExactPublicSite(pattern: unknown): pattern is string {
  if (typeof pattern !== 'string' || !pattern.endsWith('/*')) return false
  const origin = pattern.slice(0, -2)
  return !origin.includes('*') && canIndexFolderMember(origin) && new URL(origin).origin === origin
}

export function readFolderIndexSettingsStatus(allowRecovery: boolean) {
  return transact(allowRecovery ? [...statusStores, 'folders'] : statusStores, 'readonly', async tx => {
    const status = await statusIn(tx)
    if (!allowRecovery || !status.autoCapture || !status.counts?.missingPermission || (status.state !== 'ready' && status.state !== 'preparing')) {
      return { status, missingOrigins: [] as string[] }
    }
    const folders = await req<PreparedFolder[]>(tx.objectStore('folders').getAll())
    const origins = new Set(folders.flatMap(folder => Array.isArray(folder.missingOrigins) ? folder.missingOrigins : []))
    return { status, missingOrigins: [...origins].filter(isExactPublicSite) }
  })
}

async function invalidate(tx: IDBTransaction, folders: Set<string>) {
  await Promise.all([...folders].map(async folderId => {
    tx.objectStore('folders').delete(folderId)
    const pending = await req(tx.objectStore('members').index('folderJobs').count([folderId, 1]))
    tx.objectStore('dirty').put({ folderId, ready: pending ? 0 : 1, token: crypto.randomUUID() })
  }))
}

export async function changeFolderMembers(change: FolderChanges) {
  return writeIndex(['members', 'dirty', 'folders', 'meta'], async tx => {
    const members = tx.objectStore('members'), affected = new Set<string>(), delta = emptyCoverage()
    let initializedNow = false
    const drop = (row: MemberRow) => { tally(delta, row, -1); members.delete(row.id); affected.add(row.parentId) }
    const queue = (member: AiFolderMember, old?: MemberRow, force = false) => {
      const unchanged = old?.url === member.url && old.title === member.title
      if (unchanged && old.parentId === member.parentId && !force) return
      const { id, url, title, parentId } = member
      let origin: string
      try { origin = new URL(url).origin } catch { if (old) drop(old); return }
      if (!canIndexFolderMember(url) || !parentId) { if (old) drop(old); return }
      const reuse = unchanged && !force && old.pending === 0
      const data = reuse ? old.data : undefined
      if (!reuse) tally(delta, old, -1)
      members.put({ id, url, title, parentId, origin, urlKey: buildDuplicateKey(url), pending: reuse ? 0 : 1, token: crypto.randomUUID(), data })
      if (old) affected.add(old.parentId)
      affected.add(parentId)
    }
    if (change.replaceMembers || change.refreshAll) {
      const rows: MemberRow[] = await req(members.getAll())
      if (change.replaceMembers) {
        const previous = new Map(rows.map(row => [row.id, row]))
        for (const member of change.replaceMembers) {
          queue(member, previous.get(member.id), change.refreshAll); previous.delete(member.id)
        }
        for (const row of previous.values()) drop(row)
        const meta = tx.objectStore('meta')
        initializedNow = !await req(meta.get('initialized'))
        if (initializedNow) meta.put(true, 'initialized')
      } else for (const row of rows) queue(row, row, true)
    }
    for (const folderId of change.removeFolderIds || []) {
      for (const row of await req<MemberRow[]>(members.index('parentId').getAll(folderId))) drop(row)
      affected.add(folderId)
    }
    for (const id of change.removeIds || []) { const row = await req(members.get(id)); if (row) drop(row) }
    for (const member of change.upsert || []) queue(member, await req(members.get(member.id)))
    for (const id of change.refreshIds || []) { const row = await req(members.get(id)); if (row) queue(row, row, true) }
    for (const origin of change.refreshOrigins || []) {
      for (const row of await req<MemberRow[]>(members.index('origin').getAll(origin))) queue(row, row, true)
    }
    await saveCoverageDelta(tx, delta)
    await invalidate(tx, affected)
    return initializedNow || affected.size > 0
  })
}

export async function folderIndexState() {
  return transact(['meta', 'members', 'dirty'], 'readonly', async tx => {
    const [initialized, jobs, dirty] = await Promise.all([req(tx.objectStore('meta').get('initialized')), req(tx.objectStore('members').index('pending').count(1)), req(tx.objectStore('dirty').count())])
    return { initialized: initialized === true, pending: jobs + dirty > 0 }
  })
}
export async function clearFolderIndex() {
  await writeIndex(stores, async tx => { resetIndex(tx); return true })
}
export async function pendingFolderJobs(limit: number): Promise<Job[]> {
  return transact(['members'], 'readonly', async tx => (await req<MemberRow[]>(tx.objectStore('members').index('pending').getAll(1, limit)))
    .map(({ id, parentId, url, title, token }) => ({ member: { id, parentId, url, title }, token })))
}
export async function commitFolderJobs(jobs: Job[], evidence: Evidence[]) {
  const byId = new Map(evidence.map(row => [row.id, row]))
  await writeIndex(['members', 'dirty', 'folders', 'meta'], async tx => {
    const members = tx.objectStore('members'), affected = new Set<string>(), delta = emptyCoverage()
    for (const { member, token } of jobs) {
      const live: MemberRow | undefined = await req(members.get(member.id))
      if (live?.token !== token || !live.pending) continue
      const result = byId.get(member.id)
      const data = result?.url === live.url && result.parentId === live.parentId ? {
        excerpt: result.excerpt.slice(0, 320), topics: result.topics.slice(0, 32),
        missingOrigin: result.missingOrigin === live.origin + '/*' ? result.missingOrigin : undefined } : undefined
      const finished = { ...live, pending: 0, data }
      members.put(finished); affected.add(live.parentId); tally(delta, finished, 1)
    }
    await saveCoverageDelta(tx, delta)
    await invalidate(tx, affected)
    return affected.size > 0
  })
}

export async function publishFolderProfiles(limit: number) {
  const dirty = await transact(['dirty'], 'readonly', tx => req<Dirty[]>(tx.objectStore('dirty').index('ready').getAll(1, limit)))
  for (const { folderId, token } of dirty) {
    const rows = await transact(['members'], 'readonly', tx => req<MemberRow[]>(tx.objectStore('members').index('parentId').getAll(folderId)))
    const { folder, signals } = prepareFolder(folderId, rows.flatMap(rowEvidence))
    await writeIndex(['folders', 'signals', 'dirty'], async tx => {
      const pending = tx.objectStore('dirty'), postings = tx.objectStore('signals')
      if ((await req(pending.get(folderId)))?.token !== token) return false
      for (const key of await req(postings.index('folderId').getAllKeys(folderId))) postings.delete(key)
      if (folder.count) tx.objectStore('folders').put(folder)
      for (const signal of signals) postings.put(signal)
      pending.delete(folderId)
      return true
    })
  }
}

export async function readPreparedFolderContext(target: FolderTarget) {
  const query = folderQuery(target)
  return transact(stores, 'readonly', async tx => {
    const members = tx.objectStore('members'), signals = tx.objectStore('signals').index('term')
    const [folders, byUrl, byId, postings, dirty, initialized] = await Promise.all([
      req<PreparedFolder[]>(tx.objectStore('folders').getAll()), req<MemberRow[]>(members.index('urlKey').getAll(query.duplicateKey)),
      target.id ? req<MemberRow | undefined>(members.get(target.id)) : undefined,
      Promise.all([...Array.from(query.pageTerms, term => 't:' + term), 'd:' + query.domain].map(term => req<FolderSignal[]>(signals.getAll(term)))),
      req(tx.objectStore('dirty').count()), req(tx.objectStore('meta').get('initialized'))
    ])
    const excluded = new Map(byUrl.map(row => [row.id, row])); if (byId) excluded.set(byId.id, byId)
    return { ...restoreFolderIndex(folders, postings.flat(), [...excluded.values()].flatMap(rowEvidence)), query,
      folderIds: new Set(folders.map(folder => folder.folderId)), building: !initialized || dirty > 0 }
  })
}

export async function lookupAiFolders(folders: Parameters<typeof buildProfiledAiFolderCandidates>[0], target: FolderTarget, read = readPreparedFolderContext, mode: 'matched' | 'compare' = 'matched') {
  const policy = await readUploadPolicy()
  let timeout: ReturnType<typeof setTimeout> | undefined
  const context = policy.enabled ? await Promise.race([
    read(target).catch(() => null), new Promise<null>(resolve => { timeout = setTimeout(() => resolve(null), 350) })
  ]).finally(() => clearTimeout(timeout)) : null
  const status = !policy.enabled ? 'disabled' : !context ? 'unavailable' : context.building ? 'preparing' : 'ready'
  const allowed = mode === 'compare' ? folders : context ? folders.filter(folder => {
    const id = String(folder.id)
    return context.folderIds.has(id) && context.index.forTarget(id).profile.bookmark_count > 0
  }) : []
  const all = buildProfiledAiFolderCandidates(
    allowed, context?.index || emptyFolderProfileIndex, { ...target, limit: allowed.length }, context?.query, mode === 'compare'
  )
  const supportedFolderId = status === 'ready' ? findSupportedFolder(all) : ''
  const ranked = all.slice(0, target.limit ?? 260)
  const candidates = context ? fitAiFolderPayload(ranked) : []
  let alternatives = candidates
  if (mode === 'compare') {
    const choices = new Set([...ranked.slice(0, 3), ...candidates])
    const personalMatch = supportedFolderId && all.find(folder => folder.folderId === supportedFolderId)
    if (personalMatch) choices.add(personalMatch)
    alternatives = [...choices]
  }
  return { candidates, alternatives, supportedFolderId, status: status as 'ready' | 'preparing' | 'disabled' | 'unavailable', total: context?.total || 0,
    withContent: context?.withContent || 0 }
}
