import { BOOKMARKS_BAR_ID } from './constants.js'

// New Tab shortcut folders mirror bookmarks that already live elsewhere, so
// every duplicate count must leave them out. Duplicate detection and library
// insights share this scope to report the same numbers.
export const NEW_TAB_SHORTCUT_FOLDER_TITLE = '标签页'

export function getSelectedNewTabFolderIds(rawFolderSettings?: unknown): string[] {
  if (!rawFolderSettings || typeof rawFolderSettings !== 'object' || Array.isArray(rawFolderSettings)) {
    return []
  }

  const selectedFolderIds = (rawFolderSettings as Record<string, unknown>).selectedFolderIds
  if (!Array.isArray(selectedFolderIds)) {
    return []
  }

  return selectedFolderIds.flatMap((folderId) => {
    const normalizedId = String(folderId || '').trim()
    return normalizedId ? [normalizedId] : []
  })
}

export function collectNewTabShortcutFolderIds(
  rootNode: chrome.bookmarks.BookmarkTreeNode | null | undefined,
  rawFolderSettings?: unknown
): Set<string> {
  const excludedFolderIds = new Set<string>()
  if (!rootNode) {
    return excludedFolderIds
  }

  const selectedFolderIds = new Set(getSelectedNewTabFolderIds(rawFolderSettings))

  function walk(
    node: chrome.bookmarks.BookmarkTreeNode,
    parentId = '',
    insideShortcutFolder = false
  ) {
    if (node.url) {
      return
    }

    const folderId = String(node.id || '').trim()
    const effectiveParentId = String(node.parentId || parentId || '').trim()
    const title = String(node.title || '').trim()
    const isShortcutFolder =
      title === NEW_TAB_SHORTCUT_FOLDER_TITLE &&
      (effectiveParentId === BOOKMARKS_BAR_ID || selectedFolderIds.has(folderId))
    const shouldExclude = insideShortcutFolder || isShortcutFolder

    if (folderId && shouldExclude) {
      excludedFolderIds.add(folderId)
    }

    for (const child of node.children || []) {
      walk(child, folderId, shouldExclude)
    }
  }

  walk(rootNode)
  return excludedFolderIds
}

export function isBookmarkInFolderSet(
  bookmark: { parentId?: unknown; ancestorIds?: unknown } | null | undefined,
  folderIds: ReadonlySet<string>
): boolean {
  if (!bookmark || !folderIds.size) {
    return false
  }

  const parentId = String(bookmark.parentId || '').trim()
  if (parentId && folderIds.has(parentId)) {
    return true
  }

  const ancestorIds = Array.isArray(bookmark.ancestorIds) ? bookmark.ancestorIds : []
  return ancestorIds.some((folderId) => folderIds.has(String(folderId || '').trim()))
}
