import type { SearchWidgetNaturalButtonState } from '../newtab-search-widget-store'
import { cx } from '../../ui/base/utils'

export const SEARCH_SLOT_CLASS = 'newtab-search-slot relative z-[40] mt-[var(--search-offset-y)] h-[var(--search-height)] w-full max-w-[1229px] justify-self-center [--search-effective-width:var(--search-auto-width,min(max(var(--search-min-width),var(--search-width)),100%))] [--search-height:40px] [--search-control-size:clamp(calc(24px_+_mod(var(--search-height),2px)),calc(var(--search-height)_-_16px),calc(36px_-_mod(var(--search-height),2px)))] [--search-control-inset:calc((var(--search-height)_-_var(--search-control-size))/2)] [--search-radius:calc(var(--ds-radius-control)_+_var(--search-control-inset))] [--search-offset-y:0px] [--search-width:44vw]'
export const SEARCH_SLOT_PENDING_LAYOUT_CLASS = 'opacity-0 invisible pointer-events-none'
export const SEARCH_SHELL_CLASS = 'newtab-search-shell relative mx-auto w-[var(--search-effective-width)]'
export const SEARCH_FORM_CLASS = 'newtab-search group relative z-[1] flex h-[var(--search-height)] w-full items-center gap-2 border-0 bg-transparent py-0 pr-[var(--search-control-inset)] pl-4 outline-none'
export const SEARCH_FORM_PANEL_OPEN_CLASS = 'is-panel-open'
export const SEARCH_ICON_CLASS = 'newtab-search-icon pointer-events-none shrink-0 text-[var(--ui-text-primary)] transition-colors duration-[var(--ui-motion-fast)] ease-[var(--ui-ease-standard)] group-focus-within:text-[var(--ui-text-primary)] motion-reduce:transition-none'
export const SEARCH_INPUT_CLASS = 'newtab-search-input h-full min-w-0 flex-1 appearance-none rounded-none border-0 bg-transparent pl-1 pr-0.5 text-[15px] font-medium leading-normal text-[var(--ui-text-primary)] caret-[var(--curator-input-caret-color)] outline-0 placeholder:text-[var(--ui-text-tertiary)] [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:hidden [&::-webkit-search-decoration]:appearance-none'
export const SEARCH_SEPARATOR_CLASS = 'newtab-search-separator mx-px h-[min(22px,calc(var(--search-height)-12px))] w-px shrink-0 bg-[rgba(245,245,247,0.18)]'

const SEARCH_ICON_BUTTON_CLASS = 'curator-compact-hit-target inline-flex h-[var(--search-control-size)] min-h-0 w-[var(--search-control-size)] min-w-0 shrink-0 items-center justify-center rounded-[var(--ui-radius-control)] border-0 bg-transparent p-0 text-[var(--ui-text-secondary)] transition-[background-color,color,scale] duration-[var(--ui-motion-fast)] ease-[var(--ui-ease-standard)] hover:bg-[rgba(245,245,247,0.1)] hover:text-[var(--ui-text-primary)] focus-visible:bg-[rgba(245,245,247,0.1)] focus-visible:text-[var(--ui-text-primary)] focus-visible:[outline:2px_solid_var(--ui-focus-ring)] focus-visible:-outline-offset-1 active:scale-[var(--ui-press-scale)] disabled:cursor-default disabled:opacity-55 disabled:hover:bg-transparent disabled:hover:text-[var(--ui-text-secondary)] disabled:active:scale-100 motion-reduce:transition-colors motion-reduce:duration-[80ms] motion-reduce:active:scale-100'

export const SEARCH_CLEAR_BUTTON_CLASS = cx('newtab-search-clear', SEARCH_ICON_BUTTON_CLASS)
export const SEARCH_COMMAND_BUTTON_CLASS = cx('newtab-search-commands', SEARCH_ICON_BUTTON_CLASS)
export const SEARCH_SUBMIT_BUTTON_CLASS = cx('newtab-search-submit', SEARCH_ICON_BUTTON_CLASS)
export const SEARCH_SUBMIT_ICON_CLASS = 'newtab-search-submit-icon'

const SEARCH_CHIP_BUTTON_BASE_CLASS = 'newtab-search-chip-button inline-flex h-[var(--search-control-size)] min-h-0 w-auto max-w-none shrink-0 items-center justify-center gap-[5px] whitespace-nowrap rounded-[var(--ui-radius-control)] border border-transparent bg-transparent px-3 text-xs font-medium leading-none tracking-[0] text-[var(--ui-text-secondary)] transition-colors duration-[var(--ui-motion-fast)] ease-[var(--ui-ease-standard)] enabled:hover:text-[var(--ui-text-primary)] focus-visible:text-[var(--ui-text-primary)] focus-visible:[outline:3px_solid_var(--ui-focus-ring-soft)] focus-visible:outline-offset-0 motion-reduce:transition-none'
const SEARCH_NATURAL_ACTIVE_CLASS = 'text-[var(--ui-text-inverse)] enabled:hover:text-[var(--ui-text-inverse)] focus-visible:text-[var(--ui-text-inverse)]'
const SEARCH_NATURAL_FALLBACK_CLASS = 'text-[var(--ui-warning)] enabled:hover:text-[var(--ui-warning)] focus-visible:text-[var(--ui-warning)]'

export const SEARCH_NATURAL_PENDING_DOT_CLASS = 'newtab-search-natural-pending-dot h-1.5 w-1.5 rounded-full bg-current animate-[cb-search-pulse_1s_var(--ui-ease-standard)_infinite] motion-reduce:animate-none'

export const SEARCH_PANEL_CLASS = 'newtab-search-suggestions-panel relative z-[1] grid min-w-0 w-full'
export const SEARCH_CHIPS_CLASS = 'newtab-search-chips flex flex-wrap gap-[5px] px-1.5 py-0.5 empty:hidden'
export const SEARCH_SECTION_LABEL_CLASS = 'newtab-search-section-label px-2 pt-1 pb-0.5 text-[11px] font-medium tracking-[0.02em] leading-[1.3] text-[rgba(245,245,247,0.64)] empty:hidden'
export const SEARCH_SUGGESTIONS_CLASS = 'newtab-search-suggestions grid gap-1'
export const SEARCH_HINT_CLASS = 'newtab-search-hint min-w-0 px-2 py-1 text-[11px] font-normal leading-[1.4] text-[var(--ui-text-secondary)] [overflow-wrap:anywhere] empty:hidden'
const SEARCH_CHIP_CLASS = 'newtab-search-chip inline-flex h-[22px] min-h-[22px] shrink-0 max-w-[200px] items-center overflow-hidden text-ellipsis whitespace-nowrap rounded-[var(--ui-radius-pill)] border border-[var(--ui-divider)] bg-[var(--ui-surface-hover)] px-[7px] text-xs font-[680] leading-[1.2] text-[var(--ui-text-secondary)]'

const SEARCH_SUGGESTION_ACTIVE_CLASS = '[&.active]:bg-[var(--newtab-glass-slider-fill)] [&.active]:text-[var(--ui-text-primary)] [&.active]:shadow-[inset_0_0_0_1px_var(--newtab-glass-slider-fill)] [&.active:hover]:bg-[var(--newtab-glass-slider-fill)] [&.active:focus-visible]:bg-[var(--newtab-glass-slider-fill)] [&_.newtab-search-suggestion-mark]:border-[rgba(245,245,247,0.24)] [&_.newtab-search-suggestion-mark]:bg-[rgba(245,245,247,0.14)] [&_.newtab-search-suggestion-mark]:text-[rgba(245,245,247,0.96)] [&_.newtab-search-suggestion-meta]:text-[rgba(245,245,247,0.86)]'
const SEARCH_SUGGESTION_MARK_CLASS = 'newtab-search-suggestion-mark grid h-[30px] w-[30px] place-items-center rounded-ds-sm border border-[var(--ui-divider)] bg-[var(--ui-surface-pressed)] text-xs font-extrabold leading-none text-[var(--ui-text-primary)]'
const SEARCH_SUGGESTION_COMMAND_MARK_CLASS = 'bg-[rgba(189,243,202,0.16)] text-[rgba(189,243,202,0.94)]'
export const SEARCH_SUGGESTION_COPY_CLASS = 'newtab-search-suggestion-copy grid min-w-0 gap-[3px]'
export const SEARCH_SUGGESTION_TITLE_CLASS = 'overflow-hidden text-ellipsis whitespace-nowrap text-[13px] font-semibold leading-[1.25] text-[var(--ui-text-primary)]'
export const SEARCH_SUGGESTION_META_CLASS = 'newtab-search-suggestion-meta overflow-hidden text-ellipsis whitespace-nowrap text-xs font-normal leading-[1.25] text-[var(--ui-text-secondary)]'
export const SEARCH_WEB_HINT_CLASS = 'newtab-search-web-hint block min-h-[30px] w-full overflow-hidden text-ellipsis whitespace-nowrap rounded-[var(--ui-radius-control)] bg-[var(--ui-surface-hover)] px-2 py-1.5 text-left text-xs font-[620] leading-[1.25] text-[var(--ui-text-primary)] hover:bg-[var(--ui-surface-pressed)] hover:text-[var(--ui-text-primary)] focus-visible:bg-[var(--ui-surface-pressed)] focus-visible:text-[var(--ui-text-primary)] focus-visible:[outline:2px_solid_rgba(245,245,247,0.12)] focus-visible:-outline-offset-1'

export function getSearchNaturalButtonClass(state: SearchWidgetNaturalButtonState): string {
  return cx(
    'newtab-search-natural w-[52px] min-w-[52px] max-w-[52px] px-0',
    SEARCH_CHIP_BUTTON_BASE_CLASS,
    state.active && 'active',
    state.pending && 'pending',
    state.fallback && 'fallback',
    state.active && !state.fallback && SEARCH_NATURAL_ACTIVE_CLASS,
    state.fallback && SEARCH_NATURAL_FALLBACK_CLASS
  )
}

const SEARCH_CHIP_REMOVABLE_CLASS = 'group/chip cursor-pointer gap-1 pl-[7px] pr-[5px] outline-none transition-colors duration-[var(--ui-motion-fast)] ease-[var(--ui-ease-standard)] hover:border-[rgba(245,245,247,0.22)] hover:bg-[rgba(245,245,247,0.11)] hover:text-[var(--ui-text-primary)] focus-visible:border-[rgba(245,245,247,0.28)] focus-visible:bg-[rgba(245,245,247,0.12)] focus-visible:text-[var(--ui-text-primary)]'

export function getSearchChipClass(kind: string, value?: string, removable = false): string {
  return cx(
    SEARCH_CHIP_CLASS,
    removable && SEARCH_CHIP_REMOVABLE_CLASS,
    kind === 'exclude' && 'text-[var(--ui-danger)]',
    kind === 'has' && value === 'broken' && 'border-ds-danger/40 bg-ds-danger-soft text-ds-danger-text'
  )
}

export function getSearchSuggestionClass({
  active,
  command,
  compact = false
}: {
  active: boolean
  command: boolean
  compact?: boolean
}): string {
  return cx(
    compact
      ? 'newtab-search-suggestion newtab-search-suggestion-compact grid h-[30px] min-h-[30px] w-full cursor-pointer grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-2 rounded-[var(--ui-radius-control)] bg-transparent px-2 py-0 text-left text-xs leading-none text-[var(--ui-text-primary)] transition-[background-color,color] duration-[var(--ui-motion-fast)] ease-[var(--ui-ease-standard)] hover:bg-[var(--ui-surface-hover)] hover:text-[var(--ui-text-primary)] focus-visible:bg-[var(--ui-surface-hover)] focus-visible:text-[var(--ui-text-primary)] focus-visible:outline-none motion-reduce:transition-none'
      : 'newtab-search-suggestion grid min-h-11 w-full cursor-pointer grid-cols-[30px_minmax(0,1fr)] items-center gap-2.5 rounded-[var(--ui-radius-control)] bg-transparent px-2 py-1.5 text-left text-[var(--ui-text-primary)] transition-[background-color,color] duration-[var(--ui-motion-fast)] ease-[var(--ui-ease-standard)] hover:bg-[var(--ui-surface-hover)] hover:text-[var(--ui-text-primary)] focus-visible:bg-[var(--ui-surface-hover)] focus-visible:text-[var(--ui-text-primary)] focus-visible:outline-none motion-reduce:transition-none',
    command && 'command',
    active && 'active',
    active && SEARCH_SUGGESTION_ACTIVE_CLASS
  )
}

export function getSearchSuggestionMarkClass(command: boolean): string {
  return cx(SEARCH_SUGGESTION_MARK_CLASS, command && SEARCH_SUGGESTION_COMMAND_MARK_CLASS)
}
