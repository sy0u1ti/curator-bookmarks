import { memo } from 'react'
import {
  buildChromeFaviconUrl,
  getBookmarkInitial,
  getBookmarkInitialStyle,
  matchesChromeDefaultFavicon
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
  return (
    <span className={cx('relative inline-grid shrink-0 place-items-center', className)} aria-hidden="true">
      {src ? (
        <img
          key={src}
          src={src}
          alt=""
          width={16}
          height={16}
          draggable={false}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className="peer/favicon block size-4 rounded-ds-xs object-contain opacity-0 transition-opacity duration-ds-fast data-[ready=true]:opacity-100 motion-reduce:transition-none"
          onLoad={async event => {
            const image = event.currentTarget
            const placeholder = !customIcon && await matchesChromeDefaultFavicon(src, image)
            if (!placeholder && image.isConnected) image.dataset.ready = 'true'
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
