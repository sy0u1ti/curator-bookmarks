export function isShareableQrUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return false
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false
    }
    return parsed.hostname.length > 0
  } catch {
    return false
  }
}
