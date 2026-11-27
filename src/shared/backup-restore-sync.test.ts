import { normalizeFolderSettingsWithDefault } from '../newtab/folder-settings.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { STORAGE_KEYS } from './constants.js'
import {
  BACKUP_RESTORED_AT_STORAGE_KEY,
  FOLDER_CLEANUP_REDIRECT_JOURNAL_KEY,
  cleanupAuxiliaryStoresOnBookmarkRemoved,
  clearNewtabLocalMirrorCaches,
  invalidateNewtabLocalCachesAfterRestore,
  isNewtabPrebootStaleForRestore,
  migrateFolderReferencesAfterCleanup,
  NEWTAB_LOCAL_CACHE_KEYS,
  captureRecentTargetFolderIdsSnapshotDetailed,
  readRecreatedFolderAliasesFromJournal,
  remapRecentTargetFolderIds,
  restoreFolderReferencesAfterUndo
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

function makeFolderNode(id: string, title: string, children: chrome.bookmarks.BookmarkTreeNode[] = [], parentId?: string): chrome.bookmarks.BookmarkTreeNode {
  return {
    id,
    title,
    ...(parentId ? { parentId } : {}),
    children: children.map((child, index) => ({ ...child, parentId: id, index }))
  } as chrome.bookmarks.BookmarkTreeNode
}

function makeUrlNode(id: string, title: string, url: string): chrome.bookmarks.BookmarkTreeNode {
  return { id, title, url } as chrome.bookmarks.BookmarkTreeNode
}

test('migrateFolderReferencesAfterCleanup remaps newTab sources, recent folders (even after SW onRemoved prune), and ignore rules without duplicates', async () => {
  const postMergeRoot = makeFolderNode('0', '', [
    makeFolderNode('1', '书签栏', [
      makeFolderNode('keeper', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example.com')]),
      makeFolderNode('other', 'Tools', [makeUrlNode('b2', 'Tool', 'https://tool.example.com')])
    ])
  ])

  const env = installMockChromeLocalStorage({
    [STORAGE_KEYS.newTabFolderSettings]: {
      selectedFolderIds: ['dup1', 'other', 'keeper'],
      hideFolderNames: true,
      browseMode: 'navigation'
    },
    // Simulate SW onRemoved having already pruned 'dup1' before options migration runs
    [STORAGE_KEYS.recentTargetFolderIds]: ['other'],
    [STORAGE_KEYS.ignoreRules]: {
      bookmarks: [{ bookmarkId: 'b9', title: 'KeepBM', url: 'https://keep.example', createdAt: 5 }],
      domains: [{ domain: 'ignore.example', createdAt: 6 }],
      folders: [
        { folderId: 'dup1', title: 'dev', path: '书签栏 / dev', createdAt: 100 },
        { folderId: 'other', title: 'Tools', path: '书签栏 / Tools', createdAt: 200 },
        { folderId: 'keeper', title: 'Dev', path: '书签栏 / Dev', createdAt: 300 }
      ]
    }
  })

  try {
    const result = await migrateFolderReferencesAfterCleanup({
      mappings: [{ fromFolderId: 'dup1', toFolderId: 'keeper' }],
      rootNode: postMergeRoot,
      preOperationRecentTargetFolderIds: ['dup1', 'other']
    })

    assert.equal(result.changed, true)
    assert.deepEqual(result.errors, [])
    assert.ok(result.snapshot)

    assert.deepEqual(env.store[STORAGE_KEYS.newTabFolderSettings], {
      selectedFolderIds: ['keeper', 'other'],
      hideFolderNames: true,
      browseMode: 'navigation'
    })
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['keeper', 'other'])
    const ignore = env.store[STORAGE_KEYS.ignoreRules] as {
      bookmarks: unknown[]
      domains: unknown[]
      folders: Array<{ folderId: string; title: string; path: string; createdAt: number }>
    }
    assert.equal(ignore.bookmarks.length, 1)
    assert.equal(ignore.domains.length, 1)
    assert.deepEqual(ignore.folders, [
      { folderId: 'keeper', title: 'Dev', path: '书签栏 / Dev', createdAt: 100 },
      { folderId: 'other', title: 'Tools', path: '书签栏 / Tools', createdAt: 200 }
    ])

    // Undo recreates dup1 as dup1-new
    const postUndoRoot = makeFolderNode('0', '', [
      makeFolderNode('1', '书签栏', [
        makeFolderNode('keeper', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example.com')]),
        makeFolderNode('dup1-new', 'dev', [makeUrlNode('b3', 'Sub', 'https://sub.example.com')]),
        makeFolderNode('other', 'Tools', [makeUrlNode('b2', 'Tool', 'https://tool.example.com')])
      ])
    ])
    const undoRes = await restoreFolderReferencesAfterUndo({
      snapshot: result.snapshot,
      recreatedFolderIdMap: { dup1: 'dup1-new' },
      rootNode: postUndoRoot
    })
    assert.equal(undoRes.changed, true)
    assert.deepEqual(undoRes.errors, [])
    assert.equal(undoRes.remainingSnapshot, null)
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['dup1-new', 'other', 'keeper'])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['dup1-new', 'other'])
    assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: unknown[] }).folders, [
      { folderId: 'dup1-new', title: 'dev', path: '书签栏 / dev', createdAt: 100 },
      { folderId: 'other', title: 'Tools', path: '书签栏 / Tools', createdAt: 200 },
      { folderId: 'keeper', title: 'Dev', path: '书签栏 / Dev', createdAt: 300 }
    ])
  } finally {
    env.restore()
  }
})

test('migrateFolderReferencesAfterCleanup falls back to default NewTab source when deleting sole empty folder and restores on undo', async () => {
  const postDeleteRoot = makeFolderNode('0', '', [
    makeFolderNode('1', '书签栏', [makeUrlNode('b1', 'Home', 'https://home.example.com')])
  ])

  const env = installMockChromeLocalStorage({
    [STORAGE_KEYS.newTabFolderSettings]: {
      selectedFolderIds: ['empty-1'],
      hideFolderNames: false,
      browseMode: 'expanded'
    },
    [STORAGE_KEYS.recentTargetFolderIds]: ['empty-1', 'keep-recent'],
    [STORAGE_KEYS.ignoreRules]: {
      bookmarks: [],
      domains: [],
      folders: [{ folderId: 'empty-1', title: 'Empty', path: '书签栏 / Empty', createdAt: 55 }]
    }
  })

  try {
    const result = await migrateFolderReferencesAfterCleanup({
      mappings: [{ fromFolderId: 'empty-1', toFolderId: null }],
      rootNode: postDeleteRoot,
      preOperationRecentTargetFolderIds: ['empty-1', 'keep-recent']
    })

    assert.equal(result.changed, true)
    assert.equal(result.usedNewTabDefaultFallback, true)
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['1'])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['keep-recent'])
    assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: unknown[] }).folders, [])

    const postUndoRoot = makeFolderNode('0', '', [
      makeFolderNode('1', '书签栏', [
        makeUrlNode('b1', 'Home', 'https://home.example.com'),
        makeFolderNode('empty-recreated', 'Empty', [])
      ])
    ])
    const undoRes = await restoreFolderReferencesAfterUndo({
      snapshot: result.snapshot,
      recreatedFolderIdMap: { 'empty-1': 'empty-recreated' },
      rootNode: postUndoRoot
    })
    assert.equal(undoRes.changed, true)
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['empty-recreated'])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['empty-recreated', 'keep-recent'])
    assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: unknown[] }).folders, [
      { folderId: 'empty-recreated', title: 'Empty', path: '书签栏 / Empty', createdAt: 55 }
    ])
  } finally {
    env.restore()
  }
})

test('migrateFolderReferencesAfterCleanup unwraps wrapper chains, refreshes descendant ignore paths, and preserves concurrent edits across partial & full undo', async () => {
  const postUnwrapRoot = makeFolderNode('0', '', [
    makeFolderNode('1', '书签栏', [
      makeFolderNode('target', 'Projects', [
        makeUrlNode('b1', 'P1', 'https://p1.example'),
        makeFolderNode('sub', 'Sub', [makeUrlNode('b2', 'P2', 'https://p2.example')])
      ]),
      makeFolderNode('keeper2', 'Work', [makeUrlNode('b3', 'W1', 'https://w1.example')]),
      makeFolderNode('extra', 'Extra', [makeUrlNode('b4', 'E1', 'https://e1.example')])
    ])
  ])

  const env = installMockChromeLocalStorage({
    [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['outer', 'dup2'], hideFolderNames: false, browseMode: 'expanded' },
    [STORAGE_KEYS.recentTargetFolderIds]: ['outer', 'dup2'],
    [STORAGE_KEYS.ignoreRules]: {
      bookmarks: [],
      domains: [],
      folders: [
        { folderId: 'outer', title: 'Outer', path: '书签栏 / Outer', createdAt: 10 },
        { folderId: 'sub', title: 'Sub', path: '书签栏 / Outer / Inner / Projects / Sub', createdAt: 20 }
      ]
    }
  })

  try {
    const applied = await migrateFolderReferencesAfterCleanup({
      mappings: [
        { fromFolderId: 'outer', toFolderId: 'target' },
        { fromFolderId: 'inner', toFolderId: 'target' },
        { fromFolderId: 'dup2', toFolderId: 'keeper2' }
      ],
      rootNode: postUnwrapRoot
    })
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['target', 'keeper2'])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['target', 'keeper2'])
    assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: unknown[] }).folders, [
      { folderId: 'target', title: 'Projects', path: '书签栏 / Projects', createdAt: 10 },
      { folderId: 'sub', title: 'Sub', path: '书签栏 / Projects / Sub', createdAt: 20 }
    ])

    // User concurrently adds 'extra' to NewTab sources and moves a bookmark to 'extra' before partial undo
    ;(env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds = ['target', 'keeper2', 'extra']
    env.store[STORAGE_KEYS.recentTargetFolderIds] = ['extra', 'target', 'keeper2']

    // Partial undo: only wrapper ('outer','inner') is recreated; 'dup2' failed and remains pending
    const partialUndoRoot = makeFolderNode('0', '', [
      makeFolderNode('1', '书签栏', [
        makeFolderNode('outer-new', 'Outer', [
          makeFolderNode('inner-new', 'Inner', [
            makeFolderNode('target', 'Projects', [
              makeUrlNode('b1', 'P1', 'https://p1.example'),
              makeFolderNode('sub', 'Sub', [makeUrlNode('b2', 'P2', 'https://p2.example')])
            ])
          ])
        ]),
        makeFolderNode('keeper2', 'Work', [makeUrlNode('b3', 'W1', 'https://w1.example')]),
        makeFolderNode('extra', 'Extra', [makeUrlNode('b4', 'E1', 'https://e1.example')])
      ])
    ])

    const partialUndo = await restoreFolderReferencesAfterUndo({
      snapshot: applied.snapshot,
      recreatedFolderIdMap: { outer: 'outer-new', inner: 'inner-new' },
      rootNode: partialUndoRoot
    })
    assert.equal(partialUndo.changed, true)
    assert.ok(partialUndo.remainingSnapshot)
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['outer-new', 'keeper2', 'extra'])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['extra', 'outer-new', 'keeper2'])
    assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: unknown[] }).folders, [
      { folderId: 'outer-new', title: 'Outer', path: '书签栏 / Outer', createdAt: 10 },
      { folderId: 'sub', title: 'Sub', path: '书签栏 / Outer / Inner / Projects / Sub', createdAt: 20 }
    ])

    // Second undo retries 'dup2' -> 'dup2-new'
    const fullUndoRoot = makeFolderNode('0', '', [
      makeFolderNode('1', '书签栏', [
        makeFolderNode('outer-new', 'Outer', [
          makeFolderNode('inner-new', 'Inner', [
            makeFolderNode('target', 'Projects', [makeUrlNode('b1', 'P1', 'https://p1.example')])
          ])
        ]),
        makeFolderNode('keeper2', 'Work', [makeUrlNode('b3', 'W1', 'https://w1.example')]),
        makeFolderNode('dup2-new', 'work', []),
        makeFolderNode('extra', 'Extra', [makeUrlNode('b4', 'E1', 'https://e1.example')])
      ])
    ])
    const retryUndo = await restoreFolderReferencesAfterUndo({
      snapshot: partialUndo.remainingSnapshot,
      recreatedFolderIdMap: { dup2: 'dup2-new' },
      rootNode: fullUndoRoot
    })
    assert.equal(retryUndo.remainingSnapshot, null)
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['outer-new', 'dup2-new', 'extra'])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['extra', 'outer-new', 'dup2-new'])
  } finally {
    env.restore()
  }
})

test('migrateFolderReferencesAfterCleanup isolates storage write failures, logs [Curator] warning, and does not throw', async () => {
  const root = makeFolderNode('0', '', [
    makeFolderNode('1', '书签栏', [makeFolderNode('keeper', 'Dev', [makeUrlNode('b1', 'A', 'https://a.example')])])
  ])
  const env = installMockChromeLocalStorage(
    {
      [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['dup'], hideFolderNames: false, browseMode: 'expanded' },
      [STORAGE_KEYS.recentTargetFolderIds]: ['dup'],
      [STORAGE_KEYS.ignoreRules]: { bookmarks: [], domains: [], folders: [{ folderId: 'dup', title: 'dev', path: '书签栏 / dev', createdAt: 1 }] }
    },
    { failSetKeys: new Set([STORAGE_KEYS.recentTargetFolderIds]) }
  )
  const warnings: string[] = []
  const origWarn = console.warn
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')) }
  try {
    const res = await migrateFolderReferencesAfterCleanup({
      mappings: [{ fromFolderId: 'dup', toFolderId: 'keeper' }],
      rootNode: root
    })
    assert.equal(res.changed, true)
    assert.equal(res.errors.length, 1)
    assert.match(res.errors[0], /最近移动目录同步失败/)
    assert.ok(warnings.some((line) => line.includes('[Curator]')))
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['keeper'])
    assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string }> }).folders.map((f) => f.folderId), ['keeper'])
    // Failed key remained intact without throwing
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['dup'])
  } finally {
    console.warn = origWarn
    env.restore()
  }
})

test('Issue 1: concurrent cleanups W->T and T->K compose via redirect journal and live tree without leaving dead ID T', async () => {
  const env = installMockChromeLocalStorage({
    [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['W'], hideFolderNames: false, browseMode: 'expanded' },
    [STORAGE_KEYS.recentTargetFolderIds]: ['W'],
    [STORAGE_KEYS.ignoreRules]: {
      bookmarks: [],
      domains: [],
      folders: [{ folderId: 'W', title: 'W', path: '书签栏 / W', createdAt: 100 }]
    }
  })

  // Mock live chrome.bookmarks.getTree reflecting final state where W and T are gone and K holds bookmarks
  const finalRoot = makeFolderNode('0', '', [
    makeFolderNode('1', '书签栏', [
      makeFolderNode('K', 'Keep', [makeUrlNode('b1', 'Docs', 'https://docs.example')])
    ])
  ])
  ;(globalThis.chrome as unknown as Record<string, unknown>).bookmarks = {
    getTree(cb: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) {
      cb([structuredClone(finalRoot)])
    }
  }

  try {
    // Page 1 captured preRecent=['W'] before unwrapping W->T, SW pruned W and T
    await cleanupAuxiliaryStoresOnBookmarkRemoved(['W', 'T'])
    // Page 2 finished merging T->K and migrating references BEFORE Page 1 resumed
    const page2Res = await migrateFolderReferencesAfterCleanup({
      mappings: [{ fromFolderId: 'T', toFolderId: 'K' }],
      preOperationRecentTargetFolderIds: []
    })
    assert.deepEqual(page2Res.errors, [])

    // Now Page 1 resumes with its earlier mapping W->T (no stale rootNode passed)
    const page1Res = await migrateFolderReferencesAfterCleanup({
      mappings: [{ fromFolderId: 'W', toFolderId: 'T' }],
      preOperationRecentTargetFolderIds: ['W']
    })
    assert.deepEqual(page1Res.errors, [])
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['K'])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['K'])
    assert.deepEqual(
      (env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string; title: string; path: string }> }).folders.map((f) => ({ folderId: f.folderId, title: f.title, path: f.path })),
      [{ folderId: 'K', title: 'Keep', path: '书签栏 / Keep' }]
    )
  } finally {
    env.restore()
  }
})

test('Issue 2: recentTargetFolderIds preserves exact order [K, Y, X] when SW already pruned D and E from [D, E, K, X]', async () => {
  const root = makeFolderNode('0', '', [
    makeFolderNode('1', '书签栏', [
      makeFolderNode('K', 'Keep', [makeUrlNode('b1', 'A', 'https://a.example')]),
      makeFolderNode('Y', 'TargetY', [makeUrlNode('b2', 'B', 'https://b.example')]),
      makeFolderNode('X', 'OtherX', [makeUrlNode('b3', 'C', 'https://c.example')])
    ])
  ])
  const env = installMockChromeLocalStorage({
    [STORAGE_KEYS.recentTargetFolderIds]: ['D', 'E', 'K', 'X']
  })
  try {
    await cleanupAuxiliaryStoresOnBookmarkRemoved(['D', 'E'])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['K', 'X'])
    const res = await migrateFolderReferencesAfterCleanup({
      mappings: [
        { fromFolderId: 'D', toFolderId: 'K' },
        { fromFolderId: 'E', toFolderId: 'Y' }
      ],
      rootNode: root,
      preOperationRecentTargetFolderIds: ['D', 'E', 'K', 'X']
    })
    assert.deepEqual(res.errors, [])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['K', 'Y', 'X'])
  } finally {
    env.restore()
  }
})

test('Issue 3: undo 3-way merge restores pure-empty selectedFolderIds, keeps [D-new, X, K, Z] order, preserves user-readded K/900 ignore rule, and refreshes Sub path under recreated DEV', async () => {
  // 3a: [E, X] delete E -> [X], user appends Z -> [X, Z], undo E->E' => [E', X, Z] for BOTH selected and recent
  {
    const rootAfter = makeFolderNode('0', '', [makeFolderNode('1', '书签栏', [makeFolderNode('X', 'X'), makeFolderNode('Z', 'Z')])])
    const rootUndo = makeFolderNode('0', '', [makeFolderNode('1', '书签栏', [makeFolderNode('E-new', 'E'), makeFolderNode('X', 'X'), makeFolderNode('Z', 'Z')])])
    const env = installMockChromeLocalStorage({
      [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['E', 'X'], hideFolderNames: false, browseMode: 'expanded' },
      [STORAGE_KEYS.recentTargetFolderIds]: ['E', 'X']
    })
    try {
      const mig = await migrateFolderReferencesAfterCleanup({ mappings: [{ fromFolderId: 'E', toFolderId: null }], rootNode: rootAfter })
      ;(env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds = ['X', 'Z']
      env.store[STORAGE_KEYS.recentTargetFolderIds] = ['X', 'Z']
      const undo = await restoreFolderReferencesAfterUndo({ snapshot: mig.snapshot, recreatedFolderIdMap: { E: 'E-new' }, rootNode: rootUndo })
      assert.deepEqual(undo.errors, [])
      assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['E-new', 'X', 'Z'])
      assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['E-new', 'X', 'Z'])
    } finally {
      env.restore()
    }
  }

  // 3b: [D, X, K] merge D->K -> [K, X], user appends Z -> [K, X, Z], undo D->D' => [D', X, K, Z]
  {
    const rootAfter = makeFolderNode('0', '', [makeFolderNode('1', '书签栏', [makeFolderNode('K', 'K'), makeFolderNode('X', 'X'), makeFolderNode('Z', 'Z')])])
    const rootUndo = makeFolderNode('0', '', [makeFolderNode('1', '书签栏', [makeFolderNode('D-new', 'D'), makeFolderNode('X', 'X'), makeFolderNode('K', 'K'), makeFolderNode('Z', 'Z')])])
    const env = installMockChromeLocalStorage({
      [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['D', 'X', 'K'], hideFolderNames: false, browseMode: 'expanded' },
      [STORAGE_KEYS.recentTargetFolderIds]: ['D', 'X', 'K']
    })
    try {
      const mig = await migrateFolderReferencesAfterCleanup({ mappings: [{ fromFolderId: 'D', toFolderId: 'K' }], rootNode: rootAfter })
      ;(env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds = ['K', 'X', 'Z']
      env.store[STORAGE_KEYS.recentTargetFolderIds] = ['K', 'X', 'Z']
      const undo = await restoreFolderReferencesAfterUndo({ snapshot: mig.snapshot, recreatedFolderIdMap: { D: 'D-new' }, rootNode: rootUndo })
      assert.deepEqual(undo.errors, [])
      assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['D-new', 'X', 'K', 'Z'])
      assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['D-new', 'X', 'K', 'Z'])
    } finally {
      env.restore()
    }
  }

  // 3c & 3d: user removes migrated K/100 and re-adds K/900 -> undo preserves K/900; Sub inside DEV refreshed to Bar / DEV / Sub even with unrelated ignore added
  {
    const rootAfter = makeFolderNode('0', '', [
      makeFolderNode('1', 'Bar', [
        makeFolderNode('Dev', 'Dev', [makeFolderNode('Sub', 'Sub')]),
        makeFolderNode('Other', 'Other')
      ])
    ])
    const rootUndo = makeFolderNode('0', '', [
      makeFolderNode('1', 'Bar', [
        makeFolderNode('Dev', 'Dev'),
        makeFolderNode('DEV-new', 'DEV', [makeFolderNode('Sub', 'Sub')]),
        makeFolderNode('Other', 'Other')
      ])
    ])
    const env = installMockChromeLocalStorage({
      [STORAGE_KEYS.ignoreRules]: {
        bookmarks: [],
        domains: [],
        folders: [
          { folderId: 'DEV', title: 'DEV', path: 'Bar / DEV', createdAt: 100 },
          { folderId: 'Sub', title: 'Sub', path: 'Bar / DEV / Sub', createdAt: 200 }
        ]
      }
    })
    try {
      const mig = await migrateFolderReferencesAfterCleanup({ mappings: [{ fromFolderId: 'DEV', toFolderId: 'Dev' }], rootNode: rootAfter })
      // User replaces migrated Dev/100 with manual Dev/900 and adds unrelated Other/950
      env.store[STORAGE_KEYS.ignoreRules] = {
        bookmarks: [],
        domains: [],
        folders: [
          { folderId: 'Dev', title: 'Dev', path: 'Bar / Dev', createdAt: 900 },
          { folderId: 'Sub', title: 'Sub', path: 'Bar / Dev / Sub', createdAt: 200 },
          { folderId: 'Other', title: 'Other', path: 'Bar / Other', createdAt: 950 }
        ]
      }
      const undo = await restoreFolderReferencesAfterUndo({ snapshot: mig.snapshot, recreatedFolderIdMap: { DEV: 'DEV-new' }, rootNode: rootUndo })
      assert.deepEqual(undo.errors, [])
      const folders = (env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string; path: string; createdAt: number }> }).folders
      assert.ok(folders.some((f) => f.folderId === 'Dev' && f.createdAt === 900), 'User-readded Dev/900 must be preserved')
      assert.ok(!folders.some((f) => f.folderId === 'DEV-new' && f.createdAt === 100), 'Deleted migrated rule should not overwrite manual Dev/900')
      const subRule = folders.find((f) => f.folderId === 'Sub')
      assert.equal(subRule?.path, 'Bar / DEV / Sub', 'Subfolder ignore rule path must refresh back to Bar / DEV / Sub')
      assert.ok(folders.some((f) => f.folderId === 'Other' && f.createdAt === 950))
    } finally {
      env.restore()
    }
  }
})

test('Issue 4: transient getBookmarkTree failure does not lock selectedFolderIds to [] and reports warning while auto-default recovers', async () => {
  const healthyRoot = makeFolderNode('0', '', [
    makeFolderNode('1', '书签栏', [makeUrlNode('b1', 'Home', 'https://home.example')])
  ])
  const env = installMockChromeLocalStorage({
    [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['E'], hideFolderNames: true, browseMode: 'navigation' }
  })
  ;(globalThis.chrome as unknown as Record<string, unknown>).bookmarks = {
    getTree(cb: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) {
      ;(globalThis.chrome as unknown as { runtime: { lastError?: { message: string } } }).runtime.lastError = { message: 'Temporary bookmark tree error' }
      cb([])
      ;(globalThis.chrome as unknown as { runtime: { lastError?: { message: string } } }).runtime.lastError = undefined
    }
  }
  try {
    const res = await migrateFolderReferencesAfterCleanup({ mappings: [{ fromFolderId: 'E', toFolderId: null }] })
    assert.ok(res.errors.length > 0, 'Must report explicit warning error when getBookmarkTree fails')
    const rawSettings = env.store[STORAGE_KEYS.newTabFolderSettings] as Record<string, unknown>
    assert.equal(Object.prototype.hasOwnProperty.call(rawSettings, 'selectedFolderIds'), false, 'Must omit selectedFolderIds instead of persisting explicit []')
    assert.equal(rawSettings.hideFolderNames, true)
    assert.equal(rawSettings.browseMode, 'navigation')

    // Once bookmark tree reading recovers, NewTab auto-resolves Bookmarks Bar '1'
    const resolved = normalizeFolderSettingsWithDefault(rawSettings, healthyRoot)
    assert.deepEqual(resolved.selectedFolderIds, ['1'])

    // Undo after recovery still restores E-new
    const rootUndo = makeFolderNode('0', '', [
      makeFolderNode('1', '书签栏', [makeUrlNode('b1', 'Home', 'https://home.example'), makeFolderNode('E-new', 'E')])
    ])
    const undo = await restoreFolderReferencesAfterUndo({ snapshot: res.snapshot, recreatedFolderIdMap: { E: 'E-new' }, rootNode: rootUndo })
    assert.deepEqual(undo.errors, [])
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['E-new'])
  } finally {
    env.restore()
  }
})

test('Issue 5: partial undo with storage failure preserves already-recreated alias 9001 across retry rounds and supports reference-only retry', async () => {
  const rootAfter = makeFolderNode('0', '', [
    makeFolderNode('1', '书签栏', [makeFolderNode('K1', 'K1'), makeFolderNode('K2', 'K2')])
  ])
  const rootRound1 = makeFolderNode('0', '', [
    makeFolderNode('1', '书签栏', [makeFolderNode('K1', 'K1'), makeFolderNode('9001', 'D1'), makeFolderNode('K2', 'K2')])
  ])
  const rootRound2 = makeFolderNode('0', '', [
    makeFolderNode('1', '书签栏', [makeFolderNode('K1', 'K1'), makeFolderNode('9001', 'D1'), makeFolderNode('K2', 'K2'), makeFolderNode('9002', 'D2')])
  ])

  const failSetKeys = new Set<string>()
  const env = installMockChromeLocalStorage(
    {
      [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['D1', 'D2'], hideFolderNames: false, browseMode: 'expanded' },
      [STORAGE_KEYS.recentTargetFolderIds]: ['D1', 'D2'],
      [STORAGE_KEYS.ignoreRules]: {
        bookmarks: [],
        domains: [],
        folders: [
          { folderId: 'D1', title: 'D1', path: '书签栏 / D1', createdAt: 10 },
          { folderId: 'D2', title: 'D2', path: '书签栏 / D2', createdAt: 20 }
        ]
      }
    },
    { failSetKeys }
  )

  try {
    const mig = await migrateFolderReferencesAfterCleanup({
      mappings: [
        { fromFolderId: 'D1', toFolderId: 'K1' },
        { fromFolderId: 'D2', toFolderId: 'K2' }
      ],
      rootNode: rootAfter
    })
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['K1', 'K2'])

    // Round 1 undo: D1->9001 recreated, D2 failed in tree, AND newTabFolderSettings write fails
    failSetKeys.add(STORAGE_KEYS.newTabFolderSettings)
    const undo1 = await restoreFolderReferencesAfterUndo({
      snapshot: mig.snapshot,
      recreatedFolderIdMap: { D1: '9001' },
      rootNode: rootRound1
    })
    assert.equal(undo1.errors.length, 1)
    assert.ok(undo1.remainingSnapshot)
    assert.deepEqual(undo1.remainingSnapshot.pendingRecreatedFolderIdMap, { D1: '9001' })
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['K1', 'K2'])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['9001', 'K2'])

    // Round 2 undo: D2->9002 recreated in tree, newTabFolderSettings STILL fails once more
    const undo2 = await restoreFolderReferencesAfterUndo({
      snapshot: undo1.remainingSnapshot,
      recreatedFolderIdMap: { D2: '9002' },
      rootNode: rootRound2
    })
    assert.equal(undo2.errors.length, 1)
    assert.ok(undo2.remainingSnapshot)
    assert.deepEqual(undo2.remainingSnapshot.pendingRecreatedFolderIdMap, { D1: '9001', D2: '9002' })
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['9001', '9002'])

    // Round 3: storage fixed, reference-only retry with empty recreatedFolderIdMap completes newTabFolderSettings
    failSetKeys.clear()
    const undo3 = await restoreFolderReferencesAfterUndo({
      snapshot: undo2.remainingSnapshot,
      recreatedFolderIdMap: {},
      rootNode: rootRound2
    })
    assert.deepEqual(undo3.errors, [])
    assert.equal(undo3.remainingSnapshot, null)
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['9001', '9002'])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['9001', '9002'])
    assert.deepEqual(
      (env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string }> }).folders.map((f) => f.folderId),
      ['9001', '9002']
    )
  } finally {
    env.restore()
  }
})

test('R2 Issue 1A: A migrates W->T after B deleted T (before B migrates T->K) -> B compensates pending fallback so all 3 stores converge to K', async () => {
  const env = installMockChromeLocalStorage({
    [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['W'], hideFolderNames: false, browseMode: 'expanded' },
    [STORAGE_KEYS.recentTargetFolderIds]: ['W'],
    [STORAGE_KEYS.ignoreRules]: {
      bookmarks: [],
      domains: [],
      folders: [{ folderId: 'W', title: 'W', path: '书签栏 / W', createdAt: 100 }]
    }
  })

  const finalRoot = makeFolderNode('0', '', [
    makeFolderNode('1', '书签栏', [
      makeUrlNode('home', 'Home', 'https://home.example'),
      makeFolderNode('K', 'Keep', [makeUrlNode('b1', 'Docs', 'https://docs.example')])
    ])
  ])
  ;(globalThis.chrome as unknown as Record<string, unknown>).bookmarks = {
    getTree(cb: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) {
      cb([structuredClone(finalRoot)])
    }
  }

  try {
    // Both A (W->T) and B (T->K) deleted folders and SW pruned W and T, before either migration ran
    await cleanupAuxiliaryStoresOnBookmarkRemoved(['W', 'T'])

    // A runs FIRST while T is already gone
    const resA = await migrateFolderReferencesAfterCleanup({
      mappings: [{ fromFolderId: 'W', toFolderId: 'T' }],
      preOperationRecentTargetFolderIds: ['W']
    })
    assert.deepEqual(resA.errors, [])

    // B runs SECOND and resolves pending W->T->K fallback
    const resB = await migrateFolderReferencesAfterCleanup({
      mappings: [{ fromFolderId: 'T', toFolderId: 'K' }],
      preOperationRecentTargetFolderIds: []
    })
    assert.deepEqual(resB.errors, [])
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['K'])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['K'])
    assert.deepEqual(
      (env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string; title: string; path: string }> }).folders.map((f) => ({ folderId: f.folderId, title: f.title, path: f.path })),
      [{ folderId: 'K', title: 'Keep', path: '书签栏 / Keep' }]
    )
  } finally {
    env.restore()
  }
})

test('R2 Issue 1B: B finishes T->K then A finishes W->T; reverse-order undo B->A steps refs K -> T-new -> W-new and publishes journal aliases', async () => {
  let currentRoot = makeFolderNode('0', '', [
    makeFolderNode('1', '书签栏', [
      makeFolderNode('K', 'Keep', [makeUrlNode('b1', 'Docs', 'https://docs.example')])
    ])
  ])
  const env = installMockChromeLocalStorage({
    [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['W'], hideFolderNames: false, browseMode: 'expanded' },
    [STORAGE_KEYS.recentTargetFolderIds]: ['W'],
    [STORAGE_KEYS.ignoreRules]: {
      bookmarks: [],
      domains: [],
      folders: [{ folderId: 'W', title: 'W', path: '书签栏 / W', createdAt: 100 }]
    }
  })
  ;(globalThis.chrome as unknown as Record<string, unknown>).bookmarks = {
    getTree(cb: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) {
      cb([structuredClone(currentRoot)])
    }
  }

  try {
    await cleanupAuxiliaryStoresOnBookmarkRemoved(['W', 'T'])
    // B runs first (0 direct hits, must still return snapshot!)
    const resB = await migrateFolderReferencesAfterCleanup({
      mappings: [{ fromFolderId: 'T', toFolderId: 'K' }],
      preOperationRecentTargetFolderIds: []
    })
    assert.ok(resB.snapshot, 'B must return snapshot even with 0 direct hits')

    // A runs second -> composes W->T->K
    const resA = await migrateFolderReferencesAfterCleanup({
      mappings: [{ fromFolderId: 'W', toFolderId: 'T' }],
      preOperationRecentTargetFolderIds: ['W']
    })
    assert.ok(resA.snapshot)
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['K'])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['K'])
    assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string }> }).folders.map((f) => f.folderId), ['K'])

    // Reverse undo 1: B recreates T as 9001 -> refs must step back K -> 9001 and journal records T->9001
    currentRoot = makeFolderNode('0', '', [
      makeFolderNode('1', '书签栏', [
        makeFolderNode('K', 'Keep', []),
        makeFolderNode('9001', 'T', [makeUrlNode('b1', 'Docs', 'https://docs.example')])
      ])
    ])
    const undoB = await restoreFolderReferencesAfterUndo({
      snapshot: resB.snapshot,
      recreatedFolderIdMap: { T: '9001' }
    })
    assert.deepEqual(undoB.errors, [])
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['9001'])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['9001'])
    assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string; path: string }> }).folders.map((f) => ({ folderId: f.folderId, path: f.path })), [{ folderId: '9001', path: '书签栏 / T' }])
    assert.equal((await readRecreatedFolderAliasesFromJournal())['T'], '9001')

    // Reverse undo 2: A recreates W as 9002 wrapping 9001 -> refs step 9001 -> 9002
    currentRoot = makeFolderNode('0', '', [
      makeFolderNode('1', '书签栏', [
        makeFolderNode('K', 'Keep', []),
        makeFolderNode('9002', 'W', [makeFolderNode('9001', 'T', [makeUrlNode('b1', 'Docs', 'https://docs.example')])])
      ])
    ])
    const undoA = await restoreFolderReferencesAfterUndo({
      snapshot: resA.snapshot,
      recreatedFolderIdMap: { W: '9002' }
    })
    assert.deepEqual(undoA.errors, [])
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['9002'])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['9002'])
    assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string; path: string }> }).folders.map((f) => ({ folderId: f.folderId, path: f.path })), [{ folderId: '9002', path: '书签栏 / W' }])
  } finally {
    env.restore()
  }
})

test('R2 Issue 2: undo storage read failure and descendant-only ignore write failure both preserve pendingRecreatedFolderIdMap for retry', async () => {
  // 2a: getLocalStorage fails once during restoreFolderReferencesAfterUndo
  {
    const failGetKeys = new Set<string>()
    const rootAfter = makeFolderNode('0', '', [makeFolderNode('1', '书签栏', [makeFolderNode('K', 'K')])])
    const rootUndo = makeFolderNode('0', '', [makeFolderNode('1', '书签栏', [makeFolderNode('K', 'K'), makeFolderNode('9001', 'D')])])
    const env = installMockChromeLocalStorage(
      {
        [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['D'], hideFolderNames: false, browseMode: 'expanded' },
        [STORAGE_KEYS.recentTargetFolderIds]: ['D'],
        [STORAGE_KEYS.ignoreRules]: { bookmarks: [], domains: [], folders: [{ folderId: 'D', title: 'D', path: '书签栏 / D', createdAt: 10 }] }
      },
      { failGetKeys }
    )
    try {
      const mig = await migrateFolderReferencesAfterCleanup({ mappings: [{ fromFolderId: 'D', toFolderId: 'K' }], rootNode: rootAfter })
      failGetKeys.add(STORAGE_KEYS.newTabFolderSettings)
      const undo1 = await restoreFolderReferencesAfterUndo({ snapshot: mig.snapshot, recreatedFolderIdMap: { D: '9001' }, rootNode: rootUndo })
      assert.ok(undo1.errors.length > 0)
      assert.ok(undo1.remainingSnapshot)
      assert.deepEqual(undo1.remainingSnapshot.pendingRecreatedFolderIdMap, { D: '9001' })

      failGetKeys.clear()
      const undo2 = await restoreFolderReferencesAfterUndo({ snapshot: undo1.remainingSnapshot, recreatedFolderIdMap: {}, rootNode: rootUndo })
      assert.deepEqual(undo2.errors, [])
      assert.equal(undo2.remainingSnapshot, null)
      assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['9001'])
      assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['9001'])
      assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string }> }).folders.map((f) => f.folderId), ['9001'])
    } finally {
      env.restore()
    }
  }

  // 2b: Only descendant subfolder Sub is ignored; ignoreRules write fails once on undo -> retry restores Sub path
  {
    const failSetKeys = new Set<string>()
    const rootAfter = makeFolderNode('0', '', [makeFolderNode('1', 'Bar', [makeFolderNode('Dev', 'Dev', [makeFolderNode('Sub', 'Sub')])])])
    const rootUndo = makeFolderNode('0', '', [makeFolderNode('1', 'Bar', [makeFolderNode('Dev', 'Dev'), makeFolderNode('9001', 'DEV', [makeFolderNode('Sub', 'Sub')])])])
    const env = installMockChromeLocalStorage(
      {
        [STORAGE_KEYS.ignoreRules]: {
          bookmarks: [],
          domains: [],
          folders: [{ folderId: 'Sub', title: 'Sub', path: 'Bar / DEV / Sub', createdAt: 200 }]
        }
      },
      { failSetKeys }
    )
    try {
      const mig = await migrateFolderReferencesAfterCleanup({ mappings: [{ fromFolderId: 'DEV', toFolderId: 'Dev' }], rootNode: rootAfter })
      assert.equal((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ path: string }> }).folders[0].path, 'Bar / Dev / Sub')

      failSetKeys.add(STORAGE_KEYS.ignoreRules)
      const undo1 = await restoreFolderReferencesAfterUndo({ snapshot: mig.snapshot, recreatedFolderIdMap: { DEV: '9001' }, rootNode: rootUndo })
      assert.ok(undo1.errors.length > 0)
      assert.ok(undo1.remainingSnapshot)
      assert.deepEqual(undo1.remainingSnapshot.pendingRecreatedFolderIdMap, { DEV: '9001' })

      failSetKeys.clear()
      const undo2 = await restoreFolderReferencesAfterUndo({ snapshot: undo1.remainingSnapshot, recreatedFolderIdMap: {}, rootNode: rootUndo })
      assert.deepEqual(undo2.errors, [])
      assert.equal(undo2.remainingSnapshot, null)
      assert.equal((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ path: string }> }).folders[0].path, 'Bar / DEV / Sub')
    } finally {
      env.restore()
    }
  }
})

test('R2 Issue 4: captureRecentTargetFolderIdsSnapshotDetailed surfaces read failure into migrateFolderReferencesAfterCleanup errors', async () => {
  const failGetKeys = new Set<string>([STORAGE_KEYS.recentTargetFolderIds])
  const rootAfter = makeFolderNode('0', '', [makeFolderNode('1', '书签栏', [makeFolderNode('K', 'Keep')])])
  const env = installMockChromeLocalStorage(
    {
      [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['D'], hideFolderNames: false, browseMode: 'expanded' },
      [STORAGE_KEYS.recentTargetFolderIds]: ['D']
    },
    { failGetKeys }
  )
  try {
    const preRecent = await captureRecentTargetFolderIdsSnapshotDetailed()
    assert.equal(preRecent.ids, undefined)
    assert.ok(preRecent.error && preRecent.error.includes('读取清理前最近移动目录失败'))

    failGetKeys.clear()
    await cleanupAuxiliaryStoresOnBookmarkRemoved(['D'])
    const mig = await migrateFolderReferencesAfterCleanup({
      mappings: [{ fromFolderId: 'D', toFolderId: 'K' }],
      rootNode: rootAfter,
      preOperationRecentTargetFolderIds: preRecent.ids,
      preOperationRecentReadError: preRecent.error
    })
    assert.ok(mig.errors.some((e) => e.includes('读取清理前最近移动目录失败')), 'Must report pre-read error instead of silent success')
  } finally {
    env.restore()
  }
})

test('R2 Issue 5: explicit empty selectedFolderIds: [] saved by user after omitted fallback is preserved on undo', async () => {
  const env = installMockChromeLocalStorage({
    [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['E'], hideFolderNames: false, browseMode: 'expanded' }
  })
  ;(globalThis.chrome as unknown as Record<string, unknown>).bookmarks = {
    getTree(cb: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) {
      ;(globalThis.chrome as unknown as { runtime: { lastError?: { message: string } } }).runtime.lastError = { message: 'Temporary tree error' }
      cb([])
      ;(globalThis.chrome as unknown as { runtime: { lastError?: { message: string } } }).runtime.lastError = undefined
    }
  }
  try {
    const mig = await migrateFolderReferencesAfterCleanup({ mappings: [{ fromFolderId: 'E', toFolderId: null }] })
    assert.equal(Object.prototype.hasOwnProperty.call(env.store[STORAGE_KEYS.newTabFolderSettings] as Record<string, unknown>, 'selectedFolderIds'), false)

    // User opens NewTab and explicitly unchecks last source -> NewTab persists explicit []
    env.store[STORAGE_KEYS.newTabFolderSettings] = { selectedFolderIds: [], hideFolderNames: false, browseMode: 'expanded' }

    const rootUndo = makeFolderNode('0', '', [
      makeFolderNode('1', '书签栏', [makeUrlNode('home', 'Home', 'https://home.example'), makeFolderNode('9001', 'E')])
    ])
    const undo = await restoreFolderReferencesAfterUndo({
      snapshot: mig.snapshot,
      recreatedFolderIdMap: { E: '9001' },
      rootNode: rootUndo
    })
    assert.deepEqual(undo.errors, [])
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, [], 'User explicit empty selection [] must NOT be overwritten by undo')
  } finally {
    env.restore()
  }
})

test('R3 Issue 1: A-first then B-compensates followed by reverse-order undo B->A restores all 3 stores to 9001 then 9002', async () => {
  let currentRoot = makeFolderNode('0', '', [
    makeFolderNode('1', 'Bar', [
      makeUrlNode('home', 'Home', 'https://home.example'),
      makeFolderNode('K', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])
    ])
  ])
  const env = installMockChromeLocalStorage({
    [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['W'], hideFolderNames: false, browseMode: 'expanded' },
    [STORAGE_KEYS.recentTargetFolderIds]: ['W'],
    [STORAGE_KEYS.ignoreRules]: {
      bookmarks: [],
      domains: [],
      folders: [{ folderId: 'W', title: 'Wrap', path: 'Bar / Wrap', createdAt: 100 }]
    }
  })
  ;(globalThis.chrome as unknown as Record<string, unknown>).bookmarks = {
    getTree(cb: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) {
      cb([structuredClone(currentRoot)])
    }
  }

  try {
    await cleanupAuxiliaryStoresOnBookmarkRemoved(['W', 'T'])
    // A migrates first while T is already gone
    const resA = await migrateFolderReferencesAfterCleanup({
      mappings: [{ fromFolderId: 'W', toFolderId: 'T' }],
      preOperationRecentTargetFolderIds: ['W']
    })
    assert.deepEqual(resA.errors, [])
    // B migrates second and compensates A's pending fallback -> all 3 become K
    const resB = await migrateFolderReferencesAfterCleanup({
      mappings: [{ fromFolderId: 'T', toFolderId: 'K' }],
      preOperationRecentTargetFolderIds: []
    })
    assert.deepEqual(resB.errors, [])
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['K'])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['K'])
    assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string }> }).folders.map((f) => f.folderId), ['K'])

    // Reverse undo 1: B recreates T as 9001 -> all 3 stores step back to 9001 (NOT ['1'] / [])
    currentRoot = makeFolderNode('0', '', [
      makeFolderNode('1', 'Bar', [
        makeUrlNode('home', 'Home', 'https://home.example'),
        makeFolderNode('K', 'Dev', []),
        makeFolderNode('9001', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])
      ])
    ])
    const undoB = await restoreFolderReferencesAfterUndo({ snapshot: resB.snapshot, recreatedFolderIdMap: { T: '9001' } })
    assert.deepEqual(undoB.errors, [])
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['9001'])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['9001'])
    assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string }> }).folders.map((f) => f.folderId), ['9001'])

    // Reverse undo 2: A recreates W as 9002 wrapping 9001 -> all 3 stores restore to 9002
    currentRoot = makeFolderNode('0', '', [
      makeFolderNode('1', 'Bar', [
        makeUrlNode('home', 'Home', 'https://home.example'),
        makeFolderNode('K', 'Dev', []),
        makeFolderNode('9002', 'Wrap', [makeFolderNode('9001', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])])
      ])
    ])
    const undoA = await restoreFolderReferencesAfterUndo({ snapshot: resA.snapshot, recreatedFolderIdMap: { W: '9002' } })
    assert.deepEqual(undoA.errors, [])
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['9002'])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['9002'])
    assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string; path: string }> }).folders.map((f) => ({ folderId: f.folderId, path: f.path })), [{ folderId: '9002', path: 'Bar / Wrap' }])
  } finally {
    env.restore()
  }
})

test('R3 Issue 2: multi-source [W, X, K] preserves exact [K, X] forward and [9002, X, K] after B->A undo in both A-first and B-first orderings', async () => {
  for (const order of ['A-first', 'B-first'] as const) {
    let currentRoot = makeFolderNode('0', '', [
      makeFolderNode('1', 'Bar', [
        makeFolderNode('X', 'X', []),
        makeFolderNode('K', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])
      ])
    ])
    const env = installMockChromeLocalStorage({
      [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['W', 'X', 'K'], hideFolderNames: false, browseMode: 'expanded' },
      [STORAGE_KEYS.recentTargetFolderIds]: ['W', 'X', 'K'],
      [STORAGE_KEYS.ignoreRules]: {
        bookmarks: [],
        domains: [],
        folders: [
          { folderId: 'W', title: 'Wrap', path: 'Bar / Wrap', createdAt: 100 },
          { folderId: 'X', title: 'X', path: 'Bar / X', createdAt: 200 },
          { folderId: 'K', title: 'Dev', path: 'Bar / Dev', createdAt: 300 }
        ]
      }
    })
    ;(globalThis.chrome as unknown as Record<string, unknown>).bookmarks = {
      getTree(cb: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) {
        cb([structuredClone(currentRoot)])
      }
    }
    try {
      await cleanupAuxiliaryStoresOnBookmarkRemoved(['W', 'T'])
      let resA, resB
      if (order === 'A-first') {
        resA = await migrateFolderReferencesAfterCleanup({ mappings: [{ fromFolderId: 'W', toFolderId: 'T' }], preOperationRecentTargetFolderIds: ['W', 'X', 'K'] })
        resB = await migrateFolderReferencesAfterCleanup({ mappings: [{ fromFolderId: 'T', toFolderId: 'K' }], preOperationRecentTargetFolderIds: ['X', 'K'] })
      } else {
        resB = await migrateFolderReferencesAfterCleanup({ mappings: [{ fromFolderId: 'T', toFolderId: 'K' }], preOperationRecentTargetFolderIds: ['X', 'K'] })
        resA = await migrateFolderReferencesAfterCleanup({ mappings: [{ fromFolderId: 'W', toFolderId: 'T' }], preOperationRecentTargetFolderIds: ['W', 'X', 'K'] })
      }
      assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['K', 'X'], order + ' forward selected')
      assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['K', 'X'], order + ' forward recent')
      assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string }> }).folders.map((f) => f.folderId), ['K', 'X'], order + ' forward ignore')

      currentRoot = makeFolderNode('0', '', [
        makeFolderNode('1', 'Bar', [
          makeFolderNode('X', 'X', []),
          makeFolderNode('K', 'Dev', []),
          makeFolderNode('9001', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])
        ])
      ])
      const undoB = await restoreFolderReferencesAfterUndo({ snapshot: resB.snapshot, recreatedFolderIdMap: { T: '9001' } })
      assert.deepEqual(undoB.errors, [])
      assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['9001', 'X', 'K'], order + ' undoB selected')
      assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['9001', 'X', 'K'], order + ' undoB recent')
      assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string }> }).folders.map((f) => f.folderId), ['9001', 'X', 'K'], order + ' undoB ignore')

      currentRoot = makeFolderNode('0', '', [
        makeFolderNode('1', 'Bar', [
          makeFolderNode('X', 'X', []),
          makeFolderNode('K', 'Dev', []),
          makeFolderNode('9002', 'Wrap', [makeFolderNode('9001', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])])
        ])
      ])
      const undoA = await restoreFolderReferencesAfterUndo({ snapshot: resA.snapshot, recreatedFolderIdMap: { W: '9002' } })
      assert.deepEqual(undoA.errors, [])
      assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['9002', 'X', 'K'], order + ' undoA selected')
      assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['9002', 'X', 'K'], order + ' undoA recent')
      assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string }> }).folders.map((f) => f.folderId), ['9002', 'X', 'K'], order + ' undoA ignore')
    } finally {
      env.restore()
    }
  }
})

test('R3 Issue 3: journal write failure surfaces explicit error and journal alias read failure throws instead of returning {}', async () => {
  const failGetKeys = new Set<string>()
  const failSetKeys = new Set<string>([FOLDER_CLEANUP_REDIRECT_JOURNAL_KEY])
  const root = makeFolderNode('0', '', [makeFolderNode('1', 'Bar', [makeFolderNode('K', 'Dev')])])
  const env = installMockChromeLocalStorage(
    { [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['W'], hideFolderNames: false, browseMode: 'expanded' } },
    { failGetKeys, failSetKeys }
  )
  try {
    // 3a: B journal write failure MUST report error in result.errors (no silent green success)
    const resB = await migrateFolderReferencesAfterCleanup({ mappings: [{ fromFolderId: 'T', toFolderId: 'K' }], rootNode: root })
    assert.ok(resB.errors.some((e) => e.includes('更新目录引用迁移记录失败')), 'Journal write failure must be surfaced in errors')

    // 3b: readRecreatedFolderAliasesFromJournal MUST throw on storage read error (not swallow into {})
    failSetKeys.clear()
    failGetKeys.add(FOLDER_CLEANUP_REDIRECT_JOURNAL_KEY)
    await assert.rejects(
      () => readRecreatedFolderAliasesFromJournal(),
      /读取重建目录别名记录失败/
    )
  } finally {
    env.restore()
  }
})

test('R3 Issue 4: transient getBookmarkTree failure during undo flags newly-added descendant ignore rule for retry', async () => {
  const rootAfter = makeFolderNode('0', '', [
    makeFolderNode('1', 'Bar', [makeFolderNode('Dev', 'Dev', [makeFolderNode('Sub', 'Sub')])])
  ])
  const rootUndo = makeFolderNode('0', '', [
    makeFolderNode('1', 'Bar', [
      makeFolderNode('Dev', 'Dev', []),
      makeFolderNode('9001', 'DEV', [makeFolderNode('Sub', 'Sub')])
    ])
  ])
  const env = installMockChromeLocalStorage({
    [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['DEV'], hideFolderNames: false, browseMode: 'expanded' },
    [STORAGE_KEYS.ignoreRules]: { bookmarks: [], domains: [], folders: [] }
  })
  let failTreeOnce = true
  ;(globalThis.chrome as unknown as Record<string, unknown>).bookmarks = {
    getTree(cb: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) {
      if (failTreeOnce) {
        failTreeOnce = false
        ;(globalThis.chrome as unknown as { runtime: { lastError?: { message: string } } }).runtime.lastError = { message: 'Temporary undo getTree error' }
        cb([])
        ;(globalThis.chrome as unknown as { runtime: { lastError?: { message: string } } }).runtime.lastError = undefined
        return
      }
      cb([structuredClone(rootUndo)])
    }
  }
  try {
    const mig = await migrateFolderReferencesAfterCleanup({ mappings: [{ fromFolderId: 'DEV', toFolderId: 'Dev' }], rootNode: rootAfter })
    // User adds ignore rule on moved Sub AFTER merge
    env.store[STORAGE_KEYS.ignoreRules] = {
      bookmarks: [],
      domains: [],
      folders: [{ folderId: 'Sub', title: 'Sub', path: 'Bar / Dev / Sub', createdAt: 500 }]
    }

    // Undo attempt 1: getTree fails -> must report error AND retain pendingRecreatedFolderIdMap for retry
    const undo1 = await restoreFolderReferencesAfterUndo({ snapshot: mig.snapshot, recreatedFolderIdMap: { DEV: '9001' } })
    assert.ok(undo1.errors.some((e) => e.includes('读取书签树以校验撤销后目录引用失败')))
    assert.ok(undo1.remainingSnapshot)
    assert.deepEqual(undo1.remainingSnapshot.pendingRecreatedFolderIdMap, { DEV: '9001' })

    // Undo attempt 2: getTree recovered -> refreshes Sub path to Bar / DEV / Sub and clears remainingSnapshot
    const undo2 = await restoreFolderReferencesAfterUndo({ snapshot: undo1.remainingSnapshot, recreatedFolderIdMap: {} })
    assert.deepEqual(undo2.errors, [])
    assert.equal(undo2.remainingSnapshot, null)
    assert.equal((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ path: string }> }).folders[0].path, 'Bar / DEV / Sub')
  } finally {
    env.restore()
  }
})

test('R4 Issue 1a: [W, T] in all 3 stores restores [9002, 9001] across A-first/B-first and B->A/A->B undo', async () => {
  const combos: Array<{ writeOrder: 'A-first' | 'B-first'; bPreRecent: string[]; undoOrder: 'B-first' | 'A-first' }> = [
    { writeOrder: 'A-first', bPreRecent: ['W', 'T'], undoOrder: 'B-first' },
    { writeOrder: 'A-first', bPreRecent: ['T'], undoOrder: 'B-first' },
    { writeOrder: 'B-first', bPreRecent: ['W', 'T'], undoOrder: 'B-first' },
    { writeOrder: 'B-first', bPreRecent: ['T'], undoOrder: 'B-first' },
    { writeOrder: 'A-first', bPreRecent: ['T'], undoOrder: 'A-first' }
  ]

  for (const { writeOrder, bPreRecent, undoOrder } of combos) {
    const label = writeOrder + '/' + bPreRecent.join(',') + '/' + undoOrder
    let currentRoot = makeFolderNode('0', '', [
      makeFolderNode('1', 'Bar', [
        makeUrlNode('home', 'Home', 'https://home.example'),
        makeFolderNode('K', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])
      ])
    ])
    const env = installMockChromeLocalStorage({
      [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['W', 'T'], hideFolderNames: false, browseMode: 'expanded' },
      [STORAGE_KEYS.recentTargetFolderIds]: [], // SW already removed deleted W and T
      [STORAGE_KEYS.ignoreRules]: {
        bookmarks: [],
        domains: [],
        folders: [
          { folderId: 'W', title: 'Wrap', path: 'Bar / Wrap', createdAt: 100 },
          { folderId: 'T', title: 'Dev', path: 'Bar / Wrap / Dev', createdAt: 200 }
        ]
      }
    })
    ;(globalThis.chrome as unknown as Record<string, unknown>).bookmarks = {
      getTree(cb: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) {
        cb([structuredClone(currentRoot)])
      }
    }

    try {
      let resA: Awaited<ReturnType<typeof migrateFolderReferencesAfterCleanup>>
      let resB: Awaited<ReturnType<typeof migrateFolderReferencesAfterCleanup>>
      if (writeOrder === 'A-first') {
        resA = await migrateFolderReferencesAfterCleanup({
          mappings: [{ fromFolderId: 'W', toFolderId: 'T' }],
          preOperationRecentTargetFolderIds: ['W', 'T']
        })
        resB = await migrateFolderReferencesAfterCleanup({
          mappings: [{ fromFolderId: 'T', toFolderId: 'K' }],
          preOperationRecentTargetFolderIds: bPreRecent
        })
      } else {
        resB = await migrateFolderReferencesAfterCleanup({
          mappings: [{ fromFolderId: 'T', toFolderId: 'K' }],
          preOperationRecentTargetFolderIds: bPreRecent
        })
        resA = await migrateFolderReferencesAfterCleanup({
          mappings: [{ fromFolderId: 'W', toFolderId: 'T' }],
          preOperationRecentTargetFolderIds: ['W', 'T']
        })
      }

      assert.deepEqual(resA.errors, [], label + ' resA errors')
      assert.deepEqual(resB.errors, [], label + ' resB errors')
      assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['K'], label + ' forward selected')
      assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['K'], label + ' forward recent')
      assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string }> }).folders.map((f) => f.folderId), ['K'], label + ' forward ignore')

      if (undoOrder === 'B-first') {
        currentRoot = makeFolderNode('0', '', [
          makeFolderNode('1', 'Bar', [
            makeUrlNode('home', 'Home', 'https://home.example'),
            makeFolderNode('K', 'Dev', []),
            makeFolderNode('9001', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])
          ])
        ])
        const undoB = await restoreFolderReferencesAfterUndo({ snapshot: resB.snapshot, recreatedFolderIdMap: { T: '9001' } })
        assert.deepEqual(undoB.errors, [], label + ' undoB errors')
        assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['9001'], label + ' undoB selected')
        assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['9001'], label + ' undoB recent')
        assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string }> }).folders.map((f) => f.folderId), ['9001'], label + ' undoB ignore')

        currentRoot = makeFolderNode('0', '', [
          makeFolderNode('1', 'Bar', [
            makeUrlNode('home', 'Home', 'https://home.example'),
            makeFolderNode('K', 'Dev', []),
            makeFolderNode('9002', 'Wrap', [makeFolderNode('9001', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])])
          ])
        ])
        const undoA = await restoreFolderReferencesAfterUndo({ snapshot: resA.snapshot, recreatedFolderIdMap: { W: '9002' } })
        assert.deepEqual(undoA.errors, [], label + ' undoA errors')
      } else {
        currentRoot = makeFolderNode('0', '', [
          makeFolderNode('1', 'Bar', [
            makeUrlNode('home', 'Home', 'https://home.example'),
            makeFolderNode('K', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')]),
            makeFolderNode('9002', 'Wrap', [])
          ])
        ])
        const undoA = await restoreFolderReferencesAfterUndo({ snapshot: resA.snapshot, recreatedFolderIdMap: { W: '9002' } })
        assert.deepEqual(undoA.errors, [], label + ' undoA-first errors')
        assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['9002', 'K'], label + ' undoA-first selected')

        currentRoot = makeFolderNode('0', '', [
          makeFolderNode('1', 'Bar', [
            makeUrlNode('home', 'Home', 'https://home.example'),
            makeFolderNode('K', 'Dev', []),
            makeFolderNode('9002', 'Wrap', [makeFolderNode('9001', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])])
          ])
        ])
        const undoB = await restoreFolderReferencesAfterUndo({ snapshot: resB.snapshot, recreatedFolderIdMap: { T: '9001' } })
        assert.deepEqual(undoB.errors, [], label + ' undoB-second errors')
      }

      assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['9002', '9001'], label + ' final selected')
      assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['9002', '9001'], label + ' final recent')
      const finalIgnore = (env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string; createdAt: number }> }).folders
      assert.deepEqual(finalIgnore.map((f) => [f.folderId, f.createdAt]), [['9002', 100], ['9001', 200]], label + ' final ignore')
    } finally {
      env.restore()
    }
  }
})

test('R4 Issue 1b: [W, X, T, K] preserves [K, X] forward and restores [9002, X, 9001, K] on B->A undo in both write orders', async () => {
  for (const order of ['A-first', 'B-first'] as const) {
    let currentRoot = makeFolderNode('0', '', [
      makeFolderNode('1', 'Bar', [
        makeFolderNode('X', 'Other', []),
        makeFolderNode('K', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])
      ])
    ])
    const env = installMockChromeLocalStorage({
      [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['W', 'X', 'T', 'K'], hideFolderNames: false, browseMode: 'expanded' },
      [STORAGE_KEYS.recentTargetFolderIds]: ['X', 'K'], // SW removed deleted W and T
      [STORAGE_KEYS.ignoreRules]: {
        bookmarks: [],
        domains: [],
        folders: [
          { folderId: 'W', title: 'Wrap', path: 'Bar / Wrap', createdAt: 100 },
          { folderId: 'X', title: 'Other', path: 'Bar / Other', createdAt: 150 },
          { folderId: 'T', title: 'Dev', path: 'Bar / Wrap / Dev', createdAt: 200 },
          { folderId: 'K', title: 'Dev', path: 'Bar / Dev', createdAt: 300 }
        ]
      }
    })
    ;(globalThis.chrome as unknown as Record<string, unknown>).bookmarks = {
      getTree(cb: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) {
        cb([structuredClone(currentRoot)])
      }
    }

    try {
      let resA: Awaited<ReturnType<typeof migrateFolderReferencesAfterCleanup>>
      let resB: Awaited<ReturnType<typeof migrateFolderReferencesAfterCleanup>>
      if (order === 'A-first') {
        resA = await migrateFolderReferencesAfterCleanup({
          mappings: [{ fromFolderId: 'W', toFolderId: 'T' }],
          preOperationRecentTargetFolderIds: ['W', 'X', 'T', 'K']
        })
        resB = await migrateFolderReferencesAfterCleanup({
          mappings: [{ fromFolderId: 'T', toFolderId: 'K' }],
          preOperationRecentTargetFolderIds: ['X', 'T', 'K']
        })
      } else {
        resB = await migrateFolderReferencesAfterCleanup({
          mappings: [{ fromFolderId: 'T', toFolderId: 'K' }],
          preOperationRecentTargetFolderIds: ['W', 'X', 'T', 'K']
        })
        resA = await migrateFolderReferencesAfterCleanup({
          mappings: [{ fromFolderId: 'W', toFolderId: 'T' }],
          preOperationRecentTargetFolderIds: ['W', 'X', 'T', 'K']
        })
      }

      assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['K', 'X'], order + ' forward selected')
      assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['K', 'X'], order + ' forward recent')
      assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string }> }).folders.map((f) => f.folderId), ['K', 'X'], order + ' forward ignore')

      currentRoot = makeFolderNode('0', '', [
        makeFolderNode('1', 'Bar', [
          makeFolderNode('X', 'Other', []),
          makeFolderNode('K', 'Dev', []),
          makeFolderNode('9001', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])
        ])
      ])
      const undoB = await restoreFolderReferencesAfterUndo({ snapshot: resB.snapshot, recreatedFolderIdMap: { T: '9001' } })
      assert.deepEqual(undoB.errors, [], order + ' undoB errors')
      assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['9001', 'X', 'K'], order + ' undoB selected')
      assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['9001', 'X', 'K'], order + ' undoB recent')
      assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string }> }).folders.map((f) => f.folderId), ['9001', 'X', 'K'], order + ' undoB ignore')

      currentRoot = makeFolderNode('0', '', [
        makeFolderNode('1', 'Bar', [
          makeFolderNode('X', 'Other', []),
          makeFolderNode('K', 'Dev', []),
          makeFolderNode('9002', 'Wrap', [makeFolderNode('9001', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])])
        ])
      ])
      const undoA = await restoreFolderReferencesAfterUndo({ snapshot: resA.snapshot, recreatedFolderIdMap: { W: '9002' } })
      assert.deepEqual(undoA.errors, [], order + ' undoA errors')
      assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['9002', 'X', '9001', 'K'], order + ' undoA selected')
      assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['9002', 'X', '9001', 'K'], order + ' undoA recent')
      const finalIgnore = (env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string; createdAt: number }> }).folders
      assert.deepEqual(finalIgnore.map((f) => [f.folderId, f.createdAt]), [['9002', 100], ['X', 150], ['9001', 200], ['K', 300]], order + ' undoA ignore')
    } finally {
      env.restore()
    }
  }
})

test('R4 Issue 2: recent=[K, W] folded to [K] with !changed still records touchedStores and restores [K, 9001] -> [K, 9002]', async () => {
  let currentRoot = makeFolderNode('0', '', [
    makeFolderNode('1', 'Bar', [
      makeFolderNode('K', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])
    ])
  ])
  const env = installMockChromeLocalStorage({
    [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['W'], hideFolderNames: false, browseMode: 'expanded' },
    [STORAGE_KEYS.recentTargetFolderIds]: ['K'], // SW already pruned W from [K, W]
    [STORAGE_KEYS.ignoreRules]: {
      bookmarks: [],
      domains: [],
      folders: [{ folderId: 'W', title: 'Wrap', path: 'Bar / Wrap', createdAt: 100 }]
    }
  })
  ;(globalThis.chrome as unknown as Record<string, unknown>).bookmarks = {
    getTree(cb: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) {
      cb([structuredClone(currentRoot)])
    }
  }

  try {
    const resB = await migrateFolderReferencesAfterCleanup({
      mappings: [{ fromFolderId: 'T', toFolderId: 'K' }],
      preOperationRecentTargetFolderIds: ['K', 'W']
    })
    const resA = await migrateFolderReferencesAfterCleanup({
      mappings: [{ fromFolderId: 'W', toFolderId: 'T' }],
      preOperationRecentTargetFolderIds: ['K', 'W']
    })
    assert.deepEqual(resA.errors, [])
    assert.deepEqual(resB.errors, [])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['K'])

    currentRoot = makeFolderNode('0', '', [
      makeFolderNode('1', 'Bar', [
        makeFolderNode('K', 'Dev', []),
        makeFolderNode('9001', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])
      ])
    ])
    const undoB = await restoreFolderReferencesAfterUndo({ snapshot: resB.snapshot, recreatedFolderIdMap: { T: '9001' } })
    assert.deepEqual(undoB.errors, [])
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['9001'])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['K', '9001'])
    assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string }> }).folders.map((f) => f.folderId), ['9001'])

    currentRoot = makeFolderNode('0', '', [
      makeFolderNode('1', 'Bar', [
        makeFolderNode('K', 'Dev', []),
        makeFolderNode('9002', 'Wrap', [makeFolderNode('9001', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])])
      ])
    ])
    const undoA = await restoreFolderReferencesAfterUndo({ snapshot: resA.snapshot, recreatedFolderIdMap: { W: '9002' } })
    assert.deepEqual(undoA.errors, [])
    assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['9002'])
    assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['K', '9002'])
    assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string }> }).folders.map((f) => f.folderId), ['9002'])
  } finally {
    env.restore()
  }
})

test('R4 Issue 3: journal-only or mixed-store undo write failure isolates retryStores without reverting stepped-back 9001 to K', async () => {
  for (const mode of ['journal-only', 'mixed-ignore'] as const) {
    let currentRoot = makeFolderNode('0', '', [
      makeFolderNode('1', 'Bar', [
        makeFolderNode('K', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])
      ])
    ])
    const failSetKeys = new Set<string>()
    const env = installMockChromeLocalStorage(
      {
        [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['W'], hideFolderNames: false, browseMode: 'expanded' },
        [STORAGE_KEYS.recentTargetFolderIds]: [],
        [STORAGE_KEYS.ignoreRules]: {
          bookmarks: [],
          domains: [],
          folders: [{ folderId: 'W', title: 'Wrap', path: 'Bar / Wrap', createdAt: 100 }]
        }
      },
      { failSetKeys }
    )
    ;(globalThis.chrome as unknown as Record<string, unknown>).bookmarks = {
      getTree(cb: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) {
        cb([structuredClone(currentRoot)])
      }
    }

    try {
      const resB = await migrateFolderReferencesAfterCleanup({
        mappings: [{ fromFolderId: 'T', toFolderId: 'K' }],
        preOperationRecentTargetFolderIds: ['W']
      })
      const resA = await migrateFolderReferencesAfterCleanup({
        mappings: [{ fromFolderId: 'W', toFolderId: 'T' }],
        preOperationRecentTargetFolderIds: ['W']
      })

      currentRoot = makeFolderNode('0', '', [
        makeFolderNode('1', 'Bar', [
          makeFolderNode('K', 'Dev', []),
          makeFolderNode('9001', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])
        ])
      ])
      failSetKeys.add(mode === 'journal-only' ? FOLDER_CLEANUP_REDIRECT_JOURNAL_KEY : STORAGE_KEYS.ignoreRules)
      const undoB1 = await restoreFolderReferencesAfterUndo({ snapshot: resB.snapshot, recreatedFolderIdMap: { T: '9001' } })
      assert.ok(undoB1.errors.length > 0, mode + ' undoB1 should report failure')
      assert.ok(undoB1.remainingSnapshot, mode + ' undoB1 should retain remainingSnapshot')
      assert.deepEqual(undoB1.remainingSnapshot.pendingRecreatedFolderIdMap, { T: '9001' }, mode + ' pending map')
      assert.deepEqual(
        undoB1.remainingSnapshot.retryStores,
        mode === 'journal-only'
          ? { newTab: false, recent: false, ignore: false, journal: true }
          : { newTab: false, recent: false, ignore: true, journal: true },
        mode + ' retryStores'
      )

      // Retry after transient failure clears
      failSetKeys.clear()
      const undoB2 = await restoreFolderReferencesAfterUndo({ snapshot: undoB1.remainingSnapshot, recreatedFolderIdMap: {} })
      assert.deepEqual(undoB2.errors, [], mode + ' undoB2 errors')
      assert.equal(undoB2.remainingSnapshot, null, mode + ' undoB2 remainingSnapshot cleared')
      assert.equal(undoB2.changed, true, mode + ' undoB2 reports changed=true')
      assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['9001'], mode + ' undoB2 selected stayed 9001')
      assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['9001'], mode + ' undoB2 recent stayed 9001')
      assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string }> }).folders.map((f) => f.folderId), ['9001'], mode + ' undoB2 ignore is 9001')

      // Undo A now succeeds cleanly across all 3 stores
      currentRoot = makeFolderNode('0', '', [
        makeFolderNode('1', 'Bar', [
          makeFolderNode('K', 'Dev', []),
          makeFolderNode('9002', 'Wrap', [makeFolderNode('9001', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])])
        ])
      ])
      const undoA = await restoreFolderReferencesAfterUndo({ snapshot: resA.snapshot, recreatedFolderIdMap: { W: '9002' } })
      assert.deepEqual(undoA.errors, [], mode + ' undoA errors')
      assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['9002'], mode + ' undoA selected')
      assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['9002'], mode + ' undoA recent')
      assert.deepEqual((env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string }> }).folders.map((f) => f.folderId), ['9002'], mode + ' undoA ignore')
    } finally {
      env.restore()
    }
  }
})

test('R4 Self-check: multi-mapping B ({T->K, U->V}) with chained A (W->T) restores both 9001 and 9003 and respects manual removal of W', async () => {
  // Part A: multi-mapping B + chained A -> Undo B -> Undo A
  {
    let currentRoot = makeFolderNode('0', '', [
      makeFolderNode('1', 'Bar', [
        makeFolderNode('X', 'X', []),
        makeFolderNode('K', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')]),
        makeFolderNode('V', 'Misc', [makeUrlNode('b2', 'Misc', 'https://misc.example')])
      ])
    ])
    const env = installMockChromeLocalStorage({
      [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['W', 'X', 'T', 'K', 'U'], hideFolderNames: false, browseMode: 'expanded' },
      [STORAGE_KEYS.recentTargetFolderIds]: ['W', 'X', 'T', 'K', 'U'],
      [STORAGE_KEYS.ignoreRules]: {
        bookmarks: [],
        domains: [],
        folders: [
          { folderId: 'W', title: 'Wrap', path: 'Bar / Wrap', createdAt: 100 },
          { folderId: 'X', title: 'X', path: 'Bar / X', createdAt: 150 },
          { folderId: 'T', title: 'Dev', path: 'Bar / Wrap / Dev', createdAt: 200 },
          { folderId: 'K', title: 'Dev', path: 'Bar / Dev', createdAt: 300 },
          { folderId: 'U', title: 'Misc2', path: 'Bar / Misc2', createdAt: 400 }
        ]
      }
    })
    ;(globalThis.chrome as unknown as Record<string, unknown>).bookmarks = {
      getTree(cb: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) {
        cb([structuredClone(currentRoot)])
      }
    }
    try {
      const resB = await migrateFolderReferencesAfterCleanup({
        mappings: [
          { fromFolderId: 'T', toFolderId: 'K' },
          { fromFolderId: 'U', toFolderId: 'V' }
        ],
        preOperationRecentTargetFolderIds: ['W', 'X', 'T', 'K', 'U']
      })
      const resA = await migrateFolderReferencesAfterCleanup({
        mappings: [{ fromFolderId: 'W', toFolderId: 'T' }],
        preOperationRecentTargetFolderIds: ['W', 'X', 'T', 'K', 'U']
      })
      assert.deepEqual(resB.errors, [])
      assert.deepEqual(resA.errors, [])
      assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['K', 'X', 'V'])
      assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['K', 'X', 'V'])

      currentRoot = makeFolderNode('0', '', [
        makeFolderNode('1', 'Bar', [
          makeFolderNode('X', 'X', []),
          makeFolderNode('K', 'Dev', []),
          makeFolderNode('V', 'Misc', []),
          makeFolderNode('9001', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')]),
          makeFolderNode('9003', 'Misc2', [makeUrlNode('b2', 'Misc', 'https://misc.example')])
        ])
      ])
      const undoB = await restoreFolderReferencesAfterUndo({
        snapshot: resB.snapshot,
        recreatedFolderIdMap: { T: '9001', U: '9003' }
      })
      assert.deepEqual(undoB.errors, [])
      assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['9001', 'X', 'K', '9003'])
      assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['9001', 'X', 'K', '9003'])
      assert.deepEqual(
        (env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string }> }).folders.map((f) => f.folderId),
        ['9001', 'X', 'K', '9003']
      )

      currentRoot = makeFolderNode('0', '', [
        makeFolderNode('1', 'Bar', [
          makeFolderNode('X', 'X', []),
          makeFolderNode('K', 'Dev', []),
          makeFolderNode('V', 'Misc', []),
          makeFolderNode('9002', 'Wrap', [makeFolderNode('9001', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])]),
          makeFolderNode('9003', 'Misc2', [makeUrlNode('b2', 'Misc', 'https://misc.example')])
        ])
      ])
      const undoA = await restoreFolderReferencesAfterUndo({
        snapshot: resA.snapshot,
        recreatedFolderIdMap: { W: '9002' }
      })
      assert.deepEqual(undoA.errors, [])
      assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['9002', 'X', '9001', 'K', '9003'])
      assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['9002', 'X', '9001', 'K', '9003'])
      assert.deepEqual(
        (env.store[STORAGE_KEYS.ignoreRules] as { folders: Array<{ folderId: string }> }).folders.map((f) => f.folderId),
        ['9002', 'X', '9001', 'K', '9003']
      )
    } finally {
      env.restore()
    }
  }

  // Part B: User removes W from newTab between B and A -> Undo B does not resurrect W into newTab
  {
    let currentRoot = makeFolderNode('0', '', [
      makeFolderNode('1', 'Bar', [makeFolderNode('K', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])])
    ])
    const env = installMockChromeLocalStorage({
      [STORAGE_KEYS.newTabFolderSettings]: { selectedFolderIds: ['W', 'T', 'K'], hideFolderNames: false, browseMode: 'expanded' },
      [STORAGE_KEYS.recentTargetFolderIds]: ['W', 'T']
    })
    ;(globalThis.chrome as unknown as Record<string, unknown>).bookmarks = {
      getTree(cb: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) {
        cb([structuredClone(currentRoot)])
      }
    }
    try {
      const resB = await migrateFolderReferencesAfterCleanup({
        mappings: [{ fromFolderId: 'T', toFolderId: 'K' }],
        preOperationRecentTargetFolderIds: ['W', 'T']
      })
      // User manually removes W from newTab before A runs (keeps W in recent)
      env.store[STORAGE_KEYS.newTabFolderSettings] = { selectedFolderIds: ['K'], hideFolderNames: false, browseMode: 'expanded' }
      const resA = await migrateFolderReferencesAfterCleanup({
        mappings: [{ fromFolderId: 'W', toFolderId: 'T' }],
        preOperationRecentTargetFolderIds: ['W', 'K']
      })
      assert.deepEqual(resB.errors, [])
      assert.deepEqual(resA.errors, [])

      currentRoot = makeFolderNode('0', '', [
        makeFolderNode('1', 'Bar', [
          makeFolderNode('K', 'Dev', []),
          makeFolderNode('9001', 'Dev', [makeUrlNode('b1', 'Docs', 'https://docs.example')])
        ])
      ])
      const undoB = await restoreFolderReferencesAfterUndo({
        snapshot: resB.snapshot,
        recreatedFolderIdMap: { T: '9001' }
      })
      assert.deepEqual(undoB.errors, [])
      assert.deepEqual((env.store[STORAGE_KEYS.newTabFolderSettings] as { selectedFolderIds: string[] }).selectedFolderIds, ['9001', 'K'])
      assert.deepEqual(env.store[STORAGE_KEYS.recentTargetFolderIds], ['9001'])
    } finally {
      env.restore()
    }
  }
})
