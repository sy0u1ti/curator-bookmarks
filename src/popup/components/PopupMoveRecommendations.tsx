import { scrollAreaRef } from '../../ui/base/scroll-area'
import { useEffect } from 'react'
import type { RecommendedFolderItem } from '../../shared/folder-recommendations'
import { Button } from '../../ui/base/Button'
import { Icon } from '../../ui/icons/Icon'

export interface PopupMoveRecommendationsProps {
  busy: boolean
  items: readonly RecommendedFolderItem[]
  visible: boolean
  onSelect: (folderId: string) => void
}

const pillButtonClass = [
  'inline-flex h-7 max-w-full min-w-0 shrink-0 items-center gap-1.5 rounded-ds-sm border border-ds-border-subtle bg-ds-surface-2 px-2.5 text-xs text-ds-text-primary',
  'transition-[border-color,background-color,color,scale] duration-ds-fast ease-ds-standard',
  'hover:border-ds-border-hover hover:bg-ds-hover',
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1',
  'active:scale-[0.985]',
  'disabled:pointer-events-none disabled:opacity-50',
  '@max-[420px]/popup:px-2'
].join(' ')

export function PopupMoveRecommendations({
  busy,
  items,
  visible,
  onSelect
}: PopupMoveRecommendationsProps) {
  useEffect(() => {
    if (!visible || busy || items.length === 0) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return
      }
      let index = -1
      if (event.code === 'Digit1' || event.key === '1') index = 0
      else if (event.code === 'Digit2' || event.key === '2') index = 1
      else if (event.code === 'Digit3' || event.key === '3') index = 2
      if (index < 0 || index >= items.length) return
      event.preventDefault()
      event.stopPropagation()
      onSelect(items[index].folderId)
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [busy, items, onSelect, visible])

  if (!visible || items.length === 0) {
    return null
  }

  return (
    <div
      ref={scrollAreaRef}
      id="move-recommended-folders"
      role="group"
      aria-label="推荐目标文件夹"
      className="ds-scrollbar flex max-h-[82px] min-w-0 shrink-0 flex-wrap items-center gap-1.5 overflow-y-auto border-b border-ds-border-subtle p-2"
    >
      {items.map((item, index) => (
        <Button
          key={item.folderId}
          type="button"
          className={pillButtonClass}
          disabled={busy}
          title={`${item.path}（${item.reasonLabel} · Alt+${index + 1}）`}
          aria-label={`推荐移动到：${item.title}（${item.reasonLabel}，Alt+${index + 1}）`}
          data-move-recommendation-folder-id={item.folderId}
          data-move-recommendation-reason={item.reason}
          onClick={() => onSelect(item.folderId)}
          unstyled
        >
          <Icon name="Folder" size={13} className="shrink-0 text-ds-text-secondary" aria-hidden="true" />
          <span className="min-w-0 max-w-[140px] truncate font-medium @max-[420px]/popup:max-w-[104px]">
            {item.title}
          </span>
          <span className="shrink-0 text-[11px] text-ds-text-muted">{item.reasonLabel}</span>
        </Button>
      ))}
    </div>
  )
}
