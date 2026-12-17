import { useLayoutEffect, useRef, type RefObject } from 'react'
import { prefersReducedMotion } from '../../shared/motion'
import { animateSearchResult, CONTINUITY_EASE_REORDER, CONTINUITY_EASE_SETTLE, isKeyboardMotionInput, readBoxRect, REDUCED_MOTION_FADE_MS } from './continuity'

export interface UseListFlipOptions {
  /** Attribute holding the stable item key (e.g. `data-popup-row-key`). */
  idAttribute: string
  /** Selector for the items to track inside the container. */
  itemSelector: string
  /** Joined keys in display order; a change means the list was mutated. */
  signature: string
  /** Keep reordering local to a single filter or query. */
  scope?: string
  group?: { key: string; revealSelector?: string }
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
  animation?: Animation
  offset?: { left: number; top: number }
  rect: { left: number; top: number; width: number; height: number }
}

const GHOST_CLASS = 'curator-list-exit-ghost'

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
    keyboardDuration = 0,
    exitDuration = 120,
    maxItems = 160
  } = options

  const previousRef = useRef(new Map<string, RowSnapshot>())
  const scrolledRef = useRef<number | null>(null)
  const signatureRef = useRef<string | null>(null)
  const previousGroup = useRef(options.group?.key)
  const previousScope = useRef(options.scope)

  const ghosts = useRef(new Map<string, () => void>())
  const lastWidth = useRef(0)
  const lastHeight = useRef(0)

  useLayoutEffect(() => () => {
    for (const row of previousRef.current.values()) row.animation?.cancel()
    for (const remove of ghosts.current.values()) remove()
  }, [])

  useLayoutEffect(() => {
    const container = containerRef.current
    const previous = previousRef.current
    const scopeChanged = previousScope.current !== options.scope
    previousScope.current = options.scope
    const group = options.group
    const groupChanged = previousGroup.current !== undefined && group !== undefined && previousGroup.current !== group.key
    previousGroup.current = group?.key
    const mutated = signatureRef.current !== null && (signatureRef.current !== signature || groupChanged || scopeChanged)
    signatureRef.current = signature
    if (!container || disabled) {
      for (const row of previous.values()) row.animation?.cancel()
      previous.clear()
      for (const remove of ghosts.current.values()) remove()
      return
    }
    const scrollTop = container.scrollTop
    const scrolledAway = scrolledRef.current !== null && Math.abs(scrollTop - scrolledRef.current) > 0.5
    scrolledRef.current = scrollTop
    const width = container.clientWidth
    const resized = width !== lastWidth.current
    lastWidth.current = width
    if (!mutated && !scrolledAway && !resized && previous.size) return

    for (const row of previous.values()) {
      if (!row.animation) continue
      const progress = row.animation.effect?.getComputedTiming().progress ?? 1
      if (row.offset) {
        row.rect.left += row.offset.left * (1 - progress)
        row.rect.top += row.offset.top * (1 - progress)
      }
      row.animation.cancel()
    }
    const bounds = container.getBoundingClientRect()
    const layoutWidth = container.offsetWidth
    const scale = layoutWidth && bounds.width && Math.abs(bounds.width - layoutWidth) > 0.5
      ? bounds.width / layoutWidth : 1
    const previousHeight = lastHeight.current
    lastHeight.current = bounds.height / scale
    const nodes = container.querySelectorAll<HTMLElement>(itemSelector)
    const next = new Map<string, RowSnapshot>()
    for (const node of nodes) {
      if (next.size >= maxItems) break
      const key = node.getAttribute(idAttribute)
      const rect = key ? readBoxRect(node) : null
      if (!key || !rect) continue
      rect.left = (rect.left - bounds.left) / scale
      rect.top = (rect.top - bounds.top) / scale
      rect.width /= scale
      rect.height /= scale
      next.set(key, { node, rect })
    }
    previousRef.current = next
    for (const [key, remove] of ghosts.current) {
      if (next.has(key) || scrolledAway || resized || groupChanged || scopeChanged) remove()
    }
    if (scopeChanged) {
      for (const [key, row] of next) {
        if (previous.has(key) || row.rect.top >= lastHeight.current || row.rect.top + row.rect.height <= 0) continue
        row.animation = animateSearchResult(row.node)
      }
      return
    }
    if (!mutated || !previous.size || resized || (scrolledAway && !groupChanged)) return
    const revealSelector = groupChanged ? group.revealSelector : undefined
    if (groupChanged && !revealSelector) return
    if (revealSelector && !prefersReducedMotion() && !isKeyboardMotionInput()) {
      let index = 0
      for (const row of next.values()) {
        if (row.rect.top >= bounds.height / scale || index >= 12) break
        if (row.rect.top + row.rect.height <= 0) continue
        const content = row.node.querySelector(revealSelector)
        if (!content) continue
        row.animation = content.animate([
          { opacity: .1, transform: 'translate3d(-14px, 5px, 0)' },
          { opacity: 1, transform: 'translate3d(1px, 0, 0)', offset: .76 },
          { opacity: 1, transform: 'none' }
        ], { duration: 285, delay: Math.min(index++, 7) * 22, fill: 'backwards', easing: 'ease-out' })
      }
      return
    }
    const motionDuration = isKeyboardMotionInput() ? keyboardDuration : duration
    if (motionDuration <= 0) return
    const reduced = prefersReducedMotion()
    const enterDelay = reduced ? 0 : Math.round(motionDuration * 0.45)
    const enterDuration = reduced ? REDUCED_MOTION_FADE_MS : motionDuration - enterDelay
    for (const [key, entry] of next) {
      const before = previous.get(key)
      if (!before) {
        // Arrived with this change: fade in once the move is mostly done.
        entry.animation = entry.node.animate(
          [{ opacity: 0 }, { opacity: 1 }],
          { duration: enterDuration, delay: enterDelay, easing: reduced ? 'linear' : CONTINUITY_EASE_SETTLE, fill: 'backwards' }
        )
        continue
      }
      if (reduced) continue
      const dx = before.rect.left - entry.rect.left
      const dy = before.rect.top - entry.rect.top
      const sizeChanged =
        Math.abs(before.rect.width - entry.rect.width) > 8 ||
        Math.abs(before.rect.height - entry.rect.height) > 8
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue
      if (sizeChanged) {
        // Different rows (a list row becoming a taller search result): never
        // stretch the text, hand over with a fade instead of a scale.
        entry.animation = entry.node.animate(
          [{ opacity: 0 }, { opacity: 1 }],
          { duration: motionDuration, easing: CONTINUITY_EASE_SETTLE }
        )
        continue
      }
      entry.offset = { left: dx, top: dy }
      entry.animation = entry.node.animate(
        [
          { transform: 'translate3d(' + dx + 'px, ' + dy + 'px, 0)', zIndex: 2 },
          { transform: 'translate3d(0, 0, 0)', zIndex: 2 }
        ],
        { duration: motionDuration, easing: CONTINUITY_EASE_REORDER }
      )
    }

    const fadeDuration = reduced ? 0 : Math.min(exitDuration, Math.round(motionDuration * 0.3))
    if (fadeDuration > 0 && scale === 1) {
      for (const [key, entry] of previous) {
        if (next.has(key) || entry.node.isConnected) continue
        if (ghosts.current.size >= 12) break
        if (
          entry.rect.top < -2 || entry.rect.top + entry.rect.height > previousHeight + 2 ||
          entry.rect.left < -2 || entry.rect.left + entry.rect.width > bounds.width + 2
        ) {
          continue
        }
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
          left: `${bounds.left + entry.rect.left}px`,
          top: `${bounds.top + entry.rect.top}px`,
          width: `${entry.rect.width}px`,
          height: `${entry.rect.height}px`,
          margin: '0',
          pointerEvents: 'none',
          zIndex: '2'
        })
        document.body.appendChild(ghost)
        const animation = ghost.animate(
          [{ opacity: 1 }, { opacity: 0 }],
          { duration: fadeDuration, easing: 'linear', fill: 'forwards' }
        )
        let timer = 0
        let removed = false
        const remove = () => {
          if (removed) return
          removed = true
          window.clearTimeout(timer)
          ghosts.current.delete(key)
          ghost.remove()
        }
        animation.onfinish = remove
        animation.oncancel = remove
        // A hidden tab pauses animations; never leave a snapshot behind.
        ghosts.current.set(key, remove)
        timer = window.setTimeout(remove, fadeDuration + 600)
      }
    }
  })
}
