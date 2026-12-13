import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject
} from 'react'
import { type BoxRect as PillGeometry } from './continuity'
import { usePillMotion } from './pill-motion'

export type TabSlideDirection = -1 | 0 | 1

export interface SlidingPillOptions {
  /** Selector for the currently active item inside containerRef. */
  activeSelector?: string
  /** Extra dependencies that can resize/reposition items without changing activeKey. */
  layoutKey?: string | number
}

function measureRelativePill(
  container: HTMLElement,
  target: HTMLElement
): PillGeometry | null {
  const containerRect = container.getBoundingClientRect()
  const targetRect = target.getBoundingClientRect()
  if (targetRect.width <= 0 || targetRect.height <= 0) {
    return null
  }
  return {
    left: targetRect.left - containerRect.left + container.scrollLeft - container.clientLeft,
    top: targetRect.top - containerRect.top + container.scrollTop - container.clientTop,
    width: targetRect.width,
    height: targetRect.height
  }
}

export function useSlidingPillIndicator(
  containerRef: RefObject<HTMLElement | null>,
  activeKey: string | number | null,
  options: SlidingPillOptions = {}
) {
  const pillRef = useRef<HTMLSpanElement | null>(null)
  const move = usePillMotion()
  const lastRectRef = useRef<PillGeometry | null>(null)
  const lastKeyRef = useRef<string | number | null>(activeKey)
  const [rect, setRect] = useState<PillGeometry | null>(null)
  const [direction, setDirection] = useState<TabSlideDirection>(0)
  const [transitionCount, setTransitionCount] = useState(0)

  const activeSelector = options.activeSelector ?? '[aria-selected="true"], [aria-pressed="true"], [data-active="true"], [data-selected]'

  const sync = useCallback((animate: boolean) => {
    const container = containerRef.current
    const activeTarget = container?.querySelector<HTMLElement>(activeSelector)
    const next = container && activeTarget && lastKeyRef.current != null
      ? measureRelativePill(container, activeTarget)
      : null
    const previous = lastRectRef.current
    lastRectRef.current = next
    move(pillRef.current, lastKeyRef.current, next)
    if (!next) {
      setRect(null)
      return
    }

    if (animate && previous) {
      const nextDir: TabSlideDirection =
        next.left > previous.left + 1 ? 1 : next.left < previous.left - 1 ? -1 : 0
      setDirection(nextDir)
      setTransitionCount((count) => count + 1)
    }

    setRect((current) =>
      current &&
      Math.abs(current.left - next.left) < 0.25 &&
      Math.abs(current.top - next.top) < 0.25 &&
      Math.abs(current.width - next.width) < 0.25 &&
      Math.abs(current.height - next.height) < 0.25
        ? current
        : next
    )
  }, [activeSelector, containerRef, move])

  useLayoutEffect(() => {
    const keyChanged = lastKeyRef.current !== activeKey
    lastKeyRef.current = activeKey
    sync(keyChanged)
  }, [activeKey, options.layoutKey, sync])

  useEffect(() => {
    const container = containerRef.current
    if (!container || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => sync(false))
    observer.observe(container)
    return () => observer.disconnect()
  }, [containerRef, sync])

  const pillStyle: CSSProperties | undefined = rect
    ? {
        width: `${rect.width}px`,
        height: `${rect.height}px`,
        translate: `${rect.left}px ${rect.top}px`,
        transformOrigin: 'left top'
      }
    : undefined

  return {
    pillRef,
    pillStyle,
    visible: rect !== null,
    direction,
    transitionCount
  }
}
