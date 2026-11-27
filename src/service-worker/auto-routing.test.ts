import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  createBookmarkRoutingRule,
  planBookmarkRoutingRulesTagDelete,
  planBookmarkRoutingRulesTagRename,
  withTagGovernanceLock,
  type BookmarkRoutingRule
} from '../shared/domain-rules.js'
import {
  AUTO_CLEAN_ON_CREATE_STORAGE_KEY,
  AUTO_CLEAN_URL_ON_CREATE_STORAGE_KEY,
  applyAutoRoutingForBookmark,
  ensureFolderPathInTree,
  runAutoCleanOnBookmarkCreated,
  runAutoRoutingForCreatedBookmark,
  type AutoRoutingFolderNode
} from './auto-routing.js'

function makeSampleTree(): AutoRoutingFolderNode[] {
  return [
    {
      id: '0',
      title: '',
      children: [
        {
          id: '1',
          title: '书签栏',
          children: [
            { id: '10', title: '待整理', children: [] },
            { id: '20', title: '开发', children: [{ id: '21', title: 'GitHub', children: [] }] }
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
}

test('ensureFolderPathInTree reuses existing nested folders and creates missing segments', async () => {
  const tree = makeSampleTree()
  const rootFolders = tree[0]!.children!
  const created: Array<{ parentId: string; title: string }> = []
  let nextId = 100

  const existingId = await ensureFolderPathInTree(rootFolders, '开发 / GitHub', async (parentId, title) => {
    created.push({ parentId, title })
    return { id: String(nextId++), title, children: [] }
  })
  assert.equal(existingId, '21')
  assert.equal(created.length, 0)

  const createdId = await ensureFolderPathInTree(rootFolders, '开发 / Rust / 工具', async (parentId, title) => {
    created.push({ parentId, title })
    return { id: String(nextId++), title, children: [] }
  })
  assert.equal(createdId, '101')
  assert.deepEqual(created, [
    { parentId: '20', title: 'Rust' },
    { parentId: '100', title: '工具' }
  ])
})

test('ensureFolderPathInTree normalizes English and Chinese Chrome root folder aliases without nesting duplicate roots', async () => {
  const zhTree = makeSampleTree()
  zhTree[0]!.children!.push({ id: '3', title: '移动设备书签', children: [] })
  const zhRoots = zhTree[0]!.children!
  const zhCreated: Array<{ parentId: string; title: string }> = []
  let nextId = 300

  const barSubId = await ensureFolderPathInTree(
    zhRoots,
    'Bookmarks Bar / 开发 / GitHub',
    async (parentId, title) => {
      zhCreated.push({ parentId, title })
      return { id: String(nextId++), title, children: [] }
    }
  )
  assert.equal(barSubId, '21')
  assert.equal(zhCreated.length, 0)

  const otherSubId = await ensureFolderPathInTree(
    zhRoots,
    'Other Bookmarks / 归档',
    async (parentId, title) => {
      zhCreated.push({ parentId, title })
      return { id: String(nextId++), title, children: [] }
    }
  )
  assert.equal(otherSubId, '300')
  assert.deepEqual(zhCreated, [{ parentId: '2', title: '归档' }])

  const mobileSubId = await ensureFolderPathInTree(
    zhRoots,
    'Mobile Bookmarks / 阅读',
    async (parentId, title) => {
      zhCreated.push({ parentId, title })
      return { id: String(nextId++), title, children: [] }
    }
  )
  assert.equal(mobileSubId, '301')
  assert.deepEqual(zhCreated[1], { parentId: '3', title: '阅读' })

  const enRoots: AutoRoutingFolderNode[] = [
    { id: '1', title: 'Bookmarks Bar', children: [] },
    { id: '2', title: 'Other Bookmarks', children: [] },
    { id: '3', title: 'Mobile Bookmarks', children: [] }
  ]
  const enCreated: Array<{ parentId: string; title: string }> = []
  const enTargetId = await ensureFolderPathInTree(
    enRoots,
    '书签栏 / Docs',
    async (parentId, title) => {
      enCreated.push({ parentId, title })
      return { id: String(nextId++), title, children: [] }
    }
  )
  assert.equal(enTargetId, '302')
  assert.deepEqual(enCreated, [{ parentId: '1', title: 'Docs' }])
})

test('applyAutoRoutingForBookmark preserves explicit user subfolders and only applies tags', async () => {
  const rule = createBookmarkRoutingRule({
    name: 'GitHub 自动归类',
    enabled: true,
    field: 'domain',
    operator: 'equals',
    pattern: 'github.com',
    targetFolderPath: '开发 / GitHub',
    addTags: ['开源', '代码']
  })
  const moves: Array<{ bookmarkId: string; parentId: string }> = []
  const createdFolders: Array<{ parentId: string; title: string }> = []
  let savedTags: string[] = []

  const subfolderResult = await applyAutoRoutingForBookmark(
    {
      id: 'b-explicit',
      title: 'Explicit Subfolder Bookmark',
      url: 'https://github.com/openai/codex',
      parentId: '20'
    },
    {
      loadRules: async () => [rule],
      getTree: async () => makeSampleTree(),
      createFolder: async (parentId, title) => {
        createdFolders.push({ parentId, title })
        return { id: '999', title, children: [] }
      },
      moveBookmark: async (bookmarkId, parentId) => {
        moves.push({ bookmarkId, parentId })
      },
      addTagsToBookmark: async (_bookmark, tags) => {
        savedTags = tags
      }
    }
  )

  assert.equal(subfolderResult.applied, true)
  assert.equal(subfolderResult.movedToFolderId, undefined)
  assert.deepEqual(subfolderResult.appliedTags, ['开源', '代码'])
  assert.equal(moves.length, 0)
  assert.equal(createdFolders.length, 0)
  assert.deepEqual(savedTags, ['开源', '代码'])

  const rootBarResult = await applyAutoRoutingForBookmark(
    {
      id: 'b-root-bar',
      title: 'Bookmarks Bar Bookmark',
      url: 'https://github.com/openai/codex',
      parentId: '1'
    },
    {
      loadRules: async () => [rule],
      getTree: async () => makeSampleTree(),
      createFolder: async (_parentId, title) => ({ id: '999', title, children: [] }),
      moveBookmark: async (bookmarkId, parentId) => {
        moves.push({ bookmarkId, parentId })
      },
      addTagsToBookmark: async () => {}
    }
  )

  assert.equal(rootBarResult.applied, true)
  assert.equal(rootBarResult.movedToFolderId, '21')
  assert.deepEqual(moves, [{ bookmarkId: 'b-root-bar', parentId: '21' }])

  const customInboxTree = makeSampleTree()
  customInboxTree[0]!.children![0]!.children!.push({ id: '77', title: '自定义收集箱', children: [] })
  const customInboxResult = await applyAutoRoutingForBookmark(
    {
      id: 'b-custom-inbox',
      title: 'Custom Inbox Bookmark',
      url: 'https://github.com/openai/codex',
      parentId: '77'
    },
    {
      loadRules: async () => [rule],
      getTree: async () => customInboxTree,
      createFolder: async (_parentId, title) => ({ id: '999', title, children: [] }),
      moveBookmark: async (bookmarkId, parentId) => {
        moves.push({ bookmarkId, parentId })
      },
      addTagsToBookmark: async () => {},
      getInboxFolderIds: async () => ['77']
    }
  )

  assert.equal(customInboxResult.applied, true)
  assert.equal(customInboxResult.movedToFolderId, '21')
  assert.deepEqual(moves[1], { bookmarkId: 'b-custom-inbox', parentId: '21' })
})

test('applyAutoRoutingForBookmark moves bookmark and applies rule tags', async () => {
  const rule = createBookmarkRoutingRule({
    name: 'GitHub 自动归类',
    enabled: true,
    field: 'domain',
    operator: 'equals',
    pattern: 'github.com',
    targetFolderPath: '开发 / GitHub',
    addTags: ['开源', '代码']
  })
  const moves: Array<{ bookmarkId: string; parentId: string }> = []
  let savedTags: string[] = []

  const result = await applyAutoRoutingForBookmark(
    {
      id: 'b-1',
      title: 'Curator Repo',
      url: 'https://github.com/sy0u1ti/curator-bookmarks',
      parentId: '10'
    },
    {
      loadRules: async () => [rule],
      getTree: async () => makeSampleTree(),
      createFolder: async (_parentId, title) => ({ id: '999', title, children: [] }),
      moveBookmark: async (bookmarkId, parentId) => {
        moves.push({ bookmarkId, parentId })
      },
      addTagsToBookmark: async (_bookmark, tags) => {
        savedTags = tags
      }
    }
  )

  assert.equal(result.applied, true)
  assert.equal(result.movedToFolderId, '21')
  assert.deepEqual(result.appliedTags, ['开源', '代码'])
  assert.deepEqual(moves, [{ bookmarkId: 'b-1', parentId: '21' }])
  assert.deepEqual(savedTags, ['开源', '代码'])
})

test('applyAutoRoutingForBookmark skips disabled rules without moving or tagging', async () => {
  const rule = createBookmarkRoutingRule({
    name: '已停用规则',
    enabled: false,
    field: 'domain',
    operator: 'equals',
    pattern: 'github.com',
    targetFolderPath: '开发 / GitHub',
    addTags: ['开源']
  })

  const result = await applyAutoRoutingForBookmark(
    {
      id: 'b-2',
      title: 'Already Filed',
      url: 'https://github.com/openai/codex',
      parentId: '2'
    },
    {
      loadRules: async () => [rule],
      getTree: async () => makeSampleTree(),
      createFolder: async (_parentId, title) => ({ id: '999', title, children: [] }),
      moveBookmark: async () => {
        throw new Error('should not move')
      },
      addTagsToBookmark: async () => {
        throw new Error('should not tag')
      }
    }
  )

  assert.equal(result.applied, false)
})

test('runAutoCleanOnBookmarkCreated cleans tracking params when enabled', async () => {
  assert.equal(AUTO_CLEAN_ON_CREATE_STORAGE_KEY, 'curatorAutoCleanUrlOnCreate')
  assert.equal(AUTO_CLEAN_URL_ON_CREATE_STORAGE_KEY, 'curatorAutoCleanUrlOnCreate')
  const updatedCalls: Array<{ bookmarkId: string; changes: { url: string } }> = []

  const result = await runAutoCleanOnBookmarkCreated(
    {
      id: 'bm-10',
      url: 'https://example.test/post?id=42&utm_source=newsletter&fbclid=abc123#comments'
    },
    {
      isEnabled: async () => true,
      updateBookmark: async (bookmarkId, changes) => {
        updatedCalls.push({ bookmarkId, changes })
      }
    }
  )

  assert.deepEqual(result, {
    cleaned: true,
    originalUrl: 'https://example.test/post?id=42&utm_source=newsletter&fbclid=abc123#comments',
    cleanedUrl: 'https://example.test/post?id=42#comments',
    removedParams: ['utm_source', 'fbclid']
  })
  assert.deepEqual(updatedCalls, [
    {
      bookmarkId: 'bm-10',
      changes: { url: 'https://example.test/post?id=42#comments' }
    }
  ])
})

test('runAutoCleanOnBookmarkCreated skips when disabled, clean, or non-http', async () => {
  let updateCount = 0
  const trackUpdate = async () => {
    updateCount += 1
  }

  const disabledResult = await runAutoCleanOnBookmarkCreated(
    { id: 'bm-11', url: 'https://example.test/?utm_medium=social' },
    { isEnabled: () => false, updateBookmark: trackUpdate }
  )
  assert.deepEqual(disabledResult, { cleaned: false })

  const cleanResult = await runAutoCleanOnBookmarkCreated(
    { id: 'bm-12', url: 'https://example.test/article?page=2' },
    { isEnabled: () => true, updateBookmark: trackUpdate }
  )
  assert.deepEqual(cleanResult, { cleaned: false })

  const internalResult = await runAutoCleanOnBookmarkCreated(
    { id: 'bm-13', url: 'chrome://settings?utm_source=test' },
    { isEnabled: () => true, updateBookmark: trackUpdate }
  )
  assert.deepEqual(internalResult, { cleaned: false })

  assert.equal(updateCount, 0)
})

test('concurrent auto-routing calls serialize folder creation and create each nested segment only once', async () => {
  const liveTree = makeSampleTree()
  const createdFolders: Array<{ parentId: string; title: string; id: string }> = []
  const moves: Array<{ bookmarkId: string; parentId: string }> = []
  let nextFolderId = 500

  const findFolderById = (
    nodes: AutoRoutingFolderNode[],
    targetId: string
  ): AutoRoutingFolderNode | null => {
    for (const node of nodes) {
      if (String(node.id) === targetId) {
        return node
      }
      if (node.children) {
        const nested = findFolderById(node.children, targetId)
        if (nested) {
          return nested
        }
      }
    }
    return null
  }

  const rule = createBookmarkRoutingRule({
    name: '并发新建目录测试',
    enabled: true,
    field: 'domain',
    operator: 'endsWith',
    pattern: 'rust-lang.org',
    targetFolderPath: '书签栏 / 编程语言 / Rust / 官方文档',
    addTags: []
  })

  const sharedDeps = {
    loadRules: async () => [rule],
    getTree: async () => structuredClone(liveTree),
    createFolder: async (parentId: string, title: string) => {
      await new Promise((resolve) => setTimeout(resolve, 10))
      const createdNode: AutoRoutingFolderNode = {
        id: String(nextFolderId++),
        title,
        parentId,
        children: []
      }
      const parentNode = findFolderById(liveTree, parentId)
      assert.ok(parentNode, `missing parent folder ${parentId}`)
      parentNode.children = parentNode.children || []
      parentNode.children.push(createdNode)
      createdFolders.push({ parentId, title, id: createdNode.id })
      return structuredClone(createdNode)
    },
    moveBookmark: async (bookmarkId: string, parentId: string) => {
      moves.push({ bookmarkId, parentId })
    },
    addTagsToBookmark: async () => {}
  }

  const results = await Promise.all(
    Array.from({ length: 5 }, (_unused, index) =>
      runAutoRoutingForCreatedBookmark(
        {
          id: `concurrent-bm-${index + 1}`,
          title: `Rust Doc ${index + 1}`,
          url: `https://doc.rust-lang.org/book/ch0${index + 1}.html`,
          parentId: '1'
        },
        sharedDeps
      )
    )
  )

  assert.equal(createdFolders.length, 3)
  assert.deepEqual(
    createdFolders.map((folder) => folder.title),
    ['编程语言', 'Rust', '官方文档']
  )
  const targetLeafId = createdFolders[2].id
  assert.equal(moves.length, 5)
  for (const move of moves) {
    assert.equal(move.parentId, targetLeafId)
  }
  for (const result of results) {
    assert.equal(result.applied, true)
    assert.equal(result.movedToFolderId, targetLeafId)
  }
})

test('auto-clean followed by auto-routing runs bookmark writes under suppression and forwards cleaned URL', async () => {
  let suppressionDepth = 0
  const suppressionObservedDuringMutation: boolean[] = []
  const withSuppressed = async <TResult>(task: () => Promise<TResult>): Promise<TResult> => {
    suppressionDepth += 1
    try {
      return await task()
    } finally {
      suppressionDepth = Math.max(0, suppressionDepth - 1)
    }
  }

  const updatedUrls: string[] = []
  const taggedUrls: string[] = []
  const movedTargets: Array<{ bookmarkId: string; parentId: string }> = []
  const dirtyUrl = 'https://github.com/sy0u1ti/curator-bookmarks?utm_source=digest&fbclid=xyz999'

  const cleanResult = await withSuppressed(() =>
    runAutoCleanOnBookmarkCreated(
      { id: 'bm-chain-1', url: dirtyUrl },
      {
        isEnabled: () => true,
        updateBookmark: async (_bookmarkId, changes) => {
          suppressionObservedDuringMutation.push(suppressionDepth > 0)
          updatedUrls.push(changes.url)
        }
      }
    )
  )

  assert.equal(cleanResult.cleaned, true)
  assert.equal(suppressionDepth, 0)
  const effectiveUrl = cleanResult.cleaned ? cleanResult.cleanedUrl : dirtyUrl
  assert.equal(effectiveUrl, 'https://github.com/sy0u1ti/curator-bookmarks')

  const rule = createBookmarkRoutingRule({
    name: 'GitHub 净化后归类',
    enabled: true,
    field: 'domain',
    operator: 'equals',
    pattern: 'github.com',
    targetFolderPath: '开发 / GitHub',
    addTags: ['开源']
  })

  const routingResult = await withSuppressed(() =>
    applyAutoRoutingForBookmark(
      {
        id: 'bm-chain-1',
        title: 'Curator',
        url: effectiveUrl,
        parentId: '10'
      },
      {
        loadRules: async () => [rule],
        getTree: async () => makeSampleTree(),
        createFolder: async (_parentId, title) => ({ id: '999', title, children: [] }),
        moveBookmark: async (bookmarkId, parentId) => {
          suppressionObservedDuringMutation.push(suppressionDepth > 0)
          movedTargets.push({ bookmarkId, parentId })
        },
        addTagsToBookmark: async (bookmark) => {
          taggedUrls.push(bookmark.url)
        }
      }
    )
  )

  assert.equal(suppressionDepth, 0)
  assert.equal(routingResult.applied, true)
  assert.equal(routingResult.movedToFolderId, '21')
  assert.deepEqual(suppressionObservedDuringMutation, [true, true])
  assert.deepEqual(updatedUrls, ['https://github.com/sy0u1ti/curator-bookmarks'])
  assert.deepEqual(movedTargets, [{ bookmarkId: 'bm-chain-1', parentId: '21' }])
  assert.deepEqual(taggedUrls, ['https://github.com/sy0u1ti/curator-bookmarks'])
})

test('service-worker wires bookmark reminders at cold start and serializes onCreated clean/route before auto-analysis', () => {
  const serviceWorkerSource = readFileSync(
    resolve(process.cwd(), 'src/service-worker/service-worker.ts'),
    'utf8'
  )

  assert.match(
    serviceWorkerSource,
    /import\s*\{[\s\S]*initBookmarkRemindersService[\s\S]*\}\s*from\s*'\.\/bookmark-reminders-service\.js'/,
    'service-worker must import initBookmarkRemindersService'
  )
  assert.match(
    serviceWorkerSource,
    /registerModelsDevSync\(\)\s*\r?\n\s*initBookmarkRemindersService\(\)/,
    'service-worker must initialize bookmark reminders service at top-level cold start'
  )

  const onCreatedStart = serviceWorkerSource.indexOf('chrome.bookmarks.onCreated.addListener(')
  const removalQueueStart = serviceWorkerSource.indexOf('const enqueueBookmarkRemoval =', onCreatedStart)
  assert.ok(onCreatedStart >= 0 && removalQueueStart > onCreatedStart)
  const onCreatedBlock = serviceWorkerSource.slice(onCreatedStart, removalQueueStart)

  assert.match(
    onCreatedBlock,
    /withBookmarkMutationSuppressed\(\(\)\s*=>\s*runAutoCleanOnBookmarkCreated\(/,
    'onCreated must wrap runAutoCleanOnBookmarkCreated with withBookmarkMutationSuppressed'
  )
  assert.match(
    onCreatedBlock,
    /withBookmarkMutationSuppressed\(\(\)\s*=>\s*applyAutoRoutingForBookmark\(/,
    'onCreated must wrap applyAutoRoutingForBookmark with withBookmarkMutationSuppressed'
  )
  assert.match(
    onCreatedBlock,
    /\.finally\(\(\)\s*=>\s*\{\s*if\s*\(inFlightAutoRoutingByBookmarkId\.get\(createdBookmarkId\)\s*===\s*routingTask\)\s*\{\s*inFlightAutoRoutingByBookmarkId\.delete\(createdBookmarkId\)\s*\}\s*\}\)/,
    'routingTask must clean up inFlightAutoRoutingByBookmarkId in finally'
  )
  assert.match(
    onCreatedBlock,
    /void\s+routingTask[\s\S]*\.then\(async\s*\(\)\s*=>\s*\{[\s\S]*const latestNode = await getBookmarkById\(createdBookmarkId\)[\s\S]*if\s*\(!latestNode\)\s*\{\s*return\s*\}[\s\S]*handleBookmarkCreatedForAutoAnalysis\(/,
    'auto-analysis enqueue must wait for routingTask, verify bookmark still exists, and use latest cleaned URL'
  )
})

test('service-worker enforces cold-wake suppression, reminder removal cleanup, silent highlight capture, and optimized tab-badge gating', () => {
  const serviceWorkerSource = readFileSync(
    resolve(process.cwd(), 'src/service-worker/service-worker.ts'),
    'utf8'
  )

  assert.match(
    serviceWorkerSource,
    /registerBookmarkSync\(\{[\s\S]*?whenBookmarksSettled:\s*async\s*\(\)\s*=>\s*\{[\s\S]*?await isBookmarkMutationSuppressedAsync\(\)/,
    'registerBookmarkSync must await isBookmarkMutationSuppressedAsync() during cold-wake settlement'
  )

  const removalStart = serviceWorkerSource.indexOf('const enqueueBookmarkRemoval =')
  const onRemovedStart = serviceWorkerSource.indexOf('chrome.bookmarks.onRemoved.addListener(', removalStart)
  assert.ok(removalStart >= 0 && onRemovedStart > removalStart)
  assert.match(
    serviceWorkerSource.slice(removalStart, onRemovedStart),
    /removeBookmarkRemindersForBookmarks\(bookmarkIds\)/,
    'enqueueBookmarkRemoval must remove orphaned bookmark reminders'
  )

  const onChangedStart = serviceWorkerSource.indexOf('chrome.bookmarks.onChanged.addListener(')
  const onMovedStart = serviceWorkerSource.indexOf('chrome.bookmarks.onMoved.addListener(', onChangedStart)
  assert.ok(onChangedStart >= 0 && onMovedStart > onChangedStart)
  assert.match(
    serviceWorkerSource.slice(onChangedStart, onMovedStart),
    /isBookmarkMutationSuppressedAsync\(\)\.then\(/,
    'onChanged must await isBookmarkMutationSuppressedAsync() before refreshing tab badge'
  )

  assert.match(
    serviceWorkerSource,
    /captureUrlToInboxTarget\(\s*\{\s*url:\s*payload\.url,\s*title:\s*payload\.title\s*\},\s*'context-clip',\s*\{\s*respectEnabledSetting:\s*false,\s*bypassDedupe:\s*true,\s*silent:\s*true\s*\}/,
    'context-clip highlight capture must pass silent: true to avoid double badge/notification feedback'
  )

  const onCommittedStart = serviceWorkerSource.indexOf('chrome.webNavigation.onCommitted.addListener(')
  const onHistoryStateStart = serviceWorkerSource.indexOf('chrome.webNavigation.onHistoryStateUpdated?.addListener(', onCommittedStart)
  assert.ok(onCommittedStart >= 0 && onHistoryStateStart > onCommittedStart)
  const onCommittedBlock = serviceWorkerSource.slice(onCommittedStart, onHistoryStateStart)
  const pendingStatePos = onCommittedBlock.indexOf('getPendingState(details)')
  const badgeRefreshPos = onCommittedBlock.indexOf('refreshTabBookmarkBadge(')
  assert.ok(
    pendingStatePos >= 0 && badgeRefreshPos > pendingStatePos,
    'webNavigation.onCommitted must check getPendingState(details) before refreshing tab bookmark badge'
  )

  const onTabRemovedStart = serviceWorkerSource.indexOf('chrome.tabs.onRemoved.addListener(')
  assert.ok(onTabRemovedStart >= 0)
  const onTabRemovedHead = serviceWorkerSource.slice(onTabRemovedStart, onTabRemovedStart + 260)
  assert.match(onTabRemovedHead, /tabBookmarkBadgeGenerationByTabId\.delete\(tabId\)/)
  assert.match(onTabRemovedHead, /tabBookmarkBadgeRefreshByTabId\.delete\(tabId\)/)
})

test('Options batch panels wrap bookmark mutations in suppression and BulkLinkImportCard creates an external-import backup', () => {
  const panelFiles = [
    'src/options/components/UrlBulkReplacePanel.tsx',
    'src/options/components/DormantBookmarksPanel.tsx',
    'src/options/components/FolderSortPanel.tsx',
    'src/options/components/FolderStructureCleanerPanel.tsx'
  ]

  for (const relativePath of panelFiles) {
    const panelSource = readFileSync(resolve(process.cwd(), relativePath), 'utf8')
    assert.match(
      panelSource,
      /import\s*\{\s*withSuppressedAutoBookmarkMutations\s*\}\s*from\s*'\.\.\/\.\.\/shared\/auto-mutation-suppression\.js'/,
      `${relativePath} must import withSuppressedAutoBookmarkMutations`
    )
    const callMatches = panelSource.match(/withSuppressedAutoBookmarkMutations\(/g) || []
    assert.ok(
      callMatches.length >= 2,
      `${relativePath} must wrap both apply and undo flows with withSuppressedAutoBookmarkMutations`
    )
  }

  const bulkImportSource = readFileSync(
    resolve(process.cwd(), 'src/options/components/BulkLinkImportCard.tsx'),
    'utf8'
  )
  const backupIndex = bulkImportSource.indexOf('createAutoBackupBeforeDangerousOperation({')
  const suppressIndex = bulkImportSource.indexOf('withSuppressedAutoBookmarkMutations(')
  assert.ok(
    backupIndex > 0 && suppressIndex > backupIndex,
    'BulkLinkImportCard must create an automatic backup before suppressed bookmark writes'
  )
  assert.match(
    bulkImportSource.slice(backupIndex, suppressIndex),
    /kind:\s*'external-import'[\s\S]*source:\s*'options'/,
    'BulkLinkImportCard auto backup must record kind external-import and source options'
  )
})

test('applyAutoRoutingForBookmark re-verifies live rules before writing tags so in-flight routing cannot resurrect deleted or renamed tags', async () => {
  // Scenario A: rule deleted while auto-routing is paused inside getTree.
  let liveRules: BookmarkRoutingRule[] = [
    createBookmarkRoutingRule({
      id: 'rule-only-tag',
      enabled: true,
      name: 'OnlyTag',
      field: 'domain',
      operator: 'equals',
      pattern: 'notes.example.com',
      targetFolderPath: '',
      addTags: ['only-tag']
    })
  ]
  let resumeGetTree!: () => void
  let enteredGetTree!: () => void
  const getTreeEntered = new Promise<void>((resolve) => { enteredGetTree = resolve })
  const getTreePaused = new Promise<void>((resolve) => { resumeGetTree = resolve })
  const writtenTagsA: string[][] = []

  const inFlightDelete = applyAutoRoutingForBookmark(
    { id: 'bm-del', parentId: '1', title: 'Note', url: 'https://notes.example.com/1' },
    {
      loadRules: async () => liveRules,
      getTree: async () => {
        enteredGetTree()
        await getTreePaused
        return makeSampleTree()
      },
      moveBookmark: async () => {},
      addTagsToBookmark: async (_bm, tags) => { writtenTagsA.push([...tags]) },
      getInboxFolderIds: async () => [],
      getInboxFolderTitles: async () => []
    }
  )

  await getTreeEntered
  await withTagGovernanceLock(async () => {
    liveRules = planBookmarkRoutingRulesTagDelete(liveRules, 'only-tag').rules
  })
  assert.equal(liveRules.length, 0)
  resumeGetTree()

  const deleteOutcome = await inFlightDelete
  assert.equal(deleteOutcome.applied, false)
  assert.deepEqual(deleteOutcome.appliedTags, [])
  assert.deepEqual(writtenTagsA, [])

  // Scenario B: rule renamed old -> new while auto-routing is paused inside getTree.
  let liveRenameRules: BookmarkRoutingRule[] = [
    createBookmarkRoutingRule({
      id: 'rule-rename',
      enabled: true,
      name: 'GitHub',
      field: 'domain',
      operator: 'equals',
      pattern: 'github.com',
      targetFolderPath: '开发 / GitHub',
      addTags: ['old']
    })
  ]
  let resumeGetTreeB!: () => void
  let enteredGetTreeB!: () => void
  const getTreeEnteredB = new Promise<void>((resolve) => { enteredGetTreeB = resolve })
  const getTreePausedB = new Promise<void>((resolve) => { resumeGetTreeB = resolve })
  const writtenTagsB: string[][] = []

  const inFlightRename = applyAutoRoutingForBookmark(
    { id: 'bm-ren', parentId: '1', title: 'Repo', url: 'https://github.com/curator/app' },
    {
      loadRules: async () => liveRenameRules,
      getTree: async () => {
        enteredGetTreeB()
        await getTreePausedB
        return makeSampleTree()
      },
      moveBookmark: async () => {},
      addTagsToBookmark: async (_bm, tags) => { writtenTagsB.push([...tags]) },
      getInboxFolderIds: async () => [],
      getInboxFolderTitles: async () => []
    }
  )

  await getTreeEnteredB
  await withTagGovernanceLock(async () => {
    liveRenameRules = planBookmarkRoutingRulesTagRename(liveRenameRules, 'old', 'new').rules
  })
  resumeGetTreeB()

  const renameOutcome = await inFlightRename
  assert.equal(renameOutcome.applied, true)
  assert.deepEqual(renameOutcome.appliedTags, ['new'])
  assert.deepEqual(writtenTagsB, [['new']])
})

test('applyAutoRoutingForBookmark keeps rule, folder move, tags, and movedToFolderId receipt consistent across rule changes and post-move failures', async () => {
  // 1A: Rule A (only-tag) shadowed Rule B (move 开发 / GitHub + work); deleting A during getTree applies BOTH B move and B tags.
  const ruleA = createBookmarkRoutingRule({
    id: 'rule-a', enabled: true, name: 'OnlyTag', field: 'domain', operator: 'equals',
    pattern: 'github.com', targetFolderPath: '', addTags: ['only-tag']
  })
  const ruleB = createBookmarkRoutingRule({
    id: 'rule-b', enabled: true, name: 'DevWork', field: 'domain', operator: 'equals',
    pattern: 'github.com', targetFolderPath: '开发 / GitHub', addTags: ['work']
  })
  let rules1A: BookmarkRoutingRule[] = [ruleA, ruleB]
  let enterTree1A!: () => void
  let releaseTree1A!: () => void
  const entered1A = new Promise<void>((r) => { enterTree1A = r })
  const paused1A = new Promise<void>((r) => { releaseTree1A = r })
  const moves1A: Array<{ bookmarkId: string; parentId: string }> = []
  const tags1A: string[][] = []

  const task1A = applyAutoRoutingForBookmark(
    { id: 'bm-1a', parentId: '1', title: 'Repo', url: 'https://github.com/curator/1a' },
    {
      loadRules: async () => rules1A,
      getTree: async () => { enterTree1A(); await paused1A; return makeSampleTree() },
      moveBookmark: async (bookmarkId, parentId) => { moves1A.push({ bookmarkId, parentId }) },
      addTagsToBookmark: async (_bm, tags) => { tags1A.push([...tags]) },
      getInboxFolderIds: async () => [],
      getInboxFolderTitles: async () => []
    }
  )
  await entered1A
  await withTagGovernanceLock(async () => {
    rules1A = planBookmarkRoutingRulesTagDelete(rules1A, 'only-tag').rules
  })
  releaseTree1A()
  const res1A = await task1A
  assert.equal(res1A.applied, true)
  assert.equal(res1A.ruleId, 'rule-b')
  assert.equal(res1A.movedToFolderId, '21')
  assert.equal(res1A.targetFolderPath, '开发 / GitHub')
  assert.deepEqual(res1A.appliedTags, ['work'])
  assert.deepEqual(moves1A, [{ bookmarkId: 'bm-1a', parentId: '21' }])
  assert.deepEqual(tags1A, [['work']])

  // 1B: After moving to Rule A's folder, prepending Rule B (Beta + b-tag) must NOT switch tags/ruleId to B.
  const ruleMoveA = createBookmarkRoutingRule({
    id: 'rule-move-a', enabled: true, name: 'MoveA', field: 'domain', operator: 'equals',
    pattern: 'github.com', targetFolderPath: '开发 / GitHub', addTags: ['old']
  })
  const rulePrependB = createBookmarkRoutingRule({
    id: 'rule-prepend-b', enabled: true, name: 'PrependB', field: 'domain', operator: 'equals',
    pattern: 'github.com', targetFolderPath: '开发', addTags: ['b-tag']
  })
  let rules1B: BookmarkRoutingRule[] = [ruleMoveA]
  const tags1B: string[][] = []
  const res1B = await applyAutoRoutingForBookmark(
    { id: 'bm-1b', parentId: '1', title: 'Repo', url: 'https://github.com/curator/1b' },
    {
      loadRules: async () => rules1B,
      getTree: async () => makeSampleTree(),
      moveBookmark: async () => {
        // Prepend B and rename A's tag old -> new right after physical move completes.
        rules1B = [rulePrependB, { ...ruleMoveA, addTags: ['new'] }]
      },
      addTagsToBookmark: async (_bm, tags) => { tags1B.push([...tags]) },
      getInboxFolderIds: async () => [],
      getInboxFolderTitles: async () => []
    }
  )
  assert.equal(res1B.applied, true)
  assert.equal(res1B.ruleId, 'rule-move-a')
  assert.equal(res1B.movedToFolderId, '21')
  assert.equal(res1B.targetFolderPath, '开发 / GitHub')
  assert.deepEqual(res1B.appliedTags, ['new'])
  assert.deepEqual(tags1B, [['new']])

  // 1C(i): Folder-only rule (addTags: []) does NOT call loadRules a second time and preserves movedToFolderId.
  let loadCalls1C = 0
  const folderOnlyRule = createBookmarkRoutingRule({
    id: 'rule-folder-only', enabled: true, name: 'FolderOnly', field: 'domain', operator: 'equals',
    pattern: 'github.com', targetFolderPath: '开发 / GitHub', addTags: []
  })
  const res1C = await applyAutoRoutingForBookmark(
    { id: 'bm-1c', parentId: '1', title: 'Repo', url: 'https://github.com/curator/1c' },
    {
      loadRules: async () => {
        loadCalls1C += 1
        if (loadCalls1C > 1) throw new Error('Unexpected second loadRules call')
        return [folderOnlyRule]
      },
      getTree: async () => makeSampleTree(),
      moveBookmark: async () => {},
      addTagsToBookmark: async () => { throw new Error('Should not tag') },
      getInboxFolderIds: async () => [],
      getInboxFolderTitles: async () => []
    }
  )
  assert.equal(loadCalls1C, 1)
  assert.equal(res1C.applied, true)
  assert.equal(res1C.ruleId, 'rule-folder-only')
  assert.equal(res1C.movedToFolderId, '21')
  assert.deepEqual(res1C.appliedTags, [])

  // 1C(ii): Folder+tag rule whose post-move loadRules throws STILL resolves with movedToFolderId receipt.
  let loadCalls1C2 = 0
  const res1C2 = await applyAutoRoutingForBookmark(
    { id: 'bm-1c2', parentId: '1', title: 'Repo', url: 'https://github.com/curator/1c2' },
    {
      loadRules: async () => {
        loadCalls1C2 += 1
        if (loadCalls1C2 >= 3) throw new Error('Post-move rule storage failure')
        return [ruleMoveA]
      },
      getTree: async () => makeSampleTree(),
      moveBookmark: async () => {},
      addTagsToBookmark: async () => {},
      getInboxFolderIds: async () => [],
      getInboxFolderTitles: async () => []
    }
  )
  assert.equal(res1C2.applied, true)
  assert.equal(res1C2.ruleId, 'rule-move-a')
  assert.equal(res1C2.movedToFolderId, '21')
  assert.equal(res1C2.targetFolderPath, '开发 / GitHub')
  assert.deepEqual(res1C2.appliedTags, [])
})

test('applyAutoRoutingForBookmark rejects post-move tag writes when same rule ID changed targetFolderPath and preserves movedToFolderId on lock acquisition failure', async () => {
  // 2A: Same rule ID restored to a different targetFolderPath (Beta / beta-only) after moving to 开发 / GitHub.
  const ruleDev = createBookmarkRoutingRule({
    id: 'rule-same-id', enabled: true, name: 'DevRule', field: 'domain', operator: 'equals',
    pattern: 'github.com', targetFolderPath: '开发 / GitHub', addTags: ['dev-only']
  })
  const ruleRestoredBeta = createBookmarkRoutingRule({
    id: 'rule-same-id', enabled: true, name: 'BetaRule', field: 'domain', operator: 'equals',
    pattern: 'github.com', targetFolderPath: '开发', addTags: ['beta-only']
  })
  let rules2A: BookmarkRoutingRule[] = [ruleDev]
  const tags2A: string[][] = []
  const res2A = await applyAutoRoutingForBookmark(
    { id: 'bm-2a', parentId: '1', title: 'Repo', url: 'https://github.com/curator/2a' },
    {
      loadRules: async () => rules2A,
      getTree: async () => makeSampleTree(),
      moveBookmark: async () => { rules2A = [ruleRestoredBeta] },
      addTagsToBookmark: async (_bm, tags) => { tags2A.push([...tags]) },
      getInboxFolderIds: async () => [],
      getInboxFolderTitles: async () => []
    }
  )
  assert.equal(res2A.applied, true)
  assert.equal(res2A.ruleId, 'rule-same-id')
  assert.equal(res2A.movedToFolderId, '21')
  assert.equal(res2A.targetFolderPath, '开发 / GitHub')
  assert.deepEqual(res2A.appliedTags, [])
  assert.deepEqual(tags2A, [])

  // 2B: Lock acquisition itself rejects on the post-move tag phase -> must STILL resolve movedToFolderId!
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  let lockCalls = 0
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      locks: {
        request: async (_name: string, _opts: unknown, cb: () => Promise<unknown>) => {
          lockCalls += 1
          if (lockCalls >= 2) {
            throw new Error('Injected governance lock failure')
          }
          return cb()
        }
      }
    }
  })
  try {
    const res2B = await applyAutoRoutingForBookmark(
      { id: 'bm-2b', parentId: '1', title: 'Repo', url: 'https://github.com/curator/2b' },
      {
        loadRules: async () => [ruleDev],
        getTree: async () => makeSampleTree(),
        moveBookmark: async () => {},
        addTagsToBookmark: async () => {},
        getInboxFolderIds: async () => [],
        getInboxFolderTitles: async () => []
      }
    )
    assert.equal(res2B.applied, true)
    assert.equal(res2B.ruleId, 'rule-same-id')
    assert.equal(res2B.movedToFolderId, '21')
    assert.equal(res2B.targetFolderPath, '开发 / GitHub')
    assert.deepEqual(res2B.appliedTags, [])
  } finally {
    if (prevNavDesc) {
      Object.defineProperty(globalThis, 'navigator', prevNavDesc)
    } else {
      delete (globalThis as { navigator?: unknown }).navigator
    }
  }
})
