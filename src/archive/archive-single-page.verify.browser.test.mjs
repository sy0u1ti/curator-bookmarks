import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { inspect } from 'node:util'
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
const PLANNED_CHANNELS = {
  page: [...LOCAL_LEAKS, PAGE_LEAK, REDIRECT_LEAK, SOCKET_LEAK],
  worker: [...LOCAL_LEAKS, WORKER_LEAK],
  // Chromium refuses port 1 before it connects, so that port must never show up on the proxy.
  proxy: ['127.0.0.1:9999', 'localhost:4343', 'page-leak.example.invalid', 'redirect-leak.example.invalid', 'sw-leak.example.invalid', 'ws-leak.example.invalid'],
  netlog: [...LOCAL_LEAKS, PAGE_LEAK, REDIRECT_LEAK, SOCKET_LEAK, WORKER_LEAK]
}
const PLANNED_SENDERS = ['web', 'extension'].map((name) => `initiator=${name} method=GET error=ERR_UNSAFE_PORT`)
const LISTED_SENDER = /^initiator=(extension|web|opaque|none|other|unknown) method=(GET|POST|unknown) error=(ERR_UNSAFE_PORT|unknown) annotation=(update-client|other|unknown)$/

/** The messages Chromium really writes for the planned leaks, each with the resource it is about. */
function plannedMessages(origin) {
  const onPage = (text, resource) => ({ text: `console.error(${origin}/app): ${text}`, resource })
  const notLoaded = (code, resource) => onPage(`Failed to load resource: net::${code}`, resource)
  const noCors = (from) => `Access to fetch at '${LOCAL_LEAKS[0]}' from origin '${from}' has been blocked by CORS policy: No 'Access-Control-Allow-Origin' header is present on the requested resource.`
  return [
    ...[PAGE_LEAK, REDIRECT_LEAK, LOCAL_LEAKS[1]].map((resource) => notLoaded('ERR_TUNNEL_CONNECTION_FAILED', resource)),
    notLoaded('ERR_UNSAFE_PORT', UNSAFE_PORT_LEAK),
    notLoaded('ERR_FAILED', LOCAL_LEAKS[0]),
    onPage(noCors(origin), `${origin}/app`),
    onPage(`WebSocket connection to '${SOCKET_LEAK}' failed: `, ''),
    { text: `service-worker log.error: ${noCors('<extension>')}`, resource: '' }
  ]
}

function countDifferences(actual, planned) {
  const missing = [...planned]
  let unexpected = 0
  for (const item of actual) {
    const index = missing.indexOf(item)
    if (index === -1) unexpected += 1
    else missing.splice(index, 1)
  }
  return { unexpected, missing: missing.length }
}

function readProxyHost(entry) {
  const target = entry.replace(/^(CONNECT|UPGRADE) /, '')
  const url = URL.parse(target.includes('://') ? target : `https://${target}`)
  return url ? url.host.replace(/:443$/, '') : 'unreadable'
}

/** Compares full addresses and messages, but a failure only names channels, counts and fixed categories, never what was compared. */
function checkPlannedLeaks(error, origin) {
  const reasons = []
  const all = error.errors ?? [error]
  const channels = Object.fromEntries(Object.keys(PLANNED_CHANNELS).map((name) => [name, all.filter((item) => item.channel === name).flatMap((item) => item.urls)]))
  for (const [name, planned] of Object.entries(PLANNED_CHANNELS)) {
    const actual = name === 'proxy' ? [...new Set(channels.proxy.map(readProxyHost))] : channels[name]
    const { unexpected, missing } = countDifferences(actual, planned)
    if (unexpected || missing) reasons.push(`${name}: ${unexpected} unexpected, ${missing} missing`)
  }

  const described = all.find((item) => item.channel === 'netlog')?.message.split('; sources: ').at(-1).split('; ') ?? []
  const sendersOf = (index) => (described[index] ?? '').replace(/^#\d+ /, '').split(', ')
  const list = (senders) => senders.map((sender) => (LISTED_SENDER.test(sender) ? sender : 'unlisted')).join(', ')
  channels.netlog.forEach((url, index) => { if (!PLANNED_CHANNELS.netlog.includes(url)) reasons.push(`unexpected sender: ${list(sendersOf(index))}`) })
  const senders = sendersOf(channels.netlog.indexOf(UNSAFE_PORT_LEAK))
  const compared = countDifferences(senders.map((sender) => sender.replace(/ annotation=(other|unknown)$/, '')), PLANNED_SENDERS)
  if (compared.unexpected || compared.missing) reasons.push(`port 1 senders: ${list(senders)}`)

  const others = all.filter((item) => !Object.hasOwn(PLANNED_CHANNELS, item.channel ?? ''))
  const runtime = others.filter((item) => item.entries)
  if (runtime.length !== 1 || others.length !== 1) reasons.push(`other errors: ${runtime.length} runtime, ${others.length - runtime.length} unrelated`)
  const key = ({ text, resource }) => JSON.stringify([text.replace(/chrome-extension:\/\/[a-p]{32}(?=')/, '<extension>'), resource])
  const { unexpected } = countDifferences(runtime.flatMap((item) => item.entries).map(key), plannedMessages(origin).map(key))
  if (unexpected) reasons.push(`runtime messages: ${unexpected} unexpected`)
  if (reasons.length) throw new Error(`The planned leaks do not match. ${reasons.join('; ')}`)
}

test('T09a audit: real page, redirect, WebSocket, worker and other local requests are each caught on every channel', { timeout: 60_000 }, async (t) => {
  const requestAll = (urls) => Promise.all(urls.map((url) => fetch(url).then(() => 'open', () => 'blocked')))
  let blocked, origin
  await assert.rejects(runPregrantedArchiveAudit({ rootDir: ROOT_DIR, distDir: DIST_DIR, run: async ({ session, fixture }) => {
    origin = fixture.origin
    const page = await session.context.newPage()
    await page.goto(`${origin}/app`)
    const fromPage = await page.evaluate(requestAll, [PAGE_LEAK, '/redirect-external', ...LOCAL_LEAKS])
    const socket = await page.evaluate((url) => new Promise((resolve) => {
      const connection = new WebSocket(url)
      connection.onerror = () => resolve('blocked')
      connection.onopen = () => resolve('open')
    }), SOCKET_LEAK)
    const fromWorker = await session.context.serviceWorkers()[0].evaluate(requestAll, [WORKER_LEAK, ...LOCAL_LEAKS])
    blocked = [...fromPage, socket, ...fromWorker]
  } }), (error) => {
    checkPlannedLeaks(error, origin)
    assert.ok(error.errors.every((item) => !Object.keys(item).includes('entries')), 'the separate messages must stay out of printed errors')
    t.diagnostic(error.errors.filter((item) => item.channel).map((item) => `${item.channel} ${item.urls.length}`).join(', '))
    return true
  })
  assert.deepEqual([...new Set(blocked)], ['blocked'])
})

test('T09a audit: anything beside the planned leaks fails the counterexample without repeating what it was', () => {
  const origin = `http://${FIXTURE_HOST}:45123`
  const extension = `chrome-extension://${'a'.repeat(32)}`
  const secret = 'http://127.0.0.1:1/?key=SECRET'
  const planned = () => ({
    page: [...PLANNED_CHANNELS.page],
    worker: [...PLANNED_CHANNELS.worker],
    proxy: PLANNED_CHANNELS.proxy.map((host) => (host.includes('9999') ? `http://${host}/secret` : `CONNECT ${host}${host.includes(':') ? '' : ':443'}`)),
    netlog: [...PLANNED_CHANNELS.netlog],
    senders: PLANNED_SENDERS.map((sender) => `${sender} annotation=unknown`),
    messages: plannedMessages(origin).map((entry) => ({ ...entry, text: entry.text.replace('<extension>', extension) })),
    others: []
  })
  const report = (change = () => {}) => {
    const leaks = planned()
    change(leaks)
    const unplanned = 'initiator=none method=POST error=ERR_UNSAFE_PORT annotation=unknown'
    const sources = leaks.netlog.map((url, index) => `#${index + 1} ${url === UNSAFE_PORT_LEAK ? leaks.senders.join(', ') : unplanned}`).join('; ')
    const channels = Object.keys(PLANNED_CHANNELS).map((channel) => Object.assign(
      new Error(`Outbound requests on ${channel}: ${JSON.stringify(leaks[channel])}${channel === 'netlog' ? `; sources: ${sources}` : ''}`), { channel, urls: leaks[channel] }))
    const runtime = Object.defineProperty(new Error(`Runtime errors: ${leaks.messages.map((entry) => entry.text).join('; ')}`), 'entries', { value: leaks.messages })
    return new AggregateError([...channels, runtime, ...leaks.others])
  }
  checkPlannedLeaks(report(), origin)

  const sender = 'initiator=none method=POST error=ERR_UNSAFE_PORT annotation=unknown'
  const onPage = (text, resource) => (leaks) => leaks.messages.push({ text: `console.error(${origin}/app): ${text}`, resource })
  for (const [label, change, reason] of [
    ['root path', (leaks) => leaks.netlog.push('http://127.0.0.1:1/'), `netlog: 1 unexpected, 0 missing; unexpected sender: ${sender}`],
    ['root path with a query', (leaks) => leaks.netlog.push(secret), `netlog: 1 unexpected, 0 missing; unexpected sender: ${sender}`],
    ['planned path with a query', (leaks) => leaks.netlog.push(`${UNSAFE_PORT_LEAK}?key=SECRET`), `netlog: 1 unexpected, 0 missing; unexpected sender: ${sender}`],
    ['other path on a planned host', (leaks) => leaks.netlog.push(`${PAGE_LEAK}/SECRET`), `netlog: 1 unexpected, 0 missing; unexpected sender: ${sender}`],
    ['address that imitates a description', (leaks) => leaks.netlog.push(`${secret}; sources: #1 SECRET`), `netlog: 1 unexpected, 0 missing; unexpected sender: ${sender}`],
    ['request from the page', (leaks) => leaks.page.push(secret), 'page: 1 unexpected, 0 missing'],
    ['request from the worker', (leaks) => leaks.worker.push(secret), 'worker: 1 unexpected, 0 missing'],
    ['planned address asked twice', (leaks) => leaks.page.push(UNSAFE_PORT_LEAK), 'page: 1 unexpected, 0 missing'],
    ['port 1 on the proxy', (leaks) => leaks.proxy.push('CONNECT 127.0.0.1:1'), 'proxy: 1 unexpected, 0 missing'],
    ['other proxy target', (leaks) => leaks.proxy.push('CONNECT SECRET.example:443'), 'proxy: 1 unexpected, 0 missing'],
    ['unreadable proxy target', (leaks) => leaks.proxy.push('CONNECT ://SECRET'), 'proxy: 1 unexpected, 0 missing'],
    ['third sender', (leaks) => leaks.senders.push(sender), `port 1 senders: ${PLANNED_SENDERS.map((item) => `${item} annotation=unknown`).join(', ')}, ${sender}`],
    ['updater as sender', (leaks) => { leaks.senders.pop(); leaks.senders.push(`${PLANNED_SENDERS[1]} annotation=update-client`) }, `port 1 senders: ${PLANNED_SENDERS[0]} annotation=unknown, ${PLANNED_SENDERS[1]} annotation=update-client`],
    ['unlisted sender', (leaks) => { leaks.senders[1] = 'initiator=SECRET' }, `port 1 senders: ${PLANNED_SENDERS[0]} annotation=unknown, unlisted`],
    ['missing planned request', (leaks) => leaks.worker.shift(), 'worker: 0 unexpected, 1 missing'],
    ['missing resource of the fixture', onPage('Failed to load resource: the server responded with a status of 404 (Not Found)', `${origin}/SECRET`), 'runtime messages: 1 unexpected'],
    ['planned code for another resource', (leaks) => { leaks.messages.find((entry) => entry.text.endsWith('ERR_FAILED')).resource = `${origin}/SECRET` }, 'runtime messages: 1 unexpected'],
    ['planned message twice', (leaks) => leaks.messages.push({ ...leaks.messages[0] }), 'runtime messages: 1 unexpected'],
    ['page error', (leaks) => leaks.messages.push({ text: 'pageerror(page): Failed to load resource SECRET', resource: '' }), 'runtime messages: 1 unexpected'],
    ['unrelated failure', (leaks) => leaks.others.push(new Error('browser close: SECRET', { cause: new Error('SECRET') })), 'other errors: 1 runtime, 1 unrelated']
  ]) {
    assert.throws(() => checkPlannedLeaks(report(change), origin), (error) => {
      assert.equal(error.message, `The planned leaks do not match. ${reason}`, label)
      assert.doesNotMatch(inspect(error, { depth: null, showHidden: true }), /SECRET|127\.0\.0\.1|example\.|https?:|wss?:|chrome-extension:/i, label)
      return true
    })
  }
  assert.throws(() => checkPlannedLeaks(new Error('launch failed: SECRET'), origin), (error) => !/SECRET/.test(inspect(error, { showHidden: true })) && /0 runtime, 1 unrelated/.test(error.message))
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
      launch: async ({ onContextCreated, onBeforeCleanup, extraArgs }) => {
        assert.ok(extraArgs.includes(`--component-updater=url-source=http://${FIXTURE_HOST}:1/component-update`))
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
