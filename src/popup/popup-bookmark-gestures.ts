import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { shouldSkipMotion } from '../shared/motion'
import type { PopupContentActionHandlers } from './components/PopupContent'
import type { PopupContentMainRowViewModel, PopupSelectionViewModel } from './components/PopupViewModels'
import {
  POPUP_FOLDER_DRAG_THRESHOLD_PX,
  resolvePopupBookmarkDragIntent,
  type usePopupBookmarkFolderDrop
} from './popup-folder-drop'
import { createPopupSelectionSwipe } from './popup-folder-management'
import { POPUP_BOOKMARK_ROW_HEIGHT } from './popup-row-presentation'

const HOLD_MS = 320
const EDGE_DWELL_MS = 150
const EDGE_RETRACT_STOP_PX = 6
const MAX_SCROLL_PX_PER_SECOND = 900
const ROW_BOUNDARY_TOLERANCE = 3
const START_ROW_REVERT_RATIO = 0.55

function getRowHeight(row: PopupContentMainRowViewModel) {
  return row.kind === 'result' ? row.presentation.rowHeight : POPUP_BOOKMARK_ROW_HEIGHT
}

function getRowMetrics(rows: readonly PopupContentMainRowViewModel[], targetIndex: number) {
  if (rows[0]?.kind === 'bookmark') {
    return { top: targetIndex * POPUP_BOOKMARK_ROW_HEIGHT, height: POPUP_BOOKMARK_ROW_HEIGHT }
  }
  let top = 0
  for (let index = 0; index < targetIndex && index < rows.length; index += 1) {
    top += getRowHeight(rows[index])
  }
  return { top, height: getRowHeight(rows[Math.min(targetIndex, rows.length - 1)]) }
}

function getRowIndex(rows: readonly PopupContentMainRowViewModel[], contentY: number) {
  if (rows[0].kind === 'bookmark') {
    return Math.min(rows.length - 1, Math.max(0, Math.floor(contentY / POPUP_BOOKMARK_ROW_HEIGHT)))
  }
  let bottom = 0
  for (const [index, row] of rows.entries()) {
    bottom += getRowHeight(row)
    if (contentY < bottom) return index
  }
  return rows.length - 1
}

function suppressPointerClick(pointerId: number) {
  const guard = new AbortController()
  const options = { capture: true, signal: guard.signal }
  const clear = () => guard.abort()
  window.addEventListener('pointerdown', clear, options)
  window.addEventListener('click', event => {
    if (!event.detail || ('pointerId' in event && event.pointerId !== pointerId)) return
    event.preventDefault()
    event.stopPropagation()
    clear()
  }, options)
  return clear
}

interface BookmarkGesture {
  cancel: (restore: boolean) => void
  valid: (rows: readonly PopupContentMainRowViewModel[], selecting: boolean) => boolean
}

export function usePopupBookmarkGestures({
  enabled,
  folderDrop,
  handlers,
  rows,
  selection
}: {
  enabled: boolean
  folderDrop: ReturnType<typeof usePopupBookmarkFolderDrop>
  handlers?: PopupContentActionHandlers
  rows: readonly PopupContentMainRowViewModel[]
  selection?: PopupSelectionViewModel
}) {
  const active = useRef<BookmarkGesture | null>(null)
  const clearClickGuard = useRef<(() => void) | null>(null)
  const [swiping, setSwiping] = useState(false)
  const selectionMode = Boolean(selection?.active)

  useLayoutEffect(() => {
    const session = active.current
    if (session && (!enabled || !session.valid(rows, selectionMode))) session.cancel(false)
  }, [enabled, rows, selectionMode])

  useLayoutEffect(() => () => {
    active.current?.cancel(false)
    clearClickGuard.current?.()
  }, [])

  function onListPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!enabled || active.current || !event.isPrimary || event.button !== 0 || event.defaultPrevented) return
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return
    const target = event.target instanceof Element ? event.target : null
    if (!target || target.closest('.popup-row-actions, .popup-row-action-button')) return
    if (!selectionMode && target.closest('[data-popup-tag-chip]')) return
    const element = target.closest<HTMLElement>('[data-bookmark-id][data-popup-row-index]')
    if (!element) return
    const startIndex = Number(element.dataset.popupRowIndex)
    const row = rows[startIndex]
    if (!row || row.bookmarkId !== element.dataset.bookmarkId) return

    const list = event.currentTarget
    const startScrollTop = list.scrollTop
    const { pointerId, clientX: startX, clientY: startY } = event
    const touch = event.pointerType === 'touch'
    const checkbox = selectionMode && Boolean(target.closest('.popup-row-select-slot'))
    const intent = { selectionMode, selected: Boolean(row.selected), checkbox, touch }
    const events = new AbortController()
    const { signal } = events
    let phase: 'pending' | 'swipe' | 'folder' = 'pending'
    let swipe: ReturnType<typeof createPopupSelectionSwipe> | undefined
    let clientY = startY
    let lastIndex = startIndex
    let lastRevertedStart = false
    let startRowTop = 0
    let startRowHeight = POPUP_BOOKMARK_ROW_HEIGHT
    let paddingTop = 0
    let holdTimer = 0
    let frame = 0
    let edgeSince = 0
    let edgeSpeed = 0
    let edgePeakY = startY
    let previousTime = 0
    let remainder = 0

    function stopScroll() {
      window.cancelAnimationFrame(frame)
      frame = 0
      edgeSpeed = 0
      remainder = 0
    }

    function scroll(time: number) {
      frame = 0
      const elapsed = Math.min(32, time - previousTime)
      previousTime = time
      if (time - edgeSince >= EDGE_DWELL_MS) {
        remainder += edgeSpeed * elapsed / 1000
        const delta = Math.trunc(remainder)
        if (delta) {
          remainder -= delta
          const before = list.scrollTop
          list.scrollTop += delta
          if (list.scrollTop === before) return
          updateRange()
        }
      }
      if (edgeSpeed) frame = window.requestAnimationFrame(scroll)
    }

    function bounds() {
      const rect = list.getBoundingClientRect()
      const dock = list.parentElement?.querySelector('.popup-selection-dock[data-dock-phase="open"]')
      const bottom = dock ? Math.min(rect.bottom, dock.getBoundingClientRect().top) : rect.bottom
      return { top: rect.top, bottom }
    }

    function resolveRevertedStart(contentY: number, directionFromStart: -1 | 0 | 1) {
      if (directionFromStart === 0) return false
      if (directionFromStart > 0) {
        const boundary = startRowTop + startRowHeight * START_ROW_REVERT_RATIO
        return lastRevertedStart
          ? contentY <= boundary + ROW_BOUNDARY_TOLERANCE
          : contentY <= boundary
      }
      const boundary = startRowTop + startRowHeight * (1 - START_ROW_REVERT_RATIO)
      return lastRevertedStart
        ? contentY >= boundary - ROW_BOUNDARY_TOLERANCE
        : contentY >= boundary
    }

    function updateRange() {
      if (!swipe) return
      const { top, bottom } = bounds()
      const startRowY = startY + startScrollTop - list.scrollTop
      const limit = Math.max(bottom - 1, startRowY)
      const contentY = list.scrollTop + Math.max(top, Math.min(limit, clientY)) - top - paddingTop
      let index = getRowIndex(rows, contentY)
      if (index !== lastIndex) {
        const direction = Math.sign(index - (lastIndex < 0 ? startIndex : lastIndex))
        if (direction) index = getRowIndex(rows, contentY - direction * ROW_BOUNDARY_TOLERANCE)
      }
      const nextRevertedStart = index === startIndex
        ? resolveRevertedStart(contentY, swipe.direction)
        : false
      if (index === lastIndex && nextRevertedStart === lastRevertedStart) return
      lastIndex = index
      lastRevertedStart = nextRevertedStart
      handlers?.onBookmarkSwipeSelect?.(swipe.at(index, nextRevertedStart))
    }

    function updateScroll(deltaY: number) {
      const { top, bottom } = bounds()
      const edge = Math.min(36, (bottom - top) / 4)
      const distance = Math.min(clientY - top, bottom - clientY)
      const direction = clientY - top < bottom - clientY ? -1 : 1
      if (distance >= edge) {
        stopScroll()
        return
      }
      const sameDirectionActive = Boolean(frame && Math.sign(edgeSpeed) === direction)
      if (!sameDirectionActive) {
        if (deltaY * direction <= 0) {
          stopScroll()
          return
        }
      } else {
        edgePeakY = direction > 0 ? Math.max(edgePeakY, clientY) : Math.min(edgePeakY, clientY)
        if ((edgePeakY - clientY) * direction >= EDGE_RETRACT_STOP_PX) {
          stopScroll()
          return
        }
      }
      if (direction > 0 ? list.scrollTop + list.clientHeight >= list.scrollHeight : list.scrollTop <= 0) {
        stopScroll()
        return
      }
      const intensity = Math.min(1, (edge - distance) / (edge + 18))
      if (!sameDirectionActive) {
        stopScroll()
        edgePeakY = clientY
        edgeSince = previousTime = performance.now()
        frame = window.requestAnimationFrame(scroll)
      }
      edgeSpeed = direction * (70 + (MAX_SCROLL_PX_PER_SECOND - 70) * intensity ** 2)
    }

    function beginSwipe(held = true) {
      phase = 'swipe'
      swipe = createPopupSelectionSwipe(rows, startIndex, selection?.anchorId ?? '')
      const metrics = getRowMetrics(rows, startIndex)
      startRowTop = metrics.top
      startRowHeight = metrics.height
      paddingTop = Number.parseFloat(window.getComputedStyle(list).paddingTop) || 0
      try {
        list.setPointerCapture(pointerId)
      } catch {
        // Synthetic or interrupted pointers may not support capture; window listeners still finish cleanly.
      }
      if (!selectionMode) handlers?.onBookmarkSelectFromContext?.(row.bookmarkId)
      else if (held) handlers?.onBookmarkSwipeSelect?.(swipe.at(startIndex, false))
      else lastIndex = -1
      setSwiping(true)
      list.addEventListener('scroll', updateRange, { passive: true, signal })
    }

    function finish(commit: boolean, restore = false) {
      events.abort()
      window.clearTimeout(holdTimer)
      stopScroll()
      active.current = null
      if (phase === 'pending') return
      try {
        if (list.hasPointerCapture(pointerId)) list.releasePointerCapture(pointerId)
      } catch {
        // Ignore stale pointer IDs after browser-initiated capture loss.
      }
      clearClickGuard.current?.()
      clearClickGuard.current = suppressPointerClick(pointerId)
      if (phase === 'folder') {
        folderDrop.finish(commit)
        return
      }
      setSwiping(false)
      if (commit && !selectionMode && lastIndex === startIndex && !lastRevertedStart && element?.isConnected) {
        const covered = element.getBoundingClientRect().bottom - bounds().bottom
        if (covered > 0) {
          list.scrollBy({
            top: covered + Math.max(paddingTop, 10),
            behavior: shouldSkipMotion() ? 'instant' : 'smooth'
          })
        }
      }
      if (!restore || !swipe) return
      if (selectionMode) handlers?.onBookmarkSwipeSelect?.(swipe.base)
      else handlers?.onSelectionModeChange?.(false)
    }

    function move(pointer: PointerEvent) {
      if (pointer.pointerId !== pointerId) return
      if (pointer.pointerType === 'mouse' && !(pointer.buttons & 1)) {
        finish(false, true)
        return
      }
      const deltaY = pointer.clientY - clientY
      clientY = pointer.clientY
      if (phase === 'pending') {
        const moveX = pointer.clientX - startX
        const moveY = clientY - startY
        const holdThreshold = touch && !checkbox ? 10 : POPUP_FOLDER_DRAG_THRESHOLD_PX
        if (Math.max(Math.abs(moveX), Math.abs(moveY)) >= holdThreshold) {
          window.clearTimeout(holdTimer)
        }
        const action = resolvePopupBookmarkDragIntent(moveX, moveY, intent)
        if (action === 'pending') return
        window.clearTimeout(holdTimer)
        if (action === 'scroll') {
          finish(false)
          return
        }
        pointer.preventDefault()
        if (action === 'folder') {
          phase = 'folder'
          folderDrop.start(row, pointer.clientX, clientY)
          return
        }
        beginSwipe(false)
      }
      pointer.preventDefault()
      if (phase === 'folder') {
        folderDrop.move(pointer.clientX, clientY)
      } else {
        updateRange()
        updateScroll(deltaY)
      }
    }

    active.current = {
      cancel: restore => finish(false, restore),
      valid: (currentRows, selecting) => selecting === (selectionMode || phase === 'swipe') &&
        currentRows.length === rows.length && currentRows.every((item, index) => item.bookmarkId === rows[index].bookmarkId)
    }
    if (handlers?.onBookmarkSwipeSelect && (selectionMode || selection?.canEnter)) {
      holdTimer = window.setTimeout(beginSwipe, HOLD_MS)
    }
    if (touch) {
      list.addEventListener('touchmove', touchEvent => {
        if (phase === 'swipe' && touchEvent.cancelable) touchEvent.preventDefault()
      }, { passive: false, signal })
      list.addEventListener('contextmenu', contextEvent => {
        contextEvent.preventDefault()
        contextEvent.stopPropagation()
      }, { capture: true, signal })
    }
    window.addEventListener('pointermove', move, { passive: false, signal })
    window.addEventListener('pointerup', pointer => {
      if (pointer.pointerId !== pointerId) return
      if (phase !== 'pending') {
        pointer.preventDefault()
        clientY = pointer.clientY
        if (phase === 'folder') folderDrop.move(pointer.clientX, clientY)
        else updateRange()
      }
      finish(true)
    }, { signal })
    window.addEventListener('pointercancel', pointer => {
      if (pointer.pointerId === pointerId) finish(false, true)
    }, { signal })
    list.addEventListener('lostpointercapture', pointer => {
      if (pointer.target === list && pointer instanceof PointerEvent && pointer.pointerId === pointerId) {
        finish(false, true)
      }
    }, { signal })
    window.addEventListener('blur', () => finish(false, true), { signal })
    window.addEventListener('keydown', key => {
      if (key.key !== 'Escape') return
      key.preventDefault()
      key.stopPropagation()
      finish(false, true)
    }, { capture: true, signal })
  }

  return { onListPointerDown, swiping }
}
