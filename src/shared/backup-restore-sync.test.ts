import assert from 'node:assert/strict'
import test from 'node:test'
import { STORAGE_KEYS } from './constants.js'
import {
  BACKUP_RESTORED_AT_STORAGE_KEY,
  cleanupAuxiliaryStoresOnBookmarkRemoved,
  clearNewtabLocalMirrorCaches,
  invalidateNewtabLocalCachesAfterRestore,
  isNewtabPrebootStaleForRestore,
  NEWTAB_LOCAL_CACHE_KEYS,
  remapRecentTargetFolderIds
} from './backup-restore-sync.js'
import {
  NEWTAB_BOOKMARK_PREBOOT_LOCAL_KEY,
  NEWTAB_GLASS_SETTINGS_LOCAL_CACHE_KEY,
  NEWTAB_PRIVACY_MODE_LOCAL_MIRROR_KEY
} from './newtab-privacy-mirror.js'
import { READ_LATER_STORAGE_KEY } from './read-later.js'

function installMockChromeLocalStorage(initial: Record<string, unknown> = {}, options: { failGetKeys?: Set<string>; failSetKeys?: Set<string> } = {}) {
  const store: Record<string, unknown> = structuredClone(initial)
  const previousChrome = globalThis.chrome
  const failGet = options.failGetKeys ?? new Set<string>()
  const failSet = options.failSetKeys ?? new Set<string>()

  const mockChrome = {
    runtime: { lastError: undefined as { message: string } | undefined },
    storage: {
      local: {
        get(keys: unknown, callback: (result: Record<string, unknown>) => void) {
          mockChrome.runtime.lastError = undefined
          const keyList = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(store)
          for (const key of keyList) {
            if (failGet.has(String(key))) {
              mockChrome.runtime.lastError = { message: 'Injected get failure for ' + key }
              callback({})
              mockChrome.runtime.lastError = undefined
              return
            }
          }
          const out: Record<string, unknown> = {}
          for (const key of keyList) {
            if (Object.prototype.hasOwnProperty.call(store, key)) {
              out[key] = structuredClone(store[key])
            }
          }
          callback(out)
        },
        set(payload: Record<string, unknown>, callback?: () => void) {
          mockChrome.runtime.lastError = undefined
          for (const key of Object.keys(payload)) {
            if (failSet.has(key)) {
              mockChrome.runtime.lastError = { message: 'Injected set failure for ' + key }
              callback?.()
              mockChrome.runtime.lastError = undefined
              return
            }
          }
          for (const [key, value] of Object.entries(payload)) {
            store[key] = structuredClone(value)
          }
          callback?.()
        }
      }
    }
  }

  globalThis.chrome = mockChrome as unknown as typeof chrome
  return {
    store,
    restore() {
      globalThis.chrome = previousChrome
    }
  }
}

test('remapRecentTargetFolderIds remaps matching folders, drops foreign IDs, dedupes and caps limit', () => {
  const folderMap = new Map<string, string | string[]>([
    ['10', ['100']],
    ['20', '200'],
    ['30', ['100', '300']],
    ['40', ['400']],
    ['50', ['500']],
    ['60', ['600']],
    ['70', ['700']]
  ])
  assert.deepEqual(
    remapRecentTargetFolderIds(['0', '10', 'missing', '20', '30', '40', '50', '60', '70'], folderMap),
    ['100', '200', '300', '400', '500']
  )
  assert.deepEqual(remapRecentTargetFolderIds(null, folderMap), [])
  assert.deepEqual(remapRecentTargetFolderIds(['unknown-1', 'unknown-2'], folderMap), [])
})

test('cleanupAuxiliaryStoresOnBookmarkRemoved unbinds Read Later without deleting URL and prunes recent folders & workspace pins', async () => {
  const env = installMockChromeLocalStorage({
    [READ_LATER_STORAGE_KEY]: {
      version: 1,
      updatedAt: 100,
      items: [
        { id: 'rl-1', url: 'https://example.com/a', title: 'Article A', host: 'example.com', addedAt: 10, readAt: null, bookmarkId: 'bm-1' },
        { id: 'rl-2', url: 'https://example.com/b', title: 'Article B', host: 'example.com', addedAt: 20, readAt: null, bookmarkId: 'bm-keep' },
        { id: 'rl-3', url: 'https://example.com/c', title: 'Article C', host: 'example.com', addedAt: 30, readAt: null }
      ]
    },
    [STORAGE_KEYS.recentTargetFolderIds]: ['folder-del', 'folder-keep', 'folder-del-2'],
    [STORAGE_KEYS.newTabWorkspaceSettings]: {
      activeWorkspaceId: 'default',
      workspaces: [{ id: 'default', name: '固定入口', pinnedIds: ['bm-1', 'bm-keep', 'bm-2'], createdAt: 1, updatedAt: 1 }]
    }
  })
  try {
    const outcome = await cleanupAuxiliaryStoresOnBookmarkRemoved(['bm-1', 'folder-del', 'bm-2'])
    assert.equal(outcome.readLaterUnboundCount, 1)
    assert.deepEqual(outcome.removedRecentFolderIds, ['folder-del'])
    assert.deepEqual(outcome.removedWorkspacePinnedIds, ['bm-1', 'bm-2'])
    assert.deepEqual(outcome.errors, [])

    const readLater = env.store[READ_LATER_STORAGE_KEY] as { items: Array<{ id: string; url: string; bookmarkId?: string }> }
    assert.equal(readLater.items.length, 3)
    assert.equal(readLater.items[0].url, 'https://example.com/a')
    assert.equal(readLater.items[0].bookmarkId, undefined)
    assert.equal(readLater.items[1].bookmarkId, 'bm-keep')

    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['folder-keep', 'folder-del-2'])
    const workspaceSettings = env.store[STORAGE_KEYS.newTabWorkspaceSettings] as { workspaces: Array<{ pinnedIds: string[] }> }
    assert.deepEqual(workspaceSettings.workspaces[0].pinnedIds, ['bm-keep'])
  } finally {
    env.restore()
  }
})

test('cleanupAuxiliaryStoresOnBookmarkRemoved isolates sub-store failures and continues remaining cleanups', async () => {
  const env = installMockChromeLocalStorage(
    {
      [READ_LATER_STORAGE_KEY]: {
        version: 1,
        updatedAt: 100,
        items: [{ id: 'rl-1', url: 'https://example.com/a', title: 'Article A', host: 'example.com', addedAt: 10, readAt: null, bookmarkId: 'bm-1' }]
      },
      [STORAGE_KEYS.recentTargetFolderIds]: ['folder-del', 'folder-keep'],
      [STORAGE_KEYS.newTabWorkspaceSettings]: {
        activeWorkspaceId: 'default',
        workspaces: [{ id: 'default', name: '固定入口', pinnedIds: ['bm-1', 'bm-keep'], createdAt: 1, updatedAt: 1 }]
      }
    },
    { failSetKeys: new Set([STORAGE_KEYS.recentTargetFolderIds]) }
  )
  try {
    const outcome = await cleanupAuxiliaryStoresOnBookmarkRemoved(['bm-1', 'folder-del'])
    assert.equal(outcome.readLaterUnboundCount, 1)
    assert.deepEqual(outcome.removedWorkspacePinnedIds, ['bm-1'])
    assert.equal(outcome.errors.length, 1)
    assert.match(outcome.errors[0], /最近移动目录清理失败/)
    const readLater = env.store[READ_LATER_STORAGE_KEY] as { items: Array<{ bookmarkId?: string }> }
    assert.equal(readLater.items[0].bookmarkId, undefined)
    const workspaceSettings = env.store[STORAGE_KEYS.newTabWorkspaceSettings] as { workspaces: Array<{ pinnedIds: string[] }> }
    assert.deepEqual(workspaceSettings.workspaces[0].pinnedIds, ['bm-keep'])
  } finally {
    env.restore()
  }
})

test('invalidateNewtabLocalCachesAfterRestore clears local mirrors and writes restore marker', async () => {
  const env = installMockChromeLocalStorage({})
  const memory = new Map<string, string>([
    [NEWTAB_BOOKMARK_PREBOOT_LOCAL_KEY, '{"updatedAt":100}'],
    [NEWTAB_PRIVACY_MODE_LOCAL_MIRROR_KEY, '1'],
    [NEWTAB_GLASS_SETTINGS_LOCAL_CACHE_KEY, '{"tint":25}'],
    ['unrelatedKey', 'keep-me']
  ])
  const storage = {
    removeItem(key: string) {
      memory.delete(key)
    }
  }
  try {
    const restoredAt = await invalidateNewtabLocalCachesAfterRestore(1730000000000, storage)
    assert.equal(restoredAt, 1730000000000)
    assert.equal(env.store[BACKUP_RESTORED_AT_STORAGE_KEY], 1730000000000)
    for (const key of NEWTAB_LOCAL_CACHE_KEYS) {
      assert.equal(memory.has(key), false)
    }
    assert.equal(memory.get('unrelatedKey'), 'keep-me')
    assert.equal(clearNewtabLocalMirrorCaches(storage), true)
    assert.equal(isNewtabPrebootStaleForRestore(1730000000000, 1729999999999), true)
    assert.equal(isNewtabPrebootStaleForRestore(1730000000000, 1730000000000), false)
    assert.equal(isNewtabPrebootStaleForRestore(1730000000000, undefined), true)
    assert.equal(isNewtabPrebootStaleForRestore(undefined, 100), false)
  } finally {
    env.restore()
  }
})
