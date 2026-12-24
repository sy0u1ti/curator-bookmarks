import { STORAGE_KEYS } from '../../shared/constants.js'

export const STORAGE_REFRESH_COPY = {
  buttonLabel: '刷新用量',
  refreshing: '正在刷新…',
  neverRefreshed: '尚未刷新用量',
  refreshFailedFirst: '用量读取失败，请点击「刷新用量」重试。'
} as const

export const STORAGE_REFRESH_BUTTON_RESERVE = [
  STORAGE_REFRESH_COPY.buttonLabel,
  STORAGE_REFRESH_COPY.refreshing,
  '扩展管理'
] as const

export const STORAGE_REFRESH_STATUS_RESERVE = [
  STORAGE_REFRESH_COPY.neverRefreshed,
  '上次刷新：2026-12-31 23:59:59'
] as const

export interface StorageRefreshState {
  status: 'idle' | 'refreshing' | 'failed'
  lastRefreshedAt: number | null
  hasLiveRefresh: boolean
}

export interface StorageRefreshFeedback {
  text: string
  tone: 'neutral' | 'error'
}

export interface StorageRefreshStorageArea {
  get: (key: string) => Promise<Record<string, unknown>>
  set: (items: Record<string, unknown>) => Promise<void>
}

export interface StorageRefreshLogger {
  warn: (...args: unknown[]) => void
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/** @esbuild-test */
export function isValidRefreshTimestamp(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value > 0 &&
    Number.isFinite(new Date(value).getTime())
  )
}

/** @esbuild-test */
export function formatStorageRefreshTime(timestamp: number, now = Date.now()): string {
  const date = new Date(timestamp)
  const reference = new Date(now)
  const hms = `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
  const sameYear = date.getFullYear() === reference.getFullYear()
  const sameDay = sameYear && date.getMonth() === reference.getMonth() && date.getDate() === reference.getDate()
  if (sameDay) return hms
  const md = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
  return sameYear ? `${md} ${hms}` : `${date.getFullYear()}-${md} ${hms}`
}

/** @esbuild-test */
export function formatStorageLastRefreshed(time: string): string {
  return `上次刷新：${time}`
}

/** @esbuild-test */
export function formatStorageRefreshFailed(time: string): string {
  return `用量刷新失败，请稍后重试（上次刷新：${time}）。`
}

export function createInitialStorageRefreshState(): StorageRefreshState {
  return { status: 'idle', lastRefreshedAt: null, hasLiveRefresh: false }
}

export function hydratePersistedStorageRefreshTime(
  state: StorageRefreshState,
  persistedAt: number | null
): StorageRefreshState {
  if (state.hasLiveRefresh || !isValidRefreshTimestamp(persistedAt)) return state
  return { ...state, lastRefreshedAt: persistedAt }
}

export function beginStorageRefresh(state: StorageRefreshState): StorageRefreshState {
  return { ...state, status: 'refreshing' }
}

export function completeStorageRefresh(
  state: StorageRefreshState,
  completedAt: number
): StorageRefreshState {
  if (!isValidRefreshTimestamp(completedAt)) {
    return { ...state, status: 'idle' }
  }
  return {
    status: 'idle',
    lastRefreshedAt: completedAt,
    hasLiveRefresh: true
  }
}

export function failStorageRefresh(state: StorageRefreshState): StorageRefreshState {
  return { ...state, status: 'failed' }
}

export function settleStorageRefreshIdle(state: StorageRefreshState): StorageRefreshState {
  return state.status === 'idle' ? state : { ...state, status: 'idle' }
}

export function deriveStorageRefreshFeedback(
  state: StorageRefreshState,
  now = Date.now()
): StorageRefreshFeedback {
  if (state.status === 'refreshing') {
    return { text: STORAGE_REFRESH_COPY.refreshing, tone: 'neutral' }
  }
  if (state.status === 'failed') {
    if (isValidRefreshTimestamp(state.lastRefreshedAt)) {
      return {
        text: formatStorageRefreshFailed(formatStorageRefreshTime(state.lastRefreshedAt, now)),
        tone: 'error'
      }
    }
    return { text: STORAGE_REFRESH_COPY.refreshFailedFirst, tone: 'error' }
  }
  if (isValidRefreshTimestamp(state.lastRefreshedAt)) {
    return {
      text: formatStorageLastRefreshed(formatStorageRefreshTime(state.lastRefreshedAt, now)),
      tone: 'neutral'
    }
  }
  return { text: STORAGE_REFRESH_COPY.neverRefreshed, tone: 'neutral' }
}

function defaultStorageArea(): StorageRefreshStorageArea {
  return {
    get: (key) => chrome.storage.local.get(key),
    set: (items) => chrome.storage.local.set(items)
  }
}

export async function readPersistedStorageRefreshTime(
  storage: StorageRefreshStorageArea = defaultStorageArea(),
  logger: StorageRefreshLogger = console
): Promise<number | null> {
  try {
    const stored = await storage.get(STORAGE_KEYS.storageUsageRefreshedAt)
    const raw = stored?.[STORAGE_KEYS.storageUsageRefreshedAt]
    if (raw === undefined || raw === null) return null
    if (!isValidRefreshTimestamp(raw)) {
      logger.warn('[Curator] 忽略损坏的存储用量刷新时间戳', raw)
      return null
    }
    return raw
  } catch (error) {
    logger.warn('[Curator] 读取存储用量刷新时间戳失败', error)
    return null
  }
}

export async function writePersistedStorageRefreshTime(
  timestamp: number,
  storage: StorageRefreshStorageArea = defaultStorageArea(),
  logger: StorageRefreshLogger = console
): Promise<boolean> {
  if (!isValidRefreshTimestamp(timestamp)) {
    logger.warn('[Curator] 忽略无效的存储用量刷新时间戳，跳过持久化', timestamp)
    return false
  }
  try {
    await storage.set({ [STORAGE_KEYS.storageUsageRefreshedAt]: timestamp })
    return true
  } catch (error) {
    logger.warn('[Curator] 保存存储用量刷新时间戳失败', error)
    return false
  }
}
