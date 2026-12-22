import { scrollAreaRef } from '../base/scroll-area'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  buildAiContextPackAsync,
  buildAiContextPackFilename,
  buildAiContextPackPreview,
  countValidAiContextPackBookmarks,
  formatAiTokenCountLabel,
  getAiContextPackPresetOptions,
  isAiContextPackAbortError,
  loadAiContextPackFullTextsForBookmarks,
  loadAiContextPackIndexes,
  type AiContextPackBookmarkInput,
  type AiContextPackFormat,
  type AiContextPackIndexMaterials,
  type AiContextPackOptions,
  type AiContextPackPreset,
  type AiContextPackResult
} from '../../shared/ai-context-pack'
import { writeClipboardText } from '../../shared/clipboard'
import { downloadBlobFile } from '../../shared/download'
import { Button } from '../base/Button'
import { Checkbox } from '../base/Checkbox'
import { CloseButton } from '../base/CloseButton'
import {
  DialogBackdrop,
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPanel,
  DialogTitle
} from '../base/Dialog'
import { Select, type SelectOption } from '../base/Select'
import { SkeletonList } from '../base/SkeletonList'
import { StableLabel, StatusMessage } from '../base/StatusMessage'
import { ToggleGroup } from '../base/ToggleGroup'
import { cx } from '../base/utils'
import { Icon } from '../icons/Icon'
import { MotionDisclosure } from '../motion/MotionDisclosure'
import { RollingNumber } from '../motion/RollingNumber'
import { TextSwap } from '../motion/TextSwap'
import { useDelayedLoading } from '../motion/useDelayedLoading'

export interface AiContextPackDialogContentProps {
  open: boolean
  scopeLabel: string
  bookmarks: readonly AiContextPackBookmarkInput[]
  portalContainer?: HTMLElement | null
  layout?: 'dialog' | 'workspace'
}

interface CachedAiContextPackSnapshot {
  scopeLabel: string
  bookmarks: readonly AiContextPackBookmarkInput[]
  options: AiContextPackOptions
  pack: AiContextPackResult
}

let lastBuiltAiContextPackSnapshot: CachedAiContextPackSnapshot | null = null

export function clearLastAiContextPackSnapshot(): void {
  lastBuiltAiContextPackSnapshot = null
}

function getMatchingAiContextPackSnapshot(
  scopeLabel: string,
  bookmarks: readonly AiContextPackBookmarkInput[]
): CachedAiContextPackSnapshot | null {
  if (!lastBuiltAiContextPackSnapshot) return null
  if (
    lastBuiltAiContextPackSnapshot.scopeLabel === scopeLabel &&
    lastBuiltAiContextPackSnapshot.bookmarks === bookmarks
  ) {
    return lastBuiltAiContextPackSnapshot
  }
  return null
}

export interface AiContextPackDialogProps extends AiContextPackDialogContentProps {
  onOpenChange: (open: boolean) => void
  onOpenChangeComplete?: (open: boolean) => void
  compact?: boolean
}

type ResourceLoadState = 'idle' | 'loading' | 'ready' | 'error'

const INITIAL_PREVIEW_CHARS = 12_000
const PREVIEW_CHAR_STEP = 12_000
const MAX_PREVIEW_CHARS = 60_000

const PRESET_ITEMS: ReadonlyArray<{ value: AiContextPackPreset; label: string }> = [
  { value: 'compact', label: '精简大纲' },
  { value: 'research', label: '完整研究' },
  { value: 'writing', label: '写作引用' }
]

const FORMAT_ITEMS: ReadonlyArray<{ value: AiContextPackFormat; label: string }> = [
  { value: 'markdown', label: 'Markdown' },
  { value: 'llms-txt', label: 'llms.txt' }
]

const BUDGET_OPTIONS: SelectOption[] = [
  { value: '1500', label: '每篇 1500 字' },
  { value: '2500', label: '每篇 2500 字' },
  { value: '4000', label: '每篇 4000 字' },
  { value: '10000', label: '每篇 1 万字' },
  { value: '0', label: '完整不截断' }
]

const PRESET_HINTS: Record<AiContextPackPreset, string> = {
  compact: '适合资料很多时快速概览：只打包标题、链接、摘要和划线，最省 Token。',
  research: '把本地正文快照、划线和笔记一并打包，适合深度问答与资料对比。',
  writing: '附带来源编号和引用提示词，粘贴给 AI 写作时会自动标注 [1]、[2]。'
}

export function AiContextPackDialogContent({
  open,
  scopeLabel,
  bookmarks,
  portalContainer,
  layout = 'dialog'
}: AiContextPackDialogContentProps) {
  const validItemCount = useMemo(
    () => countValidAiContextPackBookmarks(bookmarks),
    [bookmarks]
  )
  const initialSnapshot = !open ? getMatchingAiContextPackSnapshot(scopeLabel, bookmarks) : null
  const [options, setOptions] = useState<AiContextPackOptions>(() =>
    initialSnapshot?.options ?? getAiContextPackPresetOptions('research', 'markdown')
  )
  const [indexes, setIndexes] = useState<AiContextPackIndexMaterials | null>(null)
  const [indexesState, setIndexesState] = useState<ResourceLoadState>(() =>
    open && validItemCount > 0 ? 'loading' : 'idle'
  )
  const [fullTextBySnapshotId, setFullTextBySnapshotId] = useState<Map<string, string> | null>(null)
  const [fullTextState, setFullTextState] = useState<ResourceLoadState>('idle')
  const [fullTextProgress, setFullTextProgress] = useState<{ loaded: number; total: number }>({
    loaded: 0,
    total: 0
  })
  const [pack, setPack] = useState<AiContextPackResult | null>(() => initialSnapshot?.pack ?? null)
  const [building, setBuilding] = useState(false)
  const [previewCharLimit, setPreviewCharLimit] = useState(INITIAL_PREVIEW_CHARS)
  const [loadError, setLoadError] = useState('')
  const [copied, setCopied] = useState(false)
  const [downloaded, setDownloaded] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')
  const [statusTone, setStatusTone] = useState<'neutral' | 'success' | 'error'>('neutral')
  const feedbackTimerRef = useRef<number | null>(null)
  const pendingBuildPromiseRef = useRef<Promise<AiContextPackResult | null> | null>(null)

  const clearFeedbackTimer = useCallback(() => {
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current)
      feedbackTimerRef.current = null
    }
  }, [])

  useEffect(() => () => clearFeedbackTimer(), [clearFeedbackTimer])

  // Stage 1: Load read-only tag & snapshot indexes after the dialog paints its first frame.
  useEffect(() => {
    if (!open) {
      clearFeedbackTimer()
      setCopied(false)
      setDownloaded(false)
      setStatusMessage('')
      return
    }

    setLoadError('')
    setCopied(false)
    setDownloaded(false)
    setStatusMessage('')
    setPreviewCharLimit(INITIAL_PREVIEW_CHARS)
    setPack(null)
    setFullTextBySnapshotId(null)
    setFullTextState('idle')
    setFullTextProgress({ loaded: 0, total: 0 })

    if (validItemCount === 0) {
      setIndexes(null)
      setIndexesState('ready')
      return
    }

    const controller = new AbortController()
    setIndexesState('loading')

    const rafId = window.requestAnimationFrame(() => {
      if (controller.signal.aborted) return
      void loadAiContextPackIndexes(controller.signal)
        .then((loaded) => {
          if (controller.signal.aborted) return
          setIndexes(loaded)
          setIndexesState('ready')
        })
        .catch((error) => {
          if (controller.signal.aborted || isAiContextPackAbortError(error)) return
          setLoadError(
            error instanceof Error
              ? error.message
              : '读取本地摘要与快照失败，已仅加载基础书签信息。'
          )
          setIndexes(null)
          setIndexesState('error')
        })
    })

    return () => {
      controller.abort()
      window.cancelAnimationFrame(rafId)
    }
  }, [open, bookmarks, validItemCount, clearFeedbackTimer])

  // Stage 2: Load IDB full-text snapshots in small cancellable chunks only when full text is enabled.
  useEffect(() => {
    if (!open) return

    if (!options.includeFullText) {
      setFullTextState((prev) => (prev === 'loading' ? 'idle' : prev))
      return
    }

    if (indexesState !== 'ready' || !indexes) {
      return
    }

    if (fullTextBySnapshotId !== null) {
      return
    }

    const controller = new AbortController()
    setFullTextState('loading')
    setFullTextProgress({ loaded: 0, total: 0 })

    void loadAiContextPackFullTextsForBookmarks(bookmarks, indexes.snapshotIndex, {
      signal: controller.signal,
      onProgress: (progress) => {
        if (controller.signal.aborted) return
        setFullTextProgress({
          loaded: progress.loadedFullTexts,
          total: progress.totalFullTexts
        })
      }
    })
      .then((loaded) => {
        if (controller.signal.aborted) return
        setFullTextBySnapshotId(loaded)
        setFullTextState('ready')
      })
      .catch((error) => {
        if (controller.signal.aborted || isAiContextPackAbortError(error)) return
        setLoadError((prev) =>
          prev ||
          (error instanceof Error
            ? error.message
            : '读取本地正文快照失败，已仅包含摘要与划线。')
        )
        setFullTextBySnapshotId(new Map())
        setFullTextState('error')
      })

    return () => {
      controller.abort()
    }
  }, [open, bookmarks, indexes, indexesState, options.includeFullText, fullTextBySnapshotId])

  const waitingForIndexes = open && validItemCount > 0 && (indexesState === 'idle' || indexesState === 'loading')
  const waitingForFullTexts =
    open &&
    validItemCount > 0 &&
    options.includeFullText &&
    indexesState === 'ready' &&
    fullTextBySnapshotId === null &&
    fullTextState !== 'error'
  const loadingMaterials = waitingForIndexes || waitingForFullTexts

  // Stage 3: Assemble the pack asynchronously in small time slices so controls never freeze.
  useEffect(() => {
    if (!open || loadingMaterials) {
      pendingBuildPromiseRef.current = null
      setBuilding(false)
      return
    }

    const controller = new AbortController()
    setBuilding(true)

    const materials = indexes
      ? {
          tagIndex: indexes.tagIndex,
          snapshotIndex: indexes.snapshotIndex,
          fullTextBySnapshotId: options.includeFullText
            ? (fullTextBySnapshotId ?? new Map<string, string>())
            : new Map<string, string>()
        }
      : undefined

    const buildPromise = new Promise<AiContextPackResult | null>((resolve) => {
      const startTimer = window.setTimeout(() => {
        if (controller.signal.aborted) {
          resolve(null)
          return
        }
        void buildAiContextPackAsync(
          {
            scopeLabel,
            bookmarks,
            materials,
            options
          },
          { signal: controller.signal }
        )
          .then((built) => {
            if (controller.signal.aborted) {
              resolve(null)
              return
            }
            lastBuiltAiContextPackSnapshot = {
              scopeLabel,
              bookmarks,
              options,
              pack: built
            }
            setPack(built)
            setBuilding(false)
            resolve(built)
          })
          .catch((error) => {
            if (controller.signal.aborted || isAiContextPackAbortError(error)) {
              resolve(null)
              return
            }
            setBuilding(false)
            setLoadError((prev) =>
              prev || (error instanceof Error ? error.message : '生成 AI 资料包失败，请重试。')
            )
            resolve(null)
          })
      }, 0)

      controller.signal.addEventListener(
        'abort',
        () => {
          window.clearTimeout(startTimer)
          resolve(null)
        },
        { once: true }
      )
    })

    pendingBuildPromiseRef.current = buildPromise

    return () => {
      controller.abort()
      if (pendingBuildPromiseRef.current === buildPromise) {
        pendingBuildPromiseRef.current = null
      }
    }
  }, [open, loadingMaterials, scopeLabel, bookmarks, indexes, fullTextBySnapshotId, options])

  const previewFilename = useMemo(
    () => pack?.filename || buildAiContextPackFilename(scopeLabel || '书签资料', options.format),
    [pack?.filename, scopeLabel, options.format]
  )

  const preview = useMemo(
    () => buildAiContextPackPreview(pack?.text ?? '', previewCharLimit),
    [pack?.text, previewCharLimit]
  )

  const showSkeleton = open && (loadingMaterials || (validItemCount > 0 && pack === null))

  const loadingLabel = useMemo(() => {
    if (waitingForFullTexts) {
      if (fullTextProgress.total > 0) {
        return `正在加载正文快照（${fullTextProgress.loaded} / ${fullTextProgress.total}），可随时关闭或取消勾选「正文快照」…`
      }
      return '正在加载本地正文快照，可随时关闭或取消勾选「正文快照」…'
    }
    return '正在整理本地摘要、划线与正文快照…'
  }, [waitingForFullTexts, fullTextProgress.loaded, fullTextProgress.total])

  const resolveLatestPack = useCallback(async (): Promise<AiContextPackResult | null> => {
    while (pendingBuildPromiseRef.current) {
      const currentPromise = pendingBuildPromiseRef.current
      const built = await currentPromise
      if (pendingBuildPromiseRef.current === currentPromise) {
        return built ?? pack
      }
    }
    return pack
  }, [pack])

  const updateOptions = useCallback(
    (updater: (prev: AiContextPackOptions) => AiContextPackOptions) => {
      setPreviewCharLimit(INITIAL_PREVIEW_CHARS)
      setOptions(updater)
    },
    []
  )

  const handlePresetChange = (groupValue: string[]) => {
    const raw = groupValue[0]
    if (!raw) return
    const nextPreset = (raw === 'compact' || raw === 'research' || raw === 'writing' ? raw : 'research') as AiContextPackPreset
    updateOptions((prev) => getAiContextPackPresetOptions(nextPreset, prev.format))
  }

  const handleFormatChange = (groupValue: string[]) => {
    const raw = groupValue[0]
    if (!raw) return
    const nextFormat = (raw === 'llms-txt' ? 'llms-txt' : 'markdown') as AiContextPackFormat
    updateOptions((prev) => ({ ...prev, format: nextFormat }))
  }

  const handleCopy = async () => {
    const resolved = await resolveLatestPack()
    if (!resolved?.text) return
    try {
      await writeClipboardText(resolved.text)
      clearFeedbackTimer()
      setCopied(true)
      setStatusTone('success')
      setStatusMessage(`已复制 ${resolved.stats.itemCount} 条资料（约 ${formatAiTokenCountLabel(resolved.stats.estimatedTokens)}），可直接粘贴给 AI。`)
      feedbackTimerRef.current = window.setTimeout(() => {
        setCopied(false)
      }, 2400)
    } catch (error) {
      setStatusTone('error')
      setStatusMessage(error instanceof Error ? `复制失败：${error.message}` : '复制失败，请重试。')
    }
  }

  const handleDownload = async () => {
    const resolved = await resolveLatestPack()
    if (!resolved?.text) return
    try {
      const mime = options.format === 'llms-txt' ? 'text/plain;charset=utf-8' : 'text/markdown;charset=utf-8'
      downloadBlobFile(resolved.filename, new Blob([resolved.text], { type: mime }))
      clearFeedbackTimer()
      setDownloaded(true)
      setStatusTone('success')
      setStatusMessage(`已导出 ${resolved.filename}`)
      feedbackTimerRef.current = window.setTimeout(() => {
        setDownloaded(false)
      }, 2400)
    } catch (error) {
      setStatusTone('error')
      setStatusMessage(error instanceof Error ? `导出失败：${error.message}` : '导出失败，请重试。')
    }
  }

  const isHeavyTokenBudget = Boolean(pack && pack.stats.estimatedTokens >= 60_000)
  const showBuilding = useDelayedLoading(open && !showSkeleton && building, 220)
  const defaultStatus = '全程本地打包，可直接粘贴给 ChatGPT / Claude / Cindy。'
  const activeFooterStatus = statusMessage || (showBuilding ? '正在更新统计与预览…' : defaultStatus)
  const canExport = !showSkeleton && (pack?.stats.itemCount ?? 0) > 0
  const canExpandPreview = preview.truncated && previewCharLimit < MAX_PREVIEW_CHARS
  const isWorkspace = layout === 'workspace'

  const presetHint = PRESET_HINTS[options.preset]
  const [presetHintSwap, setPresetHintSwap] = useState(() => ({ text: presetHint, gen: 0 }))
  if (presetHintSwap.text !== presetHint) {
    setPresetHintSwap({ text: presetHint, gen: presetHintSwap.gen + 1 })
  }

  const statsCard = (
    <div
      data-ai-pack-stats="true"
      data-ai-pack-building={building ? 'true' : 'false'}
      className={cx(
        'flex shrink-0 flex-col rounded-ds-sm text-xs tabular-nums transition-colors duration-ds-fast motion-reduce:transition-none',
        isWorkspace ? 'px-2.5 py-2' : 'px-3 py-2',
        isHeavyTokenBudget ? 'bg-ds-warning-soft/55 text-ds-warning-text' : 'bg-ds-surface-2/70 text-ds-text-secondary'
      )}
    >
      <div
        className={cx(
          'flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 transition-opacity duration-ds-fast ease-ds-standard motion-reduce:transition-none',
          showBuilding ? 'opacity-65' : 'opacity-100'
        )}
      >
        <span data-ai-pack-token-count="true" className="font-medium text-ds-text-primary">
          {showSkeleton
            ? (waitingForFullTexts && fullTextProgress.total > 0
                ? `加载正文 ${fullTextProgress.loaded} / ${fullTextProgress.total}…`
                : '正在统计字数与 Token…')
            : (
              <RollingNumber
                text={`约 ${formatAiTokenCountLabel(pack?.stats.estimatedTokens ?? 0)}`}
                numericValue={pack?.stats.estimatedTokens ?? 0}
              />
            )}
        </span>
        <span data-ai-pack-char-count="true" className="inline-flex items-baseline">
          {showSkeleton
            ? `${validItemCount} 条资料`
            : (
              <RollingNumber
                text={`${(pack?.stats.charCount ?? 0).toLocaleString('zh-CN')} 字`}
                numericValue={pack?.stats.charCount ?? 0}
              />
            )}
        </span>
      </div>
      <dl
        className={cx(
          'm-0 grid grid-cols-4 gap-x-2 gap-y-1.5 @max-[260px]/pack:grid-cols-2',
          isWorkspace ? 'mt-1.5' : 'mt-2'
        )}
      >
        <div data-ai-pack-stat="summary">
          <dt>含摘要</dt>
          <dd className="m-0 font-medium text-ds-text-primary">
            <RollingNumber
              text={showSkeleton ? '—' : (pack?.stats.withSummaryCount ?? 0)}
              numericValue={showSkeleton ? undefined : (pack?.stats.withSummaryCount ?? 0)}
            />
          </dd>
        </div>
        <div data-ai-pack-stat="highlights">
          <dt>含摘录</dt>
          <dd className="m-0 font-medium text-ds-text-primary">
            <RollingNumber
              text={showSkeleton ? '—' : (pack?.stats.withHighlightsCount ?? 0)}
              numericValue={showSkeleton ? undefined : (pack?.stats.withHighlightsCount ?? 0)}
            />
          </dd>
        </div>
        <div data-ai-pack-stat="fulltext">
          <dt>含正文</dt>
          <dd className="m-0 font-medium text-ds-text-primary">
            <RollingNumber
              text={showSkeleton ? '—' : (pack?.stats.withFullTextCount ?? 0)}
              numericValue={showSkeleton ? undefined : (pack?.stats.withFullTextCount ?? 0)}
            />
          </dd>
        </div>
        {!showSkeleton && pack && pack.stats.truncatedItemCount > 0 ? (
          <div data-ai-pack-stat="truncated" className="animate-[curator-value-fade_var(--text-swap-dur)_var(--text-swap-ease)_both]">
            <dt>已截断</dt>
            <dd className="m-0 font-medium text-ds-text-primary">
              <RollingNumber
                text={`${pack.stats.truncatedItemCount} 篇`}
                numericValue={pack.stats.truncatedItemCount}
              />
            </dd>
          </div>
        ) : null}
      </dl>
      <MotionDisclosure open={isHeavyTokenBudget}>
        <span className={cx('block text-[11px] leading-snug', isWorkspace ? 'pt-1.5' : 'pt-2')}>
          内容较长，若目标 AI 窗口放不下，可切到「精简大纲」或调低单篇上限。
        </span>
      </MotionDisclosure>
    </div>
  )

  const previewSection = (
    <div
      className={cx(
        'relative flex min-w-0 flex-1 flex-col',
        isWorkspace
          ? 'min-h-[168px] @min-[620px]/pack:min-h-0 @min-[620px]/pack:p-2.5 @min-[860px]/pack:p-3'
          : 'min-h-[152px]'
      )}
    >
      <div className="flex shrink-0 items-baseline justify-between gap-3 pb-1.5 text-[11px] text-ds-text-muted">
        <span className="shrink-0 whitespace-nowrap">实时预览</span>
        <span className="min-w-0 flex-1 truncate text-right font-mono" title={previewFilename}>
          <TextSwap animate text={previewFilename} />
        </span>
      </div>
      {showSkeleton ? (
        <div className="min-h-0 flex-1 overflow-hidden rounded-ds-sm bg-ds-app/55 p-3">
          <SkeletonList variant="article" rows={3} label={loadingLabel} />
        </div>
      ) : (
        <>
          <pre
            ref={scrollAreaRef}
            tabIndex={0}
            aria-label="实时预览"
            data-ai-pack-preview="true"
            data-ai-pack-preview-truncated={preview.truncated ? 'true' : 'false'}
            className={cx(
              'ds-scrollbar m-0 min-h-0 flex-1 overflow-auto overscroll-contain whitespace-pre-wrap rounded-ds-sm bg-ds-app p-3 font-mono text-[12px] leading-relaxed text-ds-text-primary [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-ds-focus',
              isWorkspace ? 'max-h-[300px] @min-[620px]/pack:max-h-none' : 'max-h-[300px]'
            )}
          >
            {preview.previewText || (open ? '当前范围内没有可打包的 HTTP/HTTPS 书签。' : '')}
          </pre>
          <MotionDisclosure open={preview.truncated} className="shrink-0">
            <div
              data-ai-pack-preview-notice="true"
              className="flex flex-wrap items-center justify-between gap-2 pt-1.5 text-[11px] tabular-nums text-ds-text-muted"
            >
              <span>
                已预览前 <RollingNumber text={preview.shownChars.toLocaleString('zh-CN')} numericValue={preview.shownChars} /> / <RollingNumber text={preview.totalChars.toLocaleString('zh-CN')} numericValue={preview.totalChars} /> 字（复制与导出含全部内容）
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-hidden={!canExpandPreview || undefined}
                tabIndex={canExpandPreview ? undefined : -1}
                disabled={!canExpandPreview}
                className={cx(
                  'h-6 px-2 text-[11px] transition-[opacity,visibility] [transition-behavior:allow-discrete] duration-ds-fast ease-ds-standard motion-reduce:transition-none',
                  canExpandPreview ? 'opacity-100' : 'invisible opacity-0 pointer-events-none'
                )}
                onClick={() =>
                  setPreviewCharLimit((current) =>
                    Math.min(MAX_PREVIEW_CHARS, current + PREVIEW_CHAR_STEP)
                  )
                }
              >
                再看 {PREVIEW_CHAR_STEP.toLocaleString('zh-CN')} 字
              </Button>
            </div>
          </MotionDisclosure>
        </>
      )}
    </div>
  )

  const actionButtons = (
    <div
      className={cx(
        'flex shrink-0 flex-wrap items-center justify-end gap-2',
        isWorkspace ? 'w-full @min-[620px]/pack:w-auto' : 'w-full'
      )}
    >
      <Button
        id="ai-context-pack-download"
        type="button"
        size="sm"
        variant="secondary"
        disabled={!canExport}
        onClick={() => void handleDownload()}
      >
        <span className="t-icon-swap" data-state={downloaded ? 'b' : 'a'}>
          <span className="t-icon" data-icon="a"><Icon name="Download" size={14} aria-hidden="true" /></span>
          <span className="t-icon" data-icon="b"><Icon name="Check" size={14} aria-hidden="true" /></span>
        </span>
        <StableLabel text={downloaded ? '已导出' : `导出 .${options.format === 'llms-txt' ? 'txt' : 'md'}`} reserve={['已导出', '导出 .md', '导出 .txt']} />
      </Button>
      <Button
        id="ai-context-pack-copy"
        type="button"
        size="sm"
        variant="primary"
        disabled={!canExport}
        onClick={() => void handleCopy()}
      >
        <span className="t-icon-swap" data-state={copied ? 'b' : 'a'}>
          <span className="t-icon" data-icon="a"><Icon name="Copy" size={14} aria-hidden="true" /></span>
          <span className="t-icon" data-icon="b"><Icon name="Check" size={14} aria-hidden="true" /></span>
        </span>
        <StableLabel text={copied ? '已复制' : '一键复制给 AI'} reserve={['已复制', '一键复制给 AI']} />
      </Button>
    </div>
  )

  if (isWorkspace) {
    return (
      <>
        <div
          ref={scrollAreaRef}
          className="ds-scrollbar flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain p-2.5 @max-[420px]/pack:p-2 @min-[620px]/pack:flex-row @min-[620px]/pack:gap-0 @min-[620px]/pack:overflow-hidden @min-[620px]/pack:p-0"
        >
          <div
            ref={scrollAreaRef}
            data-ai-pack-controls="true"
            className="ds-scrollbar flex shrink-0 flex-col gap-2 @min-[620px]/pack:w-[304px] @min-[860px]/pack:w-[340px] @min-[620px]/pack:min-h-0 @min-[620px]/pack:overflow-y-auto @min-[620px]/pack:overscroll-contain @min-[620px]/pack:border-r @min-[620px]/pack:border-ds-border-subtle @min-[620px]/pack:p-2.5 @min-[860px]/pack:p-3"
          >
            <div className="grid shrink-0 gap-1.5">
              <ToggleGroup
                slidingIndicator
                value={options.preset}
                onValueChange={handlePresetChange}
                items={PRESET_ITEMS.map((item) => ({ value: item.value, label: item.label }))}
                className="w-full"
                itemClassName="px-2 py-1 text-xs whitespace-nowrap @max-[320px]/pack:px-1"
                aria-label="选择 AI 打包模式"
              />

              <p className="m-0 grid text-xs leading-snug text-ds-text-secondary">
                {Object.values(PRESET_HINTS).map((hint) => (
                  <span key={hint} aria-hidden="true" className="invisible pointer-events-none col-start-1 row-start-1 select-none">
                    {hint}
                  </span>
                ))}
                <span key={presetHintSwap.gen} className="curator-status-message-content col-start-1 row-start-1" data-swap={presetHintSwap.gen > 0 ? 'true' : undefined}>
                  {presetHintSwap.text}
                </span>
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-ds-text-secondary">输出格式</span>
              <ToggleGroup
                slidingIndicator
                value={options.format}
                onValueChange={handleFormatChange}
                items={FORMAT_ITEMS.map((item) => ({ value: item.value, label: item.label }))}
                className="max-w-full"
                itemClassName="px-2.5 py-1 text-xs whitespace-nowrap"
                aria-label="选择输出格式"
              />
            </div>

            <div className="flex shrink-0 flex-col">
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,5rem),1fr))] items-center gap-x-2 gap-y-1.5">
                <Checkbox
                  id="ai-pack-include-summary"
                  checked={options.includeSummary}
                  onCheckedChange={(checked) => updateOptions((prev) => ({ ...prev, includeSummary: checked }))}
                  labelClassName="gap-1.5 text-xs whitespace-nowrap"
                  label="摘要"
                />
                <Checkbox
                  id="ai-pack-include-highlights"
                  checked={options.includeHighlights}
                  onCheckedChange={(checked) => updateOptions((prev) => ({ ...prev, includeHighlights: checked }))}
                  labelClassName="gap-1.5 text-xs whitespace-nowrap"
                  label="划线摘录"
                />
                <Checkbox
                  id="ai-pack-include-notes"
                  checked={options.includeNotes}
                  onCheckedChange={(checked) => updateOptions((prev) => ({ ...prev, includeNotes: checked }))}
                  labelClassName="gap-1.5 text-xs whitespace-nowrap"
                  label="笔记"
                />
                <Checkbox
                  id="ai-pack-include-fulltext"
                  checked={options.includeFullText}
                  onCheckedChange={(checked) => updateOptions((prev) => ({ ...prev, includeFullText: checked }))}
                  labelClassName="gap-1.5 text-xs whitespace-nowrap"
                  label="正文快照"
                />
                <Checkbox
                  id="ai-pack-include-tags"
                  checked={options.includeTags}
                  onCheckedChange={(checked) => updateOptions((prev) => ({ ...prev, includeTags: checked }))}
                  labelClassName="gap-1.5 text-xs whitespace-nowrap"
                  label="标签"
                />
              </div>
              <MotionDisclosure open={options.includeFullText}>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                  <span className="text-xs text-ds-text-secondary">单篇正文上限</span>
                  <Select
                    id="ai-pack-budget-select"
                    portalContainer={portalContainer ?? undefined}
                    positionerClassName="z-[10130]!"
                    ariaLabel="单篇正文长度上限"
                    value={String(options.maxCharsPerItem)}
                    options={BUDGET_OPTIONS}
                    onValueChange={(value) => updateOptions((prev) => ({ ...prev, maxCharsPerItem: Number(value) || 0 }))}
                    triggerClassName="h-7 !min-w-[124px] text-xs"
                  />
                </div>
              </MotionDisclosure>
            </div>

            <div className="flex shrink-0 flex-col">
              {statsCard}
              <MotionDisclosure open={Boolean(loadError)}>
                <div className="pt-2">
                  <StatusMessage lines={1} tone="error" className="text-xs">{loadError}</StatusMessage>
                </div>
              </MotionDisclosure>
            </div>
          </div>

          {previewSection}
        </div>

        <footer className="flex shrink-0 flex-col gap-2 border-t border-ds-border-subtle px-3 py-2 @max-[420px]/pack:px-2 @min-[620px]/pack:flex-row @min-[620px]/pack:items-center @min-[620px]/pack:justify-between @min-[620px]/pack:gap-3">
          <StatusMessage
            reserve={[defaultStatus]}
            tone={statusMessage ? statusTone : 'neutral'}
            className="min-w-0 flex-1 text-xs"
          >
            {activeFooterStatus}
          </StatusMessage>
          {actionButtons}
        </footer>
      </>
    )
  }

  return (
    <>
      <DialogBody className="ds-scrollbar flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain py-3">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
          <ToggleGroup
            slidingIndicator
            value={options.preset}
            onValueChange={handlePresetChange}
            items={PRESET_ITEMS.map((item) => ({ value: item.value, label: item.label }))}
            className="max-w-full @max-[430px]/pack:w-full"
            itemClassName="@max-[320px]/pack:px-1"
            aria-label="选择 AI 打包模式"
          />
          <ToggleGroup
            slidingIndicator
            value={options.format}
            onValueChange={handleFormatChange}
            items={FORMAT_ITEMS.map((item) => ({ value: item.value, label: item.label }))}
            className="max-w-full @max-[430px]/pack:w-full"
            aria-label="选择输出格式"
          />
        </div>

        <p className="m-0 grid text-xs leading-relaxed text-ds-text-secondary">
          {Object.values(PRESET_HINTS).map((hint) => (
            <span key={hint} aria-hidden="true" className="invisible pointer-events-none col-start-1 row-start-1 select-none">
              {hint}
            </span>
          ))}
          <span key={presetHintSwap.gen} className="curator-status-message-content col-start-1 row-start-1" data-swap={presetHintSwap.gen > 0 ? 'true' : undefined}>
            {presetHintSwap.text}
          </span>
        </p>

        <div className="flex shrink-0 flex-col">
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,5.5rem),1fr))] items-center gap-2">
            <Checkbox
              id="ai-pack-include-summary"
              checked={options.includeSummary}
              onCheckedChange={(checked) => updateOptions((prev) => ({ ...prev, includeSummary: checked }))}
              label="摘要"
            />
            <Checkbox
              id="ai-pack-include-highlights"
              checked={options.includeHighlights}
              onCheckedChange={(checked) => updateOptions((prev) => ({ ...prev, includeHighlights: checked }))}
              label="划线摘录"
            />
            <Checkbox
              id="ai-pack-include-notes"
              checked={options.includeNotes}
              onCheckedChange={(checked) => updateOptions((prev) => ({ ...prev, includeNotes: checked }))}
              label="笔记"
            />
            <Checkbox
              id="ai-pack-include-fulltext"
              checked={options.includeFullText}
              onCheckedChange={(checked) => updateOptions((prev) => ({ ...prev, includeFullText: checked }))}
              label="正文快照"
            />
            <Checkbox
              id="ai-pack-include-tags"
              checked={options.includeTags}
              onCheckedChange={(checked) => updateOptions((prev) => ({ ...prev, includeTags: checked }))}
              label="标签"
            />
          </div>
          <MotionDisclosure open={options.includeFullText}>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-3">
              <span className="text-xs text-ds-text-secondary">单篇正文上限</span>
              <Select
                id="ai-pack-budget-select"
                portalContainer={portalContainer ?? undefined}
                positionerClassName="z-[10130]!"
                ariaLabel="单篇正文长度上限"
                value={String(options.maxCharsPerItem)}
                options={BUDGET_OPTIONS}
                onValueChange={(value) => updateOptions((prev) => ({ ...prev, maxCharsPerItem: Number(value) || 0 }))}
                triggerClassName="h-8 !min-w-[128px] text-xs"
              />
            </div>
          </MotionDisclosure>
        </div>

        <div className="flex shrink-0 flex-col">
          {statsCard}
          <MotionDisclosure open={Boolean(loadError)}>
            <div className="pt-3">
              <StatusMessage lines={1} tone="error" className="text-xs">{loadError}</StatusMessage>
            </div>
          </MotionDisclosure>
        </div>

        {previewSection}
      </DialogBody>

      <DialogFooter className="flex shrink-0 flex-col gap-2.5 border-t border-ds-border-subtle pt-3">
        <StatusMessage
          reserve={[defaultStatus]}
          tone={statusMessage ? statusTone : 'neutral'}
          className="w-full min-w-0 text-xs"
        >
          {activeFooterStatus}
        </StatusMessage>
        {actionButtons}
      </DialogFooter>
    </>
  )
}

export function AiContextPackDialog({
  open,
  onOpenChange,
  onOpenChangeComplete,
  scopeLabel,
  bookmarks,
  compact = false,
  portalContainer
}: AiContextPackDialogProps) {
  const validItemCount = useMemo(
    () => countValidAiContextPackBookmarks(bookmarks),
    [bookmarks]
  )

  return (
    <DialogOverlay
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={onOpenChangeComplete}
      modal
      keepMounted={false}
      portalContainer={portalContainer ?? undefined}
      className={cx(
        'fixed inset-0 z-[10120] flex items-center justify-center',
        compact ? 'p-2' : 'p-5',
        !open && 'pointer-events-none'
      )}
    >
      <DialogBackdrop className="absolute inset-0 bg-ds-overlay" />
      <DialogPanel
        id="ai-context-pack-dialog"
        className={cx(
          'ds-modal-surface @container/pack relative z-10 flex min-h-0 w-full flex-col overflow-hidden text-ds-text-primary outline-none',
          compact
            ? 'max-h-[calc(100dvh-16px)] max-w-[min(560px,calc(100vw-16px))] rounded-ds-md p-3.5'
            : 'max-h-[min(86dvh,760px)] max-w-[min(680px,calc(100vw-24px))] rounded-ds-workspace ds-inset-workspace'
        )}
      >
        <DialogHeader className="flex shrink-0 items-start justify-between gap-2 border-b border-ds-border-subtle pb-3">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-ds-sm bg-ds-accent-soft text-ds-accent-text" aria-hidden="true">
              <Icon name="Package" size={15} />
            </span>
            <div className="grid min-w-0 flex-1 gap-0.5">
              <DialogTitle as="h2" className="m-0 truncate text-sm font-semibold leading-snug text-ds-text-primary">
                打包给 AI
              </DialogTitle>
              <span className="truncate text-xs text-ds-text-muted">
                {scopeLabel || '已选书签'} · {validItemCount} 条有效网址
              </span>
            </div>
          </div>
          <CloseButton label="关闭 AI 资料打包" size="icon-sm" variant="ghost" iconSize={15} onClick={() => onOpenChange(false)} />
        </DialogHeader>
        <AiContextPackDialogContent
          open={open}
          scopeLabel={scopeLabel}
          bookmarks={bookmarks}
          portalContainer={portalContainer}
        />
      </DialogPanel>
    </DialogOverlay>
  )
}
