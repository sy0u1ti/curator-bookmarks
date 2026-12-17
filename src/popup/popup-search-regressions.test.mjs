import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// Exercise the actual controller without starting Chrome or exposing testing
// methods in the extension. Only timers and browser/IndexedDB boundaries are fake.
const source = await readFile(new URL('./popup-controller.ts', import.meta.url), 'utf8')
const bundle = await build({
  stdin: {
    contents: `${source}
export {
  state, setSearchQuery, handleDocumentKeydown, applyPopupIndexedBookmarkData,
  warmPopupSnapshotFullTextIndex, cleanupPopupController,
  getSearchCacheKey, getNaturalSearchDateBucket,
  getSearchResultRows, isPopupSearchPending, runSearch, render,
  buildBookmarkCatalogSnapshot, buildLightPopupSearchIndexFromCatalog,
  searchBookmarks, searchBookmarksCooperatively, searchBookmarksFirstBatch,
  setPopupKeyboardHelpOpen, isPopupKeyboardHelpOpen
};
export { setContentFullTextOperationsForTest } from '../shared/content-snapshots.js';
export function readCatalogForTest() { return popupBookmarkCatalog; }
export function settleActivityForTest() { return popupActivityWriteQueue; }
`,
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    sourcefile: 'popup-controller-regression-entry.ts',
    loader: 'ts'
  },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'browser',
  define: { 'process.env.NODE_ENV': '"test"' },
  logLevel: 'silent'
})
const controller = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`)
const { state } = controller
const timers = new Map()
const frames = new Map()
const openedUrls = []
const openedTabs = []
const updatedTabs = []
let nextTimer = 1
const originalGlobals = new Map()

function installGlobal(name, value) {
  originalGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
}

const fakeSetTimeout = (callback) => {
  const id = nextTimer++
  timers.set(id, callback)
  return id
}
const fakeRequestAnimationFrame = (callback) => {
  const id = nextTimer++
  frames.set(id, callback)
  return id
}
installGlobal('setTimeout', fakeSetTimeout)
installGlobal('clearTimeout', (id) => timers.delete(id))
installGlobal('window', {
  setTimeout: fakeSetTimeout,
  clearTimeout: (id) => timers.delete(id),
  requestAnimationFrame: fakeRequestAnimationFrame,
  cancelAnimationFrame: (id) => frames.delete(id),
  matchMedia: () => ({ matches: false }),
  close: () => {}
})
installGlobal('document', { getElementById: () => null, activeElement: null })
installGlobal('HTMLElement', class {})
const localStorageData = {}
installGlobal('chrome', {
  runtime: { lastError: undefined },
  storage: {
    local: {
      get: async () => structuredClone(localStorageData),
      set: async values => { Object.assign(localStorageData, structuredClone(values)) }
    }
  },
  tabs: {
    create: (options, callback) => { openedUrls.push(options.url); openedTabs.push(options); callback({ id: 1, ...options }) },
    query: (_options, callback) => callback([{ id: 77, url: 'https://current.example/' }]),
    update: (id, options, callback) => { updatedTabs.push({ id, ...options }); callback({ id, ...options }) }
  }
})

function bookmark(id, title, url = `https://example.test/${id}`) {
  return { id, title, url, parentId: '1', index: 0, dateAdded: 1 }
}

function installBookmarks(bookmarks, snapshotState = null) {
  const root = { id: '0', title: '', children: [{ id: '1', title: 'Bookmarks bar', children: bookmarks }] }
  const catalog = controller.buildBookmarkCatalogSnapshot({ rootNode: root, snapshotState })
  state.rawTreeRoot = root
  state.bookmarksBarNode = root.children[0]
  controller.applyPopupIndexedBookmarkData({
    catalog,
    indexedBookmarks: controller.buildLightPopupSearchIndexFromCatalog(catalog)
  })
  state.isLoading = false
  state.searchQuery = ''
  state.debouncedQuery = ''
  state.searchResults = []
  state.activeResultIndex = -1
  state.searchPending = false
  state.naturalSearchEnabled = false
  state.naturalSearchPending = false
  state.selectedFolderFilterId = null
  state.keyboardPane = 'bookmarks'
  state.loadError = ''
  state.searchMetadataPending = false
  timers.clear()
  frames.clear()
  openedUrls.length = 0
  openedTabs.length = 0
  updatedTabs.length = 0
  return catalog
}

function pressEnter(isComposing = false, modifiers = {}) {
  const event = {
    key: 'Enter', target: null, isComposing, defaultPrevented: false,
    ...modifiers,
    preventDefault() { this.defaultPrevented = true }
  }
  controller.handleDocumentKeydown(event)
  return event
}

async function finishCooperativeSearch() {
  for (let step = 0; step < 300 && controller.isPopupSearchPending(); step += 1) {
    for (const [id, callback] of [...timers]) {
      timers.delete(id)
      callback()
    }
    for (const [id, callback] of [...frames]) {
      frames.delete(id)
      callback(step)
    }
    await Promise.resolve()
  }
  assert.equal(controller.isPopupSearchPending(), false, 'all search dependencies should complete in the controlled scheduler')
}

function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

function snapshotFor(bookmarkId) {
  return {
    settings: { fullTextSearchEnabled: true },
    index: {
      version: 1, updatedAt: 1,
      records: {
        [bookmarkId]: {
          bookmarkId, snapshotId: `snapshot-${bookmarkId}`,
          fullTextStorage: 'idb', fullTextRef: `text-${bookmarkId}`
        }
      }
    }
  }
}

try {
  const originalTabQuery = chrome.tabs.query
  const originalPermissions = chrome.permissions
  const liveUrl = 'https://example.test/open-tab-readiness'
  try {
    chrome.permissions = { contains: async () => true }
    for (const [query, hasLiveTab, changeQuery, expectedOpens] of [
      ['has:open', true, false, [liveUrl]], ['-has:open', true, false, []],
      ['-has:open', false, false, [liveUrl]], ['has:open', true, true, []]
    ]) {
      controller.cleanupPopupController()
      installBookmarks([bookmark('open-tab-readiness', 'Only bookmark', liveUrl)])
      const response = deferred(), started = deferred()
      let reads = 0
      chrome.tabs.query = (filter, callback) => {
        if (Object.keys(filter).length) return originalTabQuery(filter, callback)
        reads += 1
        started.resolve()
        return response.promise
      }
      controller.setSearchQuery(query)
      pressEnter()
      await started.promise
      assert.deepEqual(openedUrls, [], 'Enter never opens a provisional open-tab result')
      assert.equal(controller.isPopupSearchPending(), true, 'the first tab read is a search dependency')
      if (changeQuery) controller.setSearchQuery('no matching bookmark')
      response.resolve(hasLiveTab ? [{ id: 71, windowId: 1, url: liveUrl }] : [])
      await response.promise
      await finishCooperativeSearch()
      controller.render()
      assert.equal(reads, 1)
      assert.deepEqual(openedUrls, expectedOpens, 'only the current, final result can consume Enter')
    }
  } finally {
    chrome.tabs.query = originalTabQuery
    if (originalPermissions === undefined) delete chrome.permissions
    else chrome.permissions = originalPermissions
    controller.cleanupPopupController()
  }
  await controller.settleActivityForTest()
  const activity = localStorageData.curatorBookmarkNewTabActivity.records['open-tab-readiness']
  assert.equal(activity.openCount, 2, 'only completed activations contribute to bookmark frequency')
  assert.equal(activity.url, liveUrl)
  installBookmarks([
    bookmark('literal', 'Not found'),
    bookmark('unrelated', 'Neutral'),
    bookmark('chinese', '我爱我家'),
    bookmark('recent-word', 'New'),
    bookmark('date-word', '昨天')
  ])
  for (const [query, id] of [['"not found"', 'literal'], ['"我爱我家"', 'chinese'], ['"new"', 'recent-word'], ['"昨天"', 'date-word']]) {
    assert.deepEqual(controller.searchBookmarks(query, state.allBookmarks).map((result) => result.id), [id])
  }
  installBookmarks([bookmark('dotted-title', 'React.js'), bookmark('compact-title', 'ReactJS')])
  assert.deepEqual(controller.searchBookmarksFirstBatch('"react.js"', state.allBookmarks).results.map((row) => row.id), ['dotted-title'],
    'the provisional first batch must also respect literal punctuation')

  installBookmarks([
    { ...bookmark('any-discussion', 'Any牌路由器使用指南!', 'https://linux.do/t/topic/1779614'), dateAdded: 2 },
    bookmark('any-home', 'Any Router', 'https://anyrouter.top/')
  ])
  controller.setSearchQuery('site:anyrouter.top "any" -unwanted', { immediate: true })
  const corroboratedRows = controller.getSearchResultRows()
  assert.equal(corroboratedRows[0].bookmarkId, 'any-home')
  assert.deepEqual(corroboratedRows[0].reasonTokens, [], 'visible title and domain matches need no duplicate explanation')
  assert.match(corroboratedRows[0].reasonTitle, /命中：标题/)
  assert.match(corroboratedRows[0].reasonTitle, /命中：站点/)
  assert.deepEqual(corroboratedRows[0].presentation.titleTerms, ['any'])
  assert.deepEqual(corroboratedRows[0].presentation.domainTerms, ['any'])
  assert.equal(corroboratedRows[0].highlightQuery, 'any', 'quotes, operators and exclusions are not highlight terms')
  pressEnter()
  assert.deepEqual(openedUrls, ['https://anyrouter.top/'])

  installBookmarks([
    ...Array.from({ length: 9000 }, (_, index) => ({
      ...bookmark(`any-early-${index}`, `Any Router guide ${index}`, `https://discussion.invalid/${index}`), dateAdded: 2 + index
    })),
    bookmark('any-tail', 'Any Router', 'https://anyrouter.top/')
  ])
  controller.setSearchQuery('any')
  pressEnter()
  assert.deepEqual(openedUrls, [], 'cold Enter waits for title + hostname ranking beyond the preview')
  await finishCooperativeSearch()
  assert.deepEqual(openedUrls, ['https://anyrouter.top/'], 'cold Enter opens the older corroborated site, not a newer title-only result')

  const fuzzyTarget = bookmark('fuzzy-editor', 'Visual Studio Code', 'https://code.visualstudio.com/')
  installBookmarks([
    bookmark('weak-url', 'Unrelated collection', 'https://example.test/vscode'),
    fuzzyTarget,
    ...Array.from({ length: 1300 }, (_, index) => bookmark(`fuzzy-${index}`, 'Neutral'))
  ])
  controller.setSearchQuery('vscode')
  pressEnter()
  await finishCooperativeSearch()
  assert.deepEqual(openedUrls, [fuzzyTarget.url], 'fast Enter must use the final fuzzy ranking, not a weak provisional URL match')

  const lateExact = bookmark('late-exact', 'Reference Manual')
  const earlyPrefixes = Array.from({ length: 9000 }, (_, index) =>
    bookmark(`early-prefix-${index}`, `Reference Manual supplemental ${index}`))
  installBookmarks([...earlyPrefixes, lateExact])
  controller.setSearchQuery('reference manual')
  assert.equal(state.searchPending, true, 'a cold first batch must leave the unscanned tail pending')
  assert.notEqual(state.searchResults[0]?.id, lateExact.id, 'the first batch has not reached the exact title')
  pressEnter()
  assert.deepEqual(openedUrls, [], 'a provisional prefix must not open before ranking finishes')
  await finishCooperativeSearch()
  assert.equal(state.searchResults[0]?.id, lateExact.id, 'the completed ranking finds the late exact title')
  assert.deepEqual(openedUrls, [lateExact.url], 'automatic preview selection must not override the final top result')

  for (const flushSelection of [false, true]) {
    installBookmarks([...earlyPrefixes, lateExact])
    controller.setSearchQuery('reference manual')
    const selectedPreview = state.searchResults[1]
    controller.handleDocumentKeydown({ key: 'ArrowDown', target: null, defaultPrevented: false, preventDefault() {} })
    if (flushSelection) {
      for (const [id, callback] of [...frames]) {
        frames.delete(id)
        callback(0)
      }
      assert.equal(state.activeResultIndex, 1, 'the selected preview has reached the rendered state')
    }
    pressEnter()
    await finishCooperativeSearch()
    assert.deepEqual(openedUrls, [selectedPreview.url], `explicit selection survives final reordering (flushed=${flushSelection})`)
  }
  installBookmarks([...earlyPrefixes, lateExact])
  controller.setSearchQuery('reference manual')
  pressEnter()
  await finishCooperativeSearch()
  assert.deepEqual(openedUrls, [lateExact.url], 'a new search must not reuse a previous explicit selection')

  const siteBookmarks = [
    bookmark('site', 'GitHub', 'https://github.com/openai'),
    bookmark('subdomain', 'GitHub Docs', 'https://docs.github.com/en'),
    bookmark('substring-host', 'Other', 'https://notgithub.com/openai'),
    bookmark('url-only', 'Source', 'https://example.org/?source=github.com')
  ]
  const expectedSiteIds = ['site', 'subdomain']
  for (const fillerCount of [0, 1200]) {
    installBookmarks([...siteBookmarks, ...Array.from({ length: fillerCount }, (_, index) => bookmark(`filler-${index}`, 'Neutral'))])
    assert.deepEqual(controller.searchBookmarks('site:github.com', state.allBookmarks).map((row) => row.id).sort(), expectedSiteIds)
    assert.deepEqual((await controller.searchBookmarksCooperatively('site:github.com', state.allBookmarks, {
      isActive: () => true, yieldWork: () => Promise.resolve()
    })).map((row) => row.id).sort(), expectedSiteIds)
    assert.ok(controller.searchBookmarks('url:github.com', state.allBookmarks).some((row) => row.id === 'url-only'))
    for (const query of ['site:github.com zqxvunique', 'folder:bookmarks zqxvunique', 'recent zqxvunique', 'site:github.com recent zqxvunique']) {
      assert.deepEqual(controller.searchBookmarks(query, state.allBookmarks), [], `${query} must not match the filter/sort alone`)
      assert.deepEqual(await controller.searchBookmarksCooperatively(query, state.allBookmarks, {
        isActive: () => true, yieldWork: () => Promise.resolve()
      }), [], `${query} must have the same semantics during cooperative search`)
    }
    assert.equal(controller.searchBookmarks('site:github.com docs', state.allBookmarks)[0]?.id, 'subdomain')
    assert.ok(controller.searchBookmarks('recent', state.allBookmarks).length, 'a standalone recency query should still browse recent bookmarks')
  }

  const oldBookmark = bookmark('alpha', 'Alpha document')
  const newBookmark = bookmark('beta', 'Beta manual')
  installBookmarks([oldBookmark, newBookmark])
  controller.setSearchQuery('alpha document', { immediate: true })
  controller.setSearchQuery('beta manual')
  assert.equal(state.debouncedQuery, 'beta manual', 'local search must apply input without a timer')
  assert.equal(pressEnter().defaultPrevented, true)
  assert.deepEqual(openedUrls, [newBookmark.url], 'fast Enter must open the latest query result')
  assert.equal(state.searchTimer, null, 'flushing Enter should cancel the delayed duplicate search independently of pinyin warmup')

  openedUrls.length = 0
  controller.setSearchQuery('')
  pressEnter()
  assert.deepEqual(openedUrls, [], 'clearing the input then pressing Enter must not open the old result')

  controller.setSearchQuery('alpha document', { immediate: true })
  controller.setSearchQuery('beta manual')
  pressEnter(true)
  pressEnter(false, { keyCode: 229 })
  assert.deepEqual(openedUrls, [], 'IME confirmation must not trigger bookmark activation')
  assert.equal(state.debouncedQuery, 'beta manual', 'IME confirmation must not activate the applied query')

  const broadMatches = Array.from({ length: 25 }, (_, index) => bookmark(`broad-${index}`, `Beta manual extra ${index}`))
  installBookmarks([oldBookmark, newBookmark, ...broadMatches, ...Array.from({ length: 9000 }, (_, index) => bookmark(`entry-${index}`, 'Neutral'))])
  controller.setSearchQuery('beta manual')
  pressEnter()
  assert.equal(state.searchPending, true)
  assert.deepEqual(openedUrls, [], 'Enter must wait for the latest cooperative ranking to settle')
  await finishCooperativeSearch()
  assert.deepEqual(openedUrls, [newBookmark.url], 'the queued Enter must open the completed query without requiring a second keypress')
  installBookmarks([oldBookmark, newBookmark, ...broadMatches, ...Array.from({ length: 9000 }, (_, index) => bookmark(`cancel-${index}`, 'Neutral'))])
  controller.setSearchQuery('beta manual')
  pressEnter()
  controller.setSearchQuery('alpha document', { immediate: true })
  await finishCooperativeSearch()
  assert.deepEqual(openedUrls, [], 'editing a query cancels its pending activation')
  controller.setSearchQuery('beta manual', { immediate: true })
  pressEnter()
  controller.handleDocumentKeydown({ key: 'Escape', target: null, defaultPrevented: false, preventDefault() {} })
  await finishCooperativeSearch()
  assert.deepEqual(openedUrls, [], 'Escape cancels a pending activation')

  controller.setSearchQuery('manual beta')
  pressEnter()
  assert.equal(state.searchPending, true)
  controller.cancelPendingSearchActivation()
  await finishCooperativeSearch()
  assert.deepEqual(openedUrls, [], 'a new pointer interaction cancels the queued keyboard activation')

  controller.setSearchQuery('beta manual', { immediate: true })
  await finishCooperativeSearch()
  openedUrls.length = 0
  state.naturalSearchPending = true
  pressEnter()
  assert.deepEqual(openedUrls, [], 'an unfinished semantic query must not activate a stale selection')
  state.naturalSearchPending = false
  controller.setSearchQuery('', { immediate: true })

  installBookmarks([oldBookmark, newBookmark])
  state.naturalSearchEnabled = true
  controller.setSearchQuery('alpha')
  assert.equal(state.contentRenderedViewModel.mainState?.kind, 'loading',
    'The first semantic query suspends actions on the old bookmark list during debounce')
  state.naturalSearchEnabled = false
  controller.setSearchQuery('alpha document', { immediate: true })
  state.naturalSearchEnabled = true
  controller.setSearchQuery('alpha documents')
  controller.setSearchQuery('alpha document')
  assert.equal(controller.isPopupSearchPending(), true, 'Backspacing to the last query still has a scheduled search')
  assert.equal(state.contentRenderedViewModel.mainState?.kind, 'loading',
    'Backspacing during debounce must not flash an empty result')
  state.searchCache.set(controller.getSearchCacheKey(`natural:${controller.getNaturalSearchDateBucket()}:beta manual`),
    controller.searchBookmarks('beta manual', state.allBookmarks))
  controller.setSearchQuery('beta manual')
  pressEnter()
  assert.equal(state.naturalSearchPending, true, 'cached semantic results must still wait for asynchronous provider/plan validation')
  assert.deepEqual(openedUrls, [], 'a cached semantic query must not activate the previous query while validating its plan')
  controller.cleanupPopupController()

  installBookmarks([oldBookmark, newBookmark])
  controller.setSearchQuery('beta manual', { immediate: true })
  pressEnter(false, { ctrlKey: true })
  assert.equal(openedTabs[0].active, false, 'Ctrl Enter opens a background tab')
  assert.equal(state.searchQuery, 'beta manual')
  pressEnter(false, { metaKey: true })
  assert.equal(openedTabs[1].active, false, 'Command Enter uses the same background behavior')
  pressEnter(false, { altKey: true })
  for (let step = 0; step < 10; step++) await Promise.resolve()
  assert.deepEqual(updatedTabs, [{ id: 77, url: newBookmark.url }], 'Alt Enter resolves and updates the current tab')

  installBookmarks([oldBookmark, newBookmark, ...broadMatches,
    ...Array.from({ length: 25 }, (_, index) => bookmark(`alpha-${index}`, `Alpha document extra ${index}`)),
    ...Array.from({ length: 9000 }, (_, index) => bookmark(`keyboard-${index}`, 'Neutral'))])
  controller.setSearchQuery('beta manual')
  pressEnter(false, { ctrlKey: true })
  await finishCooperativeSearch()
  assert.equal(openedTabs[0].active, false, 'queued Enter retains its opening disposition')
  controller.setSearchQuery('alpha document')
  pressEnter()
  controller.handleDocumentKeydown({ key: '/', ctrlKey: true, target: null, defaultPrevented: false, preventDefault() {} })
  assert.equal(controller.isPopupKeyboardHelpOpen(), true)
  await finishCooperativeSearch()
  assert.equal(openedTabs.length, 1, 'opening help cancels a queued bookmark activation')
  pressEnter()
  assert.equal(openedTabs.length, 1, 'Enter inside help must not open an underlying result')
  controller.handleDocumentKeydown({ key: 'Escape', target: null, defaultPrevented: false, preventDefault() {} })
  assert.equal(controller.isPopupKeyboardHelpOpen(), false)
  assert.equal(state.searchQuery, 'alpha document', 'closing help retains the search')

  const oldSnapshot = snapshotFor('old-snapshot')
  const newSnapshot = snapshotFor('new-snapshot')
  installBookmarks([bookmark('old-snapshot', 'Old page')], oldSnapshot)
  const readStarted = deferred()
  const oldRead = deferred()
  const restoreReads = controller.setContentFullTextOperationsForTest({
    getMany: () => { readStarted.resolve(); return oldRead.promise }
  })
  try {
    state.searchSnapshotFullTextPending = true
    const oldWarmup = controller.warmPopupSnapshotFullTextIndex(oldSnapshot, state.searchSnapshotFullTextRunId)
    await readStarted.promise
    const nextCatalog = installBookmarks([bookmark('new-snapshot', 'New page')], newSnapshot)
    const pinyinRunId = state.pinyinEnrichmentRunId
    oldRead.resolve(new Map([['text-old-snapshot', 'old snapshot content']]))
    await oldWarmup
    assert.equal(controller.readCatalogForTest(), nextCatalog, 'an obsolete warmup must not replace the refreshed catalog')
    assert.equal(state.searchSnapshotFullTextReady, false, 'the new light index must still be eligible for full-text enrichment')
    assert.equal(state.pinyinEnrichmentRunId, pinyinRunId, 'an obsolete completion must not reset the new pinyin job')
  } finally {
    restoreReads()
  }

  const restoreCurrentReads = controller.setContentFullTextOperationsForTest({
    getMany: async () => new Map([['text-new-snapshot', 'unique fulltext phrase']])
  })
  try {
    state.searchSnapshotFullTextPending = true
    await controller.warmPopupSnapshotFullTextIndex(newSnapshot, state.searchSnapshotFullTextRunId)
    assert.equal(state.searchSnapshotFullTextReady, true)
    assert.equal(state.searchSnapshotFullTextPending, false)
    assert.equal(controller.searchBookmarks('"unique fulltext phrase"', state.allBookmarks)[0]?.id, 'new-snapshot')
  } finally {
    restoreCurrentReads()
  }

  // A completed light scan is still provisional while pinyin is being prepared.
  installBookmarks([
    bookmark('cold-weak-url', 'Unrelated', 'https://neutral.invalid/kaw'),
    bookmark('cold-card-target', '卡网订阅', 'https://cards.invalid/')
  ])
  controller.setSearchQuery('kaw')
  pressEnter()
  assert.deepEqual(openedUrls, [], 'Enter waits for requested pinyin, even after the light scan finishes')
  await finishCooperativeSearch()
  assert.deepEqual(openedUrls, ['https://cards.invalid/'])

  installBookmarks([bookmark('empty-cold-card', '卡网订阅', 'https://cards.invalid/empty')])
  controller.setSearchQuery('kw订阅')
  pressEnter()
  await finishCooperativeSearch()
  assert.deepEqual(openedUrls, ['https://cards.invalid/empty'], 'Enter on an empty provisional set is retained through pinyin preparation')

  installBookmarks([bookmark('cancel-cold-card', '卡网订阅', 'https://cards.invalid/cancel')])
  controller.setSearchQuery('ｋａｗ')
  pressEnter()
  controller.handleDocumentKeydown({ key: 'Escape', target: null, defaultPrevented: false, preventDefault() {} })
  for (let n = 0; n < 30; n++) {
    for (const [id, callback] of [...timers]) { timers.delete(id); callback() }
    await Promise.resolve()
  }
  assert.deepEqual(openedUrls, [], 'Escape cancels a pending pinyin activation')

  installBookmarks([bookmark('metadata-page', 'React')])
  state.searchMetadataPending = true
  controller.setSearchQuery('react')
  pressEnter()
  assert.deepEqual(openedUrls, [], 'the initial metadata projection also belongs to search readiness')
  state.searchMetadataPending = false
  controller.runSearch()
  controller.render()
  assert.deepEqual(openedUrls, ['https://example.test/metadata-page'])

  const excludedSnapshot = snapshotFor('body-excluded')
  installBookmarks([
    bookmark('body-excluded', 'React', 'https://blocked.invalid/'),
    bookmark('body-allowed', 'React guide', 'https://allowed.invalid/')
  ], excludedSnapshot)
  const bodyRead = deferred()
  const bodyStarted = deferred()
  const restoreBodyRead = controller.setContentFullTextOperationsForTest({ getMany: () => { bodyStarted.resolve(); return bodyRead.promise } })
  try {
    controller.setSearchQuery('react -advertisement')
    pressEnter()
    for (let n = 0; n < 10; n++) {
      for (const [id, callback] of [...timers]) { timers.delete(id); callback() }
      await Promise.resolve()
    }
    await bodyStarted.promise
    assert.deepEqual(openedUrls, [], 'negative conditions must wait for their body field')
    bodyRead.resolve(new Map([['text-body-excluded', 'advertisement']]))
    await finishCooperativeSearch()
    assert.deepEqual(openedUrls, ['https://allowed.invalid/'])
  } finally { restoreBodyRead() }

  const previousDocument = globalThis.document
  const previousElement = globalThis.Element
  const previousHtmlElement = globalThis.HTMLElement
  try {
    class MockElement {
      constructor({
        attributes = {},
        id = '',
        matchedSelectors = []
      } = {}) {
        this.attributes = { ...attributes }
        this.dataset = {}
        this.id = id
        this.matchedSelectors = new Set(matchedSelectors)
        this.focusedCount = 0
        this.blurredCount = 0
      }
      removeAttribute(name) {
        delete this.attributes[name]
      }
      closest(selector) {
        if (this.matchedSelectors.has(selector)) {
          return this
        }
        return null
      }
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null
      }
      hasAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attributes, name)
      }
      focus() {
        this.focusedCount += 1
      }
      blur() {
        this.blurredCount += 1
      }
    }

    globalThis.Element = MockElement
    globalThis.HTMLElement = MockElement

    const embeddedShell = new MockElement({
      id: 'popup-app-shell',
      attributes: { tabindex: '-1' },
      matchedSelectors: ['#popup-root']
    })
    const optionsMain = new MockElement({
      id: 'options-main',
      attributes: { 'data-section-key': 'bookmarks', tabindex: '-1' },
      matchedSelectors: ['#options-main']
    })
    const activeBookmarksNavLink = new MockElement({
      matchedSelectors: [
        'button, a[href], input, textarea, select, [contenteditable="true"], [role="treeitem"]',
        'aside[aria-label="设置导航"] a[data-options-section="bookmarks"][aria-current="page"]'
      ]
    })
    const otherSidebarNavLink = new MockElement({
      matchedSelectors: [
        'button, a[href], input, textarea, select, [contenteditable="true"], [role="treeitem"]'
      ]
    })
    const settingsSearchInput = new MockElement({
      id: 'options-settings-search',
      matchedSelectors: [
        'input, textarea, [contenteditable="true"]',
        'button, a[href], input, textarea, select, [contenteditable="true"], [role="treeitem"]'
      ]
    })
    let openFloatingOverlay = false

    globalThis.document = {
      activeElement: null,
      body: new MockElement(),
      documentElement: {
        dataset: { curatorSurface: 'options' },
        getAttribute(name) {
          return name === 'data-curator-surface' ? 'options' : null
        }
      },
      getElementById(id) {
        if (id === 'popup-app-shell') return embeddedShell
        if (id === 'options-settings-search') return settingsSearchInput
        return null
      },
      querySelector(selector) {
        if (openFloatingOverlay && selector.includes('#search-help-popover[data-open]')) {
          return new MockElement({ id: 'search-help-popover' })
        }
        return null
      }
    }

    installBookmarks([
      bookmark('opt-first', 'First option bookmark', 'https://options.invalid/1'),
      bookmark('opt-second', 'Second option bookmark', 'https://options.invalid/2')
    ])
    state.keyboardPane = 'bookmarks'
    state.activeResultIndex = -1

    const arrowFromNav = {
      key: 'ArrowDown',
      target: activeBookmarksNavLink,
      isComposing: false,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true }
    }
    controller.handleDocumentKeydown(arrowFromNav)
    assert.equal(arrowFromNav.defaultPrevented, true, 'ArrowDown from active #bookmarks nav link should immediately highlight bookmarks')
    assert.equal(state.keyboardPane, 'bookmarks')
    assert.equal(state.activeResultIndex, 0)
    assert.equal(embeddedShell.focusedCount, 1, 'activating from nav should move focus into #popup-app-shell')

    const enterFromShell = {
      key: 'Enter',
      target: embeddedShell,
      isComposing: false,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true }
    }
    controller.handleDocumentKeydown(enterFromShell)
    assert.equal(enterFromShell.defaultPrevented, true)
    assert.deepEqual(openedUrls, ['https://options.invalid/1'])

    const enterFromNav = {
      key: 'Enter',
      target: activeBookmarksNavLink,
      isComposing: false,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true }
    }
    controller.handleDocumentKeydown(enterFromNav)
    assert.equal(enterFromNav.defaultPrevented, false, 'Enter on the sidebar link must keep native navigation')

    const arrowFromOtherNav = {
      key: 'ArrowDown',
      target: otherSidebarNavLink,
      isComposing: false,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true }
    }
    controller.handleDocumentKeydown(arrowFromOtherNav)
    assert.equal(arrowFromOtherNav.defaultPrevented, false, 'other sidebar nav links must not be hijacked')
    assert.equal(state.activeResultIndex, 0)

    const arrowFromOptionsMain = {
      key: 'ArrowDown',
      target: optionsMain,
      isComposing: false,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true }
    }
    controller.handleDocumentKeydown(arrowFromOptionsMain)
    assert.equal(arrowFromOptionsMain.defaultPrevented, true, 'ArrowDown on #options-main should advance bookmark highlight')
    assert.equal(state.activeResultIndex, 1)

    const commandKInOptions = {
      key: 'k',
      ctrlKey: true,
      target: embeddedShell,
      isComposing: false,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true }
    }
    controller.handleDocumentKeydown(commandKInOptions)
    assert.equal(commandKInOptions.defaultPrevented, false, 'Ctrl+K in options must remain owned by settings search')

    controller.setSearchQuery('opt')
    await finishCooperativeSearch()
    openFloatingOverlay = true
    const escapeWithPopover = {
      key: 'Escape',
      target: embeddedShell,
      isComposing: false,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true }
    }
    controller.handleDocumentKeydown(escapeWithPopover)
    assert.equal(escapeWithPopover.defaultPrevented, false, 'Escape while search help popover is open must let the popover dismiss first')
    assert.equal(state.searchQuery, 'opt', 'Escape while search help popover is open must not clear search query')
  } finally {
    globalThis.document = previousDocument
    if (previousElement === undefined) delete globalThis.Element
    else globalThis.Element = previousElement
    if (previousHtmlElement === undefined) delete globalThis.HTMLElement
    else globalThis.HTMLElement = previousHtmlElement
  }

  console.log('Popup search, Enter, IME, pinyin readiness and full-text lifecycle regressions passed.')
} finally {
  await controller.settleActivityForTest()
  controller.cleanupPopupController()
  for (const [name, descriptor] of originalGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else delete globalThis[name]
  }
}
