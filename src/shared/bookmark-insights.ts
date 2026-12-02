import { getEffectiveBookmarkTags, type BookmarkTagRecord } from './bookmark-tags.js'
import { isBookmarkInFolderSet } from './duplicate-scope.js'
import { buildDuplicateKey, extractDomain } from './text.js'
import { cleanTrackingUrl } from './url-cleaner.js'

export interface BookmarkInsightFolder {
  id: string
  title: string
  path?: string
  depth?: number
  bookmarkCount?: number
  directBookmarkCount?: number
  subtreeBookmarkCount?: number
  childFolderCount?: number
}

export interface BookmarkInsightsInput {
  bookmarks: Array<{
    id: string
    title: string
    url: string
    domain?: string
    path?: string
    parentId?: string
    ancestorIds?: string[]
    duplicateKey?: string
    dateAdded?: number
  }>
  folders: BookmarkInsightFolder[]
  // Bookmarks inside these folders are left out of duplicate counts only,
  // matching duplicate detection (New Tab shortcut folders mirror bookmarks).
  duplicateExcludedFolderIds?: Iterable<string>
  tagRecords?: Record<
    string,
    {
      tags?: string[]
      manualTags?: string[]
      summary?: string
      notes?: string
    }
  >
  now?: number
}

export interface DomainStat {
  domain: string
  count: number
  percentage: number
}

export interface FolderSizeStat {
  id: string
  title: string
  path: string
  count: number
  depth: number
}

export interface MonthlyGrowthStat {
  month: string
  count: number
}

export interface StaleBookmarkInsightItem {
  id: string
  title: string
  url: string
  domain: string
  folderPath: string
  ageDays: number
}

export interface StaleBookmarksSummary {
  staleCount: number
  staleBookmarks: StaleBookmarkInsightItem[]
}

export interface BookmarkLibraryInsights {
  totalBookmarks: number
  totalFolders: number
  uniqueDomains: number
  maxFolderDepth: number
  taggedCount: number
  untaggedCount: number
  tagCoveragePercent: number
  duplicateBookmarkCount: number
  duplicateGroupCount: number
  emptyFolderCount: number
  insecureHttpCount: number
  addedLast30Days: number
  topDomains: DomainStat[]
  largestFolders: FolderSizeStat[]
  monthlyGrowth: MonthlyGrowthStat[]
  healthScore: number
}

export interface BookmarkLibraryOverview {
  insights: BookmarkLibraryInsights
  staleSummary: StaleBookmarksSummary
  trackingUrlCount: number
  trackingParamCount: number
}

const TOP_DOMAINS_LIMIT = 10
const LARGEST_FOLDERS_LIMIT = 10
const MONTHLY_GROWTH_LIMIT = 12
const STALE_BOOKMARKS_LIMIT = 12
const STALE_BOOKMARK_DAYS_THRESHOLD = 180
const MS_PER_DAY = 24 * 60 * 60 * 1000
const THIRTY_DAYS_MS = 30 * MS_PER_DAY
const CHROME_ROOT_FOLDER_IDS = new Set(['0', '1', '2', '3'])
const SIMPLE_HOSTNAME_PATTERN = /^[a-z0-9.-]+$/

const HEALTH_DUPLICATE_WEIGHT = 30
const HEALTH_EMPTY_FOLDER_WEIGHT = 20
const HEALTH_HTTPS_WEIGHT = 25
const HEALTH_TAG_COVERAGE_WEIGHT = 25

function roundToOneDecimal(value: number): number {
  return Math.round(value * 10) / 10
}

function splitPathSegments(pathValue: string | undefined): string[] {
  return String(pathValue ?? '')
    .split(/\s*(?:\/|>|›|»|\\)\s*/g)
    .map((segment) => segment.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
}

function normalizeCanonicalPath(pathValue: string | undefined): string {
  return splitPathSegments(pathValue).join(' / ')
}

function normalizeBookmarkDomain(domainValue: string | undefined, urlValue: string): string {
  const rawDomain = String(domainValue ?? '').trim()
  if (rawDomain) {
    if (
      SIMPLE_HOSTNAME_PATTERN.test(rawDomain) &&
      !rawDomain.startsWith('www.') &&
      rawDomain[0] !== '.' &&
      rawDomain[rawDomain.length - 1] !== '.' &&
      !rawDomain.includes('..')
    ) {
      return rawDomain
    }
    const candidateWithScheme = /^https?:\/\//i.test(rawDomain)
      ? rawDomain
      : `https://${rawDomain}`
    const parsedDomain = extractDomain(candidateWithScheme)
    if (parsedDomain) {
      return parsedDomain
    }
    return rawDomain.replace(/^www\./i, '').toLowerCase()
  }

  return extractDomain(urlValue)
}

function isInsecureHttpUrl(urlValue: string): boolean {
  const trimmedUrl = String(urlValue ?? '').trim()
  if (trimmedUrl.length < 5) {
    return false
  }
  const prefix = trimmedUrl.slice(0, 5).toLowerCase()
  if (prefix !== 'http:') {
    return false
  }

  try {
    return new URL(trimmedUrl).protocol === 'http:'
  } catch {
    return trimmedUrl.slice(0, 7).toLowerCase() === 'http://'
  }
}

function hasValidTags(
  tagRecord:
    | {
        tags?: string[]
        manualTags?: string[]
        summary?: string
        notes?: string
      }
    | undefined
): boolean {
  if (!tagRecord) {
    return false
  }

  return getEffectiveBookmarkTags(tagRecord as BookmarkTagRecord).length > 0
}

function formatLocalMonth(timestampMs: number): string | null {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) {
    return null
  }

  const date = new Date(timestampMs)
  if (Number.isNaN(date.getTime())) {
    return null
  }

  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  return `${year}-${month}`
}

function clampScore(value: number): number {
  if (!Number.isFinite(value)) {
    return 0
  }
  return Math.max(0, Math.min(100, Math.round(value)))
}

interface StaleBookmarkCandidate extends StaleBookmarkInsightItem {
  dateAdded: number
}

function compareStaleBookmarkTie(
  leftCandidate: StaleBookmarkCandidate,
  rightCandidate: StaleBookmarkCandidate
): number {
  const titleCompare = leftCandidate.title.localeCompare(rightCandidate.title)
  if (titleCompare !== 0) {
    return titleCompare
  }
  return leftCandidate.id.localeCompare(rightCandidate.id)
}

function compareStaleBookmarkCandidates(
  leftCandidate: StaleBookmarkCandidate,
  rightCandidate: StaleBookmarkCandidate
): number {
  if (leftCandidate.dateAdded !== rightCandidate.dateAdded) {
    return leftCandidate.dateAdded - rightCandidate.dateAdded
  }
  return compareStaleBookmarkTie(leftCandidate, rightCandidate)
}

function bubbleCandidateLeft(
  candidates: StaleBookmarkCandidate[],
  startIndex: number
): void {
  let cursor = startIndex
  while (cursor > 0) {
    const previous = candidates[cursor - 1]
    const current = candidates[cursor]
    const isBefore =
      current.dateAdded < previous.dateAdded ||
      (current.dateAdded === previous.dateAdded && compareStaleBookmarkTie(current, previous) < 0)
    if (!isBefore) {
      break
    }
    candidates[cursor - 1] = current
    candidates[cursor] = previous
    cursor -= 1
  }
}

function selectTopByNumericCount<TItem>(
  items: readonly TItem[],
  limit: number,
  getCount: (item: TItem) => number,
  compareTie: (leftItem: TItem, rightItem: TItem) => number
): TItem[] {
  if (limit <= 0 || items.length === 0) {
    return []
  }
  const compareItems = (leftItem: TItem, rightItem: TItem): number => {
    const countDiff = getCount(rightItem) - getCount(leftItem)
    if (countDiff !== 0) {
      return countDiff
    }
    return compareTie(leftItem, rightItem)
  }
  if (items.length <= limit * 2) {
    return [...items].sort(compareItems).slice(0, limit)
  }

  const selected: TItem[] = []
  let cutoffCount = -Infinity

  for (const item of items) {
    const count = getCount(item)
    if (selected.length < limit) {
      selected.push(item)
      if (selected.length === limit) {
        selected.sort(compareItems)
        cutoffCount = getCount(selected[limit - 1])
      }
      continue
    }
    if (count < cutoffCount) {
      continue
    }
    const worstItem = selected[limit - 1]
    if (count === cutoffCount && compareTie(item, worstItem) >= 0) {
      continue
    }
    selected[limit - 1] = item
    let cursor = limit - 1
    while (cursor > 0) {
      const previous = selected[cursor - 1]
      const current = selected[cursor]
      const previousCount = getCount(previous)
      const currentCount = getCount(current)
      const shouldSwap =
        currentCount > previousCount ||
        (currentCount === previousCount && compareTie(current, previous) < 0)
      if (!shouldSwap) {
        break
      }
      selected[cursor - 1] = current
      selected[cursor] = previous
      cursor -= 1
    }
    cutoffCount = getCount(selected[limit - 1])
  }

  if (selected.length < limit) {
    selected.sort(compareItems)
  }
  return selected
}

export function selectOldestStaleBookmarks(
  bookmarks: BookmarkInsightsInput['bookmarks'],
  now: number = Date.now(),
  limit: number = STALE_BOOKMARKS_LIMIT
): StaleBookmarksSummary {
  const inputBookmarks = Array.isArray(bookmarks) ? bookmarks : []
  const referenceNow = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
  const staleThresholdMs = STALE_BOOKMARK_DAYS_THRESHOLD * MS_PER_DAY
  const safeLimit = Math.max(0, Math.floor(limit))

  let staleCount = 0
  const topCandidates: StaleBookmarkCandidate[] = []
  let worstDateAdded = Infinity

  for (const bookmark of inputBookmarks) {
    const dateAdded = bookmark?.dateAdded
    if (typeof dateAdded !== 'number' || !Number.isFinite(dateAdded) || dateAdded <= 0) {
      continue
    }
    const ageMs = referenceNow - dateAdded
    if (ageMs <= staleThresholdMs) {
      continue
    }
    staleCount += 1
    if (safeLimit === 0) {
      continue
    }
    if (topCandidates.length >= safeLimit && dateAdded > worstDateAdded) {
      continue
    }

    const rawUrl = String(bookmark.url ?? '').trim()
    const resolvedDomain = normalizeBookmarkDomain(bookmark.domain, rawUrl)
    const candidate: StaleBookmarkCandidate = {
      id: String(bookmark.id),
      title: String(bookmark.title ?? '').trim() || rawUrl,
      url: rawUrl,
      domain: resolvedDomain,
      folderPath: String(bookmark.path ?? '').trim(),
      ageDays: Math.floor(ageMs / MS_PER_DAY),
      dateAdded
    }

    if (topCandidates.length < safeLimit) {
      topCandidates.push(candidate)
      if (topCandidates.length === safeLimit) {
        topCandidates.sort(compareStaleBookmarkCandidates)
        worstDateAdded = topCandidates[safeLimit - 1].dateAdded
      }
      continue
    }

    const worstCandidate = topCandidates[safeLimit - 1]
    if (dateAdded === worstDateAdded && compareStaleBookmarkTie(candidate, worstCandidate) >= 0) {
      continue
    }
    topCandidates[safeLimit - 1] = candidate
    bubbleCandidateLeft(topCandidates, safeLimit - 1)
    worstDateAdded = topCandidates[safeLimit - 1].dateAdded
  }

  if (topCandidates.length > 1 && topCandidates.length < safeLimit) {
    topCandidates.sort(compareStaleBookmarkCandidates)
  }

  return {
    staleCount,
    staleBookmarks: topCandidates.map(({ id, title, url, domain, folderPath, ageDays }) => ({
      id,
      title,
      url,
      domain,
      folderPath,
      ageDays
    }))
  }
}

function computeInsightsInternal(
  input: BookmarkInsightsInput,
  options: { includeExtras: boolean }
): BookmarkLibraryOverview {
  const bookmarks = Array.isArray(input.bookmarks) ? input.bookmarks : []
  const folders = Array.isArray(input.folders) ? input.folders : []
  const tagRecords = input.tagRecords ?? {}
  const referenceNow =
    typeof input.now === 'number' && Number.isFinite(input.now) ? input.now : Date.now()
  const thirtyDaysCutoff = referenceNow - THIRTY_DAYS_MS
  const staleThresholdMs = STALE_BOOKMARK_DAYS_THRESHOLD * MS_PER_DAY

  const totalBookmarks = bookmarks.length
  const userFolders = folders.filter(
    (folder) => !CHROME_ROOT_FOLDER_IDS.has(String(folder.id ?? '').trim())
  )
  const totalFolders = userFolders.length

  let needsFallbackFolderCounts = false
  let needsInferredChildFolderCounts = false
  for (const folder of userFolders) {
    const hasExplicitBookmarkCount =
      typeof folder.bookmarkCount === 'number' && Number.isFinite(folder.bookmarkCount)
    const hasExplicitDirectCount =
      typeof folder.directBookmarkCount === 'number' &&
      Number.isFinite(folder.directBookmarkCount)
    const hasExplicitSubtreeCount =
      typeof folder.subtreeBookmarkCount === 'number' &&
      Number.isFinite(folder.subtreeBookmarkCount)
    if (!hasExplicitSubtreeCount && !hasExplicitBookmarkCount && !hasExplicitDirectCount) {
      needsFallbackFolderCounts = true
    }
    if (!(typeof folder.childFolderCount === 'number' && Number.isFinite(folder.childFolderCount))) {
      needsInferredChildFolderCounts = true
    }
    if (needsFallbackFolderCounts && needsInferredChildFolderCounts) {
      break
    }
  }

  const duplicateExcludedFolderIds = new Set(
    [...(input.duplicateExcludedFolderIds ?? [])].flatMap((folderId) => {
      const normalizedId = String(folderId ?? '').trim()
      return normalizedId ? [normalizedId] : []
    })
  )
  const domainCounts = new Map<string, number>()
  const duplicateKeyCounts = new Map<string, number>()
  const monthCounts = new Map<string, number>()
  const bookmarkCountByParentId = needsFallbackFolderCounts ? new Map<string, number>() : null
  const bookmarkCountByPath = needsFallbackFolderCounts ? new Map<string, number>() : null

  let taggedCount = 0
  let insecureHttpCount = 0
  let addedLast30Days = 0
  let staleCount = 0
  let trackingUrlCount = 0
  let trackingParamCount = 0
  const topStaleCandidates: StaleBookmarkCandidate[] = []
  let worstStaleDateAdded = Infinity

  for (const bookmark of bookmarks) {
    const domain = normalizeBookmarkDomain(bookmark.domain, bookmark.url)
    if (domain) {
      domainCounts.set(domain, (domainCounts.get(domain) ?? 0) + 1)
    }

    const explicitDuplicateKey = String(bookmark.duplicateKey ?? '').trim()
    const duplicateKey = explicitDuplicateKey || buildDuplicateKey(bookmark.url)
    if (duplicateKey && !isBookmarkInFolderSet(bookmark, duplicateExcludedFolderIds)) {
      duplicateKeyCounts.set(duplicateKey, (duplicateKeyCounts.get(duplicateKey) ?? 0) + 1)
    }

    if (hasValidTags(tagRecords[bookmark.id])) {
      taggedCount += 1
    }

    if (isInsecureHttpUrl(bookmark.url)) {
      insecureHttpCount += 1
    }

    if (options.includeExtras && typeof bookmark.url === 'string' && bookmark.url.includes('?')) {
      const cleanResult = cleanTrackingUrl(bookmark.url)
      if (cleanResult.changed) {
        trackingUrlCount += 1
        trackingParamCount += cleanResult.removedParams.length
      }
    }

    const dateAdded = bookmark.dateAdded
    if (typeof dateAdded === 'number' && Number.isFinite(dateAdded)) {
      if (dateAdded >= thirtyDaysCutoff && dateAdded <= referenceNow) {
        addedLast30Days += 1
      }

      if (dateAdded <= referenceNow) {
        const monthKey = formatLocalMonth(dateAdded)
        if (monthKey) {
          monthCounts.set(monthKey, (monthCounts.get(monthKey) ?? 0) + 1)
        }
      }

      if (options.includeExtras && dateAdded > 0) {
        const ageMs = referenceNow - dateAdded
        if (ageMs > staleThresholdMs) {
          staleCount += 1
          if (topStaleCandidates.length < STALE_BOOKMARKS_LIMIT || dateAdded <= worstStaleDateAdded) {
            const rawUrl = String(bookmark.url ?? '').trim()
            const candidate: StaleBookmarkCandidate = {
              id: String(bookmark.id),
              title: String(bookmark.title ?? '').trim() || rawUrl,
              url: rawUrl,
              domain,
              folderPath: String(bookmark.path ?? '').trim(),
              ageDays: Math.floor(ageMs / MS_PER_DAY),
              dateAdded
            }
            if (topStaleCandidates.length < STALE_BOOKMARKS_LIMIT) {
              topStaleCandidates.push(candidate)
              if (topStaleCandidates.length === STALE_BOOKMARKS_LIMIT) {
                topStaleCandidates.sort(compareStaleBookmarkCandidates)
                worstStaleDateAdded = topStaleCandidates[STALE_BOOKMARKS_LIMIT - 1].dateAdded
              }
            } else {
              const worstCandidate = topStaleCandidates[STALE_BOOKMARKS_LIMIT - 1]
              if (
                dateAdded < worstStaleDateAdded ||
                compareStaleBookmarkTie(candidate, worstCandidate) < 0
              ) {
                topStaleCandidates[STALE_BOOKMARKS_LIMIT - 1] = candidate
                bubbleCandidateLeft(topStaleCandidates, STALE_BOOKMARKS_LIMIT - 1)
                worstStaleDateAdded = topStaleCandidates[STALE_BOOKMARKS_LIMIT - 1].dateAdded
              }
            }
          }
        }
      }
    }

    if (bookmarkCountByParentId && bookmarkCountByPath) {
      const parentId = String(bookmark.parentId ?? '').trim()
      if (parentId) {
        bookmarkCountByParentId.set(parentId, (bookmarkCountByParentId.get(parentId) ?? 0) + 1)
      }

      const canonicalBookmarkPath = normalizeCanonicalPath(bookmark.path)
      if (canonicalBookmarkPath) {
        bookmarkCountByPath.set(
          canonicalBookmarkPath,
          (bookmarkCountByPath.get(canonicalBookmarkPath) ?? 0) + 1
        )
      }
    }
  }

  if (topStaleCandidates.length > 1 && topStaleCandidates.length < STALE_BOOKMARKS_LIMIT) {
    topStaleCandidates.sort(compareStaleBookmarkCandidates)
  }

  let duplicateGroupCount = 0
  let duplicateBookmarkCount = 0
  for (const groupSize of duplicateKeyCounts.values()) {
    if (groupSize > 1) {
      duplicateGroupCount += 1
      duplicateBookmarkCount += groupSize - 1
    }
  }

  const inferredChildFolderCountByPath = needsInferredChildFolderCounts
    ? new Map<string, number>()
    : null
  if (inferredChildFolderCountByPath) {
    for (const folder of userFolders) {
      const segments = splitPathSegments(folder.path ?? folder.title)
      if (segments.length > 1) {
        const parentPath = segments.slice(0, -1).join(' / ')
        inferredChildFolderCountByPath.set(
          parentPath,
          (inferredChildFolderCountByPath.get(parentPath) ?? 0) + 1
        )
      }
    }
  }

  let maxFolderDepth = 0
  let emptyFolderCount = 0
  const folderSizeCandidates: FolderSizeStat[] = []

  for (const folder of userFolders) {
    const displayPath = String(folder.path ?? folder.title ?? '').trim()
    const hasExplicitDepth = typeof folder.depth === 'number' && Number.isFinite(folder.depth)
    const depth = hasExplicitDepth
      ? Math.max(0, folder.depth as number)
      : splitPathSegments(displayPath).length

    if (depth > maxFolderDepth) {
      maxFolderDepth = depth
    }

    const hasExplicitBookmarkCount =
      typeof folder.bookmarkCount === 'number' && Number.isFinite(folder.bookmarkCount)
    const hasExplicitDirectCount =
      typeof folder.directBookmarkCount === 'number' &&
      Number.isFinite(folder.directBookmarkCount)
    const hasExplicitSubtreeCount =
      typeof folder.subtreeBookmarkCount === 'number' &&
      Number.isFinite(folder.subtreeBookmarkCount)

    const needsPathLookup =
      (!hasExplicitSubtreeCount && !hasExplicitBookmarkCount && !hasExplicitDirectCount) ||
      !(typeof folder.childFolderCount === 'number' && Number.isFinite(folder.childFolderCount))
    const canonicalFolderPath = needsPathLookup ? normalizeCanonicalPath(displayPath) : ''

    const fallbackBookmarkCount = bookmarkCountByParentId?.has(folder.id)
      ? (bookmarkCountByParentId.get(folder.id) ?? 0)
      : (bookmarkCountByPath?.get(canonicalFolderPath) ?? 0)

    const bookmarkCount = hasExplicitBookmarkCount
      ? Math.max(0, folder.bookmarkCount as number)
      : hasExplicitDirectCount
        ? Math.max(0, folder.directBookmarkCount as number)
        : fallbackBookmarkCount

    const subtreeBookmarkCount = hasExplicitSubtreeCount
      ? Math.max(0, folder.subtreeBookmarkCount as number)
      : bookmarkCount

    const childFolderCount =
      typeof folder.childFolderCount === 'number' && Number.isFinite(folder.childFolderCount)
        ? Math.max(0, folder.childFolderCount)
        : (inferredChildFolderCountByPath?.get(canonicalFolderPath) ?? 0)

    if (subtreeBookmarkCount === 0 && childFolderCount === 0) {
      emptyFolderCount += 1
    }

    if (subtreeBookmarkCount > 0) {
      folderSizeCandidates.push({
        id: folder.id,
        title: folder.title,
        path: displayPath,
        count: subtreeBookmarkCount,
        depth
      })
    }
  }

  const topDomains: DomainStat[] = selectTopByNumericCount(
    [...domainCounts.entries()],
    TOP_DOMAINS_LIMIT,
    (entry) => entry[1],
    (leftEntry, rightEntry) => leftEntry[0].localeCompare(rightEntry[0])
  ).map(([domain, count]) => ({
    domain,
    count,
    percentage: totalBookmarks > 0 ? roundToOneDecimal((count / totalBookmarks) * 100) : 0
  }))

  const largestFolders = selectTopByNumericCount(
    folderSizeCandidates,
    LARGEST_FOLDERS_LIMIT,
    (folder) => folder.count,
    (leftFolder, rightFolder) => leftFolder.path.localeCompare(rightFolder.path)
  )

  const monthlyGrowth: MonthlyGrowthStat[] = [...monthCounts.entries()]
    .sort((leftEntry, rightEntry) => leftEntry[0].localeCompare(rightEntry[0]))
    .slice(-MONTHLY_GROWTH_LIMIT)
    .map(([month, count]) => ({ month, count }))

  const untaggedCount = totalBookmarks - taggedCount
  const tagCoveragePercent =
    totalBookmarks > 0 ? roundToOneDecimal((taggedCount / totalBookmarks) * 100) : 0

  const duplicateRatio =
    totalBookmarks > 0 ? Math.min(1, duplicateBookmarkCount / totalBookmarks) : 0
  const emptyFolderRatio =
    totalFolders > 0 ? Math.min(1, emptyFolderCount / totalFolders) : 0
  const insecureHttpRatio =
    totalBookmarks > 0 ? Math.min(1, insecureHttpCount / totalBookmarks) : 0
  const tagCoverageRatio =
    totalBookmarks > 0 ? Math.min(1, taggedCount / totalBookmarks) : 1

  const healthScore = clampScore(
    (1 - duplicateRatio) * HEALTH_DUPLICATE_WEIGHT +
      (1 - emptyFolderRatio) * HEALTH_EMPTY_FOLDER_WEIGHT +
      (1 - insecureHttpRatio) * HEALTH_HTTPS_WEIGHT +
      tagCoverageRatio * HEALTH_TAG_COVERAGE_WEIGHT
  )

  return {
    insights: {
      totalBookmarks,
      totalFolders,
      uniqueDomains: domainCounts.size,
      maxFolderDepth,
      taggedCount,
      untaggedCount,
      tagCoveragePercent,
      duplicateBookmarkCount,
      duplicateGroupCount,
      emptyFolderCount,
      insecureHttpCount,
      addedLast30Days,
      topDomains,
      largestFolders,
      monthlyGrowth,
      healthScore
    },
    staleSummary: {
      staleCount,
      staleBookmarks: topStaleCandidates.map(({ id, title, url, domain, folderPath, ageDays }) => ({
        id,
        title,
        url,
        domain,
        folderPath,
        ageDays
      }))
    },
    trackingUrlCount,
    trackingParamCount
  }
}

export function computeBookmarkLibraryInsights(
  input: BookmarkInsightsInput
): BookmarkLibraryInsights {
  return computeInsightsInternal(input, { includeExtras: false }).insights
}

export function computeBookmarkLibraryOverview(
  input: BookmarkInsightsInput
): BookmarkLibraryOverview {
  return computeInsightsInternal(input, { includeExtras: true })
}
