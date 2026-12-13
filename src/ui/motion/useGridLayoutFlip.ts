import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import {
  animateGridReorderFlip,
  interruptGridMove,
  readBoxRect,
  type BoxRect,
  type GridFlipOptions
} from './continuity'

export interface UseGridLayoutFlipOptions extends GridFlipOptions {
  /** Attribute name holding the stable item ID (e.g., `data-bookmark-id`). */
  idAttribute: string
  /** CSS selector for direct or descendant items to track inside containerRef. */
  itemSelector: string
  /** Serialized layout/order key; FLIP runs only when this key changes. */
  layoutKey: string
  /** Disable FLIP during active drags, preboot handoff, or hidden states. */
  disabled?: boolean
  /** Skip FLIP if item count exceeds this cap to protect massive lists. */
  maxItems?: number
}

/**
 * Captures visible grid item rects before layout mutations and replays smooth
 * compositor-only FLIP moves (with cross-row edge wrapping) when `layoutKey`
 * changes. Automatically suppresses animations during window resizes and drags.
 */
export function useGridLayoutFlip(
  containerRef: RefObject<HTMLElement | null>,
  options: UseGridLayoutFlipOptions
): void {
  const {
    idAttribute,
    itemSelector,
    layoutKey,
    disabled = false,
    maxItems = 160,
    duration = 240,
    keyboardDuration = 150,
    easing,
    rowThresholdPx,
    crossRowWrapOffsetPx
  } = options

  const previousRectsRef = useRef<Map<string, BoxRect>>(new Map())
  const previousKeyRef = useRef<string | null>(null)
  const resizingUntilRef = useRef<number>(0)
  const lastViewportWidthRef = useRef<number>(
    typeof window !== 'undefined' ? window.innerWidth : 0
  )

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onResize = () => {
      resizingUntilRef.current = performance.now() + 220
      lastViewportWidthRef.current = window.innerWidth
    }
    window.addEventListener('resize', onResize, { passive: true })
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useLayoutEffect(() => {
    const container = containerRef.current
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const viewportChanged =
      typeof window !== 'undefined' && window.innerWidth !== lastViewportWidthRef.current
    if (viewportChanged) {
      lastViewportWidthRef.current = window.innerWidth
      resizingUntilRef.current = now + 220
    }

    if (!container) {
      previousRectsRef.current.clear()
      previousKeyRef.current = layoutKey
      return
    }

    const nodes = container.querySelectorAll<HTMLElement>(itemSelector)
    if (nodes.length > maxItems) {
      previousRectsRef.current.clear()
      previousKeyRef.current = layoutKey
      return
    }

    const elements = new Map<string, HTMLElement>()
    const nextRects = new Map<string, BoxRect>()
    for (const node of nodes) {
      const id = node.getAttribute(idAttribute)
      if (!id) continue
      interruptGridMove(node, previousRectsRef.current.get(id))
      const rect = readBoxRect(node)
      if (!rect) continue
      elements.set(id, node)
      nextRects.set(id, rect)
    }

    const keyChanged = previousKeyRef.current !== null && previousKeyRef.current !== layoutKey
    const isResizing = now < resizingUntilRef.current

    if (keyChanged && !disabled && !isResizing && previousRectsRef.current.size > 0) {
      animateGridReorderFlip(elements, previousRectsRef.current, nextRects, {
        duration,
        keyboardDuration,
        easing,
        rowThresholdPx,
        crossRowWrapOffsetPx
      })
    }

    previousRectsRef.current = nextRects
    previousKeyRef.current = layoutKey
  }, [
    containerRef,
    crossRowWrapOffsetPx,
    disabled,
    duration,
    easing,
    idAttribute,
    itemSelector,
    keyboardDuration,
    layoutKey,
    maxItems,
    rowThresholdPx
  ])
}
