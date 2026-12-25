import { RollingNumber } from '../../ui/motion/RollingNumber'
import { useAvailabilityControls } from './availability-controls-store.js'
import {
  useAvailabilityDecisionMetrics
} from './availability-overview-store.js'
import type { AvailabilityDecisionMetricsState } from './availability-overview-types.js'

// Progress and scope are owned by the progress row and the scope picker; this
// grid only carries the history-derived counts shown nowhere else.
const metrics: Array<{
  key: keyof AvailabilityDecisionMetricsState
  label: string
}> = [
  { key: 'newCount', label: '新增异常' },
  { key: 'persistent', label: '持续异常' },
  { key: 'recovered', label: '已恢复' },
  { key: 'ignored', label: '忽略过滤' }
]

const AVAILABILITY_DECISION_CLASS =
  'mt-4 grid grid-cols-4 divide-x divide-ds-border-subtle border-t border-ds-border-subtle pt-4 max-[760px]:grid-cols-2 max-[760px]:divide-x-0 max-[760px]:gap-y-4'
const AVAILABILITY_DECISION_ITEM_CLASS =
  'grid min-w-0 gap-1.5 px-4 first:pl-0 last:pr-0 max-[760px]:px-0'
const AVAILABILITY_DECISION_LABEL_CLASS =
  'block text-xs font-medium leading-4 text-ds-text-muted'
const AVAILABILITY_DECISION_VALUE_CLASS =
  'm-0 text-xl font-semibold leading-none tracking-[-0.025em] text-ds-text-primary tabular-nums [overflow-wrap:anywhere]'

export function AvailabilityDecisionMetrics() {
  const state = useAvailabilityDecisionMetrics()
  const { runPreparing } = useAvailabilityControls()

  return (
    <dl className={AVAILABILITY_DECISION_CLASS}>
      {metrics.map((metric) => (
        <div key={metric.key} className={AVAILABILITY_DECISION_ITEM_CLASS}>
          <dt className={AVAILABILITY_DECISION_LABEL_CLASS}>{metric.label}</dt>
          <dd className={AVAILABILITY_DECISION_VALUE_CLASS}>
            <RollingNumber animate={!runPreparing} text={state[metric.key]} />
          </dd>
        </div>
      ))}
    </dl>
  )
}
