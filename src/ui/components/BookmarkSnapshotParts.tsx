import { Fragment, useCallback, useEffect, useMemo, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'
import {
  readSnapshotReadingProgress,
  resolveAdjacentHeadingAnchor,
  splitParagraphWithHighlights,
  writeSnapshotReadingProgress,
  type SnapshotHeadingAnchor
} from '../../shared/content-snapshot-reader'
import { getMotionAwareScrollBehavior } from '../../shared/motion'
import { closeTransientPopup, isOptionsSurface } from '../../shared/extension-surfaces'

export type ReaderFontScale = 'normal' | 'large'
const FONT_SCALE_STORAGE_KEY = 'curator:snapshot-reader-font-scale'

export function readSavedFontScale(): ReaderFontScale {
  try {
    return typeof window !== 'undefined' && window.localStorage?.getItem(FONT_SCALE_STORAGE_KEY) === 'large' ? 'large' : 'normal'
  } catch {
    return 'normal'
  }
}

export function writeSavedFontScale(scale: ReaderFontScale): void {
  try {
    if (typeof window !== 'undefined') window.localStorage?.setItem(FONT_SCALE_STORAGE_KEY, scale)
  } catch {
    // Ignore storage write restriction in sandboxed frames.
  }
}

export function formatSnapshotError(error: unknown, fallback = '读取本地快照失败，请重试。'): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim()
  const text = String(error || '').trim()
  return text || fallback
}

export function openSnapshotAiSettings(): void {
  if (isOptionsSurface() && typeof window !== 'undefined') {
    window.location.hash = '#general:full-text'
    return
  }
  if (typeof chrome !== 'undefined' && typeof chrome.runtime?.getURL === 'function') {
    const targetUrl = chrome.runtime.getURL('src/options/options.html#general:full-text')
    if (typeof chrome.tabs?.create === 'function') {
      void chrome.tabs.create({ url: targetUrl })
      closeTransientPopup()
      return
    }
    window.open(targetUrl, '_blank', 'noopener,noreferrer')
  }
}
import { Button } from '../base/Button'
import { StableLabel } from '../base/StatusMessage'
import { Icon } from '../icons/Icon'
import {
  captureLiveTabBookmarkSnapshot,
  captureSingleBookmarkSnapshot
} from '../../shared/content-snapshot-capture'
import type { MatchingOpenTab } from '../../shared/live-tab-capture'

export interface SelectionPillState {
  text: string
  top: number
  left: number
  scrollTop: number
  placement: 'top' | 'bottom'
  anchorCenterX: number
  anchorTop: number
  anchorBottom: number
}

const SEARCH_MARK_CLASS = 'inline box-decoration-clone rounded-[0.12em] bg-ds-text-primary/[0.18] p-0 align-baseline text-ds-text-primary shadow-none [font:inherit]'
const SAVED_HIGHLIGHT_CLASS = 'inline box-decoration-clone rounded-[0.15em] bg-ds-accent-soft px-0.5 align-baseline text-ds-text-primary shadow-none [font:inherit]'
const BOTH_HIGHLIGHT_CLASS = 'inline box-decoration-clone rounded-[0.15em] bg-ds-accent-soft px-0.5 align-baseline text-ds-text-primary underline decoration-ds-accent-line decoration-2 underline-offset-2 shadow-none [font:inherit]'

export function computeSelectionPillPlacement(
  panel: HTMLElement,
  body: HTMLElement | null,
  anchorCenterX: number,
  anchorTop: number,
  anchorBottom: number,
  pillWidth: number,
  pillHeight: number
): { left: number; top: number; placement: 'top' | 'bottom' } {
  const panelRect = panel.getBoundingClientRect()
  const bodyRect = body?.getBoundingClientRect() ?? panelRect
  const minTop = Math.max(8, bodyRect.top - panelRect.top + 6)
  const maxBottom = Math.min(panelRect.height - 8, bodyRect.bottom - panelRect.top - 6)
  const minLeft = Math.max(12, bodyRect.left - panelRect.left + 8)
  const maxRight = Math.min(panelRect.width - 12, bodyRect.right - panelRect.left - 8)

  const maxLeft = Math.max(minLeft, maxRight - pillWidth)
  const left = Math.round(Math.max(minLeft, Math.min(anchorCenterX - pillWidth / 2, maxLeft)))

  const gap = 8
  const maxTop = Math.max(minTop, maxBottom - pillHeight)
  const preferredTop = anchorTop - pillHeight - gap
  if (preferredTop >= minTop) {
    return {
      left,
      top: Math.round(Math.min(preferredTop, maxTop)),
      placement: 'top'
    }
  }
  return {
    left,
    top: Math.round(Math.max(minTop, Math.min(anchorBottom + gap, maxTop))),
    placement: 'bottom'
  }
}

export function SnapshotParagraphContent({ text, savedHighlights, searchTerms }: {
  text: string
  savedHighlights: readonly string[]
  searchTerms: readonly string[]
}) {
  const segments = useMemo(
    () => splitParagraphWithHighlights(text, savedHighlights, searchTerms),
    [savedHighlights, searchTerms, text]
  )
  return (
    <>
      {segments.map((segment, index) => {
        const key = `${index}:${segment.kind}`
        if (segment.kind === 'both') {
          return <mark key={key} data-snapshot-saved-highlight="true" data-snapshot-search-match="true" className={BOTH_HIGHLIGHT_CLASS}>{segment.text}</mark>
        }
        if (segment.kind === 'search') {
          return <mark key={key} data-snapshot-search-match="true" className={SEARCH_MARK_CLASS}>{segment.text}</mark>
        }
        if (segment.kind === 'saved') {
          return <mark key={key} data-snapshot-saved-highlight="true" className={SAVED_HIGHLIGHT_CLASS}>{segment.text}</mark>
        }
        return <Fragment key={key}>{segment.text}</Fragment>
      })}
    </>
  )
}

export async function executeDialogSnapshotCapture(input: {
  mode: 'auto' | 'live-tab' | 'direct-fetch'
  matchingOpenTab: MatchingOpenTab | null
  effectiveBookmarkId: string
  displayTitle: string
  displayUrl: string
  onPromoteBookmark?: () => Promise<string | null>
}): Promise<{ bookmarkId: string; capturedViaLiveTab: boolean; promotedBookmarkId?: string }> {
  const preferLiveTab = input.mode === 'live-tab' || (input.mode === 'auto' && Boolean(input.matchingOpenTab))
  const tabToCapture = preferLiveTab ? input.matchingOpenTab : null
  let targetBookmarkId = input.effectiveBookmarkId
  let promotedBookmarkId: string | undefined

  let liveCapturePromise: ReturnType<typeof captureLiveTabBookmarkSnapshot> | null = null
  if (tabToCapture && targetBookmarkId) {
    liveCapturePromise = captureLiveTabBookmarkSnapshot({
      bookmarkId: targetBookmarkId,
      tabId: tabToCapture.tabId,
      title: input.displayTitle,
      url: input.displayUrl,
      requireOriginPermission: !tabToCapture.hasOriginPermission && !tabToCapture.active
    })
  }

  if (!targetBookmarkId) {
    if (!input.onPromoteBookmark) {
      throw new Error('缺少书签标识，无法保存本地快照。')
    }
    const createdId = String((await input.onPromoteBookmark()) || '').trim()
    if (!createdId) {
      throw new Error('转存书签失败，无法保存本地快照。')
    }
    targetBookmarkId = createdId
    promotedBookmarkId = createdId
  }

  if (liveCapturePromise) {
    await liveCapturePromise
    return { bookmarkId: targetBookmarkId, capturedViaLiveTab: true, promotedBookmarkId }
  }
  if (tabToCapture) {
    await captureLiveTabBookmarkSnapshot({
      bookmarkId: targetBookmarkId,
      tabId: tabToCapture.tabId,
      title: input.displayTitle,
      url: input.displayUrl,
      requireOriginPermission: !tabToCapture.hasOriginPermission && !tabToCapture.active
    })
    return { bookmarkId: targetBookmarkId, capturedViaLiveTab: true, promotedBookmarkId }
  }
  await captureSingleBookmarkSnapshot({
    bookmarkId: targetBookmarkId,
    title: input.displayTitle,
    url: input.displayUrl
  })
  return { bookmarkId: targetBookmarkId, capturedViaLiveTab: false, promotedBookmarkId }
}

export function CaptureActionButton({ capturing, label, busyLabel, icon = 'RefreshCw', onClick }: {
  capturing: boolean
  label: string
  busyLabel: string
  icon?: 'RefreshCw' | 'Monitor'
  onClick: () => void
}) {
  return (
    <Button id="snapshot-reader-capture-btn" type="button" size="sm" variant="primary" disabled={capturing} onClick={onClick}>
      <Icon name={capturing ? 'LoaderCircle' : icon} size={13} className={capturing ? 'animate-spin motion-reduce:animate-none' : undefined} aria-hidden="true" />
      <StableLabel text={capturing ? busyLabel : label} reserve={[label, busyLabel]} />
    </Button>
  )
}

const READING_PROGRESS_SAVE_DEBOUNCE_MS = 250
const READER_SCROLL_STEP_PX = 120

function isEditableKeyTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]'))
}

/**
 * Remembers per-article reading progress in bounded LRU localStorage and
 * restores the user's scroll ratio on reopen when no search highlight is active.
 */
export function useSnapshotReadingProgress({
  open,
  bookmarkId,
  hasContent,
  hasSearchQuery,
  bodyRef,
  onRestored
}: {
  open: boolean
  bookmarkId: string
  hasContent: boolean
  hasSearchQuery: boolean
  bodyRef: RefObject<HTMLDivElement | null>
  onRestored: () => void
}) {
  const restoredKeyRef = useRef('')
  const pendingRatioRef = useRef<{ bookmarkId: string; ratio: number } | null>(null)
  const timerRef = useRef<number | null>(null)

  const flushSavedProgress = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    const pending = pendingRatioRef.current
    if (!pending) return
    pendingRatioRef.current = null
    writeSnapshotReadingProgress(pending.bookmarkId, pending.ratio)
  }, [])

  const recordScrollProgress = useCallback((ratio: number) => {
    if (!bookmarkId || !hasContent) return
    pendingRatioRef.current = { bookmarkId, ratio }
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      flushSavedProgress()
    }, READING_PROGRESS_SAVE_DEBOUNCE_MS)
  }, [bookmarkId, flushSavedProgress, hasContent])

  useEffect(() => {
    if (!open) {
      flushSavedProgress()
      restoredKeyRef.current = ''
    }
  }, [flushSavedProgress, open])

  useEffect(() => () => flushSavedProgress(), [flushSavedProgress])

  useEffect(() => {
    if (!open || !hasContent || !bookmarkId || hasSearchQuery) return
    const key = bookmarkId
    if (restoredKeyRef.current === key) return
    restoredKeyRef.current = key
    const savedRatio = readSnapshotReadingProgress(bookmarkId)
    if (savedRatio === null) return
    const frame = window.requestAnimationFrame(() => {
      const container = bodyRef.current
      if (!container) return
      const maxScroll = container.scrollHeight - container.clientHeight
      if (maxScroll <= 120) return
      container.scrollTop = Math.round(maxScroll * savedRatio)
      onRestored()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [bodyRef, bookmarkId, hasContent, hasSearchQuery, onRestored, open])

  return { recordScrollProgress }
}

/**
 * Keyboard shortcuts inspired by Readwise Reader / Firefox Reader / VS Code:
 * Ctrl/Cmd+F or `/` opens find, F3/Shift+F3 steps matches, `[`/`]` steps
 * section headings, and `j`/`k` scrolls smoothly.
 */
export function handleSnapshotReaderKeyDown(
  event: ReactKeyboardEvent<HTMLDivElement>,
  deps: {
    hasParagraphs: boolean
    hasMatches: boolean
    anchors: readonly SnapshotHeadingAnchor[]
    primarySectionIndex: number | null
    bodyRef: RefObject<HTMLDivElement | null>
    openFind: () => void
    stepMatch: (delta: 1 | -1) => void
    scrollToHeading: (paragraphId: string | null) => void
  }
): void {
  if (event.nativeEvent.isComposing || !deps.hasParagraphs) return
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') {
    event.preventDefault()
    event.stopPropagation()
    deps.openFind()
    return
  }
  if (event.key === 'F3' && !event.ctrlKey && !event.metaKey && !event.altKey && deps.hasMatches) {
    event.preventDefault()
    event.stopPropagation()
    deps.stepMatch(event.shiftKey ? -1 : 1)
    return
  }
  if (event.ctrlKey || event.metaKey || event.altKey || isEditableKeyTarget(event.target)) return
  if (event.key === '/') {
    event.preventDefault()
    event.stopPropagation()
    deps.openFind()
    return
  }
  if ((event.key === '[' || event.key === ']') && deps.anchors.length > 0) {
    const nextAnchor = resolveAdjacentHeadingAnchor(deps.anchors, deps.primarySectionIndex, event.key === ']' ? 1 : -1)
    if (nextAnchor?.paragraphId) {
      event.preventDefault()
      deps.scrollToHeading(nextAnchor.paragraphId)
    }
    return
  }
  if (event.key === 'j' || event.key === 'k') {
    const body = deps.bodyRef.current
    if (!body) return
    event.preventDefault()
    body.scrollBy({
      top: event.key === 'j' ? READER_SCROLL_STEP_PX : -READER_SCROLL_STEP_PX,
      behavior: getMotionAwareScrollBehavior('smooth')
    })
  }
}
