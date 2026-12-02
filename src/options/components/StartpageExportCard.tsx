import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import {
  buildStartpageExportModel,
  generateStartpageHtml,
  type StartpageExportOptions,
  type StartpageExportModel,
  type StartpageExportTheme
} from '../../shared/bookmark-startpage-export.js'
import { loadBookmarkTagIndex, type BookmarkTagIndex } from '../../shared/bookmark-tags.js'
import { getFreshBookmarkTree } from '../../shared/bookmarks-api.js'
import { ROOT_ID, STORAGE_KEYS } from '../../shared/constants.js'
import { AiProviderCard } from '../../ui/ai/AiProviderCard'
import { Badge } from '../../ui/base/Badge'
import { Button } from '../../ui/base/Button'
import { CloseButton } from '../../ui/base/CloseButton'
import {
  DialogBackdrop,
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPanel
} from '../../ui/base/Dialog'
import { Input } from '../../ui/base/Input'
import { Select, type SelectOption } from '../../ui/base/Select'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { SwitchControl } from '../../ui/base/Switch'
import { ToggleGroup, type ToggleGroupItem } from '../../ui/base/ToggleGroup'
import { Icon } from '../../ui/icons/Icon'
import {
  readOptionsSectionAnchor,
  readOptionsSectionKey,
  subscribeToOptionsSectionChanges
} from '../options-section-store.js'
import { subscribeToBookmarkLibraryChanges } from '../sections/power-toolbox.js'
import {
  AI_SETTINGS_CARD_CLASS,
  AI_SETTINGS_HEADER_CLASS,
  AI_SETTINGS_HEADER_BORDERLESS_CLASS,
  AI_SETTINGS_SUBTITLE_CLASS,
  AI_SETTINGS_SWITCH_CONTROL_CLASS,
  AI_SETTINGS_SWITCH_THUMB_CLASS,
  AI_SETTINGS_SWITCH_WRAP_CLASS,
  AI_SETTINGS_TITLE_CLASS
} from './ai-settings-card-classes.js'
import { BACKUP_CARD_COPY_CLASS } from './BackupRow.js'
import {
  BACKUP_TOOL_COMPACT_ACTIONS_CLASS,
  STARTPAGE_EXPORT_DESCRIPTION,
  STARTPAGE_EXPORT_TITLE
} from './BackupToolPlaceholders.js'
import {
  OPTIONS_MODAL_BACKDROP_CLASS,
  OPTIONS_MODAL_TITLE_CLASS
} from './options-modal-classes.js'
import { OPTIONS_REDUCED_MOTION_SURFACE_CLASS } from './options-motion-classes.js'

type ExportStatusTone = 'neutral' | 'success' | 'warning' | 'error'

export interface StartpageExportCardProps {
  active?: boolean
}

interface ScopeFolderOption {
  id: string
  label: string
  path: string
}

const ALL_BOOKMARKS_SCOPE: ScopeFolderOption = { id: '__all__', label: '全部书签', path: '全部书签' }
let documentExportScope: ScopeFolderOption | null = null
const DOWNLOAD_BUTTON_CLASS = 'shrink-0 whitespace-nowrap disabled:text-ds-text-secondary! disabled:transition-none!'
const DEFAULT_PAGE_TITLE = '我的书签导航'
const DEFAULT_STATUS_COPY = STARTPAGE_EXPORT_DESCRIPTION
const DOWNLOAD_REVOKE_DELAY_MS = 10_000
const TAG_STORAGE_DEBOUNCE_MS = 180
const PREVIEW_PAGE_SIZE = 120
const PREVIEW_MAX_VISIBLE_FOLDERS = 18
const PREVIEW_MAX_VISIBLE_TAGS = 20

const THEME_OPTIONS: ToggleGroupItem[] = [
  { value: 'dark', label: '深色' },
  { value: 'light', label: '浅色' },
  { value: 'system', label: '跟随系统' }
].map(({ value, label }) => ({ value, label, attributes: { id: 'startpage-theme-' + value, 'aria-label': label } }))

const OPTION_GRID_CLASS =
  'grid grid-cols-2 gap-3 max-[760px]:grid-cols-1'

const FIELD_LABEL_CLASS =
  'mb-2 block text-xs font-medium leading-4 text-ds-text-secondary'

const CONTROLS_ROW_CLASS =
  'flex flex-wrap items-center justify-between gap-3'

const SWITCH_GROUP_CLASS =
  'flex flex-wrap items-center gap-x-5 gap-y-2'

const SWITCH_ITEM_CLASS =
  'inline-flex cursor-pointer items-center gap-2 text-[13px] font-medium text-ds-text-primary select-none'

const SUMMARY_ROW_CLASS =
  'flex flex-wrap items-center gap-x-2 gap-y-2 text-xs text-ds-text-secondary tabular-nums'

const TITLE_INPUT_CLASS =
  'bg-ds-page hover:border-ds-border-hover focus:border-ds-focus'

const PREVIEW_MODAL_PANEL_CLASS =
  `options-modal-panel [&_[data-control-size=sm]]:px-3 pointer-events-auto z-10 flex h-[min(84vh,720px)] w-[min(94vw,980px)] flex-col overflow-hidden rounded-ds-dialog border border-ds-border bg-ds-surface-1 text-ds-text-primary shadow-none outline-none max-[640px]:rounded-ds-card ${OPTIONS_REDUCED_MOTION_SURFACE_CLASS}`

function hasChromeBookmarksApi(): boolean {
  return typeof chrome !== 'undefined' && typeof chrome.bookmarks?.getTree === 'function'
}

function buildPreviewFolderDescendantMap(
  folders: readonly { id: string; parentId: string | null }[]
): Map<string, Set<string>> {
  const childrenByParent = new Map<string, string[]>()
  for (const folder of folders) {
    if (!folder.parentId) {
      continue
    }
    const siblings = childrenByParent.get(folder.parentId) || []
    siblings.push(folder.id)
    childrenByParent.set(folder.parentId, siblings)
  }

  const descendantsMap = new Map<string, Set<string>>()
  for (const folder of folders) {
    const descendants = new Set<string>([folder.id])
    const stack = [folder.id]
    while (stack.length > 0) {
      const currentId = stack.pop()
      if (!currentId) {
        continue
      }
      const childIds = childrenByParent.get(currentId)
      if (!childIds) {
        continue
      }
      for (const childId of childIds) {
        if (!descendants.has(childId)) {
          descendants.add(childId)
          stack.push(childId)
        }
      }
    }
    descendantsMap.set(folder.id, descendants)
  }
  return descendantsMap
}

function collectScopeFolderOptions(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[]
): ScopeFolderOption[] {
  const collected: ScopeFolderOption[] = []

  function traverseNode(
    node: chrome.bookmarks.BookmarkTreeNode,
    parentPath: string,
    depth: number
  ): void {
    if (!node || typeof node.url === 'string') {
      return
    }

    const normalizedId = String(node.id ?? '').trim()
    const isSyntheticRoot = normalizedId === ROOT_ID
    const folderTitle = String(node.title ?? '').trim() || (isSyntheticRoot ? '' : '未命名文件夹')
    const currentPath = isSyntheticRoot
      ? ''
      : parentPath
        ? `${parentPath} / ${folderTitle}`
        : folderTitle

    if (!isSyntheticRoot && normalizedId) {
      const indentPrefix = depth > 0 ? `${'　'.repeat(Math.min(depth, 5))}└ ` : ''
      collected.push({
        id: normalizedId,
        path: currentPath,
        label: depth > 0 ? `${indentPrefix}${currentPath}` : currentPath
      })
    }

    if (Array.isArray(node.children)) {
      const nextDepth = isSyntheticRoot ? depth : depth + 1
      for (const childNode of node.children) {
        traverseNode(childNode, currentPath, nextDepth)
      }
    }
  }

  for (const rootNode of tree) {
    traverseNode(rootNode, '', 0)
  }

  return collected
}

export function StartpageExportCard({ active = true }: StartpageExportCardProps = {}) {
  const [expanded, setExpanded] = useState<boolean>(
    () => readOptionsSectionKey() === 'backup' && readOptionsSectionAnchor() === 'startpage'
  )
  const [bookmarkTree, setBookmarkTree] = useState<chrome.bookmarks.BookmarkTreeNode[]>([])
  const [tagIndex, setTagIndex] = useState<BookmarkTagIndex | null>(null)
  const [loading, setLoading] = useState<boolean>(
    () => active && readOptionsSectionKey() === 'backup' && readOptionsSectionAnchor() === 'startpage'
  )
  const [loadError, setLoadError] = useState('')
  const [selectedScope, setSelectedScope] = useState(() => documentExportScope)
  const [pageTitle, setPageTitle] = useState(DEFAULT_PAGE_TITLE)
  const [defaultTheme, setDefaultTheme] = useState<StartpageExportTheme>('dark')
  const [includeTags, setIncludeTags] = useState(true)
  const [includeNotes, setIncludeNotes] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')
  const [statusTone, setStatusTone] = useState<ExportStatusTone>('neutral')
  const [generating, setGenerating] = useState(false)
  const outputPendingRef = useRef(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [previewModel, setPreviewModel] = useState<StartpageExportModel | null>(null)
  const [previewSearch, setPreviewSearch] = useState('')
  const [previewFolderId, setPreviewFolderId] = useState('')
  const [previewTag, setPreviewTag] = useState('')
  const [previewVisibleLimit, setPreviewVisibleLimit] = useState(PREVIEW_PAGE_SIZE)
  const [showAllPreviewFolders, setShowAllPreviewFolders] = useState(false)
  const [showAllPreviewTags, setShowAllPreviewTags] = useState(false)
  const deferredPreviewSearch = useDeferredValue(previewSearch)

  const mountedRef = useRef(true)
  const hasLoadedOnceRef = useRef(false)
  const loadRequestIdRef = useRef(0)
  const workspaceActive = active && expanded
  const workspaceActiveRef = useRef(workspaceActive)
  const needsRefreshRef = useRef(true)
  const storageDebounceTimerRef = useRef<number | null>(null)
  const retainedPreviewRef = useRef<StartpageExportModel | null>(null)
  const downloadRevokeTimersRef = useRef<Map<string, number>>(new Map())

  useEffect(() => {
    const syncExpandedFromAnchor = () => {
      if (readOptionsSectionKey() === 'backup' && readOptionsSectionAnchor() === 'startpage') {
        setExpanded(true)
      }
    }
    const unsubscribe = subscribeToOptionsSectionChanges(syncExpandedFromAnchor)
    window.addEventListener('popstate', syncExpandedFromAnchor)
    window.addEventListener('hashchange', syncExpandedFromAnchor)
    return () => {
      unsubscribe()
      window.removeEventListener('popstate', syncExpandedFromAnchor)
      window.removeEventListener('hashchange', syncExpandedFromAnchor)
    }
  }, [])

  const revokeAllDownloadBlobUrls = useCallback(() => {
    for (const [blobUrl, timerId] of downloadRevokeTimersRef.current.entries()) {
      window.clearTimeout(timerId)
      URL.revokeObjectURL(blobUrl)
    }
    downloadRevokeTimersRef.current.clear()
  }, [])

  const loadLibraryData = useCallback(async (mode: 'load' | 'refresh' = 'load') => {
    const requestId = loadRequestIdRef.current + 1
    loadRequestIdRef.current = requestId

    if (mode === 'load' && mountedRef.current) {
      setLoading(true)
    }

    try {
      if (!hasChromeBookmarksApi()) throw new Error('当前环境不可访问浏览器书签接口，无法读取书签库。')
      const tagIndexResult = await loadBookmarkTagIndex().catch(error => {
        console.warn('读取导航页标签与笔记失败。', error)
        return null
      })
      const tree = await getFreshBookmarkTree()
      if (loadRequestIdRef.current !== requestId) return { error: '读取期间书签库已更新，请重试。' }

      if (mountedRef.current) {
        hasLoadedOnceRef.current = true
        needsRefreshRef.current = false
        setBookmarkTree(tree)
        setTagIndex(tagIndexResult)
        setLoadError('')
      }
      return { tree, tagIndex: tagIndexResult }
    } catch (error) {
      const detail = error instanceof Error && error.message ? error.message : '无法读取当前书签库，请重试。'
      if (mountedRef.current && loadRequestIdRef.current === requestId) {
        setLoadError(detail)
      }
      return { error: detail }
    } finally {
      if (mountedRef.current && loadRequestIdRef.current === requestId) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    workspaceActiveRef.current = workspaceActive
    if (workspaceActive && needsRefreshRef.current) {
      void loadLibraryData(hasLoadedOnceRef.current ? 'refresh' : 'load')
    }
  }, [loadLibraryData, workspaceActive])

  useEffect(() => {
    mountedRef.current = true

    const unsubscribe = subscribeToBookmarkLibraryChanges(() => {
      if (!mountedRef.current) {
        return
      }
      if (!workspaceActiveRef.current) {
        needsRefreshRef.current = true
        return
      }
      void loadLibraryData('refresh')
    })

    const storageOnChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' || !(STORAGE_KEYS.bookmarkTagIndex in changes) || !mountedRef.current) {
        return
      }
      if (!workspaceActiveRef.current) {
        needsRefreshRef.current = true
        return
      }
      if (storageDebounceTimerRef.current !== null) {
        window.clearTimeout(storageDebounceTimerRef.current)
      }
      storageDebounceTimerRef.current = window.setTimeout(() => {
        storageDebounceTimerRef.current = null
        if (!mountedRef.current) {
          return
        }
        if (!workspaceActiveRef.current) {
          needsRefreshRef.current = true
          return
        }
        void loadLibraryData('refresh')
      }, TAG_STORAGE_DEBOUNCE_MS)
    }
    storageOnChanged?.addListener(handleStorageChanged)

    return () => {
      mountedRef.current = false
      if (storageDebounceTimerRef.current !== null) {
        window.clearTimeout(storageDebounceTimerRef.current)
        storageDebounceTimerRef.current = null
      }
      unsubscribe()
      storageOnChanged?.removeListener(handleStorageChanged)
      revokeAllDownloadBlobUrls()
    }
  }, [loadLibraryData, revokeAllDownloadBlobUrls])

  const scopeFolderOptions = useMemo(
    () => collectScopeFolderOptions(bookmarkTree),
    [bookmarkTree]
  )
  const scopeFolderId = selectedScope?.id === ALL_BOOKMARKS_SCOPE.id ? undefined : selectedScope?.id
  const unlistedScope = scopeFolderId && !scopeFolderOptions.some(folder => folder.id === scopeFolderId) ? selectedScope : null
  const missingScope = hasLoadedOnceRef.current ? unlistedScope : null

  const scopeSelectOptions = useMemo<SelectOption[]>(
    () => [
      { value: ALL_BOOKMARKS_SCOPE.id, label: ALL_BOOKMARKS_SCOPE.label },
      ...(unlistedScope ? [{ value: unlistedScope.id, label: missingScope ? '重新选择目录' : unlistedScope.label, disabled: true }] : []),
      ...scopeFolderOptions.map((folder) => ({
        value: folder.id,
        label: folder.label
      }))
    ],
    [missingScope, scopeFolderOptions, unlistedScope]
  )

  useEffect(() => {
    if (missingScope || loadError) setPreviewOpen(false)
  }, [missingScope, loadError])

  const baseExportOptions = useMemo<StartpageExportOptions>(
    () => ({
      title: DEFAULT_PAGE_TITLE,
      scopeFolderId,
      includeTags,
      includeNotes
    }),
    [includeNotes, includeTags, scopeFolderId]
  )

  const exportModel = useMemo(
    () =>
      expanded && selectedScope && !missingScope && !loadError && hasLoadedOnceRef.current
        ? buildStartpageExportModel(bookmarkTree, tagIndex, baseExportOptions)
        : null,
    [baseExportOptions, bookmarkTree, expanded, loadError, missingScope, selectedScope, tagIndex]
  )

  const effectivePageTitle = pageTitle.trim() || DEFAULT_PAGE_TITLE

  const handleOutput = async (kind: 'download' | 'preview') => {
    if (outputPendingRef.current || !workspaceActiveRef.current || !selectedScope || !hasLoadedOnceRef.current || missingScope || loading || loadError) return
    outputPendingRef.current = true
    setGenerating(true)
    setStatusMessage('')
    try {
      const snapshot = await loadLibraryData('refresh')
      if (!mountedRef.current || !workspaceActiveRef.current) return
      if ('error' in snapshot) throw new Error(snapshot.error)
      if (!snapshot.tagIndex && (baseExportOptions.includeTags || baseExportOptions.includeNotes)) {
        throw new Error('无法读取标签或笔记。请重试，或取消包含标签和笔记。')
      }
      const options = { ...baseExportOptions, defaultTheme, title: effectivePageTitle, exportedAt: new Date() }
      if (kind === 'preview') {
        const model = buildStartpageExportModel(snapshot.tree, snapshot.tagIndex, options)
        retainedPreviewRef.current = model
        setPreviewModel(model)
        setPreviewSearch('')
        setPreviewFolderId('')
        setPreviewTag('')
        setPreviewVisibleLimit(PREVIEW_PAGE_SIZE)
        setShowAllPreviewFolders(false)
        setShowAllPreviewTags(false)
        setPreviewOpen(true)
        setStatusMessage(`已打开交互预览（${model.summary.bookmarkCount} 条书签，${model.summary.folderCount} 个文件夹）。`)
      } else {
        const result = generateStartpageHtml(snapshot.tree, snapshot.tagIndex, options)
        const blobUrl = URL.createObjectURL(new Blob([result.html], { type: 'text/html;charset=utf-8' }))
        try {
          const link = document.createElement('a')
          link.href = blobUrl
          link.download = result.suggestedFilename
          link.click()
        } catch (error) {
          URL.revokeObjectURL(blobUrl)
          throw error
        }
        const timer = window.setTimeout(() => {
          URL.revokeObjectURL(blobUrl)
          downloadRevokeTimersRef.current.delete(blobUrl)
        }, DOWNLOAD_REVOKE_DELAY_MS)
        downloadRevokeTimersRef.current.set(blobUrl, timer)
        setStatusMessage(`已导出 ${result.suggestedFilename}（${result.summary.bookmarkCount} 条书签，${result.summary.folderCount} 个文件夹）。`)
      }
      setStatusTone('success')
    } catch (error) {
      if (mountedRef.current && workspaceActiveRef.current) {
        setPreviewOpen(false)
        const detail = error instanceof Error && error.message ? error.message : '无法生成导航页，请重试。'
        setStatusMessage(`${kind === 'preview' ? '预览' : '导出'}失败：${detail}`)
        setStatusTone('error')
      }
    } finally {
      outputPendingRef.current = false
      if (mountedRef.current) setGenerating(false)
    }
  }

  const activePreviewModel = previewModel || retainedPreviewRef.current
  const previewFolderDescendants = useMemo(
    () =>
      activePreviewModel
        ? buildPreviewFolderDescendantMap(activePreviewModel.payload.folders)
        : new Map<string, Set<string>>(),
    [activePreviewModel]
  )

  const filteredPreviewBookmarks = useMemo(() => {
    if (!activePreviewModel) {
      return []
    }
    const trimmedQuery = deferredPreviewSearch.trim().toLowerCase()
    const tokens = trimmedQuery ? trimmedQuery.split(/\s+/).filter(Boolean) : []
    const allowedFolderIds = previewFolderId
      ? previewFolderDescendants.get(previewFolderId) || null
      : null
    const activeTagLower = previewTag.trim().toLowerCase()

    return activePreviewModel.payload.bookmarks.filter((bookmark) => {
      if (allowedFolderIds && !allowedFolderIds.has(bookmark.folderId)) {
        return false
      }
      if (activeTagLower) {
        const matchesTag = (bookmark.tags || []).some(
          (tagValue) => tagValue.toLowerCase() === activeTagLower
        )
        if (!matchesTag) {
          return false
        }
      }
      if (tokens.length > 0) {
        const haystack = [
          bookmark.title,
          bookmark.url,
          bookmark.host,
          bookmark.folderPath,
          ...(bookmark.tags || []),
          bookmark.notes || ''
        ]
          .join(' ')
          .toLowerCase()
        for (const token of tokens) {
          if (!haystack.includes(token)) {
            return false
          }
        }
      }
      return true
    })
  }, [
    activePreviewModel,
    deferredPreviewSearch,
    previewFolderDescendants,
    previewFolderId,
    previewTag
  ])

  const handleThemeChange = useCallback((nextValues: string[]) => {
    const selectedValue = nextValues[0]
    if (
      selectedValue === 'dark' ||
      selectedValue === 'light' ||
      selectedValue === 'system'
    ) {
      setDefaultTheme(selectedValue)
    }
  }, [])

  const summary = exportModel?.summary
  const actionsDisabled = loading || Boolean(loadError) || generating
  const outputDisabled = actionsDisabled || !selectedScope || !hasLoadedOnceRef.current || Boolean(missingScope)
  const effectiveStatusMessage =
    loadError || (missingScope ? <>原目录已不可用：<span className="[overflow-wrap:anywhere]">{missingScope.path}</span></> : statusMessage || DEFAULT_STATUS_COPY)
  const effectiveStatusTone: ExportStatusTone = loadError
    ? 'error'
    : missingScope ? 'warning' : statusMessage
      ? statusTone
      : 'neutral'

  return (
    <>
      <AiProviderCard
        as="section"
        id="settings-startpage-export"
        aria-labelledby="startpage-export-title"
        aria-busy={loading || generating || undefined}
        className={`${AI_SETTINGS_CARD_CLASS} ${BACKUP_TOOL_COMPACT_ACTIONS_CLASS}`}
        title={
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h2 id="startpage-export-title" className={AI_SETTINGS_TITLE_CLASS}>
              {STARTPAGE_EXPORT_TITLE}
            </h2>
            {expanded && !loading && summary ? (
              <Badge tone="neutral" className="py-0! tabular-nums">
                {summary.bookmarkCount} 条
              </Badge>
            ) : null}
          </div>
        }
        description={
          <StatusMessage
            id="startpage-export-status"
            className={AI_SETTINGS_SUBTITLE_CLASS}
            reserve={[DEFAULT_STATUS_COPY]}
            tone={effectiveStatusTone}
          >
            {effectiveStatusMessage}
          </StatusMessage>
        }
        status={
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {expanded ? (
              <>
                {loadError ? (
                  <Button
                    id="startpage-export-retry"
                    size="sm"
                    type="button"
                    variant="secondary"
                    disabled={loading}
                    className="shrink-0 whitespace-nowrap"
                    onClick={() => void loadLibraryData()}
                  >
                    <Icon name="RefreshCw" size={14} aria-hidden="true" />
                    <span>重试加载</span>
                  </Button>
                ) : null}
                <Button
                  id="startpage-export-download"
                  size="sm"
                  type="button"
                  variant={outputDisabled ? 'secondary' : 'primary'}
                  disabled={outputDisabled}
                  className={DOWNLOAD_BUTTON_CLASS}
                  onClick={() => void handleOutput('download')}
                >
                  <Icon name="Download" size={14} aria-hidden="true" />
                  <span>导出导航页 .html</span>
                </Button>
                <Button
                  id="startpage-export-preview"
                  size="sm"
                  type="button"
                  variant="secondary"
                  disabled={outputDisabled}
                  className="shrink-0 whitespace-nowrap"
                  onClick={() => void handleOutput('preview')}
                >
                  <Icon name="ExternalLink" size={14} aria-hidden="true" />
                  <span>本地预览</span>
                </Button>
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  aria-expanded={true}
                  className="shrink-0 whitespace-nowrap"
                  onClick={() => setExpanded(false)}
                >
                  <span>收起</span>
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                type="button"
                variant="secondary"
                aria-expanded={false}
                className="shrink-0 whitespace-nowrap"
                onClick={() => setExpanded(true)}
              >
                <Icon name="Globe" size={14} aria-hidden="true" />
                <span>配置并导出</span>
              </Button>
            )}
          </div>
        }
        headerClassName={expanded ? AI_SETTINGS_HEADER_CLASS : AI_SETTINGS_HEADER_BORDERLESS_CLASS}
        copyClassName={BACKUP_CARD_COPY_CLASS}
        iconName={false}
        bodyClassName="flex flex-col gap-4 px-5 py-4 max-[760px]:px-4"
      >
        {expanded ? (
          <>
      <div className={OPTION_GRID_CLASS}>
        <div className="min-w-0">
          <label htmlFor="startpage-export-scope-control" className={FIELD_LABEL_CLASS}>
            导出范围
          </label>
          <Select
            id="startpage-export-scope"
            className="gap-2!"
            ariaLabel="导出范围"
            searchable="auto"
            searchPlaceholder="搜索导出范围…"
            value={selectedScope?.id ?? null}
            placeholder="请选择导出范围"
            disabled={actionsDisabled}
            options={scopeSelectOptions}
            popupClassName="max-w-[calc(100vw_-_24px)]"
            itemClassName="min-w-0 whitespace-normal [overflow-wrap:anywhere]"
            onValueChange={(nextValue) => {
              const choice = nextValue === ALL_BOOKMARKS_SCOPE.id ? ALL_BOOKMARKS_SCOPE : scopeFolderOptions.find(option => option.id === nextValue)
              if (outputPendingRef.current || !choice) return
              documentExportScope = choice
              setSelectedScope(choice)
              setStatusMessage('')
            }}
          />
        </div>

        <div className="min-w-0">
          <label htmlFor="startpage-export-page-title" className={FIELD_LABEL_CLASS}>
            页面标题
          </label>
          <Input
            id="startpage-export-page-title"
            type="text"
            size="md"
            value={pageTitle}
            disabled={actionsDisabled}
            placeholder={DEFAULT_PAGE_TITLE}
            className={TITLE_INPUT_CLASS}
            onChange={(event) => setPageTitle(event.currentTarget.value)}
          />
        </div>
      </div>

      <div className={CONTROLS_ROW_CLASS}>
        <div className="flex flex-wrap items-center gap-2">
          <label id="startpage-theme-label" htmlFor={`startpage-theme-${defaultTheme}`} className="text-xs font-medium text-ds-text-secondary">
            默认主题
          </label>
          <ToggleGroup
            aria-labelledby="startpage-theme-label"
            value={defaultTheme}
            items={THEME_OPTIONS}
            disabled={actionsDisabled}
            className="w-fit"
            itemClassName="h-7 px-2 py-0! text-xs font-medium data-[pressed]:bg-ds-accent-soft data-[pressed]:text-ds-accent-text"
            onValueChange={handleThemeChange}
          />
        </div>

        <div className={SWITCH_GROUP_CLASS}>
          <label htmlFor="startpage-export-include-tags" className={SWITCH_ITEM_CLASS}>
            <span className={AI_SETTINGS_SWITCH_WRAP_CLASS}>
              <SwitchControl
                id="startpage-export-include-tags"
                nativeButton
                render={<button type="button" />}
                checked={includeTags}
                disabled={actionsDisabled}
                aria-labelledby="startpage-export-include-tags-label"
                className={AI_SETTINGS_SWITCH_CONTROL_CLASS}
                thumbClassName={AI_SETTINGS_SWITCH_THUMB_CLASS}
                onCheckedChange={(checked) => setIncludeTags(Boolean(checked))}
              />
            </span>
            <span id="startpage-export-include-tags-label">包含标签</span>
          </label>

          <label htmlFor="startpage-export-include-notes" className={SWITCH_ITEM_CLASS}>
            <span className={AI_SETTINGS_SWITCH_WRAP_CLASS}>
              <SwitchControl
                id="startpage-export-include-notes"
                nativeButton
                render={<button type="button" />}
                checked={includeNotes}
                disabled={actionsDisabled}
                aria-labelledby="startpage-export-include-notes-label"
                className={AI_SETTINGS_SWITCH_CONTROL_CLASS}
                thumbClassName={AI_SETTINGS_SWITCH_THUMB_CLASS}
                onCheckedChange={(checked) => setIncludeNotes(Boolean(checked))}
              />
            </span>
            <span id="startpage-export-include-notes-label">包含笔记</span>
          </label>
        </div>
      </div>

      <div className={SUMMARY_ROW_CLASS} aria-live="polite">
        {loading ? (
          <span>正在统计书签与文件夹…</span>
        ) : !summary ? (
          <span>{missingScope ? '范围不可用，请重新选择目录。' : selectedScope ? '暂无范围统计。' : '尚未选择导出范围。'}</span>
        ) : (
          <>
            <span className="font-medium text-ds-text-primary">
              范围：{summary.scopeTitle}
            </span>
            <span aria-hidden="true">·</span>
            <span>将导出 {summary.bookmarkCount} 条书签</span>
            <span aria-hidden="true">·</span>
            <span>{summary.folderCount} 个文件夹</span>
            {includeTags && summary.taggedCount > 0 ? (
              <>
                <span aria-hidden="true">·</span>
                <span>含标签 {summary.taggedCount} 条</span>
              </>
            ) : null}
            {includeNotes && summary.notedCount > 0 ? (
              <>
                <span aria-hidden="true">·</span>
                <span>含笔记 {summary.notedCount} 条</span>
              </>
            ) : null}
            {summary.skippedUnsafeCount > 0 ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-ds-warning-text">
                  已自动跳过 {summary.skippedUnsafeCount} 条受限或含凭据链接
                </span>
              </>
            ) : null}
          </>
        )}
      </div>
          </>
        ) : null}
      </AiProviderCard>

      <DialogOverlay
        className="pointer-events-none fixed inset-0 z-30 grid place-items-center p-4"
        open={previewOpen}
        onOpenChange={(nextOpen, event, cancel) => {
          if (!nextOpen) {
            if (
              event instanceof KeyboardEvent &&
              event.key === 'Escape' &&
              !event.isComposing &&
              event.keyCode !== 229 &&
              previewSearch
            ) {
              cancel?.()
              event.preventDefault()
              setPreviewSearch('')
              setPreviewVisibleLimit(PREVIEW_PAGE_SIZE)
              return
            }
            setPreviewOpen(false)
          }
        }}
        modal
        disablePointerDismissal
        keepMounted={false}
      >
        <DialogBackdrop
          className={OPTIONS_MODAL_BACKDROP_CLASS}
          onClick={() => setPreviewOpen(false)}
        />
        <DialogPanel
          id="startpage-preview-dialog"
          layout="workspace"
          className={PREVIEW_MODAL_PANEL_CLASS}
          aria-labelledby="startpage-preview-dialog-title"
        >
          {activePreviewModel ? (
            <>
              <DialogHeader className="border-b border-ds-border-subtle px-5 py-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2
                        id="startpage-preview-dialog-title"
                        className={OPTIONS_MODAL_TITLE_CLASS}
                      >
                        {activePreviewModel.payload.title}
                      </h2>
                      <Badge tone="neutral" className="py-0! tabular-nums">
                        {activePreviewModel.summary.bookmarkCount} 条书签
                      </Badge>
                      <Badge tone="neutral" className="py-0! tabular-nums">
                        {activePreviewModel.summary.folderCount} 个文件夹
                      </Badge>
                    </div>
                    <p className="mb-0 mt-1 text-xs text-ds-text-secondary">
                      交互式实时预览（与导出的离线 HTML 同源数据；默认导出主题：
                      {activePreviewModel.payload.defaultTheme === 'light'
                        ? '浅色'
                        : activePreviewModel.payload.defaultTheme === 'system'
                          ? '跟随系统'
                          : '深色'}
                      ）
                    </p>
                  </div>
                  <CloseButton
                    label="关闭导航页预览"
                    variant="ghost"
                    size="icon"
                    onClick={() => setPreviewOpen(false)}
                  />
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <div className="relative min-w-[220px] flex-1">
                    <Input
                      id="startpage-preview-search"
                      type="text"
                      inputMode="search"
                      size="sm"
                      value={previewSearch}
                      placeholder="按标题、网址、域名、标签或笔记筛选…"
                      aria-label="筛选预览书签"
                      className="bg-ds-page pl-3! pr-8! text-xs"
                      onChange={(event) => {
                        setPreviewSearch(event.currentTarget.value)
                        setPreviewVisibleLimit(PREVIEW_PAGE_SIZE)
                      }}
                    />
                    {previewSearch ? (
                      <Button
                        type="button"
                        unstyled
                        aria-label="清空预览筛选词"
                        onClick={() => {
                          setPreviewSearch('')
                          setPreviewVisibleLimit(PREVIEW_PAGE_SIZE)
                        }}
                        className="absolute right-2 top-1/2 inline-flex h-5 w-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-muted hover:bg-ds-hover hover:text-ds-text-primary"
                      >
                        <Icon name="X" size={12} aria-hidden="true" />
                      </Button>
                    ) : null}
                  </div>
                  {previewFolderId || previewTag || previewSearch ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setPreviewFolderId('')
                        setPreviewTag('')
                        setPreviewSearch('')
                        setPreviewVisibleLimit(PREVIEW_PAGE_SIZE)
                      }}
                    >
                      重置筛选
                    </Button>
                  ) : null}
                </div>
              </DialogHeader>

              <DialogBody className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
                {activePreviewModel.payload.folders.length > 0 ? (
                  <div
                    role="group"
                    className="flex flex-wrap items-center gap-2"
                    aria-label="预览文件夹筛选"
                  >
                    <Button
                      type="button"
                      unstyled
                      aria-pressed={previewFolderId === ''}
                      onClick={() => {
                        setPreviewFolderId('')
                        setPreviewVisibleLimit(PREVIEW_PAGE_SIZE)
                      }}
                      className={
                        previewFolderId === ''
                          ? 'inline-flex h-6 cursor-pointer items-center rounded-full border border-ds-accent-line bg-ds-accent-soft px-2 text-xs font-medium text-ds-accent-text'
                          : 'inline-flex h-6 cursor-pointer items-center rounded-full border border-ds-border-subtle bg-ds-page px-2 text-xs text-ds-text-secondary hover:border-ds-border-hover hover:text-ds-text-primary'
                      }
                    >
                      全部目录 ({activePreviewModel.summary.bookmarkCount})
                    </Button>
                    {(showAllPreviewFolders
                      ? activePreviewModel.payload.folders
                      : activePreviewModel.payload.folders.slice(0, PREVIEW_MAX_VISIBLE_FOLDERS)
                    ).map((folder) => {
                      const selected = previewFolderId === folder.id
                      return (
                        <Button
                          key={folder.id}
                          type="button"
                          unstyled
                          aria-pressed={selected}
                          title={folder.path}
                          onClick={() => {
                            setPreviewFolderId(selected ? '' : folder.id)
                            setPreviewVisibleLimit(PREVIEW_PAGE_SIZE)
                          }}
                          className={
                            selected
                              ? 'inline-flex h-6 max-w-[200px] cursor-pointer items-center gap-1 truncate rounded-full border border-ds-accent-line bg-ds-accent-soft px-2 text-xs font-medium text-ds-accent-text'
                              : 'inline-flex h-6 max-w-[200px] cursor-pointer items-center gap-1 truncate rounded-full border border-ds-border-subtle bg-ds-page px-2 text-xs text-ds-text-secondary hover:border-ds-border-hover hover:text-ds-text-primary'
                          }
                        >
                          <span className="truncate">{folder.title}</span>
                          <span className="shrink-0 tabular-nums opacity-75">
                            {folder.totalBookmarkCount}
                          </span>
                        </Button>
                      )
                    })}
                    {activePreviewModel.payload.folders.length > PREVIEW_MAX_VISIBLE_FOLDERS ? (
                      <Button
                        type="button"
                        unstyled
                        aria-expanded={showAllPreviewFolders}
                        onClick={() => setShowAllPreviewFolders((previous) => !previous)}
                        className="inline-flex h-6 cursor-pointer items-center rounded-full border border-ds-border-subtle bg-ds-surface-2 px-2 text-xs font-medium text-ds-text-secondary hover:border-ds-border-hover hover:text-ds-text-primary"
                      >
                        {showAllPreviewFolders
                          ? '收起目录'
                          : `展开全部 (+${activePreviewModel.payload.folders.length - PREVIEW_MAX_VISIBLE_FOLDERS})`}
                      </Button>
                    ) : null}
                  </div>
                ) : null}

                {activePreviewModel.payload.includeTags &&
                activePreviewModel.payload.tags.length > 0 ? (
                  <div
                    role="group"
                    className="flex flex-wrap items-center gap-2"
                    aria-label="预览标签筛选"
                  >
                    {(showAllPreviewTags
                      ? activePreviewModel.payload.tags
                      : activePreviewModel.payload.tags.slice(0, PREVIEW_MAX_VISIBLE_TAGS)
                    ).map((facet) => {
                        const selected =
                          previewTag.toLowerCase() === facet.tag.toLowerCase()
                        return (
                          <Button
                            key={facet.tag}
                            type="button"
                            unstyled
                            aria-pressed={selected}
                            onClick={() => {
                              setPreviewTag(selected ? '' : facet.tag)
                              setPreviewVisibleLimit(PREVIEW_PAGE_SIZE)
                            }}
                            className={
                              selected
                                ? 'inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border border-ds-accent-line bg-ds-accent-soft px-2 text-xs font-medium text-ds-accent-text'
                                : 'inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border border-ds-border-subtle bg-ds-surface-2 px-2 text-xs text-ds-text-secondary hover:border-ds-border-hover hover:text-ds-text-primary'
                            }
                          >
                            <span>#{facet.tag}</span>
                            <span className="tabular-nums opacity-75">{facet.count}</span>
                          </Button>
                        )
                      })}
                    {activePreviewModel.payload.tags.length > PREVIEW_MAX_VISIBLE_TAGS ? (
                      <Button
                        type="button"
                        unstyled
                        aria-expanded={showAllPreviewTags}
                        onClick={() => setShowAllPreviewTags((previous) => !previous)}
                        className="inline-flex h-6 cursor-pointer items-center rounded-full border border-ds-border-subtle bg-ds-page px-2 text-xs font-medium text-ds-text-secondary hover:border-ds-border-hover hover:text-ds-text-primary"
                      >
                        {showAllPreviewTags
                          ? '收起标签'
                          : `展开全部 (+${activePreviewModel.payload.tags.length - PREVIEW_MAX_VISIBLE_TAGS})`}
                      </Button>
                    ) : null}
                  </div>
                ) : null}

                {filteredPreviewBookmarks.length === 0 ? (
                  <div className="flex min-h-[160px] flex-col items-center justify-center px-4 py-8 text-center">
                    <p className="m-0 text-sm font-medium text-ds-text-primary">
                      {activePreviewModel.summary.bookmarkCount === 0
                        ? '当前范围暂无可导出的书签'
                        : '没有找到匹配的书签'}
                    </p>
                    <p className="mb-0 mt-1 text-xs text-ds-text-secondary">
                      试试更换关键词，或点击右上角「重置筛选」。
                    </p>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-2 max-[720px]:grid-cols-1">
                      {filteredPreviewBookmarks
                        .slice(0, previewVisibleLimit)
                        .map((bookmark) => (
                          <article
                            key={bookmark.id}
                            data-bookmark-id={bookmark.id}
                            className="flex min-w-0 flex-col gap-2 py-2"
                          >
                            <div className="flex min-w-0 items-start gap-2">
                              <span
                                aria-hidden="true"
                                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-ds-sm bg-ds-surface-2 text-xs font-semibold text-ds-text-primary"
                              >
                                {bookmark.monogram || '#'}
                              </span>
                              <div className="min-w-0 flex-1">
                                <a
                                  href={bookmark.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title={bookmark.url}
                                  className="block truncate text-[13px] font-medium text-ds-text-primary no-underline hover:text-ds-accent-text"
                                >
                                  {bookmark.title}
                                </a>
                                <span className="mt-1 block truncate text-xs text-ds-text-muted">
                                  {bookmark.host} · {bookmark.folderPath}
                                </span>
                              </div>
                            </div>
                            {activePreviewModel.payload.includeTags &&
                            bookmark.tags &&
                            bookmark.tags.length > 0 ? (
                              <div className="flex flex-wrap gap-1">
                                {bookmark.tags.slice(0, 6).map((tagLabel) => (
                                  <span
                                    key={tagLabel}
                                    className="inline-flex items-center rounded-ds-xs bg-ds-surface-2 px-2 py-1 text-xs text-ds-text-secondary"
                                  >
                                    #{tagLabel}
                                  </span>
                                ))}
                              </div>
                            ) : null}
                            {activePreviewModel.payload.includeNotes && bookmark.notes ? (
                              <p className="m-0 line-clamp-2 text-xs leading-relaxed text-ds-text-secondary">
                                {bookmark.notes}
                              </p>
                            ) : null}
                          </article>
                        ))}
                    </div>
                    {filteredPreviewBookmarks.length > previewVisibleLimit ? (
                      <div className="flex justify-center pt-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={() =>
                            setPreviewVisibleLimit((current) => current + PREVIEW_PAGE_SIZE)
                          }
                        >
                          加载更多（剩余 {filteredPreviewBookmarks.length - previewVisibleLimit} 条）
                        </Button>
                      </div>
                    ) : null}
                  </>
                )}
              </DialogBody>

              <DialogFooter className="flex flex-wrap items-center justify-between gap-3 border-t border-ds-border-subtle px-5 py-3">
                <span className="text-xs tabular-nums text-ds-text-secondary">
                  当前显示 {Math.min(filteredPreviewBookmarks.length, previewVisibleLimit)} /{' '}
                  {filteredPreviewBookmarks.length} 条匹配书签
                </span>
                <div className="ml-auto flex shrink-0 items-center gap-2 whitespace-nowrap">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => setPreviewOpen(false)}
                  >
                    关闭
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={outputDisabled ? 'secondary' : 'primary'}
                    disabled={outputDisabled}
                    className={DOWNLOAD_BUTTON_CLASS}
                    onClick={() => void handleOutput('download')}
                  >
                    <Icon name="Download" size={14} aria-hidden="true" />
                    <span>导出导航页 .html</span>
                  </Button>
                </div>
              </DialogFooter>
            </>
          ) : null}
        </DialogPanel>
      </DialogOverlay>
    </>
  )
}
