import { queryCurrentWindowRawTabs, type RawOpenTabLike } from '../shared/open-tabs-workspace.js'
import { createUiViewStoreSlice, useUiViewStoreSlice } from '../shared/ui-view-store.js'
import { hasOpenTabsPermission } from './open-tabs-permission.js'
import { closePopupAiContextPack } from './popup-ai-context-store.js'
import { setPopupReadLaterOpen } from './popup-read-later-state.js'

interface PopupOpenTabsState {
  open: boolean
}

export interface PopupOpenTabsCacheSnapshot {
  hydrated: boolean
  permissionGranted: boolean | null
  rawTabs: RawOpenTabLike[]
}

const popupOpenTabsStore = createUiViewStoreSlice<PopupOpenTabsState>('popup', 'open-tabs', {
  open: false
})

let openTabsCache: PopupOpenTabsCacheSnapshot = {
  hydrated: false,
  permissionGranted: null,
  rawTabs: []
}
let inFlightPrefetch: Promise<PopupOpenTabsCacheSnapshot> | null = null

export function getPopupOpenTabsCache(): PopupOpenTabsCacheSnapshot {
  return openTabsCache
}

export function setPopupOpenTabsCache(next: {
  permissionGranted: boolean
  rawTabs: RawOpenTabLike[]
}): void {
  openTabsCache = {
    hydrated: true,
    permissionGranted: next.permissionGranted,
    rawTabs: next.permissionGranted ? [...next.rawTabs] : []
  }
}

export function prefetchPopupOpenTabsSnapshot(options?: { force?: boolean }): Promise<PopupOpenTabsCacheSnapshot> {
  if (!options?.force && openTabsCache.hydrated) {
    return Promise.resolve(openTabsCache)
  }
  if (inFlightPrefetch) {
    return inFlightPrefetch
  }
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) {
    return Promise.resolve(openTabsCache)
  }
  const request = (async (): Promise<PopupOpenTabsCacheSnapshot> => {
    try {
      const granted = await hasOpenTabsPermission()
      if (!granted) {
        setPopupOpenTabsCache({ permissionGranted: false, rawTabs: [] })
        return openTabsCache
      }
      const rawTabs = await queryCurrentWindowRawTabs()
      setPopupOpenTabsCache({ permissionGranted: true, rawTabs })
      return openTabsCache
    } catch {
      return openTabsCache
    }
  })()
  inFlightPrefetch = request
  void request.finally(() => {
    if (inFlightPrefetch === request) {
      inFlightPrefetch = null
    }
  })
  return request
}

export function isPopupOpenTabsOpen(): boolean {
  return popupOpenTabsStore.getState().open
}

export function setPopupOpenTabsOpen(open: boolean): void {
  const next = Boolean(open)
  if (next) {
    setPopupReadLaterOpen(false)
    closePopupAiContextPack()
  }
  if (popupOpenTabsStore.getState().open === next) return
  popupOpenTabsStore.setState({ open: next })
}

export function usePopupOpenTabsOpen(): boolean {
  return useUiViewStoreSlice(popupOpenTabsStore, (state) => state.open)
}
