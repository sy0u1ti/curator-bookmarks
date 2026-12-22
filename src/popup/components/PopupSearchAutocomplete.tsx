import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { HighlightedText } from '../../ui/base/HighlightedText'
import { Icon } from '../../ui/icons/Icon'
import { cx } from '../../ui/base/utils'
import { isKeyboardMotionInput, waitForElementAnimations } from '../../ui/motion/continuity'
import { MenuHighlightTracker } from '../../ui/motion/MenuHighlightTracker'
import type { SearchAutocompleteItem } from '../../shared/search-autocomplete'

export const POPUP_SEARCH_AUTOCOMPLETE_ID = 'popup-search-autocomplete'

export function getPopupSearchAutocompleteOptionId(index: number): string {
  return `${POPUP_SEARCH_AUTOCOMPLETE_ID}-option-${index}`
}

const listboxClass = [
  'popup-search-autocomplete curator-menu-has-highlight absolute inset-x-0 top-[calc(100%+4px)] z-40 grid max-h-[260px] gap-0.5 overflow-y-auto overscroll-contain',
  'rounded-ds-menu ds-popover-surface ds-inset-menu'
].join(' ')

const optionBaseClass = [
  'popup-search-autocomplete-option relative z-[1] grid h-[30px] min-h-[30px] w-full min-w-0 cursor-pointer grid-cols-[13px_minmax(0,1fr)_auto] items-center gap-2',
  'rounded-ds-sm border-0 bg-transparent px-2 text-left text-xs leading-none text-ds-text-secondary outline-none',
  'transition-colors duration-ds-fast ease-ds-standard',
  'hover:text-ds-text-primary'
].join(' ')

const optionActiveClass = 'text-ds-text-primary'
const iconClass = 'shrink-0 text-ds-text-muted'
const iconActiveClass = 'text-ds-text-secondary'
const labelGroupClass = 'flex min-w-0 items-center gap-1.5 overflow-hidden'
const labelTextClass = 'min-w-0 truncate font-medium'
const aliasTextClass = 'max-w-[58%] shrink-0 truncate text-[11px] font-normal text-ds-text-muted'
const countClass = 'shrink-0 text-[11px] font-medium text-ds-text-muted [font-variant-numeric:tabular-nums]'

export function PopupSearchAutocomplete({
  activeIndex,
  below,
  items,
  onActiveIndexChange,
  onSelect,
  open
}: {
  activeIndex: number
  /** Id of a surface under the search box that must stay visible; the list opens beneath it. */
  below?: string
  items: readonly SearchAutocompleteItem[]
  onActiveIndexChange: (index: number) => void
  onSelect: (item: SearchAutocompleteItem) => void
  open: boolean
}) {
  const listRef = useRef<HTMLDivElement | null>(null)
  const visible = open && items.length > 0
  const [rendered, setRendered] = useState<{
    phase: 'open' | 'closing'
    items: readonly SearchAutocompleteItem[]
    activeIndex: number
  } | null>(() => (visible ? { phase: 'open', items, activeIndex } : null))

  useLayoutEffect(() => {
    if (visible) {
      setRendered({ phase: 'open', items, activeIndex })
      return
    }
    setRendered((current) => {
      if (!current) return null
      if (isKeyboardMotionInput()) return null
      if (current.phase === 'closing') return current
      return { ...current, phase: 'closing' }
    })
  }, [activeIndex, items, visible])

  useEffect(() => {
    if (!rendered || rendered.phase !== 'closing') return
    return waitForElementAnimations(listRef.current, () => {
      setRendered((current) => (current?.phase === 'closing' ? null : current))
    })
  }, [rendered?.phase])

  useLayoutEffect(() => {
    const list = listRef.current
    const anchor = below ? document.getElementById(below) : null
    const parent = list?.offsetParent
    if (!rendered || !list || !anchor || !(parent instanceof HTMLElement)) return
    const place = () => {
      const bottom = anchor.getBoundingClientRect().bottom
      if (bottom > 0) list.style.top = `${Math.round(bottom - parent.getBoundingClientRect().top + 4)}px`
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(parent)
    observer.observe(anchor)
    return () => observer.disconnect()
  }, [rendered, below])

  useEffect(() => {
    if (!visible || !listRef.current) return
    const activeOption = listRef.current.querySelector<HTMLElement>('[role="option"][data-active="true"]')
    activeOption?.scrollIntoView?.({ block: 'nearest' })
  }, [activeIndex, items.length, visible])

  if (!rendered) {
    return null
  }

  const displayItems = visible ? items : rendered.items
  const displayActiveIndex = visible ? activeIndex : rendered.activeIndex
  const closing = rendered.phase === 'closing'

  return (
    <div
      ref={listRef}
      id={POPUP_SEARCH_AUTOCOMPLETE_ID}
      className={listboxClass}
      role="listbox"
      aria-label="搜索语法补全"
      data-search-autocomplete-open={visible ? 'true' : 'false'}
      data-autocomplete-phase={rendered.phase}
      inert={closing || undefined}
      aria-hidden={closing || undefined}
    >
      <MenuHighlightTracker
        containerRef={listRef}
        selector='[role="option"][data-active="true"]'
        syncKey={`${displayActiveIndex}:${displayItems.length}`}
        className="curator-menu-highlight--active"
      />
      {displayItems.map((item, index) => {
        const active = index === displayActiveIndex
        const highlightTerms = item.highlightTerm ? [item.highlightTerm] : []
        return (
          <button
            key={item.id}
            id={getPopupSearchAutocompleteOptionId(index)}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={active}
            aria-setsize={displayItems.length}
            aria-posinset={index + 1}
            className={cx(optionBaseClass, active && optionActiveClass)}
            data-active={active ? 'true' : undefined}
            data-autocomplete-value={item.insertValue}
            onPointerDown={(event) => event.preventDefault()}
            onPointerMove={(event) => {
              if (!closing && !active && (event.movementX || event.movementY)) {
                onActiveIndexChange(index)
              }
            }}
            onClick={() => { if (!closing) onSelect(item) }}
          >
            <Icon
              name={item.icon}
              size={13}
              className={cx(iconClass, active && iconActiveClass)}
              aria-hidden="true"
            />
            <span className={labelGroupClass}>
              <span className={labelTextClass}>
                <HighlightedText terms={highlightTerms} text={item.label} />
              </span>
              {item.alias ? (
                <span className={aliasTextClass}>
                  <HighlightedText terms={highlightTerms} text={item.alias} />
                </span>
              ) : null}
            </span>
            {typeof item.count === 'number' ? (
              <span className={countClass}>{item.count}</span>
            ) : <span />}
          </button>
        )
      })}
    </div>
  )
}
