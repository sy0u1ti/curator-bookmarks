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
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { writeClipboardText } from '../../shared/clipboard'
import {
  MAX_CUSTOM_NEWTAB_QUOTES,
  NEWTAB_QUOTE_CATEGORIES,
  NEWTAB_QUOTE_STORAGE_KEY,
  addCustomNewtabQuote,
  createDefaultNewtabQuoteState,
  formatQuoteLocalDateKey,
  loadNewtabQuoteState,
  mutateNewtabQuoteState,
  normalizeNewtabQuoteState,
  pickNextShuffledQuote,
  removeCustomNewtabQuote,
  resolveActiveNewtabQuote,
  setNewtabQuoteCategory,
  togglePinNewtabQuote,
  type NewtabQuoteCategory,
  type NewtabQuoteState
} from '../newtab-quote'
import { usePageVisibleInterval } from '../usePageVisibleInterval'
import { NewtabGlassSurface } from './NewtabGlassSurface'
import { useNewtabWidgetZone } from '../newtab-widget-layout'
import { NewtabWidgetHeaderButton } from './NewtabWidgetHeaderButton'
import { NewtabWidgetToastOverlay } from './NewtabWidgetToastOverlay'
import { stopModuleContextMenu } from './widgets/types'

const MINUTE_MS = 60 * 1000
const NOTICE_DURATION_MS = 3000
const COPIED_DURATION_MS = 1600

const ACTION_ICON_CLASS =
  'inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-muted transition-[background-color,color,opacity] duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]'

const FOOTER_ACTION_ICON_CLASS =
  'inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full bg-transparent text-ds-text-secondary/85 transition-[background-color,color,opacity] duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]'

export function NewtabQuoteModule() {
  const widgetZone = useNewtabWidgetZone()
  const [quoteState, setQuoteState] = useState<NewtabQuoteState>(() => createDefaultNewtabQuoteState(0))
  const [todayDate, setTodayDate] = useState<Date>(() => new Date())
  const [manageOpen, setManageOpen] = useState(false)
  const [draftText, setDraftText] = useState('')
  const [draftAuthor, setDraftAuthor] = useState('')
  const [copied, setCopied] = useState(false)
  const [statusNotice, setStatusNotice] = useState('')
  const [statusError, setStatusError] = useState('')

  const mountedRef = useRef(true)
  const noticeTimerRef = useRef<number | null>(null)
  const copiedTimerRef = useRef<number | null>(null)
  const inFlightWritesRef = useRef(0)
  const missedExternalSyncRef = useRef(false)

  const showNotice = useCallback((message: string, isError = false) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = null
    }
    if (isError) {
      setStatusError(message)
      setStatusNotice('')
    } else {
      setStatusError('')
      setStatusNotice(message)
    }
    if (message) {
      noticeTimerRef.current = window.setTimeout(() => {
        if (!mountedRef.current) {
          return
        }
        setStatusNotice('')
        setStatusError('')
        noticeTimerRef.current = null
      }, NOTICE_DURATION_MS)
    }
  }, [])

  const reloadState = useCallback(async () => {
    try {
      const loaded = await loadNewtabQuoteState()
      if (mountedRef.current) {
        setQuoteState(loaded)
      }
    } catch {
      if (mountedRef.current) {
        showNotice('读取语录设置失败', true)
      }
    }
  }, [showNotice])

  useEffect(() => {
    mountedRef.current = true
    void reloadState()
    return () => {
      mountedRef.current = false
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current)
      }
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
    }
  }, [reloadState])

  const refreshIfRolledOver = useCallback(() => {
    const now = new Date()
    setTodayDate((previous) =>
      formatQuoteLocalDateKey(previous) === formatQuoteLocalDateKey(now) ? previous : now
    )
  }, [])

  usePageVisibleInterval(refreshIfRolledOver, MINUTE_MS, {
    enabled: true,
    runOnVisible: true
  })

  useEffect(() => {
    window.addEventListener('focus', refreshIfRolledOver)
    return () => {
      window.removeEventListener('focus', refreshIfRolledOver)
    }
  }, [refreshIfRolledOver])

  useEffect(() => {
    const storageOnChanged = chrome?.storage?.onChanged
    if (!storageOnChanged || typeof storageOnChanged.addListener !== 'function') {
      return
    }
    const handleChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName !== 'local' || !(NEWTAB_QUOTE_STORAGE_KEY in changes)) {
        return
      }
      if (inFlightWritesRef.current > 0) {
        missedExternalSyncRef.current = true
        return
      }
      setQuoteState(normalizeNewtabQuoteState(changes[NEWTAB_QUOTE_STORAGE_KEY]?.newValue))
    }
    storageOnChanged.addListener(handleChanged)
    return () => {
      storageOnChanged.removeListener(handleChanged)
    }
  }, [])

  const runMutation = useCallback(
    async <TResult,>(
      updater: (current: NewtabQuoteState) => { nextState: NewtabQuoteState; result: TResult; changed?: boolean }
    ): Promise<{ state: NewtabQuoteState; result: TResult } | null> => {
      inFlightWritesRef.current += 1
      try {
        const outcome = await mutateNewtabQuoteState(updater)
        if (mountedRef.current) {
          setQuoteState(outcome.state)
        }
        return outcome
      } catch {
        if (mountedRef.current) {
          showNotice('保存语录设置失败', true)
        }
        return null
      } finally {
        inFlightWritesRef.current = Math.max(0, inFlightWritesRef.current - 1)
        if (inFlightWritesRef.current === 0 && missedExternalSyncRef.current && mountedRef.current) {
          missedExternalSyncRef.current = false
          void reloadState()
        }
      }
    },
    [reloadState, showNotice]
  )

  const activeEntry = useMemo(
    () => resolveActiveNewtabQuote(quoteState, todayDate),
    [quoteState, todayDate]
  )

  const handleShuffle = useCallback(async () => {
    const nowDate = new Date()
    if (formatQuoteLocalDateKey(nowDate) !== formatQuoteLocalDateKey(todayDate)) {
      setTodayDate(nowDate)
    }
    await runMutation((current) => ({
      nextState: pickNextShuffledQuote(current, activeEntry.quote.id, nowDate.getTime()),
      result: true,
      changed: true
    }))
  }, [activeEntry.quote.id, runMutation, todayDate])

  const handleTogglePin = useCallback(async () => {
    const wasPinned = activeEntry.isPinned
    const outcome = await runMutation((current) => ({
      nextState: togglePinNewtabQuote(current, activeEntry.quote.id),
      result: true,
      changed: true
    }))
    if (outcome) {
      showNotice(wasPinned ? '已取消固定，恢复每日切换' : '已固定当前语录')
    }
  }, [activeEntry.isPinned, activeEntry.quote.id, runMutation, showNotice])

  const handleCopyQuote = useCallback(async () => {
    const formatted = activeEntry.quote.author
      ? `「${activeEntry.quote.text}」 — ${activeEntry.quote.author}`
      : activeEntry.quote.text
    try {
      await writeClipboardText(formatted)
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
      }
      setCopied(true)
      copiedTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) {
          setCopied(false)
        }
        copiedTimerRef.current = null
      }, COPIED_DURATION_MS)
      showNotice('已复制语录到剪贴板')
    } catch {
      showNotice('复制失败，请手动选中复制', true)
    }
  }, [activeEntry.quote.author, activeEntry.quote.text, showNotice])

  const handleSelectCategory = useCallback(
    async (category: NewtabQuoteCategory) => {
      await runMutation((current) => ({
        nextState: setNewtabQuoteCategory(current, category),
        result: true,
        changed: current.category !== category
      }))
    },
    [runMutation]
  )

  const handleAddCustom = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      const outcome = await runMutation((current) => {
        const added = addCustomNewtabQuote(current, { text: draftText, author: draftAuthor })
        if (!added.ok) {
          return { nextState: current, result: added, changed: false }
        }
        return { nextState: added.state, result: added, changed: true }
      })
      if (!outcome) {
        return
      }
      if ('error' in outcome.result) {
        showNotice(outcome.result.error, true)
        return
      }
      setDraftText('')
      setDraftAuthor('')
      showNotice('已添加并固定你的座右铭')
    },
    [draftAuthor, draftText, runMutation, showNotice]
  )

  const handleRemoveCustom = useCallback(
    async (quoteId: string) => {
      const outcome = await runMutation((current) => ({
        nextState: removeCustomNewtabQuote(current, quoteId),
        result: true,
        changed: true
      }))
      if (outcome) {
        showNotice('已移除该条个人语录')
      }
    },
    [runMutation, showNotice]
  )

  const handleInputKeyDown = useCallback((event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      return
    }
    if (event.key === 'Escape') {
      event.stopPropagation()
      setManageOpen(false)
    }
  }, [])

  const managePopoverContent = (
    <div className="flex max-h-[280px] flex-col gap-2">
      <div className="flex shrink-0 flex-wrap items-center gap-1" role="group" aria-label="语录主题分类">
        {NEWTAB_QUOTE_CATEGORIES.map((category) => (
          <Button
            key={category.id}
            type="button"
            unstyled
            aria-pressed={quoteState.category === category.id}
            onClick={() => void handleSelectCategory(category.id)}
            className={cx(
              'inline-flex h-6 cursor-pointer items-center rounded-full px-2.5 text-xs font-medium transition-colors duration-ds-fast',
              quoteState.category === category.id
                ? 'bg-ds-accent-soft text-ds-accent-text'
                : 'text-ds-text-muted hover:bg-ds-hover hover:text-ds-text-secondary'
            )}
          >
            {category.label}
          </Button>
        ))}
      </div>

      <form onSubmit={(event) => void handleAddCustom(event)} className="flex shrink-0 flex-col gap-1.5">
        <Input
          id="newtab-quote-custom-text"
          type="text"
          value={draftText}
          onChange={(event) => setDraftText(event.target.value)}
          onKeyDown={handleInputKeyDown}
          placeholder="写下你的个人座右铭或今日提醒…"
          aria-label="自定义语录内容"
          className="h-8 text-xs"
          autoFocus
        />
        <div className="flex min-w-0 items-center gap-1.5">
          <Input
            id="newtab-quote-custom-author"
            type="text"
            value={draftAuthor}
            onChange={(event) => setDraftAuthor(event.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder="出处或署名（可选）"
            aria-label="自定义语录署名（可选）"
            className="h-7 flex-1 text-xs"
          />
          <Button
            id="newtab-quote-custom-submit"
            type="submit"
            size="sm"
            variant="primary"
            disabled={!draftText.trim() || quoteState.customQuotes.length >= MAX_CUSTOM_NEWTAB_QUOTES}
            className="h-7 shrink-0 px-2.5 text-xs"
          >
            添加
          </Button>
        </div>
      </form>

      {quoteState.customQuotes.length > 0 ? (
        <ul className="m-0 flex min-h-0 flex-1 list-none flex-col gap-1 overflow-y-auto border-t border-ds-border-subtle pt-2 p-0">
          {quoteState.customQuotes.map((record) => (
            <li
              key={record.id}
              className="flex min-w-0 items-center justify-between gap-2 rounded-ds-sm bg-ds-surface-1 px-2 py-1 text-xs"
            >
              <span className="min-w-0 truncate text-ds-text-secondary">{record.text}</span>
              <Button
                type="button"
                unstyled
                aria-label={`删除个人语录：${record.text}`}
                onClick={() => void handleRemoveCustom(record.id)}
                className={cx(ACTION_ICON_CLASS, 'h-5 w-5 hover:text-ds-danger-text')}
              >
                <Icon name="Trash2" size={11} aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )

  return (
    <NewtabGlassSurface
      as="section"
      tone="surface"
      id="newtab-quote-module"
      aria-labelledby="newtab-quote-heading"
      onContextMenu={stopModuleContextMenu}
      className="newtab-widget-card relative flex h-full w-full min-w-0 flex-col gap-2.5 overflow-hidden rounded-ds-lg border p-3.5 text-ds-text-primary"
    >
      <header
        data-widget-drag-handle="true"
        className="flex h-7 shrink-0 min-w-0 items-center justify-between gap-2"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon name="Sparkles" size={14} className="shrink-0 text-ds-text-secondary" aria-hidden="true" />
          <h2
            id="newtab-quote-heading"
            className="m-0 truncate text-[13px] font-semibold leading-5 text-ds-text-primary"
          >
            每日一言
          </h2>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <NewtabWidgetHeaderButton
            id="newtab-quote-shuffle"
            aria-label="换一句语录"
            title="换一句"
            onClick={() => void handleShuffle()}
          >
            <Icon name="RefreshCw" size={13} aria-hidden="true" />
          </NewtabWidgetHeaderButton>
          <NewtabWidgetHeaderButton
            id="newtab-quote-pin"
            active={activeEntry.isPinned}
            aria-pressed={activeEntry.isPinned}
            aria-label={activeEntry.isPinned ? '取消固定当前语录' : '固定当前语录'}
            title={activeEntry.isPinned ? '取消固定' : '固定当前语录'}
            onClick={() => void handleTogglePin()}
          >
            <Icon name="Pin" size={13} aria-hidden="true" />
          </NewtabWidgetHeaderButton>
          <NewtabWidgetHeaderButton
            id="newtab-quote-copy"
            aria-label="复制当前语录"
            title={copied ? '已复制' : '复制语录'}
            onClick={() => void handleCopyQuote()}
          >
            <Icon
              name={copied ? 'Check' : 'Copy'}
              size={13}
              className={copied ? 'text-ds-success-text' : undefined}
              aria-hidden="true"
            />
          </NewtabWidgetHeaderButton>
          <Popover
            id="newtab-quote-manage-panel"
            open={manageOpen}
            onOpenChange={setManageOpen}
            align="end"
            side={widgetZone === 'footer' ? 'top' : 'bottom'}
            sideOffset={8}
            collisionPadding={12}
            keepMounted={false}
            showArrow={false}
            popupClassName="w-[min(320px,calc(100vw-2rem))] max-w-none gap-2 p-2.5"
            trigger={
              <NewtabWidgetHeaderButton
                id="newtab-quote-manage-toggle"
                active={manageOpen}
                aria-expanded={manageOpen}
                aria-label={manageOpen ? '收起语录管理' : '分类与自定义座右铭'}
                title={manageOpen ? '收起管理' : '分类与自定义'}
              >
                <Icon name={manageOpen ? 'X' : 'Pencil'} size={13} aria-hidden="true" />
              </NewtabWidgetHeaderButton>
            }
          >
            {managePopoverContent}
          </Popover>
        </div>
      </header>

      <figure className="m-0 flex min-h-0 flex-1 flex-col overflow-y-auto rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 px-3.5 py-2.5 [scrollbar-gutter:stable]">
        <div
          key={activeEntry.quote.id}
          className="my-auto flex flex-col gap-1.5"
        >
          <blockquote
            id="newtab-quote-text"
            className="m-0 text-sm font-medium leading-relaxed text-ds-text-primary [overflow-wrap:anywhere]"
          >
            “{activeEntry.quote.text}”
          </blockquote>
          {activeEntry.quote.author ? (
            <figcaption className="flex items-center justify-end text-xs text-ds-text-muted">
              — {activeEntry.quote.author}
            </figcaption>
          ) : null}
        </div>
      </figure>

      <NewtabWidgetToastOverlay
        message={statusError || statusNotice}
        tone={statusError ? 'error' : 'info'}
        onDismiss={() => {
          setStatusError('')
          setStatusNotice('')
        }}
      />
    </NewtabGlassSurface>
  )
}
