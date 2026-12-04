import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import {
  DEFAULT_NEWTAB_CLOCK_PREFS,
  MAX_NEWTAB_CLOCK_GREETING_NAME_LENGTH,
  NEWTAB_CLOCK_PREFS_STORAGE_KEY,
  formatChineseLunarDate,
  formatNewtabClockSnapshot,
  loadNewtabClockPrefs,
  loadNewtabClockPrefsDetailed,
  normalizeNewtabClockPrefs,
  saveNewtabClockPrefs
} from './newtab-widgets-data.js'

const originalChromeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'chrome')

function restoreChromeGlobal(): void {
  if (originalChromeDescriptor) {
    Object.defineProperty(globalThis, 'chrome', originalChromeDescriptor)
  } else {
    Reflect.deleteProperty(globalThis, 'chrome')
  }
}

function installMockChromeStorage(
  initialStore: Record<string, unknown> = {},
  options: { failGet?: boolean; failSet?: boolean; onSet?: () => void } = {}
): Record<string, unknown> {
  const store: Record<string, unknown> = { ...initialStore }
  let writeFailed = false
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: {
        get lastError() {
          if (writeFailed) return { message: 'storage write error' }
          return options.failGet ? { message: 'storage read error' } : undefined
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
            if (keys && !Array.isArray(keys)) {
              callback(
                structuredClone(
                  Object.fromEntries(
                    Object.entries(keys).map(([key, fallback]) => [
                      key,
                      Object.hasOwn(store, key) ? store[key] : fallback
                    ])
                  )
                )
              )
              return
            }
            callback(structuredClone(store))
          },
          set: (payload: Record<string, unknown>, callback: () => void) => {
            options.onSet?.()
            if (options.failSet) {
              writeFailed = true
              try {
                callback()
              } finally {
                writeFailed = false
              }
              return
            }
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

afterEach(() => {
  restoreChromeGlobal()
})

describe('newtab clock data', () => {
  test('normalizes malformed clock preferences safely', () => {
    assert.deepEqual(normalizeNewtabClockPrefs(null), DEFAULT_NEWTAB_CLOCK_PREFS)
    assert.deepEqual(normalizeNewtabClockPrefs('invalid'), DEFAULT_NEWTAB_CLOCK_PREFS)
    assert.deepEqual(
      normalizeNewtabClockPrefs({ use24Hour: false, showSeconds: 'yes', showGreeting: false }),
      {
        use24Hour: false,
        showSeconds: false,
        showGreeting: false,
        showLunar: false,
        greetingName: ''
      }
    )
    assert.deepEqual(
      normalizeNewtabClockPrefs({
        showLunar: true,
        greetingName: '  小明同学  '
      }),
      {
        use24Hour: true,
        showSeconds: false,
        showGreeting: true,
        showLunar: true,
        greetingName: '小明同学'
      }
    )
    const oversizedName = `  ${'很长的自定义称呼名字测试超长截断字符一二三四五六七八九十'}  `
    const normalizedOversized = normalizeNewtabClockPrefs({ greetingName: oversizedName })
    assert.equal(normalizedOversized.greetingName.length, MAX_NEWTAB_CLOCK_GREETING_NAME_LENGTH)
    assert.equal(normalizeNewtabClockPrefs({ greetingName: 123, showLunar: 'yes' }).greetingName, '')
    assert.equal(normalizeNewtabClockPrefs({ greetingName: 123, showLunar: 'yes' }).showLunar, false)
  })

  test('formats 24h, 12h, seconds, date, and time-of-day greetings accurately', () => {
    const morning = new Date(2026, 10, 24, 8, 5, 9)
    assert.deepEqual(formatNewtabClockSnapshot(morning, DEFAULT_NEWTAB_CLOCK_PREFS), {
      timeText: '08:05',
      secondsText: '',
      periodText: '',
      dateText: '11月24日 星期二',
      lunarText: '',
      greetingText: '早上好'
    })

    const afternoon = new Date(2026, 10, 24, 15, 7, 42)
    assert.deepEqual(
      formatNewtabClockSnapshot(afternoon, { use24Hour: false, showSeconds: true }),
      {
        timeText: '3:07',
        secondsText: '42',
        periodText: '下午',
        dateText: '11月24日 星期二',
        lunarText: '',
        greetingText: '下午好'
      }
    )

    const greetingCases: Array<[number, string]> = [
      [0, '凌晨好'],
      [4, '凌晨好'],
      [5, '早上好'],
      [11, '早上好'],
      [12, '中午好'],
      [13, '中午好'],
      [14, '下午好'],
      [17, '下午好'],
      [18, '晚上好'],
      [22, '晚上好'],
      [23, '夜深了']
    ]
    for (const [hourValue, expectedGreeting] of greetingCases) {
      const sampleDate = new Date(2026, 10, 24, hourValue, 0, 0)
      const snapshot = formatNewtabClockSnapshot(sampleDate, DEFAULT_NEWTAB_CLOCK_PREFS)
      assert.equal(snapshot.greetingText, expectedGreeting)
    }
  })

  test('formats Chinese lunar dates, custom greeting name, and degrades gracefully if Intl fails', () => {
    assert.equal(formatChineseLunarDate(new Date(2026, 1, 17, 12, 0, 0)), '农历正月初一')
    assert.equal(formatChineseLunarDate(new Date(2026, 1, 26, 12, 0, 0)), '农历正月初十')
    assert.equal(formatChineseLunarDate(new Date(2026, 2, 3, 12, 0, 0)), '农历正月十五')
    assert.equal(formatChineseLunarDate(new Date(2026, 2, 8, 12, 0, 0)), '农历正月二十')
    assert.equal(formatChineseLunarDate(new Date(2026, 2, 12, 12, 0, 0)), '农历正月廿四')
    assert.equal(formatChineseLunarDate(new Date(2026, 2, 18, 12, 0, 0)), '农历正月三十')
    assert.equal(formatChineseLunarDate(new Date(2025, 6, 27, 12, 0, 0)), '农历闰六月初三')
    assert.equal(formatChineseLunarDate(new Date(2026, 10, 22, 12, 0, 0)), '农历十月十四')
    assert.equal(formatChineseLunarDate(new Date(Number.NaN)), '')

    const sampleDate = new Date(2026, 10, 22, 9, 30, 0)
    const snapshotWithLunarAndName = formatNewtabClockSnapshot(sampleDate, {
      showLunar: true,
      showGreeting: true,
      greetingName: '  小明  '
    })
    assert.equal(snapshotWithLunarAndName.lunarText, '农历十月十四')
    assert.equal(snapshotWithLunarAndName.greetingText, '早上好，小明')

    const snapshotHiddenGreeting = formatNewtabClockSnapshot(sampleDate, {
      showLunar: false,
      showGreeting: false,
      greetingName: '小明'
    })
    assert.equal(snapshotHiddenGreeting.lunarText, '')
    assert.equal(snapshotHiddenGreeting.greetingText, '')

    const originalDateTimeFormat = Intl.DateTimeFormat
    Object.defineProperty(Intl, 'DateTimeFormat', {
      configurable: true,
      writable: true,
      value: function ThrowingDateTimeFormat() {
        throw new RangeError('unsupported calendar')
      }
    })
    try {
      assert.equal(formatChineseLunarDate(sampleDate), '')
    } finally {
      Object.defineProperty(Intl, 'DateTimeFormat', {
        configurable: true,
        writable: true,
        value: originalDateTimeFormat
      })
    }
  })

  test('loads and saves clock prefs with or without chrome.storage', async () => {
    Reflect.deleteProperty(globalThis, 'chrome')
    assert.deepEqual(await loadNewtabClockPrefs(), DEFAULT_NEWTAB_CLOCK_PREFS)
    assert.deepEqual(
      await saveNewtabClockPrefs({ use24Hour: false, showSeconds: true, showGreeting: false }),
      {
        use24Hour: false,
        showSeconds: true,
        showGreeting: false,
        showLunar: false,
        greetingName: ''
      }
    )

    const store = installMockChromeStorage()
    await saveNewtabClockPrefs({
      use24Hour: false,
      showSeconds: true,
      showGreeting: true,
      showLunar: true,
      greetingName: '小明'
    })
    assert.deepEqual(store[NEWTAB_CLOCK_PREFS_STORAGE_KEY], {
      use24Hour: false,
      showSeconds: true,
      showGreeting: true,
      showLunar: true,
      greetingName: '小明'
    })
    assert.deepEqual(await loadNewtabClockPrefs(), {
      use24Hour: false,
      showSeconds: true,
      showGreeting: true,
      showLunar: true,
      greetingName: '小明'
    })

    installMockChromeStorage({}, { failGet: true })
    assert.deepEqual(await loadNewtabClockPrefs(), DEFAULT_NEWTAB_CLOCK_PREFS)
  })

  test('loadNewtabClockPrefsDetailed reports success and storage read failures', async () => {
    Reflect.deleteProperty(globalThis, 'chrome')
    assert.deepEqual(await loadNewtabClockPrefsDetailed(), {
      ok: true,
      prefs: DEFAULT_NEWTAB_CLOCK_PREFS
    })

    installMockChromeStorage({
      [NEWTAB_CLOCK_PREFS_STORAGE_KEY]: {
        use24Hour: false,
        showSeconds: true,
        showGreeting: false
      }
    })
    assert.deepEqual(await loadNewtabClockPrefsDetailed(), {
      ok: true,
      prefs: {
        use24Hour: false,
        showSeconds: true,
        showGreeting: false,
        showLunar: false,
        greetingName: ''
      }
    })

    installMockChromeStorage({}, { failGet: true })
    const failed = await loadNewtabClockPrefsDetailed()
    assert.equal(failed.ok, false)
    assert.deepEqual(failed.prefs, DEFAULT_NEWTAB_CLOCK_PREFS)
    assert.ok(failed.error)
  })
})
