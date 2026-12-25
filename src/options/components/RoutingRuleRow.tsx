import { Fragment, useState, type ReactNode } from 'react'
import type { BookmarkRoutingRule } from '../../shared/domain-rules.js'
import { Badge } from '../../ui/base/Badge'
import { Button } from '../../ui/base/Button'
import { SwitchControl } from '../../ui/base/Switch'
import { Tooltip } from '../../ui/base/Tooltip'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { MotionDisclosure } from '../../ui/motion/MotionDisclosure'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import {
  describeRoutingRuleCondition,
  describeRoutingRuleTarget
} from '../sections/power-toolbox.js'
import {
  T12B_SHADOWED_FULL_BADGE,
  T12B_SHADOWED_PARTIAL_BADGE
} from './domain-rules-copy.js'
import {
  formatShadowedPartialBadge,
  formatShadowedRuleTooltip,
  resolveShadowedFullHint,
  type RuleShadowingSummary,
  type ShadowingWinnerBreakdown
} from './domain-rules-semantics.js'
import { OptionActionsMenu, type OptionMenuAction } from './OptionActionsMenu.js'

const RULE_ROW_CLASS =
  'group/rule border-t border-ds-border-subtle px-6 py-4 transition-colors duration-ds-fast ease-ds-standard max-[760px]:px-4'
const RULE_ACTIONS_CLASS = [
  'flex shrink-0 items-center gap-1 transition-opacity duration-ds-fast ease-ds-standard',
  '[@media(hover:hover)_and_(pointer:fine)]:opacity-0 group-hover/rule:opacity-100 group-focus-within/rule:opacity-100'
].join(' ')

function renderTemplateParts(
  template: string,
  values: Record<string, string | number | ReactNode>
): ReactNode[] {
  return template.split(/(\{[a-zA-Z0-9_]+\})/g).map((part, index) => {
    if (part.startsWith('{') && part.endsWith('}')) {
      const key = part.slice(1, -1)
      if (Object.prototype.hasOwnProperty.call(values, key)) {
        const value = values[key]
        if (typeof value === 'number') {
          return <RollingNumber key={`${key}:${index}`} text={value} numericValue={value} />
        }
        return <Fragment key={`${key}:${index}`}>{value}</Fragment>
      }
    }
    return part ? <Fragment key={`t:${index}`}>{part}</Fragment> : null
  })
}

function renderWinnerBreakdown(winners: readonly ShadowingWinnerBreakdown[]): ReactNode {
  return winners.map((winner, index) => (
    <Fragment key={winner.ruleId}>
      {index > 0 ? '、' : null}
      「{winner.ruleName}」<RollingNumber text={winner.count} numericValue={winner.count} /> 条
    </Fragment>
  ))
}

function renderShadowedFullHintNode(summary: RuleShadowingSummary): ReactNode {
  const spec = resolveShadowedFullHint(summary)
  if (spec.isMulti) {
    return renderTemplateParts(spec.template, {
      count: summary.shadowedCount,
      breakdown: renderWinnerBreakdown(summary.shadowedBy)
    })
  }
  return renderTemplateParts(spec.template, {
    count: summary.shadowedCount,
    ruleName: summary.primaryShadowingRuleName
  })
}

export function RoutingRuleRow({
  rule,
  target,
  shadowing,
  editing,
  locked,
  showMove,
  canMoveUp,
  canMoveDown,
  onToggle,
  onEdit,
  onMove,
  onDelete,
  children
}: {
  rule: BookmarkRoutingRule
  target: ReturnType<typeof describeRoutingRuleTarget>
  shadowing: RuleShadowingSummary | null
  editing: boolean
  locked: boolean
  showMove: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  onToggle: (enabled: boolean) => void
  onEdit: () => void
  onMove: (direction: 'up' | 'down') => void
  onDelete: () => void
  children: ReactNode
}) {
  const summary = describeRoutingRuleCondition(rule) + ' ' + rule.pattern
  const activeShadowing = shadowing && shadowing.status !== 'none' ? shadowing : null
  const [renderedShadowing, setRenderedShadowing] = useState(activeShadowing)
  if (activeShadowing && activeShadowing !== renderedShadowing) {
    setRenderedShadowing(activeShadowing)
  }

  const shadowToDisplay = activeShadowing ?? renderedShadowing
  const isFullShadow = shadowToDisplay?.status === 'full'
  const shadowBadgeText = shadowToDisplay
    ? isFullShadow
      ? T12B_SHADOWED_FULL_BADGE
      : formatShadowedPartialBadge(shadowToDisplay.shadowedCount)
    : ''
  const shadowTooltipText = shadowToDisplay ? formatShadowedRuleTooltip(shadowToDisplay) : ''

  const menuActions: OptionMenuAction[] = [
    ...(showMove
      ? [
          { id: 'up', label: '上移', icon: 'ArrowUp', disabled: locked || !canMoveUp, onSelect: () => onMove('up') },
          { id: 'down', label: '下移', icon: 'ArrowDown', disabled: locked || !canMoveDown, onSelect: () => onMove('down') }
        ] satisfies OptionMenuAction[]
      : []),
    { id: 'delete', label: '删除', icon: 'Trash2', danger: true, separatorBefore: showMove, disabled: locked, onSelect: onDelete }
  ]

  return (
    <div className={cx(RULE_ROW_CLASS, editing ? 'bg-ds-hover/40' : 'bg-ds-surface-1 hover:bg-ds-hover/65')}>
      <div className="flex min-w-0 items-start gap-3">
        <div className="pt-1">
          <SwitchControl
            checked={rule.enabled}
            disabled={locked}
            aria-label={'启用规则：' + summary}
            onCheckedChange={(checked) => onToggle(Boolean(checked))}
          />
        </div>
        <div className="min-w-0 flex-1">
          <button
            type="button"
            data-rule-edit={rule.id}
            disabled={locked}
            aria-label={'编辑规则：' + summary}
            className="block w-full min-w-0 cursor-pointer rounded-ds-sm text-left outline-none focus-visible:shadow-ds-focus disabled:cursor-default"
            onClick={onEdit}
          >
            <span
              className={cx(
                'block truncate text-sm leading-6 transition-colors duration-ds-fast ease-ds-standard',
                rule.enabled ? 'text-ds-text-primary' : 'text-ds-text-muted'
              )}
            >
              <span className={rule.enabled ? 'text-ds-text-secondary' : undefined}>
                {describeRoutingRuleCondition(rule)}
              </span>{' '}
              <span className="font-medium">{rule.pattern}</span>
            </span>
            <span className="mt-1 flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs leading-5 text-ds-text-muted">
              {target ? (
                <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                  <Icon name={target.exists ? 'Folder' : 'FolderPlus'} size={12} className="shrink-0" aria-hidden="true" />
                  <span className="truncate text-ds-text-secondary">{target.path}</span>
                  {target.exists ? null : <span className="shrink-0">（将新建）</span>}
                </span>
              ) : null}
              {rule.addTags.length > 0 ? (
                <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                  <Icon name="Tag" size={12} className="shrink-0" aria-hidden="true" />
                  <span className="truncate text-ds-text-secondary">{rule.addTags.join('、')}</span>
                </span>
              ) : null}
              {rule.autoCaptureSnapshot ? (
                <span className="inline-flex shrink-0 items-center gap-1 text-ds-accent-text">
                  <Icon name="FileText" size={12} className="shrink-0" aria-hidden="true" />
                  <span>自动留底快照</span>
                </span>
              ) : null}
              {rule.autoAddToReadLater ? (
                <span className="inline-flex shrink-0 items-center gap-1 text-ds-accent-text">
                  <Icon name="Clock" size={12} className="shrink-0" aria-hidden="true" />
                  <span>自动加入稍后阅读</span>
                </span>
              ) : null}
            </span>
          </button>

          <MotionDisclosure open={Boolean(activeShadowing)}>
            {shadowToDisplay ? (
              <div className="mt-2 flex min-w-0 flex-wrap items-center gap-2">
                <Tooltip content={shadowTooltipText} side="top">
                  <button
                    type="button"
                    data-rule-shadow-badge={shadowToDisplay.status}
                    aria-label={`${shadowBadgeText}：${shadowTooltipText}`}
                    className="inline-flex shrink-0 cursor-help rounded-full outline-none focus-visible:shadow-ds-focus"
                  >
                    <Badge tone={isFullShadow ? 'danger' : 'warning'} className="!py-1">
                      {isFullShadow ? (
                        T12B_SHADOWED_FULL_BADGE
                      ) : (
                        <span>
                          {renderTemplateParts(T12B_SHADOWED_PARTIAL_BADGE, {
                            count: shadowToDisplay.shadowedCount
                          })}
                        </span>
                      )}
                    </Badge>
                  </button>
                </Tooltip>
                {isFullShadow ? (
                  <p
                    data-rule-shadow-full-hint="true"
                    className="m-0 min-w-0 flex-1 text-xs leading-5 text-ds-warning-text [overflow-wrap:anywhere]"
                  >
                    {renderShadowedFullHintNode(shadowToDisplay)}
                  </p>
                ) : null}
              </div>
            ) : null}
          </MotionDisclosure>
        </div>
        <div className={cx(RULE_ACTIONS_CLASS, 'max-[640px]:hidden')}>
          {showMove ? (
            <>
              <Button
                size="icon-sm"
                type="button"
                variant="ghost"
                data-rule-move={rule.id + ':up'}
                disabled={locked || !canMoveUp}
                aria-label={'上移规则：' + summary}
                aria-hidden={!canMoveUp || undefined}
                tabIndex={canMoveUp ? undefined : -1}
                title="上移"
                className={cx(
                  'transition-opacity duration-ds-fast ease-ds-standard motion-reduce:transition-none',
                  canMoveUp ? 'opacity-100' : 'pointer-events-none opacity-0'
                )}
                onClick={() => onMove('up')}
              >
                <Icon name="ArrowUp" size={14} aria-hidden="true" />
              </Button>
              <Button
                size="icon-sm"
                type="button"
                variant="ghost"
                data-rule-move={rule.id + ':down'}
                disabled={locked || !canMoveDown}
                aria-label={'下移规则：' + summary}
                aria-hidden={!canMoveDown || undefined}
                tabIndex={canMoveDown ? undefined : -1}
                title="下移"
                className={cx(
                  'transition-opacity duration-ds-fast ease-ds-standard motion-reduce:transition-none',
                  canMoveDown ? 'opacity-100' : 'pointer-events-none opacity-0'
                )}
                onClick={() => onMove('down')}
              >
                <Icon name="ArrowDown" size={14} aria-hidden="true" />
              </Button>
            </>
          ) : null}
          <Button
            size="icon-sm"
            type="button"
            variant="ghost"
            disabled={locked}
            aria-label={'删除规则：' + summary}
            title="删除"
            className="hover:text-ds-danger-text"
            onClick={onDelete}
          >
            <Icon name="Trash2" size={14} aria-hidden="true" />
          </Button>
        </div>
        <div className="hidden shrink-0 max-[640px]:block">
          <OptionActionsMenu actions={menuActions} label={'更多操作：' + summary} iconOnly triggerVariant="ghost" />
        </div>
      </div>
      <MotionDisclosure open={editing}>
        <div className="pt-4 pl-14 max-[640px]:pl-0">{children}</div>
      </MotionDisclosure>
    </div>
  )
}
