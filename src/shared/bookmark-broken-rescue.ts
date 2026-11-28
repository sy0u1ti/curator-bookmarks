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
import { retirePendingRead } from './bookmark-availability-read.js'
import {
  asRow, brokenStatus, captureFailureReceipts, confirmedHistoryFailure, confirmedPendingIndex,
  currentBrokenMatches, evidenceRows, type FailureReceipts
} from './bookmark-broken-evidence.js'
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

export interface BookmarkBrokenDetail extends FailureReceipts {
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

export function extractBookmarkBrokenDetail(input: {
  bookmarkId: string
  url?: string
  detectionHistory?: unknown
  pendingAvailabilityResults?: unknown
}): BookmarkBrokenDetail | null {
  const bookmarkId = String(input.bookmarkId || '').trim(), url = String(input.url || '').trim()
  if (!bookmarkId || !url) return null
  const match = currentBrokenMatches([{ id: bookmarkId, url }], input.detectionHistory, input.pendingAvailabilityResults).get(bookmarkId)
  if (!match) return null
  const { entry, source, status } = match
  const streak = Math.max(1, Math.floor(Number(entry.streak) || 1))
  return {
    bookmarkId, url, source, status, streak, reason: readBrokenReason(entry, streak),
    detectedAt: Number(source === 'pending' ? entry.checkedAt || entry.updatedAt : match.history?.completedAt) || 0,
    ...captureFailureReceipts(match, input.detectionHistory, input.pendingAvailabilityResults, bookmarkId, url)
  }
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
  bookmarkId: string; title: string; url: string; path?: string; brokenDetail?: BookmarkBrokenDetail | null
}): Promise<void> {
  const id = String(input.bookmarkId || '').trim(), url = typeof input.url === 'string' ? input.url.trim() : ''
  const detail = input.brokenDetail
  if (!id || !url || !detail || detail.bookmarkId !== id || detail.url !== url || (!detail.historyRun && !detail.pendingReceipt)) return
  const historyKey = STORAGE_KEYS.detectionHistory, pendingKey = STORAGE_KEYS.pendingAvailabilityResults
  await withLocalStorageTransaction(async transaction => {
    const stored = await getLocalStorage([historyKey, pendingKey], { requireSnapshot: true })
    const patch: Record<string, unknown> = {}
    const pending = stored[pendingKey], index = confirmedPendingIndex(pending, detail.pendingReceipt, id, url)
    if (index >= 0) {
      const remaining = evidenceRows(pending, 'results').filter((_, position) => position !== index)
      patch[pendingKey] = Array.isArray(pending) ? remaining : { ...asRow(pending), results: remaining }
    }
    const history = stored[historyKey], confirmed = confirmedHistoryFailure(history, detail.historyRun, id, url)
    if (confirmed) {
      const { run, entry, resultIndex, newIndex } = confirmed
      const results = evidenceRows(run, 'results').filter((_, index) => index !== resultIndex)
      const newResults = newIndex >= 0 ? (run.newResults as unknown[]).filter((_, index) => index !== newIndex) : undefined
      const newCount = newResults?.length ?? (Array.isArray(run.newResults) ? run.newResults.length : 0)
      const recoveredResults = [entry, ...(Array.isArray(run.recoveredResults) ? run.recoveredResults : [])]
      const updated = { ...run, results, ...(newResults ? { newResults } : {}), recoveredResults, summary: { ...asRow(run.summary),
        totalAbnormal: results.length, newCount, persistentCount: Math.max(0, results.length - newCount),
        recoveredCount: recoveredResults.length, reviewCount: results.filter(row => asRow(row)?.status === 'review').length,
        failedCount: results.filter(row => brokenStatus(asRow(row)?.status)).length
      } }
      const runs = evidenceRows(history, 'runs').map(item => item === run ? updated : item)
      patch[historyKey] = Array.isArray(history) ? runs : { ...asRow(history), runs }
    }
    if (!Object.keys(patch).length) return
    await setLocalStorage(patch, { transaction })
    if (index >= 0) retirePendingRead()
  })
}

export async function applyBookmarkWaybackReplacement(input: {
  bookmarkId: string
  brokenDetail?: BookmarkBrokenDetail | null
  expectedCurrentUrl?: string
  snapshotUrl: string
  snapshotDate?: string
  title?: string
  folderPath?: string
  source?: 'popup' | 'newtab' | 'options'
}): Promise<ApplyWaybackReplacementResult> {
  const bookmarkId = String(input.bookmarkId || '').trim()
  const safeSnapshotUrl = normalizeWaybackSnapshotUrl(input.snapshotUrl)
  const { brokenDetail } = input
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
        brokenDetail,
        title: bookmarkTitle,
        url: previousUrl,
        path: bookmarkPath
      })
    } catch (syncError) {
      console.warn('[Curator] 时光机替换后回写失效检测记录失败', syncError)
      syncWarnings.push('网址已替换，检测记录未同步。' + (syncError instanceof Error ? syncError.message : ''))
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
