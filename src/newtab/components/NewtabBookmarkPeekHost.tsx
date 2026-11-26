import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { shouldSuppressBookmarkPeek } from '../../shared/bookmark-peek'
import { toggleTagSearchFilterQuery } from '../../shared/quick-tag-picker'
import { NewtabDialogGlassSurface } from './NewtabDialogGlassSurface'
import { BookmarkPeekPopover } from '../../ui/components/BookmarkPeekPopover'
import { useBookmarkPeekEnabledState } from '../../ui/components/bookmark-peek-enabled-store'
import { useBookmarkPeekHover, type BookmarkPeekTarget } from '../../ui/components/useBookmarkPeekHover'
import { getNewtabBookmarkContentView } from '../newtab-bookmark-content-store'
import {
  dispatchNewtabBookmarkPeekTarget,
  dispatchNewtabBookmarkQuickTagTarget,
  dispatchNewtabBookmarkReminderTarget,
  dispatchNewtabBookmarkSnapshotTarget,
  getNewtabBookmarkMenusView,
  useNewtabBookmarkMenusView
} from '../newtab-bookmark-menu-store'
import { useNewtabDragUiView } from '../newtab-drag-ui-store'
import { hasBlockingNewtabOverlay } from '../newtab-overlay-guard'
import { useNewtabPrivacyMode } from '../newtab-privacy-store'
import { getNewtabSearchWidgetNodes, useNewtabSearchWidgetView } from '../newtab-search-widget-store'
import { NewtabFloatingSurface } from './NewtabGlassSurface'
import { useNewtabZenMode } from '../newtab-zen-store'

const LazyBookmarkSnapshotDialog = lazy(() =>
  import('../../ui/components/BookmarkSnapshotDialog').then((module) => ({
    default: module.BookmarkSnapshotDialog
  }))
)

function lookupTilePeekMetadata(bookmarkId: string): { title: string; url: string; folderPath: string } | null {
  const content = getNewtabBookmarkContentView()
  if (!content) return null
  if (content.browseMode === 'navigation' && content.navigation) {
    const item = content.navigation.items.find((tile) => tile.id === bookmarkId)
    if (item) {
      const path = content.navigation.breadcrumb.map((c) => c.title).filter(Boolean).join(' / ')
      return { title: item.title, url: item.url, folderPath: path }
    }
  }
  for (const section of content.sections) {
    const item = section.grid?.items.find((tile) => tile.id === bookmarkId)
    if (item) {
      return { title: item.title, url: item.url, folderPath: section.path || section.title }
    }
  }
  return null
}

export function NewtabBookmarkPeekHost() {
  const menus = useNewtabBookmarkMenusView()
  const dragUi = useNewtabDragUiView()
  const privacyMode = useNewtabPrivacyMode()
  const zenMode = useNewtabZenMode()
  const searchView = useNewtabSearchWidgetView()
  const bookmarkPeekState = useBookmarkPeekEnabledState()
  const [snapshotDialogMounted, setSnapshotDialogMounted] = useState(false)

  const editingNotesRef = useRef(false)
  const popoverNodeRef = useRef<HTMLDivElement | null>(null)
  const hoveredTileRef = useRef<HTMLElement | null>(null)

  const peekTarget = menus.peekTarget
  const snapshotTarget = menus.snapshotTarget

  useEffect(() => {
    if (snapshotTarget && !snapshotDialogMounted) {
      setSnapshotDialogMounted(true)
    }
  }, [snapshotDialogMounted, snapshotTarget])

  const suppressed = shouldSuppressBookmarkPeek({
    enabled: !bookmarkPeekState.loading && bookmarkPeekState.enabled,
    scrolling: false,
    dragging: Boolean(dragUi.bookmarkDragging || dragUi.folderOrderDragging || dragUi.widgetDragging),
    selectionMode: false,
    contextMenuOpen: Boolean(menus.add || menus.edit || menus.folder),
    modalOpen: Boolean(
      menus.qrTarget ||
        menus.quickTagTarget ||
        menus.reminderTarget ||
        menus.snapshotTarget ||
        zenMode ||
        searchView?.panel.panelVisible ||
        hasBlockingNewtabOverlay({ ignoreNonModalSettingsDrawer: true })
    ),
    quicklinkOpen: Boolean(menus.quicklinkTarget),
    privacyMode
  })
  const suppressedRef = useRef(suppressed)
  suppressedRef.current = suppressed

  const closePeek = useCallback((options?: { restoreFocus?: boolean }) => {
    const current = getNewtabBookmarkMenusView().peekTarget
    hoveredTileRef.current = null
    if (!current) return
    dispatchNewtabBookmarkPeekTarget(null)
    if (options?.restoreFocus) {
      const target = current.returnFocusElement || current.anchorElement
      if (target) {
        window.requestAnimationFrame(() => {
          if (target.isConnected) {
            target.focus({ preventScroll: true })
          }
        })
      }
    }
  }, [])

  useEffect(() => {
    if (suppressed) {
      hoveredTileRef.current = null
      if (getNewtabBookmarkMenusView().peekTarget) dispatchNewtabBookmarkPeekTarget(null)
    }
  }, [suppressed])

  const hover = useBookmarkPeekHover({
    suppressed,
    isPeekOpen: useCallback(() => Boolean(getNewtabBookmarkMenusView().peekTarget), []),
    isHoverTriggered: useCallback(() => getNewtabBookmarkMenusView().peekTarget?.trigger === 'hover', []),
    isEditingNotes: useCallback(() => editingNotesRef.current, []),
    getPopoverBounds: useCallback(() => {
      const rect = popoverNodeRef.current?.getBoundingClientRect()
      return rect ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom } : null
    }, []),
    onOpenHover: useCallback((nextTarget: BookmarkPeekTarget) => {
      if (
        editingNotesRef.current ||
        getNewtabBookmarkMenusView().peekTarget?.trigger === 'keyboard' ||
        hasBlockingNewtabOverlay({ ignoreNonModalSettingsDrawer: true })
      ) {
        return
      }
      dispatchNewtabBookmarkPeekTarget(nextTarget)
    }, []),
    onCloseHover: useCallback(() => {
      if (getNewtabBookmarkMenusView().peekTarget?.trigger === 'hover') {
        dispatchNewtabBookmarkPeekTarget(null)
      }
    }, [])
  })

  useEffect(() => {
    const onPointerOver = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' || suppressedRef.current || !(event.target instanceof Element)) return
      const tile = event.target.closest<HTMLElement>('a.bookmark-tile[data-bookmark-id]')
      if (!tile || hoveredTileRef.current === tile) return
      hoveredTileRef.current = tile
      const bookmarkId = tile.getAttribute('data-bookmark-id') || ''
      const meta = lookupTilePeekMetadata(bookmarkId)
      if (!meta || !meta.url) return
      hover.handleTriggerPointerEnter(
        {
          bookmarkId,
          title: meta.title,
          url: meta.url,
          folderPath: meta.folderPath
        },
        tile,
        event as unknown as Parameters<typeof hover.handleTriggerPointerEnter>[2]
      )
    }

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return
      hover.handleTriggerPointerMove(event as unknown as Parameters<typeof hover.handleTriggerPointerMove>[0])
    }

    const onPointerOut = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return
      const activeTile = hoveredTileRef.current
      if (!activeTile) return
      const nextTarget = event.relatedTarget instanceof Node ? event.relatedTarget : null
      if (nextTarget && activeTile.contains(nextTarget)) return
      hoveredTileRef.current = null
      hover.handleTriggerPointerLeave(event as unknown as Parameters<typeof hover.handleTriggerPointerLeave>[0])
    }

    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && popoverNodeRef.current?.contains(event.target)) {
        return
      }
      hover.cancelAll()
      if (getNewtabBookmarkMenusView().peekTarget?.trigger === 'hover' && !editingNotesRef.current) {
        dispatchNewtabBookmarkPeekTarget(null)
      }
    }

    const onScroll = () => {
      hoveredTileRef.current = null
      hover.notifyScroll()
    }

    if (!suppressedRef.current && !hoveredTileRef.current) {
      const existingTile = document.querySelector<HTMLElement>('a.bookmark-tile[data-bookmark-id]:hover')
      if (existingTile) {
        const bookmarkId = existingTile.getAttribute('data-bookmark-id') || ''
        const meta = lookupTilePeekMetadata(bookmarkId)
        if (meta?.url) {
          const rect = existingTile.getBoundingClientRect()
          hoveredTileRef.current = existingTile
          hover.handleTriggerPointerEnter(
            { bookmarkId, title: meta.title, url: meta.url, folderPath: meta.folderPath },
            existingTile,
            { pointerType: 'mouse', clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 } as Parameters<typeof hover.handleTriggerPointerEnter>[2]
          )
        }
      }
    }

    document.addEventListener('pointerover', onPointerOver, { passive: true })
    document.addEventListener('pointermove', onPointerMove, { passive: true })
    document.addEventListener('pointerout', onPointerOut, { passive: true })
    document.addEventListener('pointerdown', onPointerDown, { passive: true })
    window.addEventListener('scroll', onScroll, { passive: true, capture: true })
    return () => {
      document.removeEventListener('pointerover', onPointerOver)
      document.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('pointerout', onPointerOut)
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [hover])

  const handleFilterTag = useCallback((tag: string) => {
    const input = getNewtabSearchWidgetNodes().input
    if (!input) return
    const { nextQuery } = toggleTagSearchFilterQuery(input.value || '', tag)
    input.value = nextQuery
    input.focus()
    input.setSelectionRange(nextQuery.length, nextQuery.length)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }, [])

  return (
    <>
      <BookmarkPeekPopover
        target={peekTarget}
        surface="newtab"
        SurfaceComponent={NewtabFloatingSurface}
        popoverRef={popoverNodeRef}
        onClose={closePeek}
        onEditingChange={(editing) => {
          editingNotesRef.current = editing
        }}
        onFilterTag={handleFilterTag}
        onOpenQuickTag={(bookmark) => {
          dispatchNewtabBookmarkQuickTagTarget(bookmark)
        }}
        onOpenReminder={(bookmark) => {
          dispatchNewtabBookmarkReminderTarget({
            bookmarkId: bookmark.bookmarkId,
            title: bookmark.title,
            url: bookmark.url,
            returnFocusElement: bookmark.triggerElement || null
          })
        }}
        onOpenSnapshot={(bookmark) => {
          dispatchNewtabBookmarkSnapshotTarget({
            bookmarkId: bookmark.bookmarkId,
            title: bookmark.title,
            url: bookmark.url,
            returnFocusElement: bookmark.triggerElement || null
          })
        }}
        onPointerEnter={hover.handlePopoverPointerEnter}
        onPointerLeave={hover.handlePopoverPointerLeave}
      />
      {snapshotDialogMounted ? (
        <NewtabDialogGlassSurface>
          <Suspense fallback={null}>
            <LazyBookmarkSnapshotDialog
            open={Boolean(snapshotTarget)}
            onOpenChange={(nextOpen) => {
              if (!nextOpen) {
                const returnFocusElement = getNewtabBookmarkMenusView().snapshotTarget?.returnFocusElement
                dispatchNewtabBookmarkSnapshotTarget(null)
                if (returnFocusElement) {
                  window.requestAnimationFrame(() => {
                    if (returnFocusElement.isConnected) {
                      returnFocusElement.focus({ preventScroll: true })
                    }
                  })
                }
              }
            }}
              bookmarkId={snapshotTarget?.bookmarkId ?? ''}
              title={snapshotTarget?.title ?? ''}
              url={snapshotTarget?.url ?? ''}
              onPromoteBookmark={snapshotTarget?.onPromoteBookmark}
            />
          </Suspense>
        </NewtabDialogGlassSurface>
      ) : null}
    </>
  )
}
