import { useMemo, useRef } from 'react'
import { decideDirectPageFetch } from '../../../options/sections/content-extraction'
import { normalizeSafeReminderUrl } from '../../../shared/bookmark-reminders'
import type { ReadLaterItem } from '../../../shared/read-later'
import { isSafeHttpUrl } from '../../../shared/safe-url'
import { Button } from '../../../ui/base/Button'
import { cx } from '../../../ui/base/utils'
import { Icon } from '../../../ui/icons/Icon'
import { useListFlip } from '../../../ui/motion/useListFlip'
import {
  resolveLiveBookmarkIdForItem,
  type LiveBookmarkLookup
} from './read-later-bookmark-lookup'
import { openHttpLinkFromWidget, type NewTabRecordOpenHandler } from './types'

interface ReadLaterRowCapabilities {
  safeHttp: boolean
  canOpenSnapshot: boolean
  snapshotDisabledReason: string
  snapshotLabel: string
  canOpenReminder: boolean
  reminderDisabledReason: string
  isPromoted: boolean
}

/** @esbuild-test */
export function resolveReadLaterRowCapabilities(
  itemUrl: string,
  liveBookmarkId: string | null | undefined
): ReadLaterRowCapabilities {
  const safeHttp = isSafeHttpUrl(itemUrl)
  const fetchDecision = safeHttp ? decideDirectPageFetch(itemUrl, true) : null
  const canOpenSnapshot = Boolean(safeHttp && fetchDecision?.allowed)
  const snapshotDisabledReason = !safeHttp
    ? '仅支持公开的 http/https 网页精读快照'
    : fetchDecision?.allowed
      ? ''
      : fetchDecision?.warning || '受限或内网链接不支持抓取本地快照'
  const canOpenReminder = Boolean(normalizeSafeReminderUrl(itemUrl))
  const reminderDisabledReason = canOpenReminder ? '' : '仅支持公开的 http/https 链接设置定时提醒'
  const isPromoted = Boolean(String(liveBookmarkId || '').trim())
  return {
    safeHttp,
    canOpenSnapshot,
    snapshotDisabledReason,
    snapshotLabel: isPromoted ? '精读快照' : '转存并精读快照',
    canOpenReminder,
    reminderDisabledReason,
    isPromoted
  }
}

const RAIL_ICON_BUTTON_CLASS =
  'inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-muted transition-colors duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-40'

const RAIL_DELETE_BUTTON_CLASS =
  'inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-ds-xs text-ds-text-muted transition-colors duration-ds-fast hover:bg-ds-hover hover:text-ds-danger-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)] disabled:pointer-events-none disabled:opacity-35'

interface ReadLaterRowProps {
  item: ReadLaterItem
  liveBookmarkId: string
  openInNewTab: boolean
  isPromoting: boolean
  onToggleDone: (item: ReadLaterItem) => void
  onOpenSnapshot: (item: ReadLaterItem, liveBookmarkId: string, triggerElement: HTMLElement | null) => void
  onOpenReminder: (item: ReadLaterItem, liveBookmarkId: string, triggerElement: HTMLElement | null) => void
  onPromoteBookmark: (item: ReadLaterItem) => void
  onRemoveItem: (item: ReadLaterItem) => void
  onRecordOpen?: NewTabRecordOpenHandler
  onOpenError: (message: string) => void
}

/** @esbuild-test */
export function ReadLaterRow({
  item,
  liveBookmarkId,
  openInNewTab,
  isPromoting,
  onToggleDone,
  onOpenSnapshot,
  onOpenReminder,
  onPromoteBookmark,
  onRemoveItem,
  onRecordOpen,
  onOpenError
}: ReadLaterRowProps) {
  const isDone = item.readAt !== null
  const displayTitle = item.title.trim() || item.host || '未命名文章'
  const caps = resolveReadLaterRowCapabilities(item.url, liveBookmarkId)

  return (
    <li
      data-read-later-key={item.id}
      className="group relative flex min-w-0 items-center justify-between gap-2 rounded-ds-sm px-2 py-2 transition-colors duration-ds-fast ease-ds-standard hover:bg-[rgba(245,245,247,0.08)] focus-within:bg-[rgba(245,245,247,0.08)]"
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Button
          type="button"
          unstyled
          aria-pressed={isDone}
          aria-label={isDone ? '移回待读：' + displayTitle : '标为已读：' + displayTitle}
          title={isDone ? '移回待读' : '标为已读'}
          onClick={() => onToggleDone(item)}
          className={cx(
            'inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-colors duration-ds-fast focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]',
            isDone
              ? 'border-ds-success bg-ds-success-soft text-ds-success-text'
              : 'border-ds-border-hover bg-transparent text-transparent hover:border-ds-accent-line hover:text-ds-accent-text'
          )}
        >
          <Icon name="Check" size={11} aria-hidden="true" />
        </Button>

        {caps.safeHttp ? (
          <a
            href={item.url}
            target={openInNewTab ? '_blank' : undefined}
            rel={openInNewTab ? 'noopener noreferrer' : undefined}
            onClick={(event) =>
              openHttpLinkFromWidget(event, item.url, {
                openInNewTab,
                recordPayload: liveBookmarkId
                  ? { id: liveBookmarkId, url: item.url, title: displayTitle }
                  : undefined,
                onRecordOpen,
                onError: onOpenError
              })
            }
            title={displayTitle + ' (' + item.url + ')'}
            className="min-w-0 flex-1 rounded-ds-xs text-left no-underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
          >
            <span
              className={cx(
                'block truncate text-xs font-medium leading-4',
                isDone
                  ? 'text-ds-text-secondary line-through'
                  : 'text-ds-text-primary group-hover:text-ds-accent-text'
              )}
            >
              {displayTitle}
            </span>
            <span className="mt-0.5 block truncate text-xs leading-4 text-ds-text-muted">
              {item.host}
            </span>
          </a>
        ) : (
          <div
            title="仅支持打开 http 或 https 链接"
            className="min-w-0 flex-1 text-left opacity-70"
          >
            <span className="block truncate text-xs font-medium leading-4 text-ds-text-secondary">
              {displayTitle}
            </span>
            <span className="mt-0.5 block truncate text-xs leading-4 text-ds-warning-text">
              受限协议
            </span>
          </div>
        )}
      </div>

      <div className="newtab-intent-rail shrink-0" data-read-later-rail="true">
        <Button
          type="button"
          unstyled
          disabled={!caps.canOpenSnapshot}
          aria-label={
            caps.canOpenSnapshot
              ? caps.snapshotLabel + '：' + displayTitle
              : caps.snapshotDisabledReason + '：' + displayTitle
          }
          title={caps.canOpenSnapshot ? caps.snapshotLabel : caps.snapshotDisabledReason}
          onClick={(event) => onOpenSnapshot(item, liveBookmarkId, event.currentTarget)}
          className={RAIL_ICON_BUTTON_CLASS}
        >
          <Icon name="FileText" size={12} aria-hidden="true" />
        </Button>

        <Button
          type="button"
          unstyled
          disabled={!caps.canOpenReminder}
          aria-label={
            caps.canOpenReminder
              ? '设为回看提醒：' + displayTitle
              : caps.reminderDisabledReason + '：' + displayTitle
          }
          title={caps.canOpenReminder ? '设为回看提醒' : caps.reminderDisabledReason}
          onClick={(event) => onOpenReminder(item, liveBookmarkId, event.currentTarget)}
          className={RAIL_ICON_BUTTON_CLASS}
        >
          <Icon name="Clock" size={12} aria-hidden="true" />
        </Button>

        <Button
          type="button"
          unstyled
          disabled={caps.isPromoted || isPromoting || !caps.safeHttp}
          aria-label={
            caps.isPromoted ? '已转存为书签：' + displayTitle : '转为书签：' + displayTitle
          }
          title={caps.isPromoted ? '已转存为书签' : '转为书签'}
          onClick={() => onPromoteBookmark(item)}
          className={cx(
            caps.isPromoted
              ? 'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-ds-xs bg-ds-success-soft text-ds-success-text transition-colors duration-ds-fast'
              : RAIL_ICON_BUTTON_CLASS
          )}
        >
          <span className="t-icon-swap h-3 w-3 shrink-0" aria-hidden="true">
            <span className="t-icon" data-visible={!caps.isPromoted}>
              <Icon name="BookmarkPlus" size={12} aria-hidden="true" />
            </span>
            <span className="t-icon" data-visible={caps.isPromoted}>
              <Icon name="Bookmark" size={12} aria-hidden="true" />
            </span>
          </span>
        </Button>

        <Button
          type="button"
          unstyled
          aria-label={'移除：' + displayTitle}
          title="移除"
          onClick={() => onRemoveItem(item)}
          className={RAIL_DELETE_BUTTON_CLASS}
        >
          <Icon name="Trash2" size={12} aria-hidden="true" />
        </Button>
      </div>
    </li>
  )
}

export function ReadLaterItemsList({
  items,
  bookmarkLookup,
  openInNewTab,
  promotingIds,
  onToggleDone,
  onOpenSnapshot,
  onOpenReminder,
  onPromoteBookmark,
  onRemoveItem,
  onRecordOpen,
  onOpenError
}: {
  items: readonly ReadLaterItem[]
  bookmarkLookup: LiveBookmarkLookup
  openInNewTab: boolean
  promotingIds: readonly string[]
  onToggleDone: (item: ReadLaterItem) => void
  onOpenSnapshot: (item: ReadLaterItem, liveBookmarkId: string, triggerElement: HTMLElement | null) => void
  onOpenReminder: (item: ReadLaterItem, liveBookmarkId: string, triggerElement: HTMLElement | null) => void
  onPromoteBookmark: (item: ReadLaterItem) => void
  onRemoveItem: (item: ReadLaterItem) => void
  onRecordOpen?: NewTabRecordOpenHandler
  onOpenError: (message: string) => void
}) {
  const listRef = useRef<HTMLUListElement | null>(null)
  const signature = useMemo(() => items.map((item) => item.id).join('|'), [items])
  useListFlip(listRef, {
    idAttribute: 'data-read-later-key',
    itemSelector: '[data-read-later-key]',
    signature,
    duration: 220,
    keyboardDuration: 140,
    exitDuration: 0
  })

  return (
    <ul ref={listRef} className="m-0 flex list-none flex-col gap-0.5 p-0">
      {items.map((item) => {
        const liveBookmarkId = resolveLiveBookmarkIdForItem(item, bookmarkLookup) ?? ''
        return (
          <ReadLaterRow
            key={item.id}
            item={item}
            liveBookmarkId={liveBookmarkId}
            openInNewTab={openInNewTab}
            isPromoting={promotingIds.includes(item.id)}
            onToggleDone={onToggleDone}
            onOpenSnapshot={onOpenSnapshot}
            onOpenReminder={onOpenReminder}
            onPromoteBookmark={onPromoteBookmark}
            onRemoveItem={onRemoveItem}
            onRecordOpen={onRecordOpen}
            onOpenError={onOpenError}
          />
        )
      })}
    </ul>
  )
}
