import { getLocalStorage, setLocalStorage } from '../shared/storage.js'

export const NEWTAB_CLOCK_PREFS_STORAGE_KEY = 'curatorBookmarkNewTabClockPrefs'
export const MAX_NEWTAB_CLOCK_GREETING_NAME_LENGTH = 20

export interface NewtabClockPrefs {
  use24Hour: boolean
  showSeconds: boolean
  showGreeting: boolean
  showLunar: boolean
  greetingName: string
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
  greetingName: ''
}

export interface NewtabClockSnapshot {
  timeText: string
  secondsText: string
  periodText: string
  dateText: string
  lunarText: string
  greetingText: string
}

const WEEKDAY_LABELS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'] as const
const CHINESE_LUNAR_DIGITS = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'] as const

let cachedChineseLunarFormatterCtor: typeof Intl.DateTimeFormat | null = null
let cachedChineseLunarFormatter: Intl.DateTimeFormat | null = null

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
    greetingName: DEFAULT_NEWTAB_CLOCK_PREFS.greetingName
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
    greetingName: normalizeClockGreetingName(raw.greetingName)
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
