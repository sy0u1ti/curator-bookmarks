import type { NavigationNetworkEvidence, NavigationStatus } from './types.js'
import { isRecycleReplacementScope } from './dormant-recycle-journal.js'
import type { BookmarkTagAnalysisInput } from './bookmark-tags.js'
import { isSafeHttpUrl } from './safe-url.js'
import type {
  BackupRestoreMode,
  BackupRestoreResult,
  CuratorBackupFileV1
} from './backup.js'
import type { StorageUsage } from './storage-maintenance.js'
import { BackgroundRuntimeError, ensureBackgroundReady, recoverFromBackgroundRuntime } from './background-runtime.js'

export const AVAILABILITY_NAVIGATION_CONCURRENCY_LIMIT = 6
export const AVAILABILITY_NAVIGATION_TIMEOUT_MIN_MS = 1000
export const AVAILABILITY_NAVIGATION_TIMEOUT_MAX_MS = 120000
export const AVAILABILITY_NAVIGATION_CHECK_ID_MAX_LENGTH = 128
export const AVAILABILITY_NAVIGATION_URL_MAX_LENGTH = 8192
// Bump when evidence semantics change so a cached worker cannot silently run old rules.
export const AVAILABILITY_ENGINE_VERSION = 2

export interface AvailabilityEngineMessage {
  type: 'availability:engine'
}

export interface NavigationCheckMessage {
  type: 'availability:navigate'
  url: string
  timeoutMs?: number
  checkId?: string
}

export interface NavigationCancelMessage {
  type: 'availability:cancel'
  checkId: string
}

export interface AvailabilityProbeMessage {
  type: 'availability:probe'
  url: string
  method: 'HEAD' | 'GET'
  timeoutMs?: number
  deadlineAtMs?: number
  checkId?: string
}

export interface BackupRestoreMessage {
  expectedRecycleIds?: string[]
  type: 'backup:restore'
  operationId: string
  mode: BackupRestoreMode
  backup: CuratorBackupFileV1
}

export interface AvailabilityProbeResult {
  retryAfterMs?: number
  requiresLogin?: boolean
  ok: boolean
  status: number
  finalUrl: string
  redirected: boolean
  detail: string
  errorCode: string
}

export interface BookmarkSaveMessage {
  type: 'bookmark:save'
  url: string
  title: string
  parentId?: string
  folderPath?: string
  bookmarkId?: string
  analysis?: BookmarkTagAnalysisInput
}

export interface InboxUndoLastMoveMessage {
  type: 'inbox:undo-last-move'
}

export interface InboxUndoMoveMessage {
  type: 'inbox:undo-move'
  moveId: string
}

export interface InboxReviewResult {
  message: string
  undo?: { moveId: string; toFolderId: string }
}

export interface InboxReviewMessage {
  type: 'inbox:review'
  bookmarkId: string
  captureId: string
  action: 'accept' | 'move' | 'keep' | 'retry'
  folderId?: string
  folderPath?: string
}

export interface InboxCaptureMessage {
  type: 'inbox:capture'
  url: string
  title?: string
  source?: string
  silent?: boolean
}

export interface RuntimeNotificationMessage {
  type: 'notification:create'
  notificationId: string
  title: string
  message: string
  contextMessage?: string
  priority?: number
  requireInteraction?: boolean
  silent?: boolean
}

export interface StorageUsageMessage {
  type: 'storage:usage'
}

export interface NavigationCheckResult {
  status: NavigationStatus
  finalUrl: string
  detail: string
  errorCode: string
  networkEvidence?: NavigationNetworkEvidence
}

export interface BookmarkSaveResult {
  bookmarkId: string
  parentId: string
  title: string
  url: string
  created: boolean
  metadataWarning?: string
}

export interface InboxUndoLastMoveResult {
  bookmarkId: string
  parentId: string
  title: string
}

interface RuntimeMessageResponse<TResult = unknown> {
  ok: boolean
  result?: TResult
  error?: string
  errorName?: string
  errorCode?: string
}

export type RuntimeMessageValidationResult<TMessage> =
  | { ok: true; value: TMessage }
  | { ok: false; error: string }

export function parseNavigationCheckMessage(
  value: unknown
): RuntimeMessageValidationResult<NavigationCheckMessage & { checkId: string }> {
  if (!isRecord(value) || value.type !== 'availability:navigate') {
    return { ok: false, error: '可用性导航消息格式无效。' }
  }

  const checkId = normalizeNavigationCheckId(value.checkId)
  if (!checkId) {
    return { ok: false, error: '可用性导航检查 ID 无效。' }
  }

  if (typeof value.url !== 'string') {
    return { ok: false, error: '可用性导航 URL 无效。' }
  }

  const rawUrl = value.url.trim()
  if (!rawUrl || rawUrl.length > AVAILABILITY_NAVIGATION_URL_MAX_LENGTH) {
    return { ok: false, error: '可用性导航 URL 无效或过长。' }
  }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(rawUrl)
  } catch {
    return { ok: false, error: '可用性导航 URL 无效。' }
  }

  if (
    !/^https?:$/i.test(parsedUrl.protocol) ||
    parsedUrl.username ||
    parsedUrl.password
  ) {
    return { ok: false, error: '可用性导航只接受不含凭据的 HTTP/HTTPS URL。' }
  }

  const timeoutResult = parseNavigationTimeout(value.timeoutMs)
  if ('error' in timeoutResult) {
    return { ok: false, error: timeoutResult.error }
  }
  return {
    ok: true,
    value: {
      type: 'availability:navigate',
      url: parsedUrl.href,
      checkId,
      ...(timeoutResult.value === undefined ? {} : { timeoutMs: timeoutResult.value })
    }
  }
}

export function parseNavigationCancelMessage(
  value: unknown
): RuntimeMessageValidationResult<NavigationCancelMessage> {
  if (!isRecord(value) || value.type !== 'availability:cancel') {
    return { ok: false, error: '可用性导航取消消息格式无效。' }
  }

  const checkId = normalizeNavigationCheckId(value.checkId)
  if (!checkId) {
    return { ok: false, error: '可用性导航检查 ID 无效。' }
  }

  return {
    ok: true,
    value: {
      type: 'availability:cancel',
      checkId
    }
  }
}

export function parseAvailabilityProbeMessage(
  value: unknown
): RuntimeMessageValidationResult<AvailabilityProbeMessage & { checkId: string }> {
  if (!isRecord(value) || value.type !== 'availability:probe') {
    return { ok: false, error: '可用性网络探测消息格式无效。' }
  }

  const checkId = normalizeNavigationCheckId(value.checkId)
  if (!checkId) {
    return { ok: false, error: '可用性网络探测 ID 无效。' }
  }

  if (value.method !== 'HEAD' && value.method !== 'GET') {
    return { ok: false, error: '可用性网络探测方法无效。' }
  }

  if (typeof value.url !== 'string') {
    return { ok: false, error: '可用性网络探测 URL 无效。' }
  }

  const rawUrl = value.url.trim()
  if (!rawUrl || rawUrl.length > AVAILABILITY_NAVIGATION_URL_MAX_LENGTH) {
    return { ok: false, error: '可用性网络探测 URL 无效或过长。' }
  }

  let parsedUrl: URL
  try {
    parsedUrl = new URL(rawUrl)
  } catch {
    return { ok: false, error: '可用性网络探测 URL 无效。' }
  }

  if (
    !/^https?:$/i.test(parsedUrl.protocol) ||
    parsedUrl.username ||
    parsedUrl.password
  ) {
    return { ok: false, error: '可用性网络探测只接受不含凭据的 HTTP/HTTPS URL。' }
  }

  const timeoutResult = parseNavigationTimeout(value.timeoutMs)
  if ('error' in timeoutResult) {
    return { ok: false, error: timeoutResult.error }
  }
  const deadlineResult = parseAvailabilityProbeDeadline(value.deadlineAtMs)
  if ('error' in deadlineResult) {
    return { ok: false, error: deadlineResult.error }
  }

  return {
    ok: true,
    value: {
      type: 'availability:probe',
      url: parsedUrl.href,
      method: value.method,
      checkId,
      ...(timeoutResult.value === undefined ? {} : { timeoutMs: timeoutResult.value }),
      ...(deadlineResult.value === undefined ? {} : { deadlineAtMs: deadlineResult.value })
    }
  }
}

export function parseBackupRestoreMessage(
  value: unknown
): RuntimeMessageValidationResult<BackupRestoreMessage> {
  if (!isRecord(value) || value.type !== 'backup:restore') {
    return { ok: false, error: '备份恢复消息格式无效。' }
  }

  const operationId = String(value.operationId || '').trim()
  if (
    !operationId ||
    operationId.length > 128 ||
    !/^[a-z0-9._:-]+$/i.test(operationId)
  ) {
    return { ok: false, error: '备份恢复操作 ID 无效。' }
  }
  if (
    value.mode !== 'tagsOnly' &&
    value.mode !== 'newTabOnly' &&
    value.mode !== 'bookmarksOnly' &&
    value.mode !== 'safeFull'
  ) {
    return { ok: false, error: '备份恢复范围无效。' }
  }
  if (!isRecord(value.backup)) {
    return { ok: false, error: '备份恢复数据无效。' }
  }
  if (value.mode === 'safeFull' && !isRecycleReplacementScope(value.expectedRecycleIds)) {
    return { ok: false, error: '完整恢复必须重新确认回收站范围。' }
  }

  return {
    ok: true,
    value: {
      type: 'backup:restore',
      ...(value.mode === 'safeFull' ? { expectedRecycleIds: value.expectedRecycleIds as string[] } : {}),
      operationId,
      mode: value.mode,
      backup: value.backup as unknown as CuratorBackupFileV1
    }
  }
}

export function parseBookmarkSaveMessage(
  value: unknown
): RuntimeMessageValidationResult<BookmarkSaveMessage> {
  if (!isRecord(value) || value.type !== 'bookmark:save') {
    return { ok: false, error: '保存书签消息格式无效。' }
  }
  const url = typeof value.url === 'string' ? value.url.trim() : ''
  if (!url || url.length > AVAILABILITY_NAVIGATION_URL_MAX_LENGTH || !isSafeHttpUrl(url)) {
    return { ok: false, error: '当前页面不是可保存的普通网页。' }
  }
  const title = typeof value.title === 'string' ? value.title.trim().slice(0, 512) : ''
  const parentId = typeof value.parentId === 'string' ? value.parentId.trim().slice(0, 128) : undefined
  const folderPath = typeof value.folderPath === 'string' ? value.folderPath.trim().slice(0, 512) : undefined
  const bookmarkId = typeof value.bookmarkId === 'string' ? value.bookmarkId.trim().slice(0, 128) : undefined
  if (value.analysis !== undefined && !isRecord(value.analysis)) {
    return { ok: false, error: '书签分析元数据格式无效。' }
  }
  return {
    ok: true,
    value: {
      type: 'bookmark:save',
      url,
      title,
      ...(parentId ? { parentId } : {}),
      ...(folderPath ? { folderPath } : {}),
      ...(bookmarkId ? { bookmarkId } : {}),
      ...(value.analysis ? { analysis: value.analysis as unknown as BookmarkTagAnalysisInput } : {})
    }
  }
}

export function parseInboxCaptureMessage(
  value: unknown
): RuntimeMessageValidationResult<InboxCaptureMessage> {
  if (!isRecord(value) || value.type !== 'inbox:capture') {
    return { ok: false, error: '待整理写入消息格式无效。' }
  }
  const url = typeof value.url === 'string' ? value.url.trim() : ''
  if (!url || url.length > AVAILABILITY_NAVIGATION_URL_MAX_LENGTH || !isSafeHttpUrl(url)) {
    return { ok: false, error: '仅支持收藏 http 或 https 链接。' }
  }
  const title = typeof value.title === 'string' ? value.title.trim().slice(0, 512) : ''
  const source = typeof value.source === 'string' && value.source.trim()
    ? value.source.trim().slice(0, 64)
    : 'extension-page'
  return {
    ok: true,
    value: {
      type: 'inbox:capture',
      url,
      title,
      source,
      silent: Boolean(value.silent)
    }
  }
}

export function parseInboxReviewMessage(
  value: unknown
): RuntimeMessageValidationResult<InboxReviewMessage> {
  if (!isRecord(value) || value.type !== 'inbox:review') {
    return { ok: false, error: '待整理审核消息格式无效。' }
  }
  const bookmarkId = typeof value.bookmarkId === 'string' ? value.bookmarkId.trim().slice(0, 128) : ''
  const captureId = typeof value.captureId === 'string' ? value.captureId.trim().slice(0, 128) : ''
  const action = value.action
  if (!bookmarkId || !captureId) {
    return { ok: false, error: '待整理审核缺少书签或捕获标识。' }
  }
  if (action !== 'accept' && action !== 'move' && action !== 'keep' && action !== 'retry') {
    return { ok: false, error: '待整理审核动作无效。' }
  }
  const folderId = typeof value.folderId === 'string' ? value.folderId.trim().slice(0, 128) : undefined
  const folderPath = typeof value.folderPath === 'string' ? value.folderPath.trim().slice(0, 512) : undefined
  return {
    ok: true,
    value: {
      type: 'inbox:review',
      bookmarkId,
      captureId,
      action,
      ...(folderId ? { folderId } : {}),
      ...(folderPath ? { folderPath } : {})
    }
  }
}

export function parseInboxUndoMessage(
  value: unknown
): RuntimeMessageValidationResult<InboxUndoLastMoveMessage | InboxUndoMoveMessage> {
  if (!isRecord(value)) {
    return { ok: false, error: '撤销消息格式无效。' }
  }
  if (value.type === 'inbox:undo-last-move') {
    return { ok: true, value: { type: 'inbox:undo-last-move' } }
  }
  if (value.type === 'inbox:undo-move') {
    const moveId = typeof value.moveId === 'string' ? value.moveId.trim().slice(0, 128) : ''
    if (!moveId) {
      return { ok: false, error: '撤销移动缺少操作标识。' }
    }
    return { ok: true, value: { type: 'inbox:undo-move', moveId } }
  }
  return { ok: false, error: '撤销消息类型无效。' }
}

export function parseRuntimeNotificationMessage(
  value: unknown
): RuntimeMessageValidationResult<RuntimeNotificationMessage> {
  if (!isRecord(value) || value.type !== 'notification:create') {
    return { ok: false, error: '扩展通知消息格式无效。' }
  }
  const notificationId = typeof value.notificationId === 'string'
    ? value.notificationId.trim().slice(0, 200)
    : ''
  const title = typeof value.title === 'string' ? value.title.trim().slice(0, 160) : ''
  const message = typeof value.message === 'string' ? value.message.trim().slice(0, 480) : ''
  const contextMessage = typeof value.contextMessage === 'string'
    ? value.contextMessage.trim().slice(0, 200)
    : undefined
  const rawPriority = Number(value.priority)
  const priority = Number.isFinite(rawPriority)
    ? Math.max(-2, Math.min(2, Math.round(rawPriority)))
    : 1
  return {
    ok: true,
    value: {
      type: 'notification:create',
      notificationId,
      title,
      message,
      ...(contextMessage ? { contextMessage } : {}),
      priority,
      requireInteraction: Boolean(value.requireInteraction),
      silent: Boolean(value.silent)
    }
  }
}

export async function assertAvailabilityEngineReady(): Promise<void> {
  try {
    const result = await sendAvailabilityRuntimeMessage<{ version: number }>(
      { type: 'availability:engine' }, 3000, false
    )
    if (result?.version === AVAILABILITY_ENGINE_VERSION) return
  } catch {
    // Older installed workers do not recognize the compatibility message.
  }
  throw Object.assign(new Error(
    'Curator 后台检测引擎未就绪或版本不一致。请在扩展管理页重新加载 Curator 后重试；现有检测结果已保留。'
  ), { code: 'availability-engine-mismatch' })
}

export function requestNavigationCheck(
  url: string,
  timeoutMs?: number,
  checkId?: string
): Promise<NavigationCheckResult> {
  const message: NavigationCheckMessage = { type: 'availability:navigate', url, timeoutMs, checkId }
  return sendAvailabilityRuntimeMessage<NavigationCheckResult>(message, availabilityMessageTimeout(timeoutMs))
}

export function cancelNavigationCheck(checkId: string): Promise<void> {
  const message: NavigationCancelMessage = { type: 'availability:cancel', checkId }
  return sendAvailabilityRuntimeMessage<void>(message, 2000, false)
}

export function requestBookmarkSave(payload: Omit<BookmarkSaveMessage, 'type'>): Promise<BookmarkSaveResult> {
  const message: BookmarkSaveMessage = { type: 'bookmark:save', ...payload }
  return sendRuntimeMessage<BookmarkSaveResult>(message)
}

export function requestRuntimeNotification(
  payload: Omit<RuntimeNotificationMessage, 'type'>
): Promise<void> {
  const message: RuntimeNotificationMessage = { type: 'notification:create', ...payload }
  return sendRuntimeMessage<void>(message)
}

function sendRuntimeMessage<TResult>(message: unknown): Promise<TResult> {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response: RuntimeMessageResponse<TResult>) => {
      const error = chrome.runtime.lastError
      if (error) {
        const runtimeError = new BackgroundRuntimeError('background-unavailable')
        recoverFromBackgroundRuntime(runtimeError)
        reject(runtimeError)
        return
      }

      if (!response?.ok) {
        const runtimeError = new Error(response?.error || '后台操作失败。')
        runtimeError.name = response?.errorName || 'Error'
        if (response?.errorCode) {
          Object.assign(runtimeError, { code: response.errorCode })
        }
        reject(runtimeError)
        return
      }

      resolve(response.result as TResult)
    })
  })
}

export function requestAvailabilityProbe(
  url: string,
  method: 'HEAD' | 'GET',
  timeoutMs?: number,
  checkId?: string,
  deadlineAtMs?: number
): Promise<AvailabilityProbeResult> {
  const message: AvailabilityProbeMessage = {
    type: 'availability:probe',
    url,
    method,
    timeoutMs,
    checkId,
    deadlineAtMs
  }
  return sendAvailabilityRuntimeMessage<AvailabilityProbeResult>(message, availabilityMessageTimeout(timeoutMs, deadlineAtMs))
}

export async function requestBackupRestore(
  operationId: string,
  backup: CuratorBackupFileV1,
  mode: BackupRestoreMode,
  expectedRecycleIds?: string[]
): Promise<BackupRestoreResult> {
  const confirmedIds = expectedRecycleIds?.slice()
  await ensureBackgroundReady()
  const message: BackupRestoreMessage = {
    type: 'backup:restore',
    ...(mode === 'safeFull' ? { expectedRecycleIds: confirmedIds } : {}),
    operationId,
    backup,
    mode
  }
  return sendRuntimeMessage<BackupRestoreResult>(message)
}

// The inventory reads all of storage and the bookmark tree. The worker does it,
// so opening the panel never blocks the page that is animating navigation.
export async function requestStorageUsage(): Promise<StorageUsage> {
  await ensureBackgroundReady()
  const message: StorageUsageMessage = { type: 'storage:usage' }
  return sendRuntimeMessage<StorageUsage>(message)
}

function parseNavigationTimeout(
  value: unknown
): RuntimeMessageValidationResult<number | undefined> {
  if (value === undefined) {
    return { ok: true, value: undefined }
  }

  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < AVAILABILITY_NAVIGATION_TIMEOUT_MIN_MS ||
    value > AVAILABILITY_NAVIGATION_TIMEOUT_MAX_MS
  ) {
    return {
      ok: false,
      error: `可用性导航超时必须在 ${AVAILABILITY_NAVIGATION_TIMEOUT_MIN_MS} 到 ${AVAILABILITY_NAVIGATION_TIMEOUT_MAX_MS} 毫秒之间。`
    }
  }

  return { ok: true, value: Math.round(value) }
}

function parseAvailabilityProbeDeadline(
  value: unknown
): RuntimeMessageValidationResult<number | undefined> {
  if (value === undefined) {
    return { ok: true, value: undefined }
  }
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value <= 0
  ) {
    return { ok: false, error: '可用性网络探测截止时间无效。' }
  }
  return { ok: true, value }
}

function normalizeNavigationCheckId(value: unknown): string {
  if (typeof value !== 'string') {
    return ''
  }

  const checkId = value.trim()
  if (
    !checkId ||
    checkId.length > AVAILABILITY_NAVIGATION_CHECK_ID_MAX_LENGTH ||
    !/^[a-z0-9._:-]+$/i.test(checkId)
  ) {
    return ''
  }

  return checkId
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function availabilityMessageTimeout(timeoutMs: unknown, deadlineAtMs?: unknown): number {
  const configured = Number(timeoutMs)
  let timeout = Number.isFinite(configured) && configured > 0 ? Math.min(configured, AVAILABILITY_NAVIGATION_TIMEOUT_MAX_MS) : 30000
  const deadline = Number(deadlineAtMs)
  if (Number.isFinite(deadline) && deadline > 0) timeout = Math.min(timeout, Math.max(0, deadline - Date.now()))
  return Math.max(1, timeout) + 5000
}

function sendAvailabilityRuntimeMessage<TResult>(
  message: NavigationCheckMessage | AvailabilityProbeMessage | NavigationCancelMessage | AvailabilityEngineMessage,
  timeoutMs: number,
  cancelOnTimeout = true
): Promise<TResult> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      if (cancelOnTimeout && 'checkId' in message && message.checkId) void cancelNavigationCheck(message.checkId).catch(() => {})
      reject(Object.assign(new Error('Curator 后台检测服务未按时响应，已停止本次等待。'), { code: 'availability-runtime-timeout' }))
    }, timeoutMs)
    sendRuntimeMessage<TResult>(message).then(
      (value) => { clearTimeout(timeout); resolve(value) },
      (error) => { clearTimeout(timeout); reject(error) }
    )
  })
}
