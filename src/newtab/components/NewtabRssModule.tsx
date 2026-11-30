import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import { Button } from '../../ui/base/Button'
import { EmptyState } from '../../ui/base/EmptyState'
import { Input } from '../../ui/base/Input'
import { Popover } from '../../ui/base/Popover'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { getBookmarkTree } from '../../shared/bookmarks-api'
import { formatActionError } from '../../shared/error-utils'
import type { NewtabDigestBookmarkLike } from '../newtab-widgets-data'
import { enqueueReadLaterItem, normalizeReadLaterUrl } from '../../shared/read-later'
import {
  MAX_RSS_FEEDS,
  RSS_CACHE_STORAGE_KEY,
  RSS_FEED_PRESETS,
  RSS_FEEDS_STORAGE_KEY,
  addRssFeedSubscription,
  applyRssFeedDiscoveredMetadata,
  createDefaultRssFeedsState,
  fetchAndParseRssFeed,
  isRssCacheEntryStale,
  loadRssCacheState,
  loadRssFeedsState,
  markRssItemRead,
  markRssItemsReadBatch,
  mutateRssFeedsState,
  normalizeRssCacheState,
  normalizeRssFeedsState,
  removeRssFeedCacheEntry,
  removeRssFeedSubscription,
  saveRssFeedCacheEntry,
  validateRssFeedUrl,
  type RssFeedCacheState,
  type RssFeedItem,
  type RssFeedPreset,
  type RssFeedSubscription,
  type RssFeedsState
} from '../../shared/rss-feed'
import { useNewtabWidgetZone } from '../newtab-widget-layout'
import { NewtabGlassSurface } from './NewtabGlassSurface'
import { NewtabWidgetHeaderButton } from './NewtabWidgetHeaderButton'
import { NewtabWidgetToastOverlay } from './NewtabWidgetToastOverlay'
import {
  stopModuleContextMenu,
  type NewTabRecordOpenHandler
} from './widgets/types'

const STATUS_NOTICE_MS = 3500
const MAX_VISIBLE_RSS_ITEMS = 30
const RSS_REFRESH_CONCURRENCY = 4

const ICON_ACTION_BUTTON_CLASS =
  'inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-muted transition-[background-color,color,opacity] duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40'

function bookmarkTreeContainsCanonicalUrl(
  nodes: chrome.bookmarks.BookmarkTreeNode[],
  targetCanonicalKey: string,
  rawUrl: string
): boolean {
  const stack = [...nodes]
  while (stack.length > 0) {
    const current = stack.pop()
    if (!current) {
      continue
    }
    if (current.url) {
      if (current.url === rawUrl) {
        return true
      }
      if (targetCanonicalKey) {
        const parsed = normalizeReadLaterUrl(current.url)
        if (parsed?.canonicalKey === targetCanonicalKey) {
          return true
        }
      }
    }
    if (Array.isArray(current.children) && current.children.length > 0) {
      for (let index = 0; index < current.children.length; index += 1) {
        stack.push(current.children[index])
      }
    }
  }
  return false
}

function formatRelativeFeedTime(timestamp: number): string {
  if (!timestamp || !Number.isFinite(timestamp)) {
    return ''
  }
  const deltaMinutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000))
  if (deltaMinutes < 1) {
    return '刚刚'
  }
  if (deltaMinutes < 60) {
    return `${deltaMinutes} 分钟前`
  }
  const deltaHours = Math.floor(deltaMinutes / 60)
  if (deltaHours < 24) {
    return `${deltaHours} 小时前`
  }
  const deltaDays = Math.floor(deltaHours / 24)
  if (deltaDays < 30) {
    return `${deltaDays} 天前`
  }
  const date = new Date(timestamp)
  return `${date.getMonth() + 1}/${date.getDate()}`
}

function requestOriginPermissionsSync(origins: string[]): Promise<boolean> {
  const uniqueOrigins = Array.from(new Set(origins.filter(Boolean)))
  if (uniqueOrigins.length === 0) {
    return Promise.resolve(true)
  }
  const permissionsApi = chrome?.permissions
  if (!permissionsApi || typeof permissionsApi.request !== 'function') {
    return Promise.resolve(true)
  }
  return new Promise<boolean>((resolve) => {
    try {
      permissionsApi.request({ origins: uniqueOrigins }, (granted) => {
        if (chrome.runtime?.lastError) {
          console.warn('[Curator] 申请订阅源站点权限失败', chrome.runtime.lastError)
          resolve(false)
          return
        }
        resolve(Boolean(granted))
      })
    } catch (error) {
      console.warn('[Curator] 申请订阅源站点权限失败', error)
      resolve(false)
    }
  })
}

function containsOriginPermission(originPattern: string): Promise<boolean> {
  const permissionsApi = chrome?.permissions
  if (!permissionsApi || typeof permissionsApi.contains !== 'function') {
    return Promise.resolve(true)
  }
  return new Promise<boolean>((resolve) => {
    try {
      permissionsApi.contains({ origins: [originPattern] }, (hasPermission) => {
        if (chrome.runtime?.lastError) {
          console.warn('[Curator] 检查订阅源站点权限失败', chrome.runtime.lastError)
          resolve(false)
          return
        }
        resolve(Boolean(hasPermission))
      })
    } catch (error) {
      console.warn('[Curator] 检查订阅源站点权限失败', error)
      resolve(false)
    }
  })
}

function collectFeedOriginPatterns(feeds: RssFeedSubscription[]): string[] {
  const patterns: string[] = []
  for (const feed of feeds) {
    const validated = validateRssFeedUrl(feed.url)
    if ('originPattern' in validated) {
      patterns.push(validated.originPattern)
    }
  }
  return Array.from(new Set(patterns))
}

export interface NewtabRssModuleProps {
  openInNewTab?: boolean
  bookmarks?: readonly NewtabDigestBookmarkLike[]
  onRecordOpen?: NewTabRecordOpenHandler
}

export function NewtabRssModule({
  openInNewTab = true,
  bookmarks,
  onRecordOpen
}: NewtabRssModuleProps = {}) {
  const zone = useNewtabWidgetZone()
  const [feedsState, setFeedsState] = useState<RssFeedsState>(() => createDefaultRssFeedsState(0))
  const [cacheState, setCacheState] = useState<RssFeedCacheState>({ version: 1, entries: {} })
  const [hydrated, setHydrated] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [selectedFeedId, setSelectedFeedId] = useState<string>('all')
  const [manageOpen, setManageOpen] = useState(false)
  const [draftUrl, setDraftUrl] = useState('')
  const [draftTitle, setDraftTitle] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [busyItemId, setBusyItemId] = useState<string | null>(null)
  const [statusNotice, setStatusNotice] = useState('')
  const [errorMessage, setErrorMessage] = useState('')

  const mountedRef = useRef(true)
  const hydratedRef = useRef(false)
  const loadErrorRef = useRef('')
  const loadRequestIdRef = useRef(0)
  const abortControllerRef = useRef<AbortController | null>(null)
  const noticeTimerRef = useRef<number | null>(null)
  const feedsStateRef = useRef<RssFeedsState>(feedsState)
  const cacheStateRef = useRef<RssFeedCacheState>(cacheState)
  const inFlightWritesRef = useRef(0)
  const missedExternalSyncRef = useRef(false)

  useEffect(() => {
    feedsStateRef.current = feedsState
  }, [feedsState])

  useEffect(() => {
    cacheStateRef.current = cacheState
  }, [cacheState])

  const bookmarkIdByCanonicalUrl = useMemo(() => {
    const map = new Map<string, string>()
    if (!bookmarks) {
      return map
    }
    for (const bookmark of bookmarks) {
      const normalized = normalizeReadLaterUrl(bookmark.url || '')
      if (normalized?.canonicalKey && !map.has(normalized.canonicalKey)) {
        map.set(normalized.canonicalKey, bookmark.id)
      }
    }
    return map
  }, [bookmarks])

  const showNotice = useCallback((message: string, isError = false) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = null
    }
    if (isError) {
      setErrorMessage(message)
      setStatusNotice('')
    } else {
      setErrorMessage('')
      setStatusNotice(message)
    }
    if (message) {
      noticeTimerRef.current = window.setTimeout(() => {
        if (!mountedRef.current) {
          return
        }
        setStatusNotice('')
        setErrorMessage('')
        noticeTimerRef.current = null
      }, STATUS_NOTICE_MS)
    }
  }, [])

  const reloadFromStorage = useCallback(async () => {
    const requestId = loadRequestIdRef.current + 1
    loadRequestIdRef.current = requestId
    loadErrorRef.current = ''
    setLoadError('')
    try {
      const [loadedFeeds, loadedCache] = await Promise.all([loadRssFeedsState(), loadRssCacheState()])
      if (!mountedRef.current || loadRequestIdRef.current !== requestId) return null
      hydratedRef.current = true
      loadErrorRef.current = ''
      feedsStateRef.current = loadedFeeds
      cacheStateRef.current = loadedCache
      setFeedsState(loadedFeeds)
      setCacheState(loadedCache)
      setHydrated(true)
      return { loadedFeeds, loadedCache }
    } catch (error) {
      console.warn('[Curator] 读取 RSS 订阅设置失败', error)
      if (!mountedRef.current || loadRequestIdRef.current !== requestId) return null
      const message = formatActionError('读取订阅设置失败', error, '读取订阅设置失败，请重试')
      hydratedRef.current = false
      loadErrorRef.current = message
      setHydrated(false)
      setLoadError(message)
      setManageOpen(false)
      return null
    }
  }, [])

  const refreshFeedList = useCallback(
    async (
      targetFeeds: RssFeedSubscription[],
      options: { onlyIfPermitted?: boolean; silent?: boolean } = {}
    ) => {
      if (targetFeeds.length === 0) {
        return
      }
      abortControllerRef.current?.abort()
      const controller = new AbortController()
      abortControllerRef.current = controller
      setRefreshing(true)
      const isActiveController = () =>
        mountedRef.current &&
        abortControllerRef.current === controller &&
        !controller.signal.aborted

      let successCount = 0
      let failCount = 0
      let lastError = ''
      let nextFeedIndex = 0

      const processFeed = async (feed: RssFeedSubscription): Promise<void> => {
        if (!isActiveController()) {
          return
        }
        const validated = validateRssFeedUrl(feed.url)
        if (!('originPattern' in validated)) {
          return
        }
        if (options.onlyIfPermitted) {
          const permitted = await containsOriginPermission(validated.originPattern)
          if (!isActiveController()) {
            return
          }
          if (!permitted) {
            return
          }
        }

        const fetched = await fetchAndParseRssFeed(feed.url, { signal: controller.signal })
        if (!isActiveController()) {
          return
        }
        if ('document' in fetched) {
          successCount += 1
          let resolvedTitle = feed.hasCustomTitle
            ? feed.title
            : fetched.document.title || feed.title
          let resolvedSiteUrl = fetched.document.siteUrl || feed.siteUrl

          if (
            (!feed.hasCustomTitle && resolvedTitle && resolvedTitle !== feed.title) ||
            (resolvedSiteUrl && resolvedSiteUrl !== feed.siteUrl)
          ) {
            if (!isActiveController() || !hydratedRef.current || Boolean(loadErrorRef.current)) {
              return
            }
            inFlightWritesRef.current += 1
            try {
              const metaOutcome = await mutateRssFeedsState((current) => {
                const applied = applyRssFeedDiscoveredMetadata(current, feed.id, {
                  title: fetched.document.title,
                  siteUrl: fetched.document.siteUrl
                })
                return {
                  nextState: applied.state,
                  changed: applied.changed,
                  result: applied
                }
              })
              if (metaOutcome.result.feed) {
                resolvedTitle = metaOutcome.result.feed.title
                resolvedSiteUrl = metaOutcome.result.feed.siteUrl
              }
              if (isActiveController() && metaOutcome.result.changed) {
                feedsStateRef.current = metaOutcome.state
                setFeedsState(metaOutcome.state)
              }
            } catch (error) {
              console.warn('[Curator] 更新 RSS 订阅源元信息失败', error)
            } finally {
              inFlightWritesRef.current = Math.max(0, inFlightWritesRef.current - 1)
              if (
                inFlightWritesRef.current === 0 &&
                missedExternalSyncRef.current &&
                mountedRef.current
              ) {
                missedExternalSyncRef.current = false
                void reloadFromStorage()
              }
            }
          }

          if (!isActiveController()) {
            return
          }

          const items: RssFeedItem[] = fetched.document.items.map((item) => ({
            ...item,
            feedId: feed.id,
            feedTitle: resolvedTitle
          }))
          try {
            const nextCache = await saveRssFeedCacheEntry({
              feedId: feed.id,
              feedTitle: resolvedTitle,
              siteUrl: resolvedSiteUrl,
              fetchedAt: Date.now(),
              items,
              error: ''
            })
            if (isActiveController()) setCacheState(nextCache)
          } catch (error) {
            console.warn('[Curator] 保存 RSS 订阅缓存失败', error)
            failCount += 1
            lastError = formatActionError('保存订阅缓存失败', error, '保存订阅缓存失败，请重试')
          }
        } else if (!fetched.aborted) {
          if (!isActiveController()) return
          failCount += 1
          lastError = fetched.error
          try {
            const nextCache = await saveRssFeedCacheEntry({
              feedId: feed.id,
              feedTitle: feed.title,
              siteUrl: feed.siteUrl,
              fetchedAt: Date.now(),
              items: cacheStateRef.current.entries[feed.id]?.items || [],
              error: fetched.error
            })
            if (isActiveController()) setCacheState(nextCache)
          } catch (error) {
            console.warn('[Curator] 保存 RSS 订阅失败状态缓存失败', error)
          }
        }
      }

      const runWorker = async (): Promise<void> => {
        while (isActiveController()) {
          const currentIndex = nextFeedIndex
          nextFeedIndex += 1
          if (currentIndex >= targetFeeds.length) {
            return
          }
          await processFeed(targetFeeds[currentIndex])
        }
      }

      try {
        const workerCount = Math.min(RSS_REFRESH_CONCURRENCY, targetFeeds.length)
        await Promise.all(Array.from({ length: workerCount }, () => runWorker()))
      } finally {
        const isCurrentController = abortControllerRef.current === controller
        if (isCurrentController) {
          abortControllerRef.current = null
        }
        if (mountedRef.current && isCurrentController) {
          setRefreshing(false)
          if (!options.silent && !controller.signal.aborted) {
            if (successCount > 0 && failCount === 0) {
              showNotice(`已刷新 ${successCount} 个订阅源`)
            } else if (successCount > 0 && failCount > 0) {
              showNotice(`已刷新 ${successCount} 个，${failCount} 个拉取失败`, true)
            } else if (failCount > 0) {
              showNotice(lastError || '订阅刷新失败，请检查网络连接', true)
            }
          }
        }
      }
    },
    [reloadFromStorage, showNotice]
  )

  const loadInitialRssState = useCallback(async () => {
    const loaded = await reloadFromStorage()
    if (!loaded || !mountedRef.current || loaded.loadedFeeds.feeds.length === 0) return
    const staleFeeds = loaded.loadedFeeds.feeds.filter((feed) =>
      isRssCacheEntryStale(loaded.loadedCache.entries[feed.id], loaded.loadedFeeds.refreshMinutes)
    )
    if (staleFeeds.length > 0) {
      void refreshFeedList(staleFeeds, { onlyIfPermitted: true, silent: true })
    }
  }, [refreshFeedList, reloadFromStorage])

  useEffect(() => {
    mountedRef.current = true
    void loadInitialRssState()
    return () => {
      mountedRef.current = false
      abortControllerRef.current?.abort()
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current)
    }
  }, [loadInitialRssState])

  useEffect(() => {
    const storageOnChanged = chrome?.storage?.onChanged
    if (!storageOnChanged || typeof storageOnChanged.addListener !== 'function') {
      return
    }
    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local') {
        return
      }
      if (RSS_FEEDS_STORAGE_KEY in changes) {
        if (inFlightWritesRef.current > 0) {
          missedExternalSyncRef.current = true
        } else if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
          void reloadFromStorage()
        } else {
          const syncedFeeds = normalizeRssFeedsState(changes[RSS_FEEDS_STORAGE_KEY]?.newValue)
          feedsStateRef.current = syncedFeeds
          setFeedsState(syncedFeeds)
        }
      }
      if (RSS_CACHE_STORAGE_KEY in changes && hydratedRef.current && !loadErrorRef.current) {
        const syncedCache = normalizeRssCacheState(changes[RSS_CACHE_STORAGE_KEY]?.newValue)
        cacheStateRef.current = syncedCache
        setCacheState(syncedCache)
      }
    }
    storageOnChanged.addListener(handleStorageChanged)
    return () => {
      storageOnChanged.removeListener(handleStorageChanged)
    }
  }, [reloadFromStorage])

  const runFeedsMutation = useCallback(
    async <TResult,>(
      updater: (current: RssFeedsState) => { nextState: RssFeedsState; result: TResult; changed?: boolean }
    ): Promise<{ state: RssFeedsState; result: TResult } | null> => {
      if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
        const guardMessage = loadErrorRef.current || '正在读取订阅设置，请稍候再试'
        console.warn('[Curator] RSS 订阅未完成初始化，已拦截写入', guardMessage)
        if (mountedRef.current) showNotice(guardMessage, true)
        return null
      }
      loadRequestIdRef.current += 1
      inFlightWritesRef.current += 1
      try {
        const outcome = await mutateRssFeedsState(updater)
        if (mountedRef.current) {
          feedsStateRef.current = outcome.state
          setFeedsState(outcome.state)
        }
        return outcome
      } catch (error) {
        console.warn('[Curator] 保存 RSS 订阅状态失败', error)
        if (mountedRef.current) {
          showNotice(formatActionError('保存订阅状态失败', error, '保存订阅状态失败，请重试'), true)
        }
        return null
      } finally {
        inFlightWritesRef.current = Math.max(0, inFlightWritesRef.current - 1)
        if (inFlightWritesRef.current === 0 && missedExternalSyncRef.current && mountedRef.current) {
          missedExternalSyncRef.current = false
          void reloadFromStorage()
        }
      }
    },
    [reloadFromStorage, showNotice]
  )

  const subscribeFeedWithGesture = useCallback(
    async (url: string, title?: string, siteUrl?: string) => {
      if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
        const guardMessage = loadErrorRef.current || '正在读取订阅设置，请稍候再试'
        console.warn('[Curator] RSS 订阅未完成初始化，已拦截新增订阅', guardMessage)
        showNotice(guardMessage, true)
        return false
      }
      const validated = validateRssFeedUrl(url)
      if (!('originPattern' in validated)) {
        showNotice(validated.error, true)
        return false
      }
      // Request host permission synchronously before any other async work so Chrome keeps the user gesture.
      const granted = await requestOriginPermissionsSync([validated.originPattern])
      if (!granted) {
        showNotice('未获得该站点访问权限，已取消订阅', true)
        return false
      }
      const outcome = await runFeedsMutation((current) => {
        const added = addRssFeedSubscription(current, { url: validated.normalizedUrl, title, siteUrl })
        if (!added.ok) {
          return { nextState: current, result: added, changed: false }
        }
        return { nextState: added.state, result: added, changed: true }
      })
      if (!outcome) {
        return false
      }
      if ('error' in outcome.result) {
        showNotice(outcome.result.error, true)
        return false
      }
      const subscribedFeed = outcome.result.feed
      showNotice(outcome.result.duplicate ? `已更新订阅：${subscribedFeed.title}` : `已订阅：${subscribedFeed.title}`)
      await refreshFeedList([subscribedFeed], { onlyIfPermitted: false, silent: false })
      return true
    },
    [refreshFeedList, runFeedsMutation, showNotice]
  )

  const handleSubmitCustomFeed = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      const added = await subscribeFeedWithGesture(draftUrl, draftTitle)
      if (added && mountedRef.current) {
        setDraftUrl('')
        setDraftTitle('')
      }
    },
    [draftTitle, draftUrl, subscribeFeedWithGesture]
  )

  const handleSubscribePreset = useCallback(
    async (preset: RssFeedPreset) => {
      await subscribeFeedWithGesture(preset.url, preset.title, preset.siteUrl)
    },
    [subscribeFeedWithGesture]
  )

  const handleRefreshAll = useCallback(async () => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current)) return
    const activeFeeds =
      selectedFeedId === 'all'
        ? feedsState.feeds
        : feedsState.feeds.filter((feed) => feed.id === selectedFeedId)
    if (activeFeeds.length === 0) {
      return
    }
    const origins = collectFeedOriginPatterns(activeFeeds)
    const granted = await requestOriginPermissionsSync(origins)
    if (!granted) {
      showNotice('未授予订阅源网络权限，无法拉取更新', true)
      return
    }
    await refreshFeedList(activeFeeds, { onlyIfPermitted: false, silent: false })
  }, [feedsState.feeds, refreshFeedList, selectedFeedId, showNotice])

  const handleRemoveFeed = useCallback(
    async (feed: RssFeedSubscription) => {
      abortControllerRef.current?.abort()
      const outcome = await runFeedsMutation((current) => ({
        nextState: removeRssFeedSubscription(current, feed.id),
        result: true,
        changed: true
      }))
      if (!outcome) {
        return
      }
      await removeRssFeedCacheEntry(feed.id).then((nextCache) => {
        if (mountedRef.current) setCacheState(nextCache)
      }).catch((error) => {
        console.warn('[Curator] 清理 RSS 订阅缓存失败', error)
      })
      if (selectedFeedId === feed.id) {
        setSelectedFeedId('all')
      }
      showNotice(`已取消订阅：${feed.title}`)
    },
    [runFeedsMutation, selectedFeedId, showNotice]
  )

  const handleToggleItemRead = useCallback(
    async (item: RssFeedItem, read: boolean) => {
      await runFeedsMutation((current) => ({
        nextState: markRssItemRead(current, item.id, read),
        result: true,
        changed: true
      }))
    },
    [runFeedsMutation]
  )

  const handleAddToReadLater = useCallback(
    async (item: RssFeedItem) => {
      setBusyItemId(item.id)
      try {
        const outcome = await enqueueReadLaterItem({
          url: item.url,
          title: item.title
        })
        if (!mountedRef.current) {
          return
        }
        if (outcome.ok && outcome.item) {
          showNotice(
            outcome.duplicate
              ? '已在稍后阅读清单顶部（可在场景工作区查看）'
              : '已加入稍后阅读（可在场景工作区查看）'
          )
        } else {
          showNotice(outcome.error || '加入稍后阅读失败', true)
        }
      } catch (error) {
        console.warn('[Curator] RSS 文章加入稍后阅读失败', error)
        if (mountedRef.current) {
          showNotice(formatActionError('加入稍后阅读失败', error, '加入稍后阅读失败，请重试'), true)
        }
      } finally {
        if (mountedRef.current) {
          setBusyItemId((current) => (current === item.id ? null : current))
        }
      }
    },
    [showNotice]
  )

  const sharedBookmarkUrls = useMemo(() => {
    if (bookmarks === undefined) {
      return null
    }
    const lookup = new Set<string>()
    for (const bookmark of bookmarks) {
      if (typeof bookmark.url !== 'string' || !bookmark.url.trim()) {
        continue
      }
      lookup.add(bookmark.url)
      const normalized = normalizeReadLaterUrl(bookmark.url)
      if (normalized?.canonicalKey) {
        lookup.add(normalized.canonicalKey)
      }
    }
    return lookup
  }, [bookmarks])

  const handleSaveAsBookmark = useCallback(
    async (item: RssFeedItem) => {
      setBusyItemId(item.id)
      try {
        const targetCanonicalKey = normalizeReadLaterUrl(item.url)?.canonicalKey || ''
        if (sharedBookmarkUrls !== null) {
          if (
            sharedBookmarkUrls.has(item.url) ||
            (targetCanonicalKey && sharedBookmarkUrls.has(targetCanonicalKey))
          ) {
            if (mountedRef.current) {
              showNotice('该文章已在书签库中')
            }
            return
          }
        } else {
          try {
            const tree = await getBookmarkTree()
            if (bookmarkTreeContainsCanonicalUrl(tree, targetCanonicalKey, item.url)) {
              if (mountedRef.current) {
                showNotice('该文章已在书签库中')
              }
              return
            }
          } catch (error) {
            console.warn('[Curator] RSS 收藏前书签查重失败', error)
            if (mountedRef.current) {
              showNotice(formatActionError('查重书签失败，已中止收藏', error, '查重书签失败，请重试'), true)
            }
            return
          }
        }

        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
          if (mountedRef.current) {
            showNotice('当前环境无法收藏到书签', true)
          }
          return
        }

        const response = await new Promise<{
          ok?: boolean
          duplicate?: boolean
          result?: { duplicate?: boolean }
          error?: string
        }>((resolve) => {
          chrome.runtime.sendMessage(
            {
              type: 'inbox:capture',
              url: item.url,
              title: item.title,
              silent: true
            },
            (reply) => {
              if (chrome.runtime?.lastError) {
                resolve({ ok: false, error: chrome.runtime.lastError.message })
                return
              }
              resolve(
                (reply || { ok: false }) as {
                  ok?: boolean
                  duplicate?: boolean
                  result?: { duplicate?: boolean }
                  error?: string
                }
              )
            }
          )
        })
        if (!mountedRef.current) {
          return
        }
        if (response.ok) {
          const isDuplicate = Boolean(response.duplicate || response.result?.duplicate)
          showNotice(isDuplicate ? '该文章已在书签库中' : '已收藏到待整理书签')
        } else {
          const failureMessage = response.error || '收藏到书签失败'
          console.warn('[Curator] RSS 文章收藏到书签失败', failureMessage)
          showNotice(failureMessage, true)
        }
      } catch (error) {
        console.warn('[Curator] RSS 文章收藏到书签失败', error)
        if (mountedRef.current) {
          showNotice(formatActionError('收藏到书签失败', error, '收藏到书签失败，请重试'), true)
        }
      } finally {
        if (mountedRef.current) {
          setBusyItemId((current) => (current === item.id ? null : current))
        }
      }
    },
    [sharedBookmarkUrls, showNotice]
  )

  const readIdSet = useMemo(() => new Set(feedsState.readItemIds), [feedsState.readItemIds])
  const subscribedUrlSet = useMemo(
    () => new Set(feedsState.feeds.map((feed) => feed.url.toLowerCase())),
    [feedsState.feeds]
  )

  const visibleItems = useMemo(() => {
    const activeFeeds =
      selectedFeedId === 'all'
        ? feedsState.feeds
        : feedsState.feeds.filter((feed) => feed.id === selectedFeedId)
    const collected: RssFeedItem[] = []
    for (const feed of activeFeeds) {
      const entry = cacheState.entries[feed.id]
      if (!entry) {
        continue
      }
      for (const item of entry.items) {
        collected.push({
          ...item,
          feedTitle: feed.title || item.feedTitle
        })
      }
    }
    collected.sort((left, right) => right.publishedAt - left.publishedAt)
    return collected.slice(0, MAX_VISIBLE_RSS_ITEMS)
  }, [cacheState.entries, feedsState.feeds, selectedFeedId])

  const unreadVisibleItems = useMemo(
    () => visibleItems.filter((item) => !readIdSet.has(item.id)),
    [readIdSet, visibleItems]
  )

  const handleMarkAllRead = useCallback(async () => {
    const ids = unreadVisibleItems.map((item) => item.id)
    if (ids.length === 0) {
      return
    }
    const outcome = await runFeedsMutation((current) => ({
      nextState: markRssItemsReadBatch(current, ids),
      result: ids.length,
      changed: true
    }))
    if (outcome) {
      showNotice(`已将 ${ids.length} 篇文章标为已读`)
    }
  }, [runFeedsMutation, showNotice, unreadVisibleItems])

  const handleInputKeyDown = useCallback((event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape' && (event.nativeEvent.isComposing || event.keyCode === 229)) {
      event.stopPropagation()
    }
  }, [])

  useEffect(() => {
    if (selectedFeedId !== 'all' && !feedsState.feeds.some((feed) => feed.id === selectedFeedId)) {
      setSelectedFeedId('all')
    }
  }, [feedsState.feeds, selectedFeedId])

  const canMutate = hydrated && !loadError

  return (
    <NewtabGlassSurface
      as="section"
      tone="surface"
      id="newtab-rss-module"
      aria-labelledby="newtab-rss-heading"
      onContextMenu={stopModuleContextMenu}
      className="newtab-widget-card relative flex h-full w-full min-w-0 flex-col gap-2.5 overflow-hidden rounded-ds-lg border p-3.5 text-ds-text-primary"
    >
      <header
        data-widget-drag-handle="true"
        className="flex h-7 shrink-0 min-w-0 items-center justify-between gap-2"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon name="Rss" size={14} className="shrink-0 text-ds-text-secondary" aria-hidden="true" />
          <h2
            id="newtab-rss-heading"
            className="m-0 truncate text-[13px] font-semibold leading-5 text-ds-text-primary"
          >
            订阅聚合
          </h2>
          {canMutate && unreadVisibleItems.length > 0 ? (
            <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-ds-accent-soft px-2 text-xs font-medium tabular-nums leading-none text-ds-accent-text">
              {unreadVisibleItems.length} 未读
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {canMutate && unreadVisibleItems.length > 0 ? (
            <Button
              id="newtab-rss-mark-all-read"
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              onClick={() => void handleMarkAllRead()}
            >
              全部已读
            </Button>
          ) : null}
          {canMutate && feedsState.feeds.length > 0 ? (
            <NewtabWidgetHeaderButton
              id="newtab-rss-refresh"
              disabled={refreshing}
              aria-label="刷新订阅源"
              title="刷新订阅源"
              onClick={() => void handleRefreshAll()}
            >
              <Icon
                name="RefreshCw"
                size={13}
                className={refreshing ? 'animate-spin' : undefined}
                aria-hidden="true"
              />
            </NewtabWidgetHeaderButton>
          ) : null}
          <Popover
            id="newtab-rss-manage-panel"
            open={canMutate && manageOpen}
            onOpenChange={(nextOpen) => setManageOpen(canMutate && nextOpen)}
            align="end"
            side={zone === 'footer' ? 'top' : 'bottom'}
            sideOffset={8}
            collisionPadding={12}
            keepMounted={false}
            showArrow={false}
            popupClassName="w-[min(340px,calc(100vw-2rem))] max-w-none gap-2.5 p-3"
            trigger={
              <NewtabWidgetHeaderButton
                id="newtab-rss-manage-toggle"
                disabled={!canMutate}
                active={canMutate && manageOpen}
                aria-label={manageOpen ? '收起订阅管理' : '添加或管理订阅源'}
                title={manageOpen ? '收起订阅管理' : '添加或管理订阅源'}
              >
                <Icon name={manageOpen ? 'X' : 'Plus'} size={13} aria-hidden="true" />
              </NewtabWidgetHeaderButton>
            }
          >
            <div className="flex flex-col gap-2.5">
              <form onSubmit={(event) => void handleSubmitCustomFeed(event)} className="flex flex-col gap-1.5">
                <div className="flex min-w-0 items-center gap-1.5">
                  <Input
                    id="newtab-rss-url-input"
                    type="text"
                    inputMode="url"
                    value={draftUrl}
                    onChange={(event) => setDraftUrl(event.target.value)}
                    onKeyDown={handleInputKeyDown}
                    placeholder="输入 RSS / Atom / JSON Feed 地址"
                    aria-label="RSS 订阅地址"
                    className="h-8 flex-1 text-xs"
                  />
                  <Button
                    id="newtab-rss-submit"
                    type="submit"
                    size="sm"
                    variant="primary"
                    disabled={!canMutate || !draftUrl.trim() || refreshing || feedsState.feeds.length >= MAX_RSS_FEEDS}
                    className="h-8 shrink-0 px-3 text-xs"
                  >
                    订阅
                  </Button>
                </div>
                <Input
                  id="newtab-rss-title-input"
                  type="text"
                  value={draftTitle}
                  onChange={(event) => setDraftTitle(event.target.value)}
                  onKeyDown={handleInputKeyDown}
                  placeholder="自定义名称（可选）"
                  aria-label="订阅源名称（可选）"
                  className="h-7 text-xs"
                />
              </form>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-ds-text-muted">精选源一键订阅</span>
                <div className="flex flex-wrap gap-1.5">
                  {RSS_FEED_PRESETS.map((preset) => {
                    const alreadyAdded = subscribedUrlSet.has(preset.url.toLowerCase())
                    return (
                      <Button
                        key={preset.id}
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={!canMutate || alreadyAdded || refreshing || feedsState.feeds.length >= MAX_RSS_FEEDS}
                        onClick={() => void handleSubscribePreset(preset)}
                        className="h-6 rounded-full px-2.5 text-xs"
                      >
                        {alreadyAdded ? `已订阅 · ${preset.title}` : `+ ${preset.title}`}
                      </Button>
                    )
                  })}
                </div>
              </div>

              {feedsState.feeds.length > 0 ? (
                <div className="flex flex-col gap-1 border-t border-ds-border-subtle pt-2">
                  <span className="text-xs font-medium tabular-nums text-ds-text-muted">
                    已订阅 ({feedsState.feeds.length}/{MAX_RSS_FEEDS})
                  </span>
                  <ul className="m-0 flex max-h-[140px] list-none flex-col gap-1 overflow-y-auto p-0 pr-0.5">
                    {feedsState.feeds.map((feed) => (
                      <li
                        key={feed.id}
                        className="flex min-w-0 items-center justify-between gap-2 rounded-ds-sm border border-ds-border-subtle bg-ds-surface-1 px-2 py-1 text-xs"
                      >
                        <span className="min-w-0 truncate text-ds-text-primary">{feed.title}</span>
                        <Button
                          type="button"
                          unstyled
                          aria-label={`取消订阅：${feed.title}`}
                          onClick={() => void handleRemoveFeed(feed)}
                          className={cx(ICON_ACTION_BUTTON_CLASS, 'hover:text-ds-danger-text')}
                        >
                          <Icon name="Trash2" size={12} aria-hidden="true" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          </Popover>
        </div>
      </header>

      {canMutate && feedsState.feeds.length > 1 ? (
        <div className="flex h-6 shrink-0 items-center gap-1 overflow-x-auto" role="group" aria-label="按订阅源筛选">
          <Button
            type="button"
            unstyled
            aria-pressed={selectedFeedId === 'all'}
            onClick={() => setSelectedFeedId('all')}
            className={cx(
              'inline-flex h-6 shrink-0 cursor-pointer items-center rounded-full px-2.5 text-xs font-medium transition-colors duration-ds-fast focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]',
              selectedFeedId === 'all'
                ? 'bg-ds-accent-soft text-ds-accent-text'
                : 'text-ds-text-secondary hover:bg-ds-hover hover:text-ds-text-primary'
            )}
          >
            全部
          </Button>
          {feedsState.feeds.map((feed) => (
            <Button
              key={feed.id}
              type="button"
              unstyled
              aria-pressed={selectedFeedId === feed.id}
              onClick={() => setSelectedFeedId(feed.id)}
              className={cx(
                'inline-flex h-6 max-w-[140px] shrink-0 cursor-pointer items-center truncate rounded-full px-2.5 text-xs font-medium transition-colors duration-ds-fast focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]',
                selectedFeedId === feed.id
                  ? 'bg-ds-accent-soft text-ds-accent-text'
                  : 'text-ds-text-secondary hover:bg-ds-hover hover:text-ds-text-primary'
              )}
            >
              <span className="truncate">{feed.title}</span>
            </Button>
          ))}
        </div>
      ) : null}

      {!hydrated && !loadError ? (
        <div className="flex min-h-0 flex-1 items-center justify-center py-4 text-xs text-ds-text-muted">
          正在加载订阅…
        </div>
      ) : loadError ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 py-4 text-center">
          <StatusMessage lines={2} tone="error" className="w-full max-w-[280px] text-center text-xs leading-relaxed">
            {loadError}
          </StatusMessage>
          <Button
            id="newtab-rss-retry-load"
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => void loadInitialRssState()}
            className="h-8 px-3 text-xs"
          >
            重试
          </Button>
        </div>
      ) : feedsState.feeds.length > 0 ? (
        <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
          {visibleItems.length === 0 ? (
            <div className="flex h-full min-h-[96px] items-center justify-center">
              <EmptyState
                size="card"
                icon="Rss"
                title={refreshing ? '正在拉取最新文章…' : '暂无缓存文章'}
                description={refreshing ? undefined : '点击右上角刷新拉取最新订阅内容。'}
              />
            </div>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {visibleItems.map((item) => {
                const isRead = readIdSet.has(item.id)
                const isBusy = busyItemId === item.id
                const timeLabel = formatRelativeFeedTime(item.publishedAt)
                return (
                  <li
                    key={item.id}
                    className={cx(
                      'group flex min-w-0 items-start justify-between gap-2 rounded-ds-sm border border-ds-border-subtle bg-ds-surface-1 px-2.5 py-2 transition-colors duration-ds-fast hover:border-ds-border-hover hover:bg-ds-hover',
                      isRead && 'opacity-65'
                    )}
                  >
                    <a
                      href={item.url}
                      target={openInNewTab ? '_blank' : '_self'}
                      rel="noopener noreferrer"
                      onClick={(event) => {
                        if (onRecordOpen) {
                          const normalized = normalizeReadLaterUrl(item.url)
                          const matchedBookmarkId = normalized?.canonicalKey
                            ? bookmarkIdByCanonicalUrl.get(normalized.canonicalKey)
                            : undefined
                          if (matchedBookmarkId) {
                            onRecordOpen({
                              id: matchedBookmarkId,
                              url: item.url,
                              title: item.title
                            })
                          }
                        }
                        const isPlainLeftClick =
                          event.button === 0 &&
                          !event.metaKey &&
                          !event.ctrlKey &&
                          !event.shiftKey &&
                          !event.altKey
                        if (!openInNewTab && isPlainLeftClick) {
                          event.preventDefault()
                          void (async () => {
                            try {
                              await handleToggleItemRead(item, true)
                            } finally {
                              window.location.assign(item.url)
                            }
                          })()
                          return
                        }
                        if (!isRead) {
                          void handleToggleItemRead(item, true)
                        }
                      }}
                      className="flex min-w-0 flex-1 flex-col gap-0.5 no-underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
                    >
                      <span className="line-clamp-2 text-[13px] font-medium leading-snug text-ds-text-primary">
                        {item.title}
                      </span>
                      <span className="flex min-w-0 items-center gap-1.5 text-xs tabular-nums leading-4 text-ds-text-muted">
                        <span className="truncate font-medium text-ds-text-secondary/90">{item.feedTitle}</span>
                        {timeLabel ? <span className="shrink-0">· {timeLabel}</span> : null}
                      </span>
                    </a>

                    <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
                      <Button
                        type="button"
                        unstyled
                        disabled={isBusy}
                        aria-label={`加入稍后阅读：${item.title}`}
                        title="加入稍后阅读"
                        onClick={() => void handleAddToReadLater(item)}
                        className={ICON_ACTION_BUTTON_CLASS}
                      >
                        <Icon name="Clock" size={12} aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        unstyled
                        disabled={isBusy}
                        aria-label={`收藏为书签：${item.title}`}
                        title="收藏为书签"
                        onClick={() => void handleSaveAsBookmark(item)}
                        className={ICON_ACTION_BUTTON_CLASS}
                      >
                        <Icon name="BookmarkPlus" size={12} aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        unstyled
                        aria-label={isRead ? `标为未读：${item.title}` : `标为已读：${item.title}`}
                        title={isRead ? '标为未读' : '标为已读'}
                        onClick={() => void handleToggleItemRead(item, !isRead)}
                        className={cx(
                          ICON_ACTION_BUTTON_CLASS,
                          isRead && 'text-ds-accent-text'
                        )}
                      >
                        <Icon name="Check" size={12} aria-hidden="true" />
                      </Button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 rounded-ds-md border border-dashed border-ds-border-subtle bg-ds-surface-1 px-4 py-5 text-center text-xs text-ds-text-secondary">
          <span className="max-w-[260px] leading-relaxed">尚未订阅任何源，支持 RSS / Atom / JSON Feed</span>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={!canMutate}
            onClick={() => setManageOpen(true)}
            className="h-7 shrink-0 px-3 text-xs"
          >
            添加订阅
          </Button>
        </div>
      )}

      <NewtabWidgetToastOverlay
        message={errorMessage || statusNotice}
        tone={errorMessage ? 'error' : 'info'}
        onDismiss={() => {
          setErrorMessage('')
          setStatusNotice('')
        }}
      />
    </NewtabGlassSurface>
  )
}
