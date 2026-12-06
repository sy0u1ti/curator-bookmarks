import { displayUrl } from '../../shared/text.js'
import { getEffectiveBookmarkTags } from '../../shared/bookmark-tags.js'
import {
  formatDuplicateMetadataMergeNotice,
  mergeDuplicateBookmarksMetadata,
  rollbackDuplicateMetadataMerge,
  type DuplicateMetadataMergeGroup
} from '../../shared/duplicate-metadata-merge.js'
import {
  availabilityState,
  aiNamingState,
  contentSnapshotState,
  managerState,
  type DuplicateBookmarkItem,
  type DuplicateFolderSummary,
  type DuplicateGroupModel,
  type DuplicateRecommendationModel
} from '../shared-options/state.js'
import {
  isInteractionLocked,
  compareByPathTitle,
  syncSelectionSet
} from '../shared-options/utils.js'
import { isBookmarkInFolderSet } from '../../shared/duplicate-scope.js'
import { deleteBookmarksToRecycle, type RecycleSectionCallbacks } from './recycle.js'
import { publishDuplicateControls } from '../components/duplicate-controls-store.js'
import { publishDuplicateGroups } from '../components/duplicate-groups-store.js'
import type { DuplicateSelectionStatsViewModel } from '../components/duplicate-groups-types.js'

const DUPLICATE_STRATEGY_LABELS = {
  recommended: '按推荐选择',
  newest: '保留最新',
  oldest: '保留最早',
  'shorter-path': '保留路径最短',
  tagged: '保留有标签',
  'newtab-source': '保留新标签页来源',
  recent: '保留最近访问',
  'scope-or-shorter': '保留当前范围',
  folder: '保留指定文件夹'
} as const

type DuplicateStrategyKey = keyof typeof DUPLICATE_STRATEGY_LABELS

export interface DuplicateSectionCallbacks {
  renderAvailabilitySection: () => void
  recycleCallbacks: RecycleSectionCallbacks
}

interface DuplicateSummary {
  totalGroups: number
  deleteCandidates: number
  crossFolderGroups: number
  sameFolderGroups: number
  titleVariantGroups: number
  highRiskGroups: number
  lowRiskGroups: number
  selectedItems: number
}

interface DuplicateStrategySelectionResult {
  groupCount: number
  deleteCount: number
  keepCount: number
}

export interface BuildDuplicateGroupsOptions {
  excludedFolderIds?: Iterable<string>
}

export function buildDuplicateGroups(
  bookmarks: ReadonlyArray<DuplicateBookmarkItem>,
  options: BuildDuplicateGroupsOptions = {}
): DuplicateGroupModel[] {
  const groupMap = new Map<string, DuplicateBookmarkItem[]>()
  const excludedFolderIds = new Set(
    [...(options.excludedFolderIds || [])].flatMap(folderId => { const mappedResult = String(folderId || '').trim(); return mappedResult ? [mappedResult] : [] })
  )

  for (const bookmark of bookmarks) {
    if (!bookmark?.url) {
      continue
    }

    if (isBookmarkInFolderSet(bookmark, excludedFolderIds)) {
      continue
    }

    const duplicateKey = String(bookmark.duplicateKey || '').trim()
    if (!duplicateKey) {
      continue
    }

    let groupItems = groupMap.get(duplicateKey)
    if (!groupItems) {
      groupItems = []
      groupMap.set(duplicateKey, groupItems)
    }

    groupItems.push(bookmark)
  }

  return [...groupMap.entries()]
    .flatMap(([key, items]) => items.length > 1 ? [buildDuplicateGroupModel(key, items)] : [])
    .sort((left, right) => {
      return (
        right.riskWeight - left.riskWeight ||
        right.items.length - left.items.length ||
        left.displayUrl.localeCompare(right.displayUrl, 'zh-CN')
      )
    })
}

export function refreshDuplicateRecommendations(): void {
  // The repository is hydrated after the catalog. Re-rank the existing groups
  // so their original scope/exclusions and the user's deletion selection survive.
  managerState.duplicateGroups = managerState.duplicateGroups.map(group =>
    buildDuplicateGroupModel(group.key, group.items)
  )
}

function buildDuplicateGroupModel(key: string, items: DuplicateBookmarkItem[]): DuplicateGroupModel {
  const sortedItems = items.slice().sort(compareDuplicateItemsByNewest)
  const rankedItems = rankDuplicateGroupItems(sortedItems)
  const folders = collectDuplicateFolders(sortedItems)
  const isCrossFolder = folders.length > 1
  const titleKeys = new Set(sortedItems.map((item) => normalizeDuplicateTitle(item.title)))
  const hasTitleVariants = titleKeys.size > 1
  const recommendation = buildDuplicateRecommendation({
    latestItem: rankedItems.latestItem,
    oldestItem: rankedItems.oldestItem,
    shorterPathItem: rankedItems.shorterPathItem,
    fullerTitleItem: rankedItems.fullerTitleItem,
    taggedItem: rankedItems.taggedItem,
    newTabSourceItem: rankedItems.newTabSourceItem,
    recentItem: rankedItems.recentItem,
    isCrossFolder,
    hasTitleVariants
  })

  return {
    id: `duplicate-${hashDuplicateKey(key)}`,
    key,
    displayUrl: displayUrl(sortedItems[0].url),
    items: sortedItems,
    folders,
    isCrossFolder,
    hasTitleVariants,
    risk: isCrossFolder || hasTitleVariants ? 'high' : 'low',
    riskWeight: (isCrossFolder ? 2 : 0) + (hasTitleVariants ? 1 : 0),
    latestItemId: String(rankedItems.latestItem?.id || ''),
    oldestItemId: String(rankedItems.oldestItem?.id || ''),
    shorterPathItemId: String(rankedItems.shorterPathItem?.id || ''),
    fullerTitleItemId: String(rankedItems.fullerTitleItem?.id || ''),
    taggedItemId: hasDuplicateTagSignal(rankedItems.taggedItem) ? String(rankedItems.taggedItem?.id || '') : '',
    newTabSourceItemId: hasNewTabSourceSignal(rankedItems.newTabSourceItem) ? String(rankedItems.newTabSourceItem?.id || '') : '',
    recentItemId: hasRecentActivitySignal(rankedItems.recentItem) ? String(rankedItems.recentItem?.id || '') : '',
    recommendedKeepId: String(recommendation.item?.id || ''),
    recommendation
  }
}

function rankDuplicateGroupItems(sortedItems: DuplicateBookmarkItem[]) {
  const [firstItem] = sortedItems
  const ranked: {
    latestItem: DuplicateBookmarkItem | null
    oldestItem: DuplicateBookmarkItem | null
    shorterPathItem: DuplicateBookmarkItem | null
    fullerTitleItem: DuplicateBookmarkItem | null
    taggedItem: DuplicateBookmarkItem | null
    newTabSourceItem: DuplicateBookmarkItem | null
    recentItem: DuplicateBookmarkItem | null
  } = {
    latestItem: firstItem || null,
    oldestItem: firstItem || null,
    shorterPathItem: firstItem || null,
    fullerTitleItem: firstItem || null,
    taggedItem: firstItem || null,
    newTabSourceItem: firstItem || null,
    recentItem: firstItem || null
  }

  for (const item of sortedItems) {
    if (!ranked.oldestItem || compareDuplicateItemsByOldest(item, ranked.oldestItem) < 0) {
      ranked.oldestItem = item
    }
    if (!ranked.shorterPathItem || compareDuplicateItemsByShorterPath(item, ranked.shorterPathItem) < 0) {
      ranked.shorterPathItem = item
    }
    if (!ranked.fullerTitleItem || compareDuplicateItemsByFullerTitle(item, ranked.fullerTitleItem) < 0) {
      ranked.fullerTitleItem = item
    }
    if (!ranked.taggedItem || compareDuplicateItemsByTagSignal(item, ranked.taggedItem) < 0) {
      ranked.taggedItem = item
    }
    if (!ranked.newTabSourceItem || compareDuplicateItemsByNewTabSource(item, ranked.newTabSourceItem) < 0) {
      ranked.newTabSourceItem = item
    }
    if (!ranked.recentItem || compareDuplicateItemsByRecentActivity(item, ranked.recentItem) < 0) {
      ranked.recentItem = item
    }
  }

  return ranked
}

function collectDuplicateFolders(items: DuplicateBookmarkItem[]): DuplicateFolderSummary[] {
  const seenFolders = new Set<string>()
  const folders: DuplicateFolderSummary[] = []

  for (const item of items) {
    const folderId = String(item.parentId || '')
    if (seenFolders.has(folderId)) {
      continue
    }

    seenFolders.add(folderId)
    folders.push({
      id: folderId,
      title: availabilityState.folderMap.get(folderId)?.title || item.path || '文件夹',
      path: availabilityState.folderMap.get(folderId)?.path || item.path || '未归档路径'
    })
  }

  return folders.sort((left, right) => {
    return String(left.path || left.title).localeCompare(String(right.path || right.title), 'zh-CN')
  })
}

function buildDuplicateRecommendation({
  latestItem,
  oldestItem,
  shorterPathItem,
  fullerTitleItem,
  taggedItem,
  newTabSourceItem,
  recentItem,
  isCrossFolder,
  hasTitleVariants
}: {
  latestItem: DuplicateBookmarkItem | null
  oldestItem: DuplicateBookmarkItem | null
  shorterPathItem: DuplicateBookmarkItem | null
  fullerTitleItem: DuplicateBookmarkItem | null
  taggedItem: DuplicateBookmarkItem | null
  newTabSourceItem: DuplicateBookmarkItem | null
  recentItem: DuplicateBookmarkItem | null
  isCrossFolder: boolean
  hasTitleVariants: boolean
}): DuplicateRecommendationModel {
  if (hasDuplicateTagSignal(taggedItem)) {
    const tagReason = getDuplicateTagRecommendationReason(taggedItem)
    return {
      kind: tagReason.kind,
      label: tagReason.label,
      item: taggedItem,
      reason: tagReason.reason
    }
  }

  if (hasNewTabSourceSignal(newTabSourceItem)) {
    return {
      kind: 'newtab-source',
      label: '新标签页来源',
      item: newTabSourceItem,
      reason: '用于新标签页，保留可维持现有入口。'
    }
  }

  if (hasRecentActivitySignal(recentItem)) {
    return {
      kind: 'recent',
      label: '最近访问',
      item: recentItem,
      reason: '最近在新标签页打开过，仍在使用。'
    }
  }

  if (hasTitleVariants && fullerTitleItem) {
    return {
      kind: 'fuller-title',
      label: '标题更完整',
      item: fullerTitleItem,
      reason: '标题信息更完整。'
    }
  }

  if (isCrossFolder && shorterPathItem) {
    return {
      kind: 'shorter-path',
      label: '路径更短',
      item: shorterPathItem,
      reason: '路径更短，层级更清晰。'
    }
  }

  return {
    kind: 'latest',
    label: '最新',
    item: latestItem || oldestItem,
    reason: '最近添加，暂无其他整理或使用记录。'
  }
}

export function renderDuplicateSection() {
  const validIds = new Set(
    managerState.duplicateGroups.flatMap((group) => group.items.map((item) => String(item.id)))
  )
  syncSelectionSet(managerState.selectedDuplicateIds, validIds)

  const summary = getDuplicateSummary()
  const selectionStats = getDuplicateSelectionStats()
  const visibleGroups = managerState.duplicateGroups

  const controlsState = buildDuplicateControlsState(summary, selectionStats, visibleGroups)
  publishDuplicateControls(controlsState)

  publishDuplicateGroups({
    catalogLoading: availabilityState.catalogLoading,
    currentScopeFolderId: String(availabilityState.scopeFolderId || ''),
    groups: visibleGroups,
    locked: isInteractionLocked(),
    selectedIds: managerState.selectedDuplicateIds,
    selectionStats,
    tagBadgeLabels: buildDuplicateTagBadgeLabels(visibleGroups)
  })
}

function buildDuplicateControlsState(
  summary: DuplicateSummary,
  selectionStats: DuplicateSelectionStatsViewModel,
  visibleGroups: DuplicateGroupModel[]
) {
  const candidateCount = visibleGroups.reduce((count, group) => count + Math.max(0, group.items.length - 1), 0)

  return {
    groupCountLabel: `${managerState.duplicateGroups.length} 组重复`,
    locked: isInteractionLocked(),
    resultCount: visibleGroups.length,
    resultsSubtitle: selectionStats.deleteCount > 0
      ? `已选 ${selectionStats.deleteCount} 条，可继续调整。`
      : `${visibleGroups.length} 组重复，建议清理 ${candidateCount} 条。`,
    selectionStats,
    strategyStatus: managerState.duplicateStrategyStatus || '',
    summary
  }
}

export function toggleDuplicateItemSelection(
  bookmarkId: unknown,
  checked: boolean | undefined,
  callbacks: Pick<DuplicateSectionCallbacks, 'renderAvailabilitySection'>
) {
  const normalizedBookmarkId = String(bookmarkId || '').trim()
  if (isInteractionLocked() || !normalizedBookmarkId) {
    return
  }

  if (checked === true) {
    managerState.selectedDuplicateIds.add(normalizedBookmarkId)
  } else if (checked === false) {
    managerState.selectedDuplicateIds.delete(normalizedBookmarkId)
  } else if (managerState.selectedDuplicateIds.has(normalizedBookmarkId)) {
    managerState.selectedDuplicateIds.delete(normalizedBookmarkId)
  } else {
    managerState.selectedDuplicateIds.add(normalizedBookmarkId)
  }
  managerState.duplicateStrategyStatus = '已手动调整选择。'
  callbacks.renderAvailabilitySection()
}

export function applyDuplicateGroupStrategy(
  groupId: unknown,
  strategy: unknown,
  callbacks: Pick<DuplicateSectionCallbacks, 'renderAvailabilitySection'>
) {
  if (isInteractionLocked()) {
    return
  }

  const normalizedStrategy = normalizeDuplicateStrategy(strategy)
  const result = selectDuplicateGroupByStrategy(String(groupId || '').trim(), normalizedStrategy)
  setDuplicateStrategyStatus(result, DUPLICATE_STRATEGY_LABELS[normalizedStrategy])
  callbacks.renderAvailabilitySection()
}

export function applyDuplicateStrategy(
  strategy: unknown,
  callbacks: Pick<DuplicateSectionCallbacks, 'renderAvailabilitySection'>
) {
  if (isInteractionLocked()) {
    return
  }

  const normalizedStrategy = normalizeDuplicateStrategy(strategy)
  const result = selectDuplicateGroupsByStrategy(normalizedStrategy, managerState.duplicateGroups)
  setDuplicateStrategyStatus(result, DUPLICATE_STRATEGY_LABELS[normalizedStrategy])
  callbacks.renderAvailabilitySection()
}

export function clearDuplicateSelection(callbacks: Pick<DuplicateSectionCallbacks, 'renderAvailabilitySection'>) {
  managerState.selectedDuplicateIds.clear()
  managerState.duplicateStrategyStatus = ''
  callbacks.renderAvailabilitySection()
}

export async function deleteSelectedDuplicates(callbacks: DuplicateSectionCallbacks) {
  const selectionStats = getDuplicateSelectionStats()
  if (isInteractionLocked() || !selectionStats.deleteCount) {
    return
  }

  if (selectionStats.unsafeGroupCount > 0) {
    availabilityState.lastError = '重复书签回收已拦截：每组至少需要保留 1 条。'
    callbacks.renderAvailabilitySection()
    return
  }

  const { candidates: deleteCandidates, mergeGroups } = collectSelectedDuplicateDeletionPlan()
  if (!deleteCandidates.length) {
    return
  }

  const deleteResult = await deleteBookmarksToRecycle(
    deleteCandidates,
    '重复书签清理',
    callbacks.recycleCallbacks,
    {
      beforeDelete: async () => {
        let mergeResult
        try {
          mergeResult = await mergeDuplicateBookmarksMetadata(mergeGroups)
        } catch (error) {
          console.warn('[Curator] 重复书签元数据合并失败', error)
          const detail = error instanceof Error ? error.message : '存储写入失败'
          throw new Error(`重复书签元数据合并失败，已中止删除：${detail}`)
        }
        aiNamingState.tagIndex = mergeResult.tagIndex
        contentSnapshotState.index = mergeResult.snapshotIndex
        let activeRollback = mergeResult.rollback
        const committedDeletedSourceIdsByKeepId = new Map<string, string[]>()

        return {
          notice: formatDuplicateMetadataMergeNotice(mergeResult.summary),
          onRollback: async () => {
            if (!activeRollback.groups.length) return
            const rolledBack = await rollbackDuplicateMetadataMerge(activeRollback)
            aiNamingState.tagIndex = rolledBack.tagIndex
            contentSnapshotState.index = rolledBack.snapshotIndex
          },
          onPartialCommit: async (removedIds) => {
            const removedSet = new Set(removedIds)
            const untouchedKeepIds: string[] = []
            for (const group of activeRollback.groups) {
              const deletedSourceIds = group.sourceIds.filter((sourceId) => removedSet.has(sourceId))
              if (deletedSourceIds.length) committedDeletedSourceIdsByKeepId.set(group.keepId, deletedSourceIds)
              else untouchedKeepIds.push(group.keepId)
            }
            if (!untouchedKeepIds.length) return undefined
            const rolledBack = await rollbackDuplicateMetadataMerge(activeRollback, { keepIds: untouchedKeepIds })
            aiNamingState.tagIndex = rolledBack.tagIndex
            contentSnapshotState.index = rolledBack.snapshotIndex
            const untouchedSet = new Set(untouchedKeepIds)
            activeRollback = { groups: activeRollback.groups.filter((group) => !untouchedSet.has(group.keepId)) }
            return activeRollback.groups.length ? formatDuplicateMetadataMergeNotice(mergeResult.summary) : ''
          },
          onAfterUndoRestore: async (restoredEntries) => {
            if (!activeRollback.groups.length) return
            const restoredOldIds = new Set(restoredEntries.map((entry) => String(entry.oldBookmarkId || '').trim()).filter(Boolean))
            const keepIdsToRestore = activeRollback.groups
              .filter((group) => {
                const deletedSourceIds = committedDeletedSourceIdsByKeepId.get(group.keepId) || group.sourceIds
                return deletedSourceIds.length > 0 && deletedSourceIds.every((sourceId) => restoredOldIds.has(sourceId))
              })
              .map((group) => group.keepId)
            const rolledBack = await rollbackDuplicateMetadataMerge(activeRollback, {
              keepIds: keepIdsToRestore,
              restoredSources: restoredEntries.map((entry) => ({
                oldBookmarkId: entry.oldBookmarkId,
                newBookmarkId: entry.newBookmarkId,
                title: entry.title,
                url: entry.url
              }))
            })
            aiNamingState.tagIndex = rolledBack.tagIndex
            contentSnapshotState.index = rolledBack.snapshotIndex
          }
        }
      }
    }
  )
  if (deleteResult.removedIds.length) {
    clearDuplicateSelection(callbacks)
  }
}

function getDuplicateSummary() {
  const groups = managerState.duplicateGroups
  const selectionStats = getDuplicateSelectionStats(groups)

  return {
    totalGroups: groups.length,
    deleteCandidates: groups.reduce((count, group) => count + Math.max(0, group.items.length - 1), 0),
    crossFolderGroups: groups.filter((group) => group.isCrossFolder).length,
    sameFolderGroups: groups.filter((group) => !group.isCrossFolder).length,
    titleVariantGroups: groups.filter((group) => group.hasTitleVariants).length,
    highRiskGroups: groups.filter((group) => group.risk === 'high').length,
    lowRiskGroups: groups.filter((group) => group.risk === 'low').length,
    selectedItems: selectionStats.deleteCount
  }
}

function getDuplicateSelectionStats(groups = managerState.duplicateGroups) {
  let deleteCount = 0
  let keepCount = 0
  let groupCount = 0
  let unsafeGroupCount = 0

  for (const group of groups) {
    const selectedInGroup = group.items.filter((item) => {
      return managerState.selectedDuplicateIds.has(String(item.id))
    }).length

    if (!selectedInGroup) {
      continue
    }

    const keptInGroup = group.items.length - selectedInGroup
    groupCount += 1
    deleteCount += selectedInGroup
    keepCount += Math.max(0, keptInGroup)

    if (keptInGroup <= 0) {
      unsafeGroupCount += 1
    }
  }

  return {
    deleteCount,
    keepCount,
    groupCount,
    unsafeGroupCount
  }
}

function buildDuplicateTagBadgeLabels(groups: DuplicateGroupModel[]): Record<string, string> {
  const labels: Record<string, string> = {}
  for (const group of groups) {
    for (const item of group.items || []) {
      if (String(item.id) === String(group.taggedItemId)) {
        labels[String(item.id)] = getDuplicateTagBadgeLabel(item)
      }
    }
  }
  return labels
}

function selectDuplicateGroupsByStrategy(
  strategy: DuplicateStrategyKey,
  groups: DuplicateGroupModel[]
): DuplicateStrategySelectionResult {
  const result = {
    groupCount: 0,
    deleteCount: 0,
    keepCount: 0
  }

  for (const group of groups) {
    if (group.items.length <= 1) {
      continue
    }
    const groupResult = selectDuplicateGroupKeepItem(group, getDuplicateKeepItem(group, strategy))
    if (!groupResult.groupCount) {
      continue
    }

    result.groupCount += groupResult.groupCount
    result.deleteCount += groupResult.deleteCount
    result.keepCount += groupResult.keepCount
  }

  return result
}

function selectDuplicateGroupByStrategy(
  groupId: string,
  strategy: DuplicateStrategyKey
): DuplicateStrategySelectionResult {
  const group = managerState.duplicateGroups.find((entry) => entry.id === groupId)
  if (!group || group.items.length <= 1) {
    return { groupCount: 0, deleteCount: 0, keepCount: 0 }
  }

  const keepItem = getDuplicateKeepItem(group, strategy)
  return selectDuplicateGroupKeepItem(group, keepItem)
}

function selectDuplicateGroupKeepItem(
  group: DuplicateGroupModel,
  keepItem: DuplicateBookmarkItem | null | undefined
): DuplicateStrategySelectionResult {
  const keepId = String(keepItem?.id || '')
  if (!keepId) {
    return { groupCount: 0, deleteCount: 0, keepCount: 0 }
  }

  for (const item of group.items) {
    managerState.selectedDuplicateIds.delete(String(item.id))
  }

  let deleteCount = 0
  for (const item of group.items) {
    const itemId = String(item.id)
    if (itemId === keepId) {
      continue
    }

    managerState.selectedDuplicateIds.add(itemId)
    deleteCount += 1
  }

  return {
    groupCount: 1,
    deleteCount,
    keepCount: Math.max(0, group.items.length - deleteCount)
  }
}

function getDuplicateKeepItem(group: DuplicateGroupModel, strategy: unknown): DuplicateBookmarkItem | undefined {
  const normalizedStrategy = normalizeDuplicateStrategy(strategy)

  if (normalizedStrategy === 'newest') {
    return getDuplicateGroupItem(group, group.latestItemId) || group.items[0]
  }

  if (normalizedStrategy === 'oldest') {
    return getDuplicateGroupItem(group, group.oldestItemId) || group.items[group.items.length - 1]
  }

  if (normalizedStrategy === 'shorter-path') {
    return getDuplicateGroupItem(group, group.shorterPathItemId) || group.items[0]
  }

  if (normalizedStrategy === 'tagged') {
    return getDuplicateGroupItem(group, group.taggedItemId) ||
      getDuplicateGroupItem(group, group.recommendedKeepId) ||
      group.items[0]
  }

  if (normalizedStrategy === 'newtab-source') {
    return getDuplicateGroupItem(group, group.newTabSourceItemId) ||
      getDuplicateGroupItem(group, group.recommendedKeepId) ||
      group.items[0]
  }

  if (normalizedStrategy === 'recent') {
    return getDuplicateGroupItem(group, group.recentItemId) ||
      getDuplicateGroupItem(group, group.recommendedKeepId) ||
      group.items[0]
  }

  if (normalizedStrategy === 'scope-or-shorter') {
    const scopeItem = getCurrentScopeDuplicateItem(group)
    if (scopeItem) {
      return scopeItem
    }

    return getDuplicateGroupItem(group, group.shorterPathItemId) || group.items[0]
  }

  return getDuplicateGroupItem(group, group.recommendedKeepId) || group.items[0]
}

function getCurrentScopeDuplicateItem(group: DuplicateGroupModel): DuplicateBookmarkItem | null {
  const scopedItems = group.items
    .filter((item) => isBookmarkInCurrentDuplicateScope(item))
    .sort(compareDuplicateItemsByNewest)

  return scopedItems[0] || null
}

function getDuplicateGroupItem(group: DuplicateGroupModel, bookmarkId: unknown): DuplicateBookmarkItem | null {
  const normalizedId = String(bookmarkId || '')
  return group.items.find((item) => String(item.id) === normalizedId) || null
}

function setDuplicateStrategyStatus(result: DuplicateStrategySelectionResult, strategyLabel: string) {
  if (!result.groupCount) {
    managerState.duplicateStrategyStatus = '当前范围没有可应用的重复分组。'
    return
  }

  managerState.duplicateStrategyStatus =
    `${strategyLabel}：已选 ${result.deleteCount} 条待删除，保留 ${result.keepCount} 条。`
}

function collectSelectedDuplicateDeletionPlan(): {
  candidates: Array<{ id: string; expectedUrl: string }>
  mergeGroups: DuplicateMetadataMergeGroup[]
} {
  const candidates: Array<{ id: string; expectedUrl: string }> = []
  const mergeGroups: DuplicateMetadataMergeGroup[] = []
  const seen = new Set<string>()

  for (const group of managerState.duplicateGroups) {
    const recommendedKeepId = String(group.recommendedKeepId || '').trim()
    let preferredKeep: { id: string; url: string; title: string; path: string } | null = null
    let fallbackKeep: { id: string; url: string; title: string; path: string } | null = null
    const groupSources: Array<{ id: string; url: string; title: string; path: string }> = []

    for (const item of group.items) {
      const itemId = String(item.id)
      if (managerState.selectedDuplicateIds.has(itemId)) {
        if (seen.has(itemId) || !item.url) continue
        seen.add(itemId)
        const expectedUrl = String(item.url)
        candidates.push({ id: itemId, expectedUrl })
        groupSources.push({ id: itemId, url: expectedUrl, title: String(item.title || ''), path: String(item.path || '') })
      } else {
        const keepEntry = { id: itemId, url: String(item.url || ''), title: String(item.title || ''), path: String(item.path || '') }
        if (!fallbackKeep) fallbackKeep = keepEntry
        if (recommendedKeepId && itemId === recommendedKeepId) preferredKeep = keepEntry
      }
    }

    const keepTarget = preferredKeep || fallbackKeep
    if (groupSources.length && keepTarget) {
      mergeGroups.push({ keep: keepTarget, sources: groupSources })
    }
  }

  return { candidates, mergeGroups }
}

function normalizeDuplicateStrategy(strategy: unknown): DuplicateStrategyKey {
  const normalized = String(strategy || 'recommended').trim()
  return Object.prototype.hasOwnProperty.call(DUPLICATE_STRATEGY_LABELS, normalized)
    ? normalized as DuplicateStrategyKey
    : 'recommended'
}

function compareDuplicateItemsByNewest(left: DuplicateBookmarkItem, right: DuplicateBookmarkItem): number {
  return (
    (Number(right.dateAdded) || 0) - (Number(left.dateAdded) || 0) ||
    compareByPathTitle(left, right)
  )
}

function compareDuplicateItemsByOldest(left: DuplicateBookmarkItem, right: DuplicateBookmarkItem): number {
  return (
    (Number(left.dateAdded) || 0) - (Number(right.dateAdded) || 0) ||
    compareByPathTitle(left, right)
  )
}

function compareDuplicateItemsByShorterPath(left: DuplicateBookmarkItem, right: DuplicateBookmarkItem): number {
  return (
    getDuplicatePathDepth(left) - getDuplicatePathDepth(right) ||
    getDuplicatePathLength(left) - getDuplicatePathLength(right) ||
    compareDuplicateItemsByNewest(left, right)
  )
}

function compareDuplicateItemsByFullerTitle(left: DuplicateBookmarkItem, right: DuplicateBookmarkItem): number {
  return (
    getDuplicateTitleScore(right) - getDuplicateTitleScore(left) ||
    compareDuplicateItemsByNewest(left, right)
  )
}

function compareDuplicateItemsByTagSignal(left: DuplicateBookmarkItem, right: DuplicateBookmarkItem): number {
  return (
    getDuplicateTagSignalScore(right) - getDuplicateTagSignalScore(left) ||
    compareDuplicateItemsByNewest(left, right)
  )
}

function compareDuplicateItemsByNewTabSource(left: DuplicateBookmarkItem, right: DuplicateBookmarkItem): number {
  return (
    Number(hasNewTabSourceSignal(right)) - Number(hasNewTabSourceSignal(left)) ||
    compareDuplicateItemsByNewest(left, right)
  )
}

function compareDuplicateItemsByRecentActivity(left: DuplicateBookmarkItem, right: DuplicateBookmarkItem): number {
  return (
    getDuplicateLastOpenedAt(right) - getDuplicateLastOpenedAt(left) ||
    compareDuplicateItemsByNewest(left, right)
  )
}

function getDuplicatePathDepth(item: DuplicateBookmarkItem): number {
  return String(item.path || '')
    .split('/').flatMap(part => { const mappedResult = part.trim(); return mappedResult ? [mappedResult] : [] }).length
}

function getDuplicatePathLength(item: DuplicateBookmarkItem): number {
  return String(item.path || '').trim().length || Number.MAX_SAFE_INTEGER
}

function getDuplicateTitleScore(item: DuplicateBookmarkItem | null | undefined): number {
  const title = String(item?.title || '').trim()
  if (!title || /^untitled$/i.test(title) || title === '未命名书签') {
    return 0
  }

  return title.replace(/\s+/g, '').length
}

function normalizeDuplicateTitle(title: unknown): string {
  const normalized = String(title || '').trim().replace(/\s+/g, ' ').toLowerCase()
  return normalized || '(empty)'
}

function isBookmarkInCurrentDuplicateScope(item: DuplicateBookmarkItem): boolean {
  const scopeFolderId = String(availabilityState.scopeFolderId || '').trim()
  if (!scopeFolderId) {
    return false
  }

  const ancestorIds = Array.isArray(item.ancestorIds) ? item.ancestorIds.map((id) => String(id)) : []
  return String(item.parentId || '') === scopeFolderId || ancestorIds.includes(scopeFolderId)
}

function hasDuplicateTagSignal(item: DuplicateBookmarkItem | null | undefined): boolean {
  return getDuplicateTagSignalScore(item) > 0
}

function getDuplicateTagSignalScore(item: DuplicateBookmarkItem | null | undefined): number {
  const bookmarkId = String(item?.id || '')
  if (!bookmarkId) {
    return 0
  }

  const tagRecord = aiNamingState.tagIndex?.records?.[bookmarkId] || null
  const snapshotRecord = contentSnapshotState.index?.records?.[bookmarkId] || null
  let score = 0
  if (tagRecord?.manualTags?.length) {
    score += 60
  }
  if (getEffectiveBookmarkTags(tagRecord).length) {
    score += 32
  }
  if (String(tagRecord?.summary || '').trim()) {
    score += 18
  }
  if (snapshotRecord?.summary || snapshotRecord?.hasFullText) {
    score += 12
  }
  return score
}

function getDuplicateTagRecommendationReason(item: DuplicateBookmarkItem | null | undefined) {
  const bookmarkId = String(item?.id || '')
  const tagRecord = aiNamingState.tagIndex?.records?.[bookmarkId] || null
  const snapshotRecord = contentSnapshotState.index?.records?.[bookmarkId] || null
  if (tagRecord?.manualTags?.length) {
    return {
      kind: 'manual-tags',
      label: '有手动标签',
      reason: '带有手动标签，保留人工整理信息。'
    }
  }
  if (getEffectiveBookmarkTags(tagRecord).length) {
    return {
      kind: 'ai-tags',
      label: '有标签',
      reason: '已有标签，可继续用于检索和筛选。'
    }
  }
  if (String(tagRecord?.summary || '').trim() || snapshotRecord?.summary || snapshotRecord?.hasFullText) {
    return {
      kind: 'summary',
      label: '有摘要',
      reason: '已有摘要或网页快照，保留分析上下文。'
    }
  }

  return {
    kind: 'tagged',
    label: '有整理信息',
    reason: '已有整理数据。'
  }
}

function getDuplicateTagBadgeLabel(item: DuplicateBookmarkItem | null | undefined): string {
  return getDuplicateTagRecommendationReason(item).label
}

function hasNewTabSourceSignal(item: DuplicateBookmarkItem | null | undefined): boolean {
  return isBookmarkInNewTabSource(item)
}

function isBookmarkInNewTabSource(item: DuplicateBookmarkItem | null | undefined): boolean {
  const path = String(item?.path || '')
  const folder = availabilityState.folderMap.get(String(item?.parentId || ''))
  return isNewTabSourcePath(path) || isNewTabSourcePath(folder?.path || folder?.title || '')
}

function isNewTabSourcePath(path: unknown): boolean {
  return String(path || '')
    .split('/')
    .map((part) => part.trim())
    .some((part) => part === '标签页')
}

function hasRecentActivitySignal(item: DuplicateBookmarkItem | null | undefined): boolean {
  return getDuplicateLastOpenedAt(item) > 0
}

function getDuplicateLastOpenedAt(item: DuplicateBookmarkItem | null | undefined): number {
  const activity = item && typeof item === 'object'
    ? (item.activity || item.newTabActivity || item.activityRecord)
    : null
  if (activity && typeof activity === 'object') {
    return Number(activity.lastOpenedAt) || 0
  }

  const bookmarkId = String(item?.id || '')
  const activityRecords = (availabilityState as { newTabActivity?: { records?: Record<string, { lastOpenedAt?: number }> } }).newTabActivity?.records ||
    (managerState as { newTabActivity?: { records?: Record<string, { lastOpenedAt?: number }> } }).newTabActivity?.records ||
    null
  if (activityRecords && typeof activityRecords === 'object') {
    return Number(activityRecords[bookmarkId]?.lastOpenedAt) || 0
  }

  return 0
}

function hashDuplicateKey(value: unknown): string {
  let hash = 0
  const input = String(value || '')
  for (let index = 0; index < input.length; index += 1) {
    hash = ((hash << 5) - hash + input.charCodeAt(index)) | 0
  }

  return Math.abs(hash).toString(36)
}
