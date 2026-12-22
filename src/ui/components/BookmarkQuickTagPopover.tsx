import { useScrollAreaRef } from '../base/scroll-area'
import { RollingNumber } from '../motion/RollingNumber'
import { Popover as BasePopover } from '@base-ui/react/popover'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type ComponentType,
  type KeyboardEvent
} from 'react'
import {
  BOOKMARK_TAG_TAGS_LIMIT,
  loadBookmarkTagIndex,
  normalizeBookmarkTags,
  saveManualBookmarkTags,
  type BookmarkTagIndex
} from '../../shared/bookmark-tags'
import {
  collectQuickTagOptions,
  resolveQuickTagCreateCandidate,
  toggleQuickTagValue
} from '../../shared/quick-tag-picker'
import { SkeletonList } from '../base/SkeletonList'
import { StatusMessage } from '../base/StatusMessage'
import { SurfaceMaterialProvider } from '../base/SurfaceMaterial'
import { cx } from '../base/utils'
import { Icon } from '../icons/Icon'
import { MenuHighlightTracker } from '../motion/MenuHighlightTracker'
import { MotionPanel } from '../motion/MotionPanel'
import { useListFlip } from '../motion/useListFlip'

export interface BookmarkQuickTagTarget {
  bookmarkId: string
  title: string
  url: string
  path?: string
  anchorElement: HTMLElement | null
  returnFocusElement?: HTMLElement | null
}

export interface BookmarkQuickTagPopoverProps {
  target: BookmarkQuickTagTarget | null
  surface: 'popup' | 'newtab'
  tagIndex?: BookmarkTagIndex | null
  portalContainer?: HTMLElement | null
  SurfaceComponent?: ComponentType<ComponentPropsWithRef<'div'>>
  onTagIndexChange?: (nextIndex: BookmarkTagIndex) => void
  onClose: (options?: { restoreFocus?: boolean }) => void
}

const POPUP_SURFACE_CLASS =
  'bookmark-quick-tag-popover ds-popover-surface grid w-[min(240px,calc(100vw_-_20px))] gap-2 rounded-ds-menu ds-inset-panel text-ds-text-primary outline-none'
const NEWTAB_SURFACE_CLASS =
  'bookmark-quick-tag-popover grid w-[min(240px,calc(100vw_-_24px))] gap-2 rounded-ds-menu border border-[var(--newtab-glass-stroke)] ds-inset-panel text-[var(--ui-text-primary)] shadow-ds-popover outline-none'
const HEADER_CLASS = 'flex min-w-0 items-center justify-between gap-1.5'
const HEADER_COPY_CLASS = 'flex min-w-0 flex-1 items-center gap-1.5'
const TITLE_CLASS = 'truncate text-xs font-semibold leading-tight text-current'
const COUNT_CLASS = 'min-w-[4.5ch] shrink-0 text-right font-mono text-[10px] leading-none tabular-nums text-ds-text-muted'
const CLOSE_BTN_CLASS =
  'inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-ds-sm border-0 bg-transparent p-0 text-ds-text-muted outline-none transition-colors duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus'
const INPUT_CLASS =
  'h-8 w-full min-w-0 rounded-ds-sm border border-ds-border-subtle bg-ds-app pr-2 pl-7 text-xs text-ds-text-primary placeholder:text-ds-text-muted outline-none transition-colors duration-ds-fast focus:border-ds-focus motion-reduce:transition-none'
const LIST_CLASS = 'relative curator-menu-has-highlight ds-scrollbar grid max-h-[clamp(54px,calc(var(--available-height,320px)_-_120px),178px)] gap-0.5 overflow-y-auto [scrollbar-gutter:stable]'
const OPTION_CLASS =
  'bookmark-quick-tag-option relative z-[1] flex h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-ds-sm border-0 bg-transparent px-1.5 text-left text-xs text-ds-text-primary outline-none transition-colors duration-ds-fast data-[checked=true]:bg-ds-hover data-[highlighted=true]:bg-ds-hover disabled:cursor-default disabled:opacity-50'
const CHECK_CLASS =
  'inline-flex size-3.5 shrink-0 items-center justify-center text-transparent transition-colors duration-ds-fast data-[checked=true]:text-ds-text-primary'

function BookmarkQuickTagBody({
  target,
  closing,
  surface,
  tagIndex: externalTagIndex,
  onTagIndexChange,
  onClose
}: {
  target: BookmarkQuickTagTarget
  closing: boolean
  surface: 'popup' | 'newtab'
  tagIndex?: BookmarkTagIndex | null
  onTagIndexChange?: (nextIndex: BookmarkTagIndex) => void
  onClose: (options?: { restoreFocus?: boolean }) => void
}) {
  const [localIndex, setLocalIndex] = useState<BookmarkTagIndex | null>(externalTagIndex ?? null)
  const [manualTags, setManualTags] = useState<string[]>(() =>
    normalizeBookmarkTags(externalTagIndex?.records?.[target.bookmarkId]?.manualTags, BOOKMARK_TAG_TAGS_LIMIT)
  )
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(!externalTagIndex)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const listScrollRef = useScrollAreaRef(listRef)
  const composingRef = useRef(false)
  const manualTagsRef = useRef<string[]>(manualTags)
  const lastSavedTagsRef = useRef<string[]>(manualTags)
  const activeBookmarkIdRef = useRef<string>(target.bookmarkId)
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve())
  const pendingWritesRef = useRef(0)
  const externalTagIndexRef = useRef(externalTagIndex)

  manualTagsRef.current = manualTags
  activeBookmarkIdRef.current = target.bookmarkId
  externalTagIndexRef.current = externalTagIndex

  useEffect(() => {
    setQuery('')
    setActiveIndex(0)
    setError('')
    const currentExternal = externalTagIndexRef.current
    const record = currentExternal?.records?.[target.bookmarkId]
    const initialTags = normalizeBookmarkTags(record?.manualTags, BOOKMARK_TAG_TAGS_LIMIT)
    setLocalIndex(currentExternal ?? null)
    setManualTags(initialTags)
    manualTagsRef.current = initialTags
    lastSavedTagsRef.current = initialTags

    if (currentExternal) {
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    void loadBookmarkTagIndex()
      .then((loaded) => {
        if (cancelled) return
        setLocalIndex(loaded)
        if (pendingWritesRef.current === 0) {
          const loadedTags = normalizeBookmarkTags(
            loaded.records?.[target.bookmarkId]?.manualTags,
            BOOKMARK_TAG_TAGS_LIMIT
          )
          setManualTags(loadedTags)
          manualTagsRef.current = loadedTags
          lastSavedTagsRef.current = loadedTags
        }
        setLoading(false)
      })
      .catch((reason) => {
        if (cancelled) return
        console.warn('[BookmarkQuickTagPopover] loadBookmarkTagIndex failed', reason)
        setError(reason instanceof Error ? reason.message : '标签库读取失败，请重试。')
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [target.bookmarkId])

  useEffect(() => {
    if (!externalTagIndex || pendingWritesRef.current > 0) return
    setLocalIndex(externalTagIndex)
    const synced = normalizeBookmarkTags(
      externalTagIndex.records?.[target.bookmarkId]?.manualTags,
      BOOKMARK_TAG_TAGS_LIMIT
    )
    setManualTags(synced)
    manualTagsRef.current = synced
    lastSavedTagsRef.current = synced
  }, [externalTagIndex, target.bookmarkId])

  const record = localIndex?.records?.[target.bookmarkId] ?? null
  const options = useMemo(
    () => collectQuickTagOptions(localIndex, record, manualTags, query, 40),
    [localIndex, record, manualTags, query]
  )
  const createCandidate = useMemo(
    () => resolveQuickTagCreateCandidate(query, options, manualTags),
    [query, options, manualTags]
  )
  const totalItems = options.length + (createCandidate ? 1 : 0)
  const listSignature = useMemo(
    () => [
      ...options.map((option) => option.tag),
      createCandidate ? '__create__' : ''
    ].filter(Boolean).join('|'),
    [options, createCandidate]
  )

  useListFlip(listRef, {
    idAttribute: 'data-quick-tag-flip-key',
    itemSelector: '[data-quick-tag-flip-key]',
    signature: listSignature,
    scope: query,
    disabled: closing || loading,
    duration: 200,
    keyboardDuration: 120,
    exitDuration: 0
  })

  useEffect(() => {
    setActiveIndex((prev) => {
      if (totalItems <= 0) return 0
      return Math.min(prev, totalItems - 1)
    })
  }, [totalItems])

  useEffect(() => {
    const activeNode = listRef.current?.querySelector<HTMLElement>('[data-highlighted="true"]')
    activeNode?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, query])

  const persistTags = useCallback(
    (nextTags: string[]) => {
      const bookmarkId = target.bookmarkId
      const payload = {
        bookmarkId,
        url: target.url,
        title: target.title,
        path: target.path || ''
      }
      setManualTags(nextTags)
      manualTagsRef.current = nextTags
      setError('')
      pendingWritesRef.current += 1
      writeQueueRef.current = writeQueueRef.current
        .catch(() => {})
        .then(async () => {
          try {
            const savedIndex = await saveManualBookmarkTags(payload, nextTags)
            onTagIndexChange?.(savedIndex)
            if (activeBookmarkIdRef.current === bookmarkId) {
              setLocalIndex(savedIndex)
              const persisted = normalizeBookmarkTags(
                savedIndex.records?.[bookmarkId]?.manualTags,
                BOOKMARK_TAG_TAGS_LIMIT
              )
              lastSavedTagsRef.current = persisted
              if (pendingWritesRef.current === 1) {
                setManualTags(persisted)
                manualTagsRef.current = persisted
              }
            }
          } catch (reason) {
            console.warn('[BookmarkQuickTagPopover] saveManualBookmarkTags failed', reason)
            if (activeBookmarkIdRef.current === bookmarkId) {
              setManualTags(lastSavedTagsRef.current)
              manualTagsRef.current = lastSavedTagsRef.current
              setError(reason instanceof Error ? reason.message : '标签保存失败，已回滚。')
            }
          } finally {
            pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1)
          }
        })
    },
    [onTagIndexChange, target.bookmarkId, target.path, target.title, target.url]
  )

  const handleToggleTag = useCallback(
    (tag: string) => {
      if (closing) return
      const result = toggleQuickTagValue(manualTagsRef.current, tag)
      if ('error' in result) {
        setError(result.error)
        return
      }
      persistTags(result.nextTags)
    },
    [closing, persistTags]
  )

  const handleCreateCandidate = useCallback(() => {
    if (closing || !createCandidate) return
    if (!createCandidate.canCreate) {
      setError(createCandidate.error)
      return
    }
    const result = toggleQuickTagValue(manualTagsRef.current, query)
    if ('error' in result) {
      setError(result.error)
      return
    }
    setQuery('')
    setActiveIndex(0)
    persistTags(result.nextTags)
    inputRef.current?.focus({ preventScroll: true })
  }, [closing, createCandidate, persistTags, query])

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (closing || composingRef.current || event.nativeEvent.isComposing) {
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      event.nativeEvent.stopPropagation()
      event.nativeEvent.stopImmediatePropagation()
      onClose({ restoreFocus: true })
      return
    }
    if (event.key === 'ArrowDown') {
      if (totalItems > 0) {
        event.preventDefault()
        setActiveIndex((prev) => (prev + 1) % totalItems)
      }
      return
    }
    if (event.key === 'ArrowUp') {
      if (totalItems > 0) {
        event.preventDefault()
        setActiveIndex((prev) => (prev - 1 + totalItems) % totalItems)
      }
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (activeIndex < options.length) {
        handleToggleTag(options[activeIndex].tag)
      } else if (createCandidate) {
        handleCreateCandidate()
      }
      return
    }
    if (event.key === ' ' && !query && activeIndex < options.length) {
      event.preventDefault()
      handleToggleTag(options[activeIndex].tag)
    }
  }

  const surfaceClass = surface === 'newtab' ? NEWTAB_SURFACE_CLASS : POPUP_SURFACE_CLASS
  const content = (
    <>
      <div className={HEADER_CLASS}>
        <div className={HEADER_COPY_CLASS}>
          <Icon name="Tag" size={12} className="shrink-0 text-ds-text-muted" aria-hidden="true" />
          <span className={TITLE_CLASS} title={target.title}>
            {target.title || '快速标签'}
          </span>
        </div>
        <span className={COUNT_CLASS} data-quick-tag-count="true">
          <RollingNumber text={manualTags.length} />/{BOOKMARK_TAG_TAGS_LIMIT}
        </span>
        <button
          type="button"
          className={CLOSE_BTN_CLASS}
          aria-label="关闭快速标签"
          onClick={() => onClose({ restoreFocus: true })}
        >
          <Icon name="X" size={13} aria-hidden="true" />
        </button>
      </div>

      <div className="relative flex min-w-0 items-center">
        <Icon name="Search" size={13} aria-hidden="true" className="pointer-events-none absolute left-2 text-ds-text-muted" />
        <input
          ref={inputRef}
          id="bookmark-quick-tag-input"
          type="text"
          value={query}
          maxLength={32}
          autoComplete="off"
          spellCheck={false}
          placeholder="搜索或新建标签"
          aria-label="搜索或新建标签"
          className={INPUT_CLASS}
          onChange={(event) => {
            setQuery(event.target.value)
            setActiveIndex(0)
            if (error) setError('')
          }}
          onCompositionStart={() => {
            composingRef.current = true
          }}
          onCompositionEnd={() => {
            composingRef.current = false
          }}
          onKeyDown={handleInputKeyDown}
        />
      </div>

      <div ref={listScrollRef} role="listbox" aria-label="书签标签列表" className={LIST_CLASS}>
        <MenuHighlightTracker
          containerRef={listRef}
          selector='[data-highlighted="true"]'
          syncKey={`${closing ? 0 : 1}:${target.bookmarkId}:${query}:${activeIndex}:${totalItems}`}
        />
        {loading && !options.length ? (
          <SkeletonList variant="tags" rows={3} label="加载标签…" className="px-1 py-0.5" />
        ) : null}
        {options.map((option, idx) => {
          const highlighted = idx === activeIndex
          return (
            <button
              key={option.tag}
              type="button"
              role="option"
              aria-selected={option.checked}
              data-quick-tag-option={option.tag}
              data-quick-tag-flip-key={option.tag}
              data-checked={option.checked ? 'true' : undefined}
              data-highlighted={highlighted ? 'true' : undefined}
              className={OPTION_CLASS}
              onMouseEnter={() => { if (!closing) setActiveIndex(idx) }}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => handleToggleTag(option.tag)}
            >
              <span className={CHECK_CLASS} data-checked={option.checked ? 'true' : undefined} aria-hidden="true">
                <Icon name="Check" size={13} aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1 truncate">#{option.tag}</span>
              {option.aiSuggested ? (
                <span className="shrink-0 rounded-ds-xs border border-ds-border-subtle px-1 font-mono text-[9px] leading-tight text-ds-text-muted">
                  AI
                </span>
              ) : null}
              {option.count > 1 ? (
                <span className="shrink-0 font-mono text-[10px] tabular-nums text-ds-text-muted">
                  {option.count}
                </span>
              ) : null}
            </button>
          )
        })}

        {createCandidate ? (
          <button
            type="button"
            role="option"
            aria-selected={false}
            disabled={!createCandidate.canCreate}
            data-quick-tag-create="true"
            data-quick-tag-flip-key="__create__"
            data-highlighted={activeIndex === options.length ? 'true' : undefined}
            className={cx(OPTION_CLASS, createCandidate.canCreate && 'text-ds-accent-text')}
            onMouseEnter={() => { if (!closing) setActiveIndex(options.length) }}
            onMouseDown={(event) => event.preventDefault()}
            onClick={handleCreateCandidate}
          >
            <Icon name="Plus" size={12} className="shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">新建「{createCandidate.tag}」</span>
          </button>
        ) : null}

        {!loading && !options.length && !createCandidate ? (
          <div className="px-2 py-2 text-center text-[11px] text-ds-text-muted">输入名称回车新建标签</div>
        ) : null}
      </div>

      <div className="border-t border-ds-border-subtle px-1 pt-1.5">
        <StatusMessage
          lines={1}
          tone={error || (createCandidate && !createCandidate.canCreate) ? 'error' : 'neutral'}
          className="text-[11px] leading-4 text-ds-text-muted"
        >
          {error || (createCandidate && !createCandidate.canCreate ? createCandidate.error : '回车切换或新建标签')}
        </StatusMessage>
      </div>
    </>
  )

  return (
    <BasePopover.Popup
      id="bookmark-quick-tag-popover"
      role="dialog"
      aria-label={`快速标签：${target.title || '书签'}`}
      data-overlay-surface="quick-tag"
      data-filtering={query ? 'true' : undefined}
      inert={closing || undefined}
      initialFocus={inputRef}
      finalFocus={false}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          event.nativeEvent.stopPropagation()
          event.nativeEvent.stopImmediatePropagation()
          onClose({ restoreFocus: true })
        }
      }}
      render={<MotionPanel variant="popover" className={surfaceClass} />}
    >
      {content}
    </BasePopover.Popup>
  )
}

export function BookmarkQuickTagPopover({
  target,
  surface,
  tagIndex,
  portalContainer,
  SurfaceComponent,
  onTagIndexChange,
  onClose
}: BookmarkQuickTagPopoverProps) {
  const validTarget = target && target.anchorElement && target.anchorElement.isConnected ? target : null
  const validTargetRef = useRef<BookmarkQuickTagTarget | null>(validTarget)
  validTargetRef.current = validTarget

  const [retainedTarget, setRetainedTarget] = useState<BookmarkQuickTagTarget | null>(validTarget)
  const lastAnchorRectRef = useRef<DOMRect | null>(null)
  const fallbackAnchorRef = useRef<{ getBoundingClientRect: () => DOMRect } | null>(null)

  if (validTarget && validTarget !== retainedTarget) {
    setRetainedTarget(validTarget)
  }

  const isOpen = Boolean(validTarget)
  const activeTarget = validTarget ?? retainedTarget

  useLayoutEffect(() => {
    if (validTarget?.anchorElement?.isConnected) {
      lastAnchorRectRef.current = validTarget.anchorElement.getBoundingClientRect()
    }
  }, [validTarget])

  const positionerAnchor = activeTarget?.anchorElement?.isConnected
    ? activeTarget.anchorElement
    : lastAnchorRectRef.current
      ? (fallbackAnchorRef.current ??= {
          getBoundingClientRect: () => lastAnchorRectRef.current ?? new DOMRect(0, 0, 0, 0)
        })
      : undefined

  const popupElement = activeTarget ? (
    <BookmarkQuickTagBody
      target={activeTarget}
      closing={!isOpen}
      surface={surface}
      tagIndex={tagIndex}
      onTagIndexChange={onTagIndexChange}
      onClose={onClose}
    />
  ) : null

  return (
    <BasePopover.Root
      open={isOpen}
      onOpenChange={(nextOpen, details) => {
        if (!nextOpen) {
          const restoreFocus = details?.reason !== 'outside-press'
          onClose({ restoreFocus })
        }
      }}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen && !validTargetRef.current) {
          setRetainedTarget(null)
        }
      }}
    >
      <BasePopover.Portal container={portalContainer ?? undefined}>
        <BasePopover.Positioner
          anchor={positionerAnchor}
          side="bottom"
          align="start"
          sideOffset={8}
          collisionPadding={surface === 'popup' ? 12 : 16}
          className="z-[10060] outline-none"
        >
          {SurfaceComponent && popupElement ? (
            <SurfaceMaterialProvider component={SurfaceComponent}>{popupElement}</SurfaceMaterialProvider>
          ) : (
            popupElement
          )}
        </BasePopover.Positioner>
      </BasePopover.Portal>
    </BasePopover.Root>
  )
}
