import { Button } from '../../ui/base/Button'
import { EmptyState } from '../../ui/base/EmptyState'
import type { IconName } from '../../ui/icons/Icon'
import { navigateToOptionsEmptyStateAction } from '../options-section-store.js'
import { OPTION_EMPTY_STATE_CLASS } from './option-layout-classes.js'

interface OptionEmptyStateAction {
  action?: string
  label: string
  onClick?: () => void
  variant?: 'primary' | 'secondary'
}

const EMPTY_OPTION_EMPTY_STATE_ACTIONS: OptionEmptyStateAction[] = []

function inferEmptyStateIcon(title: string): IconName {
  if (/AI|智能|模型/i.test(title)) return 'Sparkles'
  if (/重定向|网址更新/.test(title)) return 'RefreshCw'
  if (/忽略|白名单/.test(title)) return 'EyeOff'
  if (/配置|设置/.test(title)) return 'Settings'
  if (/未找到|没有找到|匹配|搜索|筛选/.test(title)) return 'Search'
  if (/全部|没有重复|无需|已清空|干净|完成/.test(title)) return 'CheckCircle2'
  if (/历史|记录|提醒/.test(title)) return 'Clock'
  if (/摘录|笔记/.test(title)) return 'StickyNote'
  if (/标签/.test(title)) return 'Tag'
  if (/回收站/.test(title)) return 'Trash2'
  if (/目录|文件夹/.test(title)) return 'FolderOpen'
  return 'Inbox'
}

export function OptionEmptyState({
  actions = EMPTY_OPTION_EMPTY_STATE_ACTIONS,
  align,
  className = '',
  description,
  embedded = false,
  icon,
  live = false,
  title
}: {
  actions?: OptionEmptyStateAction[]
  align?: 'center' | 'start'
  className?: string
  description?: string
  embedded?: boolean
  icon?: IconName | false
  live?: boolean
  title: string
}) {
  const resolvedIcon = icon === undefined ? inferEmptyStateIcon(title) : icon
  const actionButtons = actions.length ? (
    <>
      {actions.map((item) => (
        <Button
          key={`${item.action || item.label}:${item.label}`}
          size="sm"
          type="button"
          variant={item.variant || 'secondary'}
          onClick={() => {
            if (item.onClick) {
              item.onClick()
              return
            }
            if (item.action) {
              navigateToOptionsEmptyStateAction(item.action)
            }
          }}
        >
          {item.label}
        </Button>
      ))}
    </>
  ) : undefined

  return (
    <EmptyState
      size={embedded ? 'card' : 'page'}
      align={align ?? (embedded ? 'start' : 'center')}
      icon={resolvedIcon}
      title={title}
      description={description}
      actions={actionButtons}
      live={live}
      className={[embedded ? 'px-0 py-2' : OPTION_EMPTY_STATE_CLASS, className]
        .filter(Boolean)
        .join(' ')}
    />
  )
}
