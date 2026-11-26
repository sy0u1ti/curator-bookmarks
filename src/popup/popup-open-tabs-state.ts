import { createUiViewStoreSlice, useUiViewStoreSlice } from '../shared/ui-view-store.js'

interface PopupOpenTabsState {
  open: boolean
}

const popupOpenTabsStore = createUiViewStoreSlice<PopupOpenTabsState>('popup', 'open-tabs', {
  open: false
})

export function isPopupOpenTabsOpen(): boolean {
  return popupOpenTabsStore.getState().open
}

export function setPopupOpenTabsOpen(open: boolean): void {
  const next = Boolean(open)
  if (popupOpenTabsStore.getState().open === next) return
  popupOpenTabsStore.setState({ open: next })
}

export function usePopupOpenTabsOpen(): boolean {
  return useUiViewStoreSlice(popupOpenTabsStore, (state) => state.open)
}
