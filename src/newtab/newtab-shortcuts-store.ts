import { createUiViewStoreSlice, useUiViewStoreSlice } from '../shared/ui-view-store.js'

const newtabShortcutsModalStore = createUiViewStoreSlice<boolean>(
  'newtab',
  'shortcuts-modal-open',
  false
)

export function isNewtabShortcutsOpen(): boolean {
  return newtabShortcutsModalStore.getState()
}

export function openNewtabShortcutsModal(): void {
  if (newtabShortcutsModalStore.getState()) {
    return
  }
  newtabShortcutsModalStore.setState(true)
}

export function closeNewtabShortcutsModal(): void {
  if (!newtabShortcutsModalStore.getState()) {
    return
  }
  newtabShortcutsModalStore.setState(false)
}

export function toggleNewtabShortcutsModal(): boolean {
  const nextOpen = !newtabShortcutsModalStore.getState()
  newtabShortcutsModalStore.setState(nextOpen)
  return nextOpen
}

export function useNewtabShortcutsOpen(): boolean {
  return useUiViewStoreSlice(newtabShortcutsModalStore)
}
