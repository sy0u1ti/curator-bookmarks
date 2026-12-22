import { OPTIONS_REDUCED_MOTION_SURFACE_CLASS } from './options-motion-classes.js'
import { OPTION_SURFACE_CLASS } from './option-layout-classes.js'

export const AI_PROVIDER_CARD_CLASS =
  `options-interactive-surface mt-7 ${OPTION_SURFACE_CLASS} gap-0 p-6 text-ds-text-primary max-[760px]:mt-5 max-[760px]:p-4`

export const AI_PROVIDER_CARD_ATTENTION_CLASS = 'outline outline-1 outline-ds-border-hover outline-offset-2'

export const AI_PROVIDER_HEADER_CLASS =
  'flex items-start justify-between gap-3'

export const AI_PROVIDER_COPY_CLASS = 'min-w-0'

export const AI_PROVIDER_TITLE_CLASS =
  'm-0 text-[18px] font-semibold leading-[1.3] tracking-[-0.02em] text-ds-text-primary'

export const AI_PROVIDER_BODY_CLASS = 'mt-5 flex flex-col gap-4'

export const AI_PROVIDER_SUBTITLE_CLASS =
  'm-0 mt-1 text-[13px] leading-[1.55] text-ds-text-secondary'

export const AI_PROVIDER_STATUS_BADGE_CLASS =
  'inline-flex min-h-6 min-w-20 w-fit flex-none items-center justify-center whitespace-nowrap rounded-full border px-2.5 text-xs font-medium leading-none tracking-[0] transition-colors duration-ds-standard ease-ds-standard motion-reduce:transition-none'

export const AI_PROVIDER_STATUS_TONE_CLASS: Record<string, string> = {
  danger: 'border-ds-danger/35 bg-ds-danger-soft text-ds-danger-text',
  muted: 'border-ds-border-subtle bg-ds-surface-2 text-ds-text-secondary',
  success: 'border-ds-success/35 bg-ds-success-soft text-ds-success-text',
  warning: 'border-ds-warning/35 bg-ds-warning-soft text-ds-warning-text'
}

export const AI_PROVIDER_FIELD_CLASS = 'm-0 flex min-w-0 flex-col gap-2 border-0 p-0'

export const AI_PROVIDER_FIELD_LABEL_CLASS =
  'text-xs font-medium leading-[1.2] tracking-[0] text-ds-text-secondary'

export const AI_PROVIDER_INPUT_CLASS =
  'min-h-[40px] w-full rounded-ds-sm border border-ds-border bg-ds-app px-3.5 text-sm text-ds-text-primary shadow-[var(--ds-shadow-trough)] placeholder:text-ds-text-muted transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border-hover focus:border-ds-focus focus:bg-[var(--ds-input-focus-bg)]'

export const AI_PROVIDER_MODEL_FIELD_CLASS = 'flex min-w-0 flex-col gap-3'

export const AI_PROVIDER_MODEL_GROUP_CLASS =
  'ai-provider-model-group grid w-full grid-cols-[minmax(0,1fr)_auto] items-stretch gap-2 max-[520px]:grid-cols-1'

export const AI_PROVIDER_MODEL_SELECT_HOST_CLASS =
  'ai-provider-model-select-host min-w-0 w-full'

export const AI_PROVIDER_EFFORT_HOST_CLASS =
  'ai-provider-effort-host flex min-h-[42px] min-w-0 w-full items-center [&>*]:w-full'

export const AI_PROVIDER_HINTS_CLASS = 'flex min-w-0 flex-col gap-1.5'

export const AI_PROVIDER_SELECT_HOST_CLASS = 'min-w-0'

export const AI_PROVIDER_SELECT_ROOT_CLASS = 'w-full'

export const AI_PROVIDER_SELECT_TRIGGER_CLASS =
  'min-h-[40px] w-full rounded-ds-sm border-ds-border bg-ds-surface-2 px-3.5 text-ds-text-primary shadow-[var(--ds-shadow-control)] hover:border-ds-border-hover hover:bg-ds-surface-3 focus-visible:shadow-ds-focus'

export const AI_PROVIDER_FETCH_BUTTON_CLASS =
  'min-h-[40px] min-w-[116px] flex-none whitespace-nowrap px-3.5'

export const AI_PROVIDER_CHECK_CLASS =
  'inline-flex w-fit cursor-pointer items-center gap-2 text-xs text-ds-text-secondary'

export const AI_PROVIDER_CONNECTIVITY_CLASS =
  'relative m-0 pl-[18px] text-[13px] font-medium leading-[1.65] before:absolute before:left-0 before:top-[7px] before:size-2 before:rounded-full'

export const AI_PROVIDER_CONNECTIVITY_TONE_CLASS: Record<string, string> = {
  danger: 'text-ds-danger-text before:bg-ds-danger',
  muted: 'text-ds-text-muted before:bg-ds-text-disabled',
  success: 'text-ds-success-text before:bg-ds-success',
  warning: 'text-ds-warning-text before:bg-ds-warning'
}

export const AI_PROVIDER_ACTIONS_CLASS =
  'mt-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 border-t border-ds-border-subtle pt-5 max-[520px]:grid-cols-1'

export const AI_PROVIDER_ACTION_BUTTONS_CLASS =
  'ml-auto flex items-center justify-end gap-2.5'

export const AI_PROVIDER_SAVE_STATE_CLASS =
  'relative inline-flex min-h-[34px] items-center rounded-full pl-[18px] text-[13px] font-semibold before:absolute before:left-0 before:size-2 before:rounded-full'

export const AI_PROVIDER_SAVE_TONE_CLASS: Record<string, string> = {
  danger: 'text-ds-danger-text before:bg-ds-danger',
  muted: 'text-ds-text-muted before:bg-ds-text-disabled',
  success: 'text-ds-success-text before:bg-ds-success',
  warning: 'text-ds-warning-text before:bg-ds-warning'
}

export const AI_PROVIDER_FIELD_TIP_CLASS =
  'm-0 text-[13px] leading-[1.7] text-ds-text-muted'

export const AI_PROVIDER_ADVANCED_CLASS =
  'mt-0 pt-1'

export const AI_PROVIDER_ADVANCED_TRIGGER_CLASS =
  'ai-provider-advanced-trigger w-fit max-w-full data-[panel-open]:border-ds-border-hover data-[panel-open]:bg-ds-hover data-[panel-open]:text-ds-text-primary'

export const AI_PROVIDER_ADVANCED_PANEL_CLASS = 'mt-4 overflow-hidden'

export const AI_PROVIDER_GRID_CLASS =
  'grid grid-cols-2 items-start gap-3.5 max-[760px]:grid-cols-1'

export const AI_PROVIDER_MODEL_ROW_CLASS = `ai-provider-model-row ${AI_PROVIDER_GRID_CLASS}`

export const AI_PROVIDER_DIALOG_BACKDROP_CLASS =
  `options-modal-backdrop ai-provider-dialog-backdrop fixed inset-0 z-30 grid place-items-center bg-ds-overlay p-5 ${OPTIONS_REDUCED_MOTION_SURFACE_CLASS}`

export const AI_PROVIDER_DIALOG_CLASS =
  `options-modal-panel ai-provider-dialog-panel ds-modal-surface z-40 max-w-[520px] rounded-ds-workspace ds-inset-workspace text-ds-text-primary max-[640px]:rounded-ds-modal max-[640px]:ds-inset-card ${OPTIONS_REDUCED_MOTION_SURFACE_CLASS}`

export const AI_PROVIDER_DIALOG_EYEBROW_CLASS =
  'm-0 text-xs font-medium leading-4 text-ds-text-secondary'

export const AI_PROVIDER_DIALOG_TITLE_CLASS =
  'm-0 mt-2 text-[18px] font-semibold leading-6 text-ds-text-primary'

export const AI_PROVIDER_DIALOG_COPY_CLASS =
  'm-0 mt-3 text-sm leading-[1.7] text-ds-text-secondary'

export const AI_PROVIDER_DIALOG_FIELD_CLASS = 'mt-4 flex min-w-0 flex-col gap-2.5'

export const AI_PROVIDER_TEXTAREA_CLASS =
  'min-h-[132px] rounded-ds-sm border-ds-border bg-ds-page px-3.5 py-3 text-ds-text-primary placeholder:text-ds-text-muted transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border-hover focus:border-ds-focus focus:bg-ds-page'

export const AI_PROVIDER_DIALOG_HINT_CLASS =
  'm-0 mt-3.5 text-[13px] leading-[1.7] text-ds-text-secondary'

export const AI_PROVIDER_DIALOG_ACTIONS_CLASS =
  'mt-6 flex flex-wrap items-center justify-between gap-3 max-[640px]:flex-col-reverse max-[640px]:items-stretch'

export const AI_PROVIDER_DIALOG_CLOSE_CLASS =
  'inline-flex h-9 items-center justify-center gap-2 rounded-ds-sm border border-ds-border bg-ds-surface-2 px-3 text-sm font-medium leading-none text-ds-text-primary outline-none transition-colors hover:border-ds-border-hover hover:bg-ds-hover focus-visible:border-ds-border-hover focus-visible:bg-ds-hover focus-visible:shadow-ds-focus'

export const AI_CONFIG_LINK_CLASS =
  'inline-flex min-h-10 cursor-pointer appearance-none items-center justify-center rounded-ds-sm border px-4 text-xs font-medium leading-[1.2] no-underline transition-colors focus-visible:outline-none'

export const AI_CONFIG_LINK_DEFAULT_CLASS =
  'border-ds-border bg-ds-surface-2 text-ds-text-primary hover:border-ds-border-hover hover:bg-ds-hover focus-visible:border-ds-border-hover focus-visible:bg-ds-hover'

export function aiProviderToneClass(tone: string | undefined, classes: Record<string, string>) {
  return classes[tone || 'muted'] || classes.muted || ''
}
