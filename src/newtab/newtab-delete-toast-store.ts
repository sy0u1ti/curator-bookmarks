import { createUiViewStoreSlice, useUiViewStoreSlice } from '../shared/ui-view-store.js'

export interface NewtabDeleteToastView {
  bookmarkLabel: string
  busy: boolean
  detail: string
  showRecycleAction?: boolean
  showUndoAction?: boolean
  title?: string
  tone?: 'success' | 'error'
  undoAriaLabel?: string
}

export interface NewtabNoticeToastView {
  actionLabel?: string
  countdownMs?: number
  detail: string
  onAction?: () => void
  title: string
  tone?: 'success' | 'error'
}

export interface NewtabDeleteToastActions {
  onDismissDelete?: () => void
  onDismissNotice?: () => void
  onOpenRecycle: () => void
  onUndo: () => void
}

const EMPTY_ACTIONS: NewtabDeleteToastActions = {
  onOpenRecycle: () => {},
  onUndo: () => {}
}

let deleteToastActions: NewtabDeleteToastActions = EMPTY_ACTIONS
const deleteToastStore = createUiViewStoreSlice<NewtabDeleteToastView | null>(
  'newtab',
  'delete-toast',
  null
)
const noticeToastStore = createUiViewStoreSlice<NewtabNoticeToastView | null>(
  'newtab',
  'notice-toast',
  null
)

export function registerNewtabDeleteToastActions(actions: NewtabDeleteToastActions): () => void {
  deleteToastActions = actions
  return () => {
    if (deleteToastActions === actions) {
      deleteToastActions = EMPTY_ACTIONS
    }
  }
}

export function dispatchNewtabDeleteToastView(view: NewtabDeleteToastView | null): void {
  deleteToastStore.setState(view)
}

export function useNewtabDeleteToastView(): NewtabDeleteToastView | null {
  return useUiViewStoreSlice(deleteToastStore)
}

export function dispatchNewtabNoticeToastView(view: NewtabNoticeToastView | null): void {
  noticeToastStore.setState(view)
}

export function useNewtabNoticeToastView(): NewtabNoticeToastView | null {
  return useUiViewStoreSlice(noticeToastStore)
}

export function dispatchNewtabDeleteToastUndo(): void {
  deleteToastActions.onUndo()
}

export function dispatchNewtabDeleteToastOpenRecycle(): void {
  deleteToastActions.onOpenRecycle()
}

export function dispatchNewtabDeleteToastDismiss(): void {
  if (deleteToastActions.onDismissDelete) {
    deleteToastActions.onDismissDelete()
    return
  }
  deleteToastStore.setState(null)
}

export function dismissNewtabNoticeToast(): void {
  if (deleteToastActions.onDismissNotice) {
    deleteToastActions.onDismissNotice()
    return
  }
  noticeToastStore.setState(null)
}
