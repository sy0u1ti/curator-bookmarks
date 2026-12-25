import { useMemo, useRef } from 'react'
import { decideDirectPageFetch } from '../../../options/sections/content-extraction'
import {
  formatReminderRelativeLabel,
  getReminderPresetLabel,
  isEarlyMorningReminderWindow,
  type BookmarkReminderItem
} from '../../../shared/bookmark-reminders'
import { isSafeHttpUrl } from '../../../shared/safe-url'
import { extractDomain } from '../../../shared/text'
import { cx } from '../../../ui/base/utils'
import { Icon } from '../../../ui/icons/Icon'
import { useListFlip } from '../../../ui/motion/useListFlip'
import type { NewTabRecordOpenHandler } from './types'

interface ReminderSnapshotCapability {
  canOpenSnapshot: boolean
  disabledReason: string
}

/** @esbuild-test */
export function resolveReminderSnapshotCapability(itemUrl: string): ReminderSnapshotCapability {
  if (!isSafeHttpUrl(itemUrl)) {
    return { canOpenSnapshot: false, disabledReason: '仅支持公开的 http/https 网页精读快照' }
  }
  const decision = decideDirectPageFetch(itemUrl, true)
  return decision.allowed
    ? { canOpenSnapshot: true, disabledReason: '' }
    : { canOpenSnapshot: false, disabledReason: decision.warning || '受限或内网链接不支持抓取本地快照' }
}

const ACTION_ICON_CLASS =
  'inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-muted transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40'

const ACTION_DELETE_CLASS =
  'inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-muted transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-hover hover:text-ds-danger-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-35'

interface ReminderRowProps {
  item: BookmarkReminderItem
  nowMs: number
  nowDate: Date
  hostLabel: string
  openInNewTab: boolean
  onRecordOpen?: NewTabRecordOpenHandler
  onOpenSnapshot: (item: BookmarkReminderItem, triggerElement: HTMLElement | null) => void
  onSnooze: (item: BookmarkReminderItem, mode: '1h' | 'tomorrow') => void
  onComplete: (item: BookmarkReminderItem) => void
  onDelete: (item: BookmarkReminderItem) => void
}

/** @esbuild-test */
export function ReminderRow({
  item,
  nowMs,
  nowDate,
  hostLabel,
  openInNewTab,
  onRecordOpen,
  onOpenSnapshot,
  onSnooze,
  onComplete,
  onDelete
}: ReminderRowProps) {
  const isOverdue = item.status === 'pending' && item.remindAt <= nowMs
  const snapshotCap = resolveReminderSnapshotCapability(item.url)
  const earlyMorning = isEarlyMorningReminderWindow(nowDate)
  const morningLabel = getReminderPresetLabel('tomorrow-morning', nowDate)

  return (
    <li
      data-reminder-key={item.id}
      data-reminder-overdue={isOverdue ? 'true' : undefined}
      className={cx(
        'group relative flex min-w-0 items-start justify-between gap-2 rounded-ds-sm py-2 pr-2 transition-colors duration-ds-fast hover:bg-[rgba(245,245,247,0.08)] focus-within:bg-[rgba(245,245,247,0.08)]',
        isOverdue ? 'pl-3' : 'pl-2'
      )}
    >
      {isOverdue ? (
        <span
          aria-hidden="true"
          data-overdue-bar="true"
          className="pointer-events-none absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-ds-danger"
        />
      ) : null}
      <div className="min-w-0 flex-1">
        <a
          href={item.url}
          target={openInNewTab ? '_blank' : '_self'}
          rel={openInNewTab ? 'noopener noreferrer' : undefined}
          title={item.url}
          onClick={() => {
            if (item.bookmarkId) {
              onRecordOpen?.({
                id: item.bookmarkId,
                url: item.url,
                title: item.title
              })
            }
          }}
          className={cx(
            'block truncate text-xs font-medium leading-4 no-underline hover:text-ds-accent-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]',
            item.status === 'done'
              ? 'text-ds-text-muted line-through'
              : 'text-ds-text-primary'
          )}
        >
          {item.title}
        </a>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs leading-4">
          <span
            className={cx(
              'font-medium tabular-nums',
              isOverdue ? 'text-ds-danger-text' : 'text-ds-text-secondary'
            )}
          >
            {formatReminderRelativeLabel(item.remindAt, nowDate)}
          </span>
          {hostLabel ? (
            <span className="truncate text-ds-text-muted">{hostLabel}</span>
          ) : null}
        </div>
        {item.note ? (
          <p className="mb-0 mt-1 line-clamp-2 text-xs leading-snug text-ds-text-secondary">
            {item.note}
          </p>
        ) : null}
      </div>

      <div className="newtab-intent-rail shrink-0" data-reminder-rail="true">
        <button
          type="button"
          disabled={!snapshotCap.canOpenSnapshot}
          title={snapshotCap.canOpenSnapshot ? '精读本地快照' : snapshotCap.disabledReason}
          aria-label={
            snapshotCap.canOpenSnapshot
              ? '精读快照「' + item.title + '」'
              : snapshotCap.disabledReason + '「' + item.title + '」'
          }
          onClick={(event) => onOpenSnapshot(item, event.currentTarget)}
          className={ACTION_ICON_CLASS}
        >
          <Icon name="FileText" size={12} aria-hidden="true" />
        </button>
        {item.status === 'pending' ? (
          <>
            <button
              type="button"
              title="推迟 1 小时"
              aria-label={'将「' + item.title + '」推迟 1 小时'}
              onClick={() => onSnooze(item, '1h')}
              className="inline-flex h-6 cursor-pointer items-center whitespace-nowrap rounded-ds-xs px-1.5 text-xs font-medium tabular-nums text-ds-text-muted transition-colors hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
            >
              推迟 1 小时
            </button>
            <button
              type="button"
              title={`推迟至${morningLabel}`}
              aria-label={'将「' + item.title + '」推迟至' + (earlyMorning ? '今早' : '明早')}
              onClick={() => onSnooze(item, 'tomorrow')}
              className="inline-flex h-6 cursor-pointer items-center rounded-ds-xs px-1.5 text-xs font-medium text-ds-text-muted transition-colors hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
            >
              {earlyMorning ? '今早' : '明天'}
            </button>
            <button
              type="button"
              title="标记已完成"
              aria-label={'标记「' + item.title + '」已完成'}
              onClick={() => onComplete(item)}
              className={ACTION_ICON_CLASS}
            >
              <Icon name="Check" size={13} aria-hidden="true" />
            </button>
          </>
        ) : (
          <button
            type="button"
            title={earlyMorning ? '重新安排至今早' : '重新安排至明早'}
            aria-label={'重新提醒「' + item.title + '」'}
            onClick={() => onSnooze(item, 'tomorrow')}
            className={ACTION_ICON_CLASS}
          >
            <Icon name="RotateCcw" size={13} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          title="删除提醒"
          aria-label={'删除提醒「' + item.title + '」'}
          onClick={() => onDelete(item)}
          className={ACTION_DELETE_CLASS}
        >
          <Icon name="Trash2" size={13} aria-hidden="true" />
        </button>
      </div>
    </li>
  )
}

export function InboxRemindersList({
  items,
  nowMs,
  nowDate,
  openInNewTab,
  onRecordOpen,
  onOpenSnapshot,
  onSnooze,
  onComplete,
  onDelete
}: {
  items: readonly BookmarkReminderItem[]
  nowMs: number
  nowDate: Date
  openInNewTab: boolean
  onRecordOpen?: NewTabRecordOpenHandler
  onOpenSnapshot: (item: BookmarkReminderItem, triggerElement: HTMLElement | null) => void
  onSnooze: (target: BookmarkReminderItem, mode: '1h' | 'tomorrow') => void
  onComplete: (target: BookmarkReminderItem) => void
  onDelete: (target: BookmarkReminderItem) => void
}) {
  const listRef = useRef<HTMLUListElement | null>(null)
  const signature = useMemo(() => items.map((item) => item.id).join('|'), [items])
  useListFlip(listRef, {
    idAttribute: 'data-reminder-key',
    itemSelector: '[data-reminder-key]',
    signature,
    duration: 220,
    keyboardDuration: 140,
    exitDuration: 0
  })

  return (
    <ul ref={listRef} className="m-0 flex list-none flex-col gap-1 p-0">
      {items.map((item) => (
        <ReminderRow
          key={item.id}
          item={item}
          nowMs={nowMs}
          nowDate={nowDate}
          hostLabel={extractDomain(item.url) || item.url}
          openInNewTab={openInNewTab}
          onRecordOpen={onRecordOpen}
          onOpenSnapshot={onOpenSnapshot}
          onSnooze={onSnooze}
          onComplete={onComplete}
          onDelete={onDelete}
        />
      ))}
    </ul>
  )
}
