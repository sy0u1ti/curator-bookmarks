import { useLayoutEffect, useRef, useState } from 'react'
import { prefersReducedMotion } from '../../shared/motion'
import { DialogBackdrop, DialogOverlay, DialogPanel } from '../../ui/base/Dialog'
import { isKeyboardMotionInput } from '../../ui/motion/continuity'
import { PopupModalsHost } from './PopupModalsHost'

// Match PopupModalsHost's anchored close duration (keyboard 105ms, desktop
// 160ms, narrow 175ms) plus one 16ms frame budget so the layer stays painted
// while the card tucks back toward its trigger without adding dead-air time.
const CLOSE_VISIBLE_MS = 176

function getCloseVisibleMs(): number {
  if (isKeyboardMotionInput()) return 121
  if (typeof window !== 'undefined' && window.innerWidth <= 520) return 191
  return CLOSE_VISIBLE_MS
}

// Chrome can briefly report a popup host taller than its visible 800 × 600
// surface (for example while restoring or reparenting the action popup). Keep
// the modal viewport tied to the visible viewport instead of that host height,
// otherwise tall folder pickers are centered below the clipped window.
const modalPortalClass =
  'absolute inset-x-0 top-0 z-20 grid h-dvh max-h-full min-h-0 w-full place-items-center overflow-hidden pointer-events-none'
const modalBackdropClass = 'absolute inset-0 bg-ds-overlay'
// The backdrop fades out in lockstep with the closing dialog card, then hands
// off the final ending state cleanly with the host panel.
const modalBackdropClosingClass =
  'popup-modal-backdrop-closing absolute inset-0 bg-ds-overlay pointer-events-none'
const modalPanelClass =
  'popup-modal-host-panel pointer-events-auto h-full max-h-full min-h-0 w-full overflow-hidden bg-transparent outline-none'

export function PopupModalLayer({
  onDismiss,
  open,
  portalContainer,
  sourceElement = null
}: {
  onDismiss: () => void
  open: boolean
  portalContainer?: HTMLElement
  sourceElement?: HTMLElement | null
}) {
  const [layerOpen, setLayerOpen] = useState(open)
  const closeTimerRef = useRef(0)

  // Opening must be visible in the same commit as the store change, so the
  // morph can measure the card; closing is delayed by one move instead.
  if (open && !layerOpen) {
    setLayerOpen(true)
  }

  useLayoutEffect(() => {
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = 0
    }
    if (open || !layerOpen) return
    if (prefersReducedMotion()) {
      setLayerOpen(false)
      return
    }
    // Base UI hides the panel the moment it closes, which would erase the
    // return move. Keep the panel mounted for the length of the move and let
    // the host's close morph play while it is still painted.
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = 0
      setLayerOpen(false)
    }, getCloseVisibleMs())
    return () => {
      if (closeTimerRef.current) {
        window.clearTimeout(closeTimerRef.current)
        closeTimerRef.current = 0
      }
    }
  }, [open, layerOpen])

  return (
    <DialogOverlay
      id="modal-backdrop"
      className={modalPortalClass}
      open={layerOpen}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && open) {
          onDismiss()
        }
      }}
      aria-hidden={open ? 'false' : 'true'}
      disablePointerDismissal
      portalContainer={portalContainer}
    >
      <DialogBackdrop className={open ? modalBackdropClass : modalBackdropClosingClass} />
      <DialogPanel
        className={open ? modalPanelClass : `${modalPanelClass} pointer-events-none`}
        aria-label="书签操作弹窗"
        initialFocus={false}
        finalFocus={false}
        inert={!open || undefined}
      >
        <PopupModalsHost sourceElement={sourceElement} />
      </DialogPanel>
    </DialogOverlay>
  )
}
