import { cva, type VariantProps } from 'class-variance-authority'
import type { HTMLAttributes } from 'react'
import { TextSwap } from '../motion/TextSwap'
import { StableLabel } from './StatusMessage'
import { cx } from './utils'

const statusPillVariants = cva(
  'inline-flex min-h-6 shrink-0 items-center justify-center whitespace-nowrap rounded-full border px-2.5 text-xs font-medium leading-none tracking-[0] tabular-nums transition-[opacity,color,background-color,border-color] duration-ds-standard ease-ds-standard motion-reduce:transition-none',
  {
    variants: {
      tone: {
        muted: 'border-ds-border bg-ds-page text-ds-text-secondary',
        neutral: 'border-ds-hover bg-ds-surface-2 text-ds-text-muted',
        success: 'border-ds-success/35 bg-ds-success-soft text-ds-success-text',
        warning: 'border-ds-warning/35 bg-ds-warning-soft text-ds-warning-text',
        danger: 'border-ds-danger/35 bg-ds-danger-soft text-ds-danger-text'
      }
    },
    defaultVariants: {
      tone: 'muted'
    }
  }
)

export type StatusPillTone = NonNullable<VariantProps<typeof statusPillVariants>['tone']>

export interface StatusPillProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  text: string
  tone?: StatusPillTone
  /** Optional width-reserving candidate strings. When set, uses StableLabel so the pill never resizes horizontally. */
  reserve?: readonly string[]
  /** Softly hides the pill with opacity + pointer-events-none instead of a hard visibility snap. */
  hidden?: boolean
}

/**
 * Canonical smooth status pill for card headers and inline state indicators.
 * Mounts statically, then cross-slides text and transitions tone/opacity smoothly
 * while keeping accessible names clean and respecting reduced-motion & keyboard policies.
 */
export function StatusPill({
  className,
  hidden = false,
  reserve,
  text,
  tone = 'muted',
  ...props
}: StatusPillProps) {
  return (
    <span
      className={cx(
        statusPillVariants({ tone }),
        hidden ? 'opacity-0 pointer-events-none' : 'opacity-100',
        className
      )}
      aria-hidden={hidden || undefined}
      {...props}
    >
      {reserve && reserve.length > 0 ? (
        <StableLabel text={text} reserve={reserve} />
      ) : (
        <TextSwap animate text={text} className="t-text-swap--center" />
      )}
    </span>
  )
}
