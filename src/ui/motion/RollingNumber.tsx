import { useState, type CSSProperties, type HTMLAttributes } from 'react'
import { cx } from '../base/utils.js'

export interface RollingNumberProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  text: number | string
  /** Optional raw numeric value to determine roll direction when `text` is formatted (e.g. "6.2k tokens"). */
  numericValue?: number
  /** Enable per-digit flip/rolling transition on value changes. Defaults to true. */
  animate?: boolean
  /** Reserve a minimum inline size in `ch` units to keep adjacent labels steady. */
  minDigits?: number
}

export interface RollingNumberParts {
  prefix: string
  core: string
  suffix: string
}

export interface RollingDigitSlot {
  fromRight: number
  char: string
  prevChar: string
  direction: 'up' | 'down' | null
  gen: number
  delayIndex: number
}

interface RollingState {
  text: string
  numeric: number | null
  gen: number
  parts: RollingNumberParts
  slots: RollingDigitSlot[]
}

const CORE_NUMBER_PATTERN = /^([^\d]*?)(-?\d[\d,._]*(?:[kKmMwW万+])?)(.*)$/
const PARSEABLE_CORE_PATTERN = /^(-?\d+(?:\.\d+)?)([kKmMwW万])?$/
const MAX_STAGGER_STEPS = 4

export function parseRollingNumberParts(raw: string): RollingNumberParts {
  const match = CORE_NUMBER_PATTERN.exec(raw)
  if (!match) {
    return { prefix: '', core: raw, suffix: '' }
  }
  return {
    prefix: match[1] ?? '',
    core: match[2] ?? raw,
    suffix: match[3] ?? ''
  }
}

export function parseRollingNumericValue(raw: string): number | null {
  const { core } = parseRollingNumberParts(raw)
  const cleaned = core.replace(/[,+_\s]/g, '')
  const match = PARSEABLE_CORE_PATTERN.exec(cleaned)
  if (!match) return null
  const base = Number.parseFloat(match[1])
  if (!Number.isFinite(base)) return null
  const unit = match[2]
  if (unit === 'k' || unit === 'K') return base * 1_000
  if (unit === 'm' || unit === 'M') return base * 1_000_000
  if (unit === 'w' || unit === 'W' || unit === '万') return base * 10_000
  return base
}

function resolveNumericValue(text: number | string, numericValue?: number): number | null {
  if (typeof numericValue === 'number' && Number.isFinite(numericValue)) {
    return numericValue
  }
  if (typeof text === 'number' && Number.isFinite(text)) {
    return text
  }
  return parseRollingNumericValue(String(text))
}

function buildInitialSlots(core: string): RollingDigitSlot[] {
  const chars = Array.from(core)
  return chars.map((char, index) => ({
    fromRight: chars.length - 1 - index,
    char,
    prevChar: '',
    direction: null,
    gen: 0,
    delayIndex: 0
  }))
}

export function computeRollingSlots(
  prevSlots: readonly RollingDigitSlot[],
  prevCore: string,
  nextCore: string,
  direction: 'up' | 'down',
  nextGen: number
): RollingDigitSlot[] {
  const prevByRight = new Map<number, RollingDigitSlot>()
  for (const slot of prevSlots) {
    prevByRight.set(slot.fromRight, slot)
  }
  const prevChars = Array.from(prevCore)
  const nextChars = Array.from(nextCore)
  const slots: RollingDigitSlot[] = new Array(nextChars.length)
  let changedOrder = 0

  for (let index = nextChars.length - 1; index >= 0; index -= 1) {
    const fromRight = nextChars.length - 1 - index
    const prevIndex = prevChars.length - 1 - fromRight
    const prevChar = prevIndex >= 0 ? prevChars[prevIndex] : ''
    const char = nextChars[index]
    const existing = prevByRight.get(fromRight)

    if (prevChar === char && existing) {
      slots[index] = existing
      continue
    }

    slots[index] = {
      fromRight,
      char,
      prevChar,
      direction,
      gen: nextGen,
      delayIndex: Math.min(changedOrder, MAX_STAGGER_STEPS)
    }
    changedOrder += 1
  }

  return slots
}

function resolveRollDirection(prevNumeric: number | null, nextNumeric: number | null, prevText: string, nextText: string): 'up' | 'down' {
  if (prevNumeric !== null && nextNumeric !== null && prevNumeric !== nextNumeric) {
    return nextNumeric > prevNumeric ? 'up' : 'down'
  }
  if (prevNumeric === null && nextNumeric !== null) {
    return 'up'
  }
  if (prevNumeric !== null && nextNumeric === null) {
    return 'down'
  }
  return nextText.length >= prevText.length ? 'up' : 'down'
}

export function RollingNumber({
  text,
  numericValue,
  animate = true,
  minDigits,
  className,
  style,
  ...props
}: RollingNumberProps) {
  const value = String(text)
  const resolvedNumeric = resolveNumericValue(text, numericValue)
  const { ['aria-label']: ariaLabel, ...spanProps } = props

  const [state, setState] = useState<RollingState>(() => {
    const parts = parseRollingNumberParts(value)
    return {
      text: value,
      numeric: resolvedNumeric,
      gen: 0,
      parts,
      slots: buildInitialSlots(parts.core)
    }
  })

  if (state.text !== value) {
    const nextParts = parseRollingNumberParts(value)
    const nextGen = state.gen + 1
    const direction = resolveRollDirection(state.numeric, resolvedNumeric, state.text, value)
    setState({
      text: value,
      numeric: resolvedNumeric,
      gen: nextGen,
      parts: nextParts,
      slots: animate
        ? computeRollingSlots(state.slots, state.parts.core, nextParts.core, direction, nextGen)
        : buildInitialSlots(nextParts.core)
    })
  }

  const mergedStyle: CSSProperties | undefined = minDigits
    ? { minInlineSize: `${minDigits}ch`, ...style }
    : style

  return (
    <span
      className={cx('t-rolling-number', className)}
      style={mergedStyle}
      aria-label={ariaLabel ?? value}
      {...spanProps}
    >
      <span className="t-roll-visual" aria-hidden="true">
        {state.parts.prefix ? <span className="t-roll-affix">{state.parts.prefix}</span> : null}
        {state.slots.map((slot) => {
          const rolling = animate && slot.direction !== null && slot.gen > 0
          return (
            <span
              key={`r:${slot.fromRight}:${slot.gen}`}
              className="t-roll-cell"
              data-roll={rolling ? slot.direction : undefined}
              data-prev={rolling && slot.prevChar ? slot.prevChar : undefined}
              style={
                rolling && slot.delayIndex > 0
                  ? ({ '--roll-delay': `calc(${slot.delayIndex} * var(--roll-digit-stagger))` } as CSSProperties)
                  : undefined
              }
            >
              <span className="t-roll-current">{slot.char}</span>
            </span>
          )
        })}
        {state.parts.suffix ? <span className="t-roll-affix">{state.parts.suffix}</span> : null}
      </span>
    </span>
  )
}
