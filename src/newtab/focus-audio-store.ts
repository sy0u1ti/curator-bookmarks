import { useSyncExternalStore } from 'react'
import {
  AMBIENT_SOUND_PRESETS,
  createAmbientSoundEngine,
  DEFAULT_AMBIENT_SOUND_PREFS,
  type AmbientSoundEngine,
  type AmbientSoundPreset
} from './ambient-sound.js'

export interface NewtabFocusAudioSnapshot {
  playing: boolean
  soundLabel: string
  preset: AmbientSoundPreset
  volume: number
  error: string
}

const IDLE_SNAPSHOT: NewtabFocusAudioSnapshot = Object.freeze({
  playing: false,
  soundLabel: '',
  preset: DEFAULT_AMBIENT_SOUND_PREFS.preset,
  volume: DEFAULT_AMBIENT_SOUND_PREFS.volume,
  error: ''
})

let currentSnapshot: NewtabFocusAudioSnapshot = IDLE_SNAPSHOT
let muteHandler: (() => void) | null = null
let sharedEngine: AmbientSoundEngine | null = null
let currentError = ''
let unloadBound = false
const listeners = new Set<() => void>()

function getPresetLabel(preset: AmbientSoundPreset): string {
  return AMBIENT_SOUND_PRESETS.find((item) => item.id === preset)?.label ?? '专注声场'
}

function emitChange() {
  for (const listener of listeners) {
    listener()
  }
}

function syncSnapshotFromEngine(): void {
  const state = sharedEngine?.getState()
  const nextPlaying = Boolean(state?.playing)
  const nextPreset = state?.preset ?? currentSnapshot.preset
  const nextVolume = state?.volume ?? currentSnapshot.volume
  const nextLabel = nextPlaying ? getPresetLabel(nextPreset) : ''
  if (
    currentSnapshot.playing === nextPlaying &&
    currentSnapshot.soundLabel === nextLabel &&
    currentSnapshot.preset === nextPreset &&
    currentSnapshot.volume === nextVolume &&
    currentSnapshot.error === currentError
  ) {
    return
  }
  currentSnapshot = Object.freeze({
    playing: nextPlaying,
    soundLabel: nextLabel,
    preset: nextPreset,
    volume: nextVolume,
    error: currentError
  })
  emitChange()
}

function ensureSharedEngine(): AmbientSoundEngine {
  if (!sharedEngine) {
    sharedEngine = createAmbientSoundEngine({
      onStateChange: () => {
        syncSnapshotFromEngine()
      },
      onError: (message) => {
        currentError = message instanceof Error ? message.message : String(message || '专注声场播放失败')
        syncSnapshotFromEngine()
      }
    })
  }
  if (!unloadBound && typeof window !== 'undefined') {
    unloadBound = true
    window.addEventListener('beforeunload', () => {
      disposeSharedFocusAmbientAudio()
    })
  }
  return sharedEngine
}

export function startSharedFocusAmbientAudio(
  preset: AmbientSoundPreset,
  volume: number
): boolean {
  currentError = ''
  const engine = ensureSharedEngine()
  const started = engine.start(preset, volume)
  muteHandler = stopSharedFocusAmbientAudio
  syncSnapshotFromEngine()
  return started
}

export function stopSharedFocusAmbientAudio(): void {
  sharedEngine?.stop()
  syncSnapshotFromEngine()
}

export function setSharedFocusAmbientAudioPreset(preset: AmbientSoundPreset): void {
  if (sharedEngine?.getState().playing) {
    sharedEngine.setPreset(preset)
    syncSnapshotFromEngine()
  }
}

export function setSharedFocusAmbientAudioVolume(volume: number): void {
  if (sharedEngine) {
    sharedEngine.setVolume(volume)
    syncSnapshotFromEngine()
  }
}

export function isSharedFocusAmbientAudioPlaying(): boolean {
  return Boolean(sharedEngine?.getState().playing)
}

export function disposeSharedFocusAmbientAudio(): void {
  sharedEngine?.dispose()
  sharedEngine = null
  currentError = ''
  muteHandler = null
  if (currentSnapshot !== IDLE_SNAPSHOT) {
    currentSnapshot = IDLE_SNAPSHOT
    emitChange()
  }
}

export function publishNewtabFocusAudioState(
  snapshot: Pick<NewtabFocusAudioSnapshot, 'playing' | 'soundLabel'>,
  onMute: (() => void) | null
): void {
  const nextPlaying = Boolean(snapshot.playing)
  const nextSoundLabel = nextPlaying ? snapshot.soundLabel.trim() : ''
  muteHandler = onMute
  if (
    currentSnapshot.playing === nextPlaying &&
    currentSnapshot.soundLabel === nextSoundLabel
  ) {
    return
  }
  currentSnapshot = nextPlaying
    ? Object.freeze({
      ...currentSnapshot,
      playing: true,
      soundLabel: nextSoundLabel
    })
    : IDLE_SNAPSHOT
  emitChange()
}

export function resetNewtabFocusAudioState(): void {
  stopSharedFocusAmbientAudio()
  publishNewtabFocusAudioState(IDLE_SNAPSHOT, null)
}

export function requestMuteNewtabFocusAudio(): void {
  const activeMuteHandler = muteHandler
  if (activeMuteHandler) {
    activeMuteHandler()
    return
  }
  stopSharedFocusAmbientAudio()
}

export function subscribeNewtabFocusAudio(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getNewtabFocusAudioSnapshot(): NewtabFocusAudioSnapshot {
  return currentSnapshot
}

export function useNewtabFocusAudio(): NewtabFocusAudioSnapshot {
  return useSyncExternalStore(
    subscribeNewtabFocusAudio,
    getNewtabFocusAudioSnapshot,
    getNewtabFocusAudioSnapshot
  )
}
