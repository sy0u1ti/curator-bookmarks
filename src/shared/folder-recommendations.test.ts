import assert from 'node:assert/strict'
import test from 'node:test'
import { STORAGE_KEYS } from './constants.js'
import type { BookmarkRoutingRule } from './domain-rules.js'
import {
  collectWritableFoldersFromTree,
  computeRecommendedFolders,
  extractRegistrableDomain,
  loadRecentTargetFolderIds,
  normalizeRecentTargetFolderIds,
  recordRecentTargetFolder,
  type RecommendationFolderCandidate
} from './folder-recommendations.js'

const FOLDERS: RecommendationFolderCandidate[] = [
  { id: '1', title: '书签栏', path: '书签栏', rootId: '1' },
  { id: '10', title: '技术文档', path: '书签栏 / 技术文档', rootId: '1' },
  { id: '11', title: 'GitHub 收藏', path: '书签栏 / GitHub 收藏', rootId: '1' },
  { id: '12', title: '杂项收件箱', path: '书签栏 / 杂项收件箱', rootId: '1' },
  { id: '13', title: '设计灵感', path: '书签栏 / 设计灵感', rootId: '1' },
  { id: '14', title: '受管目录', path: '书签栏 / 受管目录', rootId: '1', unmodifiable: 'managed' }
]

const RULES: BookmarkRoutingRule[] = [
  {
    id: 'rule-gh',
    enabled: true,
    name: 'GitHub 规则',
    field: 'domain',
    operator: 'equals',
    pattern: 'github.com',
    targetFolderPath: 'Bookmarks bar / 技术文档',
    addTags: [],
    createdAt: 100
  },
  {
    id: 'rule-disabled',
    enabled: false,
    name: '禁用规则',
    field: 'domain',
    operator: 'equals',
    pattern: 'figma.com',
    targetFolderPath: '设计灵感',
    addTags: [],
    createdAt: 101
  }
]

test('prioritizes rule matches, then highest same-domain share (>=2), then recent targets capped at 3', () => {
  const allBookmarks = [
    { id: 'b1', url: 'https://github.com/a/1', parentId: '11' },
    { id: 'b2', url: 'https://github.com/a/2', parentId: '11' },
    { id: 'b3', url: 'https://github.com/a/3', parentId: '11' },
    { id: 'b4', url: 'https://github.com/b/1', parentId: '12' },
    { id: 'b5', url: 'https://github.com/b/2', parentId: '12' },
    { id: 'b6', url: 'https://github.com/b/3', parentId: '12' },
    { id: 'b7', url: 'https://github.com/b/4', parentId: '12' },
    { id: 'b8', url: 'https://news.ycombinator.com/1', parentId: '12' },
    { id: 'b9', url: 'https://news.ycombinator.com/2', parentId: '12' },
    { id: 'b10', url: 'https://news.ycombinator.com/3', parentId: '12' },
    { id: 'b11', url: 'https://news.ycombinator.com/4', parentId: '12' },
    { id: 'b12', url: 'https://news.ycombinator.com/5', parentId: '12' },
    { id: 'b13', url: 'https://news.ycombinator.com/6', parentId: '12' },
    { id: 'b14', url: 'https://github.com/c/1', parentId: '13' }
  ]

  const recommendations = computeRecommendedFolders({
    targets: [{ id: 'moving-1', title: 'Curator', url: 'https://github.com/makecindy/cindy', parentId: '1' }],
    folders: FOLDERS,
    allBookmarks,
    rules: RULES,
    recentFolderIds: ['deleted-999', '14', '13', '11', '12']
  })

  assert.deepEqual(
    recommendations.map((item) => ({ folderId: item.folderId, reason: item.reason, label: item.reasonLabel })),
    [
      { folderId: '10', reason: 'rule', label: '规则' },
      { folderId: '11', reason: 'domain', label: '同域' },
      { folderId: '12', reason: 'domain', label: '同域' }
    ]
  )
})

test('excludes current parent, managed folders, root id, and stale recent ids while falling back to recent targets', () => {
  const recommendations = computeRecommendedFolders({
    targets: [{ id: 'm2', title: 'Figma', url: 'https://figma.com/file/abc', parentId: '10' }],
    folders: FOLDERS,
    allBookmarks: [{ id: 'x1', url: 'https://figma.com/file/1', parentId: '13' }],
    rules: RULES,
    recentFolderIds: ['0', 'missing', '14', '10', '13', '11']
  })

  assert.deepEqual(
    recommendations.map((item) => ({ folderId: item.folderId, reason: item.reason })),
    [
      { folderId: '13', reason: 'recent' },
      { folderId: '11', reason: 'recent' }
    ]
  )
})

test('batch move weights multi-domain frequency and only excludes parent when all selected items share it', () => {
  const allBookmarks = [
    { id: 'd1', url: 'https://figma.com/1', parentId: '13' },
    { id: 'd2', url: 'https://figma.com/2', parentId: '13' },
    { id: 'g1', url: 'https://github.com/1', parentId: '11' },
    { id: 'g2', url: 'https://github.com/2', parentId: '11' }
  ]

  const recommendations = computeRecommendedFolders({
    targets: [
      { id: 's1', url: 'https://figma.com/a', parentId: '1' },
      { id: 's2', url: 'https://figma.com/b', parentId: '11' },
      { id: 's3', url: 'https://github.com/c', parentId: '1' }
    ],
    folders: FOLDERS,
    allBookmarks,
    rules: [],
    recentFolderIds: []
  })

  assert.deepEqual(
    recommendations.map((item) => ({ folderId: item.folderId, reason: item.reason })),
    [
      { folderId: '13', reason: 'domain' },
      { folderId: '11', reason: 'domain' }
    ]
  )
})

test('collectWritableFoldersFromTree computes paths and filters managed/root folders', () => {
  const tree = [
    {
      id: '0',
      title: '',
      children: [
        {
          id: '1',
          title: '书签栏',
          children: [
            { id: '10', title: '技术', children: [{ id: '100', title: '前端', children: [] }] },
            { id: '11', title: '企业策略', unmodifiable: 'managed', children: [] },
            { id: 'b1', title: 'Link', url: 'https://example.com' }
          ]
        }
      ]
    }
  ]

  const folders = collectWritableFoldersFromTree(tree)
  assert.deepEqual(
    folders.map((item) => ({ id: item.id, path: item.path, rootId: item.rootId })),
    [
      { id: '1', path: '书签栏', rootId: '1' },
      { id: '10', path: '书签栏 / 技术', rootId: '1' },
      { id: '100', path: '书签栏 / 技术 / 前端', rootId: '1' }
    ]
  )
})

test('recordRecentTargetFolder deduplicates, prepends, ignores root, and caps at 5 entries', async () => {
  const store: Record<string, unknown> = {}
  const prevChrome = (globalThis as { chrome?: unknown }).chrome
  ;(globalThis as { chrome?: unknown }).chrome = {
    runtime: {},
    storage: {
      local: {
        get: (keys: unknown, cb: (items: Record<string, unknown>) => void) => {
          const key = typeof keys === 'string' ? keys : STORAGE_KEYS.recentTargetFolderIds
          cb({ [key]: store[key] })
        },
        set: (payload: Record<string, unknown>, cb: () => void) => {
          Object.assign(store, payload)
          cb()
        }
      }
    }
  }

  try {
    for (const id of ['f1', 'f2', 'f3', 'f4', 'f5', 'f6']) {
      await recordRecentTargetFolder(id)
    }
    await recordRecentTargetFolder('f3')
    await recordRecentTargetFolder('0')

    const loaded = await loadRecentTargetFolderIds()
    assert.deepEqual(loaded, ['f3', 'f6', 'f5', 'f4', 'f2'])
    assert.deepEqual(normalizeRecentTargetFolderIds(['', '0', 'a', 'a', 'b']), ['a', 'b'])
  } finally {
    ;(globalThis as { chrome?: unknown }).chrome = prevChrome
  }
})

test('extractRegistrableDomain groups first-party subdomains while isolating multi-tenant hosts and ccTLD suffixes', () => {
  assert.equal(extractRegistrableDomain('docs.github.com'), 'github.com')
  assert.equal(extractRegistrableDomain('www.api.stripe.com'), 'stripe.com')
  assert.equal(extractRegistrableDomain('news.bbc.co.uk'), 'bbc.co.uk')
  assert.equal(extractRegistrableDomain('alice.github.io'), 'alice.github.io')
  assert.equal(extractRegistrableDomain('bob.github.io'), 'bob.github.io')
  assert.equal(extractRegistrableDomain('app.demo.vercel.app'), 'demo.vercel.app')
  assert.equal(extractRegistrableDomain('localhost'), 'localhost')
  assert.equal(extractRegistrableDomain('192.168.1.10'), '192.168.1.10')
})

test('recommends parent root-domain folder for sibling subdomains while preferring exact host and smoothing tiny folders', () => {
  const allBookmarks = [
    // Folder 11 has 9/10 github.com bookmarks (mature dedicated GitHub folder)
    ...Array.from({ length: 9 }, (_, i) => ({ id: `gh-${i}`, url: `https://github.com/org/repo-${i}`, parentId: '11' })),
    { id: 'gh-other', url: 'https://example.org/x', parentId: '11' },
    // Folder 12 has only 2/2 docs.github.com bookmarks (small exact-host folder)
    { id: 'docs-1', url: 'https://docs.github.com/en/actions', parentId: '12' },
    { id: 'docs-2', url: 'https://docs.github.com/en/rest', parentId: '12' },
    // Folder 13 has alice.github.io bookmarks (must NOT leak to bob.github.io)
    { id: 'pages-1', url: 'https://alice.github.io/post-1', parentId: '13' },
    { id: 'pages-2', url: 'https://alice.github.io/post-2', parentId: '13' }
  ]

  // Saving gist.github.com recommends the dedicated github.com folder via sibling registrable domain
  const gistRecs = computeRecommendedFolders({
    targets: [{ id: 't-gist', url: 'https://gist.github.com/user/123', parentId: '1' }],
    folders: FOLDERS,
    allBookmarks,
    rules: [],
    recentFolderIds: []
  })
  assert.equal(gistRecs[0]?.folderId, '11')
  assert.equal(gistRecs[0]?.reason, 'domain')

  // Saving docs.github.com still ranks exact host match (12) alongside sibling github.com (11)
  const docsRecs = computeRecommendedFolders({
    targets: [{ id: 't-docs', url: 'https://docs.github.com/en/pages', parentId: '1' }],
    folders: FOLDERS,
    allBookmarks,
    rules: [],
    recentFolderIds: []
  })
  assert.deepEqual(docsRecs.map((item) => item.folderId), ['12', '11'])

  // Multi-tenant isolation: bob.github.io must NOT recommend alice.github.io's folder
  const bobRecs = computeRecommendedFolders({
    targets: [{ id: 't-bob', url: 'https://bob.github.io/notes', parentId: '1' }],
    folders: FOLDERS,
    allBookmarks,
    rules: [],
    recentFolderIds: []
  })
  assert.deepEqual(bobRecs, [])
})
