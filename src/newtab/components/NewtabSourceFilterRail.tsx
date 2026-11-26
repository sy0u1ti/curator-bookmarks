import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { Button } from '../../ui/base/Button'
import { NumberPop } from '../../ui/motion/NumberPop'
import { useHorizontalRailOverflow } from '../../ui/motion/useHorizontalRailOverflow'
import { getMotionAwareScrollBehavior } from '../../shared/motion'
import type { SourceNavigationState } from '../newtab-bookmark-content-store'
import { resolveSourceFilterRailNextIndex } from '../source-filter-rail'
import { NewtabGlassSurface } from './NewtabGlassSurface'

const SOURCE_RAIL_NAV_CLASS = 'source-navigation mb-4 block w-0 min-w-full max-w-full justify-self-start'
const SOURCE_RAIL_LIST_CLASS = [
  'source-navigation-list curator-scroll-rail-fade relative flex h-8 min-h-8 w-full min-w-0 max-w-full flex-nowrap items-center gap-2',
  'overflow-x-auto overflow-y-hidden py-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'
].join(' ')
const SOURCE_CHIP_BASE_CLASS = [
  'curator-motion-chip relative z-[1] inline-flex h-7 shrink-0 items-center justify-start gap-1.5 rounded-full',
  'border border-[var(--newtab-glass-stroke)] [border-width:var(--newtab-glass-stroke-width)]',
  'bg-[var(--newtab-glass-bg-fill)] px-2.5 text-left leading-none text-[rgba(245,245,247,0.88)] no-underline shadow-none',
  '[filter:var(--newtab-glass-drop)] [-webkit-backdrop-filter:var(--newtab-glass-backdrop-filter)] [backdrop-filter:var(--newtab-glass-backdrop-filter)]',
  'transition-[border-color,color] duration-[var(--tabs-dur)] ease-[var(--tabs-ease)] motion-reduce:transition-none',
  'hover:border-[var(--newtab-glass-slider-fill)] hover:text-[var(--ui-text-primary)]',
  'focus-visible:border-[var(--newtab-glass-slider-fill)] focus-visible:text-[var(--ui-text-primary)]'
].join(' ')
const SOURCE_ALL_CHIP_CLASS = `source-navigation-label ${SOURCE_CHIP_BASE_CLASS} whitespace-nowrap text-xs font-[650]`
const SOURCE_FOLDER_CHIP_CLASS = `source-navigation-link ${SOURCE_CHIP_BASE_CLASS} max-w-[min(180px,70vw)]`
const SOURCE_CHIP_ACTIVE_CLASS = 'border-ds-accent-line text-[var(--ui-text-primary)]'
const SOURCE_CHIP_TITLE_CLASS = 'source-navigation-title min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-xs font-[650] leading-none'
const SOURCE_CHIP_COUNT_CLASS = 'source-navigation-count inline-flex shrink-0 items-center justify-center self-center text-xs font-[700] leading-[1.2] tabular-nums text-[var(--ui-accent-text)]'
const SOURCE_INDICATOR_BASE_CLASS = [
  'pointer-events-none absolute top-0.5 bottom-0.5 left-0 z-0 rounded-full border border-ds-accent-line bg-ds-accent-soft',
  'motion-reduce:transition-none'
].join(' ')
const SOURCE_INDICATOR_ANIMATED_CLASS = 'transition-[transform,width] duration-[var(--tabs-dur)] ease-[var(--tabs-ease)]'

interface IndicatorRect {
  left: number
  width: number
}

export function NewtabSourceFilterRail({
  onFocusSource,
  state
}: {
  onFocusSource: (anchorId: string) => void
  state: SourceNavigationState
}) {
  const listRef = useRef<HTMLDivElement | null>(null)
  const pendingAltAnchorRef = useRef<string | null>(null)
  const didMeasureOnceRef = useRef(false)
  const [indicator, setIndicator] = useState<IndicatorRect | null>(null)
  const [animateIndicator, setAnimateIndicator] = useState(false)

  const activeIndex = state.activeFolderId
    ? Math.max(0, state.items.findIndex((item) => item.id === state.activeFolderId) + 1)
    : 0
  const totalTabs = state.items.length + 1
  const railContentKey = state.totalBookmarkCount + ':' + state.items.map((item) => item.id + ':' + item.title + ':' + item.bookmarkCount).join('|')
  useHorizontalRailOverflow(listRef, railContentKey)

  const getTabButton = useCallback((index: number): HTMLButtonElement | null => {
    const list = listRef.current
    if (!list) return null
    const tabs = list.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    return tabs[index] ?? null
  }, [])

  const measureIndicator = useCallback(() => {
    const activeTab = getTabButton(activeIndex)
    if (!activeTab) {
      setIndicator(null)
      return
    }
    const nextRect = { left: activeTab.offsetLeft, width: activeTab.offsetWidth }
    setIndicator((prev) => (prev && prev.left === nextRect.left && prev.width === nextRect.width ? prev : nextRect))
    if (!didMeasureOnceRef.current) {
      didMeasureOnceRef.current = true
    } else {
      setAnimateIndicator(true)
    }
  }, [activeIndex, getTabButton])

  useLayoutEffect(() => {
    measureIndicator()
  }, [measureIndicator, state.items, state.totalBookmarkCount])

  useEffect(() => {
    const list = listRef.current
    if (!list || typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(() => measureIndicator())
    observer.observe(list)
    return () => observer.disconnect()
  }, [measureIndicator])

  useEffect(() => {
    const activeTab = getTabButton(activeIndex)
    if (!activeTab || typeof activeTab.scrollIntoView !== 'function') {
      return
    }
    if (didMeasureOnceRef.current && state.activeFolderId !== null) {
      activeTab.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: getMotionAwareScrollBehavior('smooth') })
    }
  }, [activeIndex, getTabButton, state.activeFolderId])

  useEffect(() => {
    if (state.activeFolderId === null && pendingAltAnchorRef.current) {
      const anchorId = pendingAltAnchorRef.current
      pendingAltAnchorRef.current = null
      const frame = window.requestAnimationFrame(() => onFocusSource(anchorId))
      return () => window.cancelAnimationFrame(frame)
    }
  }, [onFocusSource, state.activeFolderId])

  const handleTabKeyDown = (index: number, event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return
    }
    const nextIndex = resolveSourceFilterRailNextIndex(index, event.key, totalTabs)
    if (nextIndex === null) {
      return
    }
    event.preventDefault()
    if (nextIndex === index) {
      return
    }
    const nextTab = getTabButton(nextIndex)
    nextTab?.focus()
    nextTab?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: getMotionAwareScrollBehavior('smooth') })
    const targetFolderId = nextIndex === 0 ? null : state.items[nextIndex - 1]?.id ?? null
    state.onSelectFolder(targetFolderId)
  }

  const handleFolderClick = (folderId: string, anchorId: string, event: ReactMouseEvent<HTMLButtonElement>) => {
    if (event.altKey) {
      if (state.activeFolderId !== null) {
        pendingAltAnchorRef.current = anchorId
        state.onSelectFolder(null)
        return
      }
      onFocusSource(anchorId)
      return
    }
    state.onSelectFolder(folderId)
  }

  return (
    <nav className={SOURCE_RAIL_NAV_CLASS} aria-label="来源目录筛选">
      <div
        ref={listRef}
        className={SOURCE_RAIL_LIST_CLASS}
        role="tablist"
        aria-label="来源目录筛选"
        aria-orientation="horizontal"
      >
        {indicator ? (
          <span
            aria-hidden="true"
            data-source-filter-indicator="true"
            className={`${SOURCE_INDICATOR_BASE_CLASS} ${animateIndicator ? SOURCE_INDICATOR_ANIMATED_CLASS : ''}`}
            style={{ width: `${indicator.width}px`, transform: `translateX(${indicator.left}px)` }}
          />
        ) : null}
        <NewtabGlassSurface
          as={Button}
          tone="chip"
          className={`${SOURCE_ALL_CHIP_CLASS} ${activeIndex === 0 ? SOURCE_CHIP_ACTIVE_CLASS : ''}`}
          role="tab"
          aria-selected={activeIndex === 0}
          tabIndex={activeIndex === 0 ? 0 : -1}
          data-source-filter-id="all"
          data-active={activeIndex === 0 ? 'true' : undefined}
          draggable={false}
          type="button"
          aria-label={`全部来源，共 ${state.totalBookmarkCount} 个书签`}
          onClick={() => state.onSelectFolder(null)}
          onKeyDown={(event: ReactKeyboardEvent<HTMLButtonElement>) => handleTabKeyDown(0, event)}
          unstyled
        >
          <span className={SOURCE_CHIP_TITLE_CLASS}>全部</span>
          <span className={SOURCE_CHIP_COUNT_CLASS}>
            <NumberPop text={state.totalBookmarkCount} />
          </span>
        </NewtabGlassSurface>
        {state.items.map((item, idx) => {
          const tabIndexPos = idx + 1
          const isActive = activeIndex === tabIndexPos
          return (
            <NewtabGlassSurface
              as={Button}
              tone="chip"
              className={`${SOURCE_FOLDER_CHIP_CLASS} ${isActive ? SOURCE_CHIP_ACTIVE_CLASS : ''}`}
              role="tab"
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              data-source-filter-id={item.id}
              data-source-navigation-target={item.anchorId}
              data-folder-drop-id={item.id}
              data-active={isActive ? 'true' : undefined}
              title={`${item.path}（点击仅看此目录；Alt+点击平滑跳转）`}
              draggable={false}
              aria-label={`${isActive ? '取消仅看' : '仅看'}「${item.title}」，${item.bookmarkCount} 个书签`}
              type="button"
              onClick={(event: ReactMouseEvent<HTMLButtonElement>) => handleFolderClick(item.id, item.anchorId, event)}
              onKeyDown={(event: ReactKeyboardEvent<HTMLButtonElement>) => handleTabKeyDown(tabIndexPos, event)}
              unstyled
              key={item.id}
            >
              <span className={SOURCE_CHIP_TITLE_CLASS}>{item.title}</span>
              <span className={SOURCE_CHIP_COUNT_CLASS}>
                <NumberPop text={item.bookmarkCount} />
              </span>
            </NewtabGlassSurface>
          )
        })}
      </div>
    </nav>
  )
}
