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
  buildTextFragmentUrl,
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
  const quoteOnlyFallback = tryAppendHighlightClipToNotes(nearFullExisting, chineseSelection, fragmentUrl, 1000)
  assert.equal(quoteOnlyFallback.appended, true)
  assert.equal(quoteOnlyFallback.truncatedFragment, true)
  assert.ok(quoteOnlyFallback.notes.startsWith(nearFullExisting))
  assert.ok(quoteOnlyFallback.notes.includes('> '))
  assert.equal(quoteOnlyFallback.notes.includes('#:~:text='), false)
  assert.equal(/%(?:[0-9a-fA-F]?$|[0-9a-fA-F][^0-9a-fA-F]|[^0-9a-fA-F])/.test(quoteOnlyFallback.notes), false)
  assert.ok(quoteOnlyFallback.notes.length <= 1000)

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
