import { memo, useCallback, useEffect, useState } from 'react'
import {
  buildChromeFaviconUrl,
  FAVICON_FAILURE_TTL_MS,
  clearFaviconMissing,
  getBookmarkInitial,
  getBookmarkInitialStyle,
  isFaviconKnownMissing,
  markFaviconMissing,
  matchesChromeDefaultFavicon,
  matchesChromeDefaultFaviconSync
} from '../../shared/favicon-cache'
import { cx } from '../base/utils'

function localFavicon(url: string): string {
  if (!/^https?:\/\//i.test(url) || typeof chrome === 'undefined' || !chrome.runtime?.getURL) return ''
  try {
    return buildChromeFaviconUrl(chrome.runtime.getURL('/_favicon/'), url)
  } catch {
    return ''
  }
}

// Keep readiness on the keyed image. Loading an icon in a scrolling list
// should not schedule another React commit or hide the next URL's initial.
export const BookmarkFavicon = memo(function BookmarkFavicon({
  className, title, url, customIcon
}: {
  className: string
  title: string
  url: string
  customIcon?: string
}) {
  const src = customIcon || localFavicon(url)
  const initial = getBookmarkInitial(title || url)
  const [failureTick, setFailureTick] = useState(0)
  const missing = Boolean(src && isFaviconKnownMissing(src))
  useEffect(() => {
    if (!src || !isFaviconKnownMissing(src)) return
    const timer = setTimeout(() => {
      clearFaviconMissing(src)
      setFailureTick(current => current + 1)
    }, FAVICON_FAILURE_TTL_MS)
    return () => clearTimeout(timer)
  }, [src, failureTick])
  const verifyLoaded = useCallback((image: HTMLImageElement, withoutTransition: boolean) => {
    if (!src || !image.isConnected || !image.naturalWidth) return
    const commitReady = () => {
      clearFaviconMissing(src)
      if (!image.isConnected) return
      if (withoutTransition) image.style.transition = 'none'
      image.dataset.ready = 'true'
      if (withoutTransition) {
        window.requestAnimationFrame(() => {
          if (image.isConnected) image.style.removeProperty('transition')
        })
      }
    }
    if (!customIcon) {
      const syncPlaceholder = matchesChromeDefaultFaviconSync(src, image)
      if (syncPlaceholder === true) {
        markFaviconMissing(src)
        setFailureTick(current => current + 1)
        return
      }
      if (syncPlaceholder === null) {
        void matchesChromeDefaultFavicon(src, image).then((placeholder) => {
          if (!image.isConnected || image.getAttribute('src') !== src) return
          if (placeholder) {
            markFaviconMissing(src)
            setFailureTick(current => current + 1)
            return
          }
          commitReady()
        })
        return
      }
    }
    commitReady()
  }, [customIcon, src])
  const setImageRef = useCallback((image: HTMLImageElement | null) => {
    if (image && image.complete && image.naturalWidth > 0) {
      verifyLoaded(image, true)
    }
  }, [verifyLoaded])
  return (
    <span className={cx('relative inline-grid shrink-0 place-items-center', className)} aria-hidden="true">
      {src && !missing ? (
        <img
          key={src}
          ref={setImageRef}
          src={src}
          alt=""
          width={16}
          height={16}
          draggable={false}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="peer/favicon block size-4 rounded-ds-xs object-contain opacity-0 transition-opacity duration-ds-fast data-[ready=true]:opacity-100 motion-reduce:transition-none"
          onLoad={event => {
            verifyLoaded(event.currentTarget, false)
          }}
          onError={() => {
            markFaviconMissing(src)
            setFailureTick(current => current + 1)
          }}
        />
      ) : null}
      <span
        className="absolute grid size-4 place-items-center rounded-ds-xs text-[10px] font-bold leading-none transition-opacity duration-ds-fast peer-data-[ready=true]/favicon:opacity-0 motion-reduce:transition-none"
        style={getBookmarkInitialStyle(initial)}
      >
        {initial}
      </span>
    </span>
  )
})
