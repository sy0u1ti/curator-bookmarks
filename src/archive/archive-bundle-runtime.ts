import { getEffectiveBookmarkTags, loadBookmarkTagIndex, normalizeBookmarkTagUrl, type BookmarkTagRecord } from '../shared/bookmark-tags.js'
import { loadContentSnapshotIndex, readContentSnapshotFullTexts, type ContentSnapshotRecord } from '../shared/content-snapshots.js'
import { extractLiveTabDocument, type ExtractLiveTabDocumentInput, type LiveTabExtractedDocument } from '../shared/live-tab-capture.js'
import type { ArchiveChapterInput } from './archive-formats.js'
import {
  isSameArchivePageUrl,
  sanitizeExtractionFailureReason,
  type BundleDraftItem,
  type BundleExtractionResult
} from './archive-bundle-helpers.js'

export interface PermissionRequestOutcome {
  granted: boolean
  apiError: boolean
}

interface PermissionsRequestAdapter {
  request: (
    request: chrome.permissions.Permissions,
    callback: (granted: boolean) => void
  ) => void
}

interface PermissionRequestOverrides {
  permissionsApi?: PermissionsRequestAdapter
  getLastError?: () => { message?: string } | undefined
}

export interface BundleExtractionResources {
  tagIndex: { records: Record<string, BookmarkTagRecord> }
  snapshotIndex: { records: Record<string, ContentSnapshotRecord> }
  tagByUrl: Map<string, BookmarkTagRecord>
  idbFullTextMap: Map<string, string>
}

export function queryCurrentWindowHttpTabs(): Promise<chrome.tabs.Tab[]> {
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

function queryLiveTabUrlIfReadable(tabId: number): Promise<string | null> {
  if (typeof chrome === 'undefined' || typeof chrome.tabs?.get !== 'function') {
    return Promise.resolve(null)
  }
  return new Promise((resolve) => {
    try {
      chrome.tabs.get(tabId, (tab) => {
        if (chrome.runtime?.lastError || !tab || typeof tab.url !== 'string' || !tab.url.trim()) {
          resolve(null)
          return
        }
        resolve(tab.url.trim())
      })
    } catch {
      resolve(null)
    }
  })
}

function requestPermissionViaChrome(
  request: chrome.permissions.Permissions,
  scopeLabel: string,
  overrides?: PermissionRequestOverrides
): Promise<PermissionRequestOutcome> {
  const api = overrides?.permissionsApi ?? (typeof chrome !== 'undefined' ? chrome.permissions : undefined)
  const getLastError = overrides?.getLastError ?? (() => (typeof chrome !== 'undefined' ? chrome.runtime?.lastError : undefined))
  if (!api || typeof api.request !== 'function') {
    console.warn(`[ArchiveBundle] permissions.request(${scopeLabel}) unavailable`)
    return Promise.resolve({ granted: false, apiError: true })
  }
  return new Promise((resolve) => {
    try {
      api.request(request, (granted) => {
        const runtimeErr = getLastError()
        if (runtimeErr) {
          console.warn(`[ArchiveBundle] permissions.request(${scopeLabel}) runtime error`)
          resolve({ granted: false, apiError: true })
          return
        }
        resolve({ granted: Boolean(granted), apiError: false })
      })
    } catch {
      console.warn(`[ArchiveBundle] permissions.request(${scopeLabel}) threw`)
      resolve({ granted: false, apiError: true })
    }
  })
}

export function requestOriginsInGesture(
  origins: string[],
  overrides?: PermissionRequestOverrides
): Promise<PermissionRequestOutcome> {
  const unique = Array.from(new Set(origins.filter(Boolean)))
  if (!unique.length) {
    return Promise.resolve({ granted: true, apiError: false })
  }
  return requestPermissionViaChrome({ origins: unique }, 'origins', overrides)
}

export function requestTabsPermissionInGesture(
  overrides?: PermissionRequestOverrides
): Promise<PermissionRequestOutcome> {
  return requestPermissionViaChrome({ permissions: ['tabs'] }, 'tabs', overrides)
}

export async function prepareExtractionResources(
  targetItems: readonly BundleDraftItem[]
): Promise<BundleExtractionResources> {
  const [tagIndex, snapshotIndex] = await Promise.all([
    loadBookmarkTagIndex(),
    loadContentSnapshotIndex()
  ])
  const tagByUrl = new Map(
    Object.values(tagIndex.records).map((rec) => [normalizeBookmarkTagUrl(rec.url), rec] as const)
  )
  const idbRefs: string[] = []
  for (const item of targetItems) {
    if (item.bookmarkId) {
      const snap = snapshotIndex.records[item.bookmarkId]
      if (snap && isSameArchivePageUrl(item.url, snap.url) && snap.fullTextStorage === 'idb') {
        const ref = String(snap.fullTextRef || snap.snapshotId || '').trim()
        if (ref) idbRefs.push(ref)
      }
    }
  }
  const idbFullTextMap = idbRefs.length > 0
    ? await readContentSnapshotFullTexts(idbRefs)
    : new Map<string, string>()

  return { tagIndex, snapshotIndex, tagByUrl, idbFullTextMap }
}

function resolveMatchingTagRecord(
  item: BundleDraftItem,
  resources: BundleExtractionResources
): BookmarkTagRecord | null {
  if (item.bookmarkId) {
    const byId = resources.tagIndex.records[item.bookmarkId]
    if (byId && isSameArchivePageUrl(item.url, byId.url)) {
      return byId
    }
  }
  const byUrl = resources.tagByUrl.get(normalizeBookmarkTagUrl(item.url))
  if (byUrl && isSameArchivePageUrl(item.url, byUrl.url)) {
    return byUrl
  }
  return null
}

export async function extractSingleBundleItem(
  item: BundleDraftItem,
  resources: BundleExtractionResources,
  overrides?: {
    extractLiveTab?: (input: ExtractLiveTabDocumentInput) => Promise<LiveTabExtractedDocument>
    getLiveTabUrl?: (tabId: number) => Promise<string | null>
  }
): Promise<BundleExtractionResult> {
  const tagRec = resolveMatchingTagRecord(item, resources)
  const tags = tagRec ? getEffectiveBookmarkTags(tagRec) : []

  if (item.sourceKind === 'open-tab' && typeof item.tabId === 'number') {
    const liveTabUrl = overrides?.getLiveTabUrl
      ? await overrides.getLiveTabUrl(item.tabId)
      : await queryLiveTabUrlIfReadable(item.tabId)
    if (liveTabUrl && !isSameArchivePageUrl(item.url, liveTabUrl)) {
      return {
        status: 'link-only',
        reason: '页面已跳转到其他地址',
        chapter: {
          id: item.id,
          title: item.title.trim() || item.url,
          url: item.url,
          tags,
          summary: tagRec?.summary || '',
          notes: tagRec?.notes || '',
          mainText: ''
        }
      }
    }
    try {
      const extractor = overrides?.extractLiveTab ?? extractLiveTabDocument
      const liveDoc = await extractor({
        tabId: item.tabId,
        url: item.url,
        title: item.title,
        requireOriginPermission: false,
        includeStandaloneHtml: false
      })
      if (!liveDoc.finalUrl || !isSameArchivePageUrl(item.url, liveDoc.finalUrl)) {
        return {
          status: 'link-only',
          reason: '页面已跳转到其他地址',
          chapter: {
            id: item.id,
            title: item.title.trim() || item.url,
            url: item.url,
            tags,
            summary: tagRec?.summary || '',
            notes: tagRec?.notes || '',
            mainText: ''
          }
        }
      }
      const body = String(liveDoc.markdownBody || liveDoc.mainText || '').trim()
      if (!body) {
        return {
          status: 'link-only',
          reason: '页面未包含可提取的正文内容',
          chapter: {
            id: item.id,
            title: item.title.trim() || liveDoc.title || item.url,
            url: item.url,
            tags,
            summary: liveDoc.description || tagRec?.summary || '',
            notes: tagRec?.notes || '',
            mainText: ''
          }
        }
      }
      return {
        status: 'full-text',
        chapter: {
          id: item.id,
          title: item.title.trim() || liveDoc.title || item.url,
          url: liveDoc.finalUrl,
          author: liveDoc.author,
          publishedTime: liveDoc.publishedTime,
          tags,
          summary: liveDoc.description || tagRec?.summary || '',
          notes: tagRec?.notes || '',
          markdownBody: liveDoc.markdownBody || liveDoc.mainText,
          mainText: liveDoc.mainText
        }
      }
    } catch (reason) {
      return {
        status: 'link-only',
        reason: sanitizeExtractionFailureReason(reason),
        chapter: {
          id: item.id,
          title: item.title.trim() || item.url,
          url: item.url,
          tags,
          summary: tagRec?.summary || '',
          notes: tagRec?.notes || '',
          mainText: ''
        }
      }
    }
  }

  const rawSnapRec = item.bookmarkId ? resources.snapshotIndex.records[item.bookmarkId] : null
  if (rawSnapRec && !isSameArchivePageUrl(item.url, rawSnapRec.url)) {
    return {
      status: 'link-only',
      reason: '本地快照与当前书签网址不一致',
      chapter: {
        id: item.id,
        title: item.title.trim() || item.url,
        url: item.url,
        folderPath: item.folderPath,
        tags,
        summary: tagRec?.summary || '',
        notes: tagRec?.notes || '',
        mainText: ''
      }
    }
  }

  const snapRec = rawSnapRec
  const fullText = snapRec
    ? (snapRec.fullTextStorage === 'local'
        ? String(snapRec.fullText || '')
        : snapRec.fullTextStorage === 'idb'
          ? String(resources.idbFullTextMap.get(String(snapRec.fullTextRef || snapRec.snapshotId || '')) || '')
          : '')
    : ''
  const chapter: ArchiveChapterInput = {
    id: item.id,
    title: item.title.trim() || item.url,
    url: item.url,
    folderPath: item.folderPath,
    tags,
    summary: tagRec?.summary || snapRec?.summary || '',
    notes: tagRec?.notes || '',
    mainText: fullText
  }
  if (!fullText.trim()) {
    return {
      status: 'link-only',
      reason: '尚未生成本地全文快照',
      chapter
    }
  }
  return {
    status: 'full-text',
    chapter
  }
}
