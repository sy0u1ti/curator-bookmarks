import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '../..')

let cachedBundlePromise = null

async function loadTsModule(entryRelPath) {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT_DIR, entryRelPath)],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    write: false,
    treeShaking: true
  })
  const encoded = Buffer.from(built.outputFiles[0].text, 'utf8').toString('base64')
  return import(`data:text/javascript;base64,${encoded}`)
}

function loadAll() {
  if (!cachedBundlePromise) {
    cachedBundlePromise = Promise.all([
      loadTsModule('src/archive/archive-bundle-helpers.ts'),
      loadTsModule('src/archive/archive-bundle-execution.ts'),
      loadTsModule('src/archive/archive-bundle-runtime.ts')
    ]).then(([helpers, execution, runtime]) => ({ ...helpers, ...execution, ...runtime }))
  }
  return cachedBundlePromise
}

test('R3 blocker #1: preserves route-like hash fragments and repeated query param order across open-tab and bookmark sources', async () => {
  const { isSameArchivePageUrl, extractSingleBundleItem } = await loadAll()

  assert.equal(
    isSameArchivePageUrl('https://app.test/#/orders/1', 'https://app.test/#/orders/2'),
    false,
    'Distinct SPA hash routes must not match'
  )
  assert.equal(
    isSameArchivePageUrl('https://app.test/#/orders/1', 'https://app.test/#/orders/1'),
    true
  )
  assert.equal(
    isSameArchivePageUrl('https://docs.test/guide#intro', 'https://docs.test/guide#summary'),
    true,
    'Plain in-page section anchors stay compatible'
  )
  assert.equal(
    isSameArchivePageUrl('https://api.test/items?id=1&id=2', 'https://api.test/items?id=2&id=1'),
    false,
    'Duplicate query parameter order must be preserved'
  )
  assert.equal(
    isSameArchivePageUrl('https://api.test/items?a=1&b=2', 'https://api.test/items?b=2&a=1'),
    true,
    'Distinct query keys remain order-insensitive'
  )

  const emptyResources = {
    tagIndex: { records: {} },
    snapshotIndex: { records: {} },
    tagByUrl: new Map(),
    idbFullTextMap: new Map()
  }

  const hashDriftedTab = await extractSingleBundleItem(
    {
      id: 'tab-1',
      title: '订单 1',
      url: 'https://app.test/#/orders/1',
      selected: true,
      sourceKind: 'open-tab',
      tabId: 1,
      extractionStatus: 'idle',
      failureReason: ''
    },
    emptyResources,
    {
      getLiveTabUrl: async () => 'https://app.test/#/orders/1',
      extractLiveTab: async () => ({
        finalUrl: 'https://app.test/#/orders/2',
        title: '订单 2',
        description: '',
        mainText: 'BODY-B',
        markdownBody: 'BODY-B'
      })
    }
  )
  assert.equal(hashDriftedTab.status, 'link-only')
  assert.equal(hashDriftedTab.reason, '页面已跳转到其他地址')
  assert.equal(hashDriftedTab.chapter.mainText, '')

  const queryOrderDriftedTab = await extractSingleBundleItem(
    {
      id: 'tab-2',
      title: '查询 1-2',
      url: 'https://api.test/items?id=1&id=2',
      selected: true,
      sourceKind: 'open-tab',
      tabId: 2,
      extractionStatus: 'idle',
      failureReason: ''
    },
    emptyResources,
    {
      getLiveTabUrl: async () => 'https://api.test/items?id=2&id=1',
      extractLiveTab: async () => {
        throw new Error('should not extract after live tab URL order mismatch')
      }
    }
  )
  assert.equal(queryOrderDriftedTab.status, 'link-only')
  assert.equal(queryOrderDriftedTab.reason, '页面已跳转到其他地址')

  const bmHashMismatch = await extractSingleBundleItem(
    {
      id: 'bm-1',
      title: '书签订单 1',
      url: 'https://app.test/#/orders/1',
      selected: true,
      sourceKind: 'bookmark',
      bookmarkId: 'bm-1',
      extractionStatus: 'idle',
      failureReason: ''
    },
    {
      tagIndex: {
        records: {
          'bm-1': { bookmarkId: 'bm-1', url: 'https://app.test/#/orders/2', summary: 'LEAK-B', notes: 'NOTE-B' }
        }
      },
      snapshotIndex: {
        records: {
          'bm-1': {
            bookmarkId: 'bm-1',
            snapshotId: 's1',
            url: 'https://app.test/#/orders/2',
            fullTextStorage: 'local',
            fullText: 'BODY-B',
            hasFullText: true
          }
        }
      },
      tagByUrl: new Map(),
      idbFullTextMap: new Map()
    }
  )
  assert.equal(bmHashMismatch.status, 'link-only')
  assert.equal(bmHashMismatch.reason, '本地快照与当前书签网址不一致')
  assert.equal(bmHashMismatch.chapter.mainText, '')
  assert.equal(bmHashMismatch.chapter.summary, '')

  const bmQueryOrderMismatch = await extractSingleBundleItem(
    {
      id: 'bm-2',
      title: '书签查询 1-2',
      url: 'https://api.test/items?id=1&id=2',
      selected: true,
      sourceKind: 'bookmark',
      bookmarkId: 'bm-2',
      extractionStatus: 'idle',
      failureReason: ''
    },
    {
      tagIndex: { records: {} },
      snapshotIndex: {
        records: {
          'bm-2': {
            bookmarkId: 'bm-2',
            snapshotId: 's2',
            url: 'https://api.test/items?id=2&id=1',
            fullTextStorage: 'local',
            fullText: 'BODY-B',
            hasFullText: true
          }
        }
      },
      tagByUrl: new Map(),
      idbFullTextMap: new Map()
    }
  )
  assert.equal(bmQueryOrderMismatch.status, 'link-only')
  assert.equal(bmQueryOrderMismatch.reason, '本地快照与当前书签网址不一致')
  assert.equal(bmQueryOrderMismatch.chapter.mainText, '')
})

test('R3 blocker #2: removing an exported item withdraws stale file receipt instead of rewriting old filename/bytes', async () => {
  const {
    createBundleRunGuard,
    executeBundleBuild,
    removeBundleItemAndSync
  } = await loadAll()

  const items = [
    { id: 'tab-1', title: '页面 A', url: 'https://a.test/1', selected: true, sourceKind: 'open-tab', tabId: 1, extractionStatus: 'idle', failureReason: '' },
    { id: 'tab-2', title: '页面 B', url: 'https://b.test/2', selected: true, sourceKind: 'open-tab', tabId: 2, extractionStatus: 'idle', failureReason: '' }
  ]
  const guard = createBundleRunGuard()
  const cachedChapters = new Map()
  const downloads = []
  const built = await executeBundleBuild({
    runId: guard.nextRunId(),
    isRunActive: guard.isActive,
    items,
    bundleTitle: '测试合集',
    format: 'bundle-html',
    cachedChapters,
    extractItem: async (item) => (
      item.id === 'tab-1'
        ? { status: 'full-text', chapter: { id: 'tab-1', title: '页面 A', url: item.url, mainText: 'BODY-A', markdownBody: 'BODY-A' } }
        : { status: 'link-only', reason: '未授予站点访问权限', chapter: { id: 'tab-2', title: '页面 B', url: item.url, mainText: '' } }
    ),
    triggerDownload: (payload) => downloads.push(payload),
    now: new Date('2026-04-20T08:00:00Z')
  })

  assert.equal(built.banner.kind, 'partial-warning')
  assert.ok(downloads[0].content.includes('BODY-A'))

  const afterRemoveA = removeBundleItemAndSync({
    items: built.updatedItems,
    lastBundleItems: built.updatedItems,
    cachedChapters,
    resultBanner: built.banner,
    generatedPayload: built.generatedPayload,
    id: 'tab-1'
  })
  assert.equal(afterRemoveA.generatedPayload, null)
  assert.equal(afterRemoveA.resultBanner, null, 'Stale historical file receipt must be withdrawn when draft changes')
  assert.deepEqual(afterRemoveA.lastBundleItems.map((x) => x.id), ['tab-2'])
  assert.equal(cachedChapters.has('tab-1'), false)
})

test('R3 blocker #3: only unambiguous structured USER_CANCELED maps to download-cancelled', async () => {
  const { isDownloadCancelledError, buildDownloadErrorBanner } = await loadAll()

  assert.equal(isDownloadCancelledError({ code: 'USER_CANCELED' }), true)
  assert.equal(isDownloadCancelledError({ reason: 'USER_CANCELED' }), true)
  assert.equal(isDownloadCancelledError({ code: 'USER_CANCELED', reason: 'USER_CANCELED' }), true)
  assert.equal(isDownloadCancelledError({ userCanceled: true }), false)
  assert.equal(isDownloadCancelledError({ userCanceled: true, code: 'USER_SHUTDOWN' }), false)
  assert.equal(isDownloadCancelledError({ code: 'USER_CANCELED', reason: 'NETWORK_ERROR' }), false)

  const boolShortcut = buildDownloadErrorBanner({
    fileName: '合集.html',
    error: { userCanceled: true },
    totalCount: 1,
    successCount: 1,
    failedCount: 0,
    hasGeneratedPayload: true
  })
  assert.equal(boolShortcut.kind, 'download-failed')

  const conflicting = buildDownloadErrorBanner({
    fileName: '合集.html',
    error: { userCanceled: true, code: 'USER_SHUTDOWN' },
    totalCount: 1,
    successCount: 1,
    failedCount: 0,
    hasGeneratedPayload: true
  })
  assert.equal(conflicting.kind, 'download-failed')
})

test('R3 blocker #4: missing permissions.request reports apiError and blocks extraction/download', async () => {
  const { requestOriginsInGesture, requestTabsPermissionInGesture } = await loadAll()
  const warnings = []
  const origWarn = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))
  try {
    const missingOrigins = await requestOriginsInGesture(['https://a.test/*'], {
      permissionsApi: {}
    })
    assert.deepEqual(missingOrigins, { granted: false, apiError: true })

    const missingTabs = await requestTabsPermissionInGesture({
      permissionsApi: {}
    })
    assert.deepEqual(missingTabs, { granted: false, apiError: true })

    const emptyOrigins = await requestOriginsInGesture([], {
      permissionsApi: {}
    })
    assert.deepEqual(emptyOrigins, { granted: true, apiError: false })

    const normalDenial = await requestOriginsInGesture(['https://a.test/*'], {
      permissionsApi: { request: (_req, cb) => cb(false) },
      getLastError: () => undefined
    })
    assert.deepEqual(normalDenial, { granted: false, apiError: false })
  } finally {
    console.warn = origWarn
  }
  assert.ok(warnings.length >= 2)
})

test('R3 blocker #5: restores R1 banner receipts and 3-item staged retry-partial-recovered -> retry-all-recovered with A rename preserved', async () => {
  const {
    buildBundleResultBanner,
    createBundleRunGuard,
    executeBundleBuild,
    executeRetryFailedBundle,
    applyCachedChapterTitle
  } = await loadAll()

  const allOkStarted = buildBundleResultBanner({
    fileName: '技术合集-2026-04-20.html',
    bytes: 2048,
    totalCount: 2,
    successCount: 2,
    failedCount: 0,
    downloadState: 'started'
  })
  assert.equal(allOkStarted.kind, 'all-success')
  assert.equal(allOkStarted.tone, 'success')
  assert.equal(allOkStarted.canRetryFailed, false)
  assert.equal(allOkStarted.title, '已打包全部 2 篇完整正文')
  assert.match(allOkStarted.detail, /^已发起下载 技术合集-2026-04-20\.html（共 2 篇，.+），全部页面均已提取完整正文。请在浏览器下载栏查看保存结果。$/)
  assert.doesNotMatch(allOkStarted.detail, /下载已完成/)

  const allOkCompleted = buildBundleResultBanner({
    fileName: '技术合集-2026-04-20.html',
    bytes: 2048,
    totalCount: 2,
    successCount: 2,
    failedCount: 0,
    downloadState: 'completed'
  })
  assert.match(allOkCompleted.detail, /^下载已完成：技术合集-2026-04-20\.html/)

  const allFailed = buildBundleResultBanner({
    fileName: '技术合集-2026-04-20.html',
    bytes: 1024,
    totalCount: 2,
    successCount: 0,
    failedCount: 2
  })
  assert.equal(allFailed.kind, 'all-link-only')
  assert.equal(allFailed.tone, 'error')
  assert.notEqual(allFailed.tone, 'success')
  assert.equal(allFailed.canRetryFailed, true)
  assert.equal(allFailed.title, '合集已生成，但 2 篇均未提取到正文')
  assert.match(allFailed.detail, /仅保留了链接目录，未提取到任何页面正文/)

  const items = [
    { id: 'tab-1', title: '章节 A', url: 'https://a.test/1', selected: true, sourceKind: 'open-tab', tabId: 1, extractionStatus: 'idle', failureReason: '' },
    { id: 'tab-2', title: '章节 B', url: 'https://b.test/2', selected: true, sourceKind: 'open-tab', tabId: 2, extractionStatus: 'idle', failureReason: '' },
    { id: 'tab-3', title: '章节 C', url: 'https://c.test/3', selected: true, sourceKind: 'open-tab', tabId: 3, extractionStatus: 'idle', failureReason: '' }
  ]
  const guard = createBundleRunGuard()
  const cachedChapters = new Map()
  const downloads = []
  const extractCalls = []
  let allowB = false
  let allowC = false

  const extractItem = async (item) => {
    extractCalls.push(item.id)
    if (item.id === 'tab-1') {
      return { status: 'full-text', chapter: { id: 'tab-1', title: item.title, url: item.url, mainText: 'A 的完整正文内容', markdownBody: 'A 的完整正文内容' } }
    }
    if (item.id === 'tab-2' && allowB) {
      return { status: 'full-text', chapter: { id: 'tab-2', title: item.title, url: item.url, mainText: 'B 补齐后的完整正文', markdownBody: 'B 补齐后的完整正文' } }
    }
    if (item.id === 'tab-3' && allowC) {
      return { status: 'full-text', chapter: { id: 'tab-3', title: item.title, url: item.url, mainText: 'C 补齐后的完整正文', markdownBody: 'C 补齐后的完整正文' } }
    }
    return { status: 'link-only', reason: '未授予站点访问权限', chapter: { id: item.id, title: item.title, url: item.url, mainText: '' } }
  }

  const first = await executeBundleBuild({
    runId: guard.nextRunId(),
    isRunActive: guard.isActive,
    items,
    bundleTitle: '测试合集',
    format: 'bundle-html',
    cachedChapters,
    extractItem,
    triggerDownload: (payload) => downloads.push(payload),
    now: new Date('2026-04-20T08:00:00Z')
  })
  assert.equal(first.stale, false)
  assert.equal(first.banner.kind, 'partial-warning')
  assert.equal(first.banner.failedCount, 2)
  assert.equal(downloads.length, 1)

  applyCachedChapterTitle(cachedChapters, 'tab-1', '章节 A 自定义标题')
  const renamedItems = first.updatedItems.map((it) => (it.id === 'tab-1' ? { ...it, title: '章节 A 自定义标题' } : it))

  allowB = true
  extractCalls.length = 0
  const partialRetry = await executeRetryFailedBundle({
    runId: guard.nextRunId(),
    isRunActive: guard.isActive,
    bundleItems: renamedItems,
    bundleTitle: '测试合集',
    format: 'bundle-html',
    cachedChapters,
    previousBanner: first.banner,
    previousGeneratedPayload: first.generatedPayload,
    extractItem,
    triggerDownload: (payload) => downloads.push(payload),
    now: new Date('2026-04-20T08:02:00Z')
  })
  assert.equal(partialRetry.stale, false)
  assert.deepEqual(extractCalls, ['tab-2', 'tab-3'])
  assert.equal(downloads.length, 2)
  assert.equal(partialRetry.banner.kind, 'retry-partial-recovered')
  assert.equal(partialRetry.banner.tone, 'warning')
  assert.match(partialRetry.banner.detail, /^重试完成：已补齐 1 篇完整正文，仍有 1 篇仅保留链接，未提取正文；已重新打包并向浏览器发起下载/)
  assert.match(downloads[1].content, /章节 A 自定义标题/)
  assert.match(downloads[1].content, /A 的完整正文内容/)
  assert.match(downloads[1].content, /B 补齐后的完整正文/)
  assert.ok(
    downloads[1].content.indexOf('章节 A 自定义标题') < downloads[1].content.indexOf('章节 B') &&
    downloads[1].content.indexOf('章节 B') < downloads[1].content.indexOf('章节 C'),
    'Rebuilt bundle must preserve original chapter order'
  )

  allowC = true
  extractCalls.length = 0
  const fullRetry = await executeRetryFailedBundle({
    runId: guard.nextRunId(),
    isRunActive: guard.isActive,
    bundleItems: partialRetry.updatedItems,
    bundleTitle: '测试合集',
    format: 'bundle-html',
    cachedChapters,
    previousBanner: partialRetry.banner,
    previousGeneratedPayload: partialRetry.generatedPayload,
    extractItem,
    triggerDownload: (payload) => downloads.push(payload),
    now: new Date('2026-04-20T08:03:00Z')
  })
  assert.equal(fullRetry.stale, false)
  assert.deepEqual(extractCalls, ['tab-3'])
  assert.equal(downloads.length, 3)
  assert.equal(fullRetry.banner.kind, 'retry-all-recovered')
  assert.equal(fullRetry.banner.tone, 'success')
  assert.equal(fullRetry.banner.canRetryFailed, false)
  assert.match(fullRetry.banner.detail, /^重试完成：此前失败的 1 篇已全部提取到完整正文，已重新打包并向浏览器发起下载/)
  assert.match(downloads[2].content, /章节 A 自定义标题/)
  assert.match(downloads[2].content, /A 的完整正文内容/)
  assert.match(downloads[2].content, /B 补齐后的完整正文/)
  assert.match(downloads[2].content, /C 补齐后的完整正文/)
})

const EMPTY_RESOURCES = {
  tagIndex: { records: {} }, snapshotIndex: { records: {} }, tagByUrl: new Map(), idbFullTextMap: new Map()
}
const ROUTE_PAIRS = [
  ['#orders?id=1', '#orders?id=2'],
  ['#!order=1', '#!order=2'],
  ['#view=order&id=1', '#view=order&id=2'],
  ['#!orders', '#!customers'],
  ['#orders%3Fid%3D1', '#orders%3Fid%3D2'],
  ['#?id=1', '#?id=2'],
  ['#/orders/1', '#/orders/2'],
  ['#orders?file=docs/', '#orders?file=docs'],
  ['#view=a&key=/', '#view=a&key='],
  ['#orders%3Fid%3D1%', '#orders%3Fid%3D2%'],
  ['#%21x%3D1%FF', '#%21x%3D2%FF']
]
const PLAIN_ANCHORS = [['#intro', '#section-1'], ['', '#section-1'], ['#历史_(2020)', '#fn:1'], ['#intro', '#:~:text=a=b&c']]
const liveDoc = (finalUrl) => ({ finalUrl, title: 'T', description: 'D', mainText: 'BODY', markdownBody: 'BODY' })
const openTab = (url) => ({
  id: 'tab-1', title: '订单', url, selected: true, sourceKind: 'open-tab', tabId: 1, extractionStatus: 'idle', failureReason: ''
})
const bookmark = (url) => ({
  id: 'bm-1', title: '订单', url, selected: true, sourceKind: 'bookmark', bookmarkId: '1', extractionStatus: 'idle', failureReason: ''
})
const bookmarkResources = (url) => ({
  ...EMPTY_RESOURCES,
  tagIndex: { records: { 1: { bookmarkId: '1', url, summary: 'LEAK-SUMMARY', notes: 'LEAK-NOTES', manualTags: ['LEAK-TAG'] } } },
  snapshotIndex: { records: { 1: { bookmarkId: '1', snapshotId: 's1', url, fullTextStorage: 'local', fullText: 'BODY', summary: 'LEAK-SNAP', hasFullText: true } } }
})

test('T09b blocker #1: slashless route fragments never borrow another page through the live tab, final URL or snapshot', async () => {
  const { isSameArchivePageUrl, extractSingleBundleItem } = await loadAll()
  for (const [left, right] of ROUTE_PAIRS) {
    const [mine, other] = ['https://app.test/' + left, 'https://app.test/' + right]
    assert.equal(isSameArchivePageUrl(mine, other), false, `${left} vs ${right}`)
    assert.equal(isSameArchivePageUrl(mine, mine), true, left)
    assert.equal(isSameArchivePageUrl(mine, 'https://app.test/'), false, `${left} vs no fragment`)

    let extractions = 0
    const extractLiveTab = async () => { extractions += 1; return liveDoc(other) }
    const drifted = await extractSingleBundleItem(openTab(mine), EMPTY_RESOURCES, { getLiveTabUrl: async () => other, extractLiveTab })
    assert.equal(extractions, 0, `${left}: a drifted tab must not be read`)
    const redirected = await extractSingleBundleItem(openTab(mine), EMPTY_RESOURCES, { getLiveTabUrl: async () => mine, extractLiveTab })
    assert.equal(extractions, 1)
    for (const result of [drifted, redirected]) {
      assert.deepEqual([result.status, result.reason], ['link-only', '页面已跳转到其他地址'], left)
      assert.deepEqual([result.chapter.url, result.chapter.mainText, result.chapter.summary], [mine, '', ''])
    }

    const stale = await extractSingleBundleItem(bookmark(mine), bookmarkResources(other))
    assert.deepEqual([stale.status, stale.reason, stale.chapter.mainText], ['link-only', '本地快照与当前书签网址不一致', ''], left)
    assert.doesNotMatch(JSON.stringify(stale), /LEAK|BODY/)
  }
})

test('T09b blocker #1: a trailing slash is ignored only on a pure path route', async () => {
  const { isSameArchivePageUrl } = await loadAll()
  const same = (left, right) => isSameArchivePageUrl('https://app.test/' + left, 'https://app.test/' + right)
  assert.equal(same('#/orders/1/', '#/orders/1'), true)
  assert.equal(same('#!/orders/', '#!/orders'), true)
  assert.equal(same('#orders%3Ffile%3Ddocs/', '#orders%3Ffile%3Ddocs'), false)
  assert.equal(same('#/orders?next=/a/', '#/orders?next=/a'), false)
})

test('T09b blocker #1: ordinary in-page anchors stay compatible on all three paths', async () => {
  const { isSameArchivePageUrl, extractSingleBundleItem } = await loadAll()
  for (const [left, right] of PLAIN_ANCHORS) {
    const [mine, other] = ['https://docs.test/guide' + left, 'https://docs.test/guide' + right]
    assert.equal(isSameArchivePageUrl(mine, other), true, `${left} vs ${right}`)
    const live = await extractSingleBundleItem(openTab(mine), EMPTY_RESOURCES, {
      getLiveTabUrl: async () => other, extractLiveTab: async () => liveDoc(other)
    })
    assert.equal(live.status, 'full-text')
    assert.equal((await extractSingleBundleItem(bookmark(mine), bookmarkResources(other))).status, 'full-text')
  }
})

test('T09b blocker #2: retry eligibility comes from the remaining manifest, not from the withdrawn receipt', async () => {
  const { countRetryableFailures, removeBundleItemAndSync } = await loadAll()
  const row = (id, extractionStatus) => ({ ...openTab('https://a.test/' + id), id, extractionStatus })
  const items = [row('a', 'full-text'), row('b', 'link-only'), row('c', 'full-text')]
  const cachedChapters = new Map([['a', { id: 'a' }], ['c', { id: 'c' }]])
  const remove = (state, id) => removeBundleItemAndSync({ ...state, cachedChapters, id })
  const withoutA = remove({ items, lastBundleItems: items, resultBanner: { fileName: 'old.html' }, generatedPayload: { filename: 'old.html' } }, 'a')
  assert.deepEqual([withoutA.resultBanner, withoutA.generatedPayload], [null, null])
  assert.equal(countRetryableFailures(withoutA.lastBundleItems), 1)
  assert.deepEqual([...cachedChapters.keys()], ['c'])
  const withoutB = remove(withoutA, 'b')
  assert.equal(countRetryableFailures(withoutB.lastBundleItems), 0)
})

test('T09b blocker #3: any provided field that is not the exact cancel code means failure', async () => {
  const { isDownloadCancelledError, buildDownloadErrorBanner } = await loadAll()
  const kindOf = (error) => buildDownloadErrorBanner({
    fileName: '合集.html', error, totalCount: 1, successCount: 1, failedCount: 0, hasGeneratedPayload: true
  }).kind
  const cancel = 'USER_CANCELED'
  for (const error of [{ code: cancel }, { reason: cancel }, { code: cancel, reason: cancel }]) {
    assert.equal(isDownloadCancelledError(error), true, JSON.stringify(error))
    assert.equal(kindOf(error), 'download-cancelled')
  }
  for (const conflict of [undefined, 500, 20, 0, false, true, null, '', ' ', {}, [], [cancel], 'USER_SHUTDOWN', 'user_canceled']) {
    for (const error of [{ code: conflict, reason: cancel }, { code: cancel, reason: conflict }]) {
      assert.equal(isDownloadCancelledError(error), false, JSON.stringify(error))
      assert.equal(kindOf(error), 'download-failed')
    }
  }
  for (const error of [undefined, null, cancel, {}, { code: undefined }]) assert.equal(isDownloadCancelledError(error), false)
})
