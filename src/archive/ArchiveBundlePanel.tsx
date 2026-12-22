import { scrollAreaRef } from '../ui/base/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '../ui/base/Button'
import { Checkbox } from '../ui/base/Checkbox'
import { Input } from '../ui/base/Input'
import { Select, type SelectOption } from '../ui/base/Select'
import { StableLabel, StatusMessage } from '../ui/base/StatusMessage'
import { Surface } from '../ui/base/Surface'
import { ToggleGroup } from '../ui/base/ToggleGroup'
import { Icon } from '../ui/icons/Icon'
import { RollingNumber } from '../ui/motion/RollingNumber'
import { extractBookmarkData } from '../shared/bookmark-tree'
import { getBookmarkTree } from '../shared/bookmarks-api'
import { getEffectiveBookmarkTags, loadBookmarkTagIndex, normalizeBookmarkTagUrl } from '../shared/bookmark-tags'
import { loadContentSnapshotIndex, readContentSnapshotFullTexts } from '../shared/content-snapshots'
import { downloadBlobFile } from '../shared/download'
import { formatBytes } from '../shared/format'
import {
  buildOriginPatternForLiveTab,
  extractLiveTabDocument
} from '../shared/live-tab-capture'
import { extractDomain } from '../shared/text'
import {
  buildMultiPageHtmlBundle,
  buildMultiPageMarkdownBundle,
  getArchiveFilenameForFormat,
  type ArchiveChapterInput,
  type BundleArchiveFormat
} from './archive-formats'

type BundleSourceMode = 'open-tabs' | 'bookmark-folder'

interface BundleDraftItem {
  id: string
  title: string
  url: string
  selected: boolean
  sourceKind: 'open-tab' | 'bookmark'
  tabId?: number
  bookmarkId?: string
  folderPath?: string
  hasLocalSnapshot?: boolean
}

interface FolderOptionRecord {
  id: string
  path: string
  bookmarkCount: number
}

const SOURCE_ITEMS = [
  { value: 'open-tabs', label: '当前打开标签页' },
  { value: 'bookmark-folder', label: '书签文件夹' }
]

const FORMAT_ITEMS = [
  { value: 'bundle-html', label: '单文件 HTML' },
  { value: 'bundle-markdown', label: '合集 Markdown' }
]

function queryCurrentWindowHttpTabs(): Promise<chrome.tabs.Tab[]> {
  if (typeof chrome === 'undefined' || typeof chrome.tabs?.query !== 'function') {
    return Promise.resolve([])
  }
  return new Promise((resolve) => {
    chrome.tabs.query({ currentWindow: true }, (tabs) => {
      if (chrome.runtime?.lastError || !Array.isArray(tabs)) {
        resolve([])
        return
      }
      resolve(
        tabs.filter((tab) =>
          Number.isInteger(tab.id) &&
          typeof tab.url === 'string' &&
          /^https?:\/\//i.test(tab.url)
        )
      )
    })
  })
}

function requestOriginsInGesture(origins: string[]): Promise<boolean> {
  const unique = Array.from(new Set(origins.filter(Boolean)))
  if (!unique.length || typeof chrome === 'undefined' || typeof chrome.permissions?.request !== 'function') {
    return Promise.resolve(true)
  }
  return new Promise((resolve) => {
    chrome.permissions.request({ origins: unique }, (granted) => {
      resolve(Boolean(!chrome.runtime?.lastError && granted))
    })
  })
}

function requestTabsPermissionInGesture(): Promise<boolean> {
  if (typeof chrome === 'undefined' || typeof chrome.permissions?.request !== 'function') {
    return Promise.resolve(true)
  }
  return new Promise((resolve) => {
    chrome.permissions.request({ permissions: ['tabs'] }, (granted) => {
      resolve(Boolean(!chrome.runtime?.lastError && granted))
    })
  })
}

export function ArchiveBundlePanel() {
  const [sourceMode, setSourceMode] = useState<BundleSourceMode>('open-tabs')
  const [format, setFormat] = useState<BundleArchiveFormat>('bundle-html')
  const [bundleTitle, setBundleTitle] = useState('网页归档合集')
  const [items, setItems] = useState<BundleDraftItem[]>([])
  const [folders, setFolders] = useState<FolderOptionRecord[]>([])
  const [selectedFolderId, setSelectedFolderId] = useState('')
  const [loading, setLoading] = useState(false)
  const [building, setBuilding] = useState(false)
  const [progressText, setProgressText] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ filename: string; bytes: number; count: number; fallbackCount: number } | null>(null)
  const [needsTabsPermission, setNeedsTabsPermission] = useState(false)
  const folderCatalogRef = useRef<{
    folders: FolderOptionRecord[]
    bookmarksByFolderId: Map<string, BundleDraftItem[]>
  } | null>(null)

  const applySelectedFolderItems = useCallback((folderId: string) => {
    const catalog = folderCatalogRef.current
    if (!catalog || !folderId) {
      setItems([])
      return
    }
    const chosen = catalog.folders.find((f) => f.id === folderId)
    if (chosen) {
      setBundleTitle(chosen.path.split('/').pop()?.trim() || chosen.path)
    }
    setItems((catalog.bookmarksByFolderId.get(folderId) || []).map((item) => ({ ...item })))
  }, [])

  const loadOpenTabs = useCallback(async (requestPermissionIfNeeded = false) => {
    setLoading(true)
    setError('')
    setResult(null)
    try {
      if (requestPermissionIfNeeded) {
        await requestTabsPermissionInGesture()
      }
      const tabs = await queryCurrentWindowHttpTabs()
      if (tabs.length === 0) {
        setNeedsTabsPermission(true)
        setItems([])
      } else {
        setNeedsTabsPermission(false)
        setItems(
          tabs.map((tab) => ({
            id: `tab-${tab.id}`,
            title: String(tab.title || tab.url || '未命名页面').trim(),
            url: String(tab.url || '').trim(),
            selected: true,
            sourceKind: 'open-tab',
            tabId: tab.id
          }))
        )
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '读取当前窗口标签页失败。')
    } finally {
      setLoading(false)
    }
  }, [])

  const loadFolderOptions = useCallback(async () => {
    setLoading(true)
    setError('')
    setResult(null)
    try {
      const [tree, snapshotIndex] = await Promise.all([
        getBookmarkTree(),
        loadContentSnapshotIndex()
      ])
      const root = tree[0]
      if (!root) {
        folderCatalogRef.current = null
        setFolders([])
        setSelectedFolderId('')
        setItems([])
        return
      }
      const extracted = extractBookmarkData(root)
      const bookmarksByFolderId = new Map<string, BundleDraftItem[]>()
      for (const bm of extracted.bookmarks) {
        if (!/^https?:\/\//i.test(bm.url)) continue
        const bucket = bookmarksByFolderId.get(bm.parentId) || []
        bucket.push({
          id: `bm-${bm.id}`,
          title: String(bm.title || bm.url).trim(),
          url: bm.url,
          selected: true,
          sourceKind: 'bookmark',
          bookmarkId: bm.id,
          folderPath: bm.path,
          hasLocalSnapshot: Boolean(snapshotIndex.records[bm.id]?.hasFullText || snapshotIndex.records[bm.id]?.summary)
        })
        bookmarksByFolderId.set(bm.parentId, bucket)
      }
      const list: FolderOptionRecord[] = extracted.folders
        .map((folder) => ({
          id: folder.id,
          path: folder.path || folder.title || '未命名文件夹',
          bookmarkCount: bookmarksByFolderId.get(folder.id)?.length || 0
        }))
        .filter((folder) => folder.bookmarkCount > 0)
      folderCatalogRef.current = { folders: list, bookmarksByFolderId }
      setFolders(list)
      setSelectedFolderId((prevId) => {
        const nextId = prevId && list.some((f) => f.id === prevId) ? prevId : (list[0]?.id || '')
        if (nextId) {
          const chosen = list.find((f) => f.id === nextId)
          if (chosen) setBundleTitle(chosen.path.split('/').pop()?.trim() || chosen.path)
          setItems((bookmarksByFolderId.get(nextId) || []).map((item) => ({ ...item })))
        } else {
          setItems([])
        }
        return nextId
      })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '读取书签文件夹失败。')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (sourceMode === 'open-tabs') {
      void loadOpenTabs(false)
    } else {
      void loadFolderOptions()
    }
  }, [sourceMode, loadOpenTabs, loadFolderOptions])

  const folderSelectOptions: SelectOption[] = useMemo(
    () => folders.map((f) => ({ value: f.id, label: `${f.path}（${f.bookmarkCount} 条）` })),
    [folders]
  )

  const selectedItems = useMemo(() => items.filter((item) => item.selected), [items])

  const handleToggleAll = () => {
    const allSelected = items.length > 0 && selectedItems.length === items.length
    setItems((prev) => prev.map((item) => ({ ...item, selected: !allSelected })))
  }

  const handleMove = (index: number, delta: -1 | 1) => {
    setItems((prev) => {
      const target = index + delta
      if (target < 0 || target >= prev.length) return prev
      const next = [...prev]
      const [moved] = next.splice(index, 1)
      next.splice(target, 0, moved)
      return next
    })
  }

  const handleRemove = (id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id))
  }

  const handleRename = (id: string, nextTitle: string) => {
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, title: nextTitle } : item)))
  }

  const handleBuildBundle = async () => {
    if (building || selectedItems.length === 0) return
    setBuilding(true)
    setError('')
    setResult(null)
    setProgressText(`准备打包 ${selectedItems.length} 篇页面…`)

    try {
      // Request site origins synchronously in the click gesture for open-tab captures.
      if (sourceMode === 'open-tabs') {
        const origins = selectedItems
          .map((item) => buildOriginPatternForLiveTab(item.url))
          .filter(Boolean)
        await requestOriginsInGesture(origins)
      }

      const [tagIndex, snapshotIndex] = await Promise.all([
        loadBookmarkTagIndex(),
        loadContentSnapshotIndex()
      ])

      const tagByUrl = new Map(
        Object.values(tagIndex.records).map((rec) => [normalizeBookmarkTagUrl(rec.url), rec] as const)
      )
      const idbRefs: string[] = []
      for (const item of selectedItems) {
        if (item.bookmarkId) {
          const snap = snapshotIndex.records[item.bookmarkId]
          if (snap?.fullTextStorage === 'idb') {
            const ref = String(snap.fullTextRef || snap.snapshotId || '').trim()
            if (ref) idbRefs.push(ref)
          }
        }
      }
      const idbFullTextMap = idbRefs.length > 0
        ? await readContentSnapshotFullTexts(idbRefs)
        : new Map<string, string>()

      const chapters: ArchiveChapterInput[] = []
      let fallbackCount = 0

      for (let i = 0; i < selectedItems.length; i += 1) {
        const item = selectedItems[i]
        setProgressText(`正在采集第 ${i + 1} / ${selectedItems.length} 篇：${item.title.slice(0, 24)}…`)
        const tagRec = (item.bookmarkId ? tagIndex.records[item.bookmarkId] : null) ||
          tagByUrl.get(normalizeBookmarkTagUrl(item.url)) ||
          null
        const tags = tagRec ? getEffectiveBookmarkTags(tagRec) : []

        if (item.sourceKind === 'open-tab' && typeof item.tabId === 'number') {
          try {
            const liveDoc = await extractLiveTabDocument({
              tabId: item.tabId,
              url: item.url,
              title: item.title,
              requireOriginPermission: false,
              includeStandaloneHtml: false
            })
            chapters.push({
              id: item.id,
              title: item.title.trim() || liveDoc.title || item.url,
              url: liveDoc.finalUrl || item.url,
              author: liveDoc.author,
              publishedTime: liveDoc.publishedTime,
              tags,
              summary: liveDoc.description || tagRec?.summary || '',
              notes: tagRec?.notes || '',
              markdownBody: liveDoc.markdownBody || liveDoc.mainText,
              mainText: liveDoc.mainText
            })
            continue
          } catch {
            fallbackCount += 1
          }
        }

        const snapRec = item.bookmarkId ? snapshotIndex.records[item.bookmarkId] : null
        const fullText = snapRec
          ? (snapRec.fullTextStorage === 'local'
              ? String(snapRec.fullText || '')
              : snapRec.fullTextStorage === 'idb'
                ? String(idbFullTextMap.get(String(snapRec.fullTextRef || snapRec.snapshotId || '')) || '')
                : '')
          : ''
        if (!fullText && item.sourceKind === 'bookmark') {
          fallbackCount += 1
        }
        chapters.push({
          id: item.id,
          title: item.title.trim() || item.url,
          url: item.url,
          folderPath: item.folderPath,
          tags,
          summary: tagRec?.summary || snapRec?.summary || '',
          notes: tagRec?.notes || '',
          mainText: fullText
        })
      }

      const now = new Date()
      const content = format === 'bundle-html'
        ? buildMultiPageHtmlBundle(bundleTitle, chapters, now)
        : buildMultiPageMarkdownBundle(bundleTitle, chapters, now)
      const mime = format === 'bundle-html' ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8'
      const blob = new Blob([content], { type: mime })
      const filename = getArchiveFilenameForFormat(bundleTitle, format, now)
      downloadBlobFile(filename, blob)
      setResult({ filename, bytes: blob.size, count: chapters.length, fallbackCount })
      setProgressText('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '打包归档合集失败，请重试。')
      setProgressText('')
    } finally {
      setBuilding(false)
    }
  }

  return (
    <Surface as="section" className="@container/bundle grid min-w-0 grid-cols-1 gap-5 rounded-ds-lg bg-ds-surface-1 p-4 sm:p-6" aria-label="多页带目录打包归档">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="shrink-0 text-xs font-medium text-ds-text-secondary">打包来源</span>
          <ToggleGroup
            slidingIndicator
            value={sourceMode}
            onValueChange={(vals) => {
              const next = vals[0]
              if (next === 'open-tabs' || next === 'bookmark-folder') {
                setResult(null)
                setError('')
                setSourceMode(next)
              }
            }}
            items={SOURCE_ITEMS}
            className="max-w-full @max-[360px]/bundle:w-full"
            itemClassName="whitespace-nowrap @max-[360px]/bundle:px-1"
            aria-label="选择打包来源"
          />
        </div>
        <span className="text-xs text-ds-text-muted">导出前支持勾选、改章节名和上下调整顺序</span>
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-3">
        <div className="grid grid-cols-1 gap-3 @min-[500px]/bundle:grid-cols-2">
          <label className="grid gap-1 text-xs font-medium text-ds-text-secondary">
            <span>合集标题</span>
            <Input
              id="archive-bundle-title"
              value={bundleTitle}
              onChange={(event) => setBundleTitle(event.target.value)}
              placeholder="例如：架构研究资料合集"
            />
          </label>
          <div className="grid gap-1 text-xs font-medium text-ds-text-secondary">
            <span>导出格式</span>
            <ToggleGroup
              slidingIndicator
              value={format}
              onValueChange={(vals) => {
                const next = vals[0]
                if (next === 'bundle-html' || next === 'bundle-markdown') {
                  setFormat(next)
                  setResult(null)
                }
              }}
              items={FORMAT_ITEMS}
              className="grid h-9 w-full grid-cols-2"
              itemClassName="justify-center whitespace-nowrap px-1 text-xs"
              aria-label="选择合集导出格式"
            />
          </div>
        </div>

        {sourceMode === 'bookmark-folder' ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-ds-text-secondary">选择文件夹</span>
            <Select
              id="archive-bundle-folder-select"
              ariaLabel="选择要打包的书签文件夹"
              value={selectedFolderId}
              options={folderSelectOptions.length ? folderSelectOptions : [{ value: '', label: '暂无可用文件夹' }]}
              onValueChange={(nextId) => {
                const resolved = String(nextId || '')
                setSelectedFolderId(resolved)
                setResult(null)
                setError('')
                applySelectedFolderItems(resolved)
              }}
              className="min-w-0 flex-[1_1_220px]"
            />
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-ds-text-muted">
              {needsTabsPermission
                ? '尚未读取到其他标签页，点击右侧按钮授权读取当前窗口标签页列表。'
                : `已发现当前窗口 ${items.length} 个普通网页标签页，导出前可勾选、改名或调整顺序。`}
            </span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={loading || building}
              onClick={() => void loadOpenTabs(true)}
            >
              <Icon name="RefreshCw" size={13} aria-hidden="true" />
              <StableLabel
                text={needsTabsPermission ? '授权并读取标签页' : '刷新标签页列表'}
                reserve={['授权并读取标签页', '刷新标签页列表']}
              />
            </Button>
          </div>
        )}
      </div>

      <div className="relative grid min-w-0 grid-cols-1 gap-2">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-xs font-medium tabular-nums text-ds-text-secondary">
            已选 <RollingNumber text={selectedItems.length} /> / <RollingNumber text={items.length} /> 篇（按下方顺序生成目录）
          </span>
          {items.length > 0 ? (
            <Button type="button" size="sm" variant="ghost" className="shrink-0 whitespace-nowrap" onClick={handleToggleAll}>
              <StableLabel
                text={selectedItems.length === items.length ? '取消全选' : '全选'}
                reserve={['取消全选', '全选']}
              />
            </Button>
          ) : null}
        </div>

        {loading ? (
          <div className="py-3 text-xs text-ds-text-muted">
            正在加载页面清单…
          </div>
        ) : items.length === 0 ? (
          <div className="py-3 text-xs text-ds-text-muted">
            {sourceMode === 'open-tabs'
              ? '当前窗口暂无可打包的 HTTP/HTTPS 标签页。'
              : '该文件夹暂无可打包的书签。'}
          </div>
        ) : (
          <ul
            ref={scrollAreaRef}
            aria-label="合集章节"
            className="ds-scrollbar m-0 grid max-h-[320px] min-w-0 grid-cols-1 list-none divide-y divide-ds-border-subtle overflow-y-auto overscroll-contain p-0"
          >
            {items.map((item, index) => (
              <li
                key={item.id}
                className="grid min-w-0 grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 py-2.5 ps-1 @max-[410px]/bundle:grid-cols-[auto_auto_minmax(0,1fr)] @max-[410px]/bundle:items-baseline"
              >
                <Checkbox
                  id={`bundle-item-${item.id}`}
                  checked={item.selected}
                  onCheckedChange={(checked) =>
                    setItems((prev) =>
                      prev.map((row) => (row.id === item.id ? { ...row, selected: Boolean(checked) } : row))
                    )
                  }
                  aria-label={`选择 ${item.title}`}
                />
                <span className="min-w-5 text-end font-mono text-xs tabular-nums text-ds-text-muted">
                  {String(index + 1).padStart(2, '0')}
                </span>
                <div className="grid min-w-0 grid-cols-1 gap-1">
                  <input
                    type="text"
                    value={item.title}
                    title={item.title}
                    aria-label={`第 ${index + 1} 篇章节标题`}
                    onChange={(event) => handleRename(item.id, event.target.value)}
                    className="h-7 w-full min-w-0 rounded-ds-xs border border-transparent bg-transparent px-1 text-xs font-medium text-ds-text-primary outline-none transition-colors duration-ds-fast hover:border-ds-border-subtle focus:border-ds-accent focus:bg-ds-app"
                  />
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 ps-1 text-[11px] text-ds-text-muted">
                    <span className="min-w-0 [overflow-wrap:anywhere]">{extractDomain(item.url)}</span>
                    <span className="text-[11px] text-ds-text-secondary">
                      {item.sourceKind === 'open-tab'
                        ? '打开标签页实时抓取'
                        : item.hasLocalSnapshot
                          ? '含本地快照'
                          : '仅链接/摘要'}
                    </span>
                  </div>
                </div>
                <div className="flex items-center justify-self-end gap-1 @max-[410px]/bundle:col-span-full">
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    disabled={index === 0 || building}
                    title="上移"
                    aria-label={`上移第 ${index + 1} 篇`}
                    onClick={() => handleMove(index, -1)}
                  >
                    <Icon name="ArrowUp" size={13} aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    disabled={index === items.length - 1 || building}
                    title="下移"
                    aria-label={`下移第 ${index + 1} 篇`}
                    onClick={() => handleMove(index, 1)}
                  >
                    <Icon name="ArrowDown" size={13} aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    disabled={building}
                    title="移除"
                    aria-label={`移除第 ${index + 1} 篇`}
                    onClick={() => handleRemove(item.id)}
                  >
                    <Icon name="X" size={13} aria-hidden="true" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-t border-ds-border-subtle pt-4 @max-[420px]/bundle:grid-cols-1">
        <div className="min-w-0">
          <StatusMessage
            lines={2}
            tone={error ? 'error' : result ? 'success' : 'neutral'}
            className="text-xs"
          >
            {error
              ? error
              : progressText
                ? progressText
                : result
                  ? `已生成 ${result.filename}（${result.count} 篇，${formatBytes(result.bytes)}）${result.fallbackCount > 0 ? `；其中 ${result.fallbackCount} 篇暂未抓到完整正文，已保留链接与摘要。` : ''}`
                  : '共享样式去重封装，全程本地生成不上传任何服务器。'}
          </StatusMessage>
        </div>
        <Button
          id="archive-bundle-export-btn"
          className="justify-self-end"
          type="button"
          variant="primary"
          disabled={building || selectedItems.length === 0}
          onClick={() => void handleBuildBundle()}
        >
          <span className="t-icon-swap" data-state={building ? 'b' : 'a'}>
            <span className="t-icon" data-icon="a"><Icon name="Download" size={14} aria-hidden="true" /></span>
            <span className="t-icon" data-icon="b"><Icon name="LoaderCircle" size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /></span>
          </span>
          <StableLabel text={building ? '正在打包合集…' : '打包并下载合集'} reserve={['正在打包合集…', '打包并下载合集']} />
        </Button>
      </div>
    </Surface>
  )
}
