import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent
} from 'react'
import { Button } from '../../ui/base/Button'
import { Checkbox } from '../../ui/base/Checkbox'
import { Input } from '../../ui/base/Input'
import { Popover } from '../../ui/base/Popover'
import { SliderControl } from '../../ui/base/Slider'
import { TabsIndicator, TabsList, TabsRoot, TabsTab } from '../../ui/base/Tabs'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { useListExit } from '../../ui/motion/useListExit'
import { useDirectionalPanelEntrance } from '../../ui/motion/useTabSlideDirection'
import {
  AMBIENT_SOUND_PRESETS,
  AMBIENT_SOUND_PREFS_STORAGE_KEY,
  DEFAULT_AMBIENT_SOUND_PREFS,
  loadAmbientSoundPrefsDetailed,
  normalizeAmbientSoundPrefs,
  saveAmbientSoundPrefs,
  type AmbientSoundPrefs,
  type AmbientSoundPreset
} from '../ambient-sound'
import {
  isSharedFocusAmbientAudioPlaying,
  setSharedFocusAmbientAudioPreset,
  setSharedFocusAmbientAudioVolume,
  startSharedFocusAmbientAudio,
  stopSharedFocusAmbientAudio,
  useNewtabFocusAudio
} from '../focus-audio-store'
import {
  readPersistedModuleSubTab,
  writePersistedModuleSubTab
} from '../module-settings'
import {
  DEFAULT_NEWTAB_FOCUS_STATE,
  MAX_NEWTAB_TODO_ITEMS,
  NEWTAB_FOCUS_STORAGE_KEY,
  NEWTAB_TODO_FULL_MESSAGE,
  clearCompletedNewtabTodos,
  formatPomodoroSeconds,
  loadNewtabFocusDetailed,
  mutateNewtabFocusState,
  normalizeNewtabFocusState,
  removeNewtabTodoItem,
  resolvePomodoroRemainingSeconds,
  submitNewtabTodo,
  toggleNewtabTodoItem,
  type NewtabFocusState,
  type NewtabPomodoroPhase,
  type NewtabPomodoroTimerState
} from '../newtab-widgets-data'
import { NewtabGlassSurface } from './NewtabGlassSurface'
import { useNewtabWidgetZone } from '../newtab-widget-layout'
import { NewtabWidgetHeaderButton } from './NewtabWidgetHeaderButton'
import {
  NewtabWidgetToastOverlay,
  type NewtabWidgetToastTone
} from './NewtabWidgetToastOverlay'
import {
  FocusHabitsAddPopover,
  FocusHabitsTab,
  useFocusHabitsState
} from './widgets/FocusHabitsTab'
import {
  NEWTAB_FOCUS_MODULE_TAB_EVENT,
  extractFocusModuleTab,
  stopModuleContextMenu
} from './widgets/types'

export type FocusTabKey = 'todos' | 'habits'

export interface NewtabFocusModuleProps {
  initialTabHint?: 'habits' | null
  onConsumeInitialTabHint?: () => void
}

type PomodoroPhase = NewtabPomodoroPhase

const DEFAULT_FOCUS_MINUTES = 25
const FOCUS_TAB_ORDER: readonly FocusTabKey[] = ['todos', 'habits']
const DEFAULT_BREAK_MINUTES = 5
const TIMER_TICK_MS = 1000
const COMPLETION_NOTICE_MS = 8000
const SOUND_VOLUME_SAVE_DEBOUNCE_MS = 200

const TIMER_CONTROL_CLASS =
  'relative inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-ds-text-secondary transition-colors duration-ds-fast hover:bg-ds-active hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40 after:absolute after:-inset-y-0.5 after:w-6 pointer-coarse:after:-inset-y-1.5 pointer-coarse:after:w-8'

const TAB_BUTTON_BASE_CLASS =
  'relative z-[1] inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-ds-xs bg-transparent px-2 text-ds-text-secondary hover:text-ds-text-primary aria-selected:text-ds-text-primary text-xs font-medium leading-none transition-colors duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]'

function isFocusTabKey(value: string | null | undefined): value is FocusTabKey {
  return value === 'todos' || value === 'habits'
}

function readPersistedFocusTab(): FocusTabKey | null {
  const stored = readPersistedModuleSubTab('focus')
  return isFocusTabKey(stored) ? stored : null
}

function getPhaseDurationSeconds(state: NewtabFocusState, phase: PomodoroPhase): number {
  const focusMinutes =
    typeof state.focusMinutes === 'number' && state.focusMinutes > 0
      ? state.focusMinutes
      : DEFAULT_FOCUS_MINUTES
  const breakMinutes =
    typeof state.breakMinutes === 'number' && state.breakMinutes > 0
      ? state.breakMinutes
      : DEFAULT_BREAK_MINUTES
  return Math.round((phase === 'focus' ? focusMinutes : breakMinutes) * 60)
}

export function NewtabFocusModule({
  initialTabHint = null,
  onConsumeInitialTabHint
}: NewtabFocusModuleProps = {}) {
  const [activeTab, setActiveTab] = useState<FocusTabKey>(() => {
    if (initialTabHint === 'habits') {
      return 'habits'
    }
    return readPersistedFocusTab() ?? 'todos'
  })
  const [focusState, setFocusState] = useState<NewtabFocusState>(DEFAULT_NEWTAB_FOCUS_STATE)
  const widgetZone = useNewtabWidgetZone()
  const [hydrated, setHydrated] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [draft, setDraft] = useState('')
  const [submittingTodo, setSubmittingTodo] = useState(false)
  const todoDraftRef = useRef({ revision: 0, pending: false })
  const [phase, setPhase] = useState<PomodoroPhase>('focus')
  const [remainingSeconds, setRemainingSeconds] = useState<number>(() =>
    getPhaseDurationSeconds(DEFAULT_NEWTAB_FOCUS_STATE, 'focus')
  )
  const [running, setRunning] = useState(false)
  const [completionNotice, setCompletionNotice] = useState('')
  const [soundPrefs, setSoundPrefs] = useState<AmbientSoundPrefs>(DEFAULT_AMBIENT_SOUND_PREFS)
  const [soundHydrated, setSoundHydrated] = useState(false)
  const [soundLoadError, setSoundLoadError] = useState('')
  const [soundPanelOpen, setSoundPanelOpen] = useState(false)

  const sharedAudio = useNewtabFocusAudio()
  const soundPlaying = sharedAudio.playing
  const habits = useFocusHabitsState()

  const onConsumeInitialTabHintRef = useRef(onConsumeInitialTabHint)
  onConsumeInitialTabHintRef.current = onConsumeInitialTabHint
  const pendingExpiredAudioStopRef = useRef(false)
  const focusStateRef = useRef<NewtabFocusState>(DEFAULT_NEWTAB_FOCUS_STATE)
  const soundPrefsRef = useRef<AmbientSoundPrefs>(DEFAULT_AMBIENT_SOUND_PREFS)
  const runningRef = useRef(false)
  const hydratedRef = useRef(false)
  const loadErrorRef = useRef('')
  const soundHydratedRef = useRef(false)
  const soundLoadErrorRef = useRef('')
  const mountedRef = useRef(true)
  const loadRequestIdRef = useRef(0)
  const inFlightWritesRef = useRef(0)
  const missedExternalSyncRef = useRef(false)
  const soundLoadRequestIdRef = useRef(0)
  const isDraggingVolumeRef = useRef(false)
  const hasPendingVolumeSaveRef = useRef(false)
  const volumeSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const detachVolumeDragListenersRef = useRef<(() => void) | null>(null)
  const originalTitleRef = useRef('')
  const hasTitleOverrideRef = useRef(false)
  const completionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const restoreDocumentTitle = useCallback(() => {
    if (hasTitleOverrideRef.current) {
      document.title = originalTitleRef.current
      hasTitleOverrideRef.current = false
    }
  }, [])

  const clearCompletionNotice = useCallback(() => {
    if (completionTimerRef.current) {
      clearTimeout(completionTimerRef.current)
      completionTimerRef.current = null
    }
    setCompletionNotice('')
  }, [])

  const clearVolumeSaveTimer = useCallback(() => {
    if (volumeSaveTimerRef.current !== null) {
      clearTimeout(volumeSaveTimerRef.current)
      volumeSaveTimerRef.current = null
    }
  }, [])

  const detachVolumeDragListeners = useCallback(() => {
    if (detachVolumeDragListenersRef.current) {
      detachVolumeDragListenersRef.current()
      detachVolumeDragListenersRef.current = null
    }
  }, [])

  const flushPendingSoundVolumeSave = useCallback(() => {
    clearVolumeSaveTimer()
    if (!hasPendingVolumeSaveRef.current) {
      return
    }
    hasPendingVolumeSaveRef.current = false
    if (!soundHydratedRef.current || Boolean(soundLoadErrorRef.current)) {
      return
    }
    soundLoadRequestIdRef.current += 1
    void saveAmbientSoundPrefs(soundPrefsRef.current).catch(() => undefined)
  }, [clearVolumeSaveTimer])

  const endVolumeDrag = useCallback(() => {
    detachVolumeDragListeners()
    if (!isDraggingVolumeRef.current && !hasPendingVolumeSaveRef.current) {
      return
    }
    isDraggingVolumeRef.current = false
    flushPendingSoundVolumeSave()
  }, [detachVolumeDragListeners, flushPendingSoundVolumeSave])

  const handleSoundVolumePointerDown = useCallback(() => {
    if (!soundHydratedRef.current || Boolean(soundLoadErrorRef.current)) {
      return
    }
    isDraggingVolumeRef.current = true
    detachVolumeDragListeners()
    const handleGlobalPointerEnd = () => {
      endVolumeDrag()
    }
    window.addEventListener('pointerup', handleGlobalPointerEnd, { once: true })
    window.addEventListener('pointercancel', handleGlobalPointerEnd, { once: true })
    detachVolumeDragListenersRef.current = () => {
      window.removeEventListener('pointerup', handleGlobalPointerEnd)
      window.removeEventListener('pointercancel', handleGlobalPointerEnd)
    }
  }, [detachVolumeDragListeners, endVolumeDrag])

  const startAmbientSound = useCallback(() => {
    startSharedFocusAmbientAudio(soundPrefsRef.current.preset, soundPrefsRef.current.volume)
  }, [])

  const stopAmbientSound = useCallback(() => {
    stopSharedFocusAmbientAudio()
  }, [])

  const handleSelectTab = useCallback(
    (nextTab: FocusTabKey) => {
      if (nextTab !== 'habits') {
        habits.closeComposer(false)
      }
      setActiveTab(nextTab)
      writePersistedModuleSubTab('focus', nextTab)
      onConsumeInitialTabHintRef.current?.()
    },
    [habits.closeComposer]
  )

  useEffect(() => {
    if (initialTabHint === 'habits') {
      setActiveTab('habits')
      writePersistedModuleSubTab('focus', 'habits')
      onConsumeInitialTabHintRef.current?.()
    }
  }, [initialTabHint])

  useEffect(() => {
    const handleFocusTab = (event: Event) => {
      const requestedTab = extractFocusModuleTab(event, 'focus')
      if (isFocusTabKey(requestedTab)) {
        handleSelectTab(requestedTab)
      }
    }
    window.addEventListener(NEWTAB_FOCUS_MODULE_TAB_EVENT, handleFocusTab)
    return () => {
      window.removeEventListener(NEWTAB_FOCUS_MODULE_TAB_EVENT, handleFocusTab)
    }
  }, [handleSelectTab])

  const commitSoundPrefs = useCallback(
    (patch: Partial<AmbientSoundPrefs>): AmbientSoundPrefs | null => {
      if (!soundHydratedRef.current || Boolean(soundLoadErrorRef.current)) {
        return null
      }
      clearVolumeSaveTimer()
      hasPendingVolumeSaveRef.current = false
      soundLoadRequestIdRef.current += 1
      const next = normalizeAmbientSoundPrefs({ ...soundPrefsRef.current, ...patch })
      soundPrefsRef.current = next
      setSoundPrefs(next)
      void saveAmbientSoundPrefs(next).catch(() => undefined)
      return next
    },
    [clearVolumeSaveTimer]
  )

  const reloadAmbientSoundPrefs = useCallback(async () => {
    const requestId = soundLoadRequestIdRef.current + 1
    soundLoadRequestIdRef.current = requestId
    soundLoadErrorRef.current = ''
    setSoundLoadError('')

    const result = await loadAmbientSoundPrefsDetailed()
    if (!mountedRef.current || soundLoadRequestIdRef.current !== requestId) {
      return
    }
    if (result.ok) {
      soundHydratedRef.current = true
      soundLoadErrorRef.current = ''
      soundPrefsRef.current = result.prefs
      setSoundHydrated(true)
      setSoundLoadError('')
      setSoundPrefs(result.prefs)
      setSharedFocusAmbientAudioVolume(result.prefs.volume)
      if (pendingExpiredAudioStopRef.current) {
        pendingExpiredAudioStopRef.current = false
        if (result.prefs.syncWithPomodoro && !runningRef.current) {
          stopAmbientSound()
        }
      }
      if (isSharedFocusAmbientAudioPlaying()) {
        setSharedFocusAmbientAudioPreset(result.prefs.preset)
      }
      return
    }
    const message = result.error || '读取声场偏好失败'
    soundHydratedRef.current = false
    soundLoadErrorRef.current = message
    setSoundHydrated(false)
    setSoundLoadError(message)
  }, [stopAmbientSound])

  const applyLoadedFocusState = useCallback((loaded: NewtabFocusState) => {
    focusStateRef.current = loaded
    setFocusState(loaded)
    if (loaded.items.length < MAX_NEWTAB_TODO_ITEMS) {
      setSaveError(message => message === NEWTAB_TODO_FULL_MESSAGE ? '' : message)
    }
    if (loaded.timer) {
      const syncedRemaining = resolvePomodoroRemainingSeconds(loaded.timer)
      if (loaded.timer.running && syncedRemaining <= 0) {
        const nextPhase: PomodoroPhase = loaded.timer.phase === 'focus' ? 'break' : 'focus'
        const nextDuration = getPhaseDurationSeconds(loaded, nextPhase)
        const settledTimer: NewtabPomodoroTimerState = {
          phase: nextPhase,
          running: false,
          endsAt: null,
          remainingSeconds: nextDuration
        }
        const settledState: NewtabFocusState = {
          ...loaded,
          timer: settledTimer
        }
        focusStateRef.current = settledState
        setFocusState(settledState)
        runningRef.current = false
        setPhase(nextPhase)
        setRemainingSeconds(nextDuration)
        setRunning(false)
        restoreDocumentTitle()
        if (soundHydratedRef.current) {
          if (soundPrefsRef.current.syncWithPomodoro) {
            stopAmbientSound()
          }
        } else {
          pendingExpiredAudioStopRef.current = true
        }
        inFlightWritesRef.current += 1
        void mutateNewtabFocusState(
          (current) => {
            if (
              current.timer &&
              current.timer.running &&
              resolvePomodoroRemainingSeconds(current.timer) <= 0
            ) {
              return {
                ...current,
                timer: settledTimer
              }
            }
            return current
          },
          settledState
        )
          .then((persisted) => {
            if (!mountedRef.current || inFlightWritesRef.current > 1) {
              return
            }
            focusStateRef.current = persisted
            setFocusState(persisted)
          })
          .catch(() => {
            // Keep settled UI state; storage will retry on next action.
          })
          .finally(() => {
            inFlightWritesRef.current = Math.max(0, inFlightWritesRef.current - 1)
          })
        return
      }
      const nextRunning = loaded.timer.running && syncedRemaining > 0
      runningRef.current = nextRunning
      setPhase(loaded.timer.phase)
      setRemainingSeconds(syncedRemaining)
      setRunning(nextRunning)
    } else {
      runningRef.current = false
      setRunning(false)
      setPhase('focus')
      setRemainingSeconds(getPhaseDurationSeconds(loaded, 'focus'))
    }
  }, [restoreDocumentTitle, stopAmbientSound])

  const reloadFocus = useCallback(async () => {
    const requestId = loadRequestIdRef.current + 1
    loadRequestIdRef.current = requestId
    loadErrorRef.current = ''
    setLoadError('')

    const result = await loadNewtabFocusDetailed()
    if (!mountedRef.current || loadRequestIdRef.current !== requestId) {
      return
    }
    if (result.ok) {
      hydratedRef.current = true
      loadErrorRef.current = ''
      setHydrated(true)
      setLoadError('')
      applyLoadedFocusState(result.state)
      return
    }
    const message = result.error || '读取今日专注数据失败'
    hydratedRef.current = false
    loadErrorRef.current = message
    setHydrated(false)
    setLoadError(message)
  }, [applyLoadedFocusState])

  useEffect(() => {
    mountedRef.current = true
    void reloadFocus()
    void reloadAmbientSoundPrefs()

    const storageOnChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    if (!storageOnChanged) {
      return () => {
        mountedRef.current = false
      }
    }

    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' || !mountedRef.current) {
        return
      }
      if (NEWTAB_FOCUS_STORAGE_KEY in changes) {
        if (inFlightWritesRef.current > 0) {
          missedExternalSyncRef.current = true
          return
        }
        loadRequestIdRef.current += 1
        const previousStored = normalizeNewtabFocusState(
          changes[NEWTAB_FOCUS_STORAGE_KEY]?.oldValue
        )
        const wasRunning =
          runningRef.current ||
          Boolean(focusStateRef.current.timer?.running) ||
          Boolean(previousStored.timer?.running)
        const loaded = normalizeNewtabFocusState(changes[NEWTAB_FOCUS_STORAGE_KEY]?.newValue)
        const nextRunning = Boolean(
          loaded.timer &&
            loaded.timer.running &&
            resolvePomodoroRemainingSeconds(loaded.timer) > 0
        )
        hydratedRef.current = true
        loadErrorRef.current = ''
        setHydrated(true)
        setLoadError('')
        applyLoadedFocusState(loaded)
        if (
          wasRunning &&
          !nextRunning &&
          soundPrefsRef.current.syncWithPomodoro &&
          isSharedFocusAmbientAudioPlaying()
        ) {
          stopAmbientSound()
        }
      }
      if (AMBIENT_SOUND_PREFS_STORAGE_KEY in changes) {
        soundLoadRequestIdRef.current += 1
        const loadedSoundPrefs = normalizeAmbientSoundPrefs(
          changes[AMBIENT_SOUND_PREFS_STORAGE_KEY]?.newValue
        )
        soundHydratedRef.current = true
        soundLoadErrorRef.current = ''
        setSoundHydrated(true)
        setSoundLoadError('')
        const preserveLocalVolume =
          isDraggingVolumeRef.current || hasPendingVolumeSaveRef.current
        const resolvedSoundPrefs: AmbientSoundPrefs = preserveLocalVolume
          ? {
              ...loadedSoundPrefs,
              volume: soundPrefsRef.current.volume
            }
          : loadedSoundPrefs
        soundPrefsRef.current = resolvedSoundPrefs
        setSoundPrefs(resolvedSoundPrefs)
        if (!preserveLocalVolume) {
          setSharedFocusAmbientAudioVolume(resolvedSoundPrefs.volume)
        }
        if (isSharedFocusAmbientAudioPlaying()) {
          setSharedFocusAmbientAudioPreset(resolvedSoundPrefs.preset)
        }
      }
    }

    storageOnChanged.addListener(handleStorageChanged)
    return () => {
      mountedRef.current = false
      storageOnChanged.removeListener(handleStorageChanged)
    }
  }, [applyLoadedFocusState, reloadAmbientSoundPrefs, reloadFocus, stopAmbientSound])

  useEffect(() => {
    if (!running || remainingSeconds <= 0) {
      return
    }
    const intervalId = setInterval(() => {
      const persistedTimer = focusStateRef.current.timer
      if (persistedTimer?.running && persistedTimer.endsAt) {
        setRemainingSeconds(resolvePomodoroRemainingSeconds(persistedTimer))
      } else {
        setRemainingSeconds((previous) => (previous <= 1 ? 0 : previous - 1))
      }
    }, TIMER_TICK_MS)

    return () => {
      clearInterval(intervalId)
    }
  }, [running, remainingSeconds > 0])

  const phaseLabel = phase === 'focus' ? '专注' : '休息'
  const formattedTime = useMemo(
    () => formatPomodoroSeconds(remainingSeconds),
    [remainingSeconds]
  )
  const activePresetMeta = useMemo(
    () =>
      AMBIENT_SOUND_PRESETS.find((presetMeta) => presetMeta.id === soundPrefs.preset) ??
      AMBIENT_SOUND_PRESETS[0],
    [soundPrefs.preset]
  )

  useEffect(() => {
    if (running && remainingSeconds > 0) {
      if (!hasTitleOverrideRef.current) {
        originalTitleRef.current = document.title
        hasTitleOverrideRef.current = true
      }
      document.title = `${formattedTime} · ${phaseLabel} - 新标签页`
      return
    }
    restoreDocumentTitle()
  }, [formattedTime, phaseLabel, remainingSeconds, restoreDocumentTitle, running])

  const commitFocusState = useCallback((updater: (current: NewtabFocusState) => NewtabFocusState) => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
      return
    }
    loadRequestIdRef.current += 1
    const next = updater(focusStateRef.current)
    focusStateRef.current = next
    setFocusState(next)
    setSaveError('')
    inFlightWritesRef.current += 1
    void mutateNewtabFocusState(updater, next)
      .then((persisted) => {
        if (!mountedRef.current || inFlightWritesRef.current > 1) {
          return
        }
        focusStateRef.current = persisted
        setFocusState(persisted)
      })
      .catch(() => {
        if (mountedRef.current) {
          setSaveError('保存专注数据失败，请重试')
        }
      })
      .finally(() => {
        inFlightWritesRef.current = Math.max(0, inFlightWritesRef.current - 1)
        if (inFlightWritesRef.current === 0 && missedExternalSyncRef.current && mountedRef.current) {
          missedExternalSyncRef.current = false
          void reloadFocus()
        }
      })
  }, [reloadFocus])

  useEffect(() => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current) || !running || remainingSeconds > 0) {
      return
    }

    const finishedPhase = phase
    const nextPhase: PomodoroPhase = finishedPhase === 'focus' ? 'break' : 'focus'
    const nextDuration = getPhaseDurationSeconds(focusState, nextPhase)
    runningRef.current = false
    setRunning(false)
    restoreDocumentTitle()
    if (soundPrefsRef.current.syncWithPomodoro) {
      stopAmbientSound()
    }
    setPhase(nextPhase)
    setRemainingSeconds(nextDuration)
    setCompletionNotice(finishedPhase === 'focus' ? '本轮专注已完成' : '本轮休息已完成')
    const nextTimer: NewtabPomodoroTimerState = {
      phase: nextPhase,
      running: false,
      endsAt: null,
      remainingSeconds: nextDuration
    }
    commitFocusState((current) => ({
      ...current,
      timer: nextTimer
    }))

    if (completionTimerRef.current) {
      clearTimeout(completionTimerRef.current)
    }
    completionTimerRef.current = setTimeout(() => {
      setCompletionNotice('')
      completionTimerRef.current = null
    }, COMPLETION_NOTICE_MS)
  }, [commitFocusState, focusState, phase, remainingSeconds, restoreDocumentTitle, running, stopAmbientSound])

  useEffect(() => {
    return () => {
      detachVolumeDragListeners()
      flushPendingSoundVolumeSave()
      restoreDocumentTitle()
      if (completionTimerRef.current) {
        clearTimeout(completionTimerRef.current)
        completionTimerRef.current = null
      }
    }
  }, [detachVolumeDragListeners, flushPendingSoundVolumeSave, restoreDocumentTitle])

  const handleToggleRunning = useCallback(() => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
      return
    }
    pendingExpiredAudioStopRef.current = false
    clearCompletionNotice()
    if (running) {
      runningRef.current = false
      setRunning(false)
      restoreDocumentTitle()
      if (soundPrefsRef.current.syncWithPomodoro) {
        stopAmbientSound()
      }
      const pausedRemaining = focusStateRef.current.timer
        ? resolvePomodoroRemainingSeconds(focusStateRef.current.timer)
        : remainingSeconds
      setRemainingSeconds(pausedRemaining)
      commitFocusState((current) => ({
        ...current,
        timer: {
          phase,
          running: false,
          endsAt: null,
          remainingSeconds: pausedRemaining
        }
      }))
      return
    }
    const startSeconds = remainingSeconds > 0
      ? remainingSeconds
      : getPhaseDurationSeconds(focusState, phase)
    setRemainingSeconds(startSeconds)
    runningRef.current = true
    setRunning(true)
    if (
      soundHydratedRef.current &&
      !soundLoadErrorRef.current &&
      soundPrefsRef.current.syncWithPomodoro &&
      phase === 'focus'
    ) {
      startAmbientSound()
    }
    commitFocusState((current) => ({
      ...current,
      timer: {
        phase,
        running: true,
        endsAt: Date.now() + startSeconds * 1000,
        remainingSeconds: startSeconds
      }
    }))
  }, [
    clearCompletionNotice,
    commitFocusState,
    focusState,
    phase,
    remainingSeconds,
    restoreDocumentTitle,
    running,
    startAmbientSound,
    stopAmbientSound
  ])

  const handleResetTimer = useCallback(() => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
      return
    }
    clearCompletionNotice()
    const resetSeconds = getPhaseDurationSeconds(focusState, phase)
    runningRef.current = false
    setRunning(false)
    restoreDocumentTitle()
    if (soundPrefsRef.current.syncWithPomodoro) {
      stopAmbientSound()
    }
    setRemainingSeconds(resetSeconds)
    commitFocusState((current) => ({
      ...current,
      timer: {
        phase,
        running: false,
        endsAt: null,
        remainingSeconds: resetSeconds
      }
    }))
  }, [clearCompletionNotice, commitFocusState, focusState, phase, restoreDocumentTitle, stopAmbientSound])

  const handleSwitchPhase = useCallback(() => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current) || running) {
      return
    }
    clearCompletionNotice()
    const nextPhase: PomodoroPhase = phase === 'focus' ? 'break' : 'focus'
    const nextSeconds = getPhaseDurationSeconds(focusState, nextPhase)
    setPhase(nextPhase)
    setRemainingSeconds(nextSeconds)
    commitFocusState((current) => ({
      ...current,
      timer: {
        phase: nextPhase,
        running: false,
        endsAt: null,
        remainingSeconds: nextSeconds
      }
    }))
  }, [clearCompletionNotice, commitFocusState, focusState, phase, running])

  const handleAddTodo = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const submission = todoDraftRef.current
    if (!hydratedRef.current || loadErrorRef.current || submission.pending || !draft.trim()) return
    const revision = submission.revision
    submission.pending = true
    setSubmittingTodo(true)
    setSaveError('')
    try {
      const result = await submitNewtabTodo(draft)
      if (!mountedRef.current) return
      if (result === 'full') setSaveError(NEWTAB_TODO_FULL_MESSAGE)
      else if (submission.revision === revision) setDraft('')
    } catch (error) {
      console.warn('保存专注待办失败。', error)
      if (mountedRef.current) setSaveError('保存待办失败，请重试')
    } finally {
      submission.pending = false
      if (mountedRef.current) setSubmittingTodo(false)
    }
  }

  const handleToggleTodo = useCallback((todoId: string) => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
      return
    }
    commitFocusState((current) => toggleNewtabTodoItem(current, todoId))
  }, [commitFocusState])

  const handleRemoveTodo = useCallback((todoId: string) => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
      return
    }
    commitFocusState((current) => removeNewtabTodoItem(current, todoId))
  }, [commitFocusState])

  const handleClearCompleted = useCallback(() => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
      return
    }
    commitFocusState((current) => clearCompletedNewtabTodos(current))
  }, [commitFocusState])

  const handleToggleSoundPlay = useCallback(() => {
    if (isSharedFocusAmbientAudioPlaying()) {
      stopAmbientSound()
      return
    }
    if (!soundHydratedRef.current || Boolean(soundLoadErrorRef.current)) {
      return
    }
    startAmbientSound()
  }, [startAmbientSound, stopAmbientSound])

  const handleSelectSoundPreset = useCallback(
    (preset: AmbientSoundPreset) => {
      const next = commitSoundPrefs({ preset })
      if (next && isSharedFocusAmbientAudioPlaying()) {
        setSharedFocusAmbientAudioPreset(next.preset)
      }
    },
    [commitSoundPrefs]
  )

  const handleSoundVolumeChange = useCallback(
    (parsedPercent: number) => {
      if (!soundHydratedRef.current || Boolean(soundLoadErrorRef.current)) {
        return
      }
      if (!Number.isFinite(parsedPercent)) {
        return
      }
      const nextVolume = Math.min(1, Math.max(0, Math.round(parsedPercent) / 100))
      soundLoadRequestIdRef.current += 1
      const next = normalizeAmbientSoundPrefs({
        ...soundPrefsRef.current,
        volume: nextVolume
      })
      soundPrefsRef.current = next
      setSoundPrefs(next)
      setSharedFocusAmbientAudioVolume(next.volume)
      hasPendingVolumeSaveRef.current = true
      clearVolumeSaveTimer()
      volumeSaveTimerRef.current = setTimeout(() => {
        volumeSaveTimerRef.current = null
        flushPendingSoundVolumeSave()
      }, SOUND_VOLUME_SAVE_DEBOUNCE_MS)
    },
    [clearVolumeSaveTimer, flushPendingSoundVolumeSave]
  )

  const handleToggleSoundSync = useCallback(() => {
    const next = commitSoundPrefs({
      syncWithPomodoro: !soundPrefsRef.current.syncWithPomodoro
    })
    if (
      next &&
      next.syncWithPomodoro &&
      running &&
      phase === 'focus' &&
      !isSharedFocusAmbientAudioPlaying()
    ) {
      startAmbientSound()
    }
  }, [commitSoundPrefs, phase, running, startAmbientSound])

  const todos = focusState.items
  const todoEntries = useListExit(todos, (item) => item.id, activeTab)
  const focusPanelRef = useRef<HTMLDivElement | null>(null)
  useDirectionalPanelEntrance(focusPanelRef, activeTab, FOCUS_TAB_ORDER)
  const totalCount = todos.length
  const isInteractive = hydrated && !loadError
  const isSoundInteractive = soundHydrated && !soundLoadError
  const volumePercent = Math.round(soundPrefs.volume * 100)
  const doneCount = useMemo(
    () => todos.reduce((count, item) => count + (item.done ? 1 : 0), 0),
    [todos]
  )
  const todosToastMessage = loadError
    ? '读取失败，已只读保护'
    : saveError || completionNotice
  const todosToastTone: NewtabWidgetToastTone = loadError || saveError ? 'error' : 'success'

  const habitsToastMessage = habits.saveError
    ? habits.saveError
    : habits.deletedUndo
      ? `已移除「${habits.deletedUndo.item.title}」`
      : habits.statusNotice || completionNotice
  const habitsToastTone: NewtabWidgetToastTone = habits.saveError
    ? 'error'
    : !habits.deletedUndo && !habits.statusNotice && completionNotice
      ? 'success'
      : 'info'

  return (
    <NewtabGlassSurface
      as="section"
      tone="surface"
      id="newtab-focus-module"
      aria-labelledby="newtab-focus-heading"
      onContextMenu={stopModuleContextMenu}
      className="newtab-widget-card relative flex h-full w-full min-w-0 flex-col gap-2.5 overflow-hidden rounded-ds-lg border p-3.5 text-ds-text-primary"
    >
      <header
        data-widget-drag-handle="true"
        className="flex h-7 shrink-0 min-w-0 items-center justify-between gap-2"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon
            name="Timer"
            size={14}
            className="shrink-0 text-ds-text-secondary"
            aria-hidden="true"
          />
          <h2
            id="newtab-focus-heading"
            className="m-0 truncate text-[13px] font-semibold leading-5 text-ds-text-primary"
          >
            专注与习惯
          </h2>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Popover
            id="newtab-focus-sound-panel"
            open={soundPanelOpen}
            onOpenChange={setSoundPanelOpen}
            align="end"
            side={widgetZone === 'footer' ? 'top' : 'bottom'}
            collisionPadding={12}
            sideOffset={8}
            keepMounted={false}
            showArrow={false}
            popupClassName="w-[min(304px,calc(100vw-2rem))] max-w-none gap-2.5 p-2.5"
            trigger={
              <NewtabWidgetHeaderButton
                id="newtab-focus-sound-toggle"
                active={soundPlaying || soundPanelOpen}
                aria-pressed={soundPanelOpen}
                aria-label={soundPanelOpen ? '收起专注声场面板' : '展开专注声场面板'}
                title={soundPlaying ? `声场播放中：${activePresetMeta.label}` : '专注声场'}
              >
                <Icon name={soundPlaying ? 'Volume2' : 'VolumeX'} size={14} aria-hidden="true" />
              </NewtabWidgetHeaderButton>
            }
          >
            <div
              role="region"
              aria-label="专注声场控制"
              data-widget-no-drag="true"
              className="flex flex-col gap-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex flex-wrap items-center gap-1" role="group" aria-label="声场预设">
                  {AMBIENT_SOUND_PRESETS.map((presetMeta) => {
                    const isSelected = soundPrefs.preset === presetMeta.id
                    return (
                      <Button
                        key={presetMeta.id}
                        type="button"
                        unstyled
                        disabled={!isSoundInteractive}
                        aria-pressed={isSelected}
                        title={presetMeta.description}
                        onClick={() => handleSelectSoundPreset(presetMeta.id)}
                        className={cx(
                          'inline-flex h-6 cursor-pointer items-center justify-center rounded-full border px-2 text-xs font-medium leading-none transition-[background-color,border-color,color] duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40',
                          isSelected
                            ? 'border-ds-accent-line bg-ds-accent-soft text-ds-text-primary'
                            : 'border-ds-border bg-transparent text-ds-text-secondary hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary'
                        )}
                      >
                        {presetMeta.label}
                      </Button>
                    )
                  })}
                </div>

                <Button
                  type="button"
                  unstyled
                  disabled={!isSoundInteractive && !soundPlaying}
                  aria-pressed={soundPlaying}
                  aria-label={soundPlaying ? '暂停声场' : '播放声场'}
                  title={soundPlaying ? '暂停声场' : '播放声场'}
                  onClick={handleToggleSoundPlay}
                  className={cx(
                    'inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2 text-xs font-medium leading-none transition-[background-color,border-color,color] duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40',
                    soundPlaying
                      ? 'border-ds-accent-line bg-ds-accent text-ds-accent-contrast'
                      : 'border-ds-border bg-ds-surface-1 text-ds-text-primary hover:border-ds-border-hover hover:bg-ds-active'
                  )}
                >
                  <Icon name={soundPlaying ? 'Pause' : 'Play'} size={11} aria-hidden="true" />
                  <span>{soundPlaying ? '暂停' : '播放'}</span>
                </Button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div
                  data-widget-no-drag="true"
                  className="flex min-w-[120px] flex-1 items-center gap-1.5"
                >
                  <Icon
                    name={volumePercent === 0 ? 'VolumeX' : 'Volume2'}
                    size={12}
                    className="shrink-0 text-ds-text-muted"
                    aria-hidden="true"
                  />
                  <SliderControl
                    id="newtab-focus-sound-volume"
                    disabled={!isSoundInteractive}
                    min={0}
                    max={100}
                    step={1}
                    value={volumePercent}
                    ariaLabel="声场音量"
                    onValueChange={(nextValue) => handleSoundVolumeChange(nextValue)}
                    onValueCommitted={endVolumeDrag}
                    onPointerDown={handleSoundVolumePointerDown}
                    onBlur={endVolumeDrag}
                    className="min-w-0 flex-1"
                  />
                  <span className="w-9 shrink-0 text-right text-xs font-medium tabular-nums leading-none text-ds-text-secondary">
                    {`${volumePercent}%`}
                  </span>
                </div>

                <Button
                  type="button"
                  unstyled
                  disabled={!isSoundInteractive}
                  aria-pressed={soundPrefs.syncWithPomodoro}
                  onClick={handleToggleSoundSync}
                  className={cx(
                    'inline-flex h-6 shrink-0 cursor-pointer items-center justify-center rounded-full border px-2 text-xs font-medium leading-none transition-[background-color,border-color,color] duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40',
                    soundPrefs.syncWithPomodoro
                      ? 'border-ds-accent-line bg-ds-accent-soft text-ds-text-primary'
                      : 'border-ds-border bg-transparent text-ds-text-secondary hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary'
                  )}
                >
                  随番茄钟启停
                </Button>
              </div>
              {soundLoadError ? (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex h-5 min-w-0 items-center justify-between gap-2"
                >
                  <span
                    title={soundLoadError}
                    className="min-w-0 flex-1 truncate text-xs leading-5 text-ds-danger-text"
                  >
                    声场偏好读取失败，已只读保护
                  </span>
                  <Button
                    type="button"
                    unstyled
                    onClick={() => void reloadAmbientSoundPrefs()}
                    className="inline-flex h-5 shrink-0 cursor-pointer items-center rounded-ds-xs border border-ds-accent-line bg-ds-accent-soft px-2 text-xs font-medium leading-none text-ds-accent-text transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
                  >
                    重试
                  </Button>
                </div>
              ) : sharedAudio.error ? (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex h-5 min-w-0 items-center"
                >
                  <span
                    title={sharedAudio.error}
                    className="min-w-0 flex-1 truncate text-xs leading-5 text-ds-danger-text"
                  >
                    {sharedAudio.error}
                  </span>
                </div>
              ) : null}
            </div>
          </Popover>

          <div className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-full border border-ds-border bg-ds-surface-1 pl-2 pr-0.5">
            <Button
              type="button"
              unstyled
              disabled={!isInteractive || running}
              onClick={handleSwitchPhase}
              title={running ? '暂停后可切换专注或休息模式' : '点击切换专注 / 休息'}
              aria-label={running ? `${phaseLabel} ${formattedTime}` : `当前${phaseLabel} ${formattedTime}，点击切换模式`}
              className="pointer-coarse:relative pointer-coarse:-left-2 inline-flex h-5 cursor-pointer items-center rounded-full px-1 text-xs font-medium tabular-nums leading-none text-ds-text-primary transition-colors duration-ds-fast hover:bg-ds-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:cursor-default disabled:opacity-45 disabled:hover:bg-transparent"
            >
              {`${phaseLabel} ${formattedTime}`}
            </Button>

            <Button
              type="button"
              unstyled
              disabled={!isInteractive}
              onClick={handleToggleRunning}
              aria-label={running ? '暂停番茄钟' : '开始番茄钟'}
              title={running ? '暂停' : '开始'}
              className={cx(TIMER_CONTROL_CLASS, 'after:-right-0.5')}
            >
              <Icon name={running ? 'Pause' : 'Play'} size={12} aria-hidden="true" />
            </Button>

            <Button
              type="button"
              unstyled
              disabled={!isInteractive}
              onClick={handleResetTimer}
              aria-label="重置番茄钟"
              title="重置"
              className={cx(TIMER_CONTROL_CLASS, 'after:left-0')}
            >
              <Icon name="RotateCcw" size={12} aria-hidden="true" />
            </Button>
          </div>
        </div>
      </header>

      <div className="flex h-7 shrink-0 min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <TabsRoot
            value={activeTab}
            onValueChange={(nextValue) => {
              const normalized = String(nextValue)
              if (isFocusTabKey(normalized)) {
                handleSelectTab(normalized)
              }
            }}
          >
            <TabsList
              aria-label="专注与习惯视图"
              className="relative inline-flex w-max items-center gap-1 rounded-ds-sm bg-ds-surface-1"
            >
              <TabsTab
                value="todos"
                id="newtab-focus-tab-todos"
                aria-controls="newtab-focus-panel"
                className={TAB_BUTTON_BASE_CLASS}
              >
                <span>今日待办</span>
                {totalCount > 0 ? (
                  <span
                    aria-label={`已完成 ${doneCount} 项，共 ${totalCount} 项`}
                    className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-ds-surface-2 px-1 text-[11px] font-medium tabular-nums leading-none text-ds-text-secondary"
                  >
                    {`${doneCount}/${totalCount}`}
                  </span>
                ) : null}
              </TabsTab>
              <TabsTab
                value="habits"
                id="newtab-focus-tab-habits"
                aria-controls="newtab-focus-panel"
                className={TAB_BUTTON_BASE_CLASS}
              >
                <span>每日习惯</span>
                {habits.hydrated && !habits.loadError && habits.todayProgress.totalCount > 0 ? (
                  <span
                    aria-label={`今日已完成 ${habits.todayProgress.completedCount} 项，共 ${habits.todayProgress.totalCount} 项`}
                    className={cx(
                      'inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[11px] font-medium tabular-nums leading-none',
                      habits.todayProgress.completedCount === habits.todayProgress.totalCount
                        ? 'bg-ds-success-soft text-ds-success-text'
                        : 'bg-ds-surface-2 text-ds-text-secondary'
                    )}
                  >
                    {`${habits.todayProgress.completedCount}/${habits.todayProgress.totalCount}`}
                  </span>
                ) : null}
              </TabsTab>
              <TabsIndicator className="curator-tab-indicator rounded-ds-xs bg-ds-surface-3" />
            </TabsList>
          </TabsRoot>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {activeTab === 'todos' ? (
            isInteractive && doneCount > 0 ? (
              <NewtabWidgetHeaderButton
                onClick={handleClearCompleted}
                aria-label="清理已完成待办"
                title="清理已完成"
              >
                <Icon name="Trash2" size={13} aria-hidden="true" />
              </NewtabWidgetHeaderButton>
            ) : null
          ) : (
            <FocusHabitsAddPopover habits={habits} />
          )}
        </div>
      </div>

      <div
        ref={focusPanelRef}
        id="newtab-focus-panel"
        role="tabpanel"
        aria-labelledby={
          activeTab === 'todos' ? 'newtab-focus-tab-todos' : 'newtab-focus-tab-habits'
        }
        className="flex min-h-0 flex-1 flex-col gap-2"
      >
        {activeTab === 'todos' ? (
          <>
            <form onSubmit={handleAddTodo} className="flex shrink-0 min-w-0 items-center gap-1.5">
              <Input
                size="sm"
                disabled={!isInteractive}
                value={draft}
                data-widget-no-drag="true"
                onCompositionStart={() => { todoDraftRef.current.revision += 1 }}
                onChange={(event) => {
                  todoDraftRef.current.revision += 1
                  setDraft(event.target.value)
                }}
                placeholder="添加待办，按回车保存"
                aria-label="添加待办"
                className="h-8 min-w-0 flex-1 rounded-ds-sm border-ds-border bg-ds-surface-1 text-xs text-ds-text-primary placeholder:text-ds-text-muted focus:border-ds-accent-line focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--ds-accent)]"
              />
              <Button
                type="submit"
                unstyled
                disabled={!isInteractive || submittingTodo || !draft.trim()}
                aria-label="添加待办"
                title="添加待办"
                className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-ds-sm border border-ds-border bg-ds-surface-2 text-ds-text-primary transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border-hover hover:bg-ds-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40"
              >
                <Icon name="Plus" size={14} aria-hidden="true" />
              </Button>
            </form>

            <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
              {loadError ? (
                <div className="flex h-full min-h-[76px] items-center justify-center px-3 py-4 text-center text-xs text-ds-danger-text">
                  专注数据读取失败，已保护原有数据（只读）。
                </div>
              ) : !hydrated ? (
                <div className="flex h-full min-h-[76px] items-center justify-center px-3 py-4 text-center text-xs text-ds-text-secondary">
                  正在读取专注数据…
                </div>
              ) : todoEntries.length === 0 ? (
                <div className="flex h-full min-h-[76px] items-center justify-center px-3 py-4 text-center text-xs text-ds-text-secondary">
                  写下一件今天想推进的事，按回车添加。
                </div>
              ) : (
                <ul className="m-0 flex list-none flex-col p-0">
                  {todoEntries.map((entry) => {
                    const item = entry.item
                    return (
                      <li
                        key={entry.key}
                        className="min-w-0"
                        inert={entry.exiting || undefined}
                        aria-hidden={entry.exiting || undefined}
                      >
                        <div
                          ref={entry.ref}
                          className="t-list-exit [--list-exit-gap:4px]"
                          data-exiting={entry.exiting ? 'true' : 'false'}
                        >
                          <div className="t-list-exit-inner">
                            <div className="group flex min-w-0 items-center gap-2 rounded-ds-sm px-1.5 py-1 transition-colors duration-ds-fast hover:bg-ds-hover">
                              <Checkbox
                                checked={item.done}
                                disabled={!isInteractive || entry.exiting}
                                onCheckedChange={() => handleToggleTodo(item.id)}
                                aria-label={item.done ? `取消完成：${item.text}` : `标记完成：${item.text}`}
                                labelClassName={cx(
                                  'flex min-h-6 min-w-0 flex-1 items-center gap-2 py-0.5 select-none',
                                  isInteractive ? 'cursor-pointer' : 'cursor-not-allowed opacity-50'
                                )}
                                className="shrink-0"
                              >
                                <span
                                  title={item.text}
                                  className={cx(
                                    'min-w-0 flex-1 truncate text-xs leading-4',
                                    item.done
                                      ? 'text-ds-text-muted line-through'
                                      : 'text-ds-text-primary'
                                  )}
                                >
                                  {item.text}
                                </span>
                              </Checkbox>

                              <Button
                                type="button"
                                unstyled
                                disabled={!isInteractive || entry.exiting}
                                onClick={() => handleRemoveTodo(item.id)}
                                aria-label={`删除待办：${item.text}`}
                                title="删除"
                                className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-muted opacity-70 transition-[background-color,color,opacity] duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-30 group-hover:opacity-100"
                              >
                                <Icon name="X" size={12} aria-hidden="true" />
                              </Button>
                            </div>
                          </div>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </>
        ) : (
          <FocusHabitsTab habits={habits} />
        )}
      </div>

      {activeTab === 'todos' ? (
        <NewtabWidgetToastOverlay
          message={todosToastMessage}
          tone={todosToastTone}
          className="[&_[role=alert]>span]:whitespace-normal"
          actionLabel={loadError ? '重试' : undefined}
          onAction={loadError ? () => void reloadFocus() : undefined}
          onDismiss={
            loadError
              ? undefined
              : saveError
                ? () => setSaveError('')
                : completionNotice
                  ? clearCompletionNotice
                  : undefined
          }
        />
      ) : (
        <NewtabWidgetToastOverlay
          message={habitsToastMessage}
          tone={habitsToastTone}
          actionLabel={
            habits.saveError ? '重试保存' : habits.deletedUndo ? '撤销' : undefined
          }
          onAction={
            habits.saveError
              ? habits.retrySaveHabits
              : habits.deletedUndo
                ? habits.handleUndoDelete
                : undefined
          }
          onDismiss={
            habits.saveError
              ? undefined
              : habits.deletedUndo
                ? habits.clearDeletedUndo
                : habits.statusNotice
                  ? habits.clearStatusNotice
                  : completionNotice
                    ? clearCompletionNotice
                    : undefined
          }
        />
      )}
    </NewtabGlassSurface>
  )
}
