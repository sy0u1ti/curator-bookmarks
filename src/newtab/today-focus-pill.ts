import type { BookmarkReminderItem } from '../shared/bookmark-reminders.js'
import {
  formatPomodoroSeconds,
  resolvePomodoroRemainingSeconds,
  type NewtabFocusState,
  type NewtabPomodoroPhase,
  type NewtabTodoItem
} from './newtab-widgets-data.js'

export type TodayFocusPillMode = 'empty' | 'active' | 'completed'

export interface TodayFocusPillView {
  mode: TodayFocusPillMode
  primaryTodo: NewtabTodoItem | null
  pendingCount: number
  timerRunning: boolean
  timerPhase: NewtabPomodoroPhase
  remainingSeconds: number
  totalSeconds: number
  progressRatio: number
  timerLabel: string
  isIdleFullFocus: boolean
  dueReminders: BookmarkReminderItem[]
  dueReminderCount: number
}

export function getPhaseDurationSeconds(
  state: Pick<NewtabFocusState, 'focusMinutes' | 'breakMinutes'>,
  phase: NewtabPomodoroPhase
): number {
  const minutes = phase === 'break' ? state.breakMinutes : state.focusMinutes
  return Math.max(60, Math.floor(minutes) * 60)
}

export function collectDuePendingReminders(
  reminders: readonly BookmarkReminderItem[],
  now = Date.now()
): BookmarkReminderItem[] {
  return reminders.filter(
    (item) => item.status === 'pending' && Number.isFinite(item.remindAt) && item.remindAt <= now
  )
}

export function deriveTodayFocusPillView(
  focusState: NewtabFocusState,
  reminders: readonly BookmarkReminderItem[],
  now = Date.now()
): TodayFocusPillView {
  const pendingTodos = focusState.items.filter((item) => !item.done)
  const primaryTodo = pendingTodos[0] ?? focusState.items[0] ?? null
  const mode: TodayFocusPillMode = pendingTodos.length > 0
    ? 'active'
    : primaryTodo
      ? 'completed'
      : 'empty'

  const timerPhase: NewtabPomodoroPhase = focusState.timer?.phase === 'break' ? 'break' : 'focus'
  const totalSeconds = getPhaseDurationSeconds(focusState, timerPhase)
  const remainingSeconds = focusState.timer
    ? resolvePomodoroRemainingSeconds(focusState.timer, now)
    : totalSeconds
  const timerRunning = Boolean(focusState.timer?.running && remainingSeconds > 0)
  const progressRatio = totalSeconds > 0
    ? Math.max(0, Math.min(1, (totalSeconds - remainingSeconds) / totalSeconds))
    : 0
  const isIdleFullFocus = !timerRunning && timerPhase === 'focus' && remainingSeconds === totalSeconds
  const timerLabel = isIdleFullFocus
    ? `${Math.max(1, Math.round(totalSeconds / 60))}m`
    : formatPomodoroSeconds(remainingSeconds)

  const dueReminders = collectDuePendingReminders(reminders, now)

  return {
    mode,
    primaryTodo,
    pendingCount: pendingTodos.length,
    timerRunning,
    timerPhase,
    remainingSeconds,
    totalSeconds,
    progressRatio,
    timerLabel,
    isIdleFullFocus,
    dueReminders,
    dueReminderCount: dueReminders.length
  }
}

export function toggleTodayFocusPomodoroState(
  state: NewtabFocusState,
  now = Date.now()
): NewtabFocusState {
  const phase: NewtabPomodoroPhase = state.timer?.phase === 'break' ? 'break' : 'focus'
  const totalSeconds = getPhaseDurationSeconds(state, phase)
  const currentRemaining = state.timer
    ? resolvePomodoroRemainingSeconds(state.timer, now)
    : totalSeconds

  if (state.timer?.running && currentRemaining > 0) {
    return {
      ...state,
      timer: {
        phase,
        running: false,
        endsAt: null,
        remainingSeconds: currentRemaining
      }
    }
  }

  const startSeconds = currentRemaining > 0 ? currentRemaining : totalSeconds
  return {
    ...state,
    timer: {
      phase,
      running: true,
      endsAt: Math.floor(now) + startSeconds * 1000,
      remainingSeconds: startSeconds
    }
  }
}

export function settleExpiredTodayFocusPomodoro(
  state: NewtabFocusState,
  now = Date.now()
): NewtabFocusState {
  if (!state.timer?.running) {
    return state
  }
  const remaining = resolvePomodoroRemainingSeconds(state.timer, now)
  if (remaining > 0) {
    return state
  }
  const nextPhase: NewtabPomodoroPhase = state.timer.phase === 'break' ? 'focus' : 'break'
  return {
    ...state,
    timer: {
      phase: nextPhase,
      running: false,
      endsAt: null,
      remainingSeconds: getPhaseDurationSeconds(state, nextPhase)
    }
  }
}
