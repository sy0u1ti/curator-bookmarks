import { extractBookmarkFolders } from '../shared/bookmark-tree.js'
import { getFreshBookmarkTree } from '../shared/bookmarks-api.js'
import { classifyBookmarkTagErrorReason } from '../shared/repositories/tag-repository.js'

const MAX_EXTERNAL_IMPORT_FILE_MB = 20
const MAX_EXTERNAL_IMPORT_FILE_BYTES = MAX_EXTERNAL_IMPORT_FILE_MB * 1024 * 1024

export const T10B_IMPORT_PREVIEW_TITLE = '确认导入外部书签'
const T10B_IMPORT_PREVIEW_SUMMARY =
  '共识别 {count} 条书签，将导入到「{target}」（其中 {duplicateCount} 条与现有书签重复，默认跳过不覆盖，仅补全缺失的标签或笔记）。正式写入前会自动创建一个本地恢复点，随时可回退。'
/** @esbuild-test */
export const T10B_IMPORT_PREVIEW_SUMMARY_NO_DUP =
  '共识别 {count} 条新书签，将导入到「{target}」（未发现重复项）。正式写入前会自动创建一个本地恢复点，随时可回退。'
export const T10B_IMPORT_PREVIEW_RECOVERY_NOTE =
  '正式写入前会自动创建本地恢复点；重复链接不会覆盖原书签，仅补全缺失的标签与笔记。'
export const T10B_IMPORT_PREVIEW_METRIC_COUNT = '识别条目'
export const T10B_IMPORT_PREVIEW_METRIC_TARGET = '目标文件夹'
export const T10B_IMPORT_PREVIEW_METRIC_DUPLICATE = '重复项（跳过）'
const T10B_IMPORT_PREVIEW_CONFIRM = '确认导入（{count} 条）'
export const T10B_IMPORT_PREVIEW_CONFIRM_BUSY = '正在导入…'
export const T10B_IMPORT_PREVIEW_CANCEL = '取消'
export const T10B_IMPORT_PREVIEW_CLOSE_ARIA = '关闭外部书签导入预览'
export const T10B_IMPORT_PREVIEW_INTRO =
  '支持 Pocket、Omnivore、Karakeep、Raindrop、浏览器 HTML、CSV 与 Markdown 导出文件；确认前可核对条目数、重复项与导入目录。'
export const T10B_IMPORT_PREVIEW_PICK_PROMPT = '选择要导入的外部书签文件'
export const T10B_IMPORT_PREVIEW_TARGET_PLACEHOLDER = '选择目标文件夹'
export const T10B_IMPORT_PREVIEW_TARGET_SEARCH_PLACEHOLDER = '搜索目标文件夹…'
export const T10B_IMPORT_PREVIEW_STATS_ARIA = '外部书签导入统计'
const T10B_IMPORT_PREVIEW_SUMMARY_FILE_DUP =
  '共识别 {count} 条书签，将导入到「{target}」，其中 {fileDuplicateCount} 条为文件内重复链接，导入时自动去重；正式写入前自动创建本地恢复点，随时可回退。'
const T10B_IMPORT_PREVIEW_SUMMARY_BOTH_DUP =
  '共识别 {count} 条书签，将导入到「{target}」，其中 {existingDuplicateCount} 条与现有书签重复（默认跳过不覆盖，仅补全缺失的标签/笔记），{fileDuplicateCount} 条为文件内重复链接（导入时自动去重）；正式写入前自动创建本地恢复点，随时可回退。'
export const T10B_IMPORT_PREVIEW_NO_WRITABLE_FOLDER =
  '未找到任何可写入的目标书签文件夹，请先在浏览器中保留至少一个普通书签文件夹后重试。'
export const T10B_IMPORT_PREVIEW_LOAD_FOLDERS_FAILED =
  '无法读取浏览器目标文件夹，请稍后重试或重新打开设置页。'
export const T10B_IMPORT_PREVIEW_READ_FILE_FAILED =
  '读取或解析外部书签文件失败，请确认文件完整且为受支持的导出格式后重试。'
/** @esbuild-test */
export const T10B_IMPORT_PREVIEW_FILE_TOO_LARGE =
  '文件体积超过 {maxMb} MB 上限，请拆分后再导入。'
export const T10B_IMPORT_PREVIEW_TARGET_INVALID =
  '所选目标文件夹已不存在、已被删除或受浏览器管理不可写入，未写入任何书签；请重新选择目标文件夹。'
export const T10B_IMPORT_PREVIEW_TARGET_INVALID_DISCARD_UNCONFIRMED =
  '所选目标文件夹已不存在、已被删除或受浏览器管理不可写入，已中止导入且未写入任何书签；但撤回暂存的自动恢复点尚未确认完成，请重新选择目标文件夹，并可在恢复点列表中核对。'
export const T10B_IMPORT_PREVIEW_BUSY_CONFLICT =
  '当前已有其他备份或外部书签导入任务正在进行，未开始本次导入；请等待其完成后再试。'
const T10B_IMPORT_PREVIEW_LOCK_UNAVAILABLE =
  '当前浏览器环境暂时无法启用并发写入保护，已中止导入且未写入任何书签；请刷新或重新打开设置页后重试。'
export const T10B_IMPORT_PREVIEW_WRITE_FAILED =
  '外部书签导入失败，未写入任何书签或标签/笔记；请检查目标文件夹状态后重试。'
/** @esbuild-test */
export const T10B_IMPORT_PREVIEW_PARTIAL_WRITE_FAILED =
  '已写入 {importedCount} 条书签，但后续写入中断；{recoveryNote}。'
/** @esbuild-test */
export const T10B_IMPORT_PREVIEW_PARTIAL_BACKFILL_FAILED =
  '未新增书签，仅已补全 {enrichedCount} 条已有书签的标签或笔记，但后续写入中断；{recoveryNote}。'
/** @esbuild-test */
export const T10B_IMPORT_PREVIEW_PARTIAL_MIXED_FAILED =
  '已新增 {importedCount} 条书签并补全 {enrichedCount} 条已有书签的标签或笔记，但后续写入中断；{recoveryNote}。'
/** @esbuild-test */
export const T10B_IMPORT_PREVIEW_RECOVERY_POINT_SAVED = '自动恢复点已保存，可随时回退'
export const T10B_IMPORT_PREVIEW_RECOVERY_POINT_UNCONFIRMED =
  '自动恢复点尚未确认完成，请先核对书签后再决定是否重新导入'

function interpolateCopy(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match
  )
}

export interface ExternalImportDuplicateSummaryCounts {
  existingDuplicateCount: number
  fileDuplicateCount: number
}

export function formatExternalImportPreviewSummary(
  totalCount: number,
  duplicates: number | ExternalImportDuplicateSummaryCounts,
  target: string
): string {
  const existingDuplicateCount = typeof duplicates === 'number'
    ? duplicates
    : Math.max(0, duplicates.existingDuplicateCount)
  const fileDuplicateCount = typeof duplicates === 'number'
    ? 0
    : Math.max(0, duplicates.fileDuplicateCount)

  if (existingDuplicateCount > 0 && fileDuplicateCount > 0) {
    return interpolateCopy(T10B_IMPORT_PREVIEW_SUMMARY_BOTH_DUP, {
      count: totalCount,
      target,
      existingDuplicateCount,
      fileDuplicateCount
    })
  }
  if (existingDuplicateCount > 0) {
    return interpolateCopy(T10B_IMPORT_PREVIEW_SUMMARY, {
      count: totalCount,
      target,
      duplicateCount: existingDuplicateCount
    })
  }
  if (fileDuplicateCount > 0) {
    return interpolateCopy(T10B_IMPORT_PREVIEW_SUMMARY_FILE_DUP, {
      count: totalCount,
      target,
      fileDuplicateCount
    })
  }
  return interpolateCopy(T10B_IMPORT_PREVIEW_SUMMARY_NO_DUP, {
    count: totalCount,
    target
  })
}

export function formatExternalImportConfirmLabel(count: number): string {
  return interpolateCopy(T10B_IMPORT_PREVIEW_CONFIRM, { count })
}

function formatExternalImportFileTooLarge(maxMb: number = MAX_EXTERNAL_IMPORT_FILE_MB): string {
  return interpolateCopy(T10B_IMPORT_PREVIEW_FILE_TOO_LARGE, { maxMb })
}

export function formatExternalImportPartialWriteFailed(
  counts: number | { importedCount: number; enrichedCount?: number },
  recoveryPointSaved: boolean
): string {
  const importedCount = typeof counts === 'number' ? Math.max(0, counts) : Math.max(0, counts.importedCount)
  const enrichedCount = typeof counts === 'number' ? 0 : Math.max(0, counts.enrichedCount ?? 0)
  const recoveryNote = recoveryPointSaved
    ? T10B_IMPORT_PREVIEW_RECOVERY_POINT_SAVED
    : T10B_IMPORT_PREVIEW_RECOVERY_POINT_UNCONFIRMED
  if (importedCount > 0 && enrichedCount > 0) {
    return interpolateCopy(T10B_IMPORT_PREVIEW_PARTIAL_MIXED_FAILED, {
      importedCount,
      enrichedCount,
      recoveryNote
    })
  }
  if (importedCount === 0 && enrichedCount > 0) {
    return interpolateCopy(T10B_IMPORT_PREVIEW_PARTIAL_BACKFILL_FAILED, {
      enrichedCount,
      recoveryNote
    })
  }
  return interpolateCopy(T10B_IMPORT_PREVIEW_PARTIAL_WRITE_FAILED, {
    importedCount,
    recoveryNote
  })
}

/** @esbuild-test */
export class ExternalImportFileTooLargeError extends Error {
  readonly code = 'file-too-large' as const

  constructor(maxMb: number = MAX_EXTERNAL_IMPORT_FILE_MB) {
    super(formatExternalImportFileTooLarge(maxMb))
    this.name = 'ExternalImportFileTooLargeError'
  }
}

export class ExternalImportTreeLoadError extends Error {
  readonly code = 'load-folders-failed' as const

  constructor(cause?: unknown) {
    super(T10B_IMPORT_PREVIEW_LOAD_FOLDERS_FAILED, cause !== undefined ? { cause } : undefined)
    this.name = 'ExternalImportTreeLoadError'
  }
}

function validateExternalImportFileSize(file: Pick<File, 'size'> | null | undefined): void {
  if (typeof file?.size === 'number' && file.size > MAX_EXTERNAL_IMPORT_FILE_BYTES) {
    throw new ExternalImportFileTooLargeError(MAX_EXTERNAL_IMPORT_FILE_MB)
  }
}

export async function readExternalImportFileText(
  file: Pick<File, 'size' | 'text'>
): Promise<string> {
  validateExternalImportFileSize(file)
  if (typeof file.text === 'function') {
    return await file.text()
  }
  throw new Error('File.text unavailable')
}

export function classifyExternalImportPreviewError(
  error: unknown,
  file?: Pick<File, 'size'> | null
): { kind: 'folder-load' | 'file'; message: string } {
  if (error instanceof ExternalImportTreeLoadError) {
    return { kind: 'folder-load', message: T10B_IMPORT_PREVIEW_LOAD_FOLDERS_FAILED }
  }
  if (
    error instanceof ExternalImportFileTooLargeError ||
    (typeof file?.size === 'number' && file.size > MAX_EXTERNAL_IMPORT_FILE_BYTES)
  ) {
    return { kind: 'file', message: formatExternalImportFileTooLarge(MAX_EXTERNAL_IMPORT_FILE_MB) }
  }
  return { kind: 'file', message: T10B_IMPORT_PREVIEW_READ_FILE_FAILED }
}

export function mapExternalImportReadError(
  error: unknown,
  file?: Pick<File, 'size'> | null
): string {
  return classifyExternalImportPreviewError(error, file).message
}

export interface ExternalImportDialogErrors {
  targetError: string
  /** Reading the folder list failed. */
  folderLoadError: string
  /** Reading the tree for the file preview failed; the folder list loads beside it and must not clear this. */
  previewLoadError: string
  submitError: string
  fileError: string
}

export type ExternalImportDialogErrorAction =
  | { type: 'reset' }
  | { type: 'folder-refresh-start'; mode: 'initial' | 'preserve' }
  | { type: 'folder-refresh-ok' }
  | { type: 'folder-refresh-failed'; message: string }
  | { type: 'select-target-folder' }
  | { type: 'pick-file-start' }
  | { type: 'preview-failed'; kind: 'folder-load' | 'file'; message: string }
  | { type: 'submit-start' }
  | { type: 'submit-failed'; errorCode: string | null; message: string }

export function createEmptyExternalImportDialogErrors(): ExternalImportDialogErrors {
  return { targetError: '', folderLoadError: '', previewLoadError: '', submitError: '', fileError: '' }
}

export function reduceExternalImportDialogErrors(
  state: ExternalImportDialogErrors,
  action: ExternalImportDialogErrorAction
): ExternalImportDialogErrors {
  switch (action.type) {
    case 'reset':
      return createEmptyExternalImportDialogErrors()
    case 'folder-refresh-start':
      return action.mode === 'initial'
        ? { ...state, targetError: '', folderLoadError: '' }
        : { ...state, folderLoadError: '' }
    case 'folder-refresh-ok':
      return { ...state, folderLoadError: '' }
    case 'folder-refresh-failed':
      return { ...state, folderLoadError: action.message }
    case 'select-target-folder':
      return { ...state, targetError: '', folderLoadError: '' }
    case 'pick-file-start':
      return { ...state, previewLoadError: '', fileError: '', submitError: '' }
    case 'preview-failed':
      return action.kind === 'folder-load'
        ? { ...state, previewLoadError: action.message, fileError: '' }
        : { ...state, fileError: action.message }
    case 'submit-start':
      return { ...state, submitError: '' }
    case 'submit-failed':
      return action.errorCode === 'target-invalid'
        ? { ...state, targetError: action.message, submitError: '' }
        : { ...state, submitError: action.message }
  }
}

export function getExternalImportDialogDisplayError(state: ExternalImportDialogErrors): string {
  return state.targetError || state.folderLoadError || state.previewLoadError || state.submitError || state.fileError
}

export interface ExternalImportTargetFolderOption {
  id: string
  title: string
  path: string
}

export function formatExternalImportFolderTitle(nowMs: number = Date.now()): string {
  const nowDate = new Date(nowMs)
  const dateLabel = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, '0')}-${String(nowDate.getDate()).padStart(2, '0')}`
  return `外部导入 ${dateLabel}`
}

export function formatExternalImportTargetDisplay(
  parentPath: string,
  nowMs: number = Date.now()
): string {
  const folderTitle = formatExternalImportFolderTitle(nowMs)
  const normalizedParent = parentPath.trim()
  return normalizedParent ? `${normalizedParent} / ${folderTitle}` : folderTitle
}

export function buildExternalImportTargetFolderOptions(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[]
): {
  options: ExternalImportTargetFolderOption[]
  defaultFolderId: string
} {
  const seen = new Set<string>()
  const options: ExternalImportTargetFolderOption[] = []
  for (const rootNode of tree) {
    const { folders } = extractBookmarkFolders(rootNode)
    for (const folder of folders) {
      if (folder.unmodifiable === 'managed' || !folder.id || seen.has(folder.id)) {
        continue
      }
      seen.add(folder.id)
      options.push({
        id: folder.id,
        title: folder.title,
        path: folder.path || folder.title
      })
    }
  }
  const defaultFolder = options.find((item) => item.id === '2') || options[0] || null
  return {
    options,
    defaultFolderId: defaultFolder?.id || ''
  }
}

export async function loadExternalImportTargetFolderOptions(
  deps: { getBookmarkTree?: typeof getFreshBookmarkTree } = {}
): Promise<{
  options: ExternalImportTargetFolderOption[]
  defaultFolderId: string
}> {
  const readTree = deps.getBookmarkTree ?? getFreshBookmarkTree
  return buildExternalImportTargetFolderOptions(await readTree())
}

export function resolveRefreshedTargetFolderId({
  mode,
  currentId,
  options,
  defaultFolderId
}: {
  mode: 'initial' | 'preserve'
  currentId: string
  options: readonly ExternalImportTargetFolderOption[]
  defaultFolderId: string
}): string {
  if (mode === 'initial') {
    return options.some((item) => item.id === defaultFolderId) ? defaultFolderId : ''
  }
  if (!currentId) {
    return ''
  }
  return options.some((item) => item.id === currentId) ? currentId : ''
}

const EXTERNAL_IMPORT_LOCK_NAME = 'curator:external-bookmark-import:v1'

export function describeExternalImportLockFailure(
  reason: 'busy' | 'unavailable'
): { status: string; errorCode: 'busy-conflict' | 'lock-unavailable' } {
  return reason === 'busy'
    ? { status: T10B_IMPORT_PREVIEW_BUSY_CONFLICT, errorCode: 'busy-conflict' }
    : { status: T10B_IMPORT_PREVIEW_LOCK_UNAVAILABLE, errorCode: 'lock-unavailable' }
}

export async function withExternalBookmarkImportExclusiveLock<T>(
  work: () => Promise<T>
): Promise<{ acquired: true; value: T } | { acquired: false; reason: 'busy' | 'unavailable' }> {
  let workEntered = false
  try {
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
    if (typeof locks?.request !== 'function') {
      console.warn('[Curator] 浏览器互斥锁不可用，已阻止外部书签导入', {
        stage: 'acquire-import-lock',
        reason: 'locks-unavailable'
      })
      return { acquired: false, reason: 'unavailable' }
    }
    return await locks.request(
      EXTERNAL_IMPORT_LOCK_NAME,
      { mode: 'exclusive', ifAvailable: true },
      async (lock) => {
        if (!lock) {
          return { acquired: false as const, reason: 'busy' as const }
        }
        workEntered = true
        const value = await work()
        return { acquired: true as const, value }
      }
    )
  } catch (error) {
    if (workEntered) {
      throw error
    }
    console.warn('[Curator] 请求外部书签导入互斥锁失败，已安全中止', {
      stage: 'acquire-import-lock',
      reason: classifyBookmarkTagErrorReason(error, { allowGenericErrorNames: true, fallback: 'unknown-error' })
    })
    return { acquired: false, reason: 'unavailable' }
  }
}
