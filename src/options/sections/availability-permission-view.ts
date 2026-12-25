import type {
  AvailabilityDecisionMetricsState,
  AvailabilityFiltersState,
  AvailabilityProgressState
} from '../components/availability-overview-types.js'

type AvailabilityFilterItem = AvailabilityFiltersState['filters'][number]

export const T11A_PERM_PURPOSE_TITLE = '站点访问权限说明'
/** @esbuild-test */
export const T11A_PERM_PURPOSE_ALL_SITES =
  '检测全部书签时，需要向浏览器申请全站网站访问权限（Chrome 会提示“读取和更改所有网站上的所有数据”）。权限仅在你点击「开始检测」后用于本地核对链接是否失效或跳转，不会采集页面私密内容，也不会上传至任何服务器。'
/** @esbuild-test */
export const T11A_PERM_PURPOSE_SCOPED_SITES =
  '开始检测时，将仅针对当前范围内 {count} 个书签所在站点申请访问权限（不涉及无关网站），仅用于本地核对网页是否可访问及是否发生跳转。'
export const T11A_PERM_STATUS_GRANTED_ALL =
  '当前已授权所有 HTTP/HTTPS 站点，可直接执行完整的多层失效检测。'
/** @esbuild-test */
export const T11A_PERM_STATUS_GRANTED_SITES =
  '当前已授权 {count} 个站点，已覆盖本次检测范围，可直接开始检测。'
/** @esbuild-test */
export const T11A_PERM_STATUS_PARTIAL =
  '当前已授权 {grantedCount} / {totalCount} 个站点；点击开始检测时将为其余 {pendingCount} 个站点请求授权。'
export const T11A_PERM_REVOKE_GUIDE =
  '如需撤回站点权限，请打开浏览器「扩展程序」管理页（chrome://extensions）→ 找到 Curator → 点击「详细信息」→ 在「网站访问权限」中随时修改或移除授权。'
export const T11A_PERM_REVOKE_GUIDE_TRIGGER = '如何撤回权限'
export const T11A_PERM_DENIED_NOTICE =
  '未授予站点访问权限，已取消本次检测，未修改任何书签。如需检测，可重新点击开始并在浏览器弹窗中允许授权。'
/** @esbuild-test */
export const T11A_PREPARING_RUN_LABEL = '正在准备本轮检测…'
/** @esbuild-test */
export const T11A_PREPARING_RUN_DETAIL =
  '正在整理检测范围、核对忽略规则并初始化本轮检测队列，请稍候…'
export const T11A_PERM_STATUS_UNAVAILABLE =
  '暂时无法读取当前站点授权状态；点击开始检测时将按需弹出浏览器权限确认。'
/** @esbuild-test */
export const T11A_PERM_BADGE_UNAVAILABLE = '状态待确认'

const ALL_HTTP_HTTPS_ORIGINS = ['http://*/*', 'https://*/*'] as const

const BASE_PREPARING_FILTERS: readonly AvailabilityFilterItem[] = [
  { active: true, count: 0, filter: 'all', label: '全部' },
  { active: false, count: 0, filter: 'failed', label: '无法访问' },
  { active: false, count: 0, filter: 'review', label: '待确认' },
  { active: false, count: 0, filter: 'redirected', label: '重定向' }
]

export interface AvailabilityPermissionSnapshot {
  allSitesGranted: boolean
  allCovered: boolean
  unavailable: boolean
  grantedCount: number
  totalCount: number
  pendingCount: number
}

interface AvailabilityPermissionView {
  badgeTone: 'warning' | 'success' | 'muted'
  badgeText: string
  purposeTitle: string
  purposeCopy: string
  statusCopy: string
  statusTone: 'neutral' | 'success'
  revokeGuideTrigger: string
  revokeGuideCopy: string
}

interface AvailabilityActiveSessionLike {
  id?: string
  kind?: string
  phase?: string
}

interface PermissionLogger {
  warn: (...args: unknown[]) => void
}

export function createEmptyAvailabilityPermissionSnapshot(): AvailabilityPermissionSnapshot {
  return {
    allSitesGranted: false,
    allCovered: false,
    unavailable: false,
    grantedCount: 0,
    totalCount: 0,
    pendingCount: 0
  }
}

export function createUnavailableAvailabilityPermissionSnapshot(
  requestOrigins: readonly string[]
): AvailabilityPermissionSnapshot {
  const totalCount = groupOriginsBySite(requestOrigins).length
  return {
    allSitesGranted: false,
    allCovered: false,
    unavailable: true,
    grantedCount: 0,
    totalCount,
    pendingCount: totalCount
  }
}

export function formatSanitizedPermissionError(error: unknown): string {
  if (error instanceof Error) {
    return error.name && error.name !== 'Error' ? error.name : 'permission-api-error'
  }
  return 'permission-api-error'
}

export function formatScopedSitesPurpose(count: number): string {
  const safeCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
  return T11A_PERM_PURPOSE_SCOPED_SITES.replace('{count}', String(safeCount))
}

function formatGrantedSitesStatus(count: number): string {
  const safeCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
  return T11A_PERM_STATUS_GRANTED_SITES.replace('{count}', String(safeCount))
}

export function formatPartialPermissionStatus(
  grantedCount: number,
  totalCount: number,
  pendingCount: number
): string {
  const safeTotal = Number.isFinite(totalCount) ? Math.max(0, Math.floor(totalCount)) : 0
  const safeGranted = Number.isFinite(grantedCount)
    ? Math.max(0, Math.min(safeTotal, Math.floor(grantedCount)))
    : 0
  const safePending = Number.isFinite(pendingCount)
    ? Math.max(0, Math.floor(pendingCount))
    : Math.max(safeTotal - safeGranted, 0)
  return T11A_PERM_STATUS_PARTIAL
    .replace('{grantedCount}', String(safeGranted))
    .replace('{totalCount}', String(safeTotal))
    .replace('{pendingCount}', String(safePending))
}

interface ParsedOriginPattern {
  allUrls: boolean
  scheme: string
  host: string
  hostname: string
  port: string
  wildcardSubdomain: boolean
}

function parseOriginPattern(raw: unknown): ParsedOriginPattern | null {
  const text = String(raw || '').trim()
  if (!text) return null
  if (text === '<all_urls>') {
    return { allUrls: true, scheme: '*', host: '*', hostname: '*', port: '', wildcardSubdomain: false }
  }
  const match = /^(\*|https?):\/\/([^/]+)(?:\/.*)?$/i.exec(text)
  if (!match) return null
  const scheme = match[1].toLowerCase()
  const host = match[2].toLowerCase()
  if (host === '*') {
    return { allUrls: false, scheme, host: '*', hostname: '*', port: '', wildcardSubdomain: false }
  }
  if (host.startsWith('*.')) {
    const base = host.slice(2)
    if (!base || base.includes('*')) return null
    const [hostname, port = ''] = splitHostPort(base)
    return { allUrls: false, scheme, host, hostname, port, wildcardSubdomain: true }
  }
  if (host.includes('*')) return null
  const [hostname, port = ''] = splitHostPort(host)
  if (!hostname) return null
  return { allUrls: false, scheme, host, hostname, port, wildcardSubdomain: false }
}

function splitHostPort(host: string): [string, string] {
  if (host.startsWith('[')) {
    const closing = host.indexOf(']')
    if (closing === -1) return [host, '']
    const hostname = host.slice(0, closing + 1)
    const rest = host.slice(closing + 1)
    return rest.startsWith(':') ? [hostname, rest.slice(1)] : [hostname, '']
  }
  const colon = host.lastIndexOf(':')
  if (colon === -1) return [host, '']
  const port = host.slice(colon + 1)
  return /^\d+$/.test(port) ? [host.slice(0, colon), port] : [host, '']
}

/** @esbuild-test */
export function hasAllHttpHttpsPermissions(grantedOrigins: readonly string[]): boolean {
  let coversHttp = false
  let coversHttps = false
  for (const raw of grantedOrigins) {
    const parsed = parseOriginPattern(raw)
    if (!parsed) continue
    if (parsed.allUrls) return true
    if (parsed.host !== '*') continue
    if (parsed.scheme === '*') return true
    if (parsed.scheme === 'http') coversHttp = true
    if (parsed.scheme === 'https') coversHttps = true
    if (coversHttp && coversHttps) return true
  }
  return false
}

function matchesSchemeAndPort(granted: ParsedOriginPattern, target: ParsedOriginPattern): boolean {
  if (granted.scheme !== '*' && granted.scheme !== target.scheme) return false
  if (granted.port && granted.port !== target.port) return false
  return true
}

interface GroupedSiteOrigins {
  siteKey: string
  patterns: string[]
  parsedPatterns: ParsedOriginPattern[]
}

/** @esbuild-test */
export function groupOriginsBySite(
  requestOrigins: readonly string[]
): Array<{ siteKey: string; patterns: string[] }> {
  return groupOriginsBySiteInternal(requestOrigins).map(({ siteKey, patterns }) => ({
    siteKey,
    patterns
  }))
}

function groupOriginsBySiteInternal(requestOrigins: readonly string[]): GroupedSiteOrigins[] {
  const siteMap = new Map<string, { patterns: Map<string, ParsedOriginPattern> }>()
  for (const raw of requestOrigins) {
    const normalized = String(raw || '').trim()
    const parsed = parseOriginPattern(normalized)
    if (!parsed || parsed.allUrls || parsed.host === '*') continue
    const siteKey = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname
    let entry = siteMap.get(siteKey)
    if (!entry) {
      entry = { patterns: new Map<string, ParsedOriginPattern>() }
      siteMap.set(siteKey, entry)
    }
    if (!entry.patterns.has(normalized)) {
      entry.patterns.set(normalized, parsed)
    }
  }
  const result: GroupedSiteOrigins[] = []
  for (const [siteKey, entry] of siteMap) {
    result.push({
      siteKey,
      patterns: [...entry.patterns.keys()],
      parsedPatterns: [...entry.patterns.values()]
    })
  }
  return result
}

interface GrantedOriginIndex {
  allUrls: boolean
  wildcardHostSchemes: Set<string>
  exactByHost: Map<string, ParsedOriginPattern[]>
  wildcardBySuffix: Map<string, ParsedOriginPattern[]>
}

function buildGrantedOriginIndex(grantedOrigins: readonly string[]): GrantedOriginIndex {
  const index: GrantedOriginIndex = {
    allUrls: false,
    wildcardHostSchemes: new Set<string>(),
    exactByHost: new Map<string, ParsedOriginPattern[]>(),
    wildcardBySuffix: new Map<string, ParsedOriginPattern[]>()
  }
  for (const raw of grantedOrigins) {
    const parsed = parseOriginPattern(raw)
    if (!parsed) continue
    if (parsed.allUrls || (parsed.host === '*' && parsed.scheme === '*')) {
      index.allUrls = true
      continue
    }
    if (parsed.host === '*') {
      index.wildcardHostSchemes.add(parsed.scheme)
      continue
    }
    const targetMap = parsed.wildcardSubdomain ? index.wildcardBySuffix : index.exactByHost
    const list = targetMap.get(parsed.hostname)
    if (list) list.push(parsed)
    else targetMap.set(parsed.hostname, [parsed])
  }
  return index
}

function isTargetCoveredByIndex(index: GrantedOriginIndex, target: ParsedOriginPattern): boolean {
  if (index.allUrls) return true
  if (index.wildcardHostSchemes.has(target.scheme)) return true
  const exactList = index.exactByHost.get(target.hostname)
  if (exactList && exactList.some((granted) => matchesSchemeAndPort(granted, target))) {
    return true
  }
  if (index.wildcardBySuffix.size === 0) return false
  let suffix = target.hostname
  while (suffix) {
    const wildcardList = index.wildcardBySuffix.get(suffix)
    if (wildcardList && wildcardList.some((granted) => matchesSchemeAndPort(granted, target))) {
      return true
    }
    const dot = suffix.indexOf('.')
    if (dot === -1) break
    suffix = suffix.slice(dot + 1)
  }
  return false
}

export function computeAvailabilityPermissionSnapshot({
  requestOrigins,
  grantedOrigins,
  fallbackAllCovered = false,
  fallbackAllSitesGranted = false,
  unavailable = false
}: {
  requestOrigins: readonly string[]
  grantedOrigins: readonly string[]
  fallbackAllCovered?: boolean
  fallbackAllSitesGranted?: boolean
  unavailable?: boolean
}): AvailabilityPermissionSnapshot {
  const sites = groupOriginsBySiteInternal(requestOrigins)
  const totalCount = sites.length
  if (unavailable) {
    return {
      allSitesGranted: false,
      allCovered: false,
      unavailable: true,
      grantedCount: 0,
      totalCount,
      pendingCount: totalCount
    }
  }

  const normalizedGranted = Array.isArray(grantedOrigins)
    ? grantedOrigins.map((origin) => String(origin || '').trim()).filter(Boolean)
    : []
  const allSitesGranted =
    hasAllHttpHttpsPermissions(normalizedGranted) || Boolean(fallbackAllSitesGranted)

  if (totalCount === 0) {
    return {
      allSitesGranted,
      allCovered: false,
      unavailable: false,
      grantedCount: 0,
      totalCount: 0,
      pendingCount: 0
    }
  }

  if (allSitesGranted) {
    return {
      allSitesGranted: true,
      allCovered: true,
      unavailable: false,
      grantedCount: totalCount,
      totalCount,
      pendingCount: 0
    }
  }

  let grantedCount = 0
  if (normalizedGranted.length > 0) {
    const grantedIndex = buildGrantedOriginIndex(normalizedGranted)
    for (const site of sites) {
      const siteCovered = site.parsedPatterns.every((target) =>
        isTargetCoveredByIndex(grantedIndex, target)
      )
      if (siteCovered) grantedCount += 1
    }
  } else if (fallbackAllCovered) {
    grantedCount = totalCount
  }

  const pendingCount = Math.max(totalCount - grantedCount, 0)
  return {
    allSitesGranted: false,
    allCovered: pendingCount === 0,
    unavailable: false,
    grantedCount,
    totalCount,
    pendingCount
  }
}

export function createPermissionHydrationGuard() {
  let version = 0
  return {
    next(): number {
      version += 1
      return version
    },
    isLatest(token: number): boolean {
      return token === version
    }
  }
}

export async function queryAvailabilityPermissionSnapshot({
  requestOrigins,
  getAll,
  contains,
  isStale = () => false,
  logger = console
}: {
  requestOrigins: readonly string[]
  getAll: () => Promise<{ origins?: string[] }>
  contains: (query: { origins: string[] }) => Promise<boolean>
  isStale?: () => boolean
  logger?: PermissionLogger
}): Promise<{ snapshot: AvailabilityPermissionSnapshot; grantedOrigins: string[] }> {
  let getAllFailed = false
  let grantedOrigins: string[] = []
  try {
    const all = await getAll()
    grantedOrigins = Array.isArray(all?.origins)
      ? all.origins.map((origin) => String(origin || '').trim()).filter(Boolean)
      : []
  } catch (error) {
    getAllFailed = true
    logger.warn('[Curator] 读取站点权限总表失败，回退逐站校验', {
      reason: formatSanitizedPermissionError(error)
    })
  }

  const sites = groupOriginsBySiteInternal(requestOrigins)
  if (!getAllFailed && (sites.length === 0 || grantedOrigins.length > 0)) {
    return {
      snapshot: computeAvailabilityPermissionSnapshot({ requestOrigins, grantedOrigins }),
      grantedOrigins
    }
  }

  if (isStale()) {
    return {
      snapshot: computeAvailabilityPermissionSnapshot({ requestOrigins, grantedOrigins }),
      grantedOrigins
    }
  }

  if (sites.length === 0) {
    try {
      const fallbackAllSitesGranted = await contains({ origins: [...ALL_HTTP_HTTPS_ORIGINS] })
      const resolvedOrigins = fallbackAllSitesGranted ? [...ALL_HTTP_HTTPS_ORIGINS] : grantedOrigins
      return {
        snapshot: computeAvailabilityPermissionSnapshot({
          requestOrigins,
          grantedOrigins: resolvedOrigins,
          fallbackAllSitesGranted
        }),
        grantedOrigins: resolvedOrigins
      }
    } catch (error) {
      logger.warn('[Curator] 逐站权限回退校验失败', {
        reason: formatSanitizedPermissionError(error)
      })
      return {
        snapshot: createUnavailableAvailabilityPermissionSnapshot(requestOrigins),
        grantedOrigins: []
      }
    }
  }

  // Valid empty getAll: run one batch contains probe (O(1) IPC) instead of N serial IPCs.
  if (!getAllFailed) {
    const allSitePatterns = sites.flatMap((site) => site.patterns)
    try {
      const batchCovered = await contains({ origins: allSitePatterns })
      if (!batchCovered) {
        return {
          snapshot: computeAvailabilityPermissionSnapshot({ requestOrigins, grantedOrigins: [] }),
          grantedOrigins: []
        }
      }
      let allSitesGranted = false
      if (!isStale()) {
        try {
          allSitesGranted = await contains({ origins: [...ALL_HTTP_HTTPS_ORIGINS] })
        } catch (error) {
          logger.warn('[Curator] 校验全站权限回退失败', {
            reason: formatSanitizedPermissionError(error)
          })
        }
      }
      const resolvedOrigins = allSitesGranted
        ? [...ALL_HTTP_HTTPS_ORIGINS, ...allSitePatterns]
        : allSitePatterns
      return {
        snapshot: {
          allSitesGranted,
          allCovered: true,
          unavailable: false,
          grantedCount: sites.length,
          totalCount: sites.length,
          pendingCount: 0
        },
        grantedOrigins: resolvedOrigins
      }
    } catch (error) {
      logger.warn('[Curator] 批量权限回退校验失败', {
        reason: formatSanitizedPermissionError(error)
      })
      return {
        snapshot: computeAvailabilityPermissionSnapshot({ requestOrigins, grantedOrigins: [] }),
        grantedOrigins: []
      }
    }
  }

  let grantedCount = 0
  const confirmedOrigins: string[] = []
  let containsFailed = false
  for (const site of sites) {
    if (isStale()) break
    try {
      const covered = await contains({ origins: site.patterns })
      if (covered) {
        grantedCount += 1
        confirmedOrigins.push(...site.patterns)
      }
    } catch (error) {
      containsFailed = true
      logger.warn('[Curator] 逐站权限回退校验失败', {
        reason: formatSanitizedPermissionError(error)
      })
      break
    }
  }

  if (containsFailed) {
    return {
      snapshot: createUnavailableAvailabilityPermissionSnapshot(requestOrigins),
      grantedOrigins: []
    }
  }

  const totalCount = sites.length
  const pendingCount = Math.max(totalCount - grantedCount, 0)
  let allSitesGranted = false
  if (pendingCount === 0 && !isStale()) {
    try {
      allSitesGranted = await contains({ origins: [...ALL_HTTP_HTTPS_ORIGINS] })
    } catch (error) {
      logger.warn('[Curator] 校验全站权限回退失败', {
        reason: formatSanitizedPermissionError(error)
      })
    }
  }
  const resolvedOrigins = allSitesGranted
    ? [...ALL_HTTP_HTTPS_ORIGINS, ...confirmedOrigins]
    : confirmedOrigins

  return {
    snapshot: {
      allSitesGranted,
      allCovered: pendingCount === 0,
      unavailable: false,
      grantedCount,
      totalCount,
      pendingCount
    },
    grantedOrigins: resolvedOrigins
  }
}

export function buildAvailabilityPermissionView({
  requestOrigins,
  eligibleBookmarks,
  catalogLoading,
  permissionPending,
  requestingPermission,
  snapshot
}: {
  requestOrigins: readonly string[]
  eligibleBookmarks: number
  catalogLoading: boolean
  permissionPending: boolean
  requestingPermission: boolean
  snapshot: AvailabilityPermissionSnapshot
}): AvailabilityPermissionView {
  const requestsAllSites = hasAllHttpHttpsPermissions(requestOrigins)
  const purposeCopy = requestsAllSites
    ? T11A_PERM_PURPOSE_ALL_SITES
    : formatScopedSitesPurpose(snapshot.totalCount)

  let statusCopy: string
  let statusTone: 'neutral' | 'success' = 'neutral'
  if (catalogLoading) {
    statusCopy = '正在读取书签并准备校验。'
  } else if (eligibleBookmarks <= 0 || (!requestsAllSites && snapshot.totalCount <= 0)) {
    statusCopy = '当前没有适合外部检测的书签。'
  } else if (snapshot.unavailable) {
    statusCopy = T11A_PERM_STATUS_UNAVAILABLE
  } else if (snapshot.allSitesGranted) {
    statusCopy = T11A_PERM_STATUS_GRANTED_ALL
    statusTone = 'success'
  } else if (snapshot.allCovered) {
    statusCopy = formatGrantedSitesStatus(snapshot.totalCount)
    statusTone = 'success'
  } else {
    statusCopy = formatPartialPermissionStatus(
      snapshot.grantedCount,
      snapshot.totalCount,
      snapshot.pendingCount
    )
  }

  let badgeTone: 'warning' | 'success' | 'muted'
  let badgeText: string
  if (catalogLoading) {
    badgeTone = 'warning'
    badgeText = '准备中'
  } else if (requestingPermission) {
    badgeTone = 'warning'
    badgeText = '授权中'
  } else if (permissionPending) {
    badgeTone = 'warning'
    badgeText = '读取中'
  } else if (eligibleBookmarks > 0 && snapshot.unavailable) {
    badgeTone = 'warning'
    badgeText = T11A_PERM_BADGE_UNAVAILABLE
  } else if (eligibleBookmarks > 0 && (snapshot.allSitesGranted || snapshot.allCovered)) {
    badgeTone = 'success'
    badgeText = '已授权'
  } else {
    badgeTone = 'muted'
    badgeText = '待授权'
  }

  return {
    badgeTone,
    badgeText,
    purposeTitle: T11A_PERM_PURPOSE_TITLE,
    purposeCopy,
    statusCopy,
    statusTone,
    revokeGuideTrigger: T11A_PERM_REVOKE_GUIDE_TRIGGER,
    revokeGuideCopy: T11A_PERM_REVOKE_GUIDE
  }
}

export function isAvailabilityRunPreparing(
  activeSession: AvailabilityActiveSessionLike | null | undefined,
  runStarted = false
): boolean {
  if (!activeSession) return false
  if (activeSession.kind && activeSession.kind !== 'full') return false
  if (activeSession.phase === 'authorizing') return true
  return activeSession.phase === 'stopping' && !runStarted
}

export function buildAvailabilityActionLabel({
  scopeType,
  activeSession,
  runStarted = false,
  catalogLoading,
  requestingPermission,
  retestingSelection,
  running,
  stopRequested,
  paused,
  lastCompletedAt
}: {
  scopeType: 'all' | 'folder'
  activeSession: AvailabilityActiveSessionLike | null | undefined
  runStarted?: boolean
  catalogLoading: boolean
  requestingPermission: boolean
  retestingSelection: boolean
  running: boolean
  stopRequested: boolean
  paused: boolean
  lastCompletedAt: number
}): string {
  const scopeActionLabel = scopeType === 'all' ? '全部书签' : '当前范围'
  if (catalogLoading) return '正在准备检测…'
  if (activeSession?.phase === 'stopping') return '停止中…'
  if (activeSession?.phase === 'finalizing') return '正在保存检测结果…'
  if (requestingPermission || isAvailabilityRunPreparing(activeSession, runStarted)) {
    return '正在请求站点授权…'
  }
  if (retestingSelection) return '正在重新测试…'
  if (running) {
    if (stopRequested) return '停止中…'
    if (paused) return '检测已暂停'
    return '正在检测…'
  }
  return lastCompletedAt ? `重新检测${scopeActionLabel}` : `开始检测${scopeActionLabel}`
}

function formatAvailabilityDurationLabel({
  activeSession,
  runStarted = false,
  running,
  retestingSelection,
  runStartedAt,
  lastCompletedAt,
  now,
  formatDuration,
  formatDateTime
}: {
  activeSession: AvailabilityActiveSessionLike | null | undefined
  runStarted?: boolean
  running: boolean
  retestingSelection: boolean
  runStartedAt: number
  lastCompletedAt: number
  now: number
  formatDuration: (ms: number) => string
  formatDateTime: (timestamp: number) => string
}): string {
  if (isAvailabilityRunPreparing(activeSession, runStarted)) {
    return '未开始'
  }
  const startedAt = Number(runStartedAt) || 0
  if ((running || retestingSelection) && startedAt) {
    return `用时 ${formatDuration(now - startedAt)}`
  }
  if (lastCompletedAt && startedAt && lastCompletedAt >= startedAt) {
    return `用时 ${formatDuration(lastCompletedAt - startedAt)}`
  }
  if (lastCompletedAt) {
    return formatDateTime(lastCompletedAt)
  }
  return '未开始'
}

function buildAvailabilityStatusCopy({
  activeSession,
  runStarted = false,
  catalogLoading,
  storageLoading,
  requestingPermission,
  retestingSelection,
  retestSelectionCompleted = 0,
  retestSelectionTotal = 0,
  running,
  stopRequested,
  paused,
  currentRunProbeEnabled,
  lastCompletedAt,
  lastRunOutcome,
  availableCount,
  redirectedCount,
  reviewCount,
  failedCount,
  skippedCount,
  lastError
}: {
  activeSession: AvailabilityActiveSessionLike | null | undefined
  runStarted?: boolean
  catalogLoading: boolean
  storageLoading: boolean
  requestingPermission: boolean
  retestingSelection: boolean
  retestSelectionCompleted?: number
  retestSelectionTotal?: number
  running: boolean
  stopRequested: boolean
  paused: boolean
  currentRunProbeEnabled: boolean
  lastCompletedAt: number
  lastRunOutcome: string
  availableCount: number
  redirectedCount: number
  reviewCount: number
  failedCount: number
  skippedCount: number
  lastError: string
}): string {
  if (lastError) return lastError
  if (catalogLoading) return '正在读取书签。'
  if (storageLoading) return '正在读取本地数据。'
  if (activeSession?.phase === 'stopping') {
    return running || retestingSelection ? '正在停止，已完成结果会保留。' : '正在取消本次检测。'
  }
  if (activeSession?.phase === 'finalizing') {
    return '检测已完成，正在保存历史和重定向缓存。'
  }
  if (requestingPermission || isAvailabilityRunPreparing(activeSession, runStarted)) {
    return T11A_PREPARING_RUN_DETAIL
  }
  if (retestingSelection) {
    return `重测中 ${retestSelectionCompleted} / ${retestSelectionTotal}。`
  }
  if (running) {
    if (stopRequested) return '正在停止，已完成结果会保留。'
    if (paused) return '已暂停，可继续。'
    if (currentRunProbeEnabled) return '正在执行多层校验。'
    return '未获站点授权，本轮不会访问目标网站。'
  }
  if (lastCompletedAt) {
    const abnormalCount = reviewCount + failedCount
    if (lastRunOutcome === 'stopped') {
      return `可访问 ${availableCount}，重定向 ${redirectedCount}，异常 ${abnormalCount}`
    }
    return `可访问 ${availableCount}，重定向 ${redirectedCount}，异常 ${abnormalCount}，保护跳过 ${skippedCount}`
  }
  return '仅检测适合外部访问的 http/https 书签；敏感地址会自动跳过。'
}

export function buildAvailabilityDecisionMetricsView({
  preparing,
  metrics
}: {
  preparing: boolean
  metrics: AvailabilityDecisionMetricsState
}): AvailabilityDecisionMetricsState {
  if (preparing) {
    return { ignored: '0', newCount: '0', persistent: '0', recovered: '0' }
  }
  return metrics
}

export function buildAvailabilityFiltersView({
  preparing,
  filters
}: {
  preparing: boolean
  filters: AvailabilityFilterItem[]
}): AvailabilityFiltersState {
  if (preparing) {
    return { filters: BASE_PREPARING_FILTERS.map((item) => ({ ...item })) }
  }
  return { filters }
}

export function buildAvailabilityProgressView(input: {
  activeSession: AvailabilityActiveSessionLike | null | undefined
  runStarted?: boolean
  catalogLoading: boolean
  storageLoading: boolean
  requestingPermission: boolean
  running: boolean
  paused: boolean
  stopRequested: boolean
  retestingSelection: boolean
  retestSelectionCompleted?: number
  retestSelectionTotal?: number
  currentRunProbeEnabled: boolean
  visible: boolean
  progressCompleted: number
  progressTotal: number
  runStartedAt: number
  lastCompletedAt: number
  lastRunOutcome: string
  availableCount: number
  redirectedCount: number
  reviewCount: number
  failedCount: number
  skippedCount: number
  lastError: string
  lastErrorTone: 'neutral' | 'error'
  now: number
  formatDuration: (ms: number) => string
  formatDateTime: (timestamp: number) => string
}): AvailabilityProgressState {
  const { activeSession, progressCompleted, progressTotal } = input
  const preparing = isAvailabilityRunPreparing(activeSession, input.runStarted)
  const rawProgressLabel = progressTotal ? `${progressCompleted} / ${progressTotal}` : '未开始'
  const rawProgressValue = progressTotal
    ? Math.round((progressCompleted / progressTotal) * 100)
    : 0

  const progressValue = preparing ? 0 : Math.max(0, Math.min(rawProgressValue, 100))
  const progressLabel = activeSession?.phase === 'finalizing'
    ? `正在保存结果 ${rawProgressLabel}`
    : preparing
    ? activeSession?.phase === 'stopping'
      ? '停止中…'
      : T11A_PREPARING_RUN_LABEL
    : activeSession?.phase === 'stopping'
    ? `正在停止 ${rawProgressLabel}`
    : input.retestingSelection
    ? `重测中 ${rawProgressLabel}`
    : input.running
    ? input.stopRequested
      ? `正在停止 ${rawProgressLabel}`
      : input.paused
      ? `已暂停 ${rawProgressLabel}`
      : `检测中 ${rawProgressLabel}`
    : input.lastCompletedAt
    ? input.lastRunOutcome === 'stopped'
      ? `已停止 ${rawProgressLabel}`
      : `已完成 ${rawProgressLabel}`
    : rawProgressLabel

  const busy =
    input.retestingSelection ||
    input.requestingPermission ||
    input.catalogLoading ||
    input.stopRequested ||
    preparing ||
    activeSession?.phase === 'finalizing' ||
    (input.running && !input.paused)

  return {
    busy,
    visible: input.visible,
    durationLabel: formatAvailabilityDurationLabel(input),
    progressLabel,
    progressValue,
    statusCopy: buildAvailabilityStatusCopy(input),
    statusTone: input.lastError ? input.lastErrorTone : 'neutral'
  }
}
