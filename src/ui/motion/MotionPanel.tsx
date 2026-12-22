import { useScrollAreaRef } from '../base/scroll-area'
import type { ComponentPropsWithRef } from 'react'
import { cx } from '../base/utils'
import { SurfaceMaterial } from '../base/SurfaceMaterial'

export type MotionPanelVariant = 'dialog' | 'drawer' | 'list' | 'menu' | 'popover'

export type MotionPanelProps = ComponentPropsWithRef<'div'> & {
  variant?: MotionPanelVariant
  material?: boolean
}

/**
 * Base UI owns the mount lifecycle for shared surfaces. Its starting/ending
 * attributes are intentionally styled in CSS so every open, close, and
 * interrupted reversal starts from the element's current presentation state.
 */
export function MotionPanel({ className, variant = 'dialog', material = true, ref, ...props }: MotionPanelProps) {
  const scrollRef = useScrollAreaRef(ref)
  const Panel = material ? SurfaceMaterial : 'div'
  return (
    <Panel
      ref={variant === 'menu' || variant === 'popover' ? scrollRef : ref}
      className={cx('curator-overlay-panel', `curator-overlay-panel--${variant}`, className)}
      {...props}
    />
  )
}
