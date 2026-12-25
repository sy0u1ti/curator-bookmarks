import { scrollAreaRef, useScrollAreaRef } from '../../ui/base/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { getSnapshotFaviconSrc } from '../../shared/content-snapshot-reader'
import { closeTransientPopup } from '../../shared/extension-surfaces'
import { buildOpenTabsArchivePreview } from '../../shared/open-tabs-archive-undo'
import {
  activateOpenWindowTab,
  buildCanonicalBookmarkLookup,
  buildCanonicalOpenTabKey,
  closeOpenWindowTab,
  filterOpenWindowTabs,
  normalizeOpenWindowTabs,
  queryCurrentWindowRawTabs,
  type OpenWindowTabItem
} from '../../shared/open-tabs-workspace'
import { enqueueReadLaterItem } from '../../shared/read-later'
import { cleanTrackingUrl } from '../../shared/url-cleaner'
import { Button } from '../../ui/base/Button'
import { EmptyState } from '../../ui/base/EmptyState'
import { Input } from '../../ui/base/Input'
import { Popover } from '../../ui/base/Popover'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { Tooltip } from '../../ui/base/Tooltip'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import { useListExit } from '../../ui/motion/useListExit'
import { useSearchResultScroll } from '../../ui/motion/useSearchResultScroll'
import { hasOpenTabsPermission, requestOpenTabsPermissionGrant } from '../open-tabs-permission'
import { popupActivities } from '../popup-activity-store'
import { refreshPopupBookmarks } from '../popup-controller'
import { usePopupLiveBookmarksSnapshot } from '../popup-live-bookmarks-store'
import {
  buildPendingArchiveRequest,
  confirmOpenTabsArchiveAction,
  undoOpenTabsArchiveAction,
  viewOpenTabsArchiveResultAction,
  type PendingOpenTabsArchive
} from '../popup-open-tabs-archive-actions'
import {
  dismissPopupOpenTabsArchiveState,
  getPopupOpenTabsCache,
  setPopupOpenTabsCache,
  setPopupOpenTabsOpen,
  usePopupOpenTabsArchiveStoreState
} from '../popup-open-tabs-state'
import { PopupFolderPicker } from './PopupFolderPicker'
import {
  PopupOpenTabsArchiveFeedback,
  PopupOpenTabsArchivePreview
} from './PopupOpenTabsArchivePreview'
import type { PopupFolderPickerState, PopupFolderTreeOptionViewModel } from './PopupViewModels'

const ROW_ACTION_BTN_CLASS = [
  'inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-ds-sm border-0 bg-transparent p-0 text-ds-text-muted outline-none',
  'transition-colors duration-ds-fast hover:bg-ds-active hover:text-ds-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus disabled:cursor-default disabled:opacity-45'
].join(' ')

const CHECKBOX_CLASS =
  'inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-ds-xs border border-ds-border bg-transparent text-transparent transition-colors duration-ds-fast data-[checked=true]:border-ds-accent data-[checked=true]:bg-ds-accent data-[checked=true]:text-ds-accent-contrast'

function TabFavicon({ url, favIconUrl }: { url: string; favIconUrl: string }) {
  const src = useMemo(() => favIconUrl || getSnapshotFaviconSrc(url), [favIconUrl, url])
  const [failed, setFailed] = useState(false)
  if (!src || failed) {
    return <Icon name="Globe" size={14} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
  }
  return (
    <img
      src={src}
      alt=""
      width={14}
      height={14}
      className="block h-3.5 w-3.5 shrink-0 rounded-ds-xs object-contain"
      onError={() => setFailed(true)}
    />
  )
}

function areOpenWindowTabsEqual(
  left: readonly OpenWindowTabItem[],
  right: readonly OpenWindowTabItem[]
): boolean {
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]
    const b = right[i]
    if (
      a.tabId !== b.tabId ||
      a.windowId !== b.windowId ||
      a.title !== b.title ||
      a.url !== b.url ||
      a.favIconUrl !== b.favIconUrl ||
      a.active !== b.active ||
      a.pinned !== b.pinned ||
      a.groupId !== b.groupId ||
      a.bookmarked !== b.bookmarked ||
      a.bookmarkedFolder !== b.bookmarkedFolder
    ) {
      return false
    }
  }
  return true
}

export function PopupOpenTabsPanel({ className }: { className?: string }) {
  const { bookmarks, selectableFolders } = usePopupLiveBookmarksSnapshot()
  const bookmarkLookup = useMemo(() => buildCanonicalBookmarkLookup(bookmarks), [bookmarks])
  const bookmarkLookupRef = useRef(bookmarkLookup)
  bookmarkLookupRef.current = bookmarkLookup

  const initialCache = getPopupOpenTabsCache()
  const [permissionGranted, setPermissionGranted] = useState<boolean | null>(() =>
    initialCache.hydrated ? initialCache.permissionGranted : null
  )
  const [tabs, setTabs] = useState<OpenWindowTabItem[]>(() =>
    initialCache.hydrated && initialCache.permissionGranted
      ? normalizeOpenWindowTabs(initialCache.rawTabs, bookmarkLookup)
      : []
  )
  const [loading, setLoading] = useState(() => !initialCache.hydrated)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set())
  const [closeAfterArchive, setCloseAfterArchive] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [folderQuery, setFolderQuery] = useState('')
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set())
  const [busyTabId, setBusyTabId] = useState<number | null>(null)
  const [pendingArchive, setPendingArchive] = useState<PendingOpenTabsArchive | null>(null)
  const { current: archiveFeedback, busyOperation } = usePopupOpenTabsArchiveStoreState()
  const archiving = busyOperation === 'archive'
  const undoing = busyOperation === 'undo'
  const operationBusy = busyOperation !== null
  const filterInputRef = useRef<HTMLInputElement | null>(null)
  const composingRef = useRef(false)
  const refreshRunRef = useRef(0)
  // Only the latest target choice may open a preview; anything that supersedes it bumps this.
  const previewRequestRef = useRef(0)

  const loadTabs = useCallback(async (knownGranted?: boolean, { preserveError = false } = {}) => {
    const runId = ++refreshRunRef.current
    try {
      const granted = knownGranted ?? (await hasOpenTabsPermission())
      if (runId !== refreshRunRef.current) return
      setPermissionGranted(granted)
      if (!granted) {
        setPopupOpenTabsCache({ permissionGranted: false, rawTabs: [] })
        setTabs((prev) => (prev.length ? [] : prev))
        setLoading(false)
        if (!preserveError) setError('')
        return
      }
      const rawTabs = await queryCurrentWindowRawTabs()
      if (runId !== refreshRunRef.current) return
      setPopupOpenTabsCache({ permissionGranted: true, rawTabs })
      const nextTabs = normalizeOpenWindowTabs(rawTabs, bookmarkLookupRef.current)
      setTabs((prev) => (areOpenWindowTabsEqual(prev, nextTabs) ? prev : nextTabs))
      setSelectedIds((prev) => {
        if (!prev.size) return prev
        const valid = new Set(nextTabs.map((t) => t.tabId))
        let changed = false
        const filtered = new Set<number>()
        for (const id of prev) {
          if (valid.has(id)) filtered.add(id)
          else changed = true
        }
        return changed ? filtered : prev
      })
      if (!preserveError) setError('')
    } catch (reason) {
      if (runId !== refreshRunRef.current) return
      console.warn('[PopupOpenTabsPanel] loadTabs failed', reason)
      setError(reason instanceof Error ? reason.message : '读取当前窗口标签页失败。')
    } finally {
      if (runId === refreshRunRef.current) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    void loadTabs()
  }, [loadTabs])

  useEffect(() => {
    setTabs((prev) =>
      prev.map((tab) => {
        const key = buildCanonicalOpenTabKey(tab.url)
        const bookmarkedFolder = key ? bookmarkLookup.get(key) : undefined
        const bookmarked = Boolean(bookmarkedFolder)
        if (tab.bookmarked === bookmarked && tab.bookmarkedFolder === bookmarkedFolder) {
          return tab
        }
        return { ...tab, bookmarked, bookmarkedFolder }
      })
    )
  }, [bookmarkLookup])

  useEffect(() => {
    if (!permissionGranted || typeof chrome === 'undefined' || !chrome.tabs) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      clearTimeout(timer)
      timer = setTimeout(() => void loadTabs(true), 80)
    }
    chrome.tabs.onCreated?.addListener(schedule)
    chrome.tabs.onUpdated?.addListener(schedule)
    chrome.tabs.onRemoved?.addListener(schedule)
    chrome.tabs.onActivated?.addListener(schedule)
    return () => {
      clearTimeout(timer)
      chrome.tabs.onCreated?.removeListener(schedule)
      chrome.tabs.onUpdated?.removeListener(schedule)
      chrome.tabs.onRemoved?.removeListener(schedule)
      chrome.tabs.onActivated?.removeListener(schedule)
    }
  }, [permissionGranted, loadTabs])

  useEffect(() => {
    window.requestAnimationFrame(() => {
      filterInputRef.current?.focus({ preventScroll: true })
    })
  }, [])

  const filteredTabs = useMemo(() => filterOpenWindowTabs(tabs, query), [tabs, query])
  const tabEntries = useListExit(filteredTabs, (tab) => String(tab.tabId), query)
  const listRef = useSearchResultScroll(query, activeIndex, loading)
  const listAreaRef = useScrollAreaRef(listRef)
  const activeTab = filteredTabs[activeIndex]

  useEffect(() => {
    setActiveIndex((prev) => (filteredTabs.length ? Math.min(prev, filteredTabs.length - 1) : 0))
  }, [filteredTabs.length])

  const allVisibleSelected =
    filteredTabs.length > 0 && filteredTabs.every((tab) => selectedIds.has(tab.tabId))

  const selectedTabs = useMemo(
    () => tabs.filter((tab) => selectedIds.has(tab.tabId)),
    [tabs, selectedIds]
  )

  useEffect(() => {
    if (pendingArchive && selectedTabs.length === 0) {
      setPendingArchive(null)
    }
  }, [pendingArchive, selectedTabs.length])

  const archivePreview = useMemo(() => {
    if (!pendingArchive || selectedTabs.length === 0) return null
    return buildOpenTabsArchivePreview({
      tabs: selectedTabs,
      parentId: pendingArchive.parentId,
      targetFolderTitle: pendingArchive.targetFolderTitle,
      folderTitle: pendingArchive.folderTitle,
      createSubfolder: pendingArchive.createSubfolder,
      tabGroups: pendingArchive.tabGroups,
      tabGroupWarning: pendingArchive.tabGroupWarning
    })
  }, [pendingArchive, selectedTabs])

  const folderMap = useMemo(() => {
    const map = new Map<string, (typeof selectableFolders)[number]>()
    for (const folder of selectableFolders) map.set(folder.id, folder)
    return map
  }, [selectableFolders])

  const pickerState = useMemo<PopupFolderPickerState>(() => {
    const keyword = folderQuery.trim().toLowerCase()
    const treeOptions: PopupFolderTreeOptionViewModel[] = []
    let hiddenAboveDepth: number | null = null
    for (const folder of selectableFolders) {
      if (!keyword) {
        if (hiddenAboveDepth !== null && folder.depth > hiddenAboveDepth) {
          continue
        }
        hiddenAboveDepth = null
      } else if (!folder.title.toLowerCase().includes(keyword) && !folder.path.toLowerCase().includes(keyword)) {
        continue
      }
      const hasChildren = folder.folderCount > 0
      const expanded = Boolean(keyword) || !collapsedIds.has(folder.id)
      if (!keyword && hasChildren && !expanded) {
        hiddenAboveDepth = folder.depth
      }
      treeOptions.push({
        badges: [],
        depth: keyword ? 0 : folder.depth,
        disabled: operationBusy,
        expanded,
        hasChildren,
        id: folder.id,
        mode: 'move',
        path: folder.path,
        rowCurrent: false,
        selected: false,
        title: folder.title,
        toggleLabel: expanded ? `收起 ${folder.title}` : `展开 ${folder.title}`
      })
    }
    return {
      empty: treeOptions.length ? null : { message: keyword ? '未找到匹配文件夹' : '暂无可选文件夹' },
      mode: 'move',
      query: folderQuery,
      treeOptions
    }
  }, [selectableFolders, folderQuery, collapsedIds, operationBusy])

  useEffect(() => () => { previewRequestRef.current += 1 }, [])

  const cancelArchivePreview = useCallback(() => {
    previewRequestRef.current += 1
    setPendingArchive(null)
  }, [])

  const closePanel = useCallback((restoreFocus = true) => {
    previewRequestRef.current += 1
    setPickerOpen(false)
    setPopupOpenTabsOpen(false)
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        document.getElementById('popup-open-tabs-toggle')?.focus({ preventScroll: true })
      })
    }
  }, [])

  const handleRequestPermission = () => {
    setError('')
    void requestOpenTabsPermissionGrant()
      .then((granted) => {
        setPermissionGranted(granted)
        if (granted) {
          setLoading(true)
          void loadTabs(true)
        } else {
          setError('未授予标签页读取权限，无法列出当前窗口标签页。')
        }
      })
      .catch((reason) => {
        console.warn('[PopupOpenTabsPanel] requestOpenTabsPermissionGrant failed', reason)
        setError(reason instanceof Error ? reason.message : '申请标签页权限失败。')
      })
  }

  const handleSwitchTab = useCallback(async (tab: OpenWindowTabItem) => {
    setError('')
    try {
      await activateOpenWindowTab(tab.tabId, tab.windowId)
      closeTransientPopup()
    } catch (reason) {
      console.warn('[PopupOpenTabsPanel] activateOpenWindowTab failed', reason)
      setError(reason instanceof Error ? reason.message : '切换标签页失败。')
    }
  }, [])

  const handleCloseTab = useCallback(async (tab: OpenWindowTabItem) => {
    setBusyTabId(tab.tabId)
    setError('')
    try {
      await closeOpenWindowTab(tab.tabId)
      setTabs((prev) => prev.filter((item) => item.tabId !== tab.tabId))
      setSelectedIds((prev) => {
        const next = new Set(prev)
        next.delete(tab.tabId)
        return next
      })
    } catch (reason) {
      console.warn('[PopupOpenTabsPanel] closeOpenWindowTab failed', reason)
      setError(reason instanceof Error ? reason.message : '关闭标签页失败。')
    } finally {
      setBusyTabId(null)
    }
  }, [])

  const handleQuickSaveTab = useCallback(async (tab: OpenWindowTabItem) => {
    setBusyTabId(tab.tabId)
    setError('')
    try {
      const cleanedUrl = cleanTrackingUrl(tab.url).cleanedUrl
      await chrome.bookmarks.create({
        parentId: '1',
        title: tab.title,
        url: cleanedUrl
      })
      refreshPopupBookmarks()
      popupActivities.publish({ id: `open-tabs-save-${tab.tabId}-${Date.now()}`, type: 'success', message: `已收藏：${tab.title}` })
    } catch (reason) {
      console.warn('[PopupOpenTabsPanel] quick save tab failed', reason)
      setError(reason instanceof Error ? reason.message : '收藏标签页失败。')
    } finally {
      setBusyTabId(null)
    }
  }, [])

  const handleAddReadLater = useCallback(async (tab: OpenWindowTabItem) => {
    setBusyTabId(tab.tabId)
    setError('')
    try {
      const cleanedUrl = cleanTrackingUrl(tab.url).cleanedUrl
      const result = await enqueueReadLaterItem({
        title: tab.title,
        url: cleanedUrl
      })
      popupActivities.publish({
        id: `open-tabs-rl-${tab.tabId}-${Date.now()}`,
        type: 'success',
        message: result.duplicate ? `已在稍后阅读：${tab.title}` : `已加入稍后阅读：${tab.title}`
      })
    } catch (reason) {
      console.warn('[PopupOpenTabsPanel] addReadLaterItem failed', reason)
      setError(reason instanceof Error ? reason.message : '加入稍后阅读失败。')
    } finally {
      setBusyTabId(null)
    }
  }, [])

  const handleOpenArchivePreview = useCallback(
    async (options: { parentId?: string; folderTitle?: string; folderPath?: string; createSubfolder: boolean }) => {
      if (!selectedTabs.length || operationBusy) return
      setPickerOpen(false)
      setError('')
      const requestId = ++previewRequestRef.current
      const nextPending = await buildPendingArchiveRequest(options)
      if (nextPending && requestId === previewRequestRef.current) setPendingArchive(nextPending)
    },
    [operationBusy, selectedTabs.length]
  )

  const handleConfirmArchive = useCallback(async () => {
    if (!pendingArchive || !archivePreview || !selectedTabs.length || operationBusy) return
    previewRequestRef.current += 1
    setError('')
    const outcome = await confirmOpenTabsArchiveAction({
      pendingArchive,
      archivePreview,
      selectedTabs,
      closeAfterArchive
    })
    if (outcome.outcome === 'archived' || outcome.outcome === 'retained') {
      setPendingArchive(null)
      setSelectedIds(new Set())
      await loadTabs(true, { preserveError: false })
      return
    }
    if (outcome.outcome === 'target-missing') {
      setPendingArchive(null)
      setError(outcome.error)
      return
    }
    if (outcome.outcome === 'target-changed') {
      setPendingArchive(outcome.updatedPending)
      return
    }
    if (outcome.outcome === 'error') {
      setError(outcome.error)
    }
  }, [archivePreview, closeAfterArchive, loadTabs, operationBusy, pendingArchive, selectedTabs])

  const handleViewArchiveResult = useCallback(async () => {
    const targetFolderId = archiveFeedback?.result.folderId
    if (!targetFolderId || operationBusy) return
    await viewOpenTabsArchiveResultAction(targetFolderId, () => closePanel(false))
  }, [archiveFeedback, closePanel, operationBusy])

  const handleUndoArchive = useCallback(async () => {
    if (!archiveFeedback || archiveFeedback.undoResult || operationBusy) return
    setError('')
    const executed = await undoOpenTabsArchiveAction(archiveFeedback)
    if (executed) {
      await loadTabs(true, { preserveError: false })
    }
  }, [archiveFeedback, loadTabs, operationBusy])

  const handleFilterKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (composingRef.current || event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      if (pendingArchive && !operationBusy) {
        cancelArchivePreview()
        return
      }
      if (query) {
        previewRequestRef.current += 1
        setQuery('')
        setActiveIndex(0)
      } else {
        closePanel(true)
      }
      return
    }
    if (event.key === 'ArrowDown' && filteredTabs.length) {
      event.preventDefault()
      setActiveIndex((prev) => (prev + 1) % filteredTabs.length)
      return
    }
    if (event.key === 'ArrowUp' && filteredTabs.length) {
      event.preventDefault()
      setActiveIndex((prev) => (prev - 1 + filteredTabs.length) % filteredTabs.length)
      return
    }
    if (event.key === 'Enter' && filteredTabs[activeIndex]) {
      event.preventDefault()
      void handleSwitchTab(filteredTabs[activeIndex])
    }
  }

  return (
    <section
      id="popup-open-tabs-panel"
      aria-label="当前窗口标签页台"
      className={cx(
        'popup-surface flex min-h-0 flex-col overflow-hidden border-0 bg-ds-surface-1 text-ds-text-primary',
        className
      )}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !pickerOpen) {
          event.preventDefault()
          event.stopPropagation()
          if (pendingArchive && !operationBusy) {
            cancelArchivePreview()
            return
          }
          closePanel(true)
        }
      }}
    >
      <header className="flex min-w-0 items-center gap-2 border-b border-ds-border-subtle bg-ds-surface-2 px-3 py-2 @max-[420px]/popup:gap-1.5 @max-[420px]/popup:px-2">
        <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold text-ds-text-primary">
          <Icon name="Layers" size={14} className="text-ds-accent-text" aria-hidden="true" />
          <span className="@max-[420px]/popup:hidden">窗口标签</span>
          <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-ds-surface-3 px-1 font-mono text-[10px] font-semibold tabular-nums text-ds-text-secondary">
            <RollingNumber text={tabs.length} />
          </span>
        </span>
        <input
          ref={filterInputRef}
          id="popup-open-tabs-filter"
          type="text"
          value={query}
          autoComplete="off"
          spellCheck={false}
          placeholder="检索标题或域名，回车直切"
          aria-label="检索当前窗口标签页"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={Boolean(filteredTabs.length && !loading)}
          aria-controls="popup-open-tabs-list"
          aria-activedescendant={activeTab && !loading ? `popup-open-tab-${activeTab.tabId}` : undefined}
          className="h-7 min-w-0 flex-1 rounded-ds-sm border-0 bg-ds-app px-2.5 text-xs text-ds-text-primary shadow-[var(--ds-shadow-trough)] placeholder:text-ds-text-muted outline-none transition-[background-color,box-shadow] duration-ds-fast ease-ds-standard hover:bg-ds-hover focus:bg-ds-surface-1 focus:shadow-[var(--ds-shadow-trough),inset_0_0_0_2px_var(--ds-accent-soft)]"
          onChange={(event) => {
            setQuery(event.target.value)
            setActiveIndex(0)
          }}
          onCompositionStart={() => { composingRef.current = true }}
          onCompositionEnd={() => { composingRef.current = false }}
          onKeyDown={handleFilterKeyDown}
        />
        <Tooltip content="返回书签 (Esc)" side="bottom">
          <Button
            id="popup-open-tabs-close"
            size="icon-sm"
            variant="ghost"
            aria-label="收起窗口标签页台"
            onClick={() => closePanel(true)}
          >
            <Icon name="X" size={14} aria-hidden="true" />
          </Button>
        </Tooltip>
      </header>

      {error ? (
        <div className="border-b border-ds-danger/25 bg-ds-danger-soft px-3 py-1.5">
          <StatusMessage tone="error" className="text-xs">
            {error}
          </StatusMessage>
        </div>
      ) : null}

      <PopupOpenTabsArchiveFeedback
        state={archivePreview ? null : archiveFeedback}
        undoing={undoing}
        busy={operationBusy}
        onViewResult={() => void handleViewArchiveResult()}
        onUndo={() => void handleUndoArchive()}
        onDismiss={() => dismissPopupOpenTabsArchiveState()}
      />

      {permissionGranted === false ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <span className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-ds-surface-2 text-ds-text-secondary">
            <Icon name="Layers" size={18} aria-hidden="true" />
          </span>
          <p className="m-0 text-xs font-medium text-ds-text-secondary">
            需授权读取标签页以检索与归档当前窗口
          </p>
          <Button
            id="popup-open-tabs-grant-btn"
            size="sm"
            variant="primary"
            onClick={handleRequestPermission}
          >
            授权读取标签页
          </Button>
        </div>
      ) : loading ? (
        <div className="min-h-0 flex-1" aria-busy="true" />
      ) : archivePreview ? (
        <PopupOpenTabsArchivePreview
          preview={archivePreview}
          targetChangedHint={pendingArchive?.targetChangedHint}
          closeAfterArchive={closeAfterArchive}
          busy={operationBusy}
          onToggleCloseAfterArchive={setCloseAfterArchive}
          onCancel={cancelArchivePreview}
          onConfirm={() => void handleConfirmArchive()}
        />
      ) : tabEntries.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-4">
          <EmptyState
            size="card"
            icon={query ? 'Search' : 'Globe'}
            title={query ? '未找到匹配的打开标签页' : '当前窗口暂无可归档网页标签页'}
            description={query ? '换个关键词试试，或清空筛选查看全部标签页。' : undefined}
            live={Boolean(query)}
            actions={query ? (
              <Button size="sm" variant="secondary" type="button" onClick={() => setQuery('')}>
                清空筛选
              </Button>
            ) : undefined}
          />
        </div>
      ) : (
        <div ref={listAreaRef} id="popup-open-tabs-list" role="listbox" aria-label="当前窗口标签页列表" className="ds-scrollbar min-h-0 flex-1 overflow-y-auto p-1.5 [scrollbar-gutter:stable]">
          <div className="grid">
            {tabEntries.map((entry) => {
              const tab = entry.item
              const selected = selectedIds.has(tab.tabId)
              const active = !entry.exiting && tab.tabId === activeTab?.tabId
              const isBusy = entry.exiting || busyTabId === tab.tabId || archiving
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
                      id={`popup-open-tab-${tab.tabId}`}
                      role="option"
                      aria-selected={active}
                      aria-label={`${tab.title} · ${tab.domain || tab.url}`}
                      data-open-tab-row={tab.tabId}
                      data-exiting={entry.exiting ? 'true' : 'false'}
                      data-active={active ? 'true' : undefined}
                      data-selected={selected ? 'true' : undefined}
                      data-busy={isBusy ? 'true' : undefined}
                      onMouseMove={() => {
                        if (!active && !entry.exiting) setActiveIndex(filteredTabs.indexOf(tab))
                      }}
                      className={cx(
                        'open-tabs-row flex min-h-[44px] min-w-0 items-center gap-2 rounded-ds-sm border-0 px-2 py-1 transition-colors duration-ds-fast @max-[420px]/popup:gap-1.5 @max-[420px]/popup:px-1.5',
                        active && 'bg-ds-hover',
                        selected && 'bg-ds-selected'
                      )}
                    >
                      <button
                        type="button"
                        disabled={archiving || entry.exiting}
                        data-open-tab-select={tab.tabId}
                        aria-label={`${selected ? '取消勾选' : '勾选'}标签页：${tab.title}`}
                        aria-pressed={selected}
                        onClick={() => {
                          setSelectedIds((prev) => {
                            const next = new Set(prev)
                            if (next.has(tab.tabId)) next.delete(tab.tabId)
                            else next.add(tab.tabId)
                            return next
                          })
                        }}
                        className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs border-0 bg-transparent p-0 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus"
                      >
                        <span className={CHECKBOX_CLASS} data-checked={selected ? 'true' : undefined} aria-hidden="true">
                          <Icon name="Check" size={10} aria-hidden="true" />
                        </span>
                      </button>

                      <button
                        type="button"
                        data-open-tab-switch={tab.tabId}
                        title={`切换到标签页：${tab.title}`}
                        onClick={() => void handleSwitchTab(tab)}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left text-ds-text-primary outline-none focus-visible:underline"
                      >
                        <TabFavicon url={tab.url} favIconUrl={tab.favIconUrl} />
                        <span className="grid min-w-0 flex-1 gap-0.5">
                          <span className="truncate text-xs font-semibold leading-tight text-ds-text-primary">
                            {tab.title}
                          </span>
                          <span className="flex min-w-0 items-center gap-1.5 text-[11px] leading-tight text-ds-text-muted">
                            <span className="min-w-0 truncate">{tab.domain || tab.url}</span>
                            {tab.bookmarked ? (
                              <span
                                data-open-tab-bookmarked="true"
                                title={tab.bookmarkedFolder ? `已收藏于 ${tab.bookmarkedFolder}` : '已收藏'}
                                className="inline-flex h-4 shrink-0 items-center rounded-ds-xs border border-ds-success/40 bg-ds-success-soft px-1 text-[10px] font-medium leading-none text-ds-success-text"
                              >
                                已收藏
                              </span>
                            ) : null}
                            {tab.active ? (
                              <span className="inline-flex h-4 shrink-0 items-center rounded-ds-xs border border-ds-border-subtle bg-ds-surface-3 px-1 text-[10px] font-medium leading-none text-ds-text-secondary">
                                当前
                              </span>
                            ) : null}
                          </span>
                        </span>
                      </button>

                      <div className="open-tabs-row-actions flex shrink-0 items-center gap-0.5">
                        {!tab.bookmarked ? (
                          <Tooltip content="收藏到书签栏" side="top">
                            <button
                              type="button"
                              disabled={isBusy}
                              data-open-tab-action="save"
                              aria-label={`收藏标签页：${tab.title}`}
                              onClick={() => void handleQuickSaveTab(tab)}
                              className={ROW_ACTION_BTN_CLASS}
                            >
                              <Icon name="BookmarkPlus" size={14} aria-hidden="true" />
                            </button>
                          </Tooltip>
                        ) : null}
                        <Tooltip content="加入稍后阅读" side="top">
                          <button
                            type="button"
                            disabled={isBusy}
                            data-open-tab-action="read-later"
                            aria-label={`稍后阅读：${tab.title}`}
                            onClick={() => void handleAddReadLater(tab)}
                            className={ROW_ACTION_BTN_CLASS}
                          >
                            <Icon name="Clock" size={13} aria-hidden="true" />
                          </button>
                        </Tooltip>
                        <Tooltip content="关闭此标签页" side="top">
                          <button
                            type="button"
                            disabled={isBusy}
                            data-open-tab-action="close"
                            aria-label={`关闭标签页：${tab.title}`}
                            onClick={() => void handleCloseTab(tab)}
                            className={cx(ROW_ACTION_BTN_CLASS, 'hover:bg-ds-danger-soft hover:text-ds-danger-text')}
                          >
                            <Icon name="X" size={13} aria-hidden="true" />
                          </button>
                        </Tooltip>
                      </div>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {permissionGranted && !archivePreview ? (
        <footer className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-ds-border-subtle bg-ds-surface-2 px-3 py-2 @max-[420px]/popup:gap-1.5 @max-[420px]/popup:px-2">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              id="popup-open-tabs-select-all"
              size="sm"
              variant="secondary"
              disabled={!filteredTabs.length || operationBusy}
              onClick={() => {
                if (allVisibleSelected) {
                  setSelectedIds(new Set())
                } else {
                  setSelectedIds(new Set(filteredTabs.map((t) => t.tabId)))
                }
              }}
            >
              <StableLabel text={allVisibleSelected ? '取消全选' : '全选'} reserve={['取消全选', '全选']} />
            </Button>
            <span className="text-xs tabular-nums text-ds-text-secondary">
              已选 <strong className="inline-block min-w-[2ch] text-right font-semibold text-ds-text-primary"><RollingNumber text={selectedIds.size} /></strong>
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              id="popup-open-tabs-close-toggle"
              aria-pressed={closeAfterArchive}
              disabled={operationBusy}
              onClick={() => setCloseAfterArchive((prev) => !prev)}
              className={cx(
                'inline-flex h-7 cursor-pointer items-center gap-1 rounded-ds-sm border-0 px-2 text-xs font-medium outline-none transition-colors duration-ds-fast focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus',
                closeAfterArchive
                  ? 'bg-ds-accent-soft text-ds-accent-text'
                  : 'bg-ds-surface-3 text-ds-text-secondary hover:bg-ds-active hover:text-ds-text-primary'
              )}
            >
              <Icon name="Check" size={12} className={cx(!closeAfterArchive && 'opacity-35')} aria-hidden="true" />
              <span>归档并关闭</span>
            </button>

            <Popover
              id="popup-open-tabs-folder-popover"
              open={pickerOpen}
              onOpenChange={(nextOpen) => {
                setPickerOpen(nextOpen)
                if (!nextOpen) return
                previewRequestRef.current += 1
                setFolderQuery('')
              }}
              align="end"
              side="top"
              sideOffset={6}
              collisionPadding={8}
              keepMounted={false}
              showArrow={false}
              popupClassName="w-[min(264px,calc(100vw-24px))] max-w-none gap-2 p-2"
              trigger={
                <Button
                  id="popup-open-tabs-archive-trigger"
                  size="sm"
                  variant="primary"
                  disabled={!selectedTabs.length || operationBusy}
                >
                  <Icon name="Folder" size={13} aria-hidden="true" />
                  <StableLabel text={archiving ? '归档中…' : '存入文件夹…'} reserve={['归档中…', '存入文件夹…']} />
                </Button>
              }
            >
              <Button
                id="popup-open-tabs-snapshot-folder-btn"
                size="sm"
                variant="secondary"
                className="w-full justify-start gap-1.5 text-xs"
                disabled={operationBusy}
                onClick={() => void handleOpenArchivePreview({ createSubfolder: true })}
              >
                <Icon name="FolderPlus" size={13} aria-hidden="true" />
                <span>新建时间戳快照文件夹</span>
              </Button>
              <Input
                value={folderQuery}
                onValueChange={setFolderQuery}
                placeholder="搜索现有文件夹…"
                aria-label="搜索目标文件夹"
                className="h-7 text-xs"
              />
              <div ref={scrollAreaRef} role="tree" aria-label="选择目标文件夹" className="ds-scrollbar max-h-[180px] overflow-y-auto [scrollbar-gutter:stable]">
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
                      void handleOpenArchivePreview({
                        parentId: folder.id,
                        folderTitle: folder.title,
                        folderPath: folder.path,
                        createSubfolder: false
                      })
                    }
                  }}
                />
              </div>
            </Popover>
          </div>
        </footer>
      ) : null}
    </section>
  )
}
