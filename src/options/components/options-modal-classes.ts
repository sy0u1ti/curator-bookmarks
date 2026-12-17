import { OPTIONS_REDUCED_MOTION_SURFACE_CLASS } from './options-motion-classes.js'

export const OPTIONS_MODAL_BACKDROP_CLASS =
  `options-modal-backdrop absolute inset-0 bg-ds-overlay ${OPTIONS_REDUCED_MOTION_SURFACE_CLASS}`

const OPTIONS_MODAL_PANEL_BASE_CLASS =
  `options-modal-panel ds-modal-surface pointer-events-auto relative z-10 w-full max-h-[calc(100dvh-32px)] overscroll-contain min-w-0 overflow-auto text-ds-text-primary outline-none ${OPTIONS_REDUCED_MOTION_SURFACE_CLASS}`

export const OPTIONS_MODAL_PANEL_CLASS =
  `${OPTIONS_MODAL_PANEL_BASE_CLASS} max-w-[420px] rounded-ds-modal ds-inset-card`

export const OPTIONS_MODAL_WIDE_PANEL_CLASS =
  `${OPTIONS_MODAL_PANEL_BASE_CLASS} options-modal-wide-panel max-w-[560px] rounded-ds-workspace ds-inset-workspace max-[640px]:rounded-ds-modal max-[640px]:ds-inset-card`

export const OPTIONS_MODAL_TITLE_CLASS =
  'm-0 text-[18px] font-semibold leading-6 text-ds-text-primary [overflow-wrap:anywhere]'

export const OPTIONS_MODAL_COPY_CLASS =
  'm-0 mt-3.5 text-sm leading-[1.75] text-ds-text-secondary [overflow-wrap:anywhere]'

export const OPTIONS_MODAL_COPY_GROUP_CLASS =
  'm-0 mt-3 grid gap-2 text-sm leading-6 text-ds-text-secondary [overflow-wrap:anywhere]'

export const OPTIONS_MODAL_ACTIONS_CLASS =
  'mt-4 flex flex-wrap items-center justify-end gap-2 max-[440px]:flex-col-reverse max-[440px]:items-stretch'

export const OPTIONS_MODAL_BUTTON_CLASS = 'min-h-9 px-3'

export const OPTIONS_MODAL_PRIMARY_BUTTON_CLASS =
  ''

export const OPTIONS_MODAL_DANGER_BUTTON_CLASS =
  ''

export const OPTIONS_MODAL_SEARCH_CLASS =
  'mt-3 flex items-center gap-2 rounded-t-ds-sm border border-ds-border-subtle bg-ds-app px-2.5 text-ds-text-muted transition-colors duration-ds-fast focus-within:border-ds-focus motion-reduce:transition-none'

export const OPTIONS_MODAL_SEARCH_LABEL_CLASS =
  'sr-only'

export const OPTIONS_MODAL_SEARCH_INPUT_CLASS =
  'folder-picker-search-input h-[38px] min-w-0 flex-1 border-0 bg-transparent text-sm text-ds-text-primary placeholder:text-ds-text-muted outline-none'

export const OPTIONS_MODAL_RESULTS_CLASS =
  'ds-scrollbar max-h-[360px] overflow-auto rounded-b-ds-sm border border-t-0 border-ds-border-subtle bg-ds-app p-1 [scrollbar-gutter:stable]'

export const FOLDER_PICKER_EMPTY_CLASS =
  'grid min-h-[92px] place-items-center rounded-ds-sm px-5 py-5 text-center text-sm leading-[1.6] text-ds-text-muted'

export const FOLDER_PICKER_TREE_ROW_CLASS =
  'relative grid min-h-10 grid-cols-[24px_minmax(0,1fr)] items-center gap-1'

export const FOLDER_PICKER_TOGGLE_CLASS =
  'folder-picker-toggle inline-flex h-8 min-h-8 w-6 min-w-6 items-center justify-center rounded-ds-sm border border-transparent bg-transparent text-ds-text-muted outline-none transition-[background-color,color,transform,scale,opacity] duration-ds-fast ease-ds-standard hover:bg-ds-text-primary/[0.055] hover:text-ds-text-primary focus-visible:bg-ds-text-primary/[0.055] focus-visible:text-ds-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1 active:scale-[var(--ds-press-scale)]'

export const FOLDER_PICKER_CARD_CLASS =
  'folder-picker-card grid min-h-10 w-full min-w-0 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-ds-sm border border-transparent bg-transparent px-2 py-1.5 text-left font-[inherit] leading-normal text-ds-text-primary shadow-none outline-none transition-[background-color,color] duration-ds-fast ease-ds-standard hover:bg-ds-text-primary/[0.055] active:bg-ds-active focus-visible:bg-ds-text-primary/[0.055] focus-visible:text-ds-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1 disabled:pointer-events-none disabled:opacity-50 data-[disabled]:pointer-events-none data-[disabled]:opacity-50'

export const FOLDER_PICKER_CARD_CURRENT_CLASS =
  'is-current [&.is-current]:bg-ds-selected'

export const FOLDER_PICKER_ICON_CLASS =
  'h-4 w-4 justify-self-center text-ds-text-muted'

export const FOLDER_PICKER_MAIN_CLASS =
  'grid min-w-0 max-w-full gap-px text-left leading-normal'

export const FOLDER_PICKER_TITLE_CLASS =
  'block min-w-0 max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-[13px] font-semibold leading-[1.3] text-ds-text-primary'

export const FOLDER_PICKER_DESCRIPTION_CLASS =
  'block min-w-0 max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-xs leading-tight text-ds-text-muted'

export const FOLDER_PICKER_META_CLASS =
  'flex shrink-0 items-center gap-1.5 pl-2'

export const FOLDER_PICKER_BADGE_CLASS =
  'whitespace-nowrap text-xs font-semibold leading-tight text-ds-text-secondary'

export const FOLDER_PICKER_BADGE_MUTED_CLASS =
  'text-ds-text-muted'

export const FOLDER_PICKER_CHECK_CLASS =
  'h-3.5 w-3.5 shrink-0 text-ds-text-primary'
