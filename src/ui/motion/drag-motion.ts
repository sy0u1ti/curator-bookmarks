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

const VELOCITY_WINDOW_MS = 64
const VELOCITY_HISTORY_LIMIT = 8
const VELOCITY_STALE_MS = 90

interface DragVelocitySample {
  left: number
  top: number
  time: number
}

/**
 * Exponentially-weighted rolling velocity estimator inspired by Android's
 * VelocityTracker and Framer Motion's pointer velocity tracker.
 * Filters single-frame micro-jitter on 120Hz/240Hz mice and trackpads while
 * preserving responsive release momentum for drag-drop easing.
 */
export function createDragVelocity(now: () => number = () => performance.now()) {
  const history: DragVelocitySample[] = []
  let horizontal = 0
  let vertical = 0

  function pruneOld(currentTime: number) {
    const cutoff = currentTime - VELOCITY_WINDOW_MS
    while (history.length > 1 && history[0].time < cutoff) {
      history.shift()
    }
  }

  return {
    reset() {
      history.length = 0
      horizontal = vertical = 0
    },
    sample(left: number, top: number) {
      const time = now()
      const previous = history.at(-1)
      const elapsed = previous ? time - previous.time : 0
      if (previous && elapsed < 4) return

      if (!previous || elapsed >= VELOCITY_STALE_MS) {
        history.length = 0
        history.push({ left, top, time })
        horizontal = vertical = 0
        return
      }

      history.push({ left, top, time })
      if (history.length > VELOCITY_HISTORY_LIMIT) {
        history.shift()
      }
      pruneOld(time)

      // Compute time-weighted average velocity across the recent motion window.
      let weightedVx = 0
      let weightedVy = 0
      let totalWeight = 0
      for (let i = 1; i < history.length; i += 1) {
        const a = history[i - 1]
        const b = history[i]
        const dt = b.time - a.time
        if (dt <= 0) continue
        const recency = 1 - Math.min(1, (time - b.time) / VELOCITY_WINDOW_MS)
        const weight = 0.25 + 0.75 * recency * recency
        weightedVx += ((b.left - a.left) / dt) * weight
        weightedVy += ((b.top - a.top) / dt) * weight
        totalWeight += weight
      }

      if (totalWeight > 0) {
        horizontal = weightedVx / totalWeight
        vertical = weightedVy / totalWeight
      }
    },
    velocity() {
      const latest = history.at(-1)
      if (!latest || now() - latest.time >= VELOCITY_STALE_MS) {
        return { horizontal: 0, vertical: 0 }
      }
      return { horizontal, vertical }
    },
    easing(deltaX: number, deltaY: number, duration: number) {
      const latest = history.at(-1)
      const distanceSquared = deltaX * deltaX + deltaY * deltaY
      const speed = latest && now() - latest.time < 80 && distanceSquared > 4
        ? (horizontal * deltaX + vertical * deltaY) / distanceSquared
        : 0
      const lead = Math.min(0.85, Math.max(0, speed * duration * 0.22))
      return 'cubic-bezier(0.22, ' + Number(lead.toFixed(4)) + ', 0.28, 1)'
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
