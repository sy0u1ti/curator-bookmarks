import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CompositionEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent
} from 'react'
import { Button } from '../../ui/base/Button'
import { Input } from '../../ui/base/Input'
import { Popover } from '../../ui/base/Popover'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import {
  DEFAULT_NEWTAB_CLOCK_PREFS,
  MAX_NEWTAB_CLOCK_GREETING_NAME_LENGTH,
  NEWTAB_CLOCK_PREFS_STORAGE_KEY,
  formatNewtabClockSnapshot,
  loadNewtabClockPrefsDetailed,
  normalizeNewtabClockPrefs,
  saveNewtabClockPrefs,
  type NewtabClockPrefs
} from '../newtab-widgets-data'
import { useNewtabZenMode } from '../newtab-zen-store'
import { NewtabGlassSurface } from './NewtabGlassSurface'
import { NewtabTodayFocusPill } from './NewtabTodayFocusPill'

const CLOCK_TICK_MS = 1000
const GREETING_SAVE_DEBOUNCE_MS = 300

const PILL_BUTTON_CLASS =
  'inline-flex h-6 min-w-[44px] cursor-pointer items-center justify-center rounded-full border border-[var(--newtab-glass-stroke)] px-2.5 text-[11px] font-medium tabular-nums leading-none text-ds-text-secondary transition-[background-color,border-color,color] duration-ds-fast ease-ds-standard hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] aria-pressed:border-ds-accent-line aria-pressed:text-ds-text-primary disabled:pointer-events-none disabled:opacity-45 motion-reduce:transition-none'

function stopControlContextMenu(event: ReactMouseEvent<HTMLElement>): void {
  event.stopPropagation()
}

export function NewtabClockModule() {
  const zenMode = useNewtabZenMode()
  const [now, setNow] = useState<Date>(() => new Date())
  const [prefs, setPrefs] = useState<NewtabClockPrefs>(DEFAULT_NEWTAB_CLOCK_PREFS)
  const [greetingNameDraft, setGreetingNameDraft] = useState(
    DEFAULT_NEWTAB_CLOCK_PREFS.greetingName
  )
  const [hydrated, setHydrated] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const prefsRef = useRef<NewtabClockPrefs>(DEFAULT_NEWTAB_CLOCK_PREFS)
  const greetingDraftRef = useRef(DEFAULT_NEWTAB_CLOCK_PREFS.greetingName)
  const isGreetingFocusedRef = useRef(false)
  const isGreetingComposingRef = useRef(false)
  const hasPendingGreetingEditRef = useRef(false)
  const greetingSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hydratedRef = useRef(false)
  const loadErrorRef = useRef('')
  const mountedRef = useRef(true)
  const loadRequestIdRef = useRef(0)
  const pickerTriggerRef = useRef<HTMLButtonElement | null>(null)

  const clearGreetingSaveTimer = useCallback(() => {
    if (greetingSaveTimerRef.current !== null) {
      clearTimeout(greetingSaveTimerRef.current)
      greetingSaveTimerRef.current = null
    }
  }, [])

  const reloadClockPrefs = useCallback(async () => {
    const requestId = loadRequestIdRef.current + 1
    loadRequestIdRef.current = requestId
    loadErrorRef.current = ''
    setLoadError('')

    const result = await loadNewtabClockPrefsDetailed()
    if (!mountedRef.current || loadRequestIdRef.current !== requestId) {
      return
    }
    if (result.ok) {
      prefsRef.current = result.prefs
      hydratedRef.current = true
      loadErrorRef.current = ''
      setPrefs(result.prefs)
      if (!isGreetingFocusedRef.current && !isGreetingComposingRef.current) {
        greetingDraftRef.current = result.prefs.greetingName
        setGreetingNameDraft(result.prefs.greetingName)
      }
      setHydrated(true)
      setLoadError('')
      return
    }
    const message = result.error || '读取时钟偏好失败'
    hydratedRef.current = false
    loadErrorRef.current = message
    setHydrated(false)
    setLoadError(message)
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void reloadClockPrefs()

    const storageOnChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    if (!storageOnChanged) {
      return () => {
        mountedRef.current = false
      }
    }

    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' || !(NEWTAB_CLOCK_PREFS_STORAGE_KEY in changes) || !mountedRef.current) {
        return
      }
      loadRequestIdRef.current += 1
      const loaded = normalizeNewtabClockPrefs(changes[NEWTAB_CLOCK_PREFS_STORAGE_KEY]?.newValue)
      prefsRef.current = loaded
      hydratedRef.current = true
      loadErrorRef.current = ''
      setPrefs(loaded)
      if (!isGreetingFocusedRef.current && !isGreetingComposingRef.current) {
        greetingDraftRef.current = loaded.greetingName
        setGreetingNameDraft(loaded.greetingName)
      }
      setHydrated(true)
      setLoadError('')
    }

    storageOnChanged.addListener(handleStorageChanged)
    return () => {
      mountedRef.current = false
      storageOnChanged.removeListener(handleStorageChanged)
    }
  }, [reloadClockPrefs])

  useEffect(() => {
    let intervalId: ReturnType<typeof setInterval> | null = null

    const clearTick = () => {
      if (intervalId !== null) {
        clearInterval(intervalId)
        intervalId = null
      }
    }

    const startTick = () => {
      clearTick()
      if (zenMode || document.visibilityState === 'hidden') {
        return
      }
      setNow(new Date())
      intervalId = setInterval(() => {
        setNow(new Date())
      }, CLOCK_TICK_MS)
    }

    const handleVisibilityChange = () => {
      if (zenMode || document.visibilityState === 'hidden') {
        clearTick()
      } else {
        startTick()
      }
    }

    startTick()
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      clearTick()
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [zenMode])

  const snapshot = useMemo(
    () => formatNewtabClockSnapshot(now, prefs),
    [now, prefs]
  )

  const updatePrefs = useCallback((patch: Partial<NewtabClockPrefs>) => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
      return
    }
    loadRequestIdRef.current += 1
    const next = normalizeNewtabClockPrefs({ ...prefsRef.current, ...patch })
    prefsRef.current = next
    setPrefs(next)
    void saveNewtabClockPrefs(next).catch(() => undefined)
  }, [])

  const flushGreetingNameSave = useCallback(
    (syncDraftWithStored: boolean) => {
      clearGreetingSaveTimer()
      if (hasPendingGreetingEditRef.current) {
        hasPendingGreetingEditRef.current = false
        const trimmedDraft = greetingDraftRef.current
          .slice(0, MAX_NEWTAB_CLOCK_GREETING_NAME_LENGTH)
          .trim()
        if (trimmedDraft !== prefsRef.current.greetingName) {
          updatePrefs({ greetingName: trimmedDraft })
        }
      }
      if (syncDraftWithStored) {
        greetingDraftRef.current = prefsRef.current.greetingName
        setGreetingNameDraft(prefsRef.current.greetingName)
      }
    },
    [clearGreetingSaveTimer, updatePrefs]
  )

  useEffect(() => {
    return () => {
      clearGreetingSaveTimer()
      if (
        hasPendingGreetingEditRef.current &&
        hydratedRef.current &&
        !loadErrorRef.current
      ) {
        hasPendingGreetingEditRef.current = false
        const trimmedDraft = greetingDraftRef.current
          .slice(0, MAX_NEWTAB_CLOCK_GREETING_NAME_LENGTH)
          .trim()
        if (trimmedDraft !== prefsRef.current.greetingName) {
          const next = normalizeNewtabClockPrefs({
            ...prefsRef.current,
            greetingName: trimmedDraft
          })
          prefsRef.current = next
          void saveNewtabClockPrefs(next).catch(() => undefined)
        }
      }
    }
  }, [clearGreetingSaveTimer])

  const toggleHourFormat = useCallback(() => {
    updatePrefs({ use24Hour: !prefs.use24Hour })
  }, [prefs.use24Hour, updatePrefs])

  const toggleSeconds = useCallback(() => {
    updatePrefs({ showSeconds: !prefs.showSeconds })
  }, [prefs.showSeconds, updatePrefs])

  const toggleLunar = useCallback(() => {
    updatePrefs({ showLunar: !prefs.showLunar })
  }, [prefs.showLunar, updatePrefs])

  const toggleTodayFocus = useCallback(() => {
    updatePrefs({ showTodayFocus: !prefs.showTodayFocus })
  }, [prefs.showTodayFocus, updatePrefs])

  const handleGreetingNameChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const rawValue = event.target.value
      const isComposing =
        isGreetingComposingRef.current ||
        Boolean((event.nativeEvent as InputEvent | undefined)?.isComposing)
      const nextDraft = isComposing
        ? rawValue
        : rawValue.slice(0, MAX_NEWTAB_CLOCK_GREETING_NAME_LENGTH)
      greetingDraftRef.current = nextDraft
      setGreetingNameDraft(nextDraft)
      hasPendingGreetingEditRef.current = true
      clearGreetingSaveTimer()
      if (!isComposing) {
        greetingSaveTimerRef.current = setTimeout(() => {
          greetingSaveTimerRef.current = null
          flushGreetingNameSave(false)
        }, GREETING_SAVE_DEBOUNCE_MS)
      }
    },
    [clearGreetingSaveTimer, flushGreetingNameSave]
  )

  const handleGreetingNameFocus = useCallback(() => {
    isGreetingFocusedRef.current = true
  }, [])

  const handleGreetingNameBlur = useCallback(() => {
    isGreetingFocusedRef.current = false
    isGreetingComposingRef.current = false
    flushGreetingNameSave(true)
  }, [flushGreetingNameSave])

  const handleGreetingNameCompositionStart = useCallback(() => {
    isGreetingComposingRef.current = true
    clearGreetingSaveTimer()
  }, [clearGreetingSaveTimer])

  const handleGreetingNameCompositionEnd = useCallback(
    (event: CompositionEvent<HTMLInputElement>) => {
      isGreetingComposingRef.current = false
      const nextDraft = event.currentTarget.value.slice(0, MAX_NEWTAB_CLOCK_GREETING_NAME_LENGTH)
      greetingDraftRef.current = nextDraft
      setGreetingNameDraft(nextDraft)
      hasPendingGreetingEditRef.current = true
      flushGreetingNameSave(false)
    },
    [flushGreetingNameSave]
  )

  const handleGreetingNameKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (
        event.key === 'Enter' &&
        !isGreetingComposingRef.current &&
        !event.nativeEvent.isComposing
      ) {
        event.preventDefault()
        flushGreetingNameSave(true)
      }
    },
    [flushGreetingNameSave]
  )

  const handleClearGreetingName = useCallback(() => {
    clearGreetingSaveTimer()
    isGreetingComposingRef.current = false
    hasPendingGreetingEditRef.current = false
    greetingDraftRef.current = ''
    setGreetingNameDraft('')
    updatePrefs({ greetingName: '' })
  }, [clearGreetingSaveTimer, updatePrefs])

  useEffect(() => {
    if (!pickerOpen) {
      isGreetingFocusedRef.current = false
      isGreetingComposingRef.current = false
      flushGreetingNameSave(true)
    }
  }, [flushGreetingNameSave, pickerOpen])

  const formattedSeconds = snapshot.secondsText
    ? snapshot.secondsText.startsWith(':')
      ? snapshot.secondsText
      : `:${snapshot.secondsText}`
    : ''
  const colonIndex = snapshot.timeText.indexOf(':')
  const hourText = colonIndex >= 0 ? snapshot.timeText.slice(0, colonIndex) : snapshot.timeText
  const minuteText = colonIndex >= 0 ? snapshot.timeText.slice(colonIndex + 1) : ''
  const hourTens = hourText.length >= 2 ? hourText[0] : ''
  const hourOnes = hourText.length >= 2 ? hourText.slice(1) : hourText
  const isInteractive = hydrated && !loadError

  return (
    <section
      id="newtab-clock-module"
      aria-label="时钟与问候"
      className="group relative mx-auto flex w-[min(480px,100%)] max-w-full flex-col items-center select-none text-center"
    >
      <time
        dateTime={now.toISOString()}
        className="grid min-h-[clamp(44px,7vw,76px)] w-full grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-baseline"
      >
        <span className="flex w-full items-baseline justify-end">
          {snapshot.periodText ? (
            <span className="whitespace-nowrap pr-1.5 text-[clamp(14px,1.8vw,20px)] font-medium leading-none text-ds-text-secondary [text-shadow:var(--newtab-hero-sub-text-shadow)]">
              {snapshot.periodText}
            </span>
          ) : null}
          {hourTens ? (
            <span className="tabular-nums text-[clamp(44px,7vw,76px)] font-semibold leading-none tracking-[-0.03em] text-ds-text-primary [text-shadow:var(--newtab-hero-text-shadow)]">
              {hourTens}
            </span>
          ) : null}
          <span className="tabular-nums text-[clamp(44px,7vw,76px)] font-semibold leading-none tracking-[-0.03em] text-ds-text-primary [text-shadow:var(--newtab-hero-text-shadow)]">
            {hourOnes}
          </span>
        </span>

        <span className="tabular-nums text-[clamp(44px,7vw,76px)] font-semibold leading-none tracking-[-0.03em] text-ds-text-primary [text-shadow:var(--newtab-hero-text-shadow)]">
          {colonIndex >= 0 ? ':' : ''}
        </span>

        <span className="flex w-full items-baseline justify-start">
          <span className="tabular-nums text-[clamp(44px,7vw,76px)] font-semibold leading-none tracking-[-0.03em] text-ds-text-primary [text-shadow:var(--newtab-hero-text-shadow)]">
            {minuteText}
          </span>
          {prefs.showSeconds && formattedSeconds ? (
            <span className="whitespace-nowrap pl-1.5 tabular-nums text-[clamp(20px,2.6vw,30px)] font-medium leading-none tracking-[-0.02em] text-ds-text-secondary [text-shadow:var(--newtab-hero-sub-text-shadow)]">
              {formattedSeconds}
            </span>
          ) : null}
        </span>
      </time>

      <p className="m-0 mt-2 grid min-h-5 w-full grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center text-sm font-medium leading-5 text-ds-text-secondary [text-shadow:var(--newtab-hero-sub-text-shadow)] max-[420px]:text-[13px]">
        <span aria-hidden="true" />
        <span className="inline-flex items-center justify-center gap-x-2 whitespace-nowrap max-[420px]:gap-x-1.5">
          <span className="tabular-nums">{snapshot.dateText}</span>
          {snapshot.greetingText ? (
            <>
              <span aria-hidden="true" className="text-ds-text-muted">
                ·
              </span>
              <span>{snapshot.greetingText}</span>
            </>
          ) : null}
        </span>
        <span className="flex min-w-0 items-center justify-start gap-x-2 pl-2 max-[420px]:gap-x-1.5 max-[420px]:pl-1.5">
          {snapshot.lunarText ? (
            <>
              <span aria-hidden="true" className="shrink-0 text-ds-text-muted">
                ·
              </span>
              <span className="truncate">{snapshot.lunarText}</span>
            </>
          ) : null}
        </span>
      </p>

      <NewtabTodayFocusPill enabled={prefs.showTodayFocus} />

      <div
        onContextMenu={stopControlContextMenu}
        className={cx(
          'mt-1.5 flex h-7 items-center justify-center gap-1.5 transition-opacity duration-ds-fast ease-ds-standard',
          pickerOpen
            ? 'pointer-events-auto opacity-100'
            : 'pointer-events-none opacity-0',
          'group-hover:pointer-events-auto group-hover:opacity-100',
          'group-focus-within:pointer-events-auto group-focus-within:opacity-100',
          'focus-within:pointer-events-auto focus-within:opacity-100',
          '[@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-85'
        )}
      >
        <NewtabGlassSurface
          as="button"
          tone="chip"
          type="button"
          disabled={!isInteractive}
          aria-pressed={prefs.use24Hour}
          aria-label={prefs.use24Hour ? '当前 24 小时制，点击切换为 12 小时制' : '当前 12 小时制，点击切换为 24 小时制'}
          onClick={toggleHourFormat}
          className={PILL_BUTTON_CLASS}
        >
          {prefs.use24Hour ? '24h' : '12h'}
        </NewtabGlassSurface>

        <NewtabGlassSurface
          as="button"
          tone="chip"
          type="button"
          disabled={!isInteractive}
          aria-pressed={prefs.showSeconds}
          aria-label={prefs.showSeconds ? '隐藏秒数' : '显示秒数'}
          onClick={toggleSeconds}
          className={PILL_BUTTON_CLASS}
        >
          显秒
        </NewtabGlassSurface>

        <NewtabGlassSurface
          as="button"
          tone="chip"
          type="button"
          disabled={!isInteractive}
          aria-pressed={prefs.showLunar}
          aria-label={prefs.showLunar ? '隐藏农历日期' : '显示农历日期'}
          onClick={toggleLunar}
          className={PILL_BUTTON_CLASS}
        >
          农历
        </NewtabGlassSurface>

        <NewtabGlassSurface
          as="button"
          tone="chip"
          type="button"
          disabled={!isInteractive}
          aria-pressed={prefs.showTodayFocus}
          aria-label={prefs.showTodayFocus ? '隐藏今日焦点胶囊' : '显示今日焦点胶囊'}
          onClick={toggleTodayFocus}
          className={PILL_BUTTON_CLASS}
        >
          焦点
        </NewtabGlassSurface>

        <Popover
          id="newtab-clock-greeting-popover"
          open={pickerOpen}
          onOpenChange={setPickerOpen}
          align="center"
          side="bottom"
          sideOffset={8}
          keepMounted={false}
          showArrow={false}
          popupClassName="w-[min(280px,calc(100vw-32px))] max-w-none gap-2 p-3 text-left"
          trigger={
            <NewtabGlassSurface
              ref={pickerTriggerRef}
              as="button"
              tone="chip"
              type="button"
              disabled={!isInteractive}
              aria-expanded={pickerOpen}
              aria-controls="newtab-clock-greeting-popover"
              aria-label="自定义问候称呼"
              className={cx(
                PILL_BUTTON_CLASS,
                pickerOpen && 'border-ds-accent-line text-ds-text-primary'
              )}
            >
              问候
            </NewtabGlassSurface>
          }
        >
          <div onContextMenu={stopControlContextMenu} className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="newtab-clock-greeting-name"
                className="text-xs font-semibold leading-4 text-ds-text-primary"
              >
                问候称呼
              </label>
              <div className="flex items-center gap-1">
                {greetingNameDraft ? (
                  <Button
                    type="button"
                    unstyled
                    disabled={!isInteractive}
                    onClick={handleClearGreetingName}
                    className="inline-flex h-5 cursor-pointer items-center rounded-ds-xs px-1 text-[11px] font-medium leading-none text-ds-text-muted transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40"
                  >
                    清除
                  </Button>
                ) : null}
                <Button
                  type="button"
                  unstyled
                  aria-label="关闭问候称呼设置"
                  title="关闭"
                  onClick={() => {
                    setPickerOpen(false)
                    pickerTriggerRef.current?.focus()
                  }}
                  className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-full text-ds-text-muted transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
                >
                  <Icon name="X" size={12} aria-hidden="true" />
                </Button>
              </div>
            </div>
            <Input
              id="newtab-clock-greeting-name"
              type="text"
              size="sm"
              disabled={!isInteractive}
              maxLength={MAX_NEWTAB_CLOCK_GREETING_NAME_LENGTH}
              value={greetingNameDraft}
              onFocus={handleGreetingNameFocus}
              onChange={handleGreetingNameChange}
              onBlur={handleGreetingNameBlur}
              onCompositionStart={handleGreetingNameCompositionStart}
              onCompositionEnd={handleGreetingNameCompositionEnd}
              onKeyDown={handleGreetingNameKeyDown}
              placeholder="可选，例如：小明"
              className="h-8 select-text rounded-ds-sm border-[var(--newtab-glass-stroke)] bg-ds-surface-1 text-xs text-ds-text-primary placeholder:text-ds-text-muted focus:border-ds-accent-line focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--ds-accent)]"
              autoFocus
            />
          </div>
        </Popover>

        {loadError ? (
          <NewtabGlassSurface
            as="button"
            tone="chip"
            type="button"
            title={loadError}
            aria-label="重试读取时钟偏好"
            onClick={() => void reloadClockPrefs()}
            className={cx(PILL_BUTTON_CLASS, 'border-ds-accent-line text-ds-accent-text')}
          >
            重试
          </NewtabGlassSurface>
        ) : null}
      </div>
    </section>
  )
}
