import { STORAGE_KEYS } from './constants.js'
import { DORMANT_RECYCLE_ID_PREFIX, finishDormantRecycle, readConfirmedRecycleView, stageDormantRecycle, syncDormantRecycle } from './dormant-recycle-journal.js'
import {
  createBookmark,
  getBookmarkById,
  getBookmarkTree,
  getFreshBookmarkSubtree,
  getFreshBookmarkTree,
  removeBookmark,
  removeBookmarkTree
} from './bookmarks-api.js'
import { findBookmarksBar, findNodeById } from './bookmark-tree.js'
import { migrateFolderReferencesAfterCleanup } from './folder-reference-sync.js'
import { loadBookmarkTagIndex, normalizeBookmarkTagRecord, restoreBookmarkTagIndexSnapshot, saveBookmarkTagIndex, type BookmarkTagIndex, type BookmarkTagRecord } from './bookmark-tags.js'
import { normalizeCustomIconEntries, prepareCustomIconReferences, setBookmarkCustomIcon } from './repositories/custom-icon-repository.js'
import {
  collectRecycleAuxiliarySnapshots,
  restoreRecycleAuxiliarySnapshot,
  rollbackRecycleAuxiliarySnapshot,
  type RecycleAuxiliaryRollbackSnapshot,
  type RecycleAuxiliarySnapshot
} from './recycle-auxiliary-snapshot.js'
import {
  getLocalStorage,
  setLocalStorage,
  withLocalStorageTransaction,
  type LocalStorageTransaction
} from './storage.js'
import {
  appendCleanupFailureToError,
  cleanupEmptyBookmarkFolder,
  type CleanupFailureDetail,
  type EmptyFolderCleanupStatus
} from './tab-session-root-coordinator.js'

export interface RecycleEntry {
  recycleId: string
  deletedAt: number
  bookmarkId?: string
  title?: string
  url?: string
  parentId?: string
  index?: number
  path?: string
  tagRecord?: BookmarkTagRecord | null
  customIcon?: string
  auxiliarySnapshot?: RecycleAuxiliarySnapshot
  /* Set while a restore is in flight so concurrent restores cannot both
     create a copy; stale claims expire after RECYCLE_RESTORE_CLAIM_MS. */
  restoringAt?: number
  [key: string]: unknown
}

export interface DeletedFolderBlueprintBookmark {
  kind: 'bookmark'
  recycleId: string
  title: string
  url: string
}

export interface DeletedFolderBlueprintFolder {
  kind: 'folder'
  folderId?: string
  title: string
  children: DeletedFolderBlueprintChild[]
}

export type DeletedFolderBlueprintChild =
  | DeletedFolderBlueprintBookmark
  | DeletedFolderBlueprintFolder

export interface DeletedFolderBlueprint {
  folderId: string
  parentId: string
  index: number
  title: string
  path: string
  children: DeletedFolderBlueprintChild[]
  recycleIds: string[]
}

export interface BatchRecycleBookmarkInput {
  bookmarkId: string
  title: string
  url: string
  parentId: string
  index: number
  path: string
}

interface BatchRecycleResult {
  deletedIds: string[]
  recycleIds: string[]
  failedCount: number
  skippedCount?: number
  readFailedCount?: number
  recycleSyncPending?: boolean
}

function observeRecycleSelection(ids: string[]) {
  const versions = new Map(ids.map(id => [id, 0]))
  const changed = (id: string) => { if (versions.has(id)) versions.set(id, versions.get(id)! + 1) }
  const bookmarks = typeof chrome !== 'undefined' ? chrome.bookmarks : undefined
  bookmarks?.onMoved?.addListener(changed)
  bookmarks?.onChanged?.addListener(changed)
  bookmarks?.onRemoved?.addListener(changed)
  return { versions, close() {
    bookmarks?.onMoved?.removeListener(changed)
    bookmarks?.onChanged?.removeListener(changed)
    bookmarks?.onRemoved?.removeListener(changed)
  } }
}

async function checkRecycleCandidate(item: { bookmarkId: string; expectedUrl: string; expectedTitle?: string; entry: { parentId: string } },
  remove: boolean, guard?: ReturnType<typeof observeRecycleSelection>): Promise<'match' | 'changed' | 'unreadable' | 'remove-failed'> {
  if (guard && !item.entry.parentId) return 'unreadable'
  for (let attempt = 0; attempt < 3; attempt++) {
    const version = guard?.versions.get(item.bookmarkId)
    let node: chrome.bookmarks.BookmarkTreeNode | null
    try { node = await getBookmarkById(item.bookmarkId) } catch { return 'unreadable' }
    if (guard && guard.versions.get(item.bookmarkId) !== version) continue
    if (!node) return 'changed'
    if (item.expectedTitle !== undefined && (node.title || '未命名书签') !== item.expectedTitle) return 'changed'
    if (guard && (node.id !== item.bookmarkId || typeof node.parentId !== 'string' || !node.parentId)) return 'unreadable'
    if (guard ? node.url !== item.expectedUrl || node.parentId !== item.entry.parentId : String(node.url || '').trim() !== item.expectedUrl) return 'changed'
    if (remove) {
      try { await removeBookmark(item.bookmarkId) } catch { return 'remove-failed' }
    }
    return 'match'
  }
  return 'unreadable'
}

const RECYCLE_RESTORE_CLAIM_MS = 2 * 60 * 1000

export const RECYCLE_DELETE_ROLLBACK_FAILED_CODE = 'recycle-delete-rollback-failed'
export const RECYCLE_RESTORE_ROLLBACK_FAILED_CODE = 'recycle-restore-rollback-failed'
export const RECYCLE_RESTORE_SOURCE_EXISTS_CODE = 'recycle-restore-source-exists'
const RECYCLE_ENTRY_MISSING_CODE = 'recycle-entry-missing'

class RecycleLifecycleError extends Error {
  constructor(
    message: string,
    readonly code: string
  ) {
    super(message)
    this.name = 'RecycleLifecycleError'
  }
}

export async function appendRecycleEntry(entry: RecycleEntry): Promise<void> {
  return appendRecycleEntries([entry])
}

export async function appendRecycleEntries(entries: RecycleEntry[]): Promise<void> {
  return withLocalStorageTransaction((transaction) =>
    appendRecycleEntriesWithoutLock(entries, transaction)
  )
}

export async function removeRecycleEntry(recycleId: string): Promise<void> {
  return removeRecycleEntries([recycleId])
}

export async function removeRecycleEntries(recycleIds: string[]): Promise<void> {
  return withLocalStorageTransaction(async transaction => {
    await syncDormantRecycle(recycleIds, transaction)
    await removeRecycleEntriesWithoutLock(recycleIds, transaction)
  })
}

export async function loadRecycleBinEntries(): Promise<RecycleEntry[]> {
  return normalizeRecycleEntries((await readConfirmedRecycleView()).entries)
}

async function readStoredRecycleBinEntries(): Promise<RecycleEntry[]> {
  const stored = await getLocalStorage<Record<string, unknown>>([STORAGE_KEYS.recycleBin])
  return normalizeRecycleEntries(stored[STORAGE_KEYS.recycleBin])
}

export async function deleteBookmarkToRecycle(
  bookmarkId: string,
  entry: RecycleEntry,
  {
    expectedUrl = ''
  }: {
    expectedUrl?: string
  } = {}
): Promise<boolean> {
  const normalizedBookmarkId = String(bookmarkId || '').trim()
  const recycleId = String(entry?.recycleId || '').trim()
  if (!normalizedBookmarkId || !recycleId) {
    throw new Error('缺少可删除的书签或回收站记录。')
  }

  return withLocalStorageTransaction(async (transaction) => {
    const [previousEntries, tags, stored, auxiliarySnapshots] = await Promise.all([
      readStoredRecycleBinEntries(),
      loadBookmarkTagIndex({ transaction }),
      getLocalStorage(STORAGE_KEYS.newTabCustomIcons),
      collectRecycleAuxiliarySnapshots([normalizedBookmarkId])
    ])
    const icon = normalizeCustomIconEntries(stored[STORAGE_KEYS.newTabCustomIcons])[normalizedBookmarkId]
    const icons = icon ? await prepareCustomIconReferences({ [normalizedBookmarkId]: icon }) : {}
    const auxiliarySnapshot = auxiliarySnapshots.get(normalizedBookmarkId)
    let recycleEntryAppended = false
    try {
      await appendRecycleEntriesWithoutLock([{
        ...entry, recycleId,
        ...(tags.records[normalizedBookmarkId] ? { tagRecord: tags.records[normalizedBookmarkId] } : {}),
        ...(icons[normalizedBookmarkId] ? { customIcon: icons[normalizedBookmarkId] } : {}),
        ...(auxiliarySnapshot ? { auxiliarySnapshot } : {})
      }], transaction)
      recycleEntryAppended = true
      const normalizedExpectedUrl = String(expectedUrl || '').trim()
      if (normalizedExpectedUrl) {
        const latestBookmark = await getBookmarkById(normalizedBookmarkId)
        if (!latestBookmark || latestBookmark.url !== normalizedExpectedUrl ||
            (entry.parentId && entry.parentId !== latestBookmark.parentId) ||
            (entry.title && entry.title !== (latestBookmark.title || '未命名书签'))) {
          await replaceRecycleEntriesWithoutLock(previousEntries, transaction)
          recycleEntryAppended = false
          return false
        }
      }
      await removeBookmark(normalizedBookmarkId)
      return true
    } catch (error) {
      if (recycleEntryAppended) {
        try {
          await replaceRecycleEntriesWithoutLock(previousEntries, transaction)
        } catch (cleanupError) {
          throw new RecycleLifecycleError(
            `${formatRecycleBinError(error)} 回收站记录自动回滚失败：` +
            `${formatRecycleBinError(cleanupError)}`,
            RECYCLE_DELETE_ROLLBACK_FAILED_CODE
          )
        }
      }
      throw error
    }
  })
}

export async function deleteBookmarksBatchToRecycle(
  items: readonly BatchRecycleBookmarkInput[],
  source = '弹窗批量删除',
  { requireSelectedParent = false, requireSelectedTitle = false }: {
    requireSelectedParent?: boolean
    requireSelectedTitle?: boolean
  } = {}
): Promise<BatchRecycleResult> {
  const normalizedItems = items.filter((item) => String(item?.bookmarkId || '').trim() && String(item?.url || '').trim())
  if (!normalizedItems.length) {
    return { deletedIds: [], failedCount: 0, recycleIds: [] }
  }

  const deletedAt = Date.now()
  const prepared = normalizedItems.map((item, position) => {
    const bookmarkId = String(item.bookmarkId).trim()
    const prefix = requireSelectedParent ? DORMANT_RECYCLE_ID_PREFIX : 'recycle-'
    const recycleId = `${prefix}${bookmarkId}-${deletedAt}-${position}-${Math.random().toString(16).slice(2, 8)}`
    return {
      bookmarkId,
      expectedUrl: String(item.url || '').trim(),
      expectedTitle: requireSelectedTitle ? item.title || '未命名书签' : undefined,
      entry: {
        recycleId,
        bookmarkId,
        title: item.title || '未命名书签',
        url: item.url,
        parentId: String(item.parentId || ''),
        index: Number.isFinite(Number(item.index)) ? Math.trunc(Number(item.index)) : 0,
        path: item.path || '',
        source,
        deletedAt
      } satisfies RecycleEntry
    }
  })

  const execute = async (transaction: LocalStorageTransaction, guard?: ReturnType<typeof observeRecycleSelection>) => {
    const deletedIds: string[] = []
    const succeededRecycleIds: string[] = []
    let failedCount = 0
    let skippedCount = 0
    let readFailedCount = 0
    const receipt = (): BatchRecycleResult => ({ deletedIds, recycleIds: succeededRecycleIds, failedCount,
      ...(guard && { skippedCount, readFailedCount }) })
    const notDeleted = (reason: 'changed' | 'unreadable' | 'remove-failed') => {
      if (guard && reason === 'changed') skippedCount++
      else { failedCount++; if (reason === 'unreadable') readFailedCount++ }
    }
    let candidates = prepared
    if (guard) {
      candidates = []
      for (const item of prepared) {
        const state = await checkRecycleCandidate(item, false, guard)
        if (state === 'match') candidates.push(item)
        else notDeleted(state)
      }
      if (!candidates.length) return receipt()
    }
    const [previousEntries, tags, stored, auxiliarySnapshots] = await Promise.all([
      readStoredRecycleBinEntries(),
      loadBookmarkTagIndex({ transaction }),
      getLocalStorage(STORAGE_KEYS.newTabCustomIcons),
      collectRecycleAuxiliarySnapshots(candidates.map((item) => item.bookmarkId))
    ])
    const customIcons = normalizeCustomIconEntries(stored[STORAGE_KEYS.newTabCustomIcons])
    const iconMap: Record<string, string> = {}
    for (const item of candidates) {
      const icon = customIcons[item.bookmarkId]
      if (icon) iconMap[item.bookmarkId] = icon
    }
    const preparedIcons = Object.keys(iconMap).length ? await prepareCustomIconReferences(iconMap) : {}
    const enrichedEntries = candidates.map((item) => {
      const auxiliarySnapshot = auxiliarySnapshots.get(item.bookmarkId)
      return {
        ...item.entry,
        ...(tags.records[item.bookmarkId] ? { tagRecord: tags.records[item.bookmarkId] } : {}),
        ...(preparedIcons[item.bookmarkId] ? { customIcon: preparedIcons[item.bookmarkId] } : {}),
        ...(auxiliarySnapshot ? { auxiliarySnapshot } : {})
      }
    })

    const removeCandidates = async () => {
      const failedRecycleIds: string[] = []
      for (const item of candidates) {
        const state = await checkRecycleCandidate(item, true, guard)
        if (state === 'match') {
          deletedIds.push(item.bookmarkId)
          succeededRecycleIds.push(item.entry.recycleId)
        } else {
          notDeleted(state)
          failedRecycleIds.push(item.entry.recycleId)
        }
      }

      return failedRecycleIds
    }

    if (guard) {
      const batchId = await stageDormantRecycle(enrichedEntries, transaction)
      await removeCandidates()
      const synced = await finishDormantRecycle(batchId, succeededRecycleIds, transaction)
      return { ...receipt(), ...(!synced && { recycleSyncPending: true }) }
    }

    let entriesAppended = false
    try {
      await appendRecycleEntriesWithoutLock(enrichedEntries, transaction)
      entriesAppended = true
      const failedRecycleIds = await removeCandidates()
      if (!deletedIds.length) {
        await replaceRecycleEntriesWithoutLock(previousEntries, transaction)
        entriesAppended = false
        throw new Error('选中的书签均已变化或无法删除，已取消本次批量删除。')
      }

      if (failedRecycleIds.length) {
        await removeRecycleEntriesWithoutLock(failedRecycleIds, transaction)
      }

      return receipt()
    } catch (error) {
      if (entriesAppended) {
        try {
          await replaceRecycleEntriesWithoutLock(previousEntries, transaction)
        } catch (cleanupError) {
          throw new RecycleLifecycleError(
            `${formatRecycleBinError(error)} 回收站记录自动回滚失败：` +
            `${formatRecycleBinError(cleanupError)}`,
            RECYCLE_DELETE_ROLLBACK_FAILED_CODE
          )
        }
      }
      throw error
    }
  }
  return withLocalStorageTransaction(async transaction => {
    const guard = requireSelectedParent ? observeRecycleSelection(prepared.map(item => item.bookmarkId)) : undefined
    try { return await execute(transaction, guard) } finally { guard?.close() }
  })
}

export interface RestoredRecycleBookmarkEntry {
  recycleId: string
  oldBookmarkId: string
  newBookmarkId: string
  title: string
  url: string
}

export async function restoreBookmarksBatchFromRecycle(
  recycleIds: readonly string[]
): Promise<{
  failedCount: number
  skippedCount?: number
  remainingRecycleIds: string[]
  restoredCount: number
  restoredEntries: RestoredRecycleBookmarkEntry[]
}> {
  const normalizedIds = [...new Set(recycleIds.map((id) => String(id || '').trim()).filter(Boolean))]
  if (!normalizedIds.length) {
    return { failedCount: 0, remainingRecycleIds: [], restoredCount: 0, restoredEntries: [] }
  }

  const entries = await loadRecycleBinEntries()
  const entryById = new Map(entries.map((entry) => [String(entry.recycleId), entry]))
  const orderedIds = [...normalizedIds].sort((leftId, rightId) => {
    const left = entryById.get(leftId)
    const right = entryById.get(rightId)
    const parentCmp = String(left?.parentId || '').localeCompare(String(right?.parentId || ''))
    if (parentCmp !== 0) return parentCmp
    return (Number(left?.index) || 0) - (Number(right?.index) || 0)
  })

  let restoredCount = 0
  let skippedCount = 0
  const remainingRecycleIds: string[] = []
  const restoredEntries: RestoredRecycleBookmarkEntry[] = []
  for (const recycleId of orderedIds) {
    try {
      const restoredBookmark = await restoreBookmarkFromRecycleEntry(recycleId)
      restoredCount += 1
      const sourceEntry = entryById.get(recycleId)
      if (sourceEntry?.bookmarkId && restoredBookmark?.id) {
        restoredEntries.push({
          recycleId,
          oldBookmarkId: String(sourceEntry.bookmarkId),
          newBookmarkId: String(restoredBookmark.id),
          title: String(restoredBookmark.title || sourceEntry.title || ''),
          url: String(restoredBookmark.url || sourceEntry.url || '')
        })
      }
    } catch (error) {
      if (recycleId.startsWith(DORMANT_RECYCLE_ID_PREFIX) && error instanceof RecycleLifecycleError &&
          (error.code === RECYCLE_ENTRY_MISSING_CODE || error.code === RECYCLE_RESTORE_SOURCE_EXISTS_CODE)) skippedCount++
      else remainingRecycleIds.push(recycleId)
    }
  }

  return {
    failedCount: remainingRecycleIds.length,
    ...(skippedCount && { skippedCount }),
    remainingRecycleIds,
    restoredCount,
    restoredEntries
  }
}

function matchesDeletionSnapshot(
  expected: chrome.bookmarks.BookmarkTreeNode,
  current: chrome.bookmarks.BookmarkTreeNode | null | undefined
): boolean {
  if (!current || expected.id !== current.id || expected.parentId !== current.parentId ||
      expected.title !== current.title || expected.url !== current.url) return false
  const children = expected.children || []
  return children.length === (current.children?.length || 0) &&
    children.every((child, index) => matchesDeletionSnapshot(child, current.children?.[index]))
}

export async function deleteFolderTreeToRecycle(
  folderNode: chrome.bookmarks.BookmarkTreeNode,
  {
    path = '',
    source = '弹窗删除文件夹'
  }: {
    path?: string
    source?: string
  } = {}
): Promise<{
  blueprint: DeletedFolderBlueprint
  bookmarkCount: number
  recycleIds: string[]
  subfolderCount: number
}> {
  const folderId = String(folderNode?.id || '').trim()
  const parentId = String(folderNode?.parentId || '').trim()
  if (!folderId || folderNode.url || !parentId || parentId === '0') {
    throw new Error('系统根文件夹不可删除。')
  }

  const deletedAt = Date.now()
  const folderTitle = String(folderNode.title || '未命名文件夹')
  const rootPath = String(path || folderTitle)
  const collectedEntries: Array<{ bookmarkId: string; entry: RecycleEntry }> = []
  const recycleIds: string[] = []
  let bookmarkCount = 0
  let subfolderCount = 0
  let sequence = 0

  function captureChildren(
    children: readonly chrome.bookmarks.BookmarkTreeNode[] | undefined,
    currentPath: string
  ): DeletedFolderBlueprintChild[] {
    const result: DeletedFolderBlueprintChild[] = []
    for (const child of children || []) {
      if (child.url) {
        const bookmarkId = String(child.id || '').trim()
        const recycleId = `recycle-folder-${bookmarkId || sequence}-${deletedAt}-${sequence}-${Math.random().toString(16).slice(2, 8)}`
        sequence += 1
        bookmarkCount += 1
        recycleIds.push(recycleId)
        collectedEntries.push({
          bookmarkId,
          entry: {
            recycleId,
            bookmarkId,
            title: child.title || '未命名书签',
            url: child.url,
            parentId: String(child.parentId || ''),
            index: Number.isFinite(Number(child.index)) ? Math.trunc(Number(child.index)) : 0,
            path: currentPath,
            source,
            deletedAt
          }
        })
        result.push({
          kind: 'bookmark',
          recycleId,
          title: child.title || '未命名书签',
          url: child.url
        })
      } else {
        subfolderCount += 1
        const childTitle = child.title || '未命名文件夹'
        const childPath = currentPath ? `${currentPath} / ${childTitle}` : childTitle
        result.push({
          kind: 'folder',
          folderId: child.id,
          title: childTitle,
          children: captureChildren(child.children, childPath)
        })
      }
    }
    return result
  }

  const blueprint: DeletedFolderBlueprint = {
    folderId,
    parentId,
    index: Number.isFinite(Number(folderNode.index)) ? Math.trunc(Number(folderNode.index)) : 0,
    title: folderTitle,
    path: rootPath,
    children: captureChildren(folderNode.children, rootPath),
    recycleIds
  }

  await withLocalStorageTransaction(async (transaction) => {
    const [previousEntries, tags, stored, auxiliarySnapshots] = await Promise.all([
      readStoredRecycleBinEntries(),
      loadBookmarkTagIndex({ transaction }),
      getLocalStorage(STORAGE_KEYS.newTabCustomIcons),
      collectRecycleAuxiliarySnapshots(collectedEntries.map((item) => item.bookmarkId))
    ])
    const customIcons = normalizeCustomIconEntries(stored[STORAGE_KEYS.newTabCustomIcons])
    const iconMap: Record<string, string> = {}
    for (const item of collectedEntries) {
      const icon = customIcons[item.bookmarkId]
      if (icon) iconMap[item.bookmarkId] = icon
    }
    const preparedIcons = Object.keys(iconMap).length ? await prepareCustomIconReferences(iconMap) : {}
    const enrichedEntries = collectedEntries.map((item) => {
      const auxiliarySnapshot = auxiliarySnapshots.get(item.bookmarkId)
      return {
        ...item.entry,
        ...(tags.records[item.bookmarkId] ? { tagRecord: tags.records[item.bookmarkId] } : {}),
        ...(preparedIcons[item.bookmarkId] ? { customIcon: preparedIcons[item.bookmarkId] } : {}),
        ...(auxiliarySnapshot ? { auxiliarySnapshot } : {})
      }
    })

    let entriesAppended = false
    try {
      if (enrichedEntries.length) {
        await appendRecycleEntriesWithoutLock(enrichedEntries, transaction)
        entriesAppended = true
      }
      // Storage writes can take long enough for another tab or sync to change
      // the subtree. Check the exact, ordered contents at the last possible point.
      const current = await getFreshBookmarkSubtree(folderId)
      if (!matchesDeletionSnapshot(folderNode, current)) {
        throw new Error('文件夹内容或位置已变化。请重新打开菜单，核对后再删除。')
      }
      if (blueprint.children.length) await removeBookmarkTree(folderId)
      else await removeBookmark(folderId)
    } catch (error) {
      if (entriesAppended) {
        try {
          await replaceRecycleEntriesWithoutLock(previousEntries, transaction)
        } catch (cleanupError) {
          throw new RecycleLifecycleError(
            `${formatRecycleBinError(error)} 回收站记录自动回滚失败：` +
            `${formatRecycleBinError(cleanupError)}`,
            RECYCLE_DELETE_ROLLBACK_FAILED_CODE
          )
        }
      }
      throw error
    }
  })

  return {
    blueprint,
    bookmarkCount,
    recycleIds,
    subfolderCount
  }
}

export interface RestoreFolderTreeUndoFailureSummary {
  restoredBookmarkCount: number
  rootSessionStatus: EmptyFolderCleanupStatus | 'not-created'
  cleanedRestoredRootId?: string
  failedCleanups: CleanupFailureDetail[]
}

export interface RestoreFolderTreeUndoPreparedRoot {
  tree: chrome.bookmarks.BookmarkTreeNode[]
  parent: chrome.bookmarks.BookmarkTreeNode
  restoredRoot: chrome.bookmarks.BookmarkTreeNode
  reusedRoot: boolean
}

export interface RestoreFolderTreeUndoOptions {
  onReferenceWarning?: (message: string) => void
  progressKey?: object
  deferCleanupErrorFormatting?: boolean
  requireExactParent?: boolean
  prepareRootSessionFolder?: (context: {
    blueprint: DeletedFolderBlueprint
    reusableProgress: { parentId: string; rootFolderId: string } | null
  }) => Promise<RestoreFolderTreeUndoPreparedRoot>
  onFailureSummary?: (summary: RestoreFolderTreeUndoFailureSummary) => void
}

interface RestoreUndoProgressState {
  parentId: string
  rootFolderId: string
  folderIdByPath: Map<string, string>
  restoredLeafIds: Map<string, string>
}

interface CreatedEmptyFolderRecord {
  id: string
  title: string
  path: string
  parentId: string
}

interface LevelRestoreState {
  restoredBookmarks: number
  cleanedFolderIds: string[]
  hasConcurrentNonEmpty: boolean
  failedCleanups: CleanupFailureDetail[]
  createdEmptyFolders: CreatedEmptyFolderRecord[]
}

const restoreUndoProgressMap = new WeakMap<object, RestoreUndoProgressState>()

function createLevelRestoreState(): LevelRestoreState {
  return { restoredBookmarks: 0, cleanedFolderIds: [], hasConcurrentNonEmpty: false, failedCleanups: [], createdEmptyFolders: [] }
}

function mergeLevelRestoreState(target: LevelRestoreState, source: LevelRestoreState): void {
  target.restoredBookmarks += source.restoredBookmarks
  target.cleanedFolderIds.push(...source.cleanedFolderIds)
  if (source.hasConcurrentNonEmpty) target.hasConcurrentNonEmpty = true
  if (source.failedCleanups.length > 0) target.failedCleanups.push(...source.failedCleanups)
}

function hasSurvivingLeafUnderPath(restoredLeafIds: Map<string, string>, folderPath: string): boolean {
  const prefix = `${folderPath}/`
  for (const path of restoredLeafIds.keys()) {
    if (path.startsWith(prefix)) return true
  }
  return false
}

function validateReusableUndoProgress(
  rootTreeNode: chrome.bookmarks.BookmarkTreeNode | undefined,
  parentId: string,
  rootFolderId: string,
  existing: RestoreUndoProgressState
): RestoreUndoProgressState {
  const validFolders = new Map<string, string>()
  const validLeaves = new Map<string, string>()
  if (rootTreeNode) {
    const sortedFolders = [...existing.folderIdByPath.entries()].sort(
      (a, b) => a[0].split('/').length - b[0].split('/').length
    )
    for (const [folderPath, folderId] of sortedFolders) {
      const sep = folderPath.lastIndexOf('/')
      const expectedParentId = sep < 0 ? rootFolderId : validFolders.get(folderPath.slice(0, sep))
      if (!expectedParentId) continue
      const node = findNodeById(rootTreeNode, folderId)
      if (node && !node.url && String(node.parentId ?? '') === expectedParentId) {
        validFolders.set(folderPath, folderId)
      }
    }
    for (const [leafPath, leafId] of existing.restoredLeafIds.entries()) {
      const sep = leafPath.lastIndexOf('/')
      const expectedParentId = sep < 0 ? rootFolderId : validFolders.get(leafPath.slice(0, sep))
      if (!expectedParentId) continue
      const node = findNodeById(rootTreeNode, leafId)
      if (node && Boolean(node.url) && String(node.parentId ?? '') === expectedParentId) {
        validLeaves.set(leafPath, leafId)
      }
    }
  }
  return { parentId, rootFolderId, folderIdByPath: validFolders, restoredLeafIds: validLeaves }
}

export async function restoreFolderTreeFromUndo(
  blueprint: DeletedFolderBlueprint,
  options: RestoreFolderTreeUndoOptions = {}
): Promise<chrome.bookmarks.BookmarkTreeNode> {
  const progressKey = options.progressKey ?? blueprint
  const existingProgress = restoreUndoProgressMap.get(progressKey)
  let root: chrome.bookmarks.BookmarkTreeNode | undefined
  let parent: chrome.bookmarks.BookmarkTreeNode | null = null
  let restoredRoot: chrome.bookmarks.BookmarkTreeNode
  let canReuseRoot = false

  if (options.prepareRootSessionFolder) {
    try {
      const prepared = await options.prepareRootSessionFolder({
        blueprint,
        reusableProgress: existingProgress
          ? { parentId: existingProgress.parentId, rootFolderId: existingProgress.rootFolderId }
          : null
      })
      root = prepared.tree[0]
      parent = prepared.parent
      restoredRoot = prepared.restoredRoot
      canReuseRoot = prepared.reusedRoot
    } catch (prepareError) {
      options.onFailureSummary?.({ restoredBookmarkCount: 0, rootSessionStatus: 'not-created', failedCleanups: [] })
      throw prepareError
    }
  } else {
    ;[root] = await getFreshBookmarkTree()
    const originalParent = findNodeById(root, String(blueprint.parentId || ''))
    parent = originalParent && !originalParent.url && originalParent.parentId
      ? originalParent
      : (options.requireExactParent ? null : findBookmarksBar(root))
    if (!parent) {
      options.onFailureSummary?.({ restoredBookmarkCount: 0, rootSessionStatus: 'not-created', failedCleanups: [] })
      throw new Error(options.requireExactParent ? '目标书签目录已不存在，无法恢复快照。' : '找不到可恢复的书签目录，请稍后重试。')
    }
    const reusableRoot = existingProgress?.parentId === parent.id ? findNodeById(root, existingProgress.rootFolderId) : null
    canReuseRoot = Boolean(reusableRoot && !reusableRoot.url && reusableRoot.parentId === parent.id)
    if (canReuseRoot && reusableRoot) {
      restoredRoot = reusableRoot
    } else {
      const destinationIndex = parent === originalParent && Number.isFinite(blueprint.index)
        ? Math.max(0, Math.min(Math.trunc(blueprint.index), parent.children?.length || 0))
        : undefined
      try {
        restoredRoot = await createBookmark({ parentId: parent.id, title: blueprint.title || '未命名文件夹', index: destinationIndex })
      } catch (createRootError) {
        options.onFailureSummary?.({ restoredBookmarkCount: 0, rootSessionStatus: 'not-created', failedCleanups: [] })
        throw createRootError
      }
    }
  }

  const progress = canReuseRoot && existingProgress
    ? validateReusableUndoProgress(root, parent.id, restoredRoot.id, existingProgress)
    : { parentId: parent.id, rootFolderId: restoredRoot.id, folderIdByPath: new Map<string, string>(), restoredLeafIds: new Map<string, string>() }

  const restoredRootTitle = restoredRoot.title?.trim() || blueprint.title || '未命名文件夹'
  const cleanupDeps = {
    removeBookmark: typeof chrome !== 'undefined' && typeof chrome.bookmarks?.remove === 'function' ? removeBookmark : undefined,
    getBookmarkTree: getFreshBookmarkTree
  }
  const rootState = createLevelRestoreState()
  const recreatedFolders = new Map<string, string>([[blueprint.folderId, restoredRoot.id]])

  try {
    const existingRecycleIds = new Set((await loadRecycleBinEntries()).map((entry) => String(entry.recycleId)))

    const cleanupSubfolder = async (
      folderId: string,
      folderTitle: string,
      folderPath: string,
      anchorIds: readonly (string | undefined)[],
      levelState: LevelRestoreState,
      ignoreRemovedChildIds?: readonly string[]
    ): Promise<EmptyFolderCleanupStatus> => {
      const res = await cleanupEmptyBookmarkFolder(folderId, folderTitle, cleanupDeps, { liveTreeAnchorIds: anchorIds, ignoreRemovedChildIds })
      if (res.status === 'cleaned') {
        progress.folderIdByPath.delete(folderPath)
        levelState.cleanedFolderIds.push(folderId)
      } else if (res.status === 'non-empty') levelState.hasConcurrentNonEmpty = true
      else levelState.failedCleanups.push({ title: res.folderTitle, error: res.error })
      return res.status
    }

    const restoreChildren = async (
      parentId: string,
      children: readonly DeletedFolderBlueprintChild[],
      pathPrefix: string,
      anchorIds: readonly (string | undefined)[],
      levelState: LevelRestoreState
    ): Promise<void> => {
      try {
        for (let idx = 0; idx < children.length; idx += 1) {
          const child = children[idx]
          const childPath = pathPrefix ? `${pathPrefix}/${idx}` : String(idx)
          if (child.kind === 'folder') {
            const childTitle = child.title || '未命名文件夹'
            const cachedFolderId = progress.folderIdByPath.get(childPath)
            const targetFolderId = cachedFolderId ?? (await createBookmark({ parentId, title: childTitle })).id
            progress.folderIdByPath.set(childPath, targetFolderId)
            if (child.folderId) recreatedFolders.set(child.folderId, targetFolderId)
            const subState = createLevelRestoreState()
            try {
              await restoreChildren(targetFolderId, child.children, childPath, [...anchorIds, targetFolderId], subState)
              mergeLevelRestoreState(levelState, subState)
              if (subState.restoredBookmarks === 0 && !subState.hasConcurrentNonEmpty && !hasSurvivingLeafUnderPath(progress.restoredLeafIds, childPath)) {
                levelState.createdEmptyFolders.push(...subState.createdEmptyFolders, {
                  id: targetFolderId,
                  title: childTitle,
                  path: childPath,
                  parentId
                })
              }
            } catch (subError) {
              if (subState.restoredBookmarks === 0 && !hasSurvivingLeafUnderPath(progress.restoredLeafIds, childPath)) {
                if (subState.hasConcurrentNonEmpty) {
                  levelState.hasConcurrentNonEmpty = true
                } else if (subState.failedCleanups.length > 0) {
                  levelState.failedCleanups.push(...subState.failedCleanups, { title: childTitle })
                  console.warn(`[Curator] 因下级空目录未能清理，保留残留空目录「${childTitle}」`)
                } else {
                  await cleanupSubfolder(targetFolderId, childTitle, childPath, anchorIds, levelState, subState.cleanedFolderIds)
                }
              } else {
                mergeLevelRestoreState(levelState, subState)
              }
              throw subError
            }
          } else {
            if (progress.restoredLeafIds.has(childPath)) {
              levelState.restoredBookmarks += 1
              continue
            }
            const createLeaf = () => createBookmark({ parentId, title: child.title || '未命名书签', url: child.url })
            const createdLeaf = existingRecycleIds.has(child.recycleId)
              ? await restoreBookmarkFromRecycleEntry(child.recycleId, createLeaf)
              : await createLeaf()
            progress.restoredLeafIds.set(childPath, createdLeaf.id)
            levelState.restoredBookmarks += 1
          }
        }
      } catch (levelError) {
        if (levelState.restoredBookmarks === 0 && levelState.createdEmptyFolders.length > 0) {
          const failedBlockedParents = new Set<string>()
          const nonEmptyBlockedParents = new Set<string>()
          for (const rec of levelState.createdEmptyFolders) {
            if (failedBlockedParents.has(rec.id)) {
              failedBlockedParents.add(rec.parentId)
              console.warn(`[Curator] 因下级空目录未能清理，保留残留空目录「${rec.title}」`)
              levelState.failedCleanups.push({ title: rec.title })
            } else if (nonEmptyBlockedParents.has(rec.id)) {
              nonEmptyBlockedParents.add(rec.parentId)
              levelState.hasConcurrentNonEmpty = true
            } else {
              const status = await cleanupSubfolder(rec.id, rec.title, rec.path, [...anchorIds, rec.parentId], levelState, levelState.cleanedFolderIds)
              if (status === 'failed') failedBlockedParents.add(rec.parentId)
              else if (status === 'non-empty') nonEmptyBlockedParents.add(rec.parentId)
            }
          }
          levelState.createdEmptyFolders.length = 0
        }
        throw levelError
      }
    }

    await restoreChildren(restoredRoot.id, blueprint.children, '', [parent.id, restoredRoot.id], rootState)
    restoreUndoProgressMap.delete(progressKey)
  } catch (restoreError) {
    const totalRestored = progress.restoredLeafIds.size
    const allFailedCleanups: CleanupFailureDetail[] = [...rootState.failedCleanups]
    let rootSessionStatus: EmptyFolderCleanupStatus = 'non-empty'
    let cleanedRestoredRootId: string | undefined

    if (totalRestored > 0) {
      restoreUndoProgressMap.set(progressKey, progress)
      rootSessionStatus = 'non-empty'
    } else if (rootState.hasConcurrentNonEmpty) {
      restoreUndoProgressMap.set(progressKey, progress)
      rootSessionStatus = 'non-empty'
    } else if (allFailedCleanups.length > 0) {
      restoreUndoProgressMap.set(progressKey, progress)
      rootSessionStatus = 'failed'
      console.warn(`[Curator] 因分组空目录未能清理，保留残留快照空目录「${restoredRootTitle}」`)
      allFailedCleanups.push({ title: restoredRootTitle })
    } else {
      const rootCleanup = await cleanupEmptyBookmarkFolder(restoredRoot.id, restoredRootTitle, cleanupDeps, {
        liveTreeAnchorIds: [parent.id],
        ignoreRemovedChildIds: rootState.cleanedFolderIds
      })
      rootSessionStatus = rootCleanup.status
      if (rootCleanup.status === 'cleaned') {
        cleanedRestoredRootId = restoredRoot.id
        restoreUndoProgressMap.delete(progressKey)
      } else {
        restoreUndoProgressMap.set(progressKey, progress)
        if (rootCleanup.status === 'failed') {
          allFailedCleanups.push({ title: rootCleanup.folderTitle, error: rootCleanup.error })
        }
      }
    }

    options.onFailureSummary?.({ restoredBookmarkCount: totalRestored, rootSessionStatus, cleanedRestoredRootId, failedCleanups: allFailedCleanups })
    if (!options.deferCleanupErrorFormatting && allFailedCleanups.length > 0) {
      throw appendCleanupFailureToError(restoreError, allFailedCleanups)
    }
    throw restoreError
  }

  // Chrome assigns new IDs even to folders restored to the same path. Migrate
  // only references still pointing at the deleted IDs, including nested sources.
  // A settings failure must never roll back the restored bookmarks.
  if (!options.prepareRootSessionFolder) {
    const { errors } = await migrateFolderReferencesAfterCleanup({
      mappings: Array.from(recreatedFolders, ([fromFolderId, toFolderId]) => ({ fromFolderId, toFolderId }))
    }).catch(error => ({ errors: [formatRecycleBinError(error)] }))
    if (errors.length) options.onReferenceWarning?.(errors.join('；'))
  }
  return restoredRoot
}

export async function restoreBookmarkFromRecycleEntry(
  recycleId: string,
  createRestoredBookmark?: () => Promise<chrome.bookmarks.BookmarkTreeNode>
): Promise<chrome.bookmarks.BookmarkTreeNode> {
  const normalizedRecycleId = String(recycleId || '').trim()
  if (!normalizedRecycleId) {
    throw new Error('缺少待恢复的回收站记录。')
  }

  // Claim the entry under the storage lock so two surfaces cannot both create
  // a copy, then release it: the bookmark APIs below are the slow part of a
  // restore and must not hold up every other storage write.
  const claimedEntry = await withLocalStorageTransaction(async (transaction) => {
    await syncDormantRecycle([normalizedRecycleId], transaction)
    const currentEntries = await readStoredRecycleBinEntries()
    const currentEntry = currentEntries.find((entry) => {
      return String(entry.recycleId) === normalizedRecycleId
    })
    if (!currentEntry) {
      throw new RecycleLifecycleError('回收站记录已不存在，已取消重复恢复。', RECYCLE_ENTRY_MISSING_CODE)
    }
    const restoringAt = Number(currentEntry.restoringAt) || 0
    if (restoringAt && Date.now() - restoringAt < RECYCLE_RESTORE_CLAIM_MS) {
      throw new Error('该记录正在恢复中，请稍后重试。')
    }
    const claimed: RecycleEntry = { ...currentEntry, restoringAt: Date.now() }
    await replaceRecycleEntriesWithoutLock(
      currentEntries.map((entry) => (String(entry.recycleId) === normalizedRecycleId ? claimed : entry)),
      transaction
    )
    return claimed
  })

  let createdBookmark: chrome.bookmarks.BookmarkTreeNode | null = null
  let previousTags: BookmarkTagIndex | null = null
  let previousIcons: Record<string, unknown> | null = null
  let auxiliaryRollback: RecycleAuxiliaryRollbackSnapshot | null = null
  try {
    const sourceBookmarkId = String(claimedEntry.bookmarkId || '').trim()
    const sourceUrl = String(claimedEntry.url || '').trim()
    if (sourceBookmarkId && sourceUrl) {
      const sourceBookmark = await getBookmarkById(sourceBookmarkId)
      if (sourceBookmark && String(sourceBookmark.url || '').trim() === sourceUrl) {
        await removeRecycleEntry(normalizedRecycleId)
        throw new RecycleLifecycleError(
          '原书签仍然存在，已清理未完成删除留下的回收站记录；未创建副本。',
          RECYCLE_RESTORE_SOURCE_EXISTS_CODE
        )
      }
    }

    createdBookmark = await (createRestoredBookmark
      ? createRestoredBookmark()
      : createBookmarkAtRecycleDestination(claimedEntry))
    if (!createdBookmark?.id) {
      throw new Error('Chrome 未返回已恢复书签的标识。')
    }

    // The storage half of the restore stays atomic: tag data, custom icon and
    // the recycle-entry removal land together.
    const restoredBookmark = createdBookmark
    await withLocalStorageTransaction(async (transaction) => {
      const tagRecord = normalizeBookmarkTagRecord(claimedEntry.tagRecord)
      if (tagRecord && tagRecord.url === restoredBookmark.url) {
        previousTags = await loadBookmarkTagIndex({ transaction })
        await saveBookmarkTagIndex({
          ...previousTags,
          records: {
            ...previousTags.records,
            [restoredBookmark.id]: { ...tagRecord, bookmarkId: restoredBookmark.id, title: restoredBookmark.title }
          }
        }, { transaction })
      }
      if (claimedEntry.customIcon) {
        previousIcons = await getLocalStorage(STORAGE_KEYS.newTabCustomIcons)
        await setBookmarkCustomIcon(restoredBookmark.id, claimedEntry.customIcon, transaction)
      }
      if (claimedEntry.auxiliarySnapshot) {
        await restoreRecycleAuxiliarySnapshot({
          snapshot: claimedEntry.auxiliarySnapshot,
          oldBookmarkId: sourceBookmarkId,
          newBookmarkId: restoredBookmark.id,
          newTitle: restoredBookmark.title,
          newUrl: String(restoredBookmark.url || claimedEntry.url || ''),
          transaction,
          onRollbackStateReady: (snapshot) => {
            auxiliaryRollback = snapshot
          }
        })
      }
      await removeRecycleEntriesWithoutLock([normalizedRecycleId], transaction)
    })
    return createdBookmark
  } catch (error) {
    if (!createdBookmark?.id) {
      // Nothing was created; release the claim so the user can retry.
      await releaseRecycleRestoreClaim(normalizedRecycleId).catch(() => {})
      throw error
    }

    const rollbackErrors: string[] = []
    let bookmarkRolledBack = false
    try {
      await removeBookmark(String(createdBookmark.id))
      bookmarkRolledBack = true
    } catch (rollbackError) {
      rollbackErrors.push(formatRecycleBinError(rollbackError))
    }
    if (previousTags) {
      await restoreBookmarkTagIndexSnapshot(previousTags).catch(reason => rollbackErrors.push(formatRecycleBinError(reason)))
    }
    if (previousIcons) {
      await setLocalStorage({ [STORAGE_KEYS.newTabCustomIcons]: previousIcons[STORAGE_KEYS.newTabCustomIcons] || {} })
        .catch(reason => rollbackErrors.push(formatRecycleBinError(reason)))
    }
    if (auxiliaryRollback) {
      await rollbackRecycleAuxiliarySnapshot(auxiliaryRollback)
        .catch((reason) => {
          console.warn('[Curator] 回收站辅助数据回滚失败', reason)
          rollbackErrors.push(formatRecycleBinError(reason))
        })
    }
    // Nothing was left behind: let the user retry right away. When the bookmark
    // rollback failed the claim stays in place, so an immediate retry cannot
    // create a second copy; the claim expires on its own.
    if (bookmarkRolledBack) {
      await releaseRecycleRestoreClaim(normalizedRecycleId).catch(() => {})
    }
    if (rollbackErrors.length) throw new RecycleLifecycleError(
      `${formatRecycleBinError(error)} 刚恢复的书签及附加数据自动回滚失败：${rollbackErrors.join('；')}`,
      RECYCLE_RESTORE_ROLLBACK_FAILED_CODE
    )
    throw new Error(`${formatRecycleBinError(error)} 已撤销刚恢复的书签。`)
  }
}

/** Drops a restore claim that never produced a bookmark, so the entry can be
 * restored again. A claim left behind by a killed worker expires on its own. */
async function releaseRecycleRestoreClaim(recycleId: string): Promise<void> {
  await withLocalStorageTransaction(async (transaction) => {
    const entries = await readStoredRecycleBinEntries()
    const entry = entries.find((item) => String(item.recycleId) === recycleId)
    if (!entry || !Number(entry.restoringAt)) {
      return
    }
    const { restoringAt: _dropped, ...rest } = entry
    await replaceRecycleEntriesWithoutLock(
      entries.map((item) => (String(item.recycleId) === recycleId ? rest as RecycleEntry : item)),
      transaction
    )
  })
}

async function createBookmarkAtRecycleDestination(entry: RecycleEntry): Promise<chrome.bookmarks.BookmarkTreeNode> {
  const [root] = await getBookmarkTree()
  const originalParent = findNodeById(root, String(entry.parentId || ''))
  const parent = originalParent && !originalParent.url && originalParent.parentId
    ? originalParent
    : findBookmarksBar(root)
  if (!parent) throw new Error('找不到可恢复的书签目录，请稍后重试。')
  return createBookmark({
    title: entry.title || '未命名书签',
    url: entry.url,
    parentId: parent.id,
    index: parent === originalParent && Number.isFinite(entry.index)
      ? Math.max(0, Math.min(Math.trunc(entry.index!), parent.children?.length || 0))
      : undefined
  })
}

export function mergeRecycleEntries(
  incomingEntries: RecycleEntry[],
  existingEntries: RecycleEntry[] = []
): RecycleEntry[] {
  const merged = new Map<string, RecycleEntry>()
  const incomingIds = new Set(
    incomingEntries.map((entry) => String(entry?.recycleId || '').trim())
  )

  for (const entry of [...existingEntries, ...incomingEntries]) {
    const recycleId = String(entry?.recycleId || '').trim()
    if (!recycleId) {
      continue
    }
    merged.set(recycleId, {
      ...entry,
      recycleId
    })
  }

  return [...merged.values()]
    .sort((left, right) => {
      const leftIncoming = incomingIds.has(String(left.recycleId))
      const rightIncoming = incomingIds.has(String(right.recycleId))
      if (leftIncoming !== rightIncoming) {
        return leftIncoming ? -1 : 1
      }
      return (Number(right.deletedAt) || 0) - (Number(left.deletedAt) || 0)
    })
}

function normalizeRecycleEntries(rawEntries: unknown): RecycleEntry[] {
  return Array.isArray(rawEntries)
    ? mergeRecycleEntries(rawEntries as RecycleEntry[])
    : []
}

function updateRecycleBinEntries(
  updater: (entries: RecycleEntry[]) => RecycleEntry[],
  transaction: LocalStorageTransaction
): Promise<void> {
  return readStoredRecycleBinEntries().then((currentEntries) => {
    const nextEntries = mergeRecycleEntries(updater(currentEntries))
    return setLocalStorage({
      [STORAGE_KEYS.recycleBin]: nextEntries
    }, { transaction })
  })
}

function appendRecycleEntriesWithoutLock(
  entries: RecycleEntry[],
  transaction: LocalStorageTransaction
): Promise<void> {
  return updateRecycleBinEntries(
    (currentEntries) => mergeRecycleEntries(entries, currentEntries),
    transaction
  )
}

function removeRecycleEntriesWithoutLock(
  recycleIds: string[],
  transaction: LocalStorageTransaction
): Promise<void> {
  const targetSet = new Set(
    recycleIds.flatMap((id) => {
      const normalizedId = String(id || '').trim()
      return normalizedId ? [normalizedId] : []
    })
  )
  return updateRecycleBinEntries(
    (currentEntries) => removeRecycleEntriesById(currentEntries, targetSet),
    transaction
  )
}

function replaceRecycleEntriesWithoutLock(
  entries: RecycleEntry[],
  transaction: LocalStorageTransaction
): Promise<void> {
  return setLocalStorage({
    [STORAGE_KEYS.recycleBin]: mergeRecycleEntries(entries)
  }, { transaction })
}

function removeRecycleEntriesById(
  entries: RecycleEntry[],
  targetSet: Set<string>
): RecycleEntry[] {
  return entries.filter((entry) => {
    return !targetSet.has(String(entry?.recycleId || ''))
  })
}

function formatRecycleBinError(error: unknown): string {
  return error instanceof Error ? error.message : '回收站操作失败。'
}
