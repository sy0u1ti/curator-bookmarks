export type AiFailureCircuitState = 'closed' | 'open' | 'half-open'

export interface AiFailureCircuit {
  consecutiveFailures: number
  failureLimit: number
  cooldownMs: number
  openedAt: number | null
  fatal: boolean
  halfOpenProbeInFlight: boolean
}

export interface AiFailureCircuitDecision {
  consecutiveFailures: number
  immediate: boolean
  shouldStop: boolean
  state: AiFailureCircuitState
  retryAfterMs: number
}

interface AiFailureLike {
  kind?: unknown
  retryable?: unknown
}

const DEFAULT_CIRCUIT_COOLDOWN_MS = 30_000

export function createAiFailureCircuit(
  failureLimit = 2,
  options: { cooldownMs?: number } = {}
): AiFailureCircuit {
  const rawCooldown = Number(options.cooldownMs)
  const cooldownMs = Number.isFinite(rawCooldown) && rawCooldown > 0
    ? Math.round(rawCooldown)
    : DEFAULT_CIRCUIT_COOLDOWN_MS
  return {
    consecutiveFailures: 0,
    failureLimit: Math.max(1, Math.round(Number(failureLimit) || 2)),
    cooldownMs,
    openedAt: null,
    fatal: false,
    halfOpenProbeInFlight: false
  }
}

export function getAiFailureCircuitState(
  circuit: AiFailureCircuit,
  now = Date.now()
): AiFailureCircuitState {
  if (circuit.fatal) {
    return 'open'
  }
  if (circuit.openedAt === null) {
    return 'closed'
  }
  return now - circuit.openedAt >= circuit.cooldownMs ? 'half-open' : 'open'
}

/**
 * Cockatiel / Hystrix style admission check:
 * - closed: allow immediately
 * - open (fatal or within cooldown): reject without hitting provider
 * - half-open (cooldown elapsed): admit one probe request at a time
 */
export function canAttemptAiGeneration(
  circuit: AiFailureCircuit,
  now = Date.now()
): boolean {
  const state = getAiFailureCircuitState(circuit, now)
  if (state === 'closed') {
    return true
  }
  if (state === 'half-open' && !circuit.halfOpenProbeInFlight) {
    circuit.halfOpenProbeInFlight = true
    return true
  }
  return false
}

export function recordAiGenerationSuccess(circuit: AiFailureCircuit): void {
  circuit.consecutiveFailures = 0
  circuit.openedAt = null
  circuit.fatal = false
  circuit.halfOpenProbeInFlight = false
}

export function recordAiGenerationFailure(
  circuit: AiFailureCircuit,
  error: unknown,
  now = Date.now()
): AiFailureCircuitDecision {
  circuit.consecutiveFailures += 1
  const immediate = isImmediateAiGenerationFailure(error)
  const wasHalfOpenProbe = circuit.halfOpenProbeInFlight
  circuit.halfOpenProbeInFlight = false

  const tripped = immediate || wasHalfOpenProbe || circuit.consecutiveFailures >= circuit.failureLimit
  if (immediate) {
    circuit.fatal = true
    circuit.openedAt = now
  } else if (tripped) {
    circuit.openedAt = now
  }

  return {
    consecutiveFailures: circuit.consecutiveFailures,
    immediate,
    shouldStop: tripped,
    state: tripped ? 'open' : 'closed',
    retryAfterMs: tripped && !immediate ? circuit.cooldownMs : 0
  }
}

export function isImmediateAiGenerationFailure(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }

  const failure = error as AiFailureLike
  const kind = String(failure.kind || '')
  if (kind === 'configuration' || kind === 'permission') {
    return true
  }

  return kind === 'provider' && failure.retryable !== true
}
