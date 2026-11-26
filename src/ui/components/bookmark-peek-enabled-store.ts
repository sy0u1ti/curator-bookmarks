import { useEffect } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import {
  BOOKMARK_PEEK_ENABLED_STORAGE_KEY,
  loadBookmarkPeekEnabled,
  resolveBookmarkPeekEnabled,
  saveBookmarkPeekEnabled
} from '../../shared/bookmark-peek.js'

export interface BookmarkPeekEnabledState {
  enabled: boolean
  loading: boolean
  saving: boolean
  error: string
}

function hasExtensionLocalStorage(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.storage?.local)
}

const bookmarkPeekEnabledStore = createStore<BookmarkPeekEnabledState>()(() => ({
  enabled: true,
  loading: hasExtensionLocalStorage(),
  saving: false,
  error: ''
}))

let hydrated = !hasExtensionLocalStorage()
let hydrationPromise: Promise<boolean> | null = null
let lastPersistedEnabled = true
let localMutationVersion = 0
let inFlightWrites = 0
let missedExternalChange = false
let storageListenerBound = false
let writeQueue: Promise<void> = Promise.resolve()

function bindStorageListener(): void {
  if (storageListenerBound || typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
    return
  }
  storageListenerBound = true
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !(BOOKMARK_PEEK_ENABLED_STORAGE_KEY in changes)) {
      return
    }
    if (inFlightWrites > 0) {
      missedExternalChange = true
      return
    }
    const nextEnabled = resolveBookmarkPeekEnabled(changes[BOOKMARK_PEEK_ENABLED_STORAGE_KEY].newValue)
    hydrated = true
    lastPersistedEnabled = nextEnabled
    bookmarkPeekEnabledStore.setState({
      enabled: nextEnabled,
      loading: false,
      error: ''
    })
  })
}

function scheduleReconcileAfterWrites(): void {
  const versionAtSchedule = localMutationVersion
  void loadBookmarkPeekEnabled()
    .then((persisted) => {
      if (inFlightWrites > 0 || localMutationVersion !== versionAtSchedule) {
        return
      }
      hydrated = true
      lastPersistedEnabled = persisted
      bookmarkPeekEnabledStore.setState({
        enabled: persisted,
        loading: false,
        error: ''
      })
    })
    .catch((error) => {
      console.warn('[BookmarkPeek] 同步外部速览设置失败。', error)
    })
}

export function getBookmarkPeekEnabledState(): BookmarkPeekEnabledState {
  return bookmarkPeekEnabledStore.getState()
}

export function isBookmarkPeekEffectivelyEnabled(): boolean {
  const state = bookmarkPeekEnabledStore.getState()
  return !state.loading && state.enabled
}

export async function hydrateBookmarkPeekEnabled(): Promise<boolean> {
  bindStorageListener()
  if (!hasExtensionLocalStorage()) {
    hydrated = true
    if (bookmarkPeekEnabledStore.getState().loading) {
      bookmarkPeekEnabledStore.setState({ loading: false })
    }
    return bookmarkPeekEnabledStore.getState().enabled
  }
  if (hydrated) {
    return bookmarkPeekEnabledStore.getState().enabled
  }
  if (hydrationPromise) {
    return hydrationPromise
  }
  const versionAtStart = localMutationVersion
  hydrationPromise = (async () => {
    try {
      const persisted = await loadBookmarkPeekEnabled()
      hydrated = true
      if (localMutationVersion === versionAtStart && inFlightWrites === 0) {
        lastPersistedEnabled = persisted
        bookmarkPeekEnabledStore.setState({
          enabled: persisted,
          loading: false,
          error: ''
        })
      } else {
        bookmarkPeekEnabledStore.setState({ loading: false })
      }
      return bookmarkPeekEnabledStore.getState().enabled
    } catch (error) {
      console.warn('[BookmarkPeek] 读取书签速览设置失败。', error)
      bookmarkPeekEnabledStore.setState({
        loading: false,
        error: '书签速览设置读取失败。'
      })
      return bookmarkPeekEnabledStore.getState().enabled
    } finally {
      hydrationPromise = null
    }
  })()
  return hydrationPromise
}

export function setBookmarkPeekEnabled(nextEnabled: boolean): Promise<boolean> {
  bindStorageListener()
  const normalized = Boolean(nextEnabled)
  localMutationVersion += 1
  const mutationVersion = localMutationVersion
  inFlightWrites += 1
  bookmarkPeekEnabledStore.setState({
    enabled: normalized,
    loading: false,
    saving: true,
    error: ''
  })

  const task = writeQueue.then(async () => {
    try {
      const saved = await saveBookmarkPeekEnabled(normalized)
      hydrated = true
      lastPersistedEnabled = saved
      return true
    } catch (error) {
      console.warn('[BookmarkPeek] 保存书签速览设置失败。', error)
      if (localMutationVersion === mutationVersion) {
        bookmarkPeekEnabledStore.setState({
          enabled: lastPersistedEnabled,
          error: '书签速览设置保存失败。'
        })
      }
      return false
    } finally {
      inFlightWrites = Math.max(0, inFlightWrites - 1)
      if (inFlightWrites === 0) {
        bookmarkPeekEnabledStore.setState({ saving: false })
        if (missedExternalChange) {
          missedExternalChange = false
          scheduleReconcileAfterWrites()
        }
      }
    }
  })

  writeQueue = task.then(() => undefined, () => undefined)
  return task
}

export function useBookmarkPeekEnabledState(): BookmarkPeekEnabledState {
  const state = useStore(bookmarkPeekEnabledStore)
  useEffect(() => {
    void hydrateBookmarkPeekEnabled()
  }, [])
  return state
}

export function resetBookmarkPeekEnabledStoreForTests(initial?: Partial<BookmarkPeekEnabledState>): void {
  hydrated = !hasExtensionLocalStorage()
  hydrationPromise = null
  lastPersistedEnabled = initial?.enabled ?? true
  localMutationVersion = 0
  inFlightWrites = 0
  missedExternalChange = false
  storageListenerBound = false
  writeQueue = Promise.resolve()
  bookmarkPeekEnabledStore.setState({
    enabled: initial?.enabled ?? true,
    loading: initial?.loading ?? hasExtensionLocalStorage(),
    saving: initial?.saving ?? false,
    error: initial?.error ?? ''
  })
}
