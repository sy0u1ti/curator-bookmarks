import { formatBytes } from '../shared/format.js'
import { cleanTrackingUrl } from '../shared/url-cleaner.js'
import type { ArchiveChapterInput } from './archive-formats.js'

export type BundleSourceMode = 'open-tabs' | 'bookmark-folder'
export type BundleItemExtractionStatus = 'idle' | 'extracting' | 'full-text' | 'link-only'
export type BundleBannerTone = 'neutral' | 'success' | 'warning' | 'error'
type BundleDownloadState = 'started' | 'completed' | 'failed' | 'cancelled'

type BundleOutcomeKind =
  | 'all-success'
  | 'partial-warning'
  | 'all-link-only'
  | 'retry-all-recovered'
  | 'retry-partial-recovered'
  | 'retry-none-recovered'
  | 'download-cancelled'
  | 'download-failed'

export interface BundleDraftItem {
  id: string
  title: string
  url: string
  selected: boolean
  sourceKind: 'open-tab' | 'bookmark'
  tabId?: number
  bookmarkId?: string
  folderPath?: string
  hasLocalSnapshot?: boolean
  extractionStatus: BundleItemExtractionStatus
  failureReason: string
}

export interface BundleDownloadPayload {
  filename: string
  content: string
  mime: string
  bytes: number
}

export interface BundleGeneratedArtifact extends BundleDownloadPayload {
  chapters: ArchiveChapterInput[]
  totalCount: number
  successCount: number
  failedCount: number
}

export interface BundleResultBanner {
  kind: BundleOutcomeKind
  tone: BundleBannerTone
  title: string
  detail: string
  fileName: string
  bytes: number
  totalCount: number
  successCount: number
  failedCount: number
  recoveredCount?: number
  remainingCount?: number
  downloadState: BundleDownloadState
  canRetryFailed: boolean
  canRedownload: boolean
  downloadTriggered: boolean
}

export type BundleExtractionResult =
  | { status: 'full-text'; chapter: ArchiveChapterInput }
  | { status: 'link-only'; reason: string; chapter: ArchiveChapterInput }

export interface BundleRunGuard {
  nextRunId: () => number
  invalidate: () => number
  isActive: (runId: number) => boolean
  current: () => number
}

export type BundleRunOutcome =
  | { stale: true; banner?: undefined; updatedItems?: undefined; chapters?: undefined; generatedPayload?: undefined }
  | {
      stale: false
      banner: BundleResultBanner
      updatedItems: BundleDraftItem[]
      chapters: ArchiveChapterInput[]
      generatedPayload: BundleGeneratedArtifact | null
    }

export const T09B_COPY = Object.freeze({
  defaultUnselectedHint: '默认不自动全选，请按需勾选要打包的页面，或先搜索筛选后再批量勾选。',
  selectionSummaryEmpty: '尚未勾选页面（共 {totalCount} 项可选）',
  selectionSummaryActive: '已勾选 {count} / {totalCount} 项',
  searchPlaceholder: '搜索页面标题、网址或文件夹…',
  searchAria: '筛选待打包页面',
  searchClearButton: '清空筛选',
  searchEmptyTitle: '没有匹配的页面',
  searchEmptyDesc: '当前关键词「{query}」未匹配到任何可打包页面，请调整搜索词或清空筛选。',
  itemStatusFullText: '完整正文',
  itemStatusLinkOnly: '仅保留链接，未提取正文',
  itemStatusExtracting: '正在提取正文…',
  itemStatusLinkOnlyReason: '未能提取正文（{reason}），已保留标题与原链接。',
  resultAllSuccessTitle: '已打包全部 {count} 篇完整正文',
  resultAllSuccessStarted: '已发起下载 {fileName}（共 {count} 篇，{size}），全部页面均已提取完整正文。请在浏览器下载栏查看保存结果。',
  resultAllSuccessCompleted: '下载已完成：{fileName}（共 {count} 篇，{size}），全部页面均已提取完整正文，已保存至浏览器默认下载目录。',
  resultPartialWarningTitle: '合集已生成，但有 {failedCount} 篇未提取到正文',
  resultPartialWarningDetail: '本次共打包 {count} 篇（{fileName}，{size}）：其中 {successCount} 篇包含完整正文，{failedCount} 篇仅保留链接，未提取正文。请查看下方标记项，授权或确认页面可访问后可点击「仅重试失败项」。',
  resultAllLinkOnlyTitle: '合集已生成，但 {failedCount} 篇均未提取到正文',
  resultAllLinkOnlyDetail: '本次生成的 {fileName}（{size}）仅保留了链接目录，未提取到任何页面正文。请检查站点访问权限或确认源页面仍处于打开状态后，点击「仅重试失败项」。',
  retryFailedButton: '仅重试失败项（{failedCount}）',
  retryFailedButtonPlain: '仅重试失败项',
  retryFailedButtonBusy: '正在重试失败项…',
  retryFailedButtonAria: '仅重新提取 {failedCount} 篇未获取正文的页面并重新打包',
  retryAllRecovered: '重试完成：此前失败的 {recoveredCount} 篇已全部提取到完整正文，已重新打包并向浏览器发起下载（{fileName}，{size}）。',
  retryPartialRecovered: '重试完成：已补齐 {recoveredCount} 篇完整正文，仍有 {remainingCount} 篇仅保留链接，未提取正文；已重新打包并向浏览器发起下载（{fileName}，{size}）。',
  retryNoneRecovered: '重试结束：{remainingCount} 篇仍未能提取正文（可能因站点限制、需要登录或页面已关闭），已保留原有链接目录，未重复生成新文件。',
  bundleDownloadCancelled: '下载已取消：{fileName} 未保存到本地，可重新点击「打包并下载合集」。',
  bundleDownloadFailed: '下载失败：{fileName} 未能保存（{reason}），请检查下载设置后重试。',
  retryPreparing: '准备重新提取 {count} 篇未提取正文的页面…',
  retryProgress: '正在重试第 {current} / {total} 篇：{title}…',
  retryUnexpectedFailed: '重试未提取正文的页面时发生异常，请稍后重试。',
  permissionApiFailed: '暂时无法申请站点访问权限，浏览器权限接口返回异常；请稍后重试，或检查扩展运行状态。',
  redownloadBundleButton: '重新下载已生成合集'
})

const EXTRACTION_REASON_WHITELIST = new Set<string>([
  '未授予站点访问权限',
  '页面受浏览器安全策略限制',
  '来源标签页已关闭',
  '页面已跳转到其他地址',
  '本地快照与当前书签网址不一致',
  '尚未生成本地全文快照',
  '页面读取超时',
  '页面网络不可达',
  '页面协议不支持提取正文',
  '页面未包含可提取的正文内容',
  '页面受限或暂时无法读取'
])

const DOWNLOAD_REASON_WHITELIST = new Set<string>([
  '当前环境不支持触发本地下载',
  '本地磁盘空间不足或目录不可写',
  '浏览器拒绝了本次下载',
  '无法触发浏览器下载'
])

export function formatCopyTemplate(
  template: string,
  params: Record<string, string | number>
): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) => (
    Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : match
  ))
}

export function createBundleRunGuard(): BundleRunGuard {
  let activeRunId = 0
  return {
    nextRunId: () => {
      activeRunId += 1
      return activeRunId
    },
    invalidate: () => {
      activeRunId += 1
      return activeRunId
    },
    isActive: (runId: number) => runId === activeRunId,
    current: () => activeRunId
  }
}

export function canSubmitBundleBuild(input: {
  loading: boolean
  busy: boolean
  selectedCount: number
}): boolean {
  return !input.loading && !input.busy && input.selectedCount > 0
}

export function canRetryFailedBundle(input: {
  loading: boolean
  busy: boolean
  retryableFailedCount: number
}): boolean {
  return !input.loading && !input.busy && input.retryableFailedCount > 0
}

/** Counts from the remaining manifest, so withdrawing an old file receipt cannot hide a page that still failed. */
export function countRetryableFailures(bundleItems: readonly BundleDraftItem[]): number {
  return bundleItems.filter((item) => item.extractionStatus === 'link-only').length
}

function normalizeUrlPort(protocol: string, port: string): string {
  if (!port) return ''
  if (protocol === 'http:' && port === '80') return ''
  if (protocol === 'https:' && port === '443') return ''
  return port
}

function normalizeUrlPath(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, '')
  return trimmed || '/'
}

function normalizeSortedSearch(searchParams: URLSearchParams): string {
  const pairs = Array.from(searchParams.entries()).sort((a, b) => a[0].localeCompare(b[0]))
  return new URLSearchParams(pairs).toString()
}

/** Only plain in-page anchors are ignored; undecodable, query and key-value fragments are compared as written. */
function normalizeRouteHash(rawHash: string): string {
  const hash = String(rawHash || '').split(':~:')[0]
  if (!hash || hash === '#') return ''
  let decoded: string
  try {
    decoded = decodeURIComponent(hash)
  } catch {
    return hash
  }
  if (!/^#!|[/?=&]/.test(decoded)) return ''
  return /[?=&]/.test(decoded) ? hash : hash.replace(/\/+$/, '')
}

export function isSameArchivePageUrl(expectedUrl: string, actualUrl: string): boolean {
  const rawExpected = String(expectedUrl || '').trim()
  const rawActual = String(actualUrl || '').trim()
  if (!rawExpected || !rawActual) return false
  try {
    const cleanedExpected = cleanTrackingUrl(rawExpected).cleanedUrl || rawExpected
    const cleanedActual = cleanTrackingUrl(rawActual).cleanedUrl || rawActual
    const exp = new URL(cleanedExpected)
    const act = new URL(cleanedActual)
    if ((exp.protocol !== 'http:' && exp.protocol !== 'https:') || (act.protocol !== 'http:' && act.protocol !== 'https:')) {
      return false
    }
    const expPort = normalizeUrlPort(exp.protocol, exp.port)
    const actPort = normalizeUrlPort(act.protocol, act.port)
    const protocolCompatible =
      exp.protocol === act.protocol ||
      (exp.protocol === 'http:' && act.protocol === 'https:' && !expPort && !actPort)
    if (!protocolCompatible) return false
    if (exp.hostname.toLowerCase() !== act.hostname.toLowerCase()) return false
    if (expPort !== actPort) return false
    if (normalizeUrlPath(exp.pathname) !== normalizeUrlPath(act.pathname)) return false
    if (normalizeSortedSearch(exp.searchParams) !== normalizeSortedSearch(act.searchParams)) {
      return false
    }
    return normalizeRouteHash(exp.hash) === normalizeRouteHash(act.hash)
  } catch {
    return false
  }
}

export function createOpenTabDraftItems(
  tabs: ReadonlyArray<{ id?: number; title?: string; url?: string }>
): BundleDraftItem[] {
  const result: BundleDraftItem[] = []
  for (const tab of tabs) {
    if (!Number.isInteger(tab.id) || typeof tab.id !== 'number') continue
    const url = String(tab.url || '').trim()
    if (!/^https?:\/\//i.test(url)) continue
    result.push({
      id: `tab-${tab.id}`,
      title: String(tab.title || url || '未命名页面').trim(),
      url,
      selected: false,
      sourceKind: 'open-tab',
      tabId: tab.id,
      extractionStatus: 'idle',
      failureReason: ''
    })
  }
  return result
}

export function createBookmarkFolderDraftItems(
  bookmarks: ReadonlyArray<{ id: string; title?: string; url: string; folderPath?: string }>,
  snapshotFlags: Readonly<Record<string, boolean>> = {}
): BundleDraftItem[] {
  const result: BundleDraftItem[] = []
  for (const bm of bookmarks) {
    const url = String(bm.url || '').trim()
    if (!/^https?:\/\//i.test(url)) continue
    result.push({
      id: `bm-${bm.id}`,
      title: String(bm.title || url).trim(),
      url,
      selected: false,
      sourceKind: 'bookmark',
      bookmarkId: bm.id,
      folderPath: bm.folderPath,
      hasLocalSnapshot: Boolean(snapshotFlags[bm.id]),
      extractionStatus: 'idle',
      failureReason: ''
    })
  }
  return result
}

export function formatSelectionSummary(selectedCount: number, totalCount: number): string {
  if (selectedCount <= 0) {
    return formatCopyTemplate(T09B_COPY.selectionSummaryEmpty, { totalCount })
  }
  return formatCopyTemplate(T09B_COPY.selectionSummaryActive, { count: selectedCount, totalCount })
}

export function filterBundleItems(
  items: readonly BundleDraftItem[],
  query: string
): BundleDraftItem[] {
  const keyword = String(query || '').trim().toLowerCase()
  if (!keyword) return [...items]
  return items.filter((item) => (
    item.title.toLowerCase().includes(keyword) ||
    item.url.toLowerCase().includes(keyword) ||
    String(item.folderPath || '').toLowerCase().includes(keyword)
  ))
}

export function areAllVisibleItemsSelected(visibleItems: readonly BundleDraftItem[]): boolean {
  return visibleItems.length > 0 && visibleItems.every((item) => item.selected)
}

export function toggleVisibleItemsSelection(
  items: readonly BundleDraftItem[],
  visibleIds: readonly string[]
): BundleDraftItem[] {
  if (visibleIds.length === 0) return [...items]
  const visibleSet = new Set(visibleIds)
  const visibleItems = items.filter((item) => visibleSet.has(item.id))
  if (visibleItems.length === 0) return [...items]
  const nextSelected = !areAllVisibleItemsSelected(visibleItems)
  return items.map((item) => (
    visibleSet.has(item.id) ? { ...item, selected: nextSelected } : item
  ))
}

export function moveBundleItem(
  items: readonly BundleDraftItem[],
  id: string,
  delta: -1 | 1,
  visibleIds?: readonly string[]
): BundleDraftItem[] {
  const activeOrder = visibleIds && visibleIds.length > 0 ? visibleIds : items.map((item) => item.id)
  const visibleIndex = activeOrder.indexOf(id)
  const targetVisibleIndex = visibleIndex + delta
  if (visibleIndex < 0 || targetVisibleIndex < 0 || targetVisibleIndex >= activeOrder.length) {
    return [...items]
  }
  const targetId = activeOrder[targetVisibleIndex]
  const sourceRealIndex = items.findIndex((item) => item.id === id)
  const targetRealIndex = items.findIndex((item) => item.id === targetId)
  if (sourceRealIndex < 0 || targetRealIndex < 0) return [...items]
  const next = [...items]
  const temp = next[sourceRealIndex]
  next[sourceRealIndex] = next[targetRealIndex]
  next[targetRealIndex] = temp
  return next
}

export function applyCachedChapterTitle(
  cachedChapters: Map<string, ArchiveChapterInput>,
  id: string,
  nextTitle: string
): void {
  const existing = cachedChapters.get(id)
  if (!existing) return
  const cleanTitle = nextTitle.trim()
  if (cleanTitle) {
    cachedChapters.set(id, { ...existing, title: cleanTitle })
  }
}

export function removeBundleItemAndSync(input: {
  items: readonly BundleDraftItem[]
  lastBundleItems: readonly BundleDraftItem[]
  cachedChapters: Map<string, ArchiveChapterInput>
  resultBanner: BundleResultBanner | null
  generatedPayload: BundleGeneratedArtifact | null
  id: string
}): {
  items: BundleDraftItem[]
  lastBundleItems: BundleDraftItem[]
  resultBanner: BundleResultBanner | null
  generatedPayload: BundleGeneratedArtifact | null
} {
  const nextItems = input.items.filter((item) => item.id !== input.id)
  const wasInLastBundle = input.lastBundleItems.some((item) => item.id === input.id)
  const nextLastBundleItems = input.lastBundleItems.filter((item) => item.id !== input.id)
  input.cachedChapters.delete(input.id)

  if (!wasInLastBundle) {
    return {
      items: nextItems,
      lastBundleItems: nextLastBundleItems,
      resultBanner: input.resultBanner,
      generatedPayload: input.generatedPayload
    }
  }

  return {
    items: nextItems,
    lastBundleItems: nextLastBundleItems,
    resultBanner: null,
    generatedPayload: null
  }
}

function extractRawErrorText(error: unknown): string {
  if (error instanceof Error) return String(error.message || '').trim()
  if (typeof error === 'string') return error.trim()
  return ''
}

export function sanitizeExtractionFailureReason(error: unknown): string {
  const raw = extractRawErrorText(error)
  if (EXTRACTION_REASON_WHITELIST.has(raw)) {
    return raw
  }
  if (/未授予|权限|Cannot access|Missing host permission|host permission|permission|denied|unauthorized/i.test(raw)) {
    return '未授予站点访问权限'
  }
  if (/安全策略|cannot be scripted|restricted|extensions gallery|chrome:\/\//i.test(raw)) {
    return '页面受浏览器安全策略限制'
  }
  if (/已关闭|找不到对应|No tab with id|tab was closed|target closed|does not exist/i.test(raw)) {
    return '来源标签页已关闭'
  }
  if (/已跳转|网址不一致/.test(raw)) {
    return raw.includes('快照') ? '本地快照与当前书签网址不一致' : '页面已跳转到其他地址'
  }
  if (/尚未生成本地全文快照|无本地快照/.test(raw)) {
    return '尚未生成本地全文快照'
  }
  if (/超时|timeout|timed out/i.test(raw)) {
    return '页面读取超时'
  }
  if (/网络|network|fetch|offline|ERR_NAME|ERR_INTERNET|ERR_CONNECTION/i.test(raw)) {
    return '页面网络不可达'
  }
  if (/仅支持.*HTTP|协议/i.test(raw)) {
    return '页面协议不支持提取正文'
  }
  if (/未返回|未包含|正文为空|加载完成/i.test(raw)) {
    return '页面未包含可提取的正文内容'
  }
  return '页面受限或暂时无法读取'
}

/** @esbuild-test */
export function isDownloadCancelledError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const record = error as { code?: unknown; reason?: unknown }
  const keys = (['code', 'reason'] as const).filter((key) => key in record)
  return keys.length > 0 && keys.every((key) => record[key] === 'USER_CANCELED')
}

/** @esbuild-test */
export function sanitizeDownloadFailureReason(error: unknown): string {
  const raw = extractRawErrorText(error)
  if (DOWNLOAD_REASON_WHITELIST.has(raw)) {
    return raw
  }
  if (/Download is unavailable|createObjectURL|unavailable/i.test(raw)) {
    return '当前环境不支持触发本地下载'
  }
  if (/ENOSPC|quota|disk|space|存储空间/i.test(raw)) {
    return '本地磁盘空间不足或目录不可写'
  }
  if (/denied|permission|blocked|禁止|拒绝/i.test(raw)) {
    return '浏览器拒绝了本次下载'
  }
  return '无法触发浏览器下载'
}

export function sanitizePanelError(error: unknown, fallback: string): string {
  const raw = extractRawErrorText(error)
  if (raw === T09B_COPY.permissionApiFailed || raw === T09B_COPY.retryUnexpectedFailed) {
    return raw
  }
  return fallback
}

export function formatLinkOnlyReasonLine(reason: string): string {
  const cleanReason = sanitizeExtractionFailureReason(reason)
  return formatCopyTemplate(T09B_COPY.itemStatusLinkOnlyReason, { reason: cleanReason })
}

export function buildBundleResultBanner(input: {
  fileName: string
  bytes: number
  totalCount: number
  successCount: number
  failedCount: number
  downloadState?: 'started' | 'completed'
}): BundleResultBanner {
  const size = formatBytes(input.bytes)
  const downloadState: 'started' | 'completed' = input.downloadState === 'completed' ? 'completed' : 'started'
  if (input.failedCount <= 0) {
    const detailTemplate = downloadState === 'completed'
      ? T09B_COPY.resultAllSuccessCompleted
      : T09B_COPY.resultAllSuccessStarted
    return {
      kind: 'all-success',
      tone: 'success',
      title: formatCopyTemplate(T09B_COPY.resultAllSuccessTitle, { count: input.totalCount }),
      detail: formatCopyTemplate(detailTemplate, {
        fileName: input.fileName,
        count: input.totalCount,
        size
      }),
      fileName: input.fileName,
      bytes: input.bytes,
      totalCount: input.totalCount,
      successCount: input.successCount,
      failedCount: 0,
      downloadState,
      canRetryFailed: false,
      canRedownload: false,
      downloadTriggered: true
    }
  }
  if (input.successCount > 0) {
    return {
      kind: 'partial-warning',
      tone: 'warning',
      title: formatCopyTemplate(T09B_COPY.resultPartialWarningTitle, { failedCount: input.failedCount }),
      detail: formatCopyTemplate(T09B_COPY.resultPartialWarningDetail, {
        count: input.totalCount,
        fileName: input.fileName,
        size,
        successCount: input.successCount,
        failedCount: input.failedCount
      }),
      fileName: input.fileName,
      bytes: input.bytes,
      totalCount: input.totalCount,
      successCount: input.successCount,
      failedCount: input.failedCount,
      downloadState,
      canRetryFailed: true,
      canRedownload: false,
      downloadTriggered: true
    }
  }
  return {
    kind: 'all-link-only',
    tone: 'error',
    title: formatCopyTemplate(T09B_COPY.resultAllLinkOnlyTitle, { failedCount: input.failedCount }),
    detail: formatCopyTemplate(T09B_COPY.resultAllLinkOnlyDetail, {
      fileName: input.fileName,
      size
    }),
    fileName: input.fileName,
    bytes: input.bytes,
    totalCount: input.totalCount,
    successCount: 0,
    failedCount: input.failedCount,
    downloadState,
    canRetryFailed: true,
    canRedownload: false,
    downloadTriggered: true
  }
}

export function buildRetryResultBanner(input: {
  fileName: string
  bytes: number
  totalCount: number
  successCount: number
  recoveredCount: number
  remainingCount: number
}): BundleResultBanner {
  const size = formatBytes(input.bytes)
  if (input.recoveredCount <= 0) {
    const tone: BundleBannerTone = input.successCount > 0 ? 'warning' : 'error'
    const title = input.successCount > 0
      ? formatCopyTemplate(T09B_COPY.resultPartialWarningTitle, { failedCount: input.remainingCount })
      : formatCopyTemplate(T09B_COPY.resultAllLinkOnlyTitle, { failedCount: input.remainingCount })
    return {
      kind: 'retry-none-recovered',
      tone,
      title,
      detail: formatCopyTemplate(T09B_COPY.retryNoneRecovered, { remainingCount: input.remainingCount }),
      fileName: input.fileName,
      bytes: input.bytes,
      totalCount: input.totalCount,
      successCount: input.successCount,
      failedCount: input.remainingCount,
      recoveredCount: 0,
      remainingCount: input.remainingCount,
      downloadState: 'started',
      canRetryFailed: input.remainingCount > 0,
      canRedownload: false,
      downloadTriggered: false
    }
  }
  if (input.remainingCount <= 0) {
    return {
      kind: 'retry-all-recovered',
      tone: 'success',
      title: formatCopyTemplate(T09B_COPY.resultAllSuccessTitle, { count: input.totalCount }),
      detail: formatCopyTemplate(T09B_COPY.retryAllRecovered, {
        recoveredCount: input.recoveredCount,
        fileName: input.fileName,
        size
      }),
      fileName: input.fileName,
      bytes: input.bytes,
      totalCount: input.totalCount,
      successCount: input.totalCount,
      failedCount: 0,
      recoveredCount: input.recoveredCount,
      remainingCount: 0,
      downloadState: 'started',
      canRetryFailed: false,
      canRedownload: false,
      downloadTriggered: true
    }
  }
  return {
    kind: 'retry-partial-recovered',
    tone: 'warning',
    title: formatCopyTemplate(T09B_COPY.resultPartialWarningTitle, { failedCount: input.remainingCount }),
    detail: formatCopyTemplate(T09B_COPY.retryPartialRecovered, {
      recoveredCount: input.recoveredCount,
      remainingCount: input.remainingCount,
      fileName: input.fileName,
      size
    }),
    fileName: input.fileName,
    bytes: input.bytes,
    totalCount: input.totalCount,
    successCount: input.successCount,
    failedCount: input.remainingCount,
    recoveredCount: input.recoveredCount,
    remainingCount: input.remainingCount,
    downloadState: 'started',
    canRetryFailed: true,
    canRedownload: false,
    downloadTriggered: true
  }
}

export function buildDownloadErrorBanner(input: {
  fileName: string
  error: unknown
  totalCount: number
  successCount: number
  failedCount: number
  hasGeneratedPayload?: boolean
}): BundleResultBanner {
  const canRedownload = Boolean(input.hasGeneratedPayload)
  if (isDownloadCancelledError(input.error)) {
    const detail = formatCopyTemplate(T09B_COPY.bundleDownloadCancelled, { fileName: input.fileName })
    return {
      kind: 'download-cancelled',
      tone: 'warning',
      title: detail,
      detail,
      fileName: input.fileName,
      bytes: 0,
      totalCount: input.totalCount,
      successCount: input.successCount,
      failedCount: input.failedCount,
      downloadState: 'cancelled',
      canRetryFailed: input.failedCount > 0,
      canRedownload,
      downloadTriggered: false
    }
  }
  const reason = sanitizeDownloadFailureReason(input.error)
  const detail = formatCopyTemplate(T09B_COPY.bundleDownloadFailed, {
    fileName: input.fileName,
    reason
  })
  return {
    kind: 'download-failed',
    tone: 'error',
    title: detail,
    detail,
    fileName: input.fileName,
    bytes: 0,
    totalCount: input.totalCount,
    successCount: input.successCount,
    failedCount: input.failedCount,
    downloadState: 'failed',
    canRetryFailed: input.failedCount > 0,
    canRedownload,
    downloadTriggered: false
  }
}
