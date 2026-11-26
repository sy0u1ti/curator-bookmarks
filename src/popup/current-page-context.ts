import { normalizeReadLaterUrl, type ReadLaterItem } from '../shared/read-later.js'
import { matchesSearchSiteFilter } from '../shared/search-query.js'
import { extractDomain, extractUrlIdentity } from '../shared/text.js'
import { cleanTrackingUrl } from '../shared/url-cleaner.js'

export interface CurrentPageBookmarkCandidate {
  id: string
  url?: string
  duplicateKey?: string
  domain?: string
}

export interface CurrentPageBookmarkMatch<T extends CurrentPageBookmarkCandidate> {
  bookmark: T
  matchedViaTrackingClean: boolean
}

export function resolveCleanHttpUrl(rawUrl: unknown): string {
  const trimmed = String(rawUrl ?? '').trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return trimmed
    }
  } catch {
    return trimmed
  }
  return cleanTrackingUrl(trimmed).cleanedUrl
}

export function buildCanonicalBookmarkMatchKey(rawUrl: unknown): string {
  const trimmed = String(rawUrl ?? '').trim()
  if (!trimmed) return ''
  const cleaned = resolveCleanHttpUrl(trimmed)
  return extractUrlIdentity(cleaned).duplicateKey
}

export function buildCanonicalBookmarkDuplicateKeyMap<T extends CurrentPageBookmarkCandidate>(
  bookmarks: readonly T[]
): Map<string, T> {
  const map = new Map<string, T>()
  for (const bookmark of bookmarks) {
    const key = buildCanonicalBookmarkMatchKey(bookmark.url)
    if (key && !map.has(key)) {
      map.set(key, bookmark)
    }
  }
  return map
}

export function findCurrentPageBookmarkMatch<T extends CurrentPageBookmarkCandidate>(
  currentUrl: string,
  exactDuplicateKeyMap: ReadonlyMap<string, T>,
  canonicalDuplicateKeyMap: ReadonlyMap<string, T>
): CurrentPageBookmarkMatch<T> | null {
  const trimmed = String(currentUrl || '').trim()
  if (!trimmed) return null
  const exactKey = extractUrlIdentity(trimmed).duplicateKey
  if (exactKey) {
    const exactMatch = exactDuplicateKeyMap.get(exactKey)
    if (exactMatch) {
      return { bookmark: exactMatch, matchedViaTrackingClean: false }
    }
  }
  const canonicalKey = buildCanonicalBookmarkMatchKey(trimmed)
  if (!canonicalKey) return null
  const canonicalMatch = canonicalDuplicateKeyMap.get(canonicalKey)
  if (!canonicalMatch) return null
  const matchedViaTrackingClean =
    canonicalKey !== exactKey ||
    Boolean(canonicalMatch.duplicateKey && canonicalMatch.duplicateKey !== exactKey)
  return { bookmark: canonicalMatch, matchedViaTrackingClean }
}

export function countSameDomainBookmarks(
  currentUrl: string,
  bookmarks: ReadonlyArray<{ url?: string; domain?: string }>
): { domain: string; count: number } {
  const trimmed = String(currentUrl || '').trim()
  if (!trimmed) return { domain: '', count: 0 }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { domain: '', count: 0 }
    }
  } catch {
    return { domain: '', count: 0 }
  }
  const domain = extractDomain(trimmed)
  if (!domain) return { domain: '', count: 0 }
  let count = 0
  for (const bookmark of bookmarks) {
    if (matchesSearchSiteFilter(domain, bookmark.domain || '', bookmark.url || '')) {
      count += 1
    }
  }
  return { domain, count }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildSiteTokenRegex(domain: string): RegExp {
  return new RegExp(
    `(^|\\s)(?:site|domain|站点|域名):(?:www\\.)?${escapeRegExp(domain)}(?=\\s|$)`,
    'gi'
  )
}

export function isSiteFilterActiveInQuery(query: string, domain: string): boolean {
  const normalizedDomain = String(domain || '').trim().toLowerCase().replace(/^www\./, '')
  if (!normalizedDomain) return false
  return buildSiteTokenRegex(normalizedDomain).test(String(query || ''))
}

export function toggleSiteDomainFilterQuery(
  currentQuery: string,
  domain: string
): { nextQuery: string; active: boolean } {
  const normalizedDomain = String(domain || '').trim().toLowerCase().replace(/^www\./, '')
  const trimmedQuery = String(currentQuery || '').trim()
  if (!normalizedDomain) {
    return { nextQuery: trimmedQuery, active: false }
  }
  const tokenRe = buildSiteTokenRegex(normalizedDomain)
  if (tokenRe.test(trimmedQuery)) {
    const stripped = trimmedQuery
      .replace(tokenRe, '$1')
      .replace(/\s+/g, ' ')
      .trim()
    return { nextQuery: stripped, active: false }
  }
  const siteToken = `site:${normalizedDomain}`
  return {
    nextQuery: trimmedQuery ? `${siteToken} ${trimmedQuery}` : siteToken,
    active: true
  }
}

export function findActiveReadLaterMatch(
  currentUrl: string,
  items: ReadonlyArray<ReadLaterItem>
): ReadLaterItem | null {
  const trimmed = String(currentUrl || '').trim()
  if (!trimmed || !items.length) return null
  const candidateKeys = new Set<string>()
  const rawNorm = normalizeReadLaterUrl(trimmed)
  if (rawNorm) candidateKeys.add(rawNorm.canonicalKey)
  const cleanNorm = normalizeReadLaterUrl(resolveCleanHttpUrl(trimmed))
  if (cleanNorm) candidateKeys.add(cleanNorm.canonicalKey)
  if (!candidateKeys.size) return null

  for (const item of items) {
    if (item.readAt !== null) continue
    const itemNorm = normalizeReadLaterUrl(item.url)
    if (itemNorm && candidateKeys.has(itemNorm.canonicalKey)) {
      return item
    }
    const itemCleanNorm = normalizeReadLaterUrl(resolveCleanHttpUrl(item.url))
    if (itemCleanNorm && candidateKeys.has(itemCleanNorm.canonicalKey)) {
      return item
    }
  }
  return null
}
