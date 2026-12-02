import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  buildBookmarkHighlightEntries,
  collectHighlightTags,
  exportHighlightsToMarkdown,
  filterBookmarkHighlightEntries,
  formatHighlightEntryToMarkdown,
  removeHighlightClipFromNotes,
  resolveHighlightEntryStoredNotes,
  type BookmarkHighlightClip,
  type BookmarkHighlightEntry,
  type HighlightsFilterMode,
  type HighlightsSortMode
} from '../../shared/bookmark-highlights.js'
import {
  BOOKMARK_TAG_NOTES_LIMIT,
  loadBookmarkTagIndex,
  normalizeBookmarkNotes,
  setBookmarkNotes
} from '../../shared/bookmark-tags.js'
import { extractBookmarkData } from '../../shared/bookmark-tree.js'
import { getBookmarkTree } from '../../shared/bookmarks-api.js'
import { extractErrorMessage } from '../../shared/error-utils.js'
import { STORAGE_KEYS } from '../../shared/constants.js'
import { isSafeHttpUrl } from '../../shared/url-bulk-replace.js'
import { Badge } from '../../ui/base/Badge'
import { Button } from '../../ui/base/Button'
import { Input } from '../../ui/base/Input'
import { Select, type SelectOption } from '../../ui/base/Select'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { Textarea } from '../../ui/base/Textarea'
import { ToggleGroup, type ToggleGroupItem } from '../../ui/base/ToggleGroup'
import { Icon } from '../../ui/icons/Icon'
import { subscribeToBookmarkLibraryChanges } from '../sections/power-toolbox.js'
import {
  OPTION_PAGINATION_LABEL_CLASS,
  OPTION_PAGINATION_PAGE_VALUE_CLASS,
  OPTION_PAGINATION_RANGE_VALUE_CLASS
} from './option-layout-classes.js'
import { OptionEmptyState } from './OptionEmptyState.js'

type StatusTone = 'neutral' | 'success' | 'warning' | 'error'

export interface HighlightsLibraryPanelProps {
  active?: boolean
}

interface NotesUndoSnapshot {
  bookmarkId: string
  title: string
  url: string
  path: string
  previousNotes: string
  expectedCurrentNotes: string
  description: string
}

const PAGE_SIZE = 20
const MAX_TOP_TAG_PILLS = 12
const NEAR_NOTES_LIMIT_THRESHOLD = Math.floor(BOOKMARK_TAG_NOTES_LIMIT * 0.9)
const TAG_STORAGE_DEBOUNCE_MS = 180

const RESTING_STATUS_RESERVE = [
  '右键选中网页文字即可保存摘录与定位链接，支持筛选、编辑与导出 Markdown。'
] as const

const MODE_TOGGLE_ITEMS: ToggleGroupItem[] = [
  { value: 'all', label: '全部' },
  { value: 'clips-only', label: '网页摘录' },
  { value: 'notes-only', label: '纯备注' }
]

const SORT_OPTIONS: SelectOption[] = [
  { value: 'updated-desc', label: '最近更新' },
  { value: 'clips-desc', label: '摘录最多' },
  { value: 'title-asc', label: '按标题' }
]

const HIGHLIGHTS_TOOL_PANEL_CLASS =
  'options-interactive-surface curator-motion-surface mt-4 rounded-ds-lg border border-ds-border-subtle bg-ds-surface-1 p-6 shadow-none max-[760px]:p-4'
const HIGHLIGHTS_LIST_SECTION_CLASS =
  'options-interactive-surface curator-motion-surface mt-4 overflow-hidden rounded-ds-lg border border-ds-border-subtle bg-ds-surface-1 shadow-none'
const HIGHLIGHTS_LIST_HEADER_CLASS =
  'flex min-w-0 flex-wrap items-center justify-between gap-3 border-b border-ds-border-subtle bg-ds-page/45 px-4 py-3 max-[760px]:flex-col max-[760px]:items-start'
const HIGHLIGHTS_PAGINATION_CLASS =
  'mt-4 flex min-h-8 flex-wrap items-center justify-end gap-3 text-[13px] text-ds-text-secondary transition-opacity duration-ds-fast ease-ds-standard motion-reduce:duration-[80ms]'
const HIGHLIGHTS_LIST_ROW_CLASS =
  'min-w-0 bg-transparent px-4 py-3 transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-hover/40'
const MODE_TOGGLE_GROUP_CLASS =
  'shrink-0 border-ds-border-subtle bg-ds-page/70 p-1'

const COPY_ALL_BUTTON_CLASS =
  'data-[copied=true]:!border-ds-success/35 data-[copied=true]:!bg-ds-success-soft data-[copied=true]:!text-ds-success-text data-[copied=true]:hover:!border-ds-success/35 data-[copied=true]:hover:!bg-ds-success-soft data-[copied=true]:hover:!text-ds-success-text'

const COPY_INLINE_BUTTON_CLASS =
  'data-[copied=true]:bg-ds-success-soft data-[copied=true]:text-ds-success-text data-[copied=true]:hover:bg-ds-success-soft data-[copied=true]:hover:text-ds-success-text'
const MODE_TOGGLE_ITEM_CLASS =
  'h-7 rounded-ds-xs px-3 !py-0 text-xs font-medium data-[pressed]:bg-ds-active data-[pressed]:text-ds-text-primary'

const TAG_PILL_BASE_CLASS = [
  'inline-flex min-h-6 items-center gap-1 rounded-full border px-3 py-1 text-xs font-medium transition-colors duration-ds-fast ease-ds-standard',
  'focus-visible:outline-none focus-visible:border-ds-focus focus-visible:shadow-ds-focus'
].join(' ')
const TAG_PILL_ACTIVE_CLASS =
  'border-ds-accent bg-ds-accent-soft text-ds-accent-text'
const TAG_PILL_IDLE_CLASS =
  'border-ds-border-subtle bg-ds-surface-2/60 text-ds-text-secondary hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary'

const CLIP_CARD_CLASS =
  'border-l-2 border-l-ds-border-hover pl-3 py-1'

const PLAIN_NOTES_CLASS =
  'm-0 whitespace-pre-wrap break-words text-[13px] leading-[1.6] text-ds-text-secondary'

function formatEntryTimestamp(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return ''
  }
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) {
    return ''
  }
  const year = String(date.getFullYear())
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${year}-${month}-${day} ${hours}:${minutes}`
}

function formatExportDateSlug(timestamp: number): string {
  const date = new Date(timestamp)
  const year = String(date.getFullYear())
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

async function copyTextToClipboard(content: string): Promise<{ ok: boolean; errorMessage: string }> {
  let clipboardError = ''
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(content)
      return { ok: true, errorMessage: '' }
    }
  } catch (error) {
    clipboardError = extractErrorMessage(error)
    console.warn('[Curator] 剪贴板 API 复制摘录失败，将尝试兼容回退', error)
  }

  if (typeof document === 'undefined') {
    return { ok: false, errorMessage: clipboardError }
  }

  try {
    const tempTextarea = document.createElement('textarea')
    tempTextarea.value = content
    tempTextarea.setAttribute('readonly', '')
    tempTextarea.style.position = 'fixed'
    tempTextarea.style.opacity = '0'
    document.body.appendChild(tempTextarea)
    tempTextarea.select()
    const copied = document.execCommand('copy')
    document.body.removeChild(tempTextarea)
    return { ok: copied, errorMessage: copied ? '' : clipboardError }
  } catch (error) {
    console.warn('[Curator] 兼容方式复制摘录失败', error)
    return { ok: false, errorMessage: extractErrorMessage(error, clipboardError) }
  }
}

async function openSafeUrlInNewTab(rawUrl: string): Promise<{ ok: boolean; errorMessage: string }> {
  if (!isSafeHttpUrl(rawUrl)) {
    return { ok: false, errorMessage: '' }
  }

  let chromeError = ''
  const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome
  const tabsCreate = chromeApi?.tabs?.create
  if (typeof tabsCreate === 'function') {
    const createdByChrome = await new Promise<{ ok: boolean; errorMessage: string }>((resolve) => {
      let settled = false
      const finish = (ok: boolean, errorMessage = '') => {
        if (settled) return
        settled = true
        resolve({ ok, errorMessage })
      }
      try {
        const maybePromise = tabsCreate({ url: rawUrl }, () => {
          const lastError = chromeApi.runtime?.lastError
          if (lastError) {
            console.warn('[Curator] 打开摘录原文链接失败', lastError)
            finish(false, extractErrorMessage(lastError))
            return
          }
          finish(true)
        }) as unknown as Promise<unknown> | undefined
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(
            () => finish(true),
            (error) => {
              console.warn('[Curator] 打开摘录原文链接失败', error)
              finish(false, extractErrorMessage(error))
            }
          )
        }
      } catch (error) {
        console.warn('[Curator] 调用标签页接口打开摘录链接失败', error)
        finish(false, extractErrorMessage(error))
      }
    })
    if (createdByChrome.ok) return createdByChrome
    chromeError = createdByChrome.errorMessage
  }

  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    const openedWindow = window.open(rawUrl, '_blank', 'noopener,noreferrer')
    return { ok: openedWindow !== null, errorMessage: openedWindow !== null ? '' : chromeError }
  }
  return { ok: false, errorMessage: chromeError }
}

export function HighlightsLibraryPanel({ active = true }: HighlightsLibraryPanelProps = {}) {
  const [entries, setEntries] = useState<BookmarkHighlightEntry[]>([])
  const [loading, setLoading] = useState(active)
  const [mutating, setMutating] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [filterMode, setFilterMode] = useState<HighlightsFilterMode>('all')
  const [activeTag, setActiveTag] = useState('')
  const [sortMode, setSortMode] = useState<HighlightsSortMode>('updated-desc')
  const [currentPage, setCurrentPage] = useState(1)
  const [statusMessage, setStatusMessage] = useState('')
  const [statusTone, setStatusTone] = useState<StatusTone>('neutral')
  const [undoSnapshot, setUndoSnapshot] = useState<NotesUndoSnapshot | null>(null)
  const [focusRestoreTick, setFocusRestoreTick] = useState(0)

  const [editingBookmarkId, setEditingBookmarkId] = useState<string | null>(null)
  const [draftNotes, setDraftNotes] = useState('')
  const [editingBaseNotes, setEditingBaseNotes] = useState('')
  const [hasExternalConflict, setHasExternalConflict] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const loadVersionRef = useRef(0)
  const mutatingRef = useRef(false)
  const activeRef = useRef(active)
  const needsRefreshRef = useRef(true)
  const hasLoadedOnceRef = useRef(false)
  const storageDebounceTimerRef = useRef<number | null>(null)
  const copiedTimerRef = useRef<number | null>(null)
  const liveBookmarkIdsRef = useRef<Set<string>>(new Set())
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const listSectionRef = useRef<HTMLElement | null>(null)
  const pendingFocusRestoreRef = useRef<{
    removedBookmarkId: string
    nextBookmarkId: string | null
  } | null>(null)

  const updateFeedback = useCallback(
    (message: string, tone: StatusTone, nextUndo?: NotesUndoSnapshot | null) => {
      setStatusMessage(message)
      setStatusTone(tone)
      if (nextUndo !== undefined) {
        setUndoSnapshot(nextUndo)
      }
    },
    []
  )

  const loadLibrary = useCallback(async (options?: { preserveStatus?: boolean }) => {
    const currentVersion = ++loadVersionRef.current
    setLoading(true)
    try {
      const [tree, tagIndex] = await Promise.all([getBookmarkTree(), loadBookmarkTagIndex()])
      if (!mountedRef.current || currentVersion !== loadVersionRef.current) {
        return
      }
      needsRefreshRef.current = false
      hasLoadedOnceRef.current = true
      const extracted = extractBookmarkData(tree[0])
      const liveIds = new Set(extracted.bookmarks.map((bookmark) => bookmark.id))
      liveBookmarkIdsRef.current = liveIds
      const nextEntries = buildBookmarkHighlightEntries(extracted.bookmarks, tagIndex)
      setEntries(nextEntries)
      if (!options?.preserveStatus) {
        setStatusMessage('')
        setStatusTone('neutral')
      }
    } catch (error) {
      console.warn('[Curator] 加载摘录与笔记失败', error)
      if (!mountedRef.current || currentVersion !== loadVersionRef.current) {
        return
      }
      setStatusMessage(extractErrorMessage(error, '加载摘录与笔记失败，请稍后重试。'))
      setStatusTone('error')
    } finally {
      if (mountedRef.current && currentVersion === loadVersionRef.current) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    activeRef.current = active
    if (active && needsRefreshRef.current && !mutatingRef.current) {
      void loadLibrary({ preserveStatus: hasLoadedOnceRef.current })
    }
  }, [active, loadLibrary])

  useEffect(() => {
    mountedRef.current = true

    const unsubscribeBookmarks = subscribeToBookmarkLibraryChanges(() => {
      if (!mountedRef.current || mutatingRef.current) {
        return
      }
      if (!activeRef.current) {
        needsRefreshRef.current = true
        return
      }
      void loadLibrary({ preserveStatus: true })
    })

    const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome
    const storageOnChanged = chromeApi?.storage?.onChanged
    const handleStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (
        !mountedRef.current ||
        mutatingRef.current ||
        areaName !== 'local' ||
        !(STORAGE_KEYS.bookmarkTagIndex in changes)
      ) {
        return
      }
      if (!activeRef.current) {
        needsRefreshRef.current = true
        return
      }
      if (storageDebounceTimerRef.current !== null) {
        window.clearTimeout(storageDebounceTimerRef.current)
      }
      storageDebounceTimerRef.current = window.setTimeout(() => {
        storageDebounceTimerRef.current = null
        if (!mountedRef.current || mutatingRef.current) {
          return
        }
        if (!activeRef.current) {
          needsRefreshRef.current = true
          return
        }
        void loadLibrary({ preserveStatus: true })
      }, TAG_STORAGE_DEBOUNCE_MS)
    }
    storageOnChanged?.addListener(handleStorageChange)

    return () => {
      mountedRef.current = false
      loadVersionRef.current += 1
      if (storageDebounceTimerRef.current !== null) {
        window.clearTimeout(storageDebounceTimerRef.current)
        storageDebounceTimerRef.current = null
      }
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current)
        copiedTimerRef.current = null
      }
      unsubscribeBookmarks()
      storageOnChanged?.removeListener(handleStorageChange)
    }
  }, [loadLibrary])

  useEffect(() => {
    if (!editingBookmarkId) {
      return
    }
    const latestEntry = entries.find((entry) => entry.bookmarkId === editingBookmarkId)
    const latestNotes = latestEntry?.notes ?? ''
    if (latestNotes !== editingBaseNotes) {
      setHasExternalConflict(true)
    }
  }, [editingBookmarkId, editingBaseNotes, entries])

  const totalClipsCount = useMemo(
    () => entries.reduce((sum, entry) => sum + entry.clips.length, 0),
    [entries]
  )

  const topTags = useMemo(
    () => collectHighlightTags(entries).slice(0, MAX_TOP_TAG_PILLS),
    [entries]
  )

  const filteredEntries = useMemo(
    () =>
      filterBookmarkHighlightEntries(entries, {
        mode: filterMode,
        query: searchQuery,
        tag: activeTag,
        sort: sortMode
      }),
    [entries, filterMode, searchQuery, activeTag, sortMode]
  )

  const totalPages = Math.max(1, Math.ceil(filteredEntries.length / PAGE_SIZE))
  const safePage = Math.min(currentPage, totalPages)
  const pageStartIndex = (safePage - 1) * PAGE_SIZE
  const pagedEntries = useMemo(
    () => filteredEntries.slice(pageStartIndex, pageStartIndex + PAGE_SIZE),
    [filteredEntries, pageStartIndex]
  )

  useEffect(() => {
    setCurrentPage(1)
  }, [searchQuery, filterMode, activeTag, sortMode])

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages)
    }
  }, [currentPage, totalPages])

  useEffect(() => {
    const pendingFocus = pendingFocusRestoreRef.current
    if (!pendingFocus || focusRestoreTick === 0) {
      return
    }
    pendingFocusRestoreRef.current = null
    if (filteredEntries.some((item) => item.bookmarkId === pendingFocus.removedBookmarkId)) {
      return
    }
    window.requestAnimationFrame(() => {
      if (!mountedRef.current) {
        return
      }
      const candidateId =
        pendingFocus.nextBookmarkId &&
        filteredEntries.some((item) => item.bookmarkId === pendingFocus.nextBookmarkId)
          ? pendingFocus.nextBookmarkId
          : pagedEntries[0]?.bookmarkId ?? null
      if (candidateId && listSectionRef.current) {
        const items = listSectionRef.current.querySelectorAll<HTMLLIElement>(
          'li[data-highlight-bookmark-id]'
        )
        for (const itemNode of items) {
          if (itemNode.dataset.highlightBookmarkId === candidateId) {
            const focusTarget = itemNode.querySelector<HTMLElement>(
              'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
            )
            if (focusTarget) {
              focusTarget.focus({ preventScroll: true })
              return
            }
          }
        }
      }
      searchInputRef.current?.focus({ preventScroll: true })
    })
  }, [focusRestoreTick, filteredEntries, pagedEntries])

  const hasActiveFilter =
    Boolean(searchQuery.trim()) || filterMode !== 'all' || Boolean(activeTag)
  const isBusy = loading || mutating

  const resetFilters = () => {
    setSearchQuery('')
    setFilterMode('all')
    setActiveTag('')
    setSortMode('updated-desc')
  }

  const toggleTagFilter = (tag: string) => {
    setActiveTag((currentTag) => (currentTag === tag ? '' : tag))
  }

  const startEditing = (entry: BookmarkHighlightEntry) => {
    if (mutatingRef.current) {
      return
    }
    setEditingBookmarkId(entry.bookmarkId)
    setDraftNotes(entry.notes)
    setEditingBaseNotes(entry.notes)
    setHasExternalConflict(false)
  }

  const cancelEditing = () => {
    setEditingBookmarkId(null)
    setDraftNotes('')
    setEditingBaseNotes('')
    setHasExternalConflict(false)
  }

  const reloadLatestIntoEditor = (entry: BookmarkHighlightEntry) => {
    setDraftNotes(entry.notes)
    setEditingBaseNotes(entry.notes)
    setHasExternalConflict(false)
    updateFeedback('已载入该书签的最新笔记内容。', 'neutral')
  }

  const markCopied = useCallback((key: string) => {
    setCopiedKey(key)
    if (copiedTimerRef.current !== null) {
      window.clearTimeout(copiedTimerRef.current)
    }
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null
      if (mountedRef.current) {
        setCopiedKey((current) => (current === key ? null : current))
      }
    }, 1600)
  }, [])

  const handleCopyAllMarkdown = async () => {
    if (filteredEntries.length === 0) {
      updateFeedback('当前筛选结果为空，暂无可复制的 Markdown。', 'warning')
      return
    }
    const markdown = exportHighlightsToMarkdown(filteredEntries)
    const copied = await copyTextToClipboard(markdown)
    if (copied.ok) {
      markCopied('all')
      updateFeedback(`已复制 ${filteredEntries.length} 条书签笔记为 Markdown。`, 'success')
    } else {
      updateFeedback(
        copied.errorMessage ? `复制失败：${copied.errorMessage}` : '复制失败，请检查浏览器剪贴板权限或改用导出 .md。',
        'error'
      )
    }
  }

  const handleExportMarkdownFile = () => {
    if (filteredEntries.length === 0) {
      updateFeedback('当前筛选结果为空，暂无可导出的 Markdown。', 'warning')
      return
    }
    try {
      const now = Date.now()
      const markdown = exportHighlightsToMarkdown(filteredEntries, now)
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' })
      const objectUrl = URL.createObjectURL(blob)
      const downloadLink = document.createElement('a')
      downloadLink.href = objectUrl
      downloadLink.download = `curator-highlights-${formatExportDateSlug(now)}.md`
      document.body.appendChild(downloadLink)
      downloadLink.click()
      document.body.removeChild(downloadLink)
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
      updateFeedback(`已导出 ${filteredEntries.length} 条书签笔记到 .md 文件。`, 'success')
    } catch (error) {
      console.warn('[Curator] 导出摘录 Markdown 文件失败', error)
      updateFeedback(extractErrorMessage(error, '导出 Markdown 文件失败，请稍后重试。'), 'error')
    }
  }

  const handleCopyEntry = async (entry: BookmarkHighlightEntry) => {
    const markdown = formatHighlightEntryToMarkdown(entry)
    const copied = await copyTextToClipboard(markdown)
    if (copied.ok) {
      markCopied(`entry:${entry.bookmarkId}`)
      updateFeedback(`已复制「${entry.title}」的摘录与笔记。`, 'success')
    } else {
      updateFeedback(
        copied.errorMessage ? `复制条目失败：${copied.errorMessage}` : '复制条目失败，请检查剪贴板权限。',
        'error'
      )
    }
  }

  const handleCopyClip = async (bookmarkId: string, clip: BookmarkHighlightClip) => {
    const copied = await copyTextToClipboard(clip.quote)
    if (copied.ok) {
      markCopied(`clip:${bookmarkId}:${clip.blockIndex}`)
      updateFeedback('已复制该条摘录内容。', 'success')
    } else {
      updateFeedback(
        copied.errorMessage ? `复制摘录失败：${copied.errorMessage}` : '复制摘录失败，请检查剪贴板权限。',
        'error'
      )
    }
  }

  const handleOpenFragmentUrl = async (fragmentUrl: string) => {
    const opened = await openSafeUrlInNewTab(fragmentUrl)
    if (!opened.ok) {
      updateFeedback(
        opened.errorMessage ? `无法打开原文定位链接：${opened.errorMessage}` : '无法打开原文定位链接，请检查链接地址是否有效。',
        'warning'
      )
    }
  }

  const computeAdjacentFocusRestore = (removedBookmarkId: string) => {
    const currentIndex = filteredEntries.findIndex((item) => item.bookmarkId === removedBookmarkId)
    if (currentIndex < 0) {
      return { removedBookmarkId, nextBookmarkId: null }
    }
    const nextCandidate =
      filteredEntries[currentIndex + 1]?.bookmarkId ??
      filteredEntries[currentIndex - 1]?.bookmarkId ??
      null
    return {
      removedBookmarkId,
      nextBookmarkId: nextCandidate
    }
  }

  const clearFallbackOrphanNotes = async (
    entryBookmarkId: string,
    orphanRecordIds: readonly string[]
  ) => {
    const uniqueOrphanIds = Array.from(
      new Set(
        orphanRecordIds
          .map((id) => String(id || '').trim())
          .filter((id) => id.length > 0 && id !== entryBookmarkId)
      )
    )
    for (const orphanId of uniqueOrphanIds) {
      await setBookmarkNotes(orphanId, '')
    }
  }

  const handleDeleteClip = async (
    entry: BookmarkHighlightEntry,
    clip: BookmarkHighlightClip
  ) => {
    if (mutatingRef.current) {
      return
    }

    mutatingRef.current = true
    setMutating(true)
    updateFeedback('正在删除该条网页摘录…', 'neutral')
    const adjacentFocusCandidate = computeAdjacentFocusRestore(entry.bookmarkId)
    let mutationSucceeded = false

    try {
      const latestIndex = await loadBookmarkTagIndex()
      const resolvedStored = resolveHighlightEntryStoredNotes(
        entry,
        latestIndex,
        liveBookmarkIdsRef.current
      )
      if (resolvedStored.notes !== entry.notes) {
        updateFeedback('该书签笔记已在其他页面更新，已刷新最新内容，请确认后再删除。', 'warning')
        return
      }

      const nextNotes = removeHighlightClipFromNotes(entry.notes, clip.blockIndex)
      const normalizedNextNotes = normalizeBookmarkNotes(nextNotes)
      const targetBookmark = {
        id: entry.bookmarkId,
        title: entry.title,
        url: entry.url,
        path: entry.path
      }

      await setBookmarkNotes(targetBookmark, normalizedNextNotes)
      await clearFallbackOrphanNotes(entry.bookmarkId, [
        ...entry.fallbackOrphanIds,
        ...resolvedStored.orphanRecordIds
      ])
      mutationSucceeded = true
      if (!mountedRef.current) {
        return
      }

      if (editingBookmarkId === entry.bookmarkId) {
        cancelEditing()
      }

      updateFeedback('已删除该条摘录，其余摘录与备注保持不变。', 'success', {
        bookmarkId: entry.bookmarkId,
        title: entry.title,
        url: entry.url,
        path: entry.path,
        previousNotes: entry.notes,
        expectedCurrentNotes: normalizedNextNotes,
        description: `恢复「${entry.title}」已删除的摘录`
      })
    } catch (error) {
      console.warn('[Curator] 删除书签摘录失败', error)
      if (!mountedRef.current) {
        return
      }
      updateFeedback(extractErrorMessage(error, '删除摘录失败，请稍后重试。'), 'error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setMutating(false)
        await loadLibrary({ preserveStatus: true })
        if (mutationSucceeded && mountedRef.current) {
          pendingFocusRestoreRef.current = adjacentFocusCandidate
          setFocusRestoreTick((tick) => tick + 1)
        }
      }
    }
  }

  const handleSaveNotes = async (
    entry: BookmarkHighlightEntry,
    options?: { forceOverwrite?: boolean }
  ) => {
    if (mutatingRef.current) {
      return
    }
    if (draftNotes.length > BOOKMARK_TAG_NOTES_LIMIT) {
      updateFeedback(
        `笔记超出 ${BOOKMARK_TAG_NOTES_LIMIT} 字符上限，请精简后再保存。`,
        'warning'
      )
      return
    }

    mutatingRef.current = true
    setMutating(true)
    updateFeedback('正在保存书签笔记…', 'neutral')
    const adjacentFocusCandidate = computeAdjacentFocusRestore(entry.bookmarkId)
    let clearedAllNotes = false

    try {
      const latestIndex = await loadBookmarkTagIndex()
      const resolvedStored = resolveHighlightEntryStoredNotes(
        entry,
        latestIndex,
        liveBookmarkIdsRef.current
      )
      if (!options?.forceOverwrite && resolvedStored.notes !== editingBaseNotes) {
        if (mountedRef.current) {
          setHasExternalConflict(true)
          updateFeedback(
            '该书签笔记已在其他页面更新，请先确认「仍要覆盖保存」或「载入最新内容」。',
            'warning'
          )
        }
        return
      }

      const normalizedNextNotes = normalizeBookmarkNotes(draftNotes)
      await setBookmarkNotes(
        {
          id: entry.bookmarkId,
          title: entry.title,
          url: entry.url,
          path: entry.path
        },
        normalizedNextNotes
      )
      await clearFallbackOrphanNotes(entry.bookmarkId, [
        ...entry.fallbackOrphanIds,
        ...resolvedStored.orphanRecordIds
      ])
      clearedAllNotes = !normalizedNextNotes
      if (!mountedRef.current) {
        return
      }

      cancelEditing()
      if (!normalizedNextNotes) {
        updateFeedback(`已清空「${entry.title}」的笔记。`, 'success', {
          bookmarkId: entry.bookmarkId,
          title: entry.title,
          url: entry.url,
          path: entry.path,
          previousNotes: entry.notes,
          expectedCurrentNotes: '',
          description: `恢复「${entry.title}」已清空的笔记`
        })
      } else {
        updateFeedback(`已保存「${entry.title}」的笔记更新。`, 'success', null)
      }
    } catch (error) {
      console.warn('[Curator] 保存书签笔记失败', error)
      if (!mountedRef.current) {
        return
      }
      updateFeedback(extractErrorMessage(error, '保存笔记失败，当前草稿已保留。'), 'error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setMutating(false)
        await loadLibrary({ preserveStatus: true })
        if (clearedAllNotes && mountedRef.current) {
          pendingFocusRestoreRef.current = adjacentFocusCandidate
          setFocusRestoreTick((tick) => tick + 1)
        }
      }
    }
  }

  const handleClearNotes = async (entry: BookmarkHighlightEntry) => {
    if (mutatingRef.current) {
      return
    }

    mutatingRef.current = true
    setMutating(true)
    updateFeedback('正在清空书签笔记…', 'neutral')
    const adjacentFocusCandidate = computeAdjacentFocusRestore(entry.bookmarkId)
    let mutationSucceeded = false

    try {
      const latestIndex = await loadBookmarkTagIndex()
      const resolvedStored = resolveHighlightEntryStoredNotes(
        entry,
        latestIndex,
        liveBookmarkIdsRef.current
      )
      await setBookmarkNotes(
        {
          id: entry.bookmarkId,
          title: entry.title,
          url: entry.url,
          path: entry.path
        },
        ''
      )
      await clearFallbackOrphanNotes(entry.bookmarkId, [
        ...entry.fallbackOrphanIds,
        ...resolvedStored.orphanRecordIds
      ])
      mutationSucceeded = true
      if (!mountedRef.current) {
        return
      }

      cancelEditing()
      updateFeedback(`已清空「${entry.title}」的笔记。`, 'success', {
        bookmarkId: entry.bookmarkId,
        title: entry.title,
        url: entry.url,
        path: entry.path,
        previousNotes: resolvedStored.notes || entry.notes,
        expectedCurrentNotes: '',
        description: `恢复「${entry.title}」已清空的笔记`
      })
    } catch (error) {
      console.warn('[Curator] 清空书签笔记失败', error)
      if (!mountedRef.current) {
        return
      }
      updateFeedback(extractErrorMessage(error, '清空笔记失败，请稍后重试。'), 'error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setMutating(false)
        await loadLibrary({ preserveStatus: true })
        if (mutationSucceeded && mountedRef.current) {
          pendingFocusRestoreRef.current = adjacentFocusCandidate
          setFocusRestoreTick((tick) => tick + 1)
        }
      }
    }
  }

  const handleUndoSnapshot = async () => {
    if (mutatingRef.current || !undoSnapshot) {
      return
    }

    const pendingUndo = undoSnapshot
    mutatingRef.current = true
    setMutating(true)
    updateFeedback(`正在撤销：${pendingUndo.description}…`, 'neutral')

    try {
      const latestIndex = await loadBookmarkTagIndex()
      const currentDirectNotes = normalizeBookmarkNotes(
        latestIndex.records[pendingUndo.bookmarkId]?.notes
      )
      if (currentDirectNotes !== pendingUndo.expectedCurrentNotes) {
        if (mountedRef.current) {
          setUndoSnapshot(null)
          updateFeedback(
            '该书签笔记在删除后已被外部修改，已保留最新更改。',
            'warning'
          )
        }
        return
      }

      await setBookmarkNotes(
        {
          id: pendingUndo.bookmarkId,
          title: pendingUndo.title,
          url: pendingUndo.url,
          path: pendingUndo.path
        },
        pendingUndo.previousNotes
      )
      if (!mountedRef.current) {
        return
      }

      updateFeedback(`已撤销操作：${pendingUndo.description}。`, 'success', null)
    } catch (error) {
      console.warn('[Curator] 撤销摘录笔记操作失败', error)
      if (!mountedRef.current) {
        return
      }
      updateFeedback(extractErrorMessage(error, '撤销删除失败，请稍后重试。'), 'error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setMutating(false)
        await loadLibrary({ preserveStatus: true })
      }
    }
  }

  const visibleStatusText = statusMessage || RESTING_STATUS_RESERVE[0]
  const rangeStart = filteredEntries.length === 0 ? 0 : pageStartIndex + 1
  const rangeEnd = Math.min(pageStartIndex + PAGE_SIZE, filteredEntries.length)

  return (
    <div>
      <section className={HIGHLIGHTS_TOOL_PANEL_CLASS} aria-label="摘录与笔记筛选工具栏">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex min-w-[220px] flex-1 items-center max-[760px]:w-full max-[760px]:min-w-0">
            <Input
              id="highlights-library-search"
              ref={searchInputRef}
              size="sm"
              type="text"
              inputMode="search"
              value={searchQuery}
              placeholder="搜索标题、摘录、备注、域名或标签…"
              aria-label="搜索摘录与笔记"
              className={searchQuery ? '!pl-3 !pr-8' : '!px-3'}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
                if (searchQuery) {
                  event.preventDefault()
                  setSearchQuery('')
                } else {
                  event.currentTarget.blur()
                }
              }}
            />
            {searchQuery ? (
              <Button
                size="icon-xs"
                type="button"
                variant="ghost"
                aria-label="清空搜索关键词"
                className="absolute right-1"
                onClick={() => setSearchQuery('')}
              >
                <Icon name="X" size={12} aria-hidden="true" />
              </Button>
            ) : null}
          </div>

          <ToggleGroup
            aria-label="内容类型筛选"
            value={filterMode}
            items={MODE_TOGGLE_ITEMS}
            className={MODE_TOGGLE_GROUP_CLASS}
            itemClassName={MODE_TOGGLE_ITEM_CLASS}
            onValueChange={(nextValues) => {
              const selectedValue = nextValues[0]
              if (
                selectedValue === 'all' ||
                selectedValue === 'clips-only' ||
                selectedValue === 'notes-only'
              ) {
                setFilterMode(selectedValue)
              }
            }}
          />

          <Select
            id="highlights-library-sort"
            ariaLabel="摘录排序方式"
            options={SORT_OPTIONS}
            value={sortMode}
            triggerClassName="h-8 min-w-[116px] text-xs"
            onValueChange={(nextValue) => {
              if (
                nextValue === 'updated-desc' ||
                nextValue === 'clips-desc' ||
                nextValue === 'title-asc'
              ) {
                setSortMode(nextValue)
              }
            }}
            className="!gap-2"
          />

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              type="button"
              variant="secondary"
              disabled={isBusy || filteredEntries.length === 0}
              data-copied={copiedKey === 'all' ? 'true' : undefined}
              className={`${COPY_ALL_BUTTON_CLASS} !px-3`}
              onClick={() => void handleCopyAllMarkdown()}
            >
              <span className="t-icon-swap h-4 w-4 shrink-0" aria-hidden="true">
                <span className="t-icon" data-visible={copiedKey !== 'all'}>
                  <Icon name="Copy" size={13} aria-hidden="true" />
                </span>
                <span className="t-icon" data-visible={copiedKey === 'all'}>
                  <Icon name="Check" size={13} aria-hidden="true" />
                </span>
              </span>
              <span>复制 Markdown</span>
            </Button>
            <Button
              size="sm"
              type="button"
              variant="secondary"
              disabled={isBusy || filteredEntries.length === 0}
              onClick={handleExportMarkdownFile}
              className="!px-3"
            >
              <Icon name="Download" size={13} aria-hidden="true" />
              <span>导出 .md</span>
            </Button>
            <Button
              size="sm"
              type="button"
              variant="ghost"
              disabled={isBusy}
              aria-label="刷新摘录与笔记"
              onClick={() => void loadLibrary()}
              className="!px-3"
            >
              <Icon name="RefreshCw" size={13} aria-hidden="true" />
              <StableLabel text={loading ? '刷新中…' : '刷新'} reserve={['刷新中…', '刷新']} />
            </Button>
          </div>
        </div>

        {topTags.length > 0 || activeTag ? (
          <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="按标签筛选">
            <span className="inline-flex items-center gap-1 text-xs text-ds-text-muted">
              <Icon name="Tag" size={12} aria-hidden="true" />
              <span>标签：</span>
            </span>
            {topTags.map((tagItem) => {
              const isSelected = activeTag === tagItem.tag
              return (
                <button
                  key={tagItem.tag}
                  type="button"
                  aria-pressed={isSelected}
                  className={`${TAG_PILL_BASE_CLASS} ${
                    isSelected ? TAG_PILL_ACTIVE_CLASS : TAG_PILL_IDLE_CLASS
                  }`}
                  onClick={() => toggleTagFilter(tagItem.tag)}
                >
                  <span>{tagItem.tag}</span>
                  <span className="tabular-nums opacity-75">{tagItem.count}</span>
                </button>
              )
            })}
            {activeTag && !topTags.some((tagItem) => tagItem.tag === activeTag) ? (
              <button
                type="button"
                aria-pressed="true"
                className={`${TAG_PILL_BASE_CLASS} ${TAG_PILL_ACTIVE_CLASS}`}
                onClick={() => setActiveTag('')}
              >
                <span>{activeTag}</span>
                <Icon name="X" size={11} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="mt-3 flex min-h-8 items-center justify-between gap-3 border-t border-ds-border-subtle pt-3">
          <StatusMessage
            className={
              statusMessage
                ? 'min-w-0 flex-1 text-xs leading-5'
                : 'min-w-0 flex-1 text-xs leading-5 text-ds-text-muted'
            }
            reserve={RESTING_STATUS_RESERVE}
            tone={statusTone}
          >
            {visibleStatusText}
          </StatusMessage>
          {undoSnapshot ? (
            <Button
              size="sm"
              type="button"
              variant="secondary"
              className="shrink-0 !px-3"
              disabled={mutating}
              onClick={() => void handleUndoSnapshot()}
            >
              <Icon name="RotateCcw" size={12} aria-hidden="true" />
              <span>撤销删除</span>
            </Button>
          ) : null}
        </div>
      </section>

      <section
        ref={listSectionRef}
        className={HIGHLIGHTS_LIST_SECTION_CLASS}
        aria-labelledby="highlights-list-heading"
      >
        <div className={HIGHLIGHTS_LIST_HEADER_CLASS}>
          <div className="flex min-w-0 items-center gap-2">
            <Icon name="StickyNote" size={15} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
            <h2 id="highlights-list-heading" className="m-0 text-sm font-semibold text-ds-text-primary">
              书签摘录与笔记
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="neutral" className="tabular-nums !py-1">
              总笔记数 {entries.length}
            </Badge>
            <Badge tone="neutral" className="tabular-nums !py-1">
              网页摘录 {totalClipsCount} 条
            </Badge>
            {hasActiveFilter ? (
              <Badge tone="warning" className="tabular-nums !py-1">
                当前匹配 {filteredEntries.length} 条
              </Badge>
            ) : null}
          </div>
        </div>

        {loading && entries.length === 0 ? (
          <div className="px-4 py-8 text-xs text-ds-text-secondary">
            正在加载本地书签摘录与笔记…
          </div>
        ) : entries.length === 0 ? (
          <div className="p-4">
            <OptionEmptyState
              embedded
              align="center"
              className="py-8"
              title="暂无书签摘录或笔记"
              description="在网页中选中文字后右键选择「摘录选中文字到 Curator」，或在书签管理中填写备注，都会自动沉淀在这里。"
            />
          </div>
        ) : filteredEntries.length === 0 ? (
          <div className="p-4">
            <OptionEmptyState
              embedded
              align="center"
              className="py-8 [&>div]:gap-2 [&_button]:!px-3"
              title="没有符合条件的摘录或笔记"
              description="试试清空搜索词、切换筛选模式或取消当前标签过滤。"
              actions={[
                {
                  label: '重置筛选',
                  variant: 'secondary',
                  onClick: resetFilters
                }
              ]}
            />
          </div>
        ) : (
          <ul className="m-0 flex list-none flex-col divide-y divide-ds-border-subtle p-0">
            {pagedEntries.map((entry) => {
              const isEditing = editingBookmarkId === entry.bookmarkId
              const canOpenBookmarkLink = isSafeHttpUrl(entry.url)
              const formattedUpdatedAt = formatEntryTimestamp(entry.updatedAt)
              const overLimit = draftNotes.length > BOOKMARK_TAG_NOTES_LIMIT
              const nearLimit = draftNotes.length >= NEAR_NOTES_LIMIT_THRESHOLD

              return (
                <li
                  key={entry.bookmarkId}
                  data-highlight-bookmark-id={entry.bookmarkId}
                  className={HIGHLIGHTS_LIST_ROW_CLASS}
                >
                  <div className="flex min-w-0 flex-col gap-3">
                    <div className="flex min-w-0 items-start justify-between gap-3 max-[760px]:flex-col">
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          {canOpenBookmarkLink ? (
                            <a
                              href={entry.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex max-w-full items-center gap-2 rounded-ds-xs text-sm font-medium leading-5 text-ds-text-primary no-underline hover:underline focus-visible:outline-none focus-visible:shadow-ds-focus"
                            >
                              <span className="truncate">{entry.title}</span>
                              <Icon
                                name="ExternalLink"
                                size={12}
                                className="shrink-0 text-ds-text-muted"
                                aria-hidden="true"
                              />
                            </a>
                          ) : (
                            <span className="block max-w-full truncate text-sm font-medium leading-5 text-ds-text-primary">
                              {entry.title}
                            </span>
                          )}
                          {!entry.existsInBookmarks ? (
                            <Badge tone="warning" className="!py-1">已移出书签树</Badge>
                          ) : null}
                        </div>

                        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ds-text-muted">
                          {entry.domain ? (
                            <span className="inline-flex min-w-0 items-center gap-1">
                              <Icon name="Globe" size={12} className="shrink-0" aria-hidden="true" />
                              <span className="truncate">{entry.domain}</span>
                            </span>
                          ) : null}
                          {entry.path ? (
                            <span className="inline-flex min-w-0 items-center gap-1">
                              <Icon name="Folder" size={12} className="shrink-0" aria-hidden="true" />
                              <span className="truncate">{entry.path}</span>
                            </span>
                          ) : null}
                          {formattedUpdatedAt ? (
                            <span className="tabular-nums">{formattedUpdatedAt}</span>
                          ) : null}
                        </div>

                        {entry.tags.length > 0 ? (
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            {entry.tags.map((tag) => (
                              <button
                                key={tag}
                                type="button"
                                className="cursor-pointer rounded-ds-xs border-0 bg-transparent p-0 focus-visible:outline-none focus-visible:shadow-ds-focus"
                                aria-label={`按标签 ${tag} 筛选`}
                                onClick={() => toggleTagFilter(tag)}
                              >
                                <Badge tone={activeTag === tag ? 'warning' : 'neutral'} className="!py-1">
                                  {tag}
                                </Badge>
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <Button
                          size="sm"
                          type="button"
                          variant="ghost"
                          disabled={mutating}
                          data-copied={copiedKey === `entry:${entry.bookmarkId}` ? 'true' : undefined}
                          className={`${COPY_INLINE_BUTTON_CLASS} !px-3`}
                          onClick={() => void handleCopyEntry(entry)}
                        >
                          <span className="t-icon-swap h-3 w-3 shrink-0" aria-hidden="true">
                            <span className="t-icon" data-visible={copiedKey !== `entry:${entry.bookmarkId}`}>
                              <Icon name="Copy" size={12} aria-hidden="true" />
                            </span>
                            <span className="t-icon" data-visible={copiedKey === `entry:${entry.bookmarkId}`}>
                              <Icon name="Check" size={12} aria-hidden="true" />
                            </span>
                          </span>
                          <span>复制条目</span>
                        </Button>
                        <Button
                          size="sm"
                          type="button"
                          variant={isEditing ? 'secondary' : 'ghost'}
                          disabled={mutating}
                          onClick={() => (isEditing ? cancelEditing() : startEditing(entry))}
                          className="!px-3"
                        >
                          <Icon name="Pencil" size={12} aria-hidden="true" />
                          <span>{isEditing ? '收起编辑' : '编辑笔记'}</span>
                        </Button>
                      </div>
                    </div>

                    {isEditing ? (
                      <div className="flex flex-col gap-3 border-t border-ds-border-subtle pt-3">
                        <Textarea
                          aria-label={`编辑「${entry.title}」的笔记`}
                          rows={5}
                          value={draftNotes}
                          disabled={mutating}
                          placeholder="输入笔记内容，支持 > 引用摘录与原文定位链接…"
                          className="text-[13px] leading-[1.6]"
                          onChange={(event) => setDraftNotes(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.nativeEvent.isComposing) return
                            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !mutating && !overLimit) {
                              event.preventDefault()
                              void handleSaveNotes(entry, { forceOverwrite: hasExternalConflict })
                            }
                          }}
                        />

                        {hasExternalConflict ? (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-ds-xs border border-ds-warning/35 bg-ds-warning-soft px-3 py-2 text-xs text-ds-warning">
                            <span>检测到该书签笔记已在其他页面更新，直接保存将覆盖最新内容。</span>
                            <Button
                              size="sm"
                              type="button"
                              variant="ghost"
                              disabled={mutating}
                              onClick={() => reloadLatestIntoEditor(entry)}
                              className="!px-3"
                            >
                              载入最新内容
                            </Button>
                          </div>
                        ) : null}

                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span
                            className={`text-xs tabular-nums ${
                              overLimit
                                ? 'text-ds-danger-text'
                                : nearLimit
                                  ? 'text-ds-warning'
                                  : 'text-ds-text-muted'
                            }`}
                          >
                            {draftNotes.length} / {BOOKMARK_TAG_NOTES_LIMIT}
                          </span>

                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              size="sm"
                              type="button"
                              variant="danger"
                              disabled={mutating}
                              onClick={() => void handleClearNotes(entry)}
                              className="!px-3"
                            >
                              <Icon name="Trash2" size={12} aria-hidden="true" />
                              <span>清空笔记</span>
                            </Button>
                            <Button
                              size="sm"
                              type="button"
                              variant="ghost"
                              disabled={mutating}
                              onClick={cancelEditing}
                              className="!px-3"
                            >
                              取消
                            </Button>
                            <Button
                              size="sm"
                              type="button"
                              variant="primary"
                              disabled={mutating || overLimit}
                              onClick={() =>
                                void handleSaveNotes(entry, {
                                  forceOverwrite: hasExternalConflict
                                })
                              }
                              className="!px-3"
                            >
                              <Icon name="Check" size={12} aria-hidden="true" />
                              <span>{hasExternalConflict ? '仍要覆盖保存' : '保存'}</span>
                            </Button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <>
                        {entry.clips.length > 0 ? (
                          <div className="flex flex-col gap-2">
                            {entry.clips.map((clip) => {
                              const canJumpToHighlight = isSafeHttpUrl(clip.fragmentUrl)
                              return (
                                <div
                                  key={`${entry.bookmarkId}-clip-${clip.blockIndex}`}
                                  className={CLIP_CARD_CLASS}
                                >
                                  <blockquote className="m-0 whitespace-pre-wrap break-words text-[13px] leading-[1.6] text-ds-text-primary">
                                    {clip.quote}
                                  </blockquote>
                                  <div className="mt-2 flex flex-wrap items-center gap-2">
                                    {canJumpToHighlight ? (
                                      <Button
                                        size="sm"
                                        type="button"
                                        variant="secondary"
                                        disabled={mutating}
                                        onClick={() => void handleOpenFragmentUrl(clip.fragmentUrl)}
                                        className="!px-3"
                                      >
                                        <Icon name="ExternalLink" size={12} aria-hidden="true" />
                                        <span>定位原文</span>
                                      </Button>
                                    ) : null}
                                    <Button
                                      size="sm"
                                      type="button"
                                      variant="ghost"
                                      disabled={mutating}
                                      data-copied={copiedKey === `clip:${entry.bookmarkId}:${clip.blockIndex}` ? 'true' : undefined}
                                      className={`${COPY_INLINE_BUTTON_CLASS} !px-3`}
                                      onClick={() => void handleCopyClip(entry.bookmarkId, clip)}
                                    >
                                      <span className="t-icon-swap h-3 w-3 shrink-0" aria-hidden="true">
                                        <span className="t-icon" data-visible={copiedKey !== `clip:${entry.bookmarkId}:${clip.blockIndex}`}>
                                          <Icon name="Copy" size={12} aria-hidden="true" />
                                        </span>
                                        <span className="t-icon" data-visible={copiedKey === `clip:${entry.bookmarkId}:${clip.blockIndex}`}>
                                          <Icon name="Check" size={12} aria-hidden="true" />
                                        </span>
                                      </span>
                                      <span>复制</span>
                                    </Button>
                                    <Button
                                      size="sm"
                                      type="button"
                                      variant="ghost"
                                      disabled={mutating}
                                      className="text-ds-text-muted hover:text-ds-danger-text !px-3"
                                      onClick={() => void handleDeleteClip(entry, clip)}
                                    >
                                      <Icon name="Trash2" size={12} aria-hidden="true" />
                                      <span>删除摘录</span>
                                    </Button>
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        ) : null}

                        {entry.plainNotes ? (
                          <p className={PLAIN_NOTES_CLASS}>{entry.plainNotes}</p>
                        ) : null}
                      </>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {filteredEntries.length > PAGE_SIZE ? (
        <div className={HIGHLIGHTS_PAGINATION_CLASS} aria-label="摘录列表分页">
          <span className={OPTION_PAGINATION_LABEL_CLASS}>显示范围</span>
          <span className={OPTION_PAGINATION_RANGE_VALUE_CLASS}>
            {rangeStart}–{rangeEnd} / {filteredEntries.length}
          </span>
          <Button
            size="sm"
            type="button"
            variant="secondary"
            disabled={safePage <= 1}
            onClick={() => setCurrentPage((page) => Math.max(1, page - 1))}
            className="!px-3"
          >
            上一页
          </Button>
          <span className={OPTION_PAGINATION_PAGE_VALUE_CLASS}>
            {safePage} / {totalPages}
          </span>
          <Button
            size="sm"
            type="button"
            variant="secondary"
            disabled={safePage >= totalPages}
            onClick={() => setCurrentPage((page) => Math.min(totalPages, page + 1))}
            className="!px-3"
          >
            下一页
          </Button>
        </div>
      ) : null}
    </div>
  )
}
