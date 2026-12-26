import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readLibrary, runArchiveAudit, runPregrantedArchiveAudit } from './archive-single-page-browser-harness.mjs'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DIST_DIR = path.resolve(process.env.CURATOR_DIST_DIR || path.join(ROOT_DIR, 'dist'))
const COPY = JSON.parse(await readFile(path.join(ROOT_DIR, 'src/archive/archive-single-copy.fixture.json'), 'utf8'))
const ORIGIN = 'http://127.0.0.1'

const fill = (template, values) => Object.entries(values).reduce((text, [key, value]) => text.replace(`{${key}}`, value), template)
const pattern = (template) => new RegExp(template.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{\w+\}/g, '.+'))

async function openArchive({ session, sourceUrl, downloadsApi = false, holdSource = false }) {
  const page = await session.context.newPage()
  await page.addInitScript(({ downloadsApi, holdSource }) => {
    const probe = { requests: [], deny: false, created: [], revoked: [] }
    window.__archive = probe
    const request = chrome.permissions.request.bind(chrome.permissions)
    chrome.permissions.request = (query, callback) => {
      probe.requests.push(structuredClone(query))
      if (probe.deny) callback(false)
      else request(query, callback)
    }
    const create = URL.createObjectURL.bind(URL)
    const revoke = URL.revokeObjectURL.bind(URL)
    URL.createObjectURL = (blob) => { const url = create(blob); probe.created.push(url); return url }
    URL.revokeObjectURL = (url) => { probe.revoked.push(url); revoke(url) }
    if (!downloadsApi) Object.defineProperty(chrome, 'downloads', { value: undefined })
    if (holdSource) chrome.tabs.get = () => {}
  }, { downloadsApi, holdSource })
  await page.goto(`${session.extensionBaseUrl}/src/archive/archive.html`)
  const tabId = await page.evaluate(async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id, sourceUrl)
  assert.ok(Number.isInteger(tabId), `source tab not found for ${sourceUrl}`)
  await page.goto(`${session.extensionBaseUrl}/src/archive/archive.html?tabId=${tabId}`)
  if (!holdSource) await page.getByText(sourceUrl, { exact: true }).waitFor()
  return page
}

const save = (page) => page.getByRole('button', { name: /^(保存离线文件|重新保存网页)$/ })
const format = (page, name) => page.getByRole('group', { name: '选择单页存档格式' }).getByRole('button', { name })
const status = (page, template) => page.locator('.archive-status').filter({ hasText: pattern(template) }).waitFor()
const syncOption = (page) => page.getByText('保存时同步加入书签并生成本地可检索快照', { exact: true })
const permissionNote = (page, name, text) => page
  .locator(`[data-permission-description="${name}"] .curator-status-message-content`)
  .filter({ hasText: text }).waitFor()
const probe = (page) => page.evaluate(() => window.__archive)

async function saveFile(page, directory) {
  const pending = page.waitForEvent('download')
  await save(page).click()
  const download = await pending
  const file = path.join(directory, download.suggestedFilename())
  await download.saveAs(file)
  return file
}

async function checkOfflineFile({ session, allowedFileUrls }, file) {
  const url = pathToFileURL(file).href
  allowedFileUrls.add(url)
  await session.context.setOffline(true)
  try {
    const page = await session.context.newPage()
    await page.goto(url)
    assert.equal(await page.locator('h1').textContent(), '离线存档示例')
    assert.equal(await page.locator('#dynamic').count(), 1)
    assert.equal(await page.locator('#dynamic').textContent(), '脚本加载后才出现的动态正文。')
    assert.equal(await page.locator('h1').evaluate((node) => getComputedStyle(node).color), 'rgb(29, 78, 216)')
    assert.equal(await page.locator('main').evaluate((node) => getComputedStyle(node).borderTopWidth), '6px')
    const images = await page.locator('img').evaluateAll((nodes) => nodes.map((node) => {
      const box = node.getBoundingClientRect()
      return [node.id, node.complete, node.naturalWidth, node.naturalHeight, box.width, box.height]
    }))
    assert.deepEqual(images, [['svg', true, 120, 40, 120, 40], ['png', true, 8, 8, 16, 16]])
    await page.close()
  } finally {
    await session.context.setOffline(false)
  }
}

test('T09a: permissions, denial, three real files, offline rendering, library writes and route isolation', { timeout: 180_000 }, async () => {
  const manifest = JSON.parse(await readFile(path.join(DIST_DIR, 'manifest.json'), 'utf8'))
  assert.ok(manifest.optional_permissions.includes('pageCapture'))
  assert.ok(!manifest.permissions.includes('pageCapture'))
  assert.deepEqual(manifest.host_permissions, [])

  await runPregrantedArchiveAudit({ rootDir: ROOT_DIR, distDir: DIST_DIR, run: async (audit) => {
    const { session, fixture, observed, directory } = audit
    const articleUrl = `${fixture.origin}/article`
    const source = await session.context.newPage()
    await source.goto(articleUrl)

    const waiting = await openArchive({ session, sourceUrl: articleUrl, holdSource: true })
    await format(waiting, /独立单页 HTML/).click()
    await permissionNote(waiting, 'html', COPY.T09A_PERM_DESC_HTML_GENERIC)
    await format(waiting, /干净 Markdown/).click()
    await permissionNote(waiting, 'markdown', COPY.T09A_PERM_DESC_MARKDOWN_GENERIC)
    await waiting.close()

    const page = await openArchive({ session, sourceUrl: articleUrl })
    const [worker] = session.context.serviceWorkers()
    await worker.evaluate((url) => fetch(url).then((response) => response.text()), fixture.probeUrl)
    assert.ok(observed.page.has(articleUrl), 'the page channel must see real traffic')
    assert.ok(observed.worker.has(fixture.probeUrl), 'the worker channel must see real traffic')

    assert.deepEqual(await page.locator('[data-permission-badge]').allTextContents(), [
      COPY.T09A_PERM_BADGE_MHTML, COPY.T09A_PERM_BADGE_SITE_ONLY, COPY.T09A_PERM_BADGE_SITE_ONLY
    ])
    await permissionNote(page, 'mhtml', COPY.T09A_PERM_DESC_MHTML)
    for (const width of [800, 320]) {
      await page.setViewportSize({ width, height: 900 })
      const fit = await page.evaluate(() => {
        const labels = [...document.querySelectorAll('[data-permission-badge]')].map((badge) => badge.parentElement)
        const note = document.querySelector('[data-permission-description]')
        return {
          labels: labels.every((label) => {
            const button = label.closest('button').getBoundingClientRect()
            return [...label.children].every((child) => child.getBoundingClientRect().left >= button.left - 0.5 && child.getBoundingClientRect().right <= button.right + 0.5)
          }),
          note: note.scrollHeight <= note.clientHeight + 1
        }
      })
      assert.deepEqual(fit, { labels: true, note: true }, `permission text must be fully readable at ${width}`)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no sideways overflow at ${width}`)
      if (process.env.CURATOR_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.CURATOR_SCREENSHOT_DIR, `t09a-${width}.png`), fullPage: true })
    }
    await page.setViewportSize({ width: 800, height: 900 })

    // A denial with library sync enabled writes neither a file, a bookmark nor a snapshot.
    const before = await readLibrary(page)
    let downloads = 0
    page.on('download', () => { downloads += 1 })
    await syncOption(page).click()
    await page.evaluate(() => { window.__archive.deny = true })
    await save(page).click()
    await status(page, COPY.T09A_PERM_DENIED_MHTML)
    await page.getByText(COPY.T09A_PERM_DENIED_SWITCH_GUIDE, { exact: true }).waitFor()
    if (process.env.CURATOR_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.CURATOR_SCREENSHOT_DIR, 't09a-denied.png'), fullPage: true })
    await page.getByRole('button', { name: COPY.T09A_SWITCH_TO_HTML_BUTTON, exact: true }).click()
    await status(page, fill(COPY.T09A_SWITCHED_FORMAT_HINT, { format: '独立单页 HTML' }))
    await permissionNote(page, 'html', fill(COPY.T09A_PERM_DESC_HTML, { origin: ORIGIN }))
    await save(page).click()
    await status(page, fill(COPY.T09A_PERM_DENIED_SITE, { origin: ORIGIN }))
    await page.getByRole('button', { name: COPY.T09A_SWITCH_TO_MARKDOWN_BUTTON, exact: true }).click()
    await status(page, fill(COPY.T09A_SWITCHED_FORMAT_HINT, { format: '干净 Markdown' }))
    await permissionNote(page, 'markdown', fill(COPY.T09A_PERM_DESC_MARKDOWN, { origin: ORIGIN }))
    assert.equal(downloads, 0)
    assert.deepEqual((await probe(page)).created, [])
    assert.deepEqual((await probe(page)).requests, [{ permissions: ['pageCapture'] }, { origins: [`${ORIGIN}/*`] }])
    assert.deepEqual(await readLibrary(page), before)

    // The same action with permission writes a real .md file, one bookmark and one stored snapshot.
    await page.evaluate(() => { window.__archive.deny = false })
    const markdownFile = await saveFile(page, directory)
    assert.match(markdownFile, /\.md$/)
    const markdown = await readFile(markdownFile, 'utf8')
    assert.ok(markdown.includes(articleUrl) && markdown.includes('静态正文，用于核对离线文件。') && markdown.includes('脚本加载后才出现的动态正文。'))
    await status(page, COPY.T09A_DOWNLOAD_STARTED)
    await page.locator('.archive-library-status').filter({ hasText: '已有本地快照' }).waitFor()
    const saved = await readLibrary(page)
    const bookmark = saved.bookmarks.find((item) => item.url === articleUrl)
    assert.equal(saved.bookmarks.length, before.bookmarks.length + 1)
    const stored = saved.snapshots.filter((item) => item.bookmarkId === bookmark.id)
    assert.equal(stored.length, 1)
    assert.equal(stored[0].url, articleUrl)
    assert.equal(stored[0].hasFullText, true)

    await page.getByRole('button', { name: '重新读取来源', exact: true }).click()
    await page.locator('.archive-library-status').filter({ hasText: '已有本地快照' }).waitFor()
    assert.ok(await page.getByRole('button', { name: '在书签管理中查看', exact: true }).isEnabled())

    await syncOption(page).click()
    await format(page, /独立单页 HTML/).click()
    await page.locator('.archive-status').filter({ hasText: '该操作不使用 AI' }).waitFor()
    const htmlFile = await saveFile(page, directory)
    assert.match(htmlFile, /\.html$/)
    await format(page, /MHTML 完整包/).click()
    const mhtmlFile = await saveFile(page, directory)
    assert.match(mhtmlFile, /\.mhtml$/)
    const mhtml = await readFile(mhtmlFile, 'utf8')
    assert.match(mhtml, /Content-Location: .*\/fixture\.css/)
    assert.match(mhtml, /Content-Location: .*\/diagram\.svg/)
    assert.match(mhtml, /Content-Location: .*\/badge\.png/)
    await checkOfflineFile(audit, htmlFile)
    await checkOfflineFile(audit, mhtmlFile)
    const urls = await probe(page)
    assert.equal(urls.created.length, 3)
    assert.deepEqual(urls.revoked, urls.created, 'every blob URL is released once')
    assert.deepEqual(await readLibrary(page), saved, 'saving without sync leaves the library untouched')
    await page.close()

    // Real chrome.downloads reports the real end state, and a throwing search property cannot freeze the page.
    const tracked = await openArchive({ session, sourceUrl: articleUrl, downloadsApi: true })
    await format(tracked, /独立单页 HTML/).click()
    await save(tracked).click()
    await status(tracked, COPY.T09A_DOWNLOAD_COMPLETED)
    assert.deepEqual((await probe(tracked)).revoked, (await probe(tracked)).created)
    await tracked.evaluate(() => {
      const native = chrome.downloads
      const guarded = { onChanged: { addListener() {}, removeListener() {} }, download: (...args) => native.download(...args) }
      Object.defineProperty(guarded, 'search', { get() { throw new Error('Permission revoked') } })
      Object.defineProperty(chrome, 'downloads', { value: guarded, configurable: true })
    })
    await save(tracked).click()
    await status(tracked, COPY.T09A_DOWNLOAD_TRACKING_ERROR)
    assert.ok(await save(tracked).isEnabled())
    await tracked.close()

    // Route B neither saves under route A nor changes the snapshot already stored for A.
    const routeA = `${fixture.origin}/app#/a`
    const routeB = `${fixture.origin}/app#/b`
    await source.goto(routeA)
    const routed = await openArchive({ session, sourceUrl: routeA })
    await syncOption(routed).click()
    await saveFile(routed, directory)
    await routed.locator('.archive-library-status').filter({ hasText: '已有本地快照' }).waitFor()
    const afterA = await readLibrary(routed)
    const bookmarkA = afterA.bookmarks.find((item) => item.url === routeA)
    const snapshotA = afterA.snapshots.find((item) => item.bookmarkId === bookmarkA.id)
    assert.match(JSON.stringify(snapshotA), /ROUTE_A_TEXT/)
    let routedDownloads = 0
    routed.on('download', () => { routedDownloads += 1 })
    await source.evaluate(() => { location.hash = '#/b' })
    await source.getByText('ROUTE_B_TEXT').waitFor()
    await save(routed).click()
    await status(routed, COPY.T09A_SOURCE_CHANGED_ABORT)
    await routed.getByText(routeB, { exact: true }).waitFor()
    await routed.locator('.archive-library-status').filter({ hasText: '未收藏' }).waitFor()
    assert.equal(routedDownloads, 0)
    assert.deepEqual(await readLibrary(routed), afterA)
    await saveFile(routed, directory)
    await routed.locator('.archive-library-status').filter({ hasText: '已有本地快照' }).waitFor()
    const afterB = await readLibrary(routed)
    const bookmarkB = afterB.bookmarks.find((item) => item.url === routeB)
    assert.notEqual(bookmarkB.id, bookmarkA.id)
    assert.match(JSON.stringify(afterB.snapshots.find((item) => item.bookmarkId === bookmarkB.id)), /ROUTE_B_TEXT/)
    assert.deepEqual(afterB.snapshots.find((item) => item.bookmarkId === bookmarkA.id), snapshotA)
    await routed.close()
  } })
})

function fakeAudit({ emit = () => {}, netlog = [], runError, launchError, closeError } = {}) {
  const order = []
  const listeners = new Map()
  const context = {
    setDefaultTimeout() {}, pages: () => [], serviceWorkers: () => [],
    on: (name, listener) => listeners.set(name, listener)
  }
  let block
  return {
    order,
    options: {
      rootDir: ROOT_DIR,
      distDir: DIST_DIR,
      startProxy: async ({ onBlocked }) => { block = onBlocked; return { url: 'http://127.0.0.1:1', close: async () => { order.push('proxy') } } },
      startFixture: async () => ({ origin: ORIGIN, probeUrl: `${ORIGIN}/worker-probe`, close: async () => { order.push('fixture') } }),
      createSwMonitor: () => ({ attachWorker() {}, attachBrowserCdp: async () => {}, collect: async () => {}, waitForPendingInstalls: async () => {} }),
      readNetLog: async () => { order.push('netlog'); return netlog },
      launch: async ({ onContextCreated, onBeforeCleanup }) => {
        await onContextCreated(context)
        const cleanup = () => onBeforeCleanup({ netLogPath: 'netlog.json', browser: { engine: 'ego-lite' } })
        if (launchError) {
          await cleanup()
          throw launchError
        }
        return { context, close: async () => { await cleanup(); if (closeError) throw closeError } }
      },
      run: async () => {
        emit({
          request: (url, worker) => listeners.get('request')({ url: () => url, serviceWorker: () => worker }),
          block: (url) => block(url)
        })
        if (runError) throw runError
      }
    }
  }
}

test('T09a audit: each outbound channel fails on its own, and a clean run passes', async () => {
  const leak = 'https://leak.example.invalid/'
  await runArchiveAudit(fakeAudit().options)
  await assert.rejects(runArchiveAudit(fakeAudit({ emit: ({ request }) => request(leak, null) }).options), /Outbound requests on page/)
  await assert.rejects(runArchiveAudit(fakeAudit({ emit: ({ request }) => request(leak, {}) }).options), /Outbound requests on worker/)
  await assert.rejects(runArchiveAudit(fakeAudit({ emit: ({ block }) => block(leak) }).options), /Outbound requests on proxy/)
  await assert.rejects(runArchiveAudit(fakeAudit({ netlog: [leak] }).options), /Outbound requests on netlog/)
})

test('T09a audit: failed launches, scenarios and closes are still audited and every error is kept', async () => {
  const leak = 'https://leak.example.invalid/'
  for (const kind of ['launchError', 'runError', 'closeError']) {
    const primary = new Error(`primary ${kind}`)
    const { options, order } = fakeAudit({ [kind]: primary, netlog: [leak] })
    await assert.rejects(runArchiveAudit(options), (error) => {
      assert.ok(error instanceof AggregateError)
      assert.ok(error.errors.some((item) => item === primary || item.cause === primary))
      assert.match(error.message, /Outbound requests on netlog/)
      return true
    })
    assert.deepEqual(order, ['netlog', 'fixture', 'proxy'])
  }
})
