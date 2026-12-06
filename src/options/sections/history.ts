import { STORAGE_KEYS } from '../../shared/constants.js'
import { setLocalStorage } from '../../shared/storage.js'
import {
  availabilityState,
  managerState,
  normalizeHistoryRunScope,
  type AvailabilityHistoryEntry,
  type DetectionHistoryRun,
  type HistoryRunScope,
  type OptionsConfirmHandler,
  type OptionsMutationLockClaim
} from '../shared-options/state.js'
import {
  compareByPathTitle,
  formatDateTime
} from '../shared-options/utils.js'
import { HISTORY_LOG_LIMIT } from '../shared-options/constants.js'
import { publishAvailabilityHistory } from '../components/availability-history-store.js'

export interface HistorySectionCallbacks {
  getCurrentAvailabilityScopeMeta: () => HistoryRunScope
  claimAvailabilityMutationLock?: OptionsMutationLockClaim
  confirm?: OptionsConfirmHandler
  renderAvailabilitySection?: () => void
}

interface HistoryEntryIdentityLike {
  id?: string | number
  url?: string
  title?: string
  path?: string
  status?: string
  abnormalStreak?: number
}

function normalizeHistoryResultArray(entries: unknown): AvailabilityHistoryEntry[] {
  if (!Array.isArray(entries)) {
    return []
  }

  return entries.flatMap((flatMapValue) => {
    const entry = flatMapValue && typeof flatMapValue === 'object'
      ? flatMapValue as Record<string, unknown>
      : null
    const bookmarkId = String(entry?.id || '').trim()
    if (!bookmarkId) {
      return []
    }

    const mappedResult: AvailabilityHistoryEntry = {
      id: bookmarkId,
      title: String(entry?.title || '未命名书签').trim() || '未命名书签',
      url: String(entry?.url || '').trim(),
      path: String(entry?.path || '').trim(),
      status: String(entry?.status || '').trim() === 'failed' ? 'failed' : 'review',
      streak: Math.max(1, Number(entry?.streak) || 1)
    }
    return [mappedResult]
  })
}

function normalizeDetectionHistoryRun(run: unknown): DetectionHistoryRun | null {
  if (!run || typeof run !== 'object') {
    return null
  }
  const source = run as Record<string, unknown>
  const summarySource = source.summary && typeof source.summary === 'object'
    ? source.summary as Record<string, unknown>
    : null

  const normalizedResults = normalizeHistoryResultArray(source.results)
  const normalizedNewResults = normalizeHistoryResultArray(source.newResults)
  const normalizedRecoveredResults = normalizeHistoryResultArray(source.recoveredResults)
  const reviewCount = normalizedResults.filter((entry) => entry.status === 'review').length
  const failedCount = normalizedResults.filter((entry) => entry.status === 'failed').length

  return {
    runId: String(source.runId || `run-${Number(source.completedAt) || Date.now()}`).trim(),
    completedAt: Number(source.completedAt) || 0,
    scope: normalizeHistoryRunScope(
      source.scope && typeof source.scope === 'object'
        ? source.scope as { type?: unknown; folderId?: unknown; label?: unknown }
        : null
    ),
    results: normalizedResults.map((entry) => ({
      ...entry,
      streak: Math.max(1, Number(entry.streak) || 1)
    })),
    newResults: normalizedNewResults,
    recoveredResults: normalizedRecoveredResults,
    summary: {
      totalAbnormal:
        Number(summarySource?.totalAbnormal) ||
        normalizedResults.length,
      newCount:
        Number(summarySource?.newCount) ||
        normalizedNewResults.length,
      persistentCount:
        Number(summarySource?.persistentCount) ||
        Math.max(normalizedResults.length - normalizedNewResults.length, 0),
      recoveredCount:
        Number(summarySource?.recoveredCount) ||
        normalizedRecoveredResults.length,
      reviewCount:
        Number(summarySource?.reviewCount) ||
        reviewCount,
      failedCount:
        Number(summarySource?.failedCount) ||
        failedCount
    }
  }
}

function normalizeHistoryEntrySource(entries: unknown): unknown[] {
  if (entries instanceof Map) {
    return [...entries.values()]
  }

  return Array.isArray(entries) ? entries : []
}

function normalizeHistoryBookmarkIdSet(bookmarkIds: unknown): Set<string> {
  const source = bookmarkIds instanceof Set
    ? [...bookmarkIds]
    : Array.isArray(bookmarkIds)
      ? bookmarkIds
      : []

  return new Set(source.flatMap((bookmarkId) => {
    const normalizedId = String(bookmarkId || '').trim()
    return normalizedId ? [normalizedId] : []
  }))
}

function normalizeHealthyBookmarkEvidence(evidence: unknown): Map<string, string> {
  const normalizedEvidence = new Map<string, string>()
  const sourceEntries: Array<[unknown, unknown]> = evidence instanceof Map
    ? [...evidence.entries()]
    : evidence instanceof Set
      ? [...evidence].map((bookmarkId): [unknown, unknown] => [bookmarkId, ''])
      : Array.isArray(evidence)
        ? evidence.map((entry): [unknown, unknown] => {
            if (entry && typeof entry === 'object') {
              const item = entry as { id?: unknown; url?: unknown }
              return [item.id, item.url]
            }
            return [entry, '']
          })
        : []

  for (const [bookmarkId, url] of sourceEntries) {
    const normalizedId = String(bookmarkId || '').trim()
    if (normalizedId) {
      normalizedEvidence.set(normalizedId, String(url || '').trim())
    }
  }

  return normalizedEvidence
}

export function isSameHistoryEntryIdentity(
  left: HistoryEntryIdentityLike | null | undefined,
  right: HistoryEntryIdentityLike | null | undefined
): boolean {
  const leftId = String(left?.id || '').trim()
  const rightId = String(right?.id || '').trim()
  const leftUrl = String(left?.url || '').trim()
  const rightUrl = String(right?.url || '').trim()
  return Boolean(leftId && leftId === rightId && leftUrl && leftUrl === rightUrl)
}

export function hasMatchingPreviousHistoryEntry(result: HistoryEntryIdentityLike | null | undefined): boolean {
  const bookmarkId = String(result?.id || '').trim()
  return isSameHistoryEntryIdentity(
    managerState.previousHistoryMap.get(bookmarkId),
    result
  )
}

interface AvailabilityHistoryRunFinalizationInput {
  checkedHealthyBookmarks?: unknown[] | Set<unknown> | Map<unknown, unknown>
  checkedHealthyBookmarkIds?: unknown[] | Set<unknown>
  completedAt?: number
  currentEntries?: unknown[] | Map<unknown, unknown>
  previousEntries?: unknown[] | Map<unknown, unknown>
  scope?: unknown
}

export function finalizeAvailabilityHistoryRun({
  checkedHealthyBookmarks = [],
  checkedHealthyBookmarkIds = [],
  completedAt = Date.now(),
  currentEntries = [],
  previousEntries = [],
  scope = null
}: AvailabilityHistoryRunFinalizationInput = {}) {
  const previousHistoryMap = new Map(
    normalizeHistoryResultArray(normalizeHistoryEntrySource(previousEntries))
      .map((entry) => [entry.id, entry])
  )
  const currentEntriesMap = new Map()
  const checkedHealthyIds = normalizeHistoryBookmarkIdSet(checkedHealthyBookmarkIds)
  const checkedHealthyEvidence = normalizeHealthyBookmarkEvidence(checkedHealthyBookmarks)
  const normalizedCompletedAt = Number.isFinite(Number(completedAt))
    ? Number(completedAt)
    : Date.now()

  for (const result of normalizeHistoryResultArray(normalizeHistoryEntrySource(currentEntries))) {
    currentEntriesMap.set(result.id, result)
  }

  const nextEntries = [...currentEntriesMap.values()].sort((left, right) => {
    return compareByPathTitle(left, right)
  })
  const newResults = nextEntries.filter((entry) => {
    return !isSameHistoryEntryIdentity(previousHistoryMap.get(entry.id), entry)
  })
  const recoveredResults = [...previousHistoryMap.values()]
    .filter((entry) => {
      const healthyUrl = checkedHealthyEvidence.get(entry.id)
      const hasMatchingHealthyEvidence =
        healthyUrl === entry.url ||
        (checkedHealthyIds.has(entry.id) && !checkedHealthyEvidence.has(entry.id))
      return hasMatchingHealthyEvidence && !currentEntriesMap.has(entry.id)
    })
    .sort((left, right) => compareByPathTitle(left, right))
  const reviewCount = nextEntries.filter((entry) => entry.status === 'review').length
  const failedCount = nextEntries.filter((entry) => entry.status === 'failed').length

  return {
    runId: `run-${normalizedCompletedAt}`,
    completedAt: normalizedCompletedAt,
    scope: normalizeHistoryRunScope(
      scope && typeof scope === 'object'
        ? scope as { type?: unknown; folderId?: unknown; label?: unknown }
        : null
    ),
    results: nextEntries,
    newResults,
    recoveredResults,
    summary: {
      totalAbnormal: nextEntries.length,
      newCount: newResults.length,
      persistentCount: nextEntries.length - newResults.length,
      recoveredCount: recoveredResults.length,
      reviewCount,
      failedCount
    }
  }
}

function normalizeDetectionHistoryRuns(rawHistory: Record<string, unknown>): DetectionHistoryRun[] {
  if (Array.isArray(rawHistory.runs)) {
    return rawHistory.runs.flatMap((run) => {
      const mappedResult = normalizeDetectionHistoryRun(run)
      return mappedResult ? [mappedResult] : []
    })
      .sort((left, right) => right.completedAt - left.completedAt)
  }

  if (Array.isArray(rawHistory.results)) {
    const legacyResults = normalizeHistoryResultArray(rawHistory.results)
    const completedAt = Number(rawHistory.lastRunAt) || 0
    const reviewCount = legacyResults.filter((entry) => entry.status === 'review').length
    const failedCount = legacyResults.filter((entry) => entry.status === 'failed').length

    const normalized = normalizeDetectionHistoryRun({
      runId: completedAt ? `legacy-${completedAt}` : 'legacy-run',
      completedAt,
      results: legacyResults.map((entry) => ({
        ...entry,
        streak: 1
      })),
      newResults: legacyResults,
      recoveredResults: [],
      summary: {
        totalAbnormal: legacyResults.length,
        newCount: legacyResults.length,
        persistentCount: 0,
        recoveredCount: 0,
        reviewCount,
        failedCount
      }
    })
    return normalized ? [normalized] : []
  }

  return []
}

function serializeDetectionHistory(runs: DetectionHistoryRun[]) {
  return {
    version: 2,
    runs: runs.slice(0, HISTORY_LOG_LIMIT).map((run) => ({
      runId: run.runId,
      completedAt: run.completedAt,
      scope: run.scope,
      results: run.results.map((result) => ({
        id: result.id,
        title: result.title,
        url: result.url,
        path: result.path,
        status: result.status,
        streak: result.streak
      })),
      newResults: run.newResults.map((result) => ({
        id: result.id,
        title: result.title,
        url: result.url,
        path: result.path,
        status: result.status,
        streak: result.streak
      })),
      recoveredResults: run.recoveredResults.map((result) => ({
        id: result.id,
        title: result.title,
        url: result.url,
        path: result.path,
        status: result.status,
        streak: result.streak
      })),
      summary: run.summary
    }))
  }
}

async function saveDetectionHistory(runs: DetectionHistoryRun[] = managerState.historyRuns) {
  await setLocalStorage({
    [STORAGE_KEYS.detectionHistory]: serializeDetectionHistory(runs)
  })
}

export function hydrateDetectionHistory(rawHistory: unknown, callbacks: HistorySectionCallbacks) {
  managerState.historyRuns = []
  managerState.previousHistoryMap = new Map()
  managerState.historyRecoveredResults = []
  managerState.historyNewCount = 0
  managerState.historyPersistentCount = 0

  if (!rawHistory || typeof rawHistory !== 'object') {
    managerState.historyLastRunAt = 0
    return
  }

  const normalizedRuns = normalizeDetectionHistoryRuns(rawHistory as Record<string, unknown>)
  managerState.historyRuns = normalizedRuns.slice(0, HISTORY_LOG_LIMIT)
  syncHistoryComparisonScope(callbacks)
}

function getLatestHistoryRunForScope(
  callbacks: Pick<HistorySectionCallbacks, 'getCurrentAvailabilityScopeMeta'>,
  scopeKey = callbacks.getCurrentAvailabilityScopeMeta().key
): DetectionHistoryRun | null {
  return managerState.historyRuns.find((run) => {
    return String(run?.scope?.key || 'all') === String(scopeKey || 'all')
  }) || null
}

export function getHistoryRunsForScope(
  callbacks: Pick<HistorySectionCallbacks, 'getCurrentAvailabilityScopeMeta'>,
  scopeKey = callbacks.getCurrentAvailabilityScopeMeta().key
): DetectionHistoryRun[] {
  return managerState.historyRuns.filter((run) => {
    return String(run?.scope?.key || 'all') === String(scopeKey || 'all')
  })
}

const historyRunResultMapCache = new WeakMap<DetectionHistoryRun, Map<string, AvailabilityHistoryEntry>>()

function getHistoryRunResultMap(run: DetectionHistoryRun): Map<string, AvailabilityHistoryEntry> {
  const cached = historyRunResultMapCache.get(run)
  if (cached) {
    return cached
  }
  const resultById = new Map<string, AvailabilityHistoryEntry>(
    (run.results || []).map((result): [string, AvailabilityHistoryEntry] => [String(result.id), result])
  )
  historyRunResultMapCache.set(run, resultById)
  return resultById
}

export function getHistoricalAbnormalStreak(
  bookmarkId: unknown,
  bookmarkUrl: unknown,
  callbacks: Pick<HistorySectionCallbacks, 'getCurrentAvailabilityScopeMeta'>
): number {
  const normalizedId = String(bookmarkId || '').trim()
  const normalizedUrl = String(bookmarkUrl || '').trim()
  if (!normalizedId || !normalizedUrl) {
    return 0
  }

  const currentScopeKey = callbacks.getCurrentAvailabilityScopeMeta().key
  let streak = 0

  for (const run of managerState.historyRuns) {
    if (String(run?.scope?.key || 'all') !== currentScopeKey) {
      continue
    }

    const resultById = getHistoryRunResultMap(run)
    const entry = resultById.get(normalizedId)
    if (!isSameHistoryEntryIdentity(entry, {
      id: normalizedId,
      url: normalizedUrl
    })) {
      break
    }

    streak += 1
  }

  return streak
}

export function syncHistoryComparisonScope(
  callbacks: Pick<HistorySectionCallbacks, 'getCurrentAvailabilityScopeMeta'>
) {
  managerState.previousHistoryMap = new Map()

  const latestScopeRun = getLatestHistoryRunForScope(callbacks)
  managerState.historyLastRunAt = latestScopeRun?.completedAt || 0
  managerState.historyRecoveredResults = latestScopeRun?.recoveredResults?.slice() || []
  managerState.historyNewCount = Number(latestScopeRun?.summary?.newCount) || 0
  managerState.historyPersistentCount = Number(latestScopeRun?.summary?.persistentCount) || 0

  for (const entry of latestScopeRun?.results || []) {
    managerState.previousHistoryMap.set(entry.id, {
      id: entry.id,
      title: entry.title,
      url: entry.url,
      path: entry.path,
      status: entry.status,
      streak: Number(entry.streak) || 1
    })
  }
}

export async function finalizeDetectionHistory(
  callbacks: Pick<HistorySectionCallbacks, 'getCurrentAvailabilityScopeMeta'>,
  {
    checkedHealthyBookmarks = [],
    checkedHealthyBookmarkIds = []
  }: Pick<
    AvailabilityHistoryRunFinalizationInput,
    'checkedHealthyBookmarks' | 'checkedHealthyBookmarkIds'
  > = {}
) {
  const scopeMeta = callbacks.getCurrentAvailabilityScopeMeta()
  const completedAt = Date.now()
  const latestRun = finalizeAvailabilityHistoryRun({
    checkedHealthyBookmarks,
    checkedHealthyBookmarkIds,
    completedAt,
    currentEntries: managerState.currentHistoryEntries,
    previousEntries: managerState.previousHistoryMap,
    scope: scopeMeta
  })
  const nextHistoryRuns = [latestRun, ...managerState.historyRuns]
    .slice(0, HISTORY_LOG_LIMIT)

  await saveDetectionHistory(nextHistoryRuns)
  managerState.historyRuns = nextHistoryRuns
  syncHistoryComparisonScope(callbacks)
}

export function syncHistoryEntryStatus(bookmarkId: unknown, status: string) {
  managerState.currentHistoryEntries = managerState.currentHistoryEntries.map((entry) => {
    if (String(entry.id) !== String(bookmarkId)) {
      return entry
    }

    return {
      ...entry,
      status
    }
  })
}

export function upsertAvailabilityHistoryEntry(result: HistoryEntryIdentityLike | null | undefined) {
  const bookmarkId = String(result?.id || '').trim()
  if (!bookmarkId || !result) {
    return
  }

  const nextEntry: AvailabilityHistoryEntry = {
    id: bookmarkId,
    title: String(result.title || '未命名书签'),
    url: String(result.url || ''),
    path: String(result.path || ''),
    status: String(result.status || 'review'),
    streak: Number(result.abnormalStreak) || 1
  }
  const existingIndex = managerState.currentHistoryEntries.findIndex((entry) => {
    return String(entry.id) === bookmarkId
  })

  if (existingIndex === -1) {
    managerState.currentHistoryEntries.push(nextEntry)
    return
  }

  managerState.currentHistoryEntries[existingIndex] = nextEntry
}

function getAvailabilityHistoryLogState(callbacks: Pick<HistorySectionCallbacks, 'getCurrentAvailabilityScopeMeta'>) {
  const scopeRuns = getHistoryRunsForScope(callbacks)

  if (!scopeRuns.length) {
    return {
      collapsed: false,
      emptyCopy: managerState.historyRuns.length
        ? '当前范围暂无检测日志。'
        : '完成检测后会保留日志。',
      maxAbnormalCount: 1,
      runs: []
    }
  }

  const maxAbnormalCount = Math.max(
    ...scopeRuns.map((run) => Math.max(Number(run.summary?.totalAbnormal) || 0, 1)),
    1
  )

  return {
    collapsed: managerState.historyLogsCollapsed,
    emptyCopy: '',
    maxAbnormalCount,
    runs: scopeRuns
  }
}

export function renderAvailabilityHistory(callbacks: Pick<HistorySectionCallbacks, 'getCurrentAvailabilityScopeMeta'>) {
  const scopeMeta = callbacks.getCurrentAvailabilityScopeMeta()
  const scopeRuns = getHistoryRunsForScope(callbacks)
  const latestRun = scopeRuns[0] || null

  publishAvailabilityHistory({
    controls: {
      clearDisabled:
        availabilityState.deleting ||
        availabilityState.running ||
        availabilityState.retestingSelection ||
        managerState.historyRuns.length === 0,
      logCount: scopeRuns.length,
      logToggleDisabled: scopeRuns.length === 0,
      logToggleLabel: managerState.historyLogsCollapsed ? '展开日志' : '收起日志',
      metrics: {
        newCount: managerState.historyNewCount,
        persistentCount: managerState.historyPersistentCount,
        recoveredCount: managerState.historyRecoveredResults.length
      },
      subtitle: getAvailabilityHistorySubtitle(scopeMeta, scopeRuns, latestRun),
      timestamp: managerState.historyLastRunAt ? formatDateTime(managerState.historyLastRunAt) : '尚无历史'
    },
    log: getAvailabilityHistoryLogState(callbacks),
    recovered: {
      results: managerState.historyRecoveredResults,
      emptyCopy: managerState.historyLastRunAt
        ? '最近一次未发现已恢复。'
        : managerState.historyRuns.length
          ? '当前范围暂无已恢复记录。'
          : '完成检测后显示已恢复书签。'
    },
  })
}

function getAvailabilityHistorySubtitle(
  _scopeMeta: HistoryRunScope,
  scopeRuns: DetectionHistoryRun[],
  latestRun: DetectionHistoryRun | null
): string {
  // The scope picker already names the current scope.
  if (scopeRuns.length) {
    return `${scopeRuns.length} 次记录，最近一次 ${formatDateTime(latestRun?.completedAt || 0)}`
  }
  if (managerState.historyRuns.length) {
    return `当前范围暂无历史；全部范围 ${managerState.historyRuns.length} 次。`
  }
  return '完成检测后保留日志和趋势。'
}

export async function clearDetectionHistoryLogs(callbacks: HistorySectionCallbacks) {
  if (
    availabilityState.deleting ||
    availabilityState.runSessionActive ||
    managerState.historyRuns.length === 0
  ) {
    return
  }

  const confirmed = callbacks.confirm
    ? await callbacks.confirm({
        title: `清空 ${managerState.historyRuns.length} 次检测历史日志？`,
        copy: '检测历史、趋势对比和连续异常计数会被清除。当前检测结果不会被删除。',
        confirmLabel: '清空历史日志',
        tone: 'warning'
      })
    : true
  if (!confirmed) {
    return
  }

  const releaseMutationLock = await callbacks.claimAvailabilityMutationLock?.()
  if (!releaseMutationLock) {
    return
  }

  try {
    await saveDetectionHistory([])
    managerState.historyRuns = []
    managerState.previousHistoryMap = new Map()
    managerState.historyLastRunAt = 0
    managerState.historyRecoveredResults = []
    managerState.historyNewCount = 0
    managerState.historyPersistentCount = 0
    managerState.historyLogsCollapsed = false
    availabilityState.reviewResults = availabilityState.reviewResults.map((result) => ({
      ...result,
      historyStatus: '',
      abnormalStreak: 0
    }))
    availabilityState.failedResults = availabilityState.failedResults.map((result) => ({
      ...result,
      historyStatus: '',
      abnormalStreak: 0
    }))
    availabilityState.lastError = '已清空历史日志。'
    callbacks.renderAvailabilitySection?.()
  } finally {
    releaseMutationLock()
  }
}

export function toggleHistoryLogsCollapsed(callbacks: Pick<HistorySectionCallbacks, 'getCurrentAvailabilityScopeMeta'>) {
  if (!getHistoryRunsForScope(callbacks).length) {
    return
  }

  managerState.historyLogsCollapsed = !managerState.historyLogsCollapsed
  renderAvailabilityHistory(callbacks)
}
