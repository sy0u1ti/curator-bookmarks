import { useEffect, useLayoutEffect, type RefObject } from 'react'

export interface HorizontalRailOverflowState {
  overflowLeft: boolean
  overflowRight: boolean
}

export const HORIZONTAL_RAIL_OVERFLOW_EPSILON_PX = 1

export function computeHorizontalRailOverflow(
  scrollLeft: number,
  clientWidth: number,
  scrollWidth: number,
  epsilon: number = HORIZONTAL_RAIL_OVERFLOW_EPSILON_PX
): HorizontalRailOverflowState {
  const maxScrollLeft = Math.max(0, scrollWidth - clientWidth)
  if (maxScrollLeft <= epsilon || clientWidth <= 0) {
    return { overflowLeft: false, overflowRight: false }
  }
  const clampedLeft = Math.max(0, Math.min(scrollLeft, maxScrollLeft))
  return {
    overflowLeft: clampedLeft > epsilon,
    overflowRight: maxScrollLeft - clampedLeft > epsilon
  }
}

export function resolveHorizontalWheelDelta(
  deltaX: number,
  deltaY: number,
  deltaMode: number,
  clientWidth: number
): number {
  if (deltaY === 0 || deltaX !== 0) {
    return 0
  }
  if (deltaMode === 1) {
    return deltaY * 16
  }
  if (deltaMode === 2) {
    return deltaY * Math.max(clientWidth, 1)
  }
  return deltaY
}

export function computeNextHorizontalScrollLeft(
  scrollLeft: number,
  clientWidth: number,
  scrollWidth: number,
  delta: number,
  epsilon: number = HORIZONTAL_RAIL_OVERFLOW_EPSILON_PX
): number | null {
  const maxScrollLeft = Math.max(0, scrollWidth - clientWidth)
  if (maxScrollLeft <= epsilon || delta === 0) {
    return null
  }
  if (delta < 0 && scrollLeft <= 0) {
    return null
  }
  if (delta > 0 && scrollLeft >= maxScrollLeft - 0.5) {
    return null
  }
  return Math.max(0, Math.min(maxScrollLeft, scrollLeft + delta))
}

function syncRailOverflowAttributes(el: HTMLElement): void {
  const { overflowLeft, overflowRight } = computeHorizontalRailOverflow(
    el.scrollLeft,
    el.clientWidth,
    el.scrollWidth
  )
  const leftVal = overflowLeft ? 'true' : 'false'
  const rightVal = overflowRight ? 'true' : 'false'
  if (el.getAttribute('data-overflow-left') !== leftVal) {
    el.setAttribute('data-overflow-left', leftVal)
  }
  if (el.getAttribute('data-overflow-right') !== rightVal) {
    el.setAttribute('data-overflow-right', rightVal)
  }
}

export function useHorizontalRailOverflow(
  ref: RefObject<HTMLElement | null>,
  contentKey?: unknown
): void {
  useLayoutEffect(() => {
    const el = ref.current
    if (el) syncRailOverflowAttributes(el)
  }, [ref, contentKey])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const sync = () => syncRailOverflowAttributes(el)
    sync()

    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) return
      const delta = resolveHorizontalWheelDelta(event.deltaX, event.deltaY, event.deltaMode, el.clientWidth)
      const next = computeNextHorizontalScrollLeft(el.scrollLeft, el.clientWidth, el.scrollWidth, delta)
      if (next === null) return
      event.preventDefault()
      el.scrollLeft = next
      sync()
    }

    el.addEventListener('scroll', sync, { passive: true })
    el.addEventListener('wheel', onWheel, { passive: false })

    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null
    resizeObserver?.observe(el)
    const mutationObserver = typeof MutationObserver !== 'undefined' ? new MutationObserver(sync) : null
    mutationObserver?.observe(el, { childList: true, subtree: true, characterData: true })

    return () => {
      el.removeEventListener('scroll', sync)
      el.removeEventListener('wheel', onWheel)
      resizeObserver?.disconnect()
      mutationObserver?.disconnect()
    }
  }, [ref])
}
