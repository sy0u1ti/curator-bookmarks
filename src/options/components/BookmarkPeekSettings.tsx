import { AiProviderCard } from '../../ui/ai/AiProviderCard'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { SwitchControl } from '../../ui/base/Switch'
import {
  setBookmarkPeekEnabled,
  useBookmarkPeekEnabledState
} from '../../ui/components/bookmark-peek-enabled-store.js'
import {
  AI_SETTINGS_BODY_CLASS,
  AI_SETTINGS_COPY_CLASS,
  AI_SETTINGS_HEADER_CLASS,
  AI_SETTINGS_LOADING_SWITCH_CLASS,
  AI_SETTINGS_NARROW_CARD_CLASS,
  AI_SETTINGS_READY_BODY_CLASS,
  AI_SETTINGS_ROW_CLASS,
  AI_SETTINGS_ROW_TITLE_CLASS,
  AI_SETTINGS_SECONDARY_CLASS,
  AI_SETTINGS_SWITCH_CONTROL_CLASS,
  AI_SETTINGS_SWITCH_THUMB_CLASS,
  AI_SETTINGS_SWITCH_WRAP_CLASS,
  AI_SETTINGS_TITLE_CLASS
} from './ai-settings-card-classes.js'

const CARD_TITLE = <h2 className={AI_SETTINGS_TITLE_CLASS}>书签速览</h2>
const DESCRIPTION_ID = 'bookmark-peek-enabled-description'
const DEFAULT_COPY = '悬停书签或按 Alt+I 时显示信息预览卡片；在新标签页、弹窗与侧边栏同步生效。'
const STATUS_RESERVE = [DEFAULT_COPY, '书签速览设置读取失败。', '书签速览设置保存失败。']

export function BookmarkPeekSettings({ embedded = false }: { embedded?: boolean } = {}) {
  const state = useBookmarkPeekEnabledState()

  const row = (
      <div id="settings-bookmark-peek" className={AI_SETTINGS_ROW_CLASS} aria-busy={embedded && state.loading ? 'true' : undefined}>
        <span className={AI_SETTINGS_COPY_CLASS}>
          <strong className={AI_SETTINGS_ROW_TITLE_CLASS}>书签速览卡</strong>
          <StatusMessage
            id={DESCRIPTION_ID}
            className={AI_SETTINGS_SECONDARY_CLASS}
            reserve={STATUS_RESERVE}
            tone={state.error ? 'error' : 'neutral'}
          >
            {state.error || DEFAULT_COPY}
          </StatusMessage>
        </span>
        <span className={AI_SETTINGS_SWITCH_WRAP_CLASS}>
          {state.loading ? (
            <span className={AI_SETTINGS_LOADING_SWITCH_CLASS} aria-hidden="true" />
          ) : (
            <SwitchControl
              aria-label="书签速览卡"
              aria-describedby={DESCRIPTION_ID}
              checked={state.enabled}
              className={AI_SETTINGS_SWITCH_CONTROL_CLASS}
              disabled={state.saving}
              thumbClassName={AI_SETTINGS_SWITCH_THUMB_CLASS}
              onCheckedChange={(checked) => {
                void setBookmarkPeekEnabled(checked)
              }}
              unstyled
            />
          )}
        </span>
      </div>
  )

  if (embedded) return row

  return (
    <AiProviderCard
      className={AI_SETTINGS_NARROW_CARD_CLASS}
      title={CARD_TITLE}
      headerClassName={AI_SETTINGS_HEADER_CLASS}
      iconName={false}
      bodyClassName={`${AI_SETTINGS_BODY_CLASS} ${state.loading ? '' : AI_SETTINGS_READY_BODY_CLASS}`}
      aria-busy={state.loading ? 'true' : undefined}
    >
      {row}
    </AiProviderCard>
  )
}
