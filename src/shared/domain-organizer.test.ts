import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE } from './auto-mutation-suppression.js'
import {
  applyDomainMoveToFolder,
  extractRootSiteDomain,
  filterAndSortDomainClusters,
  findDirectChildFolderByTitle,
  normalizeClusterDomain,
  planDomainMoveToFolder,
  removeEmptyBookmarkFolderIfUnused,
  scanBookmarksByDomain,
  suggestDomainLabel,
  suggestMultiClusterFolderName,
  undoDomainMoveToFolder
} from './domain-organizer.js'

function makeBookmark(
  id: string,
  title: string,
  url: string,
  parentId: string,
  index: number,
  dateAdded = 1000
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

function makeFolder(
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

function createMockBookmarkStore(tree: chrome.bookmarks.BookmarkTreeNode[]) {
  const childrenByFolder = new Map<string, chrome.bookmarks.BookmarkTreeNode[]>()
  const nodesById = new Map<string, chrome.bookmarks.BookmarkTreeNode>()
  const moveCalls: Array<{ bookmarkId: string; parentId: string; index: number | undefined }> = []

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

  const moveBookmark = async (
    bookmarkId: string,
    targetParentId: string,
    targetIndex?: number
  ): Promise<chrome.bookmarks.BookmarkTreeNode> => {
    moveCalls.push({ bookmarkId, parentId: targetParentId, index: targetIndex })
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

    if (
      targetIndex !== undefined &&
      (targetIndex < 0 || targetIndex > targetList.length)
    ) {
      throw new Error(`Index ${targetIndex} out of bounds for length ${targetList.length}`)
    }

    const [removedNode] = sourceList.splice(sourceIndex, 1)
    reindexFolder(sourceParentId)

    const insertIndex = targetIndex === undefined ? targetList.length : targetIndex
    targetList.splice(insertIndex, 0, removedNode)
    reindexFolder(targetParentId)
    return { ...removedNode }
  }

  const removeBookmarkFromStore = (bookmarkId: string) => {
    const liveNode = nodesById.get(bookmarkId)
    if (!liveNode) {
      return
    }
    const parentId = String(liveNode.parentId ?? '')
    const list = childrenByFolder.get(parentId)
    if (list) {
      const position = list.findIndex((childNode) => String(childNode.id) === bookmarkId)
      if (position >= 0) {
        list.splice(position, 1)
        reindexFolder(parentId)
      }
    }
    nodesById.delete(bookmarkId)
  }

  const updateBookmarkUrl = (bookmarkId: string, nextUrl: string) => {
    const liveNode = nodesById.get(bookmarkId)
    if (liveNode) {
      liveNode.url = nextUrl
    }
  }

  const getFolderChildIds = (folderId: string): string[] => {
    return (childrenByFolder.get(folderId) || []).map((childNode) => String(childNode.id))
  }

  return {
    getBookmarkById,
    getChildren,
    moveBookmark,
    removeBookmarkFromStore,
    updateBookmarkUrl,
    getFolderChildIds,
    moveCalls
  }
}

async function captureSuppressionMessages<Result>(
  operation: () => Promise<Result>
): Promise<{
  result: Result
  messages: Array<{ type?: string; action?: string; reason?: string; token?: string }>
}> {
  const globalRecord = globalThis as unknown as { chrome?: unknown }
  const previousChrome = globalRecord.chrome
  const messages: Array<{ type?: string; action?: string; reason?: string; token?: string }> = []

  globalRecord.chrome = {
    runtime: {
      lastError: undefined,
      sendMessage: (
        message: { type?: string; action?: string; reason?: string; token?: string },
        callback?: () => void
      ) => {
        messages.push(message)
        if (callback) {
          callback()
        }
      }
    }
  }

  try {
    const result = await operation()
    return { result, messages }
  } finally {
    if (previousChrome === undefined) {
      delete globalRecord.chrome
    } else {
      globalRecord.chrome = previousChrome
    }
  }
}

test('normalizeClusterDomain strips www, lowercases host, and rejects non-http URLs', () => {
  assert.equal(normalizeClusterDomain('https://WWW.GitHub.com/openai/codex'), 'github.com')
  assert.equal(normalizeClusterDomain('http://Docs.Example.COM:8080/guide'), 'docs.example.com')
  assert.equal(normalizeClusterDomain('https://www.zhihu.com./question/1'), 'zhihu.com')
  assert.equal(normalizeClusterDomain('chrome://extensions'), '')
  assert.equal(normalizeClusterDomain('javascript:alert(1)'), '')
  assert.equal(normalizeClusterDomain('file:///C:/notes.html'), '')
  assert.equal(normalizeClusterDomain('mailto:hello@example.com'), '')
  assert.equal(normalizeClusterDomain('not-a-url'), '')
  assert.equal(normalizeClusterDomain(''), '')
  assert.equal(normalizeClusterDomain(undefined), '')
})

test('suggestDomainLabel maps popular domains and falls back with safe <=24 tag length', () => {
  assert.deepEqual(suggestDomainLabel('github.com'), { tag: 'GitHub', folderName: 'GitHub' })
  assert.deepEqual(suggestDomainLabel('zhihu.com'), { tag: '知乎', folderName: '知乎' })
  assert.deepEqual(suggestDomainLabel('bilibili.com'), { tag: '哔哩哔哩', folderName: '哔哩哔哩' })
  assert.deepEqual(suggestDomainLabel('youtube.com'), { tag: 'YouTube', folderName: 'YouTube' })
  assert.deepEqual(suggestDomainLabel('juejin.cn'), { tag: '掘金', folderName: '掘金' })
  assert.deepEqual(suggestDomainLabel('developer.mozilla.org'), { tag: 'MDN', folderName: 'MDN' })
  assert.deepEqual(suggestDomainLabel('stackoverflow.com'), {
    tag: 'StackOverflow',
    folderName: 'StackOverflow'
  })
  assert.deepEqual(suggestDomainLabel('notion.so'), { tag: 'Notion', folderName: 'Notion' })
  assert.deepEqual(suggestDomainLabel('figma.com'), { tag: 'Figma', folderName: 'Figma' })
  assert.deepEqual(suggestDomainLabel('reddit.com'), { tag: 'Reddit', folderName: 'Reddit' })
  assert.deepEqual(suggestDomainLabel('x.com'), { tag: 'X', folderName: 'X' })
  assert.deepEqual(suggestDomainLabel('twitter.com'), { tag: 'X', folderName: 'X' })
  assert.deepEqual(suggestDomainLabel('npmjs.com'), { tag: 'npm', folderName: 'npm' })
  assert.deepEqual(suggestDomainLabel('huggingface.co'), {
    tag: 'HuggingFace',
    folderName: 'HuggingFace'
  })

  assert.deepEqual(suggestDomainLabel('docs.example.com'), {
    tag: 'example',
    folderName: 'Example'
  })
  assert.deepEqual(suggestDomainLabel('portal.acme.co.uk'), {
    tag: 'acme',
    folderName: 'Acme'
  })

  const longLabel = suggestDomainLabel(
    'docs.superlongcompanynameexceedingtwentyfourcharacters.com'
  )
  assert.ok(longLabel.tag.length > 0 && longLabel.tag.length <= 24)
  assert.equal(longLabel.tag, 'superlongcompanynameexce')
})

test('scanBookmarksByDomain scans full tree and scopeFolderId, computes scattering and minCount', () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('bm-1', 'OpenAI Repo', 'https://www.github.com/openai', '1', 0, 100),
        makeBookmark('bm-2', 'Chrome Flags', 'chrome://flags', '1', 1, 101),
        makeFolder('10', '前端', [
          makeBookmark('bm-3', 'React Repo', 'https://GITHUB.com/facebook/react', '10', 0, 102),
          makeBookmark('bm-4', 'MDN Flex', 'https://developer.mozilla.org/flex', '10', 1, 103),
          makeBookmark('bm-5', 'MDN Grid', 'https://developer.mozilla.org/grid', '10', 2, 104)
        ], '1')
      ], '0'),
      makeFolder('2', '其他书签', [
        makeBookmark('bm-6', 'Vite Repo', 'https://github.com/vitejs/vite', '2', 0, 105),
        makeBookmark('bm-7', 'Single Example', 'https://docs.example.com/intro', '2', 1, 106)
      ], '0')
    ])
  ]

  const fullScan = scanBookmarksByDomain(tree)
  assert.equal(fullScan.totalBookmarks, 7)
  assert.equal(fullScan.eligibleBookmarks, 6)
  assert.equal(fullScan.domainCount, 2)
  assert.equal(fullScan.scatteredDomainCount, 1)
  assert.deepEqual(
    fullScan.clusters.map((cluster) => cluster.domain),
    ['github.com', 'developer.mozilla.org']
  )

  const githubCluster = fullScan.clusters[0]
  assert.equal(githubCluster.count, 3)
  assert.equal(githubCluster.folderCount, 3)
  assert.equal(githubCluster.isScattered, true)
  assert.equal(githubCluster.suggestedTag, 'GitHub')
  assert.equal(githubCluster.suggestedFolderName, 'GitHub')
  assert.deepEqual(githubCluster.folderPaths, ['书签栏', '书签栏 / 前端', '其他书签'])

  const mdnCluster = fullScan.clusters[1]
  assert.equal(mdnCluster.count, 2)
  assert.equal(mdnCluster.folderCount, 1)
  assert.equal(mdnCluster.isScattered, false)
  assert.equal(mdnCluster.suggestedTag, 'MDN')

  const includeSinglesScan = scanBookmarksByDomain(tree, { minCount: 1 })
  assert.equal(includeSinglesScan.domainCount, 3)
  const exampleCluster = includeSinglesScan.clusters.find(
    (cluster) => cluster.domain === 'docs.example.com'
  )
  assert.ok(exampleCluster)
  assert.equal(exampleCluster.count, 1)
  assert.equal(exampleCluster.suggestedTag, 'example')
  assert.equal(exampleCluster.suggestedFolderName, 'Example')

  const scopedScan = scanBookmarksByDomain(tree, { scopeFolderId: '10', minCount: 1 })
  assert.equal(scopedScan.totalBookmarks, 3)
  assert.equal(scopedScan.eligibleBookmarks, 3)
  assert.equal(scopedScan.domainCount, 2)
  assert.equal(scopedScan.scatteredDomainCount, 0)
  assert.deepEqual(scopedScan.clusters[0].folderPaths, ['书签栏 / 前端'])

  const missingScopeScan = scanBookmarksByDomain(tree, { scopeFolderId: 'missing-folder' })
  assert.equal(missingScopeScan.domainCount, 0)
  assert.equal(missingScopeScan.totalBookmarks, 0)
})

test('filterAndSortDomainClusters supports count-desc, scattered-desc, domain-asc, onlyScattered, and query', () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('bm-1', 'Alpha 1', 'https://alpha.example.com/1', '1', 0),
        makeBookmark('bm-2', 'Alpha 2', 'https://alpha.example.com/2', '1', 1),
        makeBookmark('bm-3', 'Alpha 3', 'https://alpha.example.com/3', '1', 2),
        makeBookmark('bm-4', 'Alpha 4', 'https://alpha.example.com/4', '1', 3),
        makeBookmark('bm-5', 'Beta Guide', 'https://beta.example.com/1', '1', 4),
        makeBookmark('bm-6', 'Zeta Video', 'https://bilibili.com/video/1', '1', 5)
      ], '0'),
      makeFolder('2', '设计资料', [
        makeBookmark('bm-7', 'Beta Design', 'https://beta.example.com/2', '2', 0),
        makeBookmark('bm-8', 'Zeta Tutorial', 'https://bilibili.com/video/2', '2', 1)
      ], '0'),
      makeFolder('3', '待读清单', [
        makeBookmark('bm-9', 'Beta Notes', 'https://beta.example.com/3', '3', 0)
      ], '0')
    ])
  ]

  const { clusters } = scanBookmarksByDomain(tree)

  const byCount = filterAndSortDomainClusters(clusters, { sortMode: 'count-desc' })
  assert.deepEqual(
    byCount.map((cluster) => cluster.domain),
    ['alpha.example.com', 'beta.example.com', 'bilibili.com']
  )

  const byScattered = filterAndSortDomainClusters(clusters, { sortMode: 'scattered-desc' })
  assert.deepEqual(
    byScattered.map((cluster) => cluster.domain),
    ['beta.example.com', 'bilibili.com', 'alpha.example.com']
  )

  const byDomain = filterAndSortDomainClusters(clusters, { sortMode: 'domain-asc' })
  assert.deepEqual(
    byDomain.map((cluster) => cluster.domain),
    ['alpha.example.com', 'beta.example.com', 'bilibili.com']
  )

  const onlyScattered = filterAndSortDomainClusters(clusters, { onlyScattered: true })
  assert.deepEqual(
    onlyScattered.map((cluster) => cluster.domain),
    ['beta.example.com', 'bilibili.com']
  )

  const queryByDomain = filterAndSortDomainClusters(clusters, { query: 'bili' })
  assert.deepEqual(queryByDomain.map((cluster) => cluster.domain), ['bilibili.com'])

  const queryByTitle = filterAndSortDomainClusters(clusters, { query: 'Video' })
  assert.deepEqual(queryByTitle.map((cluster) => cluster.domain), ['bilibili.com'])

  const queryByFolderPath = filterAndSortDomainClusters(clusters, { query: '待读清单' })
  assert.deepEqual(queryByFolderPath.map((cluster) => cluster.domain), ['beta.example.com'])
})

test('planDomainMoveToFolder skips bookmarks already in targetFolderId', () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('bm-1', 'GH 1', 'https://github.com/1', '1', 0),
        makeBookmark('bm-2', 'GH 2', 'https://github.com/2', '1', 1)
      ], '0'),
      makeFolder('2', 'GitHub 合集', [
        makeBookmark('bm-3', 'GH 3', 'https://github.com/3', '2', 0)
      ], '0'),
      makeFolder('3', '其他书签', [
        makeBookmark('bm-4', 'Zhihu 1', 'https://zhihu.com/1', '3', 0),
        makeBookmark('bm-5', 'Zhihu 2', 'https://zhihu.com/2', '3', 1)
      ], '0')
    ])
  ]

  const { clusters } = scanBookmarksByDomain(tree)
  const plan = planDomainMoveToFolder(clusters, new Set(['github.com']), '2')
  assert.equal(plan.skippedAlreadyInTarget, 1)
  assert.deepEqual(
    plan.moves.map((item) => item.bookmarkId),
    ['bm-1', 'bm-2']
  )
  assert.equal(plan.moves[0].originalParentId, '1')
  assert.equal(plan.moves[0].originalIndex, 0)
  assert.equal(plan.moves[1].originalIndex, 1)
  assert.equal(plan.moves[0].targetFolderId, '2')
})

test('applyDomainMoveToFolder and undoDomainMoveToFolder handle stale items, errors, suppression, and clamped restore', async () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('bm-keep-0', 'Keep 0', 'https://keep.example.com/0', '1', 0),
        makeBookmark('bm-gh-1', 'GH 1', 'https://github.com/1', '1', 1),
        makeBookmark('bm-keep-2', 'Keep 2', 'https://keep.example.com/2', '1', 2),
        makeBookmark('bm-gh-2', 'GH 2', 'https://github.com/2', '1', 3),
        makeBookmark('bm-gh-stale-url', 'GH Stale URL', 'https://github.com/stale-url', '1', 4),
        makeBookmark('bm-gh-fail', 'GH Fail', 'https://github.com/fail', '1', 5)
      ], '0'),
      makeFolder('2', '其他书签', [
        makeBookmark('bm-gh-3', 'GH 3', 'https://github.com/3', '2', 0),
        makeBookmark('bm-gh-stale-parent', 'GH Moved', 'https://github.com/moved', '2', 1)
      ], '0'),
      makeFolder('99', 'GitHub 目标夹', [], '0')
    ])
  ]

  const store = createMockBookmarkStore(tree)
  const { clusters } = scanBookmarksByDomain(tree)
  const plan = planDomainMoveToFolder(clusters, new Set(['github.com']), '99')

  store.updateBookmarkUrl('bm-gh-stale-url', 'https://github.com/edited-externally')
  await store.moveBookmark('bm-gh-stale-parent', '1')

  const applyWrapped = await captureSuppressionMessages(() =>
    applyDomainMoveToFolder(plan.moves, {
      getBookmarkById: store.getBookmarkById,
      moveBookmark: async (bookmarkId, parentId, index) => {
        if (bookmarkId === 'bm-gh-fail') {
          throw new Error('simulated Chrome move failure')
        }
        return await store.moveBookmark(bookmarkId, parentId, index)
      }
    })
  )

  const applyResult = applyWrapped.result
  assert.equal(applyResult.movedCount, 3)
  assert.equal(applyResult.skippedStaleCount, 2)
  assert.equal(applyResult.failedCount, 1)
  assert.deepEqual(
    applyResult.undoEntries.map((entry) => ({
      id: entry.bookmarkId,
      parentId: entry.originalParentId,
      index: entry.originalIndex
    })),
    [
      { id: 'bm-gh-1', parentId: '1', index: 1 },
      { id: 'bm-gh-2', parentId: '1', index: 3 },
      { id: 'bm-gh-3', parentId: '2', index: 0 }
    ]
  )

  const moveBeginMsg = applyWrapped.messages.find(
    (message) =>
      message.type === SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE &&
      message.action === 'begin' &&
      message.reason === 'domain-organizer-move'
  )
  const moveEndMsg = applyWrapped.messages.find(
    (message) =>
      message.type === SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE &&
      message.action === 'end' &&
      message.token === moveBeginMsg?.token
  )
  assert.ok(moveBeginMsg)
  assert.ok(moveEndMsg)

  assert.deepEqual(store.getFolderChildIds('99'), ['bm-gh-1', 'bm-gh-2', 'bm-gh-3'])

  store.removeBookmarkFromStore('bm-keep-2')
  store.removeBookmarkFromStore('bm-gh-stale-url')
  store.removeBookmarkFromStore('bm-gh-fail')
  store.removeBookmarkFromStore('bm-gh-stale-parent')

  const reversedUndoEntries = applyResult.undoEntries.slice().reverse()
  const undoWrapped = await captureSuppressionMessages(() =>
    undoDomainMoveToFolder(reversedUndoEntries, {
      getBookmarkById: store.getBookmarkById,
      moveBookmark: store.moveBookmark,
      getChildren: store.getChildren
    })
  )

  const undoResult = undoWrapped.result
  assert.equal(undoResult.restoredCount, 3)
  assert.equal(undoResult.skippedCount, 0)
  assert.equal(undoResult.failedCount, 0)

  assert.deepEqual(store.getFolderChildIds('1'), ['bm-keep-0', 'bm-gh-1', 'bm-gh-2'])
  assert.deepEqual(store.getFolderChildIds('2'), ['bm-gh-3'])
  assert.deepEqual(store.getFolderChildIds('99'), [])

  const undoBeginMsg = undoWrapped.messages.find(
    (message) =>
      message.type === SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE &&
      message.action === 'begin' &&
      message.reason === 'domain-organizer-undo'
  )
  const undoEndMsg = undoWrapped.messages.find(
    (message) =>
      message.type === SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE &&
      message.action === 'end' &&
      message.token === undoBeginMsg?.token
  )
  assert.ok(undoBeginMsg)
  assert.ok(undoEndMsg)
})

test('undoDomainMoveToFolder preserves exact original indices when folder stays intact and skips externally moved items', async () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('bm-a', 'Keep A', 'https://keep.example.com/a', '1', 0),
        makeBookmark('bm-target-1', 'Target 1', 'https://notion.so/1', '1', 1),
        makeBookmark('bm-b', 'Keep B', 'https://keep.example.com/b', '1', 2),
        makeBookmark('bm-target-2', 'Target 2', 'https://notion.so/2', '1', 3),
        makeBookmark('bm-c', 'Keep C', 'https://keep.example.com/c', '1', 4)
      ], '0'),
      makeFolder('2', 'Notion 合集', [], '0'),
      makeFolder('3', '手动目录', [], '0')
    ])
  ]

  const store = createMockBookmarkStore(tree)
  const { clusters } = scanBookmarksByDomain(tree)
  const plan = planDomainMoveToFolder(clusters, new Set(['notion.so']), '2')
  const applyResult = await applyDomainMoveToFolder(plan.moves, {
    getBookmarkById: store.getBookmarkById,
    moveBookmark: store.moveBookmark
  })

  assert.equal(applyResult.movedCount, 2)
  assert.deepEqual(store.getFolderChildIds('1'), ['bm-a', 'bm-b', 'bm-c'])

  const exactRestore = await undoDomainMoveToFolder(applyResult.undoEntries.slice().reverse(), {
    getBookmarkById: store.getBookmarkById,
    moveBookmark: store.moveBookmark,
    getChildren: store.getChildren
  })
  assert.equal(exactRestore.restoredCount, 2)
  assert.deepEqual(store.getFolderChildIds('1'), [
    'bm-a',
    'bm-target-1',
    'bm-b',
    'bm-target-2',
    'bm-c'
  ])

  const secondApply = await applyDomainMoveToFolder(plan.moves, {
    getBookmarkById: store.getBookmarkById,
    moveBookmark: store.moveBookmark
  })
  await store.moveBookmark('bm-target-2', '3')

  const partialUndo = await undoDomainMoveToFolder(secondApply.undoEntries, {
    getBookmarkById: store.getBookmarkById,
    moveBookmark: store.moveBookmark,
    getChildren: store.getChildren
  })
  assert.equal(partialUndo.restoredCount, 1)
  assert.equal(partialUndo.skippedCount, 1)
  assert.equal(partialUndo.failedCount, 0)
  assert.deepEqual(store.getFolderChildIds('3'), ['bm-target-2'])
})

test('extractRootSiteDomain merges subdomains while preserving multi-tenant hosting suffixes and deduplicating multi-cluster names', () => {
  assert.equal(extractRootSiteDomain('gist.github.com'), 'github.com')
  assert.equal(extractRootSiteDomain('docs.github.com'), 'github.com')
  assert.equal(extractRootSiteDomain('docs.example.co.uk'), 'example.co.uk')
  assert.equal(extractRootSiteDomain('alice.github.io'), 'alice.github.io')
  assert.equal(extractRootSiteDomain('bob.github.io'), 'bob.github.io')

  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('bm-1', 'Repo', 'https://github.com/org/repo', '1', 0),
        makeBookmark('bm-2', 'Gist', 'https://gist.github.com/org/123', '1', 1),
        makeBookmark('bm-3', 'Alice Blog', 'https://alice.github.io/post', '1', 2),
        makeBookmark('bm-4', 'Bob Blog', 'https://bob.github.io/post', '1', 3)
      ], '0')
    ])
  ]

  const mergedScan = scanBookmarksByDomain(tree, { minCount: 2, mergeSubdomains: true })
  assert.equal(mergedScan.clusters.length, 1)
  assert.equal(mergedScan.clusters[0].domain, 'github.com')
  assert.equal(mergedScan.clusters[0].count, 2)

  assert.equal(
    suggestMultiClusterFolderName([
      { suggestedFolderName: 'GitHub' },
      { suggestedFolderName: 'github' }
    ]),
    'GitHub'
  )
  assert.equal(
    suggestMultiClusterFolderName([
      { suggestedFolderName: 'GitHub' },
      { suggestedFolderName: 'MDN' }
    ]),
    'GitHub等 2 个域名'
  )
})

test('findDirectChildFolderByTitle reuses case-insensitive sibling folders and removeEmptyBookmarkFolderIfUnused only removes empty folders', async () => {
  const childrenByParent: Record<string, chrome.bookmarks.BookmarkTreeNode[]> = {
    '1': [
      makeBookmark('bm-1', 'GitHub', 'https://github.com', '1', 0),
      makeFolder('folder-gh', 'GitHub', [], '1')
    ],
    'folder-empty': [],
    'folder-non-empty': [makeBookmark('bm-2', 'Keep', 'https://example.com', 'folder-non-empty', 0)]
  }
  const nodesById: Record<string, chrome.bookmarks.BookmarkTreeNode> = {
    'folder-empty': makeFolder('folder-empty', 'Empty', [], '1'),
    'folder-non-empty': makeFolder('folder-non-empty', 'NonEmpty', [], '1')
  }
  const removedIds: string[] = []

  const reused = await findDirectChildFolderByTitle('1', '  github  ', {
    getChildren: async (parentId) => childrenByParent[parentId] || []
  })
  assert.equal(reused?.id, 'folder-gh')

  const removedNonEmpty = await removeEmptyBookmarkFolderIfUnused('folder-non-empty', {
    getBookmarkById: async (id) => nodesById[id] || null,
    getChildren: async (id) => childrenByParent[id] || [],
    removeBookmark: async (id) => {
      removedIds.push(id)
    }
  })
  assert.equal(removedNonEmpty, false)
  assert.deepEqual(removedIds, [])

  const removedEmpty = await removeEmptyBookmarkFolderIfUnused('folder-empty', {
    getBookmarkById: async (id) => nodesById[id] || null,
    getChildren: async (id) => childrenByParent[id] || [],
    removeBookmark: async (id) => {
      removedIds.push(id)
    }
  })
  assert.equal(removedEmpty, true)
  assert.deepEqual(removedIds, ['folder-empty'])
})

test('suggestDomainLabel preserves distinct tenant labels for multi-tenant hosting suffixes', () => {
  assert.deepEqual(suggestDomainLabel('alice.github.io'), {
    tag: 'alice',
    folderName: 'Alice'
  })
  assert.deepEqual(suggestDomainLabel('bob.github.io'), {
    tag: 'bob',
    folderName: 'Bob'
  })
  assert.deepEqual(suggestDomainLabel('app1.vercel.app'), {
    tag: 'app1',
    folderName: 'App1'
  })
  assert.deepEqual(suggestDomainLabel('docs.pages.dev'), {
    tag: 'docs',
    folderName: 'Docs'
  })
  assert.deepEqual(suggestDomainLabel('team-a.notion.site'), {
    tag: 'team-a',
    folderName: 'Team A'
  })
  assert.deepEqual(suggestDomainLabel('team-b.notion.site'), {
    tag: 'team-b',
    folderName: 'Team B'
  })
  assert.deepEqual(suggestDomainLabel('notion.so'), {
    tag: 'Notion',
    folderName: 'Notion'
  })
})
