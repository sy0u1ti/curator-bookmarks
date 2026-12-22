import { AiProviderCard } from '../../ui/ai/AiProviderCard'
import { Button } from '../../ui/base/Button'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { StatusPill, type StatusPillTone } from '../../ui/base/StatusPill'
import { Icon } from '../../ui/icons/Icon'
import { handleShortcutAction } from '../options-controller'
import {
  AI_SETTINGS_BODY_CLASS,
  AI_SETTINGS_CARD_CLASS,
  AI_SETTINGS_FOOTER_CLASS,
  AI_SETTINGS_HEADER_CLASS,
  AI_SETTINGS_READY_BODY_CLASS,
  AI_SETTINGS_SUBTITLE_CLASS,
  AI_SETTINGS_TITLE_CLASS
} from './ai-settings-card-classes.js'
import { ShortcutList } from './ShortcutList.js'
import { useShortcutControlsState } from './shortcut-store.js'

const SHORTCUT_STATUS_RESERVE = ['读取中…', '读取失败', '已同步'] as const
const SHORTCUT_ACTIONS_CLASS =
  `${AI_SETTINGS_FOOTER_CLASS} max-[760px]:flex-col max-[760px]:items-stretch`
const SHORTCUT_ACTION_BUTTON_CLASS = 'max-[760px]:w-full'
const SHORTCUT_DEFAULT_DETAIL = '快捷键在 Chrome 扩展设置中修改。'
const SHORTCUT_DETAIL_RESERVE = [SHORTCUT_DEFAULT_DETAIL, '快捷键未配置，可在 Chrome 扩展快捷键页设置。']
const shortcutTitle = <h2 className={AI_SETTINGS_TITLE_CLASS}>快捷键</h2>

export function ShortcutControls() {
  const state = useShortcutControlsState()
  const bodyError = state.list.kind === 'error'
  const rawTone = state.loading ? 'muted' : state.statusTone
  const resolvedTone: StatusPillTone =
    rawTone === 'danger' || rawTone === 'success' || rawTone === 'warning' || rawTone === 'neutral'
      ? rawTone
      : 'muted'

  return (
    <AiProviderCard
      id="settings-shortcuts"
      className={AI_SETTINGS_CARD_CLASS}
      title={shortcutTitle}
      description={
        <StatusMessage className={AI_SETTINGS_SUBTITLE_CLASS} reserve={SHORTCUT_DETAIL_RESERVE} tone={state.statusTone === 'danger' && !bodyError ? 'error' : 'neutral'}>
          {bodyError ? SHORTCUT_DEFAULT_DETAIL : state.detail || SHORTCUT_DEFAULT_DETAIL}
        </StatusMessage>
      }
      status={
        <StatusPill
          text={state.statusLabel}
          tone={resolvedTone}
          reserve={SHORTCUT_STATUS_RESERVE}
          hidden={bodyError}
        />
      }
      headerClassName={AI_SETTINGS_HEADER_CLASS}
      iconName={false}
      bodyClassName={`${AI_SETTINGS_BODY_CLASS} ${state.loading ? '' : AI_SETTINGS_READY_BODY_CLASS}`}
      aria-busy={state.loading ? 'true' : undefined}
    >
      <ShortcutList state={state.list} />
      <div className={SHORTCUT_ACTIONS_CLASS}>
        <Button
          className={SHORTCUT_ACTION_BUTTON_CLASS}
          size="sm"
          type="button"
          variant="secondary"
          aria-label="刷新扩展快捷键绑定状态"
          disabled={state.loading}
          focusableWhenDisabled={state.loading}
          onClick={() => handleShortcutAction('refresh')}
        >
          <Icon name="RefreshCw" size={14} className={state.loading ? 'animate-spin motion-reduce:animate-none' : undefined} aria-hidden="true" />
          刷新状态
        </Button>
        <Button
          className={SHORTCUT_ACTION_BUTTON_CLASS}
          size="sm"
          type="button"
          variant="primary"
          aria-label="打开 Chrome 扩展快捷键设置"
          onClick={() => handleShortcutAction('open-settings')}
        >
          <Icon name="ExternalLink" size={14} aria-hidden="true" />
          打开快捷键设置
        </Button>
      </div>
    </AiProviderCard>
  )
}
