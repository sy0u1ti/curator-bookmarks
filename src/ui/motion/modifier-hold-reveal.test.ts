import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { hasBlockingOverlayForModifierHints } from './useModifierHoldReveal.js'
import { resolveOptionsDocumentKeydownScope } from '../../popup/popup-keyboard-navigation.js'

interface FakeElementOptions {
  id?: string
  isConnected?: boolean
  hidden?: boolean
  attrs?: Record<string, string>
  closestMatches?: string[]
  rect?: { width: number; height: number }
  style?: { display: string; visibility: string }
  descendantPeek?: FakeElement | null
  containedNodes?: Set<unknown>
}

class FakeElement {
  id: string
  isConnected: boolean
  hidden: boolean
  private attrs: Map<string, string>
  private closestMatches: Set<string>
  private rect: { width: number; height: number }
  readonly computedStyle: { display: string; visibility: string }
  private descendantPeek: FakeElement | null
  private containedNodes: Set<unknown>

  constructor(opts: FakeElementOptions = {}) {
    this.id = opts.id ?? ''
    this.isConnected = opts.isConnected ?? true
    this.hidden = opts.hidden ?? false
    this.attrs = new Map(Object.entries(opts.attrs ?? {}))
    this.closestMatches = new Set(opts.closestMatches ?? [])
    this.rect = opts.rect ?? { width: 200, height: 120 }
    this.computedStyle = opts.style ?? { display: 'block', visibility: 'visible' }
    this.descendantPeek = opts.descendantPeek ?? null
    this.containedNodes = opts.containedNodes ?? new Set()
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name)
  }

  getAttribute(name: string): string | null {
    return this.attrs.has(name) ? (this.attrs.get(name) ?? '') : null
  }

  closest(selector: string): FakeElement | null {
    for (const part of selector.split(',').map((s) => s.trim())) {
      if (this.closestMatches.has(part)) return this
    }
    return null
  }

  getBoundingClientRect(): { width: number; height: number } {
    return this.rect
  }

  querySelector(selector: string): FakeElement | null {
    return selector === '#bookmark-peek-popover' ? this.descendantPeek : null
  }

  contains(node: unknown): boolean {
    return node === this || this.containedNodes.has(node)
  }
}

function withFakeDom(
  overlays: FakeElement[],
  activeElement: FakeElement | null,
  run: () => void
): void {
  const prevDoc = (globalThis as Record<string, unknown>).document
  const prevWin = (globalThis as Record<string, unknown>).window
  const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement
  try {
    ;(globalThis as Record<string, unknown>).HTMLElement = FakeElement
    ;(globalThis as Record<string, unknown>).window = {
      getComputedStyle: (el: FakeElement) => el.computedStyle
    }
    ;(globalThis as Record<string, unknown>).document = {
      activeElement,
      querySelectorAll: () => overlays
    }
    run()
  } finally {
    ;(globalThis as Record<string, unknown>).document = prevDoc
    ;(globalThis as Record<string, unknown>).window = prevWin
    ;(globalThis as Record<string, unknown>).HTMLElement = prevHtmlEl
  }
}

test('hasBlockingOverlayForModifierHints exempts passive hover bookmark peek and exiting overlays while blocking real modals and focused/keyboard peeks', () => {
  const root = new FakeElement({ id: 'popup-app-shell' })
  const searchInput = new FakeElement({ id: 'search-input' })

  withFakeDom([], searchInput, () => {
    assert.equal(hasBlockingOverlayForModifierHints(null), true)
    assert.equal(hasBlockingOverlayForModifierHints(new FakeElement({ isConnected: false }) as unknown as HTMLElement), true)
    assert.equal(hasBlockingOverlayForModifierHints(new FakeElement({ attrs: { inert: '' } }) as unknown as HTMLElement), true)
  })

  const passiveHoverPeek = new FakeElement({
    id: 'bookmark-peek-popover',
    attrs: { 'data-open': '', 'data-peek-trigger': 'hover' }
  })
  withFakeDom([passiveHoverPeek], searchInput, () => {
    assert.equal(hasBlockingOverlayForModifierHints(root as unknown as HTMLElement), false)
  })

  const peekWrapper = new FakeElement({
    attrs: { 'data-open': '' },
    descendantPeek: passiveHoverPeek
  })
  withFakeDom([peekWrapper], searchInput, () => {
    assert.equal(hasBlockingOverlayForModifierHints(root as unknown as HTMLElement), false)
  })

  const insidePeekBtn = new FakeElement({ id: 'peek-action' })
  const focusedHoverPeek = new FakeElement({
    id: 'bookmark-peek-popover',
    attrs: { 'data-open': '', 'data-peek-trigger': 'hover' },
    containedNodes: new Set([insidePeekBtn])
  })
  withFakeDom([focusedHoverPeek], insidePeekBtn, () => {
    assert.equal(hasBlockingOverlayForModifierHints(root as unknown as HTMLElement), true)
  })

  const keyboardPeek = new FakeElement({
    id: 'bookmark-peek-popover',
    attrs: { 'data-open': '', 'data-peek-trigger': 'keyboard' }
  })
  withFakeDom([keyboardPeek], searchInput, () => {
    assert.equal(hasBlockingOverlayForModifierHints(root as unknown as HTMLElement), true)
  })

  const exitingPopover = new FakeElement({
    attrs: { 'data-open': '', 'data-ending-style': '' }
  })
  const exitingChild = new FakeElement({
    attrs: { 'data-open': '' },
    closestMatches: ['[data-ending-style]']
  })
  withFakeDom([exitingPopover, exitingChild], searchInput, () => {
    assert.equal(hasBlockingOverlayForModifierHints(root as unknown as HTMLElement), false)
  })

  const activeDialog = new FakeElement({
    attrs: { role: 'dialog', 'data-open': '' }
  })
  withFakeDom([activeDialog], searchInput, () => {
    assert.equal(hasBlockingOverlayForModifierHints(root as unknown as HTMLElement), true)
  })
})

test('resolveOptionsDocumentKeydownScope blocks Options external shell focus for Alt+O while allowing #popup-root and document surface', () => {
  assert.equal(
    resolveOptionsDocumentKeydownScope('o', {
      insidePopupRoot: true,
      isDocumentSurface: false,
      insideActiveBookmarksMain: true,
      activeBookmarksNavLink: false,
      editable: true,
      interactive: true
    }, { altKey: true }),
    'allow'
  )
  assert.equal(
    resolveOptionsDocumentKeydownScope('o', {
      insidePopupRoot: false,
      isDocumentSurface: true,
      insideActiveBookmarksMain: false,
      activeBookmarksNavLink: false,
      editable: false,
      interactive: false
    }, { altKey: true }),
    'allow'
  )
  assert.equal(
    resolveOptionsDocumentKeydownScope('o', {
      insidePopupRoot: false,
      isDocumentSurface: false,
      insideActiveBookmarksMain: false,
      activeBookmarksNavLink: true,
      editable: false,
      interactive: true
    }, { altKey: true }),
    'ignore'
  )
  assert.equal(
    resolveOptionsDocumentKeydownScope('o', {
      insidePopupRoot: false,
      isDocumentSurface: false,
      insideActiveBookmarksMain: false,
      activeBookmarksNavLink: false,
      editable: true,
      interactive: true
    }, { altKey: true }),
    'ignore'
  )
})

test('useModifierHoldReveal.ts stays within 150 lines and enforces 220ms hold, blur, pointer, IME, and overlay guards', () => {
  const source = readFileSync('src/ui/motion/useModifierHoldReveal.ts', 'utf8')
  const lineCount = source.split(/\r?\n/).length
  assert.ok(lineCount <= 150, 'useModifierHoldReveal.ts must be <= 150 lines, got ' + lineCount)
  assert.match(source, /ALT_HINT_HOLD_DELAY_MS = 220/)
  assert.match(source, /ALT_HINTS_DATA_ATTR = 'data-alt-hints'/)
  assert.match(source, /data-ending-style/)
  assert.match(source, /bookmark-peek-popover/)
  assert.match(source, /compositionstart/)
  assert.match(source, /pointerdown/)
  assert.match(source, /addEventListener\('blur'/)
  assert.match(source, /\[role="dialog"\]/)
  assert.match(source, /\[role="menu"\]/)
})

test('controls-motion.css implements fine-pointer open-tabs reveal and neutral Helix Mono Alt badges with reduced-motion fallback', () => {
  const css = readFileSync('src/styles/controls-motion.css', 'utf8')
  assert.match(css, /@media \(hover: hover\) and \(pointer: fine\)[\s\S]*?\.open-tabs-row \.open-tabs-row-actions/)
  assert.match(css, /\.open-tabs-row:is\(:hover, :focus-within, \[data-active="true"\], \[aria-selected="true"\], \[data-busy="true"\]\)/)
  assert.match(css, /\.alt-shortcut-badge \{[\s\S]*?font-family: var\(--font-mono\)/)
  assert.match(css, /\.alt-shortcut-badge \{[\s\S]*?font-size: 11px/)
  assert.match(css, /\.alt-shortcut-badge \{[\s\S]*?background-color: var\(--ds-surface-3\)/)
  assert.match(css, /\.alt-shortcut-badge \{[\s\S]*?border: 1px solid var\(--ds-border\)/)
  assert.match(css, /\.alt-shortcut-badge \{[\s\S]*?color: var\(--ds-text-primary\)/)
  assert.match(css, /\.alt-shortcut-badge \{[\s\S]*?pointer-events: none/)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.alt-shortcut-badge[\s\S]*?transform: none/)
})

test('open tabs lists and shortcut entry surfaces wire intent-reveal classes, inbox/options guards, and aria-hidden Alt keycaps', () => {
  const newtabLens = readFileSync('src/newtab/components/NewtabOpenTabsLens.tsx', 'utf8')
  const popupTabs = readFileSync('src/popup/components/PopupOpenTabsPanel.tsx', 'utf8')
  const popupTabsTrigger = readFileSync('src/popup/components/PopupOpenTabsTrigger.tsx', 'utf8')
  const inboxBar = readFileSync('src/popup/components/PopupInboxBar.tsx', 'utf8')
  const smartClassifier = readFileSync('src/popup/components/PopupSmartClassifier.tsx', 'utf8')
  const newtabSearch = readFileSync('src/newtab/components/NewtabSearchWidget.tsx', 'utf8')
  const popupChrome = readFileSync('src/popup/components/PopupChromeHost.tsx', 'utf8')

  assert.match(newtabLens, /open-tabs-row/)
  assert.match(newtabLens, /open-tabs-row-actions/)
  assert.match(newtabLens, /data-busy=/)
  assert.match(popupTabs, /open-tabs-row/)
  assert.match(popupTabs, /open-tabs-row-actions/)
  assert.match(popupTabs, /data-busy=/)
  assert.match(popupTabsTrigger, /usePopupInboxOpen/)
  assert.match(popupTabsTrigger, /data-alt-hint-key="O"[\s\S]*?data-alt-hint-disabled=\{inboxOpen \? 'true' : undefined\}/)
  assert.match(inboxBar, /data-alt-hint-key="B" aria-hidden="true">B</)
  assert.match(smartClassifier, /data-alt-hint-key="L"/)
  assert.match(newtabSearch, /useModifierHoldReveal/)
  assert.match(newtabSearch, /data-alt-hint-key="O"/)
  assert.match(popupChrome, /useModifierHoldReveal/)
  assert.match(popupChrome, /resolveOptionsDocumentKeydownScope/)
  assert.match(popupChrome, /options-mobile-navigation/)
})
