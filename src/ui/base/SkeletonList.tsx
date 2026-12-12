import { useDelayedLoading } from '../motion/useDelayedLoading'
import { cx } from './utils'

export type SkeletonListVariant = 'rows' | 'compact-rows' | 'article' | 'tags' | 'lines'

export interface SkeletonListProps {
  className?: string
  delayMs?: number
  label: string
  rows?: number
  variant?: SkeletonListVariant
}

const ROW_TITLE_WIDTHS = ['w-[68%]', 'w-[54%]', 'w-[76%]', 'w-[60%]', 'w-[48%]'] as const
const ROW_SUB_WIDTHS = ['w-[42%]', 'w-[58%]', 'w-[36%]', 'w-[50%]', 'w-[44%]'] as const
const LINE_WIDTHS = ['w-[92%]', 'w-[84%]', 'w-[96%]', 'w-[72%]', 'w-[88%]', 'w-[64%]'] as const

export function SkeletonList({
  className,
  delayMs = 180,
  label,
  rows = 4,
  variant = 'rows'
}: SkeletonListProps) {
  const visible = useDelayedLoading(true, delayMs)
  const count = Math.max(1, rows)

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      className={cx(
        'min-w-0 transition-opacity duration-ds-fast ease-ds-standard motion-reduce:transition-none',
        visible ? 'opacity-100' : 'opacity-0',
        className
      )}
    >
      <span className="sr-only">{label}</span>

      {variant === 'article' ? (
        <div aria-hidden="true" className="mx-auto grid w-full max-w-[65ch] gap-4 py-1">
          <div className="grid gap-2">
            <span className="curator-skeleton-shimmer block h-5 w-[64%] rounded-ds-xs bg-[var(--ds-skeleton-fill)]" />
            <span className="curator-skeleton-shimmer block h-3 w-[38%] rounded-ds-xs bg-[var(--ds-skeleton-fill-subtle)]" />
          </div>
          {Array.from({ length: Math.max(3, count) }, (_, blockIndex) => (
            <div key={blockIndex} className="grid gap-2">
              <span className="curator-skeleton-shimmer block h-3.5 w-[96%] rounded-ds-xs bg-[var(--ds-skeleton-fill-subtle)]" />
              <span className="curator-skeleton-shimmer block h-3.5 w-[88%] rounded-ds-xs bg-[var(--ds-skeleton-fill-subtle)]" />
              <span
                className={cx(
                  'curator-skeleton-shimmer block h-3.5 rounded-ds-xs bg-[var(--ds-skeleton-fill-subtle)]',
                  blockIndex % 2 === 0 ? 'w-[70%]' : 'w-[58%]'
                )}
              />
            </div>
          ))}
        </div>
      ) : variant === 'tags' ? (
        <div aria-hidden="true" className="grid gap-1 py-1">
          {Array.from({ length: count }, (_, idx) => (
            <div key={idx} className="flex h-7 items-center justify-between gap-2 px-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="curator-skeleton-shimmer size-3.5 shrink-0 rounded-ds-xs bg-[var(--ds-skeleton-fill)]" />
                <span
                  className={cx(
                    'curator-skeleton-shimmer block h-3 rounded-ds-xs bg-[var(--ds-skeleton-fill-subtle)]',
                    ROW_TITLE_WIDTHS[idx % ROW_TITLE_WIDTHS.length]
                  )}
                />
              </div>
              <span className="curator-skeleton-shimmer h-3 w-5 shrink-0 rounded-ds-xs bg-[var(--ds-skeleton-fill-subtle)]" />
            </div>
          ))}
        </div>
      ) : variant === 'lines' ? (
        <div aria-hidden="true" className="grid gap-2 py-2">
          {Array.from({ length: count }, (_, idx) => (
            <span
              key={idx}
              className={cx(
                'curator-skeleton-shimmer block h-3 rounded-ds-xs bg-[var(--ds-skeleton-fill-subtle)]',
                LINE_WIDTHS[idx % LINE_WIDTHS.length]
              )}
            />
          ))}
        </div>
      ) : variant === 'compact-rows' ? (
        <div aria-hidden="true" className="grid gap-1.5">
          {Array.from({ length: count }, (_, idx) => (
            <div
              key={idx}
              className="flex min-h-[44px] items-center gap-2.5 rounded-ds-sm border border-ds-border-subtle/60 bg-ds-surface-2/40 px-2.5 py-2"
            >
              <span className="curator-skeleton-shimmer size-4 shrink-0 rounded-ds-xs bg-[var(--ds-skeleton-fill)]" />
              <div className="grid min-w-0 flex-1 gap-1.5">
                <span
                  className={cx(
                    'curator-skeleton-shimmer block h-3 rounded-ds-xs bg-[var(--ds-skeleton-fill)]',
                    ROW_TITLE_WIDTHS[idx % ROW_TITLE_WIDTHS.length]
                  )}
                />
                <span
                  className={cx(
                    'curator-skeleton-shimmer block h-2.5 rounded-ds-xs bg-[var(--ds-skeleton-fill-subtle)]',
                    ROW_SUB_WIDTHS[idx % ROW_SUB_WIDTHS.length]
                  )}
                />
              </div>
              <span className="curator-skeleton-shimmer h-6 w-12 shrink-0 rounded-ds-xs bg-[var(--ds-skeleton-fill-subtle)]" />
            </div>
          ))}
        </div>
      ) : (
        <div aria-hidden="true" className="grid gap-2">
          {Array.from({ length: count }, (_, idx) => (
            <div
              key={idx}
              className="flex min-h-[56px] items-center justify-between gap-3 rounded-ds-sm border border-ds-border-subtle/70 bg-ds-surface-2/45 px-3 py-2.5"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <span className="curator-skeleton-shimmer size-5 shrink-0 rounded-ds-xs bg-[var(--ds-skeleton-fill)]" />
                <div className="grid min-w-0 flex-1 gap-1.5">
                  <span
                    className={cx(
                      'curator-skeleton-shimmer block h-3.5 rounded-ds-xs bg-[var(--ds-skeleton-fill)]',
                      ROW_TITLE_WIDTHS[idx % ROW_TITLE_WIDTHS.length]
                    )}
                  />
                  <span
                    className={cx(
                      'curator-skeleton-shimmer block h-2.5 rounded-ds-xs bg-[var(--ds-skeleton-fill-subtle)]',
                      ROW_SUB_WIDTHS[idx % ROW_SUB_WIDTHS.length]
                    )}
                  />
                </div>
              </div>
              <span className="curator-skeleton-shimmer h-7 w-16 shrink-0 rounded-ds-sm bg-[var(--ds-skeleton-fill-subtle)]" />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
