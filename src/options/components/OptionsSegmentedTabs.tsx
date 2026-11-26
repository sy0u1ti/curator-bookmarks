import { useEffect, useRef, useState } from 'react'
import { DotMatrixLoader } from '../../ui/base/DotMatrixLoader'
import { TabsIndicator, TabsList, TabsRoot, TabsTab } from '../../ui/base/Tabs'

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
  'relative mt-5 inline-flex max-w-full select-none flex-nowrap items-center gap-1 overflow-x-auto rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 ds-inset-menu [scrollbar-width:none] [&::-webkit-scrollbar]:hidden max-[760px]:mt-4'
const SEGMENTED_INDICATOR_BASE_CLASS =
  'pointer-events-none absolute left-0 top-[var(--active-tab-top,3px)] z-0 h-[var(--active-tab-height,30px)] w-[var(--active-tab-width,0px)] translate-x-[var(--active-tab-left,0px)] rounded-ds-sm bg-ds-active'
const SEGMENTED_INDICATOR_MOTION_CLASS =
  'transition-[transform,width] duration-ds-fast ease-ds-standard motion-reduce:transition-none'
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
  const [indicatorReady, setIndicatorReady] = useState(false)

  useEffect(() => {
    const containerElement = containerRef.current
    if (!containerElement) {
      return
    }
    let frameId = 0
    const syncIndicatorReadiness = () => {
      const containerWidth = containerElement.getBoundingClientRect().width
      window.cancelAnimationFrame(frameId)
      if (containerWidth <= 0) {
        setIndicatorReady(false)
        return
      }
      frameId = window.requestAnimationFrame(() => {
        setIndicatorReady(true)
      })
    }

    syncIndicatorReadiness()
    if (typeof ResizeObserver === 'undefined') {
      return () => {
        window.cancelAnimationFrame(frameId)
      }
    }

    const observer = new ResizeObserver(() => {
      syncIndicatorReadiness()
    })
    observer.observe(containerElement)
    return () => {
      window.cancelAnimationFrame(frameId)
      observer.disconnect()
    }
  }, [])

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

  const indicatorClassName = `${SEGMENTED_INDICATOR_BASE_CLASS} ${
    indicatorReady ? SEGMENTED_INDICATOR_MOTION_CLASS : 'transition-none'
  }`

  return (
    <div ref={containerRef} className="min-w-0 max-w-full">
      <TabsRoot
        value={value}
        onValueChange={(nextValue) => {
          if (typeof nextValue === 'string') {
            onValueChange(nextValue as T)
          }
        }}
      >
        <TabsList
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
            >
              <span>{item.label}</span>
            </TabsTab>
          ))}
          <TabsIndicator className={indicatorClassName} />
        </TabsList>
      </TabsRoot>
    </div>
  )
}

export function OptionsSubPanelLoading({ label = '正在载入工具…' }: { label?: string }) {
  return (
    <div
      className="mt-5 flex min-h-36 items-center justify-center gap-2.5 rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 text-[13px] text-ds-text-muted max-[760px]:mt-4"
      role="status"
      aria-live="polite"
    >
      <DotMatrixLoader className="size-4" variant="bar" />
      <span>{label}</span>
    </div>
  )
}
