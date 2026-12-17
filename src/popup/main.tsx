import { createRoot } from 'react-dom/client'
import '../styles/compact-globals.css'
import './popup.css'
import { PopupApp } from './PopupApp'
import { startPopupController } from './popup-controller'
import { preparePopupShellPaint } from './popup-hydration'

const root = document.getElementById('popup-root')

if (!root) {
  throw new Error('Missing popup React root')
}

// Bind actions before React subscribes, and let the search shell paint before
// processing the prefetched catalog and search index.
preparePopupShellPaint(root)
startPopupController()
// Chrome measures the popup from an 800 × 600 paint-contained root. Portals
// outside that root can position against the visible viewport at browser zoom.
createRoot(root).render(<PopupApp portalContainer={document.body} />)

installPopupCloseSurfaceGuard(root)
void revealPopupWhenStylesAreReady(root)

function installPopupCloseSurfaceGuard(rootElement: HTMLElement): void {
  const hidePopupSurface = () => {
    rootElement.removeAttribute('data-popup-ready')
  }
  const syncPopupVisibility = () => {
    if (document.visibilityState === 'hidden') {
      hidePopupSurface()
    } else if (rootElement.firstElementChild) {
      rootElement.dataset.popupReady = 'true'
    }
  }

  // beforeunload also runs on reload while the old document can still paint.
  window.addEventListener('pagehide', hidePopupSurface, { capture: true })
  document.addEventListener('visibilitychange', syncPopupVisibility, { capture: true })
}

async function revealPopupWhenStylesAreReady(rootElement: HTMLElement): Promise<void> {
  await waitForPopupStylesheets()
  await waitForInitialPopupCommit(rootElement)
  rootElement.dataset.popupReady = 'true'
}

function waitForInitialPopupCommit(rootElement: HTMLElement): Promise<void> {
  if (rootElement.firstElementChild) {
    return Promise.resolve()
  }

  return new Promise((resolve) => {
    const observer = new MutationObserver(() => {
      if (!rootElement.firstElementChild) return
      observer.disconnect()
      resolve()
    })
    observer.observe(rootElement, { childList: true })
  })
}

async function waitForPopupStylesheets(): Promise<void> {
  const stylesheetLinks = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')]
  if (!stylesheetLinks.length) {
    return
  }

  await Promise.all(stylesheetLinks.map((link) => waitForStylesheet(link)))
}

function waitForStylesheet(link: HTMLLinkElement): Promise<void> {
  if (link.sheet) {
    return Promise.resolve()
  }

  return new Promise((resolve) => {
    const cleanup = () => {
      link.removeEventListener('load', handleSettled)
      link.removeEventListener('error', handleSettled)
    }
    const handleSettled = () => {
      cleanup()
      resolve()
    }

    link.addEventListener('load', handleSettled, { once: true })
    link.addEventListener('error', handleSettled, { once: true })
  })
}
