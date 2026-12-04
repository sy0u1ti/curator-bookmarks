export function isSafeHttpUrl(candidateUrl: string): boolean {
  if (typeof candidateUrl !== 'string') {
    return false
  }
  const trimmedUrl = candidateUrl.trim()
  if (
    !trimmedUrl ||
    trimmedUrl !== candidateUrl ||
    /[\u0000-\u001F\u007F\s]/.test(trimmedUrl) ||
    !/^https?:\/\/[^/]/i.test(trimmedUrl)
  ) {
    return false
  }
  try {
    const parsedUrl = new URL(trimmedUrl)
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return false
    }
    return Boolean(parsedUrl.hostname)
  } catch {
    return false
  }
}
