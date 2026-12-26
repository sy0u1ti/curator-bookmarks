import { BOOKMARKS_BAR_ID } from '../shared/constants.js'
import { createBookmark, getBookmarkById, getBookmarkTree } from '../shared/bookmarks-api.js'
import { extractBookmarkData, findBookmarksBar } from '../shared/bookmark-tree.js'
import {
  decideDirectPageFetch,
  getDirectPageFetchOriginPattern
} from '../options/sections/content-extraction.js'
import {
  captureLiveTabBookmarkSnapshot,
  captureSingleBookmarkSnapshot,
  type CaptureLiveTabBookmarkSnapshotInput,
  type CaptureLiveTabBookmarkSnapshotResult,
  type CaptureSingleBookmarkSnapshotInput,
  type CaptureSingleBookmarkSnapshotResult,
  type SnapshotCapturePermissionsApi
} from '../shared/content-snapshot-capture.js'
import { isSafeSnapshotExternalUrl } from '../shared/content-snapshot-reader.js'
import {
  loadContentSnapshotIndex,
  saveContentSnapshotFromContext,
  type ContentSnapshotSaveInput,
  type ContentSnapshotIndex,
  type ContentSnapshotRecord
} from '../shared/content-snapshots.js'
import { withSuppressedAutoBookmarkMutations } from '../shared/auto-mutation-suppression.js'
import { loadInboxSettings, type InboxSettings } from '../shared/inbox.js'
import { isSearchContentForBookmark } from '../shared/search/content-identity.js'
import { cleanTrackingUrl, loadAutoCleanOnCreateEnabled } from '../shared/url-cleaner.js'
import { buildOriginPatternForLiveTab } from '../shared/live-tab-capture.js'
import { isSameArchivePageUrl } from './archive-bundle-helpers.js'
import type { SinglePageArchiveFormat } from './archive-formats.js'
import { isAuthorizedArchivePage } from './archive-single-source.js'

export interface ArchiveOriginPermissionDecision {
  originPattern: string
  granted: boolean
}

export interface SinglePageArchivePermission {
  denied: 'mhtml' | 'site' | null
  originPermission: ArchiveOriginPermissionDecision | null
}

/** Carries approved copy that is safe to show as is. */
export class ArchiveSourceTabError extends Error {}

/** The source tab no longer shows the page this operation was started for. */
export class ArchiveSourceChangedError extends Error {}

export interface ArchiveSavePermissionResult {
  pageCaptureGranted: boolean
  snapshotOriginPermission: ArchiveOriginPermissionDecision | null
}

export interface ArchiveLibraryState {
  available: boolean
  bookmarked: boolean
  bookmarkId: string
  bookmarkTitle: string
  bookmarkUrl: string
  folderPath: string
  hasSnapshot: boolean
  snapshotExtractedAt: number | null
  snapshotHasFullText: boolean
}

interface ArchiveInboxCaptureResult {
  id: string
  title: string
  url: string
}

export interface ArchiveLibraryDeps {
  getTree?: () => Promise<chrome.bookmarks.BookmarkTreeNode[]>
  getBookmark?: (bookmarkId: string) => Promise<chrome.bookmarks.BookmarkTreeNode | null>
  createNewBookmark?: (details: chrome.bookmarks.CreateDetails) => Promise<chrome.bookmarks.BookmarkTreeNode>
  captureToInbox?: (input: { url: string; title: string }) => Promise<ArchiveInboxCaptureResult>
  loadSnapshots?: () => Promise<ContentSnapshotIndex>
  loadInboxConfig?: () => Promise<InboxSettings>
  loadAutoCleanEnabled?: () => Promise<boolean>
  withSuppressedMutations?: <T>(operation: () => Promise<T>) => Promise<T>
  captureSnapshot?: (input: CaptureSingleBookmarkSnapshotInput) => Promise<CaptureSingleBookmarkSnapshotResult>
  captureLiveTabSnapshot?: (input: CaptureLiveTabBookmarkSnapshotInput) => Promise<CaptureLiveTabBookmarkSnapshotResult>
}

export interface ArchiveLibrarySyncResult {
  ok: boolean
  stage: 'bookmark' | 'snapshot' | 'done'
  bookmarkId: string
  bookmarkCreated: boolean
  folderPath: string
  snapshotRecord: ContentSnapshotRecord | null
  error: string
}

export function parseArchiveTabId(value: string | null): number | null {
  if (!value || !/^\d+$/.test(value)) return null
  const tabId = Number(value)
  return Number.isSafeInteger(tabId) && tabId >= 0 && tabId <= 2147483647 ? tabId : null
}

export function getPageArchiveFilename(title: string, now = new Date()): string {
  const stem = String(title || '网页存档').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').trim().slice(0, 90) || '网页存档'
  return `${stem}-${now.toISOString().slice(0, 10)}.mhtml`
}

export function getArchiveSourceTab(tabId: number): Promise<chrome.tabs.Tab> {
  return new Promise((resolve, reject) => chrome.tabs.get(tabId, tab => {
    const error = chrome.runtime.lastError
    if (error || !tab) reject(new ArchiveSourceTabError('来源标签页已关闭，请回到要保存的网页重新发起存档。'))
    else if (tab.url && !/^https?:\/\//i.test(tab.url)) reject(new ArchiveSourceTabError('仅支持普通 HTTP/HTTPS 网页。'))
    else resolve(tab)
  }))
}

export function requestPageCapturePermission(): Promise<boolean> {
  // Invoke directly from the Save button, while Chrome's user gesture is active.
  return new Promise((resolve, reject) => chrome.permissions.request({ permissions: ['pageCapture'] }, granted => {
    const error = chrome.runtime.lastError
    if (error) reject(new Error(error.message))
    else resolve(granted)
  }))
}

export function resolveArchiveSnapshotOriginPattern(rawUrl: string | undefined): string {
  const normalizedUrl = String(rawUrl || '').trim()
  if (!isSafeSnapshotExternalUrl(normalizedUrl)) return ''
  const preflight = decideDirectPageFetch(normalizedUrl, true)
  if (!preflight.allowed) return ''
  return preflight.originPattern || getDirectPageFetchOriginPattern(normalizedUrl) || ''
}

function containsChromePermissions(query: chrome.permissions.Permissions): Promise<boolean> {
  return new Promise((resolve, reject) => chrome.permissions.contains(query, (has) => {
    const error = chrome.runtime.lastError
    if (error) reject(new Error(error.message))
    else resolve(Boolean(has))
  }))
}

export function requestArchiveSnapshotOriginPermission(originPattern: string): Promise<boolean> {
  return new Promise((resolve, reject) => chrome.permissions.request({ origins: [originPattern] }, granted => {
    const error = chrome.runtime.lastError
    if (error) reject(new Error(error.message))
    else resolve(Boolean(granted))
  }))
}

export function requestArchiveSavePermissions(
  options: { snapshotOriginPattern?: string } = {}
): Promise<ArchiveSavePermissionResult> {
  const originPattern = String(options.snapshotOriginPattern || '').trim()
  if (!originPattern) {
    return requestPageCapturePermission().then((pageCaptureGranted) => ({
      pageCaptureGranted,
      snapshotOriginPermission: null
    }))
  }
  return new Promise((resolve, reject) => chrome.permissions.request(
    { permissions: ['pageCapture'], origins: [originPattern] },
    granted => {
      const error = chrome.runtime.lastError
      if (error) {
        reject(new Error(error.message))
        return
      }
      if (granted) {
        resolve({
          pageCaptureGranted: true,
          snapshotOriginPermission: { originPattern, granted: true }
        })
        return
      }
      containsChromePermissions({ permissions: ['pageCapture'] }).then((hasPageCapture) => {
        resolve({
          pageCaptureGranted: hasPageCapture,
          snapshotOriginPermission: { originPattern, granted: false }
        })
      }).catch(reject)
    }
  ))
}

/** Call directly from the click: the permission prompt starts before this returns. */
export async function requestSinglePageArchivePermission(
  format: SinglePageArchiveFormat,
  sourceUrl: string,
  syncToLibrary: boolean
): Promise<SinglePageArchivePermission> {
  if (format === 'mhtml') {
    const snapshotOriginPattern = syncToLibrary ? resolveArchiveSnapshotOriginPattern(sourceUrl) : ''
    const result = await requestArchiveSavePermissions({ snapshotOriginPattern })
    const originPermission = result.snapshotOriginPermission
    const denied = !result.pageCaptureGranted ? 'mhtml' : originPermission && !originPermission.granted ? 'site' : null
    return { denied, originPermission }
  }
  const originPattern = buildOriginPatternForLiveTab(sourceUrl)
  const granted = await requestArchiveSnapshotOriginPermission(originPattern)
  return { denied: granted ? null : 'site', originPermission: { originPattern, granted } }
}

export function capturePageArchive(tabId: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (!chrome.pageCapture?.saveAsMHTML) { reject(new Error('当前浏览器不支持页面存档，请使用 Chrome。')); return }
    chrome.pageCapture.saveAsMHTML({ tabId }, blob => {
      const error = chrome.runtime.lastError
      if (error || !blob?.size) reject(new Error(error?.message || '页面未能生成离线副本，请保持来源页打开后重试。'))
      else resolve(blob)
    })
  })
}

export function isArchiveBookmarkApiAvailable(): boolean {
  return typeof chrome !== 'undefined' && typeof chrome.bookmarks?.getTree === 'function'
}

/** Servers never see the fragment, so a routed page cannot be fetched again by its address. */
function hasPageRoute(rawUrl: string): boolean {
  const withoutHash = new URL(rawUrl)
  withoutHash.hash = ''
  return !isSameArchivePageUrl(rawUrl, withoutHash.href)
}

function hasUsableSnapshot(record: ContentSnapshotRecord | null | undefined): record is ContentSnapshotRecord {
  if (!record || !record.snapshotId) return false
  return Boolean(String(record.summary || '').trim() || record.hasFullText || (Array.isArray(record.headings) && record.headings.length > 0))
}

function emptyLibraryState(available: boolean): ArchiveLibraryState {
  return {
    available,
    bookmarked: false,
    bookmarkId: '',
    bookmarkTitle: '',
    bookmarkUrl: '',
    folderPath: '',
    hasSnapshot: false,
    snapshotExtractedAt: null,
    snapshotHasFullText: false
  }
}

async function sendArchiveInboxCapture(input: { url: string; title: string }): Promise<ArchiveInboxCaptureResult> {
  if (typeof chrome === 'undefined' || typeof chrome.runtime?.sendMessage !== 'function') {
    throw new Error('扩展后台通道不可用，无法写入待整理，请刷新后重试。')
  }
  const response = await new Promise<{ ok?: boolean; result?: ArchiveInboxCaptureResult; error?: string } | undefined>((resolve, reject) => {
    let settled = false
    const finish = (value?: { ok?: boolean; result?: ArchiveInboxCaptureResult; error?: string }, error?: Error) => {
      if (settled) return
      settled = true
      if (error) reject(error)
      else resolve(value)
    }
    try {
      const maybePromise = chrome.runtime.sendMessage(
        { type: 'inbox:capture', url: input.url, title: input.title, source: 'page-archive', silent: true },
        (reply) => {
          const runtimeError = chrome.runtime?.lastError
          if (runtimeError) finish(undefined, new Error(runtimeError.message))
          else finish(reply as { ok?: boolean; result?: ArchiveInboxCaptureResult; error?: string } | undefined)
        }
      ) as unknown as Promise<{ ok?: boolean; result?: ArchiveInboxCaptureResult; error?: string }> | undefined
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(
          (reply) => finish(reply),
          (error) => finish(undefined, error instanceof Error ? error : new Error(String(error || '写入待整理失败。')))
        )
      }
    } catch (error) {
      finish(undefined, error instanceof Error ? error : new Error(String(error || '写入待整理失败。')))
    }
  })
  if (!response || response.ok !== true || !response.result?.id) {
    throw new Error(String(response?.error || '').trim() || '写入待整理失败，请稍后重试。')
  }
  return {
    id: String(response.result.id),
    title: String(response.result.title || input.title),
    url: String(response.result.url || input.url)
  }
}

export async function inspectArchiveSourceLibraryState(
  rawUrl: string,
  deps: ArchiveLibraryDeps = {}
): Promise<ArchiveLibraryState> {
  const canReadBookmarks = Boolean(deps.getTree) || isArchiveBookmarkApiAvailable()
  if (!canReadBookmarks) {
    return emptyLibraryState(false)
  }

  const normalizedUrl = String(rawUrl || '').trim()
  if (!/^https?:\/\//i.test(normalizedUrl)) {
    return emptyLibraryState(true)
  }

  const readTree = deps.getTree ?? getBookmarkTree
  const readSnapshots = deps.loadSnapshots ?? loadContentSnapshotIndex
  const [tree, snapshotIndex] = await Promise.all([readTree(), readSnapshots()])
  const rootNode = Array.isArray(tree) ? tree[0] : tree
  if (!rootNode) {
    return emptyLibraryState(true)
  }

  const extracted = extractBookmarkData(rootNode)
  const matchingBookmarks = extracted.bookmarks.filter((bookmark) => isSameArchivePageUrl(bookmark.url, normalizedUrl))
  if (!matchingBookmarks.length) {
    return emptyLibraryState(true)
  }

  const matched =
    matchingBookmarks.find((bookmark) => {
      const record = snapshotIndex.records[bookmark.id]
      return hasUsableSnapshot(record) && isSearchContentForBookmark({ url: bookmark.url }, record)
    }) || matchingBookmarks[0]
  const snapshotRecord = snapshotIndex.records[matched.id] || null
  const usableSnapshot = hasUsableSnapshot(snapshotRecord) && isSearchContentForBookmark({ url: matched.url }, snapshotRecord)

  return {
    available: true,
    bookmarked: true,
    bookmarkId: matched.id,
    bookmarkTitle: matched.title || matched.url,
    bookmarkUrl: matched.url,
    folderPath: matched.path || '书签栏',
    hasSnapshot: usableSnapshot,
    snapshotExtractedAt: usableSnapshot ? Number(snapshotRecord.extractedAt) || null : null,
    snapshotHasFullText: usableSnapshot ? Boolean(snapshotRecord.hasFullText) : false
  }
}

async function ensureArchiveSourceBookmark(
  source: { url: string; title?: string; existingBookmarkId?: string },
  deps: ArchiveLibraryDeps = {}
): Promise<{ bookmarkId: string; title: string; url: string; folderPath: string; created: boolean }> {
  const normalizedUrl = String(source.url || '').trim()
  if (!/^https?:\/\//i.test(normalizedUrl)) {
    throw new Error('仅支持将普通 HTTP/HTTPS 网页同步加入书签库。')
  }
  const cleanTitle = String(source.title || '').replace(/\s+/g, ' ').trim() || normalizedUrl
  const readTree = deps.getTree ?? getBookmarkTree
  const readBookmark = deps.getBookmark ?? getBookmarkById
  const createNewBookmark = deps.createNewBookmark ?? createBookmark

  const candidateId = String(source.existingBookmarkId || '').trim()
  if (candidateId) {
    const existingNode = await readBookmark(candidateId)
    if (existingNode?.id && existingNode.url) {
      if (isSameArchivePageUrl(existingNode.url, normalizedUrl)) {
        const tree = await readTree()
        const extracted = tree[0] ? extractBookmarkData(tree[0]) : null
        const bookmarkRecord = extracted?.bookmarkMap.get(String(existingNode.id))
        return {
          bookmarkId: String(existingNode.id),
          title: String(existingNode.title || cleanTitle),
          url: existingNode.url,
          folderPath: bookmarkRecord?.path || '书签栏',
          created: false
        }
      }
    }
  }

  const libraryState = await inspectArchiveSourceLibraryState(normalizedUrl, deps)
  if (libraryState.bookmarked && libraryState.bookmarkId) {
    return {
      bookmarkId: libraryState.bookmarkId,
      title: libraryState.bookmarkTitle || cleanTitle,
      url: libraryState.bookmarkUrl || normalizedUrl,
      folderPath: libraryState.folderPath || '书签栏',
      created: false
    }
  }

  let inboxSettings: InboxSettings | null = null
  try {
    const loadConfig = deps.loadInboxConfig ?? loadInboxSettings
    inboxSettings = await loadConfig()
  } catch (error) {
    console.warn('[Curator] 离线存档读取待整理配置失败，回退至默认书签栏', error)
  }

  if (inboxSettings?.enabled) {
    const captureInbox = deps.captureToInbox ?? sendArchiveInboxCapture
    const captured = await captureInbox({ url: normalizedUrl, title: cleanTitle })
    if (!captured?.id) {
      throw new Error('写入待整理失败，后台未返回书签标识。')
    }
    let folderPath = `书签栏 / ${inboxSettings.folderTitle || '待整理'}`
    try {
      const tree = await readTree()
      const extracted = tree[0] ? extractBookmarkData(tree[0]) : null
      folderPath = extracted?.bookmarkMap.get(String(captured.id))?.path || folderPath
    } catch (error) {
      console.warn('[Curator] 读取待整理书签目录路径失败', error)
    }
    return {
      bookmarkId: String(captured.id),
      title: String(captured.title || cleanTitle),
      url: String(captured.url || normalizedUrl),
      folderPath,
      created: true
    }
  }

  let bookmarkUrlToSave = normalizedUrl
  try {
    const readAutoClean = deps.loadAutoCleanEnabled ?? loadAutoCleanOnCreateEnabled
    if (await readAutoClean()) {
      const cleaned = cleanTrackingUrl(normalizedUrl)
      if (cleaned.changed && cleaned.cleanedUrl) {
        bookmarkUrlToSave = cleaned.cleanedUrl
      }
    }
  } catch (error) {
    console.warn('[Curator] 读取新建书签自动净化配置失败，保留原始链接', error)
  }

  const tree = await readTree()
  const bookmarksBar = tree[0] ? findBookmarksBar(tree[0]) : null
  const targetParentId = String(bookmarksBar?.id || BOOKMARKS_BAR_ID)
  const runSuppressed = deps.withSuppressedMutations ?? ((operation) =>
    withSuppressedAutoBookmarkMutations(operation, { reason: 'page-archive-save' })
  )
  const created = await runSuppressed(() => createNewBookmark({
    parentId: targetParentId,
    title: cleanTitle,
    url: bookmarkUrlToSave
  }))
  if (!created?.id) {
    throw new Error('创建书签失败，浏览器未返回书签标识。')
  }

  let folderPath = '书签栏'
  try {
    const nextTree = await readTree()
    const extracted = nextTree[0] ? extractBookmarkData(nextTree[0]) : null
    folderPath = extracted?.bookmarkMap.get(String(created.id))?.path || extracted?.folderMap.get(targetParentId)?.path || '书签栏'
  } catch (error) {
    console.warn('[Curator] 读取新创建书签目录路径失败', error)
  }

  return {
    bookmarkId: String(created.id),
    title: String(created.title || cleanTitle),
    url: String(created.url || bookmarkUrlToSave),
    folderPath,
    created: true
  }
}

export async function syncArchiveSourceToLibrary(
  source: {
    url: string
    title?: string
    tabId?: number | null
    existingBookmarkId?: string
    originPermission?: ArchiveOriginPermissionDecision | null
  },
  deps: ArchiveLibraryDeps = {}
): Promise<ArchiveLibrarySyncResult> {
  let ensured: { bookmarkId: string; title: string; url: string; folderPath: string; created: boolean }
  try {
    ensured = await ensureArchiveSourceBookmark(source, deps)
    if (!isSameArchivePageUrl(ensured.url, source.url)) {
      throw new ArchiveSourceChangedError(`Bookmark ${ensured.bookmarkId} belongs to another page`)
    }
  } catch (error) {
    console.warn('[Curator] 离线存档同步加入书签失败', error)
    return {
      ok: false,
      stage: 'bookmark',
      bookmarkId: '',
      bookmarkCreated: false,
      folderPath: '',
      snapshotRecord: null,
      error: error instanceof Error ? error.message : '同步加入书签失败，请重试。'
    }
  }

  // Reads the bookmark again right before the write, because it may have been edited or removed while the text was read.
  const saveVerifiedSnapshot = async (input: ContentSnapshotSaveInput) => {
    if (!isAuthorizedArchivePage(source.url, input.context.finalUrl || '')) {
      throw new ArchiveSourceChangedError('Snapshot text belongs to another page')
    }
    const readBookmark = deps.getBookmark ?? getBookmarkById
    const bookmark = await readBookmark(ensured.bookmarkId).catch((error: unknown) => {
      console.warn('[Curator] 写入离线存档快照前无法核对书签', error)
      return null
    })
    if (!bookmark?.url || !isSameArchivePageUrl(bookmark.url, source.url)) {
      throw new ArchiveSourceChangedError(`Bookmark ${ensured.bookmarkId} no longer belongs to the source page`)
    }
    return saveContentSnapshotFromContext({ ...input, bookmark: { ...input.bookmark, url: bookmark.url } })
  }

  try {
    const originDecision = source.originPermission
    const permissionsApi: SnapshotCapturePermissionsApi | undefined = originDecision
      ? {
          request: ({ origins }) => {
            const requested = Array.isArray(origins) ? origins : []
            if (!requested.length) return true
            if (requested.every((item) => item === originDecision.originPattern)) {
              return originDecision.granted
            }
            return containsChromePermissions({ origins: requested })
          }
        }
      : undefined

    // Prefer reading live rendered DOM from the open source tab when available
    // so logged-in and dynamic pages get full-text local snapshots without 401/403 errors.
    if (typeof source.tabId === 'number' && Number.isInteger(source.tabId) && source.tabId >= 0) {
      const liveCapture = deps.captureLiveTabSnapshot ?? captureLiveTabBookmarkSnapshot
      try {
        const liveCaptured = await liveCapture({
          bookmarkId: ensured.bookmarkId,
          tabId: source.tabId,
          title: ensured.title,
          url: ensured.url,
          requireOriginPermission: Boolean(originDecision && !originDecision.granted),
          saveSnapshot: saveVerifiedSnapshot,
          ...(permissionsApi ? { permissionsApi } : null)
        })
        return {
          ok: true,
          stage: 'done',
          bookmarkId: ensured.bookmarkId,
          bookmarkCreated: ensured.created,
          folderPath: ensured.folderPath,
          snapshotRecord: liveCaptured.record,
          error: ''
        }
      } catch (liveError) {
        if (liveError instanceof ArchiveSourceChangedError || hasPageRoute(source.url)) throw liveError
        console.warn('[Curator] 离线存档直抓当前页正文失败，回退公开抓取', liveError)
      }
    }

    const capture = deps.captureSnapshot ?? captureSingleBookmarkSnapshot
    const captured = await capture({
      bookmarkId: ensured.bookmarkId,
      title: ensured.title,
      // A corresponding bookmark may name another origin or path, so only the page the user allowed is requested.
      url: isAuthorizedArchivePage(source.url, ensured.url) ? ensured.url : source.url,
      saveSnapshot: saveVerifiedSnapshot,
      ...(permissionsApi ? { permissionsApi } : null)
    })
    return {
      ok: true,
      stage: 'done',
      bookmarkId: ensured.bookmarkId,
      bookmarkCreated: ensured.created,
      folderPath: ensured.folderPath,
      snapshotRecord: captured.record,
      error: ''
    }
  } catch (error) {
    console.warn('[Curator] 离线存档生成本地快照失败', error)
    const detail = error instanceof Error ? error.message : '本地快照抓取失败，请重试。'
    return {
      ok: false,
      stage: 'snapshot',
      bookmarkId: ensured.bookmarkId,
      bookmarkCreated: ensured.created,
      folderPath: ensured.folderPath,
      snapshotRecord: null,
      error: detail
    }
  }
}
