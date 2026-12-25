import { Fragment, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import type { BookmarkRoutingRule } from '../../shared/domain-rules.js'
import { parseDomainRulePattern } from '../../shared/domain-rule-pattern.js'
import { Badge } from '../../ui/base/Badge'
import { StatusMessage } from '../../ui/base/StatusMessage'
import { Tooltip } from '../../ui/base/Tooltip'
import { MotionDisclosure } from '../../ui/motion/MotionDisclosure'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import {
  T12B_INVALID_DOMAIN_PATTERN,
  T12B_LIVE_PREVIEW_ARIA,
  T12B_LIVE_PREVIEW_DISABLED_ALL_SHADOWED,
  T12B_LIVE_PREVIEW_DISABLED_HITS,
  T12B_LIVE_PREVIEW_DISABLED_NONE,
  T12B_LIVE_PREVIEW_DISABLED_WITH_SHADOWED,
  T12B_LIVE_PREVIEW_EMPTY_PATTERN,
  T12B_LIVE_PREVIEW_LOADING,
  T12B_LIVE_PREVIEW_LOAD_ERROR,
  T12B_LIVE_PREVIEW_SUMMARY_ALL_SHADOWED,
  T12B_LIVE_PREVIEW_SUMMARY_HITS,
  T12B_LIVE_PREVIEW_SUMMARY_NONE,
  T12B_LIVE_PREVIEW_SUMMARY_WITH_SHADOWED,
  T12B_LIVE_PREVIEW_TITLE,
  T12B_LIVE_PREVIEW_TRUNCATED,
  T12B_SHADOWED_BADGE
} from './domain-rules-copy.js'
import {
  evaluateDraftLivePreview,
  formatShadowedItemReason,
  resolveLivePreviewSummary,
  type DraftLivePreviewCondition,
  type DraftLivePreviewResult,
  type LibrarySnapshotState
} from './domain-rules-semantics.js'

const PREVIEW_SUMMARY_RESERVE: readonly string[] = [
  T12B_LIVE_PREVIEW_EMPTY_PATTERN,
  T12B_LIVE_PREVIEW_LOADING,
  T12B_INVALID_DOMAIN_PATTERN,
  T12B_LIVE_PREVIEW_LOAD_ERROR,
  T12B_LIVE_PREVIEW_SUMMARY_HITS,
  T12B_LIVE_PREVIEW_SUMMARY_WITH_SHADOWED,
  T12B_LIVE_PREVIEW_SUMMARY_ALL_SHADOWED,
  T12B_LIVE_PREVIEW_SUMMARY_NONE,
  T12B_LIVE_PREVIEW_DISABLED_HITS,
  T12B_LIVE_PREVIEW_DISABLED_WITH_SHADOWED,
  T12B_LIVE_PREVIEW_DISABLED_ALL_SHADOWED,
  T12B_LIVE_PREVIEW_DISABLED_NONE
]

function renderRollingTemplate(
  template: string,
  values: Record<string, number>
): ReactNode[] {
  return template.split(/(\{[a-zA-Z0-9_]+\})/g).map((part, index) => {
    if (part.startsWith('{') && part.endsWith('}')) {
      const key = part.slice(1, -1)
      if (Object.prototype.hasOwnProperty.call(values, key)) {
        const value = values[key]
        return <RollingNumber key={`${key}:${index}`} text={value} numericValue={value} />
      }
    }
    return part ? <Fragment key={`t:${index}`}>{part}</Fragment> : null
  })
}

export function RoutingRuleLivePreview({
  draft,
  draftEnabled,
  rules,
  editingRuleId,
  librarySnapshot,
  onRequestLibraryRefresh
}: {
  draft: DraftLivePreviewCondition
  draftEnabled: boolean
  rules: readonly BookmarkRoutingRule[]
  editingRuleId: string | null
  librarySnapshot: LibrarySnapshotState<unknown>
  onRequestLibraryRefresh: () => void
}) {
  const headingId = useId()
  const libraryStatusRef = useRef(librarySnapshot.status)
  libraryStatusRef.current = librarySnapshot.status

  const trimmedPattern = draft.pattern.trim()
  const isInvalidDomain = Boolean(
    trimmedPattern && draft.field === 'domain' && !parseDomainRulePattern(trimmedPattern).valid
  )
  const conditionKey = `${draft.field}|${draft.operator}|${trimmedPattern}|${editingRuleId ?? ''}|${draftEnabled ? '1' : '0'}`

  useEffect(() => {
    if (!trimmedPattern || isInvalidDomain) {
      return
    }
    if (libraryStatusRef.current === 'idle' || libraryStatusRef.current === 'error') {
      onRequestLibraryRefresh()
    }
  }, [conditionKey, trimmedPattern, isInvalidDomain, onRequestLibraryRefresh])

  const computed = useMemo<{
    phase: 'empty' | 'invalid' | 'loading' | 'ready' | 'error'
    result: DraftLivePreviewResult | null
  }>(() => {
    if (!trimmedPattern) {
      return { phase: 'empty', result: null }
    }
    if (isInvalidDomain) {
      return { phase: 'invalid', result: null }
    }
    if (librarySnapshot.status === 'error') {
      return { phase: 'error', result: null }
    }
    if (librarySnapshot.status !== 'ready' || librarySnapshot.bookmarks === null) {
      return { phase: 'loading', result: null }
    }
    const result = evaluateDraftLivePreview({
      draft,
      draftEnabled,
      rules,
      editingRuleId,
      bookmarks: librarySnapshot.bookmarks
    })
    return { phase: 'ready', result }
  }, [trimmedPattern, isInvalidDomain, librarySnapshot, draft, draftEnabled, rules, editingRuleId])

  const summaryView = useMemo(() => {
    if (computed.phase === 'empty') {
      return { node: T12B_LIVE_PREVIEW_EMPTY_PATTERN as ReactNode, tone: 'neutral' as const }
    }
    if (computed.phase === 'invalid') {
      return { node: T12B_INVALID_DOMAIN_PATTERN as ReactNode, tone: 'error' as const }
    }
    if (computed.phase === 'loading') {
      return { node: T12B_LIVE_PREVIEW_LOADING as ReactNode, tone: 'neutral' as const }
    }
    if (computed.phase === 'error' || !computed.result) {
      return { node: T12B_LIVE_PREVIEW_LOAD_ERROR as ReactNode, tone: 'error' as const }
    }
    const spec = resolveLivePreviewSummary(computed.result)
    return {
      node: renderRollingTemplate(spec.template, spec.values),
      tone: spec.tone
    }
  }, [computed])

  const currentSamples = computed.phase === 'ready' && computed.result ? computed.result.samples : []
  const showSamples = currentSamples.length > 0
  const [retainedPreview, setRetainedPreview] = useState<{
    samples: DraftLivePreviewResult['samples']
    truncated: boolean
    totalMatchCount: number
  }>(() => ({
    samples: currentSamples,
    truncated: Boolean(computed.phase === 'ready' && computed.result?.truncated),
    totalMatchCount: computed.phase === 'ready' && computed.result ? computed.result.totalMatchCount : 0
  }))
  if (
    showSamples &&
    computed.result &&
    (retainedPreview.samples !== computed.result.samples ||
      retainedPreview.truncated !== computed.result.truncated ||
      retainedPreview.totalMatchCount !== computed.result.totalMatchCount)
  ) {
    setRetainedPreview({
      samples: computed.result.samples,
      truncated: computed.result.truncated,
      totalMatchCount: computed.result.totalMatchCount
    })
  }
  const renderedSamples = showSamples ? currentSamples : retainedPreview.samples
  const renderedTruncated = showSamples ? Boolean(computed.result?.truncated) : retainedPreview.truncated
  const renderedTotalCount = showSamples
    ? (computed.result?.totalMatchCount ?? 0)
    : retainedPreview.totalMatchCount

  return (
    <section
      data-rule-live-preview="true"
      data-live-preview-phase={computed.phase}
      aria-labelledby={headingId}
      className="min-w-0 border-t border-ds-border-subtle pt-3"
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h3 id={headingId} className="m-0 text-xs font-medium leading-4 text-ds-text-secondary">
          {T12B_LIVE_PREVIEW_TITLE}
        </h3>
      </div>

      <StatusMessage
        data-rule-live-preview-summary="true"
        reserve={PREVIEW_SUMMARY_RESERVE}
        tone={summaryView.tone}
        className="mt-1 text-xs leading-5"
      >
        <span className={summaryView.tone === 'neutral' ? 'text-ds-text-muted' : undefined}>
          {summaryView.node}
        </span>
      </StatusMessage>

      <MotionDisclosure open={showSamples}>
        <div className="mt-2 min-w-0">
          <ul
            data-rule-live-preview-list="true"
            className="ds-scrollbar m-0 max-h-[220px] list-none divide-y divide-ds-border-subtle overflow-y-auto overscroll-contain p-0 outline-none focus-visible:shadow-ds-focus"
            aria-label={T12B_LIVE_PREVIEW_ARIA}
            tabIndex={0}
          >
            {renderedSamples.map((sample) => {
              const reason = sample.shadowed
                ? formatShadowedItemReason(sample.shadowedByRuleName)
                : ''
              return (
                <li
                  key={sample.bookmarkId}
                  data-live-preview-item={sample.bookmarkId}
                  data-live-preview-shadowed={sample.shadowed ? 'true' : 'false'}
                  className="py-2 first:pt-0 last:pb-0"
                >
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 flex-1 truncate text-xs font-medium leading-5 text-ds-text-primary">
                      {sample.title || sample.url}
                    </span>
                    {sample.shadowed ? (
                      <Tooltip content={reason} side="top">
                        <button
                          type="button"
                          data-shadowed-item-badge="true"
                          aria-label={`${T12B_SHADOWED_BADGE}：${reason}`}
                          className="inline-flex shrink-0 cursor-help rounded-full outline-none focus-visible:shadow-ds-focus"
                        >
                          <Badge tone="warning" className="!py-1">
                            {T12B_SHADOWED_BADGE}
                          </Badge>
                        </button>
                      </Tooltip>
                    ) : null}
                  </div>
                  <span className="block truncate font-mono text-xs leading-4 text-ds-text-muted">
                    {sample.url}
                  </span>
                  {sample.shadowed ? (
                    <span
                      data-shadowed-item-reason="true"
                      className="mt-1 block text-xs leading-4 text-ds-warning-text"
                    >
                      {reason}
                    </span>
                  ) : null}
                </li>
              )
            })}
          </ul>
          {renderedTruncated ? (
            <p
              data-rule-live-preview-truncated="true"
              className="m-0 mt-2 text-xs leading-4 text-ds-text-muted"
            >
              {renderRollingTemplate(T12B_LIVE_PREVIEW_TRUNCATED, {
                shownCount: renderedSamples.length,
                totalCount: renderedTotalCount
              })}
            </p>
          ) : null}
        </div>
      </MotionDisclosure>
    </section>
  )
}
