import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'
import { extractBookmarkData } from '../../../shared/bookmark-tree'
import { getBookmarkTree } from '../../../shared/bookmarks-api'
import { STORAGE_KEYS } from '../../../shared/constants'
import {
  getActiveNewTabWorkspace,
  normalizeNewTabWorkspaceSettings,
  type NewTabWorkspaceSettings
} from '../../../shared/newtab-workspace-settings'
import { getLocalStorage } from '../../../shared/storage'
import {
  openBookmarksInChromeTabGroup,
  openBookmarksInTabGroup
} from '../../../shared/tab-session-bookmarks'
import { Button } from '../../../ui/base/Button'
import { cx } from '../../../ui/base/utils'
import { Icon } from '../../../ui/icons/Icon'
import { persistNewtabWorkspaceMutation } from '../../newtab-workspace-persistence'
import { buildSpeedDialItems } from '../../speed-dial'
import type { SpeedDialItem } from '../../speed-dial-types'
import { BookmarkIconShell } from '../BookmarkIconShell'
import type { NewtabWidgetToastTone } from '../NewtabWidgetToastOverlay'
import {
  buildWidgetBookmarkFavicon,
  createChromeTab,
  openHttpLinkFromWidget,
  type NewTabBookmarkItem,
  type NewTabRecordOpenHandler
} from './types'

const DRAG_ACTIVATION_DISTANCE_PX = 6

export interface PinnedUndoUnpinSnapshot {
  bookmarkId: string
  title: string
  index: number
}

export interface UseSpacesPinnedStateOptions {
  bookmarks?: readonly NewTabBookmarkItem[]
  workspaceSettings?: NewTabWorkspaceSettings
  onNotify: (
    text: string,
    tone?: NewtabWidgetToastTone,
    options?: {
      durationMs?: number
      undoUnpin?: PinnedUndoUnpinSnapshot | null
    }
  ) => void
}

function moveIdInArray(ids: string[], sourceId: string, targetId: string): string[] {
  const sourceIndex = ids.indexOf(sourceId)
  const targetIndex = ids.indexOf(targetId)
  if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) {
    return ids
  }
  const next = ids.slice()
  const [moved] = next.splice(sourceIndex, 1)
  next.splice(targetIndex, 0, moved)
  return next
}

function arraysEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

export function useSpacesPinnedState({
  bookmarks,
  workspaceSettings,
  onNotify
}: UseSpacesPinnedStateOptions) {
  const [localWorkspaceSettings, setLocalWorkspaceSettings] = useState<NewTabWorkspaceSettings>(() =>
    normalizeNewTabWorkspaceSettings(workspaceSettings ?? null)
  )
  const [workspaceHydrated, setWorkspaceHydrated] = useState(() => workspaceSettings !== undefined)
  const [fallbackBookmarks, setFallbackBookmarks] = useState<NewTabBookmarkItem[]>([])
  const [optimisticPinnedIds, setOptimisticPinnedIds] = useState<string[] | null>(null)
  const [openingGroup, setOpeningGroup] = useState(false)
  const [reordering, setReordering] = useState(false)

  const mountedRef = useRef(true)
  const hasExternalWorkspaceSettings = workspaceSettings !== undefined
  const hasExternalBookmarks = bookmarks !== undefined

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (hasExternalWorkspaceSettings) {
      setWorkspaceHydrated(true)
      return
    }
    let cancelled = false
    const loadSettings = async () => {
      if (typeof chrome === 'undefined' || typeof chrome.storage?.local?.get !== 'function') {
        if (!cancelled && mountedRef.current) {
          setWorkspaceHydrated(true)
        }
        return
      }
      try {
        const stored = await getLocalStorage([STORAGE_KEYS.newTabWorkspaceSettings])
        if (!cancelled && mountedRef.current) {
          setLocalWorkspaceSettings(
            normalizeNewTabWorkspaceSettings(stored[STORAGE_KEYS.newTabWorkspaceSettings])
          )
          setWorkspaceHydrated(true)
        }
      } catch {
        if (!cancelled && mountedRef.current) {
          setWorkspaceHydrated(true)
        }
      }
    }

    void loadSettings()

    const storageOnChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    if (!storageOnChanged) {
      return () => {
        cancelled = true
      }
    }

    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (
        areaName !== 'local' ||
        !(STORAGE_KEYS.newTabWorkspaceSettings in changes) ||
        !mountedRef.current
      ) {
        return
      }
      setLocalWorkspaceSettings(
        normalizeNewTabWorkspaceSettings(changes[STORAGE_KEYS.newTabWorkspaceSettings]?.newValue)
      )
      setWorkspaceHydrated(true)
      setOptimisticPinnedIds(null)
    }

    storageOnChanged.addListener(handleStorageChanged)
    return () => {
      cancelled = true
      storageOnChanged.removeListener(handleStorageChanged)
    }
  }, [hasExternalWorkspaceSettings])

  useEffect(() => {
    if (hasExternalWorkspaceSettings) {
      setOptimisticPinnedIds(null)
    }
  }, [hasExternalWorkspaceSettings, workspaceSettings])

  useEffect(() => {
    if (hasExternalBookmarks) {
      return
    }
    let cancelled = false
    const loadBookmarks = async () => {
      if (typeof chrome === 'undefined' || typeof chrome.bookmarks?.getTree !== 'function') {
        return
      }
      try {
        const tree = await getBookmarkTree()
        if (cancelled || !mountedRef.current) {
          return
        }
        const extracted = extractBookmarkData(tree[0])
        setFallbackBookmarks(
          extracted.bookmarks.map((entry) => ({
            id: entry.id,
            title: entry.title,
            url: entry.url,
            dateAdded: entry.dateAdded,
            parentId: entry.parentId
          }))
        )
      } catch {
      }
    }

    void loadBookmarks()

    const bookmarksApi = typeof chrome !== 'undefined' ? chrome.bookmarks : undefined
    const handleChanged = () => {
      if (!cancelled && mountedRef.current) {
        void loadBookmarks()
      }
    }
    bookmarksApi?.onCreated?.addListener(handleChanged)
    bookmarksApi?.onRemoved?.addListener(handleChanged)
    bookmarksApi?.onChanged?.addListener(handleChanged)
    bookmarksApi?.onImportEnded?.addListener(handleChanged)
    return () => {
      cancelled = true
      bookmarksApi?.onCreated?.removeListener(handleChanged)
      bookmarksApi?.onRemoved?.removeListener(handleChanged)
      bookmarksApi?.onChanged?.removeListener(handleChanged)
      bookmarksApi?.onImportEnded?.removeListener(handleChanged)
    }
  }, [hasExternalBookmarks])

  const effectiveWorkspaceSettings = useMemo(() => {
    return hasExternalWorkspaceSettings
      ? normalizeNewTabWorkspaceSettings(workspaceSettings)
      : localWorkspaceSettings
  }, [hasExternalWorkspaceSettings, localWorkspaceSettings, workspaceSettings])

  const activePinnedIds = useMemo(() => {
    if (optimisticPinnedIds !== null) {
      return optimisticPinnedIds
    }
    return getActiveNewTabWorkspace(effectiveWorkspaceSettings).pinnedIds
  }, [effectiveWorkspaceSettings, optimisticPinnedIds])

  const effectiveBookmarks = hasExternalBookmarks ? bookmarks ?? [] : fallbackBookmarks

  const bookmarkMap = useMemo(() => {
    const lookup = new Map<string, NewTabBookmarkItem>()
    for (const bookmark of effectiveBookmarks) {
      const normalizedId = String(bookmark.id || '').trim()
      if (normalizedId && !lookup.has(normalizedId)) {
        lookup.set(normalizedId, bookmark)
      }
    }
    return lookup
  }, [effectiveBookmarks])

  const pinnedItems = useMemo(() => {
    return buildSpeedDialItems({
      pinnedIds: activePinnedIds,
      bookmarks: bookmarkMap,
      limit: 16
    })
  }, [activePinnedIds, bookmarkMap])

  const persistReorder = useCallback(
    async (originalIds: string[], finalIds: string[], announceMessage?: string) => {
      if (arraysEqual(originalIds, finalIds)) {
        return
      }
      setOptimisticPinnedIds(finalIds)
      setReordering(true)
      try {
        const updated = await persistNewtabWorkspaceMutation({
          type: 'reorder',
          originalIds,
          finalIds
        })
        if (!mountedRef.current) {
          return
        }
        if (!hasExternalWorkspaceSettings) {
          setLocalWorkspaceSettings(updated)
        }
        setOptimisticPinnedIds(getActiveNewTabWorkspace(updated).pinnedIds)
        if (announceMessage) {
          onNotify(announceMessage, 'info')
        }
      } catch {
        if (mountedRef.current) {
          setOptimisticPinnedIds(null)
          onNotify('保存固定入口顺序失败，请重试。', 'error')
        }
      } finally {
        if (mountedRef.current) {
          setReordering(false)
        }
      }
    },
    [hasExternalWorkspaceSettings, onNotify]
  )

  const unpinBookmark = useCallback(
    async (item: SpeedDialItem, index: number) => {
      const nextPinnedIds = activePinnedIds.filter((id) => id !== item.id)
      setOptimisticPinnedIds(nextPinnedIds)
      try {
        const updated = await persistNewtabWorkspaceMutation({
          type: 'pin',
          bookmarkId: item.id,
          pinned: false
        })
        if (!mountedRef.current) {
          return
        }
        if (!hasExternalWorkspaceSettings) {
          setLocalWorkspaceSettings(updated)
        }
        setOptimisticPinnedIds(getActiveNewTabWorkspace(updated).pinnedIds)
        onNotify(`已取消固定「${item.title}」`, 'info', {
          durationMs: 8000,
          undoUnpin: {
            bookmarkId: item.id,
            title: item.title,
            index
          }
        })
      } catch {
        if (mountedRef.current) {
          setOptimisticPinnedIds(null)
          onNotify('取消固定失败，请重试。', 'error')
        }
      }
    },
    [activePinnedIds, hasExternalWorkspaceSettings, onNotify]
  )

  const restorePinnedBookmark = useCallback(
    async (snapshot: PinnedUndoUnpinSnapshot) => {
      try {
        const updated = await persistNewtabWorkspaceMutation({
          type: 'pin',
          bookmarkId: snapshot.bookmarkId,
          pinned: true,
          index: snapshot.index
        })
        if (!mountedRef.current) {
          return
        }
        if (!hasExternalWorkspaceSettings) {
          setLocalWorkspaceSettings(updated)
        }
        setOptimisticPinnedIds(getActiveNewTabWorkspace(updated).pinnedIds)
        onNotify(`已恢复固定「${snapshot.title}」`, 'success')
      } catch {
        if (mountedRef.current) {
          onNotify('恢复固定入口失败，请重试。', 'error')
        }
      }
    },
    [hasExternalWorkspaceSettings, onNotify]
  )

  const openAllPinnedInTabGroup = useCallback(async () => {
    if (openingGroup || pinnedItems.length === 0) {
      return
    }
    setOpeningGroup(true)
    try {
      const openOptions = {
        bookmarks: pinnedItems.map((item) => ({ title: item.title, url: item.url })),
        groupTitle: '固定入口'
      }
      const result =
        typeof chrome !== 'undefined' && typeof chrome.tabs?.create === 'function'
          ? await openBookmarksInChromeTabGroup(openOptions, createChromeTab)
          : await openBookmarksInTabGroup(openOptions, {
              createTab: async (tabOptions) => (await createChromeTab(tabOptions)) || {}
            })
      if (!mountedRef.current) {
        return
      }
      if (result.openedCount <= 0) {
        onNotify('暂无可打开的固定入口网页。', 'error')
      } else if (result.grouped) {
        onNotify(`已在标签页组「固定入口」中打开 ${result.openedCount} 个网页`, 'success')
      } else {
        onNotify(`已打开 ${result.openedCount} 个固定入口网页`, 'success')
      }
    } catch {
      if (mountedRef.current) {
        onNotify('标签页组打开失败，请重试。', 'error')
      }
    } finally {
      if (mountedRef.current) {
        setOpeningGroup(false)
      }
    }
  }, [onNotify, openingGroup, pinnedItems])

  return {
    workspaceHydrated,
    pinnedItems,
    bookmarkMap,
    openingGroup,
    reordering,
    persistReorder,
    unpinBookmark,
    restorePinnedBookmark,
    openAllPinnedInTabGroup
  }
}

export interface SpacesPinnedTabProps {
  hydrated: boolean
  items: readonly SpeedDialItem[]
  bookmarkMap: ReadonlyMap<string, NewTabBookmarkItem>
  reordering: boolean
  openInNewTab: boolean
  onOpenBookmarkMenu?: (bookmark: NewTabBookmarkItem, event: ReactMouseEvent<HTMLElement>) => void
  onRecordOpen?: NewTabRecordOpenHandler
  onReorder: (originalIds: string[], finalIds: string[], announceMessage?: string) => Promise<void>
  onUnpin: (item: SpeedDialItem, index: number) => Promise<void>
  onLinkError: (message: string) => void
}

export function SpacesPinnedTab({
  hydrated,
  items,
  bookmarkMap,
  reordering,
  openInNewTab,
  onOpenBookmarkMenu,
  onRecordOpen,
  onReorder,
  onUnpin,
  onLinkError
}: SpacesPinnedTabProps) {
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [previewOrderIds, setPreviewOrderIds] = useState<string[] | null>(null)
  const gridRef = useRef<HTMLUListElement | null>(null)
  const suppressClickIdRef = useRef<string | null>(null)
  const dragCleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.()
      dragCleanupRef.current = null
    }
  }, [])

  const renderedItems = useMemo(() => {
    if (!previewOrderIds) {
      return items
    }
    const byId = new Map(items.map((item) => [item.id, item]))
    const ordered: SpeedDialItem[] = []
    for (const id of previewOrderIds) {
      const item = byId.get(id)
      if (item) {
        ordered.push(item)
      }
    }
    for (const item of items) {
      if (!previewOrderIds.includes(item.id)) {
        ordered.push(item)
      }
    }
    return ordered
  }, [items, previewOrderIds])

  const handleTileKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>, item: SpeedDialItem, index: number) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) {
        return
      }
      const hasModifier = event.altKey || event.shiftKey
      if (!hasModifier || event.ctrlKey || event.metaKey) {
        return
      }
      let delta = 0
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        delta = -1
      } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        delta = 1
      }
      if (delta === 0) {
        return
      }
      if (event.altKey) {
        event.preventDefault()
        event.stopPropagation()
      }
      if (items.length < 2 || (event.altKey && event.shiftKey)) {
        return
      }
      const targetIndex = index + delta
      if (targetIndex < 0 || targetIndex >= items.length) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      const originalIds = items.map((entry) => entry.id)
      const nextIds = originalIds.slice()
      const [moved] = nextIds.splice(index, 1)
      nextIds.splice(targetIndex, 0, moved)
      void onReorder(originalIds, nextIds, `已将「${item.title}」移至第 ${targetIndex + 1} 位`)
      window.requestAnimationFrame(() => {
        const link = gridRef.current?.querySelector<HTMLAnchorElement>(
          `[data-pinned-tile-id="${CSS.escape(item.id)}"] a`
        )
        link?.focus()
      })
    },
    [items, onReorder]
  )

  const handleTilePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>, item: SpeedDialItem) => {
      if (event.button !== 0 || items.length < 2) {
        return
      }
      const targetElement = event.target as HTMLElement | null
      if (targetElement?.closest('[data-pinned-unpin-button]')) {
        return
      }

      dragCleanupRef.current?.()
      const pointerId = event.pointerId
      const startX = event.clientX
      const startY = event.clientY
      const originalIds = items.map((entry) => entry.id)
      let active = false
      let workingIds = originalIds.slice()

      const finish = (commit: boolean) => {
        cleanup()
        if (active) {
          suppressClickIdRef.current = item.id
          window.setTimeout(() => {
            if (suppressClickIdRef.current === item.id) {
              suppressClickIdRef.current = null
            }
          }, 120)
        }
        setDraggingId(null)
        setPreviewOrderIds(null)
        if (commit && active && !arraysEqual(originalIds, workingIds)) {
          void onReorder(originalIds, workingIds, '已调整固定入口顺序')
        }
      }

      const handlePointerMove = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) {
          return
        }
        const distance = Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY)
        if (!active) {
          if (distance < DRAG_ACTIVATION_DISTANCE_PX) {
            return
          }
          active = true
          setDraggingId(item.id)
          setPreviewOrderIds(workingIds)
        }
        const hoveredElement = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY)
        const targetTile = hoveredElement?.closest<HTMLElement>('[data-pinned-tile-id]')
        const targetId = targetTile?.dataset.pinnedTileId
        if (targetId && targetId !== item.id && workingIds.includes(targetId)) {
          const nextIds = moveIdInArray(workingIds, item.id, targetId)
          if (!arraysEqual(workingIds, nextIds)) {
            workingIds = nextIds
            setPreviewOrderIds(nextIds)
          }
        }
      }

      const handlePointerUp = (upEvent: PointerEvent) => {
        if (upEvent.pointerId !== pointerId) {
          return
        }
        finish(true)
      }

      const handlePointerCancel = (cancelEvent: PointerEvent) => {
        if (cancelEvent.pointerId !== pointerId) {
          return
        }
        finish(false)
      }

      const handleKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key === 'Escape') {
          keyEvent.preventDefault()
          keyEvent.stopPropagation()
          keyEvent.stopImmediatePropagation()
          finish(false)
        }
      }

      const cleanup = () => {
        delete document.body.dataset.newtabPinnedDragging
        window.removeEventListener('pointermove', handlePointerMove)
        window.removeEventListener('pointerup', handlePointerUp)
        window.removeEventListener('pointercancel', handlePointerCancel)
        window.removeEventListener('keydown', handleKeyDown, true)
        dragCleanupRef.current = null
      }

      document.body.dataset.newtabPinnedDragging = 'true'
      dragCleanupRef.current = cleanup
      window.addEventListener('pointermove', handlePointerMove)
      window.addEventListener('pointerup', handlePointerUp)
      window.addEventListener('pointercancel', handlePointerCancel)
      window.addEventListener('keydown', handleKeyDown, true)
    },
    [items, onReorder]
  )

  if (!hydrated) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex h-full min-h-[76px] items-center justify-center px-3 py-4 text-center text-xs leading-relaxed text-ds-text-secondary"
      >
        正在读取固定入口…
      </div>
    )
  }

  if (renderedItems.length === 0) {
    return (
      <div className="flex h-full min-h-[76px] flex-col items-center justify-center gap-1 px-3 py-4 text-center">
        <span className="text-xs font-medium text-ds-text-primary">暂无固定入口</span>
        <span className="max-w-[320px] text-xs leading-relaxed text-ds-text-secondary">
          打开任意书签右键菜单并选择「设为固定入口」，固定后可拖拽或 Alt+方向键调序。
        </span>
      </div>
    )
  }

  return (
    <ul
      ref={gridRef}
      aria-busy={reordering ? 'true' : undefined}
      data-widget-no-drag="true"
      className="m-0 grid list-none grid-cols-1 gap-1.5 p-0 @[280px]/spaces:grid-cols-2 @[520px]/spaces:grid-cols-3 @[780px]/spaces:grid-cols-4"
    >
      {renderedItems.map((item, index) => {
        const isDragging = draggingId === item.id
        const bookmark = bookmarkMap.get(item.id) ?? {
          id: item.id,
          title: item.title,
          url: item.url
        }
        return (
          <li
            key={item.id}
            data-pinned-tile-id={item.id}
            data-bookmark-id={item.id}
            data-widget-no-drag="true"
            onPointerDown={(event) => handleTilePointerDown(event, item)}
            className={cx(
              'group relative flex min-w-0 items-center gap-2 rounded-ds-md border px-2 py-1.5 touch-pan-y select-none transition-[background-color,border-color,opacity,transform] duration-ds-fast ease-ds-standard motion-reduce:transition-none',
              isDragging
                ? 'border-ds-accent-line bg-ds-surface-2 opacity-80 scale-[0.98] motion-reduce:scale-100'
                : 'border-ds-border-subtle bg-ds-surface-1 hover:border-ds-border hover:bg-ds-surface-2'
            )}
          >
            <a
              href={item.url}
              draggable={false}
              target={openInNewTab ? '_blank' : undefined}
              rel={openInNewTab ? 'noopener noreferrer' : undefined}
              aria-label={`打开固定入口：${item.title}。拖拽或按 Alt+方向键调整顺序`}
              aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
              title={`${item.title} — ${item.url}`}
              onClick={(event) => {
                if (suppressClickIdRef.current === item.id) {
                  event.preventDefault()
                  event.stopPropagation()
                  suppressClickIdRef.current = null
                  return
                }
                openHttpLinkFromWidget(event, item.url, {
                  openInNewTab,
                  recordPayload: {
                    id: item.id,
                    url: item.url,
                    title: item.title
                  },
                  onRecordOpen,
                  onError: onLinkError
                })
              }}
              onContextMenu={(event) => {
                if (onOpenBookmarkMenu) {
                  event.preventDefault()
                  event.stopPropagation()
                  onOpenBookmarkMenu(bookmark, event)
                }
              }}
              onKeyDown={(event) => handleTileKeyDown(event, item, index)}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-ds-xs text-left no-underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
            >
              <BookmarkIconShell
                className="[--icon-shell-size:26px] shrink-0"
                customIcon={false}
                fallbackLabel={item.fallbackLabel}
                favicon={buildWidgetBookmarkFavicon(item.url, index)}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-medium leading-4 text-ds-text-primary">
                  {item.title}
                </span>
                <span className="mt-0.5 block truncate text-[11px] leading-3.5 text-ds-text-muted">
                  {item.detail}
                </span>
              </span>
            </a>

            <Button
              type="button"
              unstyled
              data-pinned-unpin-button="true"
              data-widget-no-drag="true"
              aria-label={`取消固定 ${item.title}`}
              title="取消固定"
              onClick={(event) => {
                event.stopPropagation()
                void onUnpin(item, index)
              }}
              className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-muted opacity-0 transition-[background-color,color,opacity] duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] group-hover:opacity-100 group-focus-within:opacity-100"
            >
              <Icon name="X" size={11} aria-hidden="true" />
            </Button>
          </li>
        )
      })}
    </ul>
  )
}
