import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_NEWTAB_FOCUS_STATE,
  addNewtabTodoItem,
  normalizeNewtabClockPrefs,
  toggleNewtabTodoItem
} from './newtab-widgets-data.js'
import {
  deriveTodayFocusPillView,
  settleExpiredTodayFocusPomodoro,
  toggleTodayFocusPomodoroState
} from './today-focus-pill.js'

test('normalizeNewtabClockPrefs defaults showTodayFocus to true and honors explicit boolean', () => {
  assert.equal(normalizeNewtabClockPrefs({}).showTodayFocus, true)
  assert.equal(normalizeNewtabClockPrefs({ showTodayFocus: false }).showTodayFocus, false)
  assert.equal(normalizeNewtabClockPrefs({ showTodayFocus: 'no' }).showTodayFocus, true)
})

test('deriveTodayFocusPillView transitions cleanly across empty, active, running timer, completed, and due reminders', () => {
  const now = 1_700_000_000_000
  const reminders = [
    {
      id: 'due-1',
      title: '复读分布式论文',
      url: 'https://example.test/raft',
      remindAt: now - 60_000,
      status: 'pending' as const,
      note: '',
      createdAt: now - 120_000,
      updatedAt: now - 120_000,
      notifiedAt: null,
      completedAt: null
    },
    {
      id: 'future-1',
      title: '明天看',
      url: 'https://example.test/later',
      remindAt: now + 3_600_000,
      status: 'pending' as const,
      note: '',
      createdAt: now - 120_000,
      updatedAt: now - 120_000,
      notifiedAt: null,
      completedAt: null
    },
    {
      id: 'done-1',
      title: '已完成提醒',
      url: 'https://example.test/done',
      remindAt: now - 60_000,
      status: 'done' as const,
      note: '',
      createdAt: now - 120_000,
      updatedAt: now - 120_000,
      notifiedAt: null,
      completedAt: null
    }
  ]

  const emptyView = deriveTodayFocusPillView(DEFAULT_NEWTAB_FOCUS_STATE, reminders, now)
  assert.equal(emptyView.mode, 'empty')
  assert.equal(emptyView.primaryTodo, null)
  assert.equal(emptyView.timerLabel, '25m')
  assert.equal(emptyView.dueReminderCount, 1)

  const withTodo = addNewtabTodoItem(DEFAULT_NEWTAB_FOCUS_STATE, '完成季度架构评审', now)
  const activeView = deriveTodayFocusPillView(withTodo, reminders, now)
  assert.equal(activeView.mode, 'active')
  assert.equal(activeView.primaryTodo?.text, '完成季度架构评审')
  assert.equal(activeView.isIdleFullFocus, true)
  assert.equal(activeView.progressRatio, 0)

  const started = toggleTodayFocusPomodoroState(withTodo, now)
  assert.equal(started.timer?.running, true)
  assert.equal(started.timer?.endsAt, now + 25 * 60 * 1000)

  const midView = deriveTodayFocusPillView(started, reminders, now + 5 * 60 * 1000)
  assert.equal(midView.timerRunning, true)
  assert.equal(midView.timerLabel, '20:00')
  assert.ok(Math.abs(midView.progressRatio - 0.2) < 0.001)

  const paused = toggleTodayFocusPomodoroState(started, now + 5 * 60 * 1000)
  assert.equal(paused.timer?.running, false)
  assert.equal(paused.timer?.endsAt, null)
  assert.equal(paused.timer?.remainingSeconds, 20 * 60)

  const settled = settleExpiredTodayFocusPomodoro(started, now + 25 * 60 * 1000 + 500)
  assert.equal(settled.timer?.running, false)
  assert.equal(settled.timer?.phase, 'break')
  assert.equal(settled.timer?.remainingSeconds, 5 * 60)

  const completed = toggleNewtabTodoItem(withTodo, withTodo.items[0].id)
  const completedView = deriveTodayFocusPillView(completed, [], now)
  assert.equal(completedView.mode, 'completed')
  assert.equal(completedView.primaryTodo?.done, true)
  assert.equal(completedView.dueReminderCount, 0)
})
