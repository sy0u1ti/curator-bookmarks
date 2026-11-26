import assert from 'node:assert/strict'
import test from 'node:test'
import { removeBookmarkRemindersForBookmarks } from '../service-worker/bookmark-reminders-service.js'
import { cleanupAuxiliaryStoresOnBookmarkRemoved } from './backup-restore-sync.js'
import {
  BOOKMARK_REMINDER_ALARM_NAME,
  BOOKMARK_REMINDERS_STORAGE_KEY,
  createDefaultBookmarkRemindersState,
  normalizeBookmarkRemindersState,
  upsertBookmarkReminder
} from './bookmark-reminders.js'
import { STORAGE_KEYS } from './constants.js'
import { collectRecycleAuxiliarySnapshots, restoreRecycleAuxiliarySnapshot } from './recycle-auxiliary-snapshot.js'
import { withLocalStorageTransaction } from './storage.js'
import { READ_LATER_STORAGE_KEY, normalizeReadLaterState } from './read-later.js'
import {
  deleteBookmarkToRecycle,
  deleteBookmarksBatchToRecycle,
  deleteFolderTreeToRecycle,
  loadRecycleBinEntries,
  restoreBookmarkFromRecycleEntry,
  restoreBookmarksBatchFromRecycle,
  restoreFolderTreeFromUndo
} from './recycle-bin.js'

interface FakeNode {
  id: string
  parentId?: string
  index?: number
  title: string
  url?: string
  syncing: boolean
  children?: FakeNode[]
}

function createRecycleEnvironment(initialStore: Record<string, unknown>, initialTree: FakeNode) {
  const prevChrome = (globalThis as { chrome?: unknown }).chrome
  const store: Record<string, unknown> = structuredClone(initialStore)
  const root: FakeNode = structuredClone(initialTree)
  const alarmsCreated: Array<{ name: string; when?: number }> = []
  let alarmsCleared = 0
  let nextId = 900
  let failSetPredicate: ((payload: Record<string, unknown>) => string | null) | null = null
  const runtime: { lastError?: { message: string } } = {}

  function findWithParent(
    node: FakeNode,
    id: string,
    parent: FakeNode | null = null
  ): { node: FakeNode; parent: FakeNode | null } | null {
    if (node.id === id) return { node, parent }
    for (const child of node.children || []) {
      const found = findWithParent(child, id, node)
      if (found) return found
    }
    return null
  }

  function collectBookmarkIds(node: FakeNode, out: string[] = []): string[] {
    if (node.url) out.push(node.id)
    for (const child of node.children || []) collectBookmarkIds(child, out)
    return out
  }

  async function runOnRemovedCleanup(removedIds: string[]) {
    await removeBookmarkRemindersForBookmarks(removedIds)
    await cleanupAuxiliaryStoresOnBookmarkRemoved(removedIds)
  }

  ;(globalThis as { chrome?: unknown }).chrome = {
    runtime,
    alarms: {
      async create(name: string, info: { when?: number }) {
        alarmsCreated.push({ name, when: info.when })
      },
      async clear() {
        alarmsCleared += 1
        return true
      }
    },
    notifications: {
      clear(_id: string, cb?: (wasCleared: boolean) => void) {
        cb?.(true)
      }
    },
    storage: {
      local: {
        get(keys: string | string[] | null, cb: (items: Record<string, unknown>) => void) {
          const out: Record<string, unknown> = {}
          const keyList = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(store)
          for (const key of keyList) {
            if (key in store) out[key] = structuredClone(store[key])
          }
          cb(out)
        },
        set(payload: Record<string, unknown>, cb: () => void) {
          const err = failSetPredicate?.(payload) ?? null
          if (err) {
            runtime.lastError = { message: err }
            cb()
            delete runtime.lastError
            return
          }
          for (const [k, v] of Object.entries(payload)) {
            if (v === undefined) delete store[k]
            else store[k] = structuredClone(v)
          }
          cb()
        },
        remove(keys: string | string[], cb: () => void) {
          for (const key of Array.isArray(keys) ? keys : [keys]) {
            delete store[key]
          }
          cb()
        }
      }
    },
    bookmarks: {
      getTree(cb: (tree: chrome.bookmarks.BookmarkTreeNode[]) => void) {
        cb([structuredClone(root)])
      },
      get(id: string, cb: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) {
        const found = findWithParent(root, id)
        if (!found) {
          runtime.lastError = { message: 'Bookmark not found' }
          cb([])
          delete runtime.lastError
          return
        }
        cb([structuredClone(found.node)])
      },
      create(details: chrome.bookmarks.CreateDetails, cb: (node: chrome.bookmarks.BookmarkTreeNode) => void) {
        const parentId = details.parentId || '1'
        const parentEntry = findWithParent(root, parentId)
        if (!parentEntry || parentEntry.node.url) {
          runtime.lastError = { message: 'Invalid parent' }
          cb({ id: '', title: '', syncing: false })
          delete runtime.lastError
          return
        }
        const children = parentEntry.node.children || (parentEntry.node.children = [])
        const idx = typeof details.index === 'number'
          ? Math.max(0, Math.min(details.index, children.length))
          : children.length
        const created: FakeNode = {
          id: String(++nextId),
          parentId,
          index: idx,
          title: details.title || '',
          ...(details.url ? { url: details.url } : { children: [] }),
          syncing: false
        }
        children.splice(idx, 0, created)
        children.forEach((child, i) => { child.index = i })
        cb(structuredClone(created))
      },
      remove(id: string, cb: () => void) {
        const found = findWithParent(root, id)
        if (!found || !found.parent) {
          runtime.lastError = { message: 'Bookmark not found' }
          cb()
          delete runtime.lastError
          return
        }
        found.parent.children = (found.parent.children || []).filter((child) => child.id !== id)
        found.parent.children.forEach((child, i) => { child.index = i })
        cb()
      },
      removeTree(id: string, cb: () => void) {
        const found = findWithParent(root, id)
        if (!found || !found.parent) {
          runtime.lastError = { message: 'Folder not found' }
          cb()
          delete runtime.lastError
          return
        }
        found.parent.children = (found.parent.children || []).filter((child) => child.id !== id)
        cb()
      }
    }
  }

  return {
    store,
    root,
    alarmsCreated,
    getAlarmsCleared: () => alarmsCleared,
    setFailSetPredicate: (fn: ((payload: Record<string, unknown>) => string | null) | null) => {
      failSetPredicate = fn
    },
    collectBookmarkIds: (id: string) => {
      const found = findWithParent(root, id)
      return found ? collectBookmarkIds(found.node) : []
    },
    findBookmarkById: (id: string) => findWithParent(root, id)?.node ?? null,
    runOnRemovedCleanup,
    restoreChrome: () => {
      if (prevChrome === undefined) delete (globalThis as { chrome?: unknown }).chrome
      else (globalThis as { chrome?: unknown }).chrome = prevChrome
    }
  }
}

test('single delete and undo restore rebinds reminders, alarm, workspace pins at index, and read-later link', async () => {
  const futureRemindAt = Date.now() + 3_600_000
  const remindersInit = upsertBookmarkReminder(
    createDefaultBookmarkRemindersState(1000),
    { bookmarkId: 'b2', url: 'https://docs.example.test/b2', title: 'Doc B2', note: 'Review API', remindAt: futureRemindAt },
    1000
  )
  assert.equal(remindersInit.ok, true)

  const env = createRecycleEnvironment(
    {
      [BOOKMARK_REMINDERS_STORAGE_KEY]: remindersInit.state,
      [STORAGE_KEYS.newTabWorkspaceSettings]: {
        activeWorkspaceId: 'default',
        workspaces: [
          { id: 'default', name: '固定入口', pinnedIds: ['b1', 'b2', 'b3'], createdAt: 1, updatedAt: 1 }
        ]
      },
      [READ_LATER_STORAGE_KEY]: {
        version: 1,
        updatedAt: 1000,
        items: [
          { id: 'rl-b2', url: 'https://docs.example.test/b2', title: 'Doc B2', host: 'docs.example.test', addedAt: 500, readAt: null, bookmarkId: 'b2' }
        ]
      }
    },
    {
      id: '0', title: '', syncing: false,
      children: [{
        id: '1', parentId: '0', title: '书签栏', syncing: false,
        children: [
          { id: 'b1', parentId: '1', index: 0, title: 'B1', url: 'https://a.example.test/1', syncing: false },
          { id: 'b2', parentId: '1', index: 1, title: 'Doc B2', url: 'https://docs.example.test/b2', syncing: false },
          { id: 'b3', parentId: '1', index: 2, title: 'B3', url: 'https://a.example.test/3', syncing: false }
        ]
      }]
    }
  )

  try {
    const deleted = await deleteBookmarkToRecycle('b2', {
      recycleId: 'rec-single-b2',
      bookmarkId: 'b2',
      title: 'Doc B2',
      url: 'https://docs.example.test/b2',
      parentId: '1',
      index: 1,
      path: '书签栏',
      deletedAt: Date.now()
    }, { expectedUrl: 'https://docs.example.test/b2' })
    assert.equal(deleted, true)

    // Simulate Chrome bookmarks.onRemoved cleanup triggered by service worker
    await env.runOnRemovedCleanup(['b2'])
    assert.equal(normalizeBookmarkRemindersState(env.store[BOOKMARK_REMINDERS_STORAGE_KEY]).items.length, 0)
    assert.equal(normalizeReadLaterState(env.store[READ_LATER_STORAGE_KEY]).items[0]?.bookmarkId, undefined)

    const alarmsBeforeRestore = env.alarmsCreated.length
    const restored = await restoreBookmarkFromRecycleEntry('rec-single-b2')
    assert.notEqual(restored.id, 'b2')

    const remindersAfter = normalizeBookmarkRemindersState(env.store[BOOKMARK_REMINDERS_STORAGE_KEY])
    assert.equal(remindersAfter.items.length, 1)
    assert.equal(remindersAfter.items[0]?.bookmarkId, restored.id)
    assert.equal(remindersAfter.items[0]?.note, 'Review API')
    assert.equal(remindersAfter.items[0]?.remindAt, futureRemindAt)
    assert.ok(env.alarmsCreated.length > alarmsBeforeRestore, 'restoring pending reminder must schedule alarm')
    assert.equal(env.alarmsCreated[env.alarmsCreated.length - 1]?.name, BOOKMARK_REMINDER_ALARM_NAME)

    const workspacesAfter = env.store[STORAGE_KEYS.newTabWorkspaceSettings] as {
      workspaces: Array<{ id: string; pinnedIds: string[] }>
    }
    assert.deepEqual(workspacesAfter.workspaces.find((w) => w.id === 'default')?.pinnedIds, ['b1', restored.id, 'b3'])

    const readLaterAfter = normalizeReadLaterState(env.store[READ_LATER_STORAGE_KEY])
    assert.equal(readLaterAfter.items[0]?.bookmarkId, restored.id)
  } finally {
    env.restoreChrome()
  }
})

test('batch delete and folder tree delete preserve and restore auxiliary bindings to new bookmark IDs', async () => {
  const futureA = Date.now() + 7_200_000
  const futureF = Date.now() + 10_800_000
  let remState = createDefaultBookmarkRemindersState(1000)
  const rA = upsertBookmarkReminder(remState, { bookmarkId: 'bA', url: 'https://batch.example.test/a', title: 'Batch A', remindAt: futureA }, 1000)
  assert.equal(rA.ok, true)
  remState = rA.state
  const rF = upsertBookmarkReminder(remState, { bookmarkId: 'f1', url: 'https://folder.example.test/1', title: 'Folder Child', remindAt: futureF }, 1001)
  assert.equal(rF.ok, true)
  remState = rF.state

  const env = createRecycleEnvironment(
    {
      [BOOKMARK_REMINDERS_STORAGE_KEY]: remState,
      [STORAGE_KEYS.newTabWorkspaceSettings]: {
        activeWorkspaceId: 'default',
        workspaces: [
          { id: 'default', name: '固定入口', pinnedIds: ['bA', 'bB', 'f1'], createdAt: 1, updatedAt: 1 }
        ]
      },
      [READ_LATER_STORAGE_KEY]: {
        version: 1,
        updatedAt: 1000,
        items: [
          { id: 'rl-a', url: 'https://batch.example.test/a', title: 'Batch A', host: 'batch.example.test', addedAt: 100, readAt: null, bookmarkId: 'bA' },
          { id: 'rl-f1', url: 'https://folder.example.test/1', title: 'Folder Child', host: 'folder.example.test', addedAt: 200, readAt: null, bookmarkId: 'f1' }
        ]
      }
    },
    {
      id: '0', title: '', syncing: false,
      children: [{
        id: '1', parentId: '0', title: '书签栏', syncing: false,
        children: [
          { id: 'bA', parentId: '1', index: 0, title: 'Batch A', url: 'https://batch.example.test/a', syncing: false },
          { id: 'bB', parentId: '1', index: 1, title: 'Batch B', url: 'https://batch.example.test/b', syncing: false },
          {
            id: 'dir-1', parentId: '1', index: 2, title: '归档目录', syncing: false,
            children: [
              { id: 'f1', parentId: 'dir-1', index: 0, title: 'Folder Child', url: 'https://folder.example.test/1', syncing: false }
            ]
          }
        ]
      }]
    }
  )

  try {
    // Batch delete bA + bB
    const batchDel = await deleteBookmarksBatchToRecycle([
      { bookmarkId: 'bA', title: 'Batch A', url: 'https://batch.example.test/a', parentId: '1', index: 0, path: '书签栏' },
      { bookmarkId: 'bB', title: 'Batch B', url: 'https://batch.example.test/b', parentId: '1', index: 1, path: '书签栏' }
    ])
    assert.deepEqual(batchDel.deletedIds, ['bA', 'bB'])
    await env.runOnRemovedCleanup(['bA', 'bB'])

    const batchRestored = await restoreBookmarksBatchFromRecycle(batchDel.recycleIds)
    assert.equal(batchRestored.restoredCount, 2)
    assert.equal(batchRestored.failedCount, 0)

    const remAfterBatch = normalizeBookmarkRemindersState(env.store[BOOKMARK_REMINDERS_STORAGE_KEY])
    const reboundBatchRem = remAfterBatch.items.find((item) => item.url === 'https://batch.example.test/a')
    assert.ok(reboundBatchRem?.bookmarkId && reboundBatchRem.bookmarkId !== 'bA')
    const rlAfterBatch = normalizeReadLaterState(env.store[READ_LATER_STORAGE_KEY])
    assert.equal(rlAfterBatch.items.find((i) => i.id === 'rl-a')?.bookmarkId, reboundBatchRem.bookmarkId)

    // Folder tree delete + undo restore
    const folderNode = env.findBookmarkById('dir-1')!
    const folderDel = await deleteFolderTreeToRecycle(folderNode, { path: '书签栏 / 归档目录' })
    assert.equal(folderDel.bookmarkCount, 1)
    await env.runOnRemovedCleanup(['f1'])

    const restoredFolder = await restoreFolderTreeFromUndo(folderDel.blueprint)
    assert.ok(restoredFolder.id)

    const remAfterFolder = normalizeBookmarkRemindersState(env.store[BOOKMARK_REMINDERS_STORAGE_KEY])
    const reboundFolderRem = remAfterFolder.items.find((item) => item.url === 'https://folder.example.test/1')
    assert.ok(reboundFolderRem?.bookmarkId && reboundFolderRem.bookmarkId !== 'f1')

    const rlAfterFolder = normalizeReadLaterState(env.store[READ_LATER_STORAGE_KEY])
    assert.equal(rlAfterFolder.items.find((i) => i.id === 'rl-f1')?.bookmarkId, reboundFolderRem.bookmarkId)

    const wsAfter = env.store[STORAGE_KEYS.newTabWorkspaceSettings] as {
      workspaces: Array<{ id: string; pinnedIds: string[] }>
    }
    const pins = wsAfter.workspaces[0]?.pinnedIds || []
    assert.ok(pins.includes(reboundBatchRem.bookmarkId))
    assert.ok(pins.includes(reboundFolderRem.bookmarkId))
  } finally {
    env.restoreChrome()
  }
})

test('auxiliary write failure rolls back created bookmark and partial auxiliary writes while logging [Curator] warning', async () => {
  const futureAt = Date.now() + 5_000_000
  const remInit = upsertBookmarkReminder(
    createDefaultBookmarkRemindersState(1000),
    { bookmarkId: 'b-fail', url: 'https://fail.example.test/', title: 'Will Rollback', remindAt: futureAt },
    1000
  )
  assert.equal(remInit.ok, true)

  const env = createRecycleEnvironment(
    {
      [BOOKMARK_REMINDERS_STORAGE_KEY]: remInit.state,
      [STORAGE_KEYS.newTabWorkspaceSettings]: {
        activeWorkspaceId: 'default',
        workspaces: [{ id: 'default', name: '固定入口', pinnedIds: ['b-keep', 'b-fail'], createdAt: 1, updatedAt: 1 }]
      },
      [READ_LATER_STORAGE_KEY]: {
        version: 1,
        updatedAt: 1000,
        items: [
          { id: 'rl-fail', url: 'https://fail.example.test/', title: 'Will Rollback', host: 'fail.example.test', addedAt: 500, readAt: null, bookmarkId: 'b-fail' }
        ]
      }
    },
    {
      id: '0', title: '', syncing: false,
      children: [{
        id: '1', parentId: '0', title: '书签栏', syncing: false,
        children: [
          { id: 'b-keep', parentId: '1', index: 0, title: 'Keep', url: 'https://keep.example.test/', syncing: false },
          { id: 'b-fail', parentId: '1', index: 1, title: 'Will Rollback', url: 'https://fail.example.test/', syncing: false }
        ]
      }]
    }
  )

  const warns: unknown[][] = []
  const origWarn = console.warn
  console.warn = (...args: unknown[]) => warns.push(args)

  try {
    await deleteBookmarkToRecycle('b-fail', {
      recycleId: 'rec-fail-1',
      bookmarkId: 'b-fail',
      title: 'Will Rollback',
      url: 'https://fail.example.test/',
      parentId: '1',
      index: 1,
      path: '书签栏',
      deletedAt: Date.now()
    }, { expectedUrl: 'https://fail.example.test/' })
    await env.runOnRemovedCleanup(['b-fail'])

    // Reminders write succeeds, then workspace settings write fails -> must roll back bookmark AND reminders!
    env.setFailSetPredicate((payload) => {
      if (STORAGE_KEYS.newTabWorkspaceSettings in payload) {
        return 'workspace storage quota exceeded'
      }
      return null
    })

    await assert.rejects(
      () => restoreBookmarkFromRecycleEntry('rec-fail-1'),
      /workspace storage quota exceeded/
    )

    // Bookmark creation was rolled back
    const barChildren = env.root.children?.[0]?.children || []
    assert.deepEqual(barChildren.map((n) => n.id), ['b-keep'])
    // Reminders write was rolled back to empty
    assert.equal(normalizeBookmarkRemindersState(env.store[BOOKMARK_REMINDERS_STORAGE_KEY]).items.length, 0)
    // Recycle entry stays available for retry with claim released
    const remainingEntries = await loadRecycleBinEntries()
    assert.equal(remainingEntries.length, 1)
    assert.equal(remainingEntries[0]?.recycleId, 'rec-fail-1')
    assert.equal(remainingEntries[0]?.restoringAt, undefined)
    // Traceable warning was emitted
    assert.ok(warns.some((args) => String(args[0]).includes('[Curator]')))
  } finally {
    console.warn = origWarn
    env.restoreChrome()
  }
})

test('restoreRecycleAuxiliarySnapshot clamps out-of-range workspace indices across multiple workspaces and deduplicates reminders', async () => {
  const futureAt = Date.now() + 9_000_000
  const remInit = upsertBookmarkReminder(
    createDefaultBookmarkRemindersState(1000),
    { bookmarkId: 'b-multi', url: 'https://multi.example.test/', title: 'Multi', remindAt: futureAt },
    1000
  )
  assert.equal(remInit.ok, true)
  const env = createRecycleEnvironment(
    {
      [BOOKMARK_REMINDERS_STORAGE_KEY]: remInit.state,
      [STORAGE_KEYS.newTabWorkspaceSettings]: {
        activeWorkspaceId: 'default',
        workspaces: [
          { id: 'default', name: '固定入口', pinnedIds: ['x1', 'x2', 'b-multi'], createdAt: 1, updatedAt: 1 },
          { id: 'work', name: '工作', pinnedIds: ['b-multi', 'w2'], createdAt: 1, updatedAt: 1 }
        ]
      }
    },
    { id: '0', title: '', syncing: false, children: [{ id: '1', parentId: '0', title: '书签栏', syncing: false, children: [] }] }
  )
  try {
    const collected = await collectRecycleAuxiliarySnapshots(['b-multi'])
    const snap = collected.get('b-multi')
    assert.ok(snap)
    // Simulate workspaces shrunk before restore so index=2 clamps to length=1 in default
    env.store[STORAGE_KEYS.newTabWorkspaceSettings] = {
      activeWorkspaceId: 'default',
      workspaces: [
        { id: 'default', name: '固定入口', pinnedIds: ['x1'], createdAt: 1, updatedAt: 2 },
        { id: 'work', name: '工作', pinnedIds: ['w2'], createdAt: 1, updatedAt: 2 }
      ]
    }
    // Keep existing reminder with same id to verify dedup rebinds instead of duplicating
    await withLocalStorageTransaction(async (transaction) => {
      await restoreRecycleAuxiliarySnapshot({
        snapshot: snap,
        newBookmarkId: 'b-new',
        newTitle: 'Multi',
        newUrl: 'https://multi.example.test/',
        transaction
      })
    })
    const remAfter = normalizeBookmarkRemindersState(env.store[BOOKMARK_REMINDERS_STORAGE_KEY])
    assert.equal(remAfter.items.length, 1)
    assert.equal(remAfter.items[0]?.bookmarkId, 'b-new')
    const wsAfter = env.store[STORAGE_KEYS.newTabWorkspaceSettings] as { workspaces: Array<{ id: string; pinnedIds: string[] }> }
    assert.deepEqual(wsAfter.workspaces.find((w) => w.id === 'default')?.pinnedIds, ['x1', 'b-new'])
    assert.deepEqual(wsAfter.workspaces.find((w) => w.id === 'work')?.pinnedIds, ['b-new', 'w2'])
  } finally {
    env.restoreChrome()
  }
})

test('batch, folder-tree, and reverse-order restores preserve exact pin order even when opposite to folder order with surviving pins', async () => {
  const env = createRecycleEnvironment(
    {
      [STORAGE_KEYS.newTabWorkspaceSettings]: {
        activeWorkspaceId: 'default',
        workspaces: [{
          id: 'default',
          name: '固定入口',
          pinnedIds: ['keep0', 'b3', 'b2', 'keep1', 'b1', 'keep2'],
          createdAt: 1,
          updatedAt: 1
        }]
      }
    },
    {
      id: '0', title: '', syncing: false,
      children: [{
        id: '1', parentId: '0', title: '书签栏', syncing: false,
        children: [
          { id: 'keep0', parentId: '1', index: 0, title: 'Keep0', url: 'https://k.example.test/0', syncing: false },
          { id: 'keep1', parentId: '1', index: 1, title: 'Keep1', url: 'https://k.example.test/1', syncing: false },
          { id: 'keep2', parentId: '1', index: 2, title: 'Keep2', url: 'https://k.example.test/2', syncing: false },
          {
            id: 'rev-dir', parentId: '1', index: 3, title: '逆序目录', syncing: false,
            children: [
              { id: 'b1', parentId: 'rev-dir', index: 0, title: 'B1', url: 'https://r.example.test/1', syncing: false },
              { id: 'b2', parentId: 'rev-dir', index: 1, title: 'B2', url: 'https://r.example.test/2', syncing: false },
              { id: 'b3', parentId: 'rev-dir', index: 2, title: 'B3', url: 'https://r.example.test/3', syncing: false }
            ]
          }
        ]
      }]
    }
  )

  try {
    // 1. Folder tree delete (directory order b1,b2,b3 opposite to pin order b3,b2,b1) + undo restore
    const folderDel = await deleteFolderTreeToRecycle(env.findBookmarkById('rev-dir')!, { path: '书签栏 / 逆序目录' })
    await env.runOnRemovedCleanup(['b1', 'b2', 'b3'])
    await restoreFolderTreeFromUndo(folderDel.blueprint)

    const findIdByUrl = (url: string) => {
      const folder = env.root.children![0].children!.find((n) => n.title === '逆序目录')!
      return folder.children!.find((n) => n.url === url)!.id
    }
    const newB1 = findIdByUrl('https://r.example.test/1')
    const newB2 = findIdByUrl('https://r.example.test/2')
    const newB3 = findIdByUrl('https://r.example.test/3')

    const wsAfterFolder = env.store[STORAGE_KEYS.newTabWorkspaceSettings] as { workspaces: Array<{ pinnedIds: string[] }> }
    assert.deepEqual(
      wsAfterFolder.workspaces[0]?.pinnedIds,
      ['keep0', newB3, newB2, 'keep1', newB1, 'keep2'],
      'folder undo must preserve original pin order opposite to directory order'
    )

    // 2. Batch delete in directory order [newB1, newB2, newB3] and restore in reverse order (like Options Recycle Bin)
    const batchDel = await deleteBookmarksBatchToRecycle([
      { bookmarkId: newB1, title: 'B1', url: 'https://r.example.test/1', parentId: '1', index: 0, path: '书签栏' },
      { bookmarkId: newB2, title: 'B2', url: 'https://r.example.test/2', parentId: '1', index: 1, path: '书签栏' },
      { bookmarkId: newB3, title: 'B3', url: 'https://r.example.test/3', parentId: '1', index: 2, path: '书签栏' }
    ])
    await env.runOnRemovedCleanup([newB1, newB2, newB3])

    // Restore in arbitrary order: b2 -> b3 -> b1
    const r2 = await restoreBookmarkFromRecycleEntry(batchDel.recycleIds[1])
    const r3 = await restoreBookmarkFromRecycleEntry(batchDel.recycleIds[2])
    const r1 = await restoreBookmarkFromRecycleEntry(batchDel.recycleIds[0])

    const wsAfterArbitrary = env.store[STORAGE_KEYS.newTabWorkspaceSettings] as { workspaces: Array<{ pinnedIds: string[] }> }
    assert.deepEqual(
      wsAfterArbitrary.workspaces[0]?.pinnedIds,
      ['keep0', r3.id, r2.id, 'keep1', r1.id, 'keep2'],
      'arbitrary multi-restore order must preserve exact pin positions'
    )
  } finally {
    env.restoreChrome()
  }
})

test('legacy workspace pins survive real runOnRemovedCleanup normalization and fall back to default workspace in relative order', async () => {
  const env = createRecycleEnvironment(
    {
      [STORAGE_KEYS.newTabWorkspaceSettings]: {
        activeWorkspaceId: 'default',
        workspaces: [
          { id: 'default', name: '固定入口', pinnedIds: ['d1'], createdAt: 1, updatedAt: 1 },
          { id: 'work', name: '工作', pinnedIds: ['b-legacy', 'w1'], createdAt: 1, updatedAt: 1 }
        ]
      }
    },
    {
      id: '0', title: '', syncing: false,
      children: [{
        id: '1', parentId: '0', title: '书签栏', syncing: false,
        children: [
          { id: 'd1', parentId: '1', index: 0, title: 'D1', url: 'https://d.example.test/1', syncing: false },
          { id: 'w1', parentId: '1', index: 1, title: 'W1', url: 'https://w.example.test/1', syncing: false },
          { id: 'b-legacy', parentId: '1', index: 2, title: 'Legacy Pin', url: 'https://legacy.example.test/1', syncing: false }
        ]
      }]
    }
  )

  try {
    await deleteBookmarkToRecycle('b-legacy', {
      recycleId: 'rec-legacy-1',
      bookmarkId: 'b-legacy',
      title: 'Legacy Pin',
      url: 'https://legacy.example.test/1',
      parentId: '1',
      index: 2,
      path: '书签栏',
      deletedAt: Date.now()
    }, { expectedUrl: 'https://legacy.example.test/1' })

    // Real cleanup collapses legacy 'work' workspace into 'default' -> ['d1', 'w1']
    await env.runOnRemovedCleanup(['b-legacy'])
    const afterCleanup = env.store[STORAGE_KEYS.newTabWorkspaceSettings] as { workspaces: Array<{ id: string; pinnedIds: string[] }> }
    assert.equal(afterCleanup.workspaces.length, 1)
    assert.equal(afterCleanup.workspaces[0]?.id, 'default')
    assert.deepEqual(afterCleanup.workspaces[0]?.pinnedIds, ['d1', 'w1'])

    const restored = await restoreBookmarkFromRecycleEntry('rec-legacy-1')
    const afterRestore = env.store[STORAGE_KEYS.newTabWorkspaceSettings] as { workspaces: Array<{ id: string; pinnedIds: string[] }> }
    assert.deepEqual(afterRestore.workspaces[0]?.pinnedIds, ['d1', restored.id, 'w1'])
  } finally {
    env.restoreChrome()
  }
})

test('auxiliary read failure during restore rolls back created bookmark and logs [Curator] warning', async () => {
  const futureAt = Date.now() + 6_000_000
  const remInit = upsertBookmarkReminder(
    createDefaultBookmarkRemindersState(1000),
    { bookmarkId: 'b-read-err', url: 'https://readerr.example.test/', title: 'ReadErr', remindAt: futureAt },
    1000
  )
  assert.equal(remInit.ok, true)
  const env = createRecycleEnvironment(
    { [BOOKMARK_REMINDERS_STORAGE_KEY]: remInit.state },
    {
      id: '0', title: '', syncing: false,
      children: [{
        id: '1', parentId: '0', title: '书签栏', syncing: false,
        children: [
          { id: 'b-read-err', parentId: '1', index: 0, title: 'ReadErr', url: 'https://readerr.example.test/', syncing: false }
        ]
      }]
    }
  )

  const warns: unknown[][] = []
  const origWarn = console.warn
  console.warn = (...args: unknown[]) => warns.push(args)
  try {
    await deleteBookmarkToRecycle('b-read-err', {
      recycleId: 'rec-read-err',
      bookmarkId: 'b-read-err',
      title: 'ReadErr',
      url: 'https://readerr.example.test/',
      parentId: '1',
      index: 0,
      path: '书签栏',
      deletedAt: Date.now()
    }, { expectedUrl: 'https://readerr.example.test/' })
    await env.runOnRemovedCleanup(['b-read-err'])

    // Inject get failure only when reading reminder key during restore
    const origGet = chrome.storage.local.get
    chrome.storage.local.get = ((keys: unknown, cb: (items: Record<string, unknown>) => void) => {
      const list = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : []
      if (list.includes(BOOKMARK_REMINDERS_STORAGE_KEY)) {
        ;(chrome.runtime as { lastError?: { message: string } }).lastError = { message: 'aux read failed' }
        cb({})
        delete (chrome.runtime as { lastError?: { message: string } }).lastError
        return
      }
      return (origGet as (k: unknown, c: (items: Record<string, unknown>) => void) => void)(keys, cb)
    }) as typeof chrome.storage.local.get

    await assert.rejects(() => restoreBookmarkFromRecycleEntry('rec-read-err'), /aux read failed/)
    assert.equal(env.root.children![0].children!.length, 0, 'created bookmark must be rolled back on aux read error')
    assert.ok(warns.some((args) => String(args[0]).includes('[Curator] 恢复回收站辅助数据失败')))
  } finally {
    console.warn = origWarn
    env.restoreChrome()
  }
})
