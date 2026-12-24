export interface SpringAxis {
  position: number
  velocity: number
}

export interface SpringConfig {
  response: number
  damping: number
}

export const DEFAULT_SPRING: SpringConfig = { response: 0.42, damping: 0.84 }

/**
 * Exact closed-form analytical damped harmonic oscillator solver
 * (Apple SwiftUI / Motion / React Spring formulation).
 *
 * Unlike Euler sub-stepping, this is O(1) per frame, unconditionally stable
 * for any damping ratio (underdamped, critically damped, overdamped), and
 * mathematically frame-rate invariant across 30/60/120/144/240 Hz displays.
 * Retargeting naturally preserves position and velocity continuity.
 */
export function advanceSpring(
  axis: SpringAxis,
  target: number,
  elapsedSeconds: number,
  { response, damping }: SpringConfig = DEFAULT_SPRING
): void {
  const dt = Math.min(1 / 30, Math.max(0, elapsedSeconds))
  if (dt === 0 || !Number.isFinite(target)) return

  const safeResponse = Number.isFinite(response) && response > 1e-4 ? response : DEFAULT_SPRING.response
  const zeta = Number.isFinite(damping) && damping > 0 ? damping : DEFAULT_SPRING.damping
  const omega = (2 * Math.PI) / safeResponse

  const x0 = axis.position - target
  const v0 = axis.velocity
  if (x0 === 0 && v0 === 0) return

  let x: number
  let v: number

  if (zeta < 1 - 1e-6) {
    // Underdamped: decays with gentle overshoot.
    const decay = Math.exp(-zeta * omega * dt)
    const omegaD = omega * Math.sqrt(1 - zeta * zeta)
    const cos = Math.cos(omegaD * dt)
    const sin = Math.sin(omegaD * dt)
    const c2 = (v0 + zeta * omega * x0) / omegaD
    x = decay * (x0 * cos + c2 * sin)
    v = decay * ((c2 * omegaD - x0 * zeta * omega) * cos - (x0 * omegaD + c2 * zeta * omega) * sin)
  } else if (zeta <= 1 + 1e-6) {
    // Critically damped: fastest settle with zero overshoot.
    const decay = Math.exp(-omega * dt)
    const c2 = v0 + omega * x0
    x = decay * (x0 + c2 * dt)
    v = decay * (c2 - omega * (x0 + c2 * dt))
  } else {
    // Overdamped: smooth monotonic decay without oscillation.
    const root = omega * Math.sqrt(zeta * zeta - 1)
    const r1 = -zeta * omega + root
    const r2 = -zeta * omega - root
    const c1 = (v0 - r2 * x0) / (r1 - r2)
    const c2 = x0 - c1
    const e1 = Math.exp(r1 * dt)
    const e2 = Math.exp(r2 * dt)
    x = c1 * e1 + c2 * e2
    v = c1 * r1 * e1 + c2 * r2 * e2
  }

  axis.position = target + x
  axis.velocity = v
}

export function springSettled(
  axis: SpringAxis,
  target: number,
  distance = 0.25,
  speed = 4
): boolean {
  return Math.abs(target - axis.position) < distance && Math.abs(axis.velocity) < speed
}

/**
 * Computes the perceptual settling duration (seconds) of a spring transition
 * using the analytical solver (Motion `calcGeneratorDuration` pattern).
 * @esbuild-test
 */
export function estimateSpringDuration(
  distance: number,
  initialVelocity = 0,
  config: SpringConfig = DEFAULT_SPRING,
  { restDelta = 0.25, restSpeed = 4, maxDuration = 2.5 } = {}
): number {
  if (!Number.isFinite(distance) || (Math.abs(distance) < restDelta && Math.abs(initialVelocity) < restSpeed)) {
    return 0
  }
  const axis: SpringAxis = { position: 0, velocity: initialVelocity }
  const step = 1 / 120
  let elapsed = 0
  while (elapsed < maxDuration) {
    advanceSpring(axis, distance, step, config)
    elapsed += step
    if (springSettled(axis, distance, restDelta, restSpeed)) {
      return Number(elapsed.toFixed(4))
    }
  }
  return maxDuration
}

/**
 * Apple iOS UIScrollView / Motion inertia projection:
 * estimates where a moving object will naturally come to rest under friction.
 * @esbuild-test
 */
export function projectSpringTarget(
  position: number,
  velocityPxPerSecond: number,
  decelerationRate = 0.998
): number {
  if (!Number.isFinite(position) || !Number.isFinite(velocityPxPerSecond)) return position
  const clampedRate = Math.min(0.9999, Math.max(0.8, decelerationRate))
  return position + (velocityPxPerSecond / 1000) * clampedRate / (1 - clampedRate)
}

