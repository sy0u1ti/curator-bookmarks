import { useLayoutEffect, useRef } from 'react'
import { HighlightedText } from '../../ui/base/HighlightedText'
import { Icon } from '../../ui/icons/Icon'
import { cx } from '../../ui/base/utils'
import type { SearchAutocompleteItem } from '../../shared/search-autocomplete'

export const POPUP_SEARCH_AUTOCOMPLETE_ID = 'popup-search-autocomplete'

export function getPopupSearchAutocompleteOptionId(index: number): string {
  return `${POPUP_SEARCH_AUTOCOMPLETE_ID}-option-${index}`
}

const listboxClass = [
  'popup-search-autocomplete absolute inset-x-0 top-[calc(100%+4px)] z-40 grid gap-0.5',
  'rounded-ds-md border border-ds-border bg-ds-surface-2 p-1 shadow-ds-popover'
].join(' ')

const optionBaseClass = [
  'grid h-[30px] min-h-[30px] w-full min-w-0 cursor-pointer grid-cols-[13px_minmax(0,1fr)_auto] items-center gap-2',
  'rounded-ds-sm border-0 bg-transparent px-2 text-left text-xs leading-none text-ds-text-secondary outline-none',
  'transition-colors duration-ds-fast ease-ds-standard',
  'hover:bg-ds-hover hover:text-ds-text-primary'
].join(' ')

const optionActiveClass = 'bg-ds-active text-ds-text-primary'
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

  useLayoutEffect(() => {
    const list = listRef.current
    const anchor = below ? document.getElementById(below) : null
    const parent = list?.offsetParent
    if (!visible || !list || !anchor || !(parent instanceof HTMLElement)) return
    const place = () => {
      const bottom = anchor.getBoundingClientRect().bottom
      if (bottom > 0) list.style.top = `${Math.round(bottom - parent.getBoundingClientRect().top + 4)}px`
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(parent)
    observer.observe(anchor)
    return () => observer.disconnect()
  }, [visible, below])

  if (!visible) {
    return null
  }

  return (
    <div
      ref={listRef}
      id={POPUP_SEARCH_AUTOCOMPLETE_ID}
      className={listboxClass}
      role="listbox"
      aria-label="搜索语法补全"
      data-search-autocomplete-open="true"
    >
      {items.map((item, index) => {
        const active = index === activeIndex
        const highlightTerms = item.highlightTerm ? [item.highlightTerm] : []
        return (
          <button
            key={item.id}
            id={getPopupSearchAutocompleteOptionId(index)}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={active}
            className={cx(optionBaseClass, active && optionActiveClass)}
            data-active={active ? 'true' : undefined}
            data-autocomplete-value={item.insertValue}
            onPointerDown={(event) => event.preventDefault()}
            onPointerMove={(event) => {
              if (!active && (event.movementX || event.movementY)) {
                onActiveIndexChange(index)
              }
            }}
            onClick={() => onSelect(item)}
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
