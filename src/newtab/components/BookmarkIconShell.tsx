import { useCallback, useState, type Ref } from 'react'
import { cx } from '../../ui/base/utils'
import { getBookmarkInitialStyle, matchesChromeDefaultFavicon } from '../../shared/favicon-cache'
import {
  clearActiveFaviconSource,
  isChromeFaviconSource,
  resolveActiveFaviconForChromeSource
} from '../active-favicon'
import {
  isNewtabFaviconReady,
  markNewtabFaviconNotReady,
  markNewtabFaviconReady
} from '../newtab-favicon-readiness'
import { getCachedFaviconContrast, readFaviconContrast, type FaviconContrast } from '../favicon-contrast'

export interface BookmarkIconShellFavicon {
  fetchpriority: 'high' | 'low' | 'auto'
  loading: 'eager' | 'lazy'
  pageUrl: string
  src: string
}

export interface BookmarkIconShellProps {
  className?: string
  customIcon: boolean
  fallbackLabel: string
  favicon: BookmarkIconShellFavicon
  parameterized?: boolean
  ref?: Ref<HTMLSpanElement>
}

const BOOKMARK_ICON_SHELL_CLASS = 'bookmark-icon-shell relative grid h-[var(--icon-shell-size)] w-[var(--icon-shell-size)] place-items-center overflow-hidden rounded-[var(--ui-radius-control)] border border-transparent bg-[rgba(255,255,255,0.055)] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.075)] [transition:var(--bookmark-icon-transition,border-color_var(--bookmark-hover-duration,var(--ds-motion-feedback))_var(--ui-ease-standard),background-color_var(--bookmark-hover-duration,var(--ds-motion-feedback))_var(--ui-ease-standard),box-shadow_var(--bookmark-hover-duration,var(--ds-motion-feedback))_var(--ui-ease-standard))]'
const BOOKMARK_FAVICON_CLASS = 'bookmark-favicon relative z-[1] block h-[calc(var(--icon-shell-size)_-_2_*_round(nearest,calc(var(--icon-shell-size)_*_0.16),1px))] w-[calc(var(--icon-shell-size)_-_2_*_round(nearest,calc(var(--icon-shell-size)_*_0.16),1px))] rounded-ds-xs object-contain opacity-0 [transform:scale(0.92)] [transition:opacity_var(--icon-swap-dur)_var(--icon-swap-ease),transform_var(--icon-swap-dur)_var(--icon-swap-ease)] data-[favicon-ready=true]:opacity-100 data-[favicon-ready=true]:[transform:scale(1)] [-webkit-user-drag:none] motion-reduce:transition-none motion-reduce:[transform:none]'
const BOOKMARK_CUSTOM_FAVICON_CLASS = 'custom-icon h-[calc(var(--icon-shell-size)_-_2_*_round(nearest,calc(var(--icon-shell-size)_*_0.1),1px))] w-[calc(var(--icon-shell-size)_-_2_*_round(nearest,calc(var(--icon-shell-size)_*_0.1),1px))] rounded-ds-xs object-cover'
const BOOKMARK_FALLBACK_CLASS = 'bookmark-fallback absolute grid h-[calc(var(--icon-shell-size)_-_2_*_round(nearest,calc(var(--icon-shell-size)_*_0.12),1px))] w-[calc(var(--icon-shell-size)_-_2_*_round(nearest,calc(var(--icon-shell-size)_*_0.12),1px))] place-items-center rounded-ds-xs bg-[var(--ui-surface-pressed)] text-[13px] font-extrabold leading-none text-[var(--ui-text-primary)] [transform:scale(1)] [transition:opacity_var(--icon-swap-dur)_var(--icon-swap-ease),transform_var(--icon-swap-dur)_var(--icon-swap-ease)] data-[favicon-ready=true]:opacity-0 data-[favicon-ready=true]:[transform:scale(0.96)] motion-reduce:transition-none motion-reduce:[transform:none]'

function addSourceToSet(current: Set<string>, source: string): Set<string> {
  if (current.has(source)) {
    return current
  }
  const next = new Set(current)
  next.add(source)
  return next
}

const BOOKMARK_PARAMETERIZED_BADGE_CLASS =
  'pointer-events-none absolute right-0.5 bottom-0.5 z-[2] inline-flex h-[14px] items-center rounded-ds-xs border border-[var(--ui-divider-strong)] bg-[rgba(15,17,22,0.82)] px-1 font-mono text-[9px] font-semibold leading-none text-[var(--ui-text-primary)]'

export function BookmarkIconShell({
  className,
  customIcon,
  fallbackLabel,
  favicon,
  parameterized = false,
  ref
}: BookmarkIconShellProps) {
  const [failedSources, setFailedSources] = useState(() => new Set<string>())
  const [loadedSources, setLoadedSources] = useState(() => {
    const sources = new Set<string>()
    if (isNewtabFaviconReady(favicon.src)) {
      sources.add(favicon.src)
    }
    return sources
  })
  // 主动获取的站点图标作为本地覆盖层叠加在视图模型之上：视图模型保留浏览器
  // 图标来源，覆盖层只替换当前展示，避免为一次图标解析重建整棵书签树。
  const [activeSource, setActiveSource] = useState<{ forSource: string; src: string } | null>(null)
  const source = activeSource && activeSource.forSource === favicon.src ? activeSource.src : favicon.src
  const missing = failedSources.has(source)
  const loaded = loadedSources.has(source) || isNewtabFaviconReady(source)
  const [contrast, setContrast] = useState<{ source: string; value: FaviconContrast } | null>(null)
  const iconContrast = customIcon || missing ? 'original'
    : contrast?.source === source ? contrast.value : getCachedFaviconContrast(source)
  const updateContrast = useCallback((image: HTMLImageElement) => {
    if (customIcon) return
    const value = readFaviconContrast(image, source)
    if (value !== iconContrast) setContrast({ source, value })
  }, [customIcon, iconContrast, source])
  const setFaviconRef = useCallback((image: HTMLImageElement | null) => {
    if (image?.complete && image.naturalWidth) updateContrast(image)
  }, [updateContrast])
  const markSourceReady = useCallback((nextSource: string) => {
    markNewtabFaviconReady(nextSource)
    setLoadedSources((current) => addSourceToSet(current, nextSource))
  }, [])
  const resolveChromeSource = useCallback((chromeSource: string) => {
    if (customIcon || !favicon.pageUrl) {
      return
    }
    void resolveActiveFaviconForChromeSource(chromeSource).then((activeSrc) => {
      if (!activeSrc || activeSrc === favicon.src) {
        return
      }
      // 探测阶段已经确认图标可加载，先标记就绪再替换来源，避免回退字母闪现。
      markSourceReady(activeSrc)
      setActiveSource({ forSource: favicon.src, src: activeSrc })
    })
  }, [customIcon, favicon.pageUrl, favicon.src, markSourceReady])

  return (
    <span
      className={cx(BOOKMARK_ICON_SHELL_CLASS, className, missing && 'favicon-missing')}
      data-icon-contrast={iconContrast}
      aria-hidden="true"
      ref={ref}
    >
      <img
        className={cx(
          BOOKMARK_FAVICON_CLASS,
          customIcon && BOOKMARK_CUSTOM_FAVICON_CLASS
        )}
        data-favicon-ready={loaded && !missing ? 'true' : undefined}
        src={source}
        alt=""
        width={32}
        height={32}
        draggable={false}
        hidden={missing}
        loading={favicon.loading}
        decoding={loaded ? 'sync' : 'async'}
        fetchPriority={favicon.fetchpriority}
        referrerPolicy="no-referrer"
        ref={setFaviconRef}
        onLoad={async (event) => {
          const image = event.currentTarget
          if (!customIcon && isChromeFaviconSource(source)) {
            const placeholder = await matchesChromeDefaultFavicon(source, image)
            if (!image.isConnected || image.getAttribute('src') !== source) return
            if (placeholder) {
              markNewtabFaviconNotReady(source)
              setFailedSources(current => addSourceToSet(current, source))
              resolveChromeSource(source)
              return
            }
          }
          updateContrast(image)
          markNewtabFaviconReady(source)
          setLoadedSources((current) => addSourceToSet(current, source))
        }}
        onError={() => {
          markNewtabFaviconNotReady(source)
          setFailedSources((current) => addSourceToSet(current, source))
          if (customIcon || !favicon.pageUrl) {
            return
          }
          if (isChromeFaviconSource(source)) {
            resolveChromeSource(source)
            return
          }
          clearActiveFaviconSource(favicon.pageUrl)
        }}
      />
      <span
        className={BOOKMARK_FALLBACK_CLASS}
        style={{ ...getBookmarkInitialStyle(fallbackLabel), fontSize: 'clamp(10px, calc(var(--icon-shell-size) * 0.43), 28px)' }}
        data-favicon-ready={loaded && !missing ? 'true' : undefined}
      >
        {fallbackLabel}
      </span>
      {parameterized ? (
        <span
          className={BOOKMARK_PARAMETERIZED_BADGE_CLASS}
          data-parameterized-badge="true"
          aria-hidden="true"
        >
          {'{…}'}
        </span>
      ) : null}
    </span>
  )
}
