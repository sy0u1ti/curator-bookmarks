export interface PopupKeyboardFolderRowLike {
  folderId: string
  root?: boolean
}

export type PopupKeyboardPane = 'bookmarks' | 'folders'
export type PopupFolderPickerMode = 'edit' | 'move' | 'smart' | 'folder-create'

export function createPopupNavigationBatch(
  commit: () => void,
  post: (task: () => void) => void = queueMicrotask
) {
  let generation = 0
  let pending = false
  const cancel = () => { generation++; pending = false }
  return {
    schedule() {
      if (pending) return
      pending = true
      const ticket = ++generation
      post(() => {
        if (ticket !== generation) return
        pending = false
        commit()
      })
    },
    flush() { cancel(); commit() },
    cancel,
    get pending() { return pending }
  }
}

const folderPickerFocusHandlers = new WeakMap<HTMLElement, (edge: 'first' | 'last') => boolean>()

export function registerFolderPickerFocusHandler(
  container: HTMLElement,
  handler: (edge: 'first' | 'last') => boolean
): () => void {
  folderPickerFocusHandlers.set(container, handler)
  return () => { folderPickerFocusHandlers.delete(container) }
}

export interface PopupKeyboardTargetInfo {
  editable: boolean
  interactive: boolean
  mainSearchInput: boolean
}

export interface OptionsDocumentKeyboardTargetInfo {
  insidePopupRoot: boolean
  isDocumentSurface: boolean
  insideActiveBookmarksMain: boolean
  activeBookmarksNavLink: boolean
  editable: boolean
  interactive: boolean
}

export type OptionsDocumentKeydownScope =
  | 'ignore'
  | 'allow'
  | 'activate-bookmarks-from-nav'

const POPUP_CONTENT_NAVIGATION_KEYS = new Set([
  'ArrowDown',
  'ArrowUp',
  'ArrowLeft',
  'ArrowRight',
  'Enter',
  'Escape'
])

export function isPopupContentNavigationKey(key: string): boolean {
  return POPUP_CONTENT_NAVIGATION_KEYS.has(key)
}

export function getFolderPaneTreeRoot<Node>(currentRoot: Node | null, bookmarksBarNode: Node | null): Node | null {
  return bookmarksBarNode || currentRoot
}

export function getFolderPaneKeyboardIndex(
  rows: readonly PopupKeyboardFolderRowLike[],
  selectedFolderFilterId: string | null
): number {
  if (!rows.length) {
    return -1
  }

  const activeIndex = rows.findIndex((row) =>
    (!selectedFolderFilterId && row.root === true) ||
    (Boolean(selectedFolderFilterId) && row.folderId === selectedFolderFilterId)
  )

  return activeIndex >= 0 ? activeIndex : 0
}

export function getBookmarkPaneKeyboardIndex(activeResultIndex: number, bookmarkCount: number): number {
  const count = Math.max(0, Math.trunc(Number(bookmarkCount) || 0))
  if (count <= 0) {
    return -1
  }

  const index = Number.isFinite(activeResultIndex) ? Math.trunc(activeResultIndex) : -1
  return Math.max(0, Math.min(index, count - 1))
}

export function isBookmarkRowKeyboardActive(
  keyboardPane: PopupKeyboardPane,
  rowIndex: number,
  activeResultIndex: number
): boolean {
  return keyboardPane === 'bookmarks' && rowIndex === activeResultIndex
}

export function shouldDelegatePopupDocumentNavigation(
  key: string,
  target: PopupKeyboardTargetInfo
): boolean {
  if (target.mainSearchInput) {
    return key === 'ArrowLeft' || key === 'ArrowRight'
  }

  return target.editable || target.interactive
}

export function shouldFocusFolderFilterFromMainSearch(
  key: string,
  target: PopupKeyboardTargetInfo,
  query: string
): boolean {
  return key === 'ArrowLeft' && target.mainSearchInput && query.trim().length === 0
}

export function shouldBlurMainSearchForNavigation(
  key: string,
  target: PopupKeyboardTargetInfo
): boolean {
  return target.mainSearchInput && (key === 'ArrowDown' || key === 'ArrowUp')
}

export function resolveOptionsDocumentKeydownScope(
  key: string,
  target: OptionsDocumentKeyboardTargetInfo,
  modifiers: { altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean } = {}
): OptionsDocumentKeydownScope {
  if (target.insidePopupRoot || target.isDocumentSurface) {
    return 'allow'
  }

  if (target.insideActiveBookmarksMain && !target.editable && !target.interactive) {
    return 'allow'
  }

  const hasModifier = Boolean(
    modifiers.altKey || modifiers.ctrlKey || modifiers.metaKey || modifiers.shiftKey
  )
  if (
    target.activeBookmarksNavLink &&
    !hasModifier &&
    (key === 'ArrowDown' || key === 'ArrowUp')
  ) {
    return 'activate-bookmarks-from-nav'
  }

  return 'ignore'
}

export function getFolderPickerSelectSelector(mode: PopupFolderPickerMode): string {
  if (mode === 'move') {
    return '[data-select-folder]'
  }
  if (mode === 'smart') {
    return '[data-smart-select-folder]'
  }
  if (mode === 'folder-create') {
    return '[data-folder-create-select]'
  }
  return '[data-select-edit-folder]'
}

export function getEnabledFolderPickerOptions(
  container: HTMLElement | null,
  mode: PopupFolderPickerMode
): HTMLButtonElement[] {
  if (!container) {
    return []
  }

  return Array.from(container.querySelectorAll<HTMLButtonElement>(getFolderPickerSelectSelector(mode)))
    .filter((option) => !option.disabled && option.getAttribute('aria-disabled') !== 'true')
}

export function focusFolderPickerEdge(
  container: HTMLElement | null,
  mode: PopupFolderPickerMode,
  edge: 'first' | 'last'
): boolean {
  const focus = container ? folderPickerFocusHandlers.get(container) : undefined
  if (focus) return focus(edge)
  const options = getEnabledFolderPickerOptions(container, mode)
  const target = edge === 'last' ? options.at(-1) : options[0]
  if (!target) {
    return false
  }

  target.focus({ preventScroll: true })
  target.scrollIntoView({ block: 'nearest' })
  return true
}

export function getFolderPickerToggleSelector(mode: PopupFolderPickerMode): string {
  if (mode === 'move') {
    return '[data-toggle-move-folder]'
  }
  if (mode === 'smart') {
    return '[data-toggle-smart-folder]'
  }
  if (mode === 'folder-create') {
    return '[data-folder-create-toggle]'
  }
  return '[data-toggle-edit-folder]'
}

export function getNextFolderPickerFocusIndex(
  currentIndex: number,
  itemCount: number,
  key: string
): number {
  const count = Math.max(0, Math.trunc(Number(itemCount) || 0))
  if (count <= 0) {
    return -1
  }

  if (key === 'Home') {
    return 0
  }
  if (key === 'End') {
    return count - 1
  }

  const index = Number.isFinite(currentIndex) ? Math.trunc(currentIndex) : -1
  if (key === 'ArrowUp') {
    return index <= 0 ? count - 1 : index - 1
  }
  if (key === 'ArrowDown') {
    return index < 0 || index >= count - 1 ? 0 : index + 1
  }

  return index >= 0 && index < count ? index : 0
}
