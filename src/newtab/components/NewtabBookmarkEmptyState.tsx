import { Button } from '../../ui/base/Button'
import { Icon } from '../../ui/icons/Icon'
import type { EmptyFolderState } from '../newtab-bookmark-content-store'
import { NewtabGlassSurface } from './NewtabGlassSurface'

export function NewtabBookmarkStack({ mark = 'Bookmark' }: { mark?: 'Bookmark' | 'Folder' }) {
  return (
    <div className="newtab-bookmark-stack" aria-hidden="true">
      <span><Icon name="Globe" size={18} /></span>
      <span><Icon name="FileText" size={18} /></span>
      <span><Icon name={mark} size={21} fill="currentColor" /></span>
    </div>
  )
}

export function EmptyFolder({ state, standalone = false }: { state: EmptyFolderState; standalone?: boolean }) {
  const actions = (
    <div className="bookmark-folder-empty-actions flex flex-wrap justify-center gap-2">
      <Button
        variant="primary"
        size={standalone ? 'md' : 'sm'}
        type="button"
        aria-haspopup="dialog"
        data-add-bookmark-folder-id={state.folderId}
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          state.onAddBookmark(event.currentTarget, state.folderId)
        }}
      >
        <Icon name="BookmarkPlus" size={16} aria-hidden="true" />
        添加书签到这里
      </Button>
      <Button
        variant="ghost"
        size={standalone ? 'md' : 'sm'}
        type="button"
        title="打开来源设置并选择已有文件夹"
        onClick={state.onOpenFolderSettings}
      >
        选择现有来源
      </Button>
    </div>
  )
  if (standalone) {
    return (
      <NewtabGlassSurface
        as="section"
        tone="panel"
        className="newtab-state bookmark-folder-empty-state mt-[clamp(12px,9vh,96px)] grid w-[min(420px,100%)] min-w-0 justify-self-center justify-items-center gap-4 rounded-ds-dialog px-5 py-7 text-center"
      >
        <NewtabBookmarkStack mark="Folder" />
        <h2 className="bookmark-folder-empty m-0 text-base font-bold text-[var(--ui-text-primary)]">这个文件夹还没有书签</h2>
        {actions}
      </NewtabGlassSurface>
    )
  }
  return (
    <div className="bookmark-folder-empty-state grid justify-items-start gap-2.5">
      <p className="bookmark-folder-empty mt-1 mb-0 justify-self-start text-xs leading-[1.5] text-[var(--ui-text-primary)]">这个文件夹里还没有书签。</p>
      {actions}
    </div>
  )
}
