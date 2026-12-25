import { getLocalStorage, setLocalStorage, withLocalStorageTransaction } from './storage.js'

export const BOOKMARK_REMINDERS_STORAGE_KEY = 'curatorBookmarkRemindersState'
export const BOOKMARK_REMINDER_ALARM_NAME = 'curator-bookmark-reminder-check'
const BOOKMARK_REMINDER_NOTIFICATION_PREFIX = 'curator-bookmark-reminder:'

export const MAX_BOOKMARK_REMINDERS = 100
export const MAX_REMINDER_TITLE_LENGTH = 160
export const MAX_REMINDER_NOTE_LENGTH = 200
const MAX_REMINDER_URL_LENGTH = 2048
export const MAX_REMINDER_ID_LENGTH = 80

const MAX_RAW_REMINDERS_SCAN = 200
const MIN_VALID_EPOCH_MS = Date.UTC(2020, 0, 1)
const MAX_VALID_EPOCH_MS = Date.UTC(2100, 0, 1)
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g
const UNSAFE_URL_CONTROL_OR_SPACE_PATTERN = /[\u0000-\u001F\u007F\s]/

type BookmarkReminderStatus = 'pending' | 'done'

export type ReminderPresetKey =
  | 'in-1h'
  | 'tonight'
  | 'tomorrow-morning'
  | 'weekend'
  | 'next-week'

export interface ReminderPresetOption {
  key: ReminderPresetKey
  label: string
}

export const BOOKMARK_REMINDER_PRESETS: readonly ReminderPresetOption[] = [
  { key: 'in-1h', label: '1 小时后' },
  { key: 'tonight', label: '今晚 20:00' },
  { key: 'tomorrow-morning', label: '明早 09:00' },
  { key: 'weekend', label: '本周末' },
  { key: 'next-week', label: '下周一' }
]

const EARLY_MORNING_WINDOW_END_HOUR = 5

export function isEarlyMorningReminderWindow(nowDate: Date = new Date()): boolean {
  const hour = nowDate.getHours()
  return hour >= 0 && hour < EARLY_MORNING_WINDOW_END_HOUR
}

export function getReminderPresetLabel(
  preset: ReminderPresetKey,
  nowDate: Date = new Date()
): string {
  if (preset === 'tomorrow-morning') {
    return isEarlyMorningReminderWindow(nowDate) ? '今早 09:00' : '明早 09:00'
  }
  return BOOKMARK_REMINDER_PRESETS.find((option) => option.key === preset)?.label || ''
}

export function getBookmarkReminderPresets(nowDate: Date = new Date()): ReminderPresetOption[] {
  return BOOKMARK_REMINDER_PRESETS.map((option) => ({
    key: option.key,
    label: getReminderPresetLabel(option.key, nowDate)
  }))
}

export interface BookmarkReminderItem {
  id: string
  url: string
  title: string
  bookmarkId?: string
  note: string
  remindAt: number
  status: BookmarkReminderStatus
  notifiedAt: number | null
  completedAt: number | null
  createdAt: number
  updatedAt: number
}

export interface BookmarkRemindersState {
  version: 1
  updatedAt: number
  items: BookmarkReminderItem[]
}

export interface UpsertBookmarkReminderInput {
  url: string
  title?: string
  bookmarkId?: string
  note?: string
  remindAt: number
}

export type ReminderMutationResult =
  | { ok: true; state: BookmarkRemindersState; item: BookmarkReminderItem; updatedExisting: boolean }
  | { ok: false; state: BookmarkRemindersState; error: string }

export function cleanReminderText(raw: unknown, maxLength: number): string {
  return String(raw ?? '')
    .replace(CONTROL_CHAR_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
}

export function normalizeSafeReminderUrl(raw: unknown): string {
  if (typeof raw !== 'string') {
    return ''
  }
  const trimmed = raw.trim()
  if (
    !trimmed ||
    trimmed.length > MAX_REMINDER_URL_LENGTH ||
    UNSAFE_URL_CONTROL_OR_SPACE_PATTERN.test(trimmed)
  ) {
    return ''
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return ''
    }
    if (parsed.username || parsed.password || !parsed.hostname) {
      return ''
    }
    const normalized = parsed.toString()
    return normalized.length <= MAX_REMINDER_URL_LENGTH ? normalized : ''
  } catch {
    return ''
  }
}

export function buildReminderUrlMatchKey(rawUrl: string): string {
  const safeUrl = normalizeSafeReminderUrl(rawUrl)
  if (!safeUrl) {
    return ''
  }
  try {
    const parsed = new URL(safeUrl)
    const normalizedHost = parsed.hostname.toLowerCase()
    const normalizedPort =
      (parsed.protocol === 'http:' && parsed.port === '80') ||
      (parsed.protocol === 'https:' && parsed.port === '443')
        ? ''
        : parsed.port
    const normalizedPath =
      parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') : parsed.pathname
    return `${parsed.protocol}//${normalizedHost}${normalizedPort ? `:${normalizedPort}` : ''}${normalizedPath}${parsed.search}${parsed.hash}`
  } catch {
    return safeUrl
  }
}

function normalizeValidTimestamp(raw: unknown, allowZero = false): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return null
  }
  const rounded = Math.round(raw)
  if (allowZero && rounded === 0) {
    return 0
  }
  if (rounded < MIN_VALID_EPOCH_MS || rounded > MAX_VALID_EPOCH_MS) {
    return null
  }
  return rounded
}

function deriveTitleFromUrl(safeUrl: string): string {
  try {
    const parsed = new URL(safeUrl)
    const host = parsed.hostname.replace(/^www\./i, '')
    const pathPart = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : ''
    return cleanReminderText(`${host}${pathPart}`, MAX_REMINDER_TITLE_LENGTH) || safeUrl.slice(0, MAX_REMINDER_TITLE_LENGTH)
  } catch {
    return safeUrl.slice(0, MAX_REMINDER_TITLE_LENGTH)
  }
}

function createReminderId(now: number): string {
  const randomSuffix = Math.random().toString(36).slice(2, 8)
  return `rem_${now.toString(36)}_${randomSuffix}`
}

export function createDefaultBookmarkRemindersState(updatedAt = 0): BookmarkRemindersState {
  const safeUpdatedAt = normalizeValidTimestamp(updatedAt, true) ?? 0
  return {
    version: 1,
    updatedAt: safeUpdatedAt,
    items: []
  }
}

function sortBookmarkReminders(
  items: readonly BookmarkReminderItem[]
): BookmarkReminderItem[] {
  return [...items].sort((leftItem, rightItem) => {
    if (leftItem.status !== rightItem.status) {
      return leftItem.status === 'pending' ? -1 : 1
    }
    if (leftItem.status === 'pending') {
      if (leftItem.remindAt !== rightItem.remindAt) {
        return leftItem.remindAt - rightItem.remindAt
      }
      return rightItem.updatedAt - leftItem.updatedAt
    }
    const leftDoneAt = leftItem.completedAt ?? leftItem.updatedAt
    const rightDoneAt = rightItem.completedAt ?? rightItem.updatedAt
    if (leftDoneAt !== rightDoneAt) {
      return rightDoneAt - leftDoneAt
    }
    return leftItem.id.localeCompare(rightItem.id)
  })
}

export function normalizeBookmarkRemindersState(raw: unknown): BookmarkRemindersState {
  if (!raw || typeof raw !== 'object') {
    return createDefaultBookmarkRemindersState(0)
  }
  const source = raw as Partial<BookmarkRemindersState>
  const updatedAt = normalizeValidTimestamp(source.updatedAt, true) ?? 0
  const items: BookmarkReminderItem[] = []
  const seenIds = new Set<string>()

  if (Array.isArray(source.items)) {
    for (const rawEntry of source.items.slice(0, MAX_RAW_REMINDERS_SCAN)) {
      if (!rawEntry || typeof rawEntry !== 'object') {
        continue
      }
      const record = rawEntry as Partial<BookmarkReminderItem>
      const safeUrl = normalizeSafeReminderUrl(record.url)
      const remindAt = normalizeValidTimestamp(record.remindAt)
      if (!safeUrl || remindAt === null) {
        continue
      }
      const rawId = cleanReminderText(record.id, MAX_REMINDER_ID_LENGTH)
      const itemId = rawId || `rem_norm_${items.length + 1}`
      if (seenIds.has(itemId)) {
        continue
      }
      seenIds.add(itemId)

      const status: BookmarkReminderStatus = record.status === 'done' ? 'done' : 'pending'
      const title =
        cleanReminderText(record.title, MAX_REMINDER_TITLE_LENGTH) || deriveTitleFromUrl(safeUrl)
      const note = cleanReminderText(record.note, MAX_REMINDER_NOTE_LENGTH)
      const bookmarkId = cleanReminderText(record.bookmarkId, MAX_REMINDER_ID_LENGTH)
      const createdAt = normalizeValidTimestamp(record.createdAt) ?? remindAt
      const itemUpdatedAt = normalizeValidTimestamp(record.updatedAt) ?? createdAt
      const notifiedAt = normalizeValidTimestamp(record.notifiedAt)
      const completedAt =
        status === 'done' ? (normalizeValidTimestamp(record.completedAt) ?? itemUpdatedAt) : null

      const normalizedItem: BookmarkReminderItem = {
        id: itemId,
        url: safeUrl,
        title,
        note,
        remindAt,
        status,
        notifiedAt,
        completedAt,
        createdAt,
        updatedAt: itemUpdatedAt
      }
      if (bookmarkId) {
        normalizedItem.bookmarkId = bookmarkId
      }
      items.push(normalizedItem)
      if (items.length >= MAX_BOOKMARK_REMINDERS) {
        break
      }
    }
  }

  return {
    version: 1,
    updatedAt,
    items: sortBookmarkReminders(items)
  }
}

export function computeReminderPresetTimestamp(
  preset: ReminderPresetKey,
  nowDate: Date = new Date()
): number {
  const nowMs = nowDate.getTime()
  if (preset === 'in-1h') {
    return nowMs + 60 * 60 * 1000
  }
  if (preset === 'tonight') {
    const tonight = new Date(
      nowDate.getFullYear(),
      nowDate.getMonth(),
      nowDate.getDate(),
      20,
      0,
      0,
      0
    )
    if (tonight.getTime() - nowMs < 15 * 60 * 1000) {
      tonight.setDate(tonight.getDate() + 1)
    }
    return tonight.getTime()
  }
  if (preset === 'tomorrow-morning') {
    const dayOffset = isEarlyMorningReminderWindow(nowDate) ? 0 : 1
    const morning = new Date(
      nowDate.getFullYear(),
      nowDate.getMonth(),
      nowDate.getDate() + dayOffset,
      9,
      0,
      0,
      0
    )
    return morning.getTime()
  }
  if (preset === 'weekend') {
    const dayOfWeek = nowDate.getDay()
    let daysUntilSaturday = (6 - dayOfWeek + 7) % 7
    const candidate = new Date(
      nowDate.getFullYear(),
      nowDate.getMonth(),
      nowDate.getDate() + daysUntilSaturday,
      10,
      0,
      0,
      0
    )
    if (candidate.getTime() - nowMs < 15 * 60 * 1000) {
      daysUntilSaturday = daysUntilSaturday === 0 ? 7 : daysUntilSaturday
      candidate.setDate(nowDate.getDate() + daysUntilSaturday)
    }
    return candidate.getTime()
  }
  // 'next-week': upcoming Monday 09:00 strictly after today
  const dayOfWeek = nowDate.getDay()
  const daysUntilNextMonday = dayOfWeek === 1 ? 7 : (8 - dayOfWeek) % 7 || 7
  const nextMonday = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate() + daysUntilNextMonday,
    9,
    0,
    0,
    0
  )
  return nextMonday.getTime()
}

function findOwnedPendingReminderIndex(
  items: readonly BookmarkReminderItem[],
  target: { bookmarkId?: string; url: string }
): number {
  const cleanedBookmarkId = cleanReminderText(target.bookmarkId, MAX_REMINDER_ID_LENGTH)
  const targetUrlKey = buildReminderUrlMatchKey(target.url)
  if (!cleanedBookmarkId && !targetUrlKey) {
    return -1
  }
  if (cleanedBookmarkId) {
    const exactIndex = items.findIndex(
      (item) => item.status === 'pending' && item.bookmarkId === cleanedBookmarkId
    )
    if (exactIndex >= 0) {
      return exactIndex
    }
    if (!targetUrlKey) {
      return -1
    }
    return items.findIndex(
      (item) =>
        item.status === 'pending' &&
        !item.bookmarkId &&
        buildReminderUrlMatchKey(item.url) === targetUrlKey
    )
  }
  return items.findIndex(
    (item) =>
      item.status === 'pending' &&
      !item.bookmarkId &&
      buildReminderUrlMatchKey(item.url) === targetUrlKey
  )
}

export function findOwnedPendingReminder(
  items: readonly BookmarkReminderItem[],
  target: { bookmarkId?: string; url: string }
): BookmarkReminderItem | null {
  const index = findOwnedPendingReminderIndex(items, target)
  return index >= 0 ? items[index] : null
}

/** Removes a reminder only while it is still the pending one the dialog opened, with the same owner. */
export function cancelExactOwnedPendingReminder(
  current: BookmarkRemindersState,
  options: { reminderId: string; bookmarkId?: string; openedBookmarkId?: string; url: string },
  now = Date.now()
): {
  nextState: BookmarkRemindersState
  changed: boolean
  removed: BookmarkReminderItem | null
} {
  const targetId = cleanReminderText(options.reminderId, MAX_REMINDER_ID_LENGTH)
  if (!targetId) {
    return { nextState: current, changed: false, removed: null }
  }
  const matched = current.items.find((item) => item.id === targetId)
  if (!matched || matched.status !== 'pending') {
    return { nextState: current, changed: false, removed: null }
  }
  const matchedBookmarkId = cleanReminderText(matched.bookmarkId, MAX_REMINDER_ID_LENGTH)
  if (options.openedBookmarkId !== undefined) {
    const expectedOpenedBookmarkId = cleanReminderText(
      options.openedBookmarkId,
      MAX_REMINDER_ID_LENGTH
    )
    if (matchedBookmarkId !== expectedOpenedBookmarkId) {
      return { nextState: current, changed: false, removed: null }
    }
  }
  const cleanedBookmarkId = cleanReminderText(options.bookmarkId, MAX_REMINDER_ID_LENGTH)
  const targetUrlKey = buildReminderUrlMatchKey(options.url)
  if (cleanedBookmarkId) {
    if (matchedBookmarkId) {
      if (matchedBookmarkId !== cleanedBookmarkId) {
        return { nextState: current, changed: false, removed: null }
      }
    } else if (!targetUrlKey || buildReminderUrlMatchKey(matched.url) !== targetUrlKey) {
      return { nextState: current, changed: false, removed: null }
    }
  } else if (
    matchedBookmarkId ||
    !targetUrlKey ||
    buildReminderUrlMatchKey(matched.url) !== targetUrlKey
  ) {
    return { nextState: current, changed: false, removed: null }
  }
  const nextState = deleteBookmarkReminder(current, matched.id, now)
  if (nextState === current) {
    return { nextState: current, changed: false, removed: null }
  }
  return { nextState, changed: true, removed: matched }
}

export function upsertBookmarkReminder(
  state: BookmarkRemindersState,
  input: UpsertBookmarkReminderInput,
  now = Date.now()
): ReminderMutationResult {
  const safeUrl = normalizeSafeReminderUrl(input.url)
  if (!safeUrl) {
    return {
      ok: false,
      state,
      error: '仅支持公开的 http/https 链接（不含账号密码）'
    }
  }
  const remindAt = normalizeValidTimestamp(input.remindAt)
  if (remindAt === null) {
    return {
      ok: false,
      state,
      error: '请选择有效的提醒时间'
    }
  }
  const cleanedTitle =
    cleanReminderText(input.title, MAX_REMINDER_TITLE_LENGTH) || deriveTitleFromUrl(safeUrl)
  const cleanedNote = cleanReminderText(input.note, MAX_REMINDER_NOTE_LENGTH)
  const cleanedBookmarkId = cleanReminderText(input.bookmarkId, MAX_REMINDER_ID_LENGTH)

  const existingIndex = findOwnedPendingReminderIndex(state.items, {
    bookmarkId: cleanedBookmarkId,
    url: safeUrl
  })

  if (existingIndex >= 0) {
    const existing = state.items[existingIndex]
    const updatedItem: BookmarkReminderItem = {
      ...existing,
      url: safeUrl,
      title: cleanedTitle,
      note: cleanedNote,
      remindAt,
      status: 'pending',
      notifiedAt: remindAt > now ? null : existing.notifiedAt,
      completedAt: null,
      updatedAt: now
    }
    if (cleanedBookmarkId) {
      updatedItem.bookmarkId = cleanedBookmarkId
    }
    const nextItems = state.items.map((item, idx) => (idx === existingIndex ? updatedItem : item))
    return {
      ok: true,
      state: {
        version: 1,
        updatedAt: now,
        items: sortBookmarkReminders(nextItems)
      },
      item: updatedItem,
      updatedExisting: true
    }
  }

  if (state.items.length >= MAX_BOOKMARK_REMINDERS) {
    return {
      ok: false,
      state,
      error: `最多保存 ${MAX_BOOKMARK_REMINDERS} 条提醒，请先清理已完成项`
    }
  }

  const newItem: BookmarkReminderItem = {
    id: createReminderId(now),
    url: safeUrl,
    title: cleanedTitle,
    note: cleanedNote,
    remindAt,
    status: 'pending',
    notifiedAt: null,
    completedAt: null,
    createdAt: now,
    updatedAt: now
  }
  if (cleanedBookmarkId) {
    newItem.bookmarkId = cleanedBookmarkId
  }

  return {
    ok: true,
    state: {
      version: 1,
      updatedAt: now,
      items: sortBookmarkReminders([...state.items, newItem])
    },
    item: newItem,
    updatedExisting: false
  }
}

export function snoozeBookmarkReminder(
  state: BookmarkRemindersState,
  reminderId: string,
  nextRemindAt: number,
  now = Date.now()
): BookmarkRemindersState {
  const validRemindAt = normalizeValidTimestamp(nextRemindAt)
  if (validRemindAt === null) {
    return state
  }
  let changed = false
  const nextItems = state.items.map((item) => {
    if (item.id !== reminderId) {
      return item
    }
    changed = true
    return {
      ...item,
      status: 'pending' as const,
      remindAt: validRemindAt,
      notifiedAt: null,
      completedAt: null,
      updatedAt: now
    }
  })
  if (!changed) {
    return state
  }
  return {
    version: 1,
    updatedAt: now,
    items: sortBookmarkReminders(nextItems)
  }
}

export function completeBookmarkReminder(
  state: BookmarkRemindersState,
  reminderId: string,
  now = Date.now()
): BookmarkRemindersState {
  let changed = false
  const nextItems = state.items.map((item) => {
    if (item.id !== reminderId || item.status === 'done') {
      return item
    }
    changed = true
    return {
      ...item,
      status: 'done' as const,
      completedAt: now,
      updatedAt: now
    }
  })
  if (!changed) {
    return state
  }
  return {
    version: 1,
    updatedAt: now,
    items: sortBookmarkReminders(nextItems)
  }
}

export function deleteBookmarkReminder(
  state: BookmarkRemindersState,
  reminderId: string,
  now = Date.now()
): BookmarkRemindersState {
  const nextItems = state.items.filter((item) => item.id !== reminderId)
  if (nextItems.length === state.items.length) {
    return state
  }
  return {
    version: 1,
    updatedAt: now,
    items: nextItems
  }
}

export function clearCompletedBookmarkReminders(
  state: BookmarkRemindersState,
  now = Date.now()
): BookmarkRemindersState {
  const nextItems = state.items.filter((item) => item.status !== 'done')
  if (nextItems.length === state.items.length) {
    return state
  }
  return {
    version: 1,
    updatedAt: now,
    items: nextItems
  }
}

export function collectDueUnnotifiedReminders(
  state: BookmarkRemindersState,
  now = Date.now()
): BookmarkReminderItem[] {
  return sortBookmarkReminders(
    state.items.filter(
      (item) => item.status === 'pending' && item.notifiedAt === null && item.remindAt <= now
    )
  )
}

export function markRemindersNotified(
  state: BookmarkRemindersState,
  reminderIds: readonly string[],
  now = Date.now()
): BookmarkRemindersState {
  const idSet = new Set(reminderIds)
  if (idSet.size === 0) {
    return state
  }
  let changed = false
  const nextItems = state.items.map((item) => {
    if (!idSet.has(item.id) || item.notifiedAt !== null) {
      return item
    }
    changed = true
    return {
      ...item,
      notifiedAt: now,
      updatedAt: now
    }
  })
  if (!changed) {
    return state
  }
  return {
    version: 1,
    updatedAt: now,
    items: sortBookmarkReminders(nextItems)
  }
}

export function computeNextReminderAlarmAt(
  state: BookmarkRemindersState,
  now = Date.now()
): number | null {
  let earliest: number | null = null
  for (const item of state.items) {
    if (item.status !== 'pending' || item.notifiedAt !== null) {
      continue
    }
    if (earliest === null || item.remindAt < earliest) {
      earliest = item.remindAt
    }
  }
  if (earliest === null) {
    return null
  }
  return Math.max(earliest, now + 5_000)
}

export function buildReminderNotificationId(reminderId: string): string {
  return `${BOOKMARK_REMINDER_NOTIFICATION_PREFIX}${reminderId}`
}

export function parseReminderNotificationId(notificationId: string): string | null {
  if (
    typeof notificationId !== 'string' ||
    !notificationId.startsWith(BOOKMARK_REMINDER_NOTIFICATION_PREFIX)
  ) {
    return null
  }
  const parsed = notificationId.slice(BOOKMARK_REMINDER_NOTIFICATION_PREFIX.length).trim()
  return parsed || null
}

export function formatReminderRelativeLabel(remindAt: number, nowDate: Date = new Date()): string {
  const nowMs = nowDate.getTime()
  const diffMs = remindAt - nowMs
  const targetDate = new Date(remindAt)
  const pad2 = (value: number) => String(value).padStart(2, '0')
  const timeText = `${pad2(targetDate.getHours())}:${pad2(targetDate.getMinutes())}`

  if (diffMs <= 0) {
    const overdueMinutes = Math.floor(Math.abs(diffMs) / 60_000)
    if (overdueMinutes < 1) {
      return '刚刚到期'
    }
    if (overdueMinutes < 60) {
      return `已到期 ${overdueMinutes} 分钟`
    }
    const overdueHours = Math.floor(overdueMinutes / 60)
    if (overdueHours < 24) {
      return `已到期 ${overdueHours} 小时`
    }
    const overdueDays = Math.floor(overdueHours / 24)
    return `已到期 ${overdueDays} 天`
  }

  const remainingMinutes = Math.ceil(diffMs / 60_000)
  if (remainingMinutes < 60) {
    return `${remainingMinutes} 分钟后`
  }

  const sameDay =
    targetDate.getFullYear() === nowDate.getFullYear() &&
    targetDate.getMonth() === nowDate.getMonth() &&
    targetDate.getDate() === nowDate.getDate()
  if (sameDay) {
    return `今天 ${timeText}`
  }

  const tomorrowDate = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate() + 1
  )
  const isTomorrow =
    targetDate.getFullYear() === tomorrowDate.getFullYear() &&
    targetDate.getMonth() === tomorrowDate.getMonth() &&
    targetDate.getDate() === tomorrowDate.getDate()
  if (isTomorrow) {
    return `明天 ${timeText}`
  }

  if (targetDate.getFullYear() === nowDate.getFullYear()) {
    return `${targetDate.getMonth() + 1} 月 ${targetDate.getDate()} 日 ${timeText}`
  }
  return `${targetDate.getFullYear()}/${pad2(targetDate.getMonth() + 1)}/${pad2(targetDate.getDate())} ${timeText}`
}

export async function loadBookmarkRemindersState(): Promise<BookmarkRemindersState> {
  const stored = await getLocalStorage([BOOKMARK_REMINDERS_STORAGE_KEY])
  return normalizeBookmarkRemindersState(stored[BOOKMARK_REMINDERS_STORAGE_KEY])
}

export async function mutateBookmarkRemindersState<TResult>(
  updater: (current: BookmarkRemindersState) => {
    nextState: BookmarkRemindersState
    result: TResult
    changed?: boolean
  }
): Promise<{ state: BookmarkRemindersState; result: TResult }> {
  return withLocalStorageTransaction(async (transaction) => {
    const current = await loadBookmarkRemindersState()
    const outcome = updater(current)
    const normalizedNext = normalizeBookmarkRemindersState(outcome.nextState)
    if (outcome.changed !== false) {
      await setLocalStorage({ [BOOKMARK_REMINDERS_STORAGE_KEY]: normalizedNext }, { transaction })
    }
    return {
      state: normalizedNext,
      result: outcome.result
    }
  })
}
