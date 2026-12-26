import type { InboxSettings, InboxState } from '../../shared/inbox.js'
import type { BookmarkRecord, FolderRecord } from '../../shared/types.js'

export const T12A_SCOPE_GROUP_ARIA = '整理范围'
export const T12A_SCOPE_ALL_ARIA = '整理范围：全部书签，按已启用规则扫描书签库中的全部书签'
export const T12A_SCOPE_INBOX_ARIA = '整理范围：待整理，仅扫描待整理清单中的书签'
export const T12A_SCOPE_ALL_DESC = '当前范围：全部书签（共 {count} 条），将先预览匹配结果再执行。'
export const T12A_SCOPE_INBOX_DESC = '当前范围：仅待整理书签（共 {count} 条），不会改动其他文件夹中的书签。'
export const T12A_SCOPE_INBOX_EMPTY_DESC = '当前范围：待整理（0 条），暂无可扫描的待整理书签。'
export const T12A_SCOPE_SWITCH_LIVE = '已将整理范围切换为{scope}。'

export const DOMAIN_RULES_NEW_RULE_KEY = 'new'

export interface DomainRulesScopeItem {
  attributes: { 'aria-label': string }
  label: string
  value: 'all' | 'inbox'
}

export const DOMAIN_RULES_SCOPE_ITEMS: DomainRulesScopeItem[] = [
  { value: 'all', label: '全部书签', attributes: { 'aria-label': T12A_SCOPE_ALL_ARIA } },
  { value: 'inbox', label: '待整理', attributes: { 'aria-label': T12A_SCOPE_INBOX_ARIA } }
]

export const DOMAIN_RULES_SCOPE_DESC_RESERVE = [
  T12A_SCOPE_ALL_DESC.replace('{count}', '9999'),
  T12A_SCOPE_INBOX_DESC.replace('{count}', '9999'),
  T12A_SCOPE_INBOX_EMPTY_DESC
] as const

export interface DomainRulesScopeCounts {
  all: number | null
  inbox: number | null
}

export type DomainRulesScopeDescription =
  | { kind: 'empty'; text: string }
  | { kind: 'count'; count: number; prefix: string; suffix: string }

function splitCountTemplate(template: string): [string, string] {
  const marker = '{count}'
  const idx = template.indexOf(marker)
  if (idx < 0) return [template, '']
  return [template.slice(0, idx), template.slice(idx + marker.length)]
}

const [ALL_DESC_PREFIX, ALL_DESC_SUFFIX] = splitCountTemplate(T12A_SCOPE_ALL_DESC)
const [INBOX_DESC_PREFIX, INBOX_DESC_SUFFIX] = splitCountTemplate(T12A_SCOPE_INBOX_DESC)

export function resolveDomainRulesScopeDescription(
  onlyInbox: boolean,
  counts: DomainRulesScopeCounts | null
): DomainRulesScopeDescription | null {
  if (!counts) return null
  if (onlyInbox) {
    if (counts.inbox === null) return null
    if (counts.inbox <= 0) {
      return { kind: 'empty', text: T12A_SCOPE_INBOX_EMPTY_DESC }
    }
    return { kind: 'count', count: counts.inbox, prefix: INBOX_DESC_PREFIX, suffix: INBOX_DESC_SUFFIX }
  }
  if (counts.all === null) return null
  return { kind: 'count', count: counts.all, prefix: ALL_DESC_PREFIX, suffix: ALL_DESC_SUFFIX }
}

export function formatDomainRulesScopeDescriptionText(
  onlyInbox: boolean,
  counts: DomainRulesScopeCounts | null
): string {
  const resolved = resolveDomainRulesScopeDescription(onlyInbox, counts)
  if (!resolved) return ''
  return resolved.kind === 'empty'
    ? resolved.text
    : `${resolved.prefix}${resolved.count}${resolved.suffix}`
}

export function formatDomainRulesScopeSwitchLive(onlyInbox: boolean): string {
  const scopeLabel = onlyInbox ? '待整理' : '全部书签'
  return T12A_SCOPE_SWITCH_LIVE.replace('{scope}', scopeLabel)
}

export interface DomainRulesScopeSnapshotDeps {
  collectPendingInboxBookmarkIds: (
    bookmarks: readonly BookmarkRecord[],
    folders: readonly FolderRecord[],
    inboxState: InboxState | null,
    inboxSettings: InboxSettings | null
  ) => Set<string>
  loadBookmarksSnapshot: () => Promise<{ extracted: { bookmarks: BookmarkRecord[]; folders: FolderRecord[] } }>
  loadInboxSettings: () => Promise<InboxSettings>
  loadInboxState: () => Promise<InboxState>
  warn?: (message: string, error: unknown) => void
}

export async function loadDomainRulesScopeSnapshot(
  deps: DomainRulesScopeSnapshotDeps
): Promise<{ counts: DomainRulesScopeCounts; folders: FolderRecord[] }> {
  const warn = deps.warn ?? ((message, error) => console.warn(message, error))
  let inboxLoadFailed = false
  const [snapshot, inboxState, inboxSettings] = await Promise.all([
    deps.loadBookmarksSnapshot(),
    deps.loadInboxState().catch((error) => {
      inboxLoadFailed = true
      warn('[Curator] 读取待整理清单状态失败', error)
      return null
    }),
    deps.loadInboxSettings().catch((error) => {
      inboxLoadFailed = true
      warn('[Curator] 读取待整理清单设置失败', error)
      return null
    })
  ])
  const { bookmarks, folders } = snapshot.extracted
  if (inboxLoadFailed) {
    return {
      folders,
      counts: { all: bookmarks.length, inbox: null }
    }
  }
  const pendingIds = deps.collectPendingInboxBookmarkIds(bookmarks, folders, inboxState, inboxSettings)
  let inboxCount = 0
  for (const bookmark of bookmarks) {
    if (pendingIds.has(bookmark.id)) inboxCount += 1
  }
  return {
    folders,
    counts: { all: bookmarks.length, inbox: inboxCount }
  }
}

type InboxLoaders = Pick<DomainRulesScopeSnapshotDeps, 'loadInboxSettings' | 'loadInboxState'>

export class InboxScopeReadError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause || '预览匹配失败，请稍后重试。'), { cause })
    this.name = 'InboxScopeReadError'
  }
}

/** Turns any failure of a scope read into the one error that ends the whole batch. */
export async function readScopeSource<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (error) {
    throw new InboxScopeReadError(error)
  }
}

async function loadStrictInbox(deps: InboxLoaders): Promise<[InboxState, InboxSettings]> {
  const [state, settings] = await readScopeSource(() => Promise.all([deps.loadInboxState(), deps.loadInboxSettings()]))
  if (!state || !settings) {
    throw new InboxScopeReadError('预览匹配失败，请稍后重试。')
  }
  return [state, settings]
}

export interface DomainRulesPreviewScopeDeps extends InboxLoaders {
  bookmarks: readonly BookmarkRecord[]
  collectPendingInboxBookmarkIds: DomainRulesScopeSnapshotDeps['collectPendingInboxBookmarkIds']
  folders: readonly FolderRecord[]
  onlyInbox: boolean
}

export async function loadDomainRulesPreviewScope(
  deps: DomainRulesPreviewScopeDeps
): Promise<{ inboxCount: number; scopedBookmarks: BookmarkRecord[] }> {
  if (!deps.onlyInbox) {
    return { scopedBookmarks: [...deps.bookmarks], inboxCount: 0 }
  }
  const inboxIds = deps.collectPendingInboxBookmarkIds(deps.bookmarks, deps.folders, ...await loadStrictInbox(deps))
  return {
    scopedBookmarks: deps.bookmarks.filter((bookmark) => inboxIds.has(bookmark.id)),
    inboxCount: inboxIds.size
  }
}

export class InboxScopeMembershipLostError extends Error {
  readonly bookmarkId: string
  constructor(bookmarkId: string) {
    super(`Bookmark ${bookmarkId} is no longer in inbox scope`)
    this.name = 'InboxScopeMembershipLostError'
    this.bookmarkId = bookmarkId
  }
}

interface ScopeTree {
  bookmarks: readonly BookmarkRecord[]
  folders: readonly FolderRecord[]
}

export interface DomainRulesInboxExecutionGuardDeps extends InboxLoaders {
  collectPendingInboxBookmarkIds: DomainRulesScopeSnapshotDeps['collectPendingInboxBookmarkIds']
  /** Bumped synchronously by every inbox storage change. */
  getInboxEpoch: () => number
  initialBookmarks: readonly BookmarkRecord[]
  initialFolders: readonly FolderRecord[]
  /** Must read the browser's tree now, never a cached or shared in-flight one. */
  loadLiveTree: () => Promise<ScopeTree>
  /** Holds the storage lock every inbox list writer takes. */
  runExclusive: <T>(task: () => Promise<T>) => Promise<T>
}

interface ScopedTagTarget {
  bookmarkId?: unknown
  id?: unknown
}

export interface DomainRulesInboxExecutionGuard {
  filterTagTargets<T extends ScopedTagTarget>(
    targets: readonly T[]
  ): Promise<{ eligible: T[]; skippedCount: number; skippedIds: string[] }>
  isBookmarkEligible(bookmarkId: string): Promise<boolean>
  markMovedInBatch(bookmarkId: string, targetFolderId: string): void
  writeIfEligible<T>(bookmarkId: string, write: () => Promise<T>): Promise<T>
}

function getTagTargetId(target: ScopedTagTarget): string {
  return String(target.id ?? target.bookmarkId ?? '').trim()
}

export function createDomainRulesInboxExecutionGuard(
  deps: DomainRulesInboxExecutionGuardDeps
): DomainRulesInboxExecutionGuard {
  const batchTargetById = new Map<string, string>()
  const initialTree: ScopeTree = { bookmarks: deps.initialBookmarks, folders: deps.initialFolders }

  /**
   * The tree is read last so no folder move can slip in behind it; a list change meanwhile restarts the read.
   * A bookmark must exist in that tree, and its pre-batch scope only counts while it stays where this batch put it.
   */
  const readScope = async (): Promise<(bookmarkId: string) => boolean> => {
    let epoch: number
    let inbox: [InboxState, InboxSettings]
    let liveTree: ScopeTree
    do {
      epoch = deps.getInboxEpoch()
      inbox = await loadStrictInbox(deps)
      liveTree = await readScopeSource(deps.loadLiveTree)
    } while (epoch !== deps.getInboxEpoch())
    const collect = (tree: ScopeTree) => deps.collectPendingInboxBookmarkIds(tree.bookmarks, tree.folders, ...inbox)
    const liveIds = collect(liveTree)
    const initialIds = batchTargetById.size > 0 ? collect(initialTree) : liveIds
    const liveParentById = new Map(liveTree.bookmarks.map((bookmark) => [bookmark.id, bookmark.parentId]))
    return (bookmarkId) => {
      const parentId = liveParentById.get(bookmarkId)
      if (parentId === undefined) return false
      return liveIds.has(bookmarkId) || (batchTargetById.get(bookmarkId) === parentId && initialIds.has(bookmarkId))
    }
  }

  const isBookmarkEligible = async (bookmarkId: string) => (await readScope())(bookmarkId)

  return {
    isBookmarkEligible,
    markMovedInBatch(bookmarkId, targetFolderId) {
      batchTargetById.set(bookmarkId, targetFolderId)
    },
    writeIfEligible(bookmarkId, write) {
      return deps.runExclusive(async () => {
        if (!(await isBookmarkEligible(bookmarkId))) {
          throw new InboxScopeMembershipLostError(bookmarkId)
        }
        return write()
      })
    },
    async filterTagTargets(targets) {
      if (targets.length === 0) return { eligible: [], skippedCount: 0, skippedIds: [] }
      const isInScope = await readScope()
      const eligible = targets.filter((target) => isInScope(getTagTargetId(target)))
      const skippedIds = targets.map(getTagTargetId).filter((bookmarkId) => !isInScope(bookmarkId))
      return { eligible, skippedCount: skippedIds.length, skippedIds }
    }
  }
}

export interface InboxChangeInvalidationInput {
  committedSnapshotOnlyInbox: boolean
  hasCommittedSnapshot: boolean
  inFlightPreviewOnlyInbox: boolean
  isMutating?: boolean
  onlyInbox: boolean
}

export function resolveInboxChangeInvalidation(input: InboxChangeInvalidationInput): {
  clearSnapshot: boolean
  clearStatus: boolean
  invalidatePreview: boolean
} {
  if (input.isMutating) {
    return { invalidatePreview: false, clearStatus: false, clearSnapshot: false }
  }
  const invalidatePreview =
    input.onlyInbox ||
    (input.hasCommittedSnapshot && input.committedSnapshotOnlyInbox) ||
    input.inFlightPreviewOnlyInbox
  const clearSnapshot = input.hasCommittedSnapshot && input.committedSnapshotOnlyInbox
  const clearStatus = clearSnapshot || input.inFlightPreviewOnlyInbox
  return { invalidatePreview, clearStatus, clearSnapshot }
}

export async function resolveScopedActionableTagGroups<
  T extends ScopedTagTarget & { url?: string },
  R extends { manualTags?: string[]; url?: string }
>(deps: {
  getEffectiveTags: (record: R | undefined) => string[]
  groups: Iterable<{ tags: string[]; targets: T[] }>
  inboxGuard: DomainRulesInboxExecutionGuard | null
  maxTags: number
  normalizeTags: (tags: readonly string[]) => string[]
  tagRecords: Record<string, R | undefined>
}): Promise<{
  scopedGroups: Array<{ tags: string[]; targets: T[] }>
  skippedCount: number
  skippedIds: string[]
  truncatedCount: number
}> {
  const actionableGroups: Array<{ tags: string[]; targets: T[] }> = []
  let truncatedCount = 0
  for (const group of deps.groups) {
    const normalizedGroupTags = deps.normalizeTags(group.tags)
    if (!normalizedGroupTags.length) continue
    const actionableTargets: T[] = []
    const seenTargetIds = new Set<string>()
    for (const target of group.targets) {
      const bookmarkId = getTagTargetId(target)
      if (!bookmarkId || seenTargetIds.has(bookmarkId)) continue
      seenTargetIds.add(bookmarkId)
      const existingRecord = deps.tagRecords[bookmarkId]
      const url = target.url || existingRecord?.url || ''
      if (!url) continue
      const baseTags = existingRecord?.manualTags?.length
        ? deps.normalizeTags(existingRecord.manualTags)
        : deps.getEffectiveTags(existingRecord)
      const baseTagKeys = new Set(baseTags.map((tag) => tag.toLowerCase()))
      const missingTags = normalizedGroupTags.filter((tag) => !baseTagKeys.has(tag.toLowerCase()))
      if (!missingTags.length) continue
      if (baseTags.length >= deps.maxTags) {
        truncatedCount += 1
        continue
      }
      actionableTargets.push(target)
    }
    if (actionableTargets.length > 0) {
      actionableGroups.push({ tags: normalizedGroupTags, targets: actionableTargets })
    }
  }
  const scopedGroups: Array<{ tags: string[]; targets: T[] }> = []
  const skippedIds: string[] = []
  for (const group of actionableGroups) {
    if (!deps.inboxGuard) {
      scopedGroups.push(group)
      continue
    }
    const filtered = await deps.inboxGuard.filterTagTargets(group.targets)
    skippedIds.push(...filtered.skippedIds)
    if (filtered.eligible.length > 0) {
      scopedGroups.push({ tags: group.tags, targets: filtered.eligible })
    }
  }
  return { scopedGroups, skippedCount: skippedIds.length, skippedIds, truncatedCount }
}

export function buildDomainRulesApplySummary(counts: {
  createdFolderCount: number
  movedCount: number
  skippedCount: number
  taggedCount: number
  truncatedTagCount: number
}): string {
  const parts: string[] = []
  if (counts.movedCount > 0) parts.push(`移动 ${counts.movedCount} 条书签`)
  if (counts.createdFolderCount > 0) parts.push(`新建 ${counts.createdFolderCount} 个目录`)
  if (counts.taggedCount > 0) parts.push(`为 ${counts.taggedCount} 条书签补充标签`)
  if (counts.truncatedTagCount > 0) parts.push(`${counts.truncatedTagCount} 条因 12 标签上限被截断`)
  if (counts.skippedCount > 0) parts.push(`已跳过 ${counts.skippedCount} 条已变更或已删除的书签`)
  return parts.length > 0 ? parts.join('，') : '无需变更'
}

export function getDomainRulesEditorIdPrefix(editorKey: string): string {
  return editorKey === DOMAIN_RULES_NEW_RULE_KEY ? 'rules-new' : 'rules-edit-' + editorKey
}

export function ruleEditSelector(ruleId: string): string {
  return '[data-rule-edit="' + CSS.escape(ruleId) + '"]'
}

export function ruleMoveSelector(ruleId: string, direction: 'up' | 'down'): string {
  return '[data-rule-move="' + CSS.escape(ruleId + ':' + direction) + '"]'
}

export function editorPatternSelector(editorKey: string): string {
  return '[id="' + CSS.escape(getDomainRulesEditorIdPrefix(editorKey) + '-pattern') + '"]'
}

export function buildBookmarkTreeUndoIndex(roots: readonly chrome.bookmarks.BookmarkTreeNode[]): {
  nodeById: Map<string, chrome.bookmarks.BookmarkTreeNode>
  childCountByParentId: Map<string, number>
} {
  const nodeById = new Map<string, chrome.bookmarks.BookmarkTreeNode>()
  const childCountByParentId = new Map<string, number>()
  const pendingNodes = [...roots]

  while (pendingNodes.length > 0) {
    const currentNode = pendingNodes.pop()
    if (!currentNode) continue
    const nodeId = String(currentNode.id || '').trim()
    if (nodeId) nodeById.set(nodeId, currentNode)
    if (typeof currentNode.url !== 'string') {
      const children = Array.isArray(currentNode.children) ? currentNode.children : []
      if (nodeId) childCountByParentId.set(nodeId, children.length)
      if (children.length > 0) pendingNodes.push(...children)
    }
  }

  return { nodeById, childCountByParentId }
}
