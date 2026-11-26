export type SettingsDrawerSection = 'source' | 'appearance' | 'glass' | 'search' | 'modules' | 'advanced'

export type SettingsGroupControlSyncAction =
  | 'folder'
  | 'background'
  | 'search'
  | 'modules'
  | 'general'
  | 'icon'
  | 'time'

export function normalizeSettingsDrawerSection(value: unknown): SettingsDrawerSection {
  const section = String(value || '')
  return section === 'appearance' ||
    section === 'glass' ||
    section === 'search' ||
    section === 'modules' ||
    section === 'advanced'
    ? section
    : 'source'
}

