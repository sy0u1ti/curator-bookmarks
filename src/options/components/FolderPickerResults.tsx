import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { Button } from '../../ui/base/Button'
import { EmptyState } from '../../ui/base/EmptyState'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { useListFlip } from '../../ui/motion/useListFlip'
import { normalizeText } from '../../shared/text.js'
import { getHighlightTerms, HighlightedText } from '../../ui/base/HighlightedText'
import { handleFolderPickerAction } from '../options-controller'
import {
  countDirectFolderPickerMatches,
  formatPickerOptionAria,
  formatPickerOptionDisabledAria,
  formatPickerOptionSelectedAria,
  formatPickerSrCollapsed,
  formatPickerSrExpanded,
  formatPickerSrFilterResults,
  formatPickerToggleCollapseAria,
  formatPickerToggleExpandAria,
  getOperableTabbableElements,
  isOperableTabbableElement,
  T06_PICKER_CLEAR_SEARCH_ARIA,
  T06_PICKER_OPTION_DISABLED_REASON_BUSY,
  T06_PICKER_SR_FILTER_EMPTY
} from './folder-picker-a11y.js'
import './folder-picker-focus.css'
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

/** Scrolls only the row's own tree so a focused row is visible, never the dialog or page. */
function revealRowInTree(target: HTMLElement): void {
  const tree = target.closest<HTMLElement>('[role="tree"]')
  if (!tree) return
  const viewport = tree.getBoundingClientRect()
  const row = target.getBoundingClientRect()
  const top = viewport.top + tree.clientTop
  const bottom = top + tree.clientHeight
  const delta = row.top < top ? row.top - top : row.bottom > bottom ? row.bottom - bottom : 0
  if (delta) tree.scrollBy({ top: delta, behavior: 'instant' })
}

function getTreeDepthStyle(depth: number): CSSProperties {
  const normalizedDepth = Math.max(0, Number(depth) || 0)
  return { paddingLeft: `${normalizedDepth * 13}px` }
}

function getOptionAriaLabel(option: FolderPickerTreeOptionViewModel): string | undefined {
  const target = option.path || option.title
  if (option.disabled) {
    return formatPickerOptionDisabledAria(
      target,
      option.disabledReason?.trim() || T06_PICKER_OPTION_DISABLED_REASON_BUSY
    )
  }
  if (option.selected) {
    return formatPickerOptionSelectedAria(target)
  }
  if (typeof option.folder.bookmarkCount === 'number') {
    return formatPickerOptionAria(target, option.folder.bookmarkCount)
  }
  return undefined
}

export function FolderPickerResults({
  kind,
  listRef,
  onAnnounce,
  onBeforeSelectAttempt,
  onClearFilterAnnouncement,
  onClearPendingSelection,
  onClearQuery,
  onSelectAttempt,
  open = true
}: {
  kind: FolderPickerKind
  listRef?: RefObject<HTMLDivElement | null>
  onAnnounce?: (announcement: { kind: 'filter' | 'toggle'; text: string }) => void
  onBeforeSelectAttempt?: (folderId: string, target: string) => void
  onClearFilterAnnouncement?: () => void
  onClearPendingSelection?: () => void
  onClearQuery?: () => void
  onSelectAttempt?: (folderId: string, target: string) => void
  open?: boolean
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
  const pendingToggleRef = useRef<{ folderId: string; prevExpanded: boolean } | null>(null)
  const prevHasQueryRef = useRef(false)
  const focusedOptionIdRef = useRef<string | null>(null)
  const [fallbackLive, setFallbackLive] = useState<{ kind: 'filter' | 'toggle' | ''; text: string }>({
    kind: '',
    text: ''
  })
  const query = state.query || ''
  const hasQuery = Boolean(query.trim())
  const directMatchCount = useMemo(
    () => countDirectFolderPickerMatches(options, query),
    [options, query]
  )

  const emitAnnouncement = (nextKind: 'filter' | 'toggle', text: string) => {
    if (onAnnounce) {
      onAnnounce({ kind: nextKind, text })
      return
    }
    setFallbackLive({ kind: nextKind, text })
  }

  const clearFilterAnnouncement = () => {
    if (onClearFilterAnnouncement) {
      onClearFilterAnnouncement()
      return
    }
    if (!onAnnounce) {
      setFallbackLive((current) => (current.kind === 'filter' ? { kind: '', text: '' } : current))
    }
  }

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

  useEffect(() => {
    const clearFocusedOption = (target: EventTarget | null) => {
      if (!(target instanceof Node) || !effectiveListRef.current?.contains(target)) {
        focusedOptionIdRef.current = null
      }
    }
    const handleFocusIn = (event: Event) => clearFocusedOption(event.target)
    const handlePointerDown = (event: Event) => clearFocusedOption(event.target)
    document.addEventListener('focusin', handleFocusIn, true)
    document.addEventListener('pointerdown', handlePointerDown, true)
    return () => {
      document.removeEventListener('focusin', handleFocusIn, true)
      document.removeEventListener('pointerdown', handlePointerDown, true)
    }
  }, [effectiveListRef])

  useEffect(() => {
    if (!open) {
      pendingToggleRef.current = null
      focusedOptionIdRef.current = null
      prevHasQueryRef.current = false
      return
    }
    if (prevHasQueryRef.current !== hasQuery) {
      prevHasQueryRef.current = hasQuery
      pendingToggleRef.current = null
      return
    }
    if (hasQuery) {
      pendingToggleRef.current = null
      return
    }
    const pending = pendingToggleRef.current
    if (!pending) {
      return
    }
    const option = options.find((candidate) => candidate.id === pending.folderId)
    if (!option || !option.hasChildren || option.expanded === pending.prevExpanded) {
      return
    }
    pendingToggleRef.current = null
    const target = option.title || option.path
    if (option.expanded) {
      const count = typeof option.folder.folderCount === 'number'
        ? option.folder.folderCount
        : options.filter((candidate) => candidate.depth === option.depth + 1 && candidate.path.startsWith(`${option.path} / `)).length
      emitAnnouncement('toggle', formatPickerSrExpanded(target, count))
    } else {
      emitAnnouncement('toggle', formatPickerSrCollapsed(target))
    }
  }, [hasQuery, open, options])

  useEffect(() => {
    if (!open || !hasQuery) {
      clearFilterAnnouncement()
      return
    }
    if (directMatchCount > 0) {
      emitAnnouncement('filter', formatPickerSrFilterResults(directMatchCount))
    } else {
      emitAnnouncement('filter', T06_PICKER_SR_FILTER_EMPTY)
    }
  }, [directMatchCount, hasQuery, open, query])

  useLayoutEffect(() => {
    if (!open) {
      return
    }
    const listEl = effectiveListRef.current
    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const activeInsideList = Boolean(listEl && activeEl && listEl.contains(activeEl))
    const activeInsideListDisabled = activeInsideList && activeEl !== null && !isOperableTabbableElement(activeEl)
    const trackedId = focusedOptionIdRef.current
    const trackedOption = trackedId !== null ? options.find((candidate) => String(candidate.id || '') === trackedId) : undefined
    const trackedLostFocus =
      trackedId !== null &&
      (!trackedOption || trackedOption.disabled) &&
      (!activeEl || activeEl === document.body || activeInsideListDisabled)

    if (!activeInsideListDisabled && !trackedLostFocus) {
      return
    }

    focusedOptionIdRef.current = null
    const dialog = listEl?.closest<HTMLElement>('[role="dialog"]')
    if (!dialog) {
      return
    }
    const operableInList = listEl ? getOperableTabbableElements(listEl)[0] : undefined
    if (operableInList) {
      operableInList.focus({ preventScroll: true })
      return
    }
    const searchInput = dialog.querySelector<HTMLElement>('input[type="search"]')
    if (searchInput && isOperableTabbableElement(searchInput)) {
      searchInput.focus({ preventScroll: true })
      return
    }
    const firstOperable = getOperableTabbableElements(dialog)[0]
    if (firstOperable) {
      firstOperable.focus({ preventScroll: true })
      return
    }
    dialog.focus({ preventScroll: true })
  }, [effectiveListRef, open, options])

  useLayoutEffect(() => {
    const focusId = state.focusRequestId
    if (typeof focusId !== 'string') {
      return
    }

    const target = optionRefMap.get(focusId)
    if (!target?.isConnected || !isOperableTabbableElement(target)) return
    target.focus({ preventScroll: true })
    if (document.activeElement === target) revealRowInTree(target)
  }, [optionRefMap, state.focusRequestId])

  const setOptionRef = (folderId: string, button: HTMLElement | null) => {
    if (button) {
      optionRefMap.set(folderId, button)
      return
    }

    optionRefMap.delete(folderId)
  }

  const emptyAction = hasQuery && onClearQuery ? (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      aria-label={T06_PICKER_CLEAR_SEARCH_ARIA}
      onClick={onClearQuery}
    >
      清空筛选
    </Button>
  ) : undefined

  const liveRegion = !onAnnounce ? (
    <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {fallbackLive.text}
    </span>
  ) : null

  if (!options.length) {
    return (
      <>
        {liveRegion}
        <EmptyState
          size="inline"
          align="center"
          icon={hasQuery ? 'Search' : 'Folder'}
          title={state.emptyMessage || '没有匹配的文件夹。'}
          live={false}
          actions={emptyAction}
        />
      </>
    )
  }

  return (
    <>
      {liveRegion}
      {options.map((option) => (
        <FolderPickerTreeOption
          active={String(option.id || '') === state.activeId}
          kind={kind}
          onBeforeSelectAttempt={(folderId, target) => onBeforeSelectAttempt?.(folderId, target)}
          onFocusOption={(folderId) => {
            focusedOptionIdRef.current = folderId
            onClearPendingSelection?.()
          }}
          onSelectAttempt={(folderId, target) => onSelectAttempt?.(folderId, target)}
          onToggleIntent={(folderId, prevExpanded) => {
            onClearPendingSelection?.()
            if (!hasQuery) {
              pendingToggleRef.current = { folderId, prevExpanded }
            }
          }}
          option={option}
          query={query}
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
          live={false}
          actions={emptyAction}
        />
      ) : null}
    </>
  )
}

function FolderPickerTreeOption({
  active,
  kind,
  onBeforeSelectAttempt,
  onFocusOption,
  onSelectAttempt,
  onToggleIntent,
  option,
  query,
  setOptionRef
}: {
  active: boolean
  kind: FolderPickerKind
  onBeforeSelectAttempt: (folderId: string, target: string) => void
  onFocusOption: (folderId: string) => void
  onSelectAttempt: (folderId: string, target: string) => void
  onToggleIntent: (folderId: string, prevExpanded: boolean) => void
  option: FolderPickerTreeOptionViewModel
  query: string
  setOptionRef: (folderId: string, button: HTMLElement | null) => void
}) {
  const folderId = String(option.id || '')
  const style = getTreeDepthStyle(option.depth)
  const targetLabel = option.title || option.path
  const toggleAriaLabel = option.expanded
    ? formatPickerToggleCollapseAria(targetLabel)
    : formatPickerToggleExpandAria(targetLabel)
  const optionAriaLabel = getOptionAriaLabel(option)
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
        aria-label={toggleAriaLabel}
        aria-expanded={option.expanded}
        title={toggleAriaLabel}
        disabled={option.disabled}
        unstyled
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          if (option.disabled) {
            return
          }
          onToggleIntent(folderId, option.expanded)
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
        data-active={active ? 'true' : undefined}
        data-selected={option.selected ? 'true' : undefined}
        aria-level={option.depth + 1}
        aria-expanded={option.hasChildren ? option.expanded : undefined}
        aria-selected={option.selected ? 'true' : 'false'}
        aria-label={optionAriaLabel}
        tabIndex={active && !option.disabled ? 0 : -1}
        title={option.path || option.title}
        disabled={option.disabled}
        onClick={() => {
          if (option.disabled) {
            return
          }
          const target = folderId ? (option.path || option.title) : (option.title || option.path)
          onBeforeSelectAttempt(folderId, target)
          handleFolderPickerAction({
            action: 'select',
            folderId,
            kind
          })
          onSelectAttempt(folderId, target)
        }}
        onFocus={(event) => {
          revealRowInTree(event.currentTarget)
          onFocusOption(folderId)
          handleFolderPickerAction({
            action: 'focus',
            folderId,
            kind
          })
        }}
        onKeyDown={(event) => {
          if (option.disabled) {
            return
          }
          if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
            return
          }
          if (
            option.hasChildren &&
            ((event.key === 'ArrowRight' && !option.expanded) || (event.key === 'ArrowLeft' && option.expanded))
          ) {
            onToggleIntent(folderId, option.expanded)
          }
          event.preventDefault()
          event.stopPropagation()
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
