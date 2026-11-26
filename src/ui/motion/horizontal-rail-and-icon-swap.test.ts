import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  computeHorizontalRailOverflow,
  computeNextHorizontalScrollLeft,
  resolveHorizontalWheelDelta
} from './useHorizontalRailOverflow.js'

test('computeHorizontalRailOverflow reports zero fade when unoverflowed and directional fades on overflow', () => {
  assert.deepEqual(computeHorizontalRailOverflow(0, 320, 320), { overflowLeft: false, overflowRight: false })
  assert.deepEqual(computeHorizontalRailOverflow(0, 320, 320.8), { overflowLeft: false, overflowRight: false })
  assert.deepEqual(computeHorizontalRailOverflow(0, 0, 500), { overflowLeft: false, overflowRight: false })
  assert.deepEqual(computeHorizontalRailOverflow(0, 320, 600), { overflowLeft: false, overflowRight: true })
  assert.deepEqual(computeHorizontalRailOverflow(80, 320, 600), { overflowLeft: true, overflowRight: true })
  assert.deepEqual(computeHorizontalRailOverflow(280, 320, 600), { overflowLeft: true, overflowRight: false })
})

test('resolveHorizontalWheelDelta maps pure vertical wheel deltas across pixel, line, and page modes while ignoring horizontal/zero gestures', () => {
  assert.equal(resolveHorizontalWheelDelta(0, 120, 0, 300), 120)
  assert.equal(resolveHorizontalWheelDelta(0, -3, 1, 300), -48)
  assert.equal(resolveHorizontalWheelDelta(0, 1, 2, 300), 300)
  assert.equal(resolveHorizontalWheelDelta(20, 100, 0, 300), 0)
  assert.equal(resolveHorizontalWheelDelta(0, 0, 0, 300), 0)
})

test('computeNextHorizontalScrollLeft scrolls within bounds and releases page scroll at rail boundaries or when unoverflowed', () => {
  assert.equal(computeNextHorizontalScrollLeft(0, 300, 300, 80), null)
  assert.equal(computeNextHorizontalScrollLeft(0, 300, 500, -40), null)
  assert.equal(computeNextHorizontalScrollLeft(200, 300, 500, 40), null)
  assert.equal(computeNextHorizontalScrollLeft(0, 300, 500, 80), 80)
  assert.equal(computeNextHorizontalScrollLeft(180, 300, 500, 80), 200)
  assert.equal(computeNextHorizontalScrollLeft(50, 300, 500, -80), 0)
})

test('horizontal filter rails enforce 4px grid margin, 16px alpha mask-image fade, and wheel horizontal scroll wiring', () => {
  const rail = readFileSync('src/newtab/components/NewtabSourceFilterRail.tsx', 'utf8')
  const chromeHost = readFileSync('src/popup/components/PopupChromeHost.tsx', 'utf8')
  const globals = readFileSync('src/styles/globals.css', 'utf8')

  assert.ok(!rail.includes('mb-3.5'), 'NewtabSourceFilterRail must not use off-grid mb-3.5')
  assert.match(rail, /source-navigation mb-4/)
  assert.match(rail, /curator-scroll-rail-fade/)
  assert.match(rail, /useHorizontalRailOverflow/)
  assert.match(chromeHost, /curator-scroll-rail-fade/)
  assert.match(chromeHost, /useHorizontalRailOverflow/)
  assert.match(globals, /\.curator-scroll-rail-fade\[data-overflow-left="true"\]:not\(\[data-overflow-right="true"\]\)[\s\S]*?mask-image: linear-gradient\(to right, transparent 0, black 16px, black 100%\)/)
  assert.match(globals, /\.curator-scroll-rail-fade\[data-overflow-right="true"\]:not\(\[data-overflow-left="true"\]\)[\s\S]*?mask-image: linear-gradient\(to right, black 0, black calc\(100% - 16px\), transparent 100%\)/)
  assert.match(globals, /\.curator-scroll-rail-fade\[data-overflow-left="true"\]\[data-overflow-right="true"\][\s\S]*?mask-image: linear-gradient\(to right, transparent 0, black 16px, black calc\(100% - 16px\), transparent 100%\)/)
})

test('four high-frequency action buttons adopt compositor-only .t-icon-swap with data-visible and zero filter animation', () => {
  const globals = readFileSync('src/styles/globals.css', 'utf8')
  const swapBlock = globals.match(/\.t-icon-swap \{[\s\S]*?@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\}/)?.[0] ?? ''
  assert.ok(swapBlock.includes('.t-icon-swap > .t-icon[data-visible="true"]'))
  assert.ok(swapBlock.includes('.t-icon-swap > .t-icon[data-visible="false"]'))
  assert.ok(!/transition:[^;]*filter/i.test(swapBlock), '.t-icon-swap must never transition filter')

  const smart = readFileSync('src/popup/components/PopupSmartClassifier.tsx', 'utf8')
  const rl = readFileSync('src/newtab/components/widgets/ReadLaterRow.tsx', 'utf8')
  const snip = readFileSync('src/newtab/components/widgets/NotesSnippetsTab.tsx', 'utf8')
  const hl = readFileSync('src/options/components/HighlightsLibraryPanel.tsx', 'utf8')

  assert.match(smart, /t-icon-swap[\s\S]*?name="Clock"[\s\S]*?name="Check"/)
  assert.match(rl, /t-icon-swap[\s\S]*?name="BookmarkPlus"[\s\S]*?name="Bookmark"/)
  assert.match(snip, /t-icon-swap[\s\S]*?name="Copy"[\s\S]*?name="Check"/)
  assert.ok((hl.match(/className="t-icon-swap/g) ?? []).length >= 3, 'HighlightsLibraryPanel copy buttons must use .t-icon-swap')
  assert.match(hl, /copiedKey === 'all'/)
  assert.match(hl, /copiedKey === `entry:\$\{entry\.bookmarkId\}`/)
  assert.match(hl, /copiedKey === `clip:\$\{entry\.bookmarkId\}:\$\{clip\.blockIndex\}`/)
  assert.match(snip, /isCopied \? ROW_ACTION_COPIED_BUTTON_CLASS : ROW_ACTION_BUTTON_CLASS/)
  assert.match(hl, /data-\[copied=true\]:bg-ds-success-soft/)
  assert.match(hl, /data-\[copied=true\]:text-ds-success-text/)

  const ctrl = readFileSync('src/newtab/newtab-controller.ts', 'utf8')
  assert.ok(
    ctrl.includes('state.allBookmarks = [...state.allBookmarks, bookmark]'),
    'insertBookmarkInPlace must assign a new allBookmarks array so SpacesReadLaterTab updates liveBookmarkId'
  )
})
