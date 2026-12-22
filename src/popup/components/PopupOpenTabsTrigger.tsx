import { useEffect } from 'react'
import { Button } from '../../ui/base/Button'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { setPopupInboxOpen, usePopupInboxOpen } from '../popup-inbox-state'
import {
  isPopupOpenTabsOpen,
  prefetchPopupOpenTabsSnapshot,
  setPopupOpenTabsOpen,
  usePopupOpenTabsOpen
} from '../popup-open-tabs-state'
import { closePopupQuickTag } from '../popup-quick-tag-state'
import { setPopupReadLaterOpen } from '../popup-read-later-state'
import { setPopupSyncOpen } from '../popup-sync-state'

export function togglePopupOpenTabsPanel(): void {
  const next = !isPopupOpenTabsOpen()
  if (next) {
    setPopupInboxOpen(false)
    setPopupReadLaterOpen(false)
    setPopupSyncOpen(false)
    closePopupQuickTag()
  }
  setPopupOpenTabsOpen(next)
}

export function PopupOpenTabsTrigger() {
  const open = usePopupOpenTabsOpen()
  const inboxOpen = usePopupInboxOpen()

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void prefetchPopupOpenTabsSnapshot()
    }, 80)
    return () => window.clearTimeout(timer)
  }, [])

  const warmSnapshot = () => {
    void prefetchPopupOpenTabsSnapshot({ force: true })
  }

  return (
    <Button
      id="popup-open-tabs-toggle"
      size="icon-sm"
      variant="ghost"
      aria-label="打开当前窗口标签页台"
      aria-pressed={open}
      title="当前窗口标签页 (Alt+O)"
      className={cx('relative', open && 'bg-ds-accent-soft text-ds-accent-text hover:bg-ds-accent-soft hover:text-ds-accent-text')}
      onPointerEnter={warmSnapshot}
      onFocus={warmSnapshot}
      onClick={togglePopupOpenTabsPanel}
    >
      <Icon name="Layers" size={16} aria-hidden="true" />
      <span
        className="alt-shortcut-badge"
        data-alt-hint-key="O"
        data-alt-hint-disabled={inboxOpen ? 'true' : undefined}
        aria-hidden="true"
      >
        O
      </span>
    </Button>
  )
}
