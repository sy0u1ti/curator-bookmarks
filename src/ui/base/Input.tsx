import { Input as BaseInput } from '@base-ui/react/input'
import type { ComponentPropsWithRef } from 'react'
import { cx } from './utils'

export type InputProps = Omit<ComponentPropsWithRef<typeof BaseInput>, 'className' | 'size'> & {
  className?: string
  size?: 'sm' | 'md' | 'lg'
  unstyled?: boolean
}

const sizeClass = {
  sm: 'h-8 px-2.5 text-sm',
  md: 'h-9 px-3 text-sm',
  lg: 'h-10 px-3.5 text-sm'
} as const

export function Input({ className, ref, size = 'md', unstyled = false, ...props }: InputProps) {
  if (unstyled) {
    return <BaseInput ref={ref} className={cx('base-input', className)} {...props} />
  }

  return (
    <BaseInput
      ref={ref}
      className={cx(
        'base-input w-full rounded-ds-sm border border-ds-border bg-ds-app text-ds-text-primary shadow-[var(--ds-shadow-trough)] outline-none placeholder:text-ds-text-muted transition-[border-color,background-color,box-shadow] duration-ds-fast ease-ds-standard hover:border-ds-border-hover focus:border-ds-focus focus:bg-[var(--ds-input-focus-bg)] disabled:opacity-50',
        sizeClass[size],
        className
      )}
      {...props}
    />
  )
}
