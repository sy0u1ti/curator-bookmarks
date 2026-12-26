import { Toast as BaseToast } from '@base-ui/react/toast'
import { useEffect, useMemo, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { UNDO_WINDOW_MS } from '../../shared/constants.js'
import { Button } from '../../ui/base/Button'
import { StableLabel } from '../../ui/base/StatusMessage'
import { ToastList, type ToastItem } from '../../ui/base/Toast'
import { Icon } from '../../ui/icons/Icon'
import {
  dispatchOptionsToastAction,
  dispatchOptionsUndo,
  registerOptionsToastHost,
  useOptionsChannelToasts,
  useOptionsUndoToastView
} from './options-undo-toast-store.js'
import { useSelectionDockMetrics } from './selection-dock-store'

export function OptionsUndoToast() {
  const view = useOptionsUndoToastView()
  const channelToasts = useOptionsChannelToasts()
  const dock = useSelectionDockMetrics()

  useEffect(registerOptionsToastHost, [])

  const items = useMemo<ToastItem[]>(() => {
    const combined: ToastItem[] = channelToasts.map((item) => ({ ...item, timeout: item.timeout ?? 0 }))
    if (view) {
      combined.push({
        actions: (
          <div className="flex shrink-0 items-center gap-1">
            {view.actionLabel ? (
              <Button size="sm" type="button" variant="ghost" disabled={view.busy} onClick={() => void dispatchOptionsToastAction(view.id)}>
                {view.actionLabel}
              </Button>
            ) : null}
            {view.undoable ? (
              <Button size="sm" type="button" variant="ghost" disabled={view.busy} onClick={() => void dispatchOptionsUndo(view.id)}>
                <StableLabel text={view.busy ? '恢复中…' : '撤销'} reserve={['恢复中…', '撤销']} />
              </Button>
            ) : null}
            {/* Base UI hides Close from assistive technology in a collapsed stack; these toasts are always shown in full. */}
            <BaseToast.Close render={<Button size="icon-sm" type="button" variant="ghost" />} aria-label="关闭通知" aria-hidden={false}>
              <Icon name="X" size={14} aria-hidden="true" />
            </BaseToast.Close>
          </div>
        ),
        countdownMs: view.undoable && !view.busy ? UNDO_WINDOW_MS : undefined,
        description: view.detail,
        id: view.id,
        timeout: UNDO_WINDOW_MS,
        title: view.title,
        type: view.tone
      })
    }
    return combined
  }, [channelToasts, view])

  const dockLiftPx = dock ? Math.max(0, Math.round(dock.bottom + dock.height + 12 - 16)) : 0
  const viewportStyle: CSSProperties | undefined = dockLiftPx > 0
    ? { transform: `translate3d(0, -${dockLiftPx}px, 0)` }
    : undefined

  return createPortal(
    <ToastList
      className="options-toast-viewport pointer-events-none fixed bottom-4 right-4 z-50 grid w-[min(400px,calc(100vw-32px))] gap-2"
      style={viewportStyle}
      rootClassName="pointer-events-auto data-[type=error]:border-ds-danger/35"
      contentClassName="min-w-0 flex-1"
      titleClassName={view?.tone === 'error' ? 'm-0 text-[13px] font-semibold text-ds-danger-text' : 'm-0 text-[13px] font-semibold'}
      descriptionClassName="m-0 text-xs leading-relaxed text-ds-text-secondary [overflow-wrap:anywhere] empty:hidden"
      closeClassName="shrink-0"
      timeout={UNDO_WINDOW_MS}
      items={items}
    />,
    document.body
  )
}
