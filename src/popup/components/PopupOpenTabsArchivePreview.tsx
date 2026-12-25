import { useRef } from 'react'
import {
  T18A_COPY,
  formatT18aCopy,
  type OpenTabsArchivePreview
} from '../../shared/open-tabs-archive-undo'
import { Button } from '../../ui/base/Button'
import { Checkbox } from '../../ui/base/Checkbox'
import { scrollAreaRef } from '../../ui/base/scroll-area'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { MotionDisclosure } from '../../ui/motion/MotionDisclosure'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import type { PopupOpenTabsArchiveState } from '../popup-open-tabs-state'

export function PopupOpenTabsArchivePreview({
  preview,
  targetChangedHint,
  closeAfterArchive,
  busy,
  onToggleCloseAfterArchive,
  onCancel,
  onConfirm
}: {
  preview: OpenTabsArchivePreview
  targetChangedHint?: string
  closeAfterArchive: boolean
  busy: boolean
  onToggleCloseAfterArchive: (checked: boolean) => void
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <section
      id="popup-open-tabs-archive-preview"
      data-open-tabs-archive-preview="true"
      data-archive-structure-mode={preview.structureMode}
      role="region"
      aria-labelledby="popup-open-tabs-archive-preview-title"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-ds-surface-1"
    >
      <div className="border-b border-ds-border-subtle bg-ds-surface-2 px-3 py-2.5 @max-[420px]/popup:px-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon name="FolderPlus" size={14} className="shrink-0 text-ds-accent-text" aria-hidden="true" />
          <h2
            id="popup-open-tabs-archive-preview-title"
            className="m-0 min-w-0 flex-1 truncate text-xs font-semibold text-ds-text-primary"
          >
            {preview.title}
          </h2>
        </div>
        <p
          data-archive-preview-target="true"
          className="m-0 mt-1 text-xs font-medium text-ds-text-primary"
        >
          {preview.targetRow}
        </p>
        <p
          data-archive-preview-structure="true"
          className="m-0 mt-1 text-[11px] leading-relaxed text-ds-text-secondary"
        >
          {preview.structureSummary}
        </p>
        {preview.skippedNote ? (
          <p
            data-archive-preview-skipped="true"
            className="m-0 mt-1 text-[11px] leading-relaxed text-ds-text-muted"
          >
            {preview.skippedNote}
          </p>
        ) : null}
        {preview.tabGroupWarning ? (
          <StatusMessage
            data-archive-preview-tabgroup-warn="true"
            tone="warning"
            className="mt-1.5 text-[11px] leading-relaxed"
          >
            {preview.tabGroupWarning}
          </StatusMessage>
        ) : null}
        {targetChangedHint ? (
          <StatusMessage
            data-archive-preview-target-changed="true"
            tone="warning"
            className="mt-1.5 text-[11px] leading-relaxed"
          >
            {targetChangedHint}
          </StatusMessage>
        ) : null}
      </div>

      <div
        ref={scrollAreaRef}
        data-archive-preview-list="true"
        className="ds-scrollbar min-h-0 flex-1 overflow-y-auto px-3 py-2 [scrollbar-gutter:stable] @max-[420px]/popup:px-2"
      >
        <div className="grid gap-2">
          {preview.groups.map((group, groupIndex) => (
            <div
              key={`${group.title}-${groupIndex}`}
              data-archive-preview-group={group.title}
              className="grid gap-1 rounded-ds-sm border border-ds-border-subtle bg-ds-surface-2/60 p-2"
            >
              <div className="flex min-w-0 items-center justify-between gap-2 text-[11px] font-semibold text-ds-text-primary">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <Icon name="Folder" size={12} className="shrink-0 text-ds-accent-text" aria-hidden="true" />
                  <span className="truncate">{group.title}</span>
                </span>
                <span className="shrink-0 font-mono text-[10px] tabular-nums text-ds-text-muted">
                  <RollingNumber text={group.items.length} />
                </span>
              </div>
              <ul className="m-0 grid list-none gap-1 p-0">
                {group.items.map((item) => (
                  <li
                    key={item.tabId}
                    data-archive-preview-item={item.tabId}
                    className="flex min-w-0 items-center justify-between gap-2 text-[11px] text-ds-text-secondary"
                  >
                    <span className="min-w-0 truncate text-ds-text-primary">{item.title}</span>
                    <span className="shrink-0 truncate text-[10px] text-ds-text-muted">{item.domain}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}

          {preview.ungroupedItems.length > 0 ? (
            <ul className="m-0 grid list-none gap-1 p-0">
              {preview.ungroupedItems.map((item) => (
                <li
                  key={item.tabId}
                  data-archive-preview-item={item.tabId}
                  className="flex min-w-0 items-center justify-between gap-2 rounded-ds-sm bg-ds-surface-2/50 px-2 py-1.5 text-xs"
                >
                  <span className="min-w-0 truncate font-medium text-ds-text-primary">{item.title}</span>
                  <span className="shrink-0 truncate text-[11px] text-ds-text-muted">{item.domain}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>

      <div className="border-t border-ds-border-subtle bg-ds-surface-2 px-3 py-2.5 @max-[420px]/popup:px-2">
        <Checkbox
          id="popup-open-tabs-preview-close-checkbox"
          checked={closeAfterArchive}
          disabled={busy}
          onCheckedChange={onToggleCloseAfterArchive}
          label={T18A_COPY.T18A_PREVIEW_CLOSE_TOGGLE_LABEL}
          labelClassName="text-xs font-medium text-ds-text-primary"
        />
        <StatusMessage
          data-archive-preview-close-hint="true"
          tone="neutral"
          className="mt-1.5 text-[11px] leading-relaxed text-ds-text-secondary"
          reserve={[preview.closeCheckedHint, preview.closeUncheckedHint]}
        >
          {closeAfterArchive ? preview.closeCheckedHint : preview.closeUncheckedHint}
        </StatusMessage>
        <div className="mt-2.5 flex items-center justify-end gap-2">
          <Button
            id="popup-open-tabs-preview-cancel"
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={onCancel}
          >
            {T18A_COPY.T18A_PREVIEW_CANCEL}
          </Button>
          <Button
            id="popup-open-tabs-preview-confirm"
            type="button"
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={onConfirm}
          >
            <StableLabel
              text={busy ? T18A_COPY.T18A_PREVIEW_CONFIRM_BUSY : T18A_COPY.T18A_PREVIEW_CONFIRM_IDLE}
              reserve={[T18A_COPY.T18A_PREVIEW_CONFIRM_IDLE, T18A_COPY.T18A_PREVIEW_CONFIRM_BUSY]}
            />
          </Button>
        </div>
      </div>
    </section>
  )
}

export function PopupOpenTabsArchiveFeedback({
  state,
  undoing,
  busy,
  onViewResult,
  onUndo,
  onDismiss
}: {
  state: PopupOpenTabsArchiveState | null
  undoing: boolean
  busy: boolean
  onViewResult: () => void
  onUndo: () => void
  onDismiss: () => void
}) {
  const lastStateRef = useRef<PopupOpenTabsArchiveState | null>(state)
  if (state) {
    lastStateRef.current = state
  }
  const active = state ?? lastStateRef.current

  const undoResult = active?.undoResult ?? null
  const message = undoResult ? undoResult.message : active?.summaryMessage ?? ''
  const tone: 'success' | 'warning' | 'error' = undoResult
    ? undoResult.status === 'failed'
      ? 'error'
      : undoResult.status === 'conflict-protected' || undoResult.status === 'nothing-to-remove'
        ? 'warning'
        : 'success'
    : active?.tone ?? 'success'

  const canUndo = Boolean(state && !state.undoResult)
  const canViewResult = Boolean(
    state &&
      state.result.folderId &&
      (!state.undoResult ||
        state.result.createdFolderIds.length === 0 ||
        state.undoResult.keptFolderCount > 0 ||
        state.undoResult.status === 'failed' ||
        state.undoResult.status === 'nothing-to-remove')
  )

  return (
    <MotionDisclosure open={Boolean(state)}>
      {active ? (
        <div
          id="popup-open-tabs-archive-feedback"
          data-open-tabs-archive-feedback="true"
          data-archive-undo-status={undoResult?.status ?? 'archived'}
          className={cx(
            'border-b px-3 py-2 transition-colors duration-ds-fast motion-reduce:transition-none @max-[420px]/popup:px-2',
            tone === 'error'
              ? 'border-ds-danger/25 bg-ds-danger-soft'
              : tone === 'warning'
                ? 'border-ds-warning/30 bg-ds-warning-soft'
                : 'border-ds-success/25 bg-ds-success-soft'
          )}
        >
          <div className="flex min-w-0 items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <StatusMessage
                data-archive-feedback-message="true"
                tone={tone}
                lines={3}
                className="text-xs font-medium"
              >
                {message}
              </StatusMessage>
              <p
                data-open-tabs-undo-safety-note="true"
                className="m-0 mt-1 text-[11px] leading-relaxed text-ds-text-secondary"
              >
                {T18A_COPY.T18A_UNDO_SAFETY_NOTE}
              </p>
            </div>
            <Button
              id="popup-open-tabs-archive-dismiss"
              type="button"
              size="icon-sm"
              variant="ghost"
              disabled={busy}
              aria-label={T18A_COPY.T18A_FEEDBACK_DISMISS_ARIA}
              onClick={onDismiss}
            >
              <Icon name="X" size={13} aria-hidden="true" />
            </Button>
          </div>
          {canViewResult || canUndo ? (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {canViewResult ? (
                <Button
                  id="popup-open-tabs-archive-view-result"
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  aria-label={formatT18aCopy(T18A_COPY.T18A_ACTION_VIEW_RESULT_ARIA, {
                    target: active.result.folderTitle
                  })}
                  onClick={onViewResult}
                >
                  {T18A_COPY.T18A_ACTION_VIEW_RESULT}
                </Button>
              ) : null}
              {canUndo ? (
                <Button
                  id="popup-open-tabs-archive-undo"
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  aria-label={T18A_COPY.T18A_ACTION_UNDO_ARIA}
                  onClick={onUndo}
                >
                  <StableLabel
                    text={undoing ? T18A_COPY.T18A_ACTION_UNDO_BUSY : T18A_COPY.T18A_ACTION_UNDO_IDLE}
                    reserve={[T18A_COPY.T18A_ACTION_UNDO_IDLE, T18A_COPY.T18A_ACTION_UNDO_BUSY]}
                  />
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </MotionDisclosure>
  )
}
