import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import { extractBookmarkData } from '../../../shared/bookmark-tree'
import { getBookmarkTree } from '../../../shared/bookmarks-api'
import { isSafeHttpUrl } from '../../../shared/url-bulk-replace'
import { Button } from '../../../ui/base/Button'
import { StableLabel } from '../../../ui/base/StatusMessage'
import { cx } from '../../../ui/base/utils'
import { Icon } from '../../../ui/icons/Icon'
import {
  DEFAULT_FREQUENT_LIMIT,
  DEFAULT_LOOKBACK_DAYS,
  DEFAULT_NEWTAB_FREQUENT_SITES_PREFS,
  NEWTAB_FREQUENT_SITES_STORAGE_KEY,
  buildFrequentSiteRankings,
  hideFrequentSiteHost,
  loadNewtabFrequentSitesPrefsDetailed,
  normalizeNewtabFrequentSitesPrefs,
  restoreHiddenFrequentHosts,
  saveNewtabFrequentSitesPrefs,
  type FrequentSiteEntry,
  type FrequentSitesViewMode,
  type HistoryVisitInput,
  type NewtabFrequentSitesPrefs
} from '../../newtab-frequent-sites'
import type { NewtabWidgetToastTone } from '../NewtabWidgetToastOverlay'
import {
  openHttpLinkFromWidget,
  type NewTabBookmarkItem,
  type NewTabRecordOpenHandler
} from './types'

type HistoryPermissionState = 'checking' | 'prompt' | 'granted'

const HISTORY_MAX_RESULTS = 300
const MS_PER_DAY = 86_400_000
const BOOKMARK_REFRESH_DEBOUNCE_MS = 120
const SKELETON_SLOTS = [0, 1, 2] as const

const SUB_TAB_BUTTON_CLASS =
  'inline-flex h-5 cursor-pointer items-center rounded-ds-xs px-2 text-xs font-medium leading-none transition-colors duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]'
const RESTORE_CHIP_CLASS =
  'inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-ds-border bg-ds-surface-1 px-2.5 text-xs font-medium tabular-nums leading-none text-ds-text-secondary transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]'
const BOOKMARK_ACTION_CLASS =
  'inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-ds-xs border border-ds-border bg-ds-surface-2 px-2 text-xs font-medium leading-none text-ds-text-primary transition-colors duration-ds-fast ease-ds-standard hover:border-ds-accent-line hover:bg-ds-accent-soft hover:text-ds-accent-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-45'
const HIDE_ACTION_CLASS =
  'inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-muted transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]'

function checkHistoryPermission(): Promise<boolean> {
  if (typeof chrome === 'undefined') {
    return Promise.resolve(false)
  }
  if (typeof chrome.permissions?.contains === 'function') {
    return new Promise((resolve) => {
      try {
        chrome.permissions.contains({ permissions: ['history'] }, (granted) => {
          resolve(!chrome.runtime?.lastError && Boolean(granted))
        })
      } catch {
        resolve(false)
      }
    })
  }
  return Promise.resolve(typeof chrome.history?.search === 'function')
}

function requestHistoryPermissionImmediately(): Promise<{ granted: boolean; errorMessage: string }> {
  if (typeof chrome === 'undefined' || !chrome.permissions) {
    return Promise.resolve({
      granted: false,
      errorMessage: '当前环境不支持申请历史记录权限'
    })
  }
  if (typeof chrome.permissions.request !== 'function') {
    return Promise.resolve({
      granted: false,
      errorMessage: '当前浏览器不支持动态申请历史记录权限'
    })
  }
  return new Promise((resolve) => {
    try {
      chrome.permissions.request({ permissions: ['history'] }, (granted) => {
        const runtimeError = chrome.runtime?.lastError
        if (runtimeError) {
          resolve({
            granted: false,
            errorMessage: runtimeError.message || '申请历史记录权限失败，请重试'
          })
          return
        }
        resolve({
          granted: Boolean(granted),
          errorMessage: ''
        })
      })
    } catch (error) {
      resolve({
        granted: false,
        errorMessage:
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : '申请历史记录权限失败，请重试'
      })
    }
  })
}

function searchRecentHistoryItems(): Promise<HistoryVisitInput[]> {
  if (typeof chrome === 'undefined' || typeof chrome.history?.search !== 'function') {
    return Promise.reject(new Error('当前环境无法读取本地浏览历史'))
  }
  const startTime = Date.now() - DEFAULT_LOOKBACK_DAYS * MS_PER_DAY
  return new Promise((resolve, reject) => {
    try {
      chrome.history.search(
        {
          text: '',
          startTime,
          maxResults: HISTORY_MAX_RESULTS
        },
        (items) => {
          const runtimeError = chrome.runtime?.lastError
          if (runtimeError) {
            reject(new Error(runtimeError.message || '读取本地浏览历史失败'))
            return
          }
          resolve(Array.isArray(items) ? items : [])
        }
      )
    } catch (error) {
      reject(error instanceof Error ? error : new Error('读取本地浏览历史失败'))
    }
  })
}

async function fetchAllBookmarkedUrls(): Promise<string[]> {
  if (typeof chrome === 'undefined' || typeof chrome.bookmarks?.getTree !== 'function') {
    return []
  }
  const tree = await getBookmarkTree()
  const extracted = extractBookmarkData(tree[0])
  return extracted.bookmarks.map((bookmark) => bookmark.url)
}

export interface DigestFrequentTabProps {
  bookmarks?: readonly NewTabBookmarkItem[]
  openInNewTab: boolean
  refreshNonce: number
  onRecordOpen?: NewTabRecordOpenHandler
  onBookmarkCreated?: () => void
  onNotify: (tone: NewtabWidgetToastTone, text: string) => void
  onStatusChange?: (status: { canRefresh: boolean; refreshing: boolean }) => void
}

export function DigestFrequentTab({
  bookmarks,
  openInNewTab,
  refreshNonce,
  onRecordOpen,
  onBookmarkCreated,
  onNotify,
  onStatusChange
}: DigestFrequentTabProps) {
  const [permissionState, setPermissionState] = useState<HistoryPermissionState>('checking')
  const [prefs, setPrefs] = useState<NewtabFrequentSitesPrefs>(DEFAULT_NEWTAB_FREQUENT_SITES_PREFS)
  const [historyItems, setHistoryItems] = useState<HistoryVisitInput[]>([])
  const [fallbackBookmarkedUrls, setFallbackBookmarkedUrls] = useState<string[]>([])
  const [optimisticBookmarkedUrls, setOptimisticBookmarkedUrls] = useState<string[]>([])
  const [dataLoaded, setDataLoaded] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [requestingPermission, setRequestingPermission] = useState(false)
  const [savingKeys, setSavingKeys] = useState<string[]>([])

  const hasSharedBookmarks = bookmarks !== undefined
  const hasSharedBookmarksRef = useRef(hasSharedBookmarks)
  hasSharedBookmarksRef.current = hasSharedBookmarks

  const bookmarkIdByUrl = useMemo(() => {
    const lookup = new Map<string, string>()
    if (!bookmarks) {
      return lookup
    }
    for (const bookmark of bookmarks) {
      if (bookmark.id && typeof bookmark.url === 'string' && bookmark.url.trim()) {
        lookup.set(bookmark.url.trim(), bookmark.id)
      }
    }
    return lookup
  }, [bookmarks])

  const sharedBookmarkedUrls = useMemo<string[] | null>(() => {
    if (bookmarks === undefined) {
      return null
    }
    const urls: string[] = []
    for (const bookmark of bookmarks) {
      if (typeof bookmark.url === 'string' && bookmark.url.trim()) {
        urls.push(bookmark.url)
      }
    }
    return urls
  }, [bookmarks])

  const bookmarkedUrls = useMemo(() => {
    if (sharedBookmarkedUrls !== null) {
      return optimisticBookmarkedUrls.length > 0
        ? [...sharedBookmarkedUrls, ...optimisticBookmarkedUrls]
        : sharedBookmarkedUrls
    }
    return fallbackBookmarkedUrls
  }, [fallbackBookmarkedUrls, optimisticBookmarkedUrls, sharedBookmarkedUrls])

  const mountedRef = useRef(true)
  const prefsRef = useRef<NewtabFrequentSitesPrefs>(DEFAULT_NEWTAB_FREQUENT_SITES_PREFS)
  const permissionStateRef = useRef<HistoryPermissionState>('checking')
  const requestingPermissionRef = useRef(false)
  const savingKeySetRef = useRef<Set<string>>(new Set())
  const dataRequestIdRef = useRef(0)
  const bookmarksRequestIdRef = useRef(0)
  const savePrefsRequestIdRef = useRef(0)
  const prefsHydratedRef = useRef(false)
  const prefsLoadErrorRef = useRef('')
  const inFlightSaveCountRef = useRef(0)
  const missedExternalPrefsChangeRef = useRef(false)
  const prefsWriteQueueRef = useRef<Promise<void>>(Promise.resolve())
  const topTabRef = useRef<HTMLButtonElement | null>(null)
  const unbookmarkedTabRef = useRef<HTMLButtonElement | null>(null)
  const bookmarkRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastHandledRefreshNonceRef = useRef(refreshNonce)

  useEffect(() => {
    onStatusChange?.({
      canRefresh: permissionState === 'granted',
      refreshing
    })
  }, [onStatusChange, permissionState, refreshing])

  const reconcilePrefsFromStorage = useCallback(async () => {
    const prefsResult = await loadNewtabFrequentSitesPrefsDetailed()
    if (!mountedRef.current || inFlightSaveCountRef.current > 0) {
      return
    }
    if (prefsResult.ok) {
      prefsHydratedRef.current = true
      prefsLoadErrorRef.current = ''
      prefsRef.current = prefsResult.prefs
      setPrefs(prefsResult.prefs)
    } else if (!prefsHydratedRef.current) {
      prefsLoadErrorRef.current = prefsResult.errorMessage || '读取常访站点偏好失败'
    }
  }, [])

  const persistPrefs = useCallback(
    (
      buildNextPrefs: (
        currentPrefs: NewtabFrequentSitesPrefs,
        nextUpdatedAt: number
      ) => NewtabFrequentSitesPrefs
    ): boolean => {
      if (!prefsHydratedRef.current || prefsLoadErrorRef.current) {
        onNotify('error', '常访站点偏好尚未加载完成，暂不保存以避免覆盖原配置，请刷新重试')
        return false
      }
      const nextUpdatedAt = Math.max(Date.now(), prefsRef.current.updatedAt + 1)
      const nextPrefs = buildNextPrefs(prefsRef.current, nextUpdatedAt)
      const requestId = savePrefsRequestIdRef.current + 1
      savePrefsRequestIdRef.current = requestId
      prefsRef.current = nextPrefs
      setPrefs(nextPrefs)

      inFlightSaveCountRef.current += 1
      const queuedSave = prefsWriteQueueRef.current
        .then(async () => {
          if (savePrefsRequestIdRef.current !== requestId) {
            return
          }
          const result = await saveNewtabFrequentSitesPrefs(nextPrefs)
          if (!mountedRef.current || savePrefsRequestIdRef.current !== requestId) {
            return
          }
          if (!result.ok && result.errorMessage) {
            onNotify('error', result.errorMessage)
          }
        })
        .finally(() => {
          inFlightSaveCountRef.current = Math.max(0, inFlightSaveCountRef.current - 1)
          if (inFlightSaveCountRef.current === 0 && missedExternalPrefsChangeRef.current) {
            missedExternalPrefsChangeRef.current = false
            void reconcilePrefsFromStorage()
          }
        })
      prefsWriteQueueRef.current = queuedSave.catch(() => {})
      return true
    },
    [onNotify, reconcilePrefsFromStorage]
  )

  const refreshHistoryAndBookmarks = useCallback(
    async (isManualRefresh = false) => {
      if (!prefsHydratedRef.current || prefsLoadErrorRef.current) {
        void reconcilePrefsFromStorage()
      }
      const requestId = dataRequestIdRef.current + 1
      dataRequestIdRef.current = requestId
      setRefreshing(true)
      setLoadError('')

      try {
        const [nextHistoryItems, nextBookmarkedUrls] = await Promise.all([
          searchRecentHistoryItems(),
          hasSharedBookmarksRef.current
            ? Promise.resolve<string[] | null>(null)
            : fetchAllBookmarkedUrls()
        ])
        if (!mountedRef.current || dataRequestIdRef.current !== requestId) {
          return
        }
        setHistoryItems(nextHistoryItems)
        if (nextBookmarkedUrls !== null) {
          setFallbackBookmarkedUrls(nextBookmarkedUrls)
        }
        setDataLoaded(true)
        setLoadError('')
        if (isManualRefresh) {
          onNotify('info', `已刷新最近 ${DEFAULT_LOOKBACK_DAYS} 天常访站点`)
        }
      } catch (error) {
        if (!mountedRef.current || dataRequestIdRef.current !== requestId) {
          return
        }
        const errorMessage =
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : '读取本地浏览历史失败，请重试'
        setLoadError(errorMessage)
        if (isManualRefresh) {
          onNotify('error', errorMessage)
        }
      } finally {
        if (mountedRef.current && dataRequestIdRef.current === requestId) {
          setRefreshing(false)
        }
      }
    },
    [onNotify, reconcilePrefsFromStorage]
  )

  const refreshBookmarkedUrlsOnly = useCallback(async () => {
    if (hasSharedBookmarksRef.current || permissionStateRef.current !== 'granted') {
      return
    }
    const requestId = bookmarksRequestIdRef.current + 1
    bookmarksRequestIdRef.current = requestId
    try {
      const nextBookmarkedUrls = await fetchAllBookmarkedUrls()
      if (!mountedRef.current || bookmarksRequestIdRef.current !== requestId) {
        return
      }
      setFallbackBookmarkedUrls(nextBookmarkedUrls)
    } catch {
    }
  }, [])

  const scheduleBookmarkRefresh = useCallback(() => {
    if (permissionStateRef.current !== 'granted') {
      return
    }
    if (bookmarkRefreshTimerRef.current) {
      clearTimeout(bookmarkRefreshTimerRef.current)
    }
    bookmarkRefreshTimerRef.current = setTimeout(() => {
      bookmarkRefreshTimerRef.current = null
      if (mountedRef.current) {
        void refreshBookmarkedUrlsOnly()
      }
    }, BOOKMARK_REFRESH_DEBOUNCE_MS)
  }, [refreshBookmarkedUrlsOnly])

  useEffect(() => {
    mountedRef.current = true

    void Promise.all([loadNewtabFrequentSitesPrefsDetailed(), checkHistoryPermission()]).then(
      ([prefsResult, hasPermission]) => {
        if (!mountedRef.current) {
          return
        }
        if (prefsResult.ok) {
          prefsHydratedRef.current = true
          prefsLoadErrorRef.current = ''
          prefsRef.current = prefsResult.prefs
          setPrefs(prefsResult.prefs)
        } else {
          prefsHydratedRef.current = false
          prefsLoadErrorRef.current = prefsResult.errorMessage || '读取常访站点偏好失败'
          if (prefsResult.errorMessage) {
            onNotify('error', prefsResult.errorMessage)
          }
        }

        const nextPermissionState: HistoryPermissionState = hasPermission ? 'granted' : 'prompt'
        permissionStateRef.current = nextPermissionState
        setPermissionState(nextPermissionState)

        if (hasPermission) {
          void refreshHistoryAndBookmarks(false)
        }
      }
    )

    const storageOnChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (
        areaName !== 'local' ||
        !(NEWTAB_FREQUENT_SITES_STORAGE_KEY in changes) ||
        !mountedRef.current
      ) {
        return
      }
      if (inFlightSaveCountRef.current > 0) {
        missedExternalPrefsChangeRef.current = true
        return
      }
      const normalized = normalizeNewtabFrequentSitesPrefs(
        changes[NEWTAB_FREQUENT_SITES_STORAGE_KEY]?.newValue
      )
      if (prefsHydratedRef.current && normalized.updatedAt < prefsRef.current.updatedAt) {
        return
      }
      prefsHydratedRef.current = true
      prefsLoadErrorRef.current = ''
      prefsRef.current = normalized
      setPrefs(normalized)
    }
    storageOnChanged?.addListener(handleStorageChanged)

    const permissionsOnRemoved =
      typeof chrome !== 'undefined' ? chrome.permissions?.onRemoved : undefined
    const handlePermissionsRemoved = (removed: chrome.permissions.Permissions) => {
      if (!mountedRef.current || !removed?.permissions?.includes('history')) {
        return
      }
      permissionStateRef.current = 'prompt'
      setPermissionState('prompt')
      setHistoryItems([])
      setDataLoaded(false)
      setLoadError('')
      onNotify('info', '历史记录权限已关闭，可随时重新授权开启')
    }
    permissionsOnRemoved?.addListener(handlePermissionsRemoved)

    return () => {
      mountedRef.current = false
      if (bookmarkRefreshTimerRef.current) {
        clearTimeout(bookmarkRefreshTimerRef.current)
        bookmarkRefreshTimerRef.current = null
      }
      storageOnChanged?.removeListener(handleStorageChanged)
      permissionsOnRemoved?.removeListener(handlePermissionsRemoved)
    }
  }, [onNotify, refreshHistoryAndBookmarks])

  useEffect(() => {
    if (refreshNonce === lastHandledRefreshNonceRef.current) {
      return
    }
    lastHandledRefreshNonceRef.current = refreshNonce
    if (permissionStateRef.current === 'granted') {
      void refreshHistoryAndBookmarks(true)
    }
  }, [refreshHistoryAndBookmarks, refreshNonce])

  useEffect(() => {
    if (hasSharedBookmarks) {
      setOptimisticBookmarkedUrls([])
      return
    }
    if (permissionStateRef.current === 'granted') {
      void refreshBookmarkedUrlsOnly()
    }
    const bookmarksApi = typeof chrome !== 'undefined' ? chrome.bookmarks : undefined
    const handleBookmarkEvent = () => {
      scheduleBookmarkRefresh()
    }
    bookmarksApi?.onCreated?.addListener(handleBookmarkEvent)
    bookmarksApi?.onRemoved?.addListener(handleBookmarkEvent)
    bookmarksApi?.onChanged?.addListener(handleBookmarkEvent)
    return () => {
      bookmarksApi?.onCreated?.removeListener(handleBookmarkEvent)
      bookmarksApi?.onRemoved?.removeListener(handleBookmarkEvent)
      bookmarksApi?.onChanged?.removeListener(handleBookmarkEvent)
    }
  }, [bookmarks, hasSharedBookmarks, refreshBookmarkedUrlsOnly, scheduleBookmarkRefresh])

  const rankings = useMemo(
    () =>
      buildFrequentSiteRankings(historyItems, bookmarkedUrls, prefs, {
        limit: DEFAULT_FREQUENT_LIMIT
      }),
    [bookmarkedUrls, historyItems, prefs]
  )

  const visibleEntries = prefs.viewMode === 'unbookmarked' ? rankings.unbookmarked : rankings.top

  const handleRequestPermission = useCallback(() => {
    if (requestingPermissionRef.current) {
      return
    }
    const requestPromise = requestHistoryPermissionImmediately()
    requestingPermissionRef.current = true
    setRequestingPermission(true)

    void requestPromise.then((result) => {
      requestingPermissionRef.current = false
      if (!mountedRef.current) {
        return
      }
      setRequestingPermission(false)
      if (result.granted) {
        permissionStateRef.current = 'granted'
        setPermissionState('granted')
        onNotify('success', '已开启浏览历史访问，正在整理常访站点')
        void refreshHistoryAndBookmarks(false)
        return
      }
      permissionStateRef.current = 'prompt'
      setPermissionState('prompt')
      onNotify(
        result.errorMessage ? 'error' : 'info',
        result.errorMessage || '未授予浏览历史权限，可随时再次点击「授权开启」'
      )
    })
  }, [onNotify, refreshHistoryAndBookmarks])

  const handleSelectViewMode = useCallback(
    (nextViewMode: FrequentSitesViewMode) => {
      if (prefsRef.current.viewMode === nextViewMode) {
        return
      }
      persistPrefs((currentPrefs, nextUpdatedAt) => ({
        ...currentPrefs,
        viewMode: nextViewMode,
        updatedAt: nextUpdatedAt
      }))
    },
    [persistPrefs]
  )

  const handleFilterKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>, currentMode: FrequentSitesViewMode) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229 || permissionState !== 'granted') {
        return
      }
      let nextMode: FrequentSitesViewMode | null = null
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        nextMode = currentMode === 'top' ? 'unbookmarked' : 'top'
      } else if (event.key === 'Home') {
        nextMode = 'top'
      } else if (event.key === 'End') {
        nextMode = 'unbookmarked'
      }
      if (!nextMode) {
        return
      }
      event.preventDefault()
      handleSelectViewMode(nextMode)
      const targetRef = nextMode === 'top' ? topTabRef : unbookmarkedTabRef
      targetRef.current?.focus()
    },
    [handleSelectViewMode, permissionState]
  )

  const handleHideHost = useCallback(
    (host: string) => {
      const saved = persistPrefs((currentPrefs, nextUpdatedAt) =>
        hideFrequentSiteHost(currentPrefs, host, nextUpdatedAt)
      )
      if (saved) {
        onNotify('info', `已隐藏 ${host} 的站点推荐`)
      }
    },
    [onNotify, persistPrefs]
  )

  const handleRestoreHiddenHosts = useCallback(() => {
    if (prefsRef.current.hiddenHosts.length === 0) {
      return
    }
    const saved = persistPrefs((currentPrefs, nextUpdatedAt) =>
      restoreHiddenFrequentHosts(currentPrefs, nextUpdatedAt)
    )
    if (saved) {
      onNotify('success', '已恢复全部隐藏站点')
    }
  }, [onNotify, persistPrefs])

  const handleQuickBookmark = useCallback(
    async (entry: FrequentSiteEntry) => {
      if (savingKeySetRef.current.has(entry.key)) {
        return
      }
      if (!isSafeHttpUrl(entry.url)) {
        onNotify('error', '仅支持收藏 http 或 https 链接')
        return
      }

      savingKeySetRef.current.add(entry.key)
      setSavingKeys(Array.from(savingKeySetRef.current))

      try {
        if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
          throw new Error('当前环境不可访问后台服务，无法保存到待整理')
        }
        const bookmarkTitle = entry.title.trim() || entry.host
        const response = await new Promise<{
          ok?: boolean
          result?: { id?: string; url?: string; title?: string }
          error?: string
        }>((resolve, reject) => {
          chrome.runtime.sendMessage(
            {
              type: 'inbox:capture',
              url: entry.url,
              title: bookmarkTitle,
              source: 'newtab-frequent-sites',
              silent: true
            },
            (rawResponse) => {
              const runtimeError = chrome.runtime.lastError
              if (runtimeError) {
                reject(new Error(runtimeError.message))
                return
              }
              resolve(
                (rawResponse as {
                  ok?: boolean
                  result?: { id?: string; url?: string; title?: string }
                  error?: string
                }) || { ok: false, error: '后台未返回保存结果' }
              )
            }
          )
        })
        if (!response.ok || !response.result) {
          throw new Error(response.error || '收藏到待整理失败，请重试')
        }
        const savedUrl = String(response.result.url || entry.url)

        if (!mountedRef.current) {
          return
        }
        const appendSavedUrls = (previousUrls: string[]): string[] => {
          const nextUrls = previousUrls.slice()
          if (!nextUrls.includes(savedUrl)) {
            nextUrls.push(savedUrl)
          }
          if (entry.url !== savedUrl && !nextUrls.includes(entry.url)) {
            nextUrls.push(entry.url)
          }
          return nextUrls
        }
        if (hasSharedBookmarksRef.current) {
          setOptimisticBookmarkedUrls(appendSavedUrls)
        } else {
          setFallbackBookmarkedUrls(appendSavedUrls)
        }
        onBookmarkCreated?.()
        onNotify('success', '已收藏到待整理')
      } catch (error) {
        if (!mountedRef.current) {
          return
        }
        const errorMessage =
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : '收藏到待整理失败，请重试'
        onNotify('error', errorMessage)
      } finally {
        savingKeySetRef.current.delete(entry.key)
        if (mountedRef.current) {
          setSavingKeys(Array.from(savingKeySetRef.current))
        }
      }
    },
    [onBookmarkCreated, onNotify]
  )

  const isCheckingOrInitialLoad =
    permissionState === 'checking' || (permissionState === 'granted' && !dataLoaded && !loadError)
  const hiddenCount = prefs.hiddenHosts.length

  return (
    <div className="flex min-h-0 flex-col gap-2">
      {permissionState === 'granted' ? (
        <div className="flex shrink-0 min-w-0 items-center justify-between gap-2">
          <div
            role="group"
            aria-label="常访站点筛选"
            className="inline-flex h-6 items-center gap-0.5 rounded-ds-sm border border-ds-border-subtle bg-ds-surface-1 p-0.5"
          >
            <Button
              ref={topTabRef}
              type="button"
              id="newtab-frequent-tab-top"
              aria-pressed={prefs.viewMode === 'top'}
              unstyled
              onClick={() => handleSelectViewMode('top')}
              onKeyDown={(event) => handleFilterKeyDown(event, 'top')}
              className={cx(
                SUB_TAB_BUTTON_CLASS,
                prefs.viewMode === 'top'
                  ? 'bg-ds-accent-soft text-ds-accent-text'
                  : 'text-ds-text-secondary hover:bg-ds-hover hover:text-ds-text-primary'
              )}
            >
              高频常访
            </Button>
            <Button
              ref={unbookmarkedTabRef}
              type="button"
              id="newtab-frequent-tab-unbookmarked"
              aria-pressed={prefs.viewMode === 'unbookmarked'}
              unstyled
              onClick={() => handleSelectViewMode('unbookmarked')}
              onKeyDown={(event) => handleFilterKeyDown(event, 'unbookmarked')}
              className={cx(
                SUB_TAB_BUTTON_CLASS,
                prefs.viewMode === 'unbookmarked'
                  ? 'bg-ds-accent-soft text-ds-accent-text'
                  : 'text-ds-text-secondary hover:bg-ds-hover hover:text-ds-text-primary'
              )}
            >
              未收藏
            </Button>
          </div>

          {hiddenCount > 0 ? (
            <Button
              type="button"
              unstyled
              onClick={handleRestoreHiddenHosts}
              className={RESTORE_CHIP_CLASS}
              title="恢复全部已隐藏站点"
            >
              <Icon name="RotateCcw" size={12} aria-hidden="true" />
              <span>{`恢复 (${hiddenCount})`}</span>
            </Button>
          ) : null}
        </div>
      ) : null}

      {isCheckingOrInitialLoad ? (
        <div
          role="status"
          aria-live="polite"
          aria-label="正在加载常访站点"
          className="flex flex-col gap-1.5"
        >
          {SKELETON_SLOTS.map((slotIndex) => (
            <div
              key={slotIndex}
              aria-hidden="true"
              className="flex h-[46px] items-center justify-between gap-2 rounded-ds-sm border border-ds-border-subtle bg-ds-surface-1 px-2.5 py-1.5 opacity-60"
            >
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="h-3 w-3/4 rounded-ds-xs bg-ds-hover" />
                <div className="h-2.5 w-1/2 rounded-ds-xs bg-ds-hover" />
              </div>
              <div className="h-5 w-12 shrink-0 rounded-ds-xs bg-ds-hover" />
            </div>
          ))}
        </div>
      ) : permissionState === 'prompt' ? (
        <div className="flex min-h-[104px] flex-col items-center justify-center gap-2.5 rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 px-4 py-4 text-center">
          <span
            aria-hidden="true"
            className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-ds-border-subtle bg-ds-surface-2 text-ds-text-secondary"
          >
            <Icon name="Sparkles" size={15} aria-hidden="true" />
          </span>
          <p className="m-0 max-w-[300px] text-xs leading-relaxed text-ds-text-secondary">
            授权读取本地浏览历史，用于发现常访但未收藏的网站；数据仅在本地处理
          </p>
          <Button
            type="button"
            unstyled
            disabled={requestingPermission}
            onClick={handleRequestPermission}
            className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-ds-sm border border-ds-accent-line bg-ds-accent-soft px-3 text-xs font-medium leading-none text-ds-accent-text transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-45"
          >
            <StableLabel reserve={['授权开启', '正在请求授权…']} text={requestingPermission ? '正在请求授权…' : '授权开启'} />
          </Button>
        </div>
      ) : loadError ? (
        <div
          role="alert"
          className="flex h-full min-h-[84px] flex-col items-center justify-center gap-2.5 rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 px-4 py-4 text-center"
        >
          <span className="max-w-[400px] text-xs leading-relaxed text-ds-danger-text">
            {loadError}
          </span>
          <Button
            type="button"
            unstyled
            onClick={() => void refreshHistoryAndBookmarks(false)}
            className="inline-flex h-7 cursor-pointer items-center rounded-ds-sm border border-ds-accent-line bg-ds-accent-soft px-2.5 text-xs font-medium leading-none text-ds-accent-text transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
          >
            重试
          </Button>
        </div>
      ) : visibleEntries.length === 0 ? (
        <div className="flex h-full min-h-[84px] items-center justify-center px-3 py-4 text-center text-xs leading-relaxed text-ds-text-secondary">
          {prefs.viewMode === 'unbookmarked'
            ? '常访站点都已收藏啦，可切换到「高频常访」查看。'
            : hiddenCount > 0
              ? '当前符合条件的站点均已隐藏，可点击上方恢复隐藏。'
              : `最近 ${DEFAULT_LOOKBACK_DAYS} 天暂无可展示的常访浏览记录。`}
        </div>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {visibleEntries.map((entry) => {
            const canOpen = isSafeHttpUrl(entry.url)
            const isSaving = savingKeys.includes(entry.key)
            const visitLabel = `${entry.visitCount} 次`
            const matchedBookmarkId = bookmarkIdByUrl.get(entry.url.trim())

            return (
              <li
                key={entry.key}
                className="group flex min-h-[46px] min-w-0 items-center justify-between gap-2 rounded-ds-sm border border-ds-border-subtle bg-ds-surface-1 px-2.5 py-1.5 transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border-hover hover:bg-ds-hover"
              >
                {canOpen ? (
                  <a
                    href={entry.url}
                    target={openInNewTab ? '_blank' : undefined}
                    rel={openInNewTab ? 'noopener noreferrer' : undefined}
                    onClick={(event) =>
                      openHttpLinkFromWidget(event, entry.url, {
                        openInNewTab,
                        recordPayload: matchedBookmarkId
                          ? { id: matchedBookmarkId, url: entry.url, title: entry.title }
                          : undefined,
                        onRecordOpen,
                        onError: (message) => onNotify('error', message)
                      })
                    }
                    title={`${entry.title} — ${entry.url}`}
                    className="min-w-0 flex-1 rounded-ds-xs text-left no-underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
                  >
                    <span className="block truncate text-xs font-medium leading-4 text-ds-text-primary">
                      {entry.title}
                    </span>
                    <span className="mt-0.5 flex min-w-0 items-center gap-1 text-xs tabular-nums leading-4 text-ds-text-secondary">
                      <span className="min-w-0 truncate">{entry.host}</span>
                      <span aria-hidden="true" className="shrink-0 text-ds-text-muted">
                        ·
                      </span>
                      <span className="shrink-0 text-ds-text-muted">{visitLabel}</span>
                    </span>
                  </a>
                ) : (
                  <div className="min-w-0 flex-1 text-left opacity-70">
                    <span className="block truncate text-xs font-medium leading-4 text-ds-text-primary">
                      {entry.title}
                    </span>
                    <span className="mt-0.5 block truncate text-xs tabular-nums leading-4 text-ds-text-secondary">
                      {`${entry.host} · ${visitLabel}`}
                    </span>
                  </div>
                )}

                <div className="flex shrink-0 items-center gap-1">
                  {entry.isBookmarked ? (
                    <span className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-ds-success-soft px-2 text-xs font-medium leading-none text-ds-success-text">
                      <Icon name="Check" size={12} aria-hidden="true" />
                      <span>已收藏</span>
                    </span>
                  ) : (
                    <Button
                      type="button"
                      unstyled
                      disabled={isSaving}
                      aria-label={`收藏 ${entry.title} 到待整理`}
                      title="一键收藏到待整理"
                      onClick={() => void handleQuickBookmark(entry)}
                      className={BOOKMARK_ACTION_CLASS}
                    >
                      <Icon
                        name={isSaving ? 'LoaderCircle' : 'BookmarkPlus'}
                        size={12}
                        className={isSaving ? 'animate-spin' : undefined}
                        aria-hidden="true"
                      />
                      <span>收藏</span>
                    </Button>
                  )}
                  <Button
                    type="button"
                    unstyled
                    aria-label="隐藏此站点"
                    title={`隐藏 ${entry.host}`}
                    onClick={() => handleHideHost(entry.host)}
                    className={HIDE_ACTION_CLASS}
                  >
                    <Icon name="EyeOff" size={12} aria-hidden="true" />
                  </Button>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
