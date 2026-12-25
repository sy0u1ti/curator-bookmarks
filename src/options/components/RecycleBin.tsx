import { displayUrl } from '../../shared/text.js'
import { useEffect, useState } from 'react'
import { HoldConfirmButton } from '../../ui/actions/HoldConfirmButton'
import { Input } from '../../ui/base/Input'
import { Button } from '../../ui/base/Button'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { CheckboxControl } from '../../ui/base/Checkbox'
import { Icon } from '../../ui/icons/Icon'
import { MotionDisclosure } from '../../ui/motion/MotionDisclosure'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import { useListExit, type MountedListEntry } from '../../ui/motion/useListExit'
import { handleRecycleAction } from '../options-controller'
import { navigateToOptionsSectionHash } from '../options-section-store.js'
import { dismissRecycleRestoreFeedback } from '../sections/recycle.js'
import { formatDateTime } from '../shared-options/utils.js'
import { T14A_HANDOFF_COPY } from './inbox-recycle-handoff-copy.js'
import {
  OPTION_LIST_ROW_CLASS,
  OPTION_LIST_SECTION_CLASS,
  OPTION_RESULT_CHECKBOX_CLASS
} from './option-layout-classes.js'
import { OptionEmptyState } from './OptionEmptyState.js'
import { useRecycleBinState } from './recycle-bin-store.js'
import type { RecycleEntryViewModel, RecycleRestoreFeedback } from './recycle-bin-types.js'

const RECYCLE_RESULTS_SECTION_CLASS = `${OPTION_LIST_SECTION_CLASS} mt-3`
const RECYCLE_FILTER_BAR_CLASS =
  'flex flex-wrap items-center justify-between gap-4 border-b border-ds-border-subtle bg-ds-app/45 px-6 py-4 max-[760px]:flex-col max-[760px]:items-stretch max-[760px]:px-4'
// Row spacing lives on .t-list-exit-inner so a removed card collapses its gap too.
const RECYCLE_ENTRY_LIST_CLASS = 'options-inset-rows flex flex-col [--list-exit-gap:0px]'
const RECYCLE_PAGE_SIZE = 30
const RECYCLE_STATUS_RESERVE = ['当前页已选 30 条，其他页或筛选外已选 999 条。']
const RECYCLE_CARD_CLASS =
  `${OPTION_LIST_ROW_CLASS} [transition:background-color_var(--ds-motion-fast)_var(--ds-ease-standard),transform_var(--list-exit-dur)_var(--list-exit-ease)] data-[selected=true]:bg-ds-selected`
const RECYCLE_CARD_HEAD_CLASS =
  'flex min-w-0 items-start justify-between gap-3 max-[760px]:flex-col'
const RECYCLE_CARD_HEAD_LEFT_CLASS = 'flex min-w-0 flex-wrap items-center gap-2.5'
const RECYCLE_CHECK_CLASS =
  'inline-flex items-center gap-2 text-xs font-semibold text-ds-text-secondary'
const RECYCLE_CARD_ACTIONS_CLASS = 'flex min-w-0 flex-wrap items-center justify-end gap-2.5'
const RECYCLE_CARD_ACTION_CLASS = 'shrink-0'
const RECYCLE_CARD_COPY_CLASS = 'mt-3 min-w-0'
const RECYCLE_CARD_TITLE_CLASS =
  'block min-w-0 text-[15px] font-semibold leading-[1.4] text-ds-text-primary [overflow-wrap:anywhere]'
const RECYCLE_CARD_URL_CLASS =
  'mt-1.5 inline-block font-mono text-xs leading-[1.6] text-ds-text-muted [overflow-wrap:anywhere] [word-break:break-word]'
const RECYCLE_CARD_DETAIL_CLASS =
  'mt-2 text-[13px] leading-[1.6] text-ds-text-secondary [overflow-wrap:anywhere] [word-break:break-word]'
const RECYCLE_CARD_PATH_CLASS =
  'mt-2 mb-0 text-[13px] leading-[1.6] text-ds-text-muted [overflow-wrap:anywhere] [word-break:break-word]'

export function RecycleBin() {
  const state = useRecycleBinState()
  useEffect(() => { handleRecycleAction('sync') }, [])
  const readFailed = state.status === 'read-error'
  const pending = state.status === 'pending-sync'
  const retry = () => handleRecycleAction(readFailed ? 'retry-read' : 'sync')
  const retryLabel = readFailed ? '重试读取' : '重试同步'
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const filtered = state.entries.filter(entry => `${entry.title} ${entry.url} ${entry.path}`.toLocaleLowerCase().includes(normalizedQuery))
  const pageCount = Math.ceil(filtered.length / RECYCLE_PAGE_SIZE)
  const currentPage = Math.min(page, Math.max(0, pageCount - 1))
  const visible = filtered.slice(currentPage * RECYCLE_PAGE_SIZE, (currentPage + 1) * RECYCLE_PAGE_SIZE)
  const rows = useListExit(visible, entry => String(entry.recycleId), `${normalizedQuery}\u0000${currentPage}`)
  const hasRows = state.entries.length > 0 || rows.length > 0
  const visibleSelectedCount = visible.filter(entry => state.selectedIds.has(String(entry.recycleId))).length
  const hiddenSelectedCount = state.selectedIds.size - visibleSelectedCount

  return (
    <>
      <MotionDisclosure open={Boolean(state.restoreFeedback)} className="mt-3">
        {state.restoreFeedback ? <RecycleRestoreFeedbackBanner feedback={state.restoreFeedback} /> : null}
      </MotionDisclosure>
      {hasRows ? (
        <div className={RECYCLE_RESULTS_SECTION_CLASS}>
          <div className={RECYCLE_FILTER_BAR_CLASS}>
            <Input
              className="min-w-[220px] flex-1"
              aria-label="搜索回收站记录"
              placeholder="搜索标题、网址或原文件夹"
              value={query}
              onChange={event => { setQuery(event.target.value); setPage(0) }}
              onKeyDown={event => {
                if (event.key === 'Escape' && !event.nativeEvent.isComposing && query) {
                  event.preventDefault()
                  event.stopPropagation()
                  setQuery('')
                  setPage(0)
                }
              }}
            />
            <StatusMessage className="m-0 shrink-0 text-xs leading-5 tabular-nums text-ds-text-muted" tone={pending || readFailed ? 'warning' : 'neutral'} reserve={RECYCLE_STATUS_RESERVE}>
              {pending || readFailed ? <>{readFailed ? '读取失败，仍显示上次的记录。' : '删除已确认，回收记录尚未同步。'}<Button size="sm" variant="ghost" onClick={retry}>{retryLabel}</Button></> : state.selectedIds.size > 0
                ? `当前页已选 ${visibleSelectedCount} 条，其他页或筛选外已选 ${hiddenSelectedCount} 条。`
                : `共 ${filtered.length} 条`}
            </StatusMessage>
          </div>
          <RecycleEntryList
            disabled={state.disabled}
            rows={rows}
            selectedIds={state.selectedIds}
          />
          {state.entries.length && !filtered.length ? <p className="m-0 px-5 py-5 text-[13px] text-ds-text-secondary max-[760px]:px-4">没有匹配的回收记录。</p> : null}
          {pageCount > 1 ? <div className="flex items-center justify-between gap-3 border-t border-ds-border-subtle px-5 py-3 max-[760px]:px-4">
            <Button size="sm" variant="secondary" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>上一页</Button>
            <span className="text-xs tabular-nums text-ds-text-secondary">
              第 <RollingNumber text={currentPage + 1} /> / <RollingNumber text={pageCount} /> 页，共 <RollingNumber text={filtered.length} /> 条
            </span>
            <Button size="sm" variant="secondary" disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)}>下一页</Button>
          </div> : null}
        </div>
      ) : (
        <div className="mt-6 max-[760px]:mt-4">
          <OptionEmptyState
            title={readFailed ? '无法读取回收站' : state.status === 'loading' ? '正在读取回收站…' : '回收站为空'}
            description={readFailed ? '未能核对当前回收记录，请重试。' : T14A_HANDOFF_COPY.T14A_RECYCLE_RESTORE_INBOX_BOUNDARY_NOTE}
            actions={readFailed ? [{ label: retryLabel, onClick: retry }] : undefined}
          />
        </div>
      )}
    </>
  )
}

function RecycleRestoreFeedbackBanner({ feedback }: { feedback: RecycleRestoreFeedback }) {
  const isWarning = feedback.tone === 'warning'
  return (
    <div
      role="status"
      aria-live="polite"
      data-recycle-restore-feedback="true"
      className={`flex flex-wrap items-center justify-between gap-3 rounded-ds-sm border px-4 py-3 text-[13px] leading-relaxed ${
        isWarning
          ? 'border-ds-warning/35 bg-ds-warning-soft/50 text-ds-text-primary'
          : 'border-ds-success/30 bg-ds-success-soft/50 text-ds-text-primary'
      }`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Icon
          name={isWarning ? 'AlertTriangle' : 'CheckCircle2'}
          size={15}
          aria-hidden="true"
          className={`shrink-0 ${isWarning ? 'text-ds-warning-text' : 'text-ds-success-text'}`}
        />
        <p className="m-0 min-w-0 [overflow-wrap:anywhere]">{feedback.message}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {feedback.linkLabel && feedback.targetHash ? (
          <a
            href={feedback.targetHash}
            onClick={(event) => {
              event.preventDefault()
              navigateToOptionsSectionHash(feedback.targetHash!)
            }}
            className="inline-flex items-center gap-1 rounded-ds-xs px-2 py-1 text-xs font-semibold text-ds-accent no-underline transition-colors hover:underline focus-visible:underline focus-visible:shadow-ds-focus motion-reduce:transition-none"
          >
            {feedback.linkLabel}
          </a>
        ) : null}
        <Button size="icon-sm" type="button" variant="ghost" aria-label="关闭提示" onClick={() => dismissRecycleRestoreFeedback()}>
          <Icon name="X" size={14} aria-hidden="true" />
        </Button>
      </div>
    </div>
  )
}

function RecycleEntryList({
  disabled,
  rows,
  selectedIds
}: {
  disabled: boolean
  rows: MountedListEntry<RecycleEntryViewModel>[]
  selectedIds: Set<unknown>
}) {
  if (!rows.length) return null

  return (
    <div className={RECYCLE_ENTRY_LIST_CLASS}>
      {rows.map((row) => (
        <div ref={row.ref} className="t-list-exit" data-exiting={row.exiting ? 'true' : 'false'} inert={row.exiting || undefined} key={row.key}>
          <div className="t-list-exit-inner">
            <RecycleEntryCard
              disabled={disabled || row.exiting}
              entry={row.item}
              selected={selectedIds.has(String(row.item.recycleId))}
            />
          </div>
        </div>
      ))}
    </div>
  )
}

function RecycleEntryCard({
  disabled,
  entry,
  selected
}: {
  disabled: boolean
  entry: RecycleEntryViewModel
  selected: boolean
}) {
  const selectionLabel = getRecycleEntryActionLabel('选择回收站书签', entry)
  const restoreLabel = getRecycleEntryActionLabel('恢复书签', entry)
  const titleId = `recycle-entry-title-${entry.recycleId}`

  return (
    <article
      className={RECYCLE_CARD_CLASS}
      data-selected={selected ? 'true' : undefined}
    >
      <div className={RECYCLE_CARD_HEAD_CLASS}>
        <div className={RECYCLE_CARD_HEAD_LEFT_CLASS}>
          <label className={RECYCLE_CHECK_CLASS} htmlFor={`recycle-entry-${entry.recycleId}`}>
            <CheckboxControl
              id={`recycle-entry-${entry.recycleId}`}
              aria-label={selectionLabel}
              checked={selected}
              className={OPTION_RESULT_CHECKBOX_CLASS}
              disabled={disabled}
              onCheckedChange={(checked) => handleRecycleAction({
                action: 'toggle-entry',
                checked,
                recycleId: entry.recycleId
              })}
              unstyled
            />
            <span aria-hidden="true">选择</span>
          </label>
        </div>
        <div className={RECYCLE_CARD_ACTIONS_CLASS}>
          <Button variant="secondary" size="sm"
            className={RECYCLE_CARD_ACTION_CLASS}
            type="button"
            aria-label={restoreLabel}
            disabled={disabled}
            onClick={() => handleRecycleAction({
              action: 'restore-entry',
              recycleId: entry.recycleId
            })}
          >
            恢复书签
          </Button>
          <HoldConfirmButton
            variant="danger"
            size="sm"
            className={RECYCLE_CARD_ACTION_CLASS}
            label="清除"
            aria-describedby={titleId}
            disabled={disabled}
            onConfirm={() => handleRecycleAction({
              action: 'clear-entry',
              recycleId: entry.recycleId
            })}
          />
        </div>
      </div>
      <div className={RECYCLE_CARD_COPY_CLASS}>
        <strong id={titleId} className={RECYCLE_CARD_TITLE_CLASS}>{entry.title || '未命名书签'}</strong>
        <div className={RECYCLE_CARD_URL_CLASS}>{displayUrl(entry.url)}</div>
        <div className={RECYCLE_CARD_DETAIL_CLASS}>
          来源：{entry.source || '删除'}，删除于 {formatDateTime(entry.deletedAt)}
        </div>
        <div className={RECYCLE_CARD_PATH_CLASS} title={entry.path || '未归档路径'}>
          {entry.path || '未归档路径'}
        </div>
      </div>
    </article>
  )
}

function getRecycleEntryActionLabel(action: string, entry: RecycleEntryViewModel): string {
  const title = String(entry?.title || displayUrl(entry?.url) || '未命名书签')
    .replace(/\s+/g, ' ')
    .trim()
  const safeTitle = title.length > 48 ? `${title.slice(0, 47).trim()}...` : title

  return `${action}：${safeTitle || '未命名书签'}`
}
