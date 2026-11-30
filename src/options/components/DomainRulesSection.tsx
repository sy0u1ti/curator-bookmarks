import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent
} from 'react'
import { withSuppressedAutoBookmarkMutations } from '../../shared/auto-mutation-suppression.js'
import { computeAutoBackupTagFingerprint } from '../../shared/auto-backup-index.js'
import { stageAutoBackupBeforeDangerousOperation, type StagedAutoBackupHandle } from '../../shared/backup.js'
import {
  addManualTagsToBookmarksDetailed,
  BOOKMARK_TAG_TAGS_LIMIT,
  getEffectiveBookmarkTags,
  loadBookmarkTagIndexReadOnly,
  normalizeBookmarkTags,
  restoreManualTagsSnapshot,
  type BookmarkTagMutationUndoEntry,
  type BookmarkTagTargetInput
} from '../../shared/bookmark-tags.js'
import { extractBookmarkData } from '../../shared/bookmark-tree.js'
import {
  createBookmark,
  getBookmarkTree,
  moveBookmark
} from '../../shared/bookmarks-api.js'
import { removeEmptyBookmarkFolderIfUnused } from '../../shared/domain-organizer.js'
import { extractErrorMessage } from '../../shared/error-utils.js'
import {
  areAllRoutingRulesEqual,
  areEnabledRoutingRulesEqual,
  BOOKMARK_ROUTING_RULES_STORAGE_KEY,
  createBookmarkRoutingRule,
  loadBookmarkRoutingRules,
  mutateBookmarkRoutingRules,
  normalizeBookmarkRoutingRules,
  planBookmarkRoutingMatches,
  readTagGovernanceEpoch,
  withTagGovernanceLock,
  type BookmarkRoutingRule,
  type RoutingRuleField,
  type RoutingRuleMatch,
  type RoutingRuleOperator
} from '../../shared/domain-rules.js'
import { Badge } from '../../ui/base/Badge'
import { Button } from '../../ui/base/Button'
import { Checkbox } from '../../ui/base/Checkbox'
import { Input } from '../../ui/base/Input'
import { Select, type SelectOption } from '../../ui/base/Select'
import { ToggleGroup } from '../../ui/base/ToggleGroup'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { SwitchControl } from '../../ui/base/Switch'
import { Icon } from '../../ui/icons/Icon'
import {
  buildEffectiveTagsByBookmarkId,
  collectPendingInboxBookmarkIds,
  ensureRoutingFolderPath,
  filterRoutingMatchesForTagCap,
  loadPowerToolboxLibrarySnapshot,
  parseRuleTagsInput,
  reorderRoutingRules,
  resolveRulesForPlanning,
  resolveRuleTargetFolder,
  ROUTING_RULE_PRESETS,
  subscribeToBookmarkLibraryChanges,
  type RoutingRulePreset,
  deriveRoutingRuleNamePlaceholder
} from '../sections/power-toolbox.js'
import {
  OPTION_PANEL_CLASS
} from './option-layout-classes.js'
import { OptionEmptyState } from './OptionEmptyState.js'
import { OptionPanelHeader } from './OptionPanelHeader.js'
import {
  OptionsSegmentedTabs,
  OptionsSubPanelLoading,
  type OptionsSegmentedTabItem
} from './OptionsSegmentedTabs.js'

const LazyDomainOrganizerPanel = lazy(() =>
  import('./DomainOrganizerPanel.js').then((module) => ({ default: module.DomainOrganizerPanel }))
)
import {
  navigateToOptionsSectionHash,
  readOptionsSectionAnchor,
  readOptionsSectionKey,
  subscribeToOptionsSectionChanges
} from '../options-section-store.js'

type StatusTone = 'neutral' | 'success' | 'warning' | 'error'
type RulesSectionTab = 'rules' | 'batch'
const RULES_TAB_ITEMS: readonly OptionsSegmentedTabItem<RulesSectionTab>[] = [
  {
    value: 'rules',
    label: '自动归类规则',
    tabId: 'rules-tab-rules',
    panelId: 'rules-rules-panel'
  },
  {
    value: 'batch',
    label: '按域名批量整理',
    tabId: 'rules-tab-batch',
    panelId: 'rules-batch-panel'
  }
]

interface PreviewMatchItem extends RoutingRuleMatch {
  folderWillBeCreated: boolean
  originalParentId: string
  originalIndex: number
}

interface PreviewSnapshot {
  matches: PreviewMatchItem[]
  scannedCount: number
  inboxCount: number
  onlyInbox: boolean
  enabledRulesSnapshot: BookmarkRoutingRule[]
}

interface MovedBookmarkUndoEntry {
  bookmarkId: string
  parentId: string
  index: number
}

interface RoutingUndoSnapshot {
  movedEntries: MovedBookmarkUndoEntry[]
  tagUndoEntries: BookmarkTagMutationUndoEntry[]
  createdFolderIds: string[]
}

export interface DomainRulesSectionProps {
  active?: boolean
}

const FIELD_OPTIONS: SelectOption[] = [
  { value: 'domain', label: '域名' },
  { value: 'url', label: '网址' },
  { value: 'title', label: '标题' }
]

const OPERATOR_OPTIONS: SelectOption[] = [
  { value: 'contains', label: '包含' },
  { value: 'equals', label: '等于' },
  { value: 'startsWith', label: '前缀匹配' },
  { value: 'endsWith', label: '后缀匹配' }
]

const FIELD_LABEL_MAP: Record<RoutingRuleField, string> = {
  domain: '域名',
  url: '网址',
  title: '标题'
}

const OPERATOR_LABEL_MAP: Record<RoutingRuleOperator, string> = {
  contains: '包含',
  equals: '等于',
  startsWith: '前缀',
  endsWith: '后缀'
}

const PREVIEW_PAGE_SIZE = 100
const ROUTING_APPLY_CHUNK_SIZE = 50

const RULES_TOOL_PANEL_CLASS =
  'options-interactive-surface curator-motion-surface mt-6 rounded-ds-lg border border-ds-border-subtle bg-ds-surface-1 p-6 shadow-none max-[760px]:p-4'
const RULES_LIST_SECTION_CLASS =
  'options-interactive-surface curator-motion-surface mt-6 overflow-hidden rounded-ds-lg border border-ds-border-subtle bg-ds-surface-1 shadow-none'
const RULES_LIST_HEADER_CLASS =
  'flex min-w-0 flex-wrap items-center justify-between gap-3 border-b border-ds-border-subtle px-6 py-4 max-[760px]:flex-col max-[760px]:items-start max-[760px]:px-4'
const RULES_LIST_ROW_CLASS =
  'min-w-0 bg-transparent px-6 py-4 transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-hover/65 max-[760px]:px-4'
const SUMMARY_GRID_CLASS =
  'options-interactive-surface m-0 mt-6 grid grid-cols-3 gap-px overflow-hidden rounded-ds-lg border border-ds-border-subtle bg-ds-border-subtle max-[600px]:grid-cols-1'
const SUMMARY_CELL_CLASS = 'grid content-center gap-2 bg-ds-surface-1 px-4 py-4'
const SUMMARY_LABEL_CLASS = 'block text-xs font-medium leading-4 text-ds-text-muted'
const SUMMARY_VALUE_CLASS =
  'm-0 text-2xl font-semibold leading-none tracking-[-0.03em] text-ds-text-primary tabular-nums'
const FORM_GRID_CLASS =
  'mt-4 grid grid-cols-2 gap-3 max-[760px]:grid-cols-1'
const FIELD_LABEL_CLASS =
  'mb-2 block text-xs font-medium leading-4 text-ds-text-secondary'
const PRESET_CHIP_CLASS = [
  'inline-flex items-center gap-2 rounded-full border border-ds-border-subtle bg-ds-surface-2/80 px-3 py-1 text-xs text-ds-text-secondary shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]',
  'transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border-hover hover:bg-ds-surface-3 hover:text-ds-text-primary',
  'focus-visible:outline-none focus-visible:border-ds-focus focus-visible:shadow-ds-focus disabled:pointer-events-none disabled:opacity-50'
].join(' ')
const STATUS_CLASS =
  'm-0 mt-3 text-xs leading-[1.5] text-ds-text-secondary tabular-nums [overflow-wrap:anywhere]'

const RESTING_STATUS_RESERVE = ['先预览匹配结果，确认后再批量移动与补充标签。'] as const

function isSameRuleDefinition(
  rule: BookmarkRoutingRule,
  candidate: Pick<
    RoutingRulePreset,
    'field' | 'operator' | 'pattern' | 'targetFolderPath' | 'addTags'
  >
): boolean {
  return (
    rule.field === candidate.field &&
    rule.operator === candidate.operator &&
    rule.pattern.trim().toLowerCase() === candidate.pattern.trim().toLowerCase() &&
    rule.targetFolderPath.trim().toLowerCase() === candidate.targetFolderPath.trim().toLowerCase()
  )
}

function buildBookmarkTreeUndoIndex(roots: readonly chrome.bookmarks.BookmarkTreeNode[]): {
  nodeById: Map<string, chrome.bookmarks.BookmarkTreeNode>
  childCountByParentId: Map<string, number>
} {
  const nodeById = new Map<string, chrome.bookmarks.BookmarkTreeNode>()
  const childCountByParentId = new Map<string, number>()
  const pendingNodes = [...roots]

  while (pendingNodes.length > 0) {
    const currentNode = pendingNodes.pop()
    if (!currentNode) {
      continue
    }
    const nodeId = String(currentNode.id || '').trim()
    if (nodeId) {
      nodeById.set(nodeId, currentNode)
    }
    if (typeof currentNode.url !== 'string') {
      const children = Array.isArray(currentNode.children) ? currentNode.children : []
      if (nodeId) {
        childCountByParentId.set(nodeId, children.length)
      }
      if (children.length > 0) {
        pendingNodes.push(...children)
      }
    }
  }

  return { nodeById, childCountByParentId }
}

export function DomainRulesSection({ active = true }: DomainRulesSectionProps = {}) {
  const initialAnchor = readOptionsSectionKey() === 'rules' ? readOptionsSectionAnchor() : ''
  const [activeTab, setActiveTab] = useState<RulesSectionTab>(() =>
    initialAnchor === 'batch' ? 'batch' : 'rules'
  )
  const [hasVisitedBatch, setHasVisitedBatch] = useState<boolean>(() => initialAnchor === 'batch')
  const [rules, setRules] = useState<BookmarkRoutingRule[]>([])
  const [loadingRules, setLoadingRules] = useState(true)
  const [savingRules, setSavingRules] = useState(false)
  const [busyAction, setBusyAction] = useState<'idle' | 'preview' | 'apply' | 'undo'>('idle')
  const [applyStopping, setApplyStopping] = useState(false)

  const [ruleName, setRuleName] = useState('')
  const [field, setField] = useState<RoutingRuleField>('domain')
  const [operator, setOperator] = useState<RoutingRuleOperator>('contains')
  const [pattern, setPattern] = useState('')
  const [targetFolderPath, setTargetFolderPath] = useState('')
  const [tagsInput, setTagsInput] = useState('')
  const [onlyInbox, setOnlyInbox] = useState(false)

  const [previewSnapshot, setPreviewSnapshot] = useState<PreviewSnapshot | null>(null)
  const [visibleLimit, setVisibleLimit] = useState(PREVIEW_PAGE_SIZE)
  const [lastAppliedUndo, setLastAppliedUndo] = useState<RoutingUndoSnapshot | null>(null)
  const [statusMessage, setStatusMessage] = useState('')
  const [statusTone, setStatusTone] = useState<StatusTone>('neutral')
  const mutatingRef = useRef(false)
  const mountedRef = useRef(true)
  const stopRequestedRef = useRef(false)
  const loadRulesVersionRef = useRef(0)
  const previewVersionRef = useRef(0)
  const previewSnapshotRef = useRef<PreviewSnapshot | null>(null)

  useEffect(() => {
    const syncTabFromHash = () => {
      if (readOptionsSectionKey() !== 'rules') {
        return
      }
      const anchor = readOptionsSectionAnchor()
      if (anchor === 'batch') {
        setActiveTab('batch')
        setHasVisitedBatch(true)
      } else if (!anchor || anchor === 'rules') {
        setActiveTab('rules')
      }
    }
    const unsubscribe = subscribeToOptionsSectionChanges(syncTabFromHash)
    window.addEventListener('popstate', syncTabFromHash)
    window.addEventListener('hashchange', syncTabFromHash)
    return () => {
      unsubscribe()
      window.removeEventListener('popstate', syncTabFromHash)
      window.removeEventListener('hashchange', syncTabFromHash)
    }
  }, [])

  const handleSelectTab = useCallback((nextTab: RulesSectionTab) => {
    setActiveTab(nextTab)
    if (nextTab === 'batch') {
      setHasVisitedBatch(true)
    }
    navigateToOptionsSectionHash(nextTab === 'batch' ? '#rules:batch' : '#rules', {
      revealTarget: false
    })
  }, [])

  const updatePreviewSnapshot = useCallback((nextSnapshot: PreviewSnapshot | null) => {
    previewSnapshotRef.current = nextSnapshot
    setPreviewSnapshot(nextSnapshot)
    setVisibleLimit(PREVIEW_PAGE_SIZE)
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      stopRequestedRef.current = true
      loadRulesVersionRef.current += 1
      previewVersionRef.current += 1
    }
  }, [])

  const loadRules = useCallback(async () => {
    const currentLoadVersion = ++loadRulesVersionRef.current
    previewVersionRef.current += 1
    setLoadingRules(true)
    try {
      const loaded = await loadBookmarkRoutingRules()
      if (!mountedRef.current || currentLoadVersion !== loadRulesVersionRef.current) {
        return
      }
      setRules(loaded)
      updatePreviewSnapshot(null)
    } catch (error) {
      console.warn('[Curator] 读取自动归类规则失败', error)
      if (!mountedRef.current || currentLoadVersion !== loadRulesVersionRef.current) {
        return
      }
      setStatusMessage(extractErrorMessage(error, '读取自动归类规则失败。'))
      setStatusTone('error')
    } finally {
      if (mountedRef.current && currentLoadVersion === loadRulesVersionRef.current) {
        setLoadingRules(false)
      }
    }
  }, [updatePreviewSnapshot])

  useEffect(() => {
    void loadRules()
  }, [loadRules])

  useEffect(() => {
    const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome
    const storageOnChanged = chromeApi?.storage?.onChanged
    const handleStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (
        !mountedRef.current ||
        areaName !== 'local' ||
        !(BOOKMARK_ROUTING_RULES_STORAGE_KEY in changes)
      ) {
        return
      }
      const nextRules = normalizeBookmarkRoutingRules(
        changes[BOOKMARK_ROUTING_RULES_STORAGE_KEY]?.newValue
      )
      loadRulesVersionRef.current += 1
      previewVersionRef.current += 1
      setRules(nextRules)
      setLoadingRules(false)
      updatePreviewSnapshot(null)
    }

    storageOnChanged?.addListener(handleStorageChange)
    return () => {
      storageOnChanged?.removeListener(handleStorageChange)
    }
  }, [updatePreviewSnapshot])

  useEffect(() => {
    return subscribeToBookmarkLibraryChanges(() => {
      if (!mountedRef.current || mutatingRef.current) {
        return
      }
      previewVersionRef.current += 1
      if (previewSnapshotRef.current) {
        updatePreviewSnapshot(null)
        setStatusMessage('书签库已变更，请重新点击“预览匹配”后再执行。')
        setStatusTone('neutral')
      }
    })
  }, [updatePreviewSnapshot])

  const enabledRuleCount = useMemo(
    () => rules.filter((rule) => rule.enabled).length,
    [rules]
  )

  const isBusy = loadingRules || savingRules || busyAction !== 'idle'

  const mutateRules = async (
    updater: (currentRules: BookmarkRoutingRule[]) => {
      nextRules: BookmarkRoutingRule[]
      statusMessage: string
      statusTone?: StatusTone
      applied?: boolean
    }
  ): Promise<boolean> => {
    setSavingRules(true)
    previewVersionRef.current += 1
    let outcome: { statusMessage: string; statusTone: StatusTone; applied: boolean } = {
      statusMessage: '',
      statusTone: 'success',
      applied: true
    }
    try {
      const saved = await mutateBookmarkRoutingRules((currentRules) => {
        const planned = updater(currentRules)
        outcome = {
          statusMessage: planned.statusMessage,
          statusTone: planned.statusTone ?? 'success',
          applied: planned.applied ?? true
        }
        return planned.nextRules
      })
      if (!mountedRef.current) {
        return false
      }
      loadRulesVersionRef.current += 1
      previewVersionRef.current += 1
      setRules(saved)
      updatePreviewSnapshot(null)
      if (outcome.statusMessage) {
        setStatusMessage(outcome.statusMessage)
        setStatusTone(outcome.statusTone)
      }
      return outcome.applied
    } catch (error) {
      console.warn('[Curator] 保存自动归类规则失败', error)
      if (!mountedRef.current) {
        return false
      }
      setStatusMessage(extractErrorMessage(error, '保存规则失败，请稍后重试。'))
      setStatusTone('error')
      return false
    } finally {
      if (mountedRef.current) {
        setSavingRules(false)
      }
    }
  }

  const handleCreateRule = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (isBusy) {
      return
    }

    const trimmedPattern = pattern.trim()
    const trimmedFolder = targetFolderPath.trim()
    const parsedTags = parseRuleTagsInput(tagsInput)

    if (!trimmedPattern) {
      setStatusMessage('请先填写匹配关键词或域名。')
      setStatusTone('warning')
      return
    }
    if (!trimmedFolder && parsedTags.length === 0) {
      setStatusMessage('请至少填写目标文件夹路径或自动标签中的一项。')
      setStatusTone('warning')
      return
    }

    try {
      const createdRule = createBookmarkRoutingRule({
        enabled: true,
        name: ruleName.trim() || trimmedPattern,
        field,
        operator,
        pattern: trimmedPattern,
        targetFolderPath: trimmedFolder,
        addTags: parsedTags
      })

      const saved = await mutateRules((currentRules) => ({
        nextRules: [createdRule, ...currentRules],
        statusMessage: `已添加规则「${createdRule.name}」。`
      }))
      if (saved && mountedRef.current) {
        setRuleName('')
        setPattern('')
        setTargetFolderPath('')
        setTagsInput('')
      }
    } catch (error) {
      console.warn('[Curator] 创建自动归类规则失败', error)
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(extractErrorMessage(error, '创建规则失败，请检查输入。'))
      setStatusTone('error')
    }
  }

  const handleApplyPreset = async (preset: RoutingRulePreset) => {
    if (isBusy) {
      return
    }

    const createdRule = createBookmarkRoutingRule({
      enabled: true,
      name: preset.name,
      field: preset.field,
      operator: preset.operator,
      pattern: preset.pattern,
      targetFolderPath: preset.targetFolderPath,
      addTags: preset.addTags
    })
    await mutateRules((currentRules) => {
      if (currentRules.some((existing) => isSameRuleDefinition(existing, preset))) {
        return {
          nextRules: currentRules,
          statusMessage: `预设规则「${preset.name}」已存在于规则列表中。`,
          statusTone: 'neutral',
          applied: false
        }
      }
      return {
        nextRules: [createdRule, ...currentRules],
        statusMessage: `已添加预设规则「${preset.name}」。`
      }
    })
  }

  const handleToggleRule = async (ruleId: string, enabled: boolean) => {
    if (isBusy) {
      return
    }
    await mutateRules((currentRules) => {
      const targetRule = currentRules.find((rule) => rule.id === ruleId)
      if (!targetRule) {
        return {
          nextRules: currentRules,
          statusMessage: '该规则已不存在，规则列表已同步更新。',
          statusTone: 'neutral',
          applied: false
        }
      }
      return {
        nextRules: currentRules.map((rule) =>
          rule.id === ruleId ? { ...rule, enabled } : rule
        ),
        statusMessage: `${enabled ? '已启用' : '已停用'}规则「${targetRule.name || '未命名规则'}」。`
      }
    })
  }

  const handleDeleteRule = async (ruleId: string) => {
    if (isBusy) {
      return
    }
    await mutateRules((currentRules) => {
      const targetRule = currentRules.find((rule) => rule.id === ruleId)
      if (!targetRule) {
        return {
          nextRules: currentRules,
          statusMessage: '该规则已不存在，规则列表已同步更新。',
          statusTone: 'neutral',
          applied: false
        }
      }
      return {
        nextRules: currentRules.filter((rule) => rule.id !== ruleId),
        statusMessage: `已删除规则「${targetRule.name || '未命名规则'}」。`
      }
    })
  }

  const handleMoveRule = async (ruleId: string, direction: 'up' | 'down') => {
    if (isBusy) {
      return
    }
    await mutateRules((currentRules) => {
      const reordered = reorderRoutingRules(currentRules, ruleId, direction)
      const changed = reordered.some((rule, index) => rule.id !== currentRules[index]?.id)
      if (!changed) {
        return {
          nextRules: currentRules,
          statusMessage: '',
          statusTone: 'neutral',
          applied: false
        }
      }
      const targetRule = currentRules.find((rule) => rule.id === ruleId)
      return {
        nextRules: reordered,
        statusMessage: `已调整规则「${targetRule?.name || '未命名规则'}」的匹配优先级。`
      }
    })
  }

  const computeLivePreview = useCallback(
    async (activeRules: readonly BookmarkRoutingRule[], scopeOnlyInbox: boolean) => {
      const snapshot = await loadPowerToolboxLibrarySnapshot({ includeInbox: true })
      const { bookmarks, folders, bookmarkMap } = snapshot.extracted
      const inboxIds = collectPendingInboxBookmarkIds(
        bookmarks,
        folders,
        snapshot.inboxState,
        snapshot.inboxSettings
      )

      const scopedBookmarks = scopeOnlyInbox
        ? bookmarks.filter((bookmark) => inboxIds.has(bookmark.id))
        : bookmarks

      const existingTagsByBookmarkId = buildEffectiveTagsByBookmarkId(snapshot.tagIndex)
      const resolvedRules = resolveRulesForPlanning(activeRules, folders)
      const rawMatches = planBookmarkRoutingMatches(
        resolvedRules,
        scopedBookmarks,
        existingTagsByBookmarkId
      )
      const plannedMatches = filterRoutingMatchesForTagCap(
        rawMatches,
        existingTagsByBookmarkId
      )

      const targetFolderCache = new Map<string, ReturnType<typeof resolveRuleTargetFolder>>()
      const annotatedMatches: PreviewMatchItem[] = plannedMatches.map((match) => {
        let folderInfo: ReturnType<typeof resolveRuleTargetFolder> | null = null
        if (match.needsMove) {
          if (targetFolderCache.has(match.targetFolderPath)) {
            folderInfo = targetFolderCache.get(match.targetFolderPath) ?? null
          } else {
            folderInfo = resolveRuleTargetFolder(match.targetFolderPath, folders)
            targetFolderCache.set(match.targetFolderPath, folderInfo)
          }
        }
        const sourceBookmark = bookmarkMap.get(match.bookmarkId)
        return {
          ...match,
          folderWillBeCreated: Boolean(match.needsMove && folderInfo && !folderInfo.existingFolder),
          originalParentId: String(sourceBookmark?.parentId || ''),
          originalIndex: typeof sourceBookmark?.index === 'number' ? sourceBookmark.index : 0
        }
      })

      return {
        snapshot,
        preview: {
          matches: annotatedMatches,
          scannedCount: scopedBookmarks.length,
          inboxCount: inboxIds.size,
          onlyInbox: scopeOnlyInbox,
          enabledRulesSnapshot: normalizeBookmarkRoutingRules(activeRules).filter((rule) => rule.enabled)
        } satisfies PreviewSnapshot
      }
    },
    []
  )

  const handlePreviewMatches = async () => {
    if (isBusy) {
      return
    }
    if (enabledRuleCount === 0) {
      setStatusMessage('当前没有已启用的规则，请先添加或启用至少一条规则。')
      setStatusTone('warning')
      return
    }

    const currentPreviewVersion = ++previewVersionRef.current
    setBusyAction('preview')
    setStatusMessage('正在按当前启用规则扫描书签库…')
    setStatusTone('neutral')

    try {
      const liveRules = await withTagGovernanceLock(() => loadBookmarkRoutingRules())
      if (!mountedRef.current || currentPreviewVersion !== previewVersionRef.current) return
      setRules(liveRules)
      if (!liveRules.some((rule) => rule.enabled)) {
        updatePreviewSnapshot(null)
        setStatusMessage('当前没有已启用的规则，请先添加或启用至少一条规则。')
        setStatusTone('warning')
        return
      }
      const { preview } = await computeLivePreview(liveRules, onlyInbox)
      if (!mountedRef.current || currentPreviewVersion !== previewVersionRef.current) {
        return
      }
      updatePreviewSnapshot(preview)
      if (preview.matches.length === 0) {
        setStatusMessage(
          `已扫描 ${preview.scannedCount} 条${preview.onlyInbox ? '待整理' : ''}书签，当前没有需要移动或补充标签的匹配项。`
        )
        setStatusTone('neutral')
      } else {
        const moveCount = preview.matches.filter((item) => item.needsMove).length
        const tagCount = preview.matches.filter((item) => item.needsTags).length
        setStatusMessage(
          `预览完成：命中 ${preview.matches.length} 条书签（待移动 ${moveCount} 条，待补充标签 ${tagCount} 条）。`
        )
        setStatusTone('success')
      }
    } catch (error) {
      console.warn('[Curator] 预览自动归类匹配失败', error)
      if (!mountedRef.current || currentPreviewVersion !== previewVersionRef.current) {
        return
      }
      setStatusMessage(extractErrorMessage(error, '预览匹配失败，请稍后重试。'))
      setStatusTone('error')
    } finally {
      if (mountedRef.current) {
        setBusyAction((currentAction) => (currentAction === 'preview' ? 'idle' : currentAction))
      }
    }
  }

  const handleStopRouting = () => {
    if (busyAction !== 'apply' || stopRequestedRef.current) {
      return
    }
    stopRequestedRef.current = true
    setApplyStopping(true)
    setStatusMessage('正在停止当前批量归类…')
    setStatusTone('neutral')
  }

  const handleExecuteRouting = async () => {
    if (isBusy) {
      return
    }
    if (enabledRuleCount === 0) {
      setStatusMessage('当前没有已启用的规则，请先添加或启用至少一条规则。')
      setStatusTone('warning')
      return
    }
    if (!previewSnapshot || previewSnapshot.matches.length === 0) {
      setStatusMessage('请先点击“预览匹配”，确认有可执行项后再执行批量归类。')
      setStatusTone('warning')
      return
    }

    const pendingMatches = previewSnapshot.matches
    const previewEnabledRules = previewSnapshot.enabledRulesSnapshot
    mutatingRef.current = true
    stopRequestedRef.current = false
    setApplyStopping(false)
    previewVersionRef.current += 1
    setBusyAction('apply')
    setStatusMessage(
      `正在创建自动备份并准备处理 ${pendingMatches.length.toLocaleString()} 条书签…`
    )
    setStatusTone('neutral')

    const movedUndoEntries: MovedBookmarkUndoEntry[] = []
    const tagUndoEntries: BookmarkTagMutationUndoEntry[] = []
    const createdFolderIds: string[] = []
    let movedCount = 0
    let createdFolderCount = 0
    let taggedCount = 0
    let truncatedTagCount = 0
    let skippedCount = 0
    let processedCount = 0
    let stoppedByUser = false
    let abortedByRuleChange = false
    const failedBookmarkIds = new Set<string>()
    let firstFailureReason = ''
    let stagedBackup: StagedAutoBackupHandle | null = null
    let backupWriteMarked = false
    let backupCommitted = false
    let firstBackupCommitError: string | null = null
    let backupMarkError: unknown = null

    const buildSummaryDetail = () => {
      const parts: string[] = []
      if (movedCount > 0) parts.push(`移动 ${movedCount} 条书签`)
      if (createdFolderCount > 0) parts.push(`新建 ${createdFolderCount} 个目录`)
      if (taggedCount > 0) parts.push(`为 ${taggedCount} 条书签补充标签`)
      if (truncatedTagCount > 0) parts.push(`${truncatedTagCount} 条因 12 标签上限被截断`)
      if (skippedCount > 0) parts.push(`已跳过 ${skippedCount} 条已变更或已删除的书签`)
      return parts.length > 0 ? parts.join('，') : '无需变更'
    }
    const hasActualWrites = () =>
      movedCount > 0 ||
      createdFolderCount > 0 ||
      taggedCount > 0 ||
      movedUndoEntries.length > 0 ||
      createdFolderIds.length > 0 ||
      tagUndoEntries.length > 0
    const ensureBackupWriteStarted = async () => {
      if (!stagedBackup || backupWriteMarked) return
      try {
        await stagedBackup.markWriteStarted()
        backupWriteMarked = true
      } catch (error) {
        backupMarkError = error
        throw error
      }
    }
    const ensureBackupCommittedOnce = async () => {
      if (!stagedBackup || backupCommitted) return
      try {
        await stagedBackup.commit()
        backupCommitted = true
        firstBackupCommitError = null
      } catch (commitError) {
        console.warn('[Curator] 批量归类自动恢复点提交失败', commitError)
        if (!firstBackupCommitError) {
          firstBackupCommitError = extractErrorMessage(commitError, '自动恢复点提交失败')
        }
      }
    }
    const settleStagedBackup = async (): Promise<string | null> => {
      const handle = stagedBackup
      stagedBackup = null
      if (!handle) return firstBackupCommitError
      if (backupCommitted) return null
      if (hasActualWrites()) {
        try {
          await handle.commit()
          backupCommitted = true
          return null
        } catch (commitError) {
          console.warn('[Curator] 批量归类自动恢复点提交失败', commitError)
          return firstBackupCommitError ?? extractErrorMessage(commitError, '自动恢复点提交失败')
        }
      }
      try {
        await handle.discard()
      } catch (discardError) {
        console.warn('[Curator] 回收未写入的批量归类暂存恢复点失败', discardError)
      }
      return null
    }
    const stageBatchBackup = () =>
      stageAutoBackupBeforeDangerousOperation({
        kind: 'batch-move',
        source: 'options',
        reason: `按自动归类规则整理 ${pendingMatches.length} 条书签`,
        targetBookmarkIds: pendingMatches.map((match) => match.bookmarkId),
        estimatedChangeCount: pendingMatches.length,
        promoteOnLiveMutation: false
      })

    try {
      // Gate 0: capture rules & governance epoch under lock so in-flight tag governance settles first.
      const gate0 = await withTagGovernanceLock(async () => ({
        rules: await loadBookmarkRoutingRules(),
        epoch: await readTagGovernanceEpoch()
      }))
      let preBackupAllRules = gate0.rules
      let preBackupEpoch = gate0.epoch
      if (!areEnabledRoutingRulesEqual(preBackupAllRules, previewEnabledRules)) {
        abortedByRuleChange = true
      } else if (stopRequestedRef.current || !mountedRef.current) {
        stoppedByUser = true
      } else {
        // Stage backup outside the governance lock so concurrent rule edits never deadlock.
        stagedBackup = await stageBatchBackup()

        const createdFolderIdSet = new Set<string>()
        const createTrackedFolder = async (details: { parentId: string; title: string }) => {
          await ensureBackupWriteStarted()
          const createdNode = await createBookmark(details)
          const createdId = String(createdNode.id ?? '').trim()
          if (createdId && !createdFolderIdSet.has(createdId)) {
            createdFolderIdSet.add(createdId)
            createdFolderIds.push(createdId)
          }
          await ensureBackupCommittedOnce()
          return createdNode
        }

        if (stopRequestedRef.current || !mountedRef.current) {
          stoppedByUser = true
        } else {
          const liveTree = await getBookmarkTree()
          if (stopRequestedRef.current || !mountedRef.current) {
            stoppedByUser = true
          } else {
            const extracted = extractBookmarkData(liveTree[0])
            const { nodeById } = buildBookmarkTreeUndoIndex(liveTree)
            const workingFolders = extracted.folders.map((folder) => ({ ...folder }))
            const folderIdCache = new Map<string, string>()

            if (mountedRef.current) {
              setStatusMessage(`正在批量归类 0 / ${pendingMatches.length.toLocaleString()}…`)
            }

            await withSuppressedAutoBookmarkMutations(
              async () => {
                for (
                  let chunkStart = 0;
                  chunkStart < pendingMatches.length;
                  chunkStart += ROUTING_APPLY_CHUNK_SIZE
                ) {
                  if (stopRequestedRef.current || !mountedRef.current) {
                    stoppedByUser = true
                    break
                  }

                  // Gate 1: detect enabled-rule drift, governance ABA epochs, or mid-stage tag drift.
                  let gate1Passed = false
                  for (let restageAttempt = 0; restageAttempt < 3; restageAttempt += 1) {
                    const gate1State = await withTagGovernanceLock(async () => {
                      const liveAllRules = await loadBookmarkRoutingRules()
                      const liveEpoch = await readTagGovernanceEpoch()
                      if (!areEnabledRoutingRulesEqual(liveAllRules, previewEnabledRules)) {
                        return { status: 'abort' as const, liveAllRules, liveEpoch }
                      }
                      if (chunkStart === 0) {
                        const governanceChanged =
                          liveEpoch !== preBackupEpoch || !areAllRoutingRulesEqual(liveAllRules, preBackupAllRules)
                        if (governanceChanged) {
                          return {
                            status: (restageAttempt < 2 ? 'restage' : 'abort') as 'restage' | 'abort',
                            liveAllRules,
                            liveEpoch
                          }
                        }
                        const baselineUpdatedAt = stagedBackup?.result.baselineTagUpdatedAt
                        const baselineFingerprint = stagedBackup?.result.baselineTagFingerprint
                        if (baselineUpdatedAt !== undefined || baselineFingerprint !== undefined) {
                          const liveTagIndex = await loadBookmarkTagIndexReadOnly()
                          const liveUpdatedAt = Number(liveTagIndex.updatedAt) || 0
                          const tagDrifted =
                            (baselineUpdatedAt !== undefined && baselineUpdatedAt !== liveUpdatedAt) ||
                            (baselineFingerprint !== undefined &&
                              baselineFingerprint !== computeAutoBackupTagFingerprint(liveTagIndex))
                          if (tagDrifted && restageAttempt < 2) {
                            return { status: 'restage' as const, liveAllRules, liveEpoch }
                          }
                        }
                      }
                      return { status: 'ok' as const, liveAllRules, liveEpoch }
                    })
                    if (gate1State.status === 'ok') {
                      gate1Passed = true
                      break
                    }
                    if (gate1State.status === 'abort') {
                      abortedByRuleChange = true
                      break
                    }
                    await settleStagedBackup()
                    backupWriteMarked = false
                    backupCommitted = false
                    firstBackupCommitError = null
                    backupMarkError = null
                    preBackupAllRules = gate1State.liveAllRules
                    preBackupEpoch = gate1State.liveEpoch
                    if (stopRequestedRef.current || !mountedRef.current) {
                      stoppedByUser = true
                      break
                    }
                    stagedBackup = await stageBatchBackup()
                  }
                  if (!gate1Passed) {
                    break
                  }

                  const chunkEnd = Math.min(
                    pendingMatches.length,
                    chunkStart + ROUTING_APPLY_CHUNK_SIZE
                  )
                  const chunkTagGroups = new Map<
                    string,
                    { tags: string[]; targets: BookmarkTagTargetInput[] }
                  >()

                  for (let matchIndex = chunkStart; matchIndex < chunkEnd; matchIndex += 1) {
                    if (stopRequestedRef.current || !mountedRef.current) {
                      stoppedByUser = true
                      break
                    }
                    const match = pendingMatches[matchIndex]
                    const liveBookmark = nodeById.get(match.bookmarkId) ?? null

                    if (!liveBookmark || typeof liveBookmark.url !== 'string') {
                      skippedCount += 1
                      processedCount += 1
                      continue
                    }

                    let itemFailed = false
                    let nextPath = match.currentPath

                    if (match.needsMove && match.targetFolderPath) {
                      const currentParentId = String(liveBookmark.parentId || '')
                      if (match.originalParentId && currentParentId !== match.originalParentId) {
                        skippedCount += 1
                      } else {
                        try {
                          const ensured = await ensureRoutingFolderPath(
                            match.targetFolderPath,
                            workingFolders,
                            folderIdCache,
                            createTrackedFolder
                          )
                          createdFolderCount += ensured.createdCount
                          if (currentParentId !== ensured.folderId) {
                            const currentIndex =
                              typeof liveBookmark.index === 'number'
                                ? liveBookmark.index
                                : match.originalIndex
                            await ensureBackupWriteStarted()
                            await moveBookmark(match.bookmarkId, ensured.folderId)
                            liveBookmark.parentId = ensured.folderId
                            movedUndoEntries.push({
                              bookmarkId: match.bookmarkId,
                              parentId: currentParentId,
                              index: currentIndex
                            })
                            movedCount += 1
                            nextPath = match.targetFolderPath
                            await ensureBackupCommittedOnce()
                          }
                        } catch (error) {
                          if (backupMarkError !== null) {
                            throw error
                          }
                          console.warn('[Curator] 批量归类移动书签失败', { bookmarkId: match.bookmarkId, targetFolderPath: match.targetFolderPath, error })
                          if (!firstFailureReason) firstFailureReason = extractErrorMessage(error)
                          itemFailed = true
                          failedBookmarkIds.add(match.bookmarkId)
                        }
                      }
                    }

                    if (!itemFailed && match.needsTags && match.addTags.length > 0) {
                      const tagGroupKey = match.addTags.map((tag) => tag.toLowerCase()).join('\u0000')
                      let group = chunkTagGroups.get(tagGroupKey)
                      if (!group) {
                        group = { tags: [...match.addTags], targets: [] }
                        chunkTagGroups.set(tagGroupKey, group)
                      }
                      group.targets.push({
                        id: liveBookmark.id,
                        title: liveBookmark.title || match.title,
                        url: liveBookmark.url,
                        path: nextPath
                      })
                    }

                    processedCount += 1
                  }

                  // Gate 2: re-check rules and confirm real tag writes before marking backup writing.
                  if (chunkTagGroups.size > 0) {
                    const tagPhaseMismatch = await withTagGovernanceLock(async () => {
                      if (!areEnabledRoutingRulesEqual(await loadBookmarkRoutingRules(), previewEnabledRules)) {
                        return true
                      }
                      const liveTagIndex = await loadBookmarkTagIndexReadOnly()
                      const actionableGroups: Array<{ tags: string[]; targets: BookmarkTagTargetInput[] }> = []
                      for (const group of chunkTagGroups.values()) {
                        const normalizedGroupTags = normalizeBookmarkTags(group.tags)
                        if (!normalizedGroupTags.length) continue
                        const actionableTargets: BookmarkTagTargetInput[] = []
                        const seenTargetIds = new Set<string>()
                        for (const target of group.targets) {
                          const bookmarkId = String(target.id ?? target.bookmarkId ?? '').trim()
                          if (!bookmarkId || seenTargetIds.has(bookmarkId)) continue
                          seenTargetIds.add(bookmarkId)
                          const existingRecord = liveTagIndex.records[bookmarkId]
                          const url = target.url || existingRecord?.url || ''
                          if (!url) continue
                          const baseTags = existingRecord?.manualTags?.length
                            ? normalizeBookmarkTags(existingRecord.manualTags)
                            : getEffectiveBookmarkTags(existingRecord)
                          const baseTagKeys = new Set(baseTags.map((tag) => tag.toLowerCase()))
                          const missingTags = normalizedGroupTags.filter((tag) => !baseTagKeys.has(tag.toLowerCase()))
                          if (!missingTags.length) continue
                          if (baseTags.length >= BOOKMARK_TAG_TAGS_LIMIT) {
                            truncatedTagCount += 1
                            continue
                          }
                          actionableTargets.push(target)
                        }
                        if (actionableTargets.length > 0) {
                          actionableGroups.push({ tags: normalizedGroupTags, targets: actionableTargets })
                        }
                      }
                      if (actionableGroups.length === 0) {
                        return false
                      }
                      await ensureBackupWriteStarted()
                      for (const group of actionableGroups) {
                        try {
                          const tagResult = await addManualTagsToBookmarksDetailed(group.targets, group.tags)
                          taggedCount += tagResult.updatedBookmarkIds.length
                          truncatedTagCount += tagResult.truncatedBookmarkIds.length
                          tagUndoEntries.push(...tagResult.undoEntries)
                          if (tagResult.updatedBookmarkIds.length > 0) {
                            await ensureBackupCommittedOnce()
                          }
                        } catch (error) {
                          if (backupMarkError !== null) {
                            throw error
                          }
                          console.warn('[Curator] 批量归类补充书签标签失败', { count: group.targets.length, tags: group.tags, error })
                          if (!firstFailureReason) firstFailureReason = extractErrorMessage(error)
                          for (const target of group.targets) {
                            const targetId = String(target.id ?? target.bookmarkId ?? '').trim()
                            if (targetId) failedBookmarkIds.add(targetId)
                          }
                        }
                      }
                      return false
                    })
                    if (tagPhaseMismatch) {
                      abortedByRuleChange = true
                      break
                    }
                  }

                  if (mountedRef.current) {
                    const stoppingSuffix = stopRequestedRef.current ? '（正在停止…）' : ''
                    setStatusMessage(
                      `正在批量归类 ${processedCount.toLocaleString()} / ${pendingMatches.length.toLocaleString()}（已移动 ${movedCount.toLocaleString()}，已补标 ${taggedCount.toLocaleString()}）${stoppingSuffix}`
                    )
                  }

                  if (stoppedByUser || stopRequestedRef.current) {
                    stoppedByUser = true
                    break
                  }

                  if (chunkEnd < pendingMatches.length) {
                    await new Promise<void>((resolve) => {
                      window.setTimeout(resolve, 0)
                    })
                  }
                }
              },
              {
                reason: 'options-domain-rules-apply',
                ttlMs: Math.max(30_000, pendingMatches.length * 250)
              }
            )
          }
        }
      }

      const backupCommitError = await settleStagedBackup()
      if (!mountedRef.current) return

      const failedCount = failedBookmarkIds.size
      previewVersionRef.current += 1
      updatePreviewSnapshot(null)
      const hasUndoableChanges =
        movedUndoEntries.length > 0 ||
        tagUndoEntries.length > 0 ||
        createdFolderIds.length > 0
      if (hasUndoableChanges) {
        setLastAppliedUndo({
          movedEntries: movedUndoEntries,
          tagUndoEntries,
          createdFolderIds
        })
      }

      const summaryDetail = buildSummaryDetail()
      const failureDetail = firstFailureReason ? `（原因：${firstFailureReason}）` : ''
      const failureSuffix = failedCount > 0 ? `，另有 ${failedCount} 条处理失败${failureDetail}` : ''
      const backupCommitSuffix = backupCommitError ? `；但自动恢复点提交异常（${backupCommitError}）` : ''
      if (abortedByRuleChange) {
        const undoSuffix = hasUndoableChanges ? '，可一键撤销已完成项' : ''
        setStatusMessage(
          hasUndoableChanges
            ? `自动归类规则已变更，已中止剩余归类（已完成：${summaryDetail}${failureSuffix}${undoSuffix}${backupCommitSuffix}）；请重新点击“预览匹配”后再执行。`
            : '自动归类规则已变更，本次批量归类已中止，未修改书签或标签；请重新点击“预览匹配”后再执行。'
        )
        setStatusTone('warning')
      } else if (stoppedByUser) {
        const undoSuffix = hasUndoableChanges ? '，可一键撤销已完成项' : ''
        setStatusMessage(
          `已停止批量归类（已处理 ${processedCount.toLocaleString()} / ${pendingMatches.length.toLocaleString()}）：${summaryDetail}${failureSuffix}${undoSuffix}${backupCommitSuffix}。`
        )
        setStatusTone('warning')
      } else if (failedCount > 0 || skippedCount > 0 || truncatedTagCount > 0 || backupCommitError) {
        setStatusMessage(`批量归类已完成：${summaryDetail}${failureSuffix}${backupCommitSuffix}。`)
        setStatusTone('warning')
      } else if (!hasActualWrites()) {
        setStatusMessage(`批量归类完成：${summaryDetail}。`)
        setStatusTone('success')
      } else {
        setStatusMessage(`批量归类完成：${summaryDetail}，并已自动创建恢复点。`)
        setStatusTone('success')
      }
    } catch (error) {
      console.warn('[Curator] 批量归类执行失败', error)
      const backupCommitError = await settleStagedBackup()
      if (!mountedRef.current) return
      previewVersionRef.current += 1
      updatePreviewSnapshot(null)
      const hasUndoableChanges =
        movedUndoEntries.length > 0 ||
        tagUndoEntries.length > 0 ||
        createdFolderIds.length > 0
      if (hasUndoableChanges) {
        setLastAppliedUndo({ movedEntries: movedUndoEntries, tagUndoEntries, createdFolderIds })
        const summaryDetail = buildSummaryDetail()
        const reason = extractErrorMessage(error, '无法完成后续归类')
        const backupSuffix = backupCommitError ? `；另恢复点提交异常：${backupCommitError}` : ''
        setStatusMessage(
          `批量归类中断（已完成：${summaryDetail}，可一键撤销已完成项${backupSuffix}）：${reason}；请重新点击“预览匹配”后再处理剩余书签。`
        )
      } else {
        setStatusMessage(extractErrorMessage(error, '批量归类执行失败，请稍后重试。'))
      }
      setStatusTone('error')
    } finally {
      mutatingRef.current = false
      stopRequestedRef.current = false
      if (mountedRef.current) {
        setApplyStopping(false)
        setBusyAction('idle')
      }
    }
  }

  const handleUndoLastRouting = async () => {
    if (isBusy || !lastAppliedUndo) {
      return
    }

    const undoSnapshot = lastAppliedUndo
    mutatingRef.current = true
    previewVersionRef.current += 1
    setBusyAction('undo')
    setStatusMessage('正在撤销上次批量归类…')
    setStatusTone('neutral')

    let restoredMoveCount = 0
    let skippedMoveCount = 0
    let failedMoveCount = 0
    let restoredTagCount = 0
    let removedEmptyFolderCount = 0
    let tagRestoreFailed = false
    let firstUndoFailureReason = ''
    const failedMovedEntries: MovedBookmarkUndoEntry[] = []
    const remainingCreatedFolderIds: string[] = []

    try {
      await withSuppressedAutoBookmarkMutations(async () => {
        const latestTree = await getBookmarkTree()
        const { nodeById, childCountByParentId } = buildBookmarkTreeUndoIndex(latestTree)
        const sortedMoves = [...undoSnapshot.movedEntries].sort(
          (leftEntry, rightEntry) => leftEntry.index - rightEntry.index
        )
        for (const entry of sortedMoves) {
          try {
            const liveBookmark = nodeById.get(entry.bookmarkId) ?? null
            const targetParent = entry.parentId
              ? (nodeById.get(entry.parentId) ?? null)
              : null
            if (
              !liveBookmark ||
              typeof liveBookmark.url !== 'string' ||
              !targetParent ||
              typeof targetParent.url === 'string'
            ) {
              skippedMoveCount += 1
              continue
            }
            const currentParentId = String(liveBookmark.parentId || '')
            const childCount = childCountByParentId.get(entry.parentId) ?? 0
            const maxIndex =
              currentParentId === entry.parentId
                ? Math.max(0, childCount - 1)
                : childCount
            const desiredIndex = Number.isFinite(entry.index) ? entry.index : childCount
            await moveBookmark(
              entry.bookmarkId,
              entry.parentId,
              Math.max(0, Math.min(desiredIndex, maxIndex))
            )
            if (currentParentId !== entry.parentId) {
              if (currentParentId) {
                const previousCount = childCountByParentId.get(currentParentId) ?? 0
                childCountByParentId.set(currentParentId, Math.max(0, previousCount - 1))
              }
              childCountByParentId.set(entry.parentId, childCount + 1)
              liveBookmark.parentId = entry.parentId
            }
            restoredMoveCount += 1
          } catch (error) {
            console.warn('[Curator] 撤销批量归类移动书签失败', { bookmarkId: entry.bookmarkId, parentId: entry.parentId, error })
            if (!firstUndoFailureReason) firstUndoFailureReason = extractErrorMessage(error)
            failedMoveCount += 1
            failedMovedEntries.push(entry)
          }
        }

        if (undoSnapshot.tagUndoEntries.length > 0) {
          try {
            await restoreManualTagsSnapshot(undoSnapshot.tagUndoEntries)
            restoredTagCount = undoSnapshot.tagUndoEntries.length
          } catch (error) {
            console.warn('[Curator] 撤销批量归类标签快照失败', error)
            if (!firstUndoFailureReason) firstUndoFailureReason = extractErrorMessage(error)
            tagRestoreFailed = true
          }
        }

        if (undoSnapshot.createdFolderIds.length > 0) {
          for (const createdFolderId of [...undoSnapshot.createdFolderIds].reverse()) {
            const removed = await removeEmptyBookmarkFolderIfUnused(createdFolderId)
            if (removed) {
              removedEmptyFolderCount += 1
            } else if (failedMoveCount > 0) {
              remainingCreatedFolderIds.push(createdFolderId)
            }
          }
          remainingCreatedFolderIds.reverse()
        }
      }, { reason: 'options-domain-rules-undo' })

      if (!mountedRef.current) {
        return
      }

      previewVersionRef.current += 1
      const remainingTagUndoEntries = tagRestoreFailed ? undoSnapshot.tagUndoEntries : []
      if (failedMoveCount > 0 || tagRestoreFailed) {
        if (failedMovedEntries.length > 0 || remainingTagUndoEntries.length > 0) {
          setLastAppliedUndo({
            movedEntries: failedMovedEntries,
            tagUndoEntries: remainingTagUndoEntries,
            createdFolderIds: remainingCreatedFolderIds
          })
        } else {
          setLastAppliedUndo(null)
        }
      } else {
        setLastAppliedUndo(null)
      }
      updatePreviewSnapshot(null)

      const parts: string[] = []
      if (restoredMoveCount > 0) {
        parts.push(`还原 ${restoredMoveCount} 条书签位置`)
      }
      if (removedEmptyFolderCount > 0) {
        parts.push(`清理 ${removedEmptyFolderCount} 个新建空目录`)
      }
      if (restoredTagCount > 0) {
        parts.push(`还原 ${restoredTagCount} 条标签记录`)
      }
      if (skippedMoveCount > 0) {
        parts.push(`已跳过 ${skippedMoveCount} 条已删除或原目录不存在的书签`)
      }
      if (failedMoveCount > 0) {
        parts.push(`${failedMoveCount} 条移动撤销失败`)
      }
      if (tagRestoreFailed) {
        parts.push('标签快照撤销失败')
      }
      if (failedMoveCount > 0 || tagRestoreFailed) {
        if (firstUndoFailureReason) parts.push(`原因：${firstUndoFailureReason}`)
        parts.push('可再次点击撤销重试')
      }
      const summary = parts.length > 0 ? parts.join('，') : '没有可还原的变更'
      setStatusMessage(`撤销上次批量归类：${summary}。`)
      setStatusTone(
        failedMoveCount > 0 || skippedMoveCount > 0 || tagRestoreFailed ? 'warning' : 'success'
      )
    } catch (error) {
      console.warn('[Curator] 撤销上次批量归类失败', error)
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(extractErrorMessage(error, '撤销上次批量归类失败，请稍后重试。'))
      setStatusTone('error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setBusyAction('idle')
      }
    }
  }

  const previewMatches = previewSnapshot?.matches ?? []
  const previewMoveCount = previewMatches.filter((item) => item.needsMove).length
  const previewTagCount = previewMatches.filter((item) => item.needsTags).length
  const visibleStatusText = statusMessage || RESTING_STATUS_RESERVE[0]

  return (
    <div>
      <OptionsSegmentedTabs
        ariaLabel="规则与整理视图"
        value={activeTab}
        items={RULES_TAB_ITEMS}
        className="!p-1 [&_[role=tab]]:gap-2"
        onValueChange={handleSelectTab}
      />

      <div
        id="rules-batch-panel"
        role="tabpanel"
        aria-labelledby="rules-tab-batch"
        className="outline-none"
        hidden={activeTab !== 'batch'}
      >
        {hasVisitedBatch ? (
          <Suspense fallback={<OptionsSubPanelLoading />}>
            <LazyDomainOrganizerPanel active={active && activeTab === 'batch'} />
          </Suspense>
        ) : null}
      </div>

      <div
        id="rules-rules-panel"
        role="tabpanel"
        aria-labelledby="rules-tab-rules"
        className="outline-none"
        hidden={activeTab !== 'rules'}
      >
      <dl className={SUMMARY_GRID_CLASS}>
        <div className={SUMMARY_CELL_CLASS}>
          <dt className={SUMMARY_LABEL_CLASS}>规则总数</dt>
          <dd className={SUMMARY_VALUE_CLASS}>{rules.length}</dd>
        </div>
        <div className={SUMMARY_CELL_CLASS}>
          <dt className={SUMMARY_LABEL_CLASS}>已启用规则</dt>
          <dd className={SUMMARY_VALUE_CLASS}>{enabledRuleCount}</dd>
        </div>
        <div className={SUMMARY_CELL_CLASS}>
          <dt className={SUMMARY_LABEL_CLASS}>最近预览命中</dt>
          <dd className={SUMMARY_VALUE_CLASS}>
            {previewSnapshot ? previewMatches.length : '—'}
          </dd>
        </div>
      </dl>

      <section className={RULES_TOOL_PANEL_CLASS} aria-labelledby="rules-create-title">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 id="rules-create-title" className="m-0 text-sm font-semibold text-ds-text-primary">
              新建归类规则
            </h2>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2" aria-label="快速预设模板">
          <span className="text-xs text-ds-text-muted">快速预设：</span>
          {ROUTING_RULE_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={PRESET_CHIP_CLASS}
              disabled={isBusy}
              onClick={() => void handleApplyPreset(preset)}
            >
              <Icon name="Sparkles" size={12} aria-hidden="true" />
              <span>{preset.label}</span>
            </button>
          ))}
        </div>

        <form
          className={FORM_GRID_CLASS}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.nativeEvent.isComposing && !isBusy) {
              event.preventDefault()
              event.currentTarget.requestSubmit()
            }
          }}
          onSubmit={(event) => void handleCreateRule(event)}
        >
          <div className="grid min-w-0 gap-2">
            <span className="text-xs text-ds-text-secondary">匹配字段</span>
            <ToggleGroup
              id="routing-rule-field"
              aria-label="选择匹配字段"
              slidingIndicator
              value={field}
              disabled={isBusy}
              className="grid h-9 w-full grid-cols-3"
              itemClassName="justify-center px-2 text-xs"
              items={FIELD_OPTIONS.map((item) => ({ value: item.value, label: item.label }))}
              onValueChange={(values) => {
                const nextValue = values[0]
                if (nextValue === 'domain' || nextValue === 'url' || nextValue === 'title') {
                  setField(nextValue)
                }
              }}
            />
          </div>

          <div className="min-w-0">
            <Select
              id="routing-rule-operator"
              label="匹配方式"
              ariaLabel="选择匹配方式"
              value={operator}
              options={OPERATOR_OPTIONS}
              disabled={isBusy}
              onValueChange={(nextValue) => {
                if (
                  nextValue === 'contains' ||
                  nextValue === 'equals' ||
                  nextValue === 'startsWith' ||
                  nextValue === 'endsWith'
                ) {
                  setOperator(nextValue)
                }
              }}
              triggerClassName="h-9 w-full"
              className="!gap-2"
            />
          </div>

          <div className="min-w-0">
            <label htmlFor="routing-rule-pattern" className={FIELD_LABEL_CLASS}>
              匹配内容
            </label>
            <Input
              id="routing-rule-pattern"
              value={pattern}
              disabled={isBusy}
              placeholder={
                field === 'domain'
                  ? '例如：github.com'
                  : field === 'url'
                    ? '例如：/docs/'
                    : '例如：教程'
              }
              onChange={(event) => setPattern(event.target.value)}
            />
          </div>

          <div className="min-w-0">
            <label htmlFor="routing-rule-name" className={FIELD_LABEL_CLASS}>
              规则名称（可选）
            </label>
            <Input
              id="routing-rule-name"
              value={ruleName}
              disabled={isBusy}
              placeholder={deriveRoutingRuleNamePlaceholder(ruleName, pattern)}
              onChange={(event) => setRuleName(event.target.value)}
            />
          </div>

          <div className="min-w-0">
            <label htmlFor="routing-rule-folder" className={FIELD_LABEL_CLASS}>
              目标文件夹路径（可选）
            </label>
            <Input
              id="routing-rule-folder"
              value={targetFolderPath}
              disabled={isBusy}
              placeholder="例如：技术/前端（不存在时自动创建）"
              onChange={(event) => setTargetFolderPath(event.target.value)}
            />
          </div>

          <div className="min-w-0">
            <label htmlFor="routing-rule-tags" className={FIELD_LABEL_CLASS}>
              自动补充标签（可选，逗号分隔）
            </label>
            <Input
              id="routing-rule-tags"
              value={tagsInput}
              disabled={isBusy}
              placeholder="例如：开源, 文档"
              onChange={(event) => setTagsInput(event.target.value)}
            />
          </div>

          <div className="col-span-full flex flex-wrap items-center justify-end gap-2 pt-1">
            <Button size="sm" type="submit" variant="primary" disabled={isBusy} className="!px-3">
              <Icon name="Plus" size={14} aria-hidden="true" />
              <span>添加规则</span>
            </Button>
          </div>
        </form>
      </section>

      <section className={RULES_TOOL_PANEL_CLASS} aria-label="批量归类执行操作">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Checkbox
            checked={onlyInbox}
            disabled={isBusy}
            onCheckedChange={(checked) => {
              previewVersionRef.current += 1
              setOnlyInbox(Boolean(checked))
              updatePreviewSnapshot(null)
            }}
            label="仅整理待整理书签"
          />

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              type="button"
              variant="secondary"
              disabled={isBusy || enabledRuleCount === 0}
              onClick={() => void handlePreviewMatches()}
              className="!px-3"
            >
              <Icon name="Search" size={14} aria-hidden="true" />
              <StableLabel
                reserve={['预览匹配', '正在预览…']}
                text={busyAction === 'preview' ? '正在预览…' : '预览匹配'}
              />
            </Button>
            <Button
              size="sm"
              type="button"
              variant="primary"
              disabled={isBusy || enabledRuleCount === 0 || !previewSnapshot || previewMatches.length === 0}
              onClick={() => void handleExecuteRouting()}
              className="!px-3"
            >
              <Icon name="Play" size={14} aria-hidden="true" />
              <StableLabel
                reserve={['执行批量归类', '正在执行…']}
                text={busyAction === 'apply' ? '正在执行…' : '执行批量归类'}
              />
            </Button>
            <Button
              size="sm"
              type="button"
              variant="secondary"
              disabled={busyAction !== 'apply' || applyStopping}
              onClick={handleStopRouting}
              className="!px-3"
            >
              <StableLabel
                reserve={['停止', '停止中…']}
                text={applyStopping ? '停止中…' : '停止'}
              />
            </Button>
            <Button
              size="sm"
              type="button"
              variant="secondary"
              disabled={isBusy || !lastAppliedUndo}
              onClick={() => void handleUndoLastRouting()}
              className="!px-3"
            >
              <Icon name="RotateCcw" size={14} aria-hidden="true" />
              <StableLabel
                reserve={['撤销上次批量归类', '正在撤销…']}
                text={busyAction === 'undo' ? '正在撤销…' : '撤销上次批量归类'}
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
      </section>

      {previewSnapshot ? (
        <section className={RULES_LIST_SECTION_CLASS} aria-labelledby="rules-preview-title">
          <div className={RULES_LIST_HEADER_CLASS}>
            <div className="min-w-0">
              <h2 id="rules-preview-title" className="m-0 text-sm font-semibold text-ds-text-primary">
                匹配预览结果
              </h2>
              <p className="m-0 mt-1 text-xs text-ds-text-muted">
                已扫描 {previewSnapshot.scannedCount} 条
                {previewSnapshot.onlyInbox ? '待整理' : ''}
                书签 · 待移动 {previewMoveCount} 条 · 待补标签 {previewTagCount} 条
              </p>
            </div>
            <Badge tone={previewMatches.length > 0 ? 'success' : 'neutral'} className="tabular-nums !py-1">
              {previewMatches.length} 条待执行
            </Badge>
          </div>

          {previewMatches.length === 0 ? (
            <div className="px-4 py-6 text-xs text-ds-text-secondary">
              当前范围内没有需要移动或新增标签的书签。
            </div>
          ) : (
            <>
              <ul className="m-0 flex max-h-[420px] list-none flex-col divide-y divide-ds-border-subtle overflow-y-auto p-0">
                {previewMatches.slice(0, visibleLimit).map((match) => (
                <li key={match.bookmarkId} className={RULES_LIST_ROW_CLASS}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <strong className="block truncate text-[14px] font-semibold leading-5 text-ds-text-primary">
                        {match.title}
                      </strong>
                      <span className="mt-1 block truncate font-mono text-xs text-ds-text-muted">
                        {match.url}
                      </span>
                    </div>
                    <Badge tone="neutral" className="shrink-0 !py-1">
                      {match.rule.name}
                    </Badge>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                    {match.needsMove ? (
                      <span className="inline-flex min-w-0 flex-wrap items-center gap-2 rounded-ds-xs border border-ds-border-subtle bg-ds-page/60 px-2 py-1 text-ds-text-secondary">
                        <Icon name="Folder" size={12} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
                        <span className="truncate">{match.currentPath || '根目录'}</span>
                        <Icon name="ArrowRight" size={12} className="shrink-0 text-ds-accent-text" aria-hidden="true" />
                        <span className="truncate font-medium text-ds-text-primary">
                          {match.targetFolderPath}
                        </span>
                        {match.folderWillBeCreated ? (
                          <Badge tone="warning" className="ml-1 !py-1">
                            新建目录
                          </Badge>
                        ) : null}
                      </span>
                    ) : null}

                    {match.needsTags
                      ? match.addTags.map((tag) => (
                          <Badge key={`${match.bookmarkId}-${tag}`} tone="success" className="!py-1">
                            +{tag}
                          </Badge>
                        ))
                      : null}
                  </div>
                </li>
                ))}
              </ul>
              {previewMatches.length > visibleLimit ? (
                <div className="flex items-center justify-center border-t border-ds-border-subtle px-4 py-3">
                  <Button
                    size="sm"
                    type="button"
                    variant="ghost"
                    onClick={() => setVisibleLimit((current) => current + PREVIEW_PAGE_SIZE)}
                    className="!px-3"
                  >
                    加载更多（剩余 {previewMatches.length - visibleLimit} 条）
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </section>
      ) : null}

      {!loadingRules && rules.length === 0 ? (
        <div className="mt-4">
          <OptionEmptyState
            title="还没有自动归类规则"
            description="在上方自定义匹配条件，或直接点击一个快速预设模板，即可按域名、网址或标题自动整理书签。"
          />
        </div>
      ) : null}

      {rules.length > 0 ? (
        <section className={RULES_LIST_SECTION_CLASS} aria-labelledby="rules-list-title">
          <div className={RULES_LIST_HEADER_CLASS}>
            <div className="min-w-0">
              <h2 id="rules-list-title" className="m-0 text-sm font-semibold text-ds-text-primary">
                已保存规则
              </h2>
              <p className="m-0 mt-1 text-xs text-ds-text-muted">
                按从上到下的顺序命中第一条已启用规则。
              </p>
            </div>
            <Badge tone="neutral" className="tabular-nums !py-1">
              {enabledRuleCount} / {rules.length} 启用
            </Badge>
          </div>

          <ul className="m-0 flex max-h-[460px] list-none flex-col divide-y divide-ds-border-subtle overflow-y-auto p-0">
            {rules.map((rule, ruleIndex) => (
              <li key={rule.id} className={RULES_LIST_ROW_CLASS}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <div className="pt-1">
                      <SwitchControl
                        checked={rule.enabled}
                        disabled={isBusy}
                        aria-label={`启用或停用规则：${rule.name}`}
                        onCheckedChange={(checked) => void handleToggleRule(rule.id, Boolean(checked))}
                      />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <strong
                          className={`truncate text-[14px] font-semibold leading-5 ${
                            rule.enabled ? 'text-ds-text-primary' : 'text-ds-text-muted'
                          }`}
                        >
                          {rule.name}
                        </strong>
                        <Badge tone="neutral" className="!py-1">
                          {FIELD_LABEL_MAP[rule.field]} · {OPERATOR_LABEL_MAP[rule.operator]} · {rule.pattern}
                        </Badge>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ds-text-secondary">
                        {rule.targetFolderPath ? (
                          <span className="inline-flex items-center gap-1 rounded-ds-xs border border-ds-border-subtle bg-ds-page/60 px-2 py-1">
                            <Icon name="FolderPlus" size={12} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
                            <span>{rule.targetFolderPath}</span>
                          </span>
                        ) : null}
                        {rule.addTags.map((tag) => (
                          <span
                            key={`${rule.id}-tag-${tag}`}
                            className="inline-flex items-center gap-1 rounded-ds-xs border border-ds-border-subtle bg-ds-page/60 px-2 py-1"
                          >
                            <Icon name="Tag" size={11} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
                            <span>{tag}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      size="icon-sm"
                      type="button"
                      variant="ghost"
                      disabled={isBusy || ruleIndex === 0}
                      aria-label={`上移规则：${rule.name}`}
                      title="上移优先级"
                      onClick={() => void handleMoveRule(rule.id, 'up')}
                    >
                      <Icon name="ArrowUp" size={14} aria-hidden="true" />
                    </Button>
                    <Button
                      size="icon-sm"
                      type="button"
                      variant="ghost"
                      disabled={isBusy || ruleIndex === rules.length - 1}
                      aria-label={`下移规则：${rule.name}`}
                      title="下移优先级"
                      onClick={() => void handleMoveRule(rule.id, 'down')}
                    >
                      <Icon name="ArrowDown" size={14} aria-hidden="true" />
                    </Button>
                    <Button
                      size="sm"
                      type="button"
                      variant="ghost"
                      disabled={isBusy}
                      aria-label={`删除规则：${rule.name}`}
                      onClick={() => void handleDeleteRule(rule.id)}
                      className="!px-3"
                    >
                      <Icon name="Trash2" size={14} aria-hidden="true" />
                      <span>删除</span>
                    </Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      </div>
    </div>
  )
}

export function DomainRulesPanel({ hidden }: { hidden: boolean }) {
  return (
    <section id="rules" className={`${OPTION_PANEL_CLASS} [&>header]:pb-4`} aria-labelledby="rules-title" hidden={hidden}>
      <OptionPanelHeader titleId="rules-title" title="自动归类规则" />
      <DomainRulesSection active={!hidden} />
    </section>
  )
}
