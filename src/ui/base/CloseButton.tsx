import type { ComponentPropsWithRef } from 'react'
import { Icon } from '../icons/Icon'
import { Button } from './Button'
import { Tooltip } from './Tooltip'

export type CloseButtonProps = Omit<ComponentPropsWithRef<typeof Button>, 'children'> & {
  label: string
  iconSize?: number
}

export function CloseButton({ label, iconSize = 18, size = 'icon', ref, title, ...props }: CloseButtonProps) {
  return (
    <Tooltip content={title || label}>
      <Button ref={ref} size={size} aria-label={label} {...props}>
        <Icon name="X" size={iconSize} aria-hidden="true" />
      </Button>
    </Tooltip>
  )
}
