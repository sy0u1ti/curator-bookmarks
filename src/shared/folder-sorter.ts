import { withSuppressedAutoBookmarkMutations } from './auto-mutation-suppression.js'
import { getBookmarkById, getFreshBookmarkTree, moveBookmark, type BookmarkMoveDelivery } from './bookmarks-api.js'
import { startFolderSortStep, type FolderSortStepEvidence } from './folder-sort-evidence.js'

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
    expectedOrderIds: string[]
    retryTargetOrderIds?: string[]
    unconfirmedOrderIds?: string[]
    evidence?: FolderSortStepEvidence
    protectedReason?: 'preserved' | 'unattributed'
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
  signal?: AbortSignal
  onApplyFolderStart?: (folderId: string) => void
  getChildren?: (folderId: string) => Promise<chrome.bookmarks.BookmarkTreeNode[]>
  moveBookmark?: (
    bookmarkId: string,
    parentId: string,
    index?: number,
    onDelivery?: (delivery: BookmarkMoveDelivery) => void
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
  preservedFolderCount: number
  unattributedFolderCount: number
  undoSnapshot: FolderSortUndoSnapshot
}

export interface FolderSortUndoResult {
  restoredCount: number
  restoredFolderCount: number
  preservedFolderCount: number
  unattributedFolderCount: number
  failedCount: number
  failedFolders: FolderSortUndoSnapshot['folders']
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
        if (!Array.isArray(children)) { reject(new Error('未能读取目录子项。')); return }
        resolve(children)
      })
    })
  }

  const tree = await getFreshBookmarkTree()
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

export function releaseFolderSortUndoSnapshot(snapshot?: FolderSortUndoSnapshot | null, keep?: FolderSortUndoSnapshot | null) {
  const retained = new Set(keep?.folders.map(record => record.evidence))
  for (const record of snapshot?.folders ?? []) {
    if (record.evidence && !retained.has(record.evidence)) record.evidence.release()
  }
}

export function reconcileFolderSortUndoSnapshot(previous: FolderSortUndoSnapshot | null, entered: ReadonlySet<string>,
  issued: FolderSortUndoSnapshot | null): FolderSortUndoSnapshot | null {
  if (!entered.size) return previous
  const byId = new Map<string, FolderSortUndoSnapshot['folders'][number]>()
  for (const record of previous?.folders ?? []) {
    if (!entered.has(record.folderId) && !record.protectedReason) byId.set(record.folderId, record)
  }
  for (const record of issued?.folders ?? []) {
    if (entered.has(record.folderId) && !record.protectedReason) byId.set(record.folderId, record)
  }
  return byId.size ? { folders: [...byId.values()] } : null
}

function observeFolderOrders(folders: readonly { folderId: string }[], deps: FolderSortExecutionDeps, provisional: Set<FolderSortStepEvidence>) {
  const versions = new Map(folders.map(folder => [folder.folderId, 0]))
  const versionsAtRead = new WeakMap<string[], number>()
  const getChildren = deps.getChildren ?? getDefaultFolderChildren
  const api = !deps.getChildren && typeof chrome !== 'undefined' ? chrome.bookmarks : undefined
  let active: FolderSortStepEvidence | undefined
  function touch(folderId?: string) {
    if (folderId && versions.has(folderId)) versions.set(folderId, versions.get(folderId)! + 1)
  }
  const created = (id: string, node: chrome.bookmarks.BookmarkTreeNode) => { touch(node.parentId); active?.created(id, node) }
  const removed = (id: string, info: { parentId: string }) => { touch(id); touch(info.parentId); active?.removed(id, info) }
  const moved = (id: string, info: Parameters<FolderSortStepEvidence['moved']>[1]) => {
    touch(info.oldParentId); touch(info.parentId); active?.moved(id, info)
  }
  const reordered = (id: string, info: { childIds: string[] }) => { touch(id); active?.reordered(id, info) }
  api?.onCreated?.addListener(created)
  api?.onRemoved?.addListener(removed)
  api?.onMoved?.addListener(moved)
  api?.onChildrenReordered?.addListener(reordered)
  function close() {
    api?.onCreated?.removeListener(created)
    api?.onRemoved?.removeListener(removed)
    api?.onMoved?.removeListener(moved)
    api?.onChildrenReordered?.removeListener(reordered)
    deps.signal?.removeEventListener('abort', close)
    active?.release()
    active = undefined
  }
  deps.signal?.addEventListener('abort', close, { once: true })
  return {
    observesReorders: typeof api?.onMoved?.addListener === 'function' && typeof api?.onChildrenReordered?.addListener === 'function',
    async read(folderId: string) {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (deps.signal?.aborted) throw new Error('排序面板已关闭。')
        const version = versions.get(folderId)!
        const children = await getChildren(folderId)
        if (deps.signal?.aborted) throw new Error('排序面板已关闭。')
        if (versions.get(folderId) !== version) continue
        if (!Array.isArray(children) || children.some(child => !child?.id || (child.parentId !== undefined && child.parentId !== folderId))) {
          throw new Error('未能核实目录子项。')
        }
        const ids = children.map(child => child.id)
        if (new Set(ids).size !== ids.length) throw new Error('目录包含重复的子项编号。')
        versionsAtRead.set(ids, version)
        return ids
      }
      throw new Error('目录仍在变化，请重试。')
    },
    isCurrent: (folderId: string, ids: string[]) => !deps.signal?.aborted && versionsAtRead.get(ids) === versions.get(folderId),
    async stillInSlot(id: string, folderId: string, index: number) {
      if (typeof api?.get !== 'function') return true
      const node = await getBookmarkById(id)
      return node?.parentId === folderId && node.index === index
    },
    start(...args: Parameters<typeof startFolderSortStep>) { active = startFolderSortStep(...args); return active },
    keep(step: FolderSortStepEvidence) {
      if (active !== step || deps.signal?.aborted) { step.release(); return step }
      active = undefined
      step.retain(api)
      provisional.add(step)
      return step
    },
    end() { active?.release(); active = undefined },
    close
  }
}

async function executeWithOptionalSuppression<Result>(
  operation: (reader: ReturnType<typeof observeFolderOrders>) => Promise<Result>,
  reason: string,
  deps: FolderSortExecutionDeps,
  folders: readonly { folderId: string }[]
): Promise<Result> {
  const provisional = new Set<FolderSortStepEvidence>()
  const discard = () => { for (const step of provisional) step.release(); provisional.clear() }
  const run = async () => {
    if (deps.signal?.aborted) throw new Error('排序面板已关闭。')
    const reader = observeFolderOrders(folders, deps, provisional)
    try { return await operation(reader) } finally { reader.close() }
  }
  deps.signal?.addEventListener('abort', discard, { once: true })
  try {
    if (deps.suppressAutoMutations === false) return await run()
    if (deps.runWithSuppression) return await deps.runWithSuppression(run, reason)
    return await withSuppressedAutoBookmarkMutations(run, { reason })
  } catch (error) { discard(); throw error } finally {
    deps.signal?.removeEventListener('abort', discard)
    provisional.clear()
  }
}

async function reorderFolderChildrenSequentially(
  folderId: string,
  liveOrderIds: readonly string[],
  desiredOrderIds: readonly string[],
  moveBookmarkFn: NonNullable<FolderSortExecutionDeps['moveBookmark']>,
  reader: ReturnType<typeof observeFolderOrders>,
  originalIds?: ReadonlySet<string>,
  inherited?: FolderSortStepEvidence
) {
  let workingOrder = liveOrderIds.slice()
  let movedCount = 0
  let failedCount = 0
  let previousId: string | null = null
  let observedOrder: string[] | undefined
  let unconfirmedOrderIds: string[] | undefined
  let evidence: FolderSortStepEvidence | undefined
  let stopped: 'preserved' | 'unattributed' | undefined
  let issued = false
  const owners = originalIds ?? new Set(liveOrderIds)
  const inheritedRevision = inherited?.revision

  for (const id of desiredOrderIds) {
    if (originalIds && !originalIds.has(id)) { previousId = id; continue }
    const from = workingOrder.indexOf(id)
    if (from < 0) continue
    const before = previousId === null ? 0 : workingOrder.indexOf(previousId) + 1
    const index = before > from ? before - 1 : before
    if (from === index) { previousId = id; continue }
    try {
      let ready = false
      for (let check = 0; check < 3; check++) {
        const live = await reader.read(folderId)
        if (!areOrdersEqual(live, workingOrder)) { observedOrder = live; break }
        const located = await reader.stillInSlot(id, folderId, from)
        if (!reader.isCurrent(folderId, live)) continue
        if (located) ready = true
        else {
          const latest = await reader.read(folderId)
          if (!areOrdersEqual(latest, workingOrder)) observedOrder = latest
        }
        break
      }
      if (!ready) { if (!observedOrder) failedCount++; break }
      const predicted = workingOrder.slice()
      predicted.splice(from, 1)
      predicted.splice(index, 0, id)
      if (inherited && inherited.revision !== inheritedRevision) { observedOrder = await reader.read(folderId); break }
      const step = reader.start(folderId, id, from, index, owners, workingOrder, predicted)
      inherited?.release()
      inherited = undefined
      issued = true
      try {
        const node = await moveBookmarkFn(id, folderId, before, step.deliver)
        step.deliver({ kind: 'returned', node })
      } catch { step.deliver({ kind: 'unknown' }) }
      let actual: string[] | undefined
      let readFailed = false
      try { actual = await reader.read(folderId) } catch {
        readFailed = true
        try { actual = await reader.read(folderId) } catch { actual = undefined }
      }
      if (actual && !reader.isCurrent(folderId, actual)) actual = undefined
      const proof = step.seal(actual && areOrdersEqual(actual, predicted) ? 'after'
        : actual && areOrdersEqual(actual, workingOrder) ? 'before' : 'unknown', reader.observesReorders)
      const acknowledged = step.delivery === 'acknowledged'
      const rejected = step.delivery === 'rejected'
      if (acknowledged) { workingOrder = predicted; movedCount++; previousId = id }

      if (acknowledged || rejected) {
        if (rejected || readFailed || !actual) failedCount++
        if (actual) {
          const present = new Set(actual)
          const expected = workingOrder.filter(key => owners.has(key) && present.has(key))
          if (step.originalTouched(actual) || !areOrdersEqual(actual.filter(key => owners.has(key)), expected)) stopped = 'preserved'
          else if (step.outcome === 'unknown') stopped = 'unattributed'
        }
        if (stopped || rejected || readFailed || !actual) {
          if (!stopped && (originalIds || movedCount > 0)) evidence = reader.keep(step)
          break
        }
        if (!areOrdersEqual(actual, workingOrder)) { observedOrder = actual; break }
        continue
      }

      if (actual && proof === 'unknown') {
        stopped = 'unattributed'
        break
      }
      if (!actual || readFailed) {
        unconfirmedOrderIds = predicted
        evidence = reader.keep(step)
        failedCount++
        break
      }
      if (proof === 'after') {
        workingOrder = predicted
        movedCount++
        previousId = id
      } else {
        failedCount++
        if (originalIds) { evidence = reader.keep(step); break }
      }
    } catch { failedCount++; break } finally { reader.end() }
  }
  if (!failedCount && !observedOrder && !stopped) {
    try {
      let final = await reader.read(folderId)
      if (!reader.isCurrent(folderId, final)) final = await reader.read(folderId)
      if (!reader.isCurrent(folderId, final) || !areOrdersEqual(workingOrder, final)) observedOrder = final
      else if (!areOrdersEqual(workingOrder, desiredOrderIds)) failedCount++
    } catch { failedCount++ }
  }
  return { issued, movedCount, failedCount, order: workingOrder, observedOrder, unconfirmedOrderIds, evidence, stopped }
}

export async function applyFolderSortPlan(
  plan: FolderSortPlan,
  deps: FolderSortExecutionDeps = {}
): Promise<FolderSortApplyResult> {
  const moveBookmarkFn: NonNullable<FolderSortExecutionDeps['moveBookmark']> = deps.moveBookmark ??
    ((id, _folderId, index, deliver) => moveBookmark(id, undefined, index, deliver))

  if (!plan || plan.folders.length === 0) {
    return {
      movedCount: 0,
      failedCount: 0,
      changedFolderCount: 0,
      preservedFolderCount: 0,
      unattributedFolderCount: 0,
      undoSnapshot: { folders: [] }
    }
  }

  return await executeWithOptionalSuppression(
    async reader => {
      let totalMovedCount = 0
      let totalFailedCount = 0
      let changedFolderCount = 0
      let preservedFolderCount = 0
      let unattributedFolderCount = 0
      const undoFolders: FolderSortUndoSnapshot['folders'] = []

      for (const folderPlan of plan.folders) {
        if (deps.signal?.aborted) break
        if (
          !folderPlan.folderId ||
          folderPlan.folderId === BOOKMARK_ROOT_CONTAINER_ID ||
          folderPlan.targetOrderIds.length <= 1
        ) {
          continue
        }

        deps.onApplyFolderStart?.(folderPlan.folderId)
        let liveOrderIds: string[]
        try {
          liveOrderIds = await reader.read(folderPlan.folderId)
        } catch {
          totalFailedCount += 1
          continue
        }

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
          moveBookmarkFn,
          reader
        )

        totalMovedCount += folderResult.movedCount
        totalFailedCount += folderResult.failedCount || Number(Boolean(folderResult.observedOrder))
        if (folderResult.stopped === 'preserved') preservedFolderCount++
        if (folderResult.stopped === 'unattributed') unattributedFolderCount++
        if (folderResult.movedCount > 0) changedFolderCount += 1
        if (folderResult.movedCount > 0 || folderResult.unconfirmedOrderIds) {
          undoFolders.push({
            folderId: folderPlan.folderId,
            folderTitle: folderPlan.folderTitle,
            originalOrderIds: liveOrderIds,
            expectedOrderIds: folderResult.order,
            ...(folderResult.stopped && { protectedReason: folderResult.stopped }),
            ...(folderResult.evidence && { evidence: folderResult.evidence }),
            ...(folderResult.unconfirmedOrderIds && { unconfirmedOrderIds: folderResult.unconfirmedOrderIds })
          })
        }
      }

      return {
        movedCount: totalMovedCount,
        failedCount: totalFailedCount,
        changedFolderCount,
        preservedFolderCount,
        unattributedFolderCount,
        undoSnapshot: {
          folders: undoFolders
        }
      }
    },
    'folder-sort-apply',
    deps,
    plan.folders
  )
}

function orderWithinSavedSlots(live: readonly string[], preferred: readonly string[]): string[] {
  const liveIds = new Set(live)
  const surviving = preferred.filter(id => liveIds.has(id))
  const owned = new Set(surviving)
  let next = 0
  return live.map(id => owned.has(id) ? surviving[next++] : id)
}

function getUndoTarget(live: string[], record: FolderSortUndoSnapshot['folders'][number], originals: Set<string>) {
  const target = orderWithinSavedSlots(live, record.originalOrderIds)
  const priorTarget = record.retryTargetOrderIds
  if (!priorTarget) return target
  const present = new Set(live)
  const known = new Set(record.expectedOrderIds)
  const previous = record.expectedOrderIds.filter(id => present.has(id))
  const common = live.filter(id => known.has(id))
  if (!areOrdersEqual(previous.filter(id => originals.has(id)), common.filter(id => originals.has(id)))) return target
  const ranks = (order: string[]) => {
    const positions = new Map<string, number>()
    let count = 0
    for (const id of order) {
      if (!present.has(id) || !known.has(id)) continue
      if (originals.has(id)) count++
      else positions.set(id, count)
    }
    return positions
  }
  const before = ranks(previous)
  const current = ranks(common)
  const promised = ranks(priorTarget)
  const fixed = new Set(record.evidence?.changedAnchors)
  for (const [id, rank] of current) if (rank !== before.get(id)) fixed.add(id)
  if (areOrdersEqual(previous.filter(id => !fixed.has(id)), common.filter(id => !fixed.has(id)))) {
    const remaining = orderWithinSavedSlots(live, priorTarget.filter(id => !fixed.has(id)))
    if (areOrdersEqual(remaining.filter(id => !originals.has(id)), live.filter(id => !originals.has(id))) &&
      areOrdersEqual(remaining.filter(id => originals.has(id)), target.filter(id => originals.has(id)))) return remaining
  }
  for (const [id, rank] of before) if (!fixed.has(id) && promised.get(id) !== rank) return null
  return target
}

export async function undoFolderSort(
  undoSnapshot: FolderSortUndoSnapshot,
  deps: FolderSortExecutionDeps = {}
): Promise<FolderSortUndoResult> {
  const moveBookmarkFn: NonNullable<FolderSortExecutionDeps['moveBookmark']> = deps.moveBookmark ??
    ((id, _folderId, index, deliver) => moveBookmark(id, undefined, index, deliver))
  const result: FolderSortUndoResult = {
    restoredCount: 0, restoredFolderCount: 0, preservedFolderCount: 0, unattributedFolderCount: 0, failedCount: 0, failedFolders: []
  }
  if (!undoSnapshot?.folders?.length) return result

  await executeWithOptionalSuppression(
    async reader => {
      for (const folderRecord of undoSnapshot.folders) {
        if (folderRecord.protectedReason) {
          if (folderRecord.protectedReason === 'preserved') result.preservedFolderCount++
          else result.unattributedFolderCount++
          continue
        }
        if (
          !folderRecord.folderId ||
          folderRecord.folderId === BOOKMARK_ROOT_CONTAINER_ID ||
          folderRecord.originalOrderIds.length <= 1
        ) {
          continue
        }

        const readOrder = () => reader.read(folderRecord.folderId)
        let liveOrderIds: string[]
        try {
          liveOrderIds = await readOrder()
        } catch {
          result.failedCount += 1
          result.failedFolders.push(folderRecord)
          continue
        }
        const originalIds = new Set(folderRecord.originalOrderIds)
        let receipt = folderRecord
        let moves = 0
        for (let rechecks = 0; ; rechecks++) {
          if (rechecks > originalIds.size) { result.failedFolders.push(receipt); break }
          const witness = receipt.evidence
          const revision = witness?.revision
          const unknown = (receipt.unconfirmedOrderIds || witness) && (!witness || witness.outcome === 'unknown')
          const manual = witness?.originalTouched(liveOrderIds)
          const confirmed = receipt.unconfirmedOrderIds && witness?.outcome === 'after'
            ? { ...receipt, expectedOrderIds: receipt.unconfirmedOrderIds } : receipt
          const desired = unknown ? null : getUndoTarget(liveOrderIds, confirmed, originalIds)
          const alreadyRestored = desired !== null && areOrdersEqual(liveOrderIds, desired)
          const liveIds = new Set(liveOrderIds)
          const expected = confirmed.expectedOrderIds.filter(id => originalIds.has(id) && liveIds.has(id))
          if (!desired || manual || alreadyRestored || !areOrdersEqual(liveOrderIds.filter(id => originalIds.has(id)), expected)) {
            try {
              const latest = await readOrder()
              if (revision !== witness?.revision || !reader.isCurrent(folderRecord.folderId, latest) || !areOrdersEqual(liveOrderIds, latest)) {
                liveOrderIds = latest
                continue
              }
            } catch { result.failedCount++; result.failedFolders.push(receipt); break }
            if (!desired) result.unattributedFolderCount++
            else if (manual || !alreadyRestored) result.preservedFolderCount++
            else if (moves) result.restoredFolderCount++
            break
          }
          const pass = await reorderFolderChildrenSequentially(folderRecord.folderId, liveOrderIds, desired, moveBookmarkFn, reader, originalIds, witness)
          moves += pass.movedCount
          result.restoredCount += pass.movedCount
          if (pass.stopped) {
            result.failedCount += pass.failedCount
            if (pass.stopped === 'preserved') result.preservedFolderCount++
            else result.unattributedFolderCount++
            break
          }
          if (pass.failedCount || pass.observedOrder) {
            if (pass.issued) receipt = { ...folderRecord, expectedOrderIds: pass.order, retryTargetOrderIds: desired,
              unconfirmedOrderIds: pass.unconfirmedOrderIds, evidence: pass.evidence }
            if (!pass.failedCount && pass.observedOrder) { liveOrderIds = pass.observedOrder; continue }
            result.failedCount += pass.failedCount
            result.failedFolders.push(receipt)
            break
          }
          result.restoredFolderCount += 1
          break
        }
      }

      return result
    },
    'folder-sort-undo',
    deps,
    undoSnapshot.folders
  )
  releaseFolderSortUndoSnapshot(undoSnapshot, { folders: result.failedFolders })
  return result
}
