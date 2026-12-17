import { useRef } from 'react'
import type { BackupRestorePreview } from '../../shared/backup'
import { formatDateTime } from '../../shared/format'
import { Button } from '../../ui/base/Button'
import { CloseButton } from '../../ui/base/CloseButton'
import { DialogBackdrop, DialogBody, DialogFooter, DialogHeader, DialogOverlay, DialogPanel } from '../../ui/base/Dialog'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { Icon } from '../../ui/icons/Icon'
import { NumberPop } from '../../ui/motion/NumberPop'
import { BackupBookmarkPreview } from './BackupBookmarkPreview'
import { ButtonBusyLoadingLabel } from './ButtonBusyLoadingLabel'
import { OptionActionsMenu } from './OptionActionsMenu'
import type { BackupActionDetail, BackupControlsState } from './backup-controls-types'
import { OPTIONS_MODAL_BACKDROP_CLASS, OPTIONS_MODAL_TITLE_CLASS, OPTIONS_MODAL_WIDE_PANEL_CLASS } from './options-modal-classes'

const RESTORE_IDLE_NOTE = '确认后才会写入；可在「部分恢复」按需缩小范围。'
const CRITICAL_WARNING_PATTERN = /API Key|图标无法读取|清空|清除|关闭|停止|无法核实/

interface RestoreMetricCell {
  label: string
  value: number
  note?: string
}

function parseRestoreErrorDetails(message: string): { summary: string; items: string[] } {
  const trimmed = message.trim()
  if (!trimmed) {
    return { summary: '', items: [] }
  }
  const rollbackMarker = '自动回滚未完全成功：'
  const markerIndex = trimmed.indexOf(rollbackMarker)
  if (markerIndex >= 0) {
    const summary = trimmed.slice(0, markerIndex + rollbackMarker.length - 1).trim()
    const rawItems = trimmed
      .slice(markerIndex + rollbackMarker.length)
      .replace(/。$/, '')
      .split('；')
      .map((item) => item.trim())
      .filter(Boolean)
    return { summary, items: rawItems }
  }
  const segments = trimmed
    .replace(/。$/, '')
    .split('；')
    .map((item) => item.trim())
    .filter(Boolean)
  if (segments.length > 1) {
    return { summary: segments[0], items: segments.slice(1) }
  }
  return { summary: trimmed, items: [] }
}

export function BackupRestoreDialog({ state, onAction }: {
  state: BackupControlsState
  onAction: (detail: BackupActionDetail) => void
}) {
  const { busy, hasBackup, preview: currentPreview, restoring = false, status, statusTone } = state.backup
  const retainedPreview = useRef<BackupRestorePreview | null>(null)
  if (currentPreview) retainedPreview.current = currentPreview
  // Keep the preview geometry through dialog exit before unmounting.
  const preview = currentPreview || retainedPreview.current
  const close = () => { if (!busy) onAction({ action: 'close-preview' }) }
  const counts = preview?.counts
  const exportedAt = preview ? Date.parse(preview.exportedAt) : NaN
  const previewKey = preview ? `${preview.fileName || ''}:${preview.exportedAt}` : ''
  const metrics: RestoreMetricCell[] = [
    {
      label: '书签',
      value: counts?.bookmarkUrls ?? 0,
      note: counts?.missingBookmarkUrls ? `缺 ${counts.missingBookmarkUrls}` : undefined
    },
    {
      label: '标签',
      value: counts?.tagRecords ?? 0,
      note: counts?.tagRecords && counts.tagMatched < counts.tagRecords ? `匹配 ${counts.tagMatched}` : undefined
    },
    { label: '提醒', value: counts?.reminderEntries ?? 0 },
    { label: '稍后读', value: counts?.readLaterEntries ?? 0 },
    { label: '规则', value: counts?.routingRules ?? 0 },
    { label: '工作区', value: counts?.workspaceEntries ?? 0 }
  ]
  const safeFullMode = preview?.modes?.find((item) => item.mode === 'safeFull') || null
  const criticalWarnings = (preview?.warnings || []).filter((warning) => CRITICAL_WARNING_PATTERN.test(warning))
  const errorDetails = statusTone === 'error' ? parseRestoreErrorDetails(status) : null
  const idle = !status && !busy

  return (
    <DialogOverlay className="pointer-events-none fixed inset-0 z-20 grid place-items-center p-5 max-[440px]:p-3"
      open={Boolean(currentPreview)} onOpenChange={open => { if (!open) close() }} modal disablePointerDismissal keepMounted={false}>
      <DialogBackdrop className={OPTIONS_MODAL_BACKDROP_CLASS} onClick={close} />
      <DialogPanel layout="workspace" className={OPTIONS_MODAL_WIDE_PANEL_CLASS}
        aria-labelledby="backup-preview-title" aria-describedby="backup-preview-source">
        {preview ? <>
          <DialogHeader className="pb-4">
            <div className="flex items-center justify-between gap-3">
              <h2 id="backup-preview-title" className={`${OPTIONS_MODAL_TITLE_CLASS} flex items-center gap-2`}>
                <Icon name="ArchiveRestore" size={18} aria-hidden="true" />
                恢复预览
              </h2>
              <CloseButton label="关闭恢复预览" variant="ghost" size="icon-sm" disabled={busy} onClick={close} />
            </div>
            <p id="backup-preview-source" className="mb-0 mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] leading-5 text-ds-text-secondary [overflow-wrap:anywhere]">
              <span>{preview.fileName || '已导入备份'}</span>
              {Number.isFinite(exportedAt) ? <span className="text-xs text-ds-text-muted">{formatDateTime(exportedAt)}</span> : null}
            </p>
          </DialogHeader>
          <DialogBody id="backup-restore-preview" aria-label="恢复预览" className="grid gap-4 pr-1">
            <dl className="m-0 grid grid-cols-3 gap-3 border-y border-ds-border-subtle py-3 max-[440px]:gap-x-2" aria-label="备份数据统计">
              {metrics.map(({ label, value, note }) => (
                <div key={label} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 max-[440px]:block">
                  <dd className="m-0 flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-base font-semibold leading-6 tabular-nums text-ds-text-primary [overflow-wrap:anywhere]">
                    <NumberPop
                      key={`${previewKey}:${label}`}
                      animate
                      className="[--text-swap-dur:180ms] [--text-swap-translate-y:4px]"
                      text={value}
                    />
                    {note ? <span className="text-xs font-normal text-ds-text-secondary">{note}</span> : null}
                  </dd>
                  <dt className="text-xs leading-4 text-ds-text-secondary">{label}</dt>
                </div>
              ))}
            </dl>
            {safeFullMode ? (
              <div className="grid gap-2 text-[13px] leading-5 text-ds-text-secondary [overflow-wrap:anywhere]" aria-label="完整恢复影响范围">
                {safeFullMode.willReplace && safeFullMode.willPreserve ? <>
                  <p className="m-0">{safeFullMode.willReplace}</p>
                  <p className="m-0">{safeFullMode.willPreserve}</p>
                </> : <p className="m-0 whitespace-pre-line">{safeFullMode.description}</p>}
              </div>
            ) : null}
            {criticalWarnings.length ? (
              <ul className="m-0 grid gap-1 pl-4 text-xs leading-5 text-ds-warning-text" aria-label="恢复提示">
                {criticalWarnings.map((warning, index) => <li key={index}>{warning}</li>)}
              </ul>
            ) : null}
            <BackupBookmarkPreview key={previewKey} bookmarks={preview.bookmarks} />
          </DialogBody>
          <DialogFooter className={`mt-4 grid items-center gap-3 ${idle ? 'min-[560px]:grid-cols-[minmax(0,1fr)_auto]' : ''}`}>
            <StatusMessage
              className="text-xs leading-5 text-ds-text-secondary"
              lines={3}
              reserve={idle ? [RESTORE_IDLE_NOTE] : undefined}
              tone={statusTone || 'neutral'}
            >
              {errorDetails?.items.length ? (
                <div className="grid gap-1 text-left">
                  <span className="font-medium">{errorDetails.summary}</span>
                  <ul className="m-0 grid gap-0.5 pl-4 text-xs leading-5" aria-label="恢复失败清单">
                    {errorDetails.items.map((item, index) => (
                      <li key={index} className="[overflow-wrap:anywhere]">{item}</li>
                    ))}
                  </ul>
                </div>
              ) : (status || RESTORE_IDLE_NOTE)}
            </StatusMessage>
            {hasBackup ? (
              <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
                <OptionActionsMenu label="部分恢复" triggerLabel="部分恢复" popupWidthClass="w-[min(160px,calc(100vw_-_32px))]" disabled={busy} actions={[
                  { id: 'bookmarks', label: '书签与标签', onSelect: () => onAction({ action: 'restore', mode: 'bookmarksOnly' }) },
                  { id: 'tags', label: '仅标签数据', onSelect: () => onAction({ action: 'restore', mode: 'tagsOnly' }) },
                  { id: 'newtab', label: '仅新标签页设置', onSelect: () => onAction({ action: 'restore', mode: 'newTabOnly' }) }
                ]} />
                <Button
                  size="sm"
                  variant="primary"
                  aria-label="从备份预览恢复全部可安全恢复的数据"
                  aria-busy={restoring || undefined}
                  disabled={busy}
                  focusableWhenDisabled={busy}
                  onClick={() => onAction({ action: 'restore', mode: 'safeFull' })}
                >
                  <ButtonBusyLoadingLabel
                    busy={restoring}
                    label={restoring ? '正在恢复' : '恢复全部'}
                    reserveLabels={['恢复全部', '正在恢复']}
                  />
                </Button>
              </div>
            ) : <div className="flex justify-end"><Button size="sm" variant="primary" onClick={close}>完成</Button></div>}
          </DialogFooter>
        </> : null}
      </DialogPanel>
    </DialogOverlay>
  )
}
