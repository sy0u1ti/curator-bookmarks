import assert from 'node:assert/strict'
import test from 'node:test'
import {
  CURATOR_CONTEXT_MENU_ARCHIVE_PAGE,
  CURATOR_CONTEXT_MENU_CLIP_SELECTION,
  CURATOR_CONTEXT_MENU_OPEN_SIDEPANEL,
  CURATOR_CONTEXT_MENU_READ_LATER_LINK,
  CURATOR_CONTEXT_MENU_READ_LATER_PAGE,
  CURATOR_CONTEXT_MENU_SAVE_LINK,
  CURATOR_CONTEXT_MENU_SAVE_PAGE,
  appendSelectionHighlightToNotes,
  buildBookmarkSearchCandidatesForClip,
  buildTextFragmentUrl,
  cleanClipHashRouteUrl,
  createClipBookmarkUrlMatcher,
  createClipBookmarkUrlMatchers,
  createPreservedClipBookmarkGuard,
  extractContentHashRoute,
  selectBestClipBookmarkCandidate,
  stripTextFragmentDirectiveFromUrl,
  getCuratorContextMenuDefinitions,
  handleCuratorContextMenuClick,
  syncCuratorContextMenus,
  tryAppendHighlightClipToNotes,
  type ContextMenuClickDeps
} from './context-menus.js'

test('getCuratorContextMenuDefinitions exposes all seven Curator menu entries', () => {
  const definitions = getCuratorContextMenuDefinitions()
  assert.equal(definitions.length, 7)

  assert.deepEqual(definitions[0], {
    id: CURATOR_CONTEXT_MENU_SAVE_PAGE,
    title: '收藏此页面到待整理',
    contexts: ['page'],
    documentUrlPatterns: ['http://*/*', 'https://*/*']
  })
  assert.deepEqual(definitions[1], {
    id: CURATOR_CONTEXT_MENU_SAVE_LINK,
    title: '收藏此链接到待整理',
    contexts: ['link'],
    targetUrlPatterns: ['http://*/*', 'https://*/*']
  })
  assert.deepEqual(definitions[2], {
    id: CURATOR_CONTEXT_MENU_READ_LATER_PAGE,
    title: '加入稍后阅读',
    contexts: ['page'],
    documentUrlPatterns: ['http://*/*', 'https://*/*']
  })
  assert.deepEqual(definitions[3], {
    id: CURATOR_CONTEXT_MENU_READ_LATER_LINK,
    title: '将此链接加入稍后阅读',
    contexts: ['link'],
    targetUrlPatterns: ['http://*/*', 'https://*/*']
  })
  assert.deepEqual(definitions[4], {
    id: CURATOR_CONTEXT_MENU_CLIP_SELECTION,
    title: '摘录选中文字到 Curator',
    contexts: ['selection'],
    documentUrlPatterns: ['http://*/*', 'https://*/*']
  })
  assert.deepEqual(definitions[5], {
    id: CURATOR_CONTEXT_MENU_ARCHIVE_PAGE,
    title: '存档当前网页（离线 MHTML）',
    contexts: ['page'],
    documentUrlPatterns: ['http://*/*', 'https://*/*']
  })
  assert.deepEqual(definitions[6], {
    id: CURATOR_CONTEXT_MENU_OPEN_SIDEPANEL,
    title: '打开 Curator 书签侧栏',
    contexts: ['page', 'link', 'selection']
  })
})

test('buildTextFragmentUrl creates spec-compliant text fragment deep links', () => {
  const shortFragment = buildTextFragmentUrl(
    'https://example.com/docs?v=1#old-hash',
    'local-first bookmark manager'
  )
  assert.equal(
    shortFragment,
    'https://example.com/docs?v=1#:~:text=local%2Dfirst%20bookmark%20manager'
  )

  const longSelection = 'Curator keeps all your bookmarks searchable offline with fast pinyin support and zero cloud lock-in for power users'
  const rangeFragment = buildTextFragmentUrl('https://example.com/guide', longSelection)
  assert.ok(rangeFragment.startsWith('https://example.com/guide#:~:text='))
  assert.ok(rangeFragment.includes(','))
})

test('appendSelectionHighlightToNotes appends quote with deep link and clips cleanly within limit', () => {
  const appended = appendSelectionHighlightToNotes(
    '已有笔记',
    '核心观点摘要',
    'https://example.com/a#:~:text=%E6%A0%B8%E5%BF%83',
    500
  )
  assert.ok(appended.includes('已有笔记'))
  assert.ok(appended.includes('> 核心观点摘要'))
  assert.ok(appended.includes('https://example.com/a#:~:text='))

  const existingLong = 'x'.repeat(980)
  const clipped = appendSelectionHighlightToNotes(existingLong, '新摘录', 'https://example.com/b#:~:text=new', 1000)
  assert.ok(clipped.length <= 1000)
  assert.ok(clipped.startsWith(existingLong))
  assert.ok(clipped.includes('> 新摘录'))
  assert.equal(clipped.includes('https://example.com/b'), false)
})

test('tryAppendHighlightClipToNotes never wipes existing notes or slices percent-encoded URLs', () => {
  const existingNotes = `已有重要笔记：${'核心研究记录与背景说明。'.repeat(28)}`
  assert.ok(existingNotes.length >= 327)

  const longUrl = `https://docs.example.test/architecture/local-first/bookmarks/knowledge-graph/${'segment-'.repeat(18)}detail?workspace=curator&tab=notes`
  assert.ok(longUrl.length >= 220)

  const chineseSelection =
    '本地优先书签管理扩展在保存摘录时必须完整保留已有笔记，同时使用紧凑的文本片段定位链接，绝对不能把百分号编码截断导致链接损坏。'

  const fragmentUrl = buildTextFragmentUrl(longUrl, chineseSelection)
  assert.ok(fragmentUrl.startsWith(`${longUrl}#:~:text=`))
  const fragmentQuery = fragmentUrl.slice(fragmentUrl.indexOf('#:~:text=') + '#:~:text='.length)
  assert.ok(fragmentQuery.length <= 165)
  assert.doesNotThrow(() => decodeURIComponent(fragmentQuery))

  const appended = tryAppendHighlightClipToNotes(existingNotes, chineseSelection, fragmentUrl, 1000)
  assert.equal(appended.appended, true)
  assert.equal(appended.truncatedFragment, false)
  assert.ok(appended.notes.startsWith(existingNotes))
  assert.ok(appended.notes.includes(fragmentUrl))
  assert.ok(appended.notes.length <= 1000)
  assert.equal(/%(?:[0-9a-fA-F]?$|[0-9a-fA-F][^0-9a-fA-F]|[^0-9a-fA-F])/.test(appended.notes), false)

  const nearFullExisting = '记'.repeat(720)
  const pageUrlFallback = tryAppendHighlightClipToNotes(nearFullExisting, chineseSelection, fragmentUrl, 1000)
  assert.equal(pageUrlFallback.appended, true)
  assert.equal(pageUrlFallback.truncatedFragment, true)
  assert.ok(pageUrlFallback.notes.startsWith(nearFullExisting))
  assert.ok(pageUrlFallback.notes.includes('> '))
  assert.ok(pageUrlFallback.notes.includes(longUrl))
  assert.equal(pageUrlFallback.notes.includes('#:~:text='), false)
  assert.equal(/%(?:[0-9a-fA-F]?$|[0-9a-fA-F][^0-9a-fA-F]|[^0-9a-fA-F])/.test(pageUrlFallback.notes), false)
  assert.ok(pageUrlFallback.notes.length <= 1000)

  const fullExisting = '满'.repeat(996)
  const fullResult = tryAppendHighlightClipToNotes(fullExisting, chineseSelection, fragmentUrl, 1000)
  assert.deepEqual(fullResult, {
    appended: false,
    notes: fullExisting,
    reason: 'notes-full'
  })

  const emptySelectionResult = tryAppendHighlightClipToNotes(existingNotes, '   \n\t ', fragmentUrl, 1000)
  assert.deepEqual(emptySelectionResult, {
    appended: false,
    notes: existingNotes,
    reason: 'empty-selection'
  })
})

test('handleCuratorContextMenuClick routes clip-selection to clipSelectionToBookmark with fragmentUrl', async () => {
  let clippedPayload: { url: string; title: string; selectionText: string; fragmentUrl: string } | null = null
  const result = await handleCuratorContextMenuClick(
    {
      menuItemId: CURATOR_CONTEXT_MENU_CLIP_SELECTION,
      pageUrl: 'https://example.com/post',
      selectionText: '  Important   quote  '
    },
    { id: 7, url: 'https://example.com/post', title: 'Post Title', windowId: 1 },
    {
      captureUrlToInbox: async () => {
        throw new Error('should call clipSelectionToBookmark instead')
      },
      clipSelectionToBookmark: async (payload) => {
        clippedPayload = payload
      },
      openSidePanel: async () => {}
    }
  )

  assert.deepEqual(result, { handled: true, action: 'clip-selection' })
  assert.equal(clippedPayload?.selectionText, 'Important quote')
  assert.equal(clippedPayload?.fragmentUrl, 'https://example.com/post#:~:text=Important%20quote')
})

test('syncCuratorContextMenus removes existing items before creating definitions for callback and promise APIs', async () => {
  const events: string[] = []
  const createdIds: string[] = []

  const callbackApi = {
    removeAll(callback: () => void) {
      events.push('removeAll-callback')
      callback()
    },
    create(properties: chrome.contextMenus.CreateProperties, callback?: () => void) {
      events.push(`create:${properties.id}`)
      createdIds.push(String(properties.id))
      callback?.()
      return String(properties.id)
    }
  } as unknown as typeof chrome.contextMenus

  await syncCuratorContextMenus(callbackApi)
  assert.equal(events[0], 'removeAll-callback')
  assert.deepEqual(createdIds, [
    CURATOR_CONTEXT_MENU_SAVE_PAGE,
    CURATOR_CONTEXT_MENU_SAVE_LINK,
    CURATOR_CONTEXT_MENU_READ_LATER_PAGE,
    CURATOR_CONTEXT_MENU_READ_LATER_LINK,
    CURATOR_CONTEXT_MENU_CLIP_SELECTION,
    CURATOR_CONTEXT_MENU_ARCHIVE_PAGE,
    CURATOR_CONTEXT_MENU_OPEN_SIDEPANEL
  ])

  const promiseEvents: string[] = []
  const promiseApi = {
    removeAll() {
      promiseEvents.push('removeAll-promise')
      return Promise.resolve()
    },
    create(properties: chrome.contextMenus.CreateProperties) {
      promiseEvents.push(`create:${properties.id}`)
      return String(properties.id)
    }
  } as unknown as typeof chrome.contextMenus

  await syncCuratorContextMenus(promiseApi)
  assert.deepEqual(promiseEvents, [
    'removeAll-promise',
    `create:${CURATOR_CONTEXT_MENU_SAVE_PAGE}`,
    `create:${CURATOR_CONTEXT_MENU_SAVE_LINK}`,
    `create:${CURATOR_CONTEXT_MENU_READ_LATER_PAGE}`,
    `create:${CURATOR_CONTEXT_MENU_READ_LATER_LINK}`,
    `create:${CURATOR_CONTEXT_MENU_CLIP_SELECTION}`,
    `create:${CURATOR_CONTEXT_MENU_ARCHIVE_PAGE}`,
    `create:${CURATOR_CONTEXT_MENU_OPEN_SIDEPANEL}`
  ])
})

test('syncCuratorContextMenus handles missing API, runtime.lastError, and creation failures gracefully', async () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome
  try {
    delete (globalThis as { chrome?: unknown }).chrome
    await assert.doesNotReject(() => syncCuratorContextMenus())

    let readLastErrorCount = 0
    ;(globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        get lastError() {
          readLastErrorCount += 1
          return { message: 'Cannot create item with duplicate id' }
        }
      }
    }

    let createAttempts = 0
    const flakyApi = {
      removeAll() {
        return Promise.reject(new Error('benign removeAll error'))
      },
      create(properties: chrome.contextMenus.CreateProperties, callback?: () => void) {
        createAttempts += 1
        if (createAttempts === 1) {
          throw new Error('sync create error')
        }
        callback?.()
        return String(properties.id)
      }
    } as unknown as typeof chrome.contextMenus

    await assert.doesNotReject(() => syncCuratorContextMenus(flakyApi))
    assert.equal(createAttempts, 7)
    assert.ok(readLastErrorCount >= 2)
  } finally {
    if (originalChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome
    } else {
      ;(globalThis as { chrome?: unknown }).chrome = originalChrome
    }
  }
})

test('handleCuratorContextMenuClick saves page with tab title or URL fallback and rejects invalid URLs', async () => {
  const captured: Array<{ url: string; title: string; tabId?: number }> = []
  const deps: ContextMenuClickDeps = {
    captureUrlToInbox: async payload => {
      captured.push(payload)
    },
    openSidePanel: async () => {}
  }

  const withTitle = await handleCuratorContextMenuClick(
    { menuItemId: CURATOR_CONTEXT_MENU_SAVE_PAGE, pageUrl: 'https://react.dev/learn' },
    { id: 42, title: '  React Learn  ', url: 'https://react.dev/learn', windowId: 7 },
    deps
  )
  assert.deepEqual(withTitle, { handled: true, action: 'save-page' })
  assert.deepEqual(captured[0], {
    url: 'https://react.dev/learn',
    title: 'React Learn',
    tabId: 42
  })

  const fallbackToUrl = await handleCuratorContextMenuClick(
    { menuItemId: CURATOR_CONTEXT_MENU_SAVE_PAGE, pageUrl: 'https://example.com/article' },
    { id: 43, title: '   ', url: 'https://example.com/article', windowId: 7 },
    deps
  )
  assert.deepEqual(fallbackToUrl, { handled: true, action: 'save-page' })
  assert.deepEqual(captured[1], {
    url: 'https://example.com/article',
    title: 'https://example.com/article',
    tabId: 43
  })

  const rejected = await handleCuratorContextMenuClick(
    { menuItemId: CURATOR_CONTEXT_MENU_SAVE_PAGE, pageUrl: 'chrome://settings' },
    { id: 44, title: 'Settings', url: 'chrome://settings', windowId: 7 },
    deps
  )
  assert.deepEqual(rejected, { handled: false, action: 'save-page', reason: 'invalid-url' })
  assert.equal(captured.length, 2)
})

test('handleCuratorContextMenuClick saves link using selectionText or derived URL title and rejects non-http links', async () => {
  const captured: Array<{ url: string; title: string; tabId?: number }> = []
  const deps: ContextMenuClickDeps = {
    captureUrlToInbox: async payload => {
      captured.push(payload)
    },
    openSidePanel: async () => {}
  }

  const withSelection = await handleCuratorContextMenuClick(
    {
      menuItemId: CURATOR_CONTEXT_MENU_SAVE_LINK,
      linkUrl: 'https://www.github.com/openai/codex',
      selectionText: '  OpenAI   Codex  '
    },
    { id: 10, windowId: 3 },
    deps
  )
  assert.deepEqual(withSelection, { handled: true, action: 'save-link' })
  assert.deepEqual(captured[0], {
    url: 'https://www.github.com/openai/codex',
    title: 'OpenAI Codex',
    tabId: 10
  })

  const derivedWithPath = await handleCuratorContextMenuClick(
    {
      menuItemId: CURATOR_CONTEXT_MENU_SAVE_LINK,
      linkUrl: 'https://www.example.com/docs/%E4%B9%A6%E7%AD%BE/'
    },
    { id: 11, windowId: 3 },
    deps
  )
  assert.deepEqual(derivedWithPath, { handled: true, action: 'save-link' })
  assert.deepEqual(captured[1], {
    url: 'https://www.example.com/docs/%E4%B9%A6%E7%AD%BE/',
    title: 'example.com/docs/书签',
    tabId: 11
  })

  const derivedRootOnly = await handleCuratorContextMenuClick(
    {
      menuItemId: CURATOR_CONTEXT_MENU_SAVE_LINK,
      linkUrl: 'https://www.react.dev/'
    },
    undefined,
    deps
  )
  assert.deepEqual(derivedRootOnly, { handled: true, action: 'save-link' })
  assert.deepEqual(captured[2], {
    url: 'https://www.react.dev/',
    title: 'react.dev'
  })

  const invalidLink = await handleCuratorContextMenuClick(
    {
      menuItemId: CURATOR_CONTEXT_MENU_SAVE_LINK,
      linkUrl: 'javascript:void(0)',
      selectionText: 'Click me'
    },
    { id: 12, windowId: 3 },
    deps
  )
  assert.deepEqual(invalidLink, { handled: false, action: 'save-link', reason: 'invalid-url' })
  assert.equal(captured.length, 3)
})

test('handleCuratorContextMenuClick opens side panel when windowId is valid and ignores unknown items', async () => {
  const openedWindowIds: number[] = []
  const deps: ContextMenuClickDeps = {
    captureUrlToInbox: async () => {},
    openSidePanel: async windowId => {
      openedWindowIds.push(windowId)
    }
  }

  const opened = await handleCuratorContextMenuClick(
    { menuItemId: CURATOR_CONTEXT_MENU_OPEN_SIDEPANEL },
    { id: 5, windowId: 99 },
    deps
  )
  assert.deepEqual(opened, { handled: true, action: 'open-sidepanel' })
  assert.deepEqual(openedWindowIds, [99])

  const missingWindow = await handleCuratorContextMenuClick(
    { menuItemId: CURATOR_CONTEXT_MENU_OPEN_SIDEPANEL },
    undefined,
    deps
  )
  assert.deepEqual(missingWindow, {
    handled: false,
    action: 'open-sidepanel',
    reason: 'missing-window-id'
  })

  const invalidWindow = await handleCuratorContextMenuClick(
    { menuItemId: CURATOR_CONTEXT_MENU_OPEN_SIDEPANEL },
    { id: 6, windowId: -1 },
    deps
  )
  assert.deepEqual(invalidWindow, {
    handled: false,
    action: 'open-sidepanel',
    reason: 'missing-window-id'
  })

  const unknown = await handleCuratorContextMenuClick(
    { menuItemId: 'unrelated-menu-item' },
    { id: 7, windowId: 99 },
    deps
  )
  assert.deepEqual(unknown, { handled: false, reason: 'unknown-menu-item' })
  assert.deepEqual(openedWindowIds, [99])
})

test('handleCuratorContextMenuClick routes page and link read-later captures safely', async () => {
  const queued: Array<{ url: string; title: string; tabId?: number }> = []
  const deps: ContextMenuClickDeps = {
    captureUrlToInbox: async () => {},
    addUrlToReadLater: async payload => {
      queued.push(payload)
    },
    openSidePanel: async () => {}
  }

  const pageResult = await handleCuratorContextMenuClick(
    {
      menuItemId: CURATOR_CONTEXT_MENU_READ_LATER_PAGE,
      pageUrl: 'https://news.ycombinator.com/item?id=1'
    },
    { id: 21, title: '  HN  Thread  ', windowId: 1 },
    deps
  )
  assert.deepEqual(pageResult, { handled: true, action: 'read-later-page' })
  assert.deepEqual(queued[0], {
    url: 'https://news.ycombinator.com/item?id=1',
    title: 'HN Thread',
    tabId: 21
  })

  const linkResult = await handleCuratorContextMenuClick(
    {
      menuItemId: CURATOR_CONTEXT_MENU_READ_LATER_LINK,
      linkUrl: 'https://www.example.com/blog/read-me'
    },
    { id: 22, windowId: 1 },
    deps
  )
  assert.deepEqual(linkResult, { handled: true, action: 'read-later-link' })
  assert.deepEqual(queued[1], {
    url: 'https://www.example.com/blog/read-me',
    title: 'example.com/blog/read-me',
    tabId: 22
  })

  const invalidLink = await handleCuratorContextMenuClick(
    {
      menuItemId: CURATOR_CONTEXT_MENU_READ_LATER_LINK,
      linkUrl: 'javascript:alert(1)'
    },
    { id: 23, windowId: 1 },
    deps
  )
  assert.deepEqual(invalidLink, {
    handled: false,
    action: 'read-later-link',
    reason: 'invalid-url'
  })

  const unconfigured = await handleCuratorContextMenuClick(
    {
      menuItemId: CURATOR_CONTEXT_MENU_READ_LATER_PAGE,
      pageUrl: 'https://example.com/'
    },
    { id: 24, windowId: 1 },
    { captureUrlToInbox: async () => {}, openSidePanel: async () => {} }
  )
  assert.deepEqual(unconfigured, {
    handled: false,
    action: 'read-later-page',
    reason: 'not-configured'
  })
  assert.equal(queued.length, 2)
})

test('handleCuratorContextMenuClick routes archive-page for http/https tabs and warns on restricted schemes', async () => {
  const archived: Array<{ tabId: number; url: string; title: string }> = []
  const invalidCalls: Array<{ reason: string; rawUrl: string }> = []
  const deps: ContextMenuClickDeps = {
    captureUrlToInbox: async () => {},
    openSidePanel: async () => {},
    archivePageTab: async (payload) => { archived.push(payload) },
    notifyInvalidArchivePage: async (reason, rawUrl) => { invalidCalls.push({ reason, rawUrl }) }
  }

  const validResult = await handleCuratorContextMenuClick(
    { menuItemId: CURATOR_CONTEXT_MENU_ARCHIVE_PAGE, pageUrl: 'https://example.test/docs/guide' },
    { id: 42, url: 'https://example.test/docs/guide', title: '  Offline  Guide ', windowId: 1 },
    deps
  )
  assert.deepEqual(validResult, { handled: true, action: 'archive-page' })
  assert.deepEqual(archived, [{ tabId: 42, url: 'https://example.test/docs/guide', title: 'Offline Guide' }])

  const warnings: unknown[][] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => { warnings.push(args) }
  try {
    const restricted = await handleCuratorContextMenuClick(
      { menuItemId: CURATOR_CONTEXT_MENU_ARCHIVE_PAGE, pageUrl: 'chrome://settings' },
      { id: 43, url: 'chrome://settings', title: 'Settings', windowId: 1 },
      deps
    )
    assert.deepEqual(restricted, { handled: false, action: 'archive-page', reason: 'invalid-url' })

    const missingTab = await handleCuratorContextMenuClick(
      { menuItemId: CURATOR_CONTEXT_MENU_ARCHIVE_PAGE, pageUrl: 'https://example.test/no-tab' },
      undefined,
      deps
    )
    assert.deepEqual(missingTab, { handled: false, action: 'archive-page', reason: 'missing-tab-id' })
  } finally {
    console.warn = originalWarn
  }

  assert.equal(archived.length, 1)
  assert.deepEqual(invalidCalls, [
    { reason: 'invalid-url', rawUrl: 'chrome://settings' },
    { reason: 'missing-tab-id', rawUrl: 'https://example.test/no-tab' }
  ])
  assert.ok(warnings.some((entry) => String(entry[0] || '').includes('[Curator] 当前页面不支持离线存档')))
})

test('R6-1: buildTextFragmentUrl preserves #/ and #!/ content hash routes and strips existing fragment directives', () => {
  // #/ route
  assert.equal(
    buildTextFragmentUrl('https://docs.example.test/app#/docs/b', 'Target passage'),
    'https://docs.example.test/app#/docs/b:~:text=Target%20passage'
  )
  // #!/ hashbang route
  assert.equal(
    buildTextFragmentUrl('https://docs.example.test/app#!/docs/b', 'Hashbang quote'),
    'https://docs.example.test/app#!/docs/b:~:text=Hashbang%20quote'
  )
  // Existing :~:text= directive must not be duplicated
  assert.equal(
    buildTextFragmentUrl('https://docs.example.test/app#/docs/b:~:text=old%20quote', 'Fresh quote'),
    'https://docs.example.test/app#/docs/b:~:text=Fresh%20quote'
  )
  assert.equal(
    buildTextFragmentUrl('https://docs.example.test/app#!/docs/b:~:text=old', 'New quote'),
    'https://docs.example.test/app#!/docs/b:~:text=New%20quote'
  )
  // Empty selection falls back to exact route page (without stale directive)
  assert.equal(
    buildTextFragmentUrl('https://docs.example.test/app#/docs/b:~:text=old', '   '),
    'https://docs.example.test/app#/docs/b'
  )
  assert.equal(
    buildTextFragmentUrl('https://docs.example.test/app#!/docs/b', ''),
    'https://docs.example.test/app#!/docs/b'
  )
  // Plain section anchor keeps existing behavior (replaced by #:~:text=...)
  assert.equal(
    buildTextFragmentUrl('https://example.com/docs?v=1#section-2', 'Section highlight'),
    'https://example.com/docs?v=1#:~:text=Section%20highlight'
  )
  assert.equal(extractContentHashRoute('https://example.com/docs#section-2'), '')
  assert.equal(extractContentHashRoute('https://example.com/app#/docs/b:~:text=x'), '#/docs/b')
  assert.equal(extractContentHashRoute('https://example.com/app#!/docs/b:~:text=x'), '#!/docs/b')
  assert.equal(
    stripTextFragmentDirectiveFromUrl('https://example.com/app#/docs/b:~:text=x'),
    'https://example.com/app#/docs/b'
  )
})

test('R6-1: createClipBookmarkUrlMatcher and search candidates isolate hash routes from sibling routes and root page', () => {
  const urlA = 'https://docs.example.test/app#/docs/a'
  const urlB = 'https://docs.example.test/app#/docs/b'
  const urlRoot = 'https://docs.example.test/app'
  const urlBTracked = 'https://docs.example.test/app?utm_source=newsletter#/docs/b'
  const urlBWithDirective = 'https://docs.example.test/app#/docs/b:~:text=old'
  const urlBangA = 'https://docs.example.test/app#!/docs/a'
  const urlBangB = 'https://docs.example.test/app#!/docs/b'

  // Clipping on #/docs/b must match only #/docs/b (with or without tracking params / directive), never #/docs/a or root
  const matchB = createClipBookmarkUrlMatcher(urlBTracked)
  assert.equal(matchB(urlB), true)
  assert.equal(matchB(urlBTracked), true)
  assert.equal(matchB(urlBWithDirective), true)
  assert.equal(matchB(urlA), false)
  assert.equal(matchB(urlRoot), false)
  assert.equal(matchB(urlBangB), false)

  // Hashbang route isolation
  const matchBangB = createClipBookmarkUrlMatcher('https://docs.example.test/app?utm_medium=social#!/docs/b:~:text=prev')
  assert.equal(matchBangB(urlBangB), true)
  assert.equal(matchBangB(urlBangA), false)
  assert.equal(matchBangB(urlB), false)
  assert.equal(matchBangB(urlRoot), false)

  // Plain root page (or plain section anchor) must NOT match a #/ or #!/ hash-routed bookmark
  const matchRoot = createClipBookmarkUrlMatcher('https://docs.example.test/app#intro')
  assert.equal(matchRoot(urlRoot), true)
  assert.equal(matchRoot('https://docs.example.test/app#other-section'), true)
  assert.equal(matchRoot(urlA), false)
  assert.equal(matchRoot(urlBangA), false)

  // Search candidates for hash routes preserve route and never fall back to bare root URL
  const candidatesB = buildBookmarkSearchCandidatesForClip(urlBTracked)
  assert.equal(candidatesB.includes(urlRoot), false)
  assert.ok(candidatesB.includes(urlB))

  const candidatesDirective = buildBookmarkSearchCandidatesForClip(urlBWithDirective)
  assert.equal(candidatesDirective.includes(urlRoot), false)
  assert.ok(candidatesDirective.includes(urlB))
})

test('R6-1: handleCuratorContextMenuClick passes stripped hash-route url and route-preserving fragmentUrl', async () => {
  const clipped: Array<{ url: string; title: string; selectionText: string; fragmentUrl: string; tabId?: number }> = []
  const deps: ContextMenuClickDeps = {
    captureUrlToInbox: async () => {
      throw new Error('should not fallback to inbox directly')
    },
    clipSelectionToBookmark: async (payload) => {
      clipped.push(payload)
    },
    openSidePanel: async () => {}
  }

  const result = await handleCuratorContextMenuClick(
    {
      menuItemId: CURATOR_CONTEXT_MENU_CLIP_SELECTION,
      pageUrl: 'https://docs.example.test/app?utm_source=x#/docs/b:~:text=old',
      selectionText: 'Hash route highlight text'
    },
    { id: 91, title: 'Doc B', windowId: 1 },
    deps
  )
  assert.deepEqual(result, { handled: true, action: 'clip-selection' })
  assert.equal(clipped.length, 1)
  assert.equal(clipped[0]?.url, 'https://docs.example.test/app?utm_source=x#/docs/b')
  assert.equal(
    clipped[0]?.fragmentUrl,
    'https://docs.example.test/app?utm_source=x#/docs/b:~:text=Hash%20route%20highlight%20text'
  )
})

test('R6-1: hash-route UTM-only equivalence, ref_url conflict rejection, sub-hash preservation, plain-anchor parity, and 3-tier notes budget', async () => {
  // 1. Inner & outer UTM cleanup preserves functional query params and sub-fragments (#part-B)
  assert.equal(
    cleanClipHashRouteUrl('https://docs.example.test/app#/docs/b?doc=2&utm_source=mail'),
    'https://docs.example.test/app#/docs/b?doc=2'
  )
  assert.equal(
    cleanClipHashRouteUrl('https://docs.example.test/app#!/docs/b?doc=2&utm_campaign=weekly'),
    'https://docs.example.test/app#!/docs/b?doc=2'
  )
  assert.equal(
    cleanClipHashRouteUrl('https://docs.example.test/app#/reader?utm_source=mail#part-B'),
    'https://docs.example.test/app#/reader#part-B'
  )
  assert.equal(
    cleanClipHashRouteUrl('https://docs.example.test/app#!/reader?utm_source=mail#part-B?x=1&utm_source=keep'),
    'https://docs.example.test/app#!/reader#part-B?x=1&utm_source=keep'
  )
  // buildTextFragmentUrl preserves original query + #part-B sub-fragment
  assert.equal(
    buildTextFragmentUrl('https://docs.example.test/app#/reader?utm_source=mail#part-B', 'Sub fragment quote'),
    'https://docs.example.test/app#/reader?utm_source=mail#part-B:~:text=Sub%20fragment%20quote'
  )
  assert.equal(
    buildTextFragmentUrl('https://docs.example.test/app#/reader#part-B', ''),
    'https://docs.example.test/app#/reader#part-B'
  )
  // part-A vs part-B isolation
  const matchPartB = createClipBookmarkUrlMatcher('https://docs.example.test/app#/reader?utm_source=mail#part-B')
  assert.equal(matchPartB('https://docs.example.test/app#/reader#part-B'), true)
  assert.equal(matchPartB('https://docs.example.test/app#/reader?utm_source=feed#part-A'), false)
  assert.equal(matchPartB('https://docs.example.test/app#/reader'), false)

  // 2. ref_url (and any non-UTM parameter, inner or outer, including values with second '?') is part of document identity
  const innerRefBookmarksAB = [
    { id: 'ref-a', url: 'https://docs.example.test/app#/reader?ref_url=A' },
    { id: 'ref-b', url: 'https://docs.example.test/app#/reader?ref_url=B' }
  ]
  const innerRefBookmarksBA = [...innerRefBookmarksAB].reverse()
  assert.equal(
    selectBestClipBookmarkCandidate('https://docs.example.test/app#/reader?ref_url=B&utm_source=mail', innerRefBookmarksAB)?.id,
    'ref-b'
  )
  assert.equal(
    selectBestClipBookmarkCandidate('https://docs.example.test/app#/reader?ref_url=B&utm_source=mail', innerRefBookmarksBA)?.id,
    'ref-b'
  )
  // Only conflicting ref_url=A exists -> MUST return null (trigger new capture for B), never write into A!
  assert.equal(
    selectBestClipBookmarkCandidate('https://docs.example.test/app#/reader?ref_url=B&utm_source=mail', [innerRefBookmarksAB[0]]),
    null
  )
  // Outer ref_url conflict where A also has utm_source=mail -> still selects B regardless of tree order
  const outerRefBookmarks = [
    { id: 'outer-a', url: 'https://docs.example.test/app?ref_url=A&utm_source=mail#/reader' },
    { id: 'outer-b', url: 'https://docs.example.test/app?ref_url=B#/reader' }
  ]
  assert.equal(
    selectBestClipBookmarkCandidate('https://docs.example.test/app?ref_url=B&utm_source=mail#/reader', outerRefBookmarks)?.id,
    'outer-b'
  )
  assert.equal(
    selectBestClipBookmarkCandidate('https://docs.example.test/app?ref_url=B&utm_source=mail#/reader', [...outerRefBookmarks].reverse())?.id,
    'outer-b'
  )
  // Value containing second '?' (dst?doc=A vs dst?doc=B)
  const nestedQuestionBookmarks = [
    { id: 'q-a', url: 'https://docs.example.test/app#/reader?ref_url=dst?doc=A' },
    { id: 'q-b', url: 'https://docs.example.test/app#/reader?ref_url=dst?doc=B' }
  ]
  assert.equal(
    selectBestClipBookmarkCandidate('https://docs.example.test/app#/reader?ref_url=dst?doc=B&utm_source=mail', nestedQuestionBookmarks)?.id,
    'q-b'
  )
  // Two distinct bookmarks tied on UTM-cleaned identity (no exact match) -> ambiguous -> return null (do not guess)
  const ambiguousUtm = [
    { id: 'dup-1', url: 'https://docs.example.test/app#/docs/b?utm_source=one' },
    { id: 'dup-2', url: 'https://docs.example.test/app#/docs/b?utm_source=two' }
  ]
  assert.equal(
    selectBestClipBookmarkCandidate('https://docs.example.test/app#/docs/b?utm_source=three', ambiguousUtm),
    null
  )
  // Single bookmark with utm_source=old matches input with utm_source=new
  assert.equal(
    selectBestClipBookmarkCandidate('https://docs.example.test/app#/docs/b?utm_source=new', [ambiguousUtm[0]])?.id,
    'dup-1'
  )

  // 3. Empty query mark preservation: /app?#/reader vs /app#/reader
  const emptyQueryBookmarks = [
    { id: '1', url: 'https://docs.example.test/app#/reader' },
    { id: '2', url: 'https://docs.example.test/app?#/reader' }
  ]
  assert.equal(
    selectBestClipBookmarkCandidate('https://docs.example.test/app?#/reader', emptyQueryBookmarks)?.id,
    '2'
  )
  assert.equal(
    selectBestClipBookmarkCandidate('https://docs.example.test/app#/reader', emptyQueryBookmarks)?.id,
    '1'
  )

  // 4. Plain section anchor parity with baseline: X=https://docs.test/chapter, Y=https://docs.test/chapter#chapter-2
  //    Clipping from /chapter?utm_source=mail#chapter-2 searches cleaned /chapter#chapter-2 BEFORE normalized /chapter, selecting Y!
  const plainBookmarks = [
    { id: 'X', url: 'https://docs.test/chapter' },
    { id: 'Y', url: 'https://docs.test/chapter#chapter-2' }
  ]
  const plainInput = 'https://docs.test/chapter?utm_source=mail#chapter-2'
  const plainMatchers = createClipBookmarkUrlMatchers(plainInput)
  let matchedPlainId = ''
  for (const candidateUrl of buildBookmarkSearchCandidatesForClip(plainInput)) {
    const hits = plainBookmarks.filter((b) => b.url === candidateUrl)
    const found = hits.find((b) => plainMatchers.matchesExact(b.url))
    if (found) {
      matchedPlainId = found.id
      break
    }
  }
  assert.equal(matchedPlainId, 'Y')

  // Baseline parity check 2: X=/chapter?utm_source=mail, Y=/chapter#chapter-2 -> hits hash-stripped X first
  const plainBookmarks2 = [
    { id: 'X', url: 'https://docs.test/chapter?utm_source=mail' },
    { id: 'Y', url: 'https://docs.test/chapter#chapter-2' }
  ]
  let matchedPlainId2 = ''
  for (const candidateUrl of buildBookmarkSearchCandidatesForClip(plainInput)) {
    const hits = plainBookmarks2.filter((b) => b.url === candidateUrl)
    const found = hits.find((b) => plainMatchers.matchesExact(b.url))
    if (found) {
      matchedPlainId2 = found.id
      break
    }
  }
  assert.equal(matchedPlainId2, 'X')

  // 5. 3-tier notes budget degradation with #part-B route URL (exact fit vs 1 char short)
  const routePageUrl = 'https://docs.example.test/app#/reader#part-B'
  const fullFragUrl = buildTextFragmentUrl(routePageUrl, 'Highlight text')
  const quoteText = 'Highlight text'
  const quoteLineLen = `> ${quoteText}`.length // 16
  // Needed for tier-2 (quote + newline + routePageUrl) = 16 + 1 + 45 = 62; plus double newline = 64
  const exactTier2Existing = '记'.repeat(1000 - 2 - quoteLineLen - 1 - routePageUrl.length)
  const exactTier2 = tryAppendHighlightClipToNotes(exactTier2Existing, quoteText, fullFragUrl, 1000)
  assert.equal(exactTier2.appended, true)
  assert.equal(exactTier2.truncatedFragment, true)
  assert.ok(exactTier2.notes.includes(`> ${quoteText}\n${routePageUrl}`))
  assert.equal(exactTier2.notes.includes(':~:text='), false)
  assert.equal(exactTier2.notes.length, 1000)

  // 1 char less than needed for full quote + pageUrl still fits truncated quote + pageUrl (>=4 chars),
  // whereas when even min 4-char quote + ellipsis + newline + routePageUrl doesn't fit, falls back to quote-only
  const tooTightForPageUrl = '记'.repeat(1000 - 2 - (2 + 4 + 1) - 1 - routePageUrl.length + 1)
  const tier3QuoteOnly = tryAppendHighlightClipToNotes(tooTightForPageUrl, quoteText, fullFragUrl, 1000)
  assert.equal(tier3QuoteOnly.appended, true)
  assert.equal(tier3QuoteOnly.truncatedFragment, true)
  assert.ok(tier3QuoteOnly.notes.includes(`> ${quoteText}`))
  assert.equal(tier3QuoteOnly.notes.includes(routePageUrl), false)
  assert.ok(tier3QuoteOnly.notes.length <= 1000)

  // 6. Credentialed URLs rejected cleanly
  assert.equal(
    buildTextFragmentUrl('https://bob@docs.example.test/app#/inbox', 'Secret quote'),
    ''
  )
  const warnings: unknown[][] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => { warnings.push(args) }
  let called = false
  try {
    const res = await handleCuratorContextMenuClick(
      {
        menuItemId: CURATOR_CONTEXT_MENU_CLIP_SELECTION,
        pageUrl: 'https://bob@docs.example.test/app#/inbox',
        selectionText: 'Secret quote'
      },
      { id: 88, url: 'https://bob@docs.example.test/app#/inbox', title: 'Bob Inbox', windowId: 1 },
      {
        captureUrlToInbox: async () => { called = true },
        clipSelectionToBookmark: async () => { called = true },
        openSidePanel: async () => {}
      }
    )
    assert.deepEqual(res, { handled: false, action: 'clip-selection', reason: 'credentialed-url' })
    assert.equal(called, false)
    assert.ok(warnings.some((entry) => String(entry[0] || '').includes('[Curator]')))
  } finally {
    console.warn = originalWarn
  }

  // 7. Same-origin nested iframe selection uses frameUrl instead of top-level pageUrl
  const iframeClipped: Array<{ url: string; fragmentUrl: string }> = []
  const iframeRes = await handleCuratorContextMenuClick(
    {
      menuItemId: CURATOR_CONTEXT_MENU_CLIP_SELECTION,
      pageUrl: 'https://docs.example.test/app#/docs/a',
      frameId: 7,
      frameUrl: 'https://docs.example.test/app#/docs/b',
      selectionText: 'Embedded doc B quote'
    },
    { id: 92, url: 'https://docs.example.test/app#/docs/a', title: 'Doc A Wrapper', windowId: 1 },
    {
      captureUrlToInbox: async () => {},
      clipSelectionToBookmark: async (payload) => {
        iframeClipped.push({ url: payload.url, fragmentUrl: payload.fragmentUrl })
      },
      openSidePanel: async () => {}
    }
  )
  assert.deepEqual(iframeRes, { handled: true, action: 'clip-selection' })
  assert.deepEqual(iframeClipped, [
    {
      url: 'https://docs.example.test/app#/docs/b',
      fragmentUrl: 'https://docs.example.test/app#/docs/b:~:text=Embedded%20doc%20B%20quote'
    }
  ])
})

test('R6-1: strict UTM parameter name matching rejects whitespace, malformed escapes, and encoded delimiters while accepting valid encoded UTM keys', () => {
  // Leading / trailing whitespace, control chars, encoded delimiters, malformed escapes MUST stay part of identity
  for (const prefix of ['#/', '#!/']) {
    const cases: Array<[string, string]> = [
      [`https://docs.example.test/app${prefix}reader?%20utm_source=A`, `https://docs.example.test/app${prefix}reader?%20utm_source=B`],
      [`https://docs.example.test/app${prefix}reader?+utm_source=A`, `https://docs.example.test/app${prefix}reader?+utm_source=B`],
      [`https://docs.example.test/app${prefix}reader?utm_source%20=A`, `https://docs.example.test/app${prefix}reader?utm_source%20=B`],
      [`https://docs.example.test/app${prefix}reader?utm_source+=A`, `https://docs.example.test/app${prefix}reader?utm_source+=B`],
      [`https://docs.example.test/app${prefix}reader?utm_so%09urce=A`, `https://docs.example.test/app${prefix}reader?utm_so%09urce=B`],
      [`https://docs.example.test/app${prefix}reader?utm_source%26x=A`, `https://docs.example.test/app${prefix}reader?utm_source%26x=B`],
      [`https://docs.example.test/app${prefix}reader?utm_%ZZ=A`, `https://docs.example.test/app${prefix}reader?utm_%ZZ=B`],
      [`https://docs.example.test/app${prefix}reader?%2575tm_source=A`, `https://docs.example.test/app${prefix}reader?%2575tm_source=B`],
      [`https://docs.example.test/app?+utm_source=A${prefix}reader`, `https://docs.example.test/app?+utm_source=B${prefix}reader`],
      [`https://docs.example.test/app?utm_source%20=A${prefix}reader`, `https://docs.example.test/app?utm_source%20=B${prefix}reader`]
    ]
    for (const [urlA, urlB] of cases) {
      assert.equal(cleanClipHashRouteUrl(urlA), urlA, `must preserve non-standard param in ${urlA}`)
      assert.equal(cleanClipHashRouteUrl(urlB), urlB, `must preserve non-standard param in ${urlB}`)
      assert.equal(selectBestClipBookmarkCandidate(urlB, [{ id: 'A', url: urlA }]), null, `must not cross-match ${urlB} to ${urlA}`)
    }

    // Valid single-encoded ASCII UTM key (e.g. %75TM%5Fsource) IS recognized and stripped
    const encodedUtm = `https://docs.example.test/app${prefix}reader?doc=2&%75TM%5Fsource=a+b?c=1`
    const canonical = `https://docs.example.test/app${prefix}reader?doc=2`
    assert.equal(cleanClipHashRouteUrl(encodedUtm), canonical)
    assert.equal(selectBestClipBookmarkCandidate(encodedUtm, [{ id: 'B', url: canonical }])?.id, 'B')
  }
})

test('R6-1: createPreservedClipBookmarkGuard pairs exact IDs across early, late, concurrent, failed, and 65+ queued deliveries', () => {
  const guard = createPreservedClipBookmarkGuard()

  // 1. B late event arrives and synchronously consumes while paused, followed by 64 early-suppressed creates
  guard.beginPreservedCreate()
  guard.completePreservedCreate('B')
  guard.endPreservedCreate()
  assert.equal(guard.getPendingCount(), 1)
  const bSkip = guard.consumeOnCreated('B', false)
  assert.equal(bSkip, true)
  assert.equal(guard.getPendingCount(), 0)

  for (let i = 1; i <= 64; i += 1) {
    const id = `early-${i}`
    guard.beginPreservedCreate()
    assert.equal(guard.consumeOnCreated(id, true), false)
    guard.completePreservedCreate(id)
    guard.endPreservedCreate()
  }
  assert.equal(guard.getPendingCount(), 0, 'early-suppressed creates must leave 0 pending ghost IDs')
  assert.equal(guard.getEarlySuppressedCount(), 0)

  // 2. 65 genuine late creates delivered in reverse order: no cap drops oldest B!
  for (let i = 1; i <= 65; i += 1) {
    guard.beginPreservedCreate()
    guard.completePreservedCreate(`late-${i}`)
    guard.endPreservedCreate()
  }
  assert.equal(guard.getPendingCount(), 65)
  for (let i = 65; i >= 1; i -= 1) {
    assert.equal(guard.consumeOnCreated(`late-${i}`, false), true)
  }
  assert.equal(guard.getPendingCount(), 0)

  // Normal non-preserved bookmark ID is NOT skipped
  assert.equal(guard.consumeOnCreated('normal-1', false), false)

  // 3. Two overlapping preserved creates: first fails (no ID), second receives early onCreated and pairs cleanly
  guard.beginPreservedCreate()
  guard.beginPreservedCreate()
  assert.equal(guard.consumeOnCreated('overlap-ok', true), false)
  // First fails -> only endPreservedCreate(), earlySuppressedIds stays alive until outer finishes
  guard.endPreservedCreate()
  assert.equal(guard.getEarlySuppressedCount(), 1)
  // Second succeeds -> matches earlySuppressedIds without leaking pending
  guard.completePreservedCreate('overlap-ok')
  guard.endPreservedCreate()
  assert.equal(guard.getPendingCount(), 0)
  assert.equal(guard.getEarlySuppressedCount(), 0)

  // 4. Unrelated suppressed creation outside preserved create window is NOT recorded
  assert.equal(guard.consumeOnCreated('import-99', true), false)
  assert.equal(guard.getEarlySuppressedCount(), 0)

  // 5. Sync / onRemoved cleanup releases unconsumed IDs cleanly
  guard.beginPreservedCreate()
  guard.completePreservedCreate('removed-1')
  guard.endPreservedCreate()
  guard.releaseRemovedIds(['removed-1'])
  assert.equal(guard.getPendingCount(), 0)
})
