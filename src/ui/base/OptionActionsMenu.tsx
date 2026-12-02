import { Menu } from '@base-ui/react/menu'
import { Fragment, useRef } from 'react'
import { Button } from './Button'
import { Icon } from '../icons/Icon'
import type { IconName } from '../icons/icon-map'
import { MotionPanel } from '../motion/MotionPanel'
import { MenuHighlightTracker } from '../motion/MenuHighlightTracker'

export interface OptionMenuAction {
  id: string
  label: string
  description?: string
  icon?: IconName
  disabled?: boolean
  danger?: boolean
  separatorBefore?: boolean
  onSelect: () => void
}

export function OptionActionsMenu({
  actions,
  label,
  triggerLabel = '更多操作',
  disabled = false,
  iconOnly = false,
  icon = 'MoreHorizontal',
  iconSize = 16,
  popupWidthClass = 'w-[min(320px,calc(100vw_-_24px))]',
  triggerClassName,
  triggerId,
  triggerTitle,
  triggerVariant,
  side = 'bottom'
}: {
  actions: OptionMenuAction[]
  label: string
  triggerLabel?: string
  disabled?: boolean
  iconOnly?: boolean
  icon?: IconName
  iconSize?: number
  popupWidthClass?: string
  triggerClassName?: string
  triggerId?: string
  triggerTitle?: string
  triggerVariant?: 'secondary' | 'ghost'
  /** A trigger at the bottom of a fixed-height surface opens upward. */
  side?: 'top' | 'bottom'
}) {
  const popupRef = useRef<HTMLDivElement | null>(null)
  if (!actions.length) return null
  const resolvedVariant = triggerVariant ?? (iconOnly ? 'ghost' : 'secondary')
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger
        id={triggerId}
        title={triggerTitle}
        aria-label={label}
        disabled={disabled || actions.every(action => action.disabled)}
        render={triggerClassName
          ? <Button className={triggerClassName} unstyled />
          : <Button size={iconOnly ? 'icon-sm' : 'sm'} variant={resolvedVariant} />}
      >
        {iconOnly ? <Icon name={icon} size={iconSize} aria-hidden="true" /> : triggerLabel}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side={side} align="end" sideOffset={8} collisionPadding={16} collisionAvoidance={{ side: 'flip', align: 'shift' }} className="z-[10000]">
          <Menu.Popup
            ref={popupRef}
            aria-label={label}
            render={<MotionPanel variant="menu" />}
            className={`curator-menu-has-highlight relative max-h-[min(var(--available-height,calc(100dvh-32px)),calc(100dvh-32px))] ${popupWidthClass} overflow-y-auto overscroll-contain rounded-ds-menu border border-ds-border bg-ds-surface-2 ds-inset-menu shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] [filter:var(--ds-filter-popover)] outline-none`}
          >
            <MenuHighlightTracker containerRef={popupRef} selector="[data-highlighted]" />
            {actions.map(action => (
              <Fragment key={action.id}>
                {action.separatorBefore ? <Menu.Separator className="my-1 h-px bg-ds-border-subtle" /> : null}
                <Menu.Item
                  disabled={action.disabled}
                  nativeButton
                  render={<button type="button" data-danger={action.danger ? 'true' : undefined} />}
                  aria-label={action.description ? action.label + '：' + action.description : action.label}
                  onClick={action.onSelect}
                  className={`curator-menu-item relative z-[1] flex min-h-10 w-full cursor-pointer items-start gap-2.5 rounded-ds-sm px-3 py-2.5 text-left text-[13px] outline-none data-[disabled]:cursor-default data-[disabled]:opacity-45 ${
                    action.danger ? 'text-ds-danger-text'
                      : 'text-ds-text-primary'}`}
                >
                  {action.icon ? <Icon name={action.icon} size={15} aria-hidden="true" className="mt-0.5 shrink-0" /> : null}
                  <span className="grid min-w-0 gap-1">
                    <span className="font-medium leading-5">{action.label}</span>
                    {action.description ? <span className="text-xs leading-[1.5] text-ds-text-secondary [overflow-wrap:anywhere]">{action.description}</span> : null}
                  </span>
                </Menu.Item>
              </Fragment>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}
