import { useLayoutEffect, useRef, type RefObject } from 'react'
import { prefersReducedMotion } from '../../shared/motion'
import {
  animateElementFlip,
  CONTINUITY_EASE_SETTLE,
  isKeyboardMotionInput,
  readBoxRect,
  REDUCED_MOTION_FADE_MS,
  type BoxRect
} from './continuity'

export interface UseCardDialogTransitionOptions {
  open: boolean
  bookmarkId: string
  sourceElement?: HTMLElement | null
  panelRef: RefObject<HTMLDivElement | null>
  titleRef: RefObject<HTMLHeadingElement | null>
  bodyRef: RefObject<HTMLDivElement | null>
}

function findOriginCardElement(
  bookmarkId: string,
  sourceElement?: HTMLElement | null
): HTMLElement | null {
  if (typeof document === 'undefined') return null
  const escapedId = bookmarkId && typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(bookmarkId)
    : ''
  const peekCard = escapedId
    ? document.querySelector<HTMLElement>(`#bookmark-peek-popover[data-peek-bookmark-id="${escapedId}"]`)
    : null
  const bookmarkCard = escapedId
    ? document.querySelector<HTMLElement>(`[data-bookmark-id="${escapedId}"]`)
    : null
  const fallbackSource = sourceElement && sourceElement.isConnected ? sourceElement : null
  const activeTrigger = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
    ? document.activeElement
    : null
  return peekCard ?? bookmarkCard ?? fallbackSource ?? activeTrigger
}

/**
 * Shared-element card-to-dialog FLIP transition: grows the opaque reader panel
 * from the clicked bookmark card or peek popover, scales the single title node
 * smoothly, delays body fade-in past halfway, and collapses back to the source
 * card on close when still visible in the viewport.
 */
export function useCardDialogTransition({
  open,
  bookmarkId,
  sourceElement,
  panelRef,
  titleRef,
  bodyRef
}: UseCardDialogTransitionOptions): void {
  const sourceCardRef = useRef<HTMLElement | null>(null)
  const sourceRectRef = useRef<{ rect: BoxRect; radius: string } | null>(null)
  const wasOpenRef = useRef(false)

  if (open && !wasOpenRef.current) {
    const sourceEl = findOriginCardElement(bookmarkId, sourceElement)
    sourceCardRef.current = sourceEl
    const rect = readBoxRect(sourceEl)
    sourceRectRef.current = sourceEl && rect
      ? { rect, radius: getComputedStyle(sourceEl).borderRadius || '12px' }
      : null
  }

  useLayoutEffect(() => {
    const wasOpen = wasOpenRef.current
    wasOpenRef.current = open
    const panel = panelRef.current
    if (!panel || typeof panel.animate !== 'function') return

    const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 640
    const openDuration = isNarrow ? 480 : 320
    const closeDuration = isNarrow ? 360 : 240
    const reduced = prefersReducedMotion()
    const keyboard = isKeyboardMotionInput()

    if (open && !wasOpen) {
      const source = sourceRectRef.current
      if (reduced) {
        panel.animate([{ opacity: 0.01 }, { opacity: 1 }], {
          duration: REDUCED_MOTION_FADE_MS,
          easing: 'linear'
        })
        return
      }
      if (!source) return
      const targetRadius = getComputedStyle(panel).borderRadius || '24px'
      animateElementFlip(panel, source.rect, {
        duration: openDuration,
        keyboardDuration: 180,
        scaleMode: 'both',
        borderRadiusFrom: source.radius,
        borderRadiusTo: targetRadius
      })
      if (!keyboard && titleRef.current && typeof titleRef.current.animate === 'function') {
        titleRef.current.animate(
          [
            { transform: 'scale(0.88)', transformOrigin: 'left center' },
            { transform: 'scale(1)', transformOrigin: 'left center' }
          ],
          { duration: openDuration, easing: CONTINUITY_EASE_SETTLE }
        )
      }
      if (!keyboard && bodyRef.current && typeof bodyRef.current.animate === 'function') {
        bodyRef.current.animate(
          [
            { opacity: 0, transform: 'translate3d(0, 8px, 0)' },
            { opacity: 1, transform: 'translate3d(0, 0, 0)' }
          ],
          {
            duration: Math.round(openDuration * 0.55),
            delay: Math.round(openDuration * 0.45),
            easing: CONTINUITY_EASE_SETTLE,
            fill: 'backwards'
          }
        )
      }
      return
    }

    if (!open && wasOpen && !reduced && !keyboard) {
      const liveSource = sourceCardRef.current
      const liveRect = liveSource && liveSource.isConnected ? readBoxRect(liveSource) : null
      const inViewport = Boolean(
        liveRect &&
        liveRect.top + liveRect.height > 0 &&
        liveRect.top < window.innerHeight &&
        liveRect.left + liveRect.width > 0 &&
        liveRect.left < window.innerWidth
      )
      const currentRect = readBoxRect(panel)
      if (!inViewport || !liveRect || !currentRect || currentRect.width <= 0 || currentRect.height <= 0) {
        return
      }

      const dx = (liveRect.left + liveRect.width / 2) - (currentRect.left + currentRect.width / 2)
      const dy = (liveRect.top + liveRect.height / 2) - (currentRect.top + currentRect.height / 2)
      const sx = Math.max(0.18, Math.min(2.5, liveRect.width / currentRect.width))
      const sy = Math.max(0.18, Math.min(2.5, liveRect.height / currentRect.height))
      const targetRadius = liveSource ? (getComputedStyle(liveSource).borderRadius || '12px') : '12px'
      const currentRadius = getComputedStyle(panel).borderRadius || '24px'

      if (bodyRef.current && typeof bodyRef.current.animate === 'function') {
        bodyRef.current.animate(
          [{ opacity: 1 }, { opacity: 0 }],
          { duration: Math.round(closeDuration * 0.32), easing: 'ease-out', fill: 'forwards' }
        )
      }
      panel.animate(
        [
          {
            transform: 'translate3d(0, 0, 0) scale(1, 1)',
            borderRadius: currentRadius,
            opacity: 1
          },
          {
            transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`,
            borderRadius: targetRadius,
            opacity: 0
          }
        ],
        {
          duration: closeDuration,
          easing: CONTINUITY_EASE_SETTLE,
          fill: 'forwards'
        }
      )
    }
  }, [bodyRef, open, panelRef, titleRef])
}
