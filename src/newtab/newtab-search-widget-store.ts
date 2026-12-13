import type { FocusEvent, FormEvent, KeyboardEvent } from 'react'
import type { NewtabOpenTabsLensView } from './open-tabs-search.js'
import type { SearchAutocompleteIconName } from '../shared/search-autocomplete.js'
import { createUiViewStoreSlice, useUiViewStoreSlice } from '../shared/ui-view-store.js'

const noop = () => undefined

export interface SearchWidgetButtonState {
  ariaLabel: string
  label: string
  title: string
}

export interface SearchWidgetNaturalButtonState extends SearchWidgetButtonState {
  active: boolean
  fallback: boolean
  pending: boolean
}

export interface SearchWidgetShellState {
  ariaLabel: string
  autoVerticalCenter: boolean
  backgroundAlpha: string
  height: number
  inputAriaLabel: string
  layoutReady: boolean
  offsetY: number
  placeholder: string
  width: number
}

export interface SearchWidgetButtonStates {
  natural: SearchWidgetNaturalButtonState
}

export interface SearchWidgetPanelState {
  panelVisible: boolean
  suggestionsVisible: boolean
}

export interface SearchWidgetActionState {
  canSubmit: boolean
  hasInputValue: boolean
}

export function createSearchWidgetActionState(value: string): SearchWidgetActionState {
  return {
    canSubmit: Boolean(value.trim()),
    hasInputValue: Boolean(value)
  }
}

export interface SearchWidgetComboboxState {
  activeDescendantId: string
  expanded: boolean
}

export interface SearchWidgetInteractionState {
  onClear: () => void
  onInputCursorChange?: () => void
  onInputFocus: () => void
  onInputInput: () => void
  onInputCompositionChange?: (composing: boolean) => void
  onInputKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void
  onRootBlur: (event: FocusEvent<HTMLDivElement>) => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  onToggleNatural: () => void
}

export interface SearchChipViewModel {
  kind: string
  label: string
  onRemove?: () => void
  value?: string
}

export interface SearchSuggestionViewModel {
  active: boolean
  alias?: string
  ariaLabel: string
  command: boolean
  compact?: boolean
  count?: number
  elementId: string
  highlightTerm?: string
  icon?: SearchAutocompleteIconName
  id: string
  mark: string
  meta: string
  onSelect: () => void
  swatchColor?: string
  title: string
}

export type SearchHintState =
  | { type: 'empty' }
  | { type: 'text'; text: string }
  | { type: 'webFallback'; ariaLabel: string; label: string; onSelect: () => void; title: string }

export interface NewtabSearchWidgetNodes {
  input: HTMLInputElement | null
  slot: HTMLElement | null
}

export interface NewtabSearchWidgetView {
  action: SearchWidgetActionState
  buttons: SearchWidgetButtonStates
  chips: SearchChipViewModel[]
  combobox: SearchWidgetComboboxState
  hint: SearchHintState
  interactions: SearchWidgetInteractionState
  onNodesChange?: (nodes: NewtabSearchWidgetNodes) => void
  openTabsLens?: NewtabOpenTabsLensView | null
  panel: SearchWidgetPanelState
  sectionLabel: string
  shell: SearchWidgetShellState
  suggestions: SearchSuggestionViewModel[]
  suggestionsPending?: boolean
  webSearchEnabled: boolean
  webSearchError: string
}

const searchWidgetStore = createUiViewStoreSlice<NewtabSearchWidgetView | null>(
  'newtab',
  'search-widget',
  null
)
let searchWidgetNodes: NewtabSearchWidgetNodes = createEmptySearchWidgetNodes()

export function createDefaultSearchWidgetInteractionState(): SearchWidgetInteractionState {
  return {
    onClear: noop,
    onInputFocus: noop,
    onInputInput: noop,
    onInputKeyDown: noop,
    onRootBlur: noop,
    onSubmit: (event) => {
      event.preventDefault()
    },
    onToggleNatural: noop
  }
}

export function createEmptySearchWidgetNodes(): NewtabSearchWidgetNodes {
  return {
    input: null,
    slot: null
  }
}

export function dispatchNewtabSearchWidgetView(view: NewtabSearchWidgetView | null): void {
  searchWidgetStore.setState(view)
  if (!view) {
    setNewtabSearchWidgetNodes(createEmptySearchWidgetNodes())
  }
}

export function patchNewtabSearchWidgetView(patch: Partial<NewtabSearchWidgetView>): void {
  const searchWidgetView = searchWidgetStore.getState()
  if (!searchWidgetView) {
    return
  }

  searchWidgetStore.setState({
    ...searchWidgetView,
    suggestionsPending: patch.suggestions ? false : searchWidgetView.suggestionsPending,
    ...patch
  })
}

export function getNewtabSearchWidgetView(): NewtabSearchWidgetView | null {
  return searchWidgetStore.getState()
}

export function setNewtabSearchWidgetNodes(nodes: NewtabSearchWidgetNodes): void {
  searchWidgetNodes = { ...nodes }
}

export function getNewtabSearchWidgetNodes(): NewtabSearchWidgetNodes {
  return searchWidgetNodes
}

export function useNewtabSearchWidgetView(): NewtabSearchWidgetView | null {
  return useUiViewStoreSlice(searchWidgetStore)
}
