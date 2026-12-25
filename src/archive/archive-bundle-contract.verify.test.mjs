import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'

let cachedModule = null

async function loadHelpers() {
  if (cachedModule) return cachedModule
  const bundled = await build({
    stdin: {
      contents: "export * from './archive-bundle-helpers.ts'; export * from './archive-bundle-execution.ts'",
      resolveDir: 'src/archive'
    },
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    write: false
  })
  const code = bundled.outputFiles[0].text
  const url = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`
  cachedModule = await import(url)
  return cachedModule
}

test('T09B copy constants stay verbatim and formatCopyTemplate handles $& and nested placeholders safely', async () => {
  const { T09B_COPY, formatCopyTemplate } = await loadHelpers()

  assert.equal(
    T09B_COPY.defaultUnselectedHint,
    '默认不自动全选，请按需勾选要打包的页面，或先搜索筛选后再批量勾选。'
  )
  assert.equal(T09B_COPY.searchPlaceholder, '搜索页面标题、网址或文件夹…')
  assert.equal(T09B_COPY.searchAria, '筛选待打包页面')
  assert.equal(T09B_COPY.searchClearButton, '清空筛选')
  assert.equal(T09B_COPY.searchEmptyTitle, '没有匹配的页面')
  assert.equal(T09B_COPY.itemStatusFullText, '完整正文')
  assert.equal(T09B_COPY.itemStatusLinkOnly, '仅保留链接，未提取正文')
  assert.equal(T09B_COPY.itemStatusExtracting, '正在提取正文…')
  assert.equal(T09B_COPY.retryFailedButtonPlain, '仅重试失败项')
  assert.equal(T09B_COPY.retryFailedButtonBusy, '正在重试失败项…')

  const rendered = formatCopyTemplate(T09B_COPY.searchEmptyDesc, {
    query: '$& {count} $$ $1'
  })
  assert.equal(
    rendered,
    '当前关键词「$& {count} $$ $1」未匹配到任何可打包页面，请调整搜索词或清空筛选。'
  )

  const nested = formatCopyTemplate(T09B_COPY.resultAllSuccessStarted, {
    fileName: '{count}-$&-$$.html',
    count: 2,
    size: '4.5 KB'
  })
  assert.equal(
    nested,
    '已发起下载 {count}-$&-$$.html（共 2 篇，4.5 KB），全部页面均已提取完整正文。请在浏览器下载栏查看保存结果。'
  )
})

test('open-tabs and bookmark-folder items default to unselected and format selection summary verbatim', async () => {
  const {
    createOpenTabDraftItems,
    createBookmarkFolderDraftItems,
    formatSelectionSummary
  } = await loadHelpers()

  const tabItems = createOpenTabDraftItems([
    { id: 101, title: '架构笔记 Alpha', url: 'https://alpha.test/post' },
    { id: 102, title: '设计文档 Beta', url: 'https://beta.test/guide' }
  ])
  assert.equal(tabItems.length, 2)
  assert.deepEqual(tabItems.map((item) => item.selected), [false, false])
  assert.deepEqual(tabItems.map((item) => item.extractionStatus), ['idle', 'idle'])
  assert.equal(formatSelectionSummary(0, tabItems.length), '尚未勾选页面（共 2 项可选）')
  assert.equal(formatSelectionSummary(1, tabItems.length), '已勾选 1 / 2 项')

  const bookmarkItems = createBookmarkFolderDraftItems(
    [
      { id: 'bm-1', title: '离线手册', url: 'https://docs.test/manual', folderPath: '书签栏 / 研究资料' },
      { id: 'bm-2', title: '公开规范', url: 'https://spec.test/rfc', folderPath: '书签栏 / 研究资料' }
    ],
    { 'bm-1': true }
  )
  assert.deepEqual(bookmarkItems.map((item) => item.selected), [false, false])
  assert.equal(bookmarkItems[0].hasLocalSnapshot, true)
  assert.equal(bookmarkItems[1].hasLocalSnapshot, false)
})

test('search filters by title, url, and folderPath case-insensitively and toggle-all only affects visible items', async () => {
  const {
    filterBundleItems,
    toggleVisibleItemsSelection,
    areAllVisibleItemsSelected,
    moveBundleItem
  } = await loadHelpers()

  const initial = [
    { id: 'a', title: 'React Architecture', url: 'https://alpha.test/react', folderPath: '工作 / 前端', selected: true, sourceKind: 'bookmark', extractionStatus: 'idle', failureReason: '' },
    { id: 'b', title: 'Rust Async Guide', url: 'https://beta.test/rust', folderPath: '学习 / 系统', selected: false, sourceKind: 'bookmark', extractionStatus: 'idle', failureReason: '' },
    { id: 'c', title: 'Design Tokens', url: 'https://gamma.test/REACT-ui', folderPath: '工作 / 设计', selected: false, sourceKind: 'bookmark', extractionStatus: 'idle', failureReason: '' }
  ]

  const byTitleOrUrl = filterBundleItems(initial, '  react ')
  assert.deepEqual(byTitleOrUrl.map((item) => item.id), ['a', 'c'])
  assert.equal(areAllVisibleItemsSelected(byTitleOrUrl), false)

  const byFolder = filterBundleItems(initial, '系统')
  assert.deepEqual(byFolder.map((item) => item.id), ['b'])

  const emptyMatch = filterBundleItems(initial, 'non-existent-keyword')
  assert.equal(emptyMatch.length, 0)

  const afterSelectVisible = toggleVisibleItemsSelection(initial, byTitleOrUrl.map((item) => item.id))
  assert.deepEqual(
    afterSelectVisible.map((item) => [item.id, item.selected]),
    [['a', true], ['b', false], ['c', true]]
  )

  const afterDeselectVisible = toggleVisibleItemsSelection(afterSelectVisible, ['b'])
  assert.deepEqual(
    afterDeselectVisible.map((item) => [item.id, item.selected]),
    [['a', true], ['b', true], ['c', true]]
  )
  const afterUncheckOnlyReact = toggleVisibleItemsSelection(afterDeselectVisible, ['a', 'c'])
  assert.deepEqual(
    afterUncheckOnlyReact.map((item) => [item.id, item.selected]),
    [['a', false], ['b', true], ['c', false]],
    'Hidden item b must keep its selection when visible filtered items are deselected'
  )

  const movedFiltered = moveBundleItem(initial, 'c', -1, ['a', 'c'])
  assert.deepEqual(movedFiltered.map((item) => item.id), ['c', 'b', 'a'])
})

test('bundle outcome banners distinguish all-success, partial-warning, and all-link-only without green on failures or fake COMPLETED', async () => {
  const { buildBundleResultBanner } = await loadHelpers()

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

  const partial = buildBundleResultBanner({
    fileName: '技术合集-2026-04-20.html',
    bytes: 1536,
    totalCount: 2,
    successCount: 1,
    failedCount: 1
  })
  assert.equal(partial.kind, 'partial-warning')
  assert.equal(partial.tone, 'warning')
  assert.notEqual(partial.tone, 'success')
  assert.equal(partial.canRetryFailed, true)
  assert.equal(partial.title, '合集已生成，但有 1 篇未提取到正文')
  assert.match(partial.detail, /其中 1 篇包含完整正文，1 篇仅保留链接，未提取正文/)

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
})

test('failure reason sanitization produces clean Chinese copy with zero raw English errors or stack traces', async () => {
  const { sanitizeExtractionFailureReason, sanitizePanelError, formatLinkOnlyReasonLine } = await loadHelpers()

  const rawErrors = [
    new Error('Cannot access contents of url "https://secret.example/page". Extension manifest must request permission to access this host.'),
    new Error('Missing host permission for the tab'),
    new Error('No tab with id: 999.'),
    new Error('TypeError: Cannot read properties of null (reading "innerText")\n    at extract (chrome-extension://abc/main.js:42:9)'),
    new Error('ERR_NAME_NOT_RESOLVED'),
    new Error('未授予读取 https://site.test 页面的权限，已取消抓取。')
  ]

  for (const err of rawErrors) {
    const reason = sanitizeExtractionFailureReason(err)
    assert.ok(reason.length > 0)
    assert.doesNotMatch(reason, /[A-Za-z]{4,}/, `Raw English leaked: ${reason}`)
    assert.doesNotMatch(reason, /\n|at\s+\S+:\d+/, `Stack trace leaked: ${reason}`)
    const line = formatLinkOnlyReasonLine(reason)
    assert.equal(line, `未能提取正文（${reason}），已保留标题与原链接。`)
  }
  assert.equal(
    sanitizePanelError(new Error('TypeError: boom\n at foo.js:1:1'), '打包归档合集失败，请重试。'),
    '打包归档合集失败，请重试。'
  )
  assert.equal(
    sanitizePanelError(new Error('权限检查未通过。'), '打包归档合集失败，请重试。'),
    '打包归档合集失败，请重试。'
  )
})

test('retry failed only re-extracts link-only items, preserves cached full-text & custom title, and skips download on 0 recovery', async () => {
  const {
    executeBundleBuild,
    executeRetryFailedBundle,
    createBundleRunGuard
  } = await loadHelpers()

  const cachedChapters = new Map()
  const extractCalls = []
  const downloads = []
  const guard = createBundleRunGuard()

  let allowB = false
  let allowC = false
  let tabAClosed = false

  const items = [
    { id: 'tab-1', title: '章节 A 原始标题', url: 'https://a.test/1', selected: true, sourceKind: 'open-tab', tabId: 1, extractionStatus: 'idle', failureReason: '' },
    { id: 'tab-2', title: '章节 B', url: 'https://b.test/2', selected: true, sourceKind: 'open-tab', tabId: 2, extractionStatus: 'idle', failureReason: '' },
    { id: 'tab-3', title: '章节 C', url: 'https://c.test/3', selected: true, sourceKind: 'open-tab', tabId: 3, extractionStatus: 'idle', failureReason: '' }
  ]

  const extractItem = async (item) => {
    extractCalls.push(item.id)
    if (item.id === 'tab-1') {
      if (tabAClosed) throw new Error('No tab with id: 1.')
      return {
        status: 'full-text',
        chapter: { id: item.id, title: item.title, url: item.url, markdownBody: 'A 的完整正文内容', mainText: 'A 的完整正文内容' }
      }
    }
    if (item.id === 'tab-2' && allowB) {
      return {
        status: 'full-text',
        chapter: { id: item.id, title: item.title, url: item.url, markdownBody: 'B 补齐后的完整正文', mainText: 'B 补齐后的完整正文' }
      }
    }
    if (item.id === 'tab-3' && allowC) {
      return {
        status: 'full-text',
        chapter: { id: item.id, title: item.title, url: item.url, markdownBody: 'C 补齐后的完整正文', mainText: 'C 补齐后的完整正文' }
      }
    }
    return {
      status: 'link-only',
      reason: '未授予站点访问权限',
      chapter: { id: item.id, title: item.title, url: item.url, mainText: '' }
    }
  }

  const triggerDownload = ({ filename, content, bytes }) => {
    downloads.push({ filename, content, bytes })
  }

  const initialRun = await executeBundleBuild({
    runId: guard.nextRunId(),
    isRunActive: guard.isActive,
    items,
    bundleTitle: '测试合集',
    format: 'bundle-html',
    cachedChapters,
    extractItem,
    triggerDownload,
    now: new Date('2026-04-20T08:00:00Z')
  })

  assert.equal(initialRun.stale, false)
  assert.equal(initialRun.banner.kind, 'partial-warning')
  assert.equal(initialRun.banner.tone, 'warning')
  assert.equal(initialRun.banner.successCount, 1)
  assert.equal(initialRun.banner.failedCount, 2)
  assert.deepEqual(extractCalls, ['tab-1', 'tab-2', 'tab-3'])
  assert.equal(downloads.length, 1)
  assert.equal(cachedChapters.has('tab-1'), true)
  assert.equal(cachedChapters.has('tab-2'), false)

  // Close tab A and rename A before retrying: A must NEVER be re-extracted, and custom title must persist.
  tabAClosed = true
  const afterInitialItems = initialRun.updatedItems.map((row) => (
    row.id === 'tab-1' ? { ...row, title: '章节 A 自定义标题' } : row
  ))

  // Retry #1: 0 recovered -> MUST NOT trigger download!
  extractCalls.length = 0
  const zeroRetry = await executeRetryFailedBundle({
    runId: guard.nextRunId(),
    isRunActive: guard.isActive,
    bundleItems: afterInitialItems,
    bundleTitle: '测试合集',
    format: 'bundle-html',
    cachedChapters,
    extractItem,
    triggerDownload,
    now: new Date('2026-04-20T08:01:00Z')
  })
  assert.equal(zeroRetry.stale, false)
  assert.deepEqual(extractCalls, ['tab-2', 'tab-3'], 'Already-succeeded tab-1 must never be re-extracted')
  assert.equal(downloads.length, 1, '0 recovered retry must NOT trigger duplicate download')
  assert.equal(zeroRetry.banner.kind, 'retry-none-recovered')
  assert.equal(zeroRetry.banner.tone, 'warning')
  assert.equal(zeroRetry.banner.downloadTriggered, false)
  assert.equal(
    zeroRetry.banner.detail,
    '重试结束：2 篇仍未能提取正文（可能因站点限制、需要登录或页面已关闭），已保留原有链接目录，未重复生成新文件。'
  )

  // Retry #2: B recovers, C still fails -> rebuild & download with A(cached+renamed), B(new), C(link-only)
  allowB = true
  extractCalls.length = 0
  const partialRetry = await executeRetryFailedBundle({
    runId: guard.nextRunId(),
    isRunActive: guard.isActive,
    bundleItems: zeroRetry.updatedItems,
    bundleTitle: '测试合集',
    format: 'bundle-html',
    cachedChapters,
    extractItem,
    triggerDownload,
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

  // Retry #3: C recovers -> only C is extracted, all 3 full-text merged in original order
  allowC = true
  extractCalls.length = 0
  const fullRetry = await executeRetryFailedBundle({
    runId: guard.nextRunId(),
    isRunActive: guard.isActive,
    bundleItems: partialRetry.updatedItems,
    bundleTitle: '测试合集',
    format: 'bundle-html',
    cachedChapters,
    extractItem,
    triggerDownload,
    now: new Date('2026-04-20T08:03:00Z')
  })
  assert.equal(fullRetry.stale, false)
  assert.deepEqual(extractCalls, ['tab-3'], 'Only remaining failed tab-3 should be extracted')
  assert.equal(downloads.length, 3)
  assert.equal(fullRetry.banner.kind, 'retry-all-recovered')
  assert.equal(fullRetry.banner.tone, 'success')
  assert.equal(fullRetry.banner.canRetryFailed, false)
  assert.match(fullRetry.banner.detail, /^重试完成：此前失败的 1 篇已全部提取到完整正文，已重新打包并向浏览器发起下载/)
  assert.match(downloads[2].content, /A 的完整正文内容/)
  assert.match(downloads[2].content, /B 补齐后的完整正文/)
  assert.match(downloads[2].content, /C 补齐后的完整正文/)
})

test('stale async build or retry is discarded cleanly without mutating cache or triggering download', async () => {
  const { executeBundleBuild, createBundleRunGuard } = await loadHelpers()
  const guard = createBundleRunGuard()
  const cachedChapters = new Map()
  const downloads = []
  const statusEvents = []

  let releaseExtract = null
  const runId = guard.nextRunId()
  const pending = executeBundleBuild({
    runId,
    isRunActive: guard.isActive,
    items: [
      { id: 'tab-1', title: '延迟页面', url: 'https://slow.test/1', selected: true, sourceKind: 'open-tab', tabId: 1, extractionStatus: 'idle', failureReason: '' }
    ],
    bundleTitle: '延迟合集',
    format: 'bundle-html',
    cachedChapters,
    onItemState: (id, status) => statusEvents.push({ id, status }),
    extractItem: () => new Promise((resolve) => {
      releaseExtract = () => resolve({
        status: 'full-text',
        chapter: { id: 'tab-1', title: '延迟页面', url: 'https://slow.test/1', markdownBody: '迟到正文', mainText: '迟到正文' }
      })
    }),
    triggerDownload: (payload) => downloads.push(payload)
  })

  // Simulate source/format/list switch invalidating the in-flight run before extraction resolves.
  guard.invalidate()
  releaseExtract()
  const outcome = await pending

  assert.equal(outcome.stale, true)
  assert.equal(downloads.length, 0)
  assert.equal(cachedChapters.size, 0)
  assert.deepEqual(statusEvents, [{ id: 'tab-1', status: 'extracting' }])
})

test('bookmark-folder source builds Markdown bundle, surfaces missing snapshot as link-only, and recovers on retry', async () => {
  const {
    createBookmarkFolderDraftItems,
    executeBundleBuild,
    executeRetryFailedBundle,
    createBundleRunGuard
  } = await loadHelpers()

  const snapshots = new Map([['bm-1', '## 离线章节一\n\n这是已经保存好的本地全文快照。']])
  const items = createBookmarkFolderDraftItems(
    [
      { id: 'bm-1', title: '书签一', url: 'https://docs.test/one', folderPath: '书签栏 / 技术资料' },
      { id: 'bm-2', title: '书签二', url: 'https://docs.test/two', folderPath: '书签栏 / 技术资料' }
    ],
    { 'bm-1': true, 'bm-2': false }
  ).map((item) => ({ ...item, selected: true }))

  const guard = createBundleRunGuard()
  const cachedChapters = new Map()
  const downloads = []
  const extractBookmark = async (item) => {
    const fullText = snapshots.get(item.bookmarkId) || ''
    if (!fullText) {
      return {
        status: 'link-only',
        reason: '尚未生成本地全文快照',
        chapter: { id: item.id, title: item.title, url: item.url, folderPath: item.folderPath, mainText: '' }
      }
    }
    return {
      status: 'full-text',
      chapter: { id: item.id, title: item.title, url: item.url, folderPath: item.folderPath, mainText: fullText }
    }
  }

  const first = await executeBundleBuild({
    runId: guard.nextRunId(),
    isRunActive: guard.isActive,
    items,
    bundleTitle: '技术资料',
    format: 'bundle-markdown',
    cachedChapters,
    extractItem: extractBookmark,
    triggerDownload: (payload) => downloads.push(payload),
    now: new Date('2026-04-20T08:00:00Z')
  })

  assert.equal(first.banner.kind, 'partial-warning')
  assert.equal(first.banner.tone, 'warning')
  assert.equal(downloads.length, 1)
  assert.equal(downloads[0].filename, '技术资料-2026-04-20.md')
  assert.match(downloads[0].content, /## 目录/)
  assert.match(downloads[0].content, /这是已经保存好的本地全文快照。/)
  assert.match(downloads[0].content, /https:\/\/docs\.test\/two/)
  assert.equal(first.updatedItems[1].failureReason, '尚未生成本地全文快照')

  snapshots.set('bm-2', '## 离线章节二\n\n补齐后的第二篇快照正文。')
  const retry = await executeRetryFailedBundle({
    runId: guard.nextRunId(),
    isRunActive: guard.isActive,
    bundleItems: first.updatedItems,
    bundleTitle: '技术资料',
    format: 'bundle-markdown',
    cachedChapters,
    extractItem: extractBookmark,
    triggerDownload: (payload) => downloads.push(payload),
    now: new Date('2026-04-20T08:05:00Z')
  })

  assert.equal(retry.banner.kind, 'retry-all-recovered')
  assert.equal(retry.banner.tone, 'success')
  assert.equal(downloads.length, 2)
  assert.match(downloads[1].content, /这是已经保存好的本地全文快照。/)
  assert.match(downloads[1].content, /补齐后的第二篇快照正文。/)
})

test('download cancellation and download failure map to honest verbatim copy without English leaks', async () => {
  const { buildDownloadErrorBanner } = await loadHelpers()

  const cancelled = buildDownloadErrorBanner({
    fileName: '合集-2026-04-20.html',
    error: Object.assign(new Error('USER_CANCELED'), { code: 'USER_CANCELED' }),
    totalCount: 2,
    successCount: 2,
    failedCount: 0
  })
  assert.equal(cancelled.kind, 'download-cancelled')
  assert.equal(cancelled.tone, 'warning')
  assert.equal(
    cancelled.detail,
    '下载已取消：合集-2026-04-20.html 未保存到本地，可重新点击「打包并下载合集」。'
  )

  const failed = buildDownloadErrorBanner({
    fileName: '合集-2026-04-20.html',
    error: new Error('Download is unavailable.\n    at downloadBlob (download.ts:3:11)'),
    totalCount: 2,
    successCount: 1,
    failedCount: 1
  })
  assert.equal(failed.kind, 'download-failed')
  assert.equal(failed.tone, 'error')
  assert.match(failed.detail, /^下载失败：合集-2026-04-20\.html 未能保存（[^）]+），请检查下载设置后重试。$/)
  assert.doesNotMatch(failed.detail, /Download is unavailable|downloadBlob/)
  assert.equal(failed.canRetryFailed, true)
})
