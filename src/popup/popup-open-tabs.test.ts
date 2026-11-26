import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildDuplicateKey, extractDomain, normalizeText } from '../shared/text.js'
import {
  areOpenTabMapsEqual,
  buildOpenTabsByNormalizedUrl,
  matchBookmarkOpenTab,
  normalizeOpenTabUrl
} from './popup-row-presentation.js'
import {
  createOpenTabsTracker,
  requestOpenTabsPermissionGrant,
  type PopupRuntimeChromeLike
} from './open-tabs-permission.js'
import { searchBookmarks, type PopupSearchBookmark } from './search.js'

function createSearchBookmark(options: {
  id: string
  title: string
  url: string
  tags?: string[]
  notes?: string
  dateAdded?: number
  path?: string
}): PopupSearchBookmark {
  const path = options.path ?? '书签栏 / 开发'
  const tagTags = (options.tags ?? []).map((tag) => normalizeText(tag)).filter(Boolean)
  const tagNotes = options.notes ?? ''
  const normalizedTitle = normalizeText(options.title)
  const normalizedUrl = normalizeText(options.url)
  return {
    id: options.id,
    title: options.title,
    url: options.url,
    displayUrl: options.url.replace(/^https?:\/\//, ''),
    normalizedTitle,
    normalizedUrl,
    duplicateKey: buildDuplicateKey(options.url),
    domain: extractDomain(options.url),
    path,
    normalizedPath: normalizeText(path),
    ancestorIds: ['1'],
    parentId: '1',
    index: 0,
    dateAdded: options.dateAdded ?? Date.now(),
    tagSummary: '',
    tagNotes,
    tagContentType: '',
    tagTopics: [],
    tagTags,
    tagAliases: [],
    tagPinyinFull: [],
    tagPinyinInitials: [],
    searchText: [normalizedTitle, normalizedUrl, normalizeText(path), ...tagTags, normalizeText(tagNotes)].join(' ')
  }
}

test('normalizeOpenTabUrl handles bare origins, hash fragments, case, queries, and non-http schemes', () => {
  assert.equal(normalizeOpenTabUrl('https://Example.COM/'), 'https://example.com')
  assert.equal(normalizeOpenTabUrl('https://example.com'), 'https://example.com')
  assert.equal(normalizeOpenTabUrl('HTTPS://EXAMPLE.COM/#top'), 'https://example.com')
  assert.equal(normalizeOpenTabUrl('https://example.com/?tab=1#hash'), 'https://example.com?tab=1')
  assert.equal(normalizeOpenTabUrl('https://example.com?tab=1'), 'https://example.com?tab=1')
  assert.equal(normalizeOpenTabUrl('https://example.com/docs/api#section-2'), 'https://example.com/docs/api')
  assert.equal(normalizeOpenTabUrl('http://localhost:3000/'), 'http://localhost:3000')

  assert.notEqual(
    normalizeOpenTabUrl('https://example.com/search?q=react'),
    normalizeOpenTabUrl('https://example.com/search?q=vue')
  )

  for (const nonHttp of [
    '',
    '   ',
    'not-a-url',
    'chrome://extensions/',
    'chrome-extension://abcdefghijklmnop/popup.html',
    'about:blank',
    'file:///Users/demo/index.html',
    'javascript:void(0)'
  ]) {
    assert.equal(normalizeOpenTabUrl(nonHttp), '', `Expected non-http URL to be ignored: ${nonHttp}`)
  }
})

test('buildOpenTabsByNormalizedUrl and matchBookmarkOpenTab match reliably without false positives', () => {
  const openTabs = buildOpenTabsByNormalizedUrl([
    { id: 10, windowId: 1, url: 'https://Example.com/#hero' },
    { id: 11, windowId: 1, url: 'https://github.com/openai/codex?tab=readme#install' },
    { id: 12, windowId: 2, url: 'https://github.com/openai/codex?tab=readme', active: true },
    { id: 13, windowId: 1, pendingUrl: 'https://docs.example.org/guide' },
    { id: 14, windowId: 1, url: 'chrome://settings' },
    { id: undefined, windowId: 1, url: 'https://ignored.example.com' }
  ])

  assert.deepEqual(matchBookmarkOpenTab('https://example.com/', openTabs), { tabId: 10, windowId: 1 })
  assert.deepEqual(matchBookmarkOpenTab('https://example.com', openTabs), { tabId: 10, windowId: 1 })
  assert.deepEqual(
    matchBookmarkOpenTab('https://github.com/openai/codex?tab=readme', openTabs),
    { tabId: 12, windowId: 2 }
  )
  assert.deepEqual(
    matchBookmarkOpenTab('https://docs.example.org/guide#intro', openTabs),
    { tabId: 13, windowId: 1 }
  )
  assert.equal(matchBookmarkOpenTab('https://github.com/openai/codex?tab=issues', openTabs), null)
  assert.equal(matchBookmarkOpenTab('https://example.com/other', openTabs), null)
  assert.equal(matchBookmarkOpenTab('chrome://settings', openTabs), null)

  const sameTabs = buildOpenTabsByNormalizedUrl([
    { id: 10, windowId: 1, url: 'https://example.com' },
    { id: 12, windowId: 2, url: 'https://github.com/openai/codex?tab=readme' },
    { id: 13, windowId: 1, url: 'https://docs.example.org/guide' }
  ])
  assert.equal(areOpenTabMapsEqual(openTabs, sameTabs), true)

  const changedTabs = buildOpenTabsByNormalizedUrl([
    { id: 10, windowId: 1, url: 'https://example.com' },
    { id: 99, windowId: 2, url: 'https://github.com/openai/codex?tab=readme' },
    { id: 13, windowId: 1, url: 'https://docs.example.org/guide' }
  ])
  assert.equal(areOpenTabMapsEqual(openTabs, changedTabs), false)
})

test('searchBookmarks wires tag:, has:, after:, and before: with explicit filter reasons', () => {
  const now = Date.now()
  const dayMs = 24 * 60 * 60 * 1000
  const bookmarks: PopupSearchBookmark[] = [
    createSearchBookmark({
      id: 'b1',
      title: 'React Compiler Guide',
      url: 'https://react.dev/learn/react-compiler',
      tags: ['frontend', 'react'],
      notes: '核心编译优化笔记',
      dateAdded: now - 2 * dayMs
    }),
    createSearchBookmark({
      id: 'b2',
      title: 'Old Plain Link',
      url: 'https://archive.example.org/plain',
      tags: [],
      notes: '',
      dateAdded: now - 45 * dayMs
    })
  ]

  const tagHits = searchBookmarks('tag:react', bookmarks)
  assert.deepEqual(tagHits.map((item) => item.id), ['b1'])
  assert.ok(tagHits[0].matchReasons.includes('筛选：标签 react'))

  const hasTagsHits = searchBookmarks('has:tags', bookmarks)
  assert.deepEqual(hasTagsHits.map((item) => item.id), ['b1'])
  assert.ok(hasTagsHits[0].matchReasons.includes('筛选：含标签'))

  const untaggedHits = searchBookmarks('has:untagged', bookmarks)
  assert.deepEqual(untaggedHits.map((item) => item.id), ['b2'])
  assert.ok(untaggedHits[0].matchReasons.includes('筛选：未打标签'))

  const notesHits = searchBookmarks('has:notes', bookmarks)
  assert.deepEqual(notesHits.map((item) => item.id), ['b1'])
  assert.ok(notesHits[0].matchReasons.includes('筛选：含笔记'))

  const recentHits = searchBookmarks('after:7d', bookmarks)
  assert.deepEqual(recentHits.map((item) => item.id), ['b1'])

  const olderHits = searchBookmarks('before:30d', bookmarks)
  assert.deepEqual(olderHits.map((item) => item.id), ['b2'])
})

test('createOpenTabsTracker gates tabs.query and tab listeners behind tabs permission and reacts to permission events', async () => {
  let granted = false
  let tabsQueryCount = 0
  let createdListeners = 0
  let updatedListeners = 0
  let removedListeners = 0
  const addedPermissionListeners = new Set<(permissions: chrome.permissions.Permissions) => void>()
  const removedPermissionListeners = new Set<(permissions: chrome.permissions.Permissions) => void>()
  const permissionUpdates: boolean[] = []
  let latestMapSize = 0

  const mockChrome: PopupRuntimeChromeLike = {
    permissions: {
      contains: async () => granted,
      request: async () => {
        granted = true
        return true
      },
      onAdded: {
        addListener: (listener) => {
          addedPermissionListeners.add(listener)
        },
        removeListener: (listener) => {
          addedPermissionListeners.delete(listener)
        }
      },
      onRemoved: {
        addListener: (listener) => {
          removedPermissionListeners.add(listener)
        },
        removeListener: (listener) => {
          removedPermissionListeners.delete(listener)
        }
      }
    },
    tabs: {
      query: async () => {
        tabsQueryCount += 1
        return [{ id: 42, windowId: 7, url: 'https://curator.example/app' }]
      },
      onCreated: {
        addListener: () => {
          createdListeners += 1
        },
        removeListener: () => {
          createdListeners -= 1
        }
      },
      onUpdated: {
        addListener: () => {
          updatedListeners += 1
        },
        removeListener: () => {
          updatedListeners -= 1
        }
      },
      onRemoved: {
        addListener: () => {
          removedListeners += 1
        },
        removeListener: () => {
          removedListeners -= 1
        }
      }
    }
  }

  const tracker = createOpenTabsTracker({
    getChrome: () => mockChrome,
    onOpenTabsChange: (openTabs) => {
      latestMapSize = openTabs.size
    },
    onPermissionChange: (nextGranted) => {
      permissionUpdates.push(nextGranted)
    }
  })

  const initialGranted = await tracker.start()
  assert.equal(initialGranted, false)
  assert.equal(tabsQueryCount, 0)
  assert.equal(createdListeners, 0)
  assert.equal(updatedListeners, 0)
  assert.equal(removedListeners, 0)
  assert.equal(addedPermissionListeners.size, 1)
  assert.equal(removedPermissionListeners.size, 1)

  for (const listener of addedPermissionListeners) {
    listener({ permissions: ['tabs'] })
  }
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(tracker.isPermissionGranted(), true)
  assert.equal(tabsQueryCount, 1)
  assert.equal(createdListeners, 1)
  assert.equal(latestMapSize, 1)
  assert.deepEqual(
    matchBookmarkOpenTab('https://curator.example/app', tracker.getOpenTabs()),
    { tabId: 42, windowId: 7 }
  )

  for (const listener of removedPermissionListeners) {
    listener({ permissions: ['tabs'] })
  }
  assert.equal(tracker.isPermissionGranted(), false)
  assert.equal(createdListeners, 0)
  assert.equal(latestMapSize, 0)
  assert.equal(tracker.getOpenTabs().size, 0)

  assert.equal(await requestOpenTabsPermissionGrant(mockChrome), true)
  for (const listener of addedPermissionListeners) listener({ permissions: ['tabs'] })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(tracker.isPermissionGranted(), true)
  assert.equal(tabsQueryCount, 2)
  assert.equal(createdListeners, 1)
  assert.equal(latestMapSize, 1)
  assert.ok(permissionUpdates.includes(true))

  tracker.stop()
  assert.equal(createdListeners, 0)
  assert.equal(addedPermissionListeners.size, 0)
  assert.equal(removedPermissionListeners.size, 0)
})

test('popup search supports standalone and combined -tag, -site, -has exclusions and multi-tag AND semantics', () => {
  const bookmarks = [
    createSearchBookmark({
      id: 'react-perf',
      title: 'React Performance Guide',
      url: 'https://react.dev/learn/render-and-commit',
      tags: ['react', 'perf'],
      notes: '核心渲染性能优化清单'
    }),
    createSearchBookmark({
      id: 'react-github',
      title: 'React Compiler Repo',
      url: 'https://github.com/facebook/react',
      tags: ['react', 'archived']
    }),
    createSearchBookmark({
      id: 'vue-docs',
      title: 'Vue Guide',
      url: 'https://vuejs.org/guide/introduction.html',
      tags: ['vue']
    }),
    createSearchBookmark({
      id: 'plain-untagged',
      title: 'Web Standards',
      url: 'https://web.dev/learn/'
    })
  ]

  const withoutArchivedTag = searchBookmarks('-tag:archived', bookmarks).map((item) => item.id).sort()
  assert.deepEqual(withoutArchivedTag, ['plain-untagged', 'react-perf', 'vue-docs'])

  const withoutGithubSite = searchBookmarks('-site:github.com', bookmarks).map((item) => item.id).sort()
  assert.deepEqual(withoutGithubSite, ['plain-untagged', 'react-perf', 'vue-docs'])

  const withoutNotes = searchBookmarks('-has:notes', bookmarks).map((item) => item.id).sort()
  assert.deepEqual(withoutNotes, ['plain-untagged', 'react-github', 'vue-docs'])

  const withoutTags = searchBookmarks('-has:tags', bookmarks).map((item) => item.id)
  assert.deepEqual(withoutTags, ['plain-untagged'])

  const withoutUntagged = searchBookmarks('-has:untagged', bookmarks).map((item) => item.id).sort()
  assert.deepEqual(withoutUntagged, ['react-github', 'react-perf', 'vue-docs'])

  const reactNotGithub = searchBookmarks('react -site:github.com', bookmarks).map((item) => item.id)
  assert.deepEqual(reactNotGithub, ['react-perf'])

  const multiTagAnd = searchBookmarks('tag:react tag:perf', bookmarks).map((item) => item.id)
  assert.deepEqual(multiTagAnd, ['react-perf'])

  const multiTagNoMatch = searchBookmarks('tag:react tag:vue', bookmarks)
  assert.deepEqual(multiTagNoMatch, [])
})

test('is:open and -is:open parse and filter openTab bookmarks cleanly across shared search engine', () => {
  const bOpen = { ...createSearchBookmark({ id: 'open-1', title: 'Live Doc', url: 'https://live.example.test/' }), openTab: true }
  const bClosed = { ...createSearchBookmark({ id: 'closed-1', title: 'Closed Doc', url: 'https://closed.example.test/' }), openTab: false }
  const openHits = searchBookmarks('is:open', [bOpen, bClosed])
  assert.deepEqual(openHits.map((item) => item.id), ['open-1'])
  assert.ok(openHits[0].matchReasons.includes('筛选：已打开'))
  const closedHits = searchBookmarks('-is:open', [bOpen, bClosed])
  assert.deepEqual(closedHits.map((item) => item.id), ['closed-1'])
  assert.ok(closedHits[0].matchReasons.includes('排除：已打开'))
})

test('PopupSearchHelpPopover keeps search help without viewport breakpoints or smart views', async () => {
  const { readFileSync, existsSync } = await import('node:fs')
  assert.equal(existsSync('src/popup/components/PopupSmartViewsBar.tsx'), false)
  assert.equal(existsSync('src/shared/saved-searches.ts'), false)
  const popoverSrc = readFileSync('src/popup/components/PopupSearchHelpPopover.tsx', 'utf8')
  assert.doesNotMatch(popoverSrc, /(?:^|[\s'"])(?:sm|md|lg|xl|2xl):/)
  assert.equal(popoverSrc.includes('popup-smart-views'), false)
})

test('New Tab popup search and natural search both honor openTabMatcher for is:open and -is:open', async () => {
  const {
    buildNewTabSearchIndex,
    getNaturalSearchBookmarkSuggestionsFromIndex,
    getPopupSearchBookmarkSuggestionsFromIndex,
    prepareNewTabSearchIndex
  } = await import('../newtab/content-state.js')
  const index = prepareNewTabSearchIndex(buildNewTabSearchIndex([{
    title: '书签栏',
    path: '书签栏',
    bookmarks: [
      { id: 'b-open', title: 'Live Tab Spec', url: 'https://live-tab.example.test/doc' },
      { id: 'b-closed', title: 'Closed Spec', url: 'https://closed-tab.example.test/doc' }
    ]
  }]))
  const matcher = (url: string) => url.includes('live-tab.example.test')
  const popupHits = await getPopupSearchBookmarkSuggestionsFromIndex('is:open', index, 10, { openTabMatcher: matcher })
  assert.deepEqual(popupHits.map((item) => item.id), ['b-open'])
  const naturalOpenHits = await getNaturalSearchBookmarkSuggestionsFromIndex('is:open', index, 10, { openTabMatcher: matcher })
  assert.deepEqual(naturalOpenHits.map((item) => item.id), ['b-open'])
  const naturalExcludedHits = await getNaturalSearchBookmarkSuggestionsFromIndex('-is:open', index, 10, { openTabMatcher: matcher })
  assert.deepEqual(naturalExcludedHits.map((item) => item.id), ['b-closed'])
})

