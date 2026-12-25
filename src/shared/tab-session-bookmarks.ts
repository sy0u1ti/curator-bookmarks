import { withSuppressedAutoBookmarkMutations } from './auto-mutation-suppression.js'
import {
  appendCleanupFailureToError,
  cleanupEmptyBookmarkFolder,
  confirmProvisionalRootInLock,
  confirmTabSessionsRootClaim,
  findBookmarkNodeInTreeById,
  readBookmarkTreeForSessions,
  registerOrJoinProvisionalRootInLock,
  releaseProvisionalClaimWithoutDeleting,
  rollbackProvisionalRootClaimInLock,
  rollbackTabSessionsRootClaim,
  withTabSessionsRootLock,
  type CleanupFailureDetail,
  type EmptyFolderCleanupStatus,
  type ProvisionalRootClaim
} from './tab-session-root-coordinator.js'

export {
  appendCleanupFailureToError,
  confirmTabSessionsRootClaim,
  releaseProvisionalClaimWithoutDeleting,
  rollbackTabSessionsRootClaim,
  type ProvisionalRootClaim
}

export interface SaveableTabLike {
  id?: number
  title?: string
  url?: string
  pinned?: boolean
  groupId?: number
}

export interface TabGroupLike {
  id: number
  title?: string
  color?: string
}

export interface TabSessionBookmarkNode {
  id?: string
  parentId?: string
  index?: number
  title?: string
  url?: string
  dateAdded?: number
  children?: readonly TabSessionBookmarkNode[]
}

interface SavedTabSessionTab {
  id: string
  title: string
  url: string
  domain: string
}

interface SavedTabSessionGroup {
  id: string
  title: string
  tabs: Array<{ id: string; title: string; url: string; domain: string }>
}

export interface SavedTabSessionSummary {
  folderId: string
  title: string
  parentId: string
  folderPath: string
  inSnapshotRoot: boolean
  dateAdded: number
  totalTabCount: number
  groupCount: number
  groups: SavedTabSessionGroup[]
  ungroupedTabs: Array<{ id: string; title: string; url: string; domain: string }>
}

interface RestoredTabSessionGroupResult {
  title: string
  openedCount: number
  grouped: boolean
  tabIds: number[]
}

export interface RestoreTabSessionFolderResult {
  openedCount: number
  failedCount?: number
  truncatedCount: number
  tabIds: number[]
  ungroupedOpenedCount: number
  ungroupedGrouped: boolean
  groups: RestoredTabSessionGroupResult[]
}

export interface LocatedTabSessionFolder {
  node: TabSessionBookmarkNode
  parentId: string
  index?: number
}

interface DeletedTabSessionBookmarkNode {
  kind: 'bookmark'
  title: string
  url: string
}

interface DeletedTabSessionFolderNode {
  kind: 'folder'
  title: string
  children: DeletedTabSessionChildNode[]
}

type DeletedTabSessionChildNode =
  | DeletedTabSessionBookmarkNode
  | DeletedTabSessionFolderNode

export interface DeletedTabSessionSubtreeSnapshot {
  folderId: string
  title: string
  parentId: string
  index?: number
  inSnapshotRoot: boolean
  bookmarkCount: number
  subfolderCount: number
  children: DeletedTabSessionChildNode[]
}

export interface RestoreDeletedTabSessionSubtreeDeps {
  createBookmark: (details: {
    parentId?: string
    index?: number
    title: string
    url?: string
  }) => Promise<{ id: string; title?: string }>
  getBookmarkTree: () => Promise<readonly TabSessionBookmarkNode[]>
  removeBookmark?: (folderId: string) => Promise<void>
  removeBookmarkTree?: (folderId: string) => Promise<void>
}

export interface RestoreDeletedTabSessionSubtreeResult {
  folderId: string
  parentId: string
  usedFallbackParent: boolean
  restoredBookmarkCount: number
  restoredSubfolderCount: number
  failedBookmarkCount: number
  failedSubfolderCount: number
}

export const DEFAULT_MAX_FOLDER_OPEN_TABS = 25
export const TAB_SESSIONS_ROOT_FOLDER_TITLE = '标签页快照'

const OTHER_BOOKMARKS_FOLDER_ID = '2'
const BOOKMARKS_BAR_FOLDER_ID = '1'
const TIMESTAMPED_TAB_SESSION_PATTERN =
  /^(?:标签页快照|窗口快照)\s+\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?:[ T_]\d{1,2}:\d{2}(?::\d{2})?)?/

export interface SaveWindowTabsDeps {
  /** Reports the folder created for this session, never the shared root. */
  onSessionFolderCreated?: (folderId: string) => void
  createBookmark: (details: {
    parentId?: string
    title: string
    url?: string
  }) => Promise<{ id: string; title?: string }>
  removeBookmark?: (bookmarkId: string) => Promise<unknown>
  getBookmarkTree?: () => Promise<readonly TabSessionBookmarkNode[]>
}

interface ResolvedTabSessionsRootFolder {
  folderId: string
  created: boolean
  folderTitle: string
}

export interface OpenFolderTabsDeps {
  createTab: (options: { url: string; active: boolean }) => Promise<{ id?: number }>
  groupTabs?: (options: { tabIds: number[] }) => Promise<number>
  updateTabGroup?: (groupId: number, options: { title?: string }) => Promise<unknown>
}

function parseHttpUrl(url: string | undefined): URL | null {
  const trimmedUrl = String(url ?? '').trim()
  if (!trimmedUrl) {
    return null
  }
  try {
    const parsedUrl = new URL(trimmedUrl)
    if (
      (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:') &&
      Boolean(parsedUrl.hostname)
    ) {
      return parsedUrl
    }
    return null
  } catch {
    return null
  }
}

export function isSaveableTabUrl(url: string | undefined): boolean {
  return parseHttpUrl(url) !== null
}

export function collectSaveableWindowTabs(
  tabs: SaveableTabLike[]
): Array<{ title: string; url: string }> {
  if (!Array.isArray(tabs) || tabs.length === 0) {
    return []
  }

  const seenUrls = new Set<string>()
  const collectedTabs: Array<{ title: string; url: string }> = []

  for (const tab of tabs) {
    const parsedUrl = parseHttpUrl(tab?.url)
    if (!parsedUrl) {
      continue
    }

    const normalizedUrl = parsedUrl.href
    if (seenUrls.has(normalizedUrl)) {
      continue
    }
    seenUrls.add(normalizedUrl)

    const trimmedTitle = String(tab?.title ?? '').trim()
    collectedTabs.push({
      title: trimmedTitle || parsedUrl.hostname || normalizedUrl,
      url: normalizedUrl
    })
  }

  return collectedTabs
}

interface NormalizedSaveableTab {
  title: string
  url: string
  groupId?: number
}

function collectNormalizedSaveableTabs(
  tabs: SaveableTabLike[]
): NormalizedSaveableTab[] {
  if (!Array.isArray(tabs) || tabs.length === 0) {
    return []
  }

  const seenUrls = new Set<string>()
  const collectedTabs: NormalizedSaveableTab[] = []

  for (const tab of tabs) {
    const parsedUrl = parseHttpUrl(tab?.url)
    if (!parsedUrl) {
      continue
    }

    const normalizedUrl = parsedUrl.href
    if (seenUrls.has(normalizedUrl)) {
      continue
    }
    seenUrls.add(normalizedUrl)

    const trimmedTitle = String(tab?.title ?? '').trim()
    const resolvedGroupId =
      typeof tab?.groupId === 'number' && Number.isFinite(tab.groupId) && tab.groupId >= 0
        ? tab.groupId
        : undefined

    collectedTabs.push({
      title: trimmedTitle || parsedUrl.hostname || normalizedUrl,
      url: normalizedUrl,
      groupId: resolvedGroupId
    })
  }

  return collectedTabs
}

export function buildTabSessionFolderTitle(date?: Date, prefix?: string): string {
  const effectiveDate = date instanceof Date && !Number.isNaN(date.getTime())
    ? date
    : new Date()
  const resolvedPrefix = typeof prefix === 'string' && prefix.trim()
    ? prefix.trim()
    : TAB_SESSIONS_ROOT_FOLDER_TITLE
  const year = String(effectiveDate.getFullYear())
  const month = String(effectiveDate.getMonth() + 1).padStart(2, '0')
  const day = String(effectiveDate.getDate()).padStart(2, '0')
  const hours = String(effectiveDate.getHours()).padStart(2, '0')
  const minutes = String(effectiveDate.getMinutes()).padStart(2, '0')
  return `${resolvedPrefix} ${year}-${month}-${day} ${hours}:${minutes}`
}

function isTabSessionsRootFolderTitle(title: string | undefined): boolean {
  return String(title ?? '').normalize('NFKC').trim() === TAB_SESSIONS_ROOT_FOLDER_TITLE
}

function isTimestampedTabSessionTitle(title: string | undefined): boolean {
  const normalizedTitle = String(title ?? '').normalize('NFKC').trim()
  return TIMESTAMPED_TAB_SESSION_PATTERN.test(normalizedTitle)
}

function toSavedTabSessionTab(node: TabSessionBookmarkNode): SavedTabSessionTab | null {
  const parsedUrl = parseHttpUrl(node?.url)
  if (!parsedUrl) {
    return null
  }
  const trimmedTitle = String(node.title ?? '').trim()
  return {
    id: String(node.id ?? ''),
    title: trimmedTitle || parsedUrl.hostname || parsedUrl.href,
    url: parsedUrl.href,
    domain: parsedUrl.hostname.toLowerCase()
  }
}

function collectGroupSubfolderTabs(node: TabSessionBookmarkNode): SavedTabSessionTab[] {
  const collected: SavedTabSessionTab[] = []
  const children = Array.isArray(node.children) ? node.children : []
  for (const child of children) {
    if (!child || typeof child !== 'object') {
      continue
    }
    if (child.url) {
      const tabEntry = toSavedTabSessionTab(child)
      if (tabEntry) {
        collected.push(tabEntry)
      }
    } else if (Array.isArray(child.children)) {
      collected.push(...collectGroupSubfolderTabs(child))
    }
  }
  return collected
}

export function collectSavedTabSessions(
  tree: readonly TabSessionBookmarkNode[]
): SavedTabSessionSummary[] {
  if (!Array.isArray(tree) || tree.length === 0) {
    return []
  }

  const sessions: SavedTabSessionSummary[] = []
  const seenFolderKeys = new Set<string>()

  function traverse(
    node: TabSessionBookmarkNode,
    parentId: string,
    parentPath: string,
    parentIsSnapshotRoot: boolean
  ): void {
    if (!node || typeof node !== 'object' || node.url) {
      return
    }

    const nodeId = String(node.id ?? '').trim()
    const trimmedTitle = String(node.title ?? '').trim()
    const isSyntheticRoot =
      nodeId === '0' || (!trimmedTitle && !parentPath && !parentIsSnapshotRoot)
    const currentPath = isSyntheticRoot
      ? ''
      : parentPath
        ? `${parentPath} / ${trimmedTitle || '未命名文件夹'}`
        : trimmedTitle || '未命名文件夹'

    const children = Array.isArray(node.children) ? node.children : []

    if (!isSyntheticRoot && !parentIsSnapshotRoot && isTabSessionsRootFolderTitle(trimmedTitle)) {
      for (const child of children) {
        if (child && !child.url) {
          traverse(child, nodeId, currentPath, true)
        }
      }
      return
    }

    const isSessionCandidate =
      !isSyntheticRoot &&
      (parentIsSnapshotRoot || isTimestampedTabSessionTitle(trimmedTitle))

    if (isSessionCandidate) {
      const ungroupedTabs: SavedTabSessionTab[] = []
      const groups: SavedTabSessionGroup[] = []

      for (const child of children) {
        if (!child || typeof child !== 'object') {
          continue
        }
        if (child.url) {
          const tabEntry = toSavedTabSessionTab(child)
          if (tabEntry) {
            ungroupedTabs.push(tabEntry)
          }
          continue
        }
        if (Array.isArray(child.children)) {
          const groupTabs = collectGroupSubfolderTabs(child)
          if (groupTabs.length > 0) {
            groups.push({
              id: String(child.id ?? ''),
              title: String(child.title ?? '').trim() || '未命名分组',
              tabs: groupTabs
            })
          }
        }
      }

      const groupTabCount = groups.reduce((total, group) => total + group.tabs.length, 0)
      const totalTabCount = ungroupedTabs.length + groupTabCount

      if (totalTabCount > 0) {
        const dedupeKey = nodeId || `${parentId}::${currentPath}`
        if (!seenFolderKeys.has(dedupeKey)) {
          seenFolderKeys.add(dedupeKey)
          const resolvedDateAdded =
            typeof node.dateAdded === 'number' && Number.isFinite(node.dateAdded)
              ? node.dateAdded
              : 0
          const resolvedParentId = String(node.parentId || parentId || '').trim()

          sessions.push({
            folderId: nodeId,
            title: trimmedTitle || TAB_SESSIONS_ROOT_FOLDER_TITLE,
            parentId: resolvedParentId,
            folderPath: currentPath,
            inSnapshotRoot: parentIsSnapshotRoot,
            dateAdded: resolvedDateAdded,
            totalTabCount,
            groupCount: groups.length,
            groups,
            ungroupedTabs
          })
        }
        return
      }
    }

    for (const child of children) {
      if (child && !child.url) {
        traverse(child, nodeId, currentPath, false)
      }
    }
  }

  for (const rootNode of tree) {
    traverse(rootNode, '', '', false)
  }

  sessions.sort((left, right) => {
    if (right.dateAdded !== left.dateAdded) {
      return right.dateAdded - left.dateAdded
    }
    return (
      right.title.localeCompare(left.title, 'zh-CN') ||
      right.folderId.localeCompare(left.folderId)
    )
  })

  return sessions
}

export interface FindTabSessionsRootOptions {
  excludeFolderId?: string
}

async function resolveOrCreateTabSessionsRootFolder(
  tree: readonly TabSessionBookmarkNode[],
  createBookmark: SaveWindowTabsDeps['createBookmark'],
  options: FindTabSessionsRootOptions = {},
  suppressAutoMutations = true
): Promise<ResolvedTabSessionsRootFolder> {
  let preferredRoot: { id: string; title: string } | null = null
  let bookmarksBarRoot: { id: string; title: string } | null = null
  let firstMatchingRoot: { id: string; title: string } | null = null
  let hasOtherBookmarks = false
  let hasBookmarksBar = false
  const excludedFolderId = String(options.excludeFolderId ?? '').trim()

  const topLevelContainers: TabSessionBookmarkNode[] = []
  if (Array.isArray(tree)) {
    for (const rootNode of tree) {
      if (!rootNode || typeof rootNode !== 'object' || rootNode.url) {
        continue
      }
      const rootId = String(rootNode.id ?? '').trim()
      const isSyntheticRoot =
        rootId === '0' || (!rootId && !String(rootNode.title ?? '').trim())
      if (isSyntheticRoot && Array.isArray(rootNode.children)) {
        for (const child of rootNode.children) {
          if (child && typeof child === 'object' && !child.url) {
            topLevelContainers.push(child)
          }
        }
      } else {
        topLevelContainers.push(rootNode)
      }
    }
  }

  for (const container of topLevelContainers) {
    const containerId = String(container.id ?? '').trim()
    if (containerId === OTHER_BOOKMARKS_FOLDER_ID) {
      hasOtherBookmarks = true
    } else if (containerId === BOOKMARKS_BAR_FOLDER_ID) {
      hasBookmarksBar = true
    }

    if (!Array.isArray(container.children)) {
      continue
    }
    for (const child of container.children) {
      if (!child || typeof child !== 'object' || child.url) {
        continue
      }
      const childId = String(child.id ?? '').trim()
      if (
        !childId ||
        childId === '0' ||
        (excludedFolderId && childId === excludedFolderId) ||
        !isTabSessionsRootFolderTitle(child.title)
      ) {
        continue
      }
      const childTitle = String(child.title ?? '').trim() || TAB_SESSIONS_ROOT_FOLDER_TITLE
      if (containerId === OTHER_BOOKMARKS_FOLDER_ID) {
        if (!preferredRoot) {
          preferredRoot = { id: childId, title: childTitle }
        }
      } else if (containerId === BOOKMARKS_BAR_FOLDER_ID) {
        if (!bookmarksBarRoot) {
          bookmarksBarRoot = { id: childId, title: childTitle }
        }
      } else if (!firstMatchingRoot) {
        firstMatchingRoot = { id: childId, title: childTitle }
      }
    }
  }

  const existingRoot = preferredRoot || bookmarksBarRoot || firstMatchingRoot
  if (existingRoot) {
    return {
      folderId: existingRoot.id,
      created: false,
      folderTitle: existingRoot.title
    }
  }

  const primaryParentId = hasOtherBookmarks
    ? OTHER_BOOKMARKS_FOLDER_ID
    : hasBookmarksBar
      ? BOOKMARKS_BAR_FOLDER_ID
      : OTHER_BOOKMARKS_FOLDER_ID
  const fallbackParentId =
    primaryParentId === OTHER_BOOKMARKS_FOLDER_ID && (hasBookmarksBar || !hasOtherBookmarks)
      ? BOOKMARKS_BAR_FOLDER_ID
      : undefined

  const createRoot = async (): Promise<ResolvedTabSessionsRootFolder> => {
    try {
      const createdFolder = await createBookmark({
        parentId: primaryParentId,
        title: TAB_SESSIONS_ROOT_FOLDER_TITLE
      })
      return {
        folderId: String(createdFolder.id),
        created: true,
        folderTitle: createdFolder.title?.trim() || TAB_SESSIONS_ROOT_FOLDER_TITLE
      }
    } catch (primaryError) {
      if (!fallbackParentId) {
        throw primaryError
      }
      const fallbackFolder = await createBookmark({
        parentId: fallbackParentId,
        title: TAB_SESSIONS_ROOT_FOLDER_TITLE
      })
      return {
        folderId: String(fallbackFolder.id),
        created: true,
        folderTitle: fallbackFolder.title?.trim() || TAB_SESSIONS_ROOT_FOLDER_TITLE
      }
    }
  }

  if (!suppressAutoMutations) {
    return createRoot()
  }
  return withSuppressedAutoBookmarkMutations(createRoot, { reason: 'tab-session-root-create' })
}

export async function findOrCreateTabSessionsRootFolder(
  tree: readonly TabSessionBookmarkNode[],
  createBookmark: SaveWindowTabsDeps['createBookmark'],
  options: FindTabSessionsRootOptions = {}
): Promise<string> {
  const resolved = await resolveOrCreateTabSessionsRootFolder(tree, createBookmark, options, true)
  return resolved.folderId
}

export async function moveSessionFolderIntoSessionsRoot(
  options: {
    folderId: string
    currentParentId?: string
  },
  deps: {
    getBookmarkTree: () => Promise<readonly TabSessionBookmarkNode[]>
    createBookmark: SaveWindowTabsDeps['createBookmark']
    moveBookmark: (bookmarkId: string, parentId: string) => Promise<unknown>
    removeBookmark?: SaveWindowTabsDeps['removeBookmark']
  }
): Promise<boolean> {
  const folderId = String(options.folderId ?? '').trim()
  const currentParentId = String(options.currentParentId ?? '').trim()
  if (!folderId) return false

  return withTabSessionsRootLock(async () => {
    const latestTree = await readBookmarkTreeForSessions(deps)
    const rootResolution = await resolveOrCreateTabSessionsRootFolder(
      latestTree,
      deps.createBookmark,
      { excludeFolderId: folderId },
      false
    )
    const provisionalClaim = await registerOrJoinProvisionalRootInLock(
      rootResolution.folderId,
      rootResolution.folderTitle,
      rootResolution.created,
      latestTree
    )

    if (
      rootResolution.folderId &&
      rootResolution.folderId !== folderId &&
      rootResolution.folderId !== currentParentId
    ) {
      try {
        await deps.moveBookmark(folderId, rootResolution.folderId)
        await confirmProvisionalRootInLock(rootResolution.folderId, provisionalClaim?.claimId)
        return true
      } catch (moveError) {
        if (provisionalClaim) {
          const cleanup = await rollbackProvisionalRootClaimInLock(provisionalClaim, deps)
          if (cleanup.status === 'failed') {
            throw appendCleanupFailureToError(moveError, [
              { title: cleanup.folderTitle, error: cleanup.error }
            ])
          }
        }
        throw moveError
      }
    }

    if (rootResolution.folderId && rootResolution.folderId !== folderId) {
      await confirmProvisionalRootInLock(rootResolution.folderId, provisionalClaim?.claimId)
    }
    return false
  })
}

export async function acquireTabSessionsRootForRecycleRestore(
  options: {
    expectedParentId?: string
    sessionTitle: string
    destinationIndex?: number
    reusableProgress?: { parentId: string; rootFolderId: string } | null
  },
  deps: {
    getBookmarkTree: () => Promise<readonly TabSessionBookmarkNode[]>
    createBookmark: SaveWindowTabsDeps['createBookmark']
    removeBookmark?: (bookmarkId: string) => Promise<unknown>
  }
): Promise<{
  tree: chrome.bookmarks.BookmarkTreeNode[]
  parent: chrome.bookmarks.BookmarkTreeNode
  restoredRoot: chrome.bookmarks.BookmarkTreeNode
  reusedRoot: boolean
  provisionalClaim: ProvisionalRootClaim | null
}> {
  const normalizedExpected = String(options.expectedParentId ?? '').trim()
  const sessionTitle = options.sessionTitle.trim() || '未命名文件夹'

  return withTabSessionsRootLock(async () => {
    let latestTree = await readBookmarkTreeForSessions(deps)
    let rootId = ''
    let rootTitle = TAB_SESSIONS_ROOT_FOLDER_TITLE
    let createdRootNow = false
    let usedOriginalParent = false

    const existingExpected =
      normalizedExpected && normalizedExpected !== '0'
        ? findBookmarkNodeInTreeById(latestTree, normalizedExpected)
        : null
    if (existingExpected && !existingExpected.url) {
      rootId = normalizedExpected
      rootTitle = existingExpected.title?.trim() || TAB_SESSIONS_ROOT_FOLDER_TITLE
      createdRootNow = false
      usedOriginalParent = true
    } else {
      const rootRes = await resolveOrCreateTabSessionsRootFolder(
        latestTree,
        deps.createBookmark,
        {},
        false
      )
      rootId = rootRes.folderId
      rootTitle = rootRes.folderTitle
      createdRootNow = rootRes.created
    }

    let activeClaim = await registerOrJoinProvisionalRootInLock(
      rootId,
      rootTitle,
      createdRootNow,
      latestTree
    )

    const parentNode = findBookmarkNodeInTreeById(latestTree, rootId)
    if (options.reusableProgress && options.reusableProgress.parentId === rootId) {
      const existingSession = findBookmarkNodeInTreeById(
        latestTree,
        options.reusableProgress.rootFolderId
      )
      if (existingSession && !existingSession.url && String(existingSession.parentId ?? '') === rootId) {
        return {
          tree: latestTree as chrome.bookmarks.BookmarkTreeNode[],
          parent: (parentNode ?? {
            id: rootId,
            title: rootTitle,
            syncing: false
          }) as chrome.bookmarks.BookmarkTreeNode,
          restoredRoot: existingSession as chrome.bookmarks.BookmarkTreeNode,
          reusedRoot: true,
          provisionalClaim: activeClaim
        }
      }
    }

    const destinationIndex =
      usedOriginalParent && Number.isFinite(options.destinationIndex)
        ? Math.max(0, Math.min(Math.trunc(options.destinationIndex!), parentNode?.children?.length || 0))
        : undefined

    let createdSession: { id: string; title?: string } | undefined
    try {
      createdSession = await deps.createBookmark({
        parentId: rootId,
        title: sessionTitle,
        ...(destinationIndex !== undefined ? { index: destinationIndex } : {})
      })
    } catch (initialError) {
      let effectiveError: unknown = initialError
      let retried = false
      const retryTree = await readBookmarkTreeForSessions(deps).catch(() => null)
      if (retryTree && !findBookmarkNodeInTreeById(retryTree, rootId)) {
        if (activeClaim) {
          await rollbackProvisionalRootClaimInLock(activeClaim, deps).catch(() => undefined)
          activeClaim = null
        }
        try {
          const retryRoot = await resolveOrCreateTabSessionsRootFolder(
            retryTree,
            deps.createBookmark,
            {},
            false
          )
          rootId = retryRoot.folderId
          rootTitle = retryRoot.folderTitle
          createdRootNow = retryRoot.created
          latestTree = retryTree
          activeClaim = await registerOrJoinProvisionalRootInLock(
            rootId,
            rootTitle,
            createdRootNow,
            retryTree
          )
          createdSession = await deps.createBookmark({
            parentId: rootId,
            title: sessionTitle
          })
          retried = true
        } catch (retryError) {
          effectiveError = retryError
        }
      }
      if (!retried) {
        if (activeClaim) {
          const rootCleanup = await rollbackProvisionalRootClaimInLock(activeClaim, deps)
          if (rootCleanup.status === 'failed') {
            throw appendCleanupFailureToError(effectiveError, [
              { title: rootCleanup.folderTitle, error: rootCleanup.error }
            ])
          }
        }
        throw effectiveError
      }
    }

    const finalParentNode = findBookmarkNodeInTreeById(latestTree, rootId)
    return {
      tree: latestTree as chrome.bookmarks.BookmarkTreeNode[],
      parent: (finalParentNode ?? {
        id: rootId,
        title: rootTitle,
        syncing: false
      }) as chrome.bookmarks.BookmarkTreeNode,
      restoredRoot: createdSession as chrome.bookmarks.BookmarkTreeNode,
      reusedRoot: false,
      provisionalClaim: activeClaim
    }
  })
}

export async function ensureTabSessionsRootForRecycleRestore(
  expectedParentId: string | undefined,
  deps: {
    getBookmarkTree: () => Promise<readonly TabSessionBookmarkNode[]>
    createBookmark: SaveWindowTabsDeps['createBookmark']
  }
): Promise<{
  parentId: string
  replacedParentId: boolean
  provisionalClaim: ProvisionalRootClaim | null
}> {
  const normalizedExpected = String(expectedParentId ?? '').trim()
  return withTabSessionsRootLock(async () => {
    const latestTree = await readBookmarkTreeForSessions(deps)
    if (normalizedExpected && normalizedExpected !== '0') {
      const existing = findBookmarkNodeInTreeById(latestTree, normalizedExpected)
      if (existing && !existing.url) {
        const provisionalClaim = await registerOrJoinProvisionalRootInLock(
          normalizedExpected,
          existing.title?.trim() || TAB_SESSIONS_ROOT_FOLDER_TITLE,
          false,
          latestTree
        )
        return {
          parentId: normalizedExpected,
          replacedParentId: false,
          provisionalClaim
        }
      }
    }
    const rootResolution = await resolveOrCreateTabSessionsRootFolder(
      latestTree,
      deps.createBookmark,
      {},
      false
    )
    const provisionalClaim = await registerOrJoinProvisionalRootInLock(
      rootResolution.folderId,
      rootResolution.folderTitle,
      rootResolution.created,
      latestTree
    )
    return {
      parentId: rootResolution.folderId,
      replacedParentId: true,
      provisionalClaim
    }
  })
}

export async function saveWindowTabsToFolder(
  options: {
    tabs: SaveableTabLike[]
    parentId?: string
    useTabSessionsRoot?: boolean
    folderTitle?: string
    date?: Date
    tabGroups?: readonly TabGroupLike[]
  },
  deps: SaveWindowTabsDeps
): Promise<{
  folderId: string
  folderTitle: string
  savedCount: number
  skippedCount: number
  groupCount?: number
}> {
  const inputTabs = Array.isArray(options.tabs) ? options.tabs : []
  const saveableTabs = collectNormalizedSaveableTabs(inputTabs)

  if (saveableTabs.length === 0) {
    throw new Error('当前窗口没有可保存的网页标签页。')
  }

  const resolvedFolderTitle = options.folderTitle?.trim() || buildTabSessionFolderTitle(options.date)
  const explicitParentId = String(options.parentId ?? '').trim()

  return withSuppressedAutoBookmarkMutations(
    async () => {
      let provisionalRootClaim: ProvisionalRootClaim | null = null
      let resolvedRootFolderId = ''
      let resolvedRootFolderTitle = TAB_SESSIONS_ROOT_FOLDER_TITLE
      let createdSessionFolder: { id: string; title: string } | null = null
      let savedBookmarkCount = 0
      const emptySubfolders: Array<{ id: string; title: string }> = []

      try {
        let createdFolder: { id: string; title?: string }
        if (!explicitParentId && options.useTabSessionsRoot) {
          const acquired = await withTabSessionsRootLock(async () => {
            const latestTree = await readBookmarkTreeForSessions(deps)
            let rootResolution = await resolveOrCreateTabSessionsRootFolder(
              latestTree,
              deps.createBookmark,
              {},
              false
            )
            let activeClaim = await registerOrJoinProvisionalRootInLock(
              rootResolution.folderId,
              rootResolution.folderTitle,
              rootResolution.created,
              latestTree
            )
            let sessionFolder: { id: string; title?: string }
            try {
              sessionFolder = await deps.createBookmark({
                parentId: rootResolution.folderId,
                title: resolvedFolderTitle
              })
            } catch (initialError) {
              let effectiveError: unknown = initialError
              let retried = false
              if (!rootResolution.created) {
                const retryTree = await readBookmarkTreeForSessions(deps).catch(() => null)
                if (retryTree && !findBookmarkNodeInTreeById(retryTree, rootResolution.folderId)) {
                  if (activeClaim) {
                    await rollbackProvisionalRootClaimInLock(activeClaim, deps).catch(() => undefined)
                    activeClaim = null
                  }
                  try {
                    rootResolution = await resolveOrCreateTabSessionsRootFolder(
                      retryTree,
                      deps.createBookmark,
                      {},
                      false
                    )
                    activeClaim = await registerOrJoinProvisionalRootInLock(
                      rootResolution.folderId,
                      rootResolution.folderTitle,
                      rootResolution.created,
                      retryTree
                    )
                    sessionFolder = await deps.createBookmark({
                      parentId: rootResolution.folderId,
                      title: resolvedFolderTitle
                    })
                    retried = true
                  } catch (retryError) {
                    effectiveError = retryError
                  }
                }
              }
              if (!retried) {
                if (activeClaim) {
                  const rootCleanup = await rollbackProvisionalRootClaimInLock(activeClaim, deps)
                  if (rootCleanup.status === 'failed') {
                    throw appendCleanupFailureToError(effectiveError, [
                      { title: rootCleanup.folderTitle, error: rootCleanup.error }
                    ])
                  }
                }
                throw effectiveError
              }
            }
            return {
              rootFolderId: rootResolution.folderId,
              rootFolderTitle: rootResolution.folderTitle,
              provisionalClaim: activeClaim,
              sessionFolder: sessionFolder!
            }
          })
          resolvedRootFolderId = acquired.rootFolderId
          resolvedRootFolderTitle = acquired.rootFolderTitle
          provisionalRootClaim = acquired.provisionalClaim
          createdFolder = acquired.sessionFolder
        } else {
          const folderCreateDetails: { parentId?: string; title: string } = {
            title: resolvedFolderTitle
          }
          if (explicitParentId) {
            folderCreateDetails.parentId = explicitParentId
          }
          createdFolder = await deps.createBookmark(folderCreateDetails)
        }

        const sessionFolderTitle = createdFolder.title?.trim() || resolvedFolderTitle
        createdSessionFolder = { id: createdFolder.id, title: sessionFolderTitle }
        deps.onSessionFolderCreated?.(createdFolder.id)
        const hasGroupedTabs = saveableTabs.some((tab) => typeof tab.groupId === 'number')

        if (!hasGroupedTabs) {
          for (const tab of saveableTabs) {
            await deps.createBookmark({
              parentId: createdFolder.id,
              title: tab.title,
              url: tab.url
            })
            savedBookmarkCount += 1
          }

          await confirmTabSessionsRootClaim(
            provisionalRootClaim,
            resolvedRootFolderId,
            resolvedRootFolderTitle
          )
          return {
            folderId: createdFolder.id,
            folderTitle: sessionFolderTitle,
            savedCount: saveableTabs.length,
            skippedCount: inputTabs.length - saveableTabs.length
          }
        }

        const ungroupedTabs: NormalizedSaveableTab[] = []
        const groupedBuckets = new Map<number, NormalizedSaveableTab[]>()
        for (const tab of saveableTabs) {
          if (typeof tab.groupId !== 'number') {
            ungroupedTabs.push(tab)
            continue
          }
          const existingBucket = groupedBuckets.get(tab.groupId)
          if (existingBucket) {
            existingBucket.push(tab)
          } else {
            groupedBuckets.set(tab.groupId, [tab])
          }
        }

        for (const tab of ungroupedTabs) {
          await deps.createBookmark({
            parentId: createdFolder.id,
            title: tab.title,
            url: tab.url
          })
          savedBookmarkCount += 1
        }

        const groupMetaById = new Map<number, TabGroupLike>()
        const orderedGroupIds: number[] = []
        const seenGroupIds = new Set<number>()

        for (const group of options.tabGroups ?? []) {
          if (typeof group?.id !== 'number' || !Number.isFinite(group.id)) {
            continue
          }
          groupMetaById.set(group.id, group)
          if (groupedBuckets.has(group.id) && !seenGroupIds.has(group.id)) {
            seenGroupIds.add(group.id)
            orderedGroupIds.push(group.id)
          }
        }

        for (const groupId of groupedBuckets.keys()) {
          if (!seenGroupIds.has(groupId)) {
            seenGroupIds.add(groupId)
            orderedGroupIds.push(groupId)
          }
        }

        const unnamedGroupCount = orderedGroupIds.filter(
          (groupId) => !String(groupMetaById.get(groupId)?.title ?? '').trim()
        ).length
        let unnamedGroupIndex = 0

        for (const groupId of orderedGroupIds) {
          const bucketTabs = groupedBuckets.get(groupId) ?? []
          if (bucketTabs.length === 0) {
            continue
          }
          const rawGroupTitle = String(groupMetaById.get(groupId)?.title ?? '').trim()
          let groupTitle = rawGroupTitle
          if (!groupTitle) {
            unnamedGroupIndex += 1
            groupTitle =
              unnamedGroupCount > 1 ? `未命名分组 ${unnamedGroupIndex}` : '未命名分组'
          }
          const createdGroupFolder = await deps.createBookmark({
            parentId: createdFolder.id,
            title: groupTitle
          })
          const resolvedGroupTitle = createdGroupFolder.title?.trim() || groupTitle
          let groupSavedCount = 0
          try {
            for (const tab of bucketTabs) {
              await deps.createBookmark({
                parentId: createdGroupFolder.id,
                title: tab.title,
                url: tab.url
              })
              groupSavedCount += 1
              savedBookmarkCount += 1
            }
          } catch (error) {
            if (groupSavedCount === 0) {
              emptySubfolders.push({ id: createdGroupFolder.id, title: resolvedGroupTitle })
            }
            throw error
          }
        }

        await confirmTabSessionsRootClaim(
          provisionalRootClaim,
          resolvedRootFolderId,
          resolvedRootFolderTitle
        )
        return {
          folderId: createdFolder.id,
          folderTitle: sessionFolderTitle,
          savedCount: saveableTabs.length,
          skippedCount: inputTabs.length - saveableTabs.length,
          groupCount: orderedGroupIds.length
        }
      } catch (error) {
        const failedCleanups: CleanupFailureDetail[] = []
        const cleanedSubfolderIds: string[] = []
        let failedSubfolderCount = 0
        let nonEmptySubfolderCount = 0

        for (const emptySubfolder of emptySubfolders) {
          const cleanup = await cleanupEmptyBookmarkFolder(
            emptySubfolder.id,
            emptySubfolder.title,
            deps,
            { liveTreeAnchorIds: [createdSessionFolder?.id, provisionalRootClaim?.folderId] }
          )
          if (cleanup.status === 'cleaned') {
            cleanedSubfolderIds.push(emptySubfolder.id)
          } else if (cleanup.status === 'non-empty') {
            nonEmptySubfolderCount += 1
          } else {
            failedSubfolderCount += 1
            failedCleanups.push({ title: cleanup.folderTitle, error: cleanup.error })
          }
        }

        if (savedBookmarkCount > 0) {
          await confirmTabSessionsRootClaim(
            provisionalRootClaim,
            resolvedRootFolderId,
            resolvedRootFolderTitle
          )
        } else {
          let sessionStatus: EmptyFolderCleanupStatus = 'cleaned'
          if (createdSessionFolder) {
            if (nonEmptySubfolderCount > 0) {
              sessionStatus = 'non-empty'
            } else if (failedSubfolderCount > 0) {
              sessionStatus = 'failed'
              console.warn(
                `[Curator] 因分组空目录未能清理，保留残留会话空目录「${createdSessionFolder.title}」`
              )
              failedCleanups.push({ title: createdSessionFolder.title })
            } else {
              const cleanup = await cleanupEmptyBookmarkFolder(
                createdSessionFolder.id,
                createdSessionFolder.title,
                deps,
                {
                  liveTreeAnchorIds: [provisionalRootClaim?.folderId],
                  ignoreRemovedChildIds: cleanedSubfolderIds
                }
              )
              sessionStatus = cleanup.status
              if (cleanup.status === 'failed') {
                failedCleanups.push({ title: cleanup.folderTitle, error: cleanup.error })
              }
            }
          }

          if (sessionStatus === 'non-empty') {
            await confirmTabSessionsRootClaim(
              provisionalRootClaim,
              resolvedRootFolderId,
              resolvedRootFolderTitle
            )
          } else if (provisionalRootClaim) {
            if (sessionStatus === 'failed') {
              await releaseProvisionalClaimWithoutDeleting(provisionalRootClaim)
              console.warn(
                `[Curator] 因会话空目录未能清理，保留新建空根目录「${provisionalRootClaim.folderTitle}」`
              )
              failedCleanups.push({ title: provisionalRootClaim.folderTitle })
            } else {
              const rootCleanup = await rollbackTabSessionsRootClaim(
                provisionalRootClaim,
                deps,
                {
                  ignoreRemovedChildIds: createdSessionFolder ? [createdSessionFolder.id] : []
                }
              )
              if (rootCleanup.status === 'failed') {
                failedCleanups.push({ title: rootCleanup.folderTitle, error: rootCleanup.error })
              }
            }
          }
        }

        if (failedCleanups.length > 0) {
          throw appendCleanupFailureToError(error, failedCleanups)
        }
        throw error
      }
    },
    { reason: 'tab-session-save' }
  )
}

export async function openBookmarksInTabGroup(
  options: {
    bookmarks: Array<{ title?: string; url?: string }>
    groupTitle: string
    maxTabs?: number
  },
  deps: OpenFolderTabsDeps
): Promise<{
  openedCount: number
  failedCount?: number
  grouped: boolean
  truncatedCount: number
  tabIds: number[]
}> {
  const inputBookmarks = Array.isArray(options.bookmarks) ? options.bookmarks : []
  const validUrls: string[] = []

  for (const bookmark of inputBookmarks) {
    if (!isSaveableTabUrl(bookmark?.url)) {
      continue
    }
    validUrls.push(String(bookmark.url).trim())
  }

  const rawMaxTabs = options.maxTabs
  const resolvedMaxTabs = typeof rawMaxTabs === 'number' && Number.isFinite(rawMaxTabs)
    ? Math.max(0, Math.floor(rawMaxTabs))
    : DEFAULT_MAX_FOLDER_OPEN_TABS

  const urlsToOpen = validUrls.slice(0, resolvedMaxTabs)
  const truncatedCount = Math.max(0, validUrls.length - urlsToOpen.length)
  const tabIds: number[] = []
  let openedCount = 0
  let failedCount = 0

  for (const bookmarkUrl of urlsToOpen) {
    try {
      const createdTab = await deps.createTab({ url: bookmarkUrl, active: false })
      openedCount += 1
      if (typeof createdTab?.id === 'number' && Number.isFinite(createdTab.id)) {
        tabIds.push(createdTab.id)
      }
    } catch {
      failedCount += 1
    }
  }

  let grouped = false
  if (typeof deps.groupTabs === 'function' && tabIds.length > 0) {
    let groupId: number | undefined
    try {
      groupId = await deps.groupTabs({ tabIds })
    } catch {
      groupId = undefined
    }
    if (typeof groupId === 'number' && Number.isFinite(groupId) && groupId >= 0) {
      grouped = true
      const trimmedGroupTitle = String(options.groupTitle ?? '').trim()
      if (typeof deps.updateTabGroup === 'function' && trimmedGroupTitle) {
        try {
          await deps.updateTabGroup(groupId, { title: trimmedGroupTitle })
        } catch {
          grouped = true
        }
      }
    }
  }

  return {
    openedCount,
    ...(failedCount > 0 ? { failedCount } : {}),
    grouped,
    truncatedCount,
    tabIds
  }
}

function collectSubfolderBookmarks(
  node: TabSessionBookmarkNode
): Array<{ title?: string; url?: string }> {
  const collected: Array<{ title?: string; url?: string }> = []
  const children = Array.isArray(node.children) ? node.children : []
  for (const child of children) {
    if (isSaveableTabUrl(child?.url)) {
      collected.push({ title: child.title, url: child.url })
    } else if (Array.isArray(child?.children)) {
      collected.push(...collectSubfolderBookmarks(child))
    }
  }
  return collected
}

export async function restoreTabSessionFolder(
  options: {
    folder: TabSessionBookmarkNode
    maxTabs?: number
    groupUngroupedTabs?: boolean
  },
  deps: OpenFolderTabsDeps
): Promise<RestoreTabSessionFolderResult> {
  const children = Array.isArray(options.folder?.children) ? options.folder.children : []
  const directBookmarks: Array<{ title?: string; url?: string }> = []
  const groupSubfolders: Array<{ title: string; bookmarks: Array<{ title?: string; url?: string }> }> = []

  for (const child of children) {
    if (isSaveableTabUrl(child?.url)) {
      directBookmarks.push({ title: child.title, url: child.url })
      continue
    }
    if (!child?.url && Array.isArray(child?.children)) {
      const subfolderBookmarks = collectSubfolderBookmarks(child)
      if (subfolderBookmarks.length > 0) {
        groupSubfolders.push({
          title: String(child.title ?? '').trim() || '未命名分组',
          bookmarks: subfolderBookmarks
        })
      }
    }
  }

  const rawMaxTabs = options.maxTabs
  let remainingBudget =
    typeof rawMaxTabs === 'number' && Number.isFinite(rawMaxTabs)
      ? Math.max(0, Math.floor(rawMaxTabs))
      : DEFAULT_MAX_FOLDER_OPEN_TABS

  let totalOpenedCount = 0
  let totalFailedCount = 0
  let totalTruncatedCount = 0
  const allTabIds: number[] = []
  let ungroupedOpenedCount = 0
  let ungroupedGrouped = false
  const groups: RestoredTabSessionGroupResult[] = []

  if (directBookmarks.length > 0) {
    const shouldGroupDirect = options.groupUngroupedTabs !== false
    const directDeps: OpenFolderTabsDeps = shouldGroupDirect
      ? deps
      : { createTab: deps.createTab }
    const directGroupTitle =
      String(options.folder?.title ?? '').trim() || TAB_SESSIONS_ROOT_FOLDER_TITLE
    const directResult = await openBookmarksInTabGroup(
      {
        bookmarks: directBookmarks,
        groupTitle: directGroupTitle,
        maxTabs: remainingBudget
      },
      directDeps
    )
    ungroupedOpenedCount = directResult.openedCount
    ungroupedGrouped = directResult.grouped
    totalOpenedCount += directResult.openedCount
    totalFailedCount += directResult.failedCount ?? 0
    totalTruncatedCount += directResult.truncatedCount
    allTabIds.push(...directResult.tabIds)
    remainingBudget = Math.max(
      0,
      remainingBudget - directResult.openedCount - (directResult.failedCount ?? 0)
    )
  }

  for (const subfolder of groupSubfolders) {
    const groupResult = await openBookmarksInTabGroup(
      {
        bookmarks: subfolder.bookmarks,
        groupTitle: subfolder.title,
        maxTabs: remainingBudget
      },
      deps
    )
    totalOpenedCount += groupResult.openedCount
    totalFailedCount += groupResult.failedCount ?? 0
    totalTruncatedCount += groupResult.truncatedCount
    allTabIds.push(...groupResult.tabIds)
    remainingBudget = Math.max(
      0,
      remainingBudget - groupResult.openedCount - (groupResult.failedCount ?? 0)
    )

    if (groupResult.openedCount > 0) {
      groups.push({
        title: subfolder.title,
        openedCount: groupResult.openedCount,
        grouped: groupResult.grouped,
        tabIds: groupResult.tabIds
      })
    }
  }

  return {
    openedCount: totalOpenedCount,
    ...(totalFailedCount > 0 ? { failedCount: totalFailedCount } : {}),
    truncatedCount: totalTruncatedCount,
    tabIds: allTabIds,
    ungroupedOpenedCount,
    ungroupedGrouped,
    groups
  }
}

async function hasOptionalPermission(permissions: chrome.permissions.Permissions): Promise<boolean> {
  if (!chrome.permissions?.contains) {
    return true
  }
  return new Promise((resolve) => {
    chrome.permissions.contains(permissions, (granted) => {
      resolve(!chrome.runtime?.lastError && Boolean(granted))
    })
  })
}

type OptionalPermissionRequestOutcome = 'granted' | 'denied' | 'error'

function requestOptionalPermissionDetailed(
  permissions: chrome.permissions.Permissions
): Promise<OptionalPermissionRequestOutcome> {
  if (typeof chrome.permissions?.request !== 'function') {
    return hasOptionalPermission(permissions).then((granted) => (granted ? 'granted' : 'denied'))
  }
  return new Promise((resolve) => {
    let settled = false
    const finish = (outcome: OptionalPermissionRequestOutcome) => {
      if (settled) {
        return
      }
      settled = true
      resolve(outcome)
    }
    try {
      const maybePromise: unknown = chrome.permissions.request(permissions, (granted) => {
        if (chrome.runtime?.lastError) {
          finish('error')
          return
        }
        finish(granted === true ? 'granted' : 'denied')
      })
      if (typeof maybePromise === 'boolean') {
        finish(maybePromise ? 'granted' : 'denied')
      } else if (
        typeof maybePromise === 'object' &&
        maybePromise !== null &&
        'then' in maybePromise &&
        typeof (maybePromise as PromiseLike<boolean>).then === 'function'
      ) {
        void Promise.resolve(maybePromise as PromiseLike<boolean>)
          .then((granted) => finish(granted === true ? 'granted' : 'denied'))
          .catch(() => finish('error'))
      }
    } catch {
      finish('error')
    }
  })
}

function requestOptionalPermission(permissions: chrome.permissions.Permissions): Promise<boolean> {
  return requestOptionalPermissionDetailed(permissions).then((outcome) => outcome === 'granted')
}

function isTabGroupsPermissionSupported(): boolean {
  if (typeof chrome === 'undefined') {
    return false
  }
  const manifest =
    typeof chrome.runtime?.getManifest === 'function' ? chrome.runtime.getManifest() : undefined
  if (manifest) {
    const declaredPermissions = [
      ...(Array.isArray(manifest.permissions) ? manifest.permissions : []),
      ...(Array.isArray(manifest.optional_permissions) ? manifest.optional_permissions : [])
    ]
    if (!declaredPermissions.includes('tabGroups')) {
      return false
    }
  }
  return Boolean(chrome.tabGroups || typeof chrome.tabs?.group === 'function')
}

function queryCurrentWindowTabs(): Promise<chrome.tabs.Tab[]> {
  return new Promise((resolve, reject) => {
    chrome.tabs.query({ currentWindow: true }, (tabs) => {
      const error = chrome.runtime?.lastError
      if (error) {
        reject(new Error(error.message))
        return
      }
      resolve(Array.isArray(tabs) ? tabs : [])
    })
  })
}

async function queryCurrentWindowTabGroups(): Promise<TabGroupLike[] | undefined> {
  if (typeof chrome.tabGroups?.query !== 'function') {
    return undefined
  }
  const granted = await hasOptionalPermission({ permissions: ['tabGroups'] }).catch(() => false)
  if (!granted) {
    return undefined
  }
  return new Promise((resolve) => {
    const windowId = chrome.windows?.WINDOW_ID_CURRENT
    const queryInfo: chrome.tabGroups.QueryInfo =
      typeof windowId === 'number' ? { windowId } : {}
    chrome.tabGroups.query(queryInfo, (groups) => {
      if (chrome.runtime?.lastError || !Array.isArray(groups)) {
        resolve(undefined)
        return
      }
      resolve(
        groups.map((group) => ({
          id: group.id,
          title: group.title,
          color: group.color
        }))
      )
    })
  })
}

export async function saveCurrentWindowTabsToChromeFolder(
  options: {
    parentId?: string
    useTabSessionsRoot?: boolean
    folderTitle?: string
    date?: Date
  },
  createBookmarkFn: SaveWindowTabsDeps['createBookmark'],
  removeBookmarkFn?: SaveWindowTabsDeps['removeBookmark'],
  getBookmarkTreeFn?: SaveWindowTabsDeps['getBookmarkTree']
): Promise<{
  folderId: string
  folderTitle: string
  savedCount: number
  skippedCount: number
  groupCount?: number
}> {
  const requestedPermissions: NonNullable<chrome.permissions.Permissions['permissions']> = isTabGroupsPermissionSupported()
    ? ['tabs', 'tabGroups']
    : ['tabs']
  const permissionOutcome = await requestOptionalPermissionDetailed({
    permissions: requestedPermissions
  })
  let tabsGranted = permissionOutcome === 'granted'
  if (!tabsGranted) {
    tabsGranted = await hasOptionalPermission({ permissions: ['tabs'] }).catch(() => false)
  }
  if (!tabsGranted) {
    throw new Error('需要“标签页”权限才能读取并保存当前窗口的网页。')
  }
  const tabs = await queryCurrentWindowTabs()
  const tabGroups = await queryCurrentWindowTabGroups()
  return saveWindowTabsToFolder(
    {
      tabs,
      tabGroups,
      parentId: options.parentId,
      useTabSessionsRoot: options.useTabSessionsRoot,
      folderTitle: options.folderTitle,
      date: options.date
    },
    {
      createBookmark: createBookmarkFn,
      removeBookmark: removeBookmarkFn,
      getBookmarkTree: getBookmarkTreeFn
    }
  )
}

export function saveCurrentWindowTabsToSessionsRoot(
  options: {
    folderTitle?: string
    date?: Date
  },
  deps: SaveWindowTabsDeps
): Promise<{
  folderId: string
  folderTitle: string
  savedCount: number
  skippedCount: number
  groupCount?: number
}> {
  return saveCurrentWindowTabsToChromeFolder(
    {
      folderTitle: options.folderTitle,
      date: options.date,
      useTabSessionsRoot: true
    },
    deps.createBookmark,
    deps.removeBookmark,
    deps.getBookmarkTree
  )
}

export async function buildChromeTabGroupDeps(
  createTabFn: (properties: chrome.tabs.CreateProperties) => Promise<chrome.tabs.Tab | undefined>
): Promise<OpenFolderTabsDeps> {
  const canGroup = typeof chrome.tabs?.group === 'function'
  let canUpdateTabGroup = false
  if (canGroup) {
    const hasPermissionsApi = Boolean(chrome.permissions?.contains || chrome.permissions?.request)
    if (hasPermissionsApi) {
      const granted = await requestOptionalPermission({ permissions: ['tabGroups'] }).catch(() => false)
      canUpdateTabGroup = granted && typeof chrome.tabGroups?.update === 'function'
    } else {
      canUpdateTabGroup = typeof chrome.tabGroups?.update === 'function'
    }
  }

  return {
    createTab: async ({ url, active }) => (await createTabFn({ url, active })) || {},
    groupTabs: canGroup
      ? ({ tabIds }) => new Promise<number>((resolve, reject) => {
          chrome.tabs.group({ tabIds: tabIds as [number, ...number[]] }, (groupId) => {
            const error = chrome.runtime?.lastError
            if (error) {
              reject(new Error(error.message))
              return
            }
            resolve(groupId)
          })
        })
      : undefined,
    updateTabGroup: canUpdateTabGroup
      ? (groupId, updateOptions) => new Promise<void>((resolve, reject) => {
          chrome.tabGroups.update(groupId, updateOptions, () => {
            const error = chrome.runtime?.lastError
            if (error) {
              reject(new Error(error.message))
              return
            }
            resolve()
          })
        })
      : undefined
  }
}

export async function openBookmarksInChromeTabGroup(
  options: {
    bookmarks: Array<{ title?: string; url?: string }>
    groupTitle: string
    maxTabs?: number
  },
  createTabFn: (properties: chrome.tabs.CreateProperties) => Promise<chrome.tabs.Tab | undefined>
): Promise<{
  openedCount: number
  grouped: boolean
  truncatedCount: number
  tabIds: number[]
}> {
  const deps = await buildChromeTabGroupDeps(createTabFn)
  return openBookmarksInTabGroup(options, deps)
}

export async function restoreTabSessionFolderInChrome(
  options: {
    folder: TabSessionBookmarkNode
    maxTabs?: number
    groupUngroupedTabs?: boolean
  },
  createTabFn: (properties: chrome.tabs.CreateProperties) => Promise<chrome.tabs.Tab | undefined>
): Promise<RestoreTabSessionFolderResult> {
  const deps = await buildChromeTabGroupDeps(createTabFn)
  return restoreTabSessionFolder(options, deps)
}

function resolveNonNegativeIndex(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value)
  }
  return undefined
}

export function findTabSessionFolderInTree(
  tree: readonly TabSessionBookmarkNode[],
  folderId: string
): LocatedTabSessionFolder | null {
  const normalizedTargetId = String(folderId ?? '').trim()
  if (!normalizedTargetId || normalizedTargetId === '0' || !Array.isArray(tree)) {
    return null
  }

  function searchNodes(
    nodes: readonly TabSessionBookmarkNode[],
    parentId: string
  ): LocatedTabSessionFolder | null {
    for (let childIndex = 0; childIndex < nodes.length; childIndex += 1) {
      const candidate = nodes[childIndex]
      if (!candidate || typeof candidate !== 'object' || candidate.url) {
        continue
      }
      const candidateId = String(candidate.id ?? '').trim()
      if (candidateId === normalizedTargetId) {
        const resolvedParentId = String(candidate.parentId || parentId || '').trim()
        const explicitIndex = resolveNonNegativeIndex(candidate.index)
        const fallbackIndex = parentId ? childIndex : undefined
        return {
          node: candidate,
          parentId: resolvedParentId,
          index: explicitIndex ?? fallbackIndex
        }
      }
      if (Array.isArray(candidate.children) && candidate.children.length > 0) {
        const nestedMatch = searchNodes(candidate.children, candidateId)
        if (nestedMatch) {
          return nestedMatch
        }
      }
    }
    return null
  }

  return searchNodes(tree, '')
}

function countDeletedSubtreeEntries(
  nodes: readonly DeletedTabSessionChildNode[]
): { bookmarkCount: number; subfolderCount: number } {
  let bookmarkCount = 0
  let subfolderCount = 0
  for (const node of nodes) {
    if (node.kind === 'bookmark') {
      bookmarkCount += 1
      continue
    }
    subfolderCount += 1
    const nestedCounts = countDeletedSubtreeEntries(node.children)
    bookmarkCount += nestedCounts.bookmarkCount
    subfolderCount += nestedCounts.subfolderCount
  }
  return { bookmarkCount, subfolderCount }
}

export function captureTabSessionSubtreeSnapshot(
  folderNode: TabSessionBookmarkNode,
  options?: {
    fallbackTitle?: string
    fallbackParentId?: string
    fallbackIndex?: number
    inSnapshotRoot?: boolean
  }
): DeletedTabSessionSubtreeSnapshot {
  let bookmarkCount = 0
  let subfolderCount = 0

  function captureChildren(
    nodes: readonly TabSessionBookmarkNode[] | undefined
  ): DeletedTabSessionChildNode[] {
    if (!Array.isArray(nodes) || nodes.length === 0) {
      return []
    }
    const captured: DeletedTabSessionChildNode[] = []
    for (const childNode of nodes) {
      if (!childNode || typeof childNode !== 'object') {
        continue
      }
      if (typeof childNode.url === 'string' && childNode.url.trim()) {
        bookmarkCount += 1
        captured.push({
          kind: 'bookmark',
          title: String(childNode.title ?? ''),
          url: childNode.url
        })
        continue
      }
      subfolderCount += 1
      captured.push({
        kind: 'folder',
        title: String(childNode.title ?? '').trim() || '未命名文件夹',
        children: captureChildren(childNode.children)
      })
    }
    return captured
  }

  const children = captureChildren(folderNode.children)
  const resolvedTitle =
    String(folderNode.title ?? '').trim() ||
    String(options?.fallbackTitle ?? '').trim() ||
    TAB_SESSIONS_ROOT_FOLDER_TITLE
  const resolvedParentId = String(folderNode.parentId || options?.fallbackParentId || '').trim()
  const resolvedIndex =
    resolveNonNegativeIndex(folderNode.index) ?? resolveNonNegativeIndex(options?.fallbackIndex)

  return {
    folderId: String(folderNode.id ?? '').trim(),
    title: resolvedTitle,
    parentId: resolvedParentId,
    index: resolvedIndex,
    inSnapshotRoot: Boolean(options?.inSnapshotRoot),
    bookmarkCount,
    subfolderCount,
    children
  }
}

function indexRestorableFolders(
  tree: readonly TabSessionBookmarkNode[]
): Map<string, TabSessionBookmarkNode> {
  const folderMap = new Map<string, TabSessionBookmarkNode>()
  const pendingNodes: TabSessionBookmarkNode[] = Array.isArray(tree) ? [...tree] : []

  while (pendingNodes.length > 0) {
    const currentNode = pendingNodes.pop()
    if (!currentNode || typeof currentNode !== 'object' || currentNode.url) {
      continue
    }
    const normalizedId = String(currentNode.id ?? '').trim()
    if (normalizedId && normalizedId !== '0') {
      folderMap.set(normalizedId, currentNode)
    }
    if (Array.isArray(currentNode.children)) {
      for (const childNode of currentNode.children) {
        if (childNode && !childNode.url) {
          pendingNodes.push(childNode)
        }
      }
    }
  }

  return folderMap
}

export async function restoreDeletedTabSessionSubtree(
  snapshot: DeletedTabSessionSubtreeSnapshot,
  deps: RestoreDeletedTabSessionSubtreeDeps
): Promise<RestoreDeletedTabSessionSubtreeResult> {
  const estimatedNodes = snapshot.bookmarkCount + snapshot.subfolderCount + 1

  return withSuppressedAutoBookmarkMutations(
    async () => {
      const normalizedParentId = String(snapshot.parentId ?? '').trim()
      let targetParentId = ''
      let usedFallbackParent = false
      let provisionalRootClaim: ProvisionalRootClaim | null = null
      let resolvedSessionsRootId = ''
      let createdRootFolder: { id: string; title?: string }

      const initialTree = await deps.getBookmarkTree()
      const initialFolderMap = indexRestorableFolders(initialTree)
      const existingParent =
        normalizedParentId && normalizedParentId !== '0'
          ? initialFolderMap.get(normalizedParentId)
          : undefined

      if (existingParent) {
        targetParentId = normalizedParentId
        if (snapshot.inSnapshotRoot) {
          resolvedSessionsRootId = targetParentId
        }
        const desiredIndex = resolveNonNegativeIndex(snapshot.index)
        let targetIndex: number | undefined
        if (desiredIndex !== undefined) {
          const siblingCount = Array.isArray(existingParent.children)
            ? existingParent.children.length
            : 0
          targetIndex = Math.min(desiredIndex, siblingCount)
        }
        if (targetIndex !== undefined) {
          try {
            createdRootFolder = await deps.createBookmark({
              parentId: targetParentId,
              index: targetIndex,
              title: snapshot.title
            })
          } catch {
            createdRootFolder = await deps.createBookmark({
              parentId: targetParentId,
              title: snapshot.title
            })
          }
        } else {
          createdRootFolder = await deps.createBookmark({
            parentId: targetParentId,
            title: snapshot.title
          })
        }
      } else {
        usedFallbackParent = true
        const needsSessionsRoot =
          snapshot.inSnapshotRoot ||
          (!initialFolderMap.has(OTHER_BOOKMARKS_FOLDER_ID) &&
            !initialFolderMap.has(BOOKMARKS_BAR_FOLDER_ID))

        if (needsSessionsRoot) {
          const acquired = await withTabSessionsRootLock(async () => {
            const latestTree = await deps.getBookmarkTree()
            const rootResolution = await resolveOrCreateTabSessionsRootFolder(
              latestTree,
              deps.createBookmark,
              {},
              false
            )
            const activeClaim = await registerOrJoinProvisionalRootInLock(
              rootResolution.folderId,
              rootResolution.folderTitle,
              rootResolution.created,
              latestTree
            )
            try {
              const folder = await deps.createBookmark({
                parentId: rootResolution.folderId,
                title: snapshot.title
              })
              return { rootId: rootResolution.folderId, provisionalClaim: activeClaim, folder }
            } catch (createError) {
              if (activeClaim) {
                const rootCleanup = await rollbackProvisionalRootClaimInLock(activeClaim, {
                  removeBookmark: deps.removeBookmark,
                  getBookmarkTree: deps.getBookmarkTree
                })
                if (rootCleanup.status === 'failed') {
                  throw appendCleanupFailureToError(createError, [
                    { title: rootCleanup.folderTitle, error: rootCleanup.error }
                  ])
                }
              }
              throw createError
            }
          })
          targetParentId = acquired.rootId
          resolvedSessionsRootId = acquired.rootId
          provisionalRootClaim = acquired.provisionalClaim
          createdRootFolder = acquired.folder
        } else {
          targetParentId = initialFolderMap.has(OTHER_BOOKMARKS_FOLDER_ID)
            ? OTHER_BOOKMARKS_FOLDER_ID
            : BOOKMARKS_BAR_FOLDER_ID
          createdRootFolder = await deps.createBookmark({
            parentId: targetParentId,
            title: snapshot.title
          })
        }
      }

      const createdRootId = String(createdRootFolder.id)
      const createdRootTitle = createdRootFolder.title?.trim() || snapshot.title || '未命名文件夹'
      const cleanupDeps = {
        removeBookmark: deps.removeBookmark,
        getBookmarkTree: deps.getBookmarkTree
      }
      let failedBookmarkCount = 0
      let failedSubfolderCount = 0

      interface RecreateSubtreeStats {
        restoredBookmarks: number
        restoredSubfolders: number
        cleanedFolderIds: string[]
        failedCleanups: CleanupFailureDetail[]
        hasConcurrentNonEmptyChild: boolean
      }

      async function recreateChildren(
        parentId: string,
        nodes: readonly DeletedTabSessionChildNode[],
        anchorIds: readonly (string | undefined)[]
      ): Promise<RecreateSubtreeStats> {
        const stats: RecreateSubtreeStats = {
          restoredBookmarks: 0,
          restoredSubfolders: 0,
          cleanedFolderIds: [],
          failedCleanups: [],
          hasConcurrentNonEmptyChild: false
        }
        for (const node of nodes) {
          if (node.kind === 'bookmark') {
            try {
              await deps.createBookmark({
                parentId,
                title: node.title,
                url: node.url
              })
              stats.restoredBookmarks += 1
            } catch {
              failedBookmarkCount += 1
            }
            continue
          }

          const expectedSub = countDeletedSubtreeEntries(node.children)
          let createdSubfolder: { id: string; title?: string }
          try {
            createdSubfolder = await deps.createBookmark({
              parentId,
              title: node.title
            })
          } catch {
            failedSubfolderCount += 1
            failedBookmarkCount += expectedSub.bookmarkCount
            failedSubfolderCount += expectedSub.subfolderCount
            continue
          }

          const subId = String(createdSubfolder.id)
          const subTitle = createdSubfolder.title?.trim() || node.title || '未命名文件夹'
          const subStats = await recreateChildren(subId, node.children, [...anchorIds, subId])

          if (expectedSub.bookmarkCount > 0 && subStats.restoredBookmarks === 0) {
            failedSubfolderCount += 1
            if (subStats.hasConcurrentNonEmptyChild) {
              stats.hasConcurrentNonEmptyChild = true
            } else if (subStats.failedCleanups.length > 0) {
              stats.failedCleanups.push(...subStats.failedCleanups)
              console.warn(`[Curator] 因嵌套空目录未能清理，保留残留分组空目录「${subTitle}」`)
              stats.failedCleanups.push({ title: subTitle })
            } else {
              const subCleanup = await cleanupEmptyBookmarkFolder(subId, subTitle, cleanupDeps, {
                liveTreeAnchorIds: anchorIds,
                ignoreRemovedChildIds: subStats.cleanedFolderIds
              })
              if (subCleanup.status === 'cleaned') {
                stats.cleanedFolderIds.push(subId)
              } else if (subCleanup.status === 'non-empty') {
                stats.hasConcurrentNonEmptyChild = true
              } else {
                stats.failedCleanups.push({ title: subCleanup.folderTitle, error: subCleanup.error })
              }
            }
          } else {
            stats.restoredSubfolders += 1 + subStats.restoredSubfolders
            stats.restoredBookmarks += subStats.restoredBookmarks
            if (subStats.hasConcurrentNonEmptyChild) {
              stats.hasConcurrentNonEmptyChild = true
            }
            if (subStats.failedCleanups.length > 0) {
              stats.failedCleanups.push(...subStats.failedCleanups)
            }
          }
        }
        return stats
      }

      const rootStats = await recreateChildren(createdRootId, snapshot.children, [
        createdRootId,
        provisionalRootClaim?.folderId
      ])

      const totalFailed =
        snapshot.bookmarkCount > 0
          ? rootStats.restoredBookmarks === 0
          : snapshot.subfolderCount > 0 && rootStats.restoredSubfolders === 0

      if (totalFailed) {
        const restoreError = new Error('无法恢复该快照中的任何书签或分组。')
        const failedCleanups: CleanupFailureDetail[] = [...rootStats.failedCleanups]
        let sessionStatus: EmptyFolderCleanupStatus = 'cleaned'

        if (rootStats.hasConcurrentNonEmptyChild) {
          sessionStatus = 'non-empty'
        } else if (rootStats.failedCleanups.length > 0) {
          sessionStatus = 'failed'
          console.warn(`[Curator] 因分组空目录未能清理，保留残留快照空目录「${createdRootTitle}」`)
          failedCleanups.push({ title: createdRootTitle })
        } else {
          const sessionCleanup = await cleanupEmptyBookmarkFolder(
            createdRootId,
            createdRootTitle,
            cleanupDeps,
            {
              liveTreeAnchorIds: [provisionalRootClaim?.folderId],
              ignoreRemovedChildIds: rootStats.cleanedFolderIds
            }
          )
          sessionStatus = sessionCleanup.status
          if (sessionCleanup.status === 'failed') {
            failedCleanups.push({ title: sessionCleanup.folderTitle, error: sessionCleanup.error })
          }
        }

        if (sessionStatus === 'non-empty') {
          await confirmTabSessionsRootClaim(provisionalRootClaim, resolvedSessionsRootId)
        } else if (provisionalRootClaim) {
          if (sessionStatus === 'failed') {
            await releaseProvisionalClaimWithoutDeleting(provisionalRootClaim)
            console.warn(
              `[Curator] 因恢复失败的空快照目录未能清理，保留新建空根目录「${provisionalRootClaim.folderTitle}」`
            )
            failedCleanups.push({ title: provisionalRootClaim.folderTitle })
          } else {
            const rootCleanup = await rollbackTabSessionsRootClaim(
              provisionalRootClaim,
              cleanupDeps,
              { ignoreRemovedChildIds: [createdRootId] }
            )
            if (rootCleanup.status === 'failed') {
              failedCleanups.push({ title: rootCleanup.folderTitle, error: rootCleanup.error })
            }
          }
        }

        if (failedCleanups.length > 0) {
          throw appendCleanupFailureToError(restoreError, failedCleanups)
        }
        throw restoreError
      }

      await confirmTabSessionsRootClaim(provisionalRootClaim, resolvedSessionsRootId)
      return {
        folderId: createdRootId,
        parentId: targetParentId,
        usedFallbackParent,
        restoredBookmarkCount: rootStats.restoredBookmarks,
        restoredSubfolderCount: rootStats.restoredSubfolders,
        failedBookmarkCount,
        failedSubfolderCount
      }
    },
    {
      reason: 'tab-session-delete-undo',
      ttlMs: Math.max(30_000, estimatedNodes * 300)
    }
  )
}
