import { createUiViewStoreSlice, useUiViewStoreSlice } from '../shared/ui-view-store.js'
import { closePopupAiContextPack } from './popup-ai-context-store.js'
import { setPopupOpenTabsOpen } from './popup-open-tabs-state.js'
import { setPopupReadLaterOpen } from './popup-read-later-state.js'

const popupInboxOpenStore = createUiViewStoreSlice<boolean>('popup', 'inbox-open', false)

export function isPopupInboxOpen(): boolean {
  return popupInboxOpenStore.getState()
}

export function setPopupInboxOpen(open: boolean): void {
  if (open) {
    setPopupOpenTabsOpen(false)
    setPopupReadLaterOpen(false)
    closePopupAiContextPack()
  }
  if (popupInboxOpenStore.getState() !== open) {
    popupInboxOpenStore.setState(open)
  }
}

export function usePopupInboxOpen(): boolean {
  return useUiViewStoreSlice(popupInboxOpenStore, (open) => open)
}
