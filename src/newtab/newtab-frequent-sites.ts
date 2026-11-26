import { getLocalStorage, setLocalStorage } from '../shared/storage.js'

export const NEWTAB_FREQUENT_SITES_STORAGE_KEY = 'curatorBookmarkNewTabFrequentSitesPrefs'
export const MAX_HIDDEN_FREQUENT_HOSTS = 60
export const DEFAULT_LOOKBACK_DAYS = 14
export const DEFAULT_FREQUENT_LIMIT = 8

export type FrequentSitesViewMode = 'top' | 'unbookmarked'

export interface NewtabFrequentSitesPrefs {
  version: 1
  viewMode: FrequentSitesViewMode
  hiddenHosts: string[]
  updatedAt: number
}

export interface HistoryVisitInput {
  url?: string
  title?: string
  visitCount?: number
  typedCount?: number
  lastVisitTime?: number
}

export interface FrequentSiteEntry {
  key: string
  url: string
  title: string
  host: string
  visitCount: number
  lastVisitTime: number
  score: number
  isBookmarked: boolean
}

export interface CanonicalFrequentSiteUrl {
  key: string
  cleanUrl: string
  host: string
}

export interface FrequentSiteRankings {
  top: FrequentSiteEntry[]
  unbookmarked: FrequentSiteEntry[]
  totalEligible: number
}

export interface BuildFrequentSiteRankingsOptions {
  nowMs?: number
  limit?: number
}

export interface NewtabFrequentSitesPrefsResult {
  prefs: NewtabFrequentSitesPrefs
  ok: boolean
  errorMessage: string
}

const MS_PER_DAY = 24 * 60 * 60 * 1000
const RECENCY_WINDOW_MS = DEFAULT_LOOKBACK_DAYS * MS_PER_DAY
const MAX_RECENCY_BONUS = 6
const MIN_REPEATED_UNBOOKMARKED_VISITS = 2
const MIN_REPEATED_UNBOOKMARKED_COUNT = 3

const TRACKING_QUERY_PARAMS = new Set([
  'fbclid',
  'gclid',
  'spm',
  'ref',
  'msclkid',
  'mc_cid',
  'mc_eid'
])

const AUTH_NOISE_HOSTS = new Set([
  'accounts.google.com',
  'accounts.youtube.com',
  'login.microsoftonline.com',
  'login.live.com',
  'appleid.apple.com',
  'id.apple.com',
  'signin.aws.amazon.com',
  'passport.baidu.com',
  'auth0.com'
])

const OAUTH_OR_CALLBACK_PATH_PATTERN =
  /(^|\/)(oauth2?|login\/oauth|callback|auth\/callback|oauth\/callback|sso\/callback)(\/|$)/i
const AUTHORIZE_PATH_PATTERN = /(^|\/)authorize(\/|$)/i
const GOOGLE_HOST_PATTERN = /^google\.[a-z]{2,3}(\.[a-z]{2})?$/
const YANDEX_HOST_PATTERN = /^([a-z0-9-]+\.)?yandex\.[a-z]{2,3}(\.[a-z]{2})?$/
const IPV4_OCTET_PATTERN = /^\d{1,3}$/

interface AggregatedVisitBucket {
  key: string
  url: string
  host: string
  title: string
  hasReadableTitle: boolean
  titleTimestamp: number
  visitCount: number
  typedCount: number
  lastVisitTime: number
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeTimestamp(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return 0
  }
  return Math.floor(value)
}

function hasChromeLocalStorage(): boolean {
  return (
    typeof globalThis.chrome !== 'undefined' &&
    typeof globalThis.chrome?.storage?.local?.get === 'function' &&
    typeof globalThis.chrome?.storage?.local?.set === 'function'
  )
}

function getBrowserLocalStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage !== 'undefined' && globalThis.localStorage !== null) {
      return globalThis.localStorage
    }
  } catch {
    return null
  }
  return null
}

function parseHttpUrl(rawUrl: string): URL | null {
  if (typeof rawUrl !== 'string') {
    return null
  }
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return null
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    if (!parsed.hostname) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

function isLocalOrPrivateHost(rawHostname: string): boolean {
  const hostname = rawHostname.trim().toLowerCase()
  if (!hostname) {
    return true
  }
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === 'local' ||
    hostname.endsWith('.local') ||
    hostname === '[::1]' ||
    hostname === '::1'
  ) {
    return true
  }

  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    const innerIpv6 = hostname.slice(1, -1)
    if (
      innerIpv6 === '::1' ||
      innerIpv6 === '::' ||
      innerIpv6.startsWith('fe80:') ||
      innerIpv6.startsWith('fc') ||
      innerIpv6.startsWith('fd')
    ) {
      return true
    }
    return false
  }

  if (!hostname.includes('.')) {
    return true
  }

  const ipv4Parts = hostname.split('.')
  if (ipv4Parts.length === 4 && ipv4Parts.every((part) => IPV4_OCTET_PATTERN.test(part))) {
    const octets = ipv4Parts.map((part) => Number(part))
    if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
      return false
    }
    const [firstOctet, secondOctet] = octets
    if (firstOctet === 0 || firstOctet === 10 || firstOctet === 127) {
      return true
    }
    if (firstOctet === 100 && secondOctet >= 64 && secondOctet <= 127) {
      return true
    }
    if (firstOctet === 192 && secondOctet === 168) {
      return true
    }
    if (firstOctet === 172 && secondOctet >= 16 && secondOctet <= 31) {
      return true
    }
    if (firstOctet === 169 && secondOctet === 254) {
      return true
    }
  }

  return false
}

function isSearchResultUrl(normalizedHost: string, parsed: URL): boolean {
  const trimmedPath = parsed.pathname.toLowerCase().replace(/\/+$/, '') || '/'

  if (GOOGLE_HOST_PATTERN.test(normalizedHost)) {
    return (
      trimmedPath === '/search' ||
      trimmedPath === '/url' ||
      trimmedPath === '/sorry' ||
      (trimmedPath === '/webhp' && parsed.searchParams.has('q'))
    )
  }

  if (normalizedHost === 'bing.com' || normalizedHost.endsWith('.bing.com')) {
    return (
      trimmedPath === '/search' ||
      trimmedPath.startsWith('/search/') ||
      trimmedPath === '/ck/a'
    )
  }

  if (normalizedHost === 'duckduckgo.com' || normalizedHost.endsWith('.duckduckgo.com')) {
    return (
      trimmedPath === '/search' ||
      trimmedPath === '/html' ||
      (trimmedPath === '/' && parsed.searchParams.has('q'))
    )
  }

  if (normalizedHost === 'baidu.com' || normalizedHost.endsWith('.baidu.com')) {
    return trimmedPath === '/s' || trimmedPath === '/baidu' || trimmedPath === '/link'
  }

  if (
    normalizedHost === 'search.yahoo.com' ||
    normalizedHost.endsWith('.search.yahoo.com') ||
    ((normalizedHost === 'yahoo.com' || normalizedHost.endsWith('.yahoo.com')) &&
      (trimmedPath === '/search' || trimmedPath.startsWith('/search/')))
  ) {
    return true
  }

  if (YANDEX_HOST_PATTERN.test(normalizedHost)) {
    return trimmedPath === '/search' || trimmedPath.startsWith('/search/')
  }

  if (
    normalizedHost === 'search.brave.com' &&
    (trimmedPath === '/search' || trimmedPath.startsWith('/search/'))
  ) {
    return true
  }

  if ((normalizedHost === 'ecosia.org' || normalizedHost === 'kagi.com') && trimmedPath === '/search') {
    return true
  }

  if ((normalizedHost === 'sogou.com' || normalizedHost.endsWith('.sogou.com')) && trimmedPath === '/web') {
    return true
  }

  if ((normalizedHost === 'so.com' || normalizedHost.endsWith('.so.com')) && trimmedPath === '/s') {
    return true
  }

  return false
}

function isAuthNoiseUrl(normalizedHost: string, parsed: URL): boolean {
  if (AUTH_NOISE_HOSTS.has(normalizedHost) || normalizedHost.endsWith('.auth0.com')) {
    return true
  }

  const pathnameLower = parsed.pathname.toLowerCase()
  if (OAUTH_OR_CALLBACK_PATH_PATTERN.test(pathnameLower)) {
    return true
  }

  if (
    AUTHORIZE_PATH_PATTERN.test(pathnameLower) &&
    (parsed.searchParams.has('client_id') ||
      parsed.searchParams.has('redirect_uri') ||
      parsed.searchParams.has('response_type'))
  ) {
    return true
  }

  return false
}

function isTrackingQueryParam(paramName: string): boolean {
  const lowerName = paramName.toLowerCase()
  return lowerName.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lowerName)
}

function normalizeCandidateTitle(rawTitle: unknown): string {
  if (typeof rawTitle !== 'string') {
    return ''
  }
  return rawTitle.replace(/\s+/g, ' ').trim()
}

function isReadableTitle(
  candidateTitle: string,
  rawUrl: string,
  cleanUrl: string,
  host: string
): boolean {
  if (!candidateTitle) {
    return false
  }
  const lowerTitle = candidateTitle.toLowerCase()
  if (lowerTitle.startsWith('http://') || lowerTitle.startsWith('https://')) {
    return false
  }
  if (lowerTitle === rawUrl.trim().toLowerCase() || lowerTitle === cleanUrl.toLowerCase()) {
    return false
  }
  if (lowerTitle === host || lowerTitle === `www.${host}` || lowerTitle.startsWith(`${host}/`)) {
    return false
  }
  return true
}

function computeRecencyBonus(lastVisitTime: number, nowMs: number): number {
  if (!Number.isFinite(lastVisitTime) || lastVisitTime <= 0) {
    return 0
  }
  const ageMs = Math.max(0, nowMs - lastVisitTime)
  if (ageMs >= RECENCY_WINDOW_MS) {
    return 0
  }
  const freshnessRatio = 1 - ageMs / RECENCY_WINDOW_MS
  return MAX_RECENCY_BONUS * freshnessRatio
}

export function createDefaultNewtabFrequentSitesPrefs(nowMs = 0): NewtabFrequentSitesPrefs {
  return {
    version: 1,
    viewMode: 'top',
    hiddenHosts: [],
    updatedAt: normalizeTimestamp(nowMs)
  }
}

export const DEFAULT_NEWTAB_FREQUENT_SITES_PREFS: NewtabFrequentSitesPrefs =
  createDefaultNewtabFrequentSitesPrefs(0)

export function normalizeFrequentSiteHost(rawHost: string): string {
  const trimmed = String(rawHost ?? '').trim().toLowerCase()
  if (!trimmed) {
    return ''
  }
  return trimmed.replace(/^www\./, '')
}

export function isNoiseOrUnsafeHistoryUrl(rawUrl: string): boolean {
  const parsed = parseHttpUrl(rawUrl)
  if (!parsed) {
    return true
  }

  if (isLocalOrPrivateHost(parsed.hostname)) {
    return true
  }

  const normalizedHost = normalizeFrequentSiteHost(parsed.hostname)
  if (!normalizedHost) {
    return true
  }

  if (isSearchResultUrl(normalizedHost, parsed)) {
    return true
  }

  if (isAuthNoiseUrl(normalizedHost, parsed)) {
    return true
  }

  return false
}

export function canonicalizeFrequentSiteUrl(rawUrl: string): CanonicalFrequentSiteUrl | null {
  const parsed = parseHttpUrl(rawUrl)
  if (!parsed) {
    return null
  }
  if (parsed.username || parsed.password) {
    return null
  }

  const host = normalizeFrequentSiteHost(parsed.hostname)
  if (!host) {
    return null
  }

  parsed.hash = ''

  const cleanParams = new URLSearchParams()
  for (const [paramKey, paramValue] of parsed.searchParams.entries()) {
    if (!isTrackingQueryParam(paramKey)) {
      cleanParams.append(paramKey, paramValue)
    }
  }
  const cleanSearch = cleanParams.toString()
  parsed.search = cleanSearch ? `?${cleanSearch}` : ''

  const cleanUrl = parsed.toString()

  const hostWithPort = parsed.port ? `${host}:${parsed.port}` : host
  const normalizedPathname = parsed.pathname.replace(/\/+$/, '')

  const sortedEntries = [...cleanParams.entries()].sort((leftEntry, rightEntry) => {
    if (leftEntry[0] !== rightEntry[0]) {
      return leftEntry[0].localeCompare(rightEntry[0])
    }
    return leftEntry[1].localeCompare(rightEntry[1])
  })
  const canonicalParams = new URLSearchParams()
  for (const [paramKey, paramValue] of sortedEntries) {
    canonicalParams.append(paramKey, paramValue)
  }
  const canonicalQuery = canonicalParams.toString()
  const key = `${hostWithPort}${normalizedPathname}${canonicalQuery ? `?${canonicalQuery}` : ''}`

  return {
    key,
    cleanUrl,
    host
  }
}

export function buildFrequentSiteRankings(
  historyItems: readonly HistoryVisitInput[],
  bookmarkedUrls: readonly string[],
  prefs: NewtabFrequentSitesPrefs,
  options: BuildFrequentSiteRankingsOptions = {}
): FrequentSiteRankings {
  const nowMs =
    typeof options.nowMs === 'number' && Number.isFinite(options.nowMs)
      ? options.nowMs
      : Date.now()
  const limit =
    typeof options.limit === 'number' && Number.isFinite(options.limit)
      ? Math.max(0, Math.floor(options.limit))
      : DEFAULT_FREQUENT_LIMIT

  const normalizedPrefs = normalizeNewtabFrequentSitesPrefs(prefs)
  const hiddenHostSet = new Set(normalizedPrefs.hiddenHosts)

  const bookmarkedKeySet = new Set<string>()
  for (const rawBookmarkUrl of bookmarkedUrls || []) {
    const canonicalBookmark = canonicalizeFrequentSiteUrl(rawBookmarkUrl)
    if (canonicalBookmark) {
      bookmarkedKeySet.add(canonicalBookmark.key)
    }
  }

  const buckets = new Map<string, AggregatedVisitBucket>()

  for (const item of historyItems || []) {
    const rawUrl = typeof item?.url === 'string' ? item.url : ''
    if (!rawUrl || isNoiseOrUnsafeHistoryUrl(rawUrl)) {
      continue
    }

    const canonical = canonicalizeFrequentSiteUrl(rawUrl)
    if (!canonical || hiddenHostSet.has(canonical.host)) {
      continue
    }

    const itemVisitCount =
      typeof item.visitCount === 'number' && Number.isFinite(item.visitCount)
        ? Math.max(0, Math.floor(item.visitCount))
        : 1
    const itemTypedCount =
      typeof item.typedCount === 'number' && Number.isFinite(item.typedCount)
        ? Math.max(0, Math.floor(item.typedCount))
        : 0
    const itemLastVisitTime = normalizeTimestamp(item.lastVisitTime)

    const candidateTitle = normalizeCandidateTitle(item.title)
    const candidateReadable = isReadableTitle(
      candidateTitle,
      rawUrl,
      canonical.cleanUrl,
      canonical.host
    )

    const existing = buckets.get(canonical.key)
    if (!existing) {
      buckets.set(canonical.key, {
        key: canonical.key,
        url: canonical.cleanUrl,
        host: canonical.host,
        title: candidateReadable ? candidateTitle : candidateTitle || canonical.host,
        hasReadableTitle: candidateReadable,
        titleTimestamp: itemLastVisitTime,
        visitCount: itemVisitCount,
        typedCount: itemTypedCount,
        lastVisitTime: itemLastVisitTime
      })
      continue
    }

    existing.visitCount += itemVisitCount
    existing.typedCount += itemTypedCount

    if (canonical.cleanUrl.startsWith('https://') && !existing.url.startsWith('https://')) {
      existing.url = canonical.cleanUrl
    } else if (
      canonical.cleanUrl.startsWith('https://') === existing.url.startsWith('https://') &&
      itemLastVisitTime > existing.lastVisitTime
    ) {
      existing.url = canonical.cleanUrl
    }

    if (itemLastVisitTime > existing.lastVisitTime) {
      existing.lastVisitTime = itemLastVisitTime
    }

    if (candidateReadable) {
      if (!existing.hasReadableTitle || itemLastVisitTime >= existing.titleTimestamp) {
        existing.title = candidateTitle
        existing.hasReadableTitle = true
        existing.titleTimestamp = itemLastVisitTime
      }
    } else if (!existing.hasReadableTitle && candidateTitle && existing.title === existing.host) {
      existing.title = candidateTitle
    }
  }

  const rankedEntries: FrequentSiteEntry[] = []
  for (const bucket of buckets.values()) {
    const recencyBonus = computeRecencyBonus(bucket.lastVisitTime, nowMs)
    const score = Number(
      (bucket.visitCount * 1.4 + bucket.typedCount * 2.0 + recencyBonus).toFixed(4)
    )
    rankedEntries.push({
      key: bucket.key,
      url: bucket.url,
      title: bucket.hasReadableTitle ? bucket.title : bucket.host,
      host: bucket.host,
      visitCount: bucket.visitCount,
      lastVisitTime: bucket.lastVisitTime,
      score,
      isBookmarked: bookmarkedKeySet.has(bucket.key)
    })
  }

  rankedEntries.sort((leftEntry, rightEntry) => {
    if (rightEntry.score !== leftEntry.score) {
      return rightEntry.score - leftEntry.score
    }
    if (rightEntry.lastVisitTime !== leftEntry.lastVisitTime) {
      return rightEntry.lastVisitTime - leftEntry.lastVisitTime
    }
    if (rightEntry.visitCount !== leftEntry.visitCount) {
      return rightEntry.visitCount - leftEntry.visitCount
    }
    return leftEntry.key.localeCompare(rightEntry.key)
  })

  const top = rankedEntries.slice(0, limit)
  const allUnbookmarked = rankedEntries.filter((entry) => !entry.isBookmarked)
  const repeatedUnbookmarked = allUnbookmarked.filter(
    (entry) => entry.visitCount >= MIN_REPEATED_UNBOOKMARKED_VISITS
  )
  const unbookmarkedSource =
    repeatedUnbookmarked.length >= MIN_REPEATED_UNBOOKMARKED_COUNT
      ? repeatedUnbookmarked
      : allUnbookmarked.filter((entry) => entry.visitCount >= 1)

  return {
    top,
    unbookmarked: unbookmarkedSource.slice(0, limit),
    totalEligible: rankedEntries.length
  }
}

export function normalizeNewtabFrequentSitesPrefs(raw: unknown): NewtabFrequentSitesPrefs {
  if (!isPlainRecord(raw)) {
    return createDefaultNewtabFrequentSitesPrefs(0)
  }

  const viewMode: FrequentSitesViewMode =
    raw.viewMode === 'unbookmarked' ? 'unbookmarked' : 'top'

  const hiddenHosts: string[] = []
  const seenHosts = new Set<string>()
  if (Array.isArray(raw.hiddenHosts)) {
    for (const rawHost of raw.hiddenHosts.slice(0, 256)) {
      if (typeof rawHost !== 'string') {
        continue
      }
      const normalizedHost = normalizeFrequentSiteHost(rawHost)
      if (!normalizedHost || seenHosts.has(normalizedHost)) {
        continue
      }
      seenHosts.add(normalizedHost)
      hiddenHosts.push(normalizedHost)
      if (hiddenHosts.length >= MAX_HIDDEN_FREQUENT_HOSTS) {
        break
      }
    }
  }

  return {
    version: 1,
    viewMode,
    hiddenHosts,
    updatedAt: normalizeTimestamp(raw.updatedAt)
  }
}

export function hideFrequentSiteHost(
  prefs: NewtabFrequentSitesPrefs,
  host: string,
  nowMs: number = Date.now()
): NewtabFrequentSitesPrefs {
  const normalizedPrefs = normalizeNewtabFrequentSitesPrefs(prefs)
  const normalizedHost = normalizeFrequentSiteHost(host)
  if (!normalizedHost) {
    return normalizedPrefs
  }

  const nextHiddenHosts = [
    normalizedHost,
    ...normalizedPrefs.hiddenHosts.filter((existingHost) => existingHost !== normalizedHost)
  ].slice(0, MAX_HIDDEN_FREQUENT_HOSTS)

  return {
    ...normalizedPrefs,
    hiddenHosts: nextHiddenHosts,
    updatedAt: normalizeTimestamp(nowMs)
  }
}

export function restoreHiddenFrequentHosts(
  prefs: NewtabFrequentSitesPrefs,
  nowMs: number = Date.now()
): NewtabFrequentSitesPrefs {
  const normalizedPrefs = normalizeNewtabFrequentSitesPrefs(prefs)
  return {
    ...normalizedPrefs,
    hiddenHosts: [],
    updatedAt: normalizeTimestamp(nowMs)
  }
}

export async function loadNewtabFrequentSitesPrefsDetailed(): Promise<NewtabFrequentSitesPrefsResult> {
  if (!hasChromeLocalStorage()) {
    const fallbackStorage = getBrowserLocalStorage()
    if (!fallbackStorage) {
      return {
        prefs: createDefaultNewtabFrequentSitesPrefs(0),
        ok: true,
        errorMessage: ''
      }
    }
    try {
      const rawText = fallbackStorage.getItem(NEWTAB_FREQUENT_SITES_STORAGE_KEY)
      const parsed = rawText ? JSON.parse(rawText) : undefined
      return {
        prefs: normalizeNewtabFrequentSitesPrefs(parsed),
        ok: true,
        errorMessage: ''
      }
    } catch (error) {
      const errorMessage =
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : '读取常访站点偏好失败，请重试'
      return {
        prefs: createDefaultNewtabFrequentSitesPrefs(0),
        ok: false,
        errorMessage
      }
    }
  }

  try {
    const stored = await getLocalStorage<Record<string, unknown>>(NEWTAB_FREQUENT_SITES_STORAGE_KEY)
    return {
      prefs: normalizeNewtabFrequentSitesPrefs(stored[NEWTAB_FREQUENT_SITES_STORAGE_KEY]),
      ok: true,
      errorMessage: ''
    }
  } catch (error) {
    const errorMessage =
      error instanceof Error && error.message.trim()
        ? error.message.trim()
        : '读取常访站点偏好失败，请重试'
    return {
      prefs: createDefaultNewtabFrequentSitesPrefs(0),
      ok: false,
      errorMessage
    }
  }
}

export async function saveNewtabFrequentSitesPrefs(
  prefs: NewtabFrequentSitesPrefs
): Promise<NewtabFrequentSitesPrefsResult> {
  const normalized = normalizeNewtabFrequentSitesPrefs(prefs)

  if (!hasChromeLocalStorage()) {
    const fallbackStorage = getBrowserLocalStorage()
    if (!fallbackStorage) {
      return {
        prefs: normalized,
        ok: true,
        errorMessage: ''
      }
    }
    try {
      fallbackStorage.setItem(NEWTAB_FREQUENT_SITES_STORAGE_KEY, JSON.stringify(normalized))
      return {
        prefs: normalized,
        ok: true,
        errorMessage: ''
      }
    } catch (error) {
      const errorMessage =
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : '保存常访站点偏好失败，请重试'
      return {
        prefs: normalized,
        ok: false,
        errorMessage
      }
    }
  }

  try {
    await setLocalStorage({ [NEWTAB_FREQUENT_SITES_STORAGE_KEY]: normalized })
    return {
      prefs: normalized,
      ok: true,
      errorMessage: ''
    }
  } catch (error) {
    const errorMessage =
      error instanceof Error && error.message.trim()
        ? error.message.trim()
        : '保存常访站点偏好失败，请重试'
    return {
      prefs: normalized,
      ok: false,
      errorMessage
    }
  }
}
