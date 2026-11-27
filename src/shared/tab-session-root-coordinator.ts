export interface CoordinatorBookmarkNode {
  id?: string
  parentId?: string
  title?: string
  url?: string
  children?: readonly CoordinatorBookmarkNode[]
}

export interface EmptyFolderCleanupDeps {
  removeBookmark?: (bookmarkId: string) => Promise<unknown>
  getBookmarkTree?: () => Promise<readonly CoordinatorBookmarkNode[]>
}

export interface ProvisionalRootClaim {
  folderId: string
  folderTitle: string
  claimId: string
}

interface ProvisionalRootRecord {
  folderId: string
  folderTitle: string
  claimIds: string[]
}

interface ProvisionalRootState {
  activeRoots: Map<string, ProvisionalRootRecord>
  closedClaimIds: Set<string>
  graduatedTokens: Map<string, Set<string>>
  supersededGradTokens: Map<string, Set<string>>
}

interface SerializedProvisionalRootStateV2 {
  version: 2
  activeRoots: Record<string, ProvisionalRootRecord>
  closedClaimIds: string[]
  graduatedTokens: Record<string, string[]>
  supersededGradTokens: Record<string, string[]>
}

interface ClaimLeaseHandle {
  folderId: string
  release: () => void
  done?: Promise<unknown>
}

export type EmptyFolderCleanupStatus = 'cleaned' | 'non-empty' | 'failed'

export interface EmptyFolderCleanupResult {
  status: EmptyFolderCleanupStatus
  folderTitle: string
  error?: unknown
}

export interface EmptyFolderCleanupContext {
  liveTreeAnchorIds?: readonly (string | undefined)[]
  ignoreRemovedChildIds?: readonly string[]
}

export interface CleanupFailureDetail {
  title: string
  error?: unknown
}

type ChromeStorageAreaLike = {
  get: (keys: string[], cb?: (items: Record<string, unknown>) => void) => unknown
  set: (items: Record<string, unknown>, cb?: () => void) => unknown
}

const TAB_SESSIONS_ROOT_LOCK_NAME = 'curator:tab-sessions-root-folder'
const PROVISIONAL_CLAIM_LOCK_PREFIX = 'curator:tab-sessions-provisional-claim:'
const TAB_SESSIONS_ROOT_LOCK_QUEUE_SYMBOL = Symbol.for('curator:tab-sessions-root-lock-queue')
const PROVISIONAL_STATE_MEMORY_SYMBOL = Symbol.for('curator:tab-sessions-provisional-state-v2')
const ABANDONED_CLAIMS_SYMBOL = Symbol.for('curator:tab-sessions-abandoned-claims')
const CLAIM_LEASE_HANDLES_SYMBOL = Symbol.for('curator:tab-sessions-claim-leases')
const PROVISIONAL_ROOTS_STORAGE_KEY = 'curatorTabSessionsProvisionalRoots'
const ABANDONED_CLAIMS_STORAGE_KEY = 'curatorTabSessionsAbandonedClaims'
const GRADUATED_ROOTS_STORAGE_KEY = 'curatorTabSessionsGraduatedRoots'
const MAX_STORED_TOMBSTONES = 200

let tokenSequence = 0

function createUniqueToken(prefix: string): string {
  tokenSequence += 1
  const rand =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`
  return `${prefix}-${tokenSequence}-${rand}`
}

function invokeChromeAsync<T>(
  invoke: (cb: (result: T) => void) => unknown,
  fallbackError: string
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const onResult = (value: T) => {
      if (settled) return
      const lastError = typeof chrome !== 'undefined' ? chrome.runtime?.lastError : undefined
      settled = true
      if (lastError) {
        reject(new Error(lastError.message))
      } else {
        resolve(value)
      }
    }
    const onReject = (error: unknown) => {
      if (settled) return
      settled = true
      reject(error instanceof Error ? error : new Error(String(error || fallbackError)))
    }
    try {
      const maybePromise = invoke(onResult) as Promise<T> | undefined
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(onResult, onReject)
      }
    } catch (syncError) {
      onReject(syncError)
    }
  })
}

export async function withTabSessionsRootLock<T>(operation: () => Promise<T>): Promise<T> {
  const webLocks =
    typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function'
      ? navigator.locks
      : null
  if (webLocks) {
    return webLocks.request(TAB_SESSIONS_ROOT_LOCK_NAME, { mode: 'exclusive' }, () => operation())
  }
  const holder = globalThis as Record<symbol, Promise<void> | undefined>
  const previous = holder[TAB_SESSIONS_ROOT_LOCK_QUEUE_SYMBOL] ?? Promise.resolve()
  let releaseCurrent!: () => void
  const currentDone = new Promise<void>((resolve) => {
    releaseCurrent = resolve
  })
  const tail = previous.then(() => currentDone, () => currentDone)
  holder[TAB_SESSIONS_ROOT_LOCK_QUEUE_SYMBOL] = tail
  await previous.catch(() => undefined)
  try {
    return await operation()
  } finally {
    releaseCurrent()
    if (holder[TAB_SESSIONS_ROOT_LOCK_QUEUE_SYMBOL] === tail) {
      delete holder[TAB_SESSIONS_ROOT_LOCK_QUEUE_SYMBOL]
    }
  }
}

function getQueryCapableWebLocks(): Pick<LockManager, 'request' | 'query'> | null {
  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.locks?.request === 'function' &&
    typeof navigator.locks?.query === 'function'
  ) {
    return navigator.locks
  }
  return null
}

function getClaimLeaseHandles(): Map<string, ClaimLeaseHandle> {
  const holder = globalThis as Record<symbol, Map<string, ClaimLeaseHandle> | undefined>
  let map = holder[CLAIM_LEASE_HANDLES_SYMBOL]
  if (!(map instanceof Map)) {
    map = new Map<string, ClaimLeaseHandle>()
    holder[CLAIM_LEASE_HANDLES_SYMBOL] = map
  }
  return map
}

function parseClaimLockName(name: string): { folderId: string; claimId: string } | null {
  if (!name.startsWith(PROVISIONAL_CLAIM_LOCK_PREFIX)) return null
  const rest = name.slice(PROVISIONAL_CLAIM_LOCK_PREFIX.length)
  const sep = rest.indexOf(':')
  if (sep <= 0 || sep >= rest.length - 1) return null
  try {
    const folderId = decodeURIComponent(rest.slice(0, sep)).trim()
    const claimId = rest.slice(sep + 1).trim()
    return folderId && claimId ? { folderId, claimId } : null
  } catch {
    return null
  }
}

async function acquireProvisionalClaimLease(folderId: string): Promise<string> {
  const webLocks = getQueryCapableWebLocks()
  if (!webLocks) return createUniqueToken('nl')
  const leasedClaimId = createUniqueToken('wl')
  const lockName = `${PROVISIONAL_CLAIM_LOCK_PREFIX}${encodeURIComponent(folderId)}:${leasedClaimId}`
  const acquired = await new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (ok: boolean) => {
      if (!settled) {
        settled = true
        resolve(ok)
      }
    }
    const handle: ClaimLeaseHandle = { folderId, release: () => undefined }
    try {
      const donePromise = Promise.resolve(
        webLocks.request(lockName, { mode: 'shared' }, () =>
          new Promise<void>((release) => {
            handle.release = release
            getClaimLeaseHandles().set(leasedClaimId, handle)
            finish(true)
          })
        )
      )
      handle.done = donePromise
      donePromise.catch(() => {
        getClaimLeaseHandles().delete(leasedClaimId)
        finish(false)
      })
    } catch {
      finish(false)
    }
  })
  return acquired ? leasedClaimId : createUniqueToken('nl')
}

async function releaseProvisionalClaimLease(claimId: string | undefined): Promise<void> {
  if (!claimId) return
  const handles = getClaimLeaseHandles()
  const handle = handles.get(claimId)
  if (!handle) return
  handles.delete(claimId)
  handle.release()
  await handle.done?.catch(() => undefined)
}

async function releaseAllLocalLeasesForFolder(folderId: string): Promise<void> {
  const handles = getClaimLeaseHandles()
  const matching = [...handles.entries()].filter(([, h]) => h.folderId === folderId).map(([id]) => id)
  for (const id of matching) {
    await releaseProvisionalClaimLease(id)
  }
}

async function queryHeldProvisionalClaimLeases(): Promise<{
  available: boolean
  byFolder: Map<string, Set<string>>
  allClaimIds: Set<string>
}> {
  const webLocks = getQueryCapableWebLocks()
  const byFolder = new Map<string, Set<string>>()
  const allClaimIds = new Set<string>()
  if (!webLocks) return { available: false, byFolder, allClaimIds }
  try {
    const snapshot = await webLocks.query()
    for (const lock of Array.isArray(snapshot?.held) ? snapshot.held : []) {
      const parsed = typeof lock?.name === 'string' ? parseClaimLockName(lock.name) : null
      if (!parsed) continue
      allClaimIds.add(parsed.claimId)
      const set = byFolder.get(parsed.folderId) ?? new Set<string>()
      set.add(parsed.claimId)
      byFolder.set(parsed.folderId, set)
    }
    return { available: true, byFolder, allClaimIds }
  } catch {
    return { available: false, byFolder, allClaimIds }
  }
}

function createEmptyProvisionalState(): ProvisionalRootState {
  return {
    activeRoots: new Map(),
    closedClaimIds: new Set(),
    graduatedTokens: new Map(),
    supersededGradTokens: new Map()
  }
}

function getAbandonedClaimIds(): Set<string> {
  const holder = globalThis as Record<symbol, Set<string> | undefined>
  if (!(holder[ABANDONED_CLAIMS_SYMBOL] instanceof Set)) {
    holder[ABANDONED_CLAIMS_SYMBOL] = new Set<string>()
  }
  return holder[ABANDONED_CLAIMS_SYMBOL]!
}

function getMemoryProvisionalState(): ProvisionalRootState {
  const holder = globalThis as Record<symbol, ProvisionalRootState | undefined>
  const state = holder[PROVISIONAL_STATE_MEMORY_SYMBOL]
  if (
    state &&
    state.activeRoots instanceof Map &&
    state.closedClaimIds instanceof Set &&
    state.graduatedTokens instanceof Map &&
    state.supersededGradTokens instanceof Map
  ) {
    return state
  }
  const fresh = createEmptyProvisionalState()
  holder[PROVISIONAL_STATE_MEMORY_SYMBOL] = fresh
  return fresh
}

function getProvisionalStorageAreas(): ChromeStorageAreaLike[] {
  if (typeof chrome === 'undefined' || !chrome.storage) return []
  const areas: ChromeStorageAreaLike[] = []
  const sessionArea = (chrome.storage as { session?: ChromeStorageAreaLike }).session
  if (sessionArea && typeof sessionArea.get === 'function' && typeof sessionArea.set === 'function') {
    areas.push(sessionArea)
  }
  const localArea = chrome.storage.local as ChromeStorageAreaLike | undefined
  if (
    localArea &&
    localArea !== sessionArea &&
    typeof localArea.get === 'function' &&
    typeof localArea.set === 'function'
  ) {
    areas.push(localArea)
  }
  return areas
}

async function readStorageKeys(
  area: ChromeStorageAreaLike,
  keys: string[]
): Promise<Record<string, unknown>> {
  const items = await invokeChromeAsync<unknown>((cb) => area.get(keys, cb as (items: Record<string, unknown>) => void), '读取存储失败')
  return items && typeof items === 'object' ? (items as Record<string, unknown>) : {}
}

async function writeStorageKeyWithRetry(
  area: ChromeStorageAreaLike,
  key: string,
  value: unknown
): Promise<boolean> {
  const writeOnce = () =>
    invokeChromeAsync<void>((cb) => area.set({ [key]: value }, () => cb(undefined)), '写入存储失败')
  try {
    await writeOnce()
    return true
  } catch {
    try {
      await writeOnce()
      return true
    } catch {
      return false
    }
  }
}

function trimStringList(values: Iterable<string>, maxCount = MAX_STORED_TOMBSTONES): string[] {
  const unique = [...new Set([...values].map((v) => String(v ?? '').trim()).filter(Boolean))]
  return unique.length > maxCount ? unique.slice(unique.length - maxCount) : unique
}

function parseActiveRecordsInto(target: Map<string, ProvisionalRootRecord>, raw: unknown): void {
  if (!raw || typeof raw !== 'object') return
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue
    const item = value as Partial<ProvisionalRootRecord>
    const folderId = String(item.folderId ?? key).trim()
    const claimIds = Array.isArray(item.claimIds)
      ? [...new Set(item.claimIds.map((id) => String(id ?? '').trim()).filter(Boolean))]
      : []
    if (!folderId || claimIds.length === 0) continue
    target.set(folderId, {
      folderId,
      folderTitle: String(item.folderTitle ?? '').trim() || '标签页快照',
      claimIds
    })
  }
}

function parseTokenMapInto(target: Map<string, Set<string>>, raw: unknown): void {
  if (!raw || typeof raw !== 'object') return
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const folderId = String(key ?? '').trim()
    if (!folderId || !Array.isArray(value)) continue
    const tokens = value.map((t) => String(t ?? '').trim()).filter(Boolean)
    if (tokens.length === 0) continue
    const dest = target.get(folderId) ?? new Set<string>()
    for (const token of tokens) dest.add(token)
    target.set(folderId, dest)
  }
}

function normalizeStoredProvisionalState(raw: unknown): ProvisionalRootState {
  const state = createEmptyProvisionalState()
  if (!raw || typeof raw !== 'object') return state
  const obj = raw as Record<string, unknown>
  if (obj.version === 2) {
    parseActiveRecordsInto(state.activeRoots, obj.activeRoots)
    if (Array.isArray(obj.closedClaimIds)) {
      for (const id of obj.closedClaimIds) {
        const trimmed = String(id ?? '').trim()
        if (trimmed) state.closedClaimIds.add(trimmed)
      }
    }
    parseTokenMapInto(state.graduatedTokens, obj.graduatedTokens)
    parseTokenMapInto(state.supersededGradTokens, obj.supersededGradTokens)
    return state
  }
  parseActiveRecordsInto(state.activeRoots, obj)
  return state
}

function isFolderGraduated(state: ProvisionalRootState, folderId: string): boolean {
  const grad = state.graduatedTokens.get(folderId)
  if (!grad || grad.size === 0) return false
  const superseded = state.supersededGradTokens.get(folderId)
  if (!superseded || superseded.size === 0) return true
  for (const token of grad) {
    if (!superseded.has(token)) return true
  }
  return false
}

function mergeTokenMapInto(target: Map<string, Set<string>>, source: Map<string, Set<string>>): void {
  for (const [folderId, tokens] of source.entries()) {
    const dest = target.get(folderId) ?? new Set<string>()
    for (const token of tokens) dest.add(token)
    target.set(folderId, dest)
  }
}

function pruneStateAgainstLiveTree(
  state: ProvisionalRootState,
  liveTree: readonly CoordinatorBookmarkNode[] | undefined,
  keepFolderId?: string,
  fallbackGraduated?: Map<string, Set<string>>
): void {
  if (!Array.isArray(liveTree) || liveTree.length === 0) return
  const liveIds = new Set<string>()
  const stack: CoordinatorBookmarkNode[] = [...liveTree]
  while (stack.length > 0) {
    const node = stack.pop()
    if (!node) continue
    if (typeof node.id === 'string' && node.id.trim()) liveIds.add(node.id.trim())
    if (Array.isArray(node.children)) {
      for (const child of node.children) stack.push(child)
    }
  }
  if (liveIds.size === 0) return
  for (const folderId of [...state.activeRoots.keys()]) {
    if (folderId !== keepFolderId && !liveIds.has(folderId)) state.activeRoots.delete(folderId)
  }
  for (const folderId of [...state.graduatedTokens.keys()]) {
    if (folderId !== keepFolderId && !liveIds.has(folderId)) {
      state.graduatedTokens.delete(folderId)
      const fbTokens = fallbackGraduated?.get(folderId)
      if (fbTokens && fbTokens.size > 0) {
        const sup = state.supersededGradTokens.get(folderId) ?? new Set<string>()
        for (const t of fbTokens) sup.add(t)
        state.supersededGradTokens.set(folderId, sup)
      } else {
        state.supersededGradTokens.delete(folderId)
      }
    }
  }
  for (const folderId of [...state.supersededGradTokens.keys()]) {
    if (folderId !== keepFolderId && !liveIds.has(folderId) && !fallbackGraduated?.has(folderId)) {
      state.supersededGradTokens.delete(folderId)
    }
  }
}

function serializeTokenMap(map: Map<string, Set<string>>): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const [folderId, tokens] of map.entries()) {
    const list = trimStringList(tokens)
    if (list.length > 0) out[folderId] = list
  }
  return out
}

function syncMemoryFromState(state: ProvisionalRootState): void {
  const mem = getMemoryProvisionalState()
  mem.activeRoots.clear()
  for (const [folderId, rec] of state.activeRoots.entries()) {
    if (rec.claimIds.length > 0) {
      mem.activeRoots.set(folderId, { ...rec, claimIds: [...rec.claimIds] })
    }
  }
  mem.closedClaimIds.clear()
  for (const id of trimStringList(state.closedClaimIds)) mem.closedClaimIds.add(id)
  for (const [dest, src] of [
    [mem.graduatedTokens, state.graduatedTokens],
    [mem.supersededGradTokens, state.supersededGradTokens]
  ] as const) {
    dest.clear()
    for (const [folderId, tokens] of src.entries()) {
      const trimmed = trimStringList(tokens)
      if (trimmed.length > 0) dest.set(folderId, new Set(trimmed))
    }
  }
}

async function readProvisionalRootState(
  liveTree?: readonly CoordinatorBookmarkNode[],
  keepFolderId?: string
): Promise<ProvisionalRootState> {
  const merged = createEmptyProvisionalState()
  const mem = getMemoryProvisionalState()
  const rawActiveSources: Map<string, ProvisionalRootRecord>[] = [mem.activeRoots]
  for (const id of mem.closedClaimIds) merged.closedClaimIds.add(id)
  for (const id of getAbandonedClaimIds()) merged.closedClaimIds.add(id)
  mergeTokenMapInto(merged.graduatedTokens, mem.graduatedTokens)
  mergeTokenMapInto(merged.supersededGradTokens, mem.supersededGradTokens)

  const fallbackGraduated = new Map<string, Set<string>>()
  for (const area of getProvisionalStorageAreas()) {
    try {
      const items = await readStorageKeys(area, [
        PROVISIONAL_ROOTS_STORAGE_KEY,
        ABANDONED_CLAIMS_STORAGE_KEY,
        GRADUATED_ROOTS_STORAGE_KEY
      ])
      const parsed = normalizeStoredProvisionalState(items[PROVISIONAL_ROOTS_STORAGE_KEY])
      rawActiveSources.push(parsed.activeRoots)
      for (const id of parsed.closedClaimIds) merged.closedClaimIds.add(id)
      mergeTokenMapInto(merged.graduatedTokens, parsed.graduatedTokens)
      mergeTokenMapInto(merged.supersededGradTokens, parsed.supersededGradTokens)
      parseTokenMapInto(fallbackGraduated, items[GRADUATED_ROOTS_STORAGE_KEY])
      const rawAbandoned = items[ABANDONED_CLAIMS_STORAGE_KEY]
      if (Array.isArray(rawAbandoned)) {
        for (const id of rawAbandoned) {
          const trimmed = String(id ?? '').trim()
          if (trimmed) merged.closedClaimIds.add(trimmed)
        }
      }
    } catch {
      // Continue merging remaining storage areas, memory, and Web Locks
    }
  }
  mergeTokenMapInto(merged.graduatedTokens, fallbackGraduated)

  const heldLeases = await queryHeldProvisionalClaimLeases()
  const combinedTitles = new Map<string, string>()
  const combinedClaims = new Map<string, Set<string>>()

  for (const sourceMap of rawActiveSources) {
    for (const [folderId, rec] of sourceMap.entries()) {
      if (!combinedTitles.has(folderId) && rec.folderTitle) {
        combinedTitles.set(folderId, rec.folderTitle)
      }
      const set = combinedClaims.get(folderId) ?? new Set<string>()
      for (const claimId of rec.claimIds) set.add(claimId)
      combinedClaims.set(folderId, set)
    }
  }

  if (heldLeases.available) {
    for (const [folderId, leaseIds] of heldLeases.byFolder.entries()) {
      const set = combinedClaims.get(folderId) ?? new Set<string>()
      for (const claimId of leaseIds) set.add(claimId)
      combinedClaims.set(folderId, set)
    }
  }

  for (const [folderId, claimSet] of combinedClaims.entries()) {
    if (isFolderGraduated(merged, folderId)) continue
    const liveClaimIds: string[] = []
    for (const claimId of claimSet) {
      if (merged.closedClaimIds.has(claimId)) continue
      if (heldLeases.available && claimId.startsWith('wl-') && !heldLeases.allClaimIds.has(claimId)) {
        merged.closedClaimIds.add(claimId)
        continue
      }
      liveClaimIds.push(claimId)
    }
    if (liveClaimIds.length > 0) {
      merged.activeRoots.set(folderId, {
        folderId,
        folderTitle: combinedTitles.get(folderId) || '标签页快照',
        claimIds: liveClaimIds
      })
    }
  }

  pruneStateAgainstLiveTree(merged, liveTree, keepFolderId, fallbackGraduated)
  return merged
}

async function writeProvisionalRootState(state: ProvisionalRootState): Promise<void> {
  syncMemoryFromState(state)
  const activeRoots: Record<string, ProvisionalRootRecord> = {}
  for (const [folderId, rec] of state.activeRoots.entries()) {
    if (rec.claimIds.length > 0) {
      activeRoots[folderId] = {
        folderId: rec.folderId,
        folderTitle: rec.folderTitle,
        claimIds: [...new Set(rec.claimIds)]
      }
    }
  }
  const serialized: SerializedProvisionalRootStateV2 = {
    version: 2,
    activeRoots,
    closedClaimIds: trimStringList(state.closedClaimIds),
    graduatedTokens: serializeTokenMap(state.graduatedTokens),
    supersededGradTokens: serializeTokenMap(state.supersededGradTokens)
  }
  for (const area of getProvisionalStorageAreas()) {
    await writeStorageKeyWithRetry(area, PROVISIONAL_ROOTS_STORAGE_KEY, serialized)
  }
}

async function persistAbandonedClaimId(claimId: string): Promise<void> {
  const normalized = String(claimId ?? '').trim()
  if (!normalized) return
  getAbandonedClaimIds().add(normalized)
  getMemoryProvisionalState().closedClaimIds.add(normalized)
  for (const area of getProvisionalStorageAreas()) {
    let existing: string[] = []
    try {
      const items = await readStorageKeys(area, [ABANDONED_CLAIMS_STORAGE_KEY])
      const raw = items[ABANDONED_CLAIMS_STORAGE_KEY]
      if (Array.isArray(raw)) existing = raw.map((id) => String(id ?? '').trim()).filter(Boolean)
    } catch {
      existing = []
    }
    await writeStorageKeyWithRetry(area, ABANDONED_CLAIMS_STORAGE_KEY, trimStringList([...existing, normalized]))
  }
}

async function persistGraduatedRootFallback(folderId: string): Promise<void> {
  const normalized = String(folderId ?? '').trim()
  if (!normalized) return
  const gradToken = createUniqueToken('grad')
  const mem = getMemoryProvisionalState()
  const existing = mem.activeRoots.get(normalized)
  if (existing) {
    for (const id of existing.claimIds) mem.closedClaimIds.add(id)
    mem.activeRoots.delete(normalized)
  }
  const gradSet = mem.graduatedTokens.get(normalized) ?? new Set<string>()
  gradSet.add(gradToken)
  mem.graduatedTokens.set(normalized, gradSet)
  for (const area of getProvisionalStorageAreas()) {
    const existingMap = new Map<string, Set<string>>()
    try {
      const items = await readStorageKeys(area, [GRADUATED_ROOTS_STORAGE_KEY])
      parseTokenMapInto(existingMap, items[GRADUATED_ROOTS_STORAGE_KEY])
    } catch {
      // Ignore read failure and still write current token
    }
    const tokens = existingMap.get(normalized) ?? new Set<string>()
    tokens.add(gradToken)
    existingMap.set(normalized, tokens)
    const entries = [...existingMap.entries()].slice(-MAX_STORED_TOMBSTONES)
    const serialized: Record<string, string[]> = {}
    for (const [id, set] of entries) serialized[id] = trimStringList(set, 16)
    await writeStorageKeyWithRetry(area, GRADUATED_ROOTS_STORAGE_KEY, serialized)
  }
}

export async function registerOrJoinProvisionalRootInLock(
  folderId: string,
  folderTitle: string,
  createdNow: boolean,
  liveTree?: readonly CoordinatorBookmarkNode[]
): Promise<ProvisionalRootClaim | null> {
  const normalizedId = String(folderId ?? '').trim()
  if (!normalizedId) return null
  const normalizedTitle = String(folderTitle ?? '').trim() || '标签页快照'
  const state = await readProvisionalRootState(liveTree, normalizedId)
  const existing = state.activeRoots.get(normalizedId)
  if (!createdNow && (!existing || isFolderGraduated(state, normalizedId))) {
    return null
  }
  const claimId = await acquireProvisionalClaimLease(normalizedId)
  if (createdNow) {
    const priorGrad = state.graduatedTokens.get(normalizedId)
    if (priorGrad && priorGrad.size > 0) {
      const superseded = state.supersededGradTokens.get(normalizedId) ?? new Set<string>()
      for (const token of priorGrad) superseded.add(token)
      state.supersededGradTokens.set(normalizedId, superseded)
      state.graduatedTokens.delete(normalizedId)
    }
    if (existing) {
      for (const oldClaimId of existing.claimIds) state.closedClaimIds.add(oldClaimId)
    }
    state.activeRoots.set(normalizedId, {
      folderId: normalizedId,
      folderTitle: normalizedTitle,
      claimIds: [claimId]
    })
  } else if (existing) {
    existing.claimIds = [...new Set([...existing.claimIds, claimId])]
    existing.folderTitle = normalizedTitle
    state.activeRoots.set(normalizedId, existing)
  }
  await writeProvisionalRootState(state)
  return { folderId: normalizedId, folderTitle: normalizedTitle, claimId }
}

export async function confirmProvisionalRootInLock(
  folderId: string,
  claimId?: string
): Promise<void> {
  const normalizedId = String(folderId ?? '').trim()
  if (!normalizedId) return
  if (claimId) await releaseProvisionalClaimLease(claimId)
  await releaseAllLocalLeasesForFolder(normalizedId)
  const state = await readProvisionalRootState()
  if (claimId) state.closedClaimIds.add(claimId)
  const existing = state.activeRoots.get(normalizedId)
  if (existing) {
    for (const id of existing.claimIds) state.closedClaimIds.add(id)
    state.activeRoots.delete(normalizedId)
  }
  const gradSet = state.graduatedTokens.get(normalizedId) ?? new Set<string>()
  gradSet.add(createUniqueToken('grad'))
  state.graduatedTokens.set(normalizedId, gradSet)
  await writeProvisionalRootState(state)
}

export async function confirmTabSessionsRootClaim(
  claim: ProvisionalRootClaim | null | undefined,
  explicitFolderId?: string | null,
  explicitFolderTitle?: string
): Promise<void> {
  const folderId = String(claim?.folderId || explicitFolderId || '').trim()
  if (!folderId) return
  const folderTitle = String(claim?.folderTitle || explicitFolderTitle || '').trim() || '标签页快照'
  try {
    await withTabSessionsRootLock(() => confirmProvisionalRootInLock(folderId, claim?.claimId))
  } catch (error) {
    await persistGraduatedRootFallback(folderId)
    console.warn(`[Curator] 确认标签页快照根目录「${folderTitle}」转正失败`, error)
  } finally {
    if (claim?.claimId) await releaseProvisionalClaimLease(claim.claimId)
  }
}

export async function releaseProvisionalClaimWithoutDeleting(
  claim: ProvisionalRootClaim | null | undefined
): Promise<void> {
  if (!claim?.folderId) return
  await releaseProvisionalClaimLease(claim.claimId)
  try {
    await withTabSessionsRootLock(async () => {
      const state = await readProvisionalRootState()
      state.closedClaimIds.add(claim.claimId)
      const record = state.activeRoots.get(claim.folderId)
      if (record) {
        const remaining = record.claimIds.filter((id) => id !== claim.claimId)
        if (remaining.length === 0) {
          state.activeRoots.delete(claim.folderId)
        } else {
          state.activeRoots.set(claim.folderId, { ...record, claimIds: remaining })
        }
      }
      await writeProvisionalRootState(state)
    })
  } catch (error) {
    await persistAbandonedClaimId(claim.claimId)
    console.warn(`[Curator] 释放标签页快照根目录「${claim.folderTitle}」临时占用失败`, error)
  }
}

export function canReadBookmarkTree(deps: Pick<EmptyFolderCleanupDeps, 'getBookmarkTree'>): boolean {
  return (
    typeof deps.getBookmarkTree === 'function' ||
    (typeof chrome !== 'undefined' && typeof chrome.bookmarks?.getTree === 'function')
  )
}

export async function readBookmarkTreeForSessions(
  deps: Pick<EmptyFolderCleanupDeps, 'getBookmarkTree'>
): Promise<readonly CoordinatorBookmarkNode[]> {
  if (typeof deps.getBookmarkTree === 'function') {
    const nodes = await deps.getBookmarkTree()
    return Array.isArray(nodes) ? nodes : []
  }
  if (typeof chrome !== 'undefined' && typeof chrome.bookmarks?.getTree === 'function') {
    const nodes = await invokeChromeAsync<CoordinatorBookmarkNode[]>(
      (cb) => chrome.bookmarks.getTree(cb),
      '读取书签目录失败'
    )
    return Array.isArray(nodes) ? nodes : []
  }
  return []
}

export function findBookmarkNodeInTreeById(
  nodes: readonly CoordinatorBookmarkNode[],
  targetId: string
): CoordinatorBookmarkNode | null {
  const normalized = String(targetId ?? '').trim()
  if (!normalized) return null
  const stack: CoordinatorBookmarkNode[] = [...nodes]
  while (stack.length > 0) {
    const node = stack.pop()
    if (!node) continue
    if (String(node.id ?? '').trim() === normalized) return node
    if (Array.isArray(node.children)) {
      for (const child of node.children) stack.push(child)
    }
  }
  return null
}

function isBookmarkNotFoundError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /not found|can't find|cannot find|no bookmark|不存在|找不到/i.test(message)
}

function isBookmarkNotEmptyError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /not empty|non-empty|cannot remove a non-empty|非空/i.test(message)
}

function countRemainingChildren(
  node: CoordinatorBookmarkNode,
  ignoreRemovedChildIds?: readonly string[]
): number {
  const children = Array.isArray(node.children) ? node.children : []
  if (!ignoreRemovedChildIds?.length) return children.length
  const ignored = new Set(ignoreRemovedChildIds.map((id) => String(id ?? '').trim()).filter(Boolean))
  if (ignored.size === 0) return children.length
  return children.filter((child) => {
    const childId = String(child.id ?? '').trim()
    return !childId || !ignored.has(childId)
  }).length
}

function hasLiveTreeEvidence(
  tree: readonly CoordinatorBookmarkNode[],
  anchorIds?: readonly (string | undefined)[]
): boolean {
  if (!Array.isArray(tree) || tree.length === 0 || !anchorIds?.length) return false
  return anchorIds.some((id) => {
    const normalized = String(id ?? '').trim()
    return Boolean(normalized && findBookmarkNodeInTreeById(tree, normalized))
  })
}

async function inspectFolderStateAfterCleanupError(
  folderId: string,
  cleanupError: unknown,
  deps: EmptyFolderCleanupDeps,
  context: EmptyFolderCleanupContext = {}
): Promise<'missing' | 'non-empty' | 'empty' | 'unknown'> {
  if (isBookmarkNotFoundError(cleanupError)) return 'missing'
  if (isBookmarkNotEmptyError(cleanupError)) return 'non-empty'
  if (canReadBookmarkTree(deps)) {
    try {
      const tree = await readBookmarkTreeForSessions(deps)
      const node = findBookmarkNodeInTreeById(tree, folderId)
      if (!node) {
        if (hasLiveTreeEvidence(tree, context.liveTreeAnchorIds)) return 'missing'
      } else {
        return countRemainingChildren(node, context.ignoreRemovedChildIds) > 0 ? 'non-empty' : 'empty'
      }
    } catch {
      // Fall back to unknown below
    }
  }
  return 'unknown'
}

export async function cleanupEmptyBookmarkFolder(
  folderId: string,
  folderTitle: string,
  deps: EmptyFolderCleanupDeps,
  context: EmptyFolderCleanupContext = {}
): Promise<EmptyFolderCleanupResult> {
  const normalizedFolderId = String(folderId ?? '').trim()
  const normalizedTitle = String(folderTitle ?? '').trim() || '未命名文件夹'
  if (!normalizedFolderId) return { status: 'cleaned', folderTitle: normalizedTitle }

  if (canReadBookmarkTree(deps)) {
    try {
      const tree = await readBookmarkTreeForSessions(deps)
      const node = findBookmarkNodeInTreeById(tree, normalizedFolderId)
      if (node && countRemainingChildren(node, context.ignoreRemovedChildIds) > 0) {
        return { status: 'non-empty', folderTitle: normalizedTitle }
      }
    } catch (treeReadError) {
      console.warn(
        `[Curator] 清理空书签目录「${normalizedTitle}」前读取目录树失败，继续通过非递归接口尝试清理`,
        treeReadError
      )
    }
  }

  try {
    if (typeof deps.removeBookmark === 'function') {
      await deps.removeBookmark(normalizedFolderId)
      return { status: 'cleaned', folderTitle: normalizedTitle }
    }
    if (typeof chrome !== 'undefined' && typeof chrome.bookmarks?.remove === 'function') {
      await invokeChromeAsync<void>(
        (cb) => chrome.bookmarks.remove(normalizedFolderId, () => cb(undefined)),
        '删除书签目录失败'
      )
      return { status: 'cleaned', folderTitle: normalizedTitle }
    }
    throw new Error('当前环境缺少安全删除空书签目录接口')
  } catch (cleanupError) {
    const state = await inspectFolderStateAfterCleanupError(normalizedFolderId, cleanupError, deps, context)
    if (state === 'missing') return { status: 'cleaned', folderTitle: normalizedTitle }
    if (state === 'non-empty') return { status: 'non-empty', folderTitle: normalizedTitle }
    console.warn(`[Curator] 清理空书签目录「${normalizedTitle}」失败`, cleanupError)
    return { status: 'failed', folderTitle: normalizedTitle, error: cleanupError }
  }
}

export async function rollbackProvisionalRootClaimInLock(
  claim: ProvisionalRootClaim,
  deps: EmptyFolderCleanupDeps,
  context: EmptyFolderCleanupContext = {}
): Promise<EmptyFolderCleanupResult> {
  await releaseProvisionalClaimLease(claim.claimId)
  const state = await readProvisionalRootState()
  state.closedClaimIds.add(claim.claimId)
  if (isFolderGraduated(state, claim.folderId)) {
    state.activeRoots.delete(claim.folderId)
    await writeProvisionalRootState(state)
    return { status: 'non-empty', folderTitle: claim.folderTitle }
  }
  const record = state.activeRoots.get(claim.folderId)
  const remainingClaims = record ? record.claimIds.filter((id) => id !== claim.claimId) : []
  if (remainingClaims.length > 0) {
    state.activeRoots.set(claim.folderId, {
      folderId: claim.folderId,
      folderTitle: record!.folderTitle,
      claimIds: remainingClaims
    })
    await writeProvisionalRootState(state)
    return { status: 'non-empty', folderTitle: claim.folderTitle }
  }
  state.activeRoots.delete(claim.folderId)
  await writeProvisionalRootState(state)
  return cleanupEmptyBookmarkFolder(claim.folderId, claim.folderTitle, deps, context)
}

export async function rollbackTabSessionsRootClaim(
  claim: ProvisionalRootClaim | null | undefined,
  deps: EmptyFolderCleanupDeps,
  context: EmptyFolderCleanupContext = {}
): Promise<EmptyFolderCleanupResult> {
  if (!claim?.folderId) {
    return { status: 'cleaned', folderTitle: claim?.folderTitle || '标签页快照' }
  }
  try {
    return await withTabSessionsRootLock(() =>
      rollbackProvisionalRootClaimInLock(claim, deps, context)
    )
  } catch (lockError) {
    await releaseProvisionalClaimLease(claim.claimId)
    await persistAbandonedClaimId(claim.claimId)
    const state = await inspectFolderStateAfterCleanupError(claim.folderId, lockError, deps, context)
    if (state === 'missing') return { status: 'cleaned', folderTitle: claim.folderTitle }
    if (state === 'non-empty') return { status: 'non-empty', folderTitle: claim.folderTitle }
    console.warn(`[Curator] 清理空书签目录「${claim.folderTitle}」失败`, lockError)
    return { status: 'failed', folderTitle: claim.folderTitle, error: lockError }
  }
}

export function appendCleanupFailureToError(
  originalError: unknown,
  failures: readonly (string | CleanupFailureDetail)[]
): Error {
  const formattedEntries: string[] = []
  const seenTitles = new Set<string>()
  for (const item of failures) {
    const title = String(typeof item === 'string' ? item : item?.title ?? '').trim()
    if (!title || seenTitles.has(title)) continue
    seenTitles.add(title)
    const rawReason =
      typeof item === 'string'
        ? ''
        : item.error instanceof Error
          ? item.error.message.trim()
          : item.error !== undefined && item.error !== null
            ? String(item.error).trim()
            : ''
    formattedEntries.push(rawReason ? `「${title}」（${rawReason}）` : `「${title}」`)
  }
  const baseMessage =
    originalError instanceof Error && originalError.message.trim()
      ? originalError.message.trim()
      : String(originalError || '保存标签页快照失败')
  if (formattedEntries.length === 0) {
    return originalError instanceof Error ? originalError : new Error(baseMessage)
  }
  return new Error(
    `${baseMessage}（未能清理空目录：${formattedEntries.join('、')}，请手动检查书签目录）`,
    { cause: originalError }
  )
}
