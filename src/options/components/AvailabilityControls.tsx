import { useEffect, useRef, useState } from 'react'
import { AVAILABILITY_NAVIGATION_CONCURRENCY_LIMIT } from '../../shared/messages.js'
import { Button } from '../../ui/base/Button'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { StatusPill, type StatusPillTone } from '../../ui/base/StatusPill'
import { Input } from '../../ui/base/Input'
import { Popover } from '../../ui/base/Popover'
import { Icon } from '../../ui/icons/Icon'
import { cx } from '../../ui/base/utils'
import { MotionDisclosure } from '../../ui/motion/MotionDisclosure'
import { TextSwap } from '../../ui/motion/TextSwap'
import {
  T11A_PERM_STATUS_GRANTED_ALL,
  T11A_PERM_STATUS_UNAVAILABLE,
  formatPartialPermissionStatus
} from '../sections/availability-permission-view.js'
import { ButtonBusyLoadingLabel } from './LoadingLabel.js'
import { handleAvailabilityControlsAction } from '../options-controller'
import { useAvailabilityControls } from './availability-controls-store.js'
import { RunActionSlot } from './RunActionSlot'
import {
  OPTION_RUN_ACTIONS_CLASS,
  OPTION_RUN_ACTION_BUTTON_CLASS,
  OPTION_RUN_CELL_CLASS,
  OPTION_RUN_CELL_TITLE_CLASS
} from './option-layout-classes.js'

const AVAILABILITY_PERMISSION_CARD_CLASS =
  OPTION_RUN_CELL_CLASS
const AVAILABILITY_PERMISSION_META_CLASS =
  'flex min-w-0 items-center justify-between gap-3'
const AVAILABILITY_PERMISSION_TITLE_CLASS = OPTION_RUN_CELL_TITLE_CLASS
const AVAILABILITY_PERMISSION_PURPOSE_CLASS =
  'mt-2 mb-0 min-w-0 [overflow-wrap:anywhere] text-[12.5px] leading-[1.58] text-ds-text-secondary'
const AVAILABILITY_PERMISSION_COPY_CLASS =
  'mt-2 mb-0 text-[12.5px] font-medium leading-[1.55] text-ds-text-primary'
const AVAILABILITY_PERMISSION_COPY_RESERVE = [
  '正在读取书签并准备校验。',
  '当前没有适合外部检测的书签。',
  T11A_PERM_STATUS_GRANTED_ALL,
  T11A_PERM_STATUS_UNAVAILABLE,
  formatPartialPermissionStatus(99, 99, 99)
]
const AVAILABILITY_REVOKE_ROW_CLASS = 'mt-2 min-w-0'
const AVAILABILITY_REVOKE_TRIGGER_CLASS = [
  'inline-flex items-center gap-1.5 rounded-ds-xs border-0 bg-transparent px-0 py-0.5',
  'text-xs font-medium leading-[1.4] text-ds-text-muted cursor-pointer',
  'transition-colors duration-ds-fast ease-ds-standard hover:text-ds-text-primary',
  'focus-visible:outline focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'
].join(' ')
const AVAILABILITY_REVOKE_CHEVRON_CLASS =
  'shrink-0 transition-transform duration-ds-fast ease-ds-standard motion-reduce:transition-none'
const AVAILABILITY_REVOKE_GUIDE_BODY_CLASS =
  'mt-2 rounded-ds-sm border border-ds-border-subtle bg-ds-app/75 px-3 py-2.5'
const AVAILABILITY_REVOKE_GUIDE_TEXT_CLASS =
  'm-0 min-w-0 [overflow-wrap:anywhere] text-xs leading-[1.6] text-ds-text-secondary'
const AVAILABILITY_SETTINGS_NOTE_RESERVE = ['超时或 HTTP 429 时会自动降速。']
const AVAILABILITY_CONTROLS_ACTIONS_CLASS =
  OPTION_RUN_ACTIONS_CLASS
const AVAILABILITY_BUTTON_MOBILE_FULL_CLASS = OPTION_RUN_ACTION_BUTTON_CLASS
const SETTINGS_ANCHOR_CLASS = 'relative w-full shrink-0'
const SETTINGS_POPOVER_CLASS =
  'w-[min(320px,calc(100vw_-_48px))]'
const SETTINGS_HEAD_CLASS = 'flex items-center justify-between gap-2.5'
const SETTINGS_TITLE_CLASS = 'text-sm font-bold text-ds-text-primary'
const SETTINGS_STATUS_BASE_CLASS =
  'min-w-11 text-right text-xs font-[650] leading-[1.4] text-ds-text-muted transition-colors duration-ds-standard ease-ds-standard motion-reduce:transition-none max-[760px]:text-left'
const SETTINGS_STATUS_TONE_CLASSES: Record<string, string> = {
  danger: 'text-ds-danger-text',
  muted: 'text-ds-text-muted',
  success: 'text-ds-success-text',
  warning: 'text-ds-warning-text'
}
const SETTINGS_FIELD_CLASS =
  'mt-3.5 grid grid-cols-[minmax(0,1fr)_96px] items-center gap-3 text-[13px] font-semibold text-ds-text-secondary max-[760px]:grid-cols-[minmax(0,1fr)]'
const SETTINGS_INPUT_CLASS =
  'w-full min-w-0 text-center font-semibold'
const SETTINGS_NOTE_CLASS = 'mb-0 mt-3 text-xs leading-[1.6] text-ds-text-muted'
const SETTINGS_ACTIONS_CLASS = 'mt-3.5 flex flex-wrap items-center justify-end gap-2.5'
const AVAILABILITY_ACTION_LABELS = [
  '开始检测全部书签',
  '开始检测当前范围',
  '重新检测全部书签',
  '重新检测当前范围',
  '正在准备检测…',
  '正在请求站点授权…',
  '正在重新测试…',
  '正在检测…',
  '正在保存检测结果…',
  '检测已暂停',
  '停止中…'
] as const
const AVAILABILITY_STOP_LABELS = ['停止本次检测', '停止中…'] as const

function BusyLabel({
  busy,
  label,
  reserveLabels
}: {
  busy: boolean
  label: string
  reserveLabels: readonly string[]
}) {
  return (
    <ButtonBusyLoadingLabel
      busy={busy}
      label={label}
      reserveLabels={reserveLabels}
      showLoader={false}
    />
  )
}

export function AvailabilityControls() {
  const state = useAvailabilityControls()
  const [revokeGuideOpen, setRevokeGuideOpen] = useState(false)
  const active = !state.pauseHidden || !state.stopHidden
  const concurrencyInputRef = useRef<HTMLInputElement | null>(null)
  const badgeTone: StatusPillTone =
    state.badgeTone === 'danger' || state.badgeTone === 'success' || state.badgeTone === 'warning'
      ? state.badgeTone
      : 'neutral'
  const permissionStatusTone =
    state.badgeTone === 'danger'
      ? 'error'
      : state.permissionStatusTone === 'success'
      ? 'success'
      : 'neutral'
  const settingsStatusClassName = cx(
    SETTINGS_STATUS_BASE_CLASS,
    SETTINGS_STATUS_TONE_CLASSES[state.settingsStatusTone] || SETTINGS_STATUS_TONE_CLASSES.muted
  )

  useEffect(() => {
    if (!state.settingsOpen) {
      return
    }

    window.setTimeout(() => {
      concurrencyInputRef.current?.focus()
      concurrencyInputRef.current?.select()
    }, 0)
  }, [state.settingsOpen])

  const updateDraft = (draft: Partial<typeof state.settingsDraft>) => {
    handleAvailabilityControlsAction({
      action: 'settings-draft-change',
      draft: {
        ...state.settingsDraft,
        ...draft
      }
    })
  }

  return (
    <>
      <div className={AVAILABILITY_PERMISSION_CARD_CLASS} data-availability-permission-card="true">
        <div className={AVAILABILITY_PERMISSION_META_CLASS}>
          <strong className={AVAILABILITY_PERMISSION_TITLE_CLASS}>{state.permissionTitle}</strong>
          <StatusPill
            text={state.badgeText}
            tone={badgeTone}
            data-availability-permission-badge="true"
          />
        </div>
        <p className={AVAILABILITY_PERMISSION_PURPOSE_CLASS} data-availability-permission-purpose="true">
          {state.permissionPurposeCopy}
        </p>
        <StatusMessage
          className={AVAILABILITY_PERMISSION_COPY_CLASS}
          data-availability-permission-status="true"
          reserve={AVAILABILITY_PERMISSION_COPY_RESERVE}
          tone={permissionStatusTone}
        >
          {state.permissionCopy}
        </StatusMessage>
        <div className={AVAILABILITY_REVOKE_ROW_CLASS}>
          <button
            type="button"
            className={AVAILABILITY_REVOKE_TRIGGER_CLASS}
            aria-expanded={revokeGuideOpen}
            aria-controls="availability-permission-revoke-guide"
            data-availability-revoke-trigger="true"
            onClick={() => setRevokeGuideOpen((open) => !open)}
          >
            <Icon name="CircleHelp" size={13} aria-hidden="true" />
            <span>{state.revokeGuideTrigger}</span>
            <Icon
              name="ArrowDown"
              size={12}
              aria-hidden="true"
              className={cx(AVAILABILITY_REVOKE_CHEVRON_CLASS, revokeGuideOpen && 'rotate-180')}
            />
          </button>
          <div id="availability-permission-revoke-guide">
            <MotionDisclosure open={revokeGuideOpen}>
              <div
                data-availability-revoke-guide="true"
                className={AVAILABILITY_REVOKE_GUIDE_BODY_CLASS}
              >
                <p className={AVAILABILITY_REVOKE_GUIDE_TEXT_CLASS}>{state.revokeGuideCopy}</p>
              </div>
            </MotionDisclosure>
          </div>
        </div>
      </div>

      <div className={AVAILABILITY_CONTROLS_ACTIONS_CLASS}>
        <div id="settings-availability" className={SETTINGS_ANCHOR_CLASS}>
          <Popover
            id="availability-settings-popover"
            align="end"
            collisionPadding={16}
            open={state.settingsOpen}
            onOpenChange={(open) => {
              handleAvailabilityControlsAction({ action: 'settings-open-change', open })
            }}
            popupClassName={SETTINGS_POPOVER_CLASS}
            side="bottom"
            sideOffset={10}
            trigger={
              <Button
                className="w-full border-ds-border bg-ds-surface-2 hover:border-ds-border-hover hover:bg-ds-surface-3"
                size="sm"
                type="button"
                variant="secondary"
                disabled={state.settingsDisabled}
                focusableWhenDisabled={state.settingsDisabled}
              >
                <Icon name="Settings" size={14} aria-hidden="true" />
                检测设置
              </Button>
            }
          >
            <div className={SETTINGS_HEAD_CLASS}>
              <strong className={SETTINGS_TITLE_CLASS}>检测设置</strong>
              <span
                className={settingsStatusClassName}
              >
                <TextSwap animate text={state.settingsStatus} />
              </span>
            </div>
            <label className={SETTINGS_FIELD_CLASS} htmlFor="availability-concurrency-input">
              <span>并发数</span>
              <Input
                id="availability-concurrency-input"
                ref={concurrencyInputRef}
                className={SETTINGS_INPUT_CLASS}
                size="sm"
                type="number"
                inputMode="numeric"
                min="1"
                max={AVAILABILITY_NAVIGATION_CONCURRENCY_LIMIT}
                step="1"
                disabled={state.settingsDisabled}
                value={state.settingsDraft.concurrency}
                onValueChange={(value) => {
                  updateDraft({ concurrency: value })
                }}
              />
            </label>
            <label className={SETTINGS_FIELD_CLASS} htmlFor="availability-timeout-input">
              <span>超时时长（秒）</span>
              <Input
                id="availability-timeout-input"
                className={SETTINGS_INPUT_CLASS}
                size="sm"
                type="number"
                inputMode="numeric"
                min="5"
                max="120"
                step="5"
                disabled={state.settingsDisabled}
                value={state.settingsDraft.navigationTimeoutSeconds}
                onValueChange={(value) => {
                  updateDraft({ navigationTimeoutSeconds: value })
                }}
              />
            </label>
            <StatusMessage className={SETTINGS_NOTE_CLASS} reserve={AVAILABILITY_SETTINGS_NOTE_RESERVE} tone={state.settingsError ? 'error' : 'neutral'}>
              {state.settingsError || '超时或 HTTP 429 时会自动降速。'}
            </StatusMessage>
            <div className={SETTINGS_ACTIONS_CLASS}>
              <Button
                className={AVAILABILITY_BUTTON_MOBILE_FULL_CLASS}
                size="sm"
                type="button"
                variant="secondary"
                disabled={state.settingsDisabled}
                focusableWhenDisabled={state.settingsDisabled}
                onClick={() => handleAvailabilityControlsAction({ action: 'settings-reset' })}
              >
                恢复默认
              </Button>
              <Button
                className={AVAILABILITY_BUTTON_MOBILE_FULL_CLASS}
                size="sm"
                type="button"
                variant="primary"
                disabled={state.settingsDisabled}
                focusableWhenDisabled={state.settingsDisabled}
                onClick={() => handleAvailabilityControlsAction({ action: 'settings-save' })}
              >
                保存设置
              </Button>
            </div>
          </Popover>
        </div>
        <RunActionSlot active={active} primary={<Button
          className={AVAILABILITY_BUTTON_MOBILE_FULL_CLASS}
          type="button"
          variant="primary"
          disabled={state.actionDisabled || active}
          tabIndex={active ? -1 : undefined}
          focusableWhenDisabled={state.actionDisabled}
          onClick={() => handleAvailabilityControlsAction({ action: 'start' })}
        >
          <BusyLabel
            busy={state.actionBusy}
            label={state.actionLabel}
            reserveLabels={AVAILABILITY_ACTION_LABELS}
          />
        </Button>}>
          <Button
            size="sm"
            type="button"
            variant="secondary"
            disabled={state.pauseDisabled || state.pauseHidden}
            focusableWhenDisabled={state.pauseDisabled}
            onClick={() => handleAvailabilityControlsAction({ action: 'pause-toggle' })}
          >
            <StableLabel text={state.pauseLabel} reserve={['继续检测', '暂停检测']} />
          </Button>
          <Button
            size="sm"
            type="button"
            variant="secondary"
            disabled={state.stopDisabled || state.stopHidden}
            focusableWhenDisabled={state.stopDisabled}
            onClick={() => handleAvailabilityControlsAction({ action: 'stop' })}
          >
            <BusyLabel
              busy={state.stopBusy}
              label={state.stopLabel}
              reserveLabels={AVAILABILITY_STOP_LABELS}
            />
          </Button>
        </RunActionSlot>
      </div>
    </>
  )
}
