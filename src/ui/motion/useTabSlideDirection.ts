import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { prefersReducedMotion } from '../../shared/motion'
import {
  CONTINUITY_EASE_SETTLE,
  isKeyboardMotionInput,
  REDUCED_MOTION_FADE_MS
} from './continuity'

export type TabDirection = 'none' | 'left' | 'right'

/**
 * Tracks directional movement across an ordered tab list so incoming tab panels
 * enter from the same side as the newly selected tab.
 */
export function useTabSlideDirection<T extends string | number>(
  activeKey: T,
  orderedKeys: readonly T[]
): { direction: TabDirection; key: string } {
  const previousIndexRef = useRef<number>(-1)
  const directionRef = useRef<TabDirection>('none')
  const revisionRef = useRef(0)

  const currentIndex = orderedKeys.indexOf(activeKey)
  if (
    previousIndexRef.current !== -1 &&
    currentIndex !== -1 &&
    currentIndex !== previousIndexRef.current
  ) {
    directionRef.current = currentIndex > previousIndexRef.current ? 'right' : 'left'
    revisionRef.current += 1
  }
  if (currentIndex !== -1) {
    previousIndexRef.current = currentIndex
  }

  return {
    direction: directionRef.current,
    key: `${String(activeKey)}:${revisionRef.current}`
  }
}

export interface DirectionalPanelEntranceOptions {
  disabled?: boolean
  distancePx?: number
  durationMs?: number
  narrowDurationMs?: number
}

/**
 * Plays a lightweight directional content entrance on the panel node whenever
 * `activeKey` moves across `orderedKeys`, without remounting React children or
 * resetting scroll refs.
 */
export function useDirectionalPanelEntrance<T extends string | number>(
  panelRef: RefObject<HTMLElement | null>,
  activeKey: T,
  orderedKeys: readonly T[],
  options: DirectionalPanelEntranceOptions = {}
): void {
  const {
    disabled = false,
    distancePx = 12,
    durationMs = 220,
    narrowDurationMs = 280
  } = options
  const previousIndexRef = useRef<number>(-1)
  const animRef = useRef<Animation | null>(null)

  useLayoutEffect(() => {
    const currentIndex = orderedKeys.indexOf(activeKey)
    const previousIndex = previousIndexRef.current
    previousIndexRef.current = currentIndex

    if (disabled || previousIndex === -1 || currentIndex === -1 || currentIndex === previousIndex) {
      return
    }

    const element = panelRef.current
    if (!element || typeof element.animate !== 'function') {
      return
    }

    animRef.current?.cancel()
    animRef.current = null

    if (isKeyboardMotionInput()) {
      return
    }

    if (prefersReducedMotion()) {
      animRef.current = element.animate(
        [{ opacity: 0.01 }, { opacity: 1 }],
        { duration: REDUCED_MOTION_FADE_MS, easing: 'linear' }
      )
      return
    }

    const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 640
    const duration = isNarrow ? narrowDurationMs : durationMs
    if (distancePx <= 0) {
      animRef.current = element.animate(
        [{ opacity: 0.25 }, { opacity: 1 }],
        {
          duration,
          easing: CONTINUITY_EASE_SETTLE
        }
      )
      return
    }
    const fromX = currentIndex > previousIndex ? distancePx : -distancePx
    animRef.current = element.animate(
      [
        { opacity: 0, transform: `translate3d(${fromX}px, 0, 0)` },
        { opacity: 1, transform: 'translate3d(0, 0, 0)' }
      ],
      {
        duration,
        easing: CONTINUITY_EASE_SETTLE
      }
    )
  }, [activeKey, disabled, distancePx, durationMs, narrowDurationMs, orderedKeys, panelRef])
}

/**
 * Plays a lightweight compositor-only fade + vertical micro-settle whenever
 * a view mode switches after initial mount (never on first paint or keyboard/reduced motion).
 */
export function useModeSwapEntrance<T extends string>(
  containerRef: RefObject<HTMLElement | null>,
  modeKey: T,
  options?: { disabled?: boolean; distanceY?: number; durationMs?: number }
): void {
  const { disabled = false, distanceY = 6, durationMs = 200 } = options ?? {}
  const prevModeRef = useRef<T>(modeKey)
  const animRef = useRef<Animation | null>(null)

  useEffect(() => () => {
    animRef.current?.cancel()
    animRef.current = null
  }, [])

  useLayoutEffect(() => {
    const previousMode = prevModeRef.current
    prevModeRef.current = modeKey
    if (disabled || previousMode === modeKey) {
      return
    }
    const element = containerRef.current
    if (!element || typeof element.animate !== 'function' || isKeyboardMotionInput()) {
      return
    }
    animRef.current?.cancel()
    if (prefersReducedMotion()) {
      animRef.current = element.animate(
        [{ opacity: 0.72 }, { opacity: 1 }],
        { duration: REDUCED_MOTION_FADE_MS, easing: 'linear' }
      )
      return
    }
    animRef.current = element.animate(
      [
        { opacity: 0, transform: `translate3d(0, ${distanceY}px, 0)` },
        { opacity: 1, transform: 'translate3d(0, 0, 0)' }
      ],
      { duration: durationMs, easing: CONTINUITY_EASE_SETTLE }
    )
  }, [containerRef, disabled, distanceY, durationMs, modeKey])
}
