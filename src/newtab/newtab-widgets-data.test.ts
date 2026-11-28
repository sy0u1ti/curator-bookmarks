import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import { getNewtabNotesSession } from './newtab-notes-session.js'
import {
  DEFAULT_NEWTAB_CLOCK_PREFS,
  DEFAULT_NEWTAB_FOCUS_STATE,
  DEFAULT_NEWTAB_NOTES_STATE,
  MAX_NEWTAB_CLOCK_GREETING_NAME_LENGTH,
  MAX_NEWTAB_NOTES_LENGTH,
  MAX_NEWTAB_TODO_ITEMS,
  MAX_NEWTAB_WORLD_CLOCKS,
  NEWTAB_CLOCK_PREFS_STORAGE_KEY,
  NEWTAB_FOCUS_STORAGE_KEY,
  NEWTAB_NOTES_STORAGE_KEY,
  WORLD_CLOCK_PRESETS,
  addNewtabTodoItem,
  clearCompletedNewtabTodos,
  formatChineseLunarDate,
  formatNewtabClockSnapshot,
  formatPomodoroSeconds,
  formatRediscoverAgeLabel,
  formatWorldClockEntry,
  getNewtabNotesStats,
  isValidTimeZone,
  loadNewtabClockPrefs,
  loadNewtabClockPrefsDetailed,
  loadNewtabFocusDetailed,
  loadNewtabFocusState,
  mutateNewtabFocusState,
  loadNewtabNotesDetailed,
  loadNewtabNotesState,
  normalizeNewtabClockPrefs,
  normalizeNewtabFocusState,
  normalizeNewtabNotesState,
  pickRediscoverBookmarks,
  removeNewtabTodoItem,
  saveNewtabClockPrefs,
  saveNewtabFocusState,
  saveNewtabNotesState,
  submitNewtabTodo,
  toggleNewtabTodoItem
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
              callback(structuredClone(Object.fromEntries(Object.entries(keys).map(([key, fallback]) => [key, Object.hasOwn(store, key) ? store[key] : fallback]))))
              return
            }
            callback(structuredClone(store))
          },
          set: (payload: Record<string, unknown>, callback: () => void) => {
            options.onSet?.()
            if (options.failSet) {
              writeFailed = true
              try { callback() } finally { writeFailed = false }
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

describe('newtab clock widget data', () => {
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
        showTodayFocus: true,
        greetingName: '',
        worldClocks: []
      }
    )
    assert.deepEqual(
      normalizeNewtabClockPrefs({
        showLunar: true,
        showTodayFocus: true,
        greetingName: '  小明同学  '
      }),
      {
        use24Hour: true,
        showSeconds: false,
        showGreeting: true,
        showLunar: true,
        showTodayFocus: true,
        greetingName: '小明同学',
        worldClocks: []
      }
    )
    const oversizedName = `  ${'很长的自定义称呼名字测试超长截断字符一二三四五六七八九十'}  `
    const normalizedOversized = normalizeNewtabClockPrefs({ greetingName: oversizedName })
    assert.equal(normalizedOversized.greetingName.length, MAX_NEWTAB_CLOCK_GREETING_NAME_LENGTH)
    assert.equal(normalizeNewtabClockPrefs({ greetingName: 123, showLunar: 'yes' }).greetingName, '')
    assert.equal(normalizeNewtabClockPrefs({ greetingName: 123, showLunar: 'yes' }).showLunar, false)
  })

  test('normalizes, deduplicates, and caps world clocks while validating time zones', () => {
    assert.equal(MAX_NEWTAB_WORLD_CLOCKS, 4)
    assert.equal(WORLD_CLOCK_PRESETS.length, 8)
    assert.deepEqual(
      WORLD_CLOCK_PRESETS.map((city) => city.timeZone),
      [
        'Asia/Tokyo',
        'Asia/Singapore',
        'Europe/London',
        'Europe/Paris',
        'America/New_York',
        'America/Los_Angeles',
        'Australia/Sydney',
        'UTC'
      ]
    )

    assert.equal(isValidTimeZone('Asia/Tokyo'), true)
    assert.equal(isValidTimeZone('UTC'), true)
    assert.equal(isValidTimeZone(''), false)
    assert.equal(isValidTimeZone(' Asia/Tokyo '), false)
    assert.equal(isValidTimeZone('Mars/Olympus'), false)

    const normalized = normalizeNewtabClockPrefs({
      use24Hour: true,
      showSeconds: false,
      showGreeting: true,
      worldClocks: [
        { id: 'tokyo', label: ' 东京 ', timeZone: 'Asia/Tokyo' },
        { id: 'tokyo-dup-zone', label: '重复时区', timeZone: 'Asia/Tokyo' },
        { id: 'tokyo', label: '重复 ID', timeZone: 'Europe/London' },
        { id: 'bad-zone', label: '无效', timeZone: 'Invalid/Zone' },
        { id: 'empty-label', label: '   ', timeZone: 'UTC' },
        { id: 'london', label: '伦敦', timeZone: 'Europe/London' },
        { id: 'new-york', label: '纽约', timeZone: 'America/New_York' },
        { id: 'sydney', label: '悉尼', timeZone: 'Australia/Sydney' },
        { id: 'utc', label: 'UTC', timeZone: 'UTC' }
      ]
    })

    assert.deepEqual(normalized.worldClocks, [
      { id: 'tokyo', label: '东京', timeZone: 'Asia/Tokyo' },
      { id: 'london', label: '伦敦', timeZone: 'Europe/London' },
      { id: 'new-york', label: '纽约', timeZone: 'America/New_York' },
      { id: 'sydney', label: '悉尼', timeZone: 'Australia/Sydney' }
    ])
  })

  test('formats world clock entries in 24h and 12h modes with day diff labels', () => {
    const fixedUtcDate = new Date('2026-11-24T15:30:00.000Z')
    const tokyo24 = formatWorldClockEntry(WORLD_CLOCK_PRESETS[0], fixedUtcDate, true)
    assert.equal(tokyo24.id, 'tokyo')
    assert.equal(tokyo24.label, '东京')
    assert.equal(tokyo24.timeZone, 'Asia/Tokyo')
    assert.equal(tokyo24.timeText, '00:30')

    const tokyo12 = formatWorldClockEntry(WORLD_CLOCK_PRESETS[0], fixedUtcDate, '12h')
    assert.equal(tokyo12.timeText, '上午 12:30')

    const newYork24 = formatWorldClockEntry(WORLD_CLOCK_PRESETS[4], fixedUtcDate, '24h')
    assert.equal(newYork24.timeText, '10:30')

    const newYork12 = formatWorldClockEntry(WORLD_CLOCK_PRESETS[4], fixedUtcDate, false)
    assert.equal(newYork12.timeText, '上午 10:30')

    const londonAfternoon12 = formatWorldClockEntry(WORLD_CLOCK_PRESETS[2], fixedUtcDate, false)
    assert.equal(londonAfternoon12.timeText, '下午 3:30')

    const noonUtcDate = new Date('2026-11-24T12:30:00.000Z')
    const utcNoon12 = formatWorldClockEntry(WORLD_CLOCK_PRESETS[7], noonUtcDate, false)
    assert.equal(utcNoon12.timeText, '下午 12:30')

    const lateLocalDate = new Date(2026, 10, 24, 23, 30, 0)
    const aheadEntry = formatWorldClockEntry(
      { id: 'kiritimati', label: '基里巴斯', timeZone: 'Pacific/Kiritimati' },
      lateLocalDate,
      true
    )
    const localOffsetMinutes = -lateLocalDate.getTimezoneOffset()
    if (localOffsetMinutes < 14 * 60) {
      assert.equal(aheadEntry.dayDiffLabel, '明日')
    }

    const earlyLocalDate = new Date(2026, 10, 24, 0, 30, 0)
    const behindEntry = formatWorldClockEntry(
      { id: 'pago-pago', label: '帕果帕果', timeZone: 'Pacific/Pago_Pago' },
      earlyLocalDate,
      true
    )
    if (localOffsetMinutes > -11 * 60) {
      assert.equal(behindEntry.dayDiffLabel, '昨日')
    }
  })

  test('reuses cached Intl.DateTimeFormat instances across repeated world clock ticks', () => {
    const originalDateTimeFormat = Intl.DateTimeFormat
    let constructCount = 0

    const TrackedDateTimeFormat = new Proxy(originalDateTimeFormat, {
      construct(target, argArray, newTarget) {
        constructCount += 1
        return Reflect.construct(target, argArray, newTarget)
      },
      apply(target, thisArg, argArray) {
        constructCount += 1
        return Reflect.apply(target, thisArg, argArray)
      }
    })

    Object.defineProperty(Intl, 'DateTimeFormat', {
      configurable: true,
      writable: true,
      value: TrackedDateTimeFormat
    })

    try {
      const berlinCity = { id: 'berlin', label: '柏林', timeZone: 'Europe/Berlin' }
      const firstTick = new Date('2026-11-24T15:30:00.000Z')
      const secondTick = new Date('2026-11-24T15:31:00.000Z')
      const thirdTick = new Date('2026-11-24T15:32:00.000Z')

      const firstEntry = formatWorldClockEntry(berlinCity, firstTick, true)
      assert.equal(firstEntry.timeText, '16:30')
      const countAfterColdCall = constructCount
      assert.ok(countAfterColdCall > 0)

      const secondEntry = formatWorldClockEntry(berlinCity, secondTick, true)
      const thirdEntry = formatWorldClockEntry(berlinCity, thirdTick, true)
      assert.equal(secondEntry.timeText, '16:31')
      assert.equal(thirdEntry.timeText, '16:32')
      assert.equal(constructCount, countAfterColdCall)

      const twelveHourEntry = formatWorldClockEntry(berlinCity, thirdTick, false)
      assert.equal(twelveHourEntry.timeText, '下午 4:32')
      const countAfterTwelveHourColdCall = constructCount
      assert.equal(countAfterTwelveHourColdCall, countAfterColdCall + 1)

      formatWorldClockEntry(berlinCity, secondTick, false)
      assert.equal(constructCount, countAfterTwelveHourColdCall)
    } finally {
      Object.defineProperty(Intl, 'DateTimeFormat', {
        configurable: true,
        writable: true,
        value: originalDateTimeFormat
      })
    }
  })

  test('formats 24h, 12h, date, seconds, and all greeting time bands', () => {
    const morningDate = new Date(2026, 10, 24, 9, 5, 7)
    assert.deepEqual(
      formatNewtabClockSnapshot(morningDate, {
        use24Hour: true,
        showSeconds: true,
        showGreeting: true
      }),
      {
        timeText: '09:05',
        secondsText: '07',
        periodText: '',
        dateText: '11月24日 星期二',
        lunarText: '',
        greetingText: '早上好'
      }
    )

    const afternoonDate = new Date(2026, 10, 24, 15, 8, 9)
    assert.deepEqual(
      formatNewtabClockSnapshot(afternoonDate, {
        use24Hour: false,
        showSeconds: false,
        showGreeting: false
      }),
      {
        timeText: '3:08',
        secondsText: '',
        periodText: '下午',
        dateText: '11月24日 星期二',
        lunarText: '',
        greetingText: ''
      }
    )

    const midnightDate = new Date(2026, 10, 24, 0, 5, 0)
    const midnightSnapshot = formatNewtabClockSnapshot(midnightDate, {
      use24Hour: false,
      showSeconds: true,
      showGreeting: true
    })
    assert.equal(midnightSnapshot.timeText, '12:05')
    assert.equal(midnightSnapshot.periodText, '上午')
    assert.equal(midnightSnapshot.greetingText, '凌晨好')

    const noonDate = new Date(2026, 10, 24, 12, 30, 0)
    const noonSnapshot = formatNewtabClockSnapshot(noonDate, {
      use24Hour: false,
      showSeconds: false,
      showGreeting: true
    })
    assert.equal(noonSnapshot.timeText, '12:30')
    assert.equal(noonSnapshot.periodText, '下午')
    assert.equal(noonSnapshot.greetingText, '中午好')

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
        showTodayFocus: true,
        greetingName: '',
        worldClocks: []
      }
    )

    const store = installMockChromeStorage()
    const sampleWorldClocks = [WORLD_CLOCK_PRESETS[0], WORLD_CLOCK_PRESETS[2]]
    await saveNewtabClockPrefs({
      use24Hour: false,
      showSeconds: true,
      showGreeting: true,
      showLunar: true,
      showTodayFocus: true,
      greetingName: '小明',
      worldClocks: sampleWorldClocks
    })
    assert.deepEqual(store[NEWTAB_CLOCK_PREFS_STORAGE_KEY], {
      use24Hour: false,
      showSeconds: true,
      showGreeting: true,
      showLunar: true,
      showTodayFocus: true,
      greetingName: '小明',
      worldClocks: sampleWorldClocks
    })
    assert.deepEqual(await loadNewtabClockPrefs(), {
      use24Hour: false,
      showSeconds: true,
      showGreeting: true,
      showLunar: true,
      showTodayFocus: true,
      greetingName: '小明',
      worldClocks: sampleWorldClocks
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
        showTodayFocus: true,
        greetingName: '',
        worldClocks: []
      }
    })

    installMockChromeStorage({}, { failGet: true })
    const failedResult = await loadNewtabClockPrefsDetailed()
    assert.equal(failedResult.ok, false)
    assert.deepEqual(failedResult.prefs, DEFAULT_NEWTAB_CLOCK_PREFS)
    assert.equal(failedResult.error, 'storage read error')
  })
})

describe('newtab notes widget data', () => {
  test('normalizes notes state and enforces MAX_NEWTAB_NOTES_LENGTH', () => {
    assert.deepEqual(normalizeNewtabNotesState(null), DEFAULT_NEWTAB_NOTES_STATE)
    const longContent = 'x'.repeat(MAX_NEWTAB_NOTES_LENGTH + 500)
    const normalized = normalizeNewtabNotesState({ content: longContent, updatedAt: 1700000000.9 })
    assert.equal(normalized.content.length, MAX_NEWTAB_NOTES_LENGTH)
    assert.equal(normalized.updatedAt, 1700000000)
    assert.equal(normalizeNewtabNotesState({ content: 'ok', updatedAt: -10 }).updatedAt, 0)
  })

  test('computes notes character and line statistics', () => {
    assert.deepEqual(getNewtabNotesStats(''), { chars: 0, lines: 0 })
    assert.deepEqual(getNewtabNotesStats('hello'), { chars: 5, lines: 1 })
    assert.deepEqual(getNewtabNotesStats('line1\nline2\nline3'), { chars: 17, lines: 3 })
    assert.deepEqual(getNewtabNotesStats('alpha\r\nbeta'), { chars: 11, lines: 2 })
  })

  test('requires actual storage for notes and persists only against the expected content', async () => {
    Reflect.deleteProperty(globalThis, 'chrome')
    await assert.rejects(loadNewtabNotesState(), /本地存储不可用/)
    await assert.rejects(saveNewtabNotesState('quick note', ''), /本地存储不可用/)

    const store = installMockChromeStorage()
    const saved = await saveNewtabNotesState('persisted note', '')
    assert.equal(saved.status, 'saved')
    assert.deepEqual(store[NEWTAB_NOTES_STORAGE_KEY], saved.state)
    assert.deepEqual(await loadNewtabNotesState(), saved.state)
  })

  test('concurrent notes compare under one transaction; conflicts and equal drafts never write', async () => {
    let writes = 0
    const store = installMockChromeStorage({ [NEWTAB_NOTES_STORAGE_KEY]: { content: 'base', updatedAt: 12 } }, { onSet: () => { writes++ } })
    const drafts = ['窗口一\n尾', '窗口二\n尾']
    const results = await Promise.all(drafts.map(draft => saveNewtabNotesState(draft, 'base')))
    assert.deepEqual(results.map(result => result.status).sort(), ['conflict', 'saved'])
    assert.equal(writes, 1)
    const winning = results.find(result => result.status === 'saved')!.state
    assert.deepEqual(results.find(result => result.status === 'conflict')!.state, winning)
    assert.deepEqual(store[NEWTAB_NOTES_STORAGE_KEY], winning)
    assert.deepEqual(await saveNewtabNotesState(winning.content, 'old'), { status: 'unchanged', state: winning })
    assert.equal(writes, 1)
    await saveNewtabNotesState('第三版', winning.content)
    assert.equal((await saveNewtabNotesState('保留草稿', winning.content)).status, 'conflict')
    assert.equal(writes, 2)
    assert.equal((await saveNewtabNotesState('保留草稿', '第三版')).status, 'saved')
    assert.equal(writes, 3)
  })

  test('an unresolved draft belongs to its document, survives widget removal, and rechecks the shown version', async () => {
    let sets = 0
    const options = { failSet: false, onSet: () => { sets++ } }
    const store = installMockChromeStorage({ [NEWTAB_NOTES_STORAGE_KEY]: 'base' }, options)
    const owner = {} as Document
    const session = getNewtabNotesSession(owner)
    const detach = session.attach()
    await session.refresh()
    session.edit('my draft')
    store[NEWTAB_NOTES_STORAGE_KEY] = 'winner'
    await session.save()
    const originalTarget = session.getSnapshot().conflict!
    assert.equal(originalTarget.content, 'winner')
    assert.equal(sets, 0)
    options.failSet = true
    await session.save(originalTarget)
    options.failSet = false
    detach()
    assert.equal(sets, 1)

    const other = getNewtabNotesSession({} as Document)
    const closeOther = other.attach()
    await other.refresh()
    assert.equal(other.getSnapshot().content, 'winner')
    assert.equal(other.getSnapshot().conflict, null)
    closeOther()
    assert.equal(getNewtabNotesSession(owner), session)
    const hideAgain = session.attach()
    await session.refresh()
    assert.equal(session.getSnapshot().content, 'my draft')
    assert.equal(session.getSnapshot().saveError, '覆盖保存失败，草稿已保留')
    hideAgain()

    store[NEWTAB_NOTES_STORAGE_KEY] = 'third version while hidden'
    const close = session.attach()
    await session.refresh()
    assert.equal(session.getSnapshot().content, 'my draft')
    assert.deepEqual(session.getSnapshot().conflict, { content: 'third version while hidden', again: true })
    await session.save(originalTarget)
    await session.loadLatest(session.getSnapshot().conflict!)
    assert.equal(session.getSnapshot().content, 'third version while hidden')
    assert.equal(session.getSnapshot().conflict, null)
    assert.equal(sets, 1, 'no further writes, including reusing the old approval or loading the current text')
    close()
    assert.equal(session.getSnapshot().hydrated, false)
    assert.equal(session.getSnapshot().content, '')
  })

  test('a rejected read, rejected write or unreadable stored note cannot be mistaken for an empty base', async () => {
    let sets = 0
    const original = { content: '原文', updatedAt: 1 }
    installMockChromeStorage({ [NEWTAB_NOTES_STORAGE_KEY]: original }, { failGet: true, onSet: () => { sets++ } })
    await assert.rejects(saveNewtabNotesState('草稿', '原文'), /storage read error/)
    assert.equal(sets, 0)
    const store = installMockChromeStorage({ [NEWTAB_NOTES_STORAGE_KEY]: original }, { failSet: true, onSet: () => { sets++ } })
    await assert.rejects(saveNewtabNotesState('草稿', '原文'), /storage write error/)
    assert.deepEqual(store[NEWTAB_NOTES_STORAGE_KEY], original)
    assert.equal(sets, 1)
    for (const raw of [null, { updatedAt: 1 }, { content: 0 }, { content: 'x'.repeat(MAX_NEWTAB_NOTES_LENGTH + 1) }]) {
      installMockChromeStorage({ [NEWTAB_NOTES_STORAGE_KEY]: raw }, { onSet: () => { sets++ } })
      await assert.rejects(saveNewtabNotesState('草稿', ''), /便签正文/)
    }
    assert.equal(sets, 1)
    installMockChromeStorage({ [NEWTAB_NOTES_STORAGE_KEY]: '旧格式正文' })
    assert.equal((await loadNewtabNotesState()).content, '旧格式正文')
    assert.equal((await saveNewtabNotesState('新格式正文', '旧格式正文')).status, 'saved')
  })

  test('loadNewtabNotesDetailed reports success and storage read failures', async () => {
    Reflect.deleteProperty(globalThis, 'chrome')
    assert.deepEqual(await loadNewtabNotesDetailed(), {
      ok: false,
      state: DEFAULT_NEWTAB_NOTES_STATE,
      error: '本地存储不可用。'
    })

    installMockChromeStorage({
      [NEWTAB_NOTES_STORAGE_KEY]: {
        content: 'stored note',
        updatedAt: 1700001234
      }
    })
    assert.deepEqual(await loadNewtabNotesDetailed(), {
      ok: true,
      state: {
        content: 'stored note',
        updatedAt: 1700001234
      }
    })

    installMockChromeStorage({}, { failGet: true })
    const failedResult = await loadNewtabNotesDetailed()
    assert.equal(failedResult.ok, false)
    assert.deepEqual(failedResult.state, DEFAULT_NEWTAB_NOTES_STATE)
    assert.equal(failedResult.error, 'storage read error')
  })
})

describe('newtab focus widget data', () => {
  test('normalizes focus state, clamps durations, deduplicates ids, and caps todo items', () => {
    assert.deepEqual(normalizeNewtabFocusState(undefined), DEFAULT_NEWTAB_FOCUS_STATE)

    const oversizedItems = Array.from({ length: MAX_NEWTAB_TODO_ITEMS + 10 }, (_unused, index) => ({
      id: `item-${index}`,
      text: `Task ${index}`,
      done: index % 2 === 0,
      createdAt: 1000 + index
    }))
    const normalized = normalizeNewtabFocusState({
      items: [
        { id: 'dup', text: '  First task  ', done: 1, createdAt: 500 },
        { id: 'dup', text: 'Duplicate id fallback', done: false, createdAt: 600 },
        { id: 'blank', text: '   ', done: false, createdAt: 700 },
        ...oversizedItems
      ],
      focusMinutes: 999,
      breakMinutes: 0
    })

    assert.equal(normalized.focusMinutes, 180)
    assert.equal(normalized.breakMinutes, 1)
    assert.equal(normalized.items.length, MAX_NEWTAB_TODO_ITEMS)
    assert.equal(normalized.items[0].text, 'First task')
    assert.equal(normalized.items[0].done, true)
    assert.notEqual(normalized.items[1].id, normalized.items[0].id)
  })

  test('adds, toggles, removes, and clears completed todo items immutably', () => {
    const unchanged = addNewtabTodoItem(DEFAULT_NEWTAB_FOCUS_STATE, '   ')
    assert.equal(unchanged, DEFAULT_NEWTAB_FOCUS_STATE)

    const withFirst = addNewtabTodoItem(DEFAULT_NEWTAB_FOCUS_STATE, '  Write tests  ', 1000)
    assert.equal(DEFAULT_NEWTAB_FOCUS_STATE.items.length, 0)
    assert.equal(withFirst.items.length, 1)
    assert.equal(withFirst.items[0].text, 'Write tests')
    assert.equal(withFirst.items[0].done, false)
    assert.equal(withFirst.items[0].createdAt, 1000)

    const withSecond = addNewtabTodoItem(withFirst, 'Ship feature', 2000)
    assert.equal(withSecond.items[0].text, 'Ship feature')
    assert.equal(withSecond.items[1].text, 'Write tests')

    const firstId = withSecond.items[1].id
    const toggled = toggleNewtabTodoItem(withSecond, firstId)
    assert.equal(toggled.items[1].done, true)
    assert.equal(withSecond.items[1].done, false)

    const cleared = clearCompletedNewtabTodos(toggled)
    assert.equal(cleared.items.length, 1)
    assert.equal(cleared.items[0].text, 'Ship feature')
    assert.equal(clearCompletedNewtabTodos(cleared), cleared)

    const removed = removeNewtabTodoItem(cleared, cleared.items[0].id)
    assert.equal(removed.items.length, 0)
    assert.equal(removeNewtabTodoItem(removed, 'nonexistent'), removed)

    let cappedState = DEFAULT_NEWTAB_FOCUS_STATE
    for (let count = 0; count < MAX_NEWTAB_TODO_ITEMS; count += 1) {
      cappedState = addNewtabTodoItem(cappedState, `Item ${count}`, 1000 + count)
    }
    assert.equal(cappedState.items.length, MAX_NEWTAB_TODO_ITEMS)
    assert.equal(addNewtabTodoItem(cappedState, 'One too many'), cappedState)
    assert.equal(cappedState.items.at(-1)?.text, 'Item 0')
  })

  test('two adds share the final slot; full lists do not write or evict completed items', async () => {
    const originals = Array.from({ length: MAX_NEWTAB_TODO_ITEMS - 1 }, (_, index) => ({
      id: `original-${index}`, text: `Task ${index}`, done: index === 0, createdAt: index
    }))
    let writes = 0
    const store = installMockChromeStorage({
      [NEWTAB_FOCUS_STORAGE_KEY]: { ...DEFAULT_NEWTAB_FOCUS_STATE, items: originals }
    }, { onSet: () => { writes += 1 } })
    const drafts = ['From page A', 'From page B']
    const results = await Promise.all(drafts.map(submitNewtabTodo))
    assert.deepEqual([...results].sort(), ['added', 'full'])
    const full = await loadNewtabFocusState()
    assert.equal(full.items[0].text, drafts[results.indexOf('added')])
    assert.deepEqual(full.items.slice(1), originals)
    assert.equal(await submitNewtabTodo('Retry while full'), 'full')
    assert.equal(writes, 1)
    assert.deepEqual(store[NEWTAB_FOCUS_STORAGE_KEY], full)
    await mutateNewtabFocusState(clearCompletedNewtabTodos)
    assert.equal(await submitNewtabTodo(drafts[results.indexOf('full')]), 'added')
    assert.equal(writes, 3)
    const final = await loadNewtabFocusState()
    assert.equal(final.items.length, MAX_NEWTAB_TODO_ITEMS)
    assert.deepEqual(final.items.slice(2), originals.slice(1))
  })

  test('an add never reports success for a missing, unreadable or unwritable store', async () => {
    Reflect.deleteProperty(globalThis, 'chrome')
    await assert.rejects(submitNewtabTodo('Draft'), /本地存储不可用/)
    let writes = 0
    installMockChromeStorage({}, { failGet: true, onSet: () => { writes += 1 } })
    await assert.rejects(submitNewtabTodo('Draft'), /storage read error/)
    assert.equal(writes, 0)
    const store = installMockChromeStorage({}, { failSet: true, onSet: () => { writes += 1 } })
    await assert.rejects(submitNewtabTodo('  '), /待办内容不能为空/)
    await assert.rejects(submitNewtabTodo('Draft'), /storage write error/)
    assert.equal(writes, 1)
    assert.deepEqual(store, {})
  })

  test('formats pomodoro countdown seconds safely', () => {
    assert.equal(formatPomodoroSeconds(1500), '25:00')
    assert.equal(formatPomodoroSeconds(249), '04:09')
    assert.equal(formatPomodoroSeconds(0), '00:00')
    assert.equal(formatPomodoroSeconds(-15), '00:00')
    assert.equal(formatPomodoroSeconds(Number.NaN), '00:00')
    assert.equal(formatPomodoroSeconds(3661), '61:01')
  })

  test('loads and saves focus state with or without chrome.storage', async () => {
    Reflect.deleteProperty(globalThis, 'chrome')
    assert.deepEqual(await loadNewtabFocusState(), DEFAULT_NEWTAB_FOCUS_STATE)

    const nextState = addNewtabTodoItem(DEFAULT_NEWTAB_FOCUS_STATE, 'Focus task', 5000)
    assert.deepEqual(await saveNewtabFocusState(nextState), nextState)

    const store = installMockChromeStorage()
    const persisted = await saveNewtabFocusState(nextState)
    assert.deepEqual(store[NEWTAB_FOCUS_STORAGE_KEY], persisted)
    assert.deepEqual(await loadNewtabFocusState(), persisted)
  })

  test('loadNewtabFocusDetailed reports success and storage read failures', async () => {
    Reflect.deleteProperty(globalThis, 'chrome')
    assert.deepEqual(await loadNewtabFocusDetailed(), {
      ok: true,
      state: DEFAULT_NEWTAB_FOCUS_STATE
    })

    const storedState = addNewtabTodoItem(DEFAULT_NEWTAB_FOCUS_STATE, 'Stored task', 6000)
    installMockChromeStorage({
      [NEWTAB_FOCUS_STORAGE_KEY]: storedState
    })
    assert.deepEqual(await loadNewtabFocusDetailed(), {
      ok: true,
      state: storedState
    })

    installMockChromeStorage({}, { failGet: true })
    const failedResult = await loadNewtabFocusDetailed()
    assert.equal(failedResult.ok, false)
    assert.deepEqual(failedResult.state, DEFAULT_NEWTAB_FOCUS_STATE)
    assert.equal(failedResult.error, 'storage read error')
  })

  test('mutateNewtabFocusState serializes concurrent todo and timer mutations without overwrites', async () => {
    const store = installMockChromeStorage({
      [NEWTAB_FOCUS_STORAGE_KEY]: DEFAULT_NEWTAB_FOCUS_STATE
    })

    const [afterFirstTodo, afterTimer, afterSecondTodo] = await Promise.all([
      mutateNewtabFocusState((current) => addNewtabTodoItem(current, 'Task A', 7000)),
      mutateNewtabFocusState((current) => ({
        ...current,
        timer: {
          phase: 'focus',
          running: true,
          endsAt: 900000,
          remainingSeconds: 1500
        }
      })),
      mutateNewtabFocusState((current) => addNewtabTodoItem(current, 'Task B', 7100))
    ])

    assert.equal(afterFirstTodo.items.length, 1)
    assert.equal(afterTimer.items.length, 1)
    assert.equal(afterTimer.timer?.running, true)
    assert.deepEqual(
      afterSecondTodo.items.map((item) => item.text),
      ['Task B', 'Task A']
    )
    assert.equal(afterSecondTodo.timer?.running, true)
    assert.deepEqual(store[NEWTAB_FOCUS_STORAGE_KEY], afterSecondTodo)
  })
})

describe('newtab rediscover widget data', () => {
  const dayMs = 24 * 60 * 60 * 1000
  const fixedNow = new Date(2026, 10, 24, 12, 0, 0).getTime()

  test('prioritizes bookmarks older than 30 days, excludes dismissed ids, and cycles deterministically by seed', () => {
    const bookmarks = [
      { id: 'old-1', title: 'Old 1', url: 'https://one.example.com', dateAdded: fixedNow - 35 * dayMs },
      { id: 'old-2', title: 'Old 2', url: 'https://two.example.com', dateAdded: fixedNow - 50 * dayMs },
      { id: 'old-3', title: 'Old 3', url: 'https://three.example.com', dateAdded: fixedNow - 70 * dayMs },
      { id: 'old-4', title: 'Old 4', url: 'https://four.example.com', dateAdded: fixedNow - 90 * dayMs },
      { id: 'old-5', title: 'Old 5', url: 'https://five.example.com', dateAdded: fixedNow - 110 * dayMs },
      { id: 'old-6', title: 'Old 6', url: 'https://six.example.com', dateAdded: fixedNow - 130 * dayMs },
      { id: 'recent-1', title: 'Recent 1', url: 'https://recent.example.com', dateAdded: fixedNow - 5 * dayMs },
      { id: 'internal', title: 'Settings', url: 'chrome://settings', dateAdded: fixedNow - 200 * dayMs }
    ]

    const firstBatch = pickRediscoverBookmarks(bookmarks, { now: fixedNow, count: 3, seed: 0 })
    const firstBatchRepeat = pickRediscoverBookmarks(bookmarks, { now: fixedNow, count: 3, seed: 0 })
    assert.equal(firstBatch.length, 3)
    assert.deepEqual(
      firstBatch.map((item) => item.id),
      firstBatchRepeat.map((item) => item.id)
    )
    assert.ok(firstBatch.every((item) => item.id.startsWith('old-')))

    const secondBatch = pickRediscoverBookmarks(bookmarks, { now: fixedNow, count: 3, seed: 1 })
    assert.equal(secondBatch.length, 3)
    const combined = new Set([...firstBatch, ...secondBatch].map((item) => item.id))
    assert.equal(combined.size, 6)

    const wrappedBatch = pickRediscoverBookmarks(bookmarks, { now: fixedNow, count: 3, seed: 2 })
    assert.deepEqual(
      wrappedBatch.map((item) => item.id),
      firstBatch.map((item) => item.id)
    )

    const excludedIds = new Set(firstBatch.map((item) => item.id))
    const filteredBatch = pickRediscoverBookmarks(bookmarks, {
      now: fixedNow,
      count: 3,
      excludeIds: excludedIds,
      seed: 0
    })
    assert.equal(filteredBatch.length, 3)
    assert.ok(filteredBatch.every((item) => !excludedIds.has(item.id)))
  })

  test('falls back gracefully for young collections and formats rediscover age labels', () => {
    const youngBookmarks = [
      { id: 'young-1', title: 'Young 1', url: 'https://y1.example.com', dateAdded: fixedNow - 2 * dayMs },
      { id: 'young-2', title: 'Young 2', url: 'https://y2.example.com', dateAdded: fixedNow - 18 * dayMs },
      { id: 'young-3', title: 'Young 3', url: 'https://y3.example.com', dateAdded: fixedNow - 12 * dayMs },
      { id: 'young-4', title: 'Young 4', url: 'https://y4.example.com', dateAdded: fixedNow - 6 * dayMs }
    ]

    const batchZero = pickRediscoverBookmarks(youngBookmarks, { now: fixedNow, count: 3, seed: 0 })
    assert.deepEqual(
      batchZero.map((item) => item.id),
      ['young-2', 'young-3', 'young-4']
    )
    const batchOne = pickRediscoverBookmarks(youngBookmarks, { now: fixedNow, count: 3, seed: 1 })
    assert.ok(batchOne.some((item) => item.id === 'young-1'))

    assert.equal(formatRediscoverAgeLabel(fixedNow, fixedNow), '今天收藏')
    assert.equal(formatRediscoverAgeLabel(fixedNow - dayMs, fixedNow), '昨天收藏')
    assert.equal(formatRediscoverAgeLabel(fixedNow - 128 * dayMs, fixedNow), '128 天前收藏')
    assert.equal(formatRediscoverAgeLabel(0, fixedNow), '')
  })
})
