import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject
} from 'react'
import { prefersReducedMotion } from '../../shared/motion'
import {
  CONTINUITY_EASE_SETTLE,
  isKeyboardMotionInput
} from './continuity'

export interface PillGeometry {
  left: number
  top: number
  width: number
  height: number
}

export type TabSlideDirection = -1 | 0 | 1

export interface SlidingPillOptions {
  /** Duration in ms on desktop pointers (narrow containers scale up automatically). */
  durationMs?: number
  narrowDurationMs?: number
  keyboardDurationMs?: number
  /** Vertical height compression ratio at peak stretch (0.85 = ~15% compression). */
  squishScaleY?: number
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

export function playElasticPillGlide(
  pill: HTMLElement,
  from: PillGeometry,
  to: PillGeometry,
  options?: {
    durationMs?: number
    narrowDurationMs?: number
    keyboardDurationMs?: number
    squishScaleY?: number
  }
): Animation | null {
  if (typeof pill.animate !== 'function' || prefersReducedMotion()) {
    return null
  }

  const dx = from.left - to.left
  const dy = from.top - to.top
  const sx = to.width > 0 ? from.width / to.width : 1
  const sy = to.height > 0 ? from.height / to.height : 1

  if (
    Math.abs(dx) < 0.75 &&
    Math.abs(dy) < 0.75 &&
    Math.abs(sx - 1) < 0.01 &&
    Math.abs(sy - 1) < 0.01
  ) {
    return null
  }

  const keyboard = isKeyboardMotionInput()
  const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 640
  const baseDuration = isNarrow
    ? (options?.narrowDurationMs ?? 420)
    : (options?.durationMs ?? 280)
  const duration = keyboard
    ? (options?.keyboardDurationMs ?? 0)
    : baseDuration
  if (duration <= 0) {
    return null
  }

  const squishY = options?.squishScaleY ?? 0.85
  const sameRow = Math.abs(dy) < Math.max(8, to.height * 0.45)

  if (sameRow) {
    // Leading edge shoots ahead (~82%), trailing edge follows (~26%) -> natural elastic stretch.
    const movingRight = to.left > from.left
    const fromRight = from.left + from.width
    const toRight = to.left + to.width

    const midLeft = movingRight
      ? from.left + (to.left - from.left) * 0.24
      : from.left + (to.left - from.left) * 0.84
    const midRight = movingRight
      ? fromRight + (toRight - fromRight) * 0.84
      : fromRight + (toRight - fromRight) * 0.24

    const midWidth = Math.max(Math.min(from.width, to.width), midRight - midLeft)
    const midSx = to.width > 0 ? midWidth / to.width : 1
    const midDx = midLeft - to.left
    const midDy = dy * 0.35 + to.height * ((1 - squishY) / 2)

    return pill.animate(
      [
        {
          offset: 0,
          transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`
        },
        {
          offset: 0.38,
          transform: `translate3d(${midDx.toFixed(2)}px, ${midDy.toFixed(2)}px, 0) scale(${midSx.toFixed(4)}, ${squishY.toFixed(4)})`
        },
        {
          offset: 1,
          transform: 'translate3d(0, 0, 0) scale(1, 1)'
        }
      ],
      {
        duration,
        easing: CONTINUITY_EASE_SETTLE,
        composite: 'replace'
      }
    )
  }

  // Multi-row wrap (e.g., wrapped filter toolbar) glides cleanly without over-stretching horizontally.
  const midDx = dx * 0.32
  const midDy = dy * 0.32
  const midSx = 1 + (sx - 1) * 0.4
  return pill.animate(
    [
      {
        offset: 0,
        transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`
      },
      {
        offset: 0.4,
        transform: `translate3d(${midDx.toFixed(2)}px, ${midDy.toFixed(2)}px, 0) scale(${midSx.toFixed(4)}, 0.92)`
      },
      {
        offset: 1,
        transform: 'translate3d(0, 0, 0) scale(1, 1)'
      }
    ],
    {
      duration,
      easing: CONTINUITY_EASE_SETTLE,
      composite: 'replace'
    }
  )
}

/**
 * Measures the active tab/button inside `containerRef` and drives a single
 * shared indicator pill purely via compositor `transform` (zero `width` or
 * `left` transitions). Returns resting style, direction of the latest move,
 * and a ref callback for the indicator element.
 */
export function useSlidingPillIndicator(
  containerRef: RefObject<HTMLElement | null>,
  activeKey: string | number | null,
  options: SlidingPillOptions = {}
) {
  const pillRef = useRef<HTMLSpanElement | null>(null)
  const animRef = useRef<Animation | null>(null)
  const lastRectRef = useRef<PillGeometry | null>(null)
  const lastKeyRef = useRef<string | number | null>(activeKey)
  const [rect, setRect] = useState<PillGeometry | null>(null)
  const [direction, setDirection] = useState<TabSlideDirection>(0)
  const [transitionCount, setTransitionCount] = useState(0)

  const activeSelector = options.activeSelector ?? '[aria-selected="true"], [aria-pressed="true"], [data-active="true"], [data-selected]'
  const durationMs = options.durationMs ?? 280
  const narrowDurationMs = options.narrowDurationMs ?? 420
  const keyboardDurationMs = options.keyboardDurationMs ?? 0
  const squishScaleY = options.squishScaleY ?? 0.85

  const sync = useCallback((animate: boolean) => {
    const container = containerRef.current
    if (!container) {
      setRect(null)
      lastRectRef.current = null
      return
    }
    const activeTarget = container.querySelector<HTMLElement>(activeSelector)
    if (!activeTarget) {
      setRect(null)
      lastRectRef.current = null
      return
    }

    const next = measureRelativePill(container, activeTarget)
    if (!next) return

    const pill = pillRef.current
    let previous = lastRectRef.current
    if (animate && pill && animRef.current && animRef.current.playState === 'running') {
      // Capture live visual geometry mid-flight so rapid clicks smoothly retarget.
      previous = measureRelativePill(container, pill) ?? previous
    }
    animRef.current?.cancel()
    animRef.current = null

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

    if (animate && pill && previous) {
      // Commit resting geometry before starting transform-only WAAPI glide.
      pill.style.width = `${next.width}px`
      pill.style.height = `${next.height}px`
      pill.style.translate = `${next.left}px ${next.top}px`
      animRef.current = playElasticPillGlide(pill, previous, next, {
        durationMs,
        narrowDurationMs,
        keyboardDurationMs,
        squishScaleY
      })
    }

    lastRectRef.current = next
  }, [activeSelector, containerRef, durationMs, keyboardDurationMs, narrowDurationMs, squishScaleY])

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

  useEffect(() => () => {
    animRef.current?.cancel()
    animRef.current = null
  }, [])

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
