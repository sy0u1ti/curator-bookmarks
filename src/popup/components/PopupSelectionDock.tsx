import { Button } from '../../ui/base/Button'
import { Icon } from '../../ui/icons/Icon'
import type { PopupSelectionViewModel } from './PopupViewModels'

export interface PopupSelectionDockHandlers {
  onBatchAddReadLaterSelected?: () => void
  onBatchCopyMarkdownSelected?: () => void
  onBatchDeleteSelected?: () => void
  onBatchMoveSelected?: (returnFocusElement?: HTMLElement | null) => void
  onBatchOpenGroupSelected?: () => void
  onBatchTagSelected?: (returnFocusElement?: HTMLElement | null) => void
  onSelectionModeChange?: (active: boolean) => void
  onToggleSelectAll?: () => void
}

const exitIconActionClass = [
  'inline-flex h-[var(--ds-control-icon-sm)] min-h-[var(--ds-control-icon-sm)] w-[var(--ds-control-icon-sm)] min-w-[var(--ds-control-icon-sm)]',
  'flex-none cursor-pointer items-center justify-center rounded-ds-sm border-0 bg-transparent p-0 text-ds-text-secondary outline-none',
  'transition-[background-color,color,scale] duration-ds-fast ease-ds-standard',
  'hover:bg-ds-active hover:text-ds-text-primary active:scale-ds-press',
  'focus-visible:bg-ds-active focus-visible:text-ds-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1',
  'disabled:cursor-default disabled:opacity-45'
].join(' ')

export function PopupSelectionDock({
  handlers,
  selection
}: {
  handlers?: PopupSelectionDockHandlers
  selection: PopupSelectionViewModel
}) {
  const hasSelected = selection.selectedCount > 0

  return (
    <div
      id="popup-selection-dock"
      className="popup-selection-dock"
      role="region"
      aria-label="书签批量操作"
    >
      <span className="popup-selection-dock-count" aria-live="polite">
        {hasSelected ? (
          <>
            <span className="@max-[480px]/popup:hidden">已选 </span>
            <strong className="t-number-value font-semibold text-ds-text-primary">{selection.selectedCount}</strong>
            <span className="@max-[480px]/popup:hidden"> 项</span>
          </>
        ) : (
          <>
            <span className="@max-[480px]/popup:hidden">点选或拖滑选择</span>
            <span className="hidden @max-[480px]/popup:inline">0</span>
          </>
        )}
      </span>
      <div className="flex flex-none items-center gap-1.5 @max-[480px]/popup:gap-1">
        <Button
          id="popup-selection-toggle-all"
          className="popup-selection-dock-btn popup-selection-dock-secondary"
          type="button"
          aria-label={selection.allSelected ? '取消全选' : '全选当前列表'}
          title={selection.allSelected ? '取消全选' : '全选'}
          disabled={selection.busy || selection.totalCount === 0}
          onClick={() => handlers?.onToggleSelectAll?.()}
          unstyled
        >
          {selection.allSelected ? '取消' : '全选'}
        </Button>
        <Button
          id="popup-selection-open-group"
          className="popup-selection-dock-btn popup-selection-dock-secondary"
          type="button"
          aria-label="在标签页组中打开已选书签"
          title="在标签页组中打开已选书签 (G)"
          disabled={selection.busy || !hasSelected}
          onClick={() => handlers?.onBatchOpenGroupSelected?.()}
          unstyled
        >
          <Icon name="Layers" size={13} aria-hidden="true" />
          <span className="@max-[860px]/popup:hidden">成组打开</span>
        </Button>
        <Button
          id="popup-selection-read-later"
          className="popup-selection-dock-btn popup-selection-dock-secondary"
          type="button"
          aria-label="批量加入稍后阅读"
          title="批量加入稍后阅读"
          disabled={selection.busy || !hasSelected}
          onClick={() => handlers?.onBatchAddReadLaterSelected?.()}
          unstyled
        >
          <Icon name="Clock" size={13} aria-hidden="true" />
          <span className="@max-[860px]/popup:hidden">稍后读</span>
        </Button>
        <Button
          id="popup-selection-copy-markdown"
          className="popup-selection-dock-btn popup-selection-dock-secondary"
          type="button"
          aria-label="复制已选书签为 Markdown"
          title="复制已选书签为 Markdown"
          disabled={selection.busy || !hasSelected}
          onClick={() => handlers?.onBatchCopyMarkdownSelected?.()}
          unstyled
        >
          <Icon name="FileText" size={13} aria-hidden="true" />
          <span className="@max-[860px]/popup:hidden">复制 MD</span>
        </Button>
        <Button
          id="popup-selection-tag"
          className="popup-selection-dock-btn popup-selection-dock-secondary"
          type="button"
          aria-label="为已选书签批量添加标签"
          title="批量添加标签"
          disabled={selection.busy || !hasSelected}
          onClick={(event) => handlers?.onBatchTagSelected?.(event.currentTarget)}
          unstyled
        >
          <Icon name="Tag" size={13} aria-hidden="true" />
          <span className="@max-[860px]/popup:hidden">标签</span>
        </Button>
        <Button
          id="popup-selection-move"
          className="popup-selection-dock-btn popup-selection-dock-primary"
          type="button"
          aria-label="移动已选书签到文件夹"
          title="移动到…"
          disabled={selection.busy || !hasSelected}
          onClick={(event) => handlers?.onBatchMoveSelected?.(event.currentTarget)}
          unstyled
        >
          <Icon name="Move" size={13} aria-hidden="true" />
          <span className="@max-[480px]/popup:hidden">移动</span>
        </Button>
        <Button
          id="popup-selection-delete"
          className="popup-selection-dock-btn popup-selection-dock-danger"
          type="button"
          aria-label="删除已选书签"
          title="删除已选书签"
          disabled={selection.busy || !hasSelected}
          onClick={() => handlers?.onBatchDeleteSelected?.()}
          unstyled
        >
          <Icon name="Trash2" size={13} aria-hidden="true" />
          <span className="@max-[480px]/popup:hidden">删除</span>
        </Button>
        <Button
          id="popup-selection-exit"
          className={exitIconActionClass}
          type="button"
          aria-label="退出多选"
          title="退出多选 (Esc)"
          disabled={selection.busy}
          onClick={() => handlers?.onSelectionModeChange?.(false)}
          unstyled
        >
          <Icon name="X" size={14} aria-hidden="true" />
        </Button>
      </div>
    </div>
  )
}
