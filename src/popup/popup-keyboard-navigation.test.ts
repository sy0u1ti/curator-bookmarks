import { readFileSync } from 'node:fs'
import {
  getBookmarkPaneKeyboardIndex,
  getFolderPickerSelectSelector,
  getFolderPickerToggleSelector,
  getFolderPaneKeyboardIndex,
  getFolderPaneTreeRoot,
  getNextFolderPickerFocusIndex,
  isPopupContentNavigationKey,
  isBookmarkRowKeyboardActive,
  resolveOptionsDocumentKeydownScope,
  shouldBlurMainSearchForNavigation,
  shouldDelegatePopupDocumentNavigation,
  shouldFocusFolderFilterFromMainSearch
} from './popup-keyboard-navigation.js'

function run(): void {
  testReturningFromFoldersRestoresFirstBookmarkWhenSelectionWasCleared()
  testReturningFromFoldersPreservesPreviousBookmark()
  testReturningFromFoldersClampsToAvailableBookmarks()
  testReturningToEmptyBookmarkPaneKeepsNoSelection()
  testFolderPaneDoesNotKeepBookmarkRowActive()
  testFolderPaneStartsOnSelectedFolder()
  testFolderPaneUsesFullSidebarTreeAfterFolderFilter()
  testSearchResultsReclaimBookmarkKeyboardSelection()
  testDocumentNavigationDelegatesFocusedControls()
  testMainSearchKeepsCaretHorizontalKeysButAllowsResultNavigation()
  testEmptyMainSearchFocusesFolderFilterWithArrowLeft()
  testFolderPickerKeyboardIndexes()
  testFolderPickerSelectors()
  testControllerDelegatesFocusedInteractiveTargets()
  testMainFolderTreeHasTreeItemSemantics()
  testContentRowsForwardEnterToKeyboardNavigation()
  testModalFolderPickerOwnsTreeNavigation()
  testContentHostReobservesActiveKeyboardRows()
  testFolderFilterOwnsItsKeyboardModel()
  testStartupFocusHandoffRespectsEarlierUserFocus()
  testOptionsDocumentKeydownScopeAndBoundaries()
  testControllerOptionsKeyboardActivationAndOverlayGuards()
  testSearchHelpPopoverLazyLoadsWithoutViewportClipping()
  testSearchAutocompleteComboboxSemanticsAndHomeRowNavigation()
}

function testReturningFromFoldersRestoresFirstBookmarkWhenSelectionWasCleared(): void {
  const nextIndex = getBookmarkPaneKeyboardIndex(-1, 4)

  assert(
    nextIndex === 0,
    `returning from the folder pane should restore a visible bookmark highlight, got ${nextIndex}`
  )
}

function testReturningFromFoldersPreservesPreviousBookmark(): void {
  const nextIndex = getBookmarkPaneKeyboardIndex(2, 4)

  assert(nextIndex === 2, `returning from the folder pane should preserve the previous bookmark index, got ${nextIndex}`)
}

function testReturningFromFoldersClampsToAvailableBookmarks(): void {
  const nextIndex = getBookmarkPaneKeyboardIndex(8, 3)

  assert(nextIndex === 2, `returning from the folder pane should clamp stale bookmark indexes, got ${nextIndex}`)
}

function testReturningToEmptyBookmarkPaneKeepsNoSelection(): void {
  const nextIndex = getBookmarkPaneKeyboardIndex(1, 0)

  assert(nextIndex === -1, `empty bookmark panes should not create a phantom highlight, got ${nextIndex}`)
}

function testFolderPaneDoesNotKeepBookmarkRowActive(): void {
  assert(
    !isBookmarkRowKeyboardActive('folders', 1, 1),
    'bookmark rows should not stay active while the keyboard highlight is in the folder pane'
  )
  assert(
    isBookmarkRowKeyboardActive('bookmarks', 1, 1),
    'bookmark rows should become active again when the keyboard highlight returns to the bookmark pane'
  )
}

function testFolderPaneStartsOnSelectedFolder(): void {
  const rows = [
    { folderId: 'bar', root: true },
    { folderId: 'design' },
    { folderId: 'tools' }
  ]

  assert(getFolderPaneKeyboardIndex(rows, null) === 0, 'folder pane should start on the root row when no filter is selected')
  assert(getFolderPaneKeyboardIndex(rows, 'tools') === 2, 'folder pane should start on the selected filter row')
}

function testFolderPaneUsesFullSidebarTreeAfterFolderFilter(): void {
  const bookmarksBar = { id: 'bar' }
  const selectedFolder = { id: 'tools' }

  assert(
    getFolderPaneTreeRoot(selectedFolder, bookmarksBar) === bookmarksBar,
    'folder keyboard navigation should keep using the full sidebar tree after selecting a folder'
  )
}

function testSearchResultsReclaimBookmarkKeyboardSelection(): void {
  const source = readFileSync('src/popup/popup-controller.ts', 'utf8')
  const syncSearchSelection = source.slice(
    source.indexOf('function syncActiveSearchResultIndex()'),
    source.indexOf('async function toggleNaturalLanguageSearch')
  )
  const searchResultRows = source.slice(
    source.indexOf('function getSearchResultRows()'),
    source.indexOf('function getBookmarkActionMenuLabel')
  )
  const setActiveResult = source.slice(
    source.indexOf('function setActiveResultIndex('),
    source.indexOf('function activateResultKeyboardIndex(')
  )

  assert(
    syncSearchSelection.includes("state.keyboardPane = 'bookmarks'") &&
      syncSearchSelection.includes('state.activeFolderKeyboardIndex = -1'),
    'starting a search must clear a stale folder keyboard selection before rendering results'
  )
  assert(
    source.includes("if (String(value || '').trim() && state.keyboardPane === 'folders')") &&
      source.includes('clearQueuedKeyboardNavigation()') &&
      source.includes('state.activeResultIndex = -1'),
    'raw search input must reclaim the bookmark pane before the debounced results arrive'
  )
  assert(
    searchResultRows.includes('searchResultRowsCache.getRows(') &&
      source.includes("activeResultIndex: state.keyboardPane === 'bookmarks' ? state.activeResultIndex : -1"),
    'search result highlight state must follow the active keyboard pane'
  )
  assert(
    setActiveResult.includes("state.keyboardPane = 'bookmarks'") &&
      setActiveResult.includes('state.activeFolderKeyboardIndex = -1'),
    'keyboard result navigation must reclaim the bookmark pane even when the result index is unchanged'
  )
}

function testDocumentNavigationDelegatesFocusedControls(): void {
  assert(
    shouldDelegatePopupDocumentNavigation('Enter', {
      editable: false,
      interactive: true,
      mainSearchInput: false
    }),
    'document-level bookmark Enter should not hijack focused buttons or links'
  )
  assert(
    shouldDelegatePopupDocumentNavigation('ArrowDown', {
      editable: true,
      interactive: false,
      mainSearchInput: false
    }),
    'document-level navigation should not hijack non-search editable fields'
  )
}

function testMainSearchKeepsCaretHorizontalKeysButAllowsResultNavigation(): void {
  const mainSearchTarget = {
    editable: true,
    interactive: true,
    mainSearchInput: true
  }

  assert(
    shouldDelegatePopupDocumentNavigation('ArrowLeft', mainSearchTarget),
    'main search should keep left/right caret movement'
  )
  assert(
    !shouldDelegatePopupDocumentNavigation('ArrowDown', mainSearchTarget),
    'main search should still allow vertical result navigation'
  )
  assert(
    shouldBlurMainSearchForNavigation('ArrowDown', mainSearchTarget),
    'vertical navigation from main search should leave text-editing mode'
  )
}

function testEmptyMainSearchFocusesFolderFilterWithArrowLeft(): void {
  const mainSearchTarget = {
    editable: true,
    interactive: true,
    mainSearchInput: true
  }

  assert(
    shouldFocusFolderFilterFromMainSearch('ArrowLeft', mainSearchTarget, ''),
    'an empty main search should move left into the folder filter'
  )
  assert(
    !shouldFocusFolderFilterFromMainSearch('ArrowLeft', mainSearchTarget, 'market'),
    'a populated main search must keep ArrowLeft for caret movement'
  )
  assert(
    !shouldFocusFolderFilterFromMainSearch('ArrowRight', mainSearchTarget, ''),
    'ArrowRight must keep its normal meaning in the main search'
  )
  assert(
    shouldFocusFolderFilterFromMainSearch('ArrowLeft', mainSearchTarget, '   '),
    'whitespace-only main search should still move left into the folder filter'
  )
}

function testFolderPickerKeyboardIndexes(): void {
  assert(getNextFolderPickerFocusIndex(-1, 3, 'ArrowDown') === 0, 'ArrowDown should enter the first folder option')
  assert(getNextFolderPickerFocusIndex(0, 3, 'ArrowUp') === 2, 'ArrowUp should wrap to the last folder option')
  assert(getNextFolderPickerFocusIndex(1, 3, 'Home') === 0, 'Home should focus the first folder option')
  assert(getNextFolderPickerFocusIndex(1, 3, 'End') === 2, 'End should focus the last folder option')
  assert(getNextFolderPickerFocusIndex(0, 0, 'ArrowDown') === -1, 'empty picker lists should not create a focus target')
}

function testFolderPickerSelectors(): void {
  assert(getFolderPickerSelectSelector('move') === '[data-select-folder]', 'move picker should use move select targets')
  assert(getFolderPickerSelectSelector('smart') === '[data-smart-select-folder]', 'smart picker should use smart select targets')
  assert(getFolderPickerSelectSelector('folder-create') === '[data-folder-create-select]', 'folder-create picker should use folder-create select targets')
  assert(getFolderPickerSelectSelector('edit') === '[data-select-edit-folder]', 'edit picker should use edit select targets')
  assert(getFolderPickerToggleSelector('move') === '[data-toggle-move-folder]', 'move picker should use move toggle targets')
  assert(getFolderPickerToggleSelector('smart') === '[data-toggle-smart-folder]', 'smart picker should use smart toggle targets')
  assert(getFolderPickerToggleSelector('folder-create') === '[data-folder-create-toggle]', 'folder-create picker should use folder-create toggle targets')
  assert(getFolderPickerToggleSelector('edit') === '[data-toggle-edit-folder]', 'edit picker should use edit toggle targets')
}

function testControllerDelegatesFocusedInteractiveTargets(): void {
  const source = readFileSync('src/popup/popup-controller.ts', 'utf8')

  assert(
    source.includes('shouldDelegatePopupDocumentNavigation(event.key, targetInfo)'),
    'document-level popup navigation should delegate focused buttons, links, and editable fields'
  )
  assert(
    source.includes('shouldBlurMainSearchForNavigation(event.key, targetInfo)'),
    'vertical navigation from the main search input should explicitly leave text-editing mode'
  )
}

function testMainFolderTreeHasTreeItemSemantics(): void {
  const source = readFileSync('src/popup/components/PopupFolderPane.tsx', 'utf8')

  assert(source.includes('role="treeitem"'), 'main popup folder rows should expose treeitem semantics')
  assert(source.includes('aria-level={row.depth + 1}'), 'main popup folder rows should expose their tree depth')
  assert(source.includes('aria-selected={keyboardActive ?') && source.includes("usePopupRowNavigation('folders'"),
    'main popup folder rows should expose current keyboard selection state from their subscribed row selector')
}

function testContentRowsForwardEnterToKeyboardNavigation(): void {
  const source = readFileSync('src/popup/components/PopupContent.tsx', 'utf8')

  assert(isPopupContentNavigationKey('Enter'), 'focused content rows should forward Enter to the highlighted item')
  assert(isPopupContentNavigationKey('ArrowDown'), 'focused content rows should keep forwarding vertical navigation')
  assert(!isPopupContentNavigationKey(' '), 'content row navigation should preserve native Space activation')
  assert(
    source.includes('isPopupContentNavigationKey(event.key)') && source.includes('handlers?.onKeyboardNavigate?.(event.key, event.repeat)'),
    'PopupContent should route Enter through the controller instead of activating the stale focused row'
  )
}

function testModalFolderPickerOwnsTreeNavigation(): void {
  const hostSource = readFileSync('src/popup/components/PopupFolderPickerHost.tsx', 'utf8')
  const modalSource = readFileSync('src/popup/components/PopupModalsHost.tsx', 'utf8')

  assert(
    hostSource.includes('onKeyDown={(event) => handleFolderPickerTreeKeyDown(event, mode,'),
    'modal folder picker lists should own arrow-key tree navigation'
  )
  assert(
    modalSource.includes('focusFolderPickerEdge(list, mode, edge)'),
    'modal folder search inputs should let ArrowUp/ArrowDown enter the folder option list'
  )
}

function testContentHostReobservesActiveKeyboardRows(): void {
  const source = readFileSync('src/popup/components/PopupContentHost.tsx', 'utf8')

  assert(
    source.includes('activeResultObserverKey'),
    'active result indicator ResizeObserver should be keyed to the current active bookmark row'
  )
  assert(
    source.includes('activeFolderObserverKey'),
    'active result indicator ResizeObserver should be keyed to the current active folder row'
  )
  assert(
    /\[activeFolderObserverKey,\s*activeResultObserverKey,[^\]]*remeasureIndicator,\s*state\.keyboardPane\]/.test(source) &&
      source.includes('target && !pinnedEdgeRef.current'),
    'the observer should track ordinary selection changes without reobserving every row during edge-held scrolling'
  )
}

function testFolderFilterOwnsItsKeyboardModel(): void {
  const controller = readFileSync('src/popup/popup-controller.ts', 'utf8')
  const content = readFileSync('src/popup/components/PopupFolderPane.tsx', 'utf8')
  const filter = readFileSync('src/popup/popup-folder-filter.ts', 'utf8')
  const keyboardShortcut = controller.slice(
    controller.indexOf('function handleFolderFilterFocusShortcut('),
    controller.indexOf('function isEditableTarget(')
  )

  assert(
    keyboardShortcut.includes("toLowerCase() !== 'f'") && keyboardShortcut.includes('focusFolderFilter'),
    'Ctrl/⌘+F must focus the folder filter without competing with Ctrl/⌘+K'
  )
  assert(
    controller.includes('function getFolderFilterSelectableIndexes(') &&
      controller.includes('row.dimmed') &&
      controller.includes('function moveFolderFilterHighlight('),
    'arrow keys inside the filter must walk matched folders and skip dimmed ancestors'
  )
  assert(
    controller.includes('function resetFolderFilterQuery(') &&
      controller.includes('folderFilterRestorePane'),
    'clearing the filter must restore the folder highlight it replaced'
  )
  assert(
    content.includes('POPUP_FOLDER_FILTER_INPUT_ID') &&
      content.includes('handlers?.onFolderFilterMove?.') &&
      content.includes('handlers?.onFolderFilterEscape?.'),
    'the filter field must forward its own arrow and Escape handling to the controller'
  )
  assert(
    filter.includes('POPUP_FOLDER_FILTER_INPUT_ID'),
    'the filter input id must be shared so the controller can leave the field without a DOM query by class'
  )
}

function testStartupFocusHandoffRespectsEarlierUserFocus(): void {
  const chrome = readFileSync('src/popup/components/PopupChromeHost.tsx', 'utf8')

  assert(
    chrome.includes('hasUserFocusedPopupControl(input)') &&
      chrome.includes('if (hasUserFocusedPopupControl(searchInputRef.current))'),
    'neither the preboot adoption nor the initial autofocus may pull focus out of a control the user already reached'
  )
  assert(
    chrome.includes('POPUP_PREBOOT_SHELL_ID') && chrome.includes('active.closest('),
    'the focus guard must ignore the preboot shell and the document body'
  )
}

function testOptionsDocumentKeydownScopeAndBoundaries(): void {
  const baseOutsideTarget = {
    insidePopupRoot: false,
    isDocumentSurface: false,
    insideActiveBookmarksMain: false,
    activeBookmarksNavLink: false,
    editable: false,
    interactive: false
  }

  assert(
    resolveOptionsDocumentKeydownScope('ArrowDown', { ...baseOutsideTarget, insidePopupRoot: true }) === 'allow',
    'targets inside #popup-root must remain eligible for popup keyboard handling'
  )
  assert(
    resolveOptionsDocumentKeydownScope('ArrowDown', { ...baseOutsideTarget, isDocumentSurface: true }) === 'allow',
    'document body focus on options #bookmarks should allow immediate arrow navigation'
  )
  assert(
    resolveOptionsDocumentKeydownScope('ArrowDown', { ...baseOutsideTarget, insideActiveBookmarksMain: true }) === 'allow' &&
      resolveOptionsDocumentKeydownScope('ArrowUp', { ...baseOutsideTarget, insideActiveBookmarksMain: true }) === 'allow' &&
      resolveOptionsDocumentKeydownScope('Enter', { ...baseOutsideTarget, insideActiveBookmarksMain: true }) === 'allow',
    'non-interactive focus on #options-main or #bookmarks-title should allow immediate bookmark navigation and Enter'
  )
  assert(
    resolveOptionsDocumentKeydownScope('ArrowDown', {
      ...baseOutsideTarget,
      insideActiveBookmarksMain: true,
      interactive: true
    }) === 'ignore' &&
      resolveOptionsDocumentKeydownScope('ArrowDown', {
        ...baseOutsideTarget,
        insideActiveBookmarksMain: true,
        editable: true
      }) === 'ignore',
    'interactive or editable elements outside #popup-root inside #options-main must not be intercepted'
  )

  const activeBookmarksNavTarget = {
    ...baseOutsideTarget,
    activeBookmarksNavLink: true,
    interactive: true
  }
  assert(
    resolveOptionsDocumentKeydownScope('ArrowDown', activeBookmarksNavTarget) === 'activate-bookmarks-from-nav' &&
      resolveOptionsDocumentKeydownScope('ArrowUp', activeBookmarksNavTarget) === 'activate-bookmarks-from-nav',
    'unmodified ArrowDown and ArrowUp from the active #bookmarks sidebar link should activate bookmark navigation'
  )
  for (const preservedKey of ['Enter', ' ', 'Tab', 'ArrowLeft', 'ArrowRight', 'Escape', '/']) {
    assert(
      resolveOptionsDocumentKeydownScope(preservedKey, activeBookmarksNavTarget) === 'ignore',
      `active #bookmarks sidebar link must preserve native handling for ${preservedKey}`
    )
  }
  for (const modifier of [
    { altKey: true },
    { ctrlKey: true },
    { metaKey: true },
    { shiftKey: true }
  ]) {
    assert(
      resolveOptionsDocumentKeydownScope('ArrowDown', activeBookmarksNavTarget, modifier) === 'ignore',
      'modified arrow keys on the active #bookmarks sidebar link must not be hijacked'
    )
  }

  assert(
    resolveOptionsDocumentKeydownScope('ArrowDown', { ...baseOutsideTarget, interactive: true }) === 'ignore' &&
      resolveOptionsDocumentKeydownScope('ArrowDown', { ...baseOutsideTarget, editable: true, interactive: true }) === 'ignore',
    'other sidebar navigation links and the options settings search input must never be intercepted'
  )
}

function testControllerOptionsKeyboardActivationAndOverlayGuards(): void {
  const controller = readFileSync('src/popup/popup-controller.ts', 'utf8')
  const popupApp = readFileSync('src/popup/PopupApp.tsx', 'utf8')

  assert(
    controller.includes('resolveOptionsDocumentKeydownScope(') &&
      controller.includes("optionsScope === 'activate-bookmarks-from-nav'") &&
      controller.includes('focusEmbeddedBookmarkShell(event.target)'),
    'options document keydown must activate bookmark navigation and hand focus to the embedded shell'
  )
  assert(
    controller.includes('if (!hasOpenModal() && hasOpenFloatingOverlay())') &&
      controller.includes('#search-help-popover[data-open]:not([data-ending-style])') &&
      controller.includes('#popup-folder-context-menu') &&
      controller.includes('#popup-bookmark-context-menu') &&
      controller.includes('[role="dialog"][data-open]:not([data-ending-style])'),
    'open popovers, menus, context menus, and external dialogs must block document-level bookmark shortcuts without breaking popup modals'
  )
  assert(
    controller.includes('function handleSearchFocusShortcut(') &&
      controller.slice(
        controller.indexOf('function handleSearchFocusShortcut('),
        controller.indexOf('function handleFolderFilterFocusShortcut(')
      ).includes('isOptionsSurface()') &&
      controller.slice(
        controller.indexOf('function handleSearchFocusShortcut('),
        controller.indexOf('function handleFolderFilterFocusShortcut(')
      ).includes("'options-settings-search'"),
    'Ctrl/Cmd+K in options must remain owned by the settings search input'
  )
  assert(
    popupApp.includes('tabIndex={-1}') && popupApp.includes('outline-none'),
    'embedded options bookmark shell must accept programmatic focus without an extraneous outline'
  )
  const resetSessionBlock = controller.slice(
    controller.indexOf('function resetPopupSessionStateForNextOpen()'),
    controller.indexOf('function maybeWarmPopupSnapshotFullTextForSearch()')
  )
  assert(
    resetSessionBlock.includes("state.keyboardPane = 'bookmarks'") &&
      resetSessionBlock.includes('state.activeResultIndex = -1') &&
      resetSessionBlock.includes('state.activeFolderKeyboardIndex = -1'),
    'leaving and re-entering options #bookmarks must reset keyboard pane and highlight indexes cleanly'
  )
}

function testSearchHelpPopoverLazyLoadsWithoutViewportClipping(): void {
  const chrome = readFileSync('src/popup/components/PopupChromeHost.tsx', 'utf8')
  const popover = readFileSync('src/popup/components/PopupSearchHelpPopover.tsx', 'utf8')

  assert(
    chrome.includes("import('./PopupSearchHelpPopover')") &&
      chrome.includes('lazy(loadPopupSearchHelpPopoverModule)') &&
      !chrome.includes("import { PopupSearchHelpPopover } from './PopupSearchHelpPopover'"),
    'search help popover must lazy-load via React.lazy so initial popup render stays lean'
  )
  assert(
    popover.includes('keepMounted={keepMounted}') &&
      chrome.includes('<SearchHelpControl align="start" />') &&
      chrome.includes('<SearchHelpControl align="end" />') &&
      popover.includes('align={align}') &&
      !popover.includes('max-h-[min(460px') &&
      !popover.includes('100vh') &&
      !popover.includes('100vw') &&
      !popover.includes('100cqi') &&
      popover.includes('var(--available-height'),
    'search help must lazy-mount, align with its trigger on either toolbar, and fit the available space without viewport units or clipping'
  )
}

function testSearchAutocompleteComboboxSemanticsAndHomeRowNavigation(): void {
  const autocomplete = readFileSync('src/popup/components/PopupSearchAutocomplete.tsx', 'utf8')
  const chrome = readFileSync('src/popup/components/PopupChromeHost.tsx', 'utf8')
  const workspaceState = readFileSync('src/popup/popup-workspace-state.ts', 'utf8')

  assert(
    autocomplete.includes('aria-setsize={displayItems.length}') &&
      autocomplete.includes('aria-posinset={index + 1}') &&
      autocomplete.includes("scrollIntoView?.({ block: 'nearest' })") &&
      autocomplete.includes('max-h-[260px]'),
    'PopupSearchAutocomplete must expose option position semantics, bounded height, and keep the active option scrolled into view'
  )
  assert(
    chrome.includes("event.key.toLowerCase() === 'n'") &&
      chrome.includes("event.key.toLowerCase() === 'p'") &&
      chrome.includes("'aria-haspopup': 'listbox' as const"),
    'PopupChromeHost must support Ctrl+N/Ctrl+P autocomplete navigation and switch aria-haspopup to listbox while autocomplete is open'
  )
  assert(
    workspaceState.includes("'aria-busy': state.pending || undefined"),
    'usePopupSearchInputAria must reflect pending search state via aria-busy'
  )
}

function assert(value: unknown, message: string): void {
  if (!value) {
    throw new Error(message)
  }
}

run()
console.log('Popup keyboard navigation tests passed.')
