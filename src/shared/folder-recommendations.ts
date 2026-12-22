import { splitBookmarkPath } from './bookmark-path.js'
import { BOOKMARKS_BAR_ID, ROOT_ID, STORAGE_KEYS } from './constants.js'
import {
  matchFirstBookmarkRoutingRule,
  type BookmarkRoutingRule
} from './domain-rules.js'
import {
  getLocalStorage,
  setLocalStorage,
  withLocalStorageTransaction
} from './storage.js'
import { extractDomain } from './text.js'

export type RecommendedFolderReason = 'rule' | 'domain' | 'recent'
export type RecommendedFolderReasonLabel = '规则' | '同域' | '最近'

export interface RecommendedFolderItem {
  folderId: string
  title: string
  path: string
  reason: RecommendedFolderReason
  reasonLabel: RecommendedFolderReasonLabel
}

export interface RecommendationFolderCandidate {
  id: string
  title: string
  path: string
  rootId?: string
  unmodifiable?: string
}

export interface RecommendationBookmarkTarget {
  id?: string
  title?: string
  url?: string
  domain?: string
  parentId?: string
}

export interface RecommendationExistingBookmark {
  id?: string
  url?: string
  domain?: string
  parentId?: string
}

export interface ComputeRecommendedFoldersInput {
  targets: readonly RecommendationBookmarkTarget[]
  folders: readonly RecommendationFolderCandidate[]
  allBookmarks: readonly RecommendationExistingBookmark[]
  rules?: readonly BookmarkRoutingRule[]
  recentFolderIds?: readonly string[]
  excludedFolderIds?: ReadonlySet<string>
  limit?: number
}

export const RECENT_TARGET_FOLDER_LIMIT = 5
export const MAX_RECOMMENDED_FOLDERS = 3
export const MIN_SAME_DOMAIN_BOOKMARKS = 2

const REASON_LABELS: Record<RecommendedFolderReason, RecommendedFolderReasonLabel> = {
  rule: '规则',
  domain: '同域',
  recent: '最近'
}

const ROOT_FOLDER_ALIAS_KEYS: Record<string, string> = {
  'bookmarks bar': '__root_bar__',
  'bookmark bar': '__root_bar__',
  'favorites bar': '__root_bar__',
  '书签栏': '__root_bar__',
  '收藏夹栏': '__root_bar__',
  '書籤列': '__root_bar__',
  'other bookmarks': '__root_other__',
  'other favorites': '__root_other__',
  '其他书签': '__root_other__',
  '其他收藏夹': '__root_other__',
  '其他書籤': '__root_other__',
  'mobile bookmarks': '__root_mobile__',
  'mobile favorites': '__root_mobile__',
  '移动设备书签': '__root_mobile__',
  '移动书签': '__root_mobile__',
  '行動裝置書籤': '__root_mobile__'
}

function hasChromeLocalStorage(): boolean {
  const chromeApi = (globalThis as { chrome?: typeof chrome }).chrome
  return Boolean(
    chromeApi?.storage?.local &&
      typeof chromeApi.storage.local.get === 'function' &&
      typeof chromeApi.storage.local.set === 'function'
  )
}

function canonicalizePathSegments(rawPath: string): string[] {
  const segments = splitBookmarkPath(rawPath).map((segment) => segment.toLowerCase())
  if (!segments.length) return []
  const alias = ROOT_FOLDER_ALIAS_KEYS[segments[0]]
  if (alias) {
    return [alias, ...segments.slice(1)]
  }
  return segments
}

const MULTI_PART_PUBLIC_SUFFIXES = new Set([
  // Common ccTLD 2nd-level public suffixes
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk',
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn',
  'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp', 'ed.jp',
  'com.tw', 'org.tw', 'edu.tw', 'gov.tw', 'net.tw',
  'com.hk', 'org.hk', 'edu.hk', 'gov.hk', 'net.hk',
  'com.sg', 'org.sg', 'edu.sg', 'gov.sg',
  'com.au', 'org.au', 'edu.au', 'gov.au', 'net.au',
  'co.kr', 'or.kr', 'go.kr', 'ac.kr', 'ne.kr',
  'com.br', 'org.br', 'gov.br', 'com.mx', 'co.in', 'co.nz', 'co.za', 'com.my', 'com.tr', 'com.ru',
  // Mozilla PSL private multi-tenant hosting suffixes: distinct subdomains belong to distinct authors
  'github.io', 'gitlab.io', 'vercel.app', 'netlify.app', 'pages.dev', 'workers.dev',
  'web.app', 'firebaseapp.com', 'herokuapp.com', 'onrender.com', 'fly.dev', 'railway.app',
  'readthedocs.io', 'readthedocs.org', 'blogspot.com', 'wordpress.com', 'substack.com',
  'notion.site', 'gitbook.io', 'carrd.co', 'gumroad.com', 'yuque.com', 'feishu.cn'
])

const SIBLING_REGISTRABLE_DOMAIN_WEIGHT = 0.65

/**
 * Extracts the registrable domain (eTLD+1) using Mozilla Public Suffix List rules,
 * keeping multi-tenant hosting platforms (like *.github.io, *.vercel.app) isolated
 * per tenant while grouping first-party subdomains (docs.github.com -> github.com).
 */
export function extractRegistrableDomain(rawDomain: string): string {
  const domain = String(rawDomain || '').trim().toLowerCase().replace(/^www\./, '').replace(/\.$/, '')
  if (!domain) return ''
  if (domain === 'localhost' || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(domain) || domain.includes(':')) {
    return domain
  }
  const labels = domain.split('.').filter(Boolean)
  if (labels.length <= 2) return labels.join('.')
  const lastTwo = `${labels[labels.length - 2]}.${labels[labels.length - 1]}`
  if (MULTI_PART_PUBLIC_SUFFIXES.has(lastTwo)) {
    return labels.slice(-3).join('.')
  }
  return lastTwo
}

function resolveBookmarkDomain(item: { url?: string; domain?: string }): string {
  const explicit = String(item.domain || '').trim().toLowerCase().replace(/^www\./, '')
  if (explicit) return explicit
  return extractDomain(String(item.url || ''))
}

export function normalizeRecentTargetFolderIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    const id = entry.trim()
    if (!id || id === ROOT_ID || seen.has(id)) continue
    seen.add(id)
    normalized.push(id)
    if (normalized.length >= RECENT_TARGET_FOLDER_LIMIT) break
  }
  return normalized
}

export async function loadRecentTargetFolderIds(): Promise<string[]> {
  if (!hasChromeLocalStorage()) return []
  const stored = await getLocalStorage<Record<string, unknown>>(STORAGE_KEYS.recentTargetFolderIds)
  return normalizeRecentTargetFolderIds(stored[STORAGE_KEYS.recentTargetFolderIds])
}

export async function recordRecentTargetFolder(folderId: string): Promise<string[]> {
  const normalizedId = String(folderId || '').trim()
  if (!normalizedId || normalizedId === ROOT_ID) {
    return loadRecentTargetFolderIds()
  }
  if (!hasChromeLocalStorage()) {
    return [normalizedId]
  }
  return withLocalStorageTransaction(async (transaction) => {
    const stored = await getLocalStorage<Record<string, unknown>>(STORAGE_KEYS.recentTargetFolderIds)
    const current = normalizeRecentTargetFolderIds(stored[STORAGE_KEYS.recentTargetFolderIds])
    const next = normalizeRecentTargetFolderIds([normalizedId, ...current])
    await setLocalStorage({ [STORAGE_KEYS.recentTargetFolderIds]: next }, { transaction })
    return next
  })
}

export interface RecommendationTreeNode {
  id?: string
  title?: string
  url?: string
  unmodifiable?: string
  children?: readonly RecommendationTreeNode[]
}

export function collectWritableFoldersFromTree(
  nodes: readonly RecommendationTreeNode[]
): RecommendationFolderCandidate[] {
  const results: RecommendationFolderCandidate[] = []
  const walk = (
    children: readonly RecommendationTreeNode[],
    ancestors: string[],
    rootBranchId: string
  ) => {
    for (const node of children) {
      if (!node || node.url !== undefined) continue
      const id = String(node.id || '').trim()
      if (!id) continue
      const title = String(node.title || '').trim() || '未命名文件夹'
      const nextAncestors = id === ROOT_ID ? ancestors : [...ancestors, title]
      const nextRootId = rootBranchId || (id === ROOT_ID ? '' : id)
      if (id !== ROOT_ID && node.unmodifiable !== 'managed') {
        results.push({
          id,
          title,
          path: nextAncestors.join(' / '),
          rootId: nextRootId,
          unmodifiable: node.unmodifiable
        })
      }
      if (Array.isArray(node.children) && node.children.length > 0) {
        walk(node.children, nextAncestors, nextRootId)
      }
    }
  }
  walk(nodes, [], '')
  return results
}

function buildFolderPathLookups(folders: readonly RecommendationFolderCandidate[]) {
  const exactMap = new Map<string, RecommendationFolderCandidate>()
  const relativeMap = new Map<string, RecommendationFolderCandidate>()
  for (const folder of folders) {
    const segments = canonicalizePathSegments(folder.path || folder.title)
    if (!segments.length) continue
    const exactKey = segments.join('\u0000')
    if (!exactMap.has(exactKey)) {
      exactMap.set(exactKey, folder)
    }
    if (segments.length >= 2 && segments[0].startsWith('__root_')) {
      const relativeKey = segments.slice(1).join('\u0000')
      const existing = relativeMap.get(relativeKey)
      if (!existing || (existing.rootId !== BOOKMARKS_BAR_ID && folder.rootId === BOOKMARKS_BAR_ID)) {
        relativeMap.set(relativeKey, folder)
      }
    }
  }
  return { exactMap, relativeMap }
}

function resolveRuleTargetFolder(
  targetFolderPath: string,
  lookups: ReturnType<typeof buildFolderPathLookups>
): RecommendationFolderCandidate | null {
  const segments = canonicalizePathSegments(targetFolderPath)
  if (!segments.length) return null
  const exactKey = segments.join('\u0000')
  return lookups.exactMap.get(exactKey) || lookups.relativeMap.get(exactKey) || null
}

export function computeRecommendedFolders({
  targets,
  folders,
  allBookmarks,
  rules = [],
  recentFolderIds = [],
  excludedFolderIds,
  limit = MAX_RECOMMENDED_FOLDERS
}: ComputeRecommendedFoldersInput): RecommendedFolderItem[] {
  const safeLimit = Math.max(0, Math.min(limit, MAX_RECOMMENDED_FOLDERS))
  if (safeLimit === 0 || !folders.length) return []

  const excluded = new Set<string>(excludedFolderIds ? Array.from(excludedFolderIds) : [])
  const targetParentIds = new Set<string>()
  const movingBookmarkIds = new Set<string>()
  for (const target of targets) {
    const parentId = String(target.parentId || '').trim()
    if (parentId) targetParentIds.add(parentId)
    const id = String(target.id || '').trim()
    if (id) movingBookmarkIds.add(id)
  }
  if (targets.length > 0 && targetParentIds.size === 1) {
    excluded.add(Array.from(targetParentIds)[0])
  }

  const writableFolders: RecommendationFolderCandidate[] = []
  const writableById = new Map<string, RecommendationFolderCandidate>()
  for (const folder of folders) {
    const id = String(folder.id || '').trim()
    if (!id || id === ROOT_ID || folder.unmodifiable === 'managed' || excluded.has(id)) {
      continue
    }
    if (writableById.has(id)) continue
    const candidate: RecommendationFolderCandidate = {
      ...folder,
      id,
      title: String(folder.title || '').trim() || '未命名文件夹',
      path: String(folder.path || '').trim() || String(folder.title || '').trim() || '未命名文件夹'
    }
    writableFolders.push(candidate)
    writableById.set(id, candidate)
  }
  if (!writableFolders.length) return []

  const pickedIds = new Set<string>()
  const results: RecommendedFolderItem[] = []
  const pushCandidate = (folder: RecommendationFolderCandidate, reason: RecommendedFolderReason) => {
    if (results.length >= safeLimit || pickedIds.has(folder.id)) return
    pickedIds.add(folder.id)
    results.push({
      folderId: folder.id,
      title: folder.title,
      path: folder.path,
      reason,
      reasonLabel: REASON_LABELS[reason]
    })
  }

  const enabledRules = rules.filter((rule) => rule.enabled && rule.targetFolderPath.trim())
  if (enabledRules.length > 0 && targets.length > 0) {
    const lookups = buildFolderPathLookups(writableFolders)
    const ruleScores = new Map<string, { folder: RecommendationFolderCandidate; hits: number; firstOrder: number }>()
    let order = 0
    for (const target of targets) {
      const matched = matchFirstBookmarkRoutingRule(enabledRules as BookmarkRoutingRule[], target)
      if (!matched) continue
      const resolved = resolveRuleTargetFolder(matched.targetFolderPath, lookups)
      if (!resolved) continue
      const existing = ruleScores.get(resolved.id)
      if (existing) {
        existing.hits += 1
      } else {
        ruleScores.set(resolved.id, { folder: resolved, hits: 1, firstOrder: order++ })
      }
    }
    const orderedRuleHits = Array.from(ruleScores.values()).sort(
      (a, b) => b.hits - a.hits || a.firstOrder - b.firstOrder
    )
    for (const entry of orderedRuleHits) {
      pushCandidate(entry.folder, 'rule')
      if (results.length >= safeLimit) return results
    }
  }

  if (targets.length > 0 && allBookmarks.length > 0) {
    const targetDomainWeights = new Map<string, number>()
    const targetRegistrableWeights = new Map<string, number>()
    for (const target of targets) {
      const domain = resolveBookmarkDomain(target)
      if (!domain) continue
      targetDomainWeights.set(domain, (targetDomainWeights.get(domain) || 0) + 1)
      const registrable = extractRegistrableDomain(domain)
      if (registrable) {
        targetRegistrableWeights.set(registrable, (targetRegistrableWeights.get(registrable) || 0) + 1)
      }
    }

    if (targetDomainWeights.size > 0) {
      const totalTargetsWithDomain = Array.from(targetDomainWeights.values()).reduce((sum, count) => sum + count, 0)
      const folderTotals = new Map<string, number>()
      const folderSameDomainRaw = new Map<string, number>()
      const folderExactDomainRaw = new Map<string, number>()
      const folderWeightedHits = new Map<string, number>()

      for (const bookmark of allBookmarks) {
        const bookmarkId = String(bookmark.id || '').trim()
        if (bookmarkId && movingBookmarkIds.has(bookmarkId)) continue
        const parentId = String(bookmark.parentId || '').trim()
        if (!parentId || !writableById.has(parentId)) continue
        folderTotals.set(parentId, (folderTotals.get(parentId) || 0) + 1)
        const domain = resolveBookmarkDomain(bookmark)
        if (!domain) continue
        const exactWeight = targetDomainWeights.get(domain) || 0
        const registrable = extractRegistrableDomain(domain)
        const registrableTotalWeight = registrable ? (targetRegistrableWeights.get(registrable) || 0) : 0
        const siblingWeight = Math.max(0, registrableTotalWeight - exactWeight)
        const combinedWeight = exactWeight + siblingWeight * SIBLING_REGISTRABLE_DOMAIN_WEIGHT
        if (combinedWeight <= 0) continue
        folderSameDomainRaw.set(parentId, (folderSameDomainRaw.get(parentId) || 0) + 1)
        if (exactWeight > 0) {
          folderExactDomainRaw.set(parentId, (folderExactDomainRaw.get(parentId) || 0) + 1)
        }
        folderWeightedHits.set(parentId, (folderWeightedHits.get(parentId) || 0) + combinedWeight)
      }

      const domainCandidates: Array<{
        folder: RecommendationFolderCandidate
        weightedShare: number
        rawMatches: number
        exactMatches: number
      }> = []

      for (const [folderId, rawMatches] of folderSameDomainRaw.entries()) {
        if (rawMatches < MIN_SAME_DOMAIN_BOOKMARKS) continue
        const folder = writableById.get(folderId)
        if (!folder) continue
        const totalInFolder = Math.max(1, folderTotals.get(folderId) || rawMatches)
        const weightedHits = folderWeightedHits.get(folderId) || rawMatches
        // Laplace-smoothed Bayesian domain affinity prevents tiny 2-item
        // coincidences from outranking mature dedicated folders (e.g. 9/10).
        const weightedShare = weightedHits / ((totalInFolder + 1) * totalTargetsWithDomain)
        domainCandidates.push({
          folder,
          weightedShare,
          rawMatches,
          exactMatches: folderExactDomainRaw.get(folderId) || 0
        })
      }

      domainCandidates.sort(
        (a, b) =>
          b.weightedShare - a.weightedShare ||
          b.exactMatches - a.exactMatches ||
          b.rawMatches - a.rawMatches ||
          a.folder.title.localeCompare(b.folder.title, 'zh-CN')
      )

      for (const candidate of domainCandidates) {
        pushCandidate(candidate.folder, 'domain')
        if (results.length >= safeLimit) return results
      }
    }
  }

  for (const recentId of normalizeRecentTargetFolderIds(recentFolderIds)) {
    const folder = writableById.get(recentId)
    if (!folder) continue
    pushCandidate(folder, 'recent')
    if (results.length >= safeLimit) return results
  }

  return results
}
