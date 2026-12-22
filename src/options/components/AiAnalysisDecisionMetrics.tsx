import {
  type AiAnalysisDecisionMetricsState,
  useAiAnalysisDecisionMetrics
} from './ai-analysis-status-store.js'
import { AI_ANALYSIS_METRIC_LABEL_CLASS } from './ai-analysis-classes.js'
import { RollingNumber } from '../../ui/motion/RollingNumber'

const metrics: Array<{
  key: keyof AiAnalysisDecisionMetricsState
  label: string
}> = [
  { key: 'eligible', label: '可处理' },
  { key: 'suggested', label: '建议改名' },
  { key: 'manualReview', label: '待确认' },
  { key: 'unchanged', label: '无需改名' },
  { key: 'failed', label: '失败' }
]

const AI_ANALYSIS_DECISION_CLASS =
  'mt-4 grid grid-cols-[minmax(140px,0.68fr)_minmax(0,2fr)] border-t border-ds-border-subtle pt-4 max-[760px]:grid-cols-1'
const AI_ANALYSIS_PRIMARY_CLASS = 'grid content-center gap-1.5 border-r border-ds-border-subtle pr-5 max-[760px]:border-r-0 max-[760px]:border-b max-[760px]:pb-4 max-[760px]:pr-0'
const AI_ANALYSIS_PRIMARY_VALUE_CLASS = 'text-2xl font-[650] leading-none tracking-[-0.03em] text-ds-text-primary tabular-nums'
const AI_ANALYSIS_SECONDARY_CLASS = 'm-0 grid grid-cols-4 divide-x divide-ds-border-subtle max-[980px]:grid-cols-2 max-[980px]:divide-x-0 max-[980px]:gap-y-4 max-[760px]:pt-4'
const AI_ANALYSIS_SECONDARY_ITEM_CLASS = 'grid min-w-0 gap-1.5 px-4 last:pr-0 max-[980px]:px-0'
const AI_ANALYSIS_SECONDARY_VALUE_CLASS = 'm-0 text-xl font-semibold leading-none tracking-[-0.025em] text-ds-text-primary tabular-nums'

export function AiAnalysisDecisionMetrics() {
  const state = useAiAnalysisDecisionMetrics()

  return (
    <div className={AI_ANALYSIS_DECISION_CLASS}>
      <div className={AI_ANALYSIS_PRIMARY_CLASS}>
        <span className={AI_ANALYSIS_METRIC_LABEL_CLASS}>{metrics[0].label}</span>
        <strong className={AI_ANALYSIS_PRIMARY_VALUE_CLASS}><RollingNumber text={state.eligible} /></strong>
      </div>
      <dl className={AI_ANALYSIS_SECONDARY_CLASS}>
        {metrics.slice(1).map((metric) => (
          <div className={AI_ANALYSIS_SECONDARY_ITEM_CLASS} key={metric.key}>
            <dt className={AI_ANALYSIS_METRIC_LABEL_CLASS}>{metric.label}</dt>
            <dd className={AI_ANALYSIS_SECONDARY_VALUE_CLASS}><RollingNumber text={state[metric.key]} /></dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
