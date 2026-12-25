import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '../..')

let cachedHelpersPromise = null
let cachedRuntimePromise = null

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

function loadHelpers() {
  if (!cachedHelpersPromise) {
    cachedHelpersPromise = Promise.all([
      loadTsModule('src/archive/archive-bundle-helpers.ts'),
      loadTsModule('src/archive/archive-bundle-execution.ts')
    ]).then(([helpers, execution]) => ({ ...helpers, ...execution }))
  }
  return cachedHelpersPromise
}

function loadRuntime() {
  if (!cachedRuntimePromise) {
    cachedRuntimePromise = loadTsModule('src/archive/archive-bundle-runtime.ts')
  }
  return cachedRuntimePromise
}

test('all 33 T09B copy constants stay verbatim and formatCopyTemplate handles $& and nested placeholders safely', async () => {
  const { T09B_COPY, formatCopyTemplate } = await loadHelpers()

  assert.equal(T09B_COPY.defaultUnselectedHint, '默认不自动全选，请按需勾选要打包的页面，或先搜索筛选后再批量勾选。')
  assert.equal(T09B_COPY.selectionSummaryEmpty, '尚未勾选页面（共 {totalCount} 项可选）')
  assert.equal(T09B_COPY.selectionSummaryActive, '已勾选 {count} / {totalCount} 项')
  assert.equal(T09B_COPY.searchPlaceholder, '搜索页面标题、网址或文件夹…')
  assert.equal(T09B_COPY.searchAria, '筛选待打包页面')
  assert.equal(T09B_COPY.searchClearButton, '清空筛选')
  assert.equal(T09B_COPY.searchEmptyTitle, '没有匹配的页面')
  assert.equal(T09B_COPY.searchEmptyDesc, '当前关键词「{query}」未匹配到任何可打包页面，请调整搜索词或清空筛选。')
  assert.equal(T09B_COPY.itemStatusFullText, '完整正文')
  assert.equal(T09B_COPY.itemStatusLinkOnly, '仅保留链接，未提取正文')
  assert.equal(T09B_COPY.itemStatusExtracting, '正在提取正文…')
  assert.equal(T09B_COPY.itemStatusLinkOnlyReason, '未能提取正文（{reason}），已保留标题与原链接。')
  assert.equal(T09B_COPY.resultAllSuccessTitle, '已打包全部 {count} 篇完整正文')
  assert.equal(
    T09B_COPY.resultAllSuccessStarted,
    '已发起下载 {fileName}（共 {count} 篇，{size}），全部页面均已提取完整正文。请在浏览器下载栏查看保存结果。'
  )
  assert.equal(
    T09B_COPY.resultAllSuccessCompleted,
    '下载已完成：{fileName}（共 {count} 篇，{size}），全部页面均已提取完整正文，已保存至浏览器默认下载目录。'
  )
  assert.equal(T09B_COPY.resultPartialWarningTitle, '合集已生成，但有 {failedCount} 篇未提取到正文')
  assert.equal(
    T09B_COPY.resultPartialWarningDetail,
    '本次共打包 {count} 篇（{fileName}，{size}）：其中 {successCount} 篇包含完整正文，{failedCount} 篇仅保留链接，未提取正文。请查看下方标记项，授权或确认页面可访问后可点击「仅重试失败项」。'
  )
  assert.equal(T09B_COPY.resultAllLinkOnlyTitle, '合集已生成，但 {failedCount} 篇均未提取到正文')
  assert.equal(
    T09B_COPY.resultAllLinkOnlyDetail,
    '本次生成的 {fileName}（{size}）仅保留了链接目录，未提取到任何页面正文。请检查站点访问权限或确认源页面仍处于打开状态后，点击「仅重试失败项」。'
  )
  assert.equal(T09B_COPY.retryFailedButton, '仅重试失败项（{failedCount}）')
  assert.equal(T09B_COPY.retryFailedButtonPlain, '仅重试失败项')
  assert.equal(T09B_COPY.retryFailedButtonBusy, '正在重试失败项…')
  assert.equal(T09B_COPY.retryFailedButtonAria, '仅重新提取 {failedCount} 篇未获取正文的页面并重新打包')
  assert.equal(
    T09B_COPY.retryAllRecovered,
    '重试完成：此前失败的 {recoveredCount} 篇已全部提取到完整正文，已重新打包并向浏览器发起下载（{fileName}，{size}）。'
  )
  assert.equal(
    T09B_COPY.retryPartialRecovered,
    '重试完成：已补齐 {recoveredCount} 篇完整正文，仍有 {remainingCount} 篇仅保留链接，未提取正文；已重新打包并向浏览器发起下载（{fileName}，{size}）。'
  )
  assert.equal(
    T09B_COPY.retryNoneRecovered,
    '重试结束：{remainingCount} 篇仍未能提取正文（可能因站点限制、需要登录或页面已关闭），已保留原有链接目录，未重复生成新文件。'
  )
  assert.equal(T09B_COPY.bundleDownloadCancelled, '下载已取消：{fileName} 未保存到本地，可重新点击「打包并下载合集」。')
  assert.equal(T09B_COPY.bundleDownloadFailed, '下载失败：{fileName} 未能保存（{reason}），请检查下载设置后重试。')
  assert.equal(T09B_COPY.retryPreparing, '准备重新提取 {count} 篇未提取正文的页面…')
  assert.equal(T09B_COPY.retryProgress, '正在重试第 {current} / {total} 篇：{title}…')
  assert.equal(T09B_COPY.retryUnexpectedFailed, '重试未提取正文的页面时发生异常，请稍后重试。')
  assert.equal(
    T09B_COPY.permissionApiFailed,
    '暂时无法申请站点访问权限，浏览器权限接口返回异常；请稍后重试，或检查扩展运行状态。'
  )
  assert.equal(T09B_COPY.redownloadBundleButton, '重新下载已生成合集')
  assert.equal(Object.keys(T09B_COPY).length, 33)

  assert.equal(
    formatCopyTemplate(T09B_COPY.resultAllSuccessStarted, {
      fileName: 'price-$&-$$-{count}.html',
      count: 3,
      size: '12 KB'
    }),
    '已发起下载 price-$&-$$-{count}.html（共 3 篇，12 KB），全部页面均已提取完整正文。请在浏览器下载栏查看保存结果。'
  )
})

test('open-tabs and bookmark-folder items default to unselected and search/visible toggle preserves hidden items', async () => {
  const {
    createOpenTabDraftItems,
    createBookmarkFolderDraftItems,
    formatSelectionSummary,
    filterBundleItems,
    toggleVisibleItemsSelection,
    areAllVisibleItemsSelected,
    moveBundleItem
  } = await loadHelpers()

  const tabs = createOpenTabDraftItems([
    { id: 101, title: 'React 架构指南', url: 'https://react.dev/learn' },
    { id: 102, title: 'Rust 安全手册', url: 'https://rust-lang.org/guide' },
    { id: 103, title: 'Chrome 扩展', url: 'chrome://extensions' }
  ])
  assert.equal(tabs.length, 2)
  assert.equal(tabs.every((item) => item.selected === false && item.extractionStatus === 'idle'), true)
  assert.equal(formatSelectionSummary(0, 2), '尚未勾选页面（共 2 项可选）')
  assert.equal(formatSelectionSummary(1, 2), '已勾选 1 / 2 项')

  const folderItems = createBookmarkFolderDraftItems(
    [
      { id: 'bm-1', title: 'Alpha 架构', url: 'https://a.test/docs', folderPath: '书签栏 / 技术研究' },
      { id: 'bm-2', title: 'Beta 设计', url: 'https://b.test/ui', folderPath: '书签栏 / 视觉设计' },
      { id: 'bm-3', title: 'Gamma 指南', url: 'https://c.test/alpha-notes', folderPath: '书签栏 / 技术研究' }
    ],
    { 'bm-1': true, 'bm-2': false }
  )
  assert.equal(folderItems.every((item) => item.selected === false), true)
  const seeded = folderItems.map((item) => (item.id === 'bm-bm-2' ? { ...item, selected: true } : item))
  const filtered = filterBundleItems(seeded, '技术研究')
  assert.deepEqual(filtered.map((item) => item.id), ['bm-bm-1', 'bm-bm-3'])
  assert.equal(areAllVisibleItemsSelected(filtered), false)

  const toggledOn = toggleVisibleItemsSelection(seeded, filtered.map((item) => item.id))
  assert.deepEqual(toggledOn.map((item) => [item.id, item.selected]), [
    ['bm-bm-1', true],
    ['bm-bm-2', true],
    ['bm-bm-3', true]
  ])
  const toggledOff = toggleVisibleItemsSelection(toggledOn, filtered.map((item) => item.id))
  assert.deepEqual(toggledOff.map((item) => [item.id, item.selected]), [
    ['bm-bm-1', false],
    ['bm-bm-2', true],
    ['bm-bm-3', false]
  ])

  const movedFiltered = moveBundleItem(seeded, 'bm-bm-3', -1, ['bm-bm-1', 'bm-bm-3'])
  assert.deepEqual(movedFiltered.map((item) => item.id), ['bm-bm-3', 'bm-bm-2', 'bm-bm-1'])
})

test('blocker #1: separate loadGuard vs buildGuard isolates source switches, blocks submit while loading, and format switch never sticks loading', async () => {
  const {
    createBundleRunGuard,
    canSubmitBundleBuild,
    canRetryFailedBundle
  } = await loadHelpers()

  const loadGuard = createBundleRunGuard()
  const buildGuard = createBundleRunGuard()

  // Scenario A: 2 tabs selected, switch to bookmark-folder while folder load is pending -> old items cleared and submit disabled
  let items = [
    { id: 'tab-1', title: 'A', url: 'https://a.test', selected: true, sourceKind: 'open-tab', tabId: 1, extractionStatus: 'idle', failureReason: '' },
    { id: 'tab-2', title: 'B', url: 'https://b.test', selected: true, sourceKind: 'open-tab', tabId: 2, extractionStatus: 'idle', failureReason: '' }
  ]
  let loading = false
  assert.equal(canSubmitBundleBuild({ loading, busy: false, selectedCount: 2 }), true)

  const folderLoadRunId = loadGuard.nextRunId()
  buildGuard.invalidate()
  items = []
  loading = true
  assert.equal(canSubmitBundleBuild({ loading, busy: false, selectedCount: items.filter((i) => i.selected).length }), false)
  assert.equal(canSubmitBundleBuild({ loading: true, busy: false, selectedCount: 2 }), false)
  assert.equal(canRetryFailedBundle({ loading: true, busy: false, canRetryFailed: true, retryableFailedCount: 1 }), false)
  assert.equal(loadGuard.isActive(folderLoadRunId), true)

  // Scenario B: open-tabs load in flight, user switches export format -> only buildGuard invalidated, loadRunId stays active so loading clears
  const tabsLoadRunId = loadGuard.nextRunId()
  loading = true
  const previousBuildId = buildGuard.nextRunId()
  buildGuard.invalidate()
  assert.equal(buildGuard.isActive(previousBuildId), false)
  assert.equal(loadGuard.isActive(tabsLoadRunId), true)
  if (loadGuard.isActive(tabsLoadRunId)) {
    loading = false
  }
  assert.equal(loading, false)
})

test('blocker #2: explicit item removal syncs retry manifest, cache, generated payload, and failure count bidirectionally', async () => {
  const {
    removeBundleItemAndSync,
    executeBundleBuild,
    executeRetryFailedBundle,
    createBundleRunGuard
  } = await loadHelpers()

  const guard = createBundleRunGuard()
  const cachedChapters = new Map()
  const downloads = []
  const initialItems = [
    { id: 'tab-1', title: '章节 A', url: 'https://a.test/1', selected: true, sourceKind: 'open-tab', tabId: 1, extractionStatus: 'idle', failureReason: '' },
    { id: 'tab-2', title: '章节 B', url: 'https://b.test/2', selected: true, sourceKind: 'open-tab', tabId: 2, extractionStatus: 'idle', failureReason: '' }
  ]

  const buildOut = await executeBundleBuild({
    runId: guard.nextRunId(),
    isRunActive: guard.isActive,
    items: initialItems,
    bundleTitle: '测试合集',
    format: 'bundle-html',
    cachedChapters,
    extractItem: async (item) => (
      item.id === 'tab-1'
        ? { status: 'full-text', chapter: { id: item.id, title: item.title, url: item.url, mainText: 'A_BODY', markdownBody: 'A_BODY' } }
        : { status: 'link-only', reason: '未授予站点访问权限', chapter: { id: item.id, title: item.title, url: item.url, mainText: '' } }
    ),
    triggerDownload: (payload) => { downloads.push(payload) }
  })
  assert.equal(buildOut.stale, false)
  assert.equal(buildOut.banner.failedCount, 1)
  assert.equal(buildOut.banner.canRetryFailed, true)

  // Direction 1: remove failed B -> B removed from retry manifest, retry disabled, cannot resurrect B
  const cacheClone1 = new Map(cachedChapters)
  const afterRemoveB = removeBundleItemAndSync({
    items: buildOut.updatedItems,
    lastBundleItems: buildOut.updatedItems,
    cachedChapters: cacheClone1,
    resultBanner: buildOut.banner,
    generatedPayload: buildOut.generatedPayload,
    id: 'tab-2'
  })
  assert.deepEqual(afterRemoveB.items.map((x) => x.id), ['tab-1'])
  assert.deepEqual(afterRemoveB.lastBundleItems.map((x) => x.id), ['tab-1'])
  assert.equal(afterRemoveB.resultBanner?.canRetryFailed ?? false, false)
  assert.equal(afterRemoveB.resultBanner?.failedCount ?? 0, 0)
  assert.equal(cacheClone1.has('tab-1'), true)
  assert.equal(cacheClone1.has('tab-2'), false)

  // Direction 2: remove succeeded A -> A evicted from retry manifest and cache; retrying B exports ONLY B
  const cacheClone2 = new Map(cachedChapters)
  const afterRemoveA = removeBundleItemAndSync({
    items: buildOut.updatedItems,
    lastBundleItems: buildOut.updatedItems,
    cachedChapters: cacheClone2,
    resultBanner: buildOut.banner,
    generatedPayload: buildOut.generatedPayload,
    id: 'tab-1'
  })
  assert.deepEqual(afterRemoveA.items.map((x) => x.id), ['tab-2'])
  assert.deepEqual(afterRemoveA.lastBundleItems.map((x) => x.id), ['tab-2'])
  assert.equal(cacheClone2.has('tab-1'), false)
  assert.equal(afterRemoveA.generatedPayload, null)
  assert.equal(afterRemoveA.resultBanner, null)

  const retryDownloads = []
  const retryAfterRemoveA = await executeRetryFailedBundle({
    runId: guard.nextRunId(),
    isRunActive: guard.isActive,
    bundleItems: afterRemoveA.lastBundleItems,
    bundleTitle: '测试合集',
    format: 'bundle-html',
    cachedChapters: cacheClone2,
    extractItem: async (item) => ({
      status: 'full-text',
      chapter: { id: item.id, title: item.title, url: item.url, mainText: 'B_RECOVERED_BODY', markdownBody: 'B_RECOVERED_BODY' }
    }),
    triggerDownload: (payload) => { retryDownloads.push(payload) }
  })
  assert.equal(retryAfterRemoveA.stale, false)
  assert.equal(retryDownloads.length, 1)
  assert.ok(retryDownloads[0].content.includes('B_RECOVERED_BODY'))
  assert.equal(retryDownloads[0].content.includes('A_BODY'), false)
  assert.equal(retryDownloads[0].content.includes('章节 A'), false)
})

test('blocker #3: open-tab URL drift and stale bookmarkId snapshot URL mismatch are rejected honestly as link-only', async () => {
  const { isSameArchivePageUrl } = await loadHelpers()
  const { extractSingleBundleItem } = await loadRuntime()

  assert.equal(isSameArchivePageUrl('https://site.test/page-b', 'https://site.test/page-b#heading'), true)
  assert.equal(isSameArchivePageUrl('https://site.test/page-b', 'https://site.test/page-b/'), true)
  assert.equal(isSameArchivePageUrl('https://site.test/page-b?utm_source=x', 'https://site.test/page-b'), true)
  assert.equal(isSameArchivePageUrl('https://site.test/page-b', 'https://site.test/other-page'), false)
  assert.equal(isSameArchivePageUrl('https://site.test/page-b?id=1', 'https://site.test/page-b?id=2'), false)
  assert.equal(isSameArchivePageUrl('https://site.test/page-b', 'http://site.test/page-b'), false)

  // Source 1: open-tab drifted to another page on the same host
  const openTabItem = {
    id: 'tab-2',
    title: '原始 B 标题',
    url: 'https://site.test/page-b',
    selected: true,
    sourceKind: 'open-tab',
    tabId: 2,
    extractionStatus: 'link-only',
    failureReason: '未授予站点访问权限'
  }
  const emptyResources = {
    tagIndex: { records: {} },
    snapshotIndex: { records: {} },
    tagByUrl: new Map(),
    idbFullTextMap: new Map()
  }
  const driftedOpenTabResult = await extractSingleBundleItem(openTabItem, emptyResources, {
    extractLiveTab: async () => ({
      finalUrl: 'https://site.test/completely-different-page',
      title: '别页标题',
      description: '别页摘要',
      ogTitle: '',
      ogDescription: '',
      canonicalUrl: 'https://site.test/completely-different-page',
      lang: 'zh-CN',
      author: '',
      publishedTime: '',
      headings: [],
      mainText: 'DRIFTED_OTHER_PAGE_BODY',
      markdownBody: 'DRIFTED_OTHER_PAGE_BODY',
      contentLength: 23,
      warnings: []
    })
  })
  assert.equal(driftedOpenTabResult.status, 'link-only')
  assert.equal(driftedOpenTabResult.reason, '页面已跳转到其他地址')
  assert.equal(driftedOpenTabResult.chapter.url, 'https://site.test/page-b')
  assert.equal(driftedOpenTabResult.chapter.mainText, '')

  // Source 2: bookmark-folder same bookmarkId points to stale snapshot & tag record for another URL
  const bmItem = {
    id: 'bm-42',
    title: '当前新网址书签',
    url: 'https://site.test/new-target',
    selected: true,
    sourceKind: 'bookmark',
    bookmarkId: '42',
    folderPath: '研究',
    extractionStatus: 'idle',
    failureReason: ''
  }
  const mismatchedResources = {
    tagIndex: {
      records: {
        '42': {
          id: '42',
          url: 'https://site.test/old-address',
          manualTags: ['旧地址标签'],
          summary: '旧地址摘要',
          notes: '旧地址笔记'
        }
      }
    },
    snapshotIndex: {
      records: {
        '42': {
          bookmarkId: '42',
          snapshotId: 'snap-42',
          url: 'https://site.test/old-address',
          fullTextStorage: 'local',
          fullText: 'STALE_OLD_URL_BODY',
          summary: '旧快照摘要',
          hasFullText: true
        }
      }
    },
    tagByUrl: new Map(),
    idbFullTextMap: new Map()
  }
  const staleBmResult = await extractSingleBundleItem(bmItem, mismatchedResources)
  assert.equal(staleBmResult.status, 'link-only')
  assert.equal(staleBmResult.reason, '本地快照与当前书签网址不一致')
  assert.equal(staleBmResult.chapter.mainText, '')
  assert.deepEqual(staleBmResult.chapter.tags, [])
  assert.equal(staleBmResult.chapter.summary, '')
})

test('blocker #4: error sanitization uses fixed Chinese whitelist and blocks short acronyms, paths, and mixed text', async () => {
  const {
    sanitizeExtractionFailureReason,
    sanitizeDownloadFailureReason,
    sanitizePanelError,
    formatLinkOnlyReasonLine
  } = await loadHelpers()

  const sneakyExtractionErrors = [
    new Error('页面被 PNA 拦截'),
    new Error('BAD URL C:/tmp/id=123'),
    new Error('IPC 异常 /var/run/ext.sock'),
    new Error('Cannot access contents of url "https://secret.example/page".'),
    new Error('TypeError: boom\n    at extract (chrome-extension://abc/main.js:42:9)')
  ]
  for (const err of sneakyExtractionErrors) {
    const reason = sanitizeExtractionFailureReason(err)
    assert.doesNotMatch(reason, /[A-Za-z0-9/:\\]/, `Leaked raw token in extraction reason: ${reason}`)
    assert.equal(formatLinkOnlyReasonLine(reason), `未能提取正文（${reason}），已保留标题与原链接。`)
  }
  assert.equal(sanitizeExtractionFailureReason(new Error('页面被 PNA 拦截')), '页面受限或暂时无法读取')

  const sneakyDownloadErrors = [
    new Error('下载出错 BAD URL C:/tmp/id=123'),
    new Error('Network aborted'),
    new Error('not cancelled'),
    new Error('ERR_FILE_NO_SPACE at C:\\Users\\test')
  ]
  for (const err of sneakyDownloadErrors) {
    const reason = sanitizeDownloadFailureReason(err)
    assert.doesNotMatch(reason, /[A-Za-z0-9/:\\]/, `Leaked raw token in download reason: ${reason}`)
  }
  assert.equal(sanitizeDownloadFailureReason(new Error('下载出错 BAD URL C:/tmp/id=123')), '无法触发浏览器下载')

  assert.equal(
    sanitizePanelError(new Error('读取失败 PNA C:/tmp/1'), '读取当前窗口标签页失败。'),
    '读取当前窗口标签页失败。'
  )
})

test('blocker #5: download cancellation requires explicit structured user signal; generic AbortError/cancel strings map to failed', async () => {
  const { isDownloadCancelledError, buildDownloadErrorBanner } = await loadHelpers()

  const nonCancelErrors = [
    new Error('Network aborted'),
    new Error('not cancelled'),
    new Error('request aborted by browser'),
    Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }),
    new Error('Download is unavailable in this environment.')
  ]
  for (const err of nonCancelErrors) {
    assert.equal(isDownloadCancelledError(err), false, `Must NOT treat "${err.message}" as user cancel`)
    const banner = buildDownloadErrorBanner({
      fileName: 'bundle.html',
      error: err,
      totalCount: 2,
      successCount: 2,
      failedCount: 0,
      hasGeneratedPayload: true
    })
    assert.equal(banner.kind, 'download-failed')
    assert.equal(banner.tone, 'error')
    assert.match(banner.detail, /^下载失败：bundle\.html 未能保存（.+），请检查下载设置后重试。$/)
  }

  const explicitUserCancel = Object.assign(new Error('user canceled'), { code: 'USER_CANCELED' })
  assert.equal(isDownloadCancelledError(explicitUserCancel), true)
  const cancelBanner = buildDownloadErrorBanner({
    fileName: 'bundle.html',
    error: explicitUserCancel,
    totalCount: 2,
    successCount: 2,
    failedCount: 0,
    hasGeneratedPayload: true
  })
  assert.equal(cancelBanner.kind, 'download-cancelled')
  assert.equal(cancelBanner.tone, 'warning')
  assert.equal(cancelBanner.detail, '下载已取消：bundle.html 未保存到本地，可重新点击「打包并下载合集」。')
})

test('blocker #6 & fix #1: decouples generated payload, download failure, zero-recovery retry, redownload without re-extraction, and latest title merge', async () => {
  const {
    executeBundleBuild,
    executeRetryFailedBundle,
    executeRedownloadBundle,
    createBundleRunGuard
  } = await loadHelpers()

  const guard = createBundleRunGuard()
  const cachedChapters = new Map()
  const extractCalls = []
  const liveTitles = new Map([
    ['tab-1', '章节 A 原名'],
    ['tab-2', '章节 B']
  ])
  let allowB = false
  let failDownload = true
  const downloads = []

  const items = [
    { id: 'tab-1', title: '章节 A 原名', url: 'https://a.test/1', selected: true, sourceKind: 'open-tab', tabId: 1, extractionStatus: 'idle', failureReason: '' },
    { id: 'tab-2', title: '章节 B', url: 'https://b.test/2', selected: true, sourceKind: 'open-tab', tabId: 2, extractionStatus: 'idle', failureReason: '' }
  ]

  // Case 1: initial build download fails -> retry with 0 recovery must preserve download-failed state and NEVER claim "合集已生成"
  const initialOut = await executeBundleBuild({
    runId: guard.nextRunId(),
    isRunActive: guard.isActive,
    items,
    bundleTitle: '解耦测试合集',
    format: 'bundle-html',
    cachedChapters,
    resolveLatestTitle: (id, fallback) => liveTitles.get(id) || fallback,
    extractItem: async (item) => {
      extractCalls.push(item.id)
      if (item.id === 'tab-1') {
        return { status: 'full-text', chapter: { id: item.id, title: item.title, url: item.url, mainText: 'CACHED_A_BODY', markdownBody: 'CACHED_A_BODY' } }
      }
      return { status: 'link-only', reason: '未授予站点访问权限', chapter: { id: item.id, title: item.title, url: item.url, mainText: '' } }
    },
    triggerDownload: (payload) => {
      if (failDownload) throw new Error('disk full')
      downloads.push(payload)
    }
  })
  assert.equal(initialOut.stale, false)
  assert.equal(initialOut.banner.kind, 'download-failed')
  assert.equal(initialOut.banner.canRedownload, true)
  assert.equal(initialOut.banner.canRetryFailed, true)
  assert.ok(initialOut.generatedPayload)

  const zeroRetryOut = await executeRetryFailedBundle({
    runId: guard.nextRunId(),
    isRunActive: guard.isActive,
    bundleItems: initialOut.updatedItems,
    bundleTitle: '解耦测试合集',
    format: 'bundle-html',
    cachedChapters,
    previousBanner: initialOut.banner,
    previousGeneratedPayload: initialOut.generatedPayload,
    resolveLatestTitle: (id, fallback) => liveTitles.get(id) || fallback,
    extractItem: async (item) => {
      extractCalls.push(item.id)
      return { status: 'link-only', reason: '未授予站点访问权限', chapter: { id: item.id, title: item.title, url: item.url, mainText: '' } }
    },
    triggerDownload: (payload) => {
      downloads.push(payload)
    }
  })
  assert.equal(zeroRetryOut.stale, false)
  assert.equal(downloads.length, 0)
  assert.equal(zeroRetryOut.banner.kind, 'download-failed')
  assert.equal(zeroRetryOut.banner.tone, 'error')
  assert.equal(zeroRetryOut.banner.canRedownload, true)
  assert.equal(zeroRetryOut.banner.detail.includes('合集已生成'), false)
  assert.equal(zeroRetryOut.banner.detail.includes('已保留原有链接目录'), false)

  // Case 2: B recovers while title of A was updated mid-flight, download fails -> payload & cache keep both A (renamed!) & B -> redownload sends exact payload without re-extracting A
  allowB = true
  failDownload = true
  const recoveredButDownloadFailed = await executeRetryFailedBundle({
    runId: guard.nextRunId(),
    isRunActive: guard.isActive,
    bundleItems: zeroRetryOut.updatedItems,
    bundleTitle: '解耦测试合集',
    format: 'bundle-html',
    cachedChapters,
    previousBanner: zeroRetryOut.banner,
    previousGeneratedPayload: zeroRetryOut.generatedPayload,
    resolveLatestTitle: (id, fallback) => liveTitles.get(id) || fallback,
    extractItem: async (item) => {
      extractCalls.push(item.id)
      liveTitles.set('tab-1', '章节 A 重试中改名')
      if (item.id === 'tab-2' && allowB) {
        return { status: 'full-text', chapter: { id: item.id, title: item.title, url: item.url, mainText: 'RECOVERED_B_BODY', markdownBody: 'RECOVERED_B_BODY' } }
      }
      throw new Error('should never re-extract closed A')
    },
    triggerDownload: (payload) => {
      if (failDownload) throw new Error('browser download blocked')
      downloads.push(payload)
    }
  })
  assert.equal(recoveredButDownloadFailed.stale, false)
  assert.equal(recoveredButDownloadFailed.banner.kind, 'download-failed')
  assert.equal(recoveredButDownloadFailed.banner.canRedownload, true)
  assert.equal(recoveredButDownloadFailed.banner.canRetryFailed, false)
  assert.equal(cachedChapters.get('tab-1')?.title, '章节 A 重试中改名')
  assert.ok(recoveredButDownloadFailed.generatedPayload?.content.includes('章节 A 重试中改名'))
  assert.ok(recoveredButDownloadFailed.generatedPayload?.content.includes('CACHED_A_BODY'))
  assert.ok(recoveredButDownloadFailed.generatedPayload?.content.includes('RECOVERED_B_BODY'))

  const extractCallsBeforeRedownload = [...extractCalls]
  failDownload = false
  const redownloadOut = await executeRedownloadBundle({
    generatedPayload: recoveredButDownloadFailed.generatedPayload,
    triggerDownload: (payload) => { downloads.push(payload) }
  })
  assert.deepEqual(extractCalls, extractCallsBeforeRedownload)
  assert.equal(downloads.length, 1)
  assert.ok(downloads[0].content.includes('CACHED_A_BODY'))
  assert.ok(downloads[0].content.includes('RECOVERED_B_BODY'))
  assert.ok(downloads[0].content.includes('章节 A 重试中改名'))
  assert.equal(redownloadOut.banner.kind, 'all-success')
  assert.equal(redownloadOut.banner.tone, 'success')
  assert.equal(redownloadOut.banner.canRedownload, false)
})

test('fix #2: permission request distinguishes user denial from browser API failure and warns safely', async () => {
  const { requestOriginsInGesture, requestTabsPermissionInGesture } = await loadRuntime()

  const warnings = []
  const origWarn = console.warn
  console.warn = (...args) => warnings.push(args.join(' '))
  try {
    const denied = await requestOriginsInGesture(['https://a.test/*'], {
      permissionsApi: {
        request: (_req, cb) => cb(false)
      }
    })
    assert.deepEqual(denied, { granted: false, apiError: false })
    assert.equal(warnings.length, 0)

    const threw = await requestOriginsInGesture(['https://a.test/*'], {
      permissionsApi: {
        request: () => { throw new Error('IPC channel broken') }
      }
    })
    assert.equal(threw.granted, false)
    assert.equal(threw.apiError, true)
    assert.equal(warnings.length, 1)

    const lastErr = await requestTabsPermissionInGesture({
      permissionsApi: {
        request: (_req, cb) => cb(false)
      },
      getLastError: () => ({ message: 'Cannot invoke permissions.request outside user gesture' })
    })
    assert.equal(lastErr.granted, false)
    assert.equal(lastErr.apiError, true)
    assert.equal(warnings.length, 2)
  } finally {
    console.warn = origWarn
  }
})

test('stale async build/retry is discarded cleanly and bookmark-folder Markdown bundle recovers on retry', async () => {
  const {
    executeBundleBuild,
    executeRetryFailedBundle,
    createBundleRunGuard
  } = await loadHelpers()

  const guard = createBundleRunGuard()
  const cachedChapters = new Map()
  const downloads = []
  const statusEvents = []
  const staleRunId = guard.nextRunId()
  const staleOutcome = await executeBundleBuild({
    runId: staleRunId,
    isRunActive: guard.isActive,
    items: [
      { id: 'tab-9', title: '陈旧页面', url: 'https://stale.test', selected: true, sourceKind: 'open-tab', tabId: 9, extractionStatus: 'idle', failureReason: '' }
    ],
    bundleTitle: '旧任务',
    format: 'bundle-html',
    cachedChapters,
    onItemState: (id, status) => statusEvents.push({ id, status }),
    extractItem: async (item) => {
      guard.invalidate()
      return {
        status: 'full-text',
        chapter: { id: item.id, title: item.title, url: item.url, mainText: '不应写回' }
      }
    },
    triggerDownload: (payload) => { downloads.push(payload) }
  })
  assert.equal(staleOutcome.stale, true)
  assert.equal(cachedChapters.size, 0)
  assert.equal(downloads.length, 0)
  assert.deepEqual(statusEvents, [{ id: 'tab-9', status: 'extracting' }])

  const bmItems = [
    { id: 'bm-1', title: '已缓存书签', url: 'https://bm1.test', selected: true, sourceKind: 'bookmark', bookmarkId: '1', folderPath: '书签栏 / 研究', hasLocalSnapshot: true, extractionStatus: 'idle', failureReason: '' },
    { id: 'bm-2', title: '无快照书签', url: 'https://bm2.test', selected: true, sourceKind: 'bookmark', bookmarkId: '2', folderPath: '书签栏 / 研究', hasLocalSnapshot: false, extractionStatus: 'idle', failureReason: '' }
  ]
  const bmCache = new Map()
  const mdDownloads = []
  let hasBm2Snapshot = false
  const extractBookmark = async (item) => {
    if (item.bookmarkId === '1') {
      return { status: 'full-text', chapter: { id: item.id, title: item.title, url: item.url, folderPath: item.folderPath, mainText: 'BM1 本地正文快照' } }
    }
    if (item.bookmarkId === '2' && hasBm2Snapshot) {
      return { status: 'full-text', chapter: { id: item.id, title: item.title, url: item.url, folderPath: item.folderPath, mainText: 'BM2 补齐后的正文快照' } }
    }
    return { status: 'link-only', reason: '尚未生成本地全文快照', chapter: { id: item.id, title: item.title, url: item.url, folderPath: item.folderPath, mainText: '' } }
  }

  const firstMd = await executeBundleBuild({
    runId: guard.nextRunId(),
    isRunActive: guard.isActive,
    items: bmItems,
    bundleTitle: '研究合集',
    format: 'bundle-markdown',
    cachedChapters: bmCache,
    extractItem: extractBookmark,
    triggerDownload: (payload) => { mdDownloads.push(payload) },
    now: new Date('2026-04-20T08:00:00Z')
  })
  assert.equal(firstMd.stale, false)
  assert.equal(firstMd.banner.kind, 'partial-warning')
  assert.equal(firstMd.banner.tone, 'warning')
  assert.equal(mdDownloads[0].filename, '研究合集-2026-04-20.md')
  assert.match(mdDownloads[0].content, /## 目录/)
  assert.match(mdDownloads[0].content, /BM1 本地正文快照/)
  assert.match(mdDownloads[0].content, /https:\/\/bm2\.test/)
  assert.equal(firstMd.updatedItems[1].failureReason, '尚未生成本地全文快照')

  hasBm2Snapshot = true
  const retryMd = await executeRetryFailedBundle({
    runId: guard.nextRunId(),
    isRunActive: guard.isActive,
    bundleItems: firstMd.updatedItems,
    bundleTitle: '研究合集',
    format: 'bundle-markdown',
    cachedChapters: bmCache,
    previousBanner: firstMd.banner,
    previousGeneratedPayload: firstMd.generatedPayload,
    extractItem: extractBookmark,
    triggerDownload: (payload) => { mdDownloads.push(payload) }
  })
  assert.equal(retryMd.stale, false)
  assert.equal(retryMd.banner.kind, 'retry-all-recovered')
  assert.equal(retryMd.banner.tone, 'success')
  assert.ok(mdDownloads[1].content.includes('BM1 本地正文快照'))
  assert.ok(mdDownloads[1].content.includes('BM2 补齐后的正文快照'))
})

test('blocker #7 & fix #5: strict closing-error filter, post-close worker draining, offline restore, and unified AggregateError', async () => {
  const {
    isExpectedClosingError,
    closeHttpServerStrict,
    runOfflinePageCheck,
    finalizeBrowserTestRun
  } = await import('./archive-bundle-browser-harness.mjs')

  assert.equal(isExpectedClosingError(new Error('Target page, context or browser has been closed')), true)
  assert.equal(isExpectedClosingError(new Error('Session closed')), true)
  assert.equal(isExpectedClosingError(new Error('Browser has been closed')), true)
  assert.equal(isExpectedClosingError(new Error('Connection closed')), true)
  assert.equal(isExpectedClosingError(new Error('Protocol error (Runtime.evaluate): Execution context crashed')), false)
  assert.equal(isExpectedClosingError(new Error('Protocol error: invalid parameter')), false)

  await assert.rejects(
    () => closeHttpServerStrict({ close: (cb) => cb(new Error('ECLOSE_FAIL')) }),
    /ECLOSE_FAIL/
  )

  let offlineFlag = false
  const pageCloseErrors = []
  await assert.rejects(
    () => runOfflinePageCheck({
      context: {
        setOffline: async (next) => { offlineFlag = next },
        newPage: async () => ({
          close: async () => { throw new Error('page.close failed') }
        })
      },
      onCleanupError: (err) => pageCloseErrors.push(err),
      run: async () => { throw new Error('OFFLINE_CONTENT_MISMATCH') }
    }),
    /OFFLINE_CONTENT_MISMATCH/
  )
  assert.equal(offlineFlag, false)
  assert.equal(pageCloseErrors.length, 1)
  assert.match(pageCloseErrors[0].message, /page\.close failed/)

  const runtimeErrors = []
  const outboundRequests = ['https://leaked.example/telemetry']
  const pendingRouteHandlers = new Set()
  let postCloseInstallCount = 0
  let postCloseWorkerPending = null
  const swMonitor = {
    waitForPendingInstalls: async () => {
      postCloseInstallCount += 1
      if (postCloseWorkerPending) {
        await postCloseWorkerPending
      }
    }
  }

  let caught = null
  try {
    await finalizeBrowserTestRun({
      primaryError: new Error('PRIMARY_ASSERTION_FAILED'),
      outboundRequests,
      runtimeErrors,
      pendingRouteHandlers,
      swMonitor,
      session: {
        close: async () => {
          postCloseWorkerPending = (async () => {
            await Promise.resolve()
            runtimeErrors.push('delayed worker error attached during close')
          })()
          pendingRouteHandlers.add(Promise.reject(new Error('late route handler rejection')))
        }
      },
      fixture: {
        close: async () => { throw new Error('fixture close boom') }
      },
      outboundProxy: {
        close: async () => {}
      }
    })
  } catch (error) {
    caught = error
  }

  assert.ok(caught instanceof AggregateError)
  assert.ok(postCloseInstallCount >= 2)
  const messages = caught.errors.map((err) => (err instanceof Error ? err.message : String(err)))
  assert.ok(messages.some((m) => m.includes('PRIMARY_ASSERTION_FAILED')))
  assert.ok(messages.some((m) => m.includes('fixture close boom')))
  assert.ok(messages.some((m) => m.includes('late route handler rejection')))
  assert.ok(messages.some((m) => m.includes('https://leaked.example/telemetry')))
  assert.ok(messages.some((m) => m.includes('delayed worker error attached during close')))
})
