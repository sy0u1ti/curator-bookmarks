import { createUiViewStoreSlice, useUiViewStoreSlice } from '../shared/ui-view-store.js'

const zenModeStore = createUiViewStoreSlice<boolean>(
  'newtab',
  'zen-mode',
  false
)

export function getNewtabZenMode(): boolean {
  return zenModeStore.getState()
}

export function setNewtabZenMode(nextActive: boolean): void {
  const normalized = Boolean(nextActive)
  if (zenModeStore.getState() === normalized) {
    return
  }
  zenModeStore.setState(normalized)
}

export function toggleNewtabZenMode(): boolean {
  const nextActive = !zenModeStore.getState()
  zenModeStore.setState(nextActive)
  return nextActive
}

export function useNewtabZenMode(): boolean {
  return useUiViewStoreSlice(zenModeStore)
}
