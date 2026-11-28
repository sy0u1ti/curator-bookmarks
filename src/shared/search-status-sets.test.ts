import test from 'node:test'
import assert from 'node:assert/strict'
import { indexBookmarkForSearch, searchBookmarks, type PopupSearchBookmark } from '../popup/search.js'
import {
  buildSelectedGroupTitle,
  executeSelectedBookmarksGroupOpen,
  planSelectedBookmarksGroupOpen
} from '../popup/popup-batch-open.js'
import { normalizeBookmarkTagRecord } from './bookmark-tags.js'
import { matchesParsedSearchQuery, parseSearchQuery, removeSearchChipFromQuery } from './search-query.js'
import {
  bookmarkHasHighlightClips,
  buildBookmarkSearchStatusSetsFromRaw,
  collectBrokenBookmarkIds,
  collectCanonicalDuplicateBookmarkIds,
  collectReminderBookmarkIds,
  collectSnapshotBookmarkIds,
  queryUsesStatusSetsFilter,
  toggleSearchHasFilterInQuery
} from './search-status-sets.js'
import type { BookmarkRecord } from './types.js'

function makeBookmark(id: string, title: string, url: string): BookmarkRecord {
  const host = new URL(url).hostname.replace(/^www\./, '')
  return {
    id,
    title,
    url,
    displayUrl: url.replace(/^https?:\/\//, ''),
    domain: host,
    normalizedTitle: title.toLowerCase(),
    normalizedUrl: url.toLowerCase(),
    path: '书签栏 / 测试',
    ancestorIds: ['1'],
    parentId: '1',
    index: 0,
    dateAdded: 1700000000000,
    duplicateKey: url.toLowerCase()
  }
}

test('search-query parses 5 asset/health filters with English/Chinese aliases and negated exclusions', () => {
  const cases: Array<[string, string, string]> = [
    ['has:snapshot', 'snapshot', '有快照'],
    ['has:快照', 'snapshot', '有快照'],
    ['has:highlights', 'highlights', '有摘录'],
    ['has:摘录', 'highlights', '有摘录'],
    ['has:reminder', 'reminder', '有提醒'],
    ['has:提醒', 'reminder', '有提醒'],
    ['is:duplicate', 'duplicate', '重复项'],
    ['is:重复', 'duplicate', '重复项'],
    ['is:broken', 'broken', '失效链接'],
    ['is:死链', 'broken', '失效链接']
  ]
  for (const [raw, expectedFilter, expectedLabel] of cases) {
    const parsed = parseSearchQuery(raw)
    assert.deepEqual(parsed.hasFilters, [expectedFilter], raw)
    assert.deepEqual(parsed.chips, [{ kind: 'has', label: expectedLabel, value: expectedFilter }], raw)
  }

  const excluded = parseSearchQuery('-is:broken -has:highlights')
  assert.deepEqual(excluded.excludedHasFilters, ['broken', 'highlights'])
  assert.equal(queryUsesStatusSetsFilter(excluded), true)
  assert.equal(queryUsesStatusSetsFilter(parseSearchQuery('has:highlights')), false)
})

test('has:highlights strictly isolates highlight clips from plain notes', () => {
  const plainNote = '这是普通手写笔记，没有划词引用'
  const clipNote = '> 这是网页划词摘录原文\nhttps://clip.example.com/#:~:text=clip\n\n附带随手记'

  assert.equal(bookmarkHasHighlightClips(plainNote), false)
  assert.equal(bookmarkHasHighlightClips(clipNote), true)

  const hlQuery = parseSearchQuery('has:highlights')
  const noHlQuery = parseSearchQuery('-has:highlights')
  assert.equal(matchesParsedSearchQuery(hlQuery, { searchText: '', notes: plainNote }), false)
  assert.equal(matchesParsedSearchQuery(hlQuery, { searchText: '', notes: clipNote }), true)
  assert.equal(matchesParsedSearchQuery(noHlQuery, { searchText: '', notes: plainNote }), true)
  assert.equal(matchesParsedSearchQuery(noHlQuery, { searchText: '', notes: clipNote }), false)

  const bmPlain = indexBookmarkForSearch(
    makeBookmark('b-plain', 'Plain Note', 'https://plain.example.com/'),
    normalizeBookmarkTagRecord({
      bookmarkId: 'b-plain',
      url: 'https://plain.example.com/',
      title: 'Plain Note',
      notes: plainNote,
      source: 'manual',
      updatedAt: 1795500000000
    })
  )
  const bmClip = indexBookmarkForSearch(
    makeBookmark('b-clip', 'Clip Note', 'https://clip.example.com/'),
    normalizeBookmarkTagRecord({
      bookmarkId: 'b-clip',
      url: 'https://clip.example.com/',
      title: 'Clip Note',
      notes: clipNote,
      source: 'manual',
      updatedAt: 1795500000000
    })
  )
  assert.deepEqual(
    searchBookmarks('has:highlights', [bmPlain, bmClip]).map((item) => item.id),
    ['b-clip']
  )
  assert.deepEqual(
    searchBookmarks('has:notes', [bmPlain, bmClip]).map((item) => item.id).sort(),
    ['b-clip', 'b-plain']
  )
  assert.deepEqual(
    searchBookmarks('-has:highlights', [bmPlain, bmClip]).map((item) => item.id),
    ['b-plain']
  )
})

test('search-status-sets derives canonical duplicates, snapshots, active reminders, and broken links accurately', () => {
  const bookmarks = [
    { id: '1', url: 'https://dup.example.com/docs?utm_source=x&fbclid=123' },
    { id: '2', url: 'https://dup.example.com/docs' },
    { id: '3', url: 'https://snap.example.com/article' },
    { id: '4', url: 'https://rem.example.com/read' },
    { id: '5', url: 'https://broken.example.com/404' },
    { id: '6', url: 'https://recovered.example.com/ok' }
  ]

  const dupIds = collectCanonicalDuplicateBookmarkIds(bookmarks)
  assert.deepEqual([...dupIds].sort(), ['1', '2'])

  const snapIds = collectSnapshotBookmarkIds(
    {
      version: 1,
      updatedAt: 10,
      records: {
        '3': {
          snapshotId: 'snap-3',
          bookmarkId: '3',
          url: 'https://snap.example.com/article',
          title: 'Article',
          summary: 'Summary',
          headings: [],
          canonicalUrl: '',
          finalUrl: '',
          contentType: 'article',
          source: 'page',
          extractionStatus: 'ok',
          extractedAt: 10,
          hasFullText: true,
          fullTextBytes: 100,
          fullTextStorage: 'local',
          warnings: []
        }
      }
    },
    bookmarks
  )
  assert.deepEqual([...snapIds], ['3'])

  const remIds = collectReminderBookmarkIds(
    {
      version: 1,
      updatedAt: 10,
      items: [
        { id: 'r1', title: 'Read later', url: 'https://rem.example.com/read?utm_medium=email', remindAt: 1795600000000, status: 'pending', createdAt: 1795500000000, updatedAt: 1795500000000 },
        { id: 'r2', bookmarkId: '3', title: 'Done', url: 'https://snap.example.com/article', remindAt: 1795590000000, status: 'done', createdAt: 1795500000000, updatedAt: 1795500000000 }
      ]
    },
    bookmarks
  )
  assert.deepEqual([...remIds], ['4'])

  const brokenIds = collectBrokenBookmarkIds({
    version: 2,
    runs: [
      {
        runId: 'old',
        completedAt: 100,
        results: [{ id: '1', status: 'failed' }]
      },
      {
        runId: 'latest',
        completedAt: 200,
        results: [
          { id: '5', url: bookmarks[4].url, status: 'failed' },
          { id: '6', url: bookmarks[5].url, status: 'failed' },
          { id: '4', url: bookmarks[3].url, status: 'review' }
        ],
        recoveredResults: [{ id: '6', url: bookmarks[5].url, status: 'failed' }]
      }
    ]
  }, undefined, bookmarks)
  assert.deepEqual([...brokenIds], ['5'])

  const sets = buildBookmarkSearchStatusSetsFromRaw({
    bookmarks,
    snapshotIndex: { version: 1, updatedAt: 1, records: { '3': { snapshotId: 's3', bookmarkId: '3', url: 'https://snap.example.com/article' } } },
    remindersState: { version: 1, updatedAt: 1, items: [{ id: 'r1', bookmarkId: '4', title: 'R', url: 'https://rem.example.com/read', remindAt: 1795600000000, status: 'pending', createdAt: 1795500000000, updatedAt: 1795500000000 }] },
    detectionHistory: { version: 2, runs: [{ runId: 'r', completedAt: 200, results: [{ id: '5', url: bookmarks[4].url, status: 'failed' }] }] }
  })

  const indexed: PopupSearchBookmark[] = bookmarks.map((b) => {
    const item = indexBookmarkForSearch(makeBookmark(b.id, `Item ${b.id}`, b.url))
    item.hasSnapshot = sets.snapshotIds.has(b.id)
    item.hasReminder = sets.reminderIds.has(b.id)
    item.isDuplicate = sets.duplicateIds.has(b.id)
    item.isBroken = sets.brokenIds.has(b.id)
    return item
  })

  assert.deepEqual(searchBookmarks('has:snapshot', indexed).map((i) => i.id), ['3'])
  assert.deepEqual(searchBookmarks('has:reminder', indexed).map((i) => i.id), ['4'])
  assert.deepEqual(searchBookmarks('is:duplicate', indexed).map((i) => i.id).sort(), ['1', '2'])
  assert.deepEqual(searchBookmarks('is:broken', indexed).map((i) => i.id), ['5'])
  assert.deepEqual(searchBookmarks('-is:broken', indexed).map((i) => i.id).sort(), ['1', '2', '3', '4', '6'])
})

test('popup-batch-open guards >25 tabs behind confirmation and surfaces group API fallback errors', async () => {
  const many = Array.from({ length: 26 }, (_, idx) => ({
    id: String(idx + 1),
    title: `Page ${idx + 1}`,
    url: `https://example.com/p/${idx + 1}`
  }))
  const plan = planSelectedBookmarksGroupOpen(many)
  assert.equal(plan.requiresConfirmation, true)
  assert.equal(plan.maxTabs, 25)
  assert.equal(buildSelectedGroupTitle('is:duplicate', 26), 'is:duplicate')

  let createdCount = 0
  const pendingResult = await executeSelectedBookmarksGroupOpen(
    { bookmarks: many, groupTitle: 'Test' },
    {
      openTabsDeps: {
        createTab: async () => ({ id: ++createdCount })
      }
    }
  )
  assert.equal(pendingResult.status, 'confirm-required')
  assert.equal(createdCount, 0)

  const confirmedResult = await executeSelectedBookmarksGroupOpen(
    { bookmarks: many, groupTitle: 'Test', allowOverLimit: true },
    {
      openTabsDeps: {
        createTab: async () => ({ id: ++createdCount }),
        groupTabs: async () => {
          throw new Error('tabGroups denied')
        }
      }
    }
  )
  assert.equal(confirmedResult.status, 'opened')
  assert.equal(confirmedResult.openedCount, 26)
  assert.equal(confirmedResult.grouped, false)
  assert.match(confirmedResult.groupError, /tabGroups denied/)
})

test('toggleSearchHasFilterInQuery clears synonym and split-token status filters while keeping exclusions and quotes', () => {
  assert.equal(toggleSearchHasFilterInQuery('has:broken', 'broken', 'is:broken'), '')
  assert.equal(toggleSearchHasFilterInQuery('react is:死链', 'broken', 'is:broken'), 'react')
  assert.equal(toggleSearchHasFilterInQuery('has: 快照 -is:broken', 'snapshot', 'has:snapshot'), '-is:broken')
  assert.equal(toggleSearchHasFilterInQuery('"has:broken" is:broken', 'broken', 'is:broken'), '"has:broken"')
  assert.equal(toggleSearchHasFilterInQuery('react', 'broken', 'is:broken'), 'react is:broken')
})

test('popup-batch-open production Chrome path preserves real chrome.tabs.group runtime.lastError message', async () => {
  const prevChrome = (globalThis as { chrome?: unknown }).chrome
  let nextId = 500
  const fakeRuntime: { lastError?: { message: string } } = {}
  ;(globalThis as { chrome?: unknown }).chrome = {
    runtime: fakeRuntime,
    tabs: {
      create: async ({ url }: { url: string }) => ({ id: ++nextId, url }),
      group: (_opts: { tabIds: number[] }, cb: (groupId: number) => void) => {
        fakeRuntime.lastError = { message: 'Tabs cannot be edited right now' }
        cb(-1)
        delete fakeRuntime.lastError
      }
    }
  }
  try {
    const result = await executeSelectedBookmarksGroupOpen({
      bookmarks: [
        { id: '1', title: 'A', url: 'https://a.example.com' },
        { id: '2', title: 'B', url: 'https://b.example.com' }
      ],
      groupTitle: '已选 2 项'
    })
    assert.equal(result.status, 'opened')
    assert.equal(result.openedCount, 2)
    assert.equal(result.grouped, false)
    assert.equal(result.groupError, 'Tabs cannot be edited right now')
  } finally {
    if (prevChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome
    } else {
      ;(globalThis as { chrome?: unknown }).chrome = prevChrome
    }
  }
})

test('has:read-later supports aliases, exclusions, chip removal, status set matching, and popup search', () => {
  for (const [raw, expectedFilter] of [
    ['has:read-later', 'read-later'],
    ['has:readlater', 'read-later'],
    ['has:reading', 'read-later'],
    ['has:稍后阅读', 'read-later'],
    ['状态:待读', 'read-later']
  ] as const) {
    const parsed = parseSearchQuery(raw)
    assert.deepEqual(parsed.hasFilters, [expectedFilter], raw)
    assert.deepEqual(parsed.chips, [{ kind: 'has', label: '稍后阅读', value: 'read-later' }], raw)
    assert.equal(queryUsesStatusSetsFilter(parsed), true, raw)
  }

  const excluded = parseSearchQuery('-has:read-later')
  assert.deepEqual(excluded.excludedHasFilters, ['read-later'])
  assert.deepEqual(excluded.chips, [{ kind: 'exclude', label: '排除：稍后阅读', value: 'has:read-later' }])
  assert.equal(queryUsesStatusSetsFilter(excluded), true)

  assert.equal(toggleSearchHasFilterInQuery('react 状态:待读', 'read-later', 'has:read-later'), 'react')
  assert.equal(toggleSearchHasFilterInQuery('react', 'read-later', 'has:read-later'), 'react has:read-later')
  assert.equal(removeSearchChipFromQuery('react has:read-later', 0), 'react')
  assert.equal(removeSearchChipFromQuery('react -has:read-later', 0), 'react')

  const b1 = makeBookmark('b1', 'Tracked Guide', 'https://guide.example.com/post?id=9')
  const b2 = makeBookmark('b2', 'Bound By Id', 'https://bound.example.com/new-path')
  const b3 = makeBookmark('b3', 'Already Completed', 'https://done.example.com/post')
  const b4 = makeBookmark('b4', 'Normal Bookmark', 'https://plain.example.com/')

  const sets = buildBookmarkSearchStatusSetsFromRaw({
    bookmarks: [b1, b2, b3, b4],
    readLaterState: {
      version: 1,
      updatedAt: 100,
      items: [
        {
          id: 'rl-1',
          url: 'https://guide.example.com/post?id=9&utm_source=newsletter',
          title: 'Tracked Guide',
          host: 'guide.example.com',
          addedAt: 10,
          readAt: null
        },
        {
          id: 'rl-2',
          url: 'https://bound.example.com/old-path',
          title: 'Bound By Id',
          host: 'bound.example.com',
          addedAt: 20,
          readAt: null,
          bookmarkId: 'b2'
        },
        {
          id: 'rl-3',
          url: 'https://done.example.com/post',
          title: 'Already Completed',
          host: 'done.example.com',
          addedAt: 30,
          readAt: 40,
          bookmarkId: 'b3'
        }
      ]
    }
  })

  assert.deepEqual([...sets.readLaterIds].sort(), ['b1', 'b2'])

  const indexed: PopupSearchBookmark[] = [b1, b2, b3, b4].map((bookmark) => {
    const item = indexBookmarkForSearch(bookmark)
    item.inReadLater = sets.readLaterIds.has(bookmark.id)
    return item
  })

  const hits = searchBookmarks('has:read-later', indexed)
  assert.deepEqual(hits.map((item) => item.id).sort(), ['b1', 'b2'])
  assert.ok(hits[0].matchReasons.includes('筛选：稍后阅读'))

  const negatedHits = searchBookmarks('-has:read-later', indexed)
  assert.deepEqual(negatedHits.map((item) => item.id).sort(), ['b3', 'b4'])
  assert.ok(negatedHits[0].matchReasons.includes('排除：稍后阅读'))
})
