import {
  BOOKMARKS_BAR_ID,
  STORAGE_KEYS
} from './constants.js'
import { compressJsonGzip, decompressJsonGzip } from './gzip-codec.js'
import {
  createBookmark,
  getFreshBookmarkTree,
  getBookmarkTree,
  removeBookmarkTree
} from './bookmarks-api.js'
import { extractBookmarkData } from './bookmark-tree.js'
import {
  loadBookmarkTagIndex,
  loadBookmarkTagIndexReadOnly,
  mergeBookmarkTagImport,
  normalizeBookmarkTagIndex,
  restoreBookmarkTagIndexSnapshot,
  saveBookmarkTagIndex,
  type BookmarkTagIndex,
  type BookmarkTagRestoreScope
} from './bookmark-tags.js'
import {
  loadNewTabActivityFromRepository,
  type NewTabActivityRepositoryState
} from './repositories/activity-repository.js'
import {
  getLocalStorage,
  removeLocalStorage,
  setLocalStorage,
  withLocalStorageTransaction,
  type LocalStorageTransaction
} from './storage.js'
import { buildDuplicateKey } from './text.js'
import { buildBackupReferences, buildNewTabStoragePayload, NEWTAB_BACKUP_FIELDS, normalizeNewTabBackup, remapNewTabBackup } from './backup-newtab.js'
import { writeNewtabPrivacyLocalMirror } from './newtab-privacy-mirror.js'
import {
  normalizeRssCacheState,
  normalizeRssFeedsState,
  RSS_CACHE_STORAGE_KEY
} from './rss-feed.js'
import { collectCustomIconReferences, prepareCustomIconReferences, resolveCustomIconState } from './repositories/custom-icon-repository.js'
import { BACKUP_PREFERENCE_FIELDS, buildBackupPreferencesPayload, normalizeBackupPreferences } from './backup-preferences.js'
import { remapRecentTargetFolderIds } from './backup-restore-sync.js'
import { normalizeBookmarkRemindersState } from './bookmark-reminders.js'
import { normalizeReadLaterState } from './read-later.js'
import { remapRecoveryCollections } from './recovery-references.js'
import { assertRecycleReplacementScope, confirmedRecycleView, keepUnresolvedRecyclePreparations } from './dormant-recycle-journal.js'
import {
  buildBackupRestoreModeSummaries,
  describeBackupRestoreMode,
  readLocalRestoreBaseline,
  type BackupRestoreModeSummary
} from './backup-restore-summary.js'

import {
  buildAutoBackupMutationBaseline,
  computeAutoBackupTagFingerprint,
  countAutoBackupBookmarkUrls,
  createAutoBackupWithStore,
  getBackupFileName,
  listAutoBackupPointsWithStore,
  normalizeAutoBackupSettlementLedger,
  reconcileAutoBackupSettlementsWithStore,
  stageAutoBackupWithStore,
  type AutoBackupBeforeDangerousOperationOptions,
  type AutoBackupHookResult,
  type AutoBackupIndexEntry,
  type AutoBackupPayloadRecord,
  type AutoBackupSettlementLedger,
  type DangerousOperationKind,
  type StagedAutoBackupHandle
} from './auto-backup-index.js'

export {
  describeBackupRestoreMode,
  getBackupFileName,
  type AutoBackupBeforeDangerousOperationOptions,
  type AutoBackupHookResult,
  type AutoBackupIndexEntry,
  type BackupRestoreModeSummary,
  type DangerousOperationKind,
  type StagedAutoBackupHandle
}

const BACKUP_SCHEMA_VERSION = 1
const BACKUP_APP = 'curator-bookmarks'
const BACKUP_KIND = 'full-backup'
const AUTO_BACKUP_DB_NAME = 'curatorBookmarkHeavyUserData'
const AUTO_BACKUP_DB_VERSION = 2
const AUTO_BACKUP_STORE = 'autoBackups'
const CONTENT_FULL_TEXT_STORE = 'contentFullText'
const BACKUP_RESTORE_LOCK_NAME = 'curator:backup-restore'
const BACKUP_RESTORE_JOURNAL_KEY = 'restore-journal:active'
const AUTO_BACKUP_SETTLEMENT_LEDGER_KEY = 'settlement-ledger:active'
const BACKUP_RESTORE_RECEIPT_PREFIX = 'restore-receipt:'
const BACKUP_RESTORE_JOURNAL_SCHEMA_VERSION = 2
type BackupRestoreJournalSchemaVersion = 1 | 2
export const BACKUP_RESTORE_ROLLED_BACK_CODE = 'backup-restore-rolled-back'

let fallbackBackupRestoreQueue = Promise.resolve()

export type BackupRestoreMode = 'bookmarksOnly' | 'tagsOnly' | 'newTabOnly' | 'safeFull'

export interface CuratorBackupFileV1 {
  app: 'curator-bookmarks'
  kind: 'full-backup'
  schemaVersion: 1
  exportedAt: string
  extensionVersion: string
  manifestVersion: 3
  source: 'manual' | 'auto'
  redaction: {
    aiProviderSettings: 'apiKey-omitted'
    omittedFields: Array<'apiKey' | 'authorizationHeaders' | 'privacyAuditLog' | 'contentFullText' | 'contentSnapshotCache' | 'newTabBackgroundMedia' | 'userMediaCache'>
  }
  chromeBookmarks: {
    exportedAt: string
    tree: chrome.bookmarks.BookmarkTreeNode[]
  }
  storage: {
    bookmarkTagIndex: BookmarkTagIndex
    recycleBin: unknown[]
    ignoreRules: {
      bookmarks: unknown[]
      domains: unknown[]
      folders: unknown[]
    }
    redirectCache: unknown
    newTab: Record<string, unknown>
    preferences?: Record<string, unknown>
    popupPreferences?: unknown
    aiRejectedSuggestions?: unknown[]
    aiProviderSettings: Record<string, unknown> & {
      apiKeyRedacted: true
    }
  }
  notes?: string[]
}

export interface BackupRestorePreview {
  valid: boolean
  fileName?: string
  exportedAt: string
  extensionVersion: string
  bookmarks: Array<{
    id: string
    title: string
    url: string
    path: string
    missing: boolean
  }>
  counts: {
    bookmarkNodes: number
    bookmarkUrls: number
    missingBookmarkUrls: number
    tagRecords: number
    tagMatched: number
    tagUnmatched: number
    recycleEntries: number
    ignoreRules: number
    redirectEntries: number
    newTabSections: number
    reminderEntries: number
    readLaterEntries: number
    routingRules: number
    workspaceEntries: number
  }
  warnings: string[]
  modes: BackupRestoreModeSummary[]
}

export interface BackupRestoreResult {
  mode: BackupRestoreMode
  restored: {
    tags: number
    newTabSections: number
    storageSections: number
    copiedBookmarks: number
  }
  unmatchedTags: number
  skippedBookmarks: number
}

export interface JournaledBackupRestoreOptions {
  operationId: string
  expectedRecycleIds?: string[]
  now?: number
  withMutationLock?: BackupRestoreMutationLock
  beforeApply?: (transaction?: LocalStorageTransaction) => Promise<void>
}

export interface BackupRestoreRecoveryOptions {
  withMutationLock?: BackupRestoreMutationLock
}

export interface BackupRestoreRecoveryResult {
  operationId: string
  recovered: boolean
  errors: string[]
}

export type BackupRestoreMutationLock = <T>(task: () => Promise<T>) => Promise<T>

type BackupRestoreJournalStatus =
  | 'prepared'
  | 'applying'
  | 'copying-bookmarks'
  | 'rolling-back'
  | 'rollback-failed'

interface BackupRestoreJournal {
  backupId: typeof BACKUP_RESTORE_JOURNAL_KEY
  kind: 'restore-journal'
  schemaVersion: BackupRestoreJournalSchemaVersion
  operationId: string
  mode: BackupRestoreMode
  status: BackupRestoreJournalStatus
  startedAt: number
  updatedAt: number
  restoreStorageKeys: string[]
  previousStorage: Record<string, unknown>
  previousTagIndex: BookmarkTagIndex | null
  expectedTagIndex: BookmarkTagIndex | null
  expectedStorage: Record<string, unknown>
  restoreFolderTitle: string
  restoreFolderId: string
  tagStateMayHaveChanged: boolean
  storageStateMayHaveChanged: boolean
  lastError: string
  rollbackErrors: string[]
}

interface BackupRestoreReceipt {
  backupId: string
  kind: 'restore-receipt'
  schemaVersion: BackupRestoreJournalSchemaVersion
  operationId: string
  mode: BackupRestoreMode
  status: 'committed' | 'rolled-back' | 'preserved'
  completedAt: number
  result?: BackupRestoreResult
  error?: string
}

interface BackupRestoreSnapshot {
  currentTree: chrome.bookmarks.BookmarkTreeNode[]
  currentBookmarks: Array<{ id: string; url: string; title?: string; path?: string }>
  previousTagIndex: BookmarkTagIndex | null
  previousStorage: Record<string, unknown>
  restoreStorageKeys: string[]
}

interface BackupRestoreApplyHooks {
  restoreFolderTitle?: string
  beforeTagChange?: (nextIndex: BookmarkTagIndex) => Promise<void> | void
  beforeStorageChange?: (payload: Record<string, unknown>) => Promise<void> | void
  beforeBookmarkCopy?: () => Promise<void> | void
  restoreFolderCreated?: (folderId: string) => Promise<void> | void
}

export async function createCuratorBackupFile(
  source: 'manual' | 'auto' = 'manual',
  now = Date.now()
): Promise<CuratorBackupFileV1> {
  const exportedAt = new Date(now).toISOString()
  const [tree, stored] = await Promise.all([
    getBookmarkTree(),
    getBackupStorageSnapshot()
  ])
  const [bookmarkTagIndex, newTabActivity] = await Promise.all([
    loadBookmarkTagIndexReadOnly(),
    loadNewTabActivityFromRepository(normalizeNewTabActivityForBackup)
  ])

  const iconWarnings: string[] = []
  const portableIcons = async (value: unknown, label: string) => {
    const result = await resolveCustomIconState(value)
    if (result.missingIds.length) iconWarnings.push(`${label}：${result.missingIds.length} 张图标无法读取，已保留其余数据。`)
    return result.icons
  }
  const [recycleBin, customIcons] = await Promise.all([
    Promise.all(confirmedRecycleView(stored).entries.map(async value => {
    const entry = normalizeObject(value)
    if (!entry.customIcon) return value
    const { customIcon: _icon, ...rest } = entry
    const icons = await portableIcons({ icon: entry.customIcon }, `回收站 ${entry.title || entry.recycleId || ''}`)
    return { ...rest, ...(icons.icon ? { customIcon: icons.icon } : {}) }
    })),
    portableIcons(stored[STORAGE_KEYS.newTabCustomIcons], '新标签页')
  ])
  const normalizedNewTab = normalizeNewTabBackup(
    Object.fromEntries(Object.entries(NEWTAB_BACKUP_FIELDS).map(([field, key]) => [field, stored[key]]))
  )

  return {
    app: BACKUP_APP,
    kind: BACKUP_KIND,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt,
    extensionVersion: getExtensionVersion(),
    manifestVersion: 3,
    source,
    redaction: {
      aiProviderSettings: 'apiKey-omitted',
      omittedFields: [
        'apiKey',
        'authorizationHeaders',
        'privacyAuditLog',
        'contentFullText',
        'contentSnapshotCache',
        'newTabBackgroundMedia',
        'userMediaCache'
      ]
    },
    chromeBookmarks: {
      exportedAt,
      tree
    },
    storage: {
      bookmarkTagIndex,
      recycleBin,
      ignoreRules: normalizeIgnoreRulesForBackup(stored[STORAGE_KEYS.ignoreRules]),
      redirectCache: stored[STORAGE_KEYS.redirectCache] ?? null,
      newTab: {
        ...Object.fromEntries(Object.keys(NEWTAB_BACKUP_FIELDS).map((field) => [field, normalizedNewTab[field] ?? null])),
        customIcons,
        activity: newTabActivity
      },
      popupPreferences: stored[STORAGE_KEYS.popupPreferences] ?? null,
      preferences: normalizeBackupPreferences(Object.fromEntries(Object.entries(BACKUP_PREFERENCE_FIELDS).map(([field, key]) => [field, stored[key]]))),
      aiRejectedSuggestions: normalizeUnknownArray(stored[STORAGE_KEYS.aiRejectedSuggestions]),
      aiProviderSettings: redactAiProviderSettings(stored[STORAGE_KEYS.aiProviderSettings])
    },
    notes: [
      'AI Provider API Key is intentionally omitted.',
      'Authorization headers, privacy audit logs, AI usage counters, content full text/cache and diagnostic logs are intentionally omitted.',
      'New tab background media blobs and user media caches in IndexedDB are not included.',
      ...iconWarnings
    ]
  }
}

export function parseCuratorBackupFile(payload: unknown): CuratorBackupFileV1 {
  const source = payload && typeof payload === 'object'
    ? payload as Partial<CuratorBackupFileV1>
    : {}
  if (
    source.app !== BACKUP_APP ||
    source.kind !== BACKUP_KIND ||
    source.schemaVersion !== BACKUP_SCHEMA_VERSION ||
    !source.storage ||
    !source.chromeBookmarks
  ) {
    throw new Error('备份文件格式不正确，无法恢复。')
  }

  return {
    app: BACKUP_APP,
    kind: BACKUP_KIND,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: String(source.exportedAt || ''),
    extensionVersion: String(source.extensionVersion || ''),
    manifestVersion: 3,
    source: source.source === 'auto' ? 'auto' : 'manual',
    redaction: {
      aiProviderSettings: 'apiKey-omitted',
      omittedFields: [
        'apiKey',
        'authorizationHeaders',
        'privacyAuditLog',
        'contentFullText',
        'contentSnapshotCache',
        'newTabBackgroundMedia',
        'userMediaCache'
      ]
    },
    chromeBookmarks: {
      exportedAt: String(source.chromeBookmarks.exportedAt || source.exportedAt || ''),
      tree: Array.isArray(source.chromeBookmarks.tree) ? source.chromeBookmarks.tree : []
    },
    storage: {
      bookmarkTagIndex: normalizeBookmarkTagIndex(source.storage.bookmarkTagIndex),
      recycleBin: normalizeUnknownArray(source.storage.recycleBin),
      ignoreRules: normalizeIgnoreRulesForBackup(source.storage.ignoreRules),
      redirectCache: source.storage.redirectCache ?? null,
      newTab: normalizeNewTabBackup(source.storage.newTab),
      preferences: normalizeBackupPreferences(source.storage.preferences),
      popupPreferences: source.storage.popupPreferences ?? null,
      aiRejectedSuggestions: normalizeUnknownArray(source.storage.aiRejectedSuggestions),
      aiProviderSettings: redactAiProviderSettings(source.storage.aiProviderSettings)
    },
    notes: Array.isArray(source.notes) ? source.notes.map((note) => String(note)) : []
  }
}

export async function buildBackupRestorePreview(
  backup: CuratorBackupFileV1,
  fileName = ''
): Promise<BackupRestorePreview> {
  const [currentTree, localBaseline] = await Promise.all([
    getBookmarkTree(),
    readLocalRestoreBaseline({ includeTagIndex: backup.source === 'auto' })
  ])
  const currentData = extractBookmarkData(currentTree[0])
  const backupBookmarks = extractBackupBookmarkNodes(backup.chromeBookmarks.tree)
  const currentInstances = new Set(
    currentData.bookmarks.map((bookmark) => buildBookmarkInstanceKey(bookmark.url, bookmark.path || ''))
  )
  const bookmarks = extractBackupBookmarkInstances(backup.chromeBookmarks.tree).map((instance) => ({
    ...instance,
    missing: !currentInstances.has(buildBookmarkInstanceKey(instance.url, instance.path))
  }))
  const missingBookmarkUrls = bookmarks.filter((bookmark) => bookmark.missing).length
  const tagRecords = Object.values(backup.storage.bookmarkTagIndex.records)
  const tagPreview = mergeBookmarkTagImport(normalizeBookmarkTagIndex(null), {
    records: tagRecords
  }, currentData.bookmarks)
  const matchedTags = tagRecords.length - tagPreview.unmatched

  const warnings: string[] = []
  warnings.push(...(backup.notes || []).filter(note => note.includes('图标无法读取')))
  const preferenceCount = Object.keys(buildBackupPreferencesPayload(backup.storage.preferences)).length
  warnings.push(`本次备份包含 ${preferenceCount} 类功能偏好；旧备份未包含的偏好会保留当前值。`)
  if (hasApiKeyLikeField(backup)) {
    warnings.push('备份文件中出现疑似 API Key 字段，恢复会忽略这些字段。')
  }
  const { modes, warnings: summaryWarnings, copiedBookmarkCount } = buildBackupRestoreModeSummaries(backup, {
    currentTree,
    local: localBaseline
  })
  if (missingBookmarkUrls) {
    warnings.push(
      copiedBookmarkCount < missingBookmarkUrls
        ? `有 ${missingBookmarkUrls} 个备份书签实例当前不存在（含同目录重复项）；恢复书签时会去重复制 ${copiedBookmarkCount} 条到新的恢复文件夹。`
        : `有 ${missingBookmarkUrls} 条备份书签实例当前不存在；恢复书签时会复制 ${copiedBookmarkCount} 条到新的恢复文件夹。`
    )
  }
  warnings.push(...summaryWarnings)
  warnings.push('完整恢复会覆盖回收站、忽略规则、重定向缓存和弹窗偏好等集合类本地数据；不会覆盖 Chrome 现有书签树。')
  warnings.push('忽略规则只关联身份可确认的书签与目录；无法匹配的规则会跳过。回收站原目录无法确认时，恢复到书签栏。')

  return {
    valid: true,
    fileName,
    exportedAt: backup.exportedAt,
    extensionVersion: backup.extensionVersion,
    bookmarks,
    counts: {
      bookmarkNodes: countBookmarkNodes(backup.chromeBookmarks.tree),
      bookmarkUrls: backupBookmarks.filter((node) => Boolean(node.url)).length,
      missingBookmarkUrls,
      tagRecords: tagRecords.length,
      tagMatched: matchedTags,
      tagUnmatched: tagRecords.length - matchedTags,
      recycleEntries: backup.storage.recycleBin.length,
      ignoreRules: countIgnoreRules(backup.storage.ignoreRules),
      redirectEntries: countRedirectEntries(backup.storage.redirectCache),
      newTabSections: Object.keys(buildNewTabStoragePayload(backup.storage.newTab)).length,
      reminderEntries: backup.storage.newTab?.bookmarkReminders ? normalizeBookmarkRemindersState(backup.storage.newTab.bookmarkReminders).items.length : 0,
      readLaterEntries: backup.storage.newTab?.readLaterQueue ? normalizeReadLaterState(backup.storage.newTab.readLaterQueue).items.length : 0,
      routingRules: Array.isArray(backup.storage.preferences?.routingRules) ? backup.storage.preferences.routingRules.length : 0,
      workspaceEntries: countWorkspaceEntries(backup.storage.newTab)
    },
    warnings,
    modes
  }
}

export function restoreCuratorBackup(
  backup: CuratorBackupFileV1,
  mode: BackupRestoreMode,
  expectedRecycleIds?: string[]
): Promise<BackupRestoreResult> {
  return withLocalStorageTransaction(async (transaction) => {
    if (mode === 'safeFull') await assertRecycleReplacementScope(expectedRecycleIds)
    const snapshot = await captureBackupRestoreSnapshot(backup, mode, transaction)
    let tagStateMayHaveChanged = false
    let storageStateMayHaveChanged = false
    let restoreFolderId = ''

    try {
      return await applyCuratorBackupRestore(backup, mode, transaction, snapshot, {
        beforeTagChange() {
          tagStateMayHaveChanged = true
        },
        beforeStorageChange() {
          storageStateMayHaveChanged = true
        },
        restoreFolderCreated(folderId) {
          restoreFolderId = folderId
        }
      })
    } catch (error) {
      const rollbackErrors = await rollbackBackupRestoreSnapshot(snapshot, transaction, {
        restoreFolderId,
        restoreFolderTitle: '',
        restoreTagState: tagStateMayHaveChanged,
        restoreStorageState: storageStateMayHaveChanged
      })
      throw buildBackupRestoreFailure(error, rollbackErrors)
    }
  })
}

export async function executeJournaledCuratorBackupRestore(
  backup: CuratorBackupFileV1,
  mode: BackupRestoreMode,
  {
    operationId: rawOperationId,
    expectedRecycleIds,
    now = Date.now(),
    withMutationLock,
    beforeApply
  }: JournaledBackupRestoreOptions
): Promise<BackupRestoreResult> {
  const operationId = normalizeBackupRestoreOperationId(rawOperationId)
  assertBackupRestoreMode(mode)

  return withBackupRestoreLock(async () => {
    const receipt = await getBackupRestoreReceipt(operationId)
    if (receipt) {
      return resolveBackupRestoreReceipt(receipt)
    }

    const activeJournal = await getActiveBackupRestoreJournal()
    if (activeJournal) {
      const recovery = await recoverBackupRestoreJournal(
        activeJournal,
        withMutationLock
      )
      if (!recovery.recovered) {
        throw new Error(
          `上一次备份恢复尚未完成回滚：${recovery.errors.join('；') || '未知错误'}。`
        )
      }
      if (activeJournal.operationId === operationId) {
        const recoveredReceipt = await getBackupRestoreReceipt(operationId)
        if (recoveredReceipt) {
          return resolveBackupRestoreReceipt(recoveredReceipt)
        }
      }
    }

    return runWithOptionalBackupRestoreMutationLock(
      mode,
      withMutationLock,
      async () => {
        if (mode !== 'safeFull') await beforeApply?.()
        return withLocalStorageTransaction(async (transaction) => {
        if (mode === 'safeFull') {
          await assertRecycleReplacementScope(expectedRecycleIds)
          await beforeApply?.(transaction)
        }
        const snapshot = await captureBackupRestoreSnapshot(backup, mode, transaction)
        const restoreFolderTitle = buildJournaledRestoreFolderTitle(operationId, now)
        let journal: BackupRestoreJournal = {
          backupId: BACKUP_RESTORE_JOURNAL_KEY,
          kind: 'restore-journal',
          schemaVersion: BACKUP_RESTORE_JOURNAL_SCHEMA_VERSION,
          operationId,
          mode,
          status: 'prepared',
          startedAt: now,
          updatedAt: now,
          restoreStorageKeys: snapshot.restoreStorageKeys,
          previousStorage: snapshot.previousStorage,
          previousTagIndex: snapshot.previousTagIndex,
          expectedTagIndex: null,
          expectedStorage: {},
          restoreFolderTitle,
          restoreFolderId: '',
          tagStateMayHaveChanged: false,
          storageStateMayHaveChanged: false,
          lastError: '',
          rollbackErrors: []
        }
        await putAutoBackup(journal)

        const updateJournal = async (
          patch: Partial<Omit<
            BackupRestoreJournal,
            'backupId' | 'kind' | 'schemaVersion' | 'operationId'
          >>
        ): Promise<void> => {
          journal = {
            ...journal,
            ...patch,
            updatedAt: Date.now()
          }
          await putAutoBackup(journal)
        }

        try {
          await updateJournal({ status: 'applying' })
          const result = await applyCuratorBackupRestore(
            backup,
            mode,
            transaction,
            snapshot,
            {
              restoreFolderTitle,
              async beforeTagChange(nextIndex) {
                await updateJournal({
                  tagStateMayHaveChanged: true,
                  expectedTagIndex: normalizeBookmarkTagIndex(nextIndex)
                })
              },
              async beforeStorageChange(payload) {
                await updateJournal({
                  storageStateMayHaveChanged: true,
                  expectedStorage: {
                    ...journal.expectedStorage,
                    ...payload
                  }
                })
              },
              async beforeBookmarkCopy() {
                if (journal.status !== 'copying-bookmarks') {
                  await updateJournal({ status: 'copying-bookmarks' })
                }
              },
              async restoreFolderCreated(folderId) {
                await updateJournal({ restoreFolderId: folderId })
              }
            }
          )
          await replaceActiveJournalWithReceipt({
            backupId: getBackupRestoreReceiptKey(operationId),
            kind: 'restore-receipt',
            schemaVersion: BACKUP_RESTORE_JOURNAL_SCHEMA_VERSION,
            operationId,
            mode,
            status: 'committed',
            completedAt: Date.now(),
            result
          })
          return result
        } catch (error) {
          journal = {
            ...journal,
            status: 'rolling-back',
            updatedAt: Date.now(),
            lastError: formatUnknownError(error),
            rollbackErrors: []
          }
          await putAutoBackup(journal).catch(() => {})
          const rollbackErrors = await rollbackBackupRestoreJournalUnderTransaction(
            journal,
            transaction
          )
          if (rollbackErrors.length) {
            journal = {
              ...journal,
              status: 'rollback-failed',
              updatedAt: Date.now(),
              rollbackErrors
            }
            await putAutoBackup(journal).catch(() => {})
            throw buildBackupRestoreFailure(error, rollbackErrors)
          }

          const failure = buildBackupRestoreFailure(error, [])
          await replaceActiveJournalWithReceipt({
            backupId: getBackupRestoreReceiptKey(operationId),
            kind: 'restore-receipt',
            schemaVersion: BACKUP_RESTORE_JOURNAL_SCHEMA_VERSION,
            operationId,
            mode,
            status: 'rolled-back',
            completedAt: Date.now(),
            error: failure.message
          })
          throw failure
        }
        })
      }
    )
  })
}

export function recoverInterruptedCuratorBackupRestore(
  { withMutationLock }: BackupRestoreRecoveryOptions = {}
):
  Promise<BackupRestoreRecoveryResult | null> {
  return withBackupRestoreLock(async () => {
    const journal = await getActiveBackupRestoreJournal()
    return journal
      ? recoverBackupRestoreJournal(journal, withMutationLock)
      : null
  })
}

async function captureBackupRestoreSnapshot(
  backup: CuratorBackupFileV1,
  mode: BackupRestoreMode,
  transaction: LocalStorageTransaction
): Promise<BackupRestoreSnapshot> {
  const restoreStorageKeys = getBackupRestoreStorageKeys(backup, mode)
  const [currentTree, previousTagIndex, previousStorage] = await Promise.all([
    mode === 'safeFull' ? getFreshBookmarkTree() : getBookmarkTree(),
    mode === 'tagsOnly' || mode === 'safeFull' || mode === 'bookmarksOnly'
      ? loadBookmarkTagIndex({ transaction })
      : Promise.resolve(null),
    restoreStorageKeys.length
      ? getLocalStorage(restoreStorageKeys, { requireSnapshot: mode === 'safeFull' })
      : Promise.resolve({})
  ])
  const currentData = extractBookmarkData(currentTree[0])
  return {
    currentTree,
    currentBookmarks: currentData.bookmarks,
    previousTagIndex,
    previousStorage,
    restoreStorageKeys
  }
}

async function applyCuratorBackupRestore(
  backup: CuratorBackupFileV1,
  mode: BackupRestoreMode,
  transaction: LocalStorageTransaction,
  snapshot: BackupRestoreSnapshot,
  hooks: BackupRestoreApplyHooks = {}
): Promise<BackupRestoreResult> {
  const result: BackupRestoreResult = {
    mode,
    restored: {
      tags: 0,
      newTabSections: 0,
      storageSections: 0,
      copiedBookmarks: 0
    },
    unmatchedTags: 0,
    skippedBookmarks: 0
  }

  let tagImportBookmarks = snapshot.currentBookmarks
  let copiedIds = new Map<string, string>()
  let tagImportRecords = Object.values(backup.storage.bookmarkTagIndex.records)
  if (mode === 'safeFull' || mode === 'bookmarksOnly') {
    const copyResult = await copyMissingBookmarksToRestoreFolder(
      backup,
      snapshot.currentBookmarks,
      {
        restoreFolderTitle: hooks.restoreFolderTitle,
        beforeCreate: hooks.beforeBookmarkCopy,
        onCreated: hooks.restoreFolderCreated
      }
    )
    result.restored.copiedBookmarks = copyResult.copied
    copiedIds = copyResult.bookmarkIds
    result.skippedBookmarks = copyResult.skipped
    if (copyResult.copied) {
      const restoredData = extractBookmarkData((await getBookmarkTree())[0])
      tagImportBookmarks = restoredData.bookmarks
      tagImportRecords = tagImportRecords.map((record) => {
        const restoredId = copyResult.bookmarkIds.get(record.bookmarkId)
        const restoredBookmark = restoredId ? restoredData.bookmarkMap.get(restoredId) : null
        if (!restoredBookmark || buildDuplicateKey(restoredBookmark.url) !== buildDuplicateKey(record.url)) {
          return record
        }
        return {
          ...record,
          bookmarkId: restoredBookmark.id,
          path: restoredBookmark.path || ''
        }
      })
    }
  }

  if (mode === 'tagsOnly' || mode === 'safeFull' || mode === 'bookmarksOnly') {
    const tagStrategy = backup.source === 'auto' ? 'restore' : 'merge'
    const restoreScope = tagStrategy === 'restore'
      ? buildAutoBackupTagRestoreScope(backup.chromeBookmarks?.tree, copiedIds, tagImportBookmarks)
      : undefined
    const previousTagIndex = snapshot.previousTagIndex ?? normalizeBookmarkTagIndex({})
    const tagImport = mergeBookmarkTagImport(previousTagIndex, {
      records: tagImportRecords
    }, tagImportBookmarks, {
      strategy: tagStrategy,
      ...(restoreScope ? { restoreScope } : {})
    })
    const tagUpdatedAt = Math.max(
      Date.now(),
      Number(previousTagIndex.updatedAt || 0) + 1,
      Number(tagImport.index.updatedAt || 0)
    )
    const tagTargetIndex = normalizeBookmarkTagIndex({
      ...tagImport.index,
      updatedAt: tagUpdatedAt
    })
    await hooks.beforeTagChange?.(tagTargetIndex)
    await saveBookmarkTagIndex(tagTargetIndex, {
      transaction,
      updatedAt: tagUpdatedAt
    })
    result.restored.tags = tagImport.added + tagImport.overwritten
    result.unmatchedTags = tagImport.unmatched
  }

  if (mode === 'newTabOnly' || mode === 'safeFull') {
    const references = buildBackupReferences(backup.chromeBookmarks.tree, snapshot.currentTree, copiedIds, buildDuplicateKey)
    const newTabPayload = buildNewTabStoragePayload(remapNewTabBackup(backup.storage.newTab, references))
    if (newTabPayload[STORAGE_KEYS.newTabCustomIcons]) {
      newTabPayload[STORAGE_KEYS.newTabCustomIcons] = await prepareCustomIconReferences(newTabPayload[STORAGE_KEYS.newTabCustomIcons])
    }
    if (Object.keys(newTabPayload).length) {
      await hooks.beforeStorageChange?.(newTabPayload)
      await setLocalStorage(newTabPayload, { transaction })
      if (Object.prototype.hasOwnProperty.call(newTabPayload, NEWTAB_BACKUP_FIELDS.privacyMode)) {
        writeNewtabPrivacyLocalMirror(Boolean(newTabPayload[NEWTAB_BACKUP_FIELDS.privacyMode]))
      }
      if (Object.prototype.hasOwnProperty.call(newTabPayload, NEWTAB_BACKUP_FIELDS.rssFeeds)) {
        const restoredFeeds = normalizeRssFeedsState(newTabPayload[NEWTAB_BACKUP_FIELDS.rssFeeds])
        const validFeedIds = new Set(restoredFeeds.feeds.map((feed) => feed.id))
        const storedCache = await getLocalStorage([RSS_CACHE_STORAGE_KEY])
        const existingCache = normalizeRssCacheState(storedCache[RSS_CACHE_STORAGE_KEY])
        const prunedEntries: typeof existingCache.entries = {}
        let cacheChanged = false
        for (const [feedId, entry] of Object.entries(existingCache.entries)) {
          if (validFeedIds.has(feedId)) {
            prunedEntries[feedId] = entry
          } else {
            cacheChanged = true
          }
        }
        if (cacheChanged) {
          await setLocalStorage(
            {
              [RSS_CACHE_STORAGE_KEY]: normalizeRssCacheState({
                version: 1,
                entries: prunedEntries
              })
            },
            { transaction }
          )
        }
      }
      result.restored.newTabSections = Object.keys(newTabPayload).length
    }
  }

  if (mode === 'safeFull') {
    const currentTree = await getBookmarkTree()
    const references = buildBackupReferences(backup.chromeBookmarks.tree, snapshot.currentTree, copiedIds, buildDuplicateKey)
    const collections = remapRecoveryCollections(backup.storage.recycleBin, backup.storage.ignoreRules, references, currentTree)
    const recycleBin = await Promise.all(collections.recycleBin.map(async value => {
      const entry = normalizeObject(value)
      if (!entry.customIcon) return value
      const icons = await prepareCustomIconReferences({ icon: entry.customIcon })
      return { ...entry, customIcon: icons.icon }
    }))
    const preferencesPayload = buildBackupPreferencesPayload(backup.storage.preferences)
    if (Object.prototype.hasOwnProperty.call(preferencesPayload, STORAGE_KEYS.recentTargetFolderIds)) {
      preferencesPayload[STORAGE_KEYS.recentTargetFolderIds] = remapRecentTargetFolderIds(
        preferencesPayload[STORAGE_KEYS.recentTargetFolderIds],
        references.folders
      )
    }
    const localPayload: Record<string, unknown> = {
      ...preferencesPayload,
      [STORAGE_KEYS.recycleBin]: recycleBin,
      [STORAGE_KEYS.ignoreRules]: collections.ignoreRules,
      [STORAGE_KEYS.redirectCache]: backup.storage.redirectCache,
      [STORAGE_KEYS.popupPreferences]: backup.storage.popupPreferences,
      [STORAGE_KEYS.aiRejectedSuggestions]: backup.storage.aiRejectedSuggestions
    }
    localPayload[STORAGE_KEYS.aiProviderSettings] = mergeRestoredAiProviderSettings(
      snapshot.previousStorage[STORAGE_KEYS.aiProviderSettings],
      backup.storage.aiProviderSettings
    )
    const storageSections = Object.keys(localPayload).length
    if (Object.hasOwn(snapshot.previousStorage, STORAGE_KEYS.dormantRecycleJournal)) {
      localPayload[STORAGE_KEYS.dormantRecycleJournal] = keepUnresolvedRecyclePreparations(snapshot.previousStorage, snapshot.currentBookmarks)
    }
    await hooks.beforeStorageChange?.(localPayload)
    await setLocalStorage(localPayload, { transaction })
    result.restored.storageSections = storageSections
  }

  return result
}

async function readAutoBackupSettlementLedger(): Promise<AutoBackupSettlementLedger> {
  if (typeof indexedDB !== 'undefined' && typeof indexedDB.databases === 'function') {
    let databases: IDBDatabaseInfo[] | null = null
    try {
      databases = await indexedDB.databases()
    } catch {
      databases = null
    }
    if (Array.isArray(databases) && !databases.some((entry) => entry?.name === AUTO_BACKUP_DB_NAME)) {
      return {}
    }
  }
  const record = await getAutoBackupRecord<{ intents?: unknown }>(AUTO_BACKUP_SETTLEMENT_LEDGER_KEY)
  return normalizeAutoBackupSettlementLedger(record?.intents)
}

async function updateAutoBackupSettlementLedger(
  updater: (current: AutoBackupSettlementLedger) => AutoBackupSettlementLedger
): Promise<void> {
  const db = await openAutoBackupDb()
  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false
      const fail = (err: unknown) => {
        if (settled) return
        settled = true
        reject(err)
      }
      const tx = db.transaction(AUTO_BACKUP_STORE, 'readwrite')
      const store = tx.objectStore(AUTO_BACKUP_STORE)
      const getReq = store.get(AUTO_BACKUP_SETTLEMENT_LEDGER_KEY)
      getReq.onerror = () => fail(getReq.error || new Error('读取自动恢复点结算账本失败。'))
      getReq.onsuccess = () => {
        try {
          const record = getReq.result as { intents?: unknown } | undefined
          const current = normalizeAutoBackupSettlementLedger(record?.intents)
          const next = normalizeAutoBackupSettlementLedger(updater(current))
          const isEmpty = Object.keys(next).length === 0
          if (isEmpty && !record) return
          const writeReq = isEmpty
            ? store.delete(AUTO_BACKUP_SETTLEMENT_LEDGER_KEY)
            : store.put({ backupId: AUTO_BACKUP_SETTLEMENT_LEDGER_KEY, kind: 'settlement-ledger', intents: next })
          writeReq.onerror = () => fail(writeReq.error || new Error('更新自动恢复点结算账本失败。'))
        } catch (err) {
          try { tx.abort() } catch { /* ignore abort failure */ }
          fail(err)
        }
      }
      tx.oncomplete = () => { if (!settled) { settled = true; resolve() } }
      tx.onerror = () => fail(tx.error || new Error('更新自动恢复点结算账本失败。'))
      tx.onabort = () => fail(tx.error || new Error('更新自动恢复点结算账本中断。'))
    })
  } finally {
    db.close()
  }
}

function createAutoBackupStoreAdapter() {
  return {
    async createPayload(createdAt: number) {
      const backup = await createCuratorBackupFile('auto', createdAt)
      return {
        payload: backup,
        sizeBytes: estimateJsonSizeBytes(backup),
        baseline: buildAutoBackupMutationBaseline(normalizeBookmarkTagIndex(backup.storage.bookmarkTagIndex), backup.chromeBookmarks.tree)
      }
    },
    putPayload: putAutoBackupPayload,
    deletePayload: deleteAutoBackup,
    readSettlementLedger: readAutoBackupSettlementLedger,
    updateSettlementLedger: updateAutoBackupSettlementLedger,
    async hasPostStageMutation(entry: AutoBackupIndexEntry) {
      const baseline = entry.mutationBaseline
      if (!baseline) return false
      const liveTags = await loadBookmarkTagIndexReadOnly()
      if (
        (Number(liveTags.updatedAt) || 0) !== baseline.tagUpdatedAt ||
        Object.keys(liveTags.records).length !== baseline.tagCount ||
        computeAutoBackupTagFingerprint(liveTags) !== baseline.tagFingerprint
      ) {
        return true
      }
      const liveTree = await getBookmarkTree()
      return countAutoBackupBookmarkUrls(liveTree) !== baseline.bookmarkUrlCount
    }
  }
}

export function listAutoBackupPoints(): Promise<AutoBackupIndexEntry[]> {
  return listAutoBackupPointsWithStore(createAutoBackupStoreAdapter())
}

export function reconcileAutoBackupSettlements(
  options: { strict?: boolean } = {}
): Promise<void> {
  return reconcileAutoBackupSettlementsWithStore(createAutoBackupStoreAdapter(), {
    strict: options.strict ?? true
  })
}

export function stageAutoBackupBeforeDangerousOperation(
  options: AutoBackupBeforeDangerousOperationOptions
): Promise<StagedAutoBackupHandle> {
  return stageAutoBackupWithStore(options, createAutoBackupStoreAdapter())
}

export function createAutoBackupBeforeDangerousOperation(
  options: AutoBackupBeforeDangerousOperationOptions,
  transaction?: LocalStorageTransaction
): Promise<AutoBackupHookResult> {
  return createAutoBackupWithStore(options, createAutoBackupStoreAdapter(), transaction)
}

function normalizeNewTabActivityForBackup(rawActivity: unknown): NewTabActivityRepositoryState {
  const source = normalizeObject(rawActivity)
  const rawRecords = normalizeObject(source.records)
  const records: NewTabActivityRepositoryState['records'] = {}

  for (const [bookmarkId, value] of Object.entries(rawRecords)) {
    const record = normalizeObject(value)
    const id = String(record.bookmarkId || bookmarkId || '').trim()
    const url = String(record.url || '').trim()
    const lastOpenedAt = Number(record.lastOpenedAt) || 0
    const openCount = Math.max(0, Math.min(Math.floor(Number(record.openCount) || 0), 9999))
    if (!id || !url || !lastOpenedAt || !openCount) {
      continue
    }
    records[id] = {
      bookmarkId: id,
      title: String(record.title || '').trim().slice(0, 160),
      url: url.slice(0, 2048),
      openCount,
      firstOpenedAt: Number(record.firstOpenedAt) || lastOpenedAt,
      lastOpenedAt
    }
  }

  return {
    pinnedIds: Array.isArray(source.pinnedIds)
      ? source.pinnedIds.flatMap(id => { const mappedResult = String(id || '').trim(); return mappedResult ? [mappedResult] : [] })
      : [],
    records
  }
}

async function getBackupStorageSnapshot(): Promise<Record<string, unknown>> {
  return getLocalStorage([
    STORAGE_KEYS.recycleBin,
    STORAGE_KEYS.dormantRecycleJournal,
    STORAGE_KEYS.ignoreRules,
    STORAGE_KEYS.redirectCache,
    ...Object.values(NEWTAB_BACKUP_FIELDS),
    ...Object.values(BACKUP_PREFERENCE_FIELDS),
    STORAGE_KEYS.popupPreferences,
    STORAGE_KEYS.aiRejectedSuggestions,
    STORAGE_KEYS.aiProviderSettings
  ], { requireSnapshot: true })
}

function getExtensionVersion(): string {
  try {
    return chrome.runtime.getManifest().version || ''
  } catch {
    return ''
  }
}

function redactAiProviderSettings(rawSettings: unknown): Record<string, unknown> & { apiKeyRedacted: true } {
  const source = normalizeObject(rawSettings)
  const { apiKey: _apiKey, api_key: _apiKeySnake, key: _key, token: _token, ...safeSettings } = source
  return {
    ...safeSettings,
    apiKeyRedacted: true
  }
}

function normalizeIgnoreRulesForBackup(rawRules: unknown): CuratorBackupFileV1['storage']['ignoreRules'] {
  const source = normalizeObject(rawRules)
  return {
    bookmarks: normalizeUnknownArray(source.bookmarks),
    domains: normalizeUnknownArray(source.domains),
    folders: normalizeUnknownArray(source.folders)
  }
}

function getBackupRestoreStorageKeys(
  backup: CuratorBackupFileV1,
  mode: BackupRestoreMode
): string[] {
  const keys = mode === 'newTabOnly' || mode === 'safeFull'
    ? Object.keys(buildNewTabStoragePayload(backup.storage.newTab))
    : []
  if (keys.includes(NEWTAB_BACKUP_FIELDS.rssFeeds)) {
    keys.push(RSS_CACHE_STORAGE_KEY)
  }
  if (mode === 'tagsOnly' || mode === 'safeFull' || mode === 'bookmarksOnly') {
    keys.push(STORAGE_KEYS.bookmarkTagIndex)
  }
  if (mode === 'safeFull') {
    keys.push(
      ...Object.keys(buildBackupPreferencesPayload(backup.storage.preferences)),
      STORAGE_KEYS.recycleBin,
      STORAGE_KEYS.dormantRecycleJournal,
      STORAGE_KEYS.ignoreRules,
      STORAGE_KEYS.redirectCache,
      STORAGE_KEYS.popupPreferences,
      STORAGE_KEYS.aiRejectedSuggestions,
      STORAGE_KEYS.aiProviderSettings
    )
  }
  return [...new Set(keys)]
}

async function restoreLocalStorageSnapshot(
  snapshot: Record<string, unknown>,
  keys: string[],
  transaction: LocalStorageTransaction
): Promise<void> {
  const payload: Record<string, unknown> = {}
  const missingKeys: string[] = []
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(snapshot, key)) {
      payload[key] = snapshot[key]
    } else {
      missingKeys.push(key)
    }
  }

  if (Object.keys(payload).length) {
    await setLocalStorage(payload, { transaction })
  }
  if (missingKeys.length) {
    await removeLocalStorage(missingKeys, { transaction })
  }
  if (keys.includes(NEWTAB_BACKUP_FIELDS.privacyMode)) {
    writeNewtabPrivacyLocalMirror(Boolean(payload[NEWTAB_BACKUP_FIELDS.privacyMode]))
  }
}

async function rollbackBackupRestoreSnapshot(
  snapshot: Pick<
    BackupRestoreSnapshot,
    'previousTagIndex' | 'previousStorage' | 'restoreStorageKeys'
  >,
  transaction: LocalStorageTransaction,
  {
    restoreFolderId,
    restoreFolderTitle,
    restoreTagState,
    restoreStorageState
  }: {
    restoreFolderId: string
    restoreFolderTitle: string
    restoreTagState: boolean
    restoreStorageState: boolean
  }
): Promise<string[]> {
  const rollbackErrors: string[] = []

  if (restoreFolderId || restoreFolderTitle) {
    try {
      await removeOwnedRestoreFolder(restoreFolderId, restoreFolderTitle)
    } catch (rollbackError) {
      rollbackErrors.push(formatBackupError('恢复文件夹', rollbackError))
    }
  }
  if (restoreTagState && snapshot.previousTagIndex) {
    try {
      await restoreBookmarkTagIndexSnapshot(snapshot.previousTagIndex, { transaction })
    } catch (rollbackError) {
      rollbackErrors.push(formatBackupError('标签数据', rollbackError))
    }
  }
  if (restoreStorageState) {
    try {
      await restoreLocalStorageSnapshot(
        snapshot.previousStorage,
        snapshot.restoreStorageKeys,
        transaction
      )
    } catch (rollbackError) {
      rollbackErrors.push(formatBackupError('本地配置', rollbackError))
    }
  }

  return rollbackErrors
}

async function rollbackBackupRestoreJournalUnderTransaction(
  journal: BackupRestoreJournal,
  transaction: LocalStorageTransaction
): Promise<string[]> {
  const verificationErrors: string[] = []
  let restoreTagState = false
  let restoreStorageKeys: string[] = []

  if (
    journal.tagStateMayHaveChanged &&
    journal.previousTagIndex &&
    journal.expectedTagIndex
  ) {
    try {
      const currentTagIndex = await loadBookmarkTagIndex({ transaction })
      restoreTagState = areBackupValuesEquivalent(
        currentTagIndex,
        journal.expectedTagIndex
      )
    } catch (error) {
      verificationErrors.push(formatBackupError('标签状态校验', error))
    }
  }

  const expectedStorageKeys = journal.storageStateMayHaveChanged
    ? Object.keys(journal.expectedStorage)
    : []
  if (expectedStorageKeys.length) {
    try {
      const currentStorage = await getLocalStorage(expectedStorageKeys)
      restoreStorageKeys = expectedStorageKeys.filter((storageKey) => {
        return Object.prototype.hasOwnProperty.call(currentStorage, storageKey) &&
          areBackupValuesEquivalent(
            currentStorage[storageKey],
            journal.expectedStorage[storageKey]
          )
      })
    } catch (error) {
      verificationErrors.push(formatBackupError('本地配置状态校验', error))
    }
  }

  if (verificationErrors.length) {
    return verificationErrors
  }

  return rollbackBackupRestoreSnapshot(
    {
      previousTagIndex: journal.previousTagIndex,
      previousStorage: journal.previousStorage,
      restoreStorageKeys
    },
    transaction,
    {
      restoreFolderId: journal.restoreFolderId,
      restoreFolderTitle: journal.restoreFolderTitle,
      restoreTagState,
      restoreStorageState: restoreStorageKeys.length > 0
    }
  )
}

async function recoverBackupRestoreJournal(
  journal: BackupRestoreJournal,
  withMutationLock?: BackupRestoreMutationLock
): Promise<BackupRestoreRecoveryResult> {
  return runWithOptionalBackupRestoreMutationLock(
    journal.mode,
    withMutationLock,
    () => withLocalStorageTransaction(async (transaction) => {
      let currentJournal: BackupRestoreJournal = {
        ...journal,
        status: 'rolling-back',
        updatedAt: Date.now(),
        rollbackErrors: []
      }
      await putAutoBackup(currentJournal).catch(() => {})

      const isLegacyJournal = currentJournal.schemaVersion === 1
      const rollbackErrors = isLegacyJournal
        ? await rollbackBackupRestoreSnapshot(
            {
              previousTagIndex: currentJournal.previousTagIndex,
              previousStorage: currentJournal.previousStorage,
              restoreStorageKeys: []
            },
            transaction,
            {
              restoreFolderId: currentJournal.restoreFolderId,
              restoreFolderTitle: currentJournal.restoreFolderTitle,
              restoreTagState: false,
              restoreStorageState: false
            }
          )
        : await rollbackBackupRestoreJournalUnderTransaction(
            currentJournal,
            transaction
          )
      if (rollbackErrors.length) {
        currentJournal = {
          ...currentJournal,
          status: 'rollback-failed',
          updatedAt: Date.now(),
          rollbackErrors
        }
        await putAutoBackup(currentJournal).catch(() => {})
        return {
          operationId: currentJournal.operationId,
          recovered: false,
          errors: rollbackErrors
        }
      }

      await replaceActiveJournalWithReceipt({
        backupId: getBackupRestoreReceiptKey(currentJournal.operationId),
        kind: 'restore-receipt',
        schemaVersion: BACKUP_RESTORE_JOURNAL_SCHEMA_VERSION,
        operationId: currentJournal.operationId,
        mode: currentJournal.mode,
        status: isLegacyJournal ? 'preserved' : 'rolled-back',
        completedAt: Date.now(),
        error: isLegacyJournal
          ? '检测到旧版恢复日志；无法安全确认哪些标签或设置由恢复写入，已保留当前数据并清理恢复专用文件夹。'
          : currentJournal.lastError || '上一次备份恢复中断，已自动回滚。'
      })
      return {
        operationId: currentJournal.operationId,
        recovered: true,
        errors: []
      }
    })
  )
}

async function removeOwnedRestoreFolder(
  restoreFolderId: string,
  restoreFolderTitle: string
): Promise<void> {
  const normalizedId = String(restoreFolderId || '').trim()
  const normalizedTitle = String(restoreFolderTitle || '').trim()
  const tree = await getBookmarkTree()
  if (normalizedId) {
    const existing = findBookmarkNodeById(tree[0], normalizedId)
    if (existing) {
      await removeBookmarkTree(normalizedId)
      return
    }
  }

  if (!normalizedTitle) {
    return
  }
  const bookmarkBar = findBookmarkNodeById(tree[0], BOOKMARKS_BAR_ID)
  const matchingFolderIds = (bookmarkBar?.children || [])
    .filter((node) => !node.url && String(node.title || '') === normalizedTitle)
    .map((node) => String(node.id || '').trim())
    .filter(Boolean)
  for (const folderId of matchingFolderIds) {
    await removeBookmarkTree(folderId)
  }
}

function findBookmarkNodeById(
  node: chrome.bookmarks.BookmarkTreeNode | undefined,
  bookmarkId: string
): chrome.bookmarks.BookmarkTreeNode | null {
  if (!node) {
    return null
  }
  if (String(node.id) === bookmarkId) {
    return node
  }
  for (const child of node.children || []) {
    const match = findBookmarkNodeById(child, bookmarkId)
    if (match) {
      return match
    }
  }
  return null
}

function buildBackupRestoreFailure(error: unknown, rollbackErrors: string[]): Error {
  const message = formatUnknownError(error) || '备份恢复失败。'
  if (rollbackErrors.length) {
    return new Error(`${message} 自动回滚未完全成功：${rollbackErrors.join('；')}。`)
  }
  return Object.assign(
    new Error(`${message} 已自动回滚本次恢复写入。`),
    { code: BACKUP_RESTORE_ROLLED_BACK_CODE }
  )
}

function areBackupValuesEquivalent(left: unknown, right: unknown): boolean {
  return JSON.stringify(normalizeBackupValueForComparison(left)) ===
    JSON.stringify(normalizeBackupValueForComparison(right))
}

function normalizeBackupValueForComparison(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeBackupValueForComparison)
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
        .map(([key, child]) => [key, normalizeBackupValueForComparison(child)])
    )
  }
  if (value === undefined) {
    return { __curatorUndefined: true }
  }
  return value
}

function formatBackupError(label: string, error: unknown): string {
  return `${label}${error instanceof Error ? `：${error.message}` : '恢复失败'}`
}

function formatUnknownError(error: unknown): string {
  return error instanceof Error ? error.message : String(error || '备份恢复失败。')
}

function normalizeBackupRestoreOperationId(value: unknown): string {
  const operationId = String(value || '').trim()
  if (
    !operationId ||
    operationId.length > 128 ||
    !/^[a-z0-9._:-]+$/i.test(operationId)
  ) {
    throw new Error('备份恢复操作 ID 无效。')
  }
  return operationId
}

function assertBackupRestoreMode(mode: unknown): asserts mode is BackupRestoreMode {
  if (mode !== 'tagsOnly' && mode !== 'newTabOnly' && mode !== 'safeFull' && mode !== 'bookmarksOnly') {
    throw new Error('备份恢复模式无效。')
  }
}

function buildJournaledRestoreFolderTitle(operationId: string, now: number): string {
  const date = new Date(Number.isFinite(now) ? now : Date.now()).toISOString().slice(0, 10)
  return `Curator Restore ${date} [${operationId}]`
}

function getBackupRestoreReceiptKey(operationId: string): string {
  return `${BACKUP_RESTORE_RECEIPT_PREFIX}${operationId}`
}

function resolveBackupRestoreReceipt(receipt: BackupRestoreReceipt): BackupRestoreResult {
  if (receipt.status === 'committed' && receipt.result) {
    return receipt.result
  }
  const fallbackMessage = receipt.status === 'preserved'
    ? '这次旧版备份恢复已终止；当前数据已保留，未重复执行。'
    : '这次备份恢复此前已回滚，未重复执行。'
  throw Object.assign(
    new Error(receipt.error || fallbackMessage),
    { code: BACKUP_RESTORE_ROLLED_BACK_CODE }
  )
}

function withBackupRestoreLock<T>(task: () => Promise<T>): Promise<T> {
  const lockManager = globalThis.navigator?.locks
  if (lockManager) {
    return lockManager.request(
      BACKUP_RESTORE_LOCK_NAME,
      { mode: 'exclusive' },
      task
    )
  }

  const queuedTask = fallbackBackupRestoreQueue
    .catch(() => {})
    .then(task)
  fallbackBackupRestoreQueue = queuedTask.then(() => undefined, () => undefined)
  return queuedTask
}

function runWithOptionalBackupRestoreMutationLock<T>(
  mode: BackupRestoreMode,
  withMutationLock: BackupRestoreMutationLock | undefined,
  task: () => Promise<T>
): Promise<T> {
  return (mode === 'safeFull' || mode === 'bookmarksOnly') && withMutationLock
    ? withMutationLock(task)
    : task()
}

async function copyMissingBookmarksToRestoreFolder(
  backup: CuratorBackupFileV1,
  currentBookmarks: Array<{ url: string; path?: string }>,
  {
    restoreFolderTitle = '',
    beforeCreate,
    onCreated
  }: {
    restoreFolderTitle?: string
    beforeCreate?: () => Promise<void> | void
    onCreated?: (folderId: string) => Promise<void> | void
  } = {}
): Promise<{ copied: number; skipped: number; bookmarkIds: Map<string, string> }> {
  const bookmarkIds = new Map<string, string>()
  const knownInstances = new Set(
    currentBookmarks.map((bookmark) => buildBookmarkInstanceKey(bookmark.url, bookmark.path || ''))
  )
  const rootChildren = backup.chromeBookmarks.tree.flatMap((node) => node.children || [])
  const missingCount = extractBackupBookmarkInstances(backup.chromeBookmarks.tree)
    .filter((instance) => !knownInstances.has(buildBookmarkInstanceKey(instance.url, instance.path)))
    .length

  if (!missingCount) {
    return { copied: 0, skipped: 0, bookmarkIds }
  }

  await beforeCreate?.()
  const restoreFolder = await createBookmark({
    parentId: BOOKMARKS_BAR_ID,
    title: restoreFolderTitle || `Curator Restore ${new Date().toISOString().slice(0, 10)}`
  })
  await onCreated?.(String(restoreFolder.id))
  const totals = await copyMissingNodesSequentially(
    rootChildren,
    String(restoreFolder.id),
    knownInstances,
    '',
    bookmarkIds
  )
  return { ...totals, bookmarkIds }
}

function copyMissingNodesSequentially(
  nodes: chrome.bookmarks.BookmarkTreeNode[],
  parentId: string,
  knownInstances: Set<string>,
  folderPath: string,
  bookmarkIds: Map<string, string>
): Promise<{ copied: number; skipped: number }> {
  return nodes.reduce<Promise<{ copied: number; skipped: number }>>((chain, node) => {
    return chain.then(async (totals) => {
      const result = await copyMissingNode(node, parentId, knownInstances, folderPath, bookmarkIds)
      return {
        copied: totals.copied + result.copied,
        skipped: totals.skipped + result.skipped
      }
    })
  }, Promise.resolve({ copied: 0, skipped: 0 }))
}

async function copyMissingNode(
  node: chrome.bookmarks.BookmarkTreeNode,
  parentId: string,
  knownInstances: Set<string>,
  folderPath: string,
  bookmarkIds: Map<string, string>
): Promise<{ copied: number; skipped: number }> {
  if (node.url) {
    const instanceKey = buildBookmarkInstanceKey(node.url, folderPath)
    if (knownInstances.has(instanceKey)) {
      return { copied: 0, skipped: 1 }
    }
    const bookmark = await createBookmark({
      parentId,
      title: node.title || node.url,
      url: node.url
    })
    bookmarkIds.set(String(node.id), String(bookmark.id))
    knownInstances.add(instanceKey)
    return { copied: 1, skipped: 0 }
  }

  const children = node.children || []
  const nextFolderPath = buildChildFolderPath(folderPath, node.title)
  if (!children.some((child) => nodeHasMissingBookmark(child, knownInstances, nextFolderPath))) {
    return { copied: 0, skipped: children.length }
  }

  let folder: chrome.bookmarks.BookmarkTreeNode | null = null
  folder = await createBookmark({
    parentId,
    title: node.title || '未命名文件夹'
  })
  bookmarkIds.set(String(node.id), String(folder.id))
  return copyMissingNodesSequentially(children, String(folder.id), knownInstances, nextFolderPath, bookmarkIds)
}

function nodeHasMissingBookmark(
  node: chrome.bookmarks.BookmarkTreeNode,
  knownInstances: Set<string>,
  folderPath: string
): boolean {
  if (node.url) {
    return !knownInstances.has(buildBookmarkInstanceKey(node.url, folderPath))
  }
  const nextFolderPath = buildChildFolderPath(folderPath, node.title)
  return (node.children || []).some((child) => nodeHasMissingBookmark(child, knownInstances, nextFolderPath))
}

function extractBackupBookmarkNodes(tree: chrome.bookmarks.BookmarkTreeNode[]): chrome.bookmarks.BookmarkTreeNode[] {
  const output: chrome.bookmarks.BookmarkTreeNode[] = []
  const visit = (node: chrome.bookmarks.BookmarkTreeNode) => {
    output.push(node)
    for (const child of node.children || []) {
      visit(child)
    }
  }
  tree.forEach(visit)
  return output
}

function buildAutoBackupTagRestoreScope(
  tree: chrome.bookmarks.BookmarkTreeNode[] | undefined,
  copiedIds: Map<string, string>,
  fallbackBookmarks: Array<{ id?: unknown; url?: unknown }>
): BookmarkTagRestoreScope {
  const bookmarkIds = new Set<string>()
  const duplicateKeys = new Set<string>()
  const backupBookmarks = Array.isArray(tree)
    ? extractBackupBookmarkNodes(tree).filter((node) => typeof node.url === 'string' && node.url.trim().length > 0)
    : []

  if (backupBookmarks.length > 0) {
    for (const node of backupBookmarks) {
      const nodeId = String(node.id || '').trim()
      if (nodeId) {
        bookmarkIds.add(nodeId)
        const copiedId = copiedIds.get(nodeId)
        if (copiedId) {
          bookmarkIds.add(copiedId)
        }
      }
      const duplicateKey = buildDuplicateKey(node.url)
      if (duplicateKey) {
        duplicateKeys.add(duplicateKey)
      }
    }
    return { bookmarkIds, duplicateKeys }
  }

  for (const bookmark of fallbackBookmarks) {
    const bookmarkId = String(bookmark.id || '').trim()
    if (bookmarkId) {
      bookmarkIds.add(bookmarkId)
    }
    const duplicateKey = buildDuplicateKey(bookmark.url)
    if (duplicateKey) {
      duplicateKeys.add(duplicateKey)
    }
  }
  return { bookmarkIds, duplicateKeys }
}

function extractBackupBookmarkInstances(tree: chrome.bookmarks.BookmarkTreeNode[]): Array<{ id: string; title: string; url: string; path: string }> {
  const output: Array<{ id: string; title: string; url: string; path: string }> = []
  const visit = (node: chrome.bookmarks.BookmarkTreeNode, folderPath = '') => {
    if (node.url) {
      output.push({
        id: String(node.id),
        title: node.title || node.url,
        url: node.url,
        path: folderPath
      })
      return
    }
    const nextFolderPath = buildChildFolderPath(folderPath, node.title)
    for (const child of node.children || []) {
      visit(child, nextFolderPath)
    }
  }
  for (const root of tree) {
    for (const child of root.children || []) {
      visit(child, '')
    }
  }
  return output
}

function countBookmarkNodes(tree: chrome.bookmarks.BookmarkTreeNode[]): number {
  return extractBackupBookmarkNodes(tree).length
}

function countIgnoreRules(rules: CuratorBackupFileV1['storage']['ignoreRules']): number {
  return rules.bookmarks.length + rules.domains.length + rules.folders.length
}

function countWorkspaceEntries(newTab: Record<string, unknown>): number {
  const spacesRecord = normalizeObject(newTab.spaces)
  const spacesList = normalizeUnknownArray(spacesRecord.spaces)
  if (spacesList.length) {
    return spacesList.length
  }
  const workspaceRecord = normalizeObject(newTab.workspaceSettings)
  const workspaces = normalizeUnknownArray(workspaceRecord.workspaces)
  return workspaces.filter((entry) => normalizeUnknownArray(normalizeObject(entry).pinnedIds).length > 0).length
}

function countRedirectEntries(cache: unknown): number {
  const source = normalizeObject(cache)
  return Array.isArray(source.results) ? source.results.length : 0
}

function hasApiKeyLikeField(value: unknown): boolean {
  if (!value || typeof value !== 'object') {
    return false
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasApiKeyLikeField(item))
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const normalizedKey = key.toLowerCase()
    if (normalizedKey === 'apikey' || normalizedKey === 'api_key') {
      return true
    }
    if (hasApiKeyLikeField(child)) {
      return true
    }
  }
  return false
}

function normalizeObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function normalizeUnknownArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function estimateJsonSizeBytes(value: unknown): number {
  const json = JSON.stringify(value)
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(json).length
  }
  return json.length
}

function mergeRestoredAiProviderSettings(currentSettings: unknown, backupSettings: unknown): Record<string, unknown> {
  const current = normalizeObject(currentSettings)
  const safeBackupSettings = redactAiProviderSettings(backupSettings)
  const { apiKeyRedacted: _apiKeyRedacted, ...backupSafeFields } = safeBackupSettings
  return {
    ...current,
    ...backupSafeFields
  }
}

function buildChildFolderPath(parentPath: string, title: unknown): string {
  const segment = String(title || '').trim()
  if (!segment) {
    return parentPath
  }
  return parentPath ? `${parentPath} / ${segment}` : segment
}

function buildBookmarkInstanceKey(url: string, path: string): string {
  return `${buildDuplicateKey(url)}\n${normalizePathKey(path)}`
}

function normalizePathKey(path: string): string {
  return String(path || '').replace(/\s*\/\s*/g, ' / ').replace(/\s+/g, ' ').trim()
}

function openAutoBackupDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(AUTO_BACKUP_DB_NAME, AUTO_BACKUP_DB_VERSION)
    request.addEventListener('upgradeneeded', () => {
      const db = request.result
      if (!db.objectStoreNames.contains(AUTO_BACKUP_STORE)) {
        db.createObjectStore(AUTO_BACKUP_STORE, { keyPath: 'backupId' })
      }
      if (!db.objectStoreNames.contains(CONTENT_FULL_TEXT_STORE)) {
        db.createObjectStore(CONTENT_FULL_TEXT_STORE, { keyPath: 'snapshotId' })
      }
    })
    request.addEventListener('success', () => resolve(request.result))
    request.addEventListener('error', () => reject(request.error || new Error('无法打开自动备份数据库。')))
  })
}

interface StoredAutoBackupPayloadRecord extends Omit<AutoBackupPayloadRecord, 'payload'> {
  payload?: unknown
  payloadEncoding?: 'gzip'
  compressedPayload?: Uint8Array
  rawSizeBytes?: number
  compressedSizeBytes?: number
  protectedIconReferences?: string[]
}

async function encodeAutoBackupPayloadRecord(
  record: AutoBackupPayloadRecord
): Promise<StoredAutoBackupPayloadRecord> {
  const protectedIconRefs = new Set<string>()
  collectCustomIconReferences(record.payload, protectedIconRefs)
  const protectedIconReferences = Array.from(protectedIconRefs)
  const compressed = await compressJsonGzip(record.payload)
  if (compressed) {
    const { payload: _omittedPayload, ...envelope } = record
    return {
      ...envelope,
      payloadEncoding: 'gzip',
      compressedPayload: compressed.compressed,
      rawSizeBytes: compressed.rawBytes,
      compressedSizeBytes: compressed.compressed.byteLength,
      protectedIconReferences
    }
  }
  return {
    ...record,
    protectedIconReferences
  }
}

async function decodeAutoBackupPayload(
  record: { payload?: unknown; payloadEncoding?: string; compressedPayload?: unknown }
): Promise<unknown> {
  if (record.payloadEncoding === 'gzip' && record.compressedPayload instanceof Uint8Array) {
    return await decompressJsonGzip(record.compressedPayload)
  }
  return record.payload
}

async function putAutoBackupPayload(record: AutoBackupPayloadRecord): Promise<void> {
  // Compress outside the IndexedDB transaction so async streams never auto-commit it.
  const encoded = await encodeAutoBackupPayloadRecord(record)
  await putAutoBackup(encoded)
}

async function putAutoBackup(record: object): Promise<void> {
  const db = await openAutoBackupDb()
  try {
    await runAutoBackupStoreRequest(db, 'readwrite', (store) => store.put(record))
  } finally {
    db.close()
  }
}

async function deleteAutoBackup(backupId: string): Promise<void> {
  const db = await openAutoBackupDb()
  try {
    await runAutoBackupStoreRequest(db, 'readwrite', (store) => store.delete(backupId))
  } finally {
    db.close()
  }
}

// Expose only image references, never journal payloads or private settings.
export async function loadBackupProtectedIconReferences(): Promise<Set<string>> {
  const db = await openAutoBackupDb()
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(AUTO_BACKUP_STORE, 'readonly')
      const cursor = tx.objectStore(AUTO_BACKUP_STORE).openCursor()
      const references = new Set<string>()
      cursor.onsuccess = () => {
        if (!cursor.result) return
        const value = cursor.result.value as { protectedIconReferences?: unknown } | undefined
        if (Array.isArray(value?.protectedIconReferences)) {
          for (const entry of value.protectedIconReferences) {
            if (typeof entry === 'string' && entry) {
              references.add(entry)
            }
          }
        } else {
          collectCustomIconReferences(value, references)
        }
        cursor.result.continue()
      }
      tx.oncomplete = () => resolve(references)
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('恢复数据读取失败，未清理图片。'))
    })
  } finally { db.close() }
}

export async function getAutoBackupStorageUsage(): Promise<{ count: number; bytes: number; rawBytes: number }> {
  const db = await openAutoBackupDb()
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(AUTO_BACKUP_STORE, 'readonly')
      const cursor = tx.objectStore(AUTO_BACKUP_STORE).openCursor()
      const usage = { count: 0, bytes: 0, rawBytes: 0 }
      cursor.onsuccess = () => {
        if (!cursor.result) return
        const key = String(cursor.result.key || '')
        if (
          key !== BACKUP_RESTORE_JOURNAL_KEY &&
          key !== AUTO_BACKUP_SETTLEMENT_LEDGER_KEY &&
          !key.startsWith(BACKUP_RESTORE_RECEIPT_PREFIX)
        ) {
          const value = cursor.result.value as StoredAutoBackupPayloadRecord | undefined
          usage.count += 1
          if (value?.payloadEncoding === 'gzip' && value.compressedPayload instanceof Uint8Array) {
            const compressedBytes = typeof value.compressedSizeBytes === 'number'
              ? value.compressedSizeBytes
              : value.compressedPayload.byteLength
            const rawBytes = typeof value.rawSizeBytes === 'number' && value.rawSizeBytes > 0
              ? value.rawSizeBytes
              : compressedBytes
            usage.bytes += compressedBytes
            usage.rawBytes += rawBytes
          } else {
            const rawBytes = estimateJsonSizeBytes(value?.payload ?? value)
            usage.bytes += rawBytes
            usage.rawBytes += rawBytes
          }
        }
        cursor.result.continue()
      }
      tx.oncomplete = () => resolve(usage)
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('自动备份用量读取失败。'))
    })
  } finally {
    db.close()
  }
}

export async function compactStoredAutoBackups(): Promise<{ compacted: number; reclaimedBytes: number }> {
  const db = await openAutoBackupDb()
  const candidates: AutoBackupPayloadRecord[] = []
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(AUTO_BACKUP_STORE, 'readonly')
      const cursor = tx.objectStore(AUTO_BACKUP_STORE).openCursor()
      cursor.onsuccess = () => {
        if (!cursor.result) return
        const key = String(cursor.result.key || '')
        const value = cursor.result.value as StoredAutoBackupPayloadRecord | undefined
        if (
          value &&
          key !== BACKUP_RESTORE_JOURNAL_KEY &&
          key !== AUTO_BACKUP_SETTLEMENT_LEDGER_KEY &&
          !key.startsWith(BACKUP_RESTORE_RECEIPT_PREFIX) &&
          value.payloadEncoding !== 'gzip' &&
          value.payload !== undefined
        ) {
          candidates.push(value as AutoBackupPayloadRecord)
        }
        cursor.result.continue()
      }
      tx.oncomplete = () => resolve()
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('自动备份压缩扫描失败。'))
    })
  } finally {
    db.close()
  }

  let compacted = 0
  let reclaimedBytes = 0
  const replacements: StoredAutoBackupPayloadRecord[] = []
  for (const candidate of candidates) {
    const encoded = await encodeAutoBackupPayloadRecord(candidate)
    if (
      encoded.payloadEncoding === 'gzip' &&
      typeof encoded.rawSizeBytes === 'number' &&
      typeof encoded.compressedSizeBytes === 'number'
    ) {
      replacements.push(encoded)
      compacted += 1
      reclaimedBytes += Math.max(0, encoded.rawSizeBytes - encoded.compressedSizeBytes)
    }
  }

  if (replacements.length) {
    const writeDb = await openAutoBackupDb()
    try {
      await runAutoBackupStoreRequest(writeDb, 'readwrite', (store) => {
        let lastReq: IDBRequest | null = null
        for (const record of replacements) {
          lastReq = store.put(record)
        }
        return lastReq!
      })
    } finally {
      writeDb.close()
    }
  }

  return { compacted, reclaimedBytes }
}

export async function readAutoBackupPoint(backupId: string): Promise<{ point: AutoBackupIndexEntry; backup: CuratorBackupFileV1 }> {
  // This store also contains recovery journals with private pre-restore state.
  // Only indexed automatic snapshots may be exposed to the preview/export UI.
  const point = (await listAutoBackupPoints()).find((entry) => entry.backupId === backupId)
  if (!point) throw new Error('这个恢复点已过期或不存在，请刷新列表。')
  const record = await getAutoBackupRecord<{
    kind?: string
    payload?: unknown
    payloadEncoding?: string
    compressedPayload?: unknown
  }>(backupId)
  if (!record || record.kind !== point.kind) throw new Error('恢复点内容不可用，请选择其他恢复点。')
  let rawPayload: unknown
  try {
    rawPayload = await decodeAutoBackupPayload(record)
  } catch {
    throw new Error('恢复点内容不可用，请选择其他恢复点。')
  }
  if (!rawPayload) throw new Error('恢复点内容不可用，请选择其他恢复点。')
  const backup = parseCuratorBackupFile(rawPayload)
  if (backup.source !== 'auto') throw new Error('恢复点格式无效。')
  return { point, backup }
}

async function getAutoBackupRecord<T>(backupId: string): Promise<T | null> {
  const db = await openAutoBackupDb()
  try {
    return await runAutoBackupStoreValueRequest<T | undefined>(
      db,
      (store) => store.get(backupId)
    ).then((record) => record || null)
  } finally {
    db.close()
  }
}

async function getActiveBackupRestoreJournal(): Promise<BackupRestoreJournal | null> {
  const rawJournal = await getAutoBackupRecord<unknown>(BACKUP_RESTORE_JOURNAL_KEY)
  if (!rawJournal) {
    return null
  }
  return normalizeBackupRestoreJournal(rawJournal)
}

async function getBackupRestoreReceipt(
  operationId: string
): Promise<BackupRestoreReceipt | null> {
  const rawReceipt = await getAutoBackupRecord<unknown>(
    getBackupRestoreReceiptKey(operationId)
  )
  if (!rawReceipt) {
    return null
  }
  return normalizeBackupRestoreReceipt(rawReceipt)
}

const MAX_RESTORE_RECEIPTS = 10

async function replaceActiveJournalWithReceipt(
  receipt: BackupRestoreReceipt
): Promise<void> {
  const db = await openAutoBackupDb()
  try {
    await runAutoBackupStoreRequest(db, 'readwrite', (store) => {
      store.delete(BACKUP_RESTORE_JOURNAL_KEY)
      return store.put(receipt)
    })
    // Prune older restore receipts so the autoBackups store stays bounded.
    const receiptRows = await new Promise<Array<{ backupId: string; timestamp: number }>>((resolve, reject) => {
      const tx = db.transaction(AUTO_BACKUP_STORE, 'readonly')
      const cursor = tx.objectStore(AUTO_BACKUP_STORE).openCursor()
      const rows: Array<{ backupId: string; timestamp: number }> = []
      cursor.onsuccess = () => {
        if (!cursor.result) return
        const key = String(cursor.result.key || '')
        if (key.startsWith(BACKUP_RESTORE_RECEIPT_PREFIX)) {
          const value = cursor.result.value as { completedAt?: number; updatedAt?: number; createdAt?: number } | undefined
          const timestamp = Number(value?.completedAt ?? value?.updatedAt ?? value?.createdAt ?? 0) || 0
          rows.push({ backupId: key, timestamp })
        }
        cursor.result.continue()
      }
      tx.addEventListener('complete', () => resolve(rows))
      tx.addEventListener('error', () => reject(tx.error || new Error('自动备份读取失败。')))
      tx.addEventListener('abort', () => reject(tx.error || new Error('自动备份读取中断。')))
    })
    if (receiptRows.length > MAX_RESTORE_RECEIPTS) {
      receiptRows.sort((left, right) => right.timestamp - left.timestamp)
      const toDelete = receiptRows
        .slice(MAX_RESTORE_RECEIPTS)
        .map((row) => row.backupId)
        .filter((id) => id !== receipt.backupId)
      if (toDelete.length) {
        await runAutoBackupStoreRequest(db, 'readwrite', (store) => {
          let lastReq: IDBRequest | null = null
          for (const id of toDelete) {
            lastReq = store.delete(id)
          }
          return lastReq!
        })
      }
    }
  } finally {
    db.close()
  }
}

function runAutoBackupStoreRequest(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  createRequest: (store: IDBObjectStore) => IDBRequest
): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(AUTO_BACKUP_STORE, mode)
    const store = transaction.objectStore(AUTO_BACKUP_STORE)
    createRequest(store)
    transaction.addEventListener('complete', () => resolve())
    transaction.addEventListener('error', () => reject(transaction.error || new Error('自动备份存储失败。')))
    transaction.addEventListener('abort', () => reject(transaction.error || new Error('自动备份存储中断。')))
  })
}

function runAutoBackupStoreValueRequest<T>(
  db: IDBDatabase,
  createRequest: (store: IDBObjectStore) => IDBRequest
): Promise<T> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(AUTO_BACKUP_STORE, 'readonly')
    const store = transaction.objectStore(AUTO_BACKUP_STORE)
    let request: IDBRequest
    try {
      request = createRequest(store)
    } catch (error) {
      reject(error)
      return
    }
    transaction.addEventListener('complete', () => resolve(request.result as T))
    transaction.addEventListener('error', () => {
      reject(transaction.error || new Error('自动备份读取失败。'))
    })
    transaction.addEventListener('abort', () => {
      reject(transaction.error || new Error('自动备份读取中断。'))
    })
  })
}

function normalizeBackupRestoreJournal(value: unknown): BackupRestoreJournal {
  const source = normalizeObject(value)
  const operationId = normalizeBackupRestoreOperationId(source.operationId)
  assertBackupRestoreMode(source.mode)
  const schemaVersion = source.schemaVersion === 1 || source.schemaVersion === 2
    ? source.schemaVersion
    : null
  const validStatuses = new Set<BackupRestoreJournalStatus>([
    'prepared',
    'applying',
    'copying-bookmarks',
    'rolling-back',
    'rollback-failed'
  ])
  if (
    source.backupId !== BACKUP_RESTORE_JOURNAL_KEY ||
    source.kind !== 'restore-journal' ||
    !schemaVersion ||
    !validStatuses.has(source.status as BackupRestoreJournalStatus)
  ) {
    throw new Error('备份恢复日志损坏，已停止自动恢复。')
  }

  return {
    backupId: BACKUP_RESTORE_JOURNAL_KEY,
    kind: 'restore-journal',
    schemaVersion,
    operationId,
    mode: source.mode,
    status: source.status as BackupRestoreJournalStatus,
    startedAt: Number(source.startedAt) || 0,
    updatedAt: Number(source.updatedAt) || 0,
    restoreStorageKeys: Array.isArray(source.restoreStorageKeys)
      ? source.restoreStorageKeys.map((key) => String(key || '').trim()).filter(Boolean)
      : [],
    previousStorage: normalizeObject(source.previousStorage),
    previousTagIndex: source.previousTagIndex
      ? normalizeBookmarkTagIndex(source.previousTagIndex)
      : null,
    expectedTagIndex: schemaVersion === BACKUP_RESTORE_JOURNAL_SCHEMA_VERSION &&
      source.expectedTagIndex
      ? normalizeBookmarkTagIndex(source.expectedTagIndex)
      : null,
    expectedStorage: schemaVersion === BACKUP_RESTORE_JOURNAL_SCHEMA_VERSION
      ? normalizeObject(source.expectedStorage)
      : {},
    restoreFolderTitle: String(source.restoreFolderTitle || ''),
    restoreFolderId: String(source.restoreFolderId || ''),
    tagStateMayHaveChanged: Boolean(source.tagStateMayHaveChanged),
    storageStateMayHaveChanged: Boolean(source.storageStateMayHaveChanged),
    lastError: String(source.lastError || ''),
    rollbackErrors: Array.isArray(source.rollbackErrors)
      ? source.rollbackErrors.map((error) => String(error || '')).filter(Boolean)
      : []
  }
}

function normalizeBackupRestoreReceipt(value: unknown): BackupRestoreReceipt {
  const source = normalizeObject(value)
  const operationId = normalizeBackupRestoreOperationId(source.operationId)
  assertBackupRestoreMode(source.mode)
  const schemaVersion = source.schemaVersion === 1 || source.schemaVersion === 2
    ? source.schemaVersion
    : null
  const status = source.status === 'committed' ||
    source.status === 'rolled-back' ||
    (
      source.status === 'preserved' &&
      schemaVersion === BACKUP_RESTORE_JOURNAL_SCHEMA_VERSION
    )
    ? source.status
    : null
  if (
    source.backupId !== getBackupRestoreReceiptKey(operationId) ||
    source.kind !== 'restore-receipt' ||
    !schemaVersion ||
    !status
  ) {
    throw new Error('备份恢复回执损坏，已停止重复执行。')
  }

  return {
    backupId: getBackupRestoreReceiptKey(operationId),
    kind: 'restore-receipt',
    schemaVersion,
    operationId,
    mode: source.mode,
    status,
    completedAt: Number(source.completedAt) || 0,
    result: source.result as BackupRestoreResult | undefined,
    error: typeof source.error === 'string' ? source.error : undefined
  }
}
