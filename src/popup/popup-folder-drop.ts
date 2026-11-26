import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
export interface PopupFolderDropMainRowLike {
  bookmarkId: string
  displayUrl?: string
  parentId?: string
  selected?: boolean
  title?: string
  url?: string
}

export const POPUP_FOLDER_DRAG_THRESHOLD_PX = 6
export const POPUP_FOLDER_HOVER_EXPAND_DELAY_MS = 520
const FOLDER_TREE_AUTO_SCROLL_EDGE_PX = 32
const FOLDER_TREE_AUTO_SCROLL_MAX_PX = 10
const FOLDER_TREE_AUTO_SCROLL_DWELL_MS = 180
const IGNORED_DRAG_START_SELECTOR = '.popup-row-actions, .popup-row-action-button, .popup-row-checkbox, [data-popup-tag-chip], [data-open-tab-switch]'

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
  activated: boolean
  bookmarkIds: string[]
  draggedBookmarks: Array<{ bookmarkId: string; parentId?: string }>
  pointerId: number
  pointerType: string
  startX: number
  startY: number
  clientX: number
  clientY: number
  title: string
  url: string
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

export function usePopupBookmarkFolderDrop({
  busy,
  enabled,
  folderRows,
  folderTreeRef,
  mainRows,
  onDropBookmarks,
  onExpandFolder,
  selectionMode
}: {
  busy: boolean
  enabled: boolean
  folderRows: readonly PopupFolderDropTargetLike[]
  folderTreeRef?: RefObject<HTMLDivElement | null>
  mainRows: readonly PopupFolderDropMainRowLike[]
  onDropBookmarks?: (bookmarkIds: string[], targetFolderId: string) => void
  onExpandFolder?: (folderId: string) => void
  selectionMode: boolean
}) {
  const sessionRef = useRef<PopupFolderDragSession | null>(null)
  const ghostElementRef = useRef<HTMLDivElement | null>(null)
  const mainRowsRef = useRef(mainRows)
  mainRowsRef.current = mainRows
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
  const suppressClickCleanupRef = useRef<(() => void) | null>(null)
  const [listening, setListening] = useState(false)
  const [preview, setPreview] = useState<PopupFolderDragPreview | null>(null)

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

  const armSuppressTrailingClick = useCallback((waitForPointerUp = false) => {
    suppressClickCleanupRef.current?.()
    let timerId = 0
    const cleanup = () => {
      window.removeEventListener('click', handleClickCapture, true)
      window.removeEventListener('pointerdown', cleanup, true)
      window.removeEventListener('pointerup', handlePointerRelease, true)
      window.removeEventListener('pointercancel', handlePointerRelease, true)
      if (timerId) {
        window.clearTimeout(timerId)
        timerId = 0
      }
      if (suppressClickCleanupRef.current === cleanup) {
        suppressClickCleanupRef.current = null
      }
    }
    const scheduleCleanup = () => {
      if (!timerId) {
        timerId = window.setTimeout(cleanup, 0)
      }
    }
    const handlePointerRelease = () => {
      scheduleCleanup()
    }
    const handleClickCapture = (event: MouseEvent) => {
      event.preventDefault()
      event.stopPropagation()
      cleanup()
    }
    window.addEventListener('click', handleClickCapture, true)
    window.addEventListener('pointerdown', cleanup, true)
    if (waitForPointerUp) {
      window.addEventListener('pointerup', handlePointerRelease, true)
      window.addEventListener('pointercancel', handlePointerRelease, true)
    } else {
      scheduleCleanup()
    }
    suppressClickCleanupRef.current = cleanup
  }, [])

  const endSession = useCallback((suppressClick: boolean, waitForPointerUp = false) => {
    clearHoverExpandTimer()
    stopAutoScroll()
    sessionRef.current = null
    setListening(false)
    setPreview(null)
    if (suppressClick) {
      armSuppressTrailingClick(waitForPointerUp)
    }
  }, [armSuppressTrailingClick, clearHoverExpandTimer, stopAutoScroll])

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
    if (!session || !session.activated || !tree || tree.hidden) {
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
      if (!activeSession || !activeSession.activated || !activeTree || activeTree.hidden) {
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
      if (autoScrollEdgeDirRef.current === edgeDir && sessionRef.current?.activated) {
        autoScrollFrameRef.current = window.requestAnimationFrame(tick)
      }
    }, FOLDER_TREE_AUTO_SCROLL_DWELL_MS)
  }, [folderTreeRef, stopAutoScroll, updateDropTargetAtPoint])

  useEffect(() => {
    if (!enabled || busy) {
      if (sessionRef.current) {
        endSession(false)
      }
    }
  }, [busy, enabled, endSession])

  useEffect(() => () => {
    clearHoverExpandTimer()
    stopAutoScroll()
    suppressClickCleanupRef.current?.()
  }, [clearHoverExpandTimer, stopAutoScroll])

  useLayoutEffect(() => {
    if (!listening) {
      return
    }
    const handlePointerMove = (event: PointerEvent) => {
      const session = sessionRef.current
      if (!session || event.pointerId !== session.pointerId) {
        return
      }
      if (session.pointerType === 'mouse' && (event.buttons & 1) === 0) {
        endSession(session.activated, false)
        return
      }
      session.clientX = event.clientX
      session.clientY = event.clientY
      if (!session.activated) {
        const distance = Math.hypot(event.clientX - session.startX, event.clientY - session.startY)
        if (distance < POPUP_FOLDER_DRAG_THRESHOLD_PX) {
          return
        }
        session.activated = true
        setPreview({
          bookmarkIds: session.bookmarkIds,
          count: session.bookmarkIds.length,
          title: session.title,
          url: session.url,
          initialX: event.clientX,
          initialY: event.clientY,
          dropTargetFolderId: null,
          dropTargetTitle: ''
        })
      }
      event.preventDefault()
      if (ghostElementRef.current) {
        ghostElementRef.current.style.transform = `translate3d(${Math.round(event.clientX + 14)}px, ${Math.round(event.clientY + 12)}px, 0)`
      }
      updateDropTargetAtPoint(session, event.clientX, event.clientY)
      scheduleAutoScroll()
    }
    const handlePointerUp = (event: PointerEvent) => {
      const session = sessionRef.current
      if (!session || event.pointerId !== session.pointerId) {
        return
      }
      if (!session.activated) {
        endSession(false)
        return
      }
      event.preventDefault()
      updateDropTargetAtPoint(session, event.clientX, event.clientY)
      const targetFolderId = session.dropTargetFolderId
      const bookmarkIds = [...session.bookmarkIds]
      endSession(true)
      if (targetFolderId && bookmarkIds.length > 0) {
        onDropRef.current?.(bookmarkIds, targetFolderId)
      }
    }
    const handlePointerCancel = (event: PointerEvent) => {
      const session = sessionRef.current
      if (!session || event.pointerId !== session.pointerId) {
        return
      }
      endSession(session.activated, false)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      const session = sessionRef.current
      if (!session || event.key !== 'Escape') {
        return
      }
      if (session.activated) {
        event.preventDefault()
        event.stopPropagation()
      }
      endSession(session.activated, true)
    }
    const handleBlur = () => {
      if (sessionRef.current) {
        endSession(sessionRef.current.activated, true)
      }
    }
    window.addEventListener('pointermove', handlePointerMove, { passive: false })
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerCancel)
    window.addEventListener('keydown', handleKeyDown, true)
    window.addEventListener('blur', handleBlur)
    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerCancel)
      window.removeEventListener('keydown', handleKeyDown, true)
      window.removeEventListener('blur', handleBlur)
    }
  }, [endSession, listening, scheduleAutoScroll, updateDropTargetAtPoint])

  const onListPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (!enabled || busy || event.button !== 0 || event.pointerType === 'touch') {
      return
    }
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
      return
    }
    const target = event.target instanceof HTMLElement ? event.target : null
    if (!target || target.closest(IGNORED_DRAG_START_SELECTOR)) {
      return
    }
    const rowElement = target.closest<HTMLElement>('[data-bookmark-id][data-popup-row-index]')
    if (!rowElement) {
      return
    }
    const rowIndex = Number(rowElement.dataset.popupRowIndex)
    const bookmarkId = String(rowElement.dataset.bookmarkId || '')
    const currentRows = mainRowsRef.current
    if (!Number.isInteger(rowIndex) || rowIndex < 0 || rowIndex >= currentRows.length) {
      return
    }
    const row = currentRows[rowIndex]
    if (!row || row.bookmarkId !== bookmarkId) {
      return
    }
    if (selectionMode && !row.selected) {
      return
    }
    const bookmarkIds = resolvePopupFolderDragBookmarkIds(row, selectionMode, currentRows)
    const idSet = new Set(bookmarkIds)
    const draggedBookmarks = currentRows
      .filter((item) => idSet.has(item.bookmarkId))
      .map((item) => ({ bookmarkId: item.bookmarkId, parentId: item.parentId }))

    sessionRef.current = {
      activated: false,
      bookmarkIds,
      draggedBookmarks: draggedBookmarks.length ? draggedBookmarks : [{ bookmarkId: row.bookmarkId, parentId: row.parentId }],
      pointerId: event.pointerId,
      pointerType: event.pointerType || 'mouse',
      startX: event.clientX,
      startY: event.clientY,
      clientX: event.clientX,
      clientY: event.clientY,
      title: row.title || row.displayUrl || '书签',
      url: row.url || '',
      dropTargetFolderId: null,
      hoverExpandFolderId: null
    }
    setListening(true)
  }, [busy, enabled, selectionMode])

  return {
    dragging: preview !== null,
    dropTargetFolderId: preview?.dropTargetFolderId ?? null,
    ghostElementRef,
    onListPointerDown,
    preview
  }
}
