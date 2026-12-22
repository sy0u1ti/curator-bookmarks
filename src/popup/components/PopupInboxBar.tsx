import { scrollAreaRef, useScrollAreaRef } from '../../ui/base/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { STORAGE_KEYS } from '../../shared/constants'
import { getSnapshotFaviconSrc, isSafeSnapshotExternalUrl } from '../../shared/content-snapshot-reader'
import { closeTransientPopup } from '../../shared/extension-surfaces'
import {
  loadInboxState,
  normalizeInboxState,
  type InboxItem
} from '../../shared/inbox'
import {
  canAcceptInboxItem,
  createInboxSerialRunner,
  filterLivePendingInboxItems,
  formatInboxMoveSuccessToast,
  getInboxRecommendedFolderLabel,
  getInboxRecommendedFolderPath,
  getOptionsInboxUrl,
  loadInboxSelectableFolders,
  resolveInboxRowShortcut,
  sendInboxReview,
  sendInboxUndoLastMove,
  type InboxSelectableFolder
} from '../../shared/inbox-client'
import { extractDomain } from '../../shared/text'
import { createUiViewStoreSlice, useUiViewStoreSlice } from '../../shared/ui-view-store'
import { Button } from '../../ui/base/Button'
import { Input } from '../../ui/base/Input'
import { Popover } from '../../ui/base/Popover'
import { SkeletonList } from '../../ui/base/SkeletonList'
import { Tooltip } from '../../ui/base/Tooltip'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import { useListExit } from '../../ui/motion/useListExit'
import { getPopupQuicklinkView, usePopupModalsView } from '../popup-controller-store'
import { isPopupInboxOpen, setPopupInboxOpen, usePopupInboxOpen } from '../popup-inbox-state'
import { getPopupLiveBookmarksSnapshot, usePopupLiveBookmarksSnapshot } from '../popup-live-bookmarks-store'
import { isPopupSyncOpen } from '../popup-sync-state'
import { isPopupKeyboardHelpOpen } from '../popup-workspace-state'
import { popupActivities } from '../popup-activity-store'
import { refreshPopupBookmarks } from '../popup-controller'
import { PopupFolderPicker } from './PopupFolderPicker'
import type { PopupFolderPickerState, PopupFolderTreeOptionViewModel } from './PopupViewModels'

interface PopupInboxStoreState {
  items: InboxItem[]
  loaded: boolean
  loadError: string
}

const inboxStore = createUiViewStoreSlice<PopupInboxStoreState>('popup', 'inbox-triage', {
  items: [],
  loaded: false,
  loadError: ''
})

let subscriptionCount = 0
let refreshVersion = 0
let stopListeners: (() => void) | null = null

function isVisibleElement(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected || el.closest('[hidden]')) return false
  const rect = el.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0 && el.getClientRects().length > 0
}

function hasBlockingPopupDialogForInbox(): boolean {
  return Boolean(
    isPopupSyncOpen() ||
      isPopupKeyboardHelpOpen() ||
      getPopupQuicklinkView() ||
      document.getElementById('bookmark-snapshot-dialog') ||
      document.getElementById('bookmark-qr-dialog') ||
      document.getElementById('bookmark-reminder-dialog') ||
      document.getElementById('popup-tab-group-confirm-dialog')
  )
}

async function refreshPopupInboxStore(): Promise<void> {
  const requestVersion = ++refreshVersion
  try {
    const state = await loadInboxState()
    if (requestVersion !== refreshVersion) {
      return
    }
    inboxStore.setState((current) => ({
      ...current,
      items: state.items,
      loaded: true,
      loadError: ''
    }))
  } catch (error) {
    if (requestVersion !== refreshVersion) {
      return
    }
    const message = error instanceof Error && error.message.trim()
      ? error.message.trim()
      : '读取待整理列表失败，请重试。'
    console.warn('读取待整理状态失败。', error)
    inboxStore.setState((current) => ({
      ...current,
      loaded: true,
      loadError: message
    }))
  }
}

function retainPopupInboxSubscription(): () => void {
  subscriptionCount += 1
  if (subscriptionCount === 1) {
    void refreshPopupInboxStore()
    const cleanups: Array<() => void> = []
    const storageOnChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    if (storageOnChanged) {
      const listener = (
        changes: Record<string, chrome.storage.StorageChange>,
        areaName: string
      ) => {
        if (areaName !== 'local' || !(STORAGE_KEYS.inboxState in changes)) {
          return
        }
        const normalized = normalizeInboxState(changes[STORAGE_KEYS.inboxState]?.newValue)
        inboxStore.setState((current) => ({
          ...current,
          items: normalized.items,
          loaded: true,
          loadError: ''
        }))
      }
      storageOnChanged.addListener(listener)
      cleanups.push(() => storageOnChanged.removeListener(listener))
    }
    stopListeners = () => {
      for (const fn of cleanups) fn()
    }
  }
  return () => {
    subscriptionCount = Math.max(0, subscriptionCount - 1)
    if (subscriptionCount === 0 && stopListeners) {
      refreshVersion += 1
      stopListeners()
      stopListeners = null
    }
  }
}

export { isPopupInboxOpen, setPopupInboxOpen, usePopupInboxOpen }

export function usePopupInboxPendingCount(): number {
  useEffect(() => retainPopupInboxSubscription(), [])
  const items = useUiViewStoreSlice(inboxStore, (state) => state.items)
  const liveBookmarkIds = usePopupLiveBookmarksSnapshot().liveBookmarkIds
  return useMemo(() => filterLivePendingInboxItems(items, liveBookmarkIds).length, [items, liveBookmarkIds])
}

function buildInboxFolderPickerState(
  folders: readonly InboxSelectableFolder[],
  query: string,
  collapsedIds: ReadonlySet<string>,
  loading: boolean,
  error: string
): PopupFolderPickerState {
  const trimmedQuery = query.trim().toLowerCase()
  const treeOptions: PopupFolderTreeOptionViewModel[] = []
  let hiddenAboveDepth: number | null = null

  for (const folder of folders) {
    if (!trimmedQuery) {
      if (hiddenAboveDepth !== null && folder.depth > hiddenAboveDepth) {
        continue
      }
      hiddenAboveDepth = null
    } else if (
      !folder.title.toLowerCase().includes(trimmedQuery) &&
      !folder.path.toLowerCase().includes(trimmedQuery)
    ) {
      continue
    }
    const hasChildren = folder.folderCount > 0
    const expanded = Boolean(trimmedQuery) || !collapsedIds.has(folder.id)
    if (!trimmedQuery && hasChildren && !expanded) {
      hiddenAboveDepth = folder.depth
    }
    treeOptions.push({
      badges: [],
      disabled: false,
      expanded,
      hasChildren,
      id: folder.id,
      mode: 'move',
      path: folder.path,
      rowCurrent: false,
      selected: false,
      title: folder.title,
      toggleLabel: expanded ? `收起 ${folder.title}` : `展开 ${folder.title}`,
      depth: trimmedQuery ? 0 : folder.depth
    })
  }

  return {
    mode: 'move',
    query,
    treeOptions,
    empty: treeOptions.length
      ? null
      : { message: loading ? '正在读取目录…' : error || '无匹配目录' }
  }
}

function openInboxBookmarkUrl(url: string): void {
  if (!isSafeSnapshotExternalUrl(url)) {
    return
  }
  if (typeof chrome !== 'undefined' && typeof chrome.tabs?.create === 'function') {
    void chrome.tabs.create({ url })
    return
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}

function usePopupInboxShortcut(): void {
  const modalsOpen = usePopupModalsView().open
  const modalsOpenRef = useRef(modalsOpen)
  modalsOpenRef.current = modalsOpen

  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.code !== 'KeyB'
      ) {
        return
      }
      if (modalsOpenRef.current || hasBlockingPopupDialogForInbox()) {
        return
      }
      const searchInput = document.getElementById('search-input')
      if (!isVisibleElement(searchInput)) {
        return
      }
      if (isPopupInboxOpen()) {
        event.preventDefault()
        event.stopPropagation()
        setPopupInboxOpen(false)
        window.requestAnimationFrame(() => {
          const toggle = document.getElementById('popup-inbox-toggle')
          const focusTarget = isVisibleElement(toggle) ? toggle : document.getElementById('search-input')
          focusTarget?.focus({ preventScroll: true })
        })
        return
      }
      const livePending = filterLivePendingInboxItems(
        inboxStore.getState().items,
        getPopupLiveBookmarksSnapshot().liveBookmarkIds
      ).length
      if (livePending === 0) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      setPopupInboxOpen(true)
    }
    document.addEventListener('keydown', onShortcut)
    return () => {
      document.removeEventListener('keydown', onShortcut)
    }
  }, [])
}

export function PopupInboxPill() {
  const pendingCount = usePopupInboxPendingCount()
  const open = usePopupInboxOpen()
  usePopupInboxShortcut()

  if (pendingCount === 0 && !open) {
    return null
  }

  return (
    <button
      id="popup-inbox-toggle"
      type="button"
      aria-pressed={open}
      title={open ? '返回书签列表 (Alt+B)' : `查看 ${pendingCount} 条待整理书签 (Alt+B)`}
      onClick={() => setPopupInboxOpen(!open)}
      className={cx(
        'relative inline-flex h-6 min-h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-xs font-medium leading-none outline-none transition-colors duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]',
        open
          ? 'border-ds-accent-line bg-ds-accent-soft text-ds-accent-text'
          : 'border-ds-warning/35 bg-ds-warning-soft text-ds-warning-text hover:border-ds-warning/60'
      )}
    >
      <Icon name="Inbox" size={12} aria-hidden="true" className="shrink-0" />
      <span>Inbox ·</span>
      <RollingNumber text={pendingCount} />
      <span className="alt-shortcut-badge" data-alt-hint-key="B" aria-hidden="true">B</span>
    </button>
  )
}

export function PopupInboxTrigger() {
  const pendingCount = usePopupInboxPendingCount()
  const open = usePopupInboxOpen()
  usePopupInboxShortcut()

  if (pendingCount === 0 && !open) {
    return null
  }

  return (
    <Button
      id="popup-inbox-toggle"
      size="sm"
      variant="ghost"
      aria-pressed={open}
      aria-label={open ? '返回书签列表' : `查看 ${pendingCount} 条待整理书签`}
      title={open ? '返回书签列表 (Alt+B)' : `查看 ${pendingCount} 条待整理书签 (Alt+B)`}
      className={cx('relative gap-1 !px-2', open && 'bg-ds-accent-soft text-ds-accent-text hover:bg-ds-accent-soft hover:text-ds-accent-text')}
      onClick={() => setPopupInboxOpen(!open)}
    >
      <Icon name="Inbox" size={16} aria-hidden="true" />
      {pendingCount > 0 ? <RollingNumber text={pendingCount} className={open ? undefined : 'text-ds-warning-text'} /> : null}
      <span className="alt-shortcut-badge" data-alt-hint-key="B" aria-hidden="true">B</span>
    </Button>
  )
}

const ROW_ACTION_BTN_CLASS =
  'inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-ds-sm border border-transparent text-ds-text-secondary outline-none transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40'

export function PopupInboxTriagePanel({
  className,
  onOpenFullInbox
}: {
  className?: string
  onOpenFullInbox?: () => void
}) {
  useEffect(() => retainPopupInboxSubscription(), [])
  const snapshot = useUiViewStoreSlice(inboxStore, (state) => state)
  const liveSnapshot = usePopupLiveBookmarksSnapshot()
  const runnerRef = useRef(createInboxSerialRunner())
  const panelRef = useRef<HTMLElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const listAreaRef = useScrollAreaRef(listRef)
  const mountedRef = useRef(true)
  const folderLoadIdRef = useRef(0)
  const initialFocusedRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const [busyKey, setBusyKey] = useState('')
  const [movingKey, setMovingKey] = useState<string | null>(null)
  const [folderQuery, setFolderQuery] = useState('')
  const [folders, setFolders] = useState<InboxSelectableFolder[]>([])
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set())
  const [foldersLoading, setFoldersLoading] = useState(false)
  const [foldersError, setFoldersError] = useState('')

  const pendingItems = useMemo(
    () =>
      filterLivePendingInboxItems(snapshot.items, liveSnapshot.liveBookmarkIds)
        .sort((left, right) => right.updatedAt - left.updatedAt || right.createdAt - left.createdAt),
    [liveSnapshot.liveBookmarkIds, snapshot.items]
  )
  const entries = useListExit(pendingItems, (item) => item.captureId || item.bookmarkId)

  useEffect(() => {
    if (!snapshot.loaded || initialFocusedRef.current) {
      return
    }
    initialFocusedRef.current = true
    window.requestAnimationFrame(() => {
      const firstRow = listRef.current?.querySelector<HTMLElement>('[data-popup-inbox-row][data-exiting="false"]')
      if (firstRow) {
        firstRow.focus({ preventScroll: true })
        return
      }
      panelRef.current?.querySelector<HTMLButtonElement>('#popup-inbox-close')?.focus({ preventScroll: true })
    })
  }, [snapshot.loaded])

  const closePanel = useCallback((restoreFocus = true) => {
    setMovingKey(null)
    setPopupInboxOpen(false)
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        const trigger = document.getElementById('popup-inbox-toggle') ?? document.getElementById('search-input')
        trigger?.focus({ preventScroll: true })
      })
    }
  }, [])


  const focusRemainingRowAt = useCallback((preferredIndex: number, removedKey: string) => {
    window.requestAnimationFrame(() => {
      const container = listRef.current
      if (!container) {
        return
      }
      const candidates = Array.from(
        container.querySelectorAll<HTMLElement>('[data-popup-inbox-row][data-exiting="false"]')
      ).filter((el) => el.dataset.popupInboxRowKey !== removedKey)
      if (!candidates.length) {
        panelRef.current?.querySelector<HTMLButtonElement>('#popup-inbox-close')?.focus({ preventScroll: true })
        return
      }
      candidates[Math.min(preferredIndex, candidates.length - 1)]?.focus({ preventScroll: true })
    })
  }, [])

  const openMovePicker = useCallback((rowKey: string, inboxFolderId: string) => {
    const requestId = folderLoadIdRef.current + 1
    folderLoadIdRef.current = requestId
    setMovingKey(rowKey)
    setFolderQuery('')
    setCollapsedIds(new Set())
    setFoldersError('')
    const currentLive = getPopupLiveBookmarksSnapshot()
    if (currentLive.ready) {
      setFolders(
        inboxFolderId
          ? currentLive.selectableFolders.filter((folder) => folder.id !== inboxFolderId)
          : [...currentLive.selectableFolders]
      )
      setFoldersLoading(false)
      return
    }
    setFoldersLoading(true)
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

  const handleUndoLastMove = useCallback(() => {
    void runnerRef.current.run(async () => {
      setBusyKey('__undo__')
      try {
        await sendInboxUndoLastMove()
        refreshPopupBookmarks()
        popupActivities.publish({
          id: 'inbox-undo',
          source: 'operation',
          type: 'success',
          message: '已撤销最近一次移动'
        })
      } catch (error) {
        const detail = error instanceof Error && error.message.trim() ? error.message.trim() : '撤销移动失败，请重试。'
        popupActivities.publish({
          id: 'inbox-undo-error',
          source: 'operation',
          type: 'error',
          message: '撤销失败',
          detail
        })
      } finally {
        if (mountedRef.current) setBusyKey('')
      }
    })
  }, [])

  useEffect(() => {
    const closeOnSearchInput = (event: Event) => {
      if ((event.target as HTMLElement | null)?.closest('#search-input')) {
        setMovingKey(null)
        setPopupInboxOpen(false)
      }
    }
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (!isPopupInboxOpen() || event.defaultPrevented || event.isComposing) {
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
        const firstRow = listRef.current?.querySelector<HTMLElement>('[data-popup-inbox-row][data-exiting="false"]')
        if (firstRow) {
          firstRow.focus({ preventScroll: true })
          return
        }
        panelRef.current?.querySelector<HTMLButtonElement>('#popup-inbox-close')?.focus({ preventScroll: true })
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        closePanel(false)
        document.getElementById('search-input')?.focus({ preventScroll: true })
        return
      }
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        event.key.toLowerCase() === 'z' &&
        !target?.closest('input, textarea, select, [contenteditable="true"]')
      ) {
        event.preventDefault()
        handleUndoLastMove()
        return
      }
      if (
        event.key === 'Escape' &&
        !movingKey &&
        !target?.closest('[role="menu"], [role="listbox"], [role="dialog"]')
      ) {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        if (target?.closest('#search-input')) {
          closePanel(false)
        } else {
          closePanel(true)
        }
      }
    }
    document.addEventListener('input', closeOnSearchInput, true)
    document.addEventListener('keydown', onDocumentKeyDown)
    return () => {
      document.removeEventListener('input', closeOnSearchInput, true)
      document.removeEventListener('keydown', onDocumentKeyDown)
    }
  }, [closePanel, handleUndoLastMove, movingKey])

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
        const { message: resultMessage, undo } = await sendInboxReview({
          bookmarkId: item.bookmarkId,
          captureId: item.captureId,
          action,
          folderId: targetFolder?.id,
          folderPath: targetFolder?.path
        })
        if (action === 'accept' || action === 'move') {
          refreshPopupBookmarks()
          if (undo) {
            const targetLabel = targetFolder?.title || getInboxRecommendedFolderLabel(item)
            popupActivities.publish({
              id: undo.moveId,
              source: 'operation',
              type: 'success',
              message: formatInboxMoveSuccessToast(targetLabel),
              action: 'undo-inbox-move',
              actionLabel: '撤销'
            })
          } else {
            popupActivities.publish({
              id: `inbox-keep:${item.bookmarkId}`,
              source: 'operation',
              type: 'info',
              message: resultMessage || '已保留在当前目录。'
            })
          }
          focusRemainingRowAt(rowIndex, rowKey)
        } else if (action === 'keep') {
          popupActivities.publish({
            id: `inbox-keep:${item.bookmarkId}`,
            source: 'operation',
            type: 'info',
            message: resultMessage || '已结清待办'
          })
          focusRemainingRowAt(rowIndex, rowKey)
        } else {
          popupActivities.publish({
            id: `inbox-retry:${item.bookmarkId}`,
            source: 'operation',
            type: 'info',
            message: resultMessage || '已重新加入分析队列'
          })
        }
      } catch (error) {
        const detail = error instanceof Error && error.message.trim() ? error.message.trim() : '待整理操作失败，请重试。'
        popupActivities.publish({
          id: 'inbox-review-error',
          source: 'operation',
          type: 'error',
          message: '待整理操作失败',
          detail
        })
      } finally {
        if (mountedRef.current) setBusyKey('')
      }
    })
  }, [focusRemainingRowAt])

  const folderMap = useMemo(() => new Map(folders.map((folder) => [folder.id, folder])), [folders])
  const pickerState = useMemo(
    () => buildInboxFolderPickerState(folders, folderQuery, collapsedIds, foldersLoading, foldersError),
    [folders, folderQuery, collapsedIds, foldersLoading, foldersError]
  )

  const handleOpenOptionsInbox = useCallback(() => {
    if (onOpenFullInbox) {
      setPopupInboxOpen(false)
      onOpenFullInbox()
      return
    }
    const targetUrl = getOptionsInboxUrl()
    if (typeof chrome !== 'undefined' && typeof chrome.tabs?.create === 'function') {
      void chrome.tabs.create({ url: targetUrl })
      closeTransientPopup()
      return
    }
    window.open(targetUrl, '_blank', 'noopener,noreferrer')
  }, [onOpenFullInbox])

  return (
    <section
      ref={panelRef}
      id="popup-inbox-triage"
      aria-label="待整理分拣列表"
      className={cx(
        'popup-surface flex min-h-0 flex-col overflow-hidden border-0 bg-ds-surface-1 text-ds-text-primary',
        className
      )}
    >
      <header className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-ds-border-subtle px-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon name="Inbox" size={14} className="shrink-0 text-ds-warning-text" aria-hidden="true" />
          <span className="truncate text-xs font-semibold text-ds-text-primary">待整理</span>
          <span className="inline-flex h-5 min-w-[2.5ch] items-center justify-center rounded-full bg-ds-warning-soft px-1.5 text-[11px] font-medium tabular-nums text-ds-warning-text">
            <RollingNumber text={pendingItems.length} />
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Tooltip content="在设置页查看全部" side="bottom">
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label="在设置页查看全部待整理"
              onClick={handleOpenOptionsInbox}
            >
              <Icon name="ExternalLink" size={14} aria-hidden="true" />
            </Button>
          </Tooltip>
          <Tooltip content="返回书签列表 (Esc)" side="bottom">
            <Button
              id="popup-inbox-close"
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

      <div ref={listAreaRef} role="list" className="ds-scrollbar flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-1.5 [scrollbar-gutter:stable]">
        {!snapshot.loaded ? (
          <SkeletonList variant="compact-rows" rows={4} label="正在读取待整理…" className="p-1" />
        ) : snapshot.loadError ? (
          <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-8 text-center">
            <span className="text-xs text-ds-danger-text">{snapshot.loadError}</span>
            <Button type="button" size="sm" variant="secondary" onClick={() => void refreshPopupInboxStore()}>
              重试
            </Button>
          </div>
        ) : entries.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-8 text-center">
            <Icon name="Check" size={18} className="text-ds-success-text" aria-hidden="true" />
            <span className="text-xs text-ds-text-secondary">待整理已全部处理完成</span>
            <Button type="button" size="sm" variant="secondary" onClick={() => closePanel(true)}>
              返回书签
            </Button>
          </div>
        ) : (
          entries.map((entry, rowIndex) => {
            const item = entry.item
            const rowKey = entry.key
            const trimmedUrl = item.url.trim()
            const hostname = extractDomain(trimmedUrl) || trimmedUrl
            const displayTitle = item.title.trim() || hostname || '未命名书签'
            const faviconSrc = getSnapshotFaviconSrc(trimmedUrl)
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
                  listRef.current?.querySelectorAll<HTMLElement>('[data-popup-inbox-row][data-exiting="false"]') ?? []
                )
                const idx = rows.indexOf(event.currentTarget)
                if (idx >= 0) {
                  if (shortcut === 'prev' && idx === 0) {
                    const searchInput = document.getElementById('search-input')
                    if (isVisibleElement(searchInput)) {
                      searchInput.focus({ preventScroll: true })
                      return
                    }
                  }
                  const nextRow = rows[shortcut === 'next' ? Math.min(rows.length - 1, idx + 1) : Math.max(0, idx - 1)]
                  nextRow?.focus()
                }
                return
              }
              if (shortcut === 'open') {
                if (target?.closest('button, a')) {
                  return
                }
                event.preventDefault()
                event.stopPropagation()
                openInboxBookmarkUrl(trimmedUrl)
                return
              }
              if (isBusy) {
                return
              }
              event.preventDefault()
              event.stopPropagation()
              if (shortcut === 'undo') {
                handleUndoLastMove()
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
                    data-popup-inbox-row={item.bookmarkId}
                    data-popup-inbox-row-key={rowKey}
                    data-exiting={entry.exiting ? 'true' : 'false'}
                    onKeyDown={handleRowKeyDown}
                    className="flex min-h-[52px] min-w-0 items-center gap-2 rounded-ds-sm border border-ds-border-subtle bg-ds-surface-2/60 px-2.5 py-1.5 outline-none transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border hover:bg-ds-surface-2 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
                  >
                    <button
                      type="button"
                      onClick={() => openInboxBookmarkUrl(trimmedUrl)}
                      title={item.title || trimmedUrl}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left outline-none"
                    >
                      <span className="inline-flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-ds-xs border border-ds-border-subtle bg-ds-surface-1">
                        {faviconSrc ? (
                          <img src={faviconSrc} alt="" width={16} height={16} className="block size-4 object-contain" />
                        ) : (
                          <Icon name="Bookmark" size={12} className="text-ds-text-muted" aria-hidden="true" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium leading-[1.35] text-ds-text-primary">
                          {displayTitle}
                        </span>
                        <span className="block truncate text-[11px] leading-[1.35] text-ds-text-muted">
                          {hostname}
                        </span>
                      </span>
                    </button>

                    {isAnalyzing ? (
                      <span className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-ds-accent-soft px-2 text-[11px] font-medium leading-none text-ds-accent-text animate-[curator-value-fade_var(--text-swap-dur)_var(--text-swap-ease)_both] motion-reduce:animate-none">
                        <Icon name="LoaderCircle" size={11} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                        <span className="@max-[380px]/popup:hidden">分析中</span>
                      </span>
                    ) : recommendedLabel ? (
                      <span
                        title={recommendedPath}
                        className="inline-flex h-5 max-w-[128px] shrink-0 items-center gap-1 rounded-full border border-ds-border-subtle bg-ds-surface-1 px-2 text-[11px] font-medium leading-none text-ds-text-secondary animate-[curator-value-fade_var(--text-swap-dur)_var(--text-swap-ease)_both] motion-reduce:animate-none @max-[380px]/popup:max-w-[74px]"
                      >
                        <Icon name="Folder" size={11} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
                        <span className="truncate">{recommendedLabel}</span>
                      </span>
                    ) : isFailed ? (
                      <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-ds-danger-soft px-2 text-[11px] font-medium leading-none text-ds-danger-text animate-[curator-value-fade_var(--text-swap-dur)_var(--text-swap-ease)_both] motion-reduce:animate-none @max-[380px]/popup:hidden">
                        待重试
                      </span>
                    ) : null}

                    <div className="flex shrink-0 items-center gap-1">
                      {isFailed ? (
                        <Tooltip content="重新分析" side="top">
                          <button
                            type="button"
                            disabled={isBusy}
                            data-popup-inbox-action="retry"
                            aria-label={`重试分析：${displayTitle}`}
                            onClick={() => executeReview(item, rowIndex, 'retry')}
                            className={cx(ROW_ACTION_BTN_CLASS, 'text-ds-danger-text hover:text-ds-danger-text')}
                          >
                            <Icon name="RefreshCw" size={14} aria-hidden="true" />
                          </button>
                        </Tooltip>
                      ) : (
                        <Tooltip content={recommendedPath ? `采纳推荐：${recommendedPath} (A)` : '暂无推荐目录'} side="top">
                          <button
                            type="button"
                            disabled={isBusy || !canAccept}
                            data-popup-inbox-action="accept"
                            aria-label={recommendedLabel ? `采纳推荐目录「${recommendedLabel}」` : '暂无推荐目录'}
                            onClick={() => executeReview(item, rowIndex, 'accept')}
                            className={cx(
                              ROW_ACTION_BTN_CLASS,
                              canAccept && !isBusy
                                ? 'border-ds-accent-line/70 bg-ds-accent-soft text-ds-accent-text hover:border-ds-accent hover:bg-ds-accent hover:text-ds-accent-contrast'
                                : ''
                            )}
                          >
                            <Icon name="Check" size={14} aria-hidden="true" />
                          </button>
                        </Tooltip>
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
                        collisionPadding={8}
                        sideOffset={6}
                        keepMounted={false}
                        showArrow={false}
                        popupClassName="w-[min(264px,calc(100vw-24px))] max-w-none gap-2 p-2"
                        triggerTooltip="换目录移动 (M)"
                        trigger={
                          <button
                            type="button"
                            disabled={isBusy || isAnalyzing}
                            data-popup-inbox-action="move"
                            aria-label={`选择目标目录：${displayTitle}`}
                            className={ROW_ACTION_BTN_CLASS}
                          >
                            <Icon name="FolderOpen" size={14} aria-hidden="true" />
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
                        <div ref={scrollAreaRef} role="tree" aria-label="选择目标目录" className="ds-scrollbar max-h-[188px] overflow-y-auto [scrollbar-gutter:stable]">
                          <PopupFolderPicker
                            state={pickerState}
                            onClearQuery={() => setFolderQuery('')}
                            onFolderToggle={(folderId) => {
                              setCollapsedIds((prev) => {
                                const next = new Set(prev)
                                if (next.has(folderId)) next.delete(folderId)
                                else next.add(folderId)
                                return next
                              })
                            }}
                            onFolderSelect={(folderId) => {
                              const folder = folderMap.get(folderId)
                              if (folder) {
                                executeReview(item, rowIndex, 'move', folder)
                              }
                            }}
                          />
                        </div>
                      </Popover>

                      <Tooltip content="原位保留结清 (E)" side="top">
                        <button
                          type="button"
                          disabled={isBusy}
                          data-popup-inbox-action="keep"
                          aria-label={`原位保留结清：${displayTitle}`}
                          onClick={() => executeReview(item, rowIndex, 'keep')}
                          className={ROW_ACTION_BTN_CLASS}
                        >
                          <Icon name="X" size={14} aria-hidden="true" />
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
    </section>
  )
}
