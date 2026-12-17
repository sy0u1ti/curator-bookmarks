import { shouldSkipMotion } from '../../shared/motion'
import type { BoxRect } from './continuity'

/**
 * A single, inert icon crosses two independently clipped surfaces. Both real
 * controls stay in their final positions and are usable throughout the flight.
 */
export function flyIcon(
  icon: HTMLElement,
  from: BoxRect,
  to: BoxRect,
  { duration = 330, delay = 0, tilt = 8, onLand }: {
    duration?: number
    delay?: number
    tilt?: number
    onLand?: () => void
  } = {}
): Animation | null {
  if (shouldSkipMotion() || typeof icon.animate !== 'function' || document.hidden) return null
  const dx = to.left + to.width / 2 - from.left - from.width / 2
  const dy = to.top + to.height / 2 - from.top - from.height / 2
  const size = Math.max(from.width, to.width)
  if (size <= 0) return null
  const vertical = Math.abs(dy) > Math.abs(dx)
  const room = vertical ? window.innerWidth - Math.max(from.left, to.left) - size : (from.top + to.top) / 4
  const lift = Math.max(0, Math.min(32, room, Math.hypot(dx, dy) * 0.16))
  const copy = icon.cloneNode(true) as HTMLElement
  copy.removeAttribute('id')
  copy.inert = true
  copy.setAttribute('aria-hidden', 'true')
  copy.classList.add('curator-icon-flight')
  Object.assign(copy.style, {
    position: 'fixed',
    left: `${from.left + (from.width - size) / 2}px`,
    top: `${from.top + (from.height - size) / 2}px`,
    width: `${size}px`,
    height: `${size}px`,
    pointerEvents: 'none',
    margin: '0',
    zIndex: '90'
  })
  document.body.appendChild(copy)

  // Sample the arc once. No per-frame script or layout reads during playback.
  const frames = Array.from({ length: 13 }, (_, index) => {
    const t = index / 12
    const arc = 4 * t * (1 - t)
    const x = dx * t + (vertical ? lift * arc : 0)
    const y = dy * t - (vertical ? 0 : lift * arc)
    const scale = (from.width + (to.width - from.width) * t) / size
    return {
      transform: `translate3d(${x}px, ${y}px, 0) rotate(${tilt * arc}deg) scale(${scale})`,
      opacity: index === 12 ? 0 : 1
    }
  })
  const animation = copy.animate(frames, {
    duration, delay, easing: 'cubic-bezier(.26,.08,.18,1)', fill: 'backwards'
  })
  const remove = () => {
    copy.remove()
    window.removeEventListener('scroll', cancel, true)
    window.removeEventListener('resize', cancel)
    document.removeEventListener('visibilitychange', cancel)
  }
  const cancel = () => {
    animation.cancel()
    remove()
  }
  window.addEventListener('scroll', cancel, { capture: true, passive: true })
  window.addEventListener('resize', cancel)
  document.addEventListener('visibilitychange', cancel)
  animation.oncancel = remove
  animation.onfinish = () => {
    remove()
    if (icon.isConnected && !shouldSkipMotion()) onLand?.()
  }
  return animation
}
