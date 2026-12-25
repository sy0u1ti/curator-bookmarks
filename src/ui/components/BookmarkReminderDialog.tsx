import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  BOOKMARK_REMINDER_PRESETS,
  MAX_REMINDER_ID_LENGTH,
  MAX_REMINDER_NOTE_LENGTH,
  cancelExactOwnedPendingReminder,
  cleanReminderText,
  computeReminderPresetTimestamp,
  findOwnedPendingReminder,
  formatReminderRelativeLabel,
  getBookmarkReminderPresets,
  loadBookmarkRemindersState,
  mutateBookmarkRemindersState,
  normalizeSafeReminderUrl,
  upsertBookmarkReminder,
  type BookmarkReminderItem,
  type ReminderPresetKey
} from '../../shared/bookmark-reminders'
import { formatActionError } from '../../shared/error-utils'
import { Button } from '../base/Button'
import { CloseButton } from '../base/CloseButton'
import {
  DialogBackdrop,
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPanel,
  DialogTitle
} from '../base/Dialog'
import { Input } from '../base/Input'
import { StableLabel, StatusMessage } from '../base/StatusMessage'
import { useHasSurfaceMaterial } from '../base/SurfaceMaterial'
import { cx } from '../base/utils'
import { Icon } from '../icons/Icon'
import { MotionDisclosure } from '../motion/MotionDisclosure'
import { RollingNumber } from '../motion/RollingNumber'
import { useCardDialogTransition } from '../motion/useCardDialogTransition'
import { useSlidingPillIndicator } from '../motion/useSlidingPillIndicator'

const DIALOG_CLOSE_BUTTON = '关闭'
const DIALOG_CLOSE_ARIA = '关闭回看提醒对话框'
const DIALOG_CANCEL_REMINDER_BUTTON = '取消提醒'
const DIALOG_CANCEL_REMINDER_BUSY = '正在取消…'
const CANCEL_REMINDER_SUCCESS_SHORT = '已取消该书签的回看提醒。'
const CANCEL_REMINDER_FAILED = '取消回看提醒失败，请稍后重试。'
const MANAGE_ALL_LINK = '管理全部提醒'
const MANAGE_ALL_LINK_ARIA = '打开集中回看提醒管理列表'
const MANAGE_ALL_OPEN_FAILED =
  '无法打开提醒管理页面，请稍后重试，或手动打开新标签页查看全部提醒。'

export interface BookmarkReminderDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  bookmarkId?: string
  sourceElement?: HTMLElement | null
  title: string
  url: string
  compact?: boolean
  portalContainer?: HTMLElement | null
  onMountedChange?: (mounted: boolean) => void
  onScheduled?: (item: BookmarkReminderItem, updatedExisting: boolean) => void
  onCancelled?: (item: BookmarkReminderItem) => void
  onManageAll?: () => void
}

type DialogTimeChoice = ReminderPresetKey | 'custom'

function formatDateTimeLocalValue(epochMs: number): string {
  const date = new Date(epochMs)
  const pad2 = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

function parseDateTimeLocalValue(rawValue: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(rawValue.trim())
  if (!match) {
    return null
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hours = Number(match[4])
  const minutes = Number(match[5])
  const parsed = new Date(year, month - 1, day, hours, minutes, 0, 0)
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day ||
    parsed.getHours() !== hours ||
    parsed.getMinutes() !== minutes
  ) {
    return null
  }
  return parsed.getTime()
}

function extractHost(rawUrl: string): string {
  const safe = normalizeSafeReminderUrl(rawUrl)
  return safe ? new URL(safe).hostname.replace(/^www\./i, '') : rawUrl
}

export function BookmarkReminderDialog({
  open,
  onOpenChange,
  bookmarkId,
  sourceElement = null,
  title,
  url,
  compact = false,
  portalContainer,
  onMountedChange,
  onScheduled,
  onCancelled,
  onManageAll
}: BookmarkReminderDialogProps) {
  const panelRef = useRef<HTMLDivElement | null>(null)
  const titleRef = useRef<HTMLHeadingElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const presetGroupRef = useRef<HTMLDivElement | null>(null)
  const retainedRef = useRef({ bookmarkId, title, url })
  if (open) {
    retainedRef.current = { bookmarkId, title, url }
  }
  const displayBookmarkId = open ? bookmarkId : retainedRef.current.bookmarkId
  const displayTitle = open ? title : retainedRef.current.title
  const displayUrl = open ? url : retainedRef.current.url
  const safeUrl = normalizeSafeReminderUrl(displayUrl)
  const resolvedTitle = displayTitle.trim() || extractHost(displayUrl)

  const [nowMs, setNowMs] = useState(() => Date.now())
  const [timeChoice, setTimeChoice] = useState<DialogTimeChoice>('tonight')
  const [customDateTime, setCustomDateTime] = useState(() =>
    formatDateTimeLocalValue(computeReminderPresetTimestamp('tomorrow-morning'))
  )
  const [note, setNote] = useState('')
  const [editingExisting, setEditingExisting] = useState(false)
  const [existingReminderId, setExistingReminderId] = useState<string | null>(null)
  const [openedReminderBookmarkId, setOpenedReminderBookmarkId] = useState('')
  const [pendingCount, setPendingCount] = useState(0)
  const hasSurfaceMaterial = useHasSurfaceMaterial()
  const [saving, setSaving] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [openingManageAll, setOpeningManageAll] = useState(false)
  const [errorText, setErrorText] = useState('')
  const [statusText, setStatusText] = useState('')
  const userEditedRef = useRef(false)
  const dialogSessionRef = useRef(0)
  const busy = saving || cancelling || openingManageAll

  const syncFormToExistingReminder = useCallback((existing: BookmarkReminderItem) => {
    const nowDate = new Date()
    const matchedPreset = BOOKMARK_REMINDER_PRESETS.find(
      (preset) => Math.abs(computeReminderPresetTimestamp(preset.key, nowDate) - existing.remindAt) <= 60_000
    )
    if (matchedPreset) {
      setTimeChoice(matchedPreset.key)
    } else {
      setTimeChoice('custom')
      setCustomDateTime(formatDateTimeLocalValue(existing.remindAt))
    }
    setNote(existing.note || '')
  }, [])

  useEffect(() => {
    if (!open) {
      return
    }
    onMountedChange?.(true)
    return () => {
      onMountedChange?.(false)
    }
  }, [open, onMountedChange])

  useEffect(() => {
    if (!open) {
      return
    }
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [open])

  useEffect(() => {
    dialogSessionRef.current += 1
    if (!open) {
      return
    }
    const session = dialogSessionRef.current
    const openedNow = new Date()
    setNowMs(openedNow.getTime())
    userEditedRef.current = false
    setTimeChoice('tonight')
    setCustomDateTime(formatDateTimeLocalValue(computeReminderPresetTimestamp('tomorrow-morning', openedNow)))
    setNote('')
    setEditingExisting(false)
    setExistingReminderId(null)
    setOpenedReminderBookmarkId('')
    setErrorText('')
    setStatusText('')
    setSaving(false)
    setCancelling(false)
    setOpeningManageAll(false)

    void loadBookmarkRemindersState()
      .then((remindersState) => {
        if (dialogSessionRef.current !== session) {
          return
        }
        setPendingCount(remindersState.items.filter((item) => item.status === 'pending').length)
        if (!safeUrl) {
          return
        }
        const existing = findOwnedPendingReminder(remindersState.items, {
          bookmarkId: displayBookmarkId,
          url: safeUrl
        })
        if (!existing) {
          setEditingExisting(false)
          setExistingReminderId(null)
          setOpenedReminderBookmarkId('')
          return
        }
        setEditingExisting(true)
        setExistingReminderId(existing.id)
        setOpenedReminderBookmarkId(cleanReminderText(existing.bookmarkId, MAX_REMINDER_ID_LENGTH))
        if (userEditedRef.current) {
          return
        }
        syncFormToExistingReminder(existing)
      })
      .catch((error) => {
        console.warn('[Curator] 读取已有书签提醒失败', error)
        if (dialogSessionRef.current === session && !userEditedRef.current) {
          setErrorText(
            formatActionError('读取已有提醒失败', error, '读取已有提醒失败，保存时可能会覆盖已有计划。')
          )
        }
      })

    return () => {
      dialogSessionRef.current += 1
    }
  }, [open, displayBookmarkId, safeUrl, syncFormToExistingReminder])

  const handleCancelReminder = useCallback(async () => {
    if (busy || !existingReminderId) {
      return
    }
    const session = dialogSessionRef.current
    setCancelling(true)
    setErrorText('')
    setStatusText('')
    const targetReminderId = existingReminderId
    const targetOpenedBookmarkId = openedReminderBookmarkId
    try {
      const outcome = await mutateBookmarkRemindersState((current) => {
        const cancellation = cancelExactOwnedPendingReminder(
          current,
          {
            reminderId: targetReminderId,
            bookmarkId: displayBookmarkId,
            openedBookmarkId: targetOpenedBookmarkId,
            url: safeUrl
          },
          Date.now()
        )
        return {
          nextState: cancellation.nextState,
          changed: cancellation.changed,
          result: cancellation.removed
        }
      })
      if (dialogSessionRef.current !== session) {
        return
      }
      const nextPendingCount = outcome.state.items.filter((item) => item.status === 'pending').length
      setPendingCount(nextPendingCount)
      if (!outcome.result) {
        const latestOwned = safeUrl
          ? findOwnedPendingReminder(outcome.state.items, {
              bookmarkId: displayBookmarkId,
              url: safeUrl
            })
          : null
        setExistingReminderId(latestOwned?.id ?? null)
        setOpenedReminderBookmarkId(cleanReminderText(latestOwned?.bookmarkId, MAX_REMINDER_ID_LENGTH))
        setEditingExisting(Boolean(latestOwned))
        if (latestOwned && !userEditedRef.current) {
          syncFormToExistingReminder(latestOwned)
        }
        setErrorText(CANCEL_REMINDER_FAILED)
        setCancelling(false)
        return
      }
      setExistingReminderId(null)
      setOpenedReminderBookmarkId('')
      setEditingExisting(false)
      setStatusText(CANCEL_REMINDER_SUCCESS_SHORT)
      setCancelling(false)
      onCancelled?.(outcome.result)
    } catch (error) {
      console.warn('[Curator] 取消书签提醒失败', error)
      if (dialogSessionRef.current !== session) {
        return
      }
      setErrorText(CANCEL_REMINDER_FAILED)
      setCancelling(false)
    }
  }, [
    busy,
    displayBookmarkId,
    existingReminderId,
    onCancelled,
    openedReminderBookmarkId,
    safeUrl,
    syncFormToExistingReminder
  ])

  const handleManageAll = useCallback(async () => {
    if (busy) {
      return
    }
    setErrorText('')
    setStatusText('')
    if (onManageAll) {
      onManageAll()
      return
    }
    const targetUrl =
      typeof chrome !== 'undefined' && typeof chrome.runtime?.getURL === 'function'
        ? chrome.runtime.getURL('src/newtab/newtab.html#reminders')
        : ''
    if (!targetUrl || typeof chrome === 'undefined' || typeof chrome.tabs?.create !== 'function') {
      console.error('[Curator] 打开集中回看提醒管理列表失败：chrome.tabs.create 不可用')
      setErrorText(MANAGE_ALL_OPEN_FAILED)
      return
    }
    const session = dialogSessionRef.current
    setOpeningManageAll(true)
    try {
      await chrome.tabs.create({ url: targetUrl })
      if (dialogSessionRef.current !== session) {
        return
      }
      setOpeningManageAll(false)
      onOpenChange(false)
    } catch (error) {
      console.error('[Curator] 打开集中回看提醒管理列表失败', error)
      if (dialogSessionRef.current !== session) {
        return
      }
      setErrorText(MANAGE_ALL_OPEN_FAILED)
      setOpeningManageAll(false)
    }
  }, [busy, onManageAll, onOpenChange])

  const handleSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      if (busy) {
        return
      }
      if (!safeUrl) {
        setErrorText('仅支持公开的 http/https 链接（不含账号密码）。')
        return
      }
      const nowDate = new Date()
      const remindAt =
        timeChoice === 'custom'
          ? parseDateTimeLocalValue(customDateTime)
          : computeReminderPresetTimestamp(timeChoice, nowDate)

      if (remindAt === null) {
        setErrorText('请选择有效的提醒时间。')
        return
      }
      if (timeChoice === 'custom' && remindAt <= nowDate.getTime()) {
        setErrorText('自定义提醒时间需要晚于当前时间。')
        return
      }

      const session = dialogSessionRef.current
      setSaving(true)
      setErrorText('')
      setStatusText('')
      try {
        const outcome = await mutateBookmarkRemindersState((current) => {
          const mutation = upsertBookmarkReminder(
            current,
            {
              url: safeUrl,
              title: resolvedTitle,
              bookmarkId: displayBookmarkId || undefined,
              note,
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
        if (dialogSessionRef.current !== session) {
          return
        }
        const mutationResult = outcome.result
        if ('error' in mutationResult) {
          setErrorText(mutationResult.error)
          setSaving(false)
          return
        }
        setPendingCount(outcome.state.items.filter((item) => item.status === 'pending').length)
        setSaving(false)
        onScheduled?.(mutationResult.item, mutationResult.updatedExisting)
        onOpenChange(false)
      } catch (error) {
        console.warn('[Curator] 保存书签提醒失败', error)
        if (dialogSessionRef.current !== session) {
          return
        }
        setErrorText(formatActionError('保存提醒失败', error, '保存提醒失败，请稍后重试。'))
        setSaving(false)
      }
    },
    [busy, customDateTime, displayBookmarkId, note, onOpenChange, onScheduled, resolvedTitle, safeUrl, timeChoice]
  )

  const resolvedPortalContainer =
    portalContainer ??
    (compact && typeof document !== 'undefined'
      ? (document.getElementById('popup-root') ?? undefined)
      : undefined)

  const nowDate = useMemo(() => new Date(nowMs), [nowMs])
  const reminderPresets = useMemo(() => getBookmarkReminderPresets(nowDate), [nowDate])

  useCardDialogTransition({
    open,
    bookmarkId: displayBookmarkId ?? '',
    sourceElement,
    panelRef,
    titleRef,
    bodyRef
  })

  const presetPill = useSlidingPillIndicator(presetGroupRef, open ? timeChoice : null, {
    activeSelector: '[aria-pressed="true"]',
    layoutKey: `${open ? 1 : 0}:${reminderPresets.length}`
  })

  const previewTimeLabel = (() => {
    if (timeChoice === 'custom') {
      const parsed = parseDateTimeLocalValue(customDateTime)
      return parsed ? formatReminderRelativeLabel(parsed, nowDate) : '请选择有效日期和时间'
    }
    return formatReminderRelativeLabel(computeReminderPresetTimestamp(timeChoice, nowDate), nowDate)
  })()

  return (
    <DialogOverlay
      open={open}
      onOpenChange={(nextOpen) => {
        if (!busy) {
          onOpenChange(nextOpen)
        }
      }}
      modal
      keepMounted={false}
      portalContainer={resolvedPortalContainer}
      className="fixed inset-0 z-[10100] flex items-center justify-center"
    >
      <DialogBackdrop className="absolute inset-0 bg-ds-overlay" />
      <DialogPanel
        id="bookmark-reminder-dialog"
        ref={panelRef}
        className={cx(
          'relative z-10 flex max-h-[calc(100%_-_24px)] w-full flex-col overflow-hidden rounded-ds-modal ds-inset-card text-ds-text-primary outline-none',
          hasSurfaceMaterial ? 'border shadow-ds-dialog' : 'ds-modal-surface',
          compact
            ? 'max-w-[min(336px,calc(100%_-_24px))]'
            : 'max-w-[min(380px,calc(100%_-_24px))]'
        )}
      >
        <DialogHeader className="flex shrink-0 items-center justify-between gap-2 pb-3">
          <div className="flex min-w-0 items-center gap-1.5">
            <Icon name="Clock" size={16} className="shrink-0 text-ds-text-secondary" aria-hidden="true" />
            <DialogTitle
              ref={titleRef}
              as="h2"
              className="m-0 min-w-0 truncate text-base font-semibold leading-snug text-ds-text-primary"
            >
              定时回看提醒
            </DialogTitle>
          </div>
          <CloseButton
            label={DIALOG_CLOSE_ARIA}
            variant="ghost"
            size="icon-sm"
            iconSize={16}
            disabled={busy}
            onClick={() => onOpenChange(false)}
          />
        </DialogHeader>

        <form
          onSubmit={(event) => void handleSubmit(event)}
          className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden"
        >
          <DialogBody ref={bodyRef} className="ds-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain">
            <div className="min-w-0 px-0.5">
              <p className="m-0 truncate text-sm font-medium leading-5 text-ds-text-primary" title={resolvedTitle}>
                {resolvedTitle}
              </p>
              <p className="mb-0 mt-0.5 truncate text-xs leading-4 text-ds-text-muted" title={displayUrl}>
                {extractHost(displayUrl)}
              </p>
            </div>

            {!safeUrl ? (
              <div
                role="alert"
                className="rounded-ds-sm border border-ds-danger/35 bg-ds-danger-soft px-3 py-2.5 text-xs text-ds-danger-text"
              >
                仅支持公开的 http/https 链接设置定时回看提醒。
              </div>
            ) : (
              <>
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-ds-text-secondary">提醒时间</span>
                  <div ref={presetGroupRef} role="group" aria-label="快捷提醒时间" className="relative isolate flex flex-wrap gap-1.5">
                    {presetPill.visible ? (
                      <span
                        ref={presetPill.pillRef}
                        aria-hidden="true"
                        data-reminder-preset-pill="true"
                        className="pointer-events-none absolute top-0 left-0 z-0 rounded-full border border-ds-accent-line bg-ds-accent-soft"
                        style={presetPill.pillStyle}
                      />
                    ) : null}
                    {reminderPresets.map((preset) => {
                      const selected = timeChoice === preset.key
                      return (
                        <button
                          key={preset.key}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => {
                            userEditedRef.current = true
                            setErrorText('')
                            setStatusText('')
                            setTimeChoice(preset.key)
                          }}
                          className={cx(
                            'relative z-[1] inline-flex h-7 cursor-pointer items-center rounded-full border px-2.5 text-xs font-medium transition-colors',
                            selected
                              ? cx('text-ds-accent-text', presetPill.visible ? 'border-transparent bg-transparent' : 'border-ds-accent-line bg-ds-accent-soft')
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
                      onClick={() => {
                        userEditedRef.current = true
                        setErrorText('')
                        setStatusText('')
                        setTimeChoice('custom')
                      }}
                      className={cx(
                        'relative z-[1] inline-flex h-7 cursor-pointer items-center rounded-full border px-2.5 text-xs font-medium transition-colors',
                        timeChoice === 'custom'
                          ? cx('text-ds-accent-text', presetPill.visible ? 'border-transparent bg-transparent' : 'border-ds-accent-line bg-ds-accent-soft')
                          : 'border-ds-border-subtle bg-ds-surface-1 text-ds-text-secondary hover:border-ds-border-hover hover:text-ds-text-primary'
                      )}
                    >
                      自定义
                    </button>
                  </div>
                </div>

                <MotionDisclosure open={timeChoice === 'custom'}>
                  <Input
                    id="bookmark-reminder-custom-time"
                    type="datetime-local"
                    size="sm"
                    value={customDateTime}
                    aria-label="自定义提醒日期与时间"
                    onChange={(event) => {
                      userEditedRef.current = true
                      setErrorText('')
                      setStatusText('')
                      setCustomDateTime(event.currentTarget.value)
                    }}
                    className="text-xs"
                  />
                </MotionDisclosure>

                <div className="flex flex-col gap-1">
                  <label
                    htmlFor="bookmark-reminder-note-input"
                    className="text-xs font-medium text-ds-text-secondary"
                  >
                    回看备注（可选）
                  </label>
                  <Input
                    id="bookmark-reminder-note-input"
                    type="text"
                    size="sm"
                    value={note}
                    maxLength={MAX_REMINDER_NOTE_LENGTH}
                    placeholder="例如：周五前提交报名、仔细看第三节…"
                    onChange={(event) => {
                      userEditedRef.current = true
                      setStatusText('')
                      setNote(event.currentTarget.value)
                    }}
                    className="text-xs"
                  />
                </div>
              </>
            )}

            <div className="flex items-center justify-start pt-0.5">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-reminder-manage-all="true"
                aria-label={MANAGE_ALL_LINK_ARIA}
                disabled={busy}
                onClick={() => void handleManageAll()}
                className="-ml-2 h-7 px-2 text-xs text-ds-text-secondary hover:text-ds-text-primary"
              >
                <Icon name="Bell" size={13} aria-hidden="true" />
                <span className="inline-flex items-center tabular-nums">
                  <span>{MANAGE_ALL_LINK}</span>
                  <span
                    data-reminder-manage-count="true"
                    aria-hidden={pendingCount <= 0}
                    className={cx(
                      'inline-flex items-center transition-[opacity,visibility] [transition-behavior:allow-discrete] duration-ds-fast ease-ds-standard motion-reduce:transition-none',
                      pendingCount > 0 ? 'opacity-100' : 'invisible opacity-0'
                    )}
                  >
                    <span>（</span>
                    <RollingNumber text={pendingCount} />
                    <span>）</span>
                  </span>
                </span>
              </Button>
            </div>
          </DialogBody>

          <DialogFooter className="flex shrink-0 flex-col gap-3">
            <StatusMessage
              data-reminder-dialog-status="true"
              tone={errorText ? 'error' : statusText ? 'success' : 'neutral'}
              reserve={[
                CANCEL_REMINDER_SUCCESS_SHORT,
                CANCEL_REMINDER_FAILED,
                MANAGE_ALL_OPEN_FAILED,
                '预计提醒：明天 09:00'
              ]}
              className={cx(
                'm-0 text-xs leading-[18px] tabular-nums [overflow-wrap:anywhere]',
                errorText
                  ? 'text-ds-danger-text'
                  : statusText
                    ? 'text-ds-success-text'
                    : 'text-ds-text-muted'
              )}
            >
              {errorText || statusText || (safeUrl ? `预计提醒：${previewTimeLabel}` : '')}
            </StatusMessage>
            <div className="flex items-center justify-between gap-2">
              <div
                aria-hidden={!existingReminderId}
                className={cx(
                  'flex items-center transition-[opacity,visibility] [transition-behavior:allow-discrete] duration-ds-fast ease-ds-standard motion-reduce:transition-none',
                  existingReminderId ? 'opacity-100' : 'invisible opacity-0 pointer-events-none'
                )}
              >
                <Button
                  type="button"
                  size="sm"
                  variant="danger"
                  data-reminder-cancel-action="true"
                  aria-label={`取消「${resolvedTitle}」的回看提醒`}
                  aria-hidden={!existingReminderId}
                  tabIndex={existingReminderId ? undefined : -1}
                  disabled={busy || !existingReminderId}
                  onClick={() => void handleCancelReminder()}
                >
                  <StableLabel
                    text={cancelling ? DIALOG_CANCEL_REMINDER_BUSY : DIALOG_CANCEL_REMINDER_BUTTON}
                    reserve={[DIALOG_CANCEL_REMINDER_BUTTON, DIALOG_CANCEL_REMINDER_BUSY]}
                  />
                </Button>
              </div>
              <div className="flex items-center justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  data-reminder-close-action="true"
                  disabled={busy}
                  onClick={() => onOpenChange(false)}
                >
                  {DIALOG_CLOSE_BUTTON}
                </Button>
                <Button type="submit" size="sm" variant="primary" disabled={!safeUrl || busy}>
                  <StableLabel
                    text={saving ? '正在保存…' : editingExisting ? '更新提醒' : '设定提醒'}
                    reserve={['正在保存…', '更新提醒', '设定提醒']}
                  />
                </Button>
              </div>
            </div>
          </DialogFooter>
        </form>
      </DialogPanel>
    </DialogOverlay>
  )
}
