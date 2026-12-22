import { scrollAreaRef } from '../../ui/base/scroll-area'
import { Combobox } from '@base-ui/react/combobox'
import { useMemo, useState } from 'react'
import type { FolderRecord } from '../../shared/types.js'
import { SurfaceMaterial } from '../../ui/base/SurfaceMaterial'
import { cx } from '../../ui/base/utils'
import { Icon } from '../../ui/icons/Icon'
import { TextSwap } from '../../ui/motion/TextSwap'
import {
  buildRoutingFolderOptions,
  describeRoutingRuleTarget,
  formatRoutingFolderPath,
  normalizeRoutingFolderQuery,
  resolveRuleTargetFolder,
  type RoutingFolderOption
} from '../sections/power-toolbox.js'

type FolderPickerItem =
  | { kind: 'none'; key: string }
  | { kind: 'folder'; key: string; option: RoutingFolderOption }
  | { kind: 'new'; key: string; path: string; displayPath: string }

const NONE_ITEM: FolderPickerItem = { kind: 'none', key: 'none' }
const VISIBLE_FOLDER_LIMIT = 200
const SEARCH_LABEL = '搜索文件夹，或输入新路径'

const TRIGGER_CLASS = [
  'base-select-trigger inline-flex h-9 w-full min-w-0 items-center justify-start gap-2 rounded-ds-sm border border-ds-border bg-ds-surface-2 px-3 text-left text-sm text-ds-text-primary',
  'shadow-[var(--ds-shadow-control)] outline-none transition-[background-color,border-color,color,box-shadow] duration-ds-fast ease-ds-standard',
  'hover:border-ds-border-hover hover:bg-ds-surface-3 data-[popup-open]:border-ds-border-hover data-[popup-open]:bg-ds-surface-3 focus-visible:shadow-ds-focus',
  'aria-[invalid=true]:border-ds-danger disabled:opacity-50 motion-reduce:transition-none'
].join(' ')

const POPUP_CLASS = [
  'base-select-popup t-dropdown z-50 w-[var(--anchor-width)] max-w-[calc(100vw-32px)] overflow-y-auto overscroll-contain',
  'rounded-ds-menu ds-popover-surface ds-inset-menu text-ds-text-primary outline-none'
].join(' ')

const ITEM_CLASS = [
  'base-select-option flex min-w-0 cursor-default items-center gap-2 rounded-ds-sm px-3 py-2 text-sm outline-none',
  'data-[highlighted]:bg-ds-hover data-[disabled]:opacity-45 motion-reduce:transition-none'
].join(' ')

const NOTE_CLASS = 'px-3 py-2 text-xs leading-5 text-ds-text-muted'

function splitDisplayPath(path: string): { parentPath: string; title: string } {
  const segments = path.split(' / ')
  return { parentPath: segments.slice(0, -1).join(' / '), title: segments[segments.length - 1] ?? path }
}

function FolderPathLabel({ parentPath, title }: { parentPath: string; title: string }) {
  return (
    <span className="flex min-w-0 flex-1 items-baseline gap-1">
      {parentPath ? (
        <>
          <span className="min-w-0 truncate text-ds-text-muted">{parentPath}</span>
          <span className="shrink-0 text-ds-text-muted">/</span>
        </>
      ) : null}
      <span className="max-w-full shrink-0 truncate">{title}</span>
    </span>
  )
}

function FolderPickerItemLabel({ item }: { item: FolderPickerItem }) {
  if (item.kind === 'none') {
    return <span className="min-w-0 flex-1 truncate">不移动</span>
  }
  if (item.kind === 'new') {
    const { parentPath, title } = splitDisplayPath(item.displayPath)
    return (
      <>
        <span className="shrink-0 text-ds-text-secondary">新建</span>
        <FolderPathLabel parentPath={parentPath} title={title} />
      </>
    )
  }
  return <FolderPathLabel parentPath={item.option.parentPath} title={item.option.title} />
}

function getItemText(item: FolderPickerItem): string {
  if (item.kind === 'none') return '不移动'
  if (item.kind === 'new') return '新建 ' + item.displayPath
  return item.option.path
}

export function RoutingFolderPicker({
  id,
  labelId,
  folders,
  value,
  invalid = false,
  disabled = false,
  onValueChange
}: {
  id: string
  labelId: string
  folders: readonly FolderRecord[] | null
  /** null: not chosen yet; '': do not move; otherwise the stored folder path. */
  value: string | null
  invalid?: boolean
  disabled?: boolean
  onValueChange: (path: string) => void
}) {
  const [query, setQuery] = useState('')
  const options = useMemo(() => (folders ? buildRoutingFolderOptions(folders) : []), [folders])

  const selectedItem = useMemo<FolderPickerItem | null>(() => {
    if (value === null) return null
    if (!value.trim()) return NONE_ITEM
    const target = describeRoutingRuleTarget(value, folders)
    const option = target?.folderId ? options.find((candidate) => candidate.id === target.folderId) : undefined
    if (option) return { kind: 'folder', key: option.id, option }
    return {
      kind: 'new',
      key: 'new:' + normalizeRoutingFolderQuery(value),
      path: formatRoutingFolderPath(value),
      displayPath: target?.path || formatRoutingFolderPath(value)
    }
  }, [folders, options, value])

  const trimmedQuery = query.trim()
  const queryKey = normalizeRoutingFolderQuery(trimmedQuery)
  const { items, hiddenCount } = useMemo(() => {
    const list: FolderPickerItem[] = []
    const matches = queryKey ? options.filter((option) => option.searchKey.includes(queryKey)) : options
    const shown = matches.slice(0, VISIBLE_FOLDER_LIMIT)
    if (!queryKey) {
      list.push(NONE_ITEM)
      if (selectedItem?.kind === 'new') list.push(selectedItem)
    }
    for (const option of shown) list.push({ kind: 'folder', key: option.id, option })
    if (queryKey) {
      const resolution = folders ? resolveRuleTargetFolder(trimmedQuery, folders) : null
      if (!resolution?.existingFolder) {
        const path = formatRoutingFolderPath(trimmedQuery)
        list.push({
          kind: 'new',
          key: 'new:' + queryKey,
          path,
          displayPath: formatRoutingFolderPath(resolution?.resolvedPath || path)
        })
      }
    }
    return { items: list, hiddenCount: matches.length - shown.length }
  }, [folders, options, queryKey, selectedItem, trimmedQuery])

  return (
    <Combobox.Root<FolderPickerItem>
      items={items}
      filter={null}
      value={selectedItem}
      inputValue={query}
      autoHighlight
      disabled={disabled}
      isItemEqualToValue={(item, current) => item.key === current.key}
      itemToStringLabel={getItemText}
      onInputValueChange={(nextQuery) => setQuery(nextQuery)}
      onOpenChange={(open) => {
        if (!open) setQuery('')
      }}
      onValueChange={(item) => {
        if (!item) return
        if (item.kind === 'none') onValueChange('')
        else if (item.kind === 'folder') onValueChange(item.option.path)
        else onValueChange(item.path)
      }}
    >
      <Combobox.Trigger
        id={id}
        aria-labelledby={labelId + ' ' + id}
        aria-invalid={invalid || undefined}
        className={TRIGGER_CLASS}
      >
        <Combobox.Value>
          {(item: FolderPickerItem | null) => item
            ? (
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  <Icon name={item.kind === 'new' ? 'FolderPlus' : 'Folder'} size={14} className={cx('shrink-0 text-ds-text-muted', item.kind === 'none' && 'invisible')} aria-hidden="true" />
                  <FolderPickerItemLabel item={item} />
                </span>
              )
            : <span className="min-w-0 truncate text-ds-text-muted">选择文件夹</span>}
        </Combobox.Value>
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner className="z-[10040]" align="start" sideOffset={8} collisionPadding={16}>
          <Combobox.Popup ref={scrollAreaRef} render={<SurfaceMaterial />} className={POPUP_CLASS} aria-label="选择文件夹">
            <div className="sticky top-0 z-10 mb-1 border-b border-ds-border-subtle bg-ds-surface-2 pb-1">
              <div className="relative flex items-center">
                <Icon name="Search" size={13} className="pointer-events-none absolute left-3 text-ds-text-muted" aria-hidden="true" />
                <Combobox.Input
                  placeholder={SEARCH_LABEL}
                  aria-label={SEARCH_LABEL}
                  className="h-8 w-full rounded-ds-sm border border-ds-border-subtle bg-ds-surface-1 pl-8 pr-2 text-xs text-ds-text-primary outline-none placeholder:text-ds-text-muted focus:border-ds-border-hover"
                />
              </div>
            </div>
            <Combobox.Empty>
              <div className={NOTE_CLASS}>
                <TextSwap animate text={folders ? '没有可选的文件夹' : '正在读取文件夹…'} />
              </div>
            </Combobox.Empty>
            <Combobox.List className="grid gap-1">
              {(item: FolderPickerItem) => (
                <Combobox.Item
                  key={item.key}
                  value={item}
                  disabled={item.kind === 'folder' && !item.option.targetable}
                  title={item.kind === 'folder' && !item.option.targetable ? '名称里有 /，规则无法准确找到这个文件夹' : undefined}
                  className={ITEM_CLASS}
                >
                  <Icon
                    name={item.kind === 'new' ? 'FolderPlus' : 'Folder'}
                    size={14}
                    className={cx('shrink-0 text-ds-text-muted', item.kind === 'none' && 'invisible')}
                    aria-hidden="true"
                  />
                  <FolderPickerItemLabel item={item} />
                  <Combobox.ItemIndicator className="base-select-indicator inline-flex shrink-0">
                    <Icon name="Check" size={14} aria-hidden="true" />
                  </Combobox.ItemIndicator>
                </Combobox.Item>
              )}
            </Combobox.List>
            {hiddenCount > 0 ? <div className={NOTE_CLASS}>还有 {hiddenCount} 个文件夹，输入名称可以筛选</div> : null}
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  )
}
