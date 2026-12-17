import { prefersReducedMotion } from '../../shared/motion'
import { DialogBackdrop, DialogOverlay, DialogPanel } from '../../ui/base/Dialog'
import { isKeyboardMotionInput } from '../../ui/motion/continuity'
import { PopupModalsHost } from './PopupModalsHost'

const CLOSE_VISIBLE_MS = 160

function getCloseVisibleMs(): number {
  if (prefersReducedMotion()) return 0
  if (isKeyboardMotionInput()) return 105
  if (window.innerWidth <= 560) return 175
  return CLOSE_VISIBLE_MS
}

const modalPortalClass =
  'inset-x-0 top-0 z-20 grid h-dvh max-h-full min-h-0 w-full place-items-center overflow-hidden pointer-events-none'
const modalBackdropClass = 'absolute inset-0 bg-ds-overlay'
const modalPanelClass =
  'popup-modal-host-panel @container/popup pointer-events-auto h-full max-h-full min-h-0 w-full overflow-hidden bg-transparent outline-none'

export function PopupModalLayer({
  finalFocus,
  onDismiss,
  open,
  portalContainer,
  sourceElement = null
}: {
  finalFocus: () => HTMLElement | false
  onDismiss: () => void
  open: boolean
  portalContainer?: HTMLElement
  sourceElement?: HTMLElement | null
}) {
  // Base UI releases the background on close and keeps the panel painted
  // until its CSS transition finishes. Include the focus guards in the inert layer.
  const closeDuration = open ? 0 : getCloseVisibleMs()
  const exitStyle = closeDuration ? { transitionDuration: `${closeDuration}ms` } : undefined
  const position = portalContainer === document.body ? 'fixed' : 'absolute'

  return (
    <DialogOverlay
      id="modal-backdrop"
      className={`${modalPortalClass} ${position}`}
      open={open}
      inert={!open || undefined}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && open) {
          onDismiss()
        }
      }}
      disablePointerDismissal
      portalContainer={portalContainer}
    >
      <DialogBackdrop className={modalBackdropClass} style={exitStyle} />
      <DialogPanel
        className={open ? modalPanelClass : `${modalPanelClass} pointer-events-none`}
        aria-label="书签操作弹窗"
        data-motion-keyboard={closeDuration ? 'preserve' : undefined}
        initialFocus={false}
        finalFocus={finalFocus}
        style={exitStyle}
      >
        <PopupModalsHost sourceElement={sourceElement} closeDuration={closeDuration} />
      </DialogPanel>
    </DialogOverlay>
  )
}
