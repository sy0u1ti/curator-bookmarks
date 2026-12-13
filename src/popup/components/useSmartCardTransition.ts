import { useLayoutEffect, useRef, type RefObject } from 'react'
import { CONTINUITY_EASE_SETTLE, getExpansionTiming, readBoxRect } from '../../ui/motion/continuity'

const triggerSelector = '.popup-sync-page [data-smart-action="classify"]:not(:disabled)'

export function useSmartCardTransition(shellRef: RefObject<HTMLElement | null>, active: boolean, status: string) {
  const surfaceRef = useRef<HTMLDivElement | null>(null)
  const lastActive = useRef(active)
  const motion = useRef<Animation[]>([])

  useLayoutEffect(() => () => {
    motion.current.forEach(animation => animation.cancel())
  }, [])

  useLayoutEffect(() => {
    const shell = shellRef.current
    const surface = surfaceRef.current
    const target = shell?.querySelector<HTMLElement>(active ? '#smart-classifier' : '.popup-sync-page')
    if (!shell || !surface || !target) return
    const changed = lastActive.current !== active
    lastActive.current = active
    const from = readBoxRect(surface)
    const place = () => {
      const bounds = shell.getBoundingClientRect()
      const box = target.getBoundingClientRect()
      Object.assign(surface.style, {
        left: box.left - bounds.left - shell.clientLeft + 'px',
        top: box.top - bounds.top - shell.clientTop + 'px',
        width: box.width + 'px',
        height: box.height + 'px'
      })
      return box
    }
    const to = place()
    const resize = new ResizeObserver(() => {
      const current = place()
      if (current.width !== to.width || current.height !== to.height) {
        motion.current.forEach(animation => animation.cancel())
      }
    })
    resize.observe(target)
    resize.observe(shell)
    if (changed) {
      const color = getComputedStyle(surface).backgroundColor
      motion.current.forEach(animation => animation.cancel())
      motion.current = []
      const { reduced, duration, delay } = getExpansionTiming()
      const endingColor = active ? 'var(--ds-bg-app)' : 'var(--ds-surface-1)'
      surface.style.backgroundColor = endingColor
      if (from && from.width && from.height && to.width && to.height && !reduced) {
        const horizontal = from.left - to.left
        const vertical = from.top - to.top
        const scale = 'scale(' + from.width / to.width + ', ' + from.height / to.height + ')'
        motion.current.push(surface.animate([
          { transform: 'translate3d(' + horizontal + 'px, ' + vertical + 'px, 0) ' + scale, backgroundColor: color, opacity: 1 },
          { transform: 'none', backgroundColor: endingColor, opacity: 1 }
        ], { duration, easing: CONTINUITY_EASE_SETTLE }))
      }
      const content = active ? target : target.closest<HTMLElement>('.popup-sync-stage')
      if (content) motion.current.push(content.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: duration - delay, delay, fill: 'backwards', easing: 'linear'
      }))
      if (!active) {
        const trigger = shell.querySelector<HTMLElement>(triggerSelector) ?? shell.querySelector<HTMLElement>('#search-input')
        trigger?.focus({ preventScroll: true })
      }
    }
    return () => resize.disconnect()
  }, [active, shellRef])

  useLayoutEffect(() => {
    if (!active) return
    const panel = shellRef.current?.querySelector<HTMLElement>('#smart-classifier')
    if (!panel || panel.contains(document.activeElement) || panel.closest('[inert]')) return
    panel.querySelector<HTMLElement>('[data-smart-action="exit"]')?.focus({ preventScroll: true })
  }, [active, status, shellRef])

  return surfaceRef
}
