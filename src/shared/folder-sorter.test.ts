import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ALL_FOLDERS_TARGET_ID,
  BOOKMARK_ROOT_CONTAINER_ID,
  applyFolderSortPlan,
  extractNormalizedDomain,
  listSortableFolders,
  planFolderSort,
  undoFolderSort
} from './folder-sorter.js'

function makeBookmark(
  id: string,
  title: string,
  url: string,
  dateAdded?: number
): chrome.bookmarks.BookmarkTreeNode {
  return {
    id,
    title,
    url,
    ...(dateAdded !== undefined ? { dateAdded } : {})
  } as chrome.bookmarks.BookmarkTreeNode
}

function makeFolder(
  id: string,
  title: string,
  children: chrome.bookmarks.BookmarkTreeNode[] = [],
  dateAdded?: number
): chrome.bookmarks.BookmarkTreeNode {
  return {
    id,
    title,
    children,
    ...(dateAdded !== undefined ? { dateAdded } : {})
  } as chrome.bookmarks.BookmarkTreeNode
}

function createSimulatedBookmarkStore(tree: chrome.bookmarks.BookmarkTreeNode[]) {
  const childrenByFolderId = new Map<string, chrome.bookmarks.BookmarkTreeNode[]>()
  const moveCalls: Array<{ bookmarkId: string; parentId: string; index: number | undefined }> = []

  const registerFolder = (folderNode: chrome.bookmarks.BookmarkTreeNode) => {
    if (!folderNode.url) {
      const clonedChildren = (folderNode.children || []).map((child) => ({ ...child }))
      childrenByFolderId.set(String(folderNode.id), clonedChildren)
      for (const childNode of folderNode.children || []) {
        if (!childNode.url) {
          registerFolder(childNode)
        }
      }
    }
  }

  for (const rootNode of tree) {
    registerFolder(rootNode)
  }

  const getChildren = async (folderId: string): Promise<chrome.bookmarks.BookmarkTreeNode[]> => {
    const list = childrenByFolderId.get(folderId)
    if (!list) {
      throw new Error(`Missing folder ${folderId}`)
    }
    return list.map((child) => ({ ...child }))
  }

  const moveBookmark = async (
    bookmarkId: string,
    parentId: string,
    index?: number
  ): Promise<chrome.bookmarks.BookmarkTreeNode> => {
    moveCalls.push({ bookmarkId, parentId, index })
    const list = childrenByFolderId.get(parentId)
    if (!list) {
      throw new Error(`Missing parent folder ${parentId}`)
    }
    const currentIndex = list.findIndex((child) => String(child.id) === bookmarkId)
    if (currentIndex < 0) {
      throw new Error(`Missing bookmark ${bookmarkId} in ${parentId}`)
    }
    const [removedNode] = list.splice(currentIndex, 1)
    const rawTargetIndex = index === undefined ? list.length : index
    const chromeAdjustedIndex =
      rawTargetIndex > currentIndex ? rawTargetIndex - 1 : rawTargetIndex
    const clampedIndex = Math.max(0, Math.min(list.length, chromeAdjustedIndex))
    list.splice(clampedIndex, 0, removedNode)
    return { ...removedNode, parentId, index: clampedIndex }
  }

  const deleteChild = (folderId: string, bookmarkId: string) => {
    const list = childrenByFolderId.get(folderId)
    if (!list) {
      return
    }
    const targetIndex = list.findIndex((child) => String(child.id) === bookmarkId)
    if (targetIndex >= 0) {
      list.splice(targetIndex, 1)
    }
  }

  const getOrderIds = (folderId: string): string[] => {
    return (childrenByFolderId.get(folderId) || []).map((child) => String(child.id))
  }

  return {
    getChildren,
    moveBookmark,
    deleteChild,
    getOrderIds,
    moveCalls
  }
}

test('extractNormalizedDomain strips www, lowercases host, and returns empty for non-http', () => {
  assert.equal(extractNormalizedDomain('https://WWW.GitHub.com/openai'), 'github.com')
  assert.equal(extractNormalizedDomain('http://docs.example.org/guide'), 'docs.example.org')
  assert.equal(extractNormalizedDomain('chrome://extensions'), '')
  assert.equal(extractNormalizedDomain('javascript:void(0)'), '')
  assert.equal(extractNormalizedDomain('file:///tmp/test.html'), '')
  assert.equal(extractNormalizedDomain('not-a-url'), '')
  assert.equal(extractNormalizedDomain(undefined), '')
})

test('title-asc and title-desc sort Chinese Pinyin and natural numbers accurately', () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('b10', '第10章 架构', 'https://example.com/10'),
        makeBookmark('b-zhihu', '知乎', 'https://zhihu.com'),
        makeBookmark('b2', '第2章 基础', 'https://example.com/2'),
        makeBookmark('b-ali', '阿里', 'https://alibaba.com'),
        makeBookmark('b-baidu', '百度', 'https://baidu.com'),
        makeBookmark('b1', '第1章 引言', 'https://example.com/1')
      ])
    ])
  ]

  const ascPlan = planFolderSort(tree, '1', {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: false
  })
  assert.equal(ascPlan.changedFolderCount, 1)
  assert.deepEqual(ascPlan.folders[0].targetOrderIds, [
    'b-ali',
    'b-baidu',
    'b1',
    'b2',
    'b10',
    'b-zhihu'
  ])

  const descPlan = planFolderSort(tree, '1', {
    mode: 'title-desc',
    foldersFirst: true,
    recursive: false
  })
  assert.equal(descPlan.changedFolderCount, 1)
  assert.deepEqual(descPlan.folders[0].targetOrderIds, [
    'b-zhihu',
    'b10',
    'b2',
    'b1',
    'b-baidu',
    'b-ali'
  ])
})

test('domain-asc groups by normalized domain, tie-breaks by title, and handles foldersFirst', () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('bm-z-github', 'Zeta Repo', 'https://www.github.com/zeta'),
        makeFolder('sub-b', '文档'),
        makeBookmark('bm-chrome', '扩展管理', 'chrome://extensions'),
        makeBookmark('bm-a-github', 'Alpha Repo', 'https://GITHUB.com/alpha'),
        makeBookmark('bm-apple', 'Apple', 'https://www.apple.com'),
        makeFolder('sub-a', '工具')
      ])
    ])
  ]

  const foldersFirstPlan = planFolderSort(tree, '1', {
    mode: 'domain-asc',
    foldersFirst: true,
    recursive: false
  })
  assert.equal(foldersFirstPlan.changedFolderCount, 1)
  assert.deepEqual(foldersFirstPlan.folders[0].targetOrderIds, [
    'sub-a',
    'sub-b',
    'bm-apple',
    'bm-a-github',
    'bm-z-github',
    'bm-chrome'
  ])

  const mixedPlan = planFolderSort(tree, '1', {
    mode: 'domain-asc',
    foldersFirst: false,
    recursive: false
  })
  assert.equal(mixedPlan.changedFolderCount, 1)
  assert.deepEqual(mixedPlan.folders[0].targetOrderIds, [
    'bm-apple',
    'bm-a-github',
    'bm-z-github',
    'sub-a',
    'bm-chrome',
    'sub-b'
  ])
})

test('skips unmodifiable managed folders, sorts untitled bookmarks by URL, and returns failedFolders on undo failure', async () => {
  const managedFolder: chrome.bookmarks.BookmarkTreeNode = {
    id: '99',
    title: 'Managed Bookmarks',
    syncing: false,
    unmodifiable: 'managed',
    children: [
      makeBookmark('m-b', 'Zeta', 'https://z.example.com'),
      makeBookmark('m-a', 'Alpha', 'https://a.example.com')
    ]
  }
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('bm-z', '', 'https://zeta.example.com'),
        makeBookmark('bm-m', 'Middle', 'https://middle.example.com'),
        makeBookmark('bm-a', '', 'https://alpha.example.com')
      ]),
      managedFolder
    ])
  ]

  const listed = listSortableFolders(tree)
  assert.equal(listed.some((item) => item.folderId === '99'), false)

  const plan = planFolderSort(tree, 'all', {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: true
  })
  assert.equal(plan.folders.length, 1)
  assert.equal(plan.folders[0].folderId, '1')
  assert.deepEqual(plan.folders[0].targetOrderIds, ['bm-a', 'bm-z', 'bm-m'])

  const failedUndo = await undoFolderSort(
    {
      folders: [{ folderId: '1', folderTitle: '书签栏', originalOrderIds: ['bm-z', 'bm-m', 'bm-a'] }]
    },
    {
      getChildren: async () => {
        throw new Error('temporary read failure')
      },
      suppressAutoMutations: false
    }
  )
  assert.equal(failedUndo.failedCount, 1)
  assert.equal(failedUndo.failedFolders?.length, 1)
  assert.equal(failedUndo.failedFolders?.[0].folderId, '1')
})

test('date-desc and date-asc compare dateAdded with title and original index tie-breaks', () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('bm-old', 'Beta Old', 'https://example.com/old', 1000),
        makeBookmark('bm-tie-b', 'Same Date B', 'https://example.com/tb', 2000),
        makeBookmark('bm-missing', 'No Date', 'https://example.com/nodate'),
        makeBookmark('bm-new', 'Newest', 'https://example.com/new', 3000),
        makeBookmark('bm-tie-a', 'Same Date A', 'https://example.com/ta', 2000),
        makeFolder('sub-mid', 'Subfolder', [], 2500)
      ])
    ])
  ]

  const descFoldersFirst = planFolderSort(tree, '1', {
    mode: 'date-desc',
    foldersFirst: true,
    recursive: false
  })
  assert.deepEqual(descFoldersFirst.folders[0].targetOrderIds, [
    'sub-mid',
    'bm-new',
    'bm-tie-a',
    'bm-tie-b',
    'bm-old',
    'bm-missing'
  ])

  const descMixed = planFolderSort(tree, '1', {
    mode: 'date-desc',
    foldersFirst: false,
    recursive: false
  })
  assert.deepEqual(descMixed.folders[0].targetOrderIds, [
    'bm-new',
    'sub-mid',
    'bm-tie-a',
    'bm-tie-b',
    'bm-old',
    'bm-missing'
  ])

  const ascMixed = planFolderSort(tree, '1', {
    mode: 'date-asc',
    foldersFirst: false,
    recursive: false
  })
  assert.deepEqual(ascMixed.folders[0].targetOrderIds, [
    'bm-missing',
    'bm-old',
    'bm-tie-a',
    'bm-tie-b',
    'sub-mid',
    'bm-new'
  ])
})

test('foldersFirst true vs false works properly for title sorting', () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('bm-a', 'AAA Bookmark', 'https://a.example.com'),
        makeFolder('sub-z', 'ZZZ Folder'),
        makeBookmark('bm-m', 'MMM Bookmark', 'https://m.example.com'),
        makeFolder('sub-b', 'BBB Folder')
      ])
    ])
  ]

  const withFoldersFirst = planFolderSort(tree, '1', {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: false
  })
  assert.deepEqual(withFoldersFirst.folders[0].targetOrderIds, [
    'sub-b',
    'sub-z',
    'bm-a',
    'bm-m'
  ])

  const withoutFoldersFirst = planFolderSort(tree, '1', {
    mode: 'title-asc',
    foldersFirst: false,
    recursive: false
  })
  assert.deepEqual(withoutFoldersFirst.folders[0].targetOrderIds, [
    'bm-a',
    'sub-b',
    'bm-m',
    'sub-z'
  ])
})

test('recursive flag and targetFolderId all scan correctly while never sorting root 0', () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('b-bar-2', 'Zeta', 'https://z.example.com'),
        makeBookmark('b-bar-1', 'Alpha', 'https://a.example.com'),
        makeFolder('10', '技术', [
          makeBookmark('b-sub-2', 'Rust', 'https://rust-lang.org'),
          makeBookmark('b-sub-1', 'Go', 'https://go.dev')
        ])
      ]),
      makeFolder('2', '其他书签', [
        makeBookmark('b-other-2', 'Youtube', 'https://youtube.com'),
        makeBookmark('b-other-1', 'Bilibili', 'https://bilibili.com')
      ]),
      makeFolder('3', '移动设备书签', [
        makeBookmark('b-mob-1', 'Alpha', 'https://alpha.example.com'),
        makeBookmark('b-mob-2', 'Beta', 'https://beta.example.com')
      ])
    ])
  ]

  const rootContainerPlan = planFolderSort(tree, BOOKMARK_ROOT_CONTAINER_ID, {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: true
  })
  assert.equal(rootContainerPlan.totalFoldersScanned, 0)
  assert.equal(rootContainerPlan.changedFolderCount, 0)

  const allNonRecursive = planFolderSort(tree, ALL_FOLDERS_TARGET_ID, {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: false
  })
  assert.equal(allNonRecursive.totalFoldersScanned, 3)
  assert.equal(allNonRecursive.changedFolderCount, 2)
  assert.deepEqual(
    allNonRecursive.folders.map((folderPlan) => folderPlan.folderId),
    ['1', '2']
  )

  const allRecursive = planFolderSort(tree, ALL_FOLDERS_TARGET_ID, {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: true
  })
  assert.equal(allRecursive.totalFoldersScanned, 4)
  assert.equal(allRecursive.changedFolderCount, 3)
  assert.deepEqual(
    allRecursive.folders.map((folderPlan) => folderPlan.folderId),
    ['1', '10', '2']
  )
  assert.equal(allRecursive.folders[1].folderPath, '书签栏 / 技术')

  const singleNonRecursive = planFolderSort(tree, '1', {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: false
  })
  assert.equal(singleNonRecursive.totalFoldersScanned, 1)
  assert.deepEqual(
    singleNonRecursive.folders.map((folderPlan) => folderPlan.folderId),
    ['1']
  )

  const singleRecursive = planFolderSort(tree, '1', {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: true
  })
  assert.equal(singleRecursive.totalFoldersScanned, 2)
  assert.deepEqual(
    singleRecursive.folders.map((folderPlan) => folderPlan.folderId),
    ['1', '10']
  )
})

test('already-sorted folder produces no-op plan with changedFolderCount 0', () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeFolder('sub-1', '开发'),
        makeBookmark('b1', 'Alpha', 'https://a.example.com'),
        makeBookmark('b2', 'Beta', 'https://b.example.com'),
        makeBookmark('b3', 'Gamma', 'https://g.example.com')
      ])
    ])
  ]

  const plan = planFolderSort(tree, '1', {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: true
  })
  assert.equal(plan.totalFoldersScanned, 2)
  assert.equal(plan.changedFolderCount, 0)
  assert.equal(plan.movedItemCount, 0)
  assert.deepEqual(plan.folders, [])
})

test('planFolderSort and listSortableFolders guard against cycles and deep trees', () => {
  const folderA = makeFolder('cycle-a', 'Folder A', [
    makeBookmark('ca-2', 'Zeta', 'https://z.example.com'),
    makeBookmark('ca-1', 'Alpha', 'https://a.example.com')
  ])
  const folderB = makeFolder('cycle-b', 'Folder B', [folderA])
  folderA.children?.push(folderB)

  const cyclicTree = [makeFolder('0', '', [folderA])]
  const listedFolders = listSortableFolders(cyclicTree)
  assert.deepEqual(
    listedFolders.map((item) => item.folderId),
    ['cycle-a', 'cycle-b']
  )

  const cyclePlan = planFolderSort(cyclicTree, ALL_FOLDERS_TARGET_ID, {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: true
  })
  assert.equal(cyclePlan.totalFoldersScanned, 2)
  assert.equal(cyclePlan.changedFolderCount, 1)

  let deepestNode = makeFolder('deep-80', 'Deep 80', [
    makeBookmark('d2', 'Zeta', 'https://z.example.com'),
    makeBookmark('d1', 'Alpha', 'https://a.example.com')
  ])
  for (let depthIndex = 79; depthIndex >= 1; depthIndex -= 1) {
    deepestNode = makeFolder(`deep-${depthIndex}`, `Deep ${depthIndex}`, [deepestNode])
  }
  const deepTree = [makeFolder('0', '', [deepestNode])]
  const deepPlan = planFolderSort(deepTree, ALL_FOLDERS_TARGET_ID, {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: true
  })
  assert.ok(deepPlan.totalFoldersScanned <= 65)
})

test('applyFolderSortPlan achieves exact Chrome move order and undoFolderSort restores even after deletion', async () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('id-d', 'Delta', 'https://delta.example.com'),
        makeBookmark('id-b', 'Beta', 'https://beta.example.com'),
        makeBookmark('id-e', 'Echo', 'https://echo.example.com'),
        makeBookmark('id-a', 'Alpha', 'https://alpha.example.com'),
        makeBookmark('id-c', 'Charlie', 'https://charlie.example.com')
      ]),
      makeFolder('2', '其他书签', [
        makeBookmark('id-1', 'Alpha', 'https://alpha.example.com'),
        makeBookmark('id-2', 'Beta', 'https://beta.example.com')
      ])
    ])
  ]

  const store = createSimulatedBookmarkStore(tree)
  const plan = planFolderSort(tree, ALL_FOLDERS_TARGET_ID, {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: true
  })
  assert.equal(plan.changedFolderCount, 1)
  assert.deepEqual(plan.folders[0].targetOrderIds, ['id-a', 'id-b', 'id-c', 'id-d', 'id-e'])

  const suppressionReasons: string[] = []
  const applyResult = await applyFolderSortPlan(plan, {
    getChildren: store.getChildren,
    moveBookmark: store.moveBookmark,
    runWithSuppression: async (operation, reason) => {
      suppressionReasons.push(reason)
      return await operation()
    }
  })

  assert.deepEqual(suppressionReasons, ['folder-sort-apply'])
  assert.equal(applyResult.failedCount, 0)
  assert.equal(applyResult.changedFolderCount, 1)
  assert.ok(applyResult.movedCount > 0)
  assert.deepEqual(store.getOrderIds('1'), ['id-a', 'id-b', 'id-c', 'id-d', 'id-e'])
  assert.deepEqual(store.getOrderIds('2'), ['id-1', 'id-2'])
  assert.equal(applyResult.undoSnapshot.folders.length, 1)
  assert.deepEqual(applyResult.undoSnapshot.folders[0].originalOrderIds, [
    'id-d',
    'id-b',
    'id-e',
    'id-a',
    'id-c'
  ])

  store.deleteChild('1', 'id-e')
  assert.deepEqual(store.getOrderIds('1'), ['id-a', 'id-b', 'id-c', 'id-d'])

  const undoResult = await undoFolderSort(applyResult.undoSnapshot, {
    getChildren: store.getChildren,
    moveBookmark: store.moveBookmark,
    suppressAutoMutations: false
  })

  assert.equal(undoResult.failedCount, 0)
  assert.ok(undoResult.restoredCount > 0)
  assert.deepEqual(store.getOrderIds('1'), ['id-d', 'id-b', 'id-a', 'id-c'])
})

test('applyFolderSortPlan only records actually modified folders and handles move failures', async () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '正常目录', [
        makeBookmark('f1-b', 'Beta', 'https://b.example.com'),
        makeBookmark('f1-a', 'Alpha', 'https://a.example.com')
      ]),
      makeFolder('2', '失败目录', [
        makeBookmark('f2-b', 'Beta', 'https://b.example.com'),
        makeBookmark('f2-a', 'Alpha', 'https://a.example.com')
      ])
    ])
  ]

  const store = createSimulatedBookmarkStore(tree)
  const plan = planFolderSort(tree, ALL_FOLDERS_TARGET_ID, {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: false
  })
  assert.equal(plan.changedFolderCount, 2)

  const applyResult = await applyFolderSortPlan(plan, {
    getChildren: store.getChildren,
    moveBookmark: async (bookmarkId, parentId, index) => {
      if (parentId === '2') {
        throw new Error('Permission denied')
      }
      return await store.moveBookmark(bookmarkId, parentId, index)
    },
    suppressAutoMutations: false
  })

  assert.equal(applyResult.changedFolderCount, 1)
  assert.equal(applyResult.movedCount, 1)
  assert.equal(applyResult.failedCount, 1)
  assert.deepEqual(store.getOrderIds('1'), ['f1-a', 'f1-b'])
  assert.deepEqual(store.getOrderIds('2'), ['f2-b', 'f2-a'])
  assert.deepEqual(
    applyResult.undoSnapshot.folders.map((record) => record.folderId),
    ['1']
  )
})
