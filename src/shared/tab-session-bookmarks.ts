import { withSuppressedAutoBookmarkMutations } from './auto-mutation-suppression.js'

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

export interface SavedTabSessionTab {
  id: string
  title: string
  url: string
  domain: string
}

export interface SavedTabSessionGroup {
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

export interface RestoredTabSessionGroupResult {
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

export interface DeletedTabSessionBookmarkNode {
  kind: 'bookmark'
  title: string
  url: string
}

export interface DeletedTabSessionFolderNode {
  kind: 'folder'
  title: string
  children: DeletedTabSessionChildNode[]
}

export type DeletedTabSessionChildNode =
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
  createBookmark: (details: {
    parentId?: string
    title: string
    url?: string
  }) => Promise<{ id: string; title?: string }>
  removeBookmark?: (bookmarkId: string) => Promise<unknown>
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

export function isTabSessionsRootFolderTitle(title: string | undefined): boolean {
  return String(title ?? '').normalize('NFKC').trim() === TAB_SESSIONS_ROOT_FOLDER_TITLE
}

export function isTimestampedTabSessionTitle(title: string | undefined): boolean {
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

export async function findOrCreateTabSessionsRootFolder(
  tree: readonly TabSessionBookmarkNode[],
  createBookmark: SaveWindowTabsDeps['createBookmark'],
  options: FindTabSessionsRootOptions = {}
): Promise<string> {
  let preferredRootId = ''
  let bookmarksBarRootId = ''
  let firstMatchingRootId = ''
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
      if (containerId === OTHER_BOOKMARKS_FOLDER_ID) {
        if (!preferredRootId) {
          preferredRootId = childId
        }
      } else if (containerId === BOOKMARKS_BAR_FOLDER_ID) {
        if (!bookmarksBarRootId) {
          bookmarksBarRootId = childId
        }
      } else if (!firstMatchingRootId) {
        firstMatchingRootId = childId
      }
    }
  }

  if (preferredRootId) {
    return preferredRootId
  }
  if (bookmarksBarRootId) {
    return bookmarksBarRootId
  }
  if (firstMatchingRootId) {
    return firstMatchingRootId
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

  return withSuppressedAutoBookmarkMutations(
    async () => {
      try {
        const createdFolder = await createBookmark({
          parentId: primaryParentId,
          title: TAB_SESSIONS_ROOT_FOLDER_TITLE
        })
        return String(createdFolder.id)
      } catch (primaryError) {
        if (!fallbackParentId) {
          throw primaryError
        }
        const fallbackFolder = await createBookmark({
          parentId: fallbackParentId,
          title: TAB_SESSIONS_ROOT_FOLDER_TITLE
        })
        return String(fallbackFolder.id)
      }
    },
    { reason: 'tab-session-root-create' }
  )
}

async function cleanupEmptyBookmarkFolder(
  folderId: string | undefined,
  deps: SaveWindowTabsDeps
): Promise<void> {
  const normalizedFolderId = String(folderId ?? '').trim()
  if (!normalizedFolderId) {
    return
  }
  try {
    if (typeof deps.removeBookmark === 'function') {
      await deps.removeBookmark(normalizedFolderId)
      return
    }
    if (typeof chrome !== 'undefined' && typeof chrome.bookmarks?.removeTree === 'function') {
      await new Promise<void>((resolve, reject) => {
        chrome.bookmarks.removeTree(normalizedFolderId, () => {
          const error = chrome.runtime?.lastError
          if (error) {
            reject(new Error(error.message))
            return
          }
          resolve()
        })
      })
      return
    }
    if (typeof chrome !== 'undefined' && typeof chrome.bookmarks?.remove === 'function') {
      await new Promise<void>((resolve, reject) => {
        chrome.bookmarks.remove(normalizedFolderId, () => {
          const error = chrome.runtime?.lastError
          if (error) {
            reject(new Error(error.message))
            return
          }
          resolve()
        })
      })
    }
  } catch {
    return
  }
}

export async function saveWindowTabsToFolder(
  options: {
    tabs: SaveableTabLike[]
    parentId?: string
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
  const folderCreateDetails: { parentId?: string; title: string } = {
    title: resolvedFolderTitle
  }
  if (options.parentId) {
    folderCreateDetails.parentId = options.parentId
  }

  return withSuppressedAutoBookmarkMutations(
    async () => {
      const createdFolder = await deps.createBookmark(folderCreateDetails)
      const hasGroupedTabs = saveableTabs.some((tab) => typeof tab.groupId === 'number')
      let savedBookmarkCount = 0
      const emptySubfolderIds: string[] = []

      try {
        if (!hasGroupedTabs) {
          for (const tab of saveableTabs) {
            await deps.createBookmark({
              parentId: createdFolder.id,
              title: tab.title,
              url: tab.url
            })
            savedBookmarkCount += 1
          }

          return {
            folderId: createdFolder.id,
            folderTitle: createdFolder.title?.trim() || resolvedFolderTitle,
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
              emptySubfolderIds.push(createdGroupFolder.id)
            }
            throw error
          }
        }

        return {
          folderId: createdFolder.id,
          folderTitle: createdFolder.title?.trim() || resolvedFolderTitle,
          savedCount: saveableTabs.length,
          skippedCount: inputTabs.length - saveableTabs.length,
          groupCount: orderedGroupIds.length
        }
      } catch (error) {
        for (const emptySubfolderId of emptySubfolderIds) {
          await cleanupEmptyBookmarkFolder(emptySubfolderId, deps)
        }
        if (savedBookmarkCount === 0) {
          await cleanupEmptyBookmarkFolder(createdFolder.id, deps)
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
    folderTitle?: string
    date?: Date
  },
  createBookmarkFn: SaveWindowTabsDeps['createBookmark'],
  removeBookmarkFn?: SaveWindowTabsDeps['removeBookmark']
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
      folderTitle: options.folderTitle,
      date: options.date
    },
    { createBookmark: createBookmarkFn, removeBookmark: removeBookmarkFn }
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
      const latestTree = await deps.getBookmarkTree()
      const folderMap = indexRestorableFolders(latestTree)
      const normalizedParentId = String(snapshot.parentId ?? '').trim()
      const existingParent =
        normalizedParentId && normalizedParentId !== '0'
          ? folderMap.get(normalizedParentId)
          : undefined

      let targetParentId = ''
      let usedFallbackParent = false
      let targetIndex: number | undefined

      if (existingParent) {
        targetParentId = normalizedParentId
        const desiredIndex = resolveNonNegativeIndex(snapshot.index)
        if (desiredIndex !== undefined) {
          const siblingCount = Array.isArray(existingParent.children)
            ? existingParent.children.length
            : 0
          targetIndex = Math.min(desiredIndex, siblingCount)
        }
      } else {
        usedFallbackParent = true
        if (snapshot.inSnapshotRoot) {
          targetParentId = await findOrCreateTabSessionsRootFolder(latestTree, deps.createBookmark)
        } else if (folderMap.has(OTHER_BOOKMARKS_FOLDER_ID)) {
          targetParentId = OTHER_BOOKMARKS_FOLDER_ID
        } else if (folderMap.has(BOOKMARKS_BAR_FOLDER_ID)) {
          targetParentId = BOOKMARKS_BAR_FOLDER_ID
        } else {
          targetParentId = await findOrCreateTabSessionsRootFolder(latestTree, deps.createBookmark)
        }
      }

      let createdRootFolder: { id: string; title?: string }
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

      const createdRootId = String(createdRootFolder.id)
      let restoredBookmarkCount = 0
      let restoredSubfolderCount = 0
      let failedBookmarkCount = 0
      let failedSubfolderCount = 0

      async function recreateChildren(
        parentId: string,
        nodes: readonly DeletedTabSessionChildNode[]
      ): Promise<void> {
        for (const node of nodes) {
          if (node.kind === 'bookmark') {
            try {
              await deps.createBookmark({
                parentId,
                title: node.title,
                url: node.url
              })
              restoredBookmarkCount += 1
            } catch {
              failedBookmarkCount += 1
            }
            continue
          }

          try {
            const createdSubfolder = await deps.createBookmark({
              parentId,
              title: node.title
            })
            restoredSubfolderCount += 1
            await recreateChildren(String(createdSubfolder.id), node.children)
          } catch {
            failedSubfolderCount += 1
            const skippedCounts = countDeletedSubtreeEntries(node.children)
            failedBookmarkCount += skippedCounts.bookmarkCount
            failedSubfolderCount += skippedCounts.subfolderCount
          }
        }
      }

      await recreateChildren(createdRootId, snapshot.children)

      const expectedTotalEntries = snapshot.bookmarkCount + snapshot.subfolderCount
      if (
        expectedTotalEntries > 0 &&
        restoredBookmarkCount === 0 &&
        restoredSubfolderCount === 0
      ) {
        if (deps.removeBookmarkTree) {
          try {
            await deps.removeBookmarkTree(createdRootId)
          } catch {
            undefined
          }
        }
        throw new Error('无法恢复该快照中的任何书签或分组。')
      }

      return {
        folderId: createdRootId,
        parentId: targetParentId,
        usedFallbackParent,
        restoredBookmarkCount,
        restoredSubfolderCount,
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
