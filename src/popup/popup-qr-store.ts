import { createUiViewStoreSlice, useUiViewStoreSlice } from '../shared/ui-view-store.js'

const popupBookmarkQrOpenStore = createUiViewStoreSlice('popup', 'bookmark-qr-open', false)

export function setPopupBookmarkQrOpen(open: boolean): void {
  popupBookmarkQrOpenStore.setState(open)
}

export function isPopupBookmarkQrOpen(): boolean {
  return popupBookmarkQrOpenStore.getState()
}

export function usePopupBookmarkQrOpen(): boolean {
  return useUiViewStoreSlice(popupBookmarkQrOpenStore)
}
