import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Icon } from '../../ui/icons/Icon'
import { getEventTransitionOrigin, useThemePreference } from '../../shared/theme'
import { Button } from '../../ui/base/Button'
import { Tooltip } from '../../ui/base/Tooltip'
import { Input } from '../../ui/base/Input'
import {
  dispatchPopupChromeAction,
  usePopupChromeView,
  usePopupQuicklinkView,
  usePopupSearchAutocompleteSource,
  usePopupSearchChips,
  usePopupSearchFocusRequest
} from '../popup-controller-store'
import {
  applySearchAutocompleteItem,
  getSearchAutocompleteSuggestions,
  parseActiveSearchSyntaxToken,
  type SearchAutocompleteItem
} from '../../shared/search-autocomplete'
import {
  getPopupSearchAutocompleteOptionId,
  POPUP_SEARCH_AUTOCOMPLETE_ID,
  PopupSearchAutocomplete
} from './PopupSearchAutocomplete'
import {
  applyPopupPrebootSnapshotToInput,
  completePopupPrebootSearchAdoption,
  getPopupPrebootSearchAdoptionQuery,
  hasPopupPrebootSearchShell,
  hidePopupPrebootSearchShell,
  POPUP_PREBOOT_SHELL_ID,
  readPopupPrebootSearchSnapshot
} from '../popup-preboot-input'
import { PopupSearchChips } from './PopupSearchChips'
import { PopupQuicklinkBar } from './PopupQuicklinkBar'
import { PopupInboxPill, usePopupInboxPendingCount } from './PopupInboxBar'
import { PopupReadLaterPill } from './PopupReadLaterBar'
import { usePopupInboxOpen } from '../popup-inbox-state'
import { usePopupOpenTabsOpen } from '../popup-open-tabs-state'
import { usePopupReadLaterOpen, usePopupReadLaterUnreadCount } from '../popup-read-later-state'
import { PopupOpenTabsTrigger } from './PopupOpenTabsPanel'
import { PopupKeyboardHelpButton, PopupWorkspaceTools } from './PopupWorkspaceTools'
import { useModifierHoldReveal } from '../../ui/motion/useModifierHoldReveal'
import { useHorizontalRailOverflow } from '../../ui/motion/useHorizontalRailOverflow'
import { isPopupSyncOpen } from '../popup-sync-state'
import { resolveOptionsDocumentKeydownScope } from '../popup-keyboard-navigation'
import { isPopupKeyboardHelpOpen, usePopupSearchInputAria } from '../popup-workspace-state'

let searchHelpPopoverPromise: Promise<{
  default: (typeof import('./PopupSearchHelpPopover'))['PopupSearchHelpPopover']
}> | null = null

function loadPopupSearchHelpPopoverModule() {
  searchHelpPopoverPromise ||= import('./PopupSearchHelpPopover').then((module) => ({
    default: module.PopupSearchHelpPopover
  }))
  return searchHelpPopoverPromise
}

const LazyPopupSearchHelpPopover = lazy(loadPopupSearchHelpPopoverModule)
const searchHelpToggleClass = 'w-8 min-w-8 !p-0'
const searchChipsRowClass = 'flex h-[26px] min-h-[26px] max-h-[26px] items-center gap-1.5 overflow-visible'
const searchChipsScrollRailClass = 'curator-scroll-rail-fade flex h-[26px] min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden @max-[420px]/popup:gap-1'

const heroBaseClass =
  'hero relative z-[5] -mx-3.5 flex h-[37px] min-h-[37px] flex-[0_0_37px] items-center overflow-visible border-0 bg-transparent px-3.5 @max-[520px]/popup:-mx-2.5 @max-[520px]/popup:px-2.5'
const heroBrandClass =
  'hero-brand flex min-w-0 flex-none items-center justify-start gap-2.5'
const heroMarkClass =
  'hero-mark relative block h-[27px] w-[27px] flex-none overflow-hidden rounded-ds-sm bg-ds-page shadow-none'
const heroLogoClass =
  'hero-logo block h-full w-full object-cover'
const heroCopyClass =
  'hero-copy flex min-w-0 flex-1 flex-col gap-px'
const heroEyebrowClass =
  'hero-eyebrow m-0 text-xs font-medium leading-4 text-ds-text-secondary'
const heroTitleRowClass =
  'hero-title-row flex min-w-0 items-center gap-[5px]'
const heroActionsClass =
  'hero-actions inline-flex items-center gap-1'
const heroSettingsButtonClass = 'hero-settings-button shrink-0'
const commandPanelBaseClass = 'grid gap-2'
const commandPanelDefaultClass =
  'flex-none'
const commandPanelSmartClass =
  'min-h-0 flex-auto grid-rows-[minmax(0,1fr)] border-0 bg-transparent p-0'
const searchBlockClass = 'relative flex flex-col gap-2'
const searchShellClass = [
  'popup-search-shell group/search flex h-10 min-h-10 w-full cursor-text items-center gap-2 popup-surface border-0 bg-ds-surface-2 py-0 pl-3 pr-1 text-ds-text-primary @max-[520px]/popup:flex-wrap @max-[520px]/popup:items-stretch @max-[520px]/popup:py-1.5 @max-[520px]/popup:pl-2.5',
  // The focus ring is an inset shadow so it grows inward from the edge instead of popping in.
  'shadow-[inset_0_0_0_0_transparent] transition-[background-color,box-shadow] duration-ds-standard ease-ds-standard data-[focus-handoff=true]:transition-none',
  'hover:bg-ds-hover',
  'focus-within:bg-ds-hover focus-within:shadow-[inset_0_0_0_3px_var(--ds-accent-soft)]'
].join(' ')
const searchIconClass =
  'pointer-events-none flex-none text-ds-text-muted transition-colors duration-ds-fast ease-ds-standard group-focus-within/search:text-ds-text-secondary'
const searchInputClass =
  'popup-search-input min-w-0 flex-auto self-stretch border-0 bg-transparent pl-1 pr-0.5 py-0 text-[14px] font-normal leading-[1.4] tracking-normal text-ds-text-primary outline-none placeholder:text-ds-text-muted @max-[520px]/popup:min-h-8 [font-optical-sizing:auto] [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:hidden [&::-webkit-search-decoration]:appearance-none'
const clearSearchButtonClass = [
  'inline-flex h-8 w-8 flex-none items-center justify-center rounded-ds-sm border-0 bg-transparent p-0 text-ds-text-muted outline-none',
  'transition-[background-color,color,opacity,scale,visibility] [transition-behavior:allow-discrete] duration-ds-fast ease-ds-standard',
  'hover:bg-ds-active hover:text-ds-text-primary',
  'focus-visible:bg-ds-active focus-visible:text-ds-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ds-focus focus-visible:outline-offset-1',
  'active:scale-[var(--ds-press-scale)]',
  'data-[visible=false]:invisible data-[visible=false]:pointer-events-none data-[visible=false]:opacity-0 data-[visible=false]:scale-95 motion-reduce:data-[visible=false]:scale-100'
].join(' ')
const semanticSearchBaseClass = [
  'relative inline-flex h-8 w-[76px] min-w-[76px] flex-none items-center justify-center gap-[5px] whitespace-nowrap rounded-ds-sm border-0 px-3.5 text-xs font-medium tracking-[0.01em] @max-[520px]/popup:h-8 @max-[520px]/popup:px-2.5',
  'transition-[background-color,color,box-shadow,scale] duration-ds-fast ease-ds-standard',
  'focus-visible:[outline:3px_solid_var(--ds-accent-soft)] focus-visible:outline-offset-0',
  'active:scale-[var(--ds-press-scale)]'
].join(' ')
const semanticSearchDefaultClass =
  'bg-transparent text-ds-text-secondary hover:bg-ds-hover hover:text-ds-text-primary focus-visible:bg-ds-hover focus-visible:text-ds-text-primary'
const semanticSearchNotConfiguredClass =
  'bg-transparent text-ds-text-muted hover:bg-ds-hover hover:text-ds-text-secondary focus-visible:bg-ds-hover focus-visible:text-ds-text-secondary'
const semanticSearchActiveClass =
  'bg-ds-accent text-ds-accent-contrast hover:bg-ds-accent-hover hover:text-ds-accent-contrast focus-visible:bg-ds-accent-hover focus-visible:text-ds-accent-contrast'
const semanticSearchFallbackClass =
  'bg-ds-warning-soft text-ds-warning-text hover:bg-ds-warning/25 hover:text-ds-warning-text focus-visible:bg-ds-warning/25 focus-visible:text-ds-warning-text'
const semanticSearchPendingDotClass =
  'h-1.5 w-1.5 rounded-full bg-current animate-[cb-search-pulse_1s_var(--ds-ease-standard)_infinite] motion-reduce:animate-none'

function adoptPrebootSearchWhenReady(input: HTMLInputElement | null, adopt: () => boolean) {
  if (adopt()) {
    return
  }

  // The React root starts hidden, so it cannot take keyboard focus yet.
  // Keep the preboot input live until revealing the root makes handoff possible.
  const root = input?.closest('#popup-root')
  if (!root) {
    return
  }
  const observer = new MutationObserver(() => {
    if (adopt()) {
      observer.disconnect()
    }
  })
  observer.observe(root, { attributes: true, attributeFilter: ['data-popup-ready'] })
  return () => observer.disconnect()
}

// The preboot shell is already painted focused, so taking over its focus must
// not replay the ring entrance; later focus changes keep the transition.
function adoptPrebootFocusWithoutRingEntrance(input: HTMLInputElement): boolean {
  const shell = input.closest<HTMLElement>('.popup-search-shell')
  shell?.setAttribute('data-focus-handoff', 'true')
  const adopted = completePopupPrebootSearchAdoption(input)
  if (shell) {
    // Commit the focused style before transitions come back.
    void shell.offsetWidth
    window.requestAnimationFrame(() => shell.removeAttribute('data-focus-handoff'))
  }
  return adopted
}

/**
 * True when focus is on a real popup control rather than the document body or
 * the preboot search shell. The startup focus handoff must respect it.
 */
function hasUserFocusedPopupControl(searchInput: HTMLInputElement | null): boolean {
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || active === document.body) {
    return false
  }
  if (active === searchInput) {
    return false
  }
  return !active.closest(`#${POPUP_PREBOOT_SHELL_ID}`)
}

function usePopupSearchInput(query: string, smartActive: boolean, disableInitialAutoFocus = false) {
  const searchFocusRequest = usePopupSearchFocusRequest()
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const initialSearchFocusAppliedRef = useRef(false)
  const prebootAdoptedRef = useRef(false)

  const focusSearchInputElement = useCallback((select = false) => {
    const input = searchInputRef.current
    if (!input) {
      return
    }

    input.focus({ preventScroll: true })
    if (select) {
      input.select()
    }
  }, [])

  const adoptPrebootSearchInput = useCallback(() => {
    const input = searchInputRef.current
    if (!input || prebootAdoptedRef.current || !hasPopupPrebootSearchShell()) {
      return true
    }

    const snapshot = readPopupPrebootSearchSnapshot()
    const nextQuery = getPopupPrebootSearchAdoptionQuery(snapshot, query)
    const nextSnapshot = { ...snapshot, value: nextQuery }
    applyPopupPrebootSnapshotToInput(input, nextSnapshot)

    if (nextQuery !== query) {
      dispatchPopupChromeAction('search-change', nextQuery)
      return false
    }

    // The user may already have reached another control (for example the folder
    // filter) in the frame between the popup becoming visible and this handoff.
    // Adopting the shell must never pull focus back out of it.
    if (hasUserFocusedPopupControl(input)) {
      hidePopupPrebootSearchShell()
      prebootAdoptedRef.current = true
      return true
    }

    prebootAdoptedRef.current = adoptPrebootFocusWithoutRingEntrance(input)
    return prebootAdoptedRef.current
  }, [query])

  useLayoutEffect(() => {
    if (disableInitialAutoFocus || smartActive || initialSearchFocusAppliedRef.current || hasPopupPrebootSearchShell()) {
      return
    }
    // The folder filter lives inside the pane the user may already have
    // reached; autofocus must never pull them back out of it.
    if (hasUserFocusedPopupControl(searchInputRef.current)) {
      initialSearchFocusAppliedRef.current = true
      return
    }

    initialSearchFocusAppliedRef.current = true
    focusSearchInputElement()
  }, [disableInitialAutoFocus, focusSearchInputElement, smartActive])

  useEffect(() => {
    if (!smartActive || prebootAdoptedRef.current) {
      return
    }

    hidePopupPrebootSearchShell()
    prebootAdoptedRef.current = true
  }, [smartActive])

  useLayoutEffect(() => {
    if (smartActive || prebootAdoptedRef.current || !hasPopupPrebootSearchShell()) {
      return
    }

    return adoptPrebootSearchWhenReady(searchInputRef.current, adoptPrebootSearchInput)
  }, [adoptPrebootSearchInput, smartActive])

  useEffect(() => {
    if (!searchFocusRequest.id) {
      return
    }

    if (!adoptPrebootSearchInput()) {
      return
    }

    const focusFrame = window.requestAnimationFrame(() => {
      focusSearchInputElement(searchFocusRequest.select)
    })
    return () => window.cancelAnimationFrame(focusFrame)
  }, [adoptPrebootSearchInput, focusSearchInputElement, searchFocusRequest])

  return searchInputRef
}

function PopupSearchChipsScrollRail({ contentKey }: { contentKey: string }) {
  const railRef = useRef<HTMLDivElement | null>(null)
  useHorizontalRailOverflow(railRef, contentKey)
  return (
    <div ref={railRef} className={searchChipsScrollRailClass}>
      <PopupSearchChips />
    </div>
  )
}

export function PopupChromeHost({
  children,
  embedded,
  smartActive = false
}: {
  children?: ReactNode
  embedded?: 'options'
  smartActive?: boolean
}) {
  const isEmbeddedOptions = embedded === 'options'
  const state = usePopupChromeView()
  const quicklinkOpen = Boolean(usePopupQuicklinkView())
  const searchChips = usePopupSearchChips()
  const searchChipsKey = searchChips.map((chip) => chip.kind + ':' + chip.label).join('|')
  const autocompleteSource = usePopupSearchAutocompleteSource()
  const inboxPendingCount = usePopupInboxPendingCount()
  const inboxOpen = usePopupInboxOpen()
  const readLaterUnreadCount = usePopupReadLaterUnreadCount()
  const readLaterOpen = usePopupReadLaterOpen()
  const openTabsOpen = usePopupOpenTabsOpen()
  const showSearchMetaRow =
    searchChips.length > 0 ||
    inboxPendingCount > 0 ||
    inboxOpen ||
    readLaterUnreadCount > 0 ||
    readLaterOpen
  const searchAria = usePopupSearchInputAria(state.search.query)
  const searchInputRef = usePopupSearchInput(state.search.query, smartActive, isEmbeddedOptions)

  useModifierHoldReveal({
    enabled: !smartActive && !quicklinkOpen,
    resolveTarget: () => document.getElementById('popup-app-shell'),
    isBlocked: () => {
      if (isPopupSyncOpen() || isPopupKeyboardHelpOpen()) return true
      if (isEmbeddedOptions) {
        if (document.getElementById('options-mobile-navigation')?.getAttribute('aria-hidden') === 'false') {
          return true
        }
        const active = document.activeElement
        if (active instanceof Element) {
          const editable =
            (active instanceof HTMLElement && active.isContentEditable) ||
            Boolean(active.closest('input, textarea, select, [role="textbox"], [contenteditable=""], [contenteditable="true"]'))
          const interactive =
            editable ||
            Boolean(active.closest('button, a, summary, [role="button"], [role="link"], [role="menuitem"], [role="option"], [role="tab"]'))
          const scope = resolveOptionsDocumentKeydownScope(
            'o',
            {
              insidePopupRoot: Boolean(active.closest('#popup-root')),
              isDocumentSurface: active === document.body || active === document.documentElement,
              insideActiveBookmarksMain: active.closest('#options-main')?.getAttribute('data-section-key') === 'bookmarks',
              activeBookmarksNavLink: Boolean(
                active.closest('aside[aria-label="设置导航"] a[data-options-section="bookmarks"][aria-current="page"]')
              ),
              editable,
              interactive
            },
            { altKey: true }
          )
          if (scope !== 'allow') return true
        }
      }
      const input = searchInputRef.current
      if (!input || !input.isConnected || input.closest('[hidden]')) return true
      const rect = input.getBoundingClientRect()
      return rect.width <= 0 || rect.height <= 0
    }
  })
  const [searchFocused, setSearchFocused] = useState(false)
  const [searchCursor, setSearchCursor] = useState(() => state.search.query.length)
  const [activeAutocompleteIndex, setActiveAutocompleteIndex] = useState(0)
  const [dismissedTokenKey, setDismissedTokenKey] = useState('')
  const searchComposingRef = useRef(false)
  const lastLocalInputQueryRef = useRef(state.search.query)
  const pendingSelectionRef = useRef<{ query: string; cursor: number } | null>(null)

  useLayoutEffect(() => {
    const pending = pendingSelectionRef.current
    const input = searchInputRef.current
    if (pending && input && state.search.query === pending.query) {
      pendingSelectionRef.current = null
      lastLocalInputQueryRef.current = state.search.query
      input.focus({ preventScroll: true })
      input.setSelectionRange(pending.cursor, pending.cursor)
      return
    }
    if (state.search.query === lastLocalInputQueryRef.current) return
    lastLocalInputQueryRef.current = state.search.query
    const nextLength = state.search.query.length
    setSearchCursor(nextLength)
    const trailing = parseActiveSearchSyntaxToken(state.search.query, nextLength)
    setDismissedTokenKey(trailing && trailing.query.length > 0 ? trailing.key : '')
    if (input && document.activeElement === input) {
      input.setSelectionRange(nextLength, nextLength)
    }
  }, [searchInputRef, state.search.query])

  const autocomplete = useMemo(() => {
    if (!searchFocused || quicklinkOpen || inboxOpen || openTabsOpen || readLaterOpen) {
      return { active: null, items: [] as SearchAutocompleteItem[] }
    }
    return getSearchAutocompleteSuggestions(state.search.query, searchCursor, autocompleteSource)
  }, [autocompleteSource, inboxOpen, openTabsOpen, quicklinkOpen, readLaterOpen, searchCursor, searchFocused, state.search.query])

  const activeTokenKey = autocomplete.active?.key || ''
  useEffect(() => {
    setActiveAutocompleteIndex(0)
  }, [activeTokenKey])

  const autocompleteOpen = Boolean(
    autocomplete.active &&
    autocomplete.items.length > 0 &&
    dismissedTokenKey !== activeTokenKey
  )
  const safeAutocompleteIndex = autocompleteOpen
    ? Math.min(activeAutocompleteIndex, autocomplete.items.length - 1)
    : 0

  const handleSelectAutocompleteItem = useCallback((item: SearchAutocompleteItem) => {
    if (!autocomplete.active) return
    const { nextQuery, nextCursor } = applySearchAutocompleteItem(state.search.query, autocomplete.active, item)
    lastLocalInputQueryRef.current = nextQuery
    setDismissedTokenKey('')
    setActiveAutocompleteIndex(0)
    setSearchCursor(nextCursor)
    pendingSelectionRef.current = { query: nextQuery, cursor: nextCursor }
    dispatchPopupChromeAction('apply-search-query', nextQuery)
  }, [autocomplete.active, state.search.query])

  const syncSearchCursorFromInput = useCallback((input: HTMLInputElement | null, fallbackLength?: number) => {
    const fallback = typeof fallbackLength === 'number' ? fallbackLength : (input?.value.length ?? 0)
    setSearchCursor(input?.selectionStart ?? fallback)
  }, [])

  const handleSearchInputKeyDown = useCallback((event: KeyboardEvent<HTMLInputElement>) => {
    if (searchComposingRef.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
    if (!autocompleteOpen || !autocomplete.active) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      setActiveAutocompleteIndex((current) => (current + delta + autocomplete.items.length) % autocomplete.items.length)
      return
    }
    if (event.key === 'Tab' || (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey)) {
      const selected = autocomplete.items[safeAutocompleteIndex]
      if (!selected) return
      event.preventDefault()
      event.stopPropagation()
      handleSelectAutocompleteItem(selected)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setDismissedTokenKey(autocomplete.active.key)
    }
  }, [autocomplete.active, autocomplete.items, autocompleteOpen, handleSelectAutocompleteItem, safeAutocompleteIndex])

  const effectiveSearchAria = autocompleteOpen
    ? {
        ...searchAria,
        role: 'combobox' as const,
        'aria-autocomplete': 'list' as const,
        'aria-expanded': true,
        'aria-controls': POPUP_SEARCH_AUTOCOMPLETE_ID,
        'aria-activedescendant': getPopupSearchAutocompleteOptionId(safeAutocompleteIndex)
      }
    : searchAria

  const commandPanelClassName = [
    commandPanelBaseClass,
    smartActive ? commandPanelSmartClass : commandPanelDefaultClass
  ].join(' ')
  const naturalSearchToneClass = state.search.fallback
    ? semanticSearchFallbackClass
    : state.search.pressed
      ? semanticSearchActiveClass
      : state.search.notConfigured
        ? semanticSearchNotConfiguredClass
        : semanticSearchDefaultClass
  const naturalSearchClassName = [
    semanticSearchBaseClass,
    naturalSearchToneClass
  ].join(' ')

  return (
    <>
      {isEmbeddedOptions ? null : (
        <header className={[heroBaseClass, smartActive ? 'justify-center' : 'justify-between'].join(' ')}>
          <div className={heroBrandClass}>
            <div className={heroMarkClass} aria-hidden="true">
              <img className={heroLogoClass} src="../assets/icon128.png" alt="" />
            </div>
            <div className={heroCopyClass}>
              <p className={heroEyebrowClass} hidden>Chrome Bookmark Manager</p>
              <div className={heroTitleRowClass} />
            </div>
          </div>
          {smartActive ? null : (
            <div className={heroActionsClass}>
              <PopupOpenTabsTrigger />
              <SearchHelpControl />
              <PopupThemeToggleButton />
              <PopupWorkspaceTools />
              <Tooltip content="打开设置页" side="bottom">
                <Button
                  id="open-settings"
                  className={heroSettingsButtonClass}
                  size="sm"
                  variant="ghost"
                  type="button"
                  aria-label="打开设置页"
                  onClick={() => dispatchPopupChromeAction('open-settings')}
                >
                  <Icon name="Settings" size={15} aria-hidden="true" />
                  <span>设置</span>
                </Button>
              </Tooltip>
            </div>
          )}
        </header>
      )}

      <section className={commandPanelClassName} aria-label="书签搜索与操作">
        {smartActive ? null : (
          <section className={searchBlockClass} aria-label="搜索书签">
            {isEmbeddedOptions ? (
              <div className="options-bookmarks-toolbar">
                <div className="options-bookmarks-heading">
                  <h2 className="m-0 truncate text-[20px] font-semibold leading-none tracking-[-0.025em] text-ds-text-primary">
                    书签管理
                  </h2>
                </div>
                <div className="options-bookmarks-search-stage relative">
                  <div className="flex min-w-0 items-center gap-2" inert={quicklinkOpen || undefined} aria-hidden={quicklinkOpen || undefined}>
                    <div className="relative min-w-0 flex-1">
                    <label className={searchShellClass} htmlFor="search-input">
                      <Icon name="Search" className={searchIconClass} size={16} aria-hidden="true" />
                      <Input
                        ref={searchInputRef}
                        id="search-input"
                        className={searchInputClass}
                        type="text"
                        {...effectiveSearchAria}
                        spellCheck={false}
                        autoComplete="off"
                        placeholder={state.search.placeholder}
                        aria-label={state.search.ariaLabel}
                        value={state.search.query}
                        onFocus={(event) => {
                          setSearchFocused(true)
                          syncSearchCursorFromInput(event.currentTarget)
                        }}
                        onBlur={() => setSearchFocused(false)}
                        onSelect={(event) => syncSearchCursorFromInput(event.currentTarget)}
                        onClick={(event) => syncSearchCursorFromInput(event.currentTarget)}
                        onKeyUp={(event) => syncSearchCursorFromInput(event.currentTarget)}
                        onCompositionStart={() => { searchComposingRef.current = true }}
                        onCompositionEnd={(event) => {
                          searchComposingRef.current = false
                          syncSearchCursorFromInput(event.currentTarget)
                        }}
                        onKeyDown={handleSearchInputKeyDown}
                        onValueChange={(nextValue) => {
                          lastLocalInputQueryRef.current = nextValue
                          setSearchFocused(true)
                          setDismissedTokenKey('')
                          syncSearchCursorFromInput(searchInputRef.current, nextValue.length)
                          dispatchPopupChromeAction('search-change', nextValue)
                        }}
                        unstyled
                      />
                      <Button
                        id="clear-search"
                        className={clearSearchButtonClass}
                        data-visible={state.search.clearVisible ? 'true' : 'false'}
                        type="button"
                        aria-label="清空搜索"
                        aria-hidden={!state.search.clearVisible}
                        tabIndex={state.search.clearVisible ? undefined : -1}
                        onClick={() => dispatchPopupChromeAction('clear-search')}
                        unstyled
                      >
                        <Icon name="X" size={14} aria-hidden="true" />
                      </Button>
                      <Button
                        id="natural-search-toggle"
                        className={naturalSearchClassName}
                        type="button"
                        aria-label="语义搜索"
                        aria-pressed={state.search.pressed}
                        title={state.search.title}
                        onClick={(event) => dispatchPopupChromeAction('toggle-natural-search', undefined, event.currentTarget)}
                        unstyled
                      >
                        {state.search.pending ? <span className={semanticSearchPendingDotClass} aria-hidden="true" /> : null}
                        {state.search.label}
                      </Button>
                    </label>
                    </div>
                    <div className="inline-flex shrink-0 items-center gap-1">
                      <PopupOpenTabsTrigger />
                      <SearchHelpControl />
                      <PopupKeyboardHelpButton />
                    </div>
                  </div>
                  <div className={showSearchMetaRow ? searchChipsRowClass : 'hidden'} hidden={!showSearchMetaRow} inert={quicklinkOpen || undefined} aria-hidden={quicklinkOpen || undefined}>
                    <PopupSearchChipsScrollRail contentKey={(showSearchMetaRow ? '1:' : '0:') + searchChipsKey} />
                    <div className="ml-auto flex shrink-0 items-center gap-1 empty:hidden">
                      <PopupReadLaterPill />
                      <PopupInboxPill />
                    </div>
                  </div>
                  <PopupSearchAutocomplete
                    open={autocompleteOpen}
                    items={autocomplete.items}
                    activeIndex={safeAutocompleteIndex}
                    onActiveIndexChange={setActiveAutocompleteIndex}
                    onSelect={handleSelectAutocompleteItem}
                  />
                  <PopupQuicklinkBar />
                </div>
              </div>
            ) : (
              <>
                <div className="relative min-w-0" inert={quicklinkOpen || undefined} aria-hidden={quicklinkOpen || undefined}>
                  <label className={searchShellClass} htmlFor="search-input">
                    <Icon name="Search" className={searchIconClass} size={16} aria-hidden="true" />
                    <Input
                      ref={searchInputRef}
                      id="search-input"
                      className={searchInputClass}
                      type="text"
                      {...effectiveSearchAria}
                      spellCheck={false}
                      autoComplete="off"
                      placeholder={state.search.placeholder}
                      aria-label={state.search.ariaLabel}
                      value={state.search.query}
                      onFocus={(event) => {
                        setSearchFocused(true)
                        syncSearchCursorFromInput(event.currentTarget)
                      }}
                      onBlur={() => setSearchFocused(false)}
                      onSelect={(event) => syncSearchCursorFromInput(event.currentTarget)}
                      onClick={(event) => syncSearchCursorFromInput(event.currentTarget)}
                      onKeyUp={(event) => syncSearchCursorFromInput(event.currentTarget)}
                      onCompositionStart={() => { searchComposingRef.current = true }}
                      onCompositionEnd={(event) => {
                        searchComposingRef.current = false
                        syncSearchCursorFromInput(event.currentTarget)
                      }}
                      onKeyDown={handleSearchInputKeyDown}
                      onValueChange={(nextValue) => {
                        lastLocalInputQueryRef.current = nextValue
                        setSearchFocused(true)
                        setDismissedTokenKey('')
                        syncSearchCursorFromInput(searchInputRef.current, nextValue.length)
                        dispatchPopupChromeAction('search-change', nextValue)
                      }}
                      unstyled
                    />
                    <Button
                      id="clear-search"
                      className={clearSearchButtonClass}
                      data-visible={state.search.clearVisible ? 'true' : 'false'}
                      type="button"
                      aria-label="清空搜索"
                      aria-hidden={!state.search.clearVisible}
                      tabIndex={state.search.clearVisible ? undefined : -1}
                      onClick={() => dispatchPopupChromeAction('clear-search')}
                      unstyled
                    >
                      <Icon name="X" size={14} aria-hidden="true" />
                    </Button>
                    <Button
                      id="natural-search-toggle"
                      className={naturalSearchClassName}
                      type="button"
                      aria-label="语义搜索"
                      aria-pressed={state.search.pressed}
                      title={state.search.title}
                      onClick={(event) => dispatchPopupChromeAction('toggle-natural-search', undefined, event.currentTarget)}
                      unstyled
                    >
                      {state.search.pending ? <span className={semanticSearchPendingDotClass} aria-hidden="true" /> : null}
                      {state.search.label}
                    </Button>
                  </label>
                </div>

                <div className={showSearchMetaRow ? searchChipsRowClass : 'hidden'} hidden={!showSearchMetaRow} inert={quicklinkOpen || undefined} aria-hidden={quicklinkOpen || undefined}>
                  <PopupSearchChipsScrollRail contentKey={(showSearchMetaRow ? '1:' : '0:') + searchChipsKey} />
                  <div className="ml-auto flex shrink-0 items-center gap-1 empty:hidden">
                    <PopupReadLaterPill />
                    <PopupInboxPill />
                  </div>
                </div>
                <PopupSearchAutocomplete
                  open={autocompleteOpen}
                  items={autocomplete.items}
                  activeIndex={safeAutocompleteIndex}
                  onActiveIndexChange={setActiveAutocompleteIndex}
                  onSelect={handleSelectAutocompleteItem}
                />
                <PopupQuicklinkBar />
              </>
            )}
          </section>
        )}
        {children}
      </section>

    </>
  )
}


function PopupThemeToggleButton() {
  const { resolved, toggleTheme } = useThemePreference()
  const nextLabel = resolved === 'dark' ? '切换浅色模式' : '切换深色模式'
  return (
    <Tooltip content={nextLabel} side="bottom">
      <Button
        id="popup-theme-toggle"
        className="w-8 min-w-8 !p-0 text-ds-text-secondary hover:text-ds-text-primary"
        size="sm"
        variant="ghost"
        type="button"
        aria-label={nextLabel}
        onClick={(event) => toggleTheme(getEventTransitionOrigin(event))}
      >
        <span className="t-icon-swap" data-state={resolved === 'dark' ? 'a' : 'b'}>
          <span className="t-icon" data-icon="a"><Icon name="Sun" size={15} aria-hidden="true" /></span>
          <span className="t-icon" data-icon="b"><Icon name="Moon" size={15} aria-hidden="true" /></span>
        </span>
      </Button>
    </Tooltip>
  )
}

function SearchHelpControl() {
  useEffect(() => {
    const timer = window.setTimeout(() => { void loadPopupSearchHelpPopoverModule() }, 150)
    return () => window.clearTimeout(timer)
  }, [])
  const [open, setOpen] = useState(false)
  const [mounted, setMounted] = useState(false)
  const pendingOpenRef = useRef(false)
  const openFrameRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (openFrameRef.current !== null) {
        window.cancelAnimationFrame(openFrameRef.current)
      }
    }
  }, [])

  const handleMounted = useCallback(() => {
    if (!pendingOpenRef.current) {
      return
    }
    pendingOpenRef.current = false
    openFrameRef.current = window.requestAnimationFrame(() => {
      openFrameRef.current = null
      setOpen(true)
    })
  }, [])

  const requestOpen = () => {
    pendingOpenRef.current = true
    void loadPopupSearchHelpPopoverModule()
    setMounted(true)
  }

  const fallbackTrigger = (
    <Button
      id="search-help-toggle"
      className={searchHelpToggleClass}
      size="sm"
      variant="ghost"
      type="button"
      aria-label="查看高级搜索语法"
      title="查看高级搜索语法（tag / has / after / OR）"
      aria-controls="search-help-popover"
      aria-haspopup="dialog"
      aria-expanded={false}
      onPointerEnter={() => {
        void loadPopupSearchHelpPopoverModule()
      }}
      onFocus={() => {
        void loadPopupSearchHelpPopoverModule()
      }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          requestOpen()
        }
      }}
      onClick={() => {
        requestOpen()
      }}
    >
      <Icon name="CircleHelp" size={16} aria-hidden="true" />
    </Button>
  )

  if (!mounted) {
    return fallbackTrigger
  }

  return (
    <Suspense fallback={fallbackTrigger}>
      <LazyPopupSearchHelpPopover open={open} onOpenChange={setOpen} onMounted={handleMounted} />
    </Suspense>
  )
}
