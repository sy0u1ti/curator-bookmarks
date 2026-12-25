import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import {
  createIsolatedRunId,
  launchIsolatedExtensionContext
} from '../testing/isolated-browser.mjs'
import {
  createServiceWorkerErrorMonitor,
  isAllowedRealRunUrl,
  parseNetLogOutboundRequests,
  startLocalOutboundBlockingProxy
} from '../../scripts/verify-real-run.mjs'
import {
  closeHttpServerStrict,
  finalizeBrowserTestRun,
  formatError,
  isExpectedClosingError,
  runOfflinePageCheck
} from './archive-bundle-browser-harness.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '../..')
const DIST_DIR = path.resolve(process.env.CURATOR_DIST_DIR || path.join(ROOT_DIR, 'dist'))
const LOCAL_ONLY_HOST_RESOLVER_RULES = 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'
const FIXTURE_FAVICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="6" fill="#2563eb"/></svg>'

const PAGE_A_MARKER = 'ALPHA_OFFLINE_BODY_MARKER_2026'
const PAGE_A_LIVE_DOM_MARKER = 'LIVE_DOM_ONLY_ALPHA_2026'
const PAGE_B_MARKER = 'BETA_OFFLINE_BODY_MARKER_2026'
const PAGE_B_LIVE_DOM_MARKER = 'LIVE_DOM_ONLY_BETA_2026'
const PAGE_C_MARKER = 'GAMMA_OFFLINE_BODY_MARKER_2026'
const PAGE_C_LIVE_DOM_MARKER = 'LIVE_DOM_ONLY_GAMMA_2026'
const BM_1_MARKER = 'BOOKMARK_SNAPSHOT_ONE_MARKER_2026'
const BM_2_MARKER = 'BOOKMARK_SNAPSHOT_TWO_RECOVERED_2026'

function buildFixturePageHtml({ title, heading, bodyMarker, paragraph }) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="description" content="${title} 摘要说明" />
  <link rel="icon" href="/favicon.ico" />
  <title>${title}</title>
</head>
<body>
  <main>
    <article>
      <h1>${heading}</h1>
      <p>${bodyMarker}</p>
      <p>${paragraph}</p>
    </article>
  </main>
</body>
</html>`
}

async function startMultiPageFixtureServer() {
  const servedPaths = new Set()
  const server = createServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
    servedPaths.add(pathname)
    if (pathname === '/favicon.ico') {
      res.writeHead(200, { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': 'no-store' })
      res.end(FIXTURE_FAVICON_SVG)
      return
    }
    if (pathname === '/page-a') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(buildFixturePageHtml({
        title: '架构设计指南 Alpha',
        heading: '离线可读架构章节',
        bodyMarker: PAGE_A_MARKER,
        paragraph: '这段正文用于验证多页 HTML 合集打包在断网模式下完整呈现。'
      }))
      return
    }
    if (pathname === '/page-b') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(buildFixturePageHtml({
        title: '安全实践笔记 Beta',
        heading: '重试恢复章节',
        bodyMarker: PAGE_B_MARKER,
        paragraph: '这段正文用于验证仅重试失败项后补齐完整正文而不重抓已成功页。'
      }))
      return
    }
    if (pathname === '/page-c') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(buildFixturePageHtml({
        title: '无关页面 Gamma',
        heading: '隐藏项验证',
        bodyMarker: PAGE_C_MARKER,
        paragraph: '用于验证默认不全选与筛选全选不误操作隐藏项。'
      }))
      return
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('Not found')
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })

  const address = server.address()
  if (!address || typeof address === 'string') {
    await closeHttpServerStrict(server)
    throw new Error('Failed to bind local multi-page fixture server')
  }

  return {
    port: address.port,
    pageAUrl: `http://127.0.0.1:${address.port}/page-a`,
    pageBUrl: `http://localhost:${address.port}/page-b`,
    pageCUrl: `http://127.0.0.1:${address.port}/page-c`,
    wasPageAServed: () => servedPaths.has('/page-a'),
    close: () => closeHttpServerStrict(server)
  }
}

async function injectLiveDomMarker(page, markerText) {
  await page.evaluate((marker) => {
    const article = document.querySelector('article') || document.body
    const p = document.createElement('p')
    p.setAttribute('data-live-dom-only', 'true')
    p.textContent = marker
    article.appendChild(p)
  }, markerText)
}

test('T09b browser e2e: default unselected, search filter, real-DOM executeScript, honest partial failure, offline HTML, retry failed only, and bookmark Markdown', { timeout: 120_000 }, async () => {
  assert.ok(
    existsSync(path.join(DIST_DIR, 'manifest.json')),
    `Built extension manifest not found at ${path.join(DIST_DIR, 'manifest.json')}`
  )

  const outboundRequests = []
  const runtimeErrors = []
  const allowedOfflineFileUrls = new Set()
  const pendingRouteHandlers = new Set()
  const cleanupErrors = []
  let primaryError = null
  let closing = false

  const recordOutboundRequest = (target) => {
    if (!target || outboundRequests.includes(target)) return
    outboundRequests.push(target)
  }
  const recordRuntimeError = (detail) => {
    if (!detail || runtimeErrors.includes(detail)) return
    runtimeErrors.push(detail)
  }

  const swMonitor = createServiceWorkerErrorMonitor(runtimeErrors)
  let outboundProxy = null
  let fixture = null
  let session = null
  const attachedPages = new WeakSet()

  const attachPageListeners = (page) => {
    if (attachedPages.has(page)) return
    attachedPages.add(page)
    page.on('pageerror', (error) => {
      recordRuntimeError(`pageerror (${page.url()}): ${error.message}`)
    })
    page.on('console', (message) => {
      if (message.type() === 'error') {
        recordRuntimeError(`console.error (${page.url()}): ${message.text()}`)
      }
    })
    page.on('websocket', (socket) => {
      const wsUrl = socket.url()
      if (!isAllowedRealRunUrl(wsUrl)) recordOutboundRequest(wsUrl)
    })
  }

  try {
    outboundProxy = await startLocalOutboundBlockingProxy({
      onBlocked: recordOutboundRequest,
      onError: recordRuntimeError
    })
    fixture = await startMultiPageFixtureServer()

    const isolatedChromiumLauncher = {
      launchPersistentContext: async (profileDir, options) => {
        const defaultProfileDir = path.join(profileDir, 'Default')
        await mkdir(defaultProfileDir, { recursive: true })
        await writeFile(
          path.join(defaultProfileDir, 'Preferences'),
          JSON.stringify({ safebrowsing: { enabled: false, enhanced: false } }),
          'utf8'
        )
        return chromium.launchPersistentContext(profileDir, options)
      }
    }

    session = await launchIsolatedExtensionContext({
      rootDir: ROOT_DIR,
      distDir: DIST_DIR,
      runId: createIsolatedRunId('t09b'),
      proxyServer: outboundProxy.url,
      hostResolverRules: LOCAL_ONLY_HOST_RESOLVER_RULES,
      enableNetLog: true,
      chromiumLauncher: isolatedChromiumLauncher,
      onBeforeCleanup: async ({ netLogPath, browser }) => {
        if (!netLogPath || !existsSync(netLogPath)) {
          recordRuntimeError(`Chromium netlog missing after browser close: ${netLogPath}`)
          return
        }
        const netlog = JSON.parse(await readFile(netLogPath, 'utf8'))
        const forbidden = parseNetLogOutboundRequests(netlog, {
          allowEgoLiteBuiltInUpdateProbe: browser.engine === 'ego-lite',
          expectedLocalUrl: fixture.wasPageAServed() ? fixture.pageAUrl : null
        })
        for (const url of forbidden) {
          if (allowedOfflineFileUrls.has(url)) continue
          recordOutboundRequest(url)
        }
      },
      onContextCreated: async (context) => {
        context.setDefaultTimeout(20_000)
        for (const page of context.pages()) attachPageListeners(page)
        context.on('page', attachPageListeners)
        for (const worker of context.serviceWorkers()) swMonitor.attachWorker(worker)
        context.on('serviceworker', (worker) => swMonitor.attachWorker(worker))
        await swMonitor.attachBrowserCdp(context, { isClosing: () => closing })

        await context.route('**/*', (route) => {
          const task = (async () => {
            const url = route.request().url()
            const allowed = isAllowedRealRunUrl(url) || allowedOfflineFileUrls.has(url)
            if (!allowed) {
              recordOutboundRequest(url)
              try {
                await route.abort('blockedbyclient')
              } catch (error) {
                if (!closing || !isExpectedClosingError(error)) {
                  recordRuntimeError(`route.abort failed (${url}): ${formatError(error)}`)
                }
              }
              return
            }
            try {
              await route.continue()
            } catch (error) {
              if (!closing || !isExpectedClosingError(error)) {
                recordRuntimeError(`route.continue failed (${url}): ${formatError(error)}`)
              }
            }
          })()
          pendingRouteHandlers.add(task)
          task.finally(() => pendingRouteHandlers.delete(task))
          return task
        })

        context.on('request', (request) => {
          const url = request.url()
          if (!isAllowedRealRunUrl(url) && !allowedOfflineFileUrls.has(url)) {
            recordOutboundRequest(url)
          }
        })
      }
    })

    const { context, extensionId, runDir } = session
    let [worker] = context.serviceWorkers()
    if (!worker) {
      worker = await context.waitForEvent('serviceworker', { timeout: 20_000 })
      swMonitor.attachWorker(worker)
    }

    const pageA = await context.newPage()
    await pageA.goto(fixture.pageAUrl, { waitUntil: 'domcontentloaded' })
    await injectLiveDomMarker(pageA, PAGE_A_LIVE_DOM_MARKER)

    const pageB = await context.newPage()
    await pageB.goto(fixture.pageBUrl, { waitUntil: 'domcontentloaded' })
    await injectLiveDomMarker(pageB, PAGE_B_LIVE_DOM_MARKER)

    const pageC = await context.newPage()
    await pageC.goto(fixture.pageCUrl, { waitUntil: 'domcontentloaded' })
    await injectLiveDomMarker(pageC, PAGE_C_LIVE_DOM_MARKER)

    const tabAId = 101
    const tabBId = 102
    const pageD = await context.newPage()
    await pageD.goto(fixture.pageAUrl + '?copy=delta', { waitUntil: 'domcontentloaded' })

    const tabCId = 103
    const tabDId = 104
    const realPagesByTabId = new Map([
      [tabAId, pageA],
      [tabBId, pageB],
      [tabCId, pageC],
      [tabDId, pageD]
    ])
    const fixtureTabsMeta = [
      { id: tabAId, title: '架构设计指南 Alpha', url: fixture.pageAUrl },
      { id: tabBId, title: '安全实践笔记 Beta', url: fixture.pageBUrl },
      { id: tabCId, title: '无关页面 Gamma', url: fixture.pageCUrl },
      { id: tabDId, title: '临时页面 Delta', url: fixture.pageAUrl + '?copy=delta' }
    ]

    const archivePage = await context.newPage()
    await archivePage.exposeFunction('__t09bGetRealTabUrl', async (tabId) => {
      const targetPage = realPagesByTabId.get(tabId)
      if (!targetPage || targetPage.isClosed()) return null
      return targetPage.url()
    })
    await archivePage.exposeFunction('__t09bExecuteInRealTab', async (tabId, funcSource, callArgs) => {
      const targetPage = realPagesByTabId.get(tabId)
      if (!targetPage || targetPage.isClosed()) {
        throw new Error(`No tab with id: ${tabId}`)
      }
      return targetPage.evaluate(
        ({ source, args }) => {
          const fn = (0, eval)(`(${source})`)
          return fn(...args)
        },
        { source: funcSource, args: Array.isArray(callArgs) ? callArgs : [] }
      )
    })

    await archivePage.addInitScript(({ tabsMeta, blockedIds, closedIds }) => {
      const metaById = new Map(tabsMeta.map((tab) => [tab.id, tab]))
      const state = {
        openTabIds: new Set(tabsMeta.map((tab) => tab.id).filter((id) => !closedIds.includes(id))),
        denyAll: false,
        indexReads: 0,
        blockedTabIds: new Set(blockedIds),
        executeScriptCalls: {},
        permissionRequests: [],
        pendingTabsQueryResolvers: [],
        holdTabsQuery: false
      }
      window.__t09bTest = {
        setBlockedTabIds: (ids) => {
          state.blockedTabIds = new Set(ids)
        },
        closeTab: (id) => {
          state.openTabIds.delete(id)
        },
        openTab: (id) => {
          state.openTabIds.add(id)
        },
        setDenyAll: (deny) => {
          state.denyAll = deny
        },
        removePermissionApi: () => {
          chrome.permissions.request = undefined
        },
        restorePermissionApi: () => {
          chrome.permissions.request = requestPermission
        },
        setHoldTabsQuery: (hold) => {
          state.holdTabsQuery = Boolean(hold)
        },
        releaseTabsQuery: () => {
          state.holdTabsQuery = false
          const queued = state.pendingTabsQueryResolvers.splice(0)
          for (const resolve of queued) resolve()
        },
        getStats: () => ({
          executeScriptCalls: { ...state.executeScriptCalls },
          permissionRequests: [...state.permissionRequests],
          indexReads: state.indexReads
        })
      }
      const getLocal = chrome.storage.local.get.bind(chrome.storage.local)
      chrome.storage.local.get = (keys, ...rest) => {
        if (JSON.stringify(keys ?? '').includes('curatorBookmarkTagIndex')) state.indexReads += 1
        return getLocal(keys, ...rest)
      }

      chrome.tabs.query = (_queryInfo, callback) => {
        const emit = () => {
          const list = tabsMeta
            .filter((tab) => state.openTabIds.has(tab.id))
            .map((tab) => ({ id: tab.id, title: tab.title, url: tab.url, active: false }))
          if (typeof callback === 'function') {
            callback(list)
          }
          return list
        }
        if (state.holdTabsQuery) {
          return new Promise((resolve) => {
            state.pendingTabsQueryResolvers.push(() => resolve(emit()))
          })
        }
        if (typeof callback === 'function') {
          queueMicrotask(emit)
          return undefined
        }
        return Promise.resolve(emit())
      }

      chrome.tabs.get = (tabId, callback) => {
        window.__t09bGetRealTabUrl(tabId).then((liveUrl) => {
          const meta = metaById.get(tabId)
          const tab = liveUrl && meta ? { id: tabId, title: meta.title, url: liveUrl } : undefined
          if (typeof callback === 'function') callback(tab)
        })
      }

      const requestPermission = (request, callback) => {
        state.permissionRequests.push({
          permissions: Array.isArray(request?.permissions) ? [...request.permissions] : [],
          origins: Array.isArray(request?.origins) ? [...request.origins] : []
        })
        const origins = Array.isArray(request?.origins) ? request.origins : []
        const blockedOrigins = new Set(
          Array.from(state.blockedTabIds)
            .map((id) => metaById.get(id)?.url)
            .filter(Boolean)
            .map((rawUrl) => {
              const parsed = new URL(rawUrl)
              return `${parsed.protocol}//${parsed.hostname}/*`
            })
        )
        const granted = !state.denyAll && (origins.length === 0 || origins.some((origin) => !blockedOrigins.has(origin)))
        if (typeof callback === 'function') {
          queueMicrotask(() => callback(granted))
          return undefined
        }
        return Promise.resolve(granted)
      }
      chrome.permissions.request = requestPermission

      chrome.scripting.executeScript = async ({ target, func, args }) => {
        const tabId = target?.tabId
        state.executeScriptCalls[tabId] = (state.executeScriptCalls[tabId] || 0) + 1
        if (typeof func !== 'function') {
          throw new Error('Production executeScript must pass a real extractor function')
        }
        if (!state.openTabIds.has(tabId)) {
          throw new Error(`No tab with id: ${tabId}`)
        }
        const meta = metaById.get(tabId)
        if (!meta) {
          throw new Error(`No tab with id: ${tabId}`)
        }
        if (state.blockedTabIds.has(tabId)) {
          throw new Error(`Cannot access contents of url "${meta.url}". Extension manifest must request permission to access this host.`)
        }
        const result = await window.__t09bExecuteInRealTab(tabId, func.toString(), Array.isArray(args) ? args : [])
        return [{ result }]
      }
    }, { tabsMeta: fixtureTabsMeta, blockedIds: [tabBId], closedIds: [tabDId] })

    let totalDownloadEvents = 0
    archivePage.on('download', () => {
      totalDownloadEvents += 1
    })

    await archivePage.goto(`chrome-extension://${extensionId}/src/archive/archive.html?mode=bundle`, {
      waitUntil: 'domcontentloaded'
    })

    const selectionSummary = archivePage.locator('[data-bundle-selection-summary="true"]')
    const exportBtn = archivePage.locator('#archive-bundle-export-btn')
    const searchInput = archivePage.locator('#archive-bundle-search')
    const toggleAllBtn = archivePage.locator('#archive-bundle-toggle-all')
    const listItems = archivePage.locator('ul[aria-label="合集章节"] > li')

    // Scenario 1: default unselected on open-tabs load
    await listItems.first().waitFor({ state: 'visible' })
    assert.equal(await listItems.count(), 3)
    assert.ok(
      await archivePage.getByText('默认不自动全选，请按需勾选要打包的页面，或先搜索筛选后再批量勾选。').isVisible()
    )
    assert.equal((await selectionSummary.textContent())?.trim(), '尚未勾选页面（共 3 项可选）')
    assert.equal(await exportBtn.isDisabled(), true)
    const checkboxA = archivePage.getByRole('checkbox', { name: '选择 架构设计指南 Alpha' })
    const checkboxB = archivePage.getByRole('checkbox', { name: '选择 安全实践笔记 Beta' })
    const checkboxC = archivePage.getByRole('checkbox', { name: '选择 无关页面 Gamma' })
    assert.equal(await checkboxA.isChecked(), false)
    assert.equal(await checkboxB.isChecked(), false)
    assert.equal(await checkboxC.isChecked(), false)

    // Scenario 2: search filter, empty state, visible-only toggle-all, preserve selections
    assert.equal(await searchInput.getAttribute('placeholder'), '搜索页面标题、网址或文件夹…')
    assert.equal(await searchInput.getAttribute('aria-label'), '筛选待打包页面')
    await checkboxA.click()
    assert.equal((await selectionSummary.textContent())?.trim(), '已勾选 1 / 3 项')

    await searchInput.fill('beta')
    assert.equal(await listItems.count(), 1)
    assert.equal((await selectionSummary.textContent())?.trim(), '已勾选 1 / 3 项')
    await toggleAllBtn.click()
    assert.equal((await selectionSummary.textContent())?.trim(), '已勾选 2 / 3 项')

    await searchInput.fill('no-such-page-xyz')
    assert.ok(await archivePage.getByText('没有匹配的页面').isVisible())
    assert.ok(
      await archivePage.getByText('当前关键词「no-such-page-xyz」未匹配到任何可打包页面，请调整搜索词或清空筛选。').isVisible()
    )
    await archivePage.locator('#archive-bundle-search-clear').click()
    assert.equal(await listItems.count(), 3)
    assert.equal((await selectionSummary.textContent())?.trim(), '已勾选 2 / 3 项')
    assert.equal(await checkboxA.isChecked(), true)
    assert.equal(await checkboxB.isChecked(), true)
    assert.equal(await checkboxC.isChecked(), false)

    // Scenario 3: partial failure build -> real live DOM extraction on A, honest warning on B
    const partialDownloadPromise = archivePage.waitForEvent('download')
    await exportBtn.click()
    const partialDownload = await partialDownloadPromise
    assert.match(partialDownload.suggestedFilename(), /\.html$/i)
    const partialHtmlPath = path.join(runDir, 'partial-bundle.html')
    await partialDownload.saveAs(partialHtmlPath)
    const partialFileUrl = pathToFileURL(partialHtmlPath).href
    allowedOfflineFileUrls.add(partialFileUrl)

    const resultBanner = archivePage.locator('[data-bundle-result-banner="true"]')
    await resultBanner.waitFor({ state: 'visible' })
    assert.equal(await resultBanner.getAttribute('data-bundle-outcome'), 'partial-warning')
    assert.equal(await resultBanner.getAttribute('data-bundle-tone'), 'warning')
    assert.equal(await resultBanner.getAttribute('role'), 'alert')
    const partialBannerText = (await resultBanner.textContent()) || ''
    assert.ok(partialBannerText.includes('合集已生成，但有 1 篇未提取到正文'))
    assert.ok(partialBannerText.includes('其中 1 篇包含完整正文，1 篇仅保留链接，未提取正文'))
    assert.doesNotMatch(partialBannerText, /Cannot access|Error:/i)

    const itemARow = archivePage.locator(`[data-bundle-item-id="tab-${tabAId}"]`)
    const itemBRow = archivePage.locator(`[data-bundle-item-id="tab-${tabBId}"]`)
    assert.equal(await itemARow.getAttribute('data-extraction-status'), 'full-text')
    assert.equal(await itemBRow.getAttribute('data-extraction-status'), 'link-only')
    const itemBText = (await itemBRow.textContent()) || ''
    assert.ok(itemBText.includes('仅保留链接，未提取正文'))
    assert.ok(itemBText.includes('未能提取正文（未授予站点访问权限），已保留标题与原链接。'))
    assert.doesNotMatch(itemBText, /Cannot access|Extension manifest/i)

    const retryBtn = archivePage.locator('#archive-bundle-retry-failed-btn')
    await retryBtn.waitFor({ state: 'visible' })
    assert.equal(await retryBtn.getAttribute('aria-label'), '仅重新提取 1 篇未获取正文的页面并重新打包')
    assert.ok(((await retryBtn.textContent()) || '').includes('仅重试失败项（1）'))

    await runOfflinePageCheck({
      context,
      onCleanupError: (err) => cleanupErrors.push(err),
      run: async (offlinePartialPage) => {
        await offlinePartialPage.goto(partialFileUrl, { waitUntil: 'domcontentloaded' })
        const partialOfflineText = (await offlinePartialPage.locator('body').textContent()) || ''
        assert.ok(partialOfflineText.includes('架构设计指南 Alpha'))
        assert.ok(partialOfflineText.includes('安全实践笔记 Beta'))
        assert.ok(partialOfflineText.includes(PAGE_A_MARKER))
        assert.ok(partialOfflineText.includes(PAGE_A_LIVE_DOM_MARKER))
        assert.ok(partialOfflineText.includes('该条目暂无本地正文，可点击原链接查看'))
        assert.equal(partialOfflineText.includes(PAGE_B_MARKER), false)
        assert.equal(partialOfflineText.includes(PAGE_B_LIVE_DOM_MARKER), false)
      }
    })

    // Scenario 4a: retry with 0 recovery -> no duplicate download, cached A never re-extracted
    const downloadsBeforeZeroRetry = totalDownloadEvents
    await retryBtn.click()
    await archivePage.locator('[data-bundle-outcome="retry-none-recovered"]').waitFor({ state: 'visible' })
    assert.equal(await resultBanner.getAttribute('data-bundle-tone'), 'warning')
    const zeroRetryText = (await resultBanner.textContent()) || ''
    assert.ok(
      zeroRetryText.includes('重试结束：1 篇仍未能提取正文（可能因站点限制、需要登录或页面已关闭），已保留原有链接目录，未重复生成新文件。')
    )
    assert.equal(totalDownloadEvents, downloadsBeforeZeroRetry)
    const statsAfterZeroRetry = await archivePage.evaluate(() => window.__t09bTest.getStats())
    assert.equal(statsAfterZeroRetry.executeScriptCalls[tabAId], 1)
    assert.equal(statsAfterZeroRetry.executeScriptCalls[tabBId], 2)
    assert.deepEqual(statsAfterZeroRetry.permissionRequests.at(-1)?.origins, ['http://localhost/*'])

    // Scenario 4b: close pageA in browser, unlock pageB, retry -> merges cached A + live DOM B
    await pageA.close()
    await archivePage.evaluate((closedId) => {
      window.__t09bTest.closeTab(closedId)
      window.__t09bTest.setBlockedTabIds([])
    }, tabAId)
    const recoveredDownloadPromise = archivePage.waitForEvent('download')
    await retryBtn.click()
    const recoveredDownload = await recoveredDownloadPromise
    const recoveredHtmlPath = path.join(runDir, 'recovered-bundle.html')
    await recoveredDownload.saveAs(recoveredHtmlPath)
    const recoveredFileUrl = pathToFileURL(recoveredHtmlPath).href
    allowedOfflineFileUrls.add(recoveredFileUrl)

    await archivePage.locator('[data-bundle-outcome="retry-all-recovered"]').waitFor({ state: 'visible' })
    assert.equal(await resultBanner.getAttribute('data-bundle-tone'), 'success')
    const recoveredBannerText = (await resultBanner.textContent()) || ''
    assert.ok(recoveredBannerText.includes('重试完成：此前失败的 1 篇已全部提取到完整正文，已重新打包并向浏览器发起下载'))
    assert.equal(await itemBRow.getAttribute('data-extraction-status'), 'full-text')
    assert.equal(await retryBtn.count(), 0)

    const statsAfterFullRecovery = await archivePage.evaluate(() => window.__t09bTest.getStats())
    assert.equal(statsAfterFullRecovery.executeScriptCalls[tabAId], 1)
    assert.equal(statsAfterFullRecovery.executeScriptCalls[tabBId], 3)

    await runOfflinePageCheck({
      context,
      onCleanupError: (err) => cleanupErrors.push(err),
      run: async (offlineRecoveredPage) => {
        await offlineRecoveredPage.goto(recoveredFileUrl, { waitUntil: 'domcontentloaded' })
        const recoveredOfflineText = (await offlineRecoveredPage.locator('body').textContent()) || ''
        assert.ok(recoveredOfflineText.includes('架构设计指南 Alpha'))
        assert.ok(recoveredOfflineText.includes('安全实践笔记 Beta'))
        assert.ok(recoveredOfflineText.includes(PAGE_A_MARKER))
        assert.ok(recoveredOfflineText.includes(PAGE_A_LIVE_DOM_MARKER))
        assert.ok(recoveredOfflineText.includes(PAGE_B_MARKER))
        assert.ok(recoveredOfflineText.includes(PAGE_B_LIVE_DOM_MARKER))
        assert.ok(
          recoveredOfflineText.indexOf(PAGE_A_LIVE_DOM_MARKER) < recoveredOfflineText.indexOf(PAGE_B_LIVE_DOM_MARKER),
          'Recovered HTML bundle must preserve chapter order (Alpha before Beta)'
        )
      }
    })

    // Scenario 5: bookmark folder source + Markdown bundle + retry missing snapshot recovery
    const seededBookmarks = await archivePage.evaluate(async ({ urlA, urlB, markerOne }) => {
      const folder = await chrome.bookmarks.create({ title: 'T09b 离线研究' })
      const bm1 = await chrome.bookmarks.create({ parentId: folder.id, title: '书签快照已就绪', url: urlA })
      const bm2 = await chrome.bookmarks.create({ parentId: folder.id, title: '书签快照待补齐', url: urlB })
      const now = Date.now()
      await chrome.storage.local.set({
        curatorBookmarkContentSnapshotIndex: {
          version: 1,
          updatedAt: now + 5_000,
          records: {
            [bm1.id]: {
              bookmarkId: bm1.id,
              snapshotId: `snap-${bm1.id}`,
              url: urlA,
              title: '书签快照已就绪',
              summary: '第一篇摘要',
              fullText: markerOne,
              fullTextStorage: 'local',
              hasFullText: true,
              extractedAt: now,
              updatedAt: now
            }
          }
        }
      })
      return { folderId: folder.id, bm1Id: bm1.id, bm2Id: bm2.id }
    }, { urlA: fixture.pageAUrl, urlB: fixture.pageBUrl, markerOne: BM_1_MARKER })

    await archivePage.getByRole('button', { name: '书签文件夹' }).click()
    const folderTrigger = archivePage.getByRole('combobox', { name: '选择要打包的书签文件夹' })
    await folderTrigger.waitFor({ state: 'visible' })
    await folderTrigger.click()
    await archivePage.getByRole('option', { name: /T09b 离线研究/ }).click()

    assert.equal((await selectionSummary.textContent())?.trim(), '尚未勾选页面（共 2 项可选）')
    assert.equal(await exportBtn.isDisabled(), true)

    await archivePage.getByRole('button', { name: '合集 Markdown' }).click()
    await toggleAllBtn.click()
    assert.equal((await selectionSummary.textContent())?.trim(), '已勾选 2 / 2 项')

    const partialMdDownloadPromise = archivePage.waitForEvent('download')
    await exportBtn.click()
    const partialMdDownload = await partialMdDownloadPromise
    assert.match(partialMdDownload.suggestedFilename(), /\.md$/i)
    const partialMdPath = path.join(runDir, 'partial-bundle.md')
    await partialMdDownload.saveAs(partialMdPath)
    const partialMdText = await readFile(partialMdPath, 'utf8')
    assert.ok(partialMdText.includes('## 目录'))
    assert.ok(partialMdText.includes(BM_1_MARKER))
    assert.ok(partialMdText.includes(fixture.pageBUrl))

    await archivePage.locator('[data-bundle-outcome="partial-warning"]').waitFor({ state: 'visible' })
    assert.equal(await resultBanner.getAttribute('data-bundle-tone'), 'warning')
    const bm2Row = archivePage.locator(`[data-bundle-item-id="bm-${seededBookmarks.bm2Id}"]`)
    assert.equal(await bm2Row.getAttribute('data-extraction-status'), 'link-only')
    assert.ok(((await bm2Row.textContent()) || '').includes('未能提取正文（尚未生成本地全文快照），已保留标题与原链接。'))

    await archivePage.evaluate(async ({ bm1Id, bm2Id, urlA, urlB, markerOne, markerTwo }) => {
      const now = Date.now()
      await chrome.storage.local.set({
        curatorBookmarkContentSnapshotIndex: {
          version: 1,
          updatedAt: now + 20_000,
          records: {
            [bm1Id]: {
              bookmarkId: bm1Id,
              snapshotId: `snap-${bm1Id}`,
              url: urlA,
              title: '书签快照已就绪',
              summary: '第一篇摘要',
              fullText: markerOne,
              fullTextStorage: 'local',
              hasFullText: true,
              extractedAt: now,
              updatedAt: now
            },
            [bm2Id]: {
              bookmarkId: bm2Id,
              snapshotId: `snap-${bm2Id}`,
              url: urlB,
              title: '书签快照待补齐',
              summary: '第二篇摘要',
              fullText: markerTwo,
              fullTextStorage: 'local',
              hasFullText: true,
              extractedAt: now,
              updatedAt: now
            }
          }
        }
      })
    }, {
      bm1Id: seededBookmarks.bm1Id,
      bm2Id: seededBookmarks.bm2Id,
      urlA: fixture.pageAUrl,
      urlB: fixture.pageBUrl,
      markerOne: BM_1_MARKER,
      markerTwo: BM_2_MARKER
    })

    const recoveredMdDownloadPromise = archivePage.waitForEvent('download')
    await retryBtn.click()
    const recoveredMdDownload = await recoveredMdDownloadPromise
    const recoveredMdPath = path.join(runDir, 'recovered-bundle.md')
    await recoveredMdDownload.saveAs(recoveredMdPath)
    const recoveredMdText = await readFile(recoveredMdPath, 'utf8')
    assert.ok(recoveredMdText.includes(BM_1_MARKER))
    assert.ok(recoveredMdText.includes(BM_2_MARKER))
    await archivePage.locator('[data-bundle-outcome="retry-all-recovered"]').waitFor({ state: 'visible' })
    assert.equal(await resultBanner.getAttribute('data-bundle-tone'), 'success')

    // Scenario 6: mid-load format switch never sticks loading, source switch locks export, remove prunes retry
    await archivePage.evaluate(() => {
      window.__t09bTest.setHoldTabsQuery(true)
      window.__t09bTest.setBlockedTabIds([102])
    })
    await archivePage.getByRole('button', { name: '当前打开标签页' }).click()
    assert.equal(await exportBtn.isDisabled(), true)
    assert.equal(await listItems.count(), 0)
    await archivePage.getByRole('button', { name: '单文件 HTML' }).click()
    await archivePage.evaluate(() => window.__t09bTest.releaseTabsQuery())
    await listItems.first().waitFor({ state: 'visible' })
    assert.equal(await listItems.count(), 2)
    await archivePage.getByRole('checkbox', { name: '选择 安全实践笔记 Beta' }).click()
    const failedOnlyDownloadPromise = archivePage.waitForEvent('download')
    await exportBtn.click()
    await failedOnlyDownloadPromise
    await archivePage.locator('[data-bundle-outcome="all-link-only"]').waitFor({ state: 'visible' })
    assert.equal(await retryBtn.count(), 1)
    await archivePage.locator(`[data-bundle-item-id="tab-${tabBId}"] button[title="移除"]`).click()
    assert.equal(await retryBtn.count(), 0)
    assert.equal(await resultBanner.count(), 0)

    // Scenario 7: removing an exported success withdraws the old receipt but keeps the retry for what still failed
    const panel = archivePage.getByRole('region', { name: '多页带目录打包归档' })
    const refreshTabs = async (names) => {
      await archivePage.getByRole('button', { name: '刷新标签页列表' }).click()
      for (const name of names) await archivePage.getByRole('checkbox', { name: `选择 ${name}` }).waitFor()
      assert.equal(await listItems.count(), names.length)
      await toggleAllBtn.click()
    }
    const removeItem = (id) => archivePage.locator(`[data-bundle-item-id="tab-${id}"] button[title="移除"]`).click()
    const stats = () => archivePage.evaluate(() => window.__t09bTest.getStats())
    const exportBundle = async (button) => {
      const pending = archivePage.waitForEvent('download')
      await button.click()
      const download = await pending
      const filePath = path.join(runDir, `scenario-${totalDownloadEvents}.html`)
      await download.saveAs(filePath)
      return { name: download.suggestedFilename(), html: await readFile(filePath, 'utf8') }
    }
    await archivePage.evaluate((id) => window.__t09bTest.openTab(id), tabDId)
    await refreshTabs(['安全实践笔记 Beta', '无关页面 Gamma', '临时页面 Delta'])
    const mixed = await exportBundle(exportBtn)
    await archivePage.locator('[data-bundle-outcome="partial-warning"]').waitFor({ state: 'visible' })
    assert.ok((await resultBanner.innerText()).includes(mixed.name))
    await removeItem(tabDId)
    assert.equal(await resultBanner.count(), 0, 'the old receipt must go')
    const panelText = await panel.innerText()
    assert.ok(!panelText.includes(mixed.name) && !/\d\s*(?:B|KB|MB)\b/.test(panelText), 'no old file name or size may remain')
    await retryBtn.waitFor({ state: 'visible' })
    assert.equal(await retryBtn.getAttribute('aria-label'), '仅重新提取 1 篇未获取正文的页面并重新打包')
    assert.ok((await retryBtn.innerText()).includes('仅重试失败项（1）'))
    await pageC.close()
    await archivePage.evaluate((id) => {
      window.__t09bTest.closeTab(id)
      window.__t09bTest.setBlockedTabIds([])
    }, tabCId)
    const beforeRetry = (await stats()).executeScriptCalls
    const merged = await exportBundle(retryBtn)
    await archivePage.locator('[data-bundle-outcome="retry-all-recovered"]').waitFor({ state: 'visible' })
    assert.deepEqual((await stats()).executeScriptCalls, { ...beforeRetry, [tabBId]: beforeRetry[tabBId] + 1 }, 'only the failed page may be read again')
    assert.ok(merged.html.includes(PAGE_B_LIVE_DOM_MARKER) && merged.html.includes(PAGE_C_LIVE_DOM_MARKER))
    assert.ok(!merged.html.includes('临时页面 Delta'), 'a removed page must not return')

    // Scenario 8: a missing permission API stops both the build and the retry before any work
    const permissionError = archivePage.getByText('暂时无法申请站点访问权限，浏览器权限接口返回异常；请稍后重试，或检查扩展运行状态。', { exact: true })
    const expectBlocked = async (button, idleLabel) => {
      await archivePage.evaluate(() => window.__t09bTest.removePermissionApi())
      const [before, downloads] = [await stats(), totalDownloadEvents]
      await button.click()
      await permissionError.waitFor({ state: 'visible' })
      assert.equal(await button.isEnabled(), true, 'the busy state must end')
      assert.ok((await button.innerText()).includes(idleLabel))
      assert.deepEqual(await stats(), before, 'no preparation and no extraction may start')
      assert.equal(totalDownloadEvents, downloads)
      await archivePage.evaluate(() => window.__t09bTest.restorePermissionApi())
    }
    await archivePage.evaluate((id) => window.__t09bTest.setBlockedTabIds([id]), tabBId)
    await refreshTabs(['安全实践笔记 Beta', '临时页面 Delta'])
    await expectBlocked(exportBtn, '打包并下载合集')
    assert.equal(await resultBanner.count(), 0)

    // An ordinary refusal is not an API failure: the build goes on and marks the unreadable page
    await archivePage.evaluate(() => window.__t09bTest.setDenyAll(true))
    const beforeDenied = await stats()
    await exportBundle(exportBtn)
    await archivePage.locator('[data-bundle-outcome="partial-warning"]').waitFor({ state: 'visible' })
    assert.equal(await permissionError.count(), 0)
    assert.ok((await stats()).indexReads > beforeDenied.indexReads, 'the preparation probe must observe real work')
    await archivePage.evaluate(() => window.__t09bTest.setDenyAll(false))
    await expectBlocked(retryBtn, '仅重试失败项（1）')
    assert.equal(await itemBRow.getAttribute('data-extraction-status'), 'link-only')
    assert.equal(await resultBanner.count(), 1, 'the current receipt is still true')

    await removeItem(tabDId)
    await retryBtn.waitFor({ state: 'visible' })
    await removeItem(tabBId)
    assert.equal(await retryBtn.count(), 0, 'no failure left means no retry')

    // Scenario 9: switching back to bookmark-folder on tree-load failure clears stale folder catalog
    await archivePage.evaluate(() => {
      chrome.bookmarks.getTree = () => {
        throw new Error('BOOKMARK_TREE_IO_FAIL')
      }
    })
    await archivePage.getByRole('button', { name: '书签文件夹' }).click()
    await archivePage.getByText('读取书签文件夹失败。').waitFor({ state: 'visible' })
    assert.ok(((await folderTrigger.textContent()) || '').includes('暂无可用文件夹'))
    assert.equal(await listItems.count(), 0)
    assert.equal(await exportBtn.isDisabled(), true)

    await swMonitor.collect(context)
  } catch (error) {
    primaryError = error
  } finally {
    closing = true
    await finalizeBrowserTestRun({
      primaryError,
      outboundRequests,
      runtimeErrors,
      pendingRouteHandlers,
      swMonitor,
      session,
      fixture,
      outboundProxy,
      cleanupErrors
    })
  }
})
