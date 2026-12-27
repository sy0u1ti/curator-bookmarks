import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  BODY_BACKGROUND,
  FIXTURE_HOST,
  readLibrary,
  runArchiveAudit,
  runPregrantedArchiveAudit
} from './archive-single-page-browser-harness.mjs'
import {
  COPY,
  ORIGIN,
  checkDeniedAndBrokenPermissions,
  checkMetadataOwnership,
  checkMhtmlGuardsAndLock,
  checkNativeDownloadStates,
  checkPermissionRequests,
  checkSourceMoves,
  checkSyncFailures,
  fill,
  format,
  libraryStatus,
  openArchive,
  permissionNote,
  probe,
  save,
  saveFile,
  status,
  syncOption
} from './archive-single-page-scenarios.mjs'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DIST_DIR = path.resolve(process.env.CURATOR_DIST_DIR || path.join(ROOT_DIR, 'dist'))

async function checkOfflineFile({ session, fixture, allowedFileUrls }, file, { scriptsRemoved }) {
  const url = pathToFileURL(file).href
  allowedFileUrls.add(url)
  const servedBefore = fixture.hits.length
  await session.context.setOffline(true)
  const page = await session.context.newPage()
  const responses = []
  page.on('response', (response) => responses.push(response))
  try {
    await page.goto(url)
    assert.equal(await page.locator('h1').textContent(), '离线存档示例')
    assert.equal(await page.locator('#dynamic').count(), 1)
    assert.equal(await page.locator('#dynamic').textContent(), '脚本加载后才出现的动态正文。')
    assert.equal(await page.locator('body').evaluate((node) => getComputedStyle(node).backgroundColor), BODY_BACKGROUND, 'the external body background must survive offline')
    assert.equal(await page.locator('h1').evaluate((node) => getComputedStyle(node).color), 'rgb(29, 78, 216)')
    assert.equal(await page.locator('main').evaluate((node) => getComputedStyle(node).borderTopWidth), '6px')
    const images = await page.locator('img').evaluateAll((nodes) => nodes.map((node) => {
      const box = node.getBoundingClientRect()
      return [node.id, node.complete, node.naturalWidth, node.naturalHeight, box.width, box.height]
    }))
    assert.deepEqual(images, [['svg', true, 120, 40, 120, 40], ['png', true, 8, 8, 16, 16]])
    if (scriptsRemoved) assert.equal(await page.evaluate(() => window.__fixtureScriptRan), undefined)
    // Files inside an MHTML package keep their web address but carry no server address.
    const addresses = await Promise.all(responses.map((response) => response.serverAddr()))
    const fromNetwork = responses.filter((_response, index) => addresses[index]).map((response) => response.url())
    assert.deepEqual({ served: fixture.hits.slice(servedBefore), fromNetwork }, { served: [], fromNetwork: [] }, 'the offline file must not reach the server')
  } finally {
    await page.close()
    await session.context.setOffline(false)
  }
}

test('T09a: permissions, denial, three real files, offline rendering, library writes and route isolation', { timeout: 180_000 }, async (t) => {
  const manifest = JSON.parse(await readFile(path.join(DIST_DIR, 'manifest.json'), 'utf8'))
  assert.ok(manifest.optional_permissions.includes('pageCapture'))
  assert.ok(!manifest.permissions.includes('pageCapture'))
  assert.deepEqual(manifest.host_permissions, [])

  await runPregrantedArchiveAudit({ rootDir: ROOT_DIR, distDir: DIST_DIR, run: async (audit) => {
    const { session, fixture, observed, directory } = audit
    const articleUrl = `${fixture.origin}/article`
    const source = await session.context.newPage()
    await source.goto(articleUrl)

    const waiting = await openArchive(audit, articleUrl, { holdSource: true })
    await format(waiting, /独立单页 HTML/).click()
    await permissionNote(waiting, 'html', COPY.T09A_PERM_DESC_HTML_GENERIC)
    await format(waiting, /干净 Markdown/).click()
    await permissionNote(waiting, 'markdown', COPY.T09A_PERM_DESC_MARKDOWN_GENERIC)
    await waiting.close()

    const page = await openArchive(audit, articleUrl)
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
    assert.deepEqual((await probe(page)).requests, [{ permissions: ['pageCapture'], origins: [`${fixture.origin}/*`] }, { origins: [`${ORIGIN}/*`] }])
    assert.deepEqual(await readLibrary(page), before)

    // The same action with permission writes a real .md file, one bookmark and one stored snapshot.
    await page.evaluate(() => { window.__archive.deny = false })
    const markdownFile = await saveFile(page, directory)
    assert.match(markdownFile, /\.md$/)
    const markdown = await readFile(markdownFile, 'utf8')
    assert.ok(markdown.includes(articleUrl) && markdown.includes('静态正文，用于核对离线文件。') && markdown.includes('脚本加载后才出现的动态正文。'))
    await status(page, COPY.T09A_DOWNLOAD_STARTED)
    await libraryStatus(page, '已有本地快照')
    const saved = await readLibrary(page)
    const bookmark = saved.bookmarks.find((item) => item.url === articleUrl)
    assert.equal(saved.bookmarks.length, before.bookmarks.length + 1)
    const stored = saved.snapshots.filter((item) => item.bookmarkId === bookmark.id)
    assert.equal(stored.length, 1)
    assert.equal(stored[0].url, articleUrl)
    assert.equal(stored[0].hasFullText, true)

    await page.getByRole('button', { name: '重新读取来源', exact: true }).click()
    await libraryStatus(page, '已有本地快照')
    assert.ok(await page.getByRole('button', { name: '在书签管理中查看', exact: true }).isEnabled())

    await syncOption(page).click()
    await format(page, /独立单页 HTML/).click()
    await page.locator('.archive-status').filter({ hasText: '该操作不使用 AI' }).waitFor()
    const htmlFile = await saveFile(page, directory)
    assert.match(htmlFile, /\.html$/)
    await format(page, /MHTML 完整包/).click()
    const mhtmlFile = await saveFile(page, directory)
    assert.match(mhtmlFile, /\.mhtml$/)
    const html = await readFile(htmlFile, 'utf8')
    assert.ok(html.length > 200)
    assert.doesNotMatch(html, /<script\b/i)
    assert.match(html, /data-curator-inlined-css="true"/)
    assert.equal(html.match(/src="data:image\//g)?.length, 2)
    const mhtml = await readFile(mhtmlFile, 'utf8')
    assert.match(mhtml, /Content-Type: multipart\/related/i)
    assert.match(mhtml, /Content-Location: .*\/fixture\.css/)
    assert.match(mhtml, /Content-Location: .*\/diagram\.svg/)
    assert.match(mhtml, /Content-Location: .*\/badge\.png/)
    await checkOfflineFile(audit, htmlFile, { scriptsRemoved: true })
    await checkOfflineFile(audit, mhtmlFile, { scriptsRemoved: false })
    for (const [file, content, scriptsRemoved] of [[htmlFile, html, true], [mhtmlFile, mhtml, false]]) {
      const withoutBackground = content.replaceAll(BODY_BACKGROUND, 'transparent')
      assert.notEqual(withoutBackground, content, file)
      const damaged = path.join(directory, `no-background${path.extname(file)}`)
      await writeFile(damaged, withoutBackground)
      await assert.rejects(checkOfflineFile(audit, damaged, { scriptsRemoved }), (error) => {
        t.diagnostic(`${path.basename(damaged)}: ${error.message}; actual ${error.actual}, expected ${error.expected}`)
        assert.match(error.message, /the external body background must survive offline/)
        assert.deepEqual([error.actual, error.expected], ['rgba(0, 0, 0, 0)', BODY_BACKGROUND])
        return true
      })
    }
    const urls = await probe(page)
    assert.equal(urls.created.length, 3)
    assert.deepEqual(urls.revoked, urls.created, 'every blob URL is released once')
    assert.deepEqual(await readLibrary(page), saved, 'saving without sync leaves the library untouched')
    await page.close()

    // Route B neither saves under route A nor changes the snapshot already stored for A.
    const routeA = `${fixture.origin}/app#/a`
    const routeB = `${fixture.origin}/app#/b`
    await source.goto(routeA)
    const routed = await openArchive(audit, routeA)
    await syncOption(routed).click()
    await saveFile(routed, directory)
    await libraryStatus(routed, '已有本地快照')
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
    await libraryStatus(routed, '未收藏')
    assert.equal(routedDownloads, 0)
    assert.deepEqual(await readLibrary(routed), afterA)
    await saveFile(routed, directory)
    await libraryStatus(routed, '已有本地快照')
    const afterB = await readLibrary(routed)
    const bookmarkB = afterB.bookmarks.find((item) => item.url === routeB)
    assert.notEqual(bookmarkB.id, bookmarkA.id)
    assert.match(JSON.stringify(afterB.snapshots.find((item) => item.bookmarkId === bookmarkB.id)), /ROUTE_B_TEXT/)
    assert.deepEqual(afterB.snapshots.find((item) => item.bookmarkId === bookmarkA.id), snapshotA)
    await routed.close()
  } })
})

test('T09a: every permission answer, native download state, capture guard and page move in the real browser', { timeout: 240_000 }, async (t) => {
  await runPregrantedArchiveAudit({ rootDir: ROOT_DIR, distDir: DIST_DIR, run: async (audit) => {
    for (const check of [
      checkPermissionRequests, checkDeniedAndBrokenPermissions, checkNativeDownloadStates, checkSyncFailures,
      checkMhtmlGuardsAndLock, checkSourceMoves, checkMetadataOwnership
    ]) {
      await check(audit)
      t.diagnostic(`${check.name} passed`)
    }
  } })
})

const UNSAFE_PORT_LEAK = 'http://127.0.0.1:1/async/folae'
const LOCAL_LEAKS = ['http://127.0.0.1:9999/secret', 'https://localhost:4343/test', UNSAFE_PORT_LEAK]
const PAGE_LEAK = 'https://page-leak.example.invalid/ping'
const REDIRECT_LEAK = 'https://redirect-leak.example.invalid/landing'
const SOCKET_LEAK = 'wss://ws-leak.example.invalid/socket'
const WORKER_LEAK = 'https://sw-leak.example.invalid/ping'
const BLOCKED_REQUEST = /^(console\.error\(|service-worker log\.error: ).*(Failed to load resource|blocked by CORS policy|WebSocket connection to)/s

/** Accepts only the planned leaks: full addresses wherever they are visible, exact hosts on the proxy, and no unrelated error. */
function checkPlannedLeaks(error) {
  const channels = Object.fromEntries(error.errors.filter((item) => item.channel).map((item) => [item.channel, item.urls]))
  const fromPage = [PAGE_LEAK, REDIRECT_LEAK, SOCKET_LEAK]
  assert.deepEqual({ page: channels.page?.toSorted(), worker: channels.worker?.toSorted(), netlog: channels.netlog?.toSorted() }, {
    page: [...LOCAL_LEAKS, ...fromPage].sort(),
    worker: [...LOCAL_LEAKS, WORKER_LEAK].sort(),
    netlog: [...LOCAL_LEAKS, ...fromPage, WORKER_LEAK].sort()
  })
  // Chromium refuses port 1 before it connects, so that port must never show up here.
  const proxied = new Set(channels.proxy.map((entry) => {
    const target = entry.replace(/^(CONNECT|UPGRADE) /, '')
    return new URL(target.includes('://') ? target : `https://${target}`).host.replace(/:443$/, '')
  }))
  assert.deepEqual([...proxied].sort(), [
    '127.0.0.1:9999', 'localhost:4343', 'page-leak.example.invalid', 'redirect-leak.example.invalid', 'sw-leak.example.invalid', 'ws-leak.example.invalid'
  ])

  const netlog = error.errors.find((item) => item.channel === 'netlog')
  const sources = netlog.message.split('; sources: ')[1].split('; ')[netlog.urls.indexOf(UNSAFE_PORT_LEAK)].replace(/^#\d+ /, '').split(', ')
  assert.deepEqual(sources.map((source) => source.replace(/ annotation=(other|unknown)$/, '')).sort(), [
    'initiator=extension method=GET error=ERR_UNSAFE_PORT', 'initiator=web method=GET error=ERR_UNSAFE_PORT'
  ])

  const others = error.errors.filter((item) => !item.channel)
  assert.equal(others.length, 1, 'only the browser messages about the blocked requests may accompany the leaks')
  assert.match(others[0].message, /^Runtime errors: /)
  for (const entry of others[0].message.replace('Runtime errors: ', '').split(/; (?=console\.error\(|pageerror\(|service-worker |proxy: )/)) {
    assert.match(entry, BLOCKED_REQUEST)
  }
}

test('T09a audit: real page, redirect, WebSocket, worker and other local requests are each caught on every channel', { timeout: 60_000 }, async (t) => {
  const requestAll = (urls) => Promise.all(urls.map((url) => fetch(url).then(() => 'open', () => 'blocked')))
  let blocked
  await assert.rejects(runPregrantedArchiveAudit({ rootDir: ROOT_DIR, distDir: DIST_DIR, run: async ({ session, fixture }) => {
    const page = await session.context.newPage()
    await page.goto(`${fixture.origin}/app`)
    const fromPage = await page.evaluate(requestAll, [PAGE_LEAK, '/redirect-external', ...LOCAL_LEAKS])
    const socket = await page.evaluate((url) => new Promise((resolve) => {
      const connection = new WebSocket(url)
      connection.onerror = () => resolve('blocked')
      connection.onopen = () => resolve('open')
    }), SOCKET_LEAK)
    const fromWorker = await session.context.serviceWorkers()[0].evaluate(requestAll, [WORKER_LEAK, ...LOCAL_LEAKS])
    blocked = [...fromPage, socket, ...fromWorker]
  } }), (error) => {
    checkPlannedLeaks(error)
    t.diagnostic(error.errors.filter((item) => item.channel).map((item) => `${item.channel} ${item.urls.length}`).join(', '))
    return true
  })
  assert.deepEqual([...new Set(blocked)], ['blocked'])
})

test('T09a audit: one unplanned request beside the planned leaks still fails the counterexample', () => {
  const planned = () => ({
    page: [...LOCAL_LEAKS, PAGE_LEAK, REDIRECT_LEAK, SOCKET_LEAK],
    worker: [...LOCAL_LEAKS, WORKER_LEAK],
    proxy: ['http://127.0.0.1:9999/secret', ...['localhost', 'page-leak.example.invalid', 'redirect-leak.example.invalid', 'sw-leak.example.invalid', 'ws-leak.example.invalid']
      .map((host) => `CONNECT ${host}:${host === 'localhost' ? 4343 : 443}`)],
    netlog: [...LOCAL_LEAKS, PAGE_LEAK, REDIRECT_LEAK, SOCKET_LEAK, WORKER_LEAK],
    sources: ['web', 'extension'].map((name) => `initiator=${name} method=GET error=ERR_UNSAFE_PORT annotation=unknown`),
    others: ['Runtime errors: console.error(page): Failed to load resource: net::ERR_UNSAFE_PORT; service-worker log.error: blocked by CORS policy']
  })
  const report = (change = () => {}) => {
    const leaks = planned()
    change(leaks)
    const sources = leaks.netlog.map((url, index) => `#${index + 1} ${url === UNSAFE_PORT_LEAK ? leaks.sources.join(', ') : 'unknown'}`).join('; ')
    const channels = ['page', 'worker', 'proxy', 'netlog'].map((channel) =>
      Object.assign(new Error(`Outbound requests on ${channel}: …${channel === 'netlog' ? `; sources: ${sources}` : ''}`), { channel, urls: leaks[channel] }))
    return new AggregateError([...channels, ...leaks.others.map((message) => new Error(message))])
  }
  checkPlannedLeaks(report())
  const root = 'http://127.0.0.1:1/'
  const unplanned = {
    'root path': (leaks) => leaks.netlog.push(root),
    'root path with a query': (leaks) => leaks.netlog.push(`${root}?key=1`),
    'planned path with a query': (leaks) => leaks.netlog.push(`${UNSAFE_PORT_LEAK}?key=1`),
    'other path on a planned host': (leaks) => leaks.netlog.push('https://page-leak.example.invalid/other'),
    'root path from the page': (leaks) => leaks.page.push(root),
    'root path from the worker': (leaks) => leaks.worker.push(root),
    'planned address asked twice by the page': (leaks) => leaks.page.push(UNSAFE_PORT_LEAK),
    'port 1 on the proxy': (leaks) => leaks.proxy.push('CONNECT 127.0.0.1:1'),
    'third sender of the planned address': (leaks) => leaks.sources.push('initiator=none method=POST error=ERR_UNSAFE_PORT annotation=unknown'),
    'planned address sent by an updater': (leaks) => { leaks.sources[0] = leaks.sources[0].replace('unknown', 'update-client') },
    'missing planned request': (leaks) => leaks.netlog.shift(),
    'unrelated failure': (leaks) => leaks.others.push('browser close: failed'),
    'unrelated page error': (leaks) => { leaks.others[0] += '; pageerror(page): Failed to load resource' }
  }
  for (const [label, change] of Object.entries(unplanned)) {
    assert.throws(() => checkPlannedLeaks(report(change)), { name: 'AssertionError' }, label)
  }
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
      startFixture: async () => ({ origin: `http://${FIXTURE_HOST}:1`, probeUrl: `http://${FIXTURE_HOST}:1/worker-probe`, close: async () => { order.push('fixture') } }),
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
