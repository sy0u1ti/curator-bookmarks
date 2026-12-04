import assert from 'node:assert/strict'



import { createServer } from 'node:http'
import { mkdtemp, mkdir, cp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'

const browserChannel = process.env.CURATOR_BROWSER_CHANNEL || 'msedge'
// Exercises real controls with synthetic bookmarks in an isolated extension profile.
const before = process.argv.includes('--before')
const output = path.resolve('output/playwright/options-ui/' + (before ? 'before' : 'after'))
await mkdir(output, { recursive: true })
const temporary = await mkdtemp(path.join(tmpdir(), 'curator-options-ui-'))
const extensionPath = path.join(temporary, 'extension')
await cp(path.resolve('dist'), extensionPath, { recursive: true })
const requests = []
let guideAvailable = false
const server = createServer((request, response) => {
  requests.push(request.url)
  if (request.url === '/slow') return // Hold a request until the UI stops the task.
  if (request.url.startsWith('/guide') && !guideAvailable) { response.writeHead(404, { 'content-type': 'text/html' }); response.end('<p>Not found</p>'); return }
  if (request.url === '/restricted') { response.writeHead(403, { 'content-type': 'text/html' }); response.end('<p>Login required</p>'); return }
  if (request.url === '/redirect') { response.writeHead(302, { location: '/article' }); response.end(); return }
  response.writeHead(200, { 'content-type': 'text/html' }); response.end('<!doctype html><title>UI fixture</title><p>Example document</p>')
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = 'http://options-ui.example.net:' + server.address().port
const manifestPath = path.join(extensionPath, 'manifest.json')
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
// The availability runner also requests each HTTP bookmark's HTTPS upgrade.
manifest.host_permissions = [...manifest.host_permissions, 'http://options-ui.example.net/*', 'https://options-ui.example.net/*', 'http://127.0.0.1/*']
await writeFile(manifestPath, JSON.stringify(manifest))
let context
let page
try {
  context = await chromium.launchPersistentContext(path.join(temporary, 'profile'), {
    channel: browserChannel, headless: true, acceptDownloads: true, reducedMotion: 'reduce', viewport: { width: 1440, height: 1000 },
    args: ['--disable-extensions-except=' + extensionPath, '--load-extension=' + extensionPath,
      '--host-resolver-rules=MAP options-ui.example.net 127.0.0.1', '--no-proxy-server']
  })
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 15000 })
  const extensionId = new URL(worker.url()).host
  const seeded = await worker.evaluate(async origin => {
    const now = Date.now()
    await chrome.storage.local.set({
      curatorBookmarkContentSnapshotSettings: { enabled: false, autoCaptureOnBookmarkCreate: false },
      curatorBookmarkAiNamingSettings: { baseUrl: origin.replace('options-ui.example.net', '127.0.0.1'), apiKey: '', model: 'demo-text', apiStyle: 'auto', autoAnalyzeBookmarks: false },
      curatorBookmarkAvailabilitySettings: { concurrency: 2, navigationTimeoutMs: 5000 }
    })
    const folder = await chrome.bookmarks.create({ parentId: '1', title: 'UI 检查资料' })
    const second = await chrome.bookmarks.create({ parentId: folder.id, title: '开发文档' })
    const ignoredFolder = await chrome.bookmarks.create({ parentId: folder.id, title: '暂不检测' })
    const guide = await chrome.bookmarks.create({ parentId: folder.id, title: 'iOS 安装指南（自签名）', url: origin + '/guide/%E5%AE%89%E8%A3%85?lang=zh-CN' })
    const restricted = await chrome.bookmarks.create({ parentId: folder.id, title: '项目参考资料', url: origin + '/restricted' })
    const redirect = await chrome.bookmarks.create({ parentId: folder.id, title: '项目文档旧入口', url: origin + '/redirect' })
    const copies = []
    for (let index = 0; index < 3; index++) copies.push(await chrome.bookmarks.create({ parentId: index === 2 ? second.id : folder.id, title: ['开发手册', '开发手册旧收藏', '开发手册备份'][index], url: origin + '/article' }))
    const ignored = await chrome.bookmarks.create({ parentId: folder.id, title: '已忽略的示例', url: origin + '/ignored' })
    await chrome.storage.local.set({
      curatorBookmarkIgnoreRules: { bookmarks: [{ bookmarkId: ignored.id, title: ignored.title, url: ignored.url, createdAt: now }], domains: [{ domain: 'old.example.org', createdAt: now }], folders: [{ folderId: ignoredFolder.id, title: ignoredFolder.title, path: '书签栏 / UI 检查资料 / 暂不检测', createdAt: now }] },
      curatorBookmarkRecycleBin: [{ recycleId: 'recycle-ui-example', bookmarkId: 'removed-ui-example', title: '已删除的设计参考', url: origin + '/design', parentId: folder.id, path: '书签栏 / UI 检查资料', index: 0, source: '手动清理', deletedAt: now - 86400000 }],
      curatorBookmarkAddHistory: { version: 1, entries: [{ id: 'organize-ui-example', bookmarkId: copies[2].id, title: copies[2].title, url: copies[2].url, originalFolderPath: '书签栏 / 收件箱', targetFolderPath: '书签栏 / UI 检查资料 / 开发文档', targetFolderId: second.id, recommendationKind: 'existing', moved: true, confidence: 0.93, reason: '与开发文档主题一致，放在此目录便于查找。', summary: '安装、配置和常见问题的完整参考。'.repeat(5), suggestedTitle: '开发参考手册', createdAt: now }] },
      curatorBookmarkAiAnalysisCheckpoint: { version: 1, scopeFolderId: folder.id, outcome: 'completed', startedAt: now - 20000, updatedAt: now, totalBookmarks: 1, completedBookmarkIds: [guide.id], results: [{ id: guide.id, currentTitle: guide.title, title: guide.title, url: guide.url, parentId: folder.id, path: '书签栏 / UI 检查资料', ancestorIds: ['1', folder.id], status: 'suggested', action: 'rename', suggestedTitle: 'iOS 自签名安装指南', summary: '介绍安装、签名与常见问题。', contentType: '文档', confidence: 'high', confidenceScore: 0.93, reason: '去除重复后缀，让标题更便于检索。', tags: ['iOS', '安装', '签名'], topics: ['移动开发'], aliases: ['安装说明'], suggestedFolder: 'UI 检查资料 / 开发文档', folderDecision: { kind: 'existing', folderId: second.id, folderPath: '书签栏 / UI 检查资料 / 开发文档', confidence: 0.9, reason: '开发文档' } }] }
    })
    return { guide, restricted, redirect, copies, folder, second }
  }, origin)
  page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const base = 'chrome-extension://' + extensionId + '/src/options/options.html'
  await page.goto(base + '#availability', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: '开始检测全部书签', exact: true }).click()
  await page.getByRole('button', { name: '重新检测全部书签', exact: true }).waitFor({ state: 'visible', timeout: 15000 })
  const guideCard = () => page.locator('#availability article').filter({ hasText: seeded.guide.title }).first()
  const baselineCard = await guideCard().boundingBox()
  const baselineCopy = await guideCard().innerText()
  const sections = ['bookmarks','general','inbox','backup','availability','history','redirects','ignore','tags','url-cleaner','rules','duplicates','recycle','ai-settings','ai']
  const pages = []
  for (const width of [1440, 1100, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 })
    const scrollRoot = page.locator(width <= 920 ? '.options-shell' : '#options-main')
    for (const section of sections) {
      await page.goto(base + '#' + section)
      const panel = page.locator('section#' + section)
      await panel.waitFor({ state: 'visible', timeout: 15000 })
      await scrollRoot.evaluate(node => node.scrollTo(0, 0))
      const metrics = await panel.evaluate(node => ({ title: node.querySelector('h1')?.textContent, width: node.getBoundingClientRect().width, viewport: innerWidth, documentWidth: document.documentElement.scrollWidth, controls: node.querySelectorAll('button,input,select,a').length, contentWidth: node.scrollWidth }))
      assert.ok(metrics.documentWidth <= width + 2, section + ' must fit viewport ' + width)
      assert.ok(metrics.contentWidth <= metrics.width + 2, section + ' content must not overflow its panel: ' + JSON.stringify(metrics))
      if (!before) {
        const contours = await panel.evaluate(node => {
          const visible = [...node.querySelectorAll('*')].filter(element =>
            element instanceof HTMLElement && element.checkVisibility() &&
            element.getBoundingClientRect().width > 2
          )
          const clippedBorders = visible.filter(element => {
            const css = getComputedStyle(element)
            return css.clipPath !== 'none' &&
              [css.borderTopWidth, css.borderRightWidth, css.borderBottomWidth, css.borderLeftWidth]
                .some(value => parseFloat(value) > 0)
          }).map(element => element.id || element.tagName)
          const roundCheckboxes = visible.filter(element => {
            if (element.getAttribute('role') !== 'checkbox') return false
            const box = element.getBoundingClientRect()
            return parseFloat(getComputedStyle(element).borderTopLeftRadius) >= Math.min(box.width, box.height) / 2
          }).map(element => element.getAttribute('aria-label') || element.id)
          return { clippedBorders, roundCheckboxes }
        })
        assert.deepEqual(contours.clippedBorders, [], `${section} keeps native bordered contours at ${width}px`)
        assert.deepEqual(contours.roundCheckboxes, [], `${section} checkboxes must not look like radio buttons at ${width}px`)
      }
      if (!before && section === 'ai') {
        await panel.getByText('iOS 自签名安装指南', { exact: true }).waitFor({ state: 'visible' })
        assert.equal(await panel.getByText('先配置 AI 服务', { exact: true }).count(), 0, 'configured local providers do not require an API key')
        const overview = panel.getByRole('region', { name: '书签智能分析决策概览' })
        assert.equal(await overview.evaluate(node => getComputedStyle(node).borderTopWidth), '0px',
          'analysis progress uses one tone group, not another outlined frame')
      }
      if (!before && section === 'ai-settings') {
        const setupSteps = panel.getByRole('list', { name: 'AI 服务配置流程' })
        assert.equal(await setupSteps.count(), 0, 'the live fields replace the redundant setup walkthrough')
        await panel.locator('#ai-base-url').waitFor({ state: 'visible' })
        assert.equal(await panel.locator('#ai-base-url').evaluate(node => Boolean(node.closest('#ai-advanced-settings'))), false,
          'the service address is a primary field, not an extra configuration step')
        const advancedBorder = await panel.getByRole('button', { name: '接口与请求设置', exact: true }).evaluate(node => parseFloat(getComputedStyle(node).borderTopWidth))
        assert.ok(advancedBorder >= 1, 'advanced settings need a visible button')
      }
      await page.screenshot({ path: path.join(output, section + '-' + width + '.png'), animations: 'disabled', fullPage: true })
      await writeFile(path.join(output, section + '-' + width + '.txt'), await panel.ariaSnapshot())
      const scroll = await scrollRoot.evaluate(node => ({ height: node.clientHeight, max: node.scrollHeight - node.clientHeight }))
      const scrollStep = Math.max(1, Math.floor(scroll.height * 0.8))
      for (let offset = scrollStep, index = 1; offset < scroll.max + scrollStep; offset += scrollStep, index++) {
        await scrollRoot.evaluate((node, y) => node.scrollTo(0, y), Math.min(offset, scroll.max))
        await page.screenshot({ path: path.join(output, section + '-' + width + '-scroll-' + index + '.png'), animations: 'disabled' })
      }
      pages.push({ section, viewport: width, ...metrics })
      if (!before && section === 'availability') {
        const card = guideCard()
        const more = card.getByRole('button', { name: '更多操作：' + seeded.guide.title, exact: true })
        await card.screenshot({ path: path.join(output, 'availability-card-' + width + '.png'), animations: 'disabled' })
        if (width === 390) {
          const moreBox = await more.boundingBox()
          const detailsBox = await card.getByRole('button', { name: '检测详情：' + seeded.guide.title, exact: true }).boundingBox()
          assert.ok(Math.abs(moreBox.y - detailsBox.y) < 2, 'narrow action bars use two rows rather than three')
        }
        await more.click()
        const menu = page.getByRole('menu', { name: '更多操作：' + seeded.guide.title, exact: true })
        await menu.waitFor({ state: 'visible' })
        const box = await menu.boundingBox()
        assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, 'action menu must remain in the viewport')
        await page.screenshot({ path: path.join(output, 'availability-menu-' + width + '.png'), animations: 'disabled' })
        await page.keyboard.press('Escape')
        await menu.waitFor({ state: 'hidden' })
      }
    }
  }
  if (!before) {
    await page.goto(base + '#backup')
    const bookmarksBeforeExport = await worker.evaluate(() => chrome.bookmarks.getTree())
    await page.getByRole('button', { name: '其他备份操作', exact: true }).click()
    const downloadPromise = page.waitForEvent('download')
    await page.getByRole('menuitem', { name: '导出 HTML 书签', exact: true }).click()
    const download = await downloadPromise
    assert.match(download.suggestedFilename(), /^curator-bookmarks-\d{4}-\d{2}-\d{2}\.html$/)
    assert.equal(await download.failure(), null)
    const exportedHtml = await readFile(await download.path(), 'utf8')
    assert.match(exportedHtml, /^<!DOCTYPE NETSCAPE-Bookmark-file-1>/)
    assert.ok(exportedHtml.includes(seeded.guide.url.replace(/&/g, '&amp;')))
    assert.ok(exportedHtml.includes('UI 检查资料'))
    assert.deepEqual(await worker.evaluate(() => chrome.bookmarks.getTree()), bookmarksBeforeExport)
    await page.getByRole('status').filter({ hasText: 'HTML 书签已导出' }).waitFor({ state: 'visible' })

    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await page.goto(base + '#availability')
    const card = guideCard()
    const details = card.getByRole('button', { name: '检测详情：' + seeded.guide.title, exact: true })
    assert.equal(await card.getByText('检测依据', { exact: true }).count(), 0, 'evidence must be unmounted when collapsed')
    const compact = await card.boundingBox()
    assert.ok(compact.height < 210, 'default result must remain compact')
    const buttonStyle = await details.evaluate(node => { const css=getComputedStyle(node); return { height: node.getBoundingClientRect().height, border: Number.parseFloat(css.borderTopWidth) } })
    // DOMRect subtraction can report 31.99994 for a 32px translated control.
    assert.ok(buttonStyle.height >= 31.99 && buttonStyle.border >= 1, `detail actions need an obvious button affordance: ${JSON.stringify(buttonStyle)}`)
    await details.click()
    await card.getByText('检测依据', { exact: true }).waitFor({ state: 'visible' })
    await page.screenshot({ path: path.join(output, 'availability-details.png'), animations: 'disabled' })
    await details.press('Space')
    await card.getByText('检测依据', { exact: true }).waitFor({ state: 'hidden' })
    const more = card.getByRole('button', { name: '更多操作：' + seeded.guide.title, exact: true })
    await more.focus(); await more.press('ArrowDown')
    const menu = page.getByRole('menu', { name: '更多操作：' + seeded.guide.title, exact: true })
    await menu.waitFor({ state: 'visible' })
    assert.equal(await menu.getByRole('menuitem').count(), 6)
    await menu.getByRole('menuitem', { name: /^在全部书签中定位/ }).waitFor({ state: 'visible' })
    await menu.getByRole('menuitem', { name: /^在时光机查看历史/ }).waitFor({ state: 'visible' })
    await page.keyboard.press('Escape'); await menu.waitFor({ state: 'hidden' })
    assert.equal(await more.evaluate(node => node === document.activeElement), true, 'Escape restores trigger focus')
    const restrictedSelection = page.locator('#availability article').filter({ hasText: seeded.restricted.title }).getByRole('checkbox')
    await restrictedSelection.check()
    await card.getByRole('checkbox').check()
    guideAvailable = true
    const priorRequests = requests.length
    await card.getByRole('button', { name: '重新检测：' + seeded.guide.title, exact: true }).click()
    await page.getByText('已重新测试 1 条书签。', { exact: true }).waitFor({ state: 'visible', timeout: 15000 })
    const scopedRequests = requests.slice(priorRequests)
    assert.ok(scopedRequests.length > 0 && scopedRequests.every(url => url.startsWith('/guide')), 'single-item retest must not test other selections')
    assert.equal(await restrictedSelection.isChecked(), true, 'retesting one bookmark preserves other selected bookmarks')
    const restrictedCard = page.locator('#availability article').filter({ hasText: seeded.restricted.title }).first()
    await restrictedCard.getByRole('button', { name: '更多操作：' + seeded.restricted.title, exact: true }).click()
    await page.getByRole('menuitem', { name: /^本次隐藏/ }).click()
    await restrictedCard.waitFor({ state: 'hidden' })
    const stillExists = await worker.evaluate(id => chrome.bookmarks.get(id), seeded.restricted.id)
    assert.equal(stillExists[0].url, seeded.restricted.url, 'hide must not delete the bookmark')

    // Persisting one bookmark ignore rule must not expand into a domain/folder rule.
    guideAvailable = false
    await page.getByRole('button', { name: '重新检测全部书签', exact: true }).click()
    await page.getByRole('button', { name: '重新检测全部书签', exact: true }).waitFor({ state: 'visible', timeout: 15000 })
    const oldRules = await worker.evaluate(async () => (await chrome.storage.local.get('curatorBookmarkIgnoreRules')).curatorBookmarkIgnoreRules)
    await guideCard().getByRole('button', { name: '更多操作：' + seeded.guide.title, exact: true }).click()
    await page.getByRole('menuitem', { name: /^忽略此书签/ }).click()
    await guideCard().waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: '撤销', exact: true }).click()
    await guideCard().waitFor({ state: 'visible' })
    assert.deepEqual(await worker.evaluate(async () => (await chrome.storage.local.get('curatorBookmarkIgnoreRules')).curatorBookmarkIgnoreRules), oldRules, 'undo removes only the added rule')
    await guideCard().getByRole('button', { name: '更多操作：' + seeded.guide.title, exact: true }).click()
    await page.getByRole('menuitem', { name: /^忽略此书签/ }).click()
    await guideCard().waitFor({ state: 'hidden' })
    const newRules = await worker.evaluate(async () => (await chrome.storage.local.get('curatorBookmarkIgnoreRules')).curatorBookmarkIgnoreRules)
    assert.deepEqual(newRules.domains, oldRules.domains)
    assert.deepEqual(newRules.folders, oldRules.folders)
    assert.deepEqual(newRules.bookmarks.map(rule => rule.bookmarkId).sort(), [...oldRules.bookmarks.map(rule => rule.bookmarkId), seeded.guide.id].sort())
    assert.equal((await worker.evaluate(id => chrome.bookmarks.get(id), seeded.guide.id))[0].url, seeded.guide.url)
    await page.goto(base + '#ignore')
    await page.getByRole('button', { name: '取消忽略：' + seeded.guide.title, exact: true }).click()
    await page.getByRole('button', { name: '取消忽略：' + seeded.guide.title, exact: true }).waitFor({ state: 'hidden' })
    assert.deepEqual(await worker.evaluate(async () => (await chrome.storage.local.get('curatorBookmarkIgnoreRules')).curatorBookmarkIgnoreRules), oldRules)

    // Navigate within the same options page while a real network task is active.
    await worker.evaluate(async ({ parentId, origin }) => {
      await chrome.bookmarks.create({ parentId, title: 'Pending UI check', url: origin + '/slow' })
    }, { parentId: seeded.folder.id, origin })
    await page.goto(base + '#availability')
    await page.reload()
    await page.getByRole('button', { name: /^(?:开始|重新)检测全部书签$/ }).click()
    const stop = page.getByRole('button', { name: '停止本次检测', exact: true })
    await stop.waitFor({ state: 'visible' })
    await guideCard().waitFor({ state: 'visible' })
    assert.equal(await guideCard().getByRole('button', { name: '重新检测：' + seeded.guide.title, exact: true }).isDisabled(), true)
    const runningMore = guideCard().getByRole('button', { name: '更多操作：' + seeded.guide.title, exact: true })
    await runningMore.click()
    const runningMenu = page.getByRole('menu', { name: '更多操作：' + seeded.guide.title, exact: true })
    await runningMenu.waitFor({ state: 'visible' })
    const runningItems = await runningMenu.getByRole('menuitem').evaluateAll(nodes => nodes.map(node => ({ label: node.textContent?.trim() || '', disabled: node.getAttribute('aria-disabled') === 'true' })))
    assert.equal(runningItems.filter(item => item.disabled).length, 5, 'local and mutating actions stay locked while checking')
    assert.equal(runningItems.filter(item => !item.disabled).length, 1, 'only the read-only Wayback history link remains enabled while checking')
    assert.match(runningItems.find(item => !item.disabled)?.label || '', /^在时光机查看历史/)
    await page.keyboard.press('Escape'); await runningMenu.waitFor({ state: 'hidden' })
    await page.goto(base + '#ignore')
    const ignoreMutations = page.locator('#ignore').getByRole('button').filter({ hasText: /^(?:取消忽略|清空此类规则)$/ })
    await ignoreMutations.first().waitFor({ state: 'visible' })
    assert.ok(await ignoreMutations.count() > 0)
    for (const button of await ignoreMutations.all()) assert.equal(await button.isDisabled(), true, 'ignore changes are visibly locked while checking')
    await page.goto(base + '#ai')
    const applySuggestion = page.locator('#ai').getByRole('button').filter({ hasText: /^应用建议$/ }).first()
    await applySuggestion.waitFor({ state: 'visible' })
    assert.equal(await applySuggestion.isDisabled(), true, 'AI bookmark changes are visibly locked while checking')
    await page.goto(base + '#availability')
    await stop.click()
    await page.getByRole('button', { name: /^(?:开始|重新)检测全部书签$/ }).waitFor({ state: 'visible', timeout: 5000 })
    await page.goto(base + '#ignore')
    await ignoreMutations.first().waitFor({ state: 'visible' })
    for (const button of await ignoreMutations.all()) assert.equal(await button.isEnabled(), true, 'ignore controls unlock after stopping')
    await page.goto(base + '#ai')
    await applySuggestion.waitFor({ state: 'visible' })
    assert.equal(await applySuggestion.isEnabled(), true, 'AI controls unlock after stopping')

    // Large historical records mount in bounded pages only when requested.
    await worker.evaluate(async origin => {
      const stored = await chrome.storage.local.get('curatorBookmarkDetectionHistory')
      const history = stored.curatorBookmarkDetectionHistory
      const results = Array.from({ length: 61 }, (_, index) => ({
        id: 'ui-history-' + index, title: '历史明细样本 ' + (index + 1),
        url: origin + '/history/' + (index === 60 ? 'long-path'.repeat(40) : index),
        path: '书签栏 / 历史', status: 'review', streak: 1
      }))
      history.runs.push({
        runId: 'ui-long-history', completedAt: Date.now() - 86400000, scope: history.runs[0].scope,
        results, newResults: results, recoveredResults: [],
        summary: { totalAbnormal: 61, newCount: 61, persistentCount: 0, recoveredCount: 0, reviewCount: 61, failedCount: 0 }
      })
      await chrome.storage.local.set({ curatorBookmarkDetectionHistory: history })
    }, origin)
    await page.goto(base + '#history')
    await page.reload()
    const longHistory = page.locator('#history article').filter({ hasText: '异常 61 条' })
    await longHistory.waitFor({ state: 'visible' })
    assert.equal(await longHistory.locator('li').count(), 0, 'closed histories do not render full result lists')
    await longHistory.getByRole('button', { name: /^查看本轮明细/ }).click()
    assert.equal(await longHistory.locator('li').count(), 6)
    await longHistory.getByRole('button', { name: '显示更多（剩余 55 条）', exact: true }).click()
    assert.equal(await longHistory.locator('li').count(), 56)
    await longHistory.getByRole('button', { name: '显示更多（剩余 5 条）', exact: true }).click()
    assert.equal(await longHistory.locator('li').count(), 61)
    assert.equal(await longHistory.getByRole('button', { name: /^显示更多/ }).count(), 0)
    await page.setViewportSize({ width: 390, height: 844 })
    assert.equal(await page.locator('#history').evaluate(node => node.scrollWidth <= node.clientWidth + 2), true, 'long history URLs must wrap on narrow screens')
    await longHistory.locator('li').last().scrollIntoViewIfNeeded()
    await page.screenshot({ path: path.join(output, 'history-expanded-390.png'), animations: 'disabled' })
    await longHistory.getByRole('button', { name: /^查看本轮明细/ }).click()
    await longHistory.locator('li').first().waitFor({ state: 'hidden' })

    // AI history retains the full explanation without repeating it in each collapsed card.
    await page.goto(base + '#bookmark-history')
    const organizeCard = page.locator('#bookmark-history article').filter({ hasText: '开发手册备份' })
    assert.equal(await organizeCard.getByText('与开发文档主题一致，放在此目录便于查找。', { exact: true }).count(), 0)
    await organizeCard.getByRole('button', { name: /^整理详情/ }).click()
    await organizeCard.getByText('与开发文档主题一致，放在此目录便于查找。', { exact: true }).waitFor({ state: 'visible' })
    await page.screenshot({ path: path.join(output, 'bookmark-history-details-390.png'), animations: 'disabled' })

    await page.setViewportSize({ width: 1440, height: 1000 })
    const confirmMutation = async (name) => {
      const dialog = page.getByRole('dialog').filter({ has: page.locator('#confirm-modal-title') })
      await dialog.getByRole('button', { name, exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
    }
    await page.goto(base + '#duplicates')
    const duplicates = page.locator('#duplicates')
    // Selection actions float in a portaled dock outside the section.
    const duplicateDock = page.getByRole('region', { name: '已选重复书签操作', exact: true })
    const applyKeepRule = async (rule) => {
      await duplicates.getByRole('combobox', { name: /保留规则/ }).click()
      await page.getByRole('option', { name: rule, exact: true }).click()
      await duplicates.getByRole('button', { name: /^(按推荐|按保留规则)选择重复书签当前结果$/ }).click()
    }
    for (const strategy of ['最新', '最早', '路径最短', '有标签', '新标签页来源', '最近访问']) {
      await applyKeepRule(`保留${strategy}`)
      await duplicateDock.getByText('已选 2 条', { exact: true }).waitFor()
    }
    await applyKeepRule('按推荐保留')
    const group = duplicates.locator('article').first()
    for (const checkbox of await group.getByRole('checkbox').all()) await checkbox.check()
    assert.equal(await duplicateDock.getByRole('button', { name: '删除', exact: true }).isDisabled(), true)
    await applyKeepRule('保留最早')
    await duplicateDock.getByRole('button', { name: '删除', exact: true }).click()
    await page.waitForFunction(async url => (await chrome.bookmarks.search({ url })).length === 1, origin + '/article')
    await page.getByRole('button', { name: '撤销', exact: true }).waitFor()
    const recycled = await worker.evaluate(async () => (await chrome.storage.local.get('curatorBookmarkRecycleBin')).curatorBookmarkRecycleBin)
    assert.equal(recycled.filter(item => seeded.copies.some(copy => copy.id === item.bookmarkId)).length, 2)

    // Complete the held detection so the redirect update uses real new evidence.
    await worker.evaluate(async () => {
      for (const item of await chrome.bookmarks.search({ title: 'Pending UI check' })) await chrome.bookmarks.remove(item.id)
    })
    await page.goto(base + '#availability')
    await page.reload()
    await page.getByRole('button', { name: /^(?:开始|重新)检测全部书签$/ }).click()
    await page.getByRole('button', { name: '重新检测全部书签', exact: true }).waitFor()
    await page.goto(base + '#redirects')
    const redirectCard = page.locator('#redirects article').filter({ hasText: seeded.redirect.title })
    await redirectCard.getByRole('checkbox').check()
    await page.getByRole('button', { name: '批量更新重定向已选书签为最终地址', exact: true }).click()
    await confirmMutation('更新 1 条 URL')
    await page.waitForFunction(async id => (await chrome.bookmarks.get(id))[0].url.endsWith('/article'), seeded.redirect.id)
    await page.screenshot({ path: path.join(output, 'cleanup-workflows.png'), animations: 'disabled' })

    await page.goto(base + '#ai')
    const apply = page.locator('#ai').getByRole('button', { name: `应用书签智能分析建议：${seeded.guide.title}`, exact: true })
    await page.evaluate(() => {
      const update = chrome.bookmarks.update.bind(chrome.bookmarks)
      chrome.bookmarks.update = (...args) => {
        chrome.bookmarks.update = update
        throw new Error('测试改名失败')
      }
    })
    await apply.click()
    // Only the status message is the live region; the badge carries the visible state.
    await page.locator('#ai').getByText('操作失败', { exact: true }).waitFor()
    await page.locator('#ai [role="alert"]').filter({ hasText: '测试改名失败' }).waitFor()
    assert.equal((await worker.evaluate(id => chrome.bookmarks.get(id), seeded.guide.id))[0].title, seeded.guide.title)
    await worker.evaluate(async () => {
      const key = 'curatorBookmarkAiAnalysisCheckpoint'
      const saved = (await chrome.storage.local.get(key))[key]
      await chrome.storage.local.set({ [key]: { ...saved, outcome: 'failed' } })
    })
    await page.reload()
    await page.locator('#ai').getByText('运行失败', { exact: true }).waitFor()
    await apply.click()
    await page.waitForFunction(async id => (await chrome.bookmarks.get(id))[0].title === 'iOS 自签名安装指南', seeded.guide.id)
    const renamed = await worker.evaluate(id => chrome.bookmarks.get(id), seeded.guide.id)
    assert.equal(renamed[0].url, seeded.guide.url)
    assert.equal(renamed[0].parentId, seeded.guide.parentId)
    await page.locator('#ai [role="status"]').filter({ hasText: '已应用 1 条书签命名建议。' }).waitFor()
    assert.equal(await page.locator('#ai [role="alert"]').filter({ hasText: '已应用 1 条书签命名建议。' }).count(), 0, 'A successful rename must not be announced as an error')
    await page.screenshot({ path: path.join(output, 'ai-applied.png'), animations: 'disabled' })

  }
  assert.deepEqual(errors, [])
  await rm(path.join(output, 'failure.png'), { force: true })
  await rm(path.join(output, 'failure.txt'), { force: true })
  await writeFile(path.join(output, 'audit.json'), JSON.stringify({ before, pages, card: { height: baselineCard.height, visibleCharacters: baselineCopy.length }, errors, tested: before ? [] : ['compact summary', 'lazy details', 'menu scope descriptions', 'responsive menu', 'normal and reduced motion', 'keyboard focus', 'single retest', 'hide without deleting', 'local AI without key', 'bookmark ignore scope', 'cancel ignore', 'task lock and unlock', 'incremental history details', 'AI history disclosure', 'folder preview cancel and delete', 'six duplicate strategies and keep-one guard', 'duplicate recycle persistence', 'redirect URL update'] }, null, 2))
  console.log(JSON.stringify({ before, pages: pages.length, cardHeight: baselineCard.height, visibleCharacters: baselineCopy.length, errors }))
} catch (error) {
  if (page) { await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true }).catch(() => {}); await writeFile(path.join(output, 'failure.txt'), await page.locator('body').ariaSnapshot()).catch(() => {}) }
  throw error
} finally {
  await context?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve))
  const resolved = path.resolve(temporary)
  assert.ok(resolved.startsWith(path.resolve(tmpdir()) + path.sep) && path.basename(resolved).startsWith('curator-options-ui-'))
  await rm(resolved, { recursive: true, force: true })
}

