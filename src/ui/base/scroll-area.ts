import { useCallback, type Ref } from 'react'
import { shouldSkipMotion } from '../../shared/motion'

const pending = new Set<(time: number) => void>()
let frame = 0
let nextAnchor = 0
let areaCount = 0

function flush(time: number) {
  frame = 0
  const updates = Array.from(pending)
  pending.clear()
  for (const update of updates) update(time)
}

function measureSystemBars() {
  const probe = document.createElement('div')
  probe.style.cssText = 'position:fixed;visibility:hidden;overflow:scroll;width:100px;height:100px;inset:0;contain:strict'
  document.body.append(probe)
  const overlay = probe.offsetWidth === probe.clientWidth
  probe.remove()
  document.documentElement.toggleAttribute('data-overlay-scrollbars', overlay)
}

function watchSystemBars() {
  if (++areaCount !== 1) return
  measureSystemBars()
  window.addEventListener('resize', measureSystemBars)
  window.addEventListener('focus', measureSystemBars)
}

function unwatchSystemBars() {
  if (--areaCount) return
  window.removeEventListener('resize', measureSystemBars)
  window.removeEventListener('focus', measureSystemBars)
  document.documentElement.removeAttribute('data-overlay-scrollbars')
}

/** @esbuild-test */
export function scrollThumbLength(track: number, viewport: number, content: number) {
  if (track <= 0 || viewport <= 0 || content <= viewport) return 0
  return Math.min(track, Math.max(32, track * Math.min(0.4, viewport / content)))
}

/** @esbuild-test */
export function mapScrollPosition(offset: number, fromRange: number, toRange: number) {
  if (fromRange <= 0 || toRange <= 0) return 0
  return Math.max(0, Math.min(1, offset / fromRange)) * toRange
}

function mountRail(host: HTMLElement) {
  const page = host === document.documentElement
  const content = page ? document.body : host
  const rail = document.createElement('div')
  const thumb = document.createElement('span')
  rail.className = 'curator-scroll-rail'
  rail.setAttribute('aria-hidden', 'true')
  rail.append(thumb)
  if (page) {
    rail.dataset.page = ''
    content.append(rail)
  } else {
    const anchor = '--curator-scroll-' + ++nextAnchor
    host.style.setProperty('anchor-name', anchor)
    rail.style.setProperty('position-anchor', anchor)
    host.after(rail)
  }
  host.dataset.scrollArea = ''
  watchSystemBars()

  let length = 0
  let lastFrame = 0
  let fadeTimer = 0
  let drag: { pointer: number, offset: number } | null = null
  function refresh() {
    pending.add(update)
    if (!frame) frame = requestAnimationFrame(flush)
  }
  function update(time: number) {
    const viewport = host.clientHeight
    const total = host.scrollHeight
    const track = rail.clientHeight
    const target = scrollThumbLength(track, viewport, total)
    host.toggleAttribute('data-scrollable', Boolean(target))
    rail.toggleAttribute('data-visible', Boolean(target))
    if (!target) {
      length = 0
      return
    }
    if (length && !drag && Math.abs(target - length) > 0.25 && !shouldSkipMotion()) {
      const elapsed = Math.min(32, time - lastFrame)
      length += (target - length) * (1 - Math.exp(-0.014 * elapsed))
      refresh()
    } else {
      length = target
    }
    lastFrame = time
    const top = mapScrollPosition(host.scrollTop, total - viewport, track - length)
    const height = length + 'px'
    if (thumb.style.height !== height) thumb.style.height = height
    thumb.style.transform = 'translate3d(0,' + top + 'px,0)'
  }

  function show() {
    if (!document.documentElement.hasAttribute('data-overlay-scrollbars')) return
    clearTimeout(fadeTimer)
    if (!rail.hasAttribute('data-active')) rail.dataset.active = ''
    fadeTimer = window.setTimeout(() => rail.removeAttribute('data-active'), 800)
  }
  function overRail(event: PointerEvent) {
    if (!length || event.pointerType === 'touch' || (!page && event.target !== host)) return false
    const rect = rail.getBoundingClientRect()
    return event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom
  }
  function hover(active: boolean) {
    if (active === rail.hasAttribute('data-hover')) return
    rail.toggleAttribute('data-hover', active)
    if (!active) show()
  }
  function move(event: PointerEvent) {
    if (!drag) {
      hover(overRail(event))
      return
    }
    if (event.pointerId !== drag.pointer) return
    const track = rail.getBoundingClientRect()
    host.scrollTop = mapScrollPosition(
      event.clientY - track.top - drag.offset,
      track.height - length,
      host.scrollHeight - host.clientHeight
    )
  }
  function press(event: PointerEvent) {
    if (drag || event.button !== 0 || !overRail(event)) return
    event.preventDefault()
    event.stopPropagation()
    const rect = thumb.getBoundingClientRect()
    hover(true)
    if (event.clientY < rect.top || event.clientY > rect.bottom) {
      host.scrollBy({ top: host.clientHeight * (event.clientY < rect.top ? -0.9 : 0.9), behavior: shouldSkipMotion() ? 'instant' : 'smooth' })
      return
    }
    host.setPointerCapture(event.pointerId)
    drag = { pointer: event.pointerId, offset: event.clientY - rect.top }
    rail.dataset.dragging = ''
  }
  function release(event: PointerEvent) {
    if (event.pointerId !== drag?.pointer) return
    drag = null
    rail.removeAttribute('data-dragging')
    hover(overRail(event))
    show()
  }
  const events = new AbortController()
  const { signal } = events
  const source = page ? document : host
  source.addEventListener('scroll', () => { show(); refresh() }, { passive: true, signal })
  host.addEventListener('pointerdown', press, { capture: true, signal })
  host.addEventListener('pointermove', move, { passive: true, signal })
  host.addEventListener('pointerleave', () => hover(false), { signal })
  host.addEventListener('lostpointercapture', release, { signal })
  const resize = new ResizeObserver(refresh)
  resize.observe(content)
  resize.observe(rail)
  function observeChild(node: Node) {
    if (node instanceof HTMLElement && node !== rail) resize.observe(node)
  }
  for (const child of content.children) observeChild(child)
  const watchContent = host.matches('pre, .curator-dialog-body, .base-select-popup, .curator-menu-has-highlight')
  const mutations = new MutationObserver(records => {
    for (const record of records) {
      if (record.target !== content) continue
      for (const child of record.removedNodes) if (child instanceof HTMLElement) resize.unobserve(child)
      record.addedNodes.forEach(observeChild)
    }
    refresh()
  })
  mutations.observe(content, { childList: true, subtree: watchContent, characterData: watchContent })
  refresh()
  return () => {
    events.abort()
    resize.disconnect()
    mutations.disconnect()
    pending.delete(update)
    clearTimeout(fadeTimer)
    if (drag && host.hasPointerCapture(drag.pointer)) host.releasePointerCapture(drag.pointer)
    rail.remove()
    host.removeAttribute('data-scrollable')
    host.removeAttribute('data-scroll-area')
    host.style.removeProperty('anchor-name')
    unwatchSystemBars()
  }
}

export function scrollAreaRef(host: HTMLElement | null) {
  if (!host || typeof CSS === 'undefined' || !CSS.supports('height: anchor-size(height)')) return
  const desktop = matchMedia('(hover: hover) and (pointer: fine) and (forced-colors: none)')
  let dispose: (() => void) | undefined
  const sync = () => {
    dispose?.()
    dispose = desktop.matches ? mountRail(host) : undefined
  }
  sync()
  desktop.addEventListener('change', sync)
  return () => {
    desktop.removeEventListener('change', sync)
    dispose?.()
  }
}

export function useScrollAreaRef<ElementType extends HTMLElement>(ref?: Ref<ElementType>) {
  return useCallback((host: ElementType | null) => {
    if (!host) return
    const cleanup = typeof ref === 'function' ? ref(host) : undefined
    if (ref && typeof ref !== 'function') ref.current = host
    const detach = scrollAreaRef(host)
    return () => {
      detach?.()
      if (typeof cleanup === 'function') cleanup()
      else if (typeof ref === 'function') ref(null)
      else if (ref) ref.current = null
    }
  }, [ref])
}
