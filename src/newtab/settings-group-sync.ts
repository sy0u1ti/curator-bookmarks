export type SettingsDrawerSection = 'source' | 'appearance' | 'search' | 'advanced'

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
  if (section === 'glass') return 'appearance'
  return section === 'appearance' ||
    section === 'search' ||
    section === 'advanced'
    ? section
    : 'source'
}
