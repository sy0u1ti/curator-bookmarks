export const SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE = 'curator:suppress-auto-bookmark-mutations'

export interface SuppressAutoBookmarkMutationsMessage {
  type: typeof SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE
  action: 'begin' | 'end'
  token: string
  reason?: string
  ttlMs?: number
}

export interface SuppressAutoBookmarkMutationsOptions {
  reason?: string
  ttlMs?: number
}

const DEFAULT_SUPPRESSION_TTL_MS = 60_000
const MIN_HEARTBEAT_INTERVAL_MS = 5_000
const MAX_HEARTBEAT_INTERVAL_MS = 15_000

let suppressionTokenSequence = 0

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
    ...(explicitTtlMs ? { ttlMs: explicitTtlMs } : {})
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
