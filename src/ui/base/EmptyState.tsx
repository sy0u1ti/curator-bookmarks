import type { ReactNode } from 'react'
import { Icon, type IconName } from '../icons/Icon'
import { cx } from './utils'

export type EmptyStateSize = 'page' | 'card' | 'inline'

export interface EmptyStateProps {
  actions?: ReactNode
  align?: 'center' | 'start'
  className?: string
  description?: ReactNode
  icon?: IconName | false
  live?: boolean
  size?: EmptyStateSize
  title: ReactNode
}

export function EmptyState({
  actions,
  align,
  className,
  description,
  icon = 'Inbox',
  live = false,
  size = 'card',
  title
}: EmptyStateProps) {
  const resolvedAlign = align ?? (size === 'inline' ? 'start' : 'center')

  if (size === 'inline') {
    return (
      <div
        className={cx(
          'curator-empty-state flex min-w-0 items-center gap-2 px-3 py-3 text-xs leading-5 text-ds-text-muted',
          resolvedAlign === 'center' ? 'justify-center text-center' : 'justify-start text-left',
          className
        )}
        role={live ? 'status' : undefined}
        aria-live={live ? 'polite' : undefined}
      >
        {icon ? <Icon name={icon} size={15} className="shrink-0 text-ds-text-muted" aria-hidden="true" /> : null}
        <span className="min-w-0 text-ds-text-secondary [text-wrap:pretty]">{title}</span>
        {actions ? <div className="ml-auto flex shrink-0 items-center gap-2">{actions}</div> : null}
      </div>
    )
  }

  const isPage = size === 'page'

  return (
    <div
      className={cx(
        'curator-empty-state flex min-w-0 flex-col',
        isPage ? 'gap-4 px-8 py-12' : 'gap-2.5 px-4 py-6',
        resolvedAlign === 'center' ? 'items-center text-center' : 'items-start text-left',
        className
      )}
      role={live ? 'status' : undefined}
      aria-live={live ? 'polite' : undefined}
    >
      {icon ? (
        <span
          className={cx(
            'inline-flex shrink-0 items-center justify-center border border-ds-border-subtle bg-ds-surface-2 text-ds-text-primary/80 shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_4px_12px_-4px_rgba(0,0,0,0.45)]',
            isPage ? 'size-12 rounded-ds-md' : 'size-9 rounded-ds-sm'
          )}
          aria-hidden="true"
        >
          <Icon name={icon} size={18} />
        </span>
      ) : null}
      <div className={cx('grid min-w-0 gap-1.5', resolvedAlign === 'center' ? 'justify-items-center' : 'justify-items-start')}>
        <strong
          className={cx(
            'm-0 font-semibold tracking-[-0.015em] text-ds-text-primary [text-wrap:balance]',
            isPage ? 'text-[15px] leading-6' : 'text-[13px] leading-5'
          )}
        >
          {title}
        </strong>
        {description ? (
          <p
            className={cx(
              'm-0 text-ds-text-secondary [text-wrap:pretty]',
              isPage ? 'max-w-[440px] text-[13px] leading-6' : 'max-w-[320px] text-xs leading-5'
            )}
          >
            {description}
          </p>
        ) : null}
      </div>
      {actions ? (
        <div
          className={cx(
            'mt-1 flex flex-wrap items-center gap-2.5',
            resolvedAlign === 'center' ? 'justify-center' : 'justify-start'
          )}
        >
          {actions}
        </div>
      ) : null}
    </div>
  )
}
