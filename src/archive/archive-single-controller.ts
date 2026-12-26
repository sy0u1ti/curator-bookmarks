import { getEffectiveBookmarkTags, type loadBookmarkTagIndex, type BookmarkTagRecord } from '../shared/bookmark-tags.js'
import { buildOriginPatternForLiveTab, type extractLiveTabDocument, type LiveTabExtractedDocument } from '../shared/live-tab-capture.js'
import { formatCopyTemplate, isSameArchivePageUrl } from './archive-bundle-helpers.js'
import {
  buildSinglePageMarkdownArchive,
  buildSinglePageReaderHtmlArchive,
  getArchiveFilenameForFormat,
  type SinglePageArchiveFormat
} from './archive-formats.js'
import { ARCHIVE_FORMAT_LABELS, T09A_COPY, describePermissionDenial, type ArchiveDownloadState } from './archive-single-copy.js'
import { startArchiveDownload } from './archive-single-download.js'
import { inspectMhtmlSource, isAuthorizedArchivePage } from './archive-single-source.js'
import {
  ArchiveSourceChangedError,
  ArchiveSourceTabError,
  capturePageArchive,
  getArchiveSourceTab,
  getPageArchiveFilename,
  inspectArchiveSourceLibraryState,
  isArchiveBookmarkApiAvailable,
  requestArchiveSnapshotOriginPermission,
  requestSinglePageArchivePermission,
  syncArchiveSourceToLibrary,
  type ArchiveLibraryState,
  type ArchiveOriginPermissionDecision,
  type SinglePageArchivePermission
} from './page-archive.js'

interface ArchiveFile {
  blob: Blob
  filename: string
}

interface ArchiveSingleState {
  format: SinglePageArchiveFormat
  source: chrome.tabs.Tab | null
  loading: boolean
  saving: boolean
  syncing: boolean
  error: string
  denied: boolean
  notice: string
  result: ArchiveFile | null
  download: ArchiveDownloadState | null
  library: ArchiveLibraryState
  libraryLoading: boolean
  libraryError: string
  bookmarkId: string
  syncToLibrary: boolean
  syncFailure: { savedFolder: string } | null
  syncMessage: string
}

const defaultDeps = {
  getSourceTab: getArchiveSourceTab,
  requestPermission: requestSinglePageArchivePermission,
  requestSitePermission: requestArchiveSnapshotOriginPermission,
  captureMhtml: capturePageArchive,
  inspectLibrary: inspectArchiveSourceLibraryState,
  syncLibrary: syncArchiveSourceToLibrary,
  startDownload: startArchiveDownload
}

function emptyLibrary(): ArchiveLibraryState {
  return {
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
}

/** Runs one save or retry at a time and drops feedback once the page or format it belongs to is gone. */
export function createArchiveSingleController(
  tabId: number | null,
  provided: Partial<typeof defaultDeps> & {
    extractDocument: typeof extractLiveTabDocument
    loadTagIndex: typeof loadBookmarkTagIndex
  }
) {
  const deps = { ...defaultDeps, ...provided }
  const listeners = new Set<() => void>()
  let state: ArchiveSingleState = {
    format: 'mhtml',
    source: null,
    loading: false,
    saving: false,
    syncing: false,
    error: tabId === null ? '未指定来源网页，请从 Curator 的页面存档入口打开。' : '',
    denied: false,
    notice: '',
    result: null,
    download: null,
    library: emptyLibrary(),
    libraryLoading: false,
    libraryError: '',
    bookmarkId: '',
    syncToLibrary: false,
    syncFailure: null,
    syncMessage: ''
  }
  let running = false
  let view = 0
  let loadRequest = 0
  let libraryRequest = 0
  let downloadRequest = 0

  function update(patch: Partial<ArchiveSingleState>): void {
    state = { ...state, ...patch }
    for (const listener of listeners) listener()
  }

  function resetFeedback(patch: Partial<ArchiveSingleState>): void {
    view += 1
    update({ error: '', denied: false, notice: '', result: null, download: null, syncFailure: null, syncMessage: '', ...patch })
  }

  async function refreshLibrary(): Promise<void> {
    const request = ++libraryRequest
    const url = state.source?.url
    if (!url) return
    update({ libraryLoading: true, libraryError: '' })
    try {
      const library = await deps.inspectLibrary(url)
      if (request === libraryRequest) update({ library, bookmarkId: library.available ? library.bookmarkId : state.bookmarkId })
    } catch (error) {
      console.warn('[Curator] 读取离线存档书签库状态失败', error)
      if (request === libraryRequest) update({ libraryError: '读取书签库状态失败。' })
    } finally {
      if (request === libraryRequest) update({ libraryLoading: false })
    }
  }

  async function reloadSource(messageAfterwards: string): Promise<void> {
    if (tabId === null) return
    const request = ++loadRequest
    update({ loading: true, error: '', denied: false, notice: '' })
    try {
      const tab = await deps.getSourceTab(tabId)
      if (request !== loadRequest) return
      if (!isAuthorizedArchivePage(state.source?.url || '', tab.url || '')) {
        resetFeedback({ library: emptyLibrary(), libraryLoading: false, libraryError: '', bookmarkId: '' })
      }
      update({ source: tab, error: messageAfterwards })
      void refreshLibrary()
    } catch (error) {
      console.warn('[Curator] 读取离线存档来源页失败', error)
      if (request === loadRequest) {
        update({ error: error instanceof ArchiveSourceTabError ? error.message : '来源网页读取失败，请重试。' })
      }
    } finally {
      if (request === loadRequest) update({ loading: false })
    }
  }

  async function requireSamePage(url: string): Promise<chrome.tabs.Tab> {
    const tab = await deps.getSourceTab(tabId as number)
    if (!isAuthorizedArchivePage(url, tab.url || '')) throw new ArchiveSourceChangedError('Source tab shows another page')
    return tab
  }

  async function buildDocumentFile(tab: chrome.tabs.Tab, url: string, page: LiveTabExtractedDocument): Promise<ArchiveFile> {
    const tagIndex = await deps.loadTagIndex().catch((error: unknown) => {
      console.warn('[Curator] 读取离线存档标签失败', error)
      return null
    })
    const records = Object.values(tagIndex?.records || {}) as BookmarkTagRecord[]
    const matching = records.filter((record) => isSameArchivePageUrl(record.url, url))
    const tagRecord = matching.find((record) => record.bookmarkId === state.library.bookmarkId) || matching[0]
    const chapter = {
      id: `tab-${tabId}`,
      title: page.title || tab.title || '网页存档',
      url: page.finalUrl,
      author: page.author,
      publishedTime: page.publishedTime,
      folderPath: isSameArchivePageUrl(state.library.bookmarkUrl, url) ? state.library.folderPath : undefined,
      tags: tagRecord ? getEffectiveBookmarkTags(tagRecord) : [],
      summary: page.description || tagRecord?.summary || '',
      notes: tagRecord?.notes || '',
      markdownBody: page.markdownBody || page.mainText,
      mainText: page.mainText,
      archivedAt: new Date()
    }
    const isHtml = state.format === 'html'
    const content = isHtml
      ? page.standaloneHtml || buildSinglePageReaderHtmlArchive(chapter)
      : buildSinglePageMarkdownArchive(chapter)
    return {
      blob: new Blob([content], { type: isHtml ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8' }),
      filename: getArchiveFilenameForFormat(chapter.title, isHtml ? 'html' : 'markdown', chapter.archivedAt)
    }
  }

  async function captureFile(url: string): Promise<ArchiveFile> {
    const tab = await requireSamePage(url)
    let file: ArchiveFile
    if (state.format === 'mhtml') {
      const blob = await deps.captureMhtml(tabId as number)
      const origin = await inspectMhtmlSource(blob, url)
      if (origin === 'changed') throw new ArchiveSourceChangedError('MHTML belongs to another page')
      if (origin === 'invalid') throw new Error('MHTML source headers are not valid')
      file = { blob, filename: getPageArchiveFilename(tab.title || '网页存档') }
    } else {
      const page = await deps.extractDocument({
        tabId: tabId as number,
        url,
        title: tab.title || '',
        includeStandaloneHtml: state.format === 'html'
      })
      if (!isAuthorizedArchivePage(url, page.finalUrl)) throw new ArchiveSourceChangedError('Page text belongs to another page')
      file = await buildDocumentFile(tab, url, page)
    }
    await requireSamePage(url)
    return file
  }

  async function reportCaptureFailure(url: string, error: unknown): Promise<void> {
    console.warn('[Curator] 网页离线存档保存失败', error)
    let cause = error
    if (!(cause instanceof ArchiveSourceChangedError) && !(cause instanceof ArchiveSourceTabError)) {
      try {
        await requireSamePage(url)
      } catch (sourceError) {
        cause = sourceError
      }
    }
    if (cause instanceof ArchiveSourceChangedError) await reloadSource(T09A_COPY.T09A_SOURCE_CHANGED_ABORT)
    else update({ error: cause instanceof ArchiveSourceTabError ? cause.message : T09A_COPY.T09A_CAPTURE_FAILED })
  }

  function deliver(file: ArchiveFile): Promise<boolean> {
    const request = ++downloadRequest
    const startedView = view
    return deps.startDownload(file.filename, file.blob, (download) => {
      if (request === downloadRequest && startedView === view) update({ download })
    })
  }

  async function writeToLibrary(url: string, originPermission: ArchiveOriginPermissionDecision | null, savedFolder: string): Promise<void> {
    const startedView = view
    let failedFolder = savedFolder
    let message = ''
    try {
      const tab = await requireSamePage(url)
      if (startedView !== view) return
      const result = await deps.syncLibrary({
        url,
        title: tab.title || '',
        tabId,
        existingBookmarkId: state.bookmarkId,
        originPermission
      })
      if (result.bookmarkCreated) failedFolder = result.folderPath
      if (result.ok) {
        message = result.bookmarkCreated
          ? `已存入「${result.folderPath}」并生成本地可检索快照（可在弹窗中通过 has:snapshot 检索）。`
          : '已更新本地可检索快照（可在弹窗中通过 has:snapshot 检索）。'
      }
      if (startedView === view && result.bookmarkId) update({ bookmarkId: result.bookmarkId })
    } catch (error) {
      console.warn('[Curator] 离线存档同步书签或快照失败', error)
    }
    if (startedView === view) update({ syncMessage: message, syncFailure: message ? null : { savedFolder: failedFolder } })
    await refreshLibrary()
  }

  async function save(): Promise<void> {
    if (running || state.loading || !state.source) return
    running = true
    const url = state.source.url || ''
    update({ saving: true, error: '', denied: false, notice: '', download: null, syncFailure: null, syncMessage: '' })
    try {
      if (!url) {
        await reloadSource(T09A_COPY.T09A_SOURCE_CHANGED_ABORT)
        return
      }
      let permission: SinglePageArchivePermission
      try {
        permission = await deps.requestPermission(state.format, url, state.syncToLibrary)
      } catch (error) {
        console.warn('[Curator] 离线存档申请权限失败', error)
        update({ error: T09A_COPY.T09A_PERM_API_ERROR })
        return
      }
      if (permission.denied) {
        update({ error: describePermissionDenial(permission.denied, url), denied: true })
        return
      }
      let file: ArchiveFile
      try {
        file = await captureFile(url)
      } catch (error) {
        await reportCaptureFailure(url, error)
        return
      }
      update({ result: file })
      const started = await deliver(file)
      if (!started || !state.syncToLibrary) return
      update({ saving: false, syncing: true })
      await writeToLibrary(url, permission.originPermission, '')
    } finally {
      running = false
      update({ saving: false, syncing: false })
    }
  }

  async function retrySync(): Promise<void> {
    const failure = state.syncFailure
    const url = state.source?.url || ''
    if (running || state.loading || !failure || !url) return
    running = true
    const startedView = view
    update({ syncing: true, syncFailure: null, syncMessage: '' })
    const restoreFailure = () => { if (startedView === view) update({ syncFailure: failure }) }
    try {
      const originPattern = buildOriginPatternForLiveTab(url)
      if (!await deps.requestSitePermission(originPattern)) {
        restoreFailure()
        return
      }
      if (startedView !== view) return
      await requireSamePage(url)
      if (startedView !== view) return
      await writeToLibrary(url, { originPattern, granted: true }, failure.savedFolder)
    } catch (error) {
      console.warn('[Curator] 重试生成离线存档快照失败', error)
      if (startedView === view && error instanceof ArchiveSourceChangedError) await reloadSource(T09A_COPY.T09A_SOURCE_CHANGED_ABORT)
      else restoreFailure()
    } finally {
      running = false
      update({ syncing: false })
    }
  }

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    loadSource: async () => { if (!running) await reloadSource('') },
    refreshLibrary,
    save,
    retrySync,
    selectFormat(format: SinglePageArchiveFormat, fromDenial = false) {
      if (state.saving || format === state.format) return
      const notice = fromDenial ? formatCopyTemplate(T09A_COPY.T09A_SWITCHED_FORMAT_HINT, { format: ARCHIVE_FORMAT_LABELS[format] }) : ''
      resetFeedback({ format, notice })
    },
    setSyncToLibrary(syncToLibrary: boolean) {
      if (!running) update({ syncToLibrary, syncFailure: null, syncMessage: '' })
    },
    async downloadAgain() {
      if (running || !state.result) return
      update({ error: '', denied: false, notice: '' })
      await deliver(state.result)
    },
    reportError: (error: string) => update({ error, denied: false, notice: '' })
  }
}
