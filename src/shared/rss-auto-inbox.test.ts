import assert from 'node:assert/strict'
import test from 'node:test'
import {
  addRssFeedSubscription,
  matchesRssKeywordFilter,
  normalizeRssFeedsState,
  parseRssKeywordFilter,
  recordRssAutoCollectedItems,
  updateRssFeedAutomation,
  type RssFeedItem,
  type RssFeedsState
} from './rss-feed.js'
import {
  buildCanonicalRssUrlKey,
  runRssAutoInboxSync,
  selectNewRssItemsForAutoInbox
} from './rss-auto-inbox.js'

test('RSS keyword filter and automation fields normalize cleanly while preserving backwards compatibility', () => {
  const base = normalizeRssFeedsState(null)
  assert.equal('autoCollectedItemIds' in base, false)

  const added = addRssFeedSubscription(base, { url: 'https://example.org/rss.xml', title: 'Tech Blog' }, 1000)
  assert.equal(added.ok, true)
  if (!added.ok) return

  const updated = updateRssFeedAutomation(
    added.state,
    added.feed.id,
    { autoCaptureToInbox: true, keywordFilter: 'AI, 本地优先，Rust', autoAddToReadLater: true },
    2000
  )
  assert.equal(updated.changed, true)
  assert.equal(updated.feed?.autoCaptureToInbox, true)
  assert.equal(updated.feed?.autoAddToReadLater, true)
  assert.deepEqual(parseRssKeywordFilter(updated.feed?.keywordFilter), ['ai', '本地优先', 'rust'])

  const normalized = normalizeRssFeedsState(updated.state)
  assert.equal(normalized.feeds[0].autoCaptureToInbox, true)
  assert.equal(normalized.feeds[0].keywordFilter, 'AI, 本地优先，Rust')
  assert.equal(normalized.feeds[0].autoAddToReadLater, true)

  assert.equal(matchesRssKeywordFilter({ title: '本地优先架构实践', summary: '' }, 'AI, 本地优先'), true)
  assert.equal(matchesRssKeywordFilter({ title: '今日天气预报', summary: '晴转多云' }, 'AI, 本地优先'), false)
  assert.equal(matchesRssKeywordFilter({ title: '任意标题', summary: '' }, ''), true)
})

test('selectNewRssItemsForAutoInbox deduplicates collected items, existing bookmarks, and filters by keyword', () => {
  const items: RssFeedItem[] = [
    { id: 'f1:1', feedId: 'f1', feedTitle: 'Blog', title: 'Already collected AI article', url: 'https://example.org/a1', summary: '', publishedAt: 10 },
    { id: 'f1:2', feedId: 'f1', feedTitle: 'Blog', title: 'Already bookmarked AI guide', url: 'https://example.org/a2?utm_source=rss', summary: '', publishedAt: 9 },
    { id: 'f1:3', feedId: 'f1', feedTitle: 'Blog', title: 'Cooking recipe', url: 'https://example.org/a3', summary: 'pasta', publishedAt: 8 },
    { id: 'f1:4', feedId: 'f1', feedTitle: 'Blog', title: 'Local-first AI tools', url: 'https://example.org/a4', summary: 'bookmark manager', publishedAt: 7 }
  ]

  const res = selectNewRssItemsForAutoInbox({
    feed: {
      id: 'f1',
      url: 'https://example.org/rss.xml',
      title: 'Blog',
      siteUrl: 'https://example.org',
      addedAt: 1,
      autoCaptureToInbox: true,
      keywordFilter: 'AI'
    },
    items,
    collectedItemIds: new Set(['f1:1']),
    existingBookmarkUrlKeys: new Set([buildCanonicalRssUrlKey('https://example.org/a2')]),
    limit: 5
  })

  assert.equal(res.selected.length, 1)
  assert.equal(res.selected[0].id, 'f1:4')
  assert.equal(res.skippedDuplicateCount, 2)
  assert.equal(res.skippedFilterCount, 1)
})

test('runRssAutoInboxSync captures matching new articles, adds read-later, and records collected IDs', async () => {
  let state: RssFeedsState = normalizeRssFeedsState({
    version: 1,
    updatedAt: 100,
    refreshMinutes: 30,
    feeds: [
      {
        id: 'feed-tech',
        url: 'https://blog.example.org/feed.xml',
        title: 'Tech Blog',
        siteUrl: 'https://blog.example.org',
        addedAt: 100,
        autoCaptureToInbox: true,
        keywordFilter: 'Curator, 本地优先',
        autoAddToReadLater: true
      }
    ],
    readItemIds: []
  })

  const capturedUrls: string[] = []
  const readLaterUrls: string[] = []

  const run = await runRssAutoInboxSync(
    { interactive: false },
    {
      loadState: async () => state,
      mutateState: async (updater) => {
        const out = updater(state)
        state = normalizeRssFeedsState(out.nextState)
        return { state, result: out.result }
      },
      saveCacheEntry: async () => ({ version: 1, entries: {} }),
      hasOriginPermission: async () => true,
      getBookmarkTree: async () => [{ id: '0', title: '', syncing: false, children: [] }],
      fetchFeed: async () => ({
        ok: true,
        document: {
          format: 'rss',
          title: 'Tech Blog',
          siteUrl: 'https://blog.example.org',
          items: [
            {
              id: 'feed-tech:post-1',
              title: '本地优先书签管理器设计',
              url: 'https://blog.example.org/local-first',
              summary: '深度复盘',
              publishedAt: 500
            },
            {
              id: 'feed-tech:post-2',
              title: '无关新闻',
              url: 'https://blog.example.org/other',
              summary: 'misc',
              publishedAt: 400
            }
          ]
        }
      }),
      captureToInbox: async ({ url }) => {
        capturedUrls.push(url)
        return { ok: true }
      },
      addToReadLater: async ({ url }) => {
        readLaterUrls.push(url)
      }
    }
  )

  assert.equal(run.checkedFeeds, 1)
  assert.equal(run.addedCount, 1)
  assert.equal(run.skippedFilterCount, 1)
  assert.deepEqual(capturedUrls, ['https://blog.example.org/local-first'])
  assert.deepEqual(readLaterUrls, ['https://blog.example.org/local-first'])
  assert.deepEqual(state.autoCollectedItemIds, ['feed-tech:post-1'])

  const recordedAgain = recordRssAutoCollectedItems(state, ['feed-tech:post-1', 'feed-tech:post-3'], 999)
  assert.deepEqual(recordedAgain.autoCollectedItemIds, ['feed-tech:post-3', 'feed-tech:post-1'])
})

test('runRssAutoInboxSync reuses cached ETag on 304 Not Modified and respects active Retry-After backoff', async () => {
  const state: RssFeedsState = normalizeRssFeedsState({
    version: 1,
    updatedAt: 100,
    refreshMinutes: 30,
    feeds: [
      {
        id: 'feed-304',
        url: 'https://a.example.org/feed.xml',
        title: 'Feed A',
        siteUrl: 'https://a.example.org',
        addedAt: 100,
        autoCaptureToInbox: true
      },
      {
        id: 'feed-backoff',
        url: 'https://b.example.org/feed.xml',
        title: 'Feed B',
        siteUrl: 'https://b.example.org',
        addedAt: 100,
        autoCaptureToInbox: true
      }
    ],
    readItemIds: []
  })
  const feedAId = state.feeds[0].id
  const feedBId = state.feeds[1].id
  const fetchedCalls: Array<{ url: string; etag?: string }> = []
  let saved304Cache = false

  const run = await runRssAutoInboxSync(
    { interactive: false },
    {
      loadState: async () => state,
      loadCacheState: async () => ({
        version: 1,
        entries: {
          [feedAId]: {
            feedId: feedAId,
            feedTitle: 'Feed A',
            siteUrl: 'https://a.example.org',
            fetchedAt: 1000,
            items: [],
            error: '',
            etag: '"etag-a"'
          },
          [feedBId]: {
            feedId: feedBId,
            feedTitle: 'Feed B',
            siteUrl: 'https://b.example.org',
            fetchedAt: 1000,
            items: [],
            error: 'HTTP 429',
            retryAfterAt: Date.now() + 60_000
          }
        }
      }),
      saveCacheEntry: async (entry) => {
        if (entry.feedId === feedAId && entry.etag === '"etag-a"') {
          saved304Cache = true
        }
        return { version: 1, entries: { [entry.feedId]: entry } }
      },
      hasOriginPermission: async () => true,
      getBookmarkTree: async () => [{ id: '0', title: '', syncing: false, children: [] }],
      fetchFeed: async (url, opts) => {
        fetchedCalls.push({ url, etag: opts?.etag })
        return { ok: true, notModified: true, etag: opts?.etag }
      }
    }
  )

  assert.equal(run.checkedFeeds, 1, 'Feed B in active Retry-After backoff should be skipped')
  assert.deepEqual(fetchedCalls, [{ url: 'https://a.example.org/feed.xml', etag: '"etag-a"' }])
  assert.equal(saved304Cache, true, '304 Not Modified should refresh cache timestamp while keeping etag')
})
