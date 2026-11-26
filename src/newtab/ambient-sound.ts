import { getLocalStorage, setLocalStorage } from '../shared/storage.js'

export type AmbientSoundPreset = 'rain' | 'white' | 'wind' | 'deep'

export interface AmbientSoundPresetMeta {
  id: AmbientSoundPreset
  label: string
  description: string
}

export interface AmbientSoundPrefs {
  preset: AmbientSoundPreset
  volume: number
  syncWithPomodoro: boolean
}

export interface LoadAmbientSoundPrefsResult {
  prefs: AmbientSoundPrefs
  ok: boolean
  error?: string
}

export interface AudioParamLike {
  value: number
  setValueAtTime?: (value: number, startTime: number) => unknown
  linearRampToValueAtTime?: (value: number, endTime: number) => unknown
  cancelScheduledValues?: (cancelTime: number) => unknown
}

export interface AudioNodeLike {
  connect(destination: AudioNodeLike | AudioParamLike): unknown
  disconnect?: () => void
}

export interface AudioBufferLike {
  getChannelData: (channel: number) => Float32Array
}

export interface AudioBufferSourceNodeLike extends AudioNodeLike {
  buffer: AudioBufferLike | null
  loop: boolean
  start: (when?: number) => void
  stop: (when?: number) => void
}

export interface BiquadFilterNodeLike extends AudioNodeLike {
  type: BiquadFilterType
  frequency: AudioParamLike
  Q: AudioParamLike
  gain?: AudioParamLike
}

export interface GainNodeLike extends AudioNodeLike {
  gain: AudioParamLike
}

export interface OscillatorNodeLike extends AudioNodeLike {
  type: OscillatorType
  frequency: AudioParamLike
  start: (when?: number) => void
  stop: (when?: number) => void
}

export interface AudioContextLike {
  readonly sampleRate: number
  readonly currentTime: number
  readonly state?: AudioContextState | string
  readonly destination: AudioNodeLike
  createBuffer: (
    numberOfChannels: number,
    length: number,
    sampleRate: number
  ) => AudioBufferLike
  createBufferSource: () => AudioBufferSourceNodeLike
  createBiquadFilter: () => BiquadFilterNodeLike
  createGain: () => GainNodeLike
  createOscillator: () => OscillatorNodeLike
  resume?: () => Promise<void> | void
  suspend?: () => Promise<void> | void
  close?: () => Promise<void> | void
}

export interface AmbientSoundEngineState {
  playing: boolean
  preset: AmbientSoundPreset
  volume: number
  available: boolean
}

export interface CreateAmbientSoundEngineOptions {
  createAudioContext?: () => AudioContextLike | null
  onStateChange?: (playing: boolean) => void
  onError?: (error: unknown) => void
}

export interface AmbientSoundEngine {
  start: (preset?: AmbientSoundPreset, volume?: number) => boolean
  stop: () => void
  setPreset: (preset: AmbientSoundPreset) => void
  setVolume: (volume: number) => void
  getState: () => AmbientSoundEngineState
  dispose: () => void
}

type NoiseBufferKind = 'pink' | 'soft-white' | 'brown'

interface ActiveVoice {
  preset: AmbientSoundPreset
  source: AudioBufferSourceNodeLike
  voiceGain: GainNodeLike
  filters: BiquadFilterNodeLike[]
  lfoOscillator: OscillatorNodeLike | null
  lfoGain: GainNodeLike | null
  stopped: boolean
  disconnected: boolean
  cleanupTimer: ReturnType<typeof setTimeout> | null
}

export const AMBIENT_SOUND_PREFS_STORAGE_KEY = 'curatorNewtabAmbientSoundPrefs'
export const DEFAULT_AMBIENT_SOUND_VOLUME = 0.35

export const AMBIENT_SOUND_PRESETS: readonly AmbientSoundPresetMeta[] = [
  { id: 'rain', label: '雨声', description: '柔和粉红噪声模拟细雨' },
  { id: 'white', label: '轻白噪', description: '低通柔化的轻盈白噪' },
  { id: 'wind', label: '林风', description: '低频律动呼吸感的微风' },
  { id: 'deep', label: '深海', description: '温暖低沉的深海布朗噪' }
]

export const DEFAULT_AMBIENT_SOUND_PREFS: AmbientSoundPrefs = {
  preset: 'rain',
  volume: DEFAULT_AMBIENT_SOUND_VOLUME,
  syncWithPomodoro: false
}

const VALID_PRESET_SET = new Set<AmbientSoundPreset>(['rain', 'white', 'wind', 'deep'])
const DEFAULT_SAMPLE_RATE = 44100
const NOISE_BUFFER_SECONDS = 3
const NOISE_CHANNEL_COUNT = 2
const FADE_IN_SECONDS = 0.16
const FADE_OUT_SECONDS = 0.12
const VOLUME_RAMP_SECONDS = 0.05
const CLEANUP_DELAY_BUFFER_MS = 30

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasChromeLocalStorage(): boolean {
  return (
    typeof globalThis.chrome !== 'undefined' &&
    typeof globalThis.chrome?.storage?.local?.get === 'function' &&
    typeof globalThis.chrome?.storage?.local?.set === 'function'
  )
}

function isAmbientSoundPreset(value: unknown): value is AmbientSoundPreset {
  return typeof value === 'string' && VALID_PRESET_SET.has(value as AmbientSoundPreset)
}

function normalizeAmbientPreset(
  raw: unknown,
  fallback: AmbientSoundPreset = DEFAULT_AMBIENT_SOUND_PREFS.preset
): AmbientSoundPreset {
  return isAmbientSoundPreset(raw) ? raw : fallback
}

export function clampAmbientVolume(
  volume: unknown,
  fallback = DEFAULT_AMBIENT_SOUND_VOLUME
): number {
  const safeFallback =
    typeof fallback === 'number' && Number.isFinite(fallback)
      ? Math.min(1, Math.max(0, fallback))
      : DEFAULT_AMBIENT_SOUND_VOLUME
  if (typeof volume !== 'number' || !Number.isFinite(volume)) {
    return safeFallback
  }
  const clamped = Math.min(1, Math.max(0, volume))
  return clamped === 0 ? 0 : clamped
}

export function normalizeAmbientSoundPrefs(raw: unknown): AmbientSoundPrefs {
  if (!isPlainRecord(raw)) {
    return { ...DEFAULT_AMBIENT_SOUND_PREFS }
  }
  return {
    preset: normalizeAmbientPreset(raw.preset, DEFAULT_AMBIENT_SOUND_PREFS.preset),
    volume: clampAmbientVolume(raw.volume, DEFAULT_AMBIENT_SOUND_PREFS.volume),
    syncWithPomodoro:
      typeof raw.syncWithPomodoro === 'boolean'
        ? raw.syncWithPomodoro
        : DEFAULT_AMBIENT_SOUND_PREFS.syncWithPomodoro
  }
}

export async function loadAmbientSoundPrefsDetailed(): Promise<LoadAmbientSoundPrefsResult> {
  if (!hasChromeLocalStorage()) {
    return {
      prefs: { ...DEFAULT_AMBIENT_SOUND_PREFS },
      ok: true
    }
  }

  try {
    const stored = await getLocalStorage<Record<string, unknown>>(AMBIENT_SOUND_PREFS_STORAGE_KEY)
    return {
      prefs: normalizeAmbientSoundPrefs(stored[AMBIENT_SOUND_PREFS_STORAGE_KEY]),
      ok: true
    }
  } catch (error) {
    return {
      prefs: { ...DEFAULT_AMBIENT_SOUND_PREFS },
      ok: false,
      error:
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : '读取声场偏好失败，请重试。'
    }
  }
}

export async function loadAmbientSoundPrefs(): Promise<AmbientSoundPrefs> {
  const result = await loadAmbientSoundPrefsDetailed()
  return result.prefs
}

export async function saveAmbientSoundPrefs(
  prefs: Partial<AmbientSoundPrefs>
): Promise<AmbientSoundPrefs> {
  const normalized = normalizeAmbientSoundPrefs(prefs)
  if (!hasChromeLocalStorage()) {
    return normalized
  }

  await setLocalStorage({ [AMBIENT_SOUND_PREFS_STORAGE_KEY]: normalized })
  return normalized
}

function resolveDefaultAudioContextConstructor(): (new () => AudioContext) | null {
  const globalRecord = globalThis as Record<string, unknown>
  if (typeof globalRecord.AudioContext === 'function') {
    return globalRecord.AudioContext as new () => AudioContext
  }
  if (typeof globalRecord.webkitAudioContext === 'function') {
    return globalRecord.webkitAudioContext as new () => AudioContext
  }
  return null
}

function createDefaultAudioContext(): AudioContextLike | null {
  const AudioContextCtor = resolveDefaultAudioContextConstructor()
  if (!AudioContextCtor) {
    return null
  }
  try {
    return new AudioContextCtor() as unknown as AudioContextLike
  } catch {
    return null
  }
}

function rampAudioParam(
  param: AudioParamLike,
  targetValue: number,
  nowTime: number,
  durationSeconds: number,
  startFromValue?: number
): void {
  const safeTarget = Number.isFinite(targetValue) ? targetValue : 0
  if (
    typeof param.setValueAtTime === 'function' &&
    typeof param.linearRampToValueAtTime === 'function' &&
    durationSeconds > 0
  ) {
    if (typeof param.cancelScheduledValues === 'function') {
      param.cancelScheduledValues(nowTime)
    }
    const anchorValue =
      typeof startFromValue === 'number' && Number.isFinite(startFromValue)
        ? startFromValue
        : Number.isFinite(param.value)
          ? param.value
          : safeTarget
    param.setValueAtTime(anchorValue, nowTime)
    param.linearRampToValueAtTime(safeTarget, nowTime + durationSeconds)
    return
  }
  param.value = safeTarget
}

function setImmediateAudioParam(param: AudioParamLike, value: number, nowTime: number): void {
  if (typeof param.setValueAtTime === 'function') {
    param.setValueAtTime(value, nowTime)
  } else {
    param.value = value
  }
}

function fillNoiseChannel(channelData: Float32Array, kind: NoiseBufferKind): void {
  const totalSamples = channelData.length
  const fadeSamples = Math.min(256, Math.floor(totalSamples / 8))
  const totalGenerated = totalSamples + fadeSamples
  const tailSamples = new Float32Array(fadeSamples)

  let stageZero = 0
  let stageOne = 0
  let stageTwo = 0
  let stageThree = 0
  let stageFour = 0
  let stageFive = 0
  let stageSix = 0
  let brownState = 0

  for (let sampleIndex = 0; sampleIndex < totalGenerated; sampleIndex += 1) {
    const whiteSample = Math.random() * 2 - 1
    let outputSample = 0

    if (kind === 'brown') {
      brownState = (brownState + 0.02 * whiteSample) / 1.02
      outputSample = Math.max(-1, Math.min(1, brownState * 2.2))
    } else {
      stageZero = 0.99886 * stageZero + whiteSample * 0.0555179
      stageOne = 0.99332 * stageOne + whiteSample * 0.0750759
      stageTwo = 0.969 * stageTwo + whiteSample * 0.153852
      stageThree = 0.8665 * stageThree + whiteSample * 0.3104856
      stageFour = 0.55 * stageFour + whiteSample * 0.5329522
      stageFive = -0.7616 * stageFive - whiteSample * 0.016898
      const pinkSample =
        (stageZero +
          stageOne +
          stageTwo +
          stageThree +
          stageFour +
          stageFive +
          stageSix +
          whiteSample * 0.5362) *
        0.11
      stageSix = whiteSample * 0.115926

      if (kind === 'pink') {
        outputSample = Math.max(-1, Math.min(1, pinkSample))
      } else {
        outputSample = Math.max(-1, Math.min(1, whiteSample * 0.28 + pinkSample * 0.45))
      }
    }

    if (sampleIndex < totalSamples) {
      channelData[sampleIndex] = outputSample
    } else {
      tailSamples[sampleIndex - totalSamples] = outputSample
    }
  }

  for (let fadeIndex = 0; fadeIndex < fadeSamples; fadeIndex += 1) {
    const blendRatio = fadeIndex / fadeSamples
    channelData[fadeIndex] =
      channelData[fadeIndex] * blendRatio + tailSamples[fadeIndex] * (1 - blendRatio)
  }
}

function getNoiseKindForPreset(preset: AmbientSoundPreset): NoiseBufferKind {
  if (preset === 'deep') {
    return 'brown'
  }
  if (preset === 'white') {
    return 'soft-white'
  }
  return 'pink'
}

function safeDisconnectNode(node: AudioNodeLike | null | undefined): void {
  if (!node || typeof node.disconnect !== 'function') {
    return
  }
  try {
    node.disconnect()
  } catch {
    return
  }
}

function safeStopSource(
  node: AudioBufferSourceNodeLike | OscillatorNodeLike | null | undefined,
  when?: number
): void {
  if (!node || typeof node.stop !== 'function') {
    return
  }
  try {
    if (typeof when === 'number' && Number.isFinite(when)) {
      node.stop(when)
    } else {
      node.stop()
    }
  } catch {
    return
  }
}

function disconnectVoiceNodes(voice: ActiveVoice): void {
  if (voice.cleanupTimer !== null) {
    clearTimeout(voice.cleanupTimer)
    voice.cleanupTimer = null
  }
  if (voice.disconnected) {
    return
  }
  voice.disconnected = true
  safeDisconnectNode(voice.lfoOscillator)
  safeDisconnectNode(voice.lfoGain)
  safeDisconnectNode(voice.source)
  for (const filterNode of voice.filters) {
    safeDisconnectNode(filterNode)
  }
  safeDisconnectNode(voice.voiceGain)
}

export function createAmbientSoundEngine(
  options: CreateAmbientSoundEngineOptions = {}
): AmbientSoundEngine {
  const customFactory = options.createAudioContext
  let context: AudioContextLike | null = null
  let masterGain: GainNodeLike | null = null
  let activeVoice: ActiveVoice | null = null
  const fadingVoices = new Set<ActiveVoice>()
  const bufferCache = new Map<NoiseBufferKind, AudioBufferLike>()

  let currentPreset: AmbientSoundPreset = DEFAULT_AMBIENT_SOUND_PREFS.preset
  let currentVolume = DEFAULT_AMBIENT_SOUND_PREFS.volume
  let isPlaying = false
  let isAvailable = Boolean(customFactory || resolveDefaultAudioContextConstructor())
  let isDisposed = false
  let playbackSessionId = 0

  const notifyStateChange = (playing: boolean): void => {
    if (typeof options.onStateChange !== 'function') {
      return
    }
    try {
      options.onStateChange(playing)
    } catch {
      return
    }
  }

  const notifyError = (error: unknown): void => {
    if (typeof options.onError !== 'function') {
      return
    }
    try {
      options.onError(error)
    } catch {
      return
    }
  }

  const ensureAudioContext = (): AudioContextLike | null => {
    if (isDisposed) {
      return null
    }
    if (context) {
      return context
    }
    let created: AudioContextLike | null = null
    try {
      created = customFactory ? customFactory() : createDefaultAudioContext()
    } catch {
      created = null
    }
    if (!created) {
      isAvailable = false
      return null
    }
    context = created
    isAvailable = true
    masterGain = context.createGain()
    const nowTime = Number.isFinite(context.currentTime) ? context.currentTime : 0
    setImmediateAudioParam(masterGain.gain, currentVolume, nowTime)
    masterGain.connect(context.destination)
    return context
  }

  const getOrCreateNoiseBuffer = (
    audioContext: AudioContextLike,
    kind: NoiseBufferKind
  ): AudioBufferLike => {
    const cached = bufferCache.get(kind)
    if (cached) {
      return cached
    }
    const sampleRate =
      typeof audioContext.sampleRate === 'number' &&
      Number.isFinite(audioContext.sampleRate) &&
      audioContext.sampleRate > 0
        ? audioContext.sampleRate
        : DEFAULT_SAMPLE_RATE
    const frameLength = Math.max(16, Math.round(sampleRate * NOISE_BUFFER_SECONDS))
    const buffer = audioContext.createBuffer(NOISE_CHANNEL_COUNT, frameLength, sampleRate)
    for (let channelIndex = 0; channelIndex < NOISE_CHANNEL_COUNT; channelIndex += 1) {
      const channelData = buffer.getChannelData(channelIndex)
      fillNoiseChannel(channelData, kind)
    }
    bufferCache.set(kind, buffer)
    return buffer
  }

  const buildAndStartVoice = (
    audioContext: AudioContextLike,
    outputGain: GainNodeLike,
    preset: AmbientSoundPreset
  ): ActiveVoice => {
    const nowTime = Number.isFinite(audioContext.currentTime) ? audioContext.currentTime : 0
    const source = audioContext.createBufferSource()
    source.buffer = getOrCreateNoiseBuffer(audioContext, getNoiseKindForPreset(preset))
    source.loop = true

    const voiceGain = audioContext.createGain()
    const filters: BiquadFilterNodeLike[] = []
    let lfoOscillator: OscillatorNodeLike | null = null
    let lfoGain: GainNodeLike | null = null
    let presetGainTarget = 0.85

    if (preset === 'rain') {
      const bandpassFilter = audioContext.createBiquadFilter()
      bandpassFilter.type = 'bandpass'
      setImmediateAudioParam(bandpassFilter.frequency, 920, nowTime)
      setImmediateAudioParam(bandpassFilter.Q, 0.55, nowTime)

      const lowpassFilter = audioContext.createBiquadFilter()
      lowpassFilter.type = 'lowpass'
      setImmediateAudioParam(lowpassFilter.frequency, 2600, nowTime)
      setImmediateAudioParam(lowpassFilter.Q, 0.7, nowTime)

      source.connect(bandpassFilter)
      bandpassFilter.connect(lowpassFilter)
      lowpassFilter.connect(voiceGain)
      filters.push(bandpassFilter, lowpassFilter)
      presetGainTarget = 0.9
    } else if (preset === 'white') {
      const lowpassFilter = audioContext.createBiquadFilter()
      lowpassFilter.type = 'lowpass'
      setImmediateAudioParam(lowpassFilter.frequency, 4500, nowTime)
      setImmediateAudioParam(lowpassFilter.Q, 0.7, nowTime)

      source.connect(lowpassFilter)
      lowpassFilter.connect(voiceGain)
      filters.push(lowpassFilter)
      presetGainTarget = 0.55
    } else if (preset === 'wind') {
      const bandpassFilter = audioContext.createBiquadFilter()
      bandpassFilter.type = 'bandpass'
      setImmediateAudioParam(bandpassFilter.frequency, 460, nowTime)
      setImmediateAudioParam(bandpassFilter.Q, 1.4, nowTime)

      lfoOscillator = audioContext.createOscillator()
      lfoOscillator.type = 'sine'
      setImmediateAudioParam(lfoOscillator.frequency, 0.12, nowTime)

      lfoGain = audioContext.createGain()
      setImmediateAudioParam(lfoGain.gain, 210, nowTime)

      lfoOscillator.connect(lfoGain)
      lfoGain.connect(bandpassFilter.frequency)

      source.connect(bandpassFilter)
      bandpassFilter.connect(voiceGain)
      filters.push(bandpassFilter)
      presetGainTarget = 0.92
    } else {
      const lowpassFilter = audioContext.createBiquadFilter()
      lowpassFilter.type = 'lowpass'
      setImmediateAudioParam(lowpassFilter.frequency, 260, nowTime)
      setImmediateAudioParam(lowpassFilter.Q, 0.8, nowTime)

      source.connect(lowpassFilter)
      lowpassFilter.connect(voiceGain)
      filters.push(lowpassFilter)
      presetGainTarget = 1
    }

    voiceGain.connect(outputGain)
    rampAudioParam(voiceGain.gain, presetGainTarget, nowTime, FADE_IN_SECONDS, 0)

    source.start(nowTime)
    if (lfoOscillator) {
      lfoOscillator.start(nowTime)
    }

    return {
      preset,
      source,
      voiceGain,
      filters,
      lfoOscillator,
      lfoGain,
      stopped: false,
      disconnected: false,
      cleanupTimer: null
    }
  }

  const releaseVoice = (voice: ActiveVoice, immediate: boolean): void => {
    const nowTime = context && Number.isFinite(context.currentTime) ? context.currentTime : 0
    if (immediate) {
      if (!voice.stopped) {
        voice.stopped = true
        safeStopSource(voice.source)
        safeStopSource(voice.lfoOscillator)
      }
      fadingVoices.delete(voice)
      disconnectVoiceNodes(voice)
      return
    }

    if (!voice.stopped) {
      voice.stopped = true
      const stopTime = nowTime + FADE_OUT_SECONDS
      rampAudioParam(voice.voiceGain.gain, 0, nowTime, FADE_OUT_SECONDS)
      safeStopSource(voice.source, stopTime)
      safeStopSource(voice.lfoOscillator, stopTime)
    }

    fadingVoices.add(voice)
    const cleanupDelayMs = Math.ceil(FADE_OUT_SECONDS * 1000) + CLEANUP_DELAY_BUFFER_MS
    const cleanupTimer = setTimeout(() => {
      fadingVoices.delete(voice)
      disconnectVoiceNodes(voice)
    }, cleanupDelayMs)
    if (typeof cleanupTimer === 'object' && cleanupTimer !== null && 'unref' in cleanupTimer) {
      ;(cleanupTimer as { unref?: () => void }).unref?.()
    }
    voice.cleanupTimer = cleanupTimer
  }

  const start = (preset?: AmbientSoundPreset, volume?: number): boolean => {
    if (isDisposed) {
      return false
    }
    if (preset !== undefined) {
      currentPreset = normalizeAmbientPreset(preset, currentPreset)
    }
    if (volume !== undefined) {
      currentVolume = clampAmbientVolume(volume, currentVolume)
    }

    const audioContext = ensureAudioContext()
    if (!audioContext || !masterGain) {
      const wasPlaying = isPlaying
      isPlaying = false
      if (wasPlaying) {
        notifyStateChange(false)
      }
      return false
    }

    let resumePromise: Promise<void> | null = null
    if (audioContext.state === 'suspended' && typeof audioContext.resume === 'function') {
      try {
        const resumeResult = audioContext.resume()
        if (
          resumeResult !== undefined &&
          resumeResult !== null &&
          typeof (resumeResult as PromiseLike<void>).then === 'function'
        ) {
          resumePromise = Promise.resolve(resumeResult)
        }
      } catch (error) {
        playbackSessionId += 1
        isPlaying = false
        if (activeVoice) {
          const voiceToRollback = activeVoice
          activeVoice = null
          releaseVoice(voiceToRollback, true)
        }
        notifyStateChange(false)
        notifyError(error)
        return false
      }
    }

    const nowTime = Number.isFinite(audioContext.currentTime) ? audioContext.currentTime : 0
    rampAudioParam(masterGain.gain, currentVolume, nowTime, VOLUME_RAMP_SECONDS)

    const wasPlaying = isPlaying
    if (!(isPlaying && activeVoice && activeVoice.preset === currentPreset)) {
      if (activeVoice) {
        releaseVoice(activeVoice, false)
        activeVoice = null
      }
      activeVoice = buildAndStartVoice(audioContext, masterGain, currentPreset)
      isPlaying = true
    }

    playbackSessionId += 1
    const sessionId = playbackSessionId

    if (!wasPlaying && isPlaying) {
      notifyStateChange(true)
    }

    if (resumePromise) {
      void resumePromise.catch((error) => {
        if (isDisposed || sessionId !== playbackSessionId) {
          return
        }
        const stillPlaying = isPlaying
        isPlaying = false
        if (activeVoice) {
          const voiceToRollback = activeVoice
          activeVoice = null
          releaseVoice(voiceToRollback, true)
        }
        if (stillPlaying) {
          notifyStateChange(false)
        }
        notifyError(error)
      })
    }

    return true
  }

  const stop = (): void => {
    playbackSessionId += 1
    if (!isPlaying && !activeVoice) {
      return
    }
    const wasPlaying = isPlaying
    isPlaying = false
    if (activeVoice) {
      const voiceToStop = activeVoice
      activeVoice = null
      releaseVoice(voiceToStop, false)
    }
    if (wasPlaying) {
      notifyStateChange(false)
    }
    if (context && typeof context.suspend === 'function' && context.state !== 'closed') {
      try {
        const suspendResult = context.suspend()
        if (
          suspendResult !== undefined &&
          suspendResult !== null &&
          typeof (suspendResult as PromiseLike<void>).then === 'function'
        ) {
          void Promise.resolve(suspendResult).catch(() => undefined)
        }
      } catch {
      }
    }
  }

  const setPreset = (preset: AmbientSoundPreset): void => {
    if (isDisposed) {
      return
    }
    const nextPreset = normalizeAmbientPreset(preset, currentPreset)
    const presetChanged = nextPreset !== currentPreset
    currentPreset = nextPreset
    if (!isPlaying || !presetChanged) {
      return
    }
    const audioContext = ensureAudioContext()
    if (!audioContext || !masterGain) {
      return
    }
    if (activeVoice) {
      releaseVoice(activeVoice, false)
      activeVoice = null
    }
    activeVoice = buildAndStartVoice(audioContext, masterGain, currentPreset)
  }

  const setVolume = (volume: number): void => {
    currentVolume = clampAmbientVolume(volume, currentVolume)
    if (isDisposed || !context || !masterGain) {
      return
    }
    const nowTime = Number.isFinite(context.currentTime) ? context.currentTime : 0
    rampAudioParam(masterGain.gain, currentVolume, nowTime, VOLUME_RAMP_SECONDS)
  }

  const getState = (): AmbientSoundEngineState => ({
    playing: isPlaying,
    preset: currentPreset,
    volume: currentVolume,
    available: isAvailable && !isDisposed
  })

  const dispose = (): void => {
    if (isDisposed) {
      return
    }
    playbackSessionId += 1
    const wasPlaying = isPlaying
    isDisposed = true
    isPlaying = false

    if (activeVoice) {
      const voiceToDispose = activeVoice
      activeVoice = null
      releaseVoice(voiceToDispose, true)
    }

    for (const pendingVoice of [...fadingVoices]) {
      releaseVoice(pendingVoice, true)
    }
    fadingVoices.clear()

    safeDisconnectNode(masterGain)
    masterGain = null
    bufferCache.clear()

    if (context && typeof context.close === 'function') {
      try {
        void Promise.resolve(context.close()).catch(() => undefined)
      } catch {
        context = null
      }
    }
    context = null
    if (wasPlaying) {
      notifyStateChange(false)
    }
  }

  return {
    start,
    stop,
    setPreset,
    setVolume,
    getState,
    dispose
  }
}
