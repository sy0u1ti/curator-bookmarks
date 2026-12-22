import { useCallback, useEffect, useRef, useState, type Ref } from 'react'
import { cx } from '../../ui/base/utils'
import {
  clearFaviconMissing,
  FAVICON_FAILURE_TTL_MS,
  getBookmarkInitialStyle,
  isFaviconKnownMissing,
  markFaviconMissing,
  matchesChromeDefaultFavicon,
  matchesChromeDefaultFaviconSync,
  warmChromeDefaultFaviconSignature
} from '../../shared/favicon-cache'
import {
  clearActiveFaviconSource,
  isActiveFaviconKnownMissing,
  isChromeFaviconSource,
  resolveActiveFaviconForChromeSource
} from '../active-favicon'
import {
  isNewtabFaviconReady,
  markNewtabFaviconNotReady,
  markNewtabFaviconReady,
  notifyNewtabFaviconSettled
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
  const failureTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const markFailed = useCallback((failedSource: string) => {
    markFaviconMissing(failedSource)
    setFailedSources(current => addSourceToSet(current, failedSource))
    const previous = failureTimers.current.get(failedSource)
    if (previous) clearTimeout(previous)
    const timer = setTimeout(() => {
      failureTimers.current.delete(failedSource)
      clearFaviconMissing(failedSource)
      setFailedSources(current => {
        if (!current.has(failedSource)) return current
        const next = new Set(current)
        next.delete(failedSource)
        return next
      })
    }, FAVICON_FAILURE_TTL_MS)
    failureTimers.current.set(failedSource, timer)
  }, [])
  useEffect(() => () => {
    for (const timer of failureTimers.current.values()) clearTimeout(timer)
    failureTimers.current.clear()
  }, [])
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
  const missing = failedSources.has(source) || isFaviconKnownMissing(source)
  const knownMissing = !customIcon && isChromeFaviconSource(source) && isActiveFaviconKnownMissing(favicon.pageUrl)
  const loaded = loadedSources.has(source) || isNewtabFaviconReady(source)
  const [contrast, setContrast] = useState<{ source: string; value: FaviconContrast } | null>(null)
  const iconContrast = customIcon || missing ? 'original'
    : contrast?.source === source ? contrast.value : getCachedFaviconContrast(source)
  const imageElementRef = useRef<HTMLImageElement | null>(null)
  const fallbackElementRef = useRef<HTMLSpanElement | null>(null)
  const updateContrast = useCallback((image: HTMLImageElement) => {
    if (customIcon) return
    const value = readFaviconContrast(image, source)
    if (value !== iconContrast) setContrast({ source, value })
  }, [customIcon, iconContrast, source])
  const markSourceReady = useCallback((readySource: string) => {
    markNewtabFaviconReady(readySource)
    setLoadedSources((current) => addSourceToSet(current, readySource))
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
      notifyNewtabFaviconSettled()
    })
  }, [customIcon, favicon.pageUrl, favicon.src, markSourceReady])
  const revealDecodedImage = useCallback((image: HTMLImageElement, withoutTransition: boolean) => {
    clearFaviconMissing(source)
    updateContrast(image)
    if (withoutTransition) {
      image.style.transition = 'none'
      image.dataset.faviconReady = 'true'
      const fallback = fallbackElementRef.current
      if (fallback) {
        fallback.style.transition = 'none'
        fallback.dataset.faviconReady = 'true'
      }
      window.requestAnimationFrame(() => {
        if (image.isConnected) image.style.removeProperty('transition')
        if (fallback?.isConnected) fallback.style.removeProperty('transition')
      })
    }
    markNewtabFaviconReady(source)
    setLoadedSources((current) => addSourceToSet(current, source))
    notifyNewtabFaviconSettled()
  }, [source, updateContrast])
  const verifyLoadedImage = useCallback((image: HTMLImageElement | null, withoutTransition: boolean) => {
    if (!image || !image.isConnected || !image.naturalWidth) return
    if (!customIcon && isChromeFaviconSource(source)) {
      const syncPlaceholder = matchesChromeDefaultFaviconSync(source, image)
      if (syncPlaceholder === true) {
        markFailed(source)
        markNewtabFaviconNotReady(source)
        notifyNewtabFaviconSettled()
        resolveChromeSource(source)
        return
      }
      if (syncPlaceholder === null) {
        void matchesChromeDefaultFavicon(source, image).then((placeholder) => {
          if (!image.isConnected || image.getAttribute('src') !== source) return
          if (placeholder) {
            markFailed(source)
            markNewtabFaviconNotReady(source)
            notifyNewtabFaviconSettled()
            resolveChromeSource(source)
            return
          }
          revealDecodedImage(image, withoutTransition)
        })
        return
      }
    }
    revealDecodedImage(image, withoutTransition)
  }, [customIcon, markFailed, resolveChromeSource, revealDecodedImage, source])
  const setFaviconRef = useCallback((image: HTMLImageElement | null) => {
    imageElementRef.current = image
    if (image && !missing && image.complete && image.naturalWidth > 0) {
      verifyLoadedImage(image, true)
    }
  }, [missing, verifyLoadedImage])

  useEffect(() => {
    if (!customIcon && isChromeFaviconSource(source)) {
      warmChromeDefaultFaviconSignature(64)
    }
    if (loaded || missing) return
    const checkDecoded = () => {
      const image = imageElementRef.current
      if (image && image.complete && image.naturalWidth > 0) {
        verifyLoadedImage(image, true)
        return true
      }
      return false
    }
    if (checkDecoded()) return
    const frame = window.requestAnimationFrame(() => {
      checkDecoded()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [customIcon, loaded, missing, source, verifyLoadedImage])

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
        onLoad={(event) => {
          const targetImage = event.currentTarget
            ?? (event.target instanceof HTMLImageElement ? event.target : null)
            ?? imageElementRef.current
          verifyLoadedImage(targetImage, false)
        }}
        onError={() => {
          markFailed(source)
          markNewtabFaviconNotReady(source)
          notifyNewtabFaviconSettled()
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
        ref={fallbackElementRef}
        className={cx(BOOKMARK_FALLBACK_CLASS, source && !missing && (loaded || !knownMissing) ? 'opacity-0' : 'opacity-100')}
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
