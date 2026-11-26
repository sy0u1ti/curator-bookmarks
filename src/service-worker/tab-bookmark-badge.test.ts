import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BOOKMARK_BADGE_ENABLED_STORAGE_KEY,
  BOOKMARK_BADGE_TEXT,
  collectNormalizedBookmarkUrlsFromTree,
  createBookmarkedUrlIndex,
  isUrlBookmarked,
  isUrlInBookmarkedSet,
  normalizeUrlForBookmarkMatch,
  resolveBookmarkBadgeEnabled,
  syncTabBookmarkBadge,
  type BookmarkTreeNodeLike,
  type TabBookmarkBadgeTextDetails
} from './tab-bookmark-badge.js'

test('normalizeUrlForBookmarkMatch handles http/https normalization and ignores internal schemes', () => {
  assert.equal(BOOKMARK_BADGE_ENABLED_STORAGE_KEY, 'curatorBookmarkBadgeEnabled')
  assert.equal(resolveBookmarkBadgeEnabled(undefined), true)
  assert.equal(resolveBookmarkBadgeEnabled(true), true)
  assert.equal(resolveBookmarkBadgeEnabled(false), false)

  assert.equal(
    normalizeUrlForBookmarkMatch('HTTPS://Example.COM/#top'),
    'https://example.com'
  )
  assert.equal(
    normalizeUrlForBookmarkMatch('https://example.com/'),
    'https://example.com'
  )
  assert.equal(
    normalizeUrlForBookmarkMatch('https://example.com'),
    'https://example.com'
  )
  assert.equal(
    normalizeUrlForBookmarkMatch('https://EXAMPLE.com/?q=1#section'),
    'https://example.com?q=1'
  )
  assert.equal(
    normalizeUrlForBookmarkMatch('http://Docs.Example.Test:8080/guide/intro#part-2'),
    'http://docs.example.test:8080/guide/intro'
  )

  assert.equal(normalizeUrlForBookmarkMatch('chrome://settings'), '')
  assert.equal(normalizeUrlForBookmarkMatch('about:blank'), '')
  assert.equal(normalizeUrlForBookmarkMatch('edge://extensions'), '')
  assert.equal(normalizeUrlForBookmarkMatch('chrome-extension://abc123/popup.html'), '')
  assert.equal(normalizeUrlForBookmarkMatch('javascript:void(0)'), '')
  assert.equal(normalizeUrlForBookmarkMatch('not-a-url'), '')
})

test('isUrlBookmarked uses exact lookup fast path before trying hash or trailing slash variants', async () => {
  const exactQueries: Array<{ url?: string } | string> = []
  const exactHit = await isUrlBookmarked('https://docs.example.test/api', {
    searchBookmarks: async (query) => {
      exactQueries.push(query)
      return [{ url: 'https://docs.example.test/api' }]
    }
  })
  assert.equal(exactHit, true)
  assert.deepEqual(exactQueries, [{ url: 'https://docs.example.test/api' }])

  const hashQueries: Array<{ url?: string } | string> = []
  const hashHit = await isUrlBookmarked('https://example.test/#section-2', {
    searchBookmarks: async (query) => {
      hashQueries.push(query)
      if (typeof query !== 'string' && query.url === 'https://example.test') {
        return [{ url: 'https://example.test/' }]
      }
      return []
    }
  })
  assert.equal(hashHit, true)
  assert.deepEqual(hashQueries, [
    { url: 'https://example.test/#section-2' },
    { url: 'https://example.test/' },
    { url: 'https://example.test' }
  ])

  const rootSlashQueries: Array<{ url?: string } | string> = []
  const rootSlashHit = await isUrlBookmarked('https://root.example.test', {
    searchBookmarks: async (query) => {
      rootSlashQueries.push(query)
      if (typeof query !== 'string' && query.url === 'https://root.example.test/') {
        return [{ url: 'https://root.example.test/' }]
      }
      return []
    }
  })
  assert.equal(rootSlashHit, true)
  assert.deepEqual(rootSlashQueries, [
    { url: 'https://root.example.test' },
    { url: 'https://root.example.test/' }
  ])

  let internalQueryCount = 0
  const internalResult = await isUrlBookmarked('chrome://extensions', {
    searchBookmarks: async () => {
      internalQueryCount += 1
      return []
    }
  })
  assert.equal(internalResult, false)
  assert.equal(internalQueryCount, 0)
})

test('syncTabBookmarkBadge applies tab-scoped star badge for bookmarked URLs and clears otherwise', async () => {
  const badgeTextCalls: TabBookmarkBadgeTextDetails[] = []
  const badgeBgCalls: Array<{ tabId: number; color: string }> = []
  const badgeTextColorCalls: Array<{ tabId: number; color: string }> = []

  const bookmarkedResult = await syncTabBookmarkBadge(42, 'https://github.com/org/repo', {
    isEnabled: () => true,
    backgroundColor: '#292929',
    textColor: '#ededed',
    searchBookmarks: async () => [{ url: 'https://github.com/org/repo' }],
    setBadgeText: (details) => {
      badgeTextCalls.push(details)
    },
    setBadgeBackgroundColor: (details) => {
      badgeBgCalls.push(details)
    },
    setBadgeTextColor: (details) => {
      badgeTextColorCalls.push(details)
    }
  })

  assert.deepEqual(bookmarkedResult, {
    enabled: true,
    bookmarked: true,
    badgeText: BOOKMARK_BADGE_TEXT,
    applied: true
  })
  assert.equal(badgeTextCalls.length, 1)
  assert.deepEqual(badgeTextCalls[0], { tabId: 42, text: '★' })
  assert.deepEqual(badgeBgCalls, [{ tabId: 42, color: '#292929' }])
  assert.deepEqual(badgeTextColorCalls, [{ tabId: 42, color: '#ededed' }])

  const unbookmarkedResult = await syncTabBookmarkBadge(42, 'https://unbookmarked.example.test', {
    isEnabled: () => true,
    searchBookmarks: async () => [],
    setBadgeText: (details) => {
      badgeTextCalls.push(details)
    },
    setBadgeBackgroundColor: (details) => {
      badgeBgCalls.push(details)
    }
  })

  assert.deepEqual(unbookmarkedResult, {
    enabled: true,
    bookmarked: false,
    badgeText: '',
    applied: true
  })
  assert.deepEqual(badgeTextCalls[1], { tabId: 42 })
  assert.equal(badgeBgCalls.length, 1)

  const internalResult = await syncTabBookmarkBadge(42, 'chrome://settings', {
    isEnabled: () => true,
    searchBookmarks: async () => {
      throw new Error('should not query chrome:// URLs')
    },
    setBadgeText: (details) => {
      badgeTextCalls.push(details)
    }
  })
  assert.deepEqual(internalResult, {
    enabled: true,
    bookmarked: false,
    badgeText: '',
    applied: true
  })
  assert.deepEqual(badgeTextCalls[2], { tabId: 42 })
})

test('syncTabBookmarkBadge yields to active global badges and falls back cleanly without passing null text', async () => {
  const globalCalls: TabBookmarkBadgeTextDetails[] = []
  let searchCalls = 0

  const activeGlobalResult = await syncTabBookmarkBadge(55, 'https://github.com/org/repo', {
    isEnabled: () => true,
    hasActiveGlobalBadge: () => true,
    searchBookmarks: async () => {
      searchCalls += 1
      return [{ url: 'https://github.com/org/repo' }]
    },
    setBadgeText: (details) => {
      globalCalls.push(details)
    },
    setBadgeBackgroundColor: () => {
      throw new Error('should not set background color while global badge is active')
    }
  })

  assert.deepEqual(activeGlobalResult, {
    enabled: true,
    bookmarked: false,
    badgeText: '',
    applied: true
  })
  assert.equal(searchCalls, 0)
  assert.deepEqual(globalCalls, [{ tabId: 55 }])

  const fallbackCalls: TabBookmarkBadgeTextDetails[] = []
  const fallbackResult = await syncTabBookmarkBadge(56, 'https://unbookmarked.example.test', {
    isEnabled: () => true,
    searchBookmarks: async () => [],
    setBadgeText: (details) => {
      fallbackCalls.push(details)
      if (!('text' in details)) {
        throw new Error('omitted text unsupported')
      }
    }
  })

  assert.deepEqual(fallbackResult, {
    enabled: true,
    bookmarked: false,
    badgeText: '',
    applied: true
  })
  assert.deepEqual(fallbackCalls, [{ tabId: 56 }, { tabId: 56, text: '' }])
})

test('syncTabBookmarkBadge clears tab badge override when disabled and tolerates closed-tab errors', async () => {
  const disabledCalls: TabBookmarkBadgeTextDetails[] = []
  let searchCalls = 0

  const disabledResult = await syncTabBookmarkBadge(17, 'https://github.com/org/repo', {
    isEnabled: async () => false,
    searchBookmarks: async () => {
      searchCalls += 1
      return [{ url: 'https://github.com/org/repo' }]
    },
    setBadgeText: (details) => {
      disabledCalls.push(details)
    },
    setBadgeBackgroundColor: () => {
      throw new Error('should not set background color when disabled')
    }
  })

  assert.deepEqual(disabledResult, {
    enabled: false,
    bookmarked: false,
    badgeText: '',
    applied: true
  })
  assert.equal(searchCalls, 0)
  assert.deepEqual(disabledCalls, [{ tabId: 17 }])

  const closedTabResult = await syncTabBookmarkBadge(99, 'https://github.com/org/repo', {
    isEnabled: () => true,
    searchBookmarks: async () => [{ url: 'https://github.com/org/repo' }],
    setBadgeText: async () => {
      throw new Error('No tab with id: 99')
    },
    setBadgeBackgroundColor: async () => {}
  })

  assert.deepEqual(closedTabResult, {
    enabled: true,
    bookmarked: true,
    badgeText: '★',
    applied: false
  })
})

test('syncTabBookmarkBadge supports text-only tab badges so global resting colors remain inheritable', async () => {
  const textCalls: TabBookmarkBadgeTextDetails[] = []

  const result = await syncTabBookmarkBadge(61, 'https://github.com/org/repo', {
    isEnabled: () => true,
    hasActiveGlobalBadge: () => false,
    searchBookmarks: async () => [{ url: 'https://github.com/org/repo' }],
    setBadgeText: (details) => {
      textCalls.push(details)
    }
  })

  assert.deepEqual(result, {
    enabled: true,
    bookmarked: true,
    badgeText: '★',
    applied: true
  })
  assert.deepEqual(textCalls, [{ tabId: 61, text: '★' }])
})

test('isUrlBookmarked matches cleaned bookmark URLs when active tab URL carries tracking params', async () => {
  const queriedUrls: string[] = []
  const hit = await isUrlBookmarked(
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=tracking123&utm_source=share',
    {
      searchBookmarks: async (query) => {
        const queried = typeof query === 'string' ? query : String(query.url ?? '')
        queriedUrls.push(queried)
        if (queried === 'https://www.youtube.com/watch?v=dQw4w9WgXcQ') {
          return [{ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }]
        }
        return []
      }
    }
  )

  assert.equal(hit, true)
  assert.ok(queriedUrls.includes('https://www.youtube.com/watch?v=dQw4w9WgXcQ'))
})

test('createBookmarkedUrlIndex builds lazily once, normalizes tracking params, and invalidates on bookmark changes', async () => {
  let treeReads = 0
  let currentTree: BookmarkTreeNodeLike[] = [
    {
      children: [
        {
          children: [
            { url: 'https://Example.TEST/' },
            { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&utm_source=share#t=10' }
          ]
        }
      ]
    }
  ]

  const index = createBookmarkedUrlIndex(async () => {
    treeReads += 1
    return currentTree
  })

  assert.equal(index.isWarm(), false)
  assert.equal(await index.hasUrl('chrome://extensions'), false)
  assert.equal(treeReads, 0)

  const [firstHit, trackingHit, missHit] = await Promise.all([
    index.hasUrl('https://example.test#section'),
    index.hasUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=abc'),
    index.hasUrl('https://unbookmarked.example.test/article')
  ])

  assert.equal(firstHit, true)
  assert.equal(trackingHit, true)
  assert.equal(missHit, false)
  assert.equal(treeReads, 1)
  assert.equal(index.isWarm(), true)

  assert.equal(await index.hasUrl('https://another-unbookmarked.example.test'), false)
  assert.equal(treeReads, 1)

  currentTree = [
    {
      children: [{ url: 'https://added-later.example.test/docs' }]
    }
  ]
  index.invalidate()
  assert.equal(index.isWarm(), false)

  assert.equal(await index.hasUrl('https://added-later.example.test/docs'), true)
  assert.equal(await index.hasUrl('https://example.test'), false)
  assert.equal(treeReads, 2)

  const directSet = collectNormalizedBookmarkUrlsFromTree(currentTree)
  assert.equal(isUrlInBookmarkedSet('https://added-later.example.test/docs#top', directSet), true)
  assert.equal(isUrlInBookmarkedSet('https://missing.example.test', directSet), false)
})

test('syncTabBookmarkBadge uses hasBookmarkedUrl without calling searchBookmarks', async () => {
  const badgeCalls: TabBookmarkBadgeTextDetails[] = []
  let lookupCount = 0

  const hitResult = await syncTabBookmarkBadge(77, 'https://indexed.example.test/page', {
    isEnabled: () => true,
    hasBookmarkedUrl: async (targetUrl) => {
      lookupCount += 1
      return targetUrl === 'https://indexed.example.test/page'
    },
    setBadgeText: (details) => {
      badgeCalls.push(details)
    }
  })

  assert.deepEqual(hitResult, {
    enabled: true,
    bookmarked: true,
    badgeText: '★',
    applied: true
  })
  assert.equal(lookupCount, 1)
  assert.equal(badgeCalls.length, 1)
  assert.deepEqual(badgeCalls[0], { tabId: 77, text: '★' })

  const internalResult = await syncTabBookmarkBadge(77, 'chrome://settings', {
    isEnabled: () => true,
    hasBookmarkedUrl: () => {
      lookupCount += 1
      return true
    },
    setBadgeText: (details) => {
      badgeCalls.push(details)
    }
  })

  assert.equal(internalResult.bookmarked, false)
  assert.equal(lookupCount, 1)
  assert.deepEqual(badgeCalls[1], { tabId: 77 })
})
