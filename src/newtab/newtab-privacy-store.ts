import {
  readNewtabPrivacyLocalMirror,
  writeNewtabPrivacyLocalMirror
} from '../shared/newtab-privacy-mirror.js'
import { STORAGE_KEYS } from '../shared/constants.js'
import { createUiViewStoreSlice, useUiViewStoreSlice } from '../shared/ui-view-store.js'
import {
  loadNewtabPrivacyModeDetailed,
  NEWTAB_PRIVACY_MODE_STORAGE_KEY,
  normalizeNewtabPrivacyMode,
  saveNewtabPrivacyMode,
  type NewtabPrivacySaveResult
} from './newtab-privacy.js'

const initialMirrorEnabled = readNewtabPrivacyLocalMirror()
const privacyModeStore = createUiViewStoreSlice<boolean>(
  'newtab',
  'privacy-mode',
  initialMirrorEnabled
)

let hydrated = false
let hydrationPromise: Promise<boolean> | null = null
let lastPersistedEnabled = initialMirrorEnabled
let localMutationVersion = 0
let inFlightWrites = 0
let missedExternalChange = false
let writeQueue: Promise<void> = Promise.resolve()
let storageListenerBound = false
const saveErrorListeners = new Set<(errorMessage: string) => void>()

function notifyPrivacySaveError(errorMessage: string): void {
  const message = String(errorMessage || '').trim() || '保存隐私护盾状态失败'
  for (const listener of saveErrorListeners) {
    listener(message)
  }
}

function applyPrivacyState(enabled: boolean): void {
  writeNewtabPrivacyLocalMirror(enabled)
  if (privacyModeStore.getState() !== enabled) {
    privacyModeStore.setState(enabled)
  }
}

function scheduleReconcileAfterWrites(): void {
  const versionAtSchedule = localMutationVersion
  void loadNewtabPrivacyModeDetailed().then((result) => {
    if (!result.ok || inFlightWrites > 0 || localMutationVersion !== versionAtSchedule) {
      return
    }
    hydrated = true
    lastPersistedEnabled = result.enabled
    applyPrivacyState(result.enabled)
  })
}

function bindPrivacyStorageSyncListener(): void {
  if (storageListenerBound || typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
    return
  }
  storageListenerBound = true
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') {
      return
    }
    if (changes[STORAGE_KEYS.backupRestoredAt] && !changes[NEWTAB_PRIVACY_MODE_STORAGE_KEY]) {
      if (inFlightWrites > 0) {
        missedExternalChange = true
        return
      }
      scheduleReconcileAfterWrites()
      return
    }
    const change = changes[NEWTAB_PRIVACY_MODE_STORAGE_KEY]
    if (!change) {
      return
    }
    if (inFlightWrites > 0) {
      missedExternalChange = true
      return
    }
    const nextEnabled = normalizeNewtabPrivacyMode(change.newValue)
    hydrated = true
    lastPersistedEnabled = nextEnabled
    applyPrivacyState(nextEnabled)
  })
}

export function getNewtabPrivacyMode(): boolean {
  return privacyModeStore.getState()
}

export function useNewtabPrivacyMode(): boolean {
  return useUiViewStoreSlice(privacyModeStore)
}

export function subscribeNewtabPrivacyMode(listener: (enabled: boolean) => void): () => void {
  return privacyModeStore.subscribe(() => {
    listener(privacyModeStore.getState())
  })
}

export function subscribeNewtabPrivacySaveError(
  listener: (errorMessage: string) => void
): () => void {
  saveErrorListeners.add(listener)
  return () => {
    saveErrorListeners.delete(listener)
  }
}

export function applyNewtabPrivacyModeFromStartup(rawValue: unknown): boolean {
  bindPrivacyStorageSyncListener()
  if (localMutationVersion > 0 || inFlightWrites > 0) {
    return privacyModeStore.getState()
  }
  const enabled = normalizeNewtabPrivacyMode(rawValue)
  hydrated = true
  lastPersistedEnabled = enabled
  applyPrivacyState(enabled)
  return enabled
}

export async function hydrateNewtabPrivacyMode(): Promise<boolean> {
  bindPrivacyStorageSyncListener()
  if (hydrated) {
    return privacyModeStore.getState()
  }
  if (hydrationPromise) {
    return hydrationPromise
  }
  const snapshotVersion = localMutationVersion
  hydrationPromise = (async () => {
    try {
      const result = await loadNewtabPrivacyModeDetailed()
      if (result.ok) {
        hydrated = true
        lastPersistedEnabled = result.enabled
        if (localMutationVersion === snapshotVersion && inFlightWrites === 0) {
          applyPrivacyState(result.enabled)
        }
      }
      return privacyModeStore.getState()
    } finally {
      hydrationPromise = null
    }
  })()
  return hydrationPromise
}

export async function setNewtabPrivacyMode(nextEnabled: boolean): Promise<NewtabPrivacySaveResult> {
  bindPrivacyStorageSyncListener()
  const normalized = Boolean(nextEnabled)
  const targetVersion = ++localMutationVersion
  applyPrivacyState(normalized)
  inFlightWrites += 1

  let saveResult: NewtabPrivacySaveResult = {
    enabled: normalized,
    ok: true,
    errorMessage: ''
  }

  const queuedWrite = writeQueue.then(async () => {
    if (localMutationVersion !== targetVersion) {
      saveResult = {
        enabled: privacyModeStore.getState(),
        ok: true,
        errorMessage: ''
      }
      return
    }
    saveResult = await saveNewtabPrivacyMode(normalized)
    if (saveResult.ok) {
      hydrated = true
      lastPersistedEnabled = normalized
      if (localMutationVersion === targetVersion) {
        writeNewtabPrivacyLocalMirror(normalized)
      }
      return
    }
    if (localMutationVersion === targetVersion) {
      applyPrivacyState(lastPersistedEnabled)
      notifyPrivacySaveError(saveResult.errorMessage)
    }
  })

  writeQueue = queuedWrite.catch(() => {})
  try {
    await queuedWrite
  } finally {
    inFlightWrites = Math.max(0, inFlightWrites - 1)
    if (inFlightWrites === 0 && missedExternalChange) {
      missedExternalChange = false
      scheduleReconcileAfterWrites()
    }
  }
  return saveResult
}

export async function toggleNewtabPrivacyMode(): Promise<NewtabPrivacySaveResult> {
  return setNewtabPrivacyMode(!privacyModeStore.getState())
}

export function __resetNewtabPrivacyStoreForTests(initialEnabled = false): void {
  hydrated = false
  hydrationPromise = null
  lastPersistedEnabled = Boolean(initialEnabled)
  localMutationVersion = 0
  inFlightWrites = 0
  missedExternalChange = false
  writeQueue = Promise.resolve()
  storageListenerBound = false
  saveErrorListeners.clear()
  privacyModeStore.setState(Boolean(initialEnabled))
}
