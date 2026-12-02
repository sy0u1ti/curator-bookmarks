import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { withSuppressedAutoBookmarkMutations } from '../../shared/auto-mutation-suppression.js'
import { createAutoBackupBeforeDangerousOperation } from '../../shared/backup.js'
import { getBookmarkById, getBookmarkTree, updateBookmark } from '../../shared/bookmarks-api.js'
import {
  parseCustomSuffixLines,
  scanBookmarksForNoisyTitles,
  type TitleCleanOptions,
  type TitleCleanRuleTag,
  type TitleCleanerItem
} from '../../shared/title-cleaner.js'
import { Badge, type BadgeTone } from '../../ui/base/Badge'
import { Button } from '../../ui/base/Button'
import { CheckboxControl } from '../../ui/base/Checkbox'
import { Input } from '../../ui/base/Input'
import { Select, type SelectOption } from '../../ui/base/Select'
import { StableLabel, StatusMessage } from '../../ui/base/StatusMessage'
import { Textarea } from '../../ui/base/Textarea'
import { Icon } from '../../ui/icons/Icon'
import { subscribeToBookmarkLibraryChanges } from '../sections/power-toolbox.js'
import {
  OPTION_LIST_HEADER_CLASS,
  OPTION_LIST_ROW_CLASS,
  OPTION_LIST_SECTION_CLASS,
  OPTION_RESULT_CHECKBOX_CLASS,
  OPTION_TOOL_PANEL_CLASS
} from './option-layout-classes.js'
import { OptionEmptyState } from './OptionEmptyState.js'
import { computeStringDiffSegments } from '../../shared/url-diff-segments.js'

export interface TitleCleanerPanelProps {
  active?: boolean
}

interface CleanedTitleUndoEntry {
  bookmarkId: string
  originalTitle: string
  cleanedTitle: string
}

type StatusTone = 'neutral' | 'success' | 'warning' | 'error'

const ALL_FOLDERS_VALUE = '__all__'
const DEFAULT_VISIBLE_LIMIT = 100
const CLEAN_BATCH_CHUNK_SIZE = 50

const FORM_PANEL_CLASS = `${OPTION_TOOL_PANEL_CLASS} mt-5 grid gap-4 p-5 max-[760px]:mt-4 max-[760px]:p-4`
const RULE_PILL_BAR_CLASS = 'flex flex-wrap items-center gap-2'
const RULE_PILL_BASE_CLASS = [
  'inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-ds-full border px-3 text-xs font-medium leading-none outline-none',
  'transition-[background-color,border-color,color] duration-ds-fast ease-ds-standard',
  'focus-visible:border-ds-focus focus-visible:shadow-ds-focus disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none'
].join(' ')
const RULE_PILL_ACTIVE_CLASS =
  'border-ds-accent-line bg-ds-accent-soft text-ds-accent-text hover:bg-ds-accent-soft'
const RULE_PILL_IDLE_CLASS =
  'border-ds-border bg-ds-surface-2 text-ds-text-secondary hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary'
const FILTER_GRID_CLASS =
  'grid grid-cols-[minmax(0,260px)_minmax(0,1fr)] gap-3 border-t border-ds-border-subtle pt-3.5 max-[760px]:grid-cols-1'
const FIELD_CLASS = 'grid gap-1.5'
const FIELD_LABEL_CLASS = 'text-xs font-medium leading-4 text-ds-text-secondary'
const ACTION_BAR_CLASS =
  'flex flex-wrap items-center justify-between gap-3 border-t border-ds-border-subtle pt-3.5'
const ACTION_GROUP_CLASS = 'flex min-w-0 flex-wrap items-center gap-2'
const STATUS_CLASS =
  'm-0 mt-3 text-xs leading-[1.5] text-ds-text-secondary tabular-nums [overflow-wrap:anywhere]'
const DIFF_BOX_CLASS =
  'mt-2 grid gap-1.5 rounded-ds-sm border border-ds-border-subtle bg-ds-page/60 px-3 py-2 text-xs'
const DIFF_ROW_CLASS = 'flex min-w-0 items-start gap-2'

const RESTING_STATUS_RESERVE = ['净化前会自动创建恢复点，支持一键撤销本次净化。'] as const

const RULE_TAG_META: Record<TitleCleanRuleTag, { label: string; tone: BadgeTone }> = {
  'unread-prefix': { label: '未读角标', tone: 'warning' },
  'site-suffix': { label: '网站后缀', tone: 'neutral' },
  'custom-suffix': { label: '自定义后缀', tone: 'neutral' },
  whitespace: { label: '空白字符', tone: 'neutral' }
}

export function TitleCleanerPanel({ active = true }: TitleCleanerPanelProps = {}) {
  const [bookmarkTree, setBookmarkTree] = useState<chrome.bookmarks.BookmarkTreeNode[]>([])
  const [stripUnreadPrefix, setStripUnreadPrefix] = useState(true)
  const [stripSiteSuffix, setStripSiteSuffix] = useState(true)
  const [normalizeWhitespace, setNormalizeWhitespace] = useState(true)
  const [customSuffixInput, setCustomSuffixInput] = useState('')
  const [customSuffixExpanded, setCustomSuffixExpanded] = useState(false)
  const [folderFilter, setFolderFilter] = useState(ALL_FOLDERS_VALUE)
  const [keywordFilter, setKeywordFilter] = useState('')
  const [excludedIds, setExcludedIds] = useState<Set<string>>(() => new Set())
  const [visibleLimit, setVisibleLimit] = useState(DEFAULT_VISIBLE_LIMIT)
  const [loading, setLoading] = useState(active)
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false)
  const [busyAction, setBusyAction] = useState<'idle' | 'cleaning' | 'undoing'>('idle')
  const [stoppingClean, setStoppingClean] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')
  const [statusTone, setStatusTone] = useState<StatusTone>('neutral')
  const [undoStack, setUndoStack] = useState<CleanedTitleUndoEntry[][]>([])

  const mountedRef = useRef(true)
  const mutatingRef = useRef(false)
  const stopRequestedRef = useRef(false)
  const loadVersionRef = useRef(0)
  const activeRef = useRef(active)
  const needsRefreshRef = useRef(true)

  const loadBookmarkTree = useCallback(async (options?: { preserveStatus?: boolean }) => {
    const currentVersion = ++loadVersionRef.current
    setLoading(true)
    try {
      const tree = await getBookmarkTree()
      if (!mountedRef.current || currentVersion !== loadVersionRef.current) {
        return
      }
      needsRefreshRef.current = false
      setBookmarkTree(Array.isArray(tree) ? tree : [])
      setHasLoadedOnce(true)
      if (!options?.preserveStatus) {
        setStatusMessage('')
        setStatusTone('neutral')
      }
    } catch (error) {
      if (!mountedRef.current || currentVersion !== loadVersionRef.current) {
        return
      }
      setHasLoadedOnce(true)
      setStatusMessage(error instanceof Error ? error.message : '读取书签树失败，请稍后重试。')
      setStatusTone('error')
    } finally {
      if (mountedRef.current && currentVersion === loadVersionRef.current) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    activeRef.current = active
    if (active && needsRefreshRef.current && !mutatingRef.current) {
      void loadBookmarkTree({ preserveStatus: true })
    }
  }, [active, loadBookmarkTree])

  useEffect(() => {
    mountedRef.current = true
    const unsubscribe = subscribeToBookmarkLibraryChanges(() => {
      if (!mountedRef.current || mutatingRef.current) {
        return
      }
      if (!activeRef.current) {
        needsRefreshRef.current = true
        return
      }
      void loadBookmarkTree({ preserveStatus: true })
    })
    return () => {
      mountedRef.current = false
      stopRequestedRef.current = true
      loadVersionRef.current += 1
      unsubscribe()
    }
  }, [loadBookmarkTree])

  const deferredCustomSuffixInput = useDeferredValue(customSuffixInput)
  const deferredKeywordFilter = useDeferredValue(keywordFilter)

  const customSuffixes = useMemo(
    () => parseCustomSuffixLines(deferredCustomSuffixInput),
    [deferredCustomSuffixInput]
  )

  const cleanOptions = useMemo<TitleCleanOptions>(
    () => ({
      stripUnreadPrefix,
      stripSiteSuffix,
      normalizeWhitespace,
      customSuffixes
    }),
    [customSuffixes, normalizeWhitespace, stripSiteSuffix, stripUnreadPrefix]
  )

  const scanResult = useMemo(
    () => scanBookmarksForNoisyTitles(bookmarkTree, cleanOptions),
    [bookmarkTree, cleanOptions]
  )

  const effectiveFolderFilter =
    folderFilter !== ALL_FOLDERS_VALUE && scanResult.folders.includes(folderFilter)
      ? folderFilter
      : ALL_FOLDERS_VALUE

  const folderCountMap = useMemo(() => {
    const counts = new Map<string, number>()
    for (const item of scanResult.items) {
      if (!item.folderPath) {
        continue
      }
      counts.set(item.folderPath, (counts.get(item.folderPath) ?? 0) + 1)
    }
    return counts
  }, [scanResult.items])

  const folderOptions = useMemo<SelectOption[]>(
    () => [
      {
        value: ALL_FOLDERS_VALUE,
        label: `全部目录 (${scanResult.items.length})`
      },
      ...scanResult.folders.map((folderPath) => ({
        value: folderPath,
        label: `${folderPath} (${folderCountMap.get(folderPath) ?? 0})`
      }))
    ],
    [folderCountMap, scanResult.folders, scanResult.items.length]
  )

  const normalizedKeyword = deferredKeywordFilter.trim().toLowerCase()

  const filteredItems = useMemo<TitleCleanerItem[]>(() => {
    return scanResult.items.filter((item) => {
      if (effectiveFolderFilter !== ALL_FOLDERS_VALUE && item.folderPath !== effectiveFolderFilter) {
        return false
      }
      if (!normalizedKeyword) {
        return true
      }
      return (
        item.originalTitle.toLowerCase().includes(normalizedKeyword) ||
        item.cleanedTitle.toLowerCase().includes(normalizedKeyword) ||
        item.folderPath.toLowerCase().includes(normalizedKeyword) ||
        item.url.toLowerCase().includes(normalizedKeyword)
      )
    })
  }, [effectiveFolderFilter, normalizedKeyword, scanResult.items])

  useEffect(() => {
    setVisibleLimit(DEFAULT_VISIBLE_LIMIT)
  }, [
    effectiveFolderFilter,
    deferredKeywordFilter,
    stripUnreadPrefix,
    stripSiteSuffix,
    normalizeWhitespace,
    deferredCustomSuffixInput
  ])

  const visibleItems = useMemo(
    () => filteredItems.slice(0, visibleLimit),
    [filteredItems, visibleLimit]
  )

  const selectedItems = useMemo(
    () => filteredItems.filter((item) => !excludedIds.has(item.bookmarkId)),
    [excludedIds, filteredItems]
  )

  const isBusy = loading || busyAction !== 'idle'
  const hasAnyRuleEnabled =
    stripUnreadPrefix || stripSiteSuffix || normalizeWhitespace || customSuffixes.length > 0
  const allFilteredSelected =
    filteredItems.length > 0 && selectedItems.length === filteredItems.length
  const latestUndoBatch = undoStack.length > 0 ? undoStack[undoStack.length - 1] : null

  const handleToggleItem = (bookmarkId: string, checked: boolean) => {
    setExcludedIds((previous) => {
      const next = new Set(previous)
      if (checked) {
        next.delete(bookmarkId)
      } else {
        next.add(bookmarkId)
      }
      return next
    })
  }

  const handleSelectAllFiltered = () => {
    setExcludedIds((previous) => {
      if (previous.size === 0) {
        return previous
      }
      const next = new Set(previous)
      for (const item of filteredItems) {
        next.delete(item.bookmarkId)
      }
      return next
    })
  }

  const handleClearFilteredSelection = () => {
    setExcludedIds((previous) => {
      const next = new Set(previous)
      for (const item of filteredItems) {
        next.add(item.bookmarkId)
      }
      return next
    })
  }

  const handleRescan = async () => {
    if (mutatingRef.current || isBusy) {
      return
    }
    await loadBookmarkTree({ preserveStatus: false })
  }

  const handleStopClean = () => {
    if (busyAction !== 'cleaning' || stopRequestedRef.current) {
      return
    }
    stopRequestedRef.current = true
    setStoppingClean(true)
    setStatusMessage('正在停止当前批量净化…')
    setStatusTone('neutral')
  }

  const handleCleanSelected = async () => {
    if (mutatingRef.current || isBusy || selectedItems.length === 0) {
      return
    }

    const targets = selectedItems.slice()
    const totalCount = targets.length
    stopRequestedRef.current = false
    setStoppingClean(false)
    mutatingRef.current = true
    setBusyAction('cleaning')
    setStatusMessage(`正在创建自动备份并准备净化 ${totalCount.toLocaleString()} 条书签标题…`)
    setStatusTone('neutral')

    const updatedEntries: CleanedTitleUndoEntry[] = []
    let staleCount = 0
    let failedCount = 0
    let processedCount = 0
    let stoppedEarly = false

    try {
      await createAutoBackupBeforeDangerousOperation({
        kind: 'redirect-url-update',
        source: 'options',
        reason: `书签标题噪音净化：批量净化 ${totalCount} 条标题`,
        targetBookmarkIds: targets.map((item) => item.bookmarkId),
        estimatedChangeCount: totalCount
      })

      if (stopRequestedRef.current || !mountedRef.current) {
        stoppedEarly = true
      } else {
        setStatusMessage(`正在净化 0 / ${totalCount.toLocaleString()}…`)

        await withSuppressedAutoBookmarkMutations(
          async () => {
            for (
              let chunkStart = 0;
              chunkStart < totalCount;
              chunkStart += CLEAN_BATCH_CHUNK_SIZE
            ) {
              if (stopRequestedRef.current || !mountedRef.current) {
                stoppedEarly = true
                break
              }
              const chunk = targets.slice(chunkStart, chunkStart + CLEAN_BATCH_CHUNK_SIZE)
              for (const target of chunk) {
                if (stopRequestedRef.current || !mountedRef.current) {
                  stoppedEarly = true
                  break
                }
                let stage = 'title-cleaner:read-before-clean'
                try {
                  const liveBookmark = await getBookmarkById(target.bookmarkId)
                  if (stopRequestedRef.current || !mountedRef.current) {
                    stoppedEarly = true
                    break
                  }
                  if (!liveBookmark?.url || liveBookmark.title !== target.originalTitle) {
                    staleCount += 1
                  } else {
                    stage = 'title-cleaner:write-clean'
                    await updateBookmark(target.bookmarkId, { title: target.cleanedTitle })
                    updatedEntries.push({
                      bookmarkId: target.bookmarkId,
                      originalTitle: target.originalTitle,
                      cleanedTitle: target.cleanedTitle
                    })
                  }
                } catch (error) {
                  failedCount += 1
                  console.warn('[Curator] 标题净化失败', {
                    stage, bookmarkId: target.bookmarkId, reason: error instanceof Error ? error.name : 'unknown'
                  })
                }
                processedCount += 1
              }
              if (mountedRef.current && !stoppedEarly) {
                setStatusMessage(
                  `正在净化 ${processedCount.toLocaleString()} / ${totalCount.toLocaleString()}…`
                )
              }
              if (!stoppedEarly && chunkStart + CLEAN_BATCH_CHUNK_SIZE < totalCount) {
                await new Promise((resolve) => window.setTimeout(resolve, 0))
              }
            }
          },
          { reason: 'bookmark-title-cleaner' }
        )
      }

      if (!mountedRef.current) {
        return
      }

      if (updatedEntries.length > 0) {
        setUndoStack((previous) => [...previous, updatedEntries])
        const updatedIdSet = new Set(updatedEntries.map((entry) => entry.bookmarkId))
        setExcludedIds((previous) => {
          const next = new Set(previous)
          for (const updatedId of updatedIdSet) {
            next.delete(updatedId)
          }
          return next
        })
      }

      if (stoppedEarly) {
        const parts: string[] = [
          `已停止净化（已处理 ${processedCount.toLocaleString()} / ${totalCount.toLocaleString()}）`,
          `已净化 ${updatedEntries.length} 条书签标题`
        ]
        if (staleCount > 0) {
          parts.push(`跳过 ${staleCount} 条已变更`)
        }
        if (failedCount > 0) {
          parts.push(`${failedCount} 条失败`)
        }
        if (updatedEntries.length > 0) {
          parts.push('已保留撤销快照')
        }
        setStatusMessage(`${parts.join('，')}。`)
        setStatusTone(updatedEntries.length > 0 || failedCount > 0 ? 'warning' : 'neutral')
      } else if (staleCount > 0 || failedCount > 0) {
        const parts: string[] = [`已净化 ${updatedEntries.length} 条书签标题`]
        if (staleCount > 0) {
          parts.push(`已跳过 ${staleCount} 条已变更或已删除的书签`)
        }
        if (failedCount > 0) {
          parts.push(`另有 ${failedCount} 条更新失败`)
        }
        setStatusMessage(`${parts.join('，')}。`)
        setStatusTone(updatedEntries.length > 0 || failedCount === 0 ? 'warning' : 'error')
      } else {
        setStatusMessage(`已成功净化 ${updatedEntries.length} 条书签标题，支持一键撤销。`)
        setStatusTone('success')
      }
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(error instanceof Error ? error.message : '批量净化书签标题失败，请稍后重试。')
      setStatusTone('error')
    } finally {
      stopRequestedRef.current = false
      mutatingRef.current = false
      if (mountedRef.current) {
        setStoppingClean(false)
        setBusyAction('idle')
        await loadBookmarkTree({ preserveStatus: true })
      }
    }
  }

  const handleUndoLastClean = async () => {
    if (mutatingRef.current || isBusy || !latestUndoBatch || latestUndoBatch.length === 0) {
      return
    }

    const batchToUndo = latestUndoBatch.slice()
    mutatingRef.current = true
    setBusyAction('undoing')
    setStatusMessage(`正在恢复上次净化的 ${batchToUndo.length} 条书签原标题…`)
    setStatusTone('neutral')

    try {
      let restoredCount = 0
      let staleCount = 0
      const failedEntries: CleanedTitleUndoEntry[] = []

      await withSuppressedAutoBookmarkMutations(
        async () => {
          for (const entry of batchToUndo) {
            let stage = 'title-cleaner:read-before-undo'
            try {
              const liveBookmark = await getBookmarkById(entry.bookmarkId)
              if (!liveBookmark?.url || liveBookmark.title !== entry.cleanedTitle) {
                staleCount += 1
                continue
              }
              stage = 'title-cleaner:write-undo'
              await updateBookmark(entry.bookmarkId, { title: entry.originalTitle })
              restoredCount += 1
            } catch (error) {
              failedEntries.push(entry)
              console.warn('[Curator] 标题净化撤销失败', {
                stage, bookmarkId: entry.bookmarkId, reason: error instanceof Error ? error.name : 'unknown'
              })
            }
          }
        },
        { reason: 'bookmark-title-cleaner-undo' }
      )

      if (!mountedRef.current) {
        return
      }

      setUndoStack((previous) => {
        const remainingStack = previous.slice(0, -1)
        return failedEntries.length > 0 ? [...remainingStack, failedEntries] : remainingStack
      })

      if (staleCount > 0 || failedEntries.length > 0) {
        const parts: string[] = [`已恢复 ${restoredCount} 条原标题`]
        if (staleCount > 0) {
          parts.push(`已跳过 ${staleCount} 条已变更或已删除的书签`)
        }
        if (failedEntries.length > 0) {
          parts.push(`另有 ${failedEntries.length} 条恢复失败，可再次点击撤销重试`)
        }
        setStatusMessage(`${parts.join('，')}。`)
        setStatusTone('warning')
      } else {
        setStatusMessage(`已撤销本次净化，恢复 ${restoredCount} 条书签原标题。`)
        setStatusTone('success')
      }
    } catch (error) {
      if (!mountedRef.current) {
        return
      }
      setStatusMessage(error instanceof Error ? error.message : '撤销本次净化失败，请稍后重试。')
      setStatusTone('error')
    } finally {
      mutatingRef.current = false
      if (mountedRef.current) {
        setBusyAction('idle')
        await loadBookmarkTree({ preserveStatus: true })
      }
    }
  }

  const visibleStatusText = statusMessage || RESTING_STATUS_RESERVE[0]
  const hasActiveFilters = effectiveFolderFilter !== ALL_FOLDERS_VALUE || Boolean(normalizedKeyword)

  return (
    <div>
      <section className={FORM_PANEL_CLASS} aria-label="书签标题净化规则与筛选">
        <div className={FIELD_CLASS}>
          <span className={FIELD_LABEL_CLASS}>净化规则</span>
          <div className={RULE_PILL_BAR_CLASS} role="group" aria-label="标题净化规则开关">
            <button
              type="button"
              aria-pressed={stripUnreadPrefix}
              disabled={isBusy}
              className={`${RULE_PILL_BASE_CLASS} ${
                stripUnreadPrefix ? RULE_PILL_ACTIVE_CLASS : RULE_PILL_IDLE_CLASS
              }`}
              onClick={() => setStripUnreadPrefix((current) => !current)}
            >
              {stripUnreadPrefix ? <Icon name="Check" size={12} aria-hidden="true" /> : null}
              <span>未读角标</span>
              {scanResult.ruleCounts['unread-prefix'] > 0 ? (
                <span className="tabular-nums opacity-80">
                  {scanResult.ruleCounts['unread-prefix']}
                </span>
              ) : null}
            </button>

            <button
              type="button"
              aria-pressed={stripSiteSuffix}
              disabled={isBusy}
              className={`${RULE_PILL_BASE_CLASS} ${
                stripSiteSuffix ? RULE_PILL_ACTIVE_CLASS : RULE_PILL_IDLE_CLASS
              }`}
              onClick={() => setStripSiteSuffix((current) => !current)}
            >
              {stripSiteSuffix ? <Icon name="Check" size={12} aria-hidden="true" /> : null}
              <span>网站冗余后缀</span>
              {scanResult.ruleCounts['site-suffix'] > 0 ? (
                <span className="tabular-nums opacity-80">
                  {scanResult.ruleCounts['site-suffix']}
                </span>
              ) : null}
            </button>

            <button
              type="button"
              aria-pressed={normalizeWhitespace}
              disabled={isBusy}
              className={`${RULE_PILL_BASE_CLASS} ${
                normalizeWhitespace ? RULE_PILL_ACTIVE_CLASS : RULE_PILL_IDLE_CLASS
              }`}
              onClick={() => setNormalizeWhitespace((current) => !current)}
            >
              {normalizeWhitespace ? <Icon name="Check" size={12} aria-hidden="true" /> : null}
              <span>空白与隐形字符</span>
              {scanResult.ruleCounts.whitespace > 0 ? (
                <span className="tabular-nums opacity-80">
                  {scanResult.ruleCounts.whitespace}
                </span>
              ) : null}
            </button>

            <button
              type="button"
              aria-expanded={customSuffixExpanded}
              aria-controls="title-cleaner-custom-suffix-field"
              disabled={isBusy}
              className={`${RULE_PILL_BASE_CLASS} ${
                customSuffixExpanded || customSuffixes.length > 0
                  ? RULE_PILL_ACTIVE_CLASS
                  : RULE_PILL_IDLE_CLASS
              }`}
              onClick={() => setCustomSuffixExpanded((current) => !current)}
            >
              <Icon name="Plus" size={12} aria-hidden="true" />
              <span>
                {customSuffixes.length > 0
                  ? `自定义后缀 (${customSuffixes.length})`
                  : '自定义后缀'}
              </span>
            </button>
          </div>
        </div>

        {customSuffixExpanded ? (
          <div id="title-cleaner-custom-suffix-field" className={FIELD_CLASS}>
            <label htmlFor="title-cleaner-custom-suffixes" className={FIELD_LABEL_CLASS}>
              自定义剥离后缀，逗号或换行分隔
            </label>
            <Textarea
              id="title-cleaner-custom-suffixes"
              rows={2}
              className="min-h-16 text-xs"
              value={customSuffixInput}
              disabled={isBusy}
              placeholder="例如：公司内网, Internal Wiki&#10;内部文档"
              onChange={(event) => setCustomSuffixInput(event.target.value)}
            />
          </div>
        ) : null}

        <div className={FILTER_GRID_CLASS}>
          <div className={FIELD_CLASS}>
            <label htmlFor="title-cleaner-folder-control" className={FIELD_LABEL_CLASS}>
              目录筛选
            </label>
            <Select
              id="title-cleaner-folder"
              ariaLabel="按目录筛选待净化标题"
              value={effectiveFolderFilter}
              disabled={isBusy || scanResult.folders.length === 0}
              searchable="auto"
              searchPlaceholder="搜索目录…"
              options={folderOptions}
              placeholder="全部目录"
              onValueChange={(nextValue) => setFolderFilter(nextValue ?? ALL_FOLDERS_VALUE)}
            />
          </div>

          <div className={FIELD_CLASS}>
            <label htmlFor="title-cleaner-keyword" className={FIELD_LABEL_CLASS}>
              关键词筛选
            </label>
            <div className="relative flex items-center">
              <Input
                id="title-cleaner-keyword"
                size="md"
                value={keywordFilter}
                disabled={isBusy}
                placeholder="搜索原标题、净化后标题、目录或网址"
                className={keywordFilter ? 'pr-8' : undefined}
                onChange={(event) => setKeywordFilter(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
                  if (keywordFilter) {
                    event.preventDefault()
                    setKeywordFilter('')
                  } else {
                    event.currentTarget.blur()
                  }
                }}
              />
              {keywordFilter ? (
                <Button
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                  aria-label="清空关键词筛选"
                  className="absolute right-1.5"
                  onClick={() => setKeywordFilter('')}
                >
                  <Icon name="X" size={12} aria-hidden="true" />
                </Button>
              ) : null}
            </div>
          </div>
        </div>

        <div className={ACTION_BAR_CLASS}>
          <div className={ACTION_GROUP_CLASS}>
            <Button
              size="sm"
              type="button"
              variant="primary"
              disabled={isBusy || selectedItems.length === 0}
              onClick={() => void handleCleanSelected()}
            >
              <Icon name="Sparkles" size={14} aria-hidden="true" />
              <span>
                {busyAction === 'cleaning'
                  ? '正在净化…'
                  : `批量净化选中标题 (${selectedItems.length})`}
              </span>
            </Button>

            {busyAction === 'cleaning' ? (
              <Button
                size="sm"
                type="button"
                variant="secondary"
                disabled={stoppingClean}
                onClick={handleStopClean}
              >
                <Icon name="X" size={14} aria-hidden="true" />
                <StableLabel reserve={['停止', '正在停止…']} text={stoppingClean ? '正在停止…' : '停止'} />
              </Button>
            ) : null}

            <Button
              size="sm"
              type="button"
              variant="secondary"
              disabled={isBusy}
              onClick={() => void handleRescan()}
            >
              <Icon
                name="RefreshCw"
                size={14}
                className={loading ? 'animate-spin motion-reduce:animate-none' : undefined}
                aria-hidden="true"
              />
              <span>{loading ? '扫描中…' : '重新扫描'}</span>
            </Button>

            {latestUndoBatch ? (
              <Button
                size="sm"
                type="button"
                variant="secondary"
                disabled={isBusy}
                onClick={() => void handleUndoLastClean()}
              >
                <Icon name="RotateCcw" size={14} aria-hidden="true" />
                <span>
                  {busyAction === 'undoing'
                    ? '正在撤销…'
                    : `撤销本次净化 (${latestUndoBatch.length})`}
                </span>
              </Button>
            ) : null}
          </div>

          <div className={ACTION_GROUP_CLASS}>
            <Badge tone="neutral" className="tabular-nums">
              已扫描 {scanResult.totalScanned} 条 · 发现 {scanResult.items.length} 条含噪音
            </Badge>
          </div>
        </div>
      </section>

      <StatusMessage
        className={STATUS_CLASS}
        reserve={RESTING_STATUS_RESERVE}
        tone={statusTone}
      >
        {visibleStatusText}
      </StatusMessage>

      {hasLoadedOnce ? (
        scanResult.items.length === 0 ? (
          <div className="mt-5 max-[760px]:mt-4">
            <OptionEmptyState
              title={hasAnyRuleEnabled ? '当前书签标题都很整洁' : '尚未启用任何标题净化规则'}
              description={
                hasAnyRuleEnabled
                  ? `已扫描 ${scanResult.totalScanned} 条书签，未发现符合当前规则的标题噪音。`
                  : '请至少开启一项内置规则，或添加自定义剥离后缀后查看预览。'
              }
            />
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="mt-5 max-[760px]:mt-4">
            <OptionEmptyState
              title="当前筛选条件下没有待净化标题"
              description="请调整目录或关键词筛选条件，或清空筛选查看全部可净化书签。"
              actions={
                hasActiveFilters
                  ? [
                      {
                        label: '清空筛选条件',
                        variant: 'secondary',
                        onClick: () => {
                          setFolderFilter(ALL_FOLDERS_VALUE)
                          setKeywordFilter('')
                        }
                      }
                    ]
                  : []
              }
            />
          </div>
        ) : (
          <section className={OPTION_LIST_SECTION_CLASS} aria-labelledby="title-cleaner-list-title">
            <div className={OPTION_LIST_HEADER_CLASS}>
              <div className="flex min-w-0 items-center gap-2.5">
                <Icon
                  name="ListChecks"
                  size={16}
                  className="shrink-0 text-ds-text-muted"
                  aria-hidden="true"
                />
                <div className="min-w-0">
                  <h2
                    id="title-cleaner-list-title"
                    className="m-0 text-sm font-semibold text-ds-text-primary"
                  >
                    标题净化预览
                  </h2>
                  <p className="m-0 mt-0.5 text-xs text-ds-text-muted">
                    仅修改书签标题，不改文件夹名称；净化后不足 2 字的标题会自动跳过保护。
                  </p>
                </div>
              </div>

              <div className={ACTION_GROUP_CLASS}>
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  disabled={isBusy || filteredItems.length === 0 || allFilteredSelected}
                  onClick={handleSelectAllFiltered}
                >
                  全选
                </Button>
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  disabled={isBusy || selectedItems.length === 0}
                  onClick={handleClearFilteredSelection}
                >
                  取消全选
                </Button>
                <Badge tone="neutral" className="tabular-nums">
                  {selectedItems.length} / {filteredItems.length}
                </Badge>
              </div>
            </div>

            <ul className="m-0 flex max-h-[420px] list-none flex-col divide-y divide-ds-border-subtle overflow-y-auto p-0">
              {visibleItems.map((item) => {
                const isSelected = !excludedIds.has(item.bookmarkId)
                const titleDiff = computeStringDiffSegments(item.originalTitle, item.cleanedTitle)
                return (
                  <li key={item.bookmarkId} className={OPTION_LIST_ROW_CLASS}>
                    <div className="flex min-w-0 items-start gap-3">
                      <CheckboxControl
                        className={`${OPTION_RESULT_CHECKBOX_CLASS} mt-0.5 shrink-0`}
                        checked={isSelected}
                        disabled={isBusy}
                        aria-label={`选择净化书签标题：${item.originalTitle}`}
                        onCheckedChange={(checked) =>
                          handleToggleItem(item.bookmarkId, Boolean(checked))
                        }
                      />

                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                          {item.folderPath ? (
                            <span className="inline-flex min-w-0 items-center gap-1 rounded-ds-xs border border-ds-border-subtle bg-ds-surface-2 px-2 py-0.5 text-xs text-ds-text-muted">
                              <Icon name="Folder" size={12} className="shrink-0" aria-hidden="true" />
                              <span className="truncate">{item.folderPath}</span>
                            </span>
                          ) : (
                            <span className="text-xs text-ds-text-muted">根目录</span>
                          )}

                          <div className="flex flex-wrap items-center gap-1.5">
                            {item.appliedRules.map((ruleTag) => {
                              const ruleMeta = RULE_TAG_META[ruleTag]
                              return (
                                <Badge
                                  key={`${item.bookmarkId}-${ruleTag}`}
                                  tone={ruleMeta.tone}
                                >
                                  {ruleMeta.label}
                                </Badge>
                              )
                            })}
                          </div>
                        </div>

                        <div className={DIFF_BOX_CLASS}>
                          <div className={DIFF_ROW_CLASS}>
                            <span className="w-11 shrink-0 font-medium text-ds-text-muted">
                              原标题
                            </span>
                            <span className="min-w-0 flex-1 break-words text-ds-text-muted">
                              {titleDiff.before.map((seg, idx) =>
                                seg.kind === 'removed' ? (
                                  <mark
                                    key={idx}
                                    data-diff-segment="removed"
                                    className="rounded-ds-xs bg-ds-danger-soft text-ds-danger-text line-through [box-decoration-break:clone]"
                                  >
                                    {seg.text}
                                  </mark>
                                ) : (
                                  <span key={idx} data-diff-segment="unchanged">{seg.text}</span>
                                )
                              )}
                            </span>
                          </div>
                          <div className={DIFF_ROW_CLASS}>
                            <span className="w-11 shrink-0 font-medium text-ds-text-secondary">
                              净化后
                            </span>
                            <span className="min-w-0 flex-1 break-words font-medium text-ds-text-secondary">
                              {titleDiff.after.map((seg, idx) =>
                                seg.kind === 'added' ? (
                                  <mark
                                    key={idx}
                                    data-diff-segment="added"
                                    className="rounded-ds-xs bg-ds-success-soft font-medium text-ds-success-text [box-decoration-break:clone]"
                                  >
                                    {seg.text}
                                  </mark>
                                ) : (
                                  <span key={idx} data-diff-segment="unchanged">{seg.text}</span>
                                )
                              )}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
            {filteredItems.length > visibleLimit ? (
              <div className="flex items-center justify-center border-t border-ds-border-subtle px-4 py-2.5">
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => setVisibleLimit((current) => current + DEFAULT_VISIBLE_LIMIT)}
                >
                  加载更多（剩余 {filteredItems.length - visibleLimit} 条）
                </Button>
              </div>
            ) : null}
          </section>
        )
      ) : null}
    </div>
  )
}
