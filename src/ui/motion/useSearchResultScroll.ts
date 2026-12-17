import { useLayoutEffect, useRef } from 'react'
import { isKeyboardMotionInput } from './continuity'

// Combobox focus stays on the input. Move only its result viewport, leaving
// the page and any enclosing disclosure at their current positions.
export function useSearchResultScroll(query: string | undefined, activeIndex: number, pending = false) {
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const previousQuery = useRef(query)

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!viewport || pending) return
    const changed = previousQuery.current !== query
    previousQuery.current = query
    if (!changed && !isKeyboardMotionInput()) return
    if (changed || activeIndex === 0) viewport.scrollTop = 0
    if (activeIndex < 0) return

    const revealActive = () => {
      if (viewport.scrollHeight <= viewport.clientHeight) return
      const active = viewport.querySelector('[role="option"][aria-selected="true"]')
      if (!active) return
      const bounds = viewport.getBoundingClientRect()
      const row = active.getBoundingClientRect()
      const inset = parseFloat(getComputedStyle(viewport).paddingTop)
      if (row.bottom > bounds.bottom - inset) {
        viewport.scrollTop += Math.ceil(row.bottom - bounds.bottom + inset)
      } else if (row.top < bounds.top + inset) {
        viewport.scrollTop -= Math.ceil(bounds.top + inset - row.top)
      }
    }
    revealActive()
    // The available height can shrink without a new query or keypress.
    const resize = new ResizeObserver(revealActive)
    resize.observe(viewport)
    return () => resize.disconnect()
  }, [query, activeIndex, pending])

  return viewportRef
}
