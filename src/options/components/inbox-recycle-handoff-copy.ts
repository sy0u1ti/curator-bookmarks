import { splitBookmarkPath } from '../../shared/bookmark-path.js'
import type { InboxAnalysisStage } from '../../shared/inbox.js'

export const T14A_HANDOFF_COPY = {
  T14A_RECYCLE_RESTORE_SINGLE_NOTICE:
    '已恢复「{title}」至正式书签（{target}），不会重新进入「待整理」清单。',
  T14A_RECYCLE_RESTORE_SINGLE_FALLBACK:
    '已恢复「{title}」至正式书签；原文件夹已不存在，已自动放入「{target}」（不会回到「待整理」）。',
  T14A_RECYCLE_RESTORE_VIEW_LINK: '在全部书签中查看',
  T14A_RECYCLE_RESTORE_VIEW_FOLDER_LINK: '前往书签管理查看',
  T14A_RECYCLE_RESTORE_INBOX_BOUNDARY_NOTE:
    '从回收站恢复的书签会直接回到正式书签目录，不会重新加入「待整理」工作项。',
  T14A_RECYCLE_BATCH_RESTORE_SUCCESS:
    '已恢复 {restoredCount} 条正式书签至原有目录（不会回到「待整理」）。',
  T14A_RECYCLE_BATCH_RESTORE_WITH_FALLBACK:
    '已恢复 {restoredCount} 条正式书签，其中 {fallbackCount} 条因原文件夹已删除，已自动放入「{target}」（均不会回到「待整理」）。',
  T14A_RECYCLE_BATCH_RESTORE_ALL_FALLBACK:
    '已恢复 {restoredCount} 条正式书签；原文件夹均已删除，已全部自动放入「{target}」（不会回到「待整理」）。',
  T14A_RECYCLE_BATCH_RESTORE_PARTIAL_SKIP:
    '已恢复 {restoredCount} 条正式书签，另有 {skippedCount} 条因原书签仍存在已自动跳过，未重复创建。',
  T14A_RECYCLE_BATCH_RESTORE_INTERRUPTED:
    '批量恢复中断：已提交 {restoredCount} 条正式书签，其余 {remainingCount} 条仍在回收站中，可稍后重试。',
  T14A_INBOX_ANALYZING_MANUAL_MOVE_BTN: '立即移动',
  T14A_INBOX_ANALYZING_SELECT_ARIA: '为正在分析的「{title}」手动选择目标目录',
  T14A_INBOX_ANALYZING_MANUAL_HINT:
    '正在后台分析，你可直接选目录移动；手动移动后，迟到的分析结果不会覆盖你的选择。',
  T14A_INBOX_ANALYZING_MOVE_CONFIRM_TITLE: '立即移动到「{target}」？',
  T14A_INBOX_ANALYZING_MOVE_CONFIRM_DESC:
    '这条书签仍在后台分析中。现在手动移至「{target}」后会立即生效，后台迟到的分析结果不会覆盖你的目录选择。',
  T14A_INBOX_ANALYZING_MOVE_CONFIRM_BTN: '确认立即移动',
  T14A_INBOX_ANALYZING_MOVED_TOAST:
    '已手动移至「{target}」，后台分析完成后不会覆盖本次归类。',
  T14A_INBOX_STATUS_QUEUED:
    '正在排队等待 AI 分析，无需等待即可直接手动选目录移动。',
  T14A_INBOX_STATUS_READING_PAGE:
    '正在读取网页内容以生成整理建议，你可随时手动移动。',
  T14A_INBOX_STATUS_REQUESTING_AI:
    '正在向 AI 请求目录与标签建议，你可随时手动移动。',
  T14A_INBOX_STATUS_ANALYZING_FALLBACK:
    '正在后台分析网页并生成目录建议，无需等待即可手动移动。'
} as const

const ROOT_FOLDER_LABELS = new Map<string, string>([
  ['bookmarks bar', '书签栏'],
  ['other bookmarks', '其他书签'],
  ['mobile bookmarks', '移动设备书签']
])

export function formatRecycleTargetPath(pathOrTitle: unknown): string {
  const segments = splitBookmarkPath(pathOrTitle)
  if (!segments.length) return '书签栏'
  const normalizedRoot = ROOT_FOLDER_LABELS.get(segments[0].toLocaleLowerCase())
  if (normalizedRoot) segments[0] = normalizedRoot
  return segments.join(' / ')
}

function fillCopy(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_token, name: string) => String(values[name]))
}

export function formatRecycleRestoreSingleNotice(title: string, target: string, usedFallback: boolean): string {
  return fillCopy(usedFallback
    ? T14A_HANDOFF_COPY.T14A_RECYCLE_RESTORE_SINGLE_FALLBACK
    : T14A_HANDOFF_COPY.T14A_RECYCLE_RESTORE_SINGLE_NOTICE, { title, target })
}

export function formatRecycleBatchRestoreSuccess(restoredCount: number): string {
  return fillCopy(T14A_HANDOFF_COPY.T14A_RECYCLE_BATCH_RESTORE_SUCCESS, { restoredCount })
}

export function formatRecycleBatchRestoreWithFallback(restoredCount: number, fallbackCount: number, target: string): string {
  return fillCopy(T14A_HANDOFF_COPY.T14A_RECYCLE_BATCH_RESTORE_WITH_FALLBACK, { restoredCount, fallbackCount, target })
}

export function formatRecycleBatchRestoreAllFallback(restoredCount: number, target: string): string {
  return fillCopy(T14A_HANDOFF_COPY.T14A_RECYCLE_BATCH_RESTORE_ALL_FALLBACK, { restoredCount, target })
}

export function formatRecycleBatchRestorePartialSkip(restoredCount: number, skippedCount: number): string {
  return fillCopy(T14A_HANDOFF_COPY.T14A_RECYCLE_BATCH_RESTORE_PARTIAL_SKIP, { restoredCount, skippedCount })
}

export function formatRecycleBatchRestoreInterrupted(restoredCount: number, remainingCount: number): string {
  return fillCopy(T14A_HANDOFF_COPY.T14A_RECYCLE_BATCH_RESTORE_INTERRUPTED, { restoredCount, remainingCount })
}

export function formatInboxAnalyzingSelectAria(title: string): string {
  return fillCopy(T14A_HANDOFF_COPY.T14A_INBOX_ANALYZING_SELECT_ARIA, { title })
}

export function formatInboxAnalyzingMoveConfirmTitle(target: string): string {
  return fillCopy(T14A_HANDOFF_COPY.T14A_INBOX_ANALYZING_MOVE_CONFIRM_TITLE, { target })
}

export function formatInboxAnalyzingMoveConfirmDesc(target: string): string {
  return fillCopy(T14A_HANDOFF_COPY.T14A_INBOX_ANALYZING_MOVE_CONFIRM_DESC, { target })
}

export function formatInboxAnalyzingMovedToast(target: string): string {
  return fillCopy(T14A_HANDOFF_COPY.T14A_INBOX_ANALYZING_MOVED_TOAST, { target })
}

export function formatInboxAnalyzingStage(stage: InboxAnalysisStage | undefined): string {
  if (stage === 'queued') return T14A_HANDOFF_COPY.T14A_INBOX_STATUS_QUEUED
  if (stage === 'reading-page') return T14A_HANDOFF_COPY.T14A_INBOX_STATUS_READING_PAGE
  if (stage === 'requesting-ai') return T14A_HANDOFF_COPY.T14A_INBOX_STATUS_REQUESTING_AI
  return T14A_HANDOFF_COPY.T14A_INBOX_STATUS_ANALYZING_FALLBACK
}
