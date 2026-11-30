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
  MAX_REMINDER_NOTE_LENGTH,
  MAX_REMINDER_TITLE_LENGTH,
  MAX_REMINDER_URL_LENGTH,
  buildReminderUrlMatchKey,
  clearCompletedBookmarkReminders,
  completeBookmarkReminder,
  computeReminderPresetTimestamp,
  createDefaultBookmarkRemindersState,
  deleteBookmarkReminder,
  formatReminderRelativeLabel,
  getBookmarkReminderPresets,
  getReminderPresetLabel,
  loadBookmarkRemindersState,
  mutateBookmarkRemindersState,
  normalizeBookmarkRemindersState,
  normalizeSafeReminderUrl,
  snoozeBookmarkReminder,
  upsertBookmarkReminder,
  type BookmarkReminderItem,
  type BookmarkRemindersState,
  type ReminderPresetKey
} from '../../shared/bookmark-reminders'
import { extractBookmarkData } from '../../shared/bookmark-tree'
import { createBookmark, getBookmarkTree } from '../../shared/bookmarks-api'
import { formatActionError } from '../../shared/error-utils'
import { Badge } from '../../ui/base/Badge'
import { Button } from '../../ui/base/Button'
import { EmptyState } from '../../ui/base/EmptyState'
import { Input } from '../../ui/base/Input'
import { Popover } from '../../ui/base/Popover'
import { TabsList, TabsRoot, TabsTab } from '../../ui/base/Tabs'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { dispatchNewtabBookmarkSnapshotTarget } from '../newtab-bookmark-menu-store'
import type { NewtabDigestBookmarkLike } from '../newtab-widgets-data'
import { useNewtabWidgetZone } from '../newtab-widget-layout'
import { usePageVisibleInterval } from '../usePageVisibleInterval'
import { NewtabGlassSurface } from './NewtabGlassSurface'
import { NewtabWidgetHeaderButton } from './NewtabWidgetHeaderButton'
import { NewtabWidgetToastOverlay } from './NewtabWidgetToastOverlay'
import { ReminderRow } from './widgets/ReminderRow'
import {
  stopModuleContextMenu,
  type NewTabRecordOpenHandler
} from './widgets/types'

export interface NewtabRemindersModuleProps {
  openInNewTab?: boolean
  bookmarks?: readonly NewtabDigestBookmarkLike[]
  onRecordOpen?: NewTabRecordOpenHandler
}

type ReminderViewTab = 'pending' | 'done'
type ReminderTimeChoice = ReminderPresetKey | 'custom'

interface PickableBookmarkOption {
  id: string
  title: string
  url: string
  host: string
  searchKey: string
}

const NOTICE_DURATION_MS = 2600
const CLOCK_TICK_MS = 30_000
const SNOOZE_ONE_HOUR_MS = 60 * 60 * 1000
const MAX_PICKER_RESULTS = 6

function formatDateTimeLocalInput(epochMs: number): string {
  const date = new Date(epochMs)
  const pad2 = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

function parseDateTimeLocalInput(rawValue: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(rawValue.trim())
  if (!match) return null
  const [year, month, day, hours, minutes] = match.slice(1).map(Number)
  const parsed = new Date(year, month - 1, day, hours, minutes, 0, 0)
  const exact = parsed.getFullYear() === year && parsed.getMonth() === month - 1 &&
    parsed.getDate() === day && parsed.getHours() === hours && parsed.getMinutes() === minutes
  return exact ? parsed.getTime() : null
}

function extractHostLabel(rawUrl: string): string {
  const safeUrl = normalizeSafeReminderUrl(rawUrl)
  return safeUrl ? new URL(safeUrl).hostname.replace(/^www\./i, '') : ''
}

function prepareUrlCandidate(rawInput: string): string {
  const trimmed = rawInput.trim()
  if (!trimmed) return ''
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return trimmed
  return /^[^\s/]+\.[^\s/]+/.test(trimmed) ? `https://${trimmed}` : trimmed
}

function buildPickableBookmarkOptions(
  list: ReadonlyArray<{ id: string; title?: string; url?: string }>
): PickableBookmarkOption[] {
  const options: PickableBookmarkOption[] = []
  for (const bookmark of list) {
    const safeUrl = normalizeSafeReminderUrl(bookmark.url)
    if (!safeUrl) continue
    const host = extractHostLabel(safeUrl)
    const title = (bookmark.title || '').trim() || host || safeUrl
    options.push({ id: bookmark.id, title, url: safeUrl, host, searchKey: `${title} ${host} ${safeUrl}`.toLowerCase() })
  }
  return options
}

export function NewtabRemindersModule({
  openInNewTab = true,
  bookmarks,
  onRecordOpen
}: NewtabRemindersModuleProps = {}) {
  const zone = useNewtabWidgetZone()
  const [remindersState, setRemindersState] = useState<BookmarkRemindersState>(() =>
    createDefaultBookmarkRemindersState(0)
  )
  const [hydrated, setHydrated] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [activeTab, setActiveTab] = useState<ReminderViewTab>('pending')
  const [composerOpen, setComposerOpen] = useState(false)
  const [bookmarkQuery, setBookmarkQuery] = useState('')
  const [fallbackPickableBookmarks, setFallbackPickableBookmarks] = useState<
    PickableBookmarkOption[]
  >([])
  const [bookmarksLoaded, setBookmarksLoaded] = useState(false)
  const [bookmarksLoading, setBookmarksLoading] = useState(false)
  const [bookmarksLoadError, setBookmarksLoadError] = useState('')
  const [bookmarksErrorDismissed, setBookmarksErrorDismissed] = useState(false)
  const [draftUrl, setDraftUrl] = useState('')
  const [draftTitle, setDraftTitle] = useState('')
  const [draftBookmarkId, setDraftBookmarkId] = useState('')
  const [draftNote, setDraftNote] = useState('')
  const [timeChoice, setTimeChoice] = useState<ReminderTimeChoice>('tonight')
  const [customDateTime, setCustomDateTime] = useState(() =>
    formatDateTimeLocalInput(computeReminderPresetTimestamp('tomorrow-morning'))
  )
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [noticeText, setNoticeText] = useState('')
  const [noticeIsError, setNoticeIsError] = useState(false)

  const mountedRef = useRef(true)
  const hydratedRef = useRef(false)
  const loadErrorRef = useRef('')
  const loadRequestIdRef = useRef(0)
  const bookmarkTreeRequestIdRef = useRef(0)
  const remindersStateRef = useRef(remindersState)
  remindersStateRef.current = remindersState
  const inFlightWritesRef = useRef(0)
  const missedExternalSyncRef = useRef(false)
  const noticeTimerRef = useRef<number | null>(null)
  const addToggleRef = useRef<HTMLButtonElement | null>(null)

  const showNotice = useCallback((message: string, isError = false) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = null
    }
    setNoticeText(message)
    setNoticeIsError(isError)
    if (message) {
      noticeTimerRef.current = window.setTimeout(() => {
        if (!mountedRef.current) {
          return
        }
        setNoticeText('')
        setNoticeIsError(false)
        noticeTimerRef.current = null
      }, NOTICE_DURATION_MS)
    }
  }, [])

  const reloadFromStorage = useCallback(async () => {
    const requestId = loadRequestIdRef.current + 1
    loadRequestIdRef.current = requestId
    loadErrorRef.current = ''
    setLoadError('')
    try {
      const loaded = await loadBookmarkRemindersState()
      if (!mountedRef.current || loadRequestIdRef.current !== requestId) {
        return
      }
      hydratedRef.current = true
      loadErrorRef.current = ''
      remindersStateRef.current = loaded
      setRemindersState(loaded)
      setHydrated(true)
    } catch (error) {
      console.warn('[Curator] 读取书签提醒失败', error)
      if (!mountedRef.current || loadRequestIdRef.current !== requestId) {
        return
      }
      const message = formatActionError('读取定时回看失败', error, '读取定时回看失败，请重试')
      hydratedRef.current = false
      loadErrorRef.current = message
      setHydrated(false)
      setLoadError(message)
      setComposerOpen(false)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void reloadFromStorage()
    return () => {
      mountedRef.current = false
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current)
      }
    }
  }, [reloadFromStorage])

  const refreshClock = useCallback(() => {
    if (mountedRef.current) {
      setNowMs(Date.now())
    }
  }, [])

  usePageVisibleInterval(refreshClock, CLOCK_TICK_MS, {
    enabled: true,
    runOnVisible: true
  })

  useEffect(() => {
    window.addEventListener('focus', refreshClock)
    return () => {
      window.removeEventListener('focus', refreshClock)
    }
  }, [refreshClock])

  useEffect(() => {
    const storageOnChanged = chrome?.storage?.onChanged
    if (!storageOnChanged || typeof storageOnChanged.addListener !== 'function') {
      return
    }
    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' || !(BOOKMARK_REMINDERS_STORAGE_KEY in changes)) {
        return
      }
      if (inFlightWritesRef.current > 0) {
        missedExternalSyncRef.current = true
        return
      }
      const synced = normalizeBookmarkRemindersState(changes[BOOKMARK_REMINDERS_STORAGE_KEY]?.newValue)
      loadRequestIdRef.current += 1
      hydratedRef.current = true
      loadErrorRef.current = ''
      remindersStateRef.current = synced
      setRemindersState(synced)
      setHydrated(true)
      setLoadError('')
    }
    storageOnChanged.addListener(handleStorageChanged)
    return () => {
      storageOnChanged.removeListener(handleStorageChanged)
    }
  }, [])

  const sharedPickableBookmarks = useMemo<PickableBookmarkOption[] | null>(
    () => (bookmarks === undefined ? null : buildPickableBookmarkOptions(bookmarks)),
    [bookmarks]
  )
  const pickableBookmarks = sharedPickableBookmarks ?? fallbackPickableBookmarks

  const loadFallbackBookmarks = useCallback(async () => {
    const requestId = bookmarkTreeRequestIdRef.current + 1
    bookmarkTreeRequestIdRef.current = requestId
    setBookmarksLoading(true)
    setBookmarksLoadError('')
    setBookmarksErrorDismissed(false)
    try {
      const tree = await getBookmarkTree()
      if (!mountedRef.current || bookmarkTreeRequestIdRef.current !== requestId) return
      const rootNode = tree[0]
      setFallbackPickableBookmarks(
        rootNode ? buildPickableBookmarkOptions(extractBookmarkData(rootNode).bookmarks) : []
      )
      setBookmarksLoaded(true)
    } catch (error) {
      console.warn('[Curator] 读取提醒书签选择器列表失败', error)
      if (!mountedRef.current || bookmarkTreeRequestIdRef.current !== requestId) return
      setBookmarksLoaded(false)
      setBookmarksLoadError(formatActionError('读取书签列表失败', error, '读取书签列表失败，请重试'))
    } finally {
      if (mountedRef.current && bookmarkTreeRequestIdRef.current === requestId) {
        setBookmarksLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    if (bookmarks !== undefined || !composerOpen || bookmarksLoaded || bookmarksLoading || bookmarksLoadError) {
      return
    }
    void loadFallbackBookmarks()
  }, [bookmarks, bookmarksLoadError, bookmarksLoaded, bookmarksLoading, composerOpen, loadFallbackBookmarks])

  const runRemindersMutation = useCallback(
    async <TResult,>(
      updater: (current: BookmarkRemindersState) => {
        nextState: BookmarkRemindersState
        result: TResult
        changed?: boolean
      }
    ): Promise<{ state: BookmarkRemindersState; result: TResult } | null> => {
      if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
        const guardMessage = loadErrorRef.current || '正在读取定时回看，请稍候再试'
        console.warn('[Curator] 书签提醒未完成初始化，已拦截写入', guardMessage)
        if (mountedRef.current) {
          showNotice(guardMessage, true)
        }
        return null
      }
      loadRequestIdRef.current += 1
      const previousState = remindersStateRef.current
      const optimistic = updater(previousState)
      const appliedOptimistic = optimistic.changed !== false && optimistic.nextState !== previousState
      if (appliedOptimistic && mountedRef.current) {
        remindersStateRef.current = optimistic.nextState
        setRemindersState(optimistic.nextState)
      }
      inFlightWritesRef.current += 1
      try {
        const outcome = await mutateBookmarkRemindersState(updater)
        if (mountedRef.current) {
          remindersStateRef.current = outcome.state
          setRemindersState(outcome.state)
        }
        return outcome
      } catch (error) {
        console.warn('[Curator] 保存书签提醒失败', error)
        if (mountedRef.current) {
          if (inFlightWritesRef.current <= 1) {
            remindersStateRef.current = previousState
            setRemindersState(previousState)
          } else {
            missedExternalSyncRef.current = true
          }
          showNotice(formatActionError('保存提醒失败', error, '保存提醒失败，请稍后重试'), true)
        }
        return null
      } finally {
        inFlightWritesRef.current = Math.max(0, inFlightWritesRef.current - 1)
        if (inFlightWritesRef.current === 0 && missedExternalSyncRef.current && mountedRef.current) {
          missedExternalSyncRef.current = false
          void reloadFromStorage()
        }
      }
    },
    [reloadFromStorage, showNotice]
  )

  const pendingItems = useMemo(
    () => remindersState.items.filter((item) => item.status === 'pending'),
    [remindersState.items]
  )
  const doneItems = useMemo(
    () => remindersState.items.filter((item) => item.status === 'done'),
    [remindersState.items]
  )
  const overdueCount = useMemo(
    () => pendingItems.filter((item) => item.remindAt <= nowMs).length,
    [nowMs, pendingItems]
  )

  const matchedBookmarks = useMemo(() => {
    const normalizedQuery = bookmarkQuery.trim().toLowerCase()
    if (!normalizedQuery) {
      return []
    }
    const terms = normalizedQuery.split(/\s+/).filter(Boolean)
    const matches: PickableBookmarkOption[] = []
    for (const option of pickableBookmarks) {
      if (terms.every((term) => option.searchKey.includes(term))) {
        matches.push(option)
        if (matches.length >= MAX_PICKER_RESULTS) {
          break
        }
      }
    }
    return matches
  }, [bookmarkQuery, pickableBookmarks])

  const resetComposer = useCallback(() => {
    setBookmarkQuery('')
    setBookmarksLoadError('')
    setBookmarksErrorDismissed(false)
    setDraftUrl('')
    setDraftTitle('')
    setDraftBookmarkId('')
    setDraftNote('')
    setTimeChoice('tonight')
    setCustomDateTime(formatDateTimeLocalInput(computeReminderPresetTimestamp('tomorrow-morning')))
  }, [])

  const handleComposerKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) {
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setComposerOpen(false)
        resetComposer()
        addToggleRef.current?.focus()
      }
    },
    [resetComposer]
  )

  const handlePickBookmark = useCallback((option: PickableBookmarkOption) => {
    setDraftUrl(option.url)
    setDraftTitle(option.title)
    setDraftBookmarkId(option.id)
    setBookmarkQuery('')
  }, [])

  const handleSubmitReminder = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      const candidateUrl = prepareUrlCandidate(draftUrl)
      const nowDate = new Date()
      const remindAt =
        timeChoice === 'custom'
          ? parseDateTimeLocalInput(customDateTime)
          : computeReminderPresetTimestamp(timeChoice, nowDate)

      if (remindAt === null) {
        showNotice('请选择有效的自定义提醒时间', true)
        return
      }
      if (timeChoice === 'custom' && remindAt <= nowDate.getTime()) {
        showNotice('自定义提醒时间需要晚于当前时间', true)
        return
      }

      const outcome = await runRemindersMutation((current) => {
        const mutation = upsertBookmarkReminder(
          current,
          {
            url: candidateUrl,
            title: draftTitle,
            bookmarkId: draftBookmarkId || undefined,
            note: draftNote,
            remindAt
          },
          nowDate.getTime()
        )
        return {
          nextState: mutation.state,
          changed: mutation.ok,
          result: mutation
        }
      })
      if (!outcome) {
        return
      }
      const mutationResult = outcome.result
      if ('error' in mutationResult) {
        showNotice(mutationResult.error, true)
        return
      }
      setActiveTab('pending')
      setNowMs(Date.now())
      setComposerOpen(false)
      resetComposer()
      showNotice(
        mutationResult.updatedExisting
          ? `已更新「${mutationResult.item.title}」的提醒时间`
          : `已设定提醒：${formatReminderRelativeLabel(mutationResult.item.remindAt)}`
      )
    },
    [
      customDateTime,
      draftBookmarkId,
      draftNote,
      draftTitle,
      draftUrl,
      resetComposer,
      runRemindersMutation,
      showNotice,
      timeChoice
    ]
  )

  const handleSnoozeItem = useCallback(
    async (item: BookmarkReminderItem, mode: '1h' | 'tomorrow') => {
      const nowDate = new Date()
      const nextRemindAt =
        mode === '1h'
          ? nowDate.getTime() + SNOOZE_ONE_HOUR_MS
          : computeReminderPresetTimestamp('tomorrow-morning', nowDate)
      const outcome = await runRemindersMutation((current) => {
        const nextState = snoozeBookmarkReminder(current, item.id, nextRemindAt, nowDate.getTime())
        return { nextState, changed: nextState !== current, result: nextState !== current }
      })
      if (outcome?.result) {
        setNowMs(Date.now())
        showNotice(mode === '1h' ? '已推迟 1 小时' : `已推迟至${getReminderPresetLabel('tomorrow-morning', nowDate)}`)
      }
    },
    [runRemindersMutation, showNotice]
  )

  const handleCompleteItem = useCallback(
    async (item: BookmarkReminderItem) => {
      const outcome = await runRemindersMutation((current) => {
        const nextState = completeBookmarkReminder(current, item.id, Date.now())
        return { nextState, changed: nextState !== current, result: nextState !== current }
      })
      if (outcome?.result) {
        showNotice(`已完成「${item.title}」`)
      }
    },
    [runRemindersMutation, showNotice]
  )

  const handleDeleteItem = useCallback(
    async (item: BookmarkReminderItem) => {
      const outcome = await runRemindersMutation((current) => {
        const nextState = deleteBookmarkReminder(current, item.id, Date.now())
        return { nextState, changed: nextState !== current, result: nextState !== current }
      })
      if (outcome?.result) {
        showNotice(`已移除「${item.title}」`)
      }
    },
    [runRemindersMutation, showNotice]
  )

  const resolveReminderLiveBookmarkId = useCallback(
    (item: BookmarkReminderItem): string => {
      if (item.bookmarkId && item.bookmarkId.trim()) {
        return item.bookmarkId.trim()
      }
      const targetKey = buildReminderUrlMatchKey(item.url)
      if (!targetKey) {
        return ''
      }
      const matched = pickableBookmarks.find((option) => buildReminderUrlMatchKey(option.url) === targetKey)
      return matched?.id ?? ''
    },
    [pickableBookmarks]
  )

  const promoteReminderBookmark = useCallback(
    async (item: BookmarkReminderItem): Promise<string | null> => {
      if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
        const guardMessage = loadErrorRef.current || '正在读取定时回看，请稍候再试'
        console.warn('[Curator] 书签提醒未完成初始化，已拦截转存书签', guardMessage)
        showNotice(guardMessage, true)
        return null
      }
      const existingId = resolveReminderLiveBookmarkId(item)
      if (existingId) {
        return existingId
      }
      try {
        const created = await createBookmark({
          parentId: '1',
          title: item.title || extractHostLabel(item.url) || item.url,
          url: item.url
        })
        const createdId = String(created?.id || '').trim()
        if (!createdId) {
          showNotice('转存书签失败，请重试', true)
          return null
        }
        const mutationOutcome = await runRemindersMutation((current) => {
          let changed = false
          const nextItems = current.items.map((entry) => {
            if (entry.id !== item.id || entry.bookmarkId === createdId) return entry
            changed = true
            return { ...entry, bookmarkId: createdId, updatedAt: Date.now() }
          })
          return {
            nextState: changed ? { ...current, items: nextItems, updatedAt: Date.now() } : current,
            changed,
            result: changed
          }
        })
        if (!mutationOutcome) return createdId
        showNotice('已转存为书签')
        return createdId
      } catch (error) {
        console.warn('[Curator] 提醒条目转存书签失败', error)
        showNotice(formatActionError('转存书签失败', error, '转存书签失败，请重试'), true)
        return null
      }
    },
    [resolveReminderLiveBookmarkId, runRemindersMutation, showNotice]
  )

  const handleOpenSnapshot = useCallback(
    (item: BookmarkReminderItem, triggerElement: HTMLElement | null) => {
      const liveBookmarkId = resolveReminderLiveBookmarkId(item)
      dispatchNewtabBookmarkSnapshotTarget({
        bookmarkId: liveBookmarkId,
        title: item.title,
        url: item.url,
        returnFocusElement: triggerElement,
        onPromoteBookmark: liveBookmarkId ? undefined : () => promoteReminderBookmark(item)
      })
    },
    [promoteReminderBookmark, resolveReminderLiveBookmarkId]
  )

  const handleClearCompleted = useCallback(async () => {
    const outcome = await runRemindersMutation((current) => {
      const nextState = clearCompletedBookmarkReminders(current, Date.now())
      return { nextState, changed: nextState !== current, result: nextState !== current }
    })
    if (outcome?.result) {
      showNotice('已清空已完成的提醒')
    }
  }, [runRemindersMutation, showNotice])

  const canMutate = hydrated && !loadError
  const visibleItems = activeTab === 'pending' ? pendingItems : doneItems
  const nowDateObj = useMemo(() => new Date(nowMs), [nowMs])
  const reminderPresets = useMemo(() => getBookmarkReminderPresets(nowDateObj), [nowDateObj])
  const customPreviewAt = timeChoice === 'custom' ? parseDateTimeLocalInput(customDateTime) : null
  const previewTimeLabel = timeChoice === 'custom'
    ? (customPreviewAt ? formatReminderRelativeLabel(customPreviewAt, nowDateObj) : '请选择有效时间')
    : formatReminderRelativeLabel(computeReminderPresetTimestamp(timeChoice, nowDateObj), nowDateObj)

  return (
    <NewtabGlassSurface
      as="section"
      tone="surface"
      id="newtab-reminders-module"
      aria-labelledby="newtab-reminders-heading"
      onContextMenu={stopModuleContextMenu}
      className="newtab-widget-card relative flex h-full w-full min-w-0 flex-col gap-2.5 overflow-hidden rounded-ds-lg border p-3.5 text-ds-text-primary"
    >
      <header
        data-widget-drag-handle="true"
        className="flex h-7 shrink-0 min-w-0 items-center justify-between gap-1.5"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon name="Clock" size={14} className="shrink-0 text-ds-text-secondary" aria-hidden="true" />
          <h2
            id="newtab-reminders-heading"
            className="m-0 truncate text-[13px] font-semibold leading-5 text-ds-text-primary"
          >
            定时回看
          </h2>
          {overdueCount > 0 ? (
            <Badge tone="danger" className="shrink-0 tabular-nums">
              {overdueCount} 已到期
            </Badge>
          ) : pendingItems.length > 0 ? (
            <Badge tone="neutral" className="shrink-0 tabular-nums">
              {pendingItems.length}
            </Badge>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <TabsRoot
            value={activeTab}
            onValueChange={(nextValue) => {
              if (nextValue === 'pending' || nextValue === 'done') {
                setActiveTab(nextValue)
              }
            }}
          >
            <TabsList
              aria-label="提醒状态筛选"
              className="inline-flex h-7 items-center gap-0.5 rounded-ds-sm border border-ds-border-subtle bg-ds-surface-1 p-0.5"
            >
              <TabsTab
                value="pending"
                className={cx(
                  'inline-flex h-6 cursor-pointer items-center rounded-ds-xs px-1.5 text-xs font-medium leading-none outline-none transition-colors duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]',
                  activeTab === 'pending'
                    ? 'bg-ds-accent-soft text-ds-accent-text'
                    : 'text-ds-text-secondary hover:bg-ds-hover hover:text-ds-text-primary'
                )}
              >
                待回看
              </TabsTab>
              <TabsTab
                value="done"
                className={cx(
                  'inline-flex h-6 cursor-pointer items-center rounded-ds-xs px-1.5 text-xs font-medium leading-none outline-none transition-colors duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]',
                  activeTab === 'done'
                    ? 'bg-ds-accent-soft text-ds-accent-text'
                    : 'text-ds-text-secondary hover:bg-ds-hover hover:text-ds-text-primary'
                )}
              >
                已完成
              </TabsTab>
            </TabsList>
          </TabsRoot>
          {activeTab === 'done' && doneItems.length > 0 && canMutate ? (
            <NewtabWidgetHeaderButton
              aria-label={`清空已完成提醒（${doneItems.length}）`}
              title="清空已完成"
              onClick={() => void handleClearCompleted()}
            >
              <Icon name="Trash2" size={13} aria-hidden="true" />
            </NewtabWidgetHeaderButton>
          ) : null}
          <Popover
            open={canMutate && composerOpen}
            onOpenChange={(nextOpen) => {
              if (nextOpen) {
                if (!canMutate) {
                  return
                }
                const openedNow = new Date()
                setNowMs(openedNow.getTime())
                setCustomDateTime(formatDateTimeLocalInput(computeReminderPresetTimestamp('tomorrow-morning', openedNow)))
                setComposerOpen(true)
              } else {
                setComposerOpen(false)
                resetComposer()
              }
            }}
            align="end"
            side={zone === 'footer' ? 'top' : 'bottom'}
            sideOffset={8}
            collisionPadding={12}
            keepMounted={false}
            showArrow={false}
            popupClassName="w-[min(340px,calc(100vw-2rem))] max-w-none gap-2 p-2.5"
            trigger={
              <NewtabWidgetHeaderButton
                ref={addToggleRef}
                id="newtab-reminders-add-toggle"
                disabled={!canMutate}
                active={canMutate && composerOpen}
                aria-expanded={canMutate && composerOpen}
                aria-label={composerOpen ? '收起新建提醒表单' : '新建书签回看提醒'}
                title={composerOpen ? '收起' : '新建提醒'}
              >
                <Icon name={composerOpen ? 'X' : 'Plus'} size={13} aria-hidden="true" />
              </NewtabWidgetHeaderButton>
            }
          >
            <form
              id="newtab-reminders-form"
              onSubmit={(event) => void handleSubmitReminder(event)}
              onKeyDown={handleComposerKeyDown}
              className="flex flex-col gap-2"
            >
              <div className="relative">
                <Input
                  id="newtab-reminders-bookmark-search"
                  type="text"
                  inputMode="search"
                  size="sm"
                  value={bookmarkQuery}
                  placeholder="搜索已有书签快速填入…"
                  aria-label="搜索已有书签快速填入"
                  onChange={(event) => setBookmarkQuery(event.currentTarget.value)}
                  className="h-7 border-ds-border bg-ds-surface-1 text-xs"
                  autoFocus
                />
                {bookmarks === undefined && bookmarksLoadError && !bookmarksErrorDismissed ? (
                  <div
                    role="alert"
                    className="absolute inset-x-0 top-full z-20 mt-1 flex items-center justify-between gap-2 rounded-ds-sm bg-ds-surface-3 px-2 py-2 text-xs text-ds-danger-text"
                  >
                    <span className="min-w-0 flex-1 break-words leading-snug">{bookmarksLoadError}</span>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        id="newtab-reminders-bookmark-retry"
                        type="button"
                        disabled={bookmarksLoading}
                        onClick={() => void loadFallbackBookmarks()}
                        className="inline-flex h-6 shrink-0 cursor-pointer items-center rounded-ds-xs px-2 text-xs font-medium text-ds-text-primary transition-colors duration-ds-fast hover:bg-ds-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:opacity-40"
                      >
                        重试
                      </button>
                      <button
                        id="newtab-reminders-bookmark-error-dismiss"
                        type="button"
                        aria-label="忽略书签列表加载错误"
                        onClick={() => setBookmarksErrorDismissed(true)}
                        className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-secondary transition-colors duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
                      >
                        <Icon name="X" size={12} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ) : matchedBookmarks.length > 0 ? (
                  <ul
                    role="listbox"
                    aria-label="匹配的书签候选"
                    className="m-0 mt-1 flex max-h-28 list-none flex-col gap-0.5 overflow-y-auto rounded-ds-sm border border-ds-border-subtle bg-ds-surface-1 p-1"
                  >
                    {matchedBookmarks.map((option) => (
                      <li key={option.id}>
                        <button
                          type="button"
                          onClick={() => handlePickBookmark(option)}
                          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-ds-xs px-2 py-1 text-left text-xs text-ds-text-primary hover:bg-ds-hover"
                        >
                          <span className="min-w-0 flex-1 truncate">{option.title}</span>
                          <span className="shrink-0 text-xs text-ds-text-muted">{option.host}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>

              <Input
                id="newtab-reminders-url"
                type="text"
                size="sm"
                value={draftUrl}
                maxLength={MAX_REMINDER_URL_LENGTH}
                placeholder="链接网址（如 https://example.com/article）"
                aria-label="提醒链接网址"
                onChange={(event) => {
                  setDraftUrl(event.currentTarget.value)
                  setDraftBookmarkId('')
                }}
                className="h-7 border-ds-border bg-ds-surface-1 text-xs"
              />

              <div className="grid grid-cols-2 gap-1.5">
                <Input
                  id="newtab-reminders-title"
                  type="text"
                  size="sm"
                  value={draftTitle}
                  maxLength={MAX_REMINDER_TITLE_LENGTH}
                  placeholder="标题（可选）"
                  aria-label="提醒标题"
                  onChange={(event) => setDraftTitle(event.currentTarget.value)}
                  className="h-7 border-ds-border bg-ds-surface-1 text-xs"
                />
                <Input
                  id="newtab-reminders-note"
                  type="text"
                  size="sm"
                  value={draftNote}
                  maxLength={MAX_REMINDER_NOTE_LENGTH}
                  placeholder="回看备注（可选）"
                  aria-label="回看备注"
                  onChange={(event) => setDraftNote(event.currentTarget.value)}
                  className="h-7 border-ds-border bg-ds-surface-1 text-xs"
                />
              </div>

              <div role="group" aria-label="快捷提醒时间" className="flex flex-wrap gap-1">
                {reminderPresets.map((preset) => {
                  const selected = timeChoice === preset.key
                  return (
                    <button
                      key={preset.key}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setTimeChoice(preset.key)}
                      className={cx(
                        'inline-flex h-[22px] cursor-pointer items-center rounded-full border px-2 text-xs leading-none tabular-nums transition-colors duration-ds-fast',
                        selected
                          ? 'border-ds-accent-line bg-ds-accent-soft font-medium text-ds-accent-text'
                          : 'border-ds-border-subtle bg-ds-surface-1 text-ds-text-secondary hover:border-ds-border-hover hover:text-ds-text-primary'
                      )}
                    >
                      {preset.label}
                    </button>
                  )
                })}
                <button
                  type="button"
                  aria-pressed={timeChoice === 'custom'}
                  onClick={() => setTimeChoice('custom')}
                  className={cx(
                    'inline-flex h-[22px] cursor-pointer items-center rounded-full border px-2 text-xs leading-none transition-colors duration-ds-fast',
                    timeChoice === 'custom'
                      ? 'border-ds-accent-line bg-ds-accent-soft font-medium text-ds-accent-text'
                      : 'border-ds-border-subtle bg-ds-surface-1 text-ds-text-secondary hover:border-ds-border-hover hover:text-ds-text-primary'
                  )}
                >
                  自定义
                </button>
              </div>

              {timeChoice === 'custom' ? (
                <Input
                  id="newtab-reminders-custom-time"
                  type="datetime-local"
                  size="sm"
                  value={customDateTime}
                  aria-label="自定义提醒日期与时间"
                  onChange={(event) => setCustomDateTime(event.currentTarget.value)}
                  className="h-7 border-ds-border bg-ds-surface-1 text-xs tabular-nums"
                />
              ) : null}

              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-xs tabular-nums text-ds-text-muted">预计：{previewTimeLabel}</span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button type="button" size="sm" variant="ghost" className="h-7 px-2.5 text-xs" onClick={() => { setComposerOpen(false); resetComposer() }}>取消</Button>
                  <Button type="submit" size="sm" variant="primary" disabled={!canMutate || !draftUrl.trim()} className="h-7 px-2.5 text-xs">设定提醒</Button>
                </div>
              </div>
            </form>
          </Popover>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
          {!hydrated && !loadError ? (
            <div className="flex h-full min-h-[76px] items-center justify-center py-4 text-xs text-ds-text-muted">
              正在加载提醒…
            </div>
          ) : loadError ? (
            <div
              role="alert"
              className="flex h-full min-h-[76px] flex-col items-center justify-center gap-2 px-4 py-4 text-center"
            >
              <span className="text-xs leading-relaxed text-ds-danger-text">{loadError}</span>
              <Button
                id="newtab-reminders-retry-load"
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => void reloadFromStorage()}
                className="h-8 px-3 text-xs"
              >
                重试
              </Button>
            </div>
          ) : visibleItems.length === 0 ? (
            <div className="flex h-full min-h-[76px] items-center justify-center">
              <EmptyState
                size="card"
                icon={activeTab === 'pending' ? 'Clock' : 'CheckCircle2'}
                title={activeTab === 'pending' ? '暂无待回看书签提醒' : '还没有已完成的回看提醒'}
              />
            </div>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
              {visibleItems.map((item) => (
                <ReminderRow
                  key={item.id}
                  item={item}
                  nowMs={nowMs}
                  nowDate={nowDateObj}
                  hostLabel={extractHostLabel(item.url)}
                  openInNewTab={openInNewTab}
                  onRecordOpen={onRecordOpen}
                  onOpenSnapshot={handleOpenSnapshot}
                  onSnooze={(target, mode) => { void handleSnoozeItem(target, mode) }}
                  onComplete={(target) => { void handleCompleteItem(target) }}
                  onDelete={(target) => { void handleDeleteItem(target) }}
                />
              ))}
            </ul>
          )}
        </div>

      <NewtabWidgetToastOverlay
        message={noticeText}
        tone={noticeIsError ? 'error' : 'info'}
        onDismiss={() => setNoticeText('')}
      />
    </NewtabGlassSurface>
  )
}
