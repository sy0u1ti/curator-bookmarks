export interface FolderPreviewIcon {
  fallbackLabel: string
  id: string
  src: string
  title: string
}

export interface FolderDropRectLike {
  bottom: number
  height: number
  left: number
  right: number
  top: number
  width: number
}

export type BookmarkFolderDropTargetKind = 'folder-card' | 'breadcrumb' | 'folder-header'

export interface BookmarkFolderDropCandidate<T = unknown> {
  folderId: string
  kind: BookmarkFolderDropTargetKind
  rect: FolderDropRectLike
  target: T
}

export interface BookmarkFolderDropTarget {
  element: HTMLElement
  folderId: string
  kind: BookmarkFolderDropTargetKind
}

export const FOLDER_DROP_HOTZONE_RATIO = 0.7

const FOLDER_DROP_SELECTOR = '[data-folder-card-id], [data-folder-drop-id], [data-folder-drag-handle]'
const OCCLUDING_OVERLAY_SELECTOR = [
  '#newtab-settings-drawer',
  '.newtab-delete-toast-panel',
  '.newtab-search-suggestions-panel',
  '[aria-modal="true"]',
  '[role="dialog"]',
  '.settings-trigger'
].join(', ')

export function isDropTargetOccludedInHitStack(
  element: Element,
  hitStack: readonly Element[]
): boolean {
  const targetIndex = hitStack.indexOf(element)
  if (targetIndex < 0) {
    return true
  }
  for (let index = 0; index < targetIndex; index += 1) {
    const above = hitStack[index]
    if (above.matches('.bookmark-drag-ghost, .settings-trigger-zone')) {
      continue
    }
    if (above.matches(OCCLUDING_OVERLAY_SELECTOR) || Boolean(above.closest(OCCLUDING_OVERLAY_SELECTOR))) {
      return true
    }
  }
  return false
}

export function isPointInRect(
  x: number,
  y: number,
  rect: FolderDropRectLike
): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    return false
  }
  if (rect.width <= 0 || rect.height <= 0) {
    return false
  }
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
}

export function isPointInCenterHotzone(
  x: number,
  y: number,
  rect: FolderDropRectLike,
  ratio = FOLDER_DROP_HOTZONE_RATIO
): boolean {
  if (!isPointInRect(x, y, rect)) {
    return false
  }
  const clampedRatio = Math.max(0.1, Math.min(1, ratio))
  const marginX = (rect.width * (1 - clampedRatio)) / 2
  const marginY = (rect.height * (1 - clampedRatio)) / 2
  return (
    x >= rect.left + marginX &&
    x <= rect.right - marginX &&
    y >= rect.top + marginY &&
    y <= rect.bottom - marginY
  )
}

export function resolveFolderDropTargetFromCandidates<T>(
  point: { x: number; y: number },
  sourceParentId: string,
  candidates: readonly BookmarkFolderDropCandidate<T>[],
  hotzoneRatio = FOLDER_DROP_HOTZONE_RATIO
): BookmarkFolderDropCandidate<T> | null {
  const normalizedSourceParentId = String(sourceParentId || '').trim()
  let bestMatch: BookmarkFolderDropCandidate<T> | null = null
  let bestArea = Infinity

  for (const candidate of candidates) {
    const folderId = String(candidate.folderId || '').trim()
    if (!folderId || folderId === '0' || folderId === normalizedSourceParentId) {
      continue
    }
    const hit = candidate.kind === 'folder-card'
      ? isPointInCenterHotzone(point.x, point.y, candidate.rect, hotzoneRatio)
      : isPointInRect(point.x, point.y, candidate.rect)
    if (!hit) {
      continue
    }
    const area = candidate.rect.width * candidate.rect.height
    if (area < bestArea) {
      bestArea = area
      bestMatch = candidate
    }
  }

  return bestMatch
}

export function findBookmarkFolderDropTarget(
  clientX: number,
  clientY: number,
  sourceParentId: string,
  root: ParentNode = document
): BookmarkFolderDropTarget | null {
  const elements = root.querySelectorAll<HTMLElement>(FOLDER_DROP_SELECTOR)
  if (!elements.length) {
    return null
  }

  const hitStack = root === document && typeof document.elementsFromPoint === 'function'
    ? document.elementsFromPoint(clientX, clientY)
    : null
  const candidates: BookmarkFolderDropCandidate<HTMLElement>[] = []
  for (const element of elements) {
    if (hitStack && isDropTargetOccludedInHitStack(element, hitStack)) {
      continue
    }
    if (element.hidden || element.getAttribute('aria-current') === 'page') {
      continue
    }
    const cardId = String(element.dataset.folderCardId || '').trim()
    const breadcrumbId = String(element.dataset.folderDropId || '').trim()
    const headerId = String(element.dataset.folderDragHandle || '').trim()

    let folderId = ''
    let kind: BookmarkFolderDropTargetKind = 'folder-card'
    if (cardId) {
      folderId = cardId
      kind = 'folder-card'
    } else if (breadcrumbId) {
      folderId = breadcrumbId
      kind = 'breadcrumb'
    } else if (headerId) {
      folderId = headerId
      kind = 'folder-header'
    } else {
      continue
    }

    const rect = element.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) {
      continue
    }
    candidates.push({
      folderId,
      kind,
      rect: {
        bottom: rect.bottom,
        height: rect.height,
        left: rect.left,
        right: rect.right,
        top: rect.top,
        width: rect.width
      },
      target: element
    })
  }

  const matched = resolveFolderDropTargetFromCandidates(
    { x: clientX, y: clientY },
    sourceParentId,
    candidates
  )
  return matched
    ? {
        element: matched.target,
        folderId: matched.folderId,
        kind: matched.kind
      }
    : null
}

export function setActiveFolderDropOverElement(
  previous: HTMLElement | null,
  next: HTMLElement | null
): HTMLElement | null {
  if (previous === next) {
    return next
  }
  if (previous) {
    previous.removeAttribute('data-drop-over')
  }
  if (next) {
    next.setAttribute('data-drop-over', 'true')
  }
  return next
}

export function buildFolderPreviewIcons(
  children: readonly chrome.bookmarks.BookmarkTreeNode[] | undefined,
  resolveIcon: (bookmark: chrome.bookmarks.BookmarkTreeNode) => { fallbackLabel: string; src: string },
  limit = 4
): FolderPreviewIcon[] {
  if (!children?.length || limit <= 0) {
    return []
  }

  const icons: FolderPreviewIcon[] = []
  for (const child of children) {
    const url = String(child.url || '').trim()
    if (!url) {
      continue
    }
    const id = String(child.id || '').trim()
    const title = String(child.title || '').trim() || url
    const resolved = resolveIcon(child)
    icons.push({
      fallbackLabel: resolved.fallbackLabel,
      id,
      src: resolved.src,
      title
    })
    if (icons.length >= limit) {
      break
    }
  }
  return icons
}

