import { useRef } from 'react'
import { Button } from '../../ui/base/Button'
import { useSlidingPillIndicator } from '../../ui/motion/useSlidingPillIndicator'
import { handleAvailabilityPanelAction } from '../options-controller'
import { useAvailabilityFilters } from './availability-overview-store.js'

const AVAILABILITY_FILTER_BAR_CLASS =
  'relative isolate mt-4 inline-flex max-w-full flex-wrap items-center gap-1 rounded-ds-md bg-black/30 p-1'
const AVAILABILITY_FILTER_BUTTON_CLASS =
  'relative z-[1] h-7 rounded-ds-sm whitespace-nowrap px-2.5 text-xs aria-pressed:border-transparent aria-pressed:bg-transparent aria-pressed:text-ds-text-primary aria-pressed:shadow-none'

export function AvailabilityFilterBar() {
  const state = useAvailabilityFilters()
  const barRef = useRef<HTMLDivElement | null>(null)
  const activeFilter = state.filters.find((item) => item.active)?.filter ?? null
  const layoutKey = state.filters.map((item) => `${item.filter}:${item.count}`).join('|')
  const pill = useSlidingPillIndicator(barRef, activeFilter, {
    activeSelector: '[aria-pressed="true"]',
    durationMs: 260,
    narrowDurationMs: 380,
    layoutKey
  })

  return (
    <div ref={barRef} className={AVAILABILITY_FILTER_BAR_CLASS} role="toolbar" aria-label="筛选可用性检测结果">
      {pill.visible ? (
        <span
          ref={pill.pillRef}
          aria-hidden="true"
          data-availability-filter-indicator="true"
          className="pointer-events-none absolute top-0 left-0 z-0 rounded-ds-sm border border-ds-border-hover bg-ds-surface-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.09),0_1px_2px_rgba(0,0,0,0.34)]"
          style={pill.pillStyle}
        />
      ) : null}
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
