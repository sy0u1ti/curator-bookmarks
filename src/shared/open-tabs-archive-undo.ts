import { withSuppressedAutoBookmarkMutations } from './auto-mutation-suppression.js'
import { getFreshBookmarkTree, removeBookmark } from './bookmarks-api.js'
import {
  TAB_SESSIONS_ROOT_FOLDER_TITLE,
  buildTabSessionFolderTitle,
  type TabGroupLike
} from './tab-session-bookmarks.js'

export const T18A_COPY = {
  T18A_PREVIEW_TITLE: '确认归档 {count} 个标签页',
  T18A_PREVIEW_TARGET_ROW: '目标位置：{target}',
  T18A_PREVIEW_STRUCT_GROUPED: '将在「{target}」下新建文件夹「{folderName}」，并按浏览器标签页组创建 {groupCount} 个子文件夹（共 {count} 条书签）。',
  T18A_PREVIEW_STRUCT_NEW_FOLDER: '将在「{target}」下新建文件夹「{folderName}」，直接保存 {count} 条书签。',
  T18A_PREVIEW_STRUCT_EXISTING_FOLDER: '将直接把 {count} 条书签存入「{target}」，不额外新建子文件夹。',
  T18A_PREVIEW_SKIPPED_NOTE: '已自动跳过 {skippedCount} 个重复网址或非网页标签页。',
  T18A_PREVIEW_CLOSE_TOGGLE_LABEL: '归档后关闭原标签页',
  T18A_PREVIEW_CLOSE_CHECKED: '已勾选：归档完成后将自动关闭这 {count} 个原标签页。',
  T18A_PREVIEW_CLOSE_UNCHECKED: '未勾选：归档后将保留当前窗口中的所有原标签页不关闭。',
  T18A_PREVIEW_CONFIRM_IDLE: '确认归档',
  T18A_PREVIEW_CONFIRM_BUSY: '归档中…',
  T18A_PREVIEW_CANCEL: '取消',
  T18A_DONE_SAVED_ONLY: '已归档 {savedCount} 个标签页到「{target}」',
  T18A_DONE_SAVED_AND_CLOSED: '已归档 {savedCount} 个标签页到「{target}」，并关闭 {closedCount} 个原标签页',
  T18A_DONE_CLOSE_PARTIAL_FAIL: '已归档 {savedCount} 个标签页到「{target}」，但有 {failedCloseCount} 个原标签页未能关闭，请手动处理。',
  T18A_ACTION_VIEW_RESULT: '查看结果',
  T18A_ACTION_VIEW_RESULT_ARIA: '在书签列表中定位并查看「{target}」',
  T18A_ACTION_UNDO_IDLE: '撤销归档',
  T18A_ACTION_UNDO_BUSY: '撤销中…',
  T18A_ACTION_UNDO_ARIA: '撤销本次标签页归档（仅移除本次新建的书签与空文件夹）',
  T18A_UNDO_SAFETY_NOTE: '撤销只会移除本次新建的书签和仍为空的新建文件夹，绝不删除你后续新增或修改的内容；已关闭的标签页可在浏览器的“最近关闭的标签页”中重新打开。',
  T18A_UNDO_DONE_WITH_FOLDERS: '已撤销本次归档，移除了 {removedBookmarkCount} 条新建书签与 {removedFolderCount} 个空文件夹。',
  T18A_UNDO_DONE_BOOKMARKS_ONLY: '已撤销本次归档，移除了 {removedBookmarkCount} 条新建书签，原有目标文件夹保持不变。',
  T18A_UNDO_CONFLICT_PROTECTED: '已安全撤销 {removedBookmarkCount} 条新建书签；另有 {keptBookmarkCount} 条书签已被手动修改或移动、{keptFolderCount} 个文件夹包含其他内容，为防误删已自动保留。',
  T18A_UNDO_NOTHING_TO_REMOVE: '本次归档的书签已被手动修改、移动或删除，没有可自动移除的新建条目。',
  T18A_UNDO_FAIL: '撤销归档失败，未继续删除其余条目，请前往「全部书签」手动核对。',
  T18A_PREVIEW_TARGET_CHANGED_HINT: '目标文件夹名称或路径已更新为「{target}」，已刷新预览，请确认无误后再次点击「确认归档」。',
  T18A_PREVIEW_TARGET_MISSING_ERROR: '所选目标文件夹已被删除，未能开始归档；请重新选择目标文件夹后再试。',
  T18A_ARCHIVE_PARTIAL_FAIL_ROLLBACK: '归档写入中途失败，已自动回滚本次新建的书签与空文件夹，且未关闭任何原标签页；请稍后重试。',
  T18A_ARCHIVE_PARTIAL_FAIL_RETAINED: '归档写入中途失败，已保留本次新建的 {createdCount} 条书签且未关闭原标签页；可点击「撤销归档」清理或点「查看结果」核对。',
  T18A_ARCHIVE_WRITE_FAIL: '归档写入失败，未新建任何书签且未关闭原标签页；请检查目标文件夹状态后重试。',
  T18A_TAB_GROUP_QUERY_WARN: '暂时无法读取浏览器标签页组信息，本次将改为直接保存所有已选标签页，不影响归档内容。',
  T18A_FEEDBACK_DISMISS_ARIA: '关闭归档结果提示',
  T18A_ARCHIVE_PARTIAL_FAIL_RETAINED_FOLDERS: '归档写入中途失败，新建书签已清理且未关闭原标签页，但仍有 {folderCount} 个本次新建的文件夹未能自动删除；可点击「撤销归档」清理或点「查看结果」核对。',
  T18A_UNDO_DONE_FOLDERS_ONLY: '已撤销本次归档，移除了 {removedFolderCount} 个新建空文件夹。'
} as const

export interface ArchivedBookmarkSnapshot {
  id: string
  parentId: string
  title: string
  url: string
}

export interface OpenTabsArchiveUndoRecord {
  folderId: string
  folderTitle: string
  createdBookmarks: ArchivedBookmarkSnapshot[]
  createdFolderIds: string[]
}

export interface OpenTabsArchivePreviewTabInput {
  tabId: number
  title: string
  url: string
  domain?: string
  groupId?: number
}

interface OpenTabsArchivePreviewItem {
  tabId: number
  title: string
  url: string
  domain: string
}

interface OpenTabsArchivePreviewGroup {
  title: string
  items: OpenTabsArchivePreviewItem[]
}

export interface OpenTabsArchivePreview {
  structureMode: 'grouped' | 'new-folder' | 'existing-folder'
  parentId?: string
  createSubfolder: boolean
  targetFolderTitle: string
  folderName: string
  saveableCount: number
  skippedCount: number
  groupCount: number
  title: string
  targetRow: string
  structureSummary: string
  skippedNote: string
  tabGroupWarning: string
  closeCheckedHint: string
  closeUncheckedHint: string
  groups: OpenTabsArchivePreviewGroup[]
  ungroupedItems: OpenTabsArchivePreviewItem[]
}

type UndoOpenTabsArchiveStatus =
  | 'done-with-folders'
  | 'done-folders-only'
  | 'done-bookmarks-only'
  | 'conflict-protected'
  | 'nothing-to-remove'
  | 'failed'

export interface UndoOpenTabsArchiveResult {
  status: UndoOpenTabsArchiveStatus
  message: string
  removedBookmarkCount: number
  removedFolderCount: number
  keptBookmarkCount: number
  keptFolderCount: number
  retainedBookmarks: ArchivedBookmarkSnapshot[]
  retainedFolderIds: string[]
  error?: string
}

export interface UndoOpenTabsArchiveDeps {
  getBookmarkById?: (id: string) => Promise<chrome.bookmarks.BookmarkTreeNode | null>
  getChildren?: (folderId: string) => Promise<chrome.bookmarks.BookmarkTreeNode[] | null>
  removeBookmark?: (id: string) => Promise<void>
}

export interface ArchiveTargetIdentity {
  title: string
  ancestorTitles: string[]
  displayPath: string
}

export type LiveArchiveTargetCheckResult =
  | { status: 'ok'; path: string; identity: ArchiveTargetIdentity }
  | { status: 'changed'; path: string; identity: ArchiveTargetIdentity; hint: string }
  | { status: 'missing'; error: string }

export function formatT18aCopy(
  template: string,
  params: Record<string, string | number>
): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (token, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, key)) return token
    return String(params[key])
  })
}

function parseHttpUrl(rawUrl: string | undefined): URL | null {
  const trimmed = String(rawUrl ?? '').trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname)) {
      return parsed
    }
    return null
  } catch {
    return null
  }
}

export function buildOpenTabsArchivePreview(options: {
  tabs: readonly OpenTabsArchivePreviewTabInput[]
  parentId?: string
  targetFolderTitle?: string
  folderTitle?: string
  createSubfolder: boolean
  tabGroups?: readonly TabGroupLike[]
  tabGroupWarning?: string
  date?: Date
}): OpenTabsArchivePreview {
  const inputTabs = Array.isArray(options.tabs) ? options.tabs : []
  const seenUrls = new Set<string>()
  const tabGroupWarning = String(options.tabGroupWarning ?? '').trim()
  const flattenGroups = Boolean(tabGroupWarning)
  const saveable: Array<OpenTabsArchivePreviewItem & { groupId?: number }> = []

  for (const tab of inputTabs) {
    const parsed = parseHttpUrl(tab?.url)
    if (!parsed) continue
    const normalizedUrl = parsed.href
    if (seenUrls.has(normalizedUrl)) continue
    seenUrls.add(normalizedUrl)
    const trimmedTitle = String(tab?.title ?? '').trim()
    const groupId =
      !flattenGroups && typeof tab?.groupId === 'number' && Number.isFinite(tab.groupId) && tab.groupId >= 0
        ? tab.groupId
        : undefined
    saveable.push({
      tabId: tab.tabId,
      title: trimmedTitle || parsed.hostname || normalizedUrl,
      url: normalizedUrl,
      domain: String(tab?.domain ?? '').trim() || parsed.hostname,
      groupId
    })
  }

  const saveableCount = saveable.length
  const skippedCount = inputTabs.length - saveableCount
  const explicitParentId = String(options.parentId ?? '').trim()
  const willCreateSubfolder = Boolean(options.createSubfolder || !explicitParentId)
  const targetFolderTitle = willCreateSubfolder
    ? String(options.targetFolderTitle ?? '').trim() || TAB_SESSIONS_ROOT_FOLDER_TITLE
    : String(options.targetFolderTitle ?? '').trim() || '目标文件夹'
  const folderName = willCreateSubfolder
    ? String(options.folderTitle ?? '').trim() || buildTabSessionFolderTitle(options.date)
    : ''

  const groups: OpenTabsArchivePreviewGroup[] = []
  const ungroupedItems: OpenTabsArchivePreviewItem[] = []

  if (willCreateSubfolder && !flattenGroups && saveable.some((item) => typeof item.groupId === 'number')) {
    const groupedBuckets = new Map<number, OpenTabsArchivePreviewItem[]>()
    for (const item of saveable) {
      const plain: OpenTabsArchivePreviewItem = {
        tabId: item.tabId,
        title: item.title,
        url: item.url,
        domain: item.domain
      }
      if (typeof item.groupId !== 'number') {
        ungroupedItems.push(plain)
        continue
      }
      const bucket = groupedBuckets.get(item.groupId)
      if (bucket) bucket.push(plain)
      else groupedBuckets.set(item.groupId, [plain])
    }

    const groupMetaById = new Map<number, TabGroupLike>()
    const orderedGroupIds: number[] = []
    const seenGroupIds = new Set<number>()
    for (const group of options.tabGroups ?? []) {
      if (typeof group?.id !== 'number' || !Number.isFinite(group.id)) continue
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

    const unnamedTotal = orderedGroupIds.filter(
      (id) => !String(groupMetaById.get(id)?.title ?? '').trim()
    ).length
    let unnamedIndex = 0
    for (const groupId of orderedGroupIds) {
      const items = groupedBuckets.get(groupId) ?? []
      if (!items.length) continue
      let groupTitle = String(groupMetaById.get(groupId)?.title ?? '').trim()
      if (!groupTitle) {
        unnamedIndex += 1
        groupTitle = unnamedTotal > 1 ? `未命名分组 ${unnamedIndex}` : '未命名分组'
      }
      groups.push({ title: groupTitle, items })
    }
  } else {
    for (const item of saveable) {
      ungroupedItems.push({
        tabId: item.tabId,
        title: item.title,
        url: item.url,
        domain: item.domain
      })
    }
  }

  const structureMode: OpenTabsArchivePreview['structureMode'] = !willCreateSubfolder
    ? 'existing-folder'
    : groups.length > 0
      ? 'grouped'
      : 'new-folder'

  const structureSummary =
    structureMode === 'grouped'
      ? formatT18aCopy(T18A_COPY.T18A_PREVIEW_STRUCT_GROUPED, {
          target: targetFolderTitle,
          folderName,
          groupCount: groups.length,
          count: saveableCount
        })
      : structureMode === 'new-folder'
        ? formatT18aCopy(T18A_COPY.T18A_PREVIEW_STRUCT_NEW_FOLDER, {
            target: targetFolderTitle,
            folderName,
            count: saveableCount
          })
        : formatT18aCopy(T18A_COPY.T18A_PREVIEW_STRUCT_EXISTING_FOLDER, {
            target: targetFolderTitle,
            count: saveableCount
          })

  return {
    structureMode,
    parentId: explicitParentId || undefined,
    createSubfolder: willCreateSubfolder,
    targetFolderTitle,
    folderName,
    saveableCount,
    skippedCount,
    groupCount: groups.length,
    title: formatT18aCopy(T18A_COPY.T18A_PREVIEW_TITLE, { count: saveableCount }),
    targetRow: formatT18aCopy(T18A_COPY.T18A_PREVIEW_TARGET_ROW, { target: targetFolderTitle }),
    structureSummary,
    skippedNote:
      skippedCount > 0
        ? formatT18aCopy(T18A_COPY.T18A_PREVIEW_SKIPPED_NOTE, { skippedCount })
        : '',
    tabGroupWarning,
    closeCheckedHint: formatT18aCopy(T18A_COPY.T18A_PREVIEW_CLOSE_CHECKED, { count: saveableCount }),
    closeUncheckedHint: T18A_COPY.T18A_PREVIEW_CLOSE_UNCHECKED,
    groups,
    ungroupedItems
  }
}

function formatArchiveTargetSegment(rawTitle: string): string {
  const title = rawTitle || '未命名文件夹'
  return title.includes('>') ? `『${title}』` : title
}

function formatArchiveTargetDisplayPath(ancestorTitles: readonly string[], title: string): string {
  return [...ancestorTitles, title].map(formatArchiveTargetSegment).join(' > ')
}

export async function resolveLiveArchiveTargetIdentity(
  folderId: string,
  readTree: () => Promise<chrome.bookmarks.BookmarkTreeNode[]> = getFreshBookmarkTree
): Promise<ArchiveTargetIdentity | null> {
  const normalizedId = String(folderId || '').trim()
  if (!normalizedId) return null
  const tree = await readTree()

  const walk = (
    nodes: readonly chrome.bookmarks.BookmarkTreeNode[] | undefined,
    ancestors: string[]
  ): ArchiveTargetIdentity | null => {
    if (!Array.isArray(nodes)) return null
    for (const node of nodes) {
      if (!node || node.url) continue
      const nodeId = String(node.id ?? '')
      const rawTitle = String(node.title ?? '')
      if (nodeId === normalizedId) {
        return {
          title: rawTitle,
          ancestorTitles: ancestors,
          displayPath: formatArchiveTargetDisplayPath(ancestors, rawTitle)
        }
      }
      const nextAncestors = nodeId === '0' ? ancestors : [...ancestors, rawTitle]
      const found = walk(node.children, nextAncestors)
      if (found) return found
    }
    return null
  }

  return walk(tree, [])
}

function isSameArchiveTargetIdentity(
  left: ArchiveTargetIdentity,
  right: ArchiveTargetIdentity
): boolean {
  if (left.title !== right.title) return false
  if (left.ancestorTitles.length !== right.ancestorTitles.length) return false
  for (let i = 0; i < left.ancestorTitles.length; i += 1) {
    if (left.ancestorTitles[i] !== right.ancestorTitles[i]) return false
  }
  return true
}

export async function verifyLiveArchiveTargetFolder(
  folderId: string,
  expectedIdentity: ArchiveTargetIdentity,
  readTree: () => Promise<chrome.bookmarks.BookmarkTreeNode[]> = getFreshBookmarkTree
): Promise<LiveArchiveTargetCheckResult> {
  const liveIdentity = await resolveLiveArchiveTargetIdentity(folderId, readTree)
  if (!liveIdentity) {
    return {
      status: 'missing',
      error: T18A_COPY.T18A_PREVIEW_TARGET_MISSING_ERROR
    }
  }
  if (!isSameArchiveTargetIdentity(liveIdentity, expectedIdentity)) {
    return {
      status: 'changed',
      path: liveIdentity.displayPath,
      identity: liveIdentity,
      hint: formatT18aCopy(T18A_COPY.T18A_PREVIEW_TARGET_CHANGED_HINT, {
        target: liveIdentity.displayPath
      })
    }
  }
  return { status: 'ok', path: liveIdentity.displayPath, identity: liveIdentity }
}

export function formatOpenTabsArchiveDoneMessage(result: {
  folderTitle: string
  savedCount: number
  closedCount: number
  failedCloseCount?: number
  closeError?: string
}): string {
  const failedCloseCount = Math.max(0, Number(result.failedCloseCount) || 0)
  if (failedCloseCount > 0 || Boolean(result.closeError)) {
    return formatT18aCopy(T18A_COPY.T18A_DONE_CLOSE_PARTIAL_FAIL, {
      savedCount: result.savedCount,
      target: result.folderTitle,
      failedCloseCount: failedCloseCount || result.savedCount
    })
  }
  if (result.closedCount > 0) {
    return formatT18aCopy(T18A_COPY.T18A_DONE_SAVED_AND_CLOSED, {
      savedCount: result.savedCount,
      target: result.folderTitle,
      closedCount: result.closedCount
    })
  }
  return formatT18aCopy(T18A_COPY.T18A_DONE_SAVED_ONLY, {
    savedCount: result.savedCount,
    target: result.folderTitle
  })
}

const CONFIRMED_MISSING_BOOKMARK_RE = /^(?:Can't find bookmark for id\.?|No bookmark found\.?)$/i

function isConfirmedMissingBookmarkError(error: unknown): boolean {
  const message = (error instanceof Error ? error.message : String(error ?? '')).trim()
  return CONFIRMED_MISSING_BOOKMARK_RE.test(message)
}

function isValidBookmarkItemNode(
  node: unknown,
  expectedId: string
): node is chrome.bookmarks.BookmarkTreeNode & {
  id: string
  title: string
  url: string
  parentId: string
} {
  if (!node || typeof node !== 'object') return false
  const candidate = node as Record<string, unknown>
  return (
    typeof candidate.id === 'string' &&
    candidate.id === expectedId &&
    typeof candidate.title === 'string' &&
    typeof candidate.url === 'string' &&
    typeof candidate.parentId === 'string'
  )
}

// URL.canParse needs Chrome 120, while the manifest supports Chrome 116.
function isParsableUrl(value: string): boolean {
  try {
    new URL(value)
    return true
  } catch {
    return false
  }
}

function isValidFolderChildNode(node: unknown, folderId: string): boolean {
  if (!node || typeof node !== 'object') return false
  const { id, parentId, title, url, children } = node as Record<string, unknown>
  return (
    typeof id === 'string' &&
    id.trim() !== '' &&
    typeof title === 'string' &&
    (parentId === undefined || parentId === folderId) &&
    (url === undefined
      ? children === undefined || Array.isArray(children)
      : typeof url === 'string' && isParsableUrl(url) && children === undefined)
  )
}

function areValidFolderChildren(children: unknown, folderId: string): boolean {
  if (!Array.isArray(children)) return false
  // Array methods such as every() skip the holes of a sparse receipt, so walk it by index.
  for (let i = 0; i < children.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(children, i) || !isValidFolderChildNode(children[i], folderId)) return false
  }
  return true
}

async function readStrictBookmarkById(
  bookmarkId: string
): Promise<chrome.bookmarks.BookmarkTreeNode | null> {
  const normalizedId = String(bookmarkId || '').trim()
  if (!normalizedId) return null
  if (typeof chrome === 'undefined' || typeof chrome.bookmarks?.get !== 'function') {
    throw new Error('当前环境不支持读取书签信息。')
  }
  return new Promise<chrome.bookmarks.BookmarkTreeNode | null>((resolve, reject) => {
    let settled = false
    const finishNodes = (nodes: unknown) => {
      if (settled) return
      settled = true
      if (!Array.isArray(nodes)) {
        reject(new Error('书签查询回执无效。'))
        return
      }
      if (nodes.length === 0) {
        resolve(null)
        return
      }
      const first = nodes[0]
      if (nodes.length !== 1 || !isValidBookmarkItemNode(first, normalizedId)) {
        reject(new Error('书签查询回执字段不完整。'))
        return
      }
      resolve(first)
    }
    const finishErr = (err: unknown) => {
      if (settled) return
      settled = true
      if (isConfirmedMissingBookmarkError(err)) {
        resolve(null)
        return
      }
      reject(err instanceof Error ? err : new Error(String(err || '读取书签失败')))
    }
    try {
      const maybePromise = chrome.bookmarks.get(normalizedId, (nodes) => {
        const lastError = chrome.runtime?.lastError
        if (lastError) {
          finishErr(new Error(lastError.message))
          return
        }
        finishNodes(nodes)
      }) as unknown as Promise<chrome.bookmarks.BookmarkTreeNode[]> | undefined
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then((nodes) => {
          const lastError = chrome.runtime?.lastError
          if (lastError) {
            finishErr(new Error(lastError.message))
            return
          }
          finishNodes(nodes)
        }, finishErr)
      }
    } catch (syncError) {
      finishErr(syncError)
    }
  })
}

async function readStrictFolderChildren(
  folderId: string
): Promise<chrome.bookmarks.BookmarkTreeNode[] | null> {
  const normalizedId = String(folderId || '').trim()
  if (!normalizedId) return null
  if (typeof chrome === 'undefined' || typeof chrome.bookmarks?.getChildren !== 'function') {
    throw new Error('当前环境不支持读取文件夹子项。')
  }
  return new Promise<chrome.bookmarks.BookmarkTreeNode[] | null>((resolve, reject) => {
    let settled = false
    const finishNodes = (nodes: unknown) => {
      if (settled) return
      settled = true
      if (!Array.isArray(nodes)) {
        reject(new Error('文件夹子项回执无效。'))
        return
      }
      resolve(nodes as chrome.bookmarks.BookmarkTreeNode[])
    }
    const finishErr = (err: unknown) => {
      if (settled) return
      settled = true
      if (isConfirmedMissingBookmarkError(err)) {
        resolve(null)
        return
      }
      reject(err instanceof Error ? err : new Error(String(err || '读取文件夹子项失败')))
    }
    try {
      const maybePromise = chrome.bookmarks.getChildren(normalizedId, (nodes) => {
        const lastError = chrome.runtime?.lastError
        if (lastError) {
          finishErr(new Error(lastError.message))
          return
        }
        finishNodes(nodes)
      }) as unknown as Promise<chrome.bookmarks.BookmarkTreeNode[]> | undefined
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then((nodes) => {
          const lastError = chrome.runtime?.lastError
          if (lastError) {
            finishErr(new Error(lastError.message))
            return
          }
          finishNodes(nodes)
        }, finishErr)
      }
    } catch (syncError) {
      finishErr(syncError)
    }
  })
}

export async function undoOpenTabsArchive(
  record: OpenTabsArchiveUndoRecord,
  deps?: UndoOpenTabsArchiveDeps
): Promise<UndoOpenTabsArchiveResult> {
  const readBookmark = deps?.getBookmarkById ?? readStrictBookmarkById
  const readChildren = deps?.getChildren ?? readStrictFolderChildren
  const removeNode = deps?.removeBookmark ?? removeBookmark

  const seenBookmarkIds = new Set<string>()
  const bookmarks: ArchivedBookmarkSnapshot[] = []
  for (const item of record.createdBookmarks ?? []) {
    const id = String(item?.id ?? '').trim()
    if (!id || seenBookmarkIds.has(id)) continue
    seenBookmarkIds.add(id)
    bookmarks.push({
      id,
      parentId: String(item.parentId ?? '').trim(),
      title: String(item.title ?? ''),
      url: String(item.url ?? '')
    })
  }

  const seenFolderIds = new Set<string>()
  const createdFolderIds: string[] = []
  for (const rawId of record.createdFolderIds ?? []) {
    const id = String(rawId ?? '').trim()
    if (!id || seenFolderIds.has(id)) continue
    seenFolderIds.add(id)
    createdFolderIds.push(id)
  }

  let removedBookmarkCount = 0
  let removedFolderCount = 0
  let keptBookmarkCount = 0
  let keptFolderCount = 0
  const retainedBookmarks: ArchivedBookmarkSnapshot[] = []
  const retainedFolderIdSet = new Set<string>()

  const getOrderedRetainedFolders = (): string[] =>
    createdFolderIds.filter((id) => retainedFolderIdSet.has(id))

  return withSuppressedAutoBookmarkMutations(async () => {
    for (let i = 0; i < bookmarks.length; i += 1) {
      const snapshot = bookmarks[i]
      let current: chrome.bookmarks.BookmarkTreeNode | null
      try {
        current = await readBookmark(snapshot.id)
      } catch (reason) {
        console.warn('[open-tabs-archive-undo] read bookmark failed during undo', reason)
        retainedBookmarks.push(...bookmarks.slice(i))
        for (const id of createdFolderIds) retainedFolderIdSet.add(id)
        return {
          status: 'failed',
          message: T18A_COPY.T18A_UNDO_FAIL,
          removedBookmarkCount,
          removedFolderCount,
          keptBookmarkCount,
          keptFolderCount,
          retainedBookmarks,
          retainedFolderIds: getOrderedRetainedFolders(),
          error: reason instanceof Error ? reason.message : String(reason)
        }
      }

      if (current === null) {
        continue
      }
      if (!isValidBookmarkItemNode(current, snapshot.id)) {
        console.warn('[open-tabs-archive-undo] malformed bookmark node during undo', snapshot.id)
        retainedBookmarks.push(...bookmarks.slice(i))
        for (const id of createdFolderIds) retainedFolderIdSet.add(id)
        return {
          status: 'failed',
          message: T18A_COPY.T18A_UNDO_FAIL,
          removedBookmarkCount,
          removedFolderCount,
          keptBookmarkCount,
          keptFolderCount,
          retainedBookmarks,
          retainedFolderIds: getOrderedRetainedFolders(),
          error: 'INVALID_BOOKMARK_RECEIPT'
        }
      }

      const unchanged =
        current.title === snapshot.title &&
        current.url === snapshot.url &&
        current.parentId.trim() === snapshot.parentId

      if (!unchanged) {
        keptBookmarkCount += 1
        retainedBookmarks.push(snapshot)
        continue
      }

      try {
        await removeNode(snapshot.id)
        removedBookmarkCount += 1
      } catch (reason) {
        console.warn('[open-tabs-archive-undo] remove bookmark failed during undo', reason)
        retainedBookmarks.push(...bookmarks.slice(i))
        for (const id of createdFolderIds) retainedFolderIdSet.add(id)
        return {
          status: 'failed',
          message: T18A_COPY.T18A_UNDO_FAIL,
          removedBookmarkCount,
          removedFolderCount,
          keptBookmarkCount,
          keptFolderCount,
          retainedBookmarks,
          retainedFolderIds: getOrderedRetainedFolders(),
          error: reason instanceof Error ? reason.message : String(reason)
        }
      }
    }

    for (let index = createdFolderIds.length - 1; index >= 0; index -= 1) {
      const folderId = createdFolderIds[index]
      let children: chrome.bookmarks.BookmarkTreeNode[] | null
      try {
        children = await readChildren(folderId)
      } catch (reason) {
        console.warn('[open-tabs-archive-undo] read folder children failed during undo', reason)
        for (let rem = 0; rem <= index; rem += 1) retainedFolderIdSet.add(createdFolderIds[rem])
        return {
          status: 'failed',
          message: T18A_COPY.T18A_UNDO_FAIL,
          removedBookmarkCount,
          removedFolderCount,
          keptBookmarkCount,
          keptFolderCount,
          retainedBookmarks,
          retainedFolderIds: getOrderedRetainedFolders(),
          error: reason instanceof Error ? reason.message : String(reason)
        }
      }

      if (children === null) {
        continue
      }
      if (!areValidFolderChildren(children, folderId)) {
        console.warn('[open-tabs-archive-undo] malformed folder children receipt during undo', folderId)
        for (let rem = 0; rem <= index; rem += 1) retainedFolderIdSet.add(createdFolderIds[rem])
        return {
          status: 'failed',
          message: T18A_COPY.T18A_UNDO_FAIL,
          removedBookmarkCount,
          removedFolderCount,
          keptBookmarkCount,
          keptFolderCount,
          retainedBookmarks,
          retainedFolderIds: getOrderedRetainedFolders(),
          error: 'INVALID_FOLDER_CHILDREN_RECEIPT'
        }
      }

      if (children.length > 0) {
        keptFolderCount += 1
        retainedFolderIdSet.add(folderId)
        continue
      }

      try {
        await removeNode(folderId)
        removedFolderCount += 1
      } catch (reason) {
        console.warn('[open-tabs-archive-undo] remove empty folder failed during undo', reason)
        for (let rem = 0; rem <= index; rem += 1) retainedFolderIdSet.add(createdFolderIds[rem])
        return {
          status: 'failed',
          message: T18A_COPY.T18A_UNDO_FAIL,
          removedBookmarkCount,
          removedFolderCount,
          keptBookmarkCount,
          keptFolderCount,
          retainedBookmarks,
          retainedFolderIds: getOrderedRetainedFolders(),
          error: reason instanceof Error ? reason.message : String(reason)
        }
      }
    }

    const retainedFolderIds = getOrderedRetainedFolders()

    const onlyFoldersKept = bookmarks.length === 0 && keptFolderCount > 0
    if (removedBookmarkCount === 0 && removedFolderCount === 0 && !onlyFoldersKept) {
      return {
        status: 'nothing-to-remove',
        message: T18A_COPY.T18A_UNDO_NOTHING_TO_REMOVE,
        removedBookmarkCount,
        removedFolderCount,
        keptBookmarkCount,
        keptFolderCount,
        retainedBookmarks,
        retainedFolderIds
      }
    }

    if (keptBookmarkCount > 0 || keptFolderCount > 0) {
      return {
        status: 'conflict-protected',
        message: formatT18aCopy(T18A_COPY.T18A_UNDO_CONFLICT_PROTECTED, {
          removedBookmarkCount,
          keptBookmarkCount,
          keptFolderCount
        }),
        removedBookmarkCount,
        removedFolderCount,
        keptBookmarkCount,
        keptFolderCount,
        retainedBookmarks,
        retainedFolderIds
      }
    }

    if (removedBookmarkCount === 0 && removedFolderCount > 0) {
      return {
        status: 'done-folders-only',
        message: formatT18aCopy(T18A_COPY.T18A_UNDO_DONE_FOLDERS_ONLY, {
          removedFolderCount
        }),
        removedBookmarkCount,
        removedFolderCount,
        keptBookmarkCount,
        keptFolderCount,
        retainedBookmarks,
        retainedFolderIds
      }
    }

    if (removedFolderCount > 0) {
      return {
        status: 'done-with-folders',
        message: formatT18aCopy(T18A_COPY.T18A_UNDO_DONE_WITH_FOLDERS, {
          removedBookmarkCount,
          removedFolderCount
        }),
        removedBookmarkCount,
        removedFolderCount,
        keptBookmarkCount,
        keptFolderCount,
        retainedBookmarks,
        retainedFolderIds
      }
    }

    return {
      status: 'done-bookmarks-only',
      message: formatT18aCopy(T18A_COPY.T18A_UNDO_DONE_BOOKMARKS_ONLY, {
        removedBookmarkCount
      }),
      removedBookmarkCount,
      removedFolderCount,
      keptBookmarkCount,
      keptFolderCount,
      retainedBookmarks,
      retainedFolderIds
    }
  })
}
