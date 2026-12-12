import { Button as BaseButton } from '@base-ui/react/button'
import { cva, type VariantProps } from 'class-variance-authority'
import { useCallback, type ComponentPropsWithRef, type MouseEvent } from 'react'
import { cx } from './utils'

const buttonVariants = cva(
  'curator-button inline-flex touch-manipulation select-none items-center justify-center gap-2 rounded-ds-sm border font-medium leading-none outline-none transition-[background-color,border-color,color,box-shadow,transform,scale,opacity] duration-ds-fast ease-ds-standard focus-visible:border-ds-focus focus-visible:shadow-ds-focus active:scale-[var(--ds-press-scale)] disabled:pointer-events-none disabled:opacity-50 data-disabled:pointer-events-none data-disabled:opacity-50 motion-reduce:transition-none motion-reduce:active:scale-100',
  {
    variants: {
      variant: {
        primary: 'border-ds-accent bg-ds-accent text-ds-accent-contrast hover:border-ds-accent-hover hover:bg-ds-accent-hover',
        secondary: 'border-transparent bg-ds-surface-3 text-ds-text-primary hover:bg-[var(--ds-secondary-hover)]',
        ghost: 'border-transparent bg-transparent text-ds-text-secondary hover:bg-ds-hover hover:text-ds-text-primary',
        danger: 'border-ds-danger/35 bg-transparent text-ds-danger-text hover:border-ds-danger hover:bg-ds-danger-soft'
      },
      size: {
        'icon-xs': 'curator-icon-button [--control-icon-size:var(--ds-control-icon-xs)]',
        'icon-sm': 'curator-icon-button [--control-icon-size:var(--ds-control-icon-sm)]',
        icon: 'curator-icon-button [--control-icon-size:var(--ds-control-icon)]',
        'icon-lg': 'curator-icon-button [--control-icon-size:var(--ds-control-icon-lg)]',
        sm: 'h-8 px-2.5 text-xs',
        md: 'h-9 px-3 text-sm',
        lg: 'h-10 px-3.5 text-sm'
      }
    },
    defaultVariants: {
      variant: 'secondary',
      size: 'md'
    }
  }
)

type ButtonVariantProps = VariantProps<typeof buttonVariants>

export type ButtonProps = Omit<ComponentPropsWithRef<typeof BaseButton>, 'className'> & {
  className?: string
  unstyled?: boolean
} & ButtonVariantProps

export function Button({
  className,
  variant = 'secondary',
  size = 'md',
  unstyled = false,
  nativeButton,
  onClick,
  ref,
  render,
  ...props
}: ButtonProps) {
  const resolvedNativeButton = nativeButton ?? (render ? false : undefined)
  const handleClick = useCallback((event: MouseEvent<HTMLElement>) => {
    if (props.disabled && props.focusableWhenDisabled) {
      const target = event.currentTarget
      target.removeAttribute('data-refusal-shake')
      void target.offsetWidth
      target.setAttribute('data-refusal-shake', 'true')
      window.setTimeout(() => {
        if (target.isConnected) target.removeAttribute('data-refusal-shake')
      }, 240)
    }
    onClick?.(event as never)
  }, [onClick, props.disabled, props.focusableWhenDisabled])

  if (unstyled) {
    return <BaseButton ref={ref} className={cx('curator-control', className)} nativeButton={resolvedNativeButton} onClick={onClick} render={render} {...props} />
  }

  return (
    <BaseButton
      ref={ref}
      nativeButton={resolvedNativeButton}
      onClick={handleClick}
      render={render}
      data-control-size={size}
      data-variant={variant}
      className={buttonVariants({ variant, size, className })}
      {...props}
    />
  )
}
