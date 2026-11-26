import type { RecommendedFolderItem } from '../shared/folder-recommendations.js'
import type { BookmarkMenuActionViewModel } from './bookmark-menu-view-models.js'

export function buildBookmarkMoveActions(
  nodes: readonly chrome.bookmarks.BookmarkTreeNode[],
  currentParentId: string,
  onMove: (folderId: string) => void | Promise<void>,
  blockedIds?: ReadonlySet<string>,
  recommendations?: readonly RecommendedFolderItem[]
): BookmarkMenuActionViewModel[] {
  const isAvailable = (node: chrome.bookmarks.BookmarkTreeNode) =>
    isWritableFolder(node) && !blockedIds?.has(String(node.id))

  const regularActions: BookmarkMenuActionViewModel[] = nodes.filter(isAvailable).map((folder): BookmarkMenuActionViewModel => {
    const hasSubfolders = (folder.children || []).some(isAvailable)
    const select: BookmarkMenuActionViewModel = {
      id: `move:${folder.id}`,
      ariaLabel: `移动到：${folder.title || '未命名文件夹'}`,
      disabled: folder.id === currentParentId,
      icon: 'folder',
      label: folder.title || '未命名文件夹',
      onSelect: () => onMove(folder.id)
    }
    if (!hasSubfolders) return select
    return {
      ...select,
      disabled: false,
      onSelect: () => {},
      // Materialize only the level being opened, not every folder in a large tree.
      children: () => [
        { ...select, id: `here:${folder.id}`, label: '移动到此文件夹', ariaLabel: `移动到此文件夹：${folder.title || '未命名文件夹'}`, icon: 'move' },
        ...buildBookmarkMoveActions(folder.children || [], currentParentId, onMove, blockedIds)
      ]
    }
  })

  if (!recommendations?.length) {
    return regularActions
  }

  const availableFolderIds = collectAvailableFolderIds(nodes, isAvailable)
  const seenRecommendedIds = new Set<string>()
  const recommendedActions: BookmarkMenuActionViewModel[] = []
  for (const item of recommendations) {
    const folderId = String(item.folderId || '').trim()
    if (
      !folderId ||
      folderId === currentParentId ||
      seenRecommendedIds.has(folderId) ||
      !availableFolderIds.has(folderId)
    ) {
      continue
    }
    seenRecommendedIds.add(folderId)
    const label = item.title || '未命名文件夹'
    recommendedActions.push({
      id: `recommended-move:${folderId}`,
      ariaLabel: `推荐移动到：${label}（${item.reasonLabel}）`,
      disabled: false,
      icon: 'folder',
      label,
      hint: item.reasonLabel,
      onSelect: () => onMove(folderId)
    })
    if (recommendedActions.length >= 3) break
  }

  if (!recommendedActions.length) {
    return regularActions
  }

  if (regularActions.length > 0) {
    regularActions[0] = {
      ...regularActions[0],
      separatorBefore: true
    }
  }

  return [...recommendedActions, ...regularActions]
}

function collectAvailableFolderIds(
  nodes: readonly chrome.bookmarks.BookmarkTreeNode[],
  isAvailable: (node: chrome.bookmarks.BookmarkTreeNode) => boolean
): Set<string> {
  const ids = new Set<string>()
  const walk = (children: readonly chrome.bookmarks.BookmarkTreeNode[]) => {
    for (const node of children) {
      if (!isAvailable(node)) continue
      ids.add(String(node.id))
      if (Array.isArray(node.children) && node.children.length > 0) {
        walk(node.children)
      }
    }
  }
  walk(nodes)
  return ids
}

function isWritableFolder(
  node: chrome.bookmarks.BookmarkTreeNode | null | undefined
): node is chrome.bookmarks.BookmarkTreeNode {
  return Boolean(node && node.url === undefined && node.id !== '0' && node.unmodifiable !== 'managed')
}
