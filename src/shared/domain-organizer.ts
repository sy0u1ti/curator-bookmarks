import { withSuppressedAutoBookmarkMutations } from './auto-mutation-suppression.js'
import {
  getBookmarkById,
  getBookmarkTree,
  moveBookmark,
  removeBookmark
} from './bookmarks-api.js'

export type DomainClusterSortMode = 'count-desc' | 'scattered-desc' | 'domain-asc'

export interface DomainClusterBookmark {
  id: string
  title: string
  url: string
  parentId: string
  index: number
  folderPath: string
  dateAdded: number
}

export interface DomainCluster {
  domain: string
  count: number
  folderCount: number
  folderPaths: string[]
  isScattered: boolean
  suggestedTag: string
  suggestedFolderName: string
  bookmarks: DomainClusterBookmark[]
}

export interface DomainOrganizerScanResult {
  totalBookmarks: number
  eligibleBookmarks: number
  domainCount: number
  scatteredDomainCount: number
  clusters: DomainCluster[]
}

export interface DomainOrganizerScanOptions {
  scopeFolderId?: string
  minCount?: number
  mergeSubdomains?: boolean
}

export interface DomainClusterFilterOptions {
  query?: string
  onlyScattered?: boolean
  sortMode?: DomainClusterSortMode
}

export interface DomainMovePlanItem {
  bookmarkId: string
  title: string
  url: string
  domain: string
  originalParentId: string
  originalIndex: number
  targetFolderId: string
}

export interface DomainMovePlan {
  moves: DomainMovePlanItem[]
  skippedAlreadyInTarget: number
}

export interface DomainMoveUndoEntry {
  bookmarkId: string
  title: string
  url: string
  domain: string
  originalParentId: string
  originalIndex: number
  targetFolderId: string
}

export interface DomainMoveApplyDeps {
  getBookmarkById?: (bookmarkId: string) => Promise<chrome.bookmarks.BookmarkTreeNode | null>
  moveBookmark?: (
    bookmarkId: string,
    parentId: string,
    index?: number
  ) => Promise<chrome.bookmarks.BookmarkTreeNode | void>
}

export interface DomainMoveApplyResult {
  movedCount: number
  skippedStaleCount: number
  failedCount: number
  undoEntries: DomainMoveUndoEntry[]
}

export interface DomainMoveUndoDeps {
  getBookmarkById?: (bookmarkId: string) => Promise<chrome.bookmarks.BookmarkTreeNode | null>
  moveBookmark?: (
    bookmarkId: string,
    parentId: string,
    index?: number
  ) => Promise<chrome.bookmarks.BookmarkTreeNode | void>
  getChildren?: (folderId: string) => Promise<chrome.bookmarks.BookmarkTreeNode[]>
}

export interface DomainMoveUndoResult {
  restoredCount: number
  skippedCount: number
  failedCount: number
}

export interface DomainLabelSuggestion {
  tag: string
  folderName: string
}

const BOOKMARK_ROOT_CONTAINER_ID = '0'
const ALL_SCOPE_FOLDER_ID = 'all'
const DEFAULT_MIN_CLUSTER_COUNT = 2
const MAX_TREE_DEPTH = 64
const MAX_SUGGESTED_TAG_LENGTH = 24
const MAX_SUGGESTED_FOLDER_LENGTH = 40

const POPULAR_DOMAIN_LABELS: Readonly<Record<string, DomainLabelSuggestion>> = {
  'github.com': { tag: 'GitHub', folderName: 'GitHub' },
  'gist.github.com': { tag: 'GitHub', folderName: 'GitHub' },
  'gitlab.com': { tag: 'GitLab', folderName: 'GitLab' },
  'zhihu.com': { tag: '知乎', folderName: '知乎' },
  'zhuanlan.zhihu.com': { tag: '知乎', folderName: '知乎' },
  'bilibili.com': { tag: '哔哩哔哩', folderName: '哔哩哔哩' },
  'b23.tv': { tag: '哔哩哔哩', folderName: '哔哩哔哩' },
  'youtube.com': { tag: 'YouTube', folderName: 'YouTube' },
  'youtu.be': { tag: 'YouTube', folderName: 'YouTube' },
  'juejin.cn': { tag: '掘金', folderName: '掘金' },
  'developer.mozilla.org': { tag: 'MDN', folderName: 'MDN' },
  'stackoverflow.com': { tag: 'StackOverflow', folderName: 'StackOverflow' },
  'notion.so': { tag: 'Notion', folderName: 'Notion' },
  'figma.com': { tag: 'Figma', folderName: 'Figma' },
  'reddit.com': { tag: 'Reddit', folderName: 'Reddit' },
  'x.com': { tag: 'X', folderName: 'X' },
  'twitter.com': { tag: 'X', folderName: 'X' },
  'npmjs.com': { tag: 'npm', folderName: 'npm' },
  'huggingface.co': { tag: 'HuggingFace', folderName: 'HuggingFace' },
  'medium.com': { tag: 'Medium', folderName: 'Medium' },
  'dev.to': { tag: 'DEV', folderName: 'DEV' },
  'v2ex.com': { tag: 'V2EX', folderName: 'V2EX' },
  'xiaohongshu.com': { tag: '小红书', folderName: '小红书' },
  'douban.com': { tag: '豆瓣', folderName: '豆瓣' },
  'weibo.com': { tag: '微博', folderName: '微博' },
  'jianshu.com': { tag: '简书', folderName: '简书' },
  'csdn.net': { tag: 'CSDN', folderName: 'CSDN' },
  'cnblogs.com': { tag: '博客园', folderName: '博客园' },
  'feishu.cn': { tag: '飞书', folderName: '飞书' },
  'yuque.com': { tag: '语雀', folderName: '语雀' },
  'openai.com': { tag: 'OpenAI', folderName: 'OpenAI' },
  'chatgpt.com': { tag: 'ChatGPT', folderName: 'ChatGPT' },
  'claude.ai': { tag: 'Claude', folderName: 'Claude' },
  'arxiv.org': { tag: 'arXiv', folderName: 'arXiv' },
  'wikipedia.org': { tag: 'Wikipedia', folderName: 'Wikipedia' },
  'zh.wikipedia.org': { tag: '维基百科', folderName: '维基百科' },
  'news.ycombinator.com': { tag: 'HackerNews', folderName: 'HackerNews' },
  'vercel.com': { tag: 'Vercel', folderName: 'Vercel' },
  'cloudflare.com': { tag: 'Cloudflare', folderName: 'Cloudflare' },
  'linear.app': { tag: 'Linear', folderName: 'Linear' },
  'dribbble.com': { tag: 'Dribbble', folderName: 'Dribbble' },
  'behance.net': { tag: 'Behance', folderName: 'Behance' },
  'producthunt.com': { tag: 'ProductHunt', folderName: 'ProductHunt' },
  'linkedin.com': { tag: 'LinkedIn', folderName: 'LinkedIn' },
  'discord.com': { tag: 'Discord', folderName: 'Discord' },
  'docs.google.com': { tag: 'Google Docs', folderName: 'Google Docs' },
  'drive.google.com': { tag: 'Google Drive', folderName: 'Google Drive' },
  'mail.google.com': { tag: 'Gmail', folderName: 'Gmail' },
  'taobao.com': { tag: '淘宝', folderName: '淘宝' },
  'jd.com': { tag: '京东', folderName: '京东' },
  'amazon.com': { tag: 'Amazon', folderName: 'Amazon' }
}

const COMMON_SECOND_LEVEL_TLDS: ReadonlySet<string> = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'com.cn',
  'net.cn',
  'org.cn',
  'gov.cn',
  'edu.cn',
  'com.hk',
  'com.tw',
  'org.tw',
  'co.jp',
  'ne.jp',
  'or.jp',
  'com.au',
  'net.au',
  'org.au',
  'co.kr',
  'com.sg',
  'com.br'
])

interface LocatedFolderScope {
  node: chrome.bookmarks.BookmarkTreeNode
  path: string
}

function truncateSafeLabel(rawValue: string, maxLength: number): string {
  const collapsed = rawValue.replace(/\s+/g, ' ').trim()
  if (collapsed.length <= maxLength) {
    return collapsed
  }
  return collapsed.slice(0, maxLength).replace(/[-_\s]+$/g, '').trim()
}

function formatCapitalizedFolderName(baseLabel: string): string {
  const words = baseLabel
    .split(/[-_]+/g)
    .map((word) => word.trim())
    .filter(Boolean)
  if (words.length === 0) {
    return baseLabel
  }
  return words
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

const MULTI_TENANT_HOSTING_SUFFIXES = new Set([
  'github.io',
  'gitlab.io',
  'gitee.io',
  'vercel.app',
  'netlify.app',
  'pages.dev',
  'workers.dev',
  'blogspot.com',
  'wordpress.com',
  'readthedocs.io',
  'notion.site',
  'herokuapp.com',
  'appspot.com',
  'web.app',
  'firebaseapp.com',
  'onrender.com',
  'fly.dev'
])

function isIpHostname(hostname: string): boolean {
  if (hostname.includes(':')) {
    return true
  }
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)
}

function extractFallbackBaseLabel(normalizedDomain: string): string {
  if (!normalizedDomain || isIpHostname(normalizedDomain)) {
    return normalizedDomain
  }

  const segments = normalizedDomain.split('.').filter(Boolean)
  if (segments.length === 0) {
    return normalizedDomain
  }
  if (segments.length === 1) {
    return segments[0]
  }

  if (segments.length >= 3) {
    const trailingPair = `${segments[segments.length - 2]}.${segments[segments.length - 1]}`
    if (
      COMMON_SECOND_LEVEL_TLDS.has(trailingPair) ||
      MULTI_TENANT_HOSTING_SUFFIXES.has(trailingPair)
    ) {
      return segments[segments.length - 3]
    }
  }

  return segments[segments.length - 2]
}

export function extractRootSiteDomain(domain: string): string {
  const normalized = String(domain || '')
    .trim()
    .toLowerCase()
    .replace(/\.+$/g, '')
    .replace(/^www\./, '')
  if (!normalized || isIpHostname(normalized)) {
    return normalized
  }

  const segments = normalized.split('.').filter(Boolean)
  if (segments.length <= 2) {
    return normalized
  }

  const trailingPair = `${segments[segments.length - 2]}.${segments[segments.length - 1]}`
  if (
    COMMON_SECOND_LEVEL_TLDS.has(trailingPair) ||
    MULTI_TENANT_HOSTING_SUFFIXES.has(trailingPair)
  ) {
    return segments.slice(-3).join('.')
  }

  return trailingPair
}

export function suggestMultiClusterFolderName(
  clusters: readonly Pick<DomainCluster, 'suggestedFolderName'>[]
): string {
  if (!clusters.length) {
    return ''
  }

  const uniqueNames: string[] = []
  const seenLower = new Set<string>()
  for (const cluster of clusters) {
    const cleaned = String(cluster.suggestedFolderName || '').trim()
    if (!cleaned) {
      continue
    }
    const lowered = cleaned.toLowerCase()
    if (!seenLower.has(lowered)) {
      seenLower.add(lowered)
      uniqueNames.push(cleaned)
    }
  }

  if (uniqueNames.length === 0) {
    return clusters.length === 1 ? '' : `域名等 ${clusters.length} 个域名`
  }
  if (uniqueNames.length === 1) {
    return uniqueNames[0]
  }
  return `${uniqueNames[0]}等 ${clusters.length} 个域名`
}

export function normalizeClusterDomain(url?: string): string {
  if (!url || typeof url !== 'string') {
    return ''
  }
  const trimmedUrl = url.trim()
  if (!trimmedUrl) {
    return ''
  }
  try {
    const parsedUrl = new URL(trimmedUrl)
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return ''
    }
    const normalizedHost = parsedUrl.hostname.toLowerCase().replace(/\.+$/g, '')
    if (!normalizedHost) {
      return ''
    }
    const withoutWww = normalizedHost.startsWith('www.')
      ? normalizedHost.slice(4)
      : normalizedHost
    return withoutWww || normalizedHost
  } catch {
    return ''
  }
}

export function suggestDomainLabel(domain: string): DomainLabelSuggestion {
  const normalizedDomain = String(domain || '')
    .trim()
    .toLowerCase()
    .replace(/\.+$/g, '')
    .replace(/^www\./, '')

  if (!normalizedDomain) {
    return { tag: '', folderName: '' }
  }

  const exactMatch = POPULAR_DOMAIN_LABELS[normalizedDomain]
  if (exactMatch) {
    return {
      tag: truncateSafeLabel(exactMatch.tag, MAX_SUGGESTED_TAG_LENGTH),
      folderName: truncateSafeLabel(exactMatch.folderName, MAX_SUGGESTED_FOLDER_LENGTH)
    }
  }

  const domainSegments = normalizedDomain.split('.').filter(Boolean)
  for (let startIndex = 1; startIndex <= domainSegments.length - 2; startIndex += 1) {
    const suffixCandidate = domainSegments.slice(startIndex).join('.')
    if (MULTI_TENANT_HOSTING_SUFFIXES.has(suffixCandidate)) {
      continue
    }
    const suffixMatch = POPULAR_DOMAIN_LABELS[suffixCandidate]
    if (suffixMatch) {
      return {
        tag: truncateSafeLabel(suffixMatch.tag, MAX_SUGGESTED_TAG_LENGTH),
        folderName: truncateSafeLabel(suffixMatch.folderName, MAX_SUGGESTED_FOLDER_LENGTH)
      }
    }
  }

  const baseLabel = extractFallbackBaseLabel(normalizedDomain)
  const safeTag = truncateSafeLabel(baseLabel, MAX_SUGGESTED_TAG_LENGTH)
  const formattedFolder = isIpHostname(normalizedDomain)
    ? baseLabel
    : formatCapitalizedFolderName(baseLabel)
  const safeFolderName = truncateSafeLabel(formattedFolder, MAX_SUGGESTED_FOLDER_LENGTH)

  return {
    tag: safeTag,
    folderName: safeFolderName || safeTag
  }
}

function isFolderNode(node: chrome.bookmarks.BookmarkTreeNode | null | undefined): boolean {
  return Boolean(node) && !node?.url
}

function getDisplayFolderTitle(node: chrome.bookmarks.BookmarkTreeNode): string {
  const trimmedTitle = typeof node.title === 'string' ? node.title.trim() : ''
  return trimmedTitle || '未命名文件夹'
}

function getDisplayBookmarkTitle(node: chrome.bookmarks.BookmarkTreeNode): string {
  const trimmedTitle = typeof node.title === 'string' ? node.title.trim() : ''
  return trimmedTitle || node.url || '未命名书签'
}

function getTopLevelNodes(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[]
): chrome.bookmarks.BookmarkTreeNode[] {
  const topLevelNodes: chrome.bookmarks.BookmarkTreeNode[] = []
  const seenIds = new Set<string>()

  for (const rootCandidate of tree) {
    if (!rootCandidate) {
      continue
    }
    const candidateId = String(rootCandidate.id)
    if (candidateId === BOOKMARK_ROOT_CONTAINER_ID && isFolderNode(rootCandidate)) {
      for (const childNode of rootCandidate.children || []) {
        if (!childNode) {
          continue
        }
        const childId = String(childNode.id)
        if (seenIds.has(childId)) {
          continue
        }
        seenIds.add(childId)
        topLevelNodes.push(childNode)
      }
      continue
    }

    if (seenIds.has(candidateId)) {
      continue
    }
    seenIds.add(candidateId)
    topLevelNodes.push(rootCandidate)
  }

  return topLevelNodes
}

function locateScopeFolder(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[],
  scopeFolderId: string
): LocatedFolderScope | null {
  const topLevelNodes = getTopLevelNodes(tree)
  const visitedIds = new Set<string>()

  const searchNode = (
    node: chrome.bookmarks.BookmarkTreeNode,
    parentPath: string,
    depth: number
  ): LocatedFolderScope | null => {
    if (depth > MAX_TREE_DEPTH || !isFolderNode(node)) {
      return null
    }
    const nodeId = String(node.id)
    if (visitedIds.has(nodeId)) {
      return null
    }
    visitedIds.add(nodeId)

    const currentTitle = getDisplayFolderTitle(node)
    const currentPath = parentPath ? `${parentPath} / ${currentTitle}` : currentTitle
    if (nodeId === scopeFolderId) {
      return { node, path: currentPath }
    }

    for (const childNode of node.children || []) {
      if (!isFolderNode(childNode)) {
        continue
      }
      const match = searchNode(childNode, currentPath, depth + 1)
      if (match) {
        return match
      }
    }

    return null
  }

  for (const rootNode of topLevelNodes) {
    const found = searchNode(rootNode, '', 0)
    if (found) {
      return found
    }
  }

  return null
}

function compareClusters(
  leftCluster: DomainCluster,
  rightCluster: DomainCluster,
  sortMode: DomainClusterSortMode
): number {
  if (sortMode === 'scattered-desc') {
    if (leftCluster.folderCount !== rightCluster.folderCount) {
      return rightCluster.folderCount - leftCluster.folderCount
    }
    if (leftCluster.count !== rightCluster.count) {
      return rightCluster.count - leftCluster.count
    }
    return leftCluster.domain.localeCompare(rightCluster.domain)
  }

  if (sortMode === 'domain-asc') {
    return leftCluster.domain.localeCompare(rightCluster.domain)
  }

  if (leftCluster.count !== rightCluster.count) {
    return rightCluster.count - leftCluster.count
  }
  if (leftCluster.folderCount !== rightCluster.folderCount) {
    return rightCluster.folderCount - leftCluster.folderCount
  }
  return leftCluster.domain.localeCompare(rightCluster.domain)
}

export function scanBookmarksByDomain(
  tree: readonly chrome.bookmarks.BookmarkTreeNode[],
  options: DomainOrganizerScanOptions = {}
): DomainOrganizerScanResult {
  const normalizedScopeId = String(options.scopeFolderId || '').trim()
  const hasExplicitScope =
    Boolean(normalizedScopeId) &&
    normalizedScopeId !== BOOKMARK_ROOT_CONTAINER_ID &&
    normalizedScopeId !== ALL_SCOPE_FOLDER_ID
  const minCount =
    typeof options.minCount === 'number' && Number.isFinite(options.minCount)
      ? Math.max(1, Math.floor(options.minCount))
      : DEFAULT_MIN_CLUSTER_COUNT

  let totalBookmarks = 0
  let eligibleBookmarks = 0
  const bookmarksByDomain = new Map<string, DomainClusterBookmark[]>()
  const visitedNodeIds = new Set<string>()

  const collectBookmarkNode = (
    bookmarkNode: chrome.bookmarks.BookmarkTreeNode,
    currentFolderId: string,
    currentFolderPath: string,
    fallbackIndex: number
  ) => {
    const bookmarkId = String(bookmarkNode.id)
    if (visitedNodeIds.has(bookmarkId)) {
      return
    }
    visitedNodeIds.add(bookmarkId)

    totalBookmarks += 1
    const rawUrl = typeof bookmarkNode.url === 'string' ? bookmarkNode.url : ''
    const normalizedDomain = normalizeClusterDomain(rawUrl)
    if (!normalizedDomain) {
      return
    }
    const clusterDomain = options.mergeSubdomains
      ? extractRootSiteDomain(normalizedDomain) || normalizedDomain
      : normalizedDomain

    eligibleBookmarks += 1
    const parentId = String(bookmarkNode.parentId ?? currentFolderId)
    const index =
      typeof bookmarkNode.index === 'number' && Number.isFinite(bookmarkNode.index)
        ? bookmarkNode.index
        : fallbackIndex
    const dateAdded =
      typeof bookmarkNode.dateAdded === 'number' && Number.isFinite(bookmarkNode.dateAdded)
        ? bookmarkNode.dateAdded
        : 0

    const entry: DomainClusterBookmark = {
      id: bookmarkId,
      title: getDisplayBookmarkTitle(bookmarkNode),
      url: rawUrl,
      parentId,
      index,
      folderPath: currentFolderPath || '未命名文件夹',
      dateAdded
    }

    const existingList = bookmarksByDomain.get(clusterDomain)
    if (existingList) {
      existingList.push(entry)
    } else {
      bookmarksByDomain.set(clusterDomain, [entry])
    }
  }

  const walkFolderChildren = (
    folderNode: chrome.bookmarks.BookmarkTreeNode,
    folderPath: string,
    depth: number
  ) => {
    if (depth > MAX_TREE_DEPTH) {
      return
    }
    const folderId = String(folderNode.id)
    if (visitedNodeIds.has(folderId)) {
      return
    }
    visitedNodeIds.add(folderId)

    const children = Array.isArray(folderNode.children) ? folderNode.children : []
    for (let childIndex = 0; childIndex < children.length; childIndex += 1) {
      const childNode = children[childIndex]
      if (!childNode) {
        continue
      }
      if (isFolderNode(childNode)) {
        const childTitle = getDisplayFolderTitle(childNode)
        const childPath = folderPath ? `${folderPath} / ${childTitle}` : childTitle
        walkFolderChildren(childNode, childPath, depth + 1)
      } else {
        collectBookmarkNode(childNode, folderId, folderPath, childIndex)
      }
    }
  }

  if (hasExplicitScope) {
    const locatedScope = locateScopeFolder(tree, normalizedScopeId)
    if (!locatedScope) {
      return {
        totalBookmarks: 0,
        eligibleBookmarks: 0,
        domainCount: 0,
        scatteredDomainCount: 0,
        clusters: []
      }
    }
    walkFolderChildren(locatedScope.node, locatedScope.path, 0)
  } else {
    const topLevelNodes = getTopLevelNodes(tree)
    for (let rootIndex = 0; rootIndex < topLevelNodes.length; rootIndex += 1) {
      const topNode = topLevelNodes[rootIndex]
      if (isFolderNode(topNode)) {
        walkFolderChildren(topNode, getDisplayFolderTitle(topNode), 0)
      } else {
        collectBookmarkNode(topNode, BOOKMARK_ROOT_CONTAINER_ID, '未命名文件夹', rootIndex)
      }
    }
  }

  const clusters: DomainCluster[] = []
  for (const [domain, domainBookmarks] of bookmarksByDomain.entries()) {
    if (domainBookmarks.length < minCount) {
      continue
    }

    const uniqueFolderKeys = new Set<string>()
    const uniqueFolderPaths: string[] = []
    const seenFolderPaths = new Set<string>()

    for (const bookmark of domainBookmarks) {
      const folderKey = bookmark.parentId || bookmark.folderPath
      uniqueFolderKeys.add(folderKey)
      if (!seenFolderPaths.has(bookmark.folderPath)) {
        seenFolderPaths.add(bookmark.folderPath)
        uniqueFolderPaths.push(bookmark.folderPath)
      }
    }

    const folderCount = uniqueFolderKeys.size
    const suggestion = suggestDomainLabel(domain)
    clusters.push({
      domain,
      count: domainBookmarks.length,
      folderCount,
      folderPaths: uniqueFolderPaths,
      isScattered: folderCount >= 2,
      suggestedTag: suggestion.tag,
      suggestedFolderName: suggestion.folderName,
      bookmarks: domainBookmarks
    })
  }

  clusters.sort((leftCluster, rightCluster) =>
    compareClusters(leftCluster, rightCluster, 'count-desc')
  )

  const scatteredDomainCount = clusters.filter((cluster) => cluster.isScattered).length

  return {
    totalBookmarks,
    eligibleBookmarks,
    domainCount: clusters.length,
    scatteredDomainCount,
    clusters
  }
}

export function filterAndSortDomainClusters(
  clusters: readonly DomainCluster[],
  options: DomainClusterFilterOptions = {}
): DomainCluster[] {
  const normalizedQuery = String(options.query || '').trim().toLowerCase()
  const onlyScattered = Boolean(options.onlyScattered)
  const sortMode: DomainClusterSortMode = options.sortMode ?? 'count-desc'

  const filtered = clusters.filter((cluster) => {
    if (onlyScattered && !cluster.isScattered) {
      return false
    }
    if (!normalizedQuery) {
      return true
    }
    if (cluster.domain.toLowerCase().includes(normalizedQuery)) {
      return true
    }
    if (cluster.suggestedTag.toLowerCase().includes(normalizedQuery)) {
      return true
    }
    if (cluster.suggestedFolderName.toLowerCase().includes(normalizedQuery)) {
      return true
    }
    if (
      cluster.folderPaths.some((folderPath) =>
        folderPath.toLowerCase().includes(normalizedQuery)
      )
    ) {
      return true
    }
    return cluster.bookmarks.some(
      (bookmark) =>
        bookmark.title.toLowerCase().includes(normalizedQuery) ||
        bookmark.url.toLowerCase().includes(normalizedQuery)
    )
  })

  return filtered
    .slice()
    .sort((leftCluster, rightCluster) =>
      compareClusters(leftCluster, rightCluster, sortMode)
    )
}

export function planDomainMoveToFolder(
  clusters: readonly DomainCluster[],
  selectedDomains: ReadonlySet<string>,
  targetFolderId: string
): DomainMovePlan {
  const normalizedTargetFolderId = String(targetFolderId || '').trim()
  if (!normalizedTargetFolderId || selectedDomains.size === 0) {
    return {
      moves: [],
      skippedAlreadyInTarget: 0
    }
  }

  const selectedDomainKeys = new Set<string>()
  for (const domainValue of selectedDomains) {
    const normalizedKey = String(domainValue || '').trim().toLowerCase()
    if (normalizedKey) {
      selectedDomainKeys.add(normalizedKey)
    }
  }

  const moves: DomainMovePlanItem[] = []
  const seenBookmarkIds = new Set<string>()
  let skippedAlreadyInTarget = 0

  for (const cluster of clusters) {
    if (!selectedDomainKeys.has(cluster.domain.toLowerCase())) {
      continue
    }

    for (const bookmark of cluster.bookmarks) {
      if (seenBookmarkIds.has(bookmark.id)) {
        continue
      }
      seenBookmarkIds.add(bookmark.id)

      if (String(bookmark.parentId) === normalizedTargetFolderId) {
        skippedAlreadyInTarget += 1
        continue
      }

      moves.push({
        bookmarkId: bookmark.id,
        title: bookmark.title,
        url: bookmark.url,
        domain: cluster.domain,
        originalParentId: bookmark.parentId,
        originalIndex: bookmark.index,
        targetFolderId: normalizedTargetFolderId
      })
    }
  }

  return {
    moves,
    skippedAlreadyInTarget
  }
}

function reconstructPreBatchIndex(
  liveIndex: number,
  removedIndicesInParent: readonly number[]
): number {
  let adjustedIndex = liveIndex
  for (const removedIndex of removedIndicesInParent) {
    if (removedIndex <= adjustedIndex) {
      adjustedIndex += 1
    }
  }
  return adjustedIndex
}

function insertSortedIndex(sortedIndices: number[], nextIndex: number): void {
  let insertPosition = sortedIndices.length
  for (let currentIndex = 0; currentIndex < sortedIndices.length; currentIndex += 1) {
    if (nextIndex < sortedIndices[currentIndex]) {
      insertPosition = currentIndex
      break
    }
  }
  sortedIndices.splice(insertPosition, 0, nextIndex)
}

export async function applyDomainMoveToFolder(
  moves: readonly DomainMovePlanItem[],
  deps: DomainMoveApplyDeps = {}
): Promise<DomainMoveApplyResult> {
  if (moves.length === 0) {
    return {
      movedCount: 0,
      skippedStaleCount: 0,
      failedCount: 0,
      undoEntries: []
    }
  }

  const getBookmarkByIdFn = deps.getBookmarkById ?? getBookmarkById
  const moveBookmarkFn = deps.moveBookmark ?? moveBookmark

  return await withSuppressedAutoBookmarkMutations(
    async () => {
      let movedCount = 0
      let skippedStaleCount = 0
      let failedCount = 0
      const undoEntries: DomainMoveUndoEntry[] = []
      const removedIndicesByParent = new Map<string, number[]>()

      for (const item of moves) {
        try {
          if (!item.targetFolderId || item.originalParentId === item.targetFolderId) {
            skippedStaleCount += 1
            continue
          }

          const liveBookmark = await getBookmarkByIdFn(item.bookmarkId)
          if (
            !liveBookmark ||
            String(liveBookmark.parentId ?? '') !== item.originalParentId ||
            liveBookmark.url !== item.url
          ) {
            skippedStaleCount += 1
            continue
          }

          const actualParentId = String(liveBookmark.parentId)
          const priorRemovedIndices = removedIndicesByParent.get(actualParentId) ?? []
          const resolvedOriginalIndex =
            typeof liveBookmark.index === 'number' && Number.isFinite(liveBookmark.index)
              ? reconstructPreBatchIndex(liveBookmark.index, priorRemovedIndices)
              : item.originalIndex

          await moveBookmarkFn(item.bookmarkId, item.targetFolderId)

          movedCount += 1
          if (!removedIndicesByParent.has(actualParentId)) {
            removedIndicesByParent.set(actualParentId, [])
          }
          insertSortedIndex(removedIndicesByParent.get(actualParentId)!, resolvedOriginalIndex)

          undoEntries.push({
            bookmarkId: item.bookmarkId,
            title: item.title,
            url: item.url,
            domain: item.domain,
            originalParentId: actualParentId,
            originalIndex: resolvedOriginalIndex,
            targetFolderId: item.targetFolderId
          })
        } catch {
          failedCount += 1
        }
      }

      return {
        movedCount,
        skippedStaleCount,
        failedCount,
        undoEntries
      }
    },
    { reason: 'domain-organizer-move' }
  )
}

async function getDefaultFolderChildren(
  folderId: string
): Promise<chrome.bookmarks.BookmarkTreeNode[]> {
  const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome
  const bookmarksApi = chromeApi?.bookmarks
  if (bookmarksApi && typeof bookmarksApi.getChildren === 'function') {
    return await new Promise<chrome.bookmarks.BookmarkTreeNode[]>((resolve, reject) => {
      bookmarksApi.getChildren(folderId, (children) => {
        const runtimeError = chromeApi?.runtime?.lastError
        if (runtimeError) {
          reject(new Error(runtimeError.message))
          return
        }
        resolve(Array.isArray(children) ? children : [])
      })
    })
  }

  const tree = await getBookmarkTree()
  const pendingNodes: chrome.bookmarks.BookmarkTreeNode[] = [...tree]
  const visitedIds = new Set<string>()
  while (pendingNodes.length > 0) {
    const currentNode = pendingNodes.pop()
    if (!currentNode) {
      continue
    }
    const currentId = String(currentNode.id)
    if (visitedIds.has(currentId)) {
      continue
    }
    visitedIds.add(currentId)
    if (currentId === folderId) {
      return Array.isArray(currentNode.children) ? currentNode.children : []
    }
    if (Array.isArray(currentNode.children) && currentNode.children.length > 0) {
      pendingNodes.push(...currentNode.children)
    }
  }
  throw new Error(`找不到目标文件夹：${folderId}`)
}

export async function undoDomainMoveToFolder(
  undoEntries: readonly DomainMoveUndoEntry[],
  deps: DomainMoveUndoDeps = {}
): Promise<DomainMoveUndoResult> {
  if (undoEntries.length === 0) {
    return {
      restoredCount: 0,
      skippedCount: 0,
      failedCount: 0
    }
  }

  const getBookmarkByIdFn = deps.getBookmarkById ?? getBookmarkById
  const moveBookmarkFn = deps.moveBookmark ?? moveBookmark
  const getChildrenFn = deps.getChildren ?? getDefaultFolderChildren

  return await withSuppressedAutoBookmarkMutations(
    async () => {
      const groupedByParent = new Map<
        string,
        Array<{ entry: DomainMoveUndoEntry; originalOrder: number }>
      >()

      for (let entryIndex = 0; entryIndex < undoEntries.length; entryIndex += 1) {
        const entry = undoEntries[entryIndex]
        const parentKey = String(entry.originalParentId || '').trim()
        const existingGroup = groupedByParent.get(parentKey)
        if (existingGroup) {
          existingGroup.push({ entry, originalOrder: entryIndex })
        } else {
          groupedByParent.set(parentKey, [{ entry, originalOrder: entryIndex }])
        }
      }

      let restoredCount = 0
      let skippedCount = 0
      let failedCount = 0

      for (const [parentId, groupItems] of groupedByParent.entries()) {
        if (!parentId) {
          skippedCount += groupItems.length
          continue
        }

        const orderedGroup = groupItems
          .slice()
          .sort((leftItem, rightItem) => {
            const indexDiff = leftItem.entry.originalIndex - rightItem.entry.originalIndex
            if (indexDiff !== 0) {
              return indexDiff
            }
            return leftItem.originalOrder - rightItem.originalOrder
          })

        for (const { entry } of orderedGroup) {
          try {
            const liveBookmark = await getBookmarkByIdFn(entry.bookmarkId)
            if (!liveBookmark) {
              skippedCount += 1
              continue
            }
            if (entry.url && liveBookmark.url !== entry.url) {
              skippedCount += 1
              continue
            }

            const currentParentId = String(liveBookmark.parentId ?? '')
            if (currentParentId === parentId) {
              skippedCount += 1
              continue
            }
            if (entry.targetFolderId && currentParentId !== entry.targetFolderId) {
              skippedCount += 1
              continue
            }

            const currentChildren = await getChildrenFn(parentId)
            const targetIndexRaw = Number.isFinite(entry.originalIndex)
              ? Math.floor(entry.originalIndex)
              : currentChildren.length
            const clampedIndex = Math.max(0, Math.min(currentChildren.length, targetIndexRaw))

            await moveBookmarkFn(entry.bookmarkId, parentId, clampedIndex)
            restoredCount += 1
          } catch {
            failedCount += 1
          }
        }
      }

      return {
        restoredCount,
        skippedCount,
        failedCount
      }
    },
    { reason: 'domain-organizer-undo' }
  )
}

export async function findDirectChildFolderByTitle(
  parentId: string,
  title: string,
  deps: {
    getChildren?: (folderId: string) => Promise<chrome.bookmarks.BookmarkTreeNode[]>
  } = {}
): Promise<chrome.bookmarks.BookmarkTreeNode | null> {
  const normalizedParentId = String(parentId || '').trim()
  const normalizedTitle = String(title || '').trim().toLowerCase()
  if (!normalizedParentId || !normalizedTitle) {
    return null
  }

  const getChildrenFn = deps.getChildren ?? getDefaultFolderChildren
  try {
    const children = await getChildrenFn(normalizedParentId)
    for (const child of children) {
      if (child && !child.url && String(child.title || '').trim().toLowerCase() === normalizedTitle) {
        return child
      }
    }
  } catch {
    return null
  }
  return null
}

export async function removeEmptyBookmarkFolderIfUnused(
  folderId: string,
  deps: {
    getBookmarkById?: (bookmarkId: string) => Promise<chrome.bookmarks.BookmarkTreeNode | null>
    getChildren?: (folderId: string) => Promise<chrome.bookmarks.BookmarkTreeNode[]>
    removeBookmark?: (bookmarkId: string) => Promise<void>
  } = {}
): Promise<boolean> {
  const normalizedFolderId = String(folderId || '').trim()
  if (!normalizedFolderId) {
    return false
  }

  const getBookmarkByIdFn = deps.getBookmarkById ?? getBookmarkById
  const getChildrenFn = deps.getChildren ?? getDefaultFolderChildren
  const removeBookmarkFn = deps.removeBookmark ?? removeBookmark

  return withSuppressedAutoBookmarkMutations(
    async () => {
      try {
        const folderNode = await getBookmarkByIdFn(normalizedFolderId)
        if (!folderNode || Boolean(folderNode.url)) {
          return false
        }
        const children = await getChildrenFn(normalizedFolderId)
        if (children.length > 0) {
          return false
        }
        await removeBookmarkFn(normalizedFolderId)
        return true
      } catch {
        return false
      }
    },
    { reason: 'domain-organizer-cleanup-empty-folder' }
  )
}
