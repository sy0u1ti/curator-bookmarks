import type { BookmarkTagIndex, BookmarkTagRecord } from './bookmark-tags.js'

export type StartpageExportTheme = 'dark' | 'light' | 'system'

export interface StartpageExportOptions {
  title?: string
  subtitle?: string
  scopeFolderId?: string
  defaultTheme?: StartpageExportTheme
  includeTags?: boolean
  includeNotes?: boolean
  exportedAt?: Date
}

export interface StartpageExportSummary {
  bookmarkCount: number
  folderCount: number
  skippedUnsafeCount: number
  taggedCount: number
  notedCount: number
  scopeTitle: string
}

export interface StartpageFolderNode {
  id: string
  parentId: string | null
  title: string
  path: string
  depth: number
  directBookmarkCount: number
  totalBookmarkCount: number
}

export interface StartpageBookmarkItem {
  id: string
  folderId: string
  folderPath: string
  title: string
  url: string
  host: string
  monogram: string
  monogramTone: number
  dateAdded?: number
  tags?: string[]
  notes?: string
}

export interface StartpageTagFacet {
  tag: string
  count: number
}

export interface StartpageExportPayload {
  schemaVersion: 1
  title: string
  subtitle: string
  scopeTitle: string
  defaultTheme: StartpageExportTheme
  includeTags: boolean
  includeNotes: boolean
  exportedAtIso: string
  exportedDateLabel: string
  summary: StartpageExportSummary
  folders: StartpageFolderNode[]
  tags: StartpageTagFacet[]
  bookmarks: StartpageBookmarkItem[]
}

export interface StartpageExportModel {
  payload: StartpageExportPayload
  summary: StartpageExportSummary
}

export interface StartpageHtmlExportResult {
  html: string
  summary: StartpageExportSummary
  suggestedFilename: string
}

const SYNTHETIC_ROOT_ID = '0'
const DEFAULT_STARTPAGE_TITLE = '我的书签导航'
const DEFAULT_ALL_SCOPE_TITLE = '全部书签'
const FALLBACK_FOLDER_TITLE = '未命名文件夹'
const UNFILED_FOLDER_ID = '__curator_unfiled__'
const UNFILED_FOLDER_TITLE = '未分类'
const MONOGRAM_TONE_COUNT = 8
const MAX_TAG_TEXT_LENGTH = 120
const MAX_NOTES_TEXT_LENGTH = 1000
const MAX_TITLE_TEXT_LENGTH = 160
const MAX_SUBTITLE_TEXT_LENGTH = 240

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}

const JSON_SCRIPT_ESCAPE_MAP: Record<string, string> = {
  '<': '\\u003c',
  '>': '\\u003e',
  '&': '\\u0026',
  '\u2028': '\\u2028',
  '\u2029': '\\u2029'
}

export function escapeStartpageHtml(value: unknown): string {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (character) => HTML_ESCAPE_MAP[character] ?? character
  )
}

export function serializeStartpageJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[<>&\u2028\u2029]/g,
    (character) => JSON_SCRIPT_ESCAPE_MAP[character] ?? character
  )
}

export function parseSafeStartpageUrl(rawUrl: unknown): URL | null {
  const trimmed = String(rawUrl ?? '').trim()
  if (!trimmed) {
    return null
  }

  try {
    const parsedUrl = new URL(trimmed)
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return null
    }
    if (parsedUrl.username || parsedUrl.password) {
      return null
    }
    if (!parsedUrl.hostname) {
      return null
    }
    return parsedUrl
  } catch {
    return null
  }
}

export function formatStartpageSuggestedFilename(exportedAt?: Date): string {
  const targetDate = resolveValidDate(exportedAt)
  const year = targetDate.getFullYear()
  const month = String(targetDate.getMonth() + 1).padStart(2, '0')
  const day = String(targetDate.getDate()).padStart(2, '0')
  return `curator-startpage-${year}-${month}-${day}.html`
}

function resolveValidDate(candidate?: Date): Date {
  if (candidate instanceof Date && Number.isFinite(candidate.getTime())) {
    return candidate
  }
  return new Date()
}

function formatLocalDateLabel(targetDate: Date): string {
  const year = targetDate.getFullYear()
  const month = String(targetDate.getMonth() + 1).padStart(2, '0')
  const day = String(targetDate.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function normalizeStartpageTheme(theme: unknown): StartpageExportTheme {
  if (theme === 'dark' || theme === 'light' || theme === 'system') {
    return theme
  }
  return 'dark'
}

function normalizeSingleLineText(value: unknown, maxLength: number): string {
  const cleaned = String(value ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) {
    return ''
  }
  return cleaned.length <= maxLength ? cleaned : cleaned.slice(0, maxLength).trim()
}

function normalizeMultilineNotes(value: unknown): string {
  const cleaned = String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\t/g, ' ')
    .trim()
  if (!cleaned) {
    return ''
  }
  return cleaned.length <= MAX_NOTES_TEXT_LENGTH
    ? cleaned
    : cleaned.slice(0, MAX_NOTES_TEXT_LENGTH).trim()
}

function lookupTagRecord(
  tagIndex: BookmarkTagIndex | null | undefined,
  bookmarkId: string
): BookmarkTagRecord | null {
  if (!bookmarkId || !tagIndex || !tagIndex.records || typeof tagIndex.records !== 'object') {
    return null
  }
  if (!Object.prototype.hasOwnProperty.call(tagIndex.records, bookmarkId)) {
    return null
  }
  const record = tagIndex.records[bookmarkId]
  return record && typeof record === 'object' ? record : null
}

function extractRecordTags(record: BookmarkTagRecord | null): string[] {
  if (!record) {
    return []
  }

  const rawList =
    Array.isArray(record.manualTags) && record.manualTags.length > 0
      ? record.manualTags
      : Array.isArray(record.tags)
        ? record.tags
        : []

  const seenKeys = new Set<string>()
  const normalizedTags: string[] = []

  for (const rawTag of rawList) {
    const cleanedTag = normalizeSingleLineText(rawTag, MAX_TAG_TEXT_LENGTH)
    if (!cleanedTag) {
      continue
    }
    const dedupeKey = cleanedTag.toLowerCase()
    if (seenKeys.has(dedupeKey)) {
      continue
    }
    seenKeys.add(dedupeKey)
    normalizedTags.push(cleanedTag)
  }

  return normalizedTags
}

function computeDisplayHost(parsedUrl: URL): string {
  const lowercaseHost = parsedUrl.hostname.toLowerCase()
  const strippedHost = lowercaseHost.replace(/^www\./, '')
  return strippedHost || lowercaseHost
}

function computeMonogram(host: string, title: string): string {
  const hostMatch = host.match(/[a-z0-9]/i)
  if (hostMatch && hostMatch[0]) {
    return hostMatch[0].toUpperCase()
  }
  const titleChars = Array.from(title.trim())
  if (titleChars.length > 0 && titleChars[0]) {
    return titleChars[0].toUpperCase()
  }
  return '#'
}

function computeDeterministicTone(seedText: string): number {
  let hash = 2166136261
  for (let index = 0; index < seedText.length; index += 1) {
    hash ^= seedText.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0) % MONOGRAM_TONE_COUNT
}

function findFolderNodeById(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[],
  targetFolderId: string
): chrome.bookmarks.BookmarkTreeNode | null {
  const stack: chrome.bookmarks.BookmarkTreeNode[] = [...tree]
  while (stack.length > 0) {
    const currentNode = stack.pop()
    if (!currentNode || typeof currentNode.url === 'string') {
      continue
    }
    if (String(currentNode.id ?? '').trim() === targetFolderId) {
      return currentNode
    }
    if (Array.isArray(currentNode.children)) {
      for (let index = currentNode.children.length - 1; index >= 0; index -= 1) {
        const childNode = currentNode.children[index]
        if (childNode && typeof childNode.url !== 'string') {
          stack.push(childNode)
        }
      }
    }
  }
  return null
}

function resolveStartNodes(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[],
  scopeFolderId: string | undefined
): {
  nodes: readonly chrome.bookmarks.BookmarkTreeNode[]
  scopeTitle: string
} {
  const normalizedScopeId = String(scopeFolderId ?? '').trim()
  if (normalizedScopeId && normalizedScopeId !== SYNTHETIC_ROOT_ID) {
    const scopedFolder = findFolderNodeById(tree, normalizedScopeId)
    if (scopedFolder) {
      const folderTitle =
        normalizeSingleLineText(scopedFolder.title, MAX_TITLE_TEXT_LENGTH) ||
        FALLBACK_FOLDER_TITLE
      return {
        nodes: [scopedFolder],
        scopeTitle: folderTitle
      }
    }
  }

  return {
    nodes: tree,
    scopeTitle: DEFAULT_ALL_SCOPE_TITLE
  }
}

export function buildStartpageExportModel(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[],
  tagIndex?: BookmarkTagIndex | null,
  options?: StartpageExportOptions
): StartpageExportModel {
  const safeTree = Array.isArray(tree) ? tree : []
  const includeTags = options?.includeTags ?? true
  const includeNotes = options?.includeNotes ?? true
  const defaultTheme = normalizeStartpageTheme(options?.defaultTheme)
  const exportedAt = resolveValidDate(options?.exportedAt)
  const exportedDateLabel = formatLocalDateLabel(exportedAt)
  const exportedAtIso = exportedAt.toISOString()

  const { nodes: startNodes, scopeTitle } = resolveStartNodes(
    safeTree,
    options?.scopeFolderId
  )

  const title =
    normalizeSingleLineText(options?.title, MAX_TITLE_TEXT_LENGTH) ||
    DEFAULT_STARTPAGE_TITLE
  const subtitle = normalizeSingleLineText(
    options?.subtitle,
    MAX_SUBTITLE_TEXT_LENGTH
  )

  const folders: StartpageFolderNode[] = []
  const bookmarks: StartpageBookmarkItem[] = []
  const tagCounts = new Map<string, { tag: string; count: number }>()
  let skippedUnsafeCount = 0
  let taggedCount = 0
  let notedCount = 0
  let syntheticBookmarkCounter = 0
  let syntheticFolderCounter = 0
  let unfiledFolderNode: StartpageFolderNode | null = null

  function ensureUnfiledFolder(): StartpageFolderNode {
    if (!unfiledFolderNode) {
      unfiledFolderNode = {
        id: UNFILED_FOLDER_ID,
        parentId: null,
        title: UNFILED_FOLDER_TITLE,
        path: UNFILED_FOLDER_TITLE,
        depth: 0,
        directBookmarkCount: 0,
        totalBookmarkCount: 0
      }
      folders.push(unfiledFolderNode)
    }
    return unfiledFolderNode
  }

  function processBookmarkNode(
    bookmarkNode: chrome.bookmarks.BookmarkTreeNode,
    parentFolder: StartpageFolderNode | null
  ): boolean {
    const parsedUrl = parseSafeStartpageUrl(bookmarkNode.url)
    if (!parsedUrl) {
      skippedUnsafeCount += 1
      return false
    }

    const targetFolder = parentFolder ?? ensureUnfiledFolder()
    const rawId = String(bookmarkNode.id ?? '').trim()
    syntheticBookmarkCounter += 1
    const bookmarkId = rawId || `bookmark-${syntheticBookmarkCounter}`
    const displayHost = computeDisplayHost(parsedUrl)
    const displayTitle =
      normalizeSingleLineText(bookmarkNode.title, MAX_TITLE_TEXT_LENGTH) ||
      displayHost
    const monogram = computeMonogram(displayHost, displayTitle)
    const monogramTone = computeDeterministicTone(displayHost)

    const record = lookupTagRecord(tagIndex, rawId)
    const effectiveTags = includeTags ? extractRecordTags(record) : []
    const effectiveNotes = includeNotes ? normalizeMultilineNotes(record?.notes) : ''

    if (effectiveTags.length > 0) {
      taggedCount += 1
      for (const tagText of effectiveTags) {
        const tagKey = tagText.toLowerCase()
        const existingFacet = tagCounts.get(tagKey)
        if (existingFacet) {
          existingFacet.count += 1
        } else {
          tagCounts.set(tagKey, { tag: tagText, count: 1 })
        }
      }
    }

    if (effectiveNotes) {
      notedCount += 1
    }

    const item: StartpageBookmarkItem = {
      id: bookmarkId,
      folderId: targetFolder.id,
      folderPath: targetFolder.path,
      title: displayTitle,
      url: parsedUrl.href,
      host: displayHost,
      monogram,
      monogramTone
    }

    if (
      typeof bookmarkNode.dateAdded === 'number' &&
      Number.isFinite(bookmarkNode.dateAdded) &&
      bookmarkNode.dateAdded > 0
    ) {
      item.dateAdded = Math.floor(bookmarkNode.dateAdded)
    }
    if (includeTags && effectiveTags.length > 0) {
      item.tags = effectiveTags
    }
    if (includeNotes && effectiveNotes) {
      item.notes = effectiveNotes
    }

    bookmarks.push(item)
    targetFolder.directBookmarkCount += 1
    return true
  }

  function traverseNode(
    node: chrome.bookmarks.BookmarkTreeNode,
    parentFolder: StartpageFolderNode | null,
    depth: number
  ): number {
    if (!node) {
      return 0
    }

    if (typeof node.url === 'string') {
      return processBookmarkNode(node, parentFolder) ? 1 : 0
    }

    const rawId = String(node.id ?? '').trim()
    const isSyntheticRoot = rawId === SYNTHETIC_ROOT_ID
    const children = Array.isArray(node.children) ? node.children : []

    if (isSyntheticRoot) {
      let totalInRoot = 0
      for (const childNode of children) {
        totalInRoot += traverseNode(childNode, parentFolder, depth)
      }
      return totalInRoot
    }

    syntheticFolderCounter += 1
    const folderId = rawId || `folder-${syntheticFolderCounter}`
    const folderTitle =
      normalizeSingleLineText(node.title, MAX_TITLE_TEXT_LENGTH) ||
      FALLBACK_FOLDER_TITLE
    const folderPath = parentFolder
      ? `${parentFolder.path} / ${folderTitle}`
      : folderTitle

    const folderEntry: StartpageFolderNode = {
      id: folderId,
      parentId: parentFolder ? parentFolder.id : null,
      title: folderTitle,
      path: folderPath,
      depth,
      directBookmarkCount: 0,
      totalBookmarkCount: 0
    }

    const insertIndex = folders.length
    folders.push(folderEntry)

    let totalInSubtree = 0
    for (const childNode of children) {
      totalInSubtree += traverseNode(childNode, folderEntry, depth + 1)
    }

    folderEntry.totalBookmarkCount = totalInSubtree

    if (totalInSubtree === 0) {
      folders.splice(insertIndex, 1)
    }

    return totalInSubtree
  }

  for (const rootNode of startNodes) {
    traverseNode(rootNode, null, 0)
  }

  if (unfiledFolderNode) {
    unfiledFolderNode.totalBookmarkCount = unfiledFolderNode.directBookmarkCount
  }

  const sortedTags: StartpageTagFacet[] = includeTags
    ? [...tagCounts.values()].sort((left, right) => {
        if (right.count !== left.count) {
          return right.count - left.count
        }
        return left.tag.localeCompare(right.tag, 'zh-CN')
      })
    : []

  const summary: StartpageExportSummary = {
    bookmarkCount: bookmarks.length,
    folderCount: folders.length,
    skippedUnsafeCount,
    taggedCount,
    notedCount,
    scopeTitle
  }

  const payload: StartpageExportPayload = {
    schemaVersion: 1,
    title,
    subtitle,
    scopeTitle,
    defaultTheme,
    includeTags,
    includeNotes,
    exportedAtIso,
    exportedDateLabel,
    summary,
    folders,
    tags: sortedTags,
    bookmarks
  }

  return {
    payload,
    summary
  }
}

const STARTPAGE_STYLES = `
:root {
  color-scheme: dark;
  --bg-page: #0c0d10;
  --bg-surface: #13151a;
  --bg-surface-elevated: #1a1d24;
  --bg-hover: #21252f;
  --bg-active: rgba(96, 165, 250, 0.14);
  --border-subtle: rgba(255, 255, 255, 0.08);
  --border-strong: rgba(255, 255, 255, 0.16);
  --text-primary: #f3f4f6;
  --text-secondary: #a1a7b3;
  --text-muted: #717886;
  --accent: #60a5fa;
  --accent-text: #93c5fd;
  --accent-border: rgba(96, 165, 250, 0.36);
  --success: #34d399;
  --shadow-card: 0 1px 2px rgba(0, 0, 0, 0.35);
  --radius-sm: 8px;
  --radius-md: 12px;
  --radius-pill: 999px;
  --tone-0-bg: rgba(96, 165, 250, 0.16);
  --tone-0-fg: #93c5fd;
  --tone-1-bg: rgba(52, 211, 153, 0.16);
  --tone-1-fg: #6ee7b7;
  --tone-2-bg: rgba(251, 191, 36, 0.16);
  --tone-2-fg: #fcd34d;
  --tone-3-bg: rgba(244, 114, 182, 0.16);
  --tone-3-fg: #f9a8d4;
  --tone-4-bg: rgba(167, 139, 250, 0.16);
  --tone-4-fg: #c4b5fd;
  --tone-5-bg: rgba(56, 189, 248, 0.16);
  --tone-5-fg: #7dd3fc;
  --tone-6-bg: rgba(251, 146, 60, 0.16);
  --tone-6-fg: #fdba74;
  --tone-7-bg: rgba(45, 212, 191, 0.16);
  --tone-7-fg: #5eead4;
}

:root[data-theme="light"] {
  color-scheme: light;
  --bg-page: #f5f6f8;
  --bg-surface: #ffffff;
  --bg-surface-elevated: #f0f2f6;
  --bg-hover: #e9ecf2;
  --bg-active: rgba(37, 99, 235, 0.1);
  --border-subtle: rgba(15, 23, 42, 0.09);
  --border-strong: rgba(15, 23, 42, 0.18);
  --text-primary: #111827;
  --text-secondary: #4b5563;
  --text-muted: #6b7280;
  --accent: #2563eb;
  --accent-text: #1d4ed8;
  --accent-border: rgba(37, 99, 235, 0.34);
  --success: #059669;
  --shadow-card: 0 1px 2px rgba(15, 23, 42, 0.05);
  --tone-0-bg: rgba(37, 99, 235, 0.12);
  --tone-0-fg: #1d4ed8;
  --tone-1-bg: rgba(5, 150, 105, 0.12);
  --tone-1-fg: #047857;
  --tone-2-bg: rgba(217, 119, 6, 0.12);
  --tone-2-fg: #b45309;
  --tone-3-bg: rgba(219, 39, 119, 0.12);
  --tone-3-fg: #be185d;
  --tone-4-bg: rgba(124, 58, 237, 0.12);
  --tone-4-fg: #6d28d9;
  --tone-5-bg: rgba(2, 132, 199, 0.12);
  --tone-5-fg: #0369a1;
  --tone-6-bg: rgba(234, 88, 12, 0.12);
  --tone-6-fg: #c2410c;
  --tone-7-bg: rgba(13, 148, 136, 0.12);
  --tone-7-fg: #0f766e;
}

@media (prefers-color-scheme: light) {
  :root[data-theme="system"] {
    color-scheme: light;
    --bg-page: #f5f6f8;
    --bg-surface: #ffffff;
    --bg-surface-elevated: #f0f2f6;
    --bg-hover: #e9ecf2;
    --bg-active: rgba(37, 99, 235, 0.1);
    --border-subtle: rgba(15, 23, 42, 0.09);
    --border-strong: rgba(15, 23, 42, 0.18);
    --text-primary: #111827;
    --text-secondary: #4b5563;
    --text-muted: #6b7280;
    --accent: #2563eb;
    --accent-text: #1d4ed8;
    --accent-border: rgba(37, 99, 235, 0.34);
    --success: #059669;
    --shadow-card: 0 1px 2px rgba(15, 23, 42, 0.05);
    --tone-0-bg: rgba(37, 99, 235, 0.12);
    --tone-0-fg: #1d4ed8;
    --tone-1-bg: rgba(5, 150, 105, 0.12);
    --tone-1-fg: #047857;
    --tone-2-bg: rgba(217, 119, 6, 0.12);
    --tone-2-fg: #b45309;
    --tone-3-bg: rgba(219, 39, 119, 0.12);
    --tone-3-fg: #be185d;
    --tone-4-bg: rgba(124, 58, 237, 0.12);
    --tone-4-fg: #6d28d9;
    --tone-5-bg: rgba(2, 132, 199, 0.12);
    --tone-5-fg: #0369a1;
    --tone-6-bg: rgba(234, 88, 12, 0.12);
    --tone-6-fg: #c2410c;
    --tone-7-bg: rgba(13, 148, 136, 0.12);
    --tone-7-fg: #0f766e;
  }
}

*, *::before, *::after {
  box-sizing: border-box;
}

html, body {
  margin: 0;
  padding: 0;
  min-height: 100%;
  background: var(--bg-page);
  color: var(--text-primary);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  -webkit-font-smoothing: antialiased;
  line-height: 1.5;
}

button, input {
  font: inherit;
  color: inherit;
}

.topbar {
  position: sticky;
  top: 0;
  z-index: 20;
  background: var(--bg-page);
  border-bottom: 1px solid var(--border-subtle);
}

.topbar-inner {
  max-width: 1360px;
  margin: 0 auto;
  padding: 14px 20px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 16px;
}

.brand {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.brand-title {
  margin: 0;
  font-size: 18px;
  font-weight: 650;
  letter-spacing: -0.02em;
  line-height: 1.25;
}

.brand-meta {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.topbar-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 320px;
  justify-content: flex-end;
  max-width: 560px;
}

.search-box {
  position: relative;
  flex: 1 1 220px;
  min-width: 0;
}

.search-input {
  width: 100%;
  height: 36px;
  padding: 0 64px 0 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-primary);
  font-size: 13px;
  outline: none;
  transition: border-color 140ms ease, background-color 140ms ease;
}

.search-input::placeholder {
  color: var(--text-muted);
}

.search-input:hover {
  border-color: var(--border-strong);
}

.search-input:focus {
  border-color: var(--accent);
}

.search-hint {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.kbd-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface-elevated);
  color: var(--text-muted);
  font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 36px;
  padding: 0 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease;
}

.btn:hover {
  background: var(--bg-hover);
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.btn-compact {
  height: 28px;
  padding: 0 9px;
  font-size: 12px;
}

.btn-clear {
  height: 24px;
  padding: 0 7px;
  font-size: 11px;
  border-radius: 6px;
}

.mobile-folder-toggle {
  display: none;
}

.shell {
  max-width: 1360px;
  margin: 0 auto;
  padding: 18px 20px 40px;
  display: grid;
  grid-template-columns: 248px minmax(0, 1fr);
  gap: 20px;
  align-items: start;
}

.sidebar {
  position: sticky;
  top: 80px;
  max-height: calc(100vh - 100px);
  overflow-y: auto;
  padding: 10px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
}

.sidebar-heading {
  margin: 2px 8px 8px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-muted);
}

.folder-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.folder-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
}

.folder-btn:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.folder-btn.is-active {
  background: var(--bg-active);
  border-color: var(--accent-border);
  color: var(--accent-text);
  font-weight: 600;
}

.folder-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.folder-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.folder-count {
  flex: none;
  font-size: 11px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.folder-btn.is-active .folder-count {
  color: var(--accent-text);
}

.content {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.tag-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.tag-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
  font-size: 12px;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}

.tag-pill:hover {
  background: var(--bg-hover);
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.tag-pill.is-active {
  background: var(--bg-active);
  border-color: var(--accent-border);
  color: var(--accent-text);
  font-weight: 600;
}

.tag-pill:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.tag-count {
  font-size: 11px;
  opacity: 0.75;
  font-variant-numeric: tabular-nums;
}

.result-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 28px;
  font-size: 12px;
  color: var(--text-muted);
  font-variant-numeric: tabular-nums;
}

.cards-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 12px;
}

.bookmark-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  box-shadow: var(--shadow-card);
  min-width: 0;
  transition: border-color 140ms ease, background-color 140ms ease;
}

.bookmark-card:hover {
  border-color: var(--border-strong);
}

.card-top {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
}

.monogram {
  flex: none;
  width: 34px;
  height: 34px;
  border-radius: var(--radius-sm);
  display: grid;
  place-items: center;
  font-size: 14px;
  font-weight: 700;
  letter-spacing: -0.02em;
  user-select: none;
}

.monogram[data-tone="0"] { background: var(--tone-0-bg); color: var(--tone-0-fg); }
.monogram[data-tone="1"] { background: var(--tone-1-bg); color: var(--tone-1-fg); }
.monogram[data-tone="2"] { background: var(--tone-2-bg); color: var(--tone-2-fg); }
.monogram[data-tone="3"] { background: var(--tone-3-bg); color: var(--tone-3-fg); }
.monogram[data-tone="4"] { background: var(--tone-4-bg); color: var(--tone-4-fg); }
.monogram[data-tone="5"] { background: var(--tone-5-bg); color: var(--tone-5-fg); }
.monogram[data-tone="6"] { background: var(--tone-6-bg); color: var(--tone-6-fg); }
.monogram[data-tone="7"] { background: var(--tone-7-bg); color: var(--tone-7-fg); }

.card-main {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.card-link {
  color: var(--text-primary);
  text-decoration: none;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.35;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.card-link:hover {
  color: var(--accent-text);
  text-decoration: underline;
}

.card-link:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: 4px;
}

.card-host {
  font-size: 12px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-note {
  margin: 0;
  padding: 6px 9px;
  border-left: 2px solid var(--border-strong);
  border-radius: 0 6px 6px 0;
  background: var(--bg-surface-elevated);
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  white-space: pre-wrap;
  word-break: break-word;
}

.card-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.card-tag {
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-pill);
  background: var(--bg-surface-elevated);
  color: var(--text-secondary);
  padding: 2px 8px;
  font-size: 11px;
  cursor: pointer;
}

.card-tag:hover {
  border-color: var(--accent-border);
  color: var(--accent-text);
}

.card-tag.is-active {
  border-color: var(--accent-border);
  background: var(--bg-active);
  color: var(--accent-text);
  font-weight: 500;
}

.card-footer {
  margin-top: auto;
  padding-top: 6px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.card-folder {
  min-width: 0;
  font-size: 11px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.copy-btn {
  flex: none;
  min-width: 68px;
  height: 26px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--border-subtle);
  background: transparent;
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}

.copy-btn:hover {
  background: var(--bg-hover);
  border-color: var(--border-strong);
  color: var(--text-primary);
}

.copy-btn.is-copied {
  border-color: var(--success);
  color: var(--success);
}

.empty-state {
  padding: 40px 20px;
  border-radius: var(--radius-md);
  border: 1px dashed var(--border-strong);
  background: var(--bg-surface);
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}

.empty-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
}

.empty-copy {
  margin: 0;
  font-size: 13px;
  color: var(--text-secondary);
}

.noscript-box {
  max-width: 720px;
  margin: 32px auto;
  padding: 20px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  background: var(--bg-surface);
  color: var(--text-secondary);
}

@media (max-width: 860px) {
  .mobile-folder-toggle {
    display: inline-flex;
  }

  .shell {
    grid-template-columns: minmax(0, 1fr);
    padding: 14px 14px 32px;
  }

  .sidebar {
    position: static;
    max-height: none;
    display: none;
  }

  .sidebar.is-open {
    display: block;
  }

  .topbar-inner {
    padding: 12px 14px;
  }

  .topbar-controls {
    flex-basis: 100%;
    max-width: none;
  }
}
`

const STARTPAGE_CLIENT_SCRIPT = `
(function () {
  var THEME_STORAGE_KEY = 'curator-startpage-theme-v1';
  var MAX_VISIBLE_TAGS = 24;
  var PAGE_SIZE = 180;
  var SEARCH_DEBOUNCE_MS = 120;
  var dataElement = document.getElementById('curator-startpage-data');
  var appRoot = document.getElementById('curator-startpage-app');

  if (!dataElement || !appRoot) {
    return;
  }

  var payload;
  try {
    payload = JSON.parse(dataElement.textContent || '{}');
  } catch (_parseError) {
    return;
  }

  var folders = Array.isArray(payload.folders) ? payload.folders : [];
  var allTags = Array.isArray(payload.tags) ? payload.tags : [];
  var rawBookmarks = Array.isArray(payload.bookmarks) ? payload.bookmarks : [];
  var includeTags = Boolean(payload.includeTags);
  var includeNotes = Boolean(payload.includeNotes);
  var defaultTheme = payload.defaultTheme === 'light' || payload.defaultTheme === 'system'
    ? payload.defaultTheme
    : 'dark';

  var folderDescendants = buildFolderDescendantMap(folders);

  var state = {
    selectedFolderId: '',
    selectedTag: '',
    searchQuery: '',
    showAllTags: false,
    mobileSidebarOpen: false,
    visibleLimit: PAGE_SIZE,
    theme: resolveInitialTheme(defaultTheme)
  };

  var searchDebounceTimer = null;
  applyTheme(state.theme);

  function isSafeHttpUrl(rawUrl) {
    try {
      var parsed = new URL(String(rawUrl || ''));
      return (
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        !parsed.username &&
        !parsed.password &&
        Boolean(parsed.hostname)
      );
    } catch (_urlError) {
      return false;
    }
  }

  var bookmarks = [];
  for (var safeIndex = 0; safeIndex < rawBookmarks.length; safeIndex += 1) {
    var candidateBookmark = rawBookmarks[safeIndex];
    if (candidateBookmark && isSafeHttpUrl(candidateBookmark.url)) {
      bookmarks.push(candidateBookmark);
    }
  }

  function readStoredTheme() {
    try {
      var saved = window.localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'dark' || saved === 'light') {
        return saved;
      }
    } catch (_storageError) {
      return null;
    }
    return null;
  }

  function writeStoredTheme(nextTheme) {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
    } catch (_storageError) {
      return;
    }
  }

  function resolveEffectiveTheme(themeValue) {
    if (themeValue === 'dark' || themeValue === 'light') {
      return themeValue;
    }
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
      return 'light';
    }
    return 'dark';
  }

  function resolveInitialTheme(fallbackTheme) {
    var stored = readStoredTheme();
    return stored || fallbackTheme;
  }

  function applyTheme(themeValue) {
    document.documentElement.setAttribute('data-theme', themeValue);
  }

  function buildFolderDescendantMap(folderList) {
    var childMap = new Map();
    for (var index = 0; index < folderList.length; index += 1) {
      var folder = folderList[index];
      var parentKey = folder.parentId || '';
      if (!childMap.has(parentKey)) {
        childMap.set(parentKey, []);
      }
      childMap.get(parentKey).push(folder.id);
    }

    var descendantMap = new Map();
    for (var folderIndex = 0; folderIndex < folderList.length; folderIndex += 1) {
      var currentFolder = folderList[folderIndex];
      var visited = new Set();
      var queue = [currentFolder.id];
      while (queue.length > 0) {
        var activeId = queue.pop();
        if (!activeId || visited.has(activeId)) {
          continue;
        }
        visited.add(activeId);
        var children = childMap.get(activeId) || [];
        for (var childIndex = 0; childIndex < children.length; childIndex += 1) {
          queue.push(children[childIndex]);
        }
      }
      descendantMap.set(currentFolder.id, visited);
    }

    return descendantMap;
  }

  function copyLinkToClipboard(urlText, buttonElement) {
    function markCopied() {
      buttonElement.textContent = '已复制';
      buttonElement.classList.add('is-copied');
      window.setTimeout(function () {
        buttonElement.textContent = '复制链接';
        buttonElement.classList.remove('is-copied');
      }, 1600);
    }

    function fallbackCopy() {
      try {
        var helperInput = document.createElement('textarea');
        helperInput.value = urlText;
        helperInput.setAttribute('readonly', 'true');
        helperInput.style.position = 'fixed';
        helperInput.style.opacity = '0';
        document.body.appendChild(helperInput);
        helperInput.select();
        document.execCommand('copy');
        document.body.removeChild(helperInput);
        markCopied();
      } catch (_copyError) {
        buttonElement.textContent = '复制失败';
        window.setTimeout(function () {
          buttonElement.textContent = '复制链接';
        }, 1600);
      }
    }

    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(urlText).then(markCopied, fallbackCopy);
      return;
    }
    fallbackCopy();
  }

  function matchesBookmark(bookmark, queryTokens, activeFolderSet, activeTagLower) {
    if (activeFolderSet && !activeFolderSet.has(bookmark.folderId)) {
      return false;
    }

    if (activeTagLower) {
      var itemTags = Array.isArray(bookmark.tags) ? bookmark.tags : [];
      var hasMatchedTag = false;
      for (var tagIndex = 0; tagIndex < itemTags.length; tagIndex += 1) {
        if (String(itemTags[tagIndex]).toLowerCase() === activeTagLower) {
          hasMatchedTag = true;
          break;
        }
      }
      if (!hasMatchedTag) {
        return false;
      }
    }

    if (queryTokens.length === 0) {
      return true;
    }

    var searchParts = [
      bookmark.title || '',
      bookmark.host || '',
      bookmark.url || '',
      bookmark.folderPath || ''
    ];
    if (includeTags && Array.isArray(bookmark.tags) && bookmark.tags.length > 0) {
      searchParts.push(bookmark.tags.join(' '));
    }
    if (includeNotes && bookmark.notes) {
      searchParts.push(bookmark.notes);
    }
    var haystack = searchParts.join(' ').toLowerCase();

    for (var tokenIndex = 0; tokenIndex < queryTokens.length; tokenIndex += 1) {
      if (haystack.indexOf(queryTokens[tokenIndex]) === -1) {
        return false;
      }
    }
    return true;
  }

  var topbar = document.createElement('header');
  topbar.className = 'topbar';
  var topbarInner = document.createElement('div');
  topbarInner.className = 'topbar-inner';

  var brand = document.createElement('div');
  brand.className = 'brand';
  var brandTitle = document.createElement('h1');
  brandTitle.className = 'brand-title';
  brandTitle.textContent = payload.title || '我的书签导航';
  var brandMeta = document.createElement('p');
  brandMeta.className = 'brand-meta';
  var metaSegments = [
    String(bookmarks.length) + ' 条书签',
    String(folders.length) + ' 个文件夹'
  ];
  if (payload.exportedDateLabel) {
    metaSegments.push('导出于 ' + payload.exportedDateLabel);
  }
  if (payload.subtitle) {
    metaSegments.unshift(payload.subtitle);
  }
  brandMeta.textContent = metaSegments.join(' · ');
  brand.appendChild(brandTitle);
  brand.appendChild(brandMeta);

  var controls = document.createElement('div');
  controls.className = 'topbar-controls';

  var mobileFolderButton = document.createElement('button');
  mobileFolderButton.type = 'button';
  mobileFolderButton.className = 'btn mobile-folder-toggle';
  mobileFolderButton.textContent = '文件夹';
  mobileFolderButton.setAttribute('aria-expanded', 'false');

  var searchBox = document.createElement('div');
  searchBox.className = 'search-box';
  var searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.className = 'search-input';
  searchInput.placeholder = '搜索标题、域名、文件夹或标签…';
  searchInput.setAttribute('aria-label', '搜索书签');
  searchInput.autocomplete = 'off';

  var searchHint = document.createElement('div');
  searchHint.className = 'search-hint';
  var clearSearchButton = document.createElement('button');
  clearSearchButton.type = 'button';
  clearSearchButton.className = 'btn btn-clear';
  clearSearchButton.textContent = '清空';
  clearSearchButton.hidden = true;
  var shortcutBadge = document.createElement('kbd');
  shortcutBadge.className = 'kbd-badge';
  shortcutBadge.textContent = '/';
  shortcutBadge.title = '按 / 快速聚焦搜索';
  searchHint.appendChild(clearSearchButton);
  searchHint.appendChild(shortcutBadge);
  searchBox.appendChild(searchInput);
  searchBox.appendChild(searchHint);

  var themeToggleButton = document.createElement('button');
  themeToggleButton.type = 'button';
  themeToggleButton.className = 'btn';

  function syncThemeButtonLabel() {
    var effective = resolveEffectiveTheme(state.theme);
    themeToggleButton.textContent = effective === 'dark' ? '浅色' : '深色';
    themeToggleButton.setAttribute(
      'aria-label',
      effective === 'dark' ? '切换到浅色主题' : '切换到深色主题'
    );
  }
  syncThemeButtonLabel();

  controls.appendChild(mobileFolderButton);
  controls.appendChild(searchBox);
  controls.appendChild(themeToggleButton);

  topbarInner.appendChild(brand);
  topbarInner.appendChild(controls);
  topbar.appendChild(topbarInner);

  var shell = document.createElement('div');
  shell.className = 'shell';

  var sidebar = document.createElement('aside');
  sidebar.className = 'sidebar';
  sidebar.setAttribute('aria-label', '文件夹导航');
  var sidebarHeading = document.createElement('div');
  sidebarHeading.className = 'sidebar-heading';
  sidebarHeading.textContent = '文件夹';
  var folderListElement = document.createElement('ul');
  folderListElement.className = 'folder-list';
  sidebar.appendChild(sidebarHeading);
  sidebar.appendChild(folderListElement);

  var content = document.createElement('main');
  content.className = 'content';

  var tagBarElement = document.createElement('div');
  tagBarElement.className = 'tag-bar';
  tagBarElement.setAttribute('aria-label', '标签筛选');

  var resultBarElement = document.createElement('div');
  resultBarElement.className = 'result-bar';

  var cardsContainer = document.createElement('div');
  cardsContainer.className = 'cards-grid';

  var loadMoreBar = document.createElement('div');
  loadMoreBar.style.display = 'flex';
  loadMoreBar.style.justifyContent = 'center';
  loadMoreBar.style.marginTop = '16px';

  content.appendChild(tagBarElement);
  content.appendChild(resultBarElement);
  content.appendChild(cardsContainer);
  content.appendChild(loadMoreBar);

  shell.appendChild(sidebar);
  shell.appendChild(content);

  appRoot.replaceChildren(topbar, shell);

  function renderFolders() {
    folderListElement.replaceChildren();

    var allItem = document.createElement('li');
    var allButton = document.createElement('button');
    allButton.type = 'button';
    allButton.className = 'folder-btn' + (state.selectedFolderId === '' ? ' is-active' : '');
    var allLabel = document.createElement('span');
    allLabel.className = 'folder-name';
    allLabel.textContent = '全部书签';
    var allCount = document.createElement('span');
    allCount.className = 'folder-count';
    allCount.textContent = String(bookmarks.length);
    allButton.appendChild(allLabel);
    allButton.appendChild(allCount);
    allButton.addEventListener('click', function () {
      state.selectedFolderId = '';
      state.mobileSidebarOpen = false;
      state.visibleLimit = PAGE_SIZE;
      renderAll();
    });
    allItem.appendChild(allButton);
    folderListElement.appendChild(allItem);

    for (var index = 0; index < folders.length; index += 1) {
      var folder = folders[index];
      var listItem = document.createElement('li');
      var folderButton = document.createElement('button');
      folderButton.type = 'button';
      folderButton.className = 'folder-btn' + (state.selectedFolderId === folder.id ? ' is-active' : '');
      var indentPadding = 10 + Math.min(folder.depth, 6) * 14;
      folderButton.style.paddingLeft = String(indentPadding) + 'px';
      folderButton.title = folder.path;

      var nameSpan = document.createElement('span');
      nameSpan.className = 'folder-name';
      nameSpan.textContent = folder.title;

      var countSpan = document.createElement('span');
      countSpan.className = 'folder-count';
      countSpan.textContent = String(folder.totalBookmarkCount);

      folderButton.appendChild(nameSpan);
      folderButton.appendChild(countSpan);

      (function (targetId) {
        folderButton.addEventListener('click', function () {
          state.selectedFolderId = targetId;
          state.mobileSidebarOpen = false;
          state.visibleLimit = PAGE_SIZE;
          renderAll();
        });
      })(folder.id);

      listItem.appendChild(folderButton);
      folderListElement.appendChild(listItem);
    }

    sidebar.classList.toggle('is-open', state.mobileSidebarOpen);
    mobileFolderButton.setAttribute('aria-expanded', state.mobileSidebarOpen ? 'true' : 'false');
  }

  function renderTags() {
    tagBarElement.replaceChildren();
    if (!includeTags || allTags.length === 0) {
      tagBarElement.hidden = true;
      return;
    }

    tagBarElement.hidden = false;

    var allTagButton = document.createElement('button');
    allTagButton.type = 'button';
    allTagButton.className = 'tag-pill' + (state.selectedTag === '' ? ' is-active' : '');
    allTagButton.textContent = '全部标签';
    allTagButton.addEventListener('click', function () {
      state.selectedTag = '';
      state.visibleLimit = PAGE_SIZE;
      renderAll();
    });
    tagBarElement.appendChild(allTagButton);

    var visibleLimit = state.showAllTags ? allTags.length : Math.min(allTags.length, MAX_VISIBLE_TAGS);
    for (var index = 0; index < visibleLimit; index += 1) {
      var facet = allTags[index];
      var pill = document.createElement('button');
      pill.type = 'button';
      var isSelected = state.selectedTag.toLowerCase() === facet.tag.toLowerCase();
      pill.className = 'tag-pill' + (isSelected ? ' is-active' : '');

      var labelSpan = document.createElement('span');
      labelSpan.textContent = facet.tag;
      var countSpan = document.createElement('span');
      countSpan.className = 'tag-count';
      countSpan.textContent = String(facet.count);

      pill.appendChild(labelSpan);
      pill.appendChild(countSpan);

      (function (tagName) {
        pill.addEventListener('click', function () {
          if (state.selectedTag.toLowerCase() === tagName.toLowerCase()) {
            state.selectedTag = '';
          } else {
            state.selectedTag = tagName;
          }
          state.visibleLimit = PAGE_SIZE;
          renderAll();
        });
      })(facet.tag);

      tagBarElement.appendChild(pill);
    }

    if (allTags.length > MAX_VISIBLE_TAGS) {
      var toggleMoreButton = document.createElement('button');
      toggleMoreButton.type = 'button';
      toggleMoreButton.className = 'tag-pill';
      toggleMoreButton.textContent = state.showAllTags
        ? '收起标签'
        : '展开其余 ' + String(allTags.length - MAX_VISIBLE_TAGS) + ' 个标签';
      toggleMoreButton.addEventListener('click', function () {
        state.showAllTags = !state.showAllTags;
        renderTags();
      });
      tagBarElement.appendChild(toggleMoreButton);
    }
  }

  function renderBookmarks() {
    var trimmedQuery = state.searchQuery.trim().toLowerCase();
    var queryTokens = trimmedQuery ? trimmedQuery.split(/\s+/).filter(Boolean) : [];
    var activeFolderSet = state.selectedFolderId
      ? folderDescendants.get(state.selectedFolderId) || null
      : null;
    var activeTagLower = state.selectedTag.trim().toLowerCase();

    var filtered = [];
    for (var index = 0; index < bookmarks.length; index += 1) {
      var bookmark = bookmarks[index];
      if (matchesBookmark(bookmark, queryTokens, activeFolderSet, activeTagLower)) {
        filtered.push(bookmark);
      }
    }

    var hasActiveFilter = Boolean(
      state.selectedFolderId || state.selectedTag || trimmedQuery
    );

    resultBarElement.replaceChildren();
    var resultText = document.createElement('span');
    var activeFolderName = '全部书签';
    if (state.selectedFolderId) {
      for (var folderIndex = 0; folderIndex < folders.length; folderIndex += 1) {
        if (folders[folderIndex].id === state.selectedFolderId) {
          activeFolderName = folders[folderIndex].path;
          break;
        }
      }
    }
    var summaryParts = [activeFolderName, '显示 ' + String(filtered.length) + ' / ' + String(bookmarks.length) + ' 条'];
    if (state.selectedTag) {
      summaryParts.push('标签：' + state.selectedTag);
    }
    resultText.textContent = summaryParts.join(' · ');
    resultBarElement.appendChild(resultText);

    if (hasActiveFilter) {
      var resetButton = document.createElement('button');
      resetButton.type = 'button';
      resetButton.className = 'btn btn-compact';
      resetButton.textContent = '重置筛选';
      resetButton.addEventListener('click', function () {
        if (searchDebounceTimer !== null) {
          window.clearTimeout(searchDebounceTimer);
          searchDebounceTimer = null;
        }
        state.selectedFolderId = '';
        state.selectedTag = '';
        state.searchQuery = '';
        state.visibleLimit = PAGE_SIZE;
        searchInput.value = '';
        clearSearchButton.hidden = true;
        renderAll();
      });
      resultBarElement.appendChild(resetButton);
    }

    cardsContainer.replaceChildren();
    loadMoreBar.replaceChildren();

    if (filtered.length === 0) {
      cardsContainer.className = '';
      var emptyBox = document.createElement('div');
      emptyBox.className = 'empty-state';

      var emptyTitle = document.createElement('h2');
      emptyTitle.className = 'empty-title';
      emptyTitle.textContent = bookmarks.length === 0
        ? '当前导航页暂无书签'
        : '没有找到匹配的书签';

      var emptyCopy = document.createElement('p');
      emptyCopy.className = 'empty-copy';
      emptyCopy.textContent = bookmarks.length === 0
        ? '你可以在 Curator 扩展中整理书签后重新导出。'
        : '试试更换搜索关键词，或清空当前的文件夹与标签筛选。';

      emptyBox.appendChild(emptyTitle);
      emptyBox.appendChild(emptyCopy);

      if (hasActiveFilter) {
        var emptyResetButton = document.createElement('button');
        emptyResetButton.type = 'button';
        emptyResetButton.className = 'btn';
        emptyResetButton.textContent = '清空全部筛选';
        emptyResetButton.addEventListener('click', function () {
          if (searchDebounceTimer !== null) {
            window.clearTimeout(searchDebounceTimer);
            searchDebounceTimer = null;
          }
          state.selectedFolderId = '';
          state.selectedTag = '';
          state.searchQuery = '';
          state.visibleLimit = PAGE_SIZE;
          searchInput.value = '';
          clearSearchButton.hidden = true;
          renderAll();
        });
        emptyBox.appendChild(emptyResetButton);
      }

      cardsContainer.appendChild(emptyBox);
      return;
    }

    cardsContainer.className = 'cards-grid';
    var fragment = document.createDocumentFragment();
    var renderCount = Math.min(filtered.length, state.visibleLimit);

    for (var itemIndex = 0; itemIndex < renderCount; itemIndex += 1) {
      var currentBookmark = filtered[itemIndex];
      var card = document.createElement('article');
      card.className = 'bookmark-card';

      var cardTop = document.createElement('div');
      cardTop.className = 'card-top';

      var monogramBadge = document.createElement('div');
      monogramBadge.className = 'monogram';
      monogramBadge.setAttribute('data-tone', String(currentBookmark.monogramTone || 0));
      monogramBadge.setAttribute('aria-hidden', 'true');
      monogramBadge.textContent = currentBookmark.monogram || '#';

      var cardMain = document.createElement('div');
      cardMain.className = 'card-main';

      var link = document.createElement('a');
      link.className = 'card-link';
      link.href = currentBookmark.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.title = currentBookmark.title;
      link.textContent = currentBookmark.title;

      var hostLine = document.createElement('span');
      hostLine.className = 'card-host';
      hostLine.title = currentBookmark.url;
      hostLine.textContent = currentBookmark.host;

      cardMain.appendChild(link);
      cardMain.appendChild(hostLine);
      cardTop.appendChild(monogramBadge);
      cardTop.appendChild(cardMain);
      card.appendChild(cardTop);

      if (includeNotes && currentBookmark.notes) {
        var noteBlock = document.createElement('p');
        noteBlock.className = 'card-note';
        noteBlock.textContent = currentBookmark.notes;
        card.appendChild(noteBlock);
      }

      if (includeTags && Array.isArray(currentBookmark.tags) && currentBookmark.tags.length > 0) {
        var tagsWrap = document.createElement('div');
        tagsWrap.className = 'card-tags';
        for (var cardTagIndex = 0; cardTagIndex < currentBookmark.tags.length; cardTagIndex += 1) {
          var cardTagText = currentBookmark.tags[cardTagIndex];
          var isCardTagSelected = Boolean(state.selectedTag) &&
            state.selectedTag.toLowerCase() === String(cardTagText || '').toLowerCase();
          var cardTagButton = document.createElement('button');
          cardTagButton.type = 'button';
          cardTagButton.className = 'card-tag' + (isCardTagSelected ? ' is-active' : '');
          cardTagButton.setAttribute('aria-pressed', isCardTagSelected ? 'true' : 'false');
          cardTagButton.textContent = cardTagText;
          (function (tagValue) {
            cardTagButton.addEventListener('click', function () {
              var sameTag = Boolean(state.selectedTag) &&
                state.selectedTag.toLowerCase() === String(tagValue || '').toLowerCase();
              state.selectedTag = sameTag ? '' : tagValue;
              state.visibleLimit = PAGE_SIZE;
              renderAll();
            });
          })(cardTagText);
          tagsWrap.appendChild(cardTagButton);
        }
        card.appendChild(tagsWrap);
      }

      var footer = document.createElement('div');
      footer.className = 'card-footer';

      var folderLabel = document.createElement('span');
      folderLabel.className = 'card-folder';
      folderLabel.title = currentBookmark.folderPath || '';
      folderLabel.textContent = currentBookmark.folderPath || '';

      var copyButton = document.createElement('button');
      copyButton.type = 'button';
      copyButton.className = 'copy-btn';
      copyButton.textContent = '复制链接';
      (function (targetUrl, targetButton) {
        copyButton.addEventListener('click', function () {
          copyLinkToClipboard(targetUrl, targetButton);
        });
      })(currentBookmark.url, copyButton);

      footer.appendChild(folderLabel);
      footer.appendChild(copyButton);
      card.appendChild(footer);

      fragment.appendChild(card);
    }

    cardsContainer.appendChild(fragment);

    if (filtered.length > renderCount) {
      var loadMoreButton = document.createElement('button');
      loadMoreButton.type = 'button';
      loadMoreButton.className = 'btn';
      loadMoreButton.textContent =
        '加载更多（剩余 ' + String(filtered.length - renderCount) + ' 条）';
      loadMoreButton.addEventListener('click', function () {
        state.visibleLimit += PAGE_SIZE;
        renderBookmarks();
      });
      loadMoreBar.appendChild(loadMoreButton);
    }
  }

  function renderAll() {
    renderFolders();
    renderTags();
    renderBookmarks();
  }

  mobileFolderButton.addEventListener('click', function () {
    state.mobileSidebarOpen = !state.mobileSidebarOpen;
    sidebar.classList.toggle('is-open', state.mobileSidebarOpen);
    mobileFolderButton.setAttribute('aria-expanded', state.mobileSidebarOpen ? 'true' : 'false');
  });

  themeToggleButton.addEventListener('click', function () {
    var effective = resolveEffectiveTheme(state.theme);
    var nextTheme = effective === 'dark' ? 'light' : 'dark';
    state.theme = nextTheme;
    applyTheme(nextTheme);
    writeStoredTheme(nextTheme);
    syncThemeButtonLabel();
  });

  searchInput.addEventListener('input', function () {
    state.searchQuery = searchInput.value;
    state.visibleLimit = PAGE_SIZE;
    clearSearchButton.hidden = state.searchQuery.length === 0;
    if (searchDebounceTimer !== null) {
      window.clearTimeout(searchDebounceTimer);
    }
    searchDebounceTimer = window.setTimeout(function () {
      searchDebounceTimer = null;
      renderBookmarks();
    }, SEARCH_DEBOUNCE_MS);
  });

  clearSearchButton.addEventListener('click', function () {
    if (searchDebounceTimer !== null) {
      window.clearTimeout(searchDebounceTimer);
      searchDebounceTimer = null;
    }
    state.searchQuery = '';
    state.visibleLimit = PAGE_SIZE;
    searchInput.value = '';
    clearSearchButton.hidden = true;
    searchInput.focus();
    renderBookmarks();
  });

  document.addEventListener('keydown', function (keyboardEvent) {
    if (keyboardEvent.isComposing || keyboardEvent.keyCode === 229) {
      return;
    }
    if (keyboardEvent.key === '/' && !keyboardEvent.ctrlKey && !keyboardEvent.metaKey && !keyboardEvent.altKey) {
      var activeElement = document.activeElement;
      var activeTagName = activeElement && activeElement.tagName
        ? activeElement.tagName.toLowerCase()
        : '';
      var isEditable = Boolean(activeElement && activeElement.isContentEditable);
      if (activeTagName !== 'input' && activeTagName !== 'textarea' && !isEditable) {
        keyboardEvent.preventDefault();
        searchInput.focus();
        searchInput.select();
      }
      return;
    }

    if (keyboardEvent.key === 'Escape') {
      if (state.searchQuery) {
        keyboardEvent.preventDefault();
        if (searchDebounceTimer !== null) {
          window.clearTimeout(searchDebounceTimer);
          searchDebounceTimer = null;
        }
        state.searchQuery = '';
        state.visibleLimit = PAGE_SIZE;
        searchInput.value = '';
        clearSearchButton.hidden = true;
        renderBookmarks();
      } else if (document.activeElement === searchInput) {
        searchInput.blur();
      }
    }
  });

  if (window.matchMedia) {
    var lightMedia = window.matchMedia('(prefers-color-scheme: light)');
    var onSystemThemeChange = function () {
      if (state.theme === 'system') {
        syncThemeButtonLabel();
      }
    };
    if (typeof lightMedia.addEventListener === 'function') {
      lightMedia.addEventListener('change', onSystemThemeChange);
    }
  }

  renderAll();
})();
`

export function generateStartpageHtml(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[],
  tagIndex?: BookmarkTagIndex | null,
  options?: StartpageExportOptions
): StartpageHtmlExportResult {
  const exportedAt = resolveValidDate(options?.exportedAt)
  const model = buildStartpageExportModel(tree, tagIndex, {
    ...options,
    exportedAt
  })
  const { payload, summary } = model

  const escapedTitle = escapeStartpageHtml(payload.title)
  const escapedSubtitle = escapeStartpageHtml(
    payload.subtitle || `${summary.scopeTitle} · ${summary.bookmarkCount} 条书签`
  )
  const escapedScopeTitle = escapeStartpageHtml(summary.scopeTitle)
  const serializedPayload = serializeStartpageJson(payload)
  const suggestedFilename = formatStartpageSuggestedFilename(exportedAt)

  const html = [
    '<!DOCTYPE html>',
    `<html lang="zh-CN" data-theme="${payload.defaultTheme}" data-default-theme="${payload.defaultTheme}">`,
    '<head>',
    '<meta charset="UTF-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    `<meta name="description" content="${escapedSubtitle}">`,
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; script-src \'unsafe-inline\'; img-src \'none\'; connect-src \'none\'; font-src \'none\'; frame-src \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\'">',
    `<title>${escapedTitle}</title>`,
    '<style>',
    STARTPAGE_STYLES.trim(),
    '</style>',
    '</head>',
    '<body>',
    '<div id="curator-startpage-app"></div>',
    `<noscript><div class="noscript-box"><h1>${escapedTitle}</h1><p>${escapedScopeTitle}共包含 ${summary.bookmarkCount} 条书签（${summary.folderCount} 个文件夹）。请启用浏览器 JavaScript 以使用离线搜索、目录筛选与一键复制功能。</p></div></noscript>`,
    `<script id="curator-startpage-data" type="application/json">${serializedPayload}</script>`,
    '<script>',
    STARTPAGE_CLIENT_SCRIPT.trim(),
    '</script>',
    '</body>',
    '</html>',
    ''
  ].join('\n')

  return {
    html,
    summary,
    suggestedFilename
  }
}
