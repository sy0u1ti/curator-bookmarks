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
const ALLOWED_HTTP_HOSTS = new Set(['127.0.0.1', 'localhost'])
export const REAL_RUN_PREFIX = 'vr'
const FIXTURE_FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="6" fill="#2563eb"/></svg>'

/**
 * Returns true only for local loopback and browser-internal URLs permitted during verify real-run.
 */
export function isAllowedRealRunUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl)
    if (ALLOWED_PROTOCOLS.has(parsed.protocol)) return true
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      ALLOWED_HTTP_HOSTS.has(parsed.hostname)
    ) {
      return true
    }
    return false
  } catch {
    return false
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
export async function startLocalFixtureServer({ marker, title, fixtureHtml } = {}) {
  const effectiveMarker = marker ?? randomUUID().replace(/-/g, '').slice(0, 8)
  const effectiveTitle = title ?? `Curator Verify ${effectiveMarker}`
  const pagePath = `/fixture/${effectiveMarker}`
  const html =
    typeof fixtureHtml === 'function'
      ? fixtureHtml({ marker: effectiveMarker, title: effectiveTitle, pagePath })
      : (fixtureHtml ?? buildDefaultFixtureHtml({ title: effectiveTitle, marker: effectiveMarker }))

  const sockets = new Set()
  const server = createServer((req, res) => {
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

async function instrumentServiceWorkerErrors(worker, attachedWorkers, runtimeErrors) {
  if (attachedWorkers.has(worker)) return
  attachedWorkers.add(worker)
  worker.on('console', (message) => {
    if (message.type() === 'error') {
      runtimeErrors.push(`service-worker console.error: ${message.text()}`)
    }
  })
  await worker.evaluate(() => {
    if (globalThis.__curatorVerifySwErrorHookInstalled) return
    globalThis.__curatorVerifySwErrorHookInstalled = true
    const errors = (globalThis.__curatorVerifySwErrors = [])
    self.addEventListener('error', (event) => {
      errors.push(`service-worker error: ${event.message || String(event.error || event)}`)
    })
    self.addEventListener('unhandledrejection', (event) => {
      const reason = event.reason
      errors.push(
        `service-worker unhandledrejection: ${reason instanceof Error ? reason.message : String(reason)}`
      )
    })
  })
}

async function collectServiceWorkerErrors(context, runtimeErrors) {
  for (const worker of context.serviceWorkers()) {
    try {
      const collected = await worker.evaluate(() => {
        const list = Array.isArray(globalThis.__curatorVerifySwErrors)
          ? [...globalThis.__curatorVerifySwErrors]
          : []
        globalThis.__curatorVerifySwErrors = []
        return list
      })
      runtimeErrors.push(...collected)
    } catch {
      // Worker may already have terminated while reporting an earlier step failure.
    }
  }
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

  const fixture = await startLocalFixtureServer({ fixtureHtml })
  let session = null
  let closing = false
  const outboundRequests = []
  const runtimeErrors = []
  const attachedWorkers = new WeakSet()

  const attachPageListeners = (page) => {
    page.on('pageerror', (error) => {
      runtimeErrors.push(`pageerror (${page.url()}): ${error.message}`)
    })
    page.on('console', (message) => {
      if (message.type() === 'error') {
        runtimeErrors.push(`console.error (${page.url()}): ${message.text()}`)
      }
    })
  }

  let primaryError = null
  try {
    session = await launchIsolatedExtensionContext({
      rootDir,
      distDir: resolvedDistDir,
      runId,
      env,
      platform,
      headless,
      log
    })

    const { context, serviceWorker, extensionId, extensionBaseUrl, browser } = session
    context.setDefaultTimeout(stepTimeoutMs)

    log(
      `[verify-real-run] browser=${browser.engine} executable=${browser.executablePath ?? 'playwright-chromium'} runId=${runId}`
    )
    log(`[verify-real-run] fixture=${fixture.url} extensionId=${extensionId}`)

    await context.route('**/*', async (route) => {
      const url = route.request().url()
      if (!isAllowedRealRunUrl(url)) {
        outboundRequests.push(url)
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
      if (!isAllowedRealRunUrl(url) && !outboundRequests.includes(url)) {
        outboundRequests.push(url)
      }
    })

    for (const page of context.pages()) attachPageListeners(page)
    context.on('page', attachPageListeners)

    await instrumentServiceWorkerErrors(serviceWorker, attachedWorkers, runtimeErrors)
    context.on('serviceworker', (worker) => {
      void instrumentServiceWorkerErrors(worker, attachedWorkers, runtimeErrors).catch(() => {})
    })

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

    await collectServiceWorkerErrors(context, runtimeErrors)

    if (outboundRequests.length > 0) {
      throw new Error(
        `Unexpected outbound network request(s) blocked (${outboundRequests.length}): ${outboundRequests.join(', ')}`
      )
    }
    if (runtimeErrors.length > 0) {
      throw new Error(
        `Unexpected runtime/console/worker error(s) (${runtimeErrors.length}):\n${runtimeErrors.join('\n')}`
      )
    }

    log('[verify-real-run] passed (0 outbound requests, 0 console/page/worker errors)')
    return {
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
    if (session) await collectServiceWorkerErrors(session.context, runtimeErrors)
    if (outboundRequests.length > 0 && !(error instanceof Error && error.message.includes('outbound network request'))) {
      primaryError = new Error(
        `Unexpected outbound network request(s) blocked (${outboundRequests.length}): ${outboundRequests.join(', ')} ` +
          `(also failed step: ${error instanceof Error ? error.message : String(error)})`
      )
    } else {
      primaryError = error
    }
    throw primaryError
  } finally {
    closing = true
    const cleanupErrors = []
    if (session) {
      try {
        await session.close()
      } catch (error) {
        cleanupErrors.push(`browser cleanup: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    try {
      await fixture.close()
    } catch (error) {
      cleanupErrors.push(`fixture server cleanup: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (cleanupErrors.length > 0) {
      const cleanupMessage = `verify-real-run cleanup failed: ${cleanupErrors.join('; ')}`
      if (!primaryError) {
        throw new Error(cleanupMessage)
      }
      log(`[verify-real-run] ${cleanupMessage}`)
    }
  }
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
    console.error('[verify-real-run] failed:', error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
