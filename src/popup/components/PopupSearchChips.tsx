import { useMemo, useRef, type ReactNode } from 'react'
import { cva } from 'class-variance-authority'
import { Icon } from '../../ui/icons/Icon'
import { useHorizontalRailOverflow } from '../../ui/motion/useHorizontalRailOverflow'
import { useListFlip } from '../../ui/motion/useListFlip'
import { dispatchPopupChromeAction, usePopupQuicklinkView, usePopupSearchChips } from '../popup-controller-store'

type SearchChipPlacement = 'row' | 'island'

const CHIPS_CLASS = 'flex shrink-0 flex-nowrap items-center gap-1.5'
const searchChipVariants = cva(
  't-badge-pop inline-flex h-6 min-h-6 shrink-0 items-center rounded-full border border-ds-border bg-ds-surface-1 px-2 text-xs font-semibold leading-none text-ds-text-secondary',
  {
    variants: {
      excluded: {
        false: null,
        true: 'text-ds-danger-text'
      },
      danger: {
        false: null,
        true: 'border-ds-danger/40 bg-ds-danger-soft text-ds-danger-text'
      },
      removable: {
        false: null,
        true: [
          'group/chip cursor-pointer gap-1 pl-2 pr-1.5 outline-none',
          'transition-colors duration-ds-fast ease-ds-standard',
          'hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary',
          'focus-visible:border-ds-border-hover focus-visible:bg-ds-hover focus-visible:text-ds-text-primary',
          'focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1'
        ].join(' ')
      }
    },
    defaultVariants: {
      excluded: false,
      danger: false,
      removable: false
    }
  }
)

const islandChipVariants = cva(
  't-badge-pop inline-flex h-7 min-h-7 shrink-0 items-center rounded-ds-sm bg-ds-surface-2 px-3 text-xs font-medium leading-none text-ds-text-primary',
  {
    variants: {
      excluded: {
        false: null,
        true: 'text-ds-danger-text'
      },
      danger: {
        false: null,
        true: 'bg-ds-danger-soft text-ds-danger-text'
      },
      removable: {
        false: null,
        true: [
          'group/chip cursor-pointer gap-1 pr-2 outline-none',
          'transition-colors duration-ds-fast ease-ds-standard',
          'hover:bg-ds-surface-3 focus-visible:bg-ds-surface-3',
          'focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1'
        ].join(' ')
      }
    },
    defaultVariants: {
      excluded: false,
      danger: false,
      removable: false
    }
  }
)

export function PopupSearchChips({ placement = 'row' }: { placement?: SearchChipPlacement }) {
  const chips = usePopupSearchChips()
  const chipsRef = useRef<HTMLDivElement | null>(null)
  const chipEntries = useMemo(() => {
    const seen = new Map<string, number>()
    return chips.map((chip) => {
      const base = `${chip.kind}:${chip.value || chip.label}`
      const occurrence = seen.get(base) ?? 0
      seen.set(base, occurrence + 1)
      return { chip, key: `${base}:${occurrence}` }
    })
  }, [chips])
  const chipsSignature = useMemo(
    () => chipEntries.map((entry) => entry.key).join('|'),
    [chipEntries]
  )

  useListFlip(chipsRef, {
    idAttribute: 'data-search-chip-key',
    itemSelector: '[data-search-chip-key]',
    signature: chipsSignature,
    disabled: chips.length === 0,
    duration: 200,
    keyboardDuration: 110,
    exitDuration: 90
  })

  return (
    <div
      ref={chipsRef}
      id="search-chips"
      className={CHIPS_CLASS}
      hidden={!chips.length}
      aria-label="当前搜索条件"
    >
      {chipEntries.map(({ chip, key }) => {
        if (typeof chip.removeQuery === 'string') {
          const nextQuery = chip.removeQuery
          return (
            <button
              type="button"
              className={getSearchChipClassName(placement, chip.kind, chip.value, true)}
              data-search-chip-key={key}
              data-search-chip-kind={chip.kind}
              data-search-chip-value={chip.value || undefined}
              data-search-chip-removable="true"
              aria-label={`移除筛选：${chip.label}`}
              title={`点击移除：${chip.label}`}
              onPointerDown={(event) => {
                if (event.pointerType !== 'touch') event.preventDefault()
              }}
              onClick={() => dispatchPopupChromeAction('apply-search-query', nextQuery)}
              key={key}
            >
              <span>{chip.label}</span>
              <Icon
                name="X"
                size={placement === 'island' ? 12 : 11}
                className="shrink-0 opacity-55 transition-opacity duration-ds-fast group-hover/chip:opacity-100 group-focus-visible/chip:opacity-100"
                aria-hidden="true"
              />
            </button>
          )
        }
        return (
          <span
            className={getSearchChipClassName(placement, chip.kind, chip.value, false)}
            data-search-chip-key={key}
            data-search-chip-kind={chip.kind}
            data-search-chip-value={chip.value || undefined}
            key={key}
          >
            {chip.label}
          </span>
        )
      })}
    </div>
  )
}

export function PopupSearchIsland({ status, accessory }: { status?: ReactNode; accessory?: ReactNode }) {
  const chips = usePopupSearchChips()
  const quicklinkOpen = Boolean(usePopupQuicklinkView())
  const railRef = useRef<HTMLDivElement | null>(null)
  useHorizontalRailOverflow(railRef, chips.map((chip) => chip.kind + ':' + chip.label).join('|'))

  return (
    <div className="popup-search-island">
      <span className="popup-activity-icon" aria-hidden="true">
        <Icon name="ListFilter" size={15} />
      </span>
      <div ref={railRef} className="popup-search-island-rail curator-scroll-rail-fade" inert={quicklinkOpen || undefined} aria-hidden={quicklinkOpen || undefined}>
        <PopupSearchChips placement="island" />
      </div>
      {status || accessory ? (
        <div className="popup-activity-actions">
          {status}
          {accessory}
        </div>
      ) : null}
    </div>
  )
}

function getSearchChipClassName(placement: SearchChipPlacement, kind: string, value: string | undefined, removable: boolean) {
  return (placement === 'island' ? islandChipVariants : searchChipVariants)({
    excluded: kind === 'exclude',
    danger: kind === 'has' && value === 'broken',
    removable
  })
}
