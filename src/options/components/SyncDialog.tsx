import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { prefersReducedMotion } from '../../shared/motion'
import { DialogBackdrop, DialogOverlay, DialogPanel } from '../../ui/base/Dialog'
import {
  CONTINUITY_EASE_SETTLE,
  isKeyboardMotionInput,
  readBoxRect,
  type BoxRect
} from '../../ui/motion/continuity'
import {
  OPTIONS_MODAL_BACKDROP_CLASS,
  OPTIONS_MODAL_PANEL_CLASS,
  OPTIONS_MODAL_WIDE_PANEL_CLASS
} from './options-modal-classes.js'

function isVisibleViewportRect(rect: BoxRect | null): rect is BoxRect {
  if (!rect || rect.width <= 0 || rect.height <= 0) return false
  return (
    rect.top + rect.height > 0 &&
    rect.top < window.innerHeight &&
    rect.left + rect.width > 0 &&
    rect.left < window.innerWidth
  )
}

/** The options page's modal shell for sync: a confirmation, or a form whose body scrolls. */
export function SyncDialog({ open, onClose, labelledBy, describedBy, form = false, sourceElement = null, children }: {
  open: boolean
  onClose: () => void
  labelledBy: string
  describedBy?: string
  form?: boolean
  sourceElement?: HTMLElement | null
  children: ReactNode
}) {
  const panelRef = useRef<HTMLDivElement | null>(null)
  const wasOpenRef = useRef(false)
  const sourceSnapshotRef = useRef<{ element: HTMLElement | null; rect: BoxRect; radius: string } | null>(null)
  const animRef = useRef<Animation | null>(null)
  const pendingFrameRef = useRef<number | null>(null)
  const runTokenRef = useRef(0)

  useEffect(() => () => {
    runTokenRef.current += 1
    if (pendingFrameRef.current !== null) {
      window.cancelAnimationFrame(pendingFrameRef.current)
      pendingFrameRef.current = null
    }
    animRef.current?.cancel()
    animRef.current = null
  }, [])

  useLayoutEffect(() => {
    const wasOpen = wasOpenRef.current
    wasOpenRef.current = open
    if (wasOpen === open) return

    const panel = panelRef.current
    const runToken = ++runTokenRef.current
    if (pendingFrameRef.current !== null) {
      window.cancelAnimationFrame(pendingFrameRef.current)
      pendingFrameRef.current = null
    }
    animRef.current?.cancel()
    animRef.current = null
    if (!panel || typeof panel.animate !== 'function') return

    const reduced = prefersReducedMotion()
    const keyboard = isKeyboardMotionInput()
    const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 640

    if (open && !wasOpen) {
      const fallbackActive =
        typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
          ? document.activeElement.closest<HTMLElement>('li.sync-profile-item, button')
          : null
      const originEl = (sourceElement?.isConnected ? sourceElement : null) ?? fallbackActive
      const originRect = readBoxRect(originEl)
      if (originEl && isVisibleViewportRect(originRect)) {
        sourceSnapshotRef.current = {
          element: originEl,
          rect: originRect,
          radius: getComputedStyle(originEl).borderRadius || '12px'
        }
      } else {
        sourceSnapshotRef.current = null
      }

      if (reduced || !sourceSnapshotRef.current) return
      const source = sourceSnapshotRef.current

      const launchOpenFlip = (): boolean => {
        if (runToken !== runTokenRef.current || !panel.isConnected) return true
        const rawRect = readBoxRect(panel)
        const targetWidth = panel.offsetWidth || rawRect?.width || 0
        const targetHeight = panel.offsetHeight || rawRect?.height || 0
        if (!rawRect || targetWidth <= 0 || targetHeight <= 0) return false

        const dx = (source.rect.left + source.rect.width / 2) - (rawRect.left + rawRect.width / 2)
        const dy = (source.rect.top + source.rect.height / 2) - (rawRect.top + rawRect.height / 2)
        const sx = Math.max(0.45, Math.min(1.1, source.rect.width / targetWidth))
        const sy = Math.max(0.32, Math.min(1.1, source.rect.height / targetHeight))
        const targetRadius = getComputedStyle(panel).borderRadius || '24px'
        const duration = keyboard ? 160 : isNarrow ? 340 : 290

        animRef.current = panel.animate(
          [
            {
              transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`,
              borderRadius: source.radius,
              opacity: 0.72
            },
            {
              transform: 'translate3d(0, 0, 0) scale(1, 1)',
              borderRadius: targetRadius,
              opacity: 1
            }
          ],
          {
            duration,
            easing: CONTINUITY_EASE_SETTLE,
            composite: 'replace'
          }
        )
        return true
      }

      if (!launchOpenFlip()) {
        queueMicrotask(() => {
          if (!launchOpenFlip() && runToken === runTokenRef.current) {
            pendingFrameRef.current = window.requestAnimationFrame(() => {
              pendingFrameRef.current = null
              launchOpenFlip()
            })
          }
        })
      }
      return
    }

    if (!open && wasOpen && !reduced && !keyboard) {
      const source = sourceSnapshotRef.current
      const liveRect = source?.element?.isConnected ? readBoxRect(source.element) : source?.rect ?? null
      const currentRect = readBoxRect(panel)
      if (!isVisibleViewportRect(liveRect) || !currentRect || currentRect.width <= 0 || currentRect.height <= 0) {
        return
      }
      const dx = (liveRect.left + liveRect.width / 2) - (currentRect.left + currentRect.width / 2)
      const dy = (liveRect.top + liveRect.height / 2) - (currentRect.top + currentRect.height / 2)
      const sx = Math.max(0.45, Math.min(1.1, liveRect.width / currentRect.width))
      const sy = Math.max(0.35, Math.min(1.1, liveRect.height / currentRect.height))
      const currentRadius = getComputedStyle(panel).borderRadius || '24px'

      animRef.current = panel.animate(
        [
          {
            transform: 'translate3d(0, 0, 0) scale(1, 1)',
            borderRadius: currentRadius
          },
          {
            transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`,
            borderRadius: source?.radius || '12px'
          }
        ],
        {
          duration: isNarrow ? 250 : 210,
          easing: CONTINUITY_EASE_SETTLE,
          composite: 'replace'
        }
      )
    }
  }, [open, sourceElement])

  return (
    <DialogOverlay
      className="pointer-events-none fixed inset-0 z-30 grid place-items-center p-5"
      open={open}
      onOpenChange={(nextOpen) => { if (!nextOpen && open) onClose() }}
      modal
      disablePointerDismissal
    >
      {/* A form holds unsaved input: only its own controls and Escape close it. */}
      <DialogBackdrop className={OPTIONS_MODAL_BACKDROP_CLASS} onClick={form ? undefined : onClose} />
      <DialogPanel
        ref={panelRef}
        layout={form ? 'workspace' : 'centered'}
        className={form ? OPTIONS_MODAL_WIDE_PANEL_CLASS : OPTIONS_MODAL_PANEL_CLASS}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
      >
        {children}
      </DialogPanel>
    </DialogOverlay>
  )
}
