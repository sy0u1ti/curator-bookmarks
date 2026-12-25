import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  BOOKMARK_REMINDERS_STORAGE_KEY,
  BOOKMARK_REMINDER_ALARM_NAME,
  MAX_BOOKMARK_REMINDERS,
  buildReminderNotificationId,
  clearCompletedBookmarkReminders,
  collectDueUnnotifiedReminders,
  completeBookmarkReminder,
  computeNextReminderAlarmAt,
  computeReminderPresetTimestamp,
  createDefaultBookmarkRemindersState,
  deleteBookmarkReminder,
  findOwnedPendingReminder,
  formatReminderRelativeLabel,
  getBookmarkReminderPresets,
  getReminderPresetLabel,
  isEarlyMorningReminderWindow,
  markRemindersNotified,
  normalizeBookmarkRemindersState,
  normalizeSafeReminderUrl,
  parseReminderNotificationId,
  snoozeBookmarkReminder,
  upsertBookmarkReminder
} from './bookmark-reminders.js'
import {
  handleBookmarkReminderNotificationAction,
  processDueBookmarkReminders,
  syncBookmarkReminderAlarm
} from '../service-worker/bookmark-reminders-service.js'

function createChromeStorageMock(initial: Record<string, unknown> = {}) {
  const store: Record<string, unknown> = { ...initial }
  const previousChrome = globalThis.chrome
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    writable: true,
    value: {
      runtime: {
        lastError: undefined,
        getURL: (assetPath: string) => `chrome-extension://test-ext/${assetPath}`
      },
      storage: {
        local: {
          get: (keys: string | string[] | null, callback?: (result: Record<string, unknown>) => void) => {
            const result: Record<string, unknown> = {}
            if (Array.isArray(keys)) {
              for (const key of keys) {
                if (key in store) {
                  result[key] = structuredClone(store[key])
                }
              }
            } else if (typeof keys === 'string') {
              if (keys in store) {
                result[keys] = structuredClone(store[keys])
              }
            } else {
              Object.assign(result, structuredClone(store))
            }
            if (callback) {
              callback(result)
              return
            }
            return Promise.resolve(result)
          },
          set: (items: Record<string, unknown>, callback?: () => void) => {
            for (const [key, value] of Object.entries(items)) {
              store[key] = structuredClone(value)
            }
            if (callback) {
              callback()
              return
            }
            return Promise.resolve()
          }
        }
      }
    }
  })
  return {
    store,
    restore: () => {
      Object.defineProperty(globalThis, 'chrome', {
        configurable: true,
        writable: true,
        value: previousChrome
      })
    }
  }
}

test('normalizeSafeReminderUrl rejects unsafe schemes, credentials, and control characters', () => {
  assert.equal(normalizeSafeReminderUrl('javascript:alert(1)'), '')
  assert.equal(normalizeSafeReminderUrl('data:text/html,hi'), '')
  assert.equal(normalizeSafeReminderUrl('https://alice:secret@example.com/private'), '')
  assert.equal(normalizeSafeReminderUrl('https://example.com/\nnewline'), '')
  assert.equal(normalizeSafeReminderUrl('https://docs.example.com/guide'), 'https://docs.example.com/guide')
})

test('computeReminderPresetTimestamp calculates accurate local preset targets', () => {
  const wedMorning = new Date(2026, 10, 25, 10, 0, 0, 0) // Wednesday 10:00
  assert.equal(
    computeReminderPresetTimestamp('in-1h', wedMorning),
    wedMorning.getTime() + 60 * 60 * 1000
  )

  const tonight = new Date(computeReminderPresetTimestamp('tonight', wedMorning))
  assert.equal(tonight.getDate(), 25)
  assert.equal(tonight.getHours(), 20)

  const lateEvening = new Date(2026, 10, 25, 19, 55, 0, 0)
  const nextTonight = new Date(computeReminderPresetTimestamp('tonight', lateEvening))
  assert.equal(nextTonight.getDate(), 26)
  assert.equal(nextTonight.getHours(), 20)

  const tomorrow = new Date(computeReminderPresetTimestamp('tomorrow-morning', wedMorning))
  assert.equal(tomorrow.getDate(), 26)
  assert.equal(tomorrow.getHours(), 9)

  const weekend = new Date(computeReminderPresetTimestamp('weekend', wedMorning))
  assert.equal(weekend.getDay(), 6)
  assert.equal(weekend.getHours(), 10)

  const nextWeek = new Date(computeReminderPresetTimestamp('next-week', wedMorning))
  assert.equal(nextWeek.getDay(), 1)
  assert.equal(nextWeek.getHours(), 9)
  assert.ok(nextWeek.getTime() > wedMorning.getTime())
})

test('tomorrow-morning preset aligns with early-morning sleep window (00:00-04:59 vs 05:00-23:59)', () => {
  const earlyCases = [
    new Date(2026, 10, 26, 0, 0, 0, 0),
    new Date(2026, 10, 26, 1, 30, 0, 0),
    new Date(2026, 10, 26, 4, 59, 0, 0)
  ]
  for (const nowDate of earlyCases) {
    assert.equal(isEarlyMorningReminderWindow(nowDate), true)
    const targetMs = computeReminderPresetTimestamp('tomorrow-morning', nowDate)
    const target = new Date(targetMs)
    assert.equal(target.getFullYear(), 2026)
    assert.equal(target.getMonth(), 10)
    assert.equal(target.getDate(), 26)
    assert.equal(target.getHours(), 9)
    assert.equal(target.getMinutes(), 0)
    assert.equal(getReminderPresetLabel('tomorrow-morning', nowDate), '今早 09:00')
    assert.equal(
      getBookmarkReminderPresets(nowDate).find((preset) => preset.key === 'tomorrow-morning')?.label,
      '今早 09:00'
    )
    assert.equal(formatReminderRelativeLabel(targetMs, nowDate), '今天 09:00')
  }

  const daytimeCases = [
    new Date(2026, 10, 26, 5, 0, 0, 0),
    new Date(2026, 10, 26, 10, 30, 0, 0),
    new Date(2026, 10, 26, 23, 59, 0, 0)
  ]
  for (const nowDate of daytimeCases) {
    assert.equal(isEarlyMorningReminderWindow(nowDate), false)
    const targetMs = computeReminderPresetTimestamp('tomorrow-morning', nowDate)
    const target = new Date(targetMs)
    assert.equal(target.getFullYear(), 2026)
    assert.equal(target.getMonth(), 10)
    assert.equal(target.getDate(), 27)
    assert.equal(target.getHours(), 9)
    assert.equal(target.getMinutes(), 0)
    assert.equal(getReminderPresetLabel('tomorrow-morning', nowDate), '明早 09:00')
    assert.equal(
      getBookmarkReminderPresets(nowDate).find((preset) => preset.key === 'tomorrow-morning')?.label,
      '明早 09:00'
    )
    assert.equal(formatReminderRelativeLabel(targetMs, nowDate), '明天 09:00')
  }
})

test('normalizeBookmarkRemindersState sanitizes untrusted payloads and caps list size', () => {
  const validEpoch = Date.UTC(2026, 10, 26, 12, 0, 0)
  const normalized = normalizeBookmarkRemindersState({
    version: 99,
    updatedAt: validEpoch,
    items: [
      { id: 'bad-url', url: 'javascript:alert(1)', title: 'Bad', remindAt: validEpoch },
      { id: 'bad-time', url: 'https://example.com', title: 'BadTime', remindAt: 123 },
      {
        id: 'ok-1',
        url: 'https://docs.example.com/rfc',
        title: 'RFC\u200B  Review',
        note: 'Check\u0007 section 3',
        remindAt: validEpoch + 10_000,
        status: 'pending',
        notifiedAt: null,
        completedAt: null,
        createdAt: validEpoch,
        updatedAt: validEpoch
      },
      {
        id: 'ok-1',
        url: 'https://duplicate-id.example.com/',
        title: 'Duplicate ID',
        remindAt: validEpoch + 20_000
      }
    ]
  })
  assert.equal(normalized.items.length, 1)
  assert.equal(normalized.items[0].title, 'RFC Review')
  assert.equal(normalized.items[0].note, 'Check section 3')
})

test('upsertBookmarkReminder deduplicates active reminder for same URL and supports snooze/complete/delete', () => {
  const baseNow = Date.UTC(2026, 10, 24, 10, 0, 0)
  let state = createDefaultBookmarkRemindersState(baseNow)

  const first = upsertBookmarkReminder(
    state,
    {
      url: 'https://example.com/article/',
      title: 'Deep Dive Article',
      note: 'Read carefully',
      remindAt: baseNow + 3_600_000
    },
    baseNow
  )
  assert.equal(first.ok, true)
  if (!first.ok) return
  assert.equal(first.updatedExisting, false)
  state = first.state

  const updated = upsertBookmarkReminder(
    state,
    {
      url: 'https://EXAMPLE.com/article',
      title: 'Deep Dive Article v2',
      note: 'Updated note',
      remindAt: baseNow + 7_200_000
    },
    baseNow + 1000
  )
  assert.equal(updated.ok, true)
  if (!updated.ok) return
  assert.equal(updated.updatedExisting, true)
  assert.equal(updated.state.items.length, 1)
  assert.equal(updated.state.items[0].title, 'Deep Dive Article v2')
  state = updated.state

  const reminderId = state.items[0].id
  state = markRemindersNotified(state, [reminderId], baseNow + 7_200_000)
  assert.equal(state.items[0].notifiedAt, baseNow + 7_200_000)

  state = snoozeBookmarkReminder(state, reminderId, baseNow + 10_800_000, baseNow + 7_205_000)
  assert.equal(state.items[0].notifiedAt, null)
  assert.equal(state.items[0].remindAt, baseNow + 10_800_000)

  state = completeBookmarkReminder(state, reminderId, baseNow + 11_000_000)
  assert.equal(state.items[0].status, 'done')
  assert.equal(state.items[0].completedAt, baseNow + 11_000_000)

  state = clearCompletedBookmarkReminders(state, baseNow + 12_000_000)
  assert.equal(state.items.length, 0)
})

test('upsertBookmarkReminder enforces MAX_BOOKMARK_REMINDERS cap and delete removes cleanly', () => {
  const baseNow = Date.UTC(2026, 10, 24, 10, 0, 0)
  let state = createDefaultBookmarkRemindersState(baseNow)
  for (let index = 0; index < MAX_BOOKMARK_REMINDERS; index += 1) {
    const added = upsertBookmarkReminder(
      state,
      { url: `https://example.com/item/${index}`, remindAt: baseNow + (index + 1) * 60_000 },
      baseNow + index
    )
    assert.equal(added.ok, true)
    if (added.ok) state = added.state
  }
  const overflow = upsertBookmarkReminder(
    state,
    { url: 'https://example.com/item/overflow', remindAt: baseNow + 999_000 },
    baseNow + 500
  )
  assert.equal(overflow.ok, false)

  const removed = deleteBookmarkReminder(state, state.items[0].id, baseNow + 600)
  assert.equal(removed.items.length, MAX_BOOKMARK_REMINDERS - 1)
})

test('findOwnedPendingReminder and upsertBookmarkReminder isolate same-URL bookmarks by bookmarkId', () => {
  const baseNow = Date.UTC(2026, 10, 24, 10, 0, 0)
  const sharedUrl = 'https://example.com/shared-spec'
  let state = createDefaultBookmarkRemindersState(baseNow)

  const bRes = upsertBookmarkReminder(
    state,
    {
      bookmarkId: 'bm-B',
      url: sharedUrl,
      title: 'Bookmark B',
      note: 'Keep B note',
      remindAt: baseNow + 3_600_000
    },
    baseNow
  )
  assert.equal(bRes.ok, true)
  if (!bRes.ok) return
  state = bRes.state

  // Another bookmark A and an unbound caller must not match B's owned reminder.
  assert.equal(findOwnedPendingReminder(state.items, { bookmarkId: 'bm-A', url: sharedUrl }), null)
  assert.equal(findOwnedPendingReminder(state.items, { url: sharedUrl }), null)

  // Saving A with empty note creates a separate reminder and preserves B's ID and note.
  const aRes = upsertBookmarkReminder(
    state,
    {
      bookmarkId: 'bm-A',
      url: sharedUrl,
      title: 'Bookmark A',
      note: '',
      remindAt: baseNow + 7_200_000
    },
    baseNow + 1_000
  )
  assert.equal(aRes.ok, true)
  if (!aRes.ok) return
  assert.equal(aRes.updatedExisting, false)
  assert.equal(aRes.state.items.length, 2)
  const keptB = aRes.state.items.find((item) => item.id === bRes.item.id)
  assert.equal(keptB?.bookmarkId, 'bm-B')
  assert.equal(keptB?.note, 'Keep B note')
  assert.equal(aRes.item.bookmarkId, 'bm-A')
  assert.notEqual(aRes.item.id, bRes.item.id)
})

test('collectDueUnnotifiedReminders and computeNextReminderAlarmAt schedule accurately', () => {
  const baseNow = Date.UTC(2026, 10, 24, 10, 0, 0)
  let state = createDefaultBookmarkRemindersState(baseNow)
  const r1 = upsertBookmarkReminder(
    state,
    { url: 'https://a.example.com/', title: 'Due', remindAt: baseNow - 30_000 },
    baseNow - 60_000
  )
  assert.equal(r1.ok, true)
  if (r1.ok) state = r1.state

  const r2 = upsertBookmarkReminder(
    state,
    { url: 'https://b.example.com/', title: 'Future', remindAt: baseNow + 600_000 },
    baseNow - 30_000
  )
  assert.equal(r2.ok, true)
  if (r2.ok) state = r2.state

  const due = collectDueUnnotifiedReminders(state, baseNow)
  assert.equal(due.length, 1)
  assert.equal(due[0].title, 'Due')
  assert.equal(computeNextReminderAlarmAt(state, baseNow), baseNow + 5_000)

  const notifiedState = markRemindersNotified(state, [due[0].id], baseNow)
  assert.equal(computeNextReminderAlarmAt(notifiedState, baseNow), baseNow + 600_000)
})

test('formatReminderRelativeLabel and notification ID roundtrip behave accurately', () => {
  const baseDate = new Date(2026, 10, 24, 14, 0, 0, 0)
  assert.equal(formatReminderRelativeLabel(baseDate.getTime() - 20_000, baseDate), '刚刚到期')
  assert.equal(formatReminderRelativeLabel(baseDate.getTime() - 15 * 60_000, baseDate), '已到期 15 分钟')
  assert.equal(formatReminderRelativeLabel(baseDate.getTime() + 25 * 60_000, baseDate), '25 分钟后')
  assert.equal(
    formatReminderRelativeLabel(new Date(2026, 10, 24, 20, 0, 0, 0).getTime(), baseDate),
    '今天 20:00'
  )
  assert.equal(
    formatReminderRelativeLabel(new Date(2026, 10, 25, 9, 0, 0, 0).getTime(), baseDate),
    '明天 09:00'
  )

  const notificationId = buildReminderNotificationId('rem_abc123')
  assert.equal(parseReminderNotificationId(notificationId), 'rem_abc123')
  assert.equal(parseReminderNotificationId('other-prefix:123'), null)
})

test('bookmark-reminders-service fires due notifications, caps spam, opens tabs, and handles snooze button', async () => {
  const baseNow = Date.UTC(2026, 10, 24, 15, 0, 0)
  let seeded = createDefaultBookmarkRemindersState(baseNow - 10_000)
  for (let index = 0; index < 4; index += 1) {
    const res = upsertBookmarkReminder(
      seeded,
      {
        url: `https://due-${index}.example.com/`,
        title: `Due Item ${index}`,
        note: `Note ${index}`,
        remindAt: baseNow - (4 - index) * 60_000
      },
      baseNow - 10_000 + index
    )
    if (res.ok) seeded = res.state
  }
  const futureRes = upsertBookmarkReminder(
    seeded,
    {
      url: 'https://future.example.com/',
      title: 'Future Item',
      remindAt: baseNow + 3_600_000
    },
    baseNow - 5_000
  )
  if (futureRes.ok) seeded = futureRes.state

  const mock = createChromeStorageMock({ [BOOKMARK_REMINDERS_STORAGE_KEY]: seeded })
  const createdNotifications: Array<{ id: string; title: string }> = []
  const clearedNotifications: string[] = []
  const createdAlarms: Array<{ name: string; when?: number }> = []
  const openedTabs: string[] = []

  try {
    const deps = {
      now: () => baseNow,
      createAlarm: (name: string, info: chrome.alarms.AlarmCreateInfo) => {
        createdAlarms.push({ name, when: info.when })
      },
      clearAlarm: () => true,
      createNotification: (id: string, options: chrome.notifications.NotificationCreateOptions) => {
        createdNotifications.push({ id, title: options.title })
      },
      clearNotification: (id: string) => {
        clearedNotifications.push(id)
      },
      openTab: (url: string) => {
        openedTabs.push(url)
      },
      getIconUrl: () => 'icon.png'
    }

    const processed = await processDueBookmarkReminders(deps)
    assert.equal(processed.notified.length, 4)
    // 3 individual + 1 summary notification
    assert.equal(createdNotifications.length, 4)
    assert.equal(createdNotifications[3].id, 'curator-bookmark-reminder:summary')
    assert.equal(createdAlarms[0]?.name, BOOKMARK_REMINDER_ALARM_NAME)
    assert.equal(createdAlarms[0]?.when, baseNow + 3_600_000)

    // Clicking notification body opens target URL
    const firstId = processed.notified[0].id
    const opened = await handleBookmarkReminderNotificationAction(
      buildReminderNotificationId(firstId),
      null,
      deps
    )
    assert.equal(opened, true)
    assert.deepEqual(openedTabs, [processed.notified[0].url])
    assert.ok(clearedNotifications.includes(buildReminderNotificationId(firstId)))

    // Clicking button 1 snoozes by 1 hour and resets notifiedAt
    const secondId = processed.notified[1].id
    await handleBookmarkReminderNotificationAction(buildReminderNotificationId(secondId), 1, deps)
    const afterSnooze = normalizeBookmarkRemindersState(mock.store[BOOKMARK_REMINDERS_STORAGE_KEY])
    const snoozedItem = afterSnooze.items.find((item) => item.id === secondId)
    assert.equal(snoozedItem?.remindAt, baseNow + 3_600_000)
    assert.equal(snoozedItem?.notifiedAt, null)

    // Syncing alarm with empty state clears alarm
    let alarmCleared = false
    const cleared = await syncBookmarkReminderAlarm(createDefaultBookmarkRemindersState(baseNow), {
      ...deps,
      clearAlarm: () => {
        alarmCleared = true
        return true
      }
    })
    assert.equal(cleared, null)
    assert.equal(alarmCleared, true)
  } finally {
    mock.restore()
  }
})
