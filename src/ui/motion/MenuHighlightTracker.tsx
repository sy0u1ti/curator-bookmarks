import { useEffect, useRef, type RefObject } from 'react'
import { prefersReducedMotion, shouldSkipMotion } from '../../shared/motion'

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
    if (shouldSkipMotion() || container.closest('[data-filtering="true"]')) {
      container.dataset.menuInteracted = ''
    }

    const measureRelative = (target: HTMLElement) => {
      const width = target.offsetWidth
      const height = target.offsetHeight
      if (width <= 0 || height <= 0) {
        return null
      }

      // Walk offsetParent chain to container so parent scale() animations never
      // distort the highlight pill's CSS layout width or coordinates.
      let x = 0
      let y = 0
      let node: HTMLElement | null = target
      let reachedContainer = false
      while (node && node !== container) {
        x += node.offsetLeft
        y += node.offsetTop
        const parent: Element | null = node.offsetParent
        if (!(parent instanceof HTMLElement)) break
        if (parent === container) {
          reachedContainer = true
          break
        }
        x += parent.clientLeft
        y += parent.clientTop
        node = parent
      }

      if (reachedContainer) {
        return { x, y, width, height }
      }

      const containerRect = container.getBoundingClientRect()
      const targetRect = target.getBoundingClientRect()
      if (targetRect.width <= 0 || targetRect.height <= 0) return null
      const scaleX = container.offsetWidth > 0 ? containerRect.width / container.offsetWidth : 1
      const scaleY = container.offsetHeight > 0 ? containerRect.height / container.offsetHeight : 1
      return {
        x: (targetRect.left - containerRect.left) / (scaleX || 1) + container.scrollLeft - container.clientLeft,
        y: (targetRect.top - containerRect.top) / (scaleY || 1) + container.scrollTop - container.clientTop,
        width: targetRect.width / (scaleX || 1),
        height: targetRect.height / (scaleY || 1)
      }
    }

    const update = (instant = false) => {
      const target = container.querySelector<HTMLElement>(selector)
      if (!target || target.hasAttribute('data-disabled') || target.hasAttribute('disabled')) {
        visibleRef.current = false
        pill.dataset.visible = 'false'
        delete pill.dataset.tone
        return
      }

      const metrics = measureRelative(target)
      if (!metrics) {
        visibleRef.current = false
        pill.dataset.visible = 'false'
        return
      }

      const isDanger =
        target.dataset.danger === 'true' ||
        target.classList.contains('danger') ||
        target.classList.contains('text-ds-danger-text')

      pill.dataset.tone = isDanger ? 'danger' : 'default'
      pill.style.width = `${metrics.width}px`
      pill.style.height = `${metrics.height}px`

      const shouldSnap = instant || !visibleRef.current || prefersReducedMotion()
      if (shouldSnap) {
        pill.dataset.snap = 'true'
        pill.style.transform = `translate3d(${metrics.x.toFixed(1)}px, ${metrics.y.toFixed(1)}px, 0)`
        void pill.offsetWidth
        delete pill.dataset.snap
      } else {
        pill.style.transform = `translate3d(${metrics.x.toFixed(1)}px, ${metrics.y.toFixed(1)}px, 0)`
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
    const resizeObserver = typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => update(true))
      : null
    resizeObserver?.observe(container)
    const onScroll = () => update(true)
    container.addEventListener('scroll', onScroll, { passive: true })

    return () => {
      observer.disconnect()
      resizeObserver?.disconnect()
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
