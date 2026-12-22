import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createIsolatedRunId,
  launchIsolatedExtensionContext
} from '../src/testing/isolated-browser.mjs'
import { assertIsolatedBuildManifest } from './verify.mjs'

const ALLOWED_PROTOCOLS = new Set(['chrome-extension:', 'data:', 'blob:', 'about:'])
const ALLOWED_LOCAL_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:'])
const ALLOWED_LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost'])
const SW_ERROR_PREFIX = '__CURATOR_VERIFY_SW_ERROR__:'
const LOCAL_ONLY_HOST_RESOLVER_RULES = 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'
const EXPECTED_ABORT_SOCKET_CODES = new Set(['ECONNRESET', 'EPIPE', 'ERR_SOCKET_CLOSED'])
export const REAL_RUN_PREFIX = 'vr'
const FIXTURE_FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="6" fill="#2563eb"/></svg>'

function formatError(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Returns true only for local loopback and browser-internal URLs permitted during verify real-run.
 */
export function isAllowedRealRunUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl)
    if (ALLOWED_PROTOCOLS.has(parsed.protocol)) return true
    if (ALLOWED_LOCAL_PROTOCOLS.has(parsed.protocol) && ALLOWED_LOCAL_HOSTS.has(parsed.hostname)) {
      return true
    }
    return false
  } catch {
    return false
  }
}

function formatProxyHttpTarget(req) {
  const rawUrl = req.url ?? ''
  if (/^https?:\/\//i.test(rawUrl)) return rawUrl
  return `http://${req.headers.host ?? 'unknown'}${rawUrl}`
}

function attachSafeAbortSocketListener(socket) {
  socket.on('error', (error) => {
    if (error && typeof error === 'object' && EXPECTED_ABORT_SOCKET_CODES.has(error.code)) return
    throw error
  })
}

/**
 * Starts a loopback-only blocking audit proxy that records and rejects every non-bypassed request.
 */
export async function startLocalOutboundBlockingProxy({ onBlocked = null } = {}) {
  const sockets = new Set()
  const blockedRequests = []
  const record = (entry) => {
    blockedRequests.push(entry)
    if (onBlocked) onBlocked(entry)
  }

  const server = createServer((req, res) => {
    record(formatProxyHttpTarget(req))
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' })
    res.end('Blocked outbound request')
  })

  server.on('connect', (req, socket) => {
    attachSafeAbortSocketListener(socket)
    record(`CONNECT ${req.url ?? req.headers.host ?? 'unknown'}`)
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    socket.destroy()
  })

  server.on('upgrade', (req, socket) => {
    attachSafeAbortSocketListener(socket)
    record(`UPGRADE ${formatProxyHttpTarget(req)}`)
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    socket.destroy()
  })

  server.on('connection', (socket) => {
    attachSafeAbortSocketListener(socket)
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })

  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind local outbound blocking proxy on 127.0.0.1:0')
  }

  const close = async () => {
    for (const socket of sockets) socket.destroy()
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
  }

  return {
    server,
    port: address.port,
    url: `http://127.0.0.1:${address.port}`,
    blockedRequests,
    close
  }
}

function buildDefaultFixtureHtml({ title, marker }) {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    `<title>${title}</title>`,
    '<link rel="icon" href="/favicon.ico">',
    '</head>',
    '<body>',
    `<main><h1>${title}</h1><p data-verify-marker="${marker}">Curator verify real-run local fixture ${marker}</p></main>`,
    '</body>',
    '</html>'
  ].join('')
}

/**
 * Starts an ephemeral 127.0.0.1 HTTP server serving a unique local fixture page.
 */
export async function startLocalFixtureServer({ marker, title, fixtureHtml, onFixtureRequest } = {}) {
  const effectiveMarker = marker ?? randomUUID().replace(/-/g, '').slice(0, 8)
  const effectiveTitle = title ?? `Curator Verify ${effectiveMarker}`
  const pagePath = `/fixture/${effectiveMarker}`
  const html =
    typeof fixtureHtml === 'function'
      ? fixtureHtml({ marker: effectiveMarker, title: effectiveTitle, pagePath })
      : (fixtureHtml ?? buildDefaultFixtureHtml({ title: effectiveTitle, marker: effectiveMarker }))

  const sockets = new Set()
  const server = createServer((req, res) => {
    if (onFixtureRequest && onFixtureRequest(req, res, { marker: effectiveMarker, title: effectiveTitle, pagePath })) {
      return
    }
    const requestPath = (req.url ?? '/').split('?')[0]
    if (requestPath === '/favicon.ico' || requestPath === '/apple-touch-icon.png') {
      res.writeHead(200, { 'content-type': 'image/svg+xml; charset=utf-8' })
      res.end(FIXTURE_FAVICON_SVG)
      return
    }
    if (requestPath === pagePath) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(html)
      return
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('Not found')
  })

  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })

  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind local fixture HTTP server on 127.0.0.1:0')
  }

  const close = async () => {
    for (const socket of sockets) socket.destroy()
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
  }

  return {
    server,
    port: address.port,
    marker: effectiveMarker,
    title: effectiveTitle,
    url: `http://127.0.0.1:${address.port}${pagePath}`,
    close
  }
}

/**
 * Tracks all service worker error hooks, live console forwarding, and install/collection failures.
 */
export function createServiceWorkerErrorMonitor(runtimeErrors) {
  const attachedWorkers = new WeakSet()
  const workerSeenSeq = new WeakMap()
  const workerInstallFailed = new WeakSet()
  const pendingInstalls = new Set()

  const recordSequencedError = (worker, seq, detail) => {
    let seen = workerSeenSeq.get(worker)
    if (!seen) {
      seen = new Set()
      workerSeenSeq.set(worker, seen)
    }
    if (seen.has(seq)) return
    seen.add(seq)
    runtimeErrors.push(detail)
  }

  const attachWorker = (worker) => {
    if (attachedWorkers.has(worker)) return
    attachedWorkers.add(worker)
    workerSeenSeq.set(worker, new Set())

    worker.on('console', (message) => {
      if (message.type() !== 'error') return
      const text = message.text()
      if (text.startsWith(SW_ERROR_PREFIX)) {
        const rest = text.slice(SW_ERROR_PREFIX.length)
        const colonIndex = rest.indexOf(':')
        const seq = colonIndex > 0 ? Number(rest.slice(0, colonIndex)) : Number.NaN
        if (Number.isInteger(seq) && seq > 0) {
          recordSequencedError(worker, seq, rest.slice(colonIndex + 1))
          return
        }
        runtimeErrors.push(rest)
        return
      }
      runtimeErrors.push(`service-worker console.error: ${text}`)
    })

    const installPromise = Promise.resolve()
      .then(() =>
        worker.evaluate((prefix) => {
          if (globalThis.__curatorVerifySwErrorHookInstalled) return
          globalThis.__curatorVerifySwErrorHookInstalled = true
          globalThis.__curatorVerifySwErrorSeq = 0
          const errors = (globalThis.__curatorVerifySwErrors = [])
          const report = (detail) => {
            const seq = ++globalThis.__curatorVerifySwErrorSeq
            errors.push({ seq, detail })
            console.error(`${prefix}${seq}:${detail}`)
          }
          self.addEventListener('error', (event) => {
            report(`service-worker error: ${event.message || String(event.error || event)}`)
          })
          self.addEventListener('unhandledrejection', (event) => {
            const reason = event.reason
            report(
              `service-worker unhandledrejection: ${reason instanceof Error ? reason.message : String(reason)}`
            )
          })
        }, SW_ERROR_PREFIX)
      )
      .catch((error) => {
        workerInstallFailed.add(worker)
        runtimeErrors.push(
          `service-worker error-hook install failed (${worker.url()}): ${formatError(error)}`
        )
      })
      .finally(() => {
        pendingInstalls.delete(installPromise)
      })

    pendingInstalls.add(installPromise)
  }

  const waitForPendingInstalls = async () => {
    while (pendingInstalls.size > 0) {
      await Promise.all([...pendingInstalls])
    }
  }

  const collect = async (context) => {
    await waitForPendingInstalls()
    for (const worker of context.serviceWorkers()) {
      attachWorker(worker)
    }
    await waitForPendingInstalls()

    for (const worker of context.serviceWorkers()) {
      if (workerInstallFailed.has(worker)) continue
      try {
        const snapshot = await worker.evaluate(() => {
          const installed = Boolean(globalThis.__curatorVerifySwErrorHookInstalled)
          const list = Array.isArray(globalThis.__curatorVerifySwErrors)
            ? [...globalThis.__curatorVerifySwErrors]
            : []
          globalThis.__curatorVerifySwErrors = []
          return { installed, errors: list }
        })
        if (!snapshot?.installed) {
          runtimeErrors.push(
            `service-worker error-hook missing during collection (${worker.url()})`
          )
        }
        for (const item of snapshot?.errors ?? []) {
          if (item && typeof item === 'object' && Number.isInteger(item.seq)) {
            recordSequencedError(worker, item.seq, String(item.detail))
          } else {
            runtimeErrors.push(String(item))
          }
        }
      } catch (error) {
        runtimeErrors.push(
          `service-worker error collection failed (${worker.url()}): ${formatError(error)}`
        )
      }
    }
  }

  return { attachWorker, waitForPendingInstalls, collect }
}

async function findBookmarksByUrl(page, url) {
  return page.evaluate((targetUrl) => chrome.bookmarks.search({ url: targetUrl }), url)
}

/**
 * Executes the real 4-step extension flow in an isolated browser against dist/ and a local fixture.
 */
export async function runVerifyRealRun({
  rootDir = process.cwd(),
  distDir = path.join(rootDir, 'dist'),
  runId = createIsolatedRunId(REAL_RUN_PREFIX),
  env = process.env,
  platform = process.platform,
  headless,
  stepTimeoutMs = 15_000,
  fixtureHtml,
  onFixtureRequest,
  chromiumLauncher,
  log = console.log
} = {}) {
  const resolvedDistDir = path.resolve(distDir)
  const manifestPath = path.join(resolvedDistDir, 'manifest.json')
  if (!existsSync(manifestPath)) {
    throw new Error(`dist/manifest.json not found at "${manifestPath}". Run build before real-run.`)
  }
  if (path.basename(resolvedDistDir) === 'dist') {
    await assertIsolatedBuildManifest(path.dirname(resolvedDistDir))
  } else {
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    if (Object.hasOwn(manifest, 'key')) {
      throw new Error('dist/manifest.json must not contain "key" under isolated verify build')
    }
  }

  const outboundRequests = []
  const runtimeErrors = []
  const recordOutboundRequest = (target) => {
    if (!target || outboundRequests.includes(target)) return
    outboundRequests.push(target)
  }

  const outboundProxy = await startLocalOutboundBlockingProxy({
    onBlocked: recordOutboundRequest
  })
  let fixture = null
  try {
    fixture = await startLocalFixtureServer({ fixtureHtml, onFixtureRequest })
  } catch (error) {
    try {
      await outboundProxy.close()
    } catch (proxyCloseError) {
      throw new Error(
        `${formatError(error)} (outbound proxy cleanup also failed: ${formatError(proxyCloseError)})`,
        { cause: error }
      )
    }
    throw error
  }

  const swMonitor = createServiceWorkerErrorMonitor(runtimeErrors)
  let session = null
  let closing = false
  const attachedPages = new WeakSet()

  const attachPageListeners = (page) => {
    if (attachedPages.has(page)) return
    attachedPages.add(page)
    page.on('pageerror', (error) => {
      runtimeErrors.push(`pageerror (${page.url()}): ${error.message}`)
    })
    page.on('console', (message) => {
      if (message.type() === 'error') {
        runtimeErrors.push(`console.error (${page.url()}): ${message.text()}`)
      }
    })
    page.on('websocket', (socket) => {
      const wsUrl = socket.url()
      if (!isAllowedRealRunUrl(wsUrl)) {
        recordOutboundRequest(wsUrl)
      }
    })
  }

  let primaryError = null
  let resultSummary = null
  const cleanupErrors = []
  try {
    session = await launchIsolatedExtensionContext({
      rootDir,
      distDir: resolvedDistDir,
      runId,
      env,
      platform,
      headless,
      proxyServer: outboundProxy.url,
      hostResolverRules: LOCAL_ONLY_HOST_RESOLVER_RULES,
      chromiumLauncher,
      log,
      onContextCreated: async (context) => {
        context.setDefaultTimeout(stepTimeoutMs)
        for (const page of context.pages()) attachPageListeners(page)
        context.on('page', attachPageListeners)
        for (const worker of context.serviceWorkers()) swMonitor.attachWorker(worker)
        context.on('serviceworker', (worker) => swMonitor.attachWorker(worker))

        await context.route('**/*', async (route) => {
          const url = route.request().url()
          if (!isAllowedRealRunUrl(url)) {
            recordOutboundRequest(url)
            try {
              await route.abort('blockedbyclient')
            } catch (error) {
              if (!closing) throw error
            }
            return
          }
          try {
            await route.continue()
          } catch (error) {
            if (!closing) throw error
          }
        })

        context.on('request', (request) => {
          const url = request.url()
          if (!isAllowedRealRunUrl(url)) {
            recordOutboundRequest(url)
          }
        })
      }
    })

    const { context, serviceWorker, extensionId, extensionBaseUrl, browser } = session
    swMonitor.attachWorker(serviceWorker)
    await swMonitor.waitForPendingInstalls()

    log(
      `[verify-real-run] browser=${browser.engine} executable=${browser.executablePath ?? 'playwright-chromium'} runId=${runId}`
    )
    log(`[verify-real-run] fixture=${fixture.url} extensionId=${extensionId}`)

    // Step 1: Visit the local fixture page and save it through New Tab's real first-bookmark form.
    const fixturePage = await context.newPage()
    await fixturePage.goto(fixture.url, { waitUntil: 'domcontentloaded' })
    const loadedTitle = await fixturePage.title()
    assert.equal(loadedTitle, fixture.title, `Fixture title mismatch: got "${loadedTitle}"`)
    const bodyText = await fixturePage.locator('body').innerText()
    assert.ok(
      bodyText.includes(fixture.marker),
      `Fixture page body must include marker "${fixture.marker}"`
    )

    const newtabPage = await context.newPage()
    await newtabPage.goto(`${extensionBaseUrl}/src/newtab/newtab.html`, {
      waitUntil: 'domcontentloaded'
    })
    const urlInput = newtabPage.locator('#newtab-first-bookmark-url')
    await urlInput.waitFor({ state: 'visible' })
    await urlInput.fill(fixture.url)
    await newtabPage.getByLabel('书签标题（选填）').fill(loadedTitle)
    await newtabPage.getByRole('button', { name: '保存书签' }).click()
    await newtabPage.locator(`.bookmark-tile[href="${fixture.url}"]`).first().waitFor({ state: 'visible' })

    const savedBookmarks = await findBookmarksByUrl(newtabPage, fixture.url)
    assert.equal(savedBookmarks.length, 1, 'Saved fixture bookmark must exist in chrome.bookmarks')
    assert.equal(savedBookmarks[0].title, fixture.title)
    log('[verify-real-run] step 1/4: saved local fixture bookmark via extension UI')

    // Step 2: Open popup directly, search by unique marker, and confirm visible match.
    const popupPage = await context.newPage()
    await popupPage.goto(`${extensionBaseUrl}/src/popup/popup.html`, {
      waitUntil: 'domcontentloaded'
    })
    const searchInput = popupPage.locator('#search-input')
    await searchInput.waitFor({ state: 'visible' })
    await searchInput.fill(fixture.marker)
    const matchedRow = popupPage.getByRole('row').filter({ hasText: fixture.title })
    await matchedRow.waitFor({ state: 'visible' })
    log('[verify-real-run] step 2/4: matched saved bookmark in popup search')

    // Step 3: Delete bookmark to recycle bin from popup and confirm search no longer matches.
    await matchedRow.hover()
    await matchedRow.getByRole('button', { name: '操作菜单', exact: true }).click()
    const deleteMenuItem = popupPage.locator(
      '#popup-bookmark-context-menu [data-bookmark-context-action="delete"]'
    )
    await deleteMenuItem.waitFor({ state: 'visible' })
    await deleteMenuItem.click()
    await matchedRow.waitFor({ state: 'detached' })
    await popupPage.getByText('未找到相关书签', { exact: true }).waitFor({ state: 'visible' })

    const afterDeleteBookmarks = await findBookmarksByUrl(popupPage, fixture.url)
    assert.equal(afterDeleteBookmarks.length, 0, 'Deleted bookmark must be removed from chrome.bookmarks')
    log('[verify-real-run] step 3/4: deleted bookmark to recycle bin and confirmed search miss')

    // Step 4: Restore from options #recycle and confirm popup search matches again.
    const optionsPage = await context.newPage()
    await optionsPage.goto(`${extensionBaseUrl}/src/options/options.html#recycle`, {
      waitUntil: 'domcontentloaded'
    })
    const restoreButton = optionsPage.getByRole('button', {
      name: `恢复书签：${fixture.title}`,
      exact: true
    })
    await restoreButton.waitFor({ state: 'visible' })
    await restoreButton.click()
    await restoreButton.waitFor({ state: 'detached' })
    await optionsPage.getByText('回收站为空', { exact: true }).waitFor({ state: 'visible' })

    await popupPage.reload({ waitUntil: 'domcontentloaded' })
    await searchInput.waitFor({ state: 'visible' })
    await searchInput.fill(fixture.marker)
    await matchedRow.waitFor({ state: 'visible' })

    const restoredBookmarks = await findBookmarksByUrl(popupPage, fixture.url)
    assert.equal(restoredBookmarks.length, 1, 'Restored bookmark must exist again in chrome.bookmarks')
    assert.equal(restoredBookmarks[0].title, fixture.title)
    log('[verify-real-run] step 4/4: restored bookmark from options recycle bin and matched in popup')

    await swMonitor.collect(context)
    resultSummary = {
      ok: true,
      runId,
      runDir: session.runDir,
      extensionId,
      fixtureUrl: fixture.url,
      fixturePort: fixture.port,
      marker: fixture.marker,
      browser,
      outboundRequests,
      runtimeErrors
    }
  } catch (error) {
    primaryError = error
    if (session) {
      await swMonitor.collect(session.context)
    }
  } finally {
    closing = true
    if (session) {
      try {
        await session.close()
      } catch (error) {
        cleanupErrors.push(`browser cleanup: ${formatError(error)}`)
      }
    }
    try {
      await outboundProxy.close()
    } catch (error) {
      cleanupErrors.push(`outbound proxy cleanup: ${formatError(error)}`)
    }
    try {
      await fixture.close()
    } catch (error) {
      cleanupErrors.push(`fixture server cleanup: ${formatError(error)}`)
    }
  }

  // Evaluate full-lifecycle outbound requests and runtime errors only after browser and proxy close.
  const failureParts = []
  if (outboundRequests.length > 0) {
    failureParts.push(
      `Unexpected outbound network request(s) blocked (${outboundRequests.length}): ${outboundRequests.join(', ')}`
    )
  }
  if (runtimeErrors.length > 0) {
    failureParts.push(
      `Unexpected runtime/console/worker error(s) (${runtimeErrors.length}):\n${runtimeErrors.join('\n')}`
    )
  }
  if (primaryError) {
    failureParts.push(formatError(primaryError))
  }
  if (cleanupErrors.length > 0) {
    failureParts.push(`verify-real-run cleanup failed: ${cleanupErrors.join('; ')}`)
  }
  if (failureParts.length > 0) {
    throw new Error(failureParts.join('\n'), primaryError ? { cause: primaryError } : undefined)
  }

  log('[verify-real-run] passed (0 outbound requests, 0 console/page/worker errors)')
  return resultSummary
}

function isMainModule() {
  if (!process.argv[1]) return false
  const selfPath = fileURLToPath(import.meta.url)
  const entryPath = path.resolve(process.argv[1])
  if (!existsSync(entryPath)) return false
  return realpathSync.native(selfPath) === realpathSync.native(entryPath)
}

if (isMainModule()) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  runVerifyRealRun({ rootDir: repoRoot }).catch((error) => {
    console.error('[verify-real-run] failed:', formatError(error))
    process.exitCode = 1
  })
}
