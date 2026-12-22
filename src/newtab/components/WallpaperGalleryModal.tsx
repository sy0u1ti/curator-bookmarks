import { useScrollAreaRef } from '../../ui/base/scroll-area'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type SyntheticEvent } from 'react'
import { Button } from '../../ui/base/Button'
import { CloseButton } from '../../ui/base/CloseButton'
import { DialogBackdrop, DialogOverlay, DialogPanel } from '../../ui/base/Dialog'
import { EmptyState } from '../../ui/base/EmptyState'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { SwitchControl } from '../../ui/base/Switch'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { useGridLayoutFlip } from '../../ui/motion/useGridLayoutFlip'
import { useSlidingPillIndicator } from '../../ui/motion/useSlidingPillIndicator'
import { useDirectionalPanelEntrance } from '../../ui/motion/useTabSlideDirection'
import {
  dispatchNewtabBackgroundSettingFieldChange,
  useNewtabBackgroundSettingsView
} from '../newtab-background-settings-store'
import {
  DEFAULT_WALLPAPER_DAILY_SETTINGS,
  FEATURED_WALLPAPERS,
  WALLPAPER_DAILY_STORAGE_KEY,
  WALLPAPER_FAVORITES_STORAGE_KEY,
  WALLPAPER_GALLERY_CATEGORIES,
  fetchWallpaperGalleryCategory,
  getWallpaperCategoryDataSourceLabel,
  hasWallpaperCategoryHostPermission,
  isWallpaperHostPermissionError,
  loadWallpaperDailySettingsDetailed,
  loadWallpaperFavorites,
  loadWallpaperFavoritesDetailed,
  normalizeWallpaperDailySettings,
  normalizeWallpaperFavorites,
  pickNextWallpaper,
  requestWallpaperCategoryHostPermission,
  saveWallpaperDailySettings,
  toggleFavoriteWallpaper,
  toggleWallpaperFavorite,
  wallpaperCategoryRequiresHostPermission,
  type WallpaperDailySettings,
  type WallpaperGalleryCategoryId,
  type WallpaperGalleryItem,
  type WallpaperGalleryLiveCategoryId
} from '../wallpaper-gallery'
import {
  closeWallpaperGalleryModal,
  useWallpaperGalleryModalView
} from '../wallpaper-gallery-store'
import {
  createWallpaperThumbnailRevealTracker,
  defaultWallpaperThumbnailCache,
  resolveWallpaperThumbnailSettledState,
  shouldDownsampleGalleryThumbnail,
  type WallpaperThumbnailRevealTracker
} from '../wallpaper-thumbnail-cache'

export interface WallpaperGalleryModalProps {
  onApplyWallpaper?: (item: WallpaperGalleryItem) => void
  onRevertWallpaper?: (snapshot: { type: string; url: string }) => void
}

type StatusTone = 'neutral' | 'error' | 'warning' | 'success'

interface BackgroundSnapshot {
  type: string
  url: string
}

const GALLERY_GRID_CLASS = 'grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 md:grid-cols-3'
const WALLPAPER_CATEGORY_ORDER: readonly WallpaperGalleryCategoryId[] = WALLPAPER_GALLERY_CATEGORIES.map((category) => category.id)
const SKELETON_COUNT = 9
const INITIAL_EAGER_CARD_COUNT = 3
const DIRECT_IMAGE_MAX_CONCURRENCY = 4
const DIRECT_IMAGE_SLOT_TIMEOUT_MS = 8000
const SCROLL_PAUSE_IDLE_MS = 140
const SKELETON_KEYS = Array.from({ length: SKELETON_COUNT }, (_unused, index) => `wallpaper-skeleton-${index}`)

interface DirectImageWaiter {
  priority: 'high' | 'normal'
  grant: () => void
}

interface DirectImageLoadGate {
  acquire: (priority: 'high' | 'normal', onGranted: () => void) => () => void
  setPaused: (paused: boolean) => void
  reset: () => void
}

function createDirectImageLoadGate(maxConcurrent: number): DirectImageLoadGate {
  const limit = Math.max(1, Math.floor(maxConcurrent))
  let activeCount = 0
  let paused = false
  let generation = 0
  const queue: DirectImageWaiter[] = []
  const activeSafetyTimerCleanups = new Set<() => void>()

  function pump(): void {
    if (paused) {
      return
    }
    while (!paused && activeCount < limit && queue.length > 0) {
      const nextWaiter = queue.shift()
      if (!nextWaiter) {
        continue
      }
      activeCount += 1
      nextWaiter.grant()
    }
  }

  function acquire(priority: 'high' | 'normal', onGranted: () => void): () => void {
    const ticketGeneration = generation
    let granted = false
    let released = false
    let safetyTimer: ReturnType<typeof globalThis.setTimeout> | null = null

    const clearSafetyTimer = () => {
      if (safetyTimer !== null) {
        globalThis.clearTimeout(safetyTimer)
        safetyTimer = null
      }
      activeSafetyTimerCleanups.delete(clearSafetyTimer)
    }

    const release = () => {
      if (released) {
        return
      }
      released = true
      clearSafetyTimer()
      if (ticketGeneration !== generation) {
        return
      }
      if (granted) {
        activeCount = Math.max(0, activeCount - 1)
        pump()
        return
      }
      const queuedIndex = queue.indexOf(waiter)
      if (queuedIndex >= 0) {
        queue.splice(queuedIndex, 1)
      }
    }

    const waiter: DirectImageWaiter = {
      priority,
      grant: () => {
        if (ticketGeneration !== generation) {
          return
        }
        if (released) {
          activeCount = Math.max(0, activeCount - 1)
          pump()
          return
        }
        granted = true
        activeSafetyTimerCleanups.add(clearSafetyTimer)
        safetyTimer = globalThis.setTimeout(() => {
          release()
        }, DIRECT_IMAGE_SLOT_TIMEOUT_MS)
        onGranted()
      }
    }

    if (priority === 'high') {
      const firstNormalIndex = queue.findIndex((entry) => entry.priority !== 'high')
      if (firstNormalIndex >= 0) {
        queue.splice(firstNormalIndex, 0, waiter)
      } else {
        queue.push(waiter)
      }
    } else {
      queue.push(waiter)
    }

    pump()
    return release
  }

  function setPaused(nextPaused: boolean): void {
    const normalized = Boolean(nextPaused)
    if (paused === normalized) {
      return
    }
    paused = normalized
    if (!paused) {
      pump()
    }
  }

  function reset(): void {
    generation += 1
    paused = false
    queue.length = 0
    activeCount = 0
    for (const cleanup of [...activeSafetyTimerCleanups]) {
      cleanup()
    }
    activeSafetyTimerCleanups.clear()
  }

  return {
    acquire,
    setPaused,
    reset
  }
}

function shuffleWallpapers(source: readonly WallpaperGalleryItem[]): WallpaperGalleryItem[] {
  const shuffled = [...source]
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1))
    const currentItem = shuffled[index]
    shuffled[index] = shuffled[swapIndex]
    shuffled[swapIndex] = currentItem
  }
  if (shuffled.length > 1 && shuffled[0]?.id === source[0]?.id) {
    const firstItem = shuffled[0]
    shuffled[0] = shuffled[1]
    shuffled[1] = firstItem
  }
  return shuffled
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === 'AbortError'
    : typeof error === 'object' && error !== null && 'name' in error && (error as { name?: string }).name === 'AbortError'
}

interface WallpaperGalleryCardProps {
  item: WallpaperGalleryItem
  eager: boolean
  directGateSession: number
  isActive: boolean
  favorited: boolean
  isBrokenFavorite: boolean
  useFullFallback: boolean
  canToggleFavorites: boolean
  favoritesHydrated: boolean
  favoritesLoadError: string
  observeCard: (element: Element, onVisibilityChange: (visible: boolean) => void) => () => void
  requestDirectImageSlot: (
    src: string,
    priority: 'high' | 'normal',
    onGranted: () => void
  ) => () => void
  revealTracker: WallpaperThumbnailRevealTracker
  onApply: (item: WallpaperGalleryItem) => void
  onToggleFavorite: (item: WallpaperGalleryItem) => void
  onImageError: (item: WallpaperGalleryItem, failedSourceUrl: string) => void
}

interface CardResolvedThumbState {
  sourceUrl: string
  src: string
  isObjectUrl: boolean
}

interface DirectSelectionAdmission {
  selectionId: number
  src: string
}

interface DirectSlotTicket {
  selectionId: number
  src: string
  released: boolean
  release: () => void
}

interface CardImageAttempt {
  selectionId: number
  image: HTMLImageElement
  sourceUrl: string
  displaySrc: string
  isObjectUrl: boolean
  skipReveal: boolean
  wasWarmHit: boolean
  capturedEpoch: number
  phase: 'idle' | 'decoding' | 'succeeded' | 'failed'
}

const WallpaperGalleryCard = memo(function WallpaperGalleryCard({
  item,
  eager,
  directGateSession,
  isActive,
  favorited,
  isBrokenFavorite,
  useFullFallback,
  canToggleFavorites,
  favoritesHydrated,
  favoritesLoadError,
  observeCard,
  requestDirectImageSlot,
  revealTracker,
  onApply,
  onToggleFavorite,
  onImageError
}: WallpaperGalleryCardProps) {
  const rawImageSrc = useFullFallback ? item.fullUrl : item.thumbUrl
  const needsDownsample = shouldDownsampleGalleryThumbnail(rawImageSrc, item.fullUrl)
  const cardRef = useRef<HTMLDivElement | null>(null)
  const imageElementRef = useRef<HTMLImageElement | null>(null)
  const directSlotReleaseRef = useRef<DirectSlotTicket | null>(null)
  const attemptRef = useRef<CardImageAttempt | null>(null)
  const activeMountedSelectionRef = useRef<DirectSelectionAdmission | null>(null)
  const selectionTrackerRef = useRef<{ signature: string; id: number }>({ signature: '', id: 0 })
  const latestItemRef = useRef(item)
  const latestOnImageErrorRef = useRef(onImageError)
  const priorityRef = useRef<'high' | 'normal'>(eager ? 'high' : 'normal')
  priorityRef.current = eager ? 'high' : 'normal'
  const [isVisible, setIsVisible] = useState(eager)
  const [admittedSelection, setAdmittedSelection] = useState<DirectSelectionAdmission | null>(null)
  const [settledSelection, setSettledSelection] = useState<DirectSelectionAdmission | null>(null)
  const [resolvedThumb, setResolvedThumb] = useState<CardResolvedThumbState | null>(() => {
    if (!needsDownsample) {
      return { sourceUrl: rawImageSrc, src: rawImageSrc, isObjectUrl: false }
    }
    const cached = defaultWallpaperThumbnailCache.peek(rawImageSrc)
    return cached ? { sourceUrl: rawImageSrc, ...cached } : null
  })

  useLayoutEffect(() => {
    latestItemRef.current = item
    latestOnImageErrorRef.current = onImageError
  })

  const activeThumb = resolvedThumb && resolvedThumb.sourceUrl === rawImageSrc ? resolvedThumb : null
  const activeThumbIsObjectUrl = Boolean(activeThumb?.isObjectUrl)
  const directImageCandidateSrc =
    activeThumb && !activeThumb.isObjectUrl ? activeThumb.src : ''

  const directSelectionSignature =
    !isBrokenFavorite && directImageCandidateSrc
      ? `${directGateSession}\0${rawImageSrc}\0${directImageCandidateSrc}`
      : ''
  if (selectionTrackerRef.current.signature !== directSelectionSignature) {
    selectionTrackerRef.current = {
      signature: directSelectionSignature,
      id: selectionTrackerRef.current.id + 1
    }
  }
  const currentSelectionId = selectionTrackerRef.current.id

  const hasSharedWarmHit =
    Boolean(directImageCandidateSrc) &&
    revealTracker.isDirectImageLoaded(directImageCandidateSrc)
  const hasGrantedAdmission = Boolean(
    directImageCandidateSrc &&
      admittedSelection &&
      admittedSelection.selectionId === currentSelectionId &&
      admittedSelection.src === directImageCandidateSrc
  )
  const hasMountedNodeContinuation = Boolean(
    directImageCandidateSrc &&
      activeMountedSelectionRef.current &&
      activeMountedSelectionRef.current.selectionId === currentSelectionId &&
      activeMountedSelectionRef.current.src === directImageCandidateSrc
  )
  const isDirectAdmitted =
    !isBrokenFavorite &&
    Boolean(directImageCandidateSrc) &&
    (hasSharedWarmHit || hasGrantedAdmission || hasMountedNodeContinuation)

  const hasSettledThumb = Boolean(
    activeThumb &&
      (activeThumb.isObjectUrl ||
        (settledSelection?.selectionId === currentSelectionId &&
          settledSelection.src === activeThumb.src) ||
        revealTracker.isDirectImageLoaded(activeThumb.src))
  )

  useEffect(() => {
    if (hasSettledThumb || isBrokenFavorite) {
      return undefined
    }
    const cardElement = cardRef.current
    if (!cardElement) {
      return undefined
    }
    return observeCard(cardElement, (visible) => {
      setIsVisible(visible)
    })
  }, [hasSettledThumb, isBrokenFavorite, observeCard])

  useEffect(() => {
    if (isBrokenFavorite) {
      return undefined
    }
    if (!needsDownsample) {
      setResolvedThumb((previous) =>
        previous &&
        previous.sourceUrl === rawImageSrc &&
        previous.src === rawImageSrc &&
        !previous.isObjectUrl
          ? previous
          : { sourceUrl: rawImageSrc, src: rawImageSrc, isObjectUrl: false }
      )
      return undefined
    }

    const cached = defaultWallpaperThumbnailCache.peek(rawImageSrc)
    if (cached) {
      const releaseCacheEntry = cached.isObjectUrl
        ? defaultWallpaperThumbnailCache.retain(rawImageSrc, cached.src)
        : null
      setResolvedThumb((previous) =>
        previous &&
        previous.sourceUrl === rawImageSrc &&
        previous.src === cached.src &&
        previous.isObjectUrl === cached.isObjectUrl
          ? previous
          : { sourceUrl: rawImageSrc, ...cached }
      )
      return () => {
        releaseCacheEntry?.()
      }
    }

    if (!isVisible) {
      return undefined
    }

    let cancelled = false
    let releaseCacheEntry: (() => void) | null = null
    const controller = new AbortController()

    void defaultWallpaperThumbnailCache
      .acquire(rawImageSrc, controller.signal, { priority: priorityRef.current })
      .then((result) => {
        if (cancelled) {
          return
        }
        if (result.isObjectUrl) {
          releaseCacheEntry = defaultWallpaperThumbnailCache.retain(rawImageSrc, result.src)
        }
        setResolvedThumb({ sourceUrl: rawImageSrc, ...result })
      })
      .catch((error) => {
        if (cancelled || isAbortError(error)) {
          return
        }
        setResolvedThumb({ sourceUrl: rawImageSrc, src: rawImageSrc, isObjectUrl: false })
      })

    return () => {
      cancelled = true
      controller.abort()
      releaseCacheEntry?.()
    }
  }, [isBrokenFavorite, isVisible, needsDownsample, rawImageSrc])

  useEffect(() => {
    if (!directImageCandidateSrc || isBrokenFavorite) {
      return undefined
    }
    const isSettledThisSelection =
      attemptRef.current?.selectionId === currentSelectionId &&
      attemptRef.current?.phase === 'succeeded'
    if (isSettledThisSelection || revealTracker.isDirectImageLoaded(directImageCandidateSrc)) {
      return undefined
    }
    const hasMountedWarmNode =
      activeMountedSelectionRef.current?.selectionId === currentSelectionId &&
      activeMountedSelectionRef.current?.src === directImageCandidateSrc &&
      directSlotReleaseRef.current?.selectionId !== currentSelectionId
    if (hasMountedWarmNode) {
      return undefined
    }
    if (!isVisible) {
      if (activeMountedSelectionRef.current?.selectionId === currentSelectionId) {
        activeMountedSelectionRef.current = null
      }
      setAdmittedSelection((previous) =>
        previous?.selectionId === currentSelectionId ? null : previous
      )
      return undefined
    }

    let cancelled = false
    const ticket: DirectSlotTicket = {
      selectionId: currentSelectionId,
      src: directImageCandidateSrc,
      released: false,
      release: () => {}
    }
    directSlotReleaseRef.current = ticket

    const release = requestDirectImageSlot(
      directImageCandidateSrc,
      priorityRef.current,
      () => {
        if (!cancelled && selectionTrackerRef.current.id === currentSelectionId) {
          setAdmittedSelection({
            selectionId: currentSelectionId,
            src: directImageCandidateSrc
          })
        }
      }
    )
    ticket.release = release
    if (ticket.released) {
      release()
    }

    return () => {
      cancelled = true
      if (directSlotReleaseRef.current === ticket) {
        directSlotReleaseRef.current = null
      }
      if (!ticket.released) {
        ticket.released = true
        release()
      }
      const settledCurrent =
        attemptRef.current?.selectionId === currentSelectionId &&
        attemptRef.current?.phase === 'succeeded'
      if (!settledCurrent && !revealTracker.isDirectImageLoaded(directImageCandidateSrc)) {
        if (activeMountedSelectionRef.current?.selectionId === currentSelectionId) {
          activeMountedSelectionRef.current = null
        }
        setAdmittedSelection((previous) =>
          previous?.selectionId === currentSelectionId ? null : previous
        )
      }
    }
  }, [
    currentSelectionId,
    directImageCandidateSrc,
    isBrokenFavorite,
    isVisible,
    requestDirectImageSlot,
    revealTracker
  ])

  const displayImageSrc = !activeThumb
    ? ''
    : activeThumb.isObjectUrl
      ? activeThumb.src
      : isDirectAdmitted
        ? activeThumb.src
        : ''

  const releaseDirectSlotFor = useCallback((selectionId: number) => {
    const ticket = directSlotReleaseRef.current
    if (ticket && ticket.selectionId === selectionId) {
      directSlotReleaseRef.current = null
      if (!ticket.released) {
        ticket.released = true
        ticket.release()
      }
    }
  }, [])

  const failAttempt = useCallback((attempt: CardImageAttempt) => {
    if (
      attempt.phase === 'failed' ||
      attempt.phase === 'succeeded' ||
      attemptRef.current !== attempt ||
      imageElementRef.current !== attempt.image
    ) {
      return
    }
    attempt.phase = 'failed'
    releaseDirectSlotFor(attempt.selectionId)
    if (attempt.isObjectUrl && attempt.sourceUrl) {
      defaultWallpaperThumbnailCache.invalidate(attempt.sourceUrl, attempt.displaySrc)
      setResolvedThumb({ sourceUrl: attempt.sourceUrl, src: attempt.sourceUrl, isObjectUrl: false })
      return
    }
    if (attempt.displaySrc) {
      revealTracker.invalidateDirectUrl(attempt.displaySrc, attempt.capturedEpoch, attempt.sourceUrl)
      if (activeMountedSelectionRef.current?.selectionId === attempt.selectionId) {
        activeMountedSelectionRef.current = null
      }
      setAdmittedSelection((previous) =>
        previous?.selectionId === attempt.selectionId ? null : previous
      )
      setSettledSelection((previous) =>
        previous?.selectionId === attempt.selectionId ? null : previous
      )
    }
    latestOnImageErrorRef.current(latestItemRef.current, attempt.sourceUrl)
  }, [releaseDirectSlotFor, revealTracker])

  const verifyAndSettleAttempt = useCallback(async (attempt: CardImageAttempt) => {
    if (
      attempt.phase !== 'idle' ||
      attemptRef.current !== attempt ||
      imageElementRef.current !== attempt.image
    ) {
      return
    }
    const image = attempt.image
    const epochStillValid =
      attempt.isObjectUrl || revealTracker.getDirectUrlEpoch(attempt.displaySrc) === attempt.capturedEpoch
    const canTrustWarmCached =
      attempt.wasWarmHit &&
      epochStillValid &&
      revealTracker.isDirectImageLoaded(attempt.displaySrc)

    attempt.phase = 'decoding'
    if (!canTrustWarmCached && typeof image.decode === 'function') {
      try {
        await image.decode()
      } catch {
        if (image.isConnected) {
          failAttempt(attempt)
        }
        return
      }
    }
    if (
      !image.isConnected ||
      attemptRef.current !== attempt ||
      imageElementRef.current !== image ||
      attempt.phase !== 'decoding'
    ) {
      return
    }
    attempt.phase = 'succeeded'
    releaseDirectSlotFor(attempt.selectionId)
    image.dataset.thumbnailState = resolveWallpaperThumbnailSettledState(attempt.skipReveal)
    const recorded = revealTracker.recordSettled({
      sourceKey: attempt.sourceUrl,
      displaySrc: attempt.displaySrc,
      isObjectUrl: attempt.isObjectUrl,
      capturedEpoch: attempt.capturedEpoch,
      wasWarmHit: attempt.wasWarmHit
    })
    if (!attempt.isObjectUrl && recorded) {
      setSettledSelection({ selectionId: attempt.selectionId, src: attempt.displaySrc })
    }
  }, [failAttempt, releaseDirectSlotFor, revealTracker])

  useLayoutEffect(() => {
    const image = imageElementRef.current
    if (!image || !displayImageSrc) {
      attemptRef.current = null
      activeMountedSelectionRef.current = null
      return
    }
    const current = attemptRef.current
    if (
      current &&
      current.image === image &&
      current.selectionId === currentSelectionId &&
      current.sourceUrl === rawImageSrc &&
      current.displaySrc === displayImageSrc &&
      current.isObjectUrl === activeThumbIsObjectUrl
    ) {
      return
    }
    const decision = revealTracker.resolveMountDecision({
      sourceKey: rawImageSrc,
      displaySrc: displayImageSrc,
      isObjectUrl: activeThumbIsObjectUrl
    })
    const attempt: CardImageAttempt = {
      selectionId: currentSelectionId,
      image,
      sourceUrl: rawImageSrc,
      displaySrc: displayImageSrc,
      isObjectUrl: activeThumbIsObjectUrl,
      skipReveal: decision.skipReveal,
      wasWarmHit: decision.directHit,
      capturedEpoch: decision.capturedEpoch,
      phase: 'idle'
    }
    attemptRef.current = attempt
    activeMountedSelectionRef.current = activeThumbIsObjectUrl
      ? null
      : { selectionId: currentSelectionId, src: displayImageSrc }
    image.dataset.thumbnailState = decision.initialState
    if (image.complete && image.naturalWidth > 0) {
      void verifyAndSettleAttempt(attempt)
    }
  }, [
    activeThumbIsObjectUrl,
    currentSelectionId,
    displayImageSrc,
    isBrokenFavorite,
    rawImageSrc,
    revealTracker,
    verifyAndSettleAttempt
  ])

  const handleCardImageLoad = useCallback(
    ({ currentTarget: image }: SyntheticEvent<HTMLImageElement>) => {
      const attempt = attemptRef.current
      if (!attempt || attempt.image !== image) {
        return
      }
      void verifyAndSettleAttempt(attempt)
    },
    [verifyAndSettleAttempt]
  )

  const handleCardImageError = useCallback(
    ({ currentTarget: image }: SyntheticEvent<HTMLImageElement>) => {
      const attempt = attemptRef.current
      if (!attempt || attempt.image !== image) {
        return
      }
      failAttempt(attempt)
    },
    [failAttempt]
  )

  return (
    <div
      ref={cardRef}
      data-wallpaper-card={item.id}
      className={cx(
        'group relative aspect-video overflow-hidden rounded-ds-card border bg-ds-surface-2 transition-colors duration-ds-fast ease-ds-standard [content-visibility:auto] [contain-intrinsic-size:auto_168px] motion-reduce:transition-none has-[>button:first-of-type:focus-visible]:border-ds-focus',
        isActive
          ? 'border-ds-accent'
          : 'border-ds-border-subtle hover:border-ds-border-hover'
      )}
    >
      {isBrokenFavorite ? (
        <div
          data-wallpaper-broken={item.id}
          className="flex size-full flex-col justify-between bg-ds-surface-2 px-3 pb-2 pt-3 text-left"
        >
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-ds-text-muted">
            <Icon name="AlertTriangle" size={16} aria-hidden="true" />
            <span className="text-xs font-medium leading-4">图片暂不可用</span>
          </div>
          <div className="flex items-end justify-between gap-2 border-t border-ds-border-subtle pt-2">
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-medium leading-4 text-ds-text-primary">
                {item.title}
              </div>
            </div>
            {item.resolutionLabel ? (
              <span data-wallpaper-resolution={item.id} title={item.resolutionLabel} className="max-w-[45%] shrink-0 truncate rounded-ds-xs bg-ds-surface-3 px-2 py-1 text-xs font-medium leading-none text-ds-text-secondary">
                {item.resolutionLabel}
              </span>
            ) : null}
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => onApply(item)}
          aria-pressed={isActive}
          aria-label={`应用壁纸：${item.title || '精选壁纸'}`}
          className="block size-full cursor-pointer rounded-[calc(var(--ds-radius-card)-1px)] border-0 bg-transparent p-0 text-left outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ds-focus"
        >
          {displayImageSrc ? (
            <img
              key={displayImageSrc}
              ref={imageElementRef}
              src={displayImageSrc}
              alt={item.title}
              width={640}
              height={360}
              loading={eager ? 'eager' : 'lazy'}
              decoding="async"
              fetchPriority={eager ? 'high' : 'low'}
              referrerPolicy="no-referrer"
              onLoad={handleCardImageLoad}
              onError={handleCardImageError}
              className="wallpaper-gallery-thumbnail size-full object-cover"
            />
          ) : (
            <div className="size-full bg-ds-surface-2" aria-hidden="true" />
          )}
          {item.resolutionLabel ? (
            <span
              data-wallpaper-resolution={item.id}
              title={item.resolutionLabel}
              className="wallpaper-gallery-chip pointer-events-none absolute bottom-2 right-2 max-w-[45%] truncate rounded-ds-xs border border-ds-border-subtle px-2 py-1 text-xs font-medium leading-none text-ds-text-primary"
            >
              {item.resolutionLabel}
            </span>
          ) : null}
        </button>
      )}

      {isActive ? (
        <span className="pointer-events-none absolute left-2 top-2 inline-flex items-center gap-1 rounded-ds-full bg-ds-accent px-2 py-1 text-xs font-medium leading-4 text-ds-accent-contrast shadow-ds-card">
          <Icon name="Check" size={12} aria-hidden="true" />
          <span>使用中</span>
        </span>
      ) : null}

      <button
        type="button"
        data-wallpaper-favorite={item.id}
        disabled={!canToggleFavorites}
        aria-pressed={favorited}
        aria-label={
          favoritesLoadError
            ? '收藏读取失败，暂不可修改'
            : !favoritesHydrated
              ? '正在读取收藏'
              : favorited
                ? '取消收藏'
                : '收藏壁纸'
        }
        title={
          favoritesLoadError
            ? '收藏读取失败，暂不可修改'
            : !favoritesHydrated
              ? '正在读取收藏'
              : favorited
                ? '取消收藏'
                : '收藏壁纸'
        }
        onClick={(event) => {
          event.stopPropagation()
          onToggleFavorite(item)
        }}
        className={cx(
          'absolute right-2 top-2 inline-flex size-8 cursor-pointer items-center justify-center rounded-ds-full border outline-none transition-[background-color,border-color,color,transform,opacity] duration-ds-fast ease-ds-standard focus-visible:border-ds-focus focus-visible:shadow-ds-focus active:scale-[var(--ds-press-scale)] disabled:pointer-events-none disabled:opacity-40 motion-reduce:transition-none motion-reduce:active:scale-100',
          // A filled heart marks a favorite and stays visible; an empty one appears on intent.
          favorited
            ? 'wallpaper-gallery-chip border-ds-border-subtle text-ds-text-primary hover:border-ds-border-hover'
            : 'wallpaper-gallery-chip border-ds-border-subtle text-ds-text-primary hover:border-ds-border-hover [@media(hover:hover)_and_(pointer:fine)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100'
        )}
      >
        <Icon
          name="Heart"
          size={15}
          className={favorited ? 'fill-current' : undefined}
          aria-hidden="true"
        />
      </button>
    </div>
  )
})

export function WallpaperGalleryModal({
  onApplyWallpaper,
  onRevertWallpaper
}: WallpaperGalleryModalProps = {}) {
  const modalView = useWallpaperGalleryModalView()
  const backgroundSettings = useNewtabBackgroundSettingsView()

  const [activeCategory, setActiveCategory] = useState<WallpaperGalleryCategoryId>(modalView.initialCategory)
  const galleryTabsRef = useRef<HTMLDivElement | null>(null)
  const galleryPanelContentRef = useRef<HTMLDivElement | null>(null)
  const galleryCardsGridRef = useRef<HTMLDivElement | null>(null)
  const [items, setItems] = useState<WallpaperGalleryItem[]>([])
  const [featuredItems, setFeaturedItems] = useState<WallpaperGalleryItem[]>(() => [...FEATURED_WALLPAPERS])
  const [favorites, setFavorites] = useState<WallpaperGalleryItem[]>([])
  const [favoritesHydrated, setFavoritesHydrated] = useState(false)
  const [favoritesLoadError, setFavoritesLoadError] = useState('')
  const [dailySettings, setDailySettings] = useState<WallpaperDailySettings>(() => ({
    ...DEFAULT_WALLPAPER_DAILY_SETTINGS
  }))
  const [dailySettingsLoaded, setDailySettingsLoaded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  const [statusMessage, setStatusMessage] = useState('')
  const [statusTone, setStatusTone] = useState<StatusTone>('neutral')
  const [permissionDeniedCategory, setPermissionDeniedCategory] =
    useState<WallpaperGalleryLiveCategoryId | null>(null)
  const [hasAppliedInSession, setHasAppliedInSession] = useState(false)
  const [brokenIds, setBrokenIds] = useState<Set<string>>(() => new Set())
  const [fallbackFullIds, setFallbackFullIds] = useState<Set<string>>(() => new Set())
  const [gridScrollElement, setGridScrollElement] = useState<HTMLDivElement | null>(null)
  const [directGateSession, setDirectGateSession] = useState(0)

  const wasOpenRef = useRef(false)
  const latestInitialCategoryRef = useRef(modalView.initialCategory)
  latestInitialCategoryRef.current = modalView.initialCategory
  const lastAppliedInitialCategoryRef = useRef<WallpaperGalleryCategoryId | null>(null)
  const favoritesHydratedRef = useRef(false)
  const favoritesLoadErrorRef = useRef('')
  const favoritesRequestIdRef = useRef(0)
  const favoritesMutationSequenceRef = useRef(0)
  const dailyMutationSequenceRef = useRef(0)
  const fallbackFullIdsRef = useRef<Set<string>>(new Set())
  const gridScrollRef = useRef<HTMLDivElement | null>(null)
  const cardObserverRef = useRef<IntersectionObserver | null>(null)
  const cardObserverCallbacksRef = useRef<Map<Element, (visible: boolean) => void>>(new Map())
  const directImageGateRef = useRef<DirectImageLoadGate>(
    createDirectImageLoadGate(DIRECT_IMAGE_MAX_CONCURRENCY)
  )
  const revealTrackerRef = useRef<WallpaperThumbnailRevealTracker | null>(null)
  if (revealTrackerRef.current === null) {
    revealTrackerRef.current = createWallpaperThumbnailRevealTracker(240, defaultWallpaperThumbnailCache)
  }
  const revealTracker = revealTrackerRef.current
  const scrollPauseTimerRef = useRef<ReturnType<typeof globalThis.setTimeout> | null>(null)
  const suppressScrollPauseRef = useRef(false)
  const initialBackgroundRef = useRef<BackgroundSnapshot>({
    type: backgroundSettings.type,
    url: backgroundSettings.url
  })
  const latestBackgroundRef = useRef<BackgroundSnapshot>({
    type: backgroundSettings.type,
    url: backgroundSettings.url
  })
  latestBackgroundRef.current = {
    type: backgroundSettings.type,
    url: backgroundSettings.url
  }

  const abortControllerRef = useRef<AbortController | null>(null)
  const requestSequenceRef = useRef(0)
  const featuredItemsRef = useRef(featuredItems)
  featuredItemsRef.current = featuredItems
  const dailySettingsRef = useRef(dailySettings)
  dailySettingsRef.current = dailySettings

  const reloadFavorites = useCallback(async () => {
    const requestId = favoritesRequestIdRef.current + 1
    favoritesRequestIdRef.current = requestId
    favoritesLoadErrorRef.current = ''
    setFavoritesLoadError('')

    const result = await loadWallpaperFavoritesDetailed()
    if (!wasOpenRef.current || favoritesRequestIdRef.current !== requestId) {
      return
    }
    if (result.ok) {
      const normalized = normalizeWallpaperFavorites(result.items)
      favoritesHydratedRef.current = true
      favoritesLoadErrorRef.current = ''
      setFavorites(normalized)
      setFavoritesHydrated(true)
      setFavoritesLoadError('')
      return
    }
    const message = result.error || '读取壁纸收藏失败，请重试'
    favoritesHydratedRef.current = false
    favoritesLoadErrorRef.current = message
    setFavoritesHydrated(false)
    setFavoritesLoadError(message)
  }, [])

  const dailyRotateCategories = useMemo(
    () => WALLPAPER_GALLERY_CATEGORIES.filter((category) => category.supportsDailyRotate),
    []
  )

  const activeCategoryMeta = useMemo(
    () => WALLPAPER_GALLERY_CATEGORIES.find((category) => category.id === activeCategory),
    [activeCategory]
  )

  const abortPendingFetch = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
  }, [])

  const resetImageFailureState = useCallback(() => {
    fallbackFullIdsRef.current = new Set()
    setFallbackFullIds(new Set())
    setBrokenIds(new Set())
  }, [])

  const handleGridScrollRef = useCallback((node: HTMLDivElement | null) => {
    gridScrollRef.current = node
    setGridScrollElement(node)
  }, [])

  const gridAreaRef = useScrollAreaRef(handleGridScrollRef)

  const clearScrollPause = useCallback(() => {
    if (scrollPauseTimerRef.current !== null) {
      globalThis.clearTimeout(scrollPauseTimerRef.current)
      scrollPauseTimerRef.current = null
    }
    defaultWallpaperThumbnailCache.setPaused(false)
    directImageGateRef.current.setPaused(false)
  }, [])

  const resetGridScrollTop = useCallback(() => {
    if (gridScrollRef.current && gridScrollRef.current.scrollTop !== 0) {
      suppressScrollPauseRef.current = true
      gridScrollRef.current.scrollTop = 0
      if (typeof globalThis.requestAnimationFrame === 'function') {
        globalThis.requestAnimationFrame(() => {
          suppressScrollPauseRef.current = false
        })
      } else {
        suppressScrollPauseRef.current = false
      }
    }
    clearScrollPause()
  }, [clearScrollPause])

  const requestDirectImageSlot = useCallback(
    (_src: string, priority: 'high' | 'normal', onGranted: () => void) => {
      return directImageGateRef.current.acquire(priority, onGranted)
    },
    []
  )

  const observeCard = useCallback((element: Element, onVisibilityChange: (visible: boolean) => void) => {
    if (typeof IntersectionObserver === 'undefined') {
      onVisibilityChange(true)
      return () => {}
    }
    const callbacks = cardObserverCallbacksRef.current
    callbacks.set(element, onVisibilityChange)
    cardObserverRef.current?.observe(element)
    return () => {
      callbacks.delete(element)
      cardObserverRef.current?.unobserve(element)
    }
  }, [])

  useEffect(() => {
    if (!gridScrollElement || typeof IntersectionObserver === 'undefined') {
      cardObserverRef.current = null
      return undefined
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const callbacks = cardObserverCallbacksRef.current
        for (const entry of entries) {
          const callback = callbacks.get(entry.target)
          if (callback) {
            callback(entry.isIntersecting)
          }
        }
      },
      {
        root: gridScrollElement,
        rootMargin: '48px 0px',
        threshold: 0.01
      }
    )

    cardObserverRef.current = observer
    for (const element of cardObserverCallbacksRef.current.keys()) {
      observer.observe(element)
    }

    return () => {
      observer.disconnect()
      if (cardObserverRef.current === observer) {
        cardObserverRef.current = null
      }
    }
  }, [gridScrollElement])

  useEffect(() => {
    if (!gridScrollElement) {
      return undefined
    }

    const handleGridScroll = () => {
      if (suppressScrollPauseRef.current) {
        return
      }
      defaultWallpaperThumbnailCache.setPaused(true)
      directImageGateRef.current.setPaused(true)
      if (scrollPauseTimerRef.current !== null) {
        globalThis.clearTimeout(scrollPauseTimerRef.current)
      }
      scrollPauseTimerRef.current = globalThis.setTimeout(() => {
        scrollPauseTimerRef.current = null
        defaultWallpaperThumbnailCache.setPaused(false)
        directImageGateRef.current.setPaused(false)
      }, SCROLL_PAUSE_IDLE_MS)
    }

    gridScrollElement.addEventListener('scroll', handleGridScroll, { passive: true })
    return () => {
      gridScrollElement.removeEventListener('scroll', handleGridScroll)
      clearScrollPause()
    }
  }, [clearScrollPause, gridScrollElement])

  const fallbackToFeaturedForMissingPermission = useCallback(
    (deniedCategory: WallpaperGalleryLiveCategoryId, reason: 'denied' | 'initial') => {
      const sourceLabel = getWallpaperCategoryDataSourceLabel(deniedCategory)
      const categoryLabel =
        WALLPAPER_GALLERY_CATEGORIES.find((category) => category.id === deniedCategory)?.label ??
        deniedCategory
      setActiveCategory('featured')
      setItems(featuredItemsRef.current)
      setLoading(false)
      setErrorMessage('')
      setPermissionDeniedCategory(deniedCategory)
      setStatusMessage(
        reason === 'initial'
          ? sourceLabel
            ? `「${categoryLabel}」需授权访问 ${sourceLabel}，已先展示编辑精选`
            : `「${categoryLabel}」需要网络授权，已先展示编辑精选`
          : sourceLabel
            ? `未授权访问 ${sourceLabel}，已回退至编辑精选`
            : `未授权「${categoryLabel}」，已回退至编辑精选`
      )
      setStatusTone('warning')
    },
    []
  )

  const loadCategory = useCallback(async (
    category: WallpaperGalleryCategoryId,
    options: { forceRefresh?: boolean; permissionVerified?: boolean } = {}
  ) => {
    const forceRefresh = Boolean(options.forceRefresh)
    const permissionVerified = Boolean(options.permissionVerified)
    abortPendingFetch()
    requestSequenceRef.current += 1
    const currentSequence = requestSequenceRef.current

    if (category === 'favorites') {
      setLoading(false)
      setErrorMessage('')
      setPermissionDeniedCategory(null)
      resetGridScrollTop()
      return
    }

    if (category === 'featured') {
      setLoading(false)
      setErrorMessage('')
      setPermissionDeniedCategory(null)
      resetGridScrollTop()
      if (forceRefresh) {
        const shuffled = shuffleWallpapers(FEATURED_WALLPAPERS)
        setFeaturedItems(shuffled)
        setItems(shuffled)
        resetImageFailureState()
        setStatusMessage('已换一批编辑精选')
        setStatusTone('neutral')
      } else {
        setItems(featuredItemsRef.current)
      }
      return
    }

    if (!permissionVerified && wallpaperCategoryRequiresHostPermission(category)) {
      const permitted = await hasWallpaperCategoryHostPermission(category)
      if (!wasOpenRef.current || currentSequence !== requestSequenceRef.current) {
        return
      }
      if (!permitted) {
        fallbackToFeaturedForMissingPermission(category, 'initial')
        return
      }
    }

    const controller = new AbortController()
    abortControllerRef.current = controller

    setPermissionDeniedCategory(null)
    setLoading(true)
    setErrorMessage('')
    resetGridScrollTop()
    if (!forceRefresh) {
      setItems([])
    } else {
      setStatusMessage('正在获取新一批壁纸…')
      setStatusTone('neutral')
    }

    try {
      const nextItems = await fetchWallpaperGalleryCategory(
        category as WallpaperGalleryLiveCategoryId,
        {
          forceRefresh,
          signal: controller.signal,
          skipPermissionCheck: permissionVerified
        }
      )
      if (controller.signal.aborted || currentSequence !== requestSequenceRef.current) {
        return
      }
      setItems(nextItems)
      if (forceRefresh) {
        resetImageFailureState()
        setStatusMessage(nextItems.length > 0 ? '已更新壁纸列表' : '暂无新壁纸')
        setStatusTone('neutral')
      }
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error) || currentSequence !== requestSequenceRef.current) {
        return
      }
      if (isWallpaperHostPermissionError(error)) {
        fallbackToFeaturedForMissingPermission(category, 'denied')
        return
      }
      const fallbackError = error instanceof Error && error.message.trim()
        ? error.message.trim()
        : '壁纸加载失败，请稍后重试'
      setErrorMessage(fallbackError)
      setStatusMessage(fallbackError)
      setStatusTone('error')
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null
      }
      if (currentSequence === requestSequenceRef.current) {
        setLoading(false)
      }
    }
  }, [abortPendingFetch, fallbackToFeaturedForMissingPermission, resetGridScrollTop, resetImageFailureState])

  useEffect(() => {
    if (modalView.open && !wasOpenRef.current) {
      wasOpenRef.current = true
      directImageGateRef.current.reset()
      setDirectGateSession((previous) => previous + 1)
      initialBackgroundRef.current = {
        type: latestBackgroundRef.current.type,
        url: latestBackgroundRef.current.url
      }
      setHasAppliedInSession(false)
      resetImageFailureState()
      favoritesMutationSequenceRef.current += 1
      dailyMutationSequenceRef.current += 1
      setErrorMessage('')
      setStatusMessage('')
      setStatusTone('neutral')
      setPermissionDeniedCategory(null)
      favoritesHydratedRef.current = false
      favoritesLoadErrorRef.current = ''
      setFavoritesHydrated(false)
      setFavoritesLoadError('')
      setDailySettingsLoaded(false)

      const initialCategory = latestInitialCategoryRef.current
      lastAppliedInitialCategoryRef.current = initialCategory
      setActiveCategory(initialCategory)
      void loadCategory(initialCategory)

      let cancelled = false
      void reloadFavorites()

      void loadWallpaperDailySettingsDetailed()
        .then((result) => {
          if (cancelled) {
            return
          }
          if (result.ok) {
            setDailySettings(normalizeWallpaperDailySettings(result.settings))
            setDailySettingsLoaded(true)
          }
        })
        .catch(() => {})

      return () => {
        cancelled = true
      }
    }

    if (!modalView.open && wasOpenRef.current) {
      wasOpenRef.current = false
      lastAppliedInitialCategoryRef.current = null
      abortPendingFetch()
      clearScrollPause()
      directImageGateRef.current.reset()
      requestSequenceRef.current += 1
      favoritesRequestIdRef.current += 1
      favoritesMutationSequenceRef.current += 1
      dailyMutationSequenceRef.current += 1
      setPermissionDeniedCategory(null)
      setLoading(false)
    }
    return undefined
  }, [abortPendingFetch, clearScrollPause, loadCategory, modalView.open, reloadFavorites, resetImageFailureState])

  useEffect(() => {
    if (!modalView.open || !wasOpenRef.current) {
      return
    }
    if (modalView.initialCategory === lastAppliedInitialCategoryRef.current) {
      return
    }
    lastAppliedInitialCategoryRef.current = modalView.initialCategory
    setPermissionDeniedCategory(null)
    setActiveCategory(modalView.initialCategory)
    setStatusMessage('')
    setStatusTone('neutral')
    void loadCategory(modalView.initialCategory)
  }, [loadCategory, modalView.initialCategory, modalView.open])

  useEffect(() => {
    return () => {
      wasOpenRef.current = false
      favoritesRequestIdRef.current += 1
      abortPendingFetch()
      clearScrollPause()
      directImageGateRef.current.reset()
    }
  }, [abortPendingFetch, clearScrollPause])

  useEffect(() => {
    if (!modalView.open) {
      return undefined
    }
    const storageChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    if (!storageChanged) {
      return undefined
    }

    const handleStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' && areaName !== 'sync') {
        return
      }
      if (Object.prototype.hasOwnProperty.call(changes, WALLPAPER_FAVORITES_STORAGE_KEY)) {
        setFavorites(normalizeWallpaperFavorites(changes[WALLPAPER_FAVORITES_STORAGE_KEY]?.newValue))
        favoritesHydratedRef.current = true
        favoritesLoadErrorRef.current = ''
        setFavoritesHydrated(true)
        setFavoritesLoadError('')
      }
      if (Object.prototype.hasOwnProperty.call(changes, WALLPAPER_DAILY_STORAGE_KEY)) {
        setDailySettings(normalizeWallpaperDailySettings(changes[WALLPAPER_DAILY_STORAGE_KEY]?.newValue))
        setDailySettingsLoaded(true)
      }
    }

    storageChanged.addListener(handleStorageChange)
    return () => {
      storageChanged.removeListener(handleStorageChange)
    }
  }, [modalView.open])

  const sourceItems = activeCategory === 'favorites' ? favorites : items

  const visibleItems = useMemo(
    () => (activeCategory === 'favorites'
      ? sourceItems
      : sourceItems.filter((item) => !brokenIds.has(item.id))),
    [activeCategory, brokenIds, sourceItems]
  )

  const selectableItems = useMemo(
    () => (activeCategory === 'favorites'
      ? visibleItems.filter((item) => !brokenIds.has(item.id))
      : visibleItems),
    [activeCategory, brokenIds, visibleItems]
  )

  const favoriteUrlSet = useMemo(
    () => new Set(favorites.map((entry) => entry.fullUrl)),
    [favorites]
  )

  const handleCategorySelect = useCallback((categoryId: WallpaperGalleryCategoryId) => {
    if (categoryId === activeCategory && !errorMessage && permissionDeniedCategory !== categoryId) {
      return
    }
    if (!wallpaperCategoryRequiresHostPermission(categoryId) || categoryId === 'favorites') {
      setPermissionDeniedCategory(null)
      setActiveCategory(categoryId)
      setStatusMessage('')
      setStatusTone('neutral')
      void loadCategory(categoryId)
      return
    }

    const permissionPromise = requestWallpaperCategoryHostPermission(categoryId)
    abortPendingFetch()
    requestSequenceRef.current += 1
    const currentSequence = requestSequenceRef.current

    void permissionPromise.then((granted) => {
      if (!wasOpenRef.current || currentSequence !== requestSequenceRef.current) {
        return
      }
      if (!granted) {
        fallbackToFeaturedForMissingPermission(categoryId, 'denied')
        return
      }
      setPermissionDeniedCategory(null)
      setActiveCategory(categoryId)
      setStatusMessage('')
      setStatusTone('neutral')
      void loadCategory(categoryId, { permissionVerified: true })
    })
  }, [
    abortPendingFetch,
    activeCategory,
    errorMessage,
    fallbackToFeaturedForMissingPermission,
    loadCategory,
    permissionDeniedCategory
  ])

  const handleTabListKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    const total = WALLPAPER_GALLERY_CATEGORIES.length
    if (total === 0) {
      return
    }
    const currentIndex = WALLPAPER_GALLERY_CATEGORIES.findIndex((category) => category.id === activeCategory)
    let nextIndex = -1
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1 + total) % total
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + total) % total
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = total - 1
    }
    if (nextIndex < 0) {
      return
    }
    event.preventDefault()
    const nextCategory = WALLPAPER_GALLERY_CATEGORIES[nextIndex]
    if (!nextCategory) {
      return
    }
    handleCategorySelect(nextCategory.id)
    const tabButton = event.currentTarget.querySelector<HTMLButtonElement>(
      `[data-wallpaper-category="${nextCategory.id}"]`
    )
    tabButton?.focus()
  }, [activeCategory, handleCategorySelect])

  const applyWallpaper = useCallback((item: WallpaperGalleryItem) => {
    if (onApplyWallpaper) {
      onApplyWallpaper(item)
    } else {
      dispatchNewtabBackgroundSettingFieldChange('type', 'urls')
      dispatchNewtabBackgroundSettingFieldChange('url', item.fullUrl)
    }
    setHasAppliedInSession(true)
    setStatusMessage(`已应用「${item.title || '新壁纸'}」`)
    setStatusTone('success')
  }, [onApplyWallpaper])

  const handleRevert = useCallback(() => {
    const snapshot = initialBackgroundRef.current
    if (onRevertWallpaper) {
      onRevertWallpaper({ type: snapshot.type, url: snapshot.url })
    } else {
      dispatchNewtabBackgroundSettingFieldChange('type', snapshot.type)
      dispatchNewtabBackgroundSettingFieldChange('url', snapshot.url)
    }
    setHasAppliedInSession(false)
    setStatusMessage('已恢复原背景')
    setStatusTone('neutral')
  }, [onRevertWallpaper])

  const handleRefresh = useCallback(() => {
    if (loading || activeCategory === 'favorites') {
      return
    }
    if (!wallpaperCategoryRequiresHostPermission(activeCategory)) {
      void loadCategory(activeCategory, { forceRefresh: true })
      return
    }

    const targetCategory = activeCategory
    const permissionPromise = requestWallpaperCategoryHostPermission(targetCategory)
    abortPendingFetch()
    requestSequenceRef.current += 1
    const currentSequence = requestSequenceRef.current

    void permissionPromise.then((granted) => {
      if (!wasOpenRef.current || currentSequence !== requestSequenceRef.current) {
        return
      }
      if (!granted) {
        fallbackToFeaturedForMissingPermission(targetCategory, 'denied')
        return
      }
      setPermissionDeniedCategory(null)
      void loadCategory(targetCategory, { forceRefresh: true, permissionVerified: true })
    })
  }, [abortPendingFetch, activeCategory, fallbackToFeaturedForMissingPermission, loadCategory, loading])

  const handleRandomWallpaper = useCallback(() => {
    if (selectableItems.length === 0) {
      return
    }
    const currentUrl = backgroundSettings.type === 'urls' ? backgroundSettings.url : ''
    const picked = pickNextWallpaper(selectableItems, currentUrl) ?? selectableItems[0]
    if (!picked) {
      return
    }
    applyWallpaper(picked)
  }, [applyWallpaper, backgroundSettings.type, backgroundSettings.url, selectableItems])

  const handleToggleFavorite = useCallback((item: WallpaperGalleryItem) => {
    if (!favoritesHydratedRef.current || Boolean(favoritesLoadErrorRef.current)) {
      return
    }
    const mutationSequence = favoritesMutationSequenceRef.current + 1
    favoritesMutationSequenceRef.current = mutationSequence
    setFavorites((previousFavorites) => toggleFavoriteWallpaper(previousFavorites, item))
    void toggleWallpaperFavorite(item)
      .then((result) => {
        if (!wasOpenRef.current) {
          return
        }
        if (favoritesMutationSequenceRef.current === mutationSequence) {
          setFavorites(result.favorites)
          setStatusMessage(result.isFavorite ? '已加入我的收藏' : '已取消收藏')
          setStatusTone('neutral')
        }
      })
      .catch(() => {
        if (!wasOpenRef.current) {
          return
        }
        setStatusMessage('收藏保存失败，请重试')
        setStatusTone('error')
        void loadWallpaperFavorites()
          .then((latestFavorites) => {
            if (!wasOpenRef.current || favoritesMutationSequenceRef.current !== mutationSequence) {
              return
            }
            setFavorites(normalizeWallpaperFavorites(latestFavorites))
          })
          .catch(() => {})
      })
  }, [])

  const handleImageError = useCallback((item: WallpaperGalleryItem, failedSourceUrl: string) => {
    const hasDistinctFullUrl = Boolean(item.fullUrl) && item.fullUrl !== item.thumbUrl
    if (hasDistinctFullUrl && failedSourceUrl === item.thumbUrl) {
      if (!fallbackFullIdsRef.current.has(item.id)) {
        const nextFallbackSet = new Set(fallbackFullIdsRef.current)
        nextFallbackSet.add(item.id)
        fallbackFullIdsRef.current = nextFallbackSet
        setFallbackFullIds(nextFallbackSet)
      }
      return
    }
    setBrokenIds((previous) => {
      if (previous.has(item.id)) {
        return previous
      }
      const nextSet = new Set(previous)
      nextSet.add(item.id)
      return nextSet
    })
  }, [])

  const handleDailyToggle = useCallback((nextChecked: boolean) => {
    if (!dailySettingsLoaded) {
      return
    }
    const previousSettings = dailySettingsRef.current
    dailyMutationSequenceRef.current += 1
    const mutationSequence = dailyMutationSequenceRef.current

    const commitDailySettings = (
      nextSettings: WallpaperDailySettings,
      message: string,
      tone: StatusTone
    ) => {
      setDailySettings(nextSettings)
      setStatusMessage(message)
      setStatusTone(tone)
      void saveWallpaperDailySettings(nextSettings).catch(() => {
        if (!wasOpenRef.current || dailyMutationSequenceRef.current !== mutationSequence) {
          return
        }
        setDailySettings(previousSettings)
        setStatusMessage('每日换壁纸设置保存失败')
        setStatusTone('error')
      })
    }

    if (!nextChecked || !wallpaperCategoryRequiresHostPermission(previousSettings.category)) {
      commitDailySettings(
        {
          ...previousSettings,
          enabled: nextChecked
        },
        nextChecked ? '已开启每日自动换壁纸' : '已关闭每日自动换壁纸',
        'neutral'
      )
      return
    }

    const targetCategory = previousSettings.category
    const permissionPromise = requestWallpaperCategoryHostPermission(targetCategory)
    void permissionPromise.then((granted) => {
      if (!wasOpenRef.current || dailyMutationSequenceRef.current !== mutationSequence) {
        return
      }
      if (!granted) {
        const sourceLabel = getWallpaperCategoryDataSourceLabel(targetCategory)
        commitDailySettings(
          {
            ...previousSettings,
            enabled: true,
            category: 'featured'
          },
          sourceLabel
            ? `未授权访问 ${sourceLabel}，每日轮换已切换为「编辑精选」`
            : '未获得外部图源权限，每日轮换已切换为「编辑精选」',
          'warning'
        )
        return
      }
      commitDailySettings(
        {
          ...previousSettings,
          enabled: true
        },
        '已开启每日自动换壁纸',
        'neutral'
      )
    })
  }, [dailySettingsLoaded])

  const handleDailyCategorySelect = useCallback((categoryId: WallpaperGalleryCategoryId) => {
    const previousSettings = dailySettingsRef.current
    if (!dailySettingsLoaded || categoryId === 'favorites' || previousSettings.category === categoryId) {
      return
    }
    dailyMutationSequenceRef.current += 1
    const mutationSequence = dailyMutationSequenceRef.current
    const nextSettings: WallpaperDailySettings = {
      ...previousSettings,
      category: categoryId
    }
    const targetCategory = WALLPAPER_GALLERY_CATEGORIES.find((category) => category.id === categoryId)
    const commitCategoryChange = () => {
      setDailySettings(nextSettings)
      setStatusMessage(
        targetCategory ? `每日轮换频道已切换为「${targetCategory.label}」` : '已更新每日轮换频道'
      )
      setStatusTone('neutral')
      void saveWallpaperDailySettings(nextSettings).catch(() => {
        if (!wasOpenRef.current || dailyMutationSequenceRef.current !== mutationSequence) {
          return
        }
        setDailySettings(previousSettings)
        setStatusMessage('每日换壁纸设置保存失败')
        setStatusTone('error')
      })
    }

    if (!wallpaperCategoryRequiresHostPermission(categoryId)) {
      commitCategoryChange()
      return
    }

    const permissionPromise = requestWallpaperCategoryHostPermission(categoryId)
    void permissionPromise.then((granted) => {
      if (!wasOpenRef.current || dailyMutationSequenceRef.current !== mutationSequence) {
        return
      }
      if (!granted) {
        const sourceLabel = getWallpaperCategoryDataSourceLabel(categoryId)
        const currentCategoryLabel =
          WALLPAPER_GALLERY_CATEGORIES.find((category) => category.id === previousSettings.category)?.label ??
          '编辑精选'
        setStatusMessage(
          sourceLabel
            ? `未授权访问 ${sourceLabel}，每日轮换保持「${currentCategoryLabel}」`
            : `未授权该外部图源，每日轮换保持「${currentCategoryLabel}」`
        )
        setStatusTone('warning')
        return
      }
      commitCategoryChange()
    })
  }, [dailySettingsLoaded])

  const isFavoritesCategory = activeCategory === 'favorites'
  const canToggleFavorites = favoritesHydrated && !favoritesLoadError
  const activeErrorMessage = isFavoritesCategory ? favoritesLoadError : errorMessage
  const activeSourceLabel = getWallpaperCategoryDataSourceLabel(activeCategory)
  const headerStatusMessage =
    statusMessage ||
    (favoritesLoadError ? '收藏读取失败，已只读保护' : '') ||
    (activeSourceLabel ? `外部图源：${activeSourceLabel}` : '')
  const headerStatusTone: StatusTone = statusMessage
    ? statusTone
    : favoritesLoadError
      ? 'error'
      : 'neutral'
  const showSkeletons = isFavoritesCategory
    ? !favoritesHydrated && !favoritesLoadError
    : loading && visibleItems.length === 0
  const showErrorState = isFavoritesCategory
    ? Boolean(favoritesLoadError)
    : !loading && Boolean(errorMessage) && visibleItems.length === 0
  const showEmptyState = isFavoritesCategory
    ? favoritesHydrated && !favoritesLoadError && visibleItems.length === 0
    : !loading && !errorMessage && visibleItems.length === 0
  const canRefresh = !isFavoritesCategory && (activeCategory === 'featured' || Boolean(activeCategoryMeta?.refreshable))
  const dailyCategoryRef = useRef<HTMLDivElement | null>(null)
  const galleryTabPill = useSlidingPillIndicator(galleryTabsRef, modalView.open ? activeCategory : null, {
    activeSelector: '[role="tab"][aria-selected="true"]',
    layoutKey: `${modalView.open ? 1 : 0}:${favorites.length}`
  })
  const dailyCategoryPill = useSlidingPillIndicator(
    dailyCategoryRef,
    modalView.open && dailySettings.enabled ? dailySettings.category : null,
    {
      activeSelector: '[data-daily-category][aria-pressed="true"]',
      layoutKey: `${modalView.open ? 1 : 0}:${dailySettings.enabled ? 1 : 0}:${dailyRotateCategories.length}`
    }
  )
  const visibleWallpaperIdsKey = useMemo(
    () => visibleItems.map((item) => item.id).join('\0'),
    [visibleItems]
  )
  useDirectionalPanelEntrance(galleryPanelContentRef, activeCategory, WALLPAPER_CATEGORY_ORDER, {
    disabled: !modalView.open,
    distancePx: 0,
    durationMs: 180,
    narrowDurationMs: 220
  })
  useGridLayoutFlip(galleryCardsGridRef, {
    idAttribute: 'data-wallpaper-card',
    itemSelector: '[data-wallpaper-card]',
    layoutKey: `${activeCategory}:${visibleWallpaperIdsKey}`,
    disabled: !modalView.open || showSkeletons || showErrorState || showEmptyState,
    maxItems: 60,
    duration: 240,
    keyboardDuration: 140
  })

  return (
    <DialogOverlay
      open={modalView.open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          closeWallpaperGalleryModal()
        }
      }}
      keepMounted={false}
      className="fixed inset-0 z-[10100] flex items-center justify-center p-4"
    >
      <DialogBackdrop className="absolute inset-0 bg-ds-overlay" />
      <DialogPanel
        id="wallpaper-gallery-dialog"
        aria-labelledby="wallpaper-gallery-title"
        className="relative z-10 flex h-[min(84vh,720px)] w-[min(94vw,960px)] flex-col overflow-hidden rounded-ds-workspace border border-ds-border-subtle bg-ds-surface-1 text-ds-text-primary shadow-ds-dialog outline-none"
      >
        <header className="flex h-[60px] shrink-0 items-center justify-between gap-3 border-b border-ds-border-subtle px-5 max-sm:h-auto max-sm:min-h-[60px] max-sm:flex-wrap max-sm:py-3">
          <div className="flex min-w-0 flex-1 items-center gap-3 max-sm:basis-full">
            <h2
              id="wallpaper-gallery-title"
              className="m-0 shrink-0 text-base font-semibold tracking-tight text-ds-text-primary"
            >
              精选图库
            </h2>
            <StatusMessage
              id="wallpaper-gallery-status"
              lines={1}
              tone={headerStatusTone}
              title={headerStatusMessage || favoritesLoadError || undefined}
              className="min-w-0 flex-1 truncate text-xs leading-5 text-ds-text-secondary"
            >
              {headerStatusMessage}
            </StatusMessage>
            {favoritesLoadError && !isFavoritesCategory ? (
              <Button
                id="wallpaper-gallery-favorites-retry"
                type="button"
                size="sm"
                variant="secondary"
                title={favoritesLoadError}
                aria-label="重试读取壁纸收藏"
                onClick={() => {
                  void reloadFavorites()
                }}
                className="h-6 shrink-0 px-2 text-xs"
              >
                <Icon name="RefreshCw" size={12} aria-hidden="true" />
                <span>重试</span>
              </Button>
            ) : permissionDeniedCategory ? (
              <Button
                id="wallpaper-gallery-permission-retry"
                type="button"
                size="sm"
                variant="secondary"
                aria-label="授权访问外部壁纸图源"
                onClick={() => handleCategorySelect(permissionDeniedCategory)}
                className="h-6 shrink-0 px-2 text-xs"
              >
                <span>授权访问</span>
              </Button>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              id="wallpaper-gallery-refresh"
              type="button"
              size="sm"
              variant="secondary"
              disabled={!canRefresh || loading}
              title={canRefresh ? '换一批壁纸' : '当前分类无需刷新'}
              onClick={handleRefresh}
            >
              <Icon
                name="RefreshCw"
                size={14}
                className={cx(loading && canRefresh && 'animate-spin motion-reduce:animate-none')}
                aria-hidden="true"
              />
              <span>换一批</span>
            </Button>
            <Button
              id="wallpaper-gallery-random"
              type="button"
              size="sm"
              variant="secondary"
              disabled={selectableItems.length === 0}
              onClick={handleRandomWallpaper}
            >
              <Icon name="Sparkles" size={14} aria-hidden="true" />
              <span>随机一张</span>
            </Button>
            <Button
              id="wallpaper-gallery-revert"
              type="button"
              size="sm"
              variant="ghost"
              disabled={!hasAppliedInSession}
              title={hasAppliedInSession ? '恢复打开图库前的背景' : '尚未更换壁纸'}
              onClick={handleRevert}
            >
              <Icon name="RotateCcw" size={14} aria-hidden="true" />
              <span>恢复</span>
            </Button>
            <CloseButton
              id="wallpaper-gallery-close"
              label="关闭精选图库"
              variant="ghost"
              size="icon-sm"
              onClick={closeWallpaperGalleryModal}
            />
          </div>
        </header>

        <div className="shrink-0 border-b border-ds-border-subtle px-5 py-2">
          <div
            ref={galleryTabsRef}
            id="wallpaper-gallery-tabs"
            role="tablist"
            aria-label="壁纸分类"
            onKeyDown={handleTabListKeyDown}
            className="ds-scrollbar relative isolate flex items-center gap-2 overflow-x-auto py-1"
          >
            {galleryTabPill.visible ? (
              <span
                ref={galleryTabPill.pillRef}
                aria-hidden="true"
                data-wallpaper-tabs-indicator="true"
                className="pointer-events-none absolute top-0 left-0 z-0 rounded-ds-full border border-ds-border-hover bg-ds-surface-3 shadow-[var(--ds-shadow-segment-pill)]"
                style={galleryTabPill.pillStyle}
              />
            ) : null}
            {WALLPAPER_GALLERY_CATEGORIES.map((category) => {
              const isActive = category.id === activeCategory
              const tabLabel = category.id === 'favorites' && favorites.length > 0
                ? `${category.label} · ${favorites.length}`
                : category.label
              return (
                <button
                  key={category.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  tabIndex={isActive ? 0 : -1}
                  data-wallpaper-category={category.id}
                  title={category.description}
                  onClick={() => handleCategorySelect(category.id)}
                  className={cx(
                    'relative z-[1] inline-flex h-8 shrink-0 cursor-pointer select-none items-center rounded-ds-full border border-transparent px-3 text-xs font-medium leading-4 whitespace-nowrap outline-none transition-[background-color,border-color,color,transform] duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:-outline-offset-2 active:scale-[var(--ds-press-scale)] motion-reduce:transition-none motion-reduce:active:scale-100',
                    isActive
                      ? 'bg-transparent text-ds-text-primary'
                      : 'bg-ds-surface-2/70 text-ds-text-secondary hover:border-ds-border-subtle hover:bg-ds-hover hover:text-ds-text-primary'
                  )}
                >
                  {tabLabel}
                </button>
              )
            })}
          </div>
        </div>

        <div
          ref={gridAreaRef}
          id="wallpaper-gallery-grid"
          role="tabpanel"
          aria-label={activeCategoryMeta?.label || '精选图库'}
          data-squircle-subtree="off"
          className="ds-scrollbar isolate min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-ds-surface-1 px-5 py-4 [contain:layout_paint_style] [scrollbar-gutter:stable]"
        >
          <div ref={galleryPanelContentRef} className="min-h-full">
          {showSkeletons ? (
            <div className={GALLERY_GRID_CLASS} aria-busy="true" aria-label="正在加载壁纸">
              {SKELETON_KEYS.map((skeletonKey) => (
                <div
                  key={skeletonKey}
                  className="aspect-video animate-pulse rounded-ds-card border border-ds-border-subtle bg-ds-surface-2 motion-reduce:animate-none"
                />
              ))}
            </div>
          ) : showErrorState ? (
            <div className="flex h-full min-h-full flex-col items-center justify-center gap-3 px-6 py-8 text-center">
              <span className="inline-flex size-10 items-center justify-center rounded-ds-full border border-ds-danger/25 bg-ds-danger-soft text-ds-danger-text" aria-hidden="true">
                <Icon name="AlertTriangle" size={18} />
              </span>
              <p className="m-0 max-w-md text-sm text-ds-danger-text">{activeErrorMessage}</p>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => {
                  if (isFavoritesCategory) {
                    void reloadFavorites()
                    return
                  }
                  handleRefresh()
                }}
              >
                <Icon name="RefreshCw" size={14} aria-hidden="true" />
                <span>重试</span>
              </Button>
            </div>
          ) : showEmptyState ? (
            <div className="flex h-full min-h-full items-center justify-center">
              <EmptyState
                size="page"
                icon={activeCategory === 'favorites' ? 'Heart' : 'Sparkles'}
                title={activeCategory === 'favorites' ? '暂无收藏壁纸' : '当前分类暂无可显示壁纸'}
                description={
                  activeCategory === 'favorites'
                    ? '点任意壁纸卡片上的爱心即可加入收藏。'
                    : '可以换一批试试，或切换到其他壁纸分类浏览。'
                }
                actions={
                  activeCategory === 'favorites' ? (
                    <Button type="button" size="sm" variant="secondary" onClick={() => handleCategorySelect('featured')}>
                      <Icon name="Sparkles" size={14} aria-hidden="true" />
                      <span>去精选看看</span>
                    </Button>
                  ) : canRefresh ? (
                    <Button type="button" size="sm" variant="secondary" onClick={handleRefresh}>
                      <Icon name="RefreshCw" size={14} aria-hidden="true" />
                      <span>换一批</span>
                    </Button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <div ref={galleryCardsGridRef} className={GALLERY_GRID_CLASS}>
              {visibleItems.map((item, itemIndex) => {
                const isActive =
                  backgroundSettings.type === 'urls' && backgroundSettings.url === item.fullUrl
                const favorited = favoriteUrlSet.has(item.fullUrl)
                const isBrokenFavorite = isFavoritesCategory && brokenIds.has(item.id)
                const useFullFallback = fallbackFullIds.has(item.id)
                return (
                  <WallpaperGalleryCard
                    key={item.id}
                    item={item}
                    eager={itemIndex < INITIAL_EAGER_CARD_COUNT}
                    directGateSession={directGateSession}
                    isActive={isActive}
                    favorited={favorited}
                    isBrokenFavorite={isBrokenFavorite}
                    useFullFallback={useFullFallback}
                    canToggleFavorites={canToggleFavorites}
                    favoritesHydrated={favoritesHydrated}
                    favoritesLoadError={favoritesLoadError}
                    observeCard={observeCard}
                    requestDirectImageSlot={requestDirectImageSlot}
                    revealTracker={revealTracker}
                    onApply={applyWallpaper}
                    onToggleFavorite={handleToggleFavorite}
                    onImageError={handleImageError}
                  />
                )
              })}
            </div>
          )}
          </div>
        </div>

        <footer className="flex h-[52px] shrink-0 items-center justify-between gap-3 border-t border-ds-border-subtle bg-ds-surface-1 px-5">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <div className="flex shrink-0 items-center gap-2">
              <SwitchControl
                id="wallpaper-daily-rotate-switch"
                data-wallpaper-daily-switch=""
                className="cursor-pointer"
                checked={dailySettings.enabled}
                disabled={!dailySettingsLoaded}
                onCheckedChange={handleDailyToggle}
                aria-label="每日自动换壁纸"
              />
              <label
                htmlFor="wallpaper-daily-rotate-switch"
                className="cursor-pointer select-none whitespace-nowrap text-xs font-medium text-ds-text-primary"
              >
                每日自动换壁纸
              </label>
            </div>
            {dailySettings.enabled ? (
              <div
                ref={dailyCategoryRef}
                role="group"
                aria-label="每日轮换壁纸频道"
                className="ds-scrollbar relative isolate flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1"
              >
                {dailyCategoryPill.visible ? (
                  <span
                    ref={dailyCategoryPill.pillRef}
                    aria-hidden="true"
                    data-wallpaper-daily-indicator="true"
                    className="pointer-events-none absolute top-0 left-0 z-0 rounded-ds-full border border-ds-accent-line bg-ds-accent-soft"
                    style={dailyCategoryPill.pillStyle}
                  />
                ) : null}
                {dailyRotateCategories.map((category) => {
                  const isSelected = dailySettings.category === category.id
                  return (
                    <button
                      key={category.id}
                      type="button"
                      data-daily-category={category.id}
                      aria-pressed={isSelected}
                      disabled={!dailySettingsLoaded}
                      onClick={() => handleDailyCategorySelect(category.id)}
                      className={cx(
                        'relative z-[1] inline-flex h-7 shrink-0 cursor-pointer select-none items-center rounded-ds-full border px-3 text-xs font-medium leading-4 whitespace-nowrap outline-none transition-[background-color,border-color,color,transform] duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:-outline-offset-2 active:scale-[var(--ds-press-scale)] disabled:pointer-events-none disabled:opacity-45 motion-reduce:transition-none motion-reduce:active:scale-100',
                        isSelected
                          ? dailyCategoryPill.visible
                            ? 'border-transparent bg-transparent text-ds-accent-text'
                            : 'border-ds-accent-line bg-ds-accent-soft text-ds-accent-text'
                          : 'border-ds-border-subtle bg-ds-surface-2 text-ds-text-secondary hover:border-ds-border-hover hover:text-ds-text-primary'
                      )}
                    >
                      {category.label}
                    </button>
                  )
                })}
              </div>
            ) : null}
          </div>
        </footer>
      </DialogPanel>
    </DialogOverlay>
  )
}
