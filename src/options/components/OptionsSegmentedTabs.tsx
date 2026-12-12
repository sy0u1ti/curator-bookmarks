import { useEffect, useRef } from 'react'
import { DotMatrixLoader } from '../../ui/base/DotMatrixLoader'
import { TabsIndicator, TabsList, TabsRoot, TabsTab } from '../../ui/base/Tabs'
import { useHorizontalRailOverflow } from '../../ui/motion/useHorizontalRailOverflow'

export interface OptionsSegmentedTabItem<T extends string> {
  value: T
  label: string
  tabId: string
  panelId: string
}

interface OptionsSegmentedTabsProps<T extends string> {
  ariaLabel: string
  value: T
  items: readonly OptionsSegmentedTabItem<T>[]
  onValueChange: (value: T) => void
  className?: string
}

const SEGMENTED_LIST_CLASS =
  'curator-scroll-rail-fade relative mt-5 inline-flex max-w-full select-none flex-nowrap items-center gap-1 overflow-x-auto rounded-ds-md border border-ds-border-subtle bg-ds-app ds-inset-menu shadow-[var(--ds-shadow-trough)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden max-[760px]:mt-4'
const SEGMENTED_TAB_CLASS = [
  'relative z-[1] inline-flex min-h-[30px] shrink-0 cursor-pointer touch-manipulation select-none items-center gap-1.5 whitespace-nowrap rounded-ds-sm bg-transparent px-3 text-xs font-medium outline-none',
  'text-ds-text-secondary transition-colors duration-ds-fast ease-ds-standard hover:text-ds-text-primary',
  'data-[active]:text-ds-text-primary data-[selected]:text-ds-text-primary',
  'focus-visible:border-ds-focus focus-visible:shadow-ds-focus'
].join(' ')

export function OptionsSegmentedTabs<T extends string>({
  ariaLabel,
  value,
  items,
  onValueChange,
  className = ''
}: OptionsSegmentedTabsProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  useHorizontalRailOverflow(containerRef, items)

  useEffect(() => {
    const containerElement = containerRef.current
    if (!containerElement) {
      return
    }
    const activeItem = items.find((item) => item.value === value)
    if (!activeItem) {
      return
    }
    const activeTabElement = document.getElementById(activeItem.tabId)
    if (activeTabElement && containerElement.contains(activeTabElement)) {
      activeTabElement.scrollIntoView({
        block: 'nearest',
        inline: 'nearest'
      })
    }
  }, [items, value])

  return (
    <div className="min-w-0 max-w-full">
      <TabsRoot
        value={value}
        onValueChange={(nextValue) => {
          if (typeof nextValue === 'string') {
            onValueChange(nextValue as T)
          }
        }}
      >
        <TabsList
          render={<div ref={containerRef} />}
          aria-label={ariaLabel}
          className={[SEGMENTED_LIST_CLASS, className].filter(Boolean).join(' ')}
        >
          {items.map((item) => (
            <TabsTab
              key={item.value}
              id={item.tabId}
              value={item.value}
              aria-controls={item.panelId}
              className={SEGMENTED_TAB_CLASS}
              onClick={() => {
                if (item.value === value && typeof window !== 'undefined' && window.scrollY > 24) {
                  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
                  window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' })
                }
              }}
            >
              <span>{item.label}</span>
            </TabsTab>
          ))}
          <TabsIndicator className="curator-tab-indicator rounded-ds-sm border border-ds-border-subtle bg-[var(--ds-segment-pill-bg)] shadow-[var(--ds-shadow-segment-pill)]" />
        </TabsList>
      </TabsRoot>
    </div>
  )
}

export function OptionsSubPanelLoading({
  label = '正在载入工具…',
  spacing = 'default'
}: {
  label?: string
  spacing?: 'default' | 'compact'
}) {
  return (
    <div
      className={[
        'options-interactive-surface flex min-h-36 items-center justify-center gap-2.5 rounded-ds-lg border border-ds-border-subtle bg-ds-surface-1 text-[13px] text-ds-text-muted',
        spacing === 'compact' ? 'mt-4' : 'mt-6 max-[760px]:mt-4'
      ].join(' ')}
      role="status"
      aria-live="polite"
    >
      <DotMatrixLoader className="size-4" variant="bar" />
      <span>{label}</span>
    </div>
  )
}
