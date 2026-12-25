import { Select as BaseSelect } from '@base-ui/react/select'
import {
  useCallback,
  useDeferredValue,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
  type Ref
} from 'react'
import { Icon } from '../icons/Icon'
import { MenuHighlightTracker } from '../motion/MenuHighlightTracker'
import { HighlightedText } from './HighlightedText'
import { cx } from './utils'
import { assignRef, findPropertyDescriptor, restorePropertyDescriptor } from './input-sync'
import { InputStateCommit } from './InputStateCommit'
import { SurfaceMaterial } from './SurfaceMaterial'

export interface SelectOption {
  value: string
  label: ReactNode
  disabled?: boolean
  searchText?: string
}

export interface SelectProps {
  id?: string
  value?: string | null
  defaultValue?: string | null
  onValueChange?: (value: string | null) => void
  options: SelectOption[]
  placeholder?: ReactNode
  label?: ReactNode
  ariaLabel?: string
  className?: string
  disabled?: boolean
  inputRef?: Ref<HTMLInputElement>
  itemClassName?: string
  listClassName?: string
  popupAttributes?: Record<`data-${string}`, string | undefined>
  popupClassName?: string
  collisionPadding?: number
  sideOffset?: number
  searchable?: boolean | 'auto'
  searchPlaceholder?: string
  portalContainer?: ComponentPropsWithoutRef<typeof BaseSelect.Portal>['container']
  positionerClassName?: string
  modal?: boolean
  syncInputState?: boolean
  triggerRef?: Ref<HTMLButtonElement>
  valueClassName?: string
  triggerClassName?: string
  unstyled?: boolean
}

export function Select({
  id,
  value,
  defaultValue,
  onValueChange,
  options,
  placeholder = 'Select',
  label,
  ariaLabel,
  className,
  disabled: disabledProp,
  inputRef,
  itemClassName,
  listClassName,
  collisionPadding = 16,
  sideOffset = 8,
  searchable = 'auto',
  searchPlaceholder = '搜索选项…',
  popupAttributes,
  popupClassName,
  portalContainer,
  positionerClassName,
  modal,
  syncInputState = false,
  triggerRef,
  valueClassName,
  triggerClassName,
  unstyled = false
}: SelectProps) {
  const generatedId = useId()
  const rootId = id ? `${id}-root` : `select-${generatedId}`
  const triggerId = id ? `${id}-control` : undefined
  const resolvedDefaultValue = defaultValue ?? null
  const [valueState, setValueState] = useState<string | null>(() => value !== undefined ? value : resolvedDefaultValue)
  const [disabledState, setDisabledState] = useState(() => Boolean(disabledProp))
  const [portalState, setPortalState] = useState<'closed' | 'open' | 'closing'>('closed')
  const [searchQuery, setSearchQuery] = useState('')
  const deferredSearchQuery = useDeferredValue(searchQuery)
  const normalizedSearchQuery = deferredSearchQuery.trim().toLowerCase()
  const inputElementRef = useRef<HTMLInputElement | null>(null)
  const popupRef = useRef<HTMLDivElement | null>(null)
  const valueRef = useRef<string | null>(value !== undefined ? value : resolvedDefaultValue)
  const disabledRef = useRef(Boolean(disabledProp))
  const valueControlledRef = useRef(value !== undefined)
  const disabledControlledRef = useRef(disabledProp !== undefined)

  const currentValue = value !== undefined ? value : valueState
  const disabled = disabledProp ?? disabledState
  const optionLabelByValue = useMemo(
    () => new Map(options.map((option) => [option.value, option.label])),
    [options]
  )
  const visibleOptions = useMemo(
    () => normalizedSearchQuery
      ? options.filter((option) => {
          const haystack = (
            option.searchText ??
            (typeof option.label === 'string' ? option.label : option.value)
          ).toLowerCase()
          return haystack.includes(normalizedSearchQuery) ||
            option.value.toLowerCase().includes(normalizedSearchQuery)
        })
      : options,
    [normalizedSearchQuery, options]
  )

  const commitInputState = () => {
    valueRef.current = currentValue
    disabledRef.current = Boolean(disabled)
    valueControlledRef.current = value !== undefined
    disabledControlledRef.current = disabledProp !== undefined
  }

  const itemClassNameResolver = useMemo(() => {
    if (!unstyled) {
      return undefined
    }
    return ({ highlighted }: { highlighted: boolean; selected: boolean; disabled: boolean }) => cx(
      'base-select-option',
      itemClassName,
      highlighted && 'is-active'
    )
  }, [itemClassName, unstyled])

  const handleInputRef = useCallback((node: HTMLInputElement | null) => {
    inputElementRef.current = node
    assignRef(inputRef, node)
  }, [inputRef])

  const handleValueChange = (nextValue: string | null) => {
    if (value === undefined) {
      setValueState(nextValue)
    }
    onValueChange?.(nextValue)
    if (syncInputState) {
      queueMicrotask(() => {
        inputElementRef.current?.dispatchEvent(new Event('change', { bubbles: true }))
      })
    }
  }

  useLayoutEffect(() => {
    if (!syncInputState) {
      return undefined
    }

    const input = inputElementRef.current
    if (!input) {
      return undefined
    }

    const valueDescriptor = findPropertyDescriptor(input, 'value')
    const disabledDescriptor = findPropertyDescriptor(input, 'disabled')
    const ownValueDescriptor = Object.getOwnPropertyDescriptor(input, 'value')
    const ownDisabledDescriptor = Object.getOwnPropertyDescriptor(input, 'disabled')

    if (!valueDescriptor?.get || !valueDescriptor.set || !disabledDescriptor?.get || !disabledDescriptor.set) {
      return undefined
    }

    Object.defineProperty(input, 'value', {
      configurable: true,
      get() {
        return valueDescriptor.get?.call(this)
      },
      set(nextValue) {
        valueDescriptor.set?.call(this, nextValue)
        const normalizedValue = String(nextValue ?? '')
        if (!valueControlledRef.current && valueRef.current !== normalizedValue) {
          valueRef.current = normalizedValue
          setValueState(normalizedValue)
        }
      }
    })

    Object.defineProperty(input, 'disabled', {
      configurable: true,
      get() {
        return disabledDescriptor.get?.call(this)
      },
      set(nextDisabled) {
        disabledDescriptor.set?.call(this, nextDisabled)
        const normalizedDisabled = Boolean(nextDisabled)
        if (!disabledControlledRef.current && disabledRef.current !== normalizedDisabled) {
          disabledRef.current = normalizedDisabled
          setDisabledState(normalizedDisabled)
        }
      }
    })

    return () => {
      restorePropertyDescriptor(input, 'value', ownValueDescriptor)
      restorePropertyDescriptor(input, 'disabled', ownDisabledDescriptor)
    }
  }, [syncInputState])

  return <>
    <InputStateCommit onCommit={commitInputState} />
    <BaseSelect.Root
      id={rootId}
      value={currentValue}
      inputRef={handleInputRef}
      disabled={disabled}
      modal={modal}
      onOpenChange={(nextOpen) => {
        setPortalState(nextOpen ? 'open' : 'closing')
        if (!nextOpen) setSearchQuery('')
      }}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) setPortalState((state) => state === 'closing' ? 'closed' : state)
      }}
      onValueChange={(nextValue) => handleValueChange(nextValue)}
    >
      <div className={cx('base-select grid gap-1.5', className)}>
        {label ? <BaseSelect.Label className="text-xs font-medium text-ds-text-muted">{label}</BaseSelect.Label> : null}
        <BaseSelect.Trigger
          disabled={disabled}
          id={triggerId}
          aria-label={ariaLabel}
          ref={triggerRef}
          className={unstyled ? cx('base-select-trigger inline-flex items-center', triggerClassName) : cx(
            'base-select-trigger inline-flex h-9 min-w-36 items-center justify-start rounded-ds-sm border border-ds-border bg-ds-surface-2 px-3 text-left text-sm text-ds-text-primary shadow-[var(--ds-shadow-control)] outline-none transition-[background-color,border-color,color,box-shadow] duration-ds-fast ease-ds-standard hover:border-ds-border-hover hover:bg-ds-surface-3 data-[popup-open]:border-ds-border-hover data-[popup-open]:bg-ds-surface-3 focus-visible:shadow-ds-focus disabled:opacity-50 motion-reduce:transition-none',
            triggerClassName
          )}
        >
          <BaseSelect.Value className={cx('base-select-value min-w-0 flex-1 truncate text-left tabular-nums', valueClassName)} placeholder={placeholder}>
            {(selectedValue: string | null) => (selectedValue !== null ? optionLabelByValue.get(selectedValue) : undefined) ?? placeholder}
          </BaseSelect.Value>
        </BaseSelect.Trigger>
      </div>
      {portalState !== 'closed' ? (
        <BaseSelect.Portal container={portalContainer}>
          {/* An exiting dialog can scale the trigger while its menu is still fading out. */}
          <BaseSelect.Positioner
            className={cx('z-[10040]', positionerClassName)}
            sideOffset={sideOffset}
            collisionPadding={collisionPadding}
            alignItemWithTrigger={false}
            disableAnchorTracking={portalState === 'closing'}
          >
            <BaseSelect.Popup
              ref={popupRef}
              data-filtering={normalizedSearchQuery ? 'true' : undefined}
              render={<SurfaceMaterial />}
              {...popupAttributes}
              className={unstyled ? cx('base-select-popup t-dropdown overflow-y-auto overscroll-contain curator-menu-has-highlight relative', popupClassName) : cx(
                'base-select-popup t-dropdown z-50 max-h-64 min-w-[var(--anchor-width)] overflow-y-auto overscroll-contain rounded-ds-menu ds-popover-surface ds-inset-menu text-ds-text-primary outline-none curator-menu-has-highlight relative',
                popupClassName
              )}
            >
              <MenuHighlightTracker containerRef={popupRef} selector="[data-highlighted]" syncKey={deferredSearchQuery} />
              {(searchable === true || (searchable === 'auto' && options.length >= 10)) ? (
                <div className="sticky top-0 z-10 mb-1 border-b border-ds-border-subtle bg-ds-surface-1 pb-1">
                  <div className="relative flex items-center">
                    <Icon name="Search" size={13} className="pointer-events-none absolute left-2.5 text-ds-text-muted" aria-hidden="true" />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(event) => setSearchQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape' && searchQuery) {
                          event.preventDefault()
                          event.stopPropagation()
                          setSearchQuery('')
                          return
                        }
                        if (event.key !== 'Escape' && event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Enter') {
                          event.stopPropagation()
                        }
                      }}
                      placeholder={searchPlaceholder}
                      aria-label={searchPlaceholder}
                      className="h-8 w-full rounded-ds-sm border border-ds-border-subtle bg-ds-app pl-7 pr-7 text-xs text-ds-text-primary outline-none placeholder:text-ds-text-muted focus:border-ds-border-hover"
                    />
                    {searchQuery ? (
                      <button
                        type="button"
                        aria-label="清空搜索"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => setSearchQuery('')}
                        className="absolute right-1.5 inline-flex size-5 items-center justify-center rounded-ds-xs text-ds-text-muted transition-colors duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary"
                      >
                        <Icon name="X" size={12} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                </div>
              ) : null}
              <BaseSelect.List className={cx('base-select-list', listClassName ?? (unstyled ? undefined : 'contents'))}>
                {!visibleOptions.length ? (
                  <div role="status" className="px-3 py-2 text-xs text-ds-text-muted">
                    未找到匹配「{deferredSearchQuery.trim()}」的选项
                  </div>
                ) : visibleOptions.map((option) => (
                  <BaseSelect.Item
                    key={option.value}
                    value={option.value}
                    disabled={option.disabled}
                    className={itemClassNameResolver ?? cx(
                      'base-select-option relative z-[1] flex min-h-8 cursor-default items-center justify-between gap-3 rounded-ds-sm px-2.5 py-1.5 text-sm outline-none transition-colors duration-ds-fast ease-ds-standard data-[disabled]:opacity-45 motion-reduce:transition-none',
                      itemClassName
                    )}
                  >
                    <BaseSelect.ItemText>
                      {normalizedSearchQuery && typeof option.label === 'string'
                        ? <HighlightedText text={option.label} terms={[normalizedSearchQuery]} />
                        : option.label}
                    </BaseSelect.ItemText>
                    <BaseSelect.ItemIndicator className="base-select-indicator inline-flex shrink-0">
                      <Icon name="Check" size={14} aria-hidden="true" />
                    </BaseSelect.ItemIndicator>
                  </BaseSelect.Item>
                ))}
              </BaseSelect.List>
            </BaseSelect.Popup>
          </BaseSelect.Positioner>
        </BaseSelect.Portal>
      ) : null}
    </BaseSelect.Root>
  </>
}

