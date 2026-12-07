import { useLayoutEffect, useRef, type RefObject } from 'react'
import { shouldSkipMotion } from '../../shared/motion'
import { CONTINUITY_EASE_REORDER, CONTINUITY_EASE_SETTLE, readBoxRect } from './continuity'

export interface UseListFlipOptions {
  /** Attribute holding the stable item key (e.g. `data-popup-row-key`). */
  idAttribute: string
  /** Selector for the items to track inside the container. */
  itemSelector: string
  /** Joined keys in display order; a change means the list was mutated. */
  signature: string
  /** Skip animation during drags, loading states or other transient layouts. */
  disabled?: boolean
  /** Move duration for surviving rows. */
  duration?: number
  /** Move duration when the change came from the keyboard. */
  keyboardDuration?: number
  /** How long a removed row stays visible while it leaves. */
  exitDuration?: number
  /** Give up on very long lists so a huge frame never blocks the thread. */
  maxItems?: number
}

interface RowSnapshot {
  node: HTMLElement
  rect: { left: number; top: number; width: number; height: number }
}

const GHOST_CLASS = 'curator-list-exit-ghost'

function isKeyboardInput(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset.motionInput === 'keyboard'
}

/**
 * One list, one continuous move. When rows are inserted, removed, reordered or
 * replaced (for example a bookmark list becoming search results), surviving
 * rows travel from their old box to their new one with transforms only, rows
 * that disappear linger for a moment as an inert snapshot while they fade, and
 * rows that arrive fade in after the move is mostly done.
 *
 * Nothing here animates layout: the DOM is already at its final positions, and
 * only compositor properties are played back from the previous frame.
 */
export function useListFlip(
  containerRef: RefObject<HTMLElement | null>,
  options: UseListFlipOptions
): void {
  const {
    idAttribute,
    itemSelector,
    signature,
    disabled = false,
    duration = 220,
    keyboardDuration = 140,
    exitDuration = 120,
    maxItems = 160
  } = options

  const previousRef = useRef(new Map<string, RowSnapshot>())
  const scrolledRef = useRef<number | null>(null)
  const signatureRef = useRef<string | null>(null)

  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) {
      previousRef.current.clear()
      return
    }

    const scrollTop = container.scrollTop
    const scrolledAway = scrolledRef.current !== null && Math.abs(scrollTop - scrolledRef.current) > 0.5
    scrolledRef.current = scrollTop

    const nodes = container.querySelectorAll<HTMLElement>(itemSelector)
    const next = new Map<string, RowSnapshot>()
    for (const node of nodes) {
      const key = node.getAttribute(idAttribute)
      const rect = key ? readBoxRect(node) : null
      if (key && rect) next.set(key, { node, rect })
    }

    const previous = previousRef.current
    const mutated = signatureRef.current !== null && signatureRef.current !== signature
    previousRef.current = next
    signatureRef.current = signature
    if (!previous.size || !mutated || nodes.length > maxItems || disabled || scrolledAway || shouldSkipMotion()) {
      return
    }

    const motionDuration = isKeyboardInput() ? keyboardDuration : duration
    for (const [key, entry] of next) {
      const before = previous.get(key)
      if (!before) {
        // Arrived with this change: fade in once the move is mostly done.
        if (motionDuration <= 0) continue
        entry.node.animate(
          [{ opacity: 0 }, { opacity: 1 }],
          { duration: Math.round(motionDuration * 0.55), delay: Math.round(motionDuration * 0.45), easing: CONTINUITY_EASE_SETTLE, fill: 'backwards' }
        )
        continue
      }
      const dx = before.rect.left - entry.rect.left
      const dy = before.rect.top - entry.rect.top
      const sizeChanged =
        Math.abs(before.rect.width - entry.rect.width) > 8 ||
        Math.abs(before.rect.height - entry.rect.height) > 8
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue
      if (sizeChanged) {
        // Different rows (a list row becoming a taller search result): never
        // stretch the text, hand over with a fade instead of a scale.
        entry.node.animate(
          [{ opacity: 0 }, { opacity: 1 }],
          { duration: motionDuration, easing: CONTINUITY_EASE_SETTLE }
        )
        continue
      }
      const previousZ = entry.node.style.zIndex
      entry.node.style.zIndex = '1'
      const animation = entry.node.animate(
        [
          { transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)` },
          { transform: 'translate3d(0, 0, 0)' }
        ],
        { duration: motionDuration, easing: CONTINUITY_EASE_REORDER }
      )
      animation.onfinish = () => { entry.node.style.zIndex = previousZ }
      animation.oncancel = () => { entry.node.style.zIndex = previousZ }
    }

    if (exitDuration > 0) {
      const containerRect = readBoxRect(container)
      let ghostCount = 0
      for (const [key, entry] of previous) {
        if (next.has(key)) continue
        if (ghostCount >= 12) break
        if (
          containerRect && (
            entry.rect.top < containerRect.top - 2 ||
            entry.rect.top + entry.rect.height > containerRect.top + containerRect.height + 2 ||
            entry.rect.left < containerRect.left - 2 ||
            entry.rect.left + entry.rect.width > containerRect.left + containerRect.width + 2
          )
        ) {
          continue
        }
        ghostCount += 1
        // The node is usually already detached by the commit that removed it;
        // its snapshot is cloned from the retained reference, not re-fetched.
        const ghost = entry.node.cloneNode(true) as HTMLElement
        ghost.classList.add(GHOST_CLASS)
        ghost.setAttribute('aria-hidden', 'true')
        ghost.inert = true
        ghost.removeAttribute('id')
        ghost.removeAttribute('role')
        ghost.removeAttribute('aria-selected')
        ghost.removeAttribute(idAttribute)
        ghost.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'))
        Object.assign(ghost.style, {
          position: 'fixed',
          left: `${entry.rect.left}px`,
          top: `${entry.rect.top}px`,
          width: `${entry.rect.width}px`,
          height: `${entry.rect.height}px`,
          margin: '0',
          pointerEvents: 'none',
          zIndex: '2'
        })
        document.body.appendChild(ghost)
        const animation = ghost.animate(
          [{ opacity: 1 }, { opacity: 0 }],
          { duration: exitDuration, easing: 'linear', fill: 'forwards' }
        )
        let removed = false
        const remove = () => {
          if (removed) return
          removed = true
          ghost.remove()
        }
        animation.onfinish = remove
        animation.oncancel = remove
        // A hidden tab pauses animations; never leave a snapshot behind.
        window.setTimeout(remove, exitDuration + 600)
      }
    }
  })
}
