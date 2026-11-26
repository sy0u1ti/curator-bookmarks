import {
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent
} from 'react'
import { withSuppressedAutoBookmarkMutations } from '../../shared/auto-mutation-suppression.js'
import { createAutoBackupBeforeDangerousOperation } from '../../shared/backup.js'
import type { BookmarkRecord } from '../../shared/types.js'
import type { BookmarkUrlSyncRollback } from '../../shared/bookmark-url-sync.js'
import {
  applyBulkUrlReplace,
  hasUnsafeNestedQuantifiers,
  MAX_BULK_URL_REGEX_LENGTH,
  scanBookmarksForBulkUrlReplace,
  undoBulkUrlReplace,
  type UrlBulkReplaceMatch,
  type UrlBulkReplaceOptions,
  type UrlBulkReplaceScanResult
} from '../../shared/url-bulk-replace.js'
import { Badge } from '../../ui/base/Badge'
import { Button } from '../../ui/base/Button'
import { CheckboxControl } from '../../ui/base/Checkbox'
import { Input } from '../../ui/base/Input'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { SwitchControl } from '../../ui/base/Switch'
import { Icon } from '../../ui/icons/Icon'
import {
  loadPowerToolboxBookmarksOnlySnapshot,
  subscribeToBookmarkLibraryChanges
} from '../sections/power-toolbox.js'
import {
  OPTION_LIST_HEADER_CLASS,
  OPTION_LIST_ROW_CLASS,
  OPTION_LIST_SECTION_CLASS,
  OPTION_RESULT_CHECKBOX_CLASS,
  OPTION_TOOL_PANEL_CLASS
} from './option-layout-classes.js'
import { OptionEmptyState } from './OptionEmptyState.js'

export interface UrlBulkReplacePanelProps {
  active?: boolean
}

type StatusTone = 'neutral' | 'success' | 'warning' | 'error'

const FORM_PANEL_CLASS = `${OPTION_TOOL_PANEL_CLASS} mt-5 grid gap-4 p-5 max-[760px]:mt-4 max-[760px]:p-4`
const FIELD_GRID_CLASS = 'grid grid-cols-2 gap-3.5 max-[760px]:grid-cols-1'
const FIELD_CLASS = 'grid gap-1.5'
const FIELD_LABEL_CLASS = 'text-xs font-medium leading-4 text-ds-text-secondary'
const TOGGLE_BAR_CLASS =
  'flex flex-wrap items-center gap-x-6 gap-y-2.5 border-t border-ds-border-subtle pt-3.5'
const TOGGLE_ITEM_CLASS = 'inline-flex items-center gap-2.5 text-xs font-medium text-ds-text-primary'
const ACTION_BAR_CLASS =
  'flex flex-wrap items-center justify-between gap-3 border-t border-ds-border-subtle pt-3.5'
const ACTION_GROUP_CLASS = 'flex min-w-0 flex-wrap items-center gap-2'
const STATUS_CLASS =
  'm-0 mt-3 text-xs leading-[1.5] text-ds-text-secondary [overflow-wrap:anywhere]'
const DIFF_BOX_CLASS =
  'mt-2 grid gap-1.5 rounded-ds-sm border border-ds-border-subtle bg-ds-page/60 px-3 py-2 text-xs'
const DIFF_ROW_CLASS = 'flex min-w-0 items-start gap-2'

const RESTING_STATUS_RESERVE = ['替换前会自动创建恢复点，支持一键撤销本次批量替换。'] as const

function toScanBookmarkInputs(bookmarks: readonly BookmarkRecord[]) {
  return bookmarks.map((bookmark) => ({
    id: bookmark.id,
    title: bookmark.title,
    url: bookmark.url,
    folderPath: bookmark.path
  }))
}

function areBulkReplaceCriteriaEqual(
  left: UrlBulkReplaceOptions | null,
  right: UrlBulkReplaceOptions | null
): boolean {
  if (!left || !right) {
    return left === right
  }
  return (
    left.find === right.find &&
    left.replace === right.replace &&
    Boolean(left.useRegex) === Boolean(right.useRegex) &&
    Boolean(left.caseSensitive) === Boolean(right.caseSensitive) &&
    (left.folderPathPrefix ?? '') === (right.folderPathPrefix ?? '')
  )
}

function isCriteriaRegexSafeToRefresh(criteria: UrlBulkReplaceOptions): boolean {
  if (!criteria.find.trim()) {
    return false
  }
  if (!criteria.useRegex) {
    return true
  }
  if (criteria.find.length > MAX_BULK_URL_REGEX_LENGTH) {
    return false
  }
  if (hasUnsafeNestedQuantifiers(criteria.find)) {
    return false
  }
  try {
    new RegExp(criteria.find, criteria.caseSensitive ? 'g' : 'gi')
    return true
  } catch {
    return false
  }
}

export function UrlBulkReplacePanel({ active = true }: UrlBulkReplacePanelProps = {}) {
  const folderDatalistId = useId()
  const [bookmarks, setBookmarks] = useState<BookmarkRecord[]>([])
  const [folderPaths, setFolderPaths] = useState<string[]>([])
  const [findValue, setFindValue] = useState('')
  const [replaceValue, setReplaceValue] = useState('')
  const [folderFilter, setFolderFilter] = useState('')
  const [useRegex, setUseRegex] = useState(false)
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [appliedCriteria, setAppliedCriteria] = useState<UrlBulkReplaceOptions | null>(null)
  const [excludedIds, setExcludedIds] = useState<Set<string>>(() => new Set())
  const [visibleLimit, setVisibleLimit] = useState(100)
  const [loading, setLoading] = useState(active)
  const [busyAction, setBusyAction] = useState<'idle' | 'applying' | 'undoing'>('idle')
  const [statusMessage, setStatusMessage] = useState('')
  const [statusTone, setStatusTone] = useState<StatusTone>('neutral')
  const [lastAppliedBatch, setLastAppliedBatch] = useState<UrlBulkReplaceMatch[]>([])
  const [lastAppliedSyncRollback, setLastAppliedSyncRollback] = useState<BookmarkUrlSyncRollback | null>(null)

  const mountedRef = useRef(true)
  const mutatingRef = useRef(false)
  const loadVersionRef = useRef(0)
  const catalogFingerprintRef = useRef<string | null>(null)
  const activeRef = useRef(active)
  const needsRefreshRef = useRef(true)
  const hasLoadedOnceRef = useRef(false)

  const loadLibrary = useCallback(
    async (options?: {
      preserveStatus?: boolean
    }) => {
      const currentVersion = ++loadVersionRef.current
      setLoading(true)
      try {
        const snapshot = await loadPowerToolboxBookmarksOnlySnapshot()
        if (!mountedRef.current || currentVersion !== loadVersionRef.current) {
          return
        }
        needsRefreshRef.current = false
        hasLoadedOnceRef.current = true
        const fingerprint = `${snapshot.extracted.catalogVersionFingerprint.bookmarkHash}:${snapshot.extracted.catalogVersionFingerprint.folderHash}`
        if (catalogFingerprintRef.current !== fingerprint) {
          catalogFingerprintRef.current = fingerprint
          const freshBookmarks = snapshot.extracted.bookmarks
          setBookmarks(freshBookmarks)
          const uniqueFolders = Array.from(
            new Set(
              snapshot.extracted.folders
                .map((folder) => String(folder.path || '').trim())
                .filter(Boolean)
            )
          ).sort((leftPath, rightPath) => leftPath.localeCompare(rightPath, 'zh-Hans-CN'))
          setFolderPaths(uniqueFolders)
        }

        if (!options?.preserveStatus) {
          setStatusMessage('')
          setStatusTone('neutral')
        }
      } catch (error) {
        if (!mountedRef.current || currentVersion !== loadVersionRef.current) {
          return
        }
        setStatusMessage(error instanceof Error ? error.message : '加载书签列表失败，请稍后重试。')
        setStatusTone('error')
      } finally {
        if (mountedRef.current && currentVersion === loadVersionRef.current) {
          setLoading(false)
        }
      }
    },
    []
  )

  useEffect(() => {
    activeRef.current = active
    if (active && needsRefreshRef.current && !mutatingRef.current) {
      void loadLibrary({ preserveStatus: hasLoadedOnceRef.current })
    }
  }, [active, loadLibrary])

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
      void loadLibrary({ preserveStatus: true })
    })
    return () => {
      mountedRef.current = false
      loadVersionRef.current += 1
      unsubscribe()
    }
  }, [loadLibrary])

  const draftCriteria = useMemo<UrlBulkReplaceOptions>(
    () => ({
      find: findValue,
      replace: replaceValue,
      useRegex,
      caseSensitive,
      folderPathPrefix: folderFilter
    }),
    [caseSensitive, findValue, folderFilter, replaceValue, useRegex]
  )

  const scanInputs = useMemo(() => toScanBookmarkInputs(bookmarks), [bookmarks])
  const deferredAppliedCriteria = useDeferredValue(appliedCriteria)
  const deferredScanInputs = useDeferredValue(scanInputs)
  const isPreviewPending = Boolean(
    appliedCriteria &&
      (deferredAppliedCriteria !== appliedCriteria || deferredScanInputs !== scanInputs)
  )

  const previewResult = useMemo<UrlBulkReplaceScanResult | null>(() => {
    if (!deferredAppliedCriteria) {
      return null
    }
    if (!isCriteriaRegexSafeToRefresh(deferredAppliedCriteria)) {
      return scanBookmarksForBulkUrlReplace([], deferredAppliedCriteria)
    }
    return scanBookmarksForBulkUrlReplace(deferredScanInputs, deferredAppliedCriteria)
  }, [deferredAppliedCriteria, deferredScanInputs])

  const hasPendingDraftChanges = Boolean(
    appliedCriteria && !areBulkReplaceCriteriaEqual(appliedCriteria, draftCriteria)
  )

  const activeMatches = previewResult?.matches ?? []

  const nonConflictingMatches = useMemo(
    () => activeMatches.filter((match) => !match.duplicateConflict),
    [activeMatches]
  )

  const duplicateConflictCount = activeMatches.length - nonConflictingMatches.length

  const selectedMatches = useMemo(
    () =>
      nonConflictingMatches.filter((match) => !excludedIds.has(match.bookmarkId)),
    [nonConflictingMatches, excludedIds]
  )

  const isBusy = loading || busyAction !== 'idle'
  const allSelectableSelected =
    nonConflictingMatches.length > 0 &&
    nonConflictingMatches.every((match) => !excludedIds.has(match.bookmarkId))

  const handlePreviewClick = async () => {
    if (mutatingRef.current) {
      return
    }
    const nextCriteria: UrlBulkReplaceOptions = {
      find: findValue,
      replace: replaceValue,
      useRegex,
      caseSensitive,
      folderPathPrefix: folderFilter
    }
    const criteriaChanged = !areBulkReplaceCriteriaEqual(appliedCriteria, nextCriteria)
    setAppliedCriteria(nextCriteria)
    if (criteriaChanged) {
      setExcludedIds(new Set())
      setVisibleLimit(100)
    }

    if (!isCriteriaRegexSafeToRefresh(nextCriteria)) {
      return
    }

    await loadLibrary({ preserveStatus: true })
  }

  const handleInputEnterPreview = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      void handlePreviewClick()
    }
  }

  const handleToggleMatch = (match: UrlBulkReplaceMatch, checked: boolean) => {
    if (match.duplicateConflict) {
      return
    }
    setExcludedIds((previous) => {
      const next = new Set(previous)
      if (checked) {
        next.delete(match.bookmarkId)
      } else {
        next.add(match.bookmarkId)
      }
      return next
    })
  }

  const handleSelectAll = () => {
    setExcludedIds(new Set())
  }

  const handleClearSelection = () => {
    setExcludedIds(new Set(nonConflictingMatches.map((match) => match.bookmarkId)))
  }

  const handleApplyReplace = async () => {
    if (
      mutatingRef.current ||
      isBusy ||
      isPreviewPending ||
      selectedMatches.length === 0 ||
      Boolean(previewResult?.error) ||
      hasPendingDraftChanges
    ) {
      return
    }

    mutatingRef.current = true
    setBusyAction('applying')
    setStatusMessage(`正在创建自动备份并批量替换 ${selectedMatches.length} 条网址…`)
    setStatusTone('neutral')

    try {
      await createAutoBackupBeforeDangerousOperation({
        kind: 'redirect-url-update',
        source: 'options',
        reason: `批量网址替换：更新 ${selectedMatches.length} 条链接`,
        targetBookmarkIds: selectedMatches.map((match) => match.bookmarkId),
        estimatedChangeCount: selectedMatches.length
      })

      const executionResult = await withSuppressedAutoBookmarkMutations(
        () => applyBulkUrlReplace(selectedMatches),
        { reason: 'url-bulk-replace-apply' }
      )
      if (!mountedRef.current) {
        return
      }

      if (executionResult.updated.length > 0) {
        setLastAppliedBatch(executionResult.updated)
        setLastAppliedSyncRollback(executionResult.syncRollback ?? null)
      }

      const hasWarnings =
        executionResult.stale.length > 0 ||
        executionResult.skippedDuplicates.length > 0 ||
        executionResult.failed.length > 0 ||
        Boolean(executionResult.syncWarning)
      if (hasWarnings) {
        const detailParts: string[] = [`已替换 ${executionResult.updated.length} 条网址`]
        if (executionResult.skippedDuplicates.length > 0) {
          detailParts.push(`已跳过 ${executionResult.skippedDuplicates.length} 条目标重复的书签`)
        }
        if (executionResult.stale.length > 0) {
          detailParts.push(`已跳过 ${executionResult.stale.length} 条已变更或已删除的书签`)
        }
        if (executionResult.failed.length > 0) {
          detailParts.push(`另有 ${executionResult.failed.length} 条更新失败`)
        }
        if (executionResult.syncWarning) {
          detailParts.push(executionResult.syncWarning)
        }
        setStatusMessage(`${detailParts.join('，')}。`)
        setStatusTone(
          executionResult.updated.length > 0 || executionResult.failed.length === 0
            ? 'warning'
            : 'error'
        )
      } else {
        setStatusMessage(`已成功替换 ${executionResult.updated.length} 条书签网址，可随时撤销。`)
        setStatusTone('success')
      }
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(error instanceof Error ? error.message : '批量替换网址失败，请稍后重试。')
      setStatusTone('error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setBusyAction('idle')
        await loadLibrary({ preserveStatus: true })
      }
    }
  }

  const handleUndoReplace = async () => {
    if (mutatingRef.current || isBusy || lastAppliedBatch.length === 0) {
      return
    }

    mutatingRef.current = true
    setBusyAction('undoing')
    const batchToUndo = lastAppliedBatch
    const rollbackToApply = lastAppliedSyncRollback
    setStatusMessage(`正在撤销上次替换的 ${batchToUndo.length} 条书签网址…`)
    setStatusTone('neutral')

    try {
      const undoResult = await withSuppressedAutoBookmarkMutations(
        () => undoBulkUrlReplace(batchToUndo, { syncRollback: rollbackToApply }),
        { reason: 'url-bulk-replace-undo' }
      )
      if (!mountedRef.current) {
        return
      }
      if (undoResult.failed.length > 0) {
        const failedIdSet = new Set(undoResult.failed.map((failure) => failure.bookmarkId))
        setLastAppliedBatch((previous) =>
          previous.filter((item) => failedIdSet.has(item.bookmarkId))
        )
      } else {
        setLastAppliedBatch([])
        setLastAppliedSyncRollback(null)
      }

      if (undoResult.stale.length > 0 || undoResult.failed.length > 0 || Boolean(undoResult.syncWarning)) {
        const detailParts: string[] = [`已恢复 ${undoResult.updated.length} 条原网址`]
        if (undoResult.stale.length > 0) {
          detailParts.push(`已跳过 ${undoResult.stale.length} 条已变更或已删除的书签`)
        }
        if (undoResult.failed.length > 0) {
          detailParts.push(`另有 ${undoResult.failed.length} 条恢复失败，可再次点击撤销重试`)
        }
        if (undoResult.syncWarning) {
          detailParts.push(undoResult.syncWarning)
        }
        setStatusMessage(`${detailParts.join('，')}。`)
        setStatusTone('warning')
      } else {
        setStatusMessage(`已撤销本次替换，恢复 ${undoResult.updated.length} 条书签原网址。`)
        setStatusTone('success')
      }
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(error instanceof Error ? error.message : '撤销替换失败，请稍后重试。')
      setStatusTone('error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setBusyAction('idle')
        await loadLibrary({ preserveStatus: true })
      }
    }
  }

  const previewError = previewResult?.error ?? null
  const effectiveStatusTone: StatusTone = previewError
    ? 'error'
    : isPreviewPending || hasPendingDraftChanges
      ? 'neutral'
      : statusTone
  const visibleStatusText =
    previewError ||
    (isPreviewPending
      ? '正在生成替换差异预览…'
      : null) ||
    (hasPendingDraftChanges
      ? '筛选条件已修改，请点击「预览替换」或按 Enter 更新差异预览。'
      : statusMessage) ||
    RESTING_STATUS_RESERVE[0]

  return (
    <div>
      <section className={FORM_PANEL_CLASS} aria-label="批量网址查找与替换条件">
        <div className={FIELD_GRID_CLASS}>
          <div className={FIELD_CLASS}>
            <label htmlFor="bulk-replace-find" className={FIELD_LABEL_CLASS}>
              查找内容
            </label>
            <Input
              id="bulk-replace-find"
              size="md"
              value={findValue}
              placeholder={useRegex ? '例如 ^http://old\\.example\\.com/(.*)$' : '例如 http://old.example.com'}
              onChange={(event) => setFindValue(event.target.value)}
              onKeyDown={handleInputEnterPreview}
            />
          </div>

          <div className={FIELD_CLASS}>
            <label htmlFor="bulk-replace-target" className={FIELD_LABEL_CLASS}>
              替换为
            </label>
            <Input
              id="bulk-replace-target"
              size="md"
              value={replaceValue}
              placeholder={useRegex ? '例如 https://new.example.com/$1' : '例如 https://new.example.com'}
              onChange={(event) => setReplaceValue(event.target.value)}
              onKeyDown={handleInputEnterPreview}
            />
          </div>
        </div>

        <div className={FIELD_CLASS}>
          <label htmlFor="bulk-replace-folder" className={FIELD_LABEL_CLASS}>
            文件夹筛选（可选）
          </label>
          <div className="relative flex items-center">
            <Input
              id="bulk-replace-folder"
              size="sm"
              list={folderDatalistId}
              value={folderFilter}
              placeholder="留空匹配全部书签，或输入路径前缀（如：书签栏 / 开发）"
              className={folderFilter ? 'pr-8' : undefined}
              onChange={(event) => setFolderFilter(event.target.value)}
              onKeyDown={handleInputEnterPreview}
            />
            <datalist id={folderDatalistId}>
              {folderPaths.map((folderPath) => (
                <option key={folderPath} value={folderPath} />
              ))}
            </datalist>
            {folderFilter ? (
              <Button
                size="icon-xs"
                type="button"
                variant="ghost"
                aria-label="清空文件夹筛选"
                className="absolute right-1"
                onClick={() => setFolderFilter('')}
              >
                <Icon name="X" size={12} aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        </div>

        <div className={TOGGLE_BAR_CLASS}>
          <label htmlFor="bulk-replace-regex-toggle" className={`${TOGGLE_ITEM_CLASS} cursor-pointer`}>
            <SwitchControl
              id="bulk-replace-regex-toggle"
              aria-label="正则表达式"
              checked={useRegex}
              disabled={isBusy}
              onCheckedChange={(checked) => setUseRegex(Boolean(checked))}
            />
            <span>正则表达式</span>
          </label>

          <label htmlFor="bulk-replace-case-toggle" className={`${TOGGLE_ITEM_CLASS} cursor-pointer`}>
            <SwitchControl
              id="bulk-replace-case-toggle"
              aria-label="区分大小写"
              checked={caseSensitive}
              disabled={isBusy}
              onCheckedChange={(checked) => setCaseSensitive(Boolean(checked))}
            />
            <span>区分大小写</span>
          </label>
        </div>

        <div className={ACTION_BAR_CLASS}>
          <div className={ACTION_GROUP_CLASS}>
            <Button
              size="sm"
              type="button"
              variant="secondary"
              disabled={isBusy}
              onClick={() => void handlePreviewClick()}
            >
              <Icon name="Search" size={14} aria-hidden="true" />
              <span>{loading || isPreviewPending ? '扫描中…' : '预览替换'}</span>
            </Button>
            <Button
              size="sm"
              type="button"
              variant="primary"
              disabled={
                isBusy ||
                isPreviewPending ||
                selectedMatches.length === 0 ||
                Boolean(previewError) ||
                hasPendingDraftChanges
              }
              onClick={() => void handleApplyReplace()}
            >
              <Icon name="ArrowLeftRight" size={14} aria-hidden="true" />
              <span>
                {busyAction === 'applying'
                  ? '正在替换…'
                  : `执行批量替换 (${selectedMatches.length} 条)`}
              </span>
            </Button>
            {lastAppliedBatch.length > 0 ? (
              <Button
                size="sm"
                type="button"
                variant="secondary"
                disabled={isBusy}
                onClick={() => void handleUndoReplace()}
              >
                <Icon name="RotateCcw" size={14} aria-hidden="true" />
                <span>
                  {busyAction === 'undoing'
                    ? '正在撤销…'
                    : `撤销本次替换 (${lastAppliedBatch.length})`}
                </span>
              </Button>
            ) : null}
          </div>

          {(previewResult?.skippedInvalidCount ?? 0) > 0 ||
          (previewResult?.skippedTooLongCount ?? 0) > 0 ? (
            <div className={ACTION_GROUP_CLASS}>
              {(previewResult?.skippedInvalidCount ?? 0) > 0 ? (
                <Badge tone="warning" className="tabular-nums">
                  <Icon name="AlertTriangle" size={12} className="mr-1 shrink-0" aria-hidden="true" />
                  <span>已跳过 {previewResult?.skippedInvalidCount} 条无效网址改写</span>
                </Badge>
              ) : null}
              {(previewResult?.skippedTooLongCount ?? 0) > 0 ? (
                <Badge tone="warning" className="tabular-nums">
                  <Icon name="AlertTriangle" size={12} className="mr-1 shrink-0" aria-hidden="true" />
                  <span>已跳过 {previewResult?.skippedTooLongCount} 条超长网址</span>
                </Badge>
              ) : null}
            </div>
          ) : null}
        </div>
      </section>

      <StatusMessage
        className={STATUS_CLASS}
        reserve={RESTING_STATUS_RESERVE}
        tone={effectiveStatusTone}
      >
        {visibleStatusText}
      </StatusMessage>

      {previewResult && !previewError ? (
        activeMatches.length === 0 ? (
          <div className="mt-5 max-[760px]:mt-4">
            <OptionEmptyState
              title="未匹配到可替换的书签网址"
              description={
                previewResult.skippedInvalidCount > 0
                  ? `有 ${previewResult.skippedInvalidCount} 条候选结果因替换后不符合 http/https 安全网址格式而被自动拦截。`
                  : previewResult.skippedTooLongCount > 0
                    ? `有 ${previewResult.skippedTooLongCount} 条超长书签网址在正则模式下已自动跳过。`
                  : '请调整查找条件、关闭区分大小写，或清空文件夹筛选后重试。'
              }
            />
          </div>
        ) : (
          <section className={OPTION_LIST_SECTION_CLASS} aria-labelledby="bulk-replace-preview-title">
            <div className={OPTION_LIST_HEADER_CLASS}>
              <div className="flex min-w-0 items-center gap-2.5">
                <Icon name="ListChecks" size={16} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
                <div className="min-w-0">
                  <h2 id="bulk-replace-preview-title" className="m-0 text-sm font-semibold text-ds-text-primary">
                    替换差异预览
                  </h2>
                  <p className="m-0 mt-0.5 text-xs text-ds-text-muted tabular-nums">
                    共匹配 {activeMatches.length} 条书签，已选择 {selectedMatches.length} 条执行替换
                    {duplicateConflictCount > 0
                      ? `（含 ${duplicateConflictCount} 条目标重复，默认不勾选）`
                      : ''}
                  </p>
                </div>
              </div>

              <div className={ACTION_GROUP_CLASS}>
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  disabled={isBusy || nonConflictingMatches.length === 0 || allSelectableSelected}
                  onClick={handleSelectAll}
                >
                  全选
                </Button>
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  disabled={isBusy || selectedMatches.length === 0}
                  onClick={handleClearSelection}
                >
                  取消全选
                </Button>
                <Badge tone="neutral" className="tabular-nums">
                  {selectedMatches.length} / {activeMatches.length}
                </Badge>
              </div>
            </div>

            <ul className="m-0 flex max-h-[420px] list-none flex-col divide-y divide-ds-border-subtle overflow-y-auto p-0">
              {activeMatches.slice(0, visibleLimit).map((match) => {
                const isDuplicateConflict = Boolean(match.duplicateConflict)
                const isSelected = !isDuplicateConflict && !excludedIds.has(match.bookmarkId)
                return (
                  <li key={match.bookmarkId} className={OPTION_LIST_ROW_CLASS}>
                    <div className="flex min-w-0 items-start gap-3">
                      <CheckboxControl
                        className={`${OPTION_RESULT_CHECKBOX_CLASS} mt-0.5 shrink-0`}
                        checked={isSelected}
                        disabled={isBusy || isDuplicateConflict}
                        aria-label={`选择书签 ${match.title}`}
                        onCheckedChange={(checked) =>
                          handleToggleMatch(match, Boolean(checked))
                        }
                      />

                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            <span className="truncate text-[13px] font-medium leading-5 text-ds-text-primary">
                              {match.title}
                            </span>
                            {isDuplicateConflict ? (
                              <Badge tone="warning" title={match.duplicateConflict}>
                                <Icon
                                  name="AlertTriangle"
                                  size={12}
                                  className="mr-1 shrink-0"
                                  aria-hidden="true"
                                />
                                <span>目标重复</span>
                              </Badge>
                            ) : null}
                          </div>
                          {match.folderPath ? (
                            <span className="inline-flex min-w-0 items-center gap-1 text-xs text-ds-text-muted">
                              <Icon name="Folder" size={12} className="shrink-0" aria-hidden="true" />
                              <span className="truncate">{match.folderPath}</span>
                            </span>
                          ) : null}
                        </div>
                        {match.duplicateConflict ? (
                          <p className="m-0 mt-1 text-xs text-ds-warning-text">
                            {match.duplicateConflict}
                          </p>
                        ) : null}

                        <div className={DIFF_BOX_CLASS}>
                          <div className={DIFF_ROW_CLASS}>
                            <span className="w-11 shrink-0 font-medium text-ds-text-muted">
                              原网址
                            </span>
                            <code className="min-w-0 flex-1 break-all font-mono text-ds-text-muted line-through">
                              {match.originalUrl}
                            </code>
                          </div>
                          <div className={DIFF_ROW_CLASS}>
                            <span className="w-11 shrink-0 font-medium text-ds-success-text">
                              新网址
                            </span>
                            <code className="min-w-0 flex-1 break-all font-mono text-ds-success-text">
                              {match.nextUrl}
                            </code>
                          </div>
                        </div>
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
            {activeMatches.length > visibleLimit ? (
              <div className="flex items-center justify-center border-t border-ds-border-subtle px-4 py-2.5">
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => setVisibleLimit((current) => current + 100)}
                >
                  加载更多（剩余 {activeMatches.length - visibleLimit} 条）
                </Button>
              </div>
            ) : null}
          </section>
        )
      ) : null}
    </div>
  )
}
