import assert from 'node:assert/strict'
import test from 'node:test'
import {
  __resetAiContextPackCachesForTest,
  buildAiContextPack,
  buildAiContextPackAsync,
  buildAiContextPackFilename,
  buildAiContextPackPreview,
  countValidAiContextPackBookmarks,
  estimateAiTokenCount,
  formatAiTokenCountLabel,
  getAiContextPackPresetOptions,
  isAiContextPackAbortError,
  loadAiContextPackFullTextsForBookmarks
} from './ai-context-pack.js'
import { createMemoryCache } from './cache.js'
import { normalizeBookmarkTagIndex, type BookmarkTagIndex } from './bookmark-tags.js'
import {
  setContentFullTextOperationsForTest,
  type ContentSnapshotIndex
} from './content-snapshots.js'

const sampleBookmarks = [
  { id: 'b1', title: 'Local-First Software', url: 'https://inkandswitch.com/local-first/', path: '书签栏 / 架构' },
  { id: 'b2', title: 'SingleFile Archiving Guide', url: 'https://example.org/singlefile', path: '书签栏 / 工具' },
  // Duplicate bookmark id should be deduplicated cleanly
  { id: 'b1', title: 'Local-First Software', url: 'https://inkandswitch.com/local-first/', path: '书签栏 / 架构' }
]

const sampleTagIndex: BookmarkTagIndex = normalizeBookmarkTagIndex({
  version: 1,
  updatedAt: 1000,
  records: {
    b1: {
      bookmarkId: 'b1',
      url: 'https://inkandswitch.com/local-first/',
      title: 'Local-First Software',
      tags: ['架构', '本地优先'],
      manualTags: ['必读'],
      summary: '阐述本地优先软件的七大原则与数据所有权。',
      notes: '> 你的数据首先属于你自己。\nhttps://inkandswitch.com/local-first/#:~:text=data\n\n这篇非常适合做产品定位参考。',
      contentType: '文章',
      source: 'manual',
      updatedAt: 1000
    }
  }
})

const sampleSnapshotIndex: ContentSnapshotIndex = {
  version: 1,
  updatedAt: 1000,
  records: {
    b1: {
      snapshotId: 'snap-1',
      bookmarkId: 'b1',
      url: 'https://inkandswitch.com/local-first/',
      finalUrl: 'https://inkandswitch.com/local-first/',
      title: 'Local-First Software',
      summary: '本地优先原则',
      headings: ['Seven Ideals'],
      canonicalUrl: '',
      contentType: 'text/html',
      source: 'live-tab',
      extractionStatus: 'ok',
      extractedAt: 1000,
      hasFullText: true,
      fullTextBytes: 500,
      fullTextStorage: 'idb',
      fullTextRef: 'snap-1',
      warnings: []
    }
  }
}

test('buildAiContextPack builds writing preset markdown with citations, highlights, notes, and truncated full text', () => {
  const fullTextMap = new Map<string, string>([
    ['snap-1', '本地优先软件让用户在离线和在线场景下都能掌控数据。'.repeat(20)]
  ])
  const result = buildAiContextPack({
    scopeLabel: '架构研究',
    bookmarks: sampleBookmarks,
    materials: {
      tagIndex: sampleTagIndex,
      snapshotIndex: sampleSnapshotIndex,
      fullTextBySnapshotId: fullTextMap
    },
    options: {
      ...getAiContextPackPresetOptions('writing', 'markdown'),
      maxCharsPerItem: 120,
      exportedAt: new Date('2026-12-17T10:30:00Z')
    }
  })

  assert.equal(result.stats.itemCount, 2)
  assert.equal(result.stats.withSummaryCount, 1)
  assert.equal(result.stats.withHighlightsCount, 1)
  assert.equal(result.stats.withNotesCount, 1)
  assert.equal(result.stats.withFullTextCount, 1)
  assert.equal(result.stats.truncatedItemCount, 1)
  assert.ok(result.stats.estimatedTokens > 50)
  assert.match(result.text, /给 AI 的说明/)
  assert.match(result.text, /## \[1\] Local-First Software/)
  assert.match(result.text, /> 你的数据首先属于你自己。/)
  assert.match(result.text, /正文已按单篇上限截断/)
  assert.equal(result.filename, 'curator-ai-context-架构研究-2026-12-17.md')
})

test('buildAiContextPack supports llms-txt format and compact preset without full text', () => {
  const result = buildAiContextPack({
    scopeLabel: 'Tools',
    bookmarks: sampleBookmarks,
    materials: {
      tagIndex: sampleTagIndex,
      snapshotIndex: sampleSnapshotIndex,
      fullTextBySnapshotId: new Map([['snap-1', 'Full body content should be omitted in compact preset.']])
    },
    options: {
      ...getAiContextPackPresetOptions('compact', 'llms-txt'),
      exportedAt: new Date('2026-12-17T10:30:00Z')
    }
  })

  assert.equal(result.stats.withFullTextCount, 0)
  assert.match(result.text, /## Sources/)
  assert.match(result.text, /- \[1\] \[Local-First Software\]\(https:\/\/inkandswitch\.com\/local-first\/\)/)
  assert.doesNotMatch(result.text, /Full body content should be omitted/)
  assert.equal(result.filename, 'curator-ai-context-Tools-2026-12-17.txt')
})

test('token estimation and filename helpers produce stable readable values', () => {
  assert.ok(estimateAiTokenCount('你好世界 Hello world') >= 6)
  assert.equal(formatAiTokenCountLabel(450), '450 tokens')
  assert.equal(formatAiTokenCountLabel(6240), '6.2k tokens')
  assert.equal(
    buildAiContextPackFilename('前端 / React: 教程?', 'markdown', new Date('2026-12-17T00:00:00Z')),
    'curator-ai-context-前端-React-教程-2026-12-17.md'
  )
})

test('buildAiContextPack preserves opening thesis and closing conclusion on head+tail truncation', () => {
  const opening = '开篇论点：本地优先架构把数据所有权交还给用户，并通过 CRDT 支持离线协作。'
  const middle = '中间细节展开论述存储引擎、压缩算法与索引分片策略。'.repeat(20)
  const conclusion = '最终结论：优先保证零延迟本地读写与透明同步，是工具类软件的核心护城河。'
  const fullBody = `${opening}\n\n${middle}\n\n${conclusion}`

  const result = buildAiContextPack({
    scopeLabel: '深度研报',
    bookmarks: [sampleBookmarks[0]],
    materials: {
      tagIndex: sampleTagIndex,
      snapshotIndex: sampleSnapshotIndex,
      fullTextBySnapshotId: new Map([['snap-1', fullBody]])
    },
    options: {
      ...getAiContextPackPresetOptions('research', 'markdown'),
      maxCharsPerItem: 360,
      exportedAt: new Date('2026-12-17T10:30:00Z')
    }
  })

  assert.equal(result.stats.truncatedItemCount, 1)
  assert.ok(result.text.includes('开篇论点：本地优先架构'), 'head thesis must be preserved')
  assert.ok(result.text.includes('中间省略'), 'middle omission marker must appear')
  assert.ok(result.text.includes('核心护城河'), 'closing conclusion must be preserved')
})

test('createMemoryCache supports singleflight getOrLoad, generation safety, peek, and stale-while-revalidate', async () => {
  let now = 1000
  const cache = createMemoryCache<string, string>({
    maxEntries: 8,
    ttlMs: 100,
    staleTtlMs: 200,
    now: () => now
  })

  // 1) Concurrent singleflight calls share one loader execution
  let loaderCalls = 0
  let resolveFirst!: (val: string) => void
  const p1 = cache.getOrLoad('k1', () => {
    loaderCalls += 1
    return new Promise<string>((resolve) => {
      resolveFirst = resolve
    })
  })
  const p2 = cache.getOrLoad('k1', async () => {
    loaderCalls += 1
    return 'should-not-run'
  })
  resolveFirst('v1')
  assert.deepEqual(await Promise.all([p1, p2]), ['v1', 'v1'])
  assert.equal(loaderCalls, 1)
  assert.equal(cache.peek('k1'), 'v1')

  // 2) Stale-while-revalidate returns stale value immediately and refreshes in background
  now = 1150 // expired (> 100ms) but inside staleTtlMs (100 + 200 = 300ms)
  let resolveBg!: (val: string) => void
  const swrValue = await cache.getOrLoad(
    'k1',
    () => new Promise<string>((resolve) => { resolveBg = resolve }),
    { staleWhileRevalidate: true }
  )
  assert.equal(swrValue, 'v1', 'SWR must immediately serve stale value')
  resolveBg('v2')
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(cache.get('k1'), 'v2', 'background revalidation must commit fresh value')

  // 3) Generation safety: clearing cache while an older load is in-flight must not poison new cache
  let resolveStaleLoad!: (val: string) => void
  const oldLoad = cache.getOrLoad('k2', () => new Promise<string>((resolve) => { resolveStaleLoad = resolve }))
  cache.clear()
  resolveStaleLoad('ghost-value')
  assert.equal(await oldLoad, 'ghost-value')
  assert.equal(cache.get('k2'), undefined, 'in-flight load from previous generation must not write back after clear()')
})

test('buildAiContextPackPreview snaps cleanly to newline boundaries without dropping total length', () => {
  const text = Array.from({ length: 10 }, (_, idx) => `Line ${idx + 1}: ${'内容'.repeat(10)}`).join('\n')
  const full = buildAiContextPackPreview(text, 10_000)
  assert.equal(full.truncated, false)
  assert.equal(full.previewText, text)
  assert.equal(full.shownChars, text.length)
  assert.equal(full.totalChars, text.length)

  const clipped = buildAiContextPackPreview(text, 80)
  assert.equal(clipped.truncated, true)
  assert.ok(clipped.shownChars <= 80)
  assert.equal(clipped.totalChars, text.length)
  assert.ok(!clipped.previewText.endsWith('\n'))
  assert.equal(text.startsWith(clipped.previewText), true)
})

test('buildAiContextPackAsync matches synchronous output and aborts cleanly via AbortSignal', async () => {
  const manyBookmarks = Array.from({ length: 64 }, (_, idx) => ({
    id: `bm-${idx + 1}`,
    title: `Research Note ${idx + 1}`,
    url: `https://example.org/research/${idx + 1}`,
    path: '书签栏 / 研究'
  }))
  const options = {
    ...getAiContextPackPresetOptions('research', 'markdown'),
    exportedAt: new Date('2026-12-17T10:30:00Z')
  }

  assert.equal(countValidAiContextPackBookmarks([
    ...manyBookmarks,
    { id: 'invalid', title: 'Chrome Settings', url: 'chrome://settings' },
    manyBookmarks[0]
  ]), 64)

  const syncResult = buildAiContextPack({
    scopeLabel: '批量研究',
    bookmarks: manyBookmarks,
    options
  })
  const asyncResult = await buildAiContextPackAsync(
    {
      scopeLabel: '批量研究',
      bookmarks: manyBookmarks,
      options
    },
    { timeSliceMs: 2 }
  )
  assert.deepEqual(asyncResult, syncResult)

  const preAborted = new AbortController()
  preAborted.abort()
  await assert.rejects(
    () => buildAiContextPackAsync({ scopeLabel: '批量研究', bookmarks: manyBookmarks, options }, { signal: preAborted.signal }),
    (error: unknown) => isAiContextPackAbortError(error)
  )
})

test('loadAiContextPackFullTextsForBookmarks loads in chunks, stops on abort, and reuses cached chunks', async () => {
  __resetAiContextPackCachesForTest()
  const bookmarks = Array.from({ length: 5 }, (_, idx) => ({
    id: `b-${idx + 1}`,
    title: `Doc ${idx + 1}`,
    url: `https://example.org/doc/${idx + 1}`
  }))
  const snapshotIndex: ContentSnapshotIndex = {
    version: 1,
    updatedAt: 1000,
    records: Object.fromEntries(
      bookmarks.map((bm, idx) => [
        bm.id,
        {
          snapshotId: `snap-${idx + 1}`,
          bookmarkId: bm.id,
          url: bm.url,
          finalUrl: bm.url,
          title: bm.title,
          summary: '',
          headings: [],
          canonicalUrl: '',
          contentType: 'text/html',
          source: 'live-tab',
          extractionStatus: 'ok',
          extractedAt: 1000,
          hasFullText: true,
          fullTextBytes: 120,
          fullTextStorage: 'idb',
          fullTextRef: `snap-${idx + 1}`,
          warnings: []
        }
      ])
    )
  }

  const fetchedBatches: string[][] = []
  const restore = setContentFullTextOperationsForTest({
    getMany: async (ids) => {
      fetchedBatches.push([...ids])
      return new Map(ids.map((id) => [id, `正文   ${id}\r\n\r\n\r\n段落`]))
    }
  })

  try {
    const abortController = new AbortController()
    const progressEvents: Array<{ loaded: number; total: number }> = []

    await assert.rejects(
      () =>
        loadAiContextPackFullTextsForBookmarks(bookmarks, snapshotIndex, {
          chunkSize: 2,
          signal: abortController.signal,
          onProgress: (progress) => {
            progressEvents.push({ loaded: progress.loadedFullTexts, total: progress.totalFullTexts })
            if (progress.loadedFullTexts >= 2) {
              abortController.abort()
            }
          }
        }),
      (error: unknown) => isAiContextPackAbortError(error)
    )

    assert.deepEqual(fetchedBatches, [['snap-1', 'snap-2']], 'must not fetch later chunks after abort')
    assert.deepEqual(progressEvents, [{ loaded: 2, total: 5 }])

    // Second run must reuse cached chunk 1 and only fetch remaining 3 snapshots in chunks of 2
    const resumed = await loadAiContextPackFullTextsForBookmarks(bookmarks, snapshotIndex, {
      chunkSize: 2
    })
    assert.deepEqual(fetchedBatches, [
      ['snap-1', 'snap-2'],
      ['snap-3', 'snap-4'],
      ['snap-5']
    ])
    assert.equal(resumed.size, 5)
    assert.equal(resumed.get('snap-1'), '正文 snap-1\n\n段落')
    assert.equal(resumed.get('snap-5'), '正文 snap-5\n\n段落')
  } finally {
    restore()
    __resetAiContextPackCachesForTest()
  }
})

test('estimateAiTokenCount handles empty text and contractions without regex allocation regressions', () => {
  assert.equal(estimateAiTokenCount(''), 0)
  const mixed = "Don't stop believing in 本地优先架构 2026!"
  assert.ok(estimateAiTokenCount(mixed) >= 12)
})
