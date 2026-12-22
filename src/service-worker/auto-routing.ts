import {
  loadBookmarkRoutingRules,
  matchesBookmarkRoutingRule,
  matchFirstBookmarkRoutingRule,
  normalizeFolderPathForComparison,
  withTagGovernanceLock,
  type BookmarkRoutingRule
} from '../shared/domain-rules.js'
import { splitBookmarkPath } from '../shared/bookmark-path.js'
import { getBookmarkTree, moveBookmark, updateBookmark } from '../shared/bookmarks-api.js'
import { addManualTagsToBookmarks } from '../shared/bookmark-tags.js'
import { syncBookmarkUrlChanges, type BookmarkUrlChangeEntry } from '../shared/bookmark-url-sync.js'
import { DEFAULT_INBOX_FOLDER_TITLE, LEGACY_INBOX_FOLDER_TITLES } from '../shared/constants.js'
import { loadInboxSettings, loadInboxState } from '../shared/inbox.js'
import {
  AUTO_CLEAN_ON_CREATE_STORAGE_KEY,
  AUTO_CLEAN_URL_ON_CREATE_STORAGE_KEY,
  cleanTrackingUrl,
  loadAutoCleanOnCreateEnabled,
  saveAutoCleanOnCreateEnabled
} from '../shared/url-cleaner.js'

export {
  AUTO_CLEAN_ON_CREATE_STORAGE_KEY,
  AUTO_CLEAN_URL_ON_CREATE_STORAGE_KEY,
  loadAutoCleanOnCreateEnabled,
  saveAutoCleanOnCreateEnabled
}

export interface AutoCleanOnCreateBookmarkNode {
  id: string
  url?: string
}

export interface AutoCleanOnCreateDependencies {
  isEnabled: () => Promise<boolean> | boolean
  updateBookmark: (bookmarkId: string, changes: { url: string }) => Promise<unknown>
  syncUrlChange?: (entry: BookmarkUrlChangeEntry) => Promise<unknown>
}

export type AutoCleanOnCreateResult =
  | {
      cleaned: true
      originalUrl: string
      cleanedUrl: string
      removedParams: string[]
    }
  | {
      cleaned: false
    }

export interface AutoRoutingBookmarkNode {
  id: string
  title?: string
  url?: string
  parentId?: string
}

export interface AutoRoutingFolderNode {
  id: string
  title?: string
  url?: string
  parentId?: string
  children?: AutoRoutingFolderNode[]
}

export interface AutoRoutingResult {
  applied: boolean
  ruleId?: string
  movedToFolderId?: string
  targetFolderPath?: string
  appliedTags: string[]
  autoCaptureSnapshot?: boolean
  autoAddToReadLater?: boolean
}

export interface AutoRoutingDependencies {
  loadRules: () => Promise<BookmarkRoutingRule[]>
  getTree: () => Promise<AutoRoutingFolderNode[]>
  createFolder: (parentId: string, title: string) => Promise<AutoRoutingFolderNode>
  moveBookmark: (bookmarkId: string, parentId: string) => Promise<unknown>
  addTagsToBookmark: (bookmark: { id: string; title: string; url: string }, tags: string[]) => Promise<unknown>
  getInboxFolderIds?: () => Promise<Iterable<string>> | Iterable<string>
  getInboxFolderTitles?: () => Promise<Iterable<string>> | Iterable<string>
}

const DEFAULT_CHROME_ROOT_FOLDER_IDS = new Set(['1', '2', '3'])

const ROOT_FOLDER_ALIAS_CANONICAL_KEYS: Record<string, string> = {
  'bookmarks bar': 'bookmarks-bar',
  'bookmark bar': 'bookmarks-bar',
  'favorites bar': 'bookmarks-bar',
  '书签栏': 'bookmarks-bar',
  '收藏夹栏': 'bookmarks-bar',
  '書籤列': 'bookmarks-bar',
  'other bookmarks': 'other-bookmarks',
  'other favorites': 'other-bookmarks',
  '其他书签': 'other-bookmarks',
  '其他收藏夹': 'other-bookmarks',
  '其他書籤': 'other-bookmarks',
  'mobile bookmarks': 'mobile-bookmarks',
  'mobile favorites': 'mobile-bookmarks',
  '移动设备书签': 'mobile-bookmarks',
  '移动书签': 'mobile-bookmarks',
  '行動裝置書籤': 'mobile-bookmarks'
}

const CANONICAL_ROOT_DEFAULT_ID: Record<string, string> = {
  'bookmarks-bar': '1',
  'other-bookmarks': '2',
  'mobile-bookmarks': '3'
}

function createChromeFolder(parentId: string, title: string): Promise<AutoRoutingFolderNode> {
  return new Promise((resolve, reject) => {
    chrome.bookmarks.create({ parentId, title }, (node) => {
      const error = chrome.runtime.lastError
      if (error || !node) {
        reject(new Error(error?.message || '无法创建目标文件夹'))
        return
      }
      resolve(node)
    })
  })
}

function getDefaultDependencies(): AutoRoutingDependencies {
  return {
    loadRules: loadBookmarkRoutingRules,
    getTree: getBookmarkTree,
    createFolder: createChromeFolder,
    moveBookmark: (bookmarkId, parentId) => moveBookmark(bookmarkId, parentId),
    addTagsToBookmark: (bookmark, tags) => addManualTagsToBookmarks([bookmark], tags),
    getInboxFolderIds: async () => {
      try {
        const state = await loadInboxState()
        return state.folderId ? [state.folderId] : []
      } catch {
        return []
      }
    },
    getInboxFolderTitles: async () => {
      try {
        const settings = await loadInboxSettings()
        return settings.folderTitle ? [settings.folderTitle] : []
      } catch {
        return []
      }
    }
  }
}

function buildFolderPathLookup(roots: AutoRoutingFolderNode[]): {
  pathById: Map<string, string>
  rootFolders: AutoRoutingFolderNode[]
  folderById: Map<string, AutoRoutingFolderNode>
  parentIdByFolderId: Map<string, string>
} {
  const pathById = new Map<string, string>()
  const rootFolders: AutoRoutingFolderNode[] = []
  const folderById = new Map<string, AutoRoutingFolderNode>()
  const parentIdByFolderId = new Map<string, string>()

  for (const root of roots) {
    const topLevelFolders = (root.children || []).filter((child) => !child.url)
    for (const topFolder of topLevelFolders) {
      rootFolders.push(topFolder)
      walkFolder(topFolder, '', String(root.id || ''), pathById, folderById, parentIdByFolderId)
    }
  }

  return { pathById, rootFolders, folderById, parentIdByFolderId }
}

function walkFolder(
  folder: AutoRoutingFolderNode,
  parentPath: string,
  parentId: string,
  pathById: Map<string, string>,
  folderById: Map<string, AutoRoutingFolderNode>,
  parentIdByFolderId: Map<string, string>
): void {
  const folderId = String(folder.id)
  const title = String(folder.title || '').trim()
  const currentPath = parentPath ? `${parentPath} / ${title}` : title
  pathById.set(folderId, currentPath)
  folderById.set(folderId, folder)
  parentIdByFolderId.set(folderId, String(folder.parentId || parentId))

  for (const child of folder.children || []) {
    if (!child.url) {
      walkFolder(child, currentPath, folderId, pathById, folderById, parentIdByFolderId)
    }
  }
}

function normalizeSegmentKey(segment: string): string {
  return segment.trim().replace(/\s+/g, ' ').toLowerCase()
}

function resolveRootFolderCanonicalKey(segment: string): string | null {
  const normalized = normalizeSegmentKey(segment)
  return ROOT_FOLDER_ALIAS_CANONICAL_KEYS[normalized] ?? null
}

function findMatchingRootFolder(
  rootFolders: readonly AutoRoutingFolderNode[],
  firstSegment: string
): AutoRoutingFolderNode | undefined {
  const firstKey = normalizeSegmentKey(firstSegment)
  const exactMatch = rootFolders.find(
    (folder) => normalizeSegmentKey(String(folder.title || '')) === firstKey
  )
  if (exactMatch) {
    return exactMatch
  }

  const canonicalKey = resolveRootFolderCanonicalKey(firstKey)
  if (!canonicalKey) {
    return undefined
  }

  const aliasMatch = rootFolders.find(
    (folder) => resolveRootFolderCanonicalKey(String(folder.title || '')) === canonicalKey
  )
  if (aliasMatch) {
    return aliasMatch
  }

  const defaultRootId = CANONICAL_ROOT_DEFAULT_ID[canonicalKey]
  if (defaultRootId) {
    return rootFolders.find((folder) => String(folder.id) === defaultRootId)
  }

  return undefined
}

function isAutoRoutableSourceFolder(
  currentFolderId: string,
  rootFolders: readonly AutoRoutingFolderNode[],
  folderById: ReadonlyMap<string, AutoRoutingFolderNode>,
  parentIdByFolderId: ReadonlyMap<string, string>,
  inboxFolderIds: ReadonlySet<string>,
  inboxFolderTitleKeys: ReadonlySet<string>
): boolean {
  if (!currentFolderId) {
    return true
  }

  if (DEFAULT_CHROME_ROOT_FOLDER_IDS.has(currentFolderId)) {
    return true
  }

  const rootFolderIds = new Set(rootFolders.map((folder) => String(folder.id)))
  if (rootFolderIds.has(currentFolderId)) {
    return true
  }

  if (inboxFolderIds.has(currentFolderId)) {
    return true
  }

  const currentFolder = folderById.get(currentFolderId)
  if (!currentFolder) {
    return false
  }

  const currentParentId = parentIdByFolderId.get(currentFolderId) || String(currentFolder.parentId || '')
  const isDirectRootChild =
    rootFolderIds.has(currentParentId) || DEFAULT_CHROME_ROOT_FOLDER_IDS.has(currentParentId)
  if (!isDirectRootChild) {
    return false
  }

  const currentTitleKey = normalizeSegmentKey(String(currentFolder.title || ''))
  return Boolean(currentTitleKey && inboxFolderTitleKeys.has(currentTitleKey))
}

const pendingFolderCreationsByParent = new WeakMap<
  AutoRoutingFolderNode,
  Map<string, Promise<AutoRoutingFolderNode>>
>()

let autoRoutingExecutionQueue: Promise<unknown> = Promise.resolve()

function enqueueAutoRoutingTask<T>(task: () => Promise<T>): Promise<T> {
  const queuedRun = autoRoutingExecutionQueue.then(task, task)
  autoRoutingExecutionQueue = queuedRun.then(
    () => undefined,
    () => undefined
  )
  return queuedRun
}

async function ensureChildFolderInParent(
  parentFolder: AutoRoutingFolderNode,
  segmentTitle: string,
  segmentKey: string,
  createFolder: (parentId: string, title: string) => Promise<AutoRoutingFolderNode>
): Promise<AutoRoutingFolderNode> {
  const existingChild = (parentFolder.children || []).find(
    (child) => !child.url && normalizeSegmentKey(String(child.title || '')) === segmentKey
  )
  if (existingChild) {
    return existingChild
  }

  let pendingMap = pendingFolderCreationsByParent.get(parentFolder)
  if (!pendingMap) {
    pendingMap = new Map()
    pendingFolderCreationsByParent.set(parentFolder, pendingMap)
  }

  const inFlightCreation = pendingMap.get(segmentKey)
  if (inFlightCreation) {
    return inFlightCreation
  }

  const creationPromise = createFolder(String(parentFolder.id), segmentTitle)
    .then((createdFolder) => {
      if (!parentFolder.children) {
        parentFolder.children = []
      }
      const alreadyPresent = parentFolder.children.some(
        (child) => String(child.id) === String(createdFolder.id)
      )
      if (!alreadyPresent) {
        parentFolder.children.push(createdFolder)
      }
      return createdFolder
    })
    .finally(() => {
      pendingMap?.delete(segmentKey)
    })

  pendingMap.set(segmentKey, creationPromise)
  return creationPromise
}

export async function ensureFolderPathInTree(
  rootFolders: AutoRoutingFolderNode[],
  targetFolderPath: string,
  createFolder: (parentId: string, title: string) => Promise<AutoRoutingFolderNode>
): Promise<string | null> {
  const segments = splitBookmarkPath(targetFolderPath)
  if (!segments.length || !rootFolders.length) {
    return null
  }

  let currentFolder = findMatchingRootFolder(rootFolders, segments[0]!)
  let startIndex = 1

  if (!currentFolder) {
    currentFolder = rootFolders[0]!
    startIndex = 0
  }

  for (let index = startIndex; index < segments.length; index += 1) {
    const segmentTitle = segments[index]!
    const segmentKey = normalizeSegmentKey(segmentTitle)
    currentFolder = await ensureChildFolderInParent(
      currentFolder,
      segmentTitle,
      segmentKey,
      createFolder
    )
  }

  return String(currentFolder.id)
}

async function applyAutoRoutingForBookmarkInternal(
  bookmark: AutoRoutingBookmarkNode,
  dependencies: Partial<AutoRoutingDependencies> = {}
): Promise<AutoRoutingResult> {
  const bookmarkId = String(bookmark.id || '').trim()
  const bookmarkUrl = String(bookmark.url || '').trim()
  if (!bookmarkId || !/^https?:\/\//i.test(bookmarkUrl)) {
    return { applied: false, appliedTags: [] }
  }

  const deps: AutoRoutingDependencies = {
    ...getDefaultDependencies(),
    ...dependencies
  }

  const rules = await deps.loadRules()
  if (!rules.some((rule) => rule.enabled)) {
    return { applied: false, appliedTags: [] }
  }

  const matchedRule = matchFirstBookmarkRoutingRule(rules, {
    title: String(bookmark.title || ''),
    url: bookmarkUrl
  })
  if (!matchedRule) {
    return { applied: false, appliedTags: [] }
  }

  const tree = await deps.getTree()
  const { rootFolders, folderById, parentIdByFolderId } = buildFolderPathLookup(tree)
  const currentFolderId = String(bookmark.parentId || '').trim()

  const inboxFolderIds = new Set<string>()
  if (typeof deps.getInboxFolderIds === 'function') {
    try {
      const resolvedIds = await deps.getInboxFolderIds()
      for (const rawFolderId of resolvedIds || []) {
        const normalizedFolderId = String(rawFolderId || '').trim()
        if (normalizedFolderId) {
          inboxFolderIds.add(normalizedFolderId)
        }
      }
    } catch {
    }
  }

  const inboxFolderTitleKeys = new Set<string>(
    [DEFAULT_INBOX_FOLDER_TITLE, ...LEGACY_INBOX_FOLDER_TITLES]
      .map((title) => normalizeSegmentKey(title))
      .filter(Boolean)
  )
  if (typeof deps.getInboxFolderTitles === 'function') {
    try {
      const resolvedTitles = await deps.getInboxFolderTitles()
      for (const rawTitle of resolvedTitles || []) {
        const normalizedTitle = normalizeSegmentKey(String(rawTitle || ''))
        if (normalizedTitle) {
          inboxFolderTitleKeys.add(normalizedTitle)
        }
      }
    } catch {
    }
  }

  const allowAutoMove = isAutoRoutableSourceFolder(
    currentFolderId,
    rootFolders,
    folderById,
    parentIdByFolderId,
    inboxFolderIds,
    inboxFolderTitleKeys
  )

  const bookmarkMatchInput = { title: String(bookmark.title || ''), url: bookmarkUrl }
  const bookmarkTagTarget = { id: bookmarkId, title: String(bookmark.title || ''), url: bookmarkUrl }

  // Fast path: folder-only / tiered-action rules are untouched by tag governance, so skip extra rule reads.
  if (matchedRule.addTags.length === 0) {
    let movedToFolderId: string | undefined
    const targetFolderPath = matchedRule.targetFolderPath.trim()
    if (targetFolderPath && allowAutoMove) {
      const targetFolderId = await ensureFolderPathInTree(rootFolders, targetFolderPath, deps.createFolder)
      if (targetFolderId && targetFolderId !== currentFolderId) {
        await deps.moveBookmark(bookmarkId, targetFolderId)
        movedToFolderId = targetFolderId
      }
    }
    const hasTieredAction = Boolean(matchedRule.autoCaptureSnapshot || matchedRule.autoAddToReadLater)
    const applied = Boolean(movedToFolderId || hasTieredAction)
    return {
      applied,
      ruleId: applied ? matchedRule.id : undefined,
      movedToFolderId,
      targetFolderPath: movedToFolderId ? targetFolderPath : undefined,
      appliedTags: [],
      ...(matchedRule.autoCaptureSnapshot ? { autoCaptureSnapshot: true } : null),
      ...(matchedRule.autoAddToReadLater ? { autoAddToReadLater: true } : null)
    }
  }

  // Re-select one authoritative rule after getTree; apply tags in-place if no folder move is needed.
  let selectedRule: BookmarkRoutingRule | null = null
  let selectedTargetFolderPath = ''
  let needsFolderMove = false
  const directAppliedTags: string[] = []
  await withTagGovernanceLock(async () => {
    const postTreeRules = await deps.loadRules()
    selectedRule = matchFirstBookmarkRoutingRule(postTreeRules, bookmarkMatchInput)
    if (!selectedRule) return
    selectedTargetFolderPath = selectedRule.targetFolderPath.trim()
    needsFolderMove = Boolean(selectedTargetFolderPath && allowAutoMove)
    if (!needsFolderMove && selectedRule.addTags.length > 0) {
      await deps.addTagsToBookmark(bookmarkTagTarget, selectedRule.addTags)
      directAppliedTags.push(...selectedRule.addTags)
    }
  })

  if (!selectedRule) {
    return { applied: false, appliedTags: [] }
  }
  const activeRule: BookmarkRoutingRule = selectedRule
  if (!needsFolderMove) {
    const hasTieredAction = Boolean(activeRule.autoCaptureSnapshot || activeRule.autoAddToReadLater)
    const applied = directAppliedTags.length > 0 || hasTieredAction
    return {
      applied,
      ruleId: applied ? activeRule.id : undefined,
      appliedTags: directAppliedTags,
      ...(activeRule.autoCaptureSnapshot ? { autoCaptureSnapshot: true } : null),
      ...(activeRule.autoAddToReadLater ? { autoAddToReadLater: true } : null)
    }
  }

  let movedToFolderId: string | undefined
  const targetFolderId = await ensureFolderPathInTree(rootFolders, selectedTargetFolderPath, deps.createFolder)
  if (targetFolderId && targetFolderId !== currentFolderId) {
    await deps.moveBookmark(bookmarkId, targetFolderId)
    movedToFolderId = targetFolderId
  }

  const appliedTags: string[] = []
  if (activeRule.addTags.length > 0) {
    // Keep lock acquisition inside try/catch so a lock error never drops a completed move receipt.
    try {
      await withTagGovernanceLock(async () => {
        const finalRules = await deps.loadRules()
        const sameRule = finalRules.find((rule) => rule.id === activeRule.id && rule.enabled)
        const sameVersion =
          Boolean(sameRule) &&
          sameRule!.field === activeRule.field &&
          sameRule!.operator === activeRule.operator &&
          sameRule!.pattern === activeRule.pattern &&
          normalizeFolderPathForComparison(sameRule!.targetFolderPath) ===
            normalizeFolderPathForComparison(activeRule.targetFolderPath) &&
          matchesBookmarkRoutingRule(sameRule!, bookmarkMatchInput)
        if (sameVersion && sameRule!.addTags.length > 0) {
          await deps.addTagsToBookmark(bookmarkTagTarget, sameRule!.addTags)
          appliedTags.push(...sameRule!.addTags)
        }
      })
    } catch (tagError) {
      if (movedToFolderId) {
        console.warn('[Curator] 自动归类移动已完成，补充规则标签失败', tagError)
      } else {
        throw tagError
      }
    }
  }

  const hasTieredAction = Boolean(activeRule.autoCaptureSnapshot || activeRule.autoAddToReadLater)
  const applied = Boolean(movedToFolderId || appliedTags.length > 0 || hasTieredAction)
  return {
    applied,
    ruleId: applied ? activeRule.id : undefined,
    movedToFolderId,
    targetFolderPath: movedToFolderId ? selectedTargetFolderPath : undefined,
    appliedTags,
    ...(activeRule.autoCaptureSnapshot ? { autoCaptureSnapshot: true } : null),
    ...(activeRule.autoAddToReadLater ? { autoAddToReadLater: true } : null)
  }
}

export async function applyAutoRoutingForBookmark(
  bookmark: AutoRoutingBookmarkNode,
  dependencies: Partial<AutoRoutingDependencies> = {}
): Promise<AutoRoutingResult> {
  const bookmarkId = String(bookmark.id || '').trim()
  const bookmarkUrl = String(bookmark.url || '').trim()
  if (!bookmarkId || !/^https?:\/\//i.test(bookmarkUrl)) {
    return { applied: false, appliedTags: [] }
  }
  return enqueueAutoRoutingTask(() => applyAutoRoutingForBookmarkInternal(bookmark, dependencies))
}

export const runAutoRoutingForCreatedBookmark = applyAutoRoutingForBookmark

function getDefaultAutoCleanDependencies(): AutoCleanOnCreateDependencies {
  return {
    isEnabled: loadAutoCleanOnCreateEnabled,
    updateBookmark: (bookmarkId, changes) => updateBookmark(bookmarkId, changes),
    syncUrlChange: (entry) => syncBookmarkUrlChanges([entry], { mode: 'preserve-snapshot' })
  }
}

export async function runAutoCleanOnBookmarkCreated(
  bookmark: AutoCleanOnCreateBookmarkNode,
  dependencies: Partial<AutoCleanOnCreateDependencies> = {}
): Promise<AutoCleanOnCreateResult> {
  const bookmarkId = String(bookmark?.id || '').trim()
  const bookmarkUrl = String(bookmark?.url || '').trim()
  if (!bookmarkId || !/^https?:\/\//i.test(bookmarkUrl)) {
    return { cleaned: false }
  }

  const deps: AutoCleanOnCreateDependencies = {
    ...getDefaultAutoCleanDependencies(),
    ...dependencies
  }

  const enabled = Boolean(await deps.isEnabled())
  if (!enabled) {
    return { cleaned: false }
  }

  const cleanResult = cleanTrackingUrl(bookmarkUrl)
  if (!cleanResult.changed || cleanResult.cleanedUrl === bookmarkUrl) {
    return { cleaned: false }
  }

  await deps.updateBookmark(bookmarkId, { url: cleanResult.cleanedUrl })
  if (deps.syncUrlChange) {
    try {
      await deps.syncUrlChange({
        bookmarkId,
        previousUrl: cleanResult.originalUrl,
        nextUrl: cleanResult.cleanedUrl
      })
    } catch (syncError) {
      console.warn('[Curator] 新建书签自动净化后同步关联存储失败', syncError)
    }
  }
  return {
    cleaned: true,
    originalUrl: cleanResult.originalUrl,
    cleanedUrl: cleanResult.cleanedUrl,
    removedParams: cleanResult.removedParams
  }
}
