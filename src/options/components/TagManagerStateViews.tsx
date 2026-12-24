import { Button } from '../../ui/base/Button'
import { ErrorState } from '../../ui/base/ErrorState'
import { SkeletonList } from '../../ui/base/SkeletonList'
import { Icon } from '../../ui/icons/Icon'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import { OptionEmptyState } from './OptionEmptyState.js'
import {
  T19_EMPTY_ACTION_AI,
  T19_EMPTY_ACTION_BOOKMARKS,
  T19_EMPTY_DESC,
  T19_EMPTY_TITLE,
  T19_LOAD_ERROR_DESC,
  T19_LOAD_ERROR_RETRY,
  T19_LOAD_ERROR_TITLE,
  T19_LOADING_CARD_DESC,
  T19_LOADING_CARD_TITLE,
  T19_LOADING_METRIC_ARIA,
  T19_LOADING_METRIC_PLACEHOLDER,
  T19_LOADING_SKELETON_LABEL
} from './tag-manager-loading-state.js'

const SUMMARY_GRID_CLASS =
  'options-interactive-surface m-0 mt-4 grid grid-cols-4 gap-px overflow-hidden rounded-ds-lg border border-ds-border-subtle bg-ds-border-subtle max-[760px]:grid-cols-2'
const SUMMARY_CELL_CLASS = 'grid content-center gap-2 bg-ds-surface-1 px-4 py-4'
const SUMMARY_LABEL_CLASS = 'block text-xs font-medium leading-4 text-ds-text-muted'
const SUMMARY_VALUE_CLASS =
  'm-0 text-2xl font-semibold leading-none tracking-[-0.03em] text-ds-text-primary tabular-nums'

export function TagManagerSummaryCards({
  loaded,
  totalTags,
  taggedBookmarks,
  manualTagTypes,
  aiTagTypes
}: {
  loaded: boolean
  totalTags: number
  taggedBookmarks: number
  manualTagTypes: number
  aiTagTypes: number
}) {
  const items = [
    { key: 'total', label: '总标签数', value: totalTags },
    { key: 'tagged', label: '已标注书签数', value: taggedBookmarks },
    { key: 'manual', label: '手动标签种类', value: manualTagTypes },
    { key: 'ai', label: 'AI 标签 / 主题', value: aiTagTypes }
  ] as const

  return (
    <dl className={SUMMARY_GRID_CLASS} data-tag-metrics-state={loaded ? 'loaded' : 'loading'}>
      {items.map((item) => (
        <div key={item.key} className={SUMMARY_CELL_CLASS}>
          <dt className={SUMMARY_LABEL_CLASS}>{item.label}</dt>
          <dd
            className={SUMMARY_VALUE_CLASS}
            data-tag-metric={item.key}
            aria-label={loaded ? undefined : T19_LOADING_METRIC_ARIA}
          >
            <RollingNumber
              text={loaded ? item.value : T19_LOADING_METRIC_PLACEHOLDER}
              numericValue={loaded ? item.value : undefined}
              aria-hidden={loaded ? undefined : true}
            />
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function TagManagerLoadingView() {
  return (
    <div className="p-4" data-tag-manager-state="loading">
      <div className="mb-3 grid gap-1">
        <p className="m-0 text-sm font-semibold text-ds-text-primary">{T19_LOADING_CARD_TITLE}</p>
        <p className="m-0 text-xs leading-5 text-ds-text-muted">{T19_LOADING_CARD_DESC}</p>
      </div>
      <SkeletonList
        variant="rows"
        rows={5}
        delayMs={0}
        label={T19_LOADING_SKELETON_LABEL}
      />
    </div>
  )
}

export function TagManagerEmptyView({
  onOpenBookmarks,
  onOpenAiAnalysis
}: {
  onOpenBookmarks: () => void
  onOpenAiAnalysis: () => void
}) {
  return (
    <div className="mt-4" data-tag-manager-state="empty">
      <OptionEmptyState
        className="[&>div]:gap-2 [&_button]:!px-3"
        title={T19_EMPTY_TITLE}
        description={T19_EMPTY_DESC}
        actions={[
          {
            label: T19_EMPTY_ACTION_BOOKMARKS,
            variant: 'primary',
            onClick: onOpenBookmarks
          },
          {
            label: T19_EMPTY_ACTION_AI,
            variant: 'secondary',
            onClick: onOpenAiAnalysis
          }
        ]}
      />
    </div>
  )
}

export function TagManagerLoadErrorView({
  disabled,
  onRetry
}: {
  disabled: boolean
  onRetry: () => void
}) {
  return (
    <div className="mt-4" data-tag-manager-state="error">
      <ErrorState
        surface="card"
        title={T19_LOAD_ERROR_TITLE}
        detail={T19_LOAD_ERROR_DESC}
        actions={(
          <Button
            size="sm"
            type="button"
            variant="secondary"
            disabled={disabled}
            onClick={onRetry}
            className="!px-3"
          >
            <Icon name="RefreshCw" size={14} aria-hidden="true" />
            <span>{T19_LOAD_ERROR_RETRY}</span>
          </Button>
        )}
      />
    </div>
  )
}
