import { useAiAnalysisStatus } from './ai-analysis-status-store.js'
import { OPTION_RUN_CELL_CLASS, OPTION_RUN_CELL_TITLE_CLASS } from './option-layout-classes.js'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { StatusPill, type StatusPillTone } from '../../ui/base/StatusPill'

const AI_ANALYSIS_STATUS_META_CLASS =
  'flex min-w-0 items-center justify-between gap-3'
const AI_ANALYSIS_STATUS_TITLE_CLASS = OPTION_RUN_CELL_TITLE_CLASS
const AI_ANALYSIS_STATUS_COPY_CLASS =
  'mt-2 mb-0 text-[13px] leading-[1.55] text-ds-text-secondary'

export function AiAnalysisStatusCard() {
  const state = useAiAnalysisStatus()
  const isError = state.badgeTone === 'danger'
  const badgeTone: StatusPillTone =
    state.badgeTone === 'danger' || state.badgeTone === 'success' || state.badgeTone === 'warning' || state.badgeTone === 'neutral'
      ? state.badgeTone
      : 'muted'

  return (
    <div className={OPTION_RUN_CELL_CLASS}>
      <div className={AI_ANALYSIS_STATUS_META_CLASS}>
        <strong className={AI_ANALYSIS_STATUS_TITLE_CLASS}>分析状态</strong>
        <StatusPill text={state.badgeText} tone={badgeTone} />
      </div>
      <StatusMessage className={AI_ANALYSIS_STATUS_COPY_CLASS} tone={isError ? 'error' : 'neutral'}>
        {state.statusCopy}
      </StatusMessage>
    </div>
  )
}
