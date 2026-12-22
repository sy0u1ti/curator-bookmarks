import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: {
    contents: `
      export { computeNextScrollToTopVisible, DEFAULT_SCROLL_TOP_THRESHOLD } from './src/ui/base/ScrollToTopButton';
      export { computeOptionsScrollTopPlacement } from './src/options/components/OptionsScrollToTop';
      export { scrollThumbLength, mapScrollPosition } from './src/ui/base/scroll-area';
    `,
    loader: 'ts',
    resolveDir: process.cwd()
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  plugins: [{
    name: 'stub-ui-deps',
    setup(builder) {
      builder.onResolve({ filter: /^(react|react-dom|react\/jsx-runtime|\.\.\/icons\/Icon)$/ }, (args) => ({
        path: args.path,
        namespace: 'stub'
      }))
      builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
        contents: 'export default {}; export const useCallback = () => {}; export const useEffect = () => {}; export const useLayoutEffect = () => {}; export const useMemo = () => {}; export const useRef = () => ({}); export const useState = () => [false, () => {}]; export const useSyncExternalStore = () => null; export const createPortal = () => null; export const jsx = () => null; export const jsxs = () => null; export const Icon = () => null;',
        loader: 'js'
      }))
    }
  }]
})

const {
  computeNextScrollToTopVisible,
  DEFAULT_SCROLL_TOP_THRESHOLD,
  scrollThumbLength,
  mapScrollPosition,
  computeOptionsScrollTopPlacement
} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`)

test('scroll thumbs fit a short menu, disappear without overflow and remain draggable on long lists', () => {
  assert.equal(scrollThumbLength(300, 306, 306), 0)
  assert.equal(scrollThumbLength(300, 306, 307), 120)
  assert.equal(scrollThumbLength(300, 306, 1224), 75)
  assert.equal(scrollThumbLength(300, 306, 1_000_000), 32)
  assert.equal(scrollThumbLength(24, 30, 120), 24)
  assert.equal(scrollThumbLength(0, 0, 120), 0)
})

test('scroll offsets and drag positions round-trip over the available travel, including both ends', () => {
  const range = 4800
  const travel = 260 - scrollThumbLength(260, 266, 266 + range)
  for (const offset of [0, 300, 2400, 4800]) {
    const position = mapScrollPosition(offset, range, travel)
    assert.equal(mapScrollPosition(position, travel, range), offset)
  }
  assert.equal(mapScrollPosition(-10, travel, range), 0)
  assert.equal(mapScrollPosition(travel + 10, travel, range), range)
  assert.equal(mapScrollPosition(5, 0, range), 0)
})

test('scroll-to-top visibility uses threshold hysteresis and respects suppression', () => {
  assert.equal(DEFAULT_SCROLL_TOP_THRESHOLD, 320)
  assert.equal(computeNextScrollToTopVisible({ scrollTop: 0, currentVisible: false, threshold: 320 }), false)
  assert.equal(computeNextScrollToTopVisible({ scrollTop: 319, currentVisible: false, threshold: 320 }), false)
  assert.equal(computeNextScrollToTopVisible({ scrollTop: 320, currentVisible: false, threshold: 320 }), true)
  // Stays visible between hide threshold (208) and show threshold (320) to prevent edge jitter.
  assert.equal(computeNextScrollToTopVisible({ scrollTop: 260, currentVisible: true, threshold: 320 }), true)
  assert.equal(computeNextScrollToTopVisible({ scrollTop: 207, currentVisible: true, threshold: 320 }), false)
  assert.equal(computeNextScrollToTopVisible({ scrollTop: 800, currentVisible: true, threshold: 320, suppressed: true }), false)
  assert.equal(computeNextScrollToTopVisible({ scrollTop: Number.NaN, currentVisible: true, threshold: 320 }), false)
})

test('OptionsScrollToTop anchors beside the content column on ultrawide displays without overlapping floating layers', () => {
  const ultrawide = computeOptionsScrollTopPlacement({
    viewportWidth: 3440,
    mainRight: 3440,
    panelRight: 2402,
    dock: { left: 1322, right: 2362, bottom: 16, height: 64 },
    toastOpen: true
  })
  assert.deepEqual(ultrawide, { left: 2422, bottom: 24, lift: 0 })
})

test('OptionsScrollToTop clamps cleanly on desktop and lifts above SelectionDock or UndoToast when horizontally overlapping', () => {
  const desktopAtRest = computeOptionsScrollTopPlacement({
    viewportWidth: 1440,
    mainRight: 1440,
    panelRight: 1397,
    dock: null,
    toastOpen: false
  })
  assert.deepEqual(desktopAtRest, { left: 1362, bottom: 24, lift: 0 })

  const desktopWithDock = computeOptionsScrollTopPlacement({
    viewportWidth: 1440,
    mainRight: 1440,
    panelRight: 1397,
    dock: { left: 322, right: 1362, bottom: 16, height: 68 },
    toastOpen: false
  })
  assert.equal(desktopWithDock.left, 1362)
  assert.equal(desktopWithDock.lift, 76)

  const desktopWithToast = computeOptionsScrollTopPlacement({
    viewportWidth: 1440,
    mainRight: 1440,
    panelRight: 1397,
    dock: null,
    toastOpen: true
  })
  assert.equal(desktopWithToast.lift, 80)
})

test('OptionsScrollToTop aligns to the bottom-right corner on mobile and lifts clear of dock/toast', () => {
  const mobile = computeOptionsScrollTopPlacement({
    viewportWidth: 390,
    mainRight: 376,
    panelRight: 376,
    dock: null,
    toastOpen: false
  })
  assert.deepEqual(mobile, { left: 334, bottom: 16, lift: 0 })

  const mobileWithToast = computeOptionsScrollTopPlacement({
    viewportWidth: 390,
    mainRight: 376,
    panelRight: 376,
    dock: null,
    toastOpen: true
  })
  assert.equal(mobileWithToast.lift, 88)
})

test('PopupScrollToTop stays in the pane header instead of overlaying bookmark row actions', async () => {
  const [contentSource, buttonSource, popupCss] = await Promise.all([
    readFile('src/popup/components/PopupContent.tsx', 'utf8'),
    readFile('src/popup/components/PopupScrollToTop.tsx', 'utf8'),
    readFile('src/popup/popup.css', 'utf8')
  ])

  const mainPaneStart = contentSource.indexOf('<section\n            className={mainPaneClass}')
  const normalizedContent = contentSource.replaceAll('\r\n', '\n')
  const sectionIndex = mainPaneStart >= 0
    ? mainPaneStart
    : normalizedContent.indexOf('<section\n            className={mainPaneClass}')
  assert.ok(sectionIndex >= 0, 'Main pane section should exist in PopupContent.tsx')
  const mainPaneSection = normalizedContent.slice(sectionIndex)
  const headerStart = mainPaneSection.indexOf('<header className={paneHeaderClass}>')
  const headerEnd = mainPaneSection.indexOf('</header>', headerStart)
  const scrollToTopIndex = mainPaneSection.indexOf('<PopupScrollToTop')
  const listIndex = mainPaneSection.indexOf('id="popup-search-results"')

  assert.ok(headerStart >= 0 && headerEnd > headerStart, 'Main pane header should exist')
  assert.ok(
    scrollToTopIndex > headerStart && scrollToTopIndex < headerEnd,
    'PopupScrollToTop must render inside the main pane header'
  )
  assert.ok(scrollToTopIndex < listIndex, 'PopupScrollToTop must stay above the scrollable list')
  assert.doesNotMatch(
    buttonSource,
    /\b(?:absolute|fixed)\b/,
    'PopupScrollToTop must not float over the bookmark list with absolute or fixed positioning'
  )
  assert.match(
    popupCss,
    /\.popup-scroll-top-slot\s*\{[^}]*display:\s*inline-flex;/s,
    'PopupScrollToTop slot should occupy an inline header slot'
  )
})

test('EditBookmarkModal excludes out-of-flow curator-scroll-rail from flow height measurement', async () => {
  const modalsSource = await readFile('src/popup/components/PopupModalsHost.tsx', 'utf8')
  const editModalStart = modalsSource.indexOf('function EditBookmarkModal(')
  assert.ok(editModalStart >= 0, 'EditBookmarkModal should exist in PopupModalsHost.tsx')
  const editModalBlock = modalsSource.slice(editModalStart, editModalStart + 2500)
  assert.match(
    editModalBlock,
    /flowChildren\s*=\s*Array\.from\(modal\.children\)\.filter\([\s\S]*?curator-scroll-rail/,
    'EditBookmarkModal must ignore sibling .curator-scroll-rail elements to avoid ResizeObserver feedback loops'
  )
})
