import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { AiThinkingOrb } from '../../ui/ai/AiThinkingOrb'
import { AiTaskStatus } from '../../ui/ai/AiTaskStatus'
import { StatusMessage } from '../../ui/base/StatusMessage'
import {
  SHEEN_PROGRESS_BAR_CLASS,
  SHEEN_PROGRESS_TRACK_CLASS,
  getSheenProgressBarStyle,
  getSheenProgressTrackStyle
} from '../../ui/base/sheen-progress'
import {
  useAiAnalysisDuration,
  useAiAnalysisProgress
} from './ai-analysis-status-store.js'
import { OPTION_VALUE_CLASS } from './option-layout-classes.js'

const OPTIONS_PROGRESS_TRACK_CLASS = `mt-4 ${SHEEN_PROGRESS_TRACK_CLASS}`
const AI_ANALYSIS_DECISION_PANEL_CLASS =
  'mt-5 p-6 max-[760px]:p-4'
const AI_ANALYSIS_PROGRESS_COPY_CLASS =
  'mt-0 mb-0 text-[13px] leading-[1.55] text-ds-text-muted'
const AI_ANALYSIS_BUSY_LABEL_CLASS =
  'inline-flex min-h-5 min-w-0 max-w-full items-center gap-2 align-middle'

export function AiAnalysisProgressPanel({ children }: { children: ReactNode }) {
  const state = useAiAnalysisProgress()
  const { durationLabel } = useAiAnalysisDuration()
  const runStartRef = useRef<number | null>(null)
  useEffect(() => {
    if (state.busy && runStartRef.current === null) {
      runStartRef.current = Date.now()
    } else if (!state.busy) {
      runStartRef.current = null
    }
  }, [state.busy])
  // 这里的进度是真值（已处理 / 总数），不套 popup 那套面向未知耗时的缓动。
  const progressPercent = state.progressMax > 0
    ? (state.progressValue / state.progressMax) * 100
    : 0
  const etaSuffix = useMemo(() => {
    if (!state.busy || state.progressValue <= 0 || state.progressMax <= state.progressValue || !runStartRef.current) {
      return ''
    }
    const elapsedMs = Date.now() - runStartRef.current
    if (elapsedMs < 1200) return ''
    const remainingSec = Math.max(1, Math.round((elapsedMs / state.progressValue) * (state.progressMax - state.progressValue) / 1000))
    return remainingSec >= 60
      ? ` · 预计剩余 ${Math.ceil(remainingSec / 60)} 分钟`
      : ` · 预计剩余约 ${remainingSec} 秒`
  }, [state.busy, state.progressValue, state.progressMax, durationLabel])
  const title = useMemo(() => (
    <strong className="block min-h-5 tabular-nums">
      {state.busy ? (
        <span className={AI_ANALYSIS_BUSY_LABEL_CLASS}>
          <AiThinkingOrb state="composing" size={20} />
          <span>{state.progressLabel}</span>
        </span>
      ) : (
        state.progressLabel
      )}
    </strong>
  ), [state.busy, state.progressLabel])
  const description = useMemo(() => (
    <StatusMessage className={AI_ANALYSIS_PROGRESS_COPY_CLASS} reserve={[state.progressCopy]}>
      {state.progressCopy}
    </StatusMessage>
  ), [state.progressCopy])
  const statusNode = useMemo(() => <span className={OPTION_VALUE_CLASS}>{durationLabel}{etaSuffix}</span>, [durationLabel, etaSuffix])

  if (!state.visible) return null

  return (
    <AiTaskStatus
      status="idle"
      className={AI_ANALYSIS_DECISION_PANEL_CLASS}
      title={title}
      description={description}
      progress={state.progressValue}
      progressAriaLabel="书签智能分析进度"
      progressMax={state.progressMax}
      progressDivisions={state.progressMax}
      progressValueText={state.progressLabel}
      progressClassName={OPTIONS_PROGRESS_TRACK_CLASS}
      progressStyle={getSheenProgressTrackStyle(progressPercent, state.busy)}
      progressIndicatorClassName={SHEEN_PROGRESS_BAR_CLASS}
      progressIndicatorStyle={getSheenProgressBarStyle(progressPercent)}
      progressUnstyled
      statusNode={statusNode}
      aria-label="书签智能分析决策概览"
    >
      {children}
    </AiTaskStatus>
  )
}
