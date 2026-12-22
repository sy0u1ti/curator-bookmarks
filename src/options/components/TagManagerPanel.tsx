import { scrollAreaRef } from '../../ui/base/scroll-area'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createAutoBackupBeforeDangerousOperation } from '../../shared/backup.js'
import { getEffectiveBookmarkTags, loadBookmarkTagIndex } from '../../shared/bookmark-tags.js'
import { STORAGE_KEYS } from '../../shared/constants.js'
import {
  BOOKMARK_ROUTING_RULES_STORAGE_KEY,
  bumpTagGovernanceEpoch,
  collectRoutingRuleTagCounts,
  loadBookmarkRoutingRules,
  planBookmarkRoutingRulesTagDelete,
  planBookmarkRoutingRulesTagMerge,
  planBookmarkRoutingRulesTagRename,
  syncBookmarkRoutingRulesForTagDelete,
  syncBookmarkRoutingRulesForTagMerge,
  syncBookmarkRoutingRulesForTagRename,
  undoBookmarkRoutingRulesTagPatch,
  withTagGovernanceLock,
  type BookmarkRoutingRule,
  type RoutingRuleTagSyncResult,
  type RoutingRuleTagUndoPatch
} from '../../shared/domain-rules.js'
import { buildBookmarkManagerHash } from '../../shared/extension-surfaces.js'
import {
  buildTagInventory,
  buildTagSearchQuery,
  deleteTagAcrossLibrary,
  mergeTagsAcrossLibrary,
  planTagDelete,
  planTagMerge,
  planTagRename,
  renameTagAcrossLibrary,
  undoTagMutationPatch,
  validateManagedTargetTag,
  type TagInventoryItem,
  type TagMutationUndoPatch
} from '../../shared/tag-manager.js'
import { Badge } from '../../ui/base/Badge'
import { Button } from '../../ui/base/Button'
import { Input } from '../../ui/base/Input'
import { SkeletonList } from '../../ui/base/SkeletonList'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { Icon } from '../../ui/icons/Icon'
import { useListExit } from '../../ui/motion/useListExit'
import { navigateToOptionsSectionHash } from '../options-section-store.js'
import {
  isImeComposingKeyEvent,
  loadPowerToolboxLibrarySnapshot,
  resolveTagMergeCandidateState,
  subscribeToBookmarkLibraryChanges
} from '../sections/power-toolbox.js'
import { OPTION_PANEL_CLASS } from './option-layout-classes.js'
import { OptionEmptyState } from './OptionEmptyState.js'
import { OptionPanelHeader } from './OptionPanelHeader.js'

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

interface ManagedTagInventoryItem extends TagInventoryItem {
  ruleCount: number
}

interface TagUndoSnapshot {
  patch: TagMutationUndoPatch
  routingRulesPatch?: RoutingRuleTagUndoPatch
  description: string
}

const SUMMARY_GRID_CLASS =
  'options-interactive-surface m-0 mt-4 grid grid-cols-4 gap-px overflow-hidden rounded-ds-lg border border-ds-border-subtle bg-ds-border-subtle max-[760px]:grid-cols-2'
const SUMMARY_CELL_CLASS = 'grid content-center gap-2 bg-ds-surface-1 px-4 py-4'
const SUMMARY_LABEL_CLASS = 'block text-xs font-medium leading-4 text-ds-text-muted'
const SUMMARY_VALUE_CLASS =
  'm-0 text-2xl font-semibold leading-none tracking-[-0.03em] text-ds-text-primary tabular-nums'
const TOOLBAR_CLASS =
  'mt-4 flex flex-wrap items-center justify-between gap-3'
const SEARCH_BOX_CLASS = 'relative flex min-w-[220px] flex-1 max-w-[360px] items-center'
const ACTION_GROUP_CLASS = 'flex min-w-0 flex-wrap items-center gap-2'
const STATUS_CLASS =
  'm-0 mt-3 text-xs leading-[1.5] text-ds-text-secondary [overflow-wrap:anywhere]'
const TAG_LIST_SECTION_CLASS =
  'options-interactive-surface curator-motion-surface mt-4 overflow-hidden rounded-ds-lg border border-ds-border-subtle bg-ds-surface-1 shadow-none'
const TAG_LIST_HEADER_CLASS =
  'flex min-w-0 flex-wrap items-center justify-between gap-3 border-b border-ds-border-subtle bg-ds-page/45 px-4 py-3 max-[760px]:flex-col max-[760px]:items-start'
const TAG_LIST_ROW_CLASS =
  'min-w-0 bg-transparent px-4 py-3 transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-hover/40'
const TAG_PILL_BUTTON_CLASS = [
  'inline-flex max-w-full cursor-pointer items-center gap-2 rounded-ds-full border border-ds-border bg-ds-surface-2 px-3 py-1',
  'text-xs font-medium leading-4 text-ds-text-primary transition-colors duration-ds-fast ease-ds-standard',
  'hover:border-ds-border-hover hover:bg-ds-hover focus-visible:border-ds-focus focus-visible:shadow-ds-focus focus-visible:outline-none'
].join(' ')
const CONTROL_SM_PX_CLASS = '!px-3'
const SUGGESTION_CHIP_BASE_CLASS = [
  'inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-ds-full border px-2 py-0 text-xs leading-none',
  'transition-colors duration-ds-fast ease-ds-standard focus-visible:border-ds-focus focus-visible:shadow-ds-focus focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50'
].join(' ')
const SUGGESTION_CHIP_IDLE_CLASS =
  'border-ds-border-subtle bg-ds-surface-2 text-ds-text-secondary hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary'
const SUGGESTION_CHIP_ACTIVE_CLASS =
  'border-ds-accent bg-ds-accent-soft text-ds-accent-text'
const INLINE_EDITOR_CLASS =
  'mt-3 flex flex-wrap items-center gap-2 border-t border-ds-border-subtle pt-3'

const RESTING_STATUS_RESERVE = ['标签更改前会自动创建恢复点，支持一键撤销上次操作。'] as const

function formatSourceBreakdown(item: ManagedTagInventoryItem): string {
  const parts: string[] = []
  if (item.manualCount > 0) parts.push(`手动 ${item.manualCount}`)
  if (item.aiCount > 0) parts.push(`AI ${item.aiCount}`)
  if (item.ruleCount > 0) parts.push(`归类规则 ${item.ruleCount}`)
  return parts.join(' · ') || 'AI 0'
}

function mergeRoutingRuleTagsIntoInventory(
  bookmarkInventory: readonly TagInventoryItem[],
  routingRules: readonly BookmarkRoutingRule[]
): ManagedTagInventoryItem[] {
  const byKey = new Map<string, ManagedTagInventoryItem>(
    bookmarkInventory.map((item) => [item.tag.toLowerCase(), { ...item, ruleCount: 0 }])
  )
  for (const ruleTag of collectRoutingRuleTagCounts(routingRules)) {
    const key = ruleTag.tag.toLowerCase()
    const existing = byKey.get(key)
    if (existing) existing.ruleCount = ruleTag.ruleCount
    else byKey.set(key, { tag: ruleTag.tag, totalCount: 0, manualCount: 0, aiCount: 0, bookmarkIds: [], ruleCount: ruleTag.ruleCount })
  }
  return [...byKey.values()].sort((left, right) => {
    if (right.totalCount !== left.totalCount) return right.totalCount - left.totalCount
    if (right.ruleCount !== left.ruleCount) return right.ruleCount - left.ruleCount
    return left.tag.localeCompare(right.tag, 'zh-Hans-CN')
  })
}

function formatErrorReason(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim()
  if (typeof error === 'string' && error.trim()) return error.trim()
  const msg = error && typeof error === 'object' ? (error as { message?: unknown }).message : null
  return typeof msg === 'string' && msg.trim() ? msg.trim() : fallback
}

function formatRoutingRuleSyncSummary(result: RoutingRuleTagSyncResult): string {
  if (result.updatedRuleCount > 0 && result.removedRuleCount > 0) return `同步更新 ${result.updatedRuleCount} 条自动归类规则并清理 ${result.removedRuleCount} 条空动作规则`
  if (result.updatedRuleCount > 0) return `同步更新 ${result.updatedRuleCount} 条自动归类规则`
  if (result.removedRuleCount > 0) return `同步清理 ${result.removedRuleCount} 条仅含该标签的空动作规则`
  return ''
}

async function runRoutingRuleTagSync(
  actionLabel: string,
  runner: () => Promise<RoutingRuleTagSyncResult>
): Promise<{ result: RoutingRuleTagSyncResult | null; error: unknown | null }> {
  try {
    return { result: await runner(), error: null }
  } catch (error) {
    console.warn(`[Curator] ${actionLabel}后同步自动归类规则失败：`, error)
    return { result: null, error }
  }
}

async function resolveLiveTagMutationScope(
  planBookmarks: (idx: Awaited<ReturnType<typeof loadBookmarkTagIndex>>) => string[],
  planRules: (rules: BookmarkRoutingRule[]) => number,
  fallbackRuleCount: number
): Promise<{ bookmarkIds: string[]; ruleAffectedCount: number; ruleReadFailed: boolean }> {
  const bookmarkIds = planBookmarks(await loadBookmarkTagIndex())
  try {
    return { bookmarkIds, ruleAffectedCount: planRules(await loadBookmarkRoutingRules()), ruleReadFailed: false }
  } catch {
    return { bookmarkIds, ruleAffectedCount: fallbackRuleCount, ruleReadFailed: true }
  }
}

export function TagManagerPanel({ active = true, onOpenTagFilter }: TagManagerPanelProps = {}) {
  const [inventory, setInventory] = useState<ManagedTagInventoryItem[]>([])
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
  const statusRef = useRef<{ message: string; tone: StatusTone }>({ message: '', tone: 'neutral' })

  const updateStatus = useCallback((message: string, tone: StatusTone) => {
    statusRef.current = { message, tone }
    setStatusMessage(message)
    setStatusTone(tone)
  }, [])

  const loadInventory = useCallback(async (options?: { preserveStatus?: boolean }) => {
    const currentVersion = ++loadVersionRef.current
    setLoading(true)
    try {
      const [snapshot, routingRules] = await Promise.all([
        loadPowerToolboxLibrarySnapshot(),
        loadBookmarkRoutingRules()
      ])
      if (!mountedRef.current || currentVersion !== loadVersionRef.current) return
      needsRefreshRef.current = false
      hasLoadedOnceRef.current = true
      const existingBookmarkIds = new Set(
        snapshot.extracted.bookmarks.map((bookmark) => bookmark.id)
      )
      const bookmarkInventory = buildTagInventory(snapshot.tagIndex, existingBookmarkIds)
      setInventory(mergeRoutingRuleTagsIntoInventory(bookmarkInventory, routingRules))
      let effectiveTaggedCount = 0
      for (const bookmark of snapshot.extracted.bookmarks) {
        if (getEffectiveBookmarkTags(snapshot.tagIndex.records[bookmark.id]).length > 0) {
          effectiveTaggedCount += 1
        }
      }
      setTaggedBookmarkCount(effectiveTaggedCount)
      if (!options?.preserveStatus) {
        updateStatus('', 'neutral')
      }
    } catch (error) {
      if (!mountedRef.current || currentVersion !== loadVersionRef.current) return
      const loadReason = formatErrorReason(error, '加载标签清单失败，请稍后重试。')
      console.warn('[Curator] 刷新标签清单失败：', error)
      if (options?.preserveStatus && statusRef.current.message) {
        const prev = statusRef.current
        const refreshNote = `列表刷新失败（${loadReason}）`
        const nextMessage = prev.message.includes(refreshNote)
          ? prev.message
          : `${prev.message} 另：${refreshNote}。`
        updateStatus(nextMessage, prev.tone === 'error' ? 'error' : 'warning')
      } else {
        updateStatus(loadReason, 'error')
      }
    } finally {
      if (mountedRef.current && currentVersion === loadVersionRef.current) {
        setLoading(false)
      }
    }
  }, [updateStatus])

  useEffect(() => {
    activeRef.current = active
    if (active && needsRefreshRef.current && !mutatingRef.current) {
      void loadInventory({ preserveStatus: hasLoadedOnceRef.current })
    }
  }, [active, loadInventory])

  useEffect(() => {
    mountedRef.current = true

    const scheduleOrReload = () => {
      if (!mountedRef.current || mutatingRef.current) return
      if (!activeRef.current) { needsRefreshRef.current = true; return }
      void loadInventory({ preserveStatus: true })
    }
    const unsubscribeBookmarks = subscribeToBookmarkLibraryChanges(scheduleOrReload)
    const storageOnChanged = (globalThis as { chrome?: typeof chrome }).chrome?.storage?.onChanged
    const handleStorageChange = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (!mountedRef.current || mutatingRef.current || areaName !== 'local') return
      if (!(STORAGE_KEYS.bookmarkTagIndex in changes) && !(BOOKMARK_ROUTING_RULES_STORAGE_KEY in changes)) return
      if (!activeRef.current) { needsRefreshRef.current = true; return }
      if (storageDebounceTimerRef.current !== null) window.clearTimeout(storageDebounceTimerRef.current)
      storageDebounceTimerRef.current = window.setTimeout(() => {
        storageDebounceTimerRef.current = null
        scheduleOrReload()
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

  const visibleInventory = useMemo(
    () => filteredInventory.slice(0, visibleLimit),
    [filteredInventory, visibleLimit]
  )
  const visibleEntries = useListExit(
    visibleInventory,
    (item) => item.tag,
    searchQuery.trim().toLowerCase()
  )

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

  const runTagMutation = async ({
    pendingMessage,
    backupReason,
    emptyBothNotice,
    fallbackError,
    checkLiveScope,
    execute
  }: {
    pendingMessage: string
    backupReason: string
    emptyBothNotice: string
    fallbackError: string
    checkLiveScope: () => Promise<{ bookmarkIds: string[]; ruleAffectedCount: number; ruleReadFailed: boolean }>
    execute: () => Promise<{
      bookmarkAffectedCount: number
      bookmarkUndoPatch: TagMutationUndoPatch
      ruleSync: { result: RoutingRuleTagSyncResult | null; error: unknown | null }
      description: string
      bookmarkSuccessText: string
      bookmarkSuccessSuffix?: string
      emptyBookmarkNotice: string
    }>
  }) => {
    mutatingRef.current = true
    setBusyAction('mutating')
    updateStatus(pendingMessage, 'neutral')
    try {
      // Create the recovery point inside the governance lock so it captures a consistent pre-op state.
      const outcome = await withTagGovernanceLock(async () => {
        const scope = await checkLiveScope()
        if (scope.bookmarkIds.length === 0 && scope.ruleAffectedCount === 0 && !scope.ruleReadFailed) {
          return null
        }
        await createAutoBackupBeforeDangerousOperation({
          kind: 'batch-tag-update',
          source: 'options',
          reason: backupReason,
          targetBookmarkIds: scope.bookmarkIds,
          estimatedChangeCount: Math.max(scope.bookmarkIds.length, scope.ruleAffectedCount, 1)
        })
        await bumpTagGovernanceEpoch()
        return execute()
      })
      if (!mountedRef.current) return
      cancelRowAction()
      if (!outcome) {
        updateStatus(emptyBothNotice, 'neutral')
        return
      }
      const hasBookmarkChanges = outcome.bookmarkAffectedCount > 0
      const hasRuleChanges = Boolean(outcome.ruleSync.result?.affectedRuleCount)
      if (hasBookmarkChanges || hasRuleChanges) {
        setLastUndo({
          patch: hasBookmarkChanges ? outcome.bookmarkUndoPatch : { records: {} },
          routingRulesPatch: hasRuleChanges ? outcome.ruleSync.result!.undoPatch : undefined,
          description: outcome.description
        })
      }
      if (outcome.ruleSync.error !== null) {
        const reason = formatErrorReason(outcome.ruleSync.error, '规则存储写入失败')
        updateStatus(
          hasBookmarkChanges
            ? `${outcome.bookmarkSuccessText}；但自动归类规则同步失败（${reason}），已保留书签更改。`
            : `${outcome.emptyBookmarkNotice}，且自动归类规则同步失败（${reason}）。`,
          'warning'
        )
      } else if (!hasBookmarkChanges && !hasRuleChanges) {
        updateStatus(emptyBothNotice, 'neutral')
      } else {
        const ruleSummary = formatRoutingRuleSyncSummary(outcome.ruleSync.result!)
        const suffix = outcome.bookmarkSuccessSuffix ?? ''
        updateStatus(
          hasBookmarkChanges
            ? hasRuleChanges
              ? `${outcome.bookmarkSuccessText}，${ruleSummary}${suffix}。`
              : `${outcome.bookmarkSuccessText}${suffix}。`
            : `${outcome.emptyBookmarkNotice}，已${ruleSummary}。`,
          'success'
        )
      }
    } catch (error) {
      if (!mountedRef.current) return
      updateStatus(formatErrorReason(error, fallbackError), 'error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setBusyAction('idle')
        await loadInventory({ preserveStatus: true })
      }
    }
  }

  const handleConfirmRename = async (item: ManagedTagInventoryItem) => {
    if (mutatingRef.current || loading) return
    const validation = validateManagedTargetTag(draftTargetTag)
    if (!validation.valid) {
      updateStatus(validation.error ?? '请输入有效的新标签名（避免纯空白或泛称）。', 'warning')
      return
    }
    const normalizedTarget = validation.normalizedTag
    if (normalizedTarget === item.tag) {
      updateStatus('新标签名与当前名称一致，无需修改。', 'neutral')
      cancelRowAction()
      return
    }
    await runTagMutation({
      pendingMessage: `正在创建自动备份并重命名标签「${item.tag}」…`,
      backupReason: `标签重命名：「${item.tag}」→「${normalizedTarget}」`,
      emptyBothNotice: '未发现可更新的标签记录或自动归类规则。',
      fallbackError: '重命名标签失败，请稍后重试。',
      checkLiveScope: () => resolveLiveTagMutationScope(
        (idx) => planTagRename(idx, item.tag, normalizedTarget).affectedBookmarkIds,
        (r) => planBookmarkRoutingRulesTagRename(r, item.tag, normalizedTarget).affectedRuleCount,
        item.ruleCount
      ),
      execute: async () => {
        const result = await renameTagAcrossLibrary(item.tag, normalizedTarget)
        const targetTag = result.normalizedTarget || normalizedTarget
        const ruleSync = await runRoutingRuleTagSync(
          `重命名标签「${item.tag}」→「${targetTag}」`,
          () => syncBookmarkRoutingRulesForTagRename(item.tag, targetTag)
        )
        const verb = result.mergedIntoExisting ? '合并重命名' : '重命名'
        return {
          bookmarkAffectedCount: result.affectedCount,
          bookmarkUndoPatch: result.undoPatch,
          ruleSync,
          description: `重命名「${item.tag}」→「${targetTag}」`,
          bookmarkSuccessText: `已将「${item.tag}」${verb}为「${targetTag}」，更新 ${result.affectedCount} 条书签`,
          emptyBookmarkNotice: '未发现可更新的书签标签'
        }
      }
    })
  }

  const handleConfirmMerge = async (item: ManagedTagInventoryItem) => {
    if (mutatingRef.current || loading) return
    const { resolvedSubmitTarget: normalizedTarget, message } = resolveTagMergeCandidateState(draftTargetTag, item.tag, inventory)
    if (!normalizedTarget) {
      updateStatus(draftTargetTag.trim() ? message : '请输入或选择有效的目标标签。', 'warning')
      return
    }
    await runTagMutation({
      pendingMessage: `正在创建自动备份并合并「${item.tag}」到「${normalizedTarget}」…`,
      backupReason: `标签合并：「${item.tag}」→「${normalizedTarget}」`,
      emptyBothNotice: '未发现可合并的标签记录或自动归类规则。',
      fallbackError: '合并标签失败，请稍后重试。',
      checkLiveScope: () => resolveLiveTagMutationScope(
        (idx) => planTagMerge(idx, [item.tag], normalizedTarget).affectedBookmarkIds,
        (r) => planBookmarkRoutingRulesTagMerge(r, [item.tag], normalizedTarget).affectedRuleCount,
        item.ruleCount
      ),
      execute: async () => {
        const result = await mergeTagsAcrossLibrary([item.tag], normalizedTarget)
        const targetTag = result.normalizedTarget || normalizedTarget
        const ruleSync = await runRoutingRuleTagSync(
          `合并标签「${item.tag}」→「${targetTag}」`,
          () => syncBookmarkRoutingRulesForTagMerge([item.tag], targetTag)
        )
        return {
          bookmarkAffectedCount: result.affectedCount,
          bookmarkUndoPatch: result.undoPatch,
          ruleSync,
          description: `合并「${item.tag}」→「${targetTag}」`,
          bookmarkSuccessText: `已将「${item.tag}」合并到「${targetTag}」，共更新 ${result.affectedCount} 条书签`,
          emptyBookmarkNotice: '未发现可合并的书签标签'
        }
      }
    })
  }

  const handleConfirmDelete = async (item: ManagedTagInventoryItem) => {
    if (mutatingRef.current || loading) return
    await runTagMutation({
      pendingMessage: `正在创建自动备份并删除标签「${item.tag}」…`,
      backupReason: item.totalCount > 0
        ? `删除标签：「${item.tag}」（影响 ${item.totalCount} 条书签）`
        : `删除规则标签：「${item.tag}」（影响 ${item.ruleCount} 条自动归类规则）`,
      emptyBothNotice: '未发现需要移除的标签记录或自动归类规则。',
      fallbackError: '删除标签失败，请稍后重试。',
      checkLiveScope: () => resolveLiveTagMutationScope(
        (idx) => planTagDelete(idx, item.tag).affectedBookmarkIds,
        (r) => planBookmarkRoutingRulesTagDelete(r, item.tag).affectedRuleCount,
        item.ruleCount
      ),
      execute: async () => {
        const result = await deleteTagAcrossLibrary(item.tag)
        const ruleSync = await runRoutingRuleTagSync(
          `删除标签「${item.tag}」`,
          () => syncBookmarkRoutingRulesForTagDelete(item.tag)
        )
        return {
          bookmarkAffectedCount: result.affectedCount,
          bookmarkUndoPatch: result.undoPatch,
          ruleSync,
          description: `删除「${item.tag}」`,
          bookmarkSuccessText: `已从 ${result.affectedCount} 条书签中移除标签「${item.tag}」`,
          bookmarkSuccessSuffix: '，书签笔记与其他标签保持不变',
          emptyBookmarkNotice: '未发现需要移除的书签标签'
        }
      }
    })
  }

  const handleUndoLastMutation = async () => {
    if (mutatingRef.current || loading || !lastUndo) return
    mutatingRef.current = true
    setBusyAction('undoing')
    const pendingUndo = lastUndo
    const hasBookmarkPatch = Object.keys(pendingUndo.patch?.records || {}).length > 0
    const hasRulePatch = Boolean(pendingUndo.routingRulesPatch?.entries.length)
    updateStatus(`正在撤销上次操作（${pendingUndo.description}）…`, 'neutral')
    try {
      const { bookmarkUndo, ruleUndo, ruleUndoError } = await withTagGovernanceLock(async () => {
        if (hasBookmarkPatch || hasRulePatch) await bumpTagGovernanceEpoch()
        const bmResult = hasBookmarkPatch ? await undoTagMutationPatch(pendingUndo.patch) : null
        if (!hasRulePatch) return { bookmarkUndo: bmResult, ruleUndo: null, ruleUndoError: null }
        try {
          const rlResult = await undoBookmarkRoutingRulesTagPatch(pendingUndo.routingRulesPatch)
          return { bookmarkUndo: bmResult, ruleUndo: rlResult, ruleUndoError: null }
        } catch (err) {
          console.warn(`[Curator] 撤销操作（${pendingUndo.description}）时还原自动归类规则失败：`, err)
          return { bookmarkUndo: bmResult, ruleUndo: null, ruleUndoError: err }
        }
      })
      if (!mountedRef.current) return
      cancelRowAction()
      if (ruleUndoError !== null) {
        const reason = formatErrorReason(ruleUndoError, '规则存储写入失败')
        setLastUndo({
          patch: { records: {} },
          routingRulesPatch: pendingUndo.routingRulesPatch,
          description: pendingUndo.description
        })
        if (bookmarkUndo) {
          const bmSummary = bookmarkUndo.skippedCount > 0
            ? `恢复 ${bookmarkUndo.restoredCount} 条书签标签并跳过 ${bookmarkUndo.skippedCount} 条外部修改记录`
            : `恢复 ${bookmarkUndo.restoredCount} 条书签标签`
          updateStatus(`已部分撤销上次操作（${pendingUndo.description}）：${bmSummary}；但自动归类规则还原失败（${reason}），可再次点击撤销重试规则还原。`, 'warning')
        } else {
          updateStatus(`撤销自动归类规则失败（${pendingUndo.description}）：${reason}。`, 'warning')
        }
        return
      }
      setLastUndo(null)
      const restoredBookmarks = bookmarkUndo?.restoredCount ?? 0
      const skippedBookmarks = bookmarkUndo?.skippedCount ?? 0
      const restoredRules = ruleUndo?.restoredRuleCount ?? 0
      const skippedRules = ruleUndo?.skippedRuleCount ?? 0
      const restoredParts: string[] = []
      if (restoredBookmarks > 0 || (hasBookmarkPatch && restoredRules === 0 && skippedBookmarks === 0 && skippedRules === 0)) {
        restoredParts.push(`${restoredBookmarks} 条书签标签`)
      }
      if (restoredRules > 0) restoredParts.push(`${restoredRules} 条自动归类规则`)
      const skippedParts: string[] = []
      if (skippedBookmarks > 0) skippedParts.push(`${skippedBookmarks} 条已被外部修改的书签标签`)
      if (skippedRules > 0) skippedParts.push(`${skippedRules} 条已被外部修改的自动归类规则`)
      if (skippedParts.length > 0) {
        updateStatus(
          restoredParts.length > 0
            ? `已撤销上次操作（${pendingUndo.description}），恢复 ${restoredParts.join('与 ')}，跳过 ${skippedParts.join('、')}。`
            : `未能恢复记录（${pendingUndo.description}）：涉及的 ${skippedParts.join('、')}，已保留最新更改。`,
          'warning'
        )
      } else {
        updateStatus(`已撤销上次操作（${pendingUndo.description}），恢复 ${restoredParts.join('与 ') || '0 条记录'}。`, 'success')
      }
    } catch (error) {
      console.warn(`[Curator] 撤销操作（${pendingUndo.description}）失败：`, error)
      if (!mountedRef.current) return
      updateStatus(formatErrorReason(error, '撤销标签操作失败，请稍后重试。'), 'error')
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
          <dd className={SUMMARY_VALUE_CLASS}><RollingNumber text={inventory.length} /></dd>
        </div>
        <div className={SUMMARY_CELL_CLASS}>
          <dt className={SUMMARY_LABEL_CLASS}>已标注书签数</dt>
          <dd className={SUMMARY_VALUE_CLASS}><RollingNumber text={taggedBookmarkCount} /></dd>
        </div>
        <div className={SUMMARY_CELL_CLASS}>
          <dt className={SUMMARY_LABEL_CLASS}>手动标签种类</dt>
          <dd className={SUMMARY_VALUE_CLASS}><RollingNumber text={manualTagTypeCount} /></dd>
        </div>
        <div className={SUMMARY_CELL_CLASS}>
          <dt className={SUMMARY_LABEL_CLASS}>AI 标签 / 主题</dt>
          <dd className={SUMMARY_VALUE_CLASS}><RollingNumber text={aiTagTypeCount} /></dd>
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
            className={searchQuery ? '!pl-3 !pr-8' : CONTROL_SM_PX_CLASS}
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
              className="!px-3"
            >
              <Icon name="RotateCcw" size={14} aria-hidden="true" />
              <StableLabel text={busyAction === 'undoing' ? '正在撤销…' : '撤销上次操作'} reserve={['正在撤销…', '撤销上次操作']} />
            </Button>
          ) : null}
          <Button
            size="sm"
            type="button"
            variant="secondary"
            disabled={isBusy}
            onClick={() => void loadInventory()}
            className="!px-3"
          >
            <StableLabel
              leadingIcon={<Icon name="RefreshCw" size={14} aria-hidden="true" />}
              text={loading ? '刷新中…' : '刷新'}
              reserve={['刷新中…', '刷新']}
            />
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
        <div className="mt-4">
          <OptionEmptyState
            className="[&>div]:gap-2 [&_button]:!px-3"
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
        <section className={TAG_LIST_SECTION_CLASS} aria-labelledby="tag-manager-list-title">
          <div className={TAG_LIST_HEADER_CLASS}>
            <div className="flex min-w-0 items-center gap-3">
              <Icon name="Tag" size={16} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
              <div className="min-w-0">
                <h2 id="tag-manager-list-title" className="m-0 text-sm font-semibold text-ds-text-primary">
                  标签清单
                </h2>
                <p className="m-0 mt-1 text-xs text-ds-text-muted">
                  点击标签名可在书签管理中筛选对应书签
                </p>
              </div>
            </div>
            <Badge tone="neutral" className="tabular-nums !py-1">
              {filteredInventory.length === inventory.length
                ? `${inventory.length} 个标签`
                : `${filteredInventory.length} / ${inventory.length} 个`}
            </Badge>
          </div>

          {loading && inventory.length === 0 ? (
            <SkeletonList
              variant="rows"
              rows={5}
              label="正在加载标签清单…"
              className="p-4"
            />
          ) : visibleEntries.length === 0 ? (
            <div className="px-4 py-6 text-xs text-ds-text-secondary">
              未找到包含「{searchQuery.trim()}」的标签。
            </div>
          ) : (
            <>
            <ul ref={scrollAreaRef} className="ds-scrollbar m-0 flex max-h-[460px] list-none flex-col overflow-y-auto p-0 [scrollbar-gutter:stable]">
              {visibleEntries.map((entry) => {
                const item = entry.item
                const isCurrentRowActive = !entry.exiting && activeAction?.tag === item.tag
                const currentMode = isCurrentRowActive ? activeAction.mode : null
                const mergeState =
                  currentMode === 'merge'
                    ? resolveTagMergeCandidateState(draftTargetTag, item.tag, inventory)
                    : null

                return (
                  <li key={entry.key} className="list-none">
                    <div
                      ref={entry.ref}
                      className="t-list-exit"
                      data-exiting={entry.exiting ? 'true' : 'false'}
                      inert={entry.exiting || undefined}
                      aria-hidden={entry.exiting || undefined}
                    >
                      <div className="t-list-exit-inner">
                        <div className={`${TAG_LIST_ROW_CLASS} border-b border-ds-border-subtle`}>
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
                        <Badge tone="neutral" className="tabular-nums !py-1">
                          {item.totalCount > 0 ? `${item.totalCount} 条` : '0 条书签'}
                        </Badge>
                        <Badge tone="neutral" className="tabular-nums text-ds-text-muted !py-1">
                          {formatSourceBreakdown(item)}
                        </Badge>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-2">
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
                          className="!px-3"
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
                          className="!px-3"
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
                          className="!px-3"
                        >
                          <Icon name="Trash2" size={12} aria-hidden="true" />
                          <span>删除</span>
                        </Button>
                      </div>
                    </div>

                    {currentMode === 'rename' ? (
                      <div key="rename" className={`${INLINE_EDITOR_CLASS} tag-inline-editor-enter`}>
                        <Input
                          size="sm"
                          value={draftTargetTag}
                          disabled={isBusy}
                          placeholder="输入新标签名..."
                          aria-label={`将标签 ${item.tag} 重命名为`}
                          className={`min-w-[180px] flex-1 ${CONTROL_SM_PX_CLASS}`}
                          autoFocus
                          onChange={(event) => setDraftTargetTag(event.target.value)}
                          onKeyDown={(event) => {
                            if (isBusy || isImeComposingKeyEvent(event)) return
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
                          className={CONTROL_SM_PX_CLASS}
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
                          className={CONTROL_SM_PX_CLASS}
                          disabled={isBusy}
                          onClick={cancelRowAction}
                        >
                          取消
                        </Button>
                      </div>
                    ) : null}

                    {currentMode === 'merge' && mergeState ? (
                      <div key="merge" className={`${INLINE_EDITOR_CLASS} tag-inline-editor-enter flex-col items-stretch`}>
                        <div className="flex flex-wrap items-center gap-2">
                          <Input
                            size="sm"
                            value={draftTargetTag}
                            disabled={isBusy}
                            placeholder="输入或选择要合并到的目标标签..."
                            aria-label={`将标签 ${item.tag} 合并到`}
                            className={`min-w-[200px] flex-1 ${CONTROL_SM_PX_CLASS}`}
                            autoFocus
                            onChange={(event) => setDraftTargetTag(event.target.value)}
                            onKeyDown={(event) => {
                              if (isBusy || isImeComposingKeyEvent(event)) return
                              if (event.key === 'Enter') {
                                event.preventDefault()
                                void handleConfirmMerge(item)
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
                            className={CONTROL_SM_PX_CLASS}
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
                            className={CONTROL_SM_PX_CLASS}
                            disabled={isBusy}
                            onClick={cancelRowAction}
                          >
                            取消
                          </Button>
                        </div>

                        <div
                          className="flex h-8 w-full min-w-0 flex-nowrap items-center gap-2 overflow-x-auto overflow-y-hidden whitespace-nowrap text-xs text-ds-text-muted [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                          role="group"
                          aria-label="候选目标标签"
                        >
                          {mergeState.kind === 'candidates' ? (
                            <>
                              <span className="shrink-0 leading-none">
                                {mergeState.normalizedQueryLower ? '匹配标签：' : '快捷选择：'}
                              </span>
                              {mergeState.candidates.map((targetItem) => {
                                const isSelected = targetItem === mergeState.exactExistingTarget
                                return (
                                  <button
                                    key={targetItem.tag}
                                    type="button"
                                    disabled={isBusy}
                                    aria-pressed={isSelected}
                                    className={`${SUGGESTION_CHIP_BASE_CLASS} ${isSelected ? SUGGESTION_CHIP_ACTIVE_CLASS : SUGGESTION_CHIP_IDLE_CLASS}`}
                                    onClick={() => {
                                      if (!mutatingRef.current) setDraftTargetTag(targetItem.tag)
                                    }}
                                  >
                                    {isSelected ? (
                                      <Icon name="Check" size={12} className="shrink-0" aria-hidden="true" />
                                    ) : null}
                                    <span>{targetItem.tag}</span>
                                    <span
                                      className={`tabular-nums ${isSelected ? 'text-ds-accent-text' : 'text-ds-text-muted'}`}
                                    >
                                      {targetItem.totalCount}
                                    </span>
                                  </button>
                                )
                              })}
                            </>
                          ) : mergeState.kind === 'invalid' ? (
                            <span className="truncate leading-none text-ds-danger-text">
                              {mergeState.message}
                            </span>
                          ) : mergeState.kind === 'same-source' ? (
                            <span className="truncate leading-none text-ds-warning-text">
                              {mergeState.message}
                            </span>
                          ) : mergeState.kind === 'new-tag' ? (
                            <span className="truncate leading-none text-ds-accent-text">
                              {mergeState.message}
                            </span>
                          ) : (
                            <span className="truncate leading-none">{mergeState.message}</span>
                          )}
                        </div>
                      </div>
                    ) : null}

                    {currentMode === 'delete' ? (
                      <div key="delete" className={`${INLINE_EDITOR_CLASS} tag-inline-editor-enter justify-between`}>
                        <span className="text-xs text-ds-danger-text">
                          {item.totalCount > 0
                            ? item.ruleCount > 0
                              ? `确认从 ${item.totalCount} 条书签与 ${item.ruleCount} 条自动归类规则中移除「${item.tag}」？（保留书签笔记与其他标签）`
                              : `确认从 ${item.totalCount} 条书签中移除「${item.tag}」？（保留书签笔记与其他标签）`
                            : `确认从 ${item.ruleCount} 条自动归类规则中移除「${item.tag}」？（仅含该标签的纯打标规则将被同步清理）`}
                        </span>
                        <div className="flex shrink-0 items-center gap-2">
                          <Button
                            size="sm"
                            type="button"
                            variant="danger"
                            disabled={isBusy}
                            onClick={() => void handleConfirmDelete(item)}
                            className="!px-3"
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
                            className="!px-3"
                          >
                            取消
                          </Button>
                        </div>
                      </div>
                    ) : null}
                        </div>
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
            {filteredInventory.length > visibleLimit ? (
              <div className="flex items-center justify-center border-t border-ds-border-subtle px-4 py-3">
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => setVisibleLimit((current) => current + 100)}
                  className="!px-3"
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

export function TagManagerSectionPanel({ hidden }: { hidden: boolean }) {
  return (
    <section id="tags" className={OPTION_PANEL_CLASS} aria-labelledby="tags-title" hidden={hidden}>
      <OptionPanelHeader titleId="tags-title" title="标签管理" />
      <div id="insights-tags-panel" className="flow-root outline-none">
        <TagManagerPanel active={!hidden} />
      </div>
    </section>
  )
}
