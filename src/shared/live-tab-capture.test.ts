import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildOriginPatternForLiveTab,
  buildPageContentContextFromLiveDocument,
  findMatchingOpenTabForUrl,
  extractLiveTabDocument,
  type LiveTabExtractedDocument
} from './live-tab-capture.js'
import { captureLiveTabBookmarkSnapshot } from './content-snapshot-capture.js'
import { formatSnapshotSourceLabel } from './content-snapshot-reader.js'
import type { ContentSnapshotRecord } from './content-snapshot-search.js'

test('findMatchingOpenTabForUrl matches exact and tracking-cleaned URLs and prefers active tab', async () => {
  const tabs: chrome.tabs.Tab[] = [
    { id: 10, url: 'https://example.org/docs/guide?utm_source=x', title: 'Guide (bg)', active: false, index: 0, pinned: false, highlighted: false, windowId: 1, incognito: false, selected: false, discarded: false, autoDiscardable: true, frozen: false, groupId: -1 },
    { id: 20, url: 'https://example.org/docs/guide', title: 'Guide (active)', active: true, index: 1, pinned: false, highlighted: true, windowId: 1, incognito: false, selected: true, discarded: false, autoDiscardable: true, frozen: false, groupId: -1 }
  ]

  const match = await findMatchingOpenTabForUrl('https://example.org/docs/guide?utm_campaign=newsletter', {
    tabsApi: {
      query: async (q) => (q.active ? tabs.filter((t) => t.active) : tabs)
    },
    permissionsApi: {
      contains: async () => true
    }
  })

  assert.ok(match)
  assert.equal(match.tabId, 20)
  assert.equal(match.active, true)
  assert.equal(match.hasOriginPermission, true)
  assert.equal(match.originPattern, 'https://example.org/*')
  assert.equal(buildOriginPatternForLiveTab('https://docs.example.org:8443/guide'), 'https://docs.example.org/*')
  assert.equal(buildOriginPatternForLiveTab('http://127.0.0.1:8080/page'), 'http://127.0.0.1/*')
})

test('extractLiveTabDocument requests origin permission synchronously when required and handles rejection', async () => {
  let requestedSync = false
  let scriptExecuted = false

  const promise = extractLiveTabDocument({
    tabId: 5,
    url: 'https://private.internal.example/member/article',
    requireOriginPermission: true,
    permissionsApi: {
      request: () => {
        requestedSync = true
        return Promise.resolve(false)
      }
    },
    scriptingApi: {
      executeScript: async () => {
        scriptExecuted = true
        return []
      }
    }
  })

  assert.equal(requestedSync, true)
  await assert.rejects(() => promise, /未授予读取 .*private\.internal\.example 页面的权限/)
  assert.equal(scriptExecuted, false)
})

test('captureLiveTabBookmarkSnapshot saves live-tab content even for authenticated or intranet URLs', async () => {
  const mockLiveDoc: LiveTabExtractedDocument = {
    finalUrl: 'http://127.0.0.1:8080/internal/post-mortem',
    title: '内部复盘文档',
    description: '一次线上故障的根因分析和改进措施',
    ogTitle: '',
    ogDescription: '',
    canonicalUrl: '',
    lang: 'zh-CN',
    author: 'Engineering',
    publishedTime: '2026-12-17',
    headings: ['故障经过', '根因定位', '后续改进'],
    mainText: '故障经过\n\n凌晨 2 点连接池耗尽导致超时。\n\n根因定位\n\n批处理任务未设置并发上限。',
    markdownBody: '## 故障经过\n\n凌晨 2 点连接池耗尽导致超时。\n\n## 根因定位\n\n批处理任务未设置并发上限。',
    contentLength: 52,
    warnings: []
  }

  let savedSource = ''
  const result = await captureLiveTabBookmarkSnapshot({
    bookmarkId: 'bm-internal-1',
    tabId: 99,
    title: 'Fallback title',
    url: 'http://127.0.0.1:8080/internal/post-mortem',
    requireOriginPermission: false,
    scriptingApi: {
      executeScript: async () => [{ result: mockLiveDoc as never }]
    },
    saveSnapshot: async (input) => {
      savedSource = String(input.context.source || '')
      return {
        snapshotId: 'snap-internal-1',
        bookmarkId: input.bookmark.id,
        url: input.bookmark.url,
        finalUrl: input.context.finalUrl || input.bookmark.url,
        title: input.bookmark.title,
        summary: input.context.description || '',
        headings: input.context.headings || [],
        canonicalUrl: '',
        contentType: 'text/html',
        source: savedSource,
        extractionStatus: 'ok',
        extractedAt: Date.now(),
        hasFullText: true,
        fullTextBytes: (input.context.mainText || '').length,
        fullTextStorage: 'idb',
        fullTextRef: 'snap-internal-1',
        warnings: []
      } as ContentSnapshotRecord
    }
  })

  assert.equal(savedSource, 'live-tab')
  assert.equal(result.record.source, 'live-tab')
  assert.equal(formatSnapshotSourceLabel(result.record.source), '当前页面直抓')
  assert.equal(buildOriginPatternForLiveTab('http://127.0.0.1:8080/internal/post-mortem'), 'http://127.0.0.1/*')
  const builtContext = buildPageContentContextFromLiveDocument(mockLiveDoc)
  assert.equal(builtContext.source, 'live-tab')
  assert.equal(builtContext.headings.length, 3)
})
