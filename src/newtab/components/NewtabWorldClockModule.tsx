import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import { writeClipboardText } from '../../shared/clipboard'
import { Button } from '../../ui/base/Button'
import { Input } from '../../ui/base/Input'
import { SliderControl } from '../../ui/base/Slider'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import {
  DEFAULT_NEWTAB_WORLD_CLOCK_STATE,
  MAX_WORLD_CLOCK_CITIES,
  NEWTAB_WORLD_CLOCK_STORAGE_KEY,
  addWorldClockCity,
  buildMultiTimezoneShareText,
  buildSingleCityShareText,
  createDefaultNewtabWorldClockState,
  formatCityClockSnapshot,
  formatScrubOffsetLabel,
  loadNewtabWorldClockDetailed,
  moveWorldClockCity,
  normalizeNewtabWorldClockState,
  removeWorldClockCity,
  resolveLocalTimeZone,
  saveNewtabWorldClockState,
  searchWorldClockCatalog,
  toggleWorldClock24Hour,
  type CityClockSnapshot,
  type NewtabWorldClockState,
  type WorldClockCatalogEntry,
  type WorldClockPeriod
} from '../newtab-world-clock'
import { useNewtabZenMode } from '../newtab-zen-store'
import { usePageVisibleInterval } from '../usePageVisibleInterval'
import { NewtabGlassSurface } from './NewtabGlassSurface'
import { NewtabWidgetHeaderButton } from './NewtabWidgetHeaderButton'
import { NewtabWidgetToastOverlay } from './NewtabWidgetToastOverlay'
import { stopModuleContextMenu } from './widgets/types'

const CLOCK_TICK_MS = 15_000
const STATUS_NOTICE_MS = 3_500
const SCRUB_MIN_MINUTES = -720
const SCRUB_MAX_MINUTES = 720
const SCRUB_STEP_MINUTES = 30
const MAX_PICKER_RESULTS = 10
const SKELETON_SLOTS = [0, 1, 2, 3] as const

const HEADER_BUTTON_BASE_CLASS =
  'inline-flex h-6 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-full border border-ds-border bg-ds-surface-1 text-xs font-medium leading-none text-ds-text-secondary transition-[background-color,border-color,color] duration-ds-fast ease-ds-standard hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40'

const HEADER_BUTTON_CLASS = `${HEADER_BUTTON_BASE_CLASS} px-2`

const TILE_ACTION_BUTTON_CLASS =
  'inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-muted opacity-55 transition-[background-color,color,opacity] duration-ds-fast hover:bg-ds-active hover:text-ds-text-primary hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-25 group-hover:opacity-100 group-focus-within:opacity-100'

const TILE_REMOVE_BUTTON_CLASS =
  'inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-muted opacity-55 transition-[background-color,color,opacity] duration-ds-fast hover:bg-ds-active hover:text-ds-danger-text hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-25 group-hover:opacity-100 group-focus-within:opacity-100'

function getPeriodDotClass(period: WorldClockPeriod): string {
  if (period === 'work') {
    return 'bg-ds-success'
  }
  if (period === 'morning') {
    return 'bg-ds-warning'
  }
  if (period === 'evening') {
    return 'bg-ds-text-secondary'
  }
  return 'bg-ds-border-hover'
}

function serializeWorldClockState(state: NewtabWorldClockState): string {
  return JSON.stringify(state)
}

async function writeTextToClipboard(text: string): Promise<boolean> {
  if (!text) {
    return false
  }
  try {
    await writeClipboardText(text)
    return true
  } catch {
    return false
  }
}

export function NewtabWorldClockModule() {
  const zenMode = useNewtabZenMode()
  const [worldClockState, setWorldClockState] = useState<NewtabWorldClockState>(
    DEFAULT_NEWTAB_WORLD_CLOCK_STATE
  )
  const [hydrated, setHydrated] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [statusNotice, setStatusNotice] = useState('')
  const [nowEpochMs, setNowEpochMs] = useState<number>(() => Date.now())
  const [localTimeZone, setLocalTimeZone] = useState<string>(() => resolveLocalTimeZone())
  const [scrubOffsetMinutes, setScrubOffsetMinutes] = useState(0)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')

  const worldClockStateRef = useRef<NewtabWorldClockState>(DEFAULT_NEWTAB_WORLD_CLOCK_STATE)
  const hydratedRef = useRef(false)
  const loadErrorRef = useRef('')
  const mountedRef = useRef(true)
  const loadRequestIdRef = useRef(0)
  const saveRequestIdRef = useRef(0)
  const inFlightSaveCountRef = useRef(0)
  const isComposingRef = useRef(false)
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const addToggleRef = useRef<HTMLButtonElement | null>(null)

  const showTransientNotice = useCallback((message: string) => {
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = null
    }
    setStatusNotice(message)
    if (message) {
      noticeTimerRef.current = setTimeout(() => {
        noticeTimerRef.current = null
        if (mountedRef.current) {
          setStatusNotice('')
        }
      }, STATUS_NOTICE_MS)
    }
  }, [])

  const getMonotonicTimestamp = useCallback(() => {
    return Math.max(Date.now(), worldClockStateRef.current.updatedAt + 1)
  }, [])

  const persistWorldClock = useCallback((nextState: NewtabWorldClockState) => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
      return
    }
    const requestId = saveRequestIdRef.current + 1
    saveRequestIdRef.current = requestId
    inFlightSaveCountRef.current += 1
    worldClockStateRef.current = nextState
    setWorldClockState(nextState)
    setSaveError('')

    void saveNewtabWorldClockState(nextState)
      .then((result) => {
        inFlightSaveCountRef.current = Math.max(0, inFlightSaveCountRef.current - 1)
        if (!mountedRef.current || saveRequestIdRef.current !== requestId) {
          return
        }
        if (result.ok) {
          setSaveError('')
        } else {
          setSaveError(result.errorMessage || '保存世界时钟设置失败，请重试')
        }
      })
      .catch((error) => {
        inFlightSaveCountRef.current = Math.max(0, inFlightSaveCountRef.current - 1)
        if (!mountedRef.current || saveRequestIdRef.current !== requestId) {
          return
        }
        const errorMessage =
          error instanceof Error && error.message.trim()
            ? error.message.trim()
            : '保存世界时钟设置失败，请重试'
        setSaveError(errorMessage)
      })
  }, [])

  const reloadWorldClock = useCallback(async () => {
    const requestId = loadRequestIdRef.current + 1
    loadRequestIdRef.current = requestId
    loadErrorRef.current = ''
    setLoadError('')

    const result = await loadNewtabWorldClockDetailed()
    if (!mountedRef.current || loadRequestIdRef.current !== requestId) {
      return
    }

    if (result.ok) {
      hydratedRef.current = true
      loadErrorRef.current = ''
      worldClockStateRef.current = result.state
      setHydrated(true)
      setLoadError('')
      setSaveError('')
      setWorldClockState(result.state)
      return
    }

    const message = result.errorMessage || '读取世界时钟数据失败，请重试'
    hydratedRef.current = false
    loadErrorRef.current = message
    setHydrated(false)
    setLoadError(message)
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void reloadWorldClock()

    const storageOnChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    if (!storageOnChanged) {
      return () => {
        mountedRef.current = false
        if (noticeTimerRef.current) {
          clearTimeout(noticeTimerRef.current)
          noticeTimerRef.current = null
        }
      }
    }

    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (
        areaName !== 'local' ||
        !(NEWTAB_WORLD_CLOCK_STORAGE_KEY in changes) ||
        !mountedRef.current
      ) {
        return
      }

      const incoming = normalizeNewtabWorldClockState(
        changes[NEWTAB_WORLD_CLOCK_STORAGE_KEY]?.newValue
      )
      const current = worldClockStateRef.current

      if (serializeWorldClockState(incoming) === serializeWorldClockState(current)) {
        return
      }
      if (
        inFlightSaveCountRef.current > 0 &&
        incoming.updatedAt > 0 &&
        current.updatedAt > 0 &&
        incoming.updatedAt < current.updatedAt
      ) {
        return
      }

      hydratedRef.current = true
      loadErrorRef.current = ''
      worldClockStateRef.current = incoming
      setHydrated(true)
      setLoadError('')
      setSaveError('')
      setWorldClockState(incoming)
    }

    storageOnChanged.addListener(handleStorageChanged)
    return () => {
      mountedRef.current = false
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current)
        noticeTimerRef.current = null
      }
      storageOnChanged.removeListener(handleStorageChanged)
    }
  }, [reloadWorldClock])

  const syncClockNow = useCallback(() => {
    setNowEpochMs(Date.now())
    setLocalTimeZone(resolveLocalTimeZone())
  }, [])

  useEffect(() => {
    if (!zenMode) {
      syncClockNow()
    }
  }, [syncClockNow, zenMode])

  usePageVisibleInterval(syncClockNow, CLOCK_TICK_MS, {
    enabled: !zenMode,
    runOnVisible: true
  })

  useEffect(() => {
    if (pickerOpen) {
      searchInputRef.current?.focus()
    }
  }, [pickerOpen])

  const canMutate = hydrated && !loadError
  const isAtCapacity = worldClockState.cities.length >= MAX_WORLD_CLOCK_CITIES
  const targetEpochMs = nowEpochMs + scrubOffsetMinutes * 60_000
  const scrubOffsetLabel = useMemo(
    () => formatScrubOffsetLabel(scrubOffsetMinutes),
    [scrubOffsetMinutes]
  )

  const snapshots = useMemo<CityClockSnapshot[]>(
    () =>
      worldClockState.cities.map((city) =>
        formatCityClockSnapshot(city, targetEpochMs, localTimeZone, worldClockState.use24Hour)
      ),
    [worldClockState.cities, targetEpochMs, localTimeZone, worldClockState.use24Hour]
  )

  const addedTimeZones = useMemo(
    () => worldClockState.cities.map((city) => city.timeZone),
    [worldClockState.cities]
  )

  const pickerCandidates = useMemo(
    () =>
      pickerOpen
        ? searchWorldClockCatalog(searchQuery, addedTimeZones).slice(0, MAX_PICKER_RESULTS)
        : [],
    [pickerOpen, searchQuery, addedTimeZones]
  )

  const handleToggle24Hour = useCallback(() => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
      return
    }
    const nextState = toggleWorldClock24Hour(worldClockStateRef.current, getMonotonicTimestamp())
    persistWorldClock(nextState)
  }, [getMonotonicTimestamp, persistWorldClock])

  const handleTogglePicker = useCallback(() => {
    if (!canMutate) {
      return
    }
    setPickerOpen((previous) => {
      if (previous) {
        setSearchQuery('')
      }
      return !previous
    })
  }, [canMutate])

  const handleAddCity = useCallback(
    (entry: WorldClockCatalogEntry) => {
      if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
        return
      }
      if (worldClockStateRef.current.cities.length >= MAX_WORLD_CLOCK_CITIES) {
        showTransientNotice(`最多添加 ${MAX_WORLD_CLOCK_CITIES} 个城市`)
        return
      }
      const nextState = addWorldClockCity(
        worldClockStateRef.current,
        entry,
        getMonotonicTimestamp()
      )
      if (nextState === worldClockStateRef.current) {
        return
      }
      persistWorldClock(nextState)
      setSearchQuery('')
      showTransientNotice(`已添加 ${entry.city}`)
      if (nextState.cities.length >= MAX_WORLD_CLOCK_CITIES) {
        setPickerOpen(false)
        addToggleRef.current?.focus()
      }
    },
    [getMonotonicTimestamp, persistWorldClock, showTransientNotice]
  )

  const handleRemoveCity = useCallback(
    (timeZone: string, cityName: string) => {
      if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
        return
      }
      const nextState = removeWorldClockCity(
        worldClockStateRef.current,
        timeZone,
        getMonotonicTimestamp()
      )
      if (nextState === worldClockStateRef.current) {
        return
      }
      persistWorldClock(nextState)
      showTransientNotice(`已移除 ${cityName}`)
    },
    [getMonotonicTimestamp, persistWorldClock, showTransientNotice]
  )

  const handleMoveCity = useCallback(
    (timeZone: string, direction: 'up' | 'down') => {
      if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
        return
      }
      const nextState = moveWorldClockCity(
        worldClockStateRef.current,
        timeZone,
        direction,
        getMonotonicTimestamp()
      )
      if (nextState === worldClockStateRef.current) {
        return
      }
      persistWorldClock(nextState)
    },
    [getMonotonicTimestamp, persistWorldClock]
  )

  const handleRestoreStarterCities = useCallback(() => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
      return
    }
    const starterState = createDefaultNewtabWorldClockState(getMonotonicTimestamp())
    persistWorldClock({
      ...starterState,
      use24Hour: worldClockStateRef.current.use24Hour
    })
    showTransientNotice('已恢复默认 4 个城市')
  }, [getMonotonicTimestamp, persistWorldClock, showTransientNotice])

  const handleCopyAll = useCallback(async () => {
    const shareText = buildMultiTimezoneShareText(snapshots, scrubOffsetMinutes)
    if (!shareText) {
      return
    }
    const copied = await writeTextToClipboard(shareText)
    showTransientNotice(copied ? '已复制跨时区对表' : '复制失败，请检查剪贴板权限')
  }, [scrubOffsetMinutes, showTransientNotice, snapshots])

  const handleCopyCity = useCallback(
    async (snapshot: CityClockSnapshot) => {
      const shareText = buildSingleCityShareText(snapshot, scrubOffsetMinutes)
      const copied = await writeTextToClipboard(shareText)
      showTransientNotice(
        copied ? `已复制 ${snapshot.city.city} 时间` : '复制失败，请检查剪贴板权限'
      )
    },
    [scrubOffsetMinutes, showTransientNotice]
  )

  const handleScrubChange = useCallback((parsed: number) => {
    if (Number.isFinite(parsed)) {
      setScrubOffsetMinutes(parsed)
    }
  }, [])

  const handleResetScrub = useCallback(() => {
    setScrubOffsetMinutes(0)
  }, [])

  const handleSearchKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (isComposingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) {
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setPickerOpen(false)
        setSearchQuery('')
        addToggleRef.current?.focus()
        return
      }
      if (event.key === 'Enter' && pickerCandidates.length > 0 && !isAtCapacity) {
        event.preventDefault()
        event.stopPropagation()
        handleAddCity(pickerCandidates[0])
      }
    },
    [handleAddCity, isAtCapacity, pickerCandidates]
  )

  return (
    <NewtabGlassSurface
      as="section"
      tone="surface"
      id="newtab-world-clock-module"
      aria-labelledby="newtab-world-clock-heading"
      onContextMenu={stopModuleContextMenu}
      className="@container/worldclock newtab-widget-card relative flex h-full w-full min-w-0 flex-col gap-2 overflow-hidden rounded-ds-lg border p-3.5 text-ds-text-primary"
    >
      <header
        data-widget-drag-handle="true"
        className="flex h-7 shrink-0 min-w-0 items-center justify-between gap-2"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon
            name="Globe"
            size={14}
            className="shrink-0 text-ds-text-secondary"
            aria-hidden="true"
          />
          <h2
            id="newtab-world-clock-heading"
            className="m-0 truncate text-[13px] font-semibold leading-5 text-ds-text-primary"
          >
            世界时钟
          </h2>
          {scrubOffsetMinutes !== 0 ? (
            <span
              role="status"
              aria-live="polite"
              className="inline-flex h-5 shrink-0 items-center rounded-full border border-ds-accent-line bg-ds-accent-soft px-1.5 text-xs font-medium tabular-nums leading-none text-ds-accent-text"
            >
              {`${scrubOffsetLabel} 预览`}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            unstyled
            id="newtab-world-clock-format-toggle"
            disabled={!canMutate}
            aria-pressed={worldClockState.use24Hour}
            aria-label="切换 12/24 小时制"
            onClick={handleToggle24Hour}
            className={cx(HEADER_BUTTON_CLASS, 'min-w-[38px] tabular-nums')}
          >
            {worldClockState.use24Hour ? '24H' : '12H'}
          </Button>

          <NewtabWidgetHeaderButton
            id="newtab-world-clock-copy-all"
            disabled={!canMutate || snapshots.length === 0}
            aria-label="复制跨时区对表"
            title="复制跨时区对表"
            onClick={() => void handleCopyAll()}
          >
            <Icon name="Copy" size={13} aria-hidden="true" />
          </NewtabWidgetHeaderButton>

          <NewtabWidgetHeaderButton
            ref={addToggleRef}
            id="newtab-world-clock-add-toggle"
            active={pickerOpen}
            disabled={!canMutate || (isAtCapacity && !pickerOpen)}
            aria-expanded={pickerOpen}
            aria-label={pickerOpen ? '收起添加城市面板' : '添加城市'}
            title={
              pickerOpen
                ? '返回时钟列表'
                : isAtCapacity
                  ? `最多 ${MAX_WORLD_CLOCK_CITIES} 个城市`
                  : '添加城市'
            }
            onClick={handleTogglePicker}
          >
            <Icon name={pickerOpen ? 'X' : 'Plus'} size={13} aria-hidden="true" />
          </NewtabWidgetHeaderButton>
        </div>
      </header>

      {pickerOpen && canMutate ? (
        <div
          id="newtab-world-clock-picker"
          className="flex min-h-0 flex-1 flex-col gap-2"
        >
          <div className="relative flex shrink-0 min-w-0 items-center">
            <Icon
              name="Search"
              size={13}
              className="pointer-events-none absolute left-2.5 text-ds-text-muted"
              aria-hidden="true"
            />
            <Input
              ref={searchInputRef}
              id="newtab-world-clock-search-input"
              size="sm"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onCompositionStart={() => {
                isComposingRef.current = true
              }}
              onCompositionEnd={() => {
                isComposingRef.current = false
              }}
              onKeyDown={handleSearchKeyDown}
              placeholder="搜索城市或时区，如 东京 / PST / London"
              aria-label="搜索城市或时区"
              className="h-8 w-full min-w-0 rounded-ds-sm border-ds-border bg-ds-surface-1 pl-8 text-xs text-ds-text-primary placeholder:text-ds-text-muted focus:border-ds-accent-line focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--ds-accent)]"
            />
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
            {pickerCandidates.length === 0 ? (
              <div className="flex h-full min-h-[76px] items-center justify-center py-4 text-xs text-ds-text-muted">
                未找到匹配的可添加城市
              </div>
            ) : (
              <ul
                aria-label="可添加城市列表"
                className="m-0 flex list-none flex-col gap-1 p-0"
              >
                {pickerCandidates.map((entry) => {
                  const preview = formatCityClockSnapshot(
                    entry,
                    targetEpochMs,
                    localTimeZone,
                    worldClockState.use24Hour
                  )
                  return (
                    <li key={entry.timeZone} className="min-w-0">
                      <Button
                        type="button"
                        unstyled
                        disabled={isAtCapacity}
                        onClick={() => handleAddCity(entry)}
                        className="flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-ds-sm border border-transparent px-2 py-1.5 text-left transition-colors duration-ds-fast hover:border-ds-border-subtle hover:bg-ds-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40"
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-ds-text-primary">
                            {entry.city}
                          </span>
                          <span className="truncate text-xs text-ds-text-muted">
                            {entry.region}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          <span className="text-xs tabular-nums text-ds-text-secondary">
                            {`${preview.timeText} · ${preview.offsetDiffLabel}`}
                          </span>
                          <Icon
                            name="Plus"
                            size={12}
                            className="shrink-0 text-ds-text-muted"
                            aria-hidden="true"
                          />
                        </span>
                      </Button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>
      ) : (
        <>
          <div
            data-widget-no-drag="true"
            className="flex h-7 shrink-0 min-w-0 items-center gap-2 rounded-ds-sm border border-ds-border-subtle bg-ds-surface-1 px-2.5"
          >
            <div className="flex shrink-0 items-center gap-1">
              <Icon
                name="Clock"
                size={12}
                className="shrink-0 text-ds-text-muted"
                aria-hidden="true"
              />
              <span
                className={cx(
                  'min-w-[44px] text-xs tabular-nums leading-4',
                  scrubOffsetMinutes !== 0
                    ? 'font-medium text-ds-accent-text'
                    : 'text-ds-text-secondary'
                )}
              >
                {scrubOffsetLabel}
              </span>
            </div>

            <SliderControl
              id="newtab-world-clock-scrubber"
              min={SCRUB_MIN_MINUTES}
              max={SCRUB_MAX_MINUTES}
              step={SCRUB_STEP_MINUTES}
              defaultValue={0}
              value={scrubOffsetMinutes}
              disabled={!canMutate}
              onValueChange={(nextValue) => handleScrubChange(nextValue)}
              ariaLabel="跨时区对表时间调节"
              className="min-w-0 flex-1"
            />

            {scrubOffsetMinutes !== 0 ? (
              <Button
                type="button"
                unstyled
                id="newtab-world-clock-reset-scrub"
                onClick={handleResetScrub}
                className="inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded-ds-xs border border-ds-accent-line bg-ds-accent-soft px-1.5 text-xs font-medium leading-none text-ds-accent-text transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
              >
                <Icon name="RotateCcw" size={10} aria-hidden="true" />
                <span>回到现在</span>
              </Button>
            ) : (
              <span className="inline-flex h-5 shrink-0 items-center text-xs tabular-nums leading-none text-ds-text-muted">
                ±12h
              </span>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
            {!hydrated && !loadError ? (
              <div
                role="status"
                aria-live="polite"
                aria-label="正在加载世界时钟"
                className="grid grid-cols-1 gap-1.5 @[340px]/worldclock:grid-cols-2"
              >
                {SKELETON_SLOTS.map((slotIndex) => (
                  <div
                    key={slotIndex}
                    aria-hidden="true"
                    className="flex h-[58px] flex-col justify-between rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 px-2.5 py-1.5 opacity-60"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-ds-hover" />
                      <span className="h-3.5 w-14 rounded-ds-xs bg-ds-hover" />
                    </div>
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="h-5 w-16 rounded-ds-xs bg-ds-hover" />
                      <span className="h-3.5 w-20 rounded-ds-xs bg-ds-hover" />
                    </div>
                  </div>
                ))}
              </div>
            ) : loadError ? (
              <div
                role="alert"
                className="flex h-full min-h-[84px] flex-col items-center justify-center gap-2.5 rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 px-4 py-4 text-center"
              >
                <span className="text-xs leading-relaxed text-ds-danger-text">{loadError}</span>
                <Button
                  type="button"
                  unstyled
                  onClick={() => void reloadWorldClock()}
                  className="inline-flex h-7 cursor-pointer items-center rounded-ds-sm border border-ds-accent-line bg-ds-accent-soft px-2.5 text-xs font-medium leading-none text-ds-accent-text transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
                >
                  重试
                </Button>
              </div>
            ) : snapshots.length === 0 ? (
              <div className="flex h-full min-h-[84px] flex-col items-center justify-center gap-2.5 rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 px-4 py-4 text-center">
                <span className="text-xs text-ds-text-secondary">
                  还没有添加城市时区，可随时添加常用地区进行跨时区对表
                </span>
                <div className="flex flex-wrap items-center justify-center gap-1.5">
                  <Button
                    type="button"
                    unstyled
                    onClick={() => setPickerOpen(true)}
                    className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-ds-sm border border-ds-accent-line bg-ds-accent-soft px-2.5 text-xs font-medium leading-none text-ds-accent-text transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
                  >
                    <Icon name="Plus" size={12} aria-hidden="true" />
                    <span>添加城市</span>
                  </Button>
                  <Button
                    type="button"
                    unstyled
                    onClick={handleRestoreStarterCities}
                    className="inline-flex h-7 cursor-pointer items-center rounded-ds-sm border border-ds-border bg-ds-surface-2 px-2.5 text-xs font-medium leading-none text-ds-text-primary transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border-hover hover:bg-ds-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
                  >
                    恢复默认 4 城
                  </Button>
                </div>
              </div>
            ) : (
              <ul
                aria-label="已添加城市时钟列表"
                className="m-0 grid list-none grid-cols-1 gap-1.5 p-0 @[340px]/worldclock:grid-cols-2"
              >
                {snapshots.map((snapshot, index) => {
                  const isDifferentDay = snapshot.dayDiffLabel !== '今天'
                  return (
                    <li
                      key={snapshot.city.timeZone}
                      className="group relative min-w-0 rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 transition-colors duration-ds-fast hover:border-ds-border-hover hover:bg-ds-hover"
                    >
                      <Button
                        type="button"
                        unstyled
                        onClick={() => void handleCopyCity(snapshot)}
                        aria-label={`复制 ${snapshot.city.city} ${snapshot.timeText}（${snapshot.dateLabel}，${snapshot.dayDiffLabel}，${snapshot.offsetDiffLabel}，${snapshot.periodLabel}）`}
                        className="flex min-h-[58px] w-full min-w-0 cursor-pointer flex-col justify-between gap-1 rounded-ds-md px-2.5 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--ds-accent)]"
                      >
                        <span className="flex min-w-0 items-center gap-1.5 pr-16">
                          <span
                            title={snapshot.periodLabel}
                            aria-hidden="true"
                            className={cx(
                              'h-2 w-2 shrink-0 rounded-full',
                              getPeriodDotClass(snapshot.period)
                            )}
                          />
                          <span className="truncate text-xs font-semibold leading-4 text-ds-text-primary">
                            {snapshot.city.city}
                          </span>
                          <span
                            className={cx(
                              'shrink-0 text-xs leading-4',
                              isDifferentDay
                                ? 'rounded-full bg-ds-accent-soft px-1.5 font-medium text-ds-accent-text'
                                : 'text-ds-text-muted'
                            )}
                          >
                            {snapshot.dayDiffLabel}
                          </span>
                        </span>

                        <span className="flex min-w-0 items-baseline justify-between gap-2">
                          <span className="shrink-0 whitespace-nowrap text-base font-semibold leading-5 tracking-tight tabular-nums text-ds-text-primary">
                            {snapshot.timeText}
                          </span>
                          <span className="flex min-w-0 items-center gap-1.5 truncate text-xs tabular-nums leading-4 text-ds-text-muted">
                            <span>{snapshot.dateLabel}</span>
                            <span className="text-ds-text-secondary">{snapshot.offsetDiffLabel}</span>
                          </span>
                        </span>
                      </Button>

                      <div className="absolute top-1.5 right-1.5 flex items-center gap-0.5">
                        <Button
                          type="button"
                          unstyled
                          disabled={index === 0}
                          aria-label={`上移 ${snapshot.city.city}`}
                          title="上移"
                          onClick={() => handleMoveCity(snapshot.city.timeZone, 'up')}
                          className={TILE_ACTION_BUTTON_CLASS}
                        >
                          <Icon name="ArrowUp" size={11} aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          unstyled
                          disabled={index === snapshots.length - 1}
                          aria-label={`下移 ${snapshot.city.city}`}
                          title="下移"
                          onClick={() => handleMoveCity(snapshot.city.timeZone, 'down')}
                          className={TILE_ACTION_BUTTON_CLASS}
                        >
                          <Icon name="ArrowDown" size={11} aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          unstyled
                          aria-label={`移除 ${snapshot.city.city}`}
                          title="移除城市"
                          onClick={() =>
                            handleRemoveCity(snapshot.city.timeZone, snapshot.city.city)
                          }
                          className={TILE_REMOVE_BUTTON_CLASS}
                        >
                          <Icon name="X" size={11} aria-hidden="true" />
                        </Button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </>
      )}

      <NewtabWidgetToastOverlay
        message={saveError || statusNotice}
        tone={saveError ? 'error' : 'info'}
        actionLabel={saveError ? '重试保存' : undefined}
        onAction={saveError ? () => persistWorldClock(worldClockStateRef.current) : undefined}
      />
    </NewtabGlassSurface>
  )
}
