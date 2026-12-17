import { createUiViewStoreSlice, useUiViewStoreSlice } from '../shared/ui-view-store.js'
import type { ExtractedBookmarkData } from '../shared/types.js'
import type { BatchRecycleBookmarkInput } from '../shared/recycle-bin.js'

export interface BookmarkPasteRequest {
  text: string
  folderId: string
  library: ExtractedBookmarkData
  onSaved: (entries: BatchRecycleBookmarkInput[]) => void
}

const pasteStore = createUiViewStoreSlice<BookmarkPasteRequest | null>('newtab', 'bookmark-paste', null)

export function setBookmarkPasteRequest(request: BookmarkPasteRequest | null) {
  pasteStore.setState(request)
}

export function isBookmarkPasteOpen() {
  return Boolean(pasteStore.getState())
}

export function useBookmarkPasteRequest() {
  return useUiViewStoreSlice(pasteStore)
}
