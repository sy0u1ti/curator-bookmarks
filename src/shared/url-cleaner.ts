import { getLocalStorage, setLocalStorage } from './storage.js'
import { buildDuplicateKey } from './text.js'

export const AUTO_CLEAN_ON_CREATE_STORAGE_KEY = 'curatorAutoCleanUrlOnCreate'
export const AUTO_CLEAN_URL_ON_CREATE_STORAGE_KEY = AUTO_CLEAN_ON_CREATE_STORAGE_KEY

export interface UrlCleanResult {
  originalUrl: string
  cleanedUrl: string
  changed: boolean
  removedParams: string[]
}

export type UrlCleanDuplicateConflict = 'existing' | 'batch'

export interface BookmarkUrlCleanCandidate {
  bookmarkId: string
  title: string
  path: string
  originalUrl: string
  cleanedUrl: string
  removedParams: string[]
  duplicateConflict?: UrlCleanDuplicateConflict | null
}

export const TRACKING_PARAM_EXACT_SET: ReadonlySet<string> = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'gbraid',
  'wbraid',
  'msclkid',
  'twclid',
  'ttclid',
  'yclid',
  'igshid',
  'mc_cid',
  'mc_eid',
  'mkt_tok',
  '_hsenc',
  '_hsmi',
  'hsctatracking',
  'oly_anon_id',
  'oly_enc_id',
  'vero_id',
  'wickedid',
  'x_from',
  'ref_src',
  'ref_url',
  'trk',
  'trkcampaign',
  'sc_campaign',
  'sc_channel',
  'sc_content',
  'sc_medium',
  'sc_outcome',
  'sc_geo',
  'sc_country',
  '_openstat',
  'guccounter',
  'guce_referrer',
  'guce_referrer_sig',
  's_cid',
  'icid',
  'ncid',
  'sr_share'
])

const TRACKING_PARAM_PREFIXES = ['utm_', 'hsa_', 'pk_', 'mtm_'] as const

const YOUTUBE_TRACKING_PARAMS: ReadonlySet<string> = new Set(['si', 'pp', 'feature'])
const SPOTIFY_TRACKING_PARAMS: ReadonlySet<string> = new Set(['si'])
const X_STATUS_TRACKING_PARAMS: ReadonlySet<string> = new Set(['s', 't'])
const BILIBILI_TRACKING_PARAMS: ReadonlySet<string> = new Set([
  'seid',
  'from',
  'plat_id',
  'share_from',
  'mid',
  'p_id',
  'up_id',
  'bbid',
  'buvid',
  'vd_source',
  'share_source',
  'share_medium',
  'share_plat',
  'share_session_id',
  'share_tag',
  'share_times',
  'spm_id_from',
  'from_spmid',
  'is_story_h5',
  'unique_k'
])
const ALIBABA_TRACKING_DOMAINS = [
  'taobao.com',
  'tmall.com',
  '1688.com',
  'aliexpress.com',
  'alibaba.com'
] as const
const ALIBABA_TRACKING_PARAMS: ReadonlySet<string> = new Set(['spm'])
const AMAZON_TRACKING_PARAMS: ReadonlySet<string> = new Set([
  'tag',
  'ref_',
  'pd_rd_r',
  'pd_rd_w',
  'pd_rd_wg',
  'pf_rd_r',
  'pf_rd_p',
  'pf_rd_m',
  'pf_rd_s',
  'pf_rd_t',
  'pf_rd_i',
  'qid',
  'sr'
])
const ZHIHU_TRACKING_PARAMS: ReadonlySet<string> = new Set(['utm_psn', 'utm_oi', 'utm_id'])

const AMAZON_HOST_PATTERN = /(?:^|\.)amazon\.(?:[a-z]{2,3}|(?:co|com)\.[a-z]{2})$/

function matchesDomainOrSubdomain(hostname: string, rootDomain: string): boolean {
  return hostname === rootDomain || hostname.endsWith(`.${rootDomain}`)
}

function decodeQueryKey(rawKey: string): string {
  const withSpaces = rawKey.replace(/\+/g, ' ')
  try {
    return decodeURIComponent(withSpaces)
  } catch {
    return withSpaces
  }
}

function isHostSpecificTrackingParam(
  paramLower: string,
  hostname: string,
  pathname: string
): boolean {
  if (
    (matchesDomainOrSubdomain(hostname, 'youtube.com') ||
      matchesDomainOrSubdomain(hostname, 'youtu.be')) &&
    YOUTUBE_TRACKING_PARAMS.has(paramLower)
  ) {
    return true
  }

  if (hostname === 'open.spotify.com' && SPOTIFY_TRACKING_PARAMS.has(paramLower)) {
    return true
  }

  if (
    (matchesDomainOrSubdomain(hostname, 'x.com') ||
      matchesDomainOrSubdomain(hostname, 'twitter.com')) &&
    pathname.toLowerCase().includes('/status/') &&
    X_STATUS_TRACKING_PARAMS.has(paramLower)
  ) {
    return true
  }

  if (
    (matchesDomainOrSubdomain(hostname, 'bilibili.com') ||
      matchesDomainOrSubdomain(hostname, 'b23.tv')) &&
    BILIBILI_TRACKING_PARAMS.has(paramLower)
  ) {
    return true
  }

  if (
    ALIBABA_TRACKING_PARAMS.has(paramLower) &&
    ALIBABA_TRACKING_DOMAINS.some((domain) => matchesDomainOrSubdomain(hostname, domain))
  ) {
    return true
  }

  if (AMAZON_HOST_PATTERN.test(hostname) && AMAZON_TRACKING_PARAMS.has(paramLower)) {
    return true
  }

  if (
    matchesDomainOrSubdomain(hostname, 'zhihu.com') &&
    ZHIHU_TRACKING_PARAMS.has(paramLower)
  ) {
    return true
  }

  return false
}

function isTrackingParam(paramName: string, hostname: string, pathname: string): boolean {
  const paramLower = paramName.toLowerCase()
  if (!paramLower) {
    return false
  }

  if (TRACKING_PARAM_EXACT_SET.has(paramLower)) {
    return true
  }

  for (const prefix of TRACKING_PARAM_PREFIXES) {
    if (paramLower.startsWith(prefix) && paramLower.length > prefix.length) {
      return true
    }
  }

  return isHostSpecificTrackingParam(paramLower, hostname, pathname)
}

export function cleanTrackingUrl(rawUrl: string): UrlCleanResult {
  const unchangedResult: UrlCleanResult = {
    originalUrl: rawUrl,
    cleanedUrl: rawUrl,
    changed: false,
    removedParams: []
  }

  if (typeof rawUrl !== 'string') {
    return unchangedResult
  }

  const trimmedUrl = rawUrl.trim()
  if (!trimmedUrl) {
    return unchangedResult
  }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(trimmedUrl)
  } catch {
    return unchangedResult
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return unchangedResult
  }

  const hashIndex = trimmedUrl.indexOf('#')
  const beforeHash = hashIndex >= 0 ? trimmedUrl.slice(0, hashIndex) : trimmedUrl
  const hashSuffix = hashIndex >= 0 ? trimmedUrl.slice(hashIndex) : ''
  const queryIndex = beforeHash.indexOf('?')
  if (queryIndex < 0) {
    return unchangedResult
  }

  const basePart = beforeHash.slice(0, queryIndex)
  const rawQuery = beforeHash.slice(queryIndex + 1)
  if (!rawQuery) {
    return unchangedResult
  }

  const hostname = parsedUrl.hostname.toLowerCase()
  const pathname = parsedUrl.pathname
  const rawSegments = rawQuery.split('&')
  const keptSegments: string[] = []
  const removedParams: string[] = []

  for (const segment of rawSegments) {
    if (!segment) {
      continue
    }

    const equalsIndex = segment.indexOf('=')
    const rawKey = equalsIndex >= 0 ? segment.slice(0, equalsIndex) : segment
    const decodedKey = decodeQueryKey(rawKey)

    if (isTrackingParam(decodedKey, hostname, pathname)) {
      removedParams.push(decodedKey)
    } else {
      keptSegments.push(segment)
    }
  }

  if (removedParams.length === 0) {
    return unchangedResult
  }

  const cleanedQuery = keptSegments.length > 0 ? `?${keptSegments.join('&')}` : ''
  const cleanedUrl = `${basePart}${cleanedQuery}${hashSuffix}`

  return {
    originalUrl: rawUrl,
    cleanedUrl,
    changed: cleanedUrl !== rawUrl,
    removedParams
  }
}

export function scanBookmarksForTrackingUrls(
  bookmarks: Array<{ id: string; title: string; url: string; path?: string }>
): BookmarkUrlCleanCandidate[] {
  const candidates: BookmarkUrlCleanCandidate[] = []
  const existingUrlKeyToIds = new Map<string, Set<string>>()
  const claimedCleanedUrlKeys = new Map<string, string>()

  for (const bookmark of bookmarks) {
    const existingKey = buildDuplicateKey(bookmark.url)
    if (!existingKey) {
      continue
    }
    let bookmarkIds = existingUrlKeyToIds.get(existingKey)
    if (!bookmarkIds) {
      bookmarkIds = new Set<string>()
      existingUrlKeyToIds.set(existingKey, bookmarkIds)
    }
    bookmarkIds.add(bookmark.id)
  }

  for (const bookmark of bookmarks) {
    const cleanResult = cleanTrackingUrl(bookmark.url)
    if (!cleanResult.changed) {
      continue
    }

    const cleanedKey = buildDuplicateKey(cleanResult.cleanedUrl)
    let duplicateConflict: UrlCleanDuplicateConflict | undefined

    if (cleanedKey) {
      const existingIdsForTarget = existingUrlKeyToIds.get(cleanedKey)
      const conflictsWithExisting = Boolean(
        existingIdsForTarget &&
          (existingIdsForTarget.size > 1 || !existingIdsForTarget.has(bookmark.id))
      )
      if (conflictsWithExisting) {
        duplicateConflict = 'existing'
      } else {
        const claimedById = claimedCleanedUrlKeys.get(cleanedKey)
        if (claimedById && claimedById !== bookmark.id) {
          duplicateConflict = 'batch'
        } else {
          claimedCleanedUrlKeys.set(cleanedKey, bookmark.id)
        }
      }
    }

    const candidate: BookmarkUrlCleanCandidate = {
      bookmarkId: bookmark.id,
      title: bookmark.title,
      path: bookmark.path ?? '',
      originalUrl: cleanResult.originalUrl,
      cleanedUrl: cleanResult.cleanedUrl,
      removedParams: cleanResult.removedParams
    }
    if (duplicateConflict) {
      candidate.duplicateConflict = duplicateConflict
    }

    candidates.push(candidate)
  }

  return candidates
}

function hasChromeLocalStorage(): boolean {
  const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome
  return Boolean(
    chromeApi?.storage?.local &&
      typeof chromeApi.storage.local.get === 'function' &&
      typeof chromeApi.storage.local.set === 'function'
  )
}

export async function loadAutoCleanOnCreateEnabled(): Promise<boolean> {
  if (!hasChromeLocalStorage()) {
    return false
  }
  try {
    const stored = await getLocalStorage([AUTO_CLEAN_ON_CREATE_STORAGE_KEY])
    return stored[AUTO_CLEAN_ON_CREATE_STORAGE_KEY] === true
  } catch {
    return false
  }
}

export async function saveAutoCleanOnCreateEnabled(enabled: boolean): Promise<boolean> {
  const normalized = Boolean(enabled)
  if (hasChromeLocalStorage()) {
    await setLocalStorage({ [AUTO_CLEAN_ON_CREATE_STORAGE_KEY]: normalized })
  }
  return normalized
}
