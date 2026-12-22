import {
  canAttemptAiGeneration,
  createAiFailureCircuit,
  getAiFailureCircuitState,
  recordAiGenerationFailure,
  recordAiGenerationSuccess
} from './ai-failure-circuit.js'

function run(): void {
  testFatalProviderFailureStopsImmediately()
  testConsecutiveTerminalFailuresOpenCircuit()
  testSuccessResetsConsecutiveFailures()
  testHalfOpenCooldownRecoveryAndReopen()
  testFatalCircuitDoesNotAutoReopen()
}

function testFatalProviderFailureStopsImmediately(): void {
  const circuit = createAiFailureCircuit()
  const decision = recordAiGenerationFailure(circuit, {
    kind: 'provider',
    retryable: false,
    status: 401
  })

  assert(decision.immediate, 'non-retryable provider failures should be fatal')
  assert(decision.shouldStop, 'fatal provider failures should stop on the first terminal error')
  assert(decision.consecutiveFailures === 1, 'the first fatal failure should still be counted')
}

function testConsecutiveTerminalFailuresOpenCircuit(): void {
  const circuit = createAiFailureCircuit(2)
  const first = recordAiGenerationFailure(circuit, {
    kind: 'network',
    retryable: true
  })
  const second = recordAiGenerationFailure(circuit, {
    kind: 'network',
    retryable: true
  })

  assert(!first.shouldStop, 'one transient terminal failure should allow an isolation retry')
  assert(second.shouldStop, 'two consecutive terminal failures should open the circuit')
  assert(second.consecutiveFailures === 2, 'the circuit should expose the failure count')
}

function testSuccessResetsConsecutiveFailures(): void {
  const circuit = createAiFailureCircuit(2)
  recordAiGenerationFailure(circuit, { kind: 'parse' })
  recordAiGenerationSuccess(circuit)
  const next = recordAiGenerationFailure(circuit, { kind: 'parse' })

  assert(!next.shouldStop, 'a successful generation should reset the consecutive failure count')
  assert(next.consecutiveFailures === 1, 'the failure count should restart after a success')
}

function testHalfOpenCooldownRecoveryAndReopen(): void {
  const circuit = createAiFailureCircuit(2, { cooldownMs: 5000 })
  assert(getAiFailureCircuitState(circuit, 1000) === 'closed', 'fresh circuit starts closed')
  assert(canAttemptAiGeneration(circuit, 1000), 'closed circuit admits requests')

  recordAiGenerationFailure(circuit, { kind: 'network', retryable: true }, 1000)
  const opened = recordAiGenerationFailure(circuit, { kind: 'network', retryable: true }, 1200)
  assert(opened.shouldStop && opened.state === 'open', 'reaching failureLimit opens circuit')
  assert(opened.retryAfterMs === 5000, 'non-fatal open exposes cooldown retryAfterMs')
  assert(!canAttemptAiGeneration(circuit, 3000), 'requests within cooldown must be rejected')

  // After cooldown elapses, circuit enters half-open and admits a single probe
  assert(getAiFailureCircuitState(circuit, 6200) === 'half-open', 'elapsed cooldown enters half-open')
  assert(canAttemptAiGeneration(circuit, 6200), 'first half-open probe should be admitted')
  assert(!canAttemptAiGeneration(circuit, 6201), 'second concurrent half-open probe must be blocked')

  // Failed probe immediately re-opens circuit and restarts cooldown
  const reopened = recordAiGenerationFailure(circuit, { kind: 'network', retryable: true }, 6300)
  assert(reopened.shouldStop && reopened.state === 'open', 'failed half-open probe re-opens circuit')
  assert(!canAttemptAiGeneration(circuit, 10000), 're-opened circuit enforces fresh cooldown')

  // Next half-open probe succeeds and closes circuit cleanly
  assert(canAttemptAiGeneration(circuit, 11300), 'next half-open probe admitted after fresh cooldown')
  recordAiGenerationSuccess(circuit)
  assert(getAiFailureCircuitState(circuit, 11400) === 'closed', 'successful probe restores closed state')
  assert(circuit.consecutiveFailures === 0, 'consecutiveFailures resets to zero')
}

function testFatalCircuitDoesNotAutoReopen(): void {
  const circuit = createAiFailureCircuit(2, { cooldownMs: 1000 })
  recordAiGenerationFailure(circuit, { kind: 'configuration' }, 1000)
  assert(getAiFailureCircuitState(circuit, 999999) === 'open', 'fatal errors stay permanently open until reset')
  assert(!canAttemptAiGeneration(circuit, 999999), 'fatal errors never admit half-open probes')
}

function assert(value: unknown, message: string): void {
  if (!value) {
    throw new Error(message)
  }
}

run()
console.log('AI failure circuit tests passed.')
