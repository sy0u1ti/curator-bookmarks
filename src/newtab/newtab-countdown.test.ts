import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import {
  DEFAULT_NEWTAB_COUNTDOWN_STATE,
  MAX_COUNTDOWN_TITLE_LENGTH,
  MAX_NEWTAB_COUNTDOWN_ITEMS,
  NEWTAB_COUNTDOWN_STORAGE_KEY,
  addNewtabCountdownItem,
  computeCountdownEntry,
  computeTimeProgressSnapshot,
  getDaysInMonth,
  loadNewtabCountdownDetailed,
  loadNewtabCountdownState,
  normalizeCountdownDate,
  normalizeNewtabCountdownState,
  removeNewtabCountdownItem,
  saveNewtabCountdownState,
  sortCountdownEntries,
  togglePinNewtabCountdownItem,
  toggleProgressBarsNewtabCountdown,
  type NewtabCountdownItem
} from './newtab-countdown.js'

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
  options: { failGet?: boolean; failSet?: boolean } = {}
): { store: Record<string, unknown>; setCalls: number } {
  const store: Record<string, unknown> = { ...initialStore }
  const tracker = { store, setCalls: 0 }
  let activeError: { message: string } | undefined

  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: {
        get lastError() {
          return activeError
        }
      },
      storage: {
        local: {
          get: (
            keys: string | string[] | Record<string, unknown> | null,
            callback: (items: Record<string, unknown>) => void
          ) => {
            activeError = options.failGet ? { message: 'storage read error' } : undefined
            if (typeof keys === 'string') {
              callback(Object.hasOwn(store, keys) ? { [keys]: structuredClone(store[keys]) } : {})
              activeError = undefined
              return
            }
            callback(structuredClone(store))
            activeError = undefined
          },
          set: (payload: Record<string, unknown>, callback: () => void) => {
            tracker.setCalls += 1
            activeError = options.failSet ? { message: 'storage write error' } : undefined
            if (!options.failSet) {
              for (const [entryKey, entryValue] of Object.entries(payload)) {
                store[entryKey] = structuredClone(entryValue)
              }
            }
            callback()
            activeError = undefined
          }
        }
      }
    }
  })

  return tracker
}

function createItem(overrides: Partial<NewtabCountdownItem> & Pick<NewtabCountdownItem, 'id' | 'title' | 'targetDate'>): NewtabCountdownItem {
  return {
    repeatYearly: false,
    pinned: false,
    createdAt: 1000,
    ...overrides
  }
}

afterEach(() => {
  restoreChromeGlobal()
})

describe('newtab-countdown', () => {
  test('computes time progress accurately across leap years and normal years', () => {
    const leapFebMidday = new Date(2024, 1, 15, 12, 0, 0, 0)
    const leapFebSnapshot = computeTimeProgressSnapshot(leapFebMidday)
    assert.equal(leapFebSnapshot.dayPercent, 50)
    assert.equal(leapFebSnapshot.dayRemainingHours, 12)
    assert.equal(leapFebSnapshot.monthPercent, 50)
    assert.equal(leapFebSnapshot.monthRemainingDays, 14)
    assert.equal(leapFebSnapshot.yearRemainingDays, 320)
    assert.equal(leapFebSnapshot.yearLabel, '2024 年')
    assert.equal(leapFebSnapshot.monthLabel, '2 月')

    const leapMidYear = new Date(2024, 6, 2, 0, 0, 0, 0)
    const leapMidYearSnapshot = computeTimeProgressSnapshot(leapMidYear)
    assert.equal(leapMidYearSnapshot.dayPercent, 0)
    assert.equal(leapMidYearSnapshot.dayRemainingHours, 24)
    assert.equal(leapMidYearSnapshot.yearPercent, 50)
    assert.equal(leapMidYearSnapshot.yearRemainingDays, 182)

    const normalFebMid = new Date(2025, 1, 15, 0, 0, 0, 0)
    const normalFebSnapshot = computeTimeProgressSnapshot(normalFebMid)
    assert.equal(normalFebSnapshot.monthPercent, 50)
    assert.equal(normalFebSnapshot.monthRemainingDays, 13)
    assert.equal(normalFebSnapshot.yearRemainingDays, 319)

    const normalYearEnd = new Date(2026, 10, 23, 15, 0, 0, 0)
    const normalYearEndSnapshot = computeTimeProgressSnapshot(normalYearEnd)
    assert.equal(normalYearEndSnapshot.dayPercent, 63)
    assert.equal(normalYearEndSnapshot.dayRemainingHours, 9)
    assert.equal(normalYearEndSnapshot.monthRemainingDays, 7)
    assert.equal(normalYearEndSnapshot.yearRemainingDays, 38)

    const decThirtyFirstLate = new Date(2025, 11, 31, 23, 59, 59, 0)
    const yearEndSnapshot = computeTimeProgressSnapshot(decThirtyFirstLate)
    assert.equal(yearEndSnapshot.dayPercent, 100)
    assert.equal(yearEndSnapshot.monthPercent, 100)
    assert.equal(yearEndSnapshot.yearPercent, 100)
    assert.equal(yearEndSnapshot.monthRemainingDays, 0)
    assert.equal(yearEndSnapshot.yearRemainingDays, 0)
  })

  test('computes local calendar countdown diffs for today, upcoming, and past dates', () => {
    const localLateNight = new Date(2026, 5, 10, 23, 55, 0, 0)
    const localEarlyMorning = new Date(2026, 5, 10, 0, 5, 0, 0)

    const todayItem = createItem({ id: 'today', title: '发布日', targetDate: '2026-06-10' })
    const upcomingItem = createItem({ id: 'upcoming', title: '截止日', targetDate: '2026-06-22' })
    const pastItem = createItem({ id: 'past', title: '立项日', targetDate: '2026-06-05' })

    for (const sampleNow of [localEarlyMorning, localLateNight]) {
      const todayEntry = computeCountdownEntry(todayItem, sampleNow)
      assert.equal(todayEntry.status, 'today')
      assert.equal(todayEntry.diffDays, 0)
      assert.equal(todayEntry.effectiveDate, '2026-06-10')
      assert.equal(todayEntry.badgeText, '今天')

      const upcomingEntry = computeCountdownEntry(upcomingItem, sampleNow)
      assert.equal(upcomingEntry.status, 'upcoming')
      assert.equal(upcomingEntry.diffDays, 12)
      assert.equal(upcomingEntry.effectiveDate, '2026-06-22')
      assert.equal(upcomingEntry.badgeText, '还有 12 天')

      const pastEntry = computeCountdownEntry(pastItem, sampleNow)
      assert.equal(pastEntry.status, 'past')
      assert.equal(pastEntry.diffDays, -5)
      assert.equal(pastEntry.effectiveDate, '2026-06-05')
      assert.equal(pastEntry.badgeText, '已过 5 天')
    }
  })

  test('yearly countdowns never precede their full first target date', () => {
    const reference = new Date(2026, 10, 30, 23, 59)
    const cases = [
      ['2028-11-30', reference, '2028-11-30', 731],
      ['2028-02-29', reference, '2028-02-29', 456],
      ['2028-11-30', new Date(2028, 10, 29, 23, 59), '2028-11-30', 1],
      ['2028-11-30', new Date(2028, 10, 30, 23, 59), '2028-11-30', 0],
      ['2028-11-30', new Date(2028, 11, 1, 0, 1), '2029-11-30', 364],
      ['2028-02-29', new Date(2028, 1, 28, 23, 59), '2028-02-29', 1],
      ['2028-02-29', new Date(2028, 1, 29, 23, 59), '2028-02-29', 0],
      ['2028-02-29', new Date(2028, 2, 1, 0, 1), '2029-02-28', 364]
    ] as const
    for (const [targetDate, now, effectiveDate, days] of cases) {
      const item = createItem({ id: 'first', title: '未来周年', targetDate, repeatYearly: true })
      const entry = computeCountdownEntry(item, now)
      assert.deepEqual([entry.effectiveDate, entry.diffDays, entry.status, entry.badgeText], [
        effectiveDate, days, days === 0 ? 'today' : 'upcoming', days === 0 ? '今天' : '还有 ' + days + ' 天'
      ], targetDate + ' at ' + now.toString())
      assert.equal(item.targetDate, targetDate)
    }
  })

  test('rolls repeatYearly dates cleanly including Feb 29 to Feb 28 on non-leap years', () => {
    const anniversary = createItem({
      id: 'anniversary',
      title: '纪念日',
      targetDate: '2020-05-01',
      repeatYearly: true
    })

    const beforeInYear = computeCountdownEntry(anniversary, new Date(2026, 3, 21, 9, 0, 0))
    assert.equal(beforeInYear.effectiveDate, '2026-05-01')
    assert.equal(beforeInYear.diffDays, 10)
    assert.equal(beforeInYear.status, 'upcoming')
    assert.equal(beforeInYear.badgeText, '还有 10 天')

    const exactDay = computeCountdownEntry(anniversary, new Date(2026, 4, 1, 20, 0, 0))
    assert.equal(exactDay.effectiveDate, '2026-05-01')
    assert.equal(exactDay.diffDays, 0)
    assert.equal(exactDay.status, 'today')
    assert.equal(exactDay.badgeText, '今天')

    const afterInYear = computeCountdownEntry(anniversary, new Date(2026, 4, 2, 8, 0, 0))
    assert.equal(afterInYear.effectiveDate, '2027-05-01')
    assert.equal(afterInYear.diffDays, 364)
    assert.equal(afterInYear.status, 'upcoming')

    const leapBirthday = createItem({
      id: 'leap-birthday',
      title: '闰年生日',
      targetDate: '2024-02-29',
      repeatYearly: true
    })

    const afterLeapDay = computeCountdownEntry(leapBirthday, new Date(2024, 2, 1, 10, 0, 0))
    assert.equal(afterLeapDay.effectiveDate, '2025-02-28')
    assert.equal(afterLeapDay.diffDays, 364)
    assert.equal(afterLeapDay.status, 'upcoming')

    const nonLeapObservedDay = computeCountdownEntry(leapBirthday, new Date(2025, 1, 28, 10, 0, 0))
    assert.equal(nonLeapObservedDay.effectiveDate, '2025-02-28')
    assert.equal(nonLeapObservedDay.diffDays, 0)
    assert.equal(nonLeapObservedDay.status, 'today')

    const rollsIntoNextLeapYear = computeCountdownEntry(leapBirthday, new Date(2027, 2, 1, 10, 0, 0))
    assert.equal(rollsIntoNextLeapYear.effectiveDate, '2028-02-29')
    assert.equal(rollsIntoNextLeapYear.diffDays, 365)
    assert.equal(rollsIntoNextLeapYear.status, 'upcoming')
  })

  test('sorts entries by pinned, then today, then upcoming ascending, then past ascending by distance', () => {
    const referenceNow = new Date(2026, 5, 10, 12, 0, 0)
    const rawItems: NewtabCountdownItem[] = [
      createItem({ id: 'past-far', title: '很久之前', targetDate: '2026-05-01', createdAt: 1 }),
      createItem({ id: 'upcoming-far', title: '远期', targetDate: '2026-07-01', createdAt: 2 }),
      createItem({ id: 'past-near', title: '刚刚过去', targetDate: '2026-06-08', createdAt: 3 }),
      createItem({ id: 'today-normal', title: '今天普通', targetDate: '2026-06-10', createdAt: 4 }),
      createItem({ id: 'upcoming-near', title: '近期', targetDate: '2026-06-12', createdAt: 5 }),
      createItem({ id: 'pinned-past', title: '置顶已过', targetDate: '2026-06-09', pinned: true, createdAt: 6 }),
      createItem({ id: 'pinned-upcoming', title: '置顶待来', targetDate: '2026-06-15', pinned: true, createdAt: 7 }),
      createItem({ id: 'pinned-today', title: '置顶今天', targetDate: '2026-06-10', pinned: true, createdAt: 8 })
    ]

    const entries = rawItems.map((item) => computeCountdownEntry(item, referenceNow))
    const sorted = sortCountdownEntries(entries)

    assert.deepEqual(
      sorted.map((entry) => entry.item.id),
      [
        'pinned-today',
        'pinned-upcoming',
        'pinned-past',
        'today-normal',
        'upcoming-near',
        'upcoming-far',
        'past-near',
        'past-far'
      ]
    )
    assert.equal(entries[0].item.id, 'past-far')
  })

  test('normalizes malformed storage payloads safely and enforces item and title limits', () => {
    assert.deepEqual(normalizeNewtabCountdownState(null), DEFAULT_NEWTAB_COUNTDOWN_STATE)
    assert.deepEqual(normalizeNewtabCountdownState('broken'), DEFAULT_NEWTAB_COUNTDOWN_STATE)

    const longTitle = 'A'.repeat(MAX_COUNTDOWN_TITLE_LENGTH + 15)
    const overflowItems = Array.from({ length: MAX_NEWTAB_COUNTDOWN_ITEMS + 5 }, (_unused, index) => ({
      id: `extra-${index}`,
      title: `日程 ${index}`,
      targetDate: '2026-12-31',
      repeatYearly: false,
      pinned: false,
      createdAt: 100 + index
    }))

    const normalized = normalizeNewtabCountdownState({
      showProgressBars: false,
      items: [
        null,
        { id: 'empty-title', title: '   ', targetDate: '2026-08-01' },
        { id: 'bad-date-format', title: '无效格式', targetDate: '2026/08/01' },
        { id: 'invalid-leap-date', title: '无效闰日', targetDate: '2025-02-29' },
        { id: 'dup-id', title: `  ${longTitle}  `, targetDate: '2026-08-15', repeatYearly: true, pinned: true, createdAt: 50 },
        { id: 'dup-id', title: '重复 ID', targetDate: '2026-09-01', repeatYearly: 'yes', pinned: 1, createdAt: -5 },
        ...overflowItems
      ]
    })

    assert.equal(normalized.showProgressBars, false)
    assert.equal(normalized.items.length, MAX_NEWTAB_COUNTDOWN_ITEMS)
    assert.equal(normalized.items[0].id, 'dup-id')
    assert.equal(normalized.items[0].title.length, MAX_COUNTDOWN_TITLE_LENGTH)
    assert.equal(normalized.items[0].repeatYearly, true)
    assert.equal(normalized.items[0].pinned, true)
    assert.notEqual(normalized.items[1].id, 'dup-id')
    assert.equal(normalized.items[1].repeatYearly, false)
    assert.equal(normalized.items[1].pinned, false)
    assert.equal(normalized.items[1].createdAt, 0)
  })

  test('supports add, pin, remove, progress toggle, and max-limit enforcement', () => {
    let current = DEFAULT_NEWTAB_COUNTDOWN_STATE

    assert.equal(
      addNewtabCountdownItem(current, { title: '   ', targetDate: '2026-10-01' }, 1000),
      current
    )
    assert.equal(
      addNewtabCountdownItem(current, { title: '无效日期', targetDate: '2026-02-30' }, 1000),
      current
    )

    current = addNewtabCountdownItem(
      current,
      { id: 'launch', title: '  版本发布  ', targetDate: '2026-12-01', repeatYearly: false },
      2000
    )
    assert.equal(current.items.length, 1)
    assert.equal(current.items[0].title, '版本发布')
    assert.equal(current.items[0].pinned, false)

    current = togglePinNewtabCountdownItem(current, 'launch')
    assert.equal(current.items[0].pinned, true)
    assert.equal(togglePinNewtabCountdownItem(current, 'missing'), current)

    current = toggleProgressBarsNewtabCountdown(current)
    assert.equal(current.showProgressBars, false)
    assert.equal(toggleProgressBarsNewtabCountdown(current, false), current)
    current = toggleProgressBarsNewtabCountdown(current, true)
    assert.equal(current.showProgressBars, true)

    for (let index = 0; index < MAX_NEWTAB_COUNTDOWN_ITEMS + 4; index += 1) {
      current = addNewtabCountdownItem(
        current,
        { title: `目标 ${index}`, targetDate: '2026-12-20' },
        3000 + index
      )
    }
    assert.equal(current.items.length, MAX_NEWTAB_COUNTDOWN_ITEMS)

    const afterRemoval = removeNewtabCountdownItem(current, 'launch')
    assert.equal(afterRemoval.items.length, MAX_NEWTAB_COUNTDOWN_ITEMS - 1)
    assert.equal(removeNewtabCountdownItem(afterRemoval, 'launch'), afterRemoval)
  })

  test('rejects years below 1900 and computes exact day deltas across 1900..2100 without +1900 shift', () => {
    assert.equal(normalizeCountdownDate('0026-05-01'), null)
    assert.equal(normalizeCountdownDate('0099-12-31'), null)
    assert.equal(normalizeCountdownDate('1899-12-31'), null)
    assert.equal(normalizeCountdownDate('1900-02-29'), null)
    assert.equal(normalizeCountdownDate('2100-02-29'), null)

    assert.equal(normalizeCountdownDate('1900-01-01'), '1900-01-01')
    assert.equal(normalizeCountdownDate('2000-02-29'), '2000-02-29')
    assert.equal(normalizeCountdownDate('2100-02-28'), '2100-02-28')
    assert.equal(normalizeCountdownDate('9999-12-31'), '9999-12-31')

    assert.equal(getDaysInMonth(0, 2), 29)
    assert.equal(getDaysInMonth(1900, 2), 28)
    assert.equal(getDaysInMonth(2000, 2), 29)
    assert.equal(getDaysInMonth(2100, 2), 28)

    assert.equal(
      addNewtabCountdownItem(
        DEFAULT_NEWTAB_COUNTDOWN_STATE,
        { title: '过早年份', targetDate: '0026-05-01' },
        1000
      ),
      DEFAULT_NEWTAB_COUNTDOWN_STATE
    )

    const normalized = normalizeNewtabCountdownState({
      showProgressBars: true,
      items: [
        { id: 'too-early', title: '公元26年', targetDate: '0026-05-01', createdAt: 1 },
        { id: 'year-1899', title: '1899年末', targetDate: '1899-12-31', createdAt: 2 },
        { id: 'year-1900', title: '1900元旦', targetDate: '1900-01-01', createdAt: 3 }
      ]
    })
    assert.deepEqual(
      normalized.items.map((item) => item.id),
      ['year-1900']
    )

    const entry1900 = computeCountdownEntry(
      createItem({ id: 'y1900', title: '1900元旦', targetDate: '1900-01-01' }),
      new Date(2026, 5, 10, 12, 0, 0)
    )
    assert.equal(entry1900.status, 'past')
    assert.equal(entry1900.diffDays, -46181)
    assert.equal(entry1900.effectiveDate, '1900-01-01')

    const entry1900March = computeCountdownEntry(
      createItem({ id: 'y1900-mar', title: '1900三月', targetDate: '1900-03-01' }),
      new Date(1900, 0, 1, 12, 0, 0)
    )
    assert.equal(entry1900March.status, 'upcoming')
    assert.equal(entry1900March.diffDays, 59)

    const entry2000March = computeCountdownEntry(
      createItem({ id: 'y2000-mar', title: '2000三月', targetDate: '2000-03-01' }),
      new Date(2000, 0, 1, 12, 0, 0)
    )
    assert.equal(entry2000March.status, 'upcoming')
    assert.equal(entry2000March.diffDays, 60)

    const entry2100 = computeCountdownEntry(
      createItem({ id: 'y2100', title: '2100元旦', targetDate: '2100-01-01' }),
      new Date(2026, 5, 10, 12, 0, 0)
    )
    assert.equal(entry2100.status, 'upcoming')
    assert.equal(entry2100.diffDays, 26868)

    const entry2100March = computeCountdownEntry(
      createItem({ id: 'y2100-mar', title: '2100三月', targetDate: '2100-03-01' }),
      new Date(2100, 0, 1, 12, 0, 0)
    )
    assert.equal(entry2100March.status, 'upcoming')
    assert.equal(entry2100March.diffDays, 59)
  })

  test('loads and saves via chrome.storage without overwriting storage on read failure', async () => {
    Reflect.deleteProperty(globalThis, 'chrome')
    const fallbackDetailed = await loadNewtabCountdownDetailed()
    assert.equal(fallbackDetailed.ok, true)
    assert.deepEqual(fallbackDetailed.state, DEFAULT_NEWTAB_COUNTDOWN_STATE)

    const draftState = addNewtabCountdownItem(
      DEFAULT_NEWTAB_COUNTDOWN_STATE,
      { id: 'trip', title: '年度旅行', targetDate: '2026-10-01', repeatYearly: true, pinned: true },
      5000
    )
    await assert.rejects(saveNewtabCountdownState(draftState), /无法写入本地存储/)

    const readOnly = installMockChromeStorage()
    Reflect.deleteProperty(chrome.storage.local, 'set')
    assert.deepEqual(await loadNewtabCountdownDetailed(), { ok: true, state: DEFAULT_NEWTAB_COUNTDOWN_STATE })
    await assert.rejects(saveNewtabCountdownState(draftState), /无法写入本地存储/)
    assert.equal(readOnly.setCalls, 0)
    assert.deepEqual(readOnly.store, {})

    const successTracker = installMockChromeStorage()
    const saved = await saveNewtabCountdownState(draftState)
    assert.deepEqual(successTracker.store[NEWTAB_COUNTDOWN_STORAGE_KEY], saved)
    assert.deepEqual(await loadNewtabCountdownState(), saved)

    const loadedDetailed = await loadNewtabCountdownDetailed()
    assert.equal(loadedDetailed.ok, true)
    assert.deepEqual(loadedDetailed.state, saved)

    const failureTracker = installMockChromeStorage(
      { [NEWTAB_COUNTDOWN_STORAGE_KEY]: saved },
      { failGet: true }
    )
    const failedDetailed = await loadNewtabCountdownDetailed()
    assert.equal(failedDetailed.ok, false)
    assert.ok(failedDetailed.error)
    assert.equal(failureTracker.setCalls, 0)
    assert.deepEqual(failureTracker.store[NEWTAB_COUNTDOWN_STORAGE_KEY], saved)

    const denied = installMockChromeStorage({ [NEWTAB_COUNTDOWN_STORAGE_KEY]: saved }, { failSet: true })
    await assert.rejects(saveNewtabCountdownState(removeNewtabCountdownItem(saved, 'trip')), /storage write error/)
    assert.equal(denied.setCalls, 1)
    assert.deepEqual(denied.store[NEWTAB_COUNTDOWN_STORAGE_KEY], saved)
  })
})
