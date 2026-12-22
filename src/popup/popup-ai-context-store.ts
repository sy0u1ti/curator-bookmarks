import type { AiContextPackBookmarkInput } from '../shared/ai-context-pack.js'
import { createUiViewStoreSlice, useUiViewStoreSlice } from '../shared/ui-view-store.js'
import { setPopupInboxOpen } from './popup-inbox-state.js'
import { setPopupOpenTabsOpen } from './popup-open-tabs-state.js'
import { setPopupReadLaterOpen } from './popup-read-later-state.js'

export interface PopupAiContextPackState {
  open: boolean
  scopeLabel: string
  bookmarks: AiContextPackBookmarkInput[]
}

const EMPTY_STATE: PopupAiContextPackState = {
  open: false,
  scopeLabel: '',
  bookmarks: []
}

const aiContextPackSlice = createUiViewStoreSlice<PopupAiContextPackState>(
  'popup',
  'ai-context-pack',
  EMPTY_STATE
)

const openExclusiveHooks = new Set<() => void>()

export function registerPopupAiContextPackOpenHook(hook: () => void): () => void {
  openExclusiveHooks.add(hook)
  return () => {
    openExclusiveHooks.delete(hook)
  }
}

export function openPopupAiContextPack(input: {
  scopeLabel: string
  bookmarks: AiContextPackBookmarkInput[]
}): void {
  setPopupInboxOpen(false)
  setPopupOpenTabsOpen(false)
  setPopupReadLaterOpen(false)
  for (const hook of openExclusiveHooks) {
    hook()
  }
  aiContextPackSlice.setState({
    open: true,
    scopeLabel: String(input.scopeLabel || '').trim() || '书签资料',
    bookmarks: input.bookmarks
  })
}

export function closePopupAiContextPack(): void {
  const current = aiContextPackSlice.getState()
  if (!current.open) return
  aiContextPackSlice.setState({
    ...current,
    open: false
  })
}

export function clearPopupAiContextPackPayload(): void {
  const current = aiContextPackSlice.getState()
  if (current.open || (!current.bookmarks.length && !current.scopeLabel)) return
  aiContextPackSlice.setState(EMPTY_STATE)
}

export function restorePopupAiContextPackFocus(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return
  }
  window.requestAnimationFrame(() => {
    const toggle = document.getElementById('open-ai-context-pack')
    const rect = toggle?.getBoundingClientRect()
    const visible = Boolean(
      toggle &&
        toggle.isConnected &&
        !toggle.closest('[hidden]') &&
        rect &&
        rect.width > 0 &&
        rect.height > 0 &&
        toggle.getClientRects().length > 0
    )
    const target = visible ? toggle : document.getElementById('search-input')
    target?.focus({ preventScroll: true })
  })
}

export function isPopupAiContextPackOpen(): boolean {
  return aiContextPackSlice.getState().open
}

export function usePopupAiContextPackState(): PopupAiContextPackState {
  return useUiViewStoreSlice(aiContextPackSlice)
}

export function usePopupAiContextPackOpen(): boolean {
  return useUiViewStoreSlice(aiContextPackSlice, (state) => state.open)
}
