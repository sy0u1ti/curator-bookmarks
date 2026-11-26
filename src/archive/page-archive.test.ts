import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { isSearchContentForBookmark } from '../shared/search/content-identity.js'
import {
  capturePageArchive,
  getArchiveSourceTab,
  getPageArchiveFilename,
  inspectArchiveSourceLibraryState,
  parseArchiveTabId,
  requestArchiveSavePermissions,
  requestArchiveSnapshotOriginPermission,
  requestPageCapturePermission,
  resolveArchiveSnapshotOriginPattern,
  syncArchiveSourceToLibrary
} from './page-archive.js'

const originalChrome = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
let runtimeError: string | undefined
let source: Partial<chrome.tabs.Tab> | undefined
let granted: boolean
let blob: Blob | null

beforeEach(() => {
  runtimeError = undefined
  source = { id: 42, url: 'https://example.test/article', title: 'Saved page' }
  granted = true
  blob = new Blob(['MIME-Version: 1.0\nContent-Type: multipart/related\n'], { type: 'multipart/related' })
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: {
    runtime: { get lastError() { return runtimeError ? { message: runtimeError } : undefined } },
    tabs: { get: (_id: number, callback: (tab: Partial<chrome.tabs.Tab> | undefined) => void) => callback(source) },
    permissions: { request: (options: chrome.permissions.Permissions, callback: (value: boolean) => void) => {
      assert.deepEqual(options, { permissions: ['pageCapture'] })
      callback(granted)
    } },
    pageCapture: { saveAsMHTML: (options: chrome.pageCapture.SaveDetails, callback: (value: Blob | null) => void) => {
      assert.equal(options.tabId, 42)
      callback(blob)
    } }
  } })
})
afterEach(() => {
  if (originalChrome) Object.defineProperty(globalThis, 'chrome', originalChrome)
  else Reflect.deleteProperty(globalThis, 'chrome')
})

test('source tab IDs reject partial, negative, unsafe and absent values', () => {
  for (const value of [null, '', '-1', '12x', '1.2', '1e2', ' 12 ', '2147483648', '9007199254740993']) assert.equal(parseArchiveTabId(value), null)
  assert.equal(parseArchiveTabId('42'), 42)
})
test('MHTML filenames preserve readable titles without path separators or control characters', () => {
  const date = new Date('2026-09-11T08:00:00Z')
  assert.equal(getPageArchiveFilename('文章: 图片/离线\\测试\n', date), '文章_ 图片_离线_测试_-2026-09-11.mhtml')
  assert.equal(getPageArchiveFilename(' ... ', date), '网页存档-2026-09-11.mhtml')
  assert.ok(getPageArchiveFilename('a'.repeat(200), date).length < 120)
})
test('capture uses the selected source and surfaces permission, empty capture and browser errors', async () => {
  assert.equal((await getArchiveSourceTab(42)).title, 'Saved page')
  assert.equal(await requestPageCapturePermission(), true)
  assert.equal(await capturePageArchive(42), blob)
  granted = false
  assert.equal(await requestPageCapturePermission(), false)
  blob = null
  await assert.rejects(capturePageArchive(42), /未能生成离线副本/)
  runtimeError = 'Page capture failed'
  await assert.rejects(capturePageArchive(42), /Page capture failed/)
  await assert.rejects(requestPageCapturePermission(), /Page capture failed/)
})
test('closed and restricted source pages fail with actionable errors', async () => {
  source = undefined
  await assert.rejects(getArchiveSourceTab(42), /来源标签页已关闭/)
  for (const url of ['chrome://settings', 'chrome-extension://other/page.html', 'file:///private.html']) {
    source = { id: 42, url }
    await assert.rejects(getArchiveSourceTab(42), /仅支持普通 HTTP\/HTTPS/)
  }
  source = { id: 42 }
  assert.equal((await getArchiveSourceTab(42)).id, 42, 'unavailable metadata does not require granting all-sites access')
})

test('inspectArchiveSourceLibraryState resolves bookmark folder and local snapshot state canonically', async () => {
  const unavailable = await inspectArchiveSourceLibraryState('https://example.test/article')
  assert.equal(unavailable.available, false)

  const tree: chrome.bookmarks.BookmarkTreeNode[] = [{
    id: '0',
    title: '',
    syncing: false,
    children: [{
      id: '1',
      parentId: '0',
      title: '书签栏',
      syncing: false,
      children: [{
        id: '10',
        parentId: '1',
        title: '待整理',
        syncing: false,
        children: [{
          id: 'bm-1',
          parentId: '10',
          title: 'Saved Article',
          url: 'https://example.test/article',
          syncing: false
        }]
      }]
    }]
  }]

  const state = await inspectArchiveSourceLibraryState('https://example.test/article?utm_source=newsletter', {
    getTree: async () => tree,
    loadSnapshots: async () => ({
      version: 1,
      updatedAt: 2000,
      records: {
        'bm-1': {
          snapshotId: 'snap-1',
          bookmarkId: 'bm-1',
          url: 'https://example.test/article',
          title: 'Saved Article',
          summary: '文章摘要',
          headings: ['简介'],
          canonicalUrl: 'https://example.test/article',
          finalUrl: 'https://example.test/article',
          contentType: '文章',
          source: 'direct-fetch',
          extractionStatus: 'ok',
          extractedAt: 1730000000000,
          hasFullText: true,
          fullTextBytes: 1200,
          fullTextStorage: 'local',
          fullText: '离线正文内容',
          warnings: []
        }
      }
    })
  })

  assert.equal(state.available, true)
  assert.equal(state.bookmarked, true)
  assert.equal(state.bookmarkId, 'bm-1')
  assert.equal(state.bookmarkUrl, 'https://example.test/article')
  assert.equal(state.folderPath, '书签栏 / 待整理')
  assert.equal(state.hasSnapshot, true)
  assert.equal(state.snapshotHasFullText, true)
  assert.equal(state.snapshotExtractedAt, 1730000000000)

  const staleSnapshotState = await inspectArchiveSourceLibraryState('https://example.test/article', {
    getTree: async () => tree,
    loadSnapshots: async () => ({
      version: 1,
      updatedAt: 2000,
      records: {
        'bm-1': {
          snapshotId: 'snap-stale',
          bookmarkId: 'bm-1',
          url: 'https://example.test/article?utm_source=old',
          title: 'Saved Article',
          summary: '旧链接快照',
          headings: [],
          canonicalUrl: 'https://example.test/article',
          finalUrl: 'https://example.test/article',
          contentType: '文章',
          source: 'direct-fetch',
          extractionStatus: 'ok',
          extractedAt: 1730000000000,
          hasFullText: true,
          fullTextBytes: 512,
          fullTextStorage: 'local',
          fullText: '旧内容',
          warnings: []
        }
      }
    })
  })
  assert.equal(staleSnapshotState.hasSnapshot, false)
})

test('syncArchiveSourceToLibrary uses background inbox:capture with cleaned URL, isolates snapshot failures for retry, and aligns bookmark/snapshot URL identity', async () => {
  const sentInboxMessages: Array<Record<string, unknown>> = []
  let rawBookmarkCreateCalls = 0
  let tree: chrome.bookmarks.BookmarkTreeNode[] = [{
    id: '0',
    title: '',
    syncing: false,
    children: [{
      id: '1',
      parentId: '0',
      title: '书签栏',
      syncing: false,
      children: [{
        id: 'inbox-1',
        parentId: '1',
        title: '待整理',
        syncing: false,
        children: []
      }]
    }]
  }]

  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: {
        get lastError() { return undefined },
        sendMessage: (message: Record<string, unknown>, callback: (reply: unknown) => void) => {
          sentInboxMessages.push(message)
          const cleanedUrl = String(message.url || '').replace(/\?utm_source=[^&]+/, '')
          const created: chrome.bookmarks.BookmarkTreeNode = {
            id: `bm-${sentInboxMessages.length}`,
            parentId: 'inbox-1',
            title: String(message.title || ''),
            url: cleanedUrl,
            syncing: false
          }
          tree[0].children![0].children![0].children!.push(created)
          callback({ ok: true, result: { id: created.id, title: created.title, url: created.url } })
        }
      }
    }
  })

  const capturedInputs: Array<{ bookmarkId: string; url: string }> = []
  let failSnapshot = true
  const deps = {
    getTree: async () => structuredClone(tree),
    getBookmark: async (id: string) => {
      const inboxChildren = tree[0].children![0].children![0].children || []
      return inboxChildren.find((item) => item.id === id) || null
    },
    createNewBookmark: async () => {
      rawBookmarkCreateCalls += 1
      throw new Error('Inbox capture must not bypass background inbox:capture')
    },
    loadSnapshots: async () => ({ version: 1 as const, updatedAt: 0, records: {} }),
    loadInboxConfig: async () => ({
      version: 1 as const,
      enabled: true,
      autoAnalyzeEnabled: false,
      folderTitle: '待整理',
      autoMoveToRecommendedFolder: false,
      tagOnlyNoAutoMove: false,
      minAutoMoveConfidence: 0.7,
      notifyOnClassified: false
    }),
    captureSnapshot: async (input: { bookmarkId: string; title?: string; url: string }) => {
      capturedInputs.push({ bookmarkId: input.bookmarkId, url: input.url })
      if (failSnapshot) {
        throw new Error('未授予访问 https://example.test 的站点权限，已取消抓取。')
      }
      return {
        record: {
          snapshotId: `snap-${input.bookmarkId}`,
          bookmarkId: input.bookmarkId,
          url: input.url,
          title: input.title || '',
          summary: '正文摘要',
          headings: [],
          canonicalUrl: input.url,
          finalUrl: input.url,
          contentType: '文章',
          source: 'direct-fetch',
          extractionStatus: 'ok',
          extractedAt: 1730000001000,
          hasFullText: true,
          fullTextBytes: 512,
          fullTextStorage: 'local' as const,
          fullText: '本地可检索正文',
          warnings: []
        },
        context: {} as never
      }
    }
  }

  const warnings: unknown[][] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => { warnings.push(args) }
  let firstAttempt
  try {
    firstAttempt = await syncArchiveSourceToLibrary(
      { url: 'https://example.test/post?utm_source=newsletter', title: 'New Post' },
      deps
    )
  } finally {
    console.warn = originalWarn
  }

  assert.equal(firstAttempt.ok, false)
  assert.equal(firstAttempt.stage, 'snapshot')
  assert.equal(firstAttempt.bookmarkId, 'bm-1')
  assert.equal(firstAttempt.bookmarkCreated, true)
  assert.equal(firstAttempt.folderPath, '书签栏 / 待整理')
  assert.match(firstAttempt.error, /未授予访问/)
  assert.equal(rawBookmarkCreateCalls, 0)
  assert.equal(sentInboxMessages.length, 1)
  assert.deepEqual(sentInboxMessages[0], {
    type: 'inbox:capture',
    url: 'https://example.test/post?utm_source=newsletter',
    title: 'New Post',
    source: 'page-archive',
    silent: true
  })
  assert.equal(capturedInputs[0].url, 'https://example.test/post')
  assert.ok(warnings.some((entry) => String(entry[0] || '').includes('[Curator] 离线存档生成本地快照失败')))

  // Independent retry reuses bm-1 with dirty source URL and still aligns snapshot URL to clean bookmark URL
  failSnapshot = false
  const retryAttempt = await syncArchiveSourceToLibrary(
    { url: 'https://example.test/post?utm_source=newsletter', title: 'New Post' },
    deps
  )
  assert.equal(retryAttempt.ok, true)
  assert.equal(retryAttempt.stage, 'done')
  assert.equal(retryAttempt.bookmarkId, 'bm-1')
  assert.equal(retryAttempt.bookmarkCreated, false)
  assert.equal(retryAttempt.snapshotRecord?.url, 'https://example.test/post')
  assert.equal(
    isSearchContentForBookmark({ url: 'https://example.test/post' }, retryAttempt.snapshotRecord),
    true
  )
  assert.equal(sentInboxMessages.length, 1)
  assert.deepEqual(capturedInputs, [
    { bookmarkId: 'bm-1', url: 'https://example.test/post' },
    { bookmarkId: 'bm-1', url: 'https://example.test/post' }
  ])
})

test('syncArchiveSourceToLibrary suppresses onCreated races and pre-cleans tracking URL when inbox is disabled', async () => {
  const createdBookmarks: chrome.bookmarks.CreateDetails[] = []
  let suppressedCalls = 0
  let capturedUrl = ''
  const tree: chrome.bookmarks.BookmarkTreeNode[] = [{
    id: '0',
    title: '',
    syncing: false,
    children: [{
      id: '1',
      parentId: '0',
      title: '书签栏',
      syncing: false,
      children: []
    }]
  }]

  const result = await syncArchiveSourceToLibrary(
    { url: 'https://example.test/guide?utm_medium=social', title: 'Guide' },
    {
      getTree: async () => structuredClone(tree),
      loadSnapshots: async () => ({ version: 1 as const, updatedAt: 0, records: {} }),
      loadInboxConfig: async () => ({
        version: 1 as const,
        enabled: false,
        autoAnalyzeEnabled: false,
        folderTitle: '待整理',
        autoMoveToRecommendedFolder: false,
        tagOnlyNoAutoMove: false,
        minAutoMoveConfidence: 0.7,
        notifyOnClassified: false
      }),
      loadAutoCleanEnabled: async () => true,
      withSuppressedMutations: async (operation) => {
        suppressedCalls += 1
        return operation()
      },
      createNewBookmark: async (details) => {
        createdBookmarks.push(details)
        const created: chrome.bookmarks.BookmarkTreeNode = {
          id: 'bm-bar-1',
          parentId: details.parentId || '1',
          title: details.title || '',
          url: details.url,
          syncing: false
        }
        tree[0].children![0].children!.push(created)
        return created
      },
      captureSnapshot: async (input) => {
        capturedUrl = input.url
        return {
          record: {
            snapshotId: 'snap-bar-1',
            bookmarkId: input.bookmarkId,
            url: input.url,
            title: input.title || '',
            summary: '指南摘要',
            headings: [],
            canonicalUrl: input.url,
            finalUrl: input.url,
            contentType: '文章',
            source: 'direct-fetch',
            extractionStatus: 'ok',
            extractedAt: 1730000003000,
            hasFullText: true,
            fullTextBytes: 256,
            fullTextStorage: 'local',
            fullText: '指南正文',
            warnings: []
          },
          context: {} as never
        }
      }
    }
  )

  assert.equal(result.ok, true)
  assert.equal(suppressedCalls, 1)
  assert.equal(createdBookmarks.length, 1)
  assert.equal(createdBookmarks[0].parentId, '1')
  assert.equal(createdBookmarks[0].url, 'https://example.test/guide')
  assert.equal(capturedUrl, 'https://example.test/guide')
  assert.equal(
    isSearchContentForBookmark({ url: createdBookmarks[0].url || '' }, result.snapshotRecord),
    true
  )
})

test('archive save and snapshot retry request permissions synchronously in user gesture and reuse decision', async () => {
  assert.equal(resolveArchiveSnapshotOriginPattern('https://example.test/post?a=1'), 'https://example.test/*')
  assert.equal(resolveArchiveSnapshotOriginPattern('http://localhost:3000/internal'), '')

  const requests: chrome.permissions.Permissions[] = []
  let allowCombined = true
  let hasPageCapture = true
  let invokedSync = false

  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      runtime: { get lastError() { return undefined } },
      permissions: {
        request: (options: chrome.permissions.Permissions, callback: (value: boolean) => void) => {
          invokedSync = true
          requests.push(options)
          callback(allowCombined)
        },
        contains: (options: chrome.permissions.Permissions, callback: (value: boolean) => void) => {
          callback(Boolean(options.permissions?.includes('pageCapture') && hasPageCapture))
        }
      }
    }
  })

  const combinedPromise = requestArchiveSavePermissions({ snapshotOriginPattern: 'https://example.test/*' })
  assert.equal(invokedSync, true)
  assert.deepEqual(await combinedPromise, {
    pageCaptureGranted: true,
    snapshotOriginPermission: { originPattern: 'https://example.test/*', granted: true }
  })
  assert.deepEqual(requests[0], { permissions: ['pageCapture'], origins: ['https://example.test/*'] })

  allowCombined = false
  hasPageCapture = true
  const partialResult = await requestArchiveSavePermissions({ snapshotOriginPattern: 'https://example.test/*' })
  assert.deepEqual(partialResult, {
    pageCaptureGranted: true,
    snapshotOriginPermission: { originPattern: 'https://example.test/*', granted: false }
  })

  invokedSync = false
  allowCombined = true
  const retryPermPromise = requestArchiveSnapshotOriginPermission('https://example.test/*')
  assert.equal(invokedSync, true)
  assert.equal(await retryPermPromise, true)
  assert.deepEqual(requests[2], { origins: ['https://example.test/*'] })

  let capturedPermissionGranted: boolean | null = null
  const syncRes = await syncArchiveSourceToLibrary(
    {
      url: 'https://example.test/post',
      title: 'Post',
      existingBookmarkId: 'bm-1',
      originPermission: { originPattern: 'https://example.test/*', granted: true }
    },
    {
      getBookmark: async () => ({ id: 'bm-1', parentId: '1', title: 'Post', url: 'https://example.test/post', syncing: false }),
      getTree: async () => [{
        id: '0', title: '', syncing: false,
        children: [{ id: '1', parentId: '0', title: '书签栏', syncing: false, children: [{ id: 'bm-1', parentId: '1', title: 'Post', url: 'https://example.test/post', syncing: false }] }]
      }],
      captureSnapshot: async (input) => {
        assert.ok(input.permissionsApi)
        capturedPermissionGranted = Boolean(await input.permissionsApi.request({ origins: ['https://example.test/*'] }))
        return {
          record: {
            snapshotId: 'snap-1', bookmarkId: 'bm-1', url: input.url, title: 'Post',
            summary: '摘要', headings: [], canonicalUrl: input.url, finalUrl: input.url,
            contentType: '文章', source: 'direct-fetch', extractionStatus: 'ok',
            extractedAt: 1730000002000, hasFullText: true, fullTextBytes: 120,
            fullTextStorage: 'local', fullText: '正文', warnings: []
          },
          context: {} as never
        }
      }
    }
  )
  assert.equal(syncRes.ok, true)
  assert.equal(capturedPermissionGranted, true)
  assert.equal(requests.length, 3, 'syncArchiveSourceToLibrary must not call chrome.permissions.request after gesture')
})
test('archive page aligns with tokens.css baseline, 18px heading, 4px spacing grid, and shared .t-icon-swap feedback', async () => {
  const { readFileSync } = await import('node:fs')
  const css = readFileSync('src/archive/archive.css', 'utf8')
  const main = readFileSync('src/archive/main.tsx', 'utf8')

  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, 'archive.css must not hardcode hex surface colors')
  assert.ok(!css.includes('.archive-saved-check'), 'archive.css must not retain legacy inline SVG check styles')
  assert.match(main, /<h1[^>]*className="[^"]*\btext-lg\b[^"]*\bfont-semibold\b/)
  assert.ok(!main.includes('text-[22px]'), 'archive page heading must stay 18px (text-lg)')
  assert.doesNotMatch(
    main,
    /(?:^|[\s'"])(?:p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|gap|gap-x|gap-y)-(?:0\.5|1\.5|2\.5|3\.5)(?=[\s'"])/,
    'archive/main.tsx must keep all spacing on the 4px grid'
  )
  assert.ok(!main.includes('<svg'), 'archive/main.tsx must use shared Reicon Icon instead of hand-written inline SVG')
  assert.ok((main.match(/className="t-icon-swap/g) ?? []).length >= 3, 'archive save button and status feedback must use .t-icon-swap')
})
