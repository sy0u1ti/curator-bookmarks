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
  type FolderReferenceIgnoreEntrySnapshot,
  type FolderReferenceIgnoreRulesPayload,
  type RestoreFolderReferencesAfterUndoOptions,
  type RestoreFolderReferencesAfterUndoResult
} from './folder-reference-journal.js'
import { getLocalStorage, withLocalStorageTransaction } from './storage.js'

function insertAddedByLiveAnchors<T>(
  restored: Array<{ item: T; originKey: string | null }>,
  liveItems: readonly T[],
  liveIdx: number,
  keyOf: (item: T) => string,
  addedItem: T
): void {
  const afterAnchors = new Set<string>()
  for (let j = liveIdx + 1; j < liveItems.length; j += 1) afterAnchors.add(keyOf(liveItems[j]))
  const beforeAnchors = new Set<string>()
  for (let j = 0; j < liveIdx; j += 1) beforeAnchors.add(keyOf(liveItems[j]))

  for (let pos = 0; pos < restored.length; pos += 1) {
    const entry = restored[pos]
    const entryKey = keyOf(entry.item)
    if ((entry.originKey && afterAnchors.has(entry.originKey)) || afterAnchors.has(entryKey)) {
      restored.splice(pos, 0, { item: addedItem, originKey: null })
      return
    }
  }
  for (let pos = restored.length - 1; pos >= 0; pos -= 1) {
    const entry = restored[pos]
    const entryKey = keyOf(entry.item)
    if ((entry.originKey && beforeAnchors.has(entry.originKey)) || beforeAnchors.has(entryKey)) {
      restored.splice(pos + 1, 0, { item: addedItem, originKey: null })
      return
    }
  }
  restored.push({ item: addedItem, originKey: null })
}

function findMatchingRecreatedHopInRawChain(
  entry: FolderRedirectJournalEntry,
  journalRawMap: ReadonlyMap<string, string | null>,
  recreatedMap: ReadonlyMap<string, string>,
  applyTargetMap: ReadonlyMap<string, string | null>
): { matchedOrigId: string; newHopId: string; oldTargetId: string } | null {
  if (!entry.resolvedToFolderId || !entry.rawToFolderId) return null
  let current: string | null = entry.rawToFolderId
  const visited = new Set<string>([entry.fromFolderId])
  while (current && !visited.has(current)) {
    visited.add(current)
    if (recreatedMap.has(current)) {
      const expectedOldTarget = applyTargetMap.get(current) ?? null
      if (expectedOldTarget && expectedOldTarget === entry.resolvedToFolderId) {
        return { matchedOrigId: current, newHopId: recreatedMap.get(current)!, oldTargetId: expectedOldTarget }
      }
    }
    current = journalRawMap.get(current) ?? null
  }
  return null
}

export async function restoreFolderReferencesAfterUndo(
  options: RestoreFolderReferencesAfterUndoOptions
): Promise<RestoreFolderReferencesAfterUndoResult> {
  const snapshot = options.snapshot ?? null
  const result: RestoreFolderReferencesAfterUndoResult = {
    changed: false,
    restoredNewTabSourceCount: 0,
    restoredRecentFolderCount: 0,
    restoredIgnoreFolderCount: 0,
    remainingSnapshot: snapshot,
    errors: []
  }
  if (!snapshot || !snapshot.mappings.length) {
    result.remainingSnapshot = null
    return result
  }

  const incomingEntries =
    options.recreatedFolderIdMap instanceof Map
      ? Array.from(options.recreatedFolderIdMap.entries())
      : Object.entries(options.recreatedFolderIdMap || {})
  const hasBrandNewIncoming = incomingEntries.some(
    ([origId]) => !snapshot.pendingRecreatedFolderIdMap || !(String(origId || '').trim() in snapshot.pendingRecreatedFolderIdMap)
  )
  const retryStores = !hasBrandNewIncoming ? snapshot.retryStores : undefined
  const shouldRunNewTab = !retryStores || retryStores.newTab
  const shouldRunRecent = !retryStores || retryStores.recent
  const shouldRunIgnore = !retryStores || retryStores.ignore

  const initialPendingMap: Record<string, string> = {}
  for (const [origId, createdId] of [
    ...Object.entries(snapshot.pendingRecreatedFolderIdMap || {}),
    ...incomingEntries
  ]) {
    const fromId = String(origId || '').trim()
    const newId = String(createdId || '').trim()
    if (fromId && newId && newId !== ROOT_ID) initialPendingMap[fromId] = newId
  }
  if (Object.keys(initialPendingMap).length > 0) {
    result.remainingSnapshot = { ...snapshot, pendingRecreatedFolderIdMap: initialPendingMap }
  }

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

      const recreatedMap = new Map<string, string>()
      for (const [fromId, newId] of Object.entries(initialPendingMap)) {
        if (folderMap && folderMap.size > 0 && !folderMap.has(newId)) continue
        recreatedMap.set(fromId, newId)
      }
      if (!recreatedMap.size) {
        if (rootReadError) {
          result.errors.push(formatCleanupError('读取书签树以恢复目录引用失败', rootReadError))
        } else if (!incomingEntries.length && snapshot.pendingRecreatedFolderIdMap) {
          const rawPendingKeys = new Set(Object.keys(snapshot.pendingRecreatedFolderIdMap))
          const stillUnrecreated = snapshot.mappings.some((m) => !rawPendingKeys.has(String(m.fromFolderId || '').trim()))
          if (!stillUnrecreated) result.remainingSnapshot = null
        }
        return
      }

      const journalState = normalizeRedirectJournalState(stored[FOLDER_CLEANUP_REDIRECT_JOURNAL_KEY])
      const journalEntryByFrom = new Map(journalState.entries.map((e) => [e.fromFolderId, e]))
      const journalRawMap = new Map(journalState.entries.map((e) => [e.fromFolderId, e.rawToFolderId]))
      const historicalAliasMap = new Map<string, string>()
      for (const [origId, aliasId] of Object.entries(journalState.recreatedAliases)) {
        if (!origId || !aliasId || recreatedMap.has(origId)) continue
        if (folderMap && folderMap.size > 0 && !folderMap.has(aliasId)) continue
        historicalAliasMap.set(origId, aliasId)
      }

      const rawMap = normalizeRawMappingMap(snapshot.mappings)
      const applyTargetMap = new Map<string, string | null>()
      const directTargetIdSet = new Set<string>()
      for (const fromId of rawMap.keys()) {
        const target = resolveTransitiveTarget(fromId, rawMap)
        applyTargetMap.set(fromId, target)
        if (target) directTargetIdSet.add(target)
      }

      let effectiveAfterSelected = snapshot.after.newTabSelectedFolderIds.slice()
      let effectiveAfterRecent = snapshot.after.recentTargetFolderIds.slice()
      let effectiveAfterIgnore = snapshot.after.ignoreFolders.slice()
      let effectiveUsedDefaultFallback = snapshot.usedNewTabDefaultFallback
      let effectiveNewTabOmittedAfter = Boolean(snapshot.newTabSelectionOmittedAfter)

      let needsAfterReprojection = false
      for (const [fromId] of rawMap.entries()) {
        const jEntry = journalEntryByFrom.get(fromId)
        const currentJournalTarget = jEntry?.resolvedToFolderId ?? null
        const prevAppliedTarget = applyTargetMap.get(fromId) ?? null
        if (!currentJournalTarget || currentJournalTarget === prevAppliedTarget) continue
        applyTargetMap.set(fromId, currentJournalTarget)
        directTargetIdSet.add(currentJournalTarget)
        needsAfterReprojection = true
      }

      const isStoreTouched = (entry: FolderRedirectJournalEntry | undefined, storeKey: 'newTab' | 'recent' | 'ignore'): boolean =>
        Boolean(
          storeKey === 'newTab'
            ? entry?.touchedStores?.newTab
            : storeKey === 'recent'
              ? entry?.touchedStores?.recent
              : entry?.touchedStores?.ignore
        )

      const buildStoreApplyTargetMap = (
        beforeIds: readonly string[],
        storeKey: 'newTab' | 'recent' | 'ignore'
      ): { map: Map<string, string | null>; hasExternal: boolean } => {
        const map = new Map<string, string | null>(applyTargetMap)
        let hasExternal = false
        for (const id of beforeIds) {
          if (map.has(id)) continue
          if (historicalAliasMap.has(id)) {
            map.set(id, historicalAliasMap.get(id)!)
            hasExternal = true
          } else {
            const jEntry = journalEntryByFrom.get(id)
            const jTarget = isStoreTouched(jEntry, storeKey) ? (jEntry?.resolvedToFolderId ?? null) : null
            if (jTarget && (!folderMap || !folderMap.size || folderMap.has(jTarget))) {
              map.set(id, jTarget)
              hasExternal = true
            }
          }
        }
        return { map, hasExternal }
      }

      const newTabApplyInfo = buildStoreApplyTargetMap(snapshot.before.newTabSelectedFolderIds, 'newTab')
      const recentApplyInfo = buildStoreApplyTargetMap(snapshot.before.recentTargetFolderIds, 'recent')
      const ignoreApplyInfo = buildStoreApplyTargetMap(snapshot.before.ignoreFolders.map((e) => e.folderId), 'ignore')

      if (needsAfterReprojection || newTabApplyInfo.hasExternal) {
        effectiveAfterSelected = normalizeFolderIds(
          snapshot.before.newTabSelectedFolderIds
            .map((id) => (newTabApplyInfo.map.has(id) ? (newTabApplyInfo.map.get(id) ?? null) : id))
            .filter((id): id is string => Boolean(id))
        )
        if (effectiveAfterSelected.length > 0) {
          effectiveUsedDefaultFallback = false
          effectiveNewTabOmittedAfter = false
        }
      }
      if (needsAfterReprojection || recentApplyInfo.hasExternal) {
        effectiveAfterRecent = normalizeRecentTargetFolderIds(
          snapshot.before.recentTargetFolderIds
            .map((id) => (recentApplyInfo.map.has(id) ? (recentApplyInfo.map.get(id) ?? null) : id))
            .filter((id): id is string => Boolean(id))
        )
      }
      if (needsAfterReprojection || ignoreApplyInfo.hasExternal) {
        effectiveAfterIgnore = dedupeIgnoreFolderEntries(
          snapshot.before.ignoreFolders.flatMap((entry) => {
            const mappedId = ignoreApplyInfo.map.has(entry.folderId) ? (ignoreApplyInfo.map.get(entry.folderId) ?? null) : entry.folderId
            if (!mappedId) return []
            const liveFolder = folderMap?.get(mappedId)
            return [{ folderId: mappedId, title: liveFolder?.title || entry.title, path: liveFolder?.path || entry.path, createdAt: entry.createdAt }]
          })
        )
      }

      const journalChainsToAdvance: Array<{ entry: FolderRedirectJournalEntry; matchedOrigId: string; newHopId: string; oldTargetId: string }> = []
      const activeChainsToStepBack: Array<{ entry: FolderRedirectJournalEntry; matchedOrigId: string; newHopId: string; oldTargetId: string }> = []
      for (const entry of journalState.entries) {
        if (rawMap.has(entry.fromFolderId) || recreatedMap.has(entry.fromFolderId)) continue
        const match = findMatchingRecreatedHopInRawChain(entry, journalRawMap, recreatedMap, applyTargetMap)
        if (!match) continue
        journalChainsToAdvance.push({ entry, ...match })
        if (entry.compensatedByHopId !== match.matchedOrigId) {
          activeChainsToStepBack.push({ entry, ...match })
        }
      }

      const makeActiveStepByFrom = (storeKey: 'newTab' | 'recent' | 'ignore'): Map<string, string> => {
        const m = new Map<string, string>()
        for (const c of activeChainsToStepBack) {
          if (isStoreTouched(c.entry, storeKey)) m.set(c.entry.fromFolderId, c.newHopId)
        }
        return m
      }
      const newTabActiveStepByFrom = makeActiveStepByFrom('newTab')
      const recentActiveStepByFrom = makeActiveStepByFrom('recent')
      const ignoreActiveStepByFrom = makeActiveStepByFrom('ignore')

      const affectedSubtreeRoots = new Set<string>([...directTargetIdSet, ...recreatedMap.values()])
      const refreshIdSet = collectTargetAndDescendantFolderIds(rootNode, affectedSubtreeRoots)

      const makeResolveRestoredId = (storeKey: 'newTab' | 'recent' | 'ignore', activeStepMap: ReadonlyMap<string, string>) => (origId: string): string | null => {
        if (recreatedMap.has(origId)) return recreatedMap.get(origId)!
        if (applyTargetMap.has(origId)) return applyTargetMap.get(origId) ?? null
        if (activeStepMap.has(origId)) return activeStepMap.get(origId)!
        if (historicalAliasMap.has(origId)) return historicalAliasMap.get(origId)!
        const jEntry = journalEntryByFrom.get(origId)
        const jTarget = isStoreTouched(jEntry, storeKey) ? (jEntry?.resolvedToFolderId ?? null) : null
        if (jTarget && (!folderMap || !folderMap.size || folderMap.has(jTarget))) return jTarget
        return origId
      }
      const resolveRestoredNewTabId = makeResolveRestoredId('newTab', newTabActiveStepByFrom)
      const resolveRestoredRecentId = makeResolveRestoredId('recent', recentActiveStepByFrom)
      const resolveRestoredIgnoreId = makeResolveRestoredId('ignore', ignoreActiveStepByFrom)

      const makeResolveRemainingBeforeId = (activeStepMap: ReadonlyMap<string, string>) => (origId: string): string => {
        if (recreatedMap.has(origId)) return recreatedMap.get(origId)!
        if (activeStepMap.has(origId)) return activeStepMap.get(origId)!
        if (historicalAliasMap.has(origId)) return historicalAliasMap.get(origId)!
        return origId
      }
      const resolveRemainingBeforeNewTabId = makeResolveRemainingBeforeId(newTabActiveStepByFrom)
      const resolveRemainingBeforeRecentId = makeResolveRemainingBeforeId(recentActiveStepByFrom)
      const resolveRemainingBeforeIgnoreId = makeResolveRemainingBeforeId(ignoreActiveStepByFrom)

      const mergeIdSequence = (
        liveIds: readonly string[],
        beforeIds: readonly string[],
        afterIds: readonly string[],
        resolveMember: (origId: string) => string | null,
        opts: {
          usedDefaultFallback?: boolean
          implicitFallbackId?: string | null
          keepUnrecreatedPureEmpty?: boolean
          forceExactMatch?: boolean
          customApplyTargetMap?: ReadonlyMap<string, string | null>
        } = {}
      ): string[] => {
        if (opts.forceExactMatch || stringArraysEqual(liveIds, afterIds)) {
          return beforeIds.map(resolveMember).filter((id): id is string => Boolean(id))
        }
        const activeApplyMap = opts.customApplyTargetMap ?? applyTargetMap
        const beforeSet = new Set(beforeIds)
        const afterSet = new Set(afterIds)
        const liveSet = new Set(liveIds)
        const explicitFallbackId = opts.usedDefaultFallback && afterIds.length === 1 && !beforeSet.has(afterIds[0]) ? afterIds[0] : null
        const fallbackId = explicitFallbackId || (opts.implicitFallbackId && !beforeSet.has(opts.implicitFallbackId) ? opts.implicitFallbackId : null)
        const effectiveAfterSet = new Set(afterSet)
        if (fallbackId) effectiveAfterSet.add(fallbackId)

        const survivingInAfter = afterIds.filter((id) => liveSet.has(id))
        const survivingInLive = liveIds.filter((id) => afterSet.has(id))
        const orderPreserved = stringArraysEqual(survivingInAfter, survivingInLive)

        if (orderPreserved) {
          const restored: Array<{ item: string; originKey: string | null }> = []
          for (const origId of beforeIds) {
            const mapped = activeApplyMap.has(origId) ? (activeApplyMap.get(origId) ?? null) : origId
            if (mapped === null) {
              if (recreatedMap.has(origId) || opts.keepUnrecreatedPureEmpty) {
                const resolved = resolveMember(origId)
                if (resolved) restored.push({ item: resolved, originKey: null })
              }
            } else if (liveSet.has(mapped)) {
              const resolved = resolveMember(origId)
              if (resolved) restored.push({ item: resolved, originKey: mapped })
            }
          }
          for (let i = 0; i < liveIds.length; i += 1) {
            const liveId = liveIds[i]
            if (effectiveAfterSet.has(liveId)) continue
            insertAddedByLiveAnchors(restored, liveIds, i, (id) => id, liveId)
          }
          return restored.map((e) => e.item)
        }

        const targetOrigins = new Map<string, string[]>()
        for (const origId of beforeIds) {
          const target = activeApplyMap.get(origId)
          if (!target) continue
          const list = targetOrigins.get(target) || []
          list.push(origId)
          targetOrigins.set(target, list)
        }
        const output: string[] = []
        for (const liveId of liveIds) {
          if (liveId === fallbackId) continue
          if (recreatedMap.has(liveId)) {
            const resolved = resolveMember(liveId)
            if (resolved) output.push(resolved)
          } else if (afterSet.has(liveId) && targetOrigins.get(liveId)?.some((origId) => resolveMember(origId) !== liveId)) {
            for (const member of beforeIds) {
              if (member === liveId || activeApplyMap.get(member) === liveId) {
                const resolved = resolveMember(member)
                if (resolved) output.push(resolved)
              }
            }
          } else {
            output.push(liveId)
          }
        }
        const present = new Set(output)
        for (let i = 0; i < beforeIds.length; i += 1) {
          const origId = beforeIds[i]
          if (activeApplyMap.get(origId) !== null || (!recreatedMap.has(origId) && !opts.keepUnrecreatedPureEmpty)) continue
          const resolved = resolveMember(origId)
          if (!resolved || present.has(resolved)) continue
          insertRelativeToAnchors(output, resolved, beforeIds, i, resolveMember)
          present.add(resolved)
        }
        return output
      }

      const applyActiveChainsToIds = (
        ids: readonly string[],
        storeKey: 'newTab' | 'recent',
        normalizeFn: (values: unknown) => string[],
        skipFromIds?: ReadonlySet<string>
      ): string[] => {
        let current = ids.slice()
        for (const { entry, matchedOrigId, newHopId, oldTargetId } of activeChainsToStepBack) {
          if (skipFromIds?.has(entry.fromFolderId)) continue
          const touched = storeKey === 'newTab' ? entry.touchedStores?.newTab : entry.touchedStores?.recent
          if (!touched || !current.includes(oldTargetId)) continue
          const originSeq = storeKey === 'newTab' ? entry.originSequences?.selected : entry.originSequences?.recent
          const isChainOrig = (id: string) => id === entry.fromFolderId || id === matchedOrigId
          if (originSeq && originSeq.length > 0) {
            const stepBefore = normalizeFn(originSeq.map((id) => (isChainOrig(id) ? newHopId : id)))
            const stepAfter = normalizeFn(originSeq.map((id) => (isChainOrig(id) ? oldTargetId : id)))
            current = normalizeFn(
              mergeIdSequence(current, stepBefore, stepAfter, (id) => id, {
                customApplyTargetMap: new Map<string, string | null>([[newHopId, oldTargetId]])
              })
            )
          } else {
            const keepOld = Boolean(storeKey === 'newTab' ? entry.keepTargetOnStepBack?.newTab : entry.keepTargetOnStepBack?.recent)
            current = normalizeFn(
              current.flatMap((id) => (id === oldTargetId ? (keepOld ? [newHopId, oldTargetId] : [newHopId]) : [id]))
            )
          }
        }
        return current
      }

      const patchEntries: Array<{ key: string; label: string; value: unknown }> = []

      const rawNewTab = stored[STORAGE_KEYS.newTabFolderSettings]
      const hasLiveNewTabObj = isPlainRecord(rawNewTab)
      const hasLiveSelectedArray = Boolean(hasLiveNewTabObj && Array.isArray(rawNewTab.selectedFolderIds))
      const liveSelected = hasLiveSelectedArray ? normalizeFolderIds((rawNewTab as Record<string, unknown>).selectedFolderIds) : []

      const userExplicitlyClearedNewTab = Boolean(
        snapshot.before.newTabSelectedFolderIds.length > 0 &&
        hasLiveSelectedArray &&
        liveSelected.length === 0
      )
      const isOmittedStillUnedited = Boolean(effectiveNewTabOmittedAfter && hasLiveNewTabObj && !hasLiveSelectedArray)
      const implicitFallbackId =
        effectiveNewTabOmittedAfter && hasLiveSelectedArray && liveSelected.length > 0
          ? (findDefaultNewTabSourceFolder(rootNode)?.id ? String(findDefaultNewTabSourceFolder(rootNode)!.id) : null)
          : null

      const canRestoreNewTab = Boolean(
        !userExplicitlyClearedNewTab &&
        snapshot.before.hasNewTabFolderSettings &&
        (hasLiveSelectedArray || isOmittedStillUnedited)
      )
      const newTabHandledChainFromIds = canRestoreNewTab ? new Set(snapshot.before.newTabSelectedFolderIds) : undefined
      let nextSelected = liveSelected.slice()
      let omitSelectedOnUndo = false
      if (shouldRunNewTab) {
        if (canRestoreNewTab) {
          nextSelected = normalizeFolderIds(
            mergeIdSequence(liveSelected, snapshot.before.newTabSelectedFolderIds, effectiveAfterSelected, resolveRestoredNewTabId, {
              usedDefaultFallback: effectiveUsedDefaultFallback,
              implicitFallbackId,
              forceExactMatch: isOmittedStillUnedited,
              customApplyTargetMap: newTabApplyInfo.map
            })
          )
          if (!nextSelected.length && snapshot.before.newTabSelectedFolderIds.length && (isOmittedStillUnedited || stringArraysEqual(liveSelected, effectiveAfterSelected))) {
            const fallback = findDefaultNewTabSourceFolder(rootNode)
            if (fallback?.id && String(fallback.id) !== ROOT_ID) nextSelected = [String(fallback.id)]
            else omitSelectedOnUndo = true
          }
        }
        if (!userExplicitlyClearedNewTab && hasLiveSelectedArray && activeChainsToStepBack.length > 0) {
          nextSelected = applyActiveChainsToIds(nextSelected, 'newTab', normalizeFolderIds, newTabHandledChainFromIds)
        }
      }
      const newTabChanged = Boolean(
        shouldRunNewTab &&
        !userExplicitlyClearedNewTab &&
        (canRestoreNewTab || (hasLiveSelectedArray && activeChainsToStepBack.length > 0)) &&
        (omitSelectedOnUndo ? hasLiveSelectedArray : (!hasLiveSelectedArray && nextSelected.length > 0) || !stringArraysEqual(liveSelected, nextSelected))
      )
      if (newTabChanged) {
        let nextNewTabVal: Record<string, unknown>
        if (omitSelectedOnUndo) {
          const { selectedFolderIds: _omitted, ...rest } = rawNewTab as Record<string, unknown>
          nextNewTabVal = rest
        } else {
          nextNewTabVal = { ...(hasLiveNewTabObj ? (rawNewTab as Record<string, unknown>) : {}), selectedFolderIds: nextSelected }
        }
        patchEntries.push({ key: STORAGE_KEYS.newTabFolderSettings, label: '新标签页书签来源', value: nextNewTabVal })
      }

      const liveRecent = normalizeRecentTargetFolderIds(stored[STORAGE_KEYS.recentTargetFolderIds])
      const recentHandledChainFromIds = snapshot.before.recentTargetFolderIds.length ? new Set(snapshot.before.recentTargetFolderIds) : undefined
      let nextRecent = liveRecent.slice()
      if (shouldRunRecent) {
        if (snapshot.before.recentTargetFolderIds.length) {
          nextRecent = normalizeRecentTargetFolderIds(
            mergeIdSequence(liveRecent, snapshot.before.recentTargetFolderIds, effectiveAfterRecent, resolveRestoredRecentId, {
              customApplyTargetMap: recentApplyInfo.map
            })
          )
        }
        if (activeChainsToStepBack.length > 0) {
          nextRecent = applyActiveChainsToIds(nextRecent, 'recent', normalizeRecentTargetFolderIds, recentHandledChainFromIds)
        }
      }
      const recentChanged = shouldRunRecent && !stringArraysEqual(liveRecent, nextRecent)
      if (recentChanged) {
        patchEntries.push({ key: STORAGE_KEYS.recentTargetFolderIds, label: '最近移动目录', value: nextRecent })
      }

      const rawIgnore = stored[STORAGE_KEYS.ignoreRules]
      const hasLiveIgnore = Boolean(isPlainRecord(rawIgnore) && Array.isArray(rawIgnore.folders))
      const liveIgnore = hasLiveIgnore ? normalizeIgnoreFolderEntries((rawIgnore as Record<string, unknown>).folders) : []
      const refreshIgnoreEntry = (entry: FolderReferenceIgnoreEntrySnapshot): FolderReferenceIgnoreEntrySnapshot => {
        if (!refreshIdSet.has(entry.folderId) || !folderMap?.has(entry.folderId)) return entry
        const liveFolder = folderMap.get(entry.folderId)!
        return { ...entry, title: liveFolder.title || entry.title, path: liveFolder.path || entry.path }
      }
      const toRestoredIgnoreRule = (orig: FolderReferenceIgnoreEntrySnapshot): FolderReferenceIgnoreEntrySnapshot | null => {
        const id = resolveRestoredIgnoreId(orig.folderId)
        if (!id) return null
        const liveFolder = folderMap?.get(id)
        return { folderId: id, title: liveFolder?.title || orig.title, path: liveFolder?.path || orig.path, createdAt: orig.createdAt }
      }
      const toRemainingBeforeIgnoreRule = (orig: FolderReferenceIgnoreEntrySnapshot): FolderReferenceIgnoreEntrySnapshot => {
        const id = resolveRemainingBeforeIgnoreId(orig.folderId)
        const liveFolder = folderMap?.get(id)
        return { folderId: id, title: liveFolder?.title || orig.title, path: liveFolder?.path || orig.path, createdAt: orig.createdAt }
      }
      const mergeIgnoreSequence = (
        liveEntries: readonly FolderReferenceIgnoreEntrySnapshot[],
        beforeEntries: readonly FolderReferenceIgnoreEntrySnapshot[],
        afterEntries: readonly FolderReferenceIgnoreEntrySnapshot[],
        resolveMember: (orig: FolderReferenceIgnoreEntrySnapshot) => FolderReferenceIgnoreEntrySnapshot | null,
        keepUnrecreatedPureEmpty = false,
        customApplyTargetMap?: ReadonlyMap<string, string | null>
      ): FolderReferenceIgnoreEntrySnapshot[] => {
        const batchCreatedAts = new Set<number>([
          ...beforeEntries.map((e) => e.createdAt),
          ...afterEntries.map((e) => e.createdAt)
        ])
        const matchesAfterRule = (
          liveRule: FolderReferenceIgnoreEntrySnapshot,
          afterRule: FolderReferenceIgnoreEntrySnapshot | undefined
        ): boolean =>
          Boolean(
            afterRule &&
            liveRule.folderId === afterRule.folderId &&
            (liveRule.createdAt === afterRule.createdAt || batchCreatedAts.has(liveRule.createdAt))
          )
        const exactMatch =
          ignoreFolderArraysEqual(liveEntries, afterEntries) ||
          (liveEntries.length === afterEntries.length && liveEntries.every((e, i) => matchesAfterRule(e, afterEntries[i])))
        if (exactMatch) {
          return dedupeIgnoreFolderEntries(beforeEntries.map(resolveMember).filter((e): e is FolderReferenceIgnoreEntrySnapshot => Boolean(e)))
        }
        const activeApplyMap = customApplyTargetMap ?? ignoreApplyInfo.map
        const afterById = new Map(afterEntries.map((e) => [e.folderId, e]))
        const matchingAfterLiveIds = new Set<string>()
        const matchingLiveOrder: string[] = []
        for (const liveRule of liveEntries) {
          if (matchesAfterRule(liveRule, afterById.get(liveRule.folderId))) {
            matchingAfterLiveIds.add(liveRule.folderId)
            matchingLiveOrder.push(liveRule.folderId)
          }
        }
        const survivingAfterOrder = afterEntries.filter((e) => matchingAfterLiveIds.has(e.folderId)).map((e) => e.folderId)
        const orderPreserved = stringArraysEqual(survivingAfterOrder, matchingLiveOrder)

        if (orderPreserved) {
          const restored: Array<{ item: FolderReferenceIgnoreEntrySnapshot; originKey: string | null }> = []
          for (const orig of beforeEntries) {
            const mapped = activeApplyMap.has(orig.folderId) ? (activeApplyMap.get(orig.folderId) ?? null) : orig.folderId
            if (mapped === null) {
              if (recreatedMap.has(orig.folderId) || keepUnrecreatedPureEmpty) {
                const resolved = resolveMember(orig)
                if (resolved) restored.push({ item: resolved, originKey: null })
              }
            } else if (matchingAfterLiveIds.has(mapped)) {
              const resolved = resolveMember(orig)
              if (resolved) restored.push({ item: resolved, originKey: mapped })
            }
          }
          for (let i = 0; i < liveEntries.length; i += 1) {
            const liveRule = liveEntries[i]
            if (matchingAfterLiveIds.has(liveRule.folderId)) continue
            insertAddedByLiveAnchors(restored, liveEntries, i, (e) => e.folderId, refreshIgnoreEntry(liveRule))
          }
          return dedupeIgnoreFolderEntries(restored.map((e) => e.item))
        }

        const beforeById = new Map(beforeEntries.map((e) => [e.folderId, e]))
        const targetOrigins = new Map<string, FolderReferenceIgnoreEntrySnapshot[]>()
        for (const orig of beforeEntries) {
          const target = activeApplyMap.get(orig.folderId)
          if (!target) continue
          const list = targetOrigins.get(target) || []
          list.push(orig)
          targetOrigins.set(target, list)
        }
        const merged: FolderReferenceIgnoreEntrySnapshot[] = []
        for (const liveRule of liveEntries) {
          const isMigratedMatch = matchingAfterLiveIds.has(liveRule.folderId)
          if (recreatedMap.has(liveRule.folderId)) {
            const resolved = resolveMember(beforeById.get(liveRule.folderId) || liveRule)
            if (resolved) merged.push(resolved)
          } else if (isMigratedMatch && targetOrigins.get(liveRule.folderId)?.some((orig) => resolveMember(orig)?.folderId !== liveRule.folderId)) {
            for (const member of beforeEntries) {
              if (member.folderId === liveRule.folderId || activeApplyMap.get(member.folderId) === liveRule.folderId) {
                const resolved = resolveMember(member)
                if (resolved) merged.push(resolved)
              }
            }
          } else {
            merged.push(refreshIgnoreEntry(liveRule))
          }
        }
        const presentIds = new Set(merged.map((e) => e.folderId))
        for (const orig of beforeEntries) {
          if (activeApplyMap.get(orig.folderId) !== null || (!recreatedMap.has(orig.folderId) && !keepUnrecreatedPureEmpty)) continue
          const resolved = resolveMember(orig)
          if (resolved && !presentIds.has(resolved.folderId)) { merged.push(resolved); presentIds.add(resolved.folderId) }
        }
        return dedupeIgnoreFolderEntries(merged)
      }

      const applyActiveChainsToIgnore = (
        entries: readonly FolderReferenceIgnoreEntrySnapshot[],
        skipFromIds?: ReadonlySet<string>
      ): FolderReferenceIgnoreEntrySnapshot[] => {
        let current = entries.slice()
        for (const { entry, matchedOrigId, newHopId, oldTargetId } of activeChainsToStepBack) {
          if (skipFromIds?.has(entry.fromFolderId)) continue
          if (!entry.touchedStores?.ignore) continue
          const liveHop = folderMap?.get(newHopId)
          const liveOld = folderMap?.get(oldTargetId)
          const originSeq = entry.originSequences?.ignore
          const isChainOrig = (id: string) => id === entry.fromFolderId || id === matchedOrigId
          if (originSeq && originSeq.length > 0) {
            const stepBeforeIgnore = dedupeIgnoreFolderEntries(
              originSeq.map((r) =>
                isChainOrig(r.folderId)
                  ? { folderId: newHopId, title: liveHop?.title || r.title, path: liveHop?.path || r.path, createdAt: r.createdAt }
                  : refreshIgnoreEntry(r)
              )
            )
            const stepAfterIgnore = dedupeIgnoreFolderEntries(
              originSeq.map((r) =>
                isChainOrig(r.folderId)
                  ? { folderId: oldTargetId, title: liveOld?.title || r.title, path: liveOld?.path || r.path, createdAt: r.createdAt }
                  : r
              )
            )
            current = mergeIgnoreSequence(
              current,
              stepBeforeIgnore,
              stepAfterIgnore,
              (r) => r,
              false,
              new Map<string, string | null>([[newHopId, oldTargetId]])
            )
          } else {
            const keepOld = Boolean(entry.keepTargetOnStepBack?.ignore)
            current = dedupeIgnoreFolderEntries(
              current.flatMap((rule) => {
                if (rule.folderId !== oldTargetId) return [rule]
                if (entry.ignoreCreatedAt && rule.createdAt !== entry.ignoreCreatedAt) return [rule]
                const stepped: FolderReferenceIgnoreEntrySnapshot = {
                  folderId: newHopId,
                  title: liveHop?.title || rule.title,
                  path: liveHop?.path || rule.path,
                  createdAt: rule.createdAt
                }
                return keepOld ? [stepped, rule] : [stepped]
              })
            )
          }
        }
        return current
      }

      const ignoreHandledChainFromIds = snapshot.before.hasIgnoreRules && hasLiveIgnore
        ? new Set(snapshot.before.ignoreFolders.map((e) => e.folderId))
        : undefined
      let nextIgnore = liveIgnore.slice()
      if (shouldRunIgnore && hasLiveIgnore) {
        if (snapshot.before.hasIgnoreRules) {
          nextIgnore = mergeIgnoreSequence(liveIgnore, snapshot.before.ignoreFolders, effectiveAfterIgnore, toRestoredIgnoreRule)
        }
        if (activeChainsToStepBack.length > 0) {
          nextIgnore = applyActiveChainsToIgnore(nextIgnore, ignoreHandledChainFromIds)
        }
      }
      const ignoreChanged = shouldRunIgnore && hasLiveIgnore && !ignoreFolderArraysEqual(liveIgnore, nextIgnore)
      let nextIgnorePayload: FolderReferenceIgnoreRulesPayload | undefined
      if (ignoreChanged) {
        const baseIgnore = rawIgnore as Record<string, unknown>
        nextIgnorePayload = { ...baseIgnore, bookmarks: Array.isArray(baseIgnore.bookmarks) ? baseIgnore.bookmarks : [], domains: Array.isArray(baseIgnore.domains) ? baseIgnore.domains : [], folders: nextIgnore }
        patchEntries.push({ key: STORAGE_KEYS.ignoreRules, label: '体检忽略规则', value: nextIgnorePayload })
      }

      const { persistedKeys, errors } = await persistMigratedReferencePatch(patchEntries, transaction)
      result.errors.push(...errors)

      const ignoreNeedsTreeRefresh = Boolean(
        shouldRunIgnore &&
        rootReadError &&
        hasLiveIgnore &&
        (liveIgnore.length > 0 || snapshot.before.ignoreFolders.length > 0)
      )
      const newTabNeedsTreeRefresh = Boolean(
        shouldRunNewTab &&
        rootReadError &&
        (omitSelectedOnUndo || (effectiveNewTabOmittedAfter && hasLiveSelectedArray && liveSelected.length > 0))
      )
      if (rootReadError && (ignoreChanged || omitSelectedOnUndo || ignoreNeedsTreeRefresh || newTabNeedsTreeRefresh || implicitFallbackId !== null)) {
        result.errors.push(formatCleanupError('读取书签树以校验撤销后目录引用失败', rootReadError))
      }

      const persistedNewTab = newTabChanged && persistedKeys.has(STORAGE_KEYS.newTabFolderSettings)
      const persistedRecent = recentChanged && persistedKeys.has(STORAGE_KEYS.recentTargetFolderIds)
      const persistedIgnore = ignoreChanged && persistedKeys.has(STORAGE_KEYS.ignoreRules)
      const newTabFailed = (newTabChanged && !persistedNewTab) || newTabNeedsTreeRefresh
      const recentFailed = recentChanged && !persistedRecent
      const ignoreFailed = (ignoreChanged && !persistedIgnore) || ignoreNeedsTreeRefresh
      const userStoresFailed = newTabFailed || recentFailed || ignoreFailed

      const nextAliases: Record<string, string> = { ...journalState.recreatedAliases }
      for (const [origId, createdId] of recreatedMap.entries()) nextAliases[origId] = createdId
      const steppedByFrom = new Map(journalChainsToAdvance.map((c) => [c.entry.fromFolderId, c.newHopId]))
      const nextJournalEntries: FolderRedirectJournalEntry[] = []
      for (const entry of journalState.entries) {
        if (recreatedMap.has(entry.fromFolderId) && !userStoresFailed) continue
        if (folderMap && folderMap.size > 0 && folderMap.has(entry.fromFolderId)) continue
        if (!userStoresFailed && steppedByFrom.has(entry.fromFolderId)) {
          nextJournalEntries.push({ ...entry, resolvedToFolderId: steppedByFrom.get(entry.fromFolderId)!, updatedAt: Date.now() })
        } else {
          nextJournalEntries.push(entry)
        }
      }
      const journalWriteError = await persistRedirectJournalState(
        { entries: nextJournalEntries, recreatedAliases: nextAliases },
        transaction
      )
      if (journalWriteError) result.errors.push(journalWriteError)
      const anyStoreFailed = userStoresFailed || Boolean(journalWriteError)

      const recreatedValues = new Set(recreatedMap.values())
      if (persistedNewTab) {
        clearNewtabPrebootMirrorBestEffort()
        result.restoredNewTabSourceCount = nextSelected.filter((id) => recreatedValues.has(id)).length || 1
      }
      if (persistedRecent) result.restoredRecentFolderCount = nextRecent.filter((id) => recreatedValues.has(id)).length || 1
      if (persistedIgnore && nextIgnorePayload) {
        result.restoredIgnoreFolderCount = nextIgnore.filter((e) => recreatedValues.has(e.folderId)).length || 1
        result.nextIgnoreRules = nextIgnorePayload
      }
      result.changed = persistedNewTab || persistedRecent || persistedIgnore || Boolean(retryStores?.journal && !journalWriteError)

      const unrecreatedMappings = snapshot.mappings.filter((m) => !recreatedMap.has(String(m.fromFolderId || '').trim()))
      const nextPendingRecreatedMap: Record<string, string> = {}
      if (anyStoreFailed) {
        for (const [origId, createdId] of recreatedMap.entries()) nextPendingRecreatedMap[origId] = createdId
      }

      if (!anyStoreFailed && !unrecreatedMappings.length) {
        result.remainingSnapshot = null
      } else if (!unrecreatedMappings.length && anyStoreFailed) {
        result.remainingSnapshot = {
          createdAt: snapshot.createdAt,
          mappings: snapshot.mappings,
          usedNewTabDefaultFallback: snapshot.usedNewTabDefaultFallback,
          ...(snapshot.newTabSelectionOmittedAfter ? { newTabSelectionOmittedAfter: true } : {}),
          ...(Object.keys(nextPendingRecreatedMap).length > 0 ? { pendingRecreatedFolderIdMap: nextPendingRecreatedMap } : {}),
          retryStores: {
            newTab: newTabFailed,
            recent: recentFailed,
            ignore: ignoreFailed,
            journal: Boolean(journalWriteError) || userStoresFailed
          },
          before: snapshot.before,
          after: snapshot.after,
          changedStores: snapshot.changedStores
        }
      } else {
        let nextBeforeSelected = newTabFailed
          ? snapshot.before.newTabSelectedFolderIds
          : canRestoreNewTab
            ? normalizeFolderIds(mergeIdSequence(liveSelected, snapshot.before.newTabSelectedFolderIds, effectiveAfterSelected, resolveRemainingBeforeNewTabId, { usedDefaultFallback: effectiveUsedDefaultFallback, implicitFallbackId, keepUnrecreatedPureEmpty: true, forceExactMatch: isOmittedStillUnedited, customApplyTargetMap: newTabApplyInfo.map }))
            : snapshot.before.newTabSelectedFolderIds.map(resolveRemainingBeforeNewTabId)
        if (!newTabFailed && shouldRunNewTab && !userExplicitlyClearedNewTab && activeChainsToStepBack.length > 0) {
          nextBeforeSelected = applyActiveChainsToIds(nextBeforeSelected, 'newTab', normalizeFolderIds, newTabHandledChainFromIds)
        }
        const nextAfterSelected = newTabFailed ? effectiveAfterSelected : (persistedNewTab ? nextSelected : liveSelected)

        let nextBeforeRecent = recentFailed
          ? snapshot.before.recentTargetFolderIds
          : snapshot.before.recentTargetFolderIds.length
            ? normalizeRecentTargetFolderIds(mergeIdSequence(liveRecent, snapshot.before.recentTargetFolderIds, effectiveAfterRecent, resolveRemainingBeforeRecentId, { keepUnrecreatedPureEmpty: true, customApplyTargetMap: recentApplyInfo.map }))
            : snapshot.before.recentTargetFolderIds.map(resolveRemainingBeforeRecentId)
        if (!recentFailed && shouldRunRecent && activeChainsToStepBack.length > 0) {
          nextBeforeRecent = applyActiveChainsToIds(nextBeforeRecent, 'recent', normalizeRecentTargetFolderIds, recentHandledChainFromIds)
        }
        const nextAfterRecent = recentFailed ? effectiveAfterRecent : (persistedRecent ? nextRecent : liveRecent)

        let nextBeforeIgnore = ignoreFailed
          ? snapshot.before.ignoreFolders
          : (snapshot.before.hasIgnoreRules && hasLiveIgnore)
            ? mergeIgnoreSequence(liveIgnore, snapshot.before.ignoreFolders, effectiveAfterIgnore, toRemainingBeforeIgnoreRule, true)
            : snapshot.before.ignoreFolders.map(toRemainingBeforeIgnoreRule)
        if (!ignoreFailed && shouldRunIgnore && hasLiveIgnore && activeChainsToStepBack.length > 0) {
          nextBeforeIgnore = applyActiveChainsToIgnore(nextBeforeIgnore, ignoreHandledChainFromIds)
        }
        const nextAfterIgnore = ignoreFailed ? effectiveAfterIgnore : (persistedIgnore ? nextIgnore : liveIgnore)

        const failedStoreFromIds = new Set<string>(anyStoreFailed ? recreatedMap.keys() : [])
        const remainingMappings = snapshot.mappings.filter((m) => {
          const fromId = String(m.fromFolderId || '').trim()
          return !recreatedMap.has(fromId) || failedStoreFromIds.has(fromId)
        })
        result.remainingSnapshot = {
          createdAt: snapshot.createdAt,
          mappings: remainingMappings,
          usedNewTabDefaultFallback: effectiveUsedDefaultFallback && !persistedNewTab,
          ...(effectiveNewTabOmittedAfter && !persistedNewTab ? { newTabSelectionOmittedAfter: true } : {}),
          ...(Object.keys(nextPendingRecreatedMap).length > 0 ? { pendingRecreatedFolderIdMap: nextPendingRecreatedMap } : {}),
          before: { hasNewTabFolderSettings: snapshot.before.hasNewTabFolderSettings, newTabSelectedFolderIds: nextBeforeSelected, recentTargetFolderIds: nextBeforeRecent, hasIgnoreRules: snapshot.before.hasIgnoreRules, ignoreFolders: nextBeforeIgnore },
          after: { newTabSelectedFolderIds: nextAfterSelected, recentTargetFolderIds: nextAfterRecent, ignoreFolders: nextAfterIgnore },
          changedStores: snapshot.changedStores
        }
      }
    })
  } catch (error) {
    const message = formatCleanupError('撤销后恢复目录引用失败', error)
    console.warn('[Curator] ' + message, error)
    result.errors.push(message)
  }
  return result
}
