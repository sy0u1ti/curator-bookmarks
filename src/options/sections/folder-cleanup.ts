import { STORAGE_KEYS } from '../../shared/constants.js'
import {
  captureRecentTargetFolderIdsSnapshotDetailed,
  migrateFolderReferencesAfterCleanup,
  type FolderReferenceMapping
} from '../../shared/backup-restore-sync.js'
import { createAutoBackupBeforeDangerousOperation } from '../../shared/backup.js'
import { createBookmark, getBookmarkById, getBookmarkTree, moveBookmark, removeBookmark } from '../../shared/bookmarks-api.js'
import { createFolderCleanupMutations, type FolderCleanupMutations } from '../../shared/folder-cleanup-mutations.js'
import type { BookmarkTagIndex } from '../../shared/bookmark-tags.js'
import { setLocalStorage } from '../../shared/storage.js'
import {
  analyzeFolderCleanup,
  createFolderCleanupSplitUndo,
  normalizeFolderCleanupSplitUndo,
  type FolderCleanupOperationKind,
  type FolderCleanupSplitUndo,
  type FolderCleanupSplitUndoMove,
  type FolderCleanupSuggestion
} from '../../shared/folder-cleanup.js'
import { availabilityState, aiNamingState, folderCleanupState, managerState } from '../shared-options/state.js'
import { normalizeIgnoreRules, renderIgnoreSection } from './ignore.js'
import { isInteractionLocked } from '../shared-options/utils.js'

interface FolderCleanupCallbacks {
  confirm: (options?: {
    title?: string
    copy?: string
    confirmLabel?: string
    cancelLabel?: string
    tone?: string
  }) => Promise<boolean>
  hydrateAvailabilityCatalog: (options?: {
    preserveResults?: boolean
    analyzeFolderCleanup?: boolean
    throwOnError?: boolean
  }) => Promise<void>
  claimAvailabilityMutationLock: () => Promise<(() => void) | null>
  renderAvailabilitySection: () => void
}

const OPERATION_BACKUP_KIND = {
  delete: 'folder-cleanup-delete',
  move: 'folder-cleanup-move',
  merge: 'folder-cleanup-merge',
  split: 'folder-cleanup-move',
  preview: 'folder-cleanup-move'
} as const

export function hydrateFolderCleanupState(rawState) {
  if (!rawState || typeof rawState !== 'object') {
    return
  }

  folderCleanupState.lastAnalyzedAt = Number(rawState.lastAnalyzedAt) || 0
  folderCleanupState.statusMessage = String(rawState.statusMessage || '').trim()
  folderCleanupState.lastSplitUndo = normalizeFolderCleanupSplitUndo(rawState.lastSplitUndo)
}

export async function analyzeFolderCleanupSuggestions(callbacks: FolderCleanupCallbacks) {
  if (!folderCleanupState.rootNode || folderCleanupState.running || folderCleanupState.executing) {
    return
  }

  await runFolderCleanupAnalysis(callbacks, { refreshCatalog: false })
}

export async function rescanFolderCleanupSuggestions(callbacks: FolderCleanupCallbacks) {
  if (folderCleanupState.running || folderCleanupState.executing) {
    return
  }

  await runFolderCleanupAnalysis(callbacks, { refreshCatalog: true })
}

async function runFolderCleanupAnalysis(
  callbacks: FolderCleanupCallbacks,
  options: { refreshCatalog: boolean }
) {
  if (!options.refreshCatalog && !folderCleanupState.rootNode) {
    return
  }

  folderCleanupState.running = true
  folderCleanupState.statusMessage = options.refreshCatalog
    ? '正在重新读取 Chrome 书签树…'
    : '正在扫描文件夹结构…'
  renderFolderCleanupSection(callbacks)

  try {
    if (options.refreshCatalog) {
      await callbacks.hydrateAvailabilityCatalog({
        preserveResults: true,
        analyzeFolderCleanup: false,
        throwOnError: true
      })
      folderCleanupState.executedSuggestionIds.clear()
    }

    if (!folderCleanupState.rootNode) {
      folderCleanupState.suggestions = []
      folderCleanupState.lastAnalyzedAt = 0
      folderCleanupState.statusMessage = '暂未读取到书签树，请稍后重试。'
      await persistFolderCleanupState()
      return
    }

    folderCleanupState.suggestions = analyzeFolderCleanup(folderCleanupState.rootNode, {
      tagIndex: aiNamingState.tagIndex as BookmarkTagIndex,
      reservedFolderTitles: getReservedFolderCleanupTitles()
    })
    folderCleanupState.lastAnalyzedAt = Date.now()
    folderCleanupState.statusMessage = folderCleanupState.suggestions.length
      ? `已生成 ${folderCleanupState.suggestions.length} 条建议。`
      : '未发现需要清理的文件夹。'
    await persistFolderCleanupState()
  } catch (error) {
    folderCleanupState.statusMessage = error instanceof Error
      ? `文件夹扫描失败：${error.message}`
      : '文件夹扫描失败，请刷新页面后重试。'
  } finally {
    folderCleanupState.running = false
    renderFolderCleanupSection(callbacks)
  }
}

export function renderFolderCleanupSection(callbacks: FolderCleanupCallbacks) {
  callbacks.renderAvailabilitySection()
}

export async function executeFolderCleanupAction(suggestionId, callbacks: FolderCleanupCallbacks) {
  if (folderCleanupState.running || folderCleanupState.executing || isInteractionLocked()) {
    return
  }

  const normalizedSuggestionId = String(suggestionId || '').trim()
  const suggestion = folderCleanupState.suggestions.find((item) => item.id === normalizedSuggestionId)
  if (!suggestion || !suggestion.canExecute) {
    return
  }

  const mutations = createFolderCleanupMutations(folderCleanupState.rootNode, suggestion)
  folderCleanupState.executing = true
  renderFolderCleanupSection(callbacks)
  try {
    const confirmed = suggestion.operation === 'split' || await callbacks.confirm({
      title: getConfirmTitle(suggestion),
      copy: getConfirmCopy(suggestion),
      confirmLabel: getConfirmLabel(suggestion.operation),
      tone: suggestion.severity === 'danger' ? 'danger' : 'warning',
    })
    if (!confirmed) return
    const release = await callbacks.claimAvailabilityMutationLock()
    if (!release) {
      folderCleanupState.statusMessage = availabilityState.lastError || '书签正在被其他页面使用，请稍后重试。'
      return
    }
    try { await executeFolderCleanupSuggestion(suggestion, callbacks, mutations) }
    finally { release() }
  } catch (error) {
    folderCleanupState.statusMessage = error instanceof Error ? error.message : '清理失败，请重试。'
  } finally {
    folderCleanupState.executing = false
    renderFolderCleanupSection(callbacks)
  }
}

async function executeFolderCleanupSuggestion(
  suggestion: FolderCleanupSuggestion,
  callbacks: FolderCleanupCallbacks,
  mutations: FolderCleanupMutations
) {
  folderCleanupState.executing = true
  folderCleanupState.statusMessage = '正在执行清理操作…'
  renderFolderCleanupSection(callbacks)

  let splitUndo: FolderCleanupSplitUndo | null = null
  let completed = false
  let preOperationRecentTargetFolderIds: string[] | undefined
  let preOperationRecentReadError: string | undefined
  let referenceMigrationSynced = false
  let referenceMigrationWarning = ''

  const syncRemovedFolderReferences = async () => {
    if (referenceMigrationSynced || suggestion.operation === 'split') {
      return
    }
    const removedFolderIds = mutations.getRemovedFolderIds()
    if (!removedFolderIds.length) {
      return
    }
    referenceMigrationSynced = true
    const targetFolderId = suggestion.operation === 'delete'
      ? null
      : String(suggestion.targetFolderId || '').trim() || null
    const mappings: FolderReferenceMapping[] = removedFolderIds.map((folderId) => ({
      fromFolderId: folderId,
      toFolderId: targetFolderId
    }))
    const migration = await migrateFolderReferencesAfterCleanup({
      mappings,
      preOperationRecentTargetFolderIds,
      preOperationRecentReadError
    })
    if (migration.nextIgnoreRules) {
      managerState.ignoreRules = normalizeIgnoreRules(migration.nextIgnoreRules)
      renderIgnoreSection()
    }
    if (migration.errors.length > 0) {
      referenceMigrationWarning = `部分目录引用同步失败（${migration.errors.join('；')}）`
    }
  }

  try {
    await mutations.validate()
    await createAutoBackupBeforeDangerousOperation({
      kind: OPERATION_BACKUP_KIND[suggestion.operation],
      source: 'options',
      reason: suggestion.title,
      targetBookmarkIds: suggestion.bookmarkIds,
      targetFolderIds: suggestion.folderIds,
      estimatedChangeCount: Math.max(suggestion.bookmarkIds.length, suggestion.folderIds.length)
    })

    await mutations.validate()
    if (suggestion.operation !== 'split') {
      const preRecent = await captureRecentTargetFolderIdsSnapshotDetailed()
      preOperationRecentTargetFolderIds = preRecent.ids
      preOperationRecentReadError = preRecent.error
    }
    if (suggestion.operation === 'delete') {
      await mutations.removeFolders(suggestion.folderIds)
    } else if (suggestion.operation === 'move') {
      await moveBookmarksAndRemoveFolders(suggestion, mutations)
    } else if (suggestion.operation === 'merge') {
      await mergeFolders(suggestion, mutations)
    } else if (suggestion.operation === 'split') {
      splitUndo = await splitLargeFolder(suggestion, mutations)
    }

    await syncRemovedFolderReferences()

    if (splitUndo) {
      folderCleanupState.lastSplitUndo = splitUndo
    }
    folderCleanupState.executedSuggestionIds.add(suggestion.id)
    folderCleanupState.statusMessage = splitUndo
      ? '拆分已完成，已记录本次移动；可在建议区撤销本次拆分。'
      : referenceMigrationWarning
        ? `清理操作已完成，但${referenceMigrationWarning}，请检查新标签页书签来源、最近目录与忽略规则。`
        : '清理操作已完成。'
    completed = true
    await persistFolderCleanupState()
    await callbacks.hydrateAvailabilityCatalog({ preserveResults: true, throwOnError: true })
    if (folderCleanupState.rootNode) {
      folderCleanupState.suggestions = analyzeFolderCleanup(folderCleanupState.rootNode, {
        tagIndex: aiNamingState.tagIndex as BookmarkTagIndex,
        reservedFolderTitles: getReservedFolderCleanupTitles()
      })
      folderCleanupState.lastAnalyzedAt = Date.now()
      await persistFolderCleanupState()
    }
  } catch (error) {
    await syncRemovedFolderReferences()
    if (!completed) await callbacks.hydrateAvailabilityCatalog({ preserveResults: true }).catch(() => undefined)
    const detail = error instanceof Error ? error.message : '请重新读取目录。'
    const warningSuffix = referenceMigrationWarning ? `；且${referenceMigrationWarning}` : ''
    folderCleanupState.statusMessage = completed
      ? `清理已完成，但记录保存或目录刷新失败：${detail}${warningSuffix}`
      : `清理中断：${detail}${warningSuffix} 已完成的移动或删除会保留，请重新扫描后核对。`
  } finally {
    folderCleanupState.executing = false
    callbacks.renderAvailabilitySection()
  }
}

async function deleteFolders(folderIds: string[]) {
  await runFolderCleanupSequentially(folderIds, async (folderId) => {
    await removeBookmark(folderId)
  })
}

async function moveBookmarksAndRemoveFolders(suggestion: FolderCleanupSuggestion, mutations: FolderCleanupMutations) {
  const targetFolderId = String(suggestion.targetFolderId || '').trim()
  if (!targetFolderId) {
    throw new Error('缺少移动目标文件夹。')
  }

  await runFolderCleanupSequentially([...new Set(suggestion.bookmarkIds)], async (bookmarkId) => {
    await mutations.move(bookmarkId, targetFolderId)
  })
  await mutations.removeFolders(suggestion.folderIds)
}

async function mergeFolders(suggestion: FolderCleanupSuggestion, mutations: FolderCleanupMutations) {
  const targetFolderId = String(suggestion.targetFolderId || '').trim()
  if (!targetFolderId) {
    throw new Error('缺少合并目标文件夹。')
  }

  const sourceFolderIds = suggestion.folderIds.filter((folderId) => folderId !== targetFolderId)
  await runFolderCleanupSequentially([...new Set(suggestion.bookmarkIds)], async (bookmarkId) => {
    await mutations.move(bookmarkId, targetFolderId)
  })
  await mutations.removeFolders(sourceFolderIds)
}

async function splitLargeFolder(suggestion: FolderCleanupSuggestion, mutations: FolderCleanupMutations) {
  const targetFolderId = String(suggestion.targetFolderId || suggestion.primaryFolderId || '').trim()
  if (!targetFolderId || !suggestion.splitGroups?.length) {
    throw new Error('缺少拆分目标。')
  }

  const createdFolderIds: string[] = []
  try {
    await runFolderCleanupSequentially(suggestion.splitGroups, async (group) => {
      const folder = await createBookmark({
        parentId: targetFolderId,
        title: sanitizeFolderTitle(group.label)
      })
      createdFolderIds.push(String(folder.id))
    })
  } catch (error) {
    await deleteFolders(createdFolderIds).catch(() => undefined)
    throw error
  }

  const splitUndo = createFolderCleanupSplitUndo(suggestion, createdFolderIds)
  if (!splitUndo) {
    await deleteFolders(createdFolderIds)
    throw new Error('无法记录拆分前位置，已停止拆分。')
  }

  folderCleanupState.lastSplitUndo = splitUndo
  await persistFolderCleanupState()

  const splitMoves = suggestion.splitGroups.flatMap((group, groupIndex) => {
    const folderId = createdFolderIds[groupIndex]
    return group.bookmarkIds.map((bookmarkId) => ({ bookmarkId, folderId }))
  })
  await runFolderCleanupSequentially(splitMoves, async ({ bookmarkId, folderId }) => {
    await mutations.move(bookmarkId, folderId)
  })

  return splitUndo
}

async function handleSplitUndoClick(callbacks: FolderCleanupCallbacks) {
  if (folderCleanupState.running || folderCleanupState.executing || isInteractionLocked()) {
    return
  }

  const splitUndo = folderCleanupState.lastSplitUndo
  if (!splitUndo) {
    return
  }

  folderCleanupState.executing = true
  renderFolderCleanupSection(callbacks)
  try {
    const release = await callbacks.claimAvailabilityMutationLock()
    if (!release) {
      folderCleanupState.statusMessage = availabilityState.lastError || '书签正在被其他页面使用，请稍后重试。'
      return
    }
    try { await undoFolderCleanupSplit(splitUndo, callbacks) }
    finally { release() }
  } catch (error) {
    folderCleanupState.statusMessage = error instanceof Error ? error.message : '撤销拆分失败，请重试。'
  } finally {
    folderCleanupState.executing = false
    renderFolderCleanupSection(callbacks)
  }
}

async function undoFolderCleanupSplit(
  splitUndo: FolderCleanupSplitUndo,
  callbacks: FolderCleanupCallbacks
) {
  folderCleanupState.executing = true
  folderCleanupState.statusMessage = '正在撤销本次拆分…'
  renderFolderCleanupSection(callbacks)
  let completed = false
  let preSplitUndoRecent: string[] | undefined
  let preSplitUndoRecentError: string | undefined
  const removedSplitFolderIds: string[] = []
  let splitRefSynced = false
  let splitRefWarning = ''

  const syncRemovedSplitFolders = async () => {
    if (splitRefSynced || !removedSplitFolderIds.length) return
    splitRefSynced = true
    const splitMigration = await migrateFolderReferencesAfterCleanup({
      mappings: removedSplitFolderIds.map((folderId) => ({
        fromFolderId: folderId,
        toFolderId: splitUndo.targetFolderId || null
      })),
      preOperationRecentTargetFolderIds: preSplitUndoRecent,
      preOperationRecentReadError: preSplitUndoRecentError
    })
    if (splitMigration.nextIgnoreRules) {
      managerState.ignoreRules = normalizeIgnoreRules(splitMigration.nextIgnoreRules)
      renderIgnoreSection()
    }
    if (splitMigration.errors.length > 0) {
      splitRefWarning = `部分目录引用同步失败（${splitMigration.errors.join('；')}）`
    }
  }

  try {
    await createAutoBackupBeforeDangerousOperation({
      kind: 'folder-cleanup-move',
      source: 'options',
      reason: `撤销拆分：${splitUndo.title}`,
      targetBookmarkIds: splitUndo.moves.map((move) => move.bookmarkId),
      targetFolderIds: [splitUndo.targetFolderId, ...splitUndo.createdFolderIds].filter(Boolean),
      estimatedChangeCount: splitUndo.moves.length + splitUndo.createdFolderIds.length
    })
    let skipped = 0
    await runFolderCleanupSequentially(sortSplitUndoMoves(splitUndo.moves), async (move) => {
      if (!await restoreSplitUndoMove(move)) skipped++
    })
    const splitRecent = await captureRecentTargetFolderIdsSnapshotDetailed()
    preSplitUndoRecent = splitRecent.ids
    preSplitUndoRecentError = splitRecent.error
    const retainedFolderCount = await removeEmptySplitFolders(splitUndo.createdFolderIds, removedSplitFolderIds)
    await syncRemovedSplitFolders()
    folderCleanupState.lastSplitUndo = null
    folderCleanupState.executedSuggestionIds.delete(splitUndo.suggestionId)
    folderCleanupState.statusMessage = [
      `已撤销本次拆分，恢复 ${splitUndo.moves.length - skipped} 个书签。`,
      skipped ? `已跳过 ${skipped} 个已删除或手动移走的书签。` : '',
      retainedFolderCount ? `${retainedFolderCount} 个新建文件夹仍有额外内容，已保留。` : '',
      splitRefWarning ? `${splitRefWarning}。` : ''
    ].filter(Boolean).join(' ')

    completed = true
    await persistFolderCleanupState()
    await callbacks.hydrateAvailabilityCatalog({ preserveResults: true, throwOnError: true })
    if (folderCleanupState.rootNode) {
      folderCleanupState.suggestions = analyzeFolderCleanup(folderCleanupState.rootNode, {
        tagIndex: aiNamingState.tagIndex as BookmarkTagIndex,
        reservedFolderTitles: getReservedFolderCleanupTitles()
      })
      folderCleanupState.lastAnalyzedAt = Date.now()
    }
    await persistFolderCleanupState()
  } catch (error) {
    await syncRemovedSplitFolders()
    const detail = error instanceof Error ? error.message : '请重新读取目录。'
    const warningSuffix = splitRefWarning ? `；且${splitRefWarning}` : ''
    folderCleanupState.statusMessage = completed
      ? `已撤销拆分，但记录保存或目录刷新失败：${detail}${warningSuffix}`
      : `撤销拆分中断：${detail}${warningSuffix} 已移回的书签会保留。`
  } finally {
    folderCleanupState.executing = false
    callbacks.renderAvailabilitySection()
    renderFolderCleanupSection(callbacks)
  }
}

async function restoreSplitUndoMove(move: FolderCleanupSplitUndoMove) {
  const current = await getBookmarkById(move.bookmarkId)
  if (!current || current.parentId !== move.toFolderId) return false
  if (!move.fromParentId) {
    throw new Error(`书签 ${move.bookmarkId} 缺少原父级，无法撤销。`)
  }

  if (Number.isFinite(move.fromIndex)) {
    try {
      await moveBookmark(move.bookmarkId, move.fromParentId, move.fromIndex)
      return true
    } catch {
      await moveBookmark(move.bookmarkId, move.fromParentId)
      return true
    }
  }

  await moveBookmark(move.bookmarkId, move.fromParentId)
  return true
}

function sortSplitUndoMoves(moves: FolderCleanupSplitUndoMove[]): FolderCleanupSplitUndoMove[] {
  return moves.slice().sort((left, right) => (
    String(left.fromParentId).localeCompare(String(right.fromParentId), 'zh-CN') ||
    (Number(left.fromIndex) || 0) - (Number(right.fromIndex) || 0)
  ))
}

async function removeEmptySplitFolders(
  folderIds: string[],
  removedFolderIds: string[]
): Promise<number> {
  const roots = await getBookmarkTree()
  let retainedFolderCount = 0

  await runFolderCleanupSequentially(folderIds, async (folderId) => {
    const node = findBookmarkTreeNode(roots, folderId)
    if (!node) {
      return
    }
    if (node.url || (node.children || []).length > 0) {
      retainedFolderCount += 1
      return
    }
    await removeBookmark(folderId)
    removedFolderIds.push(folderId)
  })

  return retainedFolderCount
}

function runFolderCleanupSequentially<T>(items: T[], task: (item: T, index: number) => Promise<void>): Promise<void> {
  return items.reduce<Promise<void>>((chain, item, index) => {
    return chain.then(() => task(item, index))
  }, Promise.resolve())
}

function findBookmarkTreeNode(
  nodes: chrome.bookmarks.BookmarkTreeNode[],
  targetId: string
): chrome.bookmarks.BookmarkTreeNode | null {
  const queue = nodes.slice()
  while (queue.length) {
    const node = queue.shift()
    if (!node) {
      continue
    }
    if (String(node.id) === String(targetId)) {
      return node
    }
    queue.push(...(node.children || []))
  }
  return null
}

export function toggleFolderCleanupPreview(suggestionId, callbacks: FolderCleanupCallbacks) {
  const normalizedSuggestionId = String(suggestionId || '').trim()
  if (!normalizedSuggestionId) {
    return
  }

  folderCleanupState.selectedSuggestionId =
    folderCleanupState.selectedSuggestionId === normalizedSuggestionId ? '' : normalizedSuggestionId
  renderFolderCleanupSection(callbacks)
}

export async function undoFolderCleanupSplitAction(callbacks: FolderCleanupCallbacks) {
  await handleSplitUndoClick(callbacks)
}

function getReservedFolderCleanupTitles(): string[] {
  const inboxTitle = String(managerState.inboxSettings?.folderTitle || '').trim()
  return inboxTitle ? [inboxTitle] : []
}

function getConfirmLabel(operation: FolderCleanupOperationKind): string {
  if (operation === 'delete') {
    return '删除文件夹'
  }
  if (operation === 'merge') {
    return '合并文件夹'
  }
  if (operation === 'split') {
    return '拆分文件夹'
  }
  return '移动书签'
}

function getConfirmTitle(suggestion: FolderCleanupSuggestion): string {
  return `${getConfirmLabel(suggestion.operation)}？`
}

function getConfirmCopy(suggestion: FolderCleanupSuggestion): string {
  const target = suggestion.targetFolderId
    ? suggestion.folders.find((folder) => folder.id === suggestion.targetFolderId)?.path || '目标文件夹'
    : ''
  return [
    suggestion.summary,
    target ? `目标：${target}` : '',
    `涉及 ${suggestion.folderIds.length} 个文件夹、${suggestion.bookmarkIds.length} 个书签。执行前会自动备份。`
  ].filter(Boolean).join('\n')
}

async function persistFolderCleanupState() {
  await setLocalStorage({
    [STORAGE_KEYS.folderCleanupState]: {
      version: 1,
      lastAnalyzedAt: folderCleanupState.lastAnalyzedAt,
      statusMessage: folderCleanupState.statusMessage,
      lastSplitUndo: folderCleanupState.lastSplitUndo
    }
  })
}

function sanitizeFolderTitle(title: string): string {
  return String(title || '').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || '拆分分组'
}
