import assert from 'node:assert/strict'
import test from 'node:test'
import {
  extractSnapshotHighlightTerms,
  formatSnapshotExtractedDate,
  isSafeSnapshotExternalUrl,
  loadBookmarkSnapshotDetail
} from './content-snapshot-reader.js'
import type { ContentSnapshotIndex, ContentSnapshotRecord } from './content-snapshot-search.js'

function createRecord(overrides: Partial<ContentSnapshotRecord> = {}): ContentSnapshotRecord {
  return {
    bookmarkId: 'bm-1',
    snapshotId: 'snap-1',
    url: 'https://docs.example.com/guide',
    finalUrl: 'https://docs.example.com/guide',
    title: '架构指南',
    headings: ['概览', '缓存策略'],
    summary: '这是一份离线缓存与索引架构摘要。',
    fullText: '',
    fullTextStorage: 'none',
    fullTextRef: '',
    extractedAt: new Date(2026, 4, 9).getTime(),
    warnings: [],
    ...overrides
  } as ContentSnapshotRecord
}

function createIndex(records: Record<string, ContentSnapshotRecord>): ContentSnapshotIndex {
  return { version: 1, records } as ContentSnapshotIndex
}

test('isSafeSnapshotExternalUrl allows only http/https URLs', () => {
  assert.equal(isSafeSnapshotExternalUrl('https://example.com/a?b=1'), true)
  assert.equal(isSafeSnapshotExternalUrl('http://localhost:3000/test'), true)
  assert.equal(isSafeSnapshotExternalUrl('javascript:alert(1)'), false)
  assert.equal(isSafeSnapshotExternalUrl('data:text/html,<h1>x</h1>'), false)
  assert.equal(isSafeSnapshotExternalUrl('chrome://settings'), false)
  assert.equal(isSafeSnapshotExternalUrl('not-a-url'), false)
})

test('formatSnapshotExtractedDate and extractSnapshotHighlightTerms handle valid and invalid inputs', () => {
  assert.equal(formatSnapshotExtractedDate(new Date(2026, 0, 5).getTime()), '2026-01-05')
  assert.equal(formatSnapshotExtractedDate(0), '')
  assert.equal(formatSnapshotExtractedDate(Number.NaN), '')
  assert.deepEqual(extractSnapshotHighlightTerms('  React  cache   react  '), ['react', 'cache'])
  assert.deepEqual(extractSnapshotHighlightTerms('   '), [])
})

test('loadBookmarkSnapshotDetail loads local full text, anchors headings, and counts highlights', async () => {
  const record = createRecord({
    fullTextStorage: 'local',
    fullText: '概览\n\n本地快照支持离线阅读。\n\n缓存策略\n\n使用 IndexedDB 缓存全文正文。'
  })
  const detail = await loadBookmarkSnapshotDetail('bm-1', {
    highlightQuery: 'IndexedDB 离线',
    loadIndex: async () => createIndex({ 'bm-1': record })
  })

  assert.equal(detail.status, 'ready')
  assert.equal(detail.title, '架构指南')
  assert.equal(detail.extractedDateLabel, '2026-05-09')
  assert.equal(detail.paragraphs.length, 4)
  assert.equal(detail.matchedCount, 2)
  assert.equal(detail.firstMatchedParagraphId, detail.paragraphs[1].id)
  assert.equal(detail.headings.length, 2)
  assert.equal(detail.headings[0].paragraphId, detail.paragraphs[0].id)
  assert.equal(detail.headings[1].paragraphId, detail.paragraphs[2].id)
})

test('loadBookmarkSnapshotDetail reads IDB full text via fullTextRef and exposes read errors', async () => {
  const record = createRecord({
    fullTextStorage: 'idb',
    fullTextRef: 'idb-key-42'
  })
  let requestedId = ''
  const detail = await loadBookmarkSnapshotDetail('bm-1', {
    loadIndex: async () => createIndex({ 'bm-1': record }),
    loadFullText: async (snapshotId) => {
      requestedId = snapshotId
      return '第一段离线正文。\n\n第二段离线正文。'
    }
  })

  assert.equal(requestedId, 'idb-key-42')
  assert.equal(detail.status, 'ready')
  assert.equal(detail.paragraphs.length, 2)
  assert.equal(detail.copyText, '第一段离线正文。\n\n第二段离线正文。')

  await assert.rejects(
    () =>
      loadBookmarkSnapshotDetail('bm-1', {
        loadIndex: async () => createIndex({ 'bm-1': record }),
        loadFullText: async () => {
          throw new Error('IDB_READ_FAILED')
        }
      }),
    /IDB_READ_FAILED/
  )
})

test('loadBookmarkSnapshotDetail falls back to summary-only or empty when full text is absent', async () => {
  const summaryOnly = await loadBookmarkSnapshotDetail('bm-1', {
    loadIndex: async () => createIndex({ 'bm-1': createRecord({ fullTextStorage: 'none', summary: '仅摘要内容' }) })
  })
  assert.equal(summaryOnly.status, 'summary-only')
  assert.equal(summaryOnly.copyText, '仅摘要内容')
  assert.equal(summaryOnly.paragraphs.length, 1)

  const missing = await loadBookmarkSnapshotDetail('bm-missing', {
    fallbackTitle: '备用标题',
    fallbackUrl: 'https://fallback.example.com',
    loadIndex: async () => createIndex({})
  })
  assert.equal(missing.status, 'empty')
  assert.equal(missing.title, '备用标题')
  assert.equal(missing.url, 'https://fallback.example.com')
})

test('buildSnapshotReaderSegments keeps intermediate headings when intro mentions a later heading or has missing headings', async () => {
  const singleLineRecord = createRecord({
    headings: ['概览', '安装配置', '故障排查', '常见问题'],
    fullTextStorage: 'local',
    fullText: '概览 本文介绍架构，遇到问题请见文末常见问题。 安装配置 执行 npm install 启动服务。 故障排查 检查端口冲突。 常见问题 汇总高频疑问解答。'
  })
  const singleDetail = await loadBookmarkSnapshotDetail('bm-1', {
    loadIndex: async () => createIndex({ 'bm-1': singleLineRecord })
  })
  assert.equal(singleDetail.paragraphs.length, 4)
  assert.deepEqual(
    singleDetail.headings.map((item) => item.paragraphId),
    singleDetail.paragraphs.map((paragraph) => paragraph.id)
  )

  const withMissingRecord = createRecord({
    headings: ['页面主标题', '概览', '安装配置', '缺失章节', '常见问题'],
    fullTextStorage: 'local',
    fullText: '概览 本文介绍架构，详见常见问题。\n\n## 安装配置 步骤说明。\n\n常见问题 解答汇总。'
  })
  const missingDetail = await loadBookmarkSnapshotDetail('bm-1', {
    loadIndex: async () => createIndex({ 'bm-1': withMissingRecord })
  })
  assert.equal(missingDetail.headings[0].paragraphId, null)
  assert.equal(missingDetail.headings[1].paragraphId, missingDetail.paragraphs[0].id)
  assert.equal(missingDetail.headings[2].paragraphId, missingDetail.paragraphs[1].id)
  assert.equal(missingDetail.headings[3].paragraphId, null)
  assert.equal(missingDetail.headings[4].paragraphId, missingDetail.paragraphs[2].id)
})

test('estimateSnapshotReadMinutes, matchedParagraphIds, savedHighlights, and dual-layer splitting work accurately', async () => {
  const {
    estimateSnapshotReadMinutes,
    findMatchedParagraphIds,
    splitParagraphWithHighlights
  } = await import('./content-snapshot-reader.js')

  assert.equal(estimateSnapshotReadMinutes(''), 0)
  assert.equal(estimateSnapshotReadMinutes('简短一段正文'), 1)
  assert.equal(estimateSnapshotReadMinutes('中'.repeat(650)), 3)
  assert.equal(estimateSnapshotReadMinutes('word '.repeat(500)), 3)

  const record = createRecord({
    fullTextStorage: 'local',
    fullText: '本地索引介绍\n\nIndexedDB 用来存放离线全文快照。\n\n无命中段落。\n\n第二处 IndexedDB 读取与增量更新。'
  })
  const detail = await loadBookmarkSnapshotDetail('bm-1', {
    highlightQuery: 'IndexedDB',
    loadIndex: async () => createIndex({ 'bm-1': record }),
    loadTagIndex: async () => ({
      version: 1,
      updatedAt: 1,
      records: {
        'bm-1': {
          bookmarkId: 'bm-1',
          url: record.url,
          title: record.title,
          notes: '> IndexedDB 用来存放离线全文快照。\nhttps://docs.example.com/guide#:~:text=IndexedDB'
        }
      }
    } as never)
  })

  assert.equal(detail.estimatedReadMinutes, 1)
  assert.deepEqual(detail.matchedParagraphIds, [detail.paragraphs[1].id, detail.paragraphs[3].id])
  assert.deepEqual(detail.savedHighlights, ['IndexedDB 用来存放离线全文快照。'])
  assert.deepEqual(findMatchedParagraphIds(detail.paragraphs, ['增量更新']), [detail.paragraphs[3].id])

  const segments = splitParagraphWithHighlights(
    '前缀 IndexedDB 用来存放离线全文快照。后缀',
    ['IndexedDB 用来存放离线全文快照。'],
    ['IndexedDB']
  )
  assert.deepEqual(segments, [
    { text: '前缀 ', kind: 'plain' },
    { text: 'IndexedDB', kind: 'both' },
    { text: ' 用来存放离线全文快照。', kind: 'saved' },
    { text: '后缀', kind: 'plain' }
  ])

  const { splitLeadingHeadingFromParagraph } = await import('./content-snapshot-reader.js')
  assert.deepEqual(
    splitLeadingHeadingFromParagraph('Overview Curator indexes local snapshots.', 'Overview'),
    { heading: 'Overview', body: 'Curator indexes local snapshots.' }
  )
  assert.deepEqual(
    splitLeadingHeadingFromParagraph('Overview', 'Overview'),
    { heading: 'Overview', body: '' }
  )
  assert.equal(splitLeadingHeadingFromParagraph('Overviewed item without separator', 'Overview'), null)
  assert.equal(splitLeadingHeadingFromParagraph('Body mentioning Overview mid-sentence', 'Overview'), null)

  const { readFileSync } = await import('node:fs')
  for (const file of [
    'src/shared/content-snapshot-capture.ts',
    'src/shared/content-snapshot-reader.ts',
    'src/ui/components/BookmarkSnapshotDialog.tsx'
  ]) {
    const src = readFileSync(file, 'utf8')
    assert.ok(src.split(/\r?\n/).length <= 1000, `${file} exceeds 1000 lines`)
    assert.doesNotMatch(src, /(?:^|[\s'"])(?:sm|md|lg|xl|2xl):/, `${file} must not use viewport breakpoints`)
  }
})

test('reading progress LRU persists mid-article ratio, clears near top/end, and evicts oldest beyond cap', async () => {
  const {
    SNAPSHOT_READING_PROGRESS_MAX_ENTRIES,
    readSnapshotReadingProgress,
    writeSnapshotReadingProgress,
    resolveAdjacentHeadingAnchor
  } = await import('./content-snapshot-reader.js')

  const backing = new Map<string, string>()
  const store = {
    getItem: (key: string) => backing.get(key) ?? null,
    setItem: (key: string, value: string) => { backing.set(key, value) }
  }

  writeSnapshotReadingProgress('bm-1', 0.4268, store, 1000)
  assert.equal(readSnapshotReadingProgress('bm-1', store), 0.427)

  // Finished (>= 0.98) and near top (< 0.03) clear saved progress so reopen starts cleanly at top
  writeSnapshotReadingProgress('bm-1', 0.99, store, 2000)
  assert.equal(readSnapshotReadingProgress('bm-1', store), null)
  writeSnapshotReadingProgress('bm-2', 0.5, store, 2100)
  writeSnapshotReadingProgress('bm-2', 0.01, store, 2200)
  assert.equal(readSnapshotReadingProgress('bm-2', store), null)

  // LRU eviction caps stored entries cleanly
  for (let i = 0; i < SNAPSHOT_READING_PROGRESS_MAX_ENTRIES + 6; i += 1) {
    writeSnapshotReadingProgress(`bm-lru-${i}`, 0.35, store, 10_000 + i)
  }
  assert.equal(readSnapshotReadingProgress('bm-lru-0', store), null)
  assert.equal(readSnapshotReadingProgress(`bm-lru-${SNAPSHOT_READING_PROGRESS_MAX_ENTRIES + 5}`, store), 0.35)

  // Adjacent heading stepping skips unlinked headings and clamps cleanly at ends
  const anchors = [
    { index: 0, label: 'Intro', paragraphId: 'p-0' },
    { index: 1, label: 'Missing', paragraphId: null },
    { index: 2, label: 'Architecture', paragraphId: 'p-4' },
    { index: 3, label: 'Summary', paragraphId: 'p-9' }
  ]
  assert.equal(resolveAdjacentHeadingAnchor(anchors, null, 1)?.paragraphId, 'p-0')
  assert.equal(resolveAdjacentHeadingAnchor(anchors, null, -1)?.paragraphId, 'p-9')
  assert.equal(resolveAdjacentHeadingAnchor(anchors, 0, 1)?.paragraphId, 'p-4')
  assert.equal(resolveAdjacentHeadingAnchor(anchors, 2, 1)?.paragraphId, 'p-9')
  assert.equal(resolveAdjacentHeadingAnchor(anchors, 3, 1)?.paragraphId, 'p-9')
  assert.equal(resolveAdjacentHeadingAnchor(anchors, 2, -1)?.paragraphId, 'p-0')
})
