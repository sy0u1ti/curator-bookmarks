import { useRef } from 'react'
import { Button } from '../../ui/base/Button'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import { useSlidingPillIndicator } from '../../ui/motion/useSlidingPillIndicator'
import { handleAvailabilityPanelAction } from '../options-controller'
import { useAvailabilityControls } from './availability-controls-store.js'
import { useAvailabilityFilters } from './availability-overview-store.js'

const AVAILABILITY_FILTER_BAR_CLASS =
  'relative isolate mt-4 inline-flex max-w-full flex-wrap items-center gap-1 rounded-ds-md border border-ds-border-subtle bg-[var(--ds-segment-track-bg)] p-1 shadow-[var(--ds-shadow-trough)]'
const AVAILABILITY_FILTER_BUTTON_CLASS =
  'relative z-[1] h-7 rounded-ds-sm whitespace-nowrap px-2.5 text-xs aria-pressed:border-transparent aria-pressed:bg-transparent aria-pressed:text-ds-text-primary aria-pressed:shadow-none'

export function AvailabilityFilterBar() {
  const state = useAvailabilityFilters()
  const { runPreparing } = useAvailabilityControls()
  const barRef = useRef<HTMLDivElement | null>(null)
  const activeFilter = state.filters.find((item) => item.active)?.filter ?? null
  const layoutKey = state.filters.map((item) => `${item.filter}:${item.count}`).join('|')
  const pill = useSlidingPillIndicator(barRef, activeFilter, {
    activeSelector: '[aria-pressed="true"]',
    layoutKey
  })

  return (
    <div
      ref={barRef}
      className={AVAILABILITY_FILTER_BAR_CLASS}
      role="toolbar"
      aria-label="筛选可用性检测结果"
      aria-disabled={runPreparing || undefined}
    >
      {pill.visible ? (
        <span
          ref={pill.pillRef}
          aria-hidden="true"
          data-availability-filter-indicator="true"
          className="pointer-events-none absolute top-0 left-0 z-0 rounded-ds-sm border border-ds-border-hover bg-[var(--ds-segment-pill-bg)] shadow-[var(--ds-shadow-segment-pill)]"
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
          disabled={runPreparing}
          key={item.filter}
          onClick={() => {
            if (runPreparing) return
            handleAvailabilityPanelAction({
              action: 'filter-change',
              filter: item.filter
            })
          }}
        >
          <span>{item.label}</span>
          <RollingNumber animate={!runPreparing} text={item.count} className="opacity-70" />
        </Button>
      ))}
    </div>
  )
}
