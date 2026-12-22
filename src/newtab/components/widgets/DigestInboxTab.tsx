import { scrollAreaRef } from '../../../ui/base/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { STORAGE_KEYS } from '../../../shared/constants'
import {
  InboxUndoUnavailableError,
  isInboxItemPending,
  loadInboxState,
  normalizeInboxState,
  type InboxItem,
  type InboxItemStatus
} from '../../../shared/inbox'
import {
  buildLiveBookmarkIdSetFromItems,
  canAcceptInboxItem,
  createInboxSerialRunner,
  filterLivePendingInboxItems,
  formatInboxMoveSuccessToast,
  getInboxRecommendedFolderLabel,
  getInboxRecommendedFolderPath,
  loadInboxSelectableFolders,
  loadLiveBookmarkIdSet,
  resolveInboxRowShortcut,
  sendInboxReview,
  sendInboxUndoLastMove,
  sendInboxUndoMove,
  type InboxSelectableFolder
} from '../../../shared/inbox-client'
import { extractDomain } from '../../../shared/text'
import { isSafeHttpUrl } from '../../../shared/safe-url'
import { Button } from '../../../ui/base/Button'
import { Input } from '../../../ui/base/Input'
import { SkeletonList } from '../../../ui/base/SkeletonList'
import { Popover } from '../../../ui/base/Popover'
import { cx } from '../../../ui/base/utils'
import { Icon } from '../../../ui/icons/Icon'
import { useListExit } from '../../../ui/motion/useListExit'
import type { NewtabWidgetToastTone } from '../NewtabWidgetToastOverlay'
import {
  openHttpLinkFromWidget,
  type NewTabBookmarkItem,
  type NewTabRecordOpenHandler
} from './types'

const MAX_VISIBLE_INBOX_ITEMS = 12
const INBOX_UNDO_TOAST_MS = 8000

const STATUS_META: Record<
  InboxItemStatus,
  { label: string; toneClass: string }
> = {
  captured: {
    label: '待分析',
    toneClass: 'bg-ds-surface-2 text-ds-text-secondary'
  },
  analyzing: {
    label: '分析中',
    toneClass: 'bg-ds-accent-soft text-ds-accent-text'
  },
  'needs-review': {
    label: '待确认',
    toneClass: 'bg-ds-warning-soft text-ds-warning-text'
  },
  failed: {
    label: '待重试',
    toneClass: 'bg-ds-danger-soft text-ds-danger-text'
  },
  undone: {
    label: '已撤销',
    toneClass: 'bg-ds-warning-soft text-ds-warning-text'
  },
  tagged: {
    label: '已标记',
    toneClass: 'bg-ds-surface-2 text-ds-text-muted'
  },
  moved: {
    label: '已归档',
    toneClass: 'bg-ds-success-soft text-ds-success-text'
  },
  kept: {
    label: '已保留',
    toneClass: 'bg-ds-surface-2 text-ds-text-muted'
  }
}

export interface DigestToastOptions {
  actionLabel?: string
  onAction?: () => void
  durationMs?: number
}

export function useDigestInboxState(bookmarks?: readonly NewTabBookmarkItem[]) {
  const hasHostBookmarks = bookmarks !== undefined
  const [items, setItems] = useState<InboxItem[]>([])
  const [fallbackLiveBookmarkIds, setFallbackLiveBookmarkIds] = useState<Set<string> | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [loadError, setLoadError] = useState('')
  const mountedRef = useRef(true)
  const loadRequestIdRef = useRef(0)

  const reloadInbox = useCallback(async (silent = false) => {
    const requestId = loadRequestIdRef.current + 1
    loadRequestIdRef.current = requestId
    if (!silent) {
      setLoadError('')
      setLoaded(false)
    }
    try {
      const state = await loadInboxState()
      const liveIds =
        !hasHostBookmarks && state.items.some(isInboxItemPending)
          ? await loadLiveBookmarkIdSet()
          : null
      if (!mountedRef.current || loadRequestIdRef.current !== requestId) {
        return
      }
      setItems(state.items)
      if (!hasHostBookmarks) {
        setFallbackLiveBookmarkIds(liveIds)
      }
      setLoadError('')
      setLoaded(true)
    } catch (error) {
      if (!mountedRef.current || loadRequestIdRef.current !== requestId) {
        return
      }
      console.warn('读取待整理状态失败。', error)
      const message =
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : '读取待整理列表失败，请重试'
      setLoadError(message)
      setLoaded(true)
    }
  }, [hasHostBookmarks])

  useEffect(() => {
    mountedRef.current = true
    void reloadInbox(false)

    let bookmarkTimer: ReturnType<typeof setTimeout> | undefined
    const scheduleSilentReload = () => {
      clearTimeout(bookmarkTimer)
      bookmarkTimer = setTimeout(() => { void reloadInbox(true) }, 100)
    }

    const storageOnChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' || !(STORAGE_KEYS.inboxState in changes)) {
        return
      }
      const normalized = normalizeInboxState(changes[STORAGE_KEYS.inboxState]?.newValue)
      if (mountedRef.current) {
        setItems(normalized.items)
        setLoadError('')
        setLoaded(true)
      }
      if (!hasHostBookmarks && normalized.items.some(isInboxItemPending)) {
        scheduleSilentReload()
      }
    }
    storageOnChanged?.addListener(handleStorageChanged)

    const bm = !hasHostBookmarks && typeof chrome !== 'undefined' ? chrome.bookmarks : undefined
    const bmEvents = bm ? [bm.onRemoved, bm.onCreated, bm.onMoved, bm.onChanged, bm.onImportEnded].filter(Boolean) : []
    for (const ev of bmEvents) ev.addListener(scheduleSilentReload)

    return () => {
      mountedRef.current = false
      clearTimeout(bookmarkTimer)
      storageOnChanged?.removeListener(handleStorageChanged)
      for (const ev of bmEvents) ev.removeListener(scheduleSilentReload)
    }
  }, [hasHostBookmarks, reloadInbox])

  const hostLiveBookmarkIds = useMemo(
    () => (bookmarks !== undefined ? buildLiveBookmarkIdSetFromItems(bookmarks) : null),
    [bookmarks]
  )
  const liveBookmarkIds = hasHostBookmarks ? hostLiveBookmarkIds : fallbackLiveBookmarkIds

  const bookmarkLookup = useMemo(() => {
    const map = new Map<string, NewTabBookmarkItem>()
    if (!bookmarks) {
      return map
    }
    for (const bookmark of bookmarks) {
      if (bookmark.id) {
        map.set(bookmark.id, bookmark)
      }
    }
    return map
  }, [bookmarks])

  const pendingItems = useMemo(() => {
    return filterLivePendingInboxItems(items, liveBookmarkIds)
      .map((item) => {
        const matched = item.bookmarkId ? bookmarkLookup.get(item.bookmarkId) : undefined
        if (!matched) {
          return item
        }
        return {
          ...item,
          title: item.title.trim() || matched.title || item.url,
          url: item.url.trim() || matched.url || ''
        }
      })
      .sort((left, right) => right.updatedAt - left.updatedAt || right.createdAt - left.createdAt)
  }, [bookmarkLookup, items, liveBookmarkIds])

  const visibleItems = useMemo(
    () => pendingItems.slice(0, MAX_VISIBLE_INBOX_ITEMS),
    [pendingItems]
  )

  return {
    loaded,
    loadError,
    pendingCount: pendingItems.length,
    visibleItems,
    reloadInbox
  }
}

interface DigestInboxTabProps {
  loaded: boolean
  loadError: string
  visibleItems: readonly InboxItem[]
  openInNewTab: boolean
  onRecordOpen?: NewTabRecordOpenHandler
  onReload: () => void | Promise<void>
  onNotify: (tone: NewtabWidgetToastTone, message: string, options?: DigestToastOptions) => void
}

const ACTION_BTN_CLASS =
  'inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs border border-transparent text-ds-text-secondary outline-none transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40'

export function DigestInboxTab({
  loaded,
  loadError,
  visibleItems,
  openInNewTab,
  onRecordOpen,
  onReload,
  onNotify
}: DigestInboxTabProps) {
  const runnerRef = useRef(createInboxSerialRunner())
  const listRef = useRef<HTMLDivElement | null>(null)
  const mountedRef = useRef(true)
  const folderLoadIdRef = useRef(0)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const [busyKey, setBusyKey] = useState('')
  const [movingKey, setMovingKey] = useState<string | null>(null)
  const [folderQuery, setFolderQuery] = useState('')
  const [folders, setFolders] = useState<InboxSelectableFolder[]>([])
  const [foldersLoading, setFoldersLoading] = useState(false)
  const [foldersError, setFoldersError] = useState('')

  const entries = useListExit(visibleItems, (item) => item.captureId || item.bookmarkId)

  const focusRemainingRowAt = useCallback((preferredIndex: number, removedKey: string) => {
    window.requestAnimationFrame(() => {
      const container = listRef.current
      if (!container) {
        return
      }
      const candidates = Array.from(
        container.querySelectorAll<HTMLElement>('[data-digest-inbox-row][data-exiting="false"]')
      ).filter((el) => el.dataset.digestInboxRowKey !== removedKey)
      if (!candidates.length) {
        return
      }
      const target = candidates[Math.min(preferredIndex, candidates.length - 1)]
      target?.focus({ preventScroll: true })
    })
  }, [])

  const openMovePicker = useCallback((rowKey: string, inboxFolderId: string) => {
    const requestId = folderLoadIdRef.current + 1
    folderLoadIdRef.current = requestId
    setMovingKey(rowKey)
    setFolderQuery('')
    setFoldersLoading(true)
    setFoldersError('')
    void loadInboxSelectableFolders(inboxFolderId).then(
      (list) => {
        if (!mountedRef.current || folderLoadIdRef.current !== requestId) return
        setFolders(list)
        setFoldersLoading(false)
      },
      (error) => {
        if (!mountedRef.current || folderLoadIdRef.current !== requestId) return
        setFolders([])
        setFoldersLoading(false)
        setFoldersError(error instanceof Error && error.message.trim() ? error.message.trim() : '读取文件夹失败')
      }
    )
  }, [])

  const handleUndo = useCallback(function undo(target: 'latest' | { moveId: string }) {
    void runnerRef.current.run(async () => {
      setBusyKey('__undo__')
      try {
        if (target === 'latest') await sendInboxUndoLastMove()
        else await sendInboxUndoMove(target.moveId)
        onNotify('info', target === 'latest' ? '已撤销最近一次移动' : '已撤销这次移动')
      } catch (error) {
        const message = error instanceof Error && error.message.trim() ? error.message.trim() : '撤销移动失败，请重试。'
        onNotify('error', message, target !== 'latest' && !(error instanceof InboxUndoUnavailableError)
          ? { actionLabel: '重试撤销', onAction: () => undo(target), durationMs: INBOX_UNDO_TOAST_MS } : undefined)
      } finally {
        if (mountedRef.current) setBusyKey('')
      }
    })
  }, [onNotify])

  const executeReview = useCallback((
    item: InboxItem,
    rowIndex: number,
    action: 'accept' | 'move' | 'keep' | 'retry',
    targetFolder?: { id: string; title: string; path: string }
  ) => {
    const rowKey = item.captureId || item.bookmarkId
    void runnerRef.current.run(async () => {
      setBusyKey(rowKey)
      setMovingKey(null)
      try {
        const { message, undo } = await sendInboxReview({
          bookmarkId: item.bookmarkId,
          captureId: item.captureId,
          action,
          folderId: targetFolder?.id,
          folderPath: targetFolder?.path
        })
        if (action === 'accept' || action === 'move') {
          if (undo) {
            const targetLabel = targetFolder?.title || getInboxRecommendedFolderLabel(item)
            onNotify('success', formatInboxMoveSuccessToast(targetLabel), {
              actionLabel: '撤销',
              onAction: () => handleUndo(undo),
              durationMs: INBOX_UNDO_TOAST_MS
            })
          } else {
            onNotify('info', message || '已保留在当前目录。')
          }
          focusRemainingRowAt(rowIndex, rowKey)
        } else if (action === 'keep') {
          onNotify('info', message || '已结清待办')
          focusRemainingRowAt(rowIndex, rowKey)
        } else {
          onNotify('info', message || '已重新加入分析队列')
        }
      } catch (error) {
        const detail = error instanceof Error && error.message.trim() ? error.message.trim() : '待整理操作失败，请重试。'
        onNotify('error', detail)
      } finally {
        if (mountedRef.current) setBusyKey('')
      }
    })
  }, [focusRemainingRowAt, handleUndo, onNotify])

  const filteredFolders = useMemo(() => {
    const needle = folderQuery.trim().toLowerCase()
    if (!needle) {
      return folders
    }
    return folders.filter(
      (folder) => folder.title.toLowerCase().includes(needle) || folder.path.toLowerCase().includes(needle)
    )
  }, [folderQuery, folders])

  if (!loaded) {
    return (
      <SkeletonList
        variant="compact-rows"
        rows={3}
        label="正在读取待整理…"
        className="px-1 py-1.5"
      />
    )
  }

  if (loadError) {
    return (
      <div
        role="alert"
        className="flex h-full min-h-[84px] flex-col items-center justify-center gap-2 px-3 py-4 text-center"
      >
        <span className="text-xs leading-relaxed text-ds-danger-text">{loadError}</span>
        <Button
          type="button"
          unstyled
          onClick={() => void onReload()}
          className="inline-flex h-7 cursor-pointer items-center rounded-ds-sm border border-ds-accent-line bg-ds-accent-soft px-2.5 text-xs font-medium leading-none text-ds-accent-text transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
        >
          重试
        </Button>
      </div>
    )
  }

  if (entries.length === 0) {
    return (
      <div className="flex h-full min-h-[84px] items-center justify-center px-3 py-4 text-center text-xs leading-relaxed text-ds-text-secondary">
        待整理已清空，按 Alt+Shift+I 或网页右键可随时收集。
      </div>
    )
  }

  return (
    <div ref={listRef} role="list" className="flex flex-col gap-1.5">
      {entries.map((entry, rowIndex) => {
        const item = entry.item
        const rowKey = entry.key
        const trimmedUrl = item.url.trim()
        const canOpen = isSafeHttpUrl(trimmedUrl)
        const hostname = extractDomain(trimmedUrl) || trimmedUrl
        const statusMeta = STATUS_META[item.status] ?? STATUS_META.captured
        const displayTitle = item.title.trim() || hostname || '未命名链接'
        const recommendedLabel = getInboxRecommendedFolderLabel(item)
        const recommendedPath = getInboxRecommendedFolderPath(item)
        const canAccept = canAcceptInboxItem(item)
        const isAnalyzing = item.status === 'analyzing'
        const isFailed = item.status === 'failed'
        const isBusy = Boolean(busyKey) || entry.exiting
        const isPickerOpen = movingKey === rowKey

        const handleRowKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
          if (event.nativeEvent.isComposing) {
            return
          }
          const target = event.target as HTMLElement | null
          if (target?.closest('input, textarea, select, [role="dialog"]')) {
            return
          }
          const shortcut = resolveInboxRowShortcut(
            event.key,
            { ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey },
            item
          )
          if (!shortcut) {
            return
          }
          if (shortcut === 'next' || shortcut === 'prev') {
            event.preventDefault()
            event.stopPropagation()
            const rows = Array.from(
              listRef.current?.querySelectorAll<HTMLElement>('[data-digest-inbox-row][data-exiting="false"]') ?? []
            )
            const idx = rows.indexOf(event.currentTarget)
            if (idx >= 0) {
              const nextRow = rows[shortcut === 'next' ? Math.min(rows.length - 1, idx + 1) : Math.max(0, idx - 1)]
              nextRow?.focus()
            }
            return
          }
          if (shortcut === 'open') {
            if (target?.closest('button, a')) {
              return
            }
            if (canOpen) {
              event.preventDefault()
              event.currentTarget.querySelector<HTMLAnchorElement>('a[href]')?.click()
            }
            return
          }
          if (isBusy) {
            return
          }
          event.preventDefault()
          event.stopPropagation()
          if (shortcut === 'undo') {
            handleUndo('latest')
          } else if (shortcut === 'accept') {
            executeReview(item, rowIndex, 'accept')
          } else if (shortcut === 'move') {
            openMovePicker(rowKey, item.inboxFolderId)
          } else if (shortcut === 'keep') {
            executeReview(item, rowIndex, 'keep')
          }
        }

        return (
          <div
            key={rowKey}
            ref={entry.ref}
            role="listitem"
            className="t-list-exit min-w-0"
            data-exiting={entry.exiting ? 'true' : 'false'}
            inert={entry.exiting || undefined}
          >
            <div className="t-list-exit-inner">
              <div
                tabIndex={entry.exiting ? -1 : 0}
                data-digest-inbox-row={item.bookmarkId}
                data-digest-inbox-row-key={rowKey}
                data-exiting={entry.exiting ? 'true' : 'false'}
                onKeyDown={handleRowKeyDown}
                className="group flex min-w-0 items-center justify-between gap-2 rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 px-2.5 py-1.5 text-left outline-none transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border hover:bg-ds-surface-2 focus-within:border-ds-border focus-within:bg-ds-surface-2 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
              >
                {canOpen ? (
                  <a
                    href={trimmedUrl}
                    target={openInNewTab ? '_blank' : undefined}
                    rel={openInNewTab ? 'noopener noreferrer' : undefined}
                    onClick={(event) =>
                      openHttpLinkFromWidget(event, trimmedUrl, {
                        openInNewTab,
                        recordPayload: item.bookmarkId
                          ? { id: item.bookmarkId, url: trimmedUrl, title: displayTitle }
                          : undefined,
                        onRecordOpen,
                        onError: (message) => onNotify('error', message)
                      })
                    }
                    title={item.title || trimmedUrl}
                    className="min-w-0 flex-1 text-left no-underline outline-none"
                  >
                    <span className="block truncate text-xs font-medium leading-4 text-ds-text-primary">
                      {displayTitle}
                    </span>
                    <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs leading-4 text-ds-text-muted">
                      <span className="min-w-0 truncate">{hostname}</span>
                      {recommendedLabel ? (
                        <span
                          title={recommendedPath}
                          className="inline-flex h-4 max-w-[104px] shrink-0 items-center gap-1 rounded-full bg-ds-surface-2 px-1.5 text-[11px] leading-none text-ds-text-secondary"
                        >
                          <Icon name="Folder" size={10} className="shrink-0" aria-hidden="true" />
                          <span className="truncate">{recommendedLabel}</span>
                        </span>
                      ) : null}
                    </span>
                  </a>
                ) : (
                  <div title="仅支持打开 http 或 https 链接" className="min-w-0 flex-1 opacity-75">
                    <span className="block truncate text-xs font-medium leading-4 text-ds-text-primary">
                      {displayTitle}
                    </span>
                    <span className="mt-0.5 block truncate text-xs leading-4 text-ds-text-muted">
                      {hostname || '无效链接'}
                    </span>
                  </div>
                )}

                <div className="flex shrink-0 items-center gap-1">
                  {isAnalyzing ? (
                    <span
                      className={cx(
                        'inline-flex h-5 items-center gap-1 rounded-full px-2 text-[11px] font-medium leading-none animate-[curator-value-fade_var(--text-swap-dur)_var(--text-swap-ease)_both] motion-reduce:animate-none transition-colors duration-ds-fast motion-reduce:transition-none',
                        statusMeta.toneClass
                      )}
                    >
                      <Icon name="LoaderCircle" size={11} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                      <span>分析中</span>
                    </span>
                  ) : null}

                  <div
                    className={cx(
                      'flex shrink-0 items-center gap-0.5 transition-opacity duration-ds-fast',
                      isPickerOpen || isFailed
                        ? 'opacity-100'
                        : 'opacity-75 group-hover:opacity-100 group-focus-within:opacity-100'
                    )}
                  >
                    {isFailed ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        data-digest-inbox-action="retry"
                        aria-label={`重试分析：${displayTitle}`}
                        title="重新分析"
                        onClick={() => executeReview(item, rowIndex, 'retry')}
                        className={cx(ACTION_BTN_CLASS, 'text-ds-danger-text hover:text-ds-danger-text')}
                      >
                        <Icon name="RefreshCw" size={13} aria-hidden="true" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isBusy || !canAccept}
                        data-digest-inbox-action="accept"
                        aria-label={recommendedLabel ? `采纳推荐目录「${recommendedLabel}」` : '暂无推荐目录'}
                        title={recommendedPath ? `采纳推荐：${recommendedPath} (A)` : '暂无推荐目录'}
                        onClick={() => executeReview(item, rowIndex, 'accept')}
                        className={cx(
                          ACTION_BTN_CLASS,
                          canAccept && !isBusy
                            ? 'border-ds-accent-line/60 bg-ds-accent-soft text-ds-accent-text hover:border-ds-accent hover:bg-ds-accent hover:text-ds-accent-contrast'
                            : ''
                        )}
                      >
                        <Icon name="Check" size={13} aria-hidden="true" />
                      </button>
                    )}

                    <Popover
                      open={isPickerOpen}
                      onOpenChange={(nextOpen) => {
                        if (nextOpen) {
                          openMovePicker(rowKey, item.inboxFolderId)
                        } else if (movingKey === rowKey) {
                          setMovingKey(null)
                        }
                      }}
                      align="end"
                      side="bottom"
                      collisionPadding={12}
                      sideOffset={6}
                      keepMounted={false}
                      showArrow={false}
                      popupClassName="w-[min(256px,calc(100vw-2rem))] max-w-none gap-2 p-2"
                      trigger={
                        <button
                          type="button"
                          disabled={isBusy || isAnalyzing}
                          data-digest-inbox-action="move"
                          aria-label={`换目录移动：${displayTitle}`}
                          title="移动到其他目录 (M)"
                          className={ACTION_BTN_CLASS}
                        >
                          <Icon name="FolderOpen" size={13} aria-hidden="true" />
                        </button>
                      }
                    >
                      <Input
                        value={folderQuery}
                        onValueChange={setFolderQuery}
                        placeholder="搜索目标目录…"
                        aria-label="搜索目标目录"
                        className="h-7 text-xs"
                        autoFocus
                      />
                      <div ref={scrollAreaRef} className="ds-scrollbar flex max-h-[168px] flex-col gap-0.5 overflow-y-auto [scrollbar-gutter:stable]">
                        {foldersLoading ? (
                          <SkeletonList variant="tags" rows={3} label="读取目录…" className="px-1" />
                        ) : foldersError ? (
                          <div role="alert" className="px-2 py-2 text-xs text-ds-danger-text">{foldersError}</div>
                        ) : filteredFolders.length === 0 ? (
                          <div className="px-2 py-3 text-center text-xs text-ds-text-muted">无匹配目录</div>
                        ) : (
                          filteredFolders.map((folder) => (
                            <button
                              key={folder.id}
                              type="button"
                              onClick={() => executeReview(item, rowIndex, 'move', folder)}
                              title={folder.path}
                              className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-ds-xs px-2 py-1.5 text-left text-xs text-ds-text-primary outline-none transition-colors duration-ds-fast hover:bg-ds-hover focus-visible:bg-ds-hover"
                            >
                              <Icon name="Folder" size={12} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
                              <span className="min-w-0 truncate">{folder.path}</span>
                            </button>
                          ))
                        )}
                      </div>
                    </Popover>

                    <button
                      type="button"
                      disabled={isBusy}
                      data-digest-inbox-action="keep"
                      aria-label={`原位保留结清：${displayTitle}`}
                      title="原位保留结清 (E)"
                      onClick={() => executeReview(item, rowIndex, 'keep')}
                      className={ACTION_BTN_CLASS}
                    >
                      <Icon name="X" size={13} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}
