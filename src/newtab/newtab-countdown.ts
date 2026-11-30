import { getLocalStorage, setLocalStorage } from '../shared/storage.js'

export const NEWTAB_COUNTDOWN_STORAGE_KEY = 'curatorBookmarkNewTabCountdown'
export const MAX_NEWTAB_COUNTDOWN_ITEMS = 20
export const MAX_COUNTDOWN_TITLE_LENGTH = 40

export interface NewtabCountdownItem {
  id: string
  title: string
  targetDate: string
  repeatYearly: boolean
  pinned: boolean
  createdAt: number
}

export interface NewtabCountdownState {
  showProgressBars: boolean
  items: NewtabCountdownItem[]
}

export interface NewtabCountdownItemInput {
  id?: string
  title: string
  targetDate: string
  repeatYearly?: boolean
  pinned?: boolean
  createdAt?: number
}

export interface TimeProgressSnapshot {
  dayPercent: number
  monthPercent: number
  yearPercent: number
  dayRemainingHours: number
  monthRemainingDays: number
  yearRemainingDays: number
  yearLabel: string
  monthLabel: string
}

export type CountdownStatus = 'today' | 'upcoming' | 'past'

export interface CountdownDisplayEntry {
  item: NewtabCountdownItem
  effectiveDate: string
  diffDays: number
  status: CountdownStatus
  badgeText: string
  detailText: string
}

export interface LoadNewtabCountdownResult {
  ok: boolean
  state: NewtabCountdownState
  error?: string
}

export const DEFAULT_NEWTAB_COUNTDOWN_STATE: NewtabCountdownState = {
  showProgressBars: true,
  items: []
}

interface CalendarDateParts {
  year: number
  month: number
  day: number
}

const MS_PER_HOUR = 60 * 60 * 1000
const MS_PER_DAY = 24 * MS_PER_HOUR
const MIN_COUNTDOWN_YEAR = 1900
const MAX_COUNTDOWN_YEAR = 9999
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/
const STATUS_SORT_RANK: Record<CountdownStatus, number> = {
  today: 0,
  upcoming: 1,
  past: 2
}

let countdownIdCounter = 0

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

function createDefaultCountdownState(): NewtabCountdownState {
  return {
    showProgressBars: DEFAULT_NEWTAB_COUNTDOWN_STATE.showProgressBars,
    items: []
  }
}

function resolveSafeDate(now: Date): Date {
  return now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date()
}

function resolveTimestamp(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return Math.floor(value)
  }
  return fallback
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) {
    return 0
  }
  return Math.max(0, Math.min(100, Math.round(value)))
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

function toUtcMidnightMs(year: number, monthIndex: number, day: number): number {
  const utcDate = new Date(0)
  utcDate.setUTCFullYear(year, monthIndex, day)
  utcDate.setUTCHours(0, 0, 0, 0)
  return utcDate.getTime()
}

export function getDaysInMonth(year: number, month: number): number {
  return new Date(toUtcMidnightMs(year, month, 0)).getUTCDate()
}

function formatIsoDateParts(year: number, month: number, day: number): string {
  const yearText = String(year).padStart(4, '0')
  const monthText = String(month).padStart(2, '0')
  const dayText = String(day).padStart(2, '0')
  return `${yearText}-${monthText}-${dayText}`
}

export function formatLocalIsoDate(date: Date): string {
  const safeDate = resolveSafeDate(date)
  return formatIsoDateParts(
    safeDate.getFullYear(),
    safeDate.getMonth() + 1,
    safeDate.getDate()
  )
}

function parseIsoCalendarDate(raw: unknown): CalendarDateParts | null {
  if (typeof raw !== 'string') {
    return null
  }
  const match = ISO_DATE_PATTERN.exec(raw.trim())
  if (!match) {
    return null
  }
  const year = Number.parseInt(match[1], 10)
  const month = Number.parseInt(match[2], 10)
  const day = Number.parseInt(match[3], 10)
  if (year < MIN_COUNTDOWN_YEAR || year > MAX_COUNTDOWN_YEAR || month < 1 || month > 12) {
    return null
  }
  const maxDay = getDaysInMonth(year, month)
  if (day < 1 || day > maxDay) {
    return null
  }
  return { year, month, day }
}

export function normalizeCountdownDate(raw: unknown): string | null {
  const parts = parseIsoCalendarDate(raw)
  if (!parts) {
    return null
  }
  return formatIsoDateParts(parts.year, parts.month, parts.day)
}

function createCountdownItemId(timestamp: number): string {
  countdownIdCounter += 1
  return `countdown-${timestamp}-${countdownIdCounter}`
}

function resolveDayOfYear(year: number, month: number, day: number): number {
  const startOfYearUtcMs = toUtcMidnightMs(year, 0, 1)
  const currentDayUtcMs = toUtcMidnightMs(year, month - 1, day)
  return Math.round((currentDayUtcMs - startOfYearUtcMs) / MS_PER_DAY) + 1
}

export function computeTimeProgressSnapshot(now: Date): TimeProgressSnapshot {
  const safeNow = resolveSafeDate(now)
  const year = safeNow.getFullYear()
  const month = safeNow.getMonth() + 1
  const dayOfMonth = safeNow.getDate()
  const hours = safeNow.getHours()
  const minutes = safeNow.getMinutes()
  const seconds = safeNow.getSeconds()
  const milliseconds = safeNow.getMilliseconds()

  const elapsedDayMs =
    ((hours * 60 + minutes) * 60 + seconds) * 1000 + milliseconds
  const elapsedDayFraction = Math.max(0, Math.min(1, elapsedDayMs / MS_PER_DAY))

  const daysInMonth = getDaysInMonth(year, month)
  const daysInYear = isLeapYear(year) ? 366 : 365
  const dayOfYear = resolveDayOfYear(year, month, dayOfMonth)

  const elapsedMonthDays = dayOfMonth - 1 + elapsedDayFraction
  const elapsedYearDays = dayOfYear - 1 + elapsedDayFraction

  const dayPercent = clampPercent(elapsedDayFraction * 100)
  const monthPercent = clampPercent((elapsedMonthDays / daysInMonth) * 100)
  const yearPercent = clampPercent((elapsedYearDays / daysInYear) * 100)

  const dayRemainingHours = Math.max(
    0,
    Math.min(24, Math.round((MS_PER_DAY - elapsedDayMs) / MS_PER_HOUR))
  )
  const monthRemainingDays = Math.max(0, daysInMonth - dayOfMonth)
  const yearRemainingDays = Math.max(0, daysInYear - dayOfYear)

  return {
    dayPercent,
    monthPercent,
    yearPercent,
    dayRemainingHours,
    monthRemainingDays,
    yearRemainingDays,
    yearLabel: `${year} 年`,
    monthLabel: `${month} 月`
  }
}

export function computeCountdownEntry(
  item: NewtabCountdownItem,
  now: Date
): CountdownDisplayEntry {
  const safeNow = resolveSafeDate(now)
  const todayYear = safeNow.getFullYear()
  const todayMonth = safeNow.getMonth() + 1
  const todayDay = safeNow.getDate()
  const todayUtcMs = toUtcMidnightMs(todayYear, todayMonth - 1, todayDay)

  const parsedTarget = parseIsoCalendarDate(item.targetDate)
  if (!parsedTarget) {
    return {
      item,
      effectiveDate: item.targetDate,
      diffDays: 0,
      status: 'today',
      badgeText: '今天',
      detailText: item.targetDate
    }
  }

  let effectiveYear = parsedTarget.year
  let effectiveMonth = parsedTarget.month
  let effectiveDay = parsedTarget.day

  if (item.repeatYearly && parsedTarget.year <= todayYear) {
    effectiveYear = todayYear
    effectiveDay = Math.min(parsedTarget.day, getDaysInMonth(effectiveYear, effectiveMonth))
    const thisYearUtcMs = toUtcMidnightMs(effectiveYear, effectiveMonth - 1, effectiveDay)
    if (thisYearUtcMs < todayUtcMs) {
      effectiveYear = todayYear + 1
      effectiveDay = Math.min(parsedTarget.day, getDaysInMonth(effectiveYear, effectiveMonth))
    }
  }

  const effectiveDate = formatIsoDateParts(effectiveYear, effectiveMonth, effectiveDay)
  const targetUtcMs = toUtcMidnightMs(effectiveYear, effectiveMonth - 1, effectiveDay)
  const diffDays = Math.round((targetUtcMs - todayUtcMs) / MS_PER_DAY)

  let status: CountdownStatus
  let badgeText: string
  if (diffDays === 0) {
    status = 'today'
    badgeText = '今天'
  } else if (diffDays > 0) {
    status = 'upcoming'
    badgeText = `还有 ${diffDays} 天`
  } else {
    status = 'past'
    badgeText = `已过 ${Math.abs(diffDays)} 天`
  }

  const detailText = item.repeatYearly
    ? `${effectiveDate} · 每年重复 · ${badgeText}`
    : `${effectiveDate} · ${badgeText}`

  return {
    item,
    effectiveDate,
    diffDays,
    status,
    badgeText,
    detailText
  }
}

export function sortCountdownEntries(
  entries: readonly CountdownDisplayEntry[]
): CountdownDisplayEntry[] {
  return [...entries].sort((first, second) => {
    if (first.item.pinned !== second.item.pinned) {
      return first.item.pinned ? -1 : 1
    }

    const firstRank = STATUS_SORT_RANK[first.status]
    const secondRank = STATUS_SORT_RANK[second.status]
    if (firstRank !== secondRank) {
      return firstRank - secondRank
    }

    if (first.status === 'upcoming' && first.diffDays !== second.diffDays) {
      return first.diffDays - second.diffDays
    }

    if (first.status === 'past') {
      const distanceDiff = Math.abs(first.diffDays) - Math.abs(second.diffDays)
      if (distanceDiff !== 0) {
        return distanceDiff
      }
    }

    if (first.item.createdAt !== second.item.createdAt) {
      return first.item.createdAt - second.item.createdAt
    }

    return first.item.id.localeCompare(second.item.id)
  })
}

export function normalizeNewtabCountdownState(raw: unknown): NewtabCountdownState {
  if (!isPlainRecord(raw)) {
    return createDefaultCountdownState()
  }

  const showProgressBars =
    typeof raw.showProgressBars === 'boolean'
      ? raw.showProgressBars
      : DEFAULT_NEWTAB_COUNTDOWN_STATE.showProgressBars

  const rawItems = Array.isArray(raw.items) ? raw.items : []
  const items: NewtabCountdownItem[] = []
  const seenIds = new Set<string>()

  for (let index = 0; index < rawItems.length; index += 1) {
    if (items.length >= MAX_NEWTAB_COUNTDOWN_ITEMS) {
      break
    }

    const candidate = rawItems[index]
    if (!isPlainRecord(candidate)) {
      continue
    }

    const rawTitle = typeof candidate.title === 'string' ? candidate.title.trim() : ''
    const title = rawTitle.slice(0, MAX_COUNTDOWN_TITLE_LENGTH).trim()
    if (!title) {
      continue
    }

    const targetDate = normalizeCountdownDate(candidate.targetDate)
    if (!targetDate) {
      continue
    }

    const createdAt = resolveTimestamp(candidate.createdAt, 0)
    const rawId = typeof candidate.id === 'string' ? candidate.id.trim() : ''
    let resolvedId = rawId && !seenIds.has(rawId) ? rawId : `countdown-${createdAt}-${index + 1}`
    while (seenIds.has(resolvedId)) {
      resolvedId = createCountdownItemId(createdAt)
    }
    seenIds.add(resolvedId)

    items.push({
      id: resolvedId,
      title,
      targetDate,
      repeatYearly: candidate.repeatYearly === true,
      pinned: candidate.pinned === true,
      createdAt
    })
  }

  return {
    showProgressBars,
    items
  }
}

export function addNewtabCountdownItem(
  state: NewtabCountdownState,
  input: NewtabCountdownItemInput,
  now = Date.now()
): NewtabCountdownState {
  if (state.items.length >= MAX_NEWTAB_COUNTDOWN_ITEMS) {
    return state
  }

  const rawTitle = typeof input.title === 'string' ? input.title.trim() : ''
  const title = rawTitle.slice(0, MAX_COUNTDOWN_TITLE_LENGTH).trim()
  if (!title) {
    return state
  }

  const targetDate = normalizeCountdownDate(input.targetDate)
  if (!targetDate) {
    return state
  }

  const timestamp = resolveTimestamp(input.createdAt, resolveTimestamp(now, Date.now()))
  const existingIds = new Set(state.items.map((item) => item.id))
  const rawId = typeof input.id === 'string' ? input.id.trim() : ''
  let resolvedId = rawId && !existingIds.has(rawId) ? rawId : createCountdownItemId(timestamp)
  while (existingIds.has(resolvedId)) {
    resolvedId = createCountdownItemId(timestamp)
  }

  const nextItem: NewtabCountdownItem = {
    id: resolvedId,
    title,
    targetDate,
    repeatYearly: input.repeatYearly === true,
    pinned: input.pinned === true,
    createdAt: timestamp
  }

  return {
    ...state,
    items: [...state.items, nextItem]
  }
}

export function removeNewtabCountdownItem(
  state: NewtabCountdownState,
  itemId: string
): NewtabCountdownState {
  const nextItems = state.items.filter((item) => item.id !== itemId)
  if (nextItems.length === state.items.length) {
    return state
  }
  return {
    ...state,
    items: nextItems
  }
}

export function togglePinNewtabCountdownItem(
  state: NewtabCountdownState,
  itemId: string
): NewtabCountdownState {
  const exists = state.items.some((item) => item.id === itemId)
  if (!exists) {
    return state
  }
  return {
    ...state,
    items: state.items.map((item) =>
      item.id === itemId
        ? {
            ...item,
            pinned: !item.pinned
          }
        : item
    )
  }
}

export function toggleProgressBarsNewtabCountdown(
  state: NewtabCountdownState,
  nextVisible?: boolean
): NewtabCountdownState {
  const showProgressBars =
    typeof nextVisible === 'boolean' ? nextVisible : !state.showProgressBars
  if (showProgressBars === state.showProgressBars) {
    return state
  }
  return {
    ...state,
    showProgressBars
  }
}

export async function loadNewtabCountdownDetailed(): Promise<LoadNewtabCountdownResult> {
  if (!hasChromeLocalStorage()) {
    return {
      ok: true,
      state: createDefaultCountdownState()
    }
  }

  try {
    const stored = await getLocalStorage<Record<string, unknown>>(NEWTAB_COUNTDOWN_STORAGE_KEY)
    return {
      ok: true,
      state: normalizeNewtabCountdownState(stored[NEWTAB_COUNTDOWN_STORAGE_KEY])
    }
  } catch (error) {
    return {
      ok: false,
      state: createDefaultCountdownState(),
      error:
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : '读取倒计时数据失败，请重试。'
    }
  }
}

export async function loadNewtabCountdownState(): Promise<NewtabCountdownState> {
  const result = await loadNewtabCountdownDetailed()
  return result.state
}

export async function saveNewtabCountdownState(
  nextState: NewtabCountdownState
): Promise<NewtabCountdownState> {
  if (!hasChromeLocalStorage()) {
    throw new Error('当前环境无法写入本地存储。')
  }

  const normalized = normalizeNewtabCountdownState(nextState)
  await setLocalStorage({ [NEWTAB_COUNTDOWN_STORAGE_KEY]: normalized })
  return normalized
}
