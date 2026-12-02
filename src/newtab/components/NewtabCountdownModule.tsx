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
import { Input } from '../../ui/base/Input'
import { Popover } from '../../ui/base/Popover'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import {
  DEFAULT_NEWTAB_COUNTDOWN_STATE,
  MAX_COUNTDOWN_TITLE_LENGTH,
  MAX_NEWTAB_COUNTDOWN_ITEMS,
  NEWTAB_COUNTDOWN_STORAGE_KEY,
  addNewtabCountdownItem,
  computeCountdownEntry,
  computeTimeProgressSnapshot,
  formatLocalIsoDate,
  loadNewtabCountdownDetailed,
  normalizeCountdownDate,
  normalizeNewtabCountdownState,
  removeNewtabCountdownItem,
  saveNewtabCountdownState,
  sortCountdownEntries,
  togglePinNewtabCountdownItem,
  toggleProgressBarsNewtabCountdown,
  type CountdownDisplayEntry,
  type NewtabCountdownState
} from '../newtab-countdown'
import { useNewtabWidgetZone } from '../newtab-widget-layout'
import { useNewtabZenMode } from '../newtab-zen-store'
import { NewtabGlassSurface } from './NewtabGlassSurface'
import { NewtabWidgetHeaderButton } from './NewtabWidgetHeaderButton'
import { NewtabWidgetToastOverlay } from './NewtabWidgetToastOverlay'
import { stopModuleContextMenu } from './widgets/types'

const MINUTE_MS = 60 * 1000
const STATUS_NOTICE_MS = 3500

const ROW_ICON_ACTION_CLASS =
  'inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-muted opacity-65 transition-[background-color,color,opacity] duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-30 group-hover:opacity-100 group-focus-within:opacity-100'

function getCountdownPillClass(entry: CountdownDisplayEntry): string {
  if (entry.status === 'today') {
    return 'border-ds-accent-line bg-ds-accent-soft text-ds-accent-text'
  }
  if (entry.status === 'upcoming') {
    return 'border-ds-border-subtle bg-ds-surface-2 text-ds-text-primary'
  }
  return 'border-transparent bg-ds-surface-1 text-ds-text-muted'
}

export function NewtabCountdownModule() {
  const zenMode = useNewtabZenMode()
  const zone = useNewtabWidgetZone()
  const [countdownState, setCountdownState] = useState<NewtabCountdownState>(
    DEFAULT_NEWTAB_COUNTDOWN_STATE
  )
  const [hydrated, setHydrated] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [now, setNow] = useState<Date>(() => new Date())
  const [composerOpen, setComposerOpen] = useState(false)
  const [draftTitle, setDraftTitle] = useState('')
  const [draftDate, setDraftDate] = useState<string>(() => formatLocalIsoDate(new Date()))
  const [draftRepeatYearly, setDraftRepeatYearly] = useState(false)
  const [statusNotice, setStatusNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  const countdownStateRef = useRef<NewtabCountdownState>(DEFAULT_NEWTAB_COUNTDOWN_STATE)
  const hydratedRef = useRef(false)
  const savingRef = useRef(false)
  const loadErrorRef = useRef('')
  const changeDuringReadRef = useRef<NewtabCountdownState | null>(null)
  const mountedRef = useRef(true)
  const loadRequestIdRef = useRef(0)
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const titleInputRef = useRef<HTMLInputElement | null>(null)

  const showTransientNotice = useCallback((message: string) => {
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = null
    }
    setStatusNotice(message)
    noticeTimerRef.current = setTimeout(() => {
      if (!mountedRef.current) {
        return
      }
      setStatusNotice('')
      noticeTimerRef.current = null
    }, STATUS_NOTICE_MS)
  }, [])

  const reloadCountdown = useCallback(async () => {
    const requestId = loadRequestIdRef.current + 1
    loadRequestIdRef.current = requestId
    changeDuringReadRef.current = null
    loadErrorRef.current = ''
    setLoadError('')

    const result = await loadNewtabCountdownDetailed()
    if (!mountedRef.current || loadRequestIdRef.current !== requestId) {
      return
    }

    const changeDuringRead = changeDuringReadRef.current
    changeDuringReadRef.current = null
    if (result.ok) {
      const loaded = changeDuringRead ?? result.state
      hydratedRef.current = true
      loadErrorRef.current = ''
      countdownStateRef.current = loaded
      setHydrated(true)
      setLoadError('')
      setCountdownState(loaded)
      return
    }

    const message = result.error || '读取倒计时数据失败'
    console.warn('[Curator] 倒计时读取失败', { stage: 'newtab-countdown:read', requestId })
    hydratedRef.current = false
    loadErrorRef.current = message
    setHydrated(false)
    setLoadError(message)
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void reloadCountdown()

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
      if (
        areaName !== 'local' ||
        !(NEWTAB_COUNTDOWN_STORAGE_KEY in changes) ||
        loadErrorRef.current ||
        !mountedRef.current
      ) {
        return
      }
      const loaded = normalizeNewtabCountdownState(
        changes[NEWTAB_COUNTDOWN_STORAGE_KEY]?.newValue
      )
      if (!hydratedRef.current) {
        changeDuringReadRef.current = loaded
        return
      }
      loadRequestIdRef.current += 1
      countdownStateRef.current = loaded
      if (savingRef.current) return
      setCountdownState(loaded)
    }

    storageOnChanged.addListener(handleStorageChanged)
    return () => {
      mountedRef.current = false
      storageOnChanged.removeListener(handleStorageChanged)
    }
  }, [reloadCountdown])

  useEffect(() => {
    if (zenMode) {
      return
    }
    let alignTimeoutId: ReturnType<typeof setTimeout> | null = null
    let intervalId: ReturnType<typeof setInterval> | null = null

    const clearTimers = () => {
      if (alignTimeoutId !== null) {
        clearTimeout(alignTimeoutId)
        alignTimeoutId = null
      }
      if (intervalId !== null) {
        clearInterval(intervalId)
        intervalId = null
      }
    }

    const startMinuteTick = () => {
      clearTimers()
      if (document.visibilityState === 'hidden') {
        return
      }
      const currentNow = new Date()
      setNow(currentNow)
      const elapsedInMinuteMs = currentNow.getSeconds() * 1000 + currentNow.getMilliseconds()
      const delayUntilNextMinuteMs = Math.max(250, MINUTE_MS - elapsedInMinuteMs)
      alignTimeoutId = setTimeout(() => {
        alignTimeoutId = null
        if (document.visibilityState === 'hidden') {
          return
        }
        setNow(new Date())
        intervalId = setInterval(() => {
          setNow(new Date())
        }, MINUTE_MS)
      }, delayUntilNextMinuteMs)
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        clearTimers()
      } else {
        startMinuteTick()
      }
    }

    startMinuteTick()
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      clearTimers()
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [zenMode])

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current)
        noticeTimerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (!composerOpen) {
      return
    }
    const frameId = requestAnimationFrame(() => {
      const field = titleInputRef.current
      if (field && !savingRef.current && !field.form?.contains(document.activeElement)) {
        field.focus({ preventScroll: true })
      }
    })
    return () => cancelAnimationFrame(frameId)
  }, [composerOpen, saveError])

  const commitCountdownState = useCallback(
    async (
      operation: 'add' | 'remove' | 'pin' | 'progress',
      updater: (current: NewtabCountdownState) => NewtabCountdownState
    ) => {
      if (savingRef.current || !hydratedRef.current || loadErrorRef.current) return false
      const previous = countdownStateRef.current
      const next = updater(previous)
      if (next === previous) return false
      savingRef.current = true
      setSaving(true)
      setSaveError('')
      loadRequestIdRef.current += 1
      try {
        const saved = await saveNewtabCountdownState(next)
        if (!mountedRef.current) return false
        if (countdownStateRef.current === previous) countdownStateRef.current = saved
        setCountdownState(countdownStateRef.current)
        return true
      } catch (error) {
        console.warn('[Curator] 倒计时未保存', {
          stage: 'newtab-countdown:save', operation, reason: error instanceof Error ? error.name : 'unknown'
        })
        if (mountedRef.current) {
          setCountdownState(countdownStateRef.current)
          const reason = error instanceof Error && error.message.trim() ? error.message.trim() : '浏览器未提供错误详情。'
          setSaveError('未保存：' + reason)
        }
        return false
      } finally {
        savingRef.current = false
        if (mountedRef.current) setSaving(false)
      }
    },
    []
  )

  const canEdit = hydrated && !loadError
  const isInteractive = canEdit && !saving
  const isAtItemLimit = countdownState.items.length >= MAX_NEWTAB_COUNTDOWN_ITEMS

  const progressSnapshot = useMemo(() => computeTimeProgressSnapshot(now), [now])

  const progressRows = useMemo(
    () => [
      {
        key: 'day',
        label: '今日',
        ariaLabel: '今日时间进度',
        percent: progressSnapshot.dayPercent,
        remainingText: `剩 ${progressSnapshot.dayRemainingHours} 时`,
        title: `今日已过 ${progressSnapshot.dayPercent}%`
      },
      {
        key: 'month',
        label: '本月',
        ariaLabel: `${progressSnapshot.monthLabel}时间进度`,
        percent: progressSnapshot.monthPercent,
        remainingText: `剩 ${progressSnapshot.monthRemainingDays} 天`,
        title: `${progressSnapshot.monthLabel}已过 ${progressSnapshot.monthPercent}%`
      },
      {
        key: 'year',
        label: '今年',
        ariaLabel: `${progressSnapshot.yearLabel}时间进度`,
        percent: progressSnapshot.yearPercent,
        remainingText: `剩 ${progressSnapshot.yearRemainingDays} 天`,
        title: `${progressSnapshot.yearLabel}已过 ${progressSnapshot.yearPercent}%`
      }
    ],
    [progressSnapshot]
  )

  const sortedEntries = useMemo(() => {
    const computed = countdownState.items.map((item) => computeCountdownEntry(item, now))
    return sortCountdownEntries(computed)
  }, [countdownState.items, now])

  const handleToggleProgressBars = useCallback(() => {
    void commitCountdownState('progress', (current) => toggleProgressBarsNewtabCountdown(current))
  }, [commitCountdownState])

  const handleComposerOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (savingRef.current) return
      if (!nextOpen) {
        setComposerOpen(false)
        setSaveError('')
        return
      }
      if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
        return
      }
      if (countdownStateRef.current.items.length >= MAX_NEWTAB_COUNTDOWN_ITEMS) {
        showTransientNotice(`最多保存 ${MAX_NEWTAB_COUNTDOWN_ITEMS} 条倒计时`)
        return
      }
      if (!normalizeCountdownDate(draftDate)) {
        setDraftDate(formatLocalIsoDate(new Date()))
      }
      setSaveError('')
      setComposerOpen(true)
    },
    [draftDate, showTransientNotice]
  )

  const handleComposerKeyDown = useCallback((event: ReactKeyboardEvent<HTMLFormElement>) => {
    if (event.key === 'Escape' && (event.nativeEvent.isComposing || event.keyCode === 229)) {
      event.stopPropagation()
    }
  }, [])

  const handleAddCountdown = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      if (savingRef.current || !hydratedRef.current || loadErrorRef.current) {
        return
      }
      if (countdownStateRef.current.items.length >= MAX_NEWTAB_COUNTDOWN_ITEMS) {
        showTransientNotice(`最多保存 ${MAX_NEWTAB_COUNTDOWN_ITEMS} 条倒计时`)
        return
      }
      const trimmedTitle = draftTitle.trim()
      if (!trimmedTitle) {
        showTransientNotice('请输入日程标题')
        titleInputRef.current?.focus()
        return
      }
      const validDate = normalizeCountdownDate(draftDate)
      if (!validDate) {
        showTransientNotice('请选择有效日期')
        return
      }

      const saved = await commitCountdownState('add', (current) =>
        addNewtabCountdownItem(current, {
          title: trimmedTitle,
          targetDate: validDate,
          repeatYearly: draftRepeatYearly
        })
      )
      if (!saved || !mountedRef.current) return
      setDraftTitle('')
      setDraftRepeatYearly(false)
      setComposerOpen(false)
    },
    [commitCountdownState, draftDate, draftRepeatYearly, draftTitle, showTransientNotice]
  )

  const handleTogglePin = useCallback(
    (itemId: string) => {
      void commitCountdownState('pin', (current) => togglePinNewtabCountdownItem(current, itemId))
    },
    [commitCountdownState]
  )

  const handleRemoveItem = useCallback(
    (itemId: string) => {
      void commitCountdownState('remove', (current) => removeNewtabCountdownItem(current, itemId))
    },
    [commitCountdownState]
  )

  const canSubmit =
    isInteractive &&
    !isAtItemLimit &&
    draftTitle.trim().length > 0 &&
    Boolean(normalizeCountdownDate(draftDate))

  return (
    <NewtabGlassSurface
      as="section"
      tone="surface"
      id="newtab-countdown-module"
      aria-label="倒计时与时间进度"
      onContextMenu={stopModuleContextMenu}
      className="newtab-widget-card relative flex h-full w-full min-w-0 flex-col gap-2 overflow-hidden rounded-ds-lg border p-3.5 text-ds-text-primary"
    >
      <header
        data-widget-drag-handle="true"
        className="flex h-7 shrink-0 min-w-0 items-center justify-between gap-2"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon
            name="Calendar"
            size={14}
            className="shrink-0 text-ds-text-secondary"
            aria-hidden="true"
          />
          <h2 className="m-0 truncate text-[13px] font-semibold leading-5 text-ds-text-primary">
            倒计时
          </h2>
          {sortedEntries.length > 0 ? (
            <span
              aria-label={`共 ${sortedEntries.length} 条倒计时`}
              className="shrink-0 text-xs tabular-nums leading-4 text-ds-text-muted"
            >
              {sortedEntries.length}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            unstyled
            disabled={!isInteractive}
            aria-pressed={countdownState.showProgressBars}
            onClick={handleToggleProgressBars}
            title={countdownState.showProgressBars ? '隐藏时间进度条' : '显示时间进度条'}
            className={cx(
              'inline-flex h-6 shrink-0 cursor-pointer items-center rounded-full border px-2 text-xs font-medium leading-none transition-[background-color,border-color,color] duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40',
              countdownState.showProgressBars
                ? 'border-ds-accent-line bg-ds-accent-soft text-ds-accent-text hover:bg-ds-active'
                : 'border-ds-border bg-ds-surface-1 text-ds-text-secondary hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary'
            )}
          >
            进度
          </Button>

          <Popover
            open={composerOpen}
            onOpenChange={handleComposerOpenChange}
            align="end"
            side={zone === 'footer' ? 'top' : 'bottom'}
            sideOffset={8}
            collisionPadding={12}
            keepMounted={false}
            showArrow={false}
            popupClassName="w-[min(320px,calc(100vw-2rem))] max-w-none gap-2 p-2.5"
            trigger={
              <NewtabWidgetHeaderButton
                active={composerOpen}
                disabled={!isInteractive}
                aria-label="添加倒计时"
                title={isAtItemLimit ? `最多保存 ${MAX_NEWTAB_COUNTDOWN_ITEMS} 条倒计时` : '添加倒计时'}
              >
                <Icon name="Plus" size={14} aria-hidden="true" />
              </NewtabWidgetHeaderButton>
            }
          >
            <form
              id="newtab-countdown-composer"
              aria-busy={saving || undefined}
              onSubmit={handleAddCountdown}
              onKeyDown={handleComposerKeyDown}
              className="flex flex-col gap-2"
            >
              <Input
                ref={titleInputRef}
                id="newtab-countdown-title"
                size="sm"
                disabled={!canEdit}
                readOnly={saving}
                value={draftTitle}
                maxLength={MAX_COUNTDOWN_TITLE_LENGTH}
                onChange={(event) => setDraftTitle(event.target.value)}
                placeholder="日程名称（如：产品发布、纪念日）"
                aria-label="倒计时名称"
                className="h-7 min-w-0 rounded-ds-sm border-ds-border bg-ds-surface-1 px-2 text-xs text-ds-text-primary placeholder:text-ds-text-muted focus:border-ds-accent-line focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--ds-accent)]"
              />

              <div className="flex min-w-0 items-center gap-1.5">
                <Input
                  id="newtab-countdown-date"
                  type="date"
                  size="sm"
                  min="1900-01-01"
                  max="9999-12-31"
                  disabled={!canEdit}
                  readOnly={saving}
                  value={draftDate}
                  onChange={(event) => setDraftDate(event.target.value)}
                  aria-label="目标日期"
                  className="h-7 min-w-0 flex-1 rounded-ds-sm border-ds-border bg-ds-surface-1 px-2 text-xs tabular-nums text-ds-text-primary focus:border-ds-accent-line focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--ds-accent)] [color-scheme:dark]"
                />

                <Button
                  type="button"
                  unstyled
                  disabled={!isInteractive}
                  aria-pressed={draftRepeatYearly}
                  onClick={() => setDraftRepeatYearly((previous) => !previous)}
                  className={cx(
                    'inline-flex h-7 shrink-0 cursor-pointer items-center rounded-full border px-2 text-xs font-medium leading-none transition-colors duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40',
                    draftRepeatYearly
                      ? 'border-ds-accent-line bg-ds-accent-soft text-ds-accent-text hover:bg-ds-active'
                      : 'border-ds-border bg-transparent text-ds-text-secondary hover:bg-ds-hover hover:text-ds-text-primary'
                  )}
                >
                  每年重复
                </Button>
              </div>

              <div className="flex min-w-0 items-center gap-2">
                <StatusMessage
                  id="newtab-countdown-save-status"
                  lines={2}
                  tone={saveError ? 'error' : 'neutral'}
                  className="min-w-0 flex-1 text-xs leading-4"
                >
                  {saveError}
                </StatusMessage>
                <Button
                  id="newtab-countdown-submit"
                  type="submit"
                  unstyled
                  disabled={!canSubmit}
                  aria-describedby={saveError ? 'newtab-countdown-save-status' : undefined}
                  className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-ds-sm border border-ds-accent-line bg-ds-accent-soft px-2.5 text-xs font-medium leading-none text-ds-accent-text transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40"
                >
                  <StableLabel text={saving ? '保存中…' : saveError ? '重试保存' : '添加'} reserve={['保存中…', '重试保存']} />
                </Button>
              </div>
            </form>
          </Popover>
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <div
          aria-label="时间进度"
          aria-hidden={!countdownState.showProgressBars || undefined}
          className={cx(
            'flex shrink-0 flex-col gap-1 rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 px-2.5 py-2 transition-[opacity,transform] duration-ds-fast ease-ds-standard motion-reduce:transition-none',
            !countdownState.showProgressBars && 'pointer-events-none invisible opacity-0'
          )}
        >
          {progressRows.map((row) => (
            <div key={row.key} title={row.title} className="flex min-w-0 items-center gap-2">
              <span className="w-7 shrink-0 text-xs font-medium leading-4 text-ds-text-secondary">
                {row.label}
              </span>

              <div
                role="progressbar"
                aria-label={row.ariaLabel}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={row.percent}
                className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-ds-surface-2"
              >
                <div
                  className="h-full w-full origin-left rounded-full bg-ds-accent transition-transform duration-ds-standard ease-ds-standard"
                  style={{ transform: `scaleX(${Math.max(0, Math.min(100, row.percent)) / 100})` }}
                />
              </div>

              <span className="w-9 shrink-0 text-right text-xs font-medium tabular-nums leading-4 text-ds-text-primary">
                {`${row.percent}%`}
              </span>

              <span className="w-14 shrink-0 text-right text-xs tabular-nums leading-4 text-ds-text-muted">
                {row.remainingText}
              </span>
            </div>
          ))}
        </div>

        <div
          key={countdownState.showProgressBars ? 'list-with-progress' : 'list-expanded'}
          className={cx(
            'min-h-0 overflow-y-auto pr-0.5',
            countdownState.showProgressBars ? 'mt-2 flex-1' : 'absolute inset-0'
          )}
        >
          {!hydrated && !loadError ? (
            <div className="flex h-full min-h-[56px] items-center justify-center px-3 py-3 text-center text-xs text-ds-text-muted">
              正在读取倒计时…
            </div>
          ) : loadError ? (
            <div className="flex h-full min-h-[56px] items-center justify-center px-3 py-3 text-center text-xs text-ds-danger-text">
              倒计时数据暂时无法读取，已暂停写入以保护本地记录。
            </div>
          ) : sortedEntries.length === 0 ? (
            <div className="flex h-full min-h-[56px] items-center justify-center px-3 py-3 text-center text-xs text-ds-text-secondary">
              添加重要日程、截止日或纪念日
            </div>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {sortedEntries.map((entry) => (
              <li
                key={entry.item.id}
                title={entry.detailText}
                className="group flex min-w-0 items-center gap-2 rounded-ds-sm px-2 py-1.5 transition-colors duration-ds-fast hover:bg-ds-hover"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-medium leading-4 text-ds-text-primary">
                    {entry.item.title}
                  </div>
                  <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-xs tabular-nums leading-4 text-ds-text-muted">
                      {entry.effectiveDate}
                    </span>
                    {entry.item.repeatYearly ? (
                      <span className="inline-flex h-5 shrink-0 items-center rounded-full border border-ds-border-subtle bg-ds-surface-2 px-1.5 text-xs leading-none text-ds-text-secondary">
                        年循环
                      </span>
                    ) : null}
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <span
                    className={cx(
                      'inline-flex h-5 shrink-0 items-center rounded-full border px-2 text-xs font-semibold tabular-nums leading-none',
                      getCountdownPillClass(entry)
                    )}
                  >
                    {entry.badgeText}
                  </span>

                  <Button
                    type="button"
                    unstyled
                    disabled={!isInteractive}
                    aria-pressed={entry.item.pinned}
                    aria-label={
                      entry.item.pinned
                        ? `取消置顶：${entry.item.title}`
                        : `置顶倒计时：${entry.item.title}`
                    }
                    title={entry.item.pinned ? '取消置顶' : '置顶'}
                    onClick={() => handleTogglePin(entry.item.id)}
                    className={cx(
                      ROW_ICON_ACTION_CLASS,
                      entry.item.pinned &&
                        'text-ds-accent-text opacity-100 hover:text-ds-accent-text'
                    )}
                  >
                    <Icon name="Pin" size={12} aria-hidden="true" />
                  </Button>

                  <Button
                    type="button"
                    unstyled
                    disabled={!isInteractive}
                    aria-label={`删除倒计时：${entry.item.title}`}
                    title="删除"
                    onClick={() => handleRemoveItem(entry.item.id)}
                    className={ROW_ICON_ACTION_CLASS}
                  >
                    <Icon name="X" size={12} aria-hidden="true" />
                  </Button>
                </div>
              </li>
            ))}
            </ul>
          )}
        </div>
      </div>

      <NewtabWidgetToastOverlay
        message={
          loadError
            ? '读取失败：' + loadError
            : (!composerOpen && saveError) || statusNotice || (!hydrated ? '正在同步本地数据…' : null)
        }
        tone={loadError || (!composerOpen && saveError) ? 'error' : 'info'}
        actionLabel={loadError ? '重试' : undefined}
        onAction={loadError ? () => void reloadCountdown() : undefined}
        onDismiss={!loadError && !composerOpen && saveError ? () => setSaveError('') : undefined}
      />
    </NewtabGlassSurface>
  )
}
