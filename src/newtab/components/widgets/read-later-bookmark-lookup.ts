import { createBookmark, getBookmarkTree } from '../../../shared/bookmarks-api'
import { normalizeReadLaterUrl, type ReadLaterItem } from '../../../shared/read-later'
import type { NewTabBookmarkItem } from './types'

export interface LiveBookmarkLookup {
  ready: boolean
  ids: Set<string>
  idByCanonicalUrl: Map<string, string>
}

export const EMPTY_BOOKMARK_LOOKUP: LiveBookmarkLookup = {
  ready: false,
  ids: new Set(),
  idByCanonicalUrl: new Map()
}

const BOOKMARKS_BAR_PARENT_ID = '1'

export function buildLiveBookmarkLookup(
  tree: chrome.bookmarks.BookmarkTreeNode[]
): LiveBookmarkLookup {
  const ids = new Set<string>()
  const idByCanonicalUrl = new Map<string, string>()
  const stack: chrome.bookmarks.BookmarkTreeNode[] = [...tree]
  while (stack.length > 0) {
    const node = stack.pop()
    if (!node) {
      continue
    }
    if (typeof node.url === 'string' && node.url.trim()) {
      if (node.id) {
        ids.add(node.id)
      }
      const normalized = normalizeReadLaterUrl(node.url)
      if (normalized && node.id && !idByCanonicalUrl.has(normalized.canonicalKey)) {
        idByCanonicalUrl.set(normalized.canonicalKey, node.id)
      }
    }
    if (Array.isArray(node.children) && node.children.length > 0) {
      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        stack.push(node.children[index])
      }
    }
  }
  return { ready: true, ids, idByCanonicalUrl }
}

export function buildLiveBookmarkLookupFromList(
  bookmarks: readonly NewTabBookmarkItem[]
): LiveBookmarkLookup {
  const ids = new Set<string>()
  const idByCanonicalUrl = new Map<string, string>()
  for (const bookmark of bookmarks) {
    if (typeof bookmark.url !== 'string' || !bookmark.url.trim()) {
      continue
    }
    if (bookmark.id) {
      ids.add(bookmark.id)
    }
    const normalized = normalizeReadLaterUrl(bookmark.url)
    if (normalized && bookmark.id && !idByCanonicalUrl.has(normalized.canonicalKey)) {
      idByCanonicalUrl.set(normalized.canonicalKey, bookmark.id)
    }
  }
  return { ready: true, ids, idByCanonicalUrl }
}

export async function fetchLiveBookmarkLookup(): Promise<LiveBookmarkLookup> {
  if (typeof chrome === 'undefined' || typeof chrome.bookmarks?.getTree !== 'function') {
    return EMPTY_BOOKMARK_LOOKUP
  }
  const tree = await getBookmarkTree()
  return buildLiveBookmarkLookup(tree)
}

export function resolveLiveBookmarkIdForItem(
  item: ReadLaterItem,
  lookup: LiveBookmarkLookup
): string | null {
  if (!lookup.ready) {
    return item.bookmarkId ?? null
  }
  if (item.bookmarkId && lookup.ids.has(item.bookmarkId)) {
    return item.bookmarkId
  }
  const normalized = normalizeReadLaterUrl(item.url)
  if (normalized) {
    const existingId = lookup.idByCanonicalUrl.get(normalized.canonicalKey)
    if (existingId) {
      return existingId
    }
  }
  return null
}

export function prepareQuickAddUrl(rawInput: string): string {
  const trimmed = rawInput.trim()
  if (!trimmed) {
    return ''
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(trimmed)) {
    return trimmed
  }
  if (/^[^/\s?#]+(?:\.[^/\s?#]+)+(?:[/?#].*)?$/.test(trimmed)) {
    return 'https://' + trimmed
  }
  return trimmed
}

export async function createPermanentBookmark(
  title: string,
  url: string
): Promise<chrome.bookmarks.BookmarkTreeNode> {
  if (typeof chrome === 'undefined' || typeof chrome.bookmarks?.create !== 'function') {
    throw new Error('当前环境不支持创建书签')
  }
  try {
    return await createBookmark({
      parentId: BOOKMARKS_BAR_PARENT_ID,
      title,
      url
    })
  } catch {
    return await createBookmark({ title, url })
  }
}
