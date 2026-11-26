import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_MAX_FOLDER_OPEN_TABS,
  TAB_SESSIONS_ROOT_FOLDER_TITLE,
  buildTabSessionFolderTitle,
  captureTabSessionSubtreeSnapshot,
  collectSaveableWindowTabs,
  collectSavedTabSessions,
  findOrCreateTabSessionsRootFolder,
  findTabSessionFolderInTree,
  isSaveableTabUrl,
  openBookmarksInChromeTabGroup,
  openBookmarksInTabGroup,
  restoreDeletedTabSessionSubtree,
  restoreTabSessionFolder,
  saveCurrentWindowTabsToChromeFolder,
  saveWindowTabsToFolder
} from './tab-session-bookmarks.js'
import {
  SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE,
  type SuppressAutoBookmarkMutationsMessage
} from './auto-mutation-suppression.js'

test('isSaveableTabUrl accepts only valid http and https URLs', () => {
  assert.equal(isSaveableTabUrl('https://example.test/page?a=1#top'), true)
  assert.equal(isSaveableTabUrl('http://localhost:3000/dashboard'), true)
  assert.equal(isSaveableTabUrl('  HTTPS://EXAMPLE.TEST/UPPER  '), true)

  assert.equal(isSaveableTabUrl('chrome://extensions'), false)
  assert.equal(isSaveableTabUrl('chrome-extension://abcdef/popup.html'), false)
  assert.equal(isSaveableTabUrl('edge://settings/profiles'), false)
  assert.equal(isSaveableTabUrl('about:blank'), false)
  assert.equal(isSaveableTabUrl('javascript:alert(1)'), false)
  assert.equal(isSaveableTabUrl('file:///C:/notes.md'), false)
  assert.equal(isSaveableTabUrl(''), false)
  assert.equal(isSaveableTabUrl('   '), false)
  assert.equal(isSaveableTabUrl(undefined), false)
  assert.equal(isSaveableTabUrl('not a url'), false)
})

test('collectSaveableWindowTabs filters, deduplicates normalized URLs, preserves order, and falls back to hostname', () => {
  const collected = collectSaveableWindowTabs([
    { id: 1, title: 'Extensions', url: 'chrome://extensions' },
    { id: 2, title: '  Example Home  ', url: 'https://example.test' },
    { id: 3, title: 'Duplicate Home', url: 'HTTPS://EXAMPLE.TEST/' },
    { id: 4, title: '   ', url: 'https://docs.example.test/getting-started' },
    { id: 5, title: 'Blank', url: 'about:blank' },
    { id: 6, title: 'Script', url: 'javascript:void(0)' },
    { id: 7, title: 'API Guide', url: 'http://api.example.test/v1?sort=asc' },
    { id: 8, title: 'API Guide Duplicate', url: 'http://api.example.test/v1?sort=asc' }
  ])

  assert.deepEqual(collected, [
    { title: 'Example Home', url: 'https://example.test/' },
    { title: 'docs.example.test', url: 'https://docs.example.test/getting-started' },
    { title: 'API Guide', url: 'http://api.example.test/v1?sort=asc' }
  ])
})

test('buildTabSessionFolderTitle formats local timestamps with default and custom prefixes', () => {
  const sampleDate = new Date(2026, 10, 24, 16, 55)
  assert.equal(buildTabSessionFolderTitle(sampleDate), '标签页快照 2026-11-24 16:55')
  assert.equal(buildTabSessionFolderTitle(sampleDate, '研究会话'), '研究会话 2026-11-24 16:55')
  assert.equal(buildTabSessionFolderTitle(sampleDate, '   '), '标签页快照 2026-11-24 16:55')

  const paddedDate = new Date(2026, 0, 5, 7, 9)
  assert.equal(buildTabSessionFolderTitle(paddedDate), '标签页快照 2026-01-05 07:09')
})

test('saveWindowTabsToFolder throws when no saveable tabs exist', async () => {
  let createCalls = 0
  await assert.rejects(
    () =>
      saveWindowTabsToFolder(
        {
          tabs: [
            { title: 'New Tab', url: 'chrome://newtab' },
            { title: 'Blank', url: 'about:blank' },
            { title: 'Empty', url: '' }
          ]
        },
        {
          createBookmark: async () => {
            createCalls += 1
            return { id: 'unexpected' }
          }
        }
      ),
    { message: '当前窗口没有可保存的网页标签页。' }
  )
  assert.equal(createCalls, 0)
})

test('saveWindowTabsToFolder creates folder and ordered bookmarks and reports counts', async () => {
  const calls: Array<{ parentId?: string; title: string; url?: string }> = []
  let nextId = 100
  const snapshotDate = new Date(2026, 10, 24, 16, 55)

  const summary = await saveWindowTabsToFolder(
    {
      parentId: '1',
      date: snapshotDate,
      tabs: [
        { id: 1, title: 'Settings', url: 'edge://settings' },
        { id: 2, title: 'First Page', url: 'https://first.example.test/a' },
        { id: 3, title: 'First Duplicate', url: 'https://first.example.test/a' },
        { id: 4, title: '', url: 'https://second.example.test/b' }
      ]
    },
    {
      createBookmark: async (details) => {
        calls.push(details)
        nextId += 1
        return { id: String(nextId), title: details.title }
      }
    }
  )

  assert.deepEqual(summary, {
    folderId: '101',
    folderTitle: '标签页快照 2026-11-24 16:55',
    savedCount: 2,
    skippedCount: 2
  })
  assert.deepEqual(calls, [
    { parentId: '1', title: '标签页快照 2026-11-24 16:55' },
    { parentId: '101', title: 'First Page', url: 'https://first.example.test/a' },
    { parentId: '101', title: 'second.example.test', url: 'https://second.example.test/b' }
  ])
})

test('openBookmarksInTabGroup filters non-http links, opens background tabs, and groups them with title', async () => {
  const createdTabs: Array<{ url: string; active: boolean }> = []
  const groupedArgs: Array<{ tabIds: number[] }> = []
  const updatedGroups: Array<{ groupId: number; options: { title?: string } }> = []
  let nextTabId = 10

  const result = await openBookmarksInTabGroup(
    {
      groupTitle: '  开发资料  ',
      bookmarks: [
        { title: 'Invalid', url: 'chrome://settings' },
        { title: 'Docs', url: 'https://docs.example.test' },
        { title: 'Bookmarklet', url: 'javascript:alert(1)' },
        { title: 'API', url: 'http://api.example.test/spec' }
      ]
    },
    {
      createTab: async (options) => {
        createdTabs.push(options)
        nextTabId += 1
        return { id: nextTabId }
      },
      groupTabs: async (options) => {
        groupedArgs.push(options)
        return 77
      },
      updateTabGroup: async (groupId, options) => {
        updatedGroups.push({ groupId, options })
      }
    }
  )

  assert.deepEqual(result, {
    openedCount: 2,
    grouped: true,
    truncatedCount: 0,
    tabIds: [11, 12]
  })
  assert.deepEqual(createdTabs, [
    { url: 'https://docs.example.test', active: false },
    { url: 'http://api.example.test/spec', active: false }
  ])
  assert.deepEqual(groupedArgs, [{ tabIds: [11, 12] }])
  assert.deepEqual(updatedGroups, [{ groupId: 77, options: { title: '开发资料' } }])
})

test('openBookmarksInTabGroup degrades gracefully when grouping is unavailable or throws', async () => {
  const bookmarks = [
    { title: 'One', url: 'https://one.example.test' },
    { title: 'Two', url: 'https://two.example.test' }
  ]

  let tabCounter = 1
  const withoutGrouping = await openBookmarksInTabGroup(
    { bookmarks, groupTitle: 'No Group API' },
    {
      createTab: async () => ({ id: tabCounter++ })
    }
  )
  assert.deepEqual(withoutGrouping, {
    openedCount: 2,
    grouped: false,
    truncatedCount: 0,
    tabIds: [1, 2]
  })

  tabCounter = 20
  const groupThrows = await openBookmarksInTabGroup(
    { bookmarks, groupTitle: 'Group Fails' },
    {
      createTab: async () => ({ id: tabCounter++ }),
      groupTabs: async () => {
        throw new Error('tabGroups unavailable')
      }
    }
  )
  assert.deepEqual(groupThrows, {
    openedCount: 2,
    grouped: false,
    truncatedCount: 0,
    tabIds: [20, 21]
  })

  tabCounter = 30
  const updateThrows = await openBookmarksInTabGroup(
    { bookmarks, groupTitle: 'Update Fails' },
    {
      createTab: async () => ({ id: tabCounter++ }),
      groupTabs: async () => 5,
      updateTabGroup: async () => {
        throw new Error('update failed')
      }
    }
  )
  assert.deepEqual(updateThrows, {
    openedCount: 2,
    grouped: true,
    truncatedCount: 0,
    tabIds: [30, 31]
  })
})

test('openBookmarksInTabGroup caps opened tabs at default and custom maxTabs', async () => {
  const thirtyBookmarks = Array.from({ length: 30 }, (_unused, index) => ({
    title: `Site ${index + 1}`,
    url: `https://site-${index + 1}.example.test`
  }))

  let defaultTabId = 1
  const defaultCapped = await openBookmarksInTabGroup(
    {
      bookmarks: thirtyBookmarks,
      groupTitle: 'Default Limit'
    },
    {
      createTab: async () => ({ id: defaultTabId++ }),
      groupTabs: async () => 1
    }
  )
  assert.equal(DEFAULT_MAX_FOLDER_OPEN_TABS, 25)
  assert.equal(defaultCapped.openedCount, 25)
  assert.equal(defaultCapped.truncatedCount, 5)
  assert.equal(defaultCapped.grouped, true)
  assert.equal(defaultCapped.tabIds.length, 25)

  let customTabId = 100
  const customCapped = await openBookmarksInTabGroup(
    {
      bookmarks: thirtyBookmarks,
      groupTitle: 'Custom Limit',
      maxTabs: 3
    },
    {
      createTab: async () => ({ id: customTabId++ })
    }
  )
  assert.deepEqual(customCapped, {
    openedCount: 3,
    grouped: false,
    truncatedCount: 27,
    tabIds: [100, 101, 102]
  })
})

test('saveWindowTabsToFolder preserves tab groups as child subfolders and dedupes URLs', async () => {
  const calls: Array<{ parentId?: string; title: string; url?: string }> = []
  let nextId = 200

  const summary = await saveWindowTabsToFolder(
    {
      parentId: '1',
      folderTitle: '工作会话',
      tabGroups: [
        { id: 10, title: '  前端文档  ', color: 'blue' },
        { id: 20, title: '', color: 'grey' },
        { id: 30, title: '空分组', color: 'red' }
      ],
      tabs: [
        { id: 1, title: 'Homepage', url: 'https://home.example.test', groupId: -1 },
        { id: 2, title: 'MDN', url: 'https://developer.mozilla.org/en-US/', groupId: 10 },
        { id: 3, title: 'MDN Dup', url: 'https://developer.mozilla.org/en-US/', groupId: 20 },
        { id: 4, title: 'React Docs', url: 'https://react.dev/', groupId: 10 },
        { id: 5, title: 'Settings', url: 'chrome://settings', groupId: 20 },
        { id: 6, title: 'Notes', url: 'https://notes.example.test/day1', groupId: 20 }
      ]
    },
    {
      createBookmark: async (details) => {
        calls.push(details)
        nextId += 1
        return { id: String(nextId), title: details.title }
      }
    }
  )

  assert.deepEqual(summary, {
    folderId: '201',
    folderTitle: '工作会话',
    savedCount: 4,
    skippedCount: 2,
    groupCount: 2
  })
  assert.deepEqual(calls, [
    { parentId: '1', title: '工作会话' },
    { parentId: '201', title: 'Homepage', url: 'https://home.example.test/' },
    { parentId: '201', title: '前端文档' },
    { parentId: '203', title: 'MDN', url: 'https://developer.mozilla.org/en-US/' },
    { parentId: '203', title: 'React Docs', url: 'https://react.dev/' },
    { parentId: '201', title: '未命名分组' },
    { parentId: '206', title: 'Notes', url: 'https://notes.example.test/day1' }
  ])
})

test('restoreTabSessionFolder opens ungrouped links and restores each subfolder in its own tab group', async () => {
  const createdUrls: string[] = []
  const groupCalls: Array<{ tabIds: number[] }> = []
  const groupTitles: Array<{ groupId: number; title?: string }> = []
  let nextTabId = 50
  let nextGroupId = 1

  const result = await restoreTabSessionFolder(
    {
      folder: {
        id: '201',
        title: '工作会话',
        children: [
          { id: '202', title: 'Homepage', url: 'https://home.example.test/' },
          { id: 'bad', title: 'Internal', url: 'chrome://extensions' },
          {
            id: '203',
            title: '前端文档',
            children: [
              { id: '204', title: 'MDN', url: 'https://developer.mozilla.org/en-US/' },
              { id: '205', title: 'React Docs', url: 'https://react.dev/' }
            ]
          },
          {
            id: '206',
            title: '空目录',
            children: []
          },
          {
            id: '207',
            title: '调研笔记',
            children: [
              { id: '208', title: 'Notes', url: 'https://notes.example.test/day1' }
            ]
          }
        ]
      }
    },
    {
      createTab: async ({ url }) => {
        createdUrls.push(url)
        nextTabId += 1
        return { id: nextTabId }
      },
      groupTabs: async (options) => {
        groupCalls.push(options)
        const assignedGroupId = nextGroupId
        nextGroupId += 1
        return assignedGroupId
      },
      updateTabGroup: async (groupId, updateOptions) => {
        groupTitles.push({ groupId, title: updateOptions.title })
      }
    }
  )

  assert.deepEqual(createdUrls, [
    'https://home.example.test/',
    'https://developer.mozilla.org/en-US/',
    'https://react.dev/',
    'https://notes.example.test/day1'
  ])
  assert.deepEqual(groupCalls, [
    { tabIds: [51] },
    { tabIds: [52, 53] },
    { tabIds: [54] }
  ])
  assert.deepEqual(groupTitles, [
    { groupId: 1, title: '工作会话' },
    { groupId: 2, title: '前端文档' },
    { groupId: 3, title: '调研笔记' }
  ])
  assert.deepEqual(result, {
    openedCount: 4,
    truncatedCount: 0,
    tabIds: [51, 52, 53, 54],
    ungroupedOpenedCount: 1,
    ungroupedGrouped: true,
    groups: [
      { title: '前端文档', openedCount: 2, grouped: true, tabIds: [52, 53] },
      { title: '调研笔记', openedCount: 1, grouped: true, tabIds: [54] }
    ]
  })
})

test('restoreTabSessionFolder can leave direct bookmarks ungrouped and enforces shared maxTabs budget', async () => {
  const groupCalls: Array<{ tabIds: number[] }> = []
  let nextTabId = 1

  const result = await restoreTabSessionFolder(
    {
      groupUngroupedTabs: false,
      maxTabs: 3,
      folder: {
        id: '301',
        title: '混合快照',
        children: [
          { id: '302', title: 'Direct 1', url: 'https://direct-1.example.test/' },
          {
            id: '303',
            title: '研发',
            children: [
              { id: '304', title: 'Dev 1', url: 'https://dev-1.example.test/' },
              { id: '305', title: 'Dev 2', url: 'https://dev-2.example.test/' },
              { id: '306', title: 'Dev 3', url: 'https://dev-3.example.test/' }
            ]
          }
        ]
      }
    },
    {
      createTab: async () => ({ id: nextTabId++ }),
      groupTabs: async (options) => {
        groupCalls.push(options)
        return 9
      }
    }
  )

  assert.deepEqual(groupCalls, [{ tabIds: [2, 3] }])
  assert.deepEqual(result, {
    openedCount: 3,
    truncatedCount: 1,
    tabIds: [1, 2, 3],
    ungroupedOpenedCount: 1,
    ungroupedGrouped: false,
    groups: [{ title: '研发', openedCount: 2, grouped: true, tabIds: [2, 3] }]
  })
})

test('saveWindowTabsToFolder suppresses auto bookmark mutations during bulk creation and always ends suppression', async () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome
  const events: string[] = []
  const suppressionMessages: SuppressAutoBookmarkMutationsMessage[] = []

  ;(globalThis as { chrome?: unknown }).chrome = {
    runtime: {
      sendMessage(message: SuppressAutoBookmarkMutationsMessage, callback?: () => void) {
        suppressionMessages.push(message)
        events.push(`suppress:${message.action}`)
        callback?.()
      }
    }
  }

  try {
    let nextId = 1
    await saveWindowTabsToFolder(
      {
        folderTitle: 'Session',
        tabs: [
          { title: 'One', url: 'https://one.example.test' },
          { title: 'Two', url: 'https://two.example.test' }
        ]
      },
      {
        createBookmark: async (details) => {
          events.push(`create:${details.title}`)
          return { id: String(nextId++), title: details.title }
        }
      }
    )

    assert.equal(suppressionMessages.length, 2)
    assert.equal(suppressionMessages[0].type, SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE)
    assert.equal(suppressionMessages[0].action, 'begin')
    assert.equal(suppressionMessages[1].action, 'end')
    assert.equal(suppressionMessages[0].token, suppressionMessages[1].token)
    assert.deepEqual(events, [
      'suppress:begin',
      'create:Session',
      'create:One',
      'create:Two',
      'suppress:end'
    ])
  } finally {
    if (originalChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome
    } else {
      ;(globalThis as { chrome?: unknown }).chrome = originalChrome
    }
  }
})

test('findTabSessionFolderInTree and captureTabSessionSubtreeSnapshot capture parent, sibling index, and nested subfolders', () => {
  const tree = [
    {
      id: '0',
      title: '',
      children: [
        {
          id: '2',
          title: '其他书签',
          children: [
            {
              id: 'root-snapshots',
              title: TAB_SESSIONS_ROOT_FOLDER_TITLE,
              children: [
                { id: 'older-session', title: '旧快照', children: [] },
                {
                  id: 'target-session',
                  title: '研发冲刺快照',
                  children: [
                    { id: 'bm-1', title: '首页', url: 'https://example.test/home' },
                    {
                      id: 'grp-1',
                      title: '文档组',
                      children: [
                        { id: 'bm-2', title: 'API', url: 'https://example.test/api' },
                        {
                          id: 'grp-nested',
                          title: '深层参考',
                          children: [
                            { id: 'bm-3', title: '规范', url: 'https://example.test/spec' }
                          ]
                        }
                      ]
                    }
                  ]
                }
              ]
            }
          ]
        }
      ]
    }
  ]

  assert.equal(findTabSessionFolderInTree(tree, '0'), null)
  assert.equal(findTabSessionFolderInTree(tree, 'missing-id'), null)

  const located = findTabSessionFolderInTree(tree, 'target-session')
  assert.ok(located)
  assert.equal(located.parentId, 'root-snapshots')
  assert.equal(located.index, 1)

  const snapshot = captureTabSessionSubtreeSnapshot(located.node, {
    fallbackParentId: located.parentId,
    fallbackIndex: located.index,
    inSnapshotRoot: true
  })

  assert.equal(snapshot.folderId, 'target-session')
  assert.equal(snapshot.title, '研发冲刺快照')
  assert.equal(snapshot.parentId, 'root-snapshots')
  assert.equal(snapshot.index, 1)
  assert.equal(snapshot.inSnapshotRoot, true)
  assert.equal(snapshot.bookmarkCount, 3)
  assert.equal(snapshot.subfolderCount, 2)
  assert.deepEqual(snapshot.children, [
    { kind: 'bookmark', title: '首页', url: 'https://example.test/home' },
    {
      kind: 'folder',
      title: '文档组',
      children: [
        { kind: 'bookmark', title: 'API', url: 'https://example.test/api' },
        {
          kind: 'folder',
          title: '深层参考',
          children: [{ kind: 'bookmark', title: '规范', url: 'https://example.test/spec' }]
        }
      ]
    }
  ])
})

test('restoreDeletedTabSessionSubtree recreates folder at clamped index, suppresses auto mutations, and falls back when indexed insert fails', async () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome
  const suppressionEvents: SuppressAutoBookmarkMutationsMessage[] = []
  ;(globalThis as { chrome?: unknown }).chrome = {
    runtime: {
      sendMessage(
        message: SuppressAutoBookmarkMutationsMessage,
        callback?: (response: unknown) => void
      ) {
        if (message?.type === SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE) {
          suppressionEvents.push(message)
        }
        callback?.({ ok: true })
      }
    }
  }

  try {
    const createdCalls: Array<{ parentId?: string; index?: number; title: string; url?: string }> = []
    let nextId = 100
    let rejectedFirstIndexedRoot = false

    const snapshot = captureTabSessionSubtreeSnapshot(
      {
        id: 'old-session',
        parentId: 'root-snapshots',
        index: 5,
        title: '设计评审',
        children: [
          { id: 'b1', title: 'Figma', url: 'https://figma.example.test' },
          {
            id: 'g1',
            title: '竞品',
            children: [{ id: 'b2', title: 'Linear', url: 'https://linear.example.test' }]
          }
        ]
      },
      { inSnapshotRoot: true }
    )

    const result = await restoreDeletedTabSessionSubtree(snapshot, {
      getBookmarkTree: async () => [
        {
          id: '0',
          title: '',
          children: [
            {
              id: '2',
              title: '其他书签',
              children: [
                {
                  id: 'root-snapshots',
                  title: TAB_SESSIONS_ROOT_FOLDER_TITLE,
                  children: [{ id: 'sibling-1', title: '仅剩一份', children: [] }]
                }
              ]
            }
          ]
        }
      ],
      createBookmark: async (details) => {
        createdCalls.push(details)
        if (details.index !== undefined && !rejectedFirstIndexedRoot) {
          rejectedFirstIndexedRoot = true
          throw new Error('Index out of bounds')
        }
        const createdId = `created-${nextId++}`
        return { id: createdId, title: details.title }
      }
    })

    assert.equal(result.folderId, 'created-100')
    assert.equal(result.parentId, 'root-snapshots')
    assert.equal(result.usedFallbackParent, false)
    assert.equal(result.restoredBookmarkCount, 2)
    assert.equal(result.restoredSubfolderCount, 1)
    assert.equal(result.failedBookmarkCount, 0)
    assert.equal(result.failedSubfolderCount, 0)

    assert.deepEqual(createdCalls, [
      { parentId: 'root-snapshots', index: 1, title: '设计评审' },
      { parentId: 'root-snapshots', title: '设计评审' },
      { parentId: 'created-100', title: 'Figma', url: 'https://figma.example.test' },
      { parentId: 'created-100', title: '竞品' },
      { parentId: 'created-102', title: 'Linear', url: 'https://linear.example.test' }
    ])
    assert.equal(suppressionEvents.length, 2)
    assert.equal(suppressionEvents[0]?.action, 'begin')
    assert.equal(suppressionEvents[0]?.reason, 'tab-session-delete-undo')
    assert.equal(suppressionEvents[1]?.action, 'end')
    assert.equal(suppressionEvents[0]?.token, suppressionEvents[1]?.token)
  } finally {
    if (originalChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome
    } else {
      ;(globalThis as { chrome?: unknown }).chrome = originalChrome
    }
  }
})

test('restoreDeletedTabSessionSubtree falls back when original parent is missing or synthetic root', async () => {
  const rootFallbackCalls: Array<{ parentId?: string; title: string; url?: string }> = []
  let rootFallbackSeq = 1

  const inRootSnapshot = captureTabSessionSubtreeSnapshot(
    {
      id: 'session-a',
      parentId: 'deleted-root-id',
      title: '已删父目录快照',
      children: [{ id: 'b1', title: 'Docs', url: 'https://docs.example.test' }]
    },
    { inSnapshotRoot: true }
  )

  const inRootResult = await restoreDeletedTabSessionSubtree(inRootSnapshot, {
    getBookmarkTree: async () => [
      {
        id: '0',
        title: '',
        children: [
          { id: '1', title: '书签栏', children: [] },
          { id: '2', title: '其他书签', children: [] }
        ]
      }
    ],
    createBookmark: async (details) => {
      rootFallbackCalls.push(details)
      return { id: `new-${rootFallbackSeq++}`, title: details.title }
    }
  })

  assert.equal(inRootResult.usedFallbackParent, true)
  assert.equal(inRootResult.parentId, 'new-1')
  assert.equal(inRootResult.folderId, 'new-2')
  assert.equal(inRootResult.restoredBookmarkCount, 1)
  assert.deepEqual(rootFallbackCalls, [
    { parentId: '2', title: TAB_SESSIONS_ROOT_FOLDER_TITLE },
    { parentId: 'new-1', title: '已删父目录快照' },
    { parentId: 'new-2', title: 'Docs', url: 'https://docs.example.test' }
  ])

  const syntheticParentSnapshot = captureTabSessionSubtreeSnapshot(
    {
      id: 'session-b',
      parentId: '0',
      title: '标签页快照 2026-11-24 12:00',
      children: [{ id: 'b2', title: 'News', url: 'https://news.example.test' }]
    },
    { inSnapshotRoot: false }
  )

  const syntheticFallbackCalls: Array<{ parentId?: string; title: string; url?: string }> = []
  let syntheticSeq = 1
  const syntheticResult = await restoreDeletedTabSessionSubtree(syntheticParentSnapshot, {
    getBookmarkTree: async () => [
      {
        id: '0',
        title: '',
        children: [
          { id: '1', title: '书签栏', children: [] },
          { id: '2', title: '其他书签', children: [] }
        ]
      }
    ],
    createBookmark: async (details) => {
      syntheticFallbackCalls.push(details)
      return { id: `other-${syntheticSeq++}`, title: details.title }
    }
  })

  assert.equal(syntheticResult.usedFallbackParent, true)
  assert.equal(syntheticResult.parentId, '2')
  assert.equal(syntheticResult.restoredBookmarkCount, 1)
  assert.deepEqual(syntheticFallbackCalls, [
    { parentId: '2', title: '标签页快照 2026-11-24 12:00' },
    { parentId: 'other-1', title: 'News', url: 'https://news.example.test' }
  ])
})

test('restoreDeletedTabSessionSubtree tolerates partial failures and cleans up empty folder on total child failure', async () => {
  const partialSnapshot = captureTabSessionSubtreeSnapshot(
    {
      id: 'session-partial',
      parentId: '2',
      title: '部分恢复快照',
      children: [
        { id: 'b-bad', title: 'Bad Link', url: 'https://bad.example.test' },
        { id: 'b-good', title: 'Good Link', url: 'https://good.example.test' },
        {
          id: 'g-bad',
          title: 'Bad Group',
          children: [{ id: 'b-nested', title: 'Nested', url: 'https://nested.example.test' }]
        },
        {
          id: 'g-good',
          title: 'Good Group',
          children: [{ id: 'b-ok', title: 'OK', url: 'https://ok.example.test' }]
        }
      ]
    },
    { inSnapshotRoot: false }
  )

  let partialSeq = 1
  const partialResult = await restoreDeletedTabSessionSubtree(partialSnapshot, {
    getBookmarkTree: async () => [
      { id: '0', title: '', children: [{ id: '2', title: '其他书签', children: [] }] }
    ],
    createBookmark: async (details) => {
      if (details.url === 'https://bad.example.test' || details.title === 'Bad Group') {
        throw new Error('simulated failure')
      }
      return { id: `partial-${partialSeq++}`, title: details.title }
    }
  })

  assert.equal(partialResult.restoredBookmarkCount, 2)
  assert.equal(partialResult.restoredSubfolderCount, 1)
  assert.equal(partialResult.failedBookmarkCount, 2)
  assert.equal(partialResult.failedSubfolderCount, 1)

  const removedFolderIds: string[] = []
  const totalFailSnapshot = captureTabSessionSubtreeSnapshot(
    {
      id: 'session-fail',
      parentId: '2',
      title: '全部失败快照',
      children: [{ id: 'b-fail', title: 'Fail', url: 'https://fail.example.test' }]
    },
    { inSnapshotRoot: false }
  )

  await assert.rejects(
    () =>
      restoreDeletedTabSessionSubtree(totalFailSnapshot, {
        getBookmarkTree: async () => [
          { id: '0', title: '', children: [{ id: '2', title: '其他书签', children: [] }] }
        ],
        createBookmark: async (details) => {
          if (details.url) {
            throw new Error('bookmark creation failed')
          }
          return { id: 'empty-root-99', title: details.title }
        },
        removeBookmarkTree: async (folderId) => {
          removedFolderIds.push(folderId)
        }
      }),
    /无法恢复该快照中的任何书签或分组/
  )

  assert.deepEqual(removedFolderIds, ['empty-root-99'])
})

test('collectSavedTabSessions discovers root-child and timestamped sessions with groups, filtering unsafe URLs and sorting newest-first', () => {
  assert.equal(TAB_SESSIONS_ROOT_FOLDER_TITLE, '标签页快照')

  const tree = [
    {
      id: '0',
      title: '',
      children: [
        {
          id: '1',
          parentId: '0',
          title: '书签栏',
          children: [
            {
              id: '10',
              parentId: '1',
              title: '日常开发',
              dateAdded: 9_000,
              children: [
                { id: '11', title: 'Unrelated', url: 'https://unrelated.example.test' }
              ]
            },
            {
              id: '20',
              parentId: '1',
              title: '标签页快照 2026-11-24 18:30',
              dateAdded: 2_000,
              children: [
                { id: '21', title: 'Unsafe JS', url: 'javascript:alert(1)' },
                { id: '22', title: 'Chrome Settings', url: 'chrome://settings' },
                { id: '23', title: '   ', url: 'https://Direct.Example.Test/home' },
                {
                  id: '24',
                  title: '研究分组',
                  children: [
                    { id: '25', title: 'Spec', url: 'https://spec.example.test/v1' },
                    { id: '26', title: 'Local File', url: 'file:///C:/secret.txt' }
                  ]
                },
                {
                  id: '27',
                  title: '空分组',
                  children: [
                    { id: '28', title: 'Only Internal', url: 'about:blank' }
                  ]
                }
              ]
            },
            {
              id: '30',
              parentId: '1',
              title: '窗口快照 2026-11-24 09:00',
              dateAdded: 2_000,
              children: [
                { id: '31', title: 'Morning News', url: 'http://news.example.test/today' }
              ]
            }
          ]
        },
        {
          id: '2',
          parentId: '0',
          title: '其他书签',
          children: [
            {
              id: '40',
              parentId: '2',
              title: TAB_SESSIONS_ROOT_FOLDER_TITLE,
              children: [
                {
                  id: '41',
                  parentId: '40',
                  title: '自定义项目快照',
                  dateAdded: 5_000,
                  children: [
                    {
                      id: '42',
                      title: '   ',
                      children: [
                        { id: '43', title: 'Design Doc', url: 'https://design.example.test/doc' },
                        { id: '44', title: 'API Ref', url: 'https://api.example.test/ref' }
                      ]
                    }
                  ]
                },
                {
                  id: '45',
                  parentId: '40',
                  title: '无效快照',
                  dateAdded: 8_000,
                  children: [
                    { id: '46', title: 'Extension', url: 'chrome-extension://abc/options.html' }
                  ]
                },
                {
                  id: '47',
                  parentId: '40',
                  title: '空快照目录',
                  dateAdded: 7_000,
                  children: []
                }
              ]
            }
          ]
        }
      ]
    }
  ]

  const sessions = collectSavedTabSessions(tree)
  assert.equal(sessions.length, 3)

  assert.deepEqual(
    sessions.map((session) => ({
      folderId: session.folderId,
      title: session.title,
      parentId: session.parentId,
      folderPath: session.folderPath,
      dateAdded: session.dateAdded,
      totalTabCount: session.totalTabCount,
      groupCount: session.groupCount
    })),
    [
      {
        folderId: '41',
        title: '自定义项目快照',
        parentId: '40',
        folderPath: '其他书签 / 标签页快照 / 自定义项目快照',
        dateAdded: 5_000,
        totalTabCount: 2,
        groupCount: 1
      },
      {
        folderId: '30',
        title: '窗口快照 2026-11-24 09:00',
        parentId: '1',
        folderPath: '书签栏 / 窗口快照 2026-11-24 09:00',
        dateAdded: 2_000,
        totalTabCount: 1,
        groupCount: 0
      },
      {
        folderId: '20',
        title: '标签页快照 2026-11-24 18:30',
        parentId: '1',
        folderPath: '书签栏 / 标签页快照 2026-11-24 18:30',
        dateAdded: 2_000,
        totalTabCount: 2,
        groupCount: 1
      }
    ]
  )

  assert.deepEqual(sessions[0].groups, [
    {
      id: '42',
      title: '未命名分组',
      tabs: [
        {
          id: '43',
          title: 'Design Doc',
          url: 'https://design.example.test/doc',
          domain: 'design.example.test'
        },
        {
          id: '44',
          title: 'API Ref',
          url: 'https://api.example.test/ref',
          domain: 'api.example.test'
        }
      ]
    }
  ])
  assert.deepEqual(sessions[0].ungroupedTabs, [])

  assert.deepEqual(sessions[2].ungroupedTabs, [
    {
      id: '23',
      title: 'direct.example.test',
      url: 'https://direct.example.test/home',
      domain: 'direct.example.test'
    }
  ])
  assert.deepEqual(sessions[2].groups, [
    {
      id: '24',
      title: '研究分组',
      tabs: [
        {
          id: '25',
          title: 'Spec',
          url: 'https://spec.example.test/v1',
          domain: 'spec.example.test'
        }
      ]
    }
  ])
})

test('collectSavedTabSessions tie-breaks equal dateAdded by title descending', () => {
  const tree = [
    {
      id: '10',
      title: TAB_SESSIONS_ROOT_FOLDER_TITLE,
      children: [
        {
          id: '101',
          title: '标签页快照 2026-11-24 08:00',
          children: [{ id: '1', title: 'Early', url: 'https://early.example.test' }]
        },
        {
          id: '102',
          title: '标签页快照 2026-11-24 19:30',
          children: [{ id: '2', title: 'Late', url: 'https://late.example.test' }]
        }
      ]
    }
  ]

  const sessions = collectSavedTabSessions(tree)
  assert.deepEqual(
    sessions.map((session) => session.folderId),
    ['102', '101']
  )
  assert.equal(sessions[0].dateAdded, 0)
  assert.equal(sessions[0].folderPath, '标签页快照 / 标签页快照 2026-11-24 19:30')
})

test('saveWindowTabsToFolder groups tabs by groupId even when tabGroups metadata is absent', async () => {
  const calls: Array<{ parentId?: string; title: string; url?: string }> = []
  let nextId = 700
  const result = await saveWindowTabsToFolder(
    {
      parentId: '10',
      folderTitle: '无权限分组测试',
      tabs: [
        { id: 1, title: 'A1', url: 'https://a1.example.test', groupId: 11 },
        { id: 2, title: 'B1', url: 'https://b1.example.test', groupId: 22 },
        { id: 3, title: 'Loose', url: 'https://loose.example.test', groupId: -1 }
      ]
    },
    {
      createBookmark: async (details) => {
        calls.push(details)
        return { id: String(nextId++), title: details.title }
      }
    }
  )

  assert.equal(result.savedCount, 3)
  assert.equal(result.groupCount, 2)
  assert.equal(calls.some((call) => call.title === '未命名分组 1'), true)
  assert.equal(calls.some((call) => call.title === '未命名分组 2'), true)
})

test('collectSavedTabSessions preserves a child session named 标签页快照 inside the snapshot root', () => {
  const tree = [
    {
      id: '10',
      title: TAB_SESSIONS_ROOT_FOLDER_TITLE,
      children: [
        {
          id: '11',
          title: TAB_SESSIONS_ROOT_FOLDER_TITLE,
          children: [{ id: '12', title: 'Keep Me', url: 'https://keep.example.test' }]
        }
      ]
    }
  ]
  const sessions = collectSavedTabSessions(tree)
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].folderId, '11')
  assert.equal(sessions[0].inSnapshotRoot, true)
  assert.equal(sessions[0].totalTabCount, 1)
})

test('openBookmarksInTabGroup survives single-tab creation failure and still groups remaining tabs', async () => {
  const groupedArgs: Array<{ tabIds: number[] }> = []
  let nextId = 50
  const result = await openBookmarksInTabGroup(
    {
      groupTitle: '部分容错',
      bookmarks: [
        { title: 'One', url: 'https://one.example.test' },
        { title: 'Broken', url: 'https://broken.example.test' },
        { title: 'Two', url: 'https://two.example.test' }
      ]
    },
    {
      createTab: async ({ url }) => {
        if (url.includes('broken')) {
          throw new Error('tab creation blocked')
        }
        return { id: nextId++ }
      },
      groupTabs: async (options) => {
        groupedArgs.push(options)
        return 88
      }
    }
  )

  assert.deepEqual(result, {
    openedCount: 2,
    failedCount: 1,
    grouped: true,
    truncatedCount: 0,
    tabIds: [50, 51]
  })
  assert.deepEqual(groupedArgs, [{ tabIds: [50, 51] }])
})

test('findOrCreateTabSessionsRootFolder locates existing root folder or creates under Other Bookmarks with Bookmarks Bar fallback', async () => {
  const existingCalls: Array<{ parentId?: string; title: string }> = []
  const treeWithExisting = [
    {
      id: '0',
      title: '',
      children: [
        {
          id: '1',
          title: '书签栏',
          children: [
            { id: '15', title: TAB_SESSIONS_ROOT_FOLDER_TITLE, url: 'https://not-a-folder.example.test' },
            { id: '16', title: TAB_SESSIONS_ROOT_FOLDER_TITLE, children: [] }
          ]
        },
        {
          id: '2',
          title: '其他书签',
          children: [
            { id: '26', title: TAB_SESSIONS_ROOT_FOLDER_TITLE, children: [] }
          ]
        }
      ]
    }
  ]

  const preferredExistingId = await findOrCreateTabSessionsRootFolder(
    treeWithExisting,
    async (details) => {
      existingCalls.push(details)
      return { id: 'created-unexpected' }
    }
  )
  assert.equal(preferredExistingId, '26')
  assert.equal(existingCalls.length, 0)

  const createdUnderOtherCalls: Array<{ parentId?: string; title: string }> = []
  const treeWithoutRoot = [
    {
      id: '0',
      title: '',
      children: [
        { id: '1', title: '书签栏', children: [] },
        { id: '2', title: '其他书签', children: [] }
      ]
    }
  ]
  const createdOtherId = await findOrCreateTabSessionsRootFolder(
    treeWithoutRoot,
    async (details) => {
      createdUnderOtherCalls.push(details)
      return { id: 'new-root-2', title: details.title }
    }
  )
  assert.equal(createdOtherId, 'new-root-2')
  assert.deepEqual(createdUnderOtherCalls, [
    { parentId: '2', title: TAB_SESSIONS_ROOT_FOLDER_TITLE }
  ])

  const fallbackBarCalls: Array<{ parentId?: string; title: string }> = []
  const treeOnlyBookmarksBar = [
    {
      id: '0',
      title: '',
      children: [
        { id: '1', title: '书签栏', children: [] }
      ]
    }
  ]
  const fallbackBarId = await findOrCreateTabSessionsRootFolder(
    treeOnlyBookmarksBar,
    async (details) => {
      fallbackBarCalls.push(details)
      return { id: 'new-root-1', title: details.title }
    }
  )
  assert.equal(fallbackBarId, 'new-root-1')
  assert.deepEqual(fallbackBarCalls, [
    { parentId: '1', title: TAB_SESSIONS_ROOT_FOLDER_TITLE }
  ])

  const retryFallbackCalls: Array<{ parentId?: string; title: string }> = []
  const retriedId = await findOrCreateTabSessionsRootFolder(
    treeWithoutRoot,
    async (details) => {
      retryFallbackCalls.push(details)
      if (details.parentId === '2') {
        throw new Error('Other Bookmarks unavailable')
      }
      return { id: 'fallback-after-error', title: details.title }
    }
  )
  assert.equal(retriedId, 'fallback-after-error')
  assert.deepEqual(retryFallbackCalls, [
    { parentId: '2', title: TAB_SESSIONS_ROOT_FOLDER_TITLE },
    { parentId: '1', title: TAB_SESSIONS_ROOT_FOLDER_TITLE }
  ])
})

test('findOrCreateTabSessionsRootFolder ignores nested tab-group subfolders named 标签页快照 and honors excludeFolderId', async () => {
  const createdCalls: Array<{ parentId?: string; title: string }> = []
  const treeWithNestedGroupNamedSnapshotRoot = [
    {
      id: '0',
      title: '',
      children: [
        {
          id: '1',
          title: '书签栏',
          children: [
            {
              id: '50',
              parentId: '1',
              title: '2026-11-24 10:00 标签页快照',
              children: [
                {
                  id: '52',
                  parentId: '50',
                  title: TAB_SESSIONS_ROOT_FOLDER_TITLE,
                  children: [
                    { id: '53', parentId: '52', title: 'Nested Tab', url: 'https://nested.example.test' }
                  ]
                }
              ]
            }
          ]
        },
        {
          id: '2',
          title: '其他书签',
          children: []
        }
      ]
    }
  ]

  const createdRootId = await findOrCreateTabSessionsRootFolder(
    treeWithNestedGroupNamedSnapshotRoot,
    async (details) => {
      createdCalls.push(details)
      return { id: '200', title: details.title }
    }
  )
  assert.equal(createdRootId, '200')
  assert.deepEqual(createdCalls, [
    { parentId: '2', title: TAB_SESSIONS_ROOT_FOLDER_TITLE }
  ])

  const excludeCalls: Array<{ parentId?: string; title: string }> = []
  const treeWithSelfAtTopLevel = [
    {
      id: '0',
      title: '',
      children: [
        {
          id: '1',
          title: '书签栏',
          children: [{ id: '60', parentId: '1', title: TAB_SESSIONS_ROOT_FOLDER_TITLE, children: [] }]
        },
        {
          id: '2',
          title: '其他书签',
          children: []
        }
      ]
    }
  ]
  const excludedResultId = await findOrCreateTabSessionsRootFolder(
    treeWithSelfAtTopLevel,
    async (details) => {
      excludeCalls.push(details)
      return { id: '201', title: details.title }
    },
    { excludeFolderId: '60' }
  )
  assert.equal(excludedResultId, '201')
  assert.deepEqual(excludeCalls, [
    { parentId: '2', title: TAB_SESSIONS_ROOT_FOLDER_TITLE }
  ])
})

test('saveCurrentWindowTabsToChromeFolder and openBookmarksInChromeTabGroup invoke chrome.permissions.request synchronously without awaiting contains first', async () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome
  let containsCalls = 0
  let requestCalls = 0
  let requestInvokedSynchronously = false
  const requestedPermissions: string[][] = []

  ;(globalThis as { chrome?: unknown }).chrome = {
    runtime: {},
    permissions: {
      contains(_permissions: chrome.permissions.Permissions, callback: (granted: boolean) => void) {
        containsCalls += 1
        setTimeout(() => callback(true), 0)
      },
      request(permissions: chrome.permissions.Permissions, callback: (granted: boolean) => void) {
        requestCalls += 1
        requestInvokedSynchronously = true
        requestedPermissions.push([...(permissions.permissions ?? [])])
        callback(true)
      }
    },
    tabs: {
      query(_queryInfo: chrome.tabs.QueryInfo, callback: (tabs: chrome.tabs.Tab[]) => void) {
        callback([{ id: 1, title: 'Docs', url: 'https://docs.example.test' } as chrome.tabs.Tab])
      },
      group(_options: { tabIds: number[] }, callback: (groupId: number) => void) {
        callback(91)
      }
    },
    tabGroups: {
      update(_groupId: number, _options: { title?: string }, callback?: () => void) {
        callback?.()
      }
    }
  }

  try {
    let nextBookmarkId = 1
    const savePromise = saveCurrentWindowTabsToChromeFolder(
      { folderTitle: 'Gesture Save' },
      async (details) => ({ id: String(nextBookmarkId++), title: details.title })
    )
    assert.equal(requestInvokedSynchronously, true)
    assert.equal(containsCalls, 0)
    assert.equal(requestCalls, 1)
    assert.deepEqual(requestedPermissions[0], ['tabs', 'tabGroups'])
    const saveSummary = await savePromise
    assert.equal(saveSummary.savedCount, 1)

    requestInvokedSynchronously = false
    const openPromise = openBookmarksInChromeTabGroup(
      {
        bookmarks: [{ title: 'Docs', url: 'https://docs.example.test' }],
        groupTitle: 'Gesture Group'
      },
      async () => ({ id: 42 }) as chrome.tabs.Tab
    )
    assert.equal(requestInvokedSynchronously, true)
    assert.equal(containsCalls, 0)
    assert.equal(requestCalls, 2)
    assert.deepEqual(requestedPermissions[1], ['tabGroups'])
    const openResult = await openPromise
    assert.equal(openResult.grouped, true)
  } finally {
    if (originalChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome
    } else {
      ;(globalThis as { chrome?: unknown }).chrome = originalChrome
    }
  }
})

test('saveCurrentWindowTabsToChromeFolder requests only tabs when tabGroups is unsupported and never makes a second request after await', async () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome
  const requestedPermissions: string[][] = []
  let requestInvokedSynchronously = false

  ;(globalThis as { chrome?: unknown }).chrome = {
    runtime: {},
    permissions: {
      contains(_permissions: chrome.permissions.Permissions, callback: (granted: boolean) => void) {
        callback(false)
      },
      request(permissions: chrome.permissions.Permissions, callback: (granted: boolean) => void) {
        requestInvokedSynchronously = true
        requestedPermissions.push([...(permissions.permissions ?? [])])
        callback(true)
      }
    },
    tabs: {
      query(_queryInfo: chrome.tabs.QueryInfo, callback: (tabs: chrome.tabs.Tab[]) => void) {
        callback([{ id: 1, title: 'Docs', url: 'https://docs.example.test' } as chrome.tabs.Tab])
      }
    }
  }

  try {
    let nextBookmarkId = 1
    const savePromise = saveCurrentWindowTabsToChromeFolder(
      { folderTitle: 'Tabs Only Save' },
      async (details) => ({ id: String(nextBookmarkId++), title: details.title })
    )
    assert.equal(requestInvokedSynchronously, true)
    assert.deepEqual(requestedPermissions, [['tabs']])
    const summary = await savePromise
    assert.equal(summary.savedCount, 1)

    requestedPermissions.length = 0
    let runtimeError: { message: string } | undefined
    ;(globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        get lastError() {
          return runtimeError
        }
      },
      permissions: {
        contains(_permissions: chrome.permissions.Permissions, callback: (granted: boolean) => void) {
          setTimeout(() => callback(false), 0)
        },
        request(permissions: chrome.permissions.Permissions, callback: (granted: boolean) => void) {
          requestedPermissions.push([...(permissions.permissions ?? [])])
          runtimeError = { message: 'tabGroups unsupported' }
          callback(false)
          runtimeError = undefined
        }
      },
      tabs: {
        query(_queryInfo: chrome.tabs.QueryInfo, callback: (tabs: chrome.tabs.Tab[]) => void) {
          callback([])
        },
        group(_options: { tabIds: number[] }, callback: (groupId: number) => void) {
          callback(1)
        }
      }
    }

    await assert.rejects(
      () =>
        saveCurrentWindowTabsToChromeFolder(
          { folderTitle: 'Error Save' },
          async (details) => ({ id: String(nextBookmarkId++), title: details.title })
        ),
      /需要“标签页”权限/
    )
    assert.equal(requestedPermissions.length, 1)
  } finally {
    if (originalChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome
    } else {
      ;(globalThis as { chrome?: unknown }).chrome = originalChrome
    }
  }
})

test('saveWindowTabsToFolder removes newly created empty folder when all child bookmark creations fail', async () => {
  const removedIds: string[] = []
  let createCount = 0

  await assert.rejects(
    () =>
      saveWindowTabsToFolder(
        {
          folderTitle: 'Failed Session',
          tabs: [
            { title: 'One', url: 'https://one.example.test' },
            { title: 'Two', url: 'https://two.example.test' }
          ]
        },
        {
          createBookmark: async (details) => {
            createCount += 1
            if (!details.url) {
              return { id: 'folder-empty-1', title: details.title }
            }
            throw new Error('bookmark write failed')
          },
          removeBookmark: async (bookmarkId) => {
            removedIds.push(bookmarkId)
          }
        }
      ),
    { message: 'bookmark write failed' }
  )

  assert.equal(createCount, 2)
  assert.deepEqual(removedIds, ['folder-empty-1'])

  const groupedRemovedIds: string[] = []
  await assert.rejects(
    () =>
      saveWindowTabsToFolder(
        {
          folderTitle: 'Failed Grouped Session',
          tabs: [{ title: 'Grouped', url: 'https://grouped.example.test', groupId: 5 }],
          tabGroups: [{ id: 5, title: 'Work' }]
        },
        {
          createBookmark: async (details) => {
            if (!details.url && details.title === 'Failed Grouped Session') {
              return { id: 'root-empty-2', title: details.title }
            }
            if (!details.url && details.title === 'Work') {
              return { id: 'sub-empty-2', title: details.title }
            }
            throw new Error('grouped bookmark write failed')
          },
          removeBookmark: async (bookmarkId) => {
            groupedRemovedIds.push(bookmarkId)
          }
        }
      ),
    { message: 'grouped bookmark write failed' }
  )

  assert.deepEqual(groupedRemovedIds, ['sub-empty-2', 'root-empty-2'])

  const partialRemovedIds: string[] = []
  let childCreates = 0
  await assert.rejects(
    () =>
      saveWindowTabsToFolder(
        {
          folderTitle: 'Partial Session',
          tabs: [
            { title: 'First', url: 'https://first.example.test' },
            { title: 'Second', url: 'https://second.example.test' }
          ]
        },
        {
          createBookmark: async (details) => {
            if (!details.url) {
              return { id: 'folder-partial-3', title: details.title }
            }
            childCreates += 1
            if (childCreates === 1) {
              return { id: 'bm-1', title: details.title }
            }
            throw new Error('second write failed')
          },
          removeBookmark: async (bookmarkId) => {
            partialRemovedIds.push(bookmarkId)
          }
        }
      ),
    { message: 'second write failed' }
  )

  assert.deepEqual(partialRemovedIds, [])
})

test('openBookmarksInTabGroup keeps grouped true when groupTabs succeeds and updateTabGroup rejects', async () => {
  let tabCounter = 100
  const result = await openBookmarksInTabGroup(
    {
      bookmarks: [
        { title: 'Alpha', url: 'https://alpha.example.test' },
        { title: 'Beta', url: 'https://beta.example.test' }
      ],
      groupTitle: 'Keep Grouped'
    },
    {
      createTab: async () => ({ id: tabCounter++ }),
      groupTabs: async () => 55,
      updateTabGroup: async () => {
        throw new Error('tabGroups update denied')
      }
    }
  )

  assert.deepEqual(result, {
    openedCount: 2,
    grouped: true,
    truncatedCount: 0,
    tabIds: [100, 101]
  })
})

test('openBookmarksInChromeTabGroup groups tabs via chrome.tabs.group even without tabGroups permission', async () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome
  const groupedBatches: number[][] = []
  const updatedGroups: Array<{ groupId: number; title?: string }> = []

  ;(globalThis as { chrome?: unknown }).chrome = {
    runtime: {},
    permissions: {
      contains(_permissions: chrome.permissions.Permissions, callback: (granted: boolean) => void) {
        callback(false)
      },
      request(_permissions: chrome.permissions.Permissions, callback: (granted: boolean) => void) {
        callback(false)
      }
    },
    tabs: {
      group(options: { tabIds: number[] }, callback: (groupId: number) => void) {
        groupedBatches.push(options.tabIds)
        callback(77)
      }
    }
  }

  try {
    let nextTabId = 10
    const withoutTabGroupsResult = await openBookmarksInChromeTabGroup(
      {
        bookmarks: [
          { title: 'A', url: 'https://a.example.test' },
          { title: 'B', url: 'https://b.example.test' }
        ],
        groupTitle: 'No Permission Group'
      },
      async () => ({ id: nextTabId++ }) as chrome.tabs.Tab
    )

    assert.deepEqual(withoutTabGroupsResult, {
      openedCount: 2,
      grouped: true,
      truncatedCount: 0,
      tabIds: [10, 11]
    })
    assert.deepEqual(groupedBatches, [[10, 11]])
    assert.equal(updatedGroups.length, 0)

    ;(globalThis as { chrome?: unknown }).chrome = {
      runtime: {},
      permissions: {
        contains(_permissions: chrome.permissions.Permissions, callback: (granted: boolean) => void) {
          callback(true)
        },
        request(_permissions: chrome.permissions.Permissions, callback: (granted: boolean) => void) {
          callback(true)
        }
      },
      tabs: {
        group(options: { tabIds: number[] }, callback: (groupId: number) => void) {
          groupedBatches.push(options.tabIds)
          callback(88)
        }
      },
      tabGroups: {
        update(groupId: number, options: { title?: string }, callback?: () => void) {
          updatedGroups.push({ groupId, title: options.title })
          callback?.()
        }
      }
    }

    let nextTabIdWithPerm = 20
    const withTabGroupsResult = await openBookmarksInChromeTabGroup(
      {
        bookmarks: [{ title: 'C', url: 'https://c.example.test' }],
        groupTitle: 'Titled Group'
      },
      async () => ({ id: nextTabIdWithPerm++ }) as chrome.tabs.Tab
    )

    assert.equal(withTabGroupsResult.grouped, true)
    assert.deepEqual(updatedGroups, [{ groupId: 88, title: 'Titled Group' }])
  } finally {
    if (originalChrome === undefined) {
      delete (globalThis as { chrome?: unknown }).chrome
    } else {
      ;(globalThis as { chrome?: unknown }).chrome = originalChrome
    }
  }
})
