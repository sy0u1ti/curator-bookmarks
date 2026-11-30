import { Button } from '../../ui/base/Button'
import { handleAvailabilityPanelAction } from '../options-controller'
import { useAvailabilityFilters } from './availability-overview-store.js'

const AVAILABILITY_FILTER_BAR_CLASS =
  'mt-4 inline-flex max-w-full flex-wrap items-center gap-1 rounded-ds-md bg-black/30 p-1'
const AVAILABILITY_FILTER_BUTTON_CLASS =
  'h-7 rounded-ds-sm whitespace-nowrap px-2.5 text-xs aria-pressed:border-ds-border-hover aria-pressed:bg-ds-surface-3 aria-pressed:text-ds-text-primary aria-pressed:shadow-[inset_0_1px_0_rgba(255,255,255,0.09),0_1px_2px_rgba(0,0,0,0.34)]'

export function AvailabilityFilterBar() {
  const state = useAvailabilityFilters()

  return (
    <div className={AVAILABILITY_FILTER_BAR_CLASS} role="toolbar" aria-label="筛选可用性检测结果">
      {state.filters.map((item) => (
        <Button
          className={AVAILABILITY_FILTER_BUTTON_CLASS}
          size="sm"
          type="button"
          variant="ghost"
          aria-pressed={item.active}
          key={item.filter}
          onClick={() => handleAvailabilityPanelAction({
            action: 'filter-change',
            filter: item.filter
          })}
        >
          <span>{item.label}</span>
          <span className="tabular-nums opacity-70">{item.count}</span>
        </Button>
      ))}
    </div>
  )
}
