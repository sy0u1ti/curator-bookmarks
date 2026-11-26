export type NewTabModuleSettingKey =
  | 'clock'
  | 'spaces'
  | 'digest'
  | 'reminders'
  | 'rss'
  | 'focus'
  | 'countdown'
  | 'worldClock'
  | 'weather'
  | 'notes'
  | 'calculator'
  | 'quote'

export type NewTabDockModuleSettingKey = Exclude<NewTabModuleSettingKey, 'clock'>

export type NewTabWidgetZone = 'above' | 'below' | 'footer'

export const NEW_TAB_WIDGET_ZONES: readonly NewTabWidgetZone[] = ['above', 'below', 'footer']

export type NewTabWidgetPlacementMap = Record<NewTabDockModuleSettingKey, NewTabWidgetZone>

export type NewTabWidgetSize = 'sm' | 'md' | 'lg' | 'full'

export const NEW_TAB_WIDGET_SIZES: readonly NewTabWidgetSize[] = ['sm', 'md', 'lg', 'full']

export type NewTabWidgetSizeMap = Record<NewTabDockModuleSettingKey, NewTabWidgetSize>

export interface NewTabModuleSettings {
  version: 2
  clock: boolean
  spaces: boolean
  digest: boolean
  reminders: boolean
  rss: boolean
  focus: boolean
  countdown: boolean
  worldClock: boolean
  weather: boolean
  notes: boolean
  calculator: boolean
  quote: boolean
  order: NewTabModuleSettingKey[]
  placement: NewTabWidgetPlacementMap
  size: NewTabWidgetSizeMap
}

export interface NewTabModuleSettingRow {
  key: NewTabModuleSettingKey
  label: string
  description: string
  enabled: boolean
  zone?: NewTabWidgetZone
  size?: NewTabWidgetSize
}

export interface NewTabMigratedSubTabHints {
  spaces?: '__pinned__' | '__read_later__'
  digest?: 'inbox' | 'frequent'
  notes?: 'snippets'
  focus?: 'habits'
}

export const NEWTAB_CONSOLIDATED_SUB_TAB_STORAGE_KEYS = {
  spaces: 'curator:newtab:spaces-active-tab',
  digest: 'curator:newtab:digest-active-tab',
  focus: 'curator:newtab:focus-active-tab',
  notes: 'curator:newtab:notes-active-tab'
} as const

export type NewTabConsolidatedModuleKey = keyof typeof NEWTAB_CONSOLIDATED_SUB_TAB_STORAGE_KEYS

export function readPersistedModuleSubTab(module: NewTabConsolidatedModuleKey): string | null {
  if (typeof window === 'undefined') {
    return null
  }
  try {
    const value = window.localStorage.getItem(NEWTAB_CONSOLIDATED_SUB_TAB_STORAGE_KEYS[module])
    const trimmed = typeof value === 'string' ? value.trim() : ''
    return trimmed || null
  } catch {
    return null
  }
}

export function writePersistedModuleSubTab(
  module: NewTabConsolidatedModuleKey,
  tab: string
): void {
  if (typeof window === 'undefined') {
    return
  }
  try {
    window.localStorage.setItem(NEWTAB_CONSOLIDATED_SUB_TAB_STORAGE_KEYS[module], tab)
  } catch {
    // Ignore storage quota or private mode failures.
  }
}

export const DEFAULT_NEW_TAB_MODULE_PLACEMENT: NewTabWidgetPlacementMap = {
  spaces: 'below',
  digest: 'below',
  reminders: 'below',
  rss: 'below',
  focus: 'below',
  countdown: 'below',
  worldClock: 'below',
  weather: 'below',
  notes: 'below',
  calculator: 'below',
  quote: 'footer'
}

export const DEFAULT_NEW_TAB_MODULE_SIZE: NewTabWidgetSizeMap = {
  spaces: 'md',
  digest: 'md',
  reminders: 'sm',
  rss: 'md',
  focus: 'md',
  countdown: 'sm',
  worldClock: 'sm',
  weather: 'sm',
  notes: 'md',
  calculator: 'sm',
  quote: 'md'
}

export const DEFAULT_NEW_TAB_MODULE_SETTINGS: NewTabModuleSettings = {
  version: 2,
  clock: false,
  spaces: false,
  digest: false,
  reminders: false,
  rss: false,
  focus: false,
  countdown: false,
  worldClock: false,
  weather: false,
  notes: false,
  calculator: false,
  quote: false,
  order: [
    'clock',
    'spaces',
    'digest',
    'reminders',
    'rss',
    'focus',
    'countdown',
    'worldClock',
    'weather',
    'notes',
    'calculator',
    'quote'
  ],
  placement: { ...DEFAULT_NEW_TAB_MODULE_PLACEMENT },
  size: { ...DEFAULT_NEW_TAB_MODULE_SIZE }
}

export const NEW_TAB_MODULE_SETTING_LABELS: Record<NewTabModuleSettingKey, string> = {
  clock: '时钟与问候',
  spaces: '场景工作区',
  digest: '书签动态',
  reminders: '定时回看提醒',
  rss: '本地 RSS 订阅',
  focus: '专注与习惯',
  countdown: '倒计时与进度',
  worldClock: '世界时钟',
  weather: '天气与预报',
  notes: '便签与片段',
  calculator: '快捷计算与换算',
  quote: '每日一言与座右铭'
}

const MODULE_SETTING_KEYS: NewTabModuleSettingKey[] = [
  'clock',
  'spaces',
  'digest',
  'reminders',
  'rss',
  'focus',
  'countdown',
  'worldClock',
  'weather',
  'notes',
  'calculator',
  'quote'
]

export const NEW_TAB_MODULE_SETTING_KEYS: readonly NewTabModuleSettingKey[] = MODULE_SETTING_KEYS

export const NEW_TAB_DOCK_MODULE_KEYS: readonly NewTabDockModuleSettingKey[] = MODULE_SETTING_KEYS.filter(
  (moduleKey): moduleKey is NewTabDockModuleSettingKey => moduleKey !== 'clock'
)

const LEGACY_KEY_TO_CANONICAL: Record<string, NewTabModuleSettingKey> = {
  speedDial: 'spaces',
  readLater: 'spaces',
  rediscover: 'digest',
  inboxGlance: 'digest',
  frequentSites: 'digest',
  snippets: 'notes',
  habits: 'focus'
}

const LEGACY_PLACEMENT_FALLBACK_KEYS: Partial<Record<NewTabDockModuleSettingKey, readonly string[]>> = {
  spaces: ['readLater', 'speedDial'],
  digest: ['rediscover', 'inboxGlance', 'frequentSites'],
  notes: ['snippets'],
  focus: ['habits']
}

export function isNewTabWidgetZone(value: unknown): value is NewTabWidgetZone {
  return value === 'above' || value === 'below' || value === 'footer'
}

export function isNewTabWidgetSize(value: unknown): value is NewTabWidgetSize {
  return value === 'sm' || value === 'md' || value === 'lg' || value === 'full'
}

export function isNewTabDockModuleKey(value: unknown): value is NewTabDockModuleSettingKey {
  return typeof value === 'string' && (NEW_TAB_DOCK_MODULE_KEYS as readonly string[]).includes(value)
}

export function deriveInitialSubTabHintsFromRawModuleSettings(
  rawSettings: unknown
): NewTabMigratedSubTabHints {
  if (!rawSettings || typeof rawSettings !== 'object' || Array.isArray(rawSettings)) {
    return {}
  }
  const source = rawSettings as Record<string, unknown>
  if (source.version === 2) {
    return {}
  }
  const hints: NewTabMigratedSubTabHints = {}
  const hasSpaces = readBooleanSetting(source.spaces, false)
  const hasReadLater = readBooleanSetting(source.readLater, false)
  const hasSpeedDial = readLegacySpeedDialFlag(source)
  if (!hasSpaces) {
    if (hasReadLater && !hasSpeedDial) {
      hints.spaces = '__read_later__'
    } else if (hasSpeedDial) {
      hints.spaces = '__pinned__'
    }
  }

  const hasDigest = typeof source.digest === 'boolean'
    ? source.digest
    : readBooleanSetting(source.rediscover, false)
  const hasInbox = readBooleanSetting(source.inboxGlance, false)
  const hasFrequent = readBooleanSetting(source.frequentSites, false)
  if (!hasDigest) {
    if (hasInbox) {
      hints.digest = 'inbox'
    } else if (hasFrequent) {
      hints.digest = 'frequent'
    }
  }

  if (!readBooleanSetting(source.notes, false) && readBooleanSetting(source.snippets, false)) {
    hints.notes = 'snippets'
  }

  if (!readBooleanSetting(source.focus, false) && readBooleanSetting(source.habits, false)) {
    hints.focus = 'habits'
  }

  return hints
}

export function normalizeNewTabModuleSettings(rawSettings: unknown): NewTabModuleSettings {
  const hasStoredSettings = Boolean(
    rawSettings && typeof rawSettings === 'object' && !Array.isArray(rawSettings)
  )
  const source = hasStoredSettings
    ? rawSettings as Record<string, unknown>
    : {}
  const isV2 = source.version === 2

  const spacesEnabled = isV2
    ? readBooleanSetting(source.spaces, false)
    : (
      readBooleanSetting(source.spaces, false) ||
      readLegacySpeedDialFlag(source) ||
      readBooleanSetting(source.readLater, false)
    )

  const ownDigest = typeof source.digest === 'boolean'
    ? source.digest
    : readBooleanSetting(source.rediscover, false)
  const digestEnabled = isV2
    ? readBooleanSetting(source.digest, false)
    : (
      ownDigest ||
      readBooleanSetting(source.inboxGlance, false) ||
      readBooleanSetting(source.frequentSites, false)
    )

  const notesEnabled = isV2
    ? readBooleanSetting(source.notes, false)
    : (
      readBooleanSetting(source.notes, false) ||
      readBooleanSetting(source.snippets, false)
    )

  const focusEnabled = isV2
    ? readBooleanSetting(source.focus, false)
    : (
      readBooleanSetting(source.focus, false) ||
      readBooleanSetting(source.habits, false)
    )

  return {
    version: 2,
    clock: readBooleanSetting(source.clock, false),
    spaces: spacesEnabled,
    digest: digestEnabled,
    reminders: readBooleanSetting(source.reminders, false),
    rss: readBooleanSetting(source.rss, false),
    focus: focusEnabled,
    countdown: readBooleanSetting(source.countdown, false),
    worldClock: readBooleanSetting(source.worldClock, false),
    weather: readBooleanSetting(source.weather, false),
    notes: notesEnabled,
    calculator: readBooleanSetting(source.calculator, false),
    quote: readBooleanSetting(source.quote, false),
    order: normalizeModuleOrder(source.order, source),
    placement: normalizeModulePlacement(source.placement),
    size: normalizeModuleSize(source.size)
  }
}

export function getVisibleNewTabModules(rawSettings: unknown): NewTabModuleSettingKey[] {
  const settings = normalizeNewTabModuleSettings(rawSettings)
  return settings.order.filter((key) => settings[key])
}

export function getVisibleNewTabDockKeysByZone(
  rawSettings: unknown
): Record<NewTabWidgetZone, NewTabDockModuleSettingKey[]> {
  const settings = normalizeNewTabModuleSettings(rawSettings)
  const grouped: Record<NewTabWidgetZone, NewTabDockModuleSettingKey[]> = {
    above: [],
    below: [],
    footer: []
  }
  for (const key of settings.order) {
    if (key === 'clock' || !settings[key]) {
      continue
    }
    grouped[settings.placement[key]].push(key)
  }
  return grouped
}

export function hasVisibleNewTabDockModules(rawSettings: unknown): boolean {
  const settings = normalizeNewTabModuleSettings(rawSettings)
  return NEW_TAB_DOCK_MODULE_KEYS.some((moduleKey) => settings[moduleKey])
}

export function getNewTabUtilityModulesSignature(rawSettings: unknown): string {
  const settings = normalizeNewTabModuleSettings(rawSettings)
  const enabledUtilityKeys = MODULE_SETTING_KEYS.filter(
    (moduleKey) => settings[moduleKey]
  )
  const placementSig = NEW_TAB_DOCK_MODULE_KEYS
    .map((key) => `${key}:${settings.placement[key]}:${settings.size[key]}`)
    .join(',')
  return `${enabledUtilityKeys.join(',')};${settings.order.join(',')};${placementSig}`
}

export function buildNewTabModuleSettingRows(rawSettings: unknown): NewTabModuleSettingRow[] {
  const settings = normalizeNewTabModuleSettings(rawSettings)
  return settings.order.map((key) => ({
    key,
    label: NEW_TAB_MODULE_SETTING_LABELS[key],
    description: '',
    enabled: settings[key],
    ...(key !== 'clock' ? { zone: settings.placement[key], size: settings.size[key] } : {})
  }))
}

export function setNewTabModuleSize(
  rawSettings: unknown,
  moduleKey: NewTabDockModuleSettingKey,
  nextSize: NewTabWidgetSize
): NewTabWidgetSizeMap {
  const settings = normalizeNewTabModuleSettings(rawSettings)
  return {
    ...settings.size,
    [moduleKey]: nextSize
  }
}

export type NewTabModuleMoveDirection = 'up' | 'down'

export function moveNewTabDockModuleToZone(
  rawSettings: unknown,
  draggedKey: NewTabDockModuleSettingKey,
  targetZone: NewTabWidgetZone,
  targetIndexInZone: number
): {
  order: NewTabModuleSettingKey[]
  placement: NewTabWidgetPlacementMap
} {
  const settings = normalizeNewTabModuleSettings(rawSettings)
  const nextPlacement: NewTabWidgetPlacementMap = {
    ...settings.placement,
    [draggedKey]: targetZone
  }

  const siblingsInTarget = settings.order.filter(
    (key): key is NewTabDockModuleSettingKey =>
      key !== 'clock' &&
      key !== draggedKey &&
      settings[key] &&
      nextPlacement[key] === targetZone
  )

  const nextOrder = settings.order.filter((key) => key !== draggedKey)
  const clampedIndex = Math.max(0, Math.min(targetIndexInZone, siblingsInTarget.length))

  if (siblingsInTarget.length === 0) {
    const originalIndex = settings.order.indexOf(draggedKey)
    const insertIndex = originalIndex >= 0
      ? Math.min(originalIndex, nextOrder.length)
      : nextOrder.length
    nextOrder.splice(insertIndex, 0, draggedKey)
  } else if (clampedIndex === 0) {
    const anchorIndex = nextOrder.indexOf(siblingsInTarget[0])
    if (anchorIndex >= 0) {
      nextOrder.splice(anchorIndex, 0, draggedKey)
    } else {
      nextOrder.push(draggedKey)
    }
  } else {
    const prevSibling = siblingsInTarget[clampedIndex - 1]
    const anchorIndex = nextOrder.indexOf(prevSibling)
    if (anchorIndex >= 0) {
      nextOrder.splice(anchorIndex + 1, 0, draggedKey)
    } else {
      nextOrder.push(draggedKey)
    }
  }

  return {
    order: nextOrder,
    placement: nextPlacement
  }
}

export function moveEnabledNewTabDockModule(
  rawSettings: unknown,
  moduleKey: NewTabDockModuleSettingKey,
  direction: NewTabModuleMoveDirection
): NewTabModuleSettingKey[] {
  const settings = normalizeNewTabModuleSettings(rawSettings)
  const currentZone = settings.placement[moduleKey]
  const enabledDockKeys = settings.order.filter(
    (key): key is NewTabDockModuleSettingKey =>
      key !== 'clock' && settings[key] && settings.placement[key] === currentZone
  )
  const currentEnabledIndex = enabledDockKeys.indexOf(moduleKey)
  if (currentEnabledIndex < 0) {
    return [...settings.order]
  }
  const targetEnabledIndex =
    direction === 'up' ? currentEnabledIndex - 1 : currentEnabledIndex + 1
  if (targetEnabledIndex < 0 || targetEnabledIndex >= enabledDockKeys.length) {
    return [...settings.order]
  }
  const targetKey = enabledDockKeys[targetEnabledIndex]
  const nextOrder = [...settings.order]
  const fromOrderIndex = nextOrder.indexOf(moduleKey)
  const toOrderIndex = nextOrder.indexOf(targetKey)
  if (fromOrderIndex < 0 || toOrderIndex < 0) {
    return nextOrder
  }
  nextOrder[fromOrderIndex] = targetKey
  nextOrder[toOrderIndex] = moduleKey
  return nextOrder
}

export function moveNewTabDockModuleAcrossZone(
  rawSettings: unknown,
  moduleKey: NewTabDockModuleSettingKey,
  direction: 'up' | 'down'
): {
  order: NewTabModuleSettingKey[]
  placement: NewTabWidgetPlacementMap
  changed: boolean
  targetZone: NewTabWidgetZone
} {
  const settings = normalizeNewTabModuleSettings(rawSettings)
  const currentZone = settings.placement[moduleKey]
  const currentZoneIndex = NEW_TAB_WIDGET_ZONES.indexOf(currentZone)
  const nextZoneIndex = direction === 'up' ? currentZoneIndex - 1 : currentZoneIndex + 1
  if (nextZoneIndex < 0 || nextZoneIndex >= NEW_TAB_WIDGET_ZONES.length) {
    return {
      order: [...settings.order],
      placement: { ...settings.placement },
      changed: false,
      targetZone: currentZone
    }
  }
  const targetZone = NEW_TAB_WIDGET_ZONES[nextZoneIndex]
  const targetSiblingsCount = settings.order.filter(
    (key) => key !== 'clock' && key !== moduleKey && settings[key] && settings.placement[key] === targetZone
  ).length
  const moved = moveNewTabDockModuleToZone(settings, moduleKey, targetZone, targetSiblingsCount)
  return {
    order: moved.order,
    placement: moved.placement,
    changed: true,
    targetZone
  }
}

type NewTabModuleOrderMoveHandler = (
  moduleKey: NewTabDockModuleSettingKey,
  direction: NewTabModuleMoveDirection
) => void

type NewTabModuleZoneChangeHandler = (
  moduleKey: NewTabDockModuleSettingKey,
  targetZone: NewTabWidgetZone
) => void

type NewTabModuleSizeChangeHandler = (
  moduleKey: NewTabDockModuleSettingKey,
  nextSize: NewTabWidgetSize
) => void

let moduleOrderMoveHandler: NewTabModuleOrderMoveHandler = () => {}
let moduleZoneChangeHandler: NewTabModuleZoneChangeHandler = () => {}
let moduleSizeChangeHandler: NewTabModuleSizeChangeHandler = () => {}

export function registerNewtabModuleOrderMoveAction(
  handler: NewTabModuleOrderMoveHandler
): () => void {
  moduleOrderMoveHandler = handler
  return () => {
    if (moduleOrderMoveHandler === handler) {
      moduleOrderMoveHandler = () => {}
    }
  }
}

export function dispatchNewtabModuleOrderMove(
  moduleKey: NewTabDockModuleSettingKey,
  direction: NewTabModuleMoveDirection
): void {
  moduleOrderMoveHandler(moduleKey, direction)
}

export function registerNewtabModuleZoneChangeAction(
  handler: NewTabModuleZoneChangeHandler
): () => void {
  moduleZoneChangeHandler = handler
  return () => {
    if (moduleZoneChangeHandler === handler) {
      moduleZoneChangeHandler = () => {}
    }
  }
}

export function dispatchNewtabModuleZoneChange(
  moduleKey: NewTabDockModuleSettingKey,
  targetZone: NewTabWidgetZone
): void {
  moduleZoneChangeHandler(moduleKey, targetZone)
}

export function registerNewtabModuleSizeChangeAction(
  handler: NewTabModuleSizeChangeHandler
): () => void {
  moduleSizeChangeHandler = handler
  return () => {
    if (moduleSizeChangeHandler === handler) {
      moduleSizeChangeHandler = () => {}
    }
  }
}

export function dispatchNewtabModuleSizeChange(
  moduleKey: NewTabDockModuleSettingKey,
  nextSize: NewTabWidgetSize
): void {
  moduleSizeChangeHandler(moduleKey, nextSize)
}

function readBooleanSetting(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function readLegacySpeedDialFlag(source: Record<string, unknown>): boolean {
  if (source.version === 2) {
    return false
  }
  if (typeof source.speedDial === 'boolean') {
    return source.speedDial && readBooleanSetting(source.workspaces, true)
  }
  if (typeof source.workspaces === 'boolean') {
    return source.workspaces
  }
  return false
}

function normalizeModuleOrder(
  value: unknown,
  source: Record<string, unknown>
): NewTabModuleSettingKey[] {
  const order: NewTabModuleSettingKey[] = []
  const orderSet = new Set<NewTabModuleSettingKey>()
  if (Array.isArray(value)) {
    const explicitCanonical = new Set<NewTabModuleSettingKey>()
    for (const item of value) {
      if (isNewTabModuleSettingKey(item)) {
        explicitCanonical.add(item)
      }
    }
    const legacySpeedDialWasOn = readLegacySpeedDialFlag(source)
    for (const item of value) {
      if (typeof item !== 'string') {
        continue
      }
      if (item === 'speedDial' && explicitCanonical.has('spaces') && !legacySpeedDialWasOn) {
        continue
      }
      const mappedLegacy = LEGACY_KEY_TO_CANONICAL[item]
      if (mappedLegacy && explicitCanonical.has(mappedLegacy) && source[item] !== true) {
        continue
      }
      const mappedItem = mappedLegacy ?? item
      if (isNewTabModuleSettingKey(mappedItem) && !orderSet.has(mappedItem)) {
        order.push(mappedItem)
        orderSet.add(mappedItem)
      }
    }
  }

  for (const key of MODULE_SETTING_KEYS) {
    if (!orderSet.has(key)) {
      order.push(key)
      orderSet.add(key)
    }
  }
  return order
}

function normalizeModulePlacement(rawPlacement: unknown): NewTabWidgetPlacementMap {
  const source = rawPlacement && typeof rawPlacement === 'object' && !Array.isArray(rawPlacement)
    ? rawPlacement as Record<string, unknown>
    : {}
  const normalized: NewTabWidgetPlacementMap = { ...DEFAULT_NEW_TAB_MODULE_PLACEMENT }
  for (const key of NEW_TAB_DOCK_MODULE_KEYS) {
    const direct = source[key]
    if (isNewTabWidgetZone(direct)) {
      normalized[key] = direct
      continue
    }
    const legacyKeys = LEGACY_PLACEMENT_FALLBACK_KEYS[key]
    if (legacyKeys) {
      for (const legacyKey of legacyKeys) {
        const legacyZone = source[legacyKey]
        if (isNewTabWidgetZone(legacyZone)) {
          normalized[key] = legacyZone
          break
        }
      }
    }
  }
  return normalized
}

function normalizeModuleSize(rawSize: unknown): NewTabWidgetSizeMap {
  const source = rawSize && typeof rawSize === 'object' && !Array.isArray(rawSize)
    ? rawSize as Record<string, unknown>
    : {}
  const normalized: NewTabWidgetSizeMap = { ...DEFAULT_NEW_TAB_MODULE_SIZE }
  for (const key of NEW_TAB_DOCK_MODULE_KEYS) {
    const direct = source[key]
    if (isNewTabWidgetSize(direct)) {
      normalized[key] = direct
      continue
    }
    const legacyKeys = LEGACY_PLACEMENT_FALLBACK_KEYS[key]
    if (legacyKeys) {
      for (const legacyKey of legacyKeys) {
        const legacySize = source[legacyKey]
        if (isNewTabWidgetSize(legacySize)) {
          normalized[key] = legacySize
          break
        }
      }
    }
  }
  return normalized
}

function isNewTabModuleSettingKey(value: unknown): value is NewTabModuleSettingKey {
  return typeof value === 'string' && (MODULE_SETTING_KEYS as string[]).includes(value)
}
