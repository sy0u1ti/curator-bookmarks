import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'

export type NewtabWidgetToastTone = 'info' | 'error' | 'success'

export interface NewtabWidgetToastOverlayProps {
  message: string | null | undefined
  tone?: NewtabWidgetToastTone
  actionLabel?: string
  onAction?: () => void
  onDismiss?: () => void
  className?: string
}

export function NewtabWidgetToastOverlay({
  message,
  tone = 'info',
  actionLabel,
  onAction,
  onDismiss,
  className
}: NewtabWidgetToastOverlayProps) {
  const trimmed = message?.trim() ?? ''
  if (!trimmed) {
    return null
  }

  const isError = tone === 'error'
  const isSuccess = tone === 'success'

  return (
    <div
      className={cx(
        'pointer-events-none absolute inset-x-3.5 bottom-3 z-20 flex justify-center',
        className
      )}
    >
      <div
        key={`${tone}:${trimmed}:${actionLabel ?? ''}`}
        role={isError ? 'alert' : 'status'}
        aria-live={isError ? 'assertive' : 'polite'}
        className={cx(
          'newtab-widget-toast-pill pointer-events-auto inline-flex max-w-full items-center gap-2 rounded-full border px-3 py-1 text-[11px] font-medium leading-[1.35] shadow-[var(--ds-shadow-popover)] transition-opacity duration-ds-fast ease-ds-standard motion-reduce:transition-none',
          'bg-[var(--newtab-panel-bg-raised)]',
          isError
            ? 'border-ds-danger/45 text-ds-danger-text'
            : isSuccess
              ? 'border-ds-success/45 text-ds-success-text'
              : actionLabel
                ? 'border-ds-border text-ds-text-primary'
                : 'border-ds-border-subtle/70 text-ds-text-secondary shadow-none'
        )}
      >
        <span className="min-w-0 truncate">{trimmed}</span>
        {actionLabel && onAction ? (
          <button
            type="button"
            onClick={onAction}
            className="inline-flex shrink-0 cursor-pointer items-center rounded-full border border-ds-accent-line bg-ds-accent-soft px-2 py-0.5 text-[11px] font-medium leading-none text-ds-accent-text outline-none transition-colors duration-ds-fast ease-ds-standard hover:border-ds-accent hover:bg-ds-accent hover:text-ds-accent-contrast focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus"
          >
            {actionLabel}
          </button>
        ) : null}
        {onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="关闭提示"
            className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-ds-text-muted outline-none transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus"
          >
            <Icon name="X" size={11} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </div>
  )
}
