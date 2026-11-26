import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import {
  DEFAULT_NEWTAB_HABITS_STATE,
  MAX_HABIT_COMPLETED_DATES,
  MAX_NEWTAB_HABITS,
  NEWTAB_HABITS_STORAGE_KEY,
  addNewtabHabitItem,
  computeHabitStreakSummary,
  computeTodayHabitsProgress,
  formatHabitLocalDate,
  loadNewtabHabitsDetailed,
  normalizeNewtabHabitsState,
  removeNewtabHabitItem,
  saveNewtabHabitsState,
  shiftHabitLocalDate,
  toggleNewtabHabitDate
} from './newtab-habits.js'

const originalChromeDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')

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
}

afterEach(() => {
  restoreGlobals()
})

describe('newtab habits pure helpers', () => {
  test('normalizes items, filters invalid calendar dates, deduplicates, and caps limits', () => {
    const oversizedDates = Array.from({ length: MAX_HABIT_COMPLETED_DATES + 15 }, (_, index) =>
      shiftHabitLocalDate('2025-01-01', index)
    )
    const rawItems = [
      {
        id: 'h1',
        title: '  早起喝水\u200B  ',
        completedDates: ['2026-02-30', '2026-11-24', '2026-11-24', 'bad', ...oversizedDates],
        createdAt: 1000
      },
      { id: 'h2', title: '   ', completedDates: [] },
      ...Array.from({ length: MAX_NEWTAB_HABITS + 4 }, (_, index) => ({
        id: `extra-${index}`,
        title: `习惯 ${index}`,
        completedDates: ['2026-11-20']
      }))
    ]

    const normalized = normalizeNewtabHabitsState({ items: rawItems })
    assert.equal(normalized.items.length, MAX_NEWTAB_HABITS)
    assert.equal(normalized.items[0].title, '早起喝水')
    assert.equal(normalized.items[0].completedDates.length, MAX_HABIT_COMPLETED_DATES)
    assert.ok(!normalized.items[0].completedDates.includes('2026-02-30'))
    assert.ok(normalized.items[0].completedDates.includes('2026-11-24'))
  })

  test('computes current streak, active yesterday streak, broken streak, leap year, and 7-day cells', () => {
    const today = new Date(2026, 10, 24, 10, 0, 0)
    const summaryToday = computeHabitStreakSummary(
      { completedDates: ['2026-11-20', '2026-11-22', '2026-11-23', '2026-11-24'] },
      today
    )
    assert.equal(summaryToday.completedToday, true)
    assert.equal(summaryToday.currentStreak, 3)
    assert.equal(summaryToday.bestStreak, 3)
    assert.equal(summaryToday.last7Days.length, 7)
    assert.equal(summaryToday.last7Days[6].date, '2026-11-24')
    assert.equal(summaryToday.last7Days[6].isToday, true)
    assert.equal(summaryToday.last7Days[6].done, true)

    const summaryYesterday = computeHabitStreakSummary(
      { completedDates: ['2026-11-21', '2026-11-22', '2026-11-23'] },
      today
    )
    assert.equal(summaryYesterday.completedToday, false)
    assert.equal(summaryYesterday.currentStreak, 3)

    const summaryBroken = computeHabitStreakSummary(
      { completedDates: ['2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-21'] },
      today
    )
    assert.equal(summaryBroken.currentStreak, 0)
    assert.equal(summaryBroken.bestStreak, 4)

    const leapSummary = computeHabitStreakSummary(
      { completedDates: ['2024-02-28', '2024-02-29', '2024-03-01'] },
      new Date(2024, 2, 1, 9, 0, 0)
    )
    assert.equal(leapSummary.currentStreak, 3)
    assert.equal(leapSummary.bestStreak, 3)
  })

  test('supports add, duplicate guard, max cap, check-in toggle, remove, and daily progress', () => {
    const now = new Date(2026, 10, 24, 8, 30, 0)
    const todayIso = formatHabitLocalDate(now)

    const emptyAdd = addNewtabHabitItem(DEFAULT_NEWTAB_HABITS_STATE, '   ', now)
    assert.equal(emptyAdd.changed, false)
    assert.ok(emptyAdd.error)

    const addedFirst = addNewtabHabitItem(DEFAULT_NEWTAB_HABITS_STATE, '阅读 20 分钟', now)
    assert.equal(addedFirst.changed, true)
    assert.equal(addedFirst.state.items.length, 1)

    const duplicateAdd = addNewtabHabitItem(addedFirst.state, '阅读 20 分钟', now)
    assert.equal(duplicateAdd.changed, false)
    assert.match(duplicateAdd.error ?? '', /同名/)

    const addedSecond = addNewtabHabitItem(addedFirst.state, '运动 30 分钟', now)
    const toggledOn = toggleNewtabHabitDate(addedSecond.state, addedSecond.state.items[0].id, todayIso)
    assert.equal(toggledOn.changed, true)
    assert.deepEqual(computeTodayHabitsProgress(toggledOn.state.items, now), {
      completedCount: 1,
      totalCount: 2,
      percent: 50
    })

    const toggledOff = toggleNewtabHabitDate(toggledOn.state, addedSecond.state.items[0].id, todayIso)
    assert.deepEqual(computeTodayHabitsProgress(toggledOff.state.items, now), {
      completedCount: 0,
      totalCount: 2,
      percent: 0
    })

    const removed = removeNewtabHabitItem(toggledOff.state, addedSecond.state.items[0].id)
    assert.equal(removed.changed, true)
    assert.equal(removed.state.items.length, 1)

    let cappedState = removed.state
    for (let index = 0; index < MAX_NEWTAB_HABITS; index += 1) {
      cappedState = addNewtabHabitItem(cappedState, `Habit ${index}`, now).state
    }
    assert.equal(cappedState.items.length, MAX_NEWTAB_HABITS)
    const overflowAdd = addNewtabHabitItem(cappedState, '超出上限', now)
    assert.equal(overflowAdd.changed, false)
    assert.match(overflowAdd.error ?? '', /最多添加/)
  })

  test('loads and saves via chrome.storage.local and reports storage errors cleanly', async () => {
    const store: Record<string, unknown> = {}
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        storage: {
          local: {
            get: (key: string, callback?: (items: Record<string, unknown>) => void) => {
              const result = { [key]: store[key] }
              if (typeof callback === 'function') {
                callback(result)
                return
              }
              return Promise.resolve(result)
            },
            set: (items: Record<string, unknown>, callback?: () => void) => {
              Object.assign(store, items)
              if (typeof callback === 'function') {
                callback()
                return
              }
              return Promise.resolve()
            }
          }
        },
        runtime: {}
      }
    })

    const saved = await saveNewtabHabitsState({
      items: [{ id: 'h1', title: '每日复盘', completedDates: ['2026-11-24'], createdAt: 123 }]
    })
    assert.equal(saved.items.length, 1)
    assert.ok(store[NEWTAB_HABITS_STORAGE_KEY])

    const loaded = await loadNewtabHabitsDetailed()
    assert.equal(loaded.ok, true)
    assert.equal(loaded.state.items[0].title, '每日复盘')

    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        storage: {
          local: {
            set: () => undefined,
            get: (_key: string, callback?: (items: Record<string, unknown>) => void) => {
              if (typeof callback === 'function') {
                ;(globalThis.chrome.runtime as { lastError?: { message: string } }).lastError = {
                  message: 'habits storage error'
                }
                callback({})
                delete (globalThis.chrome.runtime as { lastError?: { message: string } }).lastError
                return
              }
              return Promise.reject(new Error('habits storage error'))
            }
          }
        },
        runtime: {}
      }
    })

    const failed = await loadNewtabHabitsDetailed()
    assert.equal(failed.ok, false)
    assert.match(failed.error ?? '', /habits storage error/)
  })

  test('normalizeNewtabHabitsState deduplicates case-insensitive titles and merges completed dates', () => {
    const normalized = normalizeNewtabHabitsState({
      items: [
        { id: 'h1', title: 'Read Books', completedDates: ['2026-11-22'], createdAt: 2000 },
        { id: 'h2', title: '  read   books ', completedDates: ['2026-11-23', '2026-11-22'], createdAt: 1000 }
      ]
    })
    assert.equal(normalized.items.length, 1)
    assert.equal(normalized.items[0].id, 'h1')
    assert.equal(normalized.items[0].createdAt, 1000)
    assert.deepEqual(normalized.items[0].completedDates, ['2026-11-22', '2026-11-23'])
  })
})
