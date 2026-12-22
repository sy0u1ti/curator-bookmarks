import { useVirtualizer } from '@tanstack/react-virtual'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type ReactNode,
  type Ref
} from 'react'
import { shouldSkipMotion } from '../../shared/motion'

export interface VirtualListVisibleRange {
  startIndex: number
  endIndex: number
}

export interface VirtualListProps<T> {
  items: readonly T[]
  getItemKey: (item: T, index: number) => string | number
  estimateSize: number | ((index: number) => number)
  renderItem: (item: T, index: number) => ReactNode
  scrollRef?: Ref<HTMLDivElement>
  className?: string
  innerClassName?: string
  style?: CSSProperties
  overscan?: number
  itemGap?: number
  scrollPaddingStart?: number
  scrollPaddingEnd?: number
  scrollToIndex?: number
  scrollBehavior?: 'auto' | 'smooth'
  onVisibleRangeChange?: (range: VirtualListVisibleRange) => void
  enabled?: boolean
  id?: string
  role?: string
  ariaLabel?: string
  ariaActiveDescendant?: string
  children?: ReactNode
}

export function VirtualList<T>({
  items,
  getItemKey,
  estimateSize,
  renderItem,
  scrollRef,
  className,
  innerClassName,
  style,
  overscan = 8,
  itemGap = 0,
  scrollPaddingStart = 0,
  scrollPaddingEnd = 0,
  scrollToIndex,
  scrollBehavior = 'auto',
  onVisibleRangeChange,
  enabled = true,
  id,
  role,
  ariaLabel,
  ariaActiveDescendant,
  children
}: VirtualListProps<T>) {
  const scrollElementRef = useRef<HTMLDivElement | null>(null)
  const setScrollElement = useCallback((element: HTMLDivElement | null) => {
    scrollElementRef.current = element
    assignRef(scrollRef, element)
  }, [scrollRef])
  const itemKeys = useMemo(
    () => items.map((item, index) => getItemKey(item, index)),
    [getItemKey, items]
  )
  const itemKeysRef = useRef(itemKeys)
  itemKeysRef.current = itemKeys
  const estimateSizeRef = useRef(estimateSize)
  estimateSizeRef.current = estimateSize

  const getScrollElement = useCallback(() => scrollElementRef.current, [])
  const stableGetItemKey = useCallback((index: number) => itemKeysRef.current[index] ?? index, [])
  const stableEstimateSize = useCallback(
    (index: number) => (typeof estimateSizeRef.current === 'function' ? estimateSizeRef.current(index) : estimateSizeRef.current),
    []
  )

  const virtualizer = useVirtualizer({
    count: enabled ? items.length : 0,
    getScrollElement,
    estimateSize: stableEstimateSize,
    getItemKey: stableGetItemKey,
    overscan,
    scrollPaddingStart,
    scrollPaddingEnd,
    useFlushSync: false
  })

  useLayoutEffect(() => {
    if (!enabled || scrollToIndex === undefined || scrollToIndex < 0 || scrollToIndex >= items.length) {
      return
    }
    virtualizer.scrollToIndex(scrollToIndex, {
      align: 'auto',
      behavior: scrollBehavior === 'smooth' && !shouldSkipMotion() ? 'smooth' : 'auto'
    })
  }, [enabled, items.length, scrollBehavior, scrollToIndex, virtualizer])

  const virtualItems = virtualizer.getVirtualItems()
  const firstVisibleIndex = enabled ? (virtualItems[0]?.index ?? -1) : (items.length > 0 ? 0 : -1)
  const lastVisibleIndex = enabled ? (virtualItems[virtualItems.length - 1]?.index ?? -1) : (items.length - 1)
  const lastRangeRef = useRef<VirtualListVisibleRange | null>(null)

  useEffect(() => {
    if (!onVisibleRangeChange || firstVisibleIndex < 0 || lastVisibleIndex < firstVisibleIndex) {
      return
    }
    const prev = lastRangeRef.current
    if (prev && prev.startIndex === firstVisibleIndex && prev.endIndex === lastVisibleIndex) {
      return
    }
    const next = { startIndex: firstVisibleIndex, endIndex: lastVisibleIndex }
    lastRangeRef.current = next
    onVisibleRangeChange(next)
  }, [firstVisibleIndex, lastVisibleIndex, onVisibleRangeChange])

  return (
    <div
      ref={setScrollElement}
      id={id}
      role={role}
      aria-label={ariaLabel}
      aria-activedescendant={ariaActiveDescendant}
      className={className}
      style={style}
    >
      {enabled ? (
        <div
          className={innerClassName}
          style={{
            height: virtualizer.getTotalSize(),
            position: 'relative',
            width: '100%'
          }}
        >
          {children}
          {virtualItems.map((virtualItem) => (
            <div
              key={virtualItem.key}
              ref={virtualizer.measureElement}
              data-index={virtualItem.index}
              style={{
                left: 0,
                position: 'absolute',
                top: 0,
                transform: `translate3d(0, ${virtualItem.start}px, 0)`,
                width: '100%',
                paddingBottom: itemGap
              }}
            >
              {renderItem(items[virtualItem.index], virtualItem.index)}
            </div>
          ))}
        </div>
      ) : (
        <div className={innerClassName}>
          {children}
          {items.map((item, index) => (
            <div key={itemKeys[index]}>
              {renderItem(item, index)}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (!ref) return
  if (typeof ref === 'function') {
    ref(value)
  } else {
    ref.current = value
  }
}








