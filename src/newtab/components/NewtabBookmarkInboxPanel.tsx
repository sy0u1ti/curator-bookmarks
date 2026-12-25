import { scrollAreaRef } from '../../ui/base/scroll-area'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import {
  BOOKMARK_REMINDERS_STORAGE_KEY,
  buildReminderUrlMatchKey,
  clearCompletedBookmarkReminders,
  completeBookmarkReminder,
  computeReminderPresetTimestamp,
  deleteBookmarkReminder,
  formatReminderRelativeLabel,
  getBookmarkReminderPresets,
  getReminderPresetLabel,
  loadBookmarkRemindersState,
  mutateBookmarkRemindersState,
  normalizeBookmarkRemindersState,
  snoozeBookmarkReminder,
  upsertBookmarkReminder,
  type BookmarkReminderItem,
  type BookmarkRemindersState,
  type ReminderPresetKey
} from '../../shared/bookmark-reminders'
import { createBookmark } from '../../shared/bookmarks-api'
import { formatActionError } from '../../shared/error-utils'
import { extractDomain } from '../../shared/text'
import { Button } from '../../ui/base/Button'
import { EmptyState } from '../../ui/base/EmptyState'
import { Input } from '../../ui/base/Input'
import { Popover } from '../../ui/base/Popover'
import { SkeletonList } from '../../ui/base/SkeletonList'
import { TabsIndicator, TabsList, TabsRoot, TabsTab } from '../../ui/base/Tabs'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import { useSlidingPillIndicator } from '../../ui/motion/useSlidingPillIndicator'
import { useTabSlideDirection } from '../../ui/motion/useTabSlideDirection'
import { dispatchNewtabBookmarkSnapshotTarget } from '../newtab-bookmark-menu-store'
import {
  getNewtabBookmarkInboxActions,
  setNewtabBookmarkInboxTab,
  useNewtabBookmarkInboxView,
  type NewtabBookmarkInboxTab
} from '../newtab-inbox-popover-store'
import { NewtabWidgetHeaderButton } from './NewtabWidgetHeaderButton'
import {
  NewtabWidgetToastOverlay,
  type NewtabWidgetToastTone
} from './NewtabWidgetToastOverlay'
import {
  DigestInboxTab,
  useDigestInboxState,
  type DigestToastOptions
} from './widgets/DigestInboxTab'
import { InboxRemindersList } from './widgets/ReminderRow'
import { SpacesReadLaterAddPopover } from './widgets/SpacesReadLaterAddPopover'
import {
  SpacesReadLaterTab,
  useSpacesReadLaterState
} from './widgets/SpacesReadLaterTab'
import { stopModuleContextMenu } from './widgets/types'

const SNOOZE_ONE_HOUR_MS = 60 * 60 * 1000
const NOTICE_MS = 3500
const INBOX_TAB_ORDER: readonly NewtabBookmarkInboxTab[] = ['inbox', 'read-later', 'reminders']
const REMINDER_FILTER_ORDER = ['pending', 'done'] as const

const TAB_CLASS =
  't-tab relative z-[1] inline-flex h-6 shrink-0 cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-full px-2.5 text-xs font-medium leading-none text-ds-text-secondary outline-none transition-colors duration-ds-fast ease-ds-standard hover:text-ds-text-primary data-[active]:text-ds-text-primary data-[selected]:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] max-[420px]:gap-0.5 max-[420px]:px-2 max-[420px]:text-[11px]'

function formatDateTimeLocalInput(timestampMs: number): string {
  const date = new Date(timestampMs)
  if (!Number.isFinite(date.getTime())) return ''
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function parseDateTimeLocalInput(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

function normalizeReminderUrlCandidate(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed)) return trimmed
  if (/^[\w.-]+\.[a-zA-Z]{2,}(?:[/:?#]|$)/.test(trimmed)) {
    return `https://${trimmed}`
  }
  return trimmed
}

export function NewtabBookmarkInboxPanel() {
  const inboxView = useNewtabBookmarkInboxView()
  const actions = getNewtabBookmarkInboxActions()
  const activeTab = inboxView.activeTab
  const bookmarks = inboxView.bookmarks
  const openInNewTab = inboxView.openInNewTab

  // 1. Inbox state
  const inboxState = useDigestInboxState(bookmarks)

  // 2. Read-later state
  const readLaterController = useSpacesReadLaterState(bookmarks)

  // 3. Reminders state
  const [remindersState, setRemindersState] = useState<BookmarkRemindersState>({
    version: 1,
    updatedAt: 0,
    items: []
  })
  const [remindersHydrated, setRemindersHydrated] = useState(false)
  const [remindersError, setRemindersError] = useState('')
  const [reminderFilter, setReminderFilter] = useState<'pending' | 'done'>('pending')
  const [reminderComposerOpen, setReminderComposerOpen] = useState(false)
  const [draftUrl, setDraftUrl] = useState('')
  const [draftTitle, setDraftTitle] = useState('')
  const [draftNote, setDraftNote] = useState('')
  const [timeChoice, setTimeChoice] = useState<ReminderPresetKey | 'custom'>('tonight')
  const [customDateTime, setCustomDateTime] = useState(() =>
    formatDateTimeLocalInput(computeReminderPresetTimestamp('tomorrow-morning'))
  )
  const [nowMs, setNowMs] = useState(() => Date.now())
  const reminderFilterGroupRef = useRef<HTMLDivElement | null>(null)
  const mainTabSlide = useTabSlideDirection(activeTab, INBOX_TAB_ORDER)
  const reminderFilterSlide = useTabSlideDirection(reminderFilter, REMINDER_FILTER_ORDER)

  // Unified toast for Inbox & Reminders tabs
  const [panelToast, setPanelToast] = useState<{
    message: string
    tone: NewtabWidgetToastTone
    actionLabel?: string
    onAction?: () => void
  } | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const mountedRef = useRef(true)

  const clearPanelToast = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current)
      toastTimerRef.current = null
    }
    setPanelToast(null)
  }, [])

  const showPanelToast = useCallback(
    (tone: NewtabWidgetToastTone, message: string, options?: DigestToastOptions) => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current)
        toastTimerRef.current = null
      }
      if (!message.trim()) {
        setPanelToast(null)
        return
      }
      setPanelToast({
        message,
        tone,
        actionLabel: options?.actionLabel,
        onAction: options?.onAction
      })
      toastTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) {
          setPanelToast(null)
        }
        toastTimerRef.current = null
      }, options?.durationMs ?? NOTICE_MS)
    },
    []
  )

  const reloadReminders = useCallback(async () => {
    try {
      const state = await loadBookmarkRemindersState()
      if (!mountedRef.current) return
      setRemindersState(state)
      setRemindersHydrated(true)
      setRemindersError('')
    } catch (error) {
      console.warn('[Curator] 读取书签收件箱定时回看失败', error)
      if (!mountedRef.current) return
      setRemindersError(
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : '读取定时回看失败'
      )
      setRemindersHydrated(false)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void reloadReminders()
    const storageOnChanged =
      typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' || !(BOOKMARK_REMINDERS_STORAGE_KEY in changes)) {
        return
      }
      setRemindersState(
        normalizeBookmarkRemindersState(changes[BOOKMARK_REMINDERS_STORAGE_KEY]?.newValue)
      )
      setRemindersHydrated(true)
      setRemindersError('')
    }
    storageOnChanged?.addListener(handleStorageChanged)
    return () => {
      mountedRef.current = false
      storageOnChanged?.removeListener(handleStorageChanged)
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current)
      }
    }
  }, [reloadReminders])

  const pendingReminders = useMemo(
    () => remindersState.items.filter((item) => item.status === 'pending'),
    [remindersState.items]
  )
  const doneReminders = useMemo(
    () => remindersState.items.filter((item) => item.status === 'done'),
    [remindersState.items]
  )
  const overdueCount = useMemo(
    () => pendingReminders.filter((item) => item.remindAt <= nowMs).length,
    [nowMs, pendingReminders]
  )

  const bookmarkByUrl = useMemo(() => {
    const map = new Map<string, string>()
    for (const bookmark of bookmarks) {
      if (bookmark.id && bookmark.url) {
        map.set(buildReminderUrlMatchKey(bookmark.url), bookmark.id)
      }
    }
    return map
  }, [bookmarks])

  const runRemindersMutation = useCallback(
    async <TResult,>(
      updater: (current: BookmarkRemindersState) => {
        nextState: BookmarkRemindersState
        result: TResult
        changed?: boolean
      },
      options?: { errorMessage?: string }
    ): Promise<{ state: BookmarkRemindersState; result: TResult } | null> => {
      if (!remindersHydrated || Boolean(remindersError)) {
        showPanelToast('error', remindersError || '正在读取定时回看，请稍候再试')
        return null
      }
      try {
        const outcome = await mutateBookmarkRemindersState(updater)
        if (mountedRef.current) {
          setRemindersState(outcome.state)
        }
        return outcome
      } catch (error) {
        console.warn('[Curator] 保存书签收件箱定时回看失败', error)
        if (mountedRef.current) {
          showPanelToast(
            'error',
            options?.errorMessage ||
              formatActionError('保存提醒失败', error, '保存提醒失败，请稍后重试')
          )
        }
        return null
      }
    },
    [remindersError, remindersHydrated, showPanelToast]
  )

  const handleSubmitReminder = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      const candidateUrl = normalizeReminderUrlCandidate(draftUrl)
      const nowDate = new Date()
      const remindAt =
        timeChoice === 'custom'
          ? parseDateTimeLocalInput(customDateTime)
          : computeReminderPresetTimestamp(timeChoice, nowDate)
      if (remindAt === null) {
        showPanelToast('error', '请选择有效的自定义提醒时间')
        return
      }
      if (timeChoice === 'custom' && remindAt <= nowDate.getTime()) {
        showPanelToast('error', '自定义提醒时间需要晚于当前时间')
        return
      }
      const outcome = await runRemindersMutation((current) => {
        const mutation = upsertBookmarkReminder(
          current,
          {
            url: candidateUrl,
            title: draftTitle,
            note: draftNote,
            remindAt
          },
          nowDate.getTime()
        )
        return { nextState: mutation.state, changed: mutation.ok, result: mutation }
      })
      if (!outcome) return
      if ('error' in outcome.result) {
        showPanelToast('error', outcome.result.error)
        return
      }
      setReminderFilter('pending')
      setNowMs(Date.now())
      setReminderComposerOpen(false)
      setDraftUrl('')
      setDraftTitle('')
      setDraftNote('')
      showPanelToast(
        'info',
        outcome.result.updatedExisting
          ? `已更新「${outcome.result.item.title}」的提醒时间`
          : `已设定提醒：${formatReminderRelativeLabel(outcome.result.item.remindAt)}`
      )
    },
    [customDateTime, draftNote, draftTitle, draftUrl, runRemindersMutation, showPanelToast, timeChoice]
  )

  const handleSnoozeReminder = useCallback(
    async (item: BookmarkReminderItem, mode: '1h' | 'tomorrow') => {
      const nowDate = new Date()
      const nextRemindAt =
        mode === '1h'
          ? nowDate.getTime() + SNOOZE_ONE_HOUR_MS
          : computeReminderPresetTimestamp('tomorrow-morning', nowDate)
      const outcome = await runRemindersMutation(
        (current) => {
          const nextState = snoozeBookmarkReminder(current, item.id, nextRemindAt, nowDate.getTime())
          return { nextState, changed: nextState !== current, result: nextState !== current }
        },
        { errorMessage: '推迟提醒失败，请稍后重试。' }
      )
      if (outcome?.result) {
        setNowMs(Date.now())
        if (mode === '1h') {
          const nextTimeLabel = formatReminderRelativeLabel(nextRemindAt, nowDate)
          showPanelToast('info', `已推迟 1 小时，将于 ${nextTimeLabel} 再次提醒。`)
        } else {
          showPanelToast('info', `已推迟至${getReminderPresetLabel('tomorrow-morning', nowDate)}`)
        }
      }
    },
    [runRemindersMutation, showPanelToast]
  )

  const handleCompleteReminder = useCallback(
    async (item: BookmarkReminderItem) => {
      const outcome = await runRemindersMutation((current) => {
        const nextState = completeBookmarkReminder(current, item.id, Date.now())
        return { nextState, changed: nextState !== current, result: nextState !== current }
      })
      if (outcome?.result) {
        showPanelToast('info', `已完成「${item.title}」`)
      }
    },
    [runRemindersMutation, showPanelToast]
  )

  const handleRestoreReminder = useCallback(
    async (snapshot: BookmarkReminderItem) => {
      const outcome = await runRemindersMutation((current) => {
        if (current.items.some((entry) => entry.id === snapshot.id)) {
          return { nextState: current, changed: false, result: false }
        }
        const now = Date.now()
        const nextState = normalizeBookmarkRemindersState({
          version: 1,
          updatedAt: now,
          items: [...current.items, { ...snapshot, updatedAt: now }]
        })
        return { nextState, changed: true, result: true }
      })
      if (outcome?.result) {
        setNowMs(Date.now())
        showPanelToast('info', `已恢复「${snapshot.title}」`, { durationMs: 2200 })
      }
    },
    [runRemindersMutation, showPanelToast]
  )

  const handleDeleteReminder = useCallback(
    async (item: BookmarkReminderItem) => {
      const snapshot: BookmarkReminderItem = { ...item }
      const outcome = await runRemindersMutation(
        (current) => {
          const nextState = deleteBookmarkReminder(current, item.id, Date.now())
          return { nextState, changed: nextState !== current, result: nextState !== current }
        },
        { errorMessage: '取消回看提醒失败，请稍后重试。' }
      )
      if (outcome?.result) {
        showPanelToast('info', `已取消「${item.title}」的回看提醒。`, {
          actionLabel: '撤销',
          durationMs: 5500,
          onAction: () => {
            void handleRestoreReminder(snapshot)
          }
        })
      }
    },
    [handleRestoreReminder, runRemindersMutation, showPanelToast]
  )

  const handleClearDoneReminders = useCallback(async () => {
    const outcome = await runRemindersMutation((current) => {
      const nextState = clearCompletedBookmarkReminders(current, Date.now())
      return { nextState, changed: nextState !== current, result: nextState !== current }
    })
    if (outcome?.result) {
      showPanelToast('info', '已清空已完成的提醒')
    }
  }, [runRemindersMutation, showPanelToast])

  const handleOpenReminderSnapshot = useCallback(
    (item: BookmarkReminderItem, triggerElement: HTMLElement | null) => {
      const liveBookmarkId = item.bookmarkId?.trim() || bookmarkByUrl.get(buildReminderUrlMatchKey(item.url)) || ''
      dispatchNewtabBookmarkSnapshotTarget({
        bookmarkId: liveBookmarkId,
        title: item.title,
        url: item.url,
        returnFocusElement: triggerElement,
        onPromoteBookmark: liveBookmarkId
          ? undefined
          : async () => {
              try {
                const created = await createBookmark({
                  parentId: '1',
                  title: item.title || extractDomain(item.url) || item.url,
                  url: item.url
                })
                const createdId = String(created?.id || '').trim()
                if (!createdId) return null
                actions.onBookmarkCreated?.()
                showPanelToast('info', '已转存为书签')
                return createdId
              } catch (error) {
                console.warn('[Curator] 书签收件箱提醒转存书签失败', error)
                showPanelToast('error', '转存书签失败，请重试')
                return null
              }
            }
      })
    },
    [actions, bookmarkByUrl, showPanelToast]
  )

  const nowDateObj = useMemo(() => new Date(nowMs), [nowMs])
  const reminderPresets = useMemo(() => getBookmarkReminderPresets(nowDateObj), [nowDateObj])
  const visibleReminders = reminderFilter === 'pending' ? pendingReminders : doneReminders
  const reminderFilterPill = useSlidingPillIndicator(
    reminderFilterGroupRef,
    activeTab === 'reminders' ? reminderFilter : null,
    {
      activeSelector: '[aria-pressed="true"]',
      layoutKey: `${activeTab}:${pendingReminders.length}:${doneReminders.length}`
    }
  )
  const canMutateReminders = remindersHydrated && !remindersError

  const handleComposerKeyDown = (event: ReactKeyboardEvent<HTMLFormElement>) => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.stopPropagation()
      setReminderComposerOpen(false)
    }
  }

  // Resolve toast for active tab
  const readLaterToastMessage =
    readLaterController.loadError ||
    readLaterController.saveError ||
    readLaterController.statusNotice ||
    ''
  const readLaterToastTone: NewtabWidgetToastTone =
    readLaterController.loadError || readLaterController.saveError ? 'error' : 'info'

  const activeToast =
    activeTab === 'read-later'
      ? readLaterToastMessage
        ? {
            message: readLaterToastMessage,
            tone: readLaterToastTone,
            actionLabel: readLaterController.saveError
              ? '重试'
              : readLaterController.doneUndo
                ? '撤销'
                : undefined,
            onAction: readLaterController.saveError
              ? () => void readLaterController.handleRetrySave()
              : readLaterController.doneUndo
                ? () => void readLaterController.handleUndoMarkDone()
                : undefined,
            onDismiss: () => {
              readLaterController.setStatusNotice('')
              readLaterController.clearDoneUndo()
            }
          }
        : null
      : panelToast
        ? {
            ...panelToast,
            onDismiss: clearPanelToast
          }
        : null

  return (
    <div
      id="newtab-inbox-popover-content"
      onContextMenu={stopModuleContextMenu}
      className="relative flex h-[min(468px,calc(100dvh-104px))] w-full flex-col gap-3 text-ds-text-primary"
    >
      <header className="flex h-8 shrink-0 items-center justify-between gap-2">
        <TabsRoot
          value={activeTab}
          onValueChange={(nextValue) => {
            if (
              nextValue === 'inbox' ||
              nextValue === 'read-later' ||
              nextValue === 'reminders'
            ) {
              clearPanelToast()
              setNewtabBookmarkInboxTab(nextValue as NewtabBookmarkInboxTab)
            }
          }}
          className="min-w-0"
        >
          <TabsList
            aria-label="书签收件箱视图"
            className="t-tabs inline-flex h-7 items-center gap-0.5 rounded-full border border-ds-border-subtle bg-ds-surface-1 p-0.5"
          >
            <TabsIndicator className="t-tabs-pill !rounded-full" />
            <TabsTab id="newtab-inbox-tab-inbox" value="inbox" className={TAB_CLASS}>
              <span>待整理</span>
              <span
                aria-hidden={inboxState.pendingCount === 0}
                className={cx(
                  'inline-flex min-w-[2.5ch] justify-center text-[11px] font-semibold tabular-nums leading-none text-ds-text-muted transition-opacity duration-ds-fast ease-ds-standard motion-reduce:transition-none',
                  inboxState.pendingCount === 0 ? 'pointer-events-none opacity-0' : 'opacity-100'
                )}
              >
                <RollingNumber text={inboxState.pendingCount} />
              </span>
            </TabsTab>
            <TabsTab id="newtab-inbox-tab-read-later" value="read-later" className={TAB_CLASS}>
              <span>稍后阅读</span>
              <span
                aria-hidden={readLaterController.counts.unreadCount === 0}
                className={cx(
                  'inline-flex min-w-[2.5ch] justify-center text-[11px] font-semibold tabular-nums leading-none text-ds-text-muted transition-opacity duration-ds-fast ease-ds-standard motion-reduce:transition-none',
                  readLaterController.counts.unreadCount === 0 ? 'pointer-events-none opacity-0' : 'opacity-100'
                )}
              >
                <RollingNumber text={readLaterController.counts.unreadCount} />
              </span>
            </TabsTab>
            <TabsTab id="newtab-inbox-tab-reminders" value="reminders" className={TAB_CLASS}>
              <span>定时回看</span>
              <span
                aria-hidden={pendingReminders.length === 0}
                className={cx(
                  'inline-flex min-w-[2.5ch] justify-center text-[11px] font-semibold tabular-nums leading-none transition-[opacity,color] duration-ds-fast ease-ds-standard motion-reduce:transition-none',
                  overdueCount > 0 ? 'text-ds-warning-text' : 'text-ds-text-muted',
                  pendingReminders.length === 0 ? 'pointer-events-none opacity-0' : 'opacity-100'
                )}
              >
                <RollingNumber text={pendingReminders.length} />
              </span>
            </TabsTab>
          </TabsList>
        </TabsRoot>

        <div className="flex h-7 min-w-[60px] shrink-0 items-center justify-end gap-1">
          {activeTab === 'inbox' ? (
            <>
              <NewtabWidgetHeaderButton
                aria-label="刷新待整理列表"
                title="刷新"
                onClick={() => void inboxState.reloadInbox(false)}
              >
                <Icon name="RefreshCw" size={13} aria-hidden="true" />
              </NewtabWidgetHeaderButton>
              <NewtabWidgetHeaderButton
                aria-label="在管理页打开待整理"
                title="管理页查看全部"
                onClick={() => actions.onOpenInboxPage()}
              >
                <Icon name="ExternalLink" size={13} aria-hidden="true" />
              </NewtabWidgetHeaderButton>
            </>
          ) : activeTab === 'read-later' ? (
            <>
              {readLaterController.counts.unreadCount > 0 ? (
                <NewtabWidgetHeaderButton
                  aria-label="整组打开未读"
                  title="一键打开未读标签组"
                  disabled={!readLaterController.canMutate || readLaterController.openingGroup}
                  onClick={() => void readLaterController.handleOpenUnreadInTabGroup()}
                >
                  <Icon name="ExternalLink" size={13} aria-hidden="true" />
                </NewtabWidgetHeaderButton>
              ) : null}
              <SpacesReadLaterAddPopover controller={readLaterController} />
            </>
          ) : (
            <>
              {reminderFilter === 'done' && doneReminders.length > 0 && canMutateReminders ? (
                <NewtabWidgetHeaderButton
                  aria-label="清空已完成提醒"
                  title="清空已完成"
                  onClick={() => void handleClearDoneReminders()}
                >
                  <Icon name="Trash2" size={13} aria-hidden="true" />
                </NewtabWidgetHeaderButton>
              ) : null}
              <Popover
                open={canMutateReminders && reminderComposerOpen}
                onOpenChange={(nextOpen) => {
                  if (nextOpen && canMutateReminders) {
                    const openedNow = new Date()
                    setNowMs(openedNow.getTime())
                    setCustomDateTime(
                      formatDateTimeLocalInput(
                        computeReminderPresetTimestamp('tomorrow-morning', openedNow)
                      )
                    )
                    setReminderComposerOpen(true)
                  } else {
                    setReminderComposerOpen(false)
                  }
                }}
                align="end"
                side="bottom"
                sideOffset={8}
                collisionPadding={12}
                keepMounted={false}
                showArrow={false}
                popupClassName="w-[min(320px,calc(100vw-2rem))] max-w-none gap-2 p-2.5"
                trigger={
                  <NewtabWidgetHeaderButton
                    id="newtab-inbox-reminder-add-toggle"
                    disabled={!canMutateReminders}
                    active={canMutateReminders && reminderComposerOpen}
                    aria-label="新建书签回看提醒"
                    title="新建提醒"
                  >
                    <Icon name={reminderComposerOpen ? 'X' : 'Plus'} size={13} aria-hidden="true" />
                  </NewtabWidgetHeaderButton>
                }
              >
                <form
                  onSubmit={(event) => void handleSubmitReminder(event)}
                  onKeyDown={handleComposerKeyDown}
                  className="flex flex-col gap-2"
                >
                  <Input
                    type="text"
                    size="sm"
                    value={draftUrl}
                    onChange={(event) => setDraftUrl(event.target.value)}
                    placeholder="输入网址（https://...）"
                    aria-label="提醒网址"
                    className="h-7 text-xs"
                    autoFocus
                  />
                  <Input
                    type="text"
                    size="sm"
                    value={draftTitle}
                    onChange={(event) => setDraftTitle(event.target.value)}
                    placeholder="标题（可选）"
                    aria-label="提醒标题"
                    className="h-7 text-xs"
                  />
                  <div className="flex flex-wrap gap-1">
                    {reminderPresets.map((preset) => (
                      <button
                        key={preset.key}
                        type="button"
                        aria-pressed={timeChoice === preset.key}
                        onClick={() => setTimeChoice(preset.key)}
                        className={cx(
                          'inline-flex h-6 cursor-pointer items-center rounded-full border px-2 text-[11px] font-medium leading-none transition-colors duration-ds-fast',
                          timeChoice === preset.key
                            ? 'border-ds-accent-line bg-ds-accent-soft text-ds-accent-text'
                            : 'border-ds-border bg-ds-surface-1 text-ds-text-secondary hover:bg-ds-hover hover:text-ds-text-primary'
                        )}
                      >
                        {preset.label}
                      </button>
                    ))}
                    <button
                      type="button"
                      aria-pressed={timeChoice === 'custom'}
                      onClick={() => setTimeChoice('custom')}
                      className={cx(
                        'inline-flex h-6 cursor-pointer items-center rounded-full border px-2 text-[11px] font-medium leading-none transition-colors duration-ds-fast',
                        timeChoice === 'custom'
                          ? 'border-ds-accent-line bg-ds-accent-soft text-ds-accent-text'
                          : 'border-ds-border bg-ds-surface-1 text-ds-text-secondary hover:bg-ds-hover hover:text-ds-text-primary'
                      )}
                    >
                      自定义
                    </button>
                  </div>
                  {timeChoice === 'custom' ? (
                    <Input
                      type="datetime-local"
                      size="sm"
                      value={customDateTime}
                      onChange={(event) => setCustomDateTime(event.target.value)}
                      aria-label="自定义提醒时间"
                      className="h-7 text-xs tabular-nums [color-scheme:dark]"
                    />
                  ) : null}
                  <div className="flex justify-end">
                    <Button
                      type="submit"
                      size="sm"
                      variant="primary"
                      disabled={!draftUrl.trim()}
                      className="h-7 px-3 text-xs"
                    >
                      设定提醒
                    </Button>
                  </div>
                </form>
              </Popover>
            </>
          )}
        </div>
      </header>

      <div ref={scrollAreaRef} className="ds-scrollbar flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto pr-0.5 [scrollbar-gutter:stable]">
        <div
          key={mainTabSlide.key}
          data-tab-direction={mainTabSlide.direction}
          className="curator-tab-content-directional flex min-h-0 flex-1 flex-col"
        >
          {activeTab === 'inbox' ? (
            <DigestInboxTab
              loaded={inboxState.loaded}
              loadError={inboxState.loadError}
              visibleItems={inboxState.visibleItems}
              openInNewTab={openInNewTab}
              onRecordOpen={actions.onRecordOpen}
              onReload={() => void inboxState.reloadInbox(false)}
              onNotify={showPanelToast}
            />
          ) : activeTab === 'read-later' ? (
            <SpacesReadLaterTab
              controller={readLaterController}
              openInNewTab={openInNewTab}
              onRecordOpen={actions.onRecordOpen}
            />
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-2">
              <div className="flex shrink-0 items-center justify-between gap-2">
                <div
                  ref={reminderFilterGroupRef}
                  role="group"
                  aria-label="提醒状态筛选"
                  className="relative isolate inline-flex h-6 items-center gap-0.5 rounded-ds-sm border border-ds-border-subtle bg-ds-surface-1 p-0.5"
                >
                  {reminderFilterPill.visible ? (
                    <span
                      ref={reminderFilterPill.pillRef}
                      aria-hidden="true"
                      data-reminder-filter-pill="true"
                      className="pointer-events-none absolute top-0 left-0 z-0 rounded-ds-xs bg-ds-accent-soft"
                      style={reminderFilterPill.pillStyle}
                    />
                  ) : null}
                  <Button
                    type="button"
                    unstyled
                    aria-pressed={reminderFilter === 'pending'}
                    onClick={() => setReminderFilter('pending')}
                    className={cx(
                      'relative z-[1] inline-flex h-5 cursor-pointer items-center gap-1 rounded-ds-xs px-2 text-xs font-medium tabular-nums leading-none transition-colors duration-ds-fast',
                      reminderFilter === 'pending'
                        ? cx('text-ds-accent-text', !reminderFilterPill.visible && 'bg-ds-accent-soft')
                        : 'text-ds-text-secondary hover:bg-ds-hover hover:text-ds-text-primary'
                    )}
                  >
                    <span>待回看</span>
                    <span className="inline-block min-w-[2ch] text-center tabular-nums"><RollingNumber text={pendingReminders.length} /></span>
                  </Button>
                  <Button
                    type="button"
                    unstyled
                    aria-pressed={reminderFilter === 'done'}
                    onClick={() => setReminderFilter('done')}
                    className={cx(
                      'relative z-[1] inline-flex h-5 cursor-pointer items-center gap-1 rounded-ds-xs px-2 text-xs font-medium tabular-nums leading-none transition-colors duration-ds-fast',
                      reminderFilter === 'done'
                        ? cx('text-ds-accent-text', !reminderFilterPill.visible && 'bg-ds-accent-soft')
                        : 'text-ds-text-secondary hover:bg-ds-hover hover:text-ds-text-primary'
                    )}
                  >
                    <span>已完成</span>
                    <span className="inline-block min-w-[2ch] text-center tabular-nums"><RollingNumber text={doneReminders.length} /></span>
                  </Button>
                </div>
              </div>

              <div
                key={reminderFilterSlide.key}
                data-tab-direction={reminderFilterSlide.direction}
                className="curator-tab-content-directional flex min-h-0 flex-1 flex-col"
              >
                {!remindersHydrated && !remindersError ? (
                  <SkeletonList
                    variant="compact-rows"
                    rows={3}
                    label="正在读取定时回看…"
                    className="py-2"
                  />
                ) : remindersError ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-center">
                    <span className="text-xs text-ds-danger-text">{remindersError}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => void reloadReminders()}
                    >
                      重试
                    </Button>
                  </div>
                ) : visibleReminders.length === 0 ? (
                  <div key={`empty-${reminderFilter}`} className="flex flex-1 items-center justify-center">
                    <EmptyState
                      size="card"
                      icon={reminderFilter === 'pending' ? 'Bell' : 'CheckCircle2'}
                      title={reminderFilter === 'pending' ? '当前没有待回看的书签提醒' : '还没有已完成的提醒'}
                      description={
                        reminderFilter === 'pending'
                          ? '可在任意书签右键菜单中设定定时回看。'
                          : '已标记完成的书签提醒会归档在这里。'
                      }
                      actions={
                        reminderFilter === 'done' && pendingReminders.length > 0 ? (
                          <Button type="button" size="sm" variant="ghost" onClick={() => setReminderFilter('pending')}>
                            查看待回看
                          </Button>
                        ) : undefined
                      }
                    />
                  </div>
                ) : (
                  <InboxRemindersList
                    items={visibleReminders}
                    nowMs={nowMs}
                    nowDate={nowDateObj}
                    openInNewTab={openInNewTab}
                    onRecordOpen={actions.onRecordOpen}
                    onOpenSnapshot={handleOpenReminderSnapshot}
                    onSnooze={(target, mode) => void handleSnoozeReminder(target, mode)}
                    onComplete={(target) => void handleCompleteReminder(target)}
                    onDelete={(target) => void handleDeleteReminder(target)}
                  />
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      <NewtabWidgetToastOverlay
        message={activeToast?.message}
        tone={activeToast?.tone}
        actionLabel={activeToast?.actionLabel}
        onAction={activeToast?.onAction}
        onDismiss={activeToast?.onDismiss}
      />
    </div>
  )
}
