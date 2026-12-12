import { hasClearFolderLead } from '../shared/ai-folder-profiles.js'
import { splitAiFolderPath } from '../shared/ai-text.js'
import type { BookmarkClassification } from '../shared/ai-bookmark-classification.js'
import { meetsAiConfidenceThreshold } from '../shared/ai-task-contracts.js'
import type { InboxSettings } from '../shared/inbox.js'
import type { FolderRecord } from '../shared/types.js'
import type { PageContentContext } from '../options/sections/content-extraction.js'

const MIN_CONFIDENCE = 0.72
const MIN_CONTENT_LENGTH = 420
const MIN_NEW_FOLDER_CONFIDENCE = 0.65

export interface AutoFolderRecommendation {
  kind: 'existing' | 'new'
  folderId: string
  title: string
  path: string
  confidence: number
  reason: string
}

export function chooseAutoFolderRecommendation(
  result: Pick<BookmarkClassification, 'existingFolders' | 'newFolder'>,
  folderMap: ReadonlyMap<string, FolderRecord>
): AutoFolderRecommendation | null {
  let best = result.existingFolders[0]
  for (const suggestion of result.existingFolders) {
    if (suggestion.confidence > best.confidence) best = suggestion
  }
  if (best) {
    const folder = folderMap.get(best.folderId)
    if (!folder || folder.unmodifiable === 'managed') return null
    return {
      kind: 'existing',
      folderId: folder.id,
      title: folder.title,
      path: folder.path || folder.title,
      confidence: best.confidence,
      reason: best.reason
    }
  }

  const proposed = result.newFolder
  if (!proposed || !meetsAiConfidenceThreshold(proposed.confidence, MIN_NEW_FOLDER_CONFIDENCE)) return null
  const segments = splitAiFolderPath(proposed.folderPath)
  const title = segments.at(-1)
  if (!title) return null
  return {
    kind: 'new',
    folderId: '',
    title,
    path: segments.join(' / '),
    confidence: proposed.confidence,
    reason: proposed.reason
  }
}

export function folderReviewReason(
  recommendation: AutoFolderRecommendation,
  result: Pick<BookmarkClassification, 'existingFolders'>,
  supported: FolderRecord | undefined
): string {
  if (!supported) return '已有收藏不足以判断唯一的归类位置'
  if (recommendation.kind === 'existing') {
    if (recommendation.folderId !== supported.id) return 'AI 建议与已有收藏的分类习惯不一致'
    if (!hasClearFolderLead(result.existingFolders, supported.id)) return '多个文件夹的 AI 匹配度过于接近'
    return ''
  }
  const parentPath = splitAiFolderPath(recommendation.path).slice(0, -1).join(' / ')
  if (supported.depth < 2 || !supported.folderCount || parentPath !== supported.path) {
    return '新路径不符合已有目录的分层方式'
  }
  return ''
}

export function planAutoOrganization(
  confidence: number,
  folderConfidence: number,
  page: Pick<PageContentContext, 'extractionStatus' | 'contentLength' | 'mainText'>,
  inbox: Pick<InboxSettings, 'autoMoveToRecommendedFolder' | 'tagOnlyNoAutoMove' | 'minAutoMoveConfidence'> | null,
  reviewReason = ''
) {
  if (inbox && (!inbox.autoMoveToRecommendedFolder || inbox.tagOnlyNoAutoMove)) {
    return { move: false, rename: false, blockReason: '' }
  }
  if (reviewReason) return { move: false, rename: false, blockReason: reviewReason }
  const minimum = inbox?.minAutoMoveConfidence ?? MIN_CONFIDENCE
  const confident = meetsAiConfidenceThreshold(confidence, minimum) &&
    meetsAiConfidenceThreshold(folderConfidence, minimum)
  const length = Math.max(Number(page.contentLength) || 0, page.mainText?.length || 0)
  const reliable = ['ok', 'remote', 'combined'].includes(page.extractionStatus) && length >= MIN_CONTENT_LENGTH
  let blockReason = ''
  if (!confident) blockReason = 'AI 或文件夹建议置信度低于 ' + Math.round(minimum * 100) + '%'
  else if (!reliable) blockReason = '网页正文抽取质量不足'
  const move = !blockReason
  return { move, rename: move && meetsAiConfidenceThreshold(confidence, MIN_CONFIDENCE), blockReason }
}

export function getAutoBookmarkMutationConflict(
  analyzed: chrome.bookmarks.BookmarkTreeNode,
  latest: chrome.bookmarks.BookmarkTreeNode
): string {
  const changedFields: string[] = []
  if (latest.url?.trim() !== analyzed.url?.trim()) changedFields.push('网址')
  if (latest.title !== analyzed.title) changedFields.push('标题')
  if (latest.parentId !== analyzed.parentId) changedFields.push('所在文件夹')
  return changedFields.length ? '分析期间书签的' + changedFields.join('、') + '已被修改。' : ''
}
