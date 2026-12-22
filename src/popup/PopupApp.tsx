import { useEffect, useRef, useState } from 'react'
import { cx } from '../ui/base/utils'
import { useSmartCardTransition } from './components/useSmartCardTransition'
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
import {
  cancelPendingSearchActivation,
  refreshPopupBookmarks,
  resolvePopupDialogReturnFocus,
  usePopupController
} from './popup-controller'
import { subscribeToSidePanelContext } from '../sidepanel/sidepanel-context'
import { PopupChromeHost } from './components/PopupChromeHost'
import { PopupSyncIsland } from './components/PopupSyncIsland'
import { usePopupSyncMonitor } from './popup-sync-state'
import { PopupSmartClassifierHost } from './components/PopupSmartClassifierHost'
import { SmartClassificationPulse } from './components/SmartClassificationPulse'
import { PopupContentHost } from './components/PopupContentHost'
import { setPopupInboxOpen, usePopupInboxOpen } from './components/PopupInboxBar'
import { setPopupOpenTabsOpen, usePopupOpenTabsOpen } from './popup-open-tabs-state'
import { setPopupReadLaterOpen, usePopupReadLaterOpen } from './popup-read-later-state'
import { PopupWorkspaceOverlayHost, type PopupWorkspaceOverlayKind } from './components/PopupWorkspaceOverlayHost'
import { PopupHostEnvironmentProvider } from './components/PopupContent'
import { PopupEmbeddedActivityOverlay } from './components/PopupActivityHost'
import { InputCaretHost } from '../ui/input-caret/InputCaretHost'
import { usePopupBookmarkQrOpen } from './popup-qr-store'
import { closePopupAiContextPack, usePopupAiContextPackOpen } from './popup-ai-context-store'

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
  const aiContextPackOpen = usePopupAiContextPackOpen()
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
      closePopupAiContextPack()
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
                  : aiContextPackOpen
                    ? 'ai-context-pack'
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
  const surfaceRef = useSmartCardTransition(shellRef, smartActive, smartClassifierView.status)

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
      closePopupAiContextPack()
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
        inert={shellInert}
      >
        <div ref={surfaceRef} aria-hidden="true" className="popup-smart-surface" />
        {smartClassifierView.status === 'loading' || smartClassifierView.status === 'results'
          ? <SmartClassificationPulse />
          : null}
        <div className={smartActive ? 'popup-smart-content' : 'contents'}>
          <PopupChromeHost smartActive={smartActive}>
            {smartActive ? <PopupSmartClassifierHost mode="workflow" /> : null}
          </PopupChromeHost>
        </div>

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
      finalFocus={resolvePopupDialogReturnFocus}
      portalContainer={portalContainer}
      sourceElement={activeSourceRef.current}
      onDismiss={() => dispatchPopupModalAction('close')}
    />
  ) : null
}
