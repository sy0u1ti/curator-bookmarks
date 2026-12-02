import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { cx } from '../../ui/base/utils'
import {
  computeTriggerOriginMetrics,
  isKeyboardMotionInput,
  readBoxRect,
  waitForElementAnimations,
  type TriggerOriginMetrics
} from '../../ui/motion/continuity'
import { PopupInboxTriagePanel } from './PopupInboxBar'
import { PopupOpenTabsPanel } from './PopupOpenTabsPanel'
import { PopupReadLaterPanel } from './PopupReadLaterBar'

export type PopupWorkspaceOverlayKind = 'inbox' | 'open-tabs' | 'read-later'

const OVERLAY_TRIGGER_IDS: Record<PopupWorkspaceOverlayKind, string> = {
  inbox: 'popup-inbox-toggle',
  'open-tabs': 'popup-open-tabs-toggle',
  'read-later': 'popup-read-later-toggle'
}

interface OverlayLayerState {
  kind: PopupWorkspaceOverlayKind
  phase: 'open' | 'closing'
  origin: TriggerOriginMetrics
}

function measureOverlayOrigin(
  kind: PopupWorkspaceOverlayKind,
  stageElement: HTMLElement | null
): TriggerOriginMetrics {
  const trigger = typeof document !== 'undefined'
    ? document.getElementById(OVERLAY_TRIGGER_IDS[kind])
    : null
  return computeTriggerOriginMetrics(readBoxRect(trigger), readBoxRect(stageElement))
}

function toOverlayStyle(origin: TriggerOriginMetrics): CSSProperties {
  return {
    '--popup-overlay-origin-x': `${origin.originX}%`,
    '--popup-overlay-origin-y': `${origin.originY}%`,
    '--popup-overlay-enter-x': `${origin.enterX}px`,
    '--popup-overlay-enter-y': `${origin.enterY}px`,
    '--popup-overlay-clip-top': `${origin.clipTop}%`,
    '--popup-overlay-clip-right': `${origin.clipRight}%`,
    '--popup-overlay-clip-bottom': `${origin.clipBottom}%`,
    '--popup-overlay-clip-left': `${origin.clipLeft}%`
  } as CSSProperties
}

export function PopupWorkspaceOverlayHost({
  activeKind,
  className,
  children,
  onOpenFullInbox
}: {
  activeKind: PopupWorkspaceOverlayKind | null
  className?: string
  children: ReactNode
  onOpenFullInbox?: () => void
}) {
  const stageRef = useRef<HTMLDivElement | null>(null)
  const layerRef = useRef<HTMLDivElement | null>(null)
  const [layer, setLayer] = useState<OverlayLayerState | null>(() =>
    activeKind
      ? {
          kind: activeKind,
          phase: 'open',
          origin: computeTriggerOriginMetrics(null, null)
        }
      : null
  )

  useLayoutEffect(() => {
    if (activeKind) {
      const nextOrigin = measureOverlayOrigin(activeKind, stageRef.current)
      setLayer((current) => {
        if (current && current.kind === activeKind && current.phase === 'open') {
          return current
        }
        return {
          kind: activeKind,
          phase: 'open',
          origin: nextOrigin
        }
      })
      return
    }

    setLayer((current) => {
      if (!current) return null
      if (isKeyboardMotionInput()) {
        return null
      }
      if (current.phase === 'closing') return current
      const closeOrigin = measureOverlayOrigin(current.kind, stageRef.current)
      return {
        ...current,
        phase: 'closing',
        origin: closeOrigin
      }
    })
  }, [activeKind])

  useEffect(() => {
    if (!layer || layer.phase !== 'closing') return
    return waitForElementAnimations(layerRef.current, () => {
      setLayer((current) => (current?.phase === 'closing' ? null : current))
    })
  }, [layer?.kind, layer?.phase])

  const open = activeKind !== null

  return (
    <div
      ref={stageRef}
      className={cx('popup-overlay-stage relative h-full min-h-0', className)}
      data-overlay-open={open ? 'true' : 'false'}
    >
      <div
        className="popup-overlay-underlay h-full min-h-0"
        inert={open || undefined}
        aria-hidden={open || undefined}
      >
        {children}
      </div>

      {layer ? (
        <div
          ref={layerRef}
          className="popup-overlay-layer absolute inset-0 z-10"
          data-overlay-kind={layer.kind}
          data-overlay-phase={layer.phase}
          style={toOverlayStyle(layer.origin)}
          inert={layer.phase === 'closing' || undefined}
          aria-hidden={layer.phase === 'closing' || undefined}
        >
          {layer.kind === 'inbox' ? (
            <PopupInboxTriagePanel className="h-full w-full" onOpenFullInbox={onOpenFullInbox} />
          ) : layer.kind === 'open-tabs' ? (
            <PopupOpenTabsPanel className="h-full w-full" />
          ) : (
            <PopupReadLaterPanel className="h-full w-full" />
          )}
        </div>
      ) : null}
    </div>
  )
}
