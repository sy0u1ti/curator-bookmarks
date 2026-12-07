import { useRef, type KeyboardEvent, type MouseEvent } from 'react'
import {
  getEventTransitionOrigin,
  useThemePreference,
  type ThemeMode
} from '../../shared/theme'
import { Icon, type IconName } from '../icons/Icon'
import { cx } from '../base/utils'
import { useSlidingPillIndicator } from '../motion/useSlidingPillIndicator'

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemeMode
  label: string
  icon: IconName
}> = [
  { value: 'system', label: '跟随系统', icon: 'Monitor' },
  { value: 'dark', label: '暗色', icon: 'Moon' },
  { value: 'light', label: '亮色', icon: 'Sun' }
]

export function ThemeModeSegmented({
  className,
  compact = false,
  describedBy,
  id
}: {
  className?: string
  compact?: boolean
  describedBy?: string
  id?: string
}) {
  const { mode, setThemeMode } = useThemePreference()
  const groupRef = useRef<HTMLDivElement | null>(null)
  const pill = useSlidingPillIndicator(groupRef, mode, {
    activeSelector: '[role="radio"][aria-checked="true"]',
    durationMs: 280,
    narrowDurationMs: 420,
    squishScaleY: 0.85,
    layoutKey: compact ? 'compact' : 'default'
  })

  const selectMode = (
    nextMode: ThemeMode,
    event: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>
  ) => {
    if (nextMode === mode) return
    const origin = getEventTransitionOrigin(event)
    setThemeMode(nextMode, { origin })
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex = -1
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % THEME_OPTIONS.length
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + THEME_OPTIONS.length) % THEME_OPTIONS.length
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = THEME_OPTIONS.length - 1
    }
    if (nextIndex < 0) return
    event.preventDefault()
    const nextOption = THEME_OPTIONS[nextIndex]
    const group = event.currentTarget.closest('[role="radiogroup"]')
    const buttons = group ? [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')] : []
    const targetButton = buttons[nextIndex]
    targetButton?.focus()
    const origin = getEventTransitionOrigin(targetButton || event.currentTarget)
    setThemeMode(nextOption.value, { origin })
  }

  return (
    <div
      ref={groupRef}
      id={id}
      role="radiogroup"
      aria-label="界面主题模式"
      aria-describedby={describedBy}
      className={cx(
        'curator-theme-segmented relative inline-grid grid-cols-3 items-center rounded-ds-sm border border-ds-border bg-ds-app p-[3px]',
        compact ? 'h-8 min-w-[206px]' : 'h-9 min-w-[252px]',
        className
      )}
    >
      {pill.visible ? (
        <span
          ref={pill.pillRef}
          aria-hidden="true"
          className="curator-theme-segmented-pill pointer-events-none absolute top-0 left-0 z-0 rounded-ds-xs border border-ds-border-hover/70 bg-ds-surface-2 shadow-[var(--ds-shadow-segment-pill)]"
          style={pill.pillStyle}
        />
      ) : null}
      {THEME_OPTIONS.map((option, index) => {
        const selected = option.value === mode
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            data-theme-option={option.value}
            data-selected={selected ? 'true' : 'false'}
            className={cx(
              'relative z-[1] inline-flex h-full cursor-pointer items-center justify-center gap-1.5 rounded-ds-xs px-2.5 text-xs font-medium whitespace-nowrap outline-none transition-colors duration-ds-fast ease-ds-standard focus-visible:shadow-ds-focus',
              selected
                ? cx('text-ds-text-primary', !pill.visible && 'bg-ds-surface-2')
                : 'text-ds-text-secondary hover:text-ds-text-primary'
            )}
            onClick={(event) => selectMode(option.value, event)}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            <Icon
              name={option.icon}
              size={compact ? 13 : 14}
              aria-hidden="true"
              className={cx(
                'shrink-0 transition-transform duration-[220ms] [transition-timing-function:var(--ease-smooth-out)] motion-reduce:transition-none',
                selected ? 'scale-100 opacity-100' : 'scale-95 opacity-75'
              )}
            />
            <span>{option.label}</span>
          </button>
        )
      })}
    </div>
  )
}
