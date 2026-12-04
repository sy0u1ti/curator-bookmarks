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

export interface ContainerMorphSnapshot {
  rect: BoxRect
  radius: number
}

export interface ContainerMorphHandle {
  getCurrentSnapshot: () => ContainerMorphSnapshot | null
  restoreSource: () => void
  cancel: () => void
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

function createMorphIconOverlay(
  sourceElement: HTMLElement | null,
  fromRect: BoxRect,
  toRect: BoxRect
): HTMLElement | null {
  if (!sourceElement || !sourceElement.isConnected) return null
  const anchorRect = fromRect.width <= toRect.width ? fromRect : toRect
  if (anchorRect.width > 52 || anchorRect.height > 52) return null
  if ((sourceElement.textContent || '').trim().length > 0) return null
  const svg = sourceElement.querySelector('svg')
  if (!svg) return null

  const wrapper = document.createElement('div')
  wrapper.className = 'popup-modal-morph-icon'
  wrapper.setAttribute('aria-hidden', 'true')
  const svgRect = readBoxRect(svg)
  const iconWidth = svgRect?.width || 16
  const iconHeight = svgRect?.height || 16
  wrapper.style.width = `${iconWidth}px`
  wrapper.style.height = `${iconHeight}px`
  wrapper.style.color = getComputedStyle(sourceElement).color

  const clone = svg.cloneNode(true) as SVGElement
  clone.removeAttribute('id')
  clone.setAttribute('aria-hidden', 'true')
  clone.style.width = '100%'
  clone.style.height = '100%'
  wrapper.appendChild(clone)
  return wrapper
}

function sampleCubicBezier(p1: number, p2: number, t: number): number {
  const u = 1 - t
  return 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t
}

function sampleCubicBezierDerivative(p1: number, p2: number, t: number): number {
  const u = 1 - t
  return 3 * u * u * p1 + 6 * u * t * (p2 - p1) + 3 * t * t * (1 - p2)
}

/**
 * Evaluates CSS `cubic-bezier(x1, y1, x2, y2)` at linear time fraction `x`.
 * Used to pre-sample mathematically locked keyframes for inverse-compensated
 * corner radii and clip paths so shell and content never drift apart.
 */
export function evaluateCubicBezier(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x: number
): number {
  if (x <= 0) return 0
  if (x >= 1) return 1

  let t = x
  for (let i = 0; i < 6; i += 1) {
    const err = sampleCubicBezier(x1, x2, t) - x
    if (Math.abs(err) < 1e-5) break
    const slope = sampleCubicBezierDerivative(x1, x2, t)
    if (Math.abs(slope) < 1e-6) break
    t = Math.min(1, Math.max(0, t - err / slope))
  }

  let lo = 0
  let hi = 1
  if (Math.abs(sampleCubicBezier(x1, x2, t) - x) > 1e-4) {
    t = x
    for (let i = 0; i < 10; i += 1) {
      const value = sampleCubicBezier(x1, x2, t)
      if (Math.abs(value - x) < 1e-5) break
      if (value < x) lo = t
      else hi = t
      t = (lo + hi) / 2
    }
  }

  return sampleCubicBezier(y1, y2, t)
}

export function parseBorderRadiusPx(value: string | null | undefined, fallback = 12): number {
  if (!value) return fallback
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

export interface ContainerMorphOptions {
  card: HTMLElement
  mountContainer: HTMLElement
  from: ContainerMorphSnapshot
  to: ContainerMorphSnapshot
  direction: 'open' | 'close'
  duration: number
  sourceElement?: HTMLElement | null
  onFinish?: () => void
}

/**
 * Apple-style opaque container morph:
 * - An opaque shell cloned from the card's live surface morphs cleanly from the
 *   exact anchor bounds to the resting card bounds with inverse-scale circular
 *   corner compensation (zero oval corners, zero background bleed-through).
 * - The real card rides on top with gentle uniform scale + synchronized clip-path
 *   and reveals its inner content only after 45% displacement (fades out within
 *   the first 32% on close), so text never squashes or distorts.
 */
export function animateContainerMorph({
  card,
  mountContainer,
  from,
  to,
  direction,
  duration,
  sourceElement = null,
  onFinish
}: ContainerMorphOptions): ContainerMorphHandle {
  const cardRect = readBoxRect(card)
  const containerRect = readBoxRect(mountContainer)
  if (
    !card.isConnected ||
    !mountContainer.isConnected ||
    !cardRect ||
    !containerRect ||
    cardRect.width <= 0 ||
    cardRect.height <= 0 ||
    typeof card.animate !== 'function' ||
    duration <= 0
  ) {
    onFinish?.()
    return {
      getCurrentSnapshot: () => null,
      restoreSource: () => {},
      cancel: () => {}
    }
  }

  // Read live surface styles before marking the card as morph-animating so
  // the shell carries the exact opaque surface & 1px border with zero doubling.
  const cardStyle = getComputedStyle(card)
  const shell = document.createElement('div')
  shell.className = 'popup-modal-morph-shell'
  shell.setAttribute('aria-hidden', 'true')
  shell.style.left = `${(cardRect.left - containerRect.left).toFixed(2)}px`
  shell.style.top = `${(cardRect.top - containerRect.top).toFixed(2)}px`
  shell.style.width = `${cardRect.width.toFixed(2)}px`
  shell.style.height = `${cardRect.height.toFixed(2)}px`
  shell.style.backgroundColor = cardStyle.backgroundColor
  shell.style.borderColor = cardStyle.borderColor
  shell.style.borderStyle = cardStyle.borderTopStyle || 'solid'
  shell.style.borderWidth = cardStyle.borderTopWidth || '1px'
  shell.style.boxShadow = cardStyle.boxShadow
  mountContainer.appendChild(shell)

  const iconOverlay = createMorphIconOverlay(sourceElement, from.rect, to.rect)
  if (iconOverlay) {
    const iconW = Number.parseFloat(iconOverlay.style.width) || 16
    const iconH = Number.parseFloat(iconOverlay.style.height) || 16
    iconOverlay.style.left = `${(cardRect.left - containerRect.left + (cardRect.width - iconW) / 2).toFixed(2)}px`
    iconOverlay.style.top = `${(cardRect.top - containerRect.top + (cardRect.height - iconH) / 2).toFixed(2)}px`
    mountContainer.appendChild(iconOverlay)
  }

  const previousCardZIndex = card.style.zIndex
  card.setAttribute('data-morph-animating', 'true')
  card.style.zIndex = '2'

  const cardCenterX = cardRect.left + cardRect.width / 2
  const cardCenterY = cardRect.top + cardRect.height / 2
  const fromCenterX = from.rect.left + from.rect.width / 2
  const fromCenterY = from.rect.top + from.rect.height / 2
  const toCenterX = to.rect.left + to.rect.width / 2
  const toCenterY = to.rect.top + to.rect.height / 2

  const steps = 32
  const shellFrames: Keyframe[] = []
  const cardFrames: Keyframe[] = []
  const iconFrames: Keyframe[] = []

  for (let i = 0; i <= steps; i += 1) {
    const u = i / steps
    const e = evaluateCubicBezier(0.32, 0.72, 0, 1, u)
    const width = Math.max(8, from.rect.width + (to.rect.width - from.rect.width) * e)
    const height = Math.max(8, from.rect.height + (to.rect.height - from.rect.height) * e)
    const cx = fromCenterX + (toCenterX - fromCenterX) * e
    const cy = fromCenterY + (toCenterY - fromCenterY) * e
    const radius = Math.min(
      Math.min(width, height) / 2,
      Math.max(0, from.radius + (to.radius - from.radius) * e)
    )

    const sx = Math.max(0.02, width / cardRect.width)
    const sy = Math.max(0.02, height / cardRect.height)
    const tx = cx - cardCenterX
    const ty = cy - cardCenterY
    const compRx = radius / sx
    const compRy = radius / sy

    // Keep the morphing surface strictly opaque while expanded so underlying
    // text never bleeds through; on close fade gently only in the final 15%
    // once collapsed back into the trigger anchor.
    const shellOpacity = direction === 'open'
      ? 1
      : (u > 0.85 ? Math.max(0, 1 - (u - 0.85) / 0.15) : 1)

    shellFrames.push({
      offset: u,
      transform: `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`,
      borderRadius: `${compRx.toFixed(2)}px / ${compRy.toFixed(2)}px`,
      opacity: Number(shellOpacity.toFixed(4))
    })

    // Match the morphing shell's tightest axis uniformly so text never
    // stretches like rubber and the card's 16px inner padding stays completely
    // intact instead of getting clipped off at the edges.
    const fitScale = Math.min(1, width / cardRect.width, height / cardRect.height)
    const uniformScale = Math.max(0.72, fitScale)
    const innerWidth = Math.max(2, width - 2)
    const innerHeight = Math.max(2, height - 2)
    const insetX = Math.max(0, (cardRect.width - innerWidth / uniformScale) / 2)
    const insetY = Math.max(0, (cardRect.height - innerHeight / uniformScale) / 2)
    const localRadius = Math.max(0, (radius - 1) / uniformScale)

    let contentOpacity: number
    if (direction === 'open') {
      // Reveal destination content smoothly once displacement passes 66%
      // (where the shell is already >=70% full size), so text enters cleanly
      // with full concentric inner padding and zero edge chopping.
      contentOpacity = smoothstep(0.66, 0.97, e)
    } else {
      // Fade destination content cleanly within the first 28% before the
      // shell shrinks down toward the anchor.
      contentOpacity = 1 - smoothstep(0, 0.28, u)
    }

    cardFrames.push({
      offset: u,
      transform: `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${uniformScale.toFixed(4)})`,
      clipPath: `inset(${insetY.toFixed(2)}px ${insetX.toFixed(2)}px ${insetY.toFixed(2)}px ${insetX.toFixed(2)}px round ${localRadius.toFixed(2)}px)`,
      opacity: Number(contentOpacity.toFixed(4))
    })

    if (iconOverlay) {
      let iconOpacity: number
      let iconScale: number
      if (direction === 'open') {
        // Source-only icon fades out within the first 28% as the container lifts off.
        iconOpacity = 1 - smoothstep(0, 0.28, u)
        iconScale = 1 - 0.14 * smoothstep(0, 0.28, u)
      } else {
        // Re-materialize the trigger icon cleanly during the final 28% as it lands.
        const settleT = smoothstep(0.72, 1, u)
        iconOpacity = settleT
        iconScale = 0.86 + 0.14 * settleT
      }
      iconFrames.push({
        offset: u,
        transform: `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${iconScale.toFixed(4)})`,
        opacity: Number(iconOpacity.toFixed(4))
      })
    }
  }

  const timing: KeyframeAnimationOptions = {
    duration,
    easing: 'linear',
    fill: direction === 'close' ? 'forwards' : 'none',
    composite: 'replace'
  }

  const shellAnim = shell.animate(shellFrames, timing)
  const cardAnim = card.animate(cardFrames, timing)
  const iconAnim = iconOverlay ? iconOverlay.animate(iconFrames, timing) : null

  let sourceAnim: Animation | null = null
  if (sourceElement && sourceElement.isConnected && typeof sourceElement.animate === 'function') {
    if (direction === 'open') {
      // Hide real trigger immediately when we carry its cloned icon; otherwise
      // softly hide during the first 22% so it hands off without flicker.
      sourceAnim = sourceElement.animate(
        iconOverlay ? [{ opacity: 0 }, { opacity: 0 }] : [{ opacity: 1 }, { opacity: 0 }],
        { duration: iconOverlay ? 1 : Math.max(50, Math.round(duration * 0.22)), easing: 'ease-out', fill: 'forwards' }
      )
    } else {
      sourceAnim = sourceElement.animate(
        [
          { offset: 0, opacity: 0 },
          { offset: 0.84, opacity: 0 },
          { offset: 1, opacity: 1 }
        ],
        { duration, easing: 'linear' }
      )
    }
  }

  let sourceRestored = false
  const restoreSource = () => {
    if (sourceRestored) return
    sourceRestored = true
    sourceAnim?.cancel()
    sourceAnim = null
  }

  let finished = false
  const cleanup = (shouldRestoreSource: boolean, hideCardAfterClose = false) => {
    if (finished) return
    finished = true
    shellAnim.onfinish = null
    shellAnim.oncancel = null
    cardAnim.onfinish = null
    cardAnim.oncancel = null
    if (hideCardAfterClose && card.isConnected) {
      card.style.visibility = 'hidden'
    }
    shellAnim.cancel()
    cardAnim.cancel()
    iconAnim?.cancel()
    if (shouldRestoreSource) {
      restoreSource()
    }
    shell.remove()
    iconOverlay?.remove()
    if (card.isConnected) {
      card.removeAttribute('data-morph-animating')
      card.style.zIndex = previousCardZIndex
    }
  }

  const handleComplete = () => {
    // Keep source hidden while the modal remains open; on close restore source
    // and keep the card hidden until Base UI applies [hidden] so the final frame
    // can never flash back to full size.
    const isClose = direction === 'close'
    cleanup(isClose, isClose)
    onFinish?.()
  }

  cardAnim.onfinish = handleComplete

  const getCurrentSnapshot = (): ContainerMorphSnapshot | null => {
    if (!shell.isConnected) return null
    const liveRect = readBoxRect(shell)
    if (!liveRect) return null
    const currentTime = typeof shellAnim.currentTime === 'number' ? shellAnim.currentTime : 0
    const u = Math.min(1, Math.max(0, currentTime / Math.max(1, duration)))
    const e = evaluateCubicBezier(0.32, 0.72, 0, 1, u)
    const liveRadius = Math.min(
      Math.min(liveRect.width, liveRect.height) / 2,
      Math.max(0, from.radius + (to.radius - from.radius) * e)
    )
    return { rect: liveRect, radius: liveRadius }
  }

  return {
    getCurrentSnapshot,
    restoreSource,
    cancel: () => cleanup(true)
  }
}

export interface VerticalCardResizeMetrics {
  cardRect: BoxRect
  upperTop: number
  lowerTop: number
}

export interface VerticalCardResizeHandle {
  getCurrentMetrics: () => VerticalCardResizeMetrics | null
  cancel: () => void
}

export interface VerticalCardResizeOptions {
  modal: HTMLElement
  surface: HTMLElement
  upper: HTMLElement
  lower: HTMLElement
  content: HTMLElement | null
  fromCardRect: BoxRect
  toCardRect: BoxRect
  fromUpperTop: number
  toUpperTop: number
  fromLowerTop: number
  toLowerTop: number
  direction: 'expand' | 'collapse'
  duration: number
  onFinish?: () => void
}

/**
 * Zero-reflow FLIP vertical resize for dialogs with inline expandable pickers.
 * Animates only compositor transform, opacity, clip-path and inverse-compensated
 * border-radius so the outer border stretches smoothly with circular corners
 * while upper/lower blocks glide apart and inner content reveals inside the gap.
 */
export function animateVerticalCardResize({
  modal,
  surface,
  upper,
  lower,
  content,
  fromCardRect,
  toCardRect,
  fromUpperTop,
  toUpperTop,
  fromLowerTop,
  toLowerTop,
  direction,
  duration,
  onFinish
}: VerticalCardResizeOptions): VerticalCardResizeHandle {
  const layoutCardRect = readBoxRect(modal)
  const layoutUpperRect = readBoxRect(upper)
  const layoutLowerRect = readBoxRect(lower)
  const layoutContentRect = content ? readBoxRect(content) : null

  if (
    !modal.isConnected ||
    !layoutCardRect ||
    !layoutUpperRect ||
    !layoutLowerRect ||
    layoutCardRect.height <= 0 ||
    typeof surface.animate !== 'function' ||
    duration <= 0
  ) {
    onFinish?.()
    return { getCurrentMetrics: () => null, cancel: () => {} }
  }

  const radius = parseBorderRadiusPx(getComputedStyle(modal).borderRadius, 16)
  const rowGap = Number.parseFloat(getComputedStyle(modal).rowGap) || 12
  const layoutCenterY = layoutCardRect.top + layoutCardRect.height / 2
  const fromCenterY = fromCardRect.top + fromCardRect.height / 2
  const toCenterY = toCardRect.top + toCardRect.height / 2

  const steps = 28
  const surfaceFrames: Keyframe[] = []
  const upperFrames: Keyframe[] = []
  const lowerFrames: Keyframe[] = []
  const contentFrames: Keyframe[] = []

  for (let i = 0; i <= steps; i += 1) {
    const u = i / steps
    const e = evaluateCubicBezier(0.32, 0.72, 0, 1, u)

    const currentHeight = Math.max(32, fromCardRect.height + (toCardRect.height - fromCardRect.height) * e)
    const currentCenterY = fromCenterY + (toCenterY - fromCenterY) * e
    const sy = Math.max(0.1, currentHeight / layoutCardRect.height)
    const surfaceTy = currentCenterY - layoutCenterY
    const compRy = Math.min(currentHeight / 2, radius) / sy

    surfaceFrames.push({
      offset: u,
      transform: `translate3d(0, ${surfaceTy.toFixed(2)}px, 0) scaleY(${sy.toFixed(4)})`,
      borderRadius: `${radius.toFixed(2)}px / ${compRy.toFixed(2)}px`
    })

    const currentUpperTop = fromUpperTop + (toUpperTop - fromUpperTop) * e
    const currentLowerTop = fromLowerTop + (toLowerTop - fromLowerTop) * e
    const upperDy = currentUpperTop - layoutUpperRect.top
    const lowerDy = currentLowerTop - layoutLowerRect.top

    upperFrames.push({
      offset: u,
      transform: `translate3d(0, ${upperDy.toFixed(2)}px, 0)`
    })
    lowerFrames.push({
      offset: u,
      transform: `translate3d(0, ${lowerDy.toFixed(2)}px, 0)`
    })

    if (layoutContentRect) {
      // Anchor the picker's top edge cleanly below the upper block (preserving
      // the full rowGap breathing space so the search input is never sliced in
      // half) and unroll the list downward above the lower block's gap.
      const shiftY = upperDy
      const gapTop = currentUpperTop + layoutUpperRect.height + rowGap
      const gapBottom = currentLowerTop - rowGap
      const shiftedContentTop = layoutContentRect.top + shiftY
      const shiftedContentBottom = layoutContentRect.top + layoutContentRect.height + shiftY
      let clipTop = Math.max(0, gapTop - shiftedContentTop)
      let clipBottom = Math.max(0, shiftedContentBottom - gapBottom)
      if (clipTop + clipBottom > layoutContentRect.height) {
        clipBottom = Math.max(0, layoutContentRect.height - clipTop)
        if (clipTop > layoutContentRect.height) {
          clipTop = layoutContentRect.height
          clipBottom = 0
        }
      }
      const opacity = direction === 'expand'
        ? smoothstep(0.28, 0.88, e)
        : 1 - smoothstep(0, 0.34, u)

      contentFrames.push({
        offset: u,
        transform: `translate3d(0, ${shiftY.toFixed(2)}px, 0)`,
        clipPath: `inset(${clipTop.toFixed(2)}px 0px ${clipBottom.toFixed(2)}px 0px round 8px)`,
        opacity: Number(opacity.toFixed(4))
      })
    }
  }

  modal.setAttribute('data-folder-picker-animating', 'true')
  const fillMode: FillMode = direction === 'collapse' ? 'forwards' : 'none'
  const animOptions: KeyframeAnimationOptions = {
    duration,
    easing: 'linear',
    fill: fillMode,
    composite: 'replace'
  }

  const animations: Animation[] = [
    surface.animate(surfaceFrames, animOptions),
    upper.animate(upperFrames, animOptions),
    lower.animate(lowerFrames, animOptions)
  ]
  if (content && contentFrames.length > 0 && typeof content.animate === 'function') {
    animations.push(content.animate(contentFrames, animOptions))
  }

  let settled = false
  const finish = (invokeCallback: boolean) => {
    if (settled) return
    settled = true
    for (const anim of animations) {
      anim.onfinish = null
      anim.oncancel = null
      anim.cancel()
    }
    if (modal.isConnected) {
      modal.removeAttribute('data-folder-picker-animating')
    }
    if (invokeCallback) {
      onFinish?.()
    }
  }

  animations[0].onfinish = () => finish(true)

  const getCurrentMetrics = (): VerticalCardResizeMetrics | null => {
    if (settled || !surface.isConnected || !upper.isConnected || !lower.isConnected) return null
    const liveCardRect = readBoxRect(surface)
    const liveUpperRect = readBoxRect(upper)
    const liveLowerRect = readBoxRect(lower)
    if (!liveCardRect || !liveUpperRect || !liveLowerRect) return null
    return {
      cardRect: liveCardRect,
      upperTop: liveUpperRect.top,
      lowerTop: liveLowerRect.top
    }
  }

  return {
    getCurrentMetrics,
    cancel: () => finish(false)
  }
}
