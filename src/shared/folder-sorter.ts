import { withSuppressedAutoBookmarkMutations } from './auto-mutation-suppression.js'
import { getBookmarkTree, moveBookmark } from './bookmarks-api.js'

export type FolderSortMode =
  | 'title-asc'
  | 'title-desc'
  | 'domain-asc'
  | 'date-desc'
  | 'date-asc'

export interface FolderSortOptions {
  mode: FolderSortMode
  foldersFirst: boolean
  recursive: boolean
}

export interface FolderSortPreviewEntry {
  id: string
  title: string
  url?: string
  domain: string
  isFolder: boolean
  oldIndex: number
  newIndex: number
}

export interface FolderSortFolderPlan {
  folderId: string
  folderTitle: string
  folderPath: string
  totalCount: number
  movedCount: number
  originalOrderIds: string[]
  targetOrderIds: string[]
  previewEntries: FolderSortPreviewEntry[]
}

export interface FolderSortPlan {
  mode: FolderSortMode
  foldersFirst: boolean
  recursive: boolean
  folders: FolderSortFolderPlan[]
  totalFoldersScanned: number
  changedFolderCount: number
  movedItemCount: number
}

export interface FolderSortUndoSnapshot {
  folders: Array<{
    folderId: string
    folderTitle: string
    originalOrderIds: string[]
  }>
}

export interface SortableFolderOption {
  folderId: string
  title: string
  path: string
  depth: number
  directChildCount: number
}

export interface FolderSortExecutionDeps {
  getChildren?: (folderId: string) => Promise<chrome.bookmarks.BookmarkTreeNode[]>
  moveBookmark?: (
    bookmarkId: string,
    parentId: string,
    index?: number
  ) => Promise<chrome.bookmarks.BookmarkTreeNode | void>
  suppressAutoMutations?: boolean
  runWithSuppression?: <Result>(
    operation: () => Promise<Result>,
    reason: string
  ) => Promise<Result>
}

export interface FolderSortApplyResult {
  movedCount: number
  failedCount: number
  changedFolderCount: number
  undoSnapshot: FolderSortUndoSnapshot
}

export interface FolderSortUndoResult {
  restoredCount: number
  failedCount: number
  failedFolders?: FolderSortUndoSnapshot['folders']
}

export const BOOKMARK_ROOT_CONTAINER_ID = '0'
export const ALL_FOLDERS_TARGET_ID = 'all'

export const DEFAULT_FOLDER_SORT_OPTIONS: FolderSortOptions = {
  mode: 'title-asc',
  foldersFirst: true,
  recursive: false
}

const MAX_TREE_DEPTH = 64

const CHINESE_NATURAL_COLLATOR = new Intl.Collator('zh-Hans-CN', {
  numeric: true,
  sensitivity: 'base'
})

interface SortableChildRecord {
  id: string
  title: string
  sortTitle: string
  url?: string
  domain: string
  isFolder: boolean
  dateAdded: number
  oldIndex: number
}

interface LocatedFolderNode {
  node: chrome.bookmarks.BookmarkTreeNode
  title: string
  path: string
  depth: number
}

export function extractNormalizedDomain(url?: string): string {
  if (!url || typeof url !== 'string') {
    return ''
  }
  const trimmedUrl = url.trim()
  if (!trimmedUrl) {
    return ''
  }
  try {
    const parsedUrl = new URL(trimmedUrl)
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return ''
    }
    const hostname = parsedUrl.hostname.toLowerCase()
    return hostname.startsWith('www.') ? hostname.slice(4) : hostname
  } catch {
    return ''
  }
}

function isFolderNode(node: chrome.bookmarks.BookmarkTreeNode | null | undefined): boolean {
  return Boolean(node) && !node?.url
}

function isUnmodifiableNode(node: chrome.bookmarks.BookmarkTreeNode | null | undefined): boolean {
  return Boolean(node && typeof node === 'object' && node.unmodifiable)
}

function getDisplayFolderTitle(node: chrome.bookmarks.BookmarkTreeNode): string {
  const trimmedTitle = typeof node.title === 'string' ? node.title.trim() : ''
  return trimmedTitle || '未命名文件夹'
}

function getDisplayEntryTitle(node: chrome.bookmarks.BookmarkTreeNode, isFolder: boolean): string {
  const trimmedTitle = typeof node.title === 'string' ? node.title.trim() : ''
  if (trimmedTitle) {
    return trimmedTitle
  }
  if (isFolder) {
    return '未命名文件夹'
  }
  return node.url || '未命名书签'
}

function normalizeSortOptions(options?: Partial<FolderSortOptions>): FolderSortOptions {
  return {
    mode: options?.mode ?? DEFAULT_FOLDER_SORT_OPTIONS.mode,
    foldersFirst: options?.foldersFirst ?? DEFAULT_FOLDER_SORT_OPTIONS.foldersFirst,
    recursive: options?.recursive ?? DEFAULT_FOLDER_SORT_OPTIONS.recursive
  }
}

function getTopLevelRootFolders(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[]
): chrome.bookmarks.BookmarkTreeNode[] {
  const topLevelFolders: chrome.bookmarks.BookmarkTreeNode[] = []
  const seenIds = new Set<string>()

  for (const rootCandidate of tree) {
    if (!rootCandidate) {
      continue
    }
    const candidateId = String(rootCandidate.id)
    if (candidateId === BOOKMARK_ROOT_CONTAINER_ID) {
      for (const childNode of rootCandidate.children || []) {
        if (!isFolderNode(childNode)) {
          continue
        }
        const childId = String(childNode.id)
        if (childId === BOOKMARK_ROOT_CONTAINER_ID || seenIds.has(childId)) {
          continue
        }
        seenIds.add(childId)
        topLevelFolders.push(childNode)
      }
      continue
    }

    if (!isFolderNode(rootCandidate) || seenIds.has(candidateId)) {
      continue
    }
    seenIds.add(candidateId)
    topLevelFolders.push(rootCandidate)
  }

  return topLevelFolders
}

function compareNaturalText(leftText: string, rightText: string): number {
  return CHINESE_NATURAL_COLLATOR.compare(leftText, rightText)
}

function compareSortableChildren(
  leftRecord: SortableChildRecord,
  rightRecord: SortableChildRecord,
  options: FolderSortOptions
): number {
  if (options.foldersFirst && leftRecord.isFolder !== rightRecord.isFolder) {
    return leftRecord.isFolder ? -1 : 1
  }

  if (options.mode === 'title-asc') {
    const titleDiff = compareNaturalText(leftRecord.sortTitle, rightRecord.sortTitle)
    if (titleDiff !== 0) {
      return titleDiff
    }
    return leftRecord.oldIndex - rightRecord.oldIndex
  }

  if (options.mode === 'title-desc') {
    const titleDiff = compareNaturalText(rightRecord.sortTitle, leftRecord.sortTitle)
    if (titleDiff !== 0) {
      return titleDiff
    }
    return leftRecord.oldIndex - rightRecord.oldIndex
  }

  if (options.mode === 'domain-asc') {
    const leftHasDomain = !leftRecord.isFolder && Boolean(leftRecord.domain)
    const rightHasDomain = !rightRecord.isFolder && Boolean(rightRecord.domain)
    if (leftHasDomain !== rightHasDomain) {
      return leftHasDomain ? -1 : 1
    }
    const leftDomainKey = leftRecord.isFolder
      ? leftRecord.sortTitle
      : (leftRecord.domain || leftRecord.sortTitle)
    const rightDomainKey = rightRecord.isFolder
      ? rightRecord.sortTitle
      : (rightRecord.domain || rightRecord.sortTitle)
    const domainDiff = compareNaturalText(leftDomainKey, rightDomainKey)
    if (domainDiff !== 0) {
      return domainDiff
    }
    const titleDiff = compareNaturalText(leftRecord.sortTitle, rightRecord.sortTitle)
    if (titleDiff !== 0) {
      return titleDiff
    }
    return leftRecord.oldIndex - rightRecord.oldIndex
  }

  if (options.mode === 'date-desc') {
    if (leftRecord.dateAdded !== rightRecord.dateAdded) {
      return rightRecord.dateAdded - leftRecord.dateAdded
    }
    const titleDiff = compareNaturalText(leftRecord.sortTitle, rightRecord.sortTitle)
    if (titleDiff !== 0) {
      return titleDiff
    }
    return leftRecord.oldIndex - rightRecord.oldIndex
  }

  if (leftRecord.dateAdded !== rightRecord.dateAdded) {
    return leftRecord.dateAdded - rightRecord.dateAdded
  }
  const titleDiff = compareNaturalText(leftRecord.sortTitle, rightRecord.sortTitle)
  if (titleDiff !== 0) {
    return titleDiff
  }
  return leftRecord.oldIndex - rightRecord.oldIndex
}

function buildSingleFolderPlan(
  locatedFolder: LocatedFolderNode,
  options: FolderSortOptions
): FolderSortFolderPlan | null {
  if (isUnmodifiableNode(locatedFolder.node)) {
    return null
  }
  const directChildren = Array.isArray(locatedFolder.node.children)
    ? locatedFolder.node.children
    : []
  if (directChildren.length <= 1 || directChildren.some((childNode) => isUnmodifiableNode(childNode))) {
    return null
  }

  const records: SortableChildRecord[] = directChildren.map((childNode, childIndex) => {
    const isFolder = isFolderNode(childNode)
    const rawTitle = typeof childNode.title === 'string' ? childNode.title.trim() : ''
    const displayTitle = getDisplayEntryTitle(childNode, isFolder)
    const dateAdded =
      typeof childNode.dateAdded === 'number' && Number.isFinite(childNode.dateAdded)
        ? childNode.dateAdded
        : 0
    return {
      id: String(childNode.id),
      title: displayTitle,
      sortTitle: rawTitle || displayTitle,
      ...(isFolder ? {} : { url: childNode.url }),
      domain: isFolder ? '' : extractNormalizedDomain(childNode.url),
      isFolder,
      dateAdded,
      oldIndex: childIndex
    }
  })

  const originalOrderIds = records.map((record) => record.id)
  const sortedRecords = records
    .slice()
    .sort((leftRecord, rightRecord) =>
      compareSortableChildren(leftRecord, rightRecord, options)
    )
  const targetOrderIds = sortedRecords.map((record) => record.id)

  let movedCount = 0
  const previewEntries: FolderSortPreviewEntry[] = sortedRecords.map((record, nextIndex) => {
    if (record.oldIndex !== nextIndex) {
      movedCount += 1
    }
    return {
      id: record.id,
      title: record.title,
      ...(record.url !== undefined ? { url: record.url } : {}),
      domain: record.domain,
      isFolder: record.isFolder,
      oldIndex: record.oldIndex,
      newIndex: nextIndex
    }
  })

  if (movedCount === 0) {
    return null
  }

  return {
    folderId: String(locatedFolder.node.id),
    folderTitle: locatedFolder.title,
    folderPath: locatedFolder.path,
    totalCount: records.length,
    movedCount,
    originalOrderIds,
    targetOrderIds,
    previewEntries
  }
}

function findFolderNodeById(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[],
  targetFolderId: string
): LocatedFolderNode | null {
  const normalizedTargetId = String(targetFolderId || '').trim()
  if (!normalizedTargetId || normalizedTargetId === BOOKMARK_ROOT_CONTAINER_ID) {
    return null
  }

  const topLevelFolders = getTopLevelRootFolders(tree)
  const visitedIds = new Set<string>()

  const visit = (
    folderNode: chrome.bookmarks.BookmarkTreeNode,
    parentPath: string,
    depth: number
  ): LocatedFolderNode | null => {
    if (depth > MAX_TREE_DEPTH || !isFolderNode(folderNode)) {
      return null
    }
    const folderId = String(folderNode.id)
    if (folderId === BOOKMARK_ROOT_CONTAINER_ID || visitedIds.has(folderId)) {
      return null
    }
    visitedIds.add(folderId)

    const title = getDisplayFolderTitle(folderNode)
    const currentPath = parentPath ? `${parentPath} / ${title}` : title
    if (folderId === normalizedTargetId) {
      return {
        node: folderNode,
        title,
        path: currentPath,
        depth
      }
    }

    for (const childNode of folderNode.children || []) {
      if (!isFolderNode(childNode)) {
        continue
      }
      const found = visit(childNode, currentPath, depth + 1)
      if (found) {
        return found
      }
    }

    return null
  }

  for (const rootFolder of topLevelFolders) {
    const match = visit(rootFolder, '', 0)
    if (match) {
      return match
    }
  }

  return null
}

export function listSortableFolders(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[]
): SortableFolderOption[] {
  const results: SortableFolderOption[] = []
  const visitedIds = new Set<string>()
  const topLevelFolders = getTopLevelRootFolders(tree)

  const visit = (
    folderNode: chrome.bookmarks.BookmarkTreeNode,
    parentPath: string,
    depth: number
  ) => {
    if (depth > MAX_TREE_DEPTH || !isFolderNode(folderNode) || isUnmodifiableNode(folderNode)) {
      return
    }
    const folderId = String(folderNode.id)
    if (folderId === BOOKMARK_ROOT_CONTAINER_ID || visitedIds.has(folderId)) {
      return
    }
    visitedIds.add(folderId)

    const title = getDisplayFolderTitle(folderNode)
    const currentPath = parentPath ? `${parentPath} / ${title}` : title
    const directChildren = Array.isArray(folderNode.children) ? folderNode.children : []

    results.push({
      folderId,
      title,
      path: currentPath,
      depth,
      directChildCount: directChildren.length
    })

    for (const childNode of directChildren) {
      if (!isFolderNode(childNode)) {
        continue
      }
      visit(childNode, currentPath, depth + 1)
    }
  }

  for (const rootFolder of topLevelFolders) {
    visit(rootFolder, '', 0)
  }

  return results
}

export function planFolderSort(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[],
  targetFolderId: string,
  options?: Partial<FolderSortOptions>
): FolderSortPlan {
  const resolvedOptions = normalizeSortOptions(options)
  const normalizedTargetId = String(targetFolderId || '').trim()

  const emptyPlan: FolderSortPlan = {
    mode: resolvedOptions.mode,
    foldersFirst: resolvedOptions.foldersFirst,
    recursive: resolvedOptions.recursive,
    folders: [],
    totalFoldersScanned: 0,
    changedFolderCount: 0,
    movedItemCount: 0
  }

  if (!normalizedTargetId || normalizedTargetId === BOOKMARK_ROOT_CONTAINER_ID) {
    return emptyPlan
  }

  const startNodes: LocatedFolderNode[] = []
  if (normalizedTargetId === ALL_FOLDERS_TARGET_ID) {
    for (const rootFolder of getTopLevelRootFolders(tree)) {
      const title = getDisplayFolderTitle(rootFolder)
      startNodes.push({
        node: rootFolder,
        title,
        path: title,
        depth: 0
      })
    }
  } else {
    const locatedFolder = findFolderNodeById(tree, normalizedTargetId)
    if (locatedFolder) {
      startNodes.push(locatedFolder)
    }
  }

  if (startNodes.length === 0) {
    return emptyPlan
  }

  const folderPlans: FolderSortFolderPlan[] = []
  const visitedIds = new Set<string>()
  let totalFoldersScanned = 0
  let movedItemCount = 0

  const scanFolder = (locatedFolder: LocatedFolderNode) => {
    if (
      locatedFolder.depth > MAX_TREE_DEPTH ||
      !isFolderNode(locatedFolder.node) ||
      isUnmodifiableNode(locatedFolder.node)
    ) {
      return
    }
    const folderId = String(locatedFolder.node.id)
    if (folderId === BOOKMARK_ROOT_CONTAINER_ID || visitedIds.has(folderId)) {
      return
    }
    visitedIds.add(folderId)
    totalFoldersScanned += 1

    const folderPlan = buildSingleFolderPlan(locatedFolder, resolvedOptions)
    if (folderPlan) {
      folderPlans.push(folderPlan)
      movedItemCount += folderPlan.movedCount
    }

    if (!resolvedOptions.recursive) {
      return
    }

    for (const childNode of locatedFolder.node.children || []) {
      if (!isFolderNode(childNode)) {
        continue
      }
      const childTitle = getDisplayFolderTitle(childNode)
      scanFolder({
        node: childNode,
        title: childTitle,
        path: `${locatedFolder.path} / ${childTitle}`,
        depth: locatedFolder.depth + 1
      })
    }
  }

  for (const startNode of startNodes) {
    scanFolder(startNode)
  }

  return {
    mode: resolvedOptions.mode,
    foldersFirst: resolvedOptions.foldersFirst,
    recursive: resolvedOptions.recursive,
    folders: folderPlans,
    totalFoldersScanned,
    changedFolderCount: folderPlans.length,
    movedItemCount
  }
}

async function getDefaultFolderChildren(
  folderId: string
): Promise<chrome.bookmarks.BookmarkTreeNode[]> {
  const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome
  const bookmarksApi = chromeApi?.bookmarks
  if (bookmarksApi && typeof bookmarksApi.getChildren === 'function') {
    return await new Promise<chrome.bookmarks.BookmarkTreeNode[]>((resolve, reject) => {
      bookmarksApi.getChildren(folderId, (children) => {
        const runtimeError = chromeApi?.runtime?.lastError
        if (runtimeError) {
          reject(new Error(runtimeError.message))
          return
        }
        resolve(Array.isArray(children) ? children : [])
      })
    })
  }

  const tree = await getBookmarkTree()
  const stack: chrome.bookmarks.BookmarkTreeNode[] = [...tree]
  const visitedIds = new Set<string>()
  while (stack.length > 0) {
    const currentNode = stack.pop()
    if (!currentNode) {
      continue
    }
    const currentId = String(currentNode.id)
    if (visitedIds.has(currentId)) {
      continue
    }
    visitedIds.add(currentId)
    if (currentId === folderId) {
      return Array.isArray(currentNode.children) ? currentNode.children : []
    }
    if (Array.isArray(currentNode.children) && currentNode.children.length > 0) {
      stack.push(...currentNode.children)
    }
  }
  throw new Error(`找不到目标文件夹：${folderId}`)
}

function buildEffectiveDesiredOrder(
  liveOrderIds: readonly string[],
  preferredOrderIds: readonly string[]
): string[] {
  const liveIdSet = new Set(liveOrderIds)
  const seenPreferredIds = new Set<string>()
  const effectiveOrder: string[] = []

  for (const preferredId of preferredOrderIds) {
    if (!liveIdSet.has(preferredId) || seenPreferredIds.has(preferredId)) {
      continue
    }
    seenPreferredIds.add(preferredId)
    effectiveOrder.push(preferredId)
  }

  for (const liveId of liveOrderIds) {
    if (!seenPreferredIds.has(liveId)) {
      effectiveOrder.push(liveId)
    }
  }

  return effectiveOrder
}

function areOrdersEqual(leftIds: readonly string[], rightIds: readonly string[]): boolean {
  if (leftIds.length !== rightIds.length) {
    return false
  }
  for (let index = 0; index < leftIds.length; index += 1) {
    if (leftIds[index] !== rightIds[index]) {
      return false
    }
  }
  return true
}

async function executeWithOptionalSuppression<Result>(
  operation: () => Promise<Result>,
  reason: string,
  deps?: FolderSortExecutionDeps
): Promise<Result> {
  if (deps?.suppressAutoMutations === false) {
    return await operation()
  }
  if (deps?.runWithSuppression) {
    return await deps.runWithSuppression(operation, reason)
  }
  return await withSuppressedAutoBookmarkMutations(operation, { reason })
}

async function reorderFolderChildrenSequentially(
  folderId: string,
  liveOrderIds: readonly string[],
  desiredOrderIds: readonly string[],
  moveBookmarkFn: NonNullable<FolderSortExecutionDeps['moveBookmark']>
): Promise<{ movedCount: number; failedCount: number }> {
  const workingOrder = liveOrderIds.slice()
  let movedCount = 0
  let failedCount = 0
  let placedCount = 0

  for (let targetIndex = 0; targetIndex < desiredOrderIds.length; targetIndex += 1) {
    const targetItemId = desiredOrderIds[targetIndex]
    const currentIndex = workingOrder.indexOf(targetItemId)
    if (currentIndex < 0) {
      continue
    }
    if (currentIndex === placedCount) {
      placedCount += 1
      continue
    }
    try {
      await moveBookmarkFn(targetItemId, folderId, placedCount)
      const [movedItemId] = workingOrder.splice(currentIndex, 1)
      workingOrder.splice(placedCount, 0, movedItemId)
      movedCount += 1
      placedCount += 1
    } catch {
      failedCount += 1
    }
  }

  return { movedCount, failedCount }
}

export async function applyFolderSortPlan(
  plan: FolderSortPlan,
  deps: FolderSortExecutionDeps = {}
): Promise<FolderSortApplyResult> {
  const getChildrenFn = deps.getChildren ?? getDefaultFolderChildren
  const moveBookmarkFn = deps.moveBookmark ?? moveBookmark

  if (!plan || plan.folders.length === 0) {
    return {
      movedCount: 0,
      failedCount: 0,
      changedFolderCount: 0,
      undoSnapshot: { folders: [] }
    }
  }

  return await executeWithOptionalSuppression(
    async () => {
      let totalMovedCount = 0
      let totalFailedCount = 0
      let changedFolderCount = 0
      const undoFolders: FolderSortUndoSnapshot['folders'] = []

      for (const folderPlan of plan.folders) {
        if (
          !folderPlan.folderId ||
          folderPlan.folderId === BOOKMARK_ROOT_CONTAINER_ID ||
          folderPlan.targetOrderIds.length <= 1
        ) {
          continue
        }

        let liveChildren: chrome.bookmarks.BookmarkTreeNode[]
        try {
          liveChildren = await getChildrenFn(folderPlan.folderId)
        } catch {
          totalFailedCount += 1
          continue
        }

        const liveOrderIds = liveChildren.map((childNode) => String(childNode.id))
        if (liveOrderIds.length <= 1) {
          continue
        }

        const desiredOrderIds = buildEffectiveDesiredOrder(
          liveOrderIds,
          folderPlan.targetOrderIds
        )
        if (areOrdersEqual(liveOrderIds, desiredOrderIds)) {
          continue
        }

        const folderResult = await reorderFolderChildrenSequentially(
          folderPlan.folderId,
          liveOrderIds,
          desiredOrderIds,
          moveBookmarkFn
        )

        totalMovedCount += folderResult.movedCount
        totalFailedCount += folderResult.failedCount
        if (folderResult.movedCount > 0) {
          changedFolderCount += 1
          undoFolders.push({
            folderId: folderPlan.folderId,
            folderTitle: folderPlan.folderTitle,
            originalOrderIds: liveOrderIds
          })
        }
      }

      return {
        movedCount: totalMovedCount,
        failedCount: totalFailedCount,
        changedFolderCount,
        undoSnapshot: {
          folders: undoFolders
        }
      }
    },
    'folder-sort-apply',
    deps
  )
}

export async function undoFolderSort(
  undoSnapshot: FolderSortUndoSnapshot,
  deps: FolderSortExecutionDeps = {}
): Promise<FolderSortUndoResult> {
  const getChildrenFn = deps.getChildren ?? getDefaultFolderChildren
  const moveBookmarkFn = deps.moveBookmark ?? moveBookmark

  if (!undoSnapshot || !Array.isArray(undoSnapshot.folders) || undoSnapshot.folders.length === 0) {
    return {
      restoredCount: 0,
      failedCount: 0
    }
  }

  return await executeWithOptionalSuppression(
    async () => {
      let restoredCount = 0
      let failedCount = 0
      const failedFolders: FolderSortUndoSnapshot['folders'] = []

      for (const folderRecord of undoSnapshot.folders) {
        if (
          !folderRecord.folderId ||
          folderRecord.folderId === BOOKMARK_ROOT_CONTAINER_ID ||
          folderRecord.originalOrderIds.length <= 1
        ) {
          continue
        }

        let liveChildren: chrome.bookmarks.BookmarkTreeNode[]
        try {
          liveChildren = await getChildrenFn(folderRecord.folderId)
        } catch {
          failedCount += 1
          failedFolders.push(folderRecord)
          continue
        }

        const liveOrderIds = liveChildren.map((childNode) => String(childNode.id))
        if (liveOrderIds.length <= 1) {
          continue
        }

        const desiredOrderIds = buildEffectiveDesiredOrder(
          liveOrderIds,
          folderRecord.originalOrderIds
        )
        if (areOrdersEqual(liveOrderIds, desiredOrderIds)) {
          continue
        }

        const folderResult = await reorderFolderChildrenSequentially(
          folderRecord.folderId,
          liveOrderIds,
          desiredOrderIds,
          moveBookmarkFn
        )
        restoredCount += folderResult.movedCount
        failedCount += folderResult.failedCount
        if (folderResult.failedCount > 0) {
          failedFolders.push(folderRecord)
        }
      }

      return {
        restoredCount,
        failedCount,
        ...(failedFolders.length > 0 ? { failedFolders } : {})
      }
    },
    'folder-sort-undo',
    deps
  )
}
