import { createUiViewStoreSlice, useUiViewStoreSlice } from '../../shared/ui-view-store.js'
import type { RecycleBinState } from './recycle-bin-types.js'

const defaultRecycleBinState: RecycleBinState = {
  disabled: false,
  entries: [],
  restoreFeedback: null,
  selectedIds: new Set(),
  status: 'loading'
}

const recycleBinStore = createUiViewStoreSlice(
  'options',
  'recycle-bin',
  defaultRecycleBinState
)

export function publishRecycleBin(state: RecycleBinState): void {
  recycleBinStore.setState(state)
}

/** @esbuild-test */
export function getRecycleBinState(): RecycleBinState {
  return recycleBinStore.getState()
}

export function useRecycleBinState(): RecycleBinState {
  return useUiViewStoreSlice(recycleBinStore)
}
