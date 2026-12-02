import { useEffect, useRef, type RefObject } from 'react'
import { prefersReducedMotion } from '../../shared/motion'

export interface MenuHighlightTrackerProps {
  containerRef: RefObject<HTMLElement | null>
  /** CSS selector matching the currently highlighted item inside containerRef. */
  selector?: string
  /** Optional key that forces an immediate re-sync (e.g., active index or open state). */
  syncKey?: string | number | boolean
  className?: string
}

const DEFAULT_HIGHLIGHT_SELECTOR =
  '[data-cascade-highlighted], [data-highlighted], [data-active="true"]'

/**
 * Passive, zero-re-render sliding highlight pill for menus, selects, and
 * autocomplete lists. Watches highlight attribute mutations and glides one
 * compositor-only `transform` layer behind the active row without affecting
 * hit targets or cascade safe-triangle geometry.
 */
export function MenuHighlightTracker({
  containerRef,
  selector = DEFAULT_HIGHLIGHT_SELECTOR,
  syncKey,
  className = ''
}: MenuHighlightTrackerProps) {
  const pillRef = useRef<HTMLSpanElement | null>(null)
  const visibleRef = useRef(false)

  useEffect(() => {
    const container = containerRef.current
    const pill = pillRef.current
    if (!container || !pill) return

    const update = (instant = false) => {
      const target = container.querySelector<HTMLElement>(selector)
      if (!target || target.hasAttribute('data-disabled') || target.hasAttribute('disabled')) {
        visibleRef.current = false
        pill.dataset.visible = 'false'
        delete pill.dataset.tone
        return
      }

      const containerRect = container.getBoundingClientRect()
      const targetRect = target.getBoundingClientRect()
      if (targetRect.width <= 0 || targetRect.height <= 0) {
        visibleRef.current = false
        pill.dataset.visible = 'false'
        return
      }

      const x = targetRect.left - containerRect.left + container.scrollLeft - container.clientLeft
      const y = targetRect.top - containerRect.top + container.scrollTop - container.clientTop
      const isDanger =
        target.dataset.danger === 'true' ||
        target.classList.contains('danger') ||
        target.classList.contains('text-ds-danger-text')

      pill.dataset.tone = isDanger ? 'danger' : 'default'
      pill.style.width = `${targetRect.width}px`
      pill.style.height = `${targetRect.height}px`

      const shouldSnap = instant || !visibleRef.current || prefersReducedMotion()
      if (shouldSnap) {
        pill.dataset.snap = 'true'
        pill.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`
        void pill.offsetWidth
        delete pill.dataset.snap
      } else {
        pill.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`
      }

      visibleRef.current = true
      pill.dataset.visible = 'true'
    }

    update(true)

    const observer = new MutationObserver(() => update(false))
    observer.observe(container, {
      subtree: true,
      attributes: true,
      attributeFilter: ['data-highlighted', 'data-cascade-highlighted', 'data-active', 'data-popup-open', 'aria-selected']
    })
    const onScroll = () => update(true)
    container.addEventListener('scroll', onScroll, { passive: true })

    return () => {
      observer.disconnect()
      container.removeEventListener('scroll', onScroll)
    }
  }, [containerRef, selector, syncKey])

  return (
    <span
      ref={pillRef}
      aria-hidden="true"
      data-visible="false"
      className={`curator-menu-highlight ${className}`.trim()}
    />
  )
}
