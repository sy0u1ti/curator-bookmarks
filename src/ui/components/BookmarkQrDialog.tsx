import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
import { useHasSurfaceMaterial } from '../base/SurfaceMaterial'
import { cx } from '../base/utils'
import { Icon } from '../icons/Icon'

export interface BookmarkQrDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  url: string
  compact?: boolean
  portalContainer?: HTMLElement | null
  onMountedChange?: (mounted: boolean) => void
}

interface FeedbackState {
  tone: 'success' | 'error'
  message: string
}

const QR_QUIET_ZONE = 4
const FEEDBACK_RESET_DELAY_MS = 1800
const QR_DARK_FILL = '#111111'
const QR_LIGHT_FILL = '#ffffff'
const UNSUPPORTED_URL_MESSAGE = '仅支持 http:// 或 https:// 链接生成二维码。'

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
  title,
  url,
  compact = false,
  portalContainer,
  onMountedChange
}: BookmarkQrDialogProps) {
  const retainedContentRef = useRef({ title, url })
  if (open) {
    retainedContentRef.current = { title, url }
  }
  const displayTitle = open ? title : retainedContentRef.current.title
  const displayUrl = open ? url : retainedContentRef.current.url
  const normalizedUrl = displayUrl.trim()
  const resolvedTitle = displayTitle.trim() || extractHostLabel(normalizedUrl)

  const hasSurfaceMaterial = useHasSurfaceMaterial()
  const [copied, setCopied] = useState(false)
  const [feedback, setFeedback] = useState<FeedbackState | null>(null)
  const feedbackTimerRef = useRef<number | null>(null)

  const clearFeedbackTimer = useCallback(() => {
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current)
      feedbackTimerRef.current = null
    }
  }, [])

  const scheduleFeedbackReset = useCallback(() => {
    clearFeedbackTimer()
    feedbackTimerRef.current = window.setTimeout(() => {
      feedbackTimerRef.current = null
      setCopied(false)
      setFeedback(null)
    }, FEEDBACK_RESET_DELAY_MS)
  }, [clearFeedbackTimer])

  useEffect(() => {
    if (!open) {
      clearFeedbackTimer()
      setCopied(false)
      setFeedback(null)
    }
  }, [open, clearFeedbackTimer])

  useEffect(() => {
    if (!open) {
      return
    }
    onMountedChange?.(true)
    return () => {
      onMountedChange?.(false)
    }
  }, [open, onMountedChange])

  useEffect(() => {
    clearFeedbackTimer()
    setCopied(false)
    setFeedback(null)
    return clearFeedbackTimer
  }, [normalizedUrl, clearFeedbackTimer])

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

  const handleCopyUrl = useCallback(async () => {
    if (!normalizedUrl) {
      return
    }
    try {
      await navigator.clipboard.writeText(normalizedUrl)
      setCopied(true)
      setFeedback({ tone: 'success', message: '已复制链接' })
      scheduleFeedbackReset()
    } catch {
      setCopied(false)
      setFeedback({ tone: 'error', message: '复制失败，请手动复制链接' })
      scheduleFeedbackReset()
    }
  }, [normalizedUrl, scheduleFeedbackReset])

  const handleDownloadSvg = useCallback(() => {
    if (!normalizedUrl || !isShareableQrUrl(normalizedUrl)) {
      return
    }
    const markupResult = buildQrSvgMarkup(normalizedUrl, {
      quietZone: QR_QUIET_ZONE,
      darkColor: QR_DARK_FILL,
      lightColor: QR_LIGHT_FILL
    })
    if (markupResult.ok === false) {
      setFeedback({ tone: 'error', message: markupResult.error })
      scheduleFeedbackReset()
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
      setFeedback({ tone: 'success', message: '已下载 SVG' })
      scheduleFeedbackReset()
    } catch {
      setFeedback({ tone: 'error', message: '下载 SVG 失败' })
      scheduleFeedbackReset()
    } finally {
      URL.revokeObjectURL(objectUrl)
    }
  }, [displayTitle, normalizedUrl, scheduleFeedbackReset])

  const resolvedPortalContainer =
    portalContainer ??
    (compact && typeof document !== 'undefined'
      ? document.getElementById('popup-root') ?? undefined
      : undefined)

  return (
    <DialogOverlay
      open={open}
      onOpenChange={(nextOpen) => onOpenChange(nextOpen)}
      modal
      keepMounted={false}
      portalContainer={resolvedPortalContainer}
      className="fixed inset-0 z-[10100] flex items-center justify-center"
    >
      <DialogBackdrop className={cx('absolute inset-0', hasSurfaceMaterial ? 'bg-black/45' : 'bg-ds-overlay')} />
      <DialogPanel
        id="bookmark-qr-dialog"
        className={cx(
          'relative z-10 flex max-h-[calc(100%_-_24px)] w-full flex-col overflow-hidden border ds-inset-card text-ds-text-primary shadow-ds-dialog outline-none',
          hasSurfaceMaterial ? 'rounded-ds-dialog' : 'rounded-ds-card border-ds-border bg-ds-surface-2',
          compact
            ? 'max-w-[min(320px,calc(100%_-_24px))]'
            : 'max-w-[min(352px,calc(100%_-_24px))]'
        )}
      >
        <DialogHeader className="flex shrink-0 items-center justify-between gap-2 pb-3">
          <DialogTitle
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
            onClick={() => onOpenChange(false)}
          />
        </DialogHeader>

        <DialogBody className="ds-scrollbar flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain py-1">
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
                <p
                  className="m-0 truncate text-xs leading-4 text-ds-text-muted"
                  title={normalizedUrl}
                >
                  {normalizedUrl}
                </p>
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
                <span>{copied ? '已复制' : '复制链接'}</span>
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
                <span>{copied ? '已复制' : '复制链接'}</span>
              </Button>
            </div>
          ) : null}

          <p
            role={feedback?.tone === 'error' ? 'alert' : 'status'}
            aria-live="polite"
            className={cx(
              'm-0 min-h-[18px] truncate text-center text-xs leading-[18px]',
              feedback?.tone === 'error'
                ? 'text-ds-danger-text'
                : feedback?.tone === 'success'
                  ? 'text-ds-success-text'
                  : 'text-ds-text-muted'
            )}
          >
            {feedback?.message ?? ''}
          </p>
        </DialogFooter>
      </DialogPanel>
    </DialogOverlay>
  )
}
