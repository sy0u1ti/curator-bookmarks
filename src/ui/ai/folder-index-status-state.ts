import { FOLDER_INDEX_STATUS_CHANNEL, STORAGE_KEYS } from '../../shared/constants.js'
import type { GlobalFolderIndexStatus } from '../../shared/ai-folder-index-store.js'

const unavailable: GlobalFolderIndexStatus = { state: 'unavailable', counts: null, autoCapture: null, pausedFor: null }

export type FolderRecoveryResult = 'granted' | 'denied' | 'failed' | 'changed'
export interface FolderIndexRecovery {
  siteCount: number
  request(): Promise<FolderRecoveryResult>
}

async function stillMissing(origins: string[], current: () => boolean): Promise<string[]> {
  if (!origins.length || !globalThis.chrome?.permissions?.request || chrome.extension?.inIncognitoContext) return []
  const { readUploadPolicy } = await import('../../shared/ai-folder-evidence.js')
  const policy = await readUploadPolicy().catch(() => null)
  if (!current() || !policy?.enabled || !policy.autoCaptureOnBookmarkCreate) return []
  const missing = await Promise.all(origins.map(async origin => {
    try { return await chrome.permissions.contains({ origins: [origin] }) === false ? origin : null } catch { return null }
  }))
  return missing.filter(origin => origin !== null)
}

export function observeFolderIndexStatus(publish: (value: GlobalFolderIndexStatus, recovery: FolderIndexRecovery | null) => void, allowRecovery = false) {
  let disposed = false, reading = false, revision = 0
  const offerRecovery = async (status: GlobalFolderIndexStatus, candidates: string[], current: () => boolean) => {
    const origins = await stillMissing(candidates, current)
    if (!current() || !origins.length) return
    let requesting = false
    publish(status, {
      siteCount: origins.length,
      async request() {
        if (!current() || requesting) return 'changed'
        requesting = true
        try {
          if (!await chrome.permissions.request({ origins })) return 'denied'
          void refresh()
          return 'granted'
        } catch { return 'failed' } finally { requesting = false }
      }
    })
  }
  const refresh = async () => {
    ++revision
    if (disposed || document.hidden || reading) return
    reading = true
    try {
      while (!disposed && !document.hidden) {
        const snapshot = revision
        const { status, missingOrigins } = await import('../../shared/ai-folder-index-store.js')
          .then(module => module.readFolderIndexSettingsStatus(allowRecovery)).catch(() => ({ status: unavailable, missingOrigins: [] }))
        const current = () => snapshot === revision && !disposed && !document.hidden
        if (!current()) continue
        publish(status, null)
        if (missingOrigins.length) void offerRecovery(status, missingOrigins, current)
        if (current()) break
      }
    } finally { reading = false }
  }
  const settingsChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'local' && STORAGE_KEYS.contentSnapshotSettings in changes) void refresh()
  }
  const storageChanges = allowRecovery && globalThis.chrome?.storage?.onChanged
  const permissions = allowRecovery && globalThis.chrome?.permissions
  if (storageChanges) storageChanges.addListener(settingsChanged)
  if (permissions) {
    permissions.onAdded?.addListener(refresh)
    permissions.onRemoved?.addListener(refresh)
  }
  let channel: BroadcastChannel | undefined
  try {
    channel = new BroadcastChannel(FOLDER_INDEX_STATUS_CHANNEL)
    channel.onmessage = refresh
  } catch {}
  document.addEventListener('visibilitychange', refresh)
  void refresh()
  return () => {
    if (disposed) return
    disposed = true
    document.removeEventListener('visibilitychange', refresh)
    if (storageChanges) storageChanges.removeListener(settingsChanged)
    if (permissions) {
      permissions.onAdded?.removeListener(refresh)
      permissions.onRemoved?.removeListener(refresh)
    }
    channel?.close()
  }
}

export function folderIndexStatusNote({ state, counts, pausedFor, autoCapture }: GlobalFolderIndexStatus): string {
  if (state === 'disabled') return '开启「保存网页内容索引」后，后台才会处理书签。'
  if (state === 'unconfigured') return '尚未配置 AI 服务，后台不会开始索引。'
  if (state === 'paused') return pausedFor === 'retry' ? '后台处理遇到问题，稍后会自动重试。' : '已开启「仅本地保存」，用于 AI 分类的索引已暂停。'
  if (state === 'awaiting-sync') return ''
  if (state === 'unavailable') return '暂时读不到本地索引，请稍后重试。'
  if (state === 'empty') return '没有符合条件的公开网页书签。内网页和登录页不计入。'
  if (!counts) return '后台尚未完成书签清点，总数待统计。'
  const notes: string[] = []
  if (state === 'preparing' && !counts.pending) notes.push('书签已处理，正在整理文件夹资料。')
  if (autoCapture && counts.missingPermission) notes.push('上次检查有 ' + counts.missingPermission + ' 条书签缺少站点访问权限。')
  if (autoCapture === false) notes.push('自动补读已关闭，只使用本地已有的正文或摘要。')
  if (autoCapture !== false && !counts.withContent && !counts.missingPermission) notes.push(counts.processed ? '已处理的书签尚未读到正文或摘要，标题和标签不计入。' : '尚未处理完第一条书签。')
  return notes.join('')
}
