import { assessSensitiveExternalUrl, type SensitiveExternalUrlReason } from './sensitive-url.js'
import { cleanTrackingUrl } from './url-cleaner.js'

export const WAYBACK_ARCHIVE_HOST = 'web.archive.org'
export const WAYBACK_API_ORIGIN_PATTERN = 'https://archive.org/*'
export const WAYBACK_API_ENDPOINT = 'https://archive.org/wayback/available'
const DEFAULT_WAYBACK_TIMEOUT_MS = 10000
const DEFAULT_WAYBACK_MAX_RETRIES = 1
const DEFAULT_WAYBACK_RETRY_BASE_MS = 400
const MAX_WAYBACK_RETRY_DELAY_MS = 3000
const RETRYABLE_WAYBACK_STATUSES = new Set([429, 502, 503, 504])
const WAYBACK_NOTE_PREFIX = '原失效链接（已通过时光机'
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g

export type WaybackIneligibleReason =
  | SensitiveExternalUrlReason
  | 'already-archived'

export type WaybackEligibility =
  | {
      eligible: true
      normalizedUrl: string
      calendarUrl: string
    }
  | {
      eligible: false
      reason: WaybackIneligibleReason
      message: string
    }

export interface WaybackSnapshotMatch {
  url: string
  timestamp: string
  formattedDate: string
  status: string
}

export type WaybackLookupResult =
  | {
      ok: true
      found: true
      requestedUrl: string
      calendarUrl: string
      snapshot: WaybackSnapshotMatch
    }
  | {
      ok: true
      found: false
      requestedUrl: string
      calendarUrl: string
      reason: string
    }
  | {
      ok: false
      requestedUrl: string
      calendarUrl: string
      error: string
      aborted?: boolean
    }

function isWaybackHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/\.+$/, '')
  return normalized === 'web.archive.org' || normalized === 'archive.org' || normalized.endsWith('.archive.org')
}

function buildIneligibleMessage(reason: WaybackIneligibleReason): string {
  switch (reason) {
    case 'already-archived':
      return '当前链接已是时光机存档页，无需再次查询。'
    case 'local-network':
      return '内网或本机地址不会发送到外部时光机服务。'
    case 'capability-action':
      return '链接包含凭据、令牌或敏感操作参数，已阻止外发查询。'
    case 'account-login-page':
    case 'email-page':
    case 'financial-page':
    case 'medical-page':
    case 'document-collaboration-page':
      return '疑似私人或敏感页面，不会发送到外部时光机服务。'
    case 'unsupported-scheme':
      return '仅支持公开的 HTTP/HTTPS 网址查询时光机存档。'
    default:
      return '链接格式无效，无法查询时光机存档。'
  }
}

export function buildWaybackCalendarUrl(normalizedUrl: string): string {
  return `https://${WAYBACK_ARCHIVE_HOST}/web/*/${normalizedUrl}`
}

export function assessWaybackEligibility(rawUrl: unknown): WaybackEligibility {
  const input = String(rawUrl || '').trim()
  const sensitiveDecision = assessSensitiveExternalUrl(input)
  if (sensitiveDecision.sensitive) {
    const reason = sensitiveDecision.reason || 'invalid-url'
    return {
      eligible: false,
      reason,
      message: buildIneligibleMessage(reason)
    }
  }

  let parsed: URL
  try {
    parsed = new URL(input)
  } catch {
    return {
      eligible: false,
      reason: 'invalid-url',
      message: buildIneligibleMessage('invalid-url')
    }
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      eligible: false,
      reason: 'unsupported-scheme',
      message: buildIneligibleMessage('unsupported-scheme')
    }
  }

  if (parsed.username || parsed.password) {
    return {
      eligible: false,
      reason: 'capability-action',
      message: buildIneligibleMessage('capability-action')
    }
  }

  if (isWaybackHost(parsed.hostname)) {
    return {
      eligible: false,
      reason: 'already-archived',
      message: buildIneligibleMessage('already-archived')
    }
  }

  parsed.hash = ''
  const normalizedUrl = parsed.toString()
  return {
    eligible: true,
    normalizedUrl,
    calendarUrl: buildWaybackCalendarUrl(normalizedUrl)
  }
}

export function buildWaybackAvailabilityApiUrl(normalizedUrl: string): string {
  const apiUrl = new URL(WAYBACK_API_ENDPOINT)
  apiUrl.searchParams.set('url', normalizedUrl)
  return apiUrl.toString()
}

export function formatWaybackTimestampDate(rawTimestamp: unknown): string {
  const digits = String(rawTimestamp || '').replace(/\D/g, '')
  if (digits.length < 8) {
    return ''
  }
  const year = Number(digits.slice(0, 4))
  const month = Number(digits.slice(4, 6))
  const day = Number(digits.slice(6, 8))
  if (
    !Number.isInteger(year) ||
    year < 1995 ||
    year > 2200 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return ''
  }
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() + 1 !== month ||
    probe.getUTCDate() !== day
  ) {
    return ''
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function normalizeWaybackSnapshotUrl(rawUrl: unknown): string {
  const trimmed = String(rawUrl || '').replace(CONTROL_CHAR_PATTERN, '').trim()
  if (!trimmed) {
    return ''
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return ''
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return ''
  }
  if (parsed.username || parsed.password) {
    return ''
  }
  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') {
    return ''
  }
  const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, '')
  if (hostname !== WAYBACK_ARCHIVE_HOST) {
    return ''
  }
  if (!/^\/web\/(?:\d{1,14}[a-z_]*|\*)\/https?:\/\//i.test(parsed.pathname)) {
    return ''
  }
  parsed.protocol = 'https:'
  parsed.port = ''
  return parsed.toString()
}

export function parseWaybackAvailabilityPayload(payload: unknown): {
  found: true
  snapshot: WaybackSnapshotMatch
} | {
  found: false
  reason: string
} {
  if (!payload || typeof payload !== 'object') {
    return { found: false, reason: '时光机返回的数据格式异常。' }
  }
  const archivedSnapshots = (payload as { archived_snapshots?: unknown }).archived_snapshots
  if (!archivedSnapshots || typeof archivedSnapshots !== 'object') {
    return { found: false, reason: '时光机暂未收录该网页的历史快照。' }
  }
  const closest = (archivedSnapshots as { closest?: unknown }).closest
  if (!closest || typeof closest !== 'object') {
    return { found: false, reason: '时光机暂未收录该网页的历史快照。' }
  }

  const record = closest as {
    available?: unknown
    url?: unknown
    timestamp?: unknown
    status?: unknown
  }

  if (record.available !== true) {
    return { found: false, reason: '时光机暂未收录可用的历史快照。' }
  }

  const statusText = String(record.status ?? '').trim()
  if (statusText) {
    const statusCode = Number.parseInt(statusText, 10)
    if (Number.isFinite(statusCode) && (statusCode < 200 || statusCode >= 400)) {
      return { found: false, reason: `时光机最近的快照状态异常（HTTP ${statusCode}）。` }
    }
  }

  const snapshotUrl = normalizeWaybackSnapshotUrl(record.url)
  if (!snapshotUrl) {
    return { found: false, reason: '时光机返回的存档链接无效。' }
  }

  const rawTimestamp = String(record.timestamp || '').replace(/\D/g, '').slice(0, 14)
  const formattedDate = formatWaybackTimestampDate(rawTimestamp) || '历史版本'

  return {
    found: true,
    snapshot: {
      url: snapshotUrl,
      timestamp: rawTimestamp,
      formattedDate,
      status: statusText || '200'
    }
  }
}

export function formatWaybackRecoveryNote(originalUrl: string, formattedDate?: string): string {
  const safeUrl = String(originalUrl || '').replace(CONTROL_CHAR_PATTERN, '').trim()
  const safeDate = String(formattedDate || '').replace(CONTROL_CHAR_PATTERN, '').trim()
  if (!safeUrl) {
    return ''
  }
  if (safeDate && safeDate !== '历史版本') {
    return `${WAYBACK_NOTE_PREFIX} ${safeDate} 存档恢复）：${safeUrl}`
  }
  return `${WAYBACK_NOTE_PREFIX}存档恢复）：${safeUrl}`
}

export function hasWaybackRecoveryNoteForUrl(existingNotes: string, originalUrl: string): boolean {
  const safeUrl = String(originalUrl || '').replace(CONTROL_CHAR_PATTERN, '').trim()
  if (!safeUrl || !existingNotes) {
    return false
  }
  const expectedSuffix = `：${safeUrl}`
  const lines = String(existingNotes).split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (line.startsWith(WAYBACK_NOTE_PREFIX) && line.endsWith(expectedSuffix)) {
      return true
    }
  }
  return false
}

export function canAppendWaybackRecoveryNote(
  existingNotes: string,
  recoveryNote: string,
  maxLength: number
): boolean {
  const safeNote = String(recoveryNote || '').replace(CONTROL_CHAR_PATTERN, '').trim()
  if (!safeNote) {
    return false
  }
  const normalizedExisting = String(existingNotes || '').replace(/\r\n?/g, '\n').trim()
  const combined = normalizedExisting ? `${normalizedExisting}\n${safeNote}` : safeNote
  return combined.length <= maxLength
}

function parseWaybackRetryAfterMs(headerValue: string | null, fallbackMs: number): number {
  if (!headerValue) return fallbackMs
  const trimmed = headerValue.trim()
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10)
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(MAX_WAYBACK_RETRY_DELAY_MS, seconds * 1000)
    }
  }
  const dateMs = Date.parse(trimmed)
  if (Number.isFinite(dateMs)) {
    return Math.max(0, Math.min(MAX_WAYBACK_RETRY_DELAY_MS, dateMs - Date.now()))
  }
  return fallbackMs
}

function waitWaybackRetryDelay(delayMs: number, signal: AbortSignal): Promise<void> {
  if (delayMs <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, delayMs)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error('Aborted'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export async function lookupWaybackSnapshot(
  rawUrl: string,
  options: {
    fetchImpl?: typeof fetch
    timeoutMs?: number
    signal?: AbortSignal
    maxRetries?: number
    retryBaseDelayMs?: number
  } = {}
): Promise<WaybackLookupResult> {
  const eligibility = assessWaybackEligibility(rawUrl)
  if (!('normalizedUrl' in eligibility)) {
    return {
      ok: false,
      requestedUrl: String(rawUrl || '').trim(),
      calendarUrl: '',
      error: eligibility.message
    }
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') {
    return {
      ok: false,
      requestedUrl: eligibility.normalizedUrl,
      calendarUrl: eligibility.calendarUrl,
      error: '当前运行环境不支持网络请求。'
    }
  }

  const timeoutMs = Math.max(1500, Math.min(30000, Math.round(options.timeoutMs ?? DEFAULT_WAYBACK_TIMEOUT_MS)))
  const maxRetries = Math.max(0, Math.min(3, Math.trunc(options.maxRetries ?? DEFAULT_WAYBACK_MAX_RETRIES)))
  const retryBaseDelayMs = Math.max(0, Math.min(MAX_WAYBACK_RETRY_DELAY_MS, Math.round(options.retryBaseDelayMs ?? DEFAULT_WAYBACK_RETRY_BASE_MS)))
  const deadline = Date.now() + timeoutMs
  const controller = new AbortController()
  let timedOut = false
  const timerId = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  const handleExternalAbort = () => {
    controller.abort()
  }
  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timerId)
      return {
        ok: false,
        requestedUrl: eligibility.normalizedUrl,
        calendarUrl: eligibility.calendarUrl,
        error: '已取消时光机查询。',
        aborted: true
      }
    }
    options.signal.addEventListener('abort', handleExternalAbort, { once: true })
  }

  const queryTargetUrl = async (targetUrl: string): Promise<
    | { ok: true; found: true; snapshot: WaybackSnapshotMatch }
    | { ok: true; found: false; reason: string }
    | { ok: false; status: number }
  > => {
    const apiUrl = buildWaybackAvailabilityApiUrl(targetUrl)
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const response = await fetchImpl(apiUrl, {
        method: 'GET',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        headers: { Accept: 'application/json' },
        signal: controller.signal
      })
      if (response.ok) {
        const payload = await response.json()
        const parsed = parseWaybackAvailabilityPayload(payload)
        if ('snapshot' in parsed) {
          return { ok: true, found: true, snapshot: parsed.snapshot }
        }
        return { ok: true, found: false, reason: parsed.reason }
      }
      if (attempt < maxRetries && RETRYABLE_WAYBACK_STATUSES.has(response.status)) {
        const fallbackDelay = Math.min(MAX_WAYBACK_RETRY_DELAY_MS, retryBaseDelayMs * (attempt + 1))
        const delayMs = parseWaybackRetryAfterMs(response.headers?.get?.('Retry-After') ?? null, fallbackDelay)
        const remainingMs = deadline - Date.now()
        if (remainingMs > delayMs + 250) {
          await waitWaybackRetryDelay(delayMs, controller.signal)
          continue
        }
      }
      return { ok: false, status: response.status }
    }
    return { ok: false, status: 503 }
  }

  try {
    const primary = await queryTargetUrl(eligibility.normalizedUrl)
    if ('status' in primary) {
      return {
        ok: false,
        requestedUrl: eligibility.normalizedUrl,
        calendarUrl: eligibility.calendarUrl,
        error: `时光机服务暂时不可用（HTTP ${primary.status}），可直接打开时光机日历查看。`
      }
    }
    if ('snapshot' in primary) {
      return {
        ok: true,
        found: true,
        requestedUrl: eligibility.normalizedUrl,
        calendarUrl: eligibility.calendarUrl,
        snapshot: primary.snapshot
      }
    }

    // ArchiveBox / WaybackPy fallback: shared bookmarks often contain tracking
    // params (utm_*, fbclid, spm) that were never indexed verbatim by Wayback.
    const cleaned = cleanTrackingUrl(eligibility.normalizedUrl)
    if (cleaned.changed && cleaned.cleanedUrl && cleaned.cleanedUrl !== eligibility.normalizedUrl) {
      const cleanedEligibility = assessWaybackEligibility(cleaned.cleanedUrl)
      if ('normalizedUrl' in cleanedEligibility && deadline - Date.now() > 400) {
        const fallback = await queryTargetUrl(cleanedEligibility.normalizedUrl)
        if ('snapshot' in fallback) {
          return {
            ok: true,
            found: true,
            requestedUrl: eligibility.normalizedUrl,
            calendarUrl: cleanedEligibility.calendarUrl,
            snapshot: fallback.snapshot
          }
        }
      }
    }

    return {
      ok: true,
      found: false,
      requestedUrl: eligibility.normalizedUrl,
      calendarUrl: eligibility.calendarUrl,
      reason: primary.reason
    }
  } catch (error) {
    if (controller.signal.aborted) {
      return {
        ok: false,
        requestedUrl: eligibility.normalizedUrl,
        calendarUrl: eligibility.calendarUrl,
        error: timedOut ? '查询时光机超时，可直接打开时光机日历查看。' : '已取消时光机查询。',
        aborted: !timedOut
      }
    }
    const detail = error instanceof Error ? error.message : String(error || '')
    return {
      ok: false,
      requestedUrl: eligibility.normalizedUrl,
      calendarUrl: eligibility.calendarUrl,
      error: detail ? `查询时光机失败：${detail}` : '查询时光机失败，请稍后重试。'
    }
  } finally {
    clearTimeout(timerId)
    options.signal?.removeEventListener('abort', handleExternalAbort)
  }
}
