import { assessSensitiveExternalUrl } from './sensitive-url.js'
import { getLocalStorage, setLocalStorage, withLocalStorageTransaction } from './storage.js'

export const RSS_FEEDS_STORAGE_KEY = 'curatorNewtabRssFeeds'
export const RSS_CACHE_STORAGE_KEY = 'curatorNewtabRssCache'
export const MAX_RSS_FEEDS = 12
export const MAX_RSS_ITEMS_PER_FEED = 20
export const MAX_RSS_READ_IDS = 500
export const MAX_RSS_AUTO_COLLECTED_IDS = 600
export const MAX_RSS_KEYWORD_FILTER_LENGTH = 160
export const DEFAULT_RSS_REFRESH_MINUTES = 30
export const MIN_RSS_REFRESH_MINUTES = 10
export const MAX_RSS_REFRESH_MINUTES = 240
export const MAX_RSS_RESPONSE_BYTES = 1_500_000
const DEFAULT_RSS_TIMEOUT_MS = 12000
const MAX_FEED_TITLE_LENGTH = 80
const MAX_ITEM_TITLE_LENGTH = 160
const MAX_ITEM_SUMMARY_LENGTH = 220
const MAX_RAW_FEED_SCAN_LIMIT = 48
const MAX_RAW_READ_ID_SCAN_LIMIT = 1000
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g

export interface RssFeedSubscription {
  id: string
  url: string
  title: string
  siteUrl: string
  addedAt: number
  hasCustomTitle?: boolean
  autoCaptureToInbox?: boolean
  keywordFilter?: string
  autoAddToReadLater?: boolean
}

export interface RssFeedsState {
  version: 1
  updatedAt: number
  refreshMinutes: number
  feeds: RssFeedSubscription[]
  readItemIds: string[]
  autoCollectedItemIds?: string[]
}

export interface RssFeedItem {
  id: string
  feedId: string
  feedTitle: string
  title: string
  url: string
  summary: string
  publishedAt: number
}

export interface RssFeedCacheEntry {
  feedId: string
  feedTitle: string
  siteUrl: string
  fetchedAt: number
  items: RssFeedItem[]
  error: string
  etag?: string
  lastModified?: string
  retryAfterAt?: number
}

export interface RssFeedCacheState {
  version: 1
  entries: Record<string, RssFeedCacheEntry>
}

export interface RssFeedPreset {
  id: string
  title: string
  url: string
  siteUrl: string
  category: string
}

export const RSS_FEED_PRESETS: readonly RssFeedPreset[] = [
  {
    id: 'preset-hn',
    title: 'Hacker News',
    url: 'https://hnrss.org/frontpage',
    siteUrl: 'https://news.ycombinator.com',
    category: '科技'
  },
  {
    id: 'preset-ruanyifeng',
    title: '阮一峰的网络日志',
    url: 'https://www.ruanyifeng.com/blog/atom.xml',
    siteUrl: 'https://www.ruanyifeng.com/blog/',
    category: '开发'
  },
  {
    id: 'preset-v2ex',
    title: 'V2EX 技术',
    url: 'https://www.v2ex.com/feed/tab/tech.xml',
    siteUrl: 'https://www.v2ex.com/?tab=tech',
    category: '社区'
  },
  {
    id: 'preset-webdev',
    title: 'web.dev',
    url: 'https://web.dev/feed.xml',
    siteUrl: 'https://web.dev/',
    category: '前端'
  },
  {
    id: 'preset-github-blog',
    title: 'GitHub Blog',
    url: 'https://github.blog/feed/',
    siteUrl: 'https://github.blog/',
    category: '工程'
  },
  {
    id: 'preset-lobsters',
    title: 'Lobste.rs',
    url: 'https://lobste.rs/rss',
    siteUrl: 'https://lobste.rs/',
    category: '科技'
  }
]

export type RssFeedUrlValidation =
  | {
      ok: true
      normalizedUrl: string
      originPattern: string
      hostname: string
    }
  | {
      ok: false
      error: string
    }

export interface ParsedRssFeedDocument {
  format: 'rss' | 'atom' | 'json'
  title: string
  siteUrl: string
  items: Array<{
    id: string
    title: string
    url: string
    summary: string
    publishedAt: number
  }>
}

export interface RssFeedFetchSuccess {
  ok: true
  notModified?: false
  document: ParsedRssFeedDocument
  etag?: string
  lastModified?: string
  discoveredFeedUrl?: string
}

export interface RssFeedFetchNotModified {
  ok: true
  notModified: true
  document?: undefined
  etag?: string
  lastModified?: string
}

export interface RssFeedFetchFailure {
  ok: false
  error: string
  aborted?: boolean
  status?: number
  retryAfterMs?: number
}

export type RssFeedFetchResult =
  | RssFeedFetchSuccess
  | RssFeedFetchNotModified
  | RssFeedFetchFailure

export interface FetchRssFeedOptions {
  fetchImpl?: typeof fetch
  timeoutMs?: number
  signal?: AbortSignal
  checkOriginPermission?: (originPattern: string) => Promise<boolean> | boolean
  etag?: string
  lastModified?: string
  discoverFromHtml?: boolean
}

export interface DiscoveredRssFeedLink {
  url: string
  title: string
  type: string
}

const MAX_RSS_RETRY_AFTER_MS = 24 * 60 * 60 * 1000
const DISCOVERABLE_FEED_MIME_PATTERN = /\bapplication\/(?:rss\+xml|atom\+xml|feed\+json)\b/i

/** Parse HTTP Retry-After header (seconds or HTTP-date), bounded to [1s, 24h]. */
export function parseRssRetryAfterMs(headerValue: string | null | undefined, now = Date.now()): number | undefined {
  const raw = String(headerValue || '').trim()
  if (!raw) return undefined
  if (/^\d+$/.test(raw)) {
    const seconds = Number(raw)
    if (!Number.isFinite(seconds) || seconds <= 0) return undefined
    return Math.min(MAX_RSS_RETRY_AFTER_MS, Math.max(1000, seconds * 1000))
  }
  const parsedMs = Date.parse(raw)
  if (!Number.isFinite(parsedMs)) return undefined
  const delta = parsedMs - now
  if (delta <= 0) return undefined
  return Math.min(MAX_RSS_RETRY_AFTER_MS, Math.max(1000, delta))
}

/** Miniflux / NetNewsWire style HTML <link rel="alternate"> RSS/Atom/JSON Feed auto-discovery. */
export function discoverRssFeedUrlsFromHtml(html: string, baseUrl: string): DiscoveredRssFeedLink[] {
  const source = String(html || '').slice(0, 128 * 1024)
  if (!source || !/<link\b/i.test(source)) return []

  const results: DiscoveredRssFeedLink[] = []
  const seen = new Set<string>()
  const linkTagPattern = /<link\b([^>]*?)\/?>/gi
  let match: RegExpExecArray | null

  while ((match = linkTagPattern.exec(source)) !== null) {
    const attrs = match[1] || ''
    const rel = readHtmlAttribute(attrs, 'rel').toLowerCase()
    if (!rel.split(/\s+/).includes('alternate')) continue
    const type = readHtmlAttribute(attrs, 'type').toLowerCase()
    if (!DISCOVERABLE_FEED_MIME_PATTERN.test(type)) continue
    const rawHref = readHtmlAttribute(attrs, 'href')
    if (!rawHref) continue
    let resolved = ''
    try {
      resolved = new URL(rawHref, baseUrl).toString()
    } catch {
      continue
    }
    const validated = validateRssFeedUrl(resolved)
    if (!validated.ok) continue
    const key = validated.normalizedUrl.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    results.push({
      url: validated.normalizedUrl,
      title: cleanText(readHtmlAttribute(attrs, 'title'), MAX_FEED_TITLE_LENGTH),
      type
    })
    if (results.length >= 6) break
  }

  return results
}

function readHtmlAttribute(attrs: string, name: string): string {
  const pattern = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + '`' + `]+))`, 'i')
  const matched = pattern.exec(attrs)
  return (matched?.[1] ?? matched?.[2] ?? matched?.[3] ?? '').trim()
}

function cleanText(raw: unknown, maxLength: number): string {
  return String(raw || '')
    .replace(CONTROL_CHAR_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
}

function fnv1aHash(input: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

export function buildRssFeedId(normalizedUrl: string): string {
  return `rss_${fnv1aHash(normalizedUrl.toLowerCase())}`
}

export function buildRssItemId(feedId: string, itemUrlOrKey: string): string {
  return `${feedId}:${fnv1aHash(itemUrlOrKey)}`
}

function isBlockedNetworkReason(reason: string): boolean {
  return (
    reason === 'invalid-url' ||
    reason === 'unsupported-scheme' ||
    reason === 'local-network' ||
    reason === 'capability-action'
  )
}

export function validateRssFeedUrl(rawUrl: unknown): RssFeedUrlValidation {
  const trimmed = String(rawUrl || '').replace(CONTROL_CHAR_PATTERN, '').trim()
  if (!trimmed) {
    return { ok: false, error: '请输入 RSS / Atom 订阅地址。' }
  }

  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    return { ok: false, error: '订阅地址格式无效，请检查后重试。' }
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: '仅支持 HTTP 或 HTTPS 协议的订阅地址。' }
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: '不支持包含账号或密码凭据的订阅地址。' }
  }

  const sensitivity = assessSensitiveExternalUrl(parsed.toString())
  if (sensitivity.sensitive && isBlockedNetworkReason(sensitivity.reason)) {
    if (sensitivity.reason === 'local-network') {
      return { ok: false, error: '不支持本机或内网地址作为订阅源。' }
    }
    return { ok: false, error: '该订阅地址包含敏感参数或不被允许的协议。' }
  }

  parsed.hash = ''
  const normalizedUrl = parsed.toString()
  return {
    ok: true,
    normalizedUrl,
    originPattern: `${parsed.origin}/*`,
    hostname: parsed.hostname.toLowerCase()
  }
}

function normalizePublicHttpUrl(rawUrl: unknown, baseUrl?: string): string {
  const trimmed = String(rawUrl || '').replace(CONTROL_CHAR_PATTERN, '').trim()
  if (!trimmed || trimmed.includes('<') || trimmed.includes('>')) {
    return ''
  }
  let parsed: URL
  try {
    parsed = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed)
  } catch {
    return ''
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return ''
  }
  if (parsed.username || parsed.password) {
    return ''
  }
  const sensitivity = assessSensitiveExternalUrl(parsed.toString())
  if (sensitivity.sensitive && (sensitivity.reason === 'local-network' || sensitivity.reason === 'unsupported-scheme' || sensitivity.reason === 'invalid-url')) {
    return ''
  }
  return parsed.toString()
}

const NAMED_XML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  copy: '©',
  middot: '·'
}

export function decodeXmlEntities(rawText: string): string {
  if (!rawText || !rawText.includes('&')) {
    return rawText
  }
  return rawText.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z]{2,10});/g, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const codePoint = Number.parseInt(entity.slice(2), 16)
      if (Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff && (codePoint < 0xd800 || codePoint > 0xdfff)) {
        return String.fromCodePoint(codePoint)
      }
      return ''
    }
    if (entity.startsWith('#')) {
      const codePoint = Number.parseInt(entity.slice(1), 10)
      if (Number.isInteger(codePoint) && codePoint > 0 && codePoint <= 0x10ffff && (codePoint < 0xd800 || codePoint > 0xdfff)) {
        return String.fromCodePoint(codePoint)
      }
      return ''
    }
    const lower = entity.toLowerCase()
    return lower in NAMED_XML_ENTITIES ? NAMED_XML_ENTITIES[lower] : match
  })
}

function stripHtmlMarkup(rawHtml: string): string {
  if (!rawHtml) {
    return ''
  }
  const decodedFirst = decodeXmlEntities(rawHtml)
  const withoutBlocks = decodedFirst
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
  let output = ''
  let insideTag = false
  for (let index = 0; index < withoutBlocks.length; index += 1) {
    const char = withoutBlocks[index]
    if (char === '<') {
      insideTag = true
      output += ' '
      continue
    }
    if (char === '>') {
      insideTag = false
      continue
    }
    if (!insideTag) {
      output += char
    }
  }
  return decodeXmlEntities(output)
}

function unwrapCdata(rawValue: string): string {
  const trimmed = rawValue.trim()
  if (trimmed.startsWith('<![CDATA[') && trimmed.endsWith(']]>')) {
    return trimmed.slice(9, -3)
  }
  return trimmed.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
}

function extractXmlBlocks(xml: string, tagName: string, limit: number): string[] {
  const blocks: string[] = []
  const escapedName = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const openPattern = new RegExp(
    `<(?:[a-zA-Z0-9_-]+:)?${escapedName}(?:\\s+(?:[^>"'/]|\\/(?!>)|"[^"]*"|'[^']*')*)?\\s*(\\/?)>`,
    'gi'
  )
  const closePattern = new RegExp(`</(?:[a-zA-Z0-9_-]+:)?${escapedName}\\s*>`, 'gi')

  let searchStart = 0
  while (blocks.length < limit) {
    openPattern.lastIndex = searchStart
    const openMatch = openPattern.exec(xml)
    if (!openMatch) {
      break
    }
    const contentStart = openMatch.index + openMatch[0].length
    if (openMatch[1] === '/') {
      searchStart = contentStart
      continue
    }
    closePattern.lastIndex = contentStart
    const closeMatch = closePattern.exec(xml)
    if (!closeMatch) {
      break
    }
    blocks.push(xml.slice(contentStart, closeMatch.index))
    searchStart = closeMatch.index + closeMatch[0].length
  }
  return blocks
}

function extractFirstTagValue(block: string, tagNames: string[]): string {
  for (const tagName of tagNames) {
    const escapedName = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const openPattern = new RegExp(
      `<${escapedName}(?:\\s+(?:[^>"'/]|\\/(?!>)|"[^"]*"|'[^']*')*)?\\s*(\\/?)>`,
      'gi'
    )
    const closePattern = new RegExp(`</${escapedName}\\s*>`, 'gi')

    let searchStart = 0
    while (searchStart < block.length) {
      openPattern.lastIndex = searchStart
      const openMatch = openPattern.exec(block)
      if (!openMatch) {
        break
      }
      const contentStart = openMatch.index + openMatch[0].length
      if (openMatch[1] === '/') {
        searchStart = contentStart
        continue
      }
      closePattern.lastIndex = contentStart
      const closeMatch = closePattern.exec(block)
      if (!closeMatch) {
        break
      }
      const rawContent = block.slice(contentStart, closeMatch.index)
      const unwrapped = unwrapCdata(rawContent)
      if (unwrapped.trim()) {
        return unwrapped
      }
      searchStart = closeMatch.index + closeMatch[0].length
    }
  }
  return ''
}

function parseXmlAttributes(attrText: string): Record<string, string> {
  const attributes: Record<string, string> = {}
  const attrPattern = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let match = attrPattern.exec(attrText)
  while (match) {
    const key = match[1].toLowerCase()
    const value = decodeXmlEntities(match[2] ?? match[3] ?? '')
    attributes[key] = value
    match = attrPattern.exec(attrText)
  }
  return attributes
}

function extractAtomLinkHref(block: string, baseUrl: string): string {
  const linkTagPattern = /<(?:[a-zA-Z0-9_-]+:)?link\b([^>]*?)\/?>/gi
  let fallbackUrl = ''
  let match = linkTagPattern.exec(block)
  while (match) {
    const attrs = parseXmlAttributes(match[1] || '')
    const href = normalizePublicHttpUrl(attrs.href || '', baseUrl)
    if (href) {
      const rel = (attrs.rel || '').trim().toLowerCase()
      if (!rel || rel === 'alternate') {
        return href
      }
      if (!fallbackUrl && rel !== 'self' && rel !== 'edit' && rel !== 'replies' && rel !== 'hub') {
        fallbackUrl = href
      }
    }
    match = linkTagPattern.exec(block)
  }
  return fallbackUrl
}

function parsePublishedTimestamp(rawDate: unknown): number {
  const text = String(rawDate || '').trim()
  if (!text) {
    return 0
  }
  const parsed = Date.parse(text)
  if (!Number.isFinite(parsed) || parsed < 0) {
    return 0
  }
  const maxAllowed = Date.now() + 365 * 24 * 60 * 60 * 1000
  return parsed > maxAllowed ? 0 : Math.round(parsed)
}

function parseJsonFeedDocument(rawText: string, feedUrl: string): ParsedRssFeedDocument | null {
  const trimmed = rawText.trim()
  if (!trimmed.startsWith('{')) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { items?: unknown }).items)) {
    return null
  }
  const feedObj = parsed as {
    title?: unknown
    home_page_url?: unknown
    items: unknown[]
  }
  const fallbackHost = new URL(feedUrl).hostname.replace(/^www\./, '')
  const title = cleanText(decodeXmlEntities(String(feedObj.title || '')), MAX_FEED_TITLE_LENGTH) || fallbackHost
  const siteUrl = normalizePublicHttpUrl(feedObj.home_page_url, feedUrl) || new URL(feedUrl).origin
  const feedId = buildRssFeedId(feedUrl)
  const seenKeys = new Set<string>()
  const items: ParsedRssFeedDocument['items'] = []

  for (const rawEntry of feedObj.items.slice(0, MAX_RSS_ITEMS_PER_FEED * 2)) {
    if (!rawEntry || typeof rawEntry !== 'object') {
      continue
    }
    const entry = rawEntry as {
      id?: unknown
      url?: unknown
      external_url?: unknown
      title?: unknown
      summary?: unknown
      content_text?: unknown
      content_html?: unknown
      date_published?: unknown
      date_modified?: unknown
    }
    const url = normalizePublicHttpUrl(entry.url || entry.external_url, siteUrl)
    if (!url) {
      continue
    }
    const dedupeKey = url.toLowerCase()
    if (seenKeys.has(dedupeKey)) {
      continue
    }
    seenKeys.add(dedupeKey)
    const itemTitle = cleanText(decodeXmlEntities(String(entry.title || '')), MAX_ITEM_TITLE_LENGTH) || url
    const rawSummary = entry.summary || entry.content_text || stripHtmlMarkup(String(entry.content_html || ''))
    const summary = cleanText(rawSummary, MAX_ITEM_SUMMARY_LENGTH)
    const publishedAt = parsePublishedTimestamp(entry.date_published || entry.date_modified)
    const itemId = buildRssItemId(feedId, String(entry.id || url))
    items.push({ id: itemId, title: itemTitle, url, summary, publishedAt })
    if (items.length >= MAX_RSS_ITEMS_PER_FEED) {
      break
    }
  }

  items.sort((left, right) => right.publishedAt - left.publishedAt)
  return { format: 'json', title, siteUrl, items }
}

export function parseRssOrAtomFeed(rawText: string, feedUrl: string): ParsedRssFeedDocument | null {
  const validated = validateRssFeedUrl(feedUrl)
  if (!validated.ok) {
    return null
  }
  const bounded = String(rawText || '').slice(0, MAX_RSS_RESPONSE_BYTES)
  if (!bounded.trim()) {
    return null
  }

  const jsonResult = parseJsonFeedDocument(bounded, validated.normalizedUrl)
  if (jsonResult) {
    return jsonResult
  }

  const feedId = buildRssFeedId(validated.normalizedUrl)
  const fallbackHost = validated.hostname.replace(/^www\./, '')
  const isAtom = /<(?:[a-zA-Z0-9_-]+:)?feed(?:\s|>)/i.test(bounded) && /<(?:[a-zA-Z0-9_-]+:)?entry(?:\s|>)/i.test(bounded)
  const isRss = /<(?:[a-zA-Z0-9_-]+:)?item(?:\s|>)/i.test(bounded)
  if (!isAtom && !isRss) {
    const emptyAtom = /<(?:[a-zA-Z0-9_-]+:)?feed(?:\s|>)/i.test(bounded)
    const emptyRss = /<(?:[a-zA-Z0-9_-]+:)?(?:rss|channel)(?:\s|>)/i.test(bounded)
    if (!emptyAtom && !emptyRss) {
      return null
    }
    const headerTitle = cleanText(stripHtmlMarkup(extractFirstTagValue(bounded, ['title'])), MAX_FEED_TITLE_LENGTH) || fallbackHost
    const siteUrl = emptyAtom
      ? extractAtomLinkHref(bounded, validated.normalizedUrl) || new URL(validated.normalizedUrl).origin
      : normalizePublicHttpUrl(decodeXmlEntities(extractFirstTagValue(bounded, ['link'])), validated.normalizedUrl) || new URL(validated.normalizedUrl).origin
    return {
      format: emptyAtom ? 'atom' : 'rss',
      title: headerTitle,
      siteUrl,
      items: []
    }
  }

  const format: 'atom' | 'rss' = isAtom ? 'atom' : 'rss'
  const firstEntryIndex = bounded.search(isAtom ? /<(?:[a-zA-Z0-9_-]+:)?entry(?:\s|>)/i : /<(?:[a-zA-Z0-9_-]+:)?item(?:\s|>)/i)
  const headerChunk = firstEntryIndex > 0 ? bounded.slice(0, firstEntryIndex) : bounded.slice(0, 4096)
  const feedTitle = cleanText(stripHtmlMarkup(extractFirstTagValue(headerChunk, ['title'])), MAX_FEED_TITLE_LENGTH) || fallbackHost
  const siteUrl = isAtom
    ? extractAtomLinkHref(headerChunk, validated.normalizedUrl) || new URL(validated.normalizedUrl).origin
    : normalizePublicHttpUrl(decodeXmlEntities(extractFirstTagValue(headerChunk, ['link'])), validated.normalizedUrl) || new URL(validated.normalizedUrl).origin

  const blocks = extractXmlBlocks(bounded, isAtom ? 'entry' : 'item', MAX_RSS_ITEMS_PER_FEED * 2)
  const seenKeys = new Set<string>()
  const items: ParsedRssFeedDocument['items'] = []

  for (const block of blocks) {
    const rawLink = isAtom
      ? extractAtomLinkHref(block, siteUrl)
      : normalizePublicHttpUrl(decodeXmlEntities(extractFirstTagValue(block, ['link'])), siteUrl) ||
        extractAtomLinkHref(block, siteUrl)
    if (!rawLink) {
      continue
    }
    const dedupeKey = rawLink.toLowerCase()
    if (seenKeys.has(dedupeKey)) {
      continue
    }
    seenKeys.add(dedupeKey)

    const rawTitle = extractFirstTagValue(block, ['title'])
    const itemTitle = cleanText(stripHtmlMarkup(rawTitle), MAX_ITEM_TITLE_LENGTH) || rawLink
    const rawSummary = extractFirstTagValue(
      block,
      isAtom ? ['summary', 'content'] : ['description', 'content:encoded', 'summary']
    )
    const summary = cleanText(stripHtmlMarkup(rawSummary), MAX_ITEM_SUMMARY_LENGTH)
    const rawDate = extractFirstTagValue(
      block,
      isAtom ? ['published', 'updated'] : ['pubDate', 'dc:date', 'date', 'published', 'updated']
    )
    const publishedAt = parsePublishedTimestamp(rawDate)
    const rawGuid = extractFirstTagValue(block, isAtom ? ['id'] : ['guid'])
    const itemId = buildRssItemId(feedId, cleanText(rawGuid, 240) || rawLink)

    items.push({
      id: itemId,
      title: itemTitle,
      url: rawLink,
      summary,
      publishedAt
    })
    if (items.length >= MAX_RSS_ITEMS_PER_FEED) {
      break
    }
  }

  items.sort((left, right) => right.publishedAt - left.publishedAt)
  return { format, title: feedTitle, siteUrl, items }
}

export function createDefaultRssFeedsState(now = 0): RssFeedsState {
  return {
    version: 1,
    updatedAt: now,
    refreshMinutes: DEFAULT_RSS_REFRESH_MINUTES,
    feeds: [],
    readItemIds: []
  }
}

export function normalizeRssFeedsState(raw: unknown): RssFeedsState {
  if (!raw || typeof raw !== 'object') {
    return createDefaultRssFeedsState(0)
  }
  const candidate = raw as Partial<RssFeedsState>
  const rawUpdatedAt = Number(candidate.updatedAt)
  const updatedAt = Number.isFinite(rawUpdatedAt) && rawUpdatedAt > 0 ? Math.round(rawUpdatedAt) : 0
  const rawRefresh = Number(candidate.refreshMinutes)
  const refreshMinutes = Number.isFinite(rawRefresh)
    ? Math.max(MIN_RSS_REFRESH_MINUTES, Math.min(MAX_RSS_REFRESH_MINUTES, Math.round(rawRefresh)))
    : DEFAULT_RSS_REFRESH_MINUTES

  const feeds: RssFeedSubscription[] = []
  const seenFeedIds = new Set<string>()
  if (Array.isArray(candidate.feeds)) {
    for (const rawFeed of candidate.feeds.slice(0, MAX_RAW_FEED_SCAN_LIMIT)) {
      if (!rawFeed || typeof rawFeed !== 'object') {
        continue
      }
      const entry = rawFeed as Partial<RssFeedSubscription>
      const validated = validateRssFeedUrl(entry.url)
      if (!validated.ok) {
        continue
      }
      const id = buildRssFeedId(validated.normalizedUrl)
      if (seenFeedIds.has(id)) {
        continue
      }
      seenFeedIds.add(id)
      const defaultHostTitle = validated.hostname.replace(/^www\./, '')
      const cleanedTitle = cleanText(entry.title, MAX_FEED_TITLE_LENGTH)
      const title = cleanedTitle || defaultHostTitle
      const hasCustomTitle =
        typeof entry.hasCustomTitle === 'boolean'
          ? entry.hasCustomTitle
          : Boolean(cleanedTitle && cleanedTitle.toLowerCase() !== defaultHostTitle.toLowerCase())
      const siteUrl = normalizePublicHttpUrl(entry.siteUrl) || new URL(validated.normalizedUrl).origin
      const addedAt = Number.isFinite(Number(entry.addedAt)) && Number(entry.addedAt) > 0
        ? Math.round(Number(entry.addedAt))
        : 0
      const autoCaptureToInbox = (rawFeed as Partial<RssFeedSubscription>).autoCaptureToInbox === true
      const keywordFilter = cleanText(
        (rawFeed as Partial<RssFeedSubscription>).keywordFilter,
        MAX_RSS_KEYWORD_FILTER_LENGTH
      )
      const autoAddToReadLater = (rawFeed as Partial<RssFeedSubscription>).autoAddToReadLater === true
      feeds.push({
        id,
        url: validated.normalizedUrl,
        title,
        siteUrl,
        addedAt,
        hasCustomTitle,
        ...(autoCaptureToInbox ? { autoCaptureToInbox: true } : null),
        ...(keywordFilter ? { keywordFilter } : null),
        ...(autoAddToReadLater ? { autoAddToReadLater: true } : null)
      })
      if (feeds.length >= MAX_RSS_FEEDS) {
        break
      }
    }
  }

  const readItemIds: string[] = []
  const seenReadIds = new Set<string>()
  if (Array.isArray(candidate.readItemIds)) {
    for (const rawReadId of candidate.readItemIds.slice(0, MAX_RAW_READ_ID_SCAN_LIMIT)) {
      const id = cleanText(rawReadId, 96)
      if (!id || seenReadIds.has(id)) {
        continue
      }
      seenReadIds.add(id)
      readItemIds.push(id)
      if (readItemIds.length >= MAX_RSS_READ_IDS) {
        break
      }
    }
  }

  const autoCollectedItemIds: string[] = []
  const seenCollectedIds = new Set<string>()
  if (Array.isArray(candidate.autoCollectedItemIds)) {
    for (const rawCollectedId of candidate.autoCollectedItemIds.slice(0, MAX_RAW_READ_ID_SCAN_LIMIT)) {
      const id = cleanText(rawCollectedId, 96)
      if (!id || seenCollectedIds.has(id)) {
        continue
      }
      seenCollectedIds.add(id)
      autoCollectedItemIds.push(id)
      if (autoCollectedItemIds.length >= MAX_RSS_AUTO_COLLECTED_IDS) {
        break
      }
    }
  }

  return {
    version: 1,
    updatedAt,
    refreshMinutes,
    feeds,
    readItemIds,
    ...(autoCollectedItemIds.length > 0 ? { autoCollectedItemIds } : null)
  }
}

export function normalizeRssCacheState(raw: unknown): RssFeedCacheState {
  const entries: Record<string, RssFeedCacheEntry> = {}
  if (!raw || typeof raw !== 'object') {
    return { version: 1, entries }
  }
  const rawEntries = (raw as { entries?: unknown }).entries
  if (!rawEntries || typeof rawEntries !== 'object') {
    return { version: 1, entries }
  }

  const keys = Object.keys(rawEntries as Record<string, unknown>).slice(0, MAX_RSS_FEEDS * 2)
  for (const key of keys) {
    const rawEntry = (rawEntries as Record<string, unknown>)[key]
    if (!rawEntry || typeof rawEntry !== 'object') {
      continue
    }
    const candidate = rawEntry as Partial<RssFeedCacheEntry>
    const feedId = cleanText(candidate.feedId || key, 64)
    if (!feedId) {
      continue
    }
    const feedTitle = cleanText(candidate.feedTitle, MAX_FEED_TITLE_LENGTH)
    const siteUrl = normalizePublicHttpUrl(candidate.siteUrl)
    const fetchedAt = Number.isFinite(Number(candidate.fetchedAt)) && Number(candidate.fetchedAt) > 0
      ? Math.round(Number(candidate.fetchedAt))
      : 0
    const error = cleanText(candidate.error, 180)
    const items: RssFeedItem[] = []
    if (Array.isArray(candidate.items)) {
      for (const rawItem of candidate.items.slice(0, MAX_RSS_ITEMS_PER_FEED)) {
        if (!rawItem || typeof rawItem !== 'object') {
          continue
        }
        const itemObj = rawItem as Partial<RssFeedItem>
        const url = normalizePublicHttpUrl(itemObj.url)
        if (!url) {
          continue
        }
        const id = cleanText(itemObj.id, 96) || buildRssItemId(feedId, url)
        const title = cleanText(itemObj.title, MAX_ITEM_TITLE_LENGTH) || url
        const summary = cleanText(itemObj.summary, MAX_ITEM_SUMMARY_LENGTH)
        const publishedAt = Number.isFinite(Number(itemObj.publishedAt)) && Number(itemObj.publishedAt) > 0
          ? Math.round(Number(itemObj.publishedAt))
          : 0
        items.push({
          id,
          feedId,
          feedTitle: cleanText(itemObj.feedTitle, MAX_FEED_TITLE_LENGTH) || feedTitle,
          title,
          url,
          summary,
          publishedAt
        })
      }
    }
    const etag = cleanText(candidate.etag, 240)
    const lastModified = cleanText(candidate.lastModified, 120)
    const rawRetryAfterAt = Number(candidate.retryAfterAt)
    const retryAfterAt = Number.isFinite(rawRetryAfterAt) && rawRetryAfterAt > 0
      ? Math.round(rawRetryAfterAt)
      : undefined
    entries[feedId] = {
      feedId,
      feedTitle,
      siteUrl,
      fetchedAt,
      items,
      error,
      ...(etag ? { etag } : null),
      ...(lastModified ? { lastModified } : null),
      ...(retryAfterAt ? { retryAfterAt } : null)
    }
  }

  return { version: 1, entries }
}

function nextMonotonicTimestamp(previous: number, now = Date.now()): number {
  return Math.max(Math.round(now), Math.round(previous) + 1)
}

export function addRssFeedSubscription(
  state: RssFeedsState,
  input: { url: string; title?: string; siteUrl?: string },
  now = Date.now()
):
  | { ok: true; state: RssFeedsState; feed: RssFeedSubscription; duplicate: boolean }
  | { ok: false; error: string } {
  const validated = validateRssFeedUrl(input.url)
  if (!('normalizedUrl' in validated)) {
    return { ok: false, error: validated.error }
  }
  const id = buildRssFeedId(validated.normalizedUrl)
  const existing = state.feeds.find((feed) => feed.id === id)
  if (existing) {
    const updatedTitle = cleanText(input.title, MAX_FEED_TITLE_LENGTH)
    const updatedSiteUrl = normalizePublicHttpUrl(input.siteUrl)
    const nextFeed: RssFeedSubscription = {
      ...existing,
      title: updatedTitle || existing.title,
      siteUrl: updatedSiteUrl || existing.siteUrl,
      hasCustomTitle: updatedTitle ? true : existing.hasCustomTitle
    }
    const nextFeeds = state.feeds.map((feed) => (feed.id === id ? nextFeed : feed))
    return {
      ok: true,
      duplicate: true,
      feed: nextFeed,
      state: {
        ...state,
        updatedAt: nextMonotonicTimestamp(state.updatedAt, now),
        feeds: nextFeeds
      }
    }
  }

  if (state.feeds.length >= MAX_RSS_FEEDS) {
    return { ok: false, error: `最多支持订阅 ${MAX_RSS_FEEDS} 个 RSS 源，请先移除不常看的订阅。` }
  }

  const providedTitle = cleanText(input.title, MAX_FEED_TITLE_LENGTH)
  const feed: RssFeedSubscription = {
    id,
    url: validated.normalizedUrl,
    title: providedTitle || validated.hostname.replace(/^www\./, ''),
    siteUrl: normalizePublicHttpUrl(input.siteUrl) || new URL(validated.normalizedUrl).origin,
    addedAt: Math.round(now),
    hasCustomTitle: Boolean(providedTitle)
  }
  return {
    ok: true,
    duplicate: false,
    feed,
    state: {
      ...state,
      updatedAt: nextMonotonicTimestamp(state.updatedAt, now),
      feeds: [...state.feeds, feed]
    }
  }
}

export function parseRssKeywordFilter(rawFilter: string | undefined): string[] {
  return String(rawFilter || '')
    .split(/[,，;；\n]+/)
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean)
}

export function matchesRssKeywordFilter(
  item: Pick<RssFeedItem, 'title' | 'summary'>,
  keywordFilter?: string
): boolean {
  const keywords = parseRssKeywordFilter(keywordFilter)
  if (keywords.length === 0) {
    return true
  }
  const haystack = `${String(item.title || '')} ${String(item.summary || '')}`.toLowerCase()
  return keywords.some((keyword) => haystack.includes(keyword))
}

export function updateRssFeedAutomation(
  state: RssFeedsState,
  feedId: string,
  patch: {
    autoCaptureToInbox?: boolean
    keywordFilter?: string
    autoAddToReadLater?: boolean
  },
  now = Date.now()
): { state: RssFeedsState; changed: boolean; feed: RssFeedSubscription | null } {
  const existing = state.feeds.find((feed) => feed.id === feedId)
  if (!existing) {
    return { state, changed: false, feed: null }
  }
  const nextAutoCapture =
    patch.autoCaptureToInbox !== undefined
      ? Boolean(patch.autoCaptureToInbox)
      : Boolean(existing.autoCaptureToInbox)
  const nextKeywordFilter =
    patch.keywordFilter !== undefined
      ? cleanText(patch.keywordFilter, MAX_RSS_KEYWORD_FILTER_LENGTH)
      : cleanText(existing.keywordFilter, MAX_RSS_KEYWORD_FILTER_LENGTH)
  const nextAutoReadLater =
    patch.autoAddToReadLater !== undefined
      ? Boolean(patch.autoAddToReadLater)
      : Boolean(existing.autoAddToReadLater)

  const changed =
    nextAutoCapture !== Boolean(existing.autoCaptureToInbox) ||
    nextKeywordFilter !== cleanText(existing.keywordFilter, MAX_RSS_KEYWORD_FILTER_LENGTH) ||
    nextAutoReadLater !== Boolean(existing.autoAddToReadLater)
  if (!changed) {
    return { state, changed: false, feed: existing }
  }

  const nextFeed: RssFeedSubscription = {
    id: existing.id,
    url: existing.url,
    title: existing.title,
    siteUrl: existing.siteUrl,
    addedAt: existing.addedAt,
    ...(existing.hasCustomTitle !== undefined ? { hasCustomTitle: existing.hasCustomTitle } : null),
    ...(nextAutoCapture ? { autoCaptureToInbox: true } : null),
    ...(nextKeywordFilter ? { keywordFilter: nextKeywordFilter } : null),
    ...(nextAutoReadLater ? { autoAddToReadLater: true } : null)
  }

  return {
    changed: true,
    feed: nextFeed,
    state: {
      ...state,
      updatedAt: nextMonotonicTimestamp(state.updatedAt, now),
      feeds: state.feeds.map((feed) => (feed.id === feedId ? nextFeed : feed))
    }
  }
}

export function recordRssAutoCollectedItems(
  state: RssFeedsState,
  itemIds: readonly string[],
  now = Date.now()
): RssFeedsState {
  const existing = Array.isArray(state.autoCollectedItemIds) ? state.autoCollectedItemIds : []
  const seen = new Set(existing)
  const additions: string[] = []
  for (const raw of itemIds) {
    const id = cleanText(raw, 96)
    if (!id || seen.has(id)) continue
    seen.add(id)
    additions.push(id)
  }
  if (additions.length === 0) {
    return state
  }
  const merged = [...additions, ...existing].slice(0, MAX_RSS_AUTO_COLLECTED_IDS)
  return {
    ...state,
    updatedAt: nextMonotonicTimestamp(state.updatedAt, now),
    autoCollectedItemIds: merged
  }
}

export function removeRssFeedSubscription(
  state: RssFeedsState,
  feedId: string,
  now = Date.now()
): RssFeedsState {
  const nextFeeds = state.feeds.filter((feed) => feed.id !== feedId)
  if (nextFeeds.length === state.feeds.length) {
    return state
  }
  const prefix = `${feedId}:`
  return {
    ...state,
    updatedAt: nextMonotonicTimestamp(state.updatedAt, now),
    feeds: nextFeeds,
    readItemIds: state.readItemIds.filter((itemId) => !itemId.startsWith(prefix))
  }
}

export function applyRssFeedDiscoveredMetadata(
  state: RssFeedsState,
  feedId: string,
  metadata: { title?: string; siteUrl?: string },
  now = Date.now()
): { state: RssFeedsState; changed: boolean; feed: RssFeedSubscription | null } {
  const existing = state.feeds.find((feed) => feed.id === feedId)
  if (!existing) {
    return { state, changed: false, feed: null }
  }
  const discoveredTitle = cleanText(metadata.title, MAX_FEED_TITLE_LENGTH)
  const discoveredSiteUrl = normalizePublicHttpUrl(metadata.siteUrl)
  const nextTitle =
    !existing.hasCustomTitle && discoveredTitle ? discoveredTitle : existing.title
  const nextSiteUrl = discoveredSiteUrl || existing.siteUrl
  if (nextTitle === existing.title && nextSiteUrl === existing.siteUrl) {
    return { state, changed: false, feed: existing }
  }
  const nextFeed: RssFeedSubscription = {
    ...existing,
    title: nextTitle,
    siteUrl: nextSiteUrl
  }
  return {
    changed: true,
    feed: nextFeed,
    state: {
      ...state,
      updatedAt: nextMonotonicTimestamp(state.updatedAt, now),
      feeds: state.feeds.map((feed) => (feed.id === feedId ? nextFeed : feed))
    }
  }
}

export function markRssItemRead(
  state: RssFeedsState,
  itemId: string,
  read: boolean,
  now = Date.now()
): RssFeedsState {
  const normalizedId = cleanText(itemId, 96)
  if (!normalizedId) {
    return state
  }
  const currentlyRead = state.readItemIds.includes(normalizedId)
  if (currentlyRead === read) {
    return state
  }
  const nextReadIds = read
    ? [normalizedId, ...state.readItemIds].slice(0, MAX_RSS_READ_IDS)
    : state.readItemIds.filter((entry) => entry !== normalizedId)
  return {
    ...state,
    updatedAt: nextMonotonicTimestamp(state.updatedAt, now),
    readItemIds: nextReadIds
  }
}

export function markRssItemsReadBatch(
  state: RssFeedsState,
  itemIds: string[],
  now = Date.now()
): RssFeedsState {
  const existing = new Set(state.readItemIds)
  const added: string[] = []
  for (const rawId of itemIds) {
    const normalizedId = cleanText(rawId, 96)
    if (normalizedId && !existing.has(normalizedId)) {
      existing.add(normalizedId)
      added.push(normalizedId)
    }
  }
  if (added.length === 0) {
    return state
  }
  return {
    ...state,
    updatedAt: nextMonotonicTimestamp(state.updatedAt, now),
    readItemIds: [...added, ...state.readItemIds].slice(0, MAX_RSS_READ_IDS)
  }
}

export function isRssCacheEntryStale(
  entry: RssFeedCacheEntry | undefined,
  refreshMinutes: number,
  now = Date.now()
): boolean {
  if (!entry || !entry.fetchedAt) {
    return true
  }
  const ttlMs = Math.max(MIN_RSS_REFRESH_MINUTES, refreshMinutes) * 60 * 1000
  return now - entry.fetchedAt >= ttlMs
}

async function readBoundedResponseText(response: Response, maxBytes: number): Promise<string> {
  const contentLengthHeader = response.headers.get('content-length')
  if (contentLengthHeader) {
    const declaredBytes = Number.parseInt(contentLengthHeader, 10)
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      throw new Error('订阅源响应体积过大，已中止解析。')
    }
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await response.text()
    if (text.length > maxBytes) {
      throw new Error('订阅源响应体积过大，已中止解析。')
    }
    return text
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      if (!value) {
        continue
      }
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new Error('订阅源响应体积过大，已中止解析。')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged)
}

export async function fetchAndParseRssFeed(
  feedUrl: string,
  options?: Omit<FetchRssFeedOptions, 'etag' | 'lastModified'> & { etag?: undefined; lastModified?: undefined }
): Promise<RssFeedFetchSuccess | RssFeedFetchFailure>
export async function fetchAndParseRssFeed(
  feedUrl: string,
  options: FetchRssFeedOptions
): Promise<RssFeedFetchResult>
export async function fetchAndParseRssFeed(
  feedUrl: string,
  options: FetchRssFeedOptions = {}
): Promise<RssFeedFetchResult> {
  const validated = validateRssFeedUrl(feedUrl)
  if (!('normalizedUrl' in validated)) {
    return { ok: false, error: validated.error }
  }
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') {
    return { ok: false, error: '当前环境不支持网络请求。' }
  }

  const timeoutMs = Math.max(2000, Math.min(30000, Math.round(options.timeoutMs ?? DEFAULT_RSS_TIMEOUT_MS)))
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
      return { ok: false, error: '已取消刷新。', aborted: true }
    }
    options.signal.addEventListener('abort', handleExternalAbort, { once: true })
  }

  const MAX_RSS_REDIRECTS = 5
  const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308])
  const hasOriginPermission = async (originPattern: string): Promise<boolean> => {
    if (options.checkOriginPermission) {
      return Boolean(await options.checkOriginPermission(originPattern))
    }
    if (typeof chrome !== 'undefined' && chrome.permissions?.contains) {
      return new Promise<boolean>((resolve) => {
        try {
          chrome.permissions.contains({ origins: [originPattern] }, (granted) => {
            if (chrome.runtime?.lastError) {
              resolve(false)
              return
            }
            resolve(Boolean(granted))
          })
        } catch {
          resolve(false)
        }
      })
    }
    return true
  }

  try {
    let currentUrl = validated.normalizedUrl
    let currentOriginPattern = validated.originPattern
    let response: Response | null = null
    const requestHeaders: Record<string, string> = {
      Accept: 'application/rss+xml, application/atom+xml, application/feed+json, application/xml, text/xml;q=0.9, */*;q=0.5'
    }
    const cleanedEtag = cleanText(options.etag, 240)
    const cleanedLastModified = cleanText(options.lastModified, 120)
    if (cleanedEtag) requestHeaders['If-None-Match'] = cleanedEtag
    if (cleanedLastModified) requestHeaders['If-Modified-Since'] = cleanedLastModified

    for (let redirectHop = 0; redirectHop <= MAX_RSS_REDIRECTS; redirectHop += 1) {
      const hopResponse = await fetchImpl(currentUrl, {
        method: 'GET',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'manual',
        headers: requestHeaders,
        signal: controller.signal
      })

      if (hopResponse.type === 'opaqueredirect') {
        return {
          ok: false,
          error: '订阅地址发生重定向跳转，为保障网络安全已拦截，请直接使用最终的 RSS/Atom 地址。'
        }
      }

      if (REDIRECT_STATUS_CODES.has(hopResponse.status)) {
        if (redirectHop >= MAX_RSS_REDIRECTS) {
          return { ok: false, error: '订阅源重定向次数过多，请直接使用最终地址。' }
        }
        const locationHeader = hopResponse.headers?.get?.('location')?.trim() || ''
        if (!locationHeader) {
          return { ok: false, error: '订阅源重定向缺少目标地址。' }
        }
        let resolvedRedirectUrl = ''
        try {
          resolvedRedirectUrl = new URL(locationHeader, currentUrl).toString()
        } catch {
          return { ok: false, error: '订阅源重定向地址无效。' }
        }
        const redirectCheck = validateRssFeedUrl(resolvedRedirectUrl)
        if (!('normalizedUrl' in redirectCheck)) {
          return { ok: false, error: '订阅源重定向到了不受允许的地址。' }
        }
        if (redirectCheck.originPattern !== currentOriginPattern) {
          const permitted = await hasOriginPermission(redirectCheck.originPattern)
          if (!permitted) {
            return {
              ok: false,
              error: '订阅源跳转到了未授权的新域名，请直接订阅目标地址。'
            }
          }
        }
        currentUrl = redirectCheck.normalizedUrl
        currentOriginPattern = redirectCheck.originPattern
        continue
      }

      response = hopResponse
      break
    }

    if (!response) {
      return { ok: false, error: '订阅源重定向次数过多，请直接使用最终地址。' }
    }
    if (response.url) {
      const finalUrlCheck = validateRssFeedUrl(response.url)
      if (!finalUrlCheck.ok) {
        return { ok: false, error: '订阅源重定向到了不受允许的地址。' }
      }
      currentUrl = finalUrlCheck.normalizedUrl
    }

    const responseEtag = cleanText(response.headers?.get?.('etag'), 240) || cleanedEtag || undefined
    const responseLastModified = cleanText(response.headers?.get?.('last-modified'), 120) || cleanedLastModified || undefined

    // Conditional GET hit: 0 bytes downloaded, 0 XML parsing work.
    if (response.status === 304) {
      return {
        ok: true,
        notModified: true,
        ...(responseEtag ? { etag: responseEtag } : null),
        ...(responseLastModified ? { lastModified: responseLastModified } : null)
      }
    }

    if (!response.ok) {
      const retryAfterMs = (response.status === 429 || response.status === 503)
        ? parseRssRetryAfterMs(response.headers?.get?.('retry-after'))
        : undefined
      return {
        ok: false,
        status: response.status,
        ...(retryAfterMs ? { retryAfterMs } : null),
        error: response.status === 429
          ? '订阅源请求过于频繁（HTTP 429），已自动延后下次拉取。'
          : `拉取订阅失败（HTTP ${response.status}）。`
      }
    }

    const rawText = await readBoundedResponseText(response, MAX_RSS_RESPONSE_BYTES)
    const parsed = parseRssOrAtomFeed(rawText, currentUrl)
    if (parsed) {
      return {
        ok: true,
        document: parsed,
        ...(responseEtag ? { etag: responseEtag } : null),
        ...(responseLastModified ? { lastModified: responseLastModified } : null)
      }
    }

    if (options.discoverFromHtml) {
      const discovered = discoverRssFeedUrlsFromHtml(rawText, currentUrl)
      for (const candidate of discovered) {
        const candidateCheck = validateRssFeedUrl(candidate.url)
        if (!candidateCheck.ok || candidateCheck.normalizedUrl === currentUrl) continue
        if (candidateCheck.originPattern !== currentOriginPattern) {
          const permitted = await hasOriginPermission(candidateCheck.originPattern)
          if (!permitted) continue
        }
        const discoveredResult = await fetchAndParseRssFeed(candidateCheck.normalizedUrl, {
          fetchImpl,
          timeoutMs,
          signal: controller.signal,
          checkOriginPermission: options.checkOriginPermission,
          discoverFromHtml: false
        })
        if (discoveredResult.ok && discoveredResult.document) {
          return {
            ok: true,
            document: discoveredResult.document,
            ...(discoveredResult.etag ? { etag: discoveredResult.etag } : null),
            ...(discoveredResult.lastModified ? { lastModified: discoveredResult.lastModified } : null),
            discoveredFeedUrl: candidateCheck.normalizedUrl
          }
        }
      }
    }

    return { ok: false, error: '返回内容不是有效的 RSS、Atom 或 JSON Feed 格式。' }
  } catch (error) {
    if (controller.signal.aborted) {
      return {
        ok: false,
        error: timedOut ? '订阅源响应超时，请稍后重试。' : '已取消刷新。',
        aborted: !timedOut
      }
    }
    const detail = error instanceof Error ? error.message : String(error || '')
    return { ok: false, error: detail ? `拉取失败：${detail}` : '拉取订阅失败，请检查网络或权限。' }
  } finally {
    clearTimeout(timerId)
    options.signal?.removeEventListener('abort', handleExternalAbort)
  }
}

export async function loadRssFeedsState(): Promise<RssFeedsState> {
  const stored = await getLocalStorage([RSS_FEEDS_STORAGE_KEY])
  return normalizeRssFeedsState(stored[RSS_FEEDS_STORAGE_KEY])
}

export async function mutateRssFeedsState<TResult = RssFeedsState>(
  updater: (current: RssFeedsState) => { nextState: RssFeedsState; result: TResult; changed?: boolean }
): Promise<{ state: RssFeedsState; result: TResult }> {
  return withLocalStorageTransaction(async (transaction) => {
    const stored = await getLocalStorage([RSS_FEEDS_STORAGE_KEY])
    const current = normalizeRssFeedsState(stored[RSS_FEEDS_STORAGE_KEY])
    const outcome = updater(current)
    const normalized = normalizeRssFeedsState(outcome.nextState)
    if (outcome.changed !== false) {
      await setLocalStorage({ [RSS_FEEDS_STORAGE_KEY]: normalized }, { transaction })
    }
    return { state: normalized, result: outcome.result }
  })
}

export async function loadRssCacheState(): Promise<RssFeedCacheState> {
  const stored = await getLocalStorage([RSS_CACHE_STORAGE_KEY])
  return normalizeRssCacheState(stored[RSS_CACHE_STORAGE_KEY])
}

export async function saveRssFeedCacheEntry(
  entry: RssFeedCacheEntry,
  _legacyValidFeedIds?: Set<string>
): Promise<RssFeedCacheState> {
  return withLocalStorageTransaction(async (transaction) => {
    const stored = await getLocalStorage([RSS_FEEDS_STORAGE_KEY, RSS_CACHE_STORAGE_KEY])
    const liveFeeds = normalizeRssFeedsState(stored[RSS_FEEDS_STORAGE_KEY])
    const liveFeedIds = new Set(liveFeeds.feeds.map((feed) => feed.id))
    const current = normalizeRssCacheState(stored[RSS_CACHE_STORAGE_KEY])
    const nextEntries: Record<string, RssFeedCacheEntry> = { ...current.entries }
    for (const existingKey of Object.keys(nextEntries)) {
      if (!liveFeedIds.has(existingKey)) {
        delete nextEntries[existingKey]
      }
    }
    if (liveFeedIds.has(entry.feedId)) {
      nextEntries[entry.feedId] = entry
    }
    const normalized = normalizeRssCacheState({ version: 1, entries: nextEntries })
    await setLocalStorage({ [RSS_CACHE_STORAGE_KEY]: normalized }, { transaction })
    return normalized
  })
}

export async function removeRssFeedCacheEntry(feedId: string): Promise<RssFeedCacheState> {
  return withLocalStorageTransaction(async (transaction) => {
    const stored = await getLocalStorage([RSS_CACHE_STORAGE_KEY])
    const current = normalizeRssCacheState(stored[RSS_CACHE_STORAGE_KEY])
    if (!(feedId in current.entries)) {
      return current
    }
    const nextEntries = { ...current.entries }
    delete nextEntries[feedId]
    const normalized = normalizeRssCacheState({ version: 1, entries: nextEntries })
    await setLocalStorage({ [RSS_CACHE_STORAGE_KEY]: normalized }, { transaction })
    return normalized
  })
}
