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
  ensureTabSessionsRootForRecycleRestore,
  moveSessionFolderIntoSessionsRoot,
  rollbackTabSessionsRootClaim,
  findTabSessionFolderInTree,
  isSaveableTabUrl,
  openBookmarksInChromeTabGroup,
  openBookmarksInTabGroup,
  restoreDeletedTabSessionSubtree,
  restoreTabSessionFolder,
  saveCurrentWindowTabsToChromeFolder,
  saveCurrentWindowTabsToSessionsRoot,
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
        removeBookmark: async (folderId) => {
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

test('R5-3: saveWindowTabsToFolder with useTabSessionsRoot validates before tree reads and rolls back newly created empty root only', async () => {
  // 1. Zero saveable tabs: never touches getBookmarkTree or createBookmark
  let treeCalls = 0
  let createCalls = 0
  await assert.rejects(
    () =>
      saveWindowTabsToFolder(
        {
          useTabSessionsRoot: true,
          tabs: [{ title: 'Extensions', url: 'chrome://extensions' }]
        },
        {
          getBookmarkTree: async () => {
            treeCalls += 1
            return []
          },
          createBookmark: async (details) => {
            createCalls += 1
            return { id: 'x', title: details.title }
          }
        }
      ),
    /当前窗口没有可保存的网页标签页/
  )
  assert.equal(treeCalls, 0)
  assert.equal(createCalls, 0)

  // 2. Session folder creation fails right after creating new root -> rolls back newly created empty root
  {
    const removedIds: string[] = []
    const rootChildren: Array<{ id: string; title: string; children?: unknown[] }> = []
    await assert.rejects(
      () =>
        saveWindowTabsToFolder(
          {
            useTabSessionsRoot: true,
            folderTitle: 'Session Fail Root',
            tabs: [{ title: 'Docs', url: 'https://docs.example.test' }]
          },
          {
            getBookmarkTree: async () => [
              { id: '0', title: '', children: [{ id: '1', title: 'Bar', children: [] }, { id: '2', title: 'Other', children: rootChildren }] }
            ],
            createBookmark: async (details) => {
              if (details.title === TAB_SESSIONS_ROOT_FOLDER_TITLE) {
                const node = { id: 'new-root-1', title: details.title, children: [] }
                rootChildren.push(node)
                return node
              }
              throw new Error('session folder create failed')
            },
            removeBookmark: async (id) => {
              removedIds.push(id)
              const idx = rootChildren.findIndex((c) => c.id === id)
              if (idx >= 0) rootChildren.splice(idx, 1)
            }
          }
        ),
      { message: 'session folder create failed' }
    )
    assert.deepEqual(removedIds, ['new-root-1'])
    assert.equal(rootChildren.length, 0)
  }

  // 3. Grouped first bookmark fails after creating new root -> removes group -> session -> new root
  {
    const removedIds: string[] = []
    const otherChildren: Array<{ id: string; title: string; children?: Array<{ id: string; title: string; children?: unknown[] }> }> = []
    await assert.rejects(
      () =>
        saveWindowTabsToFolder(
          {
            useTabSessionsRoot: true,
            folderTitle: 'Grouped Fail Root',
            tabs: [{ title: 'Docs', url: 'https://docs.example.test', groupId: 7 }],
            tabGroups: [{ id: 7, title: 'Research' }]
          },
          {
            getBookmarkTree: async () => [
              { id: '0', title: '', children: [{ id: '1', title: 'Bar', children: [] }, { id: '2', title: 'Other', children: otherChildren }] }
            ],
            createBookmark: async (details) => {
              if (!details.url && details.title === TAB_SESSIONS_ROOT_FOLDER_TITLE) {
                const node = { id: 'new-root-2', title: details.title, children: [] }
                otherChildren.push(node)
                return node
              }
              if (!details.url && details.title === 'Grouped Fail Root') {
                const node = { id: 'sess-2', title: details.title, children: [] }
                otherChildren[0].children!.push(node)
                return node
              }
              if (!details.url && details.title === 'Research') {
                const node = { id: 'grp-2', title: details.title, children: [] }
                otherChildren[0].children![0].children!.push(node)
                return node
              }
              throw new Error('first grouped bookmark failed')
            },
            removeBookmark: async (id) => {
              removedIds.push(id)
              if (id === 'grp-2') otherChildren[0].children![0].children = []
              else if (id === 'sess-2') otherChildren[0].children = []
              else if (id === 'new-root-2') otherChildren.length = 0
            }
          }
        ),
      { message: 'first grouped bookmark failed' }
    )
    assert.deepEqual(removedIds, ['grp-2', 'sess-2', 'new-root-2'])
    assert.equal(otherChildren.length, 0)
  }

  // 4. Pre-existing root folder is NEVER removed when session fails with 0 bookmarks
  {
    const removedIds: string[] = []
    await assert.rejects(
      () =>
        saveWindowTabsToFolder(
          {
            useTabSessionsRoot: true,
            folderTitle: 'Existing Root Fail',
            tabs: [{ title: 'Docs', url: 'https://docs.example.test' }]
          },
          {
            getBookmarkTree: async () => [
              {
                id: '0',
                title: '',
                children: [
                  { id: '1', title: 'Bar', children: [] },
                  { id: '2', title: 'Other', children: [{ id: 'existing-root', title: TAB_SESSIONS_ROOT_FOLDER_TITLE, children: [] }] }
                ]
              }
            ],
            createBookmark: async (details) => {
              if (!details.url) {
                assert.equal(details.parentId, 'existing-root')
                return { id: 'sess-existing', title: details.title }
              }
              throw new Error('bookmark write failed')
            },
            removeBookmark: async (id) => {
              removedIds.push(id)
            }
          }
        ),
      { message: 'bookmark write failed' }
    )
    assert.deepEqual(removedIds, ['sess-existing'])
  }

  // 5. Concurrent session added inside newly created root protects root from rollback deletion
  {
    const removedIds: string[] = []
    const otherChildren: Array<{ id: string; title: string; children?: Array<{ id: string; title: string }> }> = []
    await assert.rejects(
      () =>
        saveWindowTabsToFolder(
          {
            useTabSessionsRoot: true,
            folderTitle: 'Race Session',
            tabs: [{ title: 'Docs', url: 'https://docs.example.test' }]
          },
          {
            getBookmarkTree: async () => [
              { id: '0', title: '', children: [{ id: '1', title: 'Bar', children: [] }, { id: '2', title: 'Other', children: otherChildren }] }
            ],
            createBookmark: async (details) => {
              if (!details.url && details.title === TAB_SESSIONS_ROOT_FOLDER_TITLE) {
                const node = { id: 'race-root', title: details.title, children: [] }
                otherChildren.push(node)
                return node
              }
              if (!details.url) {
                otherChildren[0].children!.push({ id: 'race-sess', title: details.title })
                return { id: 'race-sess', title: details.title }
              }
              // Concurrent save adds another session inside race-root before failure
              otherChildren[0].children!.push({ id: 'concurrent-sess', title: 'Other Session' })
              throw new Error('race bookmark failed')
            },
            removeBookmark: async (id) => {
              removedIds.push(id)
              otherChildren[0].children = otherChildren[0].children!.filter((c) => c.id !== id)
            }
          }
        ),
      { message: 'race bookmark failed' }
    )
    assert.deepEqual(removedIds, ['race-sess'])
    assert.equal(otherChildren.length, 1)
    assert.deepEqual(otherChildren[0].children!.map((c) => c.id), ['concurrent-sess'])
  }
})

test('R5-3: cleanupEmptyBookmarkFolder logs [Curator] warning and includes residual folder names when rollback removal fails', async () => {
  const warnings: unknown[][] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => {
    warnings.push(args)
  }
  try {
    // 1. Session + newly created root rollback failure names residual folders
    await assert.rejects(
      () =>
        saveWindowTabsToFolder(
          {
            useTabSessionsRoot: true,
            folderTitle: 'Residual Session',
            tabs: [{ title: 'Docs', url: 'https://docs.example.test' }]
          },
          {
            getBookmarkTree: async () => [
              { id: '0', title: '', children: [{ id: '1', title: 'Bar', children: [] }, { id: '2', title: 'Other', children: [] }] }
            ],
            createBookmark: async (details) => {
              if (!details.url && details.title === TAB_SESSIONS_ROOT_FOLDER_TITLE) {
                return { id: 'res-root', title: details.title }
              }
              if (!details.url) {
                return { id: 'res-sess', title: details.title }
              }
              throw new Error('write quota exceeded')
            },
            removeBookmark: async () => {
              throw new Error('remove locked')
            }
          }
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error)
        assert.match(err.message, /write quota exceeded/)
        assert.match(err.message, /Residual Session/)
        assert.match(err.message, /标签页快照/)
        return true
      }
    )
    assert.ok(warnings.some((args) => String(args[0]).includes('[Curator]') && String(args[0]).includes('Residual Session')))

    // 2. Partial save with empty 2nd group rollback failure names ONLY the empty group folder
    warnings.length = 0
    let bmCount = 0
    await assert.rejects(
      () =>
        saveWindowTabsToFolder(
          {
            parentId: '2',
            folderTitle: 'Partial Group Session',
            tabs: [
              { title: 'Ungrouped', url: 'https://u.example.test' },
              { title: 'Grouped', url: 'https://g.example.test', groupId: 9 }
            ],
            tabGroups: [{ id: 9, title: 'Empty Group' }]
          },
          {
            createBookmark: async (details) => {
              if (!details.url && details.title === 'Partial Group Session') return { id: 'pg-sess', title: details.title }
              if (!details.url && details.title === 'Empty Group') return { id: 'pg-grp', title: details.title }
              bmCount += 1
              if (bmCount === 1) return { id: 'pg-bm-1', title: details.title }
              throw new Error('group bookmark rejected')
            },
            removeBookmark: async () => {
              throw new Error('group remove denied')
            }
          }
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error)
        assert.match(err.message, /group bookmark rejected/)
        assert.match(err.message, /Empty Group/)
        assert.doesNotMatch(err.message, /Partial Group Session/)
        return true
      }
    )
    assert.ok(warnings.some((args) => String(args[0]).includes('[Curator]') && String(args[0]).includes('Empty Group')))

    // 3. Callback-only chrome.bookmarks.remove lastError is surfaced instead of swallowed
    warnings.length = 0
    const originalChrome = (globalThis as { chrome?: unknown }).chrome
    let runtimeError: { message: string } | undefined
    ;(globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        get lastError() {
          return runtimeError
        }
      },
      bookmarks: {
        remove(_id: string, cb: () => void) {
          runtimeError = { message: 'callback remove failed' }
          cb()
          runtimeError = undefined
        }
      }
    }
    try {
      await assert.rejects(
        () =>
          saveWindowTabsToFolder(
            {
              parentId: '2',
              folderTitle: 'Callback Fail Session',
              tabs: [{ title: 'Docs', url: 'https://docs.example.test' }]
            },
            {
              createBookmark: async (details) => {
                if (!details.url) return { id: 'cb-sess', title: details.title }
                throw new Error('cb write failed')
              }
            }
          ),
        (err: unknown) => {
          assert.ok(err instanceof Error)
          assert.match(err.message, /cb write failed/)
          assert.match(err.message, /Callback Fail Session/)
          return true
        }
      )
      assert.ok(warnings.some((args) => String(args[0]).includes('[Curator]') && String(args[0]).includes('Callback Fail Session')))
    } finally {
      if (originalChrome === undefined) delete (globalThis as { chrome?: unknown }).chrome
      else (globalThis as { chrome?: unknown }).chrome = originalChrome
    }
  } finally {
    console.warn = originalWarn
  }
})

test('R5-3: saveCurrentWindowTabsToSessionsRoot requests permissions synchronously and saves into 标签页快照 root', async () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome
  let requestSync = false
  let treeReads = 0
  const created: Array<{ id: string; parentId?: string; title: string; url?: string }> = []
  let seq = 100

  ;(globalThis as { chrome?: unknown }).chrome = {
    runtime: {},
    permissions: {
      request(_p: chrome.permissions.Permissions, cb: (granted: boolean) => void) {
        requestSync = true
        cb(true)
      }
    },
    tabs: {
      query(_q: chrome.tabs.QueryInfo, cb: (tabs: chrome.tabs.Tab[]) => void) {
        cb([
          { id: 1, title: 'Extensions', url: 'chrome://extensions' } as chrome.tabs.Tab,
          { id: 2, title: 'Curator Docs', url: 'https://docs.curator.test' } as chrome.tabs.Tab
        ])
      }
    }
  }

  try {
    const savePromise = saveCurrentWindowTabsToSessionsRoot(
      { folderTitle: 'Newtab Window Snapshot' },
      {
        getBookmarkTree: async () => {
          treeReads += 1
          return [{ id: '0', title: '', children: [{ id: '1', title: 'Bar', children: [] }, { id: '2', title: 'Other', children: [] }] }]
        },
        createBookmark: async (details) => {
          const id = String(++seq)
          created.push({ id, ...details })
          return { id, title: details.title }
        },
        removeBookmark: async () => undefined
      }
    )
    assert.equal(requestSync, true)
    assert.equal(treeReads, 0, 'getBookmarkTree must not run synchronously before permission grant')
    const summary = await savePromise
    assert.equal(treeReads, 1)
    assert.equal(summary.savedCount, 1)
    assert.equal(summary.skippedCount, 1)
    assert.equal(created[0].title, TAB_SESSIONS_ROOT_FOLDER_TITLE)
    assert.equal(created[0].parentId, '2')
    assert.equal(created[1].title, 'Newtab Window Snapshot')
    assert.equal(created[1].parentId, created[0].id)
    assert.equal(created[2].parentId, created[1].id)
  } finally {
    if (originalChrome === undefined) delete (globalThis as { chrome?: unknown }).chrome
    else (globalThis as { chrome?: unknown }).chrome = originalChrome
  }
})

function createStatefulMockBookmarkTree() {
  let nextId = 10
  type MockNode = { id: string; parentId?: string; title: string; url?: string; children?: MockNode[] }
  const tree: MockNode[] = [
    {
      id: '0',
      title: '',
      children: [
        { id: '1', parentId: '0', title: 'Bookmarks Bar', children: [] },
        { id: '2', parentId: '0', title: 'Other Bookmarks', children: [] }
      ]
    }
  ]
  const findNode = (nodes: MockNode[], id: string): MockNode | null => {
    for (const node of nodes) {
      if (node.id === id) return node
      if (node.children) {
        const hit = findNode(node.children, id)
        if (hit) return hit
      }
    }
    return null
  }
  return {
    tree,
    findNode: (id: string) => findNode(tree, id),
    getBookmarkTree: async () => structuredClone(tree),
    createBookmark: async (details: { parentId?: string; title: string; url?: string }) => {
      const parentId = details.parentId || '2'
      const parent = findNode(tree, parentId)
      if (!parent || !parent.children) {
        throw new Error(`Parent folder not found: ${parentId}`)
      }
      const id = String(++nextId)
      const node: MockNode = details.url
        ? { id, parentId, title: details.title, url: details.url }
        : { id, parentId, title: details.title, children: [] }
      parent.children.push(node)
      return { id, title: node.title }
    },
    removeBookmark: async (id: string) => {
      const node = findNode(tree, id)
      if (!node) throw new Error(`Can't find bookmark for id ${id}`)
      if (node.children && node.children.length > 0) throw new Error('Cannot remove non-empty folder')
      const parent = node.parentId ? findNode(tree, node.parentId) : null
      if (parent?.children) {
        parent.children = parent.children.filter((c) => c.id !== id)
      }
    },
    removeTreeDirect: (id: string) => {
      const node = findNode(tree, id)
      if (!node) return
      const parent = node.parentId ? findNode(tree, node.parentId) : null
      if (parent?.children) {
        parent.children = parent.children.filter((c) => c.id !== id)
      }
    }
  }
}

test('R5-3 R1-Fix1: empty folder rollback never falls back to recursive removeTree and preserves concurrent user bookmarks', async () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome
  const originalWarn = console.warn
  const warnings: unknown[][] = []
  console.warn = (...args: unknown[]) => warnings.push(args)

  try {
    // 1A. Only chrome.bookmarks.removeTree exists (no remove): user bookmark added into newly created root is NEVER deleted
    const mock = createStatefulMockBookmarkTree()
    let removeTreeCalls = 0
    ;(globalThis as { chrome?: unknown }).chrome = {
      runtime: {},
      bookmarks: {
        getTree: async () => mock.getBookmarkTree(),
        removeTree: async () => {
          removeTreeCalls += 1
        }
      }
    }
    await assert.rejects(
      () =>
        saveWindowTabsToFolder(
          {
            useTabSessionsRoot: true,
            folderTitle: 'No RemoveTree Fallback',
            tabs: [{ title: 'Docs', url: 'https://docs.example.test' }]
          },
          {
            getBookmarkTree: async () => mock.getBookmarkTree(),
            createBookmark: async (details) => {
              if (!details.url && details.title === TAB_SESSIONS_ROOT_FOLDER_TITLE) {
                const root = await mock.createBookmark(details)
                // User concurrently saves a bookmark into newly created root before rollback!
                await mock.createBookmark({ parentId: root.id, title: 'User Saved', url: 'https://user.example.test' })
                return root
              }
              throw new Error('session folder failed')
            }
          }
        ),
      { message: 'session folder failed' }
    )
    assert.equal(removeTreeCalls, 0, 'must never invoke recursive removeTree')
    const otherChildren = mock.findNode('2')!.children!
    assert.equal(otherChildren.length, 1)
    assert.equal(otherChildren[0].children![0].title, 'User Saved')

    // 1B. Only chrome.bookmarks.removeTree exists and root IS still empty -> refuses removeTree, logs [Curator], names residual root
    const mockEmpty = createStatefulMockBookmarkTree()
    ;(globalThis as { chrome?: unknown }).chrome = {
      runtime: {},
      bookmarks: {
        getTree: async () => mockEmpty.getBookmarkTree(),
        removeTree: async () => {
          removeTreeCalls += 1
        }
      }
    }
    warnings.length = 0
    await assert.rejects(
      () =>
        saveWindowTabsToFolder(
          {
            useTabSessionsRoot: true,
            folderTitle: 'Truly Empty No Remove',
            tabs: [{ title: 'Docs', url: 'https://docs.example.test' }]
          },
          {
            getBookmarkTree: async () => mockEmpty.getBookmarkTree(),
            createBookmark: async (details) => {
              if (!details.url && details.title === TAB_SESSIONS_ROOT_FOLDER_TITLE) {
                return mockEmpty.createBookmark(details)
              }
              throw new Error('session create rejected')
            }
          }
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error)
        assert.match(err.message, /session create rejected/)
        assert.match(err.message, /标签页快照/)
        return true
      }
    )
    assert.equal(removeTreeCalls, 0)
    assert.ok(warnings.some((args) => String(args[0]).includes('[Curator]') && String(args[0]).includes('标签页快照')))

    // 1C. restoreDeletedTabSessionSubtree never recursively deletes concurrent user bookmark inside recreated folder
    const mockRestore = createStatefulMockBookmarkTree()
    let restoreRemoveTreeCalls = 0
    const snap = captureTabSessionSubtreeSnapshot(
      {
        id: 'old-sess',
        parentId: '2',
        title: 'Restored Session',
        children: [{ id: 'old-bm', title: 'Old', url: 'https://old.example.test' }]
      },
      { inSnapshotRoot: false }
    )
    await assert.rejects(
      () =>
        restoreDeletedTabSessionSubtree(snap, {
          getBookmarkTree: mockRestore.getBookmarkTree,
          createBookmark: async (details) => {
            if (!details.url) {
              const folder = await mockRestore.createBookmark(details)
              // User concurrently drops a bookmark into the recreated session folder
              await mockRestore.createBookmark({ parentId: folder.id, title: 'Concurrent Bookmark', url: 'https://concurrent.example.test' })
              return folder
            }
            throw new Error('child restore failed')
          },
          removeBookmark: mockRestore.removeBookmark,
          removeBookmarkTree: async () => {
            restoreRemoveTreeCalls += 1
          }
        }),
      /无法恢复该快照中的任何书签或分组/
    )
    assert.equal(restoreRemoveTreeCalls, 0)
    const restoredOther = mockRestore.findNode('2')!.children!
    assert.equal(restoredOther.length, 1)
    assert.equal(restoredOther[0].children![0].title, 'Concurrent Bookmark')
  } finally {
    console.warn = originalWarn
    if (originalChrome === undefined) delete (globalThis as { chrome?: unknown }).chrome
    else (globalThis as { chrome?: unknown }).chrome = originalChrome
  }
})

test('R5-3 R1-Fix2: concurrent first saves share one 标签页快照 root and failure in A never breaks B', async () => {
  // 2A. Concurrent Promise.all on clean tree creates ONLY ONE root and puts both sessions under it
  {
    const mock = createStatefulMockBookmarkTree()
    const [resA, resB] = await Promise.all([
      saveWindowTabsToFolder(
        {
          useTabSessionsRoot: true,
          folderTitle: 'Session A',
          tabs: [{ title: 'A1', url: 'https://a1.example.test' }]
        },
        {
          getBookmarkTree: async () => {
            await new Promise((r) => setTimeout(r, 5))
            return mock.getBookmarkTree()
          },
          createBookmark: mock.createBookmark,
          removeBookmark: mock.removeBookmark
        }
      ),
      saveWindowTabsToFolder(
        {
          useTabSessionsRoot: true,
          folderTitle: 'Session B',
          tabs: [{ title: 'B1', url: 'https://b1.example.test' }]
        },
        {
          getBookmarkTree: async () => {
            await new Promise((r) => setTimeout(r, 5))
            return mock.getBookmarkTree()
          },
          createBookmark: mock.createBookmark,
          removeBookmark: mock.removeBookmark
        }
      )
    ])
    const roots = mock.findNode('2')!.children!
    assert.equal(roots.length, 1, 'must create only one 标签页快照 root')
    assert.equal(roots[0].title, TAB_SESSIONS_ROOT_FOLDER_TITLE)
    const sessionIds = roots[0].children!.map((c) => c.id).sort()
    assert.deepEqual(sessionIds, [resA.folderId, resB.folderId].sort())
  }

  // 2B. Concurrent A fails creating Session A after creating root while B also saves -> B succeeds without Parent folder not found
  {
    const mock = createStatefulMockBookmarkTree()
    const promiseA = saveWindowTabsToFolder(
      {
        useTabSessionsRoot: true,
        folderTitle: 'Failing Session A',
        tabs: [{ title: 'A1', url: 'https://a1.example.test' }]
      },
      {
        getBookmarkTree: mock.getBookmarkTree,
        createBookmark: async (details) => {
          if (details.title === 'Failing Session A') {
            await new Promise((r) => setTimeout(r, 5))
            throw new Error('session A create denied')
          }
          return mock.createBookmark(details)
        },
        removeBookmark: mock.removeBookmark
      }
    )
    const promiseB = saveWindowTabsToFolder(
      {
        useTabSessionsRoot: true,
        folderTitle: 'Healthy Session B',
        tabs: [{ title: 'B1', url: 'https://b1.example.test' }]
      },
      {
        getBookmarkTree: mock.getBookmarkTree,
        createBookmark: mock.createBookmark,
        removeBookmark: mock.removeBookmark
      }
    )

    const [settledA, settledB] = await Promise.allSettled([promiseA, promiseB])
    assert.equal(settledA.status, 'rejected')
    assert.equal(settledB.status, 'fulfilled')
    const roots = mock.findNode('2')!.children!
    assert.equal(roots.length, 1)
    assert.equal(roots[0].children!.length, 1)
    assert.equal(roots[0].children![0].title, 'Healthy Session B')
  }
})

test('R5-3 R1-Fix3: externally removed empty group or session folder does not leave empty parent folders behind', async () => {
  // 3A. External actor deletes empty group folder before 1st bookmark -> rollback cleans empty Session AND newly created empty Root
  {
    const mock = createStatefulMockBookmarkTree()
    await assert.rejects(
      () =>
        saveWindowTabsToFolder(
          {
            useTabSessionsRoot: true,
            folderTitle: 'External Group Del Session',
            tabs: [{ title: 'G1', url: 'https://g1.example.test', groupId: 3 }],
            tabGroups: [{ id: 3, title: 'Work' }]
          },
          {
            getBookmarkTree: mock.getBookmarkTree,
            createBookmark: async (details) => {
              if (!details.url && details.title === 'Work') {
                const grp = await mock.createBookmark(details)
                // External actor deletes empty 'Work' before 1st bookmark creation
                await mock.removeBookmark(grp.id)
                return grp
              }
              return mock.createBookmark(details)
            },
            removeBookmark: mock.removeBookmark
          }
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error)
        assert.match(err.message, /Parent folder not found/)
        assert.doesNotMatch(err.message, /未能清理空目录/)
        assert.doesNotMatch(err.message, /Work/)
        return true
      }
    )
    assert.equal(mock.findNode('2')!.children!.length, 0, 'no empty root or session should remain')
  }

  // 3B. External actor deletes empty Session (and its child group) -> rollback still cleans newly created empty Root
  {
    const mock = createStatefulMockBookmarkTree()
    let sessionId = ''
    await assert.rejects(
      () =>
        saveWindowTabsToFolder(
          {
            useTabSessionsRoot: true,
            folderTitle: 'External Session Del',
            tabs: [{ title: 'G1', url: 'https://g1.example.test', groupId: 4 }],
            tabGroups: [{ id: 4, title: 'Docs' }]
          },
          {
            getBookmarkTree: mock.getBookmarkTree,
            createBookmark: async (details) => {
              if (!details.url && details.title === 'External Session Del') {
                const sess = await mock.createBookmark(details)
                sessionId = sess.id
                return sess
              }
              if (!details.url && details.title === 'Docs') {
                const grp = await mock.createBookmark(details)
                // External actor removes entire empty Session (taking Docs with it)
                mock.removeTreeDirect(sessionId)
                return grp
              }
              return mock.createBookmark(details)
            },
            removeBookmark: mock.removeBookmark
          }
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error)
        assert.match(err.message, /Parent folder not found/)
        assert.doesNotMatch(err.message, /未能清理空目录/)
        return true
      }
    )
    assert.equal(mock.findNode('2')!.children!.length, 0, 'newly created empty root must be cleaned')
  }
})

test('R5-3 R2-Fix1: two concurrent saves sharing a newly created root reclaim it when the last zero-write caller exits (and preserve pre-existing or graduated roots)', async () => {
  // 1A. Clean tree -> A creates root 11 + Session A, B joins root 11 + Session B -> A fails first, then B fails -> root 11 reclaimed!
  {
    const mock = createStatefulMockBookmarkTree()
    let releaseA!: () => void
    let releaseB!: () => void
    let bothReachedBookmarkWrite!: () => void
    let waitingCount = 0
    const bothReady = new Promise<void>((resolve) => {
      bothReachedBookmarkWrite = resolve
    })
    const gateA = new Promise<void>((resolve) => { releaseA = resolve })
    const gateB = new Promise<void>((resolve) => { releaseB = resolve })

    const makeCreate = (label: 'A' | 'B') => async (details: { parentId?: string; title: string; url?: string }) => {
      if (details.url) {
        waitingCount += 1
        if (waitingCount === 2) bothReachedBookmarkWrite()
        await (label === 'A' ? gateA : gateB)
        throw new Error(`first bookmark ${label} denied`)
      }
      return mock.createBookmark(details)
    }

    const pA = saveWindowTabsToFolder(
      { useTabSessionsRoot: true, folderTitle: 'Shared A', tabs: [{ title: 'A', url: 'https://a.example.test' }] },
      { getBookmarkTree: mock.getBookmarkTree, createBookmark: makeCreate('A'), removeBookmark: mock.removeBookmark }
    )
    const pB = saveWindowTabsToFolder(
      { useTabSessionsRoot: true, folderTitle: 'Shared B', tabs: [{ title: 'B', url: 'https://b.example.test' }] },
      { getBookmarkTree: mock.getBookmarkTree, createBookmark: makeCreate('B'), removeBookmark: mock.removeBookmark }
    )

    await bothReady
    assert.equal(mock.findNode('2')!.children!.length, 1, 'A and B must share 1 provisional root')
    assert.equal(mock.findNode('2')!.children![0].children!.length, 2, 'Both sessions created under shared root')

    // Reject A first: Session A deleted, root stays because B still holds a claim + Session B
    releaseA()
    await assert.rejects(() => pA, { message: 'first bookmark A denied' })
    assert.equal(mock.findNode('2')!.children!.length, 1)
    assert.equal(mock.findNode('2')!.children![0].children!.length, 1)

    // Reject B second: Session B deleted AND shared provisional root 11 is now reclaimed!
    releaseB()
    await assert.rejects(() => pB, { message: 'first bookmark B denied' })
    assert.equal(mock.findNode('2')!.children!.length, 0, 'empty shared provisional root must be reclaimed by last exiting caller')
  }

  // 1B. Pre-existing root is NEVER deleted even if both A and B fail with 0 bookmarks
  {
    const mock = createStatefulMockBookmarkTree()
    await mock.createBookmark({ parentId: '2', title: TAB_SESSIONS_ROOT_FOLDER_TITLE })
    const failCreate = async (details: { parentId?: string; title: string; url?: string }) => {
      if (details.url) throw new Error('write failed')
      return mock.createBookmark(details)
    }
    const [rA, rB] = await Promise.allSettled([
      saveWindowTabsToFolder(
        { useTabSessionsRoot: true, folderTitle: 'Pre A', tabs: [{ title: 'A', url: 'https://a.example.test' }] },
        { getBookmarkTree: mock.getBookmarkTree, createBookmark: failCreate, removeBookmark: mock.removeBookmark }
      ),
      saveWindowTabsToFolder(
        { useTabSessionsRoot: true, folderTitle: 'Pre B', tabs: [{ title: 'B', url: 'https://b.example.test' }] },
        { getBookmarkTree: mock.getBookmarkTree, createBookmark: failCreate, removeBookmark: mock.removeBookmark }
      )
    ])
    assert.equal(rA.status, 'rejected')
    assert.equal(rB.status, 'rejected')
    assert.equal(mock.findNode('2')!.children!.length, 1, 'pre-existing root must never be deleted')
    assert.equal(mock.findNode('2')!.children![0].children!.length, 0)
  }

  // 1C. When A succeeds and graduates the shared new root, B failing later never deletes it
  {
    const mock = createStatefulMockBookmarkTree()
    let releaseB!: () => void
    const gateB = new Promise<void>((resolve) => { releaseB = resolve })
    const pA = saveWindowTabsToFolder(
      { useTabSessionsRoot: true, folderTitle: 'Grad A', tabs: [{ title: 'A', url: 'https://a.example.test' }] },
      { getBookmarkTree: mock.getBookmarkTree, createBookmark: mock.createBookmark, removeBookmark: mock.removeBookmark }
    )
    const pB = saveWindowTabsToFolder(
      { useTabSessionsRoot: true, folderTitle: 'Fail B', tabs: [{ title: 'B', url: 'https://b.example.test' }] },
      {
        getBookmarkTree: mock.getBookmarkTree,
        createBookmark: async (details) => {
          if (details.url) {
            await gateB
            throw new Error('B denied')
          }
          return mock.createBookmark(details)
        },
        removeBookmark: mock.removeBookmark
      }
    )
    const resA = await pA
    releaseB()
    await assert.rejects(() => pB, { message: 'B denied' })
    const roots = mock.findNode('2')!.children!
    assert.equal(roots.length, 1)
    assert.deepEqual(roots[0].children!.map((c) => c.id), [resA.folderId])
  }
})

test('R5-3 R2-Fix2: rename moveSessionFolderIntoSessionsRoot and recycle restore ensureTabSessionsRootForRecycleRestore coordinate on the same root lock', async () => {
  // 2A. Rename legacy bar snapshot + concurrent New Tab save share ONE single root
  {
    const mock = createStatefulMockBookmarkTree()
    const legacy = await mock.createBookmark({ parentId: '1', title: '标签页快照 2026-01-01 10:00' })
    await mock.createBookmark({ parentId: legacy.id, title: 'Legacy Link', url: 'https://legacy.example.test' })

    let releaseNewtabTree!: () => void
    const newtabTreeGate = new Promise<void>((resolve) => { releaseNewtabTree = resolve })
    let newtabTreeEntered!: () => void
    const enteredPromise = new Promise<void>((resolve) => { newtabTreeEntered = resolve })

    const pNewtab = saveWindowTabsToFolder(
      { useTabSessionsRoot: true, folderTitle: 'Newtab Snap', tabs: [{ title: 'N1', url: 'https://n1.example.test' }] },
      {
        getBookmarkTree: async () => {
          newtabTreeEntered()
          await newtabTreeGate
          return mock.getBookmarkTree()
        },
        createBookmark: mock.createBookmark,
        removeBookmark: mock.removeBookmark
      }
    )

    await enteredPromise
    const pRenameMove = moveSessionFolderIntoSessionsRoot(
      { folderId: legacy.id, currentParentId: '1' },
      {
        getBookmarkTree: mock.getBookmarkTree,
        createBookmark: mock.createBookmark,
        moveBookmark: async (bookmarkId, parentId) => {
          const node = mock.findNode(bookmarkId)!
          const oldParent = mock.findNode(node.parentId!)!
          oldParent.children = oldParent.children!.filter((c) => c.id !== bookmarkId)
          node.parentId = parentId
          mock.findNode(parentId)!.children!.push(node)
        },
        removeBookmark: mock.removeBookmark
      }
    )

    // Let rename attempt to acquire lock while New Tab holds it, then release New Tab
    await new Promise((r) => setTimeout(r, 15))
    releaseNewtabTree()
    const [newtabRes, moved] = await Promise.all([pNewtab, pRenameMove])
    assert.equal(moved, true)
    const roots = mock.findNode('2')!.children!
    assert.equal(roots.length, 1, 'Rename + New Tab save must create ONLY ONE root')
    assert.equal(roots[0].children!.length, 2)
    assert.deepEqual(
      roots[0].children!.map((c) => c.id).sort(),
      [legacy.id, newtabRes.folderId].sort()
    )
  }

  // 2B. Recycle restore missing parent + concurrent save share ONE root and rollback empty root if recycle restore fails
  {
    const mock = createStatefulMockBookmarkTree()
    const ensured = await ensureTabSessionsRootForRecycleRestore('missing-root-99', {
      getBookmarkTree: mock.getBookmarkTree,
      createBookmark: mock.createBookmark
    })
    assert.equal(ensured.replacedParentId, true)
    assert.ok(ensured.provisionalClaim)
    assert.equal(mock.findNode('2')!.children!.length, 1)

    // Roll back provisional root when restoreFolderTreeFromUndo fails before creating anything
    const cleanup = await rollbackTabSessionsRootClaim(ensured.provisionalClaim, {
      removeBookmark: mock.removeBookmark,
      getBookmarkTree: mock.getBookmarkTree
    })
    assert.equal(cleanup.status, 'cleaned')
    assert.equal(mock.findNode('2')!.children!.length, 0)
  }
})

test('R5-3 R2-Fix3: lock acquisition rejection during root rollback preserves original write error, logs [Curator], and names residual root + reason', async () => {
  const mock = createStatefulMockBookmarkTree()
  const originalLocks = navigator.locks
  const originalWarn = console.warn
  const warnings: unknown[][] = []
  console.warn = (...args: unknown[]) => warnings.push(args)

  let lockCallCount = 0
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request(name: string, optionsOrCb: unknown, maybeCb?: unknown) {
        lockCallCount += 1
        if (lockCallCount === 2) {
          return Promise.reject(new Error('root cleanup lock unavailable'))
        }
        const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb
        return (cb as (lock: unknown) => unknown)({ name })
      }
    }
  })

  try {
    await assert.rejects(
      () =>
        saveWindowTabsToFolder(
          {
            useTabSessionsRoot: true,
            folderTitle: 'Lock Fail Session',
            tabs: [{ title: 'A', url: 'https://a.example.test' }]
          },
          {
            getBookmarkTree: mock.getBookmarkTree,
            createBookmark: async (details) => {
              if (details.url) throw new Error('first bookmark denied')
              return mock.createBookmark(details)
            },
            removeBookmark: mock.removeBookmark
          }
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error)
        assert.match(err.message, /first bookmark denied/)
        assert.match(err.message, /标签页快照/)
        assert.match(err.message, /root cleanup lock unavailable/)
        return true
      }
    )
    assert.ok(
      warnings.some((args) => String(args[0]).includes('[Curator]') && String(args[0]).includes('标签页快照')),
      'must emit [Curator] warning naming residual root'
    )
    // Root still exists empty because lock was unavailable
    assert.equal(mock.findNode('2')!.children!.length, 1)
    assert.equal(mock.findNode('2')!.children![0].children!.length, 0)
  } finally {
    console.warn = originalWarn
    Object.defineProperty(navigator, 'locks', { configurable: true, value: originalLocks })
  }
})

test('R5-3 R2-Fix4: restoreDeletedTabSessionSubtree rolls back empty group chain and newly created root when all URLs fail', async () => {
  const mock = createStatefulMockBookmarkTree()
  const snap = captureTabSessionSubtreeSnapshot(
    {
      id: 'deleted-sess',
      parentId: 'missing-root',
      title: 'Undo Session',
      children: [
        {
          id: 'deleted-grp',
          title: 'Group',
          children: [{ id: 'deleted-bm', title: 'Only Link', url: 'https://only.example.test' }]
        }
      ]
    },
    { inSnapshotRoot: true }
  )

  await assert.rejects(
    () =>
      restoreDeletedTabSessionSubtree(snap, {
        getBookmarkTree: mock.getBookmarkTree,
        createBookmark: async (details) => {
          if (details.url) throw new Error('url restore rejected')
          return mock.createBookmark(details)
        },
        removeBookmark: mock.removeBookmark
      }),
    /无法恢复该快照中的任何书签或分组/
  )

  assert.equal(mock.findNode('2')!.children!.length, 0, 'empty root, session, and group chain must all be rolled back')
})


function createIsolatedPageMemorySlot() {
  const symbols = [
    Symbol.for('curator:tab-sessions-provisional-state-v2'),
    Symbol.for('curator:tab-sessions-abandoned-claims'),
    Symbol.for('curator:tab-sessions-claim-leases'),
    Symbol.for('curator:tab-sessions-root-lock-queue')
  ]
  const snapshot = new Map<symbol, unknown>()
  const holder = globalThis as Record<symbol, unknown>
  return {
    activate() {
      const prev = new Map<symbol, unknown>()
      for (const sym of symbols) {
        prev.set(sym, holder[sym])
        if (snapshot.has(sym)) {
          holder[sym] = snapshot.get(sym)
        } else {
          delete holder[sym]
        }
      }
      return () => {
        for (const sym of symbols) {
          if (holder[sym] !== undefined) {
            snapshot.set(sym, holder[sym])
          } else {
            snapshot.delete(sym)
          }
          const oldVal = prev.get(sym)
          if (oldVal !== undefined) {
            holder[sym] = oldVal
          } else {
            delete holder[sym]
          }
        }
      }
    }
  }
}

function createMockStorageArea(options: { failSet?: () => string | null } = {}) {
  const store: Record<string, unknown> = {}
  return {
    store,
    area: {
      get(keys: string[], cb?: (items: Record<string, unknown>) => void) {
        const out: Record<string, unknown> = {}
        for (const k of keys) {
          if (Object.prototype.hasOwnProperty.call(store, k)) {
            out[k] = structuredClone(store[k])
          }
        }
        if (cb) {
          cb(out)
          return undefined
        }
        return Promise.resolve(out)
      },
      set(items: Record<string, unknown>, cb?: () => void) {
        const errMsg = options.failSet?.() ?? null
        if (errMsg) {
          ;(globalThis as { chrome?: { runtime?: { lastError?: { message: string } } } }).chrome!.runtime = {
            lastError: { message: errMsg }
          }
          try {
            if (cb) {
              cb()
              return undefined
            }
            return Promise.reject(new Error(errMsg))
          } finally {
            ;(globalThis as { chrome?: { runtime?: { lastError?: { message: string } } } }).chrome!.runtime = {}
          }
        }
        for (const [k, v] of Object.entries(items)) {
          store[k] = structuredClone(v)
        }
        if (cb) {
          cb()
          return undefined
        }
        return Promise.resolve()
      }
    }
  }
}

function createSharedMockWebLocks() {
  const held = new Map<string, { name: string; mode: LockMode }>()
  let exclusiveTail = Promise.resolve()
  let failNextExclusiveError: string | null = null
  return {
    setFailNextExclusive(msg: string | null) {
      failNextExclusiveError = msg
    },
    locks: {
      request(name: string, optionsOrCb: unknown, maybeCb?: unknown) {
        const mode: LockMode =
          typeof optionsOrCb === 'object' && optionsOrCb !== null && 'mode' in optionsOrCb
            ? ((optionsOrCb as { mode?: LockMode }).mode ?? 'exclusive')
            : 'exclusive'
        const cb = (typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb) as (lock: {
          name: string
          mode: LockMode
        }) => unknown
        if (mode === 'shared') {
          const key = `${name}#${Math.random()}`
          held.set(key, { name, mode })
          return Promise.resolve()
            .then(() => cb({ name, mode }))
            .finally(() => {
              held.delete(key)
            })
        }
        if (failNextExclusiveError) {
          const msg = failNextExclusiveError
          failNextExclusiveError = null
          return Promise.reject(new Error(msg))
        }
        const prev = exclusiveTail
        let release!: () => void
        exclusiveTail = new Promise<void>((r) => {
          release = r
        })
        return prev.then(async () => {
          const key = `${name}#excl`
          held.set(key, { name, mode })
          try {
            return await cb({ name, mode })
          } finally {
            held.delete(key)
            release()
          }
        })
      },
      async query() {
        return { held: [...held.values()], pending: [] }
      }
    }
  }
}

test('R5-3 R3-Fix1: active saves lasting longer than 5 minutes still reclaim empty provisional root on zero-write failure', async () => {
  const originalNow = Date.now
  const originalWarn = console.warn
  const originalChrome = globalThis.chrome
  const warnings: unknown[][] = []
  console.warn = (...args: unknown[]) => warnings.push(args)
  let fakeNow = 1_700_000_000_000
  Date.now = () => fakeNow

  const sharedSession = createMockStorageArea()
  ;(globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {},
    storage: { session: sharedSession.area }
  }

  try {
    // 1A: Single active save paused 300_001ms before first bookmark failure
    {
      const mock = createStatefulMockBookmarkTree()
      let releaseFirstBookmark!: () => void
      let enteredFirstBookmark!: () => void
      const atBookmark = new Promise<void>((r) => {
        enteredFirstBookmark = r
      })
      const bookmarkGate = new Promise<void>((r) => {
        releaseFirstBookmark = r
      })

      const savePromise = saveWindowTabsToFolder(
        {
          useTabSessionsRoot: true,
          folderTitle: 'Long Save Single',
          tabs: [{ title: 'A', url: 'https://slow-single.example.test' }]
        },
        {
          getBookmarkTree: mock.getBookmarkTree,
          createBookmark: async (details) => {
            if (details.url) {
              enteredFirstBookmark()
              await bookmarkGate
              throw new Error('slow bookmark failed')
            }
            return mock.createBookmark(details)
          },
          removeBookmark: mock.removeBookmark
        }
      )

      await atBookmark
      fakeNow += 300_001
      releaseFirstBookmark()
      await assert.rejects(() => savePromise, { message: 'slow bookmark failed' })
      assert.equal(mock.findNode('2')!.children!.length, 0, 'empty root must be reclaimed after >5min pause')
      assert.equal(warnings.length, 0)
    }

    // 1B: Two independent pages — B joins at 299s, both fail at 300.001s
    {
      const mock = createStatefulMockBookmarkTree()
      const pageA = createIsolatedPageMemorySlot()
      const pageB = createIsolatedPageMemorySlot()
      let rejectA!: (err: Error) => void
      let rejectB!: (err: Error) => void
      let readyA!: () => void
      let readyB!: () => void
      const waitReadyA = new Promise<void>((r) => {
        readyA = r
      })
      const waitReadyB = new Promise<void>((r) => {
        readyB = r
      })
      const gateA = new Promise<never>((_r, rej) => {
        rejectA = rej
      })
      const gateB = new Promise<never>((_r, rej) => {
        rejectB = rej
      })

      const restoreA1 = pageA.activate()
      const pA = saveWindowTabsToFolder(
        { useTabSessionsRoot: true, folderTitle: 'Slow A', tabs: [{ title: 'A', url: 'https://a.example.test' }] },
        {
          getBookmarkTree: mock.getBookmarkTree,
          createBookmark: async (d) => {
            if (d.url) {
              readyA()
              return gateA
            }
            return mock.createBookmark(d)
          },
          removeBookmark: mock.removeBookmark
        }
      )
      await waitReadyA
      restoreA1()

      fakeNow += 299_000
      const restoreB1 = pageB.activate()
      const pB = saveWindowTabsToFolder(
        { useTabSessionsRoot: true, folderTitle: 'Slow B', tabs: [{ title: 'B', url: 'https://b.example.test' }] },
        {
          getBookmarkTree: mock.getBookmarkTree,
          createBookmark: async (d) => {
            if (d.url) {
              readyB()
              return gateB
            }
            return mock.createBookmark(d)
          },
          removeBookmark: mock.removeBookmark
        }
      )
      await waitReadyB
      restoreB1()

      fakeNow += 1_001
      const restoreA2 = pageA.activate()
      rejectA(new Error('slow A failed'))
      await assert.rejects(() => pA, { message: 'slow A failed' })
      restoreA2()
      assert.equal(mock.findNode('2')!.children!.length, 1, 'root stays alive while B is still active')

      const restoreB2 = pageB.activate()
      rejectB(new Error('slow B failed'))
      await assert.rejects(() => pB, { message: 'slow B failed' })
      restoreB2()
      assert.equal(mock.findNode('2')!.children!.length, 0, 'root reclaimed after both >5min saves fail')
      assert.equal(warnings.length, 0)
    }
  } finally {
    Date.now = originalNow
    console.warn = originalWarn
    ;(globalThis as unknown as { chrome: unknown }).chrome = originalChrome
  }
})

test('R5-3 R3-Fix2: storage.session.set failure preserves cross-page root ownership and never deletes a graduated root', async () => {
  const originalChrome = globalThis.chrome
  const originalLocks = navigator.locks

  try {
    // 2A: Single chrome.storage.session.set lastError on A root creation (no local, no locks.query)
    //     Immediate retry persists A claim -> both A->B and B->A zero-write failures reclaim empty root
    for (const order of ['AB', 'BA'] as const) {
      let failOnce = true
      const sharedSession = createMockStorageArea({
        failSet: () => {
          if (failOnce) {
            failOnce = false
            return 'transient session quota'
          }
          return null
        }
      })
      ;(globalThis as unknown as { chrome: unknown }).chrome = {
        runtime: {},
        storage: { session: sharedSession.area }
      }
      const mock = createStatefulMockBookmarkTree()
      const pageA = createIsolatedPageMemorySlot()
      const pageB = createIsolatedPageMemorySlot()
      let readyA!: () => void
      let readyB!: () => void
      let rejectA!: (e: Error) => void
      let rejectB!: (e: Error) => void
      const waitA = new Promise<void>((r) => {
        readyA = r
      })
      const waitB = new Promise<void>((r) => {
        readyB = r
      })
      const gateA = new Promise<never>((_r, rej) => {
        rejectA = rej
      })
      const gateB = new Promise<never>((_r, rej) => {
        rejectB = rej
      })

      const rA1 = pageA.activate()
      const pA = saveWindowTabsToFolder(
        { useTabSessionsRoot: true, folderTitle: 'Session A', tabs: [{ title: 'A', url: 'https://a.example.test' }] },
        {
          getBookmarkTree: mock.getBookmarkTree,
          createBookmark: async (d) => (d.url ? (readyA(), gateA) : mock.createBookmark(d)),
          removeBookmark: mock.removeBookmark
        }
      )
      await waitA
      rA1()

      const rB1 = pageB.activate()
      const pB = saveWindowTabsToFolder(
        { useTabSessionsRoot: true, folderTitle: 'Session B', tabs: [{ title: 'B', url: 'https://b.example.test' }] },
        {
          getBookmarkTree: mock.getBookmarkTree,
          createBookmark: async (d) => (d.url ? (readyB(), gateB) : mock.createBookmark(d)),
          removeBookmark: mock.removeBookmark
        }
      )
      await waitB
      rB1()

      if (order === 'AB') {
        const rA2 = pageA.activate()
        rejectA(new Error('A fail'))
        await assert.rejects(() => pA, { message: 'A fail' })
        rA2()
        assert.equal(mock.findNode('2')!.children!.length, 1)

        const rB2 = pageB.activate()
        rejectB(new Error('B fail'))
        await assert.rejects(() => pB, { message: 'B fail' })
        rB2()
      } else {
        const rB2 = pageB.activate()
        rejectB(new Error('B fail'))
        await assert.rejects(() => pB, { message: 'B fail' })
        rB2()
        assert.equal(mock.findNode('2')!.children!.length, 1)

        const rA2 = pageA.activate()
        rejectA(new Error('A fail'))
        await assert.rejects(() => pA, { message: 'A fail' })
        rA2()
      }
      assert.equal(mock.findNode('2')!.children!.length, 0, `order ${order} must reclaim empty root`)
    }

    // 2B: Persistent session.set failure during A's create + NO local + NO locks.query (reverse control):
    //     B succeeds (provisionalClaim === null), moves its session out, then A fails -> graduated root MUST NOT be deleted!
    {
      let blockSessionSet = true
      const sharedSession = createMockStorageArea({
        failSet: () => (blockSessionSet ? 'session set blocked' : null)
      })
      ;(globalThis as unknown as { chrome: unknown }).chrome = {
        runtime: {},
        storage: { session: sharedSession.area }
      }
      const mock = createStatefulMockBookmarkTree()
      const pageA = createIsolatedPageMemorySlot()
      const pageB = createIsolatedPageMemorySlot()
      let readyA!: () => void
      let rejectA!: (e: Error) => void
      const waitA = new Promise<void>((r) => {
        readyA = r
      })
      const gateA = new Promise<never>((_r, rej) => {
        rejectA = rej
      })

      const rA1 = pageA.activate()
      const pA = saveWindowTabsToFolder(
        { useTabSessionsRoot: true, folderTitle: 'Failing A', tabs: [{ title: 'A', url: 'https://a.example.test' }] },
        {
          getBookmarkTree: mock.getBookmarkTree,
          createBookmark: async (d) => (d.url ? (readyA(), gateA) : mock.createBookmark(d)),
          removeBookmark: mock.removeBookmark
        }
      )
      await waitA
      rA1()

      // Storage recovers before B confirms; B has provisionalClaim === null because A's writes failed
      blockSessionSet = false
      const rB1 = pageB.activate()
      const resB = await saveWindowTabsToFolder(
        { useTabSessionsRoot: true, folderTitle: 'Graduating B', tabs: [{ title: 'B', url: 'https://b.example.test' }] },
        {
          getBookmarkTree: mock.getBookmarkTree,
          createBookmark: mock.createBookmark,
          removeBookmark: mock.removeBookmark
        }
      )
      rB1()

      // Move B's session out of the root so root is currently empty except for A's session
      const rootNode = mock.findNode('2')!.children![0]
      const bIdx = rootNode.children!.findIndex((c) => c.id === resB.folderId)
      assert.ok(bIdx >= 0)
      const [movedSession] = rootNode.children!.splice(bIdx, 1)
      movedSession.parentId = '1'
      mock.findNode('1')!.children!.push(movedSession)

      // Now A fails and deletes its own session, leaving root empty — MUST preserve graduated root!
      const rA2 = pageA.activate()
      rejectA(new Error('A denied after B graduated'))
      await assert.rejects(() => pA, { message: 'A denied after B graduated' })
      rA2()

      assert.equal(mock.findNode('2')!.children!.length, 1, 'graduated root must NEVER be deleted by failing A')
      assert.equal(mock.findNode('2')!.children![0].title, TAB_SESSIONS_ROOT_FOLDER_TITLE)
    }

    // 2C: Both session and local fail permanently, but navigator.locks.query is available -> shared Web Lock lease coordinates cleanup
    {
      const brokenSession = createMockStorageArea({ failSet: () => 'session down' })
      const brokenLocal = createMockStorageArea({ failSet: () => 'local down' })
      const mockLocks = createSharedMockWebLocks()
      ;(globalThis as unknown as { chrome: unknown }).chrome = {
        runtime: {},
        storage: { session: brokenSession.area, local: brokenLocal.area }
      }
      Object.defineProperty(navigator, 'locks', { configurable: true, value: mockLocks.locks })

      const mock = createStatefulMockBookmarkTree()
      const pageA = createIsolatedPageMemorySlot()
      const pageB = createIsolatedPageMemorySlot()
      let readyA!: () => void
      let readyB!: () => void
      let rejectA!: (e: Error) => void
      let rejectB!: (e: Error) => void
      const waitA = new Promise<void>((r) => {
        readyA = r
      })
      const waitB = new Promise<void>((r) => {
        readyB = r
      })
      const gateA = new Promise<never>((_r, rej) => {
        rejectA = rej
      })
      const gateB = new Promise<never>((_r, rej) => {
        rejectB = rej
      })

      const rA1 = pageA.activate()
      const pA = saveWindowTabsToFolder(
        { useTabSessionsRoot: true, folderTitle: 'Lease A', tabs: [{ title: 'A', url: 'https://a.example.test' }] },
        {
          getBookmarkTree: mock.getBookmarkTree,
          createBookmark: async (d) => (d.url ? (readyA(), gateA) : mock.createBookmark(d)),
          removeBookmark: mock.removeBookmark
        }
      )
      await waitA
      rA1()

      const rB1 = pageB.activate()
      const pB = saveWindowTabsToFolder(
        { useTabSessionsRoot: true, folderTitle: 'Lease B', tabs: [{ title: 'B', url: 'https://b.example.test' }] },
        {
          getBookmarkTree: mock.getBookmarkTree,
          createBookmark: async (d) => (d.url ? (readyB(), gateB) : mock.createBookmark(d)),
          removeBookmark: mock.removeBookmark
        }
      )
      await waitB
      rB1()

      const rA2 = pageA.activate()
      rejectA(new Error('lease A fail'))
      await assert.rejects(() => pA, { message: 'lease A fail' })
      rA2()
      assert.equal(mock.findNode('2')!.children!.length, 1, 'root stays while B holds shared Web Lock lease')

      const rB2 = pageB.activate()
      rejectB(new Error('lease B fail'))
      await assert.rejects(() => pB, { message: 'lease B fail' })
      rB2()
      assert.equal(mock.findNode('2')!.children!.length, 0, 'last lease holder reclaims empty root even with dead storage')
    }
  } finally {
    ;(globalThis as unknown as { chrome: unknown }).chrome = originalChrome
    Object.defineProperty(navigator, 'locks', { configurable: true, value: originalLocks })
  }
})

test('R5-3 R3-Fix3: abandoned claim from page A rollback lock failure is visible to page B so B cleans the empty root', async () => {
  const originalChrome = globalThis.chrome
  const originalLocks = navigator.locks

  const sharedSession = createMockStorageArea()
  const mockLocks = createSharedMockWebLocks()
  ;(globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {},
    storage: { session: sharedSession.area }
  }
  Object.defineProperty(navigator, 'locks', { configurable: true, value: mockLocks.locks })

  try {
    const mock = createStatefulMockBookmarkTree()
    const pageA = createIsolatedPageMemorySlot()
    const pageB = createIsolatedPageMemorySlot()
    let readyA!: () => void
    let readyB!: () => void
    let rejectA!: (e: Error) => void
    let rejectB!: (e: Error) => void
    const waitA = new Promise<void>((r) => {
      readyA = r
    })
    const waitB = new Promise<void>((r) => {
      readyB = r
    })
    const gateA = new Promise<never>((_r, rej) => {
      rejectA = rej
    })
    const gateB = new Promise<never>((_r, rej) => {
      rejectB = rej
    })

    const rA1 = pageA.activate()
    const pA = saveWindowTabsToFolder(
      { useTabSessionsRoot: true, folderTitle: 'LockFail A', tabs: [{ title: 'A', url: 'https://a.example.test' }] },
      {
        getBookmarkTree: mock.getBookmarkTree,
        createBookmark: async (d) => (d.url ? (readyA(), gateA) : mock.createBookmark(d)),
        removeBookmark: mock.removeBookmark
      }
    )
    await waitA
    rA1()

    const rB1 = pageB.activate()
    const pB = saveWindowTabsToFolder(
      { useTabSessionsRoot: true, folderTitle: 'Cleaner B', tabs: [{ title: 'B', url: 'https://b.example.test' }] },
      {
        getBookmarkTree: mock.getBookmarkTree,
        createBookmark: async (d) => (d.url ? (readyB(), gateB) : mock.createBookmark(d)),
        removeBookmark: mock.removeBookmark
      }
    )
    await waitB
    rB1()

    // Inject exclusive lock failure ONLY on A's rollback while B's session is still inside root
    mockLocks.setFailNextExclusive('rollback lock rejected for A')
    const rA2 = pageA.activate()
    rejectA(new Error('A first bookmark denied'))
    await assert.rejects(() => pA, { message: 'A first bookmark denied' })
    rA2()
    assert.equal(mock.findNode('2')!.children!.length, 1, 'root still holds B session')

    // Now B fails on a separate page context; B must see A's abandoned claim and reclaim the empty root!
    const rB2 = pageB.activate()
    rejectB(new Error('B first bookmark denied'))
    await assert.rejects(() => pB, { message: 'B first bookmark denied' })
    rB2()

    assert.equal(mock.findNode('2')!.children!.length, 0, 'empty root must be deleted by B after A abandoned its claim')
    const storedState = sharedSession.store.curatorTabSessionsProvisionalRoots as {
      activeRoots?: Record<string, unknown>
    }
    assert.deepEqual(Object.keys(storedState?.activeRoots ?? {}), [], 'no dangling active root claim should remain')
  } finally {
    ;(globalThis as unknown as { chrome: unknown }).chrome = originalChrome
    Object.defineProperty(navigator, 'locks', { configurable: true, value: originalLocks })
  }
})


test('R5-3 R3-Fix3b: abandoned claim propagates via storage without navigator.locks.query so page B cleans the empty root', async () => {
  const originalChrome = globalThis.chrome
  const originalLocks = navigator.locks

  const sharedSession = createMockStorageArea()
  const mockLocks = createSharedMockWebLocks()
  ;(globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {},
    storage: { session: sharedSession.area }
  }
  // Deliberately expose ONLY request (no query) so claims use nl- prefix and rely on dedicated abandoned key
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: mockLocks.locks.request }
  })

  try {
    const mock = createStatefulMockBookmarkTree()
    const pageA = createIsolatedPageMemorySlot()
    const pageB = createIsolatedPageMemorySlot()
    let readyA!: () => void
    let readyB!: () => void
    let rejectA!: (e: Error) => void
    let rejectB!: (e: Error) => void
    const waitA = new Promise<void>((r) => {
      readyA = r
    })
    const waitB = new Promise<void>((r) => {
      readyB = r
    })
    const gateA = new Promise<never>((_r, rej) => {
      rejectA = rej
    })
    const gateB = new Promise<never>((_r, rej) => {
      rejectB = rej
    })

    const rA1 = pageA.activate()
    const pA = saveWindowTabsToFolder(
      { useTabSessionsRoot: true, folderTitle: 'StorageLockFail A', tabs: [{ title: 'A', url: 'https://a.example.test' }] },
      {
        getBookmarkTree: mock.getBookmarkTree,
        createBookmark: async (d) => (d.url ? (readyA(), gateA) : mock.createBookmark(d)),
        removeBookmark: mock.removeBookmark
      }
    )
    await waitA
    rA1()

    const rB1 = pageB.activate()
    const pB = saveWindowTabsToFolder(
      { useTabSessionsRoot: true, folderTitle: 'StorageCleaner B', tabs: [{ title: 'B', url: 'https://b.example.test' }] },
      {
        getBookmarkTree: mock.getBookmarkTree,
        createBookmark: async (d) => (d.url ? (readyB(), gateB) : mock.createBookmark(d)),
        removeBookmark: mock.removeBookmark
      }
    )
    await waitB
    rB1()

    mockLocks.setFailNextExclusive('exclusive lock busy for A')
    const rA2 = pageA.activate()
    rejectA(new Error('A storage-only denied'))
    await assert.rejects(() => pA, { message: 'A storage-only denied' })
    rA2()
    assert.equal(mock.findNode('2')!.children!.length, 1)

    const rB2 = pageB.activate()
    rejectB(new Error('B storage-only denied'))
    await assert.rejects(() => pB, { message: 'B storage-only denied' })
    rB2()

    assert.equal(mock.findNode('2')!.children!.length, 0, 'empty root must be reclaimed via abandoned storage key')
    const storedState = sharedSession.store.curatorTabSessionsProvisionalRoots as {
      activeRoots?: Record<string, unknown>
    }
    assert.deepEqual(Object.keys(storedState?.activeRoots ?? {}), [])
  } finally {
    ;(globalThis as unknown as { chrome: unknown }).chrome = originalChrome
    Object.defineProperty(navigator, 'locks', { configurable: true, value: originalLocks })
  }
})


test('R5-3 R4-Fix1: getFreshBookmarkTree bypasses stale in-flight getBookmarkTree promise so Settings and /tabs share ONE root', async () => {
  const { getBookmarkTree, getFreshBookmarkTree } = await import('./bookmarks-api.js')
  const originalChrome = globalThis.chrome
  const mock = createStatefulMockBookmarkTree()
  let nativeGetTreeCalls = 0
  let releaseDelayedFirstTree!: () => void
  const delayedFirstTreeGate = new Promise<void>((r) => {
    releaseDelayedFirstTree = r
  })

  ;(globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {},
    bookmarks: {
      getTree(cb?: (nodes: unknown[]) => void) {
        nativeGetTreeCalls += 1
        const callIndex = nativeGetTreeCalls
        if (callIndex === 1) {
          // Capture stale empty tree snapshot immediately and delay callback delivery
          const staleSnapshot = structuredClone(mock.tree)
          void delayedFirstTreeGate.then(() => cb?.(staleSnapshot))
          return undefined
        }
        const freshSnapshot = structuredClone(mock.tree)
        cb?.(freshSnapshot)
        return undefined
      }
    }
  }

  try {
    // 1. Background refresh starts getBookmarkTree() on empty tree (stays in-flight)
    const staleBgPromise = getBookmarkTree()
    assert.equal(nativeGetTreeCalls, 1)

    // 2. Independent /tabs workspace saves and creates canonical root '11'
    const tabsRes = await saveWindowTabsToFolder(
      {
        useTabSessionsRoot: true,
        folderTitle: 'Tabs Workspace Save',
        tabs: [{ title: 'T1', url: 'https://tabs.example.test' }]
      },
      {
        getBookmarkTree: mock.getBookmarkTree,
        createBookmark: mock.createBookmark,
        removeBookmark: mock.removeBookmark
      }
    )
    assert.ok(tabsRes.folderId)
    assert.equal(mock.findNode('2')!.children!.length, 1)

    // 3. Settings save uses getFreshBookmarkTree (never reuses staleBgPromise!) while stale callback finishes
    const settingsPromise = saveWindowTabsToFolder(
      {
        useTabSessionsRoot: true,
        folderTitle: 'Settings Save',
        tabs: [{ title: 'S1', url: 'https://settings.example.test' }]
      },
      {
        getBookmarkTree: getFreshBookmarkTree,
        createBookmark: mock.createBookmark,
        removeBookmark: mock.removeBookmark
      }
    )
    releaseDelayedFirstTree()
    const [staleTree, settingsRes] = await Promise.all([staleBgPromise, settingsPromise])
    assert.equal((staleTree[0].children![1].children || []).length, 0, 'background promise received stale empty tree')
    assert.ok(settingsRes.folderId)
    assert.ok(nativeGetTreeCalls >= 2, 'Settings save must issue a fresh native getTree call')
    const roots = mock.findNode('2')!.children!.filter((n) => n.title === TAB_SESSIONS_ROOT_FOLDER_TITLE)
    assert.equal(roots.length, 1, 'Settings and /tabs must share ONLY ONE 标签页快照 root')
    assert.equal(roots[0].children!.length, 2)
  } finally {
    ;(globalThis as unknown as { chrome: unknown }).chrome = originalChrome
  }
})

test('R5-3 R4-Fix2: graduation lock rejection persists lock-free fallback across pages and never resurrects on ID reuse', async () => {
  const originalChrome = globalThis.chrome
  const originalLocks = navigator.locks
  const originalWarn = console.warn
  const warnings: unknown[][] = []
  console.warn = (...args: unknown[]) => warnings.push(args)

  const sharedSession = createMockStorageArea()
  const sharedLocal = createMockStorageArea()
  const mockLocks = createSharedMockWebLocks()
  ;(globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {},
    storage: { session: sharedSession.area, local: sharedLocal.area }
  }
  Object.defineProperty(navigator, 'locks', { configurable: true, value: mockLocks.locks })

  try {
    const mock = createStatefulMockBookmarkTree()
    const pageA = createIsolatedPageMemorySlot()
    const pageB = createIsolatedPageMemorySlot()
    let readyA!: () => void
    let rejectA!: (e: Error) => void
    const waitA = new Promise<void>((r) => {
      readyA = r
    })
    const gateA = new Promise<never>((_r, rej) => {
      rejectA = rej
    })

    // A creates root '11' and hangs on first bookmark
    const rA1 = pageA.activate()
    const pA = saveWindowTabsToFolder(
      { useTabSessionsRoot: true, folderTitle: 'Hanging A', tabs: [{ title: 'A', url: 'https://a.example.test' }] },
      {
        getBookmarkTree: mock.getBookmarkTree,
        createBookmark: async (d) => (d.url ? (readyA(), gateA) : mock.createBookmark(d)),
        removeBookmark: mock.removeBookmark
      }
    )
    await waitA
    rA1()

    // B joins root '11', saves 1 bookmark, and ONLY its graduation confirm lock rejects once
    const rB1 = pageB.activate()
    const resB = await saveWindowTabsToFolder(
      { useTabSessionsRoot: true, folderTitle: 'Grad B', tabs: [{ title: 'B', url: 'https://b.example.test' }] },
      {
        getBookmarkTree: mock.getBookmarkTree,
        createBookmark: async (d) => {
          const created = await mock.createBookmark(d)
          if (d.url) {
            mockLocks.setFailNextExclusive('confirm graduation lock denied')
          }
          return created
        },
        removeBookmark: mock.removeBookmark
      }
    )
    rB1()
    assert.equal(resB.savedCount, 1)
    assert.ok(warnings.some((args) => String(args[0]).includes('[Curator]') && String(args[0]).includes('转正失败')))

    // Move B's session out of root '11', leaving only A's session
    const rootNode = mock.findNode('2')!.children![0]
    const bIdx = rootNode.children!.findIndex((c) => c.id === resB.folderId)
    assert.ok(bIdx >= 0)
    const [movedB] = rootNode.children!.splice(bIdx, 1)
    movedB.parentId = '1'
    mock.findNode('1')!.children!.push(movedB)

    // Now A fails and rolls back -> MUST see B's lock-free graduation fallback and PRESERVE root '11'!
    const rA2 = pageA.activate()
    rejectA(new Error('A denied after B confirm lock failure'))
    await assert.rejects(() => pA, { message: 'A denied after B confirm lock failure' })
    rA2()

    assert.equal(mock.findNode('2')!.children!.length, 1, 'graduated root must NEVER be deleted even when confirm lock failed')
    assert.equal(mock.findNode('2')!.children![0].title, TAB_SESSIONS_ROOT_FOLDER_TITLE)

    // Anti-resurrection control: delete root '11', run a save on a fresh tree (prunes '11'), then reuse ID '11'
    const freshMock1 = createStatefulMockBookmarkTree()
    // Seed a dummy node so freshMock1 creates root '12' (pruning stale '11' while fallback key still holds '11')
    await freshMock1.createBookmark({ parentId: '1', title: 'Consume 11', url: 'https://c.example.test' })
    const rPrune = pageA.activate()
    await saveWindowTabsToFolder(
      { useTabSessionsRoot: true, folderTitle: 'Prune Trigger', tabs: [{ title: 'P', url: 'https://p.example.test' }] },
      {
        getBookmarkTree: freshMock1.getBookmarkTree,
        createBookmark: freshMock1.createBookmark,
        removeBookmark: freshMock1.removeBookmark
      }
    )
    rPrune()

    // Now a fresh tree creates brand-new root with reused ID '11' and fails zero-write -> MUST reclaim '11'!
    const freshMock2 = createStatefulMockBookmarkTree()
    const rReuse = pageB.activate()
    await assert.rejects(
      () =>
        saveWindowTabsToFolder(
          { useTabSessionsRoot: true, folderTitle: 'Reuse 11', tabs: [{ title: 'R', url: 'https://r.example.test' }] },
          {
            getBookmarkTree: freshMock2.getBookmarkTree,
            createBookmark: async (d) => (d.url ? Promise.reject(new Error('reuse denied')) : freshMock2.createBookmark(d)),
            removeBookmark: freshMock2.removeBookmark
          }
        ),
      { message: 'reuse denied' }
    )
    rReuse()
    assert.equal(freshMock2.findNode('2')!.children!.length, 0, 'fallback graduation token must not resurrect on reused folder ID')
  } finally {
    console.warn = originalWarn
    ;(globalThis as unknown as { chrome: unknown }).chrome = originalChrome
    Object.defineProperty(navigator, 'locks', { configurable: true, value: originalLocks })
  }
})
