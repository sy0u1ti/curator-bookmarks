import { cva } from 'class-variance-authority'
import { Icon } from '../../ui/icons/Icon'
import { dispatchPopupChromeAction, usePopupSearchChips } from '../popup-controller-store'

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

export function PopupSearchChips() {
  const chips = usePopupSearchChips()

  return (
    <div
      id="search-chips"
      className={CHIPS_CLASS}
      hidden={!chips.length}
      aria-label="当前搜索条件"
    >
      {chips.map((chip, index) => {
        const key = `${chip.kind}:${chip.label}:${index}`
        if (typeof chip.removeQuery === 'string') {
          const nextQuery = chip.removeQuery
          return (
            <button
              type="button"
              className={getSearchChipClassName(chip.kind, chip.value, true)}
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
                size={11}
                className="shrink-0 opacity-55 transition-opacity duration-ds-fast group-hover/chip:opacity-100 group-focus-visible/chip:opacity-100"
                aria-hidden="true"
              />
            </button>
          )
        }
        return (
          <span
            className={getSearchChipClassName(chip.kind, chip.value, false)}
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

function getSearchChipClassName(kind: string, value: string | undefined, removable: boolean) {
  return searchChipVariants({
    excluded: kind === 'exclude',
    danger: kind === 'has' && value === 'broken',
    removable
  })
}
