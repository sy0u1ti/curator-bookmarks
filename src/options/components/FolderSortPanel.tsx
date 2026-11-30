import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { withSuppressedAutoBookmarkMutations } from '../../shared/auto-mutation-suppression.js'
import { createAutoBackupBeforeDangerousOperation } from '../../shared/backup.js'
import { getBookmarkTree } from '../../shared/bookmarks-api.js'
import {
  ALL_FOLDERS_TARGET_ID,
  DEFAULT_FOLDER_SORT_OPTIONS,
  applyFolderSortPlan,
  listSortableFolders,
  planFolderSort,
  reconcileFolderSortUndoSnapshot,
  releaseFolderSortUndoSnapshot,
  undoFolderSort,
  type FolderSortMode,
  type FolderSortOptions,
  type FolderSortPlan,
  type FolderSortUndoSnapshot
} from '../../shared/folder-sorter.js'
import { Badge } from '../../ui/base/Badge'
import { Button } from '../../ui/base/Button'
import { Select, type SelectOption } from '../../ui/base/Select'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { SwitchControl } from '../../ui/base/Switch'
import { ToggleGroup, type ToggleGroupItem } from '../../ui/base/ToggleGroup'
import { Icon } from '../../ui/icons/Icon'
import { subscribeToBookmarkLibraryChanges } from '../sections/power-toolbox.js'
import {
  OPTION_LIST_HEADER_CLASS,
  OPTION_LIST_ROW_CLASS,
  OPTION_LIST_SECTION_CLASS,
  OPTION_TOOL_PANEL_CLASS
} from './option-layout-classes.js'
import { OptionEmptyState } from './OptionEmptyState.js'

export interface FolderSortPanelProps {
  active: boolean
}

type StatusTone = 'neutral' | 'success' | 'warning' | 'error'

const DEFAULT_VISIBLE_FOLDERS = 40
const MAX_PREVIEW_ENTRIES_PER_FOLDER = 8
const MAX_FOLDER_INDENT_DEPTH = 4

const SORT_MODE_OPTIONS: ReadonlyArray<{ mode: FolderSortMode; label: string }> = [
  { mode: 'title-asc', label: '名称 A-Z' },
  { mode: 'title-desc', label: '名称 Z-A' },
  { mode: 'domain-asc', label: '按域名归类' },
  { mode: 'date-desc', label: '最新收藏优先' },
  { mode: 'date-asc', label: '最早收藏优先' }
]

const SORT_MODE_TOGGLE_ITEMS: ToggleGroupItem[] = SORT_MODE_OPTIONS.map((modeOption) => ({
  value: modeOption.mode,
  label: modeOption.label
}))

const FORM_PANEL_CLASS = `${OPTION_TOOL_PANEL_CLASS} mt-5 grid gap-4 p-5 max-[760px]:mt-4 max-[760px]:p-4`
const FIELD_CLASS = 'grid gap-1.5'
const FIELD_LABEL_CLASS = 'text-xs font-medium leading-4 text-ds-text-secondary'
const CONTROL_GRID_CLASS =
  'grid grid-cols-[minmax(0,300px)_minmax(0,1fr)] items-start gap-4 max-[860px]:grid-cols-1'
const MODE_TOGGLE_GROUP_CLASS = 'w-fit max-w-full flex-wrap border-ds-border-subtle bg-ds-page/60'
const MODE_TOGGLE_ITEM_CLASS =
  'inline-flex min-h-[30px] cursor-pointer items-center justify-center px-2.5 py-0 text-xs font-medium leading-none data-[pressed]:bg-ds-active data-[pressed]:text-ds-text-primary hover:bg-ds-hover/60 hover:text-ds-text-primary'
const TOGGLE_GRID_CLASS =
  'grid grid-cols-2 gap-3 border-t border-ds-border-subtle pt-3.5 max-[760px]:grid-cols-1'
const TOGGLE_CARD_CLASS =
  'flex min-w-0 items-center justify-between gap-3 rounded-ds-sm border border-ds-border-subtle bg-ds-page/60 px-3.5 py-2.5'
const ACTION_BAR_CLASS =
  'flex flex-wrap items-center justify-between gap-3 border-t border-ds-border-subtle pt-3.5'
const ACTION_GROUP_CLASS = 'flex min-w-0 flex-wrap items-center gap-2'
const STATUS_CLASS =
  'm-0 mt-3 text-xs leading-[1.5] text-ds-text-secondary [overflow-wrap:anywhere]'
const PREVIEW_BOX_CLASS =
  'mt-2.5 grid gap-1 rounded-ds-sm border border-ds-border-subtle bg-ds-page/60 px-3 py-2 text-xs'
const PREVIEW_ROW_CLASS =
  'flex min-w-0 items-center justify-between gap-3 py-0.5'

const RESTING_STATUS_RESERVE = [
  '排序前会自动创建恢复点，仅调整所选目录内的子项顺序，支持一键撤销。'
] as const

function getSortModeLabel(mode: FolderSortMode): string {
  const matchedOption = SORT_MODE_OPTIONS.find((option) => option.mode === mode)
  return matchedOption ? matchedOption.label : '名称 A-Z'
}

export function FolderSortPanel({ active }: FolderSortPanelProps) {
  const [bookmarkTree, setBookmarkTree] = useState<chrome.bookmarks.BookmarkTreeNode[]>([])
  const [targetFolderId, setTargetFolderId] = useState<string>(ALL_FOLDERS_TARGET_ID)
  const [sortMode, setSortMode] = useState<FolderSortMode>(DEFAULT_FOLDER_SORT_OPTIONS.mode)
  const [foldersFirst, setFoldersFirst] = useState<boolean>(
    DEFAULT_FOLDER_SORT_OPTIONS.foldersFirst
  )
  const [recursive, setRecursive] = useState<boolean>(DEFAULT_FOLDER_SORT_OPTIONS.recursive)
  const [visibleFolderLimit, setVisibleFolderLimit] = useState<number>(DEFAULT_VISIBLE_FOLDERS)
  const [loading, setLoading] = useState<boolean>(active)
  const [hasLoadedOnce, setHasLoadedOnce] = useState<boolean>(false)
  const [loadError, setLoadError] = useState<string>('')
  const [busyAction, setBusyAction] = useState<'idle' | 'sorting' | 'undoing'>('idle')
  const [statusMessage, setStatusMessage] = useState<string>('')
  const [statusTone, setStatusTone] = useState<StatusTone>('neutral')
  const [undoSnapshot, setUndoSnapshot] = useState<FolderSortUndoSnapshot | null>(null)
  const heldSnapshot = useRef<FolderSortUndoSnapshot | null>(null)
  const operation = useRef<AbortController | null>(null)
  const replaceSnapshot = (next: FolderSortUndoSnapshot | null) => {
    if (heldSnapshot.current === next) return
    releaseFolderSortUndoSnapshot(heldSnapshot.current, next)
    heldSnapshot.current = next
    setUndoSnapshot(next)
  }

  const mountedRef = useRef(true)
  const mutatingRef = useRef(false)
  const loadVersionRef = useRef(0)
  const activeRef = useRef(active)
  const needsRefreshRef = useRef(true)

  const loadBookmarkTree = useCallback(async (options?: { preserveStatus?: boolean }) => {
    const currentVersion = ++loadVersionRef.current
    setLoading(true)
    try {
      const tree = await getBookmarkTree()
      if (!mountedRef.current || currentVersion !== loadVersionRef.current) {
        return
      }
      needsRefreshRef.current = false
      setBookmarkTree(Array.isArray(tree) ? tree : [])
      setLoadError('')
      setHasLoadedOnce(true)
      if (!options?.preserveStatus) {
        setStatusMessage('')
        setStatusTone('neutral')
      }
    } catch (error) {
      if (!mountedRef.current || currentVersion !== loadVersionRef.current) {
        return
      }
      const message = error instanceof Error ? error.message : '读取书签树失败，请稍后重试。'
      setLoadError(message)
      setHasLoadedOnce(true)
      setStatusMessage(message)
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
      void loadBookmarkTree({ preserveStatus: true })
    }
  }, [active, loadBookmarkTree])

  useEffect(() => {
    mountedRef.current = true
    const unsubscribe = subscribeToBookmarkLibraryChanges(() => {
      if (!mountedRef.current || mutatingRef.current) {
        return
      }
      if (!activeRef.current) {
        needsRefreshRef.current = true
        return
      }
      void loadBookmarkTree({ preserveStatus: true })
    })
    return () => {
      mountedRef.current = false
      loadVersionRef.current += 1
      operation.current?.abort()
      operation.current = null
      mutatingRef.current = false
      releaseFolderSortUndoSnapshot(heldSnapshot.current)
      heldSnapshot.current = null
      unsubscribe()
    }
  }, [loadBookmarkTree])

  const sortableFolders = useMemo(() => listSortableFolders(bookmarkTree), [bookmarkTree])

  const effectiveTargetFolderId = useMemo(() => {
    if (targetFolderId === ALL_FOLDERS_TARGET_ID) {
      return ALL_FOLDERS_TARGET_ID
    }
    const folderExists = sortableFolders.some(
      (folderOption) => folderOption.folderId === targetFolderId
    )
    return folderExists ? targetFolderId : ALL_FOLDERS_TARGET_ID
  }, [sortableFolders, targetFolderId])

  const isAllFoldersTarget = effectiveTargetFolderId === ALL_FOLDERS_TARGET_ID
  const effectiveRecursive = isAllFoldersTarget ? true : recursive

  const folderSelectOptions = useMemo<SelectOption[]>(() => {
    return [
      {
        value: ALL_FOLDERS_TARGET_ID,
        label: `全部文件夹 (${sortableFolders.length} 个目录)`
      },
      ...sortableFolders.map((folderOption) => {
        const indentPrefix =
          folderOption.depth > 0
            ? '\u2002'.repeat(Math.min(folderOption.depth, MAX_FOLDER_INDENT_DEPTH))
            : ''
        return {
          value: folderOption.folderId,
          label: `${indentPrefix}${folderOption.path} (${folderOption.directChildCount} 项)`
        }
      })
    ]
  }, [sortableFolders])

  const sortOptions = useMemo<FolderSortOptions>(
    () => ({
      mode: sortMode,
      foldersFirst,
      recursive: effectiveRecursive
    }),
    [effectiveRecursive, foldersFirst, sortMode]
  )

  const sortPlan = useMemo<FolderSortPlan>(
    () => planFolderSort(bookmarkTree, effectiveTargetFolderId, sortOptions),
    [bookmarkTree, effectiveTargetFolderId, sortOptions]
  )

  useEffect(() => {
    setVisibleFolderLimit(DEFAULT_VISIBLE_FOLDERS)
  }, [effectiveTargetFolderId, sortMode, foldersFirst, effectiveRecursive])

  const visibleFolderPlans = useMemo(
    () => sortPlan.folders.slice(0, visibleFolderLimit),
    [sortPlan.folders, visibleFolderLimit]
  )

  const isBusy = loading || busyAction !== 'idle'
  const activeModeLabel = getSortModeLabel(sortMode)
  const hasUndoSnapshot = Boolean(undoSnapshot && undoSnapshot.folders.length > 0)

  const handleRescan = async () => {
    if (mutatingRef.current || isBusy) {
      return
    }
    await loadBookmarkTree({ preserveStatus: false })
  }

  const handleApplySort = async () => {
    if (mutatingRef.current || isBusy || sortPlan.changedFolderCount === 0) {
      return
    }

    const planToApply = sortPlan
    const entered = new Set<string>()
    let issued: FolderSortUndoSnapshot | null = null
    const controller = new AbortController()
    operation.current = controller
    mutatingRef.current = true
    setBusyAction('sorting')
    setStatusMessage(
      `正在创建自动备份并按「${activeModeLabel}」排序 ${planToApply.changedFolderCount} 个文件夹…`
    )
    setStatusTone('neutral')

    try {
      await createAutoBackupBeforeDangerousOperation({
        kind: 'batch-move',
        source: 'options',
        reason: `文件夹一键排序：${activeModeLabel}（${planToApply.changedFolderCount} 个文件夹，${planToApply.movedItemCount} 项）`,
        targetFolderIds: planToApply.folders.map((folderPlan) => folderPlan.folderId),
        estimatedChangeCount: planToApply.movedItemCount
      })

      if (controller.signal.aborted) return
      const applyResult = await applyFolderSortPlan(planToApply, {
        signal: controller.signal,
        onApplyFolderStart: folderId => { entered.add(folderId) },
        runWithSuppression: (run, reason) => withSuppressedAutoBookmarkMutations(run, { reason })
      })
      issued = applyResult.undoSnapshot
      if (!mountedRef.current || controller.signal.aborted || operation.current !== controller) {
        return
      }

      const unconfirmed = applyResult.undoSnapshot.folders.filter(record => record.unconfirmedOrderIds).length
      if (applyResult.preservedFolderCount || applyResult.unattributedFolderCount) {
        const summary = [`已确认移动 ${applyResult.movedCount} 项`]
        if (applyResult.failedCount > unconfirmed) summary.push(`${applyResult.failedCount - unconfirmed} 项调整失败`)
        if (applyResult.preservedFolderCount) summary.push(`已保留后来调整的目录：${applyResult.preservedFolderCount} 个`)
        if (applyResult.unattributedFolderCount) summary.push(`有 ${applyResult.unattributedFolderCount} 个目录无法确认是谁移动的，已保留当前顺序`)
        if (unconfirmed) summary.push(`${unconfirmed} 个目录的移动结果待核实，可点击撤销重新核对`)
        setStatusMessage(summary.join('；') + '。')
        setStatusTone('warning')
      } else if (unconfirmed) {
        const otherFailures = applyResult.failedCount - unconfirmed
        const detail = otherFailures > 0 ? `；另有 ${otherFailures} 项调整失败` : ''
        setStatusMessage(`已确认移动 ${applyResult.movedCount} 项；${unconfirmed} 个目录的移动结果未能核实，可点击撤销重新核对${detail}。`)
        setStatusTone('warning')
      } else if (applyResult.failedCount > 0) {
        setStatusMessage(
          `已调整 ${applyResult.changedFolderCount} 个文件夹（移动 ${applyResult.movedCount} 项），另有 ${applyResult.failedCount} 项调整失败。`
        )
        setStatusTone(applyResult.movedCount > 0 ? 'warning' : 'error')
      } else if (applyResult.movedCount === 0) {
        setStatusMessage('所选目录顺序已是最新，无需调整。')
        setStatusTone('neutral')
      } else {
        setStatusMessage(
          `已完成排序：共调整 ${applyResult.changedFolderCount} 个文件夹（移动 ${applyResult.movedCount} 项），并已自动创建恢复点，支持一键撤销。`
        )
        setStatusTone('success')
      }
    } catch (error) {
      if (!mountedRef.current || controller.signal.aborted || operation.current !== controller) {
        return
      }
      setStatusMessage(error instanceof Error ? error.message : '文件夹排序失败，请稍后重试。')
      setStatusTone('error')
    } finally {
      let next: FolderSortUndoSnapshot | null = null
      if (operation.current === controller && mountedRef.current && !controller.signal.aborted) {
        next = reconcileFolderSortUndoSnapshot(heldSnapshot.current, entered, issued)
        replaceSnapshot(next)
      }
      releaseFolderSortUndoSnapshot(issued, next)
      if (operation.current === controller) {
        operation.current = null
        mutatingRef.current = false
        if (mountedRef.current && !controller.signal.aborted) {
          setBusyAction('idle')
          await loadBookmarkTree({ preserveStatus: true })
        }
      }
    }
  }

  const handleUndoSort = async () => {
    const snapshotToUndo = heldSnapshot.current
    if (!mountedRef.current || mutatingRef.current || isBusy || !snapshotToUndo?.folders.length || snapshotToUndo !== undoSnapshot) {
      return
    }
    const controller = new AbortController()
    operation.current = controller
    mutatingRef.current = true
    setBusyAction('undoing')
    setStatusMessage(`正在撤销上次排序（${snapshotToUndo.folders.length} 个文件夹）…`)
    setStatusTone('neutral')

    try {
      const undoResult = await undoFolderSort(snapshotToUndo, {
        signal: controller.signal,
        runWithSuppression: (run, reason) => withSuppressedAutoBookmarkMutations(run, { reason })
      })
      if (!mountedRef.current || controller.signal.aborted || operation.current !== controller) {
        releaseFolderSortUndoSnapshot({ folders: undoResult.failedFolders })
        return
      }

      const { restoredFolderCount, preservedFolderCount, unattributedFolderCount, failedFolders } = undoResult
      replaceSnapshot(failedFolders.length ? { folders: failedFolders } : null)
      const summary: string[] = []
      if (restoredFolderCount) summary.push(`已恢复 ${restoredFolderCount} 个目录的原始顺序`)
      if (preservedFolderCount) summary.push(`已保留后来调整的目录：${preservedFolderCount} 个`)
      if (unattributedFolderCount) summary.push(`有 ${unattributedFolderCount} 个目录无法确认是谁移动的，已保留当前顺序`)
      if (failedFolders.length) summary.push(`${failedFolders.length} 个目录未能恢复完成，可点击撤销重试`)
      setStatusMessage(summary.length ? summary.join('；') + '。' : '目录顺序已与排序前一致，无需恢复。')
      setStatusTone(failedFolders.length ? (restoredFolderCount || preservedFolderCount ? 'warning' : 'error')
        : unattributedFolderCount ? 'warning' : restoredFolderCount ? 'success' : 'neutral')
    } catch (error) {
      if (!mountedRef.current || controller.signal.aborted || operation.current !== controller) {
        return
      }
      setStatusMessage(error instanceof Error ? error.message : '撤销本次排序失败，请稍后重试。')
      setStatusTone('error')
    } finally {
      if (operation.current === controller) {
        operation.current = null
        mutatingRef.current = false
        if (mountedRef.current && !controller.signal.aborted) {
          setBusyAction('idle')
          await loadBookmarkTree({ preserveStatus: true })
        }
      }
    }
  }

  const visibleStatusText = statusMessage || RESTING_STATUS_RESERVE[0]

  return (
    <div>
      <section className={FORM_PANEL_CLASS} aria-label="文件夹一键排序设置">
        <div className={CONTROL_GRID_CLASS}>
          <div className={FIELD_CLASS}>
            <label htmlFor="folder-sort-target-control" className={FIELD_LABEL_CLASS}>
              目标文件夹
            </label>
            <Select
              id="folder-sort-target"
              ariaLabel="选择要排序的目标文件夹"
              value={effectiveTargetFolderId}
              disabled={isBusy || sortableFolders.length === 0}
              searchable="auto"
              searchPlaceholder="搜索文件夹…"
              options={folderSelectOptions}
              placeholder="全部文件夹"
              onValueChange={(nextValue) =>
                setTargetFolderId(nextValue ?? ALL_FOLDERS_TARGET_ID)
              }
            />
          </div>

          <div className={FIELD_CLASS}>
            <span className={FIELD_LABEL_CLASS}>排序规则</span>
            <ToggleGroup
              aria-label="文件夹排序规则"
              value={sortMode}
              items={SORT_MODE_TOGGLE_ITEMS}
              disabled={isBusy}
              className={MODE_TOGGLE_GROUP_CLASS}
              itemClassName={MODE_TOGGLE_ITEM_CLASS}
              onValueChange={(nextValues) => {
                const nextMode = nextValues[0]
                if (
                  nextMode &&
                  SORT_MODE_OPTIONS.some((modeOption) => modeOption.mode === nextMode)
                ) {
                  setSortMode(nextMode as FolderSortMode)
                }
              }}
            />
          </div>
        </div>

        <div className={TOGGLE_GRID_CLASS}>
          <div className={TOGGLE_CARD_CLASS}>
            <div className="min-w-0">
              <label
                htmlFor="folder-sort-folders-first"
                className="block cursor-pointer text-xs font-medium leading-4 text-ds-text-primary"
              >
                文件夹置顶
              </label>
              <span className="mt-0.5 block truncate text-xs text-ds-text-muted">
                子文件夹优先排在书签之前
              </span>
            </div>
            <SwitchControl
              id="folder-sort-folders-first"
              aria-label="文件夹置顶"
              checked={foldersFirst}
              disabled={isBusy}
              onCheckedChange={(checked) => setFoldersFirst(Boolean(checked))}
            />
          </div>

          <div className={TOGGLE_CARD_CLASS}>
            <div className="min-w-0">
              <label
                htmlFor="folder-sort-recursive"
                className={`block text-xs font-medium leading-4 text-ds-text-primary ${
                  isAllFoldersTarget ? 'opacity-70' : 'cursor-pointer'
                }`}
              >
                包含子文件夹
              </label>
              <span className="mt-0.5 block truncate text-xs text-ds-text-muted">
                {isAllFoldersTarget
                  ? '选择全部文件夹时默认包含所有子目录'
                  : '同时递归排序该目录下的子文件夹'}
              </span>
            </div>
            <SwitchControl
              id="folder-sort-recursive"
              aria-label="包含子文件夹"
              checked={effectiveRecursive}
              disabled={isBusy || isAllFoldersTarget}
              onCheckedChange={(checked) => setRecursive(Boolean(checked))}
            />
          </div>
        </div>

        <div className={ACTION_BAR_CLASS}>
          <div className={ACTION_GROUP_CLASS}>
            <Button
              size="sm"
              type="button"
              variant="primary"
              disabled={isBusy || sortPlan.changedFolderCount === 0}
              onClick={() => void handleApplySort()}
            >
              <Icon name="ArrowUpDown" size={14} aria-hidden="true" />
              <span>
                {busyAction === 'sorting'
                  ? '正在排序…'
                  : sortPlan.changedFolderCount > 0
                    ? `一键排序 (${sortPlan.changedFolderCount} 个目录)`
                    : '一键排序'}
              </span>
            </Button>

            <Button
              size="sm"
              type="button"
              variant="secondary"
              disabled={isBusy}
              onClick={() => void handleRescan()}
            >
              <Icon
                name="RefreshCw"
                size={14}
                className={loading ? 'animate-spin motion-reduce:animate-none' : undefined}
                aria-hidden="true"
              />
              <span>{loading ? '扫描中…' : '重新扫描'}</span>
            </Button>

            {hasUndoSnapshot && undoSnapshot ? (
              <Button
                size="sm"
                type="button"
                variant="secondary"
                disabled={isBusy}
                onClick={() => void handleUndoSort()}
              >
                <Icon name="RotateCcw" size={14} aria-hidden="true" />
                <span>
                  {busyAction === 'undoing'
                    ? '正在撤销…'
                    : `撤销本次排序 (${undoSnapshot.folders.length})`}
                </span>
              </Button>
            ) : null}
          </div>

          <div className={ACTION_GROUP_CLASS}>
            <Badge tone="neutral" className="tabular-nums">
              已扫描 {sortPlan.totalFoldersScanned} 个目录 · {sortPlan.changedFolderCount} 个需重排 ·
              影响 {sortPlan.movedItemCount} 项
            </Badge>
          </div>
        </div>
      </section>

      <StatusMessage
        className={STATUS_CLASS}
        reserve={RESTING_STATUS_RESERVE}
        tone={statusTone}
      >
        {visibleStatusText}
      </StatusMessage>

      {hasLoadedOnce ? (
        loadError ? (
          <div className="mt-5 max-[760px]:mt-4">
            <OptionEmptyState
              title="读取书签目录失败"
              description={loadError}
              actions={[
                {
                  label: '重新读取',
                  variant: 'primary',
                  onClick: () => void handleRescan()
                }
              ]}
            />
          </div>
        ) : sortPlan.totalFoldersScanned === 0 ? (
          <div className="mt-5 max-[760px]:mt-4">
            <OptionEmptyState
              title="暂无可排序的书签文件夹"
              description="当前书签库中没有检测到可排序目录，可点击重新扫描再次检查。"
              actions={[
                {
                  label: '重新扫描',
                  variant: 'secondary',
                  onClick: () => void handleRescan()
                }
              ]}
            />
          </div>
        ) : sortPlan.changedFolderCount === 0 ? (
          <div className="mt-5 max-[760px]:mt-4">
            <OptionEmptyState
              title="当前目录已按所选规则排好序，无需调整"
              description={`已扫描 ${sortPlan.totalFoldersScanned} 个文件夹，条目顺序均已符合「${activeModeLabel}」规则。`}
            />
          </div>
        ) : (
          <section
            className={OPTION_LIST_SECTION_CLASS}
            aria-labelledby="folder-sort-preview-title"
          >
            <div className={OPTION_LIST_HEADER_CLASS}>
              <div className="flex min-w-0 items-center gap-2.5">
                <Icon
                  name="ArrowUpDown"
                  size={16}
                  className="shrink-0 text-ds-text-muted"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <h2
                    id="folder-sort-preview-title"
                    className="m-0 text-sm font-semibold text-ds-text-primary"
                  >
                    排序变更预览
                  </h2>
                  <p className="m-0 mt-0.5 text-xs text-ds-text-muted">
                    按「{activeModeLabel}」重排，以下展示每个目录内位置将发生变化的条目
                  </p>
                </div>
              </div>

              <Badge tone="neutral" className="tabular-nums">
                {sortPlan.changedFolderCount} 个目录 · {sortPlan.movedItemCount} 项调整
              </Badge>
            </div>

            <ul className="m-0 flex max-h-[420px] list-none flex-col divide-y divide-ds-border-subtle overflow-y-auto p-0">
              {visibleFolderPlans.map((folderPlan) => {
                const changedEntries = folderPlan.previewEntries.filter(
                  (entry) => entry.oldIndex !== entry.newIndex
                )
                const displayedEntries = changedEntries.slice(0, MAX_PREVIEW_ENTRIES_PER_FOLDER)
                const overflowCount = changedEntries.length - displayedEntries.length

                return (
                  <li key={folderPlan.folderId} className={OPTION_LIST_ROW_CLASS}>
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Icon
                          name="Folder"
                          size={14}
                          className="shrink-0 text-ds-text-muted"
                          aria-hidden="true"
                        />
                        <strong className="truncate text-sm font-semibold text-ds-text-primary">
                          {folderPlan.folderPath}
                        </strong>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <Badge tone="neutral" className="tabular-nums">
                          共 {folderPlan.totalCount} 项
                        </Badge>
                        <Badge tone="warning" className="tabular-nums">
                          重排 {folderPlan.movedCount} 项
                        </Badge>
                      </div>
                    </div>

                    <div className={PREVIEW_BOX_CLASS}>
                      {displayedEntries.map((entry) => (
                        <div key={entry.id} className={PREVIEW_ROW_CLASS}>
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-ds-xs border border-ds-border-subtle bg-ds-surface-2 px-1.5 py-0.5 font-mono text-xs leading-none tabular-nums">
                              <span className="text-ds-text-muted">#{entry.oldIndex + 1}</span>
                              <Icon
                                name="ArrowRight"
                                size={10}
                                className="shrink-0 text-ds-success-text"
                                aria-hidden="true"
                              />
                              <span className="font-medium text-ds-text-primary">
                                #{entry.newIndex + 1}
                              </span>
                            </span>
                            <Icon
                              name={entry.isFolder ? 'Folder' : 'Bookmark'}
                              size={12}
                              className="shrink-0 text-ds-text-muted"
                              aria-hidden="true"
                            />
                            <span className="min-w-0 flex-1 truncate text-ds-text-primary">
                              {entry.title}
                            </span>
                          </div>

                          {entry.isFolder ? (
                            <span className="shrink-0 text-xs text-ds-text-muted">文件夹</span>
                          ) : entry.domain ? (
                            <span className="max-w-[180px] shrink-0 truncate font-mono text-xs text-ds-text-muted">
                              {entry.domain}
                            </span>
                          ) : null}
                        </div>
                      ))}

                      {overflowCount > 0 ? (
                        <div className="pt-1 text-xs text-ds-text-muted tabular-nums">
                          +{overflowCount} 项将同步调整位置
                        </div>
                      ) : null}
                    </div>
                  </li>
                )
              })}
            </ul>

            {sortPlan.folders.length > visibleFolderLimit ? (
              <div className="flex items-center justify-center border-t border-ds-border-subtle px-4 py-2.5">
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    setVisibleFolderLimit((current) => current + DEFAULT_VISIBLE_FOLDERS)
                  }
                >
                  加载更多目录（剩余 {sortPlan.folders.length - visibleFolderLimit} 个）
                </Button>
              </div>
            ) : null}
          </section>
        )
      ) : null}
    </div>
  )
}
