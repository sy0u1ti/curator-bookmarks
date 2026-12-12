import { findSupportedFolder, hasClearFolderLead } from '../shared/ai-folder-profiles.js'
import type { AiFolderCandidate } from '../shared/ai-runtime.js'
import { splitBookmarkPath } from '../shared/bookmark-path.js'
import { BOOKMARKS_BAR_ID, ROOT_ID } from '../shared/constants.js'
import type { BookmarkClassification } from '../shared/ai-bookmark-classification.js'
import type { PopupSmartFolderLike } from './smart-classifier.js'
import { getLastPathSegment, normalizeSmartConfidence, normalizeSmartFolderPath } from './smart-text.js'
export interface PopupSmartRecommendation {
  id: string
  kind: string
  folderId?: string
  title: string
  path: string
  reason: string
  confidence: number
  scoreLabel?: string
  [key: string]: unknown
}

export function buildSmartFolderChoices(
  ai: Pick<BookmarkClassification, 'existingFolders' | 'newFolder'> & { alternatives: AiFolderCandidate[]; supportedFolderId?: string },
  live: ReadonlyMap<string, PopupSmartFolderLike>, barId = BOOKMARKS_BAR_ID
) {
  const supported = ai.supportedFolderId ?? findSupportedFolder(ai.alternatives)
  const ratings = new Map(ai.existingFolders.map(item => [item.folderId, item]))
  const existing: Array<PopupSmartRecommendation & { preselect: boolean }> = []
  for (const candidate of ai.alternatives) {
    const folder = live.get(candidate.folderId)
    if (!folder || folder.id === ROOT_ID || folder.unmodifiable === 'managed') continue
    const rating = ratings.get(folder.id), local = candidate.localFit
    const confidence = normalizeSmartConfidence(rating ? rating.confidence : local?.score)
    const preselect = folder.id === supported && confidence >= 0.65 && hasClearFolderLead(ai.existingFolders, folder.id)
    const scoreLabel = rating ? 'AI 匹配度' : '本地匹配度'
    let reason = rating?.reason || local?.reason || '缺少内容依据，作为手动备选。'
    if (rating && !candidate.memberProfile?.bookmark_count) reason = '仅按目录名称和路径估计，暂无成员内容佐证。'
    existing.push({ id: 'folder:' + folder.id, kind: 'existing', folderId: folder.id, title: folder.title,
      path: folder.path || folder.title, confidence, scoreLabel, reason, preselect })
  }
  const newPath = normalizeSmartFolderPath(ai.newFolder?.folderPath)
  const parts = (path: string) => splitBookmarkPath(path).map(part => part.toLowerCase())
  const key = parts(newPath).join('\u0000')
  const bar = live.get(barId)?.title.toLowerCase()
  const absolute = bar && parts(newPath)[0] !== bar ? bar + '\u0000' + key : key
  const duplicates: PopupSmartFolderLike[] = []
  if (newPath) for (const folder of live.values()) {
    const path = parts(folder.path || folder.title).join('\u0000')
    if (path === key || path === absolute) duplicates.push(folder)
  }
  const same = duplicates.length === 1 ? duplicates[0] : null
  if (same && same.id !== ROOT_ID && same.unmodifiable !== 'managed' && !ratings.has(same.id)) {
    const match = existing.find(choice => choice.folderId === same.id)
    const choice = { id: 'folder:' + same.id, kind: 'existing', folderId: same.id, title: same.title, path: same.path || same.title,
      confidence: normalizeSmartConfidence(ai.newFolder.confidence), scoreLabel: 'AI 路径建议', reason: '建议的路径已经存在，可以直接保存，无需新建。', preselect: false }
    if (match) Object.assign(match, choice)
    else existing.push(choice)
  }
  existing.sort((left, right) => Number(right.preselect) - Number(left.preselect) || right.confidence - left.confidence)
  const offerNew = Boolean(newPath && !duplicates.length && existing.length)
  const choices: PopupSmartRecommendation[] = existing.slice(0, offerNew ? 2 : 3)
  const personalMatch = supported && existing.find(choice => choice.folderId === supported)
  if (personalMatch && !choices.includes(personalMatch)) choices[choices.length - 1] = personalMatch
  if (offerNew) choices.push({ id: 'new-folder', kind: 'new', title: getLastPathSegment(newPath), path: newPath,
    confidence: normalizeSmartConfidence(ai.newFolder.confidence), scoreLabel: 'AI 适合度', reason: ai.newFolder.reason || '如需单独归类，可选择新建此目录。' })
  return { choices, selectedId: existing[0]?.preselect ? existing[0].id : '' }
}
