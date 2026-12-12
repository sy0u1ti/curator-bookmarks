import {
  displayUrl,
  extractUrlIdentity,
  normalizeText,
  normalizeUrl
} from './text.js'
import { BOOKMARKS_BAR_ID, ROOT_ID } from './constants.js'
import type {
  BookmarkRecord,
  BookmarkCatalogVersionFingerprint,
  ExtractedBookmarkData,
  FolderRecord
} from './types.js'

const BOOKMARK_CATALOG_HASH_SEED = 0x811c9dc5
const BOOKMARK_CATALOG_HASH_ALT_SEED = 0x9e3779b9
const BOOKMARK_CATALOG_HASH_MULTIPLIER = 0x01000193
const BOOKMARK_CATALOG_HASH_ALT_MULTIPLIER = 0x85ebca6b

// Open pages re-extract the whole tree after every bookmark event. A record
// whose source fields are unchanged is reused from the previous extraction,
// which skips URL parsing and keeps record identity stable for later caches.
// Records are never mutated after extraction, so sharing them is safe.
let previousExtraction: WeakRef<ExtractedBookmarkData> | null = null

type BookmarkNode = chrome.bookmarks.BookmarkTreeNode
type BookmarkFolders = Pick<ExtractedBookmarkData, 'folders' | 'folderMap'>

export function extractBookmarkFolders(root: BookmarkNode | null | undefined): BookmarkFolders {
  return walkBookmarkTree(root)
}

function walkBookmarkTree(
  root: BookmarkNode | null | undefined,
  onBookmark?: (node: BookmarkNode, url: string, path: string, ancestorIds: string[]) => void
): BookmarkFolders {
  const folders: FolderRecord[] = []
  const folderMap = new Map<string, FolderRecord>()

  function visit(node: BookmarkNode, parentPath: string, parents: string[], managedParent: boolean): void {
    const id = String(node.id)
    const title = String(node.title || '')
    const managed = managedParent || isManagedFolder(node)
    const named = id !== ROOT_ID && Boolean(title)
    const ancestors = named ? [...parents, id] : parents
    const path = named ? (parentPath ? parentPath + ' / ' + title : title) : parentPath
    let folder: FolderRecord | undefined
    if (id !== ROOT_ID && !node.url) {
      folder = {
        ...(managed ? { unmodifiable: 'managed' as const } : {}),
        id,
        title: title || '未命名文件夹',
        path,
        normalizedTitle: normalizeText(title),
        normalizedPath: normalizeText(path),
        depth: ancestors.length,
        folderCount: 0,
        bookmarkCount: 0
      }
      folders.push(folder)
      folderMap.set(id, folder)
    }

    for (const child of node.children || []) {
      const url = child.url
      if (url) {
        if (folder) folder.bookmarkCount++
        onBookmark?.(child, url, path, ancestors)
      } else {
        if (folder) folder.folderCount++
        visit(child, path, ancestors, managed)
      }
    }
  }

  if (root) visit(root, '', [], false)
  return { folders, folderMap }
}

export function extractBookmarkData(root: BookmarkNode | null | undefined): ExtractedBookmarkData {
  const previous = previousExtraction?.deref()?.bookmarkMap
  const bookmarks: BookmarkRecord[] = []
  const bookmarkMap = new Map<string, BookmarkRecord>()
  const { folders, folderMap } = walkBookmarkTree(root, (node, url, path, ancestors) => {
    const id = String(node.id)
    const bookmark = toBookmarkRecord(node, id, url, path, ancestors, previous?.get(id))
    bookmarks.push(bookmark)
    bookmarkMap.set(id, bookmark)
  })
  let fingerprint: BookmarkCatalogVersionFingerprint | undefined
  const extracted: ExtractedBookmarkData = {
    bookmarks,
    folders,
    bookmarkMap,
    folderMap,
    get catalogVersionFingerprint() {
      return fingerprint ??= computeCatalogFingerprint(bookmarks, folders)
    }
  }
  previousExtraction = typeof WeakRef === 'function' ? new WeakRef(extracted) : null
  return extracted
}

function toBookmarkRecord(
  node: BookmarkNode,
  id: string,
  url: string,
  path: string,
  ancestors: string[],
  previous?: BookmarkRecord
): BookmarkRecord {
  const title = node.title || '未命名书签'
  const parentId = String(node.parentId || ancestors.at(-1) || '')
  const index = typeof node.index === 'number' ? node.index : 0
  const dateAdded = Number(node.dateAdded) || 0
  const sameUrl = previous?.url === url
  const normalizedTitle = node.title === previous?.title && previous?.normalizedTitle
    ? previous.normalizedTitle
    : normalizeText(node.title)
  if (
    sameUrl && previous.title === title && previous.normalizedTitle === normalizedTitle &&
    previous.path === path && previous.parentId === parentId && previous.index === index &&
    previous.dateAdded === dateAdded && areSameIds(previous.ancestorIds, ancestors)
  ) return previous

  const { duplicateKey, domain } = sameUrl ? previous : extractUrlIdentity(url)
  return {
    id,
    title,
    url,
    displayUrl: sameUrl ? previous.displayUrl : displayUrl(url),
    normalizedTitle,
    normalizedUrl: sameUrl ? previous.normalizedUrl : normalizeUrl(url),
    duplicateKey,
    domain,
    path,
    ancestorIds: ancestors.slice(),
    parentId,
    index,
    dateAdded
  }
}

function areSameIds(left: string[] | undefined, right: string[]): boolean {
  if (!left || left.length !== right.length) {
    return false
  }
  for (let index = 0; index < right.length; index += 1) {
    if (left[index] !== right[index]) {
      return false
    }
  }
  return true
}

export function computeCatalogFingerprint(
  bookmarks: readonly BookmarkRecord[],
  folders: readonly FolderRecord[]
): BookmarkCatalogVersionFingerprint {
  let bookmarkHash = BOOKMARK_CATALOG_HASH_SEED
  let folderHash = BOOKMARK_CATALOG_HASH_ALT_SEED
  for (const bookmark of bookmarks) {
    bookmarkHash = updateCatalogRecordHash(bookmarkHash, BOOKMARK_CATALOG_HASH_MULTIPLIER, [
      bookmark.id, bookmark.title, bookmark.parentId, bookmark.duplicateKey, bookmark.dateAdded || 0
    ])
  }
  for (const folder of folders) {
    folderHash = updateCatalogRecordHash(folderHash, BOOKMARK_CATALOG_HASH_ALT_MULTIPLIER, [
      folder.id, folder.path, folder.bookmarkCount || 0, folder.folderCount || 0, folder.unmodifiable || ''
    ])
  }
  return {
    bookmarkHash: (bookmarkHash >>> 0).toString(36),
    folderHash: (folderHash >>> 0).toString(36)
  }
}

function updateCatalogRecordHash(hash: number, multiplier: number, values: unknown[]): number {
  let next = hash >>> 0
  for (const value of values) {
    next = updateCatalogHash(next, value, multiplier)
  }
  return updateCatalogHash(next, '\u001f', multiplier)
}

function updateCatalogHash(hash: number, value: unknown, multiplier: number): number {
  let next = hash >>> 0
  const text = String(value ?? '')
  for (let index = 0; index < text.length; index += 1) {
    next ^= text.charCodeAt(index)
    next = Math.imul(next, multiplier) >>> 0
  }
  return next >>> 0
}

export async function readBookmarkFolder(
  folderId: string,
  getNode: (id: string) => Promise<BookmarkNode | null>
): Promise<{ title: string; path: string; managed: boolean } | null> {
  if (!folderId || folderId === ROOT_ID) return null
  const visited = new Set<string>()
  const segments: string[] = []
  let title = ''
  let managed = false
  let id = folderId
  while (id !== ROOT_ID) {
    if (visited.has(id)) return null
    visited.add(id)
    const node = await getNode(id)
    if (!node || node.id !== id || node.url || !node.parentId) return null
    if (id === folderId) title = node.title || '未命名文件夹'
    if (node.title) segments.push(node.title)
    managed ||= isManagedFolder(node)
    id = node.parentId
  }
  return { title, path: segments.reverse().join(' / '), managed }
}

export function collectBookmarkIds(root: BookmarkNode | null | undefined): Set<string> {
  const ids = new Set<string>()
  function visit(node: BookmarkNode): void {
    if (node.url) ids.add(String(node.id))
    else for (const child of node.children || []) visit(child)
  }
  if (root) visit(root)
  return ids
}

export function isManagedFolder(node: BookmarkNode): boolean {
  return node.unmodifiable === 'managed' || node.folderType === 'managed'
}

export function findWritableBookmarksBar(children: BookmarkNode[]): BookmarkNode | null {
  const folders = children.filter(node => !node.url && !isManagedFolder(node))
  return folders.find(node => node.id === BOOKMARKS_BAR_ID) ||
    folders.find(node => node.folderType === 'bookmarks-bar') ||
    folders.find(node => /bookmarks bar|书签栏/i.test(node.title)) ||
    folders[0] || null
}

export function findBookmarksBar(
  rootNode: chrome.bookmarks.BookmarkTreeNode | null | undefined
): chrome.bookmarks.BookmarkTreeNode | null {
  const children = rootNode?.children || []
  return (
    children.find((child) => child.id === BOOKMARKS_BAR_ID) ||
    children.find((child) => !child.url) ||
    null
  )
}

export function findNodeById(
  node: chrome.bookmarks.BookmarkTreeNode | null | undefined,
  targetId: string
): chrome.bookmarks.BookmarkTreeNode | null {
  if (!node) {
    return null
  }

  if (node.id === targetId) {
    return node
  }

  for (const child of node.children || []) {
    const match = findNodeById(child, targetId)
    if (match) {
      return match
    }
  }

  return null
}
