import { addReadLaterItem, mutateReadLaterState } from '../shared/read-later.js'
import {
  buildChromeTabGroupDeps,
  DEFAULT_MAX_FOLDER_OPEN_TABS,
  isSaveableTabUrl,
  openBookmarksInTabGroup,
  type OpenFolderTabsDeps
} from '../shared/tab-session-bookmarks.js'
import { cleanTrackingUrl } from '../shared/url-cleaner.js'

export interface BatchOpenBookmarkCandidate {
  id?: string
  title?: string
  url?: string
}

export interface BatchOpenGroupPlan {
  saveableBookmarks: Array<{ id?: string; title: string; url: string }>
  skippedCount: number
  requiresConfirmation: boolean
  maxTabs: number
}

export interface BatchOpenGroupResult {
  status: 'empty' | 'confirm-required' | 'opened'
  openedCount: number
  failedCount: number
  skippedCount: number
  grouped: boolean
  groupError: string
  totalSaveableCount: number
  maxTabs: number
  tabIds: number[]
}

export interface BatchReadLaterResult {
  addedCount: number
  duplicateCount: number
  skippedCount: number
}

export function planSelectedBookmarksGroupOpen(
  bookmarks: readonly BatchOpenBookmarkCandidate[],
  maxTabs = DEFAULT_MAX_FOLDER_OPEN_TABS
): BatchOpenGroupPlan {
  const resolvedMaxTabs =
    typeof maxTabs === 'number' && Number.isFinite(maxTabs) && maxTabs > 0
      ? Math.floor(maxTabs)
      : DEFAULT_MAX_FOLDER_OPEN_TABS
  const saveableBookmarks: Array<{ id?: string; title: string; url: string }> = []
  let skippedCount = 0

  for (const bookmark of bookmarks) {
    const url = String(bookmark?.url || '').trim()
    if (!isSaveableTabUrl(url)) {
      skippedCount += 1
      continue
    }
    saveableBookmarks.push({
      id: bookmark.id,
      title: String(bookmark.title || '').trim() || url,
      url
    })
  }

  return {
    saveableBookmarks,
    skippedCount,
    requiresConfirmation: saveableBookmarks.length > resolvedMaxTabs,
    maxTabs: resolvedMaxTabs
  }
}

export function buildSelectedGroupTitle(rawQuery: string, count: number): string {
  const query = String(rawQuery || '').trim().replace(/\s+/g, ' ')
  if (query) {
    return query.length > 24 ? `${query.slice(0, 23)}…` : query
  }
  return `已选书签 (${Math.max(0, count)})`
}

export async function executeSelectedBookmarksGroupOpen(
  options: {
    bookmarks: readonly BatchOpenBookmarkCandidate[]
    groupTitle: string
    allowOverLimit?: boolean
    maxTabs?: number
  },
  deps?: {
    openTabsDeps?: OpenFolderTabsDeps
    createTab?: (properties: chrome.tabs.CreateProperties) => Promise<chrome.tabs.Tab | undefined>
  }
): Promise<BatchOpenGroupResult> {
  const plan = planSelectedBookmarksGroupOpen(options.bookmarks, options.maxTabs)
  if (!plan.saveableBookmarks.length) {
    return {
      status: 'empty',
      openedCount: 0,
      failedCount: 0,
      skippedCount: plan.skippedCount,
      grouped: false,
      groupError: '',
      totalSaveableCount: 0,
      maxTabs: plan.maxTabs,
      tabIds: []
    }
  }

  if (plan.requiresConfirmation && !options.allowOverLimit) {
    return {
      status: 'confirm-required',
      openedCount: 0,
      failedCount: 0,
      skippedCount: plan.skippedCount,
      grouped: false,
      groupError: '',
      totalSaveableCount: plan.saveableBookmarks.length,
      maxTabs: plan.maxTabs,
      tabIds: []
    }
  }

  const limit = options.allowOverLimit ? plan.saveableBookmarks.length : plan.maxTabs
  let groupError = ''

  const baseDeps =
    deps?.openTabsDeps ??
    (await buildChromeTabGroupDeps(deps?.createTab ?? ((properties) => chrome.tabs.create(properties))))
  const openResult = await openBookmarksInTabGroup(
    { bookmarks: plan.saveableBookmarks, groupTitle: options.groupTitle, maxTabs: limit },
    {
      ...baseDeps,
      groupTabs: baseDeps.groupTabs
        ? async (args) => {
            try {
              return await baseDeps.groupTabs!(args)
            } catch (reason) {
              groupError = reason instanceof Error ? reason.message : String(reason || '标签页组 API 失败')
              console.warn('[popup-batch-open] groupTabs failed, opened as regular tabs', reason)
              throw reason
            }
          }
        : undefined
    }
  )

  if (openResult.openedCount > 0 && !openResult.grouped && !groupError) {
    groupError =
      typeof chrome === 'undefined' || typeof chrome.tabs?.group !== 'function'
        ? '当前浏览器不支持标签页组 API'
        : '创建标签页组失败，已改为普通标签页打开'
  }

  return {
    status: 'opened',
    openedCount: openResult.openedCount,
    failedCount: ('failedCount' in openResult && typeof openResult.failedCount === 'number') ? openResult.failedCount : 0,
    skippedCount: plan.skippedCount,
    grouped: openResult.grouped,
    groupError,
    totalSaveableCount: plan.saveableBookmarks.length,
    maxTabs: plan.maxTabs,
    tabIds: openResult.tabIds
  }
}

export async function enqueueSelectedBookmarksToReadLater(
  bookmarks: readonly BatchOpenBookmarkCandidate[]
): Promise<BatchReadLaterResult> {
  let addedCount = 0
  let duplicateCount = 0
  let skippedCount = 0

  await mutateReadLaterState((currentState) => {
    let nextState = currentState
    for (const bookmark of bookmarks) {
      const rawUrl = String(bookmark?.url || '').trim()
      if (!isSaveableTabUrl(rawUrl)) {
        skippedCount += 1
        continue
      }
      const cleanedUrl = cleanTrackingUrl(rawUrl).cleanedUrl
      const outcome = addReadLaterItem(nextState, {
        title: String(bookmark.title || '').trim() || cleanedUrl,
        url: cleanedUrl,
        bookmarkId: bookmark.id
      })
      if (outcome.duplicate) {
        duplicateCount += 1
        continue
      }
      if (outcome.error || !outcome.item) {
        throw new Error(outcome.error || '加入稍后阅读失败。')
      }
      nextState = outcome.state
      addedCount += 1
    }
    return { nextState, shouldPersist: addedCount > 0 }
  })

  return { addedCount, duplicateCount, skippedCount }
}
