import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip'
import type { ComponentPropsWithoutRef, ReactElement, ReactNode } from 'react'
import { cx } from './utils'

export const TOOLTIP_OPEN_DELAY_MS = 500
export const TOOLTIP_WARM_WINDOW_MS = 400

export function TooltipProvider({
  children,
  delay = TOOLTIP_OPEN_DELAY_MS,
  closeDelay = 0,
  timeout = TOOLTIP_WARM_WINDOW_MS
}: {
  children: ReactNode
  delay?: number
  closeDelay?: number
  timeout?: number
}) {
  return (
    <BaseTooltip.Provider delay={delay} closeDelay={closeDelay} timeout={timeout}>
      {children}
    </BaseTooltip.Provider>
  )
}

export interface TooltipProps {
  align?: 'start' | 'center' | 'end'
  children: ReactElement
  className?: string
  collisionPadding?: number
  content?: ReactNode
  disabled?: boolean
  portalContainer?: ComponentPropsWithoutRef<typeof BaseTooltip.Portal>['container']
  side?: 'top' | 'right' | 'bottom' | 'left'
  sideOffset?: number
}

export function Tooltip({
  align = 'center',
  children,
  className,
  collisionPadding = 16,
  content,
  disabled = false,
  portalContainer,
  side = 'top',
  sideOffset = 8
}: TooltipProps) {
  if (disabled || content === null || content === undefined || content === '') {
    return children
  }

  return (
    <BaseTooltip.Root disableHoverablePopup>
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal container={portalContainer}>
        <BaseTooltip.Positioner
          side={side}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={collisionPadding}
          className="z-[10150] pointer-events-none"
        >
          <BaseTooltip.Popup
            className={cx(
              't-tooltip pointer-events-none max-w-[260px] select-none rounded-ds-sm border border-ds-border bg-ds-surface-2 px-2 py-1 text-xs font-medium leading-4 text-ds-text-primary [filter:var(--ds-filter-popover)]',
              className
            )}
          >
            {content}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  )
}
