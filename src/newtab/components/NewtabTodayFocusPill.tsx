import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import {
  BOOKMARK_REMINDERS_STORAGE_KEY,
  completeBookmarkReminder,
  mutateBookmarkRemindersState,
  normalizeBookmarkRemindersState,
  type BookmarkReminderItem
} from '../../shared/bookmark-reminders'
import { getLocalStorage } from '../../shared/storage'
import { extractDomain } from '../../shared/text'
import { Popover } from '../../ui/base/Popover'
import { StableLabel } from '../../ui/base/StatusMessage'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { NumberPop } from '../../ui/motion/NumberPop'
import { prefersReducedMotion } from '../../shared/motion'
import {
  animateElementFlip,
  CONTINUITY_EASE_SETTLE,
  isKeyboardMotionInput,
  readBoxRect,
  type BoxRect
} from '../../ui/motion/continuity'
import { useNewtabPrivacyMode } from '../newtab-privacy-store'
import { useNewtabZenMode } from '../newtab-zen-store'
import {
  DEFAULT_NEWTAB_FOCUS_STATE,
  MAX_NEWTAB_TODO_ITEMS,
  NEWTAB_FOCUS_STORAGE_KEY,
  NEWTAB_TODO_FULL_MESSAGE,
  mutateNewtabFocusState,
  normalizeNewtabFocusState,
  submitNewtabTodo,
  toggleNewtabTodoItem,
  type NewtabFocusState
} from '../newtab-widgets-data'
import {
  deriveTodayFocusPillView,
  settleExpiredTodayFocusPomodoro,
  toggleTodayFocusPomodoroState
} from '../today-focus-pill'
import { NewtabGlassSurface } from './NewtabGlassSurface'
import { NewtabWidgetToastOverlay } from './NewtabWidgetToastOverlay'
import { openHttpLinkFromWidget, stopModuleContextMenu } from './widgets/types'

const RING_RADIUS = 5.5
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

const PILL_SHELL_CLASS =
  'inline-flex h-8 min-w-0 max-w-[min(360px,100%)] shrink items-center gap-1.5 rounded-full border border-[var(--newtab-glass-stroke)] px-2.5 text-xs font-medium leading-none text-ds-text-primary transition-colors duration-ds-fast ease-ds-standard'

const ACTION_ICON_BTN_CLASS =
  'inline-flex h-6 shrink-0 items-center justify-center gap-1 rounded-full px-1.5 text-[11px] font-medium leading-none text-ds-text-secondary outline-none transition-colors duration-ds-fast ease-ds-standard hover:bg-[color-mix(in_srgb,var(--ds-text-primary)_10%,transparent)] hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] cursor-pointer disabled:pointer-events-none disabled:opacity-45'

function MiniPomodoroRing({ progressRatio }: { progressRatio: number }) {
  const offset = RING_CIRCUMFERENCE * (1 - Math.max(0, Math.min(1, progressRatio)))
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 14 14"
      aria-hidden="true"
      className="shrink-0 -rotate-90"
    >
      <circle
        cx="7"
        cy="7"
        r={RING_RADIUS}
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.24"
        strokeWidth="1.6"
      />
      <circle
        cx="7"
        cy="7"
        r={RING_RADIUS}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeDasharray={RING_CIRCUMFERENCE}
        strokeDashoffset={offset}
      />
    </svg>
  )
}

export function NewtabTodayFocusPill({ enabled }: { enabled: boolean }) {
  const zenMode = useNewtabZenMode()
  const privacyMode = useNewtabPrivacyMode()
  const [focusState, setFocusState] = useState<NewtabFocusState>(DEFAULT_NEWTAB_FOCUS_STATE)
  const [reminders, setReminders] = useState<BookmarkReminderItem[]>([])
  const [hydrated, setHydrated] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')
  const [draftError, setDraftError] = useState('')
  const todoDraftRef = useRef({ revision: 0, pending: false, dismissed: false })
  const [mutating, setMutating] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [remindersOpen, setRemindersOpen] = useState(false)

  const mountedRef = useRef(true)
  const composingRef = useRef(false)
  const slotRef = useRef<HTMLDivElement | null>(null)
  const lastPillModeRef = useRef<string | null>(null)
  const lastPillRectRef = useRef<BoxRect | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const loadRequestIdRef = useRef(0)

  const loadState = useCallback(async () => {
    const reqId = loadRequestIdRef.current + 1
    loadRequestIdRef.current = reqId
    try {
      const stored = await getLocalStorage<Record<string, unknown>>([
        NEWTAB_FOCUS_STORAGE_KEY,
        BOOKMARK_REMINDERS_STORAGE_KEY
      ])
      if (!mountedRef.current || loadRequestIdRef.current !== reqId) return
      const normalizedFocus = normalizeNewtabFocusState(stored[NEWTAB_FOCUS_STORAGE_KEY])
      const normalizedReminders = normalizeBookmarkRemindersState(stored[BOOKMARK_REMINDERS_STORAGE_KEY])
      setFocusState(normalizedFocus)
      if (normalizedFocus.items.length < MAX_NEWTAB_TODO_ITEMS) {
        setDraftError(message => message === NEWTAB_TODO_FULL_MESSAGE ? '' : message)
      }
      setReminders(normalizedReminders.items)
      setErrorMessage('')
      setHydrated(true)
      setNowMs(Date.now())
    } catch (error) {
      if (!mountedRef.current || loadRequestIdRef.current !== reqId) return
      console.warn('读取今日焦点或提醒状态失败。', error)
      setErrorMessage(error instanceof Error && error.message.trim() ? error.message.trim() : '读取失败')
      setHydrated(true)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    if (!enabled) return
    void loadState()

    const storageOnChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' || !mountedRef.current) return
      if (NEWTAB_FOCUS_STORAGE_KEY in changes) {
        const next = normalizeNewtabFocusState(changes[NEWTAB_FOCUS_STORAGE_KEY]?.newValue)
        setFocusState(next)
        if (next.items.length < MAX_NEWTAB_TODO_ITEMS) {
          setDraftError(message => message === NEWTAB_TODO_FULL_MESSAGE ? '' : message)
        }
        setNowMs(Date.now())
        setErrorMessage('')
      }
      if (BOOKMARK_REMINDERS_STORAGE_KEY in changes) {
        setReminders(normalizeBookmarkRemindersState(changes[BOOKMARK_REMINDERS_STORAGE_KEY]?.newValue).items)
        setNowMs(Date.now())
      }
    }
    storageOnChanged?.addListener(handleStorageChanged)
    return () => {
      loadRequestIdRef.current += 1
      storageOnChanged?.removeListener(handleStorageChanged)
    }
  }, [enabled, loadState])

  useEffect(() => {
    if (adding) {
      const frame = window.requestAnimationFrame(() => {
        inputRef.current?.focus({ preventScroll: true })
      })
      return () => window.cancelAnimationFrame(frame)
    }
    return undefined
  }, [adding])

  useEffect(() => {
    if (zenMode || privacyMode) {
      if (!draft) setAdding(false)
      setRemindersOpen(false)
    }
  }, [draft, privacyMode, zenMode])

  const view = useMemo(
    () => deriveTodayFocusPillView(focusState, reminders, nowMs),
    [focusState, nowMs, reminders]
  )

  useEffect(() => {
    if (!enabled || zenMode || privacyMode || !focusState.timer?.running) {
      return undefined
    }
    let timerId: ReturnType<typeof setInterval> | null = null
    const stop = () => {
      if (timerId !== null) {
        clearInterval(timerId)
        timerId = null
      }
    }
    const tick = () => {
      const currentNow = Date.now()
      setNowMs(currentNow)
      if (focusState.timer?.running && focusState.timer.endsAt && focusState.timer.endsAt <= currentNow) {
        stop()
        void mutateNewtabFocusState(
          (current) => settleExpiredTodayFocusPomodoro(current, currentNow),
          focusState
        )
          .then((next) => {
            if (mountedRef.current) {
              setFocusState(next)
              setNowMs(Date.now())
            }
          })
          .catch((error) => {
            console.warn('结算已到期番茄钟失败。', error)
          })
      }
    }
    const start = () => {
      stop()
      if (document.visibilityState === 'hidden') return
      tick()
      timerId = setInterval(tick, 1000)
    }
    start()
    document.addEventListener('visibilitychange', start)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', start)
    }
  }, [enabled, focusState, privacyMode, zenMode])

  const commitFocusMutation = useCallback(
    async (mutator: (current: NewtabFocusState) => NewtabFocusState) => {
      if (mutating) return
      setMutating(true)
      setErrorMessage('')
      try {
        const next = await mutateNewtabFocusState(mutator, focusState)
        if (!mountedRef.current) return
        setFocusState(next)
        setNowMs(Date.now())
      } catch (error) {
        console.warn('保存今日焦点失败。', error)
        if (mountedRef.current) {
          setErrorMessage(error instanceof Error && error.message.trim() ? error.message.trim() : '保存失败')
        }
      } finally {
        if (mountedRef.current) {
          setMutating(false)
        }
      }
    },
    [focusState, mutating]
  )

  const handleSubmitDraft = async () => {
    const submission = todoDraftRef.current
    if (submission.pending || mutating || !draft.trim()) return
    setDraftError('')
    const revision = submission.revision
    submission.dismissed = false
    submission.pending = true
    setMutating(true)
    try {
      const result = await submitNewtabTodo(draft)
      if (!mountedRef.current || submission.dismissed) return
      if (result === 'full') setDraftError(NEWTAB_TODO_FULL_MESSAGE)
      else if (submission.revision === revision) {
        setDraft('')
        setAdding(false)
      }
    } catch (error) {
      console.warn('保存今日焦点待办失败。', error)
      if (mountedRef.current && !submission.dismissed) setDraftError('保存待办失败，请重试')
    } finally {
      submission.pending = false
      if (mountedRef.current) setMutating(false)
    }
  }

  const dismissDraft = () => {
    todoDraftRef.current.dismissed = true
    setAdding(false)
    setDraftError('')
  }

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      event.nativeEvent.stopPropagation()
      dismissDraft()
      setDraft('')
      window.requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }))
      return
    }
    if (event.key === 'Enter' && !composingRef.current && !event.nativeEvent.isComposing) {
      event.preventDefault()
      event.stopPropagation()
      void handleSubmitDraft()
    }
  }

  const handleCompleteReminder = useCallback(async (reminderId: string) => {
    try {
      const mutated = await mutateBookmarkRemindersState((current) => {
        const next = completeBookmarkReminder(current, reminderId)
        return { nextState: next, result: next }
      })
      if (mountedRef.current) {
        setReminders(mutated.state.items)
        setNowMs(Date.now())
      }
    } catch (error) {
      console.warn('完成到期书签提醒失败。', error)
      if (mountedRef.current) {
        setErrorMessage('更新提醒失败')
      }
    }
  }, [])

  const pillModeKey = !enabled || zenMode || privacyMode || !hydrated
    ? 'hidden'
    : errorMessage
      ? 'error'
      : adding
        ? 'input'
        : view.mode

  useLayoutEffect(() => {
    const slot = slotRef.current
    const pill = slot?.querySelector<HTMLElement>('#newtab-today-focus-pill') ?? null
    const previousMode = lastPillModeRef.current
    const previousRect = lastPillRectRef.current
    lastPillModeRef.current = pillModeKey

    if (!pill || pillModeKey === 'hidden') {
      lastPillRectRef.current = null
      return
    }

    const nextRect = readBoxRect(pill)
    if (previousMode && previousMode !== 'hidden' && previousMode !== pillModeKey && previousRect) {
      const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 640
      animateElementFlip(pill, previousRect, {
        duration: isNarrow ? 360 : 240,
        keyboardDuration: 140,
        scaleMode: 'x'
      })
      if (!prefersReducedMotion() && !isKeyboardMotionInput()) {
        for (const child of Array.from(pill.children)) {
          if (child instanceof HTMLElement && typeof child.animate === 'function') {
            child.animate(
              [{ opacity: 0 }, { opacity: 1 }],
              {
                duration: 150,
                delay: 75,
                easing: CONTINUITY_EASE_SETTLE,
                fill: 'backwards'
              }
            )
          }
        }
      }
    }
    if (nextRect) {
      lastPillRectRef.current = nextRect
    }
  }, [pillModeKey, view.primaryTodo?.id])

  if (!enabled) {
    return null
  }

  // Keep fixed 32px full-width slot so hydration and Zen/Privacy toggles never shift horizontally or vertically.
  if (zenMode || privacyMode || !hydrated) {
    return <div id="newtab-today-focus-slot" className="mt-2 h-8 w-full max-w-full min-w-0" aria-hidden="true" />
  }

  return (
    <div
      ref={slotRef}
      id="newtab-today-focus-slot"
      onContextMenu={stopModuleContextMenu}
      className="relative mt-2 flex h-8 w-full max-w-full min-w-0 items-center justify-center gap-1.5"
    >
      {errorMessage ? (
        <NewtabGlassSurface
          as="button"
          tone="chip"
          type="button"
          role="alert"
          title={errorMessage}
          onClick={() => void loadState()}
          className={cx(PILL_SHELL_CLASS, 'cursor-pointer border-ds-danger text-ds-danger-text')}
        >
          <span>焦点同步失败 · 重试</span>
        </NewtabGlassSurface>
      ) : adding ? (
        <NewtabGlassSurface
          as="div"
          tone="chip"
          id="newtab-today-focus-pill"
          data-focus-mode="input"
          className={cx(PILL_SHELL_CLASS, 'w-[300px] px-2.5')}
        >
          <input
            ref={inputRef}
            id="newtab-today-focus-input"
            type="text"
            maxLength={140}
            value={draft}
            placeholder="输入今日首要任务，回车保存"
            aria-label="今日首要焦点任务"
            onChange={(event) => {
              todoDraftRef.current.revision += 1
              setDraft(event.target.value)
              setDraftError('')
            }}
            onCompositionStart={() => {
              composingRef.current = true
              todoDraftRef.current.revision += 1
            }}
            onCompositionEnd={() => { composingRef.current = false }}
            onKeyDown={handleInputKeyDown}
            onBlur={() => {
              if (!draft.trim()) dismissDraft()
            }}
            className="min-w-0 flex-1 select-text bg-transparent text-xs font-medium text-ds-text-primary outline-none placeholder:text-ds-text-muted"
          />
          <button
            type="button"
            disabled={mutating || !draft.trim()}
            aria-label="确认添加今日焦点"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void handleSubmitDraft()}
            className={ACTION_ICON_BTN_CLASS}
          >
            <Icon name="Check" size={12} aria-hidden="true" />
          </button>
        </NewtabGlassSurface>
      ) : view.mode === 'empty' ? (
        <NewtabGlassSurface
          ref={triggerRef}
          as="button"
          tone="chip"
          type="button"
          id="newtab-today-focus-pill"
          data-focus-mode="empty"
          onClick={() => setAdding(true)}
          className={cx(
            PILL_SHELL_CLASS,
            'cursor-pointer px-3 text-ds-text-secondary hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]'
          )}
        >
          <Icon name="Plus" size={12} aria-hidden="true" className="shrink-0" />
          <span>今日焦点</span>
        </NewtabGlassSurface>
      ) : view.mode === 'active' && view.primaryTodo ? (
        <NewtabGlassSurface
          as="div"
          tone="chip"
          id="newtab-today-focus-pill"
          data-focus-mode="active"
          className={cx(PILL_SHELL_CLASS, 'pl-2 pr-1.5')}
        >
          <button
            type="button"
            disabled={mutating}
            data-today-focus-action="toggle-done"
            aria-label={`完成今日焦点：${view.primaryTodo.text}`}
            title="标记完成"
            onClick={() => void commitFocusMutation((current) => toggleNewtabTodoItem(current, view.primaryTodo!.id))}
            className="inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full border border-ds-text-secondary/60 text-transparent outline-none transition-colors duration-ds-fast ease-ds-standard hover:border-ds-text-primary hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
          >
            <Icon name="Check" size={10} aria-hidden="true" />
          </button>
          <span
            data-today-focus-title="true"
            title={view.primaryTodo.text}
            className="min-w-0 shrink max-w-[min(170px,42vw)] truncate text-xs font-medium text-ds-text-primary"
          >
            {view.primaryTodo.text}
          </span>
          <span aria-hidden="true" className="h-3 w-px shrink-0 bg-ds-border" />
          <button
            type="button"
            disabled={mutating}
            data-today-focus-action="toggle-timer"
            aria-pressed={view.timerRunning}
            aria-label={view.timerRunning ? '暂停专注计时' : '开始专注计时'}
            title={view.timerRunning ? '暂停番茄钟' : '启动番茄钟'}
            onClick={() => void commitFocusMutation((current) => toggleTodayFocusPomodoroState(current, Date.now()))}
            className={cx(
              ACTION_ICON_BTN_CLASS,
              'min-w-[80px] justify-center',
              view.timerRunning && 'text-ds-text-primary'
            )}
          >
            <span className="inline-flex h-3 w-3 shrink-0 items-center justify-center" aria-hidden="true">
              {view.isIdleFullFocus ? (
                <Icon key="idle-play" name="Play" size={11} aria-hidden="true" />
              ) : (
                <MiniPomodoroRing key="active-ring" progressRatio={view.progressRatio} />
              )}
            </span>
            <span data-today-focus-timer="true" className="tabular-nums">
              <StableLabel
                text={view.timerLabel}
                reserve={['25:00', '25m']}
              />
            </span>
            <span className="inline-flex h-2.5 w-2.5 shrink-0 items-center justify-center" aria-hidden="true">
              {!view.isIdleFullFocus ? (
                <Icon name={view.timerRunning ? 'Pause' : 'Play'} size={10} aria-hidden="true" />
              ) : null}
            </span>
          </button>
        </NewtabGlassSurface>
      ) : view.primaryTodo ? (
        <NewtabGlassSurface
          as="div"
          tone="chip"
          id="newtab-today-focus-pill"
          data-focus-mode="completed"
          className={cx(PILL_SHELL_CLASS, 'pl-2.5 pr-1.5')}
        >
          <Icon name="CheckCircle2" size={13} aria-hidden="true" className="shrink-0 text-ds-success-text" />
          <span
            data-today-focus-title="true"
            title={view.primaryTodo.text}
            className="min-w-0 shrink max-w-[min(180px,45vw)] truncate text-xs text-ds-text-secondary line-through"
          >
            {view.primaryTodo.text}
          </span>
          <button
            ref={triggerRef}
            type="button"
            data-today-focus-action="quick-add"
            aria-label="添加新的今日焦点"
            title="添加新焦点"
            onClick={() => setAdding(true)}
            className={cx(ACTION_ICON_BTN_CLASS, 'w-6 px-0')}
          >
            <Icon name="Plus" size={12} aria-hidden="true" />
          </button>
        </NewtabGlassSurface>
      ) : null}

      {adding && draftError ? (
        <NewtabWidgetToastOverlay
          message={draftError}
          tone="error"
          onDismiss={() => setDraftError('')}
          className="inset-x-0! bottom-full! mb-1 [&_[role=alert]>span]:whitespace-normal"
        />
      ) : null}

      {view.dueReminderCount > 0 ? (
        <Popover
          id="newtab-today-focus-reminders-popover"
          open={remindersOpen}
          onOpenChange={setRemindersOpen}
          align="center"
          side="bottom"
          sideOffset={8}
          keepMounted
          showArrow={false}
          popupClassName="w-[min(300px,calc(100vw-32px))] max-w-none gap-1.5 p-2.5 text-left"
          trigger={
            <NewtabGlassSurface
              as="button"
              tone="chip"
              type="button"
              id="newtab-today-focus-reminders-badge"
              aria-label={`${view.dueReminderCount} 条到期书签提醒`}
              title={`查看 ${view.dueReminderCount} 条到期书签提醒`}
              className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-[var(--newtab-glass-stroke)] px-2.5 text-xs font-semibold leading-none text-ds-warning-text outline-none transition-colors duration-ds-fast ease-ds-standard hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
            >
              <Icon name="Bell" size={12} aria-hidden="true" className="shrink-0" />
              <NumberPop text={view.dueReminderCount} />
            </NewtabGlassSurface>
          }
        >
          <div className="flex flex-col gap-1">
            {view.dueReminders.slice(0, 5).map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 rounded-ds-sm px-1.5 py-1 hover:bg-ds-hover"
              >
                <a
                  href={item.url}
                  onClick={(event) => {
                    openHttpLinkFromWidget(event, item.url, { openInNewTab: true })
                    setRemindersOpen(false)
                  }}
                  className="min-w-0 flex-1 truncate text-xs font-medium text-ds-text-primary no-underline"
                  title={item.title || item.url}
                >
                  {item.title || extractDomain(item.url) || item.url}
                </a>
                <button
                  type="button"
                  aria-label={`完成提醒：${item.title || item.url}`}
                  title="标记已完成"
                  onClick={() => void handleCompleteReminder(item.id)}
                  className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-secondary hover:bg-ds-active hover:text-ds-success-text"
                >
                  <Icon name="Check" size={12} aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        </Popover>
      ) : null}
    </div>
  )
}
