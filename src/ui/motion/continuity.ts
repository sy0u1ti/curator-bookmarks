import { prefersReducedMotion } from '../../shared/motion'

export const CONTINUITY_EASE_SETTLE = 'cubic-bezier(0.32, 0.72, 0, 1)'
export const CONTINUITY_EASE_REORDER = 'ease-in-out'
export const REDUCED_MOTION_FADE_MS = 150

export interface BoxRect {
  left: number
  top: number
  width: number
  height: number
}

export interface TriggerOriginMetrics {
  originX: number
  originY: number
  enterX: number
  enterY: number
  clipTop: number
  clipRight: number
  clipBottom: number
  clipLeft: number
}

export function isKeyboardMotionInput(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset.motionInput === 'keyboard'
}

export function readBoxRect(element: Element | null | undefined): BoxRect | null {
  if (!element || !element.isConnected) return null
  const rect = element.getBoundingClientRect()
  if (rect.width <= 0 && rect.height <= 0) return null
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height
  }
}

export function computeTriggerOriginMetrics(
  triggerRect: BoxRect | null,
  containerRect: BoxRect | null
): TriggerOriginMetrics {
  if (!triggerRect || !containerRect || containerRect.width <= 0 || containerRect.height <= 0) {
    return {
      originX: 50,
      originY: 0,
      enterX: 0,
      enterY: -10,
      clipTop: 0,
      clipRight: 18,
      clipBottom: 72,
      clipLeft: 18
    }
  }

  const triggerCenterX = triggerRect.left + triggerRect.width / 2
  const triggerCenterY = triggerRect.top + triggerRect.height / 2
  const relX = ((triggerCenterX - containerRect.left) / containerRect.width) * 100
  const relY = ((triggerCenterY - containerRect.top) / containerRect.height) * 100
  const originX = Math.round(Math.min(96, Math.max(4, relX)))
  const originY = Math.round(Math.min(100, Math.max(0, relY)))

  const normX = (originX - 50) / 50
  const enterX = Math.round(normX * 14)
  const enterY = triggerCenterY <= containerRect.top + containerRect.height * 0.5 ? -10 : 10

  const clipLeft = Math.round(Math.max(0, Math.min(70, ((triggerRect.left - containerRect.left) / containerRect.width) * 100)))
  const clipRight = Math.round(Math.max(0, Math.min(70, ((containerRect.left + containerRect.width - (triggerRect.left + triggerRect.width)) / containerRect.width) * 100)))
  const clipTop = triggerCenterY <= containerRect.top + 24 ? 0 : Math.round(Math.max(0, Math.min(72, relY * 0.4)))
  const clipBottom = triggerCenterY <= containerRect.top + containerRect.height * 0.5 ? 64 : 0

  return {
    originX,
    originY,
    enterX,
    enterY,
    clipTop,
    clipRight,
    clipBottom,
    clipLeft
  }
}

export function waitForElementAnimations(
  element: Element | null,
  onDone: () => void
): () => void {
  let canceled = false
  let frame = 0
  let safetyTimer = 0

  const finish = () => {
    if (canceled) return
    canceled = true
    if (frame) window.cancelAnimationFrame(frame)
    if (safetyTimer) window.clearTimeout(safetyTimer)
    onDone()
  }

  const inspect = () => {
    if (canceled) return
    if (!element || !element.isConnected) {
      finish()
      return
    }
    const animations = typeof element.getAnimations === 'function'
      ? element.getAnimations().filter((anim) =>
          anim.effect?.getTiming().iterations !== Infinity && anim.playState !== 'finished'
        )
      : []
    if (!animations.length) {
      finish()
      return
    }
    Promise.all(animations.map((anim) => anim.finished)).then(finish, () => {
      if (!canceled) {
        frame = window.requestAnimationFrame(inspect)
      }
    })
  }

  // Allow style commit on the next frame before inspecting running transitions.
  frame = window.requestAnimationFrame(() => {
    inspect()
  })
  // Guard against occluded-tab rAF throttling leaving an exiting node stuck.
  safetyTimer = window.setTimeout(finish, 750)

  return () => {
    canceled = true
    if (frame) window.cancelAnimationFrame(frame)
    if (safetyTimer) window.clearTimeout(safetyTimer)
  }
}

export interface FlipAnimationOptions {
  duration: number
  keyboardDuration?: number
  easing?: string
  scaleMode?: 'both' | 'x' | 'none'
  opacityFrom?: number
  borderRadiusFrom?: string
  borderRadiusTo?: string
  onFinish?: () => void
}

export function animateElementFlip(
  element: HTMLElement | null,
  fromRect: BoxRect | null,
  options: FlipAnimationOptions
): Animation | null {
  if (!element || !element.isConnected || typeof element.animate !== 'function') {
    options.onFinish?.()
    return null
  }

  const reduced = prefersReducedMotion()
  const keyboard = isKeyboardMotionInput()

  if (reduced) {
    const anim = element.animate(
      [{ opacity: 0.01 }, { opacity: 1 }],
      { duration: REDUCED_MOTION_FADE_MS, easing: 'linear' }
    )
    if (options.onFinish) {
      anim.onfinish = options.onFinish
      anim.oncancel = options.onFinish
    }
    return anim
  }

  if (!fromRect) {
    options.onFinish?.()
    return null
  }

  const toRect = readBoxRect(element)
  if (!toRect || toRect.width <= 0 || toRect.height <= 0) {
    options.onFinish?.()
    return null
  }

  const scaleMode = options.scaleMode ?? 'both'
  const scaleX = scaleMode === 'none' ? 1 : Math.max(0.15, Math.min(4, fromRect.width / toRect.width))
  const scaleY = scaleMode === 'both' ? Math.max(0.15, Math.min(4, fromRect.height / toRect.height)) : 1

  const fromCenterX = fromRect.left + fromRect.width / 2
  const fromCenterY = fromRect.top + fromRect.height / 2
  const toCenterX = toRect.left + toRect.width / 2
  const toCenterY = toRect.top + toRect.height / 2
  const dx = fromCenterX - toCenterX
  const dy = fromCenterY - toCenterY

  if (
    Math.abs(dx) < 0.5 &&
    Math.abs(dy) < 0.5 &&
    Math.abs(scaleX - 1) < 0.01 &&
    Math.abs(scaleY - 1) < 0.01
  ) {
    options.onFinish?.()
    return null
  }

  const duration = keyboard
    ? (options.keyboardDuration ?? Math.round(options.duration * 0.55))
    : options.duration
  if (duration <= 0) {
    options.onFinish?.()
    return null
  }

  const fromFrame: Keyframe = {
    transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${scaleX.toFixed(4)}, ${scaleY.toFixed(4)})`
  }
  const toFrame: Keyframe = {
    transform: 'translate3d(0, 0, 0) scale(1, 1)'
  }

  if (typeof options.opacityFrom === 'number') {
    fromFrame.opacity = options.opacityFrom
    toFrame.opacity = 1
  }
  if (options.borderRadiusFrom && options.borderRadiusTo) {
    fromFrame.borderRadius = options.borderRadiusFrom
    toFrame.borderRadius = options.borderRadiusTo
  }

  const anim = element.animate([fromFrame, toFrame], {
    duration,
    easing: options.easing ?? CONTINUITY_EASE_SETTLE,
    composite: 'replace'
  })
  if (options.onFinish) {
    anim.onfinish = options.onFinish
    anim.oncancel = options.onFinish
  }
  return anim
}

export interface GridFlipOptions {
  duration?: number
  keyboardDuration?: number
  easing?: string
  rowThresholdPx?: number
  crossRowWrapOffsetPx?: number
}

/**
 * FLIP layout transition for grid items. Same-row moves glide linearly;
 * cross-row wraps exit from the previous row edge and enter from the new row
 * edge so items never cut diagonally across the grid.
 */
export function animateGridReorderFlip(
  elements: ReadonlyMap<string, HTMLElement>,
  previousRects: ReadonlyMap<string, BoxRect>,
  options: GridFlipOptions = {}
): void {
  if (prefersReducedMotion()) return
  const keyboard = isKeyboardMotionInput()
  const duration = keyboard
    ? (options.keyboardDuration ?? 150)
    : (options.duration ?? 240)
  if (duration <= 0) return

  const easing = options.easing ?? CONTINUITY_EASE_REORDER
  const rowThreshold = options.rowThresholdPx ?? 20
  const wrapOffset = options.crossRowWrapOffsetPx ?? 28

  for (const [key, element] of elements) {
    if (!element.isConnected || typeof element.animate !== 'function') continue
    const prev = previousRects.get(key)
    if (!prev) continue
    const next = readBoxRect(element)
    if (!next) continue

    const dx = prev.left - next.left
    const dy = prev.top - next.top
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue

    const crossedRow = Math.abs(dy) >= rowThreshold && Math.abs(dx) >= prev.width * 0.75
    if (crossedRow) {
      // Moved to next row (dy < 0) => enter from left edge of new row.
      // Moved to previous row (dy > 0) => enter from right edge of new row.
      const enterFromX = dy < 0 ? -wrapOffset : wrapOffset
      element.animate(
        [
          {
            transform: `translate3d(${enterFromX}px, 0, 0) scale(0.96)`,
            opacity: 0.25
          },
          {
            transform: 'translate3d(0, 0, 0) scale(1)',
            opacity: 1
          }
        ],
        { duration, easing }
      )
      continue
    }

    element.animate(
      [
        { transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)` },
        { transform: 'translate3d(0, 0, 0)' }
      ],
      { duration, easing }
    )
  }
}

export function supportsDocumentViewTransition(): boolean {
  return typeof document !== 'undefined' && typeof document.startViewTransition === 'function'
}
