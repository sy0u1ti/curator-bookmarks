import { createUiViewStoreSlice, useUiViewStoreSlice } from '../shared/ui-view-store.js'
import type {
  NewTabBookmarkItem,
  NewTabRecordOpenHandler
} from './components/widgets/types.js'

export type NewtabBookmarkInboxTab = 'inbox' | 'read-later' | 'reminders'

export interface NewtabBookmarkInboxView {
  open: boolean
  activeTab: NewtabBookmarkInboxTab
  bookmarks: readonly NewTabBookmarkItem[]
  openInNewTab: boolean
}

export interface NewtabBookmarkInboxActions {
  onOpenInboxPage: () => void
  onRecordOpen?: NewTabRecordOpenHandler
  onBookmarkCreated?: () => void
}

const INITIAL_VIEW: NewtabBookmarkInboxView = {
  open: false,
  activeTab: 'inbox',
  bookmarks: [],
  openInNewTab: false
}

const EMPTY_ACTIONS: NewtabBookmarkInboxActions = {
  onOpenInboxPage: () => {}
}

let inboxActions: NewtabBookmarkInboxActions = EMPTY_ACTIONS

const inboxPopoverStore = createUiViewStoreSlice<NewtabBookmarkInboxView>(
  'newtab',
  'bookmark-inbox-popover',
  INITIAL_VIEW
)

export function registerNewtabBookmarkInboxActions(
  actions: NewtabBookmarkInboxActions
): () => void {
  inboxActions = actions
  return () => {
    if (inboxActions === actions) {
      inboxActions = EMPTY_ACTIONS
    }
  }
}

export function getNewtabBookmarkInboxActions(): NewtabBookmarkInboxActions {
  return inboxActions
}

export function dispatchNewtabBookmarkInboxContext(context: {
  bookmarks: readonly NewTabBookmarkItem[]
  openInNewTab: boolean
}): void {
  const current = inboxPopoverStore.getState()
  if (
    current.bookmarks === context.bookmarks &&
    current.openInNewTab === context.openInNewTab
  ) {
    return
  }
  inboxPopoverStore.setState({
    ...current,
    bookmarks: context.bookmarks,
    openInNewTab: context.openInNewTab
  })
}

export function setNewtabBookmarkInboxOpen(
  open: boolean,
  tab?: NewtabBookmarkInboxTab
): void {
  const current = inboxPopoverStore.getState()
  const nextTab = tab ?? current.activeTab
  if (current.open === open && current.activeTab === nextTab) {
    return
  }
  inboxPopoverStore.setState({
    ...current,
    open,
    activeTab: nextTab
  })
}

export function setNewtabBookmarkInboxTab(activeTab: NewtabBookmarkInboxTab): void {
  const current = inboxPopoverStore.getState()
  if (current.activeTab === activeTab) {
    return
  }
  inboxPopoverStore.setState({
    ...current,
    activeTab
  })
}

export function openNewtabBookmarkInbox(tab: NewtabBookmarkInboxTab = 'inbox'): void {
  setNewtabBookmarkInboxOpen(true, tab)
}

export function closeNewtabBookmarkInbox(): void {
  setNewtabBookmarkInboxOpen(false)
}

export function getNewtabBookmarkInboxView(): NewtabBookmarkInboxView {
  return inboxPopoverStore.getState()
}

export function useNewtabBookmarkInboxView(): NewtabBookmarkInboxView {
  return useUiViewStoreSlice(inboxPopoverStore)
}
