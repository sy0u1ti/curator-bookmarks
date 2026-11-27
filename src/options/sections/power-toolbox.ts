import { validateManagedTargetTag } from '../../shared/tag-manager.js'
import { splitBookmarkPath } from '../../shared/bookmark-path.js'
import {
  BOOKMARK_TAG_TAGS_LIMIT,
  getEffectiveBookmarkTags,
  loadBookmarkTagIndex,
  normalizeBookmarkTags,
  type BookmarkTagIndex
} from '../../shared/bookmark-tags.js'
import { extractBookmarkData } from '../../shared/bookmark-tree.js'
import { createBookmark, getBookmarkTree } from '../../shared/bookmarks-api.js'
import { BOOKMARKS_BAR_ID } from '../../shared/constants.js'
import type {
  BookmarkRoutingRule,
  RoutingRuleField,
  RoutingRuleMatch,
  RoutingRuleOperator
} from '../../shared/domain-rules.js'
import {
  isInboxItemPending,
  loadInboxSettings,
  loadInboxState,
  type InboxSettings,
  type InboxState
} from '../../shared/inbox.js'
import { extractDomain } from '../../shared/text.js'
import type { BookmarkRecord, ExtractedBookmarkData, FolderRecord } from '../../shared/types.js'

export const STALE_BOOKMARK_DAYS_THRESHOLD = 180
export const STALE_BOOKMARKS_LIMIT = 12

const MS_PER_DAY = 24 * 60 * 60 * 1000
const RECENT_BOOKMARK_DAYS_WINDOW = 30

export interface BookmarkInsightInputRecord {
  id: string
  title: string
  url: string
  domain?: string
  path?: string
  dateAdded?: number
}

export interface StaleBookmarkSummaryItem {
  id: string
  title: string
  url: string
  domain: string
  folderPath: string
  ageDays: number
}

export interface BookmarkInsightsSummary {
  totalCount: number
  uniqueDomainCount: number
  addedLast30Days: number
  staleCount: number
  staleBookmarks: StaleBookmarkSummaryItem[]
}

export interface PowerToolboxLibrarySnapshot {
  extracted: ExtractedBookmarkData
  tagIndex: BookmarkTagIndex
  inboxState: InboxState | null
  inboxSettings: InboxSettings | null
  loadedAt: number
}

export interface PowerToolboxBookmarksOnlySnapshot {
  extracted: ExtractedBookmarkData
  loadedAt: number
}

export interface RoutingRulePreset {
  id: string
  label: string
  name: string
  field: RoutingRuleField
  operator: RoutingRuleOperator
  pattern: string
  targetFolderPath: string
  addTags: string[]
}

export const ROUTING_RULE_PRESETS: readonly RoutingRulePreset[] = [
  {
    id: 'preset-github',
    label: 'GitHub -> 开发/GitHub',
    name: 'GitHub 项目归类',
    field: 'domain',
    operator: 'equals',
    pattern: 'github.com',
    targetFolderPath: '开发/GitHub',
    addTags: ['GitHub', '开源']
  },
  {
    id: 'preset-bilibili',
    label: 'Bilibili -> 视频收藏',
    name: 'Bilibili 视频归类',
    field: 'domain',
    operator: 'contains',
    pattern: 'bilibili.com',
    targetFolderPath: '视频收藏',
    addTags: ['视频', 'Bilibili']
  },
  {
    id: 'preset-youtube',
    label: 'YouTube -> 视频收藏',
    name: 'YouTube 视频归类',
    field: 'domain',
    operator: 'contains',
    pattern: 'youtube.com',
    targetFolderPath: '视频收藏',
    addTags: ['视频', 'YouTube']
  },
  {
    id: 'preset-mdn',
    label: 'MDN -> 文档参考',
    name: 'MDN 文档归类',
    field: 'domain',
    operator: 'contains',
    pattern: 'developer.mozilla.org',
    targetFolderPath: '文档参考',
    addTags: ['文档', '前端']
  }
]

export async function loadPowerToolboxBookmarksOnlySnapshot(): Promise<PowerToolboxBookmarksOnlySnapshot> {
  const tree = await getBookmarkTree()
  const extracted = extractBookmarkData(tree[0])
  return {
    extracted,
    loadedAt: Date.now()
  }
}

export async function loadPowerToolboxLibrarySnapshot(options?: {
  includeInbox?: boolean
}): Promise<PowerToolboxLibrarySnapshot> {
  const tree = await getBookmarkTree()
  const extracted = extractBookmarkData(tree[0])
  const tagIndex = await loadBookmarkTagIndex()

  let inboxState: InboxState | null = null
  let inboxSettings: InboxSettings | null = null
  if (options?.includeInbox) {
    const [loadedInboxState, loadedInboxSettings] = await Promise.all([
      loadInboxState().catch(() => null),
      loadInboxSettings().catch(() => null)
    ])
    inboxState = loadedInboxState
    inboxSettings = loadedInboxSettings
  }

  return {
    extracted,
    tagIndex,
    inboxState,
    inboxSettings,
    loadedAt: Date.now()
  }
}

export function buildEffectiveTagsByBookmarkId(
  tagIndex: BookmarkTagIndex
): Record<string, string[]> {
  const result: Record<string, string[]> = {}
  for (const [bookmarkId, record] of Object.entries(tagIndex.records)) {
    const tags = getEffectiveBookmarkTags(record)
    if (tags.length > 0) {
      result[bookmarkId] = tags
    }
  }
  return result
}

export function collectPendingInboxBookmarkIds(
  bookmarks: readonly BookmarkRecord[],
  folders: readonly FolderRecord[],
  inboxState: InboxState | null,
  inboxSettings: InboxSettings | null
): Set<string> {
  const pendingIds = new Set<string>()
  const inboxFolderIds = new Set<string>()

  if (inboxState) {
    if (inboxState.folderId) {
      inboxFolderIds.add(inboxState.folderId)
    }
    for (const item of inboxState.items) {
      if (isInboxItemPending(item) && item.bookmarkId) {
        pendingIds.add(item.bookmarkId)
      }
    }
  }

  const configuredFolderTitle = String(inboxSettings?.folderTitle || '').trim().toLowerCase()
  if (configuredFolderTitle) {
    for (const folder of folders) {
      if (folder.title.trim().toLowerCase() === configuredFolderTitle) {
        inboxFolderIds.add(folder.id)
      }
    }
  }

  if (inboxFolderIds.size > 0) {
    for (const bookmark of bookmarks) {
      if (
        inboxFolderIds.has(bookmark.parentId) ||
        bookmark.ancestorIds.some((ancestorId) => inboxFolderIds.has(ancestorId))
      ) {
        pendingIds.add(bookmark.id)
      }
    }
  }

  return pendingIds
}

function normalizePathLookupKey(segments: readonly string[]): string {
  return segments
    .map((segment) => segment.replace(/\s+/g, ' ').trim().toLowerCase())
    .filter(Boolean)
    .join('\u0000')
}

function findRootFolders(folders: readonly FolderRecord[]): FolderRecord[] {
  return folders.filter((folder) => folder.depth === 1)
}

function findDefaultCreationRoot(folders: readonly FolderRecord[]): FolderRecord | null {
  const bookmarksBar = folders.find((folder) => folder.id === BOOKMARKS_BAR_ID)
  if (bookmarksBar) {
    return bookmarksBar
  }
  return findRootFolders(folders)[0] ?? null
}

function findExistingFolderBySegments(
  segments: readonly string[],
  folders: readonly FolderRecord[]
): FolderRecord | null {
  const targetKey = normalizePathLookupKey(segments)
  if (!targetKey) {
    return null
  }

  for (const folder of folders) {
    const folderSegments = splitBookmarkPath(folder.path || folder.title)
    if (normalizePathLookupKey(folderSegments) === targetKey) {
      return folder
    }
  }

  return null
}

export function resolveRuleTargetFolder(
  targetFolderPath: string,
  folders: readonly FolderRecord[]
): {
  resolvedPath: string
  existingFolder: FolderRecord | null
  creationRootId: string
  creationRootTitle: string
  segmentsToWalk: string[]
} {
  const rawSegments = splitBookmarkPath(targetFolderPath)
  const defaultRoot = findDefaultCreationRoot(folders)
  const defaultRootId = defaultRoot?.id || BOOKMARKS_BAR_ID
  const defaultRootTitle = defaultRoot?.title || ''

  if (rawSegments.length === 0) {
    return {
      resolvedPath: '',
      existingFolder: null,
      creationRootId: defaultRootId,
      creationRootTitle: defaultRootTitle,
      segmentsToWalk: []
    }
  }

  const exactMatch = findExistingFolderBySegments(rawSegments, folders)
  if (exactMatch) {
    return {
      resolvedPath: exactMatch.path || exactMatch.title,
      existingFolder: exactMatch,
      creationRootId: exactMatch.id,
      creationRootTitle: exactMatch.title,
      segmentsToWalk: []
    }
  }

  const rootFolders = findRootFolders(folders)
  const firstSegmentKey = rawSegments[0].toLowerCase()
  const matchedRoot = rootFolders.find(
    (folder) => folder.title.trim().toLowerCase() === firstSegmentKey
  )
  if (matchedRoot) {
    const subSegments = rawSegments.slice(1)
    const resolvedSegments = [matchedRoot.title, ...subSegments]
    const matchedUnderRoot = findExistingFolderBySegments(resolvedSegments, folders)
    return {
      resolvedPath: matchedUnderRoot?.path || resolvedSegments.join(' / '),
      existingFolder: matchedUnderRoot,
      creationRootId: matchedRoot.id,
      creationRootTitle: matchedRoot.title,
      segmentsToWalk: subSegments
    }
  }

  for (const rootFolder of rootFolders) {
    const candidateMatch = findExistingFolderBySegments([rootFolder.title, ...rawSegments], folders)
    if (candidateMatch) {
      return {
        resolvedPath: candidateMatch.path || candidateMatch.title,
        existingFolder: candidateMatch,
        creationRootId: rootFolder.id,
        creationRootTitle: rootFolder.title,
        segmentsToWalk: rawSegments
      }
    }
  }

  const resolvedSegments = defaultRootTitle ? [defaultRootTitle, ...rawSegments] : rawSegments
  return {
    resolvedPath: resolvedSegments.join(' / '),
    existingFolder: null,
    creationRootId: defaultRootId,
    creationRootTitle: defaultRootTitle,
    segmentsToWalk: rawSegments
  }
}

export function resolveRulesForPlanning(
  rules: readonly BookmarkRoutingRule[],
  folders: readonly FolderRecord[]
): BookmarkRoutingRule[] {
  return rules.map((rule) => {
    if (!rule.targetFolderPath.trim()) {
      return rule
    }
    const resolution = resolveRuleTargetFolder(rule.targetFolderPath, folders)
    return {
      ...rule,
      targetFolderPath: resolution.resolvedPath || rule.targetFolderPath
    }
  })
}

export async function ensureRoutingFolderPath(
  targetFolderPath: string,
  folders: FolderRecord[],
  folderIdCache: Map<string, string>,
  createFolderFn: (details: { parentId: string; title: string }) => Promise<{ id: string }> = createBookmark
): Promise<{ folderId: string; createdCount: number }> {
  const resolution = resolveRuleTargetFolder(targetFolderPath, folders)
  const fullCacheKey = normalizePathLookupKey(splitBookmarkPath(resolution.resolvedPath))

  if (fullCacheKey && folderIdCache.has(fullCacheKey)) {
    return {
      folderId: folderIdCache.get(fullCacheKey) as string,
      createdCount: 0
    }
  }

  if (resolution.existingFolder) {
    if (fullCacheKey) {
      folderIdCache.set(fullCacheKey, resolution.existingFolder.id)
    }
    return {
      folderId: resolution.existingFolder.id,
      createdCount: 0
    }
  }

  let currentParentId = resolution.creationRootId
  const walkedSegments = resolution.creationRootTitle ? [resolution.creationRootTitle] : []
  let createdCount = 0

  for (const segment of resolution.segmentsToWalk) {
    walkedSegments.push(segment)
    const prefixKey = normalizePathLookupKey(walkedSegments)

    if (prefixKey && folderIdCache.has(prefixKey)) {
      currentParentId = folderIdCache.get(prefixKey) as string
      continue
    }

    const existingPrefix = findExistingFolderBySegments(walkedSegments, folders)
    if (existingPrefix) {
      currentParentId = existingPrefix.id
      if (prefixKey) {
        folderIdCache.set(prefixKey, existingPrefix.id)
      }
      continue
    }

    const createdNode = await createFolderFn({
      parentId: currentParentId,
      title: segment
    })
    const createdId = String(createdNode.id)
    const createdPath = walkedSegments.join(' / ')

    folders.push({
      id: createdId,
      title: segment,
      path: createdPath,
      normalizedTitle: segment.toLowerCase(),
      normalizedPath: createdPath.toLowerCase(),
      depth: walkedSegments.length,
      folderCount: 0,
      bookmarkCount: 0
    })

    if (prefixKey) {
      folderIdCache.set(prefixKey, createdId)
    }
    currentParentId = createdId
    createdCount += 1
  }

  if (fullCacheKey) {
    folderIdCache.set(fullCacheKey, currentParentId)
  }

  return {
    folderId: currentParentId,
    createdCount
  }
}

export function parseRuleTagsInput(rawInput: string): string[] {
  const rawTokens = String(rawInput ?? '').split(/[,，、;；\n]+/g)
  return normalizeBookmarkTags(rawTokens)
}

export function filterRoutingMatchesForTagCap(
  matches: readonly RoutingRuleMatch[],
  existingTagsByBookmarkId: Readonly<Record<string, readonly string[]>>,
  maxTags: number = BOOKMARK_TAG_TAGS_LIMIT
): RoutingRuleMatch[] {
  const filtered: RoutingRuleMatch[] = []
  const limit = Math.max(0, Math.floor(maxTags))

  for (const match of matches) {
    if (!match.needsTags) {
      if (match.needsMove) {
        filtered.push(match)
      }
      continue
    }

    const existingTags = existingTagsByBookmarkId[match.bookmarkId] ?? []
    const remainingSlots = Math.max(0, limit - existingTags.length)
    const allowedTags = remainingSlots > 0 ? match.addTags.slice(0, remainingSlots) : []
    const nextNeedsTags = allowedTags.length > 0

    if (!match.needsMove && !nextNeedsTags) {
      continue
    }

    filtered.push({
      ...match,
      addTags: allowedTags,
      needsTags: nextNeedsTags
    })
  }

  return filtered
}

export function reorderRoutingRules(
  rules: readonly BookmarkRoutingRule[],
  ruleId: string,
  direction: 'up' | 'down'
): BookmarkRoutingRule[] {
  const currentIndex = rules.findIndex((rule) => rule.id === ruleId)
  if (currentIndex < 0) {
    return [...rules]
  }

  const targetIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1
  if (targetIndex < 0 || targetIndex >= rules.length) {
    return [...rules]
  }

  const reordered = [...rules]
  const currentRule = reordered[currentIndex]
  reordered[currentIndex] = reordered[targetIndex]
  reordered[targetIndex] = currentRule
  return reordered
}

export function reconcileUrlCleanerSelection(
  previousSelected: ReadonlySet<string>,
  nextCandidateIds: readonly string[],
  hasInitialized: boolean,
  blockedIds?: ReadonlySet<string>
): Set<string> {
  const selectableIds = new Set<string>()
  for (const candidateId of nextCandidateIds) {
    if (!blockedIds?.has(candidateId)) {
      selectableIds.add(candidateId)
    }
  }
  if (!hasInitialized) {
    return selectableIds
  }

  const retained = new Set<string>()
  for (const existingId of previousSelected) {
    if (selectableIds.has(existingId)) {
      retained.add(existingId)
    }
  }
  return retained
}

export function buildBookmarkInsights(
  bookmarks: readonly BookmarkInsightInputRecord[],
  now: number = Date.now()
): BookmarkInsightsSummary {
  const inputBookmarks = Array.isArray(bookmarks) ? bookmarks : []
  const referenceNow = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
  const staleThresholdMs = STALE_BOOKMARK_DAYS_THRESHOLD * MS_PER_DAY
  const recentWindowMs = RECENT_BOOKMARK_DAYS_WINDOW * MS_PER_DAY

  const uniqueDomains = new Set<string>()
  let addedLast30Days = 0
  const staleCandidates: Array<StaleBookmarkSummaryItem & { dateAdded: number }> = []

  for (const bookmark of inputBookmarks) {
    const rawUrl = String(bookmark?.url ?? '').trim()
    const resolvedDomain = String(bookmark?.domain ?? '').trim().toLowerCase() || extractDomain(rawUrl)
    if (resolvedDomain) {
      uniqueDomains.add(resolvedDomain)
    }

    const dateAdded = bookmark?.dateAdded
    if (typeof dateAdded !== 'number' || !Number.isFinite(dateAdded) || dateAdded <= 0) {
      continue
    }

    const ageMs = referenceNow - dateAdded
    if (ageMs >= 0 && ageMs <= recentWindowMs) {
      addedLast30Days += 1
    }

    if (ageMs > staleThresholdMs) {
      const resolvedTitle = String(bookmark?.title ?? '').trim() || rawUrl
      staleCandidates.push({
        id: String(bookmark.id),
        title: resolvedTitle,
        url: rawUrl,
        domain: resolvedDomain,
        folderPath: String(bookmark?.path ?? '').trim(),
        ageDays: Math.floor(ageMs / MS_PER_DAY),
        dateAdded
      })
    }
  }

  staleCandidates.sort((leftItem, rightItem) => {
    if (leftItem.dateAdded !== rightItem.dateAdded) {
      return leftItem.dateAdded - rightItem.dateAdded
    }
    const titleCompare = leftItem.title.localeCompare(rightItem.title)
    if (titleCompare !== 0) {
      return titleCompare
    }
    return leftItem.id.localeCompare(rightItem.id)
  })

  const staleBookmarks: StaleBookmarkSummaryItem[] = staleCandidates
    .slice(0, STALE_BOOKMARKS_LIMIT)
    .map(({ id, title, url, domain, folderPath, ageDays }) => ({
      id,
      title,
      url,
      domain,
      folderPath,
      ageDays
    }))

  return {
    totalCount: inputBookmarks.length,
    uniqueDomainCount: uniqueDomains.size,
    addedLast30Days,
    staleCount: staleCandidates.length,
    staleBookmarks
  }
}

export function subscribeToBookmarkLibraryChanges(onChange: () => void): () => void {
  const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome
  const bookmarksApi = chromeApi?.bookmarks
  if (!bookmarksApi) {
    return () => undefined
  }

  let debounceTimer = 0
  const scheduleRefresh = () => {
    window.clearTimeout(debounceTimer)
    debounceTimer = window.setTimeout(() => {
      debounceTimer = 0
      onChange()
    }, 180)
  }

  const events = [
    bookmarksApi.onCreated,
    bookmarksApi.onRemoved,
    bookmarksApi.onChanged,
    bookmarksApi.onMoved,
    bookmarksApi.onChildrenReordered,
    bookmarksApi.onImportEnded
  ]

  for (const bookmarkEvent of events) {
    bookmarkEvent?.addListener(scheduleRefresh)
  }

  return () => {
    window.clearTimeout(debounceTimer)
    for (const bookmarkEvent of events) {
      bookmarkEvent?.removeListener(scheduleRefresh)
    }
  }
}

interface TagMergeCandidateItem {
  tag: string
  totalCount: number
}

interface TagMergeCandidateState<T extends TagMergeCandidateItem = TagMergeCandidateItem> {
  kind: 'candidates' | 'new-tag' | 'same-source' | 'invalid' | 'empty-hint'
  normalizedQueryLower: string
  candidates: T[]
  exactExistingTarget: T | null
  resolvedSubmitTarget: string
  message: string
}

export function resolveTagMergeCandidateState<T extends TagMergeCandidateItem>(
  rawDraft: string,
  sourceTag: string,
  inventory: readonly T[]
): TagMergeCandidateState<T> {
  const validation = validateManagedTargetTag(rawDraft)
  const query = validation.normalizedTag.toLowerCase()
  const source = sourceTag.toLowerCase()
  const base = { normalizedQueryLower: query, candidates: [] as T[], exactExistingTarget: null, resolvedSubmitTarget: '' }
  if (rawDraft.trim() && !validation.valid) {
    return { ...base, kind: 'invalid', message: validation.error ?? '请输入有效的目标标签名称。' }
  }
  if (query && query === source) {
    return { ...base, kind: 'same-source', message: '目标标签与当前标签相同，请选择其他标签。' }
  }

  const matches = inventory.filter(({ tag }) => tag.toLowerCase() !== source && tag.toLowerCase().includes(query))
  const rank = ({ tag }: T) => tag.toLowerCase() === query ? 0 : tag.toLowerCase().startsWith(query) ? 1 : 2
  const candidates = (query ? matches.sort((left, right) => rank(left) - rank(right)) : matches).slice(0, 8)
  const exactExistingTarget = query && candidates[0]?.tag.toLowerCase() === query ? candidates[0] : null
  const resolvedSubmitTarget = exactExistingTarget?.tag ?? validation.normalizedTag
  if (candidates.length) {
    return { ...base, kind: 'candidates', candidates, exactExistingTarget, resolvedSubmitTarget, message: '' }
  }
  return resolvedSubmitTarget
    ? { ...base, kind: 'new-tag', resolvedSubmitTarget, message: `将合并至新标签『${resolvedSubmitTarget}』` }
    : { ...base, kind: 'empty-hint', message: '暂无其他已有标签，可直接输入新标签名' }
}

export function isImeComposingKeyEvent(event: {
  keyCode?: number
  isComposing?: boolean
  nativeEvent?: { isComposing?: boolean }
}): boolean {
  return Boolean(event.nativeEvent?.isComposing || event.isComposing || event.keyCode === 229)
}

export function deriveRoutingRuleNamePlaceholder(ruleName: string, pattern: string): string {
  const trimmedPattern = pattern.trim()
  if (!ruleName && trimmedPattern) {
    return `默认：${trimmedPattern}`
  }
  return '留空则默认使用匹配内容'
}
