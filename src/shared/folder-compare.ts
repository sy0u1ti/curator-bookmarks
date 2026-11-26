import { withSuppressedAutoBookmarkMutations } from './auto-mutation-suppression.js'
import {
  loadBookmarkTagIndex,
  normalizeBookmarkNotes,
  normalizeBookmarkTags,
  removeBookmarkTagRecords,
  setBookmarkManualMetadata,
  type BookmarkTagIndex,
  type BookmarkTagTargetInput
} from './bookmark-tags.js'
import {
  createBookmark,
  getBookmarkById,
  getBookmarkTree,
  moveBookmark,
  removeBookmark
} from './bookmarks-api.js'
import {
  deleteBookmarksBatchToRecycle,
  restoreBookmarksBatchFromRecycle,
  type BatchRecycleBookmarkInput
} from './recycle-bin.js'
import { buildDuplicateKey, extractDomain } from './text.js'
import {
  formatDuplicateMetadataMergeNotice,
  mergeDuplicateBookmarksMetadata,
  rollbackDuplicateMetadataMerge,
  type DuplicateMetadataMergeGroup,
  type DuplicateMetadataMergeRollback,
  type DuplicateMetadataMergeSummary
} from './duplicate-metadata-merge.js'

export const BOOKMARK_ROOT_CONTAINER_ID = '0'

const MAX_TREE_DEPTH = 64

export type FolderAncestorRelation = 'none' | 'same' | 'a-contains-b' | 'b-contains-a'
export type FolderCompareMergeMode = 'move' | 'copy'

export interface ComparableFolderOption {
  folderId: string
  title: string
  path: string
  depth: number
  parentId: string
  directBookmarkCount: number
  subtreeBookmarkCount: number
  directFolderCount: number
}

export interface FolderCompareEntry {
  id: string
  title: string
  url: string
  parentId: string
  index: number
  folderPath: string
  dateAdded: number
  duplicateKey: string
  domain: string
}

export interface FolderCompareSharedExactPair {
  duplicateKey: string
  url: string
  domain: string
  title: string
  entriesInA: FolderCompareEntry[]
  entriesInB: FolderCompareEntry[]
}

export interface FolderCompareSharedTitleDiffPair {
  duplicateKey: string
  url: string
  domain: string
  titleInA: string
  titleInB: string
  entriesInA: FolderCompareEntry[]
  entriesInB: FolderCompareEntry[]
}

export interface FolderCompareSummary {
  totalInA: number
  totalInB: number
  uniqueUrlsInA: number
  uniqueUrlsInB: number
  onlyInACount: number
  onlyInBCount: number
  sharedExactCount: number
  sharedTitleDiffCount: number
  duplicateEntriesInBCount: number
  hasAncestorOverlap: boolean
}

export interface FolderCompareOptions {
  recursive: boolean
}

export interface FolderCompareResult {
  folderA: ComparableFolderOption | null
  folderB: ComparableFolderOption | null
  recursive: boolean
  isSameFolder: boolean
  ancestorRelation: FolderAncestorRelation
  onlyInA: FolderCompareEntry[]
  onlyInB: FolderCompareEntry[]
  sharedExact: FolderCompareSharedExactPair[]
  sharedTitleDiff: FolderCompareSharedTitleDiffPair[]
  summary: FolderCompareSummary
}

export interface FolderCompareMovedUndoEntry {
  bookmarkId: string
  title: string
  url: string
  originalParentId: string
  originalIndex: number
  targetFolderId: string
}

export interface FolderCompareCopiedUndoEntry {
  createdBookmarkId: string
  sourceBookmarkId: string
  title: string
  url: string
  targetFolderId: string
  copiedMetadata: boolean
}

export interface FolderCompareUndoSnapshot {
  createdAt: number
  targetFolderAId: string
  targetFolderAPath: string
  sourceFolderBId: string
  sourceFolderBPath: string
  movedEntries: FolderCompareMovedUndoEntry[]
  copiedEntries: FolderCompareCopiedUndoEntry[]
  dedupedRecycleIds: string[]
  dedupedRecycleSourceMap?: Record<string, string>
  metadataMergeRollback?: DuplicateMetadataMergeRollback | null
}

export interface BuildFolderCompareUndoSnapshotInput {
  targetFolderAId: string
  targetFolderAPath?: string
  sourceFolderBId?: string
  sourceFolderBPath?: string
  movedEntries?: readonly FolderCompareMovedUndoEntry[]
  copiedEntries?: readonly FolderCompareCopiedUndoEntry[]
  dedupedRecycleIds?: readonly string[]
  dedupedRecycleSourceMap?: Record<string, string>
  metadataMergeRollback?: DuplicateMetadataMergeRollback | null
  createdAt?: number
}

export interface MergeUniqueFromBIntoAOptions {
  targetFolderAId: string
  targetFolderAPath?: string
  sourceFolderBId?: string
  sourceFolderBPath?: string
  entriesFromB: readonly FolderCompareEntry[]
  mode: FolderCompareMergeMode
  alsoDedupeSharedInB?: boolean
  sharedEntriesInB?: readonly FolderCompareEntry[]
  keepEntriesInA?: readonly FolderCompareEntry[]
  recycleSource?: string
}

export interface DedupeSharedBookmarksInBOptions {
  targetFolderAId?: string
  targetFolderAPath?: string
  sourceFolderBId?: string
  sourceFolderBPath?: string
  entriesInB: readonly FolderCompareEntry[]
  keepEntriesInA?: readonly FolderCompareEntry[]
  recycleSource?: string
}

export interface FolderCompareExecutionDeps {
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
  loadBookmarkTagIndex?: () => Promise<BookmarkTagIndex>
  setBookmarkManualMetadata?: (
    target: BookmarkTagTargetInput | string,
    patch: { manualTags?: unknown; notes?: unknown }
  ) => Promise<BookmarkTagIndex | void>
  removeBookmarkTagRecords?: (bookmarkIds: unknown[]) => Promise<BookmarkTagIndex | void>
  deleteBookmarksBatchToRecycle?: (
    items: readonly BatchRecycleBookmarkInput[],
    source?: string
  ) => Promise<{ deletedIds: string[]; failedCount: number; recycleIds: string[] }>
  restoreBookmarksBatchFromRecycle?: (
    recycleIds: readonly string[]
  ) => Promise<{
    failedCount: number
    remainingRecycleIds: string[]
    restoredCount: number
    restoredEntries?: Array<{ recycleId?: string; oldBookmarkId: string; newBookmarkId: string; title?: string; url?: string }>
  }>
  mergeDuplicateBookmarksMetadata?: typeof mergeDuplicateBookmarksMetadata
  rollbackDuplicateMetadataMerge?: typeof rollbackDuplicateMetadataMerge
  suppressAutoMutations?: boolean
  runWithSuppression?: <Result>(
    operation: () => Promise<Result>,
    reason: string
  ) => Promise<Result>
  now?: () => number
}

export interface FolderCompareOperationResult {
  movedCount: number
  copiedCount: number
  dedupedCount: number
  skippedCount: number
  failedCount: number
  copiedMetadataCount: number
  metadataMergeSummary?: DuplicateMetadataMergeSummary
  metadataMergeNotice?: string
  metadataMergeError?: string
  undoSnapshot: FolderCompareUndoSnapshot | null
}

export interface FolderCompareUndoResult {
  restoredMovedCount: number
  removedCopiedCount: number
  restoredDedupedCount: number
  restoredCount: number
  skippedCount: number
  failedCount: number
  metadataRollbackError?: string
  remainingSnapshot: FolderCompareUndoSnapshot | null
}

interface LocatedFolderRecord {
  node: chrome.bookmarks.BookmarkTreeNode
  option: ComparableFolderOption
}

interface InternalCollectedEntry {
  entry: FolderCompareEntry
  normalizedTitle: string
}

function isFolderNode(node: chrome.bookmarks.BookmarkTreeNode | null | undefined): boolean {
  return Boolean(node) && !node?.url
}

function isBookmarkNode(node: chrome.bookmarks.BookmarkTreeNode | null | undefined): boolean {
  return Boolean(node && typeof node.url === 'string' && node.url.trim().length > 0)
}

function normalizeId(value: unknown): string {
  return String(value ?? '').trim()
}

function getDisplayFolderTitle(node: chrome.bookmarks.BookmarkTreeNode): string {
  const trimmedTitle = typeof node.title === 'string' ? node.title.trim() : ''
  return trimmedTitle || '未命名文件夹'
}

function getDisplayBookmarkTitle(node: chrome.bookmarks.BookmarkTreeNode): string {
  const trimmedTitle = typeof node.title === 'string' ? node.title.trim() : ''
  return trimmedTitle || String(node.url || '').trim() || '未命名书签'
}

function getNormalizedTitleForCompare(node: chrome.bookmarks.BookmarkTreeNode): string {
  return typeof node.title === 'string' ? node.title.trim() : ''
}

function getTopLevelFolders(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[]
): Array<{ node: chrome.bookmarks.BookmarkTreeNode; parentId: string }> {
  const topLevelFolders: Array<{ node: chrome.bookmarks.BookmarkTreeNode; parentId: string }> = []
  const seenIds = new Set<string>()

  for (const rootCandidate of tree) {
    if (!rootCandidate || !isFolderNode(rootCandidate)) {
      continue
    }
    const candidateId = normalizeId(rootCandidate.id)
    if (!candidateId) {
      continue
    }

    if (candidateId === BOOKMARK_ROOT_CONTAINER_ID) {
      for (const childNode of rootCandidate.children || []) {
        if (!childNode || !isFolderNode(childNode)) {
          continue
        }
        const childId = normalizeId(childNode.id)
        if (!childId || childId === BOOKMARK_ROOT_CONTAINER_ID || seenIds.has(childId)) {
          continue
        }
        seenIds.add(childId)
        topLevelFolders.push({
          node: childNode,
          parentId: normalizeId(childNode.parentId) || BOOKMARK_ROOT_CONTAINER_ID
        })
      }
      continue
    }

    if (seenIds.has(candidateId)) {
      continue
    }
    seenIds.add(candidateId)
    topLevelFolders.push({
      node: rootCandidate,
      parentId: normalizeId(rootCandidate.parentId) || BOOKMARK_ROOT_CONTAINER_ID
    })
  }

  return topLevelFolders
}

function indexComparableFolders(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[]
): {
  options: ComparableFolderOption[]
  byId: Map<string, LocatedFolderRecord>
} {
  const options: ComparableFolderOption[] = []
  const byId = new Map<string, LocatedFolderRecord>()
  const visitedIds = new Set<string>()

  const walkFolder = (
    folderNode: chrome.bookmarks.BookmarkTreeNode,
    parentId: string,
    parentPath: string,
    depth: number
  ): number => {
    if (depth > MAX_TREE_DEPTH || !isFolderNode(folderNode)) {
      return 0
    }

    const folderId = normalizeId(folderNode.id)
    if (!folderId || folderId === BOOKMARK_ROOT_CONTAINER_ID || visitedIds.has(folderId)) {
      return 0
    }
    visitedIds.add(folderId)

    const title = getDisplayFolderTitle(folderNode)
    const path = parentPath ? `${parentPath} / ${title}` : title
    const resolvedParentId = normalizeId(folderNode.parentId) || parentId
    const directChildren = Array.isArray(folderNode.children) ? folderNode.children : []

    let directBookmarkCount = 0
    let directFolderCount = 0
    for (const childNode of directChildren) {
      if (isBookmarkNode(childNode)) {
        directBookmarkCount += 1
      } else if (isFolderNode(childNode)) {
        directFolderCount += 1
      }
    }

    const option: ComparableFolderOption = {
      folderId,
      title,
      path,
      depth,
      parentId: resolvedParentId,
      directBookmarkCount,
      subtreeBookmarkCount: directBookmarkCount,
      directFolderCount
    }

    options.push(option)
    byId.set(folderId, { node: folderNode, option })

    let descendantBookmarks = 0
    for (const childNode of directChildren) {
      if (isFolderNode(childNode)) {
        descendantBookmarks += walkFolder(childNode, folderId, path, depth + 1)
      }
    }

    option.subtreeBookmarkCount = directBookmarkCount + descendantBookmarks
    return option.subtreeBookmarkCount
  }

  for (const topLevelEntry of getTopLevelFolders(tree)) {
    walkFolder(topLevelEntry.node, topLevelEntry.parentId, '', 0)
  }

  return { options, byId }
}

export function collectComparableFolderOptions(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[]
): ComparableFolderOption[] {
  return indexComparableFolders(tree).options
}

export function isFolderDescendantOf(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[],
  candidateFolderId: string,
  ancestorFolderId: string
): boolean {
  const normalizedCandidateId = normalizeId(candidateFolderId)
  const normalizedAncestorId = normalizeId(ancestorFolderId)
  if (
    !normalizedCandidateId ||
    !normalizedAncestorId ||
    normalizedCandidateId === BOOKMARK_ROOT_CONTAINER_ID ||
    normalizedAncestorId === BOOKMARK_ROOT_CONTAINER_ID ||
    normalizedCandidateId === normalizedAncestorId
  ) {
    return false
  }

  const { byId } = indexComparableFolders(tree)
  const ancestorRecord = byId.get(normalizedAncestorId)
  if (!ancestorRecord || !byId.has(normalizedCandidateId)) {
    return false
  }

  const visitedIds = new Set<string>([normalizedAncestorId])
  const stack: Array<{ node: chrome.bookmarks.BookmarkTreeNode; depth: number }> = []
  for (const childNode of ancestorRecord.node.children || []) {
    if (isFolderNode(childNode)) {
      stack.push({ node: childNode, depth: 1 })
    }
  }

  while (stack.length > 0) {
    const currentItem = stack.pop()
    if (!currentItem || currentItem.depth > MAX_TREE_DEPTH) {
      continue
    }
    const currentId = normalizeId(currentItem.node.id)
    if (!currentId || visitedIds.has(currentId)) {
      continue
    }
    if (currentId === normalizedCandidateId) {
      return true
    }
    visitedIds.add(currentId)
    for (const childNode of currentItem.node.children || []) {
      if (isFolderNode(childNode)) {
        stack.push({ node: childNode, depth: currentItem.depth + 1 })
      }
    }
  }

  return false
}

function collectFolderEntries(
  locatedFolder: LocatedFolderRecord,
  recursive: boolean,
  excludedSubtreeFolderId: string
): InternalCollectedEntry[] {
  const entries: InternalCollectedEntry[] = []
  const visitedFolderIds = new Set<string>()
  const seenBookmarkIds = new Set<string>()

  const walk = (
    folderNode: chrome.bookmarks.BookmarkTreeNode,
    folderPath: string,
    depth: number
  ): void => {
    if (depth > MAX_TREE_DEPTH || !isFolderNode(folderNode)) {
      return
    }
    const currentFolderId = normalizeId(folderNode.id)
    if (!currentFolderId || visitedFolderIds.has(currentFolderId)) {
      return
    }
    visitedFolderIds.add(currentFolderId)

    const children = Array.isArray(folderNode.children) ? folderNode.children : []
    for (let childIndex = 0; childIndex < children.length; childIndex += 1) {
      const childNode = children[childIndex]
      if (!childNode) {
        continue
      }

      if (isBookmarkNode(childNode)) {
        const bookmarkId = normalizeId(childNode.id)
        if (!bookmarkId || seenBookmarkIds.has(bookmarkId)) {
          continue
        }
        seenBookmarkIds.add(bookmarkId)

        const rawUrl = String(childNode.url || '')
        const resolvedParentId = normalizeId(childNode.parentId) || currentFolderId
        const resolvedIndex =
          typeof childNode.index === 'number' && Number.isFinite(childNode.index)
            ? Math.trunc(childNode.index)
            : childIndex

        entries.push({
          entry: {
            id: bookmarkId,
            title: getDisplayBookmarkTitle(childNode),
            url: rawUrl,
            parentId: resolvedParentId,
            index: resolvedIndex,
            folderPath,
            dateAdded: Number(childNode.dateAdded) || 0,
            duplicateKey: buildDuplicateKey(rawUrl),
            domain: extractDomain(rawUrl)
          },
          normalizedTitle: getNormalizedTitleForCompare(childNode)
        })
      } else if (recursive && isFolderNode(childNode)) {
        const childFolderId = normalizeId(childNode.id)
        if (excludedSubtreeFolderId && childFolderId === excludedSubtreeFolderId) {
          continue
        }
        const childFolderTitle = getDisplayFolderTitle(childNode)
        const childFolderPath = folderPath ? `${folderPath} / ${childFolderTitle}` : childFolderTitle
        walk(childNode, childFolderPath, depth + 1)
      }
    }
  }

  walk(locatedFolder.node, locatedFolder.option.path, 0)
  return entries
}

function createEmptyCompareResult(
  folderA: ComparableFolderOption | null,
  folderB: ComparableFolderOption | null,
  recursive: boolean,
  isSameFolder: boolean,
  ancestorRelation: FolderAncestorRelation
): FolderCompareResult {
  return {
    folderA,
    folderB,
    recursive,
    isSameFolder,
    ancestorRelation,
    onlyInA: [],
    onlyInB: [],
    sharedExact: [],
    sharedTitleDiff: [],
    summary: {
      totalInA: 0,
      totalInB: 0,
      uniqueUrlsInA: 0,
      uniqueUrlsInB: 0,
      onlyInACount: 0,
      onlyInBCount: 0,
      sharedExactCount: 0,
      sharedTitleDiffCount: 0,
      duplicateEntriesInBCount: 0,
      hasAncestorOverlap: false
    }
  }
}

export function compareBookmarkFolders(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[],
  folderAId: string,
  folderBId: string,
  options: FolderCompareOptions = { recursive: false }
): FolderCompareResult {
  const recursive = Boolean(options?.recursive)
  const normalizedFolderAId = normalizeId(folderAId)
  const normalizedFolderBId = normalizeId(folderBId)
  const { byId } = indexComparableFolders(tree)

  const locatedA = normalizedFolderAId ? byId.get(normalizedFolderAId) ?? null : null
  const locatedB = normalizedFolderBId ? byId.get(normalizedFolderBId) ?? null : null

  if (!locatedA || !locatedB) {
    return createEmptyCompareResult(
      locatedA?.option ?? null,
      locatedB?.option ?? null,
      recursive,
      false,
      'none'
    )
  }

  if (locatedA.option.folderId === locatedB.option.folderId) {
    return createEmptyCompareResult(
      locatedA.option,
      locatedB.option,
      recursive,
      true,
      'same'
    )
  }

  const folderAContainsB = isFolderDescendantOf(
    tree,
    locatedB.option.folderId,
    locatedA.option.folderId
  )
  const folderBContainsA =
    !folderAContainsB &&
    isFolderDescendantOf(tree, locatedA.option.folderId, locatedB.option.folderId)

  const ancestorRelation: FolderAncestorRelation = folderAContainsB
    ? 'a-contains-b'
    : folderBContainsA
      ? 'b-contains-a'
      : 'none'

  const hasAncestorOverlap = recursive && ancestorRelation !== 'none'
  const excludedFromA = hasAncestorOverlap && folderAContainsB ? locatedB.option.folderId : ''
  const excludedFromB = hasAncestorOverlap && folderBContainsA ? locatedA.option.folderId : ''

  const collectedA = collectFolderEntries(locatedA, recursive, excludedFromA)
  const collectedB = collectFolderEntries(locatedB, recursive, excludedFromB)

  const groupedA = new Map<string, InternalCollectedEntry[]>()
  for (const item of collectedA) {
    const existingGroup = groupedA.get(item.entry.duplicateKey)
    if (existingGroup) {
      existingGroup.push(item)
    } else {
      groupedA.set(item.entry.duplicateKey, [item])
    }
  }

  const groupedB = new Map<string, InternalCollectedEntry[]>()
  for (const item of collectedB) {
    const existingGroup = groupedB.get(item.entry.duplicateKey)
    if (existingGroup) {
      existingGroup.push(item)
    } else {
      groupedB.set(item.entry.duplicateKey, [item])
    }
  }

  const onlyInA: FolderCompareEntry[] = []
  const onlyInB: FolderCompareEntry[] = []
  const sharedExact: FolderCompareSharedExactPair[] = []
  const sharedTitleDiff: FolderCompareSharedTitleDiffPair[] = []

  for (const [duplicateKey, itemsInA] of groupedA.entries()) {
    const itemsInB = groupedB.get(duplicateKey)
    if (!itemsInB) {
      for (const item of itemsInA) {
        onlyInA.push(item.entry)
      }
      continue
    }

    const entriesInA = itemsInA.map((item) => item.entry)
    const entriesInB = itemsInB.map((item) => item.entry)
    const distinctTitles = new Set<string>()
    for (const item of itemsInA) {
      distinctTitles.add(item.normalizedTitle)
    }
    for (const item of itemsInB) {
      distinctTitles.add(item.normalizedTitle)
    }

    const primaryEntryInA = entriesInA[0]
    const primaryEntryInB = entriesInB[0]

    if (distinctTitles.size <= 1) {
      sharedExact.push({
        duplicateKey,
        url: primaryEntryInA.url,
        domain: primaryEntryInA.domain || primaryEntryInB.domain,
        title: primaryEntryInA.title,
        entriesInA,
        entriesInB
      })
    } else {
      sharedTitleDiff.push({
        duplicateKey,
        url: primaryEntryInA.url,
        domain: primaryEntryInA.domain || primaryEntryInB.domain,
        titleInA: primaryEntryInA.title,
        titleInB: primaryEntryInB.title,
        entriesInA,
        entriesInB
      })
    }
  }

  for (const [duplicateKey, itemsInB] of groupedB.entries()) {
    if (groupedA.has(duplicateKey)) {
      continue
    }
    for (const item of itemsInB) {
      onlyInB.push(item.entry)
    }
  }

  let duplicateEntriesInBCount = 0
  for (const exactPair of sharedExact) {
    duplicateEntriesInBCount += exactPair.entriesInB.length
  }
  for (const diffPair of sharedTitleDiff) {
    duplicateEntriesInBCount += diffPair.entriesInB.length
  }

  return {
    folderA: locatedA.option,
    folderB: locatedB.option,
    recursive,
    isSameFolder: false,
    ancestorRelation,
    onlyInA,
    onlyInB,
    sharedExact,
    sharedTitleDiff,
    summary: {
      totalInA: collectedA.length,
      totalInB: collectedB.length,
      uniqueUrlsInA: groupedA.size,
      uniqueUrlsInB: groupedB.size,
      onlyInACount: onlyInA.length,
      onlyInBCount: onlyInB.length,
      sharedExactCount: sharedExact.length,
      sharedTitleDiffCount: sharedTitleDiff.length,
      duplicateEntriesInBCount,
      hasAncestorOverlap
    }
  }
}

export function buildFolderCompareUndoSnapshot(
  input: BuildFolderCompareUndoSnapshotInput
): FolderCompareUndoSnapshot {
  const movedEntries: FolderCompareMovedUndoEntry[] = []
  for (const entry of input.movedEntries || []) {
    const bookmarkId = normalizeId(entry?.bookmarkId)
    const originalParentId = normalizeId(entry?.originalParentId)
    const targetFolderId = normalizeId(entry?.targetFolderId)
    if (!bookmarkId || !originalParentId || !targetFolderId) {
      continue
    }
    movedEntries.push({
      bookmarkId,
      title: String(entry.title || ''),
      url: String(entry.url || ''),
      originalParentId,
      originalIndex: Number.isFinite(entry.originalIndex)
        ? Math.max(0, Math.trunc(entry.originalIndex))
        : 0,
      targetFolderId
    })
  }

  const copiedEntries: FolderCompareCopiedUndoEntry[] = []
  for (const entry of input.copiedEntries || []) {
    const createdBookmarkId = normalizeId(entry?.createdBookmarkId)
    const targetFolderId = normalizeId(entry?.targetFolderId)
    if (!createdBookmarkId || !targetFolderId) {
      continue
    }
    copiedEntries.push({
      createdBookmarkId,
      sourceBookmarkId: normalizeId(entry.sourceBookmarkId),
      title: String(entry.title || ''),
      url: String(entry.url || ''),
      targetFolderId,
      copiedMetadata: Boolean(entry.copiedMetadata)
    })
  }

  const dedupedRecycleIds: string[] = []
  const seenRecycleIds = new Set<string>()
  for (const rawRecycleId of input.dedupedRecycleIds || []) {
    const recycleId = normalizeId(rawRecycleId)
    if (!recycleId || seenRecycleIds.has(recycleId)) {
      continue
    }
    seenRecycleIds.add(recycleId)
    dedupedRecycleIds.push(recycleId)
  }

  return {
    createdAt:
      typeof input.createdAt === 'number' && Number.isFinite(input.createdAt)
        ? input.createdAt
        : Date.now(),
    targetFolderAId: normalizeId(input.targetFolderAId),
    targetFolderAPath: String(input.targetFolderAPath || ''),
    sourceFolderBId: normalizeId(input.sourceFolderBId),
    sourceFolderBPath: String(input.sourceFolderBPath || ''),
    movedEntries,
    copiedEntries,
    dedupedRecycleIds,
    ...(input.dedupedRecycleSourceMap && Object.keys(input.dedupedRecycleSourceMap).length > 0
      ? { dedupedRecycleSourceMap: { ...input.dedupedRecycleSourceMap } }
      : {}),
    ...(input.metadataMergeRollback?.groups?.length
      ? { metadataMergeRollback: input.metadataMergeRollback }
      : {})
  }
}

export function hasUndoableFolderCompareChanges(
  snapshot: FolderCompareUndoSnapshot | null | undefined
): boolean {
  if (!snapshot) {
    return false
  }
  return (
    snapshot.movedEntries.length > 0 ||
    snapshot.copiedEntries.length > 0 ||
    snapshot.dedupedRecycleIds.length > 0 ||
    Boolean(snapshot.metadataMergeRollback?.groups?.length)
  )
}

function deduplicateEntriesById(entries: readonly FolderCompareEntry[]): FolderCompareEntry[] {
  const uniqueEntries: FolderCompareEntry[] = []
  const seenIds = new Set<string>()

  for (const entry of entries) {
    const entryId = normalizeId(entry?.id)
    if (!entryId || seenIds.has(entryId)) {
      continue
    }
    seenIds.add(entryId)
    uniqueEntries.push(entry)
  }

  return uniqueEntries
}

function reconstructPreBatchIndex(
  liveIndex: number,
  removedIndicesInParent: readonly number[]
): number {
  let adjustedIndex = liveIndex
  for (const removedIndex of removedIndicesInParent) {
    if (removedIndex <= adjustedIndex) {
      adjustedIndex += 1
    }
  }
  return adjustedIndex
}

function insertSortedIndex(sortedIndices: number[], nextIndex: number): void {
  let insertPosition = sortedIndices.length
  for (let currentIndex = 0; currentIndex < sortedIndices.length; currentIndex += 1) {
    if (nextIndex < sortedIndices[currentIndex]) {
      insertPosition = currentIndex
      break
    }
  }
  sortedIndices.splice(insertPosition, 0, nextIndex)
}

async function runWithConfiguredSuppression<Result>(
  operation: () => Promise<Result>,
  reason: string,
  deps: FolderCompareExecutionDeps
): Promise<Result> {
  if (deps.suppressAutoMutations === false) {
    return await operation()
  }
  if (deps.runWithSuppression) {
    return await deps.runWithSuppression(operation, reason)
  }
  return await withSuppressedAutoBookmarkMutations(operation, { reason })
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
  const pendingNodes: chrome.bookmarks.BookmarkTreeNode[] = [...tree]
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
    if (currentId === folderId) {
      return Array.isArray(currentNode.children) ? currentNode.children : []
    }
    if (Array.isArray(currentNode.children) && currentNode.children.length > 0) {
      pendingNodes.push(...currentNode.children)
    }
  }

  throw new Error(`找不到目标文件夹：${folderId}`)
}

function hasChromeLocalStorageSupport(): boolean {
  const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome
  return Boolean(chromeApi && typeof chromeApi.storage?.local?.get === 'function' && typeof chromeApi.storage?.local?.set === 'function')
}

async function collectFolderABookmarksForKeepMatch(
  targetFolderAId: string,
  targetFolderAPath: string,
  getChildrenFn: (folderId: string) => Promise<chrome.bookmarks.BookmarkTreeNode[]>
): Promise<FolderCompareEntry[]> {
  const rootId = normalizeId(targetFolderAId)
  if (!rootId) return []
  const collected: FolderCompareEntry[] = []
  const queue: Array<{ folderId: string; path: string; depth: number }> = [
    { folderId: rootId, path: targetFolderAPath, depth: 0 }
  ]
  const visited = new Set<string>()
  while (queue.length > 0) {
    const current = queue.shift()!
    if (visited.has(current.folderId) || current.depth > MAX_TREE_DEPTH) continue
    visited.add(current.folderId)
    let children: chrome.bookmarks.BookmarkTreeNode[]
    try {
      children = await getChildrenFn(current.folderId)
    } catch (error) {
      console.warn('[Curator] 文件夹对比去重读取保留目录子节点失败', error)
      continue
    }
    for (const child of children || []) {
      const childId = normalizeId(child?.id)
      if (!childId) continue
      if (isBookmarkNode(child)) {
        const url = String(child.url || '')
        const duplicateKey = buildDuplicateKey(url)
        if (!duplicateKey) continue
        collected.push({
          id: childId,
          title: getDisplayBookmarkTitle(child),
          url,
          parentId: normalizeId(child.parentId) || current.folderId,
          index: typeof child.index === 'number' && Number.isFinite(child.index) ? Math.max(0, Math.trunc(child.index)) : 0,
          folderPath: current.path,
          dateAdded: typeof child.dateAdded === 'number' ? child.dateAdded : 0,
          duplicateKey,
          domain: extractDomain(url)
        })
      } else if (isFolderNode(child)) {
        const childTitle = getDisplayFolderTitle(child)
        queue.push({
          folderId: childId,
          path: current.path ? `${current.path} / ${childTitle}` : childTitle,
          depth: current.depth + 1
        })
      }
    }
  }
  return collected
}

async function buildDedupeMetadataMergeGroups(
  verifiedItems: ReadonlyArray<{ entry: FolderCompareEntry; input: BatchRecycleBookmarkInput }>,
  keepContext: {
    targetFolderAId?: string
    targetFolderAPath?: string
    keepEntriesInA?: readonly FolderCompareEntry[]
  },
  getBookmarkByIdFn: (bookmarkId: string) => Promise<chrome.bookmarks.BookmarkTreeNode | null>,
  getChildrenFn: (folderId: string) => Promise<chrome.bookmarks.BookmarkTreeNode[]>
): Promise<DuplicateMetadataMergeGroup[]> {
  const candidatesByKey = new Map<string, FolderCompareEntry[]>()
  const addCandidate = (entry: FolderCompareEntry) => {
    const key = entry.duplicateKey || buildDuplicateKey(entry.url)
    if (!key || !entry.id) return
    const bucket = candidatesByKey.get(key)
    if (bucket) {
      if (!bucket.some((item) => item.id === entry.id)) bucket.push(entry)
    } else {
      candidatesByKey.set(key, [entry])
    }
  }
  for (const keepEntry of keepContext.keepEntriesInA || []) addCandidate(keepEntry)
  const missingAnyKey = verifiedItems.some(({ entry }) => {
    const key = entry.duplicateKey || buildDuplicateKey(entry.url)
    return Boolean(key && !candidatesByKey.has(key))
  })
  if (missingAnyKey && keepContext.targetFolderAId) {
    const discovered = await collectFolderABookmarksForKeepMatch(
      keepContext.targetFolderAId,
      keepContext.targetFolderAPath || '',
      getChildrenFn
    )
    for (const candidate of discovered) addCandidate(candidate)
  }

  const liveKeepByKey = new Map<string, { id: string; url: string; title: string; path: string } | null>()
  const groupByKeepId = new Map<string, DuplicateMetadataMergeGroup>()
  for (const { entry, input } of verifiedItems) {
    const key = entry.duplicateKey || buildDuplicateKey(input.url)
    if (!key) continue
    let resolvedKeep = liveKeepByKey.get(key)
    if (resolvedKeep === undefined) {
      resolvedKeep = null
      for (const candidate of candidatesByKey.get(key) || []) {
        if (candidate.id === input.bookmarkId) continue
        try {
          const liveKeepNode = await getBookmarkByIdFn(candidate.id)
          if (liveKeepNode && isBookmarkNode(liveKeepNode) && buildDuplicateKey(String(liveKeepNode.url || '')) === key) {
            resolvedKeep = {
              id: candidate.id,
              url: String(liveKeepNode.url),
              title: getDisplayBookmarkTitle(liveKeepNode),
              path: candidate.folderPath || keepContext.targetFolderAPath || ''
            }
            break
          }
        } catch (error) {
          console.warn('[Curator] 文件夹对比去重校验保留书签失败', error)
        }
      }
      liveKeepByKey.set(key, resolvedKeep)
    }
    if (!resolvedKeep || resolvedKeep.id === input.bookmarkId) continue
    let group = groupByKeepId.get(resolvedKeep.id)
    if (!group) {
      group = { keep: resolvedKeep, sources: [] }
      groupByKeepId.set(resolvedKeep.id, group)
    }
    group.sources.push({
      id: input.bookmarkId,
      url: input.url,
      title: input.title,
      path: input.path || ''
    })
  }
  return [...groupByKeepId.values()]
}

async function executeDedupeSharedEntriesInB(
  entriesInB: readonly FolderCompareEntry[],
  recycleSource: string,
  deps: FolderCompareExecutionDeps,
  keepContext: {
    targetFolderAId?: string
    targetFolderAPath?: string
    keepEntriesInA?: readonly FolderCompareEntry[]
  } = {}
): Promise<{
  dedupedCount: number
  skippedCount: number
  failedCount: number
  recycleIds: string[]
  dedupedRecycleSourceMap: Record<string, string>
  metadataMergeRollback: DuplicateMetadataMergeRollback | null
  metadataMergeSummary?: DuplicateMetadataMergeSummary
  metadataMergeNotice?: string
  metadataMergeError?: string
}> {
  const uniqueEntries = deduplicateEntriesById(entriesInB)
  if (uniqueEntries.length === 0) {
    return {
      dedupedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      recycleIds: [],
      dedupedRecycleSourceMap: {},
      metadataMergeRollback: null
    }
  }

  const getBookmarkByIdFn = deps.getBookmarkById ?? getBookmarkById
  const getChildrenFn = deps.getChildren ?? getDefaultFolderChildren
  const deleteBatchFn = deps.deleteBookmarksBatchToRecycle ?? deleteBookmarksBatchToRecycle
  const nowFn = deps.now ?? Date.now
  const mergeMetadataFn = deps.mergeDuplicateBookmarksMetadata ?? mergeDuplicateBookmarksMetadata
  const rollbackMetadataFn = deps.rollbackDuplicateMetadataMerge ?? rollbackDuplicateMetadataMerge
  const canRunMetadataMerge = Boolean(deps.mergeDuplicateBookmarksMetadata) || hasChromeLocalStorageSupport()

  const verifiedItems: Array<{ entry: FolderCompareEntry; input: BatchRecycleBookmarkInput }> = []
  let skippedCount = 0
  let failedCount = 0

  for (const entry of uniqueEntries) {
    try {
      const liveBookmark = await getBookmarkByIdFn(entry.id)
      if (
        !liveBookmark ||
        !isBookmarkNode(liveBookmark) ||
        liveBookmark.url !== entry.url ||
        (entry.parentId && normalizeId(liveBookmark.parentId) !== entry.parentId)
      ) {
        skippedCount += 1
        continue
      }

      const resolvedParentId = normalizeId(liveBookmark.parentId) || entry.parentId
      const resolvedIndex =
        typeof liveBookmark.index === 'number' && Number.isFinite(liveBookmark.index)
          ? Math.max(0, Math.trunc(liveBookmark.index))
          : entry.index

      verifiedItems.push({
        entry,
        input: {
          bookmarkId: entry.id,
          title: getDisplayBookmarkTitle(liveBookmark),
          url: String(liveBookmark.url),
          parentId: resolvedParentId,
          index: resolvedIndex,
          path: entry.folderPath
        }
      })
    } catch (error) {
      console.warn('[Curator] 文件夹对比去重校验待删书签失败', error)
      failedCount += 1
    }
  }

  const batchInputs = verifiedItems.map((item) => item.input)
  if (batchInputs.length === 0) {
    return {
      dedupedCount: 0,
      skippedCount,
      failedCount,
      recycleIds: [],
      dedupedRecycleSourceMap: {},
      metadataMergeRollback: null
    }
  }

  let metadataMergeRollback: DuplicateMetadataMergeRollback | null = null
  let metadataMergeSummary: DuplicateMetadataMergeSummary | undefined
  let metadataMergeNotice: string | undefined
  if (canRunMetadataMerge) {
    const mergeGroups = await buildDedupeMetadataMergeGroups(
      verifiedItems,
      keepContext,
      getBookmarkByIdFn,
      getChildrenFn
    )
    if (mergeGroups.length > 0) {
      try {
        const mergeResult = await mergeMetadataFn(mergeGroups, { now: nowFn() })
        if (mergeResult.rollback.groups.length > 0) {
          metadataMergeRollback = mergeResult.rollback
        }
        metadataMergeSummary = mergeResult.summary
        const formattedNotice = formatDuplicateMetadataMergeNotice(mergeResult.summary)
        if (formattedNotice) {
          metadataMergeNotice = formattedNotice
        }
      } catch (mergeError) {
        console.warn('[Curator] 文件夹对比去重前合并保留书签元数据失败，已中止删除', mergeError)
        const detail =
          mergeError instanceof Error && mergeError.message ? mergeError.message : '合并保留书签的标签、笔记或快照失败'
        return {
          dedupedCount: 0,
          skippedCount,
          failedCount: failedCount + batchInputs.length,
          recycleIds: [],
          dedupedRecycleSourceMap: {},
          metadataMergeRollback: null,
          metadataMergeError: detail
        }
      }
    }
  }

  try {
    const deleteResult = await deleteBatchFn(batchInputs, recycleSource)
    const deletedIdSet = new Set(deleteResult.deletedIds)
    const dedupedRecycleSourceMap: Record<string, string> = {}
    if (deleteResult.recycleIds.length === deleteResult.deletedIds.length) {
      for (let i = 0; i < deleteResult.recycleIds.length; i += 1) {
        const rid = String(deleteResult.recycleIds[i] || '').trim()
        const bid = String(deleteResult.deletedIds[i] || '').trim()
        if (rid && bid) dedupedRecycleSourceMap[rid] = bid
      }
    }

    if (metadataMergeRollback?.groups?.length) {
      const failedKeepIds = metadataMergeRollback.groups
        .filter((group) => !group.sourceIds.some((sourceId) => deletedIdSet.has(sourceId)))
        .map((group) => group.keepId)
      if (failedKeepIds.length > 0) {
        await rollbackMetadataFn(metadataMergeRollback, { keepIds: failedKeepIds, now: nowFn() }).catch((rbErr) => {
          console.warn('[Curator] 文件夹对比去重部分删除失败后回滚未删保留项元数据失败', rbErr)
        })
        const remainingGroups = metadataMergeRollback.groups.filter((group) =>
          group.sourceIds.some((sourceId) => deletedIdSet.has(sourceId))
        )
        metadataMergeRollback = remainingGroups.length > 0 ? { groups: remainingGroups } : null
      }
    }

    return {
      dedupedCount: deleteResult.deletedIds.length,
      skippedCount,
      failedCount: failedCount + deleteResult.failedCount,
      recycleIds: deleteResult.recycleIds.slice(),
      dedupedRecycleSourceMap,
      metadataMergeRollback,
      ...(metadataMergeSummary ? { metadataMergeSummary } : {}),
      ...(metadataMergeNotice ? { metadataMergeNotice } : {})
    }
  } catch (deleteError) {
    console.warn('[Curator] 文件夹对比去重移入回收站失败', deleteError)
    if (metadataMergeRollback?.groups?.length) {
      await rollbackMetadataFn(metadataMergeRollback, { now: nowFn() }).catch((rbErr) => {
        console.warn('[Curator] 文件夹对比去重删除失败后回滚保留书签元数据失败', rbErr)
      })
    }
    return {
      dedupedCount: 0,
      skippedCount,
      failedCount: failedCount + batchInputs.length,
      recycleIds: [],
      dedupedRecycleSourceMap: {},
      metadataMergeRollback: null
    }
  }
}

export async function mergeUniqueFromBIntoA(
  options: MergeUniqueFromBIntoAOptions,
  deps: FolderCompareExecutionDeps = {}
): Promise<FolderCompareOperationResult> {
  const targetFolderAId = normalizeId(options.targetFolderAId)
  const sourceFolderBId = normalizeId(options.sourceFolderBId)
  const uniqueEntriesFromB = deduplicateEntriesById(options.entriesFromB || [])
  const uniqueSharedEntriesInB = options.alsoDedupeSharedInB
    ? deduplicateEntriesById(options.sharedEntriesInB || [])
    : []

  const totalRequested = uniqueEntriesFromB.length + uniqueSharedEntriesInB.length
  if (totalRequested === 0) {
    return {
      movedCount: 0,
      copiedCount: 0,
      dedupedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      copiedMetadataCount: 0,
      undoSnapshot: null
    }
  }

  if (
    !targetFolderAId ||
    targetFolderAId === BOOKMARK_ROOT_CONTAINER_ID ||
    (sourceFolderBId && sourceFolderBId === targetFolderAId)
  ) {
    return {
      movedCount: 0,
      copiedCount: 0,
      dedupedCount: 0,
      skippedCount: totalRequested,
      failedCount: 0,
      copiedMetadataCount: 0,
      undoSnapshot: null
    }
  }

  const getBookmarkByIdFn = deps.getBookmarkById ?? getBookmarkById
  const moveBookmarkFn = deps.moveBookmark ?? moveBookmark
  const createBookmarkFn = deps.createBookmark ?? createBookmark
  const loadBookmarkTagIndexFn = deps.loadBookmarkTagIndex ?? loadBookmarkTagIndex
  const setBookmarkManualMetadataFn = deps.setBookmarkManualMetadata ?? setBookmarkManualMetadata
  const nowFn = deps.now ?? Date.now

  return await runWithConfiguredSuppression(
    async () => {
      let targetFolderNode: chrome.bookmarks.BookmarkTreeNode | null = null
      try {
        targetFolderNode = await getBookmarkByIdFn(targetFolderAId)
      } catch {
        targetFolderNode = null
      }

      if (!targetFolderNode || !isFolderNode(targetFolderNode)) {
        return {
          movedCount: 0,
          copiedCount: 0,
          dedupedCount: 0,
          skippedCount: totalRequested,
          failedCount: 0,
          copiedMetadataCount: 0,
          undoSnapshot: null
        }
      }

      let movedCount = 0
      let copiedCount = 0
      let skippedCount = 0
      let failedCount = 0
      let copiedMetadataCount = 0

      const movedUndoEntries: FolderCompareMovedUndoEntry[] = []
      const copiedUndoEntries: FolderCompareCopiedUndoEntry[] = []
      const removedIndicesByParent = new Map<string, number[]>()

      let tagIndex: BookmarkTagIndex | null = null
      if (options.mode === 'copy' && uniqueEntriesFromB.length > 0) {
        try {
          tagIndex = await loadBookmarkTagIndexFn()
        } catch {
          tagIndex = null
        }
      }

      for (const entry of uniqueEntriesFromB) {
        try {
          const liveBookmark = await getBookmarkByIdFn(entry.id)
          if (
            !liveBookmark ||
            !isBookmarkNode(liveBookmark) ||
            liveBookmark.url !== entry.url
          ) {
            skippedCount += 1
            continue
          }

          const liveParentId = normalizeId(liveBookmark.parentId) || entry.parentId

          if (options.mode === 'move') {
            if (
              !liveParentId ||
              liveParentId === targetFolderAId ||
              (entry.parentId && liveParentId !== entry.parentId)
            ) {
              skippedCount += 1
              continue
            }

            const priorRemovedIndices = removedIndicesByParent.get(liveParentId) ?? []
            const resolvedOriginalIndex =
              typeof liveBookmark.index === 'number' && Number.isFinite(liveBookmark.index)
                ? reconstructPreBatchIndex(Math.trunc(liveBookmark.index), priorRemovedIndices)
                : entry.index

            await moveBookmarkFn(entry.id, targetFolderAId)
            movedCount += 1

            if (!removedIndicesByParent.has(liveParentId)) {
              removedIndicesByParent.set(liveParentId, [])
            }
            insertSortedIndex(removedIndicesByParent.get(liveParentId)!, resolvedOriginalIndex)

            movedUndoEntries.push({
              bookmarkId: entry.id,
              title: getDisplayBookmarkTitle(liveBookmark),
              url: String(liveBookmark.url),
              originalParentId: liveParentId,
              originalIndex: resolvedOriginalIndex,
              targetFolderId: targetFolderAId
            })
          } else {
            const createdNode = await createBookmarkFn({
              parentId: targetFolderAId,
              title: typeof liveBookmark.title === 'string' ? liveBookmark.title : entry.title,
              url: String(liveBookmark.url)
            })
            const createdBookmarkId = normalizeId(createdNode?.id)
            if (!createdBookmarkId) {
              failedCount += 1
              continue
            }

            copiedCount += 1
            let copiedMetadata = false

            const sourceTagRecord = tagIndex?.records?.[entry.id]
            const sourceManualTags = normalizeBookmarkTags(sourceTagRecord?.manualTags)
            const sourceNotes = normalizeBookmarkNotes(sourceTagRecord?.notes)

            if (sourceManualTags.length > 0 || sourceNotes.length > 0) {
              try {
                await setBookmarkManualMetadataFn(
                  {
                    bookmarkId: createdBookmarkId,
                    url: String(liveBookmark.url),
                    title: getDisplayBookmarkTitle(liveBookmark),
                    path: options.targetFolderAPath || ''
                  },
                  {
                    ...(sourceManualTags.length > 0 ? { manualTags: sourceManualTags } : {}),
                    ...(sourceNotes.length > 0 ? { notes: sourceNotes } : {})
                  }
                )
                copiedMetadata = true
                copiedMetadataCount += 1
              } catch {
                copiedMetadata = false
              }
            }

            copiedUndoEntries.push({
              createdBookmarkId,
              sourceBookmarkId: entry.id,
              title: getDisplayBookmarkTitle(liveBookmark),
              url: String(liveBookmark.url),
              targetFolderId: targetFolderAId,
              copiedMetadata
            })
          }
        } catch {
          failedCount += 1
        }
      }

      let dedupedCount = 0
      let dedupedRecycleIds: string[] = []
      let dedupedRecycleSourceMap: Record<string, string> = {}
      let metadataMergeRollback: DuplicateMetadataMergeRollback | null = null
      let metadataMergeSummary: DuplicateMetadataMergeSummary | undefined
      let metadataMergeNotice: string | undefined
      let metadataMergeError: string | undefined
      if (uniqueSharedEntriesInB.length > 0) {
        const dedupeResult = await executeDedupeSharedEntriesInB(
          uniqueSharedEntriesInB,
          options.recycleSource || '文件夹对比去重',
          deps,
          {
            targetFolderAId,
            targetFolderAPath: options.targetFolderAPath || '',
            keepEntriesInA: options.keepEntriesInA
          }
        )
        dedupedCount = dedupeResult.dedupedCount
        skippedCount += dedupeResult.skippedCount
        failedCount += dedupeResult.failedCount
        dedupedRecycleIds = dedupeResult.recycleIds
        dedupedRecycleSourceMap = dedupeResult.dedupedRecycleSourceMap
        metadataMergeRollback = dedupeResult.metadataMergeRollback
        metadataMergeSummary = dedupeResult.metadataMergeSummary
        metadataMergeNotice = dedupeResult.metadataMergeNotice
        metadataMergeError = dedupeResult.metadataMergeError
      }

      const candidateSnapshot = buildFolderCompareUndoSnapshot({
        targetFolderAId,
        targetFolderAPath: options.targetFolderAPath || '',
        sourceFolderBId,
        sourceFolderBPath: options.sourceFolderBPath || '',
        movedEntries: movedUndoEntries,
        copiedEntries: copiedUndoEntries,
        dedupedRecycleIds,
        dedupedRecycleSourceMap,
        metadataMergeRollback,
        createdAt: nowFn()
      })

      return {
        movedCount,
        copiedCount,
        dedupedCount,
        skippedCount,
        failedCount,
        copiedMetadataCount,
        ...(metadataMergeSummary ? { metadataMergeSummary } : {}),
        ...(metadataMergeNotice ? { metadataMergeNotice } : {}),
        ...(metadataMergeError ? { metadataMergeError } : {}),
        undoSnapshot: hasUndoableFolderCompareChanges(candidateSnapshot) ? candidateSnapshot : null
      }
    },
    'folder-compare-merge',
    deps
  )
}

export async function dedupeSharedBookmarksInB(
  options: DedupeSharedBookmarksInBOptions,
  deps: FolderCompareExecutionDeps = {}
): Promise<FolderCompareOperationResult> {
  const targetFolderAId = normalizeId(options.targetFolderAId)
  const sourceFolderBId = normalizeId(options.sourceFolderBId)
  const uniqueEntriesInB = deduplicateEntriesById(options.entriesInB || [])

  if (uniqueEntriesInB.length === 0) {
    return {
      movedCount: 0,
      copiedCount: 0,
      dedupedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      copiedMetadataCount: 0,
      undoSnapshot: null
    }
  }

  if (targetFolderAId && sourceFolderBId && targetFolderAId === sourceFolderBId) {
    return {
      movedCount: 0,
      copiedCount: 0,
      dedupedCount: 0,
      skippedCount: uniqueEntriesInB.length,
      failedCount: 0,
      copiedMetadataCount: 0,
      undoSnapshot: null
    }
  }

  const nowFn = deps.now ?? Date.now

  return await runWithConfiguredSuppression(
    async () => {
      const dedupeResult = await executeDedupeSharedEntriesInB(
        uniqueEntriesInB,
        options.recycleSource || '文件夹对比去重',
        deps,
        {
          targetFolderAId,
          targetFolderAPath: options.targetFolderAPath || '',
          keepEntriesInA: options.keepEntriesInA
        }
      )

      const candidateSnapshot = buildFolderCompareUndoSnapshot({
        targetFolderAId,
        targetFolderAPath: options.targetFolderAPath || '',
        sourceFolderBId,
        sourceFolderBPath: options.sourceFolderBPath || '',
        dedupedRecycleIds: dedupeResult.recycleIds,
        dedupedRecycleSourceMap: dedupeResult.dedupedRecycleSourceMap,
        metadataMergeRollback: dedupeResult.metadataMergeRollback,
        createdAt: nowFn()
      })

      return {
        movedCount: 0,
        copiedCount: 0,
        dedupedCount: dedupeResult.dedupedCount,
        skippedCount: dedupeResult.skippedCount,
        failedCount: dedupeResult.failedCount,
        copiedMetadataCount: 0,
        ...(dedupeResult.metadataMergeSummary ? { metadataMergeSummary: dedupeResult.metadataMergeSummary } : {}),
        ...(dedupeResult.metadataMergeNotice ? { metadataMergeNotice: dedupeResult.metadataMergeNotice } : {}),
        ...(dedupeResult.metadataMergeError ? { metadataMergeError: dedupeResult.metadataMergeError } : {}),
        undoSnapshot: hasUndoableFolderCompareChanges(candidateSnapshot) ? candidateSnapshot : null
      }
    },
    'folder-compare-dedupe',
    deps
  )
}

export async function undoFolderCompareOperation(
  snapshot: FolderCompareUndoSnapshot | null | undefined,
  deps: FolderCompareExecutionDeps = {}
): Promise<FolderCompareUndoResult> {
  if (!hasUndoableFolderCompareChanges(snapshot)) {
    return {
      restoredMovedCount: 0,
      removedCopiedCount: 0,
      restoredDedupedCount: 0,
      restoredCount: 0,
      skippedCount: 0,
      failedCount: 0,
      remainingSnapshot: null
    }
  }

  const activeSnapshot = snapshot!
  const getBookmarkByIdFn = deps.getBookmarkById ?? getBookmarkById
  const getChildrenFn = deps.getChildren ?? getDefaultFolderChildren
  const moveBookmarkFn = deps.moveBookmark ?? moveBookmark
  const removeBookmarkFn = deps.removeBookmark ?? removeBookmark
  const removeBookmarkTagRecordsFn = deps.removeBookmarkTagRecords ?? removeBookmarkTagRecords
  const restoreBatchFn = deps.restoreBookmarksBatchFromRecycle ?? restoreBookmarksBatchFromRecycle

  return await runWithConfiguredSuppression(
    async () => {
      let restoredMovedCount = 0
      let removedCopiedCount = 0
      let restoredDedupedCount = 0
      let skippedCount = 0
      let failedCount = 0

      const failedMovedEntries: FolderCompareMovedUndoEntry[] = []
      const failedCopiedEntries: FolderCompareCopiedUndoEntry[] = []
      let remainingRecycleIds: string[] = []

      const nowFn = deps.now ?? Date.now
      const rollbackMetadataFn = deps.rollbackDuplicateMetadataMerge ?? rollbackDuplicateMetadataMerge
      const canRunMetadataRollback = Boolean(deps.rollbackDuplicateMetadataMerge) || hasChromeLocalStorageSupport()
      let remainingMetadataMergeRollback: DuplicateMetadataMergeRollback | null =
        activeSnapshot.metadataMergeRollback?.groups?.length ? activeSnapshot.metadataMergeRollback : null
      let metadataRollbackError: string | undefined

      let restoredSources: Array<{ oldBookmarkId: string; newBookmarkId: string; title?: string; url?: string }> = []
      if (activeSnapshot.dedupedRecycleIds.length > 0) {
        try {
          const restoreResult = await restoreBatchFn(activeSnapshot.dedupedRecycleIds)
          restoredDedupedCount += restoreResult.restoredCount
          failedCount += restoreResult.failedCount
          remainingRecycleIds = restoreResult.remainingRecycleIds.slice()
          if (Array.isArray(restoreResult.restoredEntries)) {
            restoredSources = restoreResult.restoredEntries.map((entry) => ({
              oldBookmarkId: entry.oldBookmarkId,
              newBookmarkId: entry.newBookmarkId,
              title: entry.title,
              url: entry.url
            }))
          }
        } catch (restoreError) {
          console.warn('[Curator] 文件夹对比撤销从回收站恢复书签失败', restoreError)
          failedCount += activeSnapshot.dedupedRecycleIds.length
          remainingRecycleIds = activeSnapshot.dedupedRecycleIds.slice()
        }
      }

      if (remainingMetadataMergeRollback?.groups?.length && canRunMetadataRollback) {
        const allGroups = remainingMetadataMergeRollback.groups
        const sourceMap = activeSnapshot.dedupedRecycleSourceMap || {}
        const hasFullSourceMap =
          remainingRecycleIds.length === 0 ||
          remainingRecycleIds.every((rid) => Boolean(sourceMap[rid]))
        const stillDeletedSourceIds = new Set(
          remainingRecycleIds.map((rid) => sourceMap[rid]).filter(Boolean)
        )
        const groupsToRollback = hasFullSourceMap
          ? allGroups.filter((group) => !group.sourceIds.some((sourceId) => stillDeletedSourceIds.has(sourceId)))
          : []
        const deferredGroups = hasFullSourceMap
          ? allGroups.filter((group) => group.sourceIds.some((sourceId) => stillDeletedSourceIds.has(sourceId)))
          : allGroups
        if (groupsToRollback.length > 0) {
          try {
            await rollbackMetadataFn(remainingMetadataMergeRollback, {
              keepIds: groupsToRollback.map((group) => group.keepId),
              restoredSources,
              now: nowFn()
            })
            remainingMetadataMergeRollback = deferredGroups.length > 0 ? { groups: deferredGroups } : null
          } catch (rollbackError) {
            console.warn('[Curator] 文件夹对比撤销回滚保留书签元数据失败', rollbackError)
            metadataRollbackError =
              rollbackError instanceof Error && rollbackError.message ? rollbackError.message : '回滚保留书签的标签/笔记/快照失败'
            failedCount += groupsToRollback.length
          }
        }
      }

      if (activeSnapshot.movedEntries.length > 0) {
        const groupedByParent = new Map<
          string,
          Array<{ entry: FolderCompareMovedUndoEntry; order: number }>
        >()

        for (let entryIndex = 0; entryIndex < activeSnapshot.movedEntries.length; entryIndex += 1) {
          const entry = activeSnapshot.movedEntries[entryIndex]
          const parentKey = normalizeId(entry.originalParentId)
          const existingGroup = groupedByParent.get(parentKey)
          if (existingGroup) {
            existingGroup.push({ entry, order: entryIndex })
          } else {
            groupedByParent.set(parentKey, [{ entry, order: entryIndex }])
          }
        }

        for (const [parentId, groupItems] of groupedByParent.entries()) {
          if (!parentId) {
            skippedCount += groupItems.length
            continue
          }

          let currentChildrenLength: number
          try {
            const parentChildren = await getChildrenFn(parentId)
            currentChildrenLength = parentChildren.length
          } catch {
            skippedCount += groupItems.length
            continue
          }

          const sortedGroup = groupItems.slice().sort((leftItem, rightItem) => {
            const indexDiff = leftItem.entry.originalIndex - rightItem.entry.originalIndex
            if (indexDiff !== 0) {
              return indexDiff
            }
            return leftItem.order - rightItem.order
          })

          for (const groupItem of sortedGroup) {
            const entry = groupItem.entry
            try {
              const liveBookmark = await getBookmarkByIdFn(entry.bookmarkId)
              if (
                !liveBookmark ||
                !isBookmarkNode(liveBookmark) ||
                liveBookmark.url !== entry.url ||
                normalizeId(liveBookmark.parentId) !== entry.targetFolderId
              ) {
                skippedCount += 1
                continue
              }

              const clampedIndex = Math.max(
                0,
                Math.min(entry.originalIndex, currentChildrenLength)
              )
              await moveBookmarkFn(entry.bookmarkId, parentId, clampedIndex)
              currentChildrenLength += 1
              restoredMovedCount += 1
            } catch {
              failedCount += 1
              failedMovedEntries.push(entry)
            }
          }
        }
      }

      const copiedBookmarkIdsWithMetadata: string[] = []
      for (const entry of activeSnapshot.copiedEntries) {
        try {
          const liveBookmark = await getBookmarkByIdFn(entry.createdBookmarkId)
          if (
            !liveBookmark ||
            !isBookmarkNode(liveBookmark) ||
            liveBookmark.url !== entry.url ||
            normalizeId(liveBookmark.parentId) !== entry.targetFolderId
          ) {
            skippedCount += 1
            continue
          }

          await removeBookmarkFn(entry.createdBookmarkId)
          removedCopiedCount += 1
          if (entry.copiedMetadata) {
            copiedBookmarkIdsWithMetadata.push(entry.createdBookmarkId)
          }
        } catch {
          failedCount += 1
          failedCopiedEntries.push(entry)
        }
      }

      if (copiedBookmarkIdsWithMetadata.length > 0) {
        try {
          await removeBookmarkTagRecordsFn(copiedBookmarkIdsWithMetadata)
        } catch (cleanupError) {
          console.warn('[Curator] 文件夹对比撤销清理复制副本标签失败', cleanupError)
        }
      }

      const remainingRecycleSourceMap: Record<string, string> = {}
      if (activeSnapshot.dedupedRecycleSourceMap) {
        for (const rid of remainingRecycleIds) {
          if (activeSnapshot.dedupedRecycleSourceMap[rid]) {
            remainingRecycleSourceMap[rid] = activeSnapshot.dedupedRecycleSourceMap[rid]
          }
        }
      }

      const candidateRemainingSnapshot = buildFolderCompareUndoSnapshot({
        targetFolderAId: activeSnapshot.targetFolderAId,
        targetFolderAPath: activeSnapshot.targetFolderAPath,
        sourceFolderBId: activeSnapshot.sourceFolderBId,
        sourceFolderBPath: activeSnapshot.sourceFolderBPath,
        movedEntries: failedMovedEntries,
        copiedEntries: failedCopiedEntries,
        dedupedRecycleIds: remainingRecycleIds,
        dedupedRecycleSourceMap: remainingRecycleSourceMap,
        metadataMergeRollback: remainingMetadataMergeRollback,
        createdAt: activeSnapshot.createdAt
      })

      return {
        restoredMovedCount,
        removedCopiedCount,
        restoredDedupedCount,
        restoredCount: restoredMovedCount + removedCopiedCount + restoredDedupedCount,
        skippedCount,
        failedCount,
        ...(metadataRollbackError ? { metadataRollbackError } : {}),
        remainingSnapshot: hasUndoableFolderCompareChanges(candidateRemainingSnapshot)
          ? candidateRemainingSnapshot
          : null
      }
    },
    'folder-compare-undo',
    deps
  )
}
