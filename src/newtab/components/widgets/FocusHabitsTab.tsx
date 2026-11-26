import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import { Button } from '../../../ui/base/Button'
import { Input } from '../../../ui/base/Input'
import { Popover } from '../../../ui/base/Popover'
import { cx } from '../../../ui/base/utils'
import { useNewtabWidgetZone } from '../../newtab-widget-layout'
import { Icon } from '../../../ui/icons/Icon'
import {
  DEFAULT_NEWTAB_HABITS_STATE,
  MAX_HABIT_TITLE_LENGTH,
  MAX_NEWTAB_HABITS,
  NEWTAB_HABITS_STORAGE_KEY,
  addNewtabHabitItem,
  computeHabitStreakSummary,
  computeTodayHabitsProgress,
  formatHabitLocalDate,
  loadNewtabHabitsDetailed,
  normalizeNewtabHabitsState,
  removeNewtabHabitItem,
  saveNewtabHabitsState,
  toggleNewtabHabitDate,
  type NewtabHabitItem,
  type NewtabHabitsState
} from '../../newtab-habits'
import { usePageVisibleInterval } from '../../usePageVisibleInterval'
import { NewtabWidgetHeaderButton } from '../NewtabWidgetHeaderButton'

const MINUTE_MS = 60 * 1000
const STATUS_NOTICE_MS = 3500
const UNDO_NOTICE_MS = 8000

const ROW_DELETE_BUTTON_CLASS =
  'inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-muted opacity-60 transition-[background-color,color,opacity] duration-ds-fast hover:bg-ds-hover hover:text-ds-danger-text hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-30 group-hover:opacity-100 group-focus-within:opacity-100'

interface DeletedHabitUndoSnapshot {
  item: NewtabHabitItem
  index: number
}

function serializeHabitsState(state: NewtabHabitsState): string {
  return JSON.stringify(state)
}

export function useFocusHabitsState() {
  const [habitsState, setHabitsState] = useState<NewtabHabitsState>(DEFAULT_NEWTAB_HABITS_STATE)
  const [hydrated, setHydrated] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [todayDate, setTodayDate] = useState<Date>(() => new Date())
  const [composerOpen, setComposerOpen] = useState(false)
  const [draftTitle, setDraftTitle] = useState('')
  const [statusNotice, setStatusNotice] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [deletedUndo, setDeletedUndo] = useState<DeletedHabitUndoSnapshot | null>(null)

  const habitsStateRef = useRef<NewtabHabitsState>(DEFAULT_NEWTAB_HABITS_STATE)
  const hydratedRef = useRef(false)
  const loadErrorRef = useRef('')
  const mountedRef = useRef(true)
  const loadRequestIdRef = useRef(0)
  const saveRequestIdRef = useRef(0)
  const pendingWritesRef = useRef(0)
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve())
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const titleInputRef = useRef<HTMLInputElement | null>(null)
  const addToggleRef = useRef<HTMLButtonElement | null>(null)

  const clearDeletedUndo = useCallback(() => {
    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current)
      undoTimerRef.current = null
    }
    setDeletedUndo(null)
  }, [])

  const clearStatusNotice = useCallback(() => {
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = null
    }
    setStatusNotice('')
  }, [])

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

  const persistHabits = useCallback((nextState: NewtabHabitsState) => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
      return
    }
    loadRequestIdRef.current += 1
    const requestId = saveRequestIdRef.current + 1
    saveRequestIdRef.current = requestId
    pendingWritesRef.current += 1
    habitsStateRef.current = nextState
    setHabitsState(nextState)
    setSaveError('')

    const queuedWrite = writeQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        await saveNewtabHabitsState(nextState)
      })
    writeQueueRef.current = queuedWrite

    void queuedWrite
      .then(() => {
        pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1)
        if (mountedRef.current && saveRequestIdRef.current === requestId) {
          setSaveError('')
        }
      })
      .catch((error) => {
        pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1)
        if (mountedRef.current && saveRequestIdRef.current === requestId) {
          const message =
            error instanceof Error && error.message.trim()
              ? error.message.trim()
              : '保存打卡记录失败，请重试'
          setSaveError(message)
        }
      })
  }, [])

  const retrySaveHabits = useCallback(() => {
    persistHabits(habitsStateRef.current)
  }, [persistHabits])

  const reloadHabits = useCallback(async () => {
    const requestId = loadRequestIdRef.current + 1
    loadRequestIdRef.current = requestId
    loadErrorRef.current = ''
    setLoadError('')

    const result = await loadNewtabHabitsDetailed()
    if (!mountedRef.current || loadRequestIdRef.current !== requestId) {
      return
    }

    if (result.ok) {
      hydratedRef.current = true
      loadErrorRef.current = ''
      habitsStateRef.current = result.state
      setHydrated(true)
      setLoadError('')
      setSaveError('')
      setHabitsState(result.state)
      return
    }

    const message = result.error || '读取习惯打卡数据失败'
    hydratedRef.current = false
    loadErrorRef.current = message
    setHydrated(false)
    setLoadError(message)
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void reloadHabits()

    const storageOnChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    if (!storageOnChanged) {
      return () => {
        mountedRef.current = false
        if (noticeTimerRef.current) {
          clearTimeout(noticeTimerRef.current)
          noticeTimerRef.current = null
        }
        if (undoTimerRef.current) {
          clearTimeout(undoTimerRef.current)
          undoTimerRef.current = null
        }
      }
    }

    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' || !(NEWTAB_HABITS_STORAGE_KEY in changes) || !mountedRef.current) {
        return
      }
      if (pendingWritesRef.current > 0) {
        return
      }
      const normalized = normalizeNewtabHabitsState(changes[NEWTAB_HABITS_STORAGE_KEY]?.newValue)
      if (
        hydratedRef.current &&
        !loadErrorRef.current &&
        serializeHabitsState(normalized) === serializeHabitsState(habitsStateRef.current)
      ) {
        return
      }
      loadRequestIdRef.current += 1
      hydratedRef.current = true
      loadErrorRef.current = ''
      habitsStateRef.current = normalized
      setHydrated(true)
      setLoadError('')
      setSaveError('')
      setConfirmDeleteId(null)
      setHabitsState(normalized)
    }

    storageOnChanged.addListener(handleStorageChanged)
    return () => {
      mountedRef.current = false
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current)
        noticeTimerRef.current = null
      }
      if (undoTimerRef.current) {
        clearTimeout(undoTimerRef.current)
        undoTimerRef.current = null
      }
      storageOnChanged.removeListener(handleStorageChanged)
    }
  }, [reloadHabits])

  const syncTodayDate = useCallback((referenceDate: Date = new Date()) => {
    const nextKey = formatHabitLocalDate(referenceDate)
    setTodayDate((previous) =>
      formatHabitLocalDate(previous) === nextKey ? previous : referenceDate
    )
    return nextKey
  }, [])

  const refreshDateIfRolledOver = useCallback(() => {
    syncTodayDate(new Date())
  }, [syncTodayDate])

  usePageVisibleInterval(refreshDateIfRolledOver, MINUTE_MS, {
    enabled: true,
    runOnVisible: true
  })

  useEffect(() => {
    window.addEventListener('focus', refreshDateIfRolledOver)
    return () => {
      window.removeEventListener('focus', refreshDateIfRolledOver)
    }
  }, [refreshDateIfRolledOver])

  useEffect(() => {
    if (!composerOpen) {
      return
    }
    const frameId = window.requestAnimationFrame(() => {
      titleInputRef.current?.focus()
    })
    return () => {
      window.cancelAnimationFrame(frameId)
    }
  }, [composerOpen])

  const todayProgress = useMemo(
    () => computeTodayHabitsProgress(habitsState.items, todayDate),
    [habitsState.items, todayDate]
  )
  const habitRows = useMemo(
    () =>
      habitsState.items.map((item) => ({
        item,
        summary: computeHabitStreakSummary(item, todayDate)
      })),
    [habitsState.items, todayDate]
  )
  const canMutate = hydrated && !loadError
  const isAtCapacity = habitsState.items.length >= MAX_NEWTAB_HABITS

  const handleAddHabit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
        return
      }
      const now = new Date()
      syncTodayDate(now)
      const result = addNewtabHabitItem(habitsStateRef.current, draftTitle, now)
      if (!result.changed) {
        if (result.error) {
          showTransientNotice(result.error)
        }
        return
      }
      setConfirmDeleteId(null)
      clearDeletedUndo()
      persistHabits(result.state)
      setDraftTitle('')
      setComposerOpen(false)
      showTransientNotice('已添加每日习惯')
      addToggleRef.current?.focus()
    },
    [clearDeletedUndo, draftTitle, persistHabits, showTransientNotice, syncTodayDate]
  )

  const closeComposer = useCallback((restoreFocus = false) => {
    setComposerOpen(false)
    setDraftTitle('')
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        addToggleRef.current?.focus()
      })
    }
  }, [])

  const handleComposerOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!canMutate) {
        return
      }
      if (nextOpen) {
        if (!isAtCapacity) {
          setComposerOpen(true)
        }
      } else {
        setComposerOpen(false)
        setDraftTitle('')
      }
    },
    [canMutate, isAtCapacity]
  )

  const handleComposerKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) {
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeComposer(true)
      }
    },
    [closeComposer]
  )

  const handleToggleCheckIn = useCallback(
    (habitId: string, habitTitle: string) => {
      if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
        return
      }
      setConfirmDeleteId(null)
      const activeTodayIso = syncTodayDate(new Date())
      const result = toggleNewtabHabitDate(habitsStateRef.current, habitId, activeTodayIso)
      if (!result.changed) {
        return
      }
      persistHabits(result.state)
      const updatedItem = result.state.items.find((entry) => entry.id === habitId)
      const checked = Boolean(updatedItem?.completedDates.includes(activeTodayIso))
      showTransientNotice(checked ? `已完成「${habitTitle}」` : `已取消今日「${habitTitle}」打卡`)
    },
    [persistHabits, showTransientNotice, syncTodayDate]
  )

  const handleRemoveHabit = useCallback(
    (habit: NewtabHabitItem) => {
      if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
        return
      }
      if (habit.completedDates.length > 0 && confirmDeleteId !== habit.id) {
        setConfirmDeleteId(habit.id)
        showTransientNotice(
          `再点一次确认删除「${habit.title}」及其 ${habit.completedDates.length} 天记录`
        )
        return
      }
      const existingIndex = habitsStateRef.current.items.findIndex((entry) => entry.id === habit.id)
      const removedItem =
        existingIndex >= 0 ? habitsStateRef.current.items[existingIndex] : habit
      const result = removeNewtabHabitItem(habitsStateRef.current, habit.id)
      if (!result.changed) {
        return
      }
      setConfirmDeleteId(null)
      persistHabits(result.state)
      if (undoTimerRef.current) {
        clearTimeout(undoTimerRef.current)
      }
      setDeletedUndo({
        item: {
          ...removedItem,
          completedDates: [...removedItem.completedDates]
        },
        index: Math.max(0, existingIndex)
      })
      undoTimerRef.current = setTimeout(() => {
        undoTimerRef.current = null
        if (mountedRef.current) {
          setDeletedUndo(null)
        }
      }, UNDO_NOTICE_MS)
    },
    [confirmDeleteId, persistHabits, showTransientNotice]
  )

  const handleUndoDelete = useCallback(() => {
    if (!deletedUndo || !hydratedRef.current || Boolean(loadErrorRef.current)) {
      return
    }
    const currentItems = habitsStateRef.current.items
    if (currentItems.length >= MAX_NEWTAB_HABITS) {
      clearDeletedUndo()
      showTransientNotice(`最多保留 ${MAX_NEWTAB_HABITS} 个习惯，无法撤销`)
      return
    }
    const loweredTitle = deletedUndo.item.title.toLocaleLowerCase()
    if (
      currentItems.some(
        (entry) =>
          entry.id === deletedUndo.item.id || entry.title.toLocaleLowerCase() === loweredTitle
      )
    ) {
      clearDeletedUndo()
      return
    }
    const nextItems = [...currentItems]
    const insertAt = Math.min(deletedUndo.index, nextItems.length)
    nextItems.splice(insertAt, 0, {
      ...deletedUndo.item,
      completedDates: [...deletedUndo.item.completedDates]
    })
    clearDeletedUndo()
    persistHabits({ items: nextItems })
    showTransientNotice(`已恢复「${deletedUndo.item.title}」`)
  }, [clearDeletedUndo, deletedUndo, persistHabits, showTransientNotice])

  return {
    totalCount: habitsState.items.length,
    hydrated,
    loadError,
    saveError,
    todayProgress,
    habitRows,
    canMutate,
    isAtCapacity,
    composerOpen,
    draftTitle,
    setDraftTitle,
    statusNotice,
    confirmDeleteId,
    setConfirmDeleteId,
    deletedUndo,
    titleInputRef,
    addToggleRef,
    reloadHabits,
    retrySaveHabits,
    clearDeletedUndo,
    clearStatusNotice,
    closeComposer,
    handleComposerOpenChange,
    handleAddHabit,
    handleComposerKeyDown,
    handleToggleCheckIn,
    handleRemoveHabit,
    handleUndoDelete
  }
}

export type FocusHabitsController = ReturnType<typeof useFocusHabitsState>

export function FocusHabitsAddPopover({
  habits
}: {
  habits: FocusHabitsController
}) {
  const widgetZone = useNewtabWidgetZone()
  const {
    totalCount,
    canMutate,
    isAtCapacity,
    composerOpen,
    draftTitle,
    setDraftTitle,
    titleInputRef,
    addToggleRef,
    closeComposer,
    handleComposerOpenChange,
    handleAddHabit,
    handleComposerKeyDown
  } = habits

  return (
    <Popover
      open={composerOpen && canMutate}
      onOpenChange={handleComposerOpenChange}
      align="end"
      side={widgetZone === 'footer' ? 'top' : 'bottom'}
      collisionPadding={12}
      sideOffset={8}
      keepMounted={false}
      showArrow={false}
      popupClassName="w-[min(284px,calc(100vw-2rem))] max-w-none gap-2.5 p-2.5"
      trigger={
        <NewtabWidgetHeaderButton
          ref={addToggleRef}
          id="newtab-habits-add-toggle"
          active={composerOpen}
          disabled={!canMutate || (isAtCapacity && !composerOpen)}
          aria-expanded={composerOpen}
          aria-label={composerOpen ? '收起添加习惯表单' : '添加每日习惯'}
          title={isAtCapacity ? `最多 ${MAX_NEWTAB_HABITS} 个习惯` : '添加习惯'}
        >
          <Icon name={composerOpen ? 'X' : 'Plus'} size={13} aria-hidden="true" />
        </NewtabWidgetHeaderButton>
      }
    >
      <form
        data-widget-no-drag="true"
        onSubmit={handleAddHabit}
        className="flex flex-col gap-2.5"
      >
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="newtab-habits-title-input"
            className="text-xs font-medium text-ds-text-secondary"
          >
            新建每日习惯
          </label>
          <span className="text-xs tabular-nums text-ds-text-muted">
            {`${totalCount}/${MAX_NEWTAB_HABITS}`}
          </span>
        </div>
        <Input
          ref={titleInputRef}
          id="newtab-habits-title-input"
          size="sm"
          value={draftTitle}
          maxLength={MAX_HABIT_TITLE_LENGTH}
          onChange={(event) => setDraftTitle(event.target.value)}
          onKeyDown={handleComposerKeyDown}
          placeholder="输入习惯，如 阅读 20 分钟"
          aria-label="新习惯名称"
          className="h-8 min-w-0 w-full rounded-ds-sm border-ds-border bg-ds-surface-1 text-xs text-ds-text-primary placeholder:text-ds-text-muted focus:border-ds-accent-line focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[var(--ds-accent)]"
          autoFocus
        />
        <div className="flex items-center justify-end gap-1.5">
          <Button
            type="button"
            unstyled
            onClick={() => closeComposer(true)}
            className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-ds-sm border border-ds-border bg-ds-surface-1 px-2.5 text-xs font-medium leading-none text-ds-text-secondary transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
          >
            取消
          </Button>
          <Button
            type="submit"
            unstyled
            id="newtab-habits-submit"
            disabled={!draftTitle.trim()}
            className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-ds-sm border border-ds-accent-line bg-ds-accent-soft px-3 text-xs font-medium leading-none text-ds-accent-text transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40"
          >
            添加
          </Button>
        </div>
      </form>
    </Popover>
  )
}

export function FocusHabitsTab({
  habits
}: {
  habits: FocusHabitsController
}) {
  const {
    hydrated,
    loadError,
    habitRows,
    confirmDeleteId,
    setConfirmDeleteId,
    reloadHabits,
    handleToggleCheckIn,
    handleRemoveHabit
  } = habits

  return (
    <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
      {!hydrated && !loadError ? (
        <div
          role="status"
          aria-live="polite"
          className="flex h-full min-h-[84px] items-center justify-center px-3 py-4 text-xs text-ds-text-secondary"
        >
          正在读取每日习惯…
        </div>
      ) : loadError ? (
        <div
          role="alert"
          className="flex h-full min-h-[84px] flex-col items-center justify-center gap-2 px-3 py-4 text-center"
        >
          <span className="text-xs leading-relaxed text-ds-danger-text">{loadError}</span>
          <Button
            type="button"
            unstyled
            onClick={() => void reloadHabits()}
            className="inline-flex h-7 cursor-pointer items-center rounded-ds-sm border border-ds-accent-line bg-ds-accent-soft px-2.5 text-xs font-medium leading-none text-ds-accent-text transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
          >
            重试
          </Button>
        </div>
      ) : habitRows.length === 0 ? (
        <div className="flex h-full min-h-[84px] flex-col items-center justify-center gap-2 px-3 py-4 text-center">
          <span className="text-xs leading-relaxed text-ds-text-secondary">
            还没有每日习惯，点右侧 + 记下想坚持的小事。
          </span>
        </div>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
          {habitRows.map(({ item, summary }) => (
            <li
              key={item.id}
              className="group flex min-w-0 items-center justify-between gap-2 rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 px-2.5 py-2 transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border hover:bg-ds-surface-2"
            >
              <Button
                type="button"
                unstyled
                data-widget-no-drag="true"
                aria-pressed={summary.completedToday}
                aria-label={`${summary.completedToday ? '取消今日打卡' : '今日打卡'}：${item.title}`}
                onClick={() => handleToggleCheckIn(item.id, item.title)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
              >
                <span
                  aria-hidden="true"
                  className={cx(
                    'inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors duration-ds-fast',
                    summary.completedToday
                      ? 'border-ds-success bg-ds-success-soft text-ds-success-text'
                      : 'border-ds-border-hover bg-transparent text-transparent'
                  )}
                >
                  <Icon name="Check" size={11} aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className={cx(
                      'block truncate text-xs font-medium leading-4',
                      summary.completedToday
                        ? 'text-ds-text-secondary line-through'
                        : 'text-ds-text-primary'
                    )}
                  >
                    {item.title}
                  </span>
                  <span className="mt-0.5 block truncate text-xs tabular-nums leading-4 text-ds-text-muted">
                    {summary.currentStreak > 0
                      ? `连续 ${summary.currentStreak} 天${summary.bestStreak > summary.currentStreak ? ` · 最高 ${summary.bestStreak} 天` : ''}`
                      : summary.bestStreak > 0
                        ? `历史最高 ${summary.bestStreak} 天`
                        : '今天开始第 1 天'}
                  </span>
                </span>
              </Button>

              <div className="flex shrink-0 items-center gap-1.5">
                <div
                  data-widget-no-drag="true"
                  className="flex items-center gap-1"
                  aria-label={`近 7 天打卡：${summary.last7Days.filter((day) => day.done).length}/7`}
                >
                  {summary.last7Days.map((dayCell) => (
                    <span
                      key={dayCell.date}
                      title={`${dayCell.date}（周${dayCell.weekdayLabel}）${dayCell.done ? '已完成' : '未打卡'}`}
                      className={cx(
                        'h-2 w-2 rounded-full transition-colors duration-ds-fast',
                        dayCell.done
                          ? 'bg-ds-success'
                          : dayCell.isToday
                            ? 'border border-ds-accent-line bg-ds-surface-2'
                            : 'bg-ds-surface-2'
                      )}
                    />
                  ))}
                </div>
                {confirmDeleteId === item.id ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      unstyled
                      data-widget-no-drag="true"
                      aria-label={`确认删除习惯 ${item.title}`}
                      onClick={() => handleRemoveHabit(item)}
                      className="inline-flex h-6 shrink-0 cursor-pointer items-center rounded-ds-xs border border-ds-danger bg-ds-danger-soft px-2 text-xs font-medium leading-none text-ds-danger-text transition-colors duration-ds-fast hover:bg-ds-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
                    >
                      确认
                    </Button>
                    <Button
                      type="button"
                      unstyled
                      data-widget-no-drag="true"
                      aria-label={`取消删除习惯 ${item.title}`}
                      onClick={() => setConfirmDeleteId(null)}
                      className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-muted hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
                    >
                      <Icon name="X" size={12} aria-hidden="true" />
                    </Button>
                  </div>
                ) : (
                  <Button
                    type="button"
                    unstyled
                    data-widget-no-drag="true"
                    aria-label={`删除习惯 ${item.title}`}
                    title="删除习惯"
                    onClick={() => handleRemoveHabit(item)}
                    className={ROW_DELETE_BUTTON_CLASS}
                  >
                    <Icon name="Trash2" size={12} aria-hidden="true" />
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
