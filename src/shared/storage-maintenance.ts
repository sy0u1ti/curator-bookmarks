import { formatBytes } from './format.js'
import { compactStoredAutoBackups, getAutoBackupStorageUsage, loadBackupProtectedIconReferences } from './backup.js'
import { getBookmarkTree } from './bookmarks-api.js'
import { extractBookmarkData } from './bookmark-tree.js'
import { STORAGE_KEYS } from './constants.js'
import {
  clearContentSnapshotFullTexts,
  compactContentFullTextStorage,
  getContentFullTextStorageUsage,
  loadContentSnapshotIndex
} from './content-snapshots.js'
import { collectCustomIconReferences, inspectCustomIconStorage, normalizeCustomIconEntries, resolveCustomIconState } from './repositories/custom-icon-repository.js'
import { getLocalStorage, setLocalStorage, withLocalStorageTransaction } from './storage.js'
import { SYNC_ACCOUNTS_STORAGE_KEY, SYNC_STORAGE_PREFIX } from './sync/sync-contract.js'
import { summarizeStoredSyncProfiles } from './sync/sync-profile-summary.js'
import { requestSync } from './sync/sync-messages.js'

const byteLength = (value: unknown) => new TextEncoder().encode(JSON.stringify(value) || '').byteLength

function retainLiveIconEntries(local: Record<string, unknown>, tree: chrome.bookmarks.BookmarkTreeNode[]) {
  const bookmarks = extractBookmarkData(tree[0]).bookmarkMap
  return Object.fromEntries(Object.entries(normalizeCustomIconEntries(local[STORAGE_KEYS.newTabCustomIcons]))
    .filter(([id]) => bookmarks.has(id)))
}

export async function getStorageUsage() {
  const [local, protectedIcons, fullText, autoBackups, index, estimate, tree] = await Promise.all([
    getLocalStorage(null), loadBackupProtectedIconReferences(), getContentFullTextStorageUsage(),
    getAutoBackupStorageUsage().catch(() => ({ count: 0, bytes: 0, rawBytes: 0 })),
    loadContentSnapshotIndex(), navigator.storage?.estimate().catch(() => null), getBookmarkTree()
  ])
  const [icons, resolved] = await Promise.all([
    inspectCustomIconStorage(collectCustomIconReferences({ ...local, [STORAGE_KEYS.newTabCustomIcons]: retainLiveIconEntries(local, tree) }, protectedIcons)),
    resolveCustomIconState(local[STORAGE_KEYS.newTabCustomIcons])
  ])
  const inlineRecords = Object.values(index.records).filter(record => record.fullTextStorage === 'local')
  return {
    localBytes: byteLength(local), originBytes: estimate?.usage ?? null,
    icons, missingIcons: resolved.missingIds.length,
    autoBackups,
    sync: {
      profiles: summarizeStoredSyncProfiles(local[SYNC_ACCOUNTS_STORAGE_KEY]).count,
      bytes: Object.entries(local).filter(([key]) => key.startsWith(SYNC_STORAGE_PREFIX)).reduce((sum, [, value]) => sum + byteLength(value), 0),
      logBytes: byteLength(local[`${SYNC_STORAGE_PREFIX}logs`] || []),
      logLines: Array.isArray(local[`${SYNC_STORAGE_PREFIX}logs`]) ? (local[`${SYNC_STORAGE_PREFIX}logs`] as unknown[]).length : 0
    },
    fullText: { count: fullText.count + inlineRecords.length, bytes: fullText.bytes + inlineRecords.reduce((sum, record) => sum + new TextEncoder().encode(record.fullText || '').byteLength, 0) }
  }
}

export interface StorageCompactionResult {
  prunedOrphanFullTexts: number
  compactedFullTexts: number
  compactedAutoBackups: number
  reclaimedBytes: number
}

export async function compactExtensionStorage(): Promise<StorageCompactionResult> {
  const [fullTextReport, backupReport] = await Promise.all([
    compactContentFullTextStorage().catch(() => ({ prunedOrphans: 0, compactedRecords: 0, reclaimedBytes: 0 })),
    compactStoredAutoBackups().catch(() => ({ compacted: 0, reclaimedBytes: 0 }))
  ])
  return {
    prunedOrphanFullTexts: fullTextReport.prunedOrphans,
    compactedFullTexts: fullTextReport.compactedRecords,
    compactedAutoBackups: backupReport.compacted,
    reclaimedBytes: fullTextReport.reclaimedBytes + backupReport.reclaimedBytes
  }
}

export type StorageUsage = Awaited<ReturnType<typeof getStorageUsage>>

export type StorageCleanupCategory = 'icons' | 'missing-icons' | 'full-text' | 'sync-logs' | 'compact'

export async function cleanStorageCategory(category: StorageCleanupCategory): Promise<string> {
  if (category === 'compact') {
    const report = await compactExtensionStorage()
    const actions: string[] = []
    if (report.compactedAutoBackups > 0) actions.push(`压缩 ${report.compactedAutoBackups} 份自动备份`)
    if (report.compactedFullTexts > 0) actions.push(`压缩 ${report.compactedFullTexts} 份正文快照`)
    if (report.prunedOrphanFullTexts > 0) actions.push(`清理 ${report.prunedOrphanFullTexts} 份孤儿正文`)
    if (!actions.length) {
      return '存储已处于紧凑状态，无需额外整理。'
    }
    const saved = report.reclaimedBytes > 0 ? `，共节省约 ${formatBytes(report.reclaimedBytes)}` : ''
    return `已${actions.join('、')}${saved}，全部书签与恢复点均完整保留。`
  }
  if (category === 'sync-logs') {
    await requestSync({ type: 'sync:clear-logs' })
    return '已清除同步日志，配置、密码和书签仍保留。'
  }
  if (category === 'full-text') {
    await clearContentSnapshotFullTexts()
    return '已清除本地正文，摘要与书签仍保留。之后采集的正文仍按当前设置保存。'
  }
  return withLocalStorageTransaction(async transaction => {
    const local = await getLocalStorage(null)
    if (category === 'missing-icons') {
      const entries = normalizeCustomIconEntries(local[STORAGE_KEYS.newTabCustomIcons])
      const { missingIds, unavailableIds } = await resolveCustomIconState(entries)
      if (unavailableIds.length) throw new Error('图片存储暂时无法读取，已保留图标引用，请稍后重试。')
      for (const id of missingIds) delete entries[id]
      await setLocalStorage({ [STORAGE_KEYS.newTabCustomIcons]: entries }, { transaction })
      return `已移除 ${missingIds.length} 个失效图标引用。可在新标签页书签菜单重新选择图片。`
    }
    const [tree, protectedRefs] = await Promise.all([getBookmarkTree(), loadBackupProtectedIconReferences()])
    const currentIcons = retainLiveIconEntries(local, tree)
    if (JSON.stringify(currentIcons) !== JSON.stringify(local[STORAGE_KEYS.newTabCustomIcons] || {})) {
      await setLocalStorage({ [STORAGE_KEYS.newTabCustomIcons]: currentIcons }, { transaction })
      local[STORAGE_KEYS.newTabCustomIcons] = currentIcons
    }
    const references = collectCustomIconReferences(local, protectedRefs)
    const result = await inspectCustomIconStorage(references, { transaction })
    return `已清理 ${result.removed} 张闲置图标；${result.unused - result.removed} 张处于 24 小时宽限期。回收站和恢复数据引用的图片已保留。`
  })
}
