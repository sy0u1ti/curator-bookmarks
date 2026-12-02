import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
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
  type RoutingRuleMatch
} from '../../shared/domain-rules.js'
import { getMotionDurationMs, getMotionEasing, shouldSkipMotion } from '../../shared/motion.js'
import type { FolderRecord } from '../../shared/types.js'
import { Button } from '../../ui/base/Button'
import { EmptyState } from '../../ui/base/EmptyState'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { SwitchControl } from '../../ui/base/Switch'
import { ToggleGroup } from '../../ui/base/ToggleGroup'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { MotionDisclosure } from '../../ui/motion/MotionDisclosure'
import { useListExit } from '../../ui/motion/useListExit'
import {
  buildEffectiveTagsByBookmarkId,
  captureRoutingRulePosition,
  collectPendingInboxBookmarkIds,
  describeRoutingRuleCondition,
  describeRoutingRuleTarget,
  ensureRoutingFolderPath,
  filterRoutingMatchesForTagCap,
  isSameRoutingRuleCondition,
  loadPowerToolboxBookmarksOnlySnapshot,
  loadPowerToolboxLibrarySnapshot,
  normalizeRoutingRulePatternInput,
  parseRuleTagsInput,
  reorderRoutingRules,
  resolveRulesForPlanning,
  resolveRuleTargetFolder,
  restoreRoutingRule,
  ROUTING_RULE_PRESETS,
  subscribeToBookmarkLibraryChanges,
  type RoutingRulePreset
} from '../sections/power-toolbox.js'
import {
  OPTION_PANEL_CLASS
} from './option-layout-classes.js'
import { showOptionsUndoToast } from './options-undo-toast-store.js'
import { OptionActionsMenu, type OptionMenuAction } from './OptionActionsMenu.js'
import { OptionPanelHeader } from './OptionPanelHeader.js'
import {
  OptionsSegmentedTabs,
  OptionsSubPanelLoading,
  type OptionsSegmentedTabItem
} from './OptionsSegmentedTabs.js'
import {
  createEmptyRoutingRuleDraft,
  createPresetRoutingRuleDraft,
  createRoutingRuleDraft,
  RoutingRuleEditor,
  type RoutingRuleDraft,
  type RoutingRuleDraftError
} from './RoutingRuleEditor'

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

type RulesEditorState = { mode: 'new' } | { mode: 'edit'; ruleId: string } | null

interface RulesNotice {
  message: string
  tone: StatusTone
}

interface RuleMutationResult {
  applied: boolean
  error: string
}

interface PendingRuleReorder {
  ruleId: string
  direction: 'up' | 'down'
  hadFocus: boolean
  tops: Map<string, number>
}

const NEW_RULE_KEY = 'new'
const PREVIEW_PAGE_SIZE = 100
const ROUTING_APPLY_CHUNK_SIZE = 50
const ENTERING_RULE_CLEAR_MS = 800
const FOCUS_REQUEST_TTL_MS = 1200

const SCOPE_ITEMS = [
  { value: 'all', label: '全部书签' },
  { value: 'inbox', label: '待整理' }
]

const RULES_CARD_CLASS =
  'options-interactive-surface curator-motion-surface mt-6 overflow-hidden rounded-ds-lg border border-ds-border-subtle bg-ds-surface-1 shadow-none'
const RULES_CARD_HEADER_CLASS =
  'flex min-w-0 items-start justify-between gap-4 px-6 py-4 max-[760px]:px-4'
const RULES_CARD_TITLE_CLASS = 'm-0 text-sm font-semibold leading-5 text-ds-text-primary'
const RULES_CARD_HINT_CLASS = 'm-0 mt-1 text-xs leading-[1.5]'
const RULE_ROW_CLASS =
  'group/rule border-t border-ds-border-subtle px-6 py-4 transition-colors duration-ds-fast ease-ds-standard max-[760px]:px-4'
const RULE_ACTIONS_CLASS = [
  'flex shrink-0 items-center gap-1 transition-opacity duration-ds-fast ease-ds-standard',
  '[@media(hover:hover)_and_(pointer:fine)]:opacity-0 group-hover/rule:opacity-100 group-focus-within/rule:opacity-100'
].join(' ')
const RUN_CARD_HEADER_CLASS =
  'flex min-w-0 flex-wrap items-center justify-between gap-3 px-6 pt-4 pb-2 max-[760px]:px-4'
const PREVIEW_ROW_CLASS =
  'border-t border-ds-border-subtle px-6 py-3 first:border-t-0 max-[760px]:px-4'
const PRESET_CHIP_CLASS = [
  'inline-flex h-8 items-center rounded-full border border-ds-border-subtle bg-ds-surface-2 px-3 text-xs text-ds-text-secondary',
  'transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border-hover hover:bg-ds-surface-3 hover:text-ds-text-primary',
  'focus-visible:outline-none focus-visible:border-ds-focus focus-visible:shadow-ds-focus disabled:pointer-events-none disabled:opacity-50'
].join(' ')
const STATUS_CLASS =
  'm-0 min-w-0 flex-1 text-xs leading-[1.5] text-ds-text-secondary tabular-nums [overflow-wrap:anywhere]'

const RULES_HINT = '新书签会自动套用第一条匹配的规则。'
const RESTING_STATUS_RESERVE = ['执行前会自动备份，完成后可以撤销。'] as const
const NO_ENABLED_RULE_STATUS = '先启用至少一条规则。'
const RUN_SECONDARY_LABELS = ['预览匹配', '正在预览…', '停止', '停止中…']
const RUN_PRIMARY_LABELS = ['执行归类', '正在执行…']

function ruleEditSelector(ruleId: string): string {
  return '[data-rule-edit="' + CSS.escape(ruleId) + '"]'
}

function ruleMoveSelector(ruleId: string, direction: 'up' | 'down'): string {
  return '[data-rule-move="' + CSS.escape(ruleId + ':' + direction) + '"]'
}

function editorPatternSelector(editorKey: string): string {
  return '[id="' + CSS.escape(getEditorIdPrefix(editorKey) + '-pattern') + '"]'
}

function getEditorIdPrefix(editorKey: string): string {
  return editorKey === NEW_RULE_KEY ? 'rules-new' : 'rules-edit-' + editorKey
}

function describeRule(rule: Pick<BookmarkRoutingRule, 'field' | 'operator' | 'pattern'>): string {
  return describeRoutingRuleCondition(rule) + ' ' + rule.pattern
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

  const [onlyInbox, setOnlyInbox] = useState(false)
  const [editor, setEditor] = useState<RulesEditorState>(null)
  const [drafts, setDrafts] = useState<Record<string, RoutingRuleDraft>>({})
  const [draftError, setDraftError] = useState<{ key: string; error: RoutingRuleDraftError } | null>(null)
  const [folders, setFolders] = useState<FolderRecord[] | null>(null)
  const [rulesNotice, setRulesNotice] = useState<RulesNotice | null>(null)
  const [loadError, setLoadError] = useState('')
  const [enteringRuleIds, setEnteringRuleIds] = useState<ReadonlySet<string>>(() => new Set())
  const rulesRef = useRef(rules)
  rulesRef.current = rules
  const activeRef = useRef(active)
  const savingRulesRef = useRef(false)
  const foldersVersionRef = useRef(0)
  const rulesCardRef = useRef<HTMLElement>(null)
  const ruleListRef = useRef<HTMLUListElement>(null)
  const pendingReorderRef = useRef<PendingRuleReorder | null>(null)
  const pendingFocusRef = useRef<{ selectors: string[]; until: number } | null>(null)
  const enteringTimersRef = useRef(new Set<number>())
  const lastPreviewMatchesRef = useRef<PreviewMatchItem[]>([])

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

  const refreshFolders = useCallback(async () => {
    const currentVersion = ++foldersVersionRef.current
    try {
      const snapshot = await loadPowerToolboxBookmarksOnlySnapshot()
      if (mountedRef.current && currentVersion === foldersVersionRef.current) {
        setFolders(snapshot.extracted.folders)
      }
    } catch (error) {
      console.warn('[Curator] 读取书签文件夹失败', error)
      if (mountedRef.current && currentVersion === foldersVersionRef.current) {
        setFolders((current) => current ?? [])
      }
    }
  }, [])

  useEffect(() => {
    activeRef.current = active
    if (active) {
      void refreshFolders()
    }
  }, [active, refreshFolders])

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
      setLoadError('')
      updatePreviewSnapshot(null)
    } catch (error) {
      console.warn('[Curator] 读取自动归类规则失败', error)
      if (!mountedRef.current || currentLoadVersion !== loadRulesVersionRef.current) {
        return
      }
      setLoadError(extractErrorMessage(error, '读取自动归类规则失败。'))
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
      setLoadError('')
      setEditor((current) => (
        current?.mode === 'edit' && !nextRules.some((rule) => rule.id === current.ruleId) ? null : current
      ))
      updatePreviewSnapshot(null)
    }

    storageOnChanged?.addListener(handleStorageChange)
    return () => {
      storageOnChanged?.removeListener(handleStorageChange)
    }
  }, [updatePreviewSnapshot])

  useEffect(() => {
    return subscribeToBookmarkLibraryChanges(() => {
      if (!mountedRef.current) {
        return
      }
      if (activeRef.current) {
        void refreshFolders()
      }
      if (mutatingRef.current) {
        return
      }
      previewVersionRef.current += 1
      if (previewSnapshotRef.current) {
        updatePreviewSnapshot(null)
        setStatusMessage('书签库已变更，请重新点击“预览匹配”后再执行。')
        setStatusTone('neutral')
      }
    })
  }, [refreshFolders, updatePreviewSnapshot])

  const enabledRuleCount = useMemo(
    () => rules.filter((rule) => rule.enabled).length,
    [rules]
  )

  const isBusy = loadingRules || savingRules || busyAction !== 'idle'

  const rulesLocked = loadingRules || busyAction !== 'idle'
  const editorKey = editor ? (editor.mode === 'new' ? NEW_RULE_KEY : editor.ruleId) : ''

  const requestRulesFocus = (selectors: string[]) => {
    pendingFocusRef.current = { selectors, until: performance.now() + FOCUS_REQUEST_TTL_MS }
  }

  const showRulesError = (error: string) => {
    if (error) {
      setRulesNotice({ message: error, tone: 'error' })
    }
  }

  const markRulesEntering = useCallback((ruleIds: readonly string[]) => {
    if (ruleIds.length === 0 || shouldSkipMotion()) {
      return
    }
    setEnteringRuleIds((current) => new Set([...current, ...ruleIds]))
    const timer = window.setTimeout(() => {
      enteringTimersRef.current.delete(timer)
      if (!mountedRef.current) {
        return
      }
      setEnteringRuleIds((current) => {
        const next = new Set([...current].filter((ruleId) => !ruleIds.includes(ruleId)))
        return next.size === current.size ? current : next
      })
    }, ENTERING_RULE_CLEAR_MS)
    enteringTimersRef.current.add(timer)
  }, [])

  useEffect(() => () => {
    for (const timer of enteringTimersRef.current) {
      window.clearTimeout(timer)
    }
    enteringTimersRef.current.clear()
  }, [])

  useLayoutEffect(() => {
    const reorder = pendingReorderRef.current
    const list = ruleListRef.current
    if (!reorder || !list) {
      return
    }
    pendingReorderRef.current = null
    const duration = getMotionDurationMs('--ds-motion-state', 280, list)
    const easing = getMotionEasing('--ds-ease-settle', 'cubic-bezier(0.32, 0.72, 0, 1)')
    for (const row of list.querySelectorAll<HTMLElement>('[data-rule-row-id]')) {
      const ruleId = row.dataset.ruleRowId ?? ''
      const previousTop = reorder.tops.get(ruleId)
      const offset = previousTop === undefined ? 0 : previousTop - row.offsetTop
      if (duration <= 0 || Math.abs(offset) < 1) {
        continue
      }
      row.style.zIndex = ruleId === reorder.ruleId ? '1' : ''
      const animation = row.animate(
        [{ transform: 'translateY(' + offset + 'px)' }, { transform: 'translateY(0)' }],
        { duration, easing }
      )
      const clearLayer = () => {
        row.style.zIndex = ''
      }
      animation.onfinish = clearLayer
      animation.oncancel = clearLayer
    }
    const focused = document.activeElement as HTMLButtonElement | null
    if (reorder.hadFocus && (!focused || !list.contains(focused) || focused.disabled)) {
      const opposite = reorder.direction === 'up' ? 'down' : 'up'
      for (const selector of [
        ruleMoveSelector(reorder.ruleId, reorder.direction),
        ruleMoveSelector(reorder.ruleId, opposite),
        ruleEditSelector(reorder.ruleId)
      ]) {
        const target = list.querySelector<HTMLButtonElement>(selector)
        if (target && !target.disabled) {
          target.focus({ preventScroll: true })
          break
        }
      }
    }
  }, [rules])

  useLayoutEffect(() => {
    const request = pendingFocusRef.current
    const card = rulesCardRef.current
    if (!request || !card) {
      return
    }
    if (performance.now() > request.until) {
      pendingFocusRef.current = null
      return
    }
    for (const selector of request.selectors) {
      const target = card.querySelector<HTMLButtonElement>(selector)
      if (target && !target.disabled && !target.closest('[inert]')) {
        pendingFocusRef.current = null
        target.focus({ preventScroll: true })
        return
      }
    }
  })

  const mutateRules = async (
    updater: (currentRules: BookmarkRoutingRule[]) => {
      nextRules: BookmarkRoutingRule[]
      applied?: boolean
    },
    failureMessage = '保存规则失败，请稍后重试。'
  ): Promise<RuleMutationResult> => {
    savingRulesRef.current = true
    setSavingRules(true)
    previewVersionRef.current += 1
    const knownRuleIds = new Set(rulesRef.current.map((rule) => rule.id))
    let applied = true
    try {
      const saved = await mutateBookmarkRoutingRules((currentRules) => {
        const planned = updater(currentRules)
        applied = planned.applied ?? true
        return planned.nextRules
      })
      if (!mountedRef.current) {
        return { applied: false, error: '' }
      }
      loadRulesVersionRef.current += 1
      previewVersionRef.current += 1
      setRules(saved)
      setLoadError('')
      if (applied) {
        setRulesNotice(null)
        markRulesEntering(saved.filter((rule) => !knownRuleIds.has(rule.id)).map((rule) => rule.id))
      }
      if (previewSnapshotRef.current) {
        setStatusMessage('')
        setStatusTone('neutral')
      }
      updatePreviewSnapshot(null)
      return { applied, error: '' }
    } catch (error) {
      console.warn('[Curator] 保存自动归类规则失败', error)
      return { applied: false, error: mountedRef.current ? extractErrorMessage(error, failureMessage) : '' }
    } finally {
      savingRulesRef.current = false
      if (mountedRef.current) {
        setSavingRules(false)
      }
    }
  }

  const updateDraft = (key: string, patch: Partial<RoutingRuleDraft>) => {
    setDrafts((current) => (current[key] ? { ...current, [key]: { ...current[key], ...patch } } : current))
    setDraftError((current) => (current?.key === key ? null : current))
  }

  const handleOpenNewRule = (preset?: RoutingRulePreset) => {
    if (rulesLocked) {
      return
    }
    const alreadyOpen = editor?.mode === 'new'
    setDrafts((current) => ({
      ...current,
      [NEW_RULE_KEY]: preset
        ? createPresetRoutingRuleDraft(preset)
        : alreadyOpen && current[NEW_RULE_KEY]
          ? current[NEW_RULE_KEY]
          : createEmptyRoutingRuleDraft()
    }))
    setDraftError(null)
    setEditor({ mode: 'new' })
    if (alreadyOpen) {
      requestRulesFocus([editorPatternSelector(NEW_RULE_KEY)])
    }
  }

  const handleOpenEditRule = (rule: BookmarkRoutingRule) => {
    if (rulesLocked) {
      return
    }
    if (editor?.mode === 'edit' && editor.ruleId === rule.id) {
      requestRulesFocus([editorPatternSelector(rule.id)])
      return
    }
    setDrafts((current) => ({ ...current, [rule.id]: createRoutingRuleDraft(rule) }))
    setDraftError(null)
    setEditor({ mode: 'edit', ruleId: rule.id })
  }

  const handleCancelEditor = () => {
    const closing = editor
    setEditor(null)
    setDraftError(null)
    requestRulesFocus(
      closing?.mode === 'edit'
        ? [ruleEditSelector(closing.ruleId), '#rules-new-rule']
        : ['#rules-new-rule', '#rules-empty-new-rule']
    )
  }

  const handleSubmitDraft = async () => {
    if (!editor || rulesLocked || savingRulesRef.current) {
      return
    }
    const submittedKey = editorKey
    const editingRuleId = editor.mode === 'edit' ? editor.ruleId : ''
    const submitted = drafts[submittedKey]
    if (!submitted) {
      return
    }
    const pattern = normalizeRoutingRulePatternInput(submitted.field, submitted.pattern)
    const addTags = parseRuleTagsInput(submitted.tagsInput)
    const targetFolderPath = (submitted.targetFolderPath ?? '').trim()
    const condition = { field: submitted.field, operator: submitted.operator, pattern }
    const reject = (error: RoutingRuleDraftError) => setDraftError({ key: submittedKey, error })
    const duplicateMessage = '已有一条相同条件的规则，可以直接编辑那一条。'
    const hasDuplicate = (candidates: readonly BookmarkRoutingRule[]) =>
      candidates.some((rule) => rule.id !== editingRuleId && isSameRoutingRuleCondition(rule, condition))

    if (pattern !== submitted.pattern) {
      updateDraft(submittedKey, { pattern })
    }
    if (!pattern) {
      reject({ target: 'pattern', message: '填写要匹配的内容。' })
      return
    }
    if (!targetFolderPath && addTags.length === 0) {
      reject({ target: 'folder', message: '选择要移到的文件夹，或者填写标签。' })
      return
    }
    if (hasDuplicate(rules)) {
      reject({ target: 'pattern', message: duplicateMessage })
      return
    }

    const outcome = { ruleId: '', missing: false, duplicate: false }
    const result = await mutateRules((currentRules) => {
      if (hasDuplicate(currentRules)) {
        outcome.duplicate = true
        return { nextRules: currentRules, applied: false }
      }
      if (!editingRuleId) {
        const createdRule = createBookmarkRoutingRule({
          enabled: true,
          name: pattern,
          ...condition,
          targetFolderPath,
          addTags
        })
        outcome.ruleId = createdRule.id
        return { nextRules: [createdRule, ...currentRules] }
      }
      const existingRule = currentRules.find((rule) => rule.id === editingRuleId)
      if (!existingRule) {
        outcome.missing = true
        return { nextRules: currentRules, applied: false }
      }
      const updatedRule = createBookmarkRoutingRule({
        ...existingRule,
        name: existingRule.name === existingRule.pattern ? pattern : existingRule.name,
        ...condition,
        targetFolderPath,
        addTags
      })
      outcome.ruleId = updatedRule.id
      return { nextRules: currentRules.map((rule) => (rule.id === editingRuleId ? updatedRule : rule)) }
    })
    if (!mountedRef.current) {
      return
    }
    if (result.applied) {
      setEditor((current) => {
        const currentKey = current ? (current.mode === 'new' ? NEW_RULE_KEY : current.ruleId) : ''
        return currentKey === submittedKey ? null : current
      })
      requestRulesFocus([ruleEditSelector(outcome.ruleId), '#rules-new-rule'])
      return
    }
    if (outcome.duplicate) {
      reject({ target: 'pattern', message: duplicateMessage })
      return
    }
    if (outcome.missing) {
      setEditor(null)
      setRulesNotice({ message: '这条规则已在别处删除。', tone: 'warning' })
      return
    }
    reject({ target: 'form', message: result.error || '保存规则失败，请稍后重试。' })
  }

  const handleToggleRule = async (ruleId: string, enabled: boolean) => {
    if (rulesLocked || savingRulesRef.current) {
      return
    }
    const result = await mutateRules((currentRules) => (
      currentRules.some((rule) => rule.id === ruleId)
        ? { nextRules: currentRules.map((rule) => (rule.id === ruleId ? { ...rule, enabled } : rule)) }
        : { nextRules: currentRules, applied: false }
    ))
    showRulesError(result.error)
  }

  const handleDeleteRule = async (ruleId: string) => {
    if (rulesLocked || savingRulesRef.current) {
      return
    }
    const index = rules.findIndex((rule) => rule.id === ruleId)
    const position = captureRoutingRulePosition(rules, ruleId)
    if (index < 0 || !position) {
      return
    }
    const neighbour = rules[index + 1] ?? rules[index - 1] ?? null
    if (editor?.mode === 'edit' && editor.ruleId === ruleId) {
      setEditor(null)
      setDraftError(null)
    }
    const removal: { rule: BookmarkRoutingRule | null } = { rule: null }
    const result = await mutateRules((currentRules) => {
      const targetRule = currentRules.find((rule) => rule.id === ruleId)
      if (!targetRule) {
        return { nextRules: currentRules, applied: false }
      }
      removal.rule = targetRule
      return { nextRules: currentRules.filter((rule) => rule.id !== ruleId) }
    }, '删除规则失败，请稍后重试。')
    const removedRule = removal.rule
    if (!result.applied || !removedRule) {
      showRulesError(result.error)
      return
    }
    requestRulesFocus(
      neighbour
        ? [ruleEditSelector(neighbour.id), '#rules-new-rule']
        : ['#rules-new-rule', '#rules-empty-new-rule']
    )
    const restoreRemovedRule = async () => {
      const restored = await mutateRules(
        (currentRules) => ({ nextRules: restoreRoutingRule(currentRules, removedRule, position) }),
        '恢复规则失败，请稍后重试。'
      )
      if (!restored.applied) {
        showOptionsUndoToast({
          title: '恢复规则失败',
          detail: restored.error || '请稍后重试。',
          tone: 'error',
          onUndo: restoreRemovedRule
        })
      }
    }
    showOptionsUndoToast({ title: '已删除规则', detail: describeRule(removedRule), onUndo: restoreRemovedRule })
  }

  const handleMoveRule = async (ruleId: string, direction: 'up' | 'down') => {
    if (rulesLocked || savingRulesRef.current) {
      return
    }
    const list = ruleListRef.current
    const tops = new Map<string, number>()
    if (list && !shouldSkipMotion()) {
      for (const row of list.querySelectorAll<HTMLElement>('[data-rule-row-id]')) {
        tops.set(row.dataset.ruleRowId ?? '', row.offsetTop)
      }
    }
    const movedRow = list?.querySelector<HTMLElement>('[data-rule-row-id="' + CSS.escape(ruleId) + '"]')
    pendingReorderRef.current = {
      ruleId,
      direction,
      hadFocus: Boolean(movedRow?.contains(document.activeElement)),
      tops
    }
    const result = await mutateRules((currentRules) => {
      const reordered = reorderRoutingRules(currentRules, ruleId, direction)
      const changed = reordered.some((rule, ruleIndex) => rule.id !== currentRules[ruleIndex]?.id)
      return { nextRules: changed ? reordered : currentRules, applied: changed }
    })
    if (!result.applied) {
      pendingReorderRef.current = null
      showRulesError(result.error)
    }
  }

  const handleScopeChange = (nextOnlyInbox: boolean) => {
    if (isBusy || nextOnlyInbox === onlyInbox) {
      return
    }
    previewVersionRef.current += 1
    setOnlyInbox(nextOnlyInbox)
    if (previewSnapshotRef.current) {
      setStatusMessage('')
      setStatusTone('neutral')
    }
    updatePreviewSnapshot(null)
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
  if (previewMatches.length > 0) {
    lastPreviewMatchesRef.current = previewMatches
  }
  const listedPreviewMatches = previewMatches.length > 0 ? previewMatches : lastPreviewMatchesRef.current
  const disabledRuleCount = rules.length - enabledRuleCount
  const ruleIndexById = new Map(rules.map((rule, index) => [rule.id, index]))
  const ruleEntries = useListExit(rules, (rule) => rule.id)
  const showEmptyState = !loadingRules && !loadError && rules.length === 0 && editor?.mode !== 'new'
  const visibleStatusText =
    statusMessage || (enabledRuleCount === 0 ? NO_ENABLED_RULE_STATUS : RESTING_STATUS_RESERVE[0])
  const applying = busyAction === 'apply'

  const renderEditor = (key: string) => {
    const keyDraft = drafts[key]
    if (!keyDraft) {
      return null
    }
    return (
      <RoutingRuleEditor
        idPrefix={getEditorIdPrefix(key)}
        mode={key === NEW_RULE_KEY ? 'new' : 'edit'}
        draft={keyDraft}
        folders={folders}
        error={draftError?.key === key ? draftError.error : null}
        disabled={rulesLocked || editorKey !== key}
        onDraftChange={(patch) => updateDraft(key, patch)}
        onSubmit={() => void handleSubmitDraft()}
        onCancel={handleCancelEditor}
      />
    )
  }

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
        className="flow-root outline-none"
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
        className="flow-root outline-none"
        hidden={activeTab !== 'rules'}
      >
        <section ref={rulesCardRef} className={RULES_CARD_CLASS} aria-labelledby="rules-list-title">
          <div className={RULES_CARD_HEADER_CLASS}>
            <div className="min-w-0">
              <h2 id="rules-list-title" className={RULES_CARD_TITLE_CLASS}>
                规则
                {rules.length > 0 ? (
                  <span className="ml-2 font-normal tabular-nums text-ds-text-muted">
                    {rules.length} 条{disabledRuleCount > 0 ? ' · ' + disabledRuleCount + ' 条已停用' : ''}
                  </span>
                ) : null}
              </h2>
              {rules.length > 0 || rulesNotice ? (
                <StatusMessage
                  className={RULES_CARD_HINT_CLASS}
                  reserve={[RULES_HINT]}
                  tone={rulesNotice?.tone ?? 'neutral'}
                >
                  <span className={rulesNotice ? undefined : 'text-ds-text-muted'}>
                    {rulesNotice?.message || RULES_HINT}
                  </span>
                </StatusMessage>
              ) : null}
            </div>
            {rules.length > 0 ? (
              <Button
                id="rules-new-rule"
                size="sm"
                type="button"
                variant="secondary"
                disabled={rulesLocked}
                onClick={() => handleOpenNewRule()}
                className="!px-3 shrink-0"
              >
                <Icon name="Plus" size={14} aria-hidden="true" />
                <span>新建规则</span>
              </Button>
            ) : null}
          </div>

          <MotionDisclosure open={editor?.mode === 'new'}>
            <div className="border-t border-ds-border-subtle px-6 py-4 max-[760px]:px-4">
              {renderEditor(NEW_RULE_KEY)}
            </div>
          </MotionDisclosure>

          {loadError && rules.length === 0 ? (
            <div className="border-t border-ds-border-subtle">
              <EmptyState
                size="card"
                icon="AlertTriangle"
                title="读取规则失败"
                description={loadError}
                live
                actions={
                  <Button size="sm" type="button" variant="secondary" className="!px-3" onClick={() => void loadRules()}>
                    <Icon name="RefreshCw" size={14} aria-hidden="true" />
                    <span>重试</span>
                  </Button>
                }
              />
            </div>
          ) : null}

          {showEmptyState ? (
            <div className="border-t border-ds-border-subtle">
              <EmptyState
                size="card"
                icon="ListChecks"
                title="还没有归类规则"
                description="新收藏的书签会按规则自动移到指定文件夹，并加上标签。"
                actions={
                  <div className="grid justify-items-center gap-3">
                    <Button
                      id="rules-empty-new-rule"
                      size="sm"
                      type="button"
                      variant="primary"
                      disabled={rulesLocked}
                      className="!px-3"
                      onClick={() => handleOpenNewRule()}
                    >
                      <Icon name="Plus" size={14} aria-hidden="true" />
                      <span>新建规则</span>
                    </Button>
                    <div
                      className="flex flex-wrap items-center justify-center gap-2"
                      role="group"
                      aria-labelledby="rules-preset-label"
                    >
                      <span id="rules-preset-label" className="text-xs text-ds-text-muted">从常用网站开始</span>
                      {ROUTING_RULE_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          className={PRESET_CHIP_CLASS}
                          disabled={rulesLocked}
                          onClick={() => handleOpenNewRule(preset)}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>
                }
              />
            </div>
          ) : null}

          {ruleEntries.length > 0 ? (
            <ul ref={ruleListRef} className="relative m-0 list-none p-0" aria-label="规则列表">
              {ruleEntries.map((entry) => {
                const rule = entry.item
                const index = ruleIndexById.get(rule.id) ?? -1
                return (
                  <li key={entry.key} data-rule-row-id={entry.key} className="relative">
                    <div
                      ref={entry.ref}
                      className="t-list-exit"
                      data-exiting={entry.exiting ? 'true' : 'false'}
                      data-entering={enteringRuleIds.has(entry.key) ? 'true' : undefined}
                      inert={entry.exiting || undefined}
                    >
                      <div className="t-list-exit-inner">
                        <RoutingRuleRow
                          rule={rule}
                          target={describeRoutingRuleTarget(rule.targetFolderPath, folders)}
                          editing={editor?.mode === 'edit' && editor.ruleId === rule.id}
                          locked={rulesLocked || entry.exiting}
                          showMove={rules.length > 1}
                          canMoveUp={index > 0}
                          canMoveDown={index >= 0 && index < rules.length - 1}
                          onToggle={(enabled) => void handleToggleRule(rule.id, enabled)}
                          onEdit={() => handleOpenEditRule(rule)}
                          onMove={(direction) => void handleMoveRule(rule.id, direction)}
                          onDelete={() => void handleDeleteRule(rule.id)}
                        >
                          {renderEditor(rule.id)}
                        </RoutingRuleRow>
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
          ) : null}
        </section>

        {rules.length > 0 || lastAppliedUndo || busyAction !== 'idle' ? (
          <section className={RULES_CARD_CLASS} aria-labelledby="rules-run-title">
            <div className={RUN_CARD_HEADER_CLASS}>
              <h2 id="rules-run-title" className={RULES_CARD_TITLE_CLASS}>整理现有书签</h2>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <ToggleGroup
                  aria-label="整理范围"
                  slidingIndicator
                  value={onlyInbox ? 'inbox' : 'all'}
                  disabled={isBusy}
                  className="grid h-8 grid-cols-2"
                  itemClassName="justify-center px-3 text-xs"
                  items={SCOPE_ITEMS}
                  onValueChange={(values) => {
                    const nextScope = values[0]
                    if (nextScope === 'all' || nextScope === 'inbox') {
                      handleScopeChange(nextScope === 'inbox')
                    }
                  }}
                />
                <Button
                  size="sm"
                  type="button"
                  variant="secondary"
                  disabled={applying ? applyStopping : isBusy || enabledRuleCount === 0}
                  onClick={applying ? handleStopRouting : () => void handlePreviewMatches()}
                  className="!px-3"
                >
                  <Icon name={applying ? 'Pause' : 'Search'} size={14} aria-hidden="true" />
                  <StableLabel
                    reserve={RUN_SECONDARY_LABELS}
                    text={applying ? (applyStopping ? '停止中…' : '停止') : busyAction === 'preview' ? '正在预览…' : '预览匹配'}
                  />
                </Button>
                <Button
                  size="sm"
                  type="button"
                  variant="primary"
                  disabled={isBusy || enabledRuleCount === 0 || !previewSnapshot || previewMatches.length === 0}
                  focusableWhenDisabled={applying}
                  onClick={() => void handleExecuteRouting()}
                  className="!px-3"
                >
                  <Icon name="Play" size={14} aria-hidden="true" />
                  <StableLabel reserve={RUN_PRIMARY_LABELS} text={applying ? '正在执行…' : '执行归类'} />
                </Button>
              </div>
            </div>

            <div className="flex min-w-0 items-center gap-3 px-6 pb-4 max-[760px]:px-4">
              <StatusMessage className={STATUS_CLASS} reserve={RESTING_STATUS_RESERVE} tone={statusTone}>
                {visibleStatusText}
              </StatusMessage>
              {lastAppliedUndo || busyAction === 'undo' ? (
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  disabled={isBusy || !lastAppliedUndo}
                  onClick={() => void handleUndoLastRouting()}
                  className="!px-3 shrink-0"
                >
                  <Icon name="RotateCcw" size={14} aria-hidden="true" />
                  <StableLabel
                    reserve={['撤销上次归类', '正在撤销…']}
                    text={busyAction === 'undo' ? '正在撤销…' : '撤销上次归类'}
                  />
                </Button>
              ) : null}
            </div>

            <MotionDisclosure open={previewMatches.length > 0}>
              <ul
                className="m-0 max-h-[420px] list-none overflow-y-auto overscroll-contain border-t border-ds-border-subtle p-0"
                aria-label="匹配预览"
              >
                {listedPreviewMatches.slice(0, visibleLimit).map((match) => (
                  <li key={match.bookmarkId} className={PREVIEW_ROW_CLASS}>
                    <div className="flex min-w-0 items-baseline justify-between gap-3">
                      <strong className="min-w-0 truncate text-sm font-medium leading-5 text-ds-text-primary">
                        {match.title}
                      </strong>
                      <span className="max-w-[40%] shrink-0 truncate text-xs text-ds-text-muted">
                        {describeRule(match.rule)}
                      </span>
                    </div>
                    <span className="mt-1 block truncate font-mono text-xs text-ds-text-muted">{match.url}</span>
                    <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs leading-5 text-ds-text-secondary">
                      {match.needsMove ? (
                        <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                          <Icon name="Folder" size={12} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
                          <span className="truncate">{match.currentPath || '根目录'}</span>
                          <Icon name="ArrowRight" size={12} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
                          <span className="truncate text-ds-text-primary">{match.targetFolderPath}</span>
                          {match.folderWillBeCreated ? (
                            <span className="shrink-0 text-ds-warning">（将新建）</span>
                          ) : null}
                        </span>
                      ) : null}
                      {match.needsTags ? (
                        <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                          <Icon name="Tag" size={12} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
                          <span className="truncate text-ds-success-text">+{match.addTags.join(' +')}</span>
                        </span>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
              {listedPreviewMatches.length > visibleLimit ? (
                <div className="flex items-center justify-center border-t border-ds-border-subtle px-4 py-3">
                  <Button
                    size="sm"
                    type="button"
                    variant="ghost"
                    onClick={() => setVisibleLimit((current) => current + PREVIEW_PAGE_SIZE)}
                    className="!px-3"
                  >
                    加载更多（剩余 {listedPreviewMatches.length - visibleLimit} 条）
                  </Button>
                </div>
              ) : null}
            </MotionDisclosure>
          </section>
        ) : null}
      </div>
    </div>
  )
}

function RoutingRuleRow({
  rule,
  target,
  editing,
  locked,
  showMove,
  canMoveUp,
  canMoveDown,
  onToggle,
  onEdit,
  onMove,
  onDelete,
  children
}: {
  rule: BookmarkRoutingRule
  target: ReturnType<typeof describeRoutingRuleTarget>
  editing: boolean
  locked: boolean
  showMove: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  onToggle: (enabled: boolean) => void
  onEdit: () => void
  onMove: (direction: 'up' | 'down') => void
  onDelete: () => void
  children: ReactNode
}) {
  const summary = describeRule(rule)
  const menuActions: OptionMenuAction[] = [
    ...(showMove
      ? [
          { id: 'up', label: '上移', icon: 'ArrowUp', disabled: locked || !canMoveUp, onSelect: () => onMove('up') },
          { id: 'down', label: '下移', icon: 'ArrowDown', disabled: locked || !canMoveDown, onSelect: () => onMove('down') }
        ] satisfies OptionMenuAction[]
      : []),
    { id: 'delete', label: '删除', icon: 'Trash2', danger: true, separatorBefore: showMove, disabled: locked, onSelect: onDelete }
  ]
  return (
    <div className={cx(RULE_ROW_CLASS, editing ? 'bg-ds-hover/40' : 'bg-ds-surface-1 hover:bg-ds-hover/65')}>
      <div className="flex min-w-0 items-start gap-3">
        <div className="pt-1">
          <SwitchControl
            checked={rule.enabled}
            disabled={locked}
            aria-label={'启用规则：' + summary}
            onCheckedChange={(checked) => onToggle(Boolean(checked))}
          />
        </div>
        <button
          type="button"
          data-rule-edit={rule.id}
          disabled={locked}
          aria-label={'编辑规则：' + summary}
          className="min-w-0 flex-1 cursor-pointer rounded-ds-sm text-left outline-none focus-visible:shadow-ds-focus disabled:cursor-default"
          onClick={onEdit}
        >
          <span
            className={cx(
              'block truncate text-sm leading-6 transition-colors duration-ds-fast ease-ds-standard',
              rule.enabled ? 'text-ds-text-primary' : 'text-ds-text-muted'
            )}
          >
            <span className={rule.enabled ? 'text-ds-text-secondary' : undefined}>
              {describeRoutingRuleCondition(rule)}
            </span>{' '}
            <span className="font-medium">{rule.pattern}</span>
          </span>
          <span className="mt-1 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs leading-5 text-ds-text-muted">
            {target ? (
              <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                <Icon name={target.exists ? 'Folder' : 'FolderPlus'} size={12} className="shrink-0" aria-hidden="true" />
                <span className="truncate text-ds-text-secondary">{target.path}</span>
                {target.exists ? null : <span className="shrink-0">（将新建）</span>}
              </span>
            ) : null}
            {rule.addTags.length > 0 ? (
              <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                <Icon name="Tag" size={12} className="shrink-0" aria-hidden="true" />
                <span className="truncate text-ds-text-secondary">{rule.addTags.join('、')}</span>
              </span>
            ) : null}
          </span>
        </button>
        <div className={cx(RULE_ACTIONS_CLASS, 'max-[640px]:hidden')}>
          {showMove ? (
            <>
              <Button
                size="icon-sm"
                type="button"
                variant="ghost"
                data-rule-move={rule.id + ':up'}
                disabled={locked || !canMoveUp}
                aria-label={'上移规则：' + summary}
                title="上移"
                className={canMoveUp ? undefined : 'invisible'}
                onClick={() => onMove('up')}
              >
                <Icon name="ArrowUp" size={14} aria-hidden="true" />
              </Button>
              <Button
                size="icon-sm"
                type="button"
                variant="ghost"
                data-rule-move={rule.id + ':down'}
                disabled={locked || !canMoveDown}
                aria-label={'下移规则：' + summary}
                title="下移"
                className={canMoveDown ? undefined : 'invisible'}
                onClick={() => onMove('down')}
              >
                <Icon name="ArrowDown" size={14} aria-hidden="true" />
              </Button>
            </>
          ) : null}
          <Button
            size="icon-sm"
            type="button"
            variant="ghost"
            disabled={locked}
            aria-label={'删除规则：' + summary}
            title="删除"
            className="hover:text-ds-danger-text"
            onClick={onDelete}
          >
            <Icon name="Trash2" size={14} aria-hidden="true" />
          </Button>
        </div>
        <div className="hidden shrink-0 max-[640px]:block">
          <OptionActionsMenu actions={menuActions} label={'更多操作：' + summary} iconOnly triggerVariant="ghost" />
        </div>
      </div>
      <MotionDisclosure open={editing}>
        <div className="pt-4 pl-14 max-[640px]:pl-0">{children}</div>
      </MotionDisclosure>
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
