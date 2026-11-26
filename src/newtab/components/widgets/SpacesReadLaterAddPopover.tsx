import {
  MAX_READ_LATER_TITLE_LENGTH,
  MAX_READ_LATER_URL_LENGTH
} from '../../../shared/read-later'
import { Button } from '../../../ui/base/Button'
import { Input } from '../../../ui/base/Input'
import { Popover } from '../../../ui/base/Popover'
import { Icon } from '../../../ui/icons/Icon'
import { useNewtabWidgetZone } from '../../newtab-widget-layout'
import { NewtabWidgetHeaderButton } from '../NewtabWidgetHeaderButton'
import type { SpacesReadLaterController } from './SpacesReadLaterTab'

export function SpacesReadLaterAddPopover({
  controller
}: {
  controller: SpacesReadLaterController
}) {
  const widgetZone = useNewtabWidgetZone()
  return (
    <Popover
      open={controller.composerOpen && controller.canMutate}
      onOpenChange={(nextOpen) => {
        if (!controller.canMutate) {
          return
        }
        if (nextOpen) {
          controller.setComposerOpen(true)
        } else {
          controller.closeComposer()
        }
      }}
      align="end"
      side={widgetZone === 'footer' ? 'top' : 'bottom'}
      collisionPadding={12}
      sideOffset={8}
      keepMounted={false}
      showArrow={false}
      popupClassName="w-[min(308px,calc(100vw-2rem))] max-w-none gap-2 p-2.5"
      trigger={
        <NewtabWidgetHeaderButton
          ref={controller.addToggleRef}
          id="newtab-read-later-add-toggle"
          active={controller.composerOpen}
          disabled={!controller.canMutate}
          aria-expanded={controller.composerOpen}
          aria-controls="newtab-read-later-composer"
          aria-label={controller.composerOpen ? '收起快速添加表单' : '添加到稍后阅读'}
          title={controller.composerOpen ? '收起' : '暂存网址'}
        >
          <Icon name={controller.composerOpen ? 'X' : 'Plus'} size={13} aria-hidden="true" />
        </NewtabWidgetHeaderButton>
      }
    >
      <form
        id="newtab-read-later-composer"
        onSubmit={controller.handleAddItem}
        className="flex min-w-0 flex-col gap-2"
      >
        <Input
          ref={controller.urlInputRef}
          id="newtab-read-later-url-input"
          size="sm"
          value={controller.draftUrl}
          maxLength={MAX_READ_LATER_URL_LENGTH}
          onChange={(event) => controller.setDraftUrl(event.target.value)}
          onKeyDown={controller.handleComposerKeyDown}
          placeholder="输入网址，如 example.com/post"
          aria-label="稍后阅读网址"
          className="h-8 w-full min-w-0 rounded-ds-sm border-ds-border bg-ds-surface-1 text-xs text-ds-text-primary placeholder:text-ds-text-muted focus:border-ds-focus"
          autoFocus
        />
        <Input
          id="newtab-read-later-title-input"
          size="sm"
          value={controller.draftTitle}
          maxLength={MAX_READ_LATER_TITLE_LENGTH}
          onChange={(event) => controller.setDraftTitle(event.target.value)}
          onKeyDown={controller.handleComposerKeyDown}
          placeholder="标题（可选）"
          aria-label="稍后阅读标题（可选）"
          className="h-8 w-full min-w-0 rounded-ds-sm border-ds-border bg-ds-surface-1 text-xs text-ds-text-primary placeholder:text-ds-text-muted focus:border-ds-focus"
        />
        <div className="flex items-center justify-end gap-1.5 pt-0.5">
          <Button
            type="button"
            unstyled
            onClick={controller.closeComposer}
            className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-ds-sm border border-ds-border bg-ds-surface-1 px-2.5 text-xs font-medium leading-none text-ds-text-secondary transition-colors duration-ds-fast ease-ds-standard hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
          >
            取消
          </Button>
          <Button
            type="submit"
            unstyled
            id="newtab-read-later-submit"
            disabled={!controller.draftUrl.trim()}
            className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-ds-sm border border-ds-accent-line bg-ds-accent-soft px-3 text-xs font-medium leading-none text-ds-accent-text transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40"
          >
            加入
          </Button>
        </div>
      </form>
    </Popover>
  )
}
