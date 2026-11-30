import { useEffect, useState } from 'react'
import {
  BOOKMARK_BADGE_ENABLED_STORAGE_KEY,
  resolveBookmarkBadgeEnabled
} from '../../service-worker/tab-bookmark-badge.js'
import { getLocalStorage, setLocalStorage } from '../../shared/storage.js'
import { AiProviderCard } from '../../ui/ai/AiProviderCard'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { SwitchControl } from '../../ui/base/Switch'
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

interface BookmarkBadgeSettingsState {
  enabled: boolean
  error: string
  loading: boolean
  saving: boolean
}

const INITIAL_STATE: BookmarkBadgeSettingsState = {
  enabled: true,
  error: '',
  loading: true,
  saving: false
}

const CARD_TITLE = <h2 className={AI_SETTINGS_TITLE_CLASS}>浏览器栏</h2>
const DESCRIPTION_ID = 'bookmark-badge-enabled-description'
const DEFAULT_COPY = '访问已收藏网页时，在扩展图标上显示星标提醒。'
const STATUS_RESERVE = [DEFAULT_COPY, '角标设置读取失败。', '角标设置保存失败。']

export function BookmarkBadgeSettings({ embedded = false }: { embedded?: boolean } = {}) {
  const [state, setState] = useState<BookmarkBadgeSettingsState>(INITIAL_STATE)

  useEffect(() => {
    let active = true

    const applyStoredValue = (value: unknown) => {
      if (!active) return
      setState((previous) => ({
        ...previous,
        enabled: resolveBookmarkBadgeEnabled(value),
        loading: false
      }))
    }

    const hydrate = async () => {
      try {
        const stored = await getLocalStorage([BOOKMARK_BADGE_ENABLED_STORAGE_KEY])
        applyStoredValue(stored[BOOKMARK_BADGE_ENABLED_STORAGE_KEY])
      } catch {
        if (!active) return
        setState((previous) => ({
          ...previous,
          error: '角标设置读取失败。',
          loading: false
        }))
      }
    }

    const handleStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' || !(BOOKMARK_BADGE_ENABLED_STORAGE_KEY in changes)) return
      applyStoredValue(changes[BOOKMARK_BADGE_ENABLED_STORAGE_KEY].newValue)
    }

    void hydrate()
    const storageOnChanged =
      typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    storageOnChanged?.addListener(handleStorageChange)
    return () => {
      active = false
      storageOnChanged?.removeListener(handleStorageChange)
    }
  }, [])

  const updateBadgeEnabled = async (checked: boolean) => {
    if (state.loading || state.saving || checked === state.enabled) return
    const previous = state.enabled
    setState((current) => ({
      ...current,
      enabled: checked,
      error: '',
      saving: true
    }))

    try {
      await setLocalStorage({ [BOOKMARK_BADGE_ENABLED_STORAGE_KEY]: checked })
      setState((current) => ({ ...current, error: '', saving: false }))
    } catch {
      setState((current) => ({
        ...current,
        enabled: previous,
        error: '角标设置保存失败。',
        saving: false
      }))
    }
  }

  const row = (
      <div id="settings-bookmark-badge" className={AI_SETTINGS_ROW_CLASS} aria-busy={embedded && state.loading ? 'true' : undefined}>
        <span className={AI_SETTINGS_COPY_CLASS}>
          <strong className={AI_SETTINGS_ROW_TITLE_CLASS}>已收藏网页角标</strong>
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
              aria-label="已收藏网页角标"
              aria-describedby={DESCRIPTION_ID}
              checked={state.enabled}
              className={AI_SETTINGS_SWITCH_CONTROL_CLASS}
              disabled={state.saving}
              thumbClassName={AI_SETTINGS_SWITCH_THUMB_CLASS}
              onCheckedChange={updateBadgeEnabled}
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
