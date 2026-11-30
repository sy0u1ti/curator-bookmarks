export const OPTION_SWITCH_WRAP_CLASS =
  'relative inline-block h-6 w-11 flex-none cursor-pointer has-[[data-disabled]]:cursor-default'

export const OPTION_SWITCH_CONTROL_CLASS =
  'options-switch-control absolute inset-0 rounded-full border border-ds-border bg-[var(--ds-switch-track-off)] shadow-[var(--ds-switch-track-shadow)] outline-none transition-[background-color,border-color,box-shadow,opacity] duration-ds-standard ease-ds-standard hover:border-ds-border-hover data-[checked]:border-ds-border-hover data-[checked]:bg-[var(--ds-switch-track-on)] data-[checked]:shadow-[var(--ds-switch-track-on-shadow)] data-[disabled]:opacity-40 focus-visible:shadow-ds-focus motion-reduce:duration-[80ms]'

export const OPTION_SWITCH_THUMB_CLASS =
  'options-switch-thumb absolute inset-y-0 left-[2px] my-auto size-[18px] rounded-full bg-[var(--ds-switch-thumb-off)] shadow-[var(--ds-switch-thumb-shadow)] data-[checked]:translate-x-[var(--toggle-travel)] data-[checked]:bg-[var(--ds-switch-thumb-on)] data-[checked]:shadow-[var(--ds-switch-thumb-on-shadow)] motion-reduce:transition-none'
