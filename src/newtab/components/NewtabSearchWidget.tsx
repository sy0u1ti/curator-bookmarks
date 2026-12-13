import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type Ref
} from 'react'
import { Icon } from '../../ui/icons/Icon'
import { Collapsible as BaseCollapsible } from '@base-ui/react/collapsible'
import { Button } from '../../ui/base/Button'
import { HighlightedText } from '../../ui/base/HighlightedText'
import { Input } from '../../ui/base/Input'
import { NewtabGlassSurface } from './NewtabGlassSurface'
import { NewtabOpenTabsLens } from './NewtabOpenTabsLens'
import { useModifierHoldReveal } from '../../ui/motion/useModifierHoldReveal'
import { useListFlip } from '../../ui/motion/useListFlip'
import { getNewtabPrivacyMode } from '../newtab-privacy-store'
import { getNewtabZenMode } from '../newtab-zen-store'
import { normalizeSearchHeight, SEARCH_WIDTH_MIN_PX } from '../search-layout'
import {
  setNewtabSearchWidgetNodes,
  type NewtabSearchWidgetView,
  type SearchChipViewModel,
  type SearchHintState,
  type SearchSuggestionViewModel
} from '../newtab-search-widget-store'
import {
  SEARCH_CHIPS_CLASS,
  SEARCH_CLEAR_BUTTON_CLASS,
  SEARCH_FORM_CLASS,
  SEARCH_FORM_PANEL_OPEN_CLASS,
  SEARCH_HINT_CLASS,
  SEARCH_ICON_CLASS,
  SEARCH_INPUT_CLASS,
  SEARCH_NATURAL_PENDING_DOT_CLASS,
  SEARCH_PANEL_CLASS,
  SEARCH_SECTION_LABEL_CLASS,
  SEARCH_SEPARATOR_CLASS,
  SEARCH_SHELL_CLASS,
  SEARCH_SLOT_CLASS,
  SEARCH_SUBMIT_BUTTON_CLASS,
  SEARCH_SUBMIT_ICON_CLASS,
  SEARCH_SUGGESTION_COPY_CLASS,
  SEARCH_SUGGESTION_META_CLASS,
  SEARCH_SUGGESTION_TITLE_CLASS,
  SEARCH_SUGGESTIONS_CLASS,
  SEARCH_SLOT_PENDING_LAYOUT_CLASS,
  SEARCH_WEB_HINT_CLASS,
  getSearchChipClass,
  getSearchNaturalButtonClass,
  getSearchSuggestionClass,
  getSearchSuggestionMarkClass
} from './searchWidgetClasses'

function handleSearchContextMenu(event: ReactMouseEvent<HTMLDivElement>): void {
  event.stopPropagation()
}

export function NewtabSearchWidget({ view }: { view: NewtabSearchWidgetView }) {
  const slotRef = useRef<HTMLElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [focusWithin, setFocusWithin] = useState(false)

  useModifierHoldReveal({
    resolveTarget: () => document.getElementById('newtab-root') ?? slotRef.current,
    isBlocked: () => {
      if (getNewtabPrivacyMode() || getNewtabZenMode()) return true
      const slot = slotRef.current
      if (!slot || !slot.isConnected) return true
      const rect = slot.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return true
      const active = document.activeElement
      if (active instanceof HTMLElement && active !== inputRef.current) {
        if (active.isContentEditable) return true
        const tag = active.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
      }
      return false
    }
  })
  const shell = view.shell
  const slotStyle = useMemo(() => ({
    '--search-min-width': `${SEARCH_WIDTH_MIN_PX}px`,
    '--search-width': `${shell.width}vw`,
    '--search-height': `${normalizeSearchHeight(shell.height)}px`,
    '--search-offset-y': `${shell.offsetY}px`,
    ...(shell.autoVerticalCenter && !shell.layoutReady
      ? {
          opacity: 0,
          pointerEvents: 'none',
          visibility: 'hidden'
        }
      : null)
  }) as CSSProperties, [shell.autoVerticalCenter, shell.height, shell.layoutReady, shell.offsetY, shell.width])

  const publishNodes = useCallback(() => {
    const nodes = {
      input: inputRef.current,
      slot: slotRef.current
    }
    setNewtabSearchWidgetNodes(nodes)
    view.onNodesChange?.(nodes)
  }, [view.onNodesChange])
  useLayoutEffect(publishNodes)

  useEffect(() => {
    const onNodesChange = view.onNodesChange
    return () => {
      const nodes = {
        input: null,
        slot: null
      }
      setNewtabSearchWidgetNodes(nodes)
      onNodesChange?.(nodes)
    }
  }, [view.onNodesChange])

  return (
    <section
      className={[
        SEARCH_SLOT_CLASS,
        shell.autoVerticalCenter && !shell.layoutReady && SEARCH_SLOT_PENDING_LAYOUT_CLASS
      ].filter(Boolean).join(' ')}
      style={slotStyle}
      data-search-auto-vertical-center={String(shell.autoVerticalCenter)}
      data-search-layout-ready={String(shell.layoutReady)}
      aria-label={shell.ariaLabel}
      ref={slotRef}
    >
      <BaseCollapsible.Root
        className={SEARCH_SHELL_CLASS}
        open={view.panel.panelVisible}
        data-squircle-subtree="off"
        data-panel-open={view.panel.panelVisible ? 'true' : 'false'}
        data-focus-within={focusWithin ? 'true' : undefined}
        onFocusCapture={() => setFocusWithin(true)}
        onBlur={(event) => {
          queueMicrotask(() => {
            if (!slotRef.current) return
            const active = document.activeElement
            setFocusWithin(Boolean(slotRef.current.contains(active)))
          })
          view.interactions.onRootBlur(event)
        }}
        onContextMenu={handleSearchContextMenu}
      >
        <NewtabGlassSurface className="newtab-search-surface" aria-hidden="true" />
        <span
          className="alt-shortcut-badge alt-shortcut-badge-newtab"
          data-alt-hint-key="O"
          data-alt-hint-disabled={view.panel.panelVisible ? 'true' : undefined}
          aria-hidden="true"
        >
          <Icon name="Layers" size={12} aria-hidden="true" />
          <span>O</span>
        </span>
        <form
          className={[
            SEARCH_FORM_CLASS,
            view.panel.panelVisible && SEARCH_FORM_PANEL_OPEN_CLASS
          ].filter(Boolean).join(' ')}
          role="search"
          aria-label={shell.ariaLabel}
          onSubmit={view.interactions.onSubmit}
        >
          <Icon name="Search" className={SEARCH_ICON_CLASS} size={16} aria-hidden="true" />
          <SearchWidgetInput view={view} inputRef={inputRef} />
          <SearchWidgetClearButton view={view} />
          <SearchWidgetSeparator view={view} />
          <SearchWidgetNaturalButton view={view} />
          {view.webSearchEnabled ? <SearchWidgetSubmitButton view={view} /> : null}
        </form>
        <SearchWidgetSuggestionsPanel view={view} />
        {view.webSearchError ? (
          <output role="alert" className="newtab-search-error fixed right-6 bottom-6 z-50 flex max-w-[min(360px,calc(100vw-48px))] items-start gap-2.5 rounded-ds-lg border border-ds-danger/35 bg-[var(--newtab-glass-bg-popup)] px-3.5 py-3 text-[13px] leading-relaxed text-[var(--ds-danger-text)] shadow-none [filter:var(--newtab-glass-drop)] [backdrop-filter:var(--newtab-glass-filter-popup)]">
            <Icon name="AlertTriangle" size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{view.webSearchError}</span>
          </output>
        ) : null}
      </BaseCollapsible.Root>
    </section>
  )
}

function SearchWidgetInput({
  inputRef,
  view
}: {
  inputRef: Ref<HTMLInputElement>
  view: NewtabSearchWidgetView
}) {
  const { combobox, interactions, shell } = view

  return (
    <Input
      className={SEARCH_INPUT_CLASS}
      type="search"
      autoComplete="off"
      enterKeyHint="search"
      placeholder={shell.placeholder}
      spellCheck={false}
      role="combobox"
      aria-label={shell.inputAriaLabel}
      aria-autocomplete="list"
      aria-controls="newtab-search-suggestions"
      aria-expanded={combobox.expanded}
      aria-activedescendant={combobox.activeDescendantId || undefined}
      onFocus={interactions.onInputFocus}
      onInput={interactions.onInputInput}
      onClick={interactions.onInputCursorChange}
      onKeyUp={interactions.onInputCursorChange}
      onSelect={interactions.onInputCursorChange}
      onCompositionStart={() => interactions.onInputCompositionChange?.(true)}
      onCompositionEnd={() => interactions.onInputCompositionChange?.(false)}
      onKeyDown={interactions.onInputKeyDown}
      ref={inputRef}
      unstyled
    />
  )
}

function SearchWidgetClearButton({ view }: { view: NewtabSearchWidgetView }) {
  const { hasInputValue } = view.action

  return (
    <Button
      className={SEARCH_CLEAR_BUTTON_CLASS}
      type="button"
      aria-label="清空搜索"
      hidden={!hasInputValue}
      inert={!hasInputValue}
      aria-hidden={!hasInputValue}
      tabIndex={hasInputValue ? undefined : -1}
      onClick={view.interactions.onClear}
      unstyled
    >
      <Icon name="X" size={14} aria-hidden="true" />
    </Button>
  )
}

function SearchWidgetSeparator({ view }: { view: NewtabSearchWidgetView }) {
  const { hasInputValue } = view.action

  return (
    <span
      className={SEARCH_SEPARATOR_CLASS}
      aria-hidden="true"
      hidden={!hasInputValue || !view.webSearchEnabled}
    />
  )
}

function SearchWidgetSubmitButton({ view }: { view: NewtabSearchWidgetView }) {
  const { canSubmit } = view.action

  return (
    <Button
      className={SEARCH_SUBMIT_BUTTON_CLASS}
      type="submit"
      aria-label="搜索网页"
      aria-disabled={!canSubmit}
      title="搜索网页"
      disabled={!canSubmit}
      unstyled
    >
      <Icon name="ArrowRight" className={SEARCH_SUBMIT_ICON_CLASS} size={14} aria-hidden="true" />
    </Button>
  )
}

function SearchWidgetNaturalButton({ view }: { view: NewtabSearchWidgetView }) {
  const { natural } = view.buttons

  return (
    <NewtabGlassSurface as={Button} tone="chip"
      className={getSearchNaturalButtonClass(natural)}
      type="button"
      aria-pressed={natural.active}
      aria-label={natural.ariaLabel}
      title={natural.title}
      onClick={view.interactions.onToggleNatural}
      unstyled
    >
      {natural.pending ? <span className={SEARCH_NATURAL_PENDING_DOT_CLASS} aria-hidden="true" /> : null}
      {natural.label}
    </NewtabGlassSurface>
  )
}

function SearchWidgetSuggestionsPanel({ view }: { view: NewtabSearchWidgetView }) {
  const { panel } = view

  // This disclosure is explicitly animated even when typing opens it.
  // Keep the exception on the panel so rows, selection and input stay direct.
  return (
    <BaseCollapsible.Panel
      id="newtab-search-suggestions-panel"
      className={SEARCH_PANEL_CLASS}
      data-motion-keyboard="preserve"
      inert={!panel.panelVisible}
      aria-hidden={!panel.panelVisible}
    >
      <div className="newtab-search-presence-clip">
        <SearchWidgetSuggestionContent view={view} />
      </div>
    </BaseCollapsible.Panel>
  )
}

// Keep the outgoing rows intact during the presence exit. The panel itself is
// already inert/aria-hidden, so query and keyboard semantics still update now.
const SearchWidgetSuggestionContent = memo(function SearchWidgetSuggestionContent({ view }: { view: NewtabSearchWidgetView }) {
  const suggestionsRef = useRef<HTMLDivElement | null>(null)
  const suggestionSignature = (view.suggestions ?? []).map((suggestion) => suggestion.id).join('|')
  // Typing narrows or reorders the suggestions in place. Rows that survive
  // travel to their new slot and removed rows leave as fading snapshots.
  useListFlip(suggestionsRef, {
    idAttribute: 'data-suggestion-key',
    itemSelector: '[data-suggestion-key]',
    signature: suggestionSignature,
    disabled: !view.panel.panelVisible,
    duration: 200,
    keyboardDuration: 120,
    exitDuration: 100
  })
  if (view.openTabsLens) {
    return (
      <div className="newtab-search-panel-content">
        <NewtabOpenTabsLens view={view.openTabsLens} />
      </div>
    )
  }
  return (
    <div className="newtab-search-panel-content">
      <div className={SEARCH_CHIPS_CLASS} aria-label="当前搜索条件">
        <SearchChips chips={view.chips} />
      </div>
      <div className={SEARCH_SECTION_LABEL_CLASS}>
        <SearchSectionLabel label={view.sectionLabel} />
      </div>
      <div
        id="newtab-search-suggestions"
        role="listbox"
        className={SEARCH_SUGGESTIONS_CLASS}
        aria-label="匹配的书签"
        aria-busy={view.suggestionsPending || undefined}
        inert={view.suggestionsPending}
        hidden={!view.panel.suggestionsVisible}
        ref={suggestionsRef}
      >
        <SearchSuggestions suggestions={view.suggestions} />
      </div>
      <output className={SEARCH_HINT_CLASS} aria-live="polite">
        <SearchHint state={view.hint} />
      </output>
    </div>
  )
}, (previous, next) => !next.view.panel.panelVisible || previous.view === next.view)


function SearchChips({ chips }: { chips: SearchChipViewModel[] }) {
  if (!chips.length) {
    return null
  }

  return (
    <>
      {chips.map((chip, index) => {
        const key = `${chip.kind}:${chip.label}:${index}`
        if (chip.onRemove) {
          return (
            <Button
              type="button"
              className={getSearchChipClass(chip.kind, chip.value, true)}
              data-search-chip-kind={chip.kind}
              data-search-chip-value={chip.value || undefined}
              data-search-chip-removable="true"
              aria-label={`移除筛选：${chip.label}`}
              title={`点击移除：${chip.label}`}
              onPointerDown={(event) => {
                if (event.pointerType !== 'touch') event.preventDefault()
              }}
              onClick={chip.onRemove}
              unstyled
              key={key}
            >
              <span className="truncate">{chip.label}</span>
              <Icon
                name="X"
                size={11}
                className="shrink-0 opacity-55 transition-opacity duration-[var(--ui-motion-fast)] group-hover/chip:opacity-100 group-focus-visible/chip:opacity-100"
                aria-hidden="true"
              />
            </Button>
          )
        }
        return (
          <span
            className={getSearchChipClass(chip.kind, chip.value, false)}
            data-search-chip-kind={chip.kind}
            data-search-chip-value={chip.value || undefined}
            key={key}
          >
            {chip.label}
          </span>
        )
      })}
    </>
  )
}

function SearchSuggestions({ suggestions }: { suggestions: SearchSuggestionViewModel[] }) {
  return (
    <>
      {suggestions.map((suggestion) => {
        if (suggestion.compact) {
          const highlightTerms = suggestion.highlightTerm ? [suggestion.highlightTerm] : []
          return (
            <Button
              id={suggestion.elementId}
              className={getSearchSuggestionClass({
                active: suggestion.active,
                command: false,
                compact: true
              })}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={suggestion.active}
              aria-label={suggestion.ariaLabel}
              data-suggestion-key={suggestion.id}
              data-syntax-autocomplete="true"
              onPointerDown={(event) => {
                event.preventDefault()
              }}
              onClick={suggestion.onSelect}
              unstyled
              key={suggestion.id}
            >
              <span className="inline-flex size-4 items-center justify-center text-[rgba(245,245,247,0.68)]" aria-hidden="true">
                {suggestion.icon ? <Icon name={suggestion.icon} size={13} aria-hidden="true" /> : suggestion.mark}
              </span>
              <span className="flex min-w-0 items-center gap-1.5 overflow-hidden">
                <span className="min-w-0 truncate font-medium text-current">
                  <HighlightedText terms={highlightTerms} text={suggestion.title} />
                </span>
                {suggestion.alias ? (
                  <span className="max-w-[58%] shrink-0 truncate text-[11px] font-normal text-[rgba(245,245,247,0.58)]">
                    <HighlightedText terms={highlightTerms} text={suggestion.alias} />
                  </span>
                ) : null}
              </span>
              {typeof suggestion.count === 'number' ? (
                <span className="shrink-0 text-[11px] font-medium text-[rgba(245,245,247,0.58)] [font-variant-numeric:tabular-nums]">
                  {suggestion.count}
                </span>
              ) : <span />}
            </Button>
          )
        }
        return (
          <Button
            id={suggestion.elementId}
            className={getSearchSuggestionClass({
              active: suggestion.active,
              command: Boolean(suggestion.command)
            })}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={suggestion.active}
            aria-label={suggestion.ariaLabel}
            data-suggestion-key={suggestion.id}
            onPointerDown={(event) => {
              event.preventDefault()
            }}
            onClick={suggestion.onSelect}
            unstyled
            key={suggestion.id}
          >
            <span className={getSearchSuggestionMarkClass(Boolean(suggestion.command))} aria-hidden="true">
              {suggestion.swatchColor ? (
                <span
                  className="inline-block size-3.5 shrink-0 rounded-full border border-ds-border-hover"
                  style={{ backgroundColor: suggestion.swatchColor }}
                />
              ) : suggestion.mark}
            </span>
            <span className={SEARCH_SUGGESTION_COPY_CLASS}>
              <strong className={SEARCH_SUGGESTION_TITLE_CLASS}>{suggestion.title}</strong>
              <span className={SEARCH_SUGGESTION_META_CLASS}>{suggestion.meta}</span>
            </span>
          </Button>
        )
      })}
    </>
  )
}

function SearchSectionLabel({ label }: { label: string }) {
  return label ? <>{label}</> : null
}

function SearchHint({ state }: { state: SearchHintState }) {
  if (state.type === 'empty') {
    return null
  }

  if (state.type === 'webFallback') {
    return (
      <Button
        className={SEARCH_WEB_HINT_CLASS}
        type="button"
        title={state.title}
        aria-label={state.ariaLabel}
        onPointerDown={(event) => {
          event.preventDefault()
        }}
        onClick={state.onSelect}
        unstyled
      >
        {state.label}
      </Button>
    )
  }

  return <>{state.text}</>
}
