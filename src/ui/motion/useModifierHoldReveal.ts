import { useEffect, useRef } from 'react'

export const ALT_HINT_HOLD_DELAY_MS = 220
export const ALT_HINTS_DATA_ATTR = 'data-alt-hints'

const BLOCKING_OVERLAY_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[aria-modal="true"]',
  '.curator-overlay-panel[data-open]',
  '[data-open][role="listbox"]',
  '#newtab-settings-drawer.open'
].join(', ')

export interface UseModifierHoldRevealOptions {
  resolveTarget: () => HTMLElement | null
  enabled?: boolean
  delayMs?: number
  isBlocked?: () => boolean
}

const isAltEvent = (e: KeyboardEvent) => e.key === 'Alt' || e.code === 'AltLeft' || e.code === 'AltRight'
const isStandaloneAlt = (e: KeyboardEvent) => isAltEvent(e) && !e.ctrlKey && !e.metaKey && !e.shiftKey

function isVisibleOverlay(el: Element): boolean {
  if (typeof HTMLElement !== 'undefined' && !(el instanceof HTMLElement)) return false
  const node = el as HTMLElement
  if (!node.isConnected || node.hidden) return false
  if (node.hasAttribute('data-ending-style') || node.getAttribute('aria-hidden') === 'true' || node.hasAttribute('inert')) return false
  if (node.closest('[hidden], [aria-hidden="true"], [inert], [data-ending-style]')) return false
  const rect = node.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return false
  const style = window.getComputedStyle(node)
  return style.display !== 'none' && style.visibility !== 'hidden'
}

function isPassiveHoverPeekOverlay(el: Element, active: Element | null): boolean {
  const peek = el.id === 'bookmark-peek-popover'
    ? el
    : typeof el.querySelector === 'function' ? el.querySelector('#bookmark-peek-popover') : null
  if (!peek || peek.getAttribute('data-peek-trigger') !== 'hover') return false
  return !(active && typeof peek.contains === 'function' && peek.contains(active))
}

export function hasBlockingOverlayForModifierHints(target: HTMLElement | null): boolean {
  if (!target || !target.isConnected) return true
  if (target.hasAttribute('inert') || target.getAttribute('aria-hidden') === 'true') return true
  const active = document.activeElement ?? null
  for (const el of document.querySelectorAll(BLOCKING_OVERLAY_SELECTOR)) {
    if (isVisibleOverlay(el) && !isPassiveHoverPeekOverlay(el, active)) return true
  }
  return false
}

export function useModifierHoldReveal({
  resolveTarget,
  enabled = true,
  delayMs = ALT_HINT_HOLD_DELAY_MS,
  isBlocked
}: UseModifierHoldRevealOptions): void {
  const resolveTargetRef = useRef(resolveTarget)
  resolveTargetRef.current = resolveTarget
  const isBlockedRef = useRef(isBlocked)
  isBlockedRef.current = isBlocked

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    let timerId: number | null = null
    let activeTarget: HTMLElement | null = null
    let composing = false
    let abortedDuringHold = false

    const hideHints = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId)
        timerId = null
      }
      if (activeTarget) {
        activeTarget.removeAttribute(ALT_HINTS_DATA_ATTR)
        activeTarget = null
      }
      resolveTargetRef.current()?.removeAttribute(ALT_HINTS_DATA_ATTR)
    }

    if (!enabled) { hideHints(); return }

    const canReveal = (): HTMLElement | null => {
      if (composing || document.visibilityState !== 'visible' || !document.hasFocus()) return null
      if (isBlockedRef.current?.()) return null
      const target = resolveTargetRef.current()
      return target && !hasBlockingOverlayForModifierHints(target) ? target : null
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (composing || event.isComposing || event.keyCode === 229) { hideHints(); return }
      if (!isStandaloneAlt(event)) {
        if (event.altKey || timerId !== null || activeTarget !== null) abortedDuringHold = true
        hideHints()
        return
      }
      if (event.repeat || abortedDuringHold || timerId !== null || activeTarget !== null) return
      if (!canReveal()) { hideHints(); return }
      timerId = window.setTimeout(() => {
        timerId = null
        const target = canReveal()
        if (!target) { hideHints(); return }
        activeTarget = target
        target.setAttribute(ALT_HINTS_DATA_ATTR, 'true')
      }, delayMs)
    }

    const onKeyUp = (event: KeyboardEvent) => {
      if (isAltEvent(event) || !event.altKey) { abortedDuringHold = false; hideHints() }
    }
    const onPointerInterrupt = () => {
      if (timerId !== null || activeTarget !== null) abortedDuringHold = true
      hideHints()
    }
    const onCompositionStart = () => { composing = true; hideHints() }
    const onCompositionEnd = () => { composing = false }
    const onBlurOrHide = () => { abortedDuringHold = false; composing = false; hideHints() }
    const onVisibilityChange = () => { if (document.visibilityState !== 'visible') onBlurOrHide() }

    const docBindings: Array<[string, EventListener, boolean]> = [
      ['keydown', onKeyDown as EventListener, true],
      ['keyup', onKeyUp as EventListener, true],
      ['pointerdown', onPointerInterrupt, true],
      ['contextmenu', onPointerInterrupt, true],
      ['wheel', onPointerInterrupt, true],
      ['compositionstart', onCompositionStart, true],
      ['compositionend', onCompositionEnd, true],
      ['visibilitychange', onVisibilityChange, false]
    ]
    for (const [type, fn, cap] of docBindings) document.addEventListener(type, fn, cap)
    window.addEventListener('blur', onBlurOrHide)
    window.addEventListener('pagehide', onBlurOrHide)

    return () => {
      hideHints()
      for (const [type, fn, cap] of docBindings) document.removeEventListener(type, fn, cap)
      window.removeEventListener('blur', onBlurOrHide)
      window.removeEventListener('pagehide', onBlurOrHide)
    }
  }, [enabled, delayMs])
}
