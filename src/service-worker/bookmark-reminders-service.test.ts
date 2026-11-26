import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BOOKMARK_REMINDERS_STORAGE_KEY,
  buildReminderNotificationId,
  createDefaultBookmarkRemindersState,
  normalizeBookmarkRemindersState,
  upsertBookmarkReminder
} from '../shared/bookmark-reminders.js'
import { STORAGE_KEYS } from '../shared/constants.js'
import {
  handleBookmarkReminderNotificationAction,
  handleBookmarkRemindersStorageChange,
  processDueBookmarkReminders,
  removeBookmarkRemindersForBookmarks
} from './bookmark-reminders-service.js'

function createChromeMock(
  initialStore: Record<string, unknown>,
  options: {
    onStorageSet?: (items: Record<string, unknown>) => void
    createNotificationBehavior?: (
      notificationId: string,
      notificationOptions: chrome.notifications.NotificationCreateOptions
    ) => string | null
  } = {}
) {
  const store: Record<string, unknown> = structuredClone(initialStore)
  const originalChrome = (globalThis as { chrome?: unknown }).chrome
  let activeLastError: { message: string } | undefined

  ;(globalThis as { chrome?: unknown }).chrome = {
    runtime: {
      get lastError() {
        return activeLastError
      },
      getURL(path: string) {
        return `chrome-extension://curator-test/${path}`
      }
    },
    storage: {
      local: {
        get(keys: string | string[] | null, callback: (items: Record<string, unknown>) => void) {
          const keyList = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(store)
          const output: Record<string, unknown> = {}
          for (const key of keyList) {
            if (key in store) {
              output[key] = structuredClone(store[key])
            }
          }
          callback(output)
        },
        set(items: Record<string, unknown>, callback?: () => void) {
          Object.assign(store, structuredClone(items))
          options.onStorageSet?.(structuredClone(items))
          callback?.()
        }
      }
    },
    notifications: {
      create(
        notificationId: string,
        notificationOptions: chrome.notifications.NotificationCreateOptions,
        callback?: (createdId: string) => void
      ) {
        const errorMessage = options.createNotificationBehavior?.(notificationId, notificationOptions) ?? null
        if (errorMessage) {
          activeLastError = { message: errorMessage }
          callback?.('')
          activeLastError = undefined
          return
        }
        callback?.(notificationId)
      },
      clear(_notificationId: string, callback?: (wasCleared: boolean) => void) {
        callback?.(true)
      }
    },
    alarms: {
      async create() {},
      async clear() {
        return true
      }
    },
    tabs: {
      async create() {
        return {}
      }
    }
  }

  return {
    store,
    restore() {
      if (originalChrome === undefined) {
        delete (globalThis as { chrome?: unknown }).chrome
      } else {
        ;(globalThis as { chrome?: unknown }).chrome = originalChrome
      }
    }
  }
}

test('processDueBookmarkReminders only persists notifiedAt for notifications that succeed without runtime.lastError', async () => {
  const baseNow = Date.UTC(2026, 10, 24, 15, 0, 0)
  let seeded = createDefaultBookmarkRemindersState(baseNow - 10_000)
  const firstUpsert = upsertBookmarkReminder(
    seeded,
    {
      bookmarkId: 'bm-ok',
      url: 'https://ok.example.test/',
      title: 'Succeeds',
      remindAt: baseNow - 60_000
    },
    baseNow - 10_000
  )
  assert.equal(firstUpsert.ok, true)
  seeded = firstUpsert.state

  const secondUpsert = upsertBookmarkReminder(
    seeded,
    {
      bookmarkId: 'bm-fail',
      url: 'https://fail.example.test/',
      title: 'Fails',
      remindAt: baseNow - 30_000
    },
    baseNow - 9_000
  )
  assert.equal(secondUpsert.ok, true)
  seeded = secondUpsert.state

  const okId = firstUpsert.item.id
  const failId = secondUpsert.item.id
  const mock = createChromeMock(
    { [BOOKMARK_REMINDERS_STORAGE_KEY]: seeded },
    {
      createNotificationBehavior: (notificationId) =>
        notificationId === buildReminderNotificationId(failId) ? 'notification failed' : null
    }
  )

  try {
    const processed = await processDueBookmarkReminders({ now: () => baseNow })
    assert.deepEqual(
      processed.notified.map((item) => item.id),
      [okId]
    )
    const persisted = normalizeBookmarkRemindersState(mock.store[BOOKMARK_REMINDERS_STORAGE_KEY])
    const okItem = persisted.items.find((item) => item.id === okId)
    const failItem = persisted.items.find((item) => item.id === failId)
    assert.equal(okItem?.notifiedAt, baseNow)
    assert.equal(failItem?.notifiedAt, null)
  } finally {
    mock.restore()
  }
})

test('handleBookmarkReminderNotificationAction marks reminder done on body click and button 0, and routes summary to options when New Tab reminders is disabled', async () => {
  const baseNow = Date.UTC(2026, 10, 24, 15, 0, 0)
  let seeded = createDefaultBookmarkRemindersState(baseNow - 10_000)
  const bodyRes = upsertBookmarkReminder(
    seeded,
    {
      bookmarkId: 'bm-body',
      url: 'https://body.example.test/',
      title: 'Body Click',
      remindAt: baseNow - 60_000
    },
    baseNow - 10_000
  )
  assert.equal(bodyRes.ok, true)
  seeded = bodyRes.state

  const buttonRes = upsertBookmarkReminder(
    seeded,
    {
      bookmarkId: 'bm-btn0',
      url: 'https://button.example.test/',
      title: 'Button Zero Click',
      remindAt: baseNow - 30_000
    },
    baseNow - 9_000
  )
  assert.equal(buttonRes.ok, true)
  seeded = buttonRes.state

  const mock = createChromeMock({
    [BOOKMARK_REMINDERS_STORAGE_KEY]: seeded,
    [STORAGE_KEYS.newTabModuleSettings]: { reminders: false }
  })
  const openedTabs: string[] = []

  try {
    const deps = {
      now: () => baseNow,
      openTab: (url: string) => {
        openedTabs.push(url)
      }
    }

    await handleBookmarkReminderNotificationAction(
      buildReminderNotificationId(bodyRes.item.id),
      null,
      deps
    )
    await handleBookmarkReminderNotificationAction(
      buildReminderNotificationId(buttonRes.item.id),
      0,
      deps
    )

    const afterComplete = normalizeBookmarkRemindersState(mock.store[BOOKMARK_REMINDERS_STORAGE_KEY])
    assert.equal(afterComplete.items.find((item) => item.id === bodyRes.item.id)?.status, 'done')
    assert.equal(afterComplete.items.find((item) => item.id === buttonRes.item.id)?.status, 'done')
    assert.deepEqual(openedTabs, ['https://body.example.test/', 'https://button.example.test/'])

    await handleBookmarkReminderNotificationAction('curator-bookmark-reminder:summary', null, deps)
    assert.equal(openedTabs[2], 'chrome-extension://curator-test/src/options/options.html#bookmarks:q=has%3Areminder')

    mock.store[STORAGE_KEYS.newTabModuleSettings] = { reminders: true }
    await handleBookmarkReminderNotificationAction('curator-bookmark-reminder:summary', null, deps)
    assert.equal(openedTabs[3], 'chrome-extension://curator-test/src/newtab/newtab.html')
  } finally {
    mock.restore()
  }
})

test('removeBookmarkRemindersForBookmarks removes deleted bookmark reminders, syncs alarm, and suppresses self-write storage.onChanged loop', async () => {
  const baseNow = Date.UTC(2026, 10, 24, 15, 0, 0)
  let seeded = createDefaultBookmarkRemindersState(baseNow - 10_000)
  const removedTarget = upsertBookmarkReminder(
    seeded,
    {
      bookmarkId: 'bm-deleted',
      url: 'https://deleted.example.test/',
      title: 'Deleted Bookmark',
      remindAt: baseNow + 60_000
    },
    baseNow - 10_000
  )
  assert.equal(removedTarget.ok, true)
  seeded = removedTarget.state

  const keptTarget = upsertBookmarkReminder(
    seeded,
    {
      bookmarkId: 'bm-kept',
      url: 'https://kept.example.test/',
      title: 'Kept Bookmark',
      remindAt: baseNow + 3_600_000
    },
    baseNow - 9_000
  )
  assert.equal(keptTarget.ok, true)
  seeded = keptTarget.state

  let storageChangeAlarmSyncCount = 0
  const createdAlarms: Array<{ name: string; when?: number }> = []
  const clearedNotifications: string[] = []

  const mock = createChromeMock(
    { [BOOKMARK_REMINDERS_STORAGE_KEY]: seeded },
    {
      onStorageSet: (items) => {
        if (BOOKMARK_REMINDERS_STORAGE_KEY in items) {
          const triggered = handleBookmarkRemindersStorageChange(
            {
              [BOOKMARK_REMINDERS_STORAGE_KEY]: {
                newValue: items[BOOKMARK_REMINDERS_STORAGE_KEY]
              }
            },
            'local',
            {
              now: () => baseNow,
              createAlarm: () => {
                storageChangeAlarmSyncCount += 1
              },
              clearAlarm: () => {
                storageChangeAlarmSyncCount += 1
                return true
              }
            }
          )
          if (triggered) {
            storageChangeAlarmSyncCount += 1
          }
        }
      }
    }
  )

  try {
    const removedCount = await removeBookmarkRemindersForBookmarks(['bm-deleted'], {
      now: () => baseNow,
      createAlarm: (name, info) => {
        createdAlarms.push({ name, when: info.when })
      },
      clearNotification: (notificationId) => {
        clearedNotifications.push(notificationId)
      }
    })

    assert.equal(removedCount, 1)
    assert.equal(storageChangeAlarmSyncCount, 0)
    assert.deepEqual(clearedNotifications, [buildReminderNotificationId(removedTarget.item.id)])
    assert.equal(createdAlarms.length, 1)
    assert.equal(createdAlarms[0]?.when, baseNow + 3_600_000)

    const externalChangeTriggered = handleBookmarkRemindersStorageChange(
      {
        [BOOKMARK_REMINDERS_STORAGE_KEY]: {
          newValue: createDefaultBookmarkRemindersState(baseNow + 500)
        }
      },
      'local',
      {
        now: () => baseNow,
        createAlarm: () => {},
        clearAlarm: () => true
      }
    )
    assert.equal(externalChangeTriggered, true)
  } finally {
    mock.restore()
  }
})

test('handleBookmarkReminderNotificationAction logs [Curator] warning when summary tab open fails', async () => {
  const mock = createChromeMock({
    [STORAGE_KEYS.newTabModuleSettings]: { reminders: false }
  })
  const warns: unknown[][] = []
  const origWarn = console.warn
  console.warn = (...args: unknown[]) => warns.push(args)
  try {
    const handled = await handleBookmarkReminderNotificationAction('curator-bookmark-reminder:summary', null, {
      openTab: async () => {
        throw new Error('tab open denied')
      }
    })
    assert.equal(handled, true)
    assert.ok(warns.some((args) => String(args[0]).includes('[Curator] 打开到期提醒汇总页失败')))
  } finally {
    console.warn = origWarn
    mock.restore()
  }
})
