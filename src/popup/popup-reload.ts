import { rememberForReload } from '../shared/reload-state.js'
import { POPUP_FOLDER_FILTER_INPUT_ID } from './popup-folder-filter.js'
import { getPopupPrebootSearchInput } from './popup-preboot-input.js'
import type { PopupState } from './state.js'

interface BookmarkView {
  query: string
  filter: string
  folder: string | null
  expanded: string[]
  mainTop: number
  folderTop: number
  focus: 'search' | 'filter' | null
  start: number
  end: number
}

// The classic input script runs before the controller module. They share only
// this document's pending view, never the bookmark catalog or edit dialogs.
const startup = globalThis as typeof globalThis & {
  __curatorBookmarkView?: BookmarkView
  __curatorReadBookmarkView?: () => BookmarkView | undefined
}

export function installBookmarkReload(): void {
  const key = `curator-${document.documentElement.dataset.curatorSurface}-bookmark-view`
  const view = rememberForReload<BookmarkView>(key, () => {
    const pending = startup.__curatorBookmarkView
    const input = getPopupPrebootSearchInput()
    if (pending && input && input === document.activeElement && input.value !== pending.query) {
      return {
        ...pending,
        query: input.value.slice(0, 512),
        mainTop: 0,
        focus: 'search',
        start: input.selectionStart ?? 0,
        end: input.selectionEnd ?? 0
      }
    }
    return startup.__curatorReadBookmarkView?.() ?? pending
  })
  if (!view || typeof view.query !== 'string' || typeof view.filter !== 'string' ||
      !Array.isArray(view.expanded) || !view.expanded.every(id => typeof id === 'string')) return
  startup.__curatorBookmarkView = view
  const input = getPopupPrebootSearchInput()
  if (input && !input.value) {
    input.value = view.query
    if (view.focus === 'search') input.setSelectionRange(view.start, view.end)
  }
}

export function bindBookmarkReload(state: PopupState, embedded: boolean): void {
  if (!embedded && document.documentElement.dataset.curatorSurface !== 'popup') return
  startup.__curatorReadBookmarkView = () => {
    const root = document.getElementById('popup-root')
    if (!root) return
    const pending = startup.__curatorBookmarkView
    if (!state.rawTreeRoot && !pending) return
    const active = document.activeElement
    const focus = active?.id === POPUP_FOLDER_FILTER_INPUT_ID ? 'filter' : active?.id === 'search-input' ? 'search' : null
    const input = focus && active instanceof HTMLInputElement ? active : null
    if (pending && state.searchQuery === pending.query && state.folderFilterQuery === pending.filter &&
        state.selectedFolderFilterId === pending.folder) return pending
    return {
      query: state.searchQuery.slice(0, 512),
      filter: state.folderFilterQuery,
      folder: state.selectedFolderFilterId,
      expanded: [...state.expandedFolders],
      mainTop: root.querySelector('#popup-search-results')?.scrollTop ?? 0,
      folderTop: root.querySelector('.t-skel-content .popup-folder-tree')?.scrollTop ?? 0,
      focus,
      start: input?.selectionStart ?? 0,
      end: input?.selectionEnd ?? 0
    }
  }
  const view = startup.__curatorBookmarkView
  if (!view) return
  if (embedded) {
    state.searchQuery = view.query
    state.debouncedQuery = view.query.trim()
  }
  state.folderFilterQuery = view.filter
  state.selectedFolderFilterId = typeof view.folder === 'string' ? view.folder : null
  state.expandedFolders = new Set(view.expanded)
}

export function hasBookmarkReload(): boolean {
  return Boolean(startup.__curatorBookmarkView)
}

export function fillBookmarkPreview(root: HTMLElement): void {
  const view = startup.__curatorBookmarkView
  if (!view) return
  const search = root.querySelector<HTMLInputElement>('.popup-search-input')
  const filter = root.querySelector<HTMLInputElement>('.popup-folder-filter input')
  if (search) search.value = view.query
  if (filter) filter.value = view.filter
}

export function restoreBookmarkPosition(main: HTMLElement | null, folders: HTMLElement | null): void {
  const view = startup.__curatorBookmarkView
  if (!view || !main || !folders) return
  delete startup.__curatorBookmarkView
  const search = document.getElementById('search-input')
  const filter = document.getElementById(POPUP_FOLDER_FILTER_INPUT_ID)
  if (!(search instanceof HTMLInputElement) || search.value !== view.query) return
  if (filter instanceof HTMLInputElement && filter.value !== view.filter) return
  main.scrollTop = view.mainTop
  folders.scrollTop = view.folderTop
  if (document.activeElement !== search && document.activeElement !== document.body) return
  const target = view.focus === 'filter' ? filter : view.focus === 'search' ? search : null
  if (target instanceof HTMLInputElement && document.activeElement !== target) {
    target.focus({ preventScroll: true })
    target.setSelectionRange(view.start, view.end)
  }
}
