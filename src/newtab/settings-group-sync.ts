export type SettingsDrawerSection = 'source' | 'appearance' | 'search' | 'advanced'

export function normalizeSettingsDrawerSection(value: unknown): SettingsDrawerSection {
  const section = String(value || '')
  if (section === 'glass') return 'appearance'
  return section === 'appearance' ||
    section === 'search' ||
    section === 'advanced'
    ? section
    : 'source'
}
