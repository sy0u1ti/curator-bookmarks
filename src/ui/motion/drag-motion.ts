import { prefersReducedMotion } from '../../shared/motion'

export function dragScale() {
  return prefersReducedMotion() ? 1 : 0.82
}

export function dragTransform(clientX: number, clientY: number, offsetX: number, offsetY: number) {
  const scale = dragScale()
  const left = clientX - offsetX * scale
  const top = clientY - offsetY * scale
  return 'translate3d(' + left + 'px, ' + top + 'px, 0) scale(' + scale + ')'
}

export function createDragVelocity() {
  let previous: { left: number; top: number; time: number } | null = null
  let horizontal = 0
  let vertical = 0
  return {
    reset() {
      previous = null
      horizontal = vertical = 0
    },
    sample(left: number, top: number) {
      const time = performance.now()
      const elapsed = previous ? time - previous.time : 0
      if (previous && elapsed < 4) return
      if (previous && elapsed < 90) {
        horizontal = (left - previous.left) / elapsed
        vertical = (top - previous.top) / elapsed
      } else {
        horizontal = vertical = 0
      }
      previous = { left, top, time }
    },
    easing(deltaX: number, deltaY: number, duration: number) {
      const distanceSquared = deltaX * deltaX + deltaY * deltaY
      const speed = previous && performance.now() - previous.time < 80 && distanceSquared > 4
        ? (horizontal * deltaX + vertical * deltaY) / distanceSquared
        : 0
      const lead = Math.min(0.85, Math.max(0, speed * duration * 0.22))
      return 'cubic-bezier(0.22, ' + lead + ', 0.28, 1)'
    }
  }
}

export function rowWrapFrames(fromX: number, fromY: number, toX: number, toY: number, distance: number): Keyframe[] {
  const edge = toY > fromY ? distance : -distance
  const frame = (left: number, top: number, opacity: number, offset: number) => ({
    transform: 'translate3d(' + left + 'px, ' + top + 'px, 0)', opacity, offset, zIndex: 2
  })
  return [
    frame(fromX, fromY, 1, 0),
    frame(fromX + edge, fromY, 0, 0.45),
    frame(toX - edge, toY, 0, 0.45),
    frame(toX, toY, 1, 1)
  ]
}
