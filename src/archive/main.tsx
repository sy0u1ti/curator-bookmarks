import { scrollAreaRef } from '../ui/base/scroll-area'
import { createRoot } from 'react-dom/client'
import { useEffect, useState, useSyncExternalStore } from 'react'
import '../styles/globals.css'
import './archive.css'
import { Button } from '../ui/base/Button'
import { Checkbox } from '../ui/base/Checkbox'
import { ErrorState } from '../ui/base/ErrorState'
import { StableLabel, StatusMessage } from '../ui/base/StatusMessage'
import { Surface } from '../ui/base/Surface'
import { ToggleGroup } from '../ui/base/ToggleGroup'
import { Icon } from '../ui/icons/Icon'
import { ThemeProvider } from '../ui/theme/ThemeProvider'
import { loadBookmarkTagIndex } from '../shared/bookmark-tags'
import { STORAGE_KEYS } from '../shared/constants'
import { openBookmarkManagerWorkspace } from '../shared/extension-surfaces'
import { formatDateTime } from '../shared/format'
import { extractLiveTabDocument } from '../shared/live-tab-capture'
import type { SinglePageArchiveFormat } from './archive-formats'
import { ArchiveBundlePanel } from './ArchiveBundlePanel'
import { ArchiveSourceTabError, getArchiveSourceTab, parseArchiveTabId } from './page-archive'
import { createArchiveSingleController } from './archive-single-controller'
import {
  ARCHIVE_FORMAT_LABELS,
  ARCHIVE_SWITCH_LABELS,
  T09A_COPY,
  describeArchivePermission,
  describeDownload,
  describeSyncFailure
} from './archive-single-copy'
import { MotionDisclosure } from '../ui/motion/MotionDisclosure'
import { InputCaretHost } from '../ui/input-caret/InputCaretHost'

const searchParams = new URLSearchParams(location.search)
const tabId = parseArchiveTabId(searchParams.get('tabId'))
const initialArchiveMode: 'single' | 'bundle' = searchParams.get('mode') === 'bundle' ? 'bundle' : 'single'
const archivePrivacyNote = '存档内容保存在下载文件中。该操作不使用 AI，也不上传到 Curator 服务。'

const ARCHIVE_MODE_ITEMS = [
  { value: 'single', label: '单页存档' },
  { value: 'bundle', label: '多页带目录打包' }
]

const SINGLE_FORMATS: SinglePageArchiveFormat[] = ['mhtml', 'html', 'markdown']

const SINGLE_FORMAT_ITEMS = SINGLE_FORMATS.map((format) => ({
  value: format,
  label: (
    <span className="grid min-w-0 justify-items-center gap-1 text-center">
      <span>{ARCHIVE_FORMAT_LABELS[format]}</span>
      <span className="text-xs font-normal text-ds-text-muted [word-break:normal]" data-permission-badge={format}>
        {format === 'mhtml' ? T09A_COPY.T09A_PERM_BADGE_MHTML : T09A_COPY.T09A_PERM_BADGE_SITE_ONLY}
      </span>
    </span>
  )
}))

const SINGLE_FORMAT_HINTS: Record<SinglePageArchiveFormat, string> = {
  mhtml: 'Chrome 原生整页打包，原样保留图片与样式，可用 Chrome 或 Edge 离线打开。',
  html: 'SingleFile 风格单文件 HTML，去除脚本并内联样式与可见图片，电脑手机各浏览器都能直接打开。',
  markdown: '自动提取正文、元信息、标签与划线摘录为干净 .md 文件，最适合笔记软件（Obsidian/Notion）和喂给 AI。'
}

const controller = createArchiveSingleController(tabId, {
  extractDocument: extractLiveTabDocument,
  loadTagIndex: loadBookmarkTagIndex
})

function ArchivePage() {
  useEffect(() => scrollAreaRef(document.documentElement), [])
  const [archiveMode, setArchiveMode] = useState<'single' | 'bundle'>(initialArchiveMode)
  const state = useSyncExternalStore(controller.subscribe, controller.getState)
  const { error, library: libraryState, libraryError, libraryLoading, loading, result, source, syncToLibrary } = state
  const busy = state.saving
  const snapshotBusy = state.syncing
  const singleFormat = state.format
  const snapshotError = describeSyncFailure(state)
  const snapshotMessage = state.syncMessage
  const [deniedFormat, setDeniedFormat] = useState(singleFormat)
  if (state.denied && deniedFormat !== singleFormat) setDeniedFormat(singleFormat)

  useEffect(() => { void controller.loadSource() }, [])

  useEffect(() => {
    if (typeof chrome === 'undefined') return
    const refresh = () => { void controller.refreshLibrary() }
    const handleStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName === 'local' && Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.contentSnapshotIndex)) refresh()
    }
    const bookmarkEvents = [
      chrome.bookmarks?.onCreated,
      chrome.bookmarks?.onRemoved,
      chrome.bookmarks?.onChanged,
      chrome.bookmarks?.onMoved,
      chrome.bookmarks?.onChildrenReordered,
      chrome.bookmarks?.onImportEnded
    ]
    for (const eventTarget of bookmarkEvents) eventTarget?.addListener?.(refresh)
    chrome.storage?.onChanged?.addListener?.(handleStorageChanged)
    return () => {
      for (const eventTarget of bookmarkEvents) eventTarget?.removeListener?.(refresh)
      chrome.storage?.onChanged?.removeListener?.(handleStorageChanged)
    }
  }, [])

  async function returnToSource() {
    if (tabId === null) return
    try {
      const current = await getArchiveSourceTab(tabId)
      await chrome.tabs.update(tabId, { active: true })
      await chrome.windows.update(current.windowId, { focused: true })
    } catch (reason) {
      console.warn('[Curator] 返回离线存档来源标签页失败', reason)
      controller.reportError(reason instanceof ArchiveSourceTabError ? reason.message : '来源标签页无法打开，请重新发起存档。')
    }
  }

  async function openInBookmarkManager(bookmarkId: string) {
    if (!bookmarkId) return
    try {
      await openBookmarkManagerWorkspace({ bookmarkId })
    } catch (reason) {
      console.warn('[Curator] 打开书签管理定位失败', reason)
      controller.reportError('无法打开书签管理，请稍后重试。')
    }
  }

  function openOptions() {
    if (typeof chrome !== 'undefined' && chrome.runtime?.openOptionsPage) {
      void chrome.runtime.openOptionsPage()
      return
    }
    window.open(chrome.runtime.getURL('src/options/options.html'), '_blank', 'noopener')
  }

  const activeBookmarkId = libraryState.bookmarkId || state.bookmarkId
  const downloadCompleted = state.download?.status === 'completed'
  const statusTone = error || state.download?.status === 'failed' ? 'error' : 'neutral'
  const statusText = error || (loading
    ? '正在读取来源网页…'
    : busy
      ? '正在保存已加载的页面内容…'
      : state.notice || (state.download ? describeDownload(state.download) : archivePrivacyNote))
  const syncStatusPhase = snapshotError
    ? `sync-error:${snapshotError}`
    : snapshotBusy
      ? 'sync-busy'
      : snapshotMessage
        ? `sync-done:${snapshotMessage}`
        : 'sync-idle'
  const saveIconState = busy ? 'busy' : downloadCompleted && !error ? 'done' : 'idle'
  const statusIconState = statusTone === 'error' ? 'error' : loading || busy ? 'busy' : downloadCompleted ? 'saved' : 'idle'
  const syncIconState = snapshotError ? 'error' : snapshotBusy ? 'busy' : snapshotMessage ? 'done' : 'idle'
  const sourceLoadError = tabId !== null && !loading && !source && Boolean(error)

  const libraryStatusSummary = libraryError
    ? `书签库状态读取失败：${libraryError}`
    : libraryLoading
      ? '正在查询书签库与本地快照状态…'
      : !libraryState.available
        ? '书签库状态在当前预览环境不可用。'
        : libraryState.bookmarked
          ? `已收藏于「${libraryState.folderPath}」 · ${libraryState.hasSnapshot ? `已有本地快照${libraryState.snapshotExtractedAt ? `（${formatDateTime(libraryState.snapshotExtractedAt)}）` : ''}` : '暂无本地快照'}`
          : '未收藏 · 暂无本地快照'

  return <ThemeProvider>
    <InputCaretHost />
    <main className="mx-auto grid w-full min-w-0 max-w-3xl grid-cols-1 gap-5 px-4 py-7 sm:gap-6 sm:px-6 sm:py-12 text-ds-text-primary [overflow-wrap:anywhere]">
      <header className="grid gap-3 border-b border-ds-border-subtle pb-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="grid gap-1">
            <div className="flex items-center gap-2 text-xs font-medium text-ds-text-muted"><Icon name="ArchiveRestore" size={16} aria-hidden="true" />Curator</div>
            <h1 className="m-0 text-lg font-semibold leading-[1.3] tracking-[-0.02em] text-ds-text-primary">网页离线存档</h1>
          </div>
          <ToggleGroup
            slidingIndicator
            value={archiveMode}
            onValueChange={(vals) => {
              const next = vals[0]
              if (next === 'single' || next === 'bundle') setArchiveMode(next)
            }}
            items={ARCHIVE_MODE_ITEMS}
            aria-label="选择离线存档模式"
          />
        </div>
        <p className="m-0 text-[13px] leading-relaxed text-ds-text-secondary">
          {archiveMode === 'bundle'
            ? '把多个打开的标签页或整个书签文件夹整理排序，一键生成自带目录的单文件 HTML 或 Markdown 离线合集。'
            : '支持保存为 MHTML 完整包、独立单页 HTML 或干净 Markdown，离线也能永久查阅。'}
        </p>
      </header>
      {archiveMode === 'bundle' ? (
        <ArchiveBundlePanel />
      ) : tabId === null ? (
        <section aria-label="未指定来源网页">
          <ErrorState
            surface="card"
            tone="neutral"
            icon="ArchiveRestore"
            titleAs="h2"
            title="未找到来源网页"
            detail={error}
            actions={
              <>
                <Button variant="primary" size="sm" onClick={() => setArchiveMode('bundle')}>切换到多页带目录打包</Button>
                <Button variant="secondary" size="sm" onClick={openOptions}>打开设置</Button>
              </>
            }
          />
        </section>
      ) : sourceLoadError ? (
        <section aria-label="来源网页读取失败">
          <ErrorState
            surface="card"
            titleAs="h2"
            title="无法读取来源网页"
            detail={error}
            actions={
              <>
                <Button variant="primary" size="sm" disabled={busy || snapshotBusy || loading} onClick={() => void controller.loadSource()}>重新读取来源</Button>
                <Button variant="secondary" size="sm" onClick={openOptions}>打开设置</Button>
              </>
            }
          />
        </section>
      ) : (
        <>
          <Surface as="section" className="@container/source min-w-0 rounded-ds-lg bg-ds-surface-1 p-4 sm:p-6" aria-label="来源网页" aria-busy={loading}>
            <h2 className="m-0 min-h-[2lh] text-base font-semibold tracking-[-0.01em]" title={source?.title}>
              {source?.title ? (
                <span className="archive-source-reveal">{source.title}</span>
              ) : (
                <span className="grid gap-2 py-1" role="status">
                  <span className="sr-only">正在读取来源网页…</span>
                  <span className="curator-skeleton-shimmer block h-4 w-[78%] rounded-ds-xs bg-ds-surface-3" aria-hidden="true" />
                  <span className="curator-skeleton-shimmer block h-4 w-[52%] rounded-ds-xs bg-ds-surface-2" aria-hidden="true" />
                </span>
              )}
            </h2>
            <p className="m-0 mt-2 min-h-[2lh] font-mono text-xs text-ds-text-muted [overflow-wrap:anywhere]">
              {source?.url ? (
                <span className="archive-source-reveal">{source.url}</span>
              ) : loading && !source ? (
                <span className="grid gap-1 py-1" aria-hidden="true">
                  <span className="curator-skeleton-shimmer block h-3 w-[88%] rounded-ds-xs bg-ds-surface-2" />
                  <span className="curator-skeleton-shimmer block h-3 w-[44%] rounded-ds-xs bg-ds-surface-2" />
                </span>
              ) : (
                <span className="invisible select-none" aria-hidden="true">-</span>
              )}
            </p>
            <div className="mt-3">
              <StatusMessage
                lines={2}
                className="archive-library-status text-xs leading-relaxed text-ds-text-secondary"
                tone={libraryError ? 'error' : 'neutral'}
              >
                {libraryStatusSummary}
              </StatusMessage>
            </div>
            <div className="mt-3 grid gap-2 border-t border-ds-border-subtle pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-ds-text-secondary">存档格式</span>
                <ToggleGroup
                  slidingIndicator
                  value={singleFormat}
                  onValueChange={(vals) => {
                    const next = vals[0]
                    if (next === 'mhtml' || next === 'html' || next === 'markdown') controller.selectFormat(next)
                  }}
                  items={SINGLE_FORMAT_ITEMS}
                    disabled={busy}
                  className="max-w-full @max-[400px]/source:w-full"
                  itemClassName="text-balance [overflow-wrap:normal] [word-break:keep-all] @max-[400px]/source:min-w-0 @max-[400px]/source:flex-1 @max-[400px]/source:self-stretch @max-[400px]/source:px-1 @max-[400px]/source:text-xs"
                  aria-label="选择单页存档格式"
                />
              </div>
              <p className="m-0 text-xs leading-relaxed text-ds-text-muted">{SINGLE_FORMAT_HINTS[singleFormat]}</p>
                <StatusMessage
                  reserve={SINGLE_FORMATS.map((format) => describeArchivePermission(format, source?.url))}
                  className="text-xs leading-relaxed text-ds-text-secondary"
                  data-permission-description={singleFormat}
                >
                  {describeArchivePermission(singleFormat, source?.url)}
                </StatusMessage>
            </div>
            <div className="mt-3 border-t border-ds-border-subtle pt-3">
              <Checkbox
                id="archive-sync-library"
                checked={syncToLibrary}
                disabled={busy || snapshotBusy || (!libraryLoading && !libraryState.available)}
                labelClassName="cursor-pointer select-none items-center gap-2 text-sm text-ds-text-primary"
                label="保存时同步加入书签并生成本地可检索快照"
                onCheckedChange={(checked) => controller.setSyncToLibrary(Boolean(checked))}
              />
            </div>
            <p className="m-0 mt-3 text-[13px] leading-relaxed text-ds-text-secondary">保存前请在来源页展开或加载需要保留的内容，并保持来源标签页打开。脚本交互、流媒体和服务器功能无法离线运行。</p>
          </Surface>
          <div className="archive-actions grid grid-cols-2 gap-3">
            <Button variant="secondary" disabled={busy || snapshotBusy || loading} onClick={() => void controller.loadSource()}>重新读取来源</Button>
            <Button variant="secondary" disabled={!source} onClick={() => void returnToSource()}>回到来源网页</Button>
            <Button variant="secondary" disabled={!result || busy || snapshotBusy} onClick={() => void controller.downloadAgain()}>再次下载</Button>
            <Button variant="primary" disabled={busy || snapshotBusy || loading || !source} aria-busy={busy} onClick={() => void controller.save()}>
              <span className="t-icon-swap shrink-0" aria-hidden="true">
                <span className="t-icon" data-visible={saveIconState === 'idle'}>
                  <Icon name="Download" size={16} />
                </span>
                <span className="t-icon" data-visible={saveIconState === 'busy'}>
                  <Icon name="LoaderCircle" size={16} className={busy ? 'animate-spin motion-reduce:animate-none' : undefined} />
                </span>
                <span className="t-icon" data-visible={saveIconState === 'done'}>
                  <Icon name="Check" size={16} />
                </span>
              </span>
              <StableLabel text={busy ? '正在保存…' : result ? '重新保存网页' : '保存离线文件'} reserve={['保存离线文件', '重新保存网页', '正在保存…']} />
            </Button>
          </div>
          <StatusMessage lines={3} className="archive-status text-sm leading-relaxed text-ds-text-secondary" tone={statusTone}>
            <span className="flex items-start gap-2">
              <span className="t-icon-swap h-[1lh] shrink-0" aria-hidden="true">
                <span className="t-icon text-ds-danger-text" data-visible={statusIconState === 'error'}>
                  <Icon name="AlertTriangle" size={16} />
                </span>
                <span className="t-icon text-ds-text-muted" data-visible={statusIconState === 'busy'}>
                  <Icon name="LoaderCircle" size={16} className={statusIconState === 'busy' ? 'animate-spin motion-reduce:animate-none' : undefined} />
                </span>
                <span className="t-icon text-ds-success-text" data-visible={statusIconState === 'saved'}>
                  <Icon name="Check" size={16} />
                </span>
                <span className="t-icon text-ds-text-muted" data-visible={statusIconState === 'idle'}>
                  <Icon name="ArchiveRestore" size={16} />
                </span>
              </span>
              {/* motion-contract:allow-raw-status: animated by keyed .archive-status-copy */}
              <span key={statusText} className="archive-status-copy min-w-0 flex-1">
                {statusText}
              </span>
            </span>
          </StatusMessage>
            <MotionDisclosure open={state.denied}>
              <div className="grid gap-3" data-permission-denied-guide="">
                <p className="m-0 text-sm leading-relaxed text-ds-text-secondary">{T09A_COPY.T09A_PERM_DENIED_SWITCH_GUIDE}</p>
                <div className="flex flex-wrap gap-2">
                  {SINGLE_FORMATS.filter((format) => format !== deniedFormat).map((format) => (
                    <Button key={format} variant="secondary" size="sm" onClick={() => controller.selectFormat(format, true)}>
                      {ARCHIVE_SWITCH_LABELS[format]}
                    </Button>
                  ))}
                </div>
              </div>
            </MotionDisclosure>
            <div className="archive-sync-panel grid gap-3">
            <StatusMessage lines={3} className="archive-sync-status text-sm leading-relaxed text-ds-text-secondary" tone={snapshotError ? 'error' : 'neutral'}>
              <span className="flex items-start gap-2">
                <span className="t-icon-swap h-[1lh] shrink-0" aria-hidden="true">
                  <span className="t-icon text-ds-danger-text" data-visible={syncIconState === 'error'}>
                    <Icon name="AlertTriangle" size={16} />
                  </span>
                  <span className="t-icon text-ds-text-muted" data-visible={syncIconState === 'busy'}>
                    <Icon name="LoaderCircle" size={16} className={syncIconState === 'busy' ? 'animate-spin motion-reduce:animate-none' : undefined} />
                  </span>
                  <span className="t-icon text-ds-success-text" data-visible={syncIconState === 'done'}>
                    <Icon name="Check" size={16} />
                  </span>
                  <span className="t-icon text-ds-text-muted" data-visible={syncIconState === 'idle'}>
                    <Icon name="Bookmark" size={16} />
                  </span>
                </span>
                <span key={syncStatusPhase} className="archive-status-copy min-w-0 flex-1">
                  {snapshotError
                    ? snapshotError
                    : snapshotBusy
                      ? '正在同步加入书签并生成本地可检索快照…'
                      : snapshotMessage
                        ? snapshotMessage
                        : syncToLibrary
                          ? '保存离线文件后，将同步加入书签并生成本地可检索快照。'
                          : '勾选上方同步选项后，保存离线文件将自动加入书签并生成本地可检索快照。'}
                </span>
              </span>
            </StatusMessage>
            <div className="archive-sync-actions grid grid-cols-2 gap-3">
              <Button
                variant="secondary"
                size="sm"
                disabled={!activeBookmarkId || busy || snapshotBusy}
                onClick={() => void openInBookmarkManager(activeBookmarkId)}
              >
                在书签管理中查看
              </Button>
              <Button
                variant="secondary"
                size="sm"
                className={
                  snapshotError
                    ? 'opacity-100 transition-opacity duration-ds-fast ease-ds-standard motion-reduce:transition-none'
                    : 'opacity-0 pointer-events-none transition-opacity duration-ds-fast ease-ds-standard motion-reduce:transition-none'
                }
                aria-hidden={!snapshotError || undefined}
                tabIndex={snapshotError ? undefined : -1}
                disabled={!snapshotError || snapshotBusy || busy}
                onClick={() => void controller.retrySync()}
              >
                重试生成快照
              </Button>
            </div>
          </div>
        </>
      )}
    </main>
  </ThemeProvider>
}

createRoot(document.getElementById('archive-root')!).render(<ArchivePage />)
