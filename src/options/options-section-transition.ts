import { flushSync } from 'react-dom'
import { prefersReducedMotion } from '../shared/motion'
import {
  CONTINUITY_EASE_SETTLE,
  isKeyboardMotionInput,
  readBoxRect,
  REDUCED_MOTION_FADE_MS,
  type BoxRect
} from '../ui/motion/continuity'

const SOURCE_MAX_AGE_MS = 1200
const GHOST_CLASS = 'options-section-ghost'

interface PendingSectionSource {
  label: HTMLElement
  rect: BoxRect
  timestamp: number
}

interface ActiveSwap {
  ghost: HTMLElement | null
  animations: Animation[]
}

let pendingSource: PendingSectionSource | null = null
let activeSwap: ActiveSwap | null = null

/**
 * Remembers the navigation label that started the section change so the panel
 * heading can grow out of it instead of appearing from nowhere.
 */
export function captureOptionsSectionSource(element: Element | null | undefined): void {
  const rect = readBoxRect(element)
  if (!element || !rect || !(element instanceof HTMLElement)) {
    pendingSource = null
    return
  }
  pendingSource = { label: element, rect, timestamp: Date.now() }
}

export function consumeOptionsSectionSource(): BoxRect | null {
  const current = pendingSource
  pendingSource = null
  if (!current || Date.now() - current.timestamp > SOURCE_MAX_AGE_MS) return null
  return current.rect
}

function readPane(): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.getElementById('options-main')
}

function swapDurationMs(): number {
  if (isKeyboardMotionInput()) return 160
  return typeof window !== 'undefined' && window.innerWidth <= 920 ? 380 : 280
}

function opaqueSurfaceColor(pane: HTMLElement): string {
  let node: HTMLElement | null = pane
  while (node) {
    const color = getComputedStyle(node).backgroundColor
    const alpha = color.startsWith('rgba') ? Number.parseFloat(color.slice(color.lastIndexOf(',') + 1)) : 1
    if (color !== 'transparent' && Number.isFinite(alpha) && alpha > 0.95) return color
    node = node.parentElement
  }
  return ''
}

/**
 * Keeps the outgoing pane visible as an inert snapshot until it fades out, so
 * the old section leaves during the first third of the move instead of being
 * cut away the instant the new section mounts. Only the visible box is cloned
 * and it is never interactive, announced, or focusable.
 */
function createPaneGhost(pane: HTMLElement): HTMLElement | null {
  const rect = readBoxRect(pane)
  if (!rect || typeof document === 'undefined') return null
  const scrollTop = pane.scrollTop
  const ghost = document.createElement('div')
  ghost.className = GHOST_CLASS
  ghost.setAttribute('aria-hidden', 'true')
  ghost.inert = true
  ghost.style.left = `${rect.left}px`
  ghost.style.top = `${rect.top}px`
  ghost.style.width = `${rect.width}px`
  ghost.style.height = `${rect.height}px`
  const background = opaqueSurfaceColor(pane)
  if (background) ghost.style.backgroundColor = background

  const clone = pane.cloneNode(true) as HTMLElement
  clone.removeAttribute('id')
  clone.removeAttribute('tabindex')
  clone.removeAttribute('aria-live')
  clone.style.position = 'absolute'
  clone.style.inset = '0'
  clone.style.insetInlineStart = '0'
  clone.style.width = '100%'
  clone.style.height = '100%'
  clone.style.margin = '0'
  clone.style.pointerEvents = 'none'
  clone.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'))
  clone.querySelectorAll('input, textarea, select, button, a, [tabindex]').forEach((node) => {
    node.setAttribute('tabindex', '-1')
  })
  ghost.appendChild(clone)
  document.body.appendChild(ghost)
  clone.scrollTop = scrollTop
  return ghost
}

function settleActiveSwap(): void {
  const swap = activeSwap
  activeSwap = null
  if (!swap) return
  for (const animation of swap.animations) {
    animation.onfinish = null
    animation.cancel()
  }
  swap.ghost?.remove()
  if (typeof document !== 'undefined') {
    delete document.documentElement.dataset.sectionSwap
  }
}

function finishSwap(swap: ActiveSwap): void {
  if (activeSwap !== swap) return
  settleActiveSwap()
}

function removeGhost(swap: ActiveSwap): void {
  swap.ghost?.remove()
  swap.ghost = null
}

/**
 * Panels differ in how they are built, so the arriving content is collected
 * from the panel's own section rather than from one shared class list.
 */
function animateEnteringSection(duration: number): Animation[] {
  if (typeof document === 'undefined') return []
  const pane = readPane()
  const header = pane?.querySelector<HTMLElement>('header')
  const section = header?.parentElement
  if (!section) return []
  const animations: Animation[] = []
  for (const child of Array.from(section.children)) {
    if (child === header || !(child instanceof HTMLElement) || typeof child.animate !== 'function') continue
    animations.push(child.animate(
      [
        { opacity: 0, transform: 'translate3d(0, 8px, 0)' },
        { opacity: 1, transform: 'translate3d(0, 0, 0)' }
      ],
      {
        duration: Math.round(duration * 0.62),
        delay: Math.round(duration * 0.45),
        easing: CONTINUITY_EASE_SETTLE,
        fill: 'backwards'
      }
    ))
  }
  return animations
}

function fadePaneIn(pane: HTMLElement | null): void {
  if (!pane || typeof pane.animate !== 'function') return
  pane.animate(
    [{ opacity: 0.01 }, { opacity: 1 }],
    { duration: REDUCED_MOTION_FADE_MS, easing: 'linear' }
  )
}

/**
 * Swaps the options section as one continuous move: the outgoing pane leaves
 * during the first third, the incoming content fades in past halfway, and the
 * pressed sidebar label becomes the panel heading (handled by the header).
 * Reduced motion keeps the state change with a short fade and no travel.
 */
export function runOptionsSectionUpdate(update: () => void): void {
  settleActiveSwap()
  const pane = readPane()
  const duration = swapDurationMs()
  const reduced = prefersReducedMotion()

  if (!pane || reduced || typeof pane.animate !== 'function' || duration <= 0) {
    update()
    if (reduced) fadePaneIn(readPane())
    return
  }

  const ghost = createPaneGhost(pane)
  const html = document.documentElement
  html.dataset.sectionSwap = ''

  const swap: ActiveSwap = { ghost, animations: [] }
  activeSwap = swap

  if (ghost) {
    // The outgoing pane leaves inside the first third of the move.
    const ghostAnimation = ghost.animate(
      [
        { opacity: 1 },
        { opacity: 0 }
      ],
      { duration: Math.max(1, Math.round(duration * 0.3)), easing: 'linear', fill: 'forwards' }
    )
    ghostAnimation.onfinish = () => removeGhost(swap)
    swap.animations.push(ghostAnimation)
  }

  // Committing synchronously keeps the arriving pane's own motion starting on
  // the same frame as the outgoing snapshot instead of one frame later.
  flushSync(update)
  swap.animations.push(...animateEnteringSection(duration))

  // The heading only consumes a source from its own mount; anything left over
  // from a section without a heading must not steer a later panel.
  window.requestAnimationFrame(() => {
    pendingSource = null
    if (!ghost) finishSwap(swap)
  })

  if (ghost) {
    window.setTimeout(() => finishSwap(swap), duration + 80)
  }
}
