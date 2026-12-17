import { useLayoutEffect, useMemo, useRef, type CSSProperties, type RefObject } from 'react'
import { Button } from '../../ui/base/Button'
import { EmptyState } from '../../ui/base/EmptyState'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { useListFlip } from '../../ui/motion/useListFlip'
import { normalizeText } from '../../shared/text.js'
import { getHighlightTerms, HighlightedText } from '../../ui/base/HighlightedText'
import { handleFolderPickerAction } from '../options-controller'
import { useFolderPickerResultsState } from './folder-picker-results-store.js'
import {
  FOLDER_PICKER_BADGE_CLASS,
  FOLDER_PICKER_BADGE_MUTED_CLASS,
  FOLDER_PICKER_CARD_CLASS,
  FOLDER_PICKER_CARD_CURRENT_CLASS,
  FOLDER_PICKER_CHECK_CLASS,
  FOLDER_PICKER_DESCRIPTION_CLASS,
  FOLDER_PICKER_ICON_CLASS,
  FOLDER_PICKER_MAIN_CLASS,
  FOLDER_PICKER_META_CLASS,
  FOLDER_PICKER_TITLE_CLASS,
  FOLDER_PICKER_TOGGLE_CLASS,
  FOLDER_PICKER_TREE_ROW_CLASS
} from './options-modal-classes.js'
import type {
  FolderPickerKind,
  FolderPickerTreeOptionViewModel
} from './folder-picker-results-types.js'

function getTreeDepthStyle(depth: number): CSSProperties {
  const normalizedDepth = Math.max(0, Number(depth) || 0)
  return { paddingLeft: `${normalizedDepth * 13}px` }
}

export function FolderPickerResults({
  kind,
  listRef,
  onClearQuery,
  open = true,
  searchInputRef
}: {
  kind: FolderPickerKind
  listRef?: RefObject<HTMLDivElement | null>
  onClearQuery?: () => void
  open?: boolean
  searchInputRef?: RefObject<HTMLInputElement | null>
}) {
  const state = useFolderPickerResultsState(kind)
  const fallbackListRef = useRef<HTMLDivElement | null>(null)
  const effectiveListRef = listRef ?? fallbackListRef
  const optionRefs = useRef<Map<string, HTMLElement> | null>(null)
  if (optionRefs.current === null) {
    optionRefs.current = new Map()
  }
  const optionRefMap = optionRefs.current
  const options = state.treeOptions || []
  const listSignature = useMemo(
    () => options.map((option) => `${option.id}:${option.depth}`).join('|'),
    [options]
  )

  useListFlip(effectiveListRef, {
    idAttribute: 'data-folder-picker-row-key',
    itemSelector: '[data-folder-picker-row-key]',
    signature: listSignature,
    scope: state.query,
    disabled: !open || options.length === 0,
    maxItems: 80,
    duration: 200,
    keyboardDuration: 120,
    exitDuration: 0
  })

  useLayoutEffect(() => {
    const focusId = state.focusRequestId
    if (typeof focusId !== 'string') {
      return
    }

    const target = optionRefMap.get(focusId)
    if (!target?.isConnected || target.closest('[hidden], [inert]')) return
    target.focus({ preventScroll: true })
    const tree = target.closest<HTMLElement>('[role="tree"]')
    if (!tree || document.activeElement !== target) return
    const viewport = tree.getBoundingClientRect()
    const row = target.getBoundingClientRect()
    const top = viewport.top + tree.clientTop
    const bottom = top + tree.clientHeight
    const delta = row.top < top ? row.top - top : row.bottom > bottom ? row.bottom - bottom : 0
    // Reveal keyboard selection inside its own list, never by scrolling the
    // dialog or page, and never through a stale deferred focus task.
    if (delta) tree.scrollBy({ top: delta, behavior: 'instant' })
  }, [optionRefMap, state.focusRequestId])

  const setOptionRef = (folderId: string, button: HTMLElement | null) => {
    if (button) {
      optionRefMap.set(folderId, button)
      return
    }

    optionRefMap.delete(folderId)
  }

  const hasQuery = Boolean(state.query?.trim())
  const emptyAction = hasQuery && onClearQuery ? (
    <Button type="button" size="sm" variant="ghost" onClick={onClearQuery}>
      清空筛选
    </Button>
  ) : undefined

  if (!options.length) {
    return (
      <EmptyState
        size="inline"
        align="center"
        icon={hasQuery ? 'Search' : 'Folder'}
        title={state.emptyMessage || '没有匹配的文件夹。'}
        live={hasQuery}
        actions={emptyAction}
      />
    )
  }

  return (
    <>
      {options.map((option) => (
        <FolderPickerTreeOption
          active={String(option.id || '') === state.activeId}
          kind={kind}
          option={option}
          query={state.query || ''}
          searchInputRef={searchInputRef}
          setOptionRef={setOptionRef}
          key={`${kind}:${option.id}`}
        />
      ))}
      {state.showEmpty ? (
        <EmptyState
          size="inline"
          align="center"
          icon={hasQuery ? 'Search' : 'Folder'}
          title={state.emptyMessage || '没有匹配的文件夹。'}
          live={hasQuery}
          actions={emptyAction}
        />
      ) : null}
    </>
  )
}

function FolderPickerTreeOption({
  active,
  kind,
  option,
  query,
  searchInputRef,
  setOptionRef
}: {
  active: boolean
  kind: FolderPickerKind
  option: FolderPickerTreeOptionViewModel
  query: string
  searchInputRef?: RefObject<HTMLInputElement | null>
  setOptionRef: (folderId: string, button: HTMLElement | null) => void
}) {
  const folderId = String(option.id || '')
  const style = getTreeDepthStyle(option.depth)
  const folderIcon = (
    <Icon
      name={folderId ? option.hasChildren && option.expanded ? 'FolderOpen' : 'Folder' : 'Bookmark'}
      className={FOLDER_PICKER_ICON_CLASS}
      size={16}
      aria-hidden="true"
    />
  )

  return (
    <div
      className={FOLDER_PICKER_TREE_ROW_CLASS}
      data-folder-picker-row-key={folderId || '__root__'}
      style={style}
      role="presentation"
    >
      {option.hasChildren ? <Button
        className={FOLDER_PICKER_TOGGLE_CLASS}
        type="button"
        tabIndex={-1}
        aria-label={option.toggleLabel}
        aria-expanded={option.expanded}
        title={option.toggleLabel}
        unstyled
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          handleFolderPickerAction({
            action: 'toggle',
            folderId,
            kind
          })
        }}
      >
        {folderIcon}
      </Button> : <span className="inline-flex h-8 w-6 items-center justify-center">{folderIcon}</span>}
      <Button
        ref={(button) => setOptionRef(folderId, button)}
        className={cx(FOLDER_PICKER_CARD_CLASS, option.rowCurrent ? FOLDER_PICKER_CARD_CURRENT_CLASS : '')}
        type="button"
        role="treeitem"
        aria-level={option.depth + 1}
        aria-expanded={option.hasChildren ? option.expanded : undefined}
        aria-selected={option.selected ? 'true' : 'false'}
        tabIndex={active ? 0 : -1}
        title={option.path || option.title}
        disabled={option.disabled}
        onClick={() => handleFolderPickerAction({
          action: 'select',
          folderId,
          kind
        })}
        onFocus={() => handleFolderPickerAction({
          action: 'focus',
          folderId,
          kind
        })}
        onKeyDown={(event) => {
          if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'].includes(event.key)) {
            return
          }
          event.preventDefault()
          event.stopPropagation()
          if (event.key === 'Escape') {
            searchInputRef?.current?.focus({ preventScroll: true })
            return
          }
          handleFolderPickerAction({
            action: 'results-keydown',
            key: event.key,
            kind
          })
        }}
        unstyled
      >
        <span className={FOLDER_PICKER_MAIN_CLASS}>
          <span className={FOLDER_PICKER_TITLE_CLASS}>
            <HighlightedText terms={getHighlightTerms(normalizeText(query))} text={option.title} />
          </span>
          <span className={FOLDER_PICKER_DESCRIPTION_CLASS}>
            <HighlightedText terms={getHighlightTerms(normalizeText(query))} text={option.path} />
          </span>
        </span>
        {option.badges.length || option.selected ? (
          <span className={FOLDER_PICKER_META_CLASS} aria-hidden="true">
            {option.badges.map((badge) => (
              <span
                className={cx(FOLDER_PICKER_BADGE_CLASS, badge.muted ? FOLDER_PICKER_BADGE_MUTED_CLASS : '')}
                key={badge.label}
              >
                {badge.label}
              </span>
            ))}
            {option.selected ? <Icon name="Check" className={FOLDER_PICKER_CHECK_CLASS} size={14} /> : null}
          </span>
        ) : null}
      </Button>
    </div>
  )
}

