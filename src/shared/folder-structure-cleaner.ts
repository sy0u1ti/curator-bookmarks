import { withSuppressedAutoBookmarkMutations } from './auto-mutation-suppression.js'
import {
  createBookmark,
  getBookmarkById,
  getBookmarkTree,
  moveBookmark,
  removeBookmark
} from './bookmarks-api.js'
import { readRecreatedFolderAliasesFromJournal } from './folder-reference-sync.js'

export const BOOKMARK_ROOT_CONTAINER_ID = '0'

export const PROTECTED_ROOT_FOLDER_IDS: ReadonlySet<string> = new Set(['0', '1', '2', '3'])

const MAX_TREE_DEPTH = 64

export type FolderStructureIssueKind = 'empty' | 'wrapper' | 'duplicate-sibling'

export interface ScanFolderStructureOptions {
  includeEmpty?: boolean
  includeWrappers?: boolean
  includeDuplicateSiblings?: boolean
}

export interface EmptyFolderIssue {
  id: string
  kind: 'empty'
  folderId: string
  title: string
  parentId: string
  parentPath: string
  path: string
  index: number
  depth: number
  nestedEmptyFolderCount: number
  totalEmptyFolderCount: number
  maxDepth: number
  descendantTitles: string[]
  previewDescription: string
}

export interface WrapperChainNodeInfo {
  folderId: string
  title: string
  path: string
  index: number
}

export interface WrapperChainIssue {
  id: string
  kind: 'wrapper'
  outerFolderId: string
  outerParentId: string
  outerParentPath: string
  outerIndex: number
  depth: number
  wrapperFolders: WrapperChainNodeInfo[]
  chainDepth: number
  targetFolderId: string
  targetTitle: string
  targetPath: string
  targetDirectChildCount: number
  targetSubtreeBookmarkCount: number
  beforePath: string
  afterPath: string
  previewDescription: string
}

export interface DuplicateSiblingFolderInfo {
  folderId: string
  title: string
  path: string
  index: number
  directChildCount: number
  directBookmarkCount: number
  subtreeBookmarkCount: number
}

export interface DuplicateSiblingGroupIssue {
  id: string
  kind: 'duplicate-sibling'
  parentId: string
  parentPath: string
  depth: number
  normalizedTitle: string
  displayTitle: string
  keeper: DuplicateSiblingFolderInfo
  duplicates: DuplicateSiblingFolderInfo[]
  duplicateFolderCount: number
  totalMovedChildCount: number
  totalMovedBookmarkCount: number
  previewDescription: string
}

export type FolderStructureIssue =
  | EmptyFolderIssue
  | WrapperChainIssue
  | DuplicateSiblingGroupIssue

export interface FolderStructureScanSummary {
  totalIssues: number
  emptyFolderIssueCount: number
  totalEmptyFoldersToRemove: number
  wrapperChainCount: number
  totalWrapperFoldersToRemove: number
  duplicateSiblingGroupCount: number
  totalDuplicateFoldersToRemove: number
  totalRedundantFoldersToRemove: number
  scannedFolderCount: number
}

export interface FolderStructureScanPlan {
  summary: FolderStructureScanSummary
  emptyFolders: EmptyFolderIssue[]
  wrapperChains: WrapperChainIssue[]
  duplicateSiblingGroups: DuplicateSiblingGroupIssue[]
  allIssues: FolderStructureIssue[]
}

export interface EmptyFolderTreeSnapshotNode {
  originalId: string
  title: string
  children: EmptyFolderTreeSnapshotNode[]
}

export interface EmptyFolderRemoveUndoRecord {
  kind: 'empty'
  candidateId: string
  parentId: string
  originalIndex: number
  rootNode: EmptyFolderTreeSnapshotNode
}

export interface WrapperUnwrapUndoRecord {
  kind: 'wrapper'
  candidateId: string
  outerParentId: string
  outerIndex: number
  targetFolderId: string
  wrapperFolders: Array<{
    originalId: string
    title: string
  }>
  survivingWrapperId?: string
}

export interface DuplicateSiblingMovedChildUndoEntry {
  nodeId: string
  isFolder: boolean
  title: string
  url?: string
  originalIndex: number
}

export interface DuplicateSiblingMergedFolderUndoEntry {
  removedFolderId: string
  title: string
  parentId: string
  originalIndex: number
  movedChildren: DuplicateSiblingMovedChildUndoEntry[]
  recreatedFolderId?: string
  originalChildOrder?: ReadonlyArray<{ nodeId: string; originalIndex: number }>
}

export interface DuplicateSiblingMergeUndoRecord {
  kind: 'duplicate-sibling'
  candidateId: string
  keeperFolderId: string
  parentId: string
  mergedDuplicates: DuplicateSiblingMergedFolderUndoEntry[]
}

export type FolderStructureUndoRecord =
  | EmptyFolderRemoveUndoRecord
  | WrapperUnwrapUndoRecord
  | DuplicateSiblingMergeUndoRecord

export interface FolderStructureUndoSnapshot {
  createdAt: number
  records: FolderStructureUndoRecord[]
}

export interface FolderStructureCleanExecutionDeps {
  getSubTree?: (folderId: string) => Promise<chrome.bookmarks.BookmarkTreeNode | null>
  getBookmarkById?: (bookmarkId: string) => Promise<chrome.bookmarks.BookmarkTreeNode | null>
  getChildren?: (folderId: string) => Promise<chrome.bookmarks.BookmarkTreeNode[]>
  moveBookmark?: (
    bookmarkId: string,
    parentId: string,
    index?: number
  ) => Promise<chrome.bookmarks.BookmarkTreeNode | void>
  createBookmark?: (
    payload: chrome.bookmarks.CreateDetails
  ) => Promise<chrome.bookmarks.BookmarkTreeNode>
  removeBookmark?: (bookmarkId: string) => Promise<void>
  suppressAutoMutations?: boolean
  runWithSuppression?: <Result>(
    operation: () => Promise<Result>,
    reason: string
  ) => Promise<Result>
  initialAliasMap?: ReadonlyMap<string, string> | Readonly<Record<string, string>>
}

export interface FolderStructureCleanApplyResult {
  appliedCount: number
  skippedCount: number
  failedCount: number
  removedEmptyFolderCount: number
  unwrappedChainCount: number
  removedWrapperFolderCount: number
  mergedDuplicateGroupCount: number
  removedDuplicateFolderCount: number
  movedChildCount: number
  undoSnapshot: FolderStructureUndoSnapshot | null
  partiallyRemovedEmptyFolderIds?: string[]
}

export interface FolderStructureCleanUndoResult {
  restoredOperationCount: number
  recreatedFolderCount: number
  movedBackChildCount: number
  skippedCount: number
  failedCount: number
  remainingSnapshot: FolderStructureUndoSnapshot | null
  recreatedFolderIdMap?: Record<string, string>
}

interface AnalyzedFolderNode {
  node: chrome.bookmarks.BookmarkTreeNode
  folderId: string
  title: string
  displayTitle: string
  normalizedTitle: string
  parentId: string
  parentPath: string
  path: string
  index: number
  depth: number
  isProtected: boolean
  directBookmarkCount: number
  directFolderCount: number
  directChildCount: number
  subtreeBookmarkCount: number
  subtreeFolderCount: number
  maxRelativeDepth: number
  hasProtectedDescendant: boolean
  isRemovableEmpty: boolean
  childFolders: AnalyzedFolderNode[]
}

interface ResolvedExecutionDeps {
  getSubTree: (folderId: string) => Promise<chrome.bookmarks.BookmarkTreeNode | null>
  getBookmarkById: (bookmarkId: string) => Promise<chrome.bookmarks.BookmarkTreeNode | null>
  getChildren: (folderId: string) => Promise<chrome.bookmarks.BookmarkTreeNode[]>
  moveBookmark: (
    bookmarkId: string,
    parentId: string,
    index?: number
  ) => Promise<chrome.bookmarks.BookmarkTreeNode | void>
  createBookmark: (
    payload: chrome.bookmarks.CreateDetails
  ) => Promise<chrome.bookmarks.BookmarkTreeNode>
  removeBookmark: (bookmarkId: string) => Promise<void>
}

function normalizeId(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim()
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  return ''
}

function isFolderNode(node: chrome.bookmarks.BookmarkTreeNode | null | undefined): boolean {
  return Boolean(node) && !node?.url
}

function hasFolderTypeMetadata(
  node: chrome.bookmarks.BookmarkTreeNode | null | undefined
): boolean {
  if (!node || typeof node !== 'object') {
    return false
  }
  const folderTypeValue = (node as { folderType?: unknown }).folderType
  return typeof folderTypeValue === 'string' && folderTypeValue.trim().length > 0
}

function isUnmodifiableNode(node: chrome.bookmarks.BookmarkTreeNode | null | undefined): boolean {
  return Boolean(node && typeof node === 'object' && node.unmodifiable)
}

export function isProtectedBookmarkFolder(
  node: chrome.bookmarks.BookmarkTreeNode | null | undefined,
  parentIdOverride?: string
): boolean {
  if (!node || !isFolderNode(node)) {
    return true
  }
  const folderId = normalizeId(node.id)
  if (!folderId || PROTECTED_ROOT_FOLDER_IDS.has(folderId)) {
    return true
  }
  const resolvedParentId = normalizeId(
    parentIdOverride !== undefined ? parentIdOverride : node.parentId
  )
  if (resolvedParentId === BOOKMARK_ROOT_CONTAINER_ID) {
    return true
  }
  if (hasFolderTypeMetadata(node) || isUnmodifiableNode(node)) {
    return true
  }
  return false
}

export function normalizeFolderTitleKey(title: unknown): string {
  if (typeof title !== 'string') {
    return ''
  }
  return title.trim().toLowerCase()
}

function getRawFolderTitle(node: chrome.bookmarks.BookmarkTreeNode): string {
  return typeof node.title === 'string' ? node.title : ''
}

function getDisplayFolderTitle(node: chrome.bookmarks.BookmarkTreeNode): string {
  const trimmedTitle = getRawFolderTitle(node).trim()
  return trimmedTitle || '未命名文件夹'
}

function joinFolderPath(parentPath: string, title: string): string {
  if (!parentPath) {
    return title
  }
  return `${parentPath} / ${title}`
}

function findNodeInTree(
  roots: readonly chrome.bookmarks.BookmarkTreeNode[],
  targetId: string
): chrome.bookmarks.BookmarkTreeNode | null {
  const pendingNodes: chrome.bookmarks.BookmarkTreeNode[] = [...roots]
  const visitedIds = new Set<string>()
  while (pendingNodes.length > 0) {
    const currentNode = pendingNodes.pop()
    if (!currentNode) {
      continue
    }
    const currentId = normalizeId(currentNode.id)
    if (visitedIds.has(currentId)) {
      continue
    }
    visitedIds.add(currentId)
    if (currentId === targetId) {
      return currentNode
    }
    if (Array.isArray(currentNode.children) && currentNode.children.length > 0) {
      pendingNodes.push(...currentNode.children)
    }
  }
  return null
}

async function getDefaultSubTree(
  folderId: string
): Promise<chrome.bookmarks.BookmarkTreeNode | null> {
  const normalizedFolderId = normalizeId(folderId)
  if (!normalizedFolderId) {
    return null
  }
  const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome
  const bookmarksApi = chromeApi?.bookmarks
  if (bookmarksApi && typeof bookmarksApi.getSubTree === 'function') {
    try {
      return await new Promise<chrome.bookmarks.BookmarkTreeNode | null>((resolve, reject) => {
        bookmarksApi.getSubTree(normalizedFolderId, (nodes) => {
          const runtimeError = chromeApi?.runtime?.lastError
          if (runtimeError) {
            reject(new Error(runtimeError.message))
            return
          }
          resolve(Array.isArray(nodes) ? nodes[0] || null : null)
        })
      })
    } catch {
      const tree = await getBookmarkTree()
      return findNodeInTree(tree, normalizedFolderId)
    }
  }

  const tree = await getBookmarkTree()
  return findNodeInTree(tree, normalizedFolderId)
}

async function getDefaultChildren(
  folderId: string
): Promise<chrome.bookmarks.BookmarkTreeNode[]> {
  const normalizedFolderId = normalizeId(folderId)
  if (!normalizedFolderId) {
    throw new Error('目标文件夹 ID 无效')
  }
  const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome
  const bookmarksApi = chromeApi?.bookmarks
  if (bookmarksApi && typeof bookmarksApi.getChildren === 'function') {
    return await new Promise<chrome.bookmarks.BookmarkTreeNode[]>((resolve, reject) => {
      bookmarksApi.getChildren(normalizedFolderId, (children) => {
        const runtimeError = chromeApi?.runtime?.lastError
        if (runtimeError) {
          reject(new Error(runtimeError.message))
          return
        }
        resolve(Array.isArray(children) ? children : [])
      })
    })
  }

  const subTree = await getDefaultSubTree(normalizedFolderId)
  if (!subTree || !isFolderNode(subTree)) {
    throw new Error(`找不到目标文件夹：${normalizedFolderId}`)
  }
  return Array.isArray(subTree.children) ? subTree.children : []
}

function resolveExecutionDeps(
  deps: FolderStructureCleanExecutionDeps = {}
): ResolvedExecutionDeps {
  const resolvedGetSubTree =
    deps.getSubTree ??
    (async (folderId: string) => {
      return await getDefaultSubTree(folderId)
    })

  const resolvedGetBookmarkById =
    deps.getBookmarkById ??
    (deps.getSubTree
      ? async (bookmarkId: string) => await resolvedGetSubTree(bookmarkId)
      : getBookmarkById)

  const resolvedGetChildren =
    deps.getChildren ??
    (deps.getSubTree
      ? async (folderId: string) => {
          const folderNode = await resolvedGetSubTree(folderId)
          if (!folderNode || !isFolderNode(folderNode)) {
            throw new Error(`找不到目标文件夹：${folderId}`)
          }
          return Array.isArray(folderNode.children) ? folderNode.children : []
        }
      : getDefaultChildren)

  return {
    getSubTree: resolvedGetSubTree,
    getBookmarkById: resolvedGetBookmarkById,
    getChildren: resolvedGetChildren,
    moveBookmark: deps.moveBookmark ?? moveBookmark,
    createBookmark: deps.createBookmark ?? createBookmark,
    removeBookmark: deps.removeBookmark ?? removeBookmark
  }
}

async function runWithConfiguredSuppression<Result>(
  operation: () => Promise<Result>,
  reason: string,
  deps: FolderStructureCleanExecutionDeps
): Promise<Result> {
  if (deps.suppressAutoMutations === false) {
    return await operation()
  }
  if (deps.runWithSuppression) {
    return await deps.runWithSuppression(operation, reason)
  }
  return await withSuppressedAutoBookmarkMutations(operation, { reason })
}

async function safeGetSubTree(
  getSubTreeFn: (folderId: string) => Promise<chrome.bookmarks.BookmarkTreeNode | null>,
  folderId: string
): Promise<chrome.bookmarks.BookmarkTreeNode | null> {
  try {
    return await getSubTreeFn(folderId)
  } catch {
    return null
  }
}

async function safeGetBookmarkById(
  getBookmarkByIdFn: (bookmarkId: string) => Promise<chrome.bookmarks.BookmarkTreeNode | null>,
  bookmarkId: string
): Promise<chrome.bookmarks.BookmarkTreeNode | null> {
  try {
    return await getBookmarkByIdFn(bookmarkId)
  } catch {
    return null
  }
}

async function safeGetChildren(
  getChildrenFn: (folderId: string) => Promise<chrome.bookmarks.BookmarkTreeNode[]>,
  folderId: string
): Promise<chrome.bookmarks.BookmarkTreeNode[] | null> {
  try {
    return await getChildrenFn(folderId)
  } catch {
    return null
  }
}

function collectDescendantFolderTitles(
  folder: AnalyzedFolderNode,
  collectedTitles: string[],
  limit = 6
): void {
  for (const childFolder of folder.childFolders) {
    if (collectedTitles.length >= limit) {
      return
    }
    collectedTitles.push(childFolder.displayTitle)
    collectDescendantFolderTitles(childFolder, collectedTitles, limit)
  }
}

function analyzeFolderSubtree(
  node: chrome.bookmarks.BookmarkTreeNode,
  parentId: string,
  parentPath: string,
  fallbackIndex: number,
  depth: number,
  visitedIds: Set<string>
): AnalyzedFolderNode | null {
  if (!isFolderNode(node) || depth > MAX_TREE_DEPTH) {
    return null
  }
  const folderId = normalizeId(node.id)
  if (!folderId || visitedIds.has(folderId)) {
    return null
  }
  visitedIds.add(folderId)

  const resolvedParentId = normalizeId(parentId || node.parentId)
  const isProtected = isProtectedBookmarkFolder(node, resolvedParentId)
  const rawTitle = getRawFolderTitle(node)
  const displayTitle = getDisplayFolderTitle(node)
  const normalizedTitle = normalizeFolderTitleKey(rawTitle)
  const currentPath =
    folderId === BOOKMARK_ROOT_CONTAINER_ID
      ? ''
      : joinFolderPath(parentPath, displayTitle)
  const resolvedIndex =
    typeof node.index === 'number' && Number.isFinite(node.index) && node.index >= 0
      ? node.index
      : fallbackIndex

  const children = Array.isArray(node.children) ? node.children : []
  let directBookmarkCount = 0
  let directFolderCount = 0
  let subtreeBookmarkCount = 0
  let subtreeFolderCount = 1
  let maxRelativeDepth = 0
  let hasProtectedDescendant = isProtected
  const childFolders: AnalyzedFolderNode[] = []

  for (let childPosition = 0; childPosition < children.length; childPosition += 1) {
    const childNode = children[childPosition]
    if (!childNode) {
      continue
    }
    if (childNode.url) {
      directBookmarkCount += 1
      subtreeBookmarkCount += 1
      continue
    }
    directFolderCount += 1
    const analyzedChild = analyzeFolderSubtree(
      childNode,
      folderId,
      currentPath,
      childPosition,
      depth + 1,
      visitedIds
    )
    if (!analyzedChild) {
      continue
    }
    childFolders.push(analyzedChild)
    subtreeBookmarkCount += analyzedChild.subtreeBookmarkCount
    subtreeFolderCount += analyzedChild.subtreeFolderCount
    maxRelativeDepth = Math.max(maxRelativeDepth, analyzedChild.maxRelativeDepth + 1)
    if (analyzedChild.hasProtectedDescendant) {
      hasProtectedDescendant = true
    }
  }

  const isRemovableEmpty =
    !isProtected && subtreeBookmarkCount === 0 && !hasProtectedDescendant

  return {
    node,
    folderId,
    title: rawTitle,
    displayTitle,
    normalizedTitle,
    parentId: resolvedParentId,
    parentPath,
    path: currentPath,
    index: resolvedIndex,
    depth,
    isProtected,
    directBookmarkCount,
    directFolderCount,
    directChildCount: children.length,
    subtreeBookmarkCount,
    subtreeFolderCount,
    maxRelativeDepth,
    hasProtectedDescendant,
    isRemovableEmpty,
    childFolders
  }
}

function isSingleSubfolderWrapperNode(
  folder: AnalyzedFolderNode,
  duplicateMemberIds: ReadonlySet<string>
): boolean {
  if (folder.isProtected || folder.isRemovableEmpty) {
    return false
  }
  if (duplicateMemberIds.has(folder.folderId)) {
    return false
  }
  if (folder.subtreeBookmarkCount <= 0) {
    return false
  }
  if (folder.directBookmarkCount !== 0 || folder.directChildCount !== 1) {
    return false
  }
  if (folder.childFolders.length !== 1) {
    return false
  }
  const onlyChild = folder.childFolders[0]
  if (!onlyChild || onlyChild.isProtected || onlyChild.isRemovableEmpty) {
    return false
  }
  return onlyChild.subtreeBookmarkCount > 0
}

function toDuplicateSiblingFolderInfo(folder: AnalyzedFolderNode): DuplicateSiblingFolderInfo {
  return {
    folderId: folder.folderId,
    title: folder.displayTitle,
    path: folder.path,
    index: folder.index,
    directChildCount: folder.directChildCount,
    directBookmarkCount: folder.directBookmarkCount,
    subtreeBookmarkCount: folder.subtreeBookmarkCount
  }
}

function buildEmptyPreviewDescription(
  folder: AnalyzedFolderNode,
  nestedEmptyFolderCount: number
): string {
  if (nestedEmptyFolderCount > 0) {
    return `删除空目录「${folder.displayTitle}」及其内部 ${nestedEmptyFolderCount} 个空子目录（共 ${nestedEmptyFolderCount + 1} 个空文件夹，0 条书签）`
  }
  return `删除空文件夹「${folder.displayTitle}」（0 条书签）`
}

function buildWrapperPreviewDescription(
  wrapperFolders: readonly WrapperChainNodeInfo[],
  targetTitle: string,
  afterPath: string,
  targetSubtreeBookmarkCount: number
): string {
  const wrapperNames = wrapperFolders.map((wrapper) => `「${wrapper.title}」`).join(' / ')
  return `展开 ${wrapperFolders.length} 层冗余包装 ${wrapperNames}，将「${targetTitle}」（${targetSubtreeBookmarkCount} 条书签）提升至 ${afterPath}`
}

function buildDuplicateSiblingPreviewDescription(
  keeper: DuplicateSiblingFolderInfo,
  duplicates: readonly DuplicateSiblingFolderInfo[],
  totalMovedChildCount: number,
  totalMovedBookmarkCount: number
): string {
  if (totalMovedChildCount === 0) {
    return `保留「${keeper.title}」（${keeper.subtreeBookmarkCount} 条书签），移除 ${duplicates.length} 个同名空重复夹`
  }
  return `合并 ${duplicates.length} 个同名重复夹到「${keeper.title}」（迁入 ${totalMovedChildCount} 个子项、含 ${totalMovedBookmarkCount} 条书签并移除重复夹）`
}

export function scanFolderStructureIssues(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[],
  options: ScanFolderStructureOptions = {}
): FolderStructureScanPlan {
  const includeEmpty = options.includeEmpty !== false
  const includeWrappers = options.includeWrappers !== false
  const includeDuplicateSiblings = options.includeDuplicateSiblings !== false

  const analyzedRoots: AnalyzedFolderNode[] = []
  const visitedIds = new Set<string>()
  let scannedFolderCount = 0

  for (let rootPosition = 0; rootPosition < tree.length; rootPosition += 1) {
    const rootNode = tree[rootPosition]
    if (!rootNode) {
      continue
    }
    const analyzedRoot = analyzeFolderSubtree(
      rootNode,
      normalizeId(rootNode.parentId),
      '',
      rootPosition,
      0,
      visitedIds
    )
    if (analyzedRoot) {
      analyzedRoots.push(analyzedRoot)
    }
  }

  const countScannedUserFolders = (folder: AnalyzedFolderNode) => {
    if (!folder.isProtected) {
      scannedFolderCount += 1
    }
    for (const childFolder of folder.childFolders) {
      countScannedUserFolders(childFolder)
    }
  }
  for (const analyzedRoot of analyzedRoots) {
    countScannedUserFolders(analyzedRoot)
  }

  const duplicateSiblingGroups: DuplicateSiblingGroupIssue[] = []
  const duplicateMemberIds = new Set<string>()
  const claimedLeafEmptyIds = new Set<string>()

  const collectDuplicateGroups = (parentFolder: AnalyzedFolderNode) => {
    if (parentFolder.isRemovableEmpty) {
      return
    }
    if (parentFolder.folderId !== BOOKMARK_ROOT_CONTAINER_ID && includeDuplicateSiblings) {
      const siblingBuckets = new Map<string, AnalyzedFolderNode[]>()
      for (const childFolder of parentFolder.childFolders) {
        if (childFolder.isProtected) {
          continue
        }
        if (!childFolder.normalizedTitle) {
          continue
        }
        if (childFolder.isRemovableEmpty && childFolder.directFolderCount > 0) {
          continue
        }
        const existingBucket = siblingBuckets.get(childFolder.normalizedTitle)
        if (existingBucket) {
          existingBucket.push(childFolder)
        } else {
          siblingBuckets.set(childFolder.normalizedTitle, [childFolder])
        }
      }

      for (const [normalizedTitle, siblings] of siblingBuckets.entries()) {
        if (siblings.length < 2) {
          continue
        }
        const hasNonEmptySibling = siblings.some((sibling) => sibling.subtreeBookmarkCount > 0)
        if (!hasNonEmptySibling) {
          continue
        }

        const rankedSiblings = siblings.slice().sort((leftFolder, rightFolder) => {
          const bookmarkDiff = rightFolder.subtreeBookmarkCount - leftFolder.subtreeBookmarkCount
          if (bookmarkDiff !== 0) {
            return bookmarkDiff
          }
          const indexDiff = leftFolder.index - rightFolder.index
          if (indexDiff !== 0) {
            return indexDiff
          }
          return leftFolder.folderId.localeCompare(rightFolder.folderId)
        })

        const keeperFolder = rankedSiblings[0]
        const duplicateFolders = rankedSiblings
          .slice(1)
          .sort((leftFolder, rightFolder) => leftFolder.index - rightFolder.index)

        duplicateMemberIds.add(keeperFolder.folderId)
        for (const duplicateFolder of duplicateFolders) {
          duplicateMemberIds.add(duplicateFolder.folderId)
          if (duplicateFolder.isRemovableEmpty && duplicateFolder.directChildCount === 0) {
            claimedLeafEmptyIds.add(duplicateFolder.folderId)
          }
        }

        const keeperInfo = toDuplicateSiblingFolderInfo(keeperFolder)
        const duplicateInfos = duplicateFolders.map(toDuplicateSiblingFolderInfo)
        const totalMovedChildCount = duplicateInfos.reduce(
          (accumulator, item) => accumulator + item.directChildCount,
          0
        )
        const totalMovedBookmarkCount = duplicateInfos.reduce(
          (accumulator, item) => accumulator + item.subtreeBookmarkCount,
          0
        )

        duplicateSiblingGroups.push({
          id: `duplicate-sibling:${parentFolder.folderId}:${normalizedTitle}`,
          kind: 'duplicate-sibling',
          parentId: parentFolder.folderId,
          parentPath: parentFolder.path || parentFolder.displayTitle,
          depth: parentFolder.depth + 1,
          normalizedTitle,
          displayTitle: keeperInfo.title,
          keeper: keeperInfo,
          duplicates: duplicateInfos,
          duplicateFolderCount: duplicateInfos.length,
          totalMovedChildCount,
          totalMovedBookmarkCount,
          previewDescription: buildDuplicateSiblingPreviewDescription(
            keeperInfo,
            duplicateInfos,
            totalMovedChildCount,
            totalMovedBookmarkCount
          )
        })
      }
    }

    for (const childFolder of parentFolder.childFolders) {
      collectDuplicateGroups(childFolder)
    }
  }

  for (const analyzedRoot of analyzedRoots) {
    collectDuplicateGroups(analyzedRoot)
  }

  const emptyFolders: EmptyFolderIssue[] = []
  const collectEmptySubtreeRoots = (
    folder: AnalyzedFolderNode,
    parentIsRemovableEmpty: boolean
  ) => {
    if (folder.isRemovableEmpty) {
      if (includeEmpty && !parentIsRemovableEmpty && !claimedLeafEmptyIds.has(folder.folderId)) {
        const nestedEmptyFolderCount = Math.max(0, folder.subtreeFolderCount - 1)
        const descendantTitles: string[] = []
        collectDescendantFolderTitles(folder, descendantTitles)
        emptyFolders.push({
          id: `empty:${folder.folderId}`,
          kind: 'empty',
          folderId: folder.folderId,
          title: folder.displayTitle,
          parentId: folder.parentId,
          parentPath: folder.parentPath,
          path: folder.path,
          index: folder.index,
          depth: folder.depth,
          nestedEmptyFolderCount,
          totalEmptyFolderCount: folder.subtreeFolderCount,
          maxDepth: folder.maxRelativeDepth,
          descendantTitles,
          previewDescription: buildEmptyPreviewDescription(folder, nestedEmptyFolderCount)
        })
      }
      return
    }

    for (const childFolder of folder.childFolders) {
      collectEmptySubtreeRoots(childFolder, false)
    }
  }

  for (const analyzedRoot of analyzedRoots) {
    collectEmptySubtreeRoots(analyzedRoot, false)
  }

  const wrapperChains: WrapperChainIssue[] = []
  const collectWrapperChains = (folder: AnalyzedFolderNode) => {
    if (folder.isRemovableEmpty) {
      return
    }

    if (includeWrappers && isSingleSubfolderWrapperNode(folder, duplicateMemberIds)) {
      const wrapperNodes: AnalyzedFolderNode[] = [folder]
      let targetNode = folder.childFolders[0]
      while (targetNode && isSingleSubfolderWrapperNode(targetNode, duplicateMemberIds)) {
        wrapperNodes.push(targetNode)
        targetNode = targetNode.childFolders[0]
      }

      if (targetNode && !targetNode.isProtected && !targetNode.isRemovableEmpty) {
        const wrapperInfos: WrapperChainNodeInfo[] = wrapperNodes.map((wrapperNode) => ({
          folderId: wrapperNode.folderId,
          title: wrapperNode.displayTitle,
          path: wrapperNode.path,
          index: wrapperNode.index
        }))
        const afterPath = joinFolderPath(folder.parentPath, targetNode.displayTitle)
        wrapperChains.push({
          id: `wrapper:${folder.folderId}`,
          kind: 'wrapper',
          outerFolderId: folder.folderId,
          outerParentId: folder.parentId,
          outerParentPath: folder.parentPath,
          outerIndex: folder.index,
          depth: folder.depth,
          wrapperFolders: wrapperInfos,
          chainDepth: wrapperInfos.length,
          targetFolderId: targetNode.folderId,
          targetTitle: targetNode.displayTitle,
          targetPath: targetNode.path,
          targetDirectChildCount: targetNode.directChildCount,
          targetSubtreeBookmarkCount: targetNode.subtreeBookmarkCount,
          beforePath: targetNode.path,
          afterPath,
          previewDescription: buildWrapperPreviewDescription(
            wrapperInfos,
            targetNode.displayTitle,
            afterPath,
            targetNode.subtreeBookmarkCount
          )
        })

        for (const childOfTarget of targetNode.childFolders) {
          collectWrapperChains(childOfTarget)
        }
        return
      }
    }

    for (const childFolder of folder.childFolders) {
      collectWrapperChains(childFolder)
    }
  }

  for (const analyzedRoot of analyzedRoots) {
    collectWrapperChains(analyzedRoot)
  }

  const totalEmptyFoldersToRemove = emptyFolders.reduce(
    (accumulator, item) => accumulator + item.totalEmptyFolderCount,
    0
  )
  const totalWrapperFoldersToRemove = wrapperChains.reduce(
    (accumulator, item) => accumulator + item.chainDepth,
    0
  )
  const totalDuplicateFoldersToRemove = duplicateSiblingGroups.reduce(
    (accumulator, item) => accumulator + item.duplicateFolderCount,
    0
  )

  const allIssues: FolderStructureIssue[] = [
    ...emptyFolders,
    ...wrapperChains,
    ...duplicateSiblingGroups
  ]

  return {
    summary: {
      totalIssues: allIssues.length,
      emptyFolderIssueCount: emptyFolders.length,
      totalEmptyFoldersToRemove,
      wrapperChainCount: wrapperChains.length,
      totalWrapperFoldersToRemove,
      duplicateSiblingGroupCount: duplicateSiblingGroups.length,
      totalDuplicateFoldersToRemove,
      totalRedundantFoldersToRemove:
        totalEmptyFoldersToRemove + totalWrapperFoldersToRemove + totalDuplicateFoldersToRemove,
      scannedFolderCount
    },
    emptyFolders,
    wrapperChains,
    duplicateSiblingGroups,
    allIssues
  }
}

function inspectLiveSubtree(
  node: chrome.bookmarks.BookmarkTreeNode,
  depth = 0
): {
  bookmarkCount: number
  folderCount: number
  hasProtectedFolder: boolean
} {
  if (depth > MAX_TREE_DEPTH) {
    return {
      bookmarkCount: 0,
      folderCount: 0,
      hasProtectedFolder: true
    }
  }
  if (node.url) {
    return {
      bookmarkCount: 1,
      folderCount: 0,
      hasProtectedFolder: false
    }
  }
  let bookmarkCount = 0
  let folderCount = 1
  let hasProtectedFolder = isProtectedBookmarkFolder(node)
  const children = Array.isArray(node.children) ? node.children : []
  for (const childNode of children) {
    if (!childNode) {
      continue
    }
    const childStats = inspectLiveSubtree(childNode, depth + 1)
    bookmarkCount += childStats.bookmarkCount
    folderCount += childStats.folderCount
    if (childStats.hasProtectedFolder) {
      hasProtectedFolder = true
    }
  }
  return {
    bookmarkCount,
    folderCount,
    hasProtectedFolder
  }
}

function buildEmptySubtreeSnapshot(
  node: chrome.bookmarks.BookmarkTreeNode
): EmptyFolderTreeSnapshotNode {
  const childSnapshots: EmptyFolderTreeSnapshotNode[] = []
  const children = Array.isArray(node.children) ? node.children : []
  for (const childNode of children) {
    if (!childNode || childNode.url) {
      continue
    }
    childSnapshots.push(buildEmptySubtreeSnapshot(childNode))
  }
  return {
    originalId: normalizeId(node.id),
    title: getRawFolderTitle(node),
    children: childSnapshots
  }
}

function collectPostOrderEmptyFolderIds(
  snapshotNode: EmptyFolderTreeSnapshotNode,
  orderedIds: string[]
): void {
  for (const childSnapshot of snapshotNode.children) {
    collectPostOrderEmptyFolderIds(childSnapshot, orderedIds)
  }
  orderedIds.push(snapshotNode.originalId)
}

async function resolveLiveChildIndex(
  parentId: string,
  targetNodeId: string,
  fallbackIndex: number | undefined,
  getChildrenFn: (folderId: string) => Promise<chrome.bookmarks.BookmarkTreeNode[]>
): Promise<number> {
  const siblingNodes = await safeGetChildren(getChildrenFn, parentId)
  if (siblingNodes) {
    const matchedIndex = siblingNodes.findIndex(
      (siblingNode) => normalizeId(siblingNode.id) === targetNodeId
    )
    if (matchedIndex >= 0) {
      return matchedIndex
    }
  }
  if (typeof fallbackIndex === 'number' && Number.isFinite(fallbackIndex) && fallbackIndex >= 0) {
    return fallbackIndex
  }
  return 0
}

function resolveAliasedId(
  originalId: string,
  aliasMap: ReadonlyMap<string, string>,
  externalAliasMap?: ReadonlyMap<string, string>
): string {
  let currentId = normalizeId(originalId)
  const visitedIds = new Set<string>()
  while (currentId && !visitedIds.has(currentId)) {
    const nextId = aliasMap.get(currentId) || externalAliasMap?.get(currentId)
    if (!nextId) break
    visitedIds.add(currentId)
    currentId = nextId
  }
  return currentId
}

export function hasUndoableFolderStructureCleanChanges(
  snapshot: FolderStructureUndoSnapshot | null | undefined
): boolean {
  return Boolean(snapshot && Array.isArray(snapshot.records) && snapshot.records.length > 0)
}

export async function applyFolderStructureClean(
  plan: FolderStructureScanPlan,
  selectedIds: Iterable<string>,
  deps: FolderStructureCleanExecutionDeps = {}
): Promise<FolderStructureCleanApplyResult> {
  const selectedIdSet = new Set<string>()
  for (const rawId of selectedIds) {
    const normalizedCandidateId = normalizeId(rawId)
    if (normalizedCandidateId) {
      selectedIdSet.add(normalizedCandidateId)
    }
  }

  const selectedDuplicateGroups = plan.duplicateSiblingGroups
    .filter((issue) => selectedIdSet.has(issue.id))
    .sort((leftIssue, rightIssue) => rightIssue.depth - leftIssue.depth)
  const selectedWrapperChains = plan.wrapperChains
    .filter((issue) => selectedIdSet.has(issue.id))
    .sort((leftIssue, rightIssue) => rightIssue.depth - leftIssue.depth)
  const selectedEmptyFolders = plan.emptyFolders
    .filter((issue) => selectedIdSet.has(issue.id))
    .sort((leftIssue, rightIssue) => rightIssue.depth - leftIssue.depth)

  if (
    selectedDuplicateGroups.length === 0 &&
    selectedWrapperChains.length === 0 &&
    selectedEmptyFolders.length === 0
  ) {
    return {
      appliedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      removedEmptyFolderCount: 0,
      unwrappedChainCount: 0,
      removedWrapperFolderCount: 0,
      mergedDuplicateGroupCount: 0,
      removedDuplicateFolderCount: 0,
      movedChildCount: 0,
      undoSnapshot: null
    }
  }

  return await runWithConfiguredSuppression(
    async () => {
      const resolvedDeps = resolveExecutionDeps(deps)
      const undoRecords: FolderStructureUndoRecord[] = []
      const partiallyRemovedEmptyFolderIds: string[] = []

      let appliedCount = 0
      let skippedCount = 0
      let failedCount = 0
      let removedEmptyFolderCount = 0
      let unwrappedChainCount = 0
      let removedWrapperFolderCount = 0
      let mergedDuplicateGroupCount = 0
      let removedDuplicateFolderCount = 0
      let movedChildCount = 0

      for (const duplicateGroup of selectedDuplicateGroups) {
        const liveKeeper = await safeGetSubTree(
          resolvedDeps.getSubTree,
          duplicateGroup.keeper.folderId
        )
        if (
          !liveKeeper ||
          !isFolderNode(liveKeeper) ||
          isProtectedBookmarkFolder(liveKeeper) ||
          normalizeFolderTitleKey(liveKeeper.title) !== duplicateGroup.normalizedTitle
        ) {
          skippedCount += 1
          continue
        }

        const liveKeeperParentId = normalizeId(liveKeeper.parentId)
        if (!liveKeeperParentId) {
          skippedCount += 1
          continue
        }

        const mergedDuplicatesForUndo: DuplicateSiblingMergedFolderUndoEntry[] = []
        let groupHadFailure = false

        for (const duplicateInfo of duplicateGroup.duplicates) {
          const liveDuplicate = await safeGetSubTree(
            resolvedDeps.getSubTree,
            duplicateInfo.folderId
          )
          if (
            !liveDuplicate ||
            !isFolderNode(liveDuplicate) ||
            isProtectedBookmarkFolder(liveDuplicate) ||
            normalizeId(liveDuplicate.id) === normalizeId(liveKeeper.id) ||
            normalizeId(liveDuplicate.parentId) !== liveKeeperParentId ||
            normalizeFolderTitleKey(liveDuplicate.title) !== duplicateGroup.normalizedTitle
          ) {
            skippedCount += 1
            continue
          }

          const duplicateLiveIndex = await resolveLiveChildIndex(
            liveKeeperParentId,
            duplicateInfo.folderId,
            liveDuplicate.index,
            resolvedDeps.getChildren
          )
          const liveDuplicateChildren = Array.isArray(liveDuplicate.children)
            ? liveDuplicate.children
            : (await safeGetChildren(resolvedDeps.getChildren, duplicateInfo.folderId)) || []

          const movedChildrenForUndo: DuplicateSiblingMovedChildUndoEntry[] = []
          let moveFailed = false

          for (
            let childPosition = 0;
            childPosition < liveDuplicateChildren.length;
            childPosition += 1
          ) {
            const childNode = liveDuplicateChildren[childPosition]
            if (!childNode) {
              continue
            }
            const childId = normalizeId(childNode.id)
            if (!childId) {
              continue
            }
            try {
              await resolvedDeps.moveBookmark(childId, duplicateGroup.keeper.folderId)
              movedChildCount += 1
              movedChildrenForUndo.push({
                nodeId: childId,
                isFolder: !childNode.url,
                title: getRawFolderTitle(childNode),
                ...(childNode.url ? { url: childNode.url } : {}),
                originalIndex: childPosition
              })
            } catch {
              moveFailed = true
              groupHadFailure = true
              break
            }
          }

          if (moveFailed) {
            if (movedChildrenForUndo.length > 0) {
              for (
                let rollbackIndex = movedChildrenForUndo.length - 1;
                rollbackIndex >= 0;
                rollbackIndex -= 1
              ) {
                const movedEntry = movedChildrenForUndo[rollbackIndex]
                try {
                  await resolvedDeps.moveBookmark(
                    movedEntry.nodeId,
                    duplicateInfo.folderId,
                    movedEntry.originalIndex
                  )
                  movedChildCount = Math.max(0, movedChildCount - 1)
                } catch {
                  void 0
                }
              }
            }
            failedCount += 1
            continue
          }

          const remainingDuplicateChildren = await safeGetChildren(
            resolvedDeps.getChildren,
            duplicateInfo.folderId
          )
          if (!remainingDuplicateChildren || remainingDuplicateChildren.length > 0) {
            for (const movedEntry of movedChildrenForUndo) {
              try {
                await resolvedDeps.moveBookmark(
                  movedEntry.nodeId,
                  duplicateInfo.folderId,
                  movedEntry.originalIndex
                )
                movedChildCount = Math.max(0, movedChildCount - 1)
              } catch {
                void 0
              }
            }
            skippedCount += 1
            continue
          }

          try {
            await resolvedDeps.removeBookmark(duplicateInfo.folderId)
            removedDuplicateFolderCount += 1
            mergedDuplicatesForUndo.push({
              removedFolderId: duplicateInfo.folderId,
              title: getRawFolderTitle(liveDuplicate),
              parentId: liveKeeperParentId,
              originalIndex: duplicateLiveIndex,
              movedChildren: movedChildrenForUndo
            })
          } catch {
            groupHadFailure = true
            failedCount += 1
            for (const movedEntry of movedChildrenForUndo) {
              try {
                await resolvedDeps.moveBookmark(
                  movedEntry.nodeId,
                  duplicateInfo.folderId,
                  movedEntry.originalIndex
                )
                movedChildCount = Math.max(0, movedChildCount - 1)
              } catch {
                void 0
              }
            }
          }
        }

        if (mergedDuplicatesForUndo.length > 0) {
          appliedCount += 1
          mergedDuplicateGroupCount += 1
          undoRecords.push({
            kind: 'duplicate-sibling',
            candidateId: duplicateGroup.id,
            keeperFolderId: duplicateGroup.keeper.folderId,
            parentId: liveKeeperParentId,
            mergedDuplicates: mergedDuplicatesForUndo
          })
        } else if (!groupHadFailure && duplicateGroup.duplicates.length === 0) {
          skippedCount += 1
        }
      }

      for (const wrapperChain of selectedWrapperChains) {
        const liveOuterNode = await safeGetSubTree(
          resolvedDeps.getSubTree,
          wrapperChain.outerFolderId
        )
        if (
          !liveOuterNode ||
          !isFolderNode(liveOuterNode) ||
          isProtectedBookmarkFolder(liveOuterNode)
        ) {
          skippedCount += 1
          continue
        }

        const liveOuterParentId = normalizeId(liveOuterNode.parentId)
        if (!liveOuterParentId) {
          skippedCount += 1
          continue
        }

        let currentLiveNode: chrome.bookmarks.BookmarkTreeNode = liveOuterNode
        let chainStillValid = true
        const verifiedWrapperFolders: Array<{ originalId: string; title: string }> = []

        for (let chainIndex = 0; chainIndex < wrapperChain.wrapperFolders.length; chainIndex += 1) {
          const expectedWrapper = wrapperChain.wrapperFolders[chainIndex]
          if (
            !isFolderNode(currentLiveNode) ||
            isProtectedBookmarkFolder(currentLiveNode) ||
            normalizeId(currentLiveNode.id) !== expectedWrapper.folderId
          ) {
            chainStillValid = false
            break
          }
          const currentChildren = Array.isArray(currentLiveNode.children)
            ? currentLiveNode.children
            : []
          if (currentChildren.length !== 1) {
            chainStillValid = false
            break
          }
          const onlyChild = currentChildren[0]
          if (!onlyChild || !isFolderNode(onlyChild) || isProtectedBookmarkFolder(onlyChild)) {
            chainStillValid = false
            break
          }
          verifiedWrapperFolders.push({
            originalId: normalizeId(currentLiveNode.id),
            title: getRawFolderTitle(currentLiveNode)
          })
          currentLiveNode = onlyChild
        }

        if (!chainStillValid || normalizeId(currentLiveNode.id) !== wrapperChain.targetFolderId) {
          skippedCount += 1
          continue
        }

        const targetSubtreeStats = inspectLiveSubtree(currentLiveNode)
        if (targetSubtreeStats.bookmarkCount <= 0) {
          skippedCount += 1
          continue
        }

        const liveOuterIndex = await resolveLiveChildIndex(
          liveOuterParentId,
          wrapperChain.outerFolderId,
          liveOuterNode.index,
          resolvedDeps.getChildren
        )

        try {
          await resolvedDeps.moveBookmark(
            wrapperChain.targetFolderId,
            liveOuterParentId,
            liveOuterIndex
          )
        } catch {
          failedCount += 1
          continue
        }

        const liveOuterAfterMove = await safeGetSubTree(
          resolvedDeps.getSubTree,
          wrapperChain.outerFolderId
        )
        const postMoveStats = liveOuterAfterMove ? inspectLiveSubtree(liveOuterAfterMove) : null
        if (!liveOuterAfterMove || !postMoveStats || postMoveStats.bookmarkCount > 0) {
          const innermostWrapperId =
            verifiedWrapperFolders[verifiedWrapperFolders.length - 1]?.originalId
          if (innermostWrapperId) {
            try {
              await resolvedDeps.moveBookmark(wrapperChain.targetFolderId, innermostWrapperId, 0)
            } catch {
              void 0
            }
          }
          skippedCount += 1
          continue
        }

        let wrapperRemovalFailed = false
        let removedInThisChain = 0
        for (
          let wrapperIndex = verifiedWrapperFolders.length - 1;
          wrapperIndex >= 0;
          wrapperIndex -= 1
        ) {
          const wrapperEntry = verifiedWrapperFolders[wrapperIndex]
          try {
            await resolvedDeps.removeBookmark(wrapperEntry.originalId)
            removedInThisChain += 1
          } catch {
            wrapperRemovalFailed = true
            break
          }
        }

        if (wrapperRemovalFailed) {
          failedCount += 1
          const survivingWrapper =
            verifiedWrapperFolders[verifiedWrapperFolders.length - removedInThisChain - 1]
          const survivingWrapperId = survivingWrapper?.originalId || ''
          if (removedInThisChain > 0) {
            removedWrapperFolderCount += removedInThisChain
            undoRecords.push({
              kind: 'wrapper',
              candidateId: wrapperChain.id,
              outerParentId: liveOuterParentId,
              outerIndex: liveOuterIndex,
              targetFolderId: wrapperChain.targetFolderId,
              wrapperFolders: verifiedWrapperFolders.slice(
                verifiedWrapperFolders.length - removedInThisChain
              ),
              ...(survivingWrapperId ? { survivingWrapperId } : {})
            })
          } else if (survivingWrapperId) {
            let rolledBackMove = false
            try {
              await resolvedDeps.moveBookmark(wrapperChain.targetFolderId, survivingWrapperId, 0)
              rolledBackMove = true
            } catch {
              rolledBackMove = false
            }
            if (!rolledBackMove) {
              undoRecords.push({
                kind: 'wrapper',
                candidateId: wrapperChain.id,
                outerParentId: liveOuterParentId,
                outerIndex: liveOuterIndex,
                targetFolderId: wrapperChain.targetFolderId,
                wrapperFolders: [],
                survivingWrapperId
              })
            }
          }
          continue
        }

        appliedCount += 1
        unwrappedChainCount += 1
        removedWrapperFolderCount += removedInThisChain
        movedChildCount += 1
        undoRecords.push({
          kind: 'wrapper',
          candidateId: wrapperChain.id,
          outerParentId: liveOuterParentId,
          outerIndex: liveOuterIndex,
          targetFolderId: wrapperChain.targetFolderId,
          wrapperFolders: verifiedWrapperFolders
        })
      }

      for (const emptyFolder of selectedEmptyFolders) {
        const liveEmptySubtree = await safeGetSubTree(
          resolvedDeps.getSubTree,
          emptyFolder.folderId
        )
        if (
          !liveEmptySubtree ||
          !isFolderNode(liveEmptySubtree) ||
          isProtectedBookmarkFolder(liveEmptySubtree)
        ) {
          skippedCount += 1
          continue
        }

        const liveStats = inspectLiveSubtree(liveEmptySubtree)
        if (liveStats.bookmarkCount > 0 || liveStats.hasProtectedFolder) {
          skippedCount += 1
          continue
        }

        const liveParentId = normalizeId(liveEmptySubtree.parentId)
        if (!liveParentId) {
          skippedCount += 1
          continue
        }

        const liveIndex = await resolveLiveChildIndex(
          liveParentId,
          emptyFolder.folderId,
          liveEmptySubtree.index,
          resolvedDeps.getChildren
        )
        const subtreeSnapshot = buildEmptySubtreeSnapshot(liveEmptySubtree)
        const orderedIdsToDelete: string[] = []
        collectPostOrderEmptyFolderIds(subtreeSnapshot, orderedIdsToDelete)

        let removeFailed = false
        const removedInSubtree: string[] = []
        for (const folderIdToDelete of orderedIdsToDelete) {
          try {
            await resolvedDeps.removeBookmark(folderIdToDelete)
            removedInSubtree.push(folderIdToDelete)
          } catch {
            removeFailed = true
            break
          }
        }

        if (removeFailed) {
          failedCount += 1
          if (removedInSubtree.length > 0) {
            removedEmptyFolderCount += removedInSubtree.length
            partiallyRemovedEmptyFolderIds.push(...removedInSubtree)
            const removedSet = new Set(removedInSubtree)
            const collectPartialDeleted = (node: EmptyFolderTreeSnapshotNode): void => {
              let deletedBefore = 0
              for (let childIndex = 0; childIndex < node.children.length; childIndex += 1) {
                const child = node.children[childIndex]
                if (removedSet.has(child.originalId)) {
                  undoRecords.push({
                    kind: 'empty',
                    candidateId: emptyFolder.id + ':partial:' + child.originalId,
                    parentId: node.originalId,
                    originalIndex: Math.max(0, childIndex - deletedBefore),
                    rootNode: child
                  })
                  deletedBefore += 1
                } else {
                  collectPartialDeleted(child)
                }
              }
            }
            collectPartialDeleted(subtreeSnapshot)
          }
          continue
        }
        const removedSubtreeFolders = removedInSubtree.length

        appliedCount += 1
        removedEmptyFolderCount += removedSubtreeFolders
        undoRecords.push({
          kind: 'empty',
          candidateId: emptyFolder.id,
          parentId: liveParentId,
          originalIndex: liveIndex,
          rootNode: subtreeSnapshot
        })
      }

      return {
        appliedCount,
        skippedCount,
        failedCount,
        removedEmptyFolderCount,
        unwrappedChainCount,
        removedWrapperFolderCount,
        mergedDuplicateGroupCount,
        removedDuplicateFolderCount,
        movedChildCount,
        undoSnapshot:
          undoRecords.length > 0
            ? {
                createdAt: Date.now(),
                records: undoRecords
              }
            : null,
        ...(partiallyRemovedEmptyFolderIds.length > 0 ? { partiallyRemovedEmptyFolderIds } : {})
      }
    },
    'folder-structure-clean',
    deps
  )
}

async function recreateEmptyFolderTree(
  snapshotNode: EmptyFolderTreeSnapshotNode,
  parentId: string,
  insertIndex: number,
  createdIds: string[],
  pendingAliases: Array<[string, string]>,
  createBookmarkFn: (
    payload: chrome.bookmarks.CreateDetails
  ) => Promise<chrome.bookmarks.BookmarkTreeNode>
): Promise<number> {
  const createdFolder = await createBookmarkFn({
    parentId,
    title: snapshotNode.title,
    index: insertIndex
  })
  const createdId = normalizeId(createdFolder.id)
  if (createdId) {
    createdIds.push(createdId)
    if (snapshotNode.originalId) {
      pendingAliases.push([snapshotNode.originalId, createdId])
    }
  }

  let recreatedCount = 1
  for (let childIndex = 0; childIndex < snapshotNode.children.length; childIndex += 1) {
    const childSnapshot = snapshotNode.children[childIndex]
    recreatedCount += await recreateEmptyFolderTree(
      childSnapshot,
      createdId,
      childIndex,
      createdIds,
      pendingAliases,
      createBookmarkFn
    )
  }
  return recreatedCount
}

export async function undoFolderStructureClean(
  snapshot: FolderStructureUndoSnapshot | null | undefined,
  deps: FolderStructureCleanExecutionDeps = {}
): Promise<FolderStructureCleanUndoResult> {
  if (!hasUndoableFolderStructureCleanChanges(snapshot) || !snapshot) {
    return {
      restoredOperationCount: 0,
      recreatedFolderCount: 0,
      movedBackChildCount: 0,
      skippedCount: 0,
      failedCount: 0,
      remainingSnapshot: null,
      recreatedFolderIdMap: {}
    }
  }

  return await runWithConfiguredSuppression(
    async () => {
      const resolvedDeps = resolveExecutionDeps(deps)
      const aliasMap = new Map<string, string>()
      const externalAliasMap = new Map<string, string>()
      const rawExternalAliases =
        deps.initialAliasMap !== undefined
          ? deps.initialAliasMap instanceof Map
            ? Array.from(deps.initialAliasMap.entries())
            : Object.entries(deps.initialAliasMap || {})
          : Object.entries(await readRecreatedFolderAliasesFromJournal())
      for (const [origId, mappedId] of rawExternalAliases) {
        const fromId = normalizeId(origId)
        const toId = normalizeId(mappedId)
        if (fromId && toId && fromId !== toId) {
          externalAliasMap.set(fromId, toId)
        }
      }
      const failedRecordsReversed: FolderStructureUndoRecord[] = []

      let restoredOperationCount = 0
      let recreatedFolderCount = 0
      let movedBackChildCount = 0
      let skippedCount = 0
      let failedCount = 0

      for (let recordIndex = snapshot.records.length - 1; recordIndex >= 0; recordIndex -= 1) {
        const record = snapshot.records[recordIndex]

        if (record.kind === 'empty') {
          const liveParentId = resolveAliasedId(record.parentId, aliasMap, externalAliasMap)
          const liveParent = await safeGetBookmarkById(resolvedDeps.getBookmarkById, liveParentId)
          if (!liveParent || !isFolderNode(liveParent)) {
            skippedCount += 1
            continue
          }

          const parentChildren = await safeGetChildren(resolvedDeps.getChildren, liveParentId)
          if (!parentChildren) {
            skippedCount += 1
            continue
          }

          const clampedIndex = Math.max(
            0,
            Math.min(record.originalIndex, parentChildren.length)
          )

          const createdEmptyIds: string[] = []
          const pendingEmptyAliases: Array<[string, string]> = []
          try {
            const createdCount = await recreateEmptyFolderTree(
              record.rootNode,
              liveParentId,
              clampedIndex,
              createdEmptyIds,
              pendingEmptyAliases,
              resolvedDeps.createBookmark
            )
            for (const [originalId, createdId] of pendingEmptyAliases) {
              aliasMap.set(originalId, createdId)
            }
            recreatedFolderCount += createdCount
            restoredOperationCount += 1
          } catch {
            let rollbackFailed = false
            const removedRollbackIds = new Set<string>()
            for (let rollbackIndex = createdEmptyIds.length - 1; rollbackIndex >= 0; rollbackIndex -= 1) {
              const idToRemove = createdEmptyIds[rollbackIndex]
              try {
                await resolvedDeps.removeBookmark(idToRemove)
                removedRollbackIds.add(idToRemove)
              } catch {
                rollbackFailed = true
              }
            }
            failedCount += 1
            if (!rollbackFailed) {
              failedRecordsReversed.push(record)
            } else {
              const survivingAliasByOriginal = new Map<string, string>()
              for (const [originalId, createdId] of pendingEmptyAliases) {
                if (!removedRollbackIds.has(createdId)) {
                  aliasMap.set(originalId, createdId)
                  survivingAliasByOriginal.set(originalId, createdId)
                }
              }
              const pendingSubRecords: EmptyFolderRemoveUndoRecord[] = []
              const collectUncreated = (
                node: EmptyFolderTreeSnapshotNode,
                currentParentId: string,
                currentIndex: number
              ): void => {
                const existingNewId = survivingAliasByOriginal.get(node.originalId)
                if (!existingNewId) {
                  pendingSubRecords.push({
                    kind: 'empty',
                    candidateId: record.candidateId + ':retry:' + node.originalId,
                    parentId: currentParentId,
                    originalIndex: currentIndex,
                    rootNode: node
                  })
                  return
                }
                for (let idx = 0; idx < node.children.length; idx += 1) {
                  collectUncreated(node.children[idx], existingNewId, idx)
                }
              }
              collectUncreated(record.rootNode, liveParentId, clampedIndex)
              for (let idx = pendingSubRecords.length - 1; idx >= 0; idx -= 1) {
                failedRecordsReversed.push(pendingSubRecords[idx])
              }
            }
          }
          continue
        }

        if (record.kind === 'wrapper') {
          const liveOuterParentId = resolveAliasedId(record.outerParentId, aliasMap, externalAliasMap)
          const liveTargetId = resolveAliasedId(record.targetFolderId, aliasMap, externalAliasMap)
          const liveOuterParent = await safeGetBookmarkById(
            resolvedDeps.getBookmarkById,
            liveOuterParentId
          )
          const liveTarget = await safeGetBookmarkById(
            resolvedDeps.getBookmarkById,
            liveTargetId
          )
          const liveSurvivingWrapperId = record.survivingWrapperId
            ? resolveAliasedId(record.survivingWrapperId, aliasMap, externalAliasMap)
            : ''
          const liveSurvivingWrapper = liveSurvivingWrapperId
            ? await safeGetBookmarkById(resolvedDeps.getBookmarkById, liveSurvivingWrapperId)
            : null
          if (
            !liveOuterParent ||
            !isFolderNode(liveOuterParent) ||
            !liveTarget ||
            !isFolderNode(liveTarget) ||
            normalizeId(liveTarget.parentId) !== liveOuterParentId ||
            (liveSurvivingWrapperId ? (!liveSurvivingWrapper || !isFolderNode(liveSurvivingWrapper)) : record.wrapperFolders.length === 0)
          ) {
            skippedCount += 1
            continue
          }

          let insertIndex = 0
          if (!liveSurvivingWrapperId) {
            const outerChildren = await safeGetChildren(resolvedDeps.getChildren, liveOuterParentId)
            if (!outerChildren) {
              skippedCount += 1
              continue
            }
            const targetLiveIndex = outerChildren.findIndex(
              (childNode) => normalizeId(childNode.id) === liveTargetId
            )
            insertIndex =
              targetLiveIndex >= 0
                ? targetLiveIndex
                : Math.max(0, Math.min(record.outerIndex, outerChildren.length))
          }

          const createdWrapperIds: string[] = []
          const pendingWrapperAliases: Array<[string, string]> = []
          try {
            let currentParentId = liveSurvivingWrapperId || liveOuterParentId
            for (
              let wrapperIndex = 0;
              wrapperIndex < record.wrapperFolders.length;
              wrapperIndex += 1
            ) {
              const wrapperMeta = record.wrapperFolders[wrapperIndex]
              const createdWrapper = await resolvedDeps.createBookmark({
                parentId: currentParentId,
                title: wrapperMeta.title,
                index: wrapperIndex === 0 ? insertIndex : 0
              })
              const createdWrapperId = normalizeId(createdWrapper.id)
              createdWrapperIds.push(createdWrapperId)
              if (wrapperMeta.originalId && createdWrapperId) {
                pendingWrapperAliases.push([wrapperMeta.originalId, createdWrapperId])
              }
              currentParentId = createdWrapperId
            }

            await resolvedDeps.moveBookmark(liveTargetId, currentParentId, 0)
            for (const [originalId, createdId] of pendingWrapperAliases) {
              aliasMap.set(originalId, createdId)
            }
            recreatedFolderCount += createdWrapperIds.length
            movedBackChildCount += 1
            restoredOperationCount += 1
          } catch {
            for (
              let cleanupIndex = createdWrapperIds.length - 1;
              cleanupIndex >= 0;
              cleanupIndex -= 1
            ) {
              try {
                await resolvedDeps.removeBookmark(createdWrapperIds[cleanupIndex])
              } catch {
                void 0
              }
            }
            failedCount += 1
            failedRecordsReversed.push(record)
          }
          continue
        }

        if (record.kind === 'duplicate-sibling') {
          const liveParentId = resolveAliasedId(record.parentId, aliasMap, externalAliasMap)
          const liveKeeperId = resolveAliasedId(record.keeperFolderId, aliasMap, externalAliasMap)
          const liveParent = await safeGetBookmarkById(resolvedDeps.getBookmarkById, liveParentId)
          if (!liveParent || !isFolderNode(liveParent)) {
            skippedCount += 1
            continue
          }

          const liveKeeper = await safeGetBookmarkById(resolvedDeps.getBookmarkById, liveKeeperId)
          const failedMergedDuplicatesReversed: DuplicateSiblingMergedFolderUndoEntry[] = []
          let restoredAnyInGroup = false

          for (
            let dupIndex = record.mergedDuplicates.length - 1;
            dupIndex >= 0;
            dupIndex -= 1
          ) {
            const mergedEntry = record.mergedDuplicates[dupIndex]
            if (
              mergedEntry.movedChildren.length > 0 &&
              (!liveKeeper || !isFolderNode(liveKeeper))
            ) {
              skippedCount += 1
              continue
            }

            const parentChildren = await safeGetChildren(resolvedDeps.getChildren, liveParentId)
            if (!parentChildren) {
              skippedCount += 1
              continue
            }

            const clampedFolderIndex = Math.max(
              0,
              Math.min(mergedEntry.originalIndex, parentChildren.length)
            )

            let createdDuplicateId = ''
            let reusedExistingFolder = false
            let liveTargetChildIds: string[] = []
            const candidateExistingId = mergedEntry.recreatedFolderId
              ? resolveAliasedId(mergedEntry.recreatedFolderId, aliasMap, externalAliasMap)
              : ''
            if (candidateExistingId) {
              const liveExisting = await safeGetBookmarkById(resolvedDeps.getBookmarkById, candidateExistingId)
              if (liveExisting && isFolderNode(liveExisting)) {
                createdDuplicateId = candidateExistingId
                reusedExistingFolder = true
                liveTargetChildIds = ((await safeGetChildren(resolvedDeps.getChildren, createdDuplicateId)) || [])
                  .map((child) => normalizeId(child.id))
                  .filter(Boolean)
              }
            }
            const existingChildCount = liveTargetChildIds.length
            if (!reusedExistingFolder) {
              try {
                const createdDuplicate = await resolvedDeps.createBookmark({
                  parentId: liveParentId,
                  title: mergedEntry.title,
                  index: clampedFolderIndex
                })
                createdDuplicateId = normalizeId(createdDuplicate.id)
              } catch {
                failedCount += 1
                failedMergedDuplicatesReversed.push(mergedEntry)
                continue
              }
            }

            const originalOrderEntries =
              mergedEntry.originalChildOrder && mergedEntry.originalChildOrder.length > 0
                ? mergedEntry.originalChildOrder
                : mergedEntry.movedChildren.map((child) => ({
                    nodeId: child.nodeId,
                    originalIndex: child.originalIndex
                  }))
            const originalIndexByLiveId = new Map<string, number>()
            for (const orderEntry of originalOrderEntries) {
              const resolvedOrderId = resolveAliasedId(orderEntry.nodeId, aliasMap, externalAliasMap)
              if (resolvedOrderId) {
                originalIndexByLiveId.set(resolvedOrderId, orderEntry.originalIndex)
              }
            }

            const sortedMovedChildren = mergedEntry.movedChildren
              .slice()
              .sort((leftChild, rightChild) => leftChild.originalIndex - rightChild.originalIndex)

            let restoredChildCount = 0
            const unmovedChildren: DuplicateSiblingMovedChildUndoEntry[] = []
            for (const movedChild of sortedMovedChildren) {
              const liveChildId = resolveAliasedId(movedChild.nodeId, aliasMap, externalAliasMap)
              const liveChildNode = await safeGetBookmarkById(
                resolvedDeps.getBookmarkById,
                liveChildId
              )
              if (
                !liveChildNode ||
                normalizeId(liveChildNode.parentId) !== liveKeeperId
              ) {
                skippedCount += 1
                continue
              }
              let insertIndex = liveTargetChildIds.length
              for (let idx = 0; idx < liveTargetChildIds.length; idx += 1) {
                const existingId = liveTargetChildIds[idx]
                const existingOrigIndex = originalIndexByLiveId.has(existingId)
                  ? originalIndexByLiveId.get(existingId)!
                  : Number.POSITIVE_INFINITY
                if (existingOrigIndex > movedChild.originalIndex) {
                  insertIndex = idx
                  break
                }
              }
              try {
                await resolvedDeps.moveBookmark(
                  liveChildId,
                  createdDuplicateId,
                  insertIndex
                )
                liveTargetChildIds.splice(insertIndex, 0, liveChildId)
                restoredChildCount += 1
                movedBackChildCount += 1
              } catch {
                failedCount += 1
                unmovedChildren.push(movedChild)
              }
            }

            if (unmovedChildren.length === 0) {
              if (mergedEntry.removedFolderId && createdDuplicateId) {
                aliasMap.set(mergedEntry.removedFolderId, createdDuplicateId)
              }
              if (!reusedExistingFolder) {
                recreatedFolderCount += 1
              }
              restoredAnyInGroup = true
            } else if (restoredChildCount === 0 && existingChildCount === 0) {
              if (!reusedExistingFolder) {
                let rollbackRemoved = false
                try {
                  await resolvedDeps.removeBookmark(createdDuplicateId)
                  rollbackRemoved = true
                } catch {
                  rollbackRemoved = false
                }
                failedMergedDuplicatesReversed.push(
                  rollbackRemoved
                    ? { ...mergedEntry, movedChildren: unmovedChildren, originalChildOrder: originalOrderEntries }
                    : { ...mergedEntry, recreatedFolderId: createdDuplicateId, movedChildren: unmovedChildren, originalChildOrder: originalOrderEntries }
                )
              } else {
                failedMergedDuplicatesReversed.push({
                  ...mergedEntry,
                  recreatedFolderId: createdDuplicateId,
                  movedChildren: unmovedChildren,
                  originalChildOrder: originalOrderEntries
                })
              }
            } else {
              if (mergedEntry.removedFolderId && createdDuplicateId) {
                aliasMap.set(mergedEntry.removedFolderId, createdDuplicateId)
              }
              if (!reusedExistingFolder) {
                recreatedFolderCount += 1
              }
              if (restoredChildCount > 0 || !reusedExistingFolder) {
                restoredAnyInGroup = true
              }
              failedMergedDuplicatesReversed.push({
                ...mergedEntry,
                recreatedFolderId: createdDuplicateId,
                movedChildren: unmovedChildren,
                originalChildOrder: originalOrderEntries
              })
            }
          }

          if (restoredAnyInGroup) {
            restoredOperationCount += 1
          }
          if (failedMergedDuplicatesReversed.length > 0) {
            failedRecordsReversed.push({
              ...record,
              mergedDuplicates: failedMergedDuplicatesReversed.reverse()
            })
          }
        }
      }

      const remainingRecords = failedRecordsReversed.reverse()
      return {
        restoredOperationCount,
        recreatedFolderCount,
        movedBackChildCount,
        skippedCount,
        failedCount,
        remainingSnapshot:
          remainingRecords.length > 0
            ? {
                createdAt: snapshot.createdAt,
                records: remainingRecords
              }
            : null,
        recreatedFolderIdMap: Object.fromEntries(aliasMap)
      }
    },
    'folder-structure-clean-undo',
    deps
  )
}
