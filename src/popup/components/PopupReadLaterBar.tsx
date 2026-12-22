import { useScrollAreaRef } from '../../ui/base/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { getSnapshotFaviconSrc, isSafeSnapshotExternalUrl } from '../../shared/content-snapshot-reader'
import { closeTransientPopup } from '../../shared/extension-surfaces'
import { countReadLaterItems, type ReadLaterItem } from '../../shared/read-later'
import { extractDomain } from '../../shared/text'
import { Button } from '../../ui/base/Button'
import { SkeletonList } from '../../ui/base/SkeletonList'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { Tooltip } from '../../ui/base/Tooltip'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import { useListExit } from '../../ui/motion/useListExit'
import { useSlidingPillIndicator } from '../../ui/motion/useSlidingPillIndicator'
import { useTabSlideDirection } from '../../ui/motion/useTabSlideDirection'
import { popupActivities } from '../popup-activity-store'
import { refreshPopupBookmarks } from '../popup-controller'
import { usePopupLiveBookmarksSnapshot } from '../popup-live-bookmarks-store'
import { closePopupQuickTag } from '../popup-quick-tag-state'
import {
  buildLiveBookmarkCanonicalMap,
  clearCompletedPopupReadLaterItems,
  filterPopupReadLaterItems,
  isPopupReadLaterOpen,
  refreshPopupReadLaterStore,
  registerPopupReadLaterOpenHook,
  removePopupReadLaterItem,
  resolveReadLaterLiveBookmarkId,
  restorePopupReadLaterFocus,
  savePopupReadLaterItemAsBookmark,
  setPopupReadLaterOpen,
  togglePopupReadLaterItemDone,
  usePopupReadLaterOpen,
  usePopupReadLaterStore,
  usePopupReadLaterUnreadCount,
  type PopupReadLaterFilterMode
} from '../popup-read-later-state'
import { setPopupSyncOpen } from '../popup-sync-state'

registerPopupReadLaterOpenHook(() => {
  setPopupSyncOpen(false)
  closePopupQuickTag()
})

const ROW_ACTION_BTN_CLASS = [
  'inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-ds-sm border-0 bg-transparent p-0 text-ds-text-secondary outline-none',
  'transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-hover hover:text-ds-text-primary',
  'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-45'
].join(' ')

const FILTER_TAB_CLASS = [
  'relative z-[1] inline-flex h-6 cursor-pointer items-center gap-1 rounded-ds-xs border-0 bg-transparent px-2 text-xs font-medium outline-none',
  'transition-colors duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]'
].join(' ')
const READ_LATER_TAB_ORDER: readonly PopupReadLaterFilterMode[] = ['unread', 'all']

const HERO_TRIGGER_OPEN_CLASS = 'bg-ds-accent-soft text-ds-accent-text hover:bg-ds-accent-soft hover:text-ds-accent-text'

function isVisibleElement(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected || el.closest('[hidden]')) return false
  const rect = el.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0 && el.getClientRects().length > 0
}

async function openReadLaterUrl(url: string): Promise<void> {
  if (!isSafeSnapshotExternalUrl(url)) {
    throw new Error('仅支持打开 http 或 https 链接。')
  }
  if (typeof chrome !== 'undefined' && typeof chrome.tabs?.create === 'function') {
    await chrome.tabs.create({ url })
    closeTransientPopup()
    return
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}

function ReadLaterFavicon({ url }: { url: string }) {
  const src = useMemo(() => getSnapshotFaviconSrc(url), [url])
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
  }, [src])

  if (!src || failed) {
    return <Icon name="Globe" size={14} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
  }
  return (
    <img
      src={src}
      alt=""
      width={16}
      height={16}
      className="block h-4 w-4 shrink-0 rounded-ds-xs object-contain"
      onError={() => setFailed(true)}
    />
  )
}

export function PopupReadLaterPill() {
  const unreadCount = usePopupReadLaterUnreadCount()
  const open = usePopupReadLaterOpen()

  if (unreadCount === 0 && !open) {
    return null
  }

  return (
    <button
      id="popup-read-later-toggle"
      type="button"
      aria-pressed={open}
      aria-label={open ? '返回书签列表' : `查看稍后阅读，共 ${unreadCount} 条待读`}
      title={open ? '返回书签列表' : `查看稍后阅读（${unreadCount} 条待读）`}
      onClick={() => setPopupReadLaterOpen(!open)}
      className={cx(
        'inline-flex h-6 min-h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2 text-xs font-medium leading-none outline-none transition-colors duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]',
        open
          ? 'border-ds-accent-line bg-ds-accent-soft text-ds-accent-text'
          : 'border-ds-border bg-ds-surface-2 text-ds-text-secondary hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary'
      )}
    >
      <Icon name="Clock" size={12} aria-hidden="true" className="shrink-0" />
      <span>待读 ·</span>
      <RollingNumber text={unreadCount} />
    </button>
  )
}

export function PopupReadLaterTrigger() {
  const unreadCount = usePopupReadLaterUnreadCount()
  const open = usePopupReadLaterOpen()
  const badgeText = unreadCount > 99 ? '99+' : String(unreadCount)

  return (
    <Button
      id="popup-read-later-toggle"
      size="icon-sm"
      variant="ghost"
      aria-label={open ? '返回书签列表' : unreadCount > 0 ? `查看稍后阅读，共 ${unreadCount} 条待读` : '查看稍后阅读'}
      aria-pressed={open}
      title={open ? '返回书签列表' : unreadCount > 0 ? `稍后阅读（${unreadCount} 条待读）` : '稍后阅读'}
      className={cx('relative shrink-0', open && HERO_TRIGGER_OPEN_CLASS)}
      onClick={() => setPopupReadLaterOpen(!open)}
    >
      <Icon name="Clock" size={16} aria-hidden="true" />
      {unreadCount > 0 ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-0 right-0 inline-flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-ds-accent px-1 text-[10px] font-semibold leading-none tabular-nums text-ds-accent-contrast"
        >
          <RollingNumber text={badgeText} numericValue={unreadCount} />
        </span>
      ) : null}
    </Button>
  )
}

export function PopupReadLaterPanel({ className }: { className?: string }) {
  const snapshot = usePopupReadLaterStore()
  const liveSnapshot = usePopupLiveBookmarksSnapshot()
  const [filterMode, setFilterMode] = useState<PopupReadLaterFilterMode>('unread')
  const [busyId, setBusyId] = useState('')
  const [actionError, setActionError] = useState('')
  const retryActionRef = useRef<(() => void) | null>(null)
  const panelRef = useRef<HTMLElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const listAreaRef = useScrollAreaRef(listRef)
  const mountedRef = useRef(true)
  const initialFocusedRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const counts = useMemo(() => countReadLaterItems({ version: 1, items: snapshot.items, updatedAt: 0 }), [snapshot.items])
  const visibleItems = useMemo(
    () => filterPopupReadLaterItems(snapshot.items, filterMode),
    [filterMode, snapshot.items]
  )
  const visibleEntries = useListExit(visibleItems, (item) => item.id, filterMode)
  const filterTabsRef = useRef<HTMLDivElement | null>(null)
  const filterPill = useSlidingPillIndicator(filterTabsRef, filterMode, {
    activeSelector: '[role="tab"][aria-selected="true"]'
  })
  const tabSlide = useTabSlideDirection(filterMode, READ_LATER_TAB_ORDER)
  const liveBookmarkLookup = useMemo(() => {
    if (!liveSnapshot.ready) {
      return { ready: false, ids: new Set<string>(), idByCanonicalKey: new Map<string, string>() }
    }
    const map = buildLiveBookmarkCanonicalMap(liveSnapshot.bookmarks)
    return { ready: true, ...map }
  }, [liveSnapshot.bookmarks, liveSnapshot.ready])

  const closePanel = useCallback((restoreFocus = true) => {
    setPopupReadLaterOpen(false)
    if (restoreFocus) {
      restorePopupReadLaterFocus()
    }
  }, [])

  useEffect(() => {
    if (!snapshot.loaded || initialFocusedRef.current) {
      return
    }
    initialFocusedRef.current = true
    window.requestAnimationFrame(() => {
      const firstRow = listRef.current?.querySelector<HTMLElement>('[data-popup-read-later-row][data-exiting="false"]')
      if (firstRow) {
        firstRow.focus({ preventScroll: true })
        return
      }
      panelRef.current?.querySelector<HTMLButtonElement>('#popup-read-later-close')?.focus({ preventScroll: true })
    })
  }, [snapshot.loaded])

  useEffect(() => {
    const closeOnSearchInput = (event: Event) => {
      if ((event.target as HTMLElement | null)?.closest('#search-input')) {
        setPopupReadLaterOpen(false)
      }
    }
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (!isPopupReadLaterOpen() || event.defaultPrevented || event.isComposing) {
        return
      }
      const target = event.target as HTMLElement | null
      if (
        event.key === 'ArrowDown' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.shiftKey &&
        target?.closest('#search-input')
      ) {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        const firstRow = listRef.current?.querySelector<HTMLElement>('[data-popup-read-later-row][data-exiting="false"]')
        if (firstRow) {
          firstRow.focus({ preventScroll: true })
          return
        }
        panelRef.current?.querySelector<HTMLButtonElement>('#popup-read-later-close')?.focus({ preventScroll: true })
        return
      }
    }
    document.addEventListener('input', closeOnSearchInput, true)
    document.addEventListener('keydown', onDocumentKeyDown)
    return () => {
      document.removeEventListener('input', closeOnSearchInput, true)
      document.removeEventListener('keydown', onDocumentKeyDown)
    }
  }, [])

  const focusRemainingRow = useCallback((preferredIndex: number) => {
    window.requestAnimationFrame(() => {
      const rows = Array.from(
        listRef.current?.querySelectorAll<HTMLElement>('[data-popup-read-later-row][data-exiting="false"]') ?? []
      )
      if (rows.length === 0) {
        panelRef.current?.querySelector<HTMLButtonElement>('#popup-read-later-close')?.focus({ preventScroll: true })
        return
      }
      rows[Math.min(preferredIndex, rows.length - 1)]?.focus({ preventScroll: true })
    })
  }, [])

  const runMutation = useCallback(
    async (
      key: string,
      task: () => Promise<void>,
      retryFn: () => void
    ) => {
      setBusyId(key)
      setActionError('')
      retryActionRef.current = null
      try {
        await task()
      } catch (error) {
        if (!mountedRef.current) return
        const message = error instanceof Error && error.message.trim()
          ? error.message.trim()
          : '稍后阅读操作失败，请重试。'
        setActionError(message)
        retryActionRef.current = retryFn
      } finally {
        if (mountedRef.current) {
          setBusyId('')
        }
      }
    },
    []
  )

  const handleToggleDone = useCallback(
    (item: ReadLaterItem, rowIndex: number) => {
      const retry = () => handleToggleDone(item, rowIndex)
      const wasUnread = item.readAt === null
      void runMutation(
        item.id,
        async () => {
          await togglePopupReadLaterItemDone(item.id)
          if (mountedRef.current && filterMode === 'unread' && wasUnread) {
            focusRemainingRow(rowIndex)
          }
          popupActivities.publish({
            id: `read-later-toggle-${item.id}-${Date.now()}`,
            source: 'operation',
            type: 'success',
            message: wasUnread ? '已标记为已读' : '已移回待读'
          })
        },
        retry
      )
    },
    [filterMode, focusRemainingRow, runMutation]
  )

  const handleSaveAsBookmark = useCallback(
    (item: ReadLaterItem) => {
      const retry = () => handleSaveAsBookmark(item)
      void runMutation(
        item.id,
        async () => {
          const result = await savePopupReadLaterItemAsBookmark(item, liveSnapshot)
          refreshPopupBookmarks()
          popupActivities.publish({
            id: `read-later-save-${item.id}-${Date.now()}`,
            source: 'operation',
            type: 'success',
            message: result.alreadyExisted ? '已在书签中，已关联' : `已保存为书签：${item.title || item.host}`
          })
        },
        retry
      )
    },
    [liveSnapshot, runMutation]
  )

  const handleRemove = useCallback(
    (item: ReadLaterItem, rowIndex: number) => {
      const retry = () => handleRemove(item, rowIndex)
      void runMutation(
        item.id,
        async () => {
          await removePopupReadLaterItem(item.id)
          if (mountedRef.current) {
            focusRemainingRow(rowIndex)
          }
          popupActivities.publish({
            id: `read-later-remove-${item.id}-${Date.now()}`,
            source: 'operation',
            type: 'success',
            message: '已移出稍后阅读'
          })
        },
        retry
      )
    },
    [focusRemainingRow, runMutation]
  )

  const handleClearCompleted = useCallback(() => {
    const retry = () => handleClearCompleted()
    void runMutation(
      '__clear_completed__',
      async () => {
        const result = await clearCompletedPopupReadLaterItems()
        if (result.removedCount > 0) {
          popupActivities.publish({
            id: `read-later-clear-${Date.now()}`,
            source: 'operation',
            type: 'success',
            message: `已清空 ${result.removedCount} 条已读`
          })
        }
      },
      retry
    )
  }, [runMutation])

  const handleOpenLink = useCallback((item: ReadLaterItem) => {
    const retry = () => handleOpenLink(item)
    setActionError('')
    retryActionRef.current = null
    void openReadLaterUrl(item.url).catch((error) => {
      console.warn('[Curator] 打开稍后阅读链接失败', error)
      if (!mountedRef.current) return
      const message =
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : '打开链接失败，请重试。'
      setActionError(message)
      retryActionRef.current = retry
    })
  }, [])

  const handleRowKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>, item: ReadLaterItem) => {
      if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) {
        return
      }
      const target = event.target as HTMLElement | null
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
        event.preventDefault()
        event.stopPropagation()
        const rows = Array.from(
          listRef.current?.querySelectorAll<HTMLElement>('[data-popup-read-later-row][data-exiting="false"]') ?? []
        )
        const currentIndex = rows.indexOf(event.currentTarget)
        if (currentIndex < 0) return
        if (event.key === 'ArrowUp' && currentIndex === 0) {
          const searchInput = document.getElementById('search-input')
          if (isVisibleElement(searchInput)) {
            searchInput.focus({ preventScroll: true })
            return
          }
        }
        const nextIndex =
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? rows.length - 1
              : event.key === 'ArrowDown'
                ? Math.min(rows.length - 1, currentIndex + 1)
                : Math.max(0, currentIndex - 1)
        rows[nextIndex]?.focus()
        return
      }
      if (event.key === 'Enter' && !target?.closest('button, a')) {
        event.preventDefault()
        event.stopPropagation()
        handleOpenLink(item)
      }
    },
    [handleOpenLink]
  )

  const handleRetryError = useCallback(() => {
    if (actionError) {
      const retry = retryActionRef.current
      setActionError('')
      retryActionRef.current = null
      if (retry) {
        retry()
      } else {
        void refreshPopupReadLaterStore()
      }
      return
    }
    void refreshPopupReadLaterStore()
  }, [actionError])

  const inlineError = actionError || (snapshot.items.length > 0 ? snapshot.loadError : '')
  const blockingLoadError = !snapshot.items.length && snapshot.loaded && snapshot.loadError

  return (
    <section
      ref={panelRef}
      id="popup-read-later-panel"
      aria-label="稍后阅读列表"
      className={cx(
        'popup-surface flex min-h-0 flex-col overflow-hidden border-0 bg-ds-surface-1 text-ds-text-primary',
        className
      )}
    >
      <header className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-ds-border-subtle px-3 @max-[420px]/popup:gap-1 @max-[420px]/popup:px-2">
        <div className="flex min-w-0 items-center gap-2 @max-[420px]/popup:gap-1">
          <Icon name="Clock" size={14} className="shrink-0 text-ds-text-secondary" aria-hidden="true" />
          <span className="truncate text-xs font-semibold text-ds-text-primary">稍后阅读</span>
          <span className="inline-flex h-5 min-w-[2.5ch] shrink-0 items-center justify-center rounded-full bg-ds-surface-2 px-2 text-[11px] font-medium tabular-nums text-ds-text-secondary">
            <RollingNumber text={counts.unreadCount} />
          </span>
        </div>

        <div className="flex min-w-0 flex-1 items-center justify-end gap-1">
          {filterMode === 'all' && counts.completedCount > 0 ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={Boolean(busyId)}
              onClick={handleClearCompleted}
              className="h-7 px-2 text-xs text-ds-text-secondary"
            >
              清空已读
            </Button>
          ) : null}

          <div ref={filterTabsRef} role="tablist" aria-label="稍后阅读筛选" className="relative isolate inline-flex items-center gap-1 rounded-ds-sm bg-ds-surface-2 p-1">
            {filterPill.visible ? (
              <span
                ref={filterPill.pillRef}
                aria-hidden="true"
                data-read-later-filter-indicator="true"
                className="pointer-events-none absolute top-0 left-0 z-0 rounded-ds-xs bg-ds-surface-1 shadow-[var(--ds-shadow-segment-pill)]"
                style={filterPill.pillStyle}
              />
            ) : null}
            <button
              type="button"
              role="tab"
              aria-selected={filterMode === 'unread'}
              data-read-later-filter="unread"
              onClick={() => setFilterMode('unread')}
              className={cx(
                FILTER_TAB_CLASS,
                filterMode === 'unread'
                  ? 'text-ds-text-primary'
                  : 'text-ds-text-muted hover:text-ds-text-primary'
              )}
            >
              待读
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={filterMode === 'all'}
              data-read-later-filter="all"
              onClick={() => setFilterMode('all')}
              className={cx(
                FILTER_TAB_CLASS,
                filterMode === 'all'
                  ? 'text-ds-text-primary'
                  : 'text-ds-text-muted hover:text-ds-text-primary'
              )}
            >
              全部
            </button>
          </div>

          <Tooltip content="返回书签列表 (Esc)" side="bottom">
            <Button
              id="popup-read-later-close"
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="返回书签列表"
              onClick={() => closePanel(true)}
            >
              <Icon name="X" size={14} aria-hidden="true" />
            </Button>
          </Tooltip>
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          key={tabSlide.key}
          ref={listAreaRef}
          role="list"
          data-tab-direction={tabSlide.direction}
          className="curator-tab-content-directional ds-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto p-2 [scrollbar-gutter:stable] @max-[420px]/popup:p-1"
        >
        {!snapshot.loaded ? (
          <SkeletonList variant="compact-rows" rows={4} label="正在读取稍后阅读…" className="p-1" />
        ) : blockingLoadError ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 py-8 text-center">
            <StatusMessage tone="error" lines={3} className="max-w-full text-xs">
              {blockingLoadError}
            </StatusMessage>
            <Button type="button" size="sm" variant="secondary" onClick={handleRetryError}>
              重试
            </Button>
          </div>
        ) : visibleEntries.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-8 text-center">
            <Icon name="Check" size={18} className="text-ds-success-text" aria-hidden="true" />
            <span className="text-xs text-ds-text-secondary">
              {filterMode === 'unread' && counts.completedCount > 0
                ? '待读已清空'
                : '稍后阅读为空'}
            </span>
            <div className="flex items-center gap-2">
              {filterMode === 'unread' && counts.completedCount > 0 ? (
                <Button type="button" size="sm" variant="secondary" onClick={() => setFilterMode('all')}>
                  查看已读（<RollingNumber text={counts.completedCount} />）
                </Button>
              ) : null}
              <Button type="button" size="sm" variant="secondary" onClick={() => closePanel(true)}>
                返回书签
              </Button>
            </div>
          </div>
        ) : (
          visibleEntries.map((entry, rowIndex) => {
            const item = entry.item
            const isCompleted = item.readAt !== null
            const liveBookmarkId = resolveReadLaterLiveBookmarkId(item, liveBookmarkLookup)
            const isBookmarked = Boolean(liveBookmarkId)
            const isRowBusy = entry.exiting || busyId === item.id || busyId === '__clear_completed__'
            const domain = item.host || extractDomain(item.url) || item.url
            const displayTitle = item.title.trim() || domain

            return (
              <div
                key={entry.key}
                ref={entry.ref}
                className="t-list-exit [--list-exit-gap:4px]"
                data-exiting={entry.exiting ? 'true' : 'false'}
                inert={entry.exiting || undefined}
                aria-hidden={entry.exiting || undefined}
              >
                <div className="t-list-exit-inner">
                  <div
                    role="listitem"
                    tabIndex={entry.exiting ? -1 : 0}
                    data-popup-read-later-row={item.id}
                    data-exiting={entry.exiting ? 'true' : 'false'}
                    data-completed={isCompleted ? 'true' : 'false'}
                    onKeyDown={(event) => handleRowKeyDown(event, item)}
                    className={cx(
                      'group flex min-w-0 items-center gap-2 rounded-ds-sm px-2 py-2 outline-none transition-colors duration-ds-fast ease-ds-standard',
                      'hover:bg-ds-hover focus-visible:bg-ds-hover focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--ds-accent)]',
                      '@max-[420px]/popup:gap-1 @max-[420px]/popup:px-2'
                    )}
                  >
                    <button
                      type="button"
                      data-read-later-action="open"
                      title={`打开链接：${displayTitle}`}
                      onClick={() => handleOpenLink(item)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left outline-none focus-visible:underline"
                    >
                      <ReadLaterFavicon url={item.url} />
                      <span className="grid min-w-0 flex-1 gap-1">
                        <span
                          className={cx(
                            'truncate text-xs font-medium leading-tight',
                            isCompleted ? 'text-ds-text-muted line-through' : 'text-ds-text-primary'
                          )}
                        >
                          {displayTitle}
                        </span>
                        <span className="flex min-w-0 items-center gap-2 text-[11px] leading-tight text-ds-text-muted">
                          <span className="min-w-0 truncate">{domain}</span>
                          {isBookmarked ? (
                            <span className="shrink-0 text-ds-success-text">已收藏</span>
                          ) : null}
                          {isCompleted ? (
                            <span className="shrink-0">已读</span>
                          ) : null}
                        </span>
                      </span>
                    </button>

                    <div className="flex shrink-0 items-center gap-1">
                      <Tooltip content={isCompleted ? '移回待读' : '标记已读'} side="top">
                        <button
                          type="button"
                          disabled={isRowBusy}
                          data-read-later-action="toggle-done"
                          aria-label={isCompleted ? `移回待读：${displayTitle}` : `标记已读：${displayTitle}`}
                          onClick={() => handleToggleDone(item, rowIndex)}
                          className={ROW_ACTION_BTN_CLASS}
                        >
                          <Icon name={isCompleted ? 'RotateCcw' : 'Check'} size={14} aria-hidden="true" />
                        </button>
                      </Tooltip>

                      <Tooltip content={isBookmarked ? '已在书签中' : '保存为书签'} side="top">
                        <button
                          type="button"
                          disabled={isRowBusy || isBookmarked}
                          data-read-later-action="save-bookmark"
                          aria-label={isBookmarked ? `已在书签中：${displayTitle}` : `保存为书签：${displayTitle}`}
                          onClick={() => handleSaveAsBookmark(item)}
                          className={cx(ROW_ACTION_BTN_CLASS, isBookmarked && 'text-ds-success-text')}
                        >
                          <Icon name={isBookmarked ? 'Bookmark' : 'BookmarkPlus'} size={14} aria-hidden="true" />
                        </button>
                      </Tooltip>

                      <Tooltip content="移出稍后阅读" side="top">
                        <button
                          type="button"
                          disabled={isRowBusy}
                          data-read-later-action="remove"
                          aria-label={`移出稍后阅读：${displayTitle}`}
                          onClick={() => handleRemove(item, rowIndex)}
                          className={ROW_ACTION_BTN_CLASS}
                        >
                          <Icon name="Trash2" size={14} aria-hidden="true" />
                        </button>
                      </Tooltip>
                    </div>
                  </div>
                </div>
              </div>
            )
          })
        )}
        </div>

        {inlineError ? (
          <div
            id="popup-read-later-status"
            role="alert"
            className="pointer-events-auto absolute inset-x-2 bottom-2 z-10 flex items-center justify-between gap-2 rounded-ds-sm border border-ds-danger/35 bg-ds-surface-2 px-3 py-2 shadow-ds-popover @max-[420px]/popup:inset-x-1 @max-[420px]/popup:px-2"
          >
            <StatusMessage tone="error" lines={2} className="min-w-0 flex-1 text-xs">
              {inlineError}
            </StatusMessage>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={Boolean(busyId)}
                onClick={handleRetryError}
              >
                重试
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label="关闭错误提示"
                title="关闭错误提示"
                onClick={() => {
                  setActionError('')
                  retryActionRef.current = null
                }}
              >
                <Icon name="X" size={12} aria-hidden="true" />
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  )
}
