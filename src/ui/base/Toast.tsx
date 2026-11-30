import { Toast as BaseToast } from '@base-ui/react/toast'
import { useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties, type ReactNode } from 'react'
import { Button } from './Button'
import { SurfaceMaterial } from './SurfaceMaterial'
import { cx } from './utils'

export interface ToastItem {
  action?: string
  actionLabel?: ReactNode
  actions?: ReactNode
  countdownMs?: number
  description: ReactNode
  id: string
  priority?: 'high' | 'low'
  timeout?: number
  title?: ReactNode
  type?: string
}

export interface ToastListProps {
  actionClassName?: string
  className?: string
  closeClassName?: string
  closeLabel?: ReactNode
  contentClassName?: string
  descriptionClassName?: string
  items: ToastItem[]
  limit?: number
  rootClassName?: string
  style?: CSSProperties
  titleClassName?: string
  timeout?: number
  unstyled?: boolean
}

export function ToastList({
  actionClassName,
  className,
  closeClassName,
  closeLabel = '关闭',
  contentClassName,
  descriptionClassName,
  items,
  limit,
  rootClassName,
  style,
  titleClassName,
  timeout = 0,
  unstyled = false
}: ToastListProps) {
  return (
    <BaseToast.Provider limit={limit ?? Math.max(1, items.length || 1)} timeout={timeout}>
      <ToastListViewport
        actionClassName={actionClassName}
        className={className}
        closeClassName={closeClassName}
        closeLabel={closeLabel}
        contentClassName={contentClassName}
        descriptionClassName={descriptionClassName}
        items={items}
        rootClassName={rootClassName}
        style={style}
        titleClassName={titleClassName}
        timeout={timeout}
        unstyled={unstyled}
      />
    </BaseToast.Provider>
  )
}

function ToastCountdownBar({ durationMs }: { durationMs: number }) {
  const barRef = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    const bar = barRef.current
    if (!bar || durationMs <= 0) return
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      bar.style.transform = 'scaleX(1)'
      return
    }
    const toastRoot = bar.closest<HTMLElement>('.t-toast')
    let remaining = durationMs
    let lastTime = performance.now()
    let rafId = 0

    const tick = (now: number) => {
      const paused = Boolean(toastRoot && (toastRoot.matches(':hover') || toastRoot.matches(':focus-within')))
      if (!paused) {
        remaining = Math.max(0, remaining - Math.min(100, now - lastTime))
      }
      lastTime = now
      bar.style.transform = `scaleX(${(remaining / durationMs).toFixed(4)})`
      if (remaining > 0) {
        rafId = window.requestAnimationFrame(tick)
      }
    }

    bar.style.transform = 'scaleX(1)'
    rafId = window.requestAnimationFrame(tick)
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId)
    }
  }, [durationMs])

  return <span ref={barRef} className="t-toast-countdown" aria-hidden="true" />
}

function ToastListViewport({
  actionClassName,
  className,
  closeClassName,
  closeLabel,
  contentClassName,
  descriptionClassName,
  items,
  rootClassName,
  style,
  titleClassName,
  timeout,
  unstyled
}: Omit<ToastListProps, 'limit'>) {
  const manager = BaseToast.useToastManager<ToastItem>()
  const syncedSignaturesRef = useRef<Map<string, string> | null>(null)
  if (syncedSignaturesRef.current === null) {
    syncedSignaturesRef.current = new Map()
  }
  const syncedSignatures = syncedSignaturesRef.current
  const itemById = useMemo(() => {
    return new Map(items.map((item) => [item.id, item]))
  }, [items])

  useLayoutEffect(() => {
    const nextIds = new Set(items.map((item) => item.id))
    for (const id of syncedSignatures.keys()) {
      if (!nextIds.has(id)) syncedSignatures.delete(id)
    }
    const activeToastIds = new Set<string>()
    for (const toast of manager.toasts) {
      if (!nextIds.has(toast.id) && toast.transitionStatus !== 'ending') {
        manager.close(toast.id)
        syncedSignatures.delete(toast.id)
      } else if (toast.transitionStatus !== 'ending') {
        activeToastIds.add(toast.id)
      }
    }

    for (const item of items) {
      const signature = getToastItemSignature(item)
      if (syncedSignatures.get(item.id) === signature) {
        continue
      }

      const payload = {
        actionProps: item.action
          ? {
              children: item.actionLabel || '操作'
            }
          : undefined,
        description: item.description,
        data: item,
        priority: item.priority,
        title: item.title,
        timeout: item.timeout ?? timeout,
        type: item.type
      }
      if (activeToastIds.has(item.id)) {
        manager.update(item.id, payload)
      } else {
        manager.add({ ...payload, id: item.id })
      }
      syncedSignatures.set(item.id, signature)
    }
  }, [items, manager, syncedSignatures, timeout])

  return (
    <BaseToast.Viewport className={className} style={style} aria-label="通知">
      {manager.toasts.map((toast) => {
        const item = itemById.get(toast.id) ?? toast.data
        const tone = toast.type || item?.type

        return (
          <BaseToast.Root
            render={<SurfaceMaterial />}
            key={toast.id}
            toast={toast}
            className={unstyled ? rootClassName : cx(
              't-toast relative flex items-center gap-3 overflow-hidden rounded-ds-lg border border-ds-border bg-ds-surface-2/92 px-4 py-3 text-ds-text-primary backdrop-blur-md [filter:var(--ds-filter-popover)] data-[type=error]:border-ds-danger/40 data-[type=success]:border-ds-border-hover',
              rootClassName
            )}
            data-toast-id={toast.id}
            inert={!itemById.has(toast.id) || undefined}
            swipeDirection={[]}
          >
            {!unstyled && (tone === 'success' || tone === 'error' || tone === 'warning') ? (
              <span
                aria-hidden="true"
                className={cx(
                  'size-2 shrink-0 rounded-full',
                  tone === 'success' ? 'bg-ds-success' : tone === 'error' ? 'bg-ds-danger' : 'bg-ds-warning'
                )}
              />
            ) : null}
            <BaseToast.Content className={contentClassName}>
              <BaseToast.Title className={titleClassName} />
              <BaseToast.Description className={descriptionClassName} />
            </BaseToast.Content>
            {item?.actions ?? (
              <>
                <BaseToast.Action
                  className={unstyled ? actionClassName : cx(
                    'inline-flex h-8 items-center rounded-ds-sm border border-ds-border px-3 text-xs',
                    actionClassName
                  )}
                  data-toast-action={item?.action}
                  data-toast-id={toast.id}
                />
                <BaseToast.Close
                  aria-label={typeof closeLabel === 'string' ? closeLabel : '关闭通知'}
                  className={unstyled ? closeClassName : cx(
                    'inline-flex h-8 items-center rounded-ds-sm border border-ds-border px-3 text-xs',
                    closeClassName
                  )}
                  render={<Button type="button" unstyled />}
                  data-dismiss-toast={toast.id}
                >
                  {closeLabel}
                </BaseToast.Close>
              </>
            )}
            {item?.countdownMs && item.countdownMs > 0 ? (
              <ToastCountdownBar key={`${toast.id}:${item.countdownMs}`} durationMs={item.countdownMs} />
            ) : null}
          </BaseToast.Root>
        )
      })}
    </BaseToast.Viewport>
  )
}

function getToastItemSignature(item: ToastItem): string {
  return [
    item.id,
    String(item.title ?? ''),
    String(item.description ?? ''),
    item.action ?? '',
    String(item.actionLabel ?? ''),
    item.priority ?? '',
    item.timeout ?? '',
    item.type ?? '',
    item.countdownMs ?? '',
    item.actions ? 'custom-actions' : ''
  ].join('\u0001')
}
