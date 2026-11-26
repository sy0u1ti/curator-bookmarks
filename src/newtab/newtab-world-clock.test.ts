import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import {
  DEFAULT_WORLD_CLOCK_CITIES,
  MAX_WORLD_CLOCK_CITIES,
  NEWTAB_WORLD_CLOCK_STORAGE_KEY,
  WORLD_CLOCK_CATALOG,
  addWorldClockCity,
  buildMultiTimezoneShareText,
  buildSingleCityShareText,
  canonicalizeIanaTimeZone,
  createDefaultNewtabWorldClockState,
  formatCityClockSnapshot,
  formatScrubOffsetLabel,
  getTimeZoneOffsetMinutes,
  isValidIanaTimeZone,
  loadNewtabWorldClockDetailed,
  moveWorldClockCity,
  normalizeNewtabWorldClockState,
  removeWorldClockCity,
  saveNewtabWorldClockState,
  searchWorldClockCatalog,
  toggleWorldClock24Hour,
  type NewtabWorldClockCity
} from './newtab-world-clock.js'

const originalChromeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')

function restoreGlobals(): void {
  if (originalChromeDescriptor) {
    Object.defineProperty(globalThis, 'chrome', originalChromeDescriptor)
  } else {
    delete (globalThis as { chrome?: unknown }).chrome
  }

  if (originalLocalStorageDescriptor) {
    Object.defineProperty(globalThis, 'localStorage', originalLocalStorageDescriptor)
  } else {
    delete (globalThis as { localStorage?: unknown }).localStorage
  }
}

afterEach(() => {
  restoreGlobals()
})

describe('newtab world clock catalog and validation', () => {
  test('validates IANA timezones accurately', () => {
    assert.equal(isValidIanaTimeZone('UTC'), true)
    assert.equal(isValidIanaTimeZone('Asia/Shanghai'), true)
    assert.equal(isValidIanaTimeZone('America/New_York'), true)
    assert.equal(isValidIanaTimeZone('Europe/London'), true)
    assert.equal(isValidIanaTimeZone('Asia/Kolkata'), true)

    assert.equal(isValidIanaTimeZone(''), false)
    assert.equal(isValidIanaTimeZone('   '), false)
    assert.equal(isValidIanaTimeZone(' Asia/Shanghai '), false)
    assert.equal(isValidIanaTimeZone('Invalid/Zone'), false)
    assert.equal(isValidIanaTimeZone('Mars/Phobos'), false)
    assert.equal(isValidIanaTimeZone(null), false)
    assert.equal(isValidIanaTimeZone(12345), false)
  })

  test('ships a curated catalog of valid, distinct global cities', () => {
    assert.ok(WORLD_CLOCK_CATALOG.length >= 40)
    const seenIds = new Set<string>()
    const seenZones = new Set<string>()
    for (const entry of WORLD_CLOCK_CATALOG) {
      assert.ok(entry.id.length > 0)
      assert.ok(entry.city.length > 0)
      assert.ok(entry.region.length > 0)
      assert.ok(entry.keywords.length > 0)
      assert.equal(isValidIanaTimeZone(entry.timeZone), true, `invalid tz ${entry.timeZone}`)
      assert.equal(seenIds.has(entry.id), false, `duplicate id ${entry.id}`)
      assert.equal(seenZones.has(entry.timeZone), false, `duplicate tz ${entry.timeZone}`)
      seenIds.add(entry.id)
      seenZones.add(entry.timeZone)
    }

    assert.deepEqual(
      DEFAULT_WORLD_CLOCK_CITIES.map((entry) => entry.timeZone),
      ['Asia/Shanghai', 'Asia/Tokyo', 'Europe/London', 'America/New_York']
    )
  })
})

describe('newtab world clock timezone math and formatting', () => {
  test('computes DST-accurate timezone offsets for winter and summer', () => {
    const winterEpochMs = Date.UTC(2026, 0, 15, 12, 0, 0, 875)
    const summerEpochMs = Date.UTC(2026, 6, 15, 12, 0, 0, 125)

    assert.equal(getTimeZoneOffsetMinutes('America/New_York', winterEpochMs), -300)
    assert.equal(getTimeZoneOffsetMinutes('America/New_York', summerEpochMs), -240)

    assert.equal(getTimeZoneOffsetMinutes('Europe/London', winterEpochMs), 0)
    assert.equal(getTimeZoneOffsetMinutes('Europe/London', summerEpochMs), 60)

    assert.equal(getTimeZoneOffsetMinutes('Asia/Shanghai', winterEpochMs), 480)
    assert.equal(getTimeZoneOffsetMinutes('Asia/Shanghai', summerEpochMs), 480)

    assert.equal(getTimeZoneOffsetMinutes('Asia/Kolkata', winterEpochMs), 330)
    assert.equal(getTimeZoneOffsetMinutes('Asia/Kathmandu', winterEpochMs), 345)
  })

  test('formats day boundaries, 12h/24h clocks, half-hour offsets, and periods', () => {
    const beijing: NewtabWorldClockCity = {
      id: 'beijing',
      city: '北京',
      region: '中国',
      timeZone: 'Asia/Shanghai'
    }
    const tokyo: NewtabWorldClockCity = {
      id: 'tokyo',
      city: '东京',
      region: '日本',
      timeZone: 'Asia/Tokyo'
    }
    const newYork: NewtabWorldClockCity = {
      id: 'new-york',
      city: '纽约',
      region: '美国',
      timeZone: 'America/New_York'
    }
    const bengaluru: NewtabWorldClockCity = {
      id: 'bengaluru',
      city: '班加罗尔',
      region: '印度',
      timeZone: 'Asia/Kolkata'
    }

    const morningBeijingEpochMs = Date.UTC(2026, 10, 24, 1, 30, 0)
    const beijingSnapshot = formatCityClockSnapshot(
      beijing,
      morningBeijingEpochMs,
      'Asia/Shanghai',
      true
    )
    assert.equal(beijingSnapshot.timeText, '09:30')
    assert.equal(beijingSnapshot.dateLabel, '11/24 周二')
    assert.equal(beijingSnapshot.dayDiffLabel, '今天')
    assert.equal(beijingSnapshot.offsetDiffLabel, '本地')
    assert.equal(beijingSnapshot.hour24, 9)
    assert.equal(beijingSnapshot.period, 'work')
    assert.equal(beijingSnapshot.periodLabel, '工作时段')

    const newYorkYesterday = formatCityClockSnapshot(
      newYork,
      morningBeijingEpochMs,
      'Asia/Shanghai',
      false
    )
    assert.equal(newYorkYesterday.timeText, '08:30 PM')
    assert.equal(newYorkYesterday.dateLabel, '11/23 周一')
    assert.equal(newYorkYesterday.dayDiffLabel, '昨天')
    assert.equal(newYorkYesterday.offsetDiffLabel, '-13h')
    assert.equal(newYorkYesterday.hour24, 20)
    assert.equal(newYorkYesterday.period, 'evening')
    assert.equal(newYorkYesterday.periodLabel, '傍晚')

    const lateBeijingEpochMs = Date.UTC(2026, 10, 24, 15, 30, 0)
    const tokyoTomorrow = formatCityClockSnapshot(
      tokyo,
      lateBeijingEpochMs,
      'Asia/Shanghai',
      true
    )
    assert.equal(tokyoTomorrow.timeText, '00:30')
    assert.equal(tokyoTomorrow.dateLabel, '11/25 周三')
    assert.equal(tokyoTomorrow.dayDiffLabel, '明天')
    assert.equal(tokyoTomorrow.offsetDiffLabel, '+1h')
    assert.equal(tokyoTomorrow.hour24, 0)
    assert.equal(tokyoTomorrow.period, 'night')
    assert.equal(tokyoTomorrow.periodLabel, '夜间')

    const tokyoTomorrow12h = formatCityClockSnapshot(
      tokyo,
      lateBeijingEpochMs,
      'Asia/Shanghai',
      false
    )
    assert.equal(tokyoTomorrow12h.timeText, '12:30 AM')

    const kolkataVsUtc = formatCityClockSnapshot(
      bengaluru,
      morningBeijingEpochMs,
      'UTC',
      true
    )
    assert.equal(kolkataVsUtc.timeText, '07:00')
    assert.equal(kolkataVsUtc.offsetDiffLabel, '+5.5h')
    assert.equal(kolkataVsUtc.period, 'morning')
    assert.equal(kolkataVsUtc.periodLabel, '清晨')

    const kolkataVsBeijing = formatCityClockSnapshot(
      bengaluru,
      morningBeijingEpochMs,
      'Asia/Shanghai',
      true
    )
    assert.equal(kolkataVsBeijing.offsetDiffLabel, '-2.5h')

    const noonBeijingEpochMs = Date.UTC(2026, 10, 24, 4, 15, 0)
    const noon12h = formatCityClockSnapshot(beijing, noonBeijingEpochMs, 'Asia/Shanghai', false)
    assert.equal(noon12h.timeText, '12:15 PM')

    const newYearEveUtcMs = Date.UTC(2026, 11, 31, 23, 30, 0)
    const tokyoNewYear = formatCityClockSnapshot(tokyo, newYearEveUtcMs, 'Europe/London', true)
    assert.equal(tokyoNewYear.dateLabel, '01/01 周五')
    assert.equal(tokyoNewYear.dayDiffLabel, '明天')
  })
})

describe('newtab world clock search, state mutations, and share text', () => {
  test('searches catalog by Chinese, English, and timezone abbreviations while excluding added zones', () => {
    const tokyoResults = searchWorldClockCatalog('东京')
    assert.equal(tokyoResults[0]?.timeZone, 'Asia/Tokyo')

    const pstResults = searchWorldClockCatalog('PST')
    assert.ok(pstResults.some((entry) => entry.timeZone === 'America/Los_Angeles'))

    const frankfurtResults = searchWorldClockCatalog('Frankfurt')
    assert.equal(frankfurtResults[0]?.timeZone, 'Europe/Berlin')

    const siliconValleyResults = searchWorldClockCatalog('硅谷')
    assert.equal(siliconValleyResults[0]?.timeZone, 'America/Los_Angeles')

    const filteredOut = searchWorldClockCatalog('东京', ['Asia/Tokyo'])
    assert.equal(filteredOut.some((entry) => entry.timeZone === 'Asia/Tokyo'), false)

    const defaultList = searchWorldClockCatalog('', ['UTC', 'Asia/Shanghai'])
    assert.equal(defaultList.length, WORLD_CLOCK_CATALOG.length - 2)
  })

  test('handles add dedup and cap, remove to empty, reorder, 24h toggle, and normalization', () => {
    let state = createDefaultNewtabWorldClockState(1000)
    assert.equal(state.cities.length, 4)

    const duplicateAttempt = addWorldClockCity(
      state,
      { id: 'tokyo-dup', city: '东京', region: '日本', timeZone: 'Asia/Tokyo' },
      1001
    )
    assert.equal(duplicateAttempt, state)

    const invalidAttempt = addWorldClockCity(
      state,
      { id: 'mars', city: '火星', region: '太阳系', timeZone: 'Mars/Phobos' },
      1002
    )
    assert.equal(invalidAttempt, state)

    const extraEntries = WORLD_CLOCK_CATALOG.filter(
      (entry) => !state.cities.some((existing) => existing.timeZone === entry.timeZone)
    )
    for (let index = 0; index < 6; index += 1) {
      state = addWorldClockCity(state, extraEntries[index], 2000 + index)
    }
    assert.equal(state.cities.length, MAX_WORLD_CLOCK_CITIES)

    const overflowAttempt = addWorldClockCity(state, extraEntries[7], 3000)
    assert.equal(overflowAttempt, state)

    const movedUp = moveWorldClockCity(state, 'Asia/Tokyo', 'up', 3100)
    assert.equal(movedUp.cities[0].timeZone, 'Asia/Tokyo')
    assert.equal(movedUp.cities[1].timeZone, 'Asia/Shanghai')
    assert.equal(movedUp.updatedAt, 3100)

    const boundaryMove = moveWorldClockCity(movedUp, 'Asia/Tokyo', 'up', 3101)
    assert.equal(boundaryMove, movedUp)

    const movedDown = moveWorldClockCity(movedUp, 'Asia/Tokyo', 'down', 3102)
    assert.equal(movedDown.cities[1].timeZone, 'Asia/Tokyo')

    const toggled = toggleWorldClock24Hour(movedDown, 3200)
    assert.equal(toggled.use24Hour, false)
    assert.equal(toggled.updatedAt, 3200)

    let emptiedState = toggled
    for (const entry of [...emptiedState.cities]) {
      emptiedState = removeWorldClockCity(emptiedState, entry.timeZone, 3300)
    }
    assert.equal(emptiedState.cities.length, 0)

    const defaultNormalized = normalizeNewtabWorldClockState(undefined)
    assert.equal(defaultNormalized.cities.length, 4)
    assert.equal(defaultNormalized.use24Hour, true)

    const preservedEmpty = normalizeNewtabWorldClockState({
      version: 1,
      use24Hour: false,
      cities: [],
      updatedAt: 500
    })
    assert.equal(preservedEmpty.cities.length, 0)
    assert.equal(preservedEmpty.use24Hour, false)
    assert.equal(preservedEmpty.updatedAt, 500)

    const sanitized = normalizeNewtabWorldClockState({
      version: 99,
      use24Hour: true,
      updatedAt: 777.9,
      cities: [
        { id: 'bad', city: 'Bad', region: 'None', timeZone: 'Invalid/Zone' },
        { id: '  ', city: '  东京\u0007\n市  ', region: ' 日本\t ', timeZone: 'Asia/Tokyo' },
        { id: 'dup', city: '重复东京', region: '日本', timeZone: 'Asia/Tokyo' },
        { id: 'sydney', city: '   ', region: '', timeZone: 'Australia/Sydney' }
      ]
    })
    assert.equal(sanitized.version, 1)
    assert.equal(sanitized.updatedAt, 777)
    assert.equal(sanitized.cities.length, 2)
    assert.equal(sanitized.cities[0].city, '东京 市')
    assert.equal(sanitized.cities[0].region, '日本')
    assert.equal(sanitized.cities[0].id, 'tokyo')
    assert.equal(sanitized.cities[1].city, '悉尼')
    assert.equal(sanitized.cities[1].region, '澳大利亚')
  })

  test('builds readable multi-timezone and single-city share text', () => {
    assert.equal(formatScrubOffsetLabel(0), '当前时刻')
    assert.equal(formatScrubOffsetLabel(120), '+2h')
    assert.equal(formatScrubOffsetLabel(-90), '-1.5h')
    assert.equal(buildMultiTimezoneShareText([], 0), '')

    const baseEpochMs = Date.UTC(2026, 10, 24, 6, 30, 0)
    const offsetMinutes = 120
    const targetEpochMs = baseEpochMs + offsetMinutes * 60_000
    const snapshots = DEFAULT_WORLD_CLOCK_CITIES.map((city) =>
      formatCityClockSnapshot(city, targetEpochMs, 'Asia/Shanghai', true)
    )

    const previewText = buildMultiTimezoneShareText(snapshots, offsetMinutes)
    assert.equal(
      previewText,
      '跨时区参考（+2h 预览）：北京 16:30（今天） · 东京 17:30（今天） · 伦敦 08:30（今天） · 纽约 03:30（今天）'
    )

    const liveText = buildMultiTimezoneShareText(snapshots, 0)
    assert.match(liveText, /^跨时区参考（当前时刻）：/)

    const singleText = buildSingleCityShareText(snapshots[0], offsetMinutes)
    assert.equal(singleText, '北京 16:30（11/24 周二 · 今天 · +2h 预览）')
  })
})

describe('newtab world clock storage persistence', () => {
  test('round-trips via chrome.storage.local and reports read/write errors safely', async () => {
    const backingStore: Record<string, unknown> = {}
    const runtimeState: { lastError?: { message: string } } = {}

    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        storage: {
          local: {
            get: (key: string, callback: (items: Record<string, unknown>) => void) => {
              callback({ [key]: backingStore[key] })
            },
            set: (items: Record<string, unknown>, callback: () => void) => {
              Object.assign(backingStore, items)
              callback()
            }
          }
        },
        runtime: runtimeState
      }
    })

    const initialLoad = await loadNewtabWorldClockDetailed()
    assert.equal(initialLoad.ok, true)
    assert.equal(initialLoad.errorMessage, '')
    assert.equal(initialLoad.state.cities.length, 4)

    const customState = {
      version: 1 as const,
      use24Hour: false,
      cities: [
        { id: 'singapore', city: '新加坡', region: '新加坡', timeZone: 'Asia/Singapore' }
      ],
      updatedAt: 9001
    }
    const saveResult = await saveNewtabWorldClockState(customState)
    assert.equal(saveResult.ok, true)
    assert.equal(saveResult.errorMessage, '')
    assert.ok(backingStore[NEWTAB_WORLD_CLOCK_STORAGE_KEY])

    const reloadResult = await loadNewtabWorldClockDetailed()
    assert.equal(reloadResult.ok, true)
    assert.equal(reloadResult.state.use24Hour, false)
    assert.deepEqual(reloadResult.state.cities, customState.cities)
    assert.equal(reloadResult.state.updatedAt, 9001)

    const emptySave = await saveNewtabWorldClockState({
      version: 1,
      use24Hour: true,
      cities: [],
      updatedAt: 9002
    })
    assert.equal(emptySave.ok, true)
    const emptyReload = await loadNewtabWorldClockDetailed()
    assert.equal(emptyReload.ok, true)
    assert.equal(emptyReload.state.cities.length, 0)

    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        storage: {
          local: {
            get: (_key: string, callback: (items: Record<string, unknown>) => void) => {
              runtimeState.lastError = { message: 'world clock read error' }
              callback({})
              delete runtimeState.lastError
            },
            set: (_items: Record<string, unknown>, callback: () => void) => {
              runtimeState.lastError = { message: 'world clock write error' }
              callback()
              delete runtimeState.lastError
            }
          }
        },
        runtime: runtimeState
      }
    })

    const failedLoad = await loadNewtabWorldClockDetailed()
    assert.equal(failedLoad.ok, false)
    assert.match(failedLoad.errorMessage, /world clock read error/)

    const failedSave = await saveNewtabWorldClockState(customState)
    assert.equal(failedSave.ok, false)
    assert.match(failedSave.errorMessage, /world clock write error/)
  })
})

describe('newtab-world-clock canonicalization and scan bounds', () => {
  test('canonicalizes case-insensitive IANA zones and bounds invalid scan length', () => {
    assert.equal(canonicalizeIanaTimeZone('asia/tokyo'), 'Asia/Tokyo')
    const normalized = normalizeNewtabWorldClockState({
      version: 1,
      use24Hour: true,
      cities: [
        { id: 't1', city: '东京', region: '日本', timeZone: 'asia/tokyo' },
        { id: 't2', city: '东京重复', region: '日本', timeZone: 'Asia/Tokyo' }
      ],
      updatedAt: 1000
    })
    assert.equal(normalized.cities.length, 1)
    assert.equal(normalized.cities[0].timeZone, 'Asia/Tokyo')

    const oversizedInvalid = Array.from({ length: 100 }, (_, index) =>
      index < 70
        ? { id: `bad-${index}`, city: 'Bad', region: '', timeZone: `Invalid/Zone_${index}` }
        : { id: 'late-ok', city: '伦敦', region: '英国', timeZone: 'Europe/London' }
    )
    const bounded = normalizeNewtabWorldClockState({
      version: 1,
      use24Hour: true,
      cities: oversizedInvalid,
      updatedAt: 1000
    })
    assert.equal(bounded.cities.length, 0)
  })
})
