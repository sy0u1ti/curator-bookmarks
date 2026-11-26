import { useCallback, useEffect, useMemo, type RefObject } from 'react'
import type { BookmarkTagIndex } from '../../shared/bookmark-tags'
import { BookmarkQuickTagPopover } from '../../ui/components/BookmarkQuickTagPopover'
import { usePopupModalsView, usePopupQuicklinkView } from '../popup-controller-store'
import { usePopupInboxOpen } from '../popup-inbox-state'
import { usePopupOpenTabsOpen } from '../popup-open-tabs-state'
import { usePopupReadLaterOpen } from '../popup-read-later-state'
import {
  closePopupQuickTag,
  syncPopupQuickTagIndex,
  usePopupQuickTagState
} from '../popup-quick-tag-state'
import { usePopupSyncOpen } from '../popup-sync-state'
import { usePopupKeyboardHelpOpen } from '../popup-workspace-state'
import type { PopupContentMainRowViewModel } from './PopupViewModels'

function isVisibleElement(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected || el.closest('[hidden]')) return false
  const rect = el.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0 && el.getClientRects().length > 0
}

export interface PopupQuickTagHostProps {
  contextMenuOpen: boolean
  dialogOpen: boolean
  mainListRef: RefObject<HTMLDivElement | null>
  mainRows: readonly PopupContentMainRowViewModel[]
  portalContainer: HTMLElement | null
  reorderActive: boolean
  selectionMode: boolean
  onTagIndexChange: (nextIndex: BookmarkTagIndex) => void
  onRestoreFocus: (element?: HTMLElement | null) => void
}

export function PopupQuickTagHost({
  contextMenuOpen,
  dialogOpen,
  mainListRef,
  mainRows,
  portalContainer,
  reorderActive,
  selectionMode,
  onTagIndexChange,
  onRestoreFocus
}: PopupQuickTagHostProps) {
  const { target, tagIndex } = usePopupQuickTagState()
  const modalsOpen = usePopupModalsView().open
  const quicklinkOpen = Boolean(usePopupQuicklinkView())
  const inboxOpen = usePopupInboxOpen()
  const openTabsOpen = usePopupOpenTabsOpen()
  const readLaterOpen = usePopupReadLaterOpen()
  const syncOpen = usePopupSyncOpen()
  const keyboardHelpOpen = usePopupKeyboardHelpOpen()

  const suppressed =
    dialogOpen ||
    modalsOpen ||
    quicklinkOpen ||
    inboxOpen ||
    openTabsOpen ||
    readLaterOpen ||
    syncOpen ||
    keyboardHelpOpen ||
    contextMenuOpen ||
    reorderActive ||
    selectionMode

  const rowIds = useMemo(() => {
    const set = new Set<string>()
    for (const row of mainRows) set.add(row.bookmarkId)
    return set
  }, [mainRows])

  const handleClose = useCallback(
    (options?: { restoreFocus?: boolean }) => {
      const returnFocusElement = target?.returnFocusElement || target?.anchorElement || null
      closePopupQuickTag()
      if (options?.restoreFocus && returnFocusElement) {
        onRestoreFocus(returnFocusElement)
      }
    },
    [onRestoreFocus, target]
  )

  const handleTagIndexChange = useCallback(
    (nextIndex: BookmarkTagIndex) => {
      syncPopupQuickTagIndex(nextIndex)
      onTagIndexChange(nextIndex)
    },
    [onTagIndexChange]
  )

  useEffect(() => {
    if (suppressed && target) {
      closePopupQuickTag()
    }
  }, [suppressed, target])

  useEffect(() => {
    if (target && !rowIds.has(target.bookmarkId)) {
      closePopupQuickTag()
    }
  }, [rowIds, target])

  useEffect(() => {
    if (!target) return
    const checkVisibility = () => {
      if (!isVisibleElement(mainListRef.current) || !isVisibleElement(target.anchorElement)) {
        closePopupQuickTag()
      }
    }
    checkVisibility()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(checkVisibility) : null
    if (observer) {
      if (mainListRef.current) observer.observe(mainListRef.current)
      if (target.anchorElement) observer.observe(target.anchorElement)
    }
    window.addEventListener('hashchange', checkVisibility)
    return () => {
      observer?.disconnect()
      window.removeEventListener('hashchange', checkVisibility)
    }
  }, [mainListRef, target])

  return (
    <BookmarkQuickTagPopover
      target={suppressed ? null : target}
      surface="popup"
      tagIndex={tagIndex}
      portalContainer={portalContainer}
      onTagIndexChange={handleTagIndexChange}
      onClose={handleClose}
    />
  )
}
