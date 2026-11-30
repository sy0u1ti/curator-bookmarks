import { OptionEmptyState } from './OptionEmptyState.js'
import type { BookmarkAddHistoryEntry } from '../sections/bookmark-add-history.js'
import { BookmarkAddHistoryCard } from './BookmarkAddHistoryCard.js'

export function BookmarkAddHistoryList({ entries }: { entries: BookmarkAddHistoryEntry[] }) {
  if (!entries.length) {
    return (
      <OptionEmptyState
        icon="Sparkles"
        title="还没有 AI 整理记录"
        description="AI 自动整理完成后会记录新增书签的保存位置。"
        actions={[
          { action: 'open-auto-analyze', label: '开启自动分析', variant: 'primary' },
          { action: 'configure-ai', label: '配置 AI 服务', variant: 'secondary' }
        ]}
      />
    )
  }

  return (
    <>
      {entries.map((entry) => (
        <BookmarkAddHistoryCard entry={entry} key={entry.id} />
      ))}
    </>
  )
}
