import { cleanTrackingUrl } from '../shared/url-cleaner.js'

export const BOOKMARK_BADGE_ENABLED_STORAGE_KEY = 'curatorBookmarkBadgeEnabled'
export const BOOKMARK_BADGE_TEXT = '★'

export interface BookmarkSearchEntry {
  url?: string
}

export interface BookmarkTreeNodeLike {
  url?: string
  children?: BookmarkTreeNodeLike[]
}

export interface BookmarkedUrlIndex {
  hasUrl: (url: string | undefined) => Promise<boolean>
  invalidate: () => void
  isWarm: () => boolean
}

export interface IsUrlBookmarkedDeps {
  searchBookmarks: (query: { url?: string } | string) => Promise<BookmarkSearchEntry[]>
}

export interface TabBookmarkBadgeTextDetails {
  tabId: number
  text?: string
}

export interface SyncTabBookmarkBadgeDeps {
  searchBookmarks?: (query: { url?: string } | string) => Promise<BookmarkSearchEntry[]>
  hasBookmarkedUrl?: (url: string | undefined) => Promise<boolean> | boolean
  isEnabled?: () => Promise<boolean> | boolean
  hasActiveGlobalBadge?: () => Promise<boolean> | boolean
  shouldApply?: () => Promise<boolean> | boolean
  backgroundColor?: string
  textColor?: string
  setBadgeText: (details: TabBookmarkBadgeTextDetails) => Promise<unknown> | void
  setBadgeBackgroundColor?: (details: { tabId: number; color: string }) => Promise<unknown> | void
  setBadgeTextColor?: (details: { tabId: number; color: string }) => Promise<unknown> | void
}

export interface SyncTabBookmarkBadgeResult {
  enabled: boolean
  bookmarked: boolean
  badgeText: string
  applied: boolean
}

export function resolveBookmarkBadgeEnabled(storedValue: unknown): boolean {
  return storedValue !== false
}

export function normalizeUrlForBookmarkMatch(rawUrl: string): string {
  const trimmedUrl = String(rawUrl ?? '').trim()
  if (!trimmedUrl) {
    return ''
  }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(trimmedUrl)
  } catch {
    return ''
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return ''
  }

  if (!parsedUrl.hostname) {
    return ''
  }

  parsedUrl.hash = ''
  const normalizedPath = parsedUrl.pathname === '/' ? '' : parsedUrl.pathname
  return `${parsedUrl.protocol}//${parsedUrl.host}${normalizedPath}${parsedUrl.search}`
}

export function collectNormalizedBookmarkUrlsFromTree(
  roots: readonly BookmarkTreeNodeLike[]
): Set<string> {
  const normalizedUrls = new Set<string>()
  const stack: BookmarkTreeNodeLike[] = []

  for (let index = roots.length - 1; index >= 0; index -= 1) {
    const rootNode = roots[index]
    if (rootNode) {
      stack.push(rootNode)
    }
  }

  while (stack.length > 0) {
    const currentNode = stack.pop()!
    if (typeof currentNode.url === 'string' && currentNode.url) {
      const normalizedUrl = normalizeUrlForBookmarkMatch(currentNode.url)
      if (normalizedUrl) {
        normalizedUrls.add(normalizedUrl)
      }
      const cleanedEntry = cleanTrackingUrl(currentNode.url)
      if (cleanedEntry.changed) {
        const normalizedCleaned = normalizeUrlForBookmarkMatch(cleanedEntry.cleanedUrl)
        if (normalizedCleaned) {
          normalizedUrls.add(normalizedCleaned)
        }
      }
    }

    const children = currentNode.children
    if (Array.isArray(children) && children.length > 0) {
      for (let index = children.length - 1; index >= 0; index -= 1) {
        const childNode = children[index]
        if (childNode) {
          stack.push(childNode)
        }
      }
    }
  }

  return normalizedUrls
}

export function isUrlInBookmarkedSet(
  url: string | undefined,
  bookmarkedUrls: ReadonlySet<string>
): boolean {
  const exactUrl = String(url ?? '').trim()
  const normalizedTarget = normalizeUrlForBookmarkMatch(exactUrl)
  if (!normalizedTarget) {
    return false
  }
  if (bookmarkedUrls.has(normalizedTarget)) {
    return true
  }
  const cleanedTarget = cleanTrackingUrl(exactUrl)
  if (cleanedTarget.changed) {
    const normalizedCleaned = normalizeUrlForBookmarkMatch(cleanedTarget.cleanedUrl)
    if (normalizedCleaned && bookmarkedUrls.has(normalizedCleaned)) {
      return true
    }
  }
  return false
}

export function createBookmarkedUrlIndex(
  getTree: () => Promise<BookmarkTreeNodeLike[]>
): BookmarkedUrlIndex {
  let cachedUrls: Set<string> | null = null
  let pendingBuild: Promise<Set<string>> | null = null
  let cacheVersion = 0

  const loadUrlSet = async (): Promise<Set<string>> => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (cachedUrls !== null) {
        return cachedUrls
      }
      const startVersion = cacheVersion
      if (!pendingBuild) {
        const buildPromise = Promise.resolve(getTree())
          .then((roots) => {
            const builtSet = collectNormalizedBookmarkUrlsFromTree(
              Array.isArray(roots) ? roots : []
            )
            if (cacheVersion === startVersion) {
              cachedUrls = builtSet
            }
            return builtSet
          })
          .finally(() => {
            if (pendingBuild === buildPromise) {
              pendingBuild = null
            }
          })
        pendingBuild = buildPromise
      }
      const resolvedSet = await pendingBuild
      if (cacheVersion === startVersion) {
        return resolvedSet
      }
    }
    return cachedUrls ?? new Set<string>()
  }

  return {
    async hasUrl(url: string | undefined): Promise<boolean> {
      const normalizedTarget = normalizeUrlForBookmarkMatch(String(url ?? ''))
      if (!normalizedTarget) {
        return false
      }
      if (cachedUrls !== null) {
        return isUrlInBookmarkedSet(url, cachedUrls)
      }
      const urlSet = await loadUrlSet()
      return isUrlInBookmarkedSet(url, urlSet)
    },
    invalidate(): void {
      cacheVersion += 1
      cachedUrls = null
      pendingBuild = null
    },
    isWarm(): boolean {
      return cachedUrls !== null
    }
  }
}

function buildFallbackBookmarkSearchUrls(
  exactUrl: string,
  normalizedTarget: string,
  cleanedUrl?: string
): string[] {
  const candidates: string[] = []
  const seenCandidates = new Set<string>([exactUrl])

  const pushCandidate = (candidateUrl: string) => {
    if (!candidateUrl || seenCandidates.has(candidateUrl)) {
      return
    }
    seenCandidates.add(candidateUrl)
    candidates.push(candidateUrl)
  }

  const pushVariants = (sourceUrl: string, normalizedSource: string) => {
    pushCandidate(sourceUrl)
    const hashIndex = sourceUrl.indexOf('#')
    if (hashIndex >= 0) {
      pushCandidate(sourceUrl.slice(0, hashIndex))
    }

    try {
      const parsedUrl = new URL(sourceUrl)
      parsedUrl.hash = ''
      pushCandidate(parsedUrl.href)
    } catch {
      return
    }

    pushCandidate(normalizedSource)
  }

  pushVariants(exactUrl, normalizedTarget)

  if (cleanedUrl && cleanedUrl !== exactUrl) {
    const normalizedCleaned = normalizeUrlForBookmarkMatch(cleanedUrl)
    if (normalizedCleaned) {
      pushVariants(cleanedUrl, normalizedCleaned)
    }
  }

  return candidates
}

function hasMatchingBookmarkUrl(
  results: BookmarkSearchEntry[] | undefined,
  acceptedNormalizedTargets: ReadonlySet<string>
): boolean {
  if (!Array.isArray(results) || results.length === 0) {
    return false
  }
  return results.some((entry) => {
    if (typeof entry?.url !== 'string') {
      return false
    }
    const normalizedEntry = normalizeUrlForBookmarkMatch(entry.url)
    if (!normalizedEntry) {
      return false
    }
    if (acceptedNormalizedTargets.has(normalizedEntry)) {
      return true
    }
    const cleanedEntry = cleanTrackingUrl(entry.url)
    if (cleanedEntry.changed) {
      const normalizedCleanedEntry = normalizeUrlForBookmarkMatch(cleanedEntry.cleanedUrl)
      if (normalizedCleanedEntry && acceptedNormalizedTargets.has(normalizedCleanedEntry)) {
        return true
      }
    }
    return false
  })
}

export async function isUrlBookmarked(
  url: string | undefined,
  deps: IsUrlBookmarkedDeps
): Promise<boolean> {
  const exactUrl = String(url ?? '').trim()
  const normalizedTarget = normalizeUrlForBookmarkMatch(exactUrl)
  if (!normalizedTarget) {
    return false
  }

  const acceptedNormalizedTargets = new Set<string>([normalizedTarget])
  const cleanedTarget = cleanTrackingUrl(exactUrl)
  if (cleanedTarget.changed) {
    const normalizedCleaned = normalizeUrlForBookmarkMatch(cleanedTarget.cleanedUrl)
    if (normalizedCleaned) {
      acceptedNormalizedTargets.add(normalizedCleaned)
    }
  }

  const exactResults = await deps.searchBookmarks({ url: exactUrl })
  if (hasMatchingBookmarkUrl(exactResults, acceptedNormalizedTargets)) {
    return true
  }

  const fallbackUrls = buildFallbackBookmarkSearchUrls(
    exactUrl,
    normalizedTarget,
    cleanedTarget.changed ? cleanedTarget.cleanedUrl : undefined
  )
  for (const candidateUrl of fallbackUrls) {
    const fallbackResults = await deps.searchBookmarks({ url: candidateUrl })
    if (hasMatchingBookmarkUrl(fallbackResults, acceptedNormalizedTargets)) {
      return true
    }
  }

  return false
}

async function clearTabBookmarkBadgeOverride(
  tabId: number,
  setBadgeText: SyncTabBookmarkBadgeDeps['setBadgeText']
): Promise<void> {
  try {
    await setBadgeText({ tabId })
  } catch (primaryError) {
    try {
      await setBadgeText({ tabId, text: '' })
    } catch {
      throw primaryError
    }
  }
}

async function canApplyTabBadgeUpdate(
  shouldApply: SyncTabBookmarkBadgeDeps['shouldApply']
): Promise<boolean> {
  if (typeof shouldApply !== 'function') {
    return true
  }
  try {
    return Boolean(await shouldApply())
  } catch {
    return false
  }
}

export async function syncTabBookmarkBadge(
  tabId: number,
  url: string | undefined,
  deps: SyncTabBookmarkBadgeDeps
): Promise<SyncTabBookmarkBadgeResult> {
  if (!Number.isInteger(tabId) || tabId < 0) {
    return {
      enabled: false,
      bookmarked: false,
      badgeText: '',
      applied: false
    }
  }

  const enabled = typeof deps.isEnabled === 'function' ? Boolean(await deps.isEnabled()) : true
  if (!enabled) {
    if (!(await canApplyTabBadgeUpdate(deps.shouldApply))) {
      return {
        enabled: false,
        bookmarked: false,
        badgeText: '',
        applied: false
      }
    }
    try {
      await clearTabBookmarkBadgeOverride(tabId, deps.setBadgeText)
      return {
        enabled: false,
        bookmarked: false,
        badgeText: '',
        applied: true
      }
    } catch {
      return {
        enabled: false,
        bookmarked: false,
        badgeText: '',
        applied: false
      }
    }
  }

  const globalBadgeActive = typeof deps.hasActiveGlobalBadge === 'function'
    ? Boolean(await deps.hasActiveGlobalBadge())
    : false
  if (globalBadgeActive) {
    if (!(await canApplyTabBadgeUpdate(deps.shouldApply))) {
      return {
        enabled: true,
        bookmarked: false,
        badgeText: '',
        applied: false
      }
    }
    try {
      await clearTabBookmarkBadgeOverride(tabId, deps.setBadgeText)
      return {
        enabled: true,
        bookmarked: false,
        badgeText: '',
        applied: true
      }
    } catch {
      return {
        enabled: true,
        bookmarked: false,
        badgeText: '',
        applied: false
      }
    }
  }

  let bookmarked = false
  try {
    if (typeof deps.hasBookmarkedUrl === 'function') {
      bookmarked = normalizeUrlForBookmarkMatch(String(url ?? ''))
        ? Boolean(await deps.hasBookmarkedUrl(url))
        : false
    } else if (typeof deps.searchBookmarks === 'function') {
      bookmarked = await isUrlBookmarked(url, { searchBookmarks: deps.searchBookmarks })
    }
  } catch {
    bookmarked = false
  }

  if (!(await canApplyTabBadgeUpdate(deps.shouldApply))) {
    return {
      enabled: true,
      bookmarked,
      badgeText: '',
      applied: false
    }
  }

  const globalBadgeActiveAfterLookup = typeof deps.hasActiveGlobalBadge === 'function'
    ? Boolean(await deps.hasActiveGlobalBadge())
    : false
  if (!bookmarked || globalBadgeActiveAfterLookup) {
    try {
      await clearTabBookmarkBadgeOverride(tabId, deps.setBadgeText)
      return {
        enabled: true,
        bookmarked,
        badgeText: '',
        applied: true
      }
    } catch {
      return {
        enabled: true,
        bookmarked,
        badgeText: '',
        applied: false
      }
    }
  }

  const badgeText = BOOKMARK_BADGE_TEXT
  try {
    await deps.setBadgeText({ tabId, text: badgeText })
    if (deps.backgroundColor && typeof deps.setBadgeBackgroundColor === 'function') {
      await deps.setBadgeBackgroundColor({ tabId, color: deps.backgroundColor })
    }
    if (deps.textColor && typeof deps.setBadgeTextColor === 'function') {
      try {
        await deps.setBadgeTextColor({ tabId, color: deps.textColor })
      } catch {
        return {
          enabled: true,
          bookmarked,
          badgeText,
          applied: true
        }
      }
    }
    return {
      enabled: true,
      bookmarked,
      badgeText,
      applied: true
    }
  } catch {
    return {
      enabled: true,
      bookmarked,
      badgeText,
      applied: false
    }
  }
}
