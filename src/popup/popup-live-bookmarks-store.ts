import {
  buildInboxSelectableFoldersFromList,
  buildLiveBookmarkIdSetFromItems,
  type InboxSelectableFolder,
  type InboxSelectableFolderLike
} from '../shared/inbox-client.js'
import { createUiViewStoreSlice, useUiViewStoreSlice } from '../shared/ui-view-store.js'

export interface PopupLiveBookmarkLike {
  id?: string | null
  url?: string
  path?: string
}

export interface PopupLiveBookmarksSnapshot {
  ready: boolean
  bookmarks: readonly PopupLiveBookmarkLike[]
  liveBookmarkIds: ReadonlySet<string> | null
  selectableFolders: readonly InboxSelectableFolder[]
}

const EMPTY_SNAPSHOT: PopupLiveBookmarksSnapshot = {
  ready: false,
  bookmarks: [],
  liveBookmarkIds: null,
  selectableFolders: []
}

const popupLiveBookmarksStore = createUiViewStoreSlice<PopupLiveBookmarksSnapshot>(
  'popup',
  'live-bookmarks',
  EMPTY_SNAPSHOT
)

export function publishPopupLiveBookmarksSnapshot(
  bookmarks: ReadonlyArray<PopupLiveBookmarkLike>,
  folders: ReadonlyArray<InboxSelectableFolderLike>
): void {
  popupLiveBookmarksStore.setState({
    ready: true,
    bookmarks,
    liveBookmarkIds: buildLiveBookmarkIdSetFromItems(bookmarks),
    selectableFolders: buildInboxSelectableFoldersFromList(folders)
  })
}

export function resetPopupLiveBookmarksSnapshot(): void {
  popupLiveBookmarksStore.setState(EMPTY_SNAPSHOT)
}

export function getPopupLiveBookmarksSnapshot(): PopupLiveBookmarksSnapshot {
  return popupLiveBookmarksStore.getState()
}

export function usePopupLiveBookmarksSnapshot(): PopupLiveBookmarksSnapshot {
  return useUiViewStoreSlice(popupLiveBookmarksStore, (snapshot) => snapshot)
}
