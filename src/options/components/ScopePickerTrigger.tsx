import { Button } from '../../ui/base/Button'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import {
  OPTION_GROUP_CLASS,
  OPTION_COPY_CLASS,
  OPTION_COPY_TITLE_CLASS,
  OPTION_ROW_CLASS,
  SCOPE_PICKER_LABEL_CLASS,
  SCOPE_PICKER_TRIGGER_CLASS
} from './option-layout-classes.js'
import { handleScopePickerTriggerOpen } from '../options-controller'
import {
  formatPickerTriggerSelectedAria,
  T06_PICKER_TRIGGER_ARIA
} from './folder-picker-a11y.js'
import { useOptionsFocusTargetRef } from './options-focus-target-store.js'
import { useScopePickerTrigger } from './scope-picker-store.js'
import type { ScopePickerSource } from './scope-picker-types.js'

const sourceLabels: Record<ScopePickerSource, string> = {
  availability: '检测范围',
  history: '历史范围'
}

export function ScopePickerTrigger({
  source
}: {
  source: ScopePickerSource
}) {
  return (
    <div className={OPTION_GROUP_CLASS}>
      <div className={OPTION_ROW_CLASS}>
        <div className={OPTION_COPY_CLASS}>
          <strong className={OPTION_COPY_TITLE_CLASS}>{sourceLabels[source]}</strong>
        </div>
        <ScopePickerTriggerButton source={source} />
      </div>
    </div>
  )
}

export function ScopePickerTriggerButton({
  className = '',
  source
}: {
  className?: string
  source: ScopePickerSource
}) {
  const state = useScopePickerTrigger(source)
  const prefix = source === 'availability' ? 'availability' : 'history'
  const triggerRef = useOptionsFocusTargetRef<HTMLButtonElement>(`${prefix}-scope-trigger`)
  const hasSelectedFolder = Boolean(state.label && state.label !== '全部书签')
  const ariaLabel = hasSelectedFolder
    ? formatPickerTriggerSelectedAria(state.label)
    : T06_PICKER_TRIGGER_ARIA

  return (
    <Button
      ref={triggerRef}
      data-scope-picker-trigger={source}
      className={[SCOPE_PICKER_TRIGGER_CLASS, className].filter(Boolean).join(' ')}
      type="button"
      aria-label={ariaLabel}
      aria-describedby={state.countLabel ? `${prefix}-scope-count` : undefined}
      title={state.label}
      disabled={state.disabled}
      focusableWhenDisabled={state.disabled}
      onClick={() => handleScopePickerTriggerOpen(source)}
      unstyled
    >
      <span className={SCOPE_PICKER_LABEL_CLASS}>{state.label}</span>
      {state.countLabel ? <span id={`${prefix}-scope-count`} className="shrink-0 text-xs font-medium text-ds-text-secondary tabular-nums"><RollingNumber text={state.countLabel} /></span> : null}
    </Button>
  )
}
