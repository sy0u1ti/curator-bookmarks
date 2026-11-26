import { STORAGE_KEYS } from './constants.js'
import {
  BOOKMARK_REMINDERS_STORAGE_KEY,
  normalizeBookmarkRemindersState
} from './bookmark-reminders.js'
import {
  NEWTAB_CALCULATOR_STORAGE_KEY,
  normalizeNewtabCalculatorState
} from './newtab-calculator-core.js'
import { NEWTAB_QUOTE_STORAGE_KEY, normalizeNewtabQuoteState } from './newtab-quote-core.js'
import {
  NEWTAB_SNIPPETS_STORAGE_KEY,
  normalizeNewtabSnippetsState
} from './newtab-snippets-core.js'
import { normalizeReadLaterState, READ_LATER_STORAGE_KEY } from './read-later.js'
import { normalizeRssFeedsState, RSS_FEEDS_STORAGE_KEY } from './rss-feed.js'

// One field list owns export, restore and rollback coverage.
export const NEWTAB_BACKUP_FIELDS = {
  customIcons: STORAGE_KEYS.newTabCustomIcons,
  backgroundSettings: STORAGE_KEYS.newTabBackgroundSettings,
  searchSettings: STORAGE_KEYS.newTabSearchSettings,
  iconSettings: STORAGE_KEYS.newTabIconSettings,
  glassSettings: STORAGE_KEYS.newTabGlassSettings,
  generalSettings: STORAGE_KEYS.newTabGeneralSettings,
  folderSettings: STORAGE_KEYS.newTabFolderSettings,
  workspaceSettings: STORAGE_KEYS.newTabWorkspaceSettings,
  moduleSettings: STORAGE_KEYS.newTabModuleSettings,
  activity: STORAGE_KEYS.newTabActivity,
  customBangs: 'curatorNewtabCustomBangs',
  spaces: 'curatorNewtabSpaces',
  clockPrefs: 'curatorBookmarkNewTabClockPrefs',
  worldClock: 'curatorBookmarkNewTabWorldClock',
  notes: 'curatorBookmarkNewTabNotes',
  focus: 'curatorBookmarkNewTabFocus',
  countdown: 'curatorBookmarkNewTabCountdown',
  habits: 'curatorBookmarkNewTabHabits',
  ambientSoundPrefs: 'curatorNewtabAmbientSoundPrefs',
  weatherPrefs: 'curatorBookmarkNewTabWeatherPrefs',
  frequentSitesPrefs: 'curatorBookmarkNewTabFrequentSitesPrefs',
  readLaterQueue: READ_LATER_STORAGE_KEY,
  rssFeeds: RSS_FEEDS_STORAGE_KEY,
  bookmarkReminders: BOOKMARK_REMINDERS_STORAGE_KEY,
  snippetsState: NEWTAB_SNIPPETS_STORAGE_KEY,
  quoteState: NEWTAB_QUOTE_STORAGE_KEY,
  calculatorState: NEWTAB_CALCULATOR_STORAGE_KEY,
  privacyMode: 'curatorBookmarkNewTabPrivacyMode',
  wallpaperFavorites: 'curatorNewtabWallpaperFavorites',
  wallpaperDaily: 'curatorNewtabWallpaperDaily'
} as const

type NewTabBackupField = keyof typeof NEWTAB_BACKUP_FIELDS

const DANGEROUS_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const MAX_SANITIZE_DEPTH = 12
const MAX_URL_LENGTH = 2048
const MAX_CUSTOM_ICONS = 5000
const MAX_CUSTOM_ICON_DATA_LENGTH = 2 * 1024 * 1024
const ICON_REFERENCE_PATTERN = /^curator-icon:v1:[a-z0-9._:-]{1,128}$/i
const UNSAFE_URL_CONTROL_OR_SPACE_PATTERN = /[\u0000-\u001F\u007F\s]/
const HEX_COLOR_PATTERN = /^#[0-9a-f]{3,8}$/i
const SAFE_DENSITY_PATTERN = /^[a-z0-9_-]{1,32}$/i
const VALID_BANG_KEY_PATTERN = /^[a-z0-9]{1,12}$/
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

const VALID_BACKGROUND_TYPES = new Set(['image', 'video', 'urls', 'color', 'texture'])
const VALID_TEXTURE_PRESETS = new Set(['current', 'settle', 'curtain', 'sphere', 'watch', 'twist'])
const VALID_WALLPAPER_STYLES = new Set(['dim', 'gradient', 'frosted'])
const VALID_ICON_PRESETS = new Set(['compact', 'comfortable', 'spacious', 'custom'])
const VALID_ICON_LAYOUT_MODES = new Set(['auto', 'fixed'])
const VALID_BROWSE_MODES = new Set(['expanded', 'navigation'])
const VALID_MODULE_KEYS = new Set([
  'clock',
  'speedDial',
  'worldClock',
  'weather',
  'spaces',
  'notes',
  'focus',
  'countdown',
  'habits',
  'inboxGlance',
  'digest',
  'frequentSites',
  'readLater',
  'rss',
  'reminders',
  'snippets',
  'quote',
  'calculator',
  'rediscover'
])
const VALID_WIDGET_ZONES = new Set(['above', 'below', 'footer'])
const VALID_WIDGET_SIZES = new Set(['sm', 'md', 'lg', 'full'])
const VALID_AMBIENT_PRESETS = new Set(['rain', 'white', 'wind', 'deep'])
const VALID_WALLPAPER_LIVE_CATEGORIES = new Set([
  'featured',
  'bing',
  'spotlight',
  'anime-scenery',
  'anime-art',
  'anime-fantasy',
  'cosmos-nature'
])

const MAX_SELECTED_FOLDERS = 200
const MAX_WORKSPACES = 20
const MAX_WORKSPACE_PINNED_IDS = 16
const MAX_ACTIVITY_PINNED_IDS = 200
const MAX_ACTIVITY_RECORDS = 2000
const MAX_CUSTOM_BANGS = 30
const MAX_SPACES = 6
const MAX_SPACE_ITEMS = 16
const MAX_WORLD_CLOCKS = 4
const MAX_WORLD_CLOCK_WIDGET_CITIES = 8
const MAX_HIDDEN_FREQUENT_HOSTS = 60
const MAX_NOTES_LENGTH = 20000
const MAX_TODO_ITEMS = 60
const MAX_TODO_TEXT_LENGTH = 500
const MAX_COUNTDOWN_ITEMS = 20
const MAX_COUNTDOWN_TITLE_LENGTH = 40
const MAX_HABIT_ITEMS = 12
const MAX_HABIT_TITLE_LENGTH = 36
const MAX_HABIT_COMPLETED_DATES = 366
const MAX_FAVORITE_WALLPAPERS = 60

const GLASS_LIMITS: Record<string, readonly [number, number, number]> = {
  tint: [0, 60, 1],
  blur: [0, 12, 0.5],
  saturation: [0, 200, 1],
  brightness: [80, 120, 1],
  highlight: [0, 150, 1]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function stripDangerousKeys(value: unknown, depth = 0): unknown {
  if (depth >= MAX_SANITIZE_DEPTH || value === null || typeof value !== 'object') {
    return depth >= MAX_SANITIZE_DEPTH ? undefined : value
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripDangerousKeys(item, depth + 1))
  }
  const cleanObject: Record<string, unknown> = {}
  for (const [key, entryValue] of Object.entries(value as Record<string, unknown>)) {
    if (DANGEROUS_OBJECT_KEYS.has(key)) {
      continue
    }
    cleanObject[key] = stripDangerousKeys(entryValue, depth + 1)
  }
  return cleanObject
}

function readOwn(source: Record<string, unknown>, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined
}

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function clampNumber(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null
  }
  return Math.min(max, Math.max(min, value))
}

function clampInteger(value: unknown, min: number, max: number): number | null {
  const numeric = clampNumber(value, min, max)
  return numeric === null ? null : Math.round(numeric)
}

function normalizeSafeHttpUrl(rawValue: unknown): string {
  if (typeof rawValue !== 'string') {
    return ''
  }
  const trimmed = rawValue.trim()
  if (!trimmed || trimmed.length > MAX_URL_LENGTH || UNSAFE_URL_CONTROL_OR_SPACE_PATTERN.test(trimmed)) {
    return ''
  }
  try {
    const parsed = new URL(trimmed)
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      return ''
    }
    return parsed.href.length <= MAX_URL_LENGTH ? parsed.href : ''
  } catch {
    return ''
  }
}

function isSafeHttpsUrl(rawValue: unknown): boolean {
  if (typeof rawValue !== 'string') {
    return false
  }
  const trimmed = rawValue.trim()
  if (
    !trimmed ||
    trimmed.length > MAX_URL_LENGTH ||
    rawValue.length > MAX_URL_LENGTH ||
    UNSAFE_URL_CONTROL_OR_SPACE_PATTERN.test(trimmed)
  ) {
    return false
  }
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'https:' && parsed.hostname.length > 0
  } catch {
    return false
  }
}

function normalizeUniqueIdList(rawList: unknown, maxItems: number): string[] {
  if (!Array.isArray(rawList)) {
    return []
  }
  const result: string[] = []
  const seen = new Set<string>()
  for (const item of rawList) {
    if (typeof item !== 'string' && typeof item !== 'number') {
      continue
    }
    const cleaned = String(item).trim().slice(0, 128)
    if (!cleaned || seen.has(cleaned)) {
      continue
    }
    seen.add(cleaned)
    result.push(cleaned)
    if (result.length >= maxItems) {
      break
    }
  }
  return result
}

function normalizeIsoCalendarDate(rawValue: unknown): string {
  if (typeof rawValue !== 'string') {
    return ''
  }
  const trimmed = rawValue.trim()
  const match = ISO_DATE_PATTERN.exec(trimmed)
  if (!match) {
    return ''
  }
  const year = Number.parseInt(match[1], 10)
  const month = Number.parseInt(match[2], 10)
  const day = Number.parseInt(match[3], 10)
  if (year < 1900 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return ''
  }
  const utcDate = new Date(Date.UTC(year, month - 1, day))
  if (
    !Number.isFinite(utcDate.getTime()) ||
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    return ''
  }
  return trimmed
}

const backupCanonicalTimeZoneCache = new Map<string, string>()
const MAX_BACKUP_TIMEZONE_CACHE_SIZE = 512
const MAX_BACKUP_WORLD_CLOCK_SCAN_ITEMS = 64
const MAX_BACKUP_HIDDEN_HOST_SCAN_ITEMS = 256
const BACKUP_CONTROL_AND_ZERO_WIDTH_PATTERN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g

function canonicalizeBackupIanaTimeZone(rawTimeZone: unknown): string {
  if (typeof rawTimeZone !== 'string') {
    return ''
  }
  const trimmed = rawTimeZone.trim()
  if (!trimmed || trimmed !== rawTimeZone || trimmed.length > 80) {
    return ''
  }
  const cached = backupCanonicalTimeZoneCache.get(trimmed)
  if (cached !== undefined) {
    return cached
  }
  try {
    const resolved =
      new Intl.DateTimeFormat('en-US', { timeZone: trimmed }).resolvedOptions().timeZone || trimmed
    if (backupCanonicalTimeZoneCache.size < MAX_BACKUP_TIMEZONE_CACHE_SIZE) {
      backupCanonicalTimeZoneCache.set(trimmed, resolved)
      if (resolved !== trimmed && backupCanonicalTimeZoneCache.size < MAX_BACKUP_TIMEZONE_CACHE_SIZE) {
        backupCanonicalTimeZoneCache.set(resolved, resolved)
      }
    }
    return resolved
  } catch {
    return ''
  }
}

function sanitizeBackupWorldClockLabel(rawValue: unknown, maxLength: number): string {
  if (typeof rawValue !== 'string') {
    return ''
  }
  return rawValue
    .replace(BACKUP_CONTROL_AND_ZERO_WIDTH_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
}

function normalizeCustomIconsField(value: unknown): Record<string, string> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized: Record<string, string> = {}
  let count = 0
  for (const [key, iconData] of Object.entries(value)) {
    if (DANGEROUS_OBJECT_KEYS.has(key)) {
      continue
    }
    const cleanedKey = key.trim().slice(0, 128)
    if (!cleanedKey || typeof iconData !== 'string' || iconData.length > MAX_CUSTOM_ICON_DATA_LENGTH) {
      continue
    }
    const isReference = ICON_REFERENCE_PATTERN.test(iconData)
    const lowerData = iconData.slice(0, 32).toLowerCase()
    const isSafeDataImage = lowerData.startsWith('data:image/') && !lowerData.startsWith('data:image/svg+xml')
    if (!isReference && !isSafeDataImage) {
      continue
    }
    normalized[cleanedKey] = iconData
    count += 1
    if (count >= MAX_CUSTOM_ICONS) {
      break
    }
  }
  return normalized
}

function normalizeBackgroundSettingsField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized: Record<string, unknown> = {}
  const rawType = readOwn(value, 'type')
  if (typeof rawType === 'string' && VALID_BACKGROUND_TYPES.has(rawType)) {
    normalized.type = rawType
  }
  const rawColor = readOwn(value, 'color')
  if (typeof rawColor === 'string' && HEX_COLOR_PATTERN.test(rawColor.trim())) {
    normalized.color = rawColor.trim()
  }
  const rawImageName = readOwn(value, 'imageName')
  if (typeof rawImageName === 'string') {
    normalized.imageName = rawImageName.trim().slice(0, 200)
  }
  const rawVideoName = readOwn(value, 'videoName')
  if (typeof rawVideoName === 'string') {
    normalized.videoName = rawVideoName.trim().slice(0, 200)
  }
  const rawUrl = readOwn(value, 'url')
  if (typeof rawUrl === 'string') {
    const trimmedUrl = rawUrl.trim()
    if (!trimmedUrl) {
      normalized.url = ''
    } else {
      const safeUrl = normalizeSafeHttpUrl(trimmedUrl)
      if (safeUrl) {
        normalized.url = safeUrl
      }
    }
  }
  const rawTexturePreset = readOwn(value, 'texturePreset')
  if (typeof rawTexturePreset === 'string' && VALID_TEXTURE_PRESETS.has(rawTexturePreset)) {
    normalized.texturePreset = rawTexturePreset
  }
  const textureIntensity = parseFiniteNumber(readOwn(value, 'textureIntensity'))
  if (textureIntensity !== null) {
    normalized.textureIntensity = Math.round(Math.min(100, Math.max(0, textureIntensity)))
  }
  const rawTextureMotion = readOwn(value, 'textureMotion')
  if (typeof rawTextureMotion === 'boolean') {
    normalized.textureMotion = rawTextureMotion
  }
  const rawWallpaperEnabled = readOwn(value, 'wallpaperEnabled')
  if (typeof rawWallpaperEnabled === 'boolean') {
    normalized.wallpaperEnabled = rawWallpaperEnabled
  }
  const rawWallpaperStyle = readOwn(value, 'wallpaperStyle')
  if (typeof rawWallpaperStyle === 'string') {
    if (VALID_WALLPAPER_STYLES.has(rawWallpaperStyle)) {
      normalized.wallpaperStyle = rawWallpaperStyle
    } else if (rawWallpaperStyle === 'dark' || rawWallpaperStyle === 'light') {
      normalized.wallpaperStyle = 'gradient'
    } else if (rawWallpaperStyle === 'grain' || rawWallpaperStyle === 'noise') {
      normalized.wallpaperStyle = 'dim'
    }
  }
  const wallpaperDim = parseFiniteNumber(readOwn(value, 'wallpaperDim'))
  if (wallpaperDim !== null) {
    normalized.wallpaperDim = Math.round(Math.min(100, Math.max(0, wallpaperDim)))
  }
  const wallpaperBlur = parseFiniteNumber(readOwn(value, 'wallpaperBlur'))
  if (wallpaperBlur !== null) {
    normalized.wallpaperBlur = Math.round(Math.min(32, Math.max(0, wallpaperBlur)))
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

function normalizeSearchSettingsField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized: Record<string, unknown> = {}
  for (const booleanKey of [
    'enabled',
    'webSearchEnabled',
    'openInNewTab',
    'naturalSearchEnabled',
    'naturalSearchAiConfigured',
    'autoVerticalCenter'
  ]) {
    const rawFlag = readOwn(value, booleanKey)
    if (typeof rawFlag === 'boolean') {
      normalized[booleanKey] = rawFlag
    }
  }
  const rawPlaceholder = readOwn(value, 'placeholder')
  if (typeof rawPlaceholder === 'string') {
    normalized.placeholder = rawPlaceholder.trim().slice(0, 120)
  }
  const width = clampNumber(readOwn(value, 'width'), 16, 72)
  if (width !== null) {
    normalized.width = width
  }
  const rawHeight = parseFiniteNumber(readOwn(value, 'height'))
  if (rawHeight !== null) {
    const clampedHeight = Math.max(36, Math.min(56, rawHeight))
    const steppedHeight = Math.round((clampedHeight - 36) / 2) * 2 + 36
    normalized.height = Math.max(36, Math.min(56, steppedHeight))
  }
  const offsetY = clampNumber(readOwn(value, 'offsetY'), -240, 240)
  if (offsetY !== null) {
    normalized.offsetY = offsetY
  }
  const background = clampNumber(readOwn(value, 'background'), 0, 92)
  if (background !== null) {
    normalized.background = background
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

function normalizeIconSettingsField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized: Record<string, unknown> = {}
  const bounds: Array<[string, number, number, boolean]> = [
    ['pageWidth', 16, 100, false],
    ['columnGap', 0, 100, false],
    ['rowGap', 0, 100, false],
    ['folderGap', 0, 120, false],
    ['tileWidth', 132, 260, false],
    ['iconShellSize', 24, 48, false],
    ['columns', 2, 8, true],
    ['titleLines', 1, 2, true]
  ]
  for (const [key, min, max, integerOnly] of bounds) {
    const clamped = integerOnly
      ? clampInteger(readOwn(value, key), min, max)
      : clampNumber(readOwn(value, key), min, max)
    if (clamped !== null) {
      normalized[key] = clamped
    }
  }
  const rawPreset = readOwn(value, 'preset')
  if (typeof rawPreset === 'string' && VALID_ICON_PRESETS.has(rawPreset)) {
    normalized.preset = rawPreset
  }
  const rawLayoutMode = readOwn(value, 'layoutMode')
  if (typeof rawLayoutMode === 'string' && VALID_ICON_LAYOUT_MODES.has(rawLayoutMode)) {
    normalized.layoutMode = rawLayoutMode
  }
  for (const booleanKey of ['showTitles', 'verticalCenter']) {
    const rawFlag = readOwn(value, booleanKey)
    if (typeof rawFlag === 'boolean') {
      normalized[booleanKey] = rawFlag
    }
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

function normalizeGlassSettingsField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized: Record<string, unknown> = {}
  for (const [key, [min, max, step]] of Object.entries(GLASS_LIMITS)) {
    const numeric = parseFiniteNumber(readOwn(value, key))
    if (numeric === null) {
      continue
    }
    normalized[key] = Number((Math.min(max, Math.max(min, Math.round(numeric / step) * step))).toFixed(4))
  }
  if (normalized.highlight === undefined) {
    const rawRim = parseFiniteNumber(readOwn(value, 'rim'))
    if (rawRim !== null) {
      const mappedHighlight = (rawRim / 0.3) * 100
      normalized.highlight = Number(Math.min(150, Math.max(0, Math.round(mappedHighlight))).toFixed(4))
    }
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

function normalizeGeneralSettingsField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized: Record<string, unknown> = {}
  for (const booleanKey of [
    'hideSettingsTrigger',
    'showQuickAccess',
    'showSourceNavigation',
    'openBookmarksInNewTab',
    'showFrequentBookmarks',
    'showRecentBookmarks'
  ]) {
    const rawFlag = readOwn(value, booleanKey)
    if (typeof rawFlag === 'boolean') {
      normalized[booleanKey] = rawFlag
    }
  }
  const rawDensity = readOwn(value, 'density')
  if (typeof rawDensity === 'string' && SAFE_DENSITY_PATTERN.test(rawDensity.trim())) {
    normalized.density = rawDensity.trim()
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

function normalizeFolderSettingsField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized: Record<string, unknown> = {}
  const rawSelectedIds = readOwn(value, 'selectedFolderIds')
  if (Array.isArray(rawSelectedIds)) {
    normalized.selectedFolderIds = normalizeUniqueIdList(rawSelectedIds, MAX_SELECTED_FOLDERS)
  }
  const rawHideFolderNames = readOwn(value, 'hideFolderNames')
  if (typeof rawHideFolderNames === 'boolean') {
    normalized.hideFolderNames = rawHideFolderNames
  }
  const rawBrowseMode = readOwn(value, 'browseMode')
  if (typeof rawBrowseMode === 'string' && VALID_BROWSE_MODES.has(rawBrowseMode)) {
    normalized.browseMode = rawBrowseMode
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

function normalizeWorkspaceSettingsField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized: Record<string, unknown> = {}
  const rawActiveId = readOwn(value, 'activeWorkspaceId')
  if (typeof rawActiveId === 'string' && rawActiveId.trim()) {
    normalized.activeWorkspaceId = rawActiveId.trim().slice(0, 128)
  }
  const rawWorkspaces = readOwn(value, 'workspaces')
  if (Array.isArray(rawWorkspaces)) {
    const workspaces: Array<Record<string, unknown>> = []
    const seenIds = new Set<string>()
    for (const rawWorkspace of rawWorkspaces) {
      if (!isPlainObject(rawWorkspace)) {
        continue
      }
      const rawId = readOwn(rawWorkspace, 'id')
      const id = typeof rawId === 'string' ? rawId.trim().slice(0, 128) : ''
      if (!id || seenIds.has(id)) {
        continue
      }
      seenIds.add(id)
      const entry: Record<string, unknown> = {
        id,
        pinnedIds: normalizeUniqueIdList(readOwn(rawWorkspace, 'pinnedIds'), MAX_WORKSPACE_PINNED_IDS)
      }
      const rawName = readOwn(rawWorkspace, 'name')
      if (typeof rawName === 'string' && rawName.trim()) {
        entry.name = rawName.trim().slice(0, 60)
      }
      const rawCreatedAt = readOwn(rawWorkspace, 'createdAt')
      if (typeof rawCreatedAt === 'number' && Number.isFinite(rawCreatedAt) && rawCreatedAt >= 0) {
        entry.createdAt = Math.floor(rawCreatedAt)
      }
      const rawUpdatedAt = readOwn(rawWorkspace, 'updatedAt')
      if (typeof rawUpdatedAt === 'number' && Number.isFinite(rawUpdatedAt) && rawUpdatedAt >= 0) {
        entry.updatedAt = Math.floor(rawUpdatedAt)
      }
      workspaces.push(entry)
      if (workspaces.length >= MAX_WORKSPACES) {
        break
      }
    }
    normalized.workspaces = workspaces
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

function normalizeModuleSettingsField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized: Record<string, unknown> = {}
  const rawVersion = readOwn(value, 'version')
  if (rawVersion === 1 || rawVersion === 2) {
    normalized.version = rawVersion
  }
  const booleanKeys =
    rawVersion === 2
      ? [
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
      : [
          'speedDial',
          'workspaces',
          'clock',
          'worldClock',
          'weather',
          'spaces',
          'notes',
          'focus',
          'countdown',
          'habits',
          'inboxGlance',
          'digest',
          'frequentSites',
          'readLater',
          'rss',
          'reminders',
          'snippets',
          'quote',
          'calculator',
          'rediscover'
        ]
  for (const booleanKey of booleanKeys) {
    const rawFlag = readOwn(value, booleanKey)
    if (typeof rawFlag === 'boolean') {
      normalized[booleanKey] = rawFlag
    }
  }
  const rawOrder = readOwn(value, 'order')
  if (Array.isArray(rawOrder)) {
    const order: string[] = []
    const seenKeys = new Set<string>()
    for (const key of rawOrder) {
      if (typeof key !== 'string' || !VALID_MODULE_KEYS.has(key) || seenKeys.has(key)) {
        continue
      }
      seenKeys.add(key)
      order.push(key)
    }
    if (order.length > 0) {
      normalized.order = order
    }
  }
  const rawPlacement = readOwn(value, 'placement')
  if (isPlainObject(rawPlacement)) {
    const placement: Record<string, string> = {}
    for (const key of VALID_MODULE_KEYS) {
      if (key === 'clock') {
        continue
      }
      const zone = readOwn(rawPlacement, key)
      if (typeof zone === 'string' && VALID_WIDGET_ZONES.has(zone)) {
        placement[key] = zone
      }
    }
    if (Object.keys(placement).length > 0) {
      normalized.placement = placement
    }
  }
  const rawSize = readOwn(value, 'size')
  if (isPlainObject(rawSize)) {
    const size: Record<string, string> = {}
    for (const key of VALID_MODULE_KEYS) {
      if (key === 'clock') {
        continue
      }
      const valueSize = readOwn(rawSize, key)
      if (typeof valueSize === 'string' && VALID_WIDGET_SIZES.has(valueSize)) {
        size[key] = valueSize
      }
    }
    if (Object.keys(size).length > 0) {
      normalized.size = size
    }
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

function normalizeActivityField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const rawPinnedIds = readOwn(value, 'pinnedIds')
  const rawRecords = readOwn(value, 'records')
  if (!Array.isArray(rawPinnedIds) && !isPlainObject(rawRecords)) {
    return null
  }
  const normalized: Record<string, unknown> = {}
  if (isPlainObject(rawRecords)) {
    const records: Record<string, Record<string, unknown>> = {}
    let count = 0
    for (const [entryKey, rawRecord] of Object.entries(rawRecords)) {
      if (DANGEROUS_OBJECT_KEYS.has(entryKey) || !isPlainObject(rawRecord)) {
        continue
      }
      const rawBookmarkId = readOwn(rawRecord, 'bookmarkId')
      const bookmarkId = (typeof rawBookmarkId === 'string' ? rawBookmarkId.trim() : entryKey.trim()).slice(0, 128)
      if (!bookmarkId) {
        continue
      }

      const record: Record<string, unknown> = { bookmarkId }
      let hasData = false

      if (Object.prototype.hasOwnProperty.call(rawRecord, 'url')) {
        const safeUrl = normalizeSafeHttpUrl(readOwn(rawRecord, 'url'))
        if (!safeUrl) {
          continue
        }
        record.url = safeUrl
        hasData = true
      }
      const rawTitle = readOwn(rawRecord, 'title')
      if (typeof rawTitle === 'string') {
        record.title = rawTitle.trim().slice(0, 160)
      }
      const rawOpenCount = readOwn(rawRecord, 'openCount')
      if (rawOpenCount !== undefined) {
        const openCount = clampInteger(rawOpenCount, 1, 9999)
        if (openCount === null) {
          continue
        }
        record.openCount = openCount
        hasData = true
      }
      const rawLastOpenedAt = readOwn(rawRecord, 'lastOpenedAt')
      if (typeof rawLastOpenedAt === 'number' && Number.isFinite(rawLastOpenedAt) && rawLastOpenedAt > 0) {
        record.lastOpenedAt = rawLastOpenedAt
        hasData = true
      }
      const rawFirstOpenedAt = readOwn(rawRecord, 'firstOpenedAt')
      if (typeof rawFirstOpenedAt === 'number' && Number.isFinite(rawFirstOpenedAt) && rawFirstOpenedAt > 0) {
        record.firstOpenedAt = rawFirstOpenedAt
      }

      if (!hasData) {
        continue
      }
      records[bookmarkId] = record
      count += 1
      if (count >= MAX_ACTIVITY_RECORDS) {
        break
      }
    }
    normalized.records = records
  }
  if (Array.isArray(rawPinnedIds)) {
    normalized.pinnedIds = normalizeUniqueIdList(rawPinnedIds, MAX_ACTIVITY_PINNED_IDS)
  }
  return normalized
}

function normalizeCustomBangUrlTemplate(rawTemplate: unknown): string {
  if (typeof rawTemplate !== 'string') {
    return ''
  }
  const trimmed = rawTemplate.trim()
  if (!trimmed || trimmed.length > MAX_URL_LENGTH || !/^https?:\/\//i.test(trimmed)) {
    return ''
  }
  if (UNSAFE_URL_CONTROL_OR_SPACE_PATTERN.test(trimmed.replaceAll('{q}', 'test'))) {
    return ''
  }
  try {
    const parsed = new URL(trimmed.replaceAll('{q}', 'test'))
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      return ''
    }
    const withQuery = trimmed.includes('{q}')
      ? trimmed
      : `${trimmed}${trimmed.includes('?') ? '&' : '?'}q={q}`
    return withQuery.length <= MAX_URL_LENGTH ? withQuery : ''
  } catch {
    return ''
  }
}

function normalizeCustomBangsField(value: unknown): Array<Record<string, unknown>> | null {
  if (!Array.isArray(value)) {
    return null
  }
  const normalized: Array<Record<string, unknown>> = []
  const seenKeys = new Set<string>()
  for (const rawItem of value) {
    if (!isPlainObject(rawItem)) {
      continue
    }
    const rawKey = readOwn(rawItem, 'key')
    const key = typeof rawKey === 'string'
      ? rawKey.trim().replace(/^!+/, '').toLowerCase()
      : ''
    if (!VALID_BANG_KEY_PATTERN.test(key) || seenKeys.has(key)) {
      continue
    }
    const urlTemplate = normalizeCustomBangUrlTemplate(readOwn(rawItem, 'urlTemplate'))
    if (!urlTemplate) {
      continue
    }
    const rawLabel = readOwn(rawItem, 'label')
    const label = (typeof rawLabel === 'string' ? rawLabel.trim().slice(0, 32) : '') || key.toUpperCase()
    seenKeys.add(key)
    normalized.push({ key, label, urlTemplate })
    if (normalized.length >= MAX_CUSTOM_BANGS) {
      break
    }
  }
  return normalized
}

function extractHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '')
  } catch {
    return ''
  }
}

function normalizeSpacesField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const rawSpaces = readOwn(value, 'spaces')
  if (!Array.isArray(rawSpaces)) {
    return null
  }
  const normalizedSpaces: Array<Record<string, unknown>> = []
  const seenSpaceIds = new Set<string>()

  for (let spaceIndex = 0; spaceIndex < rawSpaces.length; spaceIndex += 1) {
    if (normalizedSpaces.length >= MAX_SPACES) {
      break
    }
    const rawSpace = rawSpaces[spaceIndex]
    if (!isPlainObject(rawSpace)) {
      continue
    }
    const rawCreatedAt = readOwn(rawSpace, 'createdAt')
    const createdAt = typeof rawCreatedAt === 'number' && Number.isFinite(rawCreatedAt) && rawCreatedAt >= 0
      ? Math.floor(rawCreatedAt)
      : 0
    const rawUpdatedAt = readOwn(rawSpace, 'updatedAt')
    const updatedAt = typeof rawUpdatedAt === 'number' && Number.isFinite(rawUpdatedAt) && rawUpdatedAt >= 0
      ? Math.floor(rawUpdatedAt)
      : createdAt
    const rawId = readOwn(rawSpace, 'id')
    const trimmedId = typeof rawId === 'string' ? rawId.trim().slice(0, 128) : ''
    const resolvedId = trimmedId && !seenSpaceIds.has(trimmedId)
      ? trimmedId
      : `space-${createdAt || spaceIndex}-${spaceIndex + 1}`
    if (seenSpaceIds.has(resolvedId)) {
      continue
    }
    seenSpaceIds.add(resolvedId)

    const rawName = readOwn(rawSpace, 'name')
    const trimmedName = typeof rawName === 'string' ? rawName.trim().slice(0, 24) : ''
    const name = trimmedName || `场景 ${normalizedSpaces.length + 1}`

    const rawItems = readOwn(rawSpace, 'items')
    const items: Array<Record<string, unknown>> = []
    if (Array.isArray(rawItems)) {
      const seenUrls = new Set<string>()
      const seenItemIds = new Set<string>()
      for (let itemIndex = 0; itemIndex < rawItems.length; itemIndex += 1) {
        if (items.length >= MAX_SPACE_ITEMS) {
          break
        }
        const rawItem = rawItems[itemIndex]
        if (!isPlainObject(rawItem)) {
          continue
        }
        const safeUrl = normalizeSafeHttpUrl(readOwn(rawItem, 'url'))
        if (!safeUrl || seenUrls.has(safeUrl)) {
          continue
        }
        seenUrls.add(safeUrl)

        const rawAddedAt = readOwn(rawItem, 'addedAt')
        const addedAt = typeof rawAddedAt === 'number' && Number.isFinite(rawAddedAt) && rawAddedAt >= 0
          ? Math.floor(rawAddedAt)
          : 0
        const rawItemId = readOwn(rawItem, 'id')
        const trimmedItemId = typeof rawItemId === 'string' ? rawItemId.trim().slice(0, 128) : ''
        const resolvedItemId = trimmedItemId && !seenItemIds.has(trimmedItemId)
          ? trimmedItemId
          : `space-item-${addedAt || itemIndex}-${itemIndex + 1}`
        if (seenItemIds.has(resolvedItemId)) {
          continue
        }
        seenItemIds.add(resolvedItemId)

        const rawTitle = readOwn(rawItem, 'title')
        const trimmedTitle = typeof rawTitle === 'string' ? rawTitle.trim().slice(0, 120) : ''
        const title = trimmedTitle || extractHostname(safeUrl) || safeUrl

        items.push({
          id: resolvedItemId,
          title,
          url: safeUrl,
          addedAt
        })
      }
    }

    normalizedSpaces.push({
      id: resolvedId,
      name,
      items,
      createdAt,
      updatedAt
    })
  }

  if (normalizedSpaces.length === 0) {
    return null
  }

  const rawActiveId = readOwn(value, 'activeSpaceId')
  const requestedActiveId = typeof rawActiveId === 'string' ? rawActiveId.trim().slice(0, 128) : ''
  const activeSpaceId = normalizedSpaces.some((space) => space.id === requestedActiveId)
    ? requestedActiveId
    : String(normalizedSpaces[0].id)

  return {
    activeSpaceId,
    spaces: normalizedSpaces
  }
}

function normalizeClockPrefsField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized: Record<string, unknown> = {}
  for (const booleanKey of ['use24Hour', 'showSeconds', 'showGreeting', 'showLunar']) {
    const rawFlag = readOwn(value, booleanKey)
    if (typeof rawFlag === 'boolean') {
      normalized[booleanKey] = rawFlag
    }
  }
  const rawGreetingName = readOwn(value, 'greetingName')
  if (typeof rawGreetingName === 'string') {
    normalized.greetingName = rawGreetingName.replace(/\s+/g, ' ').trim().slice(0, 24)
  }
  const rawWorldClocks = readOwn(value, 'worldClocks')
  if (Array.isArray(rawWorldClocks)) {
    const worldClocks: Array<Record<string, unknown>> = []
    const seenIds = new Set<string>()
    const seenTimeZones = new Set<string>()
    for (const rawClock of rawWorldClocks.slice(0, MAX_BACKUP_WORLD_CLOCK_SCAN_ITEMS)) {
      if (!isPlainObject(rawClock)) {
        continue
      }
      const rawTimeZone = readOwn(rawClock, 'timeZone')
      const timeZone = canonicalizeBackupIanaTimeZone(rawTimeZone)
      if (!timeZone) {
        continue
      }
      const rawLabel = readOwn(rawClock, 'label')
      const label = sanitizeBackupWorldClockLabel(rawLabel, 32)
      if (!label) {
        continue
      }
      const rawId = readOwn(rawClock, 'id')
      const trimmedId = sanitizeBackupWorldClockLabel(rawId, 64)
      const id = trimmedId || timeZone.toLowerCase().replace(/[^a-z0-9]+/g, '-')
      const zoneKey = timeZone.toLowerCase()
      if (seenIds.has(id) || seenTimeZones.has(zoneKey)) {
        continue
      }
      seenIds.add(id)
      seenTimeZones.add(zoneKey)
      worldClocks.push({ id, label, timeZone })
      if (worldClocks.length >= MAX_WORLD_CLOCKS) {
        break
      }
    }
    normalized.worldClocks = worldClocks
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

function normalizeNotesField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized: Record<string, unknown> = {}
  const rawContent = readOwn(value, 'content')
  if (typeof rawContent === 'string') {
    normalized.content = rawContent.slice(0, MAX_NOTES_LENGTH)
  }
  const rawUpdatedAt = readOwn(value, 'updatedAt')
  if (typeof rawUpdatedAt === 'number' && Number.isFinite(rawUpdatedAt) && rawUpdatedAt >= 0) {
    normalized.updatedAt = Math.floor(rawUpdatedAt)
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

function normalizeFocusField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized: Record<string, unknown> = {}
  const rawItems = readOwn(value, 'items')
  if (Array.isArray(rawItems)) {
    const items: Array<Record<string, unknown>> = []
    const seenIds = new Set<string>()
    for (let itemIndex = 0; itemIndex < rawItems.length; itemIndex += 1) {
      if (items.length >= MAX_TODO_ITEMS) {
        break
      }
      const candidate = rawItems[itemIndex]
      if (!isPlainObject(candidate)) {
        continue
      }
      const rawText = readOwn(candidate, 'text')
      if (typeof rawText !== 'string') {
        continue
      }
      const trimmedText = rawText.trim().slice(0, MAX_TODO_TEXT_LENGTH)
      if (!trimmedText) {
        continue
      }
      const rawCreatedAt = readOwn(candidate, 'createdAt')
      const createdAt = typeof rawCreatedAt === 'number' && Number.isFinite(rawCreatedAt) && rawCreatedAt >= 0
        ? Math.floor(rawCreatedAt)
        : 0
      const rawId = readOwn(candidate, 'id')
      const trimmedId = typeof rawId === 'string' ? rawId.trim().slice(0, 128) : ''
      const resolvedId = trimmedId && !seenIds.has(trimmedId)
        ? trimmedId
        : `todo-${createdAt}-${itemIndex}`
      if (seenIds.has(resolvedId)) {
        continue
      }
      seenIds.add(resolvedId)
      items.push({
        id: resolvedId,
        text: trimmedText,
        done: Boolean(readOwn(candidate, 'done')),
        createdAt
      })
    }
    normalized.items = items
  }
  const focusMinutes = clampInteger(readOwn(value, 'focusMinutes'), 1, 180)
  if (focusMinutes !== null) {
    normalized.focusMinutes = focusMinutes
  }
  const breakMinutes = clampInteger(readOwn(value, 'breakMinutes'), 1, 60)
  if (breakMinutes !== null) {
    normalized.breakMinutes = breakMinutes
  }
  const rawTimer = readOwn(value, 'timer')
  if (isPlainObject(rawTimer)) {
    const rawPhase = readOwn(rawTimer, 'phase')
    const rawRunning = readOwn(rawTimer, 'running')
    const rawEndsAt = readOwn(rawTimer, 'endsAt')
    const rawRemainingSeconds = clampInteger(readOwn(rawTimer, 'remainingSeconds'), 0, 180 * 60)
    if (
      (rawPhase === 'focus' || rawPhase === 'break') &&
      typeof rawRunning === 'boolean' &&
      rawRemainingSeconds !== null
    ) {
      const endsAt = typeof rawEndsAt === 'number' && Number.isFinite(rawEndsAt) && rawEndsAt > 0
        ? Math.floor(rawEndsAt)
        : null
      normalized.timer = {
        phase: rawPhase,
        running: rawRunning && endsAt !== null,
        endsAt: rawRunning ? endsAt : null,
        remainingSeconds: rawRemainingSeconds
      }
    }
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

function normalizeCountdownField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized: Record<string, unknown> = {}
  const rawShowProgressBars = readOwn(value, 'showProgressBars')
  if (typeof rawShowProgressBars === 'boolean') {
    normalized.showProgressBars = rawShowProgressBars
  }
  const rawItems = readOwn(value, 'items')
  if (Array.isArray(rawItems)) {
    const items: Array<Record<string, unknown>> = []
    const seenIds = new Set<string>()
    let fallbackCounter = 1
    for (let itemIndex = 0; itemIndex < rawItems.length; itemIndex += 1) {
      if (items.length >= MAX_COUNTDOWN_ITEMS) {
        break
      }
      const candidate = rawItems[itemIndex]
      if (!isPlainObject(candidate)) {
        continue
      }
      const rawTitle = readOwn(candidate, 'title')
      const title = typeof rawTitle === 'string'
        ? rawTitle.trim().slice(0, MAX_COUNTDOWN_TITLE_LENGTH).trim()
        : ''
      if (!title) {
        continue
      }
      const targetDate = normalizeIsoCalendarDate(readOwn(candidate, 'targetDate'))
      if (!targetDate) {
        continue
      }
      const rawCreatedAt = readOwn(candidate, 'createdAt')
      const createdAt = typeof rawCreatedAt === 'number' && Number.isFinite(rawCreatedAt) && rawCreatedAt >= 0
        ? Math.floor(rawCreatedAt)
        : 0
      const rawId = readOwn(candidate, 'id')
      let resolvedId = typeof rawId === 'string' ? rawId.trim().slice(0, 128) : ''
      while (!resolvedId || seenIds.has(resolvedId)) {
        resolvedId = `countdown-${createdAt}-${fallbackCounter}`
        fallbackCounter += 1
      }
      seenIds.add(resolvedId)
      items.push({
        id: resolvedId,
        title,
        targetDate,
        repeatYearly: readOwn(candidate, 'repeatYearly') === true,
        pinned: readOwn(candidate, 'pinned') === true,
        createdAt
      })
    }
    normalized.items = items
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

function normalizeHabitsField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const rawItems = readOwn(value, 'items')
  if (!Array.isArray(rawItems)) {
    return null
  }
  const items: Array<Record<string, unknown>> = []
  const seenIds = new Set<string>()
  const seenTitleIndexByKey = new Map<string, number>()
  let fallbackCounter = 1
  for (let itemIndex = 0; itemIndex < rawItems.length; itemIndex += 1) {
    const candidate = rawItems[itemIndex]
    if (!isPlainObject(candidate)) {
      continue
    }
    const rawTitle = readOwn(candidate, 'title')
    const title = typeof rawTitle === 'string'
      ? rawTitle
        .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_HABIT_TITLE_LENGTH)
        .trim()
      : ''
    if (!title) {
      continue
    }
    const rawCreatedAt = readOwn(candidate, 'createdAt')
    const createdAt = typeof rawCreatedAt === 'number' && Number.isFinite(rawCreatedAt) && rawCreatedAt >= 0
      ? Math.floor(rawCreatedAt)
      : 0
    const rawDates = readOwn(candidate, 'completedDates')
    const uniqueDates = new Set<string>()
    if (Array.isArray(rawDates)) {
      for (const dateEntry of rawDates) {
        const validDate = normalizeIsoCalendarDate(dateEntry)
        if (!validDate) {
          continue
        }
        const year = Number.parseInt(validDate.slice(0, 4), 10)
        if (year >= 2000 && year <= 2199) {
          uniqueDates.add(validDate)
        }
      }
    }
    const titleKey = title.toLocaleLowerCase()
    const existingIndex = seenTitleIndexByKey.get(titleKey)
    if (existingIndex !== undefined) {
      const existing = items[existingIndex]
      const mergedDates = new Set<string>(
        Array.isArray(existing.completedDates) ? (existing.completedDates as string[]) : []
      )
      for (const dateEntry of uniqueDates) {
        mergedDates.add(dateEntry)
      }
      const mergedSorted = Array.from(mergedDates).sort()
      existing.completedDates = mergedSorted.length > MAX_HABIT_COMPLETED_DATES
        ? mergedSorted.slice(mergedSorted.length - MAX_HABIT_COMPLETED_DATES)
        : mergedSorted
      const existingCreatedAt = typeof existing.createdAt === 'number' ? existing.createdAt : 0
      if (createdAt > 0 && (existingCreatedAt === 0 || createdAt < existingCreatedAt)) {
        existing.createdAt = createdAt
      }
      continue
    }
    if (items.length >= MAX_HABIT_ITEMS) {
      continue
    }
    const rawId = readOwn(candidate, 'id')
    let resolvedId = typeof rawId === 'string' ? rawId.trim().slice(0, 80) : ''
    while (!resolvedId || seenIds.has(resolvedId)) {
      resolvedId = `habit-${createdAt}-${fallbackCounter}`
      fallbackCounter += 1
    }
    seenIds.add(resolvedId)
    const sortedDates = Array.from(uniqueDates).sort()
    const completedDates = sortedDates.length > MAX_HABIT_COMPLETED_DATES
      ? sortedDates.slice(sortedDates.length - MAX_HABIT_COMPLETED_DATES)
      : sortedDates
    seenTitleIndexByKey.set(titleKey, items.length)
    items.push({
      id: resolvedId,
      title,
      completedDates,
      createdAt
    })
  }
  return { items }
}

function normalizeAmbientSoundPrefsField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized: Record<string, unknown> = {}
  const rawPreset = readOwn(value, 'preset')
  if (typeof rawPreset === 'string' && VALID_AMBIENT_PRESETS.has(rawPreset)) {
    normalized.preset = rawPreset
  }
  const volume = clampNumber(readOwn(value, 'volume'), 0, 1)
  if (volume !== null) {
    normalized.volume = volume === 0 ? 0 : volume
  }
  const rawSync = readOwn(value, 'syncWithPomodoro')
  if (typeof rawSync === 'boolean') {
    normalized.syncWithPomodoro = rawSync
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

function normalizeWeatherLocation(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const rawName = readOwn(value, 'name')
  const name = typeof rawName === 'string' ? rawName.trim().slice(0, 80) : ''
  const latitude = readOwn(value, 'latitude')
  const longitude = readOwn(value, 'longitude')
  if (
    !name ||
    typeof latitude !== 'number' ||
    !Number.isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90 ||
    typeof longitude !== 'number' ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180
  ) {
    return null
  }
  const location: Record<string, unknown> = {
    name,
    latitude,
    longitude
  }
  for (const optionalKey of ['admin1', 'country', 'timezone']) {
    const rawText = readOwn(value, optionalKey)
    if (typeof rawText === 'string' && rawText.trim()) {
      location[optionalKey] = rawText.trim().slice(0, 80)
    }
  }
  return location
}

function normalizeWeatherPrefsField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized: Record<string, unknown> = {}
  const rawEnabled = readOwn(value, 'enabled')
  if (typeof rawEnabled === 'boolean') {
    normalized.enabled = rawEnabled
  }
  const rawCity = readOwn(value, 'city')
  if (typeof rawCity === 'string' && rawCity.trim()) {
    normalized.city = rawCity.trim().slice(0, 80)
  }
  if (Object.prototype.hasOwnProperty.call(value, 'location')) {
    const rawLocation = readOwn(value, 'location')
    if (rawLocation === null) {
      normalized.location = null
    } else {
      const location = normalizeWeatherLocation(rawLocation)
      if (location) {
        normalized.location = location
      }
    }
  }
  const rawUnit = readOwn(value, 'unit')
  if (rawUnit === 'c' || rawUnit === 'f') {
    normalized.unit = rawUnit
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

function normalizeWallpaperFavoritesField(value: unknown): Array<Record<string, unknown>> | null {
  if (!Array.isArray(value)) {
    return null
  }
  const normalized: Array<Record<string, unknown>> = []
  const seenUrls = new Set<string>()
  for (const rawItem of value) {
    if (!isPlainObject(rawItem)) {
      continue
    }
    const rawFullUrl = readOwn(rawItem, 'fullUrl')
    const fullUrl = typeof rawFullUrl === 'string' ? rawFullUrl.trim() : ''
    if (!isSafeHttpsUrl(fullUrl) || seenUrls.has(fullUrl)) {
      continue
    }
    seenUrls.add(fullUrl)
    const rawThumbUrl = readOwn(rawItem, 'thumbUrl')
    const trimmedThumbUrl = typeof rawThumbUrl === 'string' ? rawThumbUrl.trim() : ''
    const thumbUrl = isSafeHttpsUrl(trimmedThumbUrl) ? trimmedThumbUrl : fullUrl
    const rawCategory = readOwn(rawItem, 'category')
    const category = typeof rawCategory === 'string' && VALID_WALLPAPER_LIVE_CATEGORIES.has(rawCategory)
      ? rawCategory
      : 'featured'
    const rawTitle = readOwn(rawItem, 'title')
    const title = (typeof rawTitle === 'string' ? rawTitle.trim().slice(0, 160) : '') || '收藏壁纸'
    const rawCredit = readOwn(rawItem, 'credit')
    const credit = typeof rawCredit === 'string' ? rawCredit.trim().slice(0, 160) : ''
    const rawResolution = readOwn(rawItem, 'resolutionLabel')
    const resolutionLabel = (typeof rawResolution === 'string' ? rawResolution.trim().slice(0, 24) : '') || 'HD'
    const rawId = readOwn(rawItem, 'id')
    const id = (typeof rawId === 'string' ? rawId.trim().slice(0, 256) : '') || `favorite:${fullUrl}`

    const entry: Record<string, unknown> = {
      id,
      title,
      credit,
      category,
      thumbUrl,
      fullUrl,
      resolutionLabel
    }
    const rawAddedAt = readOwn(rawItem, 'addedAt')
    if (typeof rawAddedAt === 'number' && Number.isFinite(rawAddedAt) && rawAddedAt > 0) {
      entry.addedAt = Math.floor(rawAddedAt)
    }
    normalized.push(entry)
    if (normalized.length >= MAX_FAVORITE_WALLPAPERS) {
      break
    }
  }
  return normalized
}

function normalizeWallpaperDailyField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized: Record<string, unknown> = {}
  const rawEnabled = readOwn(value, 'enabled')
  if (typeof rawEnabled === 'boolean') {
    normalized.enabled = rawEnabled
  }
  const rawCategory = readOwn(value, 'category')
  if (typeof rawCategory === 'string' && VALID_WALLPAPER_LIVE_CATEGORIES.has(rawCategory)) {
    normalized.category = rawCategory
  }
  const rawDate = readOwn(value, 'lastRotatedDate')
  if (typeof rawDate === 'string') {
    const trimmedDate = rawDate.trim()
    if (!trimmedDate) {
      normalized.lastRotatedDate = ''
    } else {
      const validDate = normalizeIsoCalendarDate(trimmedDate)
      if (validDate) {
        normalized.lastRotatedDate = validDate
      }
    }
  }
  const rawUrl = readOwn(value, 'lastWallpaperUrl')
  if (typeof rawUrl === 'string') {
    const trimmedUrl = rawUrl.trim()
    if (!trimmedUrl) {
      normalized.lastWallpaperUrl = ''
    } else if (isSafeHttpsUrl(trimmedUrl)) {
      normalized.lastWallpaperUrl = trimmedUrl
    }
  }
  return Object.keys(normalized).length > 0 ? normalized : null
}

function normalizeWorldClockField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const rawCities = readOwn(value, 'cities')
  if (!Array.isArray(rawCities)) {
    return null
  }
  const cities: Array<Record<string, unknown>> = []
  const seenTimeZones = new Set<string>()
  const seenIds = new Set<string>()
  for (const rawCity of rawCities.slice(0, MAX_BACKUP_WORLD_CLOCK_SCAN_ITEMS)) {
    if (cities.length >= MAX_WORLD_CLOCK_WIDGET_CITIES) {
      break
    }
    if (!isPlainObject(rawCity)) {
      continue
    }
    const rawTimeZone = readOwn(rawCity, 'timeZone')
    const timeZone = canonicalizeBackupIanaTimeZone(rawTimeZone)
    if (!timeZone) {
      continue
    }
    const zoneKey = timeZone.toLowerCase()
    if (seenTimeZones.has(zoneKey)) {
      continue
    }
    const rawCityName = readOwn(rawCity, 'city')
    const city = sanitizeBackupWorldClockLabel(rawCityName, 32)
    const fallbackCity = timeZone.split('/').pop()?.replace(/_/g, ' ') || timeZone
    const resolvedCity = city || fallbackCity.slice(0, 32)
    const rawRegion = readOwn(rawCity, 'region')
    const region = sanitizeBackupWorldClockLabel(rawRegion, 32)
    const rawId = readOwn(rawCity, 'id')
    const cleanedId = sanitizeBackupWorldClockLabel(rawId, 64)
    let resolvedId = cleanedId || timeZone.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'zone'
    if (seenIds.has(resolvedId)) {
      let suffix = 2
      while (seenIds.has(`${resolvedId}-${suffix}`)) {
        suffix += 1
      }
      resolvedId = `${resolvedId}-${suffix}`
    }
    seenTimeZones.add(zoneKey)
    seenIds.add(resolvedId)
    cities.push({
      id: resolvedId,
      city: resolvedCity,
      region,
      timeZone
    })
  }
  const rawUse24Hour = readOwn(value, 'use24Hour')
  const use24Hour = typeof rawUse24Hour === 'boolean' ? rawUse24Hour : true
  const rawUpdatedAt = readOwn(value, 'updatedAt')
  const updatedAt = typeof rawUpdatedAt === 'number' && Number.isFinite(rawUpdatedAt) && rawUpdatedAt >= 0
    ? Math.floor(rawUpdatedAt)
    : 0
  return {
    version: 1,
    use24Hour,
    cities,
    updatedAt
  }
}

function normalizeFrequentSitesPrefsField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const rawViewMode = readOwn(value, 'viewMode')
  const viewMode = rawViewMode === 'unbookmarked' ? 'unbookmarked' : 'top'
  const rawHiddenHosts = readOwn(value, 'hiddenHosts')
  const hiddenHosts: string[] = []
  const seenHosts = new Set<string>()
  if (Array.isArray(rawHiddenHosts)) {
    for (const rawHost of rawHiddenHosts.slice(0, MAX_BACKUP_HIDDEN_HOST_SCAN_ITEMS)) {
      if (hiddenHosts.length >= MAX_HIDDEN_FREQUENT_HOSTS) {
        break
      }
      if (typeof rawHost !== 'string') {
        continue
      }
      const normalizedHost = rawHost.trim().toLowerCase().replace(/^www\./, '')
      if (
        !normalizedHost ||
        normalizedHost.length > 253 ||
        UNSAFE_URL_CONTROL_OR_SPACE_PATTERN.test(normalizedHost) ||
        /[/:?#@\\()[\]]/.test(normalizedHost)
      ) {
        continue
      }
      let canonicalHost = ''
      try {
        const parsed = new URL(`https://${normalizedHost}`)
        if (
          parsed.port ||
          parsed.username ||
          parsed.password ||
          parsed.pathname !== '/' ||
          parsed.search ||
          parsed.hash
        ) {
          continue
        }
        canonicalHost = parsed.hostname.toLowerCase().replace(/^www\./, '')
      } catch {
        continue
      }
      if (!canonicalHost || seenHosts.has(canonicalHost)) {
        continue
      }
      seenHosts.add(canonicalHost)
      hiddenHosts.push(canonicalHost)
    }
  }
  const rawUpdatedAt = readOwn(value, 'updatedAt')
  const updatedAt = typeof rawUpdatedAt === 'number' && Number.isFinite(rawUpdatedAt) && rawUpdatedAt >= 0
    ? Math.floor(rawUpdatedAt)
    : 0
  if (rawViewMode === undefined && !Array.isArray(rawHiddenHosts) && rawUpdatedAt === undefined) {
    return null
  }
  return {
    version: 1,
    viewMode,
    hiddenHosts,
    updatedAt
  }
}

function normalizePrivacyModeField(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

function normalizeReadLaterQueueField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const rawItems = readOwn(value, 'items')
  if (!Array.isArray(rawItems)) {
    return null
  }
  const normalized = normalizeReadLaterState({
    version: 1,
    items: rawItems,
    updatedAt: readOwn(value, 'updatedAt')
  })
  return {
    version: normalized.version,
    items: normalized.items,
    updatedAt: normalized.updatedAt
  }
}

function normalizeRssFeedsField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const rawFeeds = readOwn(value, 'feeds')
  if (!Array.isArray(rawFeeds)) {
    return null
  }
  const normalized = normalizeRssFeedsState({
    version: 1,
    feeds: rawFeeds,
    readItemIds: readOwn(value, 'readItemIds'),
    refreshMinutes: readOwn(value, 'refreshMinutes'),
    updatedAt: readOwn(value, 'updatedAt')
  })
  return {
    version: normalized.version,
    feeds: normalized.feeds,
    readItemIds: normalized.readItemIds,
    refreshMinutes: normalized.refreshMinutes,
    updatedAt: normalized.updatedAt
  }
}

function normalizeQuoteStateField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized = normalizeNewtabQuoteState({
    version: 1,
    updatedAt: readOwn(value, 'updatedAt'),
    category: readOwn(value, 'category'),
    rotationMode: readOwn(value, 'rotationMode'),
    pinnedQuoteId: readOwn(value, 'pinnedQuoteId'),
    manualQuoteId: readOwn(value, 'manualQuoteId'),
    manualDateKey: readOwn(value, 'manualDateKey'),
    customQuotes: readOwn(value, 'customQuotes')
  })
  return {
    version: normalized.version,
    updatedAt: normalized.updatedAt,
    category: normalized.category,
    rotationMode: normalized.rotationMode,
    pinnedQuoteId: normalized.pinnedQuoteId,
    manualQuoteId: normalized.manualQuoteId,
    manualDateKey: normalized.manualDateKey,
    customQuotes: normalized.customQuotes
  }
}

function normalizeCalculatorStateField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized = normalizeNewtabCalculatorState({
    version: 1,
    updatedAt: readOwn(value, 'updatedAt'),
    baseFontSizePx: readOwn(value, 'baseFontSizePx'),
    history: readOwn(value, 'history')
  })
  return {
    version: normalized.version,
    updatedAt: normalized.updatedAt,
    baseFontSizePx: normalized.baseFontSizePx,
    history: normalized.history
  }
}

function normalizeBookmarkRemindersField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized = normalizeBookmarkRemindersState({
    version: 1,
    updatedAt: readOwn(value, 'updatedAt'),
    items: readOwn(value, 'items')
  })
  return {
    version: normalized.version,
    updatedAt: normalized.updatedAt,
    items: normalized.items
  }
}

function normalizeSnippetsStateField(value: unknown): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    return null
  }
  const normalized = normalizeNewtabSnippetsState({
    version: 1,
    updatedAt: readOwn(value, 'updatedAt'),
    items: readOwn(value, 'items')
  })
  return {
    version: normalized.version,
    updatedAt: normalized.updatedAt,
    items: normalized.items
  }
}

function normalizeNewTabBackupField(field: NewTabBackupField, value: unknown): unknown {
  switch (field) {
    case 'customIcons':
      return normalizeCustomIconsField(value)
    case 'backgroundSettings':
      return normalizeBackgroundSettingsField(value)
    case 'searchSettings':
      return normalizeSearchSettingsField(value)
    case 'iconSettings':
      return normalizeIconSettingsField(value)
    case 'glassSettings':
      return normalizeGlassSettingsField(value)
    case 'generalSettings':
      return normalizeGeneralSettingsField(value)
    case 'folderSettings':
      return normalizeFolderSettingsField(value)
    case 'workspaceSettings':
      return normalizeWorkspaceSettingsField(value)
    case 'moduleSettings':
      return normalizeModuleSettingsField(value)
    case 'activity':
      return normalizeActivityField(value)
    case 'customBangs':
      return normalizeCustomBangsField(value)
    case 'spaces':
      return normalizeSpacesField(value)
    case 'clockPrefs':
      return normalizeClockPrefsField(value)
    case 'worldClock':
      return normalizeWorldClockField(value)
    case 'notes':
      return normalizeNotesField(value)
    case 'focus':
      return normalizeFocusField(value)
    case 'countdown':
      return normalizeCountdownField(value)
    case 'habits':
      return normalizeHabitsField(value)
    case 'ambientSoundPrefs':
      return normalizeAmbientSoundPrefsField(value)
    case 'weatherPrefs':
      return normalizeWeatherPrefsField(value)
    case 'frequentSitesPrefs':
      return normalizeFrequentSitesPrefsField(value)
    case 'readLaterQueue':
      return normalizeReadLaterQueueField(value)
    case 'rssFeeds':
      return normalizeRssFeedsField(value)
    case 'bookmarkReminders':
      return normalizeBookmarkRemindersField(value)
    case 'snippetsState':
      return normalizeSnippetsStateField(value)
    case 'quoteState':
      return normalizeQuoteStateField(value)
    case 'calculatorState':
      return normalizeCalculatorStateField(value)
    case 'privacyMode':
      return normalizePrivacyModeField(value)
    case 'wallpaperFavorites':
      return normalizeWallpaperFavoritesField(value)
    case 'wallpaperDaily':
      return normalizeWallpaperDailyField(value)
  }
}

export function normalizeNewTabBackup(value: unknown): Record<string, unknown> {
  const sanitized = stripDangerousKeys(value)
  const source = isPlainObject(sanitized) ? sanitized : {}
  const fields = Object.keys(NEWTAB_BACKUP_FIELDS) as NewTabBackupField[]
  const normalized: Record<string, unknown> = {}
  for (const field of fields) {
    if (!Object.prototype.hasOwnProperty.call(source, field)) {
      continue
    }
    const normalizedValue = normalizeNewTabBackupField(field, source[field])
    if (normalizedValue !== null) {
      normalized[field] = normalizedValue
    }
  }
  return normalized
}

export function buildNewTabStoragePayload(newTab: Record<string, unknown>): Record<string, unknown> {
  const normalized = normalizeNewTabBackup(newTab)
  return Object.fromEntries(
    (Object.entries(NEWTAB_BACKUP_FIELDS) as Array<[NewTabBackupField, string]>)
      .filter(([field]) => Object.prototype.hasOwnProperty.call(normalized, field))
      .map(([field, key]) => [key, normalized[field]])
  )
}

interface ReferenceNode { id: string; url: string; path: string; folder: boolean }
export interface BackupReferences {
  bookmarks: Map<string, string>
  folders: Map<string, string[]>
}

function flatten(tree: chrome.bookmarks.BookmarkTreeNode[], normalizeUrl: (url: string) => string): ReferenceNode[] {
  const nodes: ReferenceNode[] = []
  function visit(node: chrome.bookmarks.BookmarkTreeNode, path: string[]) {
    const folder = !node.url
    const next = folder ? [...path, node.title || ''] : path
    nodes.push({ id: String(node.id), url: node.url ? normalizeUrl(node.url) : '', path: JSON.stringify(next), folder })
    node.children?.forEach(child => visit(child, next))
  }
  tree.forEach(root => root.children?.forEach(child => visit(child, [])))
  return nodes
}

export function buildBackupReferences(
  sourceTree: chrome.bookmarks.BookmarkTreeNode[],
  currentTree: chrome.bookmarks.BookmarkTreeNode[],
  copiedIds: Map<string, string>,
  normalizeUrl: (url: string) => string
): BackupReferences {
  const current = flatten(currentTree, normalizeUrl)
  const byId = new Map(current.map(node => [node.id, node]))
  const byIdentity = new Map<string, ReferenceNode[]>()
  const byUrl = new Map<string, ReferenceNode[]>()
  const identity = (node: ReferenceNode) => JSON.stringify([node.folder, node.path, node.url])
  for (const node of current) {
    const key = identity(node)
    const identities = byIdentity.get(key) || []
    identities.push(node)
    byIdentity.set(key, identities)
    if (node.url) {
      const urls = byUrl.get(node.url) || []
      urls.push(node)
      byUrl.set(node.url, urls)
    }
  }
  const references: BackupReferences = { bookmarks: new Map(), folders: new Map() }
  for (const source of flatten(sourceTree, normalizeUrl)) {
    const sameId = byId.get(source.id)
    const exact = byIdentity.get(identity(source)) || []
    const urls = source.url ? byUrl.get(source.url) || [] : []
    // Numeric Chrome IDs are profile-local. Never trust an ID with a different identity.
    const matched = sameId && identity(sameId) === identity(source) ? sameId
      : exact.length === 1 ? exact[0] : !source.folder && urls.length === 1 ? urls[0] : undefined
    const copied = copiedIds.get(source.id)
    if (source.folder) {
      const ids = [...new Set([matched?.id, copied].filter((id): id is string => Boolean(id)))]
      if (ids.length) references.folders.set(source.id, ids)
    } else if (copied || matched) {
      references.bookmarks.set(source.id, copied || matched!.id)
    }
  }
  return references
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export function remapNewTabBackup(newTab: Record<string, unknown>, references: BackupReferences): Record<string, unknown> {
  const normalized = normalizeNewTabBackup(newTab)
  const result = { ...normalized }
  const remapPins = (value: unknown) => Array.isArray(value)
    ? [...new Set(value.flatMap(id => references.bookmarks.get(String(id)) || []))] : []
  const remapRecords = (value: unknown, update: boolean) => Object.fromEntries(
    Object.entries(object(value)).flatMap(([id, record]) => {
      const restoredId = references.bookmarks.get(id)
      return restoredId ? [[restoredId, update ? { ...object(record), bookmarkId: restoredId } : record]] : []
    })
  )
  if (normalized.customIcons) result.customIcons = remapRecords(normalized.customIcons, false)
  if (normalized.folderSettings) {
    const settings = object(normalized.folderSettings)
    result.folderSettings = {
      ...settings,
      selectedFolderIds: Array.isArray(settings.selectedFolderIds)
        ? [...new Set(settings.selectedFolderIds.flatMap(id => references.folders.get(String(id)) || []))] : []
    }
  }
  if (normalized.workspaceSettings) {
    const settings = object(normalized.workspaceSettings)
    result.workspaceSettings = {
      ...settings,
      workspaces: Array.isArray(settings.workspaces) ? settings.workspaces.map(value => {
        const workspace = object(value)
        return { ...workspace, pinnedIds: remapPins(workspace.pinnedIds) }
      }) : []
    }
  }
  if (normalized.activity) {
    const activity = object(normalized.activity)
    result.activity = { ...activity, pinnedIds: remapPins(activity.pinnedIds), records: remapRecords(activity.records, true) }
  }
  if (normalized.readLaterQueue) {
    const queue = object(normalized.readLaterQueue)
    result.readLaterQueue = {
      ...queue,
      items: Array.isArray(queue.items)
        ? queue.items.map((value) => {
            const item = object(value)
            if (typeof item.bookmarkId !== 'string' || !item.bookmarkId) {
              return item
            }
            const remappedId = references.bookmarks.get(item.bookmarkId)
            if (remappedId) {
              return { ...item, bookmarkId: remappedId }
            }
            const { bookmarkId: _droppedBookmarkId, ...rest } = item
            return rest
          })
        : []
    }
  }
  if (normalized.bookmarkReminders) {
    const reminders = object(normalized.bookmarkReminders)
    result.bookmarkReminders = {
      ...reminders,
      items: Array.isArray(reminders.items)
        ? reminders.items.map((value) => {
            const item = object(value)
            if (typeof item.bookmarkId !== 'string' || !item.bookmarkId) {
              return item
            }
            const remappedId = references.bookmarks.get(item.bookmarkId)
            if (remappedId) {
              return { ...item, bookmarkId: remappedId }
            }
            const { bookmarkId: _droppedBookmarkId, ...rest } = item
            return rest
          })
        : []
    }
  }
  return result
}
