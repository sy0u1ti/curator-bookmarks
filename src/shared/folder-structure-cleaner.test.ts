import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyFolderStructureClean,
  hasUndoableFolderStructureCleanChanges,
  scanFolderStructureIssues,
  undoFolderStructureClean,
  type FolderStructureCleanExecutionDeps
} from './folder-structure-cleaner.js'

function makeBookmark(
  id: string,
  title: string,
  url: string,
  parentId?: string,
  index?: number
): chrome.bookmarks.BookmarkTreeNode {
  return {
    id,
    title,
    url,
    ...(parentId !== undefined ? { parentId } : {}),
    ...(index !== undefined ? { index } : {})
  } as chrome.bookmarks.BookmarkTreeNode
}

function makeFolder(
  id: string,
  title: string,
  children: chrome.bookmarks.BookmarkTreeNode[] = [],
  extra: Record<string, unknown> = {}
): chrome.bookmarks.BookmarkTreeNode {
  return {
    id,
    title,
    children,
    ...extra
  } as chrome.bookmarks.BookmarkTreeNode
}

function createSimulatedBookmarkEnv(initialTree: chrome.bookmarks.BookmarkTreeNode[]) {
  const nodeMap = new Map<string, chrome.bookmarks.BookmarkTreeNode>()
  const childrenMap = new Map<string, chrome.bookmarks.BookmarkTreeNode[]>()
  const suppressionReasons: string[] = []
  let nextIdCounter = 9000

  const refreshIndices = (folderId: string) => {
    const children = childrenMap.get(folderId)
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
  ): chrome.bookmarks.BookmarkTreeNode => {
    const clonedNode: chrome.bookmarks.BookmarkTreeNode = {
      ...node,
      ...(parentId !== undefined ? { parentId } : {})
    }
    nodeMap.set(String(clonedNode.id), clonedNode)
    if (!clonedNode.url) {
      const clonedChildren: chrome.bookmarks.BookmarkTreeNode[] = []
      for (const childNode of node.children || []) {
        clonedChildren.push(registerNode(childNode, String(clonedNode.id)))
      }
      clonedNode.children = clonedChildren
      childrenMap.set(String(clonedNode.id), clonedChildren)
      refreshIndices(String(clonedNode.id))
    }
    return clonedNode
  }

  const registeredRoots = initialTree.map((rootNode) => registerNode(rootNode))

  const cloneSubTree = (
    node: chrome.bookmarks.BookmarkTreeNode
  ): chrome.bookmarks.BookmarkTreeNode => {
    if (node.url) {
      return { ...node }
    }
    const liveChildren = childrenMap.get(String(node.id)) || []
    return {
      ...node,
      children: liveChildren.map((childNode) => cloneSubTree(childNode))
    }
  }

  const getTreeSnapshot = (): chrome.bookmarks.BookmarkTreeNode[] =>
    registeredRoots
      .filter((rootNode) => nodeMap.has(String(rootNode.id)))
      .map((rootNode) => cloneSubTree(rootNode))

  const getSubTree = async (
    folderId: string
  ): Promise<chrome.bookmarks.BookmarkTreeNode | null> => {
    const matchedNode = nodeMap.get(String(folderId))
    return matchedNode ? cloneSubTree(matchedNode) : null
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
    const children = childrenMap.get(String(folderId))
    if (!children) {
      throw new Error(`Missing folder ${folderId}`)
    }
    return children.map((childNode) => ({ ...childNode }))
  }

  const moveBookmark = async (
    bookmarkId: string,
    parentId: string,
    index?: number
  ): Promise<chrome.bookmarks.BookmarkTreeNode> => {
    const existingNode = nodeMap.get(String(bookmarkId))
    if (!existingNode) {
      throw new Error(`Missing node ${bookmarkId}`)
    }
    const destinationChildren = childrenMap.get(String(parentId))
    if (!destinationChildren) {
      throw new Error(`Missing parent ${parentId}`)
    }
    const previousParentId = String(existingNode.parentId || '')
    const previousChildren = childrenMap.get(previousParentId)
    if (previousChildren) {
      const existingIndex = previousChildren.findIndex(
        (childNode) => String(childNode.id) === String(bookmarkId)
      )
      if (existingIndex >= 0) {
        previousChildren.splice(existingIndex, 1)
        refreshIndices(previousParentId)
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
    const destinationChildren = childrenMap.get(targetParentId)
    if (!destinationChildren) {
      throw new Error(`Missing parent ${targetParentId}`)
    }
    nextIdCounter += 1
    const createdId = String(nextIdCounter)
    const createdNode: chrome.bookmarks.BookmarkTreeNode = {
      id: createdId,
      title: String(payload.title || ''),
      ...(payload.url ? { url: payload.url } : { children: [] }),
      parentId: targetParentId,
      index: destinationChildren.length
    } as chrome.bookmarks.BookmarkTreeNode
    if (!payload.url) {
      childrenMap.set(createdId, createdNode.children as chrome.bookmarks.BookmarkTreeNode[])
    }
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
      throw new Error(`Missing node ${bookmarkId}`)
    }
    if (!existingNode.url) {
      const existingChildren = childrenMap.get(String(bookmarkId)) || []
      if (existingChildren.length > 0) {
        throw new Error(`Folder ${bookmarkId} is not empty`)
      }
    }
    const parentId = String(existingNode.parentId || '')
    const siblings = childrenMap.get(parentId)
    if (siblings) {
      const foundIndex = siblings.findIndex(
        (childNode) => String(childNode.id) === String(bookmarkId)
      )
      if (foundIndex >= 0) {
        siblings.splice(foundIndex, 1)
        refreshIndices(parentId)
      }
    }
    nodeMap.delete(String(bookmarkId))
    childrenMap.delete(String(bookmarkId))
  }

  const removeSubTreeDirectly = (folderId: string) => {
    const targetNode = nodeMap.get(String(folderId))
    if (!targetNode) {
      return
    }
    const deleteRecursive = (nodeId: string) => {
      const nestedChildren = (childrenMap.get(nodeId) || []).slice()
      for (const nestedChild of nestedChildren) {
        deleteRecursive(String(nestedChild.id))
      }
      nodeMap.delete(nodeId)
      childrenMap.delete(nodeId)
    }
    const parentId = String(targetNode.parentId || '')
    const siblings = childrenMap.get(parentId)
    if (siblings) {
      const foundIndex = siblings.findIndex(
        (childNode) => String(childNode.id) === String(folderId)
      )
      if (foundIndex >= 0) {
        siblings.splice(foundIndex, 1)
        refreshIndices(parentId)
      }
    }
    deleteRecursive(String(folderId))
  }

  const renameFolderDirectly = (folderId: string, nextTitle: string) => {
    const targetNode = nodeMap.get(String(folderId))
    if (targetNode) {
      targetNode.title = nextTitle
    }
  }

  const deps: FolderStructureCleanExecutionDeps = {
    getSubTree,
    getBookmarkById,
    getChildren,
    moveBookmark,
    createBookmark,
    removeBookmark,
    runWithSuppression: async (operation, reason) => {
      suppressionReasons.push(reason)
      return await operation()
    }
  }

  return {
    deps,
    suppressionReasons,
    getTreeSnapshot,
    getSubTree,
    getChildren,
    createBookmark,
    moveBookmark,
    removeSubTreeDirectly,
    renameFolderDirectly
  }
}

function summarizeStructure(node: chrome.bookmarks.BookmarkTreeNode): unknown {
  if (node.url) {
    return { title: node.title, url: node.url }
  }
  return {
    title: node.title,
    children: (node.children || []).map((childNode) => summarizeStructure(childNode))
  }
}

test('protects Chrome root containers, direct children of root 0, folderType, and unmodifiable folders', () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeFolder('single-in-bar', '唯一子夹', [
          makeBookmark('bm-1', 'Alpha', 'https://alpha.example')
        ])
      ]),
      makeFolder('2', '其他书签', []),
      makeFolder('3', '移动设备书签', []),
      makeFolder('custom-root-a', '同步根', []),
      makeFolder('custom-root-b', '同步根', []),
      makeFolder('4', '托管书签', [
        makeFolder('managed-empty', '托管空夹', [], { folderType: 'managed' }),
        makeFolder('unmodifiable-empty', '只读空夹', [], { unmodifiable: 'managed' }),
        makeFolder('user-holding-managed', '含受保护子夹', [
          makeFolder('managed-inner', '内部托管夹', [], { folderType: 'managed' })
        ])
      ])
    ])
  ]

  const plan = scanFolderStructureIssues(tree)

  assert.equal(plan.emptyFolders.length, 0)
  assert.equal(plan.wrapperChains.length, 0)
  assert.equal(plan.duplicateSiblingGroups.length, 0)
  assert.equal(plan.summary.totalIssues, 0)
})

test('detects leaf and nested empty folders and restores exact hierarchy at original indices on undo', async () => {
  const initialTree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('bm-top-0', 'Top Zero', 'https://zero.example'),
        makeFolder('empty-leaf', '叶空目录', []),
        makeBookmark('bm-top-2', 'Top Two', 'https://two.example'),
        makeFolder('empty-root', '空根目录', [
          makeFolder('empty-child-a', '空子目录 A', [
            makeFolder('empty-grandchild', '空孙目录', [])
          ]),
          makeFolder('empty-child-b', '空子目录 B', [])
        ]),
        makeBookmark('bm-top-4', 'Top Four', 'https://four.example')
      ])
    ])
  ]

  const env = createSimulatedBookmarkEnv(initialTree)
  const beforeStructure = summarizeStructure(env.getTreeSnapshot()[0])
  const plan = scanFolderStructureIssues(env.getTreeSnapshot())

  assert.equal(plan.emptyFolders.length, 2)
  assert.equal(plan.summary.emptyFolderIssueCount, 2)
  assert.equal(plan.summary.totalEmptyFoldersToRemove, 5)
  assert.equal(plan.wrapperChains.length, 0)
  assert.equal(plan.duplicateSiblingGroups.length, 0)

  const nestedIssue = plan.emptyFolders.find((issue) => issue.folderId === 'empty-root')
  assert.ok(nestedIssue)
  assert.equal(nestedIssue.nestedEmptyFolderCount, 3)
  assert.equal(nestedIssue.totalEmptyFolderCount, 4)
  assert.equal(nestedIssue.maxDepth, 2)

  const applyResult = await applyFolderStructureClean(
    plan,
    plan.emptyFolders.map((issue) => issue.id),
    env.deps
  )

  assert.equal(applyResult.appliedCount, 2)
  assert.equal(applyResult.removedEmptyFolderCount, 5)
  assert.equal(applyResult.skippedCount, 0)
  assert.equal(applyResult.failedCount, 0)
  assert.ok(hasUndoableFolderStructureCleanChanges(applyResult.undoSnapshot))
  assert.deepEqual(env.suppressionReasons, ['folder-structure-clean'])

  const barAfterClean = await env.getChildren('1')
  assert.deepEqual(
    barAfterClean.map((node) => node.id),
    ['bm-top-0', 'bm-top-2', 'bm-top-4']
  )

  const undoResult = await undoFolderStructureClean(applyResult.undoSnapshot, env.deps)
  assert.equal(undoResult.restoredOperationCount, 2)
  assert.equal(undoResult.recreatedFolderCount, 5)
  assert.equal(undoResult.skippedCount, 0)
  assert.equal(undoResult.failedCount, 0)
  assert.equal(undoResult.remainingSnapshot, null)
  assert.deepEqual(env.suppressionReasons, [
    'folder-structure-clean',
    'folder-structure-clean-undo'
  ])

  const afterUndoStructure = summarizeStructure(env.getTreeSnapshot()[0])
  assert.deepEqual(afterUndoStructure, beforeStructure)
})

test('unwraps depth-1 single-subfolder wrapper while preserving non-empty wrappers and restores on undo', async () => {
  const initialTree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('bm-before', 'Before', 'https://before.example'),
        makeFolder('wrap-outer', '冗余外层', [
          makeFolder('inner-target', '技术资料', [
            makeBookmark('bm-tech-1', 'Docs 1', 'https://docs1.example'),
            makeBookmark('bm-tech-2', 'Docs 2', 'https://docs2.example')
          ])
        ]),
        makeFolder('non-wrapper-mixed', '混合目录', [
          makeBookmark('bm-direct', 'Direct', 'https://direct.example'),
          makeFolder('mixed-sub', '子目录', [
            makeBookmark('bm-mixed-sub', 'Mixed Sub', 'https://mixed.example')
          ])
        ]),
        makeFolder('non-wrapper-branch', '多分支目录', [
          makeFolder('branch-a', '分支 A', [
            makeBookmark('bm-branch-a', 'Branch A', 'https://branch-a.example')
          ]),
          makeFolder('branch-b', '分支 B', [
            makeBookmark('bm-branch-b', 'Branch B', 'https://branch-b.example')
          ])
        ]),
        makeBookmark('bm-after', 'After', 'https://after.example')
      ])
    ])
  ]

  const env = createSimulatedBookmarkEnv(initialTree)
  const beforeStructure = summarizeStructure(env.getTreeSnapshot()[0])
  const plan = scanFolderStructureIssues(env.getTreeSnapshot())

  assert.equal(plan.wrapperChains.length, 1)
  assert.equal(plan.wrapperChains[0].outerFolderId, 'wrap-outer')
  assert.equal(plan.wrapperChains[0].targetFolderId, 'inner-target')
  assert.equal(plan.wrapperChains[0].chainDepth, 1)
  assert.equal(plan.wrapperChains[0].afterPath, '书签栏 / 技术资料')

  const applyResult = await applyFolderStructureClean(plan, [plan.wrapperChains[0].id], env.deps)
  assert.equal(applyResult.appliedCount, 1)
  assert.equal(applyResult.unwrappedChainCount, 1)
  assert.equal(applyResult.removedWrapperFolderCount, 1)
  assert.equal(applyResult.skippedCount, 0)

  const barChildrenAfter = await env.getChildren('1')
  assert.deepEqual(
    barChildrenAfter.map((node) => node.id),
    ['bm-before', 'inner-target', 'non-wrapper-mixed', 'non-wrapper-branch', 'bm-after']
  )
  assert.equal(await env.getSubTree('wrap-outer'), null)

  const targetChildren = await env.getChildren('inner-target')
  assert.deepEqual(
    targetChildren.map((node) => node.id),
    ['bm-tech-1', 'bm-tech-2']
  )

  const undoResult = await undoFolderStructureClean(applyResult.undoSnapshot, env.deps)
  assert.equal(undoResult.restoredOperationCount, 1)
  assert.equal(undoResult.recreatedFolderCount, 1)
  assert.equal(undoResult.movedBackChildCount, 1)
  assert.equal(undoResult.failedCount, 0)
  assert.deepEqual(summarizeStructure(env.getTreeSnapshot()[0]), beforeStructure)
})

test('collapses multi-level wrapper chains to the deepest content folder and restores full chain on undo', async () => {
  const initialTree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('bm-lead', 'Lead', 'https://lead.example'),
        makeFolder('chain-1', '导入的书签', [
          makeFolder('chain-2', '书签栏', [
            makeFolder('chain-3', '归档目录', [
              makeFolder('deep-target', '前端工程', [
                makeBookmark('bm-fe-1', 'React', 'https://react.example'),
                makeFolder('fe-sub', '构建工具', [
                  makeBookmark('bm-fe-2', 'Vite', 'https://vite.example')
                ])
              ])
            ])
          ])
        ])
      ])
    ])
  ]

  const env = createSimulatedBookmarkEnv(initialTree)
  const beforeStructure = summarizeStructure(env.getTreeSnapshot()[0])
  const plan = scanFolderStructureIssues(env.getTreeSnapshot())

  assert.equal(plan.wrapperChains.length, 1)
  assert.equal(plan.wrapperChains[0].chainDepth, 3)
  assert.deepEqual(
    plan.wrapperChains[0].wrapperFolders.map((item) => item.title),
    ['导入的书签', '书签栏', '归档目录']
  )
  assert.equal(plan.wrapperChains[0].targetFolderId, 'deep-target')
  assert.equal(plan.wrapperChains[0].targetSubtreeBookmarkCount, 2)

  const applyResult = await applyFolderStructureClean(plan, [plan.wrapperChains[0].id], env.deps)
  assert.equal(applyResult.unwrappedChainCount, 1)
  assert.equal(applyResult.removedWrapperFolderCount, 3)

  const barChildrenAfter = await env.getChildren('1')
  assert.deepEqual(
    barChildrenAfter.map((node) => node.id),
    ['bm-lead', 'deep-target']
  )
  assert.equal(await env.getSubTree('chain-1'), null)
  assert.equal(await env.getSubTree('chain-2'), null)
  assert.equal(await env.getSubTree('chain-3'), null)

  const undoResult = await undoFolderStructureClean(applyResult.undoSnapshot, env.deps)
  assert.equal(undoResult.recreatedFolderCount, 3)
  assert.equal(undoResult.movedBackChildCount, 1)
  assert.deepEqual(summarizeStructure(env.getTreeSnapshot()[0]), beforeStructure)
})

test('gives empty folder precedence over wrapper chains and all-empty duplicate siblings', () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeFolder('empty-chain-1', '空外层', [
          makeFolder('empty-chain-2', '空中层', [
            makeFolder('empty-chain-3', '空内层', [])
          ])
        ]),
        makeFolder('empty-dup-1', '临时', []),
        makeFolder('empty-dup-2', '  临时 ', [])
      ])
    ])
  ]

  const plan = scanFolderStructureIssues(tree)

  assert.equal(plan.emptyFolders.length, 3)
  assert.equal(plan.wrapperChains.length, 0)
  assert.equal(plan.duplicateSiblingGroups.length, 0)
  assert.equal(plan.summary.totalEmptyFoldersToRemove, 5)
  assert.equal(plan.summary.totalIssues, 3)
})

test('merges duplicate sibling folders case-insensitively with deterministic keeper, order preservation, and undo', async () => {
  const initialTree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeFolder('dup-first', '  Docs ', [
          makeBookmark('bm-d1', 'D1', 'https://d1.example')
        ]),
        makeFolder('dup-keeper', 'DOCS', [
          makeBookmark('bm-k1', 'K1', 'https://k1.example'),
          makeFolder('keeper-nested', '深度子夹', [
            makeBookmark('bm-k2', 'K2', 'https://k2.example'),
            makeBookmark('bm-k3', 'K3', 'https://k3.example')
          ])
        ]),
        makeFolder('dup-third', 'docs', [
          makeBookmark('bm-d2', 'D2', 'https://d2.example'),
          makeFolder('dup-nested', '附带目录', [
            makeBookmark('bm-d3', 'D3', 'https://d3.example')
          ])
        ]),
        makeFolder('untitled-1', '   ', [
          makeBookmark('bm-u1', 'U1', 'https://u1.example')
        ]),
        makeFolder('untitled-2', '', [
          makeBookmark('bm-u2', 'U2', 'https://u2.example')
        ])
      ]),
      makeFolder('2', '其他书签', [
        makeFolder('different-parent-docs', 'docs', [
          makeBookmark('bm-other', 'Other', 'https://other.example')
        ])
      ])
    ])
  ]

  const env = createSimulatedBookmarkEnv(initialTree)
  const beforeStructure = summarizeStructure(env.getTreeSnapshot()[0])
  const plan = scanFolderStructureIssues(env.getTreeSnapshot())

  assert.equal(plan.duplicateSiblingGroups.length, 1)
  const group = plan.duplicateSiblingGroups[0]
  assert.equal(group.keeper.folderId, 'dup-keeper')
  assert.equal(group.keeper.subtreeBookmarkCount, 3)
  assert.deepEqual(
    group.duplicates.map((item) => item.folderId),
    ['dup-first', 'dup-third']
  )
  assert.equal(group.totalMovedChildCount, 3)
  assert.equal(group.totalMovedBookmarkCount, 3)

  const applyResult = await applyFolderStructureClean(plan, [group.id], env.deps)
  assert.equal(applyResult.appliedCount, 1)
  assert.equal(applyResult.mergedDuplicateGroupCount, 1)
  assert.equal(applyResult.removedDuplicateFolderCount, 2)
  assert.equal(applyResult.movedChildCount, 3)

  const keeperChildrenAfter = await env.getChildren('dup-keeper')
  assert.deepEqual(
    keeperChildrenAfter.map((node) => node.id),
    ['bm-k1', 'keeper-nested', 'bm-d1', 'bm-d2', 'dup-nested']
  )
  const nestedChildrenAfter = await env.getChildren('dup-nested')
  assert.deepEqual(
    nestedChildrenAfter.map((node) => node.id),
    ['bm-d3']
  )
  assert.equal(await env.getSubTree('dup-first'), null)
  assert.equal(await env.getSubTree('dup-third'), null)

  const undoResult = await undoFolderStructureClean(applyResult.undoSnapshot, env.deps)
  assert.equal(undoResult.restoredOperationCount, 1)
  assert.equal(undoResult.recreatedFolderCount, 2)
  assert.equal(undoResult.movedBackChildCount, 3)
  assert.equal(undoResult.skippedCount, 0)
  assert.equal(undoResult.failedCount, 0)
  assert.deepEqual(summarizeStructure(env.getTreeSnapshot()[0]), beforeStructure)
})

test('uses earliest index as deterministic tie-breaker when duplicate siblings have equal subtree bookmark counts', () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeFolder('second-id', 'Design', [
          makeBookmark('bm-a', 'A', 'https://a.example')
        ]),
        makeFolder('first-id', 'design', [
          makeBookmark('bm-b', 'B', 'https://b.example')
        ])
      ])
    ])
  ]

  const plan = scanFolderStructureIssues(tree)
  assert.equal(plan.duplicateSiblingGroups.length, 1)
  assert.equal(plan.duplicateSiblingGroups[0].keeper.folderId, 'second-id')
  assert.deepEqual(
    plan.duplicateSiblingGroups[0].duplicates.map((item) => item.folderId),
    ['first-id']
  )
})

test('safely skips empty folders that gained a bookmark after scan during apply', async () => {
  const initialTree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeFolder('empty-direct', '后来新增书签的空夹', []),
        makeFolder('empty-nested-root', '深层后来新增书签的空夹', [
          makeFolder('empty-nested-leaf', '底层空夹', [])
        ])
      ])
    ])
  ]

  const env = createSimulatedBookmarkEnv(initialTree)
  const plan = scanFolderStructureIssues(env.getTreeSnapshot())
  assert.equal(plan.emptyFolders.length, 2)

  await env.createBookmark({
    parentId: 'empty-direct',
    title: 'Fresh Bookmark',
    url: 'https://fresh.example'
  })
  await env.createBookmark({
    parentId: 'empty-nested-leaf',
    title: 'Deep Fresh Bookmark',
    url: 'https://deep-fresh.example'
  })

  const applyResult = await applyFolderStructureClean(
    plan,
    plan.emptyFolders.map((issue) => issue.id),
    env.deps
  )

  assert.equal(applyResult.appliedCount, 0)
  assert.equal(applyResult.removedEmptyFolderCount, 0)
  assert.equal(applyResult.skippedCount, 2)
  assert.equal(applyResult.undoSnapshot, null)
  assert.ok(await env.getSubTree('empty-direct'))
  assert.ok(await env.getSubTree('empty-nested-root'))
  assert.ok(await env.getSubTree('empty-nested-leaf'))
})

test('safely skips wrapper chains and duplicate siblings modified externally after scan', async () => {
  const initialTree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeFolder('wrap-stale', '即将失效套娃', [
          makeFolder('wrap-stale-target', '内容目录', [
            makeBookmark('bm-w1', 'W1', 'https://w1.example')
          ])
        ]),
        makeFolder('dup-keep', 'Notes', [
          makeBookmark('bm-n1', 'N1', 'https://n1.example'),
          makeBookmark('bm-n2', 'N2', 'https://n2.example')
        ]),
        makeFolder('dup-renamed', 'notes', [
          makeBookmark('bm-n3', 'N3', 'https://n3.example')
        ])
      ])
    ])
  ]

  const env = createSimulatedBookmarkEnv(initialTree)
  const plan = scanFolderStructureIssues(env.getTreeSnapshot())
  assert.equal(plan.wrapperChains.length, 1)
  assert.equal(plan.duplicateSiblingGroups.length, 1)

  await env.createBookmark({
    parentId: 'wrap-stale',
    title: 'Now Direct Bookmark',
    url: 'https://now-direct.example'
  })
  env.renameFolderDirectly('dup-renamed', 'Renamed Notes')

  const applyResult = await applyFolderStructureClean(
    plan,
    [plan.wrapperChains[0].id, plan.duplicateSiblingGroups[0].id],
    env.deps
  )

  assert.equal(applyResult.appliedCount, 0)
  assert.equal(applyResult.skippedCount, 2)
  assert.equal(applyResult.undoSnapshot, null)
  assert.ok(await env.getSubTree('wrap-stale'))
  assert.ok(await env.getSubTree('dup-renamed'))
})

test('tolerates externally deleted parents and moved items during undo without crashing', async () => {
  const initialTree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeFolder('host-for-empty', '待删父目录', [
          makeBookmark('bm-host', 'Host', 'https://host.example'),
          makeFolder('empty-inside-host', '内部空夹', [])
        ]),
        makeFolder('wrap-outer', '包装层', [
          makeFolder('wrap-target', '将被移走的目标', [
            makeBookmark('bm-wt', 'WT', 'https://wt.example')
          ])
        ]),
        makeFolder('dup-primary', 'Reading', [
          makeBookmark('bm-r1', 'R1', 'https://r1.example'),
          makeBookmark('bm-r2', 'R2', 'https://r2.example')
        ]),
        makeFolder('dup-secondary', 'reading', [
          makeBookmark('bm-r3', 'R3', 'https://r3.example'),
          makeBookmark('bm-r4', 'R4', 'https://r4.example')
        ])
      ]),
      makeFolder('2', '其他书签', [])
    ])
  ]

  const env = createSimulatedBookmarkEnv(initialTree)
  const plan = scanFolderStructureIssues(env.getTreeSnapshot())
  const applyResult = await applyFolderStructureClean(
    plan,
    plan.allIssues.map((issue) => issue.id),
    env.deps
  )
  assert.equal(applyResult.appliedCount, 3)
  assert.ok(applyResult.undoSnapshot)

  env.removeSubTreeDirectly('host-for-empty')
  await env.moveBookmark('wrap-target', '2')
  await env.moveBookmark('bm-r3', '2')

  const undoResult = await undoFolderStructureClean(applyResult.undoSnapshot, env.deps)

  assert.equal(undoResult.failedCount, 0)
  assert.equal(undoResult.skippedCount, 3)
  assert.equal(undoResult.restoredOperationCount, 1)
  assert.equal(undoResult.recreatedFolderCount, 1)
  assert.equal(undoResult.movedBackChildCount, 1)

  const barChildren = await env.getChildren('1')
  const recreatedReading = barChildren.find(
    (node) => !node.url && node.id !== 'dup-primary' && node.title === 'reading'
  )
  assert.ok(recreatedReading)
  const recreatedReadingChildren = await env.getChildren(String(recreatedReading.id))
  assert.deepEqual(
    recreatedReadingChildren.map((node) => node.id),
    ['bm-r4']
  )
})

test('executes partial selection cleanly without affecting unselected structural issues', async () => {
  const initialTree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeFolder('empty-unselected', '保留的空夹', []),
        makeFolder('wrap-selected', '选中的套娃', [
          makeFolder('wrap-inner', '核心目录', [
            makeBookmark('bm-core', 'Core', 'https://core.example')
          ])
        ]),
        makeFolder('dup-a', 'Tools', [
          makeBookmark('bm-t1', 'T1', 'https://t1.example')
        ]),
        makeFolder('dup-b', 'tools', [
          makeBookmark('bm-t2', 'T2', 'https://t2.example')
        ])
      ])
    ])
  ]

  const env = createSimulatedBookmarkEnv(initialTree)
  const plan = scanFolderStructureIssues(env.getTreeSnapshot())
  assert.equal(plan.summary.totalIssues, 3)

  const applyResult = await applyFolderStructureClean(
    plan,
    [plan.wrapperChains[0].id],
    env.deps
  )

  assert.equal(applyResult.appliedCount, 1)
  assert.equal(applyResult.unwrappedChainCount, 1)
  assert.equal(applyResult.removedEmptyFolderCount, 0)
  assert.equal(applyResult.mergedDuplicateGroupCount, 0)
  assert.ok(await env.getSubTree('empty-unselected'))
  assert.ok(await env.getSubTree('dup-a'))
  assert.ok(await env.getSubTree('dup-b'))
  assert.equal(await env.getSubTree('wrap-selected'), null)
  assert.ok(await env.getSubTree('wrap-inner'))
})

test('handles combined multi-category clean and cross-phase ID remapping on undo', async () => {
  const initialTree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeFolder('work-keeper', 'Work', [
          makeBookmark('bm-w1', 'W1', 'https://w1.example'),
          makeBookmark('bm-w2', 'W2', 'https://w2.example')
        ]),
        makeFolder('work-dup', 'work', [
          makeBookmark('bm-w3', 'W3', 'https://w3.example'),
          makeFolder('empty-inside-dup', '待删内空夹', [
            makeFolder('empty-inside-dup-leaf', '最内层空夹', [])
          ])
        ]),
        makeFolder('wrapper-top', '导入包装', [
          makeFolder('wrapper-target', '项目资料', [
            makeBookmark('bm-p1', 'P1', 'https://p1.example')
          ])
        ]),
        makeFolder('standalone-empty', '独立空夹', [])
      ])
    ])
  ]

  const env = createSimulatedBookmarkEnv(initialTree)
  const beforeStructure = summarizeStructure(env.getTreeSnapshot()[0])
  const plan = scanFolderStructureIssues(env.getTreeSnapshot())

  assert.equal(plan.duplicateSiblingGroups.length, 1)
  assert.equal(plan.wrapperChains.length, 1)
  assert.equal(plan.emptyFolders.length, 2)

  const applyResult = await applyFolderStructureClean(
    plan,
    plan.allIssues.map((issue) => issue.id),
    env.deps
  )

  assert.equal(applyResult.appliedCount, 4)
  assert.equal(applyResult.mergedDuplicateGroupCount, 1)
  assert.equal(applyResult.unwrappedChainCount, 1)
  assert.equal(applyResult.removedEmptyFolderCount, 3)
  assert.equal(applyResult.skippedCount, 0)
  assert.equal(applyResult.failedCount, 0)

  const barChildrenAfter = await env.getChildren('1')
  assert.deepEqual(
    barChildrenAfter.map((node) => node.id),
    ['work-keeper', 'wrapper-target']
  )
  const workChildrenAfter = await env.getChildren('work-keeper')
  assert.deepEqual(
    workChildrenAfter.map((node) => node.id),
    ['bm-w1', 'bm-w2', 'bm-w3']
  )

  const undoResult = await undoFolderStructureClean(applyResult.undoSnapshot, env.deps)
  assert.equal(undoResult.failedCount, 0)
  assert.equal(undoResult.skippedCount, 0)
  assert.equal(undoResult.restoredOperationCount, 4)
  assert.deepEqual(summarizeStructure(env.getTreeSnapshot()[0]), beforeStructure)
})

test('returns empty no-op result without calling suppression when selection is empty', async () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [makeFolder('empty-one', '空目录', [])])
    ])
  ]

  const env = createSimulatedBookmarkEnv(tree)
  const plan = scanFolderStructureIssues(env.getTreeSnapshot())
  const applyResult = await applyFolderStructureClean(plan, [], env.deps)

  assert.equal(applyResult.appliedCount, 0)
  assert.equal(applyResult.undoSnapshot, null)
  assert.equal(env.suppressionReasons.length, 0)
  assert.ok(await env.getSubTree('empty-one'))
})

test('undoFolderStructureClean exposes recreatedFolderIdMap without leaking rolled-back wrapper aliases and tracks partial empty deletions', async () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeFolder('wrap-outer', '外层', [
          makeFolder('wrap-inner', '内层', [
            makeFolder('wrap-target', '资料', [makeBookmark('bm-1', 'Doc', 'https://doc.example')])
          ])
        ]),
        makeFolder('dup-keep', 'Work', [makeBookmark('bm-2', 'W1', 'https://w1.example')]),
        makeFolder('dup-drop', 'work', [makeBookmark('bm-3', 'W2', 'https://w2.example')]),
        makeFolder('empty-outer', '空外层', [makeFolder('empty-leaf', '空底层', [])])
      ])
    ])
  ]

  const env = createSimulatedBookmarkEnv(tree)
  const plan = scanFolderStructureIssues(env.getTreeSnapshot())

  // Inject failure on removing empty-outer after empty-leaf succeeds
  const failingDeps = {
    ...env.deps,
    removeBookmark: async (id: string) => {
      if (id === 'empty-outer') throw new Error('blocked empty-outer')
      return env.deps.removeBookmark(id)
    }
  }
  const applyResult = await applyFolderStructureClean(
    plan,
    plan.allIssues.map((issue) => issue.id),
    failingDeps
  )
  assert.equal(applyResult.appliedCount, 2)
  assert.equal(applyResult.failedCount, 1)
  assert.deepEqual(applyResult.partiallyRemovedEmptyFolderIds, ['empty-leaf'])

  // Undo wrapper with move failure must roll back wrappers and NOT leak their IDs into recreatedFolderIdMap
  const undoDeps = {
    ...env.deps,
    moveBookmark: async (id: string, parentId: string, index?: number) => {
      if (id === 'wrap-target') throw new Error('blocked wrapper target move')
      return env.deps.moveBookmark(id, parentId, index)
    }
  }
  const undoResult = await undoFolderStructureClean(applyResult.undoSnapshot, undoDeps)
  assert.equal(undoResult.failedCount, 1)
  assert.ok(undoResult.recreatedFolderIdMap?.['dup-drop'])
  assert.equal(undoResult.recreatedFolderIdMap?.['wrap-outer'], undefined)
  assert.equal(undoResult.recreatedFolderIdMap?.['wrap-inner'], undefined)
  assert.ok(undoResult.remainingSnapshot)
  assert.equal(undoResult.remainingSnapshot.records.length, 1)
  assert.equal(undoResult.remainingSnapshot.records[0].kind, 'wrapper')
})

test('Issue 6a: empty subtree undo rolls back parent on child creation failure and partial leaf deletion emits undo record', async () => {
  // 6a-apply: E -> [Leaf1, Leaf2]; Leaf1 deleted, Leaf2 fails -> emits undo record for Leaf1 under E
  {
    const tree = [
      makeFolder('0', '', [
        makeFolder('1', '书签栏', [
          makeFolder('E', '空父夹', [
            makeFolder('leaf1', '叶夹1', []),
            makeFolder('leaf2', '叶夹2', [])
          ])
        ])
      ])
    ]
    const env = createSimulatedBookmarkEnv(tree)
    const plan = scanFolderStructureIssues(env.getTreeSnapshot())
    const failingDeps = {
      ...env.deps,
      removeBookmark: async (id: string) => {
        if (id === 'leaf2') throw new Error('blocked leaf2')
        return env.deps.removeBookmark(id)
      }
    }
    const applyRes = await applyFolderStructureClean(plan, plan.allIssues.map((i) => i.id), failingDeps)
    assert.equal(applyRes.failedCount, 1)
    assert.ok(applyRes.undoSnapshot, 'Partial leaf deletion must emit undoSnapshot')
    assert.equal(applyRes.undoSnapshot.records.length, 1)
    assert.equal(applyRes.undoSnapshot.records[0].kind, 'empty')
    assert.equal(applyRes.undoSnapshot.records[0].parentId, 'E')

    const undoRes = await undoFolderStructureClean(applyRes.undoSnapshot, env.deps)
    assert.equal(undoRes.failedCount, 0)
    assert.ok(undoRes.recreatedFolderIdMap?.['leaf1'])
    const eChildren = await env.getChildren('E')
    assert.deepEqual(eChildren.map((c) => c.title), ['叶夹1', '叶夹2'])
  }

  // 6a-undo: E -> C deleted; undo creates E then fails creating C -> must roll back E without duplicate or alias leak
  {
    const tree = [
      makeFolder('0', '', [
        makeFolder('1', '书签栏', [
          makeFolder('E', '空父夹', [makeFolder('C', '空子夹', [])])
        ])
      ])
    ]
    const env = createSimulatedBookmarkEnv(tree)
    const plan = scanFolderStructureIssues(env.getTreeSnapshot())
    const applyRes = await applyFolderStructureClean(plan, plan.allIssues.map((i) => i.id), env.deps)
    assert.equal(applyRes.failedCount, 0)
    assert.ok(applyRes.undoSnapshot)

    let failChildOnce = true
    const undoFailDeps = {
      ...env.deps,
      createBookmark: async (payload: chrome.bookmarks.CreateDetails) => {
        if (payload.title === '空子夹' && failChildOnce) {
          failChildOnce = false
          throw new Error('blocked child C')
        }
        return env.deps.createBookmark(payload)
      }
    }
    const undo1 = await undoFolderStructureClean(applyRes.undoSnapshot, undoFailDeps)
    assert.equal(undo1.failedCount, 1)
    assert.equal(undo1.recreatedFolderIdMap?.['E'], undefined, 'Rolled-back E must not leak into recreatedFolderIdMap')
    assert.equal((await env.getChildren('1')).length, 0, 'Rolled-back E must not remain as orphan folder')
    assert.ok(undo1.remainingSnapshot)

    const undo2 = await undoFolderStructureClean(undo1.remainingSnapshot, env.deps)
    assert.equal(undo2.failedCount, 0)
    assert.equal(undo2.remainingSnapshot, null)
    const barChildren = await env.getChildren('1')
    assert.equal(barChildren.length, 1, 'Retry must produce exactly one E folder')
    assert.equal(barChildren[0].id, undo2.recreatedFolderIdMap?.['E'])
    const eChildren = await env.getChildren(barChildren[0].id)
    assert.equal(eChildren.length, 1)
    assert.equal(eChildren[0].title, '空子夹')
  }
})

test('Issue 6b: partial wrapper chain removal (Inner removed, Outer failed) restores Inner inside surviving Outer', async () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeFolder('Outer', '外层', [
          makeFolder('Inner', '内层', [
            makeFolder('Projects', '项目', [makeBookmark('bm1', 'P1', 'https://p1.example')])
          ])
        ])
      ])
    ])
  ]
  const env = createSimulatedBookmarkEnv(tree)
  const plan = scanFolderStructureIssues(env.getTreeSnapshot())
  const failingDeps = {
    ...env.deps,
    removeBookmark: async (id: string) => {
      if (id === 'Outer') throw new Error('blocked Outer removal')
      return env.deps.removeBookmark(id)
    }
  }
  const applyRes = await applyFolderStructureClean(plan, plan.allIssues.map((i) => i.id), failingDeps)
  assert.equal(applyRes.failedCount, 1)
  assert.ok(applyRes.undoSnapshot)
  assert.equal(applyRes.undoSnapshot.records.length, 1)
  assert.equal(applyRes.undoSnapshot.records[0].kind, 'wrapper')
  assert.equal(applyRes.undoSnapshot.records[0].survivingWrapperId, 'Outer')

  const undoRes = await undoFolderStructureClean(applyRes.undoSnapshot, env.deps)
  assert.equal(undoRes.failedCount, 0)
  assert.equal(undoRes.restoredOperationCount, 1)
  assert.ok(undoRes.recreatedFolderIdMap?.['Inner'])

  // Verify real hierarchy: Bar -> Outer -> Inner' -> Projects -> bm1
  const barChildren = await env.getChildren('1')
  assert.deepEqual(barChildren.map((c) => c.id), ['Outer'])
  const outerChildren = await env.getChildren('Outer')
  assert.equal(outerChildren.length, 1)
  assert.equal(outerChildren[0].id, undoRes.recreatedFolderIdMap?.['Inner'])
  const innerChildren = await env.getChildren(outerChildren[0].id)
  assert.deepEqual(innerChildren.map((c) => c.id), ['Projects'])
})

test('R2 Issue 3: duplicate-sibling undo rolls back empty folder when all child moves fail and reuses folder when partial moves fail', async () => {
  // 3a: Sole child move fails once -> rolls back empty duplicate folder, no alias leak, retry restores cleanly
  {
    const tree = [
      makeFolder('0', '', [
        makeFolder('1', '书签栏', [
          makeFolder('K', 'Dev', [makeBookmark('bm-k1', 'K1', 'https://k1.example'), makeBookmark('bm-k2', 'K2', 'https://k2.example')]),
          makeFolder('D', 'dev', [makeBookmark('bm-d1', 'D1', 'https://d1.example')])
        ])
      ])
    ]
    const env = createSimulatedBookmarkEnv(tree)
    const plan = scanFolderStructureIssues(env.getTreeSnapshot())
    const applyRes = await applyFolderStructureClean(plan, plan.allIssues.map((i) => i.id), env.deps)
    assert.ok(applyRes.undoSnapshot)

    let failMoveOnce = true
    const failMoveDeps = {
      ...env.deps,
      moveBookmark: async (id: string, parentId: string, index?: number) => {
        if (id === 'bm-d1' && failMoveOnce) {
          failMoveOnce = false
          throw new Error('blocked move bm-d1')
        }
        return env.deps.moveBookmark(id, parentId, index)
      }
    }
    const undo1 = await undoFolderStructureClean(applyRes.undoSnapshot, failMoveDeps)
    assert.equal(undo1.failedCount, 1)
    assert.equal(undo1.recreatedFolderIdMap?.['D'], undefined, 'Must not publish alias for rolled-back empty duplicate folder')
    assert.equal((await env.getChildren('1')).length, 1, 'Empty duplicate folder must be rolled back')
    assert.ok(undo1.remainingSnapshot, 'Must retain remainingSnapshot for retry')

    const undo2 = await undoFolderStructureClean(undo1.remainingSnapshot, env.deps)
    assert.equal(undo2.failedCount, 0)
    assert.equal(undo2.remainingSnapshot, null)
    assert.ok(undo2.recreatedFolderIdMap?.['D'])
    const restoredChildren = await env.getChildren(undo2.recreatedFolderIdMap!['D'])
    assert.deepEqual(restoredChildren.map((c) => c.id), ['bm-d1'])
  }

  // 3b: 2 children in D -> 1st succeeds, 2nd fails -> keeps folder & alias, retry reuses same folder without duplicate
  {
    const tree = [
      makeFolder('0', '', [
        makeFolder('1', '书签栏', [
          makeFolder('K', 'Dev', [makeBookmark('bm-k1', 'K1', 'https://k1.example'), makeBookmark('bm-k2', 'K2', 'https://k2.example'), makeBookmark('bm-k3', 'K3', 'https://k3.example')]),
          makeFolder('D', 'dev', [makeBookmark('bm-d1', 'D1', 'https://d1.example'), makeBookmark('bm-d2', 'D2', 'https://d2.example')])
        ])
      ])
    ]
    const env = createSimulatedBookmarkEnv(tree)
    const plan = scanFolderStructureIssues(env.getTreeSnapshot())
    const applyRes = await applyFolderStructureClean(plan, plan.allIssues.map((i) => i.id), env.deps)
    assert.ok(applyRes.undoSnapshot)

    let failSecondOnce = true
    const partialDeps = {
      ...env.deps,
      moveBookmark: async (id: string, parentId: string, index?: number) => {
        if (id === 'bm-d2' && failSecondOnce) {
          failSecondOnce = false
          throw new Error('blocked move bm-d2')
        }
        return env.deps.moveBookmark(id, parentId, index)
      }
    }
    const undo1 = await undoFolderStructureClean(applyRes.undoSnapshot, partialDeps)
    assert.equal(undo1.failedCount, 1)
    const createdId = undo1.recreatedFolderIdMap?.['D']
    assert.ok(createdId, 'Partial move folder with restored child must publish alias')
    assert.ok(undo1.remainingSnapshot)

    const undo2 = await undoFolderStructureClean(undo1.remainingSnapshot, env.deps)
    assert.equal(undo2.failedCount, 0)
    assert.equal(undo2.remainingSnapshot, null)
    assert.equal((await env.getChildren('1')).length, 2, 'Retry must reuse created folder instead of duplicating')
    const finalChildren = await env.getChildren(createdId!)
    assert.deepEqual(finalChildren.map((c) => c.id), ['bm-d1', 'bm-d2'])
  }
})

test('R2 Issue 1B (cleaner): undoFolderStructureClean honors initialAliasMap so wrapper A can wrap recreated target T-new after B undo', async () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeFolder('W', '外层W', [
          makeFolder('T', '内层T', [makeBookmark('bm1', 'Doc', 'https://doc.example')])
        ])
      ])
    ])
  ]
  const env = createSimulatedBookmarkEnv(tree)
  const plan = scanFolderStructureIssues(env.getTreeSnapshot())
  const applyA = await applyFolderStructureClean(plan, plan.allIssues.map((i) => i.id), env.deps)
  assert.ok(applyA.undoSnapshot)

  // Simulate B merging T->K and then undoing T->9001: T is gone, 9001 now holds bm1 under Bar ('1')
  await env.deps.removeBookmark('bm1')
  await env.deps.removeBookmark('T')
  const recreatedT = await env.deps.createBookmark({ parentId: '1', title: '内层T', index: 0 })
  await env.deps.createBookmark({ parentId: recreatedT.id, title: 'Doc', url: 'https://doc.example' })

  const undoA = await undoFolderStructureClean(applyA.undoSnapshot, {
    ...env.deps,
    initialAliasMap: { T: recreatedT.id }
  })
  assert.equal(undoA.failedCount, 0)
  assert.equal(undoA.restoredOperationCount, 1)
  assert.ok(undoA.recreatedFolderIdMap?.['W'])
  assert.equal(undoA.recreatedFolderIdMap?.['T'], undefined, 'External alias T must not leak into A recreatedFolderIdMap')
  const wChildren = await env.getChildren(undoA.recreatedFolderIdMap!['W'])
  assert.deepEqual(wChildren.map((c) => c.id), [recreatedT.id])
})

test('R3 Issue 5: partial duplicate-sibling undo retry restores original [first, second, third] child order', async () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeFolder('K', 'Dev', [
          makeBookmark('k1', 'K1', 'https://k1.example'),
          makeBookmark('k2', 'K2', 'https://k2.example'),
          makeBookmark('k3', 'K3', 'https://k3.example'),
          makeBookmark('k4', 'K4', 'https://k4.example')
        ]),
        makeFolder('D', 'dev', [
          makeBookmark('first', 'First', 'https://first.example'),
          makeBookmark('second', 'Second', 'https://second.example'),
          makeBookmark('third', 'Third', 'https://third.example')
        ])
      ])
    ])
  ]
  const env = createSimulatedBookmarkEnv(tree)
  const plan = scanFolderStructureIssues(env.getTreeSnapshot())
  const applyRes = await applyFolderStructureClean(plan, plan.allIssues.map((i) => i.id), env.deps)
  assert.ok(applyRes.undoSnapshot)

  // First undo: fail only 'first', let 'second' and 'third' move into recreated folder
  let failFirstOnce = true
  const failFirstDeps = {
    ...env.deps,
    moveBookmark: async (id: string, parentId: string, index?: number) => {
      if (id === 'first' && failFirstOnce) {
        failFirstOnce = false
        throw new Error('transient move failure on first')
      }
      return env.deps.moveBookmark(id, parentId, index)
    }
  }
  const undo1 = await undoFolderStructureClean(applyRes.undoSnapshot, failFirstDeps)
  assert.equal(undo1.failedCount, 1)
  const recreatedId = undo1.recreatedFolderIdMap?.['D']
  assert.ok(recreatedId)
  assert.deepEqual((await env.getChildren(recreatedId!)).map((c) => c.id), ['second', 'third'])
  assert.ok(undo1.remainingSnapshot)

  // Retry undo: 'first' must be inserted at index 0 -> ['first', 'second', 'third']
  const undo2 = await undoFolderStructureClean(undo1.remainingSnapshot, env.deps)
  assert.equal(undo2.failedCount, 0)
  assert.equal(undo2.remainingSnapshot, null)
  assert.deepEqual((await env.getChildren(recreatedId!)).map((c) => c.id), ['first', 'second', 'third'])
})
