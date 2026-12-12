import type { Ref, TextareaHTMLAttributes } from 'react'
import { cx } from './utils'

export type TextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & {
  ref?: Ref<HTMLTextAreaElement>
}

export function Textarea({ className, ref, ...props }: TextareaProps) {
  return (
    <textarea
      ref={ref}
      className={cx(
        'base-textarea min-h-24 w-full resize-y rounded-ds-sm border border-ds-border bg-ds-app px-3 py-2 text-sm text-ds-text-primary shadow-[var(--ds-shadow-trough)] outline-none placeholder:text-ds-text-muted transition-[border-color,background-color,box-shadow] duration-ds-fast ease-ds-standard hover:border-ds-border-hover focus:border-ds-focus focus:bg-[var(--ds-input-focus-bg)] disabled:opacity-50',
        className
      )}
      {...props}
    />
  )
}
