import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { chromium } from 'playwright'
import { launchIsolatedExtensionContext } from '../testing/isolated-browser.mjs'
import {
  createServiceWorkerErrorMonitor,
  isAllowedRealRunUrl,
  parseNetLogOutboundRequests,
  startLocalOutboundBlockingProxy
} from '../../scripts/verify-real-run.mjs'
import { withIsolatedTempDir } from '../options/availability-rerun-harness.mjs'
import { closeHttpServerStrict, formatError } from './archive-bundle-browser-harness.mjs'

export const FIXTURE_HOST = 'archive-fixture.example.test'
const CHANNELS = ['page', 'worker', 'proxy', 'netlog']
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAGElEQVR42mP8z8DwnwEJMDIy4sQMNIAfAQB6RQQJ0Q8X8wAAAABJRU5ErkJggg==', 'base64')
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><rect width="120" height="40" fill="#1d4ed8"/></svg>'
export const BODY_BACKGROUND = 'rgb(244, 247, 251)'
const CSS = `body { background: ${BODY_BACKGROUND}; } .hero-title { color: rgb(29, 78, 216); } .card { border-top: 6px solid rgb(37, 99, 235); }`
const ARTICLE = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>离线存档示例</title>
<link rel="icon" href="data:,"><link rel="stylesheet" href="/fixture.css"></head><body><main class="card"><article>
<h1 class="hero-title">离线存档示例</h1><p>静态正文，用于核对离线文件。</p>
<img id="svg" src="/diagram.svg" width="120" height="40" alt=""><img id="png" src="/badge.png" width="16" height="16" alt="">
</article></main><script>window.__fixtureScriptRan = true; const p = document.createElement('p'); p.id = 'dynamic'; p.textContent = '脚本加载后才出现的动态正文。'; document.querySelector('article').append(p)</script></body></html>`
const ROUTED = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>路由应用</title><link rel="icon" href="data:,"></head>
<body><main><article id="view"></article></main><script>
const render = () => { document.querySelector('#view').innerHTML = '<h1>路由应用</h1><p>当前路由的正文标记：' + (location.hash === '#/b' ? 'ROUTE_B_TEXT' : 'ROUTE_A_TEXT') + '。</p>' }
addEventListener('hashchange', render); render()</script></body></html>`

export async function startArchiveFixture() {
  const hits = []
  const slow = new Set()
  const files = {
    '/article': ['text/html; charset=utf-8', ARTICLE],
    '/app': ['text/html; charset=utf-8', ROUTED],
    '/worker-probe': ['text/plain; charset=utf-8', 'ok'],
    '/fixture.css': ['text/css; charset=utf-8', CSS],
    '/diagram.svg': ['image/svg+xml', SVG],
    '/badge.png': ['image/png', PNG]
  }
  const server = createServer((request, response) => {
    const pathname = new URL(request.url, `http://${FIXTURE_HOST}`).pathname.replace(/\/$/, '')
    // The browser repeats its account probe on its own schedule, even while every page is offline.
    if (pathname !== '/ListAccounts') hits.push(request.url)
    if (pathname === '/redirect-external') {
      response.writeHead(302, { location: 'https://redirect-leak.example.invalid/landing' }).end()
      return
    }
    if (pathname === '/slow') {
      response.writeHead(200, { 'content-type': 'application/octet-stream' })
      response.write('first part')
      slow.add(response)
      return
    }
    const file = files[pathname]
    response.writeHead(file ? 200 : 404, { 'content-type': file ? file[0] : 'text/plain' })
    response.end(file ? file[1] : 'Not found')
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const origin = `http://${FIXTURE_HOST}:${server.address().port}`
  const settleSlow = (end) => {
    if (!slow.size) throw new Error('No slow download is waiting')
    slow.forEach(end)
    slow.clear()
  }
  return {
    origin,
    hits,
    finishSlow: () => settleSlow((response) => response.end('last part')),
    breakSlow: () => settleSlow((response) => response.destroy()),
    probeUrl: `${origin}/worker-probe`,
    close: () => {
      server.closeAllConnections()
      return closeHttpServerStrict(server)
    }
  }
}

/** Grants the optional permissions in a disposable copy, because a headless run cannot answer Chrome's own prompt. */
async function preparePregrantedDist(distDir, targetDir) {
  await cp(distDir, targetDir, { recursive: true })
  const file = path.join(targetDir, 'manifest.json')
  const manifest = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(file, JSON.stringify({
    ...manifest,
    permissions: [...manifest.permissions, 'pageCapture', 'downloads'],
    optional_permissions: manifest.optional_permissions.filter((name) => name !== 'pageCapture'),
    host_permissions: [`http://${FIXTURE_HOST}/*`]
  }))
}

/** Only this run's own server and saved files are local; any other port or host on this computer is a leak like the open web. */
export function isAllowedArchiveUrl(rawUrl, { fixtureOrigin, allowedFileUrls }) {
  const { protocol, origin } = new URL(rawUrl)
  if (protocol === 'file:') return allowedFileUrls.has(rawUrl)
  if (/^(https?|wss?):$/.test(protocol)) return origin === fixtureOrigin
  return isAllowedRealRunUrl(rawUrl)
}

/** Annotation names checked against the Chromium source of exactly this version; component and extension updates share update_client. */
const ANNOTATION_VERSION = '156.0.8078.4'
const ANNOTATION_KINDS = new Map([
  ['update_client', 'update-client'],
  ...['blink_resource_loader', 'aim_eligibility_fetch', 'extension_manifest_fetcher', 'extension_crx_fetcher'].map((name) => [name, 'other'])
].map(([name, kind]) => [[...name].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) % 138003713, 0), kind]))

/** Chromium numbers sources with 32-bit integers and keeps the largest for "invalid"; without a usable number nothing may be linked. */
const hasSourceId = (event) => Number.isInteger(event.source?.id) && event.source.id >= 0 && event.source.id < 0xffffffff

/** Only the begin events of the request's own source count; anything missing, conflicting or unverified stays unknown. */
function classifyAnnotation({ constants, events }, start) {
  const aliveType = constants.logEventTypes.REQUEST_ALIVE
  if (!hasSourceId(start) || constants.clientInfo?.version !== ANNOTATION_VERSION || !Number.isInteger(aliveType)) return 'unknown'
  const values = new Set(events.filter((event) => event.type === aliveType && event.phase === 1 && event.source?.id === start.source.id)
    .map((event) => event.params?.traffic_annotation))
  return (values.size === 1 && ANNOTATION_KINDS.get([...values][0])) || 'unknown'
}

/** Says who started each listed request in fixed words only; an address, query, id or unexpected value never gets in. */
function describeNetLogSources({ constants, events }, urls) {
  const startType = constants.logEventTypes.URL_REQUEST_START_JOB
  const errorNames = new Map(Object.entries(constants.netError).map(([name, code]) => [code, name.match(/ERR_[A-Z0-9_]+$/)?.[0]]))
  const failures = new Map(events.filter((event) => hasSourceId(event) && Number.isInteger(event.params?.net_error) && event.params.net_error !== 0)
    .map((event) => [event.source.id, errorNames.get(event.params.net_error) ?? event.params.net_error]))
  const initiatorKind = (initiator) => {
    if (typeof initiator !== 'string') return 'unknown'
    if (initiator === 'not an origin') return 'none'
    if (initiator === 'null') return 'opaque'
    return /^https?:/.test(initiator) ? 'web' : initiator.startsWith('chrome-extension:') ? 'extension' : 'other'
  }
  return urls.map((url, index) => {
    const starts = events.filter((event) => event.type === startType && event.phase === 1 && event.params?.url === url)
    const sources = starts.map((start) => {
      const method = /^[A-Z]{1,10}$/.test(start.params.method) ? start.params.method : 'unknown'
      return `initiator=${initiatorKind(start.params.initiator)} method=${method} error=${failures.get(start.source?.id) ?? 'unknown'} annotation=${classifyAnnotation({ constants, events }, start)}`
    })
    return `#${index + 1} ${[...new Set(sources)].join(', ') || 'unknown'}`
  }).join('; ')
}

export async function readNetLogRequests(netLogPath, { browserEngine, expectedLocalUrl, isAllowed, report = () => {} }) {
  const netlog = JSON.parse(await readFile(netLogPath, 'utf8'))
  const forbidden = new Set(parseNetLogOutboundRequests(netlog, {
    allowEgoLiteBuiltInUpdateProbe: browserEngine === 'ego-lite', expectedLocalUrl
  }))
  const startType = netlog.constants.logEventTypes.URL_REQUEST_START_JOB
  const starts = netlog.events.filter((event) => event.type === startType && event.phase === 1)
  const started = new Set(starts.filter(hasSourceId).map((event) => event.source.id))
  for (const event of netlog.events) {
    const url = event.params?.url
    // The shared parser accepts every loopback address, so those are judged again against the exact fixture origin.
    if (hasSourceId(event) && started.has(event.source.id) && typeof url === 'string' && isAllowedRealRunUrl(url)) forbidden.add(url)
  }
  // The shared parser also skips requests without a source number; such a request still counts for its own address.
  for (const start of starts) if (!hasSourceId(start) && typeof start.params?.url === 'string') forbidden.add(start.params.url)
  const urls = [...forbidden].filter((url) => !isAllowed(url))
  if (urls.length) {
    let sources = 'unknown'
    try {
      sources = describeNetLogSources(netlog, urls)
    } catch {
      // The finding itself must survive a log whose details cannot be described.
    }
    report(sources)
  }
  return urls
}

/** Chromium only obeys the last feature list, so the shared launcher's list drops the AimEnabled entry of Playwright's own one. */
function keepAimDisabled(args) {
  const last = args.findLastIndex((arg) => arg.startsWith('--disable-features='))
  if (last === -1 || args[last].split(/[=,]/).includes('AimEnabled')) return args
  return args.with(last, `${args[last]},AimEnabled`)
}

/** Turns off the browser's own download reputation upload and AI mode check in the disposable profile, so any outbound request left is a real leak. */
export const chromiumLauncher = {
  launchPersistentContext: async (profileDir, options) => {
    await mkdir(path.join(profileDir, 'Default'), { recursive: true })
    await writeFile(path.join(profileDir, 'Default', 'Preferences'), JSON.stringify({ safebrowsing: { enabled: false, enhanced: false } }))
    return chromium.launchPersistentContext(profileDir, {
      ...options, args: keepAimDisabled(options.args), downloadsPath: path.join(path.dirname(profileDir), 'downloads')
    })
  }
}

/** Every channel is judged on its own, after the browser closed, whether or not the scenario or the launch succeeded. */
export async function runArchiveAudit({
  rootDir,
  distDir,
  run,
  startProxy = startLocalOutboundBlockingProxy,
  startFixture = startArchiveFixture,
  launch = launchIsolatedExtensionContext,
  readNetLog = readNetLogRequests,
  createSwMonitor = createServiceWorkerErrorMonitor
}) {
  const outbound = Object.fromEntries(CHANNELS.map((channel) => [channel, []]))
  let netLogSources = ''
  const observed = { page: new Set(), worker: new Set() }
  const allowedFileUrls = new Set()
  const runtimeErrors = []
  const failedResources = []
  const errors = []
  const swMonitor = createSwMonitor(runtimeErrors)
  let proxy, fixture, session
  let closing = false
  const attempt = async (label, task) => {
    try {
      await task()
    } catch (error) {
      errors.push(label ? new Error(`${label}: ${formatError(error)}`, { cause: error }) : error)
    }
  }
  const isAllowed = (url) => isAllowedArchiveUrl(url, { fixtureOrigin: fixture.origin, allowedFileUrls })
  const recordRequest = (request) => {
    const channel = request.serviceWorker() ? 'worker' : 'page'
    observed[channel].add(request.url())
    if (!isAllowed(request.url())) outbound[channel].push(request.url())
  }
  const watchPage = (page) => {
    page.on('pageerror', (error) => runtimeErrors.push(`pageerror(${page.url()}): ${error.message}`))
    page.on('console', (message) => {
      const offlineStyles = allowedFileUrls.has(page.url())
        && message.text() === 'Failed to load resource: net::ERR_INTERNET_DISCONNECTED'
        && message.location().url === `${fixture.origin}/fixture.css`
      if (message.type() !== 'error' || offlineStyles) return
      failedResources[runtimeErrors.push(`console.error(${page.url()}): ${message.text()}`) - 1] = message.location().url
    })
    page.on('websocket', (socket) => { if (!isAllowed(socket.url())) outbound.page.push(socket.url()) })
  }

  await attempt('', async () => {
    proxy = await startProxy({
      onBlocked: (entry) => outbound.proxy.push(entry),
      onError: (error) => runtimeErrors.push(`proxy: ${formatError(error)}`)
    })
    fixture = await startFixture()
    session = await launch({
      rootDir,
      distDir,
      runPrefix: 't09a',
      chromiumLauncher,
      enableNetLog: true,
      // The browser's own account probe goes to the fixture, so the audit needs no exception.
      extraArgs: [`--gaia-url=${fixture.origin}`],
      proxyServer: proxy.url,
      // <-loopback> sends every other local address to the blocking proxy instead of a real service on this computer.
      proxyBypassList: `<-loopback>;${new URL(fixture.origin).host};update.citrolabs.ai`,
      hostResolverRules: `MAP ${FIXTURE_HOST} 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`,
      onContextCreated: async (context) => {
        context.setDefaultTimeout(15_000)
        context.on('request', recordRequest)
        context.pages().forEach(watchPage)
        context.on('page', watchPage)
        context.serviceWorkers().forEach((worker) => swMonitor.attachWorker(worker))
        context.on('serviceworker', (worker) => swMonitor.attachWorker(worker))
        await swMonitor.attachBrowserCdp(context, { isClosing: () => closing })
      },
      onBeforeCleanup: ({ netLogPath, browser }) => attempt('NetLog audit', async () => {
        outbound.netlog.push(...await readNetLog(netLogPath, {
          browserEngine: browser?.engine,
          expectedLocalUrl: observed.worker.has(fixture.probeUrl) ? fixture.probeUrl : null,
          isAllowed,
          report: (sources) => { netLogSources = `; sources: ${sources}` }
        }))
      })
    })
    await run({ session, fixture, observed, allowedFileUrls })
  })
  if (session) await attempt('worker error collection', () => swMonitor.collect(session.context))
  closing = true
  if (session) await attempt('browser close', () => session.close())
  await attempt('worker monitor drain', () => swMonitor.waitForPendingInstalls())
  if (fixture) await attempt('fixture close', () => fixture.close())
  if (proxy) await attempt('proxy close', () => proxy.close())
  for (const channel of CHANNELS) {
    if (outbound[channel].length) {
      const sources = channel === 'netlog' ? netLogSources : ''
      errors.push(Object.assign(new Error(`Outbound requests on ${channel}: ${JSON.stringify(outbound[channel])}${sources}`), { channel, urls: outbound[channel] }))
    }
  }
  if (runtimeErrors.length) {
    // Hidden from printed errors: the separate entries let a test match each message with the resource it is about.
    const entries = runtimeErrors.map((text, index) => ({ text, resource: failedResources[index] ?? '' }))
    errors.push(Object.defineProperty(new Error(`Runtime errors: ${runtimeErrors.join('; ')}`), 'entries', { value: entries }))
  }
  if (errors.length === 1) throw errors[0]
  if (errors.length) throw new AggregateError(errors, errors.map(formatError).join(' | '))
}

export function runPregrantedArchiveAudit({ rootDir, distDir, run }) {
  return withIsolatedTempDir('t09a-dist', async (directory) => {
    const pregranted = path.join(directory, 'dist')
    await preparePregrantedDist(distDir, pregranted)
    await runArchiveAudit({ rootDir, distDir: pregranted, run: (audit) => run({ ...audit, directory }) })
  })
}

/** Reads bookmarks and the IndexedDB snapshot records themselves, not the page's summary of them. */
export function readLibrary(page) {
  return page.evaluate(async () => {
    const databases = await indexedDB.databases()
    let snapshots = []
    if (databases.some((database) => database.name === 'curatorData')) {
      const database = await new Promise((resolve, reject) => {
        const request = indexedDB.open('curatorData')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      try {
        if (database.objectStoreNames.contains('contentSnapshots')) {
          snapshots = await new Promise((resolve, reject) => {
            const request = database.transaction('contentSnapshots').objectStore('contentSnapshots').getAll()
            request.onsuccess = () => resolve(request.result)
            request.onerror = () => reject(request.error)
          })
        }
      } finally {
        database.close()
      }
    }
    const bookmarks = []
    const walk = (nodes) => nodes.forEach((node) => {
      if (node.url) bookmarks.push({ id: node.id, url: node.url })
      walk(node.children || [])
    })
    walk(await chrome.bookmarks.getTree())
    return { bookmarks, snapshots, local: await chrome.storage.local.get(null) }
  })
}
