import { useEffect, useRef, type RefObject } from 'react'
import { shouldSkipMotion } from '../../shared/motion'

export interface MenuHighlightTrackerProps {
  containerRef: RefObject<HTMLElement | null>
  /** CSS selector matching the currently highlighted item inside containerRef. */
  selector?: string
  /** Optional key that forces an immediate re-sync (e.g., active index or open state). */
  syncKey?: string | number | boolean
  /** Native toolbar hover changes without mutating a menu highlight attribute. */
  followPointer?: boolean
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
  followPointer = false,
  className = ''
}: MenuHighlightTrackerProps) {
  const pillRef = useRef<HTMLSpanElement | null>(null)
  const refreshRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    refreshRef.current?.()
  }, [syncKey])

  useEffect(() => {
    const container = containerRef.current
    const pill = pillRef.current
    if (!container || !pill) return
    const finishEntrance = () => container.setAttribute('data-menu-interacted', '')
    if (shouldSkipMotion() || container.closest('[data-filtering="true"]')) finishEntrance()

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

    let lastPosition = ''
    const update = (instant = false) => {
      const target = container.querySelector<HTMLElement>(selector)
      const metrics = target && !target.matches('[data-disabled], :disabled, [aria-disabled="true"]')
        ? measureRelative(target) : null
      if (!target || !metrics) {
        if (pill.dataset.visible === 'true') {
          pill.dataset.visible = 'false'
          delete pill.dataset.tone
          lastPosition = ''
        }
        return
      }

      const isDanger =
        target.dataset.danger === 'true' ||
        target.classList.contains('danger') ||
        target.classList.contains('text-ds-danger-text')

      const tone = isDanger ? 'danger' : 'default'
      if (pill.dataset.tone !== tone) pill.dataset.tone = tone
      const position = `translate3d(${metrics.x.toFixed(1)}px, ${metrics.y.toFixed(1)}px, 0)`
      const width = `${metrics.width}px`
      const height = `${metrics.height}px`
      if (position === lastPosition && pill.style.width === width && pill.style.height === height) return

      // Keep the first position unanimated until the next move. Forcing layout
      // here to remove the snap flag would interrupt every new highlight.
      if (instant || !lastPosition || shouldSkipMotion()) pill.dataset.snap = 'true'
      else delete pill.dataset.snap
      pill.style.width = width
      pill.style.height = height
      pill.style.transform = position
      if (!lastPosition) pill.dataset.visible = 'true'
      lastPosition = position
    }

    update(true)
    refreshRef.current = () => {
      const filtering = Boolean(container.closest('[data-filtering="true"]'))
      if (filtering && !container.hasAttribute('data-menu-interacted')) finishEntrance()
      update(filtering)
    }

    const observer = followPointer ? null : new MutationObserver(() => update(false))
    observer?.observe(container, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-highlighted', 'data-cascade-highlighted', 'data-active', 'data-popup-open', 'data-disabled', 'data-danger', 'disabled', 'aria-disabled']
    })
    const resizeObserver = typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => update(true))
      : null
    resizeObserver?.observe(container)
    const onPointerOver = (event: PointerEvent) => {
      // Keep the previous position across the small gaps between tools.
      if (event.pointerType !== 'mouse' || !(event.target instanceof Element)) return
      const control = event.target.closest(selector)
      if (!control || (event.relatedTarget instanceof Node && control.contains(event.relatedTarget))) return
      update()
    }
    const onPointerLeave = () => update()
    if (followPointer) {
      container.addEventListener('pointerover', onPointerOver, { passive: true })
      container.addEventListener('pointerleave', onPointerLeave)
    }
    // The pill belongs to the same scroll content as the highlighted row.
    // Native scrolling already moves both by exactly the same distance.
    container.addEventListener('pointermove', finishEntrance, { once: true, passive: true })
    container.addEventListener('keydown', finishEntrance, { once: true })

    return () => {
      refreshRef.current = null
      observer?.disconnect()
      resizeObserver?.disconnect()
      container.removeEventListener('pointerover', onPointerOver)
      container.removeEventListener('pointerleave', onPointerLeave)
      container.removeEventListener('pointermove', finishEntrance)
      container.removeEventListener('keydown', finishEntrance)
    }
  }, [containerRef, followPointer, selector])

  return (
    <span
      ref={pillRef}
      aria-hidden="true"
      data-visible="false"
      className={`curator-menu-highlight ${className}`.trim()}
    />
  )
}
