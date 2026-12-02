import { useLayoutEffect, useRef, type RefObject } from 'react'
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

/**
 * Plays a lightweight directional content entrance on the panel node whenever
 * `activeKey` moves across `orderedKeys`, without remounting React children or
 * resetting scroll refs.
 */
export function useDirectionalPanelEntrance<T extends string | number>(
  panelRef: RefObject<HTMLElement | null>,
  activeKey: T,
  orderedKeys: readonly T[]
): void {
  const previousIndexRef = useRef<number>(-1)
  const animRef = useRef<Animation | null>(null)

  useLayoutEffect(() => {
    const currentIndex = orderedKeys.indexOf(activeKey)
    const previousIndex = previousIndexRef.current
    previousIndexRef.current = currentIndex

    if (previousIndex === -1 || currentIndex === -1 || currentIndex === previousIndex) {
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

    const fromX = currentIndex > previousIndex ? 12 : -12
    animRef.current = element.animate(
      [
        { opacity: 0, transform: `translate3d(${fromX}px, 0, 0)` },
        { opacity: 1, transform: 'translate3d(0, 0, 0)' }
      ],
      {
        duration: 220,
        easing: CONTINUITY_EASE_SETTLE
      }
    )
  }, [activeKey, orderedKeys, panelRef])
}
