import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import {
  BOOKMARK_TAG_TAGS_LIMIT,
  normalizeBookmarkTags
} from '../../shared/bookmark-tags.js'
import { buildTagInventory } from '../../shared/tag-manager.js'
import {
  createBookmarkRoutingRule,
  planBookmarkRoutingMatches
} from '../../shared/domain-rules.js'
import type { BookmarkRecord, FolderRecord } from '../../shared/types.js'
import {
  navigateToOptionsSectionHash,
  normalizeOptionsSectionKey,
  subscribeToOptionsSectionChanges
} from '../options-section-store.js'
import { resolveSettingsSearchTarget, searchSettings } from '../settings-search.js'
import {
  STALE_BOOKMARKS_LIMIT,
  buildBookmarkInsights,
  buildRoutingFolderOptions,
  captureRoutingRulePosition,
  collectPendingInboxBookmarkIds,
  describeRoutingRuleCondition,
  describeRoutingRuleTarget,
  ensureRoutingFolderPath,
  filterRoutingMatchesForTagCap,
  isSameRoutingRuleCondition,
  loadPowerToolboxBookmarksOnlySnapshot,
  loadPowerToolboxLibrarySnapshot,
  normalizeRoutingFolderQuery,
  normalizeRoutingRulePatternInput,
  parseRuleTagsInput,
  reconcileUrlCleanerSelection,
  reorderRoutingRules,
  restoreRoutingRule,
  resolveRulesForPlanning,
  isImeComposingKeyEvent,
  resolveRuleTargetFolder,
  resolveTagMergeCandidateState
} from './power-toolbox.js'

function makeFolder(overrides: Partial<FolderRecord> & { id: string; title: string; path: string }): FolderRecord {
  return {
    id: overrides.id,
    title: overrides.title,
    path: overrides.path,
    normalizedTitle: overrides.title.toLowerCase(),
    normalizedPath: overrides.path.toLowerCase(),
    depth: overrides.depth ?? overrides.path.split(' / ').length,
    folderCount: overrides.folderCount ?? 0,
    bookmarkCount: overrides.bookmarkCount ?? 0
  }
}

function makeBookmark(
  overrides: Partial<BookmarkRecord> & { id: string; title: string; url: string; path: string }
): BookmarkRecord {
  return {
    id: overrides.id,
    title: overrides.title,
    url: overrides.url,
    displayUrl: overrides.url,
    normalizedTitle: overrides.title.toLowerCase(),
    normalizedUrl: overrides.url.toLowerCase(),
    duplicateKey: overrides.url.toLowerCase(),
    domain: overrides.domain ?? new URL(overrides.url).hostname.replace(/^www\./, ''),
    path: overrides.path,
    ancestorIds: overrides.ancestorIds ?? ['1'],
    parentId: overrides.parentId ?? '1',
    index: overrides.index ?? 0,
    dateAdded: overrides.dateAdded ?? Date.now()
  }
}

test('registers tags, url-cleaner, rules, and ai:history sections for navigation and search', () => {
  assert.equal(normalizeOptionsSectionKey('tags'), 'tags')
  assert.equal(normalizeOptionsSectionKey('insights'), 'tags')
  assert.equal(normalizeOptionsSectionKey('bookmark-history'), 'ai')
  assert.equal(normalizeOptionsSectionKey('url-cleaner'), 'url-cleaner')
  assert.equal(normalizeOptionsSectionKey('rules'), 'rules')

  assert.ok(searchSettings('标签管理').some((item) => item.section === 'tags'))
  assert.ok(searchSettings('utm 追踪参数').some((item) => item.section === 'url-cleaner'))
  assert.ok(searchSettings('自动归类规则').some((item) => item.section === 'rules'))
  assert.ok(searchSettings('AI 整理记录').some((item) => item.section === 'ai' && item.anchor === 'history'))

  assert.equal(resolveSettingsSearchTarget('ai', 'history')?.targetId, 'ai-tab-history')
  assert.equal(resolveSettingsSearchTarget('url-cleaner', 'structure')?.targetId, 'url-cleaner-tab-structure')
})

test('navigateToOptionsSectionHash defaults revealTarget to true and allows suppressing target reveal for sub-tab switches', () => {
  const previousWindow = globalThis.window
  const pushedHashes: string[] = []
  const receivedEvents: boolean[] = []
  const fakeWindow = {
    location: { hash: '#url-cleaner' },
    history: {
      pushState(_state: unknown, _title: string, url?: string | URL | null) {
        const nextHash = String(url ?? '')
        pushedHashes.push(nextHash)
        fakeWindow.location.hash = nextHash
      }
    }
  }
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: fakeWindow
  })
  const unsubscribe = subscribeToOptionsSectionChanges((event) => {
    receivedEvents.push(event.revealTarget)
  })
  try {
    navigateToOptionsSectionHash('#url-cleaner:replace', { revealTarget: false })
    navigateToOptionsSectionHash('#url-cleaner:replace')
    navigateToOptionsSectionHash('#insights:tags', { revealTarget: false })
    assert.deepEqual(pushedHashes, ['#url-cleaner:replace', '#insights:tags'])
    assert.deepEqual(receivedEvents, [false, true, false])
  } finally {
    unsubscribe()
    if (previousWindow === undefined) {
      Reflect.deleteProperty(globalThis, 'window')
    } else {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: previousWindow
      })
    }
  }
})

test('resolves shorthand folder paths against bookmarks bar so routed items do not re-trigger moves', () => {
  const folders: FolderRecord[] = [
    makeFolder({ id: '1', title: '书签栏', path: '书签栏', depth: 1, folderCount: 1 }),
    makeFolder({ id: '10', title: '开发', path: '书签栏 / 开发', depth: 2, folderCount: 1 }),
    makeFolder({ id: '11', title: 'GitHub', path: '书签栏 / 开发 / GitHub', depth: 3 })
  ]

  const rule = createBookmarkRoutingRule({
    enabled: true,
    name: 'GitHub',
    field: 'domain',
    operator: 'equals',
    pattern: 'github.com',
    targetFolderPath: '开发/GitHub',
    addTags: ['开源']
  })

  const resolved = resolveRulesForPlanning([rule], folders)
  assert.equal(resolved[0].targetFolderPath, '书签栏 / 开发 / GitHub')

  const alreadySorted = makeBookmark({
    id: 'bm-1',
    title: 'Curator',
    url: 'https://github.com/org/curator',
    path: '书签栏 / 开发 / GitHub',
    parentId: '11',
    ancestorIds: ['1', '10', '11']
  })
  const unsorted = makeBookmark({
    id: 'bm-2',
    title: 'Vite',
    url: 'https://github.com/vitejs/vite',
    path: '书签栏',
    parentId: '1',
    ancestorIds: ['1']
  })

  const matches = planBookmarkRoutingMatches(resolved, [alreadySorted, unsorted], {
    'bm-1': ['开源']
  })

  assert.equal(matches.length, 1)
  assert.equal(matches[0].bookmarkId, 'bm-2')
  assert.equal(matches[0].needsMove, true)
  assert.deepEqual(matches[0].addTags, ['开源'])
})

test('creates nested target folders once and caches across repeated calls', async () => {
  const folders: FolderRecord[] = [
    makeFolder({ id: '1', title: '书签栏', path: '书签栏', depth: 1 })
  ]
  const folderCache = new Map<string, string>()
  const createdLog: Array<{ parentId: string; title: string }> = []
  let nextId = 100

  const fakeCreateFolder = async (details: { parentId: string; title: string }) => {
    createdLog.push(details)
    nextId += 1
    return { id: String(nextId) }
  }

  const first = await ensureRoutingFolderPath('技术/前端', folders, folderCache, fakeCreateFolder)
  assert.equal(first.createdCount, 2)
  assert.equal(first.folderId, '102')
  assert.deepEqual(createdLog, [
    { parentId: '1', title: '技术' },
    { parentId: '101', title: '前端' }
  ])

  const second = await ensureRoutingFolderPath('技术/前端', folders, folderCache, fakeCreateFolder)
  assert.equal(second.createdCount, 0)
  assert.equal(second.folderId, '102')
  assert.equal(createdLog.length, 2)

  const sibling = await ensureRoutingFolderPath('技术/后端', folders, folderCache, fakeCreateFolder)
  assert.equal(sibling.createdCount, 1)
  assert.equal(sibling.folderId, '103')
  assert.deepEqual(createdLog[2], { parentId: '101', title: '后端' })

  const resolution = resolveRuleTargetFolder('技术/后端', folders)
  assert.equal(resolution.existingFolder?.id, '103')
})

test('collects pending inbox bookmark ids from both inbox state and inbox folder descendants', () => {
  const folders: FolderRecord[] = [
    makeFolder({ id: '1', title: '书签栏', path: '书签栏', depth: 1 }),
    makeFolder({ id: '50', title: '待整理', path: '书签栏 / 待整理', depth: 2 })
  ]
  const bookmarks: BookmarkRecord[] = [
    makeBookmark({ id: 'bm-1', title: 'Inbox Item', url: 'https://a.test', path: '书签栏', parentId: '1', ancestorIds: ['1'] }),
    makeBookmark({ id: 'bm-2', title: 'In Inbox Folder', url: 'https://b.test', path: '书签栏 / 待整理', parentId: '50', ancestorIds: ['1', '50'] }),
    makeBookmark({ id: 'bm-3', title: 'Already Moved', url: 'https://c.test', path: '书签栏', parentId: '1', ancestorIds: ['1'] })
  ]

  const pending = collectPendingInboxBookmarkIds(
    bookmarks,
    folders,
    {
      version: 1,
      folderId: '50',
      items: [
        {
          captureId: 'cap-1',
          bookmarkId: 'bm-1',
          url: 'https://a.test',
          title: 'Inbox Item',
          inboxFolderId: '50',
          originalParentId: '1',
          status: 'needs-review',
          createdAt: 1,
          updatedAt: 1
        },
        {
          captureId: 'cap-3',
          bookmarkId: 'bm-3',
          url: 'https://c.test',
          title: 'Already Moved',
          inboxFolderId: '50',
          originalParentId: '1',
          status: 'moved',
          createdAt: 1,
          updatedAt: 1
        }
      ]
    },
    null
  )

  assert.equal(pending.has('bm-1'), true)
  assert.equal(pending.has('bm-2'), true)
  assert.equal(pending.has('bm-3'), false)
})

test('parses comma and semicolon delimited rule tags with deduplication', () => {
  assert.deepEqual(
    parseRuleTagsInput('前端, React，react； 文档、 开源 '),
    ['前端', 'React', '文档', '开源']
  )

  const overloadedInput = Array.from(
    { length: 15 },
    (_unused, index) => `#tag-${index + 1}`
  ).join('；')
  const parsedOverloaded = parseRuleTagsInput(`#tag-1, tag-1; ${overloadedInput}`)
  assert.equal(parsedOverloaded.length, BOOKMARK_TAG_TAGS_LIMIT)
  assert.deepEqual(
    parsedOverloaded,
    normalizeBookmarkTags(
      Array.from({ length: 15 }, (_unused, index) => `#tag-${index + 1}`)
    )
  )

  assert.deepEqual(
    parseRuleTagsInput('#React, ##TypeScript, react, 标签：工具'),
    normalizeBookmarkTags(['#React', '##TypeScript', 'react', '标签：工具'])
  )
})

test('buildBookmarkInsights computes stale bookmarks older than 180 days sorted oldest first and capped at 12', () => {
  const dayMs = 24 * 60 * 60 * 1000
  const referenceNow = Date.UTC(2026, 10, 24, 12, 0, 0)

  const staleItems = Array.from({ length: 15 }, (_unused, index) => {
    const ageDays = 185 + index * 10
    return makeBookmark({
      id: `stale-${index + 1}`,
      title: `Old Site ${index + 1}`,
      url: `https://old-${index + 1}.example.test/page`,
      path: '书签栏 / 归档',
      dateAdded: referenceNow - ageDays * dayMs
    })
  })

  const boundaryBookmark = makeBookmark({
    id: 'boundary-180',
    title: 'Exactly 180 Days',
    url: 'https://boundary.example.test',
    path: '书签栏',
    dateAdded: referenceNow - 180 * dayMs
  })

  const recentBookmark = makeBookmark({
    id: 'recent-10',
    title: 'Recent Page',
    url: 'https://recent.example.test',
    path: '书签栏 / 近期',
    dateAdded: referenceNow - 10 * dayMs
  })

  const invalidDateBookmark = makeBookmark({
    id: 'no-date',
    title: 'Missing Date',
    url: 'https://nodate.example.test',
    path: '书签栏',
    dateAdded: 0
  })

  const summary = buildBookmarkInsights(
    [...staleItems, boundaryBookmark, recentBookmark, invalidDateBookmark],
    referenceNow
  )

  assert.equal(summary.totalCount, 18)
  assert.equal(summary.addedLast30Days, 1)
  assert.equal(summary.staleCount, 15)
  assert.equal(summary.staleBookmarks.length, STALE_BOOKMARKS_LIMIT)
  assert.equal(summary.staleBookmarks[0]?.id, 'stale-15')
  assert.equal(summary.staleBookmarks[0]?.ageDays, 325)
  assert.equal(summary.staleBookmarks[0]?.domain, 'old-15.example.test')
  assert.equal(summary.staleBookmarks[0]?.folderPath, '书签栏 / 归档')
  assert.equal(summary.staleBookmarks[11]?.id, 'stale-4')
  assert.equal(summary.staleBookmarks[11]?.ageDays, 215)
  assert.equal(
    summary.staleBookmarks.some((item) => item.id === 'boundary-180' || item.id === 'recent-10' || item.id === 'no-date'),
    false
  )
})

test('filterRoutingMatchesForTagCap excludes tag-only matches already at 12-tag cap and trims partial slots', () => {
  const rule = createBookmarkRoutingRule({
    id: 'rule-cap',
    enabled: true,
    name: '前端归类',
    field: 'domain',
    operator: 'contains',
    pattern: 'example.test',
    targetFolderPath: '书签栏 / 前端',
    addTags: ['新增A', '新增B', '新增C']
  })

  const twelveTags = ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10', 't11', 't12']
  const tenTags = ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10']

  const planned = planBookmarkRoutingMatches(
    [rule],
    [
      {
        id: 'bm-full-same-folder',
        title: 'Already Full In Folder',
        url: 'https://a.example.test',
        domain: 'a.example.test',
        path: '书签栏 / 前端'
      },
      {
        id: 'bm-full-needs-move',
        title: 'Full Tags Needs Move',
        url: 'https://b.example.test',
        domain: 'b.example.test',
        path: '书签栏 / 杂项'
      },
      {
        id: 'bm-partial-slots',
        title: 'Two Slots Left',
        url: 'https://c.example.test',
        domain: 'c.example.test',
        path: '书签栏 / 前端'
      }
    ],
    {
      'bm-full-same-folder': twelveTags,
      'bm-full-needs-move': twelveTags,
      'bm-partial-slots': tenTags
    }
  )

  const filtered = filterRoutingMatchesForTagCap(planned, {
    'bm-full-same-folder': twelveTags,
    'bm-full-needs-move': twelveTags,
    'bm-partial-slots': tenTags
  })

  assert.deepEqual(
    filtered.map((match) => match.bookmarkId),
    ['bm-full-needs-move', 'bm-partial-slots']
  )
  assert.equal(filtered[0]?.needsMove, true)
  assert.equal(filtered[0]?.needsTags, false)
  assert.deepEqual(filtered[0]?.addTags, [])
  assert.equal(filtered[1]?.needsMove, false)
  assert.equal(filtered[1]?.needsTags, true)
  assert.deepEqual(filtered[1]?.addTags, ['新增A', '新增B'])
})

test('reorderRoutingRules moves rules up and down without mutating original array', () => {
  const first = createBookmarkRoutingRule({
    id: 'r1',
    enabled: true,
    name: 'R1',
    field: 'domain',
    operator: 'contains',
    pattern: 'a.com',
    targetFolderPath: 'A',
    addTags: []
  })
  const second = createBookmarkRoutingRule({
    id: 'r2',
    enabled: true,
    name: 'R2',
    field: 'domain',
    operator: 'contains',
    pattern: 'b.com',
    targetFolderPath: 'B',
    addTags: []
  })
  const third = createBookmarkRoutingRule({
    id: 'r3',
    enabled: true,
    name: 'R3',
    field: 'domain',
    operator: 'contains',
    pattern: 'c.com',
    targetFolderPath: 'C',
    addTags: []
  })
  const original = [first, second, third]

  const movedUp = reorderRoutingRules(original, 'r2', 'up')
  assert.deepEqual(movedUp.map((rule) => rule.id), ['r2', 'r1', 'r3'])
  assert.deepEqual(original.map((rule) => rule.id), ['r1', 'r2', 'r3'])

  const movedDown = reorderRoutingRules(original, 'r2', 'down')
  assert.deepEqual(movedDown.map((rule) => rule.id), ['r1', 'r3', 'r2'])

  assert.deepEqual(reorderRoutingRules(original, 'r1', 'up').map((rule) => rule.id), ['r1', 'r2', 'r3'])
  assert.deepEqual(reorderRoutingRules(original, 'r3', 'down').map((rule) => rule.id), ['r1', 'r2', 'r3'])
})

test('routing rule helpers keep pasted hosts, spot same conditions and restore a deleted rule between its neighbours', () => {
  assert.equal(normalizeRoutingRulePatternInput('domain', 'https://www.GitHub.com/features?tab=1'), 'github.com')
  assert.equal(normalizeRoutingRulePatternInput('domain', '*.Example.org.'), 'example.org')
  assert.equal(normalizeRoutingRulePatternInput('domain', 'localhost:3000'), 'localhost')
  assert.equal(normalizeRoutingRulePatternInput('domain', 'github'), 'github')
  assert.equal(normalizeRoutingRulePatternInput('url', '  /Docs/  '), '/Docs/')
  assert.equal(describeRoutingRuleCondition({ field: 'title', operator: 'startsWith' }), '标题开头是')

  assert.equal(isSameRoutingRuleCondition(
    { field: 'domain', operator: 'contains', pattern: 'www.github.com' },
    { field: 'domain', operator: 'contains', pattern: 'GitHub.com' }
  ), true)
  assert.equal(isSameRoutingRuleCondition(
    { field: 'domain', operator: 'equals', pattern: 'github.com' },
    { field: 'domain', operator: 'contains', pattern: 'github.com' }
  ), false)
  assert.equal(isSameRoutingRuleCondition(
    { field: 'title', operator: 'contains', pattern: 'Docs' },
    { field: 'url', operator: 'contains', pattern: 'docs' }
  ), false)

  const makeRule = (id: string) => createBookmarkRoutingRule({
    id,
    enabled: true,
    name: id,
    field: 'domain',
    operator: 'equals',
    pattern: id + '.example',
    targetFolderPath: '',
    addTags: ['tag']
  })
  const [ruleA, ruleB, ruleC, ruleD] = ['a', 'b', 'c', 'd'].map(makeRule)
  const position = captureRoutingRulePosition([ruleA, ruleB, ruleC], 'b')
  assert.deepEqual(position, { index: 1, precedingRuleIds: ['a'], followingRuleIds: ['c'] })
  assert.equal(captureRoutingRulePosition([ruleA], 'missing'), null)
  if (!position) return
  assert.deepEqual(restoreRoutingRule([ruleD, ruleA, ruleC], ruleB, position).map((rule) => rule.id), ['d', 'a', 'b', 'c'])
  assert.deepEqual(restoreRoutingRule([ruleC], ruleB, position).map((rule) => rule.id), ['b', 'c'])
  assert.deepEqual(restoreRoutingRule([ruleA, ruleB, ruleC], ruleB, position).map((rule) => rule.id), ['a', 'b', 'c'])
})

test('routing folder options show real paths and refuse folders that a stored path cannot find again', () => {
  const folders = [
    makeFolder({ id: '1', title: '书签栏', path: '书签栏', depth: 1 }),
    makeFolder({ id: '10', title: '开发', path: '书签栏 / 开发', depth: 2 }),
    makeFolder({ id: '11', title: 'GitHub', path: '书签栏 / 开发 / GitHub', depth: 3 }),
    makeFolder({ id: '12', title: 'AI/ML', path: '书签栏 / AI/ML', depth: 2 })
  ]
  const options = buildRoutingFolderOptions(folders)
  assert.deepEqual(
    options.map((option) => [option.id, option.parentPath, option.title, option.targetable]),
    [
      ['1', '', '书签栏', true],
      ['10', '书签栏', '开发', true],
      ['11', '书签栏 / 开发', 'GitHub', true],
      ['12', '书签栏', 'AI/ML', false]
    ]
  )
  assert.equal(normalizeRoutingFolderQuery('开发/GitHub'), '开发/github')
  assert.ok(options[2].searchKey.includes(normalizeRoutingFolderQuery('开发 / GitHub')))
  assert.deepEqual(describeRoutingRuleTarget('开发/GitHub', folders), { path: '书签栏 / 开发 / GitHub', folderId: '11', exists: true })
  assert.deepEqual(describeRoutingRuleTarget('技术/前端', folders), { path: '书签栏 / 技术 / 前端', folderId: '', exists: false })
  assert.deepEqual(describeRoutingRuleTarget('技术/前端', null), { path: '技术 / 前端', folderId: '', exists: true })
  assert.equal(describeRoutingRuleTarget('  ', folders), null)
})

test('reconcileUrlCleanerSelection auto-selects only on initial scan and preserves empty user selection afterwards', () => {
  const initialSelection = reconcileUrlCleanerSelection(new Set(), ['b1', 'b2', 'b3'], false)
  assert.deepEqual([...initialSelection], ['b1', 'b2', 'b3'])

  const userClearedSelection = reconcileUrlCleanerSelection(new Set(), ['b1', 'b2', 'b3'], true)
  assert.deepEqual([...userClearedSelection], [])

  const partialRetained = reconcileUrlCleanerSelection(new Set(['b2', 'b3', 'removed']), ['b1', 'b3'], true)
  assert.deepEqual([...partialRetained], ['b3'])

  const initialExcludingBlocked = reconcileUrlCleanerSelection(
    new Set(),
    ['b1', 'b2', 'b3'],
    false,
    new Set(['b2'])
  )
  assert.deepEqual([...initialExcludingBlocked], ['b1', 'b3'])

  const retainedExcludingBlocked = reconcileUrlCleanerSelection(
    new Set(['b1', 'b2']),
    ['b1', 'b2', 'b3'],
    true,
    new Set(['b2'])
  )
  assert.deepEqual([...retainedExcludingBlocked], ['b1'])
})

test('loadPowerToolboxBookmarksOnlySnapshot reads bookmark tree without loading tag storage', async () => {
  const globalRecord = globalThis as { chrome?: unknown }
  const previousChrome = globalRecord.chrome
  let storageReadCount = 0

  globalRecord.chrome = {
    bookmarks: {
      getTree: (callback?: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) => {
        const tree: chrome.bookmarks.BookmarkTreeNode[] = [
          {
            id: '0',
            title: '',
            syncing: false,
            children: [
              {
                id: '1',
                parentId: '0',
                title: '书签栏',
                syncing: false,
                children: [
                  {
                    id: '10',
                    parentId: '1',
                    title: 'Example',
                    url: 'https://example.test/?utm_source=test',
                    syncing: false
                  }
                ]
              }
            ]
          }
        ]
        if (typeof callback === 'function') {
          callback(tree)
          return
        }
        return Promise.resolve(tree)
      }
    },
    storage: {
      local: {
        get: () => {
          storageReadCount += 1
          throw new Error('storage.local.get should not be called by loadPowerToolboxBookmarksOnlySnapshot')
        }
      }
    },
    runtime: {}
  }

  try {
    const snapshot = await loadPowerToolboxBookmarksOnlySnapshot()
    assert.equal(storageReadCount, 0)
    assert.equal(snapshot.extracted.bookmarks.length, 1)
    assert.equal(snapshot.extracted.bookmarks[0]?.id, '10')
    assert.equal(snapshot.extracted.bookmarks[0]?.url, 'https://example.test/?utm_source=test')
    assert.ok(snapshot.loadedAt > 0)
  } finally {
    if (previousChrome === undefined) {
      delete globalRecord.chrome
    } else {
      globalRecord.chrome = previousChrome
    }
  }
})

test('settings search resolves url-cleaner auto-clean toggle target', () => {
  const target = resolveSettingsSearchTarget('url-cleaner', 'auto-clean')
  assert.ok(target)
  assert.equal(target?.targetId, 'url-cleaner-auto-clean-toggle')
  assert.equal(target?.label, '收藏新书签时自动净化追踪参数')

  const matches = searchSettings('自动净化 追踪参数')
  assert.equal(matches[0]?.id, 'url-cleaner:auto-clean')
})

test('options power-toolbox panels enforce P1/P2 performance, batch control, undo, token and a11y contracts', async () => {
  const readSource = (relativePath: string) =>
    readFile(path.resolve(process.cwd(), relativePath), 'utf8')

  const [
    urlCleanerSource,
    domainRulesSource,
    folderStructureSource
  ] = await Promise.all([
    readSource('src/options/components/UrlCleanerSection.tsx'),
    readSource('src/options/components/DomainRulesSection.tsx'),
    readSource('src/options/components/FolderStructureCleanerPanel.tsx')
  ])

  for (const [label, source] of [
    ['UrlCleanerSection', urlCleanerSource],
    ['DomainRulesSection', domainRulesSource]
  ] as const) {
    assert.doesNotMatch(
      source,
      /\bgetBookmarkById\b/,
      `${label} must validate nodes against a pre-indexed liveTree rather than calling getBookmarkById per item`
    )
  }

  const readChunkSize = (source: string, constantName: string) => {
    const match = source.match(new RegExp(`const\\s+${constantName}\\s*=\\s*(\\d+)`))
    return match ? Number(match[1]) : NaN
  }

  for (const [label, size] of [
    ['UrlCleanerSection', readChunkSize(urlCleanerSource, 'CLEAN_BATCH_CHUNK_SIZE')],
    ['DomainRulesSection', readChunkSize(domainRulesSource, 'ROUTING_APPLY_CHUNK_SIZE')]
  ] as const) {
    assert.ok(
      size >= 50 && size <= 100,
      `${label} batch chunk size (${size}) must stay within 50-100`
    )
  }

  assert.match(urlCleanerSource, /id="url-cleaner-auto-clean-toggle"/)
  assert.match(urlCleanerSource, /active=\{active && activeTab === 'structure'\}/)
  assert.match(urlCleanerSource, /handleStopClean/)

  assert.match(domainRulesSource, /removeEmptyBookmarkFolderIfUnused/)
  assert.match(domainRulesSource, /disabled=\{isBusy \|\| !lastAppliedUndo\}/)
  assert.match(domainRulesSource, /handleStopRouting/)

  for (const [label, source] of [
    ['UrlCleanerSection', urlCleanerSource],
    ['DomainRulesSection', domainRulesSource],
    ['FolderStructureCleanerPanel', folderStructureSource]
  ] as const) {
    assert.doesNotMatch(source, /\bbg-ds-bg-page\b/, `${label} must use bg-ds-page instead of bg-ds-bg-page`)
  }
})

test('R5-4: resolveTagMergeCandidateState and IME guard enforce canonical behavior', () => {
  const inventory = [
    { tag: 'Source', totalCount: 3 },
    { tag: 'Rust', totalCount: 5 },
    { tag: 'Big Data', totalCount: 2 },
    { tag: 'Source Docs', totalCount: 1 },
    { tag: '网页设计', totalCount: 4 },
    { tag: 'Alpha', totalCount: 1 },
    { tag: 'Beta', totalCount: 1 },
    { tag: 'Gamma', totalCount: 1 },
    { tag: 'Delta', totalCount: 1 },
    { tag: 'Epsilon', totalCount: 1 }
  ]

  // 1. #Rust and Big  Data normalize identically to submit validation -> match existing pills, NEVER new-tag
  const hashRust = resolveTagMergeCandidateState('#Rust', 'Source', inventory)
  assert.equal(hashRust.kind, 'candidates')
  assert.equal(hashRust.exactExistingTarget?.tag, 'Rust')
  assert.equal(hashRust.resolvedSubmitTarget, 'Rust')
  assert.deepEqual(hashRust.candidates.map((c) => c.tag), ['Rust'])

  const spacedBigData = resolveTagMergeCandidateState('Big  Data', 'Source', inventory)
  assert.equal(spacedBigData.kind, 'candidates')
  assert.equal(spacedBigData.exactExistingTarget?.tag, 'Big Data')
  assert.equal(spacedBigData.resolvedSubmitTarget, 'Big Data')

  // 2. #Source and Source -> same-source warning, NEVER new-tag and NEVER masked by Source Docs
  const hashSource = resolveTagMergeCandidateState('#Source', 'Source', inventory)
  assert.equal(hashSource.kind, 'same-source')
  assert.deepEqual(hashSource.candidates, [])

  const rawSource = resolveTagMergeCandidateState('Source', 'Source', inventory)
  assert.equal(rawSource.kind, 'same-source')
  assert.deepEqual(rawSource.candidates, [])

  // 3. Disallowed generic tag "网页" -> invalid error, NEVER masked by substring candidate "网页设计"
  const genericTag = resolveTagMergeCandidateState('网页', 'Source', inventory)
  assert.equal(genericTag.kind, 'invalid')
  assert.deepEqual(genericTag.candidates, [])
  assert.ok(genericTag.message.length > 0)

  // 4. Case-insensitive match rUsT -> selects Rust AND submits canonical 'Rust'
  const mixedCase = resolveTagMergeCandidateState('rUsT', 'Source', inventory)
  assert.equal(mixedCase.kind, 'candidates')
  assert.equal(mixedCase.exactExistingTarget?.tag, 'Rust')
  assert.equal(mixedCase.resolvedSubmitTarget, 'Rust')

  // 5. Genuinely new valid tag -> bounded new-tag hint
  const brandNew = resolveTagMergeCandidateState('全栈架构', 'Source', inventory)
  assert.equal(brandNew.kind, 'new-tag')
  assert.equal(brandNew.message, '将合并至新标签『全栈架构』')
  assert.equal(brandNew.resolvedSubmitTarget, '全栈架构')

  // 6. Empty draft caps at 8 candidates; single-tag inventory keeps slot populated via empty-hint
  const emptyDraft = resolveTagMergeCandidateState('', 'Source', inventory)
  assert.equal(emptyDraft.kind, 'candidates')
  assert.equal(emptyDraft.candidates.length, 8)

  const soloInventory = resolveTagMergeCandidateState('', 'Source', [{ tag: 'Source', totalCount: 1 }])
  assert.equal(soloInventory.kind, 'empty-hint')
  assert.ok(soloInventory.message.length > 0)

  // 7. IME composition guard
  assert.equal(isImeComposingKeyEvent({ nativeEvent: { isComposing: true }, keyCode: 13 }), true)
  assert.equal(isImeComposingKeyEvent({ keyCode: 229 }), true)
  assert.equal(isImeComposingKeyEvent({ nativeEvent: { isComposing: false }, keyCode: 13 }), false)
})

test('R5-4: TagManagerPanel and DomainRulesSection enforce no datalist, fixed candidate slot, no nested borders, and control-level 4px grid', async () => {
  const readSource = (relativePath: string) =>
    readFile(path.resolve(process.cwd(), relativePath), 'utf8')
  const [tagSource, rulesSource, ruleEditorSource, folderPickerSource] = await Promise.all([
    readSource('src/options/components/TagManagerPanel.tsx'),
    readSource('src/options/components/DomainRulesSection.tsx'),
    readSource('src/options/components/RoutingRuleEditor.tsx'),
    readSource('src/options/components/RoutingFolderPicker.tsx')
  ])

  // 1. TagManagerPanel: no <datalist>, always-mounted fixed-height candidate slot (h-8 flex-nowrap), fixed-height pills (h-6 shrink-0), IME & busy guards, canonical case submit
  assert.doesNotMatch(tagSource, /<datalist\b|\blist=\{/, 'TagManagerPanel must not render native <datalist> or input list attribute')
  assert.match(tagSource, /resolveTagMergeCandidateState\(draftTargetTag, item\.tag, inventory\)/)
  assert.match(tagSource, /resolvedSubmitTarget: normalizedTarget/)
  assert.match(tagSource, /isImeComposingKeyEvent\(event\)/)
  assert.match(tagSource, /className="flex h-8 w-full min-w-0 flex-nowrap items-center gap-2 overflow-x-auto overflow-y-hidden whitespace-nowrap/)
  assert.ok(tagSource.includes('[scrollbar-width:none]'))
  assert.match(tagSource, /inline-flex h-6 shrink-0 cursor-pointer/)

  // 2. Borderless nested editors
  const inlineEditorMatch = tagSource.match(/const INLINE_EDITOR_CLASS =\s*([\s\S]*?\n)/)
  assert.ok(inlineEditorMatch)
  assert.match(inlineEditorMatch[0], /border-t\b/)
  assert.doesNotMatch(inlineEditorMatch[0], /(?:^|['"\s])border(?:['"\s])/)

  // 3. Rule targets are picked from existing folders instead of typed as a path
  assert.match(rulesSource, /<RoutingRuleEditor\b/)
  assert.match(ruleEditorSource, /<RoutingFolderPicker\b/)
  assert.match(folderPickerSource, /from '@base-ui\/react\/combobox'/)
  assert.doesNotMatch(rulesSource + ruleEditorSource, /目标文件夹路径/)

  // 4. Panel-level AND control-level 4px spacing audit
  const non4pxPattern = /\b(?:[mp][trblxy]?|gap|space-[xy]|inset|top|right|bottom|left)-(?:0\.5|1\.5|2\.5|3\.5|5|7|9|11|13|15)\b/
  const extractOpenTags = (src: string, tagName: string): string[] => {
    const tags: string[] = []
    let i = 0
    while (i < src.length) {
      const start = src.indexOf('<' + tagName, i)
      if (start === -1) break
      const after = src[start + 1 + tagName.length]
      if (after && /[A-Za-z0-9_]/.test(after)) { i = start + 1; continue }
      let j = start + 1 + tagName.length
      let depth = 0
      let str: string | null = null
      while (j < src.length) {
        const ch = src[j]
        if (str) {
          if (ch === '\\') { j += 2; continue }
          if (ch === str) str = null
        } else {
          if (ch === '"' || ch === "'" || ch === '`') str = ch
          else if (ch === '{') depth += 1
          else if (ch === '}') depth -= 1
          else if (ch === '>' && depth === 0) break
        }
        j += 1
      }
      tags.push(src.slice(start, j + 1))
      i = j + 1
    }
    return tags
  }

  for (const [name, src] of [
    ['TagManagerPanel', tagSource],
    ['DomainRulesSection', rulesSource],
    ['RoutingRuleEditor', ruleEditorSource],
    ['RoutingFolderPicker', folderPickerSource]
  ] as const) {
    assert.doesNotMatch(src, non4pxPattern, `${name} must not contain non-4px spacing utilities`)
    for (const btn of extractOpenTags(src, 'Button').filter((t) => /size="sm"/.test(t))) {
      assert.ok(btn.includes('!px-3') || btn.includes('CONTROL_SM_PX_CLASS'), `${name} sm Button must override px-2.5 to !px-3: ${btn.slice(0, 80)}`)
    }
    for (const inp of extractOpenTags(src, 'Input').filter((t) => /size="sm"/.test(t))) {
      assert.ok(inp.includes('!px-3') || inp.includes('CONTROL_SM_PX_CLASS') || inp.includes('!pl-3'), `${name} sm Input must override px-2.5 to 4px grid: ${inp.slice(0, 80)}`)
    }
    for (const sel of extractOpenTags(src, 'Select')) {
      assert.ok(sel.includes('!gap-2'), `${name} Select must override gap-1.5 to !gap-2: ${sel.slice(0, 80)}`)
    }
    for (const badge of extractOpenTags(src, 'Badge')) {
      assert.ok(badge.includes('!py-1'), `${name} Badge must override py-0.5 to !py-1: ${badge.slice(0, 80)}`)
    }
  }
})

test('T19: overlapping loadPowerToolboxLibrarySnapshot reads fresh bookmark tree instead of reusing stale in-flight empty tree', async () => {
  const originalChrome = globalThis.chrome
  let getTreeCalls = 0
  let resolveFirstTree: ((tree: chrome.bookmarks.BookmarkTreeNode[]) => void) | null = null
  const emptyTree: chrome.bookmarks.BookmarkTreeNode[] = [
    { id: '0', title: '', syncing: false, children: [{ id: '1', parentId: '0', title: '书签栏', syncing: false, children: [] }] }
  ]
  const populatedTree: chrome.bookmarks.BookmarkTreeNode[] = [
    {
      id: '0',
      title: '',
      syncing: false,
      children: [
        {
          id: '1',
          parentId: '0',
          title: '书签栏',
          syncing: false,
          children: [{ id: 'bm-t19', parentId: '1', title: 'Tagged Bookmark', url: 'https://example.test/t19', syncing: false }]
        }
      ]
    }
  ]
  const storedTagIndex = {
    version: 1,
    updatedAt: 1000,
    records: {
      'bm-t19': {
        schemaVersion: 1,
        bookmarkId: 'bm-t19',
        url: 'https://example.test/t19',
        normalizedUrl: 'https://example.test/t19',
        duplicateKey: 'https://example.test/t19',
        title: 'Tagged Bookmark',
        path: '书签栏',
        summary: '',
        contentType: 'article',
        topics: [],
        tags: [],
        manualTags: ['alpha'],
        manualUpdatedAt: 1000,
        aliases: [],
        confidence: 1,
        source: 'manual',
        model: '',
        extraction: { status: 'ok', source: 'manual', warnings: [] },
        generatedAt: 1000,
        updatedAt: 1000
      }
    }
  }

  try {
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        runtime: {},
        bookmarks: {
          getTree(callback?: (tree: chrome.bookmarks.BookmarkTreeNode[]) => void) {
            getTreeCalls += 1
            if (getTreeCalls === 1) {
              return new Promise<chrome.bookmarks.BookmarkTreeNode[]>((resolve) => {
                resolveFirstTree = (tree) => {
                  callback?.(tree)
                  resolve(tree)
                }
              })
            }
            callback?.(populatedTree)
            return Promise.resolve(populatedTree)
          }
        },
        storage: {
          local: {
            get(_keys: unknown, callback?: (items: Record<string, unknown>) => void) {
              const items: Record<string, unknown> = { curatorBookmarkTagIndex: storedTagIndex }
              if (typeof callback === 'function') {
                callback(items)
                return undefined
              }
              return Promise.resolve(items)
            }
          }
        }
      }
    })

    const firstRequest = loadPowerToolboxLibrarySnapshot()
    assert.equal(getTreeCalls, 1)

    const secondRequest = loadPowerToolboxLibrarySnapshot()
    const secondSnapshot = await Promise.race([
      secondRequest,
      new Promise<never>((_resolve, reject) =>
        setTimeout(() => reject(new Error('second loadPowerToolboxLibrarySnapshot reused stale in-flight getBookmarkTree promise')), 250)
      )
    ])

    assert.equal(getTreeCalls, 2, 'overlapping snapshot must issue a fresh chrome.bookmarks.getTree call')
    const secondIds = new Set(secondSnapshot.extracted.bookmarks.map((b) => b.id))
    const secondInventory = buildTagInventory(secondSnapshot.tagIndex, secondIds)
    assert.deepEqual(secondInventory.map((item) => ({ tag: item.tag, totalCount: item.totalCount })), [
      { tag: 'alpha', totalCount: 1 }
    ])

    resolveFirstTree?.(emptyTree)
    const firstSnapshot = await firstRequest
    const firstIds = new Set(firstSnapshot.extracted.bookmarks.map((b) => b.id))
    assert.equal(buildTagInventory(firstSnapshot.tagIndex, firstIds).length, 0)
  } finally {
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: originalChrome
    })
  }
})
