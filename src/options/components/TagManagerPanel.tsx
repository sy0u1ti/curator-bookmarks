import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createAutoBackupBeforeDangerousOperation } from '../../shared/backup.js'
import { getEffectiveBookmarkTags } from '../../shared/bookmark-tags.js'
import { STORAGE_KEYS } from '../../shared/constants.js'
import { buildBookmarkManagerHash } from '../../shared/extension-surfaces.js'
import {
  buildTagInventory,
  buildTagSearchQuery,
  deleteTagAcrossLibrary,
  mergeTagsAcrossLibrary,
  renameTagAcrossLibrary,
  undoTagMutationPatch,
  validateManagedTargetTag,
  type TagInventoryItem,
  type TagMutationUndoPatch
} from '../../shared/tag-manager.js'
import { Badge } from '../../ui/base/Badge'
import { Button } from '../../ui/base/Button'
import { Input } from '../../ui/base/Input'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { Icon } from '../../ui/icons/Icon'
import { navigateToOptionsSectionHash } from '../options-section-store.js'
import {
  loadPowerToolboxLibrarySnapshot,
  subscribeToBookmarkLibraryChanges
} from '../sections/power-toolbox.js'
import {
  OPTION_LIST_HEADER_CLASS,
  OPTION_LIST_ROW_CLASS,
  OPTION_LIST_SECTION_CLASS
} from './option-layout-classes.js'
import { OptionEmptyState } from './OptionEmptyState.js'

export interface TagManagerPanelProps {
  active?: boolean
  onOpenTagFilter?: (tag: string) => void
}

const TAG_STORAGE_DEBOUNCE_MS = 180

type StatusTone = 'neutral' | 'success' | 'warning' | 'error'
type RowActionMode = 'rename' | 'merge' | 'delete'

interface ActiveRowAction {
  tag: string
  mode: RowActionMode
}

interface TagUndoSnapshot {
  patch: TagMutationUndoPatch
  description: string
}

const SUMMARY_GRID_CLASS =
  'options-interactive-surface m-0 mt-5 grid grid-cols-4 gap-px overflow-hidden rounded-ds-md border border-ds-border-subtle bg-ds-border-subtle max-[760px]:mt-4 max-[760px]:grid-cols-2'
const SUMMARY_CELL_CLASS = 'grid content-center gap-1.5 bg-ds-surface-1 px-5 py-4 max-[760px]:px-4'
const SUMMARY_LABEL_CLASS = 'block text-xs font-medium leading-4 text-ds-text-muted'
const SUMMARY_VALUE_CLASS =
  'm-0 text-2xl font-semibold leading-none tracking-[-0.03em] text-ds-text-primary tabular-nums'
const TOOLBAR_CLASS =
  'mt-5 flex flex-wrap items-center justify-between gap-3 max-[760px]:mt-4'
const SEARCH_BOX_CLASS = 'relative flex min-w-[220px] flex-1 max-w-[360px] items-center'
const ACTION_GROUP_CLASS = 'flex min-w-0 flex-wrap items-center gap-2'
const STATUS_CLASS =
  'm-0 mt-3 text-xs leading-[1.5] text-ds-text-secondary [overflow-wrap:anywhere]'
const TAG_PILL_BUTTON_CLASS = [
  'inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-ds-full border border-ds-border bg-ds-surface-2 px-2.5 py-1',
  'text-xs font-medium leading-4 text-ds-text-primary transition-colors duration-ds-fast ease-ds-standard',
  'hover:border-ds-border-hover hover:bg-ds-hover focus-visible:border-ds-focus focus-visible:shadow-ds-focus focus-visible:outline-none'
].join(' ')
const SUGGESTION_CHIP_CLASS = [
  'inline-flex cursor-pointer items-center rounded-ds-full border border-ds-border-subtle bg-ds-surface-2 px-2 py-0.5',
  'text-xs text-ds-text-secondary transition-colors duration-ds-fast ease-ds-standard',
  'hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary focus-visible:border-ds-focus focus-visible:shadow-ds-focus focus-visible:outline-none'
].join(' ')
const INLINE_EDITOR_CLASS =
  'mt-2.5 flex flex-wrap items-center gap-2 rounded-ds-sm border border-ds-border-subtle bg-ds-page/60 px-3 py-2.5'

const RESTING_STATUS_RESERVE = ['标签更改前会自动创建恢复点，支持一键撤销上次操作。'] as const

function formatSourceBreakdown(item: TagInventoryItem): string {
  if (item.manualCount > 0 && item.aiCount > 0) {
    return `手动 ${item.manualCount} · AI ${item.aiCount}`
  }
  if (item.manualCount > 0) {
    return `手动 ${item.manualCount}`
  }
  return `AI ${item.aiCount}`
}

export function TagManagerPanel({ active = true, onOpenTagFilter }: TagManagerPanelProps = {}) {
  const mergeListId = useId()
  const [inventory, setInventory] = useState<TagInventoryItem[]>([])
  const [taggedBookmarkCount, setTaggedBookmarkCount] = useState(0)
  const [searchQuery, setSearchQuery] = useState('')
  const [loading, setLoading] = useState(active)
  const [busyAction, setBusyAction] = useState<'idle' | 'mutating' | 'undoing'>('idle')
  const [statusMessage, setStatusMessage] = useState('')
  const [statusTone, setStatusTone] = useState<StatusTone>('neutral')
  const [activeAction, setActiveAction] = useState<ActiveRowAction | null>(null)
  const [draftTargetTag, setDraftTargetTag] = useState('')
  const [lastUndo, setLastUndo] = useState<TagUndoSnapshot | null>(null)
  const [visibleLimit, setVisibleLimit] = useState(100)

  const mountedRef = useRef(true)
  const mutatingRef = useRef(false)
  const loadVersionRef = useRef(0)
  const activeRef = useRef(active)
  const needsRefreshRef = useRef(true)
  const hasLoadedOnceRef = useRef(false)
  const storageDebounceTimerRef = useRef<number | null>(null)

  const loadInventory = useCallback(async (options?: { preserveStatus?: boolean }) => {
    const currentVersion = ++loadVersionRef.current
    setLoading(true)
    try {
      const snapshot = await loadPowerToolboxLibrarySnapshot()
      if (!mountedRef.current || currentVersion !== loadVersionRef.current) {
        return
      }
      needsRefreshRef.current = false
      hasLoadedOnceRef.current = true
      const existingBookmarkIds = new Set(
        snapshot.extracted.bookmarks.map((bookmark) => bookmark.id)
      )
      const nextInventory = buildTagInventory(snapshot.tagIndex, existingBookmarkIds)
      setInventory(nextInventory)
      let effectiveTaggedCount = 0
      for (const bookmark of snapshot.extracted.bookmarks) {
        if (getEffectiveBookmarkTags(snapshot.tagIndex.records[bookmark.id]).length > 0) {
          effectiveTaggedCount += 1
        }
      }
      setTaggedBookmarkCount(effectiveTaggedCount)
      if (!options?.preserveStatus) {
        setStatusMessage('')
        setStatusTone('neutral')
      }
    } catch (error) {
      if (!mountedRef.current || currentVersion !== loadVersionRef.current) {
        return
      }
      setStatusMessage(error instanceof Error ? error.message : '加载标签清单失败，请稍后重试。')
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
      void loadInventory({ preserveStatus: hasLoadedOnceRef.current })
    }
  }, [active, loadInventory])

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
      void loadInventory({ preserveStatus: true })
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
        void loadInventory({ preserveStatus: true })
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
      unsubscribeBookmarks()
      storageOnChanged?.removeListener(handleStorageChange)
    }
  }, [loadInventory])

  const manualTagTypeCount = useMemo(
    () => inventory.filter((item) => item.manualCount > 0).length,
    [inventory]
  )

  const aiTagTypeCount = useMemo(
    () => inventory.filter((item) => item.aiCount > 0).length,
    [inventory]
  )

  const filteredInventory = useMemo(() => {
    const trimmedQuery = searchQuery.trim().toLowerCase()
    if (!trimmedQuery) {
      return inventory
    }
    return inventory.filter((item) => item.tag.toLowerCase().includes(trimmedQuery))
  }, [inventory, searchQuery])

  const isBusy = loading || busyAction !== 'idle'

  const openTagFilter = (tag: string) => {
    if (onOpenTagFilter) {
      onOpenTagFilter(tag)
      return
    }
    navigateToOptionsSectionHash(
      buildBookmarkManagerHash({ query: buildTagSearchQuery(tag) })
    )
  }

  const startRowAction = (item: TagInventoryItem, mode: RowActionMode) => {
    if (mutatingRef.current || isBusy) {
      return
    }
    setActiveAction({ tag: item.tag, mode })
    setDraftTargetTag(mode === 'rename' ? item.tag : '')
  }

  const cancelRowAction = () => {
    setActiveAction(null)
    setDraftTargetTag('')
  }

  const handleConfirmRename = async (item: TagInventoryItem) => {
    if (mutatingRef.current || loading) {
      return
    }
    const validation = validateManagedTargetTag(draftTargetTag)
    if (!validation.valid) {
      setStatusMessage(validation.error ?? '请输入有效的新标签名（避免纯空白或泛称）。')
      setStatusTone('warning')
      return
    }
    const normalizedTarget = validation.normalizedTag
    if (normalizedTarget === item.tag) {
      setStatusMessage('新标签名与当前名称一致，无需修改。')
      setStatusTone('neutral')
      cancelRowAction()
      return
    }

    mutatingRef.current = true
    setBusyAction('mutating')
    setStatusMessage(`正在创建自动备份并重命名标签「${item.tag}」…`)
    setStatusTone('neutral')

    try {
      await createAutoBackupBeforeDangerousOperation({
        kind: 'batch-tag-update',
        source: 'options',
        reason: `标签重命名：「${item.tag}」→「${normalizedTarget}」`,
        targetBookmarkIds: item.bookmarkIds,
        estimatedChangeCount: item.totalCount
      })

      const result = await renameTagAcrossLibrary(item.tag, normalizedTarget)
      if (!mountedRef.current) {
        return
      }

      cancelRowAction()
      if (result.affectedCount === 0) {
        setStatusMessage('未发现可更新的标签记录。')
        setStatusTone('neutral')
      } else {
        const actionSummary = result.mergedIntoExisting
          ? `已将「${item.tag}」合并重命名为「${result.normalizedTarget}」，更新 ${result.affectedCount} 条书签。`
          : `已将「${item.tag}」重命名为「${result.normalizedTarget}」，更新 ${result.affectedCount} 条书签。`
        setLastUndo({
          patch: result.undoPatch,
          description: `重命名「${item.tag}」→「${result.normalizedTarget}」`
        })
        setStatusMessage(actionSummary)
        setStatusTone('success')
      }
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(error instanceof Error ? error.message : '重命名标签失败，请稍后重试。')
      setStatusTone('error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setBusyAction('idle')
        await loadInventory({ preserveStatus: true })
      }
    }
  }

  const handleConfirmMerge = async (item: TagInventoryItem) => {
    if (mutatingRef.current || loading) {
      return
    }
    const validation = validateManagedTargetTag(draftTargetTag)
    if (!validation.valid) {
      setStatusMessage(validation.error ?? '请输入或选择有效的目标标签。')
      setStatusTone('warning')
      return
    }
    const normalizedTarget = validation.normalizedTag
    if (normalizedTarget.toLowerCase() === item.tag.toLowerCase()) {
      setStatusMessage('目标标签与当前标签相同，请选择其他标签。')
      setStatusTone('warning')
      return
    }

    mutatingRef.current = true
    setBusyAction('mutating')
    setStatusMessage(`正在创建自动备份并合并「${item.tag}」到「${normalizedTarget}」…`)
    setStatusTone('neutral')

    try {
      await createAutoBackupBeforeDangerousOperation({
        kind: 'batch-tag-update',
        source: 'options',
        reason: `标签合并：「${item.tag}」→「${normalizedTarget}」`,
        targetBookmarkIds: item.bookmarkIds,
        estimatedChangeCount: item.totalCount
      })

      const result = await mergeTagsAcrossLibrary([item.tag], normalizedTarget)
      if (!mountedRef.current) {
        return
      }

      cancelRowAction()
      if (result.affectedCount === 0) {
        setStatusMessage('未发现可合并的标签记录。')
        setStatusTone('neutral')
      } else {
        setLastUndo({
          patch: result.undoPatch,
          description: `合并「${item.tag}」→「${result.normalizedTarget}」`
        })
        setStatusMessage(
          `已将「${item.tag}」合并到「${result.normalizedTarget}」，共更新 ${result.affectedCount} 条书签。`
        )
        setStatusTone('success')
      }
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(error instanceof Error ? error.message : '合并标签失败，请稍后重试。')
      setStatusTone('error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setBusyAction('idle')
        await loadInventory({ preserveStatus: true })
      }
    }
  }

  const handleConfirmDelete = async (item: TagInventoryItem) => {
    if (mutatingRef.current || loading) {
      return
    }

    mutatingRef.current = true
    setBusyAction('mutating')
    setStatusMessage(`正在创建自动备份并删除标签「${item.tag}」…`)
    setStatusTone('neutral')

    try {
      await createAutoBackupBeforeDangerousOperation({
        kind: 'batch-tag-update',
        source: 'options',
        reason: `删除标签：「${item.tag}」（影响 ${item.totalCount} 条书签）`,
        targetBookmarkIds: item.bookmarkIds,
        estimatedChangeCount: item.totalCount
      })

      const result = await deleteTagAcrossLibrary(item.tag)
      if (!mountedRef.current) {
        return
      }

      cancelRowAction()
      if (result.affectedCount === 0) {
        setStatusMessage('未发现需要移除的标签记录。')
        setStatusTone('neutral')
      } else {
        setLastUndo({
          patch: result.undoPatch,
          description: `删除「${item.tag}」`
        })
        setStatusMessage(
          `已从 ${result.affectedCount} 条书签中移除标签「${item.tag}」，书签笔记与其他标签保持不变。`
        )
        setStatusTone('success')
      }
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(error instanceof Error ? error.message : '删除标签失败，请稍后重试。')
      setStatusTone('error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setBusyAction('idle')
        await loadInventory({ preserveStatus: true })
      }
    }
  }

  const handleUndoLastMutation = async () => {
    if (mutatingRef.current || loading || !lastUndo) {
      return
    }

    mutatingRef.current = true
    setBusyAction('undoing')
    const pendingUndo = lastUndo
    setStatusMessage(`正在撤销上次操作（${pendingUndo.description}）…`)
    setStatusTone('neutral')

    try {
      const undoResult = await undoTagMutationPatch(pendingUndo.patch)
      if (!mountedRef.current) {
        return
      }
      const undoneDescription = pendingUndo.description
      setLastUndo(null)
      cancelRowAction()
      if (undoResult.skippedCount > 0) {
        const message =
          undoResult.restoredCount > 0
            ? `已撤销上次操作（${undoneDescription}），恢复 ${undoResult.restoredCount} 条书签标签，跳过 ${undoResult.skippedCount} 条在操作后已被外部修改的记录。`
            : `未能恢复记录（${undoneDescription}）：涉及的 ${undoResult.skippedCount} 条书签标签已被外部修改，已保留最新更改。`
        setStatusMessage(message)
        setStatusTone('warning')
      } else {
        setStatusMessage(
          `已撤销上次操作（${undoneDescription}），恢复 ${undoResult.restoredCount} 条书签标签。`
        )
        setStatusTone('success')
      }
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(error instanceof Error ? error.message : '撤销标签操作失败，请稍后重试。')
      setStatusTone('error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setBusyAction('idle')
        await loadInventory({ preserveStatus: true })
      }
    }
  }

  const visibleStatusText = statusMessage || RESTING_STATUS_RESERVE[0]

  return (
    <div>
      <dl className={SUMMARY_GRID_CLASS}>
        <div className={SUMMARY_CELL_CLASS}>
          <dt className={SUMMARY_LABEL_CLASS}>总标签数</dt>
          <dd className={SUMMARY_VALUE_CLASS}>{inventory.length}</dd>
        </div>
        <div className={SUMMARY_CELL_CLASS}>
          <dt className={SUMMARY_LABEL_CLASS}>已标注书签数</dt>
          <dd className={SUMMARY_VALUE_CLASS}>{taggedBookmarkCount}</dd>
        </div>
        <div className={SUMMARY_CELL_CLASS}>
          <dt className={SUMMARY_LABEL_CLASS}>手动标签种类</dt>
          <dd className={SUMMARY_VALUE_CLASS}>{manualTagTypeCount}</dd>
        </div>
        <div className={SUMMARY_CELL_CLASS}>
          <dt className={SUMMARY_LABEL_CLASS}>AI 标签 / 主题</dt>
          <dd className={SUMMARY_VALUE_CLASS}>{aiTagTypeCount}</dd>
        </div>
      </dl>

      <div className={TOOLBAR_CLASS}>
        <div className={SEARCH_BOX_CLASS}>
          <Input
            id="tag-manager-search"
            size="sm"
            type="text"
            inputMode="search"
            value={searchQuery}
            placeholder="筛选标签..."
            aria-label="筛选标签"
            className={searchQuery ? 'pr-8' : undefined}
            onChange={(event) => setSearchQuery(event.target.value)}
          />
          {searchQuery ? (
            <Button
              size="icon-xs"
              type="button"
              variant="ghost"
              aria-label="清空标签筛选"
              className="absolute right-1"
              onClick={() => setSearchQuery('')}
            >
              <Icon name="X" size={12} aria-hidden="true" />
            </Button>
          ) : null}
        </div>

        <div className={ACTION_GROUP_CLASS}>
          {lastUndo ? (
            <Button
              size="sm"
              type="button"
              variant="secondary"
              disabled={isBusy}
              onClick={() => void handleUndoLastMutation()}
            >
              <Icon name="RotateCcw" size={14} aria-hidden="true" />
              <span>{busyAction === 'undoing' ? '正在撤销…' : '撤销上次操作'}</span>
            </Button>
          ) : null}
          <Button
            size="sm"
            type="button"
            variant="secondary"
            disabled={isBusy}
            onClick={() => void loadInventory()}
          >
            <Icon name="RefreshCw" size={14} aria-hidden="true" />
            <span>{loading ? '刷新中…' : '刷新'}</span>
          </Button>
        </div>
      </div>

      <StatusMessage
        className={STATUS_CLASS}
        reserve={RESTING_STATUS_RESERVE}
        tone={statusTone}
      >
        {visibleStatusText}
      </StatusMessage>

      {!loading && inventory.length === 0 ? (
        <div className="mt-5 max-[760px]:mt-4">
          <OptionEmptyState
            title="暂无可管理的书签标签"
            description="在书签管理中手动添加标签，或使用 AI 分析生成标签与主题后，即可在这里统一重命名、合并或清理。"
            actions={[
              {
                label: '前往书签管理',
                variant: 'secondary',
                onClick: () => navigateToOptionsSectionHash(buildBookmarkManagerHash())
              }
            ]}
          />
        </div>
      ) : (
        <section className={OPTION_LIST_SECTION_CLASS} aria-labelledby="tag-manager-list-title">
          <div className={OPTION_LIST_HEADER_CLASS}>
            <div className="flex min-w-0 items-center gap-2.5">
              <Icon name="Tag" size={16} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
              <div className="min-w-0">
                <h2 id="tag-manager-list-title" className="m-0 text-sm font-semibold text-ds-text-primary">
                  标签清单
                </h2>
                <p className="m-0 mt-0.5 text-xs text-ds-text-muted">
                  点击标签名可在书签管理中筛选对应书签
                </p>
              </div>
            </div>
            <Badge tone="neutral" className="tabular-nums">
              {filteredInventory.length === inventory.length
                ? `${inventory.length} 个标签`
                : `${filteredInventory.length} / ${inventory.length} 个`}
            </Badge>
          </div>

          {loading && inventory.length === 0 ? (
            <div className="px-5 py-6 text-xs text-ds-text-muted">
              正在加载标签清单…
            </div>
          ) : filteredInventory.length === 0 ? (
            <div className="px-5 py-6 text-xs text-ds-text-secondary">
              未找到包含「{searchQuery.trim()}」的标签。
            </div>
          ) : (
            <>
            <ul className="m-0 flex max-h-[460px] list-none flex-col divide-y divide-ds-border-subtle overflow-y-auto p-0">
              {filteredInventory.slice(0, visibleLimit).map((item) => {
                const isCurrentRowActive = activeAction?.tag === item.tag
                const currentMode = isCurrentRowActive ? activeAction.mode : null
                const normalizedDraft = draftTargetTag.trim().toLowerCase()
                const mergeTargets =
                  currentMode === 'merge'
                    ? inventory.filter(
                        (candidate) =>
                          candidate.tag.toLowerCase() !== item.tag.toLowerCase() &&
                          (!normalizedDraft || candidate.tag.toLowerCase().includes(normalizedDraft))
                      ).slice(0, 50)
                    : []

                return (
                  <li key={item.tag} className={OPTION_LIST_ROW_CLASS}>
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <button
                          type="button"
                          className={TAG_PILL_BUTTON_CLASS}
                          onClick={() => openTagFilter(item.tag)}
                        >
                          <Icon name="Tag" size={12} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
                          <span className="truncate">{item.tag}</span>
                        </button>
                        <Badge tone="neutral" className="tabular-nums">
                          {item.totalCount} 条
                        </Badge>
                        <Badge tone="neutral" className="tabular-nums text-ds-text-muted">
                          {formatSourceBreakdown(item)}
                        </Badge>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <Button
                          size="sm"
                          type="button"
                          variant={currentMode === 'rename' ? 'secondary' : 'ghost'}
                          disabled={isBusy}
                          onClick={() =>
                            currentMode === 'rename'
                              ? cancelRowAction()
                              : startRowAction(item, 'rename')
                          }
                        >
                          <Icon name="Pencil" size={12} aria-hidden="true" />
                          <span>重命名</span>
                        </Button>
                        <Button
                          size="sm"
                          type="button"
                          variant={currentMode === 'merge' ? 'secondary' : 'ghost'}
                          disabled={isBusy}
                          onClick={() =>
                            currentMode === 'merge'
                              ? cancelRowAction()
                              : startRowAction(item, 'merge')
                          }
                        >
                          <Icon name="Layers" size={12} aria-hidden="true" />
                          <span>合并到…</span>
                        </Button>
                        <Button
                          size="sm"
                          type="button"
                          variant="danger"
                          disabled={isBusy}
                          onClick={() =>
                            currentMode === 'delete'
                              ? cancelRowAction()
                              : startRowAction(item, 'delete')
                          }
                        >
                          <Icon name="Trash2" size={12} aria-hidden="true" />
                          <span>删除</span>
                        </Button>
                      </div>
                    </div>

                    {currentMode === 'rename' ? (
                      <div className={INLINE_EDITOR_CLASS}>
                        <Input
                          size="sm"
                          value={draftTargetTag}
                          placeholder="输入新标签名..."
                          aria-label={`将标签 ${item.tag} 重命名为`}
                          className="min-w-[180px] flex-1"
                          autoFocus
                          onChange={(event) => setDraftTargetTag(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault()
                              void handleConfirmRename(item)
                            } else if (event.key === 'Escape') {
                              event.preventDefault()
                              cancelRowAction()
                            }
                          }}
                        />
                        <Button
                          size="sm"
                          type="button"
                          variant="primary"
                          disabled={isBusy}
                          onClick={() => void handleConfirmRename(item)}
                        >
                          <Icon name="Check" size={12} aria-hidden="true" />
                          <span>确认</span>
                        </Button>
                        <Button
                          size="sm"
                          type="button"
                          variant="ghost"
                          disabled={isBusy}
                          onClick={cancelRowAction}
                        >
                          取消
                        </Button>
                      </div>
                    ) : null}

                    {currentMode === 'merge' ? (
                      <div className={`${INLINE_EDITOR_CLASS} flex-col items-stretch`}>
                        <div className="flex flex-wrap items-center gap-2">
                          <Input
                            size="sm"
                            list={mergeListId}
                            value={draftTargetTag}
                            placeholder="输入或选择要合并到的目标标签..."
                            aria-label={`将标签 ${item.tag} 合并到`}
                            className="min-w-[200px] flex-1"
                            autoFocus
                            onChange={(event) => setDraftTargetTag(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') {
                                event.preventDefault()
                                void handleConfirmMerge(item)
                              } else if (event.key === 'Escape') {
                                event.preventDefault()
                                cancelRowAction()
                              }
                            }}
                          />
                          <datalist id={mergeListId}>
                            {mergeTargets.map((targetItem) => (
                              <option key={targetItem.tag} value={targetItem.tag} />
                            ))}
                          </datalist>
                          <Button
                            size="sm"
                            type="button"
                            variant="primary"
                            disabled={isBusy}
                            onClick={() => void handleConfirmMerge(item)}
                          >
                            <Icon name="Check" size={12} aria-hidden="true" />
                            <span>确认合并</span>
                          </Button>
                          <Button
                            size="sm"
                            type="button"
                            variant="ghost"
                            disabled={isBusy}
                            onClick={cancelRowAction}
                          >
                            取消
                          </Button>
                        </div>

                        {mergeTargets.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-1.5 text-xs text-ds-text-muted">
                            <span>快捷选择：</span>
                            {mergeTargets.slice(0, 5).map((targetItem) => (
                              <button
                                key={targetItem.tag}
                                type="button"
                                className={SUGGESTION_CHIP_CLASS}
                                onClick={() => setDraftTargetTag(targetItem.tag)}
                              >
                                {targetItem.tag}
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {currentMode === 'delete' ? (
                      <div className={`${INLINE_EDITOR_CLASS} justify-between`}>
                        <span className="text-xs text-ds-danger-text">
                          确认从 {item.totalCount} 条书签中移除「{item.tag}」？（保留书签笔记与其他标签）
                        </span>
                        <div className="flex shrink-0 items-center gap-2">
                          <Button
                            size="sm"
                            type="button"
                            variant="danger"
                            disabled={isBusy}
                            onClick={() => void handleConfirmDelete(item)}
                          >
                            <Icon name="Trash2" size={12} aria-hidden="true" />
                            <span>确认删除</span>
                          </Button>
                          <Button
                            size="sm"
                            type="button"
                            variant="ghost"
                            disabled={isBusy}
                            onClick={cancelRowAction}
                          >
                            取消
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </li>
                )
              })}
            </ul>
            {filteredInventory.length > visibleLimit ? (
              <div className="flex items-center justify-center border-t border-ds-border-subtle px-4 py-2.5">
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => setVisibleLimit((current) => current + 100)}
                >
                  加载更多（剩余 {filteredInventory.length - visibleLimit} 个）
                </Button>
              </div>
            ) : null}
            </>
          )}
        </section>
      )}
    </div>
  )
}
