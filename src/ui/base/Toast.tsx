import { Toast as BaseToast } from '@base-ui/react/toast'
import { useLayoutEffect, useMemo, useRef, type CSSProperties, type ReactNode } from 'react'
import { Icon } from '../icons/Icon'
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
  closeLabel = <Icon name="X" size={14} aria-hidden="true" />,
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
  timeout = 0,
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
    <BaseToast.Viewport className={className} style={style} data-toast-viewport="" aria-label="通知">
      {manager.toasts.map((toast) => {
        const item = itemById.get(toast.id) ?? toast.data
        const tone = toast.type || item?.type

        return (
          <BaseToast.Root
            render={<SurfaceMaterial />}
            key={toast.id}
            toast={toast}
            className={unstyled ? rootClassName : cx(
              't-toast ds-popover-surface relative flex items-center gap-[9px] overflow-hidden rounded-ds-menu py-2 pr-2.5 pl-3 text-ds-text-primary data-[type=error]:border-ds-danger/40',
              rootClassName
            )}
            data-toast-id={toast.id}
            inert={!itemById.has(toast.id) || undefined}
            swipeDirection={[]}
          >
            {!unstyled && tone === 'success' ? (
              <span aria-hidden="true" className="curator-success-mark grid size-6 shrink-0 place-items-center rounded-full bg-ds-success-soft text-ds-success-text">
                <Icon name="Check" size={16} />
              </span>
            ) : !unstyled && (tone === 'error' || tone === 'warning') ? (
              <span aria-hidden="true" className={cx('size-2 shrink-0 rounded-full', tone === 'error' ? 'bg-ds-danger' : 'bg-ds-warning')} />
            ) : null}
            <BaseToast.Content className={contentClassName}>
              <BaseToast.Title className={titleClassName} />
              <BaseToast.Description className={descriptionClassName} />
            </BaseToast.Content>
            {item?.actions ?? (
              <>
                <BaseToast.Action
                  className={unstyled ? actionClassName : cx(
                    'inline-flex h-8 shrink-0 cursor-pointer items-center rounded-ds-sm px-1.5 text-xs transition-colors duration-ds-fast hover:bg-ds-hover focus-visible:shadow-ds-focus motion-reduce:transition-none',
                    actionClassName
                  )}
                  data-toast-action={item?.action}
                  data-toast-id={toast.id}
                />
                {/* Base UI hides Close from assistive technology in a collapsed stack; this list is always shown in full. */}
                <BaseToast.Close
                  aria-hidden={false}
                  aria-label={typeof closeLabel === 'string' ? closeLabel : '关闭通知'}
                  className={unstyled ? closeClassName : cx(
                    'inline-flex h-6 min-w-6 shrink-0 cursor-pointer items-center justify-center rounded-ds-sm text-xs text-ds-text-muted transition-colors duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:shadow-ds-focus motion-reduce:transition-none',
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
              <span
                key={getToastItemSignature(item)}
                className="t-toast-countdown"
                data-pausable={(item.timeout ?? timeout) > 0 || undefined}
                aria-hidden="true"
                style={{ animationDuration: `${item.countdownMs}ms` }}
              />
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
