import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE } from './auto-mutation-suppression.js'
import {
  createEmptyBookmarkTagIndex,
  normalizeBookmarkTagRecord,
  type BookmarkTagIndex,
  type BookmarkTagMutationUndoEntry
} from './bookmark-tags.js'
import {
  archiveDormantBookmarks,
  buildDormantBookmarksReport,
  buildDormantHistoryUrlKey,
  collectDormantBookmarkInputs,
  DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE,
  DEFAULT_DORMANT_REVIEW_TAG,
  DORMANT_AGE_PRESETS,
  fetchHistoryStatsForBookmarks,
  findDormantArchiveFolderIds,
  findOrCreateDormantArchiveFolder,
  MS_PER_DAY,
  tagDormantBookmarks,
  trashDormantBookmarks,
  undoDormantOperation,
  type DormantBookmarkInput,
  type DormantHistoryApi
} from './dormant-bookmarks.js'

const FIXED_NOW = Date.UTC(2026, 10, 24, 0, 0, 0)

function daysAgo(days: number): number {
  return FIXED_NOW - days * MS_PER_DAY
}

function makeBookmarkNode(
  id: string,
  title: string,
  url: string,
  parentId: string,
  index: number,
  dateAdded: number
): chrome.bookmarks.BookmarkTreeNode {
  return {
    id,
    title,
    url,
    parentId,
    index,
    dateAdded
  } as chrome.bookmarks.BookmarkTreeNode
}

function makeFolderNode(
  id: string,
  title: string,
  children: chrome.bookmarks.BookmarkTreeNode[] = [],
  parentId?: string
): chrome.bookmarks.BookmarkTreeNode {
  return {
    id,
    title,
    children,
    ...(parentId ? { parentId } : {})
  } as chrome.bookmarks.BookmarkTreeNode
}

function makeDormantInput(
  overrides: Partial<DormantBookmarkInput> & Pick<DormantBookmarkInput, 'id' | 'url'>
): DormantBookmarkInput {
  return {
    title: overrides.title ?? `Bookmark ${overrides.id}`,
    parentId: overrides.parentId ?? '1',
    index: overrides.index ?? 0,
    folderPath: overrides.folderPath ?? '书签栏',
    dateAdded: overrides.dateAdded ?? daysAgo(200),
    ...(overrides.ancestorIds ? { ancestorIds: overrides.ancestorIds } : {}),
    ...overrides
  }
}

function createMockBookmarkStore(tree: chrome.bookmarks.BookmarkTreeNode[]) {
  const childrenByFolder = new Map<string, chrome.bookmarks.BookmarkTreeNode[]>()
  const nodesById = new Map<string, chrome.bookmarks.BookmarkTreeNode>()
  let nextFolderSeq = 100

  const reindexFolder = (folderId: string) => {
    const list = childrenByFolder.get(folderId) || []
    list.forEach((childNode, childIndex) => {
      childNode.parentId = folderId
      childNode.index = childIndex
    })
  }

  const registerNode = (node: chrome.bookmarks.BookmarkTreeNode) => {
    const clonedNode: chrome.bookmarks.BookmarkTreeNode = { ...node }
    nodesById.set(String(clonedNode.id), clonedNode)
    if (!clonedNode.url) {
      const clonedChildren: chrome.bookmarks.BookmarkTreeNode[] = []
      for (const childNode of node.children || []) {
        registerNode(childNode)
        const registeredChild = nodesById.get(String(childNode.id))
        if (registeredChild) {
          clonedChildren.push(registeredChild)
        }
      }
      childrenByFolder.set(String(clonedNode.id), clonedChildren)
      reindexFolder(String(clonedNode.id))
    }
  }

  for (const rootNode of tree) {
    registerNode(rootNode)
  }

  const getBookmarkById = async (
    bookmarkId: string
  ): Promise<chrome.bookmarks.BookmarkTreeNode | null> => {
    const found = nodesById.get(bookmarkId)
    return found ? { ...found } : null
  }

  const getChildren = async (folderId: string): Promise<chrome.bookmarks.BookmarkTreeNode[]> => {
    const list = childrenByFolder.get(folderId)
    if (!list) {
      throw new Error(`Missing folder ${folderId}`)
    }
    return list.map((childNode) => ({ ...childNode }))
  }

  const createBookmark = async (
    details: chrome.bookmarks.CreateDetails
  ): Promise<chrome.bookmarks.BookmarkTreeNode> => {
    const parentId = String(details.parentId || '2')
    const parentChildren = childrenByFolder.get(parentId)
    if (!parentChildren) {
      throw new Error(`Missing parent folder ${parentId}`)
    }
    nextFolderSeq += 1
    const createdId = `created-${nextFolderSeq}`
    const createdNode: chrome.bookmarks.BookmarkTreeNode = {
      id: createdId,
      parentId,
      title: details.title || '',
      ...(details.url ? { url: details.url } : { children: [] })
    } as chrome.bookmarks.BookmarkTreeNode

    nodesById.set(createdId, createdNode)
    if (!createdNode.url) {
      childrenByFolder.set(createdId, [])
    }
    parentChildren.push(createdNode)
    reindexFolder(parentId)
    return { ...createdNode }
  }

  const moveBookmark = async (
    bookmarkId: string,
    targetParentId: string,
    targetIndex?: number
  ): Promise<chrome.bookmarks.BookmarkTreeNode> => {
    const liveNode = nodesById.get(bookmarkId)
    if (!liveNode) {
      throw new Error(`Missing bookmark ${bookmarkId}`)
    }
    const sourceParentId = String(liveNode.parentId ?? '')
    const sourceList = childrenByFolder.get(sourceParentId)
    const targetList = childrenByFolder.get(targetParentId)
    if (!sourceList || !targetList) {
      throw new Error(`Missing folder for move ${sourceParentId} -> ${targetParentId}`)
    }
    const sourceIndex = sourceList.findIndex((childNode) => String(childNode.id) === bookmarkId)
    if (sourceIndex < 0) {
      throw new Error(`Bookmark ${bookmarkId} not in source folder ${sourceParentId}`)
    }
    if (targetIndex !== undefined && (targetIndex < 0 || targetIndex > targetList.length)) {
      throw new Error(`Index ${targetIndex} out of bounds for length ${targetList.length}`)
    }

    const [removedNode] = sourceList.splice(sourceIndex, 1)
    reindexFolder(sourceParentId)

    const insertIndex = targetIndex === undefined ? targetList.length : targetIndex
    targetList.splice(insertIndex, 0, removedNode)
    reindexFolder(targetParentId)
    return { ...removedNode }
  }

  const removeBookmark = async (bookmarkId: string): Promise<void> => {
    const liveNode = nodesById.get(bookmarkId)
    if (!liveNode) {
      throw new Error(`Missing node ${bookmarkId}`)
    }
    const parentId = String(liveNode.parentId ?? '')
    const parentList = childrenByFolder.get(parentId)
    if (parentList) {
      const position = parentList.findIndex((childNode) => String(childNode.id) === bookmarkId)
      if (position >= 0) {
        parentList.splice(position, 1)
        reindexFolder(parentId)
      }
    }
    nodesById.delete(bookmarkId)
    childrenByFolder.delete(bookmarkId)
  }

  const updateUrl = (bookmarkId: string, nextUrl: string) => {
    const liveNode = nodesById.get(bookmarkId)
    if (liveNode) {
      liveNode.url = nextUrl
    }
  }

  const getFolderChildIds = (folderId: string): string[] => {
    return (childrenByFolder.get(folderId) || []).map((childNode) => String(childNode.id))
  }

  const hasNode = (nodeId: string): boolean => nodesById.has(nodeId)

  return {
    getBookmarkById,
    getChildren,
    createBookmark,
    moveBookmark,
    removeBookmark,
    updateUrl,
    getFolderChildIds,
    hasNode
  }
}

test('buildDormantBookmarksReport filters by age presets and supports all sort modes and search queries', () => {
  assert.deepEqual([...DORMANT_AGE_PRESETS], [90, 180, 365, 730])

  const bookmarks: DormantBookmarkInput[] = [
    makeDormantInput({
      id: 'bm-fresh',
      title: 'Fresh Article',
      url: 'https://alpha.example.com/fresh',
      folderPath: '书签栏 / A',
      dateAdded: daysAgo(30)
    }),
    makeDormantInput({
      id: 'bm-90',
      title: 'Quarter Old',
      url: 'https://zeta.example.com/q',
      folderPath: '书签栏 / C',
      dateAdded: daysAgo(90)
    }),
    makeDormantInput({
      id: 'bm-200',
      title: 'Half Year',
      url: 'https://beta.example.com/half',
      folderPath: '书签栏 / B',
      dateAdded: daysAgo(200)
    }),
    makeDormantInput({
      id: 'bm-400',
      title: 'Over One Year',
      url: 'https://alpha.example.com/old',
      folderPath: '书签栏 / A',
      dateAdded: daysAgo(400)
    }),
    makeDormantInput({
      id: 'bm-800',
      title: 'Two Plus Years',
      url: 'https://gamma.example.com/ancient',
      folderPath: '书签栏 / D',
      dateAdded: daysAgo(800)
    })
  ]

  const report90 = buildDormantBookmarksReport({
    bookmarks,
    now: FIXED_NOW,
    minAgeDays: 90
  })
  assert.equal(report90.summary.scannedCount, 5)
  assert.equal(report90.summary.dormantCount, 4)
  assert.equal(report90.summary.oldestDormantDays, 800)
  assert.deepEqual(
    report90.items.map((item) => item.id),
    ['bm-800', 'bm-400', 'bm-200', 'bm-90']
  )

  const report365 = buildDormantBookmarksReport({
    bookmarks,
    now: FIXED_NOW,
    minAgeDays: 365
  })
  assert.deepEqual(
    report365.items.map((item) => item.id),
    ['bm-800', 'bm-400']
  )

  const sortedByDomain = buildDormantBookmarksReport({
    bookmarks,
    now: FIXED_NOW,
    minAgeDays: 90,
    sortMode: 'domain-asc'
  })
  assert.deepEqual(
    sortedByDomain.items.map((item) => item.id),
    ['bm-400', 'bm-200', 'bm-800', 'bm-90']
  )

  const sortedByFolder = buildDormantBookmarksReport({
    bookmarks,
    now: FIXED_NOW,
    minAgeDays: 90,
    sortMode: 'folder-asc'
  })
  assert.deepEqual(
    sortedByFolder.items.map((item) => item.id),
    ['bm-400', 'bm-200', 'bm-90', 'bm-800']
  )

  const sortedByAdded = buildDormantBookmarksReport({
    bookmarks,
    now: FIXED_NOW,
    minAgeDays: 90,
    sortMode: 'added-asc'
  })
  assert.deepEqual(
    sortedByAdded.items.map((item) => item.id),
    ['bm-800', 'bm-400', 'bm-200', 'bm-90']
  )

  const searchFiltered = buildDormantBookmarksReport({
    bookmarks,
    now: FIXED_NOW,
    minAgeDays: 90,
    query: 'beta.example.com half'
  })
  assert.deepEqual(
    searchFiltered.items.map((item) => item.id),
    ['bm-200']
  )
})

test('fetchHistoryStatsForBookmarks uses single history.search with host casing and trailing slash normalization and skips non-http URLs', async () => {
  assert.equal(
    buildDormantHistoryUrlKey('HTTPS://Example.COM/Docs/'),
    buildDormantHistoryUrlKey('https://example.com/Docs')
  )
  assert.equal(
    buildDormantHistoryUrlKey('https://Example.COM/'),
    buildDormantHistoryUrlKey('https://example.com')
  )
  assert.equal(buildDormantHistoryUrlKey('javascript:void(0)'), '')

  let searchCallCount = 0
  let getVisitsCallCount = 0
  let capturedQuery: chrome.history.HistoryQuery | null = null

  const mockHistoryApi: DormantHistoryApi = {
    search: async (query) => {
      searchCallCount += 1
      capturedQuery = query
      return [
        {
          id: 'h1',
          url: 'https://example.com/docs',
          lastVisitTime: daysAgo(45),
          visitCount: 3
        },
        {
          id: 'h2',
          url: 'HTTPS://EXAMPLE.COM/docs/',
          lastVisitTime: daysAgo(15),
          visitCount: 2
        },
        {
          id: 'h3',
          url: 'https://root-site.dev/',
          lastVisitTime: daysAgo(220),
          visitCount: 1
        },
        {
          id: 'h4',
          url: 'https://unrelated.example.org/ignored',
          lastVisitTime: daysAgo(1),
          visitCount: 99
        }
      ]
    },
    getVisits: async () => {
      getVisitsCallCount += 1
      return []
    }
  }

  const stats = await fetchHistoryStatsForBookmarks(
    [
      'HTTPS://Example.COM/docs/',
      'https://example.com/docs',
      'https://root-site.dev',
      'https://unvisited.example.com/page',
      'javascript:alert(1)',
      'chrome://extensions'
    ],
    mockHistoryApi
  )

  assert.equal(searchCallCount, 1)
  assert.equal(getVisitsCallCount, 0)
  assert.deepEqual(capturedQuery, { text: '', startTime: 0, maxResults: 5000 })

  const docsKey = buildDormantHistoryUrlKey('https://example.com/docs')
  const rootKey = buildDormantHistoryUrlKey('https://root-site.dev')
  assert.deepEqual(stats[docsKey], {
    lastVisitTime: daysAgo(15),
    visitCount: 5
  })
  assert.deepEqual(stats[rootKey], {
    lastVisitTime: daysAgo(220),
    visitCount: 1
  })
  assert.equal(Object.keys(stats).length, 2)
})

test('fetchHistoryStatsForBookmarks probes unmatched URLs in bounded batches when search hits cap and respects AbortSignal', async () => {
  const probedUrls: string[] = []
  const abortController = new AbortController()

  const mockHistoryApi: DormantHistoryApi = {
    search: async () => [
      {
        id: 'h1',
        url: 'https://matched.example.com/one',
        lastVisitTime: daysAgo(10),
        visitCount: 2
      }
    ],
    getVisits: async (details) => {
      probedUrls.push(details.url)
      if (probedUrls.length >= 2) {
        abortController.abort()
      }
      return [{ id: 'v1', visitId: 'v1', visitTime: daysAgo(300) }] as chrome.history.VisitItem[]
    }
  }

  const stats = await fetchHistoryStatsForBookmarks(
    [
      'https://matched.example.com/one',
      'https://probe-1.example.com/',
      'https://probe-2.example.com/',
      'https://probe-3.example.com/',
      'https://probe-4.example.com/'
    ],
    mockHistoryApi,
    {
      maxResults: 1,
      batchSize: 2,
      signal: abortController.signal
    }
  )

  assert.equal(probedUrls.length, 2)
  assert.equal(
    stats[buildDormantHistoryUrlKey('https://probe-1.example.com/')].visitCount,
    1
  )
  assert.equal(stats[buildDormantHistoryUrlKey('https://probe-3.example.com/')], undefined)
  assert.equal(
    stats.unverifiedUrlKeys.has(buildDormantHistoryUrlKey('https://probe-3.example.com/')),
    true
  )
  assert.equal(
    stats.unverifiedUrlKeys.has(buildDormantHistoryUrlKey('https://probe-4.example.com/')),
    true
  )
  assert.equal(
    stats.unverifiedUrlKeys.has(buildDormantHistoryUrlKey('https://probe-1.example.com/')),
    false
  )
})

test('fetchHistoryStatsForBookmarks pre-filters candidates by minAgeDays and recent extension activity, emits progress, and tracks unverifiedUrlKeys when capped', async () => {
  const probedUrls: string[] = []
  const progressPhases: string[] = []
  const candidates: DormantBookmarkInput[] = [
    makeDormantInput({
      id: 'bm-matched',
      title: 'Matched In Search',
      url: 'https://matched.example.com/',
      dateAdded: daysAgo(500)
    }),
    makeDormantInput({
      id: 'bm-recent-added',
      title: 'Added Recently',
      url: 'https://recent-added.example.com/',
      dateAdded: daysAgo(15)
    }),
    makeDormantInput({
      id: 'bm-recent-activity',
      title: 'Opened Recently In Curator',
      url: 'https://recent-activity.example.com/',
      dateAdded: daysAgo(450)
    }),
    makeDormantInput({
      id: 'bm-old-verified-zero',
      title: 'Old Verified Never Visited',
      url: 'https://old-verified-zero.example.com/',
      dateAdded: daysAgo(600)
    }),
    makeDormantInput({
      id: 'bm-old-uncapped-unverified',
      title: 'Old Exceeded Probe Budget',
      url: 'https://old-exceeded-budget.example.com/',
      dateAdded: daysAgo(300)
    })
  ]

  const mockHistoryApi: DormantHistoryApi = {
    search: async () => [
      {
        id: 'h1',
        url: 'https://matched.example.com/',
        lastVisitTime: daysAgo(20),
        visitCount: 2
      }
    ],
    getVisits: async (details) => {
      probedUrls.push(details.url)
      return []
    }
  }

  const stats = await fetchHistoryStatsForBookmarks(candidates, mockHistoryApi, {
    maxResults: 1,
    maxProbeCount: 1,
    batchSize: 1,
    now: FIXED_NOW,
    minAgeDays: 90,
    activityByBookmarkId: {
      'bm-recent-activity': { lastOpenedAt: daysAgo(5), openCount: 1 }
    },
    onProgress: (progress) => {
      progressPhases.push(progress.phase)
    }
  })

  assert.deepEqual(probedUrls, ['https://old-verified-zero.example.com/'])
  assert.ok(progressPhases.includes('search'))
  assert.ok(progressPhases.includes('probe'))
  assert.equal(progressPhases[progressPhases.length - 1], 'done')

  const verifiedZeroKey = buildDormantHistoryUrlKey('https://old-verified-zero.example.com/')
  const exceededBudgetKey = buildDormantHistoryUrlKey('https://old-exceeded-budget.example.com/')
  assert.equal(stats.unverifiedUrlKeys.has(verifiedZeroKey), false)
  assert.equal(stats.unverifiedUrlKeys.has(exceededBudgetKey), true)

  const report = buildDormantBookmarksReport({
    bookmarks: candidates,
    now: FIXED_NOW,
    minAgeDays: 90,
    activityByBookmarkId: {
      'bm-recent-activity': { lastOpenedAt: daysAgo(5), openCount: 1 }
    },
    historyByUrlKey: stats,
    unverifiedHistoryUrlKeys: stats.unverifiedUrlKeys
  })

  assert.equal(report.summary.historyUnverifiedCount, 1)
  assert.equal(report.summary.neverVisitedCount, 1)

  const verifiedItem = report.items.find((item) => item.id === 'bm-old-verified-zero')
  assert.equal(verifiedItem?.historyVerification, 'verified')
  assert.equal(verifiedItem?.historyUnverified, false)
  assert.equal(verifiedItem?.neverVisited, true)

  const unverifiedItem = report.items.find((item) => item.id === 'bm-old-uncapped-unverified')
  assert.equal(unverifiedItem?.historyVerification, 'unverified')
  assert.equal(unverifiedItem?.historyUnverified, true)
  assert.equal(unverifiedItem?.neverVisited, false)

  const neverOnlyReport = buildDormantBookmarksReport({
    bookmarks: candidates,
    now: FIXED_NOW,
    minAgeDays: 90,
    activityByBookmarkId: {
      'bm-recent-activity': { lastOpenedAt: daysAgo(5), openCount: 1 }
    },
    historyByUrlKey: stats,
    unverifiedHistoryUrlKeys: stats.unverifiedUrlKeys,
    neverVisitedOnly: true
  })
  assert.deepEqual(
    neverOnlyReport.items.map((item) => item.id),
    ['bm-old-verified-zero']
  )
  assert.equal(neverOnlyReport.summary.historyUnverifiedCount, 0)
})

test('fetchHistoryStatsForBookmarks probes beyond 200 old candidates and marks failed, capped, or partial-window URLs historyVerification unverified', async () => {
  const candidates: DormantBookmarkInput[] = []
  candidates.push(
    makeDormantInput({
      id: 'bm-search-hit',
      title: 'Search Hit',
      url: 'https://search-hit.example.com/',
      dateAdded: daysAgo(500)
    })
  )

  for (let index = 1; index <= 240; index += 1) {
    candidates.push(
      makeDormantInput({
        id: `bm-old-${index}`,
        title: `Old Bookmark ${index}`,
        url: `https://site-${index}.example.com/page`,
        dateAdded: daysAgo(500 - index * 0.5)
      })
    )
  }

  candidates.push(
    makeDormantInput({
      id: 'bm-fresh-skip',
      title: 'Fresh Skip',
      url: 'https://fresh-skip.example.com/',
      dateAdded: daysAgo(10)
    })
  )

  const probedUrls: string[] = []
  const mockHistoryApi: DormantHistoryApi = {
    search: async () => [
      {
        id: 'h-hit',
        url: 'https://search-hit.example.com/',
        lastVisitTime: daysAgo(2),
        visitCount: 8
      }
    ],
    getVisits: async (details) => {
      probedUrls.push(details.url)
      if (details.url === 'https://site-210.example.com/page') {
        return [{ id: 'v-210', visitId: 'v-210', visitTime: daysAgo(5) }] as chrome.history.VisitItem[]
      }
      if (details.url === 'https://site-215.example.com/page') {
        throw new Error('history IPC failed')
      }
      return []
    }
  }

  const stats = await fetchHistoryStatsForBookmarks(candidates, mockHistoryApi, {
    maxResults: 1,
    maxProbeCount: 225,
    batchSize: 25,
    now: FIXED_NOW,
    minAgeDays: 90
  })

  assert.equal(probedUrls.length, 225)
  assert.equal(probedUrls.includes('https://fresh-skip.example.com/'), false)
  assert.equal(probedUrls.includes('https://site-210.example.com/page'), true)

  const report = buildDormantBookmarksReport({
    bookmarks: candidates,
    now: FIXED_NOW,
    minAgeDays: 90,
    historyByUrlKey: stats
  })

  assert.equal(
    report.items.find((item) => item.id === 'bm-old-210'),
    undefined,
    '210th active bookmark must be detected via probe and excluded from dormant list'
  )

  const verifiedZeroItem = report.items.find((item) => item.id === 'bm-old-205')
  assert.equal(verifiedZeroItem?.historyVerification, 'verified')
  assert.equal(verifiedZeroItem?.historyUnverified, false)
  assert.equal(verifiedZeroItem?.neverVisited, true)

  const failedProbeItem = report.items.find((item) => item.id === 'bm-old-215')
  assert.equal(failedProbeItem?.historyVerification, 'unverified')
  assert.equal(failedProbeItem?.historyUnverified, true)
  assert.equal(failedProbeItem?.neverVisited, false)

  const cappedItem = report.items.find((item) => item.id === 'bm-old-235')
  assert.equal(cappedItem?.historyVerification, 'unverified')
  assert.equal(cappedItem?.historyUnverified, true)
  assert.equal(cappedItem?.neverVisited, false)

  assert.equal(report.summary.historyUnverifiedCount, 16)

  const neverOnlyReport = buildDormantBookmarksReport({
    bookmarks: candidates,
    now: FIXED_NOW,
    minAgeDays: 90,
    historyByUrlKey: stats,
    neverVisitedOnly: true
  })
  assert.equal(neverOnlyReport.summary.historyUnverifiedCount, 0)
  assert.equal(
    neverOnlyReport.items.some((item) => item.historyVerification !== 'verified'),
    false
  )
  assert.equal(
    neverOnlyReport.items.find((item) => item.id === 'bm-old-215'),
    undefined
  )
  assert.equal(
    neverOnlyReport.items.find((item) => item.id === 'bm-old-235'),
    undefined
  )

  const partialWindowStats = await fetchHistoryStatsForBookmarks(
    [
      makeDormantInput({
        id: 'bm-window-unmatched',
        url: 'https://window-unmatched.example.com/',
        dateAdded: daysAgo(400)
      })
    ],
    {
      search: async () => []
    },
    {
      startTime: daysAgo(30),
      maxResults: 5000
    }
  )
  const partialWindowReport = buildDormantBookmarksReport({
    bookmarks: [
      makeDormantInput({
        id: 'bm-window-unmatched',
        url: 'https://window-unmatched.example.com/',
        dateAdded: daysAgo(400)
      })
    ],
    now: FIXED_NOW,
    minAgeDays: 90,
    historyByUrlKey: partialWindowStats
  })
  assert.equal(partialWindowReport.items[0]?.historyVerification, 'unverified')
  assert.equal(partialWindowReport.items[0]?.neverVisited, false)
})

test('buildDormantBookmarksReport classifies neverVisited accurately and respects Curator local activity overrides', () => {
  const bookmarks: DormantBookmarkInput[] = [
    makeDormantInput({
      id: 'bm-never-visited',
      title: 'Never Opened',
      url: 'https://never.example.com/guide/',
      dateAdded: daysAgo(400)
    }),
    makeDormantInput({
      id: 'bm-visited-long-ago',
      title: 'Visited Long Ago',
      url: 'https://oldvisit.example.com/post',
      dateAdded: daysAgo(500)
    }),
    makeDormantInput({
      id: 'bm-curator-recent',
      title: 'Recently Opened In Curator',
      url: 'https://recent-curator.example.com/app',
      dateAdded: daysAgo(450)
    }),
    makeDormantInput({
      id: 'bm-curator-old',
      title: 'Opened In Curator 200 Days Ago',
      url: 'https://old-curator.example.com/app',
      dateAdded: daysAgo(500)
    }),
    makeDormantInput({
      id: 'bm-bookmarklet',
      title: 'Bookmarklet',
      url: 'javascript:void(0)',
      dateAdded: daysAgo(400)
    })
  ]

  const historyByUrlKey = {
    'HTTPS://OLDVISIT.EXAMPLE.COM/post/': {
      lastVisitTime: daysAgo(250),
      visitCount: 4
    }
  }

  const activityByBookmarkId = {
    'bm-curator-recent': {
      lastOpenedAt: daysAgo(12),
      openCount: 5
    },
    'bm-curator-old': {
      lastOpenedAt: daysAgo(200),
      clickCount: 2
    }
  }

  const disconnectedReport = buildDormantBookmarksReport({
    bookmarks,
    now: FIXED_NOW,
    minAgeDays: 90,
    activityByBookmarkId
  })
  assert.equal(disconnectedReport.summary.neverVisitedCount, 0)
  assert.equal(
    disconnectedReport.items.find((item) => item.id === 'bm-curator-recent'),
    undefined
  )
  const disconnectedCuratorOld = disconnectedReport.items.find(
    (item) => item.id === 'bm-curator-old'
  )
  assert.equal(disconnectedCuratorOld?.dormantDays, 200)
  assert.equal(disconnectedCuratorOld?.activitySource, 'curator-activity')
  assert.equal(disconnectedCuratorOld?.neverVisited, false)
  assert.equal(disconnectedCuratorOld?.historyVerification, 'not-connected')

  const connectedReport = buildDormantBookmarksReport({
    bookmarks,
    now: FIXED_NOW,
    minAgeDays: 90,
    activityByBookmarkId,
    historyByUrlKey
  })

  assert.equal(connectedReport.summary.neverVisitedCount, 1)
  assert.equal(
    connectedReport.items.find((item) => item.id === 'bm-curator-recent'),
    undefined
  )

  const neverItem = connectedReport.items.find((item) => item.id === 'bm-never-visited')
  assert.equal(neverItem?.neverVisited, true)
  assert.equal(neverItem?.historyVerification, 'verified')
  assert.equal(neverItem?.activitySource, 'date-added')
  assert.equal(neverItem?.dormantDays, 400)

  const oldVisitItem = connectedReport.items.find((item) => item.id === 'bm-visited-long-ago')
  assert.equal(oldVisitItem?.neverVisited, false)
  assert.equal(oldVisitItem?.activitySource, 'history')
  assert.equal(oldVisitItem?.dormantDays, 250)
  assert.equal(oldVisitItem?.historyVisitCount, 4)

  const bookmarkletItem = connectedReport.items.find((item) => item.id === 'bm-bookmarklet')
  assert.equal(bookmarkletItem?.neverVisited, false)
  assert.equal(bookmarkletItem?.historyVerification, 'not-connected')

  const neverOnlyReport = buildDormantBookmarksReport({
    bookmarks,
    now: FIXED_NOW,
    minAgeDays: 90,
    activityByBookmarkId,
    historyByUrlKey,
    neverVisitedOnly: true
  })
  assert.deepEqual(
    neverOnlyReport.items.map((item) => item.id),
    ['bm-never-visited']
  )
})

test('excludes archive folder bookmarks and tagged or noted bookmarks when configured', () => {
  const tree = [
    makeFolderNode('0', '', [
      makeFolderNode(
        '1',
        '书签栏',
        [
          makeBookmarkNode('bm-plain', 'Plain Old', 'https://plain.example.com', '1', 0, daysAgo(400)),
          makeBookmarkNode('bm-tagged', 'Tagged Old', 'https://tagged.example.com', '1', 1, daysAgo(400)),
          makeBookmarkNode('bm-noted', 'Noted Old', 'https://noted.example.com', '1', 2, daysAgo(400)),
          makeFolderNode(
            'folder-work',
            '工作',
            [
              makeFolderNode(
                'folder-deep-archive',
                DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE,
                [
                  makeBookmarkNode(
                    'bm-deep-nested',
                    'Deep Nested Same Name',
                    'https://deep.example.com',
                    'folder-deep-archive',
                    0,
                    daysAgo(400)
                  )
                ],
                'folder-work'
              )
            ],
            '1'
          )
        ],
        '0'
      ),
      makeFolderNode(
        '2',
        '其他书签',
        [
          makeFolderNode(
            'folder-top-archive',
            DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE,
            [
              makeBookmarkNode(
                'bm-archived-direct',
                'Archived Direct',
                'https://archived-1.example.com',
                'folder-top-archive',
                0,
                daysAgo(500)
              ),
              makeFolderNode(
                'folder-archive-sub',
                '2024',
                [
                  makeBookmarkNode(
                    'bm-archived-sub',
                    'Archived Nested',
                    'https://archived-2.example.com',
                    'folder-archive-sub',
                    0,
                    daysAgo(500)
                  )
                ],
                'folder-top-archive'
              )
            ],
            '2'
          )
        ],
        '0'
      )
    ])
  ]

  const archiveIds = findDormantArchiveFolderIds(tree)
  assert.deepEqual(archiveIds, ['folder-top-archive'])

  const candidates = collectDormantBookmarkInputs(tree)
  const tagIndex: BookmarkTagIndex = {
    ...createEmptyBookmarkTagIndex(FIXED_NOW),
    records: {
      'bm-tagged': normalizeBookmarkTagRecord({
        bookmarkId: 'bm-tagged',
        url: 'https://tagged.example.com',
        title: 'Tagged Old',
        manualTags: ['重要资料']
      })!,
      'bm-noted': normalizeBookmarkTagRecord({
        bookmarkId: 'bm-noted',
        url: 'https://noted.example.com',
        title: 'Noted Old',
        notes: '保留备查'
      })!
    }
  }

  const reportIncludingTagged = buildDormantBookmarksReport({
    bookmarks: candidates,
    now: FIXED_NOW,
    minAgeDays: 90,
    tagIndex,
    excludeFolderIds: archiveIds,
    excludeTaggedOrNoted: false
  })
  assert.equal(reportIncludingTagged.summary.archivedFolderExcludedCount, 2)
  assert.equal(reportIncludingTagged.summary.scannedCount, 4)
  assert.deepEqual(
    reportIncludingTagged.items.map((item) => item.id).sort(),
    ['bm-deep-nested', 'bm-noted', 'bm-plain', 'bm-tagged']
  )
  assert.deepEqual(
    reportIncludingTagged.items.find((item) => item.id === 'bm-tagged')?.tags,
    ['重要资料']
  )
  assert.equal(
    reportIncludingTagged.items.find((item) => item.id === 'bm-noted')?.hasNotes,
    true
  )

  const reportExcludingTagged = buildDormantBookmarksReport({
    bookmarks: candidates,
    now: FIXED_NOW,
    minAgeDays: 90,
    tagIndex,
    excludeFolderIds: archiveIds,
    excludeTaggedOrNoted: true
  })
  assert.deepEqual(
    reportExcludingTagged.items.map((item) => item.id).sort(),
    ['bm-deep-nested', 'bm-plain']
  )
})

test('findOrCreateDormantArchiveFolder matches only direct children of top-level containers and creates when absent', async () => {
  const treeWithOnlyDeepFolder = [
    makeFolderNode('0', '', [
      makeFolderNode(
        '1',
        '书签栏',
        [
          makeFolderNode(
            'folder-work',
            '工作',
            [makeFolderNode('folder-deep-archive', DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE, [], 'folder-work')],
            '1'
          )
        ],
        '0'
      ),
      makeFolderNode('2', '其他书签', [], '0')
    ])
  ]

  const store = createMockBookmarkStore(treeWithOnlyDeepFolder)
  const created = await findOrCreateDormantArchiveFolder(
    treeWithOnlyDeepFolder,
    undefined,
    DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE,
    { createBookmark: store.createBookmark }
  )
  assert.equal(created.created, true)
  assert.equal(created.parentId, '2')
  assert.ok(created.createdFolderId)
  assert.notEqual(created.folderId, 'folder-deep-archive')

  const treeWithDirectFolder = [
    makeFolderNode('0', '', [
      makeFolderNode('1', '书签栏', [], '0'),
      makeFolderNode(
        '2',
        '其他书签',
        [makeFolderNode('folder-direct-archive', DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE, [], '2')],
        '0'
      )
    ])
  ]

  let createCalled = false
  const reused = await findOrCreateDormantArchiveFolder(
    treeWithDirectFolder,
    '2',
    DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE,
    {
      createBookmark: async (details) => {
        createCalled = true
        return store.createBookmark(details)
      }
    }
  )
  assert.equal(createCalled, false)
  assert.equal(reused.created, false)
  assert.equal(reused.folderId, 'folder-direct-archive')
  assert.equal(reused.createdFolderId, undefined)
})

test('archiveDormantBookmarks and undoDormantOperation restore exact positions, remove empty created folder, and suppress auto mutations', async () => {
  const tree = [
    makeFolderNode('0', '', [
      makeFolderNode(
        '1',
        '书签栏',
        [
          makeBookmarkNode('bm-keep-1', 'Keep 1', 'https://keep1.example.com', '1', 0, daysAgo(10)),
          makeBookmarkNode('bm-old-1', 'Old 1', 'https://old1.example.com', '1', 1, daysAgo(400)),
          makeBookmarkNode('bm-keep-2', 'Keep 2', 'https://keep2.example.com', '1', 2, daysAgo(10)),
          makeBookmarkNode('bm-old-2', 'Old 2', 'https://old2.example.com', '1', 3, daysAgo(420)),
          makeBookmarkNode('bm-keep-3', 'Keep 3', 'https://keep3.example.com', '1', 4, daysAgo(10))
        ],
        '0'
      ),
      makeFolderNode('2', '其他书签', [], '0')
    ])
  ]

  const store = createMockBookmarkStore(tree)
  const suppressionActions: string[] = []
  const previousChrome = (globalThis as { chrome?: unknown }).chrome
  ;(globalThis as { chrome?: unknown }).chrome = {
    runtime: {
      sendMessage: (
        message: { type?: string; action?: string },
        callback?: () => void
      ) => {
        if (message?.type === SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE && message.action) {
          suppressionActions.push(message.action)
        }
        callback?.()
      }
    }
  }

  try {
    const archiveFolder = await findOrCreateDormantArchiveFolder(
      tree,
      '2',
      DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE,
      { createBookmark: store.createBookmark }
    )
    assert.equal(archiveFolder.created, true)

    const archiveResult = await archiveDormantBookmarks(
      [
        makeDormantInput({
          id: 'bm-old-1',
          title: 'Old 1',
          url: 'https://old1.example.com',
          parentId: '1',
          index: 1
        }),
        makeDormantInput({
          id: 'bm-old-2',
          title: 'Old 2',
          url: 'https://old2.example.com',
          parentId: '1',
          index: 3
        })
      ],
      archiveFolder.folderId,
      {
        createdFolderId: archiveFolder.createdFolderId,
        getBookmarkById: store.getBookmarkById,
        moveBookmark: store.moveBookmark,
        getChildren: store.getChildren,
        removeBookmark: store.removeBookmark
      }
    )

    assert.equal(archiveResult.movedCount, 2)
    assert.equal(archiveResult.skippedStaleCount, 0)
    assert.equal(archiveResult.failedCount, 0)
    assert.equal(archiveResult.undoSnapshot?.kind, 'archive')
    assert.deepEqual(store.getFolderChildIds('1'), ['bm-keep-1', 'bm-keep-2', 'bm-keep-3'])
    assert.deepEqual(store.getFolderChildIds(archiveFolder.folderId), ['bm-old-1', 'bm-old-2'])

    const undoResult = await undoDormantOperation(archiveResult.undoSnapshot, {
      getBookmarkById: store.getBookmarkById,
      moveBookmark: store.moveBookmark,
      getChildren: store.getChildren,
      removeBookmark: store.removeBookmark
    })

    assert.equal(undoResult.kind, 'archive')
    assert.equal(undoResult.restoredCount, 2)
    assert.equal(undoResult.skippedCount, 0)
    assert.equal(undoResult.failedCount, 0)
    assert.equal(undoResult.removedCreatedFolder, true)
    assert.equal(store.hasNode(archiveFolder.folderId), false)
    assert.deepEqual(store.getFolderChildIds('1'), [
      'bm-keep-1',
      'bm-old-1',
      'bm-keep-2',
      'bm-old-2',
      'bm-keep-3'
    ])
    assert.deepEqual(suppressionActions, ['begin', 'end', 'begin', 'end', 'begin', 'end'])
  } finally {
    if (previousChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome
    } else {
      ;(globalThis as { chrome?: unknown }).chrome = previousChrome
    }
  }
})

test('archive and archive-undo tolerate external mutations and keep non-empty created archive folders', async () => {
  const tree = [
    makeFolderNode('0', '', [
      makeFolderNode(
        '1',
        '书签栏',
        [
          makeBookmarkNode('bm-ok', 'Still Valid', 'https://ok.example.com', '1', 0, daysAgo(400)),
          makeBookmarkNode('bm-edited', 'Edited URL', 'https://edited.example.com', '1', 1, daysAgo(400)),
          makeBookmarkNode('bm-moved', 'Moved Away', 'https://moved.example.com', '1', 2, daysAgo(400))
        ],
        '0'
      ),
      makeFolderNode('2', '其他书签', [], '0'),
      makeFolderNode('3', '外部目标', [], '0')
    ])
  ]

  const store = createMockBookmarkStore(tree)
  const archiveFolder = await findOrCreateDormantArchiveFolder(
    tree,
    '2',
    DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE,
    { createBookmark: store.createBookmark }
  )

  store.updateUrl('bm-edited', 'https://changed-elsewhere.example.com')
  await store.moveBookmark('bm-moved', '3')

  const archiveResult = await archiveDormantBookmarks(
    [
      makeDormantInput({ id: 'bm-ok', url: 'https://ok.example.com', parentId: '1', index: 0 }),
      makeDormantInput({ id: 'bm-edited', url: 'https://edited.example.com', parentId: '1', index: 1 }),
      makeDormantInput({ id: 'bm-moved', url: 'https://moved.example.com', parentId: '1', index: 2 }),
      makeDormantInput({ id: 'bm-deleted', url: 'https://deleted.example.com', parentId: '1', index: 3 })
    ],
    archiveFolder.folderId,
    {
      createdFolderId: archiveFolder.createdFolderId,
      getBookmarkById: store.getBookmarkById,
      moveBookmark: store.moveBookmark,
      getChildren: store.getChildren,
      removeBookmark: store.removeBookmark
    }
  )

  assert.equal(archiveResult.movedCount, 1)
  assert.equal(archiveResult.skippedStaleCount, 3)
  assert.equal(archiveResult.failedCount, 0)

  await store.createBookmark({
    parentId: archiveFolder.folderId,
    title: 'User Added Manually',
    url: 'https://manual.example.com'
  })
  await store.moveBookmark('bm-ok', '3')

  const skippedUndo = await undoDormantOperation(archiveResult.undoSnapshot, {
    getBookmarkById: store.getBookmarkById,
    moveBookmark: store.moveBookmark,
    getChildren: store.getChildren,
    removeBookmark: store.removeBookmark
  })

  assert.equal(skippedUndo.restoredCount, 0)
  assert.equal(skippedUndo.skippedCount, 1)
  assert.equal(skippedUndo.removedCreatedFolder, false)
  assert.equal(store.hasNode(archiveFolder.folderId), true)
  assert.deepEqual(store.getFolderChildIds('3'), ['bm-moved', 'bm-ok'])
})

test('trashDormantBookmarks and undoDormantOperation integrate with batch recycle and restore', async () => {
  const receivedBatchInputs: Array<{ bookmarkId: string; path: string }> = []
  let receivedSource = ''
  let restoredRecycleIds: string[] = []

  const trashResult = await trashDormantBookmarks(
    [
      makeDormantInput({
        id: 'bm-1',
        title: 'Dormant 1',
        url: 'https://d1.example.com',
        parentId: '1',
        index: 0,
        folderPath: '书签栏 / 旧项目'
      }),
      makeDormantInput({
        id: 'bm-2',
        title: 'Dormant 2',
        url: 'https://d2.example.com',
        parentId: '1',
        index: 2,
        folderPath: '书签栏 / 旧项目'
      })
    ],
    {
      deleteBookmarksBatchToRecycle: async (items, source) => {
        receivedSource = source || ''
        for (const item of items) {
          receivedBatchInputs.push({ bookmarkId: item.bookmarkId, path: item.path })
        }
        return {
          deletedIds: ['bm-1', 'bm-2'],
          failedCount: 0,
          recycleIds: ['rec-1', 'rec-2']
        }
      }
    }
  )

  assert.equal(receivedSource, '陈年书签清理')
  assert.deepEqual(receivedBatchInputs, [
    { bookmarkId: 'bm-1', path: '书签栏 / 旧项目' },
    { bookmarkId: 'bm-2', path: '书签栏 / 旧项目' }
  ])
  assert.equal(trashResult.deletedCount, 2)
  assert.deepEqual(trashResult.recycleIds, ['rec-1', 'rec-2'])
  assert.equal(trashResult.undoSnapshot?.kind, 'trash')

  const undoResult = await undoDormantOperation(trashResult.undoSnapshot, {
    restoreBookmarksBatchFromRecycle: async (recycleIds) => {
      restoredRecycleIds = [...recycleIds]
      return {
        restoredCount: recycleIds.length,
        failedCount: 0,
        remainingRecycleIds: []
      }
    }
  })

  assert.equal(undoResult.kind, 'trash')
  assert.equal(undoResult.restoredCount, 2)
  assert.equal(undoResult.failedCount, 0)
  assert.deepEqual(restoredRecycleIds, ['rec-1', 'rec-2'])
})

test('tagDormantBookmarks and undoDormantOperation apply review tags and skip externally modified records on undo', async () => {
  let currentIndex: BookmarkTagIndex = {
    ...createEmptyBookmarkTagIndex(FIXED_NOW - 1000),
    records: {
      'bm-1': normalizeBookmarkTagRecord({
        bookmarkId: 'bm-1',
        url: 'https://t1.example.com',
        title: 'Tagged One',
        manualTags: ['资料'],
        manualUpdatedAt: FIXED_NOW - 5000
      })!
    }
  }

  const tagTimestamp = FIXED_NOW
  const tagResult = await tagDormantBookmarks(
    [
      makeDormantInput({ id: 'bm-1', title: 'Tagged One', url: 'https://t1.example.com' }),
      makeDormantInput({ id: 'bm-2', title: 'Untagged Two', url: 'https://t2.example.com' })
    ],
    DEFAULT_DORMANT_REVIEW_TAG,
    {
      now: tagTimestamp,
      addManualTagsToBookmarksDetailed: async (targets, rawTags, now = Date.now()) => {
        const nextRecords = { ...currentIndex.records }
        const updatedBookmarkIds: string[] = []
        const undoEntries: BookmarkTagMutationUndoEntry[] = []
        const tagList = Array.isArray(rawTags) ? rawTags.map(String) : [String(rawTags)]

        for (const rawTarget of targets) {
          if (typeof rawTarget === 'string') {
            continue
          }
          const bookmarkId = String(rawTarget.bookmarkId || rawTarget.id || '')
          const existing = nextRecords[bookmarkId]
          const previousManualTags = existing?.manualTags ? [...existing.manualTags] : undefined
          nextRecords[bookmarkId] = normalizeBookmarkTagRecord({
            ...(existing || {}),
            bookmarkId,
            url: String(rawTarget.url || ''),
            title: String(rawTarget.title || ''),
            manualTags: [...(previousManualTags || []), ...tagList],
            manualUpdatedAt: now,
            updatedAt: now
          })!
          updatedBookmarkIds.push(bookmarkId)
          undoEntries.push({
            bookmarkId,
            url: String(rawTarget.url || ''),
            title: String(rawTarget.title || ''),
            path: String(rawTarget.path || ''),
            ...(previousManualTags
              ? {
                  previousManualTags,
                  previousManualUpdatedAt: existing?.manualUpdatedAt
                }
              : {}),
            expectedManualUpdatedAt: now,
            hadRecord: Boolean(existing)
          })
        }

        currentIndex = {
          version: 1,
          updatedAt: now,
          records: nextRecords
        }
        return {
          index: currentIndex,
          updatedBookmarkIds,
          skippedBookmarkIds: [],
          truncatedBookmarkIds: [],
          undoEntries
        }
      }
    }
  )

  assert.equal(tagResult.tagName, DEFAULT_DORMANT_REVIEW_TAG)
  assert.equal(tagResult.updatedCount, 2)
  assert.equal(tagResult.undoSnapshot?.kind, 'tag')
  assert.deepEqual(currentIndex.records['bm-1'].manualTags, ['资料', DEFAULT_DORMANT_REVIEW_TAG])
  assert.deepEqual(currentIndex.records['bm-2'].manualTags, [DEFAULT_DORMANT_REVIEW_TAG])

  currentIndex = {
    ...currentIndex,
    records: {
      ...currentIndex.records,
      'bm-2': {
        ...currentIndex.records['bm-2'],
        manualTags: ['用户新编辑'],
        manualUpdatedAt: tagTimestamp + 999
      }
    }
  }

  const undoResult = await undoDormantOperation(tagResult.undoSnapshot, {
    loadBookmarkTagIndex: async () => currentIndex,
    restoreManualTagsSnapshot: async (entries) => {
      const nextRecords = { ...currentIndex.records }
      for (const entry of entries) {
        const existing = nextRecords[entry.bookmarkId]
        if (
          entry.expectedManualUpdatedAt !== undefined &&
          existing?.manualUpdatedAt !== entry.expectedManualUpdatedAt
        ) {
          continue
        }
        if (entry.previousManualTags?.length) {
          nextRecords[entry.bookmarkId] = {
            ...existing,
            manualTags: [...entry.previousManualTags],
            manualUpdatedAt: entry.previousManualUpdatedAt
          }
        } else {
          delete nextRecords[entry.bookmarkId]
        }
      }
      currentIndex = { ...currentIndex, records: nextRecords }
      return currentIndex
    }
  })

  assert.equal(undoResult.kind, 'tag')
  assert.equal(undoResult.restoredCount, 1)
  assert.equal(undoResult.skippedCount, 1)
  assert.deepEqual(currentIndex.records['bm-1'].manualTags, ['资料'])
  assert.deepEqual(currentIndex.records['bm-2'].manualTags, ['用户新编辑'])
})

test('archiveDormantBookmarks cleans up newly created empty folder when all targets are stale, and report excludes archive path by default', async () => {
  const defaultExcludedReport = buildDormantBookmarksReport({
    bookmarks: [
      makeDormantInput({
        id: 'bm-archived',
        url: 'https://archived.example.com',
        folderPath: `其他书签 / ${DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE}`,
        dateAdded: daysAgo(400)
      }),
      makeDormantInput({
        id: 'bm-active-candidate',
        url: 'https://candidate.example.com',
        folderPath: '书签栏 / 技术',
        dateAdded: daysAgo(400)
      })
    ],
    now: FIXED_NOW,
    minAgeDays: 90
  })
  assert.equal(defaultExcludedReport.summary.archivedFolderExcludedCount, 1)
  assert.deepEqual(
    defaultExcludedReport.items.map((item) => item.id),
    ['bm-active-candidate']
  )

  const tree = [
    makeFolderNode('0', '', [
      makeFolderNode('1', '书签栏', [], '0'),
      makeFolderNode('2', '其他书签', [], '0')
    ])
  ]
  const store = createMockBookmarkStore(tree)
  const createdFolder = await findOrCreateDormantArchiveFolder(
    tree,
    '2',
    DEFAULT_DORMANT_ARCHIVE_FOLDER_TITLE,
    { createBookmark: store.createBookmark }
  )
  assert.equal(store.hasNode(createdFolder.folderId), true)

  const staleResult = await archiveDormantBookmarks(
    [
      makeDormantInput({
        id: 'bm-missing',
        url: 'https://missing.example.com',
        parentId: '1',
        index: 0
      })
    ],
    createdFolder.folderId,
    {
      createdFolderId: createdFolder.createdFolderId,
      getBookmarkById: store.getBookmarkById,
      moveBookmark: store.moveBookmark,
      getChildren: store.getChildren,
      removeBookmark: store.removeBookmark
    }
  )

  assert.equal(staleResult.movedCount, 0)
  assert.equal(staleResult.skippedStaleCount, 1)
  assert.equal(staleResult.undoSnapshot, null)
  assert.equal(store.hasNode(createdFolder.folderId), false)
})
