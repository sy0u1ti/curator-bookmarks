import { useEffect, useState } from 'react'
import '../../popup/popup.css'
import { PopupEmbeddedBookmarkManager } from '../../popup/PopupApp'
import { applyPopupBookmarkManagerTarget } from '../../popup/popup-controller'
import { hasBookmarkReload } from '../../popup/popup-reload'
import { parseBookmarkManagerAnchor } from '../../shared/extension-surfaces'
import { resolveDocumentTheme, useThemePreference } from '../../shared/theme'
import { navigateToOptionsSectionHash } from '../options-section-store'

export function BookmarksManagerPanel({
  sectionAnchor,
  sectionRevision
}: {
  sectionAnchor: string
  sectionRevision: number
}) {
  const [portalContainer, setPortalContainer] = useState<HTMLDivElement | null>(null)
  const resolvedTheme = resolveDocumentTheme(useThemePreference().resolved)

  useEffect(() => {
    // The user may have changed folders or searched since opening this link.
    if (sectionRevision === 0 && hasBookmarkReload()) return
    const target = parseBookmarkManagerAnchor(sectionAnchor)
    if (target.bookmarkId || target.folderId || target.query) {
      applyPopupBookmarkManagerTarget(target)
    }
  }, [sectionAnchor, sectionRevision])

  return (
    <section
      id="bookmarks"
      className="options-bookmarks-section"
      aria-labelledby="bookmarks-title"
    >
      <h1 id="bookmarks-title" className="sr-only">全部书签</h1>
      <div
        id="popup-root"
        data-popup-ready="true"
        data-popup-embedded="options"
        ref={setPortalContainer}
      >
        <div className={`curator-react-root ${resolvedTheme}`} data-theme={resolvedTheme}>
          <PopupEmbeddedBookmarkManager
            portalContainer={portalContainer}
            onOpenSnapshotSettings={() => navigateToOptionsSectionHash('#general:full-text')}
            onOpenInboxSection={() => navigateToOptionsSectionHash('#inbox')}
          />
        </div>
      </div>
    </section>
  )
}
