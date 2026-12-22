import {
  decideDirectPageFetch,
  extractPageContentFromHtml,
  getDirectPageFetchOriginPattern,
  type PageContentContext
} from '../options/sections/content-extraction.js'
import {
  buildTextFragmentUrl,
  tryAppendHighlightClipToNotes
} from '../service-worker/context-menus.js'
import { parseBookmarkNotesBlocks } from './bookmark-highlights.js'
import {
  appendBookmarkNotes
} from './bookmark-tags.js'
import { isSafeSnapshotExternalUrl } from './content-snapshot-reader.js'
import {
  saveContentSnapshotFromContext,
  type ContentSnapshotSaveInput
} from './content-snapshots.js'
import type { ContentSnapshotRecord, ContentSnapshotSettings } from './content-snapshot-search.js'
import {
  buildPageContentContextFromLiveDocument,
  extractLiveTabDocument,
  type LiveTabExtractedDocument,
  type LiveTabPermissionsApi,
  type LiveTabScriptingApi
} from './live-tab-capture.js'

const DEFAULT_CAPTURE_TIMEOUT_MS = 15_000
const MAX_CAPTURE_HTML_CHARS = 2 * 1024 * 1024
export const SNAPSHOT_HIGHLIGHT_MIN_CHARS = 4
export const SNAPSHOT_HIGHLIGHT_MAX_CHARS = 260

const ON_DEMAND_FULL_TEXT_SETTINGS: ContentSnapshotSettings = {
  version: 1,
  enabled: true,
  autoCaptureOnBookmarkCreate: false,
  saveFullText: true,
  fullTextSearchEnabled: true,
  localOnlyNoAiUpload: false
}

export interface SnapshotCapturePermissionsApi {
  request: (query: { origins: string[] }) => Promise<boolean> | boolean
}

export interface CaptureSingleBookmarkSnapshotInput {
  bookmarkId: string
  title?: string
  url: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
  permissionsApi?: SnapshotCapturePermissionsApi
  saveSnapshot?: (input: ContentSnapshotSaveInput) => Promise<ContentSnapshotRecord | null>
}

export interface CaptureSingleBookmarkSnapshotResult {
  record: ContentSnapshotRecord
  context: PageContentContext
}

export interface CaptureLiveTabBookmarkSnapshotInput {
  bookmarkId: string
  tabId: number
  title?: string
  url: string
  requireOriginPermission?: boolean
  permissionsApi?: LiveTabPermissionsApi
  scriptingApi?: LiveTabScriptingApi
  saveSnapshot?: (input: ContentSnapshotSaveInput) => Promise<ContentSnapshotRecord | null>
}

export interface CaptureLiveTabBookmarkSnapshotResult extends CaptureSingleBookmarkSnapshotResult {
  liveDocument: LiveTabExtractedDocument
}

function requestOriginPermissionInGesture(
  originPattern: string,
  permissionsApi?: SnapshotCapturePermissionsApi
): Promise<boolean> {
  if (permissionsApi) {
    return Promise.resolve(permissionsApi.request({ origins: [originPattern] })).then(Boolean)
  }

  if (typeof chrome === 'undefined' || !chrome.permissions?.request) {
    return Promise.resolve(true)
  }

  return new Promise<boolean>((resolve, reject) => {
    try {
      let settled = false
      const finish = (granted: boolean, errorMessage?: string) => {
        if (settled) return
        settled = true
        if (errorMessage) {
          reject(new Error(errorMessage))
          return
        }
        resolve(granted)
      }
      const maybePromise = chrome.permissions.request({ origins: [originPattern] }, (granted) => {
        const runtimeError = chrome.runtime?.lastError
        finish(Boolean(granted), runtimeError?.message)
      }) as unknown as Promise<boolean> | undefined
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(
          (granted) => finish(Boolean(granted)),
          (error) => finish(false, error instanceof Error ? error.message : String(error || '权限申请失败'))
        )
      }
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error || '权限申请失败')))
    }
  })
}

function formatHttpCaptureError(status: number): string {
  if (status === 401 || status === 403) {
    return `目标网页需要登录或拒绝访问（HTTP ${status}），无法直接抓取。可先在浏览器打开该页，再点「从已打开页面抓取」。`
  }
  if (status === 404) {
    return '目标网页不存在或已移除（HTTP 404）。'
  }
  if (status === 429) {
    return '目标站点请求过于频繁（HTTP 429），请稍后重试。'
  }
  return `抓取网页失败（HTTP ${status}），请打开原网页查看。`
}

function isSupportedSnapshotContentType(contentTypeHeader: string): boolean {
  const normalized = String(contentTypeHeader || '').trim().toLowerCase()
  if (!normalized) {
    return true
  }
  const mime = normalized.split(';')[0]?.trim() || ''
  return mime === 'text/html' || mime === 'application/xhtml+xml' || mime === 'text/plain'
}

export async function captureSingleBookmarkSnapshot({
  bookmarkId,
  title = '',
  url,
  timeoutMs = DEFAULT_CAPTURE_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
  permissionsApi,
  saveSnapshot = saveContentSnapshotFromContext
}: CaptureSingleBookmarkSnapshotInput): Promise<CaptureSingleBookmarkSnapshotResult> {
  const normalizedBookmarkId = String(bookmarkId || '').trim()
  const normalizedUrl = String(url || '').trim()
  const normalizedTitle = String(title || '').trim()

  if (!normalizedBookmarkId) {
    throw new Error('缺少书签标识，无法保存本地快照。')
  }
  if (!isSafeSnapshotExternalUrl(normalizedUrl)) {
    throw new Error('仅支持抓取普通 HTTP/HTTPS 网页正文。')
  }

  const preflight = decideDirectPageFetch(normalizedUrl, true)
  if (!preflight.allowed) {
    throw new Error(preflight.warning || '当前链接属于受限或内网地址，已阻止直接抓取。')
  }

  const originPattern = preflight.originPattern || getDirectPageFetchOriginPattern(normalizedUrl)
  if (!originPattern) {
    throw new Error('无法解析目标站点地址，已取消抓取。')
  }

  const granted = await requestOriginPermissionInGesture(originPattern, permissionsApi)
  if (!granted) {
    const originLabel = originPattern.replace(/\/\*$/, '')
    throw new Error(`未授予访问 ${originLabel} 的站点权限，已取消抓取。`)
  }

  if (typeof fetchImpl !== 'function') {
    throw new Error('当前环境不支持网络请求，无法抓取网页。')
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs))
  let finalUrl = normalizedUrl
  let contentType = ''
  let rawBody = ''
  try {
    let response: Response
    try {
      response = await fetchImpl(normalizedUrl, {
        method: 'GET',
        redirect: 'follow',
        credentials: 'omit',
        signal: controller.signal
      })
    } catch (error) {
      const isAbort = error instanceof Error && error.name === 'AbortError'
      const message = isAbort
        ? '抓取网页超时，请检查网络或打开原网页查看。'
        : `无法连接目标网页：${error instanceof Error && error.message ? error.message : '网络请求失败'}。`
      console.warn('[SnapshotCapture] 直接抓取网络失败。', error)
      throw new Error(message)
    }

    finalUrl = String(response.url || normalizedUrl).trim() || normalizedUrl
    if (finalUrl !== normalizedUrl) {
      if (!isSafeSnapshotExternalUrl(finalUrl)) {
        throw new Error('目标网页重定向至非 HTTP/HTTPS 地址，已阻止抓取。')
      }
      const redirectCheck = decideDirectPageFetch(finalUrl, true)
      if (!redirectCheck.allowed) {
        throw new Error(redirectCheck.warning || '目标网页重定向至受限或登录页面，已阻止抓取。')
      }
    }

    if (!response.ok) {
      throw new Error(formatHttpCaptureError(response.status))
    }

    contentType = response.headers?.get?.('content-type') || ''
    if (!isSupportedSnapshotContentType(contentType)) {
      throw new Error(`目标资源类型（${contentType.split(';')[0] || '未知'}）不是可读网页正文，无法抓取快照。`)
    }

    try {
      rawBody = await response.text()
    } catch (error) {
      const isAbort = error instanceof Error && error.name === 'AbortError'
      const message = isAbort
        ? '抓取网页正文超时，请检查网络或打开原网页查看。'
        : `读取网页正文失败：${error instanceof Error && error.message ? error.message : '响应流中断'}。`
      console.warn('[SnapshotCapture] 读取响应正文失败。', error)
      throw new Error(message)
    }
  } finally {
    clearTimeout(timer)
  }
  const html = rawBody.length > MAX_CAPTURE_HTML_CHARS
    ? rawBody.slice(0, MAX_CAPTURE_HTML_CHARS)
    : rawBody

  if (!html.trim()) {
    throw new Error('目标网页返回空内容，无法生成本地快照。')
  }

  const mime = contentType.split(';')[0]?.trim().toLowerCase() || ''
  const htmlForExtraction = mime === 'text/plain'
    ? `<article>${html.split(/\r?\n\s*\r?\n/).map((part) => `<p>${part.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`).join('')}</article>`
    : html

  const context = extractPageContentFromHtml(htmlForExtraction, {
    url: finalUrl,
    currentTitle: normalizedTitle,
    contentType
  })

  if (!context.mainText.trim() && !context.description.trim()) {
    throw new Error('未能从该网页提取到有效正文（可能为登录页或纯脚本渲染页面）。可先打开原网页，再点「从已打开页面抓取」。')
  }

  const record = await saveSnapshot({
    bookmark: {
      id: normalizedBookmarkId,
      title: context.title || normalizedTitle || normalizedUrl,
      url: normalizedUrl
    },
    context,
    settings: ON_DEMAND_FULL_TEXT_SETTINGS
  })

  if (!record) {
    throw new Error('保存本地快照失败，请检查存储空间后重试。')
  }

  return { record, context }
}

export async function captureLiveTabBookmarkSnapshot({
  bookmarkId,
  tabId,
  title = '',
  url,
  requireOriginPermission = false,
  permissionsApi,
  scriptingApi,
  saveSnapshot = saveContentSnapshotFromContext
}: CaptureLiveTabBookmarkSnapshotInput): Promise<CaptureLiveTabBookmarkSnapshotResult> {
  const normalizedBookmarkId = String(bookmarkId || '').trim()
  const normalizedUrl = String(url || '').trim()
  const normalizedTitle = String(title || '').trim()

  if (!normalizedBookmarkId) {
    throw new Error('缺少书签标识，无法保存本地快照。')
  }
  if (!isSafeSnapshotExternalUrl(normalizedUrl)) {
    throw new Error('仅支持抓取普通 HTTP/HTTPS 网页正文。')
  }

  const liveDocument = await extractLiveTabDocument({
    tabId,
    url: normalizedUrl,
    title: normalizedTitle,
    requireOriginPermission,
    includeStandaloneHtml: false,
    permissionsApi,
    scriptingApi
  })

  const context = buildPageContentContextFromLiveDocument(liveDocument, normalizedTitle)
  if (!context.mainText.trim() && !context.description.trim()) {
    throw new Error('当前打开的页面暂无可读正文，请待页面加载完成后重试。')
  }

  const record = await saveSnapshot({
    bookmark: {
      id: normalizedBookmarkId,
      title: context.title || normalizedTitle || normalizedUrl,
      url: normalizedUrl
    },
    context,
    settings: ON_DEMAND_FULL_TEXT_SETTINGS
  })

  if (!record) {
    throw new Error('保存本地快照失败，请检查存储空间后重试。')
  }

  return { record, context, liveDocument }
}

export interface AppendSnapshotHighlightInput {
  bookmarkId: string
  title: string
  url: string
  selectionText: string
  appendNotes?: typeof appendBookmarkNotes
}

export type AppendSnapshotHighlightResult =
  | {
      ok: true
      notes: string
      savedHighlights: string[]
    }
  | {
      ok: false
      reason: 'empty-selection' | 'selection-out-of-range' | 'notes-full'
      message: string
    }

function cleanSelectionText(raw: string): string {
  return String(raw || '').replace(/\s+/g, ' ').trim()
}

export async function appendSnapshotSelectionHighlight({
  bookmarkId,
  title,
  url,
  selectionText,
  appendNotes = appendBookmarkNotes
}: AppendSnapshotHighlightInput): Promise<AppendSnapshotHighlightResult> {
  const cleaned = cleanSelectionText(selectionText)
  const charCount = Array.from(cleaned).length
  if (!cleaned) {
    return {
      ok: false,
      reason: 'empty-selection',
      message: '未选中可摘录的文字。'
    }
  }
  if (charCount < SNAPSHOT_HIGHLIGHT_MIN_CHARS || charCount > SNAPSHOT_HIGHLIGHT_MAX_CHARS) {
    return {
      ok: false,
      reason: 'selection-out-of-range',
      message: `摘录需选择 ${SNAPSHOT_HIGHLIGHT_MIN_CHARS}–${SNAPSHOT_HIGHLIGHT_MAX_CHARS} 个字符。`
    }
  }

  const normalizedBookmarkId = String(bookmarkId || '').trim()
  const normalizedUrl = String(url || '').trim()
  const normalizedTitle = String(title || '').trim() || normalizedUrl
  const fragmentUrl = buildTextFragmentUrl(normalizedUrl, cleaned)
  const failureState: { reason: 'notes-full' | 'empty-selection' } = { reason: 'empty-selection' }

  const appendResult = await appendNotes(
    {
      id: normalizedBookmarkId,
      url: normalizedUrl,
      title: normalizedTitle
    },
    (existingNotes) => {
      const clipResult = tryAppendHighlightClipToNotes(existingNotes, cleaned, fragmentUrl)
      if (!clipResult.appended) {
        failureState.reason = clipResult.reason === 'notes-full' ? 'notes-full' : 'empty-selection'
        return { appended: false, nextNotes: existingNotes }
      }
      return { appended: true, nextNotes: clipResult.notes }
    }
  )

  if (!appendResult.appended) {
    return {
      ok: false,
      reason: failureState.reason,
      message:
        failureState.reason === 'notes-full'
          ? '书签备注已达长度上限，无法继续追加摘录。'
          : '选区内容无效，无法保存摘录。'
    }
  }

  const parsed = parseBookmarkNotesBlocks(appendResult.notes)
  const savedHighlights = Array.from(
    new Set(parsed.clips.map((clip) => clip.quote.trim()).filter(Boolean))
  )

  return {
    ok: true,
    notes: appendResult.notes,
    savedHighlights
  }
}
