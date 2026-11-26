import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BookmarkTagIndex, BookmarkTagRecord } from './bookmark-tags.js'
import type { BatchRecycleBookmarkInput } from './recycle-bin.js'
import {
  BOOKMARK_ROOT_CONTAINER_ID,
  buildFolderCompareUndoSnapshot,
  collectComparableFolderOptions,
  compareBookmarkFolders,
  dedupeSharedBookmarksInB,
  hasUndoableFolderCompareChanges,
  isFolderDescendantOf,
  mergeUniqueFromBIntoA,
  undoFolderCompareOperation
} from './folder-compare.js'

function makeBookmark(
  id: string,
  title: string,
  url: string,
  parentId?: string,
  index?: number,
  dateAdded = 1700000000000
): chrome.bookmarks.BookmarkTreeNode {
  return {
    id,
    title,
    url,
    dateAdded,
    ...(parentId !== undefined ? { parentId } : {}),
    ...(index !== undefined ? { index } : {})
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
    ...(parentId !== undefined ? { parentId } : {})
  } as chrome.bookmarks.BookmarkTreeNode
}

interface SimulatedRecycleRecord {
  recycleId: string
  bookmarkId: string
  title: string
  url: string
  parentId: string
  index: number
  path: string
  source: string
}

function createSimulatedEnvironment(initialTree: chrome.bookmarks.BookmarkTreeNode[]) {
  const folderChildrenMap = new Map<string, chrome.bookmarks.BookmarkTreeNode[]>()
  const nodeMap = new Map<string, chrome.bookmarks.BookmarkTreeNode>()
  const recycleStore = new Map<string, SimulatedRecycleRecord>()
  const tagRecords: Record<string, BookmarkTagRecord> = {}
  const suppressionReasons: string[] = []
  const removedTagRecordIds: string[][] = []
  let nextCreatedId = 9000
  let nextRecycleSeq = 1

  const refreshIndices = (folderId: string) => {
    const children = folderChildrenMap.get(folderId)
    if (!children) {
      return
    }
    for (let position = 0; position < children.length; position += 1) {
      children[position].parentId = folderId
      children[position].index = position
      nodeMap.set(String(children[position].id), children[position])
    }
  }

  const registerNode = (
    node: chrome.bookmarks.BookmarkTreeNode,
    parentId?: string
  ) => {
    const clonedNode: chrome.bookmarks.BookmarkTreeNode = {
      ...node,
      ...(parentId !== undefined ? { parentId } : {})
    }
    nodeMap.set(String(clonedNode.id), clonedNode)
    if (!clonedNode.url) {
      const childCopies: chrome.bookmarks.BookmarkTreeNode[] = []
      for (const childNode of node.children || []) {
        const registeredChild = registerNode(childNode, String(clonedNode.id))
        childCopies.push(registeredChild)
      }
      clonedNode.children = childCopies
      folderChildrenMap.set(String(clonedNode.id), childCopies)
      refreshIndices(String(clonedNode.id))
    }
    return clonedNode
  }

  for (const rootNode of initialTree) {
    registerNode(rootNode)
  }

  const getBookmarkById = async (
    bookmarkId: string
  ): Promise<chrome.bookmarks.BookmarkTreeNode | null> => {
    const matchedNode = nodeMap.get(String(bookmarkId))
    return matchedNode ? { ...matchedNode } : null
  }

  const getChildren = async (
    folderId: string
  ): Promise<chrome.bookmarks.BookmarkTreeNode[]> => {
    const children = folderChildrenMap.get(String(folderId))
    if (!children) {
      throw new Error(`Missing folder ${folderId}`)
    }
    return children.map((child) => ({ ...child }))
  }

  const moveBookmark = async (
    bookmarkId: string,
    parentId: string,
    index?: number
  ): Promise<chrome.bookmarks.BookmarkTreeNode> => {
    const existingNode = nodeMap.get(String(bookmarkId))
    if (!existingNode) {
      throw new Error(`Missing bookmark ${bookmarkId}`)
    }
    const destinationChildren = folderChildrenMap.get(String(parentId))
    if (!destinationChildren) {
      throw new Error(`Missing parent ${parentId}`)
    }
    const oldParentId = String(existingNode.parentId || '')
    const oldChildren = folderChildrenMap.get(oldParentId)
    if (oldChildren) {
      const currentIndex = oldChildren.findIndex((child) => String(child.id) === String(bookmarkId))
      if (currentIndex >= 0) {
        oldChildren.splice(currentIndex, 1)
        refreshIndices(oldParentId)
      }
    }
    const insertIndex =
      index === undefined
        ? destinationChildren.length
        : Math.max(0, Math.min(destinationChildren.length, index))
    destinationChildren.splice(insertIndex, 0, existingNode)
    refreshIndices(String(parentId))
    return { ...existingNode }
  }

  const createBookmark = async (
    payload: chrome.bookmarks.CreateDetails
  ): Promise<chrome.bookmarks.BookmarkTreeNode> => {
    const targetParentId = String(payload.parentId || '')
    const destinationChildren = folderChildrenMap.get(targetParentId)
    if (!destinationChildren) {
      throw new Error(`Missing parent ${targetParentId}`)
    }
    nextCreatedId += 1
    const createdNode: chrome.bookmarks.BookmarkTreeNode = {
      id: String(nextCreatedId),
      title: String(payload.title || ''),
      url: payload.url,
      parentId: targetParentId,
      index: destinationChildren.length,
      dateAdded: 1700000100000
    } as chrome.bookmarks.BookmarkTreeNode
    const insertIndex =
      payload.index === undefined
        ? destinationChildren.length
        : Math.max(0, Math.min(destinationChildren.length, payload.index))
    destinationChildren.splice(insertIndex, 0, createdNode)
    refreshIndices(targetParentId)
    return { ...createdNode }
  }

  const removeBookmark = async (bookmarkId: string): Promise<void> => {
    const existingNode = nodeMap.get(String(bookmarkId))
    if (!existingNode) {
      throw new Error(`Missing bookmark ${bookmarkId}`)
    }
    const parentId = String(existingNode.parentId || '')
    const siblings = folderChildrenMap.get(parentId)
    if (siblings) {
      const foundIndex = siblings.findIndex((child) => String(child.id) === String(bookmarkId))
      if (foundIndex >= 0) {
        siblings.splice(foundIndex, 1)
        refreshIndices(parentId)
      }
    }
    nodeMap.delete(String(bookmarkId))
  }

  const loadBookmarkTagIndex = async (): Promise<BookmarkTagIndex> => ({
    version: 1,
    updatedAt: 1700000000000,
    records: { ...tagRecords }
  })

  const setBookmarkManualMetadata = async (
    target: { bookmarkId?: unknown; url?: unknown; title?: unknown; path?: unknown } | string,
    patch: { manualTags?: unknown; notes?: unknown }
  ): Promise<BookmarkTagIndex> => {
    const bookmarkId =
      typeof target === 'string' ? target : String(target.bookmarkId || '')
    const existing = tagRecords[bookmarkId]
    tagRecords[bookmarkId] = {
      schemaVersion: 1,
      bookmarkId,
      url: typeof target === 'string' ? existing?.url || '' : String(target.url || ''),
      normalizedUrl: '',
      duplicateKey: '',
      title: typeof target === 'string' ? existing?.title || '' : String(target.title || ''),
      path: typeof target === 'string' ? existing?.path || '' : String(target.path || ''),
      summary: '',
      contentType: '',
      topics: [],
      tags: [],
      aliases: [],
      confidence: 0,
      source: 'manual',
      model: '',
      extraction: { status: '', source: '', warnings: [] },
      generatedAt: 1700000000000,
      updatedAt: 1700000000000,
      ...(Array.isArray(patch.manualTags)
        ? { manualTags: patch.manualTags.map((tag) => String(tag)) }
        : {}),
      ...(typeof patch.notes === 'string' ? { notes: patch.notes } : {})
    }
    return await loadBookmarkTagIndex()
  }

  const removeBookmarkTagRecords = async (bookmarkIds: unknown[]): Promise<BookmarkTagIndex> => {
    const normalizedIds = bookmarkIds.map((item) => String(item))
    removedTagRecordIds.push(normalizedIds)
    for (const bookmarkId of normalizedIds) {
      delete tagRecords[bookmarkId]
    }
    return await loadBookmarkTagIndex()
  }

  const deleteBookmarksBatchToRecycle = async (
    items: readonly BatchRecycleBookmarkInput[],
    source = 'test-recycle'
  ): Promise<{ deletedIds: string[]; failedCount: number; recycleIds: string[] }> => {
    const deletedIds: string[] = []
    const recycleIds: string[] = []
    let failedCount = 0

    for (const item of items) {
      const liveNode = nodeMap.get(String(item.bookmarkId))
      if (!liveNode || liveNode.url !== item.url) {
        failedCount += 1
        continue
      }
      const recycleId = `rec-${nextRecycleSeq}`
      nextRecycleSeq += 1
      recycleStore.set(recycleId, {
        recycleId,
        bookmarkId: item.bookmarkId,
        title: item.title,
        url: item.url,
        parentId: item.parentId,
        index: item.index,
        path: item.path,
        source
      })
      await removeBookmark(item.bookmarkId)
      deletedIds.push(item.bookmarkId)
      recycleIds.push(recycleId)
    }

    return { deletedIds, failedCount, recycleIds }
  }

  const restoreBookmarksBatchFromRecycle = async (
    recycleIds: readonly string[]
  ): Promise<{ failedCount: number; remainingRecycleIds: string[]; restoredCount: number }> => {
    const orderedIds = recycleIds
      .slice()
      .sort((leftId, rightId) => {
        const leftEntry = recycleStore.get(leftId)
        const rightEntry = recycleStore.get(rightId)
        return (leftEntry?.index ?? 0) - (rightEntry?.index ?? 0)
      })
    let restoredCount = 0
    const remainingRecycleIds: string[] = []

    for (const recycleId of orderedIds) {
      const entry = recycleStore.get(recycleId)
      if (!entry || !folderChildrenMap.has(entry.parentId)) {
        remainingRecycleIds.push(recycleId)
        continue
      }
      await createBookmark({
        parentId: entry.parentId,
        title: entry.title,
        url: entry.url,
        index: entry.index
      })
      recycleStore.delete(recycleId)
      restoredCount += 1
    }

    return {
      failedCount: remainingRecycleIds.length,
      remainingRecycleIds,
      restoredCount
    }
  }

  const runWithSuppression = async <Result>(
    operation: () => Promise<Result>,
    reason: string
  ): Promise<Result> => {
    suppressionReasons.push(reason)
    return await operation()
  }

  const getFolderUrls = (folderId: string): string[] => {
    return (folderChildrenMap.get(folderId) || [])
      .filter((child) => Boolean(child.url))
      .map((child) => String(child.url))
  }

  const getFolderBookmarkIds = (folderId: string): string[] => {
    return (folderChildrenMap.get(folderId) || [])
      .filter((child) => Boolean(child.url))
      .map((child) => String(child.id))
  }

  const seedTagRecord = (bookmarkId: string, manualTags: string[], notes: string) => {
    const existing = nodeMap.get(bookmarkId)
    tagRecords[bookmarkId] = {
      schemaVersion: 1,
      bookmarkId,
      url: String(existing?.url || 'https://example.com/seeded'),
      normalizedUrl: '',
      duplicateKey: '',
      title: String(existing?.title || 'Seeded'),
      path: '',
      summary: '',
      contentType: '',
      topics: [],
      tags: [],
      manualTags,
      notes,
      aliases: [],
      confidence: 0,
      source: 'manual',
      model: '',
      extraction: { status: '', source: '', warnings: [] },
      generatedAt: 1700000000000,
      updatedAt: 1700000000000
    }
  }

  const mutateExternalUrl = (bookmarkId: string, nextUrl: string) => {
    const targetNode = nodeMap.get(bookmarkId)
    if (targetNode) {
      targetNode.url = nextUrl
    }
  }

  return {
    deps: {
      getBookmarkById,
      getChildren,
      moveBookmark,
      createBookmark,
      removeBookmark,
      loadBookmarkTagIndex,
      setBookmarkManualMetadata,
      removeBookmarkTagRecords,
      deleteBookmarksBatchToRecycle,
      restoreBookmarksBatchFromRecycle,
      runWithSuppression,
      now: () => 1700000500000
    },
    tagRecords,
    recycleStore,
    suppressionReasons,
    removedTagRecordIds,
    getFolderUrls,
    getFolderBookmarkIds,
    seedTagRecord,
    mutateExternalUrl,
    removeExternalBookmark: removeBookmark,
    moveExternalBookmark: moveBookmark
  }
}

test('collectComparableFolderOptions excludes root 0 and computes direct/subtree counts, depth, and parentId', () => {
  const tree = [
    makeFolder(BOOKMARK_ROOT_CONTAINER_ID, '', [
      makeFolder('1', '书签栏', [
        makeBookmark('101', 'Alpha', 'https://alpha.example.com/'),
        makeFolder('10', '开发', [
          makeBookmark('102', 'MDN', 'https://developer.mozilla.org/'),
          makeFolder('11', '前端', [
            makeBookmark('103', 'React', 'https://react.dev/'),
            makeBookmark('104', 'Vite', 'https://vite.dev/')
          ])
        ])
      ]),
      makeFolder('2', '其他书签', [])
    ])
  ]

  const options = collectComparableFolderOptions(tree)
  assert.deepEqual(
    options.map((option) => ({
      folderId: option.folderId,
      path: option.path,
      depth: option.depth,
      parentId: option.parentId,
      directBookmarkCount: option.directBookmarkCount,
      subtreeBookmarkCount: option.subtreeBookmarkCount,
      directFolderCount: option.directFolderCount
    })),
    [
      {
        folderId: '1',
        path: '书签栏',
        depth: 0,
        parentId: '0',
        directBookmarkCount: 1,
        subtreeBookmarkCount: 4,
        directFolderCount: 1
      },
      {
        folderId: '10',
        path: '书签栏 / 开发',
        depth: 1,
        parentId: '1',
        directBookmarkCount: 1,
        subtreeBookmarkCount: 3,
        directFolderCount: 1
      },
      {
        folderId: '11',
        path: '书签栏 / 开发 / 前端',
        depth: 2,
        parentId: '10',
        directBookmarkCount: 2,
        subtreeBookmarkCount: 2,
        directFolderCount: 0
      },
      {
        folderId: '2',
        path: '其他书签',
        depth: 0,
        parentId: '0',
        directBookmarkCount: 0,
        subtreeBookmarkCount: 0,
        directFolderCount: 0
      }
    ]
  )
})

test('compareBookmarkFolders distinguishes recursive vs non-recursive scope and preserves internal duplicates', () => {
  const tree = [
    makeFolder(BOOKMARK_ROOT_CONTAINER_ID, '', [
      makeFolder('10', '主目录', [
        makeBookmark('a1', 'Shared One', 'https://shared.example.com/one'),
        makeBookmark('a2', 'Only A Direct', 'https://only-a.example.com/direct'),
        makeFolder('11', '子目录A', [
          makeBookmark('a3', 'Nested Match', 'https://nested.example.com/match')
        ])
      ]),
      makeFolder('20', '对比目录', [
        makeBookmark('b1', 'Shared One', 'https://shared.example.com/one'),
        makeBookmark('b2', 'Shared One Duplicate', 'https://shared.example.com/one'),
        makeBookmark('b3', 'Only B Direct', 'https://only-b.example.com/direct'),
        makeFolder('21', '子目录B', [
          makeBookmark('b4', 'Nested Match', 'https://nested.example.com/match'),
          makeBookmark('b5', 'Only B Nested', 'https://only-b.example.com/nested')
        ])
      ])
    ])
  ]

  const directResult = compareBookmarkFolders(tree, '10', '20', { recursive: false })
  assert.equal(directResult.summary.totalInA, 2)
  assert.equal(directResult.summary.totalInB, 3)
  assert.equal(directResult.summary.uniqueUrlsInA, 2)
  assert.equal(directResult.summary.uniqueUrlsInB, 2)
  assert.equal(directResult.summary.onlyInACount, 1)
  assert.equal(directResult.summary.onlyInBCount, 1)
  assert.equal(directResult.summary.sharedExactCount, 0)
  assert.equal(directResult.summary.sharedTitleDiffCount, 1)
  assert.equal(directResult.summary.duplicateEntriesInBCount, 2)
  assert.deepEqual(
    directResult.sharedTitleDiff[0].entriesInB.map((entry) => entry.id),
    ['b1', 'b2']
  )

  const recursiveResult = compareBookmarkFolders(tree, '10', '20', { recursive: true })
  assert.equal(recursiveResult.summary.totalInA, 3)
  assert.equal(recursiveResult.summary.totalInB, 5)
  assert.equal(recursiveResult.summary.onlyInACount, 1)
  assert.equal(recursiveResult.summary.onlyInBCount, 2)
  assert.equal(recursiveResult.summary.sharedExactCount, 1)
  assert.equal(recursiveResult.summary.sharedTitleDiffCount, 1)
  assert.equal(recursiveResult.summary.duplicateEntriesInBCount, 3)
  assert.equal(recursiveResult.sharedExact[0].entriesInA[0].folderPath, '主目录 / 子目录A')
  assert.equal(recursiveResult.sharedExact[0].entriesInB[0].folderPath, '对比目录 / 子目录B')
  assert.deepEqual(
    recursiveResult.onlyInB.map((entry) => entry.id),
    ['b3', 'b5']
  )
})

test('compareBookmarkFolders matches canonical URLs (case, default port, root trailing slash) and detects title diffs', () => {
  const tree = [
    makeFolder(BOOKMARK_ROOT_CONTAINER_ID, '', [
      makeFolder('10', '基准夹', [
        makeBookmark('a1', '  Example Home  ', 'HTTPS://EXAMPLE.COM:443'),
        makeBookmark('a2', 'Docs Title A', 'http://DOCS.Example.org:80/guide'),
        makeBookmark('a3', 'Path Without Slash', 'https://example.org/docs')
      ]),
      makeFolder('20', '待对比夹', [
        makeBookmark('b1', 'Example Home', 'https://example.com/'),
        makeBookmark('b2', 'Docs Title B', 'http://docs.example.org/guide'),
        makeBookmark('b3', 'Path With Slash', 'https://example.org/docs/')
      ])
    ])
  ]

  const result = compareBookmarkFolders(tree, '10', '20', { recursive: false })
  assert.equal(result.summary.sharedExactCount, 1)
  assert.equal(result.sharedExact[0].title, 'Example Home')
  assert.equal(result.sharedExact[0].duplicateKey, 'https://example.com/')

  assert.equal(result.summary.sharedTitleDiffCount, 1)
  assert.equal(result.sharedTitleDiff[0].titleInA, 'Docs Title A')
  assert.equal(result.sharedTitleDiff[0].titleInB, 'Docs Title B')
  assert.equal(result.sharedTitleDiff[0].duplicateKey, 'http://docs.example.org/guide')

  assert.equal(result.summary.onlyInACount, 1)
  assert.equal(result.summary.onlyInBCount, 1)
  assert.equal(result.onlyInA[0].id, 'a3')
  assert.equal(result.onlyInB[0].id, 'b3')
})

test('same-folder selection is intercepted in compare, merge, and dedupe', async () => {
  const tree = [
    makeFolder(BOOKMARK_ROOT_CONTAINER_ID, '', [
      makeFolder('10', '工作', [
        makeBookmark('bm1', 'Docs', 'https://docs.example.com/', '10', 0)
      ])
    ])
  ]

  const compareResult = compareBookmarkFolders(tree, '10', '10', { recursive: true })
  assert.equal(compareResult.isSameFolder, true)
  assert.equal(compareResult.ancestorRelation, 'same')
  assert.equal(compareResult.summary.totalInA, 0)
  assert.equal(compareResult.summary.totalInB, 0)
  assert.equal(compareResult.onlyInB.length, 0)

  const env = createSimulatedEnvironment(tree)
  const sampleEntry = {
    id: 'bm1',
    title: 'Docs',
    url: 'https://docs.example.com/',
    parentId: '10',
    index: 0,
    folderPath: '工作',
    dateAdded: 1700000000000,
    duplicateKey: 'https://docs.example.com/',
    domain: 'docs.example.com'
  }

  const mergeResult = await mergeUniqueFromBIntoA(
    {
      targetFolderAId: '10',
      sourceFolderBId: '10',
      entriesFromB: [sampleEntry],
      mode: 'move'
    },
    env.deps
  )
  assert.equal(mergeResult.movedCount, 0)
  assert.equal(mergeResult.skippedCount, 1)
  assert.equal(mergeResult.undoSnapshot, null)

  const dedupeResult = await dedupeSharedBookmarksInB(
    {
      targetFolderAId: '10',
      sourceFolderBId: '10',
      entriesInB: [sampleEntry]
    },
    env.deps
  )
  assert.equal(dedupeResult.dedupedCount, 0)
  assert.equal(dedupeResult.skippedCount, 1)
  assert.equal(dedupeResult.undoSnapshot, null)
  assert.deepEqual(env.getFolderBookmarkIds('10'), ['bm1'])
})

test('isFolderDescendantOf and ancestor overlap exclusion prevent self-matching in recursive mode', () => {
  const tree = [
    makeFolder(BOOKMARK_ROOT_CONTAINER_ID, '', [
      makeFolder('10', '父目录', [
        makeBookmark('p1', 'Parent Only', 'https://parent-only.example.com/'),
        makeBookmark('p2', 'Shared Across Levels', 'https://shared.example.com/'),
        makeFolder('11', '子目录', [
          makeBookmark('c1', 'Child Unique', 'https://child-unique.example.com/'),
          makeBookmark('c2', 'Shared Across Levels', 'https://shared.example.com/'),
          makeFolder('12', '孙目录', [
            makeBookmark('g1', 'Grandchild Unique', 'https://grandchild.example.com/')
          ])
        ])
      ]),
      makeFolder('20', '兄弟目录', [])
    ])
  ]

  assert.equal(isFolderDescendantOf(tree, '11', '10'), true)
  assert.equal(isFolderDescendantOf(tree, '12', '10'), true)
  assert.equal(isFolderDescendantOf(tree, '10', '11'), false)
  assert.equal(isFolderDescendantOf(tree, '20', '10'), false)
  assert.equal(isFolderDescendantOf(tree, '10', '10'), false)
  assert.equal(isFolderDescendantOf(tree, '10', BOOKMARK_ROOT_CONTAINER_ID), false)

  const aContainsBRecursive = compareBookmarkFolders(tree, '10', '11', { recursive: true })
  assert.equal(aContainsBRecursive.ancestorRelation, 'a-contains-b')
  assert.equal(aContainsBRecursive.summary.hasAncestorOverlap, true)
  assert.equal(aContainsBRecursive.summary.totalInA, 2)
  assert.equal(aContainsBRecursive.summary.totalInB, 3)
  assert.equal(aContainsBRecursive.summary.sharedExactCount, 1)
  assert.equal(aContainsBRecursive.summary.onlyInBCount, 2)
  assert.deepEqual(
    aContainsBRecursive.onlyInB.map((entry) => entry.id),
    ['c1', 'g1']
  )

  const bContainsARecursive = compareBookmarkFolders(tree, '11', '10', { recursive: true })
  assert.equal(bContainsARecursive.ancestorRelation, 'b-contains-a')
  assert.equal(bContainsARecursive.summary.hasAncestorOverlap, true)
  assert.equal(bContainsARecursive.summary.totalInA, 3)
  assert.equal(bContainsARecursive.summary.totalInB, 2)
  assert.equal(bContainsARecursive.summary.onlyInBCount, 1)
  assert.deepEqual(
    bContainsARecursive.onlyInB.map((entry) => entry.id),
    ['p1']
  )

  const nonRecursiveRelation = compareBookmarkFolders(tree, '10', '11', { recursive: false })
  assert.equal(nonRecursiveRelation.ancestorRelation, 'a-contains-b')
  assert.equal(nonRecursiveRelation.summary.hasAncestorOverlap, false)
})

test('mergeUniqueFromBIntoA move mode + alsoDedupeSharedInB and undo restore exact positions', async () => {
  const tree = [
    makeFolder(BOOKMARK_ROOT_CONTAINER_ID, '', [
      makeFolder('10', '目录A', [
        makeBookmark('a1', 'Shared', 'https://shared.example.com/', '10', 0)
      ]),
      makeFolder('20', '目录B', [
        makeBookmark('b1', 'Unique First', 'https://u1.example.com/', '20', 0),
        makeBookmark('b2', 'Shared', 'https://shared.example.com/', '20', 1),
        makeBookmark('b3', 'Unique Third', 'https://u3.example.com/', '20', 2)
      ])
    ])
  ]

  const compareResult = compareBookmarkFolders(tree, '10', '20', { recursive: false })
  const env = createSimulatedEnvironment(tree)

  const mergeResult = await mergeUniqueFromBIntoA(
    {
      targetFolderAId: '10',
      targetFolderAPath: '目录A',
      sourceFolderBId: '20',
      sourceFolderBPath: '目录B',
      entriesFromB: compareResult.onlyInB,
      mode: 'move',
      alsoDedupeSharedInB: true,
      sharedEntriesInB: compareResult.sharedExact[0].entriesInB
    },
    env.deps
  )

  assert.equal(mergeResult.movedCount, 2)
  assert.equal(mergeResult.copiedCount, 0)
  assert.equal(mergeResult.dedupedCount, 1)
  assert.equal(mergeResult.skippedCount, 0)
  assert.equal(mergeResult.failedCount, 0)
  assert.ok(mergeResult.undoSnapshot)
  assert.deepEqual(env.suppressionReasons, ['folder-compare-merge'])
  assert.deepEqual(env.getFolderBookmarkIds('10'), ['a1', 'b1', 'b3'])
  assert.deepEqual(env.getFolderBookmarkIds('20'), [])
  assert.equal(env.recycleStore.size, 1)

  const undoResult = await undoFolderCompareOperation(mergeResult.undoSnapshot, env.deps)
  assert.equal(undoResult.restoredMovedCount, 2)
  assert.equal(undoResult.restoredDedupedCount, 1)
  assert.equal(undoResult.removedCopiedCount, 0)
  assert.equal(undoResult.restoredCount, 3)
  assert.equal(undoResult.failedCount, 0)
  assert.equal(undoResult.remainingSnapshot, null)
  assert.deepEqual(env.suppressionReasons, ['folder-compare-merge', 'folder-compare-undo'])
  assert.deepEqual(env.getFolderBookmarkIds('10'), ['a1'])
  assert.deepEqual(env.getFolderUrls('20'), [
    'https://u1.example.com/',
    'https://shared.example.com/',
    'https://u3.example.com/'
  ])
  assert.equal(env.recycleStore.size, 0)
})

test('mergeUniqueFromBIntoA copy mode copies manual tags & notes and undo deletes copies and metadata', async () => {
  const tree = [
    makeFolder(BOOKMARK_ROOT_CONTAINER_ID, '', [
      makeFolder('10', '目录A', [
        makeBookmark('a1', 'Existing', 'https://existing.example.com/', '10', 0)
      ]),
      makeFolder('20', '目录B', [
        makeBookmark('b1', 'Tagged Tool', 'https://tagged.example.com/', '20', 0),
        makeBookmark('b2', 'Plain Link', 'https://plain.example.com/', '20', 1)
      ])
    ])
  ]

  const compareResult = compareBookmarkFolders(tree, '10', '20', { recursive: false })
  const env = createSimulatedEnvironment(tree)
  env.seedTagRecord('b1', ['前端', '效率'], '非常实用的工具文档')

  const copyResult = await mergeUniqueFromBIntoA(
    {
      targetFolderAId: '10',
      targetFolderAPath: '目录A',
      sourceFolderBId: '20',
      sourceFolderBPath: '目录B',
      entriesFromB: compareResult.onlyInB,
      mode: 'copy'
    },
    env.deps
  )

  assert.equal(copyResult.movedCount, 0)
  assert.equal(copyResult.copiedCount, 2)
  assert.equal(copyResult.copiedMetadataCount, 1)
  assert.equal(copyResult.failedCount, 0)
  assert.ok(copyResult.undoSnapshot)
  assert.equal(copyResult.undoSnapshot.copiedEntries.length, 2)

  const copiedTaggedEntry = copyResult.undoSnapshot.copiedEntries.find(
    (entry) => entry.sourceBookmarkId === 'b1'
  )
  assert.ok(copiedTaggedEntry)
  assert.equal(copiedTaggedEntry.copiedMetadata, true)
  assert.deepEqual(env.tagRecords[copiedTaggedEntry.createdBookmarkId]?.manualTags, [
    '前端',
    '效率'
  ])
  assert.equal(
    env.tagRecords[copiedTaggedEntry.createdBookmarkId]?.notes,
    '非常实用的工具文档'
  )
  assert.deepEqual(env.getFolderBookmarkIds('20'), ['b1', 'b2'])
  assert.equal(env.getFolderBookmarkIds('10').length, 3)

  const undoResult = await undoFolderCompareOperation(copyResult.undoSnapshot, env.deps)
  assert.equal(undoResult.removedCopiedCount, 2)
  assert.equal(undoResult.restoredCount, 2)
  assert.equal(undoResult.failedCount, 0)
  assert.equal(undoResult.remainingSnapshot, null)
  assert.deepEqual(env.getFolderBookmarkIds('10'), ['a1'])
  assert.deepEqual(env.getFolderBookmarkIds('20'), ['b1', 'b2'])
  assert.equal(env.tagRecords[copiedTaggedEntry.createdBookmarkId], undefined)
  assert.deepEqual(env.removedTagRecordIds, [[copiedTaggedEntry.createdBookmarkId]])
  assert.deepEqual(env.tagRecords.b1?.manualTags, ['前端', '效率'])
})

test('dedupeSharedBookmarksInB sends duplicates to recycle bin and undo restores them accurately', async () => {
  const tree = [
    makeFolder(BOOKMARK_ROOT_CONTAINER_ID, '', [
      makeFolder('10', '保留夹A', [
        makeBookmark('a1', 'Shared One', 'https://one.example.com/', '10', 0),
        makeBookmark('a2', 'Shared Two A', 'https://two.example.com/', '10', 1)
      ]),
      makeFolder('20', '对比夹B', [
        makeBookmark('b1', 'Keep Unique', 'https://keep.example.com/', '20', 0),
        makeBookmark('b2', 'Shared One', 'https://one.example.com/', '20', 1),
        makeBookmark('b3', 'Shared Two B', 'https://two.example.com/', '20', 2)
      ])
    ])
  ]

  const compareResult = compareBookmarkFolders(tree, '10', '20', { recursive: false })
  const sharedInB = [
    ...compareResult.sharedExact.flatMap((pair) => pair.entriesInB),
    ...compareResult.sharedTitleDiff.flatMap((pair) => pair.entriesInB)
  ]
  assert.equal(sharedInB.length, 2)

  const env = createSimulatedEnvironment(tree)
  const dedupeResult = await dedupeSharedBookmarksInB(
    {
      targetFolderAId: '10',
      targetFolderAPath: '保留夹A',
      sourceFolderBId: '20',
      sourceFolderBPath: '对比夹B',
      entriesInB: sharedInB
    },
    env.deps
  )

  assert.equal(dedupeResult.dedupedCount, 2)
  assert.equal(dedupeResult.skippedCount, 0)
  assert.equal(dedupeResult.failedCount, 0)
  assert.ok(dedupeResult.undoSnapshot)
  assert.equal(dedupeResult.undoSnapshot.dedupedRecycleIds.length, 2)
  assert.deepEqual(env.getFolderBookmarkIds('20'), ['b1'])
  assert.equal(env.recycleStore.size, 2)

  const undoResult = await undoFolderCompareOperation(dedupeResult.undoSnapshot, env.deps)
  assert.equal(undoResult.restoredDedupedCount, 2)
  assert.equal(undoResult.restoredCount, 2)
  assert.equal(undoResult.failedCount, 0)
  assert.equal(undoResult.remainingSnapshot, null)
  assert.equal(env.recycleStore.size, 0)
  assert.deepEqual(env.getFolderUrls('20'), [
    'https://keep.example.com/',
    'https://one.example.com/',
    'https://two.example.com/'
  ])
})

test('external deletions and modifications are safely skipped during merge, dedupe, and undo', async () => {
  const tree = [
    makeFolder(BOOKMARK_ROOT_CONTAINER_ID, '', [
      makeFolder('10', '目录A', []),
      makeFolder('20', '目录B', [
        makeBookmark('b1', 'Deleted Before Merge', 'https://deleted.example.com/', '20', 0),
        makeBookmark('b2', 'Edited Before Merge', 'https://edited.example.com/', '20', 1),
        makeBookmark('b3', 'Valid Move', 'https://valid.example.com/', '20', 2),
        makeBookmark('b4', 'Valid Copy', 'https://copy-valid.example.com/', '20', 3)
      ]),
      makeFolder('30', '其他目录', [])
    ])
  ]

  const compareResult = compareBookmarkFolders(tree, '10', '20', { recursive: false })
  const env = createSimulatedEnvironment(tree)

  await env.removeExternalBookmark('b1')
  env.mutateExternalUrl('b2', 'https://externally-changed.example.com/')

  const moveMergeResult = await mergeUniqueFromBIntoA(
    {
      targetFolderAId: '10',
      sourceFolderBId: '20',
      entriesFromB: compareResult.onlyInB.slice(0, 3),
      mode: 'move'
    },
    env.deps
  )
  assert.equal(moveMergeResult.movedCount, 1)
  assert.equal(moveMergeResult.skippedCount, 2)
  assert.equal(moveMergeResult.failedCount, 0)
  assert.ok(moveMergeResult.undoSnapshot)

  await env.moveExternalBookmark('b3', '30')
  const skippedMoveUndo = await undoFolderCompareOperation(moveMergeResult.undoSnapshot, env.deps)
  assert.equal(skippedMoveUndo.restoredMovedCount, 0)
  assert.equal(skippedMoveUndo.skippedCount, 1)
  assert.equal(skippedMoveUndo.failedCount, 0)
  assert.deepEqual(env.getFolderBookmarkIds('30'), ['b3'])

  const copyMergeResult = await mergeUniqueFromBIntoA(
    {
      targetFolderAId: '10',
      sourceFolderBId: '20',
      entriesFromB: [compareResult.onlyInB[3]],
      mode: 'copy'
    },
    env.deps
  )
  assert.equal(copyMergeResult.copiedCount, 1)
  assert.ok(copyMergeResult.undoSnapshot)
  const createdCopyId = copyMergeResult.undoSnapshot.copiedEntries[0].createdBookmarkId

  await env.removeExternalBookmark(createdCopyId)
  const skippedCopyUndo = await undoFolderCompareOperation(copyMergeResult.undoSnapshot, env.deps)
  assert.equal(skippedCopyUndo.removedCopiedCount, 0)
  assert.equal(skippedCopyUndo.skippedCount, 1)
  assert.equal(skippedCopyUndo.failedCount, 0)
})

test('buildFolderCompareUndoSnapshot normalizes inputs and deduplicates recycleIds', () => {
  const snapshot = buildFolderCompareUndoSnapshot({
    targetFolderAId: ' 10 ',
    targetFolderAPath: '目录A',
    sourceFolderBId: ' 20 ',
    sourceFolderBPath: '目录B',
    movedEntries: [
      {
        bookmarkId: '',
        title: 'Invalid',
        url: 'https://invalid.example.com/',
        originalParentId: '20',
        originalIndex: 0,
        targetFolderId: '10'
      },
      {
        bookmarkId: 'b1',
        title: 'Valid',
        url: 'https://valid.example.com/',
        originalParentId: '20',
        originalIndex: -3,
        targetFolderId: '10'
      }
    ],
    dedupedRecycleIds: ['rec-1', ' rec-1 ', '', 'rec-2'],
    createdAt: 1700000999000
  })

  assert.equal(hasUndoableFolderCompareChanges(snapshot), true)
  assert.equal(snapshot.targetFolderAId, '10')
  assert.equal(snapshot.sourceFolderBId, '20')
  assert.equal(snapshot.movedEntries.length, 1)
  assert.equal(snapshot.movedEntries[0].originalIndex, 0)
  assert.deepEqual(snapshot.dedupedRecycleIds, ['rec-1', 'rec-2'])
  assert.equal(
    hasUndoableFolderCompareChanges(
      buildFolderCompareUndoSnapshot({ targetFolderAId: '10' })
    ),
    false
  )
})
