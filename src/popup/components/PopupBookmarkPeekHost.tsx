import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { shouldSuppressBookmarkPeek } from '../../shared/bookmark-peek'
import { BookmarkPeekPopover } from '../../ui/components/BookmarkPeekPopover'
import { useBookmarkPeekEnabledState } from '../../ui/components/bookmark-peek-enabled-store'
import { useBookmarkPeekHover, type BookmarkPeekTarget } from '../../ui/components/useBookmarkPeekHover'
import { usePopupModalsView, usePopupQuicklinkView } from '../popup-controller-store'
import { usePopupInboxOpen } from '../popup-inbox-state'
import { usePopupOpenTabsOpen } from '../popup-open-tabs-state'
import { usePopupReadLaterOpen } from '../popup-read-later-state'
import { usePopupQuickTagState } from '../popup-quick-tag-state'
import { usePopupSyncOpen } from '../popup-sync-state'
import { usePopupKeyboardHelpOpen } from '../popup-workspace-state'
import type { PopupContentMainRowViewModel } from './PopupViewModels'

function isVisibleElement(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected || el.closest('[hidden]')) return false
  const rect = el.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0 && el.getClientRects().length > 0
}

export interface PopupBookmarkPeekHostProps {
  activeResultRef: RefObject<HTMLLIElement | null>
  contextMenuOpen: boolean
  dialogOpen: boolean
  highlightQuery: string
  mainListRef: RefObject<HTMLDivElement | null>
  mainRows: readonly PopupContentMainRowViewModel[]
  portalContainer: HTMLElement | null
  reorderActive: boolean
  selectionMode: boolean
  onFilterTag?: (tag: string) => void
  onOpenQuickTag?: (bookmark: {
    bookmarkId: string
    title: string
    url: string
    path?: string
    anchorElement: HTMLElement | null
    returnFocusElement?: HTMLElement | null
  }) => void
  onOpenReminder?: (bookmark: {
    bookmarkId: string
    title: string
    url: string
    triggerElement?: HTMLElement | null
  }) => void
  onOpenSnapshot: (bookmark: {
    bookmarkId: string
    title: string
    url: string
    highlightQuery?: string
    triggerElement?: HTMLElement | null
  }) => void
  onRestoreFocus: (element?: HTMLElement | null) => void
}

export function PopupBookmarkPeekHost({
  activeResultRef,
  contextMenuOpen,
  dialogOpen,
  highlightQuery,
  mainListRef,
  mainRows,
  portalContainer,
  reorderActive,
  selectionMode,
  onFilterTag,
  onOpenQuickTag,
  onOpenReminder,
  onOpenSnapshot,
  onRestoreFocus
}: PopupBookmarkPeekHostProps) {
  const [peekTarget, setPeekTarget] = useState<BookmarkPeekTarget | null>(null)
  const peekTargetRef = useRef<BookmarkPeekTarget | null>(null)
  peekTargetRef.current = peekTarget
  const editingNotesRef = useRef(false)
  const popoverNodeRef = useRef<HTMLDivElement | null>(null)
  const hoveredRowElementRef = useRef<HTMLElement | null>(null)

  const modalsOpen = usePopupModalsView().open
  const quicklinkOpen = Boolean(usePopupQuicklinkView())
  const inboxOpen = usePopupInboxOpen()
  const openTabsOpen = usePopupOpenTabsOpen()
  const readLaterOpen = usePopupReadLaterOpen()
  const quickTagOpen = Boolean(usePopupQuickTagState().target)
  const syncOpen = usePopupSyncOpen()
  const keyboardHelpOpen = usePopupKeyboardHelpOpen()
  const bookmarkPeekState = useBookmarkPeekEnabledState()

  const suppressed = shouldSuppressBookmarkPeek({
    enabled: !bookmarkPeekState.loading && bookmarkPeekState.enabled,
    scrolling: false,
    dragging: reorderActive,
    selectionMode,
    contextMenuOpen,
    modalOpen: dialogOpen || modalsOpen || inboxOpen || openTabsOpen || readLaterOpen || quickTagOpen || syncOpen || keyboardHelpOpen,
    quicklinkOpen,
    privacyMode: false
  })
  const suppressedRef = useRef(suppressed)
  suppressedRef.current = suppressed

  const rowMap = useMemo(() => {
    const map = new Map<string, PopupContentMainRowViewModel>()
    for (const row of mainRows) {
      map.set(row.bookmarkId, row)
    }
    return map
  }, [mainRows])
  const rowMapRef = useRef(rowMap)
  rowMapRef.current = rowMap

  const closePeek = useCallback((options?: { restoreFocus?: boolean }) => {
    const current = peekTargetRef.current
    hoveredRowElementRef.current = null
    if (!current) return
    setPeekTarget(null)
    if (options?.restoreFocus) {
      onRestoreFocus(current.returnFocusElement || current.anchorElement)
    }
  }, [onRestoreFocus])

  useEffect(() => {
    if (suppressed) {
      hoveredRowElementRef.current = null
      if (peekTargetRef.current) setPeekTarget(null)
    }
  }, [suppressed])

  useEffect(() => {
    if (peekTarget && !rowMap.has(peekTarget.bookmarkId)) {
      setPeekTarget(null)
    }
  }, [peekTarget, rowMap])

  useEffect(() => {
    if (!peekTarget) return
    const listNode = mainListRef.current
    const checkVisibility = () => {
      const current = peekTargetRef.current
      if (!current) return
      if (!isVisibleElement(mainListRef.current) || !isVisibleElement(current.anchorElement)) {
        setPeekTarget(null)
      }
    }
    checkVisibility()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(checkVisibility) : null
    if (observer) {
      if (listNode) observer.observe(listNode)
      if (peekTarget.anchorElement) observer.observe(peekTarget.anchorElement)
    }
    const onHashChange = () => window.requestAnimationFrame(checkVisibility)
    window.addEventListener('hashchange', onHashChange)
    return () => {
      observer?.disconnect()
      window.removeEventListener('hashchange', onHashChange)
    }
  }, [mainListRef, peekTarget])

  const hover = useBookmarkPeekHover({
    suppressed,
    isPeekOpen: useCallback(() => Boolean(peekTargetRef.current), []),
    isHoverTriggered: useCallback(() => peekTargetRef.current?.trigger === 'hover', []),
    isEditingNotes: useCallback(() => editingNotesRef.current, []),
    getPopoverBounds: useCallback(() => {
      const rect = popoverNodeRef.current?.getBoundingClientRect()
      return rect ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom } : null
    }, []),
    onOpenHover: useCallback((nextTarget: BookmarkPeekTarget) => {
      if (editingNotesRef.current || peekTargetRef.current?.trigger === 'keyboard') return
      setPeekTarget(nextTarget)
    }, []),
    onCloseHover: useCallback(() => {
      setPeekTarget((current) => (current?.trigger === 'hover' ? null : current))
    }, [])
  })

  useEffect(() => {
    const listNode = mainListRef.current
    if (!listNode) return

    const resolveRowFromNode = (node: EventTarget | null) => {
      if (!(node instanceof Element)) return null
      const rowEl = node.closest<HTMLElement>('li[data-bookmark-id]')
      if (!rowEl || !listNode.contains(rowEl)) return null
      const bookmarkId = rowEl.getAttribute('data-bookmark-id') || ''
      const row = rowMapRef.current.get(bookmarkId)
      return row ? { rowEl, row } : null
    }

    const onPointerOver = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' || suppressedRef.current) return
      const resolved = resolveRowFromNode(event.target)
      if (!resolved) return
      if (hoveredRowElementRef.current === resolved.rowEl) return
      hoveredRowElementRef.current = resolved.rowEl
      hover.handleTriggerPointerEnter(
        {
          bookmarkId: resolved.row.bookmarkId,
          title: resolved.row.title,
          url: resolved.row.url,
          folderPath: resolved.row.path || ''
        },
        resolved.rowEl,
        event as unknown as Parameters<typeof hover.handleTriggerPointerEnter>[2]
      )
    }

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return
      hover.handleTriggerPointerMove(event as unknown as Parameters<typeof hover.handleTriggerPointerMove>[0])
    }

    const onPointerOut = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return
      const activeRow = hoveredRowElementRef.current
      if (!activeRow) return
      const nextTarget = event.relatedTarget instanceof Node ? event.relatedTarget : null
      if (nextTarget && activeRow.contains(nextTarget)) return
      hoveredRowElementRef.current = null
      hover.handleTriggerPointerLeave(event as unknown as Parameters<typeof hover.handleTriggerPointerLeave>[0])
    }

    const onPointerDown = () => {
      hover.cancelAll()
      if (peekTargetRef.current?.trigger === 'hover' && !editingNotesRef.current) {
        setPeekTarget(null)
      }
    }

    const onScroll = () => {
      hoveredRowElementRef.current = null
      hover.notifyScroll()
    }

    listNode.addEventListener('pointerover', onPointerOver, { passive: true })
    listNode.addEventListener('pointermove', onPointerMove, { passive: true })
    listNode.addEventListener('pointerout', onPointerOut, { passive: true })
    listNode.addEventListener('pointerdown', onPointerDown, { passive: true })
    listNode.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      listNode.removeEventListener('pointerover', onPointerOver)
      listNode.removeEventListener('pointermove', onPointerMove)
      listNode.removeEventListener('pointerout', onPointerOut)
      listNode.removeEventListener('pointerdown', onPointerDown)
      listNode.removeEventListener('scroll', onScroll)
    }
  }, [hover, mainListRef])

  useEffect(() => {
    const onKeyDownCapture = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && peekTargetRef.current && !editingNotesRef.current) {
        event.preventDefault()
        event.stopImmediatePropagation()
        closePeek({ restoreFocus: peekTargetRef.current.trigger === 'keyboard' })
        return
      }
      if (
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        event.code === 'KeyI'
      ) {
        if (suppressedRef.current || editingNotesRef.current) return
        if (peekTargetRef.current) {
          event.preventDefault()
          event.stopImmediatePropagation()
          closePeek({ restoreFocus: peekTargetRef.current.trigger === 'keyboard' })
          return
        }
        const listNode = mainListRef.current
        if (!isVisibleElement(listNode)) return
        const activeEl = document.activeElement
        const focusedRow =
          activeEl instanceof Element ? activeEl.closest<HTMLElement>('li[data-bookmark-id]') : null
        const candidateEl =
          (focusedRow && listNode.contains(focusedRow) && isVisibleElement(focusedRow) ? focusedRow : null) ||
          (isVisibleElement(activeResultRef.current) ? activeResultRef.current : null) ||
          listNode.querySelector<HTMLElement>('li[data-active="true"][data-bookmark-id]') ||
          listNode.querySelector<HTMLElement>('li[data-bookmark-id]')
        if (!isVisibleElement(candidateEl)) return
        const bookmarkId = candidateEl.getAttribute('data-bookmark-id') || ''
        const row = rowMapRef.current.get(bookmarkId)
        if (!row) return
        event.preventDefault()
        event.stopImmediatePropagation()
        hover.cancelAll()
        setPeekTarget({
          bookmarkId: row.bookmarkId,
          title: row.title,
          url: row.url,
          folderPath: row.path || '',
          anchorElement: candidateEl,
          returnFocusElement: activeEl instanceof HTMLElement ? activeEl : candidateEl,
          trigger: 'keyboard'
        })
      }
    }

    document.addEventListener('keydown', onKeyDownCapture, true)
    return () => {
      document.removeEventListener('keydown', onKeyDownCapture, true)
    }
  }, [activeResultRef, closePeek, hover, mainListRef])

  return (
    <BookmarkPeekPopover
      target={peekTarget}
      surface="popup"
      portalContainer={portalContainer}
      popoverRef={popoverNodeRef}
      onClose={closePeek}
      onEditingChange={(editing) => {
        editingNotesRef.current = editing
      }}
      onFilterTag={onFilterTag}
      onOpenQuickTag={onOpenQuickTag}
      onOpenReminder={onOpenReminder}
      onOpenSnapshot={(bookmark) => {
        onOpenSnapshot({
          ...bookmark,
          highlightQuery
        })
      }}
      onPointerEnter={hover.handlePopoverPointerEnter}
      onPointerLeave={hover.handlePopoverPointerLeave}
    />
  )
}
