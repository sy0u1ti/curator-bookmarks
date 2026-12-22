import { findTitleAbbreviation, getTitleWords } from './search/fuzzy-title.js'
import { foldSearchDiacritics } from './text.js'

export interface BookmarkUrlPlaceholder {
  key: string
  label: string
  token: string
}

export interface ParameterizedBookmarkTemplate {
  rawUrl: string
  placeholders: BookmarkUrlPlaceholder[]
}

export type ExpandParameterizedUrlResult =
  | { ok: true; url: string }
  | { ok: false; error: string; missingKey?: string }

export interface FastPathQuicklinkBookmark {
  id: string
  title?: string
  url?: string
}

export interface FastPathQuicklinkMatch {
  bookmarkId: string
  title: string
  rawUrl: string
  placeholder: BookmarkUrlPlaceholder
  argument: string
  expandedUrl: string
}

const HTTP_URL_PREFIX_RE = /^https?:\/\//i
// Matches %s, literal {name}, and Chrome-encoded %7Bname%7D placeholders.
const PLACEHOLDER_TOKEN_RE = /%s|(?:%7[bB]|\{)([^{}\s/?#&=:]{1,72}?)(?:%7[dD]|\})/g
const VALID_PLACEHOLDER_NAME_RE = /^[^{}\s/%?#&=:]{1,24}$/
const STRUCTURED_QUERY_OPERATOR_RE = /(?:^|\s)-?(?:site|tag|has|is|after|before|folder|in|domain|type):/i
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const TWO_LETTER_ACRONYM_STOPWORDS = new Set(
  'to in on of at by as is it or an no my we do go if up be me he us'.split(' ')
)

interface MatchedPlaceholderToken {
  raw: string
  key: string
  label: string
  token: string
}

function decodePlaceholderName(rawName: string): string | null {
  try {
    const decoded = rawName.includes('%') ? decodeURIComponent(rawName) : rawName
    const trimmed = decoded.trim()
    if (!trimmed || !VALID_PLACEHOLDER_NAME_RE.test(trimmed)) {
      return null
    }
    return trimmed
  } catch {
    return null
  }
}

function resolvePlaceholderToken(rawMatch: string, rawGroup?: string): MatchedPlaceholderToken | null {
  if (rawMatch === '%s') {
    return { raw: '%s', key: 's', label: '关键词', token: '%s' }
  }
  if (!rawGroup) {
    return null
  }
  const name = decodePlaceholderName(rawGroup)
  if (!name) {
    return null
  }
  const lower = name.toLowerCase()
  const isGenericQuery = lower === 'q' || lower === 'query'
  return {
    raw: rawMatch,
    key: isGenericQuery ? lower : name,
    label: isGenericQuery ? '关键词' : name,
    token: `{${name}}`
  }
}

export function parseParameterizedBookmarkUrl(
  rawUrl: string | undefined | null
): ParameterizedBookmarkTemplate | null {
  const trimmed = String(rawUrl || '').trim()
  if (!trimmed || !HTTP_URL_PREFIX_RE.test(trimmed)) {
    return null
  }
  PLACEHOLDER_TOKEN_RE.lastIndex = 0
  const placeholders: BookmarkUrlPlaceholder[] = []
  const seenKeys = new Set<string>()
  let match: RegExpExecArray | null
  while ((match = PLACEHOLDER_TOKEN_RE.exec(trimmed)) !== null) {
    const resolved = resolvePlaceholderToken(match[0], match[1])
    if (!resolved) {
      continue
    }
    if (!seenKeys.has(resolved.key)) {
      seenKeys.add(resolved.key)
      placeholders.push({
        key: resolved.key,
        label: resolved.label,
        token: resolved.token
      })
    }
  }
  if (!placeholders.length) {
    return null
  }
  return { rawUrl: trimmed, placeholders }
}

export function isParameterizedBookmarkUrl(rawUrl: string | undefined | null): boolean {
  return parseParameterizedBookmarkUrl(rawUrl) !== null
}

function getValueForPlaceholder(
  values: Record<string, string> | string,
  placeholder: BookmarkUrlPlaceholder,
  singlePlaceholder: boolean
): string {
  if (typeof values === 'string') {
    return singlePlaceholder ? values : ''
  }
  if (Object.prototype.hasOwnProperty.call(values, placeholder.key)) {
    return String(values[placeholder.key] ?? '')
  }
  const lowerKey = placeholder.key.toLowerCase()
  for (const [k, v] of Object.entries(values)) {
    if (k.toLowerCase() === lowerKey) {
      return String(v ?? '')
    }
  }
  return ''
}

export function expandParameterizedBookmarkUrl(
  rawUrl: string,
  values: Record<string, string> | string
): ExpandParameterizedUrlResult {
  const template = parseParameterizedBookmarkUrl(rawUrl)
  if (!template) {
    return { ok: false, error: '当前书签不包含动态参数占位符。' }
  }
  const single = template.placeholders.length === 1
  const resolvedValues = new Map<string, string>()
  for (const placeholder of template.placeholders) {
    const rawValue = getValueForPlaceholder(values, placeholder, single).trim()
    if (!rawValue) {
      return {
        ok: false,
        error: `请输入「${placeholder.label}」`,
        missingKey: placeholder.key
      }
    }
    if (CONTROL_CHAR_RE.test(rawValue)) {
      return {
        ok: false,
        error: '参数包含非法控制字符，请检查后重试。',
        missingKey: placeholder.key
      }
    }
    resolvedValues.set(placeholder.key, encodeURIComponent(rawValue))
  }

  PLACEHOLDER_TOKEN_RE.lastIndex = 0
  const expanded = template.rawUrl.replace(PLACEHOLDER_TOKEN_RE, (fullMatch, group) => {
    const token = resolvePlaceholderToken(fullMatch, group)
    if (!token) return fullMatch
    return resolvedValues.get(token.key) ?? fullMatch
  })

  try {
    const parsed = new URL(expanded)
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      return { ok: false, error: '仅支持打开 http 或 https 链接。' }
    }
    return { ok: true, url: parsed.toString() }
  } catch {
    return { ok: false, error: '生成的链接格式无效，请检查参数内容。' }
  }
}

export function buildParameterizedUrlSegments(
  rawUrl: string,
  values: Record<string, string> = {}
): Array<{ kind: 'static' | 'placeholder' | 'value'; text: string }> {
  const source = String(rawUrl || '').trim()
  const segments: Array<{ kind: 'static' | 'placeholder' | 'value'; text: string }> = []
  let cursor = 0
  if (HTTP_URL_PREFIX_RE.test(source)) {
    PLACEHOLDER_TOKEN_RE.lastIndex = 0
    for (const match of source.matchAll(PLACEHOLDER_TOKEN_RE)) {
      const token = resolvePlaceholderToken(match[0], match[1])
      if (!token) continue
      if (match.index > cursor) segments.push({ kind: 'static', text: source.slice(cursor, match.index) })
      const value = getValueForPlaceholder(values, token, false).trim()
      segments.push(value ? { kind: 'value', text: encodeURIComponent(value) } : { kind: 'placeholder', text: token.token })
      cursor = match.index + match[0].length
    }
  }
  if (cursor < source.length) segments.push({ kind: 'static', text: source.slice(cursor) })
  return segments
}

export function formatParameterizedUrlPreview(rawUrl: string, values: Record<string, string> = {}): string {
  return buildParameterizedUrlSegments(rawUrl, values).map(segment => segment.text).join('')
}

function getHostnamePrimaryLabel(rawUrl: string): string {
  try {
    const probe = rawUrl.replace(PLACEHOLDER_TOKEN_RE, 'placeholder')
    const host = new URL(probe).hostname.toLowerCase().replace(/^www\./, '')
    return host.split('.')[0] || ''
  } catch {
    return ''
  }
}

export function resolveFastPathQuicklinkMatch(
  rawQuery: string,
  bookmarks: readonly FastPathQuicklinkBookmark[]
): FastPathQuicklinkMatch | null {
  const trimmed = String(rawQuery || '').trim()
  if (!trimmed || trimmed.startsWith('!') || trimmed.startsWith('-')) {
    return null
  }
  if (STRUCTURED_QUERY_OPERATOR_RE.test(trimmed)) {
    return null
  }
  const splitMatch = trimmed.match(/^([^\s:]+)\s+(.+)$/)
  if (!splitMatch) {
    return null
  }
  const prefix = foldSearchDiacritics(splitMatch[1].trim()).toLowerCase()
  const argument = splitMatch[2].trim()
  if (!prefix || !argument) {
    return null
  }

  let best: {
    bookmark: FastPathQuicklinkBookmark
    template: ParameterizedBookmarkTemplate
    score: number
    titleLen: number
  } | null = null

  for (const bookmark of bookmarks) {
    const template = parseParameterizedBookmarkUrl(bookmark.url)
    if (!template || template.placeholders.length !== 1) {
      continue
    }
    const title = String(bookmark.title || '').trim()
    const normalizedTitle = foldSearchDiacritics(title).toLowerCase()
    const tokens = normalizedTitle.split(/[\s\-_/·:：|]+/).filter(Boolean)
    const firstToken = tokens[0] || ''
    const hostLabel = getHostnamePrimaryLabel(template.rawUrl)
    let score = 0
    if (normalizedTitle === prefix) {
      score = 300
    } else if (firstToken && firstToken === prefix) {
      score = 220
    } else if (hostLabel && hostLabel === prefix) {
      score = 180
    } else {
      const tokenInitials = tokens.length >= 2 ? tokens.map((token) => token[0]).join('') : ''
      const words = getTitleWords(title)
      const wordInitials = words.length >= 2 ? words.map((word) => word[0]).join('') : ''
      const allowTwoLetterAcronym =
        prefix.length >= 2 && (prefix.length > 2 || !TWO_LETTER_ACRONYM_STOPWORDS.has(prefix))
      if (allowTwoLetterAcronym && tokenInitials && tokenInitials === prefix) {
        score = 150
      } else if (allowTwoLetterAcronym && wordInitials && wordInitials === prefix) {
        score = 140
      } else if (prefix.length >= 2 && normalizedTitle.startsWith(prefix)) {
        score = 120
      } else if (prefix.length >= 3 && words.length >= 2) {
        const abbr = findTitleAbbreviation(words, prefix)
        if (abbr) {
          score = Math.max(60, 100 - Math.round(abbr.cost * 5))
        }
      }
    }
    if (!score) {
      continue
    }
    if (
      !best ||
      score > best.score ||
      (score === best.score && normalizedTitle.length < best.titleLen)
    ) {
      best = { bookmark, template, score, titleLen: normalizedTitle.length }
    }
  }

  if (!best) {
    return null
  }
  const expanded = expandParameterizedBookmarkUrl(best.template.rawUrl, argument)
  if (!expanded.ok) {
    return null
  }
  return {
    bookmarkId: String(best.bookmark.id),
    title: String(best.bookmark.title || '').trim() || best.template.rawUrl,
    rawUrl: best.template.rawUrl,
    placeholder: best.template.placeholders[0],
    argument,
    expandedUrl: expanded.url
  }
}
