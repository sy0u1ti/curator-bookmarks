import {
  matchesBookmarkRoutingRule,
  type BookmarkRoutingRule,
  type RoutingRuleField,
  type RoutingRuleOperator
} from '../../shared/domain-rules.js'
import { parseDomainRulePattern } from '../../shared/domain-rule-pattern.js'
import {
  T12B_LIVE_PREVIEW_DISABLED_ALL_SHADOWED,
  T12B_LIVE_PREVIEW_DISABLED_HITS,
  T12B_LIVE_PREVIEW_DISABLED_NONE,
  T12B_LIVE_PREVIEW_DISABLED_WITH_SHADOWED,
  T12B_LIVE_PREVIEW_SUMMARY_ALL_SHADOWED,
  T12B_LIVE_PREVIEW_SUMMARY_HITS,
  T12B_LIVE_PREVIEW_SUMMARY_NONE,
  T12B_LIVE_PREVIEW_SUMMARY_WITH_SHADOWED,
  T12B_PLACEHOLDER_DOMAIN,
  T12B_PLACEHOLDER_TITLE,
  T12B_PLACEHOLDER_URL,
  T12B_REORDER_MOVED_LIVE,
  T12B_SEMANTIC_DOMAIN_CONTAINS,
  T12B_SEMANTIC_DOMAIN_ENDS_WITH,
  T12B_SEMANTIC_DOMAIN_EQUALS,
  T12B_SEMANTIC_DOMAIN_STARTS_WITH,
  T12B_SEMANTIC_TITLE,
  T12B_SEMANTIC_URL,
  T12B_SHADOWED_FULL_HINT,
  T12B_SHADOWED_FULL_HINT_MULTI,
  T12B_SHADOWED_ITEM_REASON,
  T12B_SHADOWED_PARTIAL_BADGE,
  T12B_SHADOWED_RULE_TOOLTIP,
  T12B_SHADOWED_RULE_TOOLTIP_MULTI
} from './domain-rules-copy.js'

export interface RulePreviewBookmark {
  id: string
  url: string
  title?: string
  domain?: string
}

export interface ShadowingWinnerBreakdown {
  ruleId: string
  ruleName: string
  count: number
}

export interface RuleShadowingSummary {
  ruleId: string
  totalMatchCount: number
  effectiveCount: number
  shadowedCount: number
  status: 'none' | 'partial' | 'full'
  primaryShadowingRuleId: string | null
  primaryShadowingRuleName: string
  shadowedBy: ShadowingWinnerBreakdown[]
}

export interface DraftLivePreviewCondition {
  field: RoutingRuleField
  operator: RoutingRuleOperator
  pattern: string
}

interface DraftLivePreviewSample {
  bookmarkId: string
  title: string
  url: string
  shadowed: boolean
  shadowedByRuleId: string | null
  shadowedByRuleName: string
}

export interface DraftLivePreviewResult {
  scannedCount: number
  totalMatchCount: number
  effectiveCount: number
  shadowedCount: number
  samples: DraftLivePreviewSample[]
  truncated: boolean
  invalidDomainPattern: boolean
  draftEnabled: boolean
}

export interface LivePreviewSummarySpec {
  template: string
  values: Record<string, number>
  text: string
  tone: 'neutral' | 'success' | 'warning'
}

type LibrarySnapshotStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface LibrarySnapshotState<TFolder = unknown> {
  status: LibrarySnapshotStatus
  generation: number
  folders: TFolder[] | null
  bookmarks: RulePreviewBookmark[] | null
}

const DEFAULT_LIVE_PREVIEW_SAMPLE_LIMIT = 8

export const T12B_ALL_SEMANTIC_DESCRIPTIONS: readonly string[] = [
  T12B_SEMANTIC_DOMAIN_CONTAINS,
  T12B_SEMANTIC_DOMAIN_EQUALS,
  T12B_SEMANTIC_DOMAIN_STARTS_WITH,
  T12B_SEMANTIC_DOMAIN_ENDS_WITH,
  T12B_SEMANTIC_URL,
  T12B_SEMANTIC_TITLE
]

function fillTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match
  )
}

export function getRoutingRuleDisplayName(rule: Pick<BookmarkRoutingRule, 'name' | 'pattern'>): string {
  const name = rule.name.trim()
  return name || rule.pattern.trim()
}

export function getRoutingRulePatternPlaceholder(field: RoutingRuleField): string {
  if (field === 'url') return T12B_PLACEHOLDER_URL
  if (field === 'title') return T12B_PLACEHOLDER_TITLE
  return T12B_PLACEHOLDER_DOMAIN
}

export function getRoutingRuleSemanticDescription(
  field: RoutingRuleField,
  operator: RoutingRuleOperator
): string {
  if (field === 'url') return T12B_SEMANTIC_URL
  if (field === 'title') return T12B_SEMANTIC_TITLE
  if (operator === 'equals') return T12B_SEMANTIC_DOMAIN_EQUALS
  if (operator === 'startsWith') return T12B_SEMANTIC_DOMAIN_STARTS_WITH
  if (operator === 'endsWith') return T12B_SEMANTIC_DOMAIN_ENDS_WITH
  return T12B_SEMANTIC_DOMAIN_CONTAINS
}

export function formatReorderMovedAnnouncement(ruleName: string, position: number): string {
  return fillTemplate(T12B_REORDER_MOVED_LIVE, { ruleName, position })
}

export function formatShadowedPartialBadge(count: number): string {
  return fillTemplate(T12B_SHADOWED_PARTIAL_BADGE, { count })
}

export function formatShadowedItemReason(ruleName: string): string {
  return fillTemplate(T12B_SHADOWED_ITEM_REASON, { ruleName })
}

function formatShadowedWinnerBreakdown(winners: readonly ShadowingWinnerBreakdown[]): string {
  return winners.map((winner) => `「${winner.ruleName}」${winner.count} 条`).join('、')
}

export function formatShadowedRuleTooltip(summary: RuleShadowingSummary): string {
  if (summary.shadowedBy.length >= 2) {
    return fillTemplate(T12B_SHADOWED_RULE_TOOLTIP_MULTI, {
      count: summary.shadowedCount,
      breakdown: formatShadowedWinnerBreakdown(summary.shadowedBy)
    })
  }
  return fillTemplate(T12B_SHADOWED_RULE_TOOLTIP, {
    count: summary.shadowedCount,
    ruleName: summary.primaryShadowingRuleName
  })
}

export function resolveShadowedFullHint(summary: RuleShadowingSummary): {
  template: string
  isMulti: boolean
  text: string
} {
  if (summary.shadowedBy.length >= 2) {
    return {
      template: T12B_SHADOWED_FULL_HINT_MULTI,
      isMulti: true,
      text: fillTemplate(T12B_SHADOWED_FULL_HINT_MULTI, {
        count: summary.shadowedCount,
        breakdown: formatShadowedWinnerBreakdown(summary.shadowedBy)
      })
    }
  }
  return {
    template: T12B_SHADOWED_FULL_HINT,
    isMulti: false,
    text: fillTemplate(T12B_SHADOWED_FULL_HINT, {
      count: summary.shadowedCount,
      ruleName: summary.primaryShadowingRuleName
    })
  }
}

export function resolveLivePreviewSummary(result: DraftLivePreviewResult): LivePreviewSummarySpec {
  if (!result.draftEnabled) {
    if (result.totalMatchCount === 0) {
      return {
        template: T12B_LIVE_PREVIEW_DISABLED_NONE,
        values: {},
        text: T12B_LIVE_PREVIEW_DISABLED_NONE,
        tone: 'warning'
      }
    }
    if (result.effectiveCount === 0 && result.shadowedCount > 0) {
      const values = { shadowedCount: result.shadowedCount }
      return {
        template: T12B_LIVE_PREVIEW_DISABLED_ALL_SHADOWED,
        values,
        text: fillTemplate(T12B_LIVE_PREVIEW_DISABLED_ALL_SHADOWED, values),
        tone: 'warning'
      }
    }
    if (result.shadowedCount > 0) {
      const values = {
        hitCount: result.effectiveCount,
        shadowedCount: result.shadowedCount,
        totalCount: result.totalMatchCount
      }
      return {
        template: T12B_LIVE_PREVIEW_DISABLED_WITH_SHADOWED,
        values,
        text: fillTemplate(T12B_LIVE_PREVIEW_DISABLED_WITH_SHADOWED, values),
        tone: 'warning'
      }
    }
    const values = { hitCount: result.effectiveCount, scannedCount: result.scannedCount }
    return {
      template: T12B_LIVE_PREVIEW_DISABLED_HITS,
      values,
      text: fillTemplate(T12B_LIVE_PREVIEW_DISABLED_HITS, values),
      tone: 'warning'
    }
  }
  if (result.totalMatchCount === 0) {
    return {
      template: T12B_LIVE_PREVIEW_SUMMARY_NONE,
      values: {},
      text: T12B_LIVE_PREVIEW_SUMMARY_NONE,
      tone: 'neutral'
    }
  }
  if (result.effectiveCount === 0 && result.shadowedCount > 0) {
    const values = { shadowedCount: result.shadowedCount }
    return {
      template: T12B_LIVE_PREVIEW_SUMMARY_ALL_SHADOWED,
      values,
      text: fillTemplate(T12B_LIVE_PREVIEW_SUMMARY_ALL_SHADOWED, values),
      tone: 'warning'
    }
  }
  if (result.shadowedCount > 0) {
    const values = {
      hitCount: result.effectiveCount,
      shadowedCount: result.shadowedCount,
      totalCount: result.totalMatchCount
    }
    return {
      template: T12B_LIVE_PREVIEW_SUMMARY_WITH_SHADOWED,
      values,
      text: fillTemplate(T12B_LIVE_PREVIEW_SUMMARY_WITH_SHADOWED, values),
      tone: 'warning'
    }
  }
  const values = { hitCount: result.effectiveCount, scannedCount: result.scannedCount }
  return {
    template: T12B_LIVE_PREVIEW_SUMMARY_HITS,
    values,
    text: fillTemplate(T12B_LIVE_PREVIEW_SUMMARY_HITS, values),
    tone: 'success'
  }
}

export function computeRuleShadowingSummaries(
  rules: readonly BookmarkRoutingRule[],
  bookmarks: readonly RulePreviewBookmark[]
): Map<string, RuleShadowingSummary> {
  const summaries = new Map<string, RuleShadowingSummary>()
  const enabledRules = rules.filter((rule) => rule.enabled)
  const orderIndexById = new Map<string, number>()
  const statsById = new Map<
    string,
    { total: number; effective: number; shadowed: number; winners: Map<string, { name: string; count: number }> }
  >()

  enabledRules.forEach((rule, index) => {
    orderIndexById.set(rule.id, index)
    statsById.set(rule.id, { total: 0, effective: 0, shadowed: 0, winners: new Map() })
  })

  for (const bookmark of bookmarks) {
    let firstWinner: BookmarkRoutingRule | null = null
    for (const rule of enabledRules) {
      if (!matchesBookmarkRoutingRule(rule, bookmark)) {
        continue
      }
      const stat = statsById.get(rule.id)
      if (!stat) continue
      stat.total += 1
      if (!firstWinner) {
        firstWinner = rule
        stat.effective += 1
      } else {
        stat.shadowed += 1
        const existing = stat.winners.get(firstWinner.id)
        if (existing) {
          existing.count += 1
        } else {
          stat.winners.set(firstWinner.id, { name: getRoutingRuleDisplayName(firstWinner), count: 1 })
        }
      }
    }
  }

  for (const rule of enabledRules) {
    const stat = statsById.get(rule.id)
    if (!stat) continue
    const status: RuleShadowingSummary['status'] =
      stat.shadowed === 0 ? 'none' : stat.effective === 0 ? 'full' : 'partial'
    const shadowedBy: ShadowingWinnerBreakdown[] = Array.from(stat.winners.entries())
      .map(([winnerId, winnerInfo]) => ({
        ruleId: winnerId,
        ruleName: winnerInfo.name,
        count: winnerInfo.count
      }))
      .sort((a, b) => (orderIndexById.get(a.ruleId) ?? Number.MAX_SAFE_INTEGER) - (orderIndexById.get(b.ruleId) ?? Number.MAX_SAFE_INTEGER))
    const primary = shadowedBy[0] ?? null
    summaries.set(rule.id, {
      ruleId: rule.id,
      totalMatchCount: stat.total,
      effectiveCount: stat.effective,
      shadowedCount: stat.shadowed,
      status,
      primaryShadowingRuleId: primary ? primary.ruleId : null,
      primaryShadowingRuleName: primary ? primary.ruleName : '',
      shadowedBy
    })
  }

  return summaries
}

export function evaluateDraftLivePreview({
  draft,
  draftEnabled = true,
  rules,
  editingRuleId,
  bookmarks,
  sampleLimit = DEFAULT_LIVE_PREVIEW_SAMPLE_LIMIT
}: {
  draft: DraftLivePreviewCondition
  draftEnabled?: boolean
  rules: readonly BookmarkRoutingRule[]
  editingRuleId: string | null
  bookmarks: readonly RulePreviewBookmark[]
  sampleLimit?: number
}): DraftLivePreviewResult {
  const trimmedPattern = draft.pattern.trim()
  if (!trimmedPattern) {
    return {
      scannedCount: bookmarks.length,
      totalMatchCount: 0,
      effectiveCount: 0,
      shadowedCount: 0,
      samples: [],
      truncated: false,
      invalidDomainPattern: false,
      draftEnabled
    }
  }

  let effectivePattern = trimmedPattern
  if (draft.field === 'domain') {
    const parsedDomain = parseDomainRulePattern(trimmedPattern)
    if (!parsedDomain.valid) {
      return {
        scannedCount: bookmarks.length,
        totalMatchCount: 0,
        effectiveCount: 0,
        shadowedCount: 0,
        samples: [],
        truncated: false,
        invalidDomainPattern: true,
        draftEnabled
      }
    }
    effectivePattern = parsedDomain.normalized
  }

  const editingIndex = editingRuleId ? rules.findIndex((rule) => rule.id === editingRuleId) : -1
  const precedingEnabledRules = (editingIndex >= 0 ? rules.slice(0, editingIndex) : rules).filter(
    (rule) => rule.enabled && rule.id !== editingRuleId
  )
  const candidateRule: BookmarkRoutingRule = {
    id: editingRuleId ?? '__draft__',
    enabled: true,
    name: effectivePattern,
    field: draft.field,
    operator: draft.operator,
    pattern: effectivePattern,
    targetFolderPath: '',
    addTags: [],
    createdAt: 0
  }

  let totalMatchCount = 0
  let effectiveCount = 0
  let shadowedCount = 0
  const samples: DraftLivePreviewSample[] = []

  for (const bookmark of bookmarks) {
    if (!matchesBookmarkRoutingRule(candidateRule, bookmark)) {
      continue
    }
    totalMatchCount += 1
    let winner: BookmarkRoutingRule | null = null
    for (const rule of precedingEnabledRules) {
      if (matchesBookmarkRoutingRule(rule, bookmark)) {
        winner = rule
        break
      }
    }
    if (winner) {
      shadowedCount += 1
    } else {
      effectiveCount += 1
    }
    if (samples.length < sampleLimit) {
      samples.push({
        bookmarkId: bookmark.id,
        title: (bookmark.title ?? '').trim() || bookmark.url,
        url: bookmark.url,
        shadowed: Boolean(winner),
        shadowedByRuleId: winner ? winner.id : null,
        shadowedByRuleName: winner ? getRoutingRuleDisplayName(winner) : ''
      })
    }
  }

  return {
    scannedCount: bookmarks.length,
    totalMatchCount,
    effectiveCount,
    shadowedCount,
    samples,
    truncated: totalMatchCount > samples.length,
    invalidDomainPattern: false,
    draftEnabled
  }
}

export function createLibrarySnapshotLoader<TFolder>({
  fetchSnapshot,
  onStateChange,
  onError
}: {
  fetchSnapshot: () => Promise<{ folders: TFolder[]; bookmarks: RulePreviewBookmark[] }>
  onStateChange: (state: LibrarySnapshotState<TFolder>) => void
  onError?: (error: unknown) => void
}) {
  let disposed = false
  let latestGeneration = 0
  let state: LibrarySnapshotState<TFolder> = {
    status: 'idle',
    generation: 0,
    folders: null,
    bookmarks: null
  }

  const commit = (next: LibrarySnapshotState<TFolder>) => {
    if (disposed) return
    state = next
    onStateChange(next)
  }

  const refresh = async (): Promise<LibrarySnapshotState<TFolder> | null> => {
    if (disposed) return null
    const generation = ++latestGeneration
    commit({
      status: 'loading',
      generation,
      folders: state.folders,
      bookmarks: null
    })
    try {
      const snapshot = await fetchSnapshot()
      if (disposed || generation !== latestGeneration) {
        return null
      }
      const next: LibrarySnapshotState<TFolder> = {
        status: 'ready',
        generation,
        folders: snapshot.folders,
        bookmarks: snapshot.bookmarks
      }
      commit(next)
      return next
    } catch (error) {
      onError?.(error)
      if (disposed || generation !== latestGeneration) {
        return null
      }
      const next: LibrarySnapshotState<TFolder> = {
        status: 'error',
        generation,
        folders: state.folders ?? [],
        bookmarks: null
      }
      commit(next)
      return next
    }
  }

  return {
    refresh,
    getState: () => state,
    dispose: () => {
      disposed = true
      latestGeneration += 1
    }
  }
}
