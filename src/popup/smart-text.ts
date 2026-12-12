import { cleanSmartText, splitAiFolderPath } from '../shared/ai-text.js'

export function cleanSmartTitle(value: unknown, fallbackTitle: string): string {
  const title = cleanSmartText(value, 90)
  return title || fallbackTitle
}

export function normalizeSmartConfidence(value: unknown): number {
  const numeric = Number(value)
  if (Number.isFinite(numeric)) {
    return Math.max(0, Math.min(numeric, 1))
  }
  return 0
}

/** Accepts any error-like value with `name === 'AbortError'` (fetch aborts are
 * not always DOMExceptions), so a timeout reads the same on every path. */
export function normalizeSmartError(error: unknown): string {
  if (error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError') {
    return '请求超时，请稍后重试或调大“AI 服务配置”中的请求超时。'
  }
  return error instanceof Error ? error.message : '智能分类失败，请稍后重试。'
}

/** The AI may return a deep path; only its first five segments are kept. */
export function splitSmartFolderPath(value: unknown): string[] {
  return splitAiFolderPath(value)
}

export function normalizeSmartFolderPath(value: unknown): string {
  return splitSmartFolderPath(value).join(' / ')
}

export function getLastPathSegment(value: unknown): string {
  const segments = splitSmartFolderPath(value)
  return segments.at(-1) || cleanSmartText(value, 60) || '推荐文件夹'
}
