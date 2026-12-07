import { getMotionSpring, shouldSkipMotion } from '../shared/motion'
import { advanceSpring, springSettled, type SpringAxis, type SpringConfig } from '../shared/motion-spring'

type Rect = { x: number; y: number; width: number; height: number }
type Axis = keyof Rect
const axes = ['x', 'y', 'width', 'height'] as const satisfies readonly Axis[]

// The slide is sampled from the spring and played as a compositor animation,
// so a settings section mounting on the main thread cannot stall it mid-travel.
const SAMPLE_SECONDS = 1 / 120
const MAX_SAMPLES = 240
const RETARGET_EPSILON = 0.5
const ZERO_RECT: Rect = { x: 0, y: 0, width: 0, height: 0 }

interface Glide {
  samples: Rect[]
  velocities: Rect[]
  target: Rect
  move: Animation
  size: Animation | null
}

const sameRect = (left: Rect, right: Rect) =>
  axes.every(key => Math.abs(left[key] - right[key]) < RETARGET_EPSILON)

const lerpRect = (from: Rect, to: Rect, fraction: number): Rect => ({
  x: from.x + (to.x - from.x) * fraction,
  y: from.y + (to.y - from.y) * fraction,
  width: from.width + (to.width - from.width) * fraction,
  height: from.height + (to.height - from.height) * fraction
})

function simulateGlide(from: Rect, velocity: Rect, target: Rect, spring: SpringConfig) {
  const state = Object.fromEntries(
    axes.map(key => [key, { position: from[key], velocity: velocity[key] }])
  ) as Record<Axis, SpringAxis>
  const read = (field: keyof SpringAxis): Rect => ({
    x: state.x[field], y: state.y[field], width: state.width[field], height: state.height[field]
  })
  const samples: Rect[] = [{ ...from }]
  const velocities: Rect[] = [{ ...velocity }]
  while (samples.length < MAX_SAMPLES) {
    for (const key of axes) advanceSpring(state[key], target[key], SAMPLE_SECONDS, spring)
    if (axes.every(key => springSettled(state[key], target[key]))) break
    samples.push(read('position'))
    velocities.push(read('velocity'))
  }
  samples.push({ ...target })
  velocities.push({ ...ZERO_RECT })
  return { samples, velocities }
}

function sampleGlide(glide: Glide): { position: Rect; velocity: Rect } {
  if (glide.move.playState === 'idle') {
    return { position: { ...glide.target }, velocity: { ...ZERO_RECT } }
  }
  const last = glide.samples.length - 1
  const exact = Math.min(last, Math.max(0, Number(glide.move.currentTime ?? 0) / 1000 / SAMPLE_SECONDS))
  const index = Math.min(Math.max(0, last - 1), Math.floor(exact))
  const fraction = last > 0 ? exact - index : 0
  const next = Math.min(last, index + 1)
  return {
    position: lerpRect(glide.samples[index], glide.samples[next], fraction),
    velocity: lerpRect(glide.velocities[index], glide.velocities[next], fraction)
  }
}

export function attachSidebarMotion(sidebar: HTMLElement, indicator: HTMLElement) {
  const spring = getMotionSpring(sidebar)
  indicator.style.transformOrigin = 'left top'
  const reduce = matchMedia('(prefers-reduced-motion: reduce)')
  const position: Rect = { ...ZERO_RECT }
  let glide: Glide | null = null
  let row: HTMLElement | null = null
  let frame = 0
  let placed = false
  let readyFrame = 0
  let lastWidth = -1
  let lastHeight = -1
  const sublists = [...sidebar.querySelectorAll<HTMLElement>('.options-nav-sublist')].map(list => ({
    list,
    indicator: list.querySelector<HTMLElement>(':scope > .options-nav-sub-indicator')!,
    row: null as HTMLElement | null,
    readyFrame: 0,
    lastWidth: -1,
    lastHeight: -1
  }))

  const geometry = (target: HTMLElement, host = sidebar): Rect | null => {
    const panel = target.closest('.t-acc-panel')
    if (panel && (!panel.hasAttribute('data-open') || panel.hasAttribute('data-ending-style'))) return null
    const outer = host.getBoundingClientRect()
    const inner = target.getBoundingClientRect()
    if (!inner.width || !inner.height) return null
    return {
      x: inner.left - outer.left + host.scrollLeft - host.clientLeft,
      y: inner.top - outer.top + host.scrollTop - host.clientTop,
      width: inner.width,
      height: inner.height
    }
  }

  const writeSize = (rect: Rect) => {
    if (rect.width !== lastWidth) {
      lastWidth = rect.width
      indicator.style.width = `${lastWidth}px`
    }
    if (rect.height !== lastHeight) {
      lastHeight = rect.height
      indicator.style.height = `${lastHeight}px`
    }
  }

  // Inline style always holds the resting state; a running glide overrides it.
  const commit = (rect: Rect) => {
    Object.assign(position, rect)
    indicator.style.transform = `translate3d(${rect.x}px, ${rect.y}px, 0)`
    writeSize(rect)
  }

  const positionSublists = (instant = false) => {
    for (const sub of sublists) {
      const next = sub.list.querySelector<HTMLElement>(':scope > .options-nav-link[aria-current="page"]')
      const rect = next ? geometry(next, sub.list) : null
      if (!rect) {
        sub.indicator.hidden = true
        sub.row = null
        cancelAnimationFrame(sub.readyFrame)
        sub.readyFrame = 0
        delete sub.indicator.dataset.ready
        continue
      }
      if (instant || !sub.row || shouldSkipMotion()) delete sub.indicator.dataset.ready
      sub.indicator.hidden = false
      sub.indicator.style.transform = `translate3d(${rect.x}px, ${rect.y}px, 0)`
      if (rect.width !== sub.lastWidth) {
        sub.lastWidth = rect.width
        sub.indicator.style.width = `${rect.width}px`
      }
      if (rect.height !== sub.lastHeight) {
        sub.lastHeight = rect.height
        sub.indicator.style.height = `${rect.height}px`
      }
      sub.row = next
      if (!sub.indicator.dataset.ready && !sub.readyFrame) {
        sub.readyFrame = requestAnimationFrame(() => {
          sub.indicator.dataset.ready = 'true'
          sub.readyFrame = 0
        })
      }
    }
  }

  const cancelGlide = () => {
    if (!glide) return
    const active = glide
    glide = null
    active.move.onfinish = null
    active.move.cancel()
    active.size?.cancel()
  }

  const stop = () => {
    cancelAnimationFrame(frame)
    frame = 0
    delete indicator.dataset.moving
  }

  const put = (rect: Rect) => {
    commit(rect)
    cancelGlide()
    stop()
  }

  const isClosingPanel = (panel: HTMLElement) =>
    panel.inert || !panel.hasAttribute('data-open') || panel.hasAttribute('data-ending-style')

  const isPanelTransitioning = (panel: HTMLElement) =>
    panel.getAnimations().some(animation =>
      (animation as CSSTransition).transitionProperty === 'grid-template-rows' && animation.playState === 'running'
    )

  const panelClosingRowGap = (panel: HTMLElement) => {
    if (panel.hidden) return 0
    const parent = panel.parentElement
    if (!parent || parent.children.length < 2) return 0
    const style = getComputedStyle(parent)
    if (!style.display.includes('grid') && !style.display.includes('flex')) return 0
    const gap = Number.parseFloat(style.rowGap)
    return Number.isFinite(gap) && gap > 0 ? gap : 0
  }

  const settledGeometry = (target: HTMLElement, host = sidebar): Rect | null => {
    const rect = geometry(target, host)
    if (!rect || host !== sidebar) return rect
    const inner = target.getBoundingClientRect()
    let deltaY = 0
    for (const panel of sidebar.querySelectorAll<HTMLElement>('.t-acc-panel')) {
      if (panel.contains(target) || panel.hidden) continue
      if (!(panel.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING)) continue
      const panelRect = panel.getBoundingClientRect()
      if (panelRect.right <= inner.left || panelRect.left >= inner.right) continue
      if (isClosingPanel(panel)) {
        deltaY -= panelRect.height + panelClosingRowGap(panel)
        continue
      }
      if (!panel.hasAttribute('data-starting-style') && !isPanelTransitioning(panel)) continue
      const panelInner = panel.firstElementChild as HTMLElement | null
      const expandedHeight = panelInner ? Math.max(panelRect.height, panelInner.scrollHeight) : panelRect.height
      if (expandedHeight > panelRect.height + 0.5) {
        deltaY += expandedHeight - panelRect.height
      }
    }
    return deltaY ? { ...rect, y: rect.y + deltaY } : rect
  }

  const folding = () => [...sidebar.querySelectorAll<HTMLElement>('.t-acc-panel')].some(panel =>
    isPanelTransitioning(panel) ||
    (isClosingPanel(panel) && !panel.hidden && (panel.getBoundingClientRect().height > 0.5 || panelClosingRowGap(panel) > 0))
  )

  // The watcher never moves the highlight. It only retargets the glide when a
  // folding group shifts the destination, then snaps to the live row once settled.
  const step = () => {
    frame = 0
    const currentRow = row
    const liveRect = currentRow?.isConnected ? geometry(currentRow) : null
    if (!currentRow || !liveRect) {
      cancelGlide()
      indicator.hidden = true
      placed = false
      stop()
      return
    }
    if (shouldSkipMotion() || document.hidden) {
      put(liveRect)
      return
    }
    const targetRect = settledGeometry(currentRow) ?? liveRect
    if (glide) {
      if (!sameRect(glide.target, targetRect)) glideTo(targetRect)
    } else if (!folding()) {
      put(liveRect)
      return
    } else if (!sameRect(position, targetRect)) {
      glideTo(targetRect)
    }
    if (!frame) frame = requestAnimationFrame(step)
  }

  const watch = () => {
    indicator.dataset.moving = 'true'
    if (!frame) frame = requestAnimationFrame(step)
  }

  // A new target keeps every axis's current velocity, including a mid-fold reversal.
  const glideTo = (target: Rect) => {
    if (glide && sameRect(glide.target, target)) {
      watch()
      return
    }
    const state = glide ? sampleGlide(glide) : { position: { ...position }, velocity: { ...ZERO_RECT } }
    if (!glide && sameRect(state.position, target)) {
      watch()
      return
    }
    const { samples, velocities } = simulateGlide(state.position, state.velocity, target, spring)
    const timing: KeyframeAnimationOptions = {
      duration: Math.max(1, (samples.length - 1) * SAMPLE_SECONDS * 1000),
      easing: 'linear',
      fill: 'forwards'
    }
    cancelGlide()
    const resizes = target.width > 0 && target.height > 0 && samples.some(rect =>
      Math.abs(rect.width - target.width) >= RETARGET_EPSILON ||
      Math.abs(rect.height - target.height) >= RETARGET_EPSILON
    )
    const move = indicator.animate(
      samples.map(rect => ({
        transform: resizes
          ? `translate3d(${rect.x}px, ${rect.y}px, 0) scale(${(rect.width / target.width).toFixed(4)}, ${(rect.height / target.height).toFixed(4)})`
          : `translate3d(${rect.x}px, ${rect.y}px, 0)`
      })),
      timing
    )
    const size: Animation | null = null
    const next: Glide = { samples, velocities, target: { ...target }, move, size }
    glide = next
    commit(target)
    move.onfinish = () => {
      if (glide !== next) return
      cancelGlide()
      watch()
    }
    watch()
  }

  const sync = (instant = false) => {
    positionSublists(instant)
    // The main highlight stays on the active parent. Its child has a separate,
    // locally clipped indicator, just like Magpie's nav-top-hl and nav-hl.
    const next = sidebar.querySelector<HTMLElement>('.options-nav-trigger[data-active]') ??
      sidebar.querySelector<HTMLElement>('.options-nav-link[aria-current="page"][data-nav-level="primary"]')
    const changed = next !== row
    row = next
    const rect = next ? geometry(next) : null
    if (!next || !rect) {
      cancelGlide()
      indicator.hidden = true
      placed = false
      stop()
      return
    }
    indicator.hidden = false
    indicator.style.opacity = '1'
    if (instant || !placed || shouldSkipMotion() || document.hidden ||
      (!changed && !glide && !frame && !folding())) {
      put(rect)
    } else {
      glideTo(settledGeometry(next) ?? rect)
    }
    placed = true
    indicator.dataset.ready = 'true'
  }

  const onLayout = () => {
    positionSublists(true)
    if (!frame) sync()
  }
  const onInstant = () => sync(true)
  const onKey = (event: KeyboardEvent) => {
    if (!['Alt', 'Control', 'Meta', 'Shift'].includes(event.key)) onInstant()
  }
  const observer = new ResizeObserver(onLayout)
  observer.observe(sidebar)
  sidebar.querySelectorAll('.t-acc-panel, .options-nav-link, .options-nav-trigger').forEach(element => observer.observe(element))
  sidebar.addEventListener('scroll', onLayout, { passive: true })
  document.addEventListener('keydown', onKey, true)
  document.addEventListener('visibilitychange', onInstant)
  reduce.addEventListener('change', onInstant)
  sync(true)
  // Expanded navigation on first paint is already in place, never an entrance.
  readyFrame = requestAnimationFrame(() => {
    readyFrame = requestAnimationFrame(() => { sidebar.dataset.motionReady = 'true' })
  })

  return {
    sync,
    dispose() {
      cancelGlide()
      stop()
      cancelAnimationFrame(readyFrame)
      observer.disconnect()
      sidebar.removeEventListener('scroll', onLayout)
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('visibilitychange', onInstant)
      reduce.removeEventListener('change', onInstant)
      for (const sub of sublists) {
        cancelAnimationFrame(sub.readyFrame)
        sub.indicator.hidden = true
        delete sub.indicator.dataset.ready
      }
      indicator.hidden = true
      delete indicator.dataset.ready
      delete sidebar.dataset.motionReady
    }
  }
}
