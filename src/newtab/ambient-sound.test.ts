import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import {
  AMBIENT_SOUND_PRESETS,
  AMBIENT_SOUND_PREFS_STORAGE_KEY,
  DEFAULT_AMBIENT_SOUND_PREFS,
  DEFAULT_AMBIENT_SOUND_VOLUME,
  clampAmbientVolume,
  createAmbientSoundEngine,
  loadAmbientSoundPrefs,
  loadAmbientSoundPrefsDetailed,
  normalizeAmbientSoundPrefs,
  saveAmbientSoundPrefs,
  type AudioBufferLike,
  type AudioBufferSourceNodeLike,
  type AudioContextLike,
  type AudioNodeLike,
  type AudioParamLike,
  type BiquadFilterNodeLike,
  type GainNodeLike,
  type OscillatorNodeLike
} from './ambient-sound.js'

const originalChromeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'chrome')

function restoreChromeGlobal(): void {
  if (originalChromeDescriptor) {
    Object.defineProperty(globalThis, 'chrome', originalChromeDescriptor)
  } else {
    Reflect.deleteProperty(globalThis, 'chrome')
  }
}

function installMockChromeStorage(
  initialStore: Record<string, unknown> = {},
  options: { failGet?: boolean } = {}
): Record<string, unknown> {
  const store: Record<string, unknown> = { ...initialStore }
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: {
        get lastError() {
          return options.failGet ? { message: 'storage read error' } : undefined
        }
      },
      storage: {
        local: {
          get: (
            keys: string | string[] | Record<string, unknown> | null,
            callback: (items: Record<string, unknown>) => void
          ) => {
            if (typeof keys === 'string') {
              callback(Object.hasOwn(store, keys) ? { [keys]: structuredClone(store[keys]) } : {})
              return
            }
            callback(structuredClone(store))
          },
          set: (payload: Record<string, unknown>, callback: () => void) => {
            for (const [entryKey, entryValue] of Object.entries(payload)) {
              store[entryKey] = structuredClone(entryValue)
            }
            callback()
          }
        }
      }
    }
  })
  return store
}

interface MockAudioParam extends AudioParamLike {
  setCalls: Array<{ value: number; time: number }>
  rampCalls: Array<{ value: number; time: number }>
  cancelCalls: number[]
}

interface MockSourceRecord {
  node: AudioBufferSourceNodeLike
  started: boolean
  stopped: boolean
  disconnected: boolean
  connections: Array<AudioNodeLike | AudioParamLike>
}

interface MockFilterRecord {
  node: BiquadFilterNodeLike
  disconnected: boolean
  connections: Array<AudioNodeLike | AudioParamLike>
}

interface MockGainRecord {
  node: GainNodeLike
  param: MockAudioParam
  disconnected: boolean
  connections: Array<AudioNodeLike | AudioParamLike>
}

interface MockOscillatorRecord {
  node: OscillatorNodeLike
  frequencyParam: MockAudioParam
  started: boolean
  stopped: boolean
  disconnected: boolean
  connections: Array<AudioNodeLike | AudioParamLike>
}

function createMockAudioParam(initialValue: number, supportRamps = true): MockAudioParam {
  const setCalls: Array<{ value: number; time: number }> = []
  const rampCalls: Array<{ value: number; time: number }> = []
  const cancelCalls: number[] = []
  const param: MockAudioParam = {
    value: initialValue,
    setCalls,
    rampCalls,
    cancelCalls
  }
  if (supportRamps) {
    param.setValueAtTime = (value: number, startTime: number) => {
      param.value = value
      setCalls.push({ value, time: startTime })
    }
    param.linearRampToValueAtTime = (value: number, endTime: number) => {
      param.value = value
      rampCalls.push({ value, time: endTime })
    }
    param.cancelScheduledValues = (cancelTime: number) => {
      cancelCalls.push(cancelTime)
    }
  }
  return param
}

function createMockAudioContext(options: {
  initialState?: AudioContextState
  supportRamps?: boolean
  sampleRate?: number
  resumeImpl?: () => Promise<void> | void
  suspendImpl?: () => Promise<void> | void
} = {}) {
  const supportRamps = options.supportRamps ?? true
  const sources: MockSourceRecord[] = []
  const filters: MockFilterRecord[] = []
  const gains: MockGainRecord[] = []
  const oscillators: MockOscillatorRecord[] = []
  const buffers: Array<{ channels: Float32Array[]; sampleRate: number }> = []
  let resumeCount = 0
  let suspendCount = 0
  let closeCount = 0
  let currentState: AudioContextState = options.initialState ?? 'running'

  const destination: AudioNodeLike = {
    connect: () => destination
  }

  const context: AudioContextLike = {
    sampleRate: options.sampleRate ?? 8000,
    currentTime: 1.5,
    get state() {
      return currentState
    },
    destination,
    createBuffer: (numberOfChannels: number, length: number, sampleRate: number): AudioBufferLike => {
      const channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length))
      buffers.push({ channels, sampleRate })
      return {
        getChannelData: (channel: number) => channels[channel]
      }
    },
    createBufferSource: (): AudioBufferSourceNodeLike => {
      const record: MockSourceRecord = {
        node: null as unknown as AudioBufferSourceNodeLike,
        started: false,
        stopped: false,
        disconnected: false,
        connections: []
      }
      const node: AudioBufferSourceNodeLike = {
        buffer: null,
        loop: false,
        connect: (target) => {
          record.connections.push(target)
          return target
        },
        disconnect: () => {
          record.disconnected = true
        },
        start: () => {
          record.started = true
        },
        stop: () => {
          record.stopped = true
        }
      }
      record.node = node
      sources.push(record)
      return node
    },
    createBiquadFilter: (): BiquadFilterNodeLike => {
      const record: MockFilterRecord = {
        node: null as unknown as BiquadFilterNodeLike,
        disconnected: false,
        connections: []
      }
      const node: BiquadFilterNodeLike = {
        type: 'lowpass',
        frequency: createMockAudioParam(350, supportRamps),
        Q: createMockAudioParam(1, supportRamps),
        connect: (target) => {
          record.connections.push(target)
          return target
        },
        disconnect: () => {
          record.disconnected = true
        }
      }
      record.node = node
      filters.push(record)
      return node
    },
    createGain: (): GainNodeLike => {
      const param = createMockAudioParam(1, supportRamps)
      const record: MockGainRecord = {
        node: null as unknown as GainNodeLike,
        param,
        disconnected: false,
        connections: []
      }
      const node: GainNodeLike = {
        gain: param,
        connect: (target) => {
          record.connections.push(target)
          return target
        },
        disconnect: () => {
          record.disconnected = true
        }
      }
      record.node = node
      gains.push(record)
      return node
    },
    createOscillator: (): OscillatorNodeLike => {
      const frequencyParam = createMockAudioParam(440, supportRamps)
      const record: MockOscillatorRecord = {
        node: null as unknown as OscillatorNodeLike,
        frequencyParam,
        started: false,
        stopped: false,
        disconnected: false,
        connections: []
      }
      const node: OscillatorNodeLike = {
        type: 'sine',
        frequency: frequencyParam,
        connect: (target) => {
          record.connections.push(target)
          return target
        },
        disconnect: () => {
          record.disconnected = true
        },
        start: () => {
          record.started = true
        },
        stop: () => {
          record.stopped = true
        }
      }
      record.node = node
      oscillators.push(record)
      return node
    },
    resume: () => {
      resumeCount += 1
      if (options.resumeImpl) {
        return options.resumeImpl()
      }
      currentState = 'running'
      return Promise.resolve()
    },
    suspend: () => {
      suspendCount += 1
      if (options.suspendImpl) {
        return options.suspendImpl()
      }
      currentState = 'suspended'
      return Promise.resolve()
    },
    close: () => {
      closeCount += 1
      currentState = 'closed'
      return Promise.resolve()
    }
  }

  return {
    context,
    sources,
    filters,
    gains,
    oscillators,
    buffers,
    getResumeCount: () => resumeCount,
    getSuspendCount: () => suspendCount,
    getCloseCount: () => closeCount
  }
}

afterEach(() => {
  restoreChromeGlobal()
})

describe('ambient sound preferences and helpers', () => {
  test('clamps ambient volume and normalizes malformed preferences safely', () => {
    assert.equal(AMBIENT_SOUND_PREFS_STORAGE_KEY, 'curatorNewtabAmbientSoundPrefs')
    assert.equal(DEFAULT_AMBIENT_SOUND_VOLUME, 0.35)
    assert.deepEqual(
      AMBIENT_SOUND_PRESETS.map((preset) => [preset.id, preset.label]),
      [
        ['rain', '雨声'],
        ['white', '轻白噪'],
        ['wind', '林风'],
        ['deep', '深海']
      ]
    )

    assert.equal(clampAmbientVolume(-0.4), 0)
    assert.equal(clampAmbientVolume(-0), 0)
    assert.equal(clampAmbientVolume(0.5), 0.5)
    assert.equal(clampAmbientVolume(2.5), 1)
    assert.equal(clampAmbientVolume(Number.NaN), DEFAULT_AMBIENT_SOUND_VOLUME)
    assert.equal(clampAmbientVolume(Number.POSITIVE_INFINITY, 0.6), 0.6)
    assert.equal(clampAmbientVolume('0.8', 0.25), 0.25)

    assert.deepEqual(normalizeAmbientSoundPrefs(null), DEFAULT_AMBIENT_SOUND_PREFS)
    assert.deepEqual(normalizeAmbientSoundPrefs('invalid'), DEFAULT_AMBIENT_SOUND_PREFS)
    assert.deepEqual(
      normalizeAmbientSoundPrefs({
        preset: 'unknown',
        volume: 1.5,
        syncWithPomodoro: 'yes'
      }),
      {
        preset: 'rain',
        volume: 1,
        syncWithPomodoro: false
      }
    )
    assert.deepEqual(
      normalizeAmbientSoundPrefs({
        preset: 'wind',
        volume: 0.42,
        syncWithPomodoro: true
      }),
      {
        preset: 'wind',
        volume: 0.42,
        syncWithPomodoro: true
      }
    )
  })

  test('loads and saves ambient sound prefs with or without chrome.storage', async () => {
    Reflect.deleteProperty(globalThis, 'chrome')
    assert.deepEqual(await loadAmbientSoundPrefs(), DEFAULT_AMBIENT_SOUND_PREFS)
    assert.deepEqual(
      await saveAmbientSoundPrefs({ preset: 'deep', volume: 0.8, syncWithPomodoro: true }),
      { preset: 'deep', volume: 0.8, syncWithPomodoro: true }
    )

    const store = installMockChromeStorage()
    await saveAmbientSoundPrefs({ preset: 'wind', volume: 0.25, syncWithPomodoro: true })
    assert.deepEqual(store[AMBIENT_SOUND_PREFS_STORAGE_KEY], {
      preset: 'wind',
      volume: 0.25,
      syncWithPomodoro: true
    })
    assert.deepEqual(await loadAmbientSoundPrefs(), {
      preset: 'wind',
      volume: 0.25,
      syncWithPomodoro: true
    })

    installMockChromeStorage({}, { failGet: true })
    assert.deepEqual(await loadAmbientSoundPrefs(), DEFAULT_AMBIENT_SOUND_PREFS)
  })

  test('loadAmbientSoundPrefsDetailed reports ok status on success and failure', async () => {
    Reflect.deleteProperty(globalThis, 'chrome')
    const noStorageResult = await loadAmbientSoundPrefsDetailed()
    assert.equal(noStorageResult.ok, true)
    assert.deepEqual(noStorageResult.prefs, DEFAULT_AMBIENT_SOUND_PREFS)

    installMockChromeStorage({
      [AMBIENT_SOUND_PREFS_STORAGE_KEY]: {
        preset: 'deep',
        volume: 0.62,
        syncWithPomodoro: true
      }
    })
    const loadedResult = await loadAmbientSoundPrefsDetailed()
    assert.equal(loadedResult.ok, true)
    assert.deepEqual(loadedResult.prefs, {
      preset: 'deep',
      volume: 0.62,
      syncWithPomodoro: true
    })

    installMockChromeStorage({}, { failGet: true })
    const failedResult = await loadAmbientSoundPrefsDetailed()
    assert.equal(failedResult.ok, false)
    assert.deepEqual(failedResult.prefs, DEFAULT_AMBIENT_SOUND_PREFS)
    assert.equal(failedResult.error, 'storage read error')
  })
})

describe('ambient sound Web Audio engine', () => {
  test('manages start, preset switching, wind LFO cleanup, volume ramps, stop, and dispose', () => {
    const mock = createMockAudioContext({ initialState: 'suspended' })
    const engine = createAmbientSoundEngine({
      createAudioContext: () => mock.context
    })

    assert.deepEqual(engine.getState(), {
      playing: false,
      preset: 'rain',
      volume: DEFAULT_AMBIENT_SOUND_VOLUME,
      available: true
    })

    assert.equal(engine.start('rain', 0.4), true)
    assert.equal(mock.getResumeCount(), 1)
    assert.equal(mock.sources.length, 1)
    assert.equal(mock.sources[0].started, true)
    assert.equal(mock.sources[0].node.loop, true)
    assert.equal(mock.filters.length, 2)
    assert.equal(mock.filters[0].node.type, 'bandpass')
    assert.equal(mock.filters[1].node.type, 'lowpass')
    assert.ok(mock.gains[0].param.rampCalls.length > 0)
    assert.ok(mock.buffers[0].channels[0].some((sample) => sample !== 0))
    assert.deepEqual(engine.getState(), {
      playing: true,
      preset: 'rain',
      volume: 0.4,
      available: true
    })

    engine.setPreset('wind')
    assert.equal(mock.sources[0].stopped, true)
    assert.equal(mock.sources.length, 2)
    assert.equal(mock.sources[1].started, true)
    assert.equal(mock.oscillators.length, 1)
    assert.equal(mock.oscillators[0].node.type, 'sine')
    assert.equal(mock.oscillators[0].frequencyParam.value, 0.12)
    assert.equal(mock.oscillators[0].started, true)
    assert.equal(mock.oscillators[0].stopped, false)
    assert.equal(engine.getState().preset, 'wind')

    engine.setVolume(0.75)
    assert.equal(engine.getState().volume, 0.75)
    assert.equal(mock.gains[0].param.value, 0.75)

    engine.setPreset('white')
    assert.equal(mock.sources[1].stopped, true)
    assert.equal(mock.oscillators[0].stopped, true)
    assert.equal(mock.filters[mock.filters.length - 1].node.type, 'lowpass')
    assert.equal(mock.filters[mock.filters.length - 1].node.frequency.value, 4500)

    engine.setPreset('deep')
    assert.equal(mock.filters[mock.filters.length - 1].node.type, 'lowpass')
    assert.equal(mock.filters[mock.filters.length - 1].node.frequency.value, 260)

    engine.stop()
    assert.equal(engine.getState().playing, false)
    assert.equal(mock.sources[mock.sources.length - 1].stopped, true)
    assert.equal(mock.getSuspendCount(), 1)
    assert.equal(mock.context.state, 'suspended')

    engine.setPreset('wind')
    assert.equal(engine.getState().playing, false)
    assert.equal(engine.getState().preset, 'wind')

    assert.equal(engine.start(), true)
    assert.equal(mock.getResumeCount(), 2)
    assert.equal(mock.context.state, 'running')
    assert.equal(mock.oscillators.length, 2)
    assert.equal(mock.oscillators[1].started, true)

    engine.dispose()
    assert.equal(mock.getCloseCount(), 1)
    assert.equal(engine.getState().playing, false)
    assert.equal(engine.getState().available, false)
    assert.ok(mock.sources.every((entry) => entry.stopped && entry.disconnected))
    assert.ok(mock.oscillators.every((entry) => entry.stopped && entry.disconnected))
    assert.ok(mock.filters.every((entry) => entry.disconnected))
    assert.ok(mock.gains.every((entry) => entry.disconnected))
    assert.equal(engine.start('rain', 0.5), false)
  })

  test('falls back to direct AudioParam.value updates when linearRampToValueAtTime is absent', () => {
    const mock = createMockAudioContext({ supportRamps: false })
    const engine = createAmbientSoundEngine({
      createAudioContext: () => mock.context
    })

    assert.equal(engine.start('rain', 0.3), true)
    assert.equal(mock.gains[0].param.value, 0.3)
    engine.setVolume(0.6)
    assert.equal(mock.gains[0].param.value, 0.6)
    engine.stop()
    engine.dispose()
    assert.equal(mock.getCloseCount(), 1)
  })

  test('handles unavailable AudioContext gracefully without throwing', () => {
    const engineWithNullFactory = createAmbientSoundEngine({
      createAudioContext: () => null
    })

    assert.equal(engineWithNullFactory.start('rain', 0.5), false)
    assert.deepEqual(engineWithNullFactory.getState(), {
      playing: false,
      preset: 'rain',
      volume: 0.5,
      available: false
    })
    engineWithNullFactory.setPreset('wind')
    engineWithNullFactory.setVolume(0.2)
    engineWithNullFactory.stop()
    engineWithNullFactory.dispose()
    assert.equal(engineWithNullFactory.getState().preset, 'wind')
    assert.equal(engineWithNullFactory.getState().volume, 0.2)

    const defaultEngine = createAmbientSoundEngine()
    assert.equal(defaultEngine.start('deep', 0.4), false)
    assert.equal(defaultEngine.getState().playing, false)
    defaultEngine.stop()
    defaultEngine.dispose()
  })

  test('rolls back playing state and active voice when AudioContext.resume rejects', async () => {
    const autoplayError = new Error('autoplay blocked')
    const stateChanges: boolean[] = []
    const errors: unknown[] = []
    const mock = createMockAudioContext({
      initialState: 'suspended',
      resumeImpl: () => Promise.reject(autoplayError)
    })
    const engine = createAmbientSoundEngine({
      createAudioContext: () => mock.context,
      onStateChange: (playing) => stateChanges.push(playing),
      onError: (error) => errors.push(error)
    })

    assert.equal(engine.start('wind', 0.45), true)
    assert.equal(engine.getState().playing, true)
    assert.deepEqual(stateChanges, [true])

    await new Promise((resolve) => setTimeout(resolve, 0))

    assert.equal(engine.getState().playing, false)
    assert.deepEqual(stateChanges, [true, false])
    assert.deepEqual(errors, [autoplayError])
    assert.equal(mock.sources.length, 1)
    assert.equal(mock.sources[0].stopped, true)
    assert.equal(mock.sources[0].disconnected, true)
    assert.equal(mock.oscillators.length, 1)
    assert.equal(mock.oscillators[0].stopped, true)
    assert.equal(mock.oscillators[0].disconnected, true)

    engine.dispose()
  })

  test('ignores stale AudioContext.resume rejection after a newer start session succeeds', async () => {
    let rejectFirstResume: ((reason?: unknown) => void) | null = null
    let attempt = 0
    const stateChanges: boolean[] = []
    const mock = createMockAudioContext({
      initialState: 'suspended',
      resumeImpl: () => {
        attempt += 1
        if (attempt === 1) {
          return new Promise<void>((_resolve, reject) => {
            rejectFirstResume = reject
          })
        }
        return Promise.resolve()
      }
    })
    const engine = createAmbientSoundEngine({
      createAudioContext: () => mock.context,
      onStateChange: (playing) => stateChanges.push(playing)
    })

    assert.equal(engine.start('rain', 0.4), true)
    engine.stop()
    assert.equal(engine.start('deep', 0.5), true)

    rejectFirstResume?.(new Error('stale rejection'))
    await new Promise((resolve) => setTimeout(resolve, 0))

    assert.equal(engine.getState().playing, true)
    assert.equal(engine.getState().preset, 'deep')
    assert.deepEqual(stateChanges, [true, false, true])

    engine.dispose()
  })

  test('suspends AudioContext on stop and swallows suspend rejection cleanly', async () => {
    const mock = createMockAudioContext({
      suspendImpl: () => Promise.reject(new Error('suspend rejected'))
    })
    const engine = createAmbientSoundEngine({
      createAudioContext: () => mock.context
    })

    assert.equal(engine.start('rain', 0.4), true)
    engine.stop()
    assert.equal(mock.getSuspendCount(), 1)
    assert.equal(engine.getState().playing, false)

    engine.stop()
    assert.equal(mock.getSuspendCount(), 1)

    await new Promise((resolve) => setTimeout(resolve, 0))
    engine.dispose()
  })
})
