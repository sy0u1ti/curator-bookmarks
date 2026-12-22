import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { shouldSkipMotion } from '../../shared/motion'
import { Button } from '../../ui/base/Button'
import { StableLabel } from '../../ui/base/StatusMessage'
import { Tooltip } from '../../ui/base/Tooltip'
import { Icon } from '../../ui/icons/Icon'
import { preloadPopupAiContextPack } from '../popup-ai-context-preload'
import { RollingNumber } from '../../ui/motion/RollingNumber'
import { isKeyboardMotionInput, readBoxRect, waitForElementAnimations } from '../../ui/motion/continuity'
import { flyIcon } from '../../ui/motion/icon-flight'
import type { PopupContentMainRowViewModel, PopupSelectionViewModel } from './PopupViewModels'

export interface PopupSelectionDockHandlers {
  onBatchAddReadLaterSelected?: () => void
  onBatchAiContextSelected?: () => void
  onBatchCopyMarkdownSelected?: () => void
  onBatchDeleteSelected?: () => void
  onBatchMoveSelected?: (returnFocusElement?: HTMLElement | null) => void
  onBatchOpenGroupSelected?: () => void
  onBatchTagSelected?: (returnFocusElement?: HTMLElement | null) => void
  onSelectionModeChange?: (active: boolean) => void
  onToggleSelectAll?: () => void
}

const exitIconActionClass = [
  'inline-flex h-[var(--ds-control-icon-sm)] min-h-[var(--ds-control-icon-sm)] w-[var(--ds-control-icon-sm)] min-w-[var(--ds-control-icon-sm)]',
  'flex-none cursor-pointer items-center justify-center rounded-ds-sm border-0 bg-transparent p-0 text-ds-text-secondary outline-none',
  'transition-[background-color,color,scale] duration-ds-fast ease-ds-standard',
  'hover:bg-ds-active hover:text-ds-text-primary active:scale-ds-press',
  'focus-visible:bg-ds-active focus-visible:text-ds-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1',
  'disabled:cursor-default disabled:opacity-45'
].join(' ')

interface SelectionList {
  listRef: RefObject<HTMLElement | null>
  visibleRows: readonly PopupContentMainRowViewModel[]
}

function SelectionStack({ count, listRef, visibleRows }: SelectionList & { count: number }) {
  const cardRef = useRef<HTMLSpanElement>(null)
  const previous = useRef({ count, visibleRows })
  const flights = useRef(new Set<Animation>())
  const landing = useRef<Animation | null>(null)

  useLayoutEffect(() => () => {
    for (const animation of flights.current) animation.cancel()
    landing.current?.cancel()
  }, [])

  useLayoutEffect(() => {
    const before = previous.current
    previous.current = { count, visibleRows }
    if (before.count === count || shouldSkipMotion()) return
    const card = cardRef.current
    const list = listRef.current
    if (!card || !list) return

    const adding = count > before.count
    const target = readBoxRect(card)
    const bounds = readBoxRect(list)
    if (!target || !bounds || target.width === 0) return
    // A scroll can replace the entire virtual window without changing the
    // count. Only visit the DOM for rows that actually changed selection.
    const origins = []
    for (const [index, row] of visibleRows.entries()) {
      const prior = before.visibleRows[index]
      if (prior?.bookmarkId !== row.bookmarkId || Boolean(row.selected) !== adding || Boolean(prior.selected) === adding) continue
      const checkbox = list.querySelector(`[data-popup-row-key="${CSS.escape(row.bookmarkId)}"] .popup-row-checkbox`)
      const rect = readBoxRect(checkbox)
      if (!rect || rect.top < bounds.top) continue
      if (rect.top >= target.top || rect.top > bounds.top + bounds.height) break
      origins.push(rect)
      if (origins.length === 3) break
    }
    const land = () => {
      landing.current?.cancel()
      landing.current = card.animate([
        { transform: 'translateY(-2px)' },
        { transform: 'none' }
      ], { duration: 155, easing: 'ease-out' })
    }
    if (!adding) land()
    origins.forEach((origin, index) => {
      // Keep swipe selection bounded even when the pointer crosses many rows.
      for (const flight of flights.current) {
        if (flights.current.size < 4) break
        flight.cancel()
        flights.current.delete(flight)
      }
      const flight = flyIcon(card, adding ? origin : target, adding ? target : origin, {
        duration: adding ? 300 : 240,
        delay: index * 36,
        tilt: adding ? 8 : -8,
        onLand: adding && index === origins.length - 1 ? land : undefined
      })
      if (!flight) return
      flights.current.add(flight)
      const forget = () => flights.current.delete(flight)
      flight.addEventListener('finish', forget, { once: true })
      flight.addEventListener('cancel', forget, { once: true })
    })
  }, [count, listRef, visibleRows])

  return (
    <span className="popup-selection-stack" aria-hidden="true" data-layers={Math.min(count, 3)}>
      <span className="popup-selection-card" ref={cardRef}>
        <Icon name="Bookmark" size={13} strokeWidth={2} />
      </span>
    </span>
  )
}

export function PopupSelectionDock({
  handlers,
  listRef,
  open = true,
  selection,
  visibleRows
}: SelectionList & {
  handlers?: PopupSelectionDockHandlers
  open?: boolean
  selection: PopupSelectionViewModel | null | undefined
}) {
  const dockRef = useRef<HTMLDivElement | null>(null)
  const [rendered, setRendered] = useState<{
    phase: 'open' | 'closing'
    selection: PopupSelectionViewModel
  } | null>(() => (open && selection ? { phase: 'open', selection } : null))

  useLayoutEffect(() => {
    if (open && selection) {
      setRendered({ phase: 'open', selection })
      return
    }
    setRendered((current) => {
      if (!current) return null
      if (isKeyboardMotionInput()) return null
      if (current.phase === 'closing') return current
      return { ...current, phase: 'closing' }
    })
  }, [open, selection])

  useEffect(() => {
    if (!rendered || rendered.phase !== 'closing') return
    return waitForElementAnimations(dockRef.current, () => {
      setRendered((current) => (current?.phase === 'closing' ? null : current))
    })
  }, [rendered?.phase])

  if (!rendered) {
    return null
  }

  const activeSelection = open && selection ? selection : rendered.selection
  const closing = rendered.phase === 'closing'
  const hasSelected = activeSelection.selectedCount > 0

  return (
    <div
      ref={dockRef}
      id="popup-selection-dock"
      className="popup-selection-dock"
      data-dock-phase={rendered.phase}
      role="region"
      aria-label="书签批量操作"
      inert={closing || undefined}
      aria-hidden={closing || undefined}
    >
      <SelectionStack count={activeSelection.selectedCount} listRef={listRef} visibleRows={visibleRows} />
      <span className="popup-selection-dock-count tabular-nums" aria-live="polite">
        {hasSelected ? (
          <>
            <span className="@max-[460px]/selection:hidden">已选 </span>
            <RollingNumber className="popup-selection-total" text={activeSelection.selectedCount} />
            <span className="@max-[460px]/selection:hidden"> 项</span>
          </>
        ) : (
          <>
            <span className="@max-[460px]/selection:hidden">点选或拖滑选择</span>
            <span className="hidden min-w-[2ch] text-center tabular-nums @max-[460px]/selection:inline-block">0</span>
          </>
        )}
      </span>
      <div className="flex flex-none items-center gap-1.5 @max-[540px]/selection:gap-1 @max-[350px]/selection:gap-0.5">
        <Tooltip content={activeSelection.allSelected ? '取消全选' : '全选当前列表'} side="top">
          <Button
            id="popup-selection-toggle-all"
            className="popup-selection-dock-btn popup-selection-dock-secondary"
            type="button"
            aria-label={activeSelection.allSelected ? '取消全选' : '全选当前列表'}
            disabled={activeSelection.busy || activeSelection.totalCount === 0}
            onClick={() => handlers?.onToggleSelectAll?.()}
            unstyled
          >
            <StableLabel text={activeSelection.allSelected ? '取消' : '全选'} reserve={['取消', '全选']} />
          </Button>
        </Tooltip>
        <Tooltip content="在标签页组中打开已选书签 (G)" side="top">
          <Button
            id="popup-selection-open-group"
            className="popup-selection-dock-btn popup-selection-dock-secondary"
            type="button"
            aria-label="在标签页组中打开已选书签"
            disabled={activeSelection.busy || !hasSelected}
            onClick={() => handlers?.onBatchOpenGroupSelected?.()}
            unstyled
          >
            <Icon name="Layers" size={13} aria-hidden="true" />
            <span className="@max-[720px]/selection:hidden">成组打开</span>
          </Button>
        </Tooltip>
        <Tooltip content="批量加入稍后阅读" side="top">
          <Button
            id="popup-selection-read-later"
            className="popup-selection-dock-btn popup-selection-dock-secondary"
            type="button"
            aria-label="批量加入稍后阅读"
            disabled={activeSelection.busy || !hasSelected}
            onClick={() => handlers?.onBatchAddReadLaterSelected?.()}
            unstyled
          >
            <Icon name="Clock" size={13} aria-hidden="true" />
            <span className="@max-[720px]/selection:hidden">稍后读</span>
          </Button>
        </Tooltip>
        <Tooltip content="打包已选书签给 AI（含摘要、划线与正文快照）" side="top">
          <Button
            id="popup-selection-ai-context"
            className="popup-selection-dock-btn popup-selection-dock-secondary"
            type="button"
            aria-label="打包已选书签给 AI"
            disabled={activeSelection.busy || !hasSelected}
            onPointerEnter={preloadPopupAiContextPack}
            onFocus={preloadPopupAiContextPack}
            onClick={() => handlers?.onBatchAiContextSelected?.()}
            unstyled
          >
            <Icon name="Package" size={13} aria-hidden="true" />
            <span className="@max-[720px]/selection:hidden">给 AI</span>
          </Button>
        </Tooltip>
        <Tooltip content="复制已选书签为 Markdown" side="top">
          <Button
            id="popup-selection-copy-markdown"
            className="popup-selection-dock-btn popup-selection-dock-secondary"
            type="button"
            aria-label="复制已选书签为 Markdown"
            disabled={activeSelection.busy || !hasSelected}
            onClick={() => handlers?.onBatchCopyMarkdownSelected?.()}
            unstyled
          >
            <Icon name="FileText" size={13} aria-hidden="true" />
            <span className="@max-[720px]/selection:hidden">复制 MD</span>
          </Button>
        </Tooltip>
        <Tooltip content="批量添加标签" side="top">
          <Button
            id="popup-selection-tag"
            className="popup-selection-dock-btn popup-selection-dock-secondary"
            type="button"
            aria-label="为已选书签批量添加标签"
            disabled={activeSelection.busy || !hasSelected}
            onClick={(event) => handlers?.onBatchTagSelected?.(event.currentTarget)}
            unstyled
          >
            <Icon name="Tag" size={13} aria-hidden="true" />
            <span className="@max-[720px]/selection:hidden">标签</span>
          </Button>
        </Tooltip>
        <Tooltip content="移动到文件夹…" side="top">
          <Button
            id="popup-selection-move"
            className="popup-selection-dock-btn popup-selection-dock-primary"
            type="button"
            aria-label="移动已选书签到文件夹"
            disabled={activeSelection.busy || !hasSelected}
            onClick={(event) => handlers?.onBatchMoveSelected?.(event.currentTarget)}
            unstyled
          >
            <Icon name="Move" size={13} aria-hidden="true" />
            <span className="@max-[460px]/selection:hidden">移动</span>
          </Button>
        </Tooltip>
        <Tooltip content="删除已选书签" side="top">
          <Button
            id="popup-selection-delete"
            className="popup-selection-dock-btn popup-selection-dock-danger"
            type="button"
            aria-label="删除已选书签"
            disabled={activeSelection.busy || !hasSelected}
            onClick={() => handlers?.onBatchDeleteSelected?.()}
            unstyled
          >
            <Icon name="Trash2" size={13} aria-hidden="true" />
            <span className="@max-[460px]/selection:hidden">删除</span>
          </Button>
        </Tooltip>
        <Tooltip content="退出多选 (Esc)" side="top">
          <Button
            id="popup-selection-exit"
            className={exitIconActionClass}
            type="button"
            aria-label="退出多选"
            disabled={activeSelection.busy}
            onClick={() => handlers?.onSelectionModeChange?.(false)}
            unstyled
          >
            <Icon name="X" size={14} aria-hidden="true" />
          </Button>
        </Tooltip>
      </div>
    </div>
  )
}
