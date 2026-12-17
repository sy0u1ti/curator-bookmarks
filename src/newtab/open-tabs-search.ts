import {
  activateOpenWindowTab,
  archiveSelectedOpenTabs,
  buildCanonicalBookmarkLookup,
  closeOpenWindowTab,
  filterOpenWindowTabs,
  parseOpenTabsLensQuery,
  queryCurrentWindowSaveableTabs,
  type OpenWindowTabItem
} from '../shared/open-tabs-workspace.js'
import { enqueueReadLaterItem } from '../shared/read-later.js'
import { cleanTrackingUrl } from '../shared/url-cleaner.js'
import { hasOpenTabsPermission, requestOpenTabsPermissionGrant } from '../popup/open-tabs-permission.js'

export interface NewtabOpenTabsLensView {
  activeIndex: number
  archiving: boolean
  busyTabId: number | null
  error: string
  filterQuery: string
  loading: boolean
  permissionGranted: boolean | null
  tabs: OpenWindowTabItem[]
  totalCount: number
  onArchiveAll: () => void
  onCloseTab: (tab: OpenWindowTabItem) => void
  onHoverIndex: (index: number) => void
  onReadLaterTab: (tab: OpenWindowTabItem) => void
  onRequestPermission: () => void
  onSaveTab: (tab: OpenWindowTabItem) => void
  onSwitchTab: (tab: OpenWindowTabItem) => void
}

export interface NewtabOpenTabsLensController {
  isActive: () => boolean
  syncQuery: (rawQuery: string) => boolean
  moveActive: (delta: number) => boolean
  activateCurrent: () => boolean
  clear: () => void
}

export function createNewtabOpenTabsLensController({
  getBookmarks,
  onViewChange,
  onNotice,
  onBookmarksChanged,
  onHidePanel
}: {
  getBookmarks: () => ReadonlyArray<{ url?: string; path?: string }>
  onViewChange: (view: NewtabOpenTabsLensView | null) => void
  onNotice: (title: string, detail: string, tone: 'success' | 'error') => void
  onBookmarksChanged: () => Promise<unknown> | void
  onHidePanel: () => void
}): NewtabOpenTabsLensController {
  let active = false
  let filterQuery = ''
  let allTabs: OpenWindowTabItem[] = []
  let filteredTabs: OpenWindowTabItem[] = []
  let activeIndex = 0
  let permissionGranted: boolean | null = null
  let loading = false
  let archiving = false
  let busyTabId: number | null = null
  let error = ''
  let requestSeq = 0

  const publish = () => {
    if (!active) {
      onViewChange(null)
      return
    }
    filteredTabs = filterOpenWindowTabs(allTabs, filterQuery)
    if (filteredTabs.length === 0) {
      activeIndex = -1
    } else if (activeIndex < 0 || activeIndex >= filteredTabs.length) {
      activeIndex = 0
    }
    onViewChange({
      activeIndex,
      archiving,
      busyTabId,
      error,
      filterQuery,
      loading,
      permissionGranted,
      tabs: filteredTabs,
      totalCount: allTabs.length,
      onArchiveAll: () => void handleArchiveAll(),
      onCloseTab: (tab) => void handleCloseTab(tab),
      onHoverIndex: (idx) => {
        if (idx === activeIndex || idx < 0 || idx >= filteredTabs.length) return
        activeIndex = idx
        publish()
      },
      onReadLaterTab: (tab) => void handleReadLaterTab(tab),
      onRequestPermission: () => handleRequestPermission(),
      onSaveTab: (tab) => void handleSaveTab(tab),
      onSwitchTab: (tab) => void handleSwitchTab(tab)
    })
  }

  const fetchTabs = async (knownGranted?: boolean) => {
    const seq = ++requestSeq
    loading = true
    publish()
    try {
      const granted = knownGranted ?? (await hasOpenTabsPermission())
      if (!active || seq !== requestSeq) return
      permissionGranted = granted
      if (!granted) {
        allTabs = []
        error = ''
        loading = false
        publish()
        return
      }
      const lookup = buildCanonicalBookmarkLookup(getBookmarks())
      const nextTabs = await queryCurrentWindowSaveableTabs(lookup)
      if (!active || seq !== requestSeq) return
      allTabs = nextTabs
      error = ''
      loading = false
      publish()
    } catch (reason) {
      if (!active || seq !== requestSeq) return
      console.warn('[NewtabOpenTabsLens] fetchTabs failed', reason)
      error = reason instanceof Error ? reason.message : '读取当前窗口标签页失败。'
      loading = false
      publish()
    }
  }

  const handleRequestPermission = () => {
    error = ''
    void requestOpenTabsPermissionGrant()
      .then((granted) => {
        if (!active) return
        permissionGranted = granted
        if (granted) {
          void fetchTabs(true)
        } else {
          error = '未授予标签页读取权限，无法读取当前窗口标签页。'
          publish()
        }
      })
      .catch((reason) => {
        console.warn('[NewtabOpenTabsLens] requestOpenTabsPermissionGrant failed', reason)
        if (!active) return
        error = reason instanceof Error ? reason.message : '申请标签页权限失败。'
        publish()
      })
  }

  const handleSwitchTab = async (tab: OpenWindowTabItem) => {
    error = ''
    try {
      await activateOpenWindowTab(tab.tabId, tab.windowId)
      onHidePanel()
    } catch (reason) {
      console.warn('[NewtabOpenTabsLens] activateOpenWindowTab failed', reason)
      error = reason instanceof Error ? reason.message : '切换标签页失败。'
      publish()
    }
  }

  const handleSaveTab = async (tab: OpenWindowTabItem) => {
    busyTabId = tab.tabId
    error = ''
    publish()
    try {
      const cleanedUrl = cleanTrackingUrl(tab.url).cleanedUrl
      await chrome.bookmarks.create({
        parentId: '1',
        title: tab.title,
        url: cleanedUrl
      })
      allTabs = allTabs.map((item) =>
        item.tabId === tab.tabId ? { ...item, bookmarked: true, bookmarkedFolder: '书签栏' } : item
      )
      onNotice('已收藏标签页', tab.title, 'success')
      await onBookmarksChanged()
    } catch (reason) {
      console.warn('[NewtabOpenTabsLens] saveTab failed', reason)
      error = reason instanceof Error ? reason.message : '收藏标签页失败。'
    } finally {
      busyTabId = null
      publish()
    }
  }

  const handleReadLaterTab = async (tab: OpenWindowTabItem) => {
    busyTabId = tab.tabId
    error = ''
    publish()
    try {
      const cleanedUrl = cleanTrackingUrl(tab.url).cleanedUrl
      const res = await enqueueReadLaterItem({ title: tab.title, url: cleanedUrl })
      onNotice(res.duplicate ? '已在稍后阅读队列' : '已加入稍后阅读', tab.title, 'success')
    } catch (reason) {
      console.warn('[NewtabOpenTabsLens] addReadLaterItem failed', reason)
      error = reason instanceof Error ? reason.message : '加入稍后阅读失败。'
    } finally {
      busyTabId = null
      publish()
    }
  }

  const handleCloseTab = async (tab: OpenWindowTabItem) => {
    busyTabId = tab.tabId
    error = ''
    publish()
    try {
      await closeOpenWindowTab(tab.tabId)
      allTabs = allTabs.filter((item) => item.tabId !== tab.tabId)
    } catch (reason) {
      console.warn('[NewtabOpenTabsLens] closeOpenWindowTab failed', reason)
      error = reason instanceof Error ? reason.message : '关闭标签页失败。'
    } finally {
      busyTabId = null
      publish()
    }
  }

  const handleArchiveAll = async () => {
    if (archiving || !filteredTabs.length) return
    archiving = true
    error = ''
    publish()
    try {
      const result = await archiveSelectedOpenTabs({
        tabs: filteredTabs,
        createSubfolder: true,
        closeArchivedTabs: false
      })
      onNotice('已归档窗口标签', `保存 ${result.savedCount} 个标签到「${result.folderTitle}」`, 'success')
      await onBookmarksChanged()
      await fetchTabs(true)
    } catch (reason) {
      console.warn('[NewtabOpenTabsLens] archiveAll failed', reason)
      error = reason instanceof Error ? reason.message : '归档窗口标签失败。'
    } finally {
      archiving = false
      publish()
    }
  }

  return {
    isActive: () => active,
    syncQuery: (rawQuery: string) => {
      const parsed = parseOpenTabsLensQuery(rawQuery)
      if (!parsed.matched) {
        if (active) {
          active = false
          requestSeq += 1
          onViewChange(null)
        }
        return false
      }
      const entering = !active
      if (entering || filterQuery !== parsed.filterQuery) activeIndex = 0
      active = true
      filterQuery = parsed.filterQuery
      if (entering) {
        void fetchTabs()
      } else {
        publish()
      }
      return true
    },
    moveActive: (delta: number) => {
      if (!active) return false
      if (loading || !filteredTabs.length) return true
      activeIndex =
        activeIndex < 0
          ? (delta > 0 ? 0 : filteredTabs.length - 1)
          : (activeIndex + delta + filteredTabs.length) % filteredTabs.length
      publish()
      return true
    },
    activateCurrent: () => {
      if (!active) return false
      if (loading) return true
      const target = filteredTabs[activeIndex >= 0 ? activeIndex : 0]
      if (!target) return true
      void handleSwitchTab(target)
      return true
    },
    clear: () => {
      if (!active) return
      active = false
      requestSeq += 1
      onViewChange(null)
    }
  }
}
