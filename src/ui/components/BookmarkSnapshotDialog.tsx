import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'
import { decideDirectPageFetch } from '../../options/sections/content-extraction'
import { writeClipboardText } from '../../shared/clipboard'
import {
  appendSnapshotSelectionHighlight,
  SNAPSHOT_HIGHLIGHT_MAX_CHARS,
  SNAPSHOT_HIGHLIGHT_MIN_CHARS
} from '../../shared/content-snapshot-capture'
import {
  findMatchingOpenTabForUrl,
  type MatchingOpenTab
} from '../../shared/live-tab-capture'
import {
  extractSnapshotHighlightTerms,
  findMatchedParagraphIds,
  getSnapshotFaviconSrc,
  isSafeSnapshotExternalUrl,
  loadBookmarkSnapshotDetail,
  splitLeadingHeadingFromParagraph,
  type BookmarkSnapshotDetail,
  type SnapshotHeadingAnchor
} from '../../shared/content-snapshot-reader'
import { closeTransientPopup } from '../../shared/extension-surfaces'
import { getMotionAwareScrollBehavior } from '../../shared/motion'
import { useCardDialogTransition } from '../motion/useCardDialogTransition'
import { RollingNumber } from '../motion/RollingNumber'
import { extractDomain } from '../../shared/text'
import { Button } from '../base/Button'
import { CloseButton } from '../base/CloseButton'
import { DialogBackdrop, DialogBody, DialogHeader, DialogOverlay, DialogPanel, DialogTitle } from '../base/Dialog'
import { useHasSurfaceMaterial } from '../base/SurfaceMaterial'
import { ErrorState } from '../base/ErrorState'
import { SkeletonList } from '../base/SkeletonList'
import { StableLabel } from '../base/StatusMessage'
import { Tooltip } from '../base/Tooltip'
import { cx } from '../base/utils'
import { Icon } from '../icons/Icon'
import { useHorizontalRailOverflow } from '../motion/useHorizontalRailOverflow'
import {
  CaptureActionButton,
  computeSelectionPillPlacement,
  executeDialogSnapshotCapture,
  formatSnapshotError,
  handleSnapshotReaderKeyDown,
  openSnapshotAiSettings,
  readSavedFontScale,
  SnapshotParagraphContent,
  useSnapshotReadingProgress,
  writeSavedFontScale,
  type ReaderFontScale,
  type SelectionPillState
} from './BookmarkSnapshotParts'
import { useSnapshotVisibleSections } from './useSnapshotVisibleSections'

export interface BookmarkSnapshotDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  bookmarkId: string
  title?: string
  url?: string
  highlightQuery?: string
  compact?: boolean
  portalContainer?: HTMLElement | null
  onMountedChange?: (mounted: boolean) => void
  onOpenAiSettings?: () => void
  onPromoteBookmark?: () => Promise<string | null>
}

type LoadState =
  | { phase: 'loading' }
  | { phase: 'loaded'; detail: BookmarkSnapshotDetail }
  | { phase: 'error'; message: string }

interface StatusNoticeState { tone: 'success' | 'error'; message: string }

const NOTICE_RESET_MS = 2200

function SnapshotHeadingNav({
  anchors, compact, visibleIndexSet, primaryIndex, navRef, placeholder = null, onSelectAnchor
}: {
  anchors: readonly SnapshotHeadingAnchor[]
  compact: boolean
  visibleIndexSet: ReadonlySet<number>
  primaryIndex: number | null
  navRef: RefObject<HTMLElement | null>
  placeholder?: 'skeleton' | 'invisible' | null
  onSelectAnchor: (paragraphId: string | null) => void
}) {
  const railContentKey = useMemo(
    () => `${compact ? 1 : 0}:${anchors.map((a) => `${a.index}:${a.label}`).join('|')}`,
    [anchors, compact]
  )
  useHorizontalRailOverflow(navRef, railContentKey)
  const fillers = anchors.length === 0 && placeholder ? (placeholder === 'skeleton' ? [0, 1, 2] : [0]) : []
  return (
    <nav ref={navRef} aria-label="快照章节锚点" aria-hidden={anchors.length === 0 || undefined}
      className="curator-scroll-rail-fade flex shrink-0 items-center gap-2 overflow-x-auto py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {fillers.map((index) => (
        <span key={`filler-${index}`} aria-hidden="true" className={cx('h-6 shrink-0 rounded-full',
          placeholder === 'skeleton' ? cx('curator-skeleton-shimmer bg-ds-surface-3/55', index === 0 ? 'w-16' : index === 1 ? 'w-24' : 'w-20') : 'invisible w-16')} />
      ))}
      {anchors.map((anchor) => {
        const isVisible = Boolean(anchor.paragraphId) && visibleIndexSet.has(anchor.index)
        const isPrimary = Boolean(anchor.paragraphId) && primaryIndex === anchor.index
        return (
          <button key={`${anchor.index}:${anchor.label}`} type="button" disabled={!anchor.paragraphId}
            data-snapshot-toc-index={anchor.index} data-section-visible={isVisible ? 'true' : undefined}
            aria-current={isPrimary ? 'location' : undefined} onClick={() => onSelectAnchor(anchor.paragraphId)}
            className={cx('inline-flex h-6 shrink-0 items-center rounded-full border text-xs font-medium leading-normal outline-none transition-[background-color,border-color,color,opacity] duration-ds-fast ease-ds-standard motion-reduce:duration-[80ms] motion-reduce:ease-linear',
              compact ? 'px-2' : 'px-3',
              isVisible ? 'cursor-pointer border-ds-accent-line bg-ds-accent-soft text-ds-text-primary focus-visible:shadow-ds-focus'
                : anchor.paragraphId ? 'cursor-pointer border-transparent bg-ds-hover/65 text-ds-text-secondary hover:bg-ds-hover hover:text-ds-text-primary focus-visible:shadow-ds-focus'
                  : 'cursor-default border-transparent bg-ds-hover/35 text-ds-text-muted')}>
            <span className="max-w-[160px] truncate">{anchor.label}</span>
          </button>
        )
      })}
    </nav>
  )
}

export function BookmarkSnapshotDialog({
  open,
  onOpenChange,
  bookmarkId,
  title = '',
  url = '',
  highlightQuery = '',
  compact = false,
  portalContainer,
  onMountedChange,
  onOpenAiSettings,
  onPromoteBookmark
}: BookmarkSnapshotDialogProps) {
  const retainedPropsRef = useRef({ bookmarkId, title, url, highlightQuery })
  if (open) retainedPropsRef.current = { bookmarkId, title, url, highlightQuery }
  const activeBookmarkId = open ? bookmarkId : retainedPropsRef.current.bookmarkId
  const activeTitle = open ? title : retainedPropsRef.current.title
  const activeUrl = open ? url : retainedPropsRef.current.url
  const activeHighlightQuery = open ? highlightQuery : retainedPropsRef.current.highlightQuery

  const hasSurfaceMaterial = useHasSurfaceMaterial()
  const [loadState, setLoadState] = useState<LoadState>({ phase: 'loading' })
  const [reloadNonce, setReloadNonce] = useState(0)
  const [failedFaviconSrc, setFailedFaviconSrc] = useState('')
  const [fontScale, setFontScale] = useState<ReaderFontScale>(readSavedFontScale)
  const [scrollProgress, setScrollProgress] = useState(0)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [activeMatchIndex, setActiveMatchIndex] = useState(0)
  const [promotedBookmarkId, setPromotedBookmarkId] = useState('')
  const [capturing, setCapturing] = useState(false)
  const [captureError, setCaptureError] = useState('')
  const [copied, setCopied] = useState(false)
  const [statusNotice, setStatusNotice] = useState<StatusNoticeState | null>(null)
  const [selectionPill, setSelectionPill] = useState<SelectionPillState | null>(null)
  const [savingHighlight, setSavingHighlight] = useState(false)
  const [matchingOpenTab, setMatchingOpenTab] = useState<MatchingOpenTab | null>(null)

  const noticeTimerRef = useRef<number | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const titleRef = useRef<HTMLHeadingElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const articleRef = useRef<HTMLElement | null>(null)
  const tocNavRef = useRef<HTMLElement | null>(null)
  const findBarRef = useRef<HTMLDivElement | null>(null)
  const findInputRef = useRef<HTMLInputElement | null>(null)
  const findToggleBtnRef = useRef<HTMLButtonElement | null>(null)
  const selectionPillRef = useRef<HTMLButtonElement | null>(null)
  const autoScrolledKeyRef = useRef('')
  const suppressFinalFocusRef = useRef(false)
  const sessionGenerationRef = useRef(0)

  const showNotice = useCallback((next: StatusNoticeState, autoClear = true) => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = null
    }
    setStatusNotice(next)
    if (autoClear) {
      noticeTimerRef.current = window.setTimeout(() => {
        noticeTimerRef.current = null
        setStatusNotice(null)
        setCopied(false)
      }, NOTICE_RESET_MS)
    }
  }, [])

  useEffect(() => {
    onMountedChange?.(open)
    return () => { onMountedChange?.(false) }
  }, [open, onMountedChange])

  useEffect(() => () => {
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current)
  }, [])

  useEffect(() => {
    if (!open) {
      sessionGenerationRef.current += 1
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current)
        noticeTimerRef.current = null
      }
      setSelectionPill(null)
      setCapturing(false)
      setSavingHighlight(false)
      return
    }
    sessionGenerationRef.current += 1
    suppressFinalFocusRef.current = false
    const initialQuery = String(activeHighlightQuery || '').trim()
    setFindQuery(initialQuery)
    setFindOpen(Boolean(initialQuery))
    setActiveMatchIndex(0)
    setScrollProgress(0)
    setPromotedBookmarkId('')
    setCapturing(false)
    setSavingHighlight(false)
    setCaptureError('')
    setStatusNotice(null)
    setCopied(false)
    setSelectionPill(null)
    autoScrolledKeyRef.current = ''

    let cancelled = false
    setLoadState({ phase: 'loading' })
    void loadBookmarkSnapshotDetail(activeBookmarkId, {
      highlightQuery: initialQuery,
      fallbackTitle: activeTitle,
      fallbackUrl: activeUrl
    }).then(
      (detail) => { if (!cancelled) setLoadState({ phase: 'loaded', detail }) },
      (error) => { if (!cancelled) setLoadState({ phase: 'error', message: formatSnapshotError(error, '读取 IndexedDB 本地快照失败，请重试。') }) }
    )
    return () => { cancelled = true }
  }, [open, activeBookmarkId, activeTitle, activeUrl, activeHighlightQuery, reloadNonce])

  const detail = loadState.phase === 'loaded' ? loadState.detail : null
  const displayTitle = detail?.title || activeTitle || activeUrl || '本地快照'
  const displayUrl = detail?.url || activeUrl || ''

  useEffect(() => {
    if (!open || !displayUrl || !isSafeSnapshotExternalUrl(displayUrl)) {
      setMatchingOpenTab(null)
      return
    }
    let cancelled = false
    void findMatchingOpenTabForUrl(displayUrl)
      .then((found) => {
        if (!cancelled) setMatchingOpenTab(found)
      })
      .catch(() => {
        if (!cancelled) setMatchingOpenTab(null)
      })
    return () => { cancelled = true }
  }, [open, displayUrl, reloadNonce])

  const domainLabel = useMemo(() => extractDomain(displayUrl), [displayUrl])
  const sourceLabel = detail?.sourceLabel || ''
  const extractedDateLabel = detail?.extractedDateLabel || ''
  const estimatedReadMinutes = detail?.estimatedReadMinutes || 0
  const subtitleParts = useMemo(
    () => [domainLabel, sourceLabel, extractedDateLabel, estimatedReadMinutes > 0 ? `约 ${estimatedReadMinutes} 分钟` : ''].filter(Boolean),
    [domainLabel, sourceLabel, extractedDateLabel, estimatedReadMinutes]
  )

  const effectiveBookmarkId = activeBookmarkId || promotedBookmarkId
  const canOpenExternal = isSafeSnapshotExternalUrl(displayUrl)
  const fetchDecision = useMemo(() => (canOpenExternal ? decideDirectPageFetch(displayUrl, true) : null), [canOpenExternal, displayUrl])
  const isPublicSnapshotUrl = Boolean(canOpenExternal && fetchDecision?.allowed)
  const canLiveTabCapture = Boolean(canOpenExternal && matchingOpenTab && (effectiveBookmarkId || onPromoteBookmark))
  const needsPromoteBeforeCapture = Boolean(!effectiveBookmarkId && onPromoteBookmark)
  const canCapture = Boolean((isPublicSnapshotUrl || canLiveTabCapture) && (effectiveBookmarkId || onPromoteBookmark))
  const copyPayload = detail?.copyText || ''
  const faviconSrc = useMemo(() => getSnapshotFaviconSrc(displayUrl), [displayUrl])
  const showFavicon = Boolean(faviconSrc && failedFaviconSrc !== faviconSrc)
  const anchorHeadings = useMemo(() => (detail?.headings || []).filter((item) => Boolean(item.label.trim())), [detail])
  const tocLayoutKey = `${detail?.bookmarkId ?? ''}:${fontScale}:${compact ? 1 : 0}:${findOpen ? 1 : 0}:${detail?.paragraphs.length ?? 0}`
  const { visibleIndices: visibleSectionIndices, primaryIndex: primarySectionIndex } = useSnapshotVisibleSections({
    enabled: Boolean(open && detail && anchorHeadings.length > 0),
    bodyRef,
    tocNavRef,
    anchors: anchorHeadings,
    layoutKey: tocLayoutKey
  })
  const visibleSectionIndexSet = useMemo(() => new Set(visibleSectionIndices), [visibleSectionIndices])
  const savedHighlights = detail?.savedHighlights ?? []
  const effectiveHighlightTerms = useMemo(() => extractSnapshotHighlightTerms(findQuery), [findQuery])
  const matchedParagraphIds = useMemo(
    () => (detail ? findMatchedParagraphIds(detail.paragraphs, effectiveHighlightTerms) : []),
    [detail, effectiveHighlightTerms]
  )
  const matchedParagraphSet = useMemo(() => new Set(matchedParagraphIds), [matchedParagraphIds])
  const safeMatchIndex = matchedParagraphIds.length > 0 ? Math.min(activeMatchIndex, matchedParagraphIds.length - 1) : 0
  const activeMatchedParagraphId = matchedParagraphIds[safeMatchIndex] ?? null

  useEffect(() => { setActiveMatchIndex(0) }, [findQuery, activeBookmarkId])

  const syncScrollProgress = useCallback((): number => {
    const container = bodyRef.current
    if (!container) { setScrollProgress(0); return 0 }
    const maxScroll = container.scrollHeight - container.clientHeight
    const ratio = maxScroll <= 1 ? 0 : Math.max(0, Math.min(1, container.scrollTop / maxScroll))
    setScrollProgress(ratio)
    return ratio
  }, [])

  const { recordScrollProgress } = useSnapshotReadingProgress({
    open,
    bookmarkId: detail?.bookmarkId || '',
    hasContent: Boolean(detail && detail.paragraphs.length > 0),
    hasSearchQuery: Boolean(findQuery.trim()),
    bodyRef,
    onRestored: syncScrollProgress
  })

  useEffect(() => {
    if (!open || !detail) return
    const frame = window.requestAnimationFrame(syncScrollProgress)
    return () => window.cancelAnimationFrame(frame)
  }, [open, detail, fontScale, findOpen, statusNotice, syncScrollProgress])

  const scrollToParagraph = useCallback((paragraphId: string | null, align: 'center' | 'start' = 'center') => {
    if (!paragraphId || !bodyRef.current) return
    const body = bodyRef.current
    const target = Array.from(body.querySelectorAll<HTMLElement>('[data-snapshot-paragraph]'))
      .find((node) => node.dataset.snapshotParagraph === paragraphId)
    if (!target) return
    if (align === 'start') {
      const bodyRect = body.getBoundingClientRect()
      const targetRect = target.getBoundingClientRect()
      const maxScroll = Math.max(0, body.scrollHeight - body.clientHeight)
      const nextTop = Math.max(0, Math.min(maxScroll, Math.round(body.scrollTop + (targetRect.top - bodyRect.top) - 12)))
      body.scrollTo({ top: nextTop, behavior: getMotionAwareScrollBehavior('smooth') })
      return
    }
    target.scrollIntoView({ behavior: getMotionAwareScrollBehavior(), block: 'center' })
  }, [])

  useEffect(() => {
    if (!open || !detail || !matchedParagraphIds.length) return
    const key = `${detail.bookmarkId}:${findQuery}:${reloadNonce}`
    if (autoScrolledKeyRef.current === key) return
    autoScrolledKeyRef.current = key
    const frame = window.requestAnimationFrame(() => scrollToParagraph(matchedParagraphIds[0]))
    return () => window.cancelAnimationFrame(frame)
  }, [open, detail, matchedParagraphIds, findQuery, reloadNonce, scrollToParagraph])

  const focusFindInput = useCallback(() => {
    window.requestAnimationFrame(() => {
      const input = findInputRef.current
      if (input?.isConnected) { input.focus({ preventScroll: true }); input.select() }
    })
  }, [])

  const closeFindBar = useCallback(() => {
    setFindOpen(false)
    setFindQuery('')
  }, [])

  const handleToggleFind = useCallback(() => {
    setFindOpen((prev) => {
      if (prev) {
        setFindQuery('')
        return false
      }
      focusFindInput()
      return true
    })
  }, [focusFindInput])

  const handleStepMatch = useCallback((delta: 1 | -1) => {
    if (!matchedParagraphIds.length) return
    const next = (safeMatchIndex + delta + matchedParagraphIds.length) % matchedParagraphIds.length
    setActiveMatchIndex(next)
    scrollToParagraph(matchedParagraphIds[next])
  }, [matchedParagraphIds, safeMatchIndex, scrollToParagraph])

  const handleToggleFontScale = useCallback(() => {
    setFontScale((prev) => {
      const next: ReaderFontScale = prev === 'normal' ? 'large' : 'normal'
      writeSavedFontScale(next)
      return next
    })
  }, [])

  const handleCopy = useCallback(async () => {
    if (!copyPayload) return
    try {
      await writeClipboardText(copyPayload)
      setCopied(true)
      showNotice({ tone: 'success', message: '已复制全文' })
    } catch (error) {
      setCopied(false)
      showNotice({ tone: 'error', message: formatSnapshotError(error, '复制失败') }, false)
    }
  }, [copyPayload, showNotice])

  const handleOpenExternal = useCallback(() => {
    if (!canOpenExternal) return
    if (typeof chrome !== 'undefined' && typeof chrome.tabs?.create === 'function') {
      void chrome.tabs.create({ url: displayUrl })
      closeTransientPopup()
      return
    }
    window.open(displayUrl, '_blank', 'noopener,noreferrer')
  }, [canOpenExternal, displayUrl])

  const handleCaptureSnapshot = useCallback(async (mode: 'auto' | 'live-tab' | 'direct-fetch' = 'auto') => {
    const preferLiveTab = mode === 'live-tab' || (mode === 'auto' && Boolean(matchingOpenTab))
    if ((!canCapture && !preferLiveTab) || capturing) return
    const generation = sessionGenerationRef.current
    setCapturing(true)
    setCaptureError('')
    setStatusNotice(null)
    try {
      const captured = await executeDialogSnapshotCapture({
        mode, matchingOpenTab, effectiveBookmarkId, displayTitle, displayUrl, onPromoteBookmark
      })
      if (sessionGenerationRef.current !== generation) return
      if (captured.promotedBookmarkId) setPromotedBookmarkId(captured.promotedBookmarkId)
      const refreshed = await loadBookmarkSnapshotDetail(captured.bookmarkId, {
        highlightQuery: findQuery, fallbackTitle: displayTitle, fallbackUrl: displayUrl
      })
      if (sessionGenerationRef.current !== generation) return
      setLoadState({ phase: 'loaded', detail: refreshed })
      setCaptureError('')
      showNotice({ tone: 'success', message: captured.capturedViaLiveTab ? '已从打开的页面直接更新正文快照' : '已更新正文快照' })
    } catch (error) {
      if (sessionGenerationRef.current !== generation) return
      const message = formatSnapshotError(error, '抓取网页正文失败，请打开原网页查看。')
      setCaptureError(message)
      if (detail?.status !== 'empty') showNotice({ tone: 'error', message }, false)
    } finally {
      if (sessionGenerationRef.current === generation) setCapturing(false)
    }
  }, [canCapture, capturing, detail, displayTitle, displayUrl, effectiveBookmarkId, findQuery, matchingOpenTab, onPromoteBookmark, showNotice])

  const clearSelectionPill = useCallback(() => {
    setSelectionPill(null)
    try { window.getSelection()?.removeAllRanges() } catch { /* Ignore collapse error */ }
  }, [])

  useEffect(() => {
    if (!open || !selectionPill || savingHighlight) return
    const handleSelectionChange = () => {
      const selection = window.getSelection()
      const article = articleRef.current
      if (!selection || selection.isCollapsed || !article || !selection.anchorNode || !selection.focusNode || !article.contains(selection.anchorNode) || !article.contains(selection.focusNode)) {
        setSelectionPill(null)
      }
    }
    document.addEventListener('selectionchange', handleSelectionChange)
    return () => document.removeEventListener('selectionchange', handleSelectionChange)
  }, [open, savingHighlight, selectionPill])

  const inspectArticleSelection = useCallback(() => {
    const article = articleRef.current
    const panel = panelRef.current
    if (!article || !panel || savingHighlight) { setSelectionPill(null); return }
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) { setSelectionPill(null); return }
    if (!selection.anchorNode || !selection.focusNode || !article.contains(selection.anchorNode) || !article.contains(selection.focusNode)) {
      setSelectionPill(null)
      return
    }
    const cleaned = selection.toString().replace(/\s+/g, ' ').trim()
    const charCount = Array.from(cleaned).length
    if (charCount < SNAPSHOT_HIGHLIGHT_MIN_CHARS || charCount > SNAPSHOT_HIGHLIGHT_MAX_CHARS) {
      setSelectionPill(null)
      return
    }
    const rangeRect = selection.getRangeAt(0).getBoundingClientRect()
    if (rangeRect.width <= 0 && rangeRect.height <= 0) { setSelectionPill(null); return }
    const panelRect = panel.getBoundingClientRect()
    const anchorCenterX = rangeRect.left - panelRect.left + rangeRect.width / 2
    const anchorTop = rangeRect.top - panelRect.top
    const anchorBottom = rangeRect.bottom - panelRect.top
    const placement = computeSelectionPillPlacement(
      panel, bodyRef.current, anchorCenterX, anchorTop, anchorBottom,
      selectionPillRef.current?.offsetWidth || 84, selectionPillRef.current?.offsetHeight || 28
    )
    setSelectionPill({
      text: cleaned, ...placement, anchorCenterX, anchorTop, anchorBottom,
      scrollTop: bodyRef.current?.scrollTop ?? 0
    })
  }, [savingHighlight])

  useLayoutEffect(() => {
    const pillEl = selectionPillRef.current
    const panel = panelRef.current
    if (!selectionPill || !pillEl || !panel || pillEl.offsetWidth <= 0 || pillEl.offsetHeight <= 0) return
    const next = computeSelectionPillPlacement(
      panel, bodyRef.current, selectionPill.anchorCenterX, selectionPill.anchorTop,
      selectionPill.anchorBottom, pillEl.offsetWidth, pillEl.offsetHeight
    )
    if (next.left !== selectionPill.left || next.top !== selectionPill.top || next.placement !== selectionPill.placement) {
      setSelectionPill((current) => (current ? { ...current, ...next } : null))
    }
  }, [selectionPill?.text, selectionPill?.anchorCenterX, selectionPill?.anchorTop, selectionPill?.anchorBottom, savingHighlight])

  const handleSaveSelectionHighlight = useCallback(async () => {
    if (!selectionPill || savingHighlight || !effectiveBookmarkId) return
    const generation = sessionGenerationRef.current
    setSavingHighlight(true)
    try {
      const result = await appendSnapshotSelectionHighlight({
        bookmarkId: effectiveBookmarkId,
        title: displayTitle,
        url: displayUrl,
        selectionText: selectionPill.text
      })
      if (sessionGenerationRef.current !== generation) return
      if (!result.ok && 'message' in result) {
        showNotice({ tone: 'error', message: result.message }, false)
        setSelectionPill(null)
        return
      }
      if ('savedHighlights' in result) {
        setLoadState((previous) => (previous.phase === 'loaded' ? { phase: 'loaded', detail: { ...previous.detail, savedHighlights: result.savedHighlights } } : previous))
      }
      clearSelectionPill()
      showNotice({ tone: 'success', message: '已存为摘录' })
    } catch (error) {
      if (sessionGenerationRef.current !== generation) return
      console.warn('[SnapshotDialog] 保存划词摘录失败。', error)
      showNotice({ tone: 'error', message: formatSnapshotError(error, '保存摘录失败，请重试。') }, false)
      setSelectionPill(null)
    } finally {
      if (sessionGenerationRef.current === generation) setSavingHighlight(false)
    }
  }, [clearSelectionPill, displayTitle, displayUrl, effectiveBookmarkId, savingHighlight, selectionPill, showNotice])

  const handlePanelKeyDownCapture = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.key !== 'Escape') return
    if (selectionPill) {
      event.preventDefault()
      event.stopPropagation()
      event.nativeEvent.stopImmediatePropagation()
      clearSelectionPill()
      return
    }
    const findFocused = Boolean(
      findOpen &&
        document.activeElement instanceof Node &&
        findBarRef.current?.contains(document.activeElement)
    )
    if (findFocused) {
      event.preventDefault()
      event.stopPropagation()
      event.nativeEvent.stopImmediatePropagation()
      closeFindBar()
      window.requestAnimationFrame(() => {
        if (findToggleBtnRef.current?.isConnected) findToggleBtnRef.current.focus({ preventScroll: true })
        else panelRef.current?.focus({ preventScroll: true })
      })
    }
  }, [clearSelectionPill, closeFindBar, findOpen, selectionPill])

  const handlePanelKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    handleSnapshotReaderKeyDown(event, {
      hasParagraphs: Boolean(detail && detail.paragraphs.length > 0),
      hasMatches: matchedParagraphIds.length > 0,
      anchors: anchorHeadings,
      primarySectionIndex,
      bodyRef,
      openFind: () => { setFindOpen(true); focusFindInput() },
      stepMatch: handleStepMatch,
      scrollToHeading: (paragraphId) => scrollToParagraph(paragraphId, 'start')
    })
  }, [anchorHeadings, detail, focusFindInput, handleStepMatch, matchedParagraphIds.length, primarySectionIndex, scrollToParagraph])

  useCardDialogTransition({
    open,
    bookmarkId: activeBookmarkId,
    panelRef,
    titleRef,
    bodyRef
  })

  const bodyParagraphSizeClass = compact
    ? (fontScale === 'large' ? 'text-[16px] leading-[1.75]' : 'text-[14px] leading-[1.7]')
    : (fontScale === 'large' ? 'text-[17px] leading-[1.8]' : 'text-[15px] leading-[1.75]')
  const headingSizeClass = compact
    ? (fontScale === 'large' ? 'text-[16px] leading-[1.45]' : 'text-[15px] leading-[1.45]')
    : (fontScale === 'large' ? 'text-[18px] leading-[1.45]' : 'text-[16px] leading-[1.45]')

  return (
    <DialogOverlay
      open={open}
      onOpenChange={(nextOpen) => onOpenChange(nextOpen)}
      modal
      keepMounted={false}
      portalContainer={portalContainer ?? undefined}
      className={cx('fixed inset-0 z-[10100] flex items-center justify-center', compact ? 'p-2' : 'p-5')}
    >
      <DialogBackdrop className="absolute inset-0 bg-ds-overlay" />
      <DialogPanel
        id="bookmark-snapshot-dialog"
        ref={panelRef}
        finalFocus={() => (suppressFinalFocusRef.current ? false : true)}
        onKeyDownCapture={handlePanelKeyDownCapture}
        onKeyDown={handlePanelKeyDown}
        className={cx(
          '@container/snapshot relative z-10 flex min-h-0 w-full flex-col overflow-hidden text-ds-text-primary outline-none',
          hasSurfaceMaterial ? 'border shadow-ds-dialog' : 'ds-modal-surface',
          compact
            ? 'h-full max-h-full min-w-0 max-w-full rounded-ds-md p-3'
            : 'max-h-[min(86dvh,800px)] max-w-[min(740px,calc(100%_-_16px))] rounded-ds-workspace ds-inset-workspace'
        )}
      >
        <DialogHeader className="relative flex min-w-0 shrink-0 items-center justify-between gap-2 border-b border-ds-border-subtle pb-3 @max-[480px]/snapshot:flex-wrap @max-[480px]/snapshot:gap-y-1.5 @max-[480px]/snapshot:pb-2">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="inline-flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-ds-xs bg-ds-surface-2" aria-hidden="true">
              {showFavicon ? (
                <img src={faviconSrc} alt="" width={16} height={16} className="block size-4 rounded-ds-xs object-contain" onError={() => setFailedFaviconSrc(faviconSrc)} />
              ) : (
                <Icon name="FileText" size={13} className="text-ds-text-muted" aria-hidden="true" />
              )}
            </span>
            <div className="grid min-w-0 flex-1 gap-0.5">
              <DialogTitle ref={titleRef} as="h2" title={displayTitle} className="m-0 min-w-0 truncate text-sm font-semibold leading-snug text-ds-text-primary">
                {displayTitle}
              </DialogTitle>
              <span
                data-snapshot-meta="true"
                className="min-h-4 min-w-0 truncate text-[11px] tabular-nums leading-4 text-ds-text-muted"
                title={subtitleParts.length > 0 ? subtitleParts.join(' · ') : undefined}
              >
                {subtitleParts.join(' · ')}
              </span>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-0.5 @max-[480px]/snapshot:contents">
            <div data-snapshot-header-actions="true" className="flex shrink-0 items-center gap-0.5 @max-[480px]/snapshot:order-2 @max-[480px]/snapshot:basis-full @max-[480px]/snapshot:justify-start">
              {detail && detail.paragraphs.length > 0 ? (
                <Tooltip content="页内查找（Ctrl+F）" side="bottom">
                  <Button ref={findToggleBtnRef} id="snapshot-reader-find-toggle" type="button" size="icon-sm" variant="ghost" aria-label="页内查找" aria-pressed={findOpen} onClick={handleToggleFind}>
                    <Icon name="Search" size={14} aria-hidden="true" />
                  </Button>
                </Tooltip>
              ) : null}
              <Tooltip content={fontScale === 'large' ? '恢复标准字号（15px）' : '切换大字号（17px）'} side="bottom">
                <Button id="snapshot-reader-font-toggle" type="button" size="icon-sm" variant="ghost" aria-label="切换阅读字号" aria-pressed={fontScale === 'large'} onClick={handleToggleFontScale} className="text-xs font-semibold tracking-tight">
                  Aa
                </Button>
              </Tooltip>
              <Tooltip content={matchingOpenTab ? '从已打开页面直接抓取最新正文（支持登录/动态页）' : '抓取最新网页正文'} side="bottom">
                <Button id="snapshot-reader-refresh" type="button" size="icon-sm" variant="ghost" disabled={!canCapture || capturing} aria-label={matchingOpenTab ? '从已打开页面抓取正文' : '抓取更新正文'} onClick={() => void handleCaptureSnapshot(matchingOpenTab ? 'live-tab' : 'direct-fetch')}>
                  <Icon name={capturing ? 'LoaderCircle' : matchingOpenTab ? 'Monitor' : 'RefreshCw'} size={14} className={capturing ? 'animate-spin motion-reduce:animate-none' : undefined} aria-hidden="true" />
                </Button>
              </Tooltip>
              <Tooltip content="复制全文" side="bottom">
                <Button type="button" size="icon-sm" variant="ghost" disabled={!copyPayload} aria-label="复制快照全文" onClick={() => void handleCopy()}>
                  <Icon name={copied ? 'Check' : 'Copy'} size={14} aria-hidden="true" />
                </Button>
              </Tooltip>
              <Tooltip content="打开原网页" side="bottom">
                <Button type="button" size="icon-sm" variant="ghost" disabled={!canOpenExternal} aria-label="打开原网页" onClick={handleOpenExternal}>
                  <Icon name="ExternalLink" size={14} aria-hidden="true" />
                </Button>
              </Tooltip>
            </div>
            <CloseButton
              label="关闭本地快照"
              variant="ghost"
              size="icon-sm"
              iconSize={15}
              onClick={() => onOpenChange(false)}
              className="@max-[480px]/snapshot:order-1 @max-[480px]/snapshot:shrink-0"
            />
          </div>

          <div className="pointer-events-none absolute inset-x-0 bottom-[-1px] h-[2px] overflow-hidden" aria-hidden="true">
            <div data-snapshot-progress-bar="true" className="h-full w-full origin-left bg-ds-accent-line will-change-transform" style={{ transform: `scaleX(${scrollProgress})` }} />
          </div>
        </DialogHeader>

        {findOpen && detail && detail.paragraphs.length > 0 ? (
          <div ref={findBarRef} data-snapshot-find-bar="true" className="flex shrink-0 items-center gap-1.5 border-b border-ds-border-subtle py-2">
            <Icon name="Search" size={13} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
            <input
              ref={findInputRef}
              id="snapshot-reader-find-input"
              type="text"
              value={findQuery}
              placeholder="在正文中查找…"
              aria-label="在快照正文中查找"
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => setFindQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.key !== 'Enter') return
                event.preventDefault()
                handleStepMatch(event.shiftKey ? -1 : 1)
              }}
              className="h-7 min-w-0 flex-1 rounded-ds-sm border border-ds-border-subtle bg-ds-surface-2 px-2 text-xs text-ds-text-primary placeholder:text-ds-text-muted outline-none focus:border-ds-accent"
            />
            <span data-snapshot-match-counter="true" className="min-w-[34px] shrink-0 text-right text-xs tabular-nums text-ds-text-secondary">
              {matchedParagraphIds.length > 0 ? (
                <>
                  <RollingNumber text={safeMatchIndex + 1} />/<RollingNumber text={matchedParagraphIds.length} />
                </>
              ) : findQuery.trim() ? '0/0' : ''}
            </span>
            <Tooltip content="上一处（Shift+Enter）" side="bottom">
              <Button id="snapshot-reader-match-prev" type="button" size="icon-sm" variant="ghost" disabled={matchedParagraphIds.length === 0} aria-label="上一处匹配" onClick={() => handleStepMatch(-1)}>
                <Icon name="ArrowUp" size={13} aria-hidden="true" />
              </Button>
            </Tooltip>
            <Tooltip content="下一处（Enter）" side="bottom">
              <Button id="snapshot-reader-match-next" type="button" size="icon-sm" variant="ghost" disabled={matchedParagraphIds.length === 0} aria-label="下一处匹配" onClick={() => handleStepMatch(1)}>
                <Icon name="ArrowDown" size={13} aria-hidden="true" />
              </Button>
            </Tooltip>
            <Tooltip content="关闭查找（Esc）" side="bottom">
              <Button id="snapshot-reader-find-close" type="button" size="icon-sm" variant="ghost" aria-label="关闭页内查找" onClick={closeFindBar}>
                <Icon name="X" size={13} aria-hidden="true" />
              </Button>
            </Tooltip>
          </div>
        ) : null}

        {/* The rail only has content once the snapshot paragraphs load. It stays mounted
            in every state and renders same-size filler pills, so its row height is
            identical from the first frame and late chrome cannot push the article. */}
        <SnapshotHeadingNav
          anchors={anchorHeadings}
          compact={compact}
          visibleIndexSet={visibleSectionIndexSet}
          primaryIndex={primarySectionIndex}
          navRef={tocNavRef}
          onSelectAnchor={(paragraphId) => scrollToParagraph(paragraphId, 'start')}
          placeholder={loadState.phase === 'loading' ? 'skeleton' : 'invisible'}
        />

        <div className="relative flex min-h-0 flex-1 flex-col">
          {statusNotice ? (
            <div className="pointer-events-none absolute inset-x-2.5 top-2 z-20 flex justify-center">
              <div
                role={statusNotice.tone === 'error' ? 'alert' : 'status'}
                aria-live="polite"
                data-snapshot-status-notice={statusNotice.tone}
                className={cx(
                  'pointer-events-auto flex max-w-full items-center justify-between gap-2 rounded-ds-sm border bg-[var(--newtab-panel-bg-raised,var(--ds-surface-2))] px-3 py-1.5 text-xs shadow-ds-popover',
                  statusNotice.tone === 'error'
                    ? 'border-ds-danger/40 text-ds-danger-text'
                    : 'border-ds-border text-ds-success-text'
                )}
              >
                <span className="min-w-0 flex-1 leading-snug [overflow-wrap:anywhere]">{statusNotice.message}</span>
                {statusNotice.tone === 'error' && canOpenExternal ? (
                  <Button type="button" size="sm" variant="ghost" onClick={handleOpenExternal} className="h-6 shrink-0 px-2 text-xs">
                    打开原网页
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}

        <DialogBody
          ref={bodyRef}
          data-snapshot-scroll-body="true"
          onScroll={() => {
            const ratio = syncScrollProgress()
            recordScrollProgress(ratio)
            if (selectionPill && Math.abs((bodyRef.current?.scrollTop ?? 0) - selectionPill.scrollTop) > 1) setSelectionPill(null)
          }}
          style={compact ? { flex: '1 1 0%' } : undefined}
          className={cx('ds-scrollbar flex min-h-0 flex-col overflow-y-auto overscroll-contain', compact ? 'px-2.5 py-3' : 'px-3 py-4')}
        >
            {loadState.phase === 'loading' ? (
              <SkeletonList
                variant="article"
                rows={4}
                label="正在读取本地快照…"
                className="min-h-[220px] py-2"
              />
            ) : loadState.phase === 'error' ? (
              <div className="flex min-h-[180px] items-center justify-center">
                <ErrorState
                  size={compact ? 'compact' : 'default'}
                  title="读取本地快照失败"
                  detail={loadState.message}
                  actions={
                    <Button type="button" size="sm" variant="secondary" onClick={() => setReloadNonce((count) => count + 1)}>
                      <Icon name="RefreshCw" size={14} aria-hidden="true" />
                      <span>重试</span>
                    </Button>
                  }
                />
              </div>
            ) : detail?.status === 'empty' ? (
              <div className="mx-auto flex min-h-[200px] w-full max-w-[440px] min-w-0 flex-col items-center justify-center gap-3 text-center">
                {captureError ? (
                  <ErrorState
                    size={compact ? 'compact' : 'default'}
                    title="抓取网页正文失败"
                    detail={captureError}
                    actions={
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        {canCapture ? <CaptureActionButton capturing={capturing} label="重试抓取" busyLabel="正在抓取正文…" onClick={() => void handleCaptureSnapshot()} /> : null}
                        {canOpenExternal ? (
                          <Button type="button" size="sm" variant="secondary" onClick={handleOpenExternal}>
                            <Icon name="ExternalLink" size={13} aria-hidden="true" />
                            <span>打开原网页</span>
                          </Button>
                        ) : null}
                      </div>
                    }
                  />
                ) : (
                  <div role="status" className="flex flex-col items-center gap-3 text-xs text-ds-text-secondary">
                    <Icon name="FileText" size={20} className="text-ds-text-muted" aria-hidden="true" />
                    <span>
                      {matchingOpenTab
                        ? '检测到该网页正在浏览器中打开，可直接提取当前可见正文（支持登录页和动态渲染页）'
                        : !isPublicSnapshotUrl && displayUrl
                          ? (fetchDecision?.warning || '仅支持公开的 http/https 网页抓取本地快照；若需抓取登录页，请先打开该网页。')
                          : needsPromoteBeforeCapture
                            ? '该条目尚未转存书签，可一键转存并抓取本地快照'
                            : '该书签尚无本地快照'}
                    </span>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {canCapture ? (
                        <CaptureActionButton
                          capturing={capturing}
                          icon={matchingOpenTab ? 'Monitor' : 'RefreshCw'}
                          label={
                            matchingOpenTab
                              ? (needsPromoteBeforeCapture ? '转存并从当前页抓取' : '从已打开页面抓取')
                              : (needsPromoteBeforeCapture ? '转存书签并抓取快照' : '立即抓取正文')
                          }
                          busyLabel={
                            matchingOpenTab
                              ? '正在读取页面正文…'
                              : (needsPromoteBeforeCapture ? '正在转存并抓取…' : '正在抓取正文…')
                          }
                          onClick={() => void handleCaptureSnapshot(matchingOpenTab ? 'live-tab' : 'direct-fetch')}
                        />
                      ) : null}
                      {canOpenExternal ? (
                        <Button type="button" size="sm" variant="secondary" onClick={handleOpenExternal}>
                          <Icon name="ExternalLink" size={13} aria-hidden="true" />
                          <span>打开原网页</span>
                        </Button>
                      ) : null}
                    </div>
                  </div>
                )}
              </div>
            ) : detail ? (
              <div className={cx('flex min-w-0 flex-col gap-4', compact ? 'w-full' : 'mx-auto w-full max-w-[640px]')}>
                {detail.status === 'summary-only' ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-ds-sm bg-ds-surface-2/70 px-3 py-2">
                    <span className="text-xs font-medium text-ds-warning-text">仅保存摘要（未启用完整正文）</span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {canCapture ? <CaptureActionButton capturing={capturing} label="立即抓取正文" busyLabel="抓取中…" onClick={() => void handleCaptureSnapshot()} /> : null}
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          suppressFinalFocusRef.current = true
                          if (onOpenAiSettings) { onOpenAiSettings(); return }
                          openSnapshotAiSettings()
                          onOpenChange(false)
                        }}
                      >
                        <Icon name="Settings" size={13} aria-hidden="true" />
                        <span>开启完整正文</span>
                      </Button>
                    </div>
                  </div>
                ) : null}

                <article
                  ref={articleRef}
                  onMouseUp={inspectArticleSelection}
                  onKeyUp={inspectArticleSelection}
                  data-snapshot-font-scale={fontScale}
                  className="curator-reading-prose flex min-w-0 flex-col gap-4 select-text"
                >
                  {detail.paragraphs.map((paragraph) => {
                    const isMatched = matchedParagraphSet.has(paragraph.id)
                    const isActiveMatch = activeMatchedParagraphId === paragraph.id
                    const hasHighlights = savedHighlights.length > 0 || effectiveHighlightTerms.length > 0
                    const matchedHeadingLabel = paragraph.headingIndex !== null
                      ? (detail.headings[paragraph.headingIndex]?.label || '')
                      : ''
                    const splitHeading = splitLeadingHeadingFromParagraph(paragraph.text, matchedHeadingLabel)
                    if (splitHeading) {
                      return (
                        <div
                          key={paragraph.id}
                          data-snapshot-paragraph={paragraph.id}
                          data-snapshot-matched={isMatched ? 'true' : undefined}
                          data-snapshot-active-match={isActiveMatch ? 'true' : undefined}
                          className={cx(
                            'flex min-w-0 flex-col gap-1.5 transition-colors duration-ds-fast',
                            isActiveMatch && '-mx-2 rounded-ds-sm bg-ds-accent-soft px-2 py-1'
                          )}
                        >
                          <h3 className={cx('m-0 pt-1 font-semibold tracking-[-0.01em] text-ds-text-primary [overflow-wrap:anywhere]', headingSizeClass)}>
                            {hasHighlights ? (
                              <SnapshotParagraphContent text={splitHeading.heading} savedHighlights={savedHighlights} searchTerms={effectiveHighlightTerms} />
                            ) : (
                              splitHeading.heading
                            )}
                          </h3>
                          {splitHeading.body ? (
                            <p className={cx('m-0 font-normal text-ds-text-primary [overflow-wrap:anywhere]', bodyParagraphSizeClass)}>
                              {hasHighlights ? (
                                <SnapshotParagraphContent text={splitHeading.body} savedHighlights={savedHighlights} searchTerms={effectiveHighlightTerms} />
                              ) : (
                                splitHeading.body
                              )}
                            </p>
                          ) : null}
                        </div>
                      )
                    }
                    return (
                      <p
                        key={paragraph.id}
                        data-snapshot-paragraph={paragraph.id}
                        data-snapshot-matched={isMatched ? 'true' : undefined}
                        data-snapshot-active-match={isActiveMatch ? 'true' : undefined}
                        className={cx(
                          'm-0 font-normal text-ds-text-primary transition-colors duration-ds-fast [overflow-wrap:anywhere]',
                          bodyParagraphSizeClass,
                          isActiveMatch && '-mx-2 rounded-ds-sm bg-ds-accent-soft px-2 py-1'
                        )}
                      >
                        {hasHighlights ? (
                          <SnapshotParagraphContent text={paragraph.text} savedHighlights={savedHighlights} searchTerms={effectiveHighlightTerms} />
                        ) : (
                          paragraph.text
                        )}
                      </p>
                    )
                  })}
                </article>
              </div>
            ) : null}
        </DialogBody>
        </div>

        {selectionPill ? (
          <button
            ref={selectionPillRef}
            id="snapshot-selection-highlight-pill"
            data-placement={selectionPill.placement}
            type="button"
            disabled={savingHighlight}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void handleSaveSelectionHighlight()}
            style={{
              top: selectionPill.top,
              left: selectionPill.left,
              transformOrigin: selectionPill.placement === 'top' ? 'center bottom' : 'center top',
              '--snapshot-pill-enter-y': selectionPill.placement === 'top' ? '4px' : '-4px'
            } as CSSProperties}
            className="curator-snapshot-pill absolute z-20 inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border border-ds-border bg-[var(--newtab-panel-bg-raised,var(--ds-surface-2))] px-2.5 text-xs font-medium leading-none text-ds-text-primary shadow-ds-popover outline-none transition-colors duration-ds-fast hover:border-ds-accent-line hover:bg-ds-surface-3 focus-visible:shadow-ds-focus disabled:opacity-60"
          >
            <Icon name={savingHighlight ? 'LoaderCircle' : 'StickyNote'} size={13} className={savingHighlight ? 'animate-spin motion-reduce:animate-none' : undefined} aria-hidden="true" />
            <StableLabel text={savingHighlight ? '保存中' : '摘录'} reserve={['保存中', '摘录']} />
          </button>
        ) : null}
      </DialogPanel>
    </DialogOverlay>
  )
}
