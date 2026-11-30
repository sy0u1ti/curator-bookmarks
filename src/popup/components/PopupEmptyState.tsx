import { AiSetupPrompt } from '../../ui/ai/AiSetupPrompt'
import { Button } from '../../ui/base/Button'
import { EmptyState } from '../../ui/base/EmptyState'
import type { IconName } from '../../ui/icons/Icon'
import type { PopupEmptyStateViewModel } from './PopupViewModels'

const EMPTY_STATE_CLASS = [
  'grid max-w-[320px] justify-items-center gap-2',
  '[&_.ai-setup-prompt-copy]:grid',
  '[&_.ai-setup-prompt-copy]:justify-items-center',
  '[&_.ai-setup-prompt-copy]:gap-2',
  '[&_.ai-setup-prompt-actions]:mt-1',
  '[&_.ai-setup-prompt-actions]:flex',
  '[&_.ai-setup-prompt-actions]:flex-wrap',
  '[&_.ai-setup-prompt-actions]:justify-center',
  '[&_.ai-setup-prompt-actions]:gap-2'
].join(' ')

const EMPTY_TITLE_CLASS = 'm-0 text-[13px] font-[750] [color:var(--ds-text-primary)] [text-wrap:balance]'
const EMPTY_HINT_CLASS = 'm-0 [color:var(--ds-text-secondary)] [text-wrap:pretty]'
const EMPTY_ACTION_BASE_CLASS = [
  'inline-flex min-h-7 items-center justify-center rounded-ds-sm border px-3 text-xs font-bold',
  'transition-[background-color,border-color,color,scale] duration-[var(--duration-quick)] ease-ds-standard',
  'active:scale-[0.98]'
].join(' ')
const EMPTY_SECONDARY_ACTION_CLASS = [
  'border-ds-border bg-ds-surface-2 text-ds-text-secondary',
  'hover:border-ds-border-hover hover:bg-ds-hover hover:[color:var(--ds-text-primary)]',
  'focus-visible:border-ds-border-hover focus-visible:bg-ds-hover focus-visible:[color:var(--ds-text-primary)]'
].join(' ')
const EMPTY_PRIMARY_ACTION_CLASS = [
  'border-transparent bg-ds-accent text-ds-accent-contrast',
  'hover:bg-ds-accent-hover hover:text-ds-accent-contrast',
  'focus-visible:bg-ds-accent-hover focus-visible:text-ds-accent-contrast'
].join(' ')

function inferPopupEmptyIcon(title: string): IconName {
  if (/搜索|匹配|未找到|结果/.test(title)) return 'Search'
  if (/文件夹|目录/.test(title)) return 'FolderOpen'
  return 'Inbox'
}

export function PopupEmptyState({
  onAction,
  state
}: {
  onAction?: (action: string) => void
  state: PopupEmptyStateViewModel
}) {
  if (state.kind === 'none') {
    return null
  }

  if (state.kind === 'message') {
    return <EmptyState size="inline" align="center" icon={inferPopupEmptyIcon(state.message)} title={state.message} />
  }

  if (state.kind === 'natural-setup') {
    return (
      <AiSetupPrompt
        className={EMPTY_STATE_CLASS}
        iconHidden
        title={<p className={EMPTY_TITLE_CLASS}>请配置 AI 服务</p>}
        description={<p className={EMPTY_HINT_CLASS}>普通搜索已包含本地规则。语义搜索需要配置 AI 服务后使用。</p>}
        actions={
          <>
            <Button
              className={getEmptyActionClassName(true)}
              type="button"
              onClick={() => onAction?.('open-ai-settings')}
              unstyled
            >
              配置 AI 服务
            </Button>
            <Button
              className={getEmptyActionClassName(false)}
              type="button"
              onClick={() => onAction?.('dismiss-natural-setup')}
              unstyled
            >
              继续普通搜索
            </Button>
          </>
        }
      />
    )
  }

  return (
    <EmptyState
      size="card"
      align="center"
      icon={inferPopupEmptyIcon(state.title)}
      title={state.title}
      description={state.hint}
      live
      className="max-w-[320px] p-0"
      actions={
        state.actions.length ? (
          <>
            {state.actions.map((action) => (
              <Button
                className={getEmptyActionClassName(action.primary)}
                type="button"
                onClick={() => onAction?.(action.action)}
                key={action.action}
                unstyled
              >
                {action.label}
              </Button>
            ))}
          </>
        ) : undefined
      }
    />
  )
}

function getEmptyActionClassName(primary = false) {
  return primary
    ? `${EMPTY_ACTION_BASE_CLASS} ${EMPTY_PRIMARY_ACTION_CLASS}`
    : `${EMPTY_ACTION_BASE_CLASS} ${EMPTY_SECONDARY_ACTION_CLASS}`
}
