import { withSuppressedAutoBookmarkMutations } from './auto-mutation-suppression.js'
import { removeBookmark } from './bookmarks-api.js'
import {
  T18A_COPY,
  undoOpenTabsArchive,
  type ArchivedBookmarkSnapshot
} from './open-tabs-archive-undo.js'
import {
  buildTabSessionFolderTitle,
  collectSaveableWindowTabs,
  isSaveableTabUrl,
  saveWindowTabsToFolder,
  type SaveableTabLike,
  type TabGroupLike
} from './tab-session-bookmarks.js'
import { findTitleAbbreviation, getTitleWords } from './search/fuzzy-title.js'
import {
  extractDomain,
  extractUrlIdentity,
  foldSearchDiacritics,
  parseSimpleFilterQuery
} from './text.js'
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
  pendingUrl?: string
}

export interface ArchiveOpenTabsOptions {
  tabs: readonly OpenWindowTabItem[]
  parentId?: string
  folderTitle?: string
  createSubfolder?: boolean
  closeArchivedTabs?: boolean
  flattenTabGroups?: boolean
  date?: Date
  tabGroups?: readonly TabGroupLike[]
}

export interface ArchiveOpenTabsResult {
  folderId: string
  folderTitle: string
  savedCount: number
  skippedCount: number
  closedCount: number
  failedCloseCount: number
  closeError: string
  createdBookmarks: ArchivedBookmarkSnapshot[]
  createdFolderIds: string[]
}

export interface ArchiveOpenTabsFailureDetail {
  kind: 'no-created-items' | 'rolled-back' | 'retained' | 'retained-folders'
  createdCount: number
  retainedFolderCount: number
  retainedResult?: ArchiveOpenTabsResult
}

export interface TabGroupQueryResult {
  status: 'ok' | 'ungranted' | 'unavailable' | 'failed'
  groups?: TabGroupLike[]
  warningMessage?: string
}

export function extractArchiveOpenTabsFailure(error: unknown): ArchiveOpenTabsFailureDetail | null {
  if (!error || typeof error !== 'object') return null
  const detail = (error as { archiveFailure?: unknown }).archiveFailure
  if (!detail || typeof detail !== 'object') return null
  const kind = (detail as { kind?: unknown }).kind
  if (
    kind !== 'no-created-items' &&
    kind !== 'rolled-back' &&
    kind !== 'retained' &&
    kind !== 'retained-folders'
  ) {
    return null
  }
  return detail as ArchiveOpenTabsFailureDetail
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

const OPEN_TAB_ACRONYM_TERM_RE = /^[a-z][a-z0-9]{1,23}$/

export function filterOpenWindowTabs(
  tabs: readonly OpenWindowTabItem[],
  rawQuery: string
): OpenWindowTabItem[] {
  const { include, exclude } = parseSimpleFilterQuery(rawQuery)
  if (!include.length && !exclude.length) {
    return [...tabs]
  }
  const matched: Array<{ tab: OpenWindowTabItem; score: number; index: number }> = []
  for (let index = 0; index < tabs.length; index += 1) {
    const tab = tabs[index]
    const titleFolded = foldSearchDiacritics(tab.title).toLowerCase()
    const domainFolded = foldSearchDiacritics(tab.domain).toLowerCase()
    const urlFolded = foldSearchDiacritics(tab.url).toLowerCase()
    const folderFolded = foldSearchDiacritics(tab.bookmarkedFolder || '').toLowerCase()
    const haystack = `${titleFolded} ${domainFolded} ${urlFolded} ${folderFolded}`
    if (exclude.some((term) => haystack.includes(term))) {
      continue
    }
    let score = 0
    let titleWords: string[] | null = null
    let titleInitials = ''
    let ok = true
    for (const term of include) {
      if (titleFolded === term) {
        score += 120
      } else if (titleFolded.startsWith(term)) {
        score += 90
      } else if (domainFolded === term || domainFolded.startsWith(term)) {
        score += 75
      } else if (titleFolded.includes(term)) {
        score += 60
      } else if (domainFolded.includes(term)) {
        score += 45
      } else if (urlFolded.includes(term)) {
        score += 30
      } else if (folderFolded.includes(term)) {
        score += 20
      } else if (OPEN_TAB_ACRONYM_TERM_RE.test(term)) {
        if (!titleWords) {
          titleWords = getTitleWords(tab.title)
          titleInitials = titleWords.length >= 2 ? titleWords.map((word) => word[0]).join('') : ''
        }
        if (titleInitials && titleInitials === term) {
          score += 42
        } else if (titleInitials && titleInitials.startsWith(term)) {
          score += 34
        } else {
          const abbr = term.length >= 3 ? findTitleAbbreviation(titleWords, term) : null
          if (abbr) {
            score += Math.max(15, 38 - abbr.cost * 4)
          } else {
            ok = false
            break
          }
        }
      } else {
        ok = false
        break
      }
    }
    if (ok) {
      matched.push({ tab, score, index })
    }
  }
  if (include.length > 0) {
    matched.sort((left, right) => right.score - left.score || left.index - right.index)
  }
  return matched.map((entry) => entry.tab)
}

export async function queryCurrentWindowRawTabs(): Promise<chrome.tabs.Tab[]> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) {
    throw new Error('当前环境不支持读取浏览器标签页。')
  }
  return new Promise<chrome.tabs.Tab[]>((resolve, reject) => {
    chrome.tabs.query({ currentWindow: true }, (result) => {
      if (chrome.runtime?.lastError) {
        reject(new Error(chrome.runtime.lastError.message || '读取当前窗口标签页失败。'))
        return
      }
      resolve(Array.isArray(result) ? result : [])
    })
  })
}

export async function queryCurrentWindowSaveableTabs(
  bookmarkLookup: ReadonlyMap<string, string>
): Promise<OpenWindowTabItem[]> {
  const tabs = await queryCurrentWindowRawTabs()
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

function attachArchiveFailure(error: unknown, detail: ArchiveOpenTabsFailureDetail): Error {
  const err = error instanceof Error ? error : new Error(String(error || '归档写入失败'))
  ;(err as Error & { archiveFailure?: ArchiveOpenTabsFailureDetail }).archiveFailure = detail
  return err
}

function normalizeHttpHref(rawUrl: unknown): string {
  const trimmed = String(rawUrl ?? '').trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : ''
  } catch {
    return ''
  }
}

async function readChromeTabById(tabId: number): Promise<RawOpenTabLike | null> {
  if (typeof chrome === 'undefined' || typeof chrome.tabs?.get !== 'function') {
    return null
  }
  return new Promise<RawOpenTabLike | null>((resolve, reject) => {
    let settled = false
    const finishResolve = (tab: RawOpenTabLike | undefined) => {
      if (settled) return
      settled = true
      resolve(tab && typeof tab === 'object' ? tab : null)
    }
    const finishReject = (err: unknown) => {
      if (settled) return
      settled = true
      reject(err instanceof Error ? err : new Error(String(err || '读取标签页失败')))
    }
    try {
      const maybe = chrome.tabs.get(tabId, (tab) => {
        const lastError = chrome.runtime?.lastError
        if (lastError) {
          finishReject(new Error(lastError.message))
          return
        }
        finishResolve(tab as RawOpenTabLike | undefined)
      }) as unknown as Promise<chrome.tabs.Tab> | undefined
      if (maybe && typeof maybe.then === 'function') {
        maybe.then((tab) => {
          const lastError = chrome.runtime?.lastError
          if (lastError) {
            finishReject(new Error(lastError.message))
            return
          }
          finishResolve(tab as RawOpenTabLike | undefined)
        }, finishReject)
      }
    } catch (syncError) {
      finishReject(syncError)
    }
  })
}

async function removeChromeTabSingle(tabId: number): Promise<void> {
  if (typeof chrome === 'undefined' || typeof chrome.tabs?.remove !== 'function') {
    throw new Error('当前环境不可关闭浏览器标签页。')
  }
  return new Promise<void>((resolve, reject) => {
    let settled = false
    const finishResolve = () => {
      if (settled) return
      settled = true
      resolve()
    }
    const finishReject = (err: unknown) => {
      if (settled) return
      settled = true
      reject(err instanceof Error ? err : new Error(String(err || '关闭标签页失败')))
    }
    try {
      const maybe = chrome.tabs.remove(tabId, () => {
        const lastError = chrome.runtime?.lastError
        if (lastError) {
          finishReject(new Error(lastError.message))
          return
        }
        finishResolve()
      }) as unknown as Promise<void> | undefined
      if (maybe && typeof maybe.then === 'function') {
        maybe.then(() => {
          const lastError = chrome.runtime?.lastError
          if (lastError) {
            finishReject(new Error(lastError.message))
            return
          }
          finishResolve()
        }, finishReject)
      }
    } catch (syncError) {
      finishReject(syncError)
    }
  })
}

export async function queryCurrentWindowTabGroupsSafely(): Promise<TabGroupQueryResult> {
  if (typeof chrome === 'undefined' || typeof chrome.tabGroups?.query !== 'function') {
    return { status: 'unavailable' }
  }
  if (typeof chrome.permissions?.contains === 'function') {
    const permCheck = await new Promise<{ status: 'granted' | 'ungranted' | 'failed'; reason?: unknown }>((resolve) => {
      let settled = false
      const done = (val: { status: 'granted' | 'ungranted' | 'failed'; reason?: unknown }) => {
        if (settled) return
        settled = true
        resolve(val)
      }
      try {
        const maybe = chrome.permissions.contains({ permissions: ['tabGroups'] }, (ok) => {
          const lastError = chrome.runtime?.lastError
          if (lastError) {
            done({ status: 'failed', reason: new Error(lastError.message) })
            return
          }
          done({ status: ok ? 'granted' : 'ungranted' })
        }) as unknown as Promise<boolean> | undefined
        if (maybe && typeof maybe.then === 'function') {
          maybe.then(
            (ok) => {
              const lastError = chrome.runtime?.lastError
              if (lastError) {
                done({ status: 'failed', reason: new Error(lastError.message) })
                return
              }
              done({ status: ok ? 'granted' : 'ungranted' })
            },
            (err) => done({ status: 'failed', reason: err })
          )
        }
      } catch (err) {
        done({ status: 'failed', reason: err })
      }
    })
    if (permCheck.status === 'ungranted') {
      return { status: 'ungranted' }
    }
    if (permCheck.status === 'failed') {
      console.warn('[open-tabs-workspace] check tabGroups permission failed', permCheck.reason)
      return { status: 'failed', warningMessage: T18A_COPY.T18A_TAB_GROUP_QUERY_WARN }
    }
  }

  return new Promise<TabGroupQueryResult>((resolve) => {
    let settled = false
    const done = (result: TabGroupQueryResult) => {
      if (settled) return
      settled = true
      resolve(result)
    }
    const fail = (reason: unknown) => {
      console.warn('[open-tabs-workspace] query tabGroups failed', reason)
      done({ status: 'failed', warningMessage: T18A_COPY.T18A_TAB_GROUP_QUERY_WARN })
    }
    try {
      const windowId = chrome.windows?.WINDOW_ID_CURRENT
      const queryInfo: chrome.tabGroups.QueryInfo = typeof windowId === 'number' ? { windowId } : {}
      const maybe = chrome.tabGroups.query(queryInfo, (groups) => {
        const lastError = chrome.runtime?.lastError
        if (lastError) {
          fail(new Error(lastError.message))
          return
        }
        if (!Array.isArray(groups)) {
          fail(new Error('INVALID_TAB_GROUPS_RESPONSE'))
          return
        }
        done({
          status: 'ok',
          groups: groups.map((group) => ({ id: group.id, title: group.title, color: group.color }))
        })
      }) as unknown as Promise<chrome.tabGroups.TabGroup[]> | undefined
      if (maybe && typeof maybe.then === 'function') {
        maybe.then(
          (groups) => {
            const lastError = chrome.runtime?.lastError
            if (lastError) {
              fail(new Error(lastError.message))
              return
            }
            if (!Array.isArray(groups)) {
              fail(new Error('INVALID_TAB_GROUPS_RESPONSE'))
              return
            }
            done({
              status: 'ok',
              groups: groups.map((group) => ({ id: group.id, title: group.title, color: group.color }))
            })
          },
          fail
        )
      }
    } catch (err) {
      fail(err)
    }
  })
}

export async function archiveSelectedOpenTabs(
  options: ArchiveOpenTabsOptions,
  deps?: {
    createBookmark?: (details: {
      parentId?: string
      title: string
      url?: string
    }) => Promise<{ id: string; parentId?: string; title?: string; url?: string }>
    removeBookmark?: (id: string) => Promise<unknown>
    getBookmarkTree?: () => Promise<chrome.bookmarks.BookmarkTreeNode[]>
    getBookmarkById?: (id: string) => Promise<chrome.bookmarks.BookmarkTreeNode | null>
    getChildren?: (folderId: string) => Promise<chrome.bookmarks.BookmarkTreeNode[] | null>
    getTab?: (tabId: number) => Promise<RawOpenTabLike | null | undefined>
    removeTabs?: (tabIds: number[]) => Promise<void>
  }
): Promise<ArchiveOpenTabsResult> {
  const inputTabs = Array.isArray(options.tabs) ? options.tabs : []
  const selectedTabs = inputTabs
    .filter((tab) => isSaveableTabUrl(tab?.url))
    .map((tab) => (options.flattenTabGroups ? { ...tab, groupId: undefined } : tab))
  if (!selectedTabs.length) {
    throw new Error('请先勾选至少一个可保存的网页标签页。')
  }

  const closeTargets: Array<{ tabId: number; windowId: number; normalizedUrl: string }> = []
  const seenNormalizedUrls = new Set<string>()
  const seenCloseTabIds = new Set<number>()
  for (const tab of selectedTabs) {
    const normalizedUrl = normalizeHttpHref(tab.url)
    if (!normalizedUrl || seenNormalizedUrls.has(normalizedUrl)) continue
    seenNormalizedUrls.add(normalizedUrl)
    if (Number.isInteger(tab.tabId) && tab.tabId >= 0 && !seenCloseTabIds.has(tab.tabId)) {
      seenCloseTabIds.add(tab.tabId)
      closeTargets.push({
        tabId: tab.tabId,
        windowId: Number.isInteger(tab.windowId) && tab.windowId >= 0 ? tab.windowId : -1,
        normalizedUrl
      })
    }
  }

  const baseCreateBookmark =
    deps?.createBookmark ??
    ((details) =>
      new Promise<{ id: string; parentId?: string; title?: string; url?: string }>((resolve, reject) => {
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
          resolve({
            id: String(node.id),
            parentId: node.parentId,
            title: node.title,
            url: node.url
          })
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

  const rawCreatedFolders: Array<{ id: string; parentId: string; title: string }> = []
  const rawCreatedBookmarks: ArchivedBookmarkSnapshot[] = []
  const trackedCreateBookmark = async (details: { parentId?: string; title: string; url?: string }) => {
    const created = await baseCreateBookmark(details)
    const createdId = String(created.id)
    const createdParentId = String(created.parentId ?? details.parentId ?? '').trim()
    if (details.url) {
      rawCreatedBookmarks.push({
        id: createdId,
        parentId: createdParentId,
        title: String(created.title ?? details.title),
        url: String(created.url ?? details.url)
      })
    } else {
      rawCreatedFolders.push({
        id: createdId,
        parentId: createdParentId,
        title: String(created.title ?? details.title)
      })
    }
    return created
  }

  const explicitParentId = String(options.parentId || '').trim()
  const isSubfolderMode = Boolean(options.createSubfolder || !explicitParentId)
  const resolvedSubfolderTitle = isSubfolderMode
    ? String(options.folderTitle || '').trim() || buildTabSessionFolderTitle(options.date)
    : String(options.folderTitle || '').trim() || '目标文件夹'

  let folderId = explicitParentId
  let folderTitle = resolvedSubfolderTitle
  let savedCount = 0
  let skippedCount = 0
  let createdFolderIds: string[] = []
  let createdBookmarks: ArchivedBookmarkSnapshot[] = []

  const collectOwnedSubfolders = (rootSessionId: string): string[] => {
    const ownedSet = new Set<string>([rootSessionId])
    const ordered = [rootSessionId]
    for (const folder of rawCreatedFolders) {
      if (folder.id !== rootSessionId && ownedSet.has(folder.parentId) && !ownedSet.has(folder.id)) {
        ownedSet.add(folder.id)
        ordered.push(folder.id)
      }
    }
    return ordered
  }

  let sessionFolderId = ''
  const innerRemovedIds = new Set<string>()
  const baseRemoveBookmark = deps?.removeBookmark
    ? async (id: string) => {
        await deps.removeBookmark!(id)
      }
    : removeBookmark
  const trackedInnerRemoveBookmark = async (id: string) => {
    await baseRemoveBookmark(id)
    innerRemovedIds.add(String(id))
  }

  try {
    if (isSubfolderMode) {
      const result = await saveWindowTabsToFolder(
        {
          tabs: selectedTabs,
          parentId: explicitParentId || undefined,
          useTabSessionsRoot: !explicitParentId,
          folderTitle: resolvedSubfolderTitle,
          date: options.date,
          tabGroups: options.flattenTabGroups ? undefined : options.tabGroups
        },
        {
          createBookmark: trackedCreateBookmark,
          removeBookmark: trackedInnerRemoveBookmark,
          onSessionFolderCreated: (id) => {
            sessionFolderId = String(id)
          },
          getBookmarkTree: deps?.getBookmarkTree
        }
      )
      folderId = result.folderId
      folderTitle = result.folderTitle
      savedCount = result.savedCount
      skippedCount = inputTabs.length - savedCount
      createdFolderIds = collectOwnedSubfolders(folderId)
      const ownedFolderSet = new Set(createdFolderIds)
      createdBookmarks = rawCreatedBookmarks.filter((bm) => ownedFolderSet.has(bm.parentId))
    } else {
      const saveable = collectSaveableWindowTabs(selectedTabs)
      skippedCount = inputTabs.length - saveable.length
      await withSuppressedAutoBookmarkMutations(async () => {
        for (const tab of saveable) {
          await trackedCreateBookmark({
            parentId: folderId,
            title: tab.title,
            url: tab.url
          })
          savedCount += 1
        }
      })
      createdFolderIds = []
      createdBookmarks = [...rawCreatedBookmarks]
    }
  } catch (writeError) {
    console.warn('[open-tabs-workspace] archive write failed', writeError)
    let partialFolderId = explicitParentId
    let partialFolderIds: string[] = []
    let partialBookmarks: ArchivedBookmarkSnapshot[] = []

    if (isSubfolderMode) {
      if (sessionFolderId) {
        partialFolderId = sessionFolderId
        partialFolderIds = collectOwnedSubfolders(sessionFolderId)
        const ownedSet = new Set(partialFolderIds)
        partialBookmarks = rawCreatedBookmarks.filter((bm) => ownedSet.has(bm.parentId))
      }
    } else {
      partialFolderId = explicitParentId
      partialFolderIds = []
      partialBookmarks = [...rawCreatedBookmarks]
    }

    const unremovedPartialFolderIds = partialFolderIds.filter((id) => !innerRemovedIds.has(id))
    if (partialBookmarks.length === 0 && unremovedPartialFolderIds.length === 0) {
      throw attachArchiveFailure(writeError, {
        kind: 'no-created-items',
        createdCount: 0,
        retainedFolderCount: 0
      })
    }

    const canVerifyFolderChildren = Boolean(deps?.getChildren) || typeof chrome !== 'undefined'
    if (partialBookmarks.length === 0 && !canVerifyFolderChildren) {
      throw attachArchiveFailure(writeError, {
        kind: 'retained-folders',
        createdCount: 0,
        retainedFolderCount: unremovedPartialFolderIds.length,
        retainedResult: {
          folderId: unremovedPartialFolderIds[0] || partialFolderId,
          folderTitle: resolvedSubfolderTitle,
          savedCount: 0,
          skippedCount: inputTabs.length,
          closedCount: 0,
          failedCloseCount: 0,
          closeError: '',
          createdBookmarks: [],
          createdFolderIds: unremovedPartialFolderIds
        }
      })
    }

    const rollback = await undoOpenTabsArchive(
      {
        folderId: partialFolderId,
        folderTitle: resolvedSubfolderTitle,
        createdBookmarks: partialBookmarks,
        createdFolderIds: unremovedPartialFolderIds
      },
      {
        getBookmarkById: deps?.getBookmarkById,
        getChildren: deps?.getChildren,
        removeBookmark: baseRemoveBookmark
      }
    )

    const remainingBookmarks = rollback.retainedBookmarks
    const remainingFolderIds = rollback.retainedFolderIds
    if (remainingBookmarks.length === 0 && remainingFolderIds.length === 0 && rollback.status !== 'failed') {
      throw attachArchiveFailure(writeError, {
        kind: 'rolled-back',
        createdCount: 0,
        retainedFolderCount: 0
      })
    }

    if (remainingBookmarks.length > 0) {
      throw attachArchiveFailure(writeError, {
        kind: 'retained',
        createdCount: remainingBookmarks.length,
        retainedFolderCount: remainingFolderIds.length,
        retainedResult: {
          folderId: remainingFolderIds[0] || partialFolderId,
          folderTitle: resolvedSubfolderTitle,
          savedCount: remainingBookmarks.length,
          skippedCount: Math.max(0, inputTabs.length - remainingBookmarks.length),
          closedCount: 0,
          failedCloseCount: 0,
          closeError: '',
          createdBookmarks: remainingBookmarks,
          createdFolderIds: remainingFolderIds
        }
      })
    }

    throw attachArchiveFailure(writeError, {
      kind: 'retained-folders',
      createdCount: 0,
      retainedFolderCount: remainingFolderIds.length,
      retainedResult: {
        folderId: remainingFolderIds[0] || partialFolderId,
        folderTitle: resolvedSubfolderTitle,
        savedCount: 0,
        skippedCount: inputTabs.length,
        closedCount: 0,
        failedCloseCount: 0,
        closeError: '',
        createdBookmarks: [],
        createdFolderIds: remainingFolderIds
      }
    })
  }

  let closedCount = 0
  let failedCloseCount = 0
  let closeError = ''
  if (options.closeArchivedTabs && savedCount > 0 && closeTargets.length > 0) {
    const shouldVerifyLiveTab = Boolean(deps?.getTab) || typeof chrome !== 'undefined'
    const readLiveTab = deps?.getTab ?? readChromeTabById
    let lastReason: unknown = null

    for (const target of closeTargets) {
      if (shouldVerifyLiveTab) {
        if (target.windowId < 0) {
          failedCloseCount += 1
          lastReason = new Error('原标签页窗口信息无法核验，已跳过自动关闭。')
          continue
        }
        let liveTab: RawOpenTabLike | null | undefined = null
        try {
          liveTab = await readLiveTab(target.tabId)
        } catch (reason) {
          failedCloseCount += 1
          lastReason = reason
          continue
        }
        const idMatches =
          typeof liveTab?.id === 'number' && Number.isInteger(liveTab.id) && liveTab.id === target.tabId
        const windowMatches =
          typeof liveTab?.windowId === 'number' &&
          Number.isInteger(liveTab.windowId) &&
          liveTab.windowId >= 0 &&
          liveTab.windowId === target.windowId
        const liveUrl = normalizeHttpHref(liveTab?.url)
        const rawPendingUrl = typeof liveTab?.pendingUrl === 'string' ? liveTab.pendingUrl.trim() : ''
        const pendingUrlSafe =
          rawPendingUrl === '' || normalizeHttpHref(rawPendingUrl) === target.normalizedUrl
        if (!liveTab || !idMatches || !windowMatches || !liveUrl || liveUrl !== target.normalizedUrl || !pendingUrlSafe) {
          failedCloseCount += 1
          lastReason = new Error('原标签页已跳转或离开当前窗口，已跳过自动关闭。')
          continue
        }
      }

      try {
        if (deps?.removeTabs) {
          await deps.removeTabs([target.tabId])
        } else {
          await removeChromeTabSingle(target.tabId)
        }
        closedCount += 1
      } catch (reason) {
        failedCloseCount += 1
        lastReason = reason
      }
    }

    if (failedCloseCount > 0) {
      console.warn('[open-tabs-workspace] close archived tabs partially failed', lastReason)
      closeError = lastReason instanceof Error ? lastReason.message : '关闭已归档标签页失败。'
    }
  }

  return {
    folderId,
    folderTitle,
    savedCount,
    skippedCount,
    closedCount,
    failedCloseCount,
    closeError,
    createdBookmarks,
    createdFolderIds
  }
}
