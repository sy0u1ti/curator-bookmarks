import { getMotionDurationMs, shouldSkipMotion } from '../../shared/motion'
import { CONTINUITY_EASE_SETTLE } from './continuity'

const shifts = new WeakMap<Element, { animation: Animation; offset: number }>()

function shiftSiblings(anchor: HTMLElement, delta: number, duration: number) {
  const visible: HTMLElement[] = []
  for (let item = anchor.nextElementSibling; item && visible.length < 32; item = item.nextElementSibling) {
    if (!(item instanceof HTMLElement) || item.hidden || item.offsetHeight === 0) continue
    const bounds = item.getBoundingClientRect()
    if (bounds.top > window.innerHeight + Math.abs(delta)) break
    if (bounds.bottom < -Math.abs(delta) || ['absolute', 'fixed'].includes(getComputedStyle(item).position)) continue
    visible.push(item)
  }
  for (const item of visible) {
    const current = shifts.get(item)
    const progress = current?.animation.effect?.getComputedTiming().progress ?? 1
    const offset = delta + (current?.offset ?? 0) * (1 - progress)
    current?.animation.cancel()
    const animation = item.animate([
      { transform: 'translate3d(0, ' + offset + 'px, 0)' }, { transform: 'translate3d(0, 0, 0)' }
    ], { duration, easing: CONTINUITY_EASE_SETTLE, composite: 'add' })
    shifts.set(item, { animation, offset })
  }
}

export function observeDisclosureFlow(panel: HTMLElement, sidePanel = false) {
  if (typeof ResizeObserver === 'undefined' || panel.closest('.edit-folder-accordion')) return
  const collapsed = () => sidePanel
    ? !!panel.querySelector('[aria-controls="sidepanel-folder-tree"][aria-expanded="false"]')
    : panel.hasAttribute('data-ending-style') || panel.hidden || panel.hasAttribute('data-starting-style')
  let previous = collapsed() && !sidePanel ? 0 : panel.offsetHeight
  let wasCollapsed = collapsed()
  let width = window.innerWidth
  const observer = new ResizeObserver(() => {
    const height = panel.offsetHeight
    const closed = collapsed()
    const delta = previous - height
    const changed = sidePanel ? wasCollapsed !== closed : (previous === 0) !== (height === 0)
    const resized = width !== window.innerWidth
    previous = height
    wasCollapsed = closed
    width = window.innerWidth
    if (!changed || !delta || resized || panel.hasAttribute('data-motion-initial') || shouldSkipMotion()) return
    if (sidePanel && panel.parentElement?.dataset.folderMotion !== 'ready') return
    const duration = delta > 0 ? getMotionDurationMs('--acc-collapse', 220, panel) : getMotionDurationMs('--acc-expand', 280, panel)
    shiftSiblings(panel, delta, duration)
    const root = panel.parentElement
    if (!sidePanel && root) shiftSiblings(root, delta, duration)
  })
  observer.observe(panel)
  return () => observer.disconnect()
}

export function connectDisclosureContent(inner: HTMLDivElement | null) {
  if (inner?.parentElement) return observeDisclosureFlow(inner.parentElement)
}
