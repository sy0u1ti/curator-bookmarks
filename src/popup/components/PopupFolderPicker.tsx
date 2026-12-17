import { memo } from 'react'
import { Button } from '../../ui/base/Button'
import { EmptyState } from '../../ui/base/EmptyState'
import { Icon } from '../../ui/icons/Icon'
import { cx } from '../../ui/base/utils'
import { getHighlightTerms, HighlightedText } from '../../ui/base/HighlightedText'
import { normalizeQuery } from '../search'
import {
  folderBranchClass,
  folderCardActiveClass,
  folderCardClass,
  folderCountActiveClass,
  folderCountClass,
  folderMainClass,
  folderRowClass,
  folderTitleClass,
  getFolderDepthStyle
} from './popup-folder-tree-styles'
import type { PopupFolderPickerState, PopupFolderTreeOptionViewModel } from './PopupViewModels'

const pickerRowClass = cx(folderRowClass, 'popup-folder-picker-row')
const toggleButtonClass = [
  'popup-folder-picker-toggle absolute top-[3px] z-[2] inline-flex h-[26px] w-[18px] items-center justify-center rounded-ds-sm border-0 bg-transparent p-0 text-ds-text-muted outline-none',
  'hover:text-ds-text-primary focus-visible:text-ds-text-primary',
  'disabled:pointer-events-none disabled:opacity-50'
].join(' ')
const pickerCardClass = [
  folderCardClass,
  'popup-folder-picker-card disabled:pointer-events-none disabled:opacity-50 data-[disabled]:pointer-events-none data-[disabled]:opacity-50'
].join(' ')

export function PopupFolderPicker({
  endIndex,
  onClearQuery,
  onFolderSelect,
  onFolderToggle,
  rowHeight = 32,
  startIndex = 0,
  state
}: {
  endIndex?: number
  onClearQuery?: () => void
  onFolderSelect?: (folderId: string) => void
  onFolderToggle?: (folderId: string) => void
  rowHeight?: number
  startIndex?: number
  state: PopupFolderPickerState
}) {
  const options = state.treeOptions || []
  const end = Math.min(endIndex ?? options.length, options.length)
  const hasQuery = Boolean(state.query?.trim())

  if (!options.length) {
    return state.empty?.message ? (
      <EmptyState
        size="inline"
        align="center"
        icon={hasQuery ? 'Search' : 'Folder'}
        title={state.empty.message}
        live={hasQuery}
        className="h-full py-5"
        actions={
          hasQuery && onClearQuery ? (
            <Button type="button" size="sm" variant="ghost" onClick={onClearQuery}>
              清空筛选
            </Button>
          ) : undefined
        }
      />
    ) : null
  }

  return (
    <>
      {startIndex > 0 ? (
        <div aria-hidden="true" style={{ height: startIndex * rowHeight }} />
      ) : null}
      {options.slice(startIndex, end).map((option) => (
        <MemoPopupTreeFolderOption
          onFolderSelect={onFolderSelect}
          onFolderToggle={onFolderToggle}
          option={option}
          query={state.query}
          key={`${option.mode}:${option.id}`}
        />
      ))}
      {end < options.length ? (
        <div aria-hidden="true" style={{ height: (options.length - end) * rowHeight }} />
      ) : null}
    </>
  )
}

function PopupTreeFolderOption({
  onFolderSelect,
  onFolderToggle,
  option,
  query
}: {
  onFolderSelect?: (folderId: string) => void
  onFolderToggle?: (folderId: string) => void
  option: PopupFolderTreeOptionViewModel
  query: string
}) {
  const toggleAttrs = getTreeFolderToggleAttributes(option)
  const selectAttrs = getTreeFolderSelectAttributes(option)
  const style = getFolderDepthStyle(option.depth)

  return (
    <div className={pickerRowClass} data-folder-picker-row="">
      <Button
        className={cx(pickerCardClass, option.rowCurrent ? folderCardActiveClass : '')}
        type="button"
        role="treeitem"
        aria-expanded={option.hasChildren ? option.expanded : undefined}
        aria-level={option.depth + 1}
        aria-selected={option.selected ? 'true' : 'false'}
        title={option.path}
        style={style}
        disabled={option.disabled}
        unstyled
        {...selectAttrs}
        onClick={() => onFolderSelect?.(option.id)}
      >
        <span className={cx(folderBranchClass, option.hasChildren && 'invisible')} aria-hidden="true"></span>
        <span className={folderMainClass}>
          <span className={folderTitleClass}>
            <HighlightedText terms={getHighlightTerms(normalizeQuery(query))} text={option.title} />
          </span>
          <span className="inline-flex items-center gap-2 whitespace-nowrap">
            {option.badges.map((badge) => (
              <span
                className={cx(folderCountClass, badge.muted ? '' : folderCountActiveClass)}
                key={badge.label}
              >
                {badge.label}
              </span>
            ))}
            {option.selected && <Icon name="Check" size={13} className="shrink-0 text-ds-text-secondary" aria-hidden="true" />}
          </span>
        </span>
      </Button>
      {option.hasChildren ? (
        <Button
          className={toggleButtonClass}
          type="button"
          aria-expanded={option.expanded}
          aria-label={option.toggleLabel}
          title={option.toggleLabel}
          style={{ left: `calc(${style.paddingLeft} - 2px)` }}
          disabled={option.disabled}
          unstyled
          {...toggleAttrs}
          onClick={() => onFolderToggle?.(option.id)}
        >
          <Icon
            name={option.expanded ? 'FolderOpen' : 'Folder'}
            size={14}
            aria-hidden="true"
          />
        </Button>
      ) : null}
    </div>
  )
}

const MemoPopupTreeFolderOption = memo(PopupTreeFolderOption)

function getTreeFolderToggleAttributes(option: PopupFolderTreeOptionViewModel) {
  if (option.mode === 'move') {
    return { 'data-toggle-move-folder': option.id }
  }
  if (option.mode === 'smart') {
    return { 'data-toggle-smart-folder': option.id }
  }
  if (option.mode === 'folder-create') {
    return { 'data-folder-create-toggle': option.id }
  }
  return { 'data-toggle-edit-folder': option.id }
}

function getTreeFolderSelectAttributes(option: PopupFolderTreeOptionViewModel) {
  if (option.mode === 'move') {
    return { 'data-select-folder': option.id }
  }
  if (option.mode === 'smart') {
    return { 'data-smart-select-folder': option.id }
  }
  if (option.mode === 'folder-create') {
    return { 'data-folder-create-select': option.id }
  }
  return { 'data-select-edit-folder': option.id }
}
