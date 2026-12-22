import { useScrollAreaRef } from '../../ui/base/scroll-area'
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject
} from 'react'
import { Button } from '../../ui/base/Button'
import { Input } from '../../ui/base/Input'
import { Icon } from '../../ui/icons/Icon'
import { cx } from '../../ui/base/utils'
import { isSidePanelSurface } from '../../shared/extension-surfaces'
import { POPUP_FOLDER_FILTER_INPUT_ID } from '../popup-folder-filter'
import { isPopupContentNavigationKey } from '../popup-keyboard-navigation'
import {
  subscribeNoPopupNavigation,
  usePopupNavigationStore,
  usePopupRowNavigation
} from '../popup-navigation-view-store'
import {
  folderBranchClass,
  folderCardClass,
  folderCountActiveClass,
  folderCountClass,
  folderMainClass,
  folderRowClass,
  folderTitleClass,
  getFolderDepthStyle
} from './popup-folder-tree-styles'
import type {
  PopupContentFolderRowViewModel,
  PopupContentViewModel,
  PopupFolderManagementViewModel
} from './PopupViewModels'
import type { PopupContentActionHandlers } from './PopupContent'

const paneClass =
  'popup-surface flex min-h-0 min-w-0 flex-col overflow-hidden border-0 bg-ds-surface-1'
const paneHeaderClass =
  'flex h-[42px] min-h-[42px] flex-none items-center justify-between gap-2 border-b border-ds-border-subtle px-[11px] text-xs font-semibold text-ds-text-primary'
const folderPaneHeaderClass = cx(paneHeaderClass, 'gap-1.5 px-[10px]')
const paneHeaderIconActionClass = [
  'inline-flex h-7 w-7 flex-none items-center justify-center rounded-ds-sm border border-transparent bg-transparent p-0 text-ds-text-secondary outline-none',
  'transition-[border-color,background-color,color,scale,opacity] duration-ds-fast ease-ds-standard',
  'hover:border-ds-border-hover hover:bg-ds-hover hover:text-ds-text-primary focus-visible:border-ds-border-hover focus-visible:bg-ds-hover focus-visible:text-ds-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1',
  'active:scale-[var(--ds-press-scale)] disabled:cursor-default disabled:opacity-40'
].join(' ')
const folderTreeClass =
  'popup-folder-tree ds-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-2 [scrollbar-gutter:stable]'
const folderFilterShellClass = [
  'popup-folder-filter group/filter relative flex h-7 min-h-7 w-full min-w-0 items-center gap-1 rounded-ds-sm border border-transparent bg-ds-text-primary/[0.055] ds-inset-menu pl-1.5 pr-1.5 data-[has-value=true]:pr-6 text-ds-text-primary',
  'shadow-[0_0_0_3px_transparent] transition-[background-color,border-color] duration-ds-fast ease-ds-standard',
  'hover:border-ds-border hover:bg-ds-text-primary/[0.085]',
  'focus-within:border-ds-border-hover focus-within:bg-ds-text-primary/[0.085] focus-within:shadow-[0_0_0_3px_var(--ds-accent-soft)]'
].join(' ')
const folderFilterIconClass =
  'pointer-events-none flex-none text-ds-text-muted transition-colors duration-ds-fast ease-ds-standard group-focus-within/filter:text-ds-text-secondary'
const folderFilterInputClass =
  'min-w-0 flex-auto self-stretch border-0 bg-transparent px-0 py-0 text-xs font-medium leading-[1.3] text-ds-text-primary outline-none placeholder:font-normal placeholder:text-ds-text-muted [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:hidden [&::-webkit-search-decoration]:appearance-none'
const folderFilterClearClass = [
  'absolute right-0.5 top-1/2 -translate-y-1/2 inline-flex h-5 w-5 flex-none items-center justify-center rounded-ds-xs border-0 bg-transparent p-0 text-ds-text-muted outline-none',
  'transition-[background-color,color,opacity,scale,visibility] [transition-behavior:allow-discrete] duration-ds-fast ease-ds-standard',
  'hover:bg-ds-active hover:text-ds-text-primary focus-visible:bg-ds-active focus-visible:text-ds-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1',
  'active:scale-[var(--ds-press-scale)]',
  'data-[visible=false]:invisible data-[visible=false]:pointer-events-none data-[visible=false]:opacity-0 data-[visible=false]:scale-95 motion-reduce:data-[visible=false]:scale-100'
].join(' ')
const folderCardDimmedClass = 'opacity-55 hover:opacity-100 focus-visible:opacity-100'
const folderCardDropOverClass =
  'border-ds-accent-line bg-ds-accent-soft text-ds-text-primary opacity-100'
const rootFolderBranchClass =
  'relative inline-grid h-2 w-2 flex-none place-items-center justify-self-center rounded-full border border-ds-text-muted/60 bg-transparent'

function handleFolderNavigationKeyDown(
  event: KeyboardEvent<HTMLElement>,
  handlers?: PopupContentActionHandlers
) {
  if (event.altKey || event.ctrlKey || event.metaKey || !isPopupContentNavigationKey(event.key)) {
    return
  }
  event.preventDefault()
  event.stopPropagation()
  handlers?.onKeyboardNavigate?.(event.key, event.repeat)
}

export function PopupFolderPane({
  activeIndex,
  collapsedPreference = false,
  filter,
  folderManagement,
  folderPaneRef,
  folderTreeRef,
  handlers,
  onCollapsedChange,
  tempExpandedForDrag = false,
  children
}: {
  activeIndex: number
  collapsedPreference?: boolean
  filter?: PopupContentViewModel['folderFilter']
  folderManagement?: PopupFolderManagementViewModel
  folderPaneRef?: RefObject<HTMLElement | null>
  folderTreeRef?: RefObject<HTMLDivElement | null>
  handlers?: PopupContentActionHandlers
  onCollapsedChange?: (collapsed: boolean) => void
  tempExpandedForDrag?: boolean
  children: ReactNode
}) {
  const treeScrollRef = useScrollAreaRef(folderTreeRef)
  const sidePanel = isSidePanelSurface()
  const [collapsed, setCollapsed] = useState(() => sidePanel && collapsedPreference)
  const navigation = usePopupNavigationStore()
  const getClosedSelection = useCallback(() => collapsed && navigation
    ? (navigation.getSnapshot().state.activeFolderIndex ?? -1) : -1, [collapsed, navigation])
  useSyncExternalStore(navigation?.subscribe || subscribeNoPopupNavigation, getClosedSelection, getClosedSelection)
  const currentIndex = navigation?.getSnapshot().state.activeFolderIndex ?? activeIndex
  const previousActiveIndexRef = useRef(activeIndex)
  const filterQuery = filter?.query || ''

  useEffect(() => {
    if (!sidePanel) {
      return
    }
    setCollapsed(collapsedPreference)
  }, [collapsedPreference, sidePanel])

  useLayoutEffect(() => {
    if (previousActiveIndexRef.current !== currentIndex && currentIndex >= 0 && collapsed && !collapsedPreference) {
      setCollapsed(false)
    }
    previousActiveIndexRef.current = currentIndex
  }, [collapsed, collapsedPreference, currentIndex])

  useLayoutEffect(() => {
    if (sidePanel && collapsed && filterQuery) {
      setCollapsed(false)
      onCollapsedChange?.(false)
    }
  }, [sidePanel, collapsed, filterQuery, onCollapsedChange])

  const effectiveCollapsed = sidePanel ? (tempExpandedForDrag ? false : collapsed) : false

  return (
    <aside
      ref={folderPaneRef}
      className={paneClass}
      aria-label="文件夹树"
      data-temp-expanded={tempExpandedForDrag ? 'true' : undefined}
      onKeyDownCapture={(event) => {
        if (effectiveCollapsed && !event.altKey && !event.ctrlKey && !event.metaKey &&
          (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          setCollapsed(false)
          onCollapsedChange?.(false)
        }
      }}
    >
      <header className={folderPaneHeaderClass}>
        {sidePanel ? (
          <Button
            className={cx(
              '-ml-1 inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-ds-sm px-2 text-left font-[inherit] outline-none transition-[background-color,color] duration-ds-fast ease-ds-standard focus-visible:shadow-ds-focus',
              effectiveCollapsed
                ? 'bg-transparent text-ds-text-secondary hover:bg-ds-hover hover:text-ds-text-primary'
                : 'bg-ds-active text-ds-text-primary'
            )}
            aria-label={effectiveCollapsed ? '展开文件夹列表' : '收起文件夹列表'}
            aria-expanded={!effectiveCollapsed}
            aria-controls="sidepanel-folder-tree"
            onClick={() => {
              previousActiveIndexRef.current = navigation?.getSnapshot().state.activeFolderIndex ?? activeIndex
              const nextCollapsed = !effectiveCollapsed
              setCollapsed(nextCollapsed)
              onCollapsedChange?.(nextCollapsed)
            }}
            unstyled
          >
            <Icon name={effectiveCollapsed ? 'Folder' : 'FolderOpen'} size={14} className="shrink-0" aria-hidden="true" />
            <span>文件夹</span>
          </Button>
        ) : <span className="shrink-0">全部文件夹</span>}
        <PopupFolderFilterField filter={filter} handlers={handlers} />
        <Button
          id="popup-create-folder-button"
          className={paneHeaderIconActionClass}
          type="button"
          aria-label="新建文件夹"
          title="在当前目录新建文件夹"
          disabled={!folderManagement?.canCreate}
          onClick={(event) => handlers?.onFolderCreate?.(folderManagement?.folderId || '', event.currentTarget)}
          unstyled
        >
          <Icon name="FolderPlus" size={14} aria-hidden="true" />
        </Button>
        <span className="sr-only" aria-live="polite" aria-atomic="true">
          {filter?.query ? `${filter.resultCount} 个匹配文件夹` : ''}
        </span>
      </header>
      <div
        className={folderTreeClass}
        role="tree"
        ref={treeScrollRef}
        id={sidePanel ? 'sidepanel-folder-tree' : undefined}
        hidden={sidePanel && effectiveCollapsed}
        inert={sidePanel && effectiveCollapsed}
      >
        {children}
      </div>
    </aside>
  )
}

function PopupFolderFilterField({
  filter,
  handlers
}: {
  filter?: PopupContentViewModel['folderFilter']
  handlers?: PopupContentActionHandlers
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const query = filter?.query || ''
  const focusRequestId = filter?.focusRequestId || 0

  useEffect(() => {
    if (!focusRequestId) {
      return
    }
    const frame = window.requestAnimationFrame(() => {
      const input = inputRef.current
      if (!input) {
        return
      }
      input.focus({ preventScroll: true })
      if (filter?.focusSelect) {
        input.select()
      }
    })
    return () => window.cancelAnimationFrame(frame)
  }, [filter?.focusSelect, focusRequestId])

  if (!filter) {
    return null
  }

  return (
    <label
      className={folderFilterShellClass}
      data-has-value={filter.clearVisible ? 'true' : 'false'}
      htmlFor={POPUP_FOLDER_FILTER_INPUT_ID}
    >
      <Icon name="Search" className={folderFilterIconClass} size={13} aria-hidden="true" />
      <Input
        ref={inputRef}
        id={POPUP_FOLDER_FILTER_INPUT_ID}
        className={folderFilterInputClass}
        type="text"
        role="searchbox"
        spellCheck={false}
        autoComplete="off"
        placeholder={filter.placeholder}
        aria-label={filter.ariaLabel}
        aria-keyshortcuts="Control+F Meta+F"
        value={query}
        onValueChange={(nextValue) => handlers?.onFolderFilterChange?.(nextValue)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
            return
          }
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            handlers?.onFolderFilterEscape?.()
            return
          }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            event.stopPropagation()
            handlers?.onFolderFilterMove?.(event.key === 'ArrowDown' ? 1 : -1, !query, event.repeat)
            return
          }
          if (event.key === 'Enter') {
            event.preventDefault()
            event.stopPropagation()
            handlers?.onFolderFilterApply?.()
          }
        }}
        unstyled
      />
      <Button
        className={folderFilterClearClass}
        data-visible={filter.clearVisible ? 'true' : 'false'}
        type="button"
        aria-label="清除文件夹筛选"
        aria-hidden={!filter.clearVisible}
        tabIndex={filter.clearVisible ? undefined : -1}
        onClick={() => handlers?.onFolderFilterClear?.()}
        unstyled
      >
        <Icon name="X" size={12} aria-hidden="true" />
      </Button>
    </label>
  )
}

export function PopupFolderRow({
  activeFolderRef,
  dropOver = false,
  handlers,
  onContextMenu,
  onFolderFilter,
  row
}: {
  activeFolderRef?: RefObject<HTMLDivElement | null>
  dropOver?: boolean
  handlers?: PopupContentActionHandlers
  onContextMenu?: (
    row: PopupContentFolderRowViewModel,
    clientX: number,
    clientY: number,
    triggerElement: HTMLElement | null
  ) => void
  onFolderFilter?: (folderId: string) => void
  row: PopupContentFolderRowViewModel
}) {
  const { active: keyboardActive } = usePopupRowNavigation('folders', row.index, Boolean(row.keyboardActive))
  const style = { '--depth': row.depth } as CSSProperties

  return (
    <div
      className={folderRowClass}
      data-folder-row-id={row.folderId}
      data-folder-root={row.root ? 'true' : undefined}
      data-drop-over={dropOver ? 'true' : undefined}
      data-popup-row-index={row.index}
      style={style}
      ref={keyboardActive ? activeFolderRef : undefined}
    >
      <Button
        className={cx(
          folderCardClass,
          row.dimmed ? folderCardDimmedClass : '',
          dropOver ? folderCardDropOverClass : ''
        )}
        type="button"
        role="treeitem"
        aria-label={`${row.title}，${row.countLabel} 个书签`}
        aria-expanded={row.expanded}
        aria-level={row.depth + 1}
        aria-selected={keyboardActive ? 'true' : 'false'}
        style={getFolderDepthStyle(row.depth)}
        aria-current={row.active ? 'page' : undefined}
        title={row.subtitle}
        onFocus={() => handlers?.onFolderFocus?.(row.index)}
        onKeyDown={(event) => {
          handleFolderNavigationKeyDown(event, handlers)
        }}
        onContextMenu={(event: ReactMouseEvent<HTMLButtonElement>) => {
          event.preventDefault()
          event.stopPropagation()
          onContextMenu?.(row, event.clientX, event.clientY, event.currentTarget)
        }}
        onClick={event => {
          // Transfer focus only on a completed click so arrow keys and F2
          // start from the folder that actually opened.
          event.currentTarget.focus({ preventScroll: true })
          onFolderFilter?.(row.root ? 'all' : row.folderId)
        }}
        unstyled
      >
        <span className={cx('popup-folder-branch', row.depth === 0 ? rootFolderBranchClass : folderBranchClass)} aria-hidden="true"></span>
        <span className={folderMainClass}>
          <span className={folderTitleClass}>{row.title}</span>
          <span className={cx(folderCountClass, row.active ? folderCountActiveClass : '')} title={`${row.countLabel} 个书签`}>
            {row.countLabel}
          </span>
        </span>
      </Button>
    </div>
  )
}

export const MemoPopupFolderRow = memo(PopupFolderRow)
