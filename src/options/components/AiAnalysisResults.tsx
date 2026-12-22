import { OPTION_LIST_ROW_CLASS } from './option-layout-classes.js'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { displayUrl } from '../../shared/text.js'
import { prefersReducedMotion } from '../../shared/motion'
import { AiClassificationResult } from '../../ui/ai/AiClassificationResult'
import { Button } from '../../ui/base/Button'
import { CheckboxControl } from '../../ui/base/Checkbox'
import { CONTINUITY_EASE_SETTLE, isKeyboardMotionInput } from '../../ui/motion/continuity'
import { TextSwap } from '../../ui/motion/TextSwap'
import { useListExit } from '../../ui/motion/useListExit'
import { useListFlip } from '../../ui/motion/useListFlip'
import { OptionDetails } from './OptionDetails.js'
import {
  AI_ANALYSIS_CHECKBOX_CLASS,
  AI_ANALYSIS_CONFIRM_ICON_CLASS,
  AI_ANALYSIS_STATUS_BADGE_CLASS,
  aiAnalysisToneClass
} from './ai-analysis-classes.js'
import { handleAiAnalysisResultAction } from '../options-controller'
import { useAiAnalysisResults } from './ai-analysis-status-store.js'
import type { AiNamingResultCardViewModel } from './AiAnalysisResultsTypes.js'

const AI_RESULTS_LIST_CLASS = 'flex flex-col divide-y divide-ds-border-subtle'
const AI_RESULTS_EMPTY_CLASS =
  'px-5 py-6 text-[13px] leading-[1.7] text-ds-text-secondary max-[760px]:px-4'
const AI_RESULT_CARD_CLASS =
  `${OPTION_LIST_ROW_CLASS} rounded-none border-0 shadow-none data-[selected=true]:bg-ds-selected`
const AI_RESULT_HEAD_LEFT_CLASS = 'flex min-w-0 flex-wrap items-center gap-2.5'
const AI_RESULT_CHECK_CLASS =
  'inline-flex items-center gap-2 text-xs font-semibold text-ds-text-secondary'
const AI_RESULT_ACTIONS_CLASS = 'flex min-w-0 flex-wrap items-center justify-end gap-2.5'
const AI_RESULT_ACTION_CLASS = 'shrink-0'
const AI_RESULT_CONFIRM_ACTION_CLASS =
  'text-ds-success-text hover:text-ds-success-text focus-visible:text-ds-success-text'
const AI_RESULT_COPY_CLASS = 'mt-3 min-w-0'
const AI_RESULT_CURRENT_TITLE_CLASS =
  'block min-w-0 text-[13px] font-semibold leading-[1.4] text-ds-text-secondary [overflow-wrap:anywhere]'
const AI_RESULT_SUGGESTED_TITLE_CLASS =
  'mt-2.5 mb-0 text-base font-semibold leading-[1.45] tracking-[0] text-ds-text-primary'
const AI_RESULT_ERROR_CLASS =
  'mt-2.5 mb-0 text-[13px] font-medium leading-[1.6] text-ds-danger-text [overflow-wrap:anywhere] [word-break:break-word]'
const AI_RESULT_META_CLASS =
  'mt-2.5 flex flex-wrap gap-y-1.5 gap-x-3 text-xs font-semibold leading-normal text-ds-text-muted'
const AI_RESULT_META_ITEM_CLASS = 'min-w-0 [overflow-wrap:anywhere]'
const AI_RESULT_FOLDER_CLASS =
  'mt-2 flex flex-wrap items-center gap-2 text-[13px] leading-normal text-ds-text-secondary'
const AI_RESULT_FOLDER_COPY_CLASS = 'inline-flex min-w-0 flex-wrap items-center gap-2'
const AI_RESULT_FOLDER_LABEL_CLASS =
  'flex-[0_0_auto] text-xs font-medium text-ds-text-muted'
const AI_RESULT_FOLDER_VALUE_CLASS =
  'min-w-0 text-[13px] font-semibold text-ds-text-primary [overflow-wrap:anywhere]'
const AI_RESULT_MOVE_ACTION_CLASS = 'flex-[0_0_auto]'
const AI_RESULT_TAG_SHELL_CLASS = 'min-w-0 flex-1 basis-60'
const AI_RESULT_TAG_ROW_CLASS = 'mt-3'
const AI_RESULT_TAG_LIST_CLASS =
  'flex max-h-[calc((12px*1.35+6px)*2+6px)] flex-wrap gap-1.5 overflow-hidden'
const AI_RESULT_TAG_LIST_EXPANDED_CLASS = 'max-h-none'
const AI_RESULT_TAG_CLASS =
  'max-w-[180px] overflow-hidden text-ellipsis whitespace-nowrap rounded-full border border-ds-border bg-ds-surface-2 px-2 py-1 text-xs font-semibold leading-[1.35] text-ds-text-secondary'
const AI_RESULT_TAG_TOGGLE_CLASS = 'mt-2'
const AI_RESULT_DETAILS_CLASS = 'mt-3'
const AI_RESULT_DETAIL_CLASS =
  'mt-2 mb-0 text-[13px] leading-[1.6] text-ds-text-secondary [overflow-wrap:anywhere] [word-break:break-word]'

const tagPreviewObserverCallbacks = new Map<Element, () => void>()
let sharedTagPreviewObserver: ResizeObserver | null = null
const pendingTagPreviewMeasurements = new Set<() => void>()
let tagPreviewMeasureFrame = 0

function observeTagPreviewElement(element: Element, callback: () => void): () => void {
  if (typeof ResizeObserver === 'undefined') {
    return () => {}
  }
  if (!sharedTagPreviewObserver) {
    sharedTagPreviewObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        tagPreviewObserverCallbacks.get(entry.target)?.()
      }
    })
  }
  tagPreviewObserverCallbacks.set(element, callback)
  sharedTagPreviewObserver.observe(element)
  return () => {
    tagPreviewObserverCallbacks.delete(element)
    sharedTagPreviewObserver?.unobserve(element)
  }
}

function scheduleTagPreviewMeasurement(callback: () => void): () => void {
  pendingTagPreviewMeasurements.add(callback)
  if (!tagPreviewMeasureFrame && typeof requestAnimationFrame === 'function') {
    tagPreviewMeasureFrame = requestAnimationFrame(() => {
      tagPreviewMeasureFrame = 0
      const callbacks = [...pendingTagPreviewMeasurements]
      pendingTagPreviewMeasurements.clear()
      for (const run of callbacks) {
        run()
      }
    })
  }
  return () => {
    pendingTagPreviewMeasurements.delete(callback)
  }
}

export function AiAnalysisResults() {
  const state = useAiAnalysisResults()
  const rows = useListExit(state.results, (result) => String(result.id), 'ai-results')
  const listRef = useRef<HTMLDivElement | null>(null)
  const expandedSignature = useMemo(
    () => rows.map((row) => `${row.key}:${row.item.expandedTags ? 1 : 0}`).join('|'),
    [rows]
  )
  useListFlip(listRef, {
    idAttribute: 'data-ai-result-row-key',
    itemSelector: '[data-ai-result-row-key]',
    signature: expandedSignature,
    duration: 220,
    keyboardDuration: 120,
    exitDuration: 0
  })

  if (!rows.length) {
    return (
      <div className={AI_RESULTS_LIST_CLASS}>
        <div className={AI_RESULTS_EMPTY_CLASS}>{state.emptyMessage}</div>
      </div>
    )
  }

  return (
    <div ref={listRef} className={AI_RESULTS_LIST_CLASS}>
      {rows.map((row) => (
        <div
          key={row.key}
          ref={row.ref}
          data-ai-result-row-key={row.key}
          className="t-list-exit"
          data-exiting={row.exiting ? 'true' : 'false'}
          inert={row.exiting || undefined}
        >
          <div className="t-list-exit-inner">
            <AiNamingResultCard result={row.item} />
          </div>
        </div>
      ))}
    </div>
  )
}

function AiNamingResultCard({ result }: { result: AiNamingResultCardViewModel }) {
  const title = useMemo(() => (
    <div className={AI_RESULT_HEAD_LEFT_CLASS}>
      <label className={AI_RESULT_CHECK_CLASS} htmlFor={`ai-analysis-result-${result.id}`}>
        <CheckboxControl
          id={`ai-analysis-result-${result.id}`}
          aria-label={result.selectionLabel}
          className={AI_ANALYSIS_CHECKBOX_CLASS}
          checked={result.selectable && result.isSelected}
          disabled={!result.selectable || result.interactionLocked}
          onCheckedChange={(checked) => handleAiAnalysisResultAction({
            action: 'select',
            checked,
            id: result.id
          })}
          unstyled
        />
        <span aria-hidden="true">{result.selectable ? '选择' : '不可直接应用'}</span>
      </label>
      <span className={`${AI_ANALYSIS_STATUS_BADGE_CLASS} ${aiAnalysisToneClass(result.badgeTone)}`}>
        <TextSwap animate text={result.statusLabel} />
      </span>
    </div>
  ), [
    result.badgeTone,
    result.id,
    result.interactionLocked,
    result.isSelected,
    result.selectable,
    result.selectionLabel,
    result.statusLabel
  ])
  const confidence = useMemo(() => (
    <span className="tabular-nums">
      {result.confidenceLabel}
      {result.confidenceScorePercent !== null ? ` · ${result.confidenceScorePercent}%` : ''}
    </span>
  ), [result.confidenceLabel, result.confidenceScorePercent])
  const actions = useMemo(() => (
    <div className={AI_RESULT_ACTIONS_CLASS}>
      <Button size="sm" variant="ghost" aria-label={result.openLabel}
        render={<a aria-label={result.openLabel} href={result.url} target="_blank" rel="noreferrer noopener" />}>
        打开页面
      </Button>
      {result.selectable ? (
        <>
          <Button variant="secondary" size="sm"
            className={AI_RESULT_ACTION_CLASS}
            type="button"
            aria-label={result.applyLabel}
            disabled={result.interactionLocked}
            onClick={() => handleAiAnalysisResultAction({ action: 'apply', id: result.id })}
          >
            应用建议
          </Button>
          <Button variant="ghost" size="sm"
            className={AI_RESULT_ACTION_CLASS}
            type="button"
            aria-label={result.rejectLabel}
            disabled={result.interactionLocked}
            onClick={() => handleAiAnalysisResultAction({ action: 'reject', id: result.id })}
          >
            拒绝建议
          </Button>
        </>
      ) : null}
    </div>
  ), [
    result.applyLabel,
    result.id,
    result.interactionLocked,
    result.openLabel,
    result.rejectLabel,
    result.selectable,
    result.url
  ])

  return (
    <AiClassificationResult
      variant="plain"
      data-selected={result.isSelected ? 'true' : undefined}
      className={AI_RESULT_CARD_CLASS}
      title={title}
      confidence={confidence}
      actions={actions}
      bodyClassName={AI_RESULT_COPY_CLASS}
    >
      <strong className={AI_RESULT_CURRENT_TITLE_CLASS}>{result.currentTitle || '未命名书签'}</strong>
      <p className={AI_RESULT_SUGGESTED_TITLE_CLASS}>{result.suggestedTitle || '未生成建议标题'}</p>
      {result.errorMessage ? (
        <p className={AI_RESULT_ERROR_CLASS}>
          {result.errorMessage}
        </p>
      ) : null}
      <div className={AI_RESULT_META_CLASS}>
        <span className={AI_RESULT_META_ITEM_CLASS}>{displayUrl(result.url)}</span>
        <span className={AI_RESULT_META_ITEM_CLASS}>{result.path || '未归档路径'}</span>
      </div>
      <SuggestedFolder result={result} />
      <ResultDetails result={result} tags={<TagPreview result={result} />} />
    </AiClassificationResult>
  )
}

function SuggestedFolder({ result }: { result: AiNamingResultCardViewModel }) {
  if (!result.suggestedFolder) {
    return null
  }

  return (
    <div className={AI_RESULT_FOLDER_CLASS}>
      <div className={AI_RESULT_FOLDER_COPY_CLASS}>
        <span className={AI_RESULT_FOLDER_LABEL_CLASS}>推荐文件夹</span>
        <strong className={AI_RESULT_FOLDER_VALUE_CLASS}>{result.suggestedFolder}</strong>
      </div>
      {result.canMoveToSuggestedFolder ? (
        <Button variant="secondary" size="sm"
          className={[
            AI_RESULT_ACTION_CLASS,
            AI_RESULT_MOVE_ACTION_CLASS,
            result.pendingMove ? AI_RESULT_CONFIRM_ACTION_CLASS : ''
          ].filter(Boolean).join(' ')}
          type="button"
          title={result.pendingMove
            ? `再次点击，移动到 ${result.suggestedFolder}`
            : `移动到 ${result.suggestedFolder}`}
          aria-label={result.moveLabel}
          disabled={result.interactionLocked}
          onClick={() => handleAiAnalysisResultAction({ action: 'move-recommended', id: result.id })}
        >
          {result.pendingMove ? (
            <>
              <span className={AI_ANALYSIS_CONFIRM_ICON_CLASS} aria-hidden="true">✓✓</span> 确认移动
            </>
          ) : (
            '移动至推荐文件夹'
          )}
        </Button>
      ) : null}
    </div>
  )
}

function TagPreview({ result }: { result: AiNamingResultCardViewModel }) {
  const listRef = useRef<HTMLDivElement | null>(null)
  const prevHeightRef = useRef<number | null>(null)
  const prevExpandedRef = useRef<boolean>(Boolean(result.expandedTags))
  const [hasOverflow, setHasOverflow] = useState(false)

  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const nextHeight = list.getBoundingClientRect().height
    const prevHeight = prevHeightRef.current
    const prevExpanded = prevExpandedRef.current
    prevHeightRef.current = nextHeight
    prevExpandedRef.current = Boolean(result.expandedTags)

    if (
      prevHeight === null ||
      prevExpanded === Boolean(result.expandedTags) ||
      Math.abs(nextHeight - prevHeight) < 2 ||
      prefersReducedMotion() ||
      typeof list.animate !== 'function'
    ) {
      return
    }
    const duration = isKeyboardMotionInput() ? 120 : 220
    if (result.expandedTags && nextHeight > prevHeight) {
      const hiddenBottom = Math.max(0, nextHeight - prevHeight)
      list.animate(
        [
          { clipPath: `inset(0px 0px ${hiddenBottom.toFixed(1)}px 0px)` },
          { clipPath: 'inset(0px 0px 0px 0px)' }
        ],
        { duration, easing: CONTINUITY_EASE_SETTLE }
      )
    } else if (!result.expandedTags) {
      list.animate(
        [{ opacity: 0.72 }, { opacity: 1 }],
        { duration: Math.round(duration * 0.75), easing: CONTINUITY_EASE_SETTLE }
      )
    }
  }, [result.expandedTags])

  useEffect(() => {
    if (!result.tags.length || result.expandedTags) {
      setHasOverflow(false)
      return undefined
    }
    const list = listRef.current
    if (!list) {
      setHasOverflow(false)
      return undefined
    }

    const updateOverflow = () => {
      setHasOverflow(list.scrollHeight > list.clientHeight + 1)
    }

    const cancelMeasure = typeof requestAnimationFrame === 'function'
      ? scheduleTagPreviewMeasurement(updateOverflow)
      : (updateOverflow(), () => {})
    const unobserve = observeTagPreviewElement(list, updateOverflow)
    return () => {
      cancelMeasure()
      unobserve()
    }
  }, [result.id, result.tags, result.expandedTags])

  if (!result.tags.length) {
    return null
  }

  const showToggle = result.expandedTags || hasOverflow

  return (
    <div className={AI_RESULT_TAG_SHELL_CLASS}>
      <div
        ref={listRef}
        className={[
          AI_RESULT_TAG_LIST_CLASS,
          result.expandedTags ? AI_RESULT_TAG_LIST_EXPANDED_CLASS : ''
        ].filter(Boolean).join(' ')}
        aria-label="标签预览"
      >
        {result.tags.map((tag) => (
          <span className={AI_RESULT_TAG_CLASS} key={`${result.id}:${tag}`}>
            {tag}
          </span>
        ))}
      </div>
      {showToggle ? (
        <Button variant="secondary" size="sm"
          className={AI_RESULT_TAG_TOGGLE_CLASS}
          type="button"
          aria-expanded={result.expandedTags ? 'true' : 'false'}
          onClick={() => handleAiAnalysisResultAction({ action: 'toggle-tags', id: result.id })}
        >
          {result.expandedTags ? '收起标签' : '展开标签'}
        </Button>
      ) : null}
    </div>
  )
}

function ResultDetails({ result, tags }: { result: AiNamingResultCardViewModel; tags: ReactNode }) {
  if (!result.detailRows.length) {
    return result.tags.length ? <div className={AI_RESULT_TAG_ROW_CLASS}>{tags}</div> : null
  }

  return (
    <OptionDetails className={AI_RESULT_DETAILS_CLASS} label="分析详情" ariaLabel={'分析详情：' + result.currentTitle} actions={tags}>
      <div className="grid gap-2">
        {result.detailRows.map((detail) => (
          <p className={AI_RESULT_DETAIL_CLASS} key={`${result.id}:${detail}`}>
            {detail}
          </p>
        ))}
      </div>
    </OptionDetails>
  )
}
