import { useEffect, useLayoutEffect, useRef, type FocusEvent, type ReactNode } from 'react'
import { getOperableTabbableElements, isOperableTabbableElement } from './folder-picker-a11y.js'

type SlotPane = 'primary' | 'secondary'

function findOperableSlotButton(pane: HTMLDivElement | null): HTMLButtonElement | null {
  if (!pane || pane.inert) {
    return null
  }
  for (const button of pane.querySelectorAll<HTMLButtonElement>('button')) {
    if (isOperableTabbableElement(button)) {
      return button
    }
  }
  return null
}

function findFocusableSlotButton(pane: HTMLDivElement | null): HTMLButtonElement | null {
  if (!pane || pane.inert) {
    return null
  }
  for (const button of pane.querySelectorAll<HTMLButtonElement>('button')) {
    if (
      button.isConnected &&
      button.tabIndex >= 0 &&
      !button.matches(':disabled') &&
      !button.inert &&
      !button.closest('[inert], [hidden], [aria-hidden="true"]') &&
      button.getClientRects().length > 0 &&
      getComputedStyle(button).visibility !== 'hidden'
    ) {
      return button
    }
  }
  return null
}

/** Start and in-progress controls share one row, without an empty reserved row. */
export function RunActionSlot({ active, primary, children }: {
  active: boolean
  primary: ReactNode
  children: ReactNode
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const primaryRef = useRef<HTMLDivElement>(null)
  const secondaryRef = useRef<HTMLDivElement>(null)
  const focusedPaneRef = useRef<SlotPane | null>(null)
  const pendingFocusPaneRef = useRef<SlotPane | null>(null)
  const syncingFocusRef = useRef(false)
  const prevActiveRef = useRef(active)

  useEffect(() => {
    const clearIfOutside = (target: EventTarget | null) => {
      if (syncingFocusRef.current) {
        return
      }
      if (!(target instanceof Node) || !rootRef.current?.contains(target)) {
        focusedPaneRef.current = null
        pendingFocusPaneRef.current = null
      }
    }
    const handleFocusIn = (event: Event) => clearIfOutside(event.target)
    const handlePointerDown = (event: Event) => clearIfOutside(event.target)
    document.addEventListener('focusin', handleFocusIn, true)
    document.addEventListener('pointerdown', handlePointerDown, true)
    return () => {
      document.removeEventListener('focusin', handleFocusIn, true)
      document.removeEventListener('pointerdown', handlePointerDown, true)
    }
  }, [])

  useLayoutEffect(() => {
    const wasActive = prevActiveRef.current
    prevActiveRef.current = active
    const outgoingKey: SlotPane = active ? 'primary' : 'secondary'
    const incomingKey: SlotPane = active ? 'secondary' : 'primary'
    const outgoingPane = active ? primaryRef.current : secondaryRef.current
    const incomingPane = active ? secondaryRef.current : primaryRef.current
    const focused = document.activeElement
    const insideOutgoing = Boolean(outgoingPane && focused && outgoingPane.contains(focused))
    const shouldTransfer = insideOutgoing || (wasActive !== active && focusedPaneRef.current === outgoingKey)

    const focusElement = (target: HTMLElement): boolean => {
      syncingFocusRef.current = true
      try {
        target.focus({ preventScroll: true })
        return document.activeElement === target
      } finally {
        syncingFocusRef.current = false
      }
    }

    if (shouldTransfer) {
      const operable = findOperableSlotButton(incomingPane)
      if (operable && focusElement(operable)) {
        focusedPaneRef.current = incomingKey
        pendingFocusPaneRef.current = null
        return
      }

      const focusableFallback = findFocusableSlotButton(incomingPane)
      if (focusableFallback && focusElement(focusableFallback)) {
        focusedPaneRef.current = incomingKey
        pendingFocusPaneRef.current = incomingKey
        return
      }

      const nearbyHost = rootRef.current?.parentElement
      const nearbyTarget = nearbyHost
        ? getOperableTabbableElements(nearbyHost).find((el) => !outgoingPane?.contains(el))
        : null
      if (nearbyTarget && focusElement(nearbyTarget)) {
        focusedPaneRef.current = null
        pendingFocusPaneRef.current = incomingKey
        return
      }

      if (rootRef.current && focusElement(rootRef.current)) {
        focusedPaneRef.current = incomingKey
      }
      pendingFocusPaneRef.current = incomingKey
      return
    }

    if (pendingFocusPaneRef.current === incomingKey) {
      const operable = findOperableSlotButton(incomingPane)
      if (operable && focusElement(operable)) {
        focusedPaneRef.current = incomingKey
        pendingFocusPaneRef.current = null
      }
    }
  })

  const handleBlurCapture = (event: FocusEvent<HTMLDivElement>) => {
    if (syncingFocusRef.current) {
      return
    }
    const nextTarget = event.relatedTarget
    if (nextTarget instanceof Node && !rootRef.current?.contains(nextTarget)) {
      focusedPaneRef.current = null
      pendingFocusPaneRef.current = null
    }
  }

  return (
    <div className="options-run-action-slot outline-none" ref={rootRef} tabIndex={-1} onBlurCapture={handleBlurCapture}>
      <div
        ref={primaryRef}
        className={active ? 'opacity-0 invisible pointer-events-none' : 'opacity-100'}
        style={active ? undefined : { transitionProperty: 'opacity' }}
        inert={active || undefined}
        onFocusCapture={() => {
          focusedPaneRef.current = 'primary'
          if (!syncingFocusRef.current) {
            pendingFocusPaneRef.current = null
          }
        }}
      >
        {primary}
      </div>
      <div
        ref={secondaryRef}
        className={active ? 'options-run-secondary-actions opacity-100' : 'options-run-secondary-actions opacity-0 invisible pointer-events-none'}
        style={active ? { transitionProperty: 'opacity' } : undefined}
        inert={!active || undefined}
        onFocusCapture={() => {
          focusedPaneRef.current = 'secondary'
          if (!syncingFocusRef.current) {
            pendingFocusPaneRef.current = null
          }
        }}
      >
        {children}
      </div>
    </div>
  )
}
