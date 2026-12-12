import { findDefaultNewTabSourceFolder, normalizeFolderIds } from '../newtab/folder-settings.js'
import { extractBookmarkFolders } from './bookmark-tree.js'
import { ROOT_ID, STORAGE_KEYS } from './constants.js'
import { normalizeRecentTargetFolderIds } from './folder-recommendations.js'
import {
  FOLDER_CLEANUP_REDIRECT_JOURNAL_KEY,
  clearNewtabPrebootMirrorBestEffort,
  collectTargetAndDescendantFolderIds,
  dedupeIgnoreFolderEntries,
  formatCleanupError,
  ignoreFolderArraysEqual,
  insertIgnoreRelativeToAnchors,
  insertRelativeToAnchors,
  isPlainRecord,
  normalizeIgnoreFolderEntries,
  normalizeRawMappingMap,
  normalizeRedirectJournalState,
  persistMigratedReferencePatch,
  persistRedirectJournalState,
  resolveBookmarkRootNodeDetailed,
  resolveTransitiveTarget,
  stringArraysEqual,
  type FolderRedirectJournalEntry,
  type FolderRedirectPendingFallback,
  type FolderReferenceIgnoreEntrySnapshot,
  type FolderReferenceIgnoreRulesPayload,
  type FolderReferenceMapping,
  type MigrateFolderReferencesOptions,
  type MigrateFolderReferencesResult
} from './folder-reference-journal.js'
import { getLocalStorage, withLocalStorageTransaction } from './storage.js'

export {
  FOLDER_CLEANUP_REDIRECT_JOURNAL_KEY,
  readRecreatedFolderAliasesFromJournal,
  type FolderReferenceIgnoreEntrySnapshot,
  type FolderReferenceIgnoreRulesPayload,
  type FolderReferenceMapping,
  type FolderReferenceMigrationSnapshot,
  type FolderReferenceRetryStores,
  type MigrateFolderReferencesOptions,
  type MigrateFolderReferencesResult,
  type RestoreFolderReferencesAfterUndoOptions,
  type RestoreFolderReferencesAfterUndoResult
} from './folder-reference-journal.js'

type CleanSnapshotEmptyNodeLike = { originalId: string; children?: readonly CleanSnapshotEmptyNodeLike[] }
type CleanSnapshotLike = {
  records?: ReadonlyArray<
    | { kind: 'empty'; rootNode: CleanSnapshotEmptyNodeLike }
    | { kind: 'wrapper'; targetFolderId: string; wrapperFolders: ReadonlyArray<{ originalId: string }> }
    | { kind: 'duplicate-sibling'; keeperFolderId: string; mergedDuplicates: ReadonlyArray<{ removedFolderId: string }> }
  >
}

export async function captureRecentTargetFolderIdsSnapshotDetailed(): Promise<{ ids?: string[]; error?: string }> {
  try {
    const stored = await getLocalStorage<Record<string, unknown>>(STORAGE_KEYS.recentTargetFolderIds)
    return { ids: normalizeRecentTargetFolderIds(stored[STORAGE_KEYS.recentTargetFolderIds]) }
  } catch (error) {
    const message = formatCleanupError('读取清理前最近移动目录失败', error)
    console.warn('[Curator] ' + message, error)
    return { error: message }
  }
}

export async function captureRecentTargetFolderIdsSnapshot(): Promise<string[] | undefined> {
  return (await captureRecentTargetFolderIdsSnapshotDetailed()).ids
}

export function collectFolderReferenceMappingsFromCleanResult(
  undoSnapshot: CleanSnapshotLike | null | undefined,
  extraRemovedEmptyFolderIds: readonly string[] = []
): FolderReferenceMapping[] {
  const mappings: FolderReferenceMapping[] = []
  const seenEmpty = new Set<string>()
  const collectEmptyNode = (node: CleanSnapshotEmptyNodeLike | null | undefined): void => {
    if (!node) return
    const id = String(node.originalId || '').trim()
    if (id && !seenEmpty.has(id)) { seenEmpty.add(id); mappings.push({ fromFolderId: id, toFolderId: null }) }
    for (const child of node.children || []) collectEmptyNode(child)
  }
  for (const record of undoSnapshot?.records || []) {
    if (record.kind === 'duplicate-sibling') {
      for (const merged of record.mergedDuplicates) mappings.push({ fromFolderId: merged.removedFolderId, toFolderId: record.keeperFolderId })
    } else if (record.kind === 'wrapper') {
      for (const wrapper of record.wrapperFolders) mappings.push({ fromFolderId: wrapper.originalId, toFolderId: record.targetFolderId })
    } else if (record.kind === 'empty') {
      collectEmptyNode(record.rootNode)
    }
  }
  for (const extraId of extraRemovedEmptyFolderIds) {
    const id = String(extraId || '').trim()
    if (id && !seenEmpty.has(id)) { seenEmpty.add(id); mappings.push({ fromFolderId: id, toFolderId: null }) }
  }
  return mappings
}

function findFirstKeyHitInChain(
  sourceId: string,
  chainMap: ReadonlyMap<string, string | null>,
  targetKeys: ReadonlyMap<string, string | null>
): string | null {
  let current = sourceId
  const visited = new Set<string>([current])
  while (chainMap.has(current)) {
    const next = chainMap.get(current) ?? null
    if (!next || visited.has(next)) return null
    if (targetKeys.has(next)) return next
    visited.add(next)
    current = next
  }
  return null
}

function ignoreIdsAndTimestampsEqual(
  left: readonly FolderReferenceIgnoreEntrySnapshot[],
  right: readonly FolderReferenceIgnoreEntrySnapshot[]
): boolean {
  return left.length === right.length && left.every((a, i) => a.folderId === right[i].folderId && a.createdAt === right[i].createdAt)
}

export async function migrateFolderReferencesAfterCleanup(
  options: MigrateFolderReferencesOptions
): Promise<MigrateFolderReferencesResult> {
  const result: MigrateFolderReferencesResult = {
    changed: false,
    updatedNewTabSourceCount: 0,
    usedNewTabDefaultFallback: false,
    updatedRecentFolderCount: 0,
    updatedIgnoreFolderCount: 0,
    snapshot: null,
    errors: []
  }
  if (options.preOperationRecentReadError) result.errors.push(options.preOperationRecentReadError)
  const rawMap = normalizeRawMappingMap(options.mappings || [])
  if (!rawMap.size) return result

  const preRecent = options.preOperationRecentTargetFolderIds
    ? normalizeRecentTargetFolderIds(options.preOperationRecentTargetFolderIds)
    : undefined

  try {
    await withLocalStorageTransaction(async (transaction) => {
      const stored = await getLocalStorage<Record<string, unknown>>([
        STORAGE_KEYS.newTabFolderSettings,
        STORAGE_KEYS.recentTargetFolderIds,
        STORAGE_KEYS.ignoreRules,
        FOLDER_CLEANUP_REDIRECT_JOURNAL_KEY
      ])
      const { rootNode, error: rootReadError } = await resolveBookmarkRootNodeDetailed(options.rootNode)
      const folderMap = rootNode ? extractBookmarkFolders(rootNode).folderMap : null
      const journalState = normalizeRedirectJournalState(stored[FOLDER_CLEANUP_REDIRECT_JOURNAL_KEY])

      const journalEntryByFrom = new Map<string, FolderRedirectJournalEntry>()
      const journalRawMap = new Map<string, string | null>()
      const journalResolvedMap = new Map<string, string | null>()
      for (const entry of journalState.entries) {
        if (folderMap && folderMap.size > 0 && folderMap.has(entry.fromFolderId)) continue
        journalEntryByFrom.set(entry.fromFolderId, entry)
        journalRawMap.set(entry.fromFolderId, entry.rawToFolderId)
        journalResolvedMap.set(entry.fromFolderId, entry.resolvedToFolderId)
      }
      const combinedRawChainMap = new Map<string, string | null>([...journalRawMap, ...rawMap])
      const combinedResolvedChainMap = new Map<string, string | null>([...journalResolvedMap, ...rawMap])

      const resolvedMap = new Map<string, string | null>()
      const directTargetIdSet = new Set<string>()
      const normalizedMappings: FolderReferenceMapping[] = []
      const chainedHopByFrom = new Map<string, FolderRedirectJournalEntry>()
      for (const [fromFolderId, rawTo] of rawMap.entries()) {
        let finalTarget = resolveTransitiveTarget(fromFolderId, combinedRawChainMap)
        if (!finalTarget) finalTarget = resolveTransitiveTarget(fromFolderId, combinedResolvedChainMap)
        if (finalTarget && folderMap && folderMap.size > 0 && !folderMap.has(finalTarget)) finalTarget = null
        resolvedMap.set(fromFolderId, finalTarget)
        if (finalTarget) directTargetIdSet.add(finalTarget)
        normalizedMappings.push({ fromFolderId, toFolderId: finalTarget })
        if (rawTo && journalEntryByFrom.has(rawTo) && finalTarget) {
          chainedHopByFrom.set(fromFolderId, journalEntryByFrom.get(rawTo)!)
        }
      }

      const recoveredPendingEntries: Array<{ entry: FolderRedirectJournalEntry; hopId: string; target: string }> = []
      for (const entry of journalState.entries) {
        if (rawMap.has(entry.fromFolderId)) continue
        if (entry.resolvedToFolderId !== null || !entry.rawToFolderId) continue
        if (folderMap && folderMap.size > 0 && folderMap.has(entry.fromFolderId)) continue
        const hopId = findFirstKeyHitInChain(entry.fromFolderId, combinedRawChainMap, rawMap)
        if (!hopId) continue
        const target = resolveTransitiveTarget(entry.fromFolderId, combinedRawChainMap)
        if (target && (!folderMap || !folderMap.size || folderMap.has(target))) {
          recoveredPendingEntries.push({ entry, hopId, target })
          directTargetIdSet.add(target)
        }
      }

      const targetIdSet = collectTargetAndDescendantFolderIds(rootNode, directTargetIdSet)
      const patchEntries: Array<{ key: string; label: string; value: unknown }> = []

      // --- 1. NewTab folder settings ---
      const rawNewTab = stored[STORAGE_KEYS.newTabFolderSettings]
      const hasNewTabObj = isPlainRecord(rawNewTab)
      const hasExplicitNewTab = Boolean(hasNewTabObj && Array.isArray(rawNewTab.selectedFolderIds))
      const liveSelected = hasExplicitNewTab ? normalizeFolderIds((rawNewTab as Record<string, unknown>).selectedFolderIds) : []

      let logicalHasExplicitNewTab = hasExplicitNewTab
      let logicalBeforeSelected = liveSelected.slice()
      let recoveredNewTabFromOmitted = false
      const recoveredNewTabFromIds = new Set<string>()
      for (const { entry, hopId } of recoveredPendingEntries) {
        const pf = entry.pendingFallback
        if (!pf) continue
        if (pf.selectedOmitted && hasNewTabObj && !hasExplicitNewTab) {
          logicalBeforeSelected.push(hopId)
          logicalHasExplicitNewTab = true
          recoveredNewTabFromOmitted = true
          recoveredNewTabFromIds.add(entry.fromFolderId)
        } else if (pf.selectedFallbackId && hasExplicitNewTab && logicalBeforeSelected.includes(pf.selectedFallbackId)) {
          const fallbackWasOriginal = Boolean(pf.selectedBeforeSequence?.includes(pf.selectedFallbackId))
          if (!fallbackWasOriginal) {
            logicalBeforeSelected = logicalBeforeSelected.map((id) => (id === pf.selectedFallbackId ? hopId : id))
          } else if (pf.selectedBeforeSequence) {
            const idx = pf.selectedBeforeSequence.indexOf(entry.fromFolderId)
            if (idx >= 0) insertRelativeToAnchors(logicalBeforeSelected, hopId, pf.selectedBeforeSequence, idx, (item) => item)
          }
          recoveredNewTabFromIds.add(entry.fromFolderId)
        } else if (pf.selectedBeforeSequence && hasExplicitNewTab && logicalBeforeSelected.length > 0) {
          const idx = pf.selectedBeforeSequence.indexOf(entry.fromFolderId)
          if (idx >= 0) {
            insertRelativeToAnchors(logicalBeforeSelected, hopId, pf.selectedBeforeSequence, idx, (item) => item)
            recoveredNewTabFromIds.add(entry.fromFolderId)
          }
        }
      }
      logicalBeforeSelected = normalizeFolderIds(logicalBeforeSelected)
      const logicalBeforeSelectedSet = new Set(logicalBeforeSelected)

      let nextSelected = logicalBeforeSelected.slice()
      let usedDefaultFallback = false
      let omitSelectedFolderIds = false
      let affectedSelectedCount = 0
      const newTabTouchedFromIds = new Set<string>()

      if (logicalHasExplicitNewTab && logicalBeforeSelected.length > 0) {
        const mappedSelected: string[] = []
        for (const id of logicalBeforeSelected) {
          if (resolvedMap.has(id)) {
            affectedSelectedCount += 1
            newTabTouchedFromIds.add(id)
            const replacement = resolvedMap.get(id)
            if (replacement) mappedSelected.push(replacement)
          } else {
            mappedSelected.push(id)
          }
        }
        nextSelected = normalizeFolderIds(mappedSelected)
        const allMissing =
          affectedSelectedCount > 0 &&
          nextSelected.length > 0 &&
          Boolean(folderMap && folderMap.size > 0) &&
          nextSelected.every((id) => !folderMap!.has(id))
        if (affectedSelectedCount > 0 && (nextSelected.length === 0 || allMissing)) {
          const defaultFolder = findDefaultNewTabSourceFolder(rootNode)
          if (defaultFolder?.id && String(defaultFolder.id) !== ROOT_ID) {
            nextSelected = [String(defaultFolder.id)]
            usedDefaultFallback = true
          } else {
            nextSelected = []
            omitSelectedFolderIds = true
            usedDefaultFallback = true
          }
        }
      }

      const newTabChanged =
        (hasExplicitNewTab && (omitSelectedFolderIds || !stringArraysEqual(liveSelected, nextSelected))) ||
        recoveredNewTabFromOmitted
      if (newTabChanged) {
        let nextNewTabValue: Record<string, unknown>
        if (omitSelectedFolderIds) {
          const { selectedFolderIds: _omitted, ...restNewTab } = rawNewTab as Record<string, unknown>
          nextNewTabValue = restNewTab
        } else {
          nextNewTabValue = { ...(hasNewTabObj ? (rawNewTab as Record<string, unknown>) : {}), selectedFolderIds: nextSelected }
        }
        patchEntries.push({ key: STORAGE_KEYS.newTabFolderSettings, label: '新标签页书签来源', value: nextNewTabValue })
      }

      // --- 2. Recent target folders ---
      const liveRecent = normalizeRecentTargetFolderIds(stored[STORAGE_KEYS.recentTargetFolderIds])
      const liveRecentSet = new Set(liveRecent)
      const rawTargetSet = new Set<string>()
      for (const rawTo of rawMap.values()) {
        if (rawTo) rawTargetSet.add(rawTo)
      }
      const recoveredFromIdSet = new Set(recoveredPendingEntries.map((r) => r.entry.fromFolderId))
      const preRecentToHop = new Map<string, string>()
      if (preRecent && preRecent.length > 0) {
        for (const id of preRecent) {
          if (resolvedMap.has(id) || liveRecentSet.has(id) || recoveredFromIdSet.has(id)) continue
          const hopId = findFirstKeyHitInChain(id, combinedRawChainMap, rawMap)
          if (hopId) preRecentToHop.set(id, hopId)
        }
      }
      const logicalBeforeRecentRaw = liveRecent.slice()
      const injectedDeadRawTargets = new Set<string>()
      if (preRecent && preRecent.length > 0) {
        const presentBefore = new Set(logicalBeforeRecentRaw)
        const resolvePreRecentAnchor = (item: string): string | null =>
          presentBefore.has(item) ? item : (journalResolvedMap.get(item) ?? item)
        for (let i = 0; i < preRecent.length; i += 1) {
          const id = preRecent[i]
          if (resolvedMap.has(id) && !liveRecentSet.has(id) && !presentBefore.has(id)) {
            insertRelativeToAnchors(logicalBeforeRecentRaw, id, preRecent, i, resolvePreRecentAnchor)
            presentBefore.add(id)
          } else if (preRecentToHop.has(id)) {
            const hopId = preRecentToHop.get(id)!
            if (!liveRecentSet.has(hopId)) {
              insertRelativeToAnchors(logicalBeforeRecentRaw, hopId, preRecent, i, resolvePreRecentAnchor)
              presentBefore.add(hopId)
            }
          } else if (
            rawTargetSet.has(id) &&
            !liveRecentSet.has(id) &&
            !presentBefore.has(id) &&
            !journalEntryByFrom.has(id) &&
            Boolean(folderMap && folderMap.size > 0 && !folderMap.has(id))
          ) {
            insertRelativeToAnchors(logicalBeforeRecentRaw, id, preRecent, i, resolvePreRecentAnchor)
            presentBefore.add(id)
            injectedDeadRawTargets.add(id)
          }
        }
      }
      const recoveredRecentFromIds = new Set<string>()
      for (const { entry, hopId } of recoveredPendingEntries) {
        const seq = entry.pendingFallback?.recentBeforeSequence
        if (!seq || !seq.length) continue
        const idx = seq.indexOf(entry.fromFolderId)
        if (idx < 0) continue
        insertRelativeToAnchors(logicalBeforeRecentRaw, hopId, seq, idx, (item) => item)
        recoveredRecentFromIds.add(entry.fromFolderId)
      }
      const normalizedBeforeRecent = normalizeRecentTargetFolderIds(logicalBeforeRecentRaw)
      const beforeRecentSet = new Set(normalizedBeforeRecent)
      const mappedRecent: string[] = []
      const recentTouchedFromIds = new Set<string>()
      for (const id of normalizedBeforeRecent) {
        if (resolvedMap.has(id)) {
          recentTouchedFromIds.add(id)
          const replacement = resolvedMap.get(id)
          if (replacement) mappedRecent.push(replacement)
        } else if (injectedDeadRawTargets.has(id)) {
          continue
        } else {
          mappedRecent.push(id)
        }
      }
      const nextRecent = normalizeRecentTargetFolderIds(mappedRecent)
      const affectedRecentCount = normalizedBeforeRecent.filter((id) => resolvedMap.has(id)).length
      const recentChanged = !stringArraysEqual(liveRecent, nextRecent)
      if (recentChanged) {
        patchEntries.push({ key: STORAGE_KEYS.recentTargetFolderIds, label: '最近移动目录', value: nextRecent })
      }

      // --- 3. Ignore folder rules ---
      const rawIgnore = stored[STORAGE_KEYS.ignoreRules]
      const hasIgnore = Boolean(isPlainRecord(rawIgnore) && Array.isArray(rawIgnore.folders))
      const liveIgnore = hasIgnore ? normalizeIgnoreFolderEntries((rawIgnore as Record<string, unknown>).folders) : []
      const logicalBeforeIgnoreRaw = liveIgnore.slice()
      const recoveredIgnoreFromIds = new Set<string>()
      if (hasIgnore) {
        for (const { entry, hopId } of recoveredPendingEntries) {
          const savedRule = entry.pendingFallback?.ignoreEntry
          if (!savedRule) continue
          const existingHopRule = liveIgnore.find((r) => r.folderId === hopId)
          const hopRule: FolderReferenceIgnoreEntrySnapshot = existingHopRule
            ? { ...existingHopRule }
            : { ...savedRule, folderId: hopId }
          const seq = entry.pendingFallback?.ignoreBeforeSequence
          const idx = seq ? seq.findIndex((r) => r.folderId === entry.fromFolderId) : -1
          if (seq && idx >= 0) insertIgnoreRelativeToAnchors(logicalBeforeIgnoreRaw, hopRule, seq, idx)
          else logicalBeforeIgnoreRaw.push(hopRule)
          recoveredIgnoreFromIds.add(entry.fromFolderId)
        }
      }
      const normalizedBeforeIgnore = dedupeIgnoreFolderEntries(logicalBeforeIgnoreRaw)
      const beforeIgnoreById = new Map(normalizedBeforeIgnore.map((e) => [e.folderId, e]))
      const mappedIgnore: FolderReferenceIgnoreEntrySnapshot[] = []
      let affectedIgnoreCount = 0
      const ignoreTouchedFromIds = new Set<string>()
      if (hasIgnore) {
        for (const rule of normalizedBeforeIgnore) {
          if (resolvedMap.has(rule.folderId)) {
            affectedIgnoreCount += 1
            ignoreTouchedFromIds.add(rule.folderId)
            const replacement = resolvedMap.get(rule.folderId)
            if (!replacement) continue
            const targetFolder = folderMap?.get(replacement)
            mappedIgnore.push({
              folderId: replacement,
              title: targetFolder?.title || rule.title || '未命名文件夹',
              path: targetFolder?.path || rule.path || '',
              createdAt: rule.createdAt
            })
          } else if (targetIdSet.has(rule.folderId) && folderMap?.has(rule.folderId)) {
            const liveFolder = folderMap.get(rule.folderId)!
            if (liveFolder.title !== rule.title || liveFolder.path !== rule.path) affectedIgnoreCount += 1
            mappedIgnore.push({ folderId: rule.folderId, title: liveFolder.title || rule.title, path: liveFolder.path || rule.path, createdAt: rule.createdAt })
          } else {
            mappedIgnore.push(rule)
          }
        }
      }
      const nextIgnore = dedupeIgnoreFolderEntries(mappedIgnore)
      const ignoreChanged = hasIgnore && !ignoreFolderArraysEqual(liveIgnore, nextIgnore)
      let nextIgnorePayload: FolderReferenceIgnoreRulesPayload | undefined
      if (ignoreChanged) {
        const baseIgnore = rawIgnore as Record<string, unknown>
        nextIgnorePayload = { ...baseIgnore, bookmarks: Array.isArray(baseIgnore.bookmarks) ? baseIgnore.bookmarks : [], domains: Array.isArray(baseIgnore.domains) ? baseIgnore.domains : [], folders: nextIgnore }
        patchEntries.push({ key: STORAGE_KEYS.ignoreRules, label: '体检忽略规则', value: nextIgnorePayload })
      }

      // Cross-hop origin sequence inheritance (B->A ordering when intermediate hop T was also a source)
      let snapshotBeforeSelected = logicalBeforeSelected
      let snapshotBeforeRecent = normalizedBeforeRecent
      let snapshotBeforeIgnore = normalizedBeforeIgnore
      const inheritedOriginByFrom = new Map<string, { selected?: string[]; recent?: string[]; ignore?: FolderReferenceIgnoreEntrySnapshot[] }>()

      const projectByJournalStore = (id: string, storeKey: 'newTab' | 'recent' | 'ignore', hopId: string, hopTarget: string): string | null => {
        if (id === hopId) return hopTarget
        const je = journalEntryByFrom.get(id)
        if (!je) return id
        const touched = storeKey === 'newTab' ? Boolean(je.touchedStores?.newTab) : storeKey === 'recent' ? Boolean(je.touchedStores?.recent) : Boolean(je.touchedStores?.ignore)
        return touched ? je.resolvedToFolderId : id
      }

      for (const [fromId, hopEntry] of chainedHopByFrom.entries()) {
        const hopId = hopEntry.fromFolderId
        const hopTarget = hopEntry.resolvedToFolderId
        if (!hopTarget) continue
        const inherited: { selected?: string[]; recent?: string[]; ignore?: FolderReferenceIgnoreEntrySnapshot[] } = {}

        if (hopEntry.originSequences?.selected?.length && logicalHasExplicitNewTab) {
          const projected = normalizeFolderIds(
            hopEntry.originSequences.selected
              .map((id) => projectByJournalStore(id, 'newTab', hopId, hopTarget))
              .filter((id): id is string => Boolean(id))
          )
          if (stringArraysEqual(projected, logicalBeforeSelected)) {
            inherited.selected = hopEntry.originSequences.selected
            snapshotBeforeSelected = hopEntry.originSequences.selected
          }
        }
        if (hopEntry.originSequences?.recent?.length) {
          const projected = normalizeRecentTargetFolderIds(
            hopEntry.originSequences.recent
              .map((id) => projectByJournalStore(id, 'recent', hopId, hopTarget))
              .filter((id): id is string => Boolean(id))
          )
          if (stringArraysEqual(projected, normalizedBeforeRecent)) {
            inherited.recent = hopEntry.originSequences.recent
            snapshotBeforeRecent = hopEntry.originSequences.recent
          }
        }
        if (!inherited.recent && preRecent?.length && preRecent.includes(hopId)) {
          const projectedPre = normalizeRecentTargetFolderIds(
            preRecent
              .map((id) => projectByJournalStore(id, 'recent', hopId, hopTarget))
              .filter((id): id is string => Boolean(id))
          )
          if (stringArraysEqual(projectedPre, normalizedBeforeRecent)) {
            inherited.recent = preRecent
            snapshotBeforeRecent = preRecent
          }
        }
        if (hopEntry.originSequences?.ignore?.length && hasIgnore) {
          const projected = dedupeIgnoreFolderEntries(
            hopEntry.originSequences.ignore.flatMap((r) => {
              const mapped = projectByJournalStore(r.folderId, 'ignore', hopId, hopTarget)
              return mapped ? [{ ...r, folderId: mapped }] : []
            })
          )
          if (ignoreIdsAndTimestampsEqual(projected, normalizedBeforeIgnore)) {
            inherited.ignore = hopEntry.originSequences.ignore
            snapshotBeforeIgnore = hopEntry.originSequences.ignore
          }
        }
        if (Object.keys(inherited).length > 0) inheritedOriginByFrom.set(fromId, inherited)
      }

      const { persistedKeys, errors } = await persistMigratedReferencePatch(patchEntries, transaction)
      result.errors.push(...errors)
      if (rootReadError && (omitSelectedFolderIds || affectedIgnoreCount > 0 || directTargetIdSet.size > 0)) {
        result.errors.push(
          formatCleanupError(
            omitSelectedFolderIds ? '读取书签树失败，新标签页来源已回退自动默认' : '读取书签树以校验目录引用失败',
            rootReadError
          )
        )
      }

      const persistedNewTab = newTabChanged && persistedKeys.has(STORAGE_KEYS.newTabFolderSettings)
      const persistedRecent = recentChanged && persistedKeys.has(STORAGE_KEYS.recentTargetFolderIds)
      const persistedIgnore = ignoreChanged && persistedKeys.has(STORAGE_KEYS.ignoreRules)

      // Issue 2: Distinguish equal-after-dedupe (!changed) from write failure!
      const newTabSynced = newTabChanged ? persistedNewTab : true
      const recentSynced = recentChanged ? persistedRecent : true
      const ignoreSynced = ignoreChanged ? persistedIgnore : true

      const now = Date.now()
      const recoveredByFrom = new Map(recoveredPendingEntries.map((r) => [r.entry.fromFolderId, r]))
      const nextJournalByFrom = new Map<string, FolderRedirectJournalEntry>()
      for (const existing of journalState.entries) {
        if (folderMap && folderMap.size > 0 && folderMap.has(existing.fromFolderId)) continue
        if (rawMap.has(existing.fromFolderId)) continue
        if (recoveredByFrom.has(existing.fromFolderId)) {
          const { hopId, target } = recoveredByFrom.get(existing.fromFolderId)!
          const pf = existing.pendingFallback
          nextJournalByFrom.set(existing.fromFolderId, {
            fromFolderId: existing.fromFolderId,
            rawToFolderId: existing.rawToFolderId,
            resolvedToFolderId: target,
            compensatedByHopId: hopId,
            touchedStores: {
              ...(recoveredNewTabFromIds.has(existing.fromFolderId) && newTabSynced ? { newTab: true } : {}),
              ...(recoveredRecentFromIds.has(existing.fromFolderId) && recentSynced ? { recent: true } : {}),
              ...(recoveredIgnoreFromIds.has(existing.fromFolderId) && ignoreSynced ? { ignore: true } : {})
            },
            originSequences: {
              ...(pf?.selectedBeforeSequence ? { selected: pf.selectedBeforeSequence } : {}),
              ...(pf?.recentBeforeSequence ? { recent: pf.recentBeforeSequence } : {}),
              ...(pf?.ignoreBeforeSequence ? { ignore: pf.ignoreBeforeSequence } : {})
            },
            ...(pf?.ignoreEntry?.createdAt ? { ignoreCreatedAt: pf.ignoreEntry.createdAt } : {}),
            updatedAt: now
          })
          continue
        }
        let updatedResolved = existing.resolvedToFolderId
        if (updatedResolved && resolvedMap.has(updatedResolved)) updatedResolved = resolvedMap.get(updatedResolved) ?? null
        nextJournalByFrom.set(existing.fromFolderId, { ...existing, resolvedToFolderId: updatedResolved })
      }
      for (const [fromFolderId, rawToFolderId] of rawMap.entries()) {
        if (folderMap && folderMap.size > 0 && folderMap.has(fromFolderId)) continue
        const finalTarget = resolvedMap.get(fromFolderId) ?? null
        const inherited = inheritedOriginByFrom.get(fromFolderId)
        const entry: FolderRedirectJournalEntry = {
          fromFolderId,
          rawToFolderId,
          resolvedToFolderId: finalTarget,
          updatedAt: now
        }
        if (finalTarget) {
          const touchedNewTab = newTabTouchedFromIds.has(fromFolderId) && newTabSynced
          const touchedRecent = recentTouchedFromIds.has(fromFolderId) && recentSynced
          const touchedIgnore = ignoreTouchedFromIds.has(fromFolderId) && ignoreSynced
          if (touchedNewTab || touchedRecent || touchedIgnore) {
            entry.touchedStores = {
              ...(touchedNewTab ? { newTab: true } : {}),
              ...(touchedRecent ? { recent: true } : {}),
              ...(touchedIgnore ? { ignore: true } : {})
            }
            entry.keepTargetOnStepBack = {
              ...(logicalBeforeSelectedSet.has(finalTarget) ? { newTab: true } : {}),
              ...(beforeRecentSet.has(finalTarget) ? { recent: true } : {}),
              ...(beforeIgnoreById.has(finalTarget) ? { ignore: true } : {})
            }
          }
          const originSeqs: NonNullable<FolderRedirectJournalEntry['originSequences']> = {}
          const selSeq = inherited?.selected ?? (logicalHasExplicitNewTab && logicalBeforeSelected.length > 0 ? logicalBeforeSelected : undefined)
          const recSeq = inherited?.recent ?? (normalizedBeforeRecent.length > 0 ? normalizedBeforeRecent : undefined)
          const ignSeq = inherited?.ignore ?? (hasIgnore && normalizedBeforeIgnore.length > 0 ? normalizedBeforeIgnore : undefined)
          if (selSeq) originSeqs.selected = selSeq
          if (recSeq) originSeqs.recent = recSeq
          if (ignSeq) originSeqs.ignore = ignSeq
          if (Object.keys(originSeqs).length > 0) entry.originSequences = originSeqs
          const origIgnore = beforeIgnoreById.get(fromFolderId)
          if (origIgnore?.createdAt) entry.ignoreCreatedAt = origIgnore.createdAt
        } else if (rawToFolderId) {
          const pf: FolderRedirectPendingFallback = {}
          if (logicalBeforeSelectedSet.has(fromFolderId)) {
            pf.selectedBeforeSequence = logicalBeforeSelected
            if (usedDefaultFallback && !omitSelectedFolderIds && nextSelected[0]) pf.selectedFallbackId = nextSelected[0]
            if (usedDefaultFallback && omitSelectedFolderIds) pf.selectedOmitted = true
          }
          if (beforeRecentSet.has(fromFolderId)) pf.recentBeforeSequence = normalizedBeforeRecent
          if (beforeIgnoreById.has(fromFolderId)) {
            pf.ignoreEntry = beforeIgnoreById.get(fromFolderId)
            pf.ignoreBeforeSequence = normalizedBeforeIgnore
          }
          if (Object.keys(pf).length > 0) entry.pendingFallback = pf
        }
        nextJournalByFrom.set(fromFolderId, entry)
      }
      const journalWriteError = await persistRedirectJournalState(
        { entries: Array.from(nextJournalByFrom.values()), recreatedAliases: journalState.recreatedAliases },
        transaction
      )
      if (journalWriteError) result.errors.push(journalWriteError)

      if (persistedNewTab) {
        clearNewtabPrebootMirrorBestEffort()
        result.updatedNewTabSourceCount = Math.max(affectedSelectedCount, usedDefaultFallback ? 1 : 0)
        result.usedNewTabDefaultFallback = usedDefaultFallback
      }
      if (persistedRecent) result.updatedRecentFolderCount = affectedRecentCount
      if (persistedIgnore && nextIgnorePayload) {
        result.updatedIgnoreFolderCount = affectedIgnoreCount
        result.nextIgnoreRules = nextIgnorePayload
      }
      result.changed = persistedNewTab || persistedRecent || persistedIgnore

      if (normalizedMappings.length > 0) {
        result.snapshot = {
          createdAt: Date.now(),
          mappings: normalizedMappings,
          usedNewTabDefaultFallback: persistedNewTab && usedDefaultFallback,
          ...(persistedNewTab && omitSelectedFolderIds ? { newTabSelectionOmittedAfter: true } : {}),
          before: {
            hasNewTabFolderSettings: logicalHasExplicitNewTab,
            newTabSelectedFolderIds: snapshotBeforeSelected,
            recentTargetFolderIds: snapshotBeforeRecent,
            hasIgnoreRules: hasIgnore,
            ignoreFolders: snapshotBeforeIgnore
          },
          after: {
            newTabSelectedFolderIds: newTabSynced ? nextSelected : liveSelected,
            recentTargetFolderIds: recentSynced ? nextRecent : liveRecent,
            ignoreFolders: ignoreSynced ? nextIgnore : liveIgnore
          },
          changedStores: {
            newTabFolderSettings: (newTabTouchedFromIds.size > 0 || recoveredNewTabFromIds.size > 0 || newTabChanged) && newTabSynced,
            recentTargetFolderIds: (recentTouchedFromIds.size > 0 || recoveredRecentFromIds.size > 0 || recentChanged) && recentSynced,
            ignoreRules: (ignoreTouchedFromIds.size > 0 || recoveredIgnoreFromIds.size > 0 || ignoreChanged) && ignoreSynced
          }
        }
      }
    })
  } catch (error) {
    const message = formatCleanupError('目录引用同步失败', error)
    console.warn('[Curator] ' + message, error)
    result.errors.push(message)
  }
  return result
}

export { restoreFolderReferencesAfterUndo } from './folder-reference-undo.js'
