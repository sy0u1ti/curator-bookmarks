import { IDBFactory } from 'fake-indexeddb'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyBookmarkWaybackReplacement,
  extractBookmarkBrokenDetail,
  queryBookmarkWaybackArchive
} from './bookmark-broken-rescue.js'
import { loadBookmarkTagIndex } from './bookmark-tags.js'
import { STORAGE_KEYS } from './constants.js'
import { resetBookmarkTagRepositoryForTest } from './repositories/tag-repository.js'

test('extractBookmarkBrokenDetail prefers pending failure and respects recoveredResults and URL changes', () => {
  const history = {
    version: 2,
    runs: [
      {
        runId: 'older',
        completedAt: 1000,
        results: [{ id: 'bm-1', url: 'https://old.example/a', status: 'failed', streak: 1 }],
        recoveredResults: []
      },
      {
        runId: 'latest',
        completedAt: 2000,
        results: [
          { id: 'bm-1', url: 'https://dead.example/a', status: 'failed', reason: 'HTTP 404', streak: 3 },
          { id: 'bm-2', url: 'https://dead.example/b', status: 'broken', streak: 2 },
          { id: 'bm-3', url: 'https://recovered.example/c', status: 'failed', streak: 1 }
        ],
        recoveredResults: [{ id: 'bm-3', url: 'https://recovered.example/c', status: 'failed', streak: 1 }]
      }
    ]
  }
  const pending = {
    results: [{ id: 'bm-1', url: 'https://dead.example/a', status: 'failed', statusCode: 410, streak: 4 }]
  }

  const fromPending = extractBookmarkBrokenDetail({
    bookmarkId: 'bm-1',
    url: 'https://dead.example/a',
    detectionHistory: history,
    pendingAvailabilityResults: pending
  })
  assert.equal(fromPending?.source, 'pending')
  assert.equal(fromPending?.reason, 'HTTP 410')
  assert.equal(fromPending?.streak, 4)

  const fromHistory = extractBookmarkBrokenDetail({
    bookmarkId: 'bm-2',
    url: 'https://dead.example/b',
    detectionHistory: history
  })
  assert.equal(fromHistory?.source, 'history')
  assert.equal(fromHistory?.reason, '连续 2 次检测不可达')

  const recovered = extractBookmarkBrokenDetail({
    bookmarkId: 'bm-3',
    url: 'https://recovered.example/c',
    detectionHistory: history
  })
  assert.equal(recovered, null)

  const staleAfterUrlEdit = extractBookmarkBrokenDetail({
    bookmarkId: 'bm-2',
    url: 'https://web.archive.org/web/20240101000000/https://dead.example/b',
    detectionHistory: history
  })
  assert.equal(staleAfterUrlEdit, null)
})

test('queryBookmarkWaybackArchive blocks sensitive/local URLs before requesting permission or network', async () => {
  let permCalled = 0
  let fetchCalled = 0
  const localResult = await queryBookmarkWaybackArchive('http://127.0.0.1:8080/admin', {
    requestPermission: async () => {
      permCalled += 1
      return { ok: true }
    },
    fetchImpl: (async () => {
      fetchCalled += 1
      throw new Error('should not fetch')
    }) as typeof fetch
  })
  assert.equal(localResult.ok, false)
  assert.equal('ineligible' in localResult ? localResult.ineligible : false, true)
  assert.equal(permCalled, 0)
  assert.equal(fetchCalled, 0)

  const deniedResult = await queryBookmarkWaybackArchive('https://dead.example/article', {
    requestPermission: async () => {
      permCalled += 1
      return { ok: false, error: '未授予 archive.org 访问权限，可直接打开时光机日历查看。' }
    },
    fetchImpl: (async () => {
      fetchCalled += 1
      throw new Error('should not fetch')
    }) as typeof fetch
  })
  assert.equal(deniedResult.ok, false)
  assert.equal('permissionDenied' in deniedResult ? deniedResult.permissionDenied : false, true)
  assert.equal(deniedResult.calendarUrl, 'https://web.archive.org/web/*/https://dead.example/article')
  assert.equal(permCalled, 1)
  assert.equal(fetchCalled, 0)

  const foundResult = await queryBookmarkWaybackArchive('https://dead.example/article', {
    requestPermission: async () => ({ ok: true }),
    fetchImpl: (async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        archived_snapshots: {
          closest: {
            available: true,
            status: '200',
            timestamp: '20240510120000',
            url: 'http://web.archive.org/web/20240510120000/https://dead.example/article'
          }
        }
      })
    })) as unknown as typeof fetch
  })
  assert.equal(foundResult.ok, true)
  assert.equal('snapshot' in foundResult && foundResult.snapshot.formattedDate, '2024-05-10')
})

test('applyBookmarkWaybackReplacement updates URL, preserves clips + adds note, writes back recoveredResults, and rolls back on failure', async () => {
  const previousChrome = (globalThis as { chrome?: unknown }).chrome
  const previousIndexedDb = (globalThis as { indexedDB?: unknown }).indexedDB
  ;(globalThis as { indexedDB?: unknown }).indexedDB = new IDBFactory()
  const store: Record<string, unknown> = {
    [STORAGE_KEYS.bookmarkTagIndex]: {
      version: 1,
      updatedAt: 1000,
      records: {
        'bm-dead': {
          bookmarkId: 'bm-dead',
          url: 'https://dead.example/post',
          normalizedUrl: 'https://dead.example/post',
          title: 'Dead Post',
          path: '书签栏',
          tags: ['reading'],
          manualTags: ['reading'],
          notes: '> Preserved quote\nhttps://dead.example/post#:~:text=Preserved',
          aliases: [],
          updatedAt: 1000
        }
      }
    },
    [STORAGE_KEYS.detectionHistory]: {
      version: 2,
      runs: [
        {
          runId: 'run-1',
          completedAt: 5000,
          scope: { key: 'all' },
          results: [{ id: 'bm-dead', title: 'Dead Post', url: 'https://dead.example/post', path: '书签栏', status: 'failed', streak: 2 }],
          newResults: [{ id: 'bm-dead', title: 'Dead Post', url: 'https://dead.example/post', path: '书签栏', status: 'failed', streak: 2 }],
          recoveredResults: [],
          summary: { totalAbnormal: 1, newCount: 1, persistentCount: 0, recoveredCount: 0, reviewCount: 0, failedCount: 1 }
        }
      ]
    },
    [STORAGE_KEYS.pendingAvailabilityResults]: [
      { id: 'bm-dead', url: 'https://dead.example/post', status: 'failed', streak: 2 }
    ]
  }
  let currentUrl = 'https://dead.example/post'
  let failNextUpdate = false

  ;(globalThis as { chrome?: unknown }).chrome = {
    runtime: {
      lastError: null,
      sendMessage: (_msg: unknown, cb?: (res: unknown) => void) => cb?.({ ok: true })
    },
    storage: {
      local: {
        get: (keys: string | string[] | null, cb: (items: Record<string, unknown>) => void) => {
          if (!keys) return cb({ ...store })
          const list = Array.isArray(keys) ? keys : [keys]
          const out: Record<string, unknown> = {}
          for (const key of list) {
            if (key in store) out[key] = store[key]
          }
          cb(out)
        },
        set: (patch: Record<string, unknown>, cb?: () => void) => {
          Object.assign(store, patch)
          cb?.()
        },
        remove: (keys: string | string[], cb?: () => void) => {
          for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key]
          cb?.()
        }
      }
    },
    bookmarks: {
      getTree: (cb: (tree: unknown[]) => void) =>
        cb([{ id: '0', title: '', children: [{ id: '1', title: '书签栏', children: [{ id: 'bm-dead', title: 'Dead Post', url: currentUrl }] }] }]),
      get: (id: string, cb: (nodes: unknown[]) => void) =>
        cb(id === 'bm-dead' ? [{ id: 'bm-dead', title: 'Dead Post', url: currentUrl }] : []),
      update: (id: string, changes: { url?: string }, cb: (node?: unknown) => void) => {
        if (failNextUpdate) {
          ;((globalThis as { chrome: { runtime: { lastError: { message: string } | null } } }).chrome.runtime.lastError) = { message: 'Mock bookmark update failed' }
          cb(undefined)
          ;((globalThis as { chrome: { runtime: { lastError: { message: string } | null } } }).chrome.runtime.lastError) = null
          return
        }
        if (id === 'bm-dead' && changes.url) currentUrl = changes.url
        cb({ id, title: 'Dead Post', url: currentUrl })
      }
    }
  }
  resetBookmarkTagRepositoryForTest()

  try {
    // 1. Failure path rolls back notes and exposes error
    failNextUpdate = true
    const failed = await applyBookmarkWaybackReplacement({
      bookmarkId: 'bm-dead',
      expectedCurrentUrl: 'https://dead.example/post',
      snapshotUrl: 'https://web.archive.org/web/20240510120000/https://dead.example/post',
      snapshotDate: '2024-05-10',
      title: 'Dead Post',
      folderPath: '书签栏',
      source: 'popup'
    })
    assert.equal(failed.ok, false)
    assert.match('error' in failed ? failed.error : '', /Mock bookmark update failed/)
    const rolledBackNotes = (await loadBookmarkTagIndex()).records['bm-dead']?.notes || ''
    assert.equal(rolledBackNotes, '> Preserved quote\nhttps://dead.example/post#:~:text=Preserved')

    // 2. Success path updates bookmark, preserves clip + appends recovery note, updates detectionHistory + pending
    failNextUpdate = false
    const applied = await applyBookmarkWaybackReplacement({
      bookmarkId: 'bm-dead',
      expectedCurrentUrl: 'https://dead.example/post',
      snapshotUrl: 'https://web.archive.org/web/20240510120000/https://dead.example/post',
      snapshotDate: '2024-05-10',
      title: 'Dead Post',
      folderPath: '书签栏',
      source: 'popup'
    })
    assert.equal(applied.ok, true)
    assert.equal(currentUrl, 'https://web.archive.org/web/20240510120000/https://dead.example/post')
    const savedNotes = (await loadBookmarkTagIndex()).records['bm-dead']?.notes || ''
    assert.match(savedNotes, /> Preserved quote/)
    assert.match(savedNotes, /2024-05-10 存档恢复）：https:\/\/dead\.example\/post/)

    const nextHistory = store[STORAGE_KEYS.detectionHistory] as { runs: Array<{ results: unknown[]; recoveredResults: Array<{ id: string }>; summary: { totalAbnormal: number; recoveredCount: number; failedCount: number } }> }
    assert.equal(nextHistory.runs[0].results.length, 0)
    assert.equal(nextHistory.runs[0].recoveredResults[0]?.id, 'bm-dead')
    assert.equal(nextHistory.runs[0].summary.totalAbnormal, 0)
    assert.equal(nextHistory.runs[0].summary.recoveredCount, 1)
    assert.equal(nextHistory.runs[0].summary.failedCount, 0)
    assert.deepEqual(store[STORAGE_KEYS.pendingAvailabilityResults], [])
  } finally {
    ;(globalThis as { chrome?: unknown }).chrome = previousChrome
    ;(globalThis as { indexedDB?: unknown }).indexedDB = previousIndexedDb
    resetBookmarkTagRepositoryForTest()
  }
})
