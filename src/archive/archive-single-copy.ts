import { formatBytes } from '../shared/format.js'
import { buildOriginPatternForLiveTab } from '../shared/live-tab-capture.js'
import { formatCopyTemplate } from './archive-bundle-helpers.js'
import type { SinglePageArchiveFormat } from './archive-formats.js'

export interface ArchiveDownloadState {
  status: 'started' | 'completed' | 'cancelled' | 'failed' | 'tracking-error'
  fileName: string
  size: number
  reason: string
}

export const T09A_COPY = Object.freeze({
  T09A_PERM_BADGE_MHTML: '需全站权限',
  T09A_PERM_BADGE_SITE_ONLY: '仅需当前站点权限',
  T09A_PERM_DESC_MHTML: '需要授予浏览器的「页面捕获」权限（Chrome 弹窗会提示“读取和更改所有网站上的所有数据”全站权限）。Curator 仅在你点击保存时打包当前来源标签页，但该权限范围覆盖所有网站；如不希望授予全站权限，建议改用「独立单页 HTML」或「干净 Markdown」。',
  T09A_PERM_DESC_HTML: '仅需按站点授权访问 {origin}（不会申请全站权限），用于读取当前来源网页的正文、样式与可见图片并生成离线 HTML 文件。',
  T09A_PERM_DESC_HTML_GENERIC: '仅需按站点授权访问当前来源网页所在站点（不会申请全站权限），用于读取当前页面正文、样式与可见图片。',
  T09A_PERM_DESC_MARKDOWN: '仅需按站点授权访问 {origin}（不会申请全站权限），用于提取当前来源网页的正文、元信息与摘录并导出 .md 文件。',
  T09A_PERM_DESC_MARKDOWN_GENERIC: '仅需按站点授权访问当前来源网页所在站点（不会申请全站权限），用于提取当前页面正文、元信息与摘录。',
  T09A_PERM_DENIED_MHTML: '你未授予 MHTML 所需的全站页面捕获权限，未生成任何离线文件。你可以再次点击保存并允许授权，或改用只需当前站点权限的「独立单页 HTML」或「干净 Markdown」。',
  T09A_PERM_DENIED_SITE: '你未授予访问 {origin} 的站点权限，未生成任何离线文件。你可以再次点击保存并允许访问该站点，或切换其他存档格式后再试。',
  T09A_PERM_DENIED_SWITCH_GUIDE: '不希望授予当前格式所需权限？你可以手动切换到其他格式：',
  T09A_SWITCH_TO_HTML_BUTTON: '改用独立单页 HTML',
  T09A_SWITCH_TO_MARKDOWN_BUTTON: '改用干净 Markdown',
  T09A_SWITCH_TO_MHTML_BUTTON: '改用 MHTML 完整包',
  T09A_SWITCHED_FORMAT_HINT: '已切换为「{format}」，请确认上方权限说明后点击「保存离线文件」。',
  T09A_DOWNLOAD_STARTED: '已发起下载：{fileName}（{size}），请在浏览器下载栏查看保存进度。',
  T09A_DOWNLOAD_COMPLETED: '下载已完成：{fileName}（{size}），已保存至浏览器默认下载目录。',
  T09A_DOWNLOAD_CANCELLED: '下载已取消：{fileName} 未保存到本地，可重新点击保存。',
  T09A_DOWNLOAD_FAILED: '下载失败：{fileName} 未能保存（{reason}），请检查磁盘空间或下载目录权限后重试。',
  T09A_DOWNLOAD_FAILED_DEFAULT_REASON: '下载过程中发生未知错误',
  T09A_SOURCE_CHANGED_ABORT: '来源标签页已跳转或地址已失效，已中止本次保存并刷新来源信息；请核对当前页面后再点击保存。',
  T09A_SYNC_FAILED_FILE_UNCONFIRMED: '同步加入书签或生成本地快照失败，且本次离线文件尚未确认保存完成；请在浏览器下载栏核对文件后重试。',
  T09A_PERM_API_ERROR: '暂时无法申请或查询浏览器权限，未生成离线文件；请稍后重试，或检查扩展运行状态。',
  T09A_CAPTURE_FAILED: '无法抓取当前网页内容，未生成离线文件；请确认来源标签页保持打开并已加载完成后重试。',
  T09A_SYNC_FAILED_FILE_CONFIRMED: '离线文件已保存完成，但同步加入书签或生成本地快照失败，请点击重试。',
  T09A_SYNC_SNAPSHOT_FAILED_BOOKMARK_SAVED: '离线文件已保存完成，书签已存入「{folderPath}」，但本地快照生成失败，请点击重试。',
  T09A_DOWNLOAD_TRACKING_ERROR: '已发起下载（{fileName}），暂时无法查询下载进度，仍在等待浏览器返回最终状态，请在浏览器下载栏核对。',
  T09A_DOWNLOAD_REASON_FILE_NO_SPACE: '磁盘空间不足',
  T09A_DOWNLOAD_REASON_FILE_ACCESS_DENIED: '无下载目录写入权限',
  T09A_DOWNLOAD_REASON_FILE_FAILED: '文件写入失败',
  T09A_DOWNLOAD_REASON_NETWORK_FAILED: '下载数据读取中断',
  T09A_DOWNLOAD_REASON_USER_SHUTDOWN: '浏览器在下载完成前已关闭'
})

export const ARCHIVE_FORMAT_LABELS: Record<SinglePageArchiveFormat, string> = {
  mhtml: 'MHTML 完整包',
  html: '独立单页 HTML',
  markdown: '干净 Markdown'
}

export const ARCHIVE_SWITCH_LABELS: Record<SinglePageArchiveFormat, string> = {
  mhtml: T09A_COPY.T09A_SWITCH_TO_MHTML_BUTTON,
  html: T09A_COPY.T09A_SWITCH_TO_HTML_BUTTON,
  markdown: T09A_COPY.T09A_SWITCH_TO_MARKDOWN_BUTTON
}

const DOWNLOAD_REASONS = new Map<string, string>([
  ['FILE_NO_SPACE', T09A_COPY.T09A_DOWNLOAD_REASON_FILE_NO_SPACE],
  ['FILE_ACCESS_DENIED', T09A_COPY.T09A_DOWNLOAD_REASON_FILE_ACCESS_DENIED],
  ['USER_SHUTDOWN', T09A_COPY.T09A_DOWNLOAD_REASON_USER_SHUTDOWN],
  ['CRASH', T09A_COPY.T09A_DOWNLOAD_REASON_USER_SHUTDOWN]
])

export function describeDownloadReason(code: unknown): string {
  const key = String(code || '')
  const known = DOWNLOAD_REASONS.get(key)
  if (known) return known
  if (key.startsWith('FILE_')) return T09A_COPY.T09A_DOWNLOAD_REASON_FILE_FAILED
  if (key.startsWith('NETWORK_')) return T09A_COPY.T09A_DOWNLOAD_REASON_NETWORK_FAILED
  return T09A_COPY.T09A_DOWNLOAD_FAILED_DEFAULT_REASON
}

function getOriginLabel(sourceUrl: string | undefined): string {
  return buildOriginPatternForLiveTab(String(sourceUrl || '')).replace(/\/\*$/, '')
}

export function describeArchivePermission(format: SinglePageArchiveFormat, sourceUrl: string | undefined): string {
  if (format === 'mhtml') return T09A_COPY.T09A_PERM_DESC_MHTML
  const origin = getOriginLabel(sourceUrl)
  if (!origin) {
    return format === 'html' ? T09A_COPY.T09A_PERM_DESC_HTML_GENERIC : T09A_COPY.T09A_PERM_DESC_MARKDOWN_GENERIC
  }
  return formatCopyTemplate(
    format === 'html' ? T09A_COPY.T09A_PERM_DESC_HTML : T09A_COPY.T09A_PERM_DESC_MARKDOWN,
    { origin }
  )
}

export function describePermissionDenial(denied: 'mhtml' | 'site', sourceUrl: string): string {
  return denied === 'mhtml'
    ? T09A_COPY.T09A_PERM_DENIED_MHTML
    : formatCopyTemplate(T09A_COPY.T09A_PERM_DENIED_SITE, { origin: getOriginLabel(sourceUrl) })
}

const DOWNLOAD_TEMPLATES: Record<ArchiveDownloadState['status'], string> = {
  started: T09A_COPY.T09A_DOWNLOAD_STARTED,
  completed: T09A_COPY.T09A_DOWNLOAD_COMPLETED,
  cancelled: T09A_COPY.T09A_DOWNLOAD_CANCELLED,
  failed: T09A_COPY.T09A_DOWNLOAD_FAILED,
  'tracking-error': T09A_COPY.T09A_DOWNLOAD_TRACKING_ERROR
}

export function describeDownload({ status, fileName, size, reason }: ArchiveDownloadState): string {
  return formatCopyTemplate(DOWNLOAD_TEMPLATES[status], { fileName, size: formatBytes(size), reason })
}

export function describeSyncFailure({ download, syncFailure }: {
  download: ArchiveDownloadState | null
  syncFailure: { savedFolder: string } | null
}): string {
  if (!syncFailure) return ''
  if (download?.status !== 'completed') return T09A_COPY.T09A_SYNC_FAILED_FILE_UNCONFIRMED
  return syncFailure.savedFolder
    ? formatCopyTemplate(T09A_COPY.T09A_SYNC_SNAPSHOT_FAILED_BOOKMARK_SAVED, { folderPath: syncFailure.savedFolder })
    : T09A_COPY.T09A_SYNC_FAILED_FILE_CONFIRMED
}
