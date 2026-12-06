import { STORAGE_KEYS } from '../../shared/constants.js'
import { setLocalStorage } from '../../shared/storage.js'
import { getBookmarkById, updateBookmark } from '../../shared/bookmarks-api.js'
import { createAutoBackupBeforeDangerousOperation } from '../../shared/backup.js'
import {
  formatBookmarkUrlSyncWarning,
  syncBookmarkUrlChanges,
  type BookmarkUrlChangeEntry
} from '../../shared/bookmark-url-sync.js'
import { displayUrl } from '../../shared/text.js'
import {
  availabilityState,
  managerState,
  createEmptyRedirectCache,
  normalizeHistoryRunScope,
  type HistoryRunScope,
  type OptionsConfirmHandler,
  type OptionsMutationLockClaim,
  type RedirectCacheEntry,
  type RedirectCacheState
} from '../shared-options/state.js'
import {
  isInteractionLocked,
  syncSelectionSet,
  formatDateTime
} from '../shared-options/utils.js'
import { isRedirectedNavigation } from './classifier.js'
import { deleteBookmarksToRecycle, type RecycleSectionCallbacks } from './recycle.js'
import { publishResultsPagination } from '../components/results-pagination-store.js'
import { publishRedirectControls } from '../components/redirect-controls-store.js'
import { publishRedirectResults } from '../components/redirect-results-store.js'

const REDIRECT_RESULTS_PAGE_SIZE = 25

export interface RedirectSectionCallbacks {
  claimAvailabilityMutationLock?: OptionsMutationLockClaim
  confirm?: OptionsConfirmHandler
  getCurrentAvailabilityScopeMeta: () => Pick<HistoryRunScope, 'key' | 'type'> & Partial<Pick<HistoryRunScope, 'folderId' | 'label'>>
  hydrateAvailabilityCatalog?: (options?: { preserveResults?: boolean; throwOnError?: boolean }) => Promise<unknown>
  recycleCallbacks: RecycleSectionCallbacks
  renderAvailabilitySection: () => void
}

interface RedirectSectionView {
  useCachedResults: boolean
  results: Array<RedirectCacheEntry | (typeof availabilityState.redirectResults)[number]>
  scope: HistoryRunScope
  savedAt: number
}

export function normalizeRedirectCache(rawCache: unknown): RedirectCacheState {
  if (!rawCache || typeof rawCache !== 'object') {
    return createEmptyRedirectCache()
  }
  const source = rawCache as Record<string, unknown>

  return {
    savedAt: Number(source.savedAt) || 0,
    scope: normalizeHistoryRunScope(
      source.scope && typeof source.scope === 'object'
        ? source.scope as { type?: unknown; folderId?: unknown; label?: unknown }
        : null
    ),
    results: normalizeRedirectCacheResults(source.results)
  }
}

function normalizeRedirectCacheResults(entries: unknown): RedirectCacheEntry[] {
  if (!Array.isArray(entries)) {
    return []
  }

  return entries.flatMap((flatMapValue) => {
    const entry = flatMapValue && typeof flatMapValue === 'object'
      ? flatMapValue as Record<string, unknown>
      : null
      const bookmarkId = String(entry?.id || '').trim()
      const url = String(entry?.url || '').trim()
      const finalUrl = String(entry?.finalUrl || '').trim()

      if (!entry || !bookmarkId || !url || !finalUrl) {
        return []
      }

      return [{
        id: bookmarkId,
        title: String(entry?.title || '未命名书签').trim() || '未命名书签',
        url,
        finalUrl,
        path: String(entry?.path || '').trim(),
        parentId: String(entry?.parentId || '').trim(),
        index: Number.isFinite(Number(entry?.index)) ? Number(entry.index) : 0,
        ancestorIds: Array.isArray(entry?.ancestorIds)
          ? entry.ancestorIds.flatMap((folderId) => { const mappedResult = String(folderId); return mappedResult ? [mappedResult] : [] })
          : [],
        badgeText: String(entry?.badgeText || '已跳转').trim() || '已跳转',
        detail: String(entry?.detail || '').trim(),
        status: 'redirected' as const
      }]
  })
}

function serializeRedirectCache(redirectCache: RedirectCacheState = managerState.redirectCache) {
  return {
    version: 1,
    savedAt: Number(redirectCache?.savedAt) || 0,
    scope: normalizeHistoryRunScope(redirectCache?.scope),
    results: (Array.isArray(redirectCache?.results) ? redirectCache.results : []).map((result) => ({
      id: result.id,
      title: result.title,
      url: result.url,
      finalUrl: result.finalUrl,
      path: result.path,
      parentId: result.parentId,
      index: result.index,
      ancestorIds: Array.isArray(result.ancestorIds) ? result.ancestorIds : [],
      badgeText: result.badgeText,
      detail: result.detail
    }))
  }
}

export async function saveRedirectCache(redirectCache = managerState.redirectCache) {
  await setLocalStorage({
    [STORAGE_KEYS.redirectCache]: serializeRedirectCache(redirectCache)
  })
}

export function synchronizeRedirectResults() {
  const nextResults = availabilityState.redirectResults.filter((result) => {
    return isRedirectedNavigation(result.url, result.finalUrl || result.url)
  })

  if (nextResults.length !== availabilityState.redirectResults.length) {
    availabilityState.redirectResults = nextResults
    availabilityState.redirectedCount = nextResults.length
  }
}

function getCachedRedirectResults() {
  return managerState.redirectCache.results.flatMap((flatMapValue, flatMapIndex, flatMapArray) => { const mappedResult = ((cachedResult) => {
      const latestBookmark = availabilityState.bookmarkMap.get(String(cachedResult.id))
      if (
        !latestBookmark ||
        String(latestBookmark.url || '') !== String(cachedResult.url || '')
      ) {
        return null
      }

      const finalUrl = String(cachedResult.finalUrl || '').trim()
      if (!finalUrl || !isRedirectedNavigation(latestBookmark.url, finalUrl)) {
        return null
      }

      return {
        ...cachedResult,
        title: latestBookmark.title,
        url: latestBookmark.url,
        displayUrl: latestBookmark.displayUrl,
        path: latestBookmark.path,
        ancestorIds: latestBookmark.ancestorIds,
        parentId: latestBookmark.parentId,
        index: latestBookmark.index,
        domain: latestBookmark.domain,
        normalizedTitle: latestBookmark.normalizedTitle,
        normalizedUrl: latestBookmark.normalizedUrl,
        duplicateKey: latestBookmark.duplicateKey
      }
    })(flatMapValue); return mappedResult ? [mappedResult] : [] })
}

export function getRedirectSectionState(
  callbacks: Pick<RedirectSectionCallbacks, 'getCurrentAvailabilityScopeMeta'>
): RedirectSectionView {
  synchronizeRedirectResults()

  if (availabilityState.running || availabilityState.lastCompletedAt || availabilityState.redirectResults.length) {
    return {
      useCachedResults: false,
      results: availabilityState.redirectResults,
      scope: normalizeHistoryRunScope(callbacks.getCurrentAvailabilityScopeMeta()),
      savedAt: availabilityState.lastCompletedAt
    }
  }

  return {
    useCachedResults: true,
    results: getCachedRedirectResults(),
    scope: normalizeHistoryRunScope(managerState.redirectCache.scope),
    savedAt: managerState.redirectCache.savedAt
  }
}

export async function persistRedirectCacheSnapshot(
  callbacks: Pick<RedirectSectionCallbacks, 'getCurrentAvailabilityScopeMeta'>,
  {
    savedAt = managerState.redirectCache.savedAt || availabilityState.lastCompletedAt || Date.now(),
    scope = managerState.redirectCache.scope?.key
      ? managerState.redirectCache.scope
      : callbacks.getCurrentAvailabilityScopeMeta()
  }: { savedAt?: number; scope?: Partial<HistoryRunScope> | null } = {}
) {
  const scopeMeta = normalizeHistoryRunScope(scope)
  const nextRedirectCache: RedirectCacheState = {
    savedAt: Number(savedAt) || 0,
    scope: scopeMeta,
    results: availabilityState.redirectResults.flatMap((result) => {
      if (!String(result?.id || '').trim() || !isRedirectedNavigation(result.url, result.finalUrl || result.url)) {
        return []
      }
      const combinedResult: RedirectCacheEntry = {
        id: String(result.id),
        title: String(result.title || '未命名书签'),
        url: String(result.url || ''),
        finalUrl: String(result.finalUrl || ''),
        path: String(result.path || ''),
        parentId: String(result.parentId || ''),
        index: Number.isFinite(Number(result.index)) ? Number(result.index) : 0,
        ancestorIds: Array.isArray(result.ancestorIds)
          ? result.ancestorIds.flatMap((folderId) => {
              const value = String(folderId)
              return value ? [value] : []
            })
          : [],
        badgeText: String(result.badgeText || '已跳转'),
        detail: String(result.detail || ''),
        status: 'redirected'
      }
      return [combinedResult]
    })
  }

  await saveRedirectCache(nextRedirectCache)
  managerState.redirectCache = nextRedirectCache
}

export async function mergeRetestedRedirectCache(
  retestedResults: ReadonlyArray<{
    id?: string | number
    status?: string
    url?: string
    finalUrl?: string
    parentId?: string
    ancestorIds?: ReadonlyArray<string | number>
    title?: string
    path?: string
    index?: number
    badgeText?: string
    detail?: string
  }>,
  { savedAt = managerState.redirectCache.savedAt || Date.now() } = {}
) {
  const normalizedScope = normalizeHistoryRunScope(managerState.redirectCache.scope)
  const testedIds = new Set(
    (Array.isArray(retestedResults) ? retestedResults : [])
      .map((result) => String(result?.id || '').trim())
      .filter(Boolean)
  )
  const retainedResults = managerState.redirectCache.results.filter((result) => {
    return !testedIds.has(String(result.id))
  })
  const redirectedResults = normalizeRedirectCacheResults(
    (Array.isArray(retestedResults) ? retestedResults : []).filter((result) => {
      return (
        result?.status === 'redirected' &&
        isResultInsideScope(result, normalizedScope) &&
        isRedirectedNavigation(result.url, result.finalUrl || result.url)
      )
    })
  )
  const mergedById = new Map(
    [...retainedResults, ...redirectedResults].map((result) => [String(result.id), result])
  )
  const nextRedirectCache = {
    savedAt: Number(savedAt) || Date.now(),
    scope: normalizedScope,
    results: [...mergedById.values()]
  }

  await saveRedirectCache(nextRedirectCache)
  managerState.redirectCache = nextRedirectCache
}

function isResultInsideScope(
  result: { parentId?: string; ancestorIds?: ReadonlyArray<string | number> } | null | undefined,
  scope: HistoryRunScope
): boolean {
  if (scope.type !== 'folder' || !scope.folderId) {
    return true
  }

  const folderId = String(scope.folderId)
  return (
    String(result?.parentId || '') === folderId ||
    (Array.isArray(result?.ancestorIds) &&
      result.ancestorIds.some((ancestorId) => String(ancestorId) === folderId))
  )
}

export function removeRedirectIdsFromState(bookmarkIds: ReadonlyArray<string | number>) {
  const removedIdSet = new Set(bookmarkIds.flatMap(id => { const mappedResult = String(id); return mappedResult ? [mappedResult] : [] }))
  if (!removedIdSet.size) {
    return
  }

  availabilityState.redirectResults = availabilityState.redirectResults.filter((result) => {
    return !removedIdSet.has(String(result.id))
  })
  availabilityState.redirectedCount = availabilityState.redirectResults.length
  managerState.redirectCache.results = managerState.redirectCache.results.filter((result) => {
    return !removedIdSet.has(String(result.id))
  })
  managerState.selectedRedirectIds = new Set(
    [...managerState.selectedRedirectIds].filter((id) => !removedIdSet.has(String(id)))
  )
}

export function renderRedirectSection(
  callbacks: Pick<RedirectSectionCallbacks, 'getCurrentAvailabilityScopeMeta'>
) {
  const redirectSection = getRedirectSectionState(callbacks)
  const redirectResults = redirectSection.results

  syncSelectionSet(
    managerState.selectedRedirectIds,
    new Set(redirectResults.map((result) => String(result.id)))
  )

  publishRedirectControls({
    count: redirectResults.length,
    locked: isInteractionLocked(),
    selectedCount: managerState.selectedRedirectIds.size,
    subtitle: getRedirectResultsSubtitle(redirectSection, redirectResults.length)
  })

  if (!redirectResults.length) {
    const emptyMessage = availabilityState.lastCompletedAt
      ? '最近一次检测没有待更新重定向。'
      : redirectSection.useCachedResults && redirectSection.savedAt
        ? '当前没有可更新的缓存结果。'
        : '完成检测后显示待更新重定向。'
    publishRedirectResults({
      emptyMessage,
      locked: isInteractionLocked(),
      results: [],
      selectedIds: managerState.selectedRedirectIds
    })
    renderRedirectPagination(0)
    return
  }

  const pageResults = getRedirectPageResults(redirectResults)
  publishRedirectResults({
    emptyMessage: '',
    locked: isInteractionLocked(),
    results: pageResults,
    selectedIds: managerState.selectedRedirectIds
  })
  renderRedirectPagination(redirectResults.length)
}

function getRedirectResultsSubtitle(redirectSection: RedirectSectionView, resultCount: number): string {
  if (redirectSection.useCachedResults && redirectSection.savedAt && resultCount) {
    return `${redirectSection.scope.label}的缓存结果，保存于 ${formatDateTime(redirectSection.savedAt)}`
  }
  if (redirectSection.useCachedResults) {
    return '完成检测后显示原地址与最终地址不同的结果。'
  }
  return '本次会话的重定向结果。'
}

export function toggleRedirectResultSelection(
  bookmarkId: unknown,
  checked: boolean | undefined,
  callbacks: Pick<RedirectSectionCallbacks, 'renderAvailabilitySection'>
) {
  const normalizedBookmarkId = String(bookmarkId || '').trim()
  if (isInteractionLocked() || !normalizedBookmarkId) {
    return
  }

  if (checked === true) {
    managerState.selectedRedirectIds.add(normalizedBookmarkId)
  } else if (checked === false) {
    managerState.selectedRedirectIds.delete(normalizedBookmarkId)
  } else if (managerState.selectedRedirectIds.has(normalizedBookmarkId)) {
    managerState.selectedRedirectIds.delete(normalizedBookmarkId)
  } else {
    managerState.selectedRedirectIds.add(normalizedBookmarkId)
  }
  callbacks.renderAvailabilitySection()
}

export function updateRedirectResult(bookmarkId: unknown, callbacks: RedirectSectionCallbacks) {
  const normalizedBookmarkId = String(bookmarkId || '').trim()
  if (isInteractionLocked()) {
    return
  }

  const bookmarkIdValue = normalizedBookmarkId
  if (!bookmarkIdValue) {
    return
  }

  updateRedirectEntries([bookmarkIdValue], callbacks)
}

export function clearRedirectSelection(callbacks: Pick<RedirectSectionCallbacks, 'renderAvailabilitySection'>) {
  managerState.selectedRedirectIds.clear()
  callbacks.renderAvailabilitySection()
}

export function selectAllRedirects(
  callbacks: Pick<RedirectSectionCallbacks, 'getCurrentAvailabilityScopeMeta' | 'renderAvailabilitySection'>
) {
  const { results } = getRedirectSectionState(callbacks)
  managerState.redirectResultsPage = 1
  managerState.selectedRedirectIds = new Set(
    results.map((result) => String(result.id))
  )
  callbacks.renderAvailabilitySection()
}

export async function updateSelectedRedirects(callbacks: RedirectSectionCallbacks) {
  if (isInteractionLocked() || !managerState.selectedRedirectIds.size) {
    return
  }

  const selectedIds = new Set(managerState.selectedRedirectIds)
  const redirectSection = getRedirectSectionState(callbacks)
  const targetResults = redirectSection.results.filter((result) => {
    return selectedIds.has(String(result.id))
  })
  if (!targetResults.length) {
    return
  }

  const confirmed = callbacks.confirm
    ? await callbacks.confirm({
        title: `更新 ${targetResults.length} 条重定向书签 URL？`,
        copy: `会把这些书签的原地址替换为最终地址：${formatRedirectImpactList(targetResults)}。书签标题和所在文件夹不变。`,
        confirmLabel: `更新 ${targetResults.length} 条 URL`,
        tone: 'warning'
      })
    : true
  if (!confirmed) {
    return
  }

  await updateRedirectEntries([...selectedIds], callbacks)
  clearRedirectSelection(callbacks)
}

export async function deleteSelectedRedirects(callbacks: RedirectSectionCallbacks) {
  if (isInteractionLocked() || !managerState.selectedRedirectIds.size) {
    return
  }

  const selectedIds = new Set(managerState.selectedRedirectIds)
  const targetResults = getRedirectSectionState(callbacks).results.filter((result) => {
    return selectedIds.has(String(result.id))
  })
  const deleteCandidates = targetResults.map((result) => ({
    id: String(result.id),
    expectedUrl: String(result.url || '')
  }))
  if (!deleteCandidates.length) {
    return
  }

  await deleteBookmarksToRecycle(deleteCandidates, '重定向书签批量删除', callbacks.recycleCallbacks)
  clearRedirectSelection(callbacks)
}

export async function deleteAllRedirects(callbacks: RedirectSectionCallbacks) {
  const { results } = getRedirectSectionState(callbacks)
  if (isInteractionLocked() || !results.length) {
    return
  }

  const deleteCandidates = results.map((result) => ({
    id: String(result.id),
    expectedUrl: String(result.url || '')
  }))

  await deleteBookmarksToRecycle(deleteCandidates, '重定向书签整区删除', callbacks.recycleCallbacks)
  clearRedirectSelection(callbacks)
}

async function updateRedirectEntries(bookmarkIds: string[], callbacks: RedirectSectionCallbacks) {
  const releaseMutationLock = await callbacks.claimAvailabilityMutationLock?.()
  if (!releaseMutationLock) {
    return
  }
  const redirectSection = getRedirectSectionState(callbacks)
  const selectedIds = new Set(bookmarkIds)
  const targetResults = redirectSection.results.filter((result) => {
    return selectedIds.has(String(result.id))
  })

  if (!targetResults.length) {
    releaseMutationLock()
    return
  }

  availabilityState.deleting = true
  availabilityState.lastError = ''
  callbacks.renderAvailabilitySection()

  const updatedIds: string[] = []
  const updatedChanges: BookmarkUrlChangeEntry[] = []
  const skippedEntries: Array<{ id: string; reason: string }> = []
  let updateError: unknown = null
  const reconciliationWarnings: string[] = []

  try {
    await createAutoBackupBeforeDangerousOperation({
      kind: 'redirect-url-update',
      source: 'options',
      reason: `批量更新 ${targetResults.length} 条重定向 URL`,
      targetBookmarkIds: targetResults.map((result) => String(result.id)),
      estimatedChangeCount: targetResults.length
    })
    await updateRedirectResultsSequentially(targetResults, skippedEntries, updatedIds, updatedChanges)
  } catch (error) {
    updateError = error
  } finally {
    if (updatedIds.length) {
      if (updatedChanges.length) {
        try {
          await syncBookmarkUrlChanges(updatedChanges, { mode: 'preserve-snapshot' })
        } catch (error) {
          console.warn('[Curator] 更新重定向书签后同步关联存储失败', error)
          reconciliationWarnings.push(formatBookmarkUrlSyncWarning(error, '标签/快照/提醒/稍后阅读链接同步失败'))
        }
      }
      removeRedirectIdsFromState(updatedIds)
      try {
        await callbacks.hydrateAvailabilityCatalog?.({ preserveResults: true, throwOnError: true })
      } catch (error) {
        reconciliationWarnings.push(
          error instanceof Error ? `目录刷新失败：${error.message}` : '目录刷新失败'
        )
      }
      try {
        await saveRedirectCache()
      } catch (error) {
        reconciliationWarnings.push(
          error instanceof Error ? `缓存保存失败：${error.message}` : '缓存保存失败'
        )
      }
    }

    try {
      if (updateError) {
        availabilityState.lastError =
          updateError instanceof Error
            ? `批量更新重定向过程中断，已更新 ${updatedIds.length} 条：${updateError.message}`
            : `批量更新重定向过程中断，已更新 ${updatedIds.length} 条。`
      } else if (updatedIds.length) {
        const skippedCopy = skippedEntries.length
          ? ` ${skippedEntries.length} 条因当前 URL 与检测时原 URL 不一致或书签已不存在而跳过。`
          : ''
        availabilityState.lastError = `已将 ${updatedIds.length} 条重定向书签更新为最终 URL。${skippedCopy}`.trim()
      } else if (skippedEntries.length) {
        availabilityState.lastError = `${skippedEntries.length} 条重定向结果已跳过：${skippedEntries[0].reason}`
      }

      if (reconciliationWarnings.length) {
        availabilityState.lastError = `${availabilityState.lastError || `已更新 ${updatedIds.length} 条书签。`} 但本地状态同步未完全成功：${reconciliationWarnings.join('；')}。`
      }
    } finally {
      availabilityState.deleting = false
      releaseMutationLock()
      callbacks.renderAvailabilitySection()
    }
  }
}

function updateRedirectResultsSequentially(
  targetResults: RedirectSectionView['results'],
  skippedEntries: Array<{ id: string; reason: string }>,
  updatedIds: string[],
  updatedChanges: BookmarkUrlChangeEntry[] = []
): Promise<void> {
  return targetResults.reduce<Promise<void>>((chain, result) => {
    return chain.then(async () => {
      const finalUrl = String(result.finalUrl || '').trim()
      if (!finalUrl || !isRedirectedNavigation(result.url, finalUrl)) {
        skippedEntries.push({
          id: result.id,
          reason: '最终 URL 已不再构成有效重定向。'
        })
        return
      }

      const latestBookmark = await getBookmarkById(String(result.id))
      if (!latestBookmark?.url) {
        skippedEntries.push({
          id: result.id,
          reason: '书签已不存在。'
        })
        return
      }

      if (String(latestBookmark.url) !== String(result.url || '')) {
        skippedEntries.push({
          id: result.id,
          reason: `当前 URL 已变更为 ${displayUrl(latestBookmark.url)}。`
        })
        return
      }

      await updateBookmark(result.id, { url: finalUrl })
      updatedIds.push(result.id)
      updatedChanges.push({
        bookmarkId: String(result.id),
        previousUrl: String(result.url || ''),
        nextUrl: finalUrl,
        title: String(result.title || '').trim(),
        path: String(result.path || '').trim()
      })
    })
  }, Promise.resolve())
}

function getRedirectPageResults<T>(results: T[]): T[] {
  const page = getRedirectPage(results.length)
  const start = (page - 1) * REDIRECT_RESULTS_PAGE_SIZE
  return results.slice(start, start + REDIRECT_RESULTS_PAGE_SIZE)
}

function getRedirectPage(totalCount: number): number {
  const totalPages = Math.max(1, Math.ceil(Math.max(0, totalCount) / REDIRECT_RESULTS_PAGE_SIZE))
  const page = Math.min(Math.max(1, Number(managerState.redirectResultsPage) || 1), totalPages)
  managerState.redirectResultsPage = page
  return page
}

function renderRedirectPagination(totalCount: number) {
  const totalPages = Math.max(1, Math.ceil(Math.max(0, totalCount) / REDIRECT_RESULTS_PAGE_SIZE))
  const page = getRedirectPage(totalCount)
  const start = totalCount ? (page - 1) * REDIRECT_RESULTS_PAGE_SIZE + 1 : 0
  const end = Math.min(totalCount, page * REDIRECT_RESULTS_PAGE_SIZE)

  publishResultsPagination('redirects', {
    end,
    kind: 'redirects',
    label: '重定向结果',
    page,
    start,
    totalCount,
    totalPages,
    visible: totalPages > 1
  })
}

function formatRedirectImpactList(results: ReadonlyArray<{ id: string; title?: string; url: string }>): string {
  const names = results.slice(0, 3).map((result) => {
    return result.title || displayUrl(result.url) || result.id
  })
  const remaining = Math.max(0, results.length - names.length)
  return remaining ? `${names.join('、')} 等 ${results.length} 条` : names.join('、')
}
