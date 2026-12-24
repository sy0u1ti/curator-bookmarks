import { flushSync } from 'react-dom'
import { prefersReducedMotion } from '../shared/motion'
import {
  isKeyboardMotionInput,
  readBoxRect,
  REDUCED_MOTION_FADE_MS
} from '../ui/motion/continuity'
import {
  computeSectionSwapTiming,
  shouldUseSectionGhostSwap,
  type SectionSwapTiming
} from './options-section-transition-timing.js'

const GHOST_CLASS = 'options-section-ghost'
const SWAP_DURATION_MS = 190
const SWAP_EASE_STANDARD = 'cubic-bezier(0.2, 0.8, 0.2, 1)'

interface ActiveSwap {
  ghost: HTMLElement | null
  animations: Animation[]
  cleanupTimer: number | null
}

let activeSwap: ActiveSwap | null = null

function readPane(): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.getElementById('options-main')
}

function swapDurationMs(): number {
  if (isKeyboardMotionInput()) return 0
  return SWAP_DURATION_MS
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
 * Keeps the outgoing pane visible as an inert snapshot until it fades out in
 * place, so switching sections crossfades smoothly instead of hard-cutting or
 * flying elements across the viewport.
 */
function captureNestedScrollOffsets(pane: HTMLElement): Array<readonly [number, number, number]> {
  const offsets: Array<readonly [number, number, number]> = []
  const descendants = pane.querySelectorAll<HTMLElement>('*')
  for (let index = 0; index < descendants.length; index += 1) {
    const node = descendants[index]
    if (node.scrollTop !== 0 || node.scrollLeft !== 0) {
      offsets.push([index, node.scrollTop, node.scrollLeft])
    }
  }
  return offsets
}

function createPaneGhost(pane: HTMLElement): HTMLElement | null {
  const rect = readBoxRect(pane)
  if (!rect || typeof document === 'undefined') return null
  const scrollTop = pane.scrollTop
  const nestedOffsets = captureNestedScrollOffsets(pane)
  const ghost = document.createElement('div')
  ghost.className = GHOST_CLASS
  ghost.setAttribute('aria-hidden', 'true')
  ghost.inert = true
  ghost.style.left = `${rect.left}px`
  ghost.style.top = `${rect.top}px`
  ghost.style.width = `${rect.width}px`
  ghost.style.height = `${rect.height}px`
  ghost.style.pointerEvents = 'none'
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
  // Mount inside `.options-shell` when present so shell-scoped button, switch,
  // and typography styles stay identical in the fading snapshot.
  const host = pane.closest<HTMLElement>('.options-shell') ?? document.body
  host.appendChild(ghost)
  clone.scrollTop = scrollTop
  if (nestedOffsets.length > 0) {
    const clonedDescendants = clone.querySelectorAll<HTMLElement>('*')
    for (const [index, top, left] of nestedOffsets) {
      const target = clonedDescendants[index]
      if (!target) continue
      if (top !== 0) target.scrollTop = top
      if (left !== 0) target.scrollLeft = left
    }
  }
  return ghost
}

function settleActiveSwap(): void {
  const swap = activeSwap
  activeSwap = null
  if (!swap) return
  if (swap.cleanupTimer !== null) {
    window.clearTimeout(swap.cleanupTimer)
  }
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

function maybeFinishSwap(swap: ActiveSwap): void {
  if (activeSwap !== swap || swap.ghost) return
  if (swap.animations.every((animation) => animation.playState === 'finished' || animation.playState === 'idle')) {
    finishSwap(swap)
  }
}

/**
 * Fades the arriving section in place as one coherent surface (header and body
 * together) with no positional travel.
 */
function animateEnteringSection(timing: SectionSwapTiming, onFinish: () => void): Animation[] {
  if (typeof document === 'undefined') return []
  const pane = readPane()
  if (!pane || typeof pane.animate !== 'function') return []
  const animation = pane.animate(
    [
      { opacity: 0 },
      { opacity: 1 }
    ],
    {
      duration: timing.enterFadeInMs,
      delay: timing.enterDelayMs,
      easing: SWAP_EASE_STANDARD,
      fill: 'backwards'
    }
  )
  animation.onfinish = onFinish
  return [animation]
}

function fadePaneIn(pane: HTMLElement | null): void {
  if (!pane || typeof pane.animate !== 'function') return
  pane.animate(
    [{ opacity: 0.01 }, { opacity: 1 }],
    { duration: REDUCED_MOTION_FADE_MS, easing: 'linear' }
  )
}

/**
 * Swaps the options section with a crisp in-place crossfade: the outgoing pane
 * fades out quickly while the incoming section fades in at its final position
 * with no fly-in travel. Keyboard navigation updates immediately, and reduced
 * motion uses a short linear fade.
 */
export function runOptionsSectionUpdate(update: () => void): void {
  settleActiveSwap()
  const pane = readPane()
  const duration = swapDurationMs()
  const reduced = prefersReducedMotion()
  const keyboard = isKeyboardMotionInput()

  if (!pane || typeof pane.animate !== 'function' || !shouldUseSectionGhostSwap({ reducedMotion: reduced, keyboardInput: keyboard, durationMs: duration })) {
    update()
    if (reduced) fadePaneIn(readPane())
    return
  }

  const timing = computeSectionSwapTiming(duration)
  const ghost = createPaneGhost(pane)
  const html = document.documentElement
  html.dataset.sectionSwap = ''

  const swap: ActiveSwap = { ghost, animations: [], cleanupTimer: null }
  activeSwap = swap

  // Commit synchronously so the outgoing ghost and arriving section share one compositor frame.
  flushSync(update)

  if (ghost) {
    const ghostAnimation = ghost.animate(
      [
        { opacity: 1 },
        { opacity: 0 }
      ],
      {
        duration: timing.ghostFadeOutMs,
        easing: SWAP_EASE_STANDARD,
        fill: 'forwards'
      }
    )
    ghostAnimation.onfinish = () => {
      removeGhost(swap)
      maybeFinishSwap(swap)
    }
    swap.animations.push(ghostAnimation)
  }

  const enterTiming = ghost ? timing : { ...timing, enterDelayMs: 0 }
  swap.animations.push(...animateEnteringSection(enterTiming, () => maybeFinishSwap(swap)))

  if (swap.animations.length === 0) {
    finishSwap(swap)
    return
  }

  swap.cleanupTimer = window.setTimeout(() => finishSwap(swap), timing.totalMs + 80)
}
