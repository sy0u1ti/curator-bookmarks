import { Popover as BasePopover } from '@base-ui/react/popover'
import { useCallback, useState, type ComponentPropsWithoutRef, type ReactElement, type ReactNode } from 'react'
import { MotionPanel } from '../motion/MotionPanel'
import { Tooltip } from './Tooltip'
import { cx } from './utils'

type BasePopoverRootProps = ComponentPropsWithoutRef<typeof BasePopover.Root>
type BasePopoverPortalProps = ComponentPropsWithoutRef<typeof BasePopover.Portal>
type BasePopoverPositionerProps = ComponentPropsWithoutRef<typeof BasePopover.Positioner>
type BasePopoverPopupProps = ComponentPropsWithoutRef<typeof BasePopover.Popup>

export interface PopoverProps {
  align?: 'start' | 'center' | 'end'
  className?: string
  id?: string
  modal?: BasePopoverRootProps['modal']
  onOpenChange?: (open: boolean) => void
  open?: boolean
  popupClassName?: string
  portal?: boolean
  keepMounted?: BasePopoverPortalProps['keepMounted']
  positionMethod?: BasePopoverPositionerProps['positionMethod']
  side?: 'top' | 'right' | 'bottom' | 'left'
  sideOffset?: number
  sticky?: BasePopoverPositionerProps['sticky']
  showArrow?: boolean
  collisionAvoidance?: BasePopoverPositionerProps['collisionAvoidance']
  collisionPadding?: BasePopoverPositionerProps['collisionPadding']
  trigger: ReactElement
  triggerId?: string
  triggerNativeButton?: boolean
  triggerTooltip?: ReactNode
  triggerTooltipSide?: 'top' | 'right' | 'bottom' | 'left'
  title?: ReactNode
  children: ReactNode
}

export function Popover({
  align = 'center',
  className,
  id,
  modal = false,
  onOpenChange,
  open,
  popupClassName,
  portal = true,
  keepMounted = true,
  positionMethod,
  side = 'bottom',
  sideOffset = 8,
  sticky,
  showArrow = true,
  collisionAvoidance,
  collisionPadding = 16,
  trigger,
  triggerId,
  triggerNativeButton,
  triggerTooltip,
  triggerTooltipSide = 'top',
  title,
  children
}: PopoverProps) {
  const popup = (
    <BasePopover.Positioner
      className="z-[10040]"
      align={align}
      collisionAvoidance={collisionAvoidance}
      collisionPadding={collisionPadding}
      positionMethod={positionMethod}
      side={side}
      sideOffset={sideOffset}
      sticky={sticky}
    >
      <BasePopover.Popup
        id={id}
        render={
          <MotionPanel
            variant="popover"
            className={cx(
              'z-50 grid max-h-[min(var(--available-height,calc(100dvh-32px)),calc(100dvh-32px))] max-w-80 gap-2 overflow-y-auto overscroll-contain rounded-ds-card border border-ds-border bg-ds-surface-2 ds-inset-card text-sm text-ds-text-primary [filter:var(--ds-filter-popover)] outline-none',
              popupClassName,
              className
            )}
          />
        }
      >
        {showArrow ? <BasePopover.Arrow className="fill-ds-surface-2 text-ds-surface-2" /> : null}
        {title ? <BasePopover.Title className="font-semibold">{title}</BasePopover.Title> : null}
        {children}
      </BasePopover.Popup>
    </BasePopover.Positioner>
  )

  const triggerElement = (
    <BasePopover.Trigger id={triggerId} render={trigger} nativeButton={triggerNativeButton} />
  )

  return (
    <BasePopover.Root open={open} onOpenChange={onOpenChange} triggerId={triggerId} modal={modal}>
      {triggerTooltip ? (
        <Tooltip content={triggerTooltip} side={triggerTooltipSide} disabled={Boolean(open)}>
          {triggerElement}
        </Tooltip>
      ) : (
        triggerElement
      )}
      <PopoverPortal container={portal ? undefined : null} keepMounted={keepMounted}>
        {popup}
      </PopoverPortal>
    </BasePopover.Root>
  )
}

export interface PopoverRootProps {
  open: boolean
  onOpenChange?: (open: boolean, event?: Event) => void
  triggerId?: string | null
  modal?: BasePopoverRootProps['modal']
  children: ReactNode
}

export interface PopoverPortalProps extends BasePopoverPortalProps {}

export function PopoverPortal({
  container,
  children,
  ...props
}: PopoverPortalProps) {
  const [inlinePortalContainer, setInlinePortalContainer] = useState<HTMLDivElement | null>(null)
  const handleInlinePortalRef = useCallback((node: HTMLDivElement | null) => {
    setInlinePortalContainer(node)
  }, [])

  if (container === null) {
    return (
      <>
        {inlinePortalContainer ? (
          <BasePopover.Portal {...props} container={inlinePortalContainer}>
            {children}
          </BasePopover.Portal>
        ) : null}
        <div ref={handleInlinePortalRef} />
      </>
    )
  }

  return (
    <BasePopover.Portal {...props} container={container}>
      {children}
    </BasePopover.Portal>
  )
}

export interface PopoverPositionerProps extends BasePopoverPositionerProps {}

export interface PopoverPopupProps extends BasePopoverPopupProps {
  unanimated?: boolean
}

