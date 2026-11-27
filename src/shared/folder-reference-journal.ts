import { normalizeFolderIds } from '../newtab/folder-settings.js'
import { getBookmarkTree } from './bookmarks-api.js'
import { ROOT_ID } from './constants.js'
import { normalizeRecentTargetFolderIds } from './folder-recommendations.js'
import { NEWTAB_BOOKMARK_PREBOOT_LOCAL_KEY } from './newtab-privacy-mirror.js'
import { getLocalStorage, setLocalStorage, withLocalStorageTransaction } from './storage.js'

export const FOLDER_CLEANUP_REDIRECT_JOURNAL_KEY = 'curatorBookmarkFolderRedirectJournal'
export const MAX_FOLDER_REDIRECT_JOURNAL_ENTRIES = 128

const failedJournalMirrorByStorage = new WeakMap<object, FolderRedirectJournalState>()

export interface FolderReferenceMapping { fromFolderId: string; toFolderId: string | null }
export interface FolderReferenceIgnoreEntrySnapshot { folderId: string; title: string; path: string; createdAt: number }
export interface FolderReferenceIgnoreRulesPayload { bookmarks: unknown[]; domains: unknown[]; folders: FolderReferenceIgnoreEntrySnapshot[]; [key: string]: unknown }

export interface FolderRedirectPendingFallback {
  selectedBeforeSequence?: string[]
  selectedFallbackId?: string | null
  selectedOmitted?: boolean
  recentBeforeSequence?: string[]
  ignoreEntry?: FolderReferenceIgnoreEntrySnapshot
  ignoreBeforeSequence?: FolderReferenceIgnoreEntrySnapshot[]
}

export interface FolderRedirectJournalEntry {
  fromFolderId: string
  rawToFolderId: string | null
  resolvedToFolderId: string | null
  compensatedByHopId?: string
  touchedStores?: { newTab?: boolean; recent?: boolean; ignore?: boolean }
  keepTargetOnStepBack?: { newTab?: boolean; recent?: boolean; ignore?: boolean }
  originSequences?: {
    selected?: string[]
    recent?: string[]
    ignore?: FolderReferenceIgnoreEntrySnapshot[]
  }
  ignoreCreatedAt?: number
  pendingFallback?: FolderRedirectPendingFallback
  updatedAt: number
}

export interface FolderRedirectJournalState {
  entries: FolderRedirectJournalEntry[]
  recreatedAliases: Record<string, string>
}

export interface FolderReferenceRetryStores {
  newTab: boolean
  recent: boolean
  ignore: boolean
  journal: boolean
}

export interface FolderReferenceMigrationSnapshot {
  createdAt: number
  mappings: FolderReferenceMapping[]
  usedNewTabDefaultFallback: boolean
  newTabSelectionOmittedAfter?: boolean
  pendingRecreatedFolderIdMap?: Record<string, string>
  retryStores?: FolderReferenceRetryStores
  before: { hasNewTabFolderSettings: boolean; newTabSelectedFolderIds: string[]; recentTargetFolderIds: string[]; hasIgnoreRules: boolean; ignoreFolders: FolderReferenceIgnoreEntrySnapshot[] }
  after: { newTabSelectedFolderIds: string[]; recentTargetFolderIds: string[]; ignoreFolders: FolderReferenceIgnoreEntrySnapshot[] }
  changedStores: { newTabFolderSettings: boolean; recentTargetFolderIds: boolean; ignoreRules: boolean }
}

export interface MigrateFolderReferencesOptions {
  mappings: readonly FolderReferenceMapping[]
  rootNode?: chrome.bookmarks.BookmarkTreeNode | null
  preOperationRecentTargetFolderIds?: readonly string[]
  preOperationRecentReadError?: string
}

export interface MigrateFolderReferencesResult {
  changed: boolean
  updatedNewTabSourceCount: number
  usedNewTabDefaultFallback: boolean
  updatedRecentFolderCount: number
  updatedIgnoreFolderCount: number
  nextIgnoreRules?: FolderReferenceIgnoreRulesPayload
  snapshot: FolderReferenceMigrationSnapshot | null
  errors: string[]
}

export interface RestoreFolderReferencesAfterUndoOptions {
  snapshot: FolderReferenceMigrationSnapshot | null | undefined
  recreatedFolderIdMap: ReadonlyMap<string, string> | Readonly<Record<string, string>>
  rootNode?: chrome.bookmarks.BookmarkTreeNode | null
}

export interface RestoreFolderReferencesAfterUndoResult {
  changed: boolean
  restoredNewTabSourceCount: number
  restoredRecentFolderCount: number
  restoredIgnoreFolderCount: number
  nextIgnoreRules?: FolderReferenceIgnoreRulesPayload
  remainingSnapshot: FolderReferenceMigrationSnapshot | null
  errors: string[]
}

export const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value))

export const stringArraysEqual = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((item, index) => item === right[index])

export const ignoreFolderArraysEqual = (
  left: readonly FolderReferenceIgnoreEntrySnapshot[],
  right: readonly FolderReferenceIgnoreEntrySnapshot[]
): boolean =>
  left.length === right.length &&
  left.every((a, i) => {
    const b = right[i]
    return a.folderId === b.folderId && a.title === b.title && a.path === b.path && a.createdAt === b.createdAt
  })

function resolveLocalStorage(): Storage | null {
  try { return typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage ? globalThis.localStorage : null } catch { return null }
}

function getStorageLocalHandle(): object | null {
  const local = (globalThis as { chrome?: typeof chrome }).chrome?.storage?.local
  return local && typeof local === 'object' ? (local as object) : null
}

export function formatCleanupError(label: string, error: unknown): string {
  const detail = error instanceof Error && error.message.trim() ? error.message.trim() : String(error || '未知错误')
  return label + '：' + detail
}

export function normalizeIgnoreFolderEntries(rawFolders: unknown): FolderReferenceIgnoreEntrySnapshot[] {
  if (!Array.isArray(rawFolders)) return []
  const seen = new Set<string>()
  const entries: FolderReferenceIgnoreEntrySnapshot[] = []
  for (const raw of rawFolders) {
    if (!isPlainRecord(raw)) continue
    const folderId = String(raw.folderId || '').trim()
    if (!folderId || seen.has(folderId)) continue
    seen.add(folderId)
    const createdAt = Number(raw.createdAt)
    entries.push({
      folderId,
      title: String(raw.title || '未命名文件夹').trim() || '未命名文件夹',
      path: String(raw.path || '').trim(),
      createdAt: Number.isFinite(createdAt) && createdAt > 0 ? createdAt : Date.now()
    })
  }
  return entries
}

export function dedupeIgnoreFolderEntries(entries: readonly FolderReferenceIgnoreEntrySnapshot[]): FolderReferenceIgnoreEntrySnapshot[] {
  const seen = new Set<string>()
  return entries.filter((entry) => {
    if (!entry.folderId || seen.has(entry.folderId)) return false
    seen.add(entry.folderId)
    return true
  })
}

export function normalizeRawMappingMap(mappings: readonly FolderReferenceMapping[]): Map<string, string | null> {
  const rawMap = new Map<string, string | null>()
  for (const mapping of mappings) {
    const fromFolderId = String(mapping?.fromFolderId || '').trim()
    if (!fromFolderId || fromFolderId === ROOT_ID) continue
    const toFolderId = String(mapping?.toFolderId || '').trim()
    if (toFolderId === fromFolderId) continue
    rawMap.set(fromFolderId, toFolderId && toFolderId !== ROOT_ID ? toFolderId : null)
  }
  return rawMap
}

export function resolveTransitiveTarget(sourceId: string, rawMap: ReadonlyMap<string, string | null>): string | null {
  let current = sourceId
  const visited = new Set<string>([current])
  while (rawMap.has(current)) {
    const next = rawMap.get(current) ?? null
    if (!next || visited.has(next)) return null
    visited.add(next)
    current = next
  }
  return current === sourceId ? null : current
}

function normalizeJournalEntry(item: unknown): FolderRedirectJournalEntry | null {
  if (!isPlainRecord(item)) return null
  const fromFolderId = String(item.fromFolderId || '').trim()
  if (!fromFolderId || fromFolderId === ROOT_ID) return null
  const rawRawTo = String(item.rawToFolderId ?? item.toFolderId ?? '').trim()
  const rawToFolderId = rawRawTo && rawRawTo !== ROOT_ID && rawRawTo !== fromFolderId ? rawRawTo : null
  const rawResolved = String(item.resolvedToFolderId ?? item.toFolderId ?? '').trim()
  const resolvedToFolderId = rawResolved && rawResolved !== ROOT_ID && rawResolved !== fromFolderId ? rawResolved : null
  const updatedAt = Number(item.updatedAt)
  const entry: FolderRedirectJournalEntry = {
    fromFolderId,
    rawToFolderId,
    resolvedToFolderId,
    updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? updatedAt : 0
  }
  if (typeof item.compensatedByHopId === 'string' && item.compensatedByHopId.trim()) {
    entry.compensatedByHopId = item.compensatedByHopId.trim()
  }
  if (isPlainRecord(item.touchedStores)) {
    entry.touchedStores = {
      ...(item.touchedStores.newTab === true ? { newTab: true } : {}),
      ...(item.touchedStores.recent === true ? { recent: true } : {}),
      ...(item.touchedStores.ignore === true ? { ignore: true } : {})
    }
  }
  if (isPlainRecord(item.keepTargetOnStepBack)) {
    entry.keepTargetOnStepBack = {
      ...(item.keepTargetOnStepBack.newTab === true ? { newTab: true } : {}),
      ...(item.keepTargetOnStepBack.recent === true ? { recent: true } : {}),
      ...(item.keepTargetOnStepBack.ignore === true ? { ignore: true } : {})
    }
  }
  if (isPlainRecord(item.originSequences)) {
    const seqs: NonNullable<FolderRedirectJournalEntry['originSequences']> = {}
    if (Array.isArray(item.originSequences.selected)) seqs.selected = normalizeFolderIds(item.originSequences.selected)
    if (Array.isArray(item.originSequences.recent)) seqs.recent = normalizeRecentTargetFolderIds(item.originSequences.recent)
    if (Array.isArray(item.originSequences.ignore)) seqs.ignore = normalizeIgnoreFolderEntries(item.originSequences.ignore)
    if (Object.keys(seqs).length > 0) entry.originSequences = seqs
  }
  if (typeof item.ignoreCreatedAt === 'number' && Number.isFinite(item.ignoreCreatedAt) && item.ignoreCreatedAt > 0) {
    entry.ignoreCreatedAt = item.ignoreCreatedAt
  }
  if (isPlainRecord(item.pendingFallback)) {
    const pf = item.pendingFallback
    const normalizedPf: FolderRedirectPendingFallback = {}
    if (Array.isArray(pf.selectedBeforeSequence)) normalizedPf.selectedBeforeSequence = normalizeFolderIds(pf.selectedBeforeSequence)
    if (typeof pf.selectedFallbackId === 'string' && pf.selectedFallbackId.trim()) normalizedPf.selectedFallbackId = pf.selectedFallbackId.trim()
    else if (pf.selectedFallbackId === null) normalizedPf.selectedFallbackId = null
    if (pf.selectedOmitted === true) normalizedPf.selectedOmitted = true
    if (Array.isArray(pf.recentBeforeSequence)) normalizedPf.recentBeforeSequence = normalizeRecentTargetFolderIds(pf.recentBeforeSequence)
    if (isPlainRecord(pf.ignoreEntry)) {
      const normalized = normalizeIgnoreFolderEntries([pf.ignoreEntry])[0]
      if (normalized) normalizedPf.ignoreEntry = normalized
    }
    if (Array.isArray(pf.ignoreBeforeSequence)) {
      normalizedPf.ignoreBeforeSequence = normalizeIgnoreFolderEntries(pf.ignoreBeforeSequence)
    }
    if (Object.keys(normalizedPf).length > 0) entry.pendingFallback = normalizedPf
  }
  return entry
}

export function normalizeRedirectJournalState(raw: unknown): FolderRedirectJournalState {
  const rawEntries = Array.isArray(raw) ? raw : (isPlainRecord(raw) && Array.isArray(raw.entries) ? raw.entries : [])
  const byFrom = new Map<string, FolderRedirectJournalEntry>()
  for (const item of rawEntries) {
    const entry = normalizeJournalEntry(item)
    if (entry) byFrom.set(entry.fromFolderId, entry)
  }
  const recreatedAliases: Record<string, string> = {}
  if (isPlainRecord(raw) && isPlainRecord(raw.recreatedAliases)) {
    const pairs = Object.entries(raw.recreatedAliases).slice(-MAX_FOLDER_REDIRECT_JOURNAL_ENTRIES)
    for (const [origId, newId] of pairs) {
      const from = String(origId || '').trim()
      const to = String(newId || '').trim()
      if (from && to && to !== ROOT_ID && from !== to) recreatedAliases[from] = to
    }
  }
  const storageHandle = getStorageLocalHandle()
  const mirror = storageHandle ? failedJournalMirrorByStorage.get(storageHandle) : undefined
  if (mirror) {
    for (const mEntry of mirror.entries) {
      const existing = byFrom.get(mEntry.fromFolderId)
      if (!existing || mEntry.updatedAt >= existing.updatedAt) byFrom.set(mEntry.fromFolderId, mEntry)
    }
    for (const [origId, newId] of Object.entries(mirror.recreatedAliases)) {
      if (!recreatedAliases[origId]) recreatedAliases[origId] = newId
    }
  }
  return {
    entries: Array.from(byFrom.values()).slice(-MAX_FOLDER_REDIRECT_JOURNAL_ENTRIES),
    recreatedAliases
  }
}

export function capRecreatedAliases(aliases: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(aliases).slice(-MAX_FOLDER_REDIRECT_JOURNAL_ENTRIES))
}

export async function persistRedirectJournalState(
  state: FolderRedirectJournalState,
  transaction: Parameters<Parameters<typeof withLocalStorageTransaction>[0]>[0]
): Promise<string | null> {
  const payload: FolderRedirectJournalState = {
    entries: state.entries.slice(-MAX_FOLDER_REDIRECT_JOURNAL_ENTRIES),
    recreatedAliases: capRecreatedAliases(state.recreatedAliases)
  }
  const storageHandle = getStorageLocalHandle()
  try {
    await setLocalStorage({ [FOLDER_CLEANUP_REDIRECT_JOURNAL_KEY]: payload }, { transaction })
    if (storageHandle) failedJournalMirrorByStorage.delete(storageHandle)
    return null
  } catch (error) {
    if (storageHandle) failedJournalMirrorByStorage.set(storageHandle, payload)
    const message = formatCleanupError('更新目录引用迁移记录失败', error)
    console.warn('[Curator] ' + message, error)
    return message
  }
}

export async function readRecreatedFolderAliasesFromJournal(): Promise<Record<string, string>> {
  const storageApi = (globalThis as { chrome?: typeof chrome }).chrome?.storage?.local
  if (!storageApi || typeof storageApi.get !== 'function') return {}
  try {
    const stored = await getLocalStorage<Record<string, unknown>>(FOLDER_CLEANUP_REDIRECT_JOURNAL_KEY)
    return normalizeRedirectJournalState(stored[FOLDER_CLEANUP_REDIRECT_JOURNAL_KEY]).recreatedAliases
  } catch (error) {
    const message = formatCleanupError('读取重建目录别名记录失败', error)
    console.warn('[Curator] ' + message, error)
    throw new Error(message)
  }
}

export function collectTargetAndDescendantFolderIds(
  rootNode: chrome.bookmarks.BookmarkTreeNode | null,
  targetIds: ReadonlySet<string>
): Set<string> {
  const ids = new Set<string>(targetIds)
  if (!rootNode || !targetIds.size) return ids
  const walk = (node: chrome.bookmarks.BookmarkTreeNode, insideTarget: boolean): void => {
    if (node.url) return
    const id = String(node.id || '').trim()
    const active = insideTarget || (Boolean(id) && targetIds.has(id))
    if (active && id && id !== ROOT_ID) ids.add(id)
    for (const child of node.children || []) walk(child, active)
  }
  walk(rootNode, false)
  return ids
}

export async function resolveBookmarkRootNodeDetailed(
  provided: chrome.bookmarks.BookmarkTreeNode | null | undefined
): Promise<{ rootNode: chrome.bookmarks.BookmarkTreeNode | null; error: unknown }> {
  if (provided !== undefined) return { rootNode: provided, error: null }
  try {
    const bookmarksApi = (globalThis as { chrome?: typeof chrome }).chrome?.bookmarks
    if (!bookmarksApi || typeof bookmarksApi.getTree !== 'function') return { rootNode: null, error: null }
    return { rootNode: (await getBookmarkTree())[0] ?? null, error: null }
  } catch (error) {
    console.warn('[Curator] 读取书签树以同步目录引用失败', error)
    return { rootNode: null, error }
  }
}

export function clearNewtabPrebootMirrorBestEffort(): void {
  const target = resolveLocalStorage()
  if (!target) return
  try { target.removeItem(NEWTAB_BOOKMARK_PREBOOT_LOCAL_KEY) } catch (error) { console.warn('[Curator] 清除新标签页预加载镜像失败', error) }
}

export function insertRelativeToAnchors(
  targetList: string[],
  valueToInsert: string,
  sourceSequence: readonly string[],
  sourceIndex: number,
  resolveSequenceItem: (item: string) => string | null
): void {
  for (let i = sourceIndex + 1; i < sourceSequence.length; i += 1) {
    const anchor = resolveSequenceItem(sourceSequence[i])
    const pos = anchor ? targetList.indexOf(anchor) : -1
    if (pos >= 0) { targetList.splice(pos, 0, valueToInsert); return }
  }
  for (let i = sourceIndex - 1; i >= 0; i -= 1) {
    const anchor = resolveSequenceItem(sourceSequence[i])
    const pos = anchor ? targetList.indexOf(anchor) : -1
    if (pos >= 0) { targetList.splice(pos + 1, 0, valueToInsert); return }
  }
  targetList.push(valueToInsert)
}

export function insertIgnoreRelativeToAnchors(
  targetList: FolderReferenceIgnoreEntrySnapshot[],
  entryToInsert: FolderReferenceIgnoreEntrySnapshot,
  sourceSequence: readonly FolderReferenceIgnoreEntrySnapshot[],
  sourceIndex: number
): void {
  for (let i = sourceIndex + 1; i < sourceSequence.length; i += 1) {
    const anchorId = sourceSequence[i].folderId
    const pos = targetList.findIndex((item) => item.folderId === anchorId)
    if (pos >= 0) { targetList.splice(pos, 0, entryToInsert); return }
  }
  for (let i = sourceIndex - 1; i >= 0; i -= 1) {
    const anchorId = sourceSequence[i].folderId
    const pos = targetList.findIndex((item) => item.folderId === anchorId)
    if (pos >= 0) { targetList.splice(pos + 1, 0, entryToInsert); return }
  }
  targetList.push(entryToInsert)
}

export async function persistMigratedReferencePatch(
  patchEntries: ReadonlyArray<{ key: string; label: string; value: unknown }>,
  transaction: Parameters<Parameters<typeof withLocalStorageTransaction>[0]>[0]
): Promise<{ persistedKeys: Set<string>; errors: string[] }> {
  const persistedKeys = new Set<string>()
  const errors: string[] = []
  if (!patchEntries.length) return { persistedKeys, errors }

  const combinedPayload: Record<string, unknown> = {}
  for (const entry of patchEntries) combinedPayload[entry.key] = entry.value

  try {
    await setLocalStorage(combinedPayload, { transaction })
    for (const entry of patchEntries) persistedKeys.add(entry.key)
    return { persistedKeys, errors }
  } catch (batchError) {
    if (patchEntries.length === 1) {
      const message = formatCleanupError(patchEntries[0].label + '同步失败', batchError)
      console.warn('[Curator] ' + message, batchError)
      errors.push(message)
      return { persistedKeys, errors }
    }
  }

  for (const entry of patchEntries) {
    try {
      await setLocalStorage({ [entry.key]: entry.value }, { transaction })
      persistedKeys.add(entry.key)
    } catch (entryError) {
      const message = formatCleanupError(entry.label + '同步失败', entryError)
      console.warn('[Curator] ' + message, entryError)
      errors.push(message)
    }
  }
  return { persistedKeys, errors }
}
