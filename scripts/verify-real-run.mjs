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
const CDP_CLOSED_ERROR_RE = /Target closed|No target with given id|Session closed|Connection closed|Target detached|Target destroyed/i
const EGO_LITE_ACTIVITY_REPORTER_HEADER_RE = /^X-Goog-Update-Updater:\s*activity_reporter-/i
const DEFAULT_CDP_COMMAND_TIMEOUT_MS = 10_000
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

function attachSafeAbortSocketListener(socket, onError) {
  socket.on('error', (error) => {
    if (error && typeof error === 'object' && EXPECTED_ABORT_SOCKET_CODES.has(error.code)) return
    if (onError) onError(`outbound proxy socket error: ${formatError(error)}`)
    socket.destroy()
  })
}

/**
 * Starts a loopback-only blocking audit proxy that records and rejects every non-bypassed request.
 */
export async function startLocalOutboundBlockingProxy({ onBlocked = null, onError = null } = {}) {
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
    attachSafeAbortSocketListener(socket, onError)
    record(`CONNECT ${req.url ?? req.headers.host ?? 'unknown'}`)
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    socket.destroy()
  })

  server.on('upgrade', (req, socket) => {
    attachSafeAbortSocketListener(socket, onError)
    record(`UPGRADE ${formatProxyHttpTarget(req)}`)
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    socket.destroy()
  })

  server.on('connection', (socket) => {
    attachSafeAbortSocketListener(socket, onError)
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
  let pageServed = false
  const server = createServer((req, res) => {
    const requestPath = (req.url ?? '/').split('?')[0]
    if (requestPath === pagePath) pageServed = true
    if (onFixtureRequest && onFixtureRequest(req, res, { marker: effectiveMarker, title: effectiveTitle, pagePath })) {
      return
    }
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
    wasPageServed: () => pageServed,
    close
  }
}

function withTimeout(promise, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

function isBenignEgoLiteBuiltInUpdateProbe(rawUrl, record) {
  try {
    const parsed = new URL(rawUrl)
    if (
      parsed.origin !== 'https://update.citrolabs.ai' ||
      parsed.pathname !== '/service/update2'
    ) {
      return false
    }
  } catch {
    return false
  }
  if (record.initiator !== 'not an origin' || record.method !== 'POST') return false
  return record.headers.some((header) => EGO_LITE_ACTIVITY_REPORTER_HEADER_RE.test(header))
}

/**
 * Validates and parses a Chromium --log-net-log JSON capture, returning disallowed outbound URLs.
 */
export function parseNetLogOutboundRequests(
  netlog,
  { allowEgoLiteBuiltInUpdateProbe = false, expectedLocalUrl = null } = {}
) {
  if (!netlog || typeof netlog !== 'object') {
    throw new Error('Invalid Chromium netlog: expected JSON object')
  }
  const urlRequestStartType = netlog.constants?.logEventTypes?.URL_REQUEST_START_JOB
  if (typeof urlRequestStartType !== 'number') {
    throw new Error('Invalid Chromium netlog: missing constants.logEventTypes.URL_REQUEST_START_JOB')
  }
  if (!Array.isArray(netlog.events)) {
    throw new Error('Invalid Chromium netlog: missing events array')
  }

  const bySource = new Map()
  for (const event of netlog.events) {
    const sourceId = event?.source?.id
    if (sourceId === undefined || sourceId === null) continue
    let record = bySource.get(sourceId)
    if (!record) {
      record = { urls: new Set(), initiator: null, method: null, headers: [], hasUrlRequestStart: false }
      bySource.set(sourceId, record)
    }
    if (event.type === urlRequestStartType && event.phase === 1) {
      record.hasUrlRequestStart = true
      if (typeof event.params?.initiator === 'string') record.initiator = event.params.initiator
      if (typeof event.params?.method === 'string') record.method = event.params.method
    }
    if (typeof event.params?.url === 'string') {
      record.urls.add(event.params.url)
    }
    if (Array.isArray(event.params?.request_headers?.headers)) {
      for (const header of event.params.request_headers.headers) {
        if (typeof header === 'string') record.headers.push(header)
      }
    }
  }

  const observedUrls = new Set()
  const forbidden = []
  for (const record of bySource.values()) {
    if (!record.hasUrlRequestStart) continue
    for (const url of record.urls) {
      observedUrls.add(url)
      if (isAllowedRealRunUrl(url)) continue
      if (allowEgoLiteBuiltInUpdateProbe && isBenignEgoLiteBuiltInUpdateProbe(url, record)) {
        continue
      }
      if (!forbidden.includes(url)) forbidden.push(url)
    }
  }
  if (expectedLocalUrl && !observedUrls.has(expectedLocalUrl)) {
    throw new Error(
      `Invalid Chromium netlog: expected local fixture request "${expectedLocalUrl}" was not observed`
    )
  }
  return forbidden
}

async function auditNetLogOutboundRequests({
  netLogPath,
  browserEngine,
  expectedLocalUrl,
  recordOutboundRequest,
  recordRuntimeError
}) {
  if (!netLogPath) {
    recordRuntimeError('Chromium netlog auditing was enabled without a netlog path')
    return
  }
  if (!existsSync(netLogPath)) {
    recordRuntimeError(`Chromium netlog missing after browser close: ${netLogPath}`)
    return
  }
  let netlog = null
  try {
    netlog = JSON.parse(await readFile(netLogPath, 'utf8'))
  } catch (error) {
    recordRuntimeError(`Failed to parse Chromium netlog (${netLogPath}): ${formatError(error)}`)
    return
  }
  let forbiddenUrls = []
  try {
    forbiddenUrls = parseNetLogOutboundRequests(netlog, {
      allowEgoLiteBuiltInUpdateProbe: browserEngine === 'ego-lite',
      expectedLocalUrl
    })
  } catch (error) {
    recordRuntimeError(`Invalid Chromium netlog (${netLogPath}): ${formatError(error)}`)
    return
  }
  for (const url of forbiddenUrls) {
    recordOutboundRequest(url)
  }
}

function formatCdpRemoteArg(arg) {
  if (!arg || typeof arg !== 'object') return String(arg ?? '')
  if (Object.hasOwn(arg, 'value') && arg.value !== undefined) return String(arg.value)
  if (typeof arg.description === 'string') return arg.description
  return String(arg.type ?? '')
}

/**
 * Tracks all service worker error hooks, CDP startup replay, live console forwarding, and failures.
 */
export function createServiceWorkerErrorMonitor(
  runtimeErrors,
  { cdpCommandTimeoutMs = DEFAULT_CDP_COMMAND_TIMEOUT_MS } = {}
) {
  const attachedWorkers = new WeakSet()
  const workerSeenSeq = new WeakMap()
  const workerInstallFailed = new WeakSet()
  const pendingInstalls = new Set()
  const seenErrorSet = new Set(runtimeErrors)

  const recordUniqueError = (detail) => {
    if (!detail || seenErrorSet.has(detail)) return
    seenErrorSet.add(detail)
    runtimeErrors.push(detail)
  }

  const recordSequencedError = (worker, seq, detail) => {
    let seen = workerSeenSeq.get(worker)
    if (!seen) {
      seen = new Set()
      workerSeenSeq.set(worker, seen)
    }
    if (seen.has(seq)) return
    seen.add(seq)
    recordUniqueError(detail)
  }

  const parsePrefixedSwError = (text) => {
    if (!text.startsWith(SW_ERROR_PREFIX)) return null
    const rest = text.slice(SW_ERROR_PREFIX.length)
    const colonIndex = rest.indexOf(':')
    const seq = colonIndex > 0 ? Number(rest.slice(0, colonIndex)) : Number.NaN
    if (Number.isInteger(seq) && seq > 0) {
      return { seq, detail: rest.slice(colonIndex + 1) }
    }
    return { seq: null, detail: rest }
  }

  const attachWorker = (worker) => {
    if (attachedWorkers.has(worker)) return
    attachedWorkers.add(worker)
    workerSeenSeq.set(worker, new Set())

    worker.on('console', (message) => {
      if (message.type() !== 'error') return
      const text = message.text()
      const parsed = parsePrefixedSwError(text)
      if (parsed) {
        if (parsed.seq !== null) recordSequencedError(worker, parsed.seq, parsed.detail)
        else recordUniqueError(parsed.detail)
        return
      }
      recordUniqueError(`service-worker console.error: ${text}`)
    })

    const installPromise = Promise.resolve()
      .then(() =>
        withTimeout(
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
          }, SW_ERROR_PREFIX),
          cdpCommandTimeoutMs,
          `service-worker error-hook install (${worker.url()})`
        )
      )
      .catch((error) => {
        workerInstallFailed.add(worker)
        recordUniqueError(
          `service-worker error-hook install failed (${worker.url()}): ${formatError(error)}`
        )
      })
      .finally(() => {
        pendingInstalls.delete(installPromise)
      })

    pendingInstalls.add(installPromise)
  }

  const attachBrowserCdp = async (context, { isClosing = () => false } = {}) => {
    const browser = typeof context.browser === 'function' ? context.browser() : null
    if (!browser || typeof browser.newBrowserCDPSession !== 'function') return

    const cdp = await browser.newBrowserCDPSession()
    const pendingCdpCalls = new Map()
    const sessionToTargetId = new Map()
    const targetToSessionIds = new Map()
    const attachedTargetIds = new Set()
    let nextMessageId = 1

    const settlePendingEntry = (key, entry, error) => {
      pendingCdpCalls.delete(key)
      clearTimeout(entry.timer)
      entry.reject(error)
    }

    const rejectPendingForSession = (sessionId, reason) => {
      const targetId = sessionToTargetId.get(sessionId)
      sessionToTargetId.delete(sessionId)
      if (targetId && targetToSessionIds.has(targetId)) {
        targetToSessionIds.get(targetId).delete(sessionId)
      }
      for (const [key, entry] of [...pendingCdpCalls.entries()]) {
        if (entry.sessionId === sessionId) {
          settlePendingEntry(key, entry, new Error(reason))
        }
      }
    }

    const rejectPendingForTarget = (targetId, reason) => {
      const sessions = targetToSessionIds.get(targetId)
      targetToSessionIds.delete(targetId)
      if (sessions) {
        for (const sessionId of [...sessions]) {
          rejectPendingForSession(sessionId, reason)
        }
      }
      for (const [key, entry] of [...pendingCdpCalls.entries()]) {
        if (entry.targetId === targetId) {
          settlePendingEntry(key, entry, new Error(reason))
        }
      }
    }

    const rejectAllPending = (reason) => {
      sessionToTargetId.clear()
      targetToSessionIds.clear()
      for (const [key, entry] of [...pendingCdpCalls.entries()]) {
        settlePendingEntry(key, entry, new Error(reason))
      }
    }

    if (typeof browser.once === 'function') {
      browser.once('disconnected', () => rejectAllPending('Session closed'))
    }
    if (typeof cdp.on === 'function') {
      cdp.on('close', () => rejectAllPending('Session closed'))
    }

    cdp.on('Target.detachedFromTarget', ({ sessionId, targetId } = {}) => {
      if (sessionId) rejectPendingForSession(sessionId, `Target detached (${sessionId})`)
      if (targetId) rejectPendingForTarget(targetId, `Target detached (${targetId})`)
    })

    cdp.on('Target.targetDestroyed', ({ targetId } = {}) => {
      if (targetId) rejectPendingForTarget(targetId, `Target destroyed (${targetId})`)
    })

    cdp.on('Target.receivedMessageFromTarget', ({ sessionId, message }) => {
      let msg = null
      try {
        msg = JSON.parse(message)
      } catch (error) {
        const detail = formatError(error)
        recordUniqueError(
          `service-worker cdp protocol parse failed (session ${sessionId ?? 'unknown'}): ${detail}`
        )
        if (sessionId) rejectPendingForSession(sessionId, `CDP protocol parse failed: ${detail}`)
        return
      }
      const key = `${sessionId}:${msg.id}`
      if (msg.id && pendingCdpCalls.has(key)) {
        const entry = pendingCdpCalls.get(key)
        pendingCdpCalls.delete(key)
        clearTimeout(entry.timer)
        if (msg.error) entry.reject(new Error(msg.error.message || 'CDP target command failed'))
        else entry.resolve(msg.result)
        return
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const text = (msg.params.args ?? []).map(formatCdpRemoteArg).join(' ')
        const parsed = parsePrefixedSwError(text)
        recordUniqueError(parsed ? parsed.detail : `service-worker console.error: ${text}`)
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const details = msg.params?.exceptionDetails
        const detail = details?.exception?.description || details?.text || 'Unknown exception'
        recordUniqueError(`service-worker exception: ${detail}`)
      } else if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
        recordUniqueError(`service-worker log.error: ${msg.params.entry.text ?? 'Unknown error'}`)
      }
    })

    const sendToSession = (sessionId, targetId, method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = nextMessageId++
        const key = `${sessionId}:${id}`
        const timer = setTimeout(() => {
          if (!pendingCdpCalls.has(key)) return
          pendingCdpCalls.delete(key)
          reject(new Error(`CDP ${method} timed out after ${cdpCommandTimeoutMs}ms (${sessionId})`))
        }, cdpCommandTimeoutMs)
        if (typeof timer.unref === 'function') timer.unref()
        pendingCdpCalls.set(key, { sessionId, targetId, resolve, reject, timer })
        cdp
          .send('Target.sendMessageToTarget', {
            sessionId,
            message: JSON.stringify({ id, method, params })
          })
          .catch((error) => {
            if (!pendingCdpCalls.has(key)) return
            const entry = pendingCdpCalls.get(key)
            settlePendingEntry(key, entry, error)
          })
      })

    const attachCdpTarget = (targetInfo) => {
      if (targetInfo?.type !== 'service_worker' || attachedTargetIds.has(targetInfo.targetId)) return
      attachedTargetIds.add(targetInfo.targetId)
      const task = (async () => {
        const { sessionId } = await withTimeout(
          cdp.send('Target.attachToTarget', {
            targetId: targetInfo.targetId,
            flatten: false
          }),
          cdpCommandTimeoutMs,
          `CDP Target.attachToTarget (${targetInfo.targetId})`
        )
        sessionToTargetId.set(sessionId, targetInfo.targetId)
        if (!targetToSessionIds.has(targetInfo.targetId)) {
          targetToSessionIds.set(targetInfo.targetId, new Set())
        }
        targetToSessionIds.get(targetInfo.targetId).add(sessionId)
        await sendToSession(sessionId, targetInfo.targetId, 'Runtime.enable')
        await sendToSession(sessionId, targetInfo.targetId, 'Log.enable')
      })()
        .catch((error) => {
          const message = formatError(error)
          if (isClosing() && CDP_CLOSED_ERROR_RE.test(message)) return
          recordUniqueError(`service-worker cdp attach failed (${targetInfo.url}): ${message}`)
        })
        .finally(() => {
          pendingInstalls.delete(task)
        })
      pendingInstalls.add(task)
    }

    cdp.on('Target.targetCreated', ({ targetInfo }) => attachCdpTarget(targetInfo))
    await withTimeout(
      cdp.send('Target.setDiscoverTargets', { discover: true }),
      cdpCommandTimeoutMs,
      'CDP Target.setDiscoverTargets'
    )
    const { targetInfos } = await withTimeout(
      cdp.send('Target.getTargets'),
      cdpCommandTimeoutMs,
      'CDP Target.getTargets'
    )
    for (const targetInfo of targetInfos) {
      attachCdpTarget(targetInfo)
    }
    await waitForPendingInstalls()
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
        const snapshot = await withTimeout(
          worker.evaluate(() => {
            const installed = Boolean(globalThis.__curatorVerifySwErrorHookInstalled)
            const list = Array.isArray(globalThis.__curatorVerifySwErrors)
              ? [...globalThis.__curatorVerifySwErrors]
              : []
            globalThis.__curatorVerifySwErrors = []
            return { installed, errors: list }
          }),
          cdpCommandTimeoutMs,
          `service-worker error collection (${worker.url()})`
        )
        if (!snapshot?.installed) {
          recordUniqueError(
            `service-worker error-hook missing during collection (${worker.url()})`
          )
        }
        for (const item of snapshot?.errors ?? []) {
          if (item && typeof item === 'object' && Number.isInteger(item.seq)) {
            recordSequencedError(worker, item.seq, String(item.detail))
          } else {
            recordUniqueError(String(item))
          }
        }
      } catch (error) {
        recordUniqueError(
          `service-worker error collection failed (${worker.url()}): ${formatError(error)}`
        )
      }
    }
  }

  return { attachWorker, attachBrowserCdp, waitForPendingInstalls, collect }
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
  const recordRuntimeError = (detail) => {
    if (!detail || runtimeErrors.includes(detail)) return
    runtimeErrors.push(detail)
  }

  const outboundProxy = await startLocalOutboundBlockingProxy({
    onBlocked: recordOutboundRequest,
    onError: recordRuntimeError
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
      enableNetLog: true,
      chromiumLauncher,
      log,
      onBeforeCleanup: async ({ netLogPath, browser }) => {
        await auditNetLogOutboundRequests({
          netLogPath,
          browserEngine: browser.engine,
          expectedLocalUrl: fixture.wasPageServed() ? fixture.url : null,
          recordOutboundRequest,
          recordRuntimeError
        })
      },
      onContextCreated: async (context) => {
        context.setDefaultTimeout(stepTimeoutMs)
        for (const page of context.pages()) attachPageListeners(page)
        context.on('page', attachPageListeners)
        for (const worker of context.serviceWorkers()) swMonitor.attachWorker(worker)
        context.on('serviceworker', (worker) => swMonitor.attachWorker(worker))
        await swMonitor.attachBrowserCdp(context, { isClosing: () => closing })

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

  // Wait for any service worker install/CDP attach tasks spawned during browser close before final judgment.
  await swMonitor.waitForPendingInstalls()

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
