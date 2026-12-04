export type NewTabModuleSettingKey = 'clock'

export interface NewTabModuleSettings {
  version: 2
  clock: boolean
}

export interface NewTabModuleSettingRow {
  key: NewTabModuleSettingKey
  label: string
  description: string
  enabled: boolean
}

export const DEFAULT_NEW_TAB_MODULE_SETTINGS: NewTabModuleSettings = {
  version: 2,
  clock: false
}

export const NEW_TAB_MODULE_SETTING_LABELS: Record<NewTabModuleSettingKey, string> = {
  clock: '极简时钟'
}

export const NEW_TAB_MODULE_SETTING_KEYS: readonly NewTabModuleSettingKey[] = ['clock']

function readBooleanSetting(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

export function normalizeNewTabModuleSettings(rawSettings: unknown): NewTabModuleSettings {
  const source =
    rawSettings && typeof rawSettings === 'object' && !Array.isArray(rawSettings)
      ? (rawSettings as Record<string, unknown>)
      : {}
  return {
    version: 2,
    clock: readBooleanSetting(source.clock, false)
  }
}

export function getVisibleNewTabModules(rawSettings: unknown): NewTabModuleSettingKey[] {
  const settings = normalizeNewTabModuleSettings(rawSettings)
  return settings.clock ? ['clock'] : []
}

export function getNewTabUtilityModulesSignature(rawSettings: unknown): string {
  const settings = normalizeNewTabModuleSettings(rawSettings)
  return settings.clock ? 'clock' : ''
}

export function buildNewTabModuleSettingRows(rawSettings: unknown): NewTabModuleSettingRow[] {
  const settings = normalizeNewTabModuleSettings(rawSettings)
  return [
    {
      key: 'clock',
      label: NEW_TAB_MODULE_SETTING_LABELS.clock,
      description: '在搜索栏上方显示一行极简时间与问候。',
      enabled: settings.clock
    }
  ]
}
