import { Toggle as BaseToggle } from '@base-ui/react/toggle'
import { ToggleGroup as BaseToggleGroup } from '@base-ui/react/toggle-group'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef, type CSSProperties, type ReactNode } from 'react'
import { prefersReducedMotion } from '../../shared/motion'
import { CONTINUITY_EASE_SETTLE, isKeyboardMotionInput } from '../motion/continuity'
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
  const prevIndexRef = useRef<number>(-1)
  const elasticAnimRef = useRef<Animation | null>(null)
  const controlledSelection = useMemo(() => value ? [value] : undefined, [value])
  const defaultSelection = useMemo(() => defaultValue ? [defaultValue] : undefined, [defaultValue])
  const selectedIndex = items.findIndex((item) => item.value === (value ?? uncontrolledValue))

  useLayoutEffect(() => {
    const previousIndex = prevIndexRef.current
    prevIndexRef.current = selectedIndex
    if (
      !slidingIndicator ||
      previousIndex < 0 ||
      selectedIndex < 0 ||
      previousIndex === selectedIndex ||
      prefersReducedMotion() ||
      isKeyboardMotionInput()
    ) {
      return
    }
    const group = groupRef.current
    if (!group || typeof group.animate !== 'function') return
    elasticAnimRef.current?.cancel()
    const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 640
    const stretchX = Math.min(1.24, 1.1 + Math.abs(selectedIndex - previousIndex) * 0.04)
    try {
      elasticAnimRef.current = group.animate(
        [
          { offset: 0, scale: '1 1' },
          { offset: 0.38, scale: `${stretchX.toFixed(2)} 0.85` },
          { offset: 1, scale: '1 1' }
        ],
        {
          pseudoElement: '::before',
          duration: isNarrow ? 420 : 280,
          easing: CONTINUITY_EASE_SETTLE
        }
      )
    } catch {
      elasticAnimRef.current = null
    }
  }, [selectedIndex, slidingIndicator])

  useEffect(() => () => {
    elasticAnimRef.current?.cancel()
    elasticAnimRef.current = null
  }, [])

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
      className={cx(slidingIndicator && 't-segmented', unstyled ? className : cx(
        'base-toggle-group inline-flex items-center gap-1 rounded-ds-menu border border-ds-border-subtle bg-ds-app/85 ds-inset-menu shadow-[inset_0_1px_2px_rgba(0,0,0,0.34)]',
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
        'base-toggle-group-item touch-manipulation select-none rounded-ds-sm px-3 py-1.5 text-sm font-medium text-ds-text-secondary outline-none transition-[background-color,color,box-shadow,transform] duration-ds-fast ease-ds-standard hover:text-ds-text-primary data-[pressed]:bg-ds-surface-3 data-[pressed]:text-ds-text-primary data-[pressed]:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_1px_2px_rgba(0,0,0,0.38)] focus-visible:shadow-ds-focus active:scale-[var(--ds-press-scale)] disabled:opacity-45 motion-reduce:transition-none motion-reduce:active:scale-100',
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
