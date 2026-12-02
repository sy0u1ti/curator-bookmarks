import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent
} from 'react'
import {
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  MapPin,
  Moon,
  RefreshCw,
  Search,
  Sun,
  X
} from 'lucide-react'
import { Button } from '../../ui/base/Button'
import { Input } from '../../ui/base/Input'
import { cx } from '../../ui/base/utils'
import {
  DEFAULT_NEWTAB_WEATHER_PREFS,
  NEWTAB_WEATHER_CACHE_STORAGE_KEY,
  NEWTAB_WEATHER_PREFS_STORAGE_KEY,
  WEATHER_DATA_SOURCE_LABEL,
  WEATHER_PRESET_CITIES,
  buildWeatherLocationKey,
  describeWmoWeatherCode,
  fetchWeatherForecast,
  formatForecastDayLabel,
  formatLocalIsoDate,
  formatTemperatureLabel,
  formatTemperatureValue,
  hasWeatherHostPermission,
  isWeatherCacheFresh,
  isWeatherHostPermissionError,
  loadNewtabWeatherCache,
  loadNewtabWeatherPrefsDetailed,
  normalizeNewtabWeatherPrefs,
  normalizeNewtabWeatherSnapshot,
  requestWeatherHostPermission,
  saveNewtabWeatherCache,
  saveNewtabWeatherPrefs,
  searchWeatherCities,
  selectUpcomingForecastDays,
  type NewtabWeatherIconKey,
  type NewtabWeatherLocation,
  type NewtabWeatherPrefs,
  type NewtabWeatherSnapshot
} from '../newtab-weather'
import { NewtabGlassSurface } from './NewtabGlassSurface'
import { NewtabWidgetHeaderButton } from './NewtabWidgetHeaderButton'
import {
  NewtabWidgetToastOverlay,
  type NewtabWidgetToastTone
} from './NewtabWidgetToastOverlay'
import { stopModuleContextMenu } from './widgets/types'

type WeatherHostPermissionState = 'checking' | 'granted' | 'missing'

const HEADER_PILL_BASE_CLASS =
  'inline-flex h-6 cursor-pointer items-center justify-center rounded-full border border-ds-border bg-ds-surface-1 text-xs font-medium tabular-nums leading-none text-ds-text-secondary transition-[background-color,border-color,color] duration-ds-fast ease-ds-standard hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-45'

const HEADER_PILL_CLASS = `${HEADER_PILL_BASE_CLASS} px-2`

function renderWeatherConditionIcon(
  iconKey: NewtabWeatherIconKey,
  size: number,
  className?: string
) {
  const iconProps = {
    size,
    strokeWidth: 1.75,
    className: cx('shrink-0', className),
    'aria-hidden': true as const
  }

  switch (iconKey) {
    case 'sun':
      return <Sun {...iconProps} />
    case 'moon':
      return <Moon {...iconProps} />
    case 'cloud-sun':
      return <CloudSun {...iconProps} />
    case 'fog':
      return <CloudFog {...iconProps} />
    case 'drizzle':
      return <CloudDrizzle {...iconProps} />
    case 'rain':
      return <CloudRain {...iconProps} />
    case 'snow':
      return <CloudSnow {...iconProps} />
    case 'storm':
      return <CloudLightning {...iconProps} />
    case 'cloud':
    default:
      return <Cloud {...iconProps} />
  }
}

function formatUpdatedClockTime(timestamp: number): string {
  const updatedDate = new Date(timestamp)
  if (!Number.isFinite(updatedDate.getTime())) {
    return ''
  }
  const hours = String(updatedDate.getHours()).padStart(2, '0')
  const minutes = String(updatedDate.getMinutes()).padStart(2, '0')
  return `${hours}:${minutes}`
}

function formatLocationSubLabel(location: NewtabWeatherLocation): string {
  const segments = [location.admin1, location.country].filter(
    (segment): segment is string => Boolean(segment && segment !== location.name)
  )
  return segments.join(' · ')
}

export function NewtabWeatherModule() {
  const [prefs, setPrefs] = useState<NewtabWeatherPrefs>(DEFAULT_NEWTAB_WEATHER_PREFS)
  const [snapshot, setSnapshot] = useState<NewtabWeatherSnapshot | null>(null)
  const [hydrated, setHydrated] = useState(false)
  const [prefsLoadError, setPrefsLoadError] = useState('')
  const [hostPermission, setHostPermission] = useState<WeatherHostPermissionState>('checking')
  const [permissionDeniedNotice, setPermissionDeniedNotice] = useState(false)
  const [loading, setLoading] = useState(false)
  const [fetchError, setFetchError] = useState('')
  const [pickingCity, setPickingCity] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<NewtabWeatherLocation[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [searchSubmitted, setSearchSubmitted] = useState(false)
  const [calendarDayKey, setCalendarDayKey] = useState<string>(() =>
    formatLocalIsoDate(new Date())
  )

  const mountedRef = useRef(true)
  const prefsRef = useRef<NewtabWeatherPrefs>(DEFAULT_NEWTAB_WEATHER_PREFS)
  const snapshotRef = useRef<NewtabWeatherSnapshot | null>(null)
  const hydratedRef = useRef(false)
  const prefsLoadErrorRef = useRef('')
  const hostPermissionRef = useRef<WeatherHostPermissionState>('checking')
  const loadingRef = useRef(false)
  const fetchErrorRef = useRef('')
  const prefsLoadRequestIdRef = useRef(0)
  const permissionRequestIdRef = useRef(0)
  const fetchAbortRef = useRef<AbortController | null>(null)
  const searchAbortRef = useRef<AbortController | null>(null)
  const fetchRequestIdRef = useRef(0)
  const searchRequestIdRef = useRef(0)

  const abortPendingFetch = useCallback(() => {
    if (fetchAbortRef.current) {
      fetchAbortRef.current.abort()
      fetchAbortRef.current = null
    }
  }, [])

  const abortPendingSearch = useCallback(() => {
    if (searchAbortRef.current) {
      searchAbortRef.current.abort()
      searchAbortRef.current = null
    }
  }, [])

  const refreshWeather = useCallback(
    async (location: NewtabWeatherLocation, options: { skipPermissionCheck?: boolean } = {}) => {
      abortPendingFetch()
      const controller = new AbortController()
      fetchAbortRef.current = controller
      const requestId = fetchRequestIdRef.current + 1
      fetchRequestIdRef.current = requestId

      if (!options.skipPermissionCheck) {
        const permitted = await hasWeatherHostPermission()
        if (
          !mountedRef.current ||
          fetchRequestIdRef.current !== requestId ||
          controller.signal.aborted
        ) {
          return
        }
        const nextPermissionState: WeatherHostPermissionState = permitted ? 'granted' : 'missing'
        hostPermissionRef.current = nextPermissionState
        setHostPermission(nextPermissionState)
        if (!permitted) {
          loadingRef.current = false
          setLoading(false)
          if (fetchAbortRef.current === controller) {
            fetchAbortRef.current = null
          }
          return
        }
      }

      loadingRef.current = true
      fetchErrorRef.current = ''
      setLoading(true)
      setFetchError('')

      try {
        const freshSnapshot = await fetchWeatherForecast(location, controller.signal, {
          skipPermissionCheck: true
        })
        if (!mountedRef.current || fetchRequestIdRef.current !== requestId) {
          return
        }
        hostPermissionRef.current = 'granted'
        setHostPermission('granted')
        setPermissionDeniedNotice(false)
        snapshotRef.current = freshSnapshot
        loadingRef.current = false
        fetchErrorRef.current = ''
        setSnapshot(freshSnapshot)
        setLoading(false)
        setFetchError('')
        void saveNewtabWeatherCache(freshSnapshot).catch(() => undefined)
      } catch (error) {
        if (
          !mountedRef.current ||
          fetchRequestIdRef.current !== requestId ||
          controller.signal.aborted
        ) {
          return
        }
        if (isWeatherHostPermissionError(error)) {
          hostPermissionRef.current = 'missing'
          loadingRef.current = false
          fetchErrorRef.current = ''
          setHostPermission('missing')
          setLoading(false)
          setFetchError('')
          return
        }
        const message =
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : '获取天气失败，请重试'
        loadingRef.current = false
        fetchErrorRef.current = message
        setLoading(false)
        setFetchError(message)
      } finally {
        if (fetchAbortRef.current === controller) {
          fetchAbortRef.current = null
          loadingRef.current = false
        }
      }
    },
    [abortPendingFetch]
  )

  const syncLocationSnapshot = useCallback(
    (
      location: NewtabWeatherLocation | null,
      cachedSnapshot: NewtabWeatherSnapshot | null,
      options: { allowFetch?: boolean; skipPermissionCheck?: boolean } = {}
    ) => {
      const allowFetch = options.allowFetch ?? hostPermissionRef.current === 'granted'
      if (!location) {
        abortPendingFetch()
        snapshotRef.current = null
        loadingRef.current = false
        fetchErrorRef.current = ''
        setSnapshot(null)
        setLoading(false)
        setFetchError('')
        return
      }

      const locationKey = buildWeatherLocationKey(location)
      if (cachedSnapshot && cachedSnapshot.locationKey === locationKey) {
        snapshotRef.current = cachedSnapshot
        setSnapshot(cachedSnapshot)
        if (allowFetch && !isWeatherCacheFresh(cachedSnapshot, locationKey)) {
          void refreshWeather(location, { skipPermissionCheck: options.skipPermissionCheck })
        }
        return
      }

      snapshotRef.current = null
      setSnapshot(null)
      if (allowFetch) {
        void refreshWeather(location, { skipPermissionCheck: options.skipPermissionCheck })
      } else {
        abortPendingFetch()
        loadingRef.current = false
        setLoading(false)
      }
    },
    [abortPendingFetch, refreshWeather]
  )

  const reloadWeatherPrefsAndCache = useCallback(async () => {
    const requestId = prefsLoadRequestIdRef.current + 1
    prefsLoadRequestIdRef.current = requestId
    prefsLoadErrorRef.current = ''
    setPrefsLoadError('')

    const [prefsResult, loadedCache, permitted] = await Promise.all([
      loadNewtabWeatherPrefsDetailed(),
      loadNewtabWeatherCache(),
      hasWeatherHostPermission()
    ])
    if (!mountedRef.current || prefsLoadRequestIdRef.current !== requestId) {
      return
    }

    const nextPermissionState: WeatherHostPermissionState = permitted ? 'granted' : 'missing'
    hostPermissionRef.current = nextPermissionState
    setHostPermission(nextPermissionState)
    if (permitted) {
      setPermissionDeniedNotice(false)
    }

    if (!prefsResult.ok) {
      const message = prefsResult.error || '读取天气城市配置失败，请重试'
      hydratedRef.current = false
      prefsLoadErrorRef.current = message
      setHydrated(false)
      setPrefsLoadError(message)
      setPickingCity(false)
      return
    }

    hydratedRef.current = true
    prefsLoadErrorRef.current = ''
    prefsRef.current = prefsResult.prefs
    setPrefs(prefsResult.prefs)
    setPrefsLoadError('')
    setHydrated(true)
    syncLocationSnapshot(prefsResult.prefs.location, loadedCache, {
      allowFetch: permitted,
      skipPermissionCheck: permitted
    })
  }, [syncLocationSnapshot])

  useEffect(() => {
    mountedRef.current = true

    void reloadWeatherPrefsAndCache()

    const storageOnChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    if (!storageOnChanged) {
      return () => {
        mountedRef.current = false
        abortPendingFetch()
        abortPendingSearch()
      }
    }

    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' || !mountedRef.current) {
        return
      }

      if (NEWTAB_WEATHER_CACHE_STORAGE_KEY in changes) {
        const nextCache = normalizeNewtabWeatherSnapshot(
          changes[NEWTAB_WEATHER_CACHE_STORAGE_KEY]?.newValue
        )
        const activeLocation = prefsRef.current.location
        if (
          nextCache &&
          activeLocation &&
          nextCache.locationKey === buildWeatherLocationKey(activeLocation)
        ) {
          snapshotRef.current = nextCache
          fetchErrorRef.current = ''
          setSnapshot(nextCache)
          setFetchError('')
        } else if (!nextCache) {
          snapshotRef.current = null
          setSnapshot(null)
        }
      }

      if (NEWTAB_WEATHER_PREFS_STORAGE_KEY in changes) {
        const previousLocationKey = prefsRef.current.location
          ? buildWeatherLocationKey(prefsRef.current.location)
          : ''
        const nextPrefs = normalizeNewtabWeatherPrefs(
          changes[NEWTAB_WEATHER_PREFS_STORAGE_KEY]?.newValue
        )
        hydratedRef.current = true
        prefsLoadErrorRef.current = ''
        prefsRef.current = nextPrefs
        setPrefs(nextPrefs)
        setPrefsLoadError('')
        setHydrated(true)

        const nextLocationKey = nextPrefs.location
          ? buildWeatherLocationKey(nextPrefs.location)
          : ''
        if (nextLocationKey !== previousLocationKey) {
          setPickingCity(false)
          syncLocationSnapshot(nextPrefs.location, snapshotRef.current, { allowFetch: false })
          if (nextPrefs.location) {
            const targetLocation = nextPrefs.location
            void hasWeatherHostPermission().then((permitted) => {
              if (!mountedRef.current) {
                return
              }
              const nextPermissionState: WeatherHostPermissionState = permitted ? 'granted' : 'missing'
              hostPermissionRef.current = nextPermissionState
              setHostPermission(nextPermissionState)
              if (
                !permitted ||
                !prefsRef.current.location ||
                buildWeatherLocationKey(prefsRef.current.location) !== nextLocationKey
              ) {
                return
              }
              syncLocationSnapshot(targetLocation, snapshotRef.current, {
                allowFetch: true,
                skipPermissionCheck: true
              })
            })
          }
        }
      }
    }

    storageOnChanged.addListener(handleStorageChanged)
    return () => {
      mountedRef.current = false
      abortPendingFetch()
      abortPendingSearch()
      storageOnChanged.removeListener(handleStorageChanged)
    }
  }, [abortPendingFetch, abortPendingSearch, reloadWeatherPrefsAndCache, syncLocationSnapshot])

  useEffect(() => {
    const maybeRefreshStaleOrFailed = async () => {
      if (!hydratedRef.current || Boolean(prefsLoadErrorRef.current) || loadingRef.current) {
        return
      }
      const activeLocation = prefsRef.current.location
      if (!activeLocation) {
        return
      }
      const locationKey = buildWeatherLocationKey(activeLocation)
      const permitted = await hasWeatherHostPermission()
      if (!mountedRef.current) {
        return
      }
      const nextPermissionState: WeatherHostPermissionState = permitted ? 'granted' : 'missing'
      hostPermissionRef.current = nextPermissionState
      setHostPermission(nextPermissionState)
      if (!permitted) {
        return
      }
      setPermissionDeniedNotice(false)
      const latestLocation = prefsRef.current.location
      if (!latestLocation || buildWeatherLocationKey(latestLocation) !== locationKey || loadingRef.current) {
        return
      }
      if (fetchErrorRef.current || !isWeatherCacheFresh(snapshotRef.current, locationKey)) {
        void refreshWeather(latestLocation, { skipPermissionCheck: true })
      }
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') {
        return
      }
      const currentDayKey = formatLocalIsoDate(new Date())
      setCalendarDayKey((previousDayKey) =>
        previousDayKey === currentDayKey ? previousDayKey : currentDayKey
      )
      void maybeRefreshStaleOrFailed()
    }

    const handleOnline = () => {
      void maybeRefreshStaleOrFailed()
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('online', handleOnline)
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('online', handleOnline)
    }
  }, [refreshWeather])

  const resetSearchState = useCallback(() => {
    abortPendingSearch()
    setSearchQuery('')
    setSearchResults([])
    setSearching(false)
    setSearchError('')
    setSearchSubmitted(false)
  }, [abortPendingSearch])

  const handleSelectCity = useCallback(
    (city: NewtabWeatherLocation) => {
      if (!hydratedRef.current || Boolean(prefsLoadErrorRef.current)) {
        return
      }
      const permissionPromise = requestWeatherHostPermission()
      const permissionRequestId = permissionRequestIdRef.current + 1
      permissionRequestIdRef.current = permissionRequestId

      const nextPrefs: NewtabWeatherPrefs = {
        ...prefsRef.current,
        location: city
      }
      prefsRef.current = nextPrefs
      setPrefs(nextPrefs)
      setPickingCity(false)
      resetSearchState()
      void saveNewtabWeatherPrefs(nextPrefs).catch(() => {
        if (mountedRef.current) {
          fetchErrorRef.current = '保存城市配置失败，请重试'
          setFetchError('保存城市配置失败，请重试')
        }
      })
      syncLocationSnapshot(city, snapshotRef.current, { allowFetch: false })

      const selectedLocationKey = buildWeatherLocationKey(city)
      void permissionPromise.then((granted) => {
        if (!mountedRef.current || permissionRequestIdRef.current !== permissionRequestId) {
          return
        }
        const nextPermissionState: WeatherHostPermissionState = granted ? 'granted' : 'missing'
        hostPermissionRef.current = nextPermissionState
        setHostPermission(nextPermissionState)
        setPermissionDeniedNotice(!granted)
        if (!granted) {
          return
        }
        const currentLocation = prefsRef.current.location
        if (!currentLocation || buildWeatherLocationKey(currentLocation) !== selectedLocationKey) {
          return
        }
        syncLocationSnapshot(currentLocation, snapshotRef.current, {
          allowFetch: true,
          skipPermissionCheck: true
        })
      })
    },
    [resetSearchState, syncLocationSnapshot]
  )

  const handleToggleUnit = useCallback(() => {
    if (!hydratedRef.current || Boolean(prefsLoadErrorRef.current)) {
      return
    }
    const nextUnit = prefsRef.current.unit === 'c' ? 'f' : 'c'
    const nextPrefs: NewtabWeatherPrefs = {
      ...prefsRef.current,
      unit: nextUnit
    }
    prefsRef.current = nextPrefs
    setPrefs(nextPrefs)
    void saveNewtabWeatherPrefs(nextPrefs).catch(() => {
      if (mountedRef.current) {
        fetchErrorRef.current = '保存温标配置失败，请重试'
        setFetchError('保存温标配置失败，请重试')
      }
    })
  }, [])

  const handleAuthorizeAndFetch = useCallback(() => {
    if (!hydrated || loading) {
      return
    }
    const permissionPromise = requestWeatherHostPermission()
    const permissionRequestId = permissionRequestIdRef.current + 1
    permissionRequestIdRef.current = permissionRequestId

    void permissionPromise.then((granted) => {
      if (!mountedRef.current || permissionRequestIdRef.current !== permissionRequestId) {
        return
      }
      const nextPermissionState: WeatherHostPermissionState = granted ? 'granted' : 'missing'
      hostPermissionRef.current = nextPermissionState
      setHostPermission(nextPermissionState)
      setPermissionDeniedNotice(!granted)
      fetchErrorRef.current = ''
      setFetchError('')
      if (!granted) {
        return
      }
      if (prefsRef.current.location) {
        void refreshWeather(prefsRef.current.location, { skipPermissionCheck: true })
      }
    })
  }, [hydrated, loading, refreshWeather])

  const handleManualRefresh = useCallback(() => {
    if (!hydrated || !prefsRef.current.location || loading) {
      return
    }
    handleAuthorizeAndFetch()
  }, [handleAuthorizeAndFetch, hydrated, loading])

  const handleToggleCityPicker = useCallback(() => {
    if (!prefsRef.current.location) {
      return
    }
    setPickingCity((current) => {
      if (current) {
        resetSearchState()
      }
      return !current
    })
  }, [resetSearchState])

  const handleSearchSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      const trimmed = searchQuery.trim()
      if (!trimmed) {
        setSearchResults([])
        setSearchError('')
        setSearchSubmitted(false)
        return
      }

      const permissionPromise = requestWeatherHostPermission()
      abortPendingSearch()
      const controller = new AbortController()
      searchAbortRef.current = controller
      const requestId = searchRequestIdRef.current + 1
      searchRequestIdRef.current = requestId

      setSearching(true)
      setSearchError('')
      setSearchSubmitted(false)

      try {
        const granted = await permissionPromise
        if (
          !mountedRef.current ||
          searchRequestIdRef.current !== requestId ||
          controller.signal.aborted
        ) {
          return
        }
        const nextPermissionState: WeatherHostPermissionState = granted ? 'granted' : 'missing'
        hostPermissionRef.current = nextPermissionState
        setHostPermission(nextPermissionState)
        setPermissionDeniedNotice(!granted)
        if (!granted) {
          setSearchResults([])
          setSearchError(`未授予 ${WEATHER_DATA_SOURCE_LABEL} 网络访问权限，无法搜索城市`)
          setSearching(false)
          setSearchSubmitted(false)
          return
        }

        const results = await searchWeatherCities(trimmed, controller.signal, {
          skipPermissionCheck: true
        })
        if (!mountedRef.current || searchRequestIdRef.current !== requestId) {
          return
        }
        setSearchResults(results)
        setSearching(false)
        setSearchSubmitted(true)
      } catch (error) {
        if (
          !mountedRef.current ||
          searchRequestIdRef.current !== requestId ||
          controller.signal.aborted
        ) {
          return
        }
        const message =
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : '城市搜索失败，请重试'
        setSearchResults([])
        setSearchError(message)
        setSearching(false)
        setSearchSubmitted(true)
      } finally {
        if (searchAbortRef.current === controller) {
          searchAbortRef.current = null
        }
      }
    },
    [abortPendingSearch, searchQuery]
  )

  const activeLocationKey = useMemo(
    () => (prefs.location ? buildWeatherLocationKey(prefs.location) : ''),
    [prefs.location]
  )

  const activeSnapshot = useMemo(() => {
    if (!snapshot || !activeLocationKey || snapshot.locationKey !== activeLocationKey) {
      return null
    }
    return snapshot
  }, [activeLocationKey, snapshot])

  const currentCondition = useMemo(
    () =>
      activeSnapshot
        ? describeWmoWeatherCode(activeSnapshot.weatherCode, activeSnapshot.isDay)
        : null,
    [activeSnapshot]
  )

  const forecastRows = useMemo(() => {
    if (!activeSnapshot || activeSnapshot.daily.length === 0) {
      return []
    }
    const referenceNow = new Date()
    return selectUpcomingForecastDays(activeSnapshot.daily, referenceNow, 3).map((day) => ({
      day,
      dayLabel: formatForecastDayLabel(day.date, referenceNow),
      condition: describeWmoWeatherCode(day.weatherCode, true)
    }))
  }, [activeSnapshot, calendarDayKey])

  const showCityPicker = hydrated && !prefsLoadError && (!prefs.location || pickingCity)
  const updatedLabel = activeSnapshot ? formatUpdatedClockTime(activeSnapshot.fetchedAt) : ''
  let weatherToast: {
    message: string
    tone: NewtabWidgetToastTone
    actionLabel?: string
    onAction?: () => void
  } | null = null

  if (!prefsLoadError) {
    if (!hydrated) {
      weatherToast = {
        message: '正在读取天气配置…',
        tone: 'info'
      }
    } else if (showCityPicker) {
      if (searching) {
        weatherToast = {
          message: '正在搜索城市…',
          tone: 'info'
        }
      } else if (searchError) {
        weatherToast = {
          message: searchError,
          tone: hostPermission === 'missing' ? 'info' : 'error'
        }
      } else if (searchSubmitted && searchResults.length === 0) {
        weatherToast = {
          message: '未找到匹配城市，可尝试换个关键词',
          tone: 'info'
        }
      } else if (hostPermission === 'missing') {
        weatherToast = {
          message: `数据来自 ${WEATHER_DATA_SOURCE_LABEL}，搜索或选城市时将申请权限`,
          tone: 'info'
        }
      }
    } else if (fetchError) {
      weatherToast = {
        message: fetchError,
        tone: 'error',
        actionLabel: prefs.location ? '重试' : undefined,
        onAction: prefs.location ? handleManualRefresh : undefined
      }
    } else if (hostPermission === 'missing' && permissionDeniedNotice) {
      weatherToast = {
        message: activeSnapshot
          ? `未授权 ${WEATHER_DATA_SOURCE_LABEL}，当前显示缓存`
          : `未授予 ${WEATHER_DATA_SOURCE_LABEL} 权限，可稍后重试`,
        tone: 'error',
        actionLabel: activeSnapshot ? '授权并获取天气' : undefined,
        onAction: activeSnapshot ? handleAuthorizeAndFetch : undefined
      }
    } else if (hostPermission === 'missing' && activeSnapshot) {
      weatherToast = {
        message: updatedLabel
          ? `${WEATHER_DATA_SOURCE_LABEL} 未授权 · 缓存 ${updatedLabel}`
          : `${WEATHER_DATA_SOURCE_LABEL} 未授权 · 显示缓存`,
        tone: 'info',
        actionLabel: '授权并获取天气',
        onAction: handleAuthorizeAndFetch
      }
    } else if (loading) {
      weatherToast = {
        message: '正在更新天气…',
        tone: 'info'
      }
    }
  }

  return (
    <NewtabGlassSurface
      as="section"
      tone="surface"
      id="newtab-weather-module"
      aria-labelledby="newtab-weather-heading"
      onContextMenu={stopModuleContextMenu}
      className="newtab-widget-card relative flex h-full w-full min-w-0 flex-col gap-2.5 overflow-hidden rounded-ds-lg border p-3.5 text-ds-text-primary"
    >
      <header
        data-widget-drag-handle="true"
        className="flex h-7 shrink-0 min-w-0 items-center justify-between gap-2"
      >
        <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5">
          {prefs.location ? (
            <Button
              type="button"
              unstyled
              aria-expanded={showCityPicker}
              title="切换城市"
              onClick={handleToggleCityPicker}
              className="inline-flex h-7 min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-ds-sm px-1.5 text-left transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
            >
              <MapPin
                size={14}
                strokeWidth={1.75}
                className="shrink-0 text-ds-text-secondary"
                aria-hidden="true"
              />
              <h2
                id="newtab-weather-heading"
                className="m-0 truncate text-[13px] font-semibold leading-5 text-ds-text-primary"
              >
                {prefs.location.name}
              </h2>
            </Button>
          ) : (
            <div className="inline-flex h-7 min-w-0 items-center gap-1.5 px-1.5">
              <CloudSun
                size={14}
                strokeWidth={1.75}
                className="shrink-0 text-ds-text-secondary"
                aria-hidden="true"
              />
              <h2
                id="newtab-weather-heading"
                className="m-0 truncate text-[13px] font-semibold leading-5 text-ds-text-primary"
              >
                天气
              </h2>
            </div>
          )}
        </div>

        <div className="flex h-7 shrink-0 items-center justify-end gap-1">
          <Button
            type="button"
            unstyled
            disabled={!hydrated}
            aria-pressed={prefs.unit === 'f'}
            aria-label={
              prefs.unit === 'c'
                ? '当前摄氏度，点击切换为华氏度'
                : '当前华氏度，点击切换为摄氏度'
            }
            onClick={handleToggleUnit}
            className={cx(
              HEADER_PILL_CLASS,
              'min-w-[38px]',
              prefs.unit === 'f' &&
                'border-ds-accent-line bg-ds-accent-soft text-ds-accent-text hover:bg-ds-active hover:text-ds-accent-text'
            )}
          >
            {prefs.unit === 'c' ? '°C' : '°F'}
          </Button>

          <div className="inline-flex h-7 w-7 shrink-0 items-center justify-center">
            {pickingCity && prefs.location ? (
              <NewtabWidgetHeaderButton
                key="weather-close-picker"
                aria-label="返回天气视图"
                title="返回"
                onClick={handleToggleCityPicker}
              >
                <X size={13} strokeWidth={1.85} aria-hidden="true" />
              </NewtabWidgetHeaderButton>
            ) : prefs.location ? (
              <NewtabWidgetHeaderButton
                key="weather-refresh"
                disabled={!hydrated || loading}
                aria-label="刷新天气"
                title={
                  updatedLabel
                    ? `刷新天气（更新于 ${updatedLabel} · ${WEATHER_DATA_SOURCE_LABEL}）`
                    : '刷新天气'
                }
                onClick={handleManualRefresh}
              >
                <RefreshCw
                  size={13}
                  strokeWidth={1.85}
                  aria-hidden="true"
                  className={cx(loading && 'animate-spin motion-reduce:animate-none')}
                />
              </NewtabWidgetHeaderButton>
            ) : null}
          </div>
        </div>
      </header>

      {prefsLoadError ? (
        <div
          role="alert"
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 px-4 py-3 text-center"
        >
          <span className="text-xs leading-relaxed text-ds-danger-text">{prefsLoadError}</span>
          <Button
            type="button"
            unstyled
            onClick={() => void reloadWeatherPrefsAndCache()}
            className="inline-flex h-7 cursor-pointer items-center rounded-ds-sm border border-ds-accent-line bg-ds-accent-soft px-2.5 text-xs font-medium leading-none text-ds-accent-text transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
          >
            重试
          </Button>
        </div>
      ) : !hydrated ? (
        <>
          <div className="flex min-h-0 flex-1 flex-col justify-between gap-2 overflow-y-auto pr-0.5">
            <div className="flex items-center justify-between gap-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <Cloud size={20} strokeWidth={1.75} className="shrink-0 text-ds-text-muted opacity-60" aria-hidden="true" />
                <span className="text-[26px] font-semibold leading-none tracking-tight tabular-nums text-ds-text-muted">
                  --°
                </span>
              </div>
              <span className="text-xs font-medium leading-4 text-ds-text-muted">读取中</span>
            </div>

            {true ? (
              <div className="grid grid-cols-3 gap-1.5" aria-hidden="true">
                {[0, 1, 2].map((slotIndex) => (
                  <div
                    key={slotIndex}
                    className="flex min-w-0 flex-col items-center justify-center gap-1 rounded-ds-sm border border-ds-border-subtle bg-ds-surface-1 px-2 py-1.5 text-center opacity-55"
                  >
                    <span className="text-xs leading-4 text-ds-text-muted">--</span>
                    <Cloud size={15} strokeWidth={1.75} className="text-ds-text-muted" aria-hidden="true" />
                    <span className="tabular-nums text-xs leading-4 text-ds-text-muted">
                      --° / --°
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </>
      ) : showCityPicker ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          <form
            data-widget-no-drag="true"
            onSubmit={(event) => void handleSearchSubmit(event)}
            className="flex shrink-0 min-w-0 items-center gap-1.5"
          >
            <Input
              size="sm"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="搜索城市，如 成都、Tokyo"
              aria-label="搜索城市"
              className="h-8 min-w-0 flex-1 rounded-ds-sm border-ds-border bg-ds-surface-1 text-xs text-ds-text-primary placeholder:text-ds-text-muted focus:border-ds-accent-line focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--ds-accent)]"
            />
            <Button
              type="submit"
              unstyled
              disabled={searching || !searchQuery.trim()}
              aria-label="搜索城市"
              title="搜索"
              className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-ds-sm border border-ds-border bg-ds-surface-2 text-ds-text-primary transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border-hover hover:bg-ds-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40"
            >
              <Search size={14} strokeWidth={1.85} aria-hidden="true" />
            </Button>
          </form>

          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
            {searchResults.length > 0 ? (
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {searchResults.map((city) => {
                  const cityKey = `${city.name}-${buildWeatherLocationKey(city)}`
                  const subLabel = formatLocationSubLabel(city)
                  return (
                    <li key={cityKey}>
                      <Button
                        type="button"
                        unstyled
                        onClick={() => handleSelectCity(city)}
                        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-ds-sm border border-transparent px-2 py-1.5 text-left text-xs transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border-subtle hover:bg-ds-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
                      >
                        <span className="truncate font-medium text-ds-text-primary">{city.name}</span>
                        {subLabel ? (
                          <span className="shrink-0 truncate text-xs text-ds-text-muted">
                            {subLabel}
                          </span>
                        ) : null}
                      </Button>
                    </li>
                  )
                })}
              </ul>
            ) : null}

            <div className="flex flex-wrap gap-1.5" role="group" aria-label="常用城市">
              {WEATHER_PRESET_CITIES.map((city) => {
                const presetKey = buildWeatherLocationKey(city)
                const isActive = Boolean(activeLocationKey && activeLocationKey === presetKey)
                return (
                  <Button
                    key={presetKey}
                    type="button"
                    unstyled
                    aria-pressed={isActive}
                    onClick={() => handleSelectCity(city)}
                    className={cx(
                      'inline-flex h-6 cursor-pointer items-center rounded-full border px-2.5 text-xs font-medium leading-none transition-[background-color,border-color,color] duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]',
                      isActive
                        ? 'border-ds-accent-line bg-ds-accent-soft text-ds-accent-text'
                        : 'border-ds-border-subtle bg-ds-surface-1 text-ds-text-secondary hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary'
                    )}
                  >
                    {city.name}
                  </Button>
                )
              })}
            </div>
          </div>
        </div>
      ) : hostPermission === 'missing' && !activeSnapshot ? (
        <div className="flex min-h-0 flex-1 min-w-0 flex-col items-center justify-center gap-2 rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 px-3 py-2.5 text-center">
          <span className="max-w-full truncate text-xs leading-4 text-ds-text-secondary">
            {`天气数据来自外部服务 ${WEATHER_DATA_SOURCE_LABEL}`}
          </span>
          <Button
            id="newtab-weather-authorize"
            type="button"
            unstyled
            onClick={handleAuthorizeAndFetch}
            className="inline-flex h-6 cursor-pointer items-center rounded-ds-sm border border-ds-accent-line bg-ds-accent-soft px-2.5 text-xs font-medium leading-none text-ds-accent-text transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
          >
            授权并获取天气
          </Button>
        </div>
      ) : (
        <>
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-0.5">
            <div className="flex flex-col gap-1">
              <div className="flex min-w-0 items-center justify-between gap-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <div className="flex shrink-0 items-start gap-0.5">
                    <span className="tabular-nums text-[28px] font-semibold leading-none tracking-[-0.03em] text-ds-text-primary">
                      {activeSnapshot
                        ? formatTemperatureValue(activeSnapshot.temperatureC, prefs.unit)
                        : '--'}
                    </span>
                    <span className="pt-0.5 text-xs font-medium leading-none text-ds-text-secondary">
                      {prefs.unit === 'c' ? '°C' : '°F'}
                    </span>
                  </div>

                  <div className="flex min-w-0 items-center gap-1.5">
                    {currentCondition ? (
                      renderWeatherConditionIcon(currentCondition.icon, 20, 'text-ds-text-primary')
                    ) : (
                      <Cloud size={20} strokeWidth={1.75} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
                    )}
                    <span className="truncate text-xs font-medium text-ds-text-secondary">
                      {currentCondition
                        ? currentCondition.label
                        : loading
                          ? '加载中'
                          : '暂无数据'}
                    </span>
                  </div>
                </div>

              </div>

              {activeSnapshot ? (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs tabular-nums leading-4 text-ds-text-secondary">
                  <span>体感 {formatTemperatureLabel(activeSnapshot.apparentTemperatureC, prefs.unit)}</span>
                  <span>湿度 {activeSnapshot.humidity === null ? '—' : `${activeSnapshot.humidity}%`}</span>
                  <span>风速 {activeSnapshot.windSpeedKmh === null ? '—' : `${Math.round(activeSnapshot.windSpeedKmh)} km/h`}</span>
                </div>
              ) : null}
            </div>

            {forecastRows.length > 0 ? (
              <div className="grid grid-cols-3 gap-1.5" aria-label="未来 3 日天气预报">
                {forecastRows.map(({ day, dayLabel, condition }) => (
                  <div
                    key={day.date}
                    title={`${dayLabel} ${condition.label}`}
                    className={cx(
                      'flex min-w-0 flex-col items-center justify-center rounded-ds-sm border border-ds-border-subtle bg-ds-surface-1 px-2 text-center',
                      'gap-1 py-1.5'
                    )}
                  >
                    <span className="text-xs font-medium leading-4 text-ds-text-secondary">
                      {dayLabel}
                    </span>
                    {renderWeatherConditionIcon(condition.icon, 15, 'text-ds-text-primary')}
                    <span className="tabular-nums text-xs leading-4">
                      <span className="text-ds-text-muted">
                        {`${formatTemperatureValue(day.tempMinC, prefs.unit)}°`}
                      </span>
                      <span className="mx-0.5 text-ds-text-muted">/</span>
                      <span className="font-medium text-ds-text-primary">
                        {`${formatTemperatureValue(day.tempMaxC, prefs.unit)}°`}
                      </span>
                    </span>
                  </div>
                ))}
              </div>
            ) : loading ? (
              <div className="grid grid-cols-3 gap-1.5" aria-label="未来 3 日天气预报">
                {[0, 1, 2].map((slotIndex) => (
                    <div
                    key={slotIndex}
                    className="flex min-w-0 flex-col items-center justify-center gap-1 rounded-ds-sm border border-ds-border-subtle bg-ds-surface-1 px-2 py-1.5 text-center opacity-55"
                  >
                    <span className="text-xs leading-4 text-ds-text-muted">--</span>
                    <Cloud size={15} strokeWidth={1.75} className="text-ds-text-muted" aria-hidden="true" />
                    <span className="tabular-nums text-xs leading-4 text-ds-text-muted">
                      --° / --°
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </>
      )}

      <NewtabWidgetToastOverlay
        message={weatherToast?.message}
        tone={weatherToast?.tone}
        actionLabel={weatherToast?.actionLabel}
        onAction={weatherToast?.onAction}
      />
    </NewtabGlassSurface>
  )
}
