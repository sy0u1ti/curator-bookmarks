import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { writeClipboardText } from '../../shared/clipboard'
import {
  buildQrSvgMarkup,
  buildQrSvgPathData,
  encodeQrMatrix,
  isShareableQrUrl
} from '../../shared/qr-code'
import { Button } from '../base/Button'
import { CloseButton } from '../base/CloseButton'
import {
  DialogBackdrop,
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPanel,
  DialogTitle
} from '../base/Dialog'
import { StableLabel } from '../base/StatusMessage'
import { useHasSurfaceMaterial } from '../base/SurfaceMaterial'
import { cx } from '../base/utils'
import { Icon } from '../icons/Icon'
import { TextSwap } from '../motion/TextSwap'
import { useCardDialogTransition } from '../motion/useCardDialogTransition'

export interface BookmarkQrDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  bookmarkId?: string
  sourceElement?: HTMLElement | null
  title: string
  url: string
  compact?: boolean
  portalContainer?: HTMLElement | null
  onMountedChange?: (mounted: boolean) => void
}

interface FeedbackState {
  kind: 'copied' | 'copy-error' | 'manual-ready' | 'selected' | 'downloaded' | 'download-error'
  message: string
}

const QR_QUIET_ZONE = 4
const FEEDBACK_RESET_DELAY_MS = 1800
const QR_DARK_FILL = '#111111'
const QR_LIGHT_FILL = '#ffffff'
const UNSUPPORTED_URL_MESSAGE = '仅支持 http:// 或 https:// 链接生成二维码。'

function hasFullAddressSelection(field: HTMLInputElement): boolean {
  return field.ownerDocument.activeElement === field && field.selectionStart === 0 && field.selectionEnd === field.value.length
}

function extractHostLabel(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    return parsed.hostname || rawUrl
  } catch {
    return rawUrl
  }
}

function sanitizeFilenameSegment(rawValue: string): string {
  return rawValue
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 48)
}

function buildQrDownloadFilename(title: string, url: string): string {
  const trimmedTitle = title.trim()
  const trimmedUrl = url.trim()
  const hostLabel = extractHostLabel(trimmedUrl)
  const primaryCandidate = trimmedTitle && trimmedTitle !== trimmedUrl ? trimmedTitle : hostLabel
  const sanitized = sanitizeFilenameSegment(primaryCandidate) || sanitizeFilenameSegment(hostLabel)
  return `${sanitized || 'bookmark'}-qr.svg`
}

export function BookmarkQrDialog({
  open,
  onOpenChange,
  bookmarkId = '',
  sourceElement = null,
  title,
  url,
  compact = false,
  portalContainer,
  onMountedChange
}: BookmarkQrDialogProps) {
  const panelRef = useRef<HTMLDivElement | null>(null)
  const titleRef = useRef<HTMLHeadingElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const retainedContentRef = useRef({ bookmarkId, title, url })
  if (open) {
    retainedContentRef.current = { bookmarkId, title, url }
  }
  const activeBookmarkId = open ? bookmarkId : retainedContentRef.current.bookmarkId
  const displayTitle = open ? title : retainedContentRef.current.title
  const displayUrl = open ? url : retainedContentRef.current.url
  const normalizedUrl = displayUrl.trim()
  const resolvedTitle = displayTitle.trim() || extractHostLabel(normalizedUrl)

  const hasSurfaceMaterial = useHasSurfaceMaterial()
  const [feedback, setFeedback] = useState<FeedbackState | null>(null)
  const copied = feedback?.kind === 'copied'
  const feedbackError = feedback?.kind === 'copy-error' || feedback?.kind === 'download-error'
  const addressRef = useRef<HTMLInputElement>(null)
  const actionRef = useRef<AbortController | null>(null)
  const feedbackTimerRef = useRef<number | null>(null)

  const invalidateAction = useCallback(() => {
    actionRef.current?.abort()
    actionRef.current = null
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current)
      feedbackTimerRef.current = null
    }
  }, [])

  const beginAction = () => {
    invalidateAction()
    setFeedback(null)
    const action = new AbortController()
    actionRef.current = action
    return action.signal
  }

  const report = (signal: AbortSignal, next: FeedbackState) => {
    if (signal.aborted) return
    setFeedback(next)
    if (next.kind === 'copied' || next.kind === 'downloaded' || next.kind === 'download-error') {
      feedbackTimerRef.current = window.setTimeout(() => {
        if (signal.aborted) return
        feedbackTimerRef.current = null
        setFeedback(null)
      }, FEEDBACK_RESET_DELAY_MS)
    }
  }

  useLayoutEffect(() => {
    setFeedback(null)
    return invalidateAction
  }, [open, normalizedUrl, invalidateAction])

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      invalidateAction()
      setFeedback(null)
    }
    onOpenChange(nextOpen)
  }

  useEffect(() => {
    if (!open) {
      return
    }
    onMountedChange?.(true)
    return () => {
      onMountedChange?.(false)
    }
  }, [open, onMountedChange])

  const qrState = useMemo(() => {
    if (!normalizedUrl || !isShareableQrUrl(normalizedUrl)) {
      return { kind: 'unsupported' as const }
    }
    const encoded = encodeQrMatrix(normalizedUrl)
    if (encoded.ok === false) {
      return { kind: 'error' as const, error: encoded.error }
    }
    const viewBoxSize = encoded.size + QR_QUIET_ZONE * 2
    const pathData = buildQrSvgPathData(encoded.size, encoded.modules, QR_QUIET_ZONE)
    return {
      kind: 'ready' as const,
      viewBoxSize,
      pathData
    }
  }, [normalizedUrl])

  const handleCopyUrl = async () => {
    if (!open || !normalizedUrl) return
    const signal = beginAction()
    try {
      await writeClipboardText(normalizedUrl, signal)
      report(signal, { kind: 'copied', message: '已复制链接' })
    } catch (error) {
      if (signal.aborted) return
      console.warn('二维码链接自动复制失败。', error)
      report(signal, { kind: 'copy-error', message: '未能自动复制' })
    }
  }

  const handleManualCopy = () => {
    const field = addressRef.current
    if (!open || !field) return
    const signal = beginAction()
    field.focus({ preventScroll: true })
    field.select()
    if (!hasFullAddressSelection(field)) {
      report(signal, { kind: 'copy-error', message: '未能全选链接' })
      return
    }
    const offerManualCopy = () => {
      if (signal.aborted) return
      invalidateAction()
      setFeedback({ kind: 'manual-ready', message: '' })
    }
    field.addEventListener('blur', offerManualCopy, { signal })
    field.ownerDocument.addEventListener('selectionchange', () => {
      if (!hasFullAddressSelection(field)) offerManualCopy()
    }, { capture: true, signal })
    report(signal, { kind: 'selected', message: '已全选，可按 Ctrl+C 或 ⌘C 复制' })
  }

  const handleDownloadSvg = () => {
    if (!open || !normalizedUrl || !isShareableQrUrl(normalizedUrl)) {
      return
    }
    const signal = beginAction()
    const markupResult = buildQrSvgMarkup(normalizedUrl, {
      quietZone: QR_QUIET_ZONE,
      darkColor: QR_DARK_FILL,
      lightColor: QR_LIGHT_FILL
    })
    if (markupResult.ok === false) {
      report(signal, { kind: 'download-error', message: markupResult.error })
      return
    }
    const blob = new Blob([markupResult.svg], { type: 'image/svg+xml;charset=utf-8' })
    const objectUrl = URL.createObjectURL(blob)
    try {
      const downloadLink = document.createElement('a')
      downloadLink.href = objectUrl
      downloadLink.download = buildQrDownloadFilename(displayTitle, normalizedUrl)
      downloadLink.rel = 'noopener'
      downloadLink.click()
      report(signal, { kind: 'downloaded', message: '已下载 SVG' })
    } catch {
      report(signal, { kind: 'download-error', message: '下载 SVG 失败' })
    } finally {
      URL.revokeObjectURL(objectUrl)
    }
  }

  useCardDialogTransition({
    open,
    bookmarkId: activeBookmarkId,
    sourceElement,
    panelRef,
    titleRef,
    bodyRef
  })

  const resolvedPortalContainer =
    portalContainer ??
    (compact && typeof document !== 'undefined'
      ? document.getElementById('popup-root') ?? undefined
      : undefined)

  return (
    <DialogOverlay
      open={open}
      onOpenChange={handleOpenChange}
      modal
      keepMounted={false}
      portalContainer={resolvedPortalContainer}
      className="fixed inset-0 z-[10100] flex items-center justify-center"
    >
      <DialogBackdrop className="absolute inset-0 bg-ds-overlay" />
      <DialogPanel
        id="bookmark-qr-dialog"
        ref={panelRef}
        className={cx(
          'relative z-10 flex max-h-[calc(100%_-_24px)] w-full flex-col overflow-hidden rounded-ds-modal ds-inset-card text-ds-text-primary outline-none',
          hasSurfaceMaterial ? 'border shadow-ds-dialog' : 'ds-modal-surface',
          compact
            ? 'max-w-[min(320px,calc(100%_-_24px))]'
            : 'max-w-[min(352px,calc(100%_-_24px))]'
        )}
      >
        <DialogHeader className="flex shrink-0 items-center justify-between gap-2 pb-3">
          <DialogTitle
            ref={titleRef}
            as="h2"
            className="m-0 min-w-0 truncate text-base font-semibold leading-snug text-ds-text-primary"
          >
            手机扫码打开
          </DialogTitle>
          <CloseButton
            label="关闭二维码弹窗"
            variant="ghost"
            size="icon-sm"
            iconSize={16}
            onClick={() => handleOpenChange(false)}
          />
        </DialogHeader>

        <DialogBody ref={bodyRef} className="ds-scrollbar flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain py-1">
          {qrState.kind === 'ready' ? (
            <div
              className={cx(
                'mx-auto my-2 shrink-0 overflow-hidden rounded-ds-sm',
                compact ? 'size-[192px] @max-[320px]/popup:size-[164px]' : 'size-[216px]'
              )}
            >
              <svg
                viewBox={`0 0 ${qrState.viewBoxSize} ${qrState.viewBoxSize}`}
                shapeRendering="crispEdges"
                role="img"
                aria-label={resolvedTitle ? `${resolvedTitle} 的二维码` : '书签二维码'}
                className="block size-full"
              >
                <rect width={qrState.viewBoxSize} height={qrState.viewBoxSize} fill={QR_LIGHT_FILL} />
                <path d={qrState.pathData} fill={QR_DARK_FILL} />
              </svg>
            </div>
          ) : qrState.kind === 'error' ? (
            <div
              role="alert"
              className="rounded-ds-sm border border-ds-danger/35 bg-ds-danger-soft px-3.5 py-3 text-xs leading-relaxed text-ds-danger-text"
            >
              {qrState.error}
            </div>
          ) : (
            <div
              role="status"
              className="rounded-ds-sm border border-ds-border-subtle bg-ds-surface-1 px-3.5 py-4 text-center text-xs leading-relaxed text-ds-text-secondary"
            >
              {UNSUPPORTED_URL_MESSAGE}
            </div>
          )}

          {resolvedTitle || normalizedUrl ? (
            <div className="min-w-0 space-y-1 text-center">
              {resolvedTitle ? (
                <p
                  className="m-0 truncate text-sm font-medium text-ds-text-primary"
                  title={resolvedTitle}
                >
                  {resolvedTitle}
                </p>
              ) : null}
              {normalizedUrl ? (
                <input
                  ref={addressRef}
                  type="text"
                  readOnly
                  aria-label="完整链接"
                  value={normalizedUrl}
                  title={normalizedUrl}
                  className="m-0 block h-4 w-full min-w-0 select-text truncate rounded-ds-xs border-0 bg-transparent px-1 py-0 text-center text-xs leading-4 text-ds-text-muted focus:text-ds-text-primary focus:outline-2 focus:-outline-offset-2 focus:outline-[var(--ds-accent)]"
                />
              ) : null}
            </div>
          ) : null}
        </DialogBody>

        <DialogFooter className="mt-3.5 flex shrink-0 flex-col gap-2">
          {qrState.kind === 'ready' ? (
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="flex-1"
                onClick={() => void handleCopyUrl()}
              >
                <Icon name={copied ? 'Check' : 'Copy'} size={14} aria-hidden="true" className="shrink-0" />
                <StableLabel text={copied ? '已复制' : '复制链接'} reserve={['已复制', '复制链接']} />
              </Button>
              <Button
                type="button"
                size="sm"
                variant="primary"
                className="flex-1"
                onClick={handleDownloadSvg}
              >
                <Icon name="Download" size={14} aria-hidden="true" className="shrink-0" />
                <span>下载 SVG</span>
              </Button>
            </div>
          ) : normalizedUrl ? (
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant={qrState.kind === 'error' ? 'primary' : 'secondary'}
                className="w-full"
                onClick={() => void handleCopyUrl()}
              >
                <Icon name={copied ? 'Check' : 'Copy'} size={14} aria-hidden="true" className="shrink-0" />
                <StableLabel text={copied ? '已复制' : '复制链接'} reserve={['已复制', '复制链接']} />
              </Button>
            </div>
          ) : null}

          <div
            role={feedbackError ? 'alert' : 'status'}
            aria-live="polite"
            className={cx(
              'flex h-[18px] min-w-0 items-center justify-center gap-1 text-center text-xs leading-[18px] transition-colors duration-ds-fast ease-ds-standard motion-reduce:transition-none',
              feedbackError
                ? 'text-ds-danger-text'
                : copied || feedback?.kind === 'downloaded'
                  ? 'text-ds-success-text'
                  : 'text-ds-text-muted'
            )}
          >
            {feedback?.message ? (
              <span className="min-w-0 truncate">
                <TextSwap animate text={feedback.message} className="t-text-swap--center" />
              </span>
            ) : null}
            {feedback?.kind === 'copy-error' || feedback?.kind === 'manual-ready' ? (
              <button
                type="button"
                onClick={handleManualCopy}
                className="relative h-full shrink-0 cursor-pointer rounded-ds-xs font-medium text-ds-text-primary underline underline-offset-2 after:absolute after:-inset-y-1 after:inset-x-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ds-accent)]"
              >手动复制</button>
            ) : null}
          </div>
        </DialogFooter>
      </DialogPanel>
    </DialogOverlay>
  )
}
