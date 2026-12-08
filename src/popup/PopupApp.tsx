import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { cx } from '../ui/base/utils'
import { prefersReducedMotion } from '../shared/motion'
import {
  animateElementFlip,
  CONTINUITY_EASE_SETTLE,
  isKeyboardMotionInput,
  readBoxRect,
  REDUCED_MOTION_FADE_MS,
  type BoxRect
} from '../ui/motion/continuity'
import { ThemeProvider } from '../ui/theme/ThemeProvider'
import {
  dispatchPopupModalAction,
  usePopupModalsView,
  usePopupSmartClassifierView
} from './popup-controller-store'
import {
  dispatchPopupDocumentKeyDown,
  dispatchPopupPageHide,
  dispatchPopupStorageChanged
} from './popup-browser-events-store'
import { cancelPendingSearchActivation, refreshPopupBookmarks, usePopupController } from './popup-controller'
import { subscribeToSidePanelContext } from '../sidepanel/sidepanel-context'
import { PopupChromeHost } from './components/PopupChromeHost'
import { PopupSyncIsland } from './components/PopupSyncIsland'
import { usePopupSyncMonitor } from './popup-sync-state'
import { PopupSmartClassifierHost } from './components/PopupSmartClassifierHost'
import { PopupContentHost } from './components/PopupContentHost'
import { setPopupInboxOpen, usePopupInboxOpen } from './components/PopupInboxBar'
import { setPopupOpenTabsOpen, usePopupOpenTabsOpen } from './popup-open-tabs-state'
import { setPopupReadLaterOpen, usePopupReadLaterOpen } from './popup-read-later-state'
import { PopupWorkspaceOverlayHost, type PopupWorkspaceOverlayKind } from './components/PopupWorkspaceOverlayHost'
import { PopupHostEnvironmentProvider } from './components/PopupContent'
import { PopupEmbeddedActivityOverlay } from './components/PopupActivityHost'
import { InputCaretHost } from '../ui/input-caret/InputCaretHost'
import { usePopupBookmarkQrOpen } from './popup-qr-store'

const appShellBaseClass = [
  'group relative flex h-full flex-col overflow-hidden border border-ds-border bg-ds-app text-ds-text-primary',
  'px-3.5 pb-3.5 pt-0 [font-family:var(--font-sans)] tracking-normal [hanging-punctuation:allow-end] [line-break:strict] [text-autospace:normal] [text-spacing-trim:trim-start] @max-[520px]/popup:px-2.5 @max-[520px]/popup:pb-2.5'
].join(' ')
const appShellDefaultClass = 'gap-2'
const appShellSmartClass = 'gap-2'
const embeddedShellClass = [
  'popup-app-shell group relative flex h-full min-h-0 flex-col gap-3 overflow-hidden bg-transparent text-ds-text-primary outline-none',
  '[font-family:var(--font-sans)] tracking-normal [hanging-punctuation:allow-end] [line-break:strict] [text-autospace:normal] [text-spacing-trim:trim-start]'
].join(' ')

type PopupModalLayerComponent = (typeof import('./components/PopupModalLayer'))['PopupModalLayer']

let popupModalLayerComponent: PopupModalLayerComponent | null = null
let popupModalLayerPromise: Promise<PopupModalLayerComponent> | null = null

function loadPopupModalLayer(): Promise<PopupModalLayerComponent> {
  if (popupModalLayerComponent) {
    return Promise.resolve(popupModalLayerComponent)
  }
  popupModalLayerPromise ||= import('./components/PopupModalLayer').then((module) => {
    popupModalLayerComponent = module.PopupModalLayer
    return module.PopupModalLayer
  })
  return popupModalLayerPromise
}

export function PopupApp({ portalContainer }: { portalContainer?: HTMLElement | null }) {
  usePopupController()

  return (
    <ThemeProvider>
      <InputCaretHost />
      <PopupShell portalContainer={portalContainer} />
    </ThemeProvider>
  )
}

export function PopupEmbeddedBookmarkManager({
  portalContainer,
  onOpenSnapshotSettings,
  onOpenInboxSection
}: {
  portalContainer?: HTMLElement | null
  onOpenSnapshotSettings?: () => void
  onOpenInboxSection?: () => void
}) {
  usePopupController()
  const inboxOpen = usePopupInboxOpen()
  const openTabsOpen = usePopupOpenTabsOpen()
  const readLaterOpen = usePopupReadLaterOpen()
  const modalsView = usePopupModalsView()
  const qrOpen = usePopupBookmarkQrOpen()
  const modalOpen = modalsView.open
  const shellInert = modalOpen || qrOpen

  useEffect(() => {
    const unsubscribeStorageChanges = subscribeToPopupStorageChanges()
    const unsubscribeBookmarkChanges = subscribeToPopupBookmarkChanges()

    document.addEventListener('keydown', dispatchPopupDocumentKeyDown)
    document.addEventListener('pointerdown', cancelPendingSearchActivation, true)
    return () => {
      unsubscribeBookmarkChanges()
      unsubscribeStorageChanges()
      document.removeEventListener('keydown', dispatchPopupDocumentKeyDown)
      document.removeEventListener('pointerdown', cancelPendingSearchActivation, true)
      setPopupInboxOpen(false)
      setPopupOpenTabsOpen(false)
      setPopupReadLaterOpen(false)
    }
  }, [])

  return (
    <PopupHostEnvironmentProvider
      embeddedInOptions
      portalContainer={portalContainer ?? null}
      onOpenSnapshotSettings={onOpenSnapshotSettings}
    >
      <div
        id="popup-app-shell"
        className={embeddedShellClass}
        tabIndex={-1}
        aria-hidden={shellInert ? 'true' : 'false'}
        inert={shellInert}
      >
        <PopupChromeHost embedded="options" />
        <PopupWorkspaceOverlayHost
          className="min-h-0 flex-1 overflow-hidden"
          activeKind={
            (inboxOpen
              ? 'inbox'
              : openTabsOpen
                ? 'open-tabs'
                : readLaterOpen
                  ? 'read-later'
                  : null) as PopupWorkspaceOverlayKind | null
          }
          onOpenFullInbox={onOpenInboxSection}
        >
          <PopupContentHost />
        </PopupWorkspaceOverlayHost>
        <PopupEmbeddedActivityOverlay />
      </div>
      <DeferredPopupModalLayer
        open={modalOpen}
        portalContainer={portalContainer ?? undefined}
      />
    </PopupHostEnvironmentProvider>
  )
}

function subscribeToPopupStorageChanges(): () => void {
  const storage = typeof chrome === 'undefined' ? null : chrome.storage
  if (!storage) {
    return () => undefined
  }

  storage.onChanged.addListener(dispatchPopupStorageChanged)
  return () => {
    storage.onChanged.removeListener(dispatchPopupStorageChanged)
  }
}

// The side panel is long-lived and refreshes from bookmark events; a popup
// normally closes on blur, but it can stay open across a change made in another
// window or the bookmark manager, so it listens to the same events.
function subscribeToPopupBookmarkChanges(): () => void {
  const bookmarks = typeof chrome === 'undefined' ? null : chrome.bookmarks
  if (!bookmarks) {
    return () => undefined
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(refreshPopupBookmarks, 100)
  }
  const events = [bookmarks.onCreated, bookmarks.onRemoved, bookmarks.onChanged,
    bookmarks.onMoved, bookmarks.onChildrenReordered, bookmarks.onImportEnded]
  for (const event of events) event.addListener(schedule)
  return () => {
    clearTimeout(timer)
    for (const event of events) event.removeListener(schedule)
  }
}

function PopupShell({ portalContainer }: { portalContainer?: HTMLElement | null }) {
  usePopupSyncMonitor()
  const modalsView = usePopupModalsView()
  const smartClassifierView = usePopupSmartClassifierView()
  const qrOpen = usePopupBookmarkQrOpen()
  const modalOpen = modalsView.open
  const shellInert = modalOpen || qrOpen
  const smartActive = ['loading', 'results', 'error', 'permission'].includes(smartClassifierView.status)
  const shellRef = useRef<HTMLElement | null>(null)
  const lastSmartActiveRef = useRef(smartActive)
  const restingPageCardRectRef = useRef<BoxRect | null>(null)
  const workflowCardRectRef = useRef<BoxRect | null>(null)

  useEffect(() => {
    const captureRestingRect = () => {
      const shell = shellRef.current
      if (!shell) return
      if (!lastSmartActiveRef.current) {
        const pageCard = shell.querySelector<HTMLElement>('.popup-sync-page')
        const rect = readBoxRect(pageCard)
        if (rect) restingPageCardRectRef.current = rect
      } else {
        const workflowCard = shell.querySelector<HTMLElement>('#smart-classifier > article')
        const rect = readBoxRect(workflowCard)
        if (rect) workflowCardRectRef.current = rect
      }
    }
    captureRestingRect()
    document.addEventListener('pointerdown', captureRestingRect, true)
    document.addEventListener('keydown', captureRestingRect, true)
    return () => {
      document.removeEventListener('pointerdown', captureRestingRect, true)
      document.removeEventListener('keydown', captureRestingRect, true)
    }
  }, [])

  useLayoutEffect(() => {
    const previous = lastSmartActiveRef.current
    lastSmartActiveRef.current = smartActive
    if (previous === smartActive) return

    const shell = shellRef.current
    if (!shell) return

    const isNarrow = shell.clientWidth > 0 && shell.clientWidth < 520
    const reduced = prefersReducedMotion()
    const keyboard = isKeyboardMotionInput()

    if (smartActive) {
      const workflowCard = shell.querySelector<HTMLElement>('#smart-classifier > article')
      if (!workflowCard) return
      const targetRect = readBoxRect(workflowCard)
      if (targetRect) workflowCardRectRef.current = targetRect
      const fromRect = restingPageCardRectRef.current
      animateElementFlip(workflowCard, fromRect, {
        duration: isNarrow ? 450 : 320,
        keyboardDuration: 180,
        scaleMode: 'both'
      })
      return
    }

    const pageCard = shell.querySelector<HTMLElement>('.popup-sync-page')
    const bookmarksPane = shell.querySelector<HTMLElement>('.popup-sync-bookmarks')
    const fromRect = workflowCardRectRef.current
    if (pageCard) {
      const currentPageRect = readBoxRect(pageCard)
      if (currentPageRect) restingPageCardRectRef.current = currentPageRect
      const previousZ = pageCard.style.zIndex
      pageCard.style.zIndex = '15'
      animateElementFlip(pageCard, fromRect, {
        duration: isNarrow ? 340 : 240,
        keyboardDuration: 140,
        scaleMode: 'both',
        onFinish: () => {
          pageCard.style.zIndex = previousZ
        }
      })
    }
    if (bookmarksPane && typeof bookmarksPane.animate === 'function') {
      if (reduced) {
        bookmarksPane.animate([{ opacity: 0.01 }, { opacity: 1 }], {
          duration: REDUCED_MOTION_FADE_MS,
          easing: 'linear'
        })
      } else if (!keyboard) {
        bookmarksPane.animate(
          [
            { opacity: 0.68, transform: 'scale(0.95)' },
            { opacity: 1, transform: 'scale(1)' }
          ],
          {
            duration: isNarrow ? 340 : 240,
            easing: CONTINUITY_EASE_SETTLE
          }
        )
      }
    }
  }, [smartActive])
  useEffect(() => {
    const unsubscribeStorageChanges = subscribeToPopupStorageChanges()
    const unsubscribeBookmarkChanges = subscribeToPopupBookmarkChanges()
    const unsubscribeSidePanel = subscribeToSidePanelContext()

    document.addEventListener('keydown', dispatchPopupDocumentKeyDown)
    document.addEventListener('pointerdown', cancelPendingSearchActivation, true)
    window.addEventListener('pagehide', dispatchPopupPageHide)
    return () => {
      unsubscribeSidePanel()
      unsubscribeBookmarkChanges()
      unsubscribeStorageChanges()
      document.removeEventListener('keydown', dispatchPopupDocumentKeyDown)
      document.removeEventListener('pointerdown', cancelPendingSearchActivation, true)
      window.removeEventListener('pagehide', dispatchPopupPageHide)
      setPopupInboxOpen(false)
      setPopupOpenTabsOpen(false)
      setPopupReadLaterOpen(false)
    }
  }, [])

  const appShellClassName = cx(
    appShellBaseClass,
    smartActive ? appShellSmartClass : appShellDefaultClass
  )

  return (
    <PopupHostEnvironmentProvider embeddedInOptions={false} portalContainer={portalContainer ?? null}>
      <main
        ref={shellRef}
        id="popup-app-shell"
        className={appShellClassName}
        aria-hidden={shellInert ? 'true' : 'false'}
        inert={shellInert}
      >
        <PopupChromeHost smartActive={smartActive}>
          {smartActive ? <PopupSmartClassifierHost mode="workflow" /> : null}
        </PopupChromeHost>

        <PopupSyncIsland hidden={smartActive} />

      </main>

      <DeferredPopupModalLayer
        open={modalOpen}
        portalContainer={portalContainer ?? undefined}
      />

    </PopupHostEnvironmentProvider>
  )
}

const POPUP_MODAL_SOURCE_SELECTOR =
  '.popup-main-row, .popup-folder-row, .popup-sync-page, #popup-selection-dock, button'

function resolveDeferredModalSource(candidate: EventTarget | null): HTMLElement | null {
  if (!(candidate instanceof Element)) return null
  if (candidate.closest('#modal-backdrop, [role="menu"], [role="dialog"]')) return null
  const matched = candidate.closest<HTMLElement>(POPUP_MODAL_SOURCE_SELECTOR)
  if (!matched || !matched.closest('#popup-root')) return null
  return matched
}

function DeferredPopupModalLayer({
  open,
  portalContainer
}: {
  open: boolean
  portalContainer?: HTMLElement
}) {
  const [Layer, setLayer] = useState<PopupModalLayerComponent | null>(() => popupModalLayerComponent)
  const lastSourceRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)
  const activeSourceRef = useRef<HTMLElement | null>(null)

  if (open && !wasOpenRef.current) {
    activeSourceRef.current =
      (lastSourceRef.current?.isConnected ? lastSourceRef.current : null) ??
      resolveDeferredModalSource(document.activeElement)
  }
  wasOpenRef.current = open

  useEffect(() => {
    const recordSource = (event: Event) => {
      const matched = resolveDeferredModalSource(event.target)
      if (matched) {
        lastSourceRef.current = matched
      }
    }
    document.addEventListener('pointerdown', recordSource, true)
    document.addEventListener('contextmenu', recordSource, true)
    document.addEventListener('keydown', recordSource, true)
    return () => {
      document.removeEventListener('pointerdown', recordSource, true)
      document.removeEventListener('contextmenu', recordSource, true)
      document.removeEventListener('keydown', recordSource, true)
    }
  }, [])

  useEffect(() => {
    if (Layer || !open) {
      return
    }

    let active = true
    void loadPopupModalLayer().then((Component) => {
      if (active) {
        setLayer(() => Component)
      }
    })

    return () => {
      active = false
    }
  }, [Layer, open])

  return Layer ? (
    <Layer
      open={open}
      portalContainer={portalContainer}
      sourceElement={activeSourceRef.current}
      onDismiss={() => dispatchPopupModalAction('close')}
    />
  ) : null
}
