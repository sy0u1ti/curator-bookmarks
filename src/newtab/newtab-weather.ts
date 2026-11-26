import { getLocalStorage, setLocalStorage } from '../shared/storage.js'

export const NEWTAB_WEATHER_PREFS_STORAGE_KEY = 'curatorBookmarkNewTabWeatherPrefs'
export const NEWTAB_WEATHER_CACHE_STORAGE_KEY = 'curatorBookmarkNewTabWeatherCache'
export const NEWTAB_WEATHER_CACHE_TTL_MS = 30 * 60 * 1000
export const UNKNOWN_WEATHER_CODE = -1
export const WEATHER_GEOCODING_ORIGIN_PATTERN = 'https://geocoding-api.open-meteo.com/*'
export const WEATHER_FORECAST_ORIGIN_PATTERN = 'https://api.open-meteo.com/*'
export const WEATHER_HOST_PERMISSION_ORIGINS: readonly string[] = [
  WEATHER_GEOCODING_ORIGIN_PATTERN,
  WEATHER_FORECAST_ORIGIN_PATTERN
]
export const WEATHER_DATA_SOURCE_LABEL = 'Open-Meteo'

export interface WeatherHostPermissionsApi {
  contains?: (
    permissions: chrome.permissions.Permissions,
    callback?: (result: boolean) => void
  ) => unknown
  request?: (
    permissions: chrome.permissions.Permissions,
    callback?: (granted: boolean) => void
  ) => unknown
}

export interface WeatherPermissionOptions {
  permissionsApi?: WeatherHostPermissionsApi | null
  runtime?: { lastError?: { message?: string } } | null
}

export interface WeatherFetchOptions extends WeatherPermissionOptions {
  skipPermissionCheck?: boolean
}

export class WeatherHostPermissionError extends Error {
  readonly code = 'HOST_PERMISSION_REQUIRED' as const
  readonly origins: readonly string[] = [...WEATHER_HOST_PERMISSION_ORIGINS]

  constructor(message = `未授予 ${WEATHER_DATA_SOURCE_LABEL} 网络访问权限`) {
    super(message)
    this.name = 'WeatherHostPermissionError'
  }
}

export function isWeatherHostPermissionError(error: unknown): error is WeatherHostPermissionError {
  return (
    error instanceof WeatherHostPermissionError ||
    (typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: unknown }).code === 'HOST_PERMISSION_REQUIRED')
  )
}

export type NewtabWeatherUnit = 'c' | 'f'

export interface NewtabWeatherLocation {
  name: string
  admin1?: string
  country?: string
  latitude: number
  longitude: number
  timezone?: string
}

export interface NewtabWeatherPrefs {
  location: NewtabWeatherLocation | null
  unit: NewtabWeatherUnit
}

export interface NewtabWeatherDayForecast {
  date: string
  weatherCode: number
  tempMaxC: number
  tempMinC: number
}

export interface NewtabWeatherSnapshot {
  locationKey: string
  fetchedAt: number
  temperatureC: number
  apparentTemperatureC: number
  humidity: number
  windSpeedKmh: number
  weatherCode: number
  isDay: boolean
  daily: NewtabWeatherDayForecast[]
}

export type NewtabWeatherIconKey =
  | 'sun'
  | 'moon'
  | 'cloud-sun'
  | 'cloud'
  | 'fog'
  | 'drizzle'
  | 'rain'
  | 'snow'
  | 'storm'

export interface NewtabWeatherCodeDescription {
  label: string
  icon: NewtabWeatherIconKey
}

export const DEFAULT_NEWTAB_WEATHER_PREFS: NewtabWeatherPrefs = {
  location: null,
  unit: 'c'
}

export const WEATHER_PRESET_CITIES: readonly NewtabWeatherLocation[] = [
  {
    name: '北京',
    admin1: '北京市',
    country: '中国',
    latitude: 39.9042,
    longitude: 116.4074,
    timezone: 'Asia/Shanghai'
  },
  {
    name: '上海',
    admin1: '上海市',
    country: '中国',
    latitude: 31.2304,
    longitude: 121.4737,
    timezone: 'Asia/Shanghai'
  },
  {
    name: '深圳',
    admin1: '广东省',
    country: '中国',
    latitude: 22.5431,
    longitude: 114.0579,
    timezone: 'Asia/Shanghai'
  },
  {
    name: '杭州',
    admin1: '浙江省',
    country: '中国',
    latitude: 30.2741,
    longitude: 120.1551,
    timezone: 'Asia/Shanghai'
  },
  {
    name: '东京',
    admin1: '东京都',
    country: '日本',
    latitude: 35.6762,
    longitude: 139.6503,
    timezone: 'Asia/Tokyo'
  },
  {
    name: '新加坡',
    country: '新加坡',
    latitude: 1.3521,
    longitude: 103.8198,
    timezone: 'Asia/Singapore'
  },
  {
    name: '伦敦',
    admin1: '英格兰',
    country: '英国',
    latitude: 51.5072,
    longitude: -0.1276,
    timezone: 'Europe/London'
  },
  {
    name: '旧金山',
    admin1: '加利福尼亚州',
    country: '美国',
    latitude: 37.7749,
    longitude: -122.4194,
    timezone: 'America/Los_Angeles'
  }
]

const WEATHER_FETCH_TIMEOUT_MS = 8000
const MAX_LOCATION_NAME_LENGTH = 80
const MAX_FORECAST_DAYS = 7
const MS_PER_DAY = 24 * 60 * 60 * 1000
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const SHORT_WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

interface ChromePermissionsRuntimeLike {
  runtime?: { lastError?: { message?: string } }
  permissions?: WeatherHostPermissionsApi
}

function resolveWeatherPermissionsContext(options?: WeatherPermissionOptions): {
  permissionsApi: WeatherHostPermissionsApi | null
  runtime: { lastError?: { message?: string } } | null
} {
  const globalChrome = (globalThis as { chrome?: ChromePermissionsRuntimeLike }).chrome
  const permissionsApi =
    options && 'permissionsApi' in options
      ? (options.permissionsApi ?? null)
      : (globalChrome?.permissions ?? null)
  const runtime =
    options && 'runtime' in options
      ? (options.runtime ?? null)
      : (globalChrome?.runtime ?? null)
  return { permissionsApi, runtime }
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'then' in value &&
    typeof (value as { then?: unknown }).then === 'function'
  )
}

export function hasWeatherHostPermission(options?: WeatherPermissionOptions): Promise<boolean> {
  const { permissionsApi, runtime } = resolveWeatherPermissionsContext(options)
  if (!permissionsApi || typeof permissionsApi.contains !== 'function') {
    return Promise.resolve(true)
  }

  return new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (granted: boolean) => {
      if (settled) {
        return
      }
      settled = true
      resolve(granted)
    }

    try {
      const maybeResult = permissionsApi.contains!(
        { origins: [...WEATHER_HOST_PERMISSION_ORIGINS] },
        (granted) => {
          if (runtime?.lastError) {
            finish(false)
            return
          }
          finish(Boolean(granted))
        }
      )
      if (typeof maybeResult === 'boolean') {
        finish(!runtime?.lastError && maybeResult)
      } else if (isPromiseLike(maybeResult)) {
        maybeResult.then(
          (granted) => finish(!runtime?.lastError && Boolean(granted)),
          () => finish(false)
        )
      }
    } catch {
      finish(false)
    }
  })
}

export function requestWeatherHostPermission(options?: WeatherPermissionOptions): Promise<boolean> {
  const { permissionsApi, runtime } = resolveWeatherPermissionsContext(options)
  if (!permissionsApi || typeof permissionsApi.request !== 'function') {
    if (permissionsApi && typeof permissionsApi.contains === 'function') {
      return hasWeatherHostPermission(options)
    }
    return Promise.resolve(true)
  }

  return new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (granted: boolean) => {
      if (settled) {
        return
      }
      settled = true
      resolve(granted)
    }

    try {
      const maybeResult = permissionsApi.request!(
        { origins: [...WEATHER_HOST_PERMISSION_ORIGINS] },
        (granted) => {
          if (runtime?.lastError) {
            finish(false)
            return
          }
          finish(Boolean(granted))
        }
      )
      if (typeof maybeResult === 'boolean') {
        finish(!runtime?.lastError && maybeResult)
      } else if (isPromiseLike(maybeResult)) {
        maybeResult.then(
          (granted) => finish(!runtime?.lastError && Boolean(granted)),
          () => finish(false)
        )
      }
    } catch {
      finish(false)
    }
  })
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

function readFallbackStorageValue(storageKey: string): unknown {
  const browserStorage = getBrowserLocalStorage()
  if (!browserStorage) {
    return undefined
  }
  try {
    const raw = browserStorage.getItem(storageKey)
    if (raw === null) {
      return undefined
    }
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

function writeFallbackStorageValue(storageKey: string, value: unknown): void {
  const browserStorage = getBrowserLocalStorage()
  if (!browserStorage) {
    return
  }
  try {
    if (value === null || value === undefined) {
      browserStorage.removeItem(storageKey)
    } else {
      browserStorage.setItem(storageKey, JSON.stringify(value))
    }
  } catch {
    return
  }
}

function normalizeOptionalText(value: unknown, maxLength = MAX_LOCATION_NAME_LENGTH): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim().slice(0, maxLength)
  return trimmed.length > 0 ? trimmed : undefined
}

function normalizeFiniteNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null
  }
  return value
}

function normalizeWeatherCode(value: unknown): number {
  const numericCode = normalizeFiniteNumber(value)
  if (numericCode === null || numericCode < 0) {
    return UNKNOWN_WEATHER_CODE
  }
  return Math.round(numericCode)
}

function parseIsoCalendarDateToUtcDate(isoDate: string): Date | null {
  const match = ISO_DATE_PATTERN.exec(isoDate)
  if (!match) {
    return null
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const dayOfMonth = Number(match[3])
  const utcDate = new Date(Date.UTC(year, month - 1, dayOfMonth))
  if (
    !Number.isFinite(utcDate.getTime()) ||
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== dayOfMonth
  ) {
    return null
  }
  return utcDate
}

export function formatLocalIsoDate(date: Date = new Date()): string {
  const safeDate = date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date()
  const year = String(safeDate.getFullYear()).padStart(4, '0')
  const month = String(safeDate.getMonth() + 1).padStart(2, '0')
  const dayOfMonth = String(safeDate.getDate()).padStart(2, '0')
  return `${year}-${month}-${dayOfMonth}`
}

function normalizeWeatherLocation(raw: unknown): NewtabWeatherLocation | null {
  if (!isPlainRecord(raw)) {
    return null
  }

  const name = normalizeOptionalText(raw.name)
  const latitude = normalizeFiniteNumber(raw.latitude)
  const longitude = normalizeFiniteNumber(raw.longitude)
  if (!name || latitude === null || longitude === null) {
    return null
  }
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    return null
  }

  const location: NewtabWeatherLocation = {
    name,
    latitude,
    longitude
  }

  const admin1 = normalizeOptionalText(raw.admin1)
  if (admin1) {
    location.admin1 = admin1
  }
  const country = normalizeOptionalText(raw.country)
  if (country) {
    location.country = country
  }
  const timezone = normalizeOptionalText(raw.timezone)
  if (timezone) {
    location.timezone = timezone
  }

  return location
}

export function normalizeNewtabWeatherPrefs(raw: unknown): NewtabWeatherPrefs {
  if (!isPlainRecord(raw)) {
    return { location: null, unit: 'c' }
  }

  return {
    location: normalizeWeatherLocation(raw.location),
    unit: raw.unit === 'f' ? 'f' : 'c'
  }
}

function normalizeWeatherDayForecast(raw: unknown): NewtabWeatherDayForecast | null {
  if (!isPlainRecord(raw)) {
    return null
  }

  const date = typeof raw.date === 'string' ? raw.date.trim() : ''
  if (!parseIsoCalendarDateToUtcDate(date)) {
    return null
  }

  const weatherCode = normalizeWeatherCode(raw.weatherCode)
  const tempMaxC = normalizeFiniteNumber(raw.tempMaxC)
  const tempMinC = normalizeFiniteNumber(raw.tempMinC)
  if (tempMaxC === null || tempMinC === null) {
    return null
  }

  return {
    date,
    weatherCode,
    tempMaxC,
    tempMinC
  }
}

export function normalizeNewtabWeatherSnapshot(raw: unknown): NewtabWeatherSnapshot | null {
  if (!isPlainRecord(raw)) {
    return null
  }

  const locationKey = normalizeOptionalText(raw.locationKey, 64)
  const fetchedAt = normalizeFiniteNumber(raw.fetchedAt)
  const temperatureC = normalizeFiniteNumber(raw.temperatureC)
  const apparentTemperatureC = normalizeFiniteNumber(raw.apparentTemperatureC)
  const humidity = normalizeFiniteNumber(raw.humidity)
  const windSpeedKmh = normalizeFiniteNumber(raw.windSpeedKmh)
  const weatherCode = normalizeWeatherCode(raw.weatherCode)

  if (
    !locationKey ||
    fetchedAt === null ||
    fetchedAt < 0 ||
    temperatureC === null ||
    apparentTemperatureC === null ||
    humidity === null ||
    windSpeedKmh === null
  ) {
    return null
  }

  const daily: NewtabWeatherDayForecast[] = []
  if (Array.isArray(raw.daily)) {
    for (const rawDay of raw.daily) {
      const normalizedDay = normalizeWeatherDayForecast(rawDay)
      if (normalizedDay) {
        daily.push(normalizedDay)
      }
      if (daily.length >= MAX_FORECAST_DAYS) {
        break
      }
    }
  }

  return {
    locationKey,
    fetchedAt: Math.floor(fetchedAt),
    temperatureC,
    apparentTemperatureC,
    humidity: Math.min(100, Math.max(0, Math.round(humidity))),
    windSpeedKmh: Math.max(0, windSpeedKmh),
    weatherCode,
    isDay: typeof raw.isDay === 'boolean' ? raw.isDay : true,
    daily
  }
}

export function buildWeatherLocationKey(
  location: Pick<NewtabWeatherLocation, 'latitude' | 'longitude'>
): string {
  const safeLatitude =
    typeof location.latitude === 'number' && Number.isFinite(location.latitude)
      ? Math.abs(location.latitude) < 1e-9
        ? 0
        : location.latitude
      : 0
  const safeLongitude =
    typeof location.longitude === 'number' && Number.isFinite(location.longitude)
      ? Math.abs(location.longitude) < 1e-9
        ? 0
        : location.longitude
      : 0
  return `${safeLatitude.toFixed(4)},${safeLongitude.toFixed(4)}`
}

export function formatTemperatureValue(tempC: number, unit: NewtabWeatherUnit): number {
  const safeTempC = typeof tempC === 'number' && Number.isFinite(tempC) ? tempC : 0
  const converted = unit === 'f' ? (safeTempC * 9) / 5 + 32 : safeTempC
  const rounded = Math.round(converted)
  return rounded === 0 ? 0 : rounded
}

export function formatTemperatureLabel(tempC: number, unit: NewtabWeatherUnit): string {
  const numericValue = formatTemperatureValue(tempC, unit)
  return `${numericValue}°${unit === 'f' ? 'F' : 'C'}`
}

export function describeWmoWeatherCode(
  code: number,
  isDay = true
): NewtabWeatherCodeDescription {
  const safeCode =
    typeof code === 'number' && Number.isFinite(code) ? Math.round(code) : UNKNOWN_WEATHER_CODE

  switch (safeCode) {
    case 0:
      return { label: '晴', icon: isDay ? 'sun' : 'moon' }
    case 1:
      return { label: '大部晴朗', icon: isDay ? 'sun' : 'moon' }
    case 2:
      return { label: '多云', icon: isDay ? 'cloud-sun' : 'cloud' }
    case 3:
      return { label: '阴', icon: 'cloud' }
    case 45:
      return { label: '雾', icon: 'fog' }
    case 48:
      return { label: '雾凇', icon: 'fog' }
    case 51:
      return { label: '小毛毛雨', icon: 'drizzle' }
    case 53:
      return { label: '毛毛雨', icon: 'drizzle' }
    case 55:
      return { label: '浓毛毛雨', icon: 'drizzle' }
    case 56:
    case 57:
      return { label: '冻毛毛雨', icon: 'drizzle' }
    case 61:
      return { label: '小雨', icon: 'rain' }
    case 63:
      return { label: '中雨', icon: 'rain' }
    case 65:
      return { label: '大雨', icon: 'rain' }
    case 66:
    case 67:
      return { label: '冻雨', icon: 'rain' }
    case 71:
      return { label: '小雪', icon: 'snow' }
    case 73:
      return { label: '中雪', icon: 'snow' }
    case 75:
      return { label: '大雪', icon: 'snow' }
    case 77:
      return { label: '米雪', icon: 'snow' }
    case 80:
      return { label: '阵雨', icon: 'rain' }
    case 81:
      return { label: '中阵雨', icon: 'rain' }
    case 82:
      return { label: '强阵雨', icon: 'rain' }
    case 85:
    case 86:
      return { label: '阵雪', icon: 'snow' }
    case 95:
      return { label: '雷阵雨', icon: 'storm' }
    case 96:
    case 99:
      return { label: '雷雨伴冰雹', icon: 'storm' }
    case UNKNOWN_WEATHER_CODE:
    default:
      return { label: '未知', icon: 'cloud' }
  }
}

export function isWeatherCacheFresh(
  snapshot: NewtabWeatherSnapshot | null,
  locationKey: string,
  now = Date.now()
): boolean {
  if (!snapshot || !locationKey || snapshot.locationKey !== locationKey) {
    return false
  }
  if (!Number.isFinite(now) || !Number.isFinite(snapshot.fetchedAt)) {
    return false
  }
  const ageMs = now - snapshot.fetchedAt
  return ageMs >= 0 && ageMs < NEWTAB_WEATHER_CACHE_TTL_MS
}

export function formatForecastDayLabel(isoDate: string, now: Date = new Date()): string {
  const trimmedDate = typeof isoDate === 'string' ? isoDate.trim() : ''
  if (!trimmedDate) {
    return ''
  }

  const targetUtcDate = parseIsoCalendarDateToUtcDate(trimmedDate)
  if (!targetUtcDate) {
    return trimmedDate
  }

  const referenceDate = now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date()
  const localTodayUtcMs = Date.UTC(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate()
  )
  const dayDiff = Math.round((targetUtcDate.getTime() - localTodayUtcMs) / MS_PER_DAY)

  if (dayDiff === 0) {
    return '今日'
  }
  if (dayDiff === 1) {
    return '明日'
  }
  if (dayDiff === 2) {
    return '后天'
  }
  return SHORT_WEEKDAY_LABELS[targetUtcDate.getUTCDay()] ?? ''
}

export function selectUpcomingForecastDays(
  daily: readonly NewtabWeatherDayForecast[],
  now: Date = new Date(),
  limit = 3
): NewtabWeatherDayForecast[] {
  if (!Array.isArray(daily) || daily.length === 0 || limit <= 0) {
    return []
  }

  const todayIsoDate = formatLocalIsoDate(now)
  const futureDays = daily.filter((day) => day.date > todayIsoDate)
  if (futureDays.length >= limit) {
    return futureDays.slice(0, limit)
  }

  const upcomingOrTodayDays = daily.filter((day) => day.date >= todayIsoDate)
  if (upcomingOrTodayDays.length > 0) {
    return upcomingOrTodayDays.slice(0, limit)
  }

  return daily.slice(-limit)
}

export interface NewtabWeatherPrefsLoadResult {
  ok: boolean
  prefs: NewtabWeatherPrefs
  error?: string
}

export async function loadNewtabWeatherPrefsDetailed(): Promise<NewtabWeatherPrefsLoadResult> {
  if (!hasChromeLocalStorage()) {
    return {
      ok: true,
      prefs: normalizeNewtabWeatherPrefs(readFallbackStorageValue(NEWTAB_WEATHER_PREFS_STORAGE_KEY))
    }
  }

  try {
    const stored = await getLocalStorage<Record<string, unknown>>(NEWTAB_WEATHER_PREFS_STORAGE_KEY)
    return {
      ok: true,
      prefs: normalizeNewtabWeatherPrefs(stored[NEWTAB_WEATHER_PREFS_STORAGE_KEY])
    }
  } catch (error) {
    const message =
      error instanceof Error && error.message.trim()
        ? error.message.trim()
        : '读取天气城市配置失败，请重试'
    return {
      ok: false,
      prefs: { ...DEFAULT_NEWTAB_WEATHER_PREFS },
      error: message
    }
  }
}

export async function loadNewtabWeatherPrefs(): Promise<NewtabWeatherPrefs> {
  const result = await loadNewtabWeatherPrefsDetailed()
  return result.prefs
}

export async function saveNewtabWeatherPrefs(
  prefs: NewtabWeatherPrefs
): Promise<NewtabWeatherPrefs> {
  const normalized = normalizeNewtabWeatherPrefs(prefs)
  if (!hasChromeLocalStorage()) {
    writeFallbackStorageValue(NEWTAB_WEATHER_PREFS_STORAGE_KEY, normalized)
    return normalized
  }

  await setLocalStorage({ [NEWTAB_WEATHER_PREFS_STORAGE_KEY]: normalized })
  return normalized
}

export async function loadNewtabWeatherCache(): Promise<NewtabWeatherSnapshot | null> {
  if (!hasChromeLocalStorage()) {
    return normalizeNewtabWeatherSnapshot(
      readFallbackStorageValue(NEWTAB_WEATHER_CACHE_STORAGE_KEY)
    )
  }

  try {
    const stored = await getLocalStorage<Record<string, unknown>>(NEWTAB_WEATHER_CACHE_STORAGE_KEY)
    return normalizeNewtabWeatherSnapshot(stored[NEWTAB_WEATHER_CACHE_STORAGE_KEY])
  } catch {
    return null
  }
}

export async function saveNewtabWeatherCache(
  snapshot: NewtabWeatherSnapshot | null
): Promise<NewtabWeatherSnapshot | null> {
  const normalized = snapshot === null ? null : normalizeNewtabWeatherSnapshot(snapshot)
  if (!hasChromeLocalStorage()) {
    writeFallbackStorageValue(NEWTAB_WEATHER_CACHE_STORAGE_KEY, normalized)
    return normalized
  }

  await setLocalStorage({ [NEWTAB_WEATHER_CACHE_STORAGE_KEY]: normalized })
  return normalized
}

async function fetchJsonWithTimeout(
  url: string,
  signal: AbortSignal | undefined,
  timeoutErrorMessage: string,
  httpErrorPrefix: string
): Promise<unknown> {
  if (signal?.aborted) {
    throw new DOMException('请求已取消', 'AbortError')
  }

  const controller = new AbortController()
  let timedOut = false

  const handleExternalAbort = () => {
    controller.abort()
  }

  if (signal) {
    signal.addEventListener('abort', handleExternalAbort, { once: true })
  }

  const timeoutId = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, WEATHER_FETCH_TIMEOUT_MS)

  try {
    const response = await fetch(url, { signal: controller.signal })
    if (!response.ok) {
      throw new Error(`${httpErrorPrefix} (HTTP ${response.status})`)
    }
    return await response.json()
  } catch (error) {
    if (timedOut) {
      throw new Error(timeoutErrorMessage)
    }
    if (signal?.aborted) {
      throw error
    }
    if (error instanceof Error) {
      throw error
    }
    throw new Error(httpErrorPrefix)
  } finally {
    clearTimeout(timeoutId)
    if (signal) {
      signal.removeEventListener('abort', handleExternalAbort)
    }
  }
}

export async function searchWeatherCities(
  query: string,
  signal?: AbortSignal,
  options?: WeatherFetchOptions
): Promise<NewtabWeatherLocation[]> {
  const trimmedQuery = typeof query === 'string' ? query.trim() : ''
  if (!trimmedQuery) {
    return []
  }

  if (signal?.aborted) {
    throw new DOMException('请求已取消', 'AbortError')
  }

  if (!options?.skipPermissionCheck) {
    const permitted = await hasWeatherHostPermission(options)
    if (signal?.aborted) {
      throw new DOMException('请求已取消', 'AbortError')
    }
    if (!permitted) {
      throw new WeatherHostPermissionError()
    }
  }

  const searchParams = new URLSearchParams({
    name: trimmedQuery,
    count: '6',
    language: 'zh',
    format: 'json'
  })
  const endpoint = `https://geocoding-api.open-meteo.com/v1/search?${searchParams.toString()}`

  const payload = await fetchJsonWithTimeout(
    endpoint,
    signal,
    '城市搜索超时，请稍后重试',
    '城市搜索失败'
  )

  if (!isPlainRecord(payload) || !Array.isArray(payload.results)) {
    return []
  }

  const seenKeys = new Set<string>()
  const locations: NewtabWeatherLocation[] = []

  for (const rawResult of payload.results) {
    const normalized = normalizeWeatherLocation(rawResult)
    if (!normalized) {
      continue
    }
    const dedupeKey = `${normalized.name}|${buildWeatherLocationKey(normalized)}`
    if (seenKeys.has(dedupeKey)) {
      continue
    }
    seenKeys.add(dedupeKey)
    locations.push(normalized)
  }

  return locations
}

export async function fetchWeatherForecast(
  location: NewtabWeatherLocation,
  signal?: AbortSignal,
  options?: WeatherFetchOptions
): Promise<NewtabWeatherSnapshot> {
  const normalizedLocation = normalizeWeatherLocation(location)
  if (!normalizedLocation) {
    throw new Error('无效的城市坐标')
  }

  if (signal?.aborted) {
    throw new DOMException('请求已取消', 'AbortError')
  }

  if (!options?.skipPermissionCheck) {
    const permitted = await hasWeatherHostPermission(options)
    if (signal?.aborted) {
      throw new DOMException('请求已取消', 'AbortError')
    }
    if (!permitted) {
      throw new WeatherHostPermissionError()
    }
  }

  const searchParams = new URLSearchParams({
    latitude: String(normalizedLocation.latitude),
    longitude: String(normalizedLocation.longitude),
    current:
      'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min',
    timezone: 'auto',
    forecast_days: '4'
  })
  const endpoint = `https://api.open-meteo.com/v1/forecast?${searchParams.toString()}`

  const payload = await fetchJsonWithTimeout(
    endpoint,
    signal,
    '天气数据请求超时，请稍后重试',
    '获取天气失败'
  )

  if (!isPlainRecord(payload) || !isPlainRecord(payload.current)) {
    throw new Error('天气服务返回的数据格式异常')
  }

  const current = payload.current
  const temperatureC = normalizeFiniteNumber(current.temperature_2m)
  if (temperatureC === null) {
    throw new Error('天气服务缺少实时温度数据')
  }

  const apparentTemperatureC =
    normalizeFiniteNumber(current.apparent_temperature) ?? temperatureC
  const humidity = normalizeFiniteNumber(current.relative_humidity_2m) ?? 0
  const windSpeedKmh = normalizeFiniteNumber(current.wind_speed_10m) ?? 0
  const weatherCode = normalizeWeatherCode(current.weather_code)
  const isDay =
    typeof current.is_day === 'boolean'
      ? current.is_day
      : typeof current.is_day === 'number'
        ? current.is_day !== 0
        : true

  const dailyForecasts: NewtabWeatherDayForecast[] = []
  if (isPlainRecord(payload.daily)) {
    const rawDates = Array.isArray(payload.daily.time) ? payload.daily.time : []
    const rawCodes = Array.isArray(payload.daily.weather_code) ? payload.daily.weather_code : []
    const rawMaxTemps = Array.isArray(payload.daily.temperature_2m_max)
      ? payload.daily.temperature_2m_max
      : []
    const rawMinTemps = Array.isArray(payload.daily.temperature_2m_min)
      ? payload.daily.temperature_2m_min
      : []
    const dayCount = Math.min(
      MAX_FORECAST_DAYS,
      rawDates.length,
      rawMaxTemps.length,
      rawMinTemps.length
    )
    for (let dayIndex = 0; dayIndex < dayCount; dayIndex += 1) {
      const normalizedDay = normalizeWeatherDayForecast({
        date: rawDates[dayIndex],
        weatherCode: normalizeWeatherCode(rawCodes[dayIndex]),
        tempMaxC: rawMaxTemps[dayIndex],
        tempMinC: rawMinTemps[dayIndex]
      })
      if (normalizedDay) {
        dailyForecasts.push(normalizedDay)
      }
    }
  }

  const snapshot = normalizeNewtabWeatherSnapshot({
    locationKey: buildWeatherLocationKey(normalizedLocation),
    fetchedAt: Date.now(),
    temperatureC,
    apparentTemperatureC,
    humidity,
    windSpeedKmh,
    weatherCode,
    isDay,
    daily: dailyForecasts
  })

  if (!snapshot) {
    throw new Error('天气服务返回的数据格式异常')
  }

  return snapshot
}
