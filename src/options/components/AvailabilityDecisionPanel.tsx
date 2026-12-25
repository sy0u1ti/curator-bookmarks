import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { StatusBusyLoadingLabel } from './LoadingLabel.js'
import {
  SHEEN_PROGRESS_BAR_CLASS,
  SHEEN_PROGRESS_TRACK_CLASS,
  getSheenProgressBarStyle,
  getSheenProgressTrackStyle,
  normalizeSheenProgressPercent
} from '../../ui/base/sheen-progress'
import { useAvailabilityProgress } from './availability-overview-store.js'
import { OPTION_SURFACE_CLASS, OPTION_VALUE_CLASS } from './option-layout-classes.js'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { cx } from '../../ui/base/utils'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import { TextSwap } from '../../ui/motion/TextSwap'

const AVAILABILITY_DECISION_PANEL_CLASS =
  `options-interactive-surface mt-5 ${OPTION_SURFACE_CLASS} px-6 py-5 max-[760px]:p-4`
const AVAILABILITY_DECISION_HEADER_CLASS =
  'flex min-w-0 items-start justify-between gap-4 max-[760px]:flex-col'
const AVAILABILITY_DECISION_HEADER_COPY_CLASS = 'min-w-0'
const AVAILABILITY_DECISION_TITLE_CLASS =
  'block [overflow-wrap:anywhere] text-[15px] font-[650] leading-normal tracking-[0] text-ds-text-primary'
const AVAILABILITY_LABEL_CLASS =
  'block text-xs font-medium leading-4 text-ds-text-secondary'
const AVAILABILITY_PROGRESS_TRACK_CLASS = `mt-1 ${SHEEN_PROGRESS_TRACK_CLASS}`
const AVAILABILITY_PROGRESS_BAR_CLASS = SHEEN_PROGRESS_BAR_CLASS
const AVAILABILITY_PROGRESS_ROW_CLASS =
  'mt-3 grid grid-cols-[minmax(128px,0.32fr)_minmax(0,1fr)] items-center gap-4 border-t border-t-ds-border-subtle pt-3 max-[760px]:grid-cols-1 max-[760px]:gap-2'
const AVAILABILITY_PROGRESS_META_TITLE_CLASS =
  'mt-1 block text-[15px] font-[650] leading-[1.3] text-ds-text-primary tabular-nums'
const AVAILABILITY_PROGRESS_COPY_CLASS =
  'mt-2 mb-0 text-[13px] leading-[1.5] text-ds-text-secondary'

export function AvailabilityDecisionPanel({ children }: { children: ReactNode }) {
  const state = useAvailabilityProgress()
  const runStartRef = useRef<number | null>(null)
  useEffect(() => {
    if (state.busy && runStartRef.current === null) {
      runStartRef.current = Date.now()
    } else if (!state.busy) {
      runStartRef.current = null
    }
  }, [state.busy])
  const etaText = useMemo(() => {
    const pct = normalizeSheenProgressPercent(state.progressValue)
    if (!state.busy || pct <= 2 || pct >= 99 || !runStartRef.current) return ''
    const elapsedMs = Date.now() - runStartRef.current
    if (elapsedMs < 1500) return ''
    const remainingSec = Math.max(1, Math.round((elapsedMs / pct) * (100 - pct) / 1000))
    return remainingSec >= 60
      ? `预计剩余 ${Math.ceil(remainingSec / 60)} 分钟`
      : `预计剩余约 ${remainingSec} 秒`
  }, [state.busy, state.progressValue, state.durationLabel])
  if (!state.visible) return null
  const normalizedProgress = normalizeSheenProgressPercent(state.progressValue)
  const instantZeroReset = state.busy && normalizedProgress === 0

  return (
    <div
      className={AVAILABILITY_DECISION_PANEL_CLASS}
      aria-busy={state.busy}
      aria-label="可用性检测决策概览"
    >
      <div className={AVAILABILITY_DECISION_HEADER_CLASS}>
        <div className={AVAILABILITY_DECISION_HEADER_COPY_CLASS}>
          <strong className={AVAILABILITY_DECISION_TITLE_CLASS}>检测概览</strong>
        </div>
        <span className={cx(OPTION_VALUE_CLASS, 'inline-flex flex-row-reverse items-baseline gap-1.5 max-[760px]:flex-row')}>
          <RollingNumber text={state.durationLabel} />
          <span
            aria-hidden={!etaText || undefined}
            className={cx(
              'inline-flex items-baseline gap-1.5 text-ds-text-muted transition-opacity duration-ds-fast ease-ds-standard motion-reduce:transition-none',
              etaText ? 'opacity-100' : 'pointer-events-none opacity-0'
            )}
          >
            {etaText ? (
              <>
                <TextSwap animate text={etaText} />
                <span aria-hidden="true">·</span>
              </>
            ) : null}
          </span>
        </span>
      </div>
      <div className={AVAILABILITY_PROGRESS_ROW_CLASS}>
        <div>
          <span className={AVAILABILITY_LABEL_CLASS}>检测进度</span>
          <strong className={AVAILABILITY_PROGRESS_META_TITLE_CLASS}>
            {state.busy ? (
              <StatusBusyLoadingLabel label={state.progressLabel} />
            ) : (
              <RollingNumber text={state.progressLabel} numericValue={state.progressValue} />
            )}
          </strong>
        </div>
        <div>
          <div
            className={AVAILABILITY_PROGRESS_TRACK_CLASS}
            style={getSheenProgressTrackStyle(state.progressValue, state.busy)}
            aria-label="可用性检测进度"
            aria-valuemax={100}
            aria-valuemin={0}
            aria-valuenow={normalizedProgress}
            role="progressbar"
          >
            <span
              aria-hidden="true"
              className={cx(AVAILABILITY_PROGRESS_BAR_CLASS, instantZeroReset && 'transition-none')}
              style={getSheenProgressBarStyle(normalizedProgress)}
            />
          </div>
          <StatusMessage
            className={AVAILABILITY_PROGRESS_COPY_CLASS}
            aria-atomic="true"
            aria-live="polite"
            tone={state.statusTone}
          >
            {state.statusCopy}
          </StatusMessage>
        </div>
      </div>
      {children}
    </div>
  )
}
