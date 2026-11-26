import { getLocalStorage, setLocalStorage } from '../shared/storage.js'

export const NEWTAB_WORLD_CLOCK_STORAGE_KEY = 'curatorBookmarkNewTabWorldClock'
export const MAX_WORLD_CLOCK_CITIES = 8
export const MIN_WORLD_CLOCK_CITIES = 0

export interface NewtabWorldClockCity {
  id: string
  city: string
  region: string
  timeZone: string
}

export interface WorldClockCatalogEntry extends NewtabWorldClockCity {
  keywords: readonly string[]
}

export interface NewtabWorldClockState {
  version: 1
  use24Hour: boolean
  cities: NewtabWorldClockCity[]
  updatedAt: number
}

export type WorldClockPeriod = 'work' | 'morning' | 'evening' | 'night'
export type WorldClockPeriodLabel = '工作时段' | '清晨' | '傍晚' | '夜间'
export type WorldClockDayDiffLabel = '昨天' | '今天' | '明天'

export interface CityClockSnapshot {
  city: NewtabWorldClockCity
  timeText: string
  dateLabel: string
  dayDiffLabel: WorldClockDayDiffLabel
  offsetDiffLabel: string
  offsetDiffMinutes: number
  hour24: number
  minute: number
  period: WorldClockPeriod
  periodLabel: WorldClockPeriodLabel
}

export interface WorldClockStorageResult {
  state: NewtabWorldClockState
  ok: boolean
  errorMessage: string
}

const MAX_CITY_LABEL_LENGTH = 32
const MAX_REGION_LABEL_LENGTH = 32
const MAX_CITY_ID_LENGTH = 64
const MS_PER_MINUTE = 60_000
const MS_PER_DAY = 86_400_000
const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const

export const WORLD_CLOCK_CATALOG: readonly WorldClockCatalogEntry[] = [
  {
    id: 'utc',
    city: 'UTC',
    region: '协调世界时',
    timeZone: 'UTC',
    keywords: ['UTC', 'GMT', 'Z', '协调世界时', '世界协调时', '格林尼治']
  },
  {
    id: 'beijing',
    city: '北京',
    region: '中国',
    timeZone: 'Asia/Shanghai',
    keywords: ['北京', '上海', '中国', 'Beijing', 'Shanghai', 'China', 'CST', 'BJT', 'CN']
  },
  {
    id: 'hong-kong',
    city: '香港',
    region: '中国香港',
    timeZone: 'Asia/Hong_Kong',
    keywords: ['香港', 'Hong Kong', 'HK', 'HKT']
  },
  {
    id: 'taipei',
    city: '台北',
    region: '中国台湾',
    timeZone: 'Asia/Taipei',
    keywords: ['台北', '台湾', 'Taipei', 'Taiwan', 'TW', 'CST']
  },
  {
    id: 'tokyo',
    city: '东京',
    region: '日本',
    timeZone: 'Asia/Tokyo',
    keywords: ['东京', '大阪', '日本', 'Tokyo', 'Osaka', 'Japan', 'JST', 'JP']
  },
  {
    id: 'seoul',
    city: '首尔',
    region: '韩国',
    timeZone: 'Asia/Seoul',
    keywords: ['首尔', '韩国', 'Seoul', 'Korea', 'KST', 'KR']
  },
  {
    id: 'singapore',
    city: '新加坡',
    region: '新加坡',
    timeZone: 'Asia/Singapore',
    keywords: ['新加坡', '狮城', 'Singapore', 'SGT', 'SG']
  },
  {
    id: 'kuala-lumpur',
    city: '吉隆坡',
    region: '马来西亚',
    timeZone: 'Asia/Kuala_Lumpur',
    keywords: ['吉隆坡', '马来西亚', 'Kuala Lumpur', 'Malaysia', 'MYT', 'MY']
  },
  {
    id: 'bangkok',
    city: '曼谷',
    region: '泰国',
    timeZone: 'Asia/Bangkok',
    keywords: ['曼谷', '泰国', 'Bangkok', 'Thailand', 'ICT', 'TH']
  },
  {
    id: 'ho-chi-minh',
    city: '胡志明市',
    region: '越南',
    timeZone: 'Asia/Ho_Chi_Minh',
    keywords: ['胡志明市', '西贡', '越南', 'Ho Chi Minh', 'Saigon', 'Vietnam', 'ICT', 'VN']
  },
  {
    id: 'jakarta',
    city: '雅加达',
    region: '印度尼西亚',
    timeZone: 'Asia/Jakarta',
    keywords: ['雅加达', '印尼', '印度尼西亚', 'Jakarta', 'Indonesia', 'WIB', 'ID']
  },
  {
    id: 'manila',
    city: '马尼拉',
    region: '菲律宾',
    timeZone: 'Asia/Manila',
    keywords: ['马尼拉', '菲律宾', 'Manila', 'Philippines', 'PHT', 'PH']
  },
  {
    id: 'bengaluru',
    city: '班加罗尔',
    region: '印度',
    timeZone: 'Asia/Kolkata',
    keywords: [
      '班加罗尔',
      '新德里',
      '孟买',
      '加尔各答',
      '印度',
      'Bengaluru',
      'Bangalore',
      'Delhi',
      'Mumbai',
      'Kolkata',
      'India',
      'IST',
      'IN'
    ]
  },
  {
    id: 'kathmandu',
    city: '加德满都',
    region: '尼泊尔',
    timeZone: 'Asia/Kathmandu',
    keywords: ['加德满都', '尼泊尔', 'Kathmandu', 'Nepal', 'NPT', 'NP']
  },
  {
    id: 'dubai',
    city: '迪拜',
    region: '阿联酋',
    timeZone: 'Asia/Dubai',
    keywords: ['迪拜', '阿布扎比', '阿联酋', 'Dubai', 'Abu Dhabi', 'UAE', 'GST', 'AE']
  },
  {
    id: 'riyadh',
    city: '利雅得',
    region: '沙特阿拉伯',
    timeZone: 'Asia/Riyadh',
    keywords: ['利雅得', '沙特', '沙特阿拉伯', 'Riyadh', 'Saudi Arabia', 'AST', 'SA']
  },
  {
    id: 'tel-aviv',
    city: '特拉维夫',
    region: '以色列',
    timeZone: 'Asia/Jerusalem',
    keywords: ['特拉维夫', '耶路撒冷', '以色列', 'Tel Aviv', 'Jerusalem', 'Israel', 'IST', 'IDT', 'IL']
  },
  {
    id: 'london',
    city: '伦敦',
    region: '英国',
    timeZone: 'Europe/London',
    keywords: ['伦敦', '英国', 'London', 'UK', 'Britain', 'GMT', 'BST', 'GB']
  },
  {
    id: 'dublin',
    city: '都柏林',
    region: '爱尔兰',
    timeZone: 'Europe/Dublin',
    keywords: ['都柏林', '爱尔兰', 'Dublin', 'Ireland', 'GMT', 'IST', 'IE']
  },
  {
    id: 'lisbon',
    city: '里斯本',
    region: '葡萄牙',
    timeZone: 'Europe/Lisbon',
    keywords: ['里斯本', '葡萄牙', 'Lisbon', 'Portugal', 'WET', 'WEST', 'PT']
  },
  {
    id: 'paris',
    city: '巴黎',
    region: '法国',
    timeZone: 'Europe/Paris',
    keywords: ['巴黎', '法国', 'Paris', 'France', 'CET', 'CEST', 'FR']
  },
  {
    id: 'berlin',
    city: '柏林',
    region: '德国',
    timeZone: 'Europe/Berlin',
    keywords: ['柏林', '法兰克福', '慕尼黑', '德国', 'Berlin', 'Frankfurt', 'Munich', 'Germany', 'CET', 'CEST', 'DE']
  },
  {
    id: 'amsterdam',
    city: '阿姆斯特丹',
    region: '荷兰',
    timeZone: 'Europe/Amsterdam',
    keywords: ['阿姆斯特丹', '荷兰', 'Amsterdam', 'Netherlands', 'CET', 'CEST', 'NL']
  },
  {
    id: 'zurich',
    city: '苏黎世',
    region: '瑞士',
    timeZone: 'Europe/Zurich',
    keywords: ['苏黎世', '日内瓦', '瑞士', 'Zurich', 'Geneva', 'Switzerland', 'CET', 'CEST', 'CH']
  },
  {
    id: 'madrid',
    city: '马德里',
    region: '西班牙',
    timeZone: 'Europe/Madrid',
    keywords: ['马德里', '巴塞罗那', '西班牙', 'Madrid', 'Barcelona', 'Spain', 'CET', 'CEST', 'ES']
  },
  {
    id: 'rome',
    city: '罗马',
    region: '意大利',
    timeZone: 'Europe/Rome',
    keywords: ['罗马', '米兰', '意大利', 'Rome', 'Milan', 'Italy', 'CET', 'CEST', 'IT']
  },
  {
    id: 'stockholm',
    city: '斯德哥尔摩',
    region: '瑞典',
    timeZone: 'Europe/Stockholm',
    keywords: ['斯德哥尔摩', '瑞典', 'Stockholm', 'Sweden', 'CET', 'CEST', 'SE']
  },
  {
    id: 'warsaw',
    city: '华沙',
    region: '波兰',
    timeZone: 'Europe/Warsaw',
    keywords: ['华沙', '波兰', 'Warsaw', 'Poland', 'CET', 'CEST', 'PL']
  },
  {
    id: 'helsinki',
    city: '赫尔辛基',
    region: '芬兰',
    timeZone: 'Europe/Helsinki',
    keywords: ['赫尔辛基', '芬兰', 'Helsinki', 'Finland', 'EET', 'EEST', 'FI']
  },
  {
    id: 'istanbul',
    city: '伊斯坦布尔',
    region: '土耳其',
    timeZone: 'Europe/Istanbul',
    keywords: ['伊斯坦布尔', '土耳其', 'Istanbul', 'Turkey', 'TRT', 'TR']
  },
  {
    id: 'moscow',
    city: '莫斯科',
    region: '俄罗斯',
    timeZone: 'Europe/Moscow',
    keywords: ['莫斯科', '俄罗斯', 'Moscow', 'Russia', 'MSK', 'RU']
  },
  {
    id: 'cairo',
    city: '开罗',
    region: '埃及',
    timeZone: 'Africa/Cairo',
    keywords: ['开罗', '埃及', 'Cairo', 'Egypt', 'EET', 'EG']
  },
  {
    id: 'johannesburg',
    city: '约翰内斯堡',
    region: '南非',
    timeZone: 'Africa/Johannesburg',
    keywords: ['约翰内斯堡', '开普敦', '南非', 'Johannesburg', 'Cape Town', 'South Africa', 'SAST', 'ZA']
  },
  {
    id: 'new-york',
    city: '纽约',
    region: '美国',
    timeZone: 'America/New_York',
    keywords: ['纽约', '波士顿', '华盛顿', '美东', '美国', 'New York', 'NYC', 'Boston', 'EST', 'EDT', 'ET', 'US']
  },
  {
    id: 'toronto',
    city: '多伦多',
    region: '加拿大',
    timeZone: 'America/Toronto',
    keywords: ['多伦多', '蒙特利尔', '加拿大', 'Toronto', 'Montreal', 'Canada', 'EST', 'EDT', 'CA']
  },
  {
    id: 'chicago',
    city: '芝加哥',
    region: '美国',
    timeZone: 'America/Chicago',
    keywords: ['芝加哥', '奥斯汀', '美中', '美国', 'Chicago', 'Austin', 'Dallas', 'CST', 'CDT', 'CT', 'US']
  },
  {
    id: 'denver',
    city: '丹佛',
    region: '美国',
    timeZone: 'America/Denver',
    keywords: ['丹佛', '盐湖城', '山地时间', '美国', 'Denver', 'MST', 'MDT', 'MT', 'US']
  },
  {
    id: 'san-francisco',
    city: '旧金山',
    region: '美国',
    timeZone: 'America/Los_Angeles',
    keywords: [
      '旧金山',
      '硅谷',
      '洛杉矶',
      '西雅图',
      '美西',
      '美国',
      'San Francisco',
      'SF',
      'Silicon Valley',
      'Los Angeles',
      'LA',
      'Seattle',
      'PST',
      'PDT',
      'PT',
      'US'
    ]
  },
  {
    id: 'vancouver',
    city: '温哥华',
    region: '加拿大',
    timeZone: 'America/Vancouver',
    keywords: ['温哥华', '加拿大', 'Vancouver', 'Canada', 'PST', 'PDT', 'CA']
  },
  {
    id: 'mexico-city',
    city: '墨西哥城',
    region: '墨西哥',
    timeZone: 'America/Mexico_City',
    keywords: ['墨西哥城', '墨西哥', 'Mexico City', 'Mexico', 'CST', 'MX']
  },
  {
    id: 'sao-paulo',
    city: '圣保罗',
    region: '巴西',
    timeZone: 'America/Sao_Paulo',
    keywords: ['圣保罗', '里约', '巴西', 'Sao Paulo', 'Brazil', 'BRT', 'BR']
  },
  {
    id: 'buenos-aires',
    city: '布宜诺斯艾利斯',
    region: '阿根廷',
    timeZone: 'America/Argentina/Buenos_Aires',
    keywords: ['布宜诺斯艾利斯', '阿根廷', 'Buenos Aires', 'Argentina', 'ART', 'AR']
  },
  {
    id: 'honolulu',
    city: '檀香山',
    region: '美国夏威夷',
    timeZone: 'Pacific/Honolulu',
    keywords: ['檀香山', '火奴鲁鲁', '夏威夷', 'Honolulu', 'Hawaii', 'HST', 'US']
  },
  {
    id: 'sydney',
    city: '悉尼',
    region: '澳大利亚',
    timeZone: 'Australia/Sydney',
    keywords: ['悉尼', '墨尔本', '澳大利亚', '澳洲', 'Sydney', 'Melbourne', 'Australia', 'AEST', 'AEDT', 'AU']
  },
  {
    id: 'auckland',
    city: '奥克兰',
    region: '新西兰',
    timeZone: 'Pacific/Auckland',
    keywords: ['奥克兰', '惠灵顿', '新西兰', 'Auckland', 'Wellington', 'New Zealand', 'NZST', 'NZDT', 'NZ']
  }
]

const CATALOG_BY_TIMEZONE = new Map<string, WorldClockCatalogEntry>(
  WORLD_CLOCK_CATALOG.map((entry) => [entry.timeZone, entry])
)

const DEFAULT_STARTER_TIMEZONES = [
  'Asia/Shanghai',
  'Asia/Tokyo',
  'Europe/London',
  'America/New_York'
] as const

export const DEFAULT_WORLD_CLOCK_CITIES: readonly NewtabWorldClockCity[] =
  DEFAULT_STARTER_TIMEZONES.map((timeZone) => {
    const entry = CATALOG_BY_TIMEZONE.get(timeZone)!
    return {
      id: entry.id,
      city: entry.city,
      region: entry.region,
      timeZone: entry.timeZone
    }
  })

export function createDefaultNewtabWorldClockState(nowMs: number = 0): NewtabWorldClockState {
  return {
    version: 1,
    use24Hour: true,
    cities: DEFAULT_WORLD_CLOCK_CITIES.map((entry) => ({ ...entry })),
    updatedAt: normalizeTimestamp(nowMs)
  }
}

export const DEFAULT_NEWTAB_WORLD_CLOCK_STATE: NewtabWorldClockState =
  createDefaultNewtabWorldClockState(0)

const formatterCache = new Map<string, Intl.DateTimeFormat>()
const canonicalTimeZoneCache = new Map<string, string>()
const MAX_TIMEZONE_CACHE_SIZE = 512
const MAX_WORLD_CLOCK_SCAN_ITEMS = 64

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeTimestamp(rawTimestamp: unknown): number {
  if (typeof rawTimestamp !== 'number' || !Number.isFinite(rawTimestamp) || rawTimestamp < 0) {
    return 0
  }
  return Math.floor(rawTimestamp)
}

function sanitizeLabel(rawValue: unknown, maxLength: number): string {
  if (typeof rawValue !== 'string') {
    return ''
  }
  return rawValue
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
}

function deriveCityFallbackFromTimeZone(timeZone: string): string {
  const catalogEntry = CATALOG_BY_TIMEZONE.get(timeZone)
  if (catalogEntry) {
    return catalogEntry.city
  }
  const segments = timeZone.split('/')
  const tail = segments[segments.length - 1] ?? timeZone
  return sanitizeLabel(tail.replace(/_/g, ' '), MAX_CITY_LABEL_LENGTH) || timeZone
}

function deriveIdFromTimeZone(timeZone: string): string {
  const catalogEntry = CATALOG_BY_TIMEZONE.get(timeZone)
  if (catalogEntry) {
    return catalogEntry.id
  }
  const slug = timeZone
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_CITY_ID_LENGTH)
  return slug || 'tz-city'
}

function padTwoDigits(value: number): string {
  return String(value).padStart(2, '0')
}

function hasChromeLocalStorage(): boolean {
  return (
    typeof globalThis.chrome !== 'undefined' &&
    typeof globalThis.chrome?.storage?.local?.get === 'function' &&
    typeof globalThis.chrome?.storage?.local?.set === 'function'
  )
}

function getBrowserLocalStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage !== 'undefined' && globalThis.localStorage !== null) {
      return globalThis.localStorage
    }
  } catch {
    return null
  }
  return null
}

function readFallbackStorageValue(): unknown {
  const storage = getBrowserLocalStorage()
  if (!storage) {
    return undefined
  }
  try {
    const rawText = storage.getItem(NEWTAB_WORLD_CLOCK_STORAGE_KEY)
    return rawText ? JSON.parse(rawText) : undefined
  } catch {
    return undefined
  }
}

function writeFallbackStorageValue(state: NewtabWorldClockState): void {
  const storage = getBrowserLocalStorage()
  if (!storage) {
    return
  }
  storage.setItem(NEWTAB_WORLD_CLOCK_STORAGE_KEY, JSON.stringify(state))
}

export function canonicalizeIanaTimeZone(timeZone: unknown): string {
  if (typeof timeZone !== 'string') {
    return ''
  }
  const trimmed = timeZone.trim()
  if (!trimmed || trimmed !== timeZone || trimmed.length > 80) {
    return ''
  }
  const cached = canonicalTimeZoneCache.get(trimmed)
  if (cached !== undefined) {
    return cached
  }
  try {
    const resolved =
      new Intl.DateTimeFormat('en-US', { timeZone: trimmed }).resolvedOptions().timeZone || trimmed
    if (canonicalTimeZoneCache.size < MAX_TIMEZONE_CACHE_SIZE) {
      canonicalTimeZoneCache.set(trimmed, resolved)
      if (resolved !== trimmed && canonicalTimeZoneCache.size < MAX_TIMEZONE_CACHE_SIZE) {
        canonicalTimeZoneCache.set(resolved, resolved)
      }
    }
    return resolved
  } catch {
    return ''
  }
}

export function isValidIanaTimeZone(timeZone: unknown): timeZone is string {
  return canonicalizeIanaTimeZone(timeZone).length > 0
}

export function resolveLocalTimeZone(candidate?: string): string {
  if (candidate && isValidIanaTimeZone(candidate)) {
    return candidate
  }
  try {
    const detected = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (isValidIanaTimeZone(detected)) {
      return detected
    }
  } catch {
    return 'UTC'
  }
  return 'UTC'
}

function getZonedDatePartsFormatter(timeZone: string): Intl.DateTimeFormat {
  const existing = formatterCache.get(timeZone)
  if (existing) {
    return existing
  }
  const created = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  })
  formatterCache.set(timeZone, created)
  return created
}

interface ZonedDateParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

function extractZonedDateParts(timeZone: string, epochMs: number): ZonedDateParts {
  const safeTimeZone = isValidIanaTimeZone(timeZone) ? timeZone : 'UTC'
  const safeEpochMs = Number.isFinite(epochMs) ? epochMs : Date.now()
  const formatter = getZonedDatePartsFormatter(safeTimeZone)
  const parts = formatter.formatToParts(new Date(safeEpochMs))

  let year = 1970
  let month = 1
  let day = 1
  let hour = 0
  let minute = 0
  let second = 0

  for (const part of parts) {
    const numeric = Number(part.value)
    if (!Number.isFinite(numeric)) {
      continue
    }
    if (part.type === 'year') {
      year = numeric
    } else if (part.type === 'month') {
      month = numeric
    } else if (part.type === 'day') {
      day = numeric
    } else if (part.type === 'hour') {
      hour = numeric % 24
    } else if (part.type === 'minute') {
      minute = numeric
    } else if (part.type === 'second') {
      second = numeric
    }
  }

  return { year, month, day, hour, minute, second }
}

export function getTimeZoneOffsetMinutes(timeZone: string, targetEpochMs: number): number {
  const safeEpochMs = Number.isFinite(targetEpochMs) ? targetEpochMs : Date.now()
  const flooredSecondMs = Math.floor(safeEpochMs / 1000) * 1000
  const parts = extractZonedDateParts(timeZone, flooredSecondMs)
  const zonedAsUtcMs = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  )
  return Math.round((zonedAsUtcMs - flooredSecondMs) / MS_PER_MINUTE)
}

export function formatOffsetDiffMinutes(diffMinutes: number): string {
  if (!Number.isFinite(diffMinutes) || Math.round(diffMinutes) === 0) {
    return '本地'
  }
  const rounded = Math.round(diffMinutes)
  const sign = rounded > 0 ? '+' : '-'
  const absMinutes = Math.abs(rounded)
  if (absMinutes % 60 === 0) {
    return `${sign}${absMinutes / 60}h`
  }
  if (absMinutes % 15 === 0) {
    return `${sign}${Number((absMinutes / 60).toFixed(2))}h`
  }
  const hours = Math.floor(absMinutes / 60)
  const remainderMinutes = absMinutes % 60
  return hours > 0 ? `${sign}${hours}h${remainderMinutes}m` : `${sign}${remainderMinutes}m`
}

export function formatScrubOffsetLabel(offsetMinutes: number): string {
  if (!Number.isFinite(offsetMinutes) || Math.round(offsetMinutes) === 0) {
    return '当前时刻'
  }
  return formatOffsetDiffMinutes(offsetMinutes)
}

function classifyClockPeriod(hour24: number): {
  period: WorldClockPeriod
  periodLabel: WorldClockPeriodLabel
} {
  if (hour24 >= 9 && hour24 <= 17) {
    return { period: 'work', periodLabel: '工作时段' }
  }
  if (hour24 >= 6 && hour24 <= 8) {
    return { period: 'morning', periodLabel: '清晨' }
  }
  if (hour24 >= 18 && hour24 <= 21) {
    return { period: 'evening', periodLabel: '傍晚' }
  }
  return { period: 'night', periodLabel: '夜间' }
}

function formatClockTimeText(hour24: number, minute: number, use24Hour: boolean): string {
  if (use24Hour) {
    return `${padTwoDigits(hour24)}:${padTwoDigits(minute)}`
  }
  const periodSuffix = hour24 >= 12 ? 'PM' : 'AM'
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12
  return `${padTwoDigits(hour12)}:${padTwoDigits(minute)} ${periodSuffix}`
}

export function formatCityClockSnapshot(
  city: NewtabWorldClockCity,
  targetEpochMs: number,
  localTimeZone?: string,
  use24Hour: boolean = true
): CityClockSnapshot {
  const safeEpochMs = Number.isFinite(targetEpochMs) ? targetEpochMs : Date.now()
  const resolvedLocalZone = resolveLocalTimeZone(localTimeZone)
  const resolvedCityZone = isValidIanaTimeZone(city.timeZone) ? city.timeZone : 'UTC'

  const cityParts = extractZonedDateParts(resolvedCityZone, safeEpochMs)
  const localParts = extractZonedDateParts(resolvedLocalZone, safeEpochMs)

  const cityDayUtcMs = Date.UTC(cityParts.year, cityParts.month - 1, cityParts.day)
  const localDayUtcMs = Date.UTC(localParts.year, localParts.month - 1, localParts.day)
  const dayDelta = Math.round((cityDayUtcMs - localDayUtcMs) / MS_PER_DAY)

  let dayDiffLabel: WorldClockDayDiffLabel = '今天'
  if (dayDelta < 0) {
    dayDiffLabel = '昨天'
  } else if (dayDelta > 0) {
    dayDiffLabel = '明天'
  }

  const weekdayIndex = new Date(cityDayUtcMs).getUTCDay()
  const weekdayLabel = WEEKDAY_LABELS[weekdayIndex] ?? ''
  const dateLabel = `${padTwoDigits(cityParts.month)}/${padTwoDigits(cityParts.day)} ${weekdayLabel}`

  const cityOffsetMinutes = getTimeZoneOffsetMinutes(resolvedCityZone, safeEpochMs)
  const localOffsetMinutes = getTimeZoneOffsetMinutes(resolvedLocalZone, safeEpochMs)
  const offsetDiffMinutes = cityOffsetMinutes - localOffsetMinutes
  const offsetDiffLabel = formatOffsetDiffMinutes(offsetDiffMinutes)

  const { period, periodLabel } = classifyClockPeriod(cityParts.hour)
  const timeText = formatClockTimeText(cityParts.hour, cityParts.minute, use24Hour)

  return {
    city,
    timeText,
    dateLabel,
    dayDiffLabel,
    offsetDiffLabel,
    offsetDiffMinutes,
    hour24: cityParts.hour,
    minute: cityParts.minute,
    period,
    periodLabel
  }
}

function normalizeCityRecord(
  rawCity: unknown,
  seenTimeZones: Set<string>,
  seenIds: Set<string>
): NewtabWorldClockCity | null {
  if (!isPlainRecord(rawCity)) {
    return null
  }
  const rawTimeZone = typeof rawCity.timeZone === 'string' ? rawCity.timeZone : ''
  const canonicalTimeZone = canonicalizeIanaTimeZone(rawTimeZone)
  const zoneKey = canonicalTimeZone.toLowerCase()
  if (!canonicalTimeZone || seenTimeZones.has(zoneKey)) {
    return null
  }

  const catalogEntry = CATALOG_BY_TIMEZONE.get(canonicalTimeZone)
  const cityLabel =
    sanitizeLabel(rawCity.city, MAX_CITY_LABEL_LENGTH) ||
    deriveCityFallbackFromTimeZone(canonicalTimeZone)
  const regionLabel =
    sanitizeLabel(rawCity.region, MAX_REGION_LABEL_LENGTH) || (catalogEntry?.region ?? '')

  const rawId = sanitizeLabel(rawCity.id, MAX_CITY_ID_LENGTH)
  let resolvedId = rawId || deriveIdFromTimeZone(canonicalTimeZone)
  if (seenIds.has(resolvedId)) {
    let suffix = 2
    while (seenIds.has(`${resolvedId}-${suffix}`)) {
      suffix += 1
    }
    resolvedId = `${resolvedId}-${suffix}`
  }

  seenTimeZones.add(zoneKey)
  seenIds.add(resolvedId)
  return {
    id: resolvedId,
    city: cityLabel,
    region: regionLabel,
    timeZone: canonicalTimeZone
  }
}

export function normalizeNewtabWorldClockState(raw: unknown): NewtabWorldClockState {
  if (!isPlainRecord(raw) || !Array.isArray(raw.cities)) {
    return createDefaultNewtabWorldClockState(0)
  }

  const use24Hour = typeof raw.use24Hour === 'boolean' ? raw.use24Hour : true
  const updatedAt = normalizeTimestamp(raw.updatedAt)
  const seenTimeZones = new Set<string>()
  const seenIds = new Set<string>()
  const normalizedCities: NewtabWorldClockCity[] = []

  for (const candidate of raw.cities.slice(0, MAX_WORLD_CLOCK_SCAN_ITEMS)) {
    if (normalizedCities.length >= MAX_WORLD_CLOCK_CITIES) {
      break
    }
    const normalized = normalizeCityRecord(candidate, seenTimeZones, seenIds)
    if (normalized) {
      normalizedCities.push(normalized)
    }
  }

  return {
    version: 1,
    use24Hour,
    cities: normalizedCities,
    updatedAt
  }
}

export function addWorldClockCity(
  state: NewtabWorldClockState,
  catalogCity: Pick<NewtabWorldClockCity, 'id' | 'city' | 'region' | 'timeZone'>,
  nowMs: number = Date.now()
): NewtabWorldClockState {
  if (state.cities.length >= MAX_WORLD_CLOCK_CITIES) {
    return state
  }
  const canonicalTimeZone = canonicalizeIanaTimeZone(
    typeof catalogCity.timeZone === 'string' ? catalogCity.timeZone.trim() : ''
  )
  if (!canonicalTimeZone) {
    return state
  }
  if (
    state.cities.some((existing) => existing.timeZone.toLowerCase() === canonicalTimeZone.toLowerCase())
  ) {
    return state
  }

  const seenTimeZones = new Set(state.cities.map((existing) => existing.timeZone.toLowerCase()))
  const seenIds = new Set(state.cities.map((existing) => existing.id))
  const normalizedCity = normalizeCityRecord(
    {
      id: catalogCity.id,
      city: catalogCity.city,
      region: catalogCity.region,
      timeZone: canonicalTimeZone
    },
    seenTimeZones,
    seenIds
  )
  if (!normalizedCity) {
    return state
  }

  return {
    version: 1,
    use24Hour: state.use24Hour,
    cities: [...state.cities, normalizedCity],
    updatedAt: normalizeTimestamp(nowMs)
  }
}

export function removeWorldClockCity(
  state: NewtabWorldClockState,
  timeZone: string,
  nowMs: number = Date.now()
): NewtabWorldClockState {
  if (!timeZone || state.cities.length <= MIN_WORLD_CLOCK_CITIES) {
    return state
  }
  const nextCities = state.cities.filter((entry) => entry.timeZone !== timeZone)
  if (nextCities.length === state.cities.length) {
    return state
  }
  return {
    version: 1,
    use24Hour: state.use24Hour,
    cities: nextCities,
    updatedAt: normalizeTimestamp(nowMs)
  }
}

export function moveWorldClockCity(
  state: NewtabWorldClockState,
  timeZone: string,
  direction: 'up' | 'down',
  nowMs: number = Date.now()
): NewtabWorldClockState {
  const currentIndex = state.cities.findIndex((entry) => entry.timeZone === timeZone)
  if (currentIndex < 0) {
    return state
  }
  const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1
  if (targetIndex < 0 || targetIndex >= state.cities.length) {
    return state
  }

  const nextCities = [...state.cities]
  const currentEntry = nextCities[currentIndex]
  nextCities[currentIndex] = nextCities[targetIndex]
  nextCities[targetIndex] = currentEntry

  return {
    version: 1,
    use24Hour: state.use24Hour,
    cities: nextCities,
    updatedAt: normalizeTimestamp(nowMs)
  }
}

export function toggleWorldClock24Hour(
  state: NewtabWorldClockState,
  nowMs: number = Date.now()
): NewtabWorldClockState {
  return {
    version: 1,
    use24Hour: !state.use24Hour,
    cities: state.cities,
    updatedAt: normalizeTimestamp(nowMs)
  }
}

function scoreCatalogMatch(entry: WorldClockCatalogEntry, tokens: readonly string[]): number {
  const cityLower = entry.city.toLocaleLowerCase()
  const regionLower = entry.region.toLocaleLowerCase()
  const timeZoneLower = entry.timeZone.toLocaleLowerCase()
  const idLower = entry.id.toLocaleLowerCase()
  const keywordsLower = entry.keywords.map((keyword) => keyword.toLocaleLowerCase())

  let totalScore = 0
  for (const token of tokens) {
    if (cityLower === token || keywordsLower.some((keyword) => keyword === token)) {
      totalScore += 100
      continue
    }
    if (cityLower.startsWith(token) || keywordsLower.some((keyword) => keyword.startsWith(token))) {
      totalScore += 60
      continue
    }
    if (
      cityLower.includes(token) ||
      regionLower.includes(token) ||
      timeZoneLower.includes(token) ||
      idLower.includes(token) ||
      keywordsLower.some((keyword) => keyword.includes(token))
    ) {
      totalScore += 20
      continue
    }
    return 0
  }
  return totalScore
}

export function searchWorldClockCatalog(
  query: string,
  excludeTimeZones?: Iterable<string> | readonly string[]
): WorldClockCatalogEntry[] {
  const excludedSet = new Set<string>(excludeTimeZones ?? [])
  const candidates = WORLD_CLOCK_CATALOG.filter((entry) => !excludedSet.has(entry.timeZone))

  const normalizedQuery = typeof query === 'string' ? query.trim().toLocaleLowerCase() : ''
  if (!normalizedQuery) {
    return candidates
  }

  const tokens = normalizedQuery.split(/\s+/).filter(Boolean)
  if (tokens.length === 0) {
    return candidates
  }

  const scored = candidates
    .map((entry, index) => ({
      entry,
      index,
      score: scoreCatalogMatch(entry, tokens)
    }))
    .filter((item) => item.score > 0)

  scored.sort((left, right) => {
    if (right.score !== left.score) {
      return right.score - left.score
    }
    return left.index - right.index
  })

  return scored.map((item) => item.entry)
}

export function buildMultiTimezoneShareText(
  snapshots: readonly CityClockSnapshot[],
  offsetMinutes: number = 0
): string {
  if (snapshots.length === 0) {
    return ''
  }
  const roundedOffset = Number.isFinite(offsetMinutes) ? Math.round(offsetMinutes) : 0
  const headerTag =
    roundedOffset === 0 ? '当前时刻' : `${formatScrubOffsetLabel(roundedOffset)} 预览`
  const segments = snapshots.map(
    (snapshot) => `${snapshot.city.city} ${snapshot.timeText}（${snapshot.dayDiffLabel}）`
  )
  return `跨时区参考（${headerTag}）：${segments.join(' · ')}`
}

export function buildSingleCityShareText(
  snapshot: CityClockSnapshot,
  offsetMinutes: number = 0
): string {
  const roundedOffset = Number.isFinite(offsetMinutes) ? Math.round(offsetMinutes) : 0
  const previewSuffix =
    roundedOffset === 0 ? '' : ` · ${formatScrubOffsetLabel(roundedOffset)} 预览`
  return `${snapshot.city.city} ${snapshot.timeText}（${snapshot.dateLabel} · ${snapshot.dayDiffLabel}${previewSuffix}）`
}

export async function loadNewtabWorldClockDetailed(): Promise<WorldClockStorageResult> {
  if (!hasChromeLocalStorage()) {
    try {
      return {
        state: normalizeNewtabWorldClockState(readFallbackStorageValue()),
        ok: true,
        errorMessage: ''
      }
    } catch (error) {
      const errorMessage =
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : '读取世界时钟数据失败，请重试'
      return {
        state: createDefaultNewtabWorldClockState(0),
        ok: false,
        errorMessage
      }
    }
  }

  try {
    const stored = await getLocalStorage<Record<string, unknown>>(NEWTAB_WORLD_CLOCK_STORAGE_KEY)
    return {
      state: normalizeNewtabWorldClockState(stored[NEWTAB_WORLD_CLOCK_STORAGE_KEY]),
      ok: true,
      errorMessage: ''
    }
  } catch (error) {
    const errorMessage =
      error instanceof Error && error.message.trim()
        ? error.message.trim()
        : '读取世界时钟数据失败，请重试'
    return {
      state: createDefaultNewtabWorldClockState(0),
      ok: false,
      errorMessage
    }
  }
}

export async function saveNewtabWorldClockState(
  state: NewtabWorldClockState
): Promise<WorldClockStorageResult> {
  const normalized = normalizeNewtabWorldClockState(state)
  if (!hasChromeLocalStorage()) {
    try {
      writeFallbackStorageValue(normalized)
      return {
        state: normalized,
        ok: true,
        errorMessage: ''
      }
    } catch (error) {
      const errorMessage =
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : '保存世界时钟设置失败，请重试'
      return {
        state: normalized,
        ok: false,
        errorMessage
      }
    }
  }

  try {
    await setLocalStorage({ [NEWTAB_WORLD_CLOCK_STORAGE_KEY]: normalized })
    return {
      state: normalized,
      ok: true,
      errorMessage: ''
    }
  } catch (error) {
    const errorMessage =
      error instanceof Error && error.message.trim()
        ? error.message.trim()
        : '保存世界时钟设置失败，请重试'
    return {
      state: normalized,
      ok: false,
      errorMessage
    }
  }
}
