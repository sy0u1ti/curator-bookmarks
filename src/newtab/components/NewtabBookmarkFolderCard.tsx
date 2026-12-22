import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { Icon } from '../../ui/icons/Icon'
import {
  clearFaviconMissing,
  FAVICON_FAILURE_TTL_MS,
  getBookmarkInitialStyle,
  isFaviconKnownMissing,
  markFaviconMissing,
  matchesChromeDefaultFavicon
} from '../../shared/favicon-cache'
import { NumberPop } from '../../ui/motion/NumberPop'
import type { BookmarkFolderCardViewModel } from '../newtab-bookmark-content-store'
import {
  BOOKMARK_FOLDER_CARD_COUNT_CLASS,
  BOOKMARK_FOLDER_CARD_GRID_CLASS,
  BOOKMARK_FOLDER_CARD_ICON_CLASS,
  getBookmarkTileClass,
  getBookmarkTitleClass
} from './bookmarkTileClasses'
import { NewtabGlassSurface } from './NewtabGlassSurface'

const PREVIEW_SLOT_INDICES = [0, 1, 2, 3] as const
const FOLDER_PREVIEW_GRID_CLASS = 'grid h-full w-full grid-cols-2 grid-rows-2 place-items-center gap-[2px] p-[3px]'
const FOLDER_PREVIEW_CELL_CLASS = 'flex h-full w-full max-h-[14px] max-w-[14px] items-center justify-center overflow-hidden rounded-ds-xs'
const FOLDER_PREVIEW_IMG_CLASS = 'h-full w-full rounded-ds-xs object-contain'
const FOLDER_PREVIEW_FALLBACK_CLASS = 'flex h-full w-full items-center justify-center rounded-ds-xs bg-[var(--ui-surface-raised)] text-[7px] font-semibold leading-none text-[var(--ui-text-secondary)]'
const FOLDER_PREVIEW_EMPTY_CLASS = 'h-full w-full rounded-ds-xs bg-[var(--ui-surface-raised)] opacity-70'

export function BookmarkFolderCard({
  folder,
  onBeforeOpen,
  showTitles
}: {
  folder: BookmarkFolderCardViewModel
  onBeforeOpen?: (element: HTMLElement) => void
  showTitles: boolean
}) {
  const [failedSources, setFailedSources] = useState<ReadonlySet<string>>(() => new Set())
  const failureTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const markFailed = useCallback((src: string) => {
    markFaviconMissing(src)
    setFailedSources((current) => {
      if (current.has(src)) return current
      const next = new Set(current)
      next.add(src)
      return next
    })
    const previous = failureTimers.current.get(src)
    if (previous) clearTimeout(previous)
    const timer = setTimeout(() => {
      failureTimers.current.delete(src)
      clearFaviconMissing(src)
      setFailedSources((current) => {
        if (!current.has(src)) return current
        const next = new Set(current)
        next.delete(src)
        return next
      })
    }, FAVICON_FAILURE_TTL_MS)
    failureTimers.current.set(src, timer)
  }, [])
  useEffect(() => () => {
    for (const timer of failureTimers.current.values()) clearTimeout(timer)
    failureTimers.current.clear()
  }, [])

  const previewIcons = folder.previewIcons || []
  const hasPreviewIcons = previewIcons.length > 0

  return (
    <NewtabGlassSurface
      as="button"
      className={showTitles
        ? `${getBookmarkTileClass({ showTitles })} ${BOOKMARK_FOLDER_CARD_GRID_CLASS}`
        : getBookmarkTileClass({ showTitles })}
      type="button"
      title={folder.title}
      data-folder-card-id={folder.folderId}
      aria-label={`进入文件夹「${folder.title}」，${folder.bookmarkCount} 个书签`}
      onClick={(event: ReactMouseEvent<HTMLButtonElement>) => {
        onBeforeOpen?.(event.currentTarget)
        folder.onOpen(event)
      }}
      onContextMenu={folder.onContextMenu}
    >
      <span className={BOOKMARK_FOLDER_CARD_ICON_CLASS} aria-hidden="true">
        {hasPreviewIcons ? (
          <span
            className={FOLDER_PREVIEW_GRID_CLASS}
            data-folder-preview-grid="true"
            data-folder-preview-count={String(previewIcons.length)}
          >
            {PREVIEW_SLOT_INDICES.map((slotIndex) => {
              const icon = previewIcons[slotIndex]
              if (!icon) {
                return (
                  <span className={FOLDER_PREVIEW_CELL_CLASS} key={`empty-${slotIndex}`}>
                    <span className={FOLDER_PREVIEW_EMPTY_CLASS} data-folder-preview-empty="true" />
                  </span>
                )
              }
              const failed = !icon.src || failedSources.has(icon.src) || isFaviconKnownMissing(icon.src)
              return (
                <span className={FOLDER_PREVIEW_CELL_CLASS} data-preview-bookmark={icon.id} key={icon.id || `slot-${slotIndex}`}>
                  {failed ? (
                    <span className={FOLDER_PREVIEW_FALLBACK_CLASS} style={getBookmarkInitialStyle(icon.fallbackLabel)} data-folder-preview-fallback="true">
                      {icon.fallbackLabel}
                    </span>
                  ) : (
                    <img
                      className={FOLDER_PREVIEW_IMG_CLASS}
                      src={icon.src}
                      alt=""
                      width={14}
                      height={14}
                      draggable={false}
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      onLoad={async event => {
                        if (await matchesChromeDefaultFavicon(icon.src, event.currentTarget)) {
                          markFailed(icon.src)
                        }
                      }}
                      onError={() => {
                        markFailed(icon.src)
                      }}
                    />
                  )}
                </span>
              )
            })}
          </span>
        ) : (
          <Icon name="Folder" size={20} />
        )}
      </span>
      <span className={getBookmarkTitleClass()} hidden={!showTitles}>{folder.title}</span>
      <span className={BOOKMARK_FOLDER_CARD_COUNT_CLASS} aria-hidden="true">
        <NumberPop text={folder.bookmarkCount} />
      </span>
    </NewtabGlassSurface>
  )
}
