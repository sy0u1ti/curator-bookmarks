import { extractBookmarkData } from './bookmark-tree.js'
import { getBookmarkTree } from './bookmarks-api.js'
import { enqueueReadLaterItem } from './read-later.js'
import {
  applyRssFeedDiscoveredMetadata,
  fetchAndParseRssFeed,
  loadRssCacheState,
  loadRssFeedsState,
  matchesRssKeywordFilter,
  mutateRssFeedsState,
  recordRssAutoCollectedItems,
  saveRssFeedCacheEntry,
  type FetchRssFeedOptions,
  type RssFeedCacheState,
  type RssFeedFetchResult,
  type RssFeedItem,
  type RssFeedSubscription,
  type RssFeedsState
} from './rss-feed.js'
import { extractUrlIdentity } from './text.js'
import { cleanTrackingUrl } from './url-cleaner.js'

export interface RssAutoInboxCollectedItem {
  feedId: string
  feedTitle: string
  itemId: string
  title: string
  url: string
  addedToReadLater: boolean
}

export interface RssAutoInboxRunResult {
  checkedFeeds: number
  skippedPermissionFeeds: number
  failedFeeds: Array<{ feedId: string; title: string; error: string }>
  addedCount: number
  skippedDuplicateCount: number
  skippedFilterCount: number
  addedItems: RssAutoInboxCollectedItem[]
}

export interface RssAutoInboxDeps {
  loadState?: () => Promise<RssFeedsState>
  loadCacheState?: () => Promise<RssFeedCacheState>
  mutateState?: typeof mutateRssFeedsState
  saveCacheEntry?: typeof saveRssFeedCacheEntry
  fetchFeed?: (feedUrl: string, options?: FetchRssFeedOptions) => Promise<RssFeedFetchResult>
  getBookmarkTree?: typeof getBookmarkTree
  captureToInbox?: (input: { url: string; title: string }) => Promise<{ ok: boolean }>
  addToReadLater?: (input: { url: string; title: string }) => Promise<unknown>
  hasOriginPermission?: (originPattern: string) => Promise<boolean>
  requestOriginPermissions?: (originPatterns: string[]) => Promise<boolean>
  maxItemsPerFeedPerRun?: number
}

const DEFAULT_MAX_ITEMS_PER_FEED_PER_RUN = 5

export function buildRssFeedOriginPattern(feedUrl: string): string {
  try {
    const parsed = new URL(feedUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
    return `${parsed.protocol}//${parsed.hostname}/*`
  } catch {
    return ''
  }
}

export function buildCanonicalRssUrlKey(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim()
  if (!/^https?:\/\//i.test(trimmed)) return ''
  const cleaned = cleanTrackingUrl(trimmed).cleanedUrl
  return extractUrlIdentity(cleaned).duplicateKey
}

export function selectNewRssItemsForAutoInbox(input: {
  feed: RssFeedSubscription
  items: readonly RssFeedItem[]
  collectedItemIds: ReadonlySet<string>
  existingBookmarkUrlKeys: ReadonlySet<string>
  limit?: number
}): {
  selected: RssFeedItem[]
  skippedDuplicateCount: number
  skippedFilterCount: number
} {
  const limit = Math.max(1, Math.min(20, Number(input.limit) || DEFAULT_MAX_ITEMS_PER_FEED_PER_RUN))
  const selected: RssFeedItem[] = []
  const seenUrlKeys = new Set<string>()
  let skippedDuplicateCount = 0
  let skippedFilterCount = 0

  for (const item of input.items) {
    if (selected.length >= limit) break
    if (!item?.url || !/^https?:\/\//i.test(item.url)) continue
    if (input.collectedItemIds.has(item.id)) {
      skippedDuplicateCount += 1
      continue
    }
    const urlKey = buildCanonicalRssUrlKey(item.url)
    if (!urlKey || input.existingBookmarkUrlKeys.has(urlKey) || seenUrlKeys.has(urlKey)) {
      skippedDuplicateCount += 1
      continue
    }
    if (!matchesRssKeywordFilter(item, input.feed.keywordFilter)) {
      skippedFilterCount += 1
      continue
    }
    seenUrlKeys.add(urlKey)
    selected.push(item)
  }

  return {
    selected,
    skippedDuplicateCount,
    skippedFilterCount
  }
}

function defaultHasOriginPermission(originPattern: string): Promise<boolean> {
  if (!originPattern || typeof chrome === 'undefined' || typeof chrome.permissions?.contains !== 'function') {
    return Promise.resolve(false)
  }
  return new Promise((resolve) => {
    chrome.permissions.contains({ origins: [originPattern] }, (has) => {
      resolve(Boolean(!chrome.runtime?.lastError && has))
    })
  })
}

function defaultRequestOriginPermissions(origins: string[]): Promise<boolean> {
  const unique = Array.from(new Set(origins.filter(Boolean)))
  if (!unique.length || typeof chrome === 'undefined' || typeof chrome.permissions?.request !== 'function') {
    return Promise.resolve(true)
  }
  return new Promise((resolve) => {
    chrome.permissions.request({ origins: unique }, (granted) => {
      resolve(Boolean(!chrome.runtime?.lastError && granted))
    })
  })
}

function sendRuntimeInboxCapture(input: { url: string; title: string }): Promise<{ ok: boolean }> {
  if (typeof chrome === 'undefined' || typeof chrome.runtime?.sendMessage !== 'function') {
    return Promise.resolve({ ok: false })
  }
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(
      {
        type: 'inbox:capture',
        url: input.url,
        title: input.title,
        source: 'rss-auto-inbox',
        silent: true
      },
      (reply: { ok?: boolean } | undefined) => {
        if (chrome.runtime?.lastError) {
          resolve({ ok: false })
          return
        }
        resolve({ ok: Boolean(reply?.ok) })
      }
    )
  })
}

export async function runRssAutoInboxSync(
  options: {
    feedId?: string
    interactive?: boolean
  } = {},
  deps: RssAutoInboxDeps = {}
): Promise<RssAutoInboxRunResult> {
  const loadState = deps.loadState ?? loadRssFeedsState
  const loadCache = deps.loadCacheState ?? loadRssCacheState
  const mutateState = deps.mutateState ?? mutateRssFeedsState
  const saveCache = deps.saveCacheEntry ?? saveRssFeedCacheEntry
  const fetchFeed = deps.fetchFeed ?? fetchAndParseRssFeed
  const readTree = deps.getBookmarkTree ?? getBookmarkTree
  const captureInbox = deps.captureToInbox ?? sendRuntimeInboxCapture
  const addReadLater = deps.addToReadLater ?? (async ({ url, title }) => {
    await enqueueReadLaterItem({ url, title })
  })
  const hasOrigin = deps.hasOriginPermission ?? defaultHasOriginPermission
  const requestOrigins = deps.requestOriginPermissions ?? defaultRequestOriginPermissions
  const maxItemsPerFeed = deps.maxItemsPerFeedPerRun ?? DEFAULT_MAX_ITEMS_PER_FEED_PER_RUN

  const state = await loadState()
  const targetFeeds = state.feeds.filter((feed) => {
    if (options.feedId) return feed.id === options.feedId
    return feed.autoCaptureToInbox === true
  })

  const result: RssAutoInboxRunResult = {
    checkedFeeds: 0,
    skippedPermissionFeeds: 0,
    failedFeeds: [],
    addedCount: 0,
    skippedDuplicateCount: 0,
    skippedFilterCount: 0,
    addedItems: []
  }

  if (targetFeeds.length === 0) {
    return result
  }

  if (options.interactive) {
    const origins = targetFeeds.map((feed) => buildRssFeedOriginPattern(feed.url)).filter(Boolean)
    await requestOrigins(origins)
  }

  const existingBookmarkUrlKeys = new Set<string>()
  try {
    const tree = await readTree()
    if (tree[0]) {
      const extracted = extractBookmarkData(tree[0])
      for (const bm of extracted.bookmarks) {
        const key = buildCanonicalRssUrlKey(bm.url)
        if (key) existingBookmarkUrlKeys.add(key)
      }
    }
  } catch (error) {
    console.warn('[Curator] RSS 自动入库读取已有书签失败', error)
  }

  const collectedSet = new Set<string>(state.autoCollectedItemIds || [])
  const newlyCollectedIds: string[] = []
  const cacheState = await loadCache().catch((): RssFeedCacheState => ({ version: 1, entries: {} }))

  for (const feed of targetFeeds) {
    const originPattern = buildRssFeedOriginPattern(feed.url)
    if (originPattern && !(await hasOrigin(originPattern))) {
      result.skippedPermissionFeeds += 1
      continue
    }

    const cachedEntry = cacheState.entries[feed.id]
    if (!options.interactive && cachedEntry?.retryAfterAt && cachedEntry.retryAfterAt > Date.now()) {
      continue
    }

    result.checkedFeeds += 1
    const fetched = await fetchFeed(feed.url, {
      checkOriginPermission: hasOrigin,
      etag: cachedEntry?.etag,
      lastModified: cachedEntry?.lastModified
    })
    if ('error' in fetched) {
      result.failedFeeds.push({ feedId: feed.id, title: feed.title, error: fetched.error })
      if (fetched.retryAfterMs && cachedEntry) {
        await saveCache({
          ...cachedEntry,
          error: fetched.error,
          retryAfterAt: Date.now() + fetched.retryAfterMs
        }).catch(() => {})
      }
      continue
    }

    const fetchedAt = Date.now()
    if (fetched.notModified || !fetched.document) {
      if (cachedEntry) {
        await saveCache({
          ...cachedEntry,
          fetchedAt,
          error: '',
          etag: fetched.etag ?? cachedEntry.etag,
          lastModified: fetched.lastModified ?? cachedEntry.lastModified,
          retryAfterAt: undefined
        }).catch(() => {})
      }
      continue
    }

    const doc = fetched.document
    const resolvedFeedTitle = doc.title || feed.title
    const normalizedItems: RssFeedItem[] = doc.items.map((item) => ({
      id: item.id,
      feedId: feed.id,
      feedTitle: resolvedFeedTitle,
      title: item.title,
      url: item.url,
      summary: item.summary,
      publishedAt: item.publishedAt
    }))

    await saveCache({
      feedId: feed.id,
      feedTitle: resolvedFeedTitle,
      siteUrl: doc.siteUrl || feed.siteUrl,
      fetchedAt,
      items: normalizedItems,
      error: '',
      ...(fetched.etag ? { etag: fetched.etag } : null),
      ...(fetched.lastModified ? { lastModified: fetched.lastModified } : null)
    }).catch(() => {})

    if (doc.title || doc.siteUrl) {
      await mutateState((current) => {
        const applied = applyRssFeedDiscoveredMetadata(current, feed.id, {
          title: doc.title,
          siteUrl: doc.siteUrl
        })
        return { nextState: applied.state, result: applied.feed, changed: applied.changed }
      }).catch(() => {})
    }

    const selection = selectNewRssItemsForAutoInbox({
      feed,
      items: normalizedItems,
      collectedItemIds: collectedSet,
      existingBookmarkUrlKeys,
      limit: maxItemsPerFeed
    })
    result.skippedDuplicateCount += selection.skippedDuplicateCount
    result.skippedFilterCount += selection.skippedFilterCount

    for (const item of selection.selected) {
      try {
        const captured = await captureInbox({ url: item.url, title: item.title })
        if (!captured.ok) continue
        let addedToReadLater = false
        if (feed.autoAddToReadLater) {
          await addReadLater({ url: item.url, title: item.title }).catch(() => {})
          addedToReadLater = true
        }
        collectedSet.add(item.id)
        newlyCollectedIds.push(item.id)
        const key = buildCanonicalRssUrlKey(item.url)
        if (key) existingBookmarkUrlKeys.add(key)
        result.addedCount += 1
        result.addedItems.push({
          feedId: feed.id,
          feedTitle: doc.title || feed.title,
          itemId: item.id,
          title: item.title,
          url: item.url,
          addedToReadLater
        })
      } catch (captureError) {
        console.warn('[Curator] RSS 条目自动收入待整理失败', captureError)
      }
    }
  }

  if (newlyCollectedIds.length > 0) {
    await mutateState((current) => ({
      nextState: recordRssAutoCollectedItems(current, newlyCollectedIds),
      result: null,
      changed: true
    })).catch(() => {})
  }

  return result
}
