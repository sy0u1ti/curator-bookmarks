import { withSuppressedAutoBookmarkMutations } from './auto-mutation-suppression.js'
import { getBookmarkById, updateBookmark } from './bookmarks-api.js'
import {
  appendBookmarkNotes,
  BOOKMARK_TAG_NOTES_LIMIT,
  setBookmarkNotes,
  syncBookmarkTagRecordUrl
} from './bookmark-tags.js'
import {
  formatBookmarkUrlSyncWarning,
  rollbackBookmarkUrlSync,
  syncBookmarkUrlChanges,
  type BookmarkUrlSyncRollback
} from './bookmark-url-sync.js'
import { STORAGE_KEYS } from './constants.js'
import { getLocalStorage, setLocalStorage, withLocalStorageTransaction } from './storage.js'
import {
  assessWaybackEligibility,
  canAppendWaybackRecoveryNote,
  formatWaybackRecoveryNote,
  hasWaybackRecoveryNoteForUrl,
  lookupWaybackSnapshot,
  normalizeWaybackSnapshotUrl,
  WAYBACK_API_ORIGIN_PATTERN,
  type WaybackSnapshotMatch
} from './wayback-recovery.js'

export interface BookmarkBrokenDetail {
  bookmarkId: string
  url: string
  status: 'failed' | 'broken'
  reason: string
  streak: number
  detectedAt: number
  source: 'pending' | 'history'
}

export type WaybackPermissionResult = { ok: true } | { ok: false; error: string }

export type BookmarkWaybackQueryResult =
  | {
      ok: true
      found: true
      requestedUrl: string
      calendarUrl: string
      snapshot: WaybackSnapshotMatch
    }
  | {
      ok: true
      found: false
      requestedUrl: string
      calendarUrl: string
      reason: string
    }
  | {
      ok: false
      calendarUrl: string
      error: string
      ineligible?: boolean
      permissionDenied?: boolean
      aborted?: boolean
    }

export type ApplyWaybackReplacementResult =
  | {
      ok: true
      nextUrl: string
      previousUrl?: string
      previousNotes?: string
      noteAppended: boolean
      noteSkippedDueToLimit: boolean
      historySyncError?: string
      urlSyncRollback?: BookmarkUrlSyncRollback
    }
  | {
      ok: false
      error: string
    }

function normalizeBrokenStatus(status: unknown): 'failed' | 'broken' | null {
  const normalized = String(status ?? '').trim().toLowerCase()
  if (normalized === 'failed' || normalized === 'broken') {
    return normalized
  }
  return null
}

function readBrokenReason(entry: Record<string, unknown>, streak: number): string {
  const direct = String(entry.reason || entry.error || entry.message || '').trim()
  if (direct) {
    return direct
  }
  const statusCode = Number(entry.statusCode ?? entry.httpStatus)
  if (Number.isInteger(statusCode) && statusCode >= 400) {
    return `HTTP ${statusCode}`
  }
  return streak > 1 ? `连续 ${streak} 次检测不可达` : '最近检测不可访问'
}

function urlMatchesEntry(entryUrl: unknown, bookmarkUrl: string): boolean {
  const normalizedEntry = String(entryUrl || '').trim()
  const normalizedBookmark = bookmarkUrl.trim()
  if (!normalizedEntry || !normalizedBookmark) {
    return true
  }
  return normalizedEntry === normalizedBookmark
}

function extractHistoryRuns(rawDetectionHistory: unknown): Record<string, unknown>[] {
  const rawList = Array.isArray(rawDetectionHistory)
    ? rawDetectionHistory
    : rawDetectionHistory &&
        typeof rawDetectionHistory === 'object' &&
        Array.isArray((rawDetectionHistory as { runs?: unknown }).runs)
      ? (rawDetectionHistory as { runs: unknown[] }).runs
      : []
  return rawList.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
}

function findLatestHistoryRun(runs: Record<string, unknown>[]): Record<string, unknown> | null {
  let latest: Record<string, unknown> | null = null
  let latestCompletedAt = Number.NEGATIVE_INFINITY
  for (const run of runs) {
    const completedAt = Number(run.completedAt) || 0
    if (!latest || completedAt > latestCompletedAt) {
      latest = run
      latestCompletedAt = completedAt
    }
  }
  return latest
}

export function extractBookmarkBrokenDetail(input: {
  bookmarkId: string
  url?: string
  detectionHistory?: unknown
  pendingAvailabilityResults?: unknown
}): BookmarkBrokenDetail | null {
  const bookmarkId = String(input.bookmarkId || '').trim()
  const bookmarkUrl = String(input.url || '').trim()
  if (!bookmarkId) {
    return null
  }

  const pendingEntries = Array.isArray(input.pendingAvailabilityResults)
    ? input.pendingAvailabilityResults
    : input.pendingAvailabilityResults &&
        typeof input.pendingAvailabilityResults === 'object' &&
        Array.isArray((input.pendingAvailabilityResults as { results?: unknown }).results)
      ? (input.pendingAvailabilityResults as { results: unknown[] }).results
      : []

  for (const rawEntry of pendingEntries) {
    if (!rawEntry || typeof rawEntry !== 'object') continue
    const entry = rawEntry as Record<string, unknown>
    if (String(entry.id || '').trim() !== bookmarkId) continue
    const status = normalizeBrokenStatus(entry.status)
    if (!status || !urlMatchesEntry(entry.url, bookmarkUrl)) continue
    const streak = Math.max(1, Math.floor(Number(entry.streak) || 1))
    return {
      bookmarkId,
      url: String(entry.url || bookmarkUrl).trim(),
      status,
      reason: readBrokenReason(entry, streak),
      streak,
      detectedAt: Number(entry.checkedAt || entry.updatedAt) || 0,
      source: 'pending'
    }
  }

  const latestRun = findLatestHistoryRun(extractHistoryRuns(input.detectionHistory))
  if (!latestRun) {
    return null
  }

  const recoveredIds = new Set<string>()
  if (Array.isArray(latestRun.recoveredResults)) {
    for (const entry of latestRun.recoveredResults) {
      const id = String((entry as { id?: unknown })?.id || '').trim()
      if (id) recoveredIds.add(id)
    }
  }
  if (recoveredIds.has(bookmarkId)) {
    return null
  }

  if (Array.isArray(latestRun.results)) {
    for (const rawEntry of latestRun.results) {
      if (!rawEntry || typeof rawEntry !== 'object') continue
      const entry = rawEntry as Record<string, unknown>
      if (String(entry.id || '').trim() !== bookmarkId) continue
      const status = normalizeBrokenStatus(entry.status)
      if (!status || !urlMatchesEntry(entry.url, bookmarkUrl)) continue
      const streak = Math.max(1, Math.floor(Number(entry.streak) || 1))
      return {
        bookmarkId,
        url: String(entry.url || bookmarkUrl).trim(),
        status,
        reason: readBrokenReason(entry, streak),
        streak,
        detectedAt: Number(latestRun.completedAt) || 0,
        source: 'history'
      }
    }
  }

  return null
}

export function requestWaybackApiPermission(): Promise<WaybackPermissionResult> {
  const permissionsApi = typeof chrome !== 'undefined' ? chrome?.permissions : undefined
  if (!permissionsApi || typeof permissionsApi.request !== 'function') {
    return Promise.resolve({ ok: true })
  }
  return new Promise<WaybackPermissionResult>((resolve) => {
    try {
      permissionsApi.request({ origins: [WAYBACK_API_ORIGIN_PATTERN] }, (granted) => {
        const lastError = chrome.runtime?.lastError
        if (lastError) {
          resolve({
            ok: false,
            error: `请求 archive.org 权限失败：${lastError.message || '权限请求异常'}，可直接打开时光机日历查看。`
          })
          return
        }
        if (!granted) {
          resolve({
            ok: false,
            error: '未授予 archive.org 访问权限，可直接打开时光机日历查看。'
          })
          return
        }
        resolve({ ok: true })
      })
    } catch (error) {
      resolve({
        ok: false,
        error: `请求 archive.org 权限失败：${error instanceof Error ? error.message : String(error || '未知错误')}`
      })
    }
  })
}

export async function queryBookmarkWaybackArchive(
  rawUrl: string,
  options: {
    signal?: AbortSignal
    timeoutMs?: number
    fetchImpl?: typeof fetch
    requestPermission?: () => Promise<WaybackPermissionResult>
  } = {}
): Promise<BookmarkWaybackQueryResult> {
  const eligibility = assessWaybackEligibility(rawUrl)
  if ('message' in eligibility) {
    return {
      ok: false,
      ineligible: true,
      calendarUrl: '',
      error: eligibility.message
    }
  }

  const permission = await (options.requestPermission ? options.requestPermission() : requestWaybackApiPermission())
  if ('error' in permission) {
    return {
      ok: false,
      permissionDenied: true,
      calendarUrl: eligibility.calendarUrl,
      error: permission.error
    }
  }

  const lookup = await lookupWaybackSnapshot(eligibility.normalizedUrl, {
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    fetchImpl: options.fetchImpl
  })
  if ('error' in lookup) {
    return {
      ok: false,
      calendarUrl: lookup.calendarUrl,
      error: lookup.error,
      aborted: lookup.aborted
    }
  }
  if (!('snapshot' in lookup)) {
    return {
      ok: true,
      found: false,
      requestedUrl: lookup.requestedUrl,
      calendarUrl: lookup.calendarUrl,
      reason: lookup.reason
    }
  }
  return {
    ok: true,
    found: true,
    requestedUrl: lookup.requestedUrl,
    calendarUrl: lookup.calendarUrl,
    snapshot: lookup.snapshot
  }
}

export async function markBookmarkRecoveredInAvailabilityStorage(input: {
  bookmarkId: string
  title: string
  url: string
  path?: string
}): Promise<void> {
  const bookmarkId = String(input.bookmarkId || '').trim()
  if (!bookmarkId) return

  await withLocalStorageTransaction(async (transaction) => {
    const stored = await getLocalStorage([
      STORAGE_KEYS.detectionHistory,
      STORAGE_KEYS.pendingAvailabilityResults
    ])
    const patch: Record<string, unknown> = {}

    const rawPending = stored[STORAGE_KEYS.pendingAvailabilityResults]
    if (Array.isArray(rawPending)) {
      const nextPending = rawPending.filter((entry) => String((entry as { id?: unknown })?.id || '').trim() !== bookmarkId)
      if (nextPending.length !== rawPending.length) {
        patch[STORAGE_KEYS.pendingAvailabilityResults] = nextPending
      }
    } else if (rawPending && typeof rawPending === 'object' && Array.isArray((rawPending as { results?: unknown }).results)) {
      const pendingObj = rawPending as Record<string, unknown> & { results: unknown[] }
      const nextResults = pendingObj.results.filter((entry) => String((entry as { id?: unknown })?.id || '').trim() !== bookmarkId)
      if (nextResults.length !== pendingObj.results.length) {
        patch[STORAGE_KEYS.pendingAvailabilityResults] = { ...pendingObj, results: nextResults }
      }
    }

    const rawHistory = stored[STORAGE_KEYS.detectionHistory]
    if (rawHistory && typeof rawHistory === 'object' && Array.isArray((rawHistory as { runs?: unknown }).runs)) {
      const historyObj = rawHistory as Record<string, unknown> & { runs: unknown[] }
      const runs = historyObj.runs.map((item) => (item && typeof item === 'object' ? { ...(item as Record<string, unknown>) } : item))
      let latestIndex = -1
      let latestCompletedAt = Number.NEGATIVE_INFINITY
      for (let index = 0; index < runs.length; index += 1) {
        const candidate = runs[index]
        if (!candidate || typeof candidate !== 'object') continue
        const completedAt = Number((candidate as Record<string, unknown>).completedAt) || 0
        if (latestIndex === -1 || completedAt > latestCompletedAt) {
          latestIndex = index
          latestCompletedAt = completedAt
        }
      }
      if (latestIndex >= 0) {
        const latestRun = runs[latestIndex] as Record<string, unknown>
        const currentResults = Array.isArray(latestRun.results) ? latestRun.results : []
        const removedEntry = currentResults.find(
          (entry) => String((entry as { id?: unknown })?.id || '').trim() === bookmarkId
        ) as Record<string, unknown> | undefined
        const nextResults = currentResults.filter(
          (entry) => String((entry as { id?: unknown })?.id || '').trim() !== bookmarkId
        )
        const currentNewResults = Array.isArray(latestRun.newResults) ? latestRun.newResults : []
        const nextNewResults = currentNewResults.filter(
          (entry) => String((entry as { id?: unknown })?.id || '').trim() !== bookmarkId
        )
        const currentRecovered = Array.isArray(latestRun.recoveredResults) ? latestRun.recoveredResults : []
        const alreadyRecovered = currentRecovered.some(
          (entry) => String((entry as { id?: unknown })?.id || '').trim() === bookmarkId
        )
        if (removedEntry || !alreadyRecovered) {
          const recoveredEntry = {
            id: bookmarkId,
            title: String(removedEntry?.title || input.title || '未命名书签'),
            url: String(removedEntry?.url || input.url || ''),
            path: String(removedEntry?.path || input.path || ''),
            status: String(removedEntry?.status || 'failed'),
            streak: Math.max(1, Math.floor(Number(removedEntry?.streak) || 1))
          }
          const nextRecovered = alreadyRecovered ? currentRecovered : [recoveredEntry, ...currentRecovered]
          const reviewCount = nextResults.filter((entry) => (entry as { status?: unknown })?.status === 'review').length
          const failedCount = nextResults.filter((entry) => normalizeBrokenStatus((entry as { status?: unknown })?.status) !== null).length
          runs[latestIndex] = {
            ...latestRun,
            results: nextResults,
            newResults: nextNewResults,
            recoveredResults: nextRecovered,
            summary: {
              ...(latestRun.summary && typeof latestRun.summary === 'object' ? (latestRun.summary as Record<string, unknown>) : {}),
              totalAbnormal: nextResults.length,
              newCount: nextNewResults.length,
              persistentCount: Math.max(0, nextResults.length - nextNewResults.length),
              recoveredCount: nextRecovered.length,
              reviewCount,
              failedCount
            }
          }
          patch[STORAGE_KEYS.detectionHistory] = { ...historyObj, runs }
        }
      }
    }

    if (Object.keys(patch).length > 0) {
      await setLocalStorage(patch, { transaction })
    }
  })
}

export async function applyBookmarkWaybackReplacement(input: {
  bookmarkId: string
  expectedCurrentUrl?: string
  snapshotUrl: string
  snapshotDate?: string
  title?: string
  folderPath?: string
  source?: 'popup' | 'newtab' | 'options'
}): Promise<ApplyWaybackReplacementResult> {
  const bookmarkId = String(input.bookmarkId || '').trim()
  const safeSnapshotUrl = normalizeWaybackSnapshotUrl(input.snapshotUrl)
  if (!bookmarkId || !safeSnapshotUrl) {
    return { ok: false, error: '时光机存档链接无效，无法替换书签。' }
  }

  try {
    const liveBookmark = await getBookmarkById(bookmarkId)
    if (!liveBookmark || !liveBookmark.url) {
      return { ok: false, error: '该书签已不存在，无法替换链接。' }
    }
    const previousUrl = String(liveBookmark.url)
    const bookmarkTitle = String(liveBookmark.title || input.title || '未命名书签')
    const bookmarkPath = String(input.folderPath || '')
    if (input.expectedCurrentUrl && previousUrl !== input.expectedCurrentUrl) {
      return { ok: false, error: '书签链接已在其他位置被修改，请重新核对后再替换。' }
    }
    if (previousUrl === safeSnapshotUrl) {
      return { ok: false, error: '当前书签已指向该时光机存档链接。' }
    }

    const { createAutoBackupBeforeDangerousOperation } = await import('./backup.js')
    await createAutoBackupBeforeDangerousOperation({
      kind: 'redirect-url-update',
      source: input.source ?? 'popup',
      reason: `时光机存档恢复书签：${bookmarkTitle}`,
      targetBookmarkIds: [bookmarkId],
      estimatedChangeCount: 1
    })

    let noteAppended = false
    let noteSkippedDueToLimit = false
    let previousNotes = ''
    let tagMetadataUpdated = false

    await withSuppressedAutoBookmarkMutations(async () => {
      const recoveryNote = formatWaybackRecoveryNote(previousUrl, input.snapshotDate)
      if (recoveryNote) {
        const noteResult = await appendBookmarkNotes(
          { bookmarkId, url: safeSnapshotUrl, title: bookmarkTitle, path: bookmarkPath },
          (existingNotes) => {
            previousNotes = existingNotes
            if (hasWaybackRecoveryNoteForUrl(existingNotes, previousUrl)) {
              return { appended: false, nextNotes: existingNotes }
            }
            if (!canAppendWaybackRecoveryNote(existingNotes, recoveryNote, BOOKMARK_TAG_NOTES_LIMIT)) {
              noteSkippedDueToLimit = true
              return { appended: false, nextNotes: existingNotes }
            }
            const nextNotes = existingNotes ? `${existingNotes}\n${recoveryNote}` : recoveryNote
            return { appended: true, nextNotes }
          }
        )
        noteAppended = noteResult.appended
        tagMetadataUpdated = noteResult.appended
      }
      if (!tagMetadataUpdated) {
        await syncBookmarkTagRecordUrl({
          bookmarkId,
          url: safeSnapshotUrl,
          title: bookmarkTitle,
          path: bookmarkPath
        })
        tagMetadataUpdated = true
      }

      try {
        await updateBookmark(bookmarkId, { url: safeSnapshotUrl })
      } catch (updateError) {
        if (noteAppended) {
          await setBookmarkNotes(
            { bookmarkId, url: previousUrl, title: bookmarkTitle, path: bookmarkPath },
            previousNotes
          ).catch((rollbackError) => {
            console.warn('时光机替换失败后回滚书签笔记失败。', rollbackError)
          })
        } else if (tagMetadataUpdated) {
          await syncBookmarkTagRecordUrl({
            bookmarkId,
            url: previousUrl,
            title: bookmarkTitle,
            path: bookmarkPath
          }).catch((rollbackError) => {
            console.warn('时光机替换失败后回滚标签链接失败。', rollbackError)
          })
        }
        throw updateError
      }
    })

    const syncWarnings: string[] = []
    let urlSyncRollback: BookmarkUrlSyncRollback | undefined
    try {
      const auxResult = await syncBookmarkUrlChanges(
        [{ bookmarkId, previousUrl, nextUrl: safeSnapshotUrl, title: bookmarkTitle, path: bookmarkPath }],
        { mode: 'preserve-snapshot', skipTagSync: true }
      )
      urlSyncRollback = auxResult.rollback
    } catch (auxError) {
      console.warn('[Curator] 时光机替换后同步快照/提醒/稍后阅读链接失败', auxError)
      syncWarnings.push(formatBookmarkUrlSyncWarning(auxError, '快照/提醒/稍后阅读链接同步失败'))
    }

    try {
      await markBookmarkRecoveredInAvailabilityStorage({
        bookmarkId,
        title: bookmarkTitle,
        url: previousUrl,
        path: bookmarkPath
      })
    } catch (syncError) {
      console.warn('[Curator] 时光机替换后回写失效检测记录失败', syncError)
      syncWarnings.push(syncError instanceof Error ? syncError.message : '回写失效检测记录失败。')
    }

    const historySyncError = syncWarnings.length > 0 ? syncWarnings.join('；') : undefined
    return {
      ok: true,
      nextUrl: safeSnapshotUrl,
      previousUrl,
      previousNotes,
      noteAppended,
      noteSkippedDueToLimit,
      historySyncError,
      urlSyncRollback
    }
  } catch (error) {
    console.warn('[Curator] 速览时光机替换书签链接失败', error)
    return {
      ok: false,
      error: error instanceof Error ? `替换存档链接失败：${error.message}` : '替换存档链接失败，请稍后重试。'
    }
  }
}

export async function undoBookmarkWaybackReplacement(input: {
  bookmarkId: string
  previousUrl: string
  replacedUrl: string
  previousNotes?: string
  noteAppended?: boolean
  title?: string
  folderPath?: string
  urlSyncRollback?: BookmarkUrlSyncRollback | null
}): Promise<{ ok: true; warning?: string } | { ok: false; error: string }> {
  const bookmarkId = String(input.bookmarkId || '').trim()
  const previousUrl = String(input.previousUrl || '').trim()
  if (!bookmarkId || !previousUrl) {
    return { ok: false, error: '缺少原链接信息，无法撤销时光机替换。' }
  }
  try {
    const liveBookmark = await getBookmarkById(bookmarkId)
    if (!liveBookmark || !liveBookmark.url) {
      return { ok: false, error: '目标书签已不存在，无法撤销替换。' }
    }
    if (input.replacedUrl && String(liveBookmark.url) !== input.replacedUrl) {
      return { ok: false, error: '书签链接已在其他位置被修改，无法撤销替换。' }
    }
    const bookmarkTitle = String(liveBookmark.title || input.title || '未命名书签')
    const bookmarkPath = String(input.folderPath || '')
    await withSuppressedAutoBookmarkMutations(async () => {
      await updateBookmark(bookmarkId, { url: previousUrl })
    })
    const warnings: string[] = []
    try {
      if (input.noteAppended) {
        await setBookmarkNotes(
          { bookmarkId, url: previousUrl, title: bookmarkTitle, path: bookmarkPath },
          String(input.previousNotes ?? '')
        )
      } else {
        await syncBookmarkTagRecordUrl({
          bookmarkId,
          url: previousUrl,
          title: bookmarkTitle,
          path: bookmarkPath
        })
      }
    } catch (tagError) {
      console.warn('[Curator] 撤销时光机替换后还原标签备注失败', tagError)
      warnings.push(formatBookmarkUrlSyncWarning(tagError, '标签与笔记还原失败'))
    }
    try {
      if (input.urlSyncRollback) {
        await rollbackBookmarkUrlSync(input.urlSyncRollback, { bookmarkIds: [bookmarkId], skipTagSync: true })
      } else {
        await syncBookmarkUrlChanges(
          [{ bookmarkId, previousUrl: input.replacedUrl, nextUrl: previousUrl, title: bookmarkTitle, path: bookmarkPath }],
          { mode: 'preserve-snapshot', skipTagSync: true }
        )
      }
    } catch (auxError) {
      console.warn('[Curator] 撤销时光机替换后回退关联存储失败', auxError)
      warnings.push(formatBookmarkUrlSyncWarning(auxError, '快照/提醒/稍后阅读回退失败'))
    }
    return { ok: true, warning: warnings.length > 0 ? warnings.join('；') : undefined }
  } catch (error) {
    console.warn('[Curator] 撤销时光机替换失败', error)
    return { ok: false, error: error instanceof Error ? error.message : '撤销时光机替换失败，请重试。' }
  }
}
