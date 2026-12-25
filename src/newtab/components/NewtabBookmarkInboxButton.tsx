import { lazy, Suspense, useEffect, useState } from 'react'
import {
  BOOKMARK_REMINDERS_STORAGE_KEY,
  normalizeBookmarkRemindersState
} from '../../shared/bookmark-reminders'
import { STORAGE_KEYS } from '../../shared/constants'
import { isInboxItemPending, normalizeInboxState } from '../../shared/inbox'
import {
  READ_LATER_STORAGE_KEY,
  countReadLaterItems,
  normalizeReadLaterState
} from '../../shared/read-later'
import { getLocalStorage } from '../../shared/storage'
import { Button } from '../../ui/base/Button'
import { Popover } from '../../ui/base/Popover'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import {
  openNewtabBookmarkInbox,
  setNewtabBookmarkInboxOpen,
  useNewtabBookmarkInboxView,
  type NewtabBookmarkInboxTab
} from '../newtab-inbox-popover-store'
import { NewtabGlassSurface } from './NewtabGlassSurface'

const LazyNewtabBookmarkInboxPanel = lazy(() =>
  import('./NewtabBookmarkInboxPanel').then((module) => ({
    default: module.NewtabBookmarkInboxPanel
  }))
)

interface InboxBadgeCounts {
  inbox: number
  readLater: number
  overdueReminders: number
}

const EMPTY_COUNTS: InboxBadgeCounts = {
  inbox: 0,
  readLater: 0,
  overdueReminders: 0
}

function readBadgeCountsFromStorageRecord(
  record: Record<string, unknown>,
  nowMs: number
): InboxBadgeCounts {
  const inbox = normalizeInboxState(record[STORAGE_KEYS.inboxState]).items.filter(
    isInboxItemPending
  ).length
  const readLater = countReadLaterItems(
    normalizeReadLaterState(record[READ_LATER_STORAGE_KEY])
  ).unreadCount
  const overdueReminders = normalizeBookmarkRemindersState(
    record[BOOKMARK_REMINDERS_STORAGE_KEY]
  ).items.filter((item) => item.status === 'pending' && item.remindAt <= nowMs).length
  return { inbox, readLater, overdueReminders }
}

export function NewtabBookmarkInboxButton({
  buttonClassName,
  backgroundProps,
  hidden,
  onBeforeOpen
}: {
  buttonClassName: string
  backgroundProps?: Record<string, unknown>
  hidden: boolean
  onBeforeOpen?: () => void
}) {
  const view = useNewtabBookmarkInboxView()
  const [counts, setCounts] = useState<InboxBadgeCounts>(EMPTY_COUNTS)

  useEffect(() => {
    let active = true
    const loadCounts = async () => {
      if (typeof chrome === 'undefined' || !chrome.storage?.local) {
        return
      }
      try {
        const stored = await getLocalStorage<Record<string, unknown>>([
          STORAGE_KEYS.inboxState,
          READ_LATER_STORAGE_KEY,
          BOOKMARK_REMINDERS_STORAGE_KEY
        ])
        if (active) {
          setCounts(readBadgeCountsFromStorageRecord(stored, Date.now()))
        }
      } catch {
        // Ignore silent badge load failure.
      }
    }

    void loadCounts()

    const storageOnChanged =
      typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' || !active) {
        return
      }
      const relevant =
        STORAGE_KEYS.inboxState in changes ||
        READ_LATER_STORAGE_KEY in changes ||
        BOOKMARK_REMINDERS_STORAGE_KEY in changes
      if (!relevant) {
        return
      }
      const nowMs = Date.now()
      setCounts((prev) => ({
        inbox:
          STORAGE_KEYS.inboxState in changes
            ? normalizeInboxState(changes[STORAGE_KEYS.inboxState]?.newValue).items.filter(
                isInboxItemPending
              ).length
            : prev.inbox,
        readLater:
          READ_LATER_STORAGE_KEY in changes
            ? countReadLaterItems(
                normalizeReadLaterState(changes[READ_LATER_STORAGE_KEY]?.newValue)
              ).unreadCount
            : prev.readLater,
        overdueReminders:
          BOOKMARK_REMINDERS_STORAGE_KEY in changes
            ? normalizeBookmarkRemindersState(
                changes[BOOKMARK_REMINDERS_STORAGE_KEY]?.newValue
              ).items.filter((item) => item.status === 'pending' && item.remindAt <= nowMs).length
            : prev.overdueReminders
      }))
    }

    storageOnChanged?.addListener(handleStorageChanged)
    return () => {
      active = false
      storageOnChanged?.removeListener(handleStorageChanged)
    }
  }, [])

  useEffect(() => {
    if (hidden) {
      return
    }
    const syncRemindersHash = () => {
      if (window.location.hash !== '#reminders') {
        return
      }
      onBeforeOpen?.()
      openNewtabBookmarkInbox('reminders')
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`)
    }
    syncRemindersHash()
    window.addEventListener('hashchange', syncRemindersHash)
    return () => {
      window.removeEventListener('hashchange', syncRemindersHash)
    }
  }, [hidden, onBeforeOpen])

  useEffect(() => {
    if (hidden && view.open) {
      setNewtabBookmarkInboxOpen(false)
    }
  }, [hidden, view.open])

  const totalBadgeCount = counts.inbox + counts.readLater + counts.overdueReminders
  const badgeText = totalBadgeCount > 99 ? '99+' : String(totalBadgeCount)

  const resolvePreferredTab = (): NewtabBookmarkInboxTab => {
    if (counts.overdueReminders > 0) return 'reminders'
    if (counts.inbox > 0) return 'inbox'
    if (counts.readLater > 0) return 'read-later'
    return view.activeTab
  }

  const ariaLabel =
    totalBadgeCount > 0
      ? `打开书签收件箱（${totalBadgeCount} 项待处理）`
      : '打开书签收件箱（待整理 · 稍后阅读 · 定时回看）'

  return (
    <Popover
      id="newtab-inbox-popover"
      open={!hidden && view.open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) {
          onBeforeOpen?.()
          setNewtabBookmarkInboxOpen(true, resolvePreferredTab())
        } else {
          setNewtabBookmarkInboxOpen(false)
        }
      }}
      align="end"
      side="bottom"
      sideOffset={10}
      collisionPadding={12}
      keepMounted={false}
      showArrow={false}
      popupClassName="w-[min(430px,calc(100vw-24px))] max-w-none p-3.5 max-[420px]:p-3"
      trigger={
        <NewtabGlassSurface
          as={Button}
          id="newtab-inbox-trigger"
          className={cx(
            buttonClassName,
            hidden && 'pointer-events-none invisible opacity-0',
            !hidden &&
              view.open &&
              '!translate-x-0 !translate-y-0 !scale-100 !opacity-100 border-[var(--newtab-glass-slider-fill)] text-[var(--ui-text-primary)]'
          )}
          type="button"
          aria-label={ariaLabel}
          title={ariaLabel}
          aria-controls="newtab-inbox-popover"
          aria-expanded={!hidden && view.open ? 'true' : 'false'}
          aria-hidden={hidden || undefined}
          tabIndex={hidden ? -1 : 0}
          {...backgroundProps}
          unstyled
        >
          <Icon name="Inbox" size={18} aria-hidden="true" />
          {totalBadgeCount > 0 ? (
            <span
              aria-hidden="true"
              data-inbox-badge-count={totalBadgeCount}
              className={cx(
                'pointer-events-none absolute -top-1 -right-1 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-none tabular-nums shadow-ds-popover transition-colors duration-ds-fast ease-ds-standard motion-reduce:transition-none',
                counts.overdueReminders > 0
                  ? 'bg-ds-warning text-ds-page'
                  : 'bg-ds-accent text-ds-accent-contrast'
              )}
            >
              <RollingNumber text={badgeText} numericValue={totalBadgeCount} />
            </span>
          ) : null}
        </NewtabGlassSurface>
      }
    >
      <Suspense
        fallback={
          <div className="flex h-[min(468px,calc(100dvh-104px))] items-center justify-center text-xs text-ds-text-muted">
            正在载入书签收件箱…
          </div>
        }
      >
        <LazyNewtabBookmarkInboxPanel />
      </Suspense>
    </Popover>
  )
}
