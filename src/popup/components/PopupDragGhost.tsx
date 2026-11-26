import { type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../../ui/icons/Icon'
import { cx } from '../../ui/base/utils'
import type { PopupFolderDragPreview } from '../popup-folder-drop'

function getDragGhostFaviconSrc(url: string): string {
  if (!url || typeof chrome === 'undefined' || !chrome.runtime?.getURL) {
    return ''
  }
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return ''
    }
    return `${chrome.runtime.getURL('/_favicon/')}?pageUrl=${encodeURIComponent(url)}&size=32`
  } catch {
    return ''
  }
}

export function PopupDragGhost({
  ghostRef,
  preview
}: {
  ghostRef: RefObject<HTMLDivElement | null>
  preview: PopupFolderDragPreview | null
}) {
  if (!preview || typeof document === 'undefined') {
    return null
  }
  const faviconSrc = getDragGhostFaviconSrc(preview.url)
  const hasTarget = Boolean(preview.dropTargetFolderId)

  return createPortal(
    <div
      ref={ghostRef}
      className={cx(
        'popup-folder-drag-ghost pointer-events-none fixed left-0 top-0 z-[10060] inline-flex max-w-[236px] select-none items-center gap-2 rounded-ds-sm border bg-ds-surface-3 px-2.5 py-1.5 text-xs font-medium text-ds-text-primary shadow-ds-popover',
        hasTarget ? 'border-ds-accent-line' : 'border-ds-border-hover'
      )}
      data-has-target={hasTarget ? 'true' : undefined}
      aria-hidden="true"
      style={{
        transform: `translate3d(${Math.round(preview.initialX + 14)}px, ${Math.round(preview.initialY + 12)}px, 0)`
      }}
    >
      {faviconSrc ? (
        <img
          src={faviconSrc}
          alt=""
          width={14}
          height={14}
          className="h-3.5 w-3.5 flex-none rounded-ds-xs object-contain"
        />
      ) : (
        <Icon name="Bookmark" size={13} className="flex-none text-ds-text-secondary" aria-hidden="true" />
      )}
      <span className="min-w-0 truncate">{preview.title}</span>
      {preview.count > 1 ? (
        <span className="flex-none rounded-full bg-ds-accent-soft px-1.5 py-0.5 text-[11px] font-semibold leading-none text-ds-accent-text [font-variant-numeric:tabular-nums]">
          ×{preview.count}
        </span>
      ) : null}
    </div>,
    document.body
  )
}
