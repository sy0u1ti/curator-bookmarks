import {
  createBookmark,
  getFreshBookmarkTree,
  removeBookmark
} from '../shared/bookmarks-api.js'
import { withSuppressedAutoBookmarkMutations } from '../shared/auto-mutation-suppression.js'
import { buildDuplicateKey } from '../shared/text.js'
import {
  backfillMissingBookmarkMetadata,
  normalizeBookmarkNotes,
  normalizeBookmarkTags,
  previewMissingBookmarkMetadataBackfill,
  type BookmarkMetadataBackfillEntry,
  type BookmarkTagIndex
} from '../shared/bookmark-tags.js'
import { classifyBookmarkTagErrorReason } from '../shared/repositories/tag-repository.js'
import {
  reconcileAutoBackupSettlements,
  stageAutoBackupBeforeDangerousOperation,
  type StagedAutoBackupHandle
} from '../shared/backup.js'
import {
  EXTERNAL_IMPORT_FORMAT_LABELS,
  parseExternalBookmarksFile,
  type ExternalBookmarkImportFormat,
  type ExternalBookmarkImportItem
} from '../shared/bookmark-external-import.js'
import {
  ExternalImportTreeLoadError,
  T10B_IMPORT_PREVIEW_READ_FILE_FAILED,
  T10B_IMPORT_PREVIEW_RECOVERY_POINT_UNCONFIRMED,
  T10B_IMPORT_PREVIEW_TARGET_INVALID,
  T10B_IMPORT_PREVIEW_TARGET_INVALID_DISCARD_UNCONFIRMED,
  T10B_IMPORT_PREVIEW_WRITE_FAILED,
  buildExternalImportTargetFolderOptions,
  describeExternalImportLockFailure,
  formatExternalImportFolderTitle,
  formatExternalImportPartialWriteFailed,
  formatExternalImportTargetDisplay,
  withExternalBookmarkImportExclusiveLock,
  type ExternalImportTargetFolderOption
} from './external-import-preview-helpers.js'

export * from './external-import-preview-helpers.js'

export interface ExternalBookmarkImportPreview {
  fileName: string
  format: ExternalBookmarkImportFormat
  formatLabel: string
  totalCount: number
  newCount: number
  duplicateCount: number
  existingDuplicateCount: number
  fileDuplicateCount: number
  invalidCount: number
  withTagsCount: number
  withNotesCount: number
  folderPaths: string[]
  sampleItems: ExternalBookmarkImportItem[]
}

export async function previewExternalBookmarkFileImport(
  rawText: string,
  fileName: string,
  deps: Pick<ExternalBookmarkImportDeps, 'getBookmarkTree'> = {}
): Promise<ExternalBookmarkImportPreview> {
  const parsed = parseExternalBookmarksFile(rawText, fileName)
  const readTree = deps.getBookmarkTree ?? getFreshBookmarkTree
  let liveTree: chrome.bookmarks.BookmarkTreeNode[]
  try {
    liveTree = await readTree()
  } catch (error) {
    throw new ExternalImportTreeLoadError(error)
  }
  const existingMap = collectExistingBookmarksByUrlKey(liveTree)

  const seenImportKeys = new Set<string>()
  let newCount = 0
  let existingDuplicateCount = 0
  let fileDuplicateCount = 0
  let withTagsCount = 0
  let withNotesCount = 0
  const folderSet = new Set<string>()

  for (const item of parsed.items) {
    if (item.tags.length > 0) withTagsCount += 1
    if (item.notes.trim()) withNotesCount += 1
    if (item.folderPath.length > 0) {
      folderSet.add(item.folderPath.join(' / '))
    }
    const key = buildDuplicateKey(item.url)
    if (!key) continue
    if (seenImportKeys.has(key)) {
      fileDuplicateCount += 1
    } else if (existingMap.has(key)) {
      seenImportKeys.add(key)
      existingDuplicateCount += 1
    } else {
      seenImportKeys.add(key)
      newCount += 1
    }
  }

  return {
    fileName,
    format: parsed.format,
    formatLabel: EXTERNAL_IMPORT_FORMAT_LABELS[parsed.format] || parsed.format,
    totalCount: parsed.items.length,
    newCount,
    duplicateCount: existingDuplicateCount + fileDuplicateCount,
    existingDuplicateCount,
    fileDuplicateCount,
    invalidCount: parsed.skippedCount,
    withTagsCount,
    withNotesCount,
    folderPaths: Array.from(folderSet).slice(0, 12),
    sampleItems: parsed.items.slice(0, 8)
  }
}

interface ExistingImportBookmarkMatch {
  id: string
  url: string
  title: string
  path: string
}

export interface ExternalBookmarkImportDeps {
  getBookmarkTree?: typeof getFreshBookmarkTree
  createBookmark?: typeof createBookmark
  removeBookmark?: typeof removeBookmark
  withSuppressedAutoBookmarkMutations?: typeof withSuppressedAutoBookmarkMutations
  previewMissingBookmarkMetadataBackfill?: typeof previewMissingBookmarkMetadataBackfill
  backfillMissingBookmarkMetadata?: typeof backfillMissingBookmarkMetadata
  stageAutoBackupBeforeDangerousOperation?: typeof stageAutoBackupBeforeDangerousOperation
  reconcileAutoBackupSettlements?: () => Promise<void>
  now?: () => number
}

export type ExternalImportErrorCode =
  | 'file-empty'
  | 'file-invalid-only'
  | 'file-too-large'
  | 'file-read-failed'
  | 'target-invalid'
  | 'busy-conflict'
  | 'lock-unavailable'
  | 'write-failed'
  | 'partial-write-failed'
  | 'recovery-commit-failed'
  | 'recovery-discard-failed'

type ExternalImportRecoveryPointState = 'none' | 'saved' | 'unconfirmed'

export interface ExternalBookmarkImportRunInput {
  rawText: string
  fileName: string
  targetParentId?: string
  previewTimestampMs?: number
  exclusiveLock?: boolean
  onProgress?: (status: string) => void
  onTagIndexUpdated?: (index: BookmarkTagIndex) => void
  onRefreshCatalog?: () => Promise<void>
  deps?: ExternalBookmarkImportDeps
}

export interface ExternalBookmarkImportRunResult {
  status: string
  userFacingStatus: string
  statusTone: 'neutral' | 'success' | 'error'
  errorCode?: ExternalImportErrorCode
  recoveryPointState: ExternalImportRecoveryPointState
  importedCount: number
  persistedMetadataCount: number
  backfilledMetadataCount: number
  duplicateSkippedCount: number
  invalidSkippedCount: number
  failedEmptyFolderLabels: string[]
  latestTagIndex?: BookmarkTagIndex
}

interface CreatedImportFolder {
  id: string
  label: string
}

function collectExistingBookmarksByUrlKey(
  nodes: readonly chrome.bookmarks.BookmarkTreeNode[]
): Map<string, ExistingImportBookmarkMatch[]> {
  const bookmarksByUrlKey = new Map<string, ExistingImportBookmarkMatch[]>()
  const visit = (currentNode: chrome.bookmarks.BookmarkTreeNode, folderPath: string[]) => {
    if (typeof currentNode.url === 'string' && currentNode.url.trim()) {
      const duplicateKey = buildDuplicateKey(currentNode.url)
      const bookmarkId = String(currentNode.id || '').trim()
      if (duplicateKey && bookmarkId) {
        const matches = bookmarksByUrlKey.get(duplicateKey) || []
        matches.push({
          id: bookmarkId,
          url: currentNode.url.trim(),
          title: String(currentNode.title || '').trim(),
          path: folderPath.join(' / ')
        })
        bookmarksByUrlKey.set(duplicateKey, matches)
      }
      return
    }
    const folderTitle = String(currentNode.title || '').trim()
    const nextFolderPath = folderTitle ? [...folderPath, folderTitle] : folderPath
    for (const childNode of currentNode.children || []) {
      visit(childNode, nextFolderPath)
    }
  }
  for (const rootNode of nodes) {
    visit(rootNode, [])
  }
  return bookmarksByUrlKey
}

function findBookmarkNodeById(
  nodes: readonly chrome.bookmarks.BookmarkTreeNode[],
  targetId: string
): chrome.bookmarks.BookmarkTreeNode | null {
  for (const node of nodes) {
    if (String(node.id) === targetId) return node
    if (node.children?.length) {
      const found = findBookmarkNodeById(node.children, targetId)
      if (found) return found
    }
  }
  return null
}

function formatFailedEmptyFoldersSuffix(labels: readonly string[]): string {
  if (!labels.length) return ''
  return `（以下空目录未能自动清理：${labels.map((label) => `「${label}」`).join('、')}）`
}

class TargetFolderInvalidatedError extends Error {
  constructor() {
    super(T10B_IMPORT_PREVIEW_TARGET_INVALID)
    this.name = 'TargetFolderInvalidatedError'
  }
}

async function settleStagedBackup(
  handle: StagedAutoBackupHandle,
  action: 'commit' | 'discard'
): Promise<{ ok: true; errorMessage: '' } | { ok: false; errorMessage: string }> {
  try {
    if (action === 'commit') {
      await handle.commit()
    } else {
      await handle.discard()
    }
    return { ok: true, errorMessage: '' }
  } catch (error) {
    console.warn(
      action === 'commit' ? '[Curator] 确认自动恢复点失败' : '[Curator] 回滚未使用自动备份点失败',
      {
        stage: action === 'commit' ? 'commit-auto-backup' : 'discard-auto-backup',
        reason: classifyBookmarkTagErrorReason(error, { allowGenericErrorNames: true, fallback: 'unknown-error' })
      }
    )
    const rawMessage = error instanceof Error ? error.message.trim() : ''
    return { ok: false, errorMessage: rawMessage || '请重试。' }
  }
}

function resolveExplicitWritableTarget(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[],
  rawTargetParentId: string | undefined
): ExternalImportTargetFolderOption | null {
  const explicitId = typeof rawTargetParentId === 'string' ? rawTargetParentId.trim() : ''
  if (!explicitId) return null
  const { options } = buildExternalImportTargetFolderOptions(tree)
  return options.find((folder) => folder.id === explicitId) || null
}

export async function executeExternalBookmarkFileImport(
  input: ExternalBookmarkImportRunInput
): Promise<ExternalBookmarkImportRunResult> {
  if (input.exclusiveLock) {
    const locked = await withExternalBookmarkImportExclusiveLock(() =>
      runExternalBookmarkFileImportCore(input)
    )
    if (locked.acquired === false) {
      const denied = describeExternalImportLockFailure(locked.reason)
      return {
        status: denied.status,
        userFacingStatus: denied.status,
        statusTone: 'error',
        errorCode: denied.errorCode,
        recoveryPointState: 'none',
        importedCount: 0,
        persistedMetadataCount: 0,
        backfilledMetadataCount: 0,
        duplicateSkippedCount: 0,
        invalidSkippedCount: 0,
        failedEmptyFolderLabels: []
      }
    }
    return locked.value
  }
  return runExternalBookmarkFileImportCore(input)
}

async function runExternalBookmarkFileImportCore(
  input: ExternalBookmarkImportRunInput
): Promise<ExternalBookmarkImportRunResult> {
  const getTree = input.deps?.getBookmarkTree ?? getFreshBookmarkTree
  const createNode = input.deps?.createBookmark ?? createBookmark
  const removeNode = input.deps?.removeBookmark ?? removeBookmark
  const runSuppressed = input.deps?.withSuppressedAutoBookmarkMutations ?? withSuppressedAutoBookmarkMutations
  const previewBackfill = input.deps?.previewMissingBookmarkMetadataBackfill ?? previewMissingBookmarkMetadataBackfill
  const applyBackfill = input.deps?.backfillMissingBookmarkMetadata ?? backfillMissingBookmarkMetadata
  const stageAutoBackup = input.deps?.stageAutoBackupBeforeDangerousOperation ?? stageAutoBackupBeforeDangerousOperation
  const reconcilePending = input.deps?.reconcileAutoBackupSettlements
    ?? (() => reconcileAutoBackupSettlements({ strict: false }))
  const nowFn = input.deps?.now ?? Date.now

  let importStage = 'parse-file'
  let importedCount = 0
  let duplicateSkippedCount = 0
  let invalidSkippedCount = 0
  let persistedMetadataCount = 0
  let backfilledMetadataCount = 0
  let failedEmptyFolderLabels: string[] = []
  let latestTagIndex: BookmarkTagIndex | undefined
  let stagedBackup: StagedAutoBackupHandle | null = null
  let backupCommitAttempted = false
  let backupCommitted = false
  const committedBackfillIds = new Set<string>()

  const buildResult = (
    status: string,
    statusTone: 'neutral' | 'success' | 'error',
    extra: {
      userFacingStatus?: string
      errorCode?: ExternalImportErrorCode
      recoveryPointState?: ExternalImportRecoveryPointState
    } = {}
  ): ExternalBookmarkImportRunResult => ({
    status,
    userFacingStatus: extra.userFacingStatus ?? status,
    statusTone,
    ...(extra.errorCode ? { errorCode: extra.errorCode } : {}),
    recoveryPointState: extra.recoveryPointState ?? (backupCommitted ? 'saved' : 'none'),
    importedCount,
    persistedMetadataCount,
    backfilledMetadataCount,
    duplicateSkippedCount,
    invalidSkippedCount,
    failedEmptyFolderLabels: [...failedEmptyFolderLabels],
    ...(latestTagIndex ? { latestTagIndex } : {})
  })

  const notifyProgress = (status: string) => {
    try {
      input.onProgress?.(status)
    } catch (callbackError) {
      console.warn('[Curator] 外部书签导入更新进度失败', {
        stage: 'notify-progress',
        reason: classifyBookmarkTagErrorReason(callbackError, { allowGenericErrorNames: true, fallback: 'unknown-error' })
      })
    }
  }

  const notifyTagIndexUpdated = (index: BookmarkTagIndex) => {
    try {
      input.onTagIndexUpdated?.(index)
    } catch (callbackError) {
      console.warn('[Curator] 外部书签导入更新界面标签索引失败', {
        stage: 'notify-tag-index',
        reason: classifyBookmarkTagErrorReason(callbackError, { allowGenericErrorNames: true, fallback: 'unknown-error' })
      })
    }
  }

  const ensureBackupCommittedOnce = async () => {
    if (!stagedBackup || backupCommitted || backupCommitAttempted) {
      return
    }
    backupCommitAttempted = true
    const outcome = await settleStagedBackup(stagedBackup, 'commit')
    if (outcome.ok) {
      backupCommitted = true
      stagedBackup = null
    }
  }

  const abortTargetInvalid = async (): Promise<ExternalBookmarkImportRunResult> => {
    if (stagedBackup) {
      const outcome = await settleStagedBackup(stagedBackup, 'discard')
      stagedBackup = null
      if (!outcome.ok) {
        return buildResult(T10B_IMPORT_PREVIEW_TARGET_INVALID_DISCARD_UNCONFIRMED, 'error', {
          userFacingStatus: T10B_IMPORT_PREVIEW_TARGET_INVALID_DISCARD_UNCONFIRMED,
          errorCode: 'target-invalid',
          recoveryPointState: 'unconfirmed'
        })
      }
    }
    return buildResult(T10B_IMPORT_PREVIEW_TARGET_INVALID, 'error', {
      userFacingStatus: T10B_IMPORT_PREVIEW_TARGET_INVALID,
      errorCode: 'target-invalid',
      recoveryPointState: 'none'
    })
  }

  const resolveLiveBookmarkTargets = async (validateExplicitTargetId?: string) => {
    const liveTree = await getTree()
    if (validateExplicitTargetId !== undefined && !resolveExplicitWritableTarget(liveTree, validateExplicitTargetId)) {
      throw new TargetFolderInvalidatedError()
    }
    const liveMap = new Map<string, { url: string; title: string; path: string }>()
    for (const group of collectExistingBookmarksByUrlKey(liveTree).values()) {
      for (const entry of group) {
        liveMap.set(entry.id, { url: entry.url, title: entry.title, path: entry.path })
      }
    }
    return liveMap
  }

  const cleanupEmptyCreatedFolders = async (
    createdFolders: readonly CreatedImportFolder[]
  ): Promise<string[]> => {
    const failedLabels: string[] = []
    for (let index = createdFolders.length - 1; index >= 0; index -= 1) {
      const folder = createdFolders[index]
      try {
        const liveTree = await getTree()
        const node = findBookmarkNodeById(liveTree, folder.id)
        if (!node || node.url || (node.children && node.children.length > 0)) {
          continue
        }
        await removeNode(folder.id)
      } catch (cleanupError) {
        if (!failedLabels.includes(folder.label)) {
          failedLabels.push(folder.label)
        }
        console.warn('[Curator] 清理外部导入空目录失败', {
          stage: 'cleanup-empty-folder',
          reason: classifyBookmarkTagErrorReason(cleanupError, { allowGenericErrorNames: true, fallback: 'unknown-error' })
        })
      }
    }
    return failedLabels
  }

  const refreshCatalog = async () => {
    if (!input.onRefreshCatalog) return
    try {
      await input.onRefreshCatalog()
    } catch (refreshError) {
      console.warn('[Curator] 外部书签导入刷新书签目录失败', {
        stage: 'refresh-catalog',
        reason: classifyBookmarkTagErrorReason(refreshError, { allowGenericErrorNames: true, fallback: 'unknown-error' })
      })
    }
  }

  // Reconcile any pending recovery-point settlements from previous runs before even no-op checks
  try {
    await reconcilePending()
  } catch (reconcileError) {
    console.warn('[Curator] 外部书签导入前续办自动恢复点失败', {
      stage: 'reconcile-auto-backup',
      reason: classifyBookmarkTagErrorReason(reconcileError, { allowGenericErrorNames: true, fallback: 'unknown-error' })
    })
  }

  let importFolderTitle = ''
  let importTargetDisplay = ''
  let invalidSuffix = ''
  let totalToImport = 0

  try {
    const parsed = parseExternalBookmarksFile(input.rawText, input.fileName)
    invalidSkippedCount = parsed.skippedCount
    if (!parsed.items.length) {
      const status = parsed.skippedCount > 0
        ? `未找到可导入的 http/https 书签，已跳过 ${parsed.skippedCount} 条无效链接。`
        : '未在文件中找到可导入的书签，请确认文件为 HTML、CSV、Markdown、Pocket、Omnivore 或 Karakeep JSON 格式。'
      return buildResult(status, 'error', {
        userFacingStatus: T10B_IMPORT_PREVIEW_READ_FILE_FAILED,
        errorCode: parsed.skippedCount > 0 ? 'file-invalid-only' : 'file-empty',
        recoveryPointState: 'none'
      })
    }

    const now = nowFn()
    const folderDateMs = typeof input.previewTimestampMs === 'number' && Number.isFinite(input.previewTimestampMs)
      ? input.previewTimestampMs
      : now
    importFolderTitle = formatExternalImportFolderTitle(folderDateMs)

    const tree = await getTree()
    const hasExplicitTarget = input.targetParentId !== undefined
    let targetParentId = ''
    let targetParentPath = ''
    if (hasExplicitTarget) {
      const matchedTarget = resolveExplicitWritableTarget(tree, input.targetParentId)
      if (!matchedTarget) {
        return buildResult(T10B_IMPORT_PREVIEW_TARGET_INVALID, 'error', {
          userFacingStatus: T10B_IMPORT_PREVIEW_TARGET_INVALID,
          errorCode: 'target-invalid',
          recoveryPointState: 'none'
        })
      }
      targetParentId = matchedTarget.id
      targetParentPath = matchedTarget.path
    } else {
      const { options, defaultFolderId } = buildExternalImportTargetFolderOptions(tree)
      const defaultFolder = options.find((folder) => folder.id === defaultFolderId) || null
      if (!defaultFolder) {
        return buildResult(T10B_IMPORT_PREVIEW_TARGET_INVALID, 'error', {
          userFacingStatus: T10B_IMPORT_PREVIEW_TARGET_INVALID,
          errorCode: 'target-invalid',
          recoveryPointState: 'none'
        })
      }
      targetParentId = defaultFolder.id
      targetParentPath = defaultFolder.path
    }
    importTargetDisplay = formatExternalImportTargetDisplay(targetParentPath, folderDateMs)

    const existingBookmarksByUrlKey = collectExistingBookmarksByUrlKey(tree)
    const seenImportUrlKeys = new Set<string>()
    const itemsToImport: typeof parsed.items = []
    const metadataBackfillEntries: BookmarkMetadataBackfillEntry[] = []
    for (const item of parsed.items) {
      const exactUrl = item.url.trim()
      const urlKey = buildDuplicateKey(exactUrl)
      if (!urlKey) {
        duplicateSkippedCount += 1
        continue
      }
      const existingMatches = existingBookmarksByUrlKey.get(urlKey)
      if (existingMatches?.length) {
        duplicateSkippedCount += 1
        const normalizedTags = normalizeBookmarkTags(item.tags)
        const normalizedNotes = normalizeBookmarkNotes(item.notes)
        if (normalizedTags.length || normalizedNotes) {
          for (const existingBookmark of existingMatches) {
            metadataBackfillEntries.push({
              bookmark: {
                id: existingBookmark.id,
                url: existingBookmark.url,
                title: existingBookmark.title,
                path: existingBookmark.path
              },
              ...(normalizedTags.length ? { manualTags: normalizedTags } : {}),
              ...(normalizedNotes ? { notes: normalizedNotes } : {})
            })
          }
        }
        continue
      }
      if (seenImportUrlKeys.has(urlKey)) {
        duplicateSkippedCount += 1
        continue
      }
      seenImportUrlKeys.add(urlKey)
      itemsToImport.push({ ...item, url: exactUrl })
    }

    importStage = 'preview-backfill'
    const backfillPreview = metadataBackfillEntries.length
      ? await previewBackfill(metadataBackfillEntries, now)
      : { updatedBookmarkIds: [], actionableEntries: [] }
    const actionableBackfillEntries = backfillPreview.actionableEntries
    const plannedBackfillCount = backfillPreview.updatedBookmarkIds.length
    totalToImport = itemsToImport.length
    invalidSuffix = parsed.skippedCount > 0 ? `，另有 ${parsed.skippedCount} 条无效链接` : ''

    if (!totalToImport && !plannedBackfillCount) {
      return buildResult(`全部书签已存在，已跳过 ${duplicateSkippedCount} 条重复链接${invalidSuffix}。`, 'neutral')
    }

    const TAG_FLUSH_BATCH_SIZE = 100
    const flushMetadataBackfills = async (): Promise<number> => {
      if (!actionableBackfillEntries.length) {
        return 0
      }
      importStage = 'backfill-metadata'
      for (let start = 0; start < actionableBackfillEntries.length; start += TAG_FLUSH_BATCH_SIZE) {
        if (!totalToImport) {
          notifyProgress(`正在补全标签/笔记（${committedBackfillIds.size}/${plannedBackfillCount}）…`)
        }
        const chunk = actionableBackfillEntries.slice(start, start + TAG_FLUSH_BATCH_SIZE)
        if (stagedBackup) {
          await stagedBackup.markWriteStarted()
        }
        // An earlier batch may have written nothing, so the target stays unproven until a write lands.
        const shouldValidateTargetInTx = !totalToImport && hasExplicitTarget && committedBackfillIds.size === 0
        const backfillResult = await applyBackfill(chunk, nowFn(), {
          resolveLiveBookmarks: () =>
            resolveLiveBookmarkTargets(shouldValidateTargetInTx ? input.targetParentId : undefined)
        })
        latestTagIndex = backfillResult.index
        for (const updatedId of backfillResult.updatedBookmarkIds) {
          committedBackfillIds.add(updatedId)
        }
        backfilledMetadataCount = committedBackfillIds.size
        if (backfilledMetadataCount > 0) {
          await ensureBackupCommittedOnce()
        }
        notifyTagIndexUpdated(backfillResult.index)
      }
      return backfilledMetadataCount
    }

    importStage = 'auto-backup'
    notifyProgress('正在创建自动备份…')
    const estimatedChangeCount = totalToImport + plannedBackfillCount
    const backupReason = totalToImport > 0 && plannedBackfillCount > 0
      ? `外部书签导入 ${totalToImport} 条并补全 ${plannedBackfillCount} 条标签/笔记`
      : totalToImport > 0
        ? `外部书签导入 ${totalToImport} 条`
        : `外部书签补全 ${plannedBackfillCount} 条标签/笔记`
    stagedBackup = await stageAutoBackup({
      kind: 'external-import',
      source: 'options',
      reason: backupReason,
      estimatedChangeCount,
      ...(plannedBackfillCount > 0 ? { targetBookmarkIds: backfillPreview.updatedBookmarkIds } : {})
    })

    if (hasExplicitTarget) {
      importStage = 'revalidate-target'
      const liveTreeBeforeWrite = await getTree()
      if (!resolveExplicitWritableTarget(liveTreeBeforeWrite, input.targetParentId)) {
        return await abortTargetInvalid()
      }
    }

    if (!totalToImport) {
      backfilledMetadataCount = await flushMetadataBackfills()
    } else {
      importStage = 'import-bookmarks'
      notifyProgress(`正在导入书签（0/${totalToImport}）…`)

      const folderIdByKey = new Map<string, string>()
      const folderDisplayPathById = new Map<string, string>()
      const folderRelativeLabelById = new Map<string, string>()
      const createdFolders: CreatedImportFolder[] = []
      const basePath = importTargetDisplay
      let pendingNewMetadataEntries: BookmarkMetadataBackfillEntry[] = []
      const PROGRESS_UPDATE_INTERVAL = 25

      const flushPendingNewMetadata = async () => {
        if (!pendingNewMetadataEntries.length) {
          return
        }
        const batch = pendingNewMetadataEntries
        pendingNewMetadataEntries = []
        const result = await applyBackfill(batch, nowFn(), {
          resolveLiveBookmarks: () => resolveLiveBookmarkTargets()
        })
        latestTagIndex = result.index
        persistedMetadataCount += result.updatedBookmarkIds.length
        if (persistedMetadataCount > 0) {
          await ensureBackupCommittedOnce()
        }
        notifyTagIndexUpdated(result.index)
      }

      let metadataFlushError: unknown = null
      let importLoopFailed = false
      await runSuppressed(async () => {
        try {
          if (hasExplicitTarget) {
            importStage = 'revalidate-target'
            const liveTreeInSuppression = await getTree()
            if (!resolveExplicitWritableTarget(liveTreeInSuppression, input.targetParentId)) {
              throw new TargetFolderInvalidatedError()
            }
            importStage = 'import-bookmarks'
          }
          const importRootNode = await createNode({
            parentId: targetParentId,
            title: importFolderTitle
          })
          createdFolders.push({ id: importRootNode.id, label: importFolderTitle })
          folderDisplayPathById.set(importRootNode.id, basePath)

          for (const item of itemsToImport) {
            let currentParentId = importRootNode.id
            for (const segment of item.folderPath) {
              const cleanedSegment = segment.trim()
              if (!cleanedSegment) continue
              const folderKey = `${currentParentId}\u0000${cleanedSegment.toLowerCase()}`
              let childFolderId = folderIdByKey.get(folderKey)
              if (!childFolderId) {
                const createdFolder = await createNode({
                  parentId: currentParentId,
                  title: cleanedSegment
                })
                childFolderId = createdFolder.id
                const parentRel = folderRelativeLabelById.get(currentParentId)
                const childRel = parentRel ? `${parentRel} / ${cleanedSegment}` : cleanedSegment
                folderRelativeLabelById.set(childFolderId, childRel)
                createdFolders.push({ id: childFolderId, label: childRel })
                folderIdByKey.set(folderKey, childFolderId)
                const parentPath = folderDisplayPathById.get(currentParentId) || basePath
                folderDisplayPathById.set(childFolderId, `${parentPath} / ${cleanedSegment}`)
              }
              currentParentId = childFolderId
            }

            if (stagedBackup && importedCount === 0) {
              await stagedBackup.markWriteStarted()
            }
            const createdBookmark = await createNode({
              parentId: currentParentId,
              title: item.title,
              url: item.url
            })
            importedCount += 1
            await ensureBackupCommittedOnce()

            const normalizedTags = normalizeBookmarkTags(item.tags)
            const normalizedNotes = normalizeBookmarkNotes(item.notes)
            if (normalizedTags.length || normalizedNotes) {
              pendingNewMetadataEntries.push({
                bookmark: {
                  id: createdBookmark.id,
                  url: item.url,
                  title: item.title,
                  path: folderDisplayPathById.get(currentParentId) || basePath
                },
                ...(normalizedTags.length ? { manualTags: normalizedTags } : {}),
                ...(normalizedNotes ? { notes: normalizedNotes } : {})
              })
            }

            if (pendingNewMetadataEntries.length >= TAG_FLUSH_BATCH_SIZE) {
              await flushPendingNewMetadata()
            }

            if (importedCount % PROGRESS_UPDATE_INTERVAL === 0 || importedCount === totalToImport) {
              notifyProgress(`正在导入书签（${importedCount}/${totalToImport}）…`)
            }
          }
        } catch (loopError) {
          importLoopFailed = true
          throw loopError
        } finally {
          if (pendingNewMetadataEntries.length) {
            try {
              await flushPendingNewMetadata()
            } catch (flushError) {
              metadataFlushError = flushError
              if (importLoopFailed) {
                console.warn('[Curator] 外部书签导入中断后刷新元数据失败', {
                  stage: 'flush-new-metadata',
                  reason: classifyBookmarkTagErrorReason(flushError, { allowGenericErrorNames: true, fallback: 'unknown-error' })
                })
              }
            }
          }
          if (importLoopFailed && createdFolders.length) {
            failedEmptyFolderLabels = await cleanupEmptyCreatedFolders(createdFolders)
          }
        }
      }, { reason: 'options-external-import', ttlMs: 120_000 })

      if (metadataFlushError) {
        importStage = 'flush-new-metadata'
        throw metadataFlushError
      }

      backfilledMetadataCount = await flushMetadataBackfills()
    }
  } catch (error) {
    const hasWrites = importedCount > 0 || backfilledMetadataCount > 0
    if (error instanceof TargetFolderInvalidatedError && !hasWrites) {
      return await abortTargetInvalid()
    }
    let settlementFailureSuffix = ''
    let discardFailed = false
    if (stagedBackup) {
      const outcome = await settleStagedBackup(stagedBackup, hasWrites ? 'commit' : 'discard')
      stagedBackup = null
      if (outcome.ok) {
        if (hasWrites) {
          backupCommitted = true
        }
      } else {
        if (!hasWrites) discardFailed = true
        settlementFailureSuffix = hasWrites
          ? `（另：自动恢复点确认未完成：${outcome.errorMessage}）`
          : `（另：自动恢复点撤回未完成：${outcome.errorMessage}）`
      }
    }
    const errorMessage = error instanceof Error && error.message.trim() ? error.message : '请重试。'
    const reason = classifyBookmarkTagErrorReason(error, { allowGenericErrorNames: true, fallback: 'unknown-error' })
    console.warn('[Curator] 外部书签导入失败', {
      stage: importStage,
      importedCount,
      persistedMetadataCount,
      backfilledMetadataCount,
      failedEmptyFolderCount: failedEmptyFolderLabels.length,
      reason
    })
    const failedFoldersSuffix = formatFailedEmptyFoldersSuffix(failedEmptyFolderLabels)
    if (hasWrites) {
      await refreshCatalog()
      const committedParts: string[] = []
      if (importedCount > 0) {
        const metadataSuffix = persistedMetadataCount > 0 ? `（含 ${persistedMetadataCount} 条标签/笔记）` : ''
        committedParts.push(`已导入 ${importedCount} 条${metadataSuffix}`)
      }
      if (backfilledMetadataCount > 0) {
        committedParts.push(`已补全 ${backfilledMetadataCount} 条已有书签的标签/笔记`)
      }
      return buildResult(
        `${committedParts.join('，')}${failedFoldersSuffix}，剩余失败：${errorMessage}${settlementFailureSuffix}；请重新选择同一文件重试，已写入项会自动跳过。`,
        'error',
        {
          userFacingStatus: formatExternalImportPartialWriteFailed(
            { importedCount, enrichedCount: backfilledMetadataCount },
            backupCommitted
          ),
          errorCode: 'partial-write-failed',
          recoveryPointState: backupCommitted ? 'saved' : 'unconfirmed'
        }
      )
    }
    if (importStage === 'auto-backup') {
      return buildResult(
        `${errorMessage}；未写入任何书签或标签/笔记，请排查后重新选择同一文件重试。`,
        'error',
        {
          userFacingStatus: T10B_IMPORT_PREVIEW_WRITE_FAILED,
          errorCode: 'write-failed',
          recoveryPointState: 'none'
        }
      )
    }
    return buildResult(
      `未写入任何书签或标签/笔记${failedFoldersSuffix}，导入失败：${errorMessage}${settlementFailureSuffix}；请重新选择同一文件重试。`,
      'error',
      {
        userFacingStatus: T10B_IMPORT_PREVIEW_WRITE_FAILED,
        errorCode: 'write-failed',
        recoveryPointState: discardFailed ? 'unconfirmed' : 'none'
      }
    )
  }

  if (!totalToImport) {
    if (backfilledMetadataCount > 0) {
      await refreshCatalog()
      const outcome = stagedBackup
        ? await settleStagedBackup(stagedBackup, 'commit')
        : { ok: backupCommitted, errorMessage: backupCommitted ? '' : '请重试。' }
      if (stagedBackup && outcome.ok) backupCommitted = true
      stagedBackup = null
      const baseSummary = `全部书签已存在（已跳过 ${duplicateSkippedCount} 条重复链接），已补全 ${backfilledMetadataCount} 条标签/笔记${invalidSuffix}`
      if (!outcome.ok) {
        return buildResult(
          `${baseSummary}；数据已保存，无需重复导入文件，但自动恢复点确认未完成：${outcome.errorMessage}。`,
          'error',
          {
            userFacingStatus: `${baseSummary}；${T10B_IMPORT_PREVIEW_RECOVERY_POINT_UNCONFIRMED}。`,
            errorCode: 'recovery-commit-failed',
            recoveryPointState: 'unconfirmed'
          }
        )
      }
      return buildResult(`${baseSummary}。`, 'success', { recoveryPointState: 'saved' })
    }
    const outcome = stagedBackup
      ? await settleStagedBackup(stagedBackup, 'discard')
      : { ok: true as const, errorMessage: '' }
    stagedBackup = null
    const baseSummary = `全部书签已存在，已跳过 ${duplicateSkippedCount} 条重复链接${invalidSuffix}`
    if (!outcome.ok) {
      return buildResult(
        `${baseSummary}；未写入任何书签或标签/笔记，但自动恢复点撤回未完成：${outcome.errorMessage}。`,
        'error',
        {
          userFacingStatus: T10B_IMPORT_PREVIEW_WRITE_FAILED,
          errorCode: 'recovery-discard-failed',
          recoveryPointState: 'unconfirmed'
        }
      )
    }
    return buildResult(`${baseSummary}。`, 'neutral', { recoveryPointState: 'none' })
  }

  await refreshCatalog()
  const outcome = stagedBackup
    ? await settleStagedBackup(stagedBackup, 'commit')
    : { ok: backupCommitted, errorMessage: backupCommitted ? '' : '请重试。' }
  if (stagedBackup && outcome.ok) backupCommitted = true
  stagedBackup = null

  const metadataSummary = persistedMetadataCount > 0 && backfilledMetadataCount > 0
    ? `（含 ${persistedMetadataCount} 条标签/笔记，另补全 ${backfilledMetadataCount} 条已有书签的标签/笔记）`
    : persistedMetadataCount > 0
      ? `（含 ${persistedMetadataCount} 条标签/笔记）`
      : backfilledMetadataCount > 0
        ? `（另补全 ${backfilledMetadataCount} 条已有书签的标签/笔记）`
        : ''
  const skippedParts: string[] = []
  if (duplicateSkippedCount > 0) {
    skippedParts.push(`已跳过 ${duplicateSkippedCount} 条重复链接`)
  }
  if (invalidSkippedCount > 0) {
    skippedParts.push(`已跳过 ${invalidSkippedCount} 条无效链接`)
  }
  const skippedSummary = skippedParts.length > 0 ? `，${skippedParts.join('，')}` : ''
  const baseSummary = `已导入 ${importedCount} 条书签${metadataSummary}到「${importTargetDisplay || importFolderTitle}」${skippedSummary}`
  if (!outcome.ok) {
    return buildResult(
      `${baseSummary}；数据已保存，无需重复导入文件，但自动恢复点确认未完成：${outcome.errorMessage}。`,
      'error',
      {
        userFacingStatus: `${baseSummary}；${T10B_IMPORT_PREVIEW_RECOVERY_POINT_UNCONFIRMED}。`,
        errorCode: 'recovery-commit-failed',
        recoveryPointState: 'unconfirmed'
      }
    )
  }
  return buildResult(`${baseSummary}。`, 'success', { recoveryPointState: 'saved' })
}
