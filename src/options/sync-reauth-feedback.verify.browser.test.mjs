import assert from 'node:assert/strict'
import { existsSync, realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { launchIsolatedExtensionContext } from '../testing/isolated-browser.mjs'
import {
  createServiceWorkerErrorMonitor,
  isAllowedRealRunUrl,
  parseNetLogOutboundRequests,
  startLocalOutboundBlockingProxy
} from '../../scripts/verify-real-run.mjs'

const STEP_TIMEOUT_MS = 20_000
const LOCAL_ONLY_HOST_RESOLVER_RULES = 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'
const ALLOWED_OAUTH_FIXTURE_ENDPOINTS = [
  { method: 'POST', origin: 'https://oauth2.googleapis.com', pathname: '/token', localPath: '/oauth/oauth2.googleapis.com/token' },
  { method: 'GET', origin: 'https://www.googleapis.com', pathname: '/drive/v3/about', localPath: '/oauth/www.googleapis.com/drive/v3/about' },
  { method: 'POST', origin: 'https://www.dropbox.com', pathname: '/oauth2/token', localPath: '/oauth/www.dropbox.com/oauth2/token' },
  { method: 'POST', origin: 'https://api.dropboxapi.com', pathname: '/2/users/get_current_account', localPath: '/oauth/api.dropboxapi.com/2/users/get_current_account' }
]
const CLOSING_DISCONNECT_PATTERNS = [
  /target page, context or browser has been closed/i,
  /target closed/i,
  /browser has been closed/i,
  /context or browser has been closed/i,
  /execution context was destroyed/i,
  /session closed/i
]

function isMainModule() {
  if (!process.argv[1]) return false
  const selfPath = fileURLToPath(import.meta.url)
  const entryPath = path.resolve(process.argv[1])
  if (!existsSync(entryPath)) return false
  return realpathSync.native(selfPath) === realpathSync.native(entryPath)
}

function toError(value) {
  return value instanceof Error ? value : new Error(String(value))
}

export function isExpectedClosingDisconnectError(error, isClosing) {
  if (!isClosing) return false
  const message = error instanceof Error ? error.message : String(error ?? '')
  return CLOSING_DISCONNECT_PATTERNS.some((pattern) => pattern.test(message))
}

export function installLocalOAuthWorkerHarness({ baseUrl, mode, endpoints = ALLOWED_OAUTH_FIXTURE_ENDPOINTS }) {
  globalThis.__curatorReauthOAuthMode = mode
  if (globalThis.__curatorReauthOAuthStubInstalled) return
  globalThis.__curatorReauthOAuthStubInstalled = true
  const originalFetch = globalThis.fetch.bind(globalThis)
  globalThis.fetch = (input, init) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const rawMethod = init?.method ?? (typeof input === 'object' && input && 'method' in input ? input.method : 'GET')
    const normalizedMethod = String(rawMethod || 'GET').toUpperCase()
    try {
      const parsed = new URL(rawUrl)
      if (parsed.protocol === 'https:' && parsed.port === '') {
        const matched = endpoints.find((endpoint) => (
          endpoint.method === normalizedMethod &&
          endpoint.origin === parsed.origin &&
          endpoint.pathname === parsed.pathname
        ))
        if (matched) {
          const rewritten = `${baseUrl}${matched.localPath}${parsed.search}`
          if (input instanceof Request) {
            return originalFetch(new Request(rewritten, input), init)
          }
          return originalFetch(rewritten, init)
        }
      }
    } catch {
      // Leave malformed URLs to the original fetch so they surface naturally.
    }
    return originalFetch(input, init)
  }
  const redirect = 'https://qaextensionfixture.chromiumapp.org/'
  chrome.identity = {
    getRedirectURL: () => redirect,
    launchWebAuthFlow: async ({ url }) => {
      const authUrl = new URL(url)
      if (globalThis.__curatorReauthOAuthMode === 'cancel') {
        throw new Error('The user did not approve access.')
      }
      return `${redirect}?code=fixture-auth-code&state=${authUrl.searchParams.get('state')}`
    }
  }
}

async function startLocalOAuthFixtureServer() {
  const state = {
    failToken: false,
    refreshToken: 'fresh-google-refresh',
    displayName: 'Renewed Google User',
    dropboxAccountId: 'dbid:personal',
    requests: []
  }

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url || '/', 'http://127.0.0.1')
    const corsHeaders = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type'
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders)
      res.end()
      return
    }
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      state.requests.push(`${req.method} ${parsed.pathname}`)
      if (['/oauth/oauth2.googleapis.com/token', '/oauth/www.dropbox.com/oauth2/token'].includes(parsed.pathname) && req.method === 'POST') {
        if (state.failToken) {
          res.writeHead(400, { ...corsHeaders, 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'invalid_grant' }))
          return
        }
        res.writeHead(200, { ...corsHeaders, 'content-type': 'application/json' })
        res.end(JSON.stringify({
          access_token: 'fixture-access-token',
          refresh_token: state.refreshToken
        }))
        return
      }
      if (parsed.pathname === '/oauth/www.googleapis.com/drive/v3/about' && req.method === 'GET') {
        res.writeHead(200, { ...corsHeaders, 'content-type': 'application/json' })
        res.end(JSON.stringify({ user: { displayName: state.displayName } }))
        return
      }
      if (parsed.pathname === '/oauth/api.dropboxapi.com/2/users/get_current_account' && req.method === 'POST') {
        res.writeHead(200, { ...corsHeaders, 'content-type': 'application/json' })
        res.end(JSON.stringify({ account_id: state.dropboxAccountId, name: { display_name: state.displayName } }))
        return
      }
      res.writeHead(404, { ...corsHeaders, 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'not_found' }))
    })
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
    await new Promise((resolve) => server.close(resolve))
    throw new Error('Failed to bind local OAuth fixture server.')
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    state,
    async close() {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    }
  }
}

async function readStoredAccounts(page) {
  return page.evaluate(async () => {
    const raw = (await chrome.storage.local.get('curatorSync:accounts'))['curatorSync:accounts']
    return raw ? JSON.parse(raw) : {}
  })
}

const sendSyncRequest = (page, message) => page.evaluate((value) => chrome.runtime.sendMessage(value), message)

async function waitForBadgeText(page, expectedText, label = 'badge') {
  try {
    await page.waitForFunction(
      async (expected) => {
        const text = await chrome.action.getBadgeText({})
        return text === expected
      },
      expectedText,
      { timeout: STEP_TIMEOUT_MS }
    )
  } catch (error) {
    const actual = await page.evaluate(() => chrome.action.getBadgeText({})).catch(() => '<unavailable>')
    throw new Error(`${label}: expected badge "${expectedText}", got "${actual}" (${error.message})`)
  }
}

async function waitForEditorStatus(dialog, expectedTone, expectedText, label = 'editor status') {
  const statusLocator = dialog.locator(`.curator-status-message[data-tone="${expectedTone}"]`)
  await statusLocator.waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS })
  try {
    await dialog.page().waitForFunction(
      ({ tone, expected }) => {
        const el = document.querySelector(`[role="dialog"][aria-labelledby="sync-editor-title"] .curator-status-message[data-tone="${tone}"]`)
        if (!el) return false
        const text = (el.textContent || '').trim()
        if (text !== expected) return false
        if (tone !== 'success') return true
        const probe = document.createElement('span')
        probe.style.color = 'var(--ds-success-text)'
        document.body.appendChild(probe)
        const expectedColor = getComputedStyle(probe).color
        probe.remove()
        return getComputedStyle(el).color === expectedColor
      },
      { tone: expectedTone, expected: expectedText },
      { timeout: STEP_TIMEOUT_MS }
    )
  } catch (error) {
    const actual = await dialog.page().evaluate(() => {
      const el = document.querySelector('[role="dialog"][aria-labelledby="sync-editor-title"] .curator-status-message')
      return el ? { tone: el.getAttribute('data-tone'), text: el.textContent, color: getComputedStyle(el).color } : null
    }).catch(() => null)
    throw new Error(`${label}: expected tone="${expectedTone}" text="${expectedText}", got ${JSON.stringify(actual)} (${error.message})`)
  }
  const colorCheck = await statusLocator.evaluate((el) => {
    const probe = document.createElement('span')
    probe.style.color = 'var(--ds-success-text)'
    document.body.appendChild(probe)
    const expectedSuccessColor = getComputedStyle(probe).color
    probe.remove()
    return {
      color: getComputedStyle(el).color,
      expectedSuccessColor
    }
  })
  if (expectedTone === 'success') {
    assert.equal(colorCheck.color, colorCheck.expectedSuccessColor, `${label}: success message must render in --ds-success-text green`)
  }
}

async function openSyncEditorForRow(optionsPage, row, title) {
  await row.getByRole('button', { name: `同步设置：${title}` }).click()
  const dialog = optionsPage.locator('[role="dialog"][aria-labelledby="sync-editor-title"]')
  await dialog.waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS })
  return dialog
}

async function waitForPopupHealthy(popupPage, profileId) {
  await popupPage.waitForFunction(
    () => {
      const toggle = document.querySelector('#popup-sync-toggle')
      return Boolean(toggle) && toggle.getAttribute('data-tone') === 'neutral'
    },
    undefined,
    { timeout: STEP_TIMEOUT_MS }
  )
  const popupToggle = popupPage.locator('#popup-sync-toggle')
  assert.equal(await popupToggle.isVisible(), true, 'Popup sync toggle button must stay visible')
  assert.equal(await popupToggle.getAttribute('data-tone'), 'neutral', 'Popup sync toggle must be neutral when healthy')

  const popupProfileRow = popupPage.locator(`#popup-sync-workspace li.popup-sync-profile[data-sync-profile="${profileId}"]`)
  await popupProfileRow.waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS })
  assert.equal(await popupProfileRow.isVisible(), true, 'Popup sync profile row must remain rendered')
  await popupProfileRow.locator('.popup-sync-error').waitFor({ state: 'detached', timeout: STEP_TIMEOUT_MS })
  assert.equal(await popupProfileRow.locator('.popup-sync-error').count(), 0, 'Popup sync profile error must be absent')
}

async function assertOptionsProfileHealthy(optionsRow) {
  await optionsRow.waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS })
  assert.equal(await optionsRow.isVisible(), true, 'Options sync profile row must remain visible')
  await optionsRow.locator('.curator-status-message[data-tone="error"]').waitFor({ state: 'detached', timeout: STEP_TIMEOUT_MS })
  assert.equal(await optionsRow.locator('.curator-status-message[data-tone="error"]').count(), 0, 'Options sync error notice must be absent')
}

export async function runSyncReauthFeedbackTest(options = {}) {
  const startProxy = options.startProxy ?? startLocalOutboundBlockingProxy
  const startOAuthServer = options.startOAuthServer ?? startLocalOAuthFixtureServer
  const createSwMonitor = options.createSwMonitor ?? createServiceWorkerErrorMonitor
  const launchContext = options.launchContext ?? launchIsolatedExtensionContext

  const outboundRequests = []
  const runtimeErrors = []
  const cleanupErrors = []
  let primaryError = null
  let outboundProxy = null
  let oauthServer = null
  let session = null
  let closing = false
  let oauthMode = 'success'
  const pendingHarnessInstalls = new Set()
  const pendingRouteHandlers = new Set()

  const recordOutboundRequest = (target) => {
    if (!target || outboundRequests.includes(target)) return
    outboundRequests.push(target)
  }
  const recordRuntimeError = (detail) => {
    if (!detail || runtimeErrors.includes(detail)) return
    runtimeErrors.push(detail)
  }

  const swMonitor = createSwMonitor(runtimeErrors)

  const installOAuthHarnessOnWorker = (worker, baseUrl) => {
    const promise = worker.evaluate(installLocalOAuthWorkerHarness, {
      baseUrl,
      mode: oauthMode,
      endpoints: ALLOWED_OAUTH_FIXTURE_ENDPOINTS
    }).catch((error) => {
      if (!isExpectedClosingDisconnectError(error, closing)) {
        recordRuntimeError(`oauth harness install (${worker.url()}): ${toError(error).message}`)
      }
    })
    pendingHarnessInstalls.add(promise)
    promise.finally(() => pendingHarnessInstalls.delete(promise))
    return promise
  }

  const trackRouteHandler = (promise) => {
    pendingRouteHandlers.add(promise)
    promise.finally(() => pendingRouteHandlers.delete(promise))
    return promise
  }

  const waitForPendingHarnessInstalls = async () => {
    while (pendingHarnessInstalls.size > 0) {
      await Promise.allSettled([...pendingHarnessInstalls])
    }
  }

  const waitForPendingRouteHandlers = async () => {
    while (pendingRouteHandlers.size > 0) {
      await Promise.allSettled([...pendingRouteHandlers])
    }
  }

  const syncOAuthMode = async (context, nextMode, baseUrl) => {
    oauthMode = nextMode
    const workers = context.serviceWorkers()
    await Promise.all(workers.map((worker) => installOAuthHarnessOnWorker(worker, baseUrl)))
    await waitForPendingHarnessInstalls()
  }

  try {
    outboundProxy = await startProxy({
      onBlocked: recordOutboundRequest,
      onError: recordRuntimeError
    })
    oauthServer = await startOAuthServer()

    session = await launchContext({
      runPrefix: 'sr',
      headless: true,
      proxyServer: outboundProxy.url,
      hostResolverRules: LOCAL_ONLY_HOST_RESOLVER_RULES,
      enableNetLog: true,
      onBeforeCleanup: async ({ netLogPath, browser }) => {
        if (!netLogPath) {
          recordRuntimeError('netlog audit: netLogPath missing')
          return
        }
        try {
          const raw = await readFile(netLogPath, 'utf8')
          const netlog = JSON.parse(raw)
          const forbidden = parseNetLogOutboundRequests(netlog, {
            allowEgoLiteBuiltInUpdateProbe: browser?.engine === 'ego-lite',
            expectedLocalUrl: oauthServer.state.requests.includes('POST /oauth/oauth2.googleapis.com/token')
              ? `${oauthServer.baseUrl}/oauth/oauth2.googleapis.com/token`
              : null
          })
          for (const url of forbidden) recordOutboundRequest(url)
        } catch (error) {
          recordRuntimeError(`netlog audit failed: ${toError(error).message}`)
        }
      },
      onContextCreated: async (context) => {
        context.setDefaultTimeout(STEP_TIMEOUT_MS)
        await context.addInitScript(() => {
          if (typeof chrome !== 'undefined' && chrome.permissions) {
            chrome.permissions.contains = async () => true
            chrome.permissions.request = async () => true
          }
        })
        const attachPage = (page) => {
          page.on('console', (msg) => {
            if (msg.type() === 'error') {
              recordRuntimeError(`console.error (${page.url()}): ${msg.text()}`)
            }
          })
          page.on('pageerror', (error) => {
            recordRuntimeError(`pageerror (${page.url()}): ${error.message}`)
          })
        }
        for (const page of context.pages()) attachPage(page)
        context.on('page', attachPage)
        for (const worker of context.serviceWorkers()) {
          swMonitor.attachWorker(worker)
          installOAuthHarnessOnWorker(worker, oauthServer.baseUrl)
        }
        context.on('serviceworker', (worker) => {
          swMonitor.attachWorker(worker)
          installOAuthHarnessOnWorker(worker, oauthServer.baseUrl)
        })
        await swMonitor.attachBrowserCdp(context, { isClosing: () => closing })
        await context.route('**/*', (route) => trackRouteHandler((async () => {
          const url = route.request().url()
          if (!isAllowedRealRunUrl(url)) {
            recordOutboundRequest(url)
            try {
              await route.abort('blockedbyclient')
            } catch (error) {
              if (!isExpectedClosingDisconnectError(error, closing)) {
                recordRuntimeError(`route.abort failed (${url}): ${toError(error).message}`)
              }
            }
            return
          }
          try {
            await route.continue()
          } catch (error) {
            if (!isExpectedClosingDisconnectError(error, closing)) {
              recordRuntimeError(`route.continue failed (${url}): ${toError(error).message}`)
            }
          }
        })()))
      }
    })

    swMonitor.attachWorker(session.serviceWorker)
    await swMonitor.waitForPendingInstalls()
    await syncOAuthMode(session.context, 'success', oauthServer.baseUrl)

    const optionsPage = await session.context.newPage()
    await optionsPage.goto(`${session.extensionBaseUrl}/src/options/options.html#backup`, { waitUntil: 'domcontentloaded' })
    await optionsPage.locator('#settings-sync').waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS })

    const seededFolder = await optionsPage.evaluate(async () => {
      const tree = await chrome.bookmarks.getTree()
      const root = tree[0]?.children?.[0]
      if (!root) throw new Error('Missing bookmarks root')
      const folder = await chrome.bookmarks.create({ parentId: root.id, title: 'Sync Reauth QA' })
      await chrome.storage.local.set({
        'curatorSync:oauthClients': {
          'google-drive': { clientId: 'fixture-google-client', clientSecret: 'fixture-google-secret' }
        },
        'curatorSync:accounts': JSON.stringify({
          'gd-reauth-1': {
            type: 'google-drive',
            label: '',
            localRoot: folder.id,
            bookmark_file: 'bookmarks.xbel',
            username: 'Stale User',
            refreshToken: 'stale-google-refresh',
            enabled: true,
            syncIntervalEnabled: true,
            syncInterval: 15,
            syncOnStartupEnabled: false,
            lastSync: Date.now() - 60_000,
            error: 'E031：登录凭据已失效，请重新登录 Google Drive。',
            errorCount: 2,
            isTransientError: false
          }
        })
      })
      return { id: folder.id, title: folder.title }
    })

    const optionsRow = optionsPage.locator('#settings-sync li.sync-profile-item').filter({ hasText: seededFolder.title })
    await optionsRow.waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS })
    await optionsRow.locator('.curator-status-message[data-tone="error"]').waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS })
    await waitForBadgeText(optionsPage, '!', 'initial error badge')

    const popupPage = await session.context.newPage()
    await popupPage.goto(`${session.extensionBaseUrl}/src/popup/popup.html`, { waitUntil: 'domcontentloaded' })
    const popupToggle = popupPage.locator('#popup-sync-toggle')
    await popupToggle.waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS })
    await popupPage.waitForFunction(
      () => document.querySelector('#popup-sync-toggle')?.getAttribute('data-tone') === 'error',
      undefined,
      { timeout: STEP_TIMEOUT_MS }
    )
    await popupToggle.click()
    const popupProfileRow = popupPage.locator('#popup-sync-workspace li.popup-sync-profile[data-sync-profile="gd-reauth-1"]')
    await popupProfileRow.waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS })
    await popupProfileRow.locator('.popup-sync-error').waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS })

    // A page behind another one only gets about one frame per second, which slows every click and transition.
    await optionsPage.bringToFront()

    // Scenario A1: User cancels OAuth -> red error shown, old credentials and stale error preserved.
    let dialog = await openSyncEditorForRow(optionsPage, optionsRow, seededFolder.title)
    await syncOAuthMode(session.context, 'cancel', oauthServer.baseUrl)
    await dialog.getByRole('button', { name: '重新登录' }).click()
    await waitForEditorStatus(dialog, 'error', '已取消 Google 登录。', 'scenario A1 cancel')
    let accounts = await readStoredAccounts(optionsPage)
    assert.equal(accounts['gd-reauth-1'].refreshToken, 'stale-google-refresh')
    assert.equal(accounts['gd-reauth-1'].error, 'E031：登录凭据已失效，请重新登录 Google Drive。')
    assert.equal(accounts['gd-reauth-1'].errorCount, 2)
    await waitForBadgeText(optionsPage, '!', 'scenario A1 badge still !')
    assert.equal(await optionsRow.locator('.curator-status-message[data-tone="error"]').count(), 1)
    assert.equal(await popupToggle.getAttribute('data-tone'), 'error')
    assert.equal(await popupProfileRow.locator('.popup-sync-error').count(), 1)

    // Scenario A2: OAuth token exchange fails -> red error shown, old credentials and stale error preserved.
    await syncOAuthMode(session.context, 'success', oauthServer.baseUrl)
    oauthServer.state.failToken = true
    await dialog.getByRole('button', { name: '重新登录' }).click()
    await waitForEditorStatus(dialog, 'error', '无法取得 Google 账号授权，请重新登录。', 'scenario A2 token fail')
    accounts = await readStoredAccounts(optionsPage)
    assert.equal(accounts['gd-reauth-1'].refreshToken, 'stale-google-refresh')
    assert.equal(accounts['gd-reauth-1'].error, 'E031：登录凭据已失效，请重新登录 Google Drive。')
    assert.equal(accounts['gd-reauth-1'].errorCount, 2)
    await waitForBadgeText(optionsPage, '!', 'scenario A2 badge still !')

    // Scenario A3: malformed answers with HTTP 200 -> red error shown, old credentials and stale error preserved.
    oauthServer.state.failToken = false
    for (const [answer, message] of [
      [{ refreshToken: '   ' }, '无法取得 Google 账号授权，请重新登录。'],
      [{ refreshToken: { value: 'token' } }, '无法取得 Google 账号授权，请重新登录。'],
      [{ refreshToken: 'unused-refresh', displayName: { text: 'name' } }, '账号信息读取失败，请重新连接。']
    ]) {
      const before = await readStoredAccounts(optionsPage)
      Object.assign(oauthServer.state, answer)
      await dialog.getByRole('button', { name: '重新登录' }).click()
      await waitForEditorStatus(dialog, 'error', message, `scenario A3 ${JSON.stringify(answer)}`)
      assert.deepEqual(await readStoredAccounts(optionsPage), before)
      await waitForBadgeText(optionsPage, '!', 'scenario A3 badge still !')
    }

    // Scenario B: Re-auth succeeds with username without clicking Save or triggering manual sync.
    oauthServer.state.failToken = false
    oauthServer.state.refreshToken = 'fresh-google-refresh'
    oauthServer.state.displayName = 'Renewed Google User'
    await dialog.getByRole('button', { name: '重新登录' }).click()
    await waitForEditorStatus(
      dialog,
      'success',
      '已重新登录 Renewed Google User，连接状态已更新，旧报错已清除。',
      'scenario B re-auth with username'
    )

    accounts = await readStoredAccounts(optionsPage)
    assert.equal(accounts['gd-reauth-1'].refreshToken, 'fresh-google-refresh')
    assert.equal(accounts['gd-reauth-1'].username, 'Renewed Google User')
    assert.equal(accounts['gd-reauth-1'].error, null)
    assert.equal(accounts['gd-reauth-1'].errorCount, 0)
    assert.equal(accounts['gd-reauth-1'].isTransientError, false)

    await assertOptionsProfileHealthy(optionsRow)
    await waitForPopupHealthy(popupPage, 'gd-reauth-1')
    await waitForBadgeText(optionsPage, '', 'scenario B badge clear')

    // Scenario B (empty username): Re-auth succeeds with empty displayName, then close via Cancel without saving.
    oauthServer.state.refreshToken = 'fresh-google-refresh-2'
    oauthServer.state.displayName = ''
    await dialog.getByRole('button', { name: '重新登录' }).click()
    await waitForEditorStatus(
      dialog,
      'success',
      '已重新登录，连接状态已更新，旧报错已清除。',
      'scenario B re-auth without username'
    )
    await dialog.getByRole('button', { name: '取消' }).click()
    await dialog.waitFor({ state: 'hidden', timeout: STEP_TIMEOUT_MS })

    accounts = await readStoredAccounts(optionsPage)
    assert.equal(accounts['gd-reauth-1'].refreshToken, 'fresh-google-refresh-2')
    assert.equal(accounts['gd-reauth-1'].username, '')
    assert.equal(accounts['gd-reauth-1'].error, null)
    assert.equal(accounts['gd-reauth-1'].errorCount, 0)
    assert.equal(accounts['gd-reauth-1'].isTransientError, false)
    await assertOptionsProfileHealthy(optionsRow)
    await waitForPopupHealthy(popupPage, 'gd-reauth-1')
    await waitForBadgeText(optionsPage, '', 'scenario B post-cancel badge')

    // Scenario C: New profile first login (with and without username), cancelled without clicking Add.
    await optionsPage.locator('#settings-sync').getByRole('button', { name: '添加同步' }).click()
    dialog = optionsPage.locator('[role="dialog"][aria-labelledby="sync-editor-title"]')
    await dialog.waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS })
    await dialog.getByRole('combobox', { name: '同步服务' }).click()
    await optionsPage.getByRole('option', { name: 'Google Drive' }).click()
    oauthServer.state.refreshToken = 'new-profile-refresh-1'
    oauthServer.state.displayName = 'Brand New User'
    await dialog.getByRole('button', { name: '使用 Google 登录' }).click()
    await waitForEditorStatus(
      dialog,
      'success',
      '已登录 Brand New User，可点击“添加”保存配置。',
      'scenario C new profile with username'
    )
    oauthServer.state.refreshToken = 'new-profile-refresh-2'
    oauthServer.state.displayName = ''
    await dialog.getByRole('button', { name: '重新登录' }).click()
    await waitForEditorStatus(
      dialog,
      'success',
      '登录成功，可点击“添加”保存配置。',
      'scenario C new profile without username'
    )
    await dialog.getByRole('button', { name: '取消' }).click()
    await dialog.waitFor({ state: 'hidden', timeout: STEP_TIMEOUT_MS })

    accounts = await readStoredAccounts(optionsPage)
    assert.deepEqual(Object.keys(accounts), ['gd-reauth-1'], 'cancelled new profile must not add or alter stored profiles')
    assert.equal(accounts['gd-reauth-1'].refreshToken, 'fresh-google-refresh-2')
    assert.equal(accounts['gd-reauth-1'].username, '')
    assert.equal(accounts['gd-reauth-1'].error, null)
    assert.equal(accounts['gd-reauth-1'].errorCount, 0)
    assert.equal(accounts['gd-reauth-1'].isTransientError, false)

    // Scenario D: Two-window re-auth then stale window label-only save must keep newer token and username.
    dialog = await openSyncEditorForRow(optionsPage, optionsRow, seededFolder.title)
    oauthServer.state.refreshToken = 'window-a-refresh'
    oauthServer.state.displayName = 'Window A User'
    await dialog.getByRole('button', { name: '重新登录' }).click()
    await waitForEditorStatus(
      dialog,
      'success',
      '已重新登录 Window A User，连接状态已更新，旧报错已清除。',
      'scenario D window A re-auth'
    )

    const optionsPageB = await session.context.newPage()
    await optionsPageB.goto(`${session.extensionBaseUrl}/src/options/options.html#backup`, { waitUntil: 'domcontentloaded' })
    const optionsRowB = optionsPageB.locator('#settings-sync li.sync-profile-item').filter({ hasText: seededFolder.title })
    await optionsRowB.waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS })
    const dialogB = await openSyncEditorForRow(optionsPageB, optionsRowB, seededFolder.title)
    oauthServer.state.refreshToken = 'window-b-refresh'
    oauthServer.state.displayName = 'Window B User'
    await dialogB.getByRole('button', { name: '重新登录' }).click()
    await waitForEditorStatus(
      dialogB,
      'success',
      '已重新登录 Window B User，连接状态已更新，旧报错已清除。',
      'scenario D window B re-auth'
    )
    await optionsPageB.close()
    await optionsPage.bringToFront()

    await dialog.getByRole('button', { name: '高级' }).click()
    await dialog.getByLabel('名称').fill('Window A Renamed')
    await dialog.getByRole('button', { name: '保存' }).click()
    await dialog.waitFor({ state: 'hidden', timeout: STEP_TIMEOUT_MS })

    accounts = await readStoredAccounts(optionsPage)
    assert.equal(accounts['gd-reauth-1'].label, 'Window A Renamed')
    assert.equal(accounts['gd-reauth-1'].refreshToken, 'window-b-refresh')
    assert.equal(accounts['gd-reauth-1'].username, 'Window B User')
    assert.equal(accounts['gd-reauth-1'].error, null)
    assert.equal(accounts['gd-reauth-1'].errorCount, 0)
    assert.equal(accounts['gd-reauth-1'].isTransientError, false)

    // Scenario E: another window changes the client between the login of a new profile and Add.
    await optionsPage.locator('#settings-sync').getByRole('button', { name: '添加同步' }).click()
    dialog = optionsPage.locator('[role="dialog"][aria-labelledby="sync-editor-title"]')
    await dialog.waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS })
    await dialog.getByRole('combobox', { name: '同步服务' }).click()
    await optionsPage.getByRole('option', { name: 'Google Drive' }).click()
    oauthServer.state.refreshToken = 'old-client-refresh'
    oauthServer.state.displayName = 'Old Client User'
    await dialog.getByRole('button', { name: '使用 Google 登录' }).click()
    await waitForEditorStatus(dialog, 'success', '已登录 Old Client User，可点击“添加”保存配置。', 'scenario E new login')
    oauthServer.state.refreshToken = 'new-client-refresh'
    oauthServer.state.displayName = 'New Client User'
    const replaced = await sendSyncRequest(optionsPage, {
      type: 'sync:authorize', adapter: 'google-drive', id: 'gd-reauth-1', client: { clientId: 'replacing-client', clientSecret: 'replacing-secret' }
    })
    assert.equal(replaced.ok, true)
    await dialog.getByRole('button', { name: '添加' }).click()
    await waitForEditorStatus(dialog, 'error', '授权响应校验失败，请重新连接。', 'scenario E stale login refused')
    accounts = await readStoredAccounts(optionsPage)
    assert.deepEqual(Object.keys(accounts), ['gd-reauth-1'], 'a login of the replaced client must not be stored')
    assert.equal(accounts['gd-reauth-1'].refreshToken, 'new-client-refresh')
    await dialog.getByRole('button', { name: '取消' }).click()
    await dialog.waitFor({ state: 'hidden', timeout: STEP_TIMEOUT_MS })

    // Scenario F: the same for Dropbox, malformed answers first.
    const dropboxFolder = await optionsPage.evaluate(async () => {
      const [root] = (await chrome.bookmarks.getTree())[0].children
      const folder = await chrome.bookmarks.create({ parentId: root.id, title: 'Dropbox Reauth QA' })
      const stored = await chrome.storage.local.get(['curatorSync:accounts', 'curatorSync:oauthClients'])
      await chrome.storage.local.set({
        'curatorSync:oauthClients': { ...stored['curatorSync:oauthClients'], dropbox: { clientId: 'fixture-dropbox-client' } },
        'curatorSync:accounts': JSON.stringify({
          ...JSON.parse(stored['curatorSync:accounts']),
          'db-reauth-1': {
            type: 'dropbox', label: '', localRoot: folder.id, bookmark_file: 'bookmarks.xbel', username: 'Stale User',
            refreshToken: 'stale-dropbox-refresh', dropboxAccountId: 'dbid:personal', enabled: true, syncIntervalEnabled: true,
            syncInterval: 15, syncOnStartupEnabled: false, lastSync: Date.now(),
            error: 'E031：登录凭据已失效，请重新登录 Dropbox。', errorCount: 2, isTransientError: false
          }
        })
      })
      return folder.title
    })
    const dropboxRow = optionsPage.locator('#settings-sync li.sync-profile-item').filter({ hasText: dropboxFolder })
    await dropboxRow.locator('.curator-status-message[data-tone="error"]').waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS })
    await waitForBadgeText(optionsPage, '!', 'scenario F initial badge')
    dialog = await openSyncEditorForRow(optionsPage, dropboxRow, dropboxFolder)
    for (const [answer, message] of [
      [{ refreshToken: ['token'] }, '无法取得 Dropbox 账号授权，请重新登录。'],
      [{ refreshToken: 'unused-refresh', displayName: 7 }, '账号信息读取失败，请重新连接。'],
      [{ displayName: 'Other', dropboxAccountId: 'dbid:work' }, 'Dropbox 账号不一致，请选择原来的工作区。要同步其他工作区，请新建同步配置。']
    ]) {
      const before = await readStoredAccounts(optionsPage)
      Object.assign(oauthServer.state, answer)
      await dialog.getByRole('button', { name: '重新登录' }).click()
      await waitForEditorStatus(dialog, 'error', message, `scenario F ${JSON.stringify(answer)}`)
      assert.deepEqual(await readStoredAccounts(optionsPage), before)
      await waitForBadgeText(optionsPage, '!', 'scenario F badge still !')
    }
    Object.assign(oauthServer.state, { refreshToken: 'fresh-dropbox-refresh', displayName: 'Renewed Dropbox User', dropboxAccountId: 'dbid:personal' })
    await dialog.getByRole('button', { name: '重新登录' }).click()
    await waitForEditorStatus(dialog, 'success', '已重新登录 Renewed Dropbox User，连接状态已更新，旧报错已清除。', 'scenario F re-auth')
    const { refreshToken, username, dropboxAccountId, error: dropboxError, errorCount } = (await readStoredAccounts(optionsPage))['db-reauth-1']
    assert.deepEqual(
      [refreshToken, username, dropboxAccountId, dropboxError, errorCount],
      ['fresh-dropbox-refresh', 'Renewed Dropbox User', 'dbid:personal', null, 0]
    )
    await assertOptionsProfileHealthy(dropboxRow)
    await waitForPopupHealthy(popupPage, 'db-reauth-1')
    await waitForBadgeText(optionsPage, '', 'scenario F badge clear')

    await swMonitor.collect(session.context)
    assert.ok(
      oauthServer.state.requests.includes('POST /oauth/oauth2.googleapis.com/token'),
      'expected local OAuth fixture token exchange to be called'
    )
    assert.ok(
      oauthServer.state.requests.includes('GET /oauth/www.googleapis.com/drive/v3/about'),
      'expected local OAuth fixture user lookup to be called'
    )
  } catch (error) {
    primaryError = toError(error)
    if (session) {
      try {
        await swMonitor.collect(session.context)
      } catch (collectError) {
        cleanupErrors.push(new Error(`service worker collect failed: ${toError(collectError).message}`))
      }
    }
  } finally {
    closing = true
    if (session) {
      try {
        await session.close()
      } catch (error) {
        cleanupErrors.push(new Error(`session close failed: ${toError(error).message}`))
      }
    }
    if (oauthServer) {
      try {
        await oauthServer.close()
      } catch (error) {
        cleanupErrors.push(new Error(`oauth fixture server close failed: ${toError(error).message}`))
      }
    }
    if (outboundProxy) {
      try {
        await outboundProxy.close()
      } catch (error) {
        cleanupErrors.push(new Error(`outbound proxy close failed: ${toError(error).message}`))
      }
    }
    try {
      await swMonitor.waitForPendingInstalls()
    } catch (error) {
      cleanupErrors.push(new Error(`service worker monitor wait failed: ${toError(error).message}`))
    }
    try {
      while (pendingHarnessInstalls.size > 0 || pendingRouteHandlers.size > 0) {
        await waitForPendingHarnessInstalls()
        await waitForPendingRouteHandlers()
      }
    } catch (error) {
      cleanupErrors.push(new Error(`pending harness/route wait failed: ${toError(error).message}`))
    }
  }

  const failureErrors = []
  if (primaryError) failureErrors.push(primaryError)
  if (outboundRequests.length > 0) {
    failureErrors.push(new Error(`Unexpected outbound requests detected:\n${outboundRequests.map((item) => `  - ${item}`).join('\n')}`))
  }
  if (runtimeErrors.length > 0) {
    failureErrors.push(new Error(`Browser/extension errors detected:\n${runtimeErrors.map((item) => `  - ${item}`).join('\n')}`))
  }
  failureErrors.push(...cleanupErrors)

  if (failureErrors.length > 1) {
    throw new AggregateError(
      failureErrors,
      `Sync re-auth feedback browser test failed with ${failureErrors.length} errors:\n${failureErrors.map((err) => `  - ${err.message}`).join('\n')}`
    )
  }
  if (failureErrors.length === 1) {
    throw failureErrors[0]
  }

  return {
    outboundCount: outboundRequests.length,
    runtimeErrorCount: runtimeErrors.length,
    oauthRequestCount: oauthServer?.state?.requests?.length ?? 0
  }
}

if (isMainModule()) {
  runSyncReauthFeedbackTest()
    .then(() => {
      console.log('Sync re-auth feedback browser test passed (0 outbound requests, 0 console/page/worker errors).')
    })
    .catch((error) => {
      console.error(error)
      process.exitCode = 1
    })
}
