import { createRoot } from 'react-dom/client'
import { useCallback, useEffect, useRef, useState } from 'react'
import '../styles/globals.css'
import './archive.css'
import { Button } from '../ui/base/Button'
import { Checkbox } from '../ui/base/Checkbox'
import { ErrorState } from '../ui/base/ErrorState'
import { StableLabel, StatusMessage } from '../ui/base/StatusMessage'
import { Surface } from '../ui/base/Surface'
import { Icon } from '../ui/icons/Icon'
import { ThemeProvider } from '../ui/theme/ThemeProvider'
import { STORAGE_KEYS } from '../shared/constants'
import { downloadBlobFile } from '../shared/download'
import { openBookmarkManagerWorkspace } from '../shared/extension-surfaces'
import { formatBytes, formatDateTime } from '../shared/format'
import {
  capturePageArchive,
  getArchiveSourceTab,
  getPageArchiveFilename,
  inspectArchiveSourceLibraryState,
  isArchiveBookmarkApiAvailable,
  parseArchiveTabId,
  requestArchiveSavePermissions,
  requestArchiveSnapshotOriginPermission,
  resolveArchiveSnapshotOriginPattern,
  syncArchiveSourceToLibrary,
  type ArchiveLibraryState,
  type ArchiveOriginPermissionDecision
} from './page-archive'
import { InputCaretHost } from '../ui/input-caret/InputCaretHost'

const tabId = parseArchiveTabId(new URLSearchParams(location.search).get('tabId'))
const archivePrivacyNote = '存档内容保存在下载文件中。该操作不使用 AI，也不上传到 Curator 服务。'

const INITIAL_LIBRARY_STATE: ArchiveLibraryState = {
  available: isArchiveBookmarkApiAvailable(),
  bookmarked: false,
  bookmarkId: '',
  bookmarkTitle: '',
  bookmarkUrl: '',
  folderPath: '',
  hasSnapshot: false,
  snapshotExtractedAt: null,
  snapshotHasFullText: false
}

function ArchivePage() {
  const [source, setSource] = useState<chrome.tabs.Tab | null>(null)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(tabId === null ? '未指定来源网页，请从 Curator 的页面存档入口打开。' : '')
  const [result, setResult] = useState<{ blob: Blob; filename: string } | null>(null)
  const [libraryState, setLibraryState] = useState<ArchiveLibraryState>(INITIAL_LIBRARY_STATE)
  const [libraryLoading, setLibraryLoading] = useState(false)
  const [libraryError, setLibraryError] = useState('')
  const [syncToLibrary, setSyncToLibrary] = useState(false)
  const [snapshotBusy, setSnapshotBusy] = useState(false)
  const [snapshotError, setSnapshotError] = useState('')
  const [snapshotMessage, setSnapshotMessage] = useState('')
  const [syncedBookmarkId, setSyncedBookmarkId] = useState('')
  const running = useRef(false)
  const snapshotRunning = useRef(false)
  const generation = useRef(0)
  const libraryGeneration = useRef(0)

  const refreshLibraryState = useCallback(async (rawUrl: string | undefined) => {
    const request = ++libraryGeneration.current
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
      setLibraryState({ ...INITIAL_LIBRARY_STATE, available: isArchiveBookmarkApiAvailable() })
      setLibraryError('')
      setLibraryLoading(false)
      return
    }
    if (!isArchiveBookmarkApiAvailable()) {
      setLibraryState({ ...INITIAL_LIBRARY_STATE, available: false })
      setLibraryError('')
      setLibraryLoading(false)
      return
    }
    setLibraryLoading(true)
    setLibraryError('')
    try {
      const next = await inspectArchiveSourceLibraryState(rawUrl)
      if (request !== libraryGeneration.current) return
      setLibraryState(next)
      if (next.available) {
        setSyncedBookmarkId(next.bookmarkId)
      }
    } catch (reason) {
      console.warn('[Curator] 读取离线存档书签库状态失败', reason)
      if (request === libraryGeneration.current) {
        setLibraryError(reason instanceof Error ? reason.message : '读取书签库状态失败。')
      }
    } finally {
      if (request === libraryGeneration.current) setLibraryLoading(false)
    }
  }, [])

  const loadSource = useCallback(async () => {
    if (tabId === null) return
    const request = ++generation.current
    setLoading(true)
    setError('')
    try {
      const tab = await getArchiveSourceTab(tabId)
      if (request === generation.current) setSource(tab)
    } catch (reason) {
      console.warn('[Curator] 读取离线存档来源页失败', reason)
      if (request === generation.current) setError(reason instanceof Error ? reason.message : '来源网页读取失败，请重试。')
    } finally {
      if (request === generation.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadSource()
    return () => { generation.current++ }
  }, [loadSource])

  useEffect(() => {
    const sourceUrl = source?.url
    void refreshLibraryState(sourceUrl)
    if (!sourceUrl || typeof chrome === 'undefined') {
      return () => { libraryGeneration.current++ }
    }

    const handleBookmarkEvent = () => {
      void refreshLibraryState(sourceUrl)
    }
    const handleStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName === 'local' && Object.prototype.hasOwnProperty.call(changes, STORAGE_KEYS.contentSnapshotIndex)) {
        void refreshLibraryState(sourceUrl)
      }
    }

    const bookmarkEvents = [
      chrome.bookmarks?.onCreated,
      chrome.bookmarks?.onRemoved,
      chrome.bookmarks?.onChanged,
      chrome.bookmarks?.onMoved,
      chrome.bookmarks?.onChildrenReordered,
      chrome.bookmarks?.onImportEnded
    ]
    for (const eventTarget of bookmarkEvents) eventTarget?.addListener?.(handleBookmarkEvent)
    chrome.storage?.onChanged?.addListener?.(handleStorageChanged)

    return () => {
      libraryGeneration.current++
      for (const eventTarget of bookmarkEvents) eventTarget?.removeListener?.(handleBookmarkEvent)
      chrome.storage?.onChanged?.removeListener?.(handleStorageChanged)
    }
  }, [source?.url, refreshLibraryState])

  const runLibrarySync = useCallback(async (
    targetTab: chrome.tabs.Tab,
    options: { existingBookmarkId?: string; originPermission?: ArchiveOriginPermissionDecision | null } = {}
  ) => {
    const targetUrl = String(targetTab.url || '').trim()
    if (!targetUrl || snapshotRunning.current) return
    snapshotRunning.current = true
    setSnapshotBusy(true)
    setSnapshotError('')
    setSnapshotMessage('')
    try {
      const syncResult = await syncArchiveSourceToLibrary({
        url: targetUrl,
        title: targetTab.title || '',
        existingBookmarkId: options.existingBookmarkId || syncedBookmarkId || libraryState.bookmarkId,
        originPermission: options.originPermission ?? null
      })
      if (syncResult.bookmarkId) {
        setSyncedBookmarkId(syncResult.bookmarkId)
      }
      if (syncResult.ok) {
        setSnapshotMessage(
          syncResult.bookmarkCreated
            ? `已存入「${syncResult.folderPath}」并生成本地可检索快照（可在弹窗中通过 has:snapshot 检索）。`
            : '已更新本地可检索快照（可在弹窗中通过 has:snapshot 检索）。'
        )
      } else {
        const bookmarkPrefix = syncResult.stage === 'snapshot' && syncResult.bookmarkCreated
          ? `书签已存入「${syncResult.folderPath}」，但本地快照生成失败：`
          : syncResult.stage === 'snapshot'
            ? '离线文件已保留，但本地快照生成失败：'
            : '离线文件已保留，但同步加入书签失败：'
        setSnapshotError(`${bookmarkPrefix}${syncResult.error}`)
      }
      await refreshLibraryState(targetUrl)
    } catch (reason) {
      console.warn('[Curator] 离线存档同步书签或快照失败', reason)
      setSnapshotError(reason instanceof Error ? reason.message : '本地快照同步失败，请点击重试。')
    } finally {
      snapshotRunning.current = false
      setSnapshotBusy(false)
    }
  }, [libraryState.bookmarkId, refreshLibraryState, syncedBookmarkId])

  async function save() {
    if (running.current || tabId === null) return
    const request = ++generation.current
    const snapshotOriginPattern = syncToLibrary ? resolveArchiveSnapshotOriginPattern(source?.url) : ''
    running.current = true
    setBusy(true)
    setError('')
    setSnapshotError('')
    setSnapshotMessage('')
    let capturedTab: chrome.tabs.Tab | null = null
    let originPermission: ArchiveOriginPermissionDecision | null = null
    try {
      const permissionResult = await requestArchiveSavePermissions(
        snapshotOriginPattern ? { snapshotOriginPattern } : {}
      )
      if (request !== generation.current) return
      if (!permissionResult.pageCaptureGranted) {
        setError('未授予页面存档权限。你可以再次点击保存并选择允许。')
        return
      }
      originPermission = permissionResult.snapshotOriginPermission
      const current = await getArchiveSourceTab(tabId)
      if (request !== generation.current) return
      setSource(current)
      const blob = await capturePageArchive(tabId)
      if (request !== generation.current) return
      const filename = getPageArchiveFilename(current.title || source?.title || '网页存档')
      setResult({ blob, filename })
      downloadBlobFile(filename, blob)
      capturedTab = current
    } catch (reason) {
      console.warn('[Curator] 网页离线存档保存失败', reason)
      if (request === generation.current) setError(reason instanceof Error ? reason.message : '保存失败，请重试。')
    } finally {
      running.current = false
      if (request === generation.current) setBusy(false)
    }

    if (capturedTab && syncToLibrary && request === generation.current) {
      await runLibrarySync(capturedTab, { originPermission })
    }
  }

  async function retrySnapshotSync() {
    if (snapshotRunning.current || busy) return
    const targetTab = source
    if (!targetTab?.url) {
      setSnapshotError('当前缺少有效的来源网页地址，请先重新读取来源。')
      return
    }
    const originPattern = resolveArchiveSnapshotOriginPattern(targetTab.url)
    let originPermission: ArchiveOriginPermissionDecision | null = null
    if (originPattern) {
      try {
        const granted = await requestArchiveSnapshotOriginPermission(originPattern)
        originPermission = { originPattern, granted }
      } catch (reason) {
        console.warn('[Curator] 离线存档申请站点权限失败', reason)
        setSnapshotError(reason instanceof Error ? reason.message : '申请站点权限失败，请重试。')
        return
      }
    }
    await runLibrarySync(targetTab, { originPermission })
  }

  async function returnToSource() {
    if (tabId === null) return
    try {
      const current = await getArchiveSourceTab(tabId)
      await chrome.tabs.update(tabId, { active: true })
      await chrome.windows.update(current.windowId, { focused: true })
    } catch (reason) {
      console.warn('[Curator] 返回离线存档来源标签页失败', reason)
      setError(reason instanceof Error ? reason.message : '来源标签页无法打开，请重新发起存档。')
    }
  }

  async function openInBookmarkManager(bookmarkId: string) {
    if (!bookmarkId) return
    try {
      await openBookmarkManagerWorkspace({ bookmarkId })
    } catch (reason) {
      console.warn('[Curator] 打开书签管理定位失败', reason)
      setError(reason instanceof Error ? reason.message : '无法打开书签管理，请稍后重试。')
    }
  }

  function openOptions() {
    if (typeof chrome !== 'undefined' && chrome.runtime?.openOptionsPage) {
      void chrome.runtime.openOptionsPage()
      return
    }
    window.open(chrome.runtime.getURL('src/options/options.html'), '_blank', 'noopener')
  }

  const activeBookmarkId = libraryState.bookmarkId || syncedBookmarkId
  const statusPhase = error ? `error:${error}` : loading ? 'loading' : busy ? 'busy' : result ? `saved:${result.filename}` : 'idle'
  const syncStatusPhase = snapshotError
    ? `sync-error:${snapshotError}`
    : snapshotBusy
      ? 'sync-busy'
      : snapshotMessage
        ? `sync-done:${snapshotMessage}`
        : 'sync-idle'
  const saveIconState = busy ? 'busy' : result && !error ? 'done' : 'idle'
  const statusIconState = error ? 'error' : loading || busy ? 'busy' : result ? 'saved' : 'idle'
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
    <main className="mx-auto grid w-full min-w-0 max-w-3xl gap-6 px-6 py-12 text-ds-text-primary [overflow-wrap:anywhere]">
      <header className="grid gap-2 border-b border-ds-border-subtle pb-5">
        <div className="flex items-center gap-2 text-xs font-medium text-ds-text-muted"><Icon name="ArchiveRestore" size={16} aria-hidden="true" />Curator</div>
        <h1 className="m-0 text-lg font-semibold leading-[1.3] tracking-[-0.02em] text-ds-text-primary">网页离线存档</h1>
        <p className="m-0 text-[13px] leading-relaxed text-ds-text-secondary">将已加载的页面、图片和样式保存为单个 MHTML 文件，可用 Chrome 或 Edge 离线打开。</p>
      </header>
      {tabId === null ? (
        <section aria-label="未指定来源网页">
          <ErrorState
            surface="card"
            tone="neutral"
            icon="ArchiveRestore"
            titleAs="h2"
            title="未找到来源网页"
            detail={error}
            actions={<Button variant="secondary" size="sm" onClick={openOptions}>打开设置</Button>}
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
                <Button variant="primary" size="sm" disabled={busy || loading} onClick={() => void loadSource()}>重新读取来源</Button>
                <Button variant="secondary" size="sm" onClick={openOptions}>打开设置</Button>
              </>
            }
          />
        </section>
      ) : (
        <>
          <Surface as="section" className="rounded-ds-lg border border-ds-border-subtle bg-ds-surface-1 p-6 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]" aria-label="来源网页" aria-busy={loading}>
            <h2 className="ds-scrollbar m-0 min-h-[2lh] max-h-[2lh] overflow-auto text-base font-semibold tracking-[-0.01em]" title={source?.title}>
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
            <p className="ds-scrollbar m-0 mt-2 min-h-[2lh] max-h-[2lh] overflow-auto font-mono text-xs text-ds-text-muted [overflow-wrap:anywhere]">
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
            <div className="mt-3 border-t border-ds-border-subtle pt-3">
              <StatusMessage
                lines={2}
                className="archive-library-status text-xs leading-relaxed text-ds-text-secondary"
                tone={libraryError ? 'error' : 'neutral'}
              >
                {libraryStatusSummary}
              </StatusMessage>
            </div>
            <div className="mt-3 border-t border-ds-border-subtle pt-3">
              <Checkbox
                id="archive-sync-library"
                checked={syncToLibrary}
                disabled={busy || snapshotBusy || (!libraryLoading && !libraryState.available)}
                labelClassName="cursor-pointer select-none items-center gap-2 text-sm text-ds-text-primary"
                label="保存时同步加入书签并生成本地可检索快照"
                onCheckedChange={(checked) => {
                  setSyncToLibrary(Boolean(checked))
                  setSnapshotError('')
                  setSnapshotMessage('')
                }}
              />
            </div>
            <p className="m-0 mt-3 border-t border-ds-border-subtle pt-3 text-[13px] leading-relaxed text-ds-text-secondary">保存前请在来源页展开或加载需要保留的内容，并保持来源标签页打开。脚本交互、流媒体和服务器功能无法离线运行。</p>
          </Surface>
          <div className="archive-actions grid grid-cols-2 gap-3">
            <Button variant="primary" disabled={busy || loading || !source} aria-busy={busy} onClick={() => void save()}>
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
            <Button variant="secondary" disabled={busy || loading} onClick={() => void loadSource()}>重新读取来源</Button>
            <Button variant="secondary" disabled={!source} onClick={() => void returnToSource()}>回到来源网页</Button>
            <Button variant="secondary" disabled={!result} onClick={() => { if (result) downloadBlobFile(result.filename, result.blob) }}>再次下载</Button>
          </div>
          <StatusMessage lines={3} className="archive-status text-sm leading-relaxed text-ds-text-secondary" tone={error ? 'error' : 'neutral'}>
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
              <span key={statusPhase} className="archive-status-copy min-w-0 flex-1">
                {error
                  ? error
                  : loading
                    ? '正在读取来源网页…'
                    : busy
                      ? '正在保存已加载的页面内容…'
                      : result
                        ? `离线文件已生成：${result.filename}（${formatBytes(result.blob.size)}）。`
                        : archivePrivacyNote}
              </span>
            </span>
          </StatusMessage>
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
                className={snapshotError ? undefined : 'invisible pointer-events-none'}
                aria-hidden={!snapshotError || undefined}
                tabIndex={snapshotError ? undefined : -1}
                disabled={!snapshotError || snapshotBusy || busy}
                onClick={() => void retrySnapshotSync()}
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
