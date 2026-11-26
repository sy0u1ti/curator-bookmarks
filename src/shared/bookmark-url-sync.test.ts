import { IDBFactory } from 'fake-indexeddb'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { applyBookmarkWaybackReplacement, undoBookmarkWaybackReplacement } from './bookmark-broken-rescue.js'
import { BOOKMARK_REMINDERS_STORAGE_KEY, loadBookmarkRemindersState } from './bookmark-reminders.js'
import { __resetBookmarkTagRepositoryForTest, loadBookmarkTagIndex } from './bookmark-tags.js'
import {
  isSameSitePathAfterTrackingCleanup,
  rollbackBookmarkUrlSync,
  syncBookmarkUrlChanges
} from './bookmark-url-sync.js'
import { STORAGE_KEYS } from './constants.js'
import { loadContentSnapshotIndex } from './content-snapshot-search.js'
import { buildContentSnapshotFullTextMap } from './content-snapshots.js'
import { READ_LATER_STORAGE_KEY, loadReadLaterStateDetailed } from './read-later.js'
import { isSearchContentForBookmark } from './search/content-identity.js'
import { collectReadLaterBookmarkIds, collectReminderBookmarkIds, collectSnapshotBookmarkIds } from './search-status-sets.js'
import { applyBulkUrlReplace, undoBulkUrlReplace } from './url-bulk-replace.js'
import { runAutoCleanOnBookmarkCreated } from '../service-worker/auto-routing.js'

interface MockEnv {
  store: Record<string, unknown>
  bookmarks: Map<string, { id: string; title: string; url: string }>
  setStorageError: (msg: string) => void
  restore: () => void
}

function installMockChrome(initialUrl: string, bookmarkId = 'bm-1'): MockEnv {
  const prevChrome = (globalThis as { chrome?: unknown }).chrome
  const prevIndexedDb = (globalThis as { indexedDB?: unknown }).indexedDB
  ;(globalThis as { indexedDB?: unknown }).indexedDB = new IDBFactory()
  let writeError = ''
  const bookmarks = new Map<string, { id: string; title: string; url: string }>([
    [bookmarkId, { id: bookmarkId, title: 'Design Guide', url: initialUrl }]
  ])
  const remindAt = Date.UTC(2027, 4, 15, 9, 0, 0)
  const store: Record<string, unknown> = {
    [STORAGE_KEYS.bookmarkTagIndex]: {
      version: 1,
      updatedAt: 1000,
      records: {
        [bookmarkId]: {
          bookmarkId,
          url: initialUrl,
          normalizedUrl: initialUrl,
          title: 'Design Guide',
          path: '书签栏 / 技术',
          tags: ['architecture', 'ai'],
          manualTags: ['architecture'],
          aiTags: ['ai'],
          notes: 'Original note',
          aliases: [],
          updatedAt: 1000
        }
      }
    },
    [STORAGE_KEYS.contentSnapshotIndex]: {
      version: 1,
      updatedAt: 1000,
      records: {
        [bookmarkId]: {
          snapshotId: 'snap-1',
          bookmarkId,
          url: initialUrl,
          title: 'Design Guide',
          summary: 'Deep dive into local-first sync',
          headings: ['Overview', 'Transactions'],
          canonicalUrl: initialUrl,
          finalUrl: initialUrl,
          contentType: '文章',
          source: 'direct-fetch',
          extractionStatus: 'ok',
          extractedAt: 1000,
          hasFullText: true,
          fullTextBytes: 120,
          fullTextStorage: 'local',
          fullText: 'Full offline content body',
          warnings: []
        }
      }
    },
    [BOOKMARK_REMINDERS_STORAGE_KEY]: {
      version: 1,
      updatedAt: 1000,
      items: [
        {
          id: 'rem-1',
          bookmarkId,
          url: initialUrl,
          title: 'Design Guide',
          note: 'Review tomorrow',
          remindAt,
          status: 'pending',
          notifiedAt: 1700000000000,
          completedAt: null,
          createdAt: 1000,
          updatedAt: 1000
        }
      ]
    },
    [READ_LATER_STORAGE_KEY]: {
      version: 1,
      updatedAt: 1000,
      items: [
        {
          id: 'rl-1',
          bookmarkId,
          url: initialUrl,
          title: 'Design Guide',
          host: new URL(initialUrl).hostname,
          addedAt: 1000,
          readAt: null
        }
      ]
    }
  }

  let activeLastError: { message: string } | null = null
  ;(globalThis as { chrome?: unknown }).chrome = {
    runtime: {
      get lastError() {
        return activeLastError
      },
      sendMessage: (_msg: unknown, cb?: (res: unknown) => void) => cb?.({ ok: true })
    },
    storage: {
      local: {
        get: (keys: string | string[] | null, cb: (items: Record<string, unknown>) => void) => {
          if (!keys) return cb({ ...store })
          const list = Array.isArray(keys) ? keys : [keys]
          const out: Record<string, unknown> = {}
          for (const key of list) if (key in store) out[key] = store[key]
          cb(out)
        },
        set: (patch: Record<string, unknown>, cb?: () => void) => {
          if (writeError) {
            activeLastError = { message: writeError }
            cb?.()
            activeLastError = null
            return
          }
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
        cb([{ id: '0', title: '', children: [{ id: '1', title: '书签栏', children: Array.from(bookmarks.values()) }] }]),
      get: (id: string, cb: (nodes: unknown[]) => void) => {
        const hit = bookmarks.get(id)
        cb(hit ? [hit] : [])
      },
      update: (id: string, changes: { url?: string; title?: string }, cb: (node?: unknown) => void) => {
        const hit = bookmarks.get(id)
        if (!hit) { cb(undefined); return }
        if (changes.url) hit.url = changes.url
        if (changes.title) hit.title = changes.title
        cb({ ...hit })
      }
    }
  }
  __resetBookmarkTagRepositoryForTest()

  return {
    store,
    bookmarks,
    setStorageError: (msg: string) => { writeError = msg },
    restore: () => {
      ;(globalThis as { chrome?: unknown }).chrome = prevChrome
      ;(globalThis as { indexedDB?: unknown }).indexedDB = prevIndexedDb
      __resetBookmarkTagRepositoryForTest()
    }
  }
}

test('syncBookmarkUrlChanges and rollback keep tags, snapshots (has:snapshot), reminders, and read-later synchronized across preserve-snapshot flows', async () => {
  const originalUrl = 'https://old.example.com/guide?utm_source=x&id=7'
  const cleanedUrl = 'https://old.example.com/guide?id=7'
  const redirectUrl = 'https://new.example.org/docs/guide'
  const env = installMockChrome(originalUrl)

  try {
    // 1. Tracking param clean + rollback
    const cleanSync = await syncBookmarkUrlChanges(
      [{ bookmarkId: 'bm-1', previousUrl: originalUrl, nextUrl: cleanedUrl }],
      { mode: 'preserve-snapshot', now: 2000 }
    )
    assert.equal(cleanSync.updatedTags, 1)
    assert.equal(cleanSync.updatedSnapshots, 1)
    assert.equal(cleanSync.updatedReminders, 1)
    assert.equal(cleanSync.updatedReadLater, 1)

    const snapIndex = await loadContentSnapshotIndex()
    const tagIndex = await loadBookmarkTagIndex()
    const remState = await loadBookmarkRemindersState()
    const rlState = (await loadReadLaterStateDetailed()).state

    assert.equal(tagIndex.records['bm-1']?.url, cleanedUrl)
    assert.equal(snapIndex.records['bm-1']?.url, cleanedUrl)
    assert.equal(isSearchContentForBookmark({ url: cleanedUrl }, snapIndex.records['bm-1']), true)
    assert.equal(collectSnapshotBookmarkIds(snapIndex, [{ id: 'bm-1', url: cleanedUrl }]).has('bm-1'), true)
    assert.equal(collectReminderBookmarkIds(remState, [{ id: 'bm-1', url: cleanedUrl }]).has('bm-1'), true)
    assert.equal(collectReadLaterBookmarkIds(rlState, [{ id: 'bm-1', url: cleanedUrl }]).has('bm-1'), true)
    const fullTextMap = await buildContentSnapshotFullTextMap(snapIndex)
    assert.match(fullTextMap.get('bm-1') || '', /full offline content body/i)
    assert.equal(remState.items[0]?.url, cleanedUrl)
    assert.equal(remState.items[0]?.remindAt, Date.UTC(2027, 4, 15, 9, 0, 0))
    assert.equal(remState.items[0]?.notifiedAt, 1700000000000)
    assert.equal(rlState.items[0]?.url, cleanedUrl)

    // Rollback restores all 4 stores to originalUrl
    await rollbackBookmarkUrlSync(cleanSync.rollback, { bookmarkIds: ['bm-1'], now: 2500 })
    assert.equal((await loadBookmarkTagIndex()).records['bm-1']?.url, originalUrl)
    assert.equal((await loadContentSnapshotIndex()).records['bm-1']?.url, originalUrl)
    assert.equal((await loadBookmarkRemindersState()).items[0]?.url, originalUrl)
    assert.equal((await loadReadLaterStateDetailed()).state.items[0]?.url, originalUrl)

    // 2. 301 Redirect update updates host in read-later and keeps snapshot matched
    await syncBookmarkUrlChanges(
      [{ bookmarkId: 'bm-1', previousUrl: originalUrl, nextUrl: redirectUrl }],
      { mode: 'preserve-snapshot', now: 3000 }
    )
    assert.equal((await loadContentSnapshotIndex()).records['bm-1']?.url, redirectUrl)
    assert.equal((await loadReadLaterStateDetailed()).state.items[0]?.host, 'new.example.org')
    assert.equal((await loadBookmarkRemindersState()).items[0]?.url, redirectUrl)
  } finally {
    env.restore()
  }
})

test('applyBulkUrlReplace, undoBulkUrlReplace, Wayback rescue + undo, and auto-clean synchronize all four stores and expose write errors', async () => {
  const originalUrl = 'https://legacy.example.com/post?utm_medium=mail'
  const env = installMockChrome(originalUrl)
  const warnings: unknown[][] = []
  const origWarn = console.warn
  console.warn = (...args: unknown[]) => { warnings.push(args) }

  try {
    // 1. Bulk URL replace + undo
    const applied = await applyBulkUrlReplace([
      {
        bookmarkId: 'bm-1',
        title: 'Design Guide',
        folderPath: '书签栏',
        originalUrl,
        nextUrl: 'https://migrated.example.net/post?utm_medium=mail'
      }
    ])
    assert.equal(applied.updated.length, 1)
    assert.equal(applied.syncWarning, undefined)
    assert.equal((await loadContentSnapshotIndex()).records['bm-1']?.url, 'https://migrated.example.net/post?utm_medium=mail')
    assert.equal((await loadBookmarkRemindersState()).items[0]?.url, 'https://migrated.example.net/post?utm_medium=mail')
    assert.equal((await loadReadLaterStateDetailed()).state.items[0]?.host, 'migrated.example.net')

    const undone = await undoBulkUrlReplace(applied.updated, { syncRollback: applied.syncRollback })
    assert.equal(undone.updated.length, 1)
    assert.equal((await loadContentSnapshotIndex()).records['bm-1']?.url, originalUrl)
    assert.equal((await loadBookmarkRemindersState()).items[0]?.url, originalUrl)
    assert.equal((await loadReadLaterStateDetailed()).state.items[0]?.host, 'legacy.example.com')

    // 2. Auto-clean on create syncs auxiliary stores
    const autoCleanRes = await runAutoCleanOnBookmarkCreated(
      { id: 'bm-1', url: originalUrl },
      {
        isEnabled: () => true,
        updateBookmark: async (id, changes) => {
          const hit = env.bookmarks.get(id)
          if (hit) hit.url = changes.url
        }
      }
    )
    assert.equal(autoCleanRes.cleaned, true)
    assert.equal((await loadContentSnapshotIndex()).records['bm-1']?.url, 'https://legacy.example.com/post')
    assert.equal((await loadBookmarkRemindersState()).items[0]?.url, 'https://legacy.example.com/post')

    // 3. Wayback replacement + undo
    const waybackUrl = 'https://web.archive.org/web/20250101000000/https://legacy.example.com/post'
    const wbRes = await applyBookmarkWaybackReplacement({
      bookmarkId: 'bm-1',
      expectedCurrentUrl: 'https://legacy.example.com/post',
      snapshotUrl: waybackUrl,
      snapshotDate: '2025-01-01',
      title: 'Design Guide'
    })
    assert.equal(wbRes.ok, true)
    assert.equal((await loadContentSnapshotIndex()).records['bm-1']?.url, waybackUrl)
    assert.equal((await loadBookmarkRemindersState()).items[0]?.url, waybackUrl)
    assert.equal((await loadReadLaterStateDetailed()).state.items[0]?.host, 'web.archive.org')

    if (wbRes.ok) {
      const wbUndo = await undoBookmarkWaybackReplacement({
        bookmarkId: 'bm-1',
        previousUrl: wbRes.previousUrl || 'https://legacy.example.com/post',
        replacedUrl: wbRes.nextUrl,
        previousNotes: wbRes.previousNotes,
        noteAppended: wbRes.noteAppended,
        urlSyncRollback: wbRes.urlSyncRollback
      })
      assert.equal(wbUndo.ok, true)
      assert.equal((await loadContentSnapshotIndex()).records['bm-1']?.url, 'https://legacy.example.com/post')
      assert.equal((await loadBookmarkRemindersState()).items[0]?.url, 'https://legacy.example.com/post')
      assert.equal((await loadReadLaterStateDetailed()).state.items[0]?.host, 'legacy.example.com')
    }

    // 4. Simulated auxiliary storage write failure exposes explicit warning & [Curator] console.warn
    env.setStorageError('QUOTA_BYTES exceeded')
    const failedSyncReplace = await applyBulkUrlReplace([
      {
        bookmarkId: 'bm-1',
        title: 'Design Guide',
        folderPath: '书签栏',
        originalUrl: 'https://legacy.example.com/post',
        nextUrl: 'https://failed-sync.example.org/post'
      }
    ])
    assert.equal(failedSyncReplace.updated.length, 1)
    assert.match(failedSyncReplace.syncWarning || '', /QUOTA_BYTES exceeded/)
    assert.ok(
      warnings.some((args) => String(args[0] || '').includes('[Curator]')),
      'storage sync failure must emit [Curator] warning log'
    )
  } finally {
    console.warn = origWarn
    env.restore()
  }
})

test('manual-edit syncs snapshot only for same site+path after tracking cleanup and preserves original snapshot on cross-site edit', async () => {
  assert.equal(
    isSameSitePathAfterTrackingCleanup(
      'http://www.docs.example.com/guide/?utm_source=x&id=1',
      'https://docs.example.com/guide?id=1#sec-2'
    ),
    true
  )
  assert.equal(
    isSameSitePathAfterTrackingCleanup(
      'https://docs.example.com/guide?id=1',
      'https://docs.example.com/guide?id=2'
    ),
    false
  )
  assert.equal(
    isSameSitePathAfterTrackingCleanup(
      'https://docs.example.com/guide',
      'https://another-site.org/article'
    ),
    false
  )

  const initialUrl = 'http://docs.example.com/guide?utm_source=newsletter'
  const samePageUrl = 'https://docs.example.com/guide#chapter-2'
  const crossSiteUrl = 'https://other.example.org/different-page'
  const env = installMockChrome(initialUrl)

  try {
    // Same site+path manual edit: syncs all 4 stores
    const sameRes = await syncBookmarkUrlChanges(
      [{ bookmarkId: 'bm-1', previousUrl: initialUrl, nextUrl: samePageUrl }],
      { mode: 'manual-edit', now: 4000 }
    )
    assert.equal(sameRes.updatedTags, 1)
    assert.equal(sameRes.updatedSnapshots, 1)
    assert.equal(sameRes.updatedReminders, 1)
    assert.equal(sameRes.updatedReadLater, 1)
    assert.equal((await loadContentSnapshotIndex()).records['bm-1']?.url, samePageUrl)

    // Cross-site manual edit: updates tags, reminder, read-later, but keeps snapshot on samePageUrl
    const crossRes = await syncBookmarkUrlChanges(
      [{ bookmarkId: 'bm-1', previousUrl: samePageUrl, nextUrl: crossSiteUrl }],
      { mode: 'manual-edit', now: 5000 }
    )
    assert.equal(crossRes.updatedTags, 1)
    assert.equal(crossRes.updatedSnapshots, 0)
    assert.equal(crossRes.updatedReminders, 1)
    assert.equal(crossRes.updatedReadLater, 1)

    const snapAfterCross = (await loadContentSnapshotIndex()).records['bm-1']
    assert.equal(snapAfterCross?.url, samePageUrl)
    assert.equal(isSearchContentForBookmark({ url: crossSiteUrl }, snapAfterCross), false)
    assert.equal((await loadBookmarkRemindersState()).items[0]?.url, crossSiteUrl)
    assert.equal((await loadReadLaterStateDetailed()).state.items[0]?.url, crossSiteUrl)

    // Subsequent edit on the new site must NOT re-attach the stale original snapshot
    const secondEditOnOtherSite = await syncBookmarkUrlChanges(
      [{ bookmarkId: 'bm-1', previousUrl: crossSiteUrl, nextUrl: crossSiteUrl + '#section-2' }],
      { mode: 'manual-edit', now: 5200 }
    )
    assert.equal(secondEditOnOtherSite.updatedSnapshots, 0)
    assert.equal((await loadContentSnapshotIndex()).records['bm-1']?.url, samePageUrl)
    await rollbackBookmarkUrlSync(secondEditOnOtherSite.rollback, { bookmarkIds: ['bm-1'], now: 5300 })

    // Undo cross-site edit restores tags/reminders/read-later and original snapshot matches again
    await rollbackBookmarkUrlSync(crossRes.rollback, { bookmarkIds: ['bm-1'], now: 5500 })
    assert.equal(isSearchContentForBookmark({ url: samePageUrl }, (await loadContentSnapshotIndex()).records['bm-1']), true)
    assert.equal((await loadBookmarkTagIndex()).records['bm-1']?.url, samePageUrl)
    assert.equal((await loadBookmarkRemindersState()).items[0]?.url, samePageUrl)
    assert.equal((await loadReadLaterStateDetailed()).state.items[0]?.url, samePageUrl)
  } finally {
    env.restore()
  }
})

test('R3-1 static contract: bookmark-url-sync stays <= 400 lines and UrlCleanerSection / url-bulk-replace have zero silent URL sync catches', () => {
  const syncSrc = readFileSync('src/shared/bookmark-url-sync.ts', 'utf8')
  const cleanerSrc = readFileSync('src/options/components/UrlCleanerSection.tsx', 'utf8')
  const replaceSrc = readFileSync('src/shared/url-bulk-replace.ts', 'utf8')

  assert.ok(syncSrc.split(/\r?\n/).length <= 400, 'bookmark-url-sync.ts must stay <= 400 lines')
  assert.doesNotMatch(cleanerSrc, /\.catch\(\(\)\s*=>\s*\{\s*\}\)/, 'UrlCleanerSection must not swallow sync errors')
  assert.doesNotMatch(replaceSrc, /\.catch\(\(\)\s*=>\s*\{\s*\}\)/, 'url-bulk-replace must not swallow sync errors')
})
