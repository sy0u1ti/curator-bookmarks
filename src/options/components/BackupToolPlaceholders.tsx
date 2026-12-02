import type { ReactNode } from 'react'
import { AiProviderCard } from '../../ui/ai/AiProviderCard'
import { Button } from '../../ui/base/Button'
import { EmptyState } from '../../ui/base/EmptyState'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { Icon, type IconName } from '../../ui/icons/Icon'
import {
  AI_SETTINGS_CARD_CLASS,
  AI_SETTINGS_HEADER_BORDERLESS_CLASS,
  AI_SETTINGS_HEADER_CLASS,
  AI_SETTINGS_SUBTITLE_CLASS,
  AI_SETTINGS_TITLE_CLASS
} from './ai-settings-card-classes.js'
import { BACKUP_CARD_COPY_CLASS } from './BackupRow.js'

export const STARTPAGE_EXPORT_TITLE = '导出离线可视化导航页 HTML'
export const STARTPAGE_EXPORT_DESCRIPTION =
  '生成单文件离线交互式书签导航页，双击即可本地浏览，支持即时搜索、目录与标签筛选，零外部网络请求。'
export const BULK_LINK_IMPORT_TITLE = '粘贴文本批量提取与导入'
export const BULK_LINK_IMPORT_DESCRIPTION =
  '支持粘贴 Markdown、HTML、OneTab 列表或任意聊天文本，自动清洗跟踪参数并去重导入。'
export const TAB_SESSIONS_TITLE = '标签页会话快照'
export const TAB_SESSIONS_DESCRIPTION = '把当前窗口标签页与分组保存为书签快照，随时按组一键恢复'
export const TAB_SESSIONS_EMPTY_COPY = '还没有保存的标签页快照，点击右上角即可保存当前窗口'
export const TAB_SESSIONS_EMPTY_BODY_CLASS = 'px-6 py-4 max-[760px]:px-4'
export const BACKUP_TOOL_COMPACT_ACTIONS_CLASS = '[&_[data-control-size=sm]]:px-3'

export function TabSessionsLoadingPlaceholder() {
  return (
    <div className="relative" aria-hidden="true">
      <EmptyState size="inline" icon="Layers" title={TAB_SESSIONS_EMPTY_COPY} className="invisible px-0 py-1" />
      <div className="curator-skeleton-shimmer absolute inset-0 rounded-ds-sm bg-ds-surface-2" />
    </div>
  )
}

export interface DeferredBackupToolAction {
  icon: IconName
  label: string
  reserve?: readonly string[]
  variant?: 'secondary' | 'ghost'
}

export function DeferredBackupToolCard({
  actions,
  bodyClassName,
  children,
  compactActions = false,
  description,
  title
}: {
  actions: readonly DeferredBackupToolAction[]
  bodyClassName?: string
  children?: ReactNode
  compactActions?: boolean
  description: string
  title: string
}) {
  return (
    <AiProviderCard
      as="section"
      aria-busy="true"
      aria-label={title}
      className={compactActions ? `${AI_SETTINGS_CARD_CLASS} ${BACKUP_TOOL_COMPACT_ACTIONS_CLASS}` : AI_SETTINGS_CARD_CLASS}
      title={<h2 className={AI_SETTINGS_TITLE_CLASS}>{title}</h2>}
      description={
        <StatusMessage className={AI_SETTINGS_SUBTITLE_CLASS} reserve={[description]}>
          {description}
        </StatusMessage>
      }
      status={
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {actions.map((action) => (
            <Button key={action.label} size="sm" type="button" variant={action.variant ?? 'secondary'} disabled>
              <Icon name={action.icon} size={14} aria-hidden="true" />
              {action.reserve ? <StableLabel reserve={action.reserve} text={action.label} /> : <span>{action.label}</span>}
            </Button>
          ))}
        </div>
      }
      headerClassName={children ? AI_SETTINGS_HEADER_CLASS : AI_SETTINGS_HEADER_BORDERLESS_CLASS}
      copyClassName={BACKUP_CARD_COPY_CLASS}
      iconName={false}
      bodyClassName={bodyClassName}
    >
      {children}
    </AiProviderCard>
  )
}
