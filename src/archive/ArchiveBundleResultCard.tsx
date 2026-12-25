import { Button } from '../ui/base/Button'
import { StableLabel } from '../ui/base/StatusMessage'
import { Icon } from '../ui/icons/Icon'
import { MotionDisclosure } from '../ui/motion/MotionDisclosure'
import {
  T09B_COPY,
  formatCopyTemplate,
  type BundleBannerTone,
  type BundleResultBanner
} from './archive-bundle-helpers'

const BANNER_TONE_CLASSES: Record<BundleBannerTone, string> = {
  neutral: 'border-ds-border bg-ds-surface-2 text-ds-text-secondary',
  success: 'border-ds-success/35 bg-ds-success-soft text-ds-success-text',
  warning: 'border-ds-warning/35 bg-ds-warning-soft text-ds-warning-text',
  error: 'border-ds-danger/35 bg-ds-danger-soft text-ds-danger-text'
}

export interface ArchiveBundleResultCardProps {
  resultBanner: BundleResultBanner | null
  hasGeneratedPayload: boolean
  retryableFailedCount: number
  loading: boolean
  isBusy: boolean
  retryingFailed: boolean
  onRedownload: () => void
  onRetryFailed: () => void
}

export function ArchiveBundleResultCard({
  resultBanner,
  hasGeneratedPayload,
  retryableFailedCount,
  loading,
  isBusy,
  retryingFailed,
  onRedownload,
  onRetryFailed
}: ArchiveBundleResultCardProps) {
  const showRedownload = Boolean(resultBanner?.canRedownload && hasGeneratedPayload)
  const showRetry = retryableFailedCount > 0

  const actions = showRedownload || showRetry ? (
    <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
      {showRedownload ? (
        <Button
          id="archive-bundle-redownload-btn"
          type="button"
          size="sm"
          variant="primary"
          disabled={loading || isBusy}
          onClick={onRedownload}
        >
          <Icon name="Download" size={13} aria-hidden="true" />
          <span>{T09B_COPY.redownloadBundleButton}</span>
        </Button>
      ) : null}
      {showRetry ? (
        <Button
          id="archive-bundle-retry-failed-btn"
          type="button"
          size="sm"
          variant="secondary"
          disabled={loading || isBusy}
          aria-busy={retryingFailed}
          aria-label={formatCopyTemplate(T09B_COPY.retryFailedButtonAria, { failedCount: retryableFailedCount })}
          onClick={onRetryFailed}
        >
          <span className="t-icon-swap" data-state={retryingFailed ? 'b' : 'a'}>
            <span className="t-icon" data-icon="a"><Icon name="RotateCcw" size={13} aria-hidden="true" /></span>
            <span className="t-icon" data-icon="b"><Icon name="LoaderCircle" size={13} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /></span>
          </span>
          <StableLabel
            text={
              retryingFailed
                ? T09B_COPY.retryFailedButtonBusy
                : formatCopyTemplate(T09B_COPY.retryFailedButton, { failedCount: retryableFailedCount })
            }
            reserve={[
              formatCopyTemplate(T09B_COPY.retryFailedButton, { failedCount: retryableFailedCount }),
              T09B_COPY.retryFailedButtonBusy
            ]}
          />
        </Button>
      ) : null}
    </div>
  ) : null

  return (
    <MotionDisclosure open={Boolean(resultBanner) || showRetry}>
      {resultBanner ? (
        <div
          data-bundle-result-banner="true"
          data-bundle-outcome={resultBanner.kind}
          data-bundle-tone={resultBanner.tone}
          data-bundle-download-state={resultBanner.downloadState}
          role={resultBanner.tone === 'warning' || resultBanner.tone === 'error' ? 'alert' : 'status'}
          aria-live="polite"
          className={`grid gap-2 rounded-ds-md border p-3 text-xs transition-[background-color,border-color,color] duration-ds-standard ease-ds-standard motion-reduce:transition-none ${BANNER_TONE_CLASSES[resultBanner.tone]}`}
        >
          <div className="flex items-start gap-2">
            <Icon
              name={resultBanner.tone === 'success' ? 'CheckCircle2' : 'AlertTriangle'}
              size={15}
              className="mt-0.5 shrink-0"
              aria-hidden="true"
            />
            <div className="grid min-w-0 flex-1 gap-1">
              {resultBanner.title !== resultBanner.detail ? (
                <strong className="m-0 font-semibold leading-5">{resultBanner.title}</strong>
              ) : null}
              <p className="m-0 leading-5 text-ds-text-primary [overflow-wrap:anywhere]">
                {resultBanner.detail}
              </p>
            </div>
          </div>
          {actions}
        </div>
      ) : actions}
    </MotionDisclosure>
  )
}
