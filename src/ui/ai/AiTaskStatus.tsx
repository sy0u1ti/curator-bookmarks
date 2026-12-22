import type { CSSProperties, HTMLAttributes, ReactNode } from 'react'
import { Badge } from '../base/Badge'
import { Progress } from '../base/Progress'
import { DotMatrixLoader } from '../base/DotMatrixLoader'
import { cx } from '../base/utils'

export interface AiTaskStatusProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  children?: ReactNode
  className?: string
  descriptionClassName?: string
  label?: ReactNode
  progressIndicatorClassName?: string
  progressIndicatorStyle?: CSSProperties
  progressClassName?: string
  progressStyle?: CSSProperties
  progressUnstyled?: boolean
  status: 'idle' | 'running' | 'success' | 'warning' | 'error'
  statusNode?: ReactNode
  title: ReactNode
  description?: ReactNode
  progress?: number | null
  progressAriaLabel?: string
  progressDivisions?: number
  progressMax?: number
  progressValueText?: string
}

const toneByStatus = {
  idle: 'neutral',
  running: 'neutral',
  success: 'success',
  warning: 'warning',
  error: 'danger'
} as const

const labelByStatus = {
  idle: '空闲',
  running: '进行中',
  success: '已完成',
  warning: '注意',
  error: '失败'
} as const

const AI_TASK_STATUS_LABEL_CLASS =
  'block text-xs font-semibold uppercase tracking-[0] text-ds-text-muted'

export function AiTaskStatus({
  children,
  className,
  description,
  descriptionClassName,
  label,
  progress,
  progressAriaLabel,
  progressDivisions,
  progressIndicatorClassName,
  progressIndicatorStyle,
  progressClassName,
  progressStyle,
  progressUnstyled = false,
  progressMax,
  progressValueText,
  status,
  statusNode,
  title,
  ...props
}: AiTaskStatusProps) {
  return (
    <section className={cx('grid gap-2 rounded-ds-md border-0 bg-ds-surface-1 p-4 text-ds-text-primary', className)} {...props}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          {label ? <span className={AI_TASK_STATUS_LABEL_CLASS}>{label}</span> : null}
          <span
            aria-hidden="true"
            className={cx(
              'inline-flex shrink-0 items-center justify-center overflow-hidden transition-[width,opacity,margin] duration-ds-fast ease-ds-standard motion-reduce:transition-none',
              status === 'running' ? 'w-4 opacity-100' : 'w-0 opacity-0 -mr-2'
            )}
          >
            {status === 'running' ? <DotMatrixLoader variant="spiral" className="size-4 text-ds-text-secondary" /> : null}
          </span>
          {typeof title === 'string' ? <strong className="text-sm">{title}</strong> : title}
        </div>
        {statusNode || <Badge tone={toneByStatus[status]}>{labelByStatus[status]}</Badge>}
      </div>
      {description ? (
        typeof description === 'string' ? (
          <p className={cx('text-sm text-ds-text-secondary', descriptionClassName)}>{description}</p>
        ) : (
          description
        )
      ) : null}
      {typeof progress === 'number' ? (
        <Progress
          value={progress}
          max={progressMax}
          divisions={progressDivisions}
          label={progressAriaLabel}
          className={progressClassName}
          style={progressStyle}
          indicatorClassName={progressIndicatorClassName}
          indicatorStyle={progressIndicatorStyle}
          unstyled={progressUnstyled}
          aria-valuetext={progressValueText}
        />
      ) : null}
      {children}
    </section>
  )
}
