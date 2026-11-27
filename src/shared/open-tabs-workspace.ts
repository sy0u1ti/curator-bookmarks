import { withSuppressedAutoBookmarkMutations } from './auto-mutation-suppression.js'
import {
  buildTabSessionFolderTitle,
  collectSaveableWindowTabs,
  isSaveableTabUrl,
  saveWindowTabsToFolder,
  type SaveableTabLike,
  type TabGroupLike
} from './tab-session-bookmarks.js'
import { extractDomain, extractUrlIdentity } from './text.js'
import { cleanTrackingUrl } from './url-cleaner.js'

export interface OpenWindowTabItem {
  tabId: number
  windowId: number
  title: string
  url: string
  domain: string
  favIconUrl: string
  active: boolean
  pinned: boolean
  groupId?: number
  bookmarked: boolean
  bookmarkedFolder?: string
}

export interface OpenTabsLensQuery {
  matched: boolean
  filterQuery: string
}

export interface RawOpenTabLike extends SaveableTabLike {
  windowId?: number
  favIconUrl?: string
  active?: boolean
}

export interface ArchiveOpenTabsOptions {
  tabs: readonly OpenWindowTabItem[]
  parentId?: string
  folderTitle?: string
  createSubfolder?: boolean
  closeArchivedTabs?: boolean
  date?: Date
  tabGroups?: readonly TabGroupLike[]
}

export interface ArchiveOpenTabsResult {
  folderId: string
  folderTitle: string
  savedCount: number
  skippedCount: number
  closedCount: number
  closeError: string
}

const OPEN_TABS_LENS_PATTERN = /^\/(?:tabs?|标签页?)(?:\s+(.*))?$/i

export function parseOpenTabsLensQuery(rawQuery: string): OpenTabsLensQuery {
  const trimmed = String(rawQuery || '').trim()
  const match = OPEN_TABS_LENS_PATTERN.exec(trimmed)
  if (!match) {
    return { matched: false, filterQuery: '' }
  }
  return {
    matched: true,
    filterQuery: String(match[1] || '').trim()
  }
}

export function buildCanonicalOpenTabKey(rawUrl: unknown): string {
  const trimmed = String(rawUrl ?? '').trim()
  if (!trimmed || !isSaveableTabUrl(trimmed)) return ''
  const cleaned = cleanTrackingUrl(trimmed).cleanedUrl
  return extractUrlIdentity(cleaned).duplicateKey
}

export function buildCanonicalBookmarkLookup(
  bookmarks: ReadonlyArray<{ url?: string; path?: string }>
): Map<string, string> {
  const map = new Map<string, string>()
  for (const bookmark of bookmarks) {
    const key = buildCanonicalOpenTabKey(bookmark?.url)
    if (!key || map.has(key)) continue
    const path = String(bookmark?.path || '').trim()
    const segments = path.split('/').map((part) => part.trim()).filter(Boolean)
    map.set(key, segments[segments.length - 1] || path || '已收藏')
  }
  return map
}

export function normalizeOpenWindowTabs(
  rawTabs: readonly RawOpenTabLike[],
  bookmarkLookup: ReadonlyMap<string, string>
): OpenWindowTabItem[] {
  if (!Array.isArray(rawTabs) || rawTabs.length === 0) return []
  const seenTabIds = new Set<number>()
  const items: OpenWindowTabItem[] = []
  for (const tab of rawTabs) {
    const tabId = Number(tab?.id)
    const windowId = Number(tab?.windowId)
    const url = String(tab?.url || '').trim()
    if (!Number.isInteger(tabId) || tabId < 0 || !isSaveableTabUrl(url) || seenTabIds.has(tabId)) {
      continue
    }
    seenTabIds.add(tabId)
    const domain = extractDomain(url)
    const title = String(tab?.title || '').trim() || domain || url
    const canonicalKey = buildCanonicalOpenTabKey(url)
    const bookmarkedFolder = canonicalKey ? bookmarkLookup.get(canonicalKey) : undefined
    const groupId =
      typeof tab?.groupId === 'number' && Number.isFinite(tab.groupId) && tab.groupId >= 0
        ? tab.groupId
        : undefined
    items.push({
      tabId,
      windowId: Number.isInteger(windowId) ? windowId : -1,
      title,
      url,
      domain,
      favIconUrl: String(tab?.favIconUrl || '').trim(),
      active: Boolean(tab?.active),
      pinned: Boolean(tab?.pinned),
      groupId,
      bookmarked: Boolean(bookmarkedFolder),
      bookmarkedFolder
    })
  }
  return items
}

export function filterOpenWindowTabs(
  tabs: readonly OpenWindowTabItem[],
  rawQuery: string
): OpenWindowTabItem[] {
  const tokens = String(rawQuery || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
  if (!tokens.length) {
    return [...tabs]
  }
  return tabs.filter((tab) => {
    const haystack = `${tab.title} ${tab.domain} ${tab.url}`.toLowerCase()
    return tokens.every((token) => haystack.includes(token))
  })
}

export async function queryCurrentWindowSaveableTabs(
  bookmarkLookup: ReadonlyMap<string, string>
): Promise<OpenWindowTabItem[]> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) {
    throw new Error('当前环境不支持读取浏览器标签页。')
  }
  const tabs = await new Promise<chrome.tabs.Tab[]>((resolve, reject) => {
    chrome.tabs.query({ currentWindow: true }, (result) => {
      if (chrome.runtime?.lastError) {
        reject(new Error(chrome.runtime.lastError.message || '读取当前窗口标签页失败。'))
        return
      }
      resolve(Array.isArray(result) ? result : [])
    })
  })
  return normalizeOpenWindowTabs(tabs, bookmarkLookup)
}

export async function activateOpenWindowTab(tabId: number, windowId: number): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.update) {
    throw new Error('当前环境不支持切换标签页。')
  }
  await chrome.tabs.update(tabId, { active: true })
  if (windowId >= 0 && chrome.windows?.update) {
    await chrome.windows.update(windowId, { focused: true })
  }
}

export async function closeOpenWindowTab(tabId: number): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.remove) {
    throw new Error('当前环境不支持关闭标签页。')
  }
  await chrome.tabs.remove(tabId)
}

export async function archiveSelectedOpenTabs(
  options: ArchiveOpenTabsOptions,
  deps?: {
    createBookmark?: (details: { parentId?: string; title: string; url?: string }) => Promise<{ id: string; title?: string }>
    removeBookmark?: (id: string) => Promise<unknown>
    getBookmarkTree?: () => Promise<chrome.bookmarks.BookmarkTreeNode[]>
    removeTabs?: (tabIds: number[]) => Promise<void>
  }
): Promise<ArchiveOpenTabsResult> {
  const selectedTabs = Array.isArray(options.tabs)
    ? options.tabs.filter((tab) => isSaveableTabUrl(tab?.url))
    : []
  if (!selectedTabs.length) {
    throw new Error('请先勾选至少一个可保存的网页标签页。')
  }

  const createBookmark =
    deps?.createBookmark ??
    ((details) =>
      new Promise<{ id: string; title?: string }>((resolve, reject) => {
        if (typeof chrome === 'undefined' || typeof chrome.bookmarks?.create !== 'function') {
          reject(new Error('当前环境不可访问浏览器书签接口。'))
          return
        }
        let settled = false
        const finishResolve = (node: chrome.bookmarks.BookmarkTreeNode | undefined) => {
          if (settled) return
          settled = true
          if (!node || !node.id) {
            reject(new Error('创建书签失败。'))
            return
          }
          resolve({ id: String(node.id), title: node.title })
        }
        const finishReject = (err: unknown) => {
          if (settled) return
          settled = true
          reject(err instanceof Error ? err : new Error(String(err || '创建书签失败。')))
        }
        try {
          const maybePromise = chrome.bookmarks.create(details, (node) => {
            const lastError = chrome.runtime?.lastError
            if (lastError) {
              finishReject(new Error(lastError.message))
              return
            }
            finishResolve(node)
          }) as unknown as Promise<chrome.bookmarks.BookmarkTreeNode> | undefined
          if (maybePromise && typeof maybePromise.then === 'function') {
            maybePromise.then((node) => {
              const lastError = chrome.runtime?.lastError
              if (lastError) {
                finishReject(new Error(lastError.message))
                return
              }
              finishResolve(node)
            }, finishReject)
          }
        } catch (syncError) {
          finishReject(syncError)
        }
      }))
  const removeTabs =
    deps?.removeTabs ??
    (async (tabIds) => {
      await chrome.tabs.remove(tabIds)
    })

  let folderId = String(options.parentId || '').trim()
  let folderTitle = String(options.folderTitle || '').trim()
  let savedCount = 0
  let skippedCount = 0

  if (options.createSubfolder || !folderId) {
    const result = await saveWindowTabsToFolder(
      {
        tabs: selectedTabs,
        parentId: folderId || undefined,
        useTabSessionsRoot: !folderId,
        folderTitle: folderTitle || buildTabSessionFolderTitle(options.date),
        date: options.date,
        tabGroups: options.tabGroups
      },
      {
        createBookmark,
        removeBookmark: deps?.removeBookmark,
        getBookmarkTree: deps?.getBookmarkTree
      }
    )
    folderId = result.folderId
    folderTitle = result.folderTitle
    savedCount = result.savedCount
    skippedCount = result.skippedCount
  } else {
    const saveable = collectSaveableWindowTabs(selectedTabs)
    skippedCount = selectedTabs.length - saveable.length
    await withSuppressedAutoBookmarkMutations(async () => {
      for (const tab of saveable) {
        await createBookmark({
          parentId: folderId,
          title: tab.title,
          url: tab.url
        })
        savedCount += 1
      }
    })
    folderTitle = folderTitle || '目标文件夹'
  }

  let closedCount = 0
  let closeError = ''
  if (options.closeArchivedTabs && savedCount > 0) {
    const tabIdsToClose = [...new Set(selectedTabs.map((tab) => tab.tabId).filter((id) => Number.isInteger(id) && id >= 0))]
    if (tabIdsToClose.length) {
      try {
        await removeTabs(tabIdsToClose)
        closedCount = tabIdsToClose.length
      } catch (reason) {
        console.warn('[open-tabs-workspace] close archived tabs failed', reason)
        closeError = reason instanceof Error ? reason.message : '关闭已归档标签页失败。'
      }
    }
  }

  return {
    folderId,
    folderTitle,
    savedCount,
    skippedCount,
    closedCount,
    closeError
  }
}
