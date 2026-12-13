import { useCallback, useLayoutEffect, useRef } from 'react'
import { shouldSkipMotion } from '../../shared/motion'
import { isTouchMotionInput } from '../../shared/motion-preferences'
import { CONTINUITY_EASE_SETTLE, type BoxRect } from './continuity'

const peak = 0.38

function interpolate(from: BoxRect, to: BoxRect, progress: number): BoxRect {
  return {
    left: from.left + (to.left - from.left) * progress,
    top: from.top + (to.top - from.top) * progress,
    width: from.width + (to.width - from.width) * progress,
    height: from.height + (to.height - from.height) * progress
  }
}

function stretch(from: BoxRect, to: BoxRect): BoxRect {
  const middle = interpolate(from, to, 0.54)
  const travel = Math.abs(to.left - from.left)
  const sameRow = Math.abs(from.top - to.top) < to.height * 0.45
  const extra = sameRow ? Math.min(travel * 0.6, Math.min(from.width, to.width) * 0.75) : 0
  const height = to.height * (sameRow ? 0.85 : 0.94)
  return {
    left: middle.left - extra / 2,
    top: middle.top + (middle.height - height) / 2,
    width: middle.width + extra,
    height
  }
}

interface PillFlight {
  animation: Animation
  current: () => BoxRect
}

function glide(element: HTMLElement, from: BoxRect, to: BoxRect, segment: boolean): PillFlight | null {
  if (shouldSkipMotion() || typeof element.animate !== 'function') return null
  const middle = stretch(from, to)
  const frame = (rect: BoxRect, offset: number) => {
    const horizontal = 100 * (rect.left - (segment ? 0 : to.left)) / to.width
    const vertical = 100 * (rect.top - to.top) / to.height
    return {
      offset,
      transform: `translate3d(${horizontal}%, ${vertical}%, 0) scale(${rect.width / to.width}, ${rect.height / to.height})`
    }
  }
  const animation = element.animate([frame(from, 0), frame(middle, peak), frame(to, 1)], {
    pseudoElement: segment ? '::before' : null,
    duration: isTouchMotionInput() ? 420 : 280,
    easing: CONTINUITY_EASE_SETTLE
  })
  return {
    animation,
    current() {
      const progress = animation.effect?.getComputedTiming().progress ?? 1
      return progress < peak
        ? interpolate(from, middle, progress / peak)
        : interpolate(middle, to, (progress - peak) / (1 - peak))
    }
  }
}

export function usePillMotion() {
  const flight = useRef<PillFlight | null>(null)
  const last = useRef<{ key: unknown; rect: BoxRect } | null>(null)
  useLayoutEffect(() => () => {
    flight.current?.animation.cancel()
    flight.current = null
    last.current = null
  }, [])

  return useCallback((element: HTMLElement | null, key: unknown, rect: BoxRect | null, segment = false) => {
    const previous = last.current
    const next = rect && rect.width > 0 && rect.height > 0 ? rect : null
    if (next && previous && key === previous.key && next.left === previous.rect.left &&
      next.top === previous.rect.top && next.width === previous.rect.width && next.height === previous.rect.height) return
    const from = flight.current?.current() ?? previous?.rect
    flight.current?.animation.cancel()
    flight.current = null
    last.current = next ? { key, rect: next } : null
    if (element && previous && next && from && key !== previous.key) {
      flight.current = glide(element, from, next, segment)
    }
  }, [])
}
