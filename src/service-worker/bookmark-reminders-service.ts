import {
  BOOKMARK_REMINDERS_STORAGE_KEY,
  BOOKMARK_REMINDER_ALARM_NAME,
  buildReminderNotificationId,
  collectDueUnnotifiedReminders,
  completeBookmarkReminder,
  computeNextReminderAlarmAt,
  loadBookmarkRemindersState,
  markRemindersNotified,
  mutateBookmarkRemindersState,
  normalizeBookmarkRemindersState,
  normalizeSafeReminderUrl,
  parseReminderNotificationId,
  snoozeBookmarkReminder,
  type BookmarkReminderItem,
  type BookmarkRemindersState
} from '../shared/bookmark-reminders.js'
import { STORAGE_KEYS } from '../shared/constants.js'
import { buildBookmarkManagerUrl } from '../shared/extension-surfaces.js'
import { getLocalStorage } from '../shared/storage.js'

const MAX_INDIVIDUAL_NOTIFICATIONS = 3
const SNOOZE_ONE_HOUR_MS = 60 * 60 * 1000
const SUMMARY_NOTIFICATION_ID = 'curator-bookmark-reminder:summary'
const SELF_WRITE_TTL_MS = 5_000
const MAX_TRACKED_SELF_WRITES = 16

interface TrackedSelfWriteEntry {
  fingerprint: string
  expiresAt: number
}

const recentSelfWriteEntries: TrackedSelfWriteEntry[] = []
let reminderProcessingQueue: Promise<unknown> = Promise.resolve()

export interface BookmarkReminderServiceDeps {
  createAlarm?: (name: string, alarmInfo: chrome.alarms.AlarmCreateInfo) => Promise<void> | void
  clearAlarm?: (name: string) => Promise<boolean> | boolean | void
  createNotification?: (
    notificationId: string,
    options: chrome.notifications.NotificationCreateOptions
  ) => Promise<boolean | void> | boolean | void
  clearNotification?: (notificationId: string) => Promise<void> | void
  openTab?: (url: string) => Promise<void> | void
  isNewTabRemindersEnabled?: () => Promise<boolean> | boolean
  getIconUrl?: () => string
  now?: () => number
}

function resolveDeps(deps?: BookmarkReminderServiceDeps) {
  return {
    createAlarm:
      deps?.createAlarm ??
      (async (name: string, alarmInfo: chrome.alarms.AlarmCreateInfo) => {
        if (!chrome.alarms?.create) {
          return
        }
        await chrome.alarms.create(name, alarmInfo)
      }),
    clearAlarm:
      deps?.clearAlarm ??
      (async (name: string) => {
        if (!chrome.alarms?.clear) {
          return false
        }
        return Boolean(await chrome.alarms.clear(name))
      }),
    createNotification:
      deps?.createNotification ??
      ((notificationId: string, options: chrome.notifications.NotificationCreateOptions) =>
        new Promise<boolean>((resolve) => {
          if (!chrome.notifications?.create) {
            resolve(false)
            return
          }
          try {
            chrome.notifications.create(notificationId, options, () => {
              resolve(!chrome.runtime?.lastError)
            })
          } catch {
            resolve(false)
          }
        })),
    clearNotification:
      deps?.clearNotification ??
      ((notificationId: string) =>
        new Promise<void>((resolve) => {
          if (!chrome.notifications?.clear) {
            resolve()
            return
          }
          chrome.notifications.clear(notificationId, () => resolve())
        })),
    openTab:
      deps?.openTab ??
      (async (url: string) => {
        if (!chrome.tabs?.create) {
          return
        }
        await chrome.tabs.create({ url, active: true })
      }),
    isNewTabRemindersEnabled:
      deps?.isNewTabRemindersEnabled ??
      (async () => {
        try {
          const stored = await getLocalStorage([STORAGE_KEYS.newTabModuleSettings])
          const rawSettings = stored[STORAGE_KEYS.newTabModuleSettings]
          return Boolean(
            rawSettings &&
              typeof rawSettings === 'object' &&
              (rawSettings as { reminders?: unknown }).reminders === true
          )
        } catch {
          return false
        }
      }),
    getIconUrl:
      deps?.getIconUrl ??
      (() => {
        try {
          return chrome.runtime?.getURL?.('src/assets/icon128.png') || 'src/assets/icon128.png'
        } catch {
          return 'src/assets/icon128.png'
        }
      }),
    now: deps?.now ?? (() => Date.now())
  }
}

function buildRemindersStateFingerprint(rawState: unknown): string {
  return JSON.stringify(normalizeBookmarkRemindersState(rawState))
}

function pruneExpiredSelfWrites(now = Date.now()): void {
  for (let index = recentSelfWriteEntries.length - 1; index >= 0; index -= 1) {
    if (recentSelfWriteEntries[index]!.expiresAt <= now) {
      recentSelfWriteEntries.splice(index, 1)
    }
  }
}

function recordSelfWriteEntry(state: BookmarkRemindersState): TrackedSelfWriteEntry {
  const now = Date.now()
  pruneExpiredSelfWrites(now)
  const entry: TrackedSelfWriteEntry = {
    fingerprint: buildRemindersStateFingerprint(state),
    expiresAt: now + SELF_WRITE_TTL_MS
  }
  recentSelfWriteEntries.push(entry)
  while (recentSelfWriteEntries.length > MAX_TRACKED_SELF_WRITES) {
    recentSelfWriteEntries.shift()
  }
  return entry
}

function removeSelfWriteEntry(entry: TrackedSelfWriteEntry | null): void {
  if (!entry) {
    return
  }
  const entryIndex = recentSelfWriteEntries.indexOf(entry)
  if (entryIndex >= 0) {
    recentSelfWriteEntries.splice(entryIndex, 1)
  }
}

function consumeTrackedSelfWrite(newValue: unknown): boolean {
  pruneExpiredSelfWrites()
  if (recentSelfWriteEntries.length === 0) {
    return false
  }
  const incomingFingerprint = buildRemindersStateFingerprint(newValue)
  const matchIndex = recentSelfWriteEntries.findIndex(
    (entry) => entry.fingerprint === incomingFingerprint
  )
  if (matchIndex < 0) {
    return false
  }
  recentSelfWriteEntries.splice(matchIndex, 1)
  return true
}

async function mutateRemindersStateLocally<TResult>(
  updater: (current: BookmarkRemindersState) => {
    nextState: BookmarkRemindersState
    result: TResult
    changed?: boolean
  }
): Promise<{ state: BookmarkRemindersState; result: TResult }> {
  let trackedEntry: TrackedSelfWriteEntry | null = null
  try {
    return await mutateBookmarkRemindersState((current) => {
      const outcome = updater(current)
      const normalizedNext = normalizeBookmarkRemindersState(outcome.nextState)
      if (outcome.changed !== false) {
        trackedEntry = recordSelfWriteEntry(normalizedNext)
      }
      return {
        nextState: normalizedNext,
        result: outcome.result,
        changed: outcome.changed
      }
    })
  } catch (error) {
    removeSelfWriteEntry(trackedEntry)
    throw error
  }
}

function enqueueReminderProcessing<TResult>(task: () => Promise<TResult>): Promise<TResult> {
  const queuedRun = reminderProcessingQueue.then(task, task)
  reminderProcessingQueue = queuedRun.then(
    () => undefined,
    () => undefined
  )
  return queuedRun
}

async function tryCreateNotification(
  createNotification: ReturnType<typeof resolveDeps>['createNotification'],
  notificationId: string,
  options: chrome.notifications.NotificationCreateOptions
): Promise<boolean> {
  try {
    const created = await createNotification(notificationId, options)
    return created !== false
  } catch {
    return false
  }
}

export async function syncBookmarkReminderAlarm(
  providedState?: BookmarkRemindersState,
  deps?: BookmarkReminderServiceDeps
): Promise<number | null> {
  const resolved = resolveDeps(deps)
  const state = providedState ?? (await loadBookmarkRemindersState())
  const nextWhen = computeNextReminderAlarmAt(state, resolved.now())
  if (nextWhen === null) {
    await resolved.clearAlarm(BOOKMARK_REMINDER_ALARM_NAME)
    return null
  }
  await resolved.createAlarm(BOOKMARK_REMINDER_ALARM_NAME, { when: nextWhen })
  return nextWhen
}

function buildReminderMessage(reminder: BookmarkReminderItem): string {
  if (reminder.note) {
    return reminder.note
  }
  try {
    const parsed = new URL(reminder.url)
    return parsed.hostname.replace(/^www\./i, '')
  } catch {
    return reminder.url
  }
}

export async function processDueBookmarkReminders(
  deps?: BookmarkReminderServiceDeps
): Promise<{ notified: BookmarkReminderItem[]; nextAlarmAt: number | null }> {
  return enqueueReminderProcessing(async () => {
    const resolved = resolveDeps(deps)
    const currentTime = resolved.now()
    const currentState = await loadBookmarkRemindersState()
    const dueItems = collectDueUnnotifiedReminders(currentState, currentTime)
    const notifiedItems: BookmarkReminderItem[] = []
    const notifiedIds: string[] = []

    if (dueItems.length > 0) {
      const iconUrl = resolved.getIconUrl()
      const itemsToShow = dueItems.slice(0, MAX_INDIVIDUAL_NOTIFICATIONS)
      for (const reminder of itemsToShow) {
        const delivered = await tryCreateNotification(
          resolved.createNotification,
          buildReminderNotificationId(reminder.id),
          {
            type: 'basic',
            iconUrl,
            title: `书签回看提醒：${reminder.title}`,
            message: buildReminderMessage(reminder),
            buttons: [{ title: '立即打开' }, { title: '推迟 1 小时' }]
          }
        )
        if (delivered) {
          notifiedIds.push(reminder.id)
          notifiedItems.push(reminder)
        }
      }
      const overflowItems = dueItems.slice(MAX_INDIVIDUAL_NOTIFICATIONS)
      if (overflowItems.length > 0) {
        const newTabRemindersEnabled = Boolean(await resolved.isNewTabRemindersEnabled())
        const summaryDelivered = await tryCreateNotification(
          resolved.createNotification,
          SUMMARY_NOTIFICATION_ID,
          {
            type: 'basic',
            iconUrl,
            title: `还有 ${overflowItems.length} 条书签提醒已到期`,
            message: newTabRemindersEnabled
              ? '打开新标签页的「定时回看」卡片查看全部待处理提醒。'
              : '点击打开书签管理查看全部待处理提醒。'
          }
        )
        if (summaryDelivered) {
          for (const overflowReminder of overflowItems) {
            notifiedIds.push(overflowReminder.id)
            notifiedItems.push(overflowReminder)
          }
        }
      }
    }

    let finalState = currentState
    if (notifiedIds.length > 0) {
      const outcome = await mutateRemindersStateLocally((current) => {
        const nextState = markRemindersNotified(current, notifiedIds, currentTime)
        return {
          nextState,
          changed: nextState !== current,
          result: nextState !== current
        }
      })
      finalState = outcome.state
    }

    const nextAlarmAt = await syncBookmarkReminderAlarm(finalState, deps)
    return { notified: notifiedItems, nextAlarmAt }
  })
}

export async function removeBookmarkRemindersForBookmarks(
  bookmarkIds: readonly string[],
  deps?: BookmarkReminderServiceDeps
): Promise<number> {
  const removedBookmarkIdSet = new Set<string>()
  for (const rawBookmarkId of bookmarkIds) {
    const normalizedBookmarkId = String(rawBookmarkId || '').trim()
    if (normalizedBookmarkId) {
      removedBookmarkIdSet.add(normalizedBookmarkId)
    }
  }
  if (removedBookmarkIdSet.size === 0) {
    return 0
  }

  const resolved = resolveDeps(deps)
  const currentTime = resolved.now()
  const outcome = await mutateRemindersStateLocally((current) => {
    const removedReminderIds: string[] = []
    const keptItems: BookmarkReminderItem[] = []
    for (const item of current.items) {
      if (item.bookmarkId && removedBookmarkIdSet.has(item.bookmarkId)) {
        removedReminderIds.push(item.id)
      } else {
        keptItems.push(item)
      }
    }
    if (removedReminderIds.length === 0) {
      return {
        nextState: current,
        changed: false,
        result: removedReminderIds
      }
    }
    return {
      nextState: {
        version: 1,
        updatedAt: currentTime,
        items: keptItems
      },
      changed: true,
      result: removedReminderIds
    }
  })

  if (outcome.result.length > 0) {
    await Promise.all(
      outcome.result.map((reminderId) =>
        Promise.resolve(resolved.clearNotification(buildReminderNotificationId(reminderId))).catch(
          () => {}
        )
      )
    )
    await syncBookmarkReminderAlarm(outcome.state, deps)
  }

  return outcome.result.length
}

export async function handleBookmarkReminderNotificationAction(
  notificationId: string,
  buttonIndex: number | null,
  deps?: BookmarkReminderServiceDeps
): Promise<boolean> {
  const reminderId = parseReminderNotificationId(notificationId)
  if (!reminderId) {
    return false
  }
  const resolved = resolveDeps(deps)
  await resolved.clearNotification(notificationId)

  if (notificationId === SUMMARY_NOTIFICATION_ID) {
    try {
      const newTabRemindersEnabled = Boolean(await resolved.isNewTabRemindersEnabled())
      const targetUrl = newTabRemindersEnabled
        ? chrome.runtime?.getURL?.('src/newtab/newtab.html')
        : typeof chrome.runtime?.getURL === 'function'
          ? buildBookmarkManagerUrl({ query: 'has:reminder' })
          : undefined
      if (targetUrl) {
        await resolved.openTab(targetUrl)
      }
    } catch (error) {
      console.warn('[Curator] 打开到期提醒汇总页失败', error)
    }
    return true
  }

  const currentTime = resolved.now()
  if (buttonIndex === 1) {
    const outcome = await mutateRemindersStateLocally((current) => {
      const nextState = snoozeBookmarkReminder(
        current,
        reminderId,
        currentTime + SNOOZE_ONE_HOUR_MS,
        currentTime
      )
      return {
        nextState,
        changed: nextState !== current,
        result: nextState !== current
      }
    })
    await syncBookmarkReminderAlarm(outcome.state, deps)
    return true
  }

  if (buttonIndex !== null && buttonIndex !== 0) {
    return true
  }

  const state = await loadBookmarkRemindersState()
  const target = state.items.find((item) => item.id === reminderId)
  if (!target) {
    return true
  }
  const safeUrl = normalizeSafeReminderUrl(target.url)
  if (safeUrl) {
    await resolved.openTab(safeUrl)
    const outcome = await mutateRemindersStateLocally((current) => {
      const nextState = completeBookmarkReminder(current, reminderId, currentTime)
      return {
        nextState,
        changed: nextState !== current,
        result: nextState !== current
      }
    })
    if (outcome.result) {
      await syncBookmarkReminderAlarm(outcome.state, deps)
    }
  }
  return true
}

export function handleBookmarkRemindersStorageChange(
  changes: Record<string, chrome.storage.StorageChange>,
  areaName: string,
  deps?: BookmarkReminderServiceDeps
): boolean {
  if (areaName !== 'local' || !(BOOKMARK_REMINDERS_STORAGE_KEY in changes)) {
    return false
  }
  if (consumeTrackedSelfWrite(changes[BOOKMARK_REMINDERS_STORAGE_KEY]?.newValue)) {
    return false
  }
  void syncBookmarkReminderAlarm(undefined, deps)
  return true
}

let listenersRegistered = false

export function initBookmarkRemindersService(): void {
  if (listenersRegistered) {
    return
  }
  listenersRegistered = true

  chrome.alarms?.onAlarm.addListener((alarm) => {
    if (alarm.name === BOOKMARK_REMINDER_ALARM_NAME) {
      void processDueBookmarkReminders()
    }
  })

  chrome.notifications?.onClicked.addListener((notificationId) => {
    if (parseReminderNotificationId(notificationId)) {
      void handleBookmarkReminderNotificationAction(notificationId, null)
    }
  })

  chrome.notifications?.onButtonClicked.addListener((notificationId, buttonIndex) => {
    if (parseReminderNotificationId(notificationId)) {
      void handleBookmarkReminderNotificationAction(notificationId, buttonIndex)
    }
  })

  chrome.storage?.onChanged.addListener((changes, areaName) => {
    handleBookmarkRemindersStorageChange(changes, areaName)
  })

  void processDueBookmarkReminders()
}
