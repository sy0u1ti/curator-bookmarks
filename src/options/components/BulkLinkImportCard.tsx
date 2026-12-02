import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { withSuppressedAutoBookmarkMutations } from '../../shared/auto-mutation-suppression.js'
import { createAutoBackupBeforeDangerousOperation } from '../../shared/backup.js'
import {
  addManualTagsToBookmarksDetailed,
  normalizeBookmarkTags,
  restoreManualTagsSnapshot,
  type BookmarkTagMutationUndoEntry
} from '../../shared/bookmark-tags.js'
import {
  createBookmark,
  getBookmarkTree,
  removeBookmark
} from '../../shared/bookmarks-api.js'
import { removeEmptyBookmarkFolderIfUnused } from '../../shared/domain-organizer.js'
import {
  MAX_BULK_EXTRACTED_LINKS,
  MAX_BULK_EXTRACT_INPUT_CHARS,
  cleanExistingBulkImportUrls,
  collectNormalizedExistingUrls,
  extractBulkLinksFromText,
  type ExtractedBulkLink
} from '../../shared/bulk-link-extractor.js'
import {
  BOOKMARKS_BAR_ID,
  DEFAULT_INBOX_FOLDER_TITLE,
  LEGACY_INBOX_FOLDER_TITLES,
  ROOT_ID
} from '../../shared/constants.js'
import { AiProviderCard } from '../../ui/ai/AiProviderCard'
import { Badge } from '../../ui/base/Badge'
import { Button } from '../../ui/base/Button'
import { CheckboxControl } from '../../ui/base/Checkbox'
import { Input } from '../../ui/base/Input'
import { Select, type SelectOption } from '../../ui/base/Select'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { SwitchControl } from '../../ui/base/Switch'
import { Textarea } from '../../ui/base/Textarea'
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
  BULK_LINK_IMPORT_DESCRIPTION,
  BULK_LINK_IMPORT_TITLE
} from './BackupToolPlaceholders.js'
import { OPTION_RESULT_CHECKBOX_CLASS } from './option-layout-classes.js'
import { dismissOptionsUndoToast, showOptionsUndoToast } from './options-undo-toast-store.js'

export interface BulkLinkImportCardProps {
  active?: boolean
}

interface FolderOptionItem {
  id: string
  title: string
  path: string
  depth: number
  label: string
}

interface CreatedImportTarget {
  id: string
  parentId: string
  title: string
  url: string
  path: string
}

interface BulkImportUndoSnapshot {
  createdTargets: CreatedImportTarget[]
  createdNormalizedUrls: string[]
  destinationPath: string
  tagUndoEntries: BookmarkTagMutationUndoEntry[]
  createdFolderId?: string
}

type ImportStatusTone = 'neutral' | 'success' | 'warning' | 'error'

const PREVIEW_PAGE_SIZE = 60
const UNDO_BATCH_CHUNK_SIZE = 50

const DEFAULT_STATUS_COPY = BULK_LINK_IMPORT_DESCRIPTION

const TEXTAREA_CLASS =
  'min-h-[116px] max-h-[220px] resize-y rounded-ds-sm border-ds-border bg-ds-page px-3 py-2 text-[13px] leading-relaxed text-ds-text-primary placeholder:text-ds-text-muted hover:border-ds-border-hover focus:border-ds-focus'

const OPTION_GRID_CLASS =
  'grid grid-cols-2 gap-3 max-[760px]:grid-cols-1'

const FIELD_LABEL_CLASS =
  'mb-2 block text-xs font-medium leading-4 text-ds-text-secondary'

const TOGGLE_BAR_CLASS =
  'flex flex-wrap items-center gap-x-5 gap-y-2'

const TOGGLE_ITEM_CLASS =
  'inline-flex cursor-pointer items-center gap-2 text-[13px] font-medium text-ds-text-primary select-none'

const PREVIEW_SHELL_CLASS =
  'min-w-0'

const PREVIEW_HEADER_CLASS =
  'flex flex-wrap items-center justify-between gap-2 border-b border-ds-border-subtle pb-2'

const PREVIEW_LIST_CLASS =
  'm-0 flex max-h-[280px] list-none flex-col divide-y divide-ds-border-subtle overflow-y-auto p-0'

const PREVIEW_ROW_CLASS =
  'flex min-w-0 items-start gap-2 py-3 transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-hover/40'

const INLINE_TITLE_INPUT_CLASS = [
  'h-7 min-w-0 flex-1 rounded-ds-xs border border-transparent bg-transparent px-2!',
  'text-[13px] font-medium text-ds-text-primary placeholder:text-ds-text-muted',
  'hover:border-ds-border focus:border-ds-focus focus:bg-ds-page'
].join(' ')

function normalizeFolderTitle(rawTitle: string): string {
  return rawTitle
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

function collectFolderOptions(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[]
): FolderOptionItem[] {
  const folders: FolderOptionItem[] = []

  function traverseNode(
    node: chrome.bookmarks.BookmarkTreeNode,
    parentPath: string,
    depth: number
  ): void {
    const isRoot = String(node.id) === ROOT_ID
    const nodeTitle = String(node.title || '').trim() || (isRoot ? '' : '未命名文件夹')
    const currentPath = isRoot
      ? ''
      : parentPath
        ? `${parentPath} / ${nodeTitle}`
        : nodeTitle

    if (!node.url && !isRoot) {
      const indentPrefix = depth > 0 ? `${'　'.repeat(depth)}└ ` : ''
      folders.push({
        id: String(node.id),
        title: nodeTitle,
        path: currentPath,
        depth,
        label: depth > 0 ? `${indentPrefix}${currentPath}` : currentPath
      })
    }

    for (const childNode of node.children ?? []) {
      if (!childNode.url) {
        traverseNode(childNode, currentPath, isRoot ? 0 : depth + 1)
      }
    }
  }

  for (const rootNode of tree) {
    traverseNode(rootNode, '', 0)
  }

  return folders
}

function pickDefaultFolderId(folders: readonly FolderOptionItem[]): string {
  const inboxNames = new Set(
    [DEFAULT_INBOX_FOLDER_TITLE, ...LEGACY_INBOX_FOLDER_TITLES].map((name) =>
      normalizeFolderTitle(name)
    )
  )
  const inboxFolder = folders.find((folder) => inboxNames.has(normalizeFolderTitle(folder.title)))
  if (inboxFolder) {
    return inboxFolder.id
  }
  const bookmarksBar = folders.find((folder) => folder.id === BOOKMARKS_BAR_ID)
  if (bookmarksBar) {
    return bookmarksBar.id
  }
  return folders[0]?.id ?? ''
}

function hasChromeBookmarksApi(): boolean {
  const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome
  return Boolean(chromeApi?.bookmarks && typeof chromeApi.bookmarks.getTree === 'function')
}

function indexLiveBookmarksById(
  nodes: readonly chrome.bookmarks.BookmarkTreeNode[]
): Map<string, chrome.bookmarks.BookmarkTreeNode> {
  const bookmarkMap = new Map<string, chrome.bookmarks.BookmarkTreeNode>()
  const stack: chrome.bookmarks.BookmarkTreeNode[] = [...nodes]
  while (stack.length > 0) {
    const currentNode = stack.pop()
    if (!currentNode) {
      continue
    }
    if (typeof currentNode.url === 'string') {
      bookmarkMap.set(String(currentNode.id), currentNode)
    }
    if (currentNode.children && currentNode.children.length > 0) {
      stack.push(...currentNode.children)
    }
  }
  return bookmarkMap
}

export function BulkLinkImportCard({ active = true }: BulkLinkImportCardProps = {}) {
  const [expanded, setExpanded] = useState<boolean>(
    () => readOptionsSectionKey() === 'backup' && readOptionsSectionAnchor() === 'bulk-links'
  )
  const [rawText, setRawText] = useState('')
  const [cleanTrackingParams, setCleanTrackingParams] = useState(true)
  const [skipExisting, setSkipExisting] = useState(true)
  const [rawTagsInput, setRawTagsInput] = useState('')
  const [folders, setFolders] = useState<FolderOptionItem[]>([])
  const [targetFolderId, setTargetFolderId] = useState('')
  const [existingUrls, setExistingUrls] = useState<Set<string> | null>(null)
  const [catalogError, setCatalogError] = useState('')
  const [deselectedUrls, setDeselectedUrls] = useState<Set<string>>(() => new Set())
  const [customTitles, setCustomTitles] = useState<Record<string, string>>({})
  const [visiblePreviewLimit, setVisiblePreviewLimit] = useState<number>(PREVIEW_PAGE_SIZE)
  const [importing, setImporting] = useState(false)
  const [undoing, setUndoing] = useState(false)
  const [lastImportUndo, setLastImportUndo] = useState<BulkImportUndoSnapshot | null>(null)
  const [statusMessage, setStatusMessage] = useState('')
  const [statusTone, setStatusTone] = useState<ImportStatusTone>('neutral')

  const mountedRef = useRef(true)
  const importingRef = useRef(false)
  const loadVersionRef = useRef(0)
  const workspaceActive = active && expanded
  const workspaceActiveRef = useRef(workspaceActive)
  const needsRefreshRef = useRef(true)

  useEffect(() => {
    const syncExpandedFromAnchor = () => {
      if (readOptionsSectionKey() === 'backup' && readOptionsSectionAnchor() === 'bulk-links') {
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

  const refreshBookmarkCatalog = useCallback(async () => {
    const currentVersion = ++loadVersionRef.current
    setCatalogError('')
    try {
      if (!hasChromeBookmarksApi()) throw new Error('当前环境不可访问浏览器书签接口。')
      const tree = await getBookmarkTree()
      if (!mountedRef.current || currentVersion !== loadVersionRef.current) {
        return
      }
      needsRefreshRef.current = false
      const nextFolders = collectFolderOptions(tree)
      const nextExistingUrls = collectNormalizedExistingUrls(tree)
      setFolders(nextFolders)
      setExistingUrls(nextExistingUrls)
      setTargetFolderId((previousId) => {
        if (previousId && nextFolders.some((folder) => folder.id === previousId)) {
          return previousId
        }
        return pickDefaultFolderId(nextFolders)
      })
    } catch (error) {
      if (!mountedRef.current || currentVersion !== loadVersionRef.current) {
        return
      }
      needsRefreshRef.current = true
      setExistingUrls(null)
      setCatalogError(error instanceof Error && error.message.trim() ? error.message : '浏览器未提供错误详情。')
      console.warn('[Curator] 批量导入读取书签库失败', {
        stage: 'bulk-link-import:read-catalog', version: currentVersion, reason: error instanceof Error ? error.name : 'unknown'
      })
    }
  }, [])

  useEffect(() => {
    workspaceActiveRef.current = workspaceActive
    if (workspaceActive && needsRefreshRef.current && !importingRef.current) {
      void refreshBookmarkCatalog()
    }
  }, [refreshBookmarkCatalog, workspaceActive])

  useEffect(() => {
    mountedRef.current = true
    const unsubscribe = subscribeToBookmarkLibraryChanges(() => {
      if (!mountedRef.current || importingRef.current) {
        return
      }
      if (!workspaceActiveRef.current) {
        needsRefreshRef.current = true
        return
      }
      void refreshBookmarkCatalog()
    })
    return () => {
      mountedRef.current = false
      loadVersionRef.current += 1
      unsubscribe()
    }
  }, [refreshBookmarkCatalog])

  const deferredRawText = useDeferredValue(rawText)

  useEffect(() => {
    setVisiblePreviewLimit(PREVIEW_PAGE_SIZE)
  }, [deferredRawText, cleanTrackingParams])

  const comparisonUrls = useMemo(
    () => existingUrls === null ? undefined : cleanTrackingParams ? cleanExistingBulkImportUrls(existingUrls) : existingUrls,
    [cleanTrackingParams, existingUrls]
  )
  const extraction = useMemo(
    () =>
      extractBulkLinksFromText(deferredRawText, {
        cleanTrackingParams,
        existingUrls: comparisonUrls,
        maxLinks: MAX_BULK_EXTRACTED_LINKS
      }),
    [deferredRawText, cleanTrackingParams, comparisonUrls]
  )

  useEffect(() => {
    setVisiblePreviewLimit((currentLimit) =>
      extraction.items.length <= PREVIEW_PAGE_SIZE
        ? PREVIEW_PAGE_SIZE
        : Math.min(currentLimit, Math.max(PREVIEW_PAGE_SIZE, extraction.items.length))
    )
  }, [extraction.items.length])

  const parsedTags = useMemo(() => normalizeBookmarkTags(rawTagsInput), [rawTagsInput])

  const selectableItems = useMemo(
    () =>
      extraction.items.filter((item) => !(skipExisting && item.existsInBookmarks)),
    [extraction.items, skipExisting]
  )

  const selectedItems = useMemo(
    () =>
      selectableItems.filter((item) => !deselectedUrls.has(item.normalizedUrl)),
    [selectableItems, deselectedUrls]
  )

  const allSelectableSelected =
    selectableItems.length > 0 && selectedItems.length === selectableItems.length

  const catalogReady = existingUrls !== null

  const activeFolder = useMemo(
    () => catalogReady ? folders.find((folder) => folder.id === targetFolderId) : undefined,
    [catalogReady, folders, targetFolderId]
  )

  const folderOptions = useMemo<SelectOption[]>(() => {
    if (!catalogReady) return []
    return folders.map((folder) => ({
      value: folder.id,
      label: folder.label
    }))
  }, [catalogReady, folders])

  const handleToggleItem = useCallback((item: ExtractedBulkLink, checked: boolean) => {
    setDeselectedUrls((previousSet) => {
      const nextSet = new Set(previousSet)
      if (checked) {
        nextSet.delete(item.normalizedUrl)
      } else {
        nextSet.add(item.normalizedUrl)
      }
      return nextSet
    })
  }, [])

  const handleSelectAll = useCallback(() => {
    setDeselectedUrls((previousSet) => {
      const nextSet = new Set(previousSet)
      for (const item of selectableItems) {
        nextSet.delete(item.normalizedUrl)
      }
      return nextSet
    })
  }, [selectableItems])

  const handleDeselectAll = useCallback(() => {
    setDeselectedUrls((previousSet) => {
      const nextSet = new Set(previousSet)
      for (const item of selectableItems) {
        nextSet.add(item.normalizedUrl)
      }
      return nextSet
    })
  }, [selectableItems])

  const handleTitleEdit = useCallback((normalizedUrl: string, nextTitle: string) => {
    setCustomTitles((previousTitles) => ({
      ...previousTitles,
      [normalizedUrl]: nextTitle
    }))
  }, [])

  const handleClear = useCallback(() => {
    setRawText('')
    setDeselectedUrls(new Set())
    setCustomTitles({})
    setVisiblePreviewLimit(PREVIEW_PAGE_SIZE)
    setStatusMessage('')
    setStatusTone('neutral')
  }, [])

  const executeUndoImportRef = useRef<((snapshot: BulkImportUndoSnapshot) => Promise<void>) | null>(null)

  const handleImport = useCallback(async () => {
    if (!activeFolder || importingRef.current || importing || undoing || selectedItems.length === 0) {
      return
    }
    if (!hasChromeBookmarksApi()) {
      setStatusMessage('当前环境不可访问浏览器书签接口，无法导入。')
      setStatusTone('error')
      return
    }

    importingRef.current = true
    setImporting(true)
    setStatusMessage(`正在创建自动备份并导入 ${selectedItems.length} 条链接…`)
    setStatusTone('neutral')

    const destinationId = activeFolder.id
    const destinationPath = activeFolder.path
    const createdTargets: CreatedImportTarget[] = []
    const createdNormalizedUrls: string[] = []
    let tagUndoEntries: BookmarkTagMutationUndoEntry[] = []
    let failedCount = 0

    try {
      await createAutoBackupBeforeDangerousOperation({
        kind: 'external-import',
        source: 'options',
        reason: `批量链接导入：向「${destinationPath}」导入 ${selectedItems.length} 条链接`,
        targetFolderIds: destinationId ? [destinationId] : [],
        estimatedChangeCount: selectedItems.length
      })

      if (mountedRef.current) {
        setStatusMessage(`正在导入 ${selectedItems.length} 条链接…`)
      }

      await withSuppressedAutoBookmarkMutations(
        async () => {
          for (const item of selectedItems) {
            const editedTitle = customTitles[item.normalizedUrl]
            const resolvedTitle =
              typeof editedTitle === 'string' && editedTitle.trim()
                ? editedTitle.trim()
                : item.title
            try {
              const createdNode = await createBookmark({
                parentId: destinationId,
                title: resolvedTitle,
                url: item.url
              })
              if (createdNode?.id) {
                const createdTitle =
                  typeof createdNode.title === 'string' ? createdNode.title : resolvedTitle
                const createdUrl =
                  typeof createdNode.url === 'string' ? createdNode.url : item.url
                const createdParentId = String(createdNode.parentId || destinationId)
                createdTargets.push({
                  id: String(createdNode.id),
                  parentId: createdParentId,
                  title: createdTitle,
                  url: createdUrl,
                  path: destinationPath
                })
                createdNormalizedUrls.push(item.normalizedUrl)
              } else {
                failedCount += 1
              }
            } catch {
              failedCount += 1
            }
          }
        },
        {
          reason: 'bulk-link-import',
          ttlMs: Math.max(30_000, selectedItems.length * 400)
        }
      )

      let tagAttachFailed = false
      if (parsedTags.length > 0 && createdTargets.length > 0) {
        try {
          const tagResult = await addManualTagsToBookmarksDetailed(createdTargets, parsedTags)
          tagUndoEntries = tagResult.undoEntries
        } catch {
          tagAttachFailed = true
        }
      }

      if (createdNormalizedUrls.length > 0 && mountedRef.current) {
        setExistingUrls((previousUrls) => {
          if (previousUrls === null) return null
          const nextUrls = new Set(previousUrls)
          for (const createdUrl of createdNormalizedUrls) {
            nextUrls.add(createdUrl)
          }
          return nextUrls
        })
      }

      if (!mountedRef.current) {
        return
      }
      if (createdTargets.length > 0) {
        const undoSnapshot: BulkImportUndoSnapshot = {
          createdTargets,
          createdNormalizedUrls,
          destinationPath,
          tagUndoEntries
        }
        setLastImportUndo(undoSnapshot)
        showOptionsUndoToast({
          title: `已导入 ${createdTargets.length} 条链接`,
          detail: `目标目录「${destinationPath}」，可一键撤销本次导入。`,
          tone: 'success',
          onUndo: () => executeUndoImportRef.current?.(undoSnapshot)
        })
      }
      if (createdTargets.length === 0) {
        setStatusMessage(`导入失败：${failedCount} 条链接均未能创建。`)
        setStatusTone('error')
      } else if (failedCount > 0 || tagAttachFailed) {
        const details: string[] = [`已导入 ${createdTargets.length} 条链接到「${destinationPath}」`]
        if (failedCount > 0) {
          details.push(`${failedCount} 条创建失败`)
        }
        if (tagAttachFailed) {
          details.push('批量标签写入失败')
        }
        setStatusMessage(`${details.join('，')}。`)
        setStatusTone('warning')
      } else {
        const tagSuffix =
          parsedTags.length > 0 ? `，并附加 ${parsedTags.length} 个标签` : ''
        setStatusMessage(`已导入 ${createdTargets.length} 条链接到「${destinationPath}」${tagSuffix}。`)
        setStatusTone('success')
      }
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      const errorMessage = error instanceof Error ? error.message : '未知错误'
      setStatusMessage(`导入失败：${errorMessage}`)
      setStatusTone('error')
    } finally {
      if (mountedRef.current) {
        if (workspaceActiveRef.current) {
          await refreshBookmarkCatalog()
        } else {
          needsRefreshRef.current = true
        }
      }
      importingRef.current = false
      if (mountedRef.current) {
        setImporting(false)
      }
    }
  }, [
    activeFolder,
    customTitles,
    importing,
    parsedTags,
    refreshBookmarkCatalog,
    selectedItems,
    undoing
  ])

  const executeUndoImport = useCallback(
    async (snapshot: BulkImportUndoSnapshot) => {
      if (importingRef.current || !hasChromeBookmarksApi()) {
        return
      }
      importingRef.current = true
      if (mountedRef.current) {
        setUndoing(true)
        setStatusMessage(`正在撤销本次导入（共 ${snapshot.createdTargets.length} 条）…`)
        setStatusTone('neutral')
      }
      dismissOptionsUndoToast()

      let removedCount = 0
      let skippedModifiedCount = 0
      let skippedRemovedCount = 0
      let removedFolder = false
      let tagRestoreFailed = false
      const failedTargets: CreatedImportTarget[] = []
      const eligibleTagUndoBookmarkIds = new Set<string>()
      let attemptedTagEntries: BookmarkTagMutationUndoEntry[] = []

      try {
        const liveTree = await getBookmarkTree()
        const liveBookmarkById = indexLiveBookmarksById(liveTree)
        const targetsToUndo = [...snapshot.createdTargets].reverse()
        const totalUndoCount = targetsToUndo.length
        let processedUndoCount = 0

        await withSuppressedAutoBookmarkMutations(
          async () => {
            for (
              let chunkStart = 0;
              chunkStart < totalUndoCount;
              chunkStart += UNDO_BATCH_CHUNK_SIZE
            ) {
              const chunk = targetsToUndo.slice(chunkStart, chunkStart + UNDO_BATCH_CHUNK_SIZE)
              for (const target of chunk) {
                processedUndoCount += 1
                try {
                  const liveNode = liveBookmarkById.get(target.id) ?? null
                  if (!liveNode || typeof liveNode.url !== 'string') {
                    skippedRemovedCount += 1
                    eligibleTagUndoBookmarkIds.add(target.id)
                    continue
                  }
                  const titleChanged = String(liveNode.title ?? '') !== target.title
                  const urlChanged = liveNode.url !== target.url
                  const parentChanged =
                    Boolean(target.parentId) && String(liveNode.parentId ?? '') !== target.parentId
                  if (titleChanged || urlChanged || parentChanged) {
                    skippedModifiedCount += 1
                    continue
                  }
                  await removeBookmark(target.id)
                  liveBookmarkById.delete(target.id)
                  removedCount += 1
                  eligibleTagUndoBookmarkIds.add(target.id)
                } catch {
                  failedTargets.push(target)
                }
              }
              if (mountedRef.current && totalUndoCount > UNDO_BATCH_CHUNK_SIZE) {
                setStatusMessage(
                  `正在撤销本次导入 ${processedUndoCount.toLocaleString()} / ${totalUndoCount.toLocaleString()}…`
                )
              }
              if (chunkStart + UNDO_BATCH_CHUNK_SIZE < totalUndoCount) {
                await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
              }
            }

            attemptedTagEntries = snapshot.tagUndoEntries.filter((entry) =>
              eligibleTagUndoBookmarkIds.has(entry.bookmarkId)
            )
            if (attemptedTagEntries.length > 0) {
              try {
                await restoreManualTagsSnapshot(attemptedTagEntries)
              } catch {
                tagRestoreFailed = true
              }
            }

            if (snapshot.createdFolderId && failedTargets.length === 0) {
              removedFolder = await removeEmptyBookmarkFolderIfUnused(snapshot.createdFolderId)
            }
          },
          {
            reason: 'bulk-link-import-undo',
            ttlMs: Math.max(30_000, snapshot.createdTargets.length * 250)
          }
        )

        const parts: string[] = []
        if (removedCount > 0) {
          parts.push(`已移除 ${removedCount} 条本次导入的书签`)
        }
        if (removedFolder) {
          parts.push('并清理了新建的空文件夹')
        }
        if (skippedModifiedCount > 0) {
          parts.push(`跳过 ${skippedModifiedCount} 条已外部修改项`)
        }
        if (skippedRemovedCount > 0) {
          parts.push(`跳过 ${skippedRemovedCount} 条已删除项`)
        }
        if (failedTargets.length > 0) {
          parts.push(`${failedTargets.length} 条移除失败`)
        }
        if (tagRestoreFailed) {
          parts.push('标签快照恢复失败')
        }
        const summaryText = parts.length > 0 ? `${parts.join('，')}。` : '没有可撤销的导入项。'
        const hasPartialWarning =
          failedTargets.length > 0 ||
          tagRestoreFailed ||
          skippedModifiedCount > 0 ||
          skippedRemovedCount > 0

        if (mountedRef.current) {
          if (failedTargets.length > 0 || tagRestoreFailed) {
            setLastImportUndo({
              ...snapshot,
              createdTargets: failedTargets.reverse(),
              tagUndoEntries: tagRestoreFailed ? attemptedTagEntries : []
            })
          } else {
            setLastImportUndo(null)
          }
          setStatusMessage(summaryText)
          setStatusTone(
            parts.length === 0 ? 'neutral' : hasPartialWarning ? 'warning' : 'success'
          )
        }
        if (!mountedRef.current || !workspaceActiveRef.current) {
          showOptionsUndoToast({
            title: failedTargets.length > 0 || tagRestoreFailed ? '撤销导入部分完成' : '已撤销本次导入',
            detail: summaryText,
            tone: failedTargets.length > 0 || tagRestoreFailed ? 'error' : 'success'
          })
        }
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : '未知错误'
        if (mountedRef.current) {
          setStatusMessage(`撤销导入失败：${errorMessage}`)
          setStatusTone('error')
        }
        if (!mountedRef.current || !workspaceActiveRef.current) {
          showOptionsUndoToast({
            title: '撤销导入失败',
            detail: errorMessage,
            tone: 'error'
          })
        }
      } finally {
        if (mountedRef.current) {
          if (workspaceActiveRef.current) {
            await refreshBookmarkCatalog()
          } else {
            needsRefreshRef.current = true
          }
        }
        importingRef.current = false
        if (mountedRef.current) {
          setUndoing(false)
        }
      }
    },
    [refreshBookmarkCatalog]
  )

  executeUndoImportRef.current = executeUndoImport

  const isBusy = importing || undoing
  const hasInputText = rawText.trim().length > 0 && deferredRawText.trim().length > 0
  const visiblePreviewItems = useMemo(
    () => extraction.items.slice(0, visiblePreviewLimit),
    [extraction.items, visiblePreviewLimit]
  )
  const remainingPreviewCount = Math.max(0, extraction.items.length - visiblePreviewItems.length)

  return (
    <AiProviderCard
      as="section"
      id="settings-bulk-link-import"
      aria-labelledby="bulk-link-import-title"
      className={`${AI_SETTINGS_CARD_CLASS} ${BACKUP_TOOL_COMPACT_ACTIONS_CLASS}`}
      title={
        <h2 id="bulk-link-import-title" className={AI_SETTINGS_TITLE_CLASS}>
          {BULK_LINK_IMPORT_TITLE}
        </h2>
      }
      description={
        <StatusMessage
          id="bulk-link-import-status"
          className={`${AI_SETTINGS_SUBTITLE_CLASS} tabular-nums`}
          reserve={[DEFAULT_STATUS_COPY]}
          tone={workspaceActive && catalogError ? 'error' : statusTone}
        >
          {workspaceActive && catalogError ? <>
            书签库未读到，草稿已保留。{' '}
            <Button id="bulk-link-retry-catalog" unstyled type="button" className="whitespace-nowrap rounded-ds-xs text-ds-accent underline focus-visible:shadow-ds-focus" onClick={() => void refreshBookmarkCatalog()}>重新读取</Button>
            {' '}{catalogError}{statusMessage && ' ' + statusMessage}
          </> : workspaceActive && !catalogReady ? '正在读取书签库，仍可编辑草稿。'
            : statusMessage || (workspaceActive && !activeFolder ? '没有可用的目标文件夹。' : DEFAULT_STATUS_COPY)}
        </StatusMessage>
      }
      status={
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {expanded ? (
            <>
              <Button
                id="bulk-link-import-submit"
                size="sm"
                variant="primary"
                disabled={!activeFolder || isBusy || selectedItems.length === 0}
                onClick={() => void handleImport()}
              >
                <Icon name="BookmarkPlus" size={14} aria-hidden="true" />
                <StableLabel
                  reserve={[`导入 ${MAX_BULK_EXTRACTED_LINKS} 条链接`, '正在导入…']}
                  text={importing
                    ? '正在导入…'
                    : activeFolder && selectedItems.length > 0
                      ? `导入 ${selectedItems.length} 条链接`
                      : '导入链接'}
                />
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={isBusy || !lastImportUndo}
                onClick={() => {
                  if (lastImportUndo) {
                    void executeUndoImport(lastImportUndo)
                  }
                }}
              >
                <Icon name="RotateCcw" size={14} aria-hidden="true" />
                <StableLabel
                  reserve={['撤销本次导入', '正在撤销…']}
                  text={undoing ? '正在撤销…' : '撤销本次导入'}
                />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={isBusy || (!rawText && !statusMessage)}
                onClick={handleClear}
              >
                清空
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={true}
                onClick={() => setExpanded(false)}
              >
                收起
              </Button>
            </>
          ) : (
            <>
              {lastImportUndo ? (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={isBusy}
                  onClick={() => void executeUndoImport(lastImportUndo)}
                >
                  <Icon name="RotateCcw" size={14} aria-hidden="true" />
                  <StableLabel
                    reserve={['撤销本次导入', '正在撤销…']}
                    text={undoing ? '正在撤销…' : '撤销本次导入'}
                  />
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="secondary"
                aria-expanded={false}
                onClick={() => setExpanded(true)}
              >
                <Icon name="BookmarkPlus" size={14} aria-hidden="true" />
                <span>展开提取</span>
              </Button>
            </>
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
      <div className="min-w-0">
        <label htmlFor="bulk-link-paste-input" className={FIELD_LABEL_CLASS}>
          粘贴含链接的文本
        </label>
        <Textarea
          id="bulk-link-paste-input"
          value={rawText}
          disabled={isBusy}
          placeholder="支持粘贴 Markdown 链接（[标题](https://...)）、HTML 片段、OneTab 列表（URL | 标题）或包含网址的聊天记录…"
          className={TEXTAREA_CLASS}
          onChange={(event) => {
            setRawText(event.currentTarget.value)
            if (statusMessage) {
              setStatusMessage('')
              setStatusTone('neutral')
            }
          }}
        />
      </div>

      <div className={TOGGLE_BAR_CLASS}>
        <label htmlFor="bulk-link-clean-tracking" className={TOGGLE_ITEM_CLASS}>
          <span className={AI_SETTINGS_SWITCH_WRAP_CLASS}>
            <SwitchControl
              id="bulk-link-clean-tracking"
              nativeButton
              render={<button type="button" />}
              checked={cleanTrackingParams}
              disabled={isBusy}
              aria-labelledby="bulk-link-clean-tracking-label"
              className={AI_SETTINGS_SWITCH_CONTROL_CLASS}
              thumbClassName={AI_SETTINGS_SWITCH_THUMB_CLASS}
              onCheckedChange={(checked) => setCleanTrackingParams(Boolean(checked))}
            />
          </span>
          <span id="bulk-link-clean-tracking-label">清洗跟踪参数</span>
        </label>

        <label htmlFor="bulk-link-skip-existing" className={TOGGLE_ITEM_CLASS}>
          <span className={AI_SETTINGS_SWITCH_WRAP_CLASS}>
            <SwitchControl
              id="bulk-link-skip-existing"
              nativeButton
              render={<button type="button" />}
              checked={skipExisting}
              disabled={isBusy}
              aria-labelledby="bulk-link-skip-existing-label"
              className={AI_SETTINGS_SWITCH_CONTROL_CLASS}
              thumbClassName={AI_SETTINGS_SWITCH_THUMB_CLASS}
              onCheckedChange={(checked) => setSkipExisting(Boolean(checked))}
            />
          </span>
          <span id="bulk-link-skip-existing-label">跳过已有书签</span>
        </label>
      </div>

      <div className={OPTION_GRID_CLASS}>
        <div className="min-w-0">
          <label htmlFor="bulk-link-target-folder-control" className={FIELD_LABEL_CLASS}>
            目标文件夹
          </label>
          <Select
            id="bulk-link-target-folder"
            className="gap-2!"
            ariaLabel="目标文件夹"
            searchable="auto"
            searchPlaceholder="搜索目标文件夹…"
            value={catalogReady ? targetFolderId : ''}
            disabled={isBusy || !catalogReady || folders.length === 0}
            options={folderOptions}
            placeholder={catalogReady ? '选择目标文件夹' : '尚未读取目标目录'}
            triggerClassName="w-full min-w-0 bg-ds-page text-[13px]"
            onValueChange={(nextValue) => {
              if (nextValue) {
                setTargetFolderId(nextValue)
              }
            }}
          />
        </div>

        <div className="min-w-0">
          <label htmlFor="bulk-link-batch-tags" className={FIELD_LABEL_CLASS}>
            批量手动标签（可选）
          </label>
          <Input
            id="bulk-link-batch-tags"
            size="md"
            value={rawTagsInput}
            disabled={isBusy}
            placeholder="如：前端, 待读"
            className="bg-ds-page text-[13px]"
            onChange={(event) => setRawTagsInput(event.currentTarget.value)}
          />
        </div>
      </div>

      {hasInputText ? (
        <div className={PREVIEW_SHELL_CLASS}>
          <div className={PREVIEW_HEADER_CLASS}>
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ds-text-secondary tabular-nums">
              <span className="font-medium text-ds-text-primary">
                识别 {extraction.totalFoundCount} 条
              </span>
              <span aria-hidden="true">·</span>
              <span>新链接 {catalogReady ? extraction.newCount : '—'}</span>
              <span aria-hidden="true">·</span>
              <span>已存在 {catalogReady ? extraction.existingInLibraryCount : '—'}</span>
              <span aria-hidden="true">·</span>
              <span>文本去重 {extraction.duplicateInInputCount}</span>
              {extraction.truncatedCount > 0 ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-ds-warning-text">
                    已截断 {extraction.truncatedCount} 条
                  </span>
                </>
              ) : null}
              {extraction.inputTruncated ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-ds-warning-text">
                    文本过长，仅解析前 {MAX_BULK_EXTRACT_INPUT_CHARS.toLocaleString('en-US')} 字
                  </span>
                </>
              ) : null}
              {extraction.rejectedUnsafeCount > 0 ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-ds-warning-text">
                    忽略不安全 {extraction.rejectedUnsafeCount} 条
                  </span>
                </>
              ) : null}
            </div>

            {extraction.items.length > 0 ? (
              <div className="flex flex-none items-center gap-2">
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  disabled={isBusy || selectableItems.length === 0 || allSelectableSelected}
                  onClick={handleSelectAll}
                >
                  全选
                </Button>
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  disabled={isBusy || selectedItems.length === 0}
                  onClick={handleDeselectAll}
                >
                  取消全选
                </Button>
                <Badge tone="neutral" className="py-0! tabular-nums">
                  {selectedItems.length} / {selectableItems.length}
                </Badge>
              </div>
            ) : null}
          </div>

          {extraction.items.length === 0 ? (
            <p className="m-0 px-4 py-4 text-xs leading-relaxed text-ds-text-secondary">
              未识别到可导入的 http / https 链接。
              {extraction.rejectedUnsafeCount > 0
                ? `已自动拦截 ${extraction.rejectedUnsafeCount} 条不安全协议链接。`
                : ''}
            </p>
          ) : (
            <>
              <ul className={PREVIEW_LIST_CLASS}>
                {visiblePreviewItems.map((item) => {
                const isSkippedExisting = skipExisting && item.existsInBookmarks
                const isChecked =
                  !isSkippedExisting && !deselectedUrls.has(item.normalizedUrl)
                const editableTitle = customTitles[item.normalizedUrl] ?? item.title

                return (
                  <li
                    key={item.normalizedUrl}
                    className={`${PREVIEW_ROW_CLASS}${isSkippedExisting ? ' opacity-60' : ''}`}
                  >
                    <CheckboxControl
                      className={`${OPTION_RESULT_CHECKBOX_CLASS} mt-2 shrink-0`}
                      checked={isChecked}
                      disabled={isBusy || isSkippedExisting}
                      aria-label={`选择链接 ${editableTitle || item.url}`}
                      onCheckedChange={(checked) =>
                        handleToggleItem(item, Boolean(checked))
                      }
                    />

                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <Input
                          size="sm"
                          value={editableTitle}
                          disabled={isBusy || isSkippedExisting}
                          aria-label={`编辑标题 ${item.title}`}
                          className={INLINE_TITLE_INPUT_CLASS}
                          onChange={(event) =>
                            handleTitleEdit(item.normalizedUrl, event.currentTarget.value)
                          }
                        />
                        {item.existsInBookmarks ? (
                          <Badge tone="warning" className="py-0!">已存在</Badge>
                        ) : null}
                        {item.trackingCleaned ? (
                          <Badge
                            tone="success"
                            className="py-0!"
                            title={`已移除 ${item.removedParamsCount} 个跟踪参数`}
                          >
                            已净化参数
                          </Badge>
                        ) : null}
                      </div>
                      <span
                        className="mt-1 block truncate px-2 font-mono text-xs text-ds-text-muted"
                        title={item.url}
                      >
                        {item.url}
                      </span>
                    </div>
                  </li>
                )
              })}
              </ul>
              {remainingPreviewCount > 0 ? (
                <div className="flex items-center justify-center border-t border-ds-border-subtle px-4 py-2">
                  <Button
                    size="sm"
                    type="button"
                    variant="ghost"
                    onClick={() =>
                      setVisiblePreviewLimit((current) => current + PREVIEW_PAGE_SIZE)
                    }
                  >
                    显示更多（剩余 {remainingPreviewCount} 条）
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
        </>
      ) : null}
    </AiProviderCard>
  )
}
