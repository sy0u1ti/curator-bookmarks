import { Toggle as BaseToggle } from '@base-ui/react/toggle'
import { ToggleGroup as BaseToggleGroup } from '@base-ui/react/toggle-group'
import { useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type CSSProperties, type ReactNode } from 'react'
import { usePillMotion } from '../motion/pill-motion'
import { cx } from './utils'

type BaseToggleGroupProps = ComponentPropsWithoutRef<typeof BaseToggleGroup<string>>
type BaseToggleProps = ComponentPropsWithoutRef<typeof BaseToggle<string>>

export interface ToggleGroupItem {
  attributes?: Record<string, string | number | boolean | undefined>
  disabled?: boolean
  label: ReactNode
  value: string
}

export interface ToggleGroupProps extends Omit<BaseToggleGroupProps, 'children' | 'className' | 'defaultValue' | 'multiple' | 'value'> {
  className?: string
  defaultValue?: string
  itemClassName?: string
  items: ToggleGroupItem[]
  slidingIndicator?: boolean
  unstyled?: boolean
  value?: string
}

export function ToggleGroup({
  className,
  defaultValue,
  itemClassName,
  items,
  onValueChange,
  slidingIndicator = false,
  style,
  unstyled = false,
  value,
  ...props
}: ToggleGroupProps) {
  const [uncontrolledValue, setUncontrolledValue] = useState(defaultValue)
  const groupRef = useRef<HTMLDivElement | null>(null)
  const move = usePillMotion()
  const controlledSelection = useMemo(() => value ? [value] : undefined, [value])
  const defaultSelection = useMemo(() => defaultValue ? [defaultValue] : undefined, [defaultValue])
  const selectedIndex = items.findIndex((item) => item.value === (value ?? uncontrolledValue))

  useLayoutEffect(() => {
    const rect = slidingIndicator && selectedIndex >= 0
      ? { left: selectedIndex, top: 0, width: 1, height: 1 }
      : null
    move(groupRef.current, value ?? uncontrolledValue, rect, true)
  }, [move, selectedIndex, slidingIndicator, uncontrolledValue, value])

  const motionStyle = {
    '--segment-count': Math.max(1, items.length),
    '--segment-index': Math.max(0, selectedIndex),
    '--segment-visible': selectedIndex < 0 ? 0 : 1
  } as CSSProperties
  const indicatorStyle: BaseToggleGroupProps['style'] = !slidingIndicator ? style
    : typeof style === 'function' ? (state) => ({ ...motionStyle, ...style(state) })
    : { ...motionStyle, ...style }

  return (
    <BaseToggleGroup
      ref={groupRef}
      className={cx(slidingIndicator && 't-segmented auto-rows-[minmax(0,1fr)]', unstyled ? className : cx(
        'base-toggle-group inline-flex items-stretch gap-1 rounded-ds-menu border border-ds-border-subtle bg-ds-app/85 ds-inset-menu shadow-[var(--ds-shadow-trough)]',
        className
      ))}
      defaultValue={defaultSelection}
      multiple={false}
      onValueChange={(nextValue, eventDetails) => {
        if (value === undefined) setUncontrolledValue(nextValue[0])
        onValueChange?.(nextValue, eventDetails)
      }}
      style={indicatorStyle}
      value={controlledSelection}
      {...props}
    >
      {items.map((item) => (
        <ToggleGroupButton
          attributes={item.attributes}
          disabled={item.disabled}
          itemClassName={itemClassName}
          key={item.value}
          unstyled={unstyled}
          value={item.value}
        >
          {item.label}
        </ToggleGroupButton>
      ))}
    </BaseToggleGroup>
  )
}

interface ToggleGroupButtonProps extends Pick<BaseToggleProps, 'disabled' | 'value'> {
  attributes?: ToggleGroupItem['attributes']
  children: ReactNode
  itemClassName?: string
  unstyled?: boolean
}

function ToggleGroupButton({
  attributes,
  children,
  disabled,
  itemClassName,
  unstyled,
  value
}: ToggleGroupButtonProps) {
  return (
    <BaseToggle
      className={unstyled ? cx('base-toggle-group-item', itemClassName) : cx(
        'base-toggle-group-item inline-flex min-h-0 touch-manipulation select-none items-center justify-center rounded-ds-sm px-3 py-1.5 text-sm font-medium text-ds-text-secondary outline-none transition-[background-color,color,box-shadow,transform] duration-ds-fast ease-ds-standard hover:text-ds-text-primary data-[pressed]:bg-[var(--ds-segment-pill-bg)] data-[pressed]:text-ds-text-primary data-[pressed]:shadow-[var(--ds-shadow-segment-pill)] focus-visible:!z-[2] focus-visible:shadow-ds-focus active:scale-[var(--ds-press-scale)] disabled:opacity-45 motion-reduce:transition-none motion-reduce:active:scale-100',
        itemClassName
      )}
      disabled={disabled}
      type="button"
      value={value}
      {...normalizeDataAttributes(attributes)}
    >
      {children}
    </BaseToggle>
  )
}

function normalizeDataAttributes(attributes: ToggleGroupItem['attributes']): Record<string, string | number | boolean> {
  if (!attributes) {
    return {}
  }

  return Object.fromEntries(
    Object.entries(attributes).filter((entry): entry is [string, string | number | boolean] => entry[1] !== undefined)
  )
}
