import { scrollAreaRef } from '../../ui/base/scroll-area'
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { Button } from '../../ui/base/Button'
import { CloseButton } from '../../ui/base/CloseButton'
import {
  DialogBackdrop,
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPanel,
  DialogTitle
} from '../../ui/base/Dialog'
import { Input } from '../../ui/base/Input'
import { Select, type SelectOption } from '../../ui/base/Select'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { Icon } from '../../ui/icons/Icon'
import { MotionDisclosure } from '../../ui/motion/MotionDisclosure'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import { classifyBookmarkTagErrorReason } from '../../shared/repositories/tag-repository.js'
import {
  T10B_IMPORT_PREVIEW_CANCEL,
  T10B_IMPORT_PREVIEW_CLOSE_ARIA,
  T10B_IMPORT_PREVIEW_CONFIRM_BUSY,
  T10B_IMPORT_PREVIEW_INTRO,
  T10B_IMPORT_PREVIEW_LOAD_FOLDERS_FAILED,
  T10B_IMPORT_PREVIEW_METRIC_COUNT,
  T10B_IMPORT_PREVIEW_METRIC_DUPLICATE,
  T10B_IMPORT_PREVIEW_METRIC_TARGET,
  T10B_IMPORT_PREVIEW_NO_WRITABLE_FOLDER,
  T10B_IMPORT_PREVIEW_PICK_PROMPT,
  T10B_IMPORT_PREVIEW_READ_FILE_FAILED,
  T10B_IMPORT_PREVIEW_RECOVERY_NOTE,
  T10B_IMPORT_PREVIEW_STATS_ARIA,
  T10B_IMPORT_PREVIEW_TARGET_PLACEHOLDER,
  T10B_IMPORT_PREVIEW_TARGET_SEARCH_PLACEHOLDER,
  T10B_IMPORT_PREVIEW_TITLE,
  T10B_IMPORT_PREVIEW_WRITE_FAILED,
  classifyExternalImportPreviewError,
  createEmptyExternalImportDialogErrors,
  formatExternalImportConfirmLabel,
  formatExternalImportPreviewSummary,
  formatExternalImportTargetDisplay,
  getExternalImportDialogDisplayError,
  loadExternalImportTargetFolderOptions,
  previewExternalBookmarkFileImport,
  readExternalImportFileText,
  reduceExternalImportDialogErrors,
  resolveRefreshedTargetFolderId,
  type ExternalBookmarkImportPreview,
  type ExternalImportTargetFolderOption
} from '../external-bookmark-import.js'
import type { BackupActionSettlement } from './backup-controls-types.js'
import {
  OPTIONS_MODAL_BACKDROP_CLASS,
  OPTIONS_MODAL_TITLE_CLASS,
  OPTIONS_MODAL_WIDE_PANEL_CLASS
} from './options-modal-classes.js'

const SUPPORTED_SOURCES = [
  { name: 'Pocket', ext: 'CSV / HTML', note: '保留未读/归档分区、标签与收藏时间' },
  { name: 'Omnivore', ext: 'JSON', note: '保留标签、目录、划线摘录与批注' },
  { name: 'Karakeep / Hoarder', ext: 'JSON', note: '保留列表分类、标签、摘要与划线' },
  { name: 'Raindrop / 浏览器', ext: 'CSV / HTML / MD', note: '自动去重并补全已有书签缺失的标签/笔记' }
] as const

export function ExternalMigrationDialog({
  open,
  onOpenChange,
  initialFile,
  busy,
  onConfirmFile
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialFile?: File | null
  busy: boolean
  onConfirmFile: (
    file: File,
    targetParentId: string,
    previewTimestampMs: number,
    onSettled: (result: BackupActionSettlement) => void
  ) => void
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const parseGenerationRef = useRef(0)
  const folderGenerationRef = useRef(0)
  const confirmLockRef = useRef(false)
  const mountedRef = useRef(true)

  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<ExternalBookmarkImportPreview | null>(null)
  const [lastPreview, setLastPreview] = useState<ExternalBookmarkImportPreview | null>(null)
  const [previewTimestamp, setPreviewTimestamp] = useState(() => Date.now())
  const [parsing, setParsing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [dialogErrors, dispatchError] = useReducer(
    reduceExternalImportDialogErrors,
    undefined,
    createEmptyExternalImportDialogErrors
  )
  const [targetFolders, setTargetFolders] = useState<ExternalImportTargetFolderOption[]>([])
  const [selectedTargetId, setSelectedTargetId] = useState('')
  const [loadingFolders, setLoadingFolders] = useState(false)

  const isLocked = busy || parsing || submitting

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const resetDialogState = useCallback(() => {
    parseGenerationRef.current += 1
    folderGenerationRef.current += 1
    confirmLockRef.current = false
    setSubmitting(false)
    setParsing(false)
    setLoadingFolders(false)
    setSelectedFile(null)
    setPreview(null)
    setLastPreview(null)
    setSelectedTargetId('')
    dispatchError({ type: 'reset' })
  }, [])

  const refreshTargetFolders = useCallback(async (mode: 'initial' | 'preserve') => {
    const generation = ++folderGenerationRef.current
    setLoadingFolders(true)
    dispatchError({ type: 'folder-refresh-start', mode })
    try {
      const { options, defaultFolderId } = await loadExternalImportTargetFolderOptions()
      if (!mountedRef.current || generation !== folderGenerationRef.current) return
      setTargetFolders(options)
      setSelectedTargetId((current) => resolveRefreshedTargetFolderId({
        mode,
        currentId: current,
        options,
        defaultFolderId
      }))
      if (options.length === 0) {
        dispatchError({ type: 'folder-refresh-failed', message: T10B_IMPORT_PREVIEW_NO_WRITABLE_FOLDER })
      } else {
        dispatchError({ type: 'folder-refresh-ok' })
      }
    } catch (reason) {
      if (!mountedRef.current || generation !== folderGenerationRef.current) return
      console.warn('[Curator] 读取外部书签导入目标目录失败', {
        stage: 'load-target-folders',
        reason: classifyBookmarkTagErrorReason(reason, { allowGenericErrorNames: true, fallback: 'unknown-error' })
      })
      setTargetFolders([])
      setSelectedTargetId('')
      dispatchError({ type: 'folder-refresh-failed', message: T10B_IMPORT_PREVIEW_LOAD_FOLDERS_FAILED })
    } finally {
      if (mountedRef.current && generation === folderGenerationRef.current) {
        setLoadingFolders(false)
      }
    }
  }, [])

  const handlePickFile = useCallback(async (file?: File) => {
    if (!file) return
    const generation = ++parseGenerationRef.current
    setParsing(true)
    dispatchError({ type: 'pick-file-start' })
    setPreview(null)
    setSelectedFile(file)
    try {
      const text = await readExternalImportFileText(file)
      const nextPreview = await previewExternalBookmarkFileImport(text, file.name)
      if (!mountedRef.current || generation !== parseGenerationRef.current) return
      if (nextPreview.totalCount === 0) {
        dispatchError({ type: 'preview-failed', kind: 'file', message: T10B_IMPORT_PREVIEW_READ_FILE_FAILED })
        setPreview(null)
      } else {
        setPreviewTimestamp(Date.now())
        setPreview(nextPreview)
        setLastPreview(nextPreview)
      }
    } catch (reason) {
      if (!mountedRef.current || generation !== parseGenerationRef.current) return
      console.warn('[Curator] 外部书签预览读取失败', {
        stage: 'preview-file',
        reason: classifyBookmarkTagErrorReason(reason, { allowGenericErrorNames: true, fallback: 'unknown-error' })
      })
      const classified = classifyExternalImportPreviewError(reason, file)
      dispatchError({ type: 'preview-failed', kind: classified.kind, message: classified.message })
      setPreview(null)
    } finally {
      if (mountedRef.current && generation === parseGenerationRef.current) {
        setParsing(false)
      }
    }
  }, [])

  useEffect(() => {
    if (!open) {
      resetDialogState()
      return
    }
    void refreshTargetFolders('initial')
    if (initialFile) {
      void handlePickFile(initialFile)
    } else {
      parseGenerationRef.current += 1
      setSelectedFile(null)
      setPreview(null)
      dispatchError({ type: 'pick-file-start' })
    }
  }, [open, initialFile, handlePickFile, refreshTargetFolders, resetDialogState])

  const handleClose = () => {
    if (isLocked) return
    resetDialogState()
    onOpenChange(false)
  }

  const targetSelectOptions = useMemo<SelectOption[]>(
    () => targetFolders.map((folder) => ({
      value: folder.id,
      label: folder.path,
      searchText: `${folder.path} ${folder.title}`
    })),
    [targetFolders]
  )

  const selectedTargetFolder = useMemo(
    () => targetFolders.find((folder) => folder.id === selectedTargetId) || null,
    [targetFolders, selectedTargetId]
  )

  const targetDisplay = useMemo(
    () => selectedTargetFolder
      ? formatExternalImportTargetDisplay(selectedTargetFolder.path, previewTimestamp)
      : T10B_IMPORT_PREVIEW_TARGET_PLACEHOLDER,
    [selectedTargetFolder, previewTimestamp]
  )

  const activePreview = preview ?? lastPreview

  const summaryText = useMemo(
    () => activePreview
      ? formatExternalImportPreviewSummary(
        activePreview.totalCount,
        {
          existingDuplicateCount: activePreview.existingDuplicateCount,
          fileDuplicateCount: activePreview.fileDuplicateCount
        },
        targetDisplay
      )
      : '',
    [activePreview, targetDisplay]
  )

  const confirmReadyLabel = preview
    ? formatExternalImportConfirmLabel(preview.totalCount)
    : '确认导入'
  const confirmButtonLabel = submitting ? T10B_IMPORT_PREVIEW_CONFIRM_BUSY : confirmReadyLabel
  const displayError = getExternalImportDialogDisplayError(dialogErrors)
  const canConfirm = Boolean(preview && selectedFile && selectedTargetFolder && !isLocked && !loadingFolders)

  const handleConfirm = () => {
    if (confirmLockRef.current || !selectedFile || !preview || !selectedTargetFolder || isLocked || loadingFolders) {
      return
    }
    confirmLockRef.current = true
    setSubmitting(true)
    dispatchError({ type: 'submit-start' })
    const fileToImport = selectedFile
    const targetId = selectedTargetFolder.id
    const lockedTimestamp = previewTimestamp
    onConfirmFile(fileToImport, targetId, lockedTimestamp, (result) => {
      if (!mountedRef.current) return
      confirmLockRef.current = false
      setSubmitting(false)
      if (result.statusTone === 'error') {
        const nextCode = result.errorCode ?? null
        dispatchError({
          type: 'submit-failed',
          errorCode: nextCode,
          message: result.status || T10B_IMPORT_PREVIEW_WRITE_FAILED
        })
        if (nextCode === 'target-invalid') {
          setSelectedTargetId('')
        }
        void refreshTargetFolders('preserve')
        return
      }
      resetDialogState()
      onOpenChange(false)
    })
  }

  return (
    <DialogOverlay
      open={open}
      onOpenChange={(nextOpen, _event, cancel) => {
        if (!nextOpen) {
          if (isLocked) {
            cancel?.()
            return
          }
          handleClose()
        }
      }}
      modal
      disablePointerDismissal={isLocked}
      keepMounted={false}
      className="pointer-events-none fixed inset-0 z-20 grid place-items-center p-5 max-[440px]:p-3"
    >
      <DialogBackdrop className={OPTIONS_MODAL_BACKDROP_CLASS} onClick={handleClose} />
      <DialogPanel
        id="external-migration-dialog"
        layout="workspace"
        className={OPTIONS_MODAL_WIDE_PANEL_CLASS}
        aria-labelledby="external-migration-title"
      >
        <DialogHeader className="pb-4">
          <div className="flex items-center justify-between gap-3">
            <DialogTitle id="external-migration-title" as="h2" className={`${OPTIONS_MODAL_TITLE_CLASS} flex items-center gap-2`}>
              <Icon name="Upload" size={18} aria-hidden="true" />
              {T10B_IMPORT_PREVIEW_TITLE}
            </DialogTitle>
            <CloseButton
              label={T10B_IMPORT_PREVIEW_CLOSE_ARIA}
              variant="ghost"
              size="icon-sm"
              disabled={isLocked}
              onClick={handleClose}
            />
          </div>
          <p className="mb-0 mt-2 text-[13px] leading-relaxed text-ds-text-secondary">
            {T10B_IMPORT_PREVIEW_INTRO}
          </p>
        </DialogHeader>

        <DialogBody className="grid gap-4 pr-1">
          <MotionDisclosure open={!preview}>
            <div className="grid grid-cols-2 gap-2.5 max-[600px]:grid-cols-1">
              {SUPPORTED_SOURCES.map((source) => (
                <div key={source.name} className="min-w-0 rounded-ds-sm border border-ds-border-subtle bg-ds-app px-3 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-xs font-semibold text-ds-text-primary">{source.name}</span>
                    <span className="shrink-0 whitespace-nowrap rounded-full bg-ds-surface-2 px-2 py-0.5 font-mono text-[10px] text-ds-text-muted">
                      {source.ext}
                    </span>
                  </div>
                  <p className="m-0 mt-1 text-[11px] leading-snug text-ds-text-secondary">{source.note}</p>
                </div>
              ))}
            </div>
          </MotionDisclosure>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-ds-md border border-dashed border-ds-border bg-ds-surface-2/60 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-medium text-ds-text-primary">
                {selectedFile ? selectedFile.name : T10B_IMPORT_PREVIEW_PICK_PROMPT}
              </div>
              <div className="mt-0.5 text-[11px] text-ds-text-muted">
                支持 .json / .csv / .html / .htm / .md
              </div>
            </div>
            <Button
              id="external-migration-pick-file"
              type="button"
              size="sm"
              variant="secondary"
              disabled={isLocked}
              onClick={() => fileInputRef.current?.click()}
            >
              <Icon name={parsing ? 'LoaderCircle' : 'Upload'} size={14} className={parsing ? 'animate-spin motion-reduce:animate-none' : undefined} aria-hidden="true" />
              <StableLabel text={parsing ? '正在解析…' : selectedFile ? '更换文件' : '选择文件'} reserve={['正在解析…', '更换文件', '选择文件']} />
            </Button>
            <Input
              ref={fileInputRef}
              aria-label="选择迁移导入文件"
              type="file"
              accept=".json,.html,.htm,.csv,.md,.markdown,application/json,text/html,text/csv,text/markdown"
              hidden
              onChange={(event) => {
                void handlePickFile(event.currentTarget.files?.[0])
                event.currentTarget.value = ''
              }}
            />
          </div>

          <div className="grid gap-1.5">
            <label
              htmlFor="external-migration-target-folder-control"
              className="text-xs font-medium text-ds-text-secondary"
            >
              {T10B_IMPORT_PREVIEW_METRIC_TARGET}
            </label>
            <Select
              id="external-migration-target-folder"
              ariaLabel={T10B_IMPORT_PREVIEW_METRIC_TARGET}
              className="w-full"
              triggerClassName="w-full"
              valueClassName="truncate text-left"
              value={selectedTargetId || null}
              onValueChange={(nextValue) => {
                if (nextValue) {
                  setSelectedTargetId(nextValue)
                  dispatchError({ type: 'select-target-folder' })
                }
              }}
              options={targetSelectOptions}
              disabled={isLocked || loadingFolders || targetSelectOptions.length === 0}
              searchable="auto"
              searchPlaceholder={T10B_IMPORT_PREVIEW_TARGET_SEARCH_PLACEHOLDER}
              placeholder={T10B_IMPORT_PREVIEW_TARGET_PLACEHOLDER}
              modal={false}
            />
          </div>

          <MotionDisclosure open={Boolean(displayError)}>
            <StatusMessage id="external-migration-error" lines={2} tone="error" className="text-xs">
              {displayError}
            </StatusMessage>
          </MotionDisclosure>

          <MotionDisclosure open={Boolean(preview)}>
            {activePreview ? (
              <div
                className="grid min-w-0 gap-3 rounded-ds-md border border-ds-border-subtle bg-ds-app p-4"
                data-migration-preview={preview ? 'true' : undefined}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ds-text-primary">
                    <Icon name="CheckCircle2" size={14} className="text-ds-success-text" aria-hidden="true" />
                    已识别格式：{activePreview.formatLabel}
                  </span>
                  {activePreview.invalidCount > 0 ? (
                    <span className="text-[11px] text-ds-text-muted">已忽略 {activePreview.invalidCount} 条非网页链接</span>
                  ) : null}
                </div>

                <StatusMessage
                  id="external-migration-preview-summary"
                  data-import-preview-summary="true"
                  lines={3}
                  tone="neutral"
                  className="m-0 text-xs leading-relaxed text-ds-text-secondary"
                >
                  {summaryText}
                </StatusMessage>

                <dl className="m-0 grid grid-cols-2 gap-3 border-y border-ds-border-subtle py-3" aria-label={T10B_IMPORT_PREVIEW_STATS_ARIA}>
                  <div className="min-w-0" data-import-metric="count">
                    <dt className="text-[11px] text-ds-text-secondary">{T10B_IMPORT_PREVIEW_METRIC_COUNT}</dt>
                    <dd className="m-0 mt-0.5 text-base font-semibold tabular-nums text-ds-text-primary">
                      <RollingNumber text={activePreview.totalCount} />
                    </dd>
                  </div>
                  <div className="min-w-0" data-import-metric="duplicate">
                    <dt className="text-[11px] text-ds-text-secondary">{T10B_IMPORT_PREVIEW_METRIC_DUPLICATE}</dt>
                    <dd className="m-0 mt-0.5 text-base font-semibold tabular-nums text-ds-text-primary">
                      <RollingNumber text={activePreview.duplicateCount} />
                    </dd>
                  </div>
                  <div className="col-span-2 min-w-0 border-t border-ds-border-subtle/70 pt-2.5" data-import-metric="target">
                    <dt className="text-[11px] text-ds-text-secondary">{T10B_IMPORT_PREVIEW_METRIC_TARGET}</dt>
                    <dd className="m-0 mt-0.5" title={targetDisplay}>
                      <StatusMessage
                        lines={2}
                        tone="neutral"
                        role="presentation"
                        className="text-xs font-medium leading-5 text-ds-text-primary"
                      >
                        {targetDisplay}
                      </StatusMessage>
                    </dd>
                  </div>
                </dl>

                {activePreview.sampleItems.length > 0 ? (
                  <div className="grid min-w-0 gap-1.5">
                    <span className="text-[11px] font-medium text-ds-text-muted">
                      前 {activePreview.sampleItems.length} 条内容预览
                    </span>
                    <ul ref={scrollAreaRef} className="m-0 grid max-h-[160px] min-w-0 list-none gap-1.5 overflow-y-auto p-0 ds-scrollbar">
                      {activePreview.sampleItems.map((item, idx) => (
                        <li key={`${item.url}-${idx}`} className="min-w-0 overflow-hidden rounded-ds-xs border border-ds-border-subtle bg-ds-surface-1 px-2.5 py-1.5">
                          <div className="truncate text-xs font-medium text-ds-text-primary" title={item.title}>
                            {item.title}
                          </div>
                          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ds-text-muted">
                            {item.folderPath.length > 0 ? (
                              <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                                <Icon name="Folder" size={11} className="shrink-0" aria-hidden="true" />
                                <span className="truncate">{item.folderPath.join(' / ')}</span>
                              </span>
                            ) : null}
                            {item.tags.length > 0 ? (
                              <span className="inline-flex min-w-0 max-w-full items-center gap-1">
                                <Icon name="Tag" size={11} className="shrink-0" aria-hidden="true" />
                                <span className="truncate">{item.tags.slice(0, 4).join('、')}</span>
                              </span>
                            ) : null}
                            {item.notes ? (
                              <span className="inline-flex shrink-0 items-center gap-1">
                                <Icon name="FileText" size={11} className="shrink-0" aria-hidden="true" />
                                <span>含笔记/摘录</span>
                              </span>
                            ) : null}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : null}
          </MotionDisclosure>
        </DialogBody>

        <DialogFooter className="flex flex-col gap-3 border-t border-ds-border-subtle pt-4">
          <span id="external-migration-recovery-note" className="text-xs text-ds-text-muted">
            {T10B_IMPORT_PREVIEW_RECOVERY_NOTE}
          </span>
          <div className="flex w-full items-center justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" disabled={isLocked} onClick={handleClose}>
              {T10B_IMPORT_PREVIEW_CANCEL}
            </Button>
            <Button
              id="external-migration-confirm"
              type="button"
              size="sm"
              variant="primary"
              aria-busy={submitting || undefined}
              disabled={!canConfirm}
              onClick={handleConfirm}
            >
              <Icon
                name={submitting ? 'LoaderCircle' : 'Upload'}
                size={14}
                className={submitting ? 'animate-spin motion-reduce:animate-none' : undefined}
                aria-hidden="true"
              />
              <StableLabel
                text={confirmButtonLabel}
                reserve={[confirmReadyLabel, T10B_IMPORT_PREVIEW_CONFIRM_BUSY]}
              />
            </Button>
          </div>
        </DialogFooter>
      </DialogPanel>
    </DialogOverlay>
  )
}
