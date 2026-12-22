import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

export interface PopupFolderDropMainRowLike {
  bookmarkId: string
  displayUrl?: string
  parentId?: string
  selected?: boolean
  title?: string
  url?: string
}

export const POPUP_FOLDER_DRAG_THRESHOLD_PX = 6
export const POPUP_FOLDER_HORIZONTAL_DRAG_THRESHOLD_PX = 10
const POPUP_FOLDER_HORIZONTAL_DRAG_RATIO = 1.6
export const POPUP_FOLDER_HOVER_EXPAND_DELAY_MS = 520
const FOLDER_TREE_AUTO_SCROLL_EDGE_PX = 32
const FOLDER_TREE_AUTO_SCROLL_MAX_PX = 10
const FOLDER_TREE_AUTO_SCROLL_DWELL_MS = 180

export function resolvePopupBookmarkDragIntent(
  deltaX: number,
  deltaY: number,
  options: { selectionMode: boolean; selected: boolean; checkbox: boolean; touch: boolean }
) {
  const horizontal = Math.abs(deltaX)
  const vertical = Math.abs(deltaY)
  const threshold = options.touch && !options.checkbox ? 10 : POPUP_FOLDER_DRAG_THRESHOLD_PX
  if (Math.max(horizontal, vertical) < threshold) return 'pending'
  if (options.touch && !options.checkbox) return 'scroll'
  if (!options.selectionMode) return 'folder'
  if (
    options.selected &&
    !options.checkbox &&
    horizontal >= POPUP_FOLDER_HORIZONTAL_DRAG_THRESHOLD_PX &&
    horizontal > vertical * POPUP_FOLDER_HORIZONTAL_DRAG_RATIO
  ) {
    return 'folder'
  }
  return vertical >= threshold ? 'swipe' : 'pending'
}

export interface PopupFolderDragBookmarkLike {
  bookmarkId: string
  parentId?: string
  selected?: boolean
}

export interface PopupFolderDropTargetLike {
  folderId: string
  root?: boolean
  expanded?: boolean
  title?: string
}

export interface PopupFolderDragPreview {
  bookmarkIds: string[]
  count: number
  title: string
  url: string
  initialX: number
  initialY: number
  dropTargetFolderId: string | null
  dropTargetTitle: string
}

interface PopupFolderDragSession {
  bookmarkIds: string[]
  draggedBookmarks: Array<{ bookmarkId: string; parentId?: string }>
  clientX: number
  clientY: number
  dropTargetFolderId: string | null
  hoverExpandFolderId: string | null
}

export function resolvePopupFolderDragBookmarkIds(
  row: PopupFolderDragBookmarkLike,
  selectionMode: boolean,
  allRows: readonly PopupFolderDragBookmarkLike[]
): string[] {
  if (selectionMode && row.selected) {
    const selectedIds = allRows
      .filter((item) => Boolean(item.selected))
      .map((item) => item.bookmarkId)
    if (selectedIds.length > 0) {
      return selectedIds
    }
  }
  return [row.bookmarkId]
}

export function canDropBookmarksIntoFolder(
  targetFolder: PopupFolderDropTargetLike | null | undefined,
  bookmarks: readonly { bookmarkId: string; parentId?: string }[]
): boolean {
  if (!targetFolder || targetFolder.root) {
    return false
  }
  const folderId = String(targetFolder.folderId || '').trim()
  if (!folderId || folderId === 'all' || bookmarks.length === 0) {
    return false
  }
  return bookmarks.some((bookmark) => String(bookmark.parentId || '') !== folderId)
}

export function hitTestPopupFolderDropTarget(
  clientX: number,
  clientY: number,
  folderTreeElement: HTMLElement | null
): { folderId: string; collapsed: boolean } | null {
  if (!folderTreeElement || folderTreeElement.hidden) {
    return null
  }
  const treeRect = folderTreeElement.getBoundingClientRect()
  if (
    treeRect.width <= 0 ||
    treeRect.height <= 0 ||
    clientX < treeRect.left ||
    clientX > treeRect.right ||
    clientY < treeRect.top ||
    clientY > treeRect.bottom
  ) {
    return null
  }

  if (typeof document === 'undefined' || typeof document.elementFromPoint !== 'function') {
    return null
  }
  const topElement = document.elementFromPoint(clientX, clientY)
  const matchedRow = topElement?.closest<HTMLElement>('[data-folder-row-id]') ?? null
  if (!matchedRow || !folderTreeElement.contains(matchedRow) || matchedRow.dataset.folderRoot === 'true') {
    return null
  }
  const folderId = String(matchedRow.dataset.folderRowId || '').trim()
  if (!folderId || folderId === 'all') {
    return null
  }
  const treeItem = matchedRow.querySelector<HTMLElement>('[role="treeitem"]')
  return {
    folderId,
    collapsed: treeItem?.getAttribute('aria-expanded') === 'false'
  }
}

export function resolveSidepanelAutoExpandOnDrag(
  isSidepanel: boolean,
  persistedCollapsed: boolean,
  dragging: boolean
): boolean {
  return Boolean(isSidepanel && persistedCollapsed && dragging)
}

export type PopupFolderDropAnnouncementPhase = 'start' | 'hover' | 'drop' | 'cancel'

export function formatPopupFolderDropAnnouncement(
  phase: PopupFolderDropAnnouncementPhase,
  options: { count?: number; title?: string; targetTitle?: string } = {}
): string {
  const count = Math.max(1, Math.floor(Number(options.count) || 1))
  const title = String(options.title || '书签').trim() || '书签'
  const targetTitle = String(options.targetTitle || '').trim()
  switch (phase) {
    case 'start':
      return count > 1
        ? `已开始拖动 ${count} 条书签，拖到目标文件夹松手归档，按 Esc 取消。`
        : `已开始拖动「${title}」，拖到目标文件夹松手归档，按 Esc 取消。`
    case 'hover':
      return targetTitle ? `松手可移动到文件夹「${targetTitle}」` : ''
    case 'drop':
      return targetTitle
        ? (count > 1 ? `已将 ${count} 条书签移动到「${targetTitle}」` : `已将「${title}」移动到「${targetTitle}」`)
        : ''
    case 'cancel':
      return '已取消拖动书签'
  }
}

export function usePopupBookmarkFolderDrop({
  folderRows,
  folderTreeRef,
  mainRows,
  onDropBookmarks,
  onExpandFolder,
  selectionMode
}: {
  folderRows: readonly PopupFolderDropTargetLike[]
  folderTreeRef?: RefObject<HTMLDivElement | null>
  mainRows: readonly PopupFolderDropMainRowLike[]
  onDropBookmarks?: (bookmarkIds: string[], targetFolderId: string) => void
  onExpandFolder?: (folderId: string) => void
  selectionMode: boolean
}) {
  const sessionRef = useRef<PopupFolderDragSession | null>(null)
  const ghostElementRef = useRef<HTMLDivElement | null>(null)
  const folderRowMapRef = useRef(new Map<string, PopupFolderDropTargetLike>())
  folderRowMapRef.current = new Map(folderRows.map((row) => [row.folderId, row]))
  const onDropRef = useRef(onDropBookmarks)
  onDropRef.current = onDropBookmarks
  const onExpandRef = useRef(onExpandFolder)
  onExpandRef.current = onExpandFolder
  const hoverExpandTimerRef = useRef(0)
  const autoScrollFrameRef = useRef(0)
  const autoScrollDwellTimerRef = useRef(0)
  const autoScrollEdgeDirRef = useRef<-1 | 0 | 1>(0)
  const [preview, setPreview] = useState<PopupFolderDragPreview | null>(null)
  const [announcement, setAnnouncement] = useState('')

  const clearHoverExpandTimer = useCallback(() => {
    if (hoverExpandTimerRef.current) {
      window.clearTimeout(hoverExpandTimerRef.current)
      hoverExpandTimerRef.current = 0
    }
  }, [])

  const stopAutoScroll = useCallback(() => {
    if (autoScrollFrameRef.current) {
      window.cancelAnimationFrame(autoScrollFrameRef.current)
      autoScrollFrameRef.current = 0
    }
    if (autoScrollDwellTimerRef.current) {
      window.clearTimeout(autoScrollDwellTimerRef.current)
      autoScrollDwellTimerRef.current = 0
    }
    autoScrollEdgeDirRef.current = 0
  }, [])

  const updateDropTargetAtPoint = useCallback((session: PopupFolderDragSession, clientX: number, clientY: number) => {
    const hit = hitTestPopupFolderDropTarget(clientX, clientY, folderTreeRef?.current ?? null)
    const folderRow = hit ? folderRowMapRef.current.get(hit.folderId) : null
    const validTargetId = hit && canDropBookmarksIntoFolder(folderRow, session.draggedBookmarks) ? hit.folderId : null

    if (hit?.collapsed) {
      if (session.hoverExpandFolderId !== hit.folderId) {
        clearHoverExpandTimer()
        session.hoverExpandFolderId = hit.folderId
        hoverExpandTimerRef.current = window.setTimeout(() => {
          hoverExpandTimerRef.current = 0
          if (sessionRef.current?.hoverExpandFolderId === hit.folderId) {
            onExpandRef.current?.(hit.folderId)
          }
        }, POPUP_FOLDER_HOVER_EXPAND_DELAY_MS)
      }
    } else if (session.hoverExpandFolderId !== null) {
      clearHoverExpandTimer()
      session.hoverExpandFolderId = null
    }

    if (session.dropTargetFolderId !== validTargetId) {
      session.dropTargetFolderId = validTargetId
      const targetTitle = validTargetId ? (folderRow?.title || '') : ''
      if (targetTitle) {
        setAnnouncement(formatPopupFolderDropAnnouncement('hover', { targetTitle }))
      }
      setPreview((current) => current ? {
        ...current,
        dropTargetFolderId: validTargetId,
        dropTargetTitle: targetTitle
      } : null)
    }
  }, [clearHoverExpandTimer, folderTreeRef])

  const scheduleAutoScroll = useCallback(() => {
    const session = sessionRef.current
    const tree = folderTreeRef?.current
    if (!session || !tree || tree.hidden) {
      stopAutoScroll()
      return
    }
    const rect = tree.getBoundingClientRect()
    const inX = session.clientX >= rect.left && session.clientX <= rect.right
    let edgeDir: -1 | 0 | 1 = 0
    if (inX && session.clientY >= rect.top && session.clientY < rect.top + FOLDER_TREE_AUTO_SCROLL_EDGE_PX) {
      edgeDir = -1
    } else if (inX && session.clientY <= rect.bottom && session.clientY > rect.bottom - FOLDER_TREE_AUTO_SCROLL_EDGE_PX) {
      edgeDir = 1
    }
    if (!edgeDir) {
      stopAutoScroll()
      return
    }
    const tick = () => {
      autoScrollFrameRef.current = 0
      const activeSession = sessionRef.current
      const activeTree = folderTreeRef?.current
      if (!activeSession || !activeTree || activeTree.hidden) {
        stopAutoScroll()
        return
      }
      const activeRect = activeTree.getBoundingClientRect()
      if (activeSession.clientX < activeRect.left || activeSession.clientX > activeRect.right) {
        stopAutoScroll()
        return
      }
      let delta = 0
      if (activeSession.clientY >= activeRect.top && activeSession.clientY < activeRect.top + FOLDER_TREE_AUTO_SCROLL_EDGE_PX) {
        const ratio = (activeRect.top + FOLDER_TREE_AUTO_SCROLL_EDGE_PX - activeSession.clientY) / FOLDER_TREE_AUTO_SCROLL_EDGE_PX
        delta = -Math.max(2, Math.round(ratio * FOLDER_TREE_AUTO_SCROLL_MAX_PX))
      } else if (activeSession.clientY <= activeRect.bottom && activeSession.clientY > activeRect.bottom - FOLDER_TREE_AUTO_SCROLL_EDGE_PX) {
        const ratio = (activeSession.clientY - (activeRect.bottom - FOLDER_TREE_AUTO_SCROLL_EDGE_PX)) / FOLDER_TREE_AUTO_SCROLL_EDGE_PX
        delta = Math.max(2, Math.round(ratio * FOLDER_TREE_AUTO_SCROLL_MAX_PX))
      }
      if (!delta) {
        stopAutoScroll()
        return
      }
      const maxScrollTop = Math.max(0, activeTree.scrollHeight - activeTree.clientHeight)
      const nextScrollTop = Math.max(0, Math.min(maxScrollTop, activeTree.scrollTop + delta))
      if (nextScrollTop === activeTree.scrollTop) {
        return
      }
      activeTree.scrollTop = nextScrollTop
      updateDropTargetAtPoint(activeSession, activeSession.clientX, activeSession.clientY)
      autoScrollFrameRef.current = window.requestAnimationFrame(tick)
    }
    if (autoScrollFrameRef.current) {
      return
    }
    if (autoScrollEdgeDirRef.current === edgeDir && autoScrollDwellTimerRef.current) {
      return
    }
    stopAutoScroll()
    autoScrollEdgeDirRef.current = edgeDir
    // Dwell before scrolling so sweeping across the Sidepanel bottom edge does not jump rows away.
    autoScrollDwellTimerRef.current = window.setTimeout(() => {
      autoScrollDwellTimerRef.current = 0
      if (autoScrollEdgeDirRef.current === edgeDir && sessionRef.current) {
        autoScrollFrameRef.current = window.requestAnimationFrame(tick)
      }
    }, FOLDER_TREE_AUTO_SCROLL_DWELL_MS)
  }, [folderTreeRef, stopAutoScroll, updateDropTargetAtPoint])

  useEffect(() => () => {
    clearHoverExpandTimer()
    stopAutoScroll()
  }, [clearHoverExpandTimer, stopAutoScroll])

  const move = useCallback((clientX: number, clientY: number) => {
    const session = sessionRef.current
    if (!session) return
    session.clientX = clientX
    session.clientY = clientY
    if (ghostElementRef.current) {
      ghostElementRef.current.style.transform = `translate3d(${Math.round(clientX + 14)}px, ${Math.round(clientY + 12)}px, 0)`
    }
    updateDropTargetAtPoint(session, clientX, clientY)
    scheduleAutoScroll()
  }, [scheduleAutoScroll, updateDropTargetAtPoint])

  const start = useCallback((row: PopupFolderDropMainRowLike, clientX: number, clientY: number) => {
    const bookmarkIds = resolvePopupFolderDragBookmarkIds(row, selectionMode, mainRows)
    const idSet = new Set(bookmarkIds)
    const draggedBookmarks = mainRows
      .filter(item => idSet.has(item.bookmarkId))
      .map(item => ({ bookmarkId: item.bookmarkId, parentId: item.parentId }))
    sessionRef.current = {
      bookmarkIds,
      draggedBookmarks,
      clientX,
      clientY,
      dropTargetFolderId: null,
      hoverExpandFolderId: null
    }
    setPreview({
      bookmarkIds,
      count: bookmarkIds.length,
      title: row.title || row.displayUrl || '书签',
      url: row.url || '',
      initialX: clientX,
      initialY: clientY,
      dropTargetFolderId: null,
      dropTargetTitle: ''
    })
    setAnnouncement(formatPopupFolderDropAnnouncement('start', {
      count: bookmarkIds.length,
      title: row.title || row.displayUrl || '书签'
    }))
    move(clientX, clientY)
  }, [mainRows, move, selectionMode])

  const finish = useCallback((commit: boolean) => {
    const session = sessionRef.current
    clearHoverExpandTimer()
    stopAutoScroll()
    sessionRef.current = null
    const targetFolderTitle = session?.dropTargetFolderId
      ? (folderRowMapRef.current.get(session.dropTargetFolderId)?.title || '')
      : ''
    const previousTitle = preview?.title || '书签'
    setPreview(null)
    if (commit && session?.dropTargetFolderId) {
      setAnnouncement(formatPopupFolderDropAnnouncement('drop', {
        count: session.bookmarkIds.length,
        title: previousTitle,
        targetTitle: targetFolderTitle
      }))
      onDropRef.current?.(session.bookmarkIds, session.dropTargetFolderId)
    } else if (!commit && session) {
      setAnnouncement(formatPopupFolderDropAnnouncement('cancel'))
    }
  }, [clearHoverExpandTimer, preview?.title, stopAutoScroll])

  return {
    announcement,
    dragging: preview !== null,
    dropTargetFolderId: preview?.dropTargetFolderId ?? null,
    ghostElementRef,
    start,
    move,
    finish,
    preview
  }
}
