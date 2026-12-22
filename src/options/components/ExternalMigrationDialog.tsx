import { scrollAreaRef } from '../../ui/base/scroll-area'
import { useRef, useState } from 'react'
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
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { Icon } from '../../ui/icons/Icon'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import {
  previewExternalBookmarkFileImport,
  type ExternalBookmarkImportPreview
} from '../external-bookmark-import.js'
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
  busy,
  onConfirmFile
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  busy: boolean
  onConfirmFile: (file: File) => void
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<ExternalBookmarkImportPreview | null>(null)
  const [parsing, setParsing] = useState(false)
  const [error, setError] = useState('')

  const handleClose = () => {
    if (busy || parsing) return
    setSelectedFile(null)
    setPreview(null)
    setError('')
    onOpenChange(false)
  }

  const handlePickFile = async (file?: File) => {
    if (!file) return
    setParsing(true)
    setError('')
    setPreview(null)
    setSelectedFile(file)
    try {
      const text = await file.text()
      const nextPreview = await previewExternalBookmarkFileImport(text, file.name)
      if (nextPreview.totalCount === 0) {
        setError(
          nextPreview.invalidCount > 0
            ? `未识别到有效的 http/https 书签（已跳过 ${nextPreview.invalidCount} 条无效条目）。`
            : '未能从该文件解析出书签，请确认导出文件格式为 Pocket / Omnivore / Karakeep JSON / Raindrop CSV / HTML / Markdown。'
        )
        setPreview(null)
      } else {
        setPreview(nextPreview)
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '读取或解析文件失败，请重试。')
      setPreview(null)
    } finally {
      setParsing(false)
    }
  }

  const handleConfirm = () => {
    if (!selectedFile || !preview || busy || parsing) return
    const fileToImport = selectedFile
    setSelectedFile(null)
    setPreview(null)
    setError('')
    onOpenChange(false)
    onConfirmFile(fileToImport)
  }

  return (
    <DialogOverlay
      open={open}
      onOpenChange={(nextOpen) => { if (!nextOpen) handleClose() }}
      modal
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
              从其他收藏工具迁移导入
            </DialogTitle>
            <CloseButton label="关闭迁移导入" variant="ghost" size="icon-sm" disabled={busy || parsing} onClick={handleClose} />
          </div>
          <p className="mb-0 mt-2 text-[13px] leading-relaxed text-ds-text-secondary">
            自动识别 Pocket、Omnivore、Karakeep、Raindrop、浏览器 HTML 与 Markdown 导出文件。导入前先预览数量、去重情况与标签/摘录，并会自动创建安全恢复点。
          </p>
        </DialogHeader>

        <DialogBody className="grid gap-4 pr-1">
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

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-ds-md border border-dashed border-ds-border bg-ds-surface-2/60 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs font-medium text-ds-text-primary">
                {selectedFile ? selectedFile.name : '选择要迁移的导出文件'}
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
              disabled={busy || parsing}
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

          {error ? (
            <StatusMessage lines={2} tone="error" className="text-xs">{error}</StatusMessage>
          ) : null}

          {preview ? (
            <div className="grid min-w-0 gap-3 rounded-ds-md border border-ds-border-subtle bg-ds-app p-4" data-migration-preview="true">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ds-text-primary">
                  <Icon name="CheckCircle2" size={14} className="text-ds-success-text" aria-hidden="true" />
                  已识别格式：{preview.formatLabel}
                </span>
                {preview.invalidCount > 0 ? (
                  <span className="text-[11px] text-ds-text-muted">已忽略 {preview.invalidCount} 条非网页链接</span>
                ) : null}
              </div>

              <dl className="m-0 grid grid-cols-4 gap-3 border-y border-ds-border-subtle py-3 max-[520px]:grid-cols-2">
                <div className="min-w-0">
                  <dd className="m-0 text-base font-semibold tabular-nums text-ds-text-primary">
                    <RollingNumber text={preview.newCount} />
                  </dd>
                  <dt className="text-[11px] text-ds-text-secondary">将新增书签</dt>
                </div>
                <div className="min-w-0">
                  <dd className="m-0 text-base font-semibold tabular-nums text-ds-text-primary">
                    <RollingNumber text={preview.duplicateCount} />
                  </dd>
                  <dt className="text-[11px] text-ds-text-secondary">已有跳过</dt>
                </div>
                <div className="min-w-0">
                  <dd className="m-0 text-base font-semibold tabular-nums text-ds-text-primary">
                    <RollingNumber text={preview.withTagsCount} />
                  </dd>
                  <dt className="text-[11px] text-ds-text-secondary">含标签条目</dt>
                </div>
                <div className="min-w-0">
                  <dd className="m-0 text-base font-semibold tabular-nums text-ds-text-primary">
                    <RollingNumber text={preview.withNotesCount} />
                  </dd>
                  <dt className="text-[11px] text-ds-text-secondary">含笔记/摘录</dt>
                </div>
              </dl>

              {preview.sampleItems.length > 0 ? (
                <div className="grid min-w-0 gap-1.5">
                  <span className="text-[11px] font-medium text-ds-text-muted">
                    前 {preview.sampleItems.length} 条内容预览
                  </span>
                  <ul ref={scrollAreaRef} className="m-0 grid max-h-[160px] min-w-0 list-none gap-1.5 overflow-y-auto p-0 ds-scrollbar">
                    {preview.sampleItems.map((item, idx) => (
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
        </DialogBody>

        <DialogFooter className="flex flex-col gap-3 border-t border-ds-border-subtle pt-4">
          <span className="text-xs text-ds-text-muted">
            导入前会自动创建本地恢复点；重复链接不会覆盖原书签，但会自动补全缺失的标签与笔记。
          </span>
          <div className="flex w-full items-center justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" disabled={busy || parsing} onClick={handleClose}>
              取消
            </Button>
            <Button
              id="external-migration-confirm"
              type="button"
              size="sm"
              variant="primary"
              disabled={!preview || !selectedFile || busy || parsing}
              onClick={handleConfirm}
            >
              <Icon name="Upload" size={14} aria-hidden="true" />
              <span>
                {!preview
                  ? '确认导入'
                  : preview.newCount > 0
                    ? `导入 ${preview.newCount} 条新书签`
                    : '补全已有书签'}
              </span>
            </Button>
          </div>
        </DialogFooter>
      </DialogPanel>
    </DialogOverlay>
  )
}
