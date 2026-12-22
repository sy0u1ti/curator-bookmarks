import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { cx } from '../../ui/base/utils'
import {
  computeTriggerOriginMetrics,
  isKeyboardMotionInput,
  readBoxRect,
  waitForElementAnimations,
  type TriggerOriginMetrics
} from '../../ui/motion/continuity'
import { clearLastAiContextPackSnapshot } from '../../ui/components/AiContextPackDialog'
import {
  clearPopupAiContextPackPayload,
  isPopupAiContextPackOpen
} from '../popup-ai-context-store'
import { PopupAiContextPackPanel } from './PopupAiContextPackPanel'
import { PopupInboxTriagePanel } from './PopupInboxBar'
import { PopupOpenTabsPanel } from './PopupOpenTabsPanel'
import { PopupReadLaterPanel } from './PopupReadLaterBar'

export type PopupWorkspaceOverlayKind = 'inbox' | 'open-tabs' | 'read-later' | 'ai-context-pack'

const OVERLAY_TRIGGER_IDS: Record<PopupWorkspaceOverlayKind, string> = {
  inbox: 'popup-inbox-toggle',
  'read-later': 'popup-read-later-toggle',
  'open-tabs': 'popup-open-tabs-toggle',
  'ai-context-pack': 'open-ai-context-pack'
}

const OVERLAY_ORDER: readonly PopupWorkspaceOverlayKind[] = ['inbox', 'read-later', 'open-tabs', 'ai-context-pack']

type OverlaySwapDirection = 'left' | 'right' | 'none'

interface OverlayLayerState {
  kind: PopupWorkspaceOverlayKind
  phase: 'open' | 'closing'
  origin: TriggerOriginMetrics
  swapDirection: OverlaySwapDirection
  revision: number
}

interface ExitingSwapLayer {
  kind: PopupWorkspaceOverlayKind
  direction: Exclude<OverlaySwapDirection, 'none'>
  revision: number
}

function resolveSwapDirection(
  fromKind: PopupWorkspaceOverlayKind,
  toKind: PopupWorkspaceOverlayKind
): Exclude<OverlaySwapDirection, 'none'> {
  if (typeof document !== 'undefined') {
    const fromRect = readBoxRect(document.getElementById(OVERLAY_TRIGGER_IDS[fromKind]))
    const toRect = readBoxRect(document.getElementById(OVERLAY_TRIGGER_IDS[toKind]))
    if (fromRect && toRect && Math.abs(toRect.left - fromRect.left) > 2) {
      return toRect.left > fromRect.left ? 'right' : 'left'
    }
  }
  return OVERLAY_ORDER.indexOf(toKind) >= OVERLAY_ORDER.indexOf(fromKind) ? 'right' : 'left'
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
  const exitingLayerRef = useRef<HTMLDivElement | null>(null)
  const revisionRef = useRef(0)
  const [exitingSwap, setExitingSwap] = useState<ExitingSwapLayer | null>(null)
  const [layer, setLayer] = useState<OverlayLayerState | null>(() =>
    activeKind
      ? {
          kind: activeKind,
          phase: 'open',
          origin: computeTriggerOriginMetrics(null, null),
          swapDirection: 'none',
          revision: 0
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
        const revision = ++revisionRef.current
        if (current && current.phase === 'open' && current.kind !== activeKind && !isKeyboardMotionInput()) {
          const direction = resolveSwapDirection(current.kind, activeKind)
          setExitingSwap({ kind: current.kind, direction, revision })
          return {
            kind: activeKind,
            phase: 'open',
            origin: nextOrigin,
            swapDirection: direction,
            revision
          }
        }
        setExitingSwap(null)
        return {
          kind: activeKind,
          phase: 'open',
          origin: nextOrigin,
          swapDirection: 'none',
          revision
        }
      })
      return
    }

    setExitingSwap(null)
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
        origin: closeOrigin,
        swapDirection: 'none'
      }
    })
  }, [activeKind])

  useEffect(() => {
    if (!layer || layer.phase !== 'closing') return
    return waitForElementAnimations(layerRef.current, () => {
      setLayer((current) => (current?.phase === 'closing' ? null : current))
    })
  }, [layer?.kind, layer?.phase])

  useEffect(() => {
    if (!exitingSwap) return
    const targetRevision = exitingSwap.revision
    return waitForElementAnimations(exitingLayerRef.current, () => {
      setExitingSwap((current) => (current?.revision === targetRevision ? null : current))
    })
  }, [exitingSwap])

  useEffect(() => {
    if (
      activeKind !== 'ai-context-pack' &&
      layer?.kind !== 'ai-context-pack' &&
      exitingSwap?.kind !== 'ai-context-pack' &&
      !isPopupAiContextPackOpen()
    ) {
      clearPopupAiContextPackPayload()
      clearLastAiContextPackSnapshot()
    }
  }, [activeKind, layer?.kind, exitingSwap?.kind])

  const open = activeKind !== null

  const renderOverlayPanel = (kind: PopupWorkspaceOverlayKind, exiting = false) => {
    if (kind === 'inbox') {
      return <PopupInboxTriagePanel className="h-full w-full" onOpenFullInbox={onOpenFullInbox} />
    }
    if (kind === 'open-tabs') {
      return <PopupOpenTabsPanel className="h-full w-full" />
    }
    if (kind === 'ai-context-pack') {
      return <PopupAiContextPackPanel className="h-full w-full" exiting={exiting} />
    }
    return <PopupReadLaterPanel className="h-full w-full" />
  }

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

      {exitingSwap ? (
        <div
          key={`swap-out-${exitingSwap.kind}-${exitingSwap.revision}`}
          ref={exitingLayerRef}
          className="popup-overlay-swap-out absolute inset-0 z-[9] pointer-events-none"
          data-overlay-kind={exitingSwap.kind}
          data-overlay-swap-out={exitingSwap.direction}
          inert
          aria-hidden="true"
        >
          {renderOverlayPanel(exitingSwap.kind, true)}
        </div>
      ) : null}

      {layer ? (
        <div
          key={layer.swapDirection !== 'none' ? `swap-in-${layer.kind}-${layer.revision}` : 'active-overlay'}
          ref={layerRef}
          className="popup-overlay-layer absolute inset-0 z-10"
          data-overlay-kind={layer.kind}
          data-overlay-phase={layer.phase}
          data-overlay-swap-in={layer.swapDirection !== 'none' ? layer.swapDirection : undefined}
          style={toOverlayStyle(layer.origin)}
          inert={layer.phase === 'closing' || undefined}
          aria-hidden={layer.phase === 'closing' || undefined}
        >
          {renderOverlayPanel(layer.kind)}
        </div>
      ) : null}
    </div>
  )
}
