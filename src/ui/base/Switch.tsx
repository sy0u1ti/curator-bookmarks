import { Switch as BaseSwitch } from '@base-ui/react/switch'
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref
} from 'react'
import { cx } from './utils'
import { assignRef, findPropertyDescriptor, restorePropertyDescriptor } from './input-sync'
import { InputStateCommit } from './InputStateCommit'

type BaseSwitchRootProps = ComponentPropsWithoutRef<typeof BaseSwitch.Root>
type InputStyle = ComponentPropsWithoutRef<'input'>['style']

const VISUALLY_HIDDEN_INPUT_STYLE: InputStyle = {
  border: 0,
  clipPath: 'inset(50%)',
  height: 1,
  left: 0,
  margin: -1,
  overflow: 'hidden',
  padding: 0,
  position: 'fixed',
  top: 0,
  whiteSpace: 'nowrap',
  width: 1
}

const SWITCH_ROOT_CLASS =
  't-toggle relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border border-ds-border bg-[var(--ds-switch-track-off)] p-[2px] shadow-[var(--ds-switch-track-shadow)] outline-none transition-[background-color,border-color,box-shadow,opacity] duration-ds-standard ease-ds-standard hover:border-ds-border-hover data-[checked]:border-ds-border-hover data-[checked]:bg-[var(--ds-switch-track-on)] data-[checked]:shadow-[var(--ds-switch-track-on-shadow)] focus-visible:border-ds-focus focus-visible:shadow-ds-focus disabled:opacity-40 motion-reduce:duration-[80ms]'

const SWITCH_THUMB_CLASS =
  't-toggle-thumb pointer-events-none block size-[18px] rounded-full bg-[var(--ds-switch-thumb-off)] shadow-[var(--ds-switch-thumb-shadow)] data-[checked]:translate-x-[var(--toggle-travel)] data-[checked]:bg-[var(--ds-switch-thumb-on)] data-[checked]:shadow-[var(--ds-switch-thumb-on-shadow)] motion-reduce:transition-none'

export type SwitchControlProps = Omit<BaseSwitchRootProps, 'className' | 'children' | 'inputRef'> & {
  className?: string
  inputRef?: Ref<HTMLInputElement>
  rootRef?: Ref<HTMLElement>
  syncInputState?: boolean
  thumbClassName?: string
  unstyled?: boolean
}

export type SwitchProps = SwitchControlProps & {
  children?: ReactNode
  label?: ReactNode
}

export function SwitchControl({
  className,
  checked: checkedProp,
  defaultChecked,
  disabled: disabledProp,
  inputRef,
  onCheckedChange,
  rootRef,
  syncInputState = false,
  thumbClassName,
  unstyled = false,
  ...props
}: SwitchControlProps) {
  const [checkedState, setCheckedState] = useState(() => Boolean(checkedProp ?? defaultChecked))
  const [disabledState, setDisabledState] = useState(() => Boolean(disabledProp))
  const inputElementRef = useRef<HTMLInputElement | null>(null)
  const checkedRef = useRef(Boolean(checkedProp ?? defaultChecked))
  const disabledRef = useRef(Boolean(disabledProp))
  const checkedControlledRef = useRef(checkedProp !== undefined)
  const disabledControlledRef = useRef(disabledProp !== undefined)

  const checked = checkedProp ?? checkedState
  const disabled = disabledProp ?? disabledState

  const commitInputState = () => {
    checkedRef.current = Boolean(checked)
    disabledRef.current = Boolean(disabled)
    checkedControlledRef.current = checkedProp !== undefined
    disabledControlledRef.current = disabledProp !== undefined
  }

  const handleInputRef = useCallback((node: HTMLInputElement | null) => {
    inputElementRef.current = node
    assignRef(inputRef, node)
  }, [inputRef])

  const handleCheckedChange: BaseSwitchRootProps['onCheckedChange'] = (nextChecked, eventDetails) => {
    if (checkedProp === undefined) {
      setCheckedState(nextChecked)
    }
    onCheckedChange?.(nextChecked, eventDetails)
  }

  useLayoutEffect(() => {
    if (!syncInputState) {
      return undefined
    }

    const input = inputElementRef.current
    if (!input) {
      return undefined
    }

    const checkedDescriptor = findPropertyDescriptor(input, 'checked')
    const disabledDescriptor = findPropertyDescriptor(input, 'disabled')
    const ownCheckedDescriptor = Object.getOwnPropertyDescriptor(input, 'checked')
    const ownDisabledDescriptor = Object.getOwnPropertyDescriptor(input, 'disabled')

    if (!checkedDescriptor?.get || !checkedDescriptor.set || !disabledDescriptor?.get || !disabledDescriptor.set) {
      return undefined
    }

    Object.defineProperty(input, 'checked', {
      configurable: true,
      get() {
        return checkedDescriptor.get?.call(this)
      },
      set(value) {
        checkedDescriptor.set?.call(this, value)
        const nextChecked = Boolean(value)
        if (!checkedControlledRef.current && checkedRef.current !== nextChecked) {
          checkedRef.current = nextChecked
          setCheckedState(nextChecked)
        }
      }
    })

    Object.defineProperty(input, 'disabled', {
      configurable: true,
      get() {
        return disabledDescriptor.get?.call(this)
      },
      set(value) {
        disabledDescriptor.set?.call(this, value)
        const nextDisabled = Boolean(value)
        if (!disabledControlledRef.current && disabledRef.current !== nextDisabled) {
          disabledRef.current = nextDisabled
          setDisabledState(nextDisabled)
        }
      }
    })

    return () => {
      restorePropertyDescriptor(input, 'checked', ownCheckedDescriptor)
      restorePropertyDescriptor(input, 'disabled', ownDisabledDescriptor)
    }
  }, [syncInputState])

  useLayoutEffect(() => {
    if (!syncInputState) {
      return
    }

    const input = inputElementRef.current
    if (!input) {
      return
    }

    if (input.checked !== Boolean(checked)) {
      input.checked = Boolean(checked)
    }
    if (input.defaultChecked !== Boolean(checked)) {
      input.defaultChecked = Boolean(checked)
    }
    if (input.disabled !== Boolean(disabled)) {
      input.disabled = Boolean(disabled)
    }
  }, [checked, disabled, syncInputState])

  if (syncInputState) {
    const {
      id,
      onClick,
      onKeyDown,
      tabIndex,
      ...rootProps
    } = props as ComponentPropsWithoutRef<'span'> & { id?: string }
    const toggleChecked = (event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => {
      if (disabledRef.current) {
        return
      }

      const nextChecked = !checkedRef.current
      if (!checkedControlledRef.current) {
        setCheckedState(nextChecked)
      }
      onCheckedChange?.(nextChecked, {
        allowPropagation: () => {},
        cancel: () => {},
        event: event.nativeEvent,
        isCanceled: false,
        isPropagationAllowed: true,
        reason: 'none',
        trigger: event.currentTarget
      } as unknown as Parameters<NonNullable<BaseSwitchRootProps['onCheckedChange']>>[1])
    }

    return <>
      <InputStateCommit onCommit={commitInputState} />
      <span
        {...rootProps}
        aria-checked={Boolean(checked)}
        aria-disabled={disabled ? true : undefined}
        className={unstyled ? className : cx(
          SWITCH_ROOT_CLASS,
          className
        )}
        data-checked={checked ? '' : undefined}
        data-disabled={disabled ? '' : undefined}
        data-unchecked={checked ? undefined : ''}
        onClick={(event) => {
          onClick?.(event)
          if (event.defaultPrevented) {
            return
          }
          toggleChecked(event)
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event)
          if (event.defaultPrevented || (event.key !== ' ' && event.key !== 'Enter')) {
            return
          }
          event.preventDefault()
          toggleChecked(event)
        }}
        ref={rootRef}
        role="switch"
        tabIndex={disabled ? -1 : tabIndex ?? 0}
      >
        <span
          className={unstyled ? thumbClassName : cx(
            SWITCH_THUMB_CLASS,
            thumbClassName
          )}
          data-checked={checked ? '' : undefined}
          data-disabled={disabled ? '' : undefined}
          data-unchecked={checked ? undefined : ''}
        />
        <input
          id={id}
          aria-hidden="true"
          checked={Boolean(checked)}
          disabled={Boolean(disabled)}
          onChange={() => {}}
          ref={handleInputRef}
          tabIndex={-1}
          type="checkbox"
          style={VISUALLY_HIDDEN_INPUT_STYLE}
        />
      </span>
    </>
  }

  return <>
    <InputStateCommit onCommit={commitInputState} />
    <BaseSwitch.Root
      checked={checked}
      className={unstyled ? className : cx(
        SWITCH_ROOT_CLASS,
        className
      )}
      disabled={disabled}
      inputRef={handleInputRef}
      onCheckedChange={handleCheckedChange}
      ref={rootRef}
      {...props}
    >
      <BaseSwitch.Thumb
        className={unstyled ? thumbClassName : cx(
          SWITCH_THUMB_CLASS,
          thumbClassName
        )}
      />
    </BaseSwitch.Root>
  </>
}

