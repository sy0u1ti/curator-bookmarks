import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react'
import { Tooltip } from '../../ui/base/Tooltip'
import { cx } from '../../ui/base/utils'

export interface NewtabWidgetHeaderButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  ref?: Ref<HTMLButtonElement>
  active?: boolean
  children: ReactNode
}

export function NewtabWidgetHeaderButton({
  ref,
  active = false,
  type = 'button',
  className,
  title,
  children,
  ...rest
}: NewtabWidgetHeaderButtonProps) {
  const button = (
    <button
      ref={ref}
      type={type}
      className={cx(
        'inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-ds-sm border text-ds-text-secondary outline-none transition-colors duration-ds-fast ease-ds-standard disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus',
        active
          ? 'border-ds-accent-line bg-ds-accent-soft text-ds-accent-text'
          : 'border-transparent bg-transparent hover:border-ds-border hover:bg-ds-hover hover:text-ds-text-primary',
        className
      )}
      {...rest}
    >
      {children}
    </button>
  )

  return title ? <Tooltip content={title}>{button}</Tooltip> : button
}
