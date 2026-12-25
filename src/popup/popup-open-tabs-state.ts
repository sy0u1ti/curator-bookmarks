import {
  queryCurrentWindowRawTabs,
  type ArchiveOpenTabsResult,
  type RawOpenTabLike
} from '../shared/open-tabs-workspace.js'
import type { UndoOpenTabsArchiveResult } from '../shared/open-tabs-archive-undo.js'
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

type PopupOpenTabsBusyOperation = 'archive' | 'undo' | null

export interface PopupOpenTabsArchiveState {
  operationId: number
  result: ArchiveOpenTabsResult
  summaryMessage: string
  tone: 'success' | 'warning'
  undoResult: UndoOpenTabsArchiveResult | null
}

interface PopupOpenTabsArchiveStoreState {
  current: PopupOpenTabsArchiveState | null
  busyOperation: PopupOpenTabsBusyOperation
  activeOperationId: number | null
  nextOperationId: number
}

const popupOpenTabsStore = createUiViewStoreSlice<PopupOpenTabsState>('popup', 'open-tabs', {
  open: false
})

const popupOpenTabsArchiveStore = createUiViewStoreSlice<PopupOpenTabsArchiveStoreState>(
  'popup',
  'open-tabs-archive',
  {
    current: null,
    busyOperation: null,
    activeOperationId: null,
    nextOperationId: 1
  }
)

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

export function getPopupOpenTabsArchiveStoreState(): PopupOpenTabsArchiveStoreState {
  return popupOpenTabsArchiveStore.getState()
}

export function usePopupOpenTabsArchiveStoreState(): PopupOpenTabsArchiveStoreState {
  return useUiViewStoreSlice(popupOpenTabsArchiveStore, (state) => state)
}

export function tryAcquireOpenTabsArchiveOperation(
  kind: 'archive' | 'undo',
  expectedCurrentOperationId?: number
): number | null {
  const state = popupOpenTabsArchiveStore.getState()
  if (state.busyOperation !== null) {
    return null
  }
  if (kind === 'undo') {
    if (!state.current || state.current.undoResult) return null
    if (
      typeof expectedCurrentOperationId === 'number' &&
      state.current.operationId !== expectedCurrentOperationId
    ) {
      return null
    }
  }
  const opId = state.nextOperationId
  popupOpenTabsArchiveStore.setState({
    ...state,
    busyOperation: kind,
    activeOperationId: opId,
    nextOperationId: opId + 1
  })
  return opId
}

export function commitOpenTabsArchiveSuccess(
  opId: number,
  payload: Omit<PopupOpenTabsArchiveState, 'operationId' | 'undoResult'>
): boolean {
  const state = popupOpenTabsArchiveStore.getState()
  if (state.busyOperation !== 'archive' || state.activeOperationId !== opId) {
    return false
  }
  popupOpenTabsArchiveStore.setState({
    ...state,
    current: {
      operationId: opId,
      result: payload.result,
      summaryMessage: payload.summaryMessage,
      tone: payload.tone,
      undoResult: null
    },
    busyOperation: null,
    activeOperationId: null
  })
  return true
}

export function commitOpenTabsUndoResult(
  opId: number,
  targetRecordOperationId: number,
  undoResult: UndoOpenTabsArchiveResult
): boolean {
  const state = popupOpenTabsArchiveStore.getState()
  if (state.busyOperation !== 'undo' || state.activeOperationId !== opId) {
    return false
  }
  const matchesCurrent = state.current?.operationId === targetRecordOperationId
  popupOpenTabsArchiveStore.setState({
    ...state,
    current: matchesCurrent && state.current ? { ...state.current, undoResult } : state.current,
    busyOperation: null,
    activeOperationId: null
  })
  return matchesCurrent
}

export function releaseOpenTabsArchiveOperation(opId: number): void {
  const state = popupOpenTabsArchiveStore.getState()
  if (state.activeOperationId !== opId) return
  popupOpenTabsArchiveStore.setState({
    ...state,
    busyOperation: null,
    activeOperationId: null
  })
}

export function dismissPopupOpenTabsArchiveState(): void {
  const state = popupOpenTabsArchiveStore.getState()
  if (state.busyOperation !== null || state.current === null) return
  popupOpenTabsArchiveStore.setState({
    ...state,
    current: null
  })
}
