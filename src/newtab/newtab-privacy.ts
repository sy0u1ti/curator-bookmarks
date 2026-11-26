import { getLocalStorage, setLocalStorage } from '../shared/storage.js'
import { writeNewtabPrivacyLocalMirror } from '../shared/newtab-privacy-mirror.js'
import { NEW_TAB_MODULE_SETTING_KEYS, type NewTabModuleSettingKey } from './module-settings.js'

export const NEWTAB_PRIVACY_MODE_STORAGE_KEY = 'curatorBookmarkNewTabPrivacyMode'

const PUBLIC_NEWTAB_MODULES = new Set<string>(['clock', 'worldClock'])

export const PRIVACY_SENSITIVE_MODULES: ReadonlySet<NewTabModuleSettingKey> = new Set(
  NEW_TAB_MODULE_SETTING_KEYS.filter((moduleKey) => !PUBLIC_NEWTAB_MODULES.has(moduleKey))
)

export interface NewtabPrivacyLoadResult {
  enabled: boolean
  ok: boolean
  errorMessage: string
}

export interface NewtabPrivacySaveResult {
  enabled: boolean
  ok: boolean
  errorMessage: string
}

export function normalizeNewtabPrivacyMode(rawValue: unknown): boolean {
  if (typeof rawValue === 'boolean') {
    return rawValue
  }
  if (rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue)) {
    const record = rawValue as Record<string, unknown>
    return record.enabled === true
  }
  return false
}

export function isPrivacySensitiveNewTabModule(moduleKey: string): boolean {
  const normalizedKey = String(moduleKey || '').trim()
  if (!normalizedKey) {
    return true
  }
  return !PUBLIC_NEWTAB_MODULES.has(normalizedKey)
}

export async function loadNewtabPrivacyModeDetailed(): Promise<NewtabPrivacyLoadResult> {
  try {
    const stored = await getLocalStorage<Record<string, unknown>>(NEWTAB_PRIVACY_MODE_STORAGE_KEY)
    const enabled = normalizeNewtabPrivacyMode(stored?.[NEWTAB_PRIVACY_MODE_STORAGE_KEY])
    writeNewtabPrivacyLocalMirror(enabled)
    return {
      enabled,
      ok: true,
      errorMessage: ''
    }
  } catch (error) {
    return {
      enabled: false,
      ok: false,
      errorMessage: error instanceof Error ? error.message : '读取隐私护盾状态失败'
    }
  }
}

export async function saveNewtabPrivacyMode(nextEnabled: unknown): Promise<NewtabPrivacySaveResult> {
  const normalized = normalizeNewtabPrivacyMode(nextEnabled)
  try {
    await setLocalStorage({ [NEWTAB_PRIVACY_MODE_STORAGE_KEY]: normalized })
    writeNewtabPrivacyLocalMirror(normalized)
    return {
      enabled: normalized,
      ok: true,
      errorMessage: ''
    }
  } catch (error) {
    return {
      enabled: normalized,
      ok: false,
      errorMessage: error instanceof Error ? error.message : '保存隐私护盾状态失败'
    }
  }
}
