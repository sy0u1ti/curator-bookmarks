export function extractErrorMessage(error: unknown, fallback = ''): string {
  if (error instanceof Error && typeof error.message === 'string' && error.message.trim()) {
    return error.message.trim()
  }
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const rawMessage = (error as { message?: unknown }).message
    if (typeof rawMessage === 'string' && rawMessage.trim()) {
      return rawMessage.trim()
    }
  }
  if (typeof error === 'string' && error.trim()) {
    return error.trim()
  }
  return fallback
}

export function formatActionError(prefix: string, error: unknown, fallback: string): string {
  const detail = extractErrorMessage(error)
  if (!detail) {
    return fallback
  }
  return detail.startsWith(prefix) ? detail : `${prefix}：${detail}`
}
