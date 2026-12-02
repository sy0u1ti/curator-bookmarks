import assert from 'node:assert/strict'
import test from 'node:test'
import {
  computeBookmarkLibraryInsights,
  computeBookmarkLibraryOverview,
  selectOldestStaleBookmarks
} from './bookmark-insights.js'
import { collectNewTabShortcutFolderIds } from './duplicate-scope.js'

test('computeBookmarkLibraryInsights handles an empty library without NaN or division errors', () => {
  const insights = computeBookmarkLibraryInsights({
    bookmarks: [],
    folders: [],
    now: Date.UTC(2026, 10, 20)
  })

  assert.deepEqual(insights, {
    totalBookmarks: 0,
    totalFolders: 0,
    uniqueDomains: 0,
    maxFolderDepth: 0,
    taggedCount: 0,
    untaggedCount: 0,
    tagCoveragePercent: 0,
    duplicateBookmarkCount: 0,
    duplicateGroupCount: 0,
    emptyFolderCount: 0,
    insecureHttpCount: 0,
    addedLast30Days: 0,
    topDomains: [],
    largestFolders: [],
    monthlyGrowth: [],
    healthScore: 100
  })
})

test('computeBookmarkLibraryInsights computes domains, duplicates, tags, folders, HTTP count, growth, and health', () => {
  const referenceNow = Date.UTC(2026, 10, 20, 12, 0, 0)
  const tenDaysAgo = referenceNow - 10 * 24 * 60 * 60 * 1000
  const thirtyDaysExact = referenceNow - 30 * 24 * 60 * 60 * 1000
  const fortyDaysAgo = referenceNow - 40 * 24 * 60 * 60 * 1000
  const olderDate = Date.UTC(2026, 5, 15)

  const insights = computeBookmarkLibraryInsights({
    now: referenceNow,
    bookmarks: [
      {
        id: 'bm-1',
        title: 'GitHub Repo A',
        url: 'https://www.github.com/org/repo-a',
        parentId: 'folder-dev',
        path: 'Work / Dev',
        dateAdded: tenDaysAgo
      },
      {
        id: 'bm-2',
        title: 'GitHub Repo A Duplicate',
        url: 'https://www.github.com/org/repo-a',
        parentId: 'folder-dev',
        path: 'Work / Dev',
        dateAdded: thirtyDaysExact
      },
      {
        id: 'bm-3',
        title: 'GitHub Docs',
        url: 'https://github.com/docs',
        domain: 'www.GitHub.com',
        parentId: 'folder-dev',
        path: 'Work / Dev',
        dateAdded: fortyDaysAgo
      },
      {
        id: 'bm-4',
        title: 'Legacy HTTP Site',
        url: 'http://legacy.example.org/manual',
        parentId: 'folder-reading',
        path: 'Reading',
        dateAdded: olderDate
      },
      {
        id: 'bm-5',
        title: 'MDN Guide',
        url: 'https://developer.mozilla.org/en-US/',
        parentId: 'folder-reading',
        path: 'Reading',
        dateAdded: olderDate
      }
    ],
    folders: [
      {
        id: 'folder-work',
        title: 'Work',
        path: 'Work',
        depth: 1,
        bookmarkCount: 0,
        childFolderCount: 1
      },
      {
        id: 'folder-dev',
        title: 'Dev',
        path: 'Work / Dev',
        depth: 2,
        bookmarkCount: 3,
        childFolderCount: 0
      },
      {
        id: 'folder-reading',
        title: 'Reading',
        path: 'Reading',
        depth: 1,
        directBookmarkCount: 2,
        childFolderCount: 0
      },
      {
        id: 'folder-empty',
        title: 'Empty Shelf',
        path: 'Empty Shelf',
        depth: 1,
        bookmarkCount: 0,
        childFolderCount: 0
      }
    ],
    tagRecords: {
      'bm-1': { tags: ['code', 'git'] },
      'bm-3': { tags: [], manualTags: ['reference'] },
      'bm-4': { tags: ['  '], summary: 'Summary without tags' }
    }
  })

  assert.equal(insights.totalBookmarks, 5)
  assert.equal(insights.totalFolders, 4)
  assert.equal(insights.uniqueDomains, 3)
  assert.equal(insights.maxFolderDepth, 2)
  assert.equal(insights.taggedCount, 2)
  assert.equal(insights.untaggedCount, 3)
  assert.equal(insights.tagCoveragePercent, 40)
  assert.equal(insights.duplicateGroupCount, 1)
  assert.equal(insights.duplicateBookmarkCount, 1)
  assert.equal(insights.emptyFolderCount, 1)
  assert.equal(insights.insecureHttpCount, 1)
  assert.equal(insights.addedLast30Days, 2)

  assert.deepEqual(insights.topDomains, [
    { domain: 'github.com', count: 3, percentage: 60 },
    { domain: 'developer.mozilla.org', count: 1, percentage: 20 },
    { domain: 'legacy.example.org', count: 1, percentage: 20 }
  ])

  assert.deepEqual(insights.largestFolders, [
    { id: 'folder-dev', title: 'Dev', path: 'Work / Dev', count: 3, depth: 2 },
    { id: 'folder-reading', title: 'Reading', path: 'Reading', count: 2, depth: 1 }
  ])

  assert.deepEqual(insights.monthlyGrowth, [
    { month: '2026-06', count: 2 },
    { month: '2026-10', count: 2 },
    { month: '2026-11', count: 1 }
  ])

  assert.equal(insights.healthScore, 69)
})

test('computeBookmarkLibraryInsights caps monthlyGrowth at 12 active months and infers folder stats when counts are omitted', () => {
  const bookmarks = Array.from({ length: 15 }, (_unused, index) => ({
    id: `bm-${index + 1}`,
    title: `Item ${index + 1}`,
    url: `https://site-${index + 1}.example.com/item`,
    parentId: 'folder-leaf',
    path: 'Root / Branch / Leaf',
    dateAdded: Date.UTC(2025, index, 10)
  }))

  const insights = computeBookmarkLibraryInsights({
    bookmarks,
    folders: [
      { id: 'folder-root', title: 'Root', path: 'Root' },
      { id: 'folder-branch', title: 'Branch', path: 'Root / Branch' },
      { id: 'folder-leaf', title: 'Leaf', path: 'Root / Branch / Leaf' },
      { id: 'folder-orphan', title: 'Orphan', path: 'Orphan' }
    ],
    now: Date.UTC(2026, 3, 1)
  })

  assert.equal(insights.maxFolderDepth, 3)
  assert.equal(insights.emptyFolderCount, 1)
  assert.equal(insights.topDomains.length, 10)
  assert.equal(insights.largestFolders.length, 1)
  assert.deepEqual(insights.largestFolders[0], {
    id: 'folder-leaf',
    title: 'Leaf',
    path: 'Root / Branch / Leaf',
    count: 15,
    depth: 3
  })
  assert.equal(insights.monthlyGrowth.length, 12)
  assert.equal(insights.monthlyGrowth[0].month, '2025-04')
  assert.equal(insights.monthlyGrowth[11].month, '2026-03')
})

test('computeBookmarkLibraryInsights healthScore rewards clean libraries and penalizes issues deterministically', () => {
  const cleanInsights = computeBookmarkLibraryInsights({
    bookmarks: [
      { id: 'bm-1', title: 'One', url: 'https://one.example.com' },
      { id: 'bm-2', title: 'Two', url: 'https://two.example.com' }
    ],
    folders: [{ id: 'folder-1', title: 'Main', path: 'Main', bookmarkCount: 2 }],
    tagRecords: {
      'bm-1': { tags: ['alpha'] },
      'bm-2': { manualTags: ['beta'] }
    }
  })

  const messyInsights = computeBookmarkLibraryInsights({
    bookmarks: [
      { id: 'bm-1', title: 'Dup 1', url: 'http://same.example.com' },
      { id: 'bm-2', title: 'Dup 2', url: 'http://same.example.com' }
    ],
    folders: [{ id: 'folder-empty', title: 'Empty', path: 'Empty', bookmarkCount: 0 }]
  })

  assert.equal(cleanInsights.healthScore, 100)
  assert.ok(messyInsights.healthScore >= 0 && messyInsights.healthScore < 50)
  assert.ok(cleanInsights.healthScore > messyInsights.healthScore)
})

test('computeBookmarkLibraryInsights buckets monthlyGrowth using local year and month', () => {
  const localAprilEnd = new Date(2026, 3, 30, 23, 45, 0, 0).getTime()
  const localMayStart = new Date(2026, 4, 1, 0, 15, 0, 0).getTime()

  const insights = computeBookmarkLibraryInsights({
    bookmarks: [
      { id: 'local-1', title: 'April End', url: 'https://april.example.test', dateAdded: localAprilEnd },
      { id: 'local-2', title: 'May Start', url: 'https://may.example.test', dateAdded: localMayStart }
    ],
    folders: [],
    now: new Date(2026, 4, 10, 12, 0, 0, 0).getTime()
  })

  assert.deepEqual(insights.monthlyGrowth, [
    { month: '2026-04', count: 1 },
    { month: '2026-05', count: 1 }
  ])
})

test('computeBookmarkLibraryInsights excludes Chrome built-in root folders and uses nested subtree counts', () => {
  const insights = computeBookmarkLibraryInsights({
    now: Date.UTC(2026, 10, 20),
    bookmarks: [
      { id: 'bm-1', title: 'Direct', url: 'https://a.example.com', parentId: '1', path: '书签栏' },
      { id: 'bm-2', title: 'Frontend 1', url: 'https://b.example.com', parentId: '11', path: '书签栏 / 开发 / 前端' },
      { id: 'bm-3', title: 'Frontend 2', url: 'https://c.example.com', parentId: '11', path: '书签栏 / 开发 / 前端' },
      { id: 'bm-4', title: 'Backend 1', url: 'https://d.example.com', parentId: '12', path: '书签栏 / 开发 / 后端' }
    ],
    folders: [
      { id: '0', title: '', path: '', depth: 0, bookmarkCount: 0, subtreeBookmarkCount: 4, childFolderCount: 3 },
      { id: '1', title: '书签栏', path: '书签栏', depth: 1, bookmarkCount: 1, subtreeBookmarkCount: 4, childFolderCount: 2 },
      { id: '2', title: '其他书签', path: '其他书签', depth: 1, bookmarkCount: 0, subtreeBookmarkCount: 0, childFolderCount: 0 },
      { id: '3', title: '移动设备书签', path: '移动设备书签', depth: 1, bookmarkCount: 0, subtreeBookmarkCount: 0, childFolderCount: 0 },
      { id: '10', title: '开发', path: '书签栏 / 开发', depth: 2, bookmarkCount: 0, directBookmarkCount: 0, subtreeBookmarkCount: 3, childFolderCount: 2 },
      { id: '11', title: '前端', path: '书签栏 / 开发 / 前端', depth: 3, bookmarkCount: 2, directBookmarkCount: 2, subtreeBookmarkCount: 2, childFolderCount: 0 },
      { id: '12', title: '后端', path: '书签栏 / 开发 / 后端', depth: 3, bookmarkCount: 1, directBookmarkCount: 1, subtreeBookmarkCount: 1, childFolderCount: 0 },
      { id: '13', title: '外层空壳', path: '书签栏 / 外层空壳', depth: 2, bookmarkCount: 0, directBookmarkCount: 0, subtreeBookmarkCount: 0, childFolderCount: 1 },
      { id: '14', title: '真正空目录', path: '书签栏 / 外层空壳 / 真正空目录', depth: 3, bookmarkCount: 0, directBookmarkCount: 0, subtreeBookmarkCount: 0, childFolderCount: 0 }
    ],
    tagRecords: {
      'bm-1': { tags: ['未分类', '网页'] },
      'bm-2': { tags: ['前端'], manualTags: ['React'] },
      'bm-3': { tags: ['CSS'] }
    }
  })

  assert.equal(insights.totalFolders, 5)
  assert.equal(insights.emptyFolderCount, 1)
  assert.equal(insights.taggedCount, 2)
  assert.equal(insights.untaggedCount, 2)
  assert.deepEqual(insights.largestFolders, [
    { id: '10', title: '开发', path: '书签栏 / 开发', count: 3, depth: 2 },
    { id: '11', title: '前端', path: '书签栏 / 开发 / 前端', count: 2, depth: 3 },
    { id: '12', title: '后端', path: '书签栏 / 开发 / 后端', count: 1, depth: 3 }
  ])
})

test('computeBookmarkLibraryInsights ignores future timestamps when bucketing monthlyGrowth', () => {
  const referenceNow = new Date(2026, 10, 20, 12, 0, 0, 0).getTime()
  const realBookmarks = Array.from({ length: 12 }, (_unused, index) => ({
    id: `real-${index + 1}`,
    title: `Real ${index + 1}`,
    url: `https://real-${index + 1}.example.test/`,
    dateAdded: new Date(2025, 11 + index, 10, 12, 0, 0, 0).getTime()
  }))
  const futureBookmark = {
    id: 'future-1',
    title: 'Future Timestamp',
    url: 'https://future.example.test/',
    dateAdded: new Date(2099, 5, 15, 12, 0, 0, 0).getTime()
  }

  const insights = computeBookmarkLibraryInsights({
    bookmarks: [...realBookmarks, futureBookmark],
    folders: [],
    now: referenceNow
  })

  assert.equal(insights.monthlyGrowth.length, 12)
  assert.equal(insights.monthlyGrowth[0].month, '2025-12')
  assert.equal(insights.monthlyGrowth[11].month, '2026-11')
  assert.equal(
    insights.monthlyGrowth.some((entry) => entry.month.startsWith('2099')),
    false
  )
})

test('selectOldestStaleBookmarks selects Top-K oldest items over 10,000 bookmarks with exact tie-breaking', () => {
  const referenceNow = Date.UTC(2026, 10, 20, 12, 0, 0)
  const msPerDay = 24 * 60 * 60 * 1000
  const staleBaseDate = referenceNow - 400 * msPerDay
  const oldestTieDate = referenceNow - 1200 * msPerDay

  const bookmarks = Array.from({ length: 10000 }, (_unused, index) => ({
    id: `bm-${index}`,
    title: `Item ${index}`,
    url: `https://site-${index % 25}.example.com/page/${index}`,
    path: '书签栏 / 归档',
    dateAdded: index % 2 === 0 ? staleBaseDate - index * 1000 : referenceNow - 30 * msPerDay
  }))

  bookmarks[321] = {
    id: 'oldest-b',
    title: 'Beta Archive',
    url: 'https://beta.example.com/',
    path: '归档',
    dateAdded: oldestTieDate
  }
  bookmarks[8765] = {
    id: 'oldest-a',
    title: 'Alpha Archive',
    url: 'https://alpha.example.com/',
    path: '归档',
    dateAdded: oldestTieDate
  }
  bookmarks[5555] = {
    id: 'oldest-absolute',
    title: 'First Ever Bookmark',
    url: 'https://first.example.com/',
    path: '书签栏',
    dateAdded: oldestTieDate - 10 * msPerDay
  }

  const summary = selectOldestStaleBookmarks(bookmarks, referenceNow, 12)
  assert.equal(summary.staleCount, 5003)
  assert.equal(summary.staleBookmarks.length, 12)
  assert.deepEqual(
    summary.staleBookmarks.slice(0, 3).map((item) => item.id),
    ['oldest-absolute', 'oldest-a', 'oldest-b']
  )
  assert.equal(summary.staleBookmarks[0].ageDays, 1210)
  assert.equal(summary.staleBookmarks[1].ageDays, 1200)
  assert.equal(summary.staleBookmarks[2].ageDays, 1200)
  assert.equal(summary.staleBookmarks[3].id, 'bm-9998')
  assert.equal(summary.staleBookmarks[11].id, 'bm-9982')

  const countOnly = selectOldestStaleBookmarks(bookmarks, referenceNow, 0)
  assert.equal(countOnly.staleCount, 5003)
  assert.deepEqual(countOnly.staleBookmarks, [])
})

test('computeBookmarkLibraryOverview computes insights, tracking counts, and stale summary in one pass', () => {
  const referenceNow = Date.UTC(2026, 10, 20, 12, 0, 0)
  const msPerDay = 24 * 60 * 60 * 1000
  const input = {
    now: referenceNow,
    bookmarks: [
      {
        id: 'bm-1',
        title: 'Tracked Stale',
        url: 'https://news.example.com/article?utm_source=rss&utm_medium=email&id=42',
        parentId: 'folder-1',
        path: '阅读',
        dateAdded: referenceNow - 500 * msPerDay
      },
      {
        id: 'bm-2',
        title: 'Clean Stale',
        url: 'http://legacy.example.com/docs',
        parentId: 'folder-1',
        path: '阅读',
        dateAdded: referenceNow - 600 * msPerDay
      },
      {
        id: 'bm-3',
        title: 'Fresh Tracked',
        url: 'https://shop.example.com/item?fbclid=abc123&ref=keep',
        parentId: 'folder-1',
        path: '阅读',
        dateAdded: referenceNow - 5 * msPerDay
      },
      {
        id: 'bm-4',
        title: 'Boundary Not Stale',
        url: 'https://docs.example.com/guide',
        parentId: 'folder-1',
        path: '阅读',
        dateAdded: referenceNow - 180 * msPerDay
      }
    ],
    folders: [
      {
        id: 'folder-1',
        title: '阅读',
        path: '阅读',
        depth: 1,
        bookmarkCount: 4,
        childFolderCount: 0
      }
    ],
    tagRecords: {
      'bm-1': { tags: ['新闻'] }
    }
  }

  const overview = computeBookmarkLibraryOverview(input)
  const standaloneInsights = computeBookmarkLibraryInsights(input)
  const standaloneStale = selectOldestStaleBookmarks(input.bookmarks, referenceNow)

  assert.deepEqual(overview.insights, standaloneInsights)
  assert.deepEqual(overview.staleSummary, standaloneStale)
  assert.equal(overview.trackingUrlCount, 2)
  assert.equal(overview.trackingParamCount, 3)
  assert.equal(overview.staleSummary.staleCount, 2)
  assert.deepEqual(
    overview.staleSummary.staleBookmarks.map((item) => item.id),
    ['bm-2', 'bm-1']
  )
})

test('duplicate counts leave out New Tab shortcut folders, matching duplicate detection', () => {
  const tree = {
    id: '0',
    title: '',
    children: [
      {
        id: '1',
        parentId: '0',
        title: '书签栏',
        children: [
          {
            id: 'tools',
            parentId: '1',
            title: '工具',
            children: [
              { id: 'picx-a', parentId: 'tools', title: 'picx', url: 'https://picx.xpoet.cn/#/upload' },
              { id: 'picx-b', parentId: 'tools', title: 'PicX 图床', url: 'https://picx.xpoet.cn/#/upload' },
              { id: 'github', parentId: 'tools', title: 'GitHub', url: 'https://github.com/' },
              { id: 'gmail', parentId: 'tools', title: 'Gmail', url: 'https://mail.google.com/' },
              { id: 'bili', parentId: 'tools', title: 'bilibili', url: 'https://www.bilibili.com/' }
            ]
          },
          {
            id: 'shortcuts',
            parentId: '1',
            title: '标签页',
            children: [
              { id: 'github-copy', parentId: 'shortcuts', title: 'GitHub', url: 'https://github.com/' },
              { id: 'gmail-copy', parentId: 'shortcuts', title: 'Gmail', url: 'https://mail.google.com/' },
              {
                id: 'shortcut-group',
                parentId: 'shortcuts',
                title: '视频',
                children: [
                  { id: 'bili-copy', parentId: 'shortcut-group', title: 'bilibili', url: 'https://www.bilibili.com/' }
                ]
              }
            ]
          }
        ]
      }
    ]
  } as chrome.bookmarks.BookmarkTreeNode

  const excludedFolderIds = collectNewTabShortcutFolderIds(tree)
  assert.deepEqual([...excludedFolderIds].sort(), ['shortcut-group', 'shortcuts'])

  const bookmarks = [
    { id: 'picx-a', title: 'picx', url: 'https://picx.xpoet.cn/#/upload', parentId: 'tools', ancestorIds: ['1', 'tools'] },
    { id: 'picx-b', title: 'PicX 图床', url: 'https://picx.xpoet.cn/#/upload', parentId: 'tools', ancestorIds: ['1', 'tools'] },
    { id: 'github', title: 'GitHub', url: 'https://github.com/', parentId: 'tools', ancestorIds: ['1', 'tools'] },
    { id: 'gmail', title: 'Gmail', url: 'https://mail.google.com/', parentId: 'tools', ancestorIds: ['1', 'tools'] },
    { id: 'bili', title: 'bilibili', url: 'https://www.bilibili.com/', parentId: 'tools', ancestorIds: ['1', 'tools'] },
    { id: 'github-copy', title: 'GitHub', url: 'https://github.com/', parentId: 'shortcuts', ancestorIds: ['1', 'shortcuts'] },
    { id: 'gmail-copy', title: 'Gmail', url: 'https://mail.google.com/', parentId: 'shortcuts', ancestorIds: ['1', 'shortcuts'] },
    {
      id: 'bili-copy',
      title: 'bilibili',
      url: 'https://www.bilibili.com/',
      parentId: 'shortcut-group',
      ancestorIds: ['1', 'shortcuts', 'shortcut-group']
    }
  ]
  const folders = [
    { id: 'tools', title: '工具', path: '书签栏 / 工具', depth: 2, bookmarkCount: 5, childFolderCount: 0 },
    { id: 'shortcuts', title: '标签页', path: '书签栏 / 标签页', depth: 2, bookmarkCount: 2, childFolderCount: 1 },
    { id: 'shortcut-group', title: '视频', path: '书签栏 / 标签页 / 视频', depth: 3, bookmarkCount: 1, childFolderCount: 0 }
  ]

  const unscoped = computeBookmarkLibraryInsights({ bookmarks, folders })
  assert.equal(unscoped.duplicateGroupCount, 4)
  assert.equal(unscoped.duplicateBookmarkCount, 4)

  const scoped = computeBookmarkLibraryInsights({
    bookmarks,
    folders,
    duplicateExcludedFolderIds: excludedFolderIds
  })
  assert.equal(scoped.duplicateGroupCount, 1)
  assert.equal(scoped.duplicateBookmarkCount, 1)
  assert.equal(scoped.totalBookmarks, 8, 'Shortcut copies still count as bookmarks')
  assert.equal(scoped.topDomains.find((item) => item.domain === 'github.com')?.count, 2)
  assert.ok(scoped.healthScore > unscoped.healthScore)
})

test('a 标签页 folder outside the bookmarks bar stays in duplicate scope unless New Tab shows it', () => {
  const tree = {
    id: '0',
    title: '',
    children: [
      { id: '1', parentId: '0', title: '书签栏', children: [] },
      {
        id: '2',
        parentId: '0',
        title: '其他书签',
        children: [{ id: 'other-tabs', parentId: '2', title: '标签页', children: [] }]
      }
    ]
  } as chrome.bookmarks.BookmarkTreeNode

  assert.equal(collectNewTabShortcutFolderIds(tree).size, 0)
  assert.deepEqual(
    [...collectNewTabShortcutFolderIds(tree, { selectedFolderIds: ['other-tabs'] })],
    ['other-tabs']
  )
})
