import type { ComponentPropsWithoutRef } from 'react'
import type { IconComponent, IconProps as ReiconSvgProps, IconWeight } from 'reicon-react'
import { cx } from '../base/utils'

export type { IconComponent as ReiconComponent, IconWeight as ReiconWeight }

export type ReiconProps = Omit<ReiconSvgProps, 'size' | 'strokeWidth' | 'weight'> & {
  icon: IconComponent
  size?: number
  strokeWidth?: number
  weight?: IconWeight
  framed?: boolean
  frameClassName?: string
  frameProps?: Omit<ComponentPropsWithoutRef<'span'>, 'className' | 'children'>
}

export function Reicon({
  icon: IconComponent,
  size = 18,
  strokeWidth = 1.5,
  weight = 'Outline',
  framed = true,
  frameClassName,
  frameProps,
  ...props
}: ReiconProps) {
  const svg = (
    <IconComponent
      size={size}
      strokeWidth={strokeWidth}
      weight={weight}
      {...props}
    />
  )

  if (!framed) {
    return svg
  }

  return (
    <span
      {...frameProps}
      className={cx('inline-flex size-6 shrink-0 items-center justify-center', frameClassName)}
    >
      {svg}
    </span>
  )
}
