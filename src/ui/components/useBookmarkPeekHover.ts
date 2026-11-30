import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'
import {
  BOOKMARK_PEEK_HOVER_CLOSE_MS,
  BOOKMARK_PEEK_HOVER_OPEN_MS,
  BOOKMARK_PEEK_HOVER_WARM_SWAP_MS,
  BOOKMARK_PEEK_SCROLL_COOLDOWN_MS,
  isPointerHeadingToPeekPopover,
  isPointerSweepingFast,
  type BookmarkPeekInput,
  type PointerTrailSample
} from '../../shared/bookmark-peek'
import type { MenuBounds, MenuPoint } from '../base/menu-intent'

export interface BookmarkPeekTarget extends BookmarkPeekInput {
  anchorElement: HTMLElement | null
  returnFocusElement?: HTMLElement | null
  trigger: 'hover' | 'keyboard'
}

const MAX_TRAIL_SAMPLES = 6
const TRAIL_WINDOW_MS = 120
const FAST_SWEEP_RECHECK_MS = 80

export function useBookmarkPeekHover({
  suppressed,
  isPeekOpen,
  isHoverTriggered,
  isEditingNotes,
  getPopoverBounds,
  onOpenHover,
  onCloseHover
}: {
  suppressed: boolean
  isPeekOpen: () => boolean
  isHoverTriggered: () => boolean
  isEditingNotes: () => boolean
  getPopoverBounds: () => MenuBounds | null
  onOpenHover: (target: BookmarkPeekTarget) => void
  onCloseHover: () => void
}) {
  const openTimerRef = useRef<number>(0)
  const closeTimerRef = useRef<number>(0)
  const scrollTimerRef = useRef<number>(0)
  const scrollingRef = useRef(false)
  const previousPointRef = useRef<MenuPoint | null>(null)
  const lastPointRef = useRef<MenuPoint | null>(null)
  const trailRef = useRef<PointerTrailSample[]>([])
  const suppressedRef = useRef(suppressed)
  suppressedRef.current = suppressed

  const clearOpenTimer = useCallback(() => {
    if (openTimerRef.current) {
      window.clearTimeout(openTimerRef.current)
      openTimerRef.current = 0
    }
  }, [])

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = 0
    }
  }, [])

  const cancelAll = useCallback(() => {
    clearOpenTimer()
    clearCloseTimer()
    if (scrollTimerRef.current) {
      window.clearTimeout(scrollTimerRef.current)
      scrollTimerRef.current = 0
    }
    scrollingRef.current = false
    trailRef.current = []
  }, [clearCloseTimer, clearOpenTimer])

  const recordPointerSample = useCallback((x: number, y: number) => {
    const now = performance.now()
    const cutoff = now - TRAIL_WINDOW_MS
    const next = trailRef.current.filter((sample) => sample.t >= cutoff)
    next.push({ x, y, t: now })
    if (next.length > MAX_TRAIL_SAMPLES) {
      next.splice(0, next.length - MAX_TRAIL_SAMPLES)
    }
    trailRef.current = next
  }, [])

  useEffect(() => {
    if (suppressed) {
      clearOpenTimer()
      clearCloseTimer()
      if (isPeekOpen() && isHoverTriggered()) {
        onCloseHover()
      }
    }
  }, [clearCloseTimer, clearOpenTimer, isHoverTriggered, isPeekOpen, onCloseHover, suppressed])

  useEffect(() => cancelAll, [cancelAll])

  const scheduleClose = useCallback((delayMs: number) => {
    clearCloseTimer()
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = 0
      if (isEditingNotes()) return
      if (isPeekOpen() && isHoverTriggered()) {
        onCloseHover()
      }
    }, delayMs)
  }, [clearCloseTimer, isEditingNotes, isHoverTriggered, isPeekOpen, onCloseHover])

  const handleTriggerPointerEnter = useCallback((
    bookmark: BookmarkPeekInput,
    anchorElement: HTMLElement | null,
    event: ReactPointerEvent<HTMLElement>
  ) => {
    if (
      event.pointerType !== 'mouse' ||
      suppressedRef.current ||
      scrollingRef.current ||
      isEditingNotes() ||
      (isPeekOpen() && !isHoverTriggered()) ||
      !anchorElement
    ) {
      return
    }
    const point = { x: event.clientX, y: event.clientY }
    const warmOpen = isPeekOpen() && isHoverTriggered()
    const headingToOpenPopover = warmOpen && isPointerHeadingToPeekPopover(
      previousPointRef.current ?? lastPointRef.current,
      point,
      getPopoverBounds()
    )
    previousPointRef.current = lastPointRef.current ?? point
    lastPointRef.current = point
    recordPointerSample(point.x, point.y)

    if (headingToOpenPopover) {
      clearOpenTimer()
      return
    }

    clearCloseTimer()
    clearOpenTimer()

    const scheduleOpen = (delayMs: number) => {
      openTimerRef.current = window.setTimeout(() => {
        openTimerRef.current = 0
        if (
          suppressedRef.current ||
          scrollingRef.current ||
          isEditingNotes() ||
          (isPeekOpen() && !isHoverTriggered()) ||
          !anchorElement.isConnected
        ) {
          return
        }
        if (isPointerSweepingFast(trailRef.current, performance.now())) {
          scheduleOpen(FAST_SWEEP_RECHECK_MS)
          return
        }
        onOpenHover({
          ...bookmark,
          anchorElement,
          returnFocusElement: anchorElement,
          trigger: 'hover'
        })
      }, delayMs)
    }

    scheduleOpen(warmOpen ? BOOKMARK_PEEK_HOVER_WARM_SWAP_MS : BOOKMARK_PEEK_HOVER_OPEN_MS)
  }, [clearCloseTimer, clearOpenTimer, getPopoverBounds, isEditingNotes, isHoverTriggered, isPeekOpen, onOpenHover, recordPointerSample])

  const handleTriggerPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType !== 'mouse') return
    previousPointRef.current = lastPointRef.current
    lastPointRef.current = { x: event.clientX, y: event.clientY }
    recordPointerSample(event.clientX, event.clientY)
  }, [recordPointerSample])

  const handleTriggerPointerLeave = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType !== 'mouse') return
    clearOpenTimer()
    if (!isPeekOpen() || !isHoverTriggered() || isEditingNotes()) {
      return
    }
    const currentPoint = { x: event.clientX, y: event.clientY }
    const headingToPopover = isPointerHeadingToPeekPopover(
      previousPointRef.current ?? lastPointRef.current,
      currentPoint,
      getPopoverBounds()
    )
    scheduleClose(headingToPopover ? Math.round(BOOKMARK_PEEK_HOVER_CLOSE_MS * 1.5) : BOOKMARK_PEEK_HOVER_CLOSE_MS)
  }, [clearOpenTimer, getPopoverBounds, isEditingNotes, isHoverTriggered, isPeekOpen, scheduleClose])

  const handlePopoverPointerEnter = useCallback(() => {
    clearCloseTimer()
  }, [clearCloseTimer])

  const handlePopoverPointerLeave = useCallback(() => {
    if (!isPeekOpen() || !isHoverTriggered() || isEditingNotes()) {
      return
    }
    scheduleClose(BOOKMARK_PEEK_HOVER_CLOSE_MS)
  }, [isEditingNotes, isHoverTriggered, isPeekOpen, scheduleClose])

  const notifyScroll = useCallback(() => {
    scrollingRef.current = true
    clearOpenTimer()
    clearCloseTimer()
    if (isPeekOpen() && isHoverTriggered() && !isEditingNotes()) {
      onCloseHover()
    }
    if (scrollTimerRef.current) {
      window.clearTimeout(scrollTimerRef.current)
    }
    scrollTimerRef.current = window.setTimeout(() => {
      scrollTimerRef.current = 0
      scrollingRef.current = false
    }, BOOKMARK_PEEK_SCROLL_COOLDOWN_MS)
  }, [clearCloseTimer, clearOpenTimer, isEditingNotes, isHoverTriggered, isPeekOpen, onCloseHover])

  return {
    cancelAll,
    handlePopoverPointerEnter,
    handlePopoverPointerLeave,
    handleTriggerPointerEnter,
    handleTriggerPointerLeave,
    handleTriggerPointerMove,
    notifyScroll
  }
}
