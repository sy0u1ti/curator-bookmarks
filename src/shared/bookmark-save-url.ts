import { buildDuplicateKey } from './text.js'

export function normalizeBookmarkInputUrl(value: string): string {
  const rawUrl = value.trim()
  if (!rawUrl) throw new Error('链接不能为空。')

  const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(rawUrl)
  const hostWithPort = /^(?:localhost|[\w.-]+\.[\w-]+):\d+(?:[/?#]|$)/i.test(rawUrl)
  const candidate = hasScheme && !hostWithPort ? rawUrl : `https://${rawUrl}`
  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    throw new Error('请输入有效链接。')
  }
  // Some Chromium builds escape spaces in an invalid host instead of rejecting it.
  if (!/^https?:$/.test(parsed.protocol) || /[%\s]/.test(parsed.hostname)) {
    throw new Error('请输入有效链接。')
  }
  return parsed.href
}

export function normalizeBookmarkSaveUrl(url: unknown): string {
  const rawUrl = String(url || '').trim()
  if (!rawUrl) {
    return ''
  }

  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(rawUrl) && /^[^\s/]+\.[^\s/]+/.test(rawUrl)) {
    return buildDuplicateKey(`https://${rawUrl}`)
  }

  return buildDuplicateKey(rawUrl)
}
