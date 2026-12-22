import { useState, type HTMLAttributes } from 'react'
import { cx } from '../base/utils'

export interface TextSwapProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  animate?: boolean
  text: string
}

export function TextSwap({ animate = false, className, text, ...props }: TextSwapProps) {
  const [swap, setSwap] = useState(() => ({ text, prevText: '', gen: 0 }))

  if (swap.text !== text) {
    setSwap({
      text,
      prevText: swap.text,
      gen: animate ? swap.gen + 1 : 0
    })
  }

  const swapping = animate && swap.gen > 0

  return (
    <span className={cx('t-text-swap', animate && 't-text-swap--animate', className)} {...props}>
      <span
        className="t-text-swap-value"
        key={swap.gen}
        data-swap={swapping ? 'true' : undefined}
        data-prev={swapping && swap.prevText ? swap.prevText : undefined}
      >
        {swap.text}
      </span>
    </span>
  )
}
