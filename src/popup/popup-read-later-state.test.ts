import assert from 'node:assert/strict'
import test from 'node:test'
import { READ_LATER_STORAGE_KEY, type ReadLaterItem, type ReadLaterState } from '../shared/read-later.js'
import { isPopupInboxOpen, setPopupInboxOpen } from './popup-inbox-state.js'
import { isPopupOpenTabsOpen, setPopupOpenTabsOpen } from './popup-open-tabs-state.js'
import {
  clearPopupAiContextPackPayload,
  closePopupAiContextPack,
  isPopupAiContextPackOpen,
  openPopupAiContextPack
} from './popup-ai-context-store.js'
import {
  clearCompletedPopupReadLaterItems,
  filterPopupReadLaterItems,
  getPopupReadLaterStoreSnapshot,
  isPopupReadLaterOpen,
  refreshPopupReadLaterStore,
  registerPopupReadLaterOpenHook,
  removePopupReadLaterItem,
  resetPopupReadLaterStoreForTest,
  retainPopupReadLaterSubscription,
  resolveReadLaterLiveBookmarkId,
  savePopupReadLaterItemAsBookmark,
  setPopupReadLaterOpen,
  togglePopupReadLaterItemDone
} from './popup-read-later-state.js'

function installFakeChrome(options: {
  initialStore?: Record<string, unknown>
  failGet?: string
  failSet?: string
  tree?: chrome.bookmarks.BookmarkTreeNode[]
  failTree?: string
  failCreate?: string
} = {}) {
  const prevChrome = (globalThis as { chrome?: unknown }).chrome
  const store: Record<string, unknown> = { ...(options.initialStore || {}) }
  const createdBookmarks: Array<{ id: string; parentId?: string; title?: string; url?: string }> = []
  let nextBookmarkId = 500
  const runtime: { lastError?: { message: string } } = {}

  ;(globalThis as { chrome?: unknown }).chrome = {
    runtime,
    storage: {
      local: {
        get: (keys: string[], cb: (items: Record<string, unknown>) => void) => {
          if (options.failGet) {
            runtime.lastError = { message: options.failGet }
            cb({})
            delete runtime.lastError
            return
          }
          const out: Record<string, unknown> = {}
          for (const key of keys) {
            if (key in store) out[key] = store[key]
          }
          cb(out)
        },
        set: (items: Record<string, unknown>, cb: () => void) => {
          if (options.failSet) {
            runtime.lastError = { message: options.failSet }
            cb()
            delete runtime.lastError
            return
          }
          Object.assign(store, items)
          cb()
        }
      }
    },
    bookmarks: {
      getTree: (cb: (tree: chrome.bookmarks.BookmarkTreeNode[]) => void) => {
        if (options.failTree) {
          runtime.lastError = { message: options.failTree }
          cb([])
          delete runtime.lastError
          return
        }
        cb(options.tree || [{ id: '0', title: '', syncing: false, children: [{ id: '1', title: '书签栏', syncing: false, children: [] }] }])
      },
      create: (
        details: { parentId?: string; title?: string; url?: string },
        cb: (node: chrome.bookmarks.BookmarkTreeNode) => void
      ) => {
        if (options.failCreate) {
          runtime.lastError = { message: options.failCreate }
          cb({ id: '', title: '', syncing: false })
          delete runtime.lastError
          return
        }
        const node = {
          id: String(++nextBookmarkId),
          parentId: details.parentId || '1',
          title: details.title || '',
          url: details.url,
          syncing: false
        }
        createdBookmarks.push(node)
        cb(node)
      }
    }
  }

  return {
    store,
    createdBookmarks,
    restore: () => {
      if (prevChrome === undefined) {
        delete (globalThis as { chrome?: unknown }).chrome
      } else {
        ;(globalThis as { chrome?: unknown }).chrome = prevChrome
      }
    }
  }
}

function captureConsoleWarns() {
  const original = console.warn
  const messages: unknown[][] = []
  console.warn = (...args: unknown[]) => {
    messages.push(args)
  }
  return {
    messages,
    restore: () => {
      console.warn = original
    }
  }
}

function makeItem(overrides: Partial<ReadLaterItem> = {}): ReadLaterItem {
  return {
    id: overrides.id || 'rl-1',
    url: overrides.url || 'https://example.com/article',
    title: overrides.title || 'Example Article',
    host: overrides.host || 'example.com',
    addedAt: overrides.addedAt ?? 1000,
    readAt: overrides.readAt ?? null,
    ...(overrides.bookmarkId ? { bookmarkId: overrides.bookmarkId } : {})
  }
}

test('popup read-later panel enforces mutual exclusion with inbox, open tabs, and registered hooks', () => {
  resetPopupReadLaterStoreForTest()
  let hookCalls = 0
  const unregister = registerPopupReadLaterOpenHook(() => {
    hookCalls += 1
  })
  try {
    setPopupInboxOpen(true)
    assert.equal(isPopupInboxOpen(), true)
    assert.equal(isPopupReadLaterOpen(), false)

    setPopupReadLaterOpen(true)
    assert.equal(isPopupReadLaterOpen(), true)
    assert.equal(isPopupInboxOpen(), false)
    assert.equal(isPopupOpenTabsOpen(), false)
    assert.equal(hookCalls, 1)

    setPopupOpenTabsOpen(true)
    assert.equal(isPopupOpenTabsOpen(), true)
    assert.equal(isPopupReadLaterOpen(), false)

    setPopupReadLaterOpen(true)
    assert.equal(isPopupReadLaterOpen(), true)
    setPopupInboxOpen(true)
    assert.equal(isPopupInboxOpen(), true)
    assert.equal(isPopupReadLaterOpen(), false)

    openPopupAiContextPack({
      scopeLabel: '测试列表',
      bookmarks: [{ id: 'bm-1', title: 'Example', url: 'https://example.com' }]
    })
    assert.equal(isPopupAiContextPackOpen(), true)
    assert.equal(isPopupInboxOpen(), false)
    assert.equal(isPopupOpenTabsOpen(), false)
    assert.equal(isPopupReadLaterOpen(), false)

    setPopupReadLaterOpen(true)
    assert.equal(isPopupReadLaterOpen(), true)
    assert.equal(isPopupAiContextPackOpen(), false)

    openPopupAiContextPack({
      scopeLabel: '测试列表',
      bookmarks: [{ id: 'bm-1', title: 'Example', url: 'https://example.com' }]
    })
    setPopupOpenTabsOpen(true)
    assert.equal(isPopupOpenTabsOpen(), true)
    assert.equal(isPopupAiContextPackOpen(), false)
  } finally {
    unregister()
    setPopupInboxOpen(false)
    setPopupOpenTabsOpen(false)
    closePopupAiContextPack()
    clearPopupAiContextPackPayload()
    resetPopupReadLaterStoreForTest()
  }
})

test('popup read-later store loads, toggles, removes, clears completed, and exposes storage errors with [Curator] warnings', async () => {
  resetPopupReadLaterStoreForTest()
  const initialState: ReadLaterState = {
    version: 1,
    updatedAt: 2000,
    items: [
      makeItem({ id: 'rl-unread', url: 'https://docs.example.com/a', title: 'Unread A', readAt: null }),
      makeItem({ id: 'rl-done', url: 'https://docs.example.com/b', title: 'Done B', readAt: 1500 })
    ]
  }
  const env = installFakeChrome({ initialStore: { [READ_LATER_STORAGE_KEY]: initialState } })
  try {
    const ok = await refreshPopupReadLaterStore()
    assert.equal(ok, true)
    const snap = getPopupReadLaterStoreSnapshot()
    assert.equal(snap.loaded, true)
    assert.equal(snap.loadError, '')
    assert.equal(snap.items.length, 2)
    assert.deepEqual(
      filterPopupReadLaterItems(snap.items, 'unread').map((item) => item.id),
      ['rl-unread']
    )

    const toggled = await togglePopupReadLaterItemDone('rl-unread')
    assert.notEqual(toggled.find((item) => item.id === 'rl-unread')?.readAt, null)

    const toggledBack = await togglePopupReadLaterItemDone('rl-unread')
    assert.equal(toggledBack.find((item) => item.id === 'rl-unread')?.readAt, null)

    const cleared = await clearCompletedPopupReadLaterItems()
    assert.equal(cleared.removedCount, 1)
    assert.deepEqual(cleared.items.map((item) => item.id), ['rl-unread'])

    const afterRemove = await removePopupReadLaterItem('rl-unread')
    assert.equal(afterRemove.length, 0)
  } finally {
    env.restore()
  }

  const failGetEnv = installFakeChrome({ failGet: 'storage read quota error' })
  const warns = captureConsoleWarns()
  try {
    const ok = await refreshPopupReadLaterStore()
    assert.equal(ok, false)
    assert.match(getPopupReadLaterStoreSnapshot().loadError, /storage read quota error/)
    assert.ok(warns.messages.some((args) => String(args[0]).includes('[Curator]')))
  } finally {
    warns.restore()
    failGetEnv.restore()
  }

  const failSetEnv = installFakeChrome({
    initialStore: { [READ_LATER_STORAGE_KEY]: initialState },
    failSet: 'QUOTA_BYTES exceeded'
  })
  const writeWarns = captureConsoleWarns()
  try {
    await assert.rejects(() => togglePopupReadLaterItemDone('rl-unread'), /QUOTA_BYTES exceeded/)
    assert.ok(writeWarns.messages.some((args) => String(args[0]).includes('[Curator]')))
  } finally {
    writeWarns.restore()
    failSetEnv.restore()
  }
})

test('savePopupReadLaterItemAsBookmark saves unsaved pages, deduplicates existing bookmarks, and aborts when lookup fails', async () => {
  resetPopupReadLaterStoreForTest()
  const unsaved = makeItem({ id: 'rl-new', url: 'https://blog.example.com/post?utm_source=x', title: 'New Post' })
  const existing = makeItem({ id: 'rl-existing', url: 'https://saved.example.com/guide?utm_medium=y', title: 'Saved Guide' })
  const initialState: ReadLaterState = {
    version: 1,
    updatedAt: 3000,
    items: [unsaved, existing]
  }

  const env = installFakeChrome({ initialStore: { [READ_LATER_STORAGE_KEY]: initialState } })
  try {
    const liveSnapshot = {
      ready: true,
      bookmarks: [{ id: 'bm-77', url: 'https://saved.example.com/guide' }]
    }

    const dedupResult = await savePopupReadLaterItemAsBookmark(existing, liveSnapshot)
    assert.equal(dedupResult.alreadyExisted, true)
    assert.equal(dedupResult.bookmarkId, 'bm-77')
    assert.equal(env.createdBookmarks.length, 0)
    assert.equal(dedupResult.items.find((entry) => entry.id === 'rl-existing')?.bookmarkId, 'bm-77')

    const createdResult = await savePopupReadLaterItemAsBookmark(unsaved, liveSnapshot)
    assert.equal(createdResult.alreadyExisted, false)
    assert.equal(env.createdBookmarks.length, 1)
    assert.equal(createdResult.bookmarkId, env.createdBookmarks[0].id)
    assert.equal(createdResult.items.find((entry) => entry.id === 'rl-new')?.bookmarkId, createdResult.bookmarkId)

    const liveId = resolveReadLaterLiveBookmarkId(existing, {
      ready: true,
      ids: new Set(['bm-77']),
      idByCanonicalKey: new Map([['https://saved.example.com/guide', 'bm-77']])
    })
    assert.equal(liveId, 'bm-77')
  } finally {
    env.restore()
  }

  const failTreeEnv = installFakeChrome({
    initialStore: { [READ_LATER_STORAGE_KEY]: initialState },
    failTree: 'bookmark tree unavailable'
  })
  const warns = captureConsoleWarns()
  try {
    await assert.rejects(
      () => savePopupReadLaterItemAsBookmark(unsaved, { ready: false, bookmarks: [] }),
      /bookmark tree unavailable/
    )
    assert.equal(failTreeEnv.createdBookmarks.length, 0)
    assert.ok(warns.messages.some((args) => String(args[0]).includes('[Curator]')))
  } finally {
    warns.restore()
    failTreeEnv.restore()
  }
})

test('in-flight refreshPopupReadLaterStore does not overwrite newer local mutation or storage.onChanged state', async () => {
  resetPopupReadLaterStoreForTest()
  const prevChrome = (globalThis as { chrome?: unknown }).chrome
  const staleItem = makeItem({ id: 'rl-stale', url: 'https://stale.example.com/1', title: 'Stale', readAt: null })
  const pushedItem = makeItem({ id: 'rl-pushed', url: 'https://pushed.example.com/2', title: 'Pushed', readAt: null })
  const store: Record<string, unknown> = {
    [READ_LATER_STORAGE_KEY]: { version: 1, updatedAt: 1000, items: [staleItem] }
  }
  const listeners = new Set<(changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void>()
  const deferredGets: Array<() => void> = []
  let deferNextGet = true

  ;(globalThis as { chrome?: unknown }).chrome = {
    runtime: {},
    storage: {
      local: {
        get: (keys: string[], cb: (items: Record<string, unknown>) => void) => {
          const snapshot: Record<string, unknown> = {}
          for (const key of keys) {
            if (key in store) snapshot[key] = structuredClone(store[key])
          }
          if (deferNextGet) {
            deferNextGet = false
            deferredGets.push(() => cb(snapshot))
            return
          }
          cb(snapshot)
        },
        set: (items: Record<string, unknown>, cb: () => void) => {
          Object.assign(store, structuredClone(items))
          cb()
        }
      },
      onChanged: {
        addListener: (fn: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void) => {
          listeners.add(fn)
        },
        removeListener: (fn: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void) => {
          listeners.delete(fn)
        }
      }
    }
  }

  try {
    // Case 1: in-flight refresh vs local mutation
    const pendingRefresh1 = refreshPopupReadLaterStore()
    assert.equal(deferredGets.length, 1)
    await togglePopupReadLaterItemDone('rl-stale')
    assert.notEqual(
      getPopupReadLaterStoreSnapshot().items.find((item) => item.id === 'rl-stale')?.readAt,
      null
    )
    deferredGets.shift()!()
    await pendingRefresh1
    assert.notEqual(
      getPopupReadLaterStoreSnapshot().items.find((item) => item.id === 'rl-stale')?.readAt,
      null,
      'stale in-flight refresh must not revert toggled item to unread'
    )

    // Case 2: in-flight refresh vs storage.onChanged push
    const release = retainPopupReadLaterSubscription()
    try {
      deferNextGet = true
      const pendingRefresh2 = refreshPopupReadLaterStore()
      assert.equal(deferredGets.length, 1)
      const nextState: ReadLaterState = { version: 1, updatedAt: 2000, items: [pushedItem] }
      store[READ_LATER_STORAGE_KEY] = nextState
      for (const listener of listeners) {
        listener({ [READ_LATER_STORAGE_KEY]: { newValue: nextState } }, 'local')
      }
      assert.deepEqual(getPopupReadLaterStoreSnapshot().items.map((item) => item.id), ['rl-pushed'])
      deferredGets.shift()!()
      await pendingRefresh2
      assert.deepEqual(
        getPopupReadLaterStoreSnapshot().items.map((item) => item.id),
        ['rl-pushed'],
        'stale in-flight refresh must not overwrite storage.onChanged push'
      )
    } finally {
      release()
    }
  } finally {
    if (prevChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome
    } else {
      ;(globalThis as { chrome?: unknown }).chrome = prevChrome
    }
    resetPopupReadLaterStoreForTest()
  }
})
