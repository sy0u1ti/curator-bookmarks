import {
  getLocalStorage,
  setLocalStorage,
  withLocalStorageTransaction
} from '../shared/storage.js'

export const NEWTAB_CLOCK_PREFS_STORAGE_KEY = 'curatorBookmarkNewTabClockPrefs'
export const NEWTAB_NOTES_STORAGE_KEY = 'curatorBookmarkNewTabNotes'
export const NEWTAB_FOCUS_STORAGE_KEY = 'curatorBookmarkNewTabFocus'

export interface NewtabWorldClockCity {
  id: string
  label: string
  timeZone: string
}

export type NewtabClockHourFormat = boolean | '12h' | '24h'

export interface NewtabWorldClockEntry {
  id: string
  label: string
  timeZone: string
  timeText: string
  dayDiffLabel: string
}

export const MAX_NEWTAB_WORLD_CLOCKS = 4
export const MAX_NEWTAB_CLOCK_GREETING_NAME_LENGTH = 20

export const WORLD_CLOCK_PRESETS: readonly NewtabWorldClockCity[] = [
  { id: 'tokyo', label: '东京', timeZone: 'Asia/Tokyo' },
  { id: 'singapore', label: '新加坡', timeZone: 'Asia/Singapore' },
  { id: 'london', label: '伦敦', timeZone: 'Europe/London' },
  { id: 'paris', label: '巴黎', timeZone: 'Europe/Paris' },
  { id: 'new-york', label: '纽约', timeZone: 'America/New_York' },
  { id: 'san-francisco', label: '旧金山', timeZone: 'America/Los_Angeles' },
  { id: 'sydney', label: '悉尼', timeZone: 'Australia/Sydney' },
  { id: 'utc', label: 'UTC', timeZone: 'UTC' }
]

export interface NewtabClockPrefs {
  use24Hour: boolean
  showSeconds: boolean
  showGreeting: boolean
  showLunar: boolean
  showTodayFocus: boolean
  greetingName: string
  worldClocks: NewtabWorldClockCity[]
}

export interface LoadNewtabClockPrefsResult {
  ok: boolean
  prefs: NewtabClockPrefs
  error?: string
}

export const DEFAULT_NEWTAB_CLOCK_PREFS: NewtabClockPrefs = {
  use24Hour: true,
  showSeconds: false,
  showGreeting: true,
  showLunar: false,
  showTodayFocus: true,
  greetingName: '',
  worldClocks: []
}

export interface NewtabClockSnapshot {
  timeText: string
  secondsText: string
  periodText: string
  dateText: string
  lunarText: string
  greetingText: string
}

export interface NewtabNotesState {
  content: string
  updatedAt: number
}

export interface LoadNewtabNotesResult {
  ok: boolean
  state: NewtabNotesState
  error?: string
}

export const DEFAULT_NEWTAB_NOTES_STATE: NewtabNotesState = {
  content: '',
  updatedAt: 0
}

export const MAX_NEWTAB_NOTES_LENGTH = 20000

export interface NewtabTodoItem {
  id: string
  text: string
  done: boolean
  createdAt: number
}

export type NewtabPomodoroPhase = 'focus' | 'break'

export interface NewtabPomodoroTimerState {
  phase: NewtabPomodoroPhase
  running: boolean
  endsAt: number | null
  remainingSeconds: number
}

export interface NewtabFocusState {
  items: NewtabTodoItem[]
  focusMinutes: number
  breakMinutes: number
  timer?: NewtabPomodoroTimerState
}

export interface LoadNewtabFocusResult {
  ok: boolean
  state: NewtabFocusState
  error?: string
}

export const DEFAULT_NEWTAB_FOCUS_STATE: NewtabFocusState = {
  items: [],
  focusMinutes: 25,
  breakMinutes: 5
}

export const MAX_NEWTAB_TODO_ITEMS = 60
export const NEWTAB_TODO_FULL_MESSAGE = `待办已满 ${MAX_NEWTAB_TODO_ITEMS} 条，请先删除一项或清理已完成项`
export const DEFAULT_REDISCOVER_MIN_AGE_DAYS = 30
export const DEFAULT_REDISCOVER_LIMIT = 3
export const DEFAULT_RECENTLY_ADDED_LIMIT = 5

export interface NewtabDigestBookmarkLike {
  id: string
  title?: string
  url?: string
  dateAdded?: number
}

export interface NewtabDigestBookmarkItem {
  id: string
  title: string
  url: string
  domain: string
  dateAdded: number
  relativeDateLabel: string
}

export interface PickRediscoverBookmarksOptions {
  now?: number
  minAgeDays?: number
  limit?: number
  count?: number
  excludeIds?: ReadonlySet<string>
  seed?: number
  rotation?: number
}

const MIN_FOCUS_MINUTES = 1
const MAX_FOCUS_MINUTES = 180
const MIN_BREAK_MINUTES = 1
const MAX_BREAK_MINUTES = 60
const MAX_TODO_TEXT_LENGTH = 500
const MAX_WORLD_CLOCK_LABEL_LENGTH = 32
const MAX_WORLD_CLOCK_ID_LENGTH = 64
const MAX_INTL_FORMATTER_CACHE_SIZE = 64
const MS_PER_DAY = 24 * 60 * 60 * 1000
const WEEKDAY_LABELS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'] as const
const CHINESE_LUNAR_DIGITS = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'] as const

let todoIdCounter = 0
const worldClockTimeFormatterCache = new Map<string, Intl.DateTimeFormat>()
const worldClockDateFormatterCache = new Map<string, Intl.DateTimeFormat>()
const timeZoneValidityCache = new Map<string, boolean>()
let cachedChineseLunarFormatterCtor: typeof Intl.DateTimeFormat | null = null
let cachedChineseLunarFormatter: Intl.DateTimeFormat | null = null

function setBoundedCacheEntry<TValue>(
  cache: Map<string, TValue>,
  cacheKey: string,
  value: TValue
): void {
  if (cache.has(cacheKey)) {
    cache.delete(cacheKey)
  } else if (cache.size >= MAX_INTL_FORMATTER_CACHE_SIZE) {
    const oldestKey = cache.keys().next().value
    if (oldestKey !== undefined) {
      cache.delete(oldestKey)
    }
  }
  cache.set(cacheKey, value)
}

function getWorldClockTimeFormatter(
  timeZone: string,
  use24Hour: boolean
): Intl.DateTimeFormat {
  const cacheKey = `${timeZone}|${use24Hour}`
  const cachedFormatter = worldClockTimeFormatterCache.get(cacheKey)
  if (cachedFormatter) {
    return cachedFormatter
  }

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: use24Hour ? '2-digit' : 'numeric',
    minute: '2-digit',
    hourCycle: use24Hour ? 'h23' : 'h12'
  })
  setBoundedCacheEntry(worldClockTimeFormatterCache, cacheKey, formatter)
  return formatter
}

function getWorldClockDateFormatter(timeZone: string): Intl.DateTimeFormat {
  const cachedFormatter = worldClockDateFormatterCache.get(timeZone)
  if (cachedFormatter) {
    return cachedFormatter
  }

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  })
  setBoundedCacheEntry(worldClockDateFormatterCache, timeZone, formatter)
  return formatter
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasChromeLocalStorage(): boolean {
  return (
    typeof globalThis.chrome !== 'undefined' &&
    typeof globalThis.chrome?.storage?.local?.get === 'function' &&
    typeof globalThis.chrome?.storage?.local?.set === 'function'
  )
}

function padTwoDigits(value: number): string {
  return String(value).padStart(2, '0')
}

function clampInteger(value: unknown, fallback: number, minValue: number, maxValue: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback
  }
  const rounded = Math.round(value)
  return Math.min(maxValue, Math.max(minValue, rounded))
}

function resolveClockGreeting(hour24: number): string {
  if (hour24 >= 0 && hour24 <= 4) {
    return '凌晨好'
  }
  if (hour24 <= 11) {
    return '早上好'
  }
  if (hour24 <= 13) {
    return '中午好'
  }
  if (hour24 <= 17) {
    return '下午好'
  }
  if (hour24 <= 22) {
    return '晚上好'
  }
  return '夜深了'
}

function createDefaultClockPrefs(): NewtabClockPrefs {
  return {
    use24Hour: DEFAULT_NEWTAB_CLOCK_PREFS.use24Hour,
    showSeconds: DEFAULT_NEWTAB_CLOCK_PREFS.showSeconds,
    showGreeting: DEFAULT_NEWTAB_CLOCK_PREFS.showGreeting,
    showLunar: DEFAULT_NEWTAB_CLOCK_PREFS.showLunar,
    showTodayFocus: DEFAULT_NEWTAB_CLOCK_PREFS.showTodayFocus,
    greetingName: DEFAULT_NEWTAB_CLOCK_PREFS.greetingName,
    worldClocks: []
  }
}

function normalizeClockGreetingName(raw: unknown): string {
  if (typeof raw !== 'string') {
    return ''
  }
  return raw.replace(/[\r\n\t]+/g, ' ').trim().slice(0, MAX_NEWTAB_CLOCK_GREETING_NAME_LENGTH)
}

function getChineseLunarFormatter(): Intl.DateTimeFormat | null {
  if (typeof Intl === 'undefined' || typeof Intl.DateTimeFormat !== 'function') {
    return null
  }
  const currentCtor = Intl.DateTimeFormat
  if (cachedChineseLunarFormatterCtor === currentCtor && cachedChineseLunarFormatter) {
    return cachedChineseLunarFormatter
  }

  const formatter = new currentCtor('zh-CN-u-ca-chinese', {
    month: 'long',
    day: 'numeric'
  })
  if (typeof formatter.resolvedOptions === 'function') {
    const resolvedCalendar = formatter.resolvedOptions().calendar
    if (resolvedCalendar && resolvedCalendar !== 'chinese') {
      return null
    }
  }
  cachedChineseLunarFormatterCtor = currentCtor
  cachedChineseLunarFormatter = formatter
  return formatter
}

function formatChineseLunarDay(rawDay: string): string {
  const cleanedDay = rawDay.trim().replace(/日$/, '')
  if (!cleanedDay) {
    return ''
  }
  if (!/^\d+$/.test(cleanedDay)) {
    return cleanedDay
  }
  const dayNumber = Number.parseInt(cleanedDay, 10)
  if (!Number.isFinite(dayNumber) || dayNumber < 1 || dayNumber > 30) {
    return ''
  }
  if (dayNumber === 10) {
    return '初十'
  }
  if (dayNumber === 20) {
    return '二十'
  }
  if (dayNumber === 30) {
    return '三十'
  }
  if (dayNumber < 10) {
    return `初${CHINESE_LUNAR_DIGITS[dayNumber]}`
  }
  if (dayNumber < 20) {
    return `十${CHINESE_LUNAR_DIGITS[dayNumber - 10]}`
  }
  return `廿${CHINESE_LUNAR_DIGITS[dayNumber - 20]}`
}

export function formatChineseLunarDate(date: Date): string {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
    return ''
  }
  try {
    const formatter = getChineseLunarFormatter()
    if (!formatter) {
      return ''
    }
    let monthText = ''
    let rawDayText = ''
    if (typeof formatter.formatToParts === 'function') {
      const parts = formatter.formatToParts(date)
      for (const part of parts) {
        if (part.type === 'month') {
          monthText = part.value.trim()
        } else if (part.type === 'day') {
          rawDayText = part.value.trim()
        }
      }
    } else {
      const formatted = formatter.format(date).trim()
      const match = /^([^\d]+?)(\d+)日?$/.exec(formatted)
      if (match) {
        monthText = match[1].trim()
        rawDayText = match[2].trim()
      }
    }
    const dayText = formatChineseLunarDay(rawDayText)
    if (!monthText || !dayText) {
      return ''
    }
    const normalizedMonth = monthText.startsWith('农历') ? monthText : `农历${monthText}`
    return `${normalizedMonth}${dayText}`
  } catch {
    return ''
  }
}

export function isValidTimeZone(timeZone: string): boolean {
  if (typeof timeZone !== 'string') {
    return false
  }
  const trimmed = timeZone.trim()
  if (!trimmed || trimmed !== timeZone) {
    return false
  }
  if (worldClockDateFormatterCache.has(trimmed)) {
    return true
  }
  const cachedValidity = timeZoneValidityCache.get(trimmed)
  if (cachedValidity !== undefined) {
    return cachedValidity
  }
  try {
    getWorldClockDateFormatter(trimmed)
    setBoundedCacheEntry(timeZoneValidityCache, trimmed, true)
    return true
  } catch {
    setBoundedCacheEntry(timeZoneValidityCache, trimmed, false)
    return false
  }
}

function normalizeWorldClocks(raw: unknown): NewtabWorldClockCity[] {
  if (!Array.isArray(raw)) {
    return []
  }

  const seenIds = new Set<string>()
  const seenTimeZones = new Set<string>()
  const normalized: NewtabWorldClockCity[] = []

  for (const item of raw) {
    if (!isPlainRecord(item)) {
      continue
    }
    const timeZone = typeof item.timeZone === 'string' ? item.timeZone.trim() : ''
    if (!isValidTimeZone(timeZone)) {
      continue
    }
    const label =
      typeof item.label === 'string' ? item.label.trim().slice(0, MAX_WORLD_CLOCK_LABEL_LENGTH) : ''
    if (!label) {
      continue
    }
    const rawId =
      typeof item.id === 'string' ? item.id.trim().slice(0, MAX_WORLD_CLOCK_ID_LENGTH) : ''
    const resolvedId = rawId || timeZone.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    const normalizedZoneKey = timeZone.toLowerCase()

    if (seenIds.has(resolvedId) || seenTimeZones.has(normalizedZoneKey)) {
      continue
    }

    seenIds.add(resolvedId)
    seenTimeZones.add(normalizedZoneKey)
    normalized.push({
      id: resolvedId,
      label,
      timeZone
    })

    if (normalized.length >= MAX_NEWTAB_WORLD_CLOCKS) {
      break
    }
  }

  return normalized
}

export function normalizeNewtabClockPrefs(raw: unknown): NewtabClockPrefs {
  if (!isPlainRecord(raw)) {
    return createDefaultClockPrefs()
  }

  return {
    use24Hour:
      typeof raw.use24Hour === 'boolean' ? raw.use24Hour : DEFAULT_NEWTAB_CLOCK_PREFS.use24Hour,
    showSeconds:
      typeof raw.showSeconds === 'boolean'
        ? raw.showSeconds
        : DEFAULT_NEWTAB_CLOCK_PREFS.showSeconds,
    showGreeting:
      typeof raw.showGreeting === 'boolean'
        ? raw.showGreeting
        : DEFAULT_NEWTAB_CLOCK_PREFS.showGreeting,
    showLunar:
      typeof raw.showLunar === 'boolean' ? raw.showLunar : DEFAULT_NEWTAB_CLOCK_PREFS.showLunar,
    showTodayFocus:
      typeof raw.showTodayFocus === 'boolean'
        ? raw.showTodayFocus
        : DEFAULT_NEWTAB_CLOCK_PREFS.showTodayFocus,
    greetingName: normalizeClockGreetingName(raw.greetingName),
    worldClocks: normalizeWorldClocks(raw.worldClocks)
  }
}

export function formatWorldClockEntry(
  city: NewtabWorldClockCity,
  date: Date,
  hourFormat: NewtabClockHourFormat = true
): NewtabWorldClockEntry {
  const safeDate = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date()
  const use24Hour =
    hourFormat === '12h' ? false : hourFormat === '24h' ? true : Boolean(hourFormat)
  const safeTimeZone = isValidTimeZone(city.timeZone) ? city.timeZone : 'UTC'

  const timeParts = getWorldClockTimeFormatter(safeTimeZone, use24Hour).formatToParts(safeDate)
  let targetHour = safeDate.getUTCHours()
  let targetMinute = safeDate.getUTCMinutes()
  let dayPeriodText = ''

  for (const part of timeParts) {
    if (part.type === 'dayPeriod') {
      dayPeriodText = part.value.trim().toUpperCase()
      continue
    }
    const numericValue = Number.parseInt(part.value, 10)
    if (!Number.isFinite(numericValue)) {
      continue
    }
    if (part.type === 'hour') {
      targetHour = use24Hour ? numericValue % 24 : numericValue
    } else if (part.type === 'minute') {
      targetMinute = numericValue
    }
  }

  let timeText: string
  if (use24Hour) {
    timeText = `${padTwoDigits(targetHour)}:${padTwoDigits(targetMinute)}`
  } else {
    const periodLabel = dayPeriodText === 'PM' ? '下午' : '上午'
    const displayHour12 = targetHour === 0 ? 12 : targetHour
    timeText = `${periodLabel} ${displayHour12}:${padTwoDigits(targetMinute)}`
  }

  const dateParts = getWorldClockDateFormatter(safeTimeZone).formatToParts(safeDate)
  let targetYear = safeDate.getUTCFullYear()
  let targetMonth = safeDate.getUTCMonth() + 1
  let targetDay = safeDate.getUTCDate()

  for (const part of dateParts) {
    const numericValue = Number.parseInt(part.value, 10)
    if (!Number.isFinite(numericValue)) {
      continue
    }
    if (part.type === 'year') {
      targetYear = numericValue
    } else if (part.type === 'month') {
      targetMonth = numericValue
    } else if (part.type === 'day') {
      targetDay = numericValue
    }
  }

  const localDayStamp = Date.UTC(
    safeDate.getFullYear(),
    safeDate.getMonth(),
    safeDate.getDate()
  )
  const targetDayStamp = Date.UTC(targetYear, targetMonth - 1, targetDay)
  const dayDiff = Math.round((targetDayStamp - localDayStamp) / MS_PER_DAY)

  let dayDiffLabel = ''
  if (dayDiff === 1) {
    dayDiffLabel = '明日'
  } else if (dayDiff === -1) {
    dayDiffLabel = '昨日'
  } else if (dayDiff > 1) {
    dayDiffLabel = `+${dayDiff}天`
  } else if (dayDiff < -1) {
    dayDiffLabel = `${dayDiff}天`
  }

  return {
    id: city.id,
    label: city.label,
    timeZone: safeTimeZone,
    timeText,
    dayDiffLabel
  }
}

export function formatNewtabClockSnapshot(
  date: Date,
  prefs: Partial<NewtabClockPrefs>
): NewtabClockSnapshot {
  const safeDate = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date()
  const safePrefs = normalizeNewtabClockPrefs(prefs)

  const hours24 = safeDate.getHours()
  const minutes = safeDate.getMinutes()
  const seconds = safeDate.getSeconds()

  const periodText = safePrefs.use24Hour ? '' : hours24 < 12 ? '上午' : '下午'
  const displayHour = safePrefs.use24Hour
    ? padTwoDigits(hours24)
    : String(hours24 % 12 === 0 ? 12 : hours24 % 12)
  const timeText = `${displayHour}:${padTwoDigits(minutes)}`
  const secondsText = safePrefs.showSeconds ? padTwoDigits(seconds) : ''

  const month = safeDate.getMonth() + 1
  const dayOfMonth = safeDate.getDate()
  const weekdayLabel = WEEKDAY_LABELS[safeDate.getDay()] ?? WEEKDAY_LABELS[0]
  const dateText = `${month}月${dayOfMonth}日 ${weekdayLabel}`

  const lunarText = safePrefs.showLunar ? formatChineseLunarDate(safeDate) : ''
  const baseGreeting = safePrefs.showGreeting ? resolveClockGreeting(hours24) : ''
  const greetingText =
    baseGreeting && safePrefs.greetingName
      ? `${baseGreeting}，${safePrefs.greetingName}`
      : baseGreeting

  return {
    timeText,
    secondsText,
    periodText,
    dateText,
    lunarText,
    greetingText
  }
}

export async function loadNewtabClockPrefsDetailed(): Promise<LoadNewtabClockPrefsResult> {
  if (!hasChromeLocalStorage()) {
    return {
      ok: true,
      prefs: createDefaultClockPrefs()
    }
  }

  try {
    const stored = await getLocalStorage<Record<string, unknown>>(NEWTAB_CLOCK_PREFS_STORAGE_KEY)
    return {
      ok: true,
      prefs: normalizeNewtabClockPrefs(stored[NEWTAB_CLOCK_PREFS_STORAGE_KEY])
    }
  } catch (error) {
    return {
      ok: false,
      prefs: createDefaultClockPrefs(),
      error:
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : '读取时钟偏好失败，请重试。'
    }
  }
}

export async function loadNewtabClockPrefs(): Promise<NewtabClockPrefs> {
  const result = await loadNewtabClockPrefsDetailed()
  return result.prefs
}

export async function saveNewtabClockPrefs(
  prefs: Partial<NewtabClockPrefs>
): Promise<NewtabClockPrefs> {
  const normalized = normalizeNewtabClockPrefs(prefs)
  if (!hasChromeLocalStorage()) {
    return normalized
  }

  await setLocalStorage({ [NEWTAB_CLOCK_PREFS_STORAGE_KEY]: normalized })
  return normalized
}

export function normalizeNewtabNotesState(raw: unknown): NewtabNotesState {
  if (!isPlainRecord(raw)) {
    return { ...DEFAULT_NEWTAB_NOTES_STATE }
  }

  const content =
    typeof raw.content === 'string' ? raw.content.slice(0, MAX_NEWTAB_NOTES_LENGTH) : ''
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) && raw.updatedAt >= 0
      ? Math.floor(raw.updatedAt)
      : 0

  return {
    content,
    updatedAt
  }
}

export function getNewtabNotesStats(content: string): { chars: number; lines: number } {
  if (typeof content !== 'string' || content.length === 0) {
    return { chars: 0, lines: 0 }
  }

  const normalizedLines = content.replace(/\r\n/g, '\n').split('\n')
  return {
    chars: content.length,
    lines: normalizedLines.length
  }
}

export async function loadNewtabNotesDetailed(): Promise<LoadNewtabNotesResult> {
  try {
    return { ok: true, state: await loadNewtabNotesState() }
  } catch (error) {
    return {
      ok: false,
      state: { ...DEFAULT_NEWTAB_NOTES_STATE },
      error:
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : '读取便签失败，请重试。'
    }
  }
}

export async function loadNewtabNotesState(): Promise<NewtabNotesState> {
  if (!hasChromeLocalStorage()) throw new Error('本地存储不可用。')
  const stored = await getLocalStorage({ [NEWTAB_NOTES_STORAGE_KEY]: DEFAULT_NEWTAB_NOTES_STATE })
  const raw: unknown = stored[NEWTAB_NOTES_STORAGE_KEY]
  const value = typeof raw === 'string' ? { content: raw } : raw
  if (!isPlainRecord(value) || typeof value.content !== 'string' || value.content.length > MAX_NEWTAB_NOTES_LENGTH) {
    throw new Error('便签正文无法读取，未覆盖原数据。')
  }
  return normalizeNewtabNotesState(value)
}

export async function saveNewtabNotesState(content: string, expectedContent: string): Promise<{
  status: 'saved' | 'unchanged' | 'conflict'; state: NewtabNotesState
}> {
  if (typeof expectedContent !== 'string' || typeof content !== 'string' || content.length > MAX_NEWTAB_NOTES_LENGTH) {
    throw new Error('便签正文或保存基线无效。')
  }
  return withLocalStorageTransaction(async transaction => {
    const current = await loadNewtabNotesState()
    if (current.content === content) return { status: 'unchanged', state: current }
    if (current.content !== expectedContent) return { status: 'conflict', state: current }
    const next = { content, updatedAt: Date.now() }
    await setLocalStorage({ [NEWTAB_NOTES_STORAGE_KEY]: next }, { transaction })
    return { status: 'saved', state: next }
  })
}

function createNewtabTodoId(timestamp: number): string {
  todoIdCounter += 1
  const randomSuffix =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : String(todoIdCounter)
  return `todo-${timestamp}-${todoIdCounter}-${randomSuffix}`
}

export function normalizeNewtabFocusState(raw: unknown): NewtabFocusState {
  if (!isPlainRecord(raw)) {
    return {
      items: [],
      focusMinutes: DEFAULT_NEWTAB_FOCUS_STATE.focusMinutes,
      breakMinutes: DEFAULT_NEWTAB_FOCUS_STATE.breakMinutes
    }
  }

  const normalizedItems: NewtabTodoItem[] = []
  const seenIds = new Set<string>()

  if (Array.isArray(raw.items)) {
    for (let itemIndex = 0; itemIndex < raw.items.length; itemIndex += 1) {
      if (normalizedItems.length >= MAX_NEWTAB_TODO_ITEMS) {
        break
      }

      const candidate = raw.items[itemIndex]
      if (!isPlainRecord(candidate) || typeof candidate.text !== 'string') {
        continue
      }

      const trimmedText = candidate.text.trim().slice(0, MAX_TODO_TEXT_LENGTH)
      if (!trimmedText) {
        continue
      }

      const createdAt =
        typeof candidate.createdAt === 'number' &&
        Number.isFinite(candidate.createdAt) &&
        candidate.createdAt >= 0
          ? Math.floor(candidate.createdAt)
          : 0

      const rawId = typeof candidate.id === 'string' ? candidate.id.trim() : ''
      const resolvedId =
        rawId && !seenIds.has(rawId) ? rawId : `todo-${createdAt}-${itemIndex}`
      if (seenIds.has(resolvedId)) {
        continue
      }
      seenIds.add(resolvedId)

      normalizedItems.push({
        id: resolvedId,
        text: trimmedText,
        done: Boolean(candidate.done),
        createdAt
      })
    }
  }

  const focusMinutes = clampInteger(
    raw.focusMinutes,
    DEFAULT_NEWTAB_FOCUS_STATE.focusMinutes,
    MIN_FOCUS_MINUTES,
    MAX_FOCUS_MINUTES
  )
  const breakMinutes = clampInteger(
    raw.breakMinutes,
    DEFAULT_NEWTAB_FOCUS_STATE.breakMinutes,
    MIN_BREAK_MINUTES,
    MAX_BREAK_MINUTES
  )
  const timer = normalizePomodoroTimer(raw.timer, focusMinutes, breakMinutes)

  return timer
    ? {
        items: normalizedItems,
        focusMinutes,
        breakMinutes,
        timer
      }
    : {
        items: normalizedItems,
        focusMinutes,
        breakMinutes
      }
}

export function resolvePomodoroRemainingSeconds(
  timer: NewtabPomodoroTimerState,
  now = Date.now()
): number {
  if (timer.running && typeof timer.endsAt === 'number' && Number.isFinite(timer.endsAt)) {
    return Math.max(0, Math.ceil((timer.endsAt - now) / 1000))
  }
  return Math.max(0, Math.floor(timer.remainingSeconds))
}

function normalizePomodoroTimer(
  rawTimer: unknown,
  focusMinutes: number,
  breakMinutes: number
): NewtabPomodoroTimerState | undefined {
  if (!isPlainRecord(rawTimer)) {
    return undefined
  }
  const phase: NewtabPomodoroPhase = rawTimer.phase === 'break' ? 'break' : 'focus'
  const fallbackSeconds = (phase === 'focus' ? focusMinutes : breakMinutes) * 60
  const running = Boolean(rawTimer.running)
  const endsAt =
    running && typeof rawTimer.endsAt === 'number' && Number.isFinite(rawTimer.endsAt) && rawTimer.endsAt > 0
      ? Math.floor(rawTimer.endsAt)
      : null
  const remainingSeconds = clampInteger(
    rawTimer.remainingSeconds,
    fallbackSeconds,
    0,
    MAX_FOCUS_MINUTES * 60
  )
  return {
    phase,
    running: running && endsAt !== null,
    endsAt,
    remainingSeconds
  }
}

export function addNewtabTodoItem(
  state: NewtabFocusState,
  text: string,
  now?: number
): NewtabFocusState {
  if (typeof text !== 'string' || state.items.length >= MAX_NEWTAB_TODO_ITEMS) {
    return state
  }

  const trimmedText = text.trim().slice(0, MAX_TODO_TEXT_LENGTH)
  if (!trimmedText) {
    return state
  }

  const createdAt =
    typeof now === 'number' && Number.isFinite(now) && now >= 0
      ? Math.floor(now)
      : Date.now()

  const newItem: NewtabTodoItem = {
    id: createNewtabTodoId(createdAt),
    text: trimmedText,
    done: false,
    createdAt
  }

  return {
    ...state,
    items: [newItem, ...state.items]
  }
}

export async function submitNewtabTodo(text: string): Promise<'added' | 'full'> {
  if (!text.trim()) throw new Error('待办内容不能为空')
  if (!hasChromeLocalStorage()) throw new Error('本地存储不可用')
  let added = false
  await mutateNewtabFocusState((current) => {
    const next = addNewtabTodoItem(current, text)
    added = next !== current
    return next
  })
  return added ? 'added' : 'full'
}

export function toggleNewtabTodoItem(state: NewtabFocusState, itemId: string): NewtabFocusState {
  let matched = false
  const nextItems = state.items.map((item) => {
    if (item.id !== itemId) {
      return item
    }
    matched = true
    return {
      ...item,
      done: !item.done
    }
  })

  if (!matched) {
    return state
  }

  return {
    ...state,
    items: nextItems
  }
}

export function removeNewtabTodoItem(state: NewtabFocusState, itemId: string): NewtabFocusState {
  const nextItems = state.items.filter((item) => item.id !== itemId)
  if (nextItems.length === state.items.length) {
    return state
  }

  return {
    ...state,
    items: nextItems
  }
}

export function clearCompletedNewtabTodos(state: NewtabFocusState): NewtabFocusState {
  const nextItems = state.items.filter((item) => !item.done)
  if (nextItems.length === state.items.length) {
    return state
  }

  return {
    ...state,
    items: nextItems
  }
}

export function formatPomodoroSeconds(totalSeconds: number): string {
  if (typeof totalSeconds !== 'number' || !Number.isFinite(totalSeconds) || totalSeconds <= 0) {
    return '00:00'
  }

  const clampedSeconds = Math.floor(totalSeconds)
  const minutesPart = Math.floor(clampedSeconds / 60)
  const secondsPart = clampedSeconds % 60
  return `${padTwoDigits(minutesPart)}:${padTwoDigits(secondsPart)}`
}

export async function loadNewtabFocusDetailed(): Promise<LoadNewtabFocusResult> {
  if (!hasChromeLocalStorage()) {
    return {
      ok: true,
      state: {
        items: [],
        focusMinutes: DEFAULT_NEWTAB_FOCUS_STATE.focusMinutes,
        breakMinutes: DEFAULT_NEWTAB_FOCUS_STATE.breakMinutes
      }
    }
  }

  try {
    const stored = await getLocalStorage<Record<string, unknown>>(NEWTAB_FOCUS_STORAGE_KEY)
    return {
      ok: true,
      state: normalizeNewtabFocusState(stored[NEWTAB_FOCUS_STORAGE_KEY])
    }
  } catch (error) {
    return {
      ok: false,
      state: {
        items: [],
        focusMinutes: DEFAULT_NEWTAB_FOCUS_STATE.focusMinutes,
        breakMinutes: DEFAULT_NEWTAB_FOCUS_STATE.breakMinutes
      },
      error:
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : '读取今日专注数据失败，请重试。'
    }
  }
}

export async function loadNewtabFocusState(): Promise<NewtabFocusState> {
  const result = await loadNewtabFocusDetailed()
  return result.state
}

export async function saveNewtabFocusState(
  nextState: NewtabFocusState
): Promise<NewtabFocusState> {
  const normalized = normalizeNewtabFocusState(nextState)
  if (!hasChromeLocalStorage()) {
    return normalized
  }

  await setLocalStorage({ [NEWTAB_FOCUS_STORAGE_KEY]: normalized })
  return normalized
}

export async function mutateNewtabFocusState(
  mutator: (current: NewtabFocusState) => NewtabFocusState,
  fallbackState: NewtabFocusState = DEFAULT_NEWTAB_FOCUS_STATE
): Promise<NewtabFocusState> {
  if (!hasChromeLocalStorage()) {
    return normalizeNewtabFocusState(mutator(normalizeNewtabFocusState(fallbackState)))
  }

  return withLocalStorageTransaction(async (transaction) => {
    const stored = await getLocalStorage<Record<string, unknown>>(NEWTAB_FOCUS_STORAGE_KEY)
    const current = normalizeNewtabFocusState(stored[NEWTAB_FOCUS_STORAGE_KEY])
    const candidate = mutator(current)
    if (candidate === current) {
      return current
    }
    const next = normalizeNewtabFocusState(candidate)
    await setLocalStorage({ [NEWTAB_FOCUS_STORAGE_KEY]: next }, { transaction })
    return next
  })
}

function parseHttpBookmarkDomain(rawUrl: string): string {
  try {
    const parsedUrl = new URL(rawUrl)
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return ''
    }
    return parsedUrl.hostname.replace(/^www\./i, '')
  } catch {
    return ''
  }
}

export function formatDigestRelativeDateLabel(dateAdded: number, now = Date.now()): string {
  if (typeof dateAdded !== 'number' || !Number.isFinite(dateAdded) || dateAdded <= 0) {
    return ''
  }
  const safeNow = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
  const elapsedMs = Math.max(0, safeNow - dateAdded)
  const elapsedDays = Math.floor(elapsedMs / MS_PER_DAY)

  if (elapsedDays === 0) {
    return '今天'
  }
  if (elapsedDays === 1) {
    return '昨天'
  }
  if (elapsedDays < 7) {
    return `${elapsedDays} 天前`
  }
  if (elapsedDays < 30) {
    return `${Math.floor(elapsedDays / 7)} 周前`
  }

  const savedDate = new Date(dateAdded)
  if (Number.isNaN(savedDate.getTime())) {
    return ''
  }
  const year = savedDate.getFullYear()
  const month = padTwoDigits(savedDate.getMonth() + 1)
  const day = padTwoDigits(savedDate.getDate())
  return `${year}-${month}-${day}`
}

export function formatRediscoverAgeLabel(dateAdded: number, now = Date.now()): string {
  if (typeof dateAdded !== 'number' || !Number.isFinite(dateAdded) || dateAdded <= 0) {
    return ''
  }
  const safeNow = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
  const elapsedDays = Math.floor(Math.max(0, safeNow - dateAdded) / MS_PER_DAY)

  if (elapsedDays === 0) {
    return '今天收藏'
  }
  if (elapsedDays === 1) {
    return '昨天收藏'
  }
  return `${elapsedDays} 天前收藏`
}

function collectValidDigestBookmarks(
  bookmarks: readonly NewtabDigestBookmarkLike[] | null | undefined,
  now: number
): NewtabDigestBookmarkItem[] {
  if (!Array.isArray(bookmarks) || bookmarks.length === 0) {
    return []
  }

  const seenIds = new Set<string>()
  const validItems: NewtabDigestBookmarkItem[] = []

  for (const bookmark of bookmarks) {
    if (!bookmark) {
      continue
    }
    const trimmedUrl = String(bookmark.url || '').trim()
    if (!trimmedUrl) {
      continue
    }
    const domain = parseHttpBookmarkDomain(trimmedUrl)
    if (!domain) {
      continue
    }
    const resolvedId = String(bookmark.id || '').trim() || trimmedUrl
    if (seenIds.has(resolvedId)) {
      continue
    }
    seenIds.add(resolvedId)

    const dateAdded =
      typeof bookmark.dateAdded === 'number' &&
      Number.isFinite(bookmark.dateAdded) &&
      bookmark.dateAdded > 0
        ? Math.floor(bookmark.dateAdded)
        : 0
    const trimmedTitle = String(bookmark.title || '').trim()

    validItems.push({
      id: resolvedId,
      title: trimmedTitle || domain || trimmedUrl,
      url: trimmedUrl,
      domain,
      dateAdded,
      relativeDateLabel: formatDigestRelativeDateLabel(dateAdded, now)
    })
  }

  return validItems
}

function createDeterministicRng(seed: number): () => number {
  let state = (Math.floor(seed) >>> 0) || 1
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

function shuffleDeterministically<T>(items: readonly T[], seed: number): T[] {
  const copy = [...items]
  const nextRandom = createDeterministicRng(seed)
  for (let currentIndex = copy.length - 1; currentIndex > 0; currentIndex -= 1) {
    const swapIndex = Math.floor(nextRandom() * (currentIndex + 1))
    const temp = copy[currentIndex]
    copy[currentIndex] = copy[swapIndex]
    copy[swapIndex] = temp
  }
  return copy
}

export function pickRediscoverBookmarks(
  bookmarks: readonly NewtabDigestBookmarkLike[],
  options: PickRediscoverBookmarksOptions = {}
): NewtabDigestBookmarkItem[] {
  const now =
    typeof options.now === 'number' && Number.isFinite(options.now)
      ? options.now
      : Date.now()
  const rawLimit =
    typeof options.count === 'number' && Number.isFinite(options.count)
      ? options.count
      : options.limit
  const limit =
    typeof rawLimit === 'number' && Number.isFinite(rawLimit)
      ? Math.max(0, Math.floor(rawLimit))
      : DEFAULT_REDISCOVER_LIMIT
  if (limit <= 0) {
    return []
  }

  const excludeIds = options.excludeIds
  const validItems = collectValidDigestBookmarks(bookmarks, now).filter(
    (item) => !excludeIds || !excludeIds.has(item.id)
  )
  if (validItems.length === 0) {
    return []
  }

  const minAgeDays =
    typeof options.minAgeDays === 'number' && Number.isFinite(options.minAgeDays)
      ? Math.max(0, options.minAgeDays)
      : DEFAULT_REDISCOVER_MIN_AGE_DAYS
  const minAgeMs = minAgeDays * MS_PER_DAY

  const hasExplicitRotation =
    typeof options.rotation === 'number' && Number.isFinite(options.rotation)
  const daySeed = Math.floor(now / MS_PER_DAY)
  const shuffleSeed = hasExplicitRotation
    ? typeof options.seed === 'number' && Number.isFinite(options.seed)
      ? Math.floor(options.seed)
      : daySeed
    : daySeed
  const rotation = hasExplicitRotation
    ? Math.max(0, Math.floor(options.rotation as number))
    : typeof options.seed === 'number' && Number.isFinite(options.seed)
      ? Math.abs(Math.floor(options.seed))
      : 0

  const olderPool = validItems.filter(
    (item) => item.dateAdded > 0 && now - item.dateAdded >= minAgeMs
  )
  const sortByOldestFirst = (
    left: NewtabDigestBookmarkItem,
    right: NewtabDigestBookmarkItem
  ): number => {
    const leftDate = left.dateAdded > 0 ? left.dateAdded : Number.MAX_SAFE_INTEGER
    const rightDate = right.dateAdded > 0 ? right.dateAdded : Number.MAX_SAFE_INTEGER
    if (leftDate !== rightDate) {
      return leftDate - rightDate
    }
    return left.id.localeCompare(right.id)
  }

  let orderedPool: NewtabDigestBookmarkItem[]
  if (olderPool.length >= limit || (hasExplicitRotation && olderPool.length > 0)) {
    const canonicalOlder = [...olderPool].sort((left, right) => left.id.localeCompare(right.id))
    orderedPool = shuffleDeterministically(canonicalOlder, shuffleSeed)
  } else if (olderPool.length > 0) {
    const olderIdSet = new Set(olderPool.map((item) => item.id))
    const canonicalOlder = [...olderPool].sort((left, right) => left.id.localeCompare(right.id))
    const shuffledOlder = shuffleDeterministically(canonicalOlder, shuffleSeed)
    const remainingRecent = validItems
      .filter((item) => !olderIdSet.has(item.id))
      .sort(sortByOldestFirst)
    orderedPool = [...shuffledOlder, ...remainingRecent]
  } else {
    orderedPool = [...validItems].sort(sortByOldestFirst)
  }

  const takeCount = Math.min(limit, orderedPool.length)
  const startIndex = (rotation * limit) % orderedPool.length
  const picked: NewtabDigestBookmarkItem[] = []
  for (let offset = 0; offset < takeCount; offset += 1) {
    picked.push(orderedPool[(startIndex + offset) % orderedPool.length])
  }
  return picked
}

export function getRecentlyAddedBookmarks(
  bookmarks: readonly NewtabDigestBookmarkLike[],
  limit = DEFAULT_RECENTLY_ADDED_LIMIT,
  now = Date.now()
): NewtabDigestBookmarkItem[] {
  const resolvedLimit =
    typeof limit === 'number' && Number.isFinite(limit)
      ? Math.max(0, Math.floor(limit))
      : DEFAULT_RECENTLY_ADDED_LIMIT
  if (resolvedLimit <= 0) {
    return []
  }

  const safeNow = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
  const validItems = collectValidDigestBookmarks(bookmarks, safeNow)
  if (validItems.length === 0) {
    return []
  }

  return [...validItems]
    .sort((left, right) => {
      if (right.dateAdded !== left.dateAdded) {
        return right.dateAdded - left.dateAdded
      }
      return left.id.localeCompare(right.id)
    })
    .slice(0, resolvedLimit)
}
