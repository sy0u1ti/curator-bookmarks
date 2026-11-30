import type { ComponentPropsWithRef } from 'react'
import { Icon } from '../icons/Icon'
import { Button } from './Button'
import { cx } from './utils'

export type CloseButtonProps = Omit<ComponentPropsWithRef<typeof Button>, 'children'> & {
  label: string
  iconSize?: number
}

export function CloseButton({ className, label, iconSize = 18, size = 'icon', ref, title, ...props }: CloseButtonProps) {
  return (
    <Button ref={ref} className={cx('curator-close-button', className)} size={size} aria-label={label} title={title || label} {...props}>
      <Icon name="X" size={iconSize} aria-hidden="true" />
    </Button>
  )
}
