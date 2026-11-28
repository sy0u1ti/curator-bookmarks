import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import {
  DEFAULT_NEWTAB_WEATHER_PREFS,
  NEWTAB_WEATHER_CACHE_STORAGE_KEY,
  NEWTAB_WEATHER_CACHE_TTL_MS,
  NEWTAB_WEATHER_PREFS_STORAGE_KEY,
  UNKNOWN_WEATHER_CODE,
  WEATHER_FORECAST_ORIGIN_PATTERN,
  WEATHER_GEOCODING_ORIGIN_PATTERN,
  WEATHER_HOST_PERMISSION_ORIGINS,
  WEATHER_PRESET_CITIES,
  buildWeatherLocationKey,
  describeWmoWeatherCode,
  fetchWeatherForecast,
  formatForecastDayLabel,
  formatTemperatureLabel,
  formatTemperatureValue,
  hasWeatherHostPermission,
  isWeatherCacheFresh,
  isWeatherHostPermissionError,
  loadNewtabWeatherCache,
  loadNewtabWeatherPrefs,
  loadNewtabWeatherPrefsDetailed,
  normalizeNewtabWeatherPrefs,
  normalizeNewtabWeatherSnapshot,
  requestWeatherHostPermission,
  saveNewtabWeatherCache,
  saveNewtabWeatherPrefs,
  searchWeatherCities,
  selectUpcomingForecastDays,
  type NewtabWeatherLocation,
  type NewtabWeatherSnapshot,
  type WeatherHostPermissionsApi
} from './newtab-weather.js'

const originalChromeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
const originalFetch = globalThis.fetch

function restoreGlobals(): void {
  if (originalChromeDescriptor) {
    Object.defineProperty(globalThis, 'chrome', originalChromeDescriptor)
  } else {
    Reflect.deleteProperty(globalThis, 'chrome')
  }

  if (originalLocalStorageDescriptor) {
    Object.defineProperty(globalThis, 'localStorage', originalLocalStorageDescriptor)
  } else {
    Reflect.deleteProperty(globalThis, 'localStorage')
  }

  globalThis.fetch = originalFetch
}

function installMockChromeStorage(
  initialStore: Record<string, unknown> = {},
  options: { failGet?: boolean } = {}
): Record<string, unknown> {
  const store: Record<string, unknown> = { ...initialStore }
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: {
        get lastError() {
          return options.failGet ? { message: 'weather storage error' } : undefined
        }
      },
      storage: {
        local: {
          get: (
            keys: string | string[] | Record<string, unknown> | null,
            callback: (items: Record<string, unknown>) => void
          ) => {
            if (typeof keys === 'string') {
              callback(Object.hasOwn(store, keys) ? { [keys]: structuredClone(store[keys]) } : {})
              return
            }
            callback(structuredClone(store))
          },
          set: (payload: Record<string, unknown>, callback: () => void) => {
            for (const [entryKey, entryValue] of Object.entries(payload)) {
              store[entryKey] = structuredClone(entryValue)
            }
            callback()
          }
        }
      }
    }
  })
  return store
}

function installMockBrowserLocalStorage(): Map<string, string> {
  const entries = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => {
        entries.set(key, value)
      },
      removeItem: (key: string) => {
        entries.delete(key)
      }
    }
  })
  return entries
}

afterEach(() => {
  restoreGlobals()
})

describe('newtab weather pure helpers', () => {
  test('provides 8 curated preset cities with valid coordinates and timezones', () => {
    assert.equal(WEATHER_PRESET_CITIES.length, 8)
    assert.deepEqual(
      WEATHER_PRESET_CITIES.map((city) => city.name),
      ['北京', '上海', '深圳', '杭州', '东京', '新加坡', '伦敦', '旧金山']
    )
    for (const city of WEATHER_PRESET_CITIES) {
      assert.ok(city.latitude >= -90 && city.latitude <= 90)
      assert.ok(city.longitude >= -180 && city.longitude <= 180)
      assert.ok(typeof city.timezone === 'string' && city.timezone.length > 0)
    }
  })

  test('normalizes weather preferences safely', () => {
    assert.deepEqual(normalizeNewtabWeatherPrefs(null), DEFAULT_NEWTAB_WEATHER_PREFS)
    assert.deepEqual(normalizeNewtabWeatherPrefs('broken'), DEFAULT_NEWTAB_WEATHER_PREFS)
    assert.deepEqual(
      normalizeNewtabWeatherPrefs({
        location: { name: '  杭州  ', latitude: 30.2741, longitude: 120.1551, country: ' 中国 ' },
        unit: 'f'
      }),
      {
        location: { name: '杭州', latitude: 30.2741, longitude: 120.1551, country: '中国' },
        unit: 'f'
      }
    )
    assert.deepEqual(
      normalizeNewtabWeatherPrefs({
        location: { name: 'Bad', latitude: 120, longitude: 10 },
        unit: 'kelvin'
      }),
      { location: null, unit: 'c' }
    )
  })

  test('normalizes weather snapshots and filters malformed forecast rows', () => {
    assert.equal(normalizeNewtabWeatherSnapshot(null), null)
    assert.equal(normalizeNewtabWeatherSnapshot({ locationKey: '' }), null)

    const normalized = normalizeNewtabWeatherSnapshot({
      locationKey: '39.9042,116.4074',
      fetchedAt: 1_730_000_000_123.9,
      temperatureC: 18.4,
      apparentTemperatureC: 17.1,
      humidity: 120,
      windSpeedKmh: -5,
      weatherCode: 2,
      isDay: false,
      daily: [
        { date: '2026-11-24', weatherCode: 0, tempMaxC: 20, tempMinC: 8 },
        { date: 'bad-date', weatherCode: 1, tempMaxC: 19, tempMinC: 7 },
        { date: '2026-11-25', weatherCode: 61, tempMaxC: 16, tempMinC: 6 }
      ]
    })

    assert.deepEqual(normalized, {
      locationKey: '39.9042,116.4074',
      fetchedAt: 1_730_000_000_123,
      temperatureC: 18.4,
      apparentTemperatureC: 17.1,
      humidity: 100,
      windSpeedKmh: 0,
      weatherCode: 2,
      isDay: false,
      daily: [
        { date: '2026-11-24', weatherCode: 0, tempMaxC: 20, tempMinC: 8 },
        { date: '2026-11-25', weatherCode: 61, tempMaxC: 16, tempMinC: 6 }
      ]
    })

    const snapshotWithMissingCodes = normalizeNewtabWeatherSnapshot({
      locationKey: '39.9042,116.4074',
      fetchedAt: 1_730_000_000_000,
      temperatureC: 14,
      apparentTemperatureC: 13,
      humidity: 50,
      windSpeedKmh: 6,
      weatherCode: null,
      isDay: true,
      daily: [
        { date: '2026-11-24', weatherCode: undefined, tempMaxC: 18, tempMinC: 9 },
        { date: '2026-11-25', weatherCode: Number.NaN, tempMaxC: 17, tempMinC: 8 }
      ]
    })

    assert.equal(UNKNOWN_WEATHER_CODE, -1)
    assert.equal(snapshotWithMissingCodes?.weatherCode, UNKNOWN_WEATHER_CODE)
    assert.equal(snapshotWithMissingCodes?.daily.length, 2)
    assert.equal(snapshotWithMissingCodes?.daily[0].weatherCode, UNKNOWN_WEATHER_CODE)
    assert.equal(snapshotWithMissingCodes?.daily[1].weatherCode, UNKNOWN_WEATHER_CODE)
  })

  test('builds stable location keys and formats Celsius and Fahrenheit temperatures', () => {
    assert.equal(
      buildWeatherLocationKey({ latitude: 39.90424, longitude: 116.40736 }),
      '39.9042,116.4074'
    )
    assert.equal(buildWeatherLocationKey({ latitude: -0, longitude: -0 }), '0.0000,0.0000')

    assert.equal(formatTemperatureValue(0, 'c'), 0)
    assert.equal(formatTemperatureValue(-0.2, 'c'), 0)
    assert.equal(formatTemperatureValue(20, 'f'), 68)
    assert.equal(formatTemperatureValue(0, 'f'), 32)
    assert.equal(formatTemperatureLabel(22.6, 'c'), '23°C')
    assert.equal(formatTemperatureLabel(25, 'f'), '77°F')
    assert.equal(formatTemperatureLabel(null, 'c'), '—')
    assert.equal(formatTemperatureLabel(null, 'f'), '—')
    assert.equal(formatTemperatureLabel(0, 'c'), '0°C')
    assert.equal(formatTemperatureLabel(0, 'f'), '32°F')
  })

  test('maps WMO weather codes to Chinese labels and icons for day and night', () => {
    assert.deepEqual(describeWmoWeatherCode(0, true), { label: '晴', icon: 'sun' })
    assert.deepEqual(describeWmoWeatherCode(0, false), { label: '晴', icon: 'moon' })
    assert.deepEqual(describeWmoWeatherCode(2, true), { label: '多云', icon: 'cloud-sun' })
    assert.deepEqual(describeWmoWeatherCode(2, false), { label: '多云', icon: 'cloud' })
    assert.deepEqual(describeWmoWeatherCode(45), { label: '雾', icon: 'fog' })
    assert.deepEqual(describeWmoWeatherCode(51), { label: '小毛毛雨', icon: 'drizzle' })
    assert.deepEqual(describeWmoWeatherCode(63), { label: '中雨', icon: 'rain' })
    assert.deepEqual(describeWmoWeatherCode(73), { label: '中雪', icon: 'snow' })
    assert.deepEqual(describeWmoWeatherCode(95), { label: '雷阵雨', icon: 'storm' })
    assert.deepEqual(describeWmoWeatherCode(UNKNOWN_WEATHER_CODE, true), {
      label: '未知',
      icon: 'cloud'
    })
    assert.deepEqual(describeWmoWeatherCode(UNKNOWN_WEATHER_CODE, false), {
      label: '未知',
      icon: 'cloud'
    })
    assert.deepEqual(describeWmoWeatherCode(4), { label: '未知', icon: 'cloud' })
    assert.deepEqual(describeWmoWeatherCode(999), { label: '未知', icon: 'cloud' })
  })

  test('evaluates cache freshness against TTL and location key', () => {
    const now = 1_764_000_000_000
    const snapshot: NewtabWeatherSnapshot = {
      locationKey: '31.2304,121.4737',
      fetchedAt: now - 5 * 60 * 1000,
      temperatureC: 21,
      apparentTemperatureC: 20,
      humidity: 60,
      windSpeedKmh: 12,
      weatherCode: 1,
      isDay: true,
      daily: []
    }

    assert.equal(isWeatherCacheFresh(snapshot, '31.2304,121.4737', now), true)
    assert.equal(isWeatherCacheFresh(snapshot, '39.9042,116.4074', now), false)
    assert.equal(isWeatherCacheFresh(null, '31.2304,121.4737', now), false)
    assert.equal(
      isWeatherCacheFresh(
        { ...snapshot, fetchedAt: now - NEWTAB_WEATHER_CACHE_TTL_MS },
        '31.2304,121.4737',
        now
      ),
      false
    )
    assert.equal(
      isWeatherCacheFresh(
        { ...snapshot, fetchedAt: now + 60_000 },
        '31.2304,121.4737',
        now
      ),
      false
    )
  })

  test('formats forecast day labels from local calendar difference and handles midnight crossing', () => {
    const sameDayNow = new Date(2026, 10, 24, 23, 50, 0)
    assert.equal(formatForecastDayLabel('2026-11-24', sameDayNow), '今日')
    assert.equal(formatForecastDayLabel('2026-11-25', sameDayNow), '明日')
    assert.equal(formatForecastDayLabel('2026-11-26', sameDayNow), '后天')
    assert.equal(formatForecastDayLabel('2026-11-27', sameDayNow), '周五')
    assert.equal(formatForecastDayLabel('2026-11-29', sameDayNow), '周日')
    assert.equal(formatForecastDayLabel('2026-11-23', sameDayNow), '周一')
    assert.equal(formatForecastDayLabel('invalid', sameDayNow), 'invalid')

    const cachedDaily = [
      { date: '2026-11-24', weatherCode: 0, tempMaxC: 20, tempMinC: 10 },
      { date: '2026-11-25', weatherCode: 1, tempMaxC: 19, tempMinC: 9 },
      { date: '2026-11-26', weatherCode: 2, tempMaxC: 18, tempMinC: 8 },
      { date: '2026-11-27', weatherCode: 61, tempMaxC: 17, tempMinC: 7 }
    ]

    const beforeMidnightDays = selectUpcomingForecastDays(cachedDaily, sameDayNow, 3)
    assert.deepEqual(
      beforeMidnightDays.map((day) => day.date),
      ['2026-11-25', '2026-11-26', '2026-11-27']
    )
    assert.deepEqual(
      beforeMidnightDays.map((day) => formatForecastDayLabel(day.date, sameDayNow)),
      ['明日', '后天', '周五']
    )

    const afterMidnightNow = new Date(2026, 10, 25, 0, 10, 0)
    const afterMidnightDays = selectUpcomingForecastDays(cachedDaily, afterMidnightNow, 3)
    assert.deepEqual(
      afterMidnightDays.map((day) => day.date),
      ['2026-11-25', '2026-11-26', '2026-11-27']
    )
    assert.deepEqual(
      afterMidnightDays.map((day) => formatForecastDayLabel(day.date, afterMidnightNow)),
      ['今日', '明日', '后天']
    )

    const twoDaysLaterNow = new Date(2026, 10, 26, 0, 10, 0)
    const twoDaysLaterDays = selectUpcomingForecastDays(cachedDaily, twoDaysLaterNow, 3)
    assert.deepEqual(
      twoDaysLaterDays.map((day) => formatForecastDayLabel(day.date, twoDaysLaterNow)),
      ['今日', '明日']
    )

    const staleCacheNow = new Date(2026, 10, 30, 9, 0, 0)
    const staleFallbackDays = selectUpcomingForecastDays(cachedDaily, staleCacheNow, 3)
    assert.deepEqual(
      staleFallbackDays.map((day) => day.date),
      ['2026-11-25', '2026-11-26', '2026-11-27']
    )
    assert.deepEqual(
      staleFallbackDays.map((day) => formatForecastDayLabel(day.date, staleCacheNow)),
      ['周三', '周四', '周五']
    )
  })
})

describe('newtab weather storage and network helpers', () => {
  test('persists and loads prefs and cache via chrome.storage.local', async () => {
    const store = installMockChromeStorage()
    const beijing = WEATHER_PRESET_CITIES[0]
    const snapshot: NewtabWeatherSnapshot = {
      locationKey: buildWeatherLocationKey(beijing),
      fetchedAt: 1_764_000_000_000,
      temperatureC: 12,
      apparentTemperatureC: 10,
      humidity: 42,
      windSpeedKmh: 9.5,
      weatherCode: 0,
      isDay: true,
      daily: [{ date: '2026-11-24', weatherCode: 0, tempMaxC: 15, tempMinC: 4 }]
    }

    assert.deepEqual(await loadNewtabWeatherPrefs(), DEFAULT_NEWTAB_WEATHER_PREFS)
    assert.equal(await loadNewtabWeatherCache(), null)

    await saveNewtabWeatherPrefs({ location: beijing, unit: 'f' })
    await saveNewtabWeatherCache(snapshot)

    assert.ok(Object.hasOwn(store, NEWTAB_WEATHER_PREFS_STORAGE_KEY))
    assert.ok(Object.hasOwn(store, NEWTAB_WEATHER_CACHE_STORAGE_KEY))
    assert.deepEqual(await loadNewtabWeatherPrefs(), { location: beijing, unit: 'f' })
    assert.deepEqual(await loadNewtabWeatherCache(), snapshot)
  })

  test('falls back to browser localStorage when chrome.storage is unavailable', async () => {
    Reflect.deleteProperty(globalThis, 'chrome')
    const entries = installMockBrowserLocalStorage()
    const tokyo = WEATHER_PRESET_CITIES[4]

    await saveNewtabWeatherPrefs({ location: tokyo, unit: 'c' })
    assert.ok(entries.has(NEWTAB_WEATHER_PREFS_STORAGE_KEY))
    assert.deepEqual(await loadNewtabWeatherPrefs(), { location: tokyo, unit: 'c' })

    await saveNewtabWeatherCache(null)
    assert.equal(entries.has(NEWTAB_WEATHER_CACHE_STORAGE_KEY), false)
    assert.equal(await loadNewtabWeatherCache(), null)
  })

  test('handles chrome.storage read failures cleanly', async () => {
    installMockChromeStorage({}, { failGet: true })
    assert.deepEqual(await loadNewtabWeatherPrefs(), DEFAULT_NEWTAB_WEATHER_PREFS)
    assert.equal(await loadNewtabWeatherCache(), null)
  })

  test('searches cities via Open-Meteo geocoding API and deduplicates results', async () => {
    let requestedUrl = ''
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requestedUrl = String(input)
      return new Response(
        JSON.stringify({
          results: [
            {
              name: '杭州',
              admin1: '浙江省',
              country: '中国',
              latitude: 30.2741,
              longitude: 120.1551,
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
              name: '',
              latitude: 10,
              longitude: 20
            }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }) as typeof fetch

    assert.deepEqual(await searchWeatherCities('   '), [])
    assert.equal(requestedUrl, '')

    const results = await searchWeatherCities('杭州')
    assert.match(requestedUrl, /^https:\/\/geocoding-api\.open-meteo\.com\/v1\/search\?/)
    assert.match(requestedUrl, /count=6/)
    assert.match(requestedUrl, /language=zh/)
    assert.equal(results.length, 1)
    assert.deepEqual(results[0], {
      name: '杭州',
      admin1: '浙江省',
      country: '中国',
      latitude: 30.2741,
      longitude: 120.1551,
      timezone: 'Asia/Shanghai'
    })
  })

  test('keeps missing readings distinct from zero through a single forecast request and cache round trip', async () => {
    const store = installMockChromeStorage()
    const readings = { apparent_temperature: 16.5, relative_humidity_2m: 65, wind_speed_10m: 4.2 }
    const cases = [
      { current: { temperature_2m: 19.5 }, expected: [19.5, null, null, null] },
      { current: { temperature_2m: 19.5, ...readings, apparent_temperature: null }, expected: [19.5, null, 65, 4.2] },
      { current: { temperature_2m: 19.5, ...readings, relative_humidity_2m: null }, expected: [19.5, 16.5, null, 4.2] },
      { current: { temperature_2m: 19.5, ...readings, wind_speed_10m: null }, expected: [19.5, 16.5, 65, null] },
      { current: { temperature_2m: 0 }, expected: [0, null, null, null] },
      { current: { temperature_2m: 0, apparent_temperature: 0, relative_humidity_2m: 0, wind_speed_10m: 0 }, expected: [0, 0, 0, 0] },
      { current: { temperature_2m: 2, apparent_temperature: false, relative_humidity_2m: '', wind_speed_10m: '0' }, expected: [2, null, null, null] }
    ]
    for (const { current, expected } of cases) {
      let calls = 0
      globalThis.fetch = async () => { calls++; return Response.json({ current }) }
      const snapshot = await fetchWeatherForecast(WEATHER_PRESET_CITIES[0])
      assert.deepEqual([snapshot.temperatureC, snapshot.apparentTemperatureC, snapshot.humidity, snapshot.windSpeedKmh], expected)
      await saveNewtabWeatherCache(snapshot)
      assert.deepEqual(store[NEWTAB_WEATHER_CACHE_STORAGE_KEY], snapshot)
      assert.deepEqual(await loadNewtabWeatherCache(), snapshot)
      assert.equal(calls, 1)
    }
  })

  test('retains legacy numeric zeroes and rejects a missing primary temperature in responses and caches', async () => {
    const old = { locationKey: '31.2304,121.4737', fetchedAt: 123, temperatureC: 8, apparentTemperatureC: 0,
      humidity: 0, windSpeedKmh: 0, weatherCode: 2, isDay: false, daily: [] }
    installMockChromeStorage({ [NEWTAB_WEATHER_CACHE_STORAGE_KEY]: old })
    assert.deepEqual(await loadNewtabWeatherCache(), old)
    for (const value of [undefined, null, '0']) {
      globalThis.fetch = async () => Response.json({ current: { temperature_2m: value, relative_humidity_2m: 0 } })
      await assert.rejects(fetchWeatherForecast(WEATHER_PRESET_CITIES[1]), /天气服务缺少实时温度数据/)
      assert.equal(normalizeNewtabWeatherSnapshot({ ...old, temperatureC: value }), null)
    }
  })

  test('fetches weather forecast and surfaces HTTP or malformed payload errors', async () => {
    const shanghai: NewtabWeatherLocation = WEATHER_PRESET_CITIES[1]
    let requestedUrl = ''

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requestedUrl = String(input)
      return new Response(
        JSON.stringify({
          current: {
            temperature_2m: 23.4,
            apparent_temperature: 22.8,
            relative_humidity_2m: 58,
            weather_code: 2,
            wind_speed_10m: 14.2,
            is_day: 1
          },
          daily: {
            time: ['2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27'],
            weather_code: [2, 61, 0, 3],
            temperature_2m_max: [25, 21, 19, 20],
            temperature_2m_min: [15, 13, 10, 11]
          }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }) as typeof fetch

    const snapshot = await fetchWeatherForecast(shanghai)
    assert.match(requestedUrl, /^https:\/\/api\.open-meteo\.com\/v1\/forecast\?/)
    assert.match(requestedUrl, /forecast_days=4/)
    assert.match(requestedUrl, /timezone=auto/)
    assert.equal(snapshot.locationKey, buildWeatherLocationKey(shanghai))
    assert.equal(snapshot.temperatureC, 23.4)
    assert.equal(snapshot.apparentTemperatureC, 22.8)
    assert.equal(snapshot.humidity, 58)
    assert.equal(snapshot.windSpeedKmh, 14.2)
    assert.equal(snapshot.weatherCode, 2)
    assert.equal(snapshot.isDay, true)
    assert.equal(snapshot.daily.length, 4)
    assert.deepEqual(snapshot.daily[1], {
      date: '2026-11-25',
      weatherCode: 61,
      tempMaxC: 21,
      tempMinC: 13
    })

    globalThis.fetch = (async () => new Response('Server Error', { status: 503 })) as typeof fetch
    await assert.rejects(() => fetchWeatherForecast(shanghai), /HTTP 503/)

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ current: {} }), { status: 200 })) as typeof fetch
    await assert.rejects(() => fetchWeatherForecast(shanghai), /实时温度/)
  })

  test('maps missing Open-Meteo weather_code values to UNKNOWN_WEATHER_CODE instead of clear sky', async () => {
    const beijing: NewtabWeatherLocation = WEATHER_PRESET_CITIES[0]
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          current: {
            temperature_2m: 16.5,
            apparent_temperature: 15.2,
            relative_humidity_2m: 44,
            wind_speed_10m: 8.1,
            is_day: 1
          },
          daily: {
            time: ['2026-11-24', '2026-11-25', '2026-11-26'],
            weather_code: [null, 61],
            temperature_2m_max: [18, 17, 15],
            temperature_2m_min: [6, 5, 4]
          }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )) as typeof fetch

    const snapshot = await fetchWeatherForecast(beijing)
    assert.equal(snapshot.weatherCode, UNKNOWN_WEATHER_CODE)
    assert.deepEqual(describeWmoWeatherCode(snapshot.weatherCode, snapshot.isDay), {
      label: '未知',
      icon: 'cloud'
    })
    assert.equal(snapshot.daily.length, 3)
    assert.equal(snapshot.daily[0].weatherCode, UNKNOWN_WEATHER_CODE)
    assert.equal(snapshot.daily[1].weatherCode, 61)
    assert.equal(snapshot.daily[2].weatherCode, UNKNOWN_WEATHER_CODE)
    assert.deepEqual(describeWmoWeatherCode(snapshot.daily[0].weatherCode, true), {
      label: '未知',
      icon: 'cloud'
    })
    assert.deepEqual(describeWmoWeatherCode(snapshot.daily[2].weatherCode, true), {
      label: '未知',
      icon: 'cloud'
    })
  })

  test('loadNewtabWeatherPrefsDetailed distinguishes storage read failure from unset city', async () => {
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        storage: {
          local: {
            set: () => undefined,
            get: (_keys: unknown, callback?: (items: Record<string, unknown>) => void) => {
              if (typeof callback === 'function') {
                ;(globalThis.chrome.runtime as { lastError?: { message: string } }).lastError = {
                  message: 'storage read unavailable'
                }
                callback({})
                delete (globalThis.chrome.runtime as { lastError?: { message: string } }).lastError
                return
              }
              return Promise.reject(new Error('storage read unavailable'))
            }
          }
        },
        runtime: {}
      }
    })

    const failedResult = await loadNewtabWeatherPrefsDetailed()
    assert.equal(failedResult.ok, false)
    assert.equal(failedResult.prefs.location, null)
    assert.match(failedResult.error ?? '', /storage read unavailable/)
  })
})

describe('Open-Meteo host permissions', () => {
  test('declares both Open-Meteo origin patterns and degrades gracefully without chrome.permissions', async () => {
    assert.deepEqual(WEATHER_HOST_PERMISSION_ORIGINS, [
      WEATHER_GEOCODING_ORIGIN_PATTERN,
      WEATHER_FORECAST_ORIGIN_PATTERN
    ])
    assert.deepEqual(WEATHER_HOST_PERMISSION_ORIGINS, [
      'https://geocoding-api.open-meteo.com/*',
      'https://api.open-meteo.com/*'
    ])

    Reflect.deleteProperty(globalThis, 'chrome')
    assert.equal(await hasWeatherHostPermission(), true)
    assert.equal(await requestWeatherHostPermission(), true)
  })

  test('checks chrome.permissions.contains and invokes chrome.permissions.request synchronously', async () => {
    const containsQueries: chrome.permissions.Permissions[] = []
    const requestQueries: chrome.permissions.Permissions[] = []
    const runtime: { lastError?: { message?: string } } = {}
    let granted = false
    let allowGrantOnRequest = false

    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        runtime,
        permissions: {
          contains: (query: chrome.permissions.Permissions, callback?: (result: boolean) => void) => {
            containsQueries.push(query)
            callback?.(granted)
          },
          request: (query: chrome.permissions.Permissions, callback?: (result: boolean) => void) => {
            requestQueries.push(query)
            if (allowGrantOnRequest) {
              granted = true
            }
            callback?.(allowGrantOnRequest)
          }
        }
      }
    })

    assert.equal(await hasWeatherHostPermission(), false)
    assert.equal(containsQueries.length, 1)
    assert.deepEqual(containsQueries[0], {
      origins: [
        'https://geocoding-api.open-meteo.com/*',
        'https://api.open-meteo.com/*'
      ]
    })

    const deniedRequestPromise = requestWeatherHostPermission()
    assert.equal(requestQueries.length, 1)
    assert.deepEqual(requestQueries[0], {
      origins: [
        'https://geocoding-api.open-meteo.com/*',
        'https://api.open-meteo.com/*'
      ]
    })
    assert.equal(await deniedRequestPromise, false)
    assert.equal(await hasWeatherHostPermission(), false)

    allowGrantOnRequest = true
    const grantedRequestPromise = requestWeatherHostPermission()
    assert.equal(requestQueries.length, 2)
    assert.equal(await grantedRequestPromise, true)
    assert.equal(await hasWeatherHostPermission(), true)

    runtime.lastError = { message: 'user gesture required' }
    assert.equal(await hasWeatherHostPermission(), false)
    assert.equal(await requestWeatherHostPermission(), false)
    runtime.lastError = undefined
  })

  test('blocks forecast and city search fetch calls when unauthorized and recovers after user grants', async () => {
    const beijing: NewtabWeatherLocation = WEATHER_PRESET_CITIES[0]
    let fetchCalls = 0
    let granted = false
    let approveRequest = false

    const permissionsApi: WeatherHostPermissionsApi = {
      contains: (_query, callback) => callback?.(granted),
      request: (_query, callback) => {
        if (approveRequest) {
          granted = true
        }
        callback?.(approveRequest)
      }
    }

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      fetchCalls += 1
      const url = String(input)
      if (url.startsWith('https://geocoding-api.open-meteo.com/')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                name: '北京',
                admin1: '北京市',
                country: '中国',
                latitude: 39.9042,
                longitude: 116.4074,
                timezone: 'Asia/Shanghai'
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response(
        JSON.stringify({
          current: {
            temperature_2m: 18,
            apparent_temperature: 17,
            relative_humidity_2m: 50,
            weather_code: 1,
            wind_speed_10m: 9,
            is_day: 1
          },
          daily: {
            time: ['2026-11-24'],
            weather_code: [1],
            temperature_2m_max: [20],
            temperature_2m_min: [10]
          }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }) as typeof fetch

    await assert.rejects(
      () => fetchWeatherForecast(beijing, undefined, { permissionsApi }),
      (error: unknown) => isWeatherHostPermissionError(error)
    )
    await assert.rejects(
      () => searchWeatherCities('北京', undefined, { permissionsApi }),
      (error: unknown) => isWeatherHostPermissionError(error)
    )
    assert.equal(fetchCalls, 0)

    const deniedGrant = await requestWeatherHostPermission({ permissionsApi })
    assert.equal(deniedGrant, false)
    await assert.rejects(
      () => fetchWeatherForecast(beijing, undefined, { permissionsApi }),
      (error: unknown) => isWeatherHostPermissionError(error)
    )
    assert.equal(fetchCalls, 0)

    approveRequest = true
    const approvedGrant = await requestWeatherHostPermission({ permissionsApi })
    assert.equal(approvedGrant, true)

    const cities = await searchWeatherCities('北京', undefined, { permissionsApi })
    assert.equal(cities.length, 1)
    const snapshot = await fetchWeatherForecast(beijing, undefined, { permissionsApi })
    assert.equal(snapshot.temperatureC, 18)
    assert.equal(fetchCalls, 2)
  })
})
