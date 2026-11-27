import { ROOT_ID, STORAGE_KEYS } from './constants.js'
import { normalizeRecentTargetFolderIds } from './folder-recommendations.js'
import {
  NEWTAB_BOOKMARK_PREBOOT_LOCAL_KEY,
  NEWTAB_GLASS_SETTINGS_LOCAL_CACHE_KEY,
  NEWTAB_PRIVACY_MODE_LOCAL_MIRROR_KEY
} from './newtab-privacy-mirror.js'
import { normalizeNewTabWorkspaceSettings } from './newtab-workspace-settings.js'
import { mutateReadLaterState } from './read-later.js'
import { getLocalStorage, setLocalStorage, withLocalStorageTransaction } from './storage.js'

export const BACKUP_RESTORED_AT_STORAGE_KEY = STORAGE_KEYS.backupRestoredAt
export const NEWTAB_LOCAL_CACHE_KEYS = [
  NEWTAB_BOOKMARK_PREBOOT_LOCAL_KEY,
  NEWTAB_PRIVACY_MODE_LOCAL_MIRROR_KEY,
  NEWTAB_GLASS_SETTINGS_LOCAL_CACHE_KEY
] as const

export interface AuxiliaryBookmarkRemovalCleanupResult {
  readLaterUnboundCount: number
  removedRecentFolderIds: string[]
  removedWorkspacePinnedIds: string[]
  errors: string[]
}

type RemovableStorage = Pick<Storage, 'removeItem'>

function resolveLocalStorage(): Storage | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage
    }
  } catch {
    return null
  }
  return null
}

function formatCleanupError(label: string, error: unknown): string {
  const detail = error instanceof Error && error.message.trim() ? error.message.trim() : String(error || '未知错误')
  return label + '：' + detail
}

export function remapRecentTargetFolderIds(
  rawIds: unknown,
  folderIdMap: ReadonlyMap<string, string | readonly string[]>
): string[] {
  if (!Array.isArray(rawIds)) {
    return []
  }
  const mapped: string[] = []
  for (const entry of rawIds) {
    if (typeof entry !== 'string') continue
    const sourceId = entry.trim()
    if (!sourceId || sourceId === ROOT_ID) continue
    const target = folderIdMap.get(sourceId)
    if (!target) continue
    if (typeof target === 'string') {
      mapped.push(target)
    } else {
      for (const candidate of target) {
        if (typeof candidate === 'string') mapped.push(candidate)
      }
    }
  }
  return normalizeRecentTargetFolderIds(mapped)
}

export async function cleanupAuxiliaryStoresOnBookmarkRemoved(
  removedIds: readonly string[]
): Promise<AuxiliaryBookmarkRemovalCleanupResult> {
  const removedSet = new Set(
    (Array.isArray(removedIds) ? removedIds : [])
      .map((entry) => String(entry || '').trim())
      .filter(Boolean)
  )
  const result: AuxiliaryBookmarkRemovalCleanupResult = {
    readLaterUnboundCount: 0,
    removedRecentFolderIds: [],
    removedWorkspacePinnedIds: [],
    errors: []
  }
  if (!removedSet.size) {
    return result
  }

  const unbindReadLater = async (): Promise<void> => {
    try {
      const tx = await mutateReadLaterState((currentState) => {
        let unboundCount = 0
        const nextItems = currentState.items.map((item) => {
          if (!item.bookmarkId || !removedSet.has(item.bookmarkId)) {
            return item
          }
          unboundCount += 1
          const { bookmarkId: _removedBookmarkId, ...rest } = item
          return rest
        })
        if (!unboundCount) {
          return { nextState: currentState, shouldPersist: false, value: 0 }
        }
        return {
          nextState: {
            version: 1,
            items: nextItems,
            updatedAt: Date.now()
          },
          value: unboundCount
        }
      })
      if (!tx.ok) {
        const message = formatCleanupError('稍后阅读解绑失败', tx.error)
        console.warn('[Curator] ' + message)
        result.errors.push(message)
        return
      }
      result.readLaterUnboundCount = tx.value ?? 0
    } catch (error) {
      const message = formatCleanupError('稍后阅读解绑失败', error)
      console.warn('[Curator] ' + message, error)
      result.errors.push(message)
    }
  }

  const pruneRecentFolders = async (): Promise<void> => {
    try {
      await withLocalStorageTransaction(async (transaction) => {
        const stored = await getLocalStorage<Record<string, unknown>>(STORAGE_KEYS.recentTargetFolderIds)
        const current = normalizeRecentTargetFolderIds(stored[STORAGE_KEYS.recentTargetFolderIds])
        const removed = current.filter((folderId) => removedSet.has(folderId))
        if (!removed.length) {
          return
        }
        const next = current.filter((folderId) => !removedSet.has(folderId))
        await setLocalStorage({ [STORAGE_KEYS.recentTargetFolderIds]: next }, { transaction })
        result.removedRecentFolderIds = removed
      })
    } catch (error) {
      const message = formatCleanupError('最近移动目录清理失败', error)
      console.warn('[Curator] ' + message, error)
      result.errors.push(message)
    }
  }

  const pruneWorkspacePins = async (): Promise<void> => {
    try {
      await withLocalStorageTransaction(async (transaction) => {
        const stored = await getLocalStorage<Record<string, unknown>>(STORAGE_KEYS.newTabWorkspaceSettings)
        const rawWorkspaceSettings = stored[STORAGE_KEYS.newTabWorkspaceSettings]
        if (!rawWorkspaceSettings || typeof rawWorkspaceSettings !== 'object' || Array.isArray(rawWorkspaceSettings)) {
          return
        }
        const current = normalizeNewTabWorkspaceSettings(rawWorkspaceSettings)
        const removedPins: string[] = []
        const nextWorkspaces = current.workspaces.map((workspace) => {
          const removedInWorkspace = workspace.pinnedIds.filter((bookmarkId) => removedSet.has(bookmarkId))
          if (!removedInWorkspace.length) {
            return workspace
          }
          removedPins.push(...removedInWorkspace)
          return {
            ...workspace,
            pinnedIds: workspace.pinnedIds.filter((bookmarkId) => !removedSet.has(bookmarkId)),
            updatedAt: Date.now()
          }
        })
        if (!removedPins.length) {
          return
        }
        await setLocalStorage(
          {
            [STORAGE_KEYS.newTabWorkspaceSettings]: {
              ...current,
              workspaces: nextWorkspaces
            }
          },
          { transaction }
        )
        result.removedWorkspacePinnedIds = [...new Set(removedPins)]
      })
    } catch (error) {
      const message = formatCleanupError('工作区固定书签清理失败', error)
      console.warn('[Curator] ' + message, error)
      result.errors.push(message)
    }
  }

  await Promise.all([unbindReadLater(), pruneRecentFolders(), pruneWorkspacePins()])
  return result
}

export function clearNewtabLocalMirrorCaches(storage?: RemovableStorage | null): boolean {
  const target = storage ?? resolveLocalStorage()
  if (!target) {
    return false
  }
  let clearedAll = true
  for (const key of NEWTAB_LOCAL_CACHE_KEYS) {
    try {
      target.removeItem(key)
    } catch (error) {
      clearedAll = false
      console.warn('[Curator] 清除新标签页本地镜像失败（' + key + '）', error)
    }
  }
  return clearedAll
}

export async function invalidateNewtabLocalCachesAfterRestore(
  now = Date.now(),
  storage?: RemovableStorage | null
): Promise<number> {
  const timestamp = Number.isFinite(now) && now > 0 ? Math.floor(now) : Date.now()
  clearNewtabLocalMirrorCaches(storage)
  await setLocalStorage({ [BACKUP_RESTORED_AT_STORAGE_KEY]: timestamp })
  return timestamp
}

export function isNewtabPrebootStaleForRestore(
  backupRestoredAt: unknown,
  prebootUpdatedAt: unknown
): boolean {
  if (typeof backupRestoredAt !== 'number' || !Number.isFinite(backupRestoredAt) || backupRestoredAt <= 0) {
    return false
  }
  if (typeof prebootUpdatedAt !== 'number' || !Number.isFinite(prebootUpdatedAt)) {
    return true
  }
  return prebootUpdatedAt < backupRestoredAt
}

export {
  FOLDER_CLEANUP_REDIRECT_JOURNAL_KEY,
  captureRecentTargetFolderIdsSnapshot,
  captureRecentTargetFolderIdsSnapshotDetailed,
  readRecreatedFolderAliasesFromJournal,
  collectFolderReferenceMappingsFromCleanResult,
  migrateFolderReferencesAfterCleanup,
  restoreFolderReferencesAfterUndo,
  type FolderReferenceIgnoreEntrySnapshot,
  type FolderReferenceIgnoreRulesPayload,
  type FolderReferenceMapping,
  type FolderReferenceMigrationSnapshot,
  type MigrateFolderReferencesOptions,
  type MigrateFolderReferencesResult,
  type RestoreFolderReferencesAfterUndoOptions,
  type RestoreFolderReferencesAfterUndoResult
} from './folder-reference-sync.js'
