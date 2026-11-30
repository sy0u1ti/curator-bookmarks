import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  computeHorizontalRailOverflow,
  computeNextHorizontalScrollLeft,
  resolveHorizontalWheelDelta
} from './useHorizontalRailOverflow.js'
import {
  buildSnapshotSectionRanges,
  computeTocFollowScrollLeft,
  computeVisibleSnapshotSections
} from '../components/useSnapshotVisibleSections.js'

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

test('four high-frequency action buttons adopt .t-icon-swap with tokenized blur and reduced-motion filter reset', () => {
  const globals = readFileSync('src/styles/globals.css', 'utf8')
  const tokens = readFileSync('src/styles/tokens.css', 'utf8')
  const swapBlock = globals.match(/\.t-icon-swap \{[\s\S]*?@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\}/)?.[0] ?? ''
  assert.ok(swapBlock.includes('.t-icon-swap > .t-icon[data-visible="true"]'))
  assert.ok(swapBlock.includes('.t-icon-swap > .t-icon[data-visible="false"]'))
  assert.ok(swapBlock.includes('filter: blur(var(--icon-swap-blur));'), '.t-icon-swap must use tokenized --icon-swap-blur')
  assert.ok(swapBlock.includes('filter: none !important;'), '.t-icon-swap must disable filter under prefers-reduced-motion')
  assert.match(tokens, /--icon-swap-blur:\s*2px;/)
  assert.match(tokens, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?--icon-swap-blur:\s*0px;/)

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

test('useSnapshotVisibleSections partitions continuous ranges, highlights multi-visible sections with 16px buffer, and follows primary ToC pill', () => {
  const anchors = [
    { index: 0, label: '总览', paragraphId: 'p0' },
    { index: 1, label: '未匹配章节', paragraphId: null },
    { index: 2, label: '核心机制', paragraphId: 'p2' },
    { index: 3, label: '性能调优', paragraphId: 'p4' },
    { index: 4, label: '总结', paragraphId: 'p5' }
  ]
  const paragraphs = [
    { id: 'p0', top: 16, bottom: 180 },
    { id: 'p1', top: 196, bottom: 380 },
    { id: 'p2', top: 396, bottom: 520 },
    { id: 'p3', top: 536, bottom: 660 },
    { id: 'p4', top: 676, bottom: 780 },
    { id: 'p5', top: 796, bottom: 960 }
  ]
  const ranges = buildSnapshotSectionRanges(anchors, paragraphs)
  assert.deepEqual(ranges, [
    { index: 0, start: 16, end: 396 },
    { index: 2, start: 396, end: 676 },
    { index: 3, start: 676, end: 796 },
    { index: 4, start: 796, end: 960 }
  ])

  // At scrollTop 0 with 300px viewport: only section 0 intersects [16, 284]
  assert.deepEqual(computeVisibleSnapshotSections(ranges, 0, 300), {
    visibleIndices: [0],
    primaryIndex: 0
  })

  // Section 2 peeking only 10px into bottom edge (396 vs bottomBound = 106 + 300 - 16 = 390) must not flash early
  assert.deepEqual(computeVisibleSnapshotSections(ranges, 106, 300), {
    visibleIndices: [0],
    primaryIndex: 0
  })

  // Scrolling to 384 (bounds [400, 884]) exposes sections 2, 3, and 4 simultaneously while section 0 (end 396) exited cleanly
  assert.deepEqual(computeVisibleSnapshotSections(ranges, 384, 516), {
    visibleIndices: [2, 3, 4],
    primaryIndex: 2
  })

  // ToC auto-follow math respects 16px edge padding and stays idle when already visible
  assert.equal(computeTocFollowScrollLeft(0, 300, 300, 120, 200), null)
  assert.equal(computeTocFollowScrollLeft(0, 300, 700, 40, 140), null)
  assert.equal(computeTocFollowScrollLeft(0, 300, 700, 320, 420), 136)
  assert.equal(computeTocFollowScrollLeft(240, 300, 700, 100, 180), 84)

  const hookSrc = readFileSync('src/ui/components/useSnapshotVisibleSections.ts', 'utf8')
  const dialogSrc = readFileSync('src/ui/components/BookmarkSnapshotDialog.tsx', 'utf8')
  assert.ok(hookSrc.split(/\r?\n/).length <= 180, 'useSnapshotVisibleSections.ts must stay <= 180 lines')
  assert.ok(dialogSrc.split(/\r?\n/).length < 1000, 'BookmarkSnapshotDialog.tsx must stay < 1000 lines')
  assert.match(dialogSrc, /useSnapshotVisibleSections/)
  assert.match(dialogSrc, /useHorizontalRailOverflow/)
  assert.match(dialogSrc, /curator-scroll-rail-fade/)
  assert.match(dialogSrc, /data-section-visible=/)
  assert.ok(dialogSrc.includes("aria-current={isPrimary ? 'location' : undefined}"))
  assert.ok(dialogSrc.includes('border-ds-accent-line bg-ds-accent-soft text-ds-text-primary'))
  assert.ok(dialogSrc.includes('motion-reduce:duration-[80ms] motion-reduce:ease-linear'))
})
