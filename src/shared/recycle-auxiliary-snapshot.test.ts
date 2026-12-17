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

test('folder deletion rechecks nested contents after staging and rolls back only its own recycle records', async () => {
  const previous = { recycleId: 'older', deletedAt: Date.now(), url: 'https://example.test/older' }
  const env = createRecycleEnvironment({ [STORAGE_KEYS.recycleBin]: [previous] }, {
    id: '0', title: '', syncing: false, children: [{
      id: '1', parentId: '0', title: '书签栏', syncing: false, children: [{
        id: 'folder', parentId: '1', title: '资料', syncing: false, children: [{
          id: 'nested', parentId: 'folder', title: '文档', syncing: false, children: [
            { id: 'initial', parentId: 'nested', title: '初稿', syncing: false, url: 'https://example.test/doc' }
          ]
        }]
      }]
    }]
  })
  try {
    const folder = env.findBookmarkById('folder')!
    const initial = structuredClone(folder)
    const nested = env.findBookmarkById('nested')!
    env.setFailSetPredicate(payload => {
      const records = payload[STORAGE_KEYS.recycleBin]
      if (Array.isArray(records) && records.length > 1) {
        nested.children!.push({ id: 'added', parentId: 'nested', title: '新增', syncing: false, url: 'https://example.test/new' })
      }
      return null
    })
    await assert.rejects(deleteFolderTreeToRecycle(initial), /文件夹内容或位置已变化/)
    assert.deepEqual(env.collectBookmarkIds('folder'), ['initial', 'added'])
    assert.deepEqual(await loadRecycleBinEntries(), [previous])

    env.setFailSetPredicate(null)
    const beforeEdit = structuredClone(folder)
    env.findBookmarkById('initial')!.url = 'https://example.test/revised'
    await assert.rejects(deleteFolderTreeToRecycle(beforeEdit), /文件夹内容或位置已变化/)
    assert.deepEqual(await loadRecycleBinEntries(), [previous])
    const removed = await deleteFolderTreeToRecycle(structuredClone(folder))
    assert.equal(removed.bookmarkCount, 2)
    assert.equal(env.findBookmarkById('folder'), null)
    env.store[STORAGE_KEYS.newTabFolderSettings] = {
      selectedFolderIds: ['nested', '1', 'folder'], browseMode: 'navigation'
    }
    const restored = await restoreFolderTreeFromUndo(removed.blueprint)
    const restoredNested = env.findBookmarkById(restored.id)!.children![0]
    assert.deepEqual(env.store[STORAGE_KEYS.newTabFolderSettings], {
      selectedFolderIds: [restoredNested.id, '1', restored.id], browseMode: 'navigation'
    })
  } finally {
    env.restoreChrome()
  }
})

test('moving or renaming a bookmark after selection cancels a stale single deletion', async () => {
  const url = 'https://example.test/doc'
  const env = createRecycleEnvironment({}, {
    id: '0', title: '', syncing: false, children: [{
      id: '1', parentId: '0', title: '书签栏', syncing: false, children: [
        { id: 'doc', parentId: '1', title: '新标题', syncing: false, url }
      ]
    }]
  })
  try {
    const entry = { bookmarkId: 'doc', url, recycleId: 'stale', deletedAt: Date.now() }
    for (const fields of [{ parentId: '1', title: '旧标题' }, { parentId: '2', title: '新标题' }]) {
      assert.equal(await deleteBookmarkToRecycle('doc', { ...entry, ...fields }, { expectedUrl: url }), false)
      assert.deepEqual(await loadRecycleBinEntries(), [])
      assert.equal(env.findBookmarkById('doc')?.title, '新标题')
    }
  } finally {
    env.restoreChrome()
  }
})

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


test('R5-3 R3-Fix4: recycle-bin folder undo rolls back empty group/session/root on URL failure and reuses partial progress without duplicate session on retry', async () => {
  const {
    appendCleanupFailureToError,
    confirmTabSessionsRootClaim,
    ensureTabSessionsRootForRecycleRestore,
    releaseProvisionalClaimWithoutDeleting,
    rollbackTabSessionsRootClaim
  } = await import('./tab-session-bookmarks.js')
  const { createBookmark, getBookmarkTree, removeBookmark } = await import('./bookmarks-api.js')

  const futureAt = Date.now() + 9_000_000
  const remInit = upsertBookmarkReminder(
    createDefaultBookmarkRemindersState(1000),
    { bookmarkId: 'sess-u1', url: 'https://undo-one.example.test/', title: 'Only Link', remindAt: futureAt },
    1000
  )
  assert.equal(remInit.ok, true)

  const env = createRecycleEnvironment(
    {
      [BOOKMARK_REMINDERS_STORAGE_KEY]: remInit.state,
      [STORAGE_KEYS.newTabWorkspaceSettings]: {
        activeWorkspaceId: 'default',
        workspaces: [{ id: 'default', name: '固定入口', pinnedIds: ['sess-u1'], createdAt: 1, updatedAt: 1 }]
      }
    },
    {
      id: '0',
      title: '',
      syncing: false,
      children: [
        { id: '1', parentId: '0', title: '书签栏', syncing: false, children: [] },
        {
          id: '2',
          parentId: '0',
          title: '其他书签',
          syncing: false,
          children: [
            {
              id: 'snap-root-1',
              parentId: '2',
              index: 0,
              title: '标签页快照',
              syncing: false,
              children: [
                {
                  id: 'sess-1',
                  parentId: 'snap-root-1',
                  index: 0,
                  title: '标签页快照 2026-11-28 10:00',
                  syncing: false,
                  children: [
                    {
                      id: 'grp-1',
                      parentId: 'sess-1',
                      index: 0,
                      title: 'Work Group',
                      syncing: false,
                      children: [
                        {
                          id: 'sess-u1',
                          parentId: 'grp-1',
                          index: 0,
                          title: 'Only Link',
                          url: 'https://undo-one.example.test/',
                          syncing: false
                        }
                      ]
                    }
                  ]
                },
                {
                  id: 'sess-2',
                  parentId: 'snap-root-1',
                  index: 1,
                  title: '标签页快照 2026-11-28 11:00',
                  syncing: false,
                  children: [
                    {
                      id: 'grp-2',
                      parentId: 'sess-2',
                      index: 0,
                      title: 'Partial Group',
                      syncing: false,
                      children: [
                        {
                          id: 'sess-p1',
                          parentId: 'grp-2',
                          index: 0,
                          title: 'Part 1',
                          url: 'https://part-1.example.test/',
                          syncing: false
                        },
                        {
                          id: 'sess-p2',
                          parentId: 'grp-2',
                          index: 1,
                          title: 'Part 2',
                          url: 'https://part-2.example.test/',
                          syncing: false
                        }
                      ]
                    }
                  ]
                }
              ]
            }
          ]
        }
      ]
    }
  )

  // Wrap bookmarks API to enforce real non-empty remove rejection, track removeTree calls, and inject URL errors
  const origCreate = chrome.bookmarks.create
  const origRemove = chrome.bookmarks.remove
  const origRemoveTree = chrome.bookmarks.removeTree
  let removeTreeCalls = 0
  let createHook: ((details: chrome.bookmarks.CreateDetails) => string | null) | null = null
  let beforeUrlFailureHook: ((details: chrome.bookmarks.CreateDetails) => void) | null = null

  chrome.bookmarks.removeTree = ((id: string, cb?: () => void) => {
    removeTreeCalls += 1
    return (origRemoveTree as (id: string, cb?: () => void) => void)(id, cb)
  }) as typeof chrome.bookmarks.removeTree

  chrome.bookmarks.remove = ((id: string, cb?: () => void) => {
    const node = env.findBookmarkById(id)
    if (node && !node.url && (node.children?.length ?? 0) > 0) {
      ;(chrome.runtime as { lastError?: { message: string } }).lastError = {
        message: 'Cannot remove a non-empty folder.'
      }
      cb?.()
      delete (chrome.runtime as { lastError?: { message: string } }).lastError
      return
    }
    return (origRemove as (id: string, cb?: () => void) => void)(id, cb)
  }) as typeof chrome.bookmarks.remove

  chrome.bookmarks.create = ((details: chrome.bookmarks.CreateDetails, cb?: (node: chrome.bookmarks.BookmarkTreeNode) => void) => {
    const err = createHook?.(details) ?? null
    if (err) {
      beforeUrlFailureHook?.(details)
      ;(chrome.runtime as { lastError?: { message: string } }).lastError = { message: err }
      cb?.({ id: '', title: '', syncing: false })
      delete (chrome.runtime as { lastError?: { message: string } }).lastError
      return
    }
    return (origCreate as (d: chrome.bookmarks.CreateDetails, cb?: (n: chrome.bookmarks.BookmarkTreeNode) => void) => void)(details, cb)
  }) as typeof chrome.bookmarks.create

  async function runOptionsRecycleUndo(recycleBlueprint: Awaited<ReturnType<typeof deleteFolderTreeToRecycle>>['blueprint']) {
    let effectiveBlueprint = recycleBlueprint
    const resolvedParent = await ensureTabSessionsRootForRecycleRestore(recycleBlueprint.parentId, {
      getBookmarkTree,
      createBookmark
    })
    const resolvedRootFolderId = resolvedParent.parentId
    const provisionalRootClaim = resolvedParent.provisionalClaim
    if (resolvedParent.replacedParentId) {
      effectiveBlueprint = { ...recycleBlueprint, parentId: resolvedParent.parentId, index: Number.NaN }
    }
    let failureSummary: import('./recycle-bin.js').RestoreFolderTreeUndoFailureSummary | null = null
    try {
      await restoreFolderTreeFromUndo(effectiveBlueprint, {
        progressKey: recycleBlueprint,
        deferCleanupErrorFormatting: true,
        onFailureSummary: (summary) => {
          failureSummary = summary
        }
      })
      await confirmTabSessionsRootClaim(provisionalRootClaim, resolvedRootFolderId)
    } catch (restoreError) {
      const summary = failureSummary as import('./recycle-bin.js').RestoreFolderTreeUndoFailureSummary | null
      const combinedFailedCleanups = summary ? [...summary.failedCleanups] : []
      if (summary && (summary.restoredBookmarkCount > 0 || summary.rootSessionStatus === 'non-empty')) {
        await confirmTabSessionsRootClaim(provisionalRootClaim, resolvedRootFolderId)
      } else if (provisionalRootClaim) {
        if (summary?.rootSessionStatus === 'failed') {
          await releaseProvisionalClaimWithoutDeleting(provisionalRootClaim)
          combinedFailedCleanups.push({ title: provisionalRootClaim.folderTitle })
        } else {
          const cleanup = await rollbackTabSessionsRootClaim(
            provisionalRootClaim,
            { removeBookmark, getBookmarkTree },
            { ignoreRemovedChildIds: summary?.cleanedRestoredRootId ? [summary.cleanedRestoredRootId] : [] }
          )
          if (cleanup.status === 'failed') {
            combinedFailedCleanups.push({ title: cleanup.folderTitle, error: cleanup.error })
          }
        }
      }
      if (combinedFailedCleanups.length > 0) {
        throw appendCleanupFailureToError(restoreError, combinedFailedCleanups)
      }
      throw restoreError
    }
  }

  try {
    // Delete both sessions into recycle bin, then remove snapshot root to simulate missing root
    const del1 = await deleteFolderTreeToRecycle(env.findBookmarkById('sess-1')!, { path: '其他书签 / 标签页快照 / 会话1' })
    await env.runOnRemovedCleanup(['sess-u1'])
    const del2 = await deleteFolderTreeToRecycle(env.findBookmarkById('sess-2')!, { path: '其他书签 / 标签页快照 / 会话2' })
    await env.runOnRemovedCleanup(['sess-p1', 'sess-p2'])
    env.root.children![1].children = []
    removeTreeCalls = 0

    // 4A. Total URL failure -> rolls back Group, Session, AND newly created 标签页快照 root
    createHook = (d) => (d.url ? 'url create rejected' : null)
    await assert.rejects(() => runOptionsRecycleUndo(del1.blueprint), { message: 'url create rejected' })
    assert.equal(removeTreeCalls, 0, 'rollback must NEVER invoke removeTree')
    assert.equal(env.root.children![1].children!.length, 0, 'empty root, session, and group must all be rolled back')

    // Retry after clearing fault -> single clean hierarchy + auxiliary metadata restored, NO duplicate session
    createHook = null
    await runOptionsRecycleUndo(del1.blueprint)
    const otherChildrenA = env.root.children![1].children!
    assert.equal(otherChildrenA.length, 1)
    assert.equal(otherChildrenA[0].title, '标签页快照')
    assert.equal(otherChildrenA[0].children!.length, 1, 'exactly 1 session after retry')
    assert.equal(otherChildrenA[0].children![0].children!.length, 1)
    assert.equal(otherChildrenA[0].children![0].children![0].children!.length, 1)
    const remAfter = normalizeBookmarkRemindersState(env.store[BOOKMARK_REMINDERS_STORAGE_KEY])
    assert.ok(remAfter.items.some((item) => item.url === 'https://undo-one.example.test/'))

    // 4B. Partial failure on 2-URL session (URL 1 succeeds, URL 2 fails) -> retry reuses session & skips URL 1 (NO duplicate)
    env.root.children![1].children = []
    createHook = (d) => (d.url === 'https://part-2.example.test/' ? 'second url denied' : null)
    await assert.rejects(() => runOptionsRecycleUndo(del2.blueprint), { message: 'second url denied' })
    assert.equal(env.root.children![1].children!.length, 1)
    assert.equal(env.root.children![1].children![0].children!.length, 1, 'partial session preserved')
    const partialSessionId = env.root.children![1].children![0].children![0].id

    createHook = null
    await runOptionsRecycleUndo(del2.blueprint)
    const rootAfterRetry = env.root.children![1].children![0]
    assert.equal(rootAfterRetry.children!.length, 1, 'retry MUST reuse existing partial session folder without creating a duplicate')
    assert.equal(rootAfterRetry.children![0].id, partialSessionId)
    const restoredGroup = rootAfterRetry.children![0].children![0]
    assert.deepEqual(
      restoredGroup.children!.map((c) => c.url),
      ['https://part-1.example.test/', 'https://part-2.example.test/'],
      'retry must restore only the missing URL without duplicating URL 1'
    )

    // 4C. Concurrent user bookmark written inside Group before URL fails -> preserves Group, Session, Root, and user bookmark with 0 removeTree
    env.root.children![1].children = []
    const del1Again = { ...del1.blueprint }
    let injectedConcurrent = false
    createHook = (d) => (d.url ? 'url rejected with concurrent bookmark' : null)
    beforeUrlFailureHook = (d) => {
      if (!injectedConcurrent && d.parentId) {
        injectedConcurrent = true
        const grp = env.findBookmarkById(d.parentId)
        grp?.children?.push({
          id: 'user-concurrent-bm',
          parentId: d.parentId,
          index: 0,
          title: 'Concurrent User Bookmark',
          url: 'https://concurrent.example.test/',
          syncing: false
        })
      }
    }
    await assert.rejects(() => runOptionsRecycleUndo(del1Again), { message: 'url rejected with concurrent bookmark' })
    assert.equal(removeTreeCalls, 0)
    assert.equal(env.root.children![1].children!.length, 1)
    assert.equal(env.findBookmarkById('user-concurrent-bm')?.title, 'Concurrent User Bookmark')
  } finally {
    env.restoreChrome()
  }
})


test('R5-3 R4-Fix3 & R4-Fix4: atomic recycle root restore never falls back to Bookmarks Bar, rolls back nested empty folders, and verifies live leaves on retry', async () => {
  const {
    acquireTabSessionsRootForRecycleRestore,
    appendCleanupFailureToError,
    collectSavedTabSessions,
    confirmTabSessionsRootClaim,
    releaseProvisionalClaimWithoutDeleting,
    rollbackTabSessionsRootClaim
  } = await import('./tab-session-bookmarks.js')
  const { createBookmark, getFreshBookmarkTree, removeBookmark } = await import('./bookmarks-api.js')

  const env = createRecycleEnvironment(
    {},
    {
      id: '0',
      title: '',
      syncing: false,
      children: [
        { id: '1', parentId: '0', title: '书签栏', syncing: false, children: [] },
        {
          id: '2',
          parentId: '0',
          title: '其他书签',
          syncing: false,
          children: [
            {
              id: 'root-snap',
              parentId: '2',
              index: 0,
              title: '标签页快照',
              syncing: false,
              children: [
                {
                  id: 'sess-custom',
                  parentId: 'root-snap',
                  index: 0,
                  title: 'Custom session',
                  syncing: false,
                  children: [
                    { id: 'c-u1', parentId: 'sess-custom', index: 0, title: 'One', url: 'https://custom.example.test/1', syncing: false }
                  ]
                },
                {
                  id: 'sess-nested',
                  parentId: 'root-snap',
                  index: 1,
                  title: 'Nested Empty Session',
                  syncing: false,
                  children: [
                    {
                      id: 'outer-dir',
                      parentId: 'sess-nested',
                      index: 0,
                      title: 'Outer',
                      syncing: false,
                      children: [
                        { id: 'empty-dir', parentId: 'outer-dir', index: 0, title: 'Empty', syncing: false, children: [] }
                      ]
                    },
                    { id: 'n-u1', parentId: 'sess-nested', index: 1, title: 'Fail Link', url: 'https://nested.example.test/fail', syncing: false }
                  ]
                },
                {
                  id: 'sess-two',
                  parentId: 'root-snap',
                  index: 2,
                  title: 'Two Url Session',
                  syncing: false,
                  children: [
                    {
                      id: 'two-grp',
                      parentId: 'sess-two',
                      index: 0,
                      title: 'Group',
                      syncing: false,
                      children: [
                        { id: 't-u1', parentId: 'two-grp', index: 0, title: 'One', url: 'https://two.example.test/1', syncing: false },
                        { id: 't-u2', parentId: 'two-grp', index: 1, title: 'Two', url: 'https://two.example.test/2', syncing: false }
                      ]
                    }
                  ]
                },
                {
                  id: 'sess-three',
                  parentId: 'root-snap',
                  index: 3,
                  title: 'Three Url Session',
                  syncing: false,
                  children: [
                    {
                      id: 'three-grp',
                      parentId: 'sess-three',
                      index: 0,
                      title: 'Three Group',
                      syncing: false,
                      children: [
                        { id: 'th-u1', parentId: 'three-grp', index: 0, title: 'U1', url: 'https://three.example.test/1', syncing: false },
                        { id: 'th-u2', parentId: 'three-grp', index: 1, title: 'U2', url: 'https://three.example.test/2', syncing: false },
                        { id: 'th-u3', parentId: 'three-grp', index: 2, title: 'U3', url: 'https://three.example.test/3', syncing: false }
                      ]
                    }
                  ]
                }
              ]
            }
          ]
        }
      ]
    }
  )

  const origCreate = chrome.bookmarks.create
  const origRemove = chrome.bookmarks.remove
  const origRemoveTree = chrome.bookmarks.removeTree
  let removeTreeCalls = 0
  let createInterceptor: ((d: chrome.bookmarks.CreateDetails) => string | null) | null = null
  let removeInterceptor: ((id: string) => string | null) | null = null

  chrome.bookmarks.removeTree = ((id: string, cb?: () => void) => {
    removeTreeCalls += 1
    return (origRemoveTree as (id: string, cb?: () => void) => void)(id, cb)
  }) as typeof chrome.bookmarks.removeTree

  chrome.bookmarks.remove = ((id: string, cb?: () => void) => {
    const customErr = removeInterceptor?.(id) ?? null
    if (customErr) {
      ;(chrome.runtime as { lastError?: { message: string } }).lastError = { message: customErr }
      cb?.()
      delete (chrome.runtime as { lastError?: { message: string } }).lastError
      return
    }
    const node = env.findBookmarkById(id)
    if (node && !node.url && (node.children?.length ?? 0) > 0) {
      ;(chrome.runtime as { lastError?: { message: string } }).lastError = { message: 'Cannot remove a non-empty folder.' }
      cb?.()
      delete (chrome.runtime as { lastError?: { message: string } }).lastError
      return
    }
    return (origRemove as (id: string, cb?: () => void) => void)(id, cb)
  }) as typeof chrome.bookmarks.remove

  chrome.bookmarks.create = ((details: chrome.bookmarks.CreateDetails, cb?: (node: chrome.bookmarks.BookmarkTreeNode) => void) => {
    const err = createInterceptor?.(details) ?? null
    if (err) {
      ;(chrome.runtime as { lastError?: { message: string } }).lastError = { message: err }
      cb?.({ id: '', title: '', syncing: false })
      delete (chrome.runtime as { lastError?: { message: string } }).lastError
      return
    }
    return (origCreate as (d: chrome.bookmarks.CreateDetails, cb?: (n: chrome.bookmarks.BookmarkTreeNode) => void) => void)(details, cb)
  }) as typeof chrome.bookmarks.create

  async function runAtomicOptionsUndo(recycleBlueprint: Awaited<ReturnType<typeof deleteFolderTreeToRecycle>>['blueprint']) {
    let provisionalRootClaim: import('./tab-session-bookmarks.js').ProvisionalRootClaim | null = null
    let resolvedRootFolderId = ''
    let failureSummary: import('./recycle-bin.js').RestoreFolderTreeUndoFailureSummary | null = null
    try {
      await restoreFolderTreeFromUndo(recycleBlueprint, {
        progressKey: recycleBlueprint,
        deferCleanupErrorFormatting: true,
        prepareRootSessionFolder: async ({ blueprint, reusableProgress }) => {
          const acquired = await acquireTabSessionsRootForRecycleRestore(
            {
              expectedParentId: blueprint.parentId,
              sessionTitle: blueprint.title || '未命名文件夹',
              destinationIndex: blueprint.index,
              reusableProgress
            },
            { getBookmarkTree: getFreshBookmarkTree, createBookmark, removeBookmark }
          )
          resolvedRootFolderId = acquired.parent.id
          provisionalRootClaim = acquired.provisionalClaim
          return {
            tree: acquired.tree,
            parent: acquired.parent,
            restoredRoot: acquired.restoredRoot,
            reusedRoot: acquired.reusedRoot
          }
        },
        onFailureSummary: (summary) => {
          failureSummary = summary
        }
      })
      await confirmTabSessionsRootClaim(provisionalRootClaim, resolvedRootFolderId)
    } catch (restoreError) {
      const summary = failureSummary as import('./recycle-bin.js').RestoreFolderTreeUndoFailureSummary | null
      const combinedFailedCleanups = summary ? [...summary.failedCleanups] : []
      if (summary && (summary.restoredBookmarkCount > 0 || summary.rootSessionStatus === 'non-empty')) {
        await confirmTabSessionsRootClaim(provisionalRootClaim, resolvedRootFolderId)
      } else if (provisionalRootClaim) {
        if (summary?.rootSessionStatus === 'failed') {
          await releaseProvisionalClaimWithoutDeleting(provisionalRootClaim)
          combinedFailedCleanups.push({ title: provisionalRootClaim.folderTitle })
        } else {
          const cleanup = await rollbackTabSessionsRootClaim(
            provisionalRootClaim,
            { removeBookmark, getBookmarkTree: getFreshBookmarkTree },
            { ignoreRemovedChildIds: summary?.cleanedRestoredRootId ? [summary.cleanedRestoredRootId] : [] }
          )
          if (cleanup.status === 'failed') {
            combinedFailedCleanups.push({ title: cleanup.folderTitle, error: cleanup.error })
          }
        }
      }
      if (combinedFailedCleanups.length > 0) {
        throw appendCleanupFailureToError(restoreError, combinedFailedCleanups)
      }
      throw restoreError
    }
  }

  try {
    const delCustom = await deleteFolderTreeToRecycle(env.findBookmarkById('sess-custom')!, { path: '标签页快照 / Custom session' })
    const delNested = await deleteFolderTreeToRecycle(env.findBookmarkById('sess-nested')!, { path: '标签页快照 / Nested Empty Session' })
    const delTwo = await deleteFolderTreeToRecycle(env.findBookmarkById('sess-two')!, { path: '标签页快照 / Two Url Session' })
    const delThree = await deleteFolderTreeToRecycle(env.findBookmarkById('sess-three')!, { path: '标签页快照 / Three Url Session' })
    env.root.children![1].children = []
    removeTreeCalls = 0

    // R4-Fix3: External deletion of freshly created empty root right before session folder create -> retries into canonical root, NEVER Bookmarks Bar!
    let deletedOnceBeforeSession = false
    createInterceptor = (d) => {
      if (!deletedOnceBeforeSession && !d.url && d.title === 'Custom session' && d.parentId) {
        deletedOnceBeforeSession = true
        env.root.children![1].children = []
      }
      return null
    }
    await runAtomicOptionsUndo(delCustom.blueprint)
    createInterceptor = null
    assert.equal(env.root.children![0].children!.length, 0, 'must NEVER fall back to Bookmarks Bar')
    assert.equal(env.root.children![1].children!.length, 1)
    assert.equal(env.root.children![1].children![0].title, '标签页快照')
    const visibleSessions = collectSavedTabSessions([env.root])
    assert.equal(visibleSessions.length, 1)
    assert.equal(visibleSessions[0].title, 'Custom session')

    // R4-Fix3b: requireExactParent rejects instead of falling back to Bookmarks Bar when parent is missing
    await assert.rejects(
      () => restoreFolderTreeFromUndo({ ...delCustom.blueprint, parentId: 'non-existent-root' }, { requireExactParent: true }),
      /目标书签目录已不存在/
    )
    assert.equal(env.root.children![0].children!.length, 0)

    // R4-Fix4(a): Nested empty folders Outer/Empty + failing URL -> cleans Empty, Outer, Session, AND newly created root!
    env.root.children![1].children = []
    createInterceptor = (d) => (d.url ? 'nested url denied' : null)
    await assert.rejects(() => runAtomicOptionsUndo(delNested.blueprint), { message: 'nested url denied' })
    createInterceptor = null
    assert.equal(removeTreeCalls, 0)
    assert.equal(env.root.children![1].children!.length, 0, 'Outer, Empty, Session, and new root must ALL be cleaned')

    // R4-Fix4(a) failure propagation: when removing Empty fails, Outer is NOT blindly removed and error names Empty, Outer, Session, Root
    let emptyFolderIdCreated = ''
    const origWrappedCreate = chrome.bookmarks.create
    createInterceptor = (d) => (d.url ? 'nested url denied 2' : null)
    removeInterceptor = (id) => {
      const node = env.findBookmarkById(id)
      if (node?.title === 'Empty') {
        emptyFolderIdCreated = id
        return 'empty remove locked'
      }
      return null
    }
    await assert.rejects(
      () => runAtomicOptionsUndo(delNested.blueprint),
      (err: unknown) => {
        assert.ok(err instanceof Error)
        assert.match(err.message, /nested url denied 2/)
        assert.match(err.message, /Empty/)
        assert.match(err.message, /empty remove locked/)
        assert.match(err.message, /Outer/)
        assert.match(err.message, /Nested Empty Session/)
        assert.match(err.message, /标签页快照/)
        return true
      }
    )
    assert.ok(emptyFolderIdCreated)
    createInterceptor = null
    removeInterceptor = null
    assert.equal(origWrappedCreate, chrome.bookmarks.create)

    // R4-Fix4(b): 2-URL partial success -> external delete of Group -> 2nd undo all URLs fail -> 3rd undo succeeds with EXACTLY 1 session (no empty duplicate!)
    env.root.children![1].children = []
    createInterceptor = (d) => (d.url === 'https://two.example.test/2' ? 'two denied' : null)
    await assert.rejects(() => runAtomicOptionsUndo(delTwo.blueprint), { message: 'two denied' })
    const rootB = env.root.children![1].children![0]
    assert.equal(rootB.children!.length, 1)
    // Externally delete Group inside Session (leaving Session empty!)
    rootB.children![0].children = []
    // 2nd undo fails ALL URLs -> must clean now-empty Session!
    createInterceptor = (d) => (d.url ? 'all urls denied on retry 2' : null)
    await assert.rejects(() => runAtomicOptionsUndo(delTwo.blueprint), { message: 'all urls denied on retry 2' })
    assert.equal(rootB.children!.length, 0, 'empty reused session must be cleaned when 2nd undo restores 0 bookmarks')
    // 3rd undo succeeds -> EXACTLY 1 session with BOTH URLs!
    createInterceptor = null
    await runAtomicOptionsUndo(delTwo.blueprint)
    assert.equal(rootB.children!.length, 1, 'must have ONLY 1 session after 3rd undo, no empty duplicate')
    assert.deepEqual(
      rootB.children![0].children![0].children!.map((c) => c.url),
      ['https://two.example.test/1', 'https://two.example.test/2']
    )

    // R4-Fix4(c): 2-URL partial success -> externally delete ONLY leaf One (keep Group) -> 2nd undo recreates One + creates Two -> BOTH present!
    env.root.children![1].children = []
    const delTwoC = structuredClone(delTwo.blueprint)
    createInterceptor = (d) => (d.url === 'https://two.example.test/2' ? 'two denied c' : null)
    await assert.rejects(() => runAtomicOptionsUndo(delTwoC), { message: 'two denied c' })
    const rootC = env.root.children![1].children![0]
    const groupC = rootC.children![0].children![0]
    assert.equal(groupC.children!.length, 1)
    // Delete ONLY leaf One, keep Group!
    groupC.children = []
    createInterceptor = null
    await runAtomicOptionsUndo(delTwoC)
    assert.equal(rootC.children!.length, 1)
    assert.deepEqual(
      rootC.children![0].children![0].children!.map((c) => c.url),
      ['https://two.example.test/1', 'https://two.example.test/2'],
      'deleted leaf One must be re-restored so live tree matches 2 restored tabs'
    )

    // R4-Fix4(c) Advisor blindspot: U1 & U2 restored, dies on U3 -> user deletes BOTH U1 and U2 -> 2nd undo immediately fails on U1 -> empty Group & Session BOTH cleaned!
    env.root.children![1].children = []
    createInterceptor = (d) => (d.url === 'https://three.example.test/3' ? 'u3 denied' : null)
    await assert.rejects(() => runAtomicOptionsUndo(delThree.blueprint), { message: 'u3 denied' })
    const rootD = env.root.children![1].children![0]
    assert.equal(rootD.children![0].children![0].children!.length, 2)
    // Externally delete BOTH U1 and U2 (keeping empty Three Group)
    rootD.children![0].children![0].children = []
    // 2nd undo immediately throws on U1 before loop ever reaches U2 -> upfront pre-validation sees 0 surviving leaves and cleans empty Group + Session!
    createInterceptor = (d) => (d.url === 'https://three.example.test/1' ? 'u1 denied immediately' : null)
    await assert.rejects(() => runAtomicOptionsUndo(delThree.blueprint), { message: 'u1 denied immediately' })
    assert.equal(rootD.children!.length, 0, 'empty Group and Session must both be cleaned when all previously restored leaves were deleted')
  } finally {
    env.restoreChrome()
  }
})
