import { useSyncExternalStore } from 'react'
import type { BookmarkTagIndex } from '../shared/bookmark-tags'
import { createUiViewStoreSlice } from '../shared/ui-view-store'
import type { BookmarkQuickTagTarget } from '../ui/components/BookmarkQuickTagPopover'

interface PopupQuickTagState {
  target: BookmarkQuickTagTarget | null
  tagIndex: BookmarkTagIndex | null
}

const popupQuickTagStore = createUiViewStoreSlice<PopupQuickTagState>(
  'popup',
  'quick-tag',
  { target: null, tagIndex: null }
)

export function openPopupQuickTag(
  target: BookmarkQuickTagTarget,
  tagIndex: BookmarkTagIndex | null = null
): void {
  popupQuickTagStore.setState({ target, tagIndex })
}

export function syncPopupQuickTagIndex(tagIndex: BookmarkTagIndex | null): void {
  const current = popupQuickTagStore.getState()
  if (current.tagIndex === tagIndex) return
  popupQuickTagStore.setState({ ...current, tagIndex })
}

export function closePopupQuickTag(): void {
  const current = popupQuickTagStore.getState()
  if (!current.target) return
  popupQuickTagStore.setState({ ...current, target: null })
}

export function resetPopupQuickTagState(): void {
  popupQuickTagStore.setState({ target: null, tagIndex: null })
}

export function getPopupQuickTagTarget(): BookmarkQuickTagTarget | null {
  return popupQuickTagStore.getState().target
}

export function isPopupQuickTagOpen(): boolean {
  return Boolean(popupQuickTagStore.getState().target)
}

export function usePopupQuickTagState(): PopupQuickTagState {
  return useSyncExternalStore(
    popupQuickTagStore.subscribe,
    () => popupQuickTagStore.getState(),
    () => popupQuickTagStore.getState()
  )
}
