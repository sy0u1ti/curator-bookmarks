import { createUiViewStoreSlice, useUiViewStoreSlice } from '../shared/ui-view-store.js'
import type { BookmarkUrlPlaceholder } from '../shared/parameterized-bookmark.js'
import type { BookmarkQuickTagTarget } from '../ui/components/BookmarkQuickTagPopover'
import type { BookmarkPeekTarget } from '../ui/components/useBookmarkPeekHover'
import type {
  BookmarkAddMenuViewModel,
  BookmarkEditMenuViewModel,
  BookmarkFolderMenuViewModel
} from './bookmark-menu-view-models'

export interface NewtabBookmarkEditMenuView {
  sessionId: number
  closing: boolean
  focusAction: string
  focusFirst: boolean
  menu: BookmarkEditMenuViewModel
  onExitComplete: () => void
}

export interface NewtabBookmarkAddMenuView {
  sessionId: number
  closing: boolean
  focusFirst: boolean
  menu: BookmarkAddMenuViewModel
  onExitComplete: () => void
}

export interface NewtabBookmarkFolderMenuView {
  sessionId: number
  closing: boolean
  focusAction: string
  focusFirst: boolean
  menu: BookmarkFolderMenuViewModel
  onExitComplete: () => void
}

export interface NewtabBookmarkQrTarget {
  bookmarkId?: string
  title: string
  url: string
  returnFocusElement?: HTMLElement | null
}

export interface NewtabBookmarkReminderTarget {
  bookmarkId?: string
  title: string
  url: string
  returnFocusElement?: HTMLElement | null
  onScheduled?: (title: string, updatedExisting: boolean) => void
}

export interface NewtabBookmarkQuicklinkTarget {
  anchorElement: HTMLElement | null
  bookmarkId: string
  openInNewTab: boolean
  placeholders: BookmarkUrlPlaceholder[]
  returnFocusElement?: HTMLElement | null
  title: string
  url: string
  onSubmit: (expandedUrl: string, openInNewTab: boolean) => void
}

export interface NewtabBookmarkSnapshotTarget {
  bookmarkId: string
  title: string
  url: string
  returnFocusElement?: HTMLElement | null
  onPromoteBookmark?: () => Promise<string | null>
}

export interface NewtabBookmarkMenusView {
  add: NewtabBookmarkAddMenuView | null
  edit: NewtabBookmarkEditMenuView | null
  folder: NewtabBookmarkFolderMenuView | null
  peekTarget: BookmarkPeekTarget | null
  qrTarget: NewtabBookmarkQrTarget | null
  quicklinkTarget: NewtabBookmarkQuicklinkTarget | null
  quickTagTarget: BookmarkQuickTagTarget | null
  reminderTarget: NewtabBookmarkReminderTarget | null
  snapshotTarget: NewtabBookmarkSnapshotTarget | null
}

const EMPTY_VIEW: NewtabBookmarkMenusView = {
  add: null,
  edit: null,
  folder: null,
  peekTarget: null,
  qrTarget: null,
  quicklinkTarget: null,
  quickTagTarget: null,
  reminderTarget: null,
  snapshotTarget: null
}

const bookmarkMenusStore = createUiViewStoreSlice(
  'newtab',
  'bookmark-menus',
  EMPTY_VIEW
)

export function dispatchNewtabBookmarkEditMenuView(view: NewtabBookmarkEditMenuView | null): void {
  bookmarkMenusStore.setState((current) => ({
    ...current,
    edit: view
  }))
}

export function dispatchNewtabBookmarkAddMenuView(view: NewtabBookmarkAddMenuView | null): void {
  bookmarkMenusStore.setState((current) => ({
    ...current,
    add: view
  }))
}

export function dispatchNewtabBookmarkFolderMenuView(view: NewtabBookmarkFolderMenuView | null): void {
  bookmarkMenusStore.setState((current) => ({
    ...current,
    folder: view
  }))
}

export function dispatchNewtabBookmarkQrTarget(qrTarget: NewtabBookmarkQrTarget | null): void {
  bookmarkMenusStore.setState((current) => ({
    ...current,
    qrTarget
  }))
}

export function isNewtabBookmarkQrOpen(): boolean {
  return Boolean(bookmarkMenusStore.getState().qrTarget)
}

export function dispatchNewtabBookmarkReminderTarget(
  reminderTarget: NewtabBookmarkReminderTarget | null
): void {
  bookmarkMenusStore.setState((current) => ({
    ...current,
    reminderTarget
  }))
}

export function isNewtabBookmarkReminderOpen(): boolean {
  return Boolean(bookmarkMenusStore.getState().reminderTarget)
}

export function dispatchNewtabBookmarkQuicklinkTarget(
  quicklinkTarget: NewtabBookmarkQuicklinkTarget | null
): void {
  bookmarkMenusStore.setState((current) => ({
    ...current,
    quicklinkTarget
  }))
}

export function isNewtabBookmarkQuicklinkOpen(): boolean {
  return Boolean(bookmarkMenusStore.getState().quicklinkTarget)
}

export function dispatchNewtabBookmarkQuickTagTarget(
  quickTagTarget: BookmarkQuickTagTarget | null
): void {
  bookmarkMenusStore.setState((current) => ({
    ...current,
    quickTagTarget
  }))
}

export function isNewtabBookmarkQuickTagOpen(): boolean {
  return Boolean(bookmarkMenusStore.getState().quickTagTarget)
}

export function dispatchNewtabBookmarkPeekTarget(
  peekTarget: BookmarkPeekTarget | null
): void {
  bookmarkMenusStore.setState((current) => ({
    ...current,
    peekTarget
  }))
}

export function isNewtabBookmarkPeekOpen(): boolean {
  return Boolean(bookmarkMenusStore.getState().peekTarget)
}

export function dispatchNewtabBookmarkSnapshotTarget(
  snapshotTarget: NewtabBookmarkSnapshotTarget | null
): void {
  bookmarkMenusStore.setState((current) => ({
    ...current,
    snapshotTarget
  }))
}

export function isNewtabBookmarkSnapshotOpen(): boolean {
  return Boolean(bookmarkMenusStore.getState().snapshotTarget)
}

export function getNewtabBookmarkMenusView(): NewtabBookmarkMenusView {
  return bookmarkMenusStore.getState()
}

export function hasOpenNewtabBookmarkMenu(): boolean {
  const view = bookmarkMenusStore.getState()
  return Boolean(
    (view.add && !view.add.closing) ||
      (view.edit && !view.edit.closing) ||
      (view.folder && !view.folder.closing)
  )
}

export function dispatchNewtabBookmarkEditMenuClosing(): void {
  const bookmarkMenusView = bookmarkMenusStore.getState()
  if (!bookmarkMenusView.edit || bookmarkMenusView.edit.closing) {
    return
  }

  bookmarkMenusStore.setState({
    ...bookmarkMenusView,
    edit: {
      ...bookmarkMenusView.edit,
      closing: true,
      focusAction: '',
      focusFirst: false
    }
  })
}

export function dispatchNewtabBookmarkAddMenuClosing(): void {
  const bookmarkMenusView = bookmarkMenusStore.getState()
  if (!bookmarkMenusView.add || bookmarkMenusView.add.closing) {
    return
  }

  bookmarkMenusStore.setState({
    ...bookmarkMenusView,
    add: {
      ...bookmarkMenusView.add,
      closing: true,
      focusFirst: false
    }
  })
}

export function dispatchNewtabBookmarkFolderMenuClosing(): void {
  const bookmarkMenusView = bookmarkMenusStore.getState()
  if (!bookmarkMenusView.folder || bookmarkMenusView.folder.closing) {
    return
  }

  bookmarkMenusStore.setState({
    ...bookmarkMenusView,
    folder: {
      ...bookmarkMenusView.folder,
      closing: true,
      focusAction: '',
      focusFirst: false
    }
  })
}

export function useNewtabBookmarkMenusView(): NewtabBookmarkMenusView {
  return useUiViewStoreSlice(bookmarkMenusStore)
}
