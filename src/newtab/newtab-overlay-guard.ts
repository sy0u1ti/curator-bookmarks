import {
  hasOpenNewtabBookmarkMenu,
  isNewtabBookmarkQrOpen,
  isNewtabBookmarkQuicklinkOpen,
  isNewtabBookmarkQuickTagOpen,
  isNewtabBookmarkReminderOpen,
  isNewtabBookmarkSnapshotOpen
} from './newtab-bookmark-menu-store'
import { getNewtabBookmarkInboxView } from './newtab-inbox-popover-store'
import { getNewtabSettingsDrawerView } from './newtab-settings-drawer-store'
import { isSettingsDrawerModalViewport } from './settings-drawer-mode'
import { isNewtabShortcutsOpen } from './newtab-shortcuts-store'
import { isBookmarkPasteOpen } from './newtab-paste-store'
import { getWallpaperGalleryModalView } from './wallpaper-gallery-store'

export interface NewtabBlockingOverlayOptions {
  ignoreShortcuts?: boolean
  includeBookmarkMenus?: boolean
  includeDomModals?: boolean
  ignoreNonModalSettingsDrawer?: boolean
}

export function hasBlockingNewtabOverlay(
  options: NewtabBlockingOverlayOptions = {}
): boolean {
  const {
    ignoreShortcuts = false,
    includeBookmarkMenus = true,
    includeDomModals = true,
    ignoreNonModalSettingsDrawer = false
  } = options

  if (getNewtabSettingsDrawerView().open && (!ignoreNonModalSettingsDrawer || isSettingsDrawerModalViewport())) {
    return true
  }
  if (getNewtabBookmarkInboxView().open || isBookmarkPasteOpen()) {
    return true
  }
  if (getWallpaperGalleryModalView().open) {
    return true
  }
  if (!ignoreShortcuts && isNewtabShortcutsOpen()) {
    return true
  }
  if (isNewtabBookmarkQrOpen() || isNewtabBookmarkReminderOpen() || isNewtabBookmarkQuicklinkOpen() || isNewtabBookmarkQuickTagOpen() || isNewtabBookmarkSnapshotOpen()) {
    return true
  }
  if (includeBookmarkMenus && hasOpenNewtabBookmarkMenu()) {
    return true
  }
  if (includeDomModals && typeof document !== 'undefined') {
    if (document.querySelector('[aria-modal="true"]')) {
      return true
    }
  }
  return false
}
