export const SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE = 'curator:suppress-auto-bookmark-mutations'

export interface SuppressAutoBookmarkMutationsMessage {
  type: typeof SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE
  action: 'begin' | 'end'
  token: string
  reason?: string
  ttlMs?: number
  suppressRemovalCleanup?: boolean
}

export interface SuppressAutoBookmarkMutationsOptions {
  reason?: string
  ttlMs?: number
  suppressRemovalCleanup?: boolean
}

export interface ExternalBookmarkSuppressionRecord {
  expiresAt: number
  suppressRemovalCleanup: boolean
}

const DEFAULT_SUPPRESSION_TTL_MS = 60_000
const MIN_HEARTBEAT_INTERVAL_MS = 5_000
const MAX_HEARTBEAT_INTERVAL_MS = 15_000

let suppressionTokenSequence = 0

export function parseStoredExternalSuppressionRecord(
  rawValue: unknown,
  now = Date.now()
): ExternalBookmarkSuppressionRecord | null {
  if (typeof rawValue === 'number') {
    return Number.isFinite(rawValue) && rawValue > now
      ? { expiresAt: rawValue, suppressRemovalCleanup: false }
      : null
  }
  if (!rawValue || typeof rawValue !== 'object') {
    return null
  }
  const record = rawValue as { expiresAt?: unknown; suppressRemovalCleanup?: unknown }
  const expiresAt = Number(record.expiresAt)
  if (!Number.isFinite(expiresAt) || expiresAt <= now) {
    return null
  }
  return {
    expiresAt,
    suppressRemovalCleanup: Boolean(record.suppressRemovalCleanup)
  }
}

export function mergeExternalSuppressionRecord(
  existing: ExternalBookmarkSuppressionRecord | undefined,
  incoming: ExternalBookmarkSuppressionRecord
): ExternalBookmarkSuppressionRecord {
  if (!existing) {
    return { ...incoming }
  }
  return {
    expiresAt: Math.max(existing.expiresAt, incoming.expiresAt),
    suppressRemovalCleanup: existing.suppressRemovalCleanup || incoming.suppressRemovalCleanup
  }
}

export function serializeExternalSuppressionMap(
  map: ReadonlyMap<string, ExternalBookmarkSuppressionRecord>,
  now = Date.now()
): Record<string, ExternalBookmarkSuppressionRecord> {
  const serialized: Record<string, ExternalBookmarkSuppressionRecord> = {}
  for (const [token, entry] of map.entries()) {
    if (entry && typeof entry.expiresAt === 'number' && Number.isFinite(entry.expiresAt) && entry.expiresAt > now) {
      serialized[token] = {
        expiresAt: entry.expiresAt,
        suppressRemovalCleanup: Boolean(entry.suppressRemovalCleanup)
      }
    }
  }
  return serialized
}

export function hasRemovalCleanupSuppression(
  internalCleanupDepth: number,
  externalTokens: ReadonlyMap<string, ExternalBookmarkSuppressionRecord>,
  now = Date.now()
): boolean {
  if (internalCleanupDepth > 0) {
    return true
  }
  for (const entry of externalTokens.values()) {
    if (entry.expiresAt > now && entry.suppressRemovalCleanup) {
      return true
    }
  }
  return false
}

function createSuppressionToken(): string {
  suppressionTokenSequence += 1
  const randomPart =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`
  return `suppress-${suppressionTokenSequence}-${randomPart}`
}

async function sendSuppressionMessage(
  message: SuppressAutoBookmarkMutationsMessage
): Promise<void> {
  const runtimeApi = (globalThis as { chrome?: typeof chrome }).chrome?.runtime
  if (!runtimeApi || typeof runtimeApi.sendMessage !== 'function') {
    return
  }

  await new Promise<void>((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) {
        return
      }
      settled = true
      void runtimeApi.lastError
      resolve()
    }

    try {
      const maybePromise = runtimeApi.sendMessage(message, finish) as unknown as Promise<unknown> | undefined
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(finish, finish)
      }
    } catch {
      finish()
    }
  })
}

export async function withSuppressedAutoBookmarkMutations<T>(
  operation: () => Promise<T>,
  options: SuppressAutoBookmarkMutationsOptions = {}
): Promise<T> {
  const token = createSuppressionToken()
  const explicitTtlMs =
    typeof options.ttlMs === 'number' && Number.isFinite(options.ttlMs) && options.ttlMs > 0
      ? Math.floor(options.ttlMs)
      : undefined
  const effectiveTtlMs = explicitTtlMs ?? DEFAULT_SUPPRESSION_TTL_MS
  const beginMessage: SuppressAutoBookmarkMutationsMessage = {
    type: SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE,
    action: 'begin',
    token,
    ...(options.reason ? { reason: options.reason } : {}),
    ...(explicitTtlMs ? { ttlMs: explicitTtlMs } : {}),
    ...(options.suppressRemovalCleanup ? { suppressRemovalCleanup: true } : {})
  }
  await sendSuppressionMessage(beginMessage)

  let active = true
  const heartbeatIntervalMs = Math.max(
    MIN_HEARTBEAT_INTERVAL_MS,
    Math.min(MAX_HEARTBEAT_INTERVAL_MS, Math.floor(effectiveTtlMs / 2))
  )
  const heartbeatTimer = setInterval(() => {
    if (!active) {
      return
    }
    void sendSuppressionMessage(beginMessage)
  }, heartbeatIntervalMs)
  if (typeof (heartbeatTimer as { unref?: () => void }).unref === 'function') {
    ;(heartbeatTimer as { unref?: () => void }).unref?.()
  }

  try {
    return await operation()
  } finally {
    active = false
    clearInterval(heartbeatTimer)
    await sendSuppressionMessage({
      type: SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE,
      action: 'end',
      token
    })
  }
}
