import { useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react'
import { cx } from './utils'
import './status-message.css'

type StatusMessageProps = HTMLAttributes<HTMLDivElement> & {
  lines?: 1 | 2 | 3 | 4
  /** Resting copy that sizes the slot at the current width instead of a fixed line count. */
  reserve?: readonly ReactNode[]
  tone?: 'neutral' | 'error' | 'warning' | 'success'
  /** Smoothly transition when message text changes after initial mount. Defaults to true. */
  animate?: boolean
}

function getStatusContentKey(children: ReactNode, tone: string): string {
  if (children === null || children === undefined || children === false || children === '') {
    return ''
  }
  if (typeof children === 'string' || typeof children === 'number') {
    return `${tone}:${String(children)}`
  }
  return `${tone}:__node__`
}

/** Feedback has a stable footprint; long failures remain readable and scrollable. */
export function StatusMessage({
  children, className, lines = 2, reserve, tone = 'neutral', animate = true, role, style, ...props
}: StatusMessageProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState(false)
  const contentKey = getStatusContentKey(children, tone)
  const [swap, setSwap] = useState(() => ({ key: contentKey, gen: 0 }))
  if (swap.key !== contentKey) {
    setSwap({
      key: contentKey,
      gen: animate && Boolean(contentKey) ? swap.gen + 1 : 0
    })
  }
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const measure = () => setOverflow(node.scrollHeight > node.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [children])

  const renderedChildren = children ? (
    <span
      key={swap.gen}
      className="curator-status-message-content"
      data-swap={animate && swap.gen > 0 ? 'true' : undefined}
    >
      {children}
    </span>
  ) : children

  if (reserve?.length) {
    return (
      <div
        {...props}
        className={cx('curator-status-message', className)}
        data-reserve="true"
        data-tone={tone}
        data-empty={!children || undefined}
        role={role ?? (tone === 'error' ? 'alert' : 'status')}
        aria-atomic="true"
        style={style}
      >
        {reserve.map((copy, index) => (
          <span key={index} aria-hidden="true" className="curator-status-message-reserve">{copy}</span>
        ))}
        <div ref={ref} className="curator-status-message-live" tabIndex={overflow ? 0 : undefined}>
          {renderedChildren}
        </div>
      </div>
    )
  }

  return (
    <div
      {...props}
      ref={ref}
      className={cx('curator-status-message', className)}
      data-tone={tone}
      data-empty={!children || undefined}
      role={role ?? (tone === 'error' ? 'alert' : 'status')}
      aria-atomic="true"
      tabIndex={overflow ? 0 : undefined}
      style={{ ...style, '--status-message-lines': lines } as CSSProperties}
    >
      {renderedChildren}
    </div>
  )
}

export function StableLabel({ text, reserve, className, leadingIcon, align = 'center', animate = true }: {
  text: string
  reserve: readonly string[]
  className?: string
  leadingIcon?: ReactNode
  align?: 'center' | 'start'
  animate?: boolean
}) {
  const [swap, setSwap] = useState(() => ({ text, prevText: '', gen: 0 }))
  if (swap.text !== text) {
    setSwap({
      text,
      prevText: swap.text,
      gen: animate ? swap.gen + 1 : 0
    })
  }
  const swapping = animate && swap.gen > 0
  const labelNode = (
    <span
      key={swap.gen}
      className="curator-stable-label-text"
      data-swap={swapping ? 'true' : undefined}
      data-prev={swapping && swap.prevText ? swap.prevText : undefined}
    >
      {swap.text}
    </span>
  )

  return (
    <span
      className={cx('curator-stable-label', className)}
      data-align={align === 'start' ? 'start' : undefined}
    >
      {reserve.map((label) => (
        <span
          key={label}
          aria-hidden="true"
          className="curator-stable-label-reserve"
          data-reserve={label}
        >
          {leadingIcon ?? null}
        </span>
      ))}
      <span className="curator-stable-label-active">
        {leadingIcon ? <>{leadingIcon}{labelNode}</> : labelNode}
      </span>
    </span>
  )
}
