import { getLocalStorage, setLocalStorage } from '../shared/storage.js'

export const NEWTAB_HABITS_STORAGE_KEY = 'curatorBookmarkNewTabHabits'
export const MAX_NEWTAB_HABITS = 12
export const MAX_HABIT_TITLE_LENGTH = 36
export const MAX_HABIT_COMPLETED_DATES = 366

export interface NewtabHabitItem {
  id: string
  title: string
  completedDates: string[]
  createdAt: number
}

export interface NewtabHabitsState {
  items: NewtabHabitItem[]
}

export interface HabitDayCell {
  date: string
  weekdayLabel: string
  done: boolean
  isToday: boolean
}

export interface HabitStreakSummary {
  completedToday: boolean
  currentStreak: number
  bestStreak: number
  last7Days: HabitDayCell[]
}

export interface TodayHabitsProgress {
  completedCount: number
  totalCount: number
  percent: number
}

export interface LoadNewtabHabitsResult {
  ok: boolean
  state: NewtabHabitsState
  error?: string
}

export interface MutateHabitResult {
  state: NewtabHabitsState
  changed: boolean
  error?: string
}

export const DEFAULT_NEWTAB_HABITS_STATE: NewtabHabitsState = {
  items: []
}

const MS_PER_DAY = 24 * 60 * 60 * 1000
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const SHORT_WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'] as const
const MIN_HABIT_YEAR = 2000
const MAX_HABIT_YEAR = 2199

let habitIdCounter = 0

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasChromeLocalStorage(): boolean {
  return (
    typeof globalThis.chrome !== 'undefined' &&
    typeof globalThis.chrome?.storage?.local?.get === 'function' &&
    typeof globalThis.chrome?.storage?.local?.set === 'function'
  )
}

function getBrowserLocalStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage !== 'undefined' && globalThis.localStorage !== null) {
      return globalThis.localStorage
    }
  } catch {
    return null
  }
  return null
}

function readFallbackStorageValue(): unknown {
  const storage = getBrowserLocalStorage()
  if (!storage) {
    return undefined
  }
  try {
    const raw = storage.getItem(NEWTAB_HABITS_STORAGE_KEY)
    return raw ? JSON.parse(raw) : undefined
  } catch {
    return undefined
  }
}

function writeFallbackStorageValue(state: NewtabHabitsState): void {
  const storage = getBrowserLocalStorage()
  if (!storage) {
    return
  }
  storage.setItem(NEWTAB_HABITS_STORAGE_KEY, JSON.stringify(state))
}

function resolveSafeDate(now: Date): Date {
  return now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date()
}

function padTwoDigits(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatHabitLocalDate(now: Date = new Date()): string {
  const safeDate = resolveSafeDate(now)
  const year = safeDate.getFullYear()
  const month = padTwoDigits(safeDate.getMonth() + 1)
  const day = padTwoDigits(safeDate.getDate())
  return `${year}-${month}-${day}`
}

function parseIsoCalendarDate(
  rawDate: unknown
): { year: number; month: number; day: number; utcMs: number; iso: string } | null {
  if (typeof rawDate !== 'string') {
    return null
  }
  const trimmed = rawDate.trim()
  const match = ISO_DATE_PATTERN.exec(trimmed)
  if (!match) {
    return null
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < MIN_HABIT_YEAR ||
    year > MAX_HABIT_YEAR ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null
  }
  const utcDate = new Date(Date.UTC(year, month - 1, day))
  if (
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    return null
  }
  return {
    year,
    month,
    day,
    utcMs: utcDate.getTime(),
    iso: `${String(year).padStart(4, '0')}-${padTwoDigits(month)}-${padTwoDigits(day)}`
  }
}

export function normalizeHabitIsoDate(rawDate: unknown): string {
  return parseIsoCalendarDate(rawDate)?.iso ?? ''
}

export function shiftHabitLocalDate(isoDate: string, deltaDays: number): string {
  const parsed = parseIsoCalendarDate(isoDate)
  if (!parsed || !Number.isFinite(deltaDays)) {
    return ''
  }
  const shifted = new Date(parsed.utcMs + Math.trunc(deltaDays) * MS_PER_DAY)
  const year = shifted.getUTCFullYear()
  if (year < MIN_HABIT_YEAR || year > MAX_HABIT_YEAR) {
    return ''
  }
  return `${String(year).padStart(4, '0')}-${padTwoDigits(shifted.getUTCMonth() + 1)}-${padTwoDigits(shifted.getUTCDate())}`
}

export function normalizeHabitTitle(rawTitle: unknown): string {
  if (typeof rawTitle !== 'string') {
    return ''
  }
  return rawTitle
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_HABIT_TITLE_LENGTH)
}

function normalizeCompletedDates(rawDates: unknown): string[] {
  if (!Array.isArray(rawDates)) {
    return []
  }
  const uniqueDates = new Set<string>()
  for (const entry of rawDates) {
    const normalized = normalizeHabitIsoDate(entry)
    if (normalized) {
      uniqueDates.add(normalized)
    }
  }
  const sorted = Array.from(uniqueDates).sort()
  if (sorted.length > MAX_HABIT_COMPLETED_DATES) {
    return sorted.slice(sorted.length - MAX_HABIT_COMPLETED_DATES)
  }
  return sorted
}

function createHabitId(nowMs: number): string {
  habitIdCounter = (habitIdCounter + 1) % 1_000_000
  return `habit-${nowMs.toString(36)}-${habitIdCounter.toString(36)}`
}

export function normalizeNewtabHabitsState(raw: unknown): NewtabHabitsState {
  if (!isPlainRecord(raw) || !Array.isArray(raw.items)) {
    return { items: [] }
  }

  const seenIds = new Set<string>()
  const seenTitleIndexByKey = new Map<string, number>()
  const items: NewtabHabitItem[] = []

  for (let index = 0; index < raw.items.length; index += 1) {
    const candidate = raw.items[index]
    if (!isPlainRecord(candidate)) {
      continue
    }
    const title = normalizeHabitTitle(candidate.title)
    if (!title) {
      continue
    }
    const createdAt =
      typeof candidate.createdAt === 'number' &&
      Number.isFinite(candidate.createdAt) &&
      candidate.createdAt >= 0
        ? Math.floor(candidate.createdAt)
        : 0
    const completedDates = normalizeCompletedDates(candidate.completedDates)
    const titleKey = title.toLocaleLowerCase()
    const existingIndex = seenTitleIndexByKey.get(titleKey)
    if (existingIndex !== undefined) {
      const existing = items[existingIndex]
      existing.completedDates = normalizeCompletedDates([
        ...existing.completedDates,
        ...completedDates
      ])
      if (createdAt > 0 && (existing.createdAt === 0 || createdAt < existing.createdAt)) {
        existing.createdAt = createdAt
      }
      continue
    }
    if (items.length >= MAX_NEWTAB_HABITS) {
      continue
    }
    const rawId = typeof candidate.id === 'string' ? candidate.id.trim().slice(0, 80) : ''
    const fallbackId = `habit-restored-${index}`
    const id =
      rawId && !seenIds.has(rawId)
        ? rawId
        : seenIds.has(fallbackId)
          ? createHabitId(Date.now())
          : fallbackId
    if (seenIds.has(id)) {
      continue
    }
    seenIds.add(id)
    seenTitleIndexByKey.set(titleKey, items.length)
    items.push({
      id,
      title,
      completedDates,
      createdAt
    })
  }

  return { items }
}

export function addNewtabHabitItem(
  state: NewtabHabitsState,
  rawTitle: string,
  now: Date = new Date()
): MutateHabitResult {
  const title = normalizeHabitTitle(rawTitle)
  if (!title) {
    return { state, changed: false, error: '请输入习惯名称' }
  }
  if (state.items.length >= MAX_NEWTAB_HABITS) {
    return { state, changed: false, error: `最多添加 ${MAX_NEWTAB_HABITS} 个每日习惯` }
  }
  const loweredTitle = title.toLocaleLowerCase()
  const duplicate = state.items.some((item) => item.title.toLocaleLowerCase() === loweredTitle)
  if (duplicate) {
    return { state, changed: false, error: '已存在同名习惯' }
  }

  const safeDate = resolveSafeDate(now)
  const createdAt = safeDate.getTime()
  const nextItem: NewtabHabitItem = {
    id: createHabitId(createdAt),
    title,
    completedDates: [],
    createdAt
  }
  return {
    state: {
      items: [...state.items, nextItem]
    },
    changed: true
  }
}

export function toggleNewtabHabitDate(
  state: NewtabHabitsState,
  habitId: string,
  rawDateIso: string
): MutateHabitResult {
  const targetDate = normalizeHabitIsoDate(rawDateIso)
  if (!habitId || !targetDate) {
    return { state, changed: false }
  }
  let updated = false
  const nextItems = state.items.map((item) => {
    if (item.id !== habitId) {
      return item
    }
    updated = true
    const hasDate = item.completedDates.includes(targetDate)
    const nextDates = hasDate
      ? item.completedDates.filter((entry) => entry !== targetDate)
      : normalizeCompletedDates([...item.completedDates, targetDate])
    return {
      ...item,
      completedDates: nextDates
    }
  })

  if (!updated) {
    return { state, changed: false }
  }
  return {
    state: { items: nextItems },
    changed: true
  }
}

export function removeNewtabHabitItem(
  state: NewtabHabitsState,
  habitId: string
): MutateHabitResult {
  if (!habitId) {
    return { state, changed: false }
  }
  const nextItems = state.items.filter((item) => item.id !== habitId)
  if (nextItems.length === state.items.length) {
    return { state, changed: false }
  }
  return {
    state: { items: nextItems },
    changed: true
  }
}

export function computeHabitStreakSummary(
  item: Pick<NewtabHabitItem, 'completedDates'>,
  now: Date = new Date()
): HabitStreakSummary {
  const safeDate = resolveSafeDate(now)
  const todayIso = formatHabitLocalDate(safeDate)
  const normalizedDates = normalizeCompletedDates(item.completedDates)
  const dateSet = new Set(normalizedDates)
  const completedToday = dateSet.has(todayIso)

  let currentStreak = 0
  const streakAnchor = completedToday ? todayIso : shiftHabitLocalDate(todayIso, -1)
  if (streakAnchor && dateSet.has(streakAnchor)) {
    let cursorDate = streakAnchor
    while (cursorDate && dateSet.has(cursorDate)) {
      currentStreak += 1
      cursorDate = shiftHabitLocalDate(cursorDate, -1)
    }
  }

  let bestStreak = 0
  let runningStreak = 0
  let previousUtcMs: number | null = null
  for (const dateIso of normalizedDates) {
    const parsed = parseIsoCalendarDate(dateIso)
    if (!parsed) {
      continue
    }
    if (previousUtcMs !== null && parsed.utcMs - previousUtcMs === MS_PER_DAY) {
      runningStreak += 1
    } else {
      runningStreak = 1
    }
    if (runningStreak > bestStreak) {
      bestStreak = runningStreak
    }
    previousUtcMs = parsed.utcMs
  }

  const last7Days: HabitDayCell[] = []
  for (let offset = -6; offset <= 0; offset += 1) {
    const cellIso = shiftHabitLocalDate(todayIso, offset)
    const parsed = parseIsoCalendarDate(cellIso)
    const weekdayIndex = parsed ? new Date(parsed.utcMs).getUTCDay() : 0
    last7Days.push({
      date: cellIso,
      weekdayLabel: SHORT_WEEKDAYS[weekdayIndex] ?? '',
      done: Boolean(cellIso && dateSet.has(cellIso)),
      isToday: offset === 0
    })
  }

  return {
    completedToday,
    currentStreak,
    bestStreak,
    last7Days
  }
}

export function computeTodayHabitsProgress(
  items: readonly NewtabHabitItem[],
  now: Date = new Date()
): TodayHabitsProgress {
  const totalCount = items.length
  if (totalCount === 0) {
    return { completedCount: 0, totalCount: 0, percent: 0 }
  }
  const todayIso = formatHabitLocalDate(now)
  let completedCount = 0
  for (const item of items) {
    if (item.completedDates.includes(todayIso)) {
      completedCount += 1
    }
  }
  return {
    completedCount,
    totalCount,
    percent: Math.round((completedCount / totalCount) * 100)
  }
}

export async function loadNewtabHabitsDetailed(): Promise<LoadNewtabHabitsResult> {
  if (!hasChromeLocalStorage()) {
    return {
      ok: true,
      state: normalizeNewtabHabitsState(readFallbackStorageValue())
    }
  }

  try {
    const stored = await getLocalStorage<Record<string, unknown>>(NEWTAB_HABITS_STORAGE_KEY)
    return {
      ok: true,
      state: normalizeNewtabHabitsState(stored[NEWTAB_HABITS_STORAGE_KEY])
    }
  } catch (error) {
    const message =
      error instanceof Error && error.message.trim()
        ? error.message.trim()
        : '读取习惯打卡数据失败，请重试'
    return {
      ok: false,
      state: { items: [] },
      error: message
    }
  }
}

export async function saveNewtabHabitsState(
  state: NewtabHabitsState
): Promise<NewtabHabitsState> {
  const normalized = normalizeNewtabHabitsState(state)
  if (!hasChromeLocalStorage()) {
    writeFallbackStorageValue(normalized)
    return normalized
  }
  await setLocalStorage({ [NEWTAB_HABITS_STORAGE_KEY]: normalized })
  return normalized
}
