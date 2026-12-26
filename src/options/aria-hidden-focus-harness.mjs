import { existsSync, statSync } from 'node:fs'
import { cp, readFile, writeFile } from 'node:fs/promises'
import { createServer, request as httpRequest } from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {
  cleanupIsolatedRunDir,
  createExclusiveIsolatedDir,
  createIsolatedRunId,
  launchIsolatedExtensionContext,
  resolveIsolatedBrowserLaunch
} from '../testing/isolated-browser.mjs'
import { parseNetLogOutboundRequests } from '../../scripts/verify-real-run.mjs'

export const DEFAULT_ALLOWED_HOST = 'options-focus.example.net'
export const STRICT_HOST_RESOLVER_RULES = 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'

const EXPECTED_ABORT_SOCKET_CODES = new Set(['ECONNRESET', 'EPIPE', 'ERR_SOCKET_CLOSED'])
const EGO_EXTRA_OFFLINE_ARGS = Object.freeze([
  '--ego-component-updater=url-source=https://127.0.0.1:1,initial-delay=86400,disable-background-downloads,disable-pings'
])

function formatError(error) {
  return error instanceof Error ? error.message : String(error)
}

export function isRegularFile(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return false
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

export function resolveBrowserLaunchOptions({
  env = process.env,
  platform = process.platform,
  homeDir = os.homedir(),
  pathExists = isRegularFile,
  logger = console.warn
} = {}) {
  return resolveIsolatedBrowserLaunch({
    env,
    platform,
    homeDir,
    fileExists: pathExists,
    log: logger
  })
}

function buildProxyBypassList(browserEngine) {
  return browserEngine === 'ego-lite'
    ? '<-loopback>;update.citrolabs.ai'
    : '<-loopback>'
}

function isAllowedFixtureHttpUrl(
  rawUrl,
  { allowedHost = DEFAULT_ALLOWED_HOST, allowedPort }
) {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:') return false
    const port = parsed.port ? Number(parsed.port) : 80
    if (port !== Number(allowedPort)) return false
    const host = parsed.hostname.toLowerCase()
    return host === '127.0.0.1' || host === 'localhost' || host === allowedHost.toLowerCase()
  } catch {
    return false
  }
}

export function isAllowedObservedPageRequestUrl(
  rawUrl,
  { allowedHost = DEFAULT_ALLOWED_HOST, allowedPort }
) {
  try {
    const parsed = new URL(rawUrl)
    if (
      parsed.protocol === 'chrome-extension:' ||
      parsed.protocol === 'chrome:' ||
      parsed.protocol === 'data:' ||
      parsed.protocol === 'blob:' ||
      parsed.protocol === 'about:'
    ) {
      return true
    }
    return isAllowedFixtureHttpUrl(rawUrl, { allowedHost, allowedPort })
  } catch {
    return false
  }
}

export function createBlockingAuditProxy({
  allowedHost = DEFAULT_ALLOWED_HOST,
  allowedPort,
  fixtureHost = '127.0.0.1',
  onError = null,
  logger = console.error
}) {
  const blockedRequests = []
  const allowedRequests = []
  const socketErrors = []
  const activeSockets = new Set()
  const activeUpstreamRequests = new Set()
  const peerBySocket = new WeakMap()
  const errorListenerAttached = new WeakSet()

  const recordSocketError = (label, error) => {
    const code = error && typeof error === 'object' ? error.code : undefined
    if (EXPECTED_ABORT_SOCKET_CODES.has(code)) return
    const detail = `Unexpected ${label} error: ${formatError(error)}`
    socketErrors.push(detail)
    logger?.(`[aria-hidden-focus-proxy] ${detail}`)
    onError?.(detail)
  }

  const attachSocketErrorHandler = (socket, label) => {
    if (!socket || errorListenerAttached.has(socket)) return
    errorListenerAttached.add(socket)
    socket.on('error', (error) => {
      const peer = peerBySocket.get(socket)
      if (peer && !peer.destroyed) peer.destroy()
      if (!socket.destroyed) socket.destroy()
      recordSocketError(label, error)
    })
  }

  const trackSocket = (socket, label) => {
    attachSocketErrorHandler(socket, label)
    if (!activeSockets.has(socket)) {
      activeSockets.add(socket)
      socket.on('close', () => activeSockets.delete(socket))
    }
  }

  const isTargetAllowed = (host, port) => {
    const normalizedHost = String(host || '').toLowerCase()
    const numericPort = Number(port)
    if (!Number.isInteger(numericPort) || numericPort !== Number(allowedPort)) {
      return false
    }
    return (
      normalizedHost === '127.0.0.1' ||
      normalizedHost === 'localhost' ||
      normalizedHost === allowedHost.toLowerCase()
    )
  }

  const server = createServer((clientReq, clientRes) => {
    let parsed
    try {
      const hostHeader = clientReq.headers.host || ''
      parsed = new URL(
        clientReq.url || '/',
        clientReq.url?.startsWith('http://') || clientReq.url?.startsWith('https://')
          ? undefined
          : `http://${hostHeader}`
      )
    } catch {
      blockedRequests.push({
        method: clientReq.method || 'GET',
        target: String(clientReq.url || ''),
        protocol: 'http'
      })
      clientRes.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' })
      clientRes.end('Blocked by offline audit proxy')
      return
    }

    const targetPort = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80)
    if (parsed.protocol !== 'http:' || !isTargetAllowed(parsed.hostname, targetPort)) {
      blockedRequests.push({
        method: clientReq.method || 'GET',
        target: parsed.href,
        protocol: 'http'
      })
      clientRes.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' })
      clientRes.end('Blocked by offline audit proxy')
      return
    }

    allowedRequests.push({ method: clientReq.method || 'GET', target: parsed.href })
    const headers = {}
    for (const [key, value] of Object.entries(clientReq.headers)) {
      if (/^proxy-/i.test(key) || value === undefined) continue
      headers[key] = value
    }

    const upstreamReq = httpRequest(
      {
        host: fixtureHost,
        port: Number(allowedPort),
        method: clientReq.method,
        path: `${parsed.pathname}${parsed.search}`,
        headers
      },
      (upstreamRes) => {
        clientRes.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers)
        upstreamRes.pipe(clientRes)
      }
    )
    activeUpstreamRequests.add(upstreamReq)
    upstreamReq.on('close', () => activeUpstreamRequests.delete(upstreamReq))
    upstreamReq.on('error', (error) => {
      if (!clientReq.aborted && !clientRes.destroyed) {
        recordSocketError('proxy upstream request', error)
      }
      if (!clientRes.headersSent) {
        clientRes.writeHead(502, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' })
      }
      if (!clientRes.writableEnded) {
        clientRes.end('Upstream fixture error')
      }
    })
    clientReq.on('aborted', () => upstreamReq.destroy())
    clientRes.on('close', () => {
      if (!clientRes.writableEnded) upstreamReq.destroy()
    })
    clientReq.pipe(upstreamReq)
  })

  server.on('connection', (socket) => {
    trackSocket(socket, 'proxy connection socket')
  })

  server.on('connect', (req, clientSocket) => {
    trackSocket(clientSocket, 'proxy CONNECT client socket')
    const target = String(req.url || '')
    const lastColon = target.lastIndexOf(':')
    const host = lastColon > 0 ? target.slice(0, lastColon).replace(/^\[|\]$/g, '') : target
    const port = lastColon > 0 ? Number(target.slice(lastColon + 1)) : 443
    if (!isTargetAllowed(host, port)) {
      blockedRequests.push({ method: 'CONNECT', target, protocol: 'connect' })
      clientSocket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    allowedRequests.push({ method: 'CONNECT', target })
    const upstream = net.connect(Number(allowedPort), fixtureHost)
    peerBySocket.set(clientSocket, upstream)
    peerBySocket.set(upstream, clientSocket)
    trackSocket(upstream, 'proxy CONNECT upstream socket')
    upstream.once('connect', () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstream.pipe(clientSocket)
      clientSocket.pipe(upstream)
    })
  })

  server.on('upgrade', (req, clientSocket) => {
    trackSocket(clientSocket, 'proxy UPGRADE client socket')
    const hostHeader = String(req.headers.host || '')
    const lastColon = hostHeader.lastIndexOf(':')
    const host = lastColon > 0 ? hostHeader.slice(0, lastColon).replace(/^\[|\]$/g, '') : hostHeader
    const port = lastColon > 0 ? Number(hostHeader.slice(lastColon + 1)) : 80
    blockedRequests.push({
      method: 'UPGRADE',
      target: `ws://${hostHeader}${req.url || ''}`,
      protocol: 'ws'
    })
    if (!isTargetAllowed(host, port)) {
      clientSocket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    clientSocket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
  })

  return {
    server,
    blockedRequests,
    allowedRequests,
    socketErrors,
    async listen() {
      await new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => {
          server.off('error', reject)
          resolve()
        })
      })
      return server.address().port
    },
    async close() {
      for (const upstreamReq of activeUpstreamRequests) {
        upstreamReq.destroy()
      }
      for (const socket of activeSockets) {
        socket.destroy()
      }
      server.closeAllConnections?.()
      if (!server.listening) return
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    }
  }
}

async function auditNetLogFile({
  netLogPath,
  browserEngine,
  allowedHost = DEFAULT_ALLOWED_HOST,
  allowedPort,
  expectedFixtureUrl = null
}) {
  if (!netLogPath) {
    throw new Error('Chromium netlog auditing requires a netlog path')
  }
  if (!existsSync(netLogPath)) {
    throw new Error(`Chromium netlog missing after browser close: ${netLogPath}`)
  }
  let netlog = null
  try {
    netlog = JSON.parse(await readFile(netLogPath, 'utf8'))
  } catch (error) {
    throw new Error(`Failed to parse Chromium netlog (${netLogPath}): ${formatError(error)}`, { cause: error })
  }

  const disallowedByT02 = parseNetLogOutboundRequests(netlog, {
    allowEgoLiteBuiltInUpdateProbe: browserEngine === 'ego-lite',
    expectedLocalUrl: expectedFixtureUrl
  })
  return disallowedByT02.filter(
    (url) => !isAllowedFixtureHttpUrl(url, { allowedHost, allowedPort })
  )
}

export function assertZeroExternalNetworkRequests(blockedRequests, extraDisallowed = []) {
  const leaks = []
  for (const entry of blockedRequests) {
    const label = `${entry.method} ${entry.target}`
    if (!leaks.includes(label)) leaks.push(label)
  }
  for (const url of extraDisallowed) {
    if (url && !leaks.includes(url)) leaks.push(url)
  }
  if (leaks.length > 0) {
    throw new Error(`Zero external network requests allowed, detected ${leaks.length}: ${JSON.stringify(leaks)}`)
  }
}

export function resolveDistDir(repoRoot, env = process.env) {
  return path.resolve(repoRoot, env.CURATOR_DIST_DIR || 'dist')
}

async function prepareDefaultExtensionDir({ repoRoot, extensionDir, allowedHost, env }) {
  await cp(resolveDistDir(repoRoot, env), extensionDir, { recursive: true })
  const manifestPath = path.join(extensionDir, 'manifest.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  manifest.host_permissions = [
    ...(manifest.host_permissions || []),
    `http://${allowedHost}/*`,
    `https://${allowedHost}/*`,
    'http://127.0.0.1/*'
  ]
  await writeFile(manifestPath, JSON.stringify(manifest))
}

export function createIsolatedRunSession({
  repoRoot = process.cwd(),
  prefix = 'aria-hidden-focus',
  runId = null,
  env = process.env,
  platform = process.platform,
  homeDir = os.homedir(),
  headless,
  viewport = { width: 1440, height: 960 },
  allowedHost = DEFAULT_ALLOWED_HOST,
  resolveBrowser = null,
  createFixtureServer = () => createServer((_, res) => res.end('ok')),
  launchBrowser = null,
  chromiumLauncher = undefined,
  prepareExtensionDir = null,
  onContextCreated = null,
  removeDir = null,
  logger = console.warn
} = {}) {
  return async function runSession(callback) {
    // Resolve browser executable before creating any temp directory or server.
    const browser = resolveBrowser
      ? resolveBrowser()
      : resolveBrowserLaunchOptions({ env, platform, homeDir, logger })

    const effectiveRunId = runId || createIsolatedRunId(prefix)
    let runRoot = null
    let ownsRunRoot = false
    let fixtureServer = null
    let proxy = null
    let browserSession = null
    let hasPrimaryError = false
    let primaryError
    const cleanupErrors = []
    const netLogDisallowedUrls = []
    const netLogErrors = []
    const observedExternalRequests = []
    let expectedFixtureUrl = null

    const recordExternalRequest = (url) => {
      if (url && !observedExternalRequests.includes(url)) {
        observedExternalRequests.push(url)
      }
    }

    try {
      runRoot = await createExclusiveIsolatedDir(repoRoot, effectiveRunId)
      ownsRunRoot = true
      const extensionDir = path.join(runRoot, 'extension')

      if (prepareExtensionDir) {
        await prepareExtensionDir({ repoRoot, extensionDir, runRoot, allowedHost })
      } else {
        await prepareDefaultExtensionDir({ repoRoot, extensionDir, allowedHost, env })
      }

      fixtureServer = createFixtureServer()
      await new Promise((resolve, reject) => {
        fixtureServer.once('error', reject)
        fixtureServer.listen(0, '127.0.0.1', () => {
          fixtureServer.off('error', reject)
          resolve()
        })
      })
      const fixturePort = fixtureServer.address().port

      proxy = createBlockingAuditProxy({
        allowedHost,
        allowedPort: fixturePort,
        logger
      })
      const proxyPort = await proxy.listen()

      if (launchBrowser) {
        browserSession = await launchBrowser({
          browser,
          extensionDir,
          fixturePort,
          proxyPort,
          allowedHost,
          runRoot
        })
      } else {
        browserSession = await launchIsolatedExtensionContext({
          rootDir: repoRoot,
          distDir: extensionDir,
          runId: `${effectiveRunId}-br`,
          env,
          platform,
          homeDir,
          headless,
          viewport,
          proxyServer: `http://127.0.0.1:${proxyPort}`,
          proxyBypassList: buildProxyBypassList(browser.engine),
          hostResolverRules: STRICT_HOST_RESOLVER_RULES,
          enableNetLog: true,
          extraArgs: browser.engine === 'ego-lite' ? [...EGO_EXTRA_OFFLINE_ARGS] : [],
          log: logger,
          ...(chromiumLauncher ? { chromiumLauncher } : {}),
          onContextCreated,
          onBeforeCleanup: async ({ netLogPath, browser: launchedBrowser }) => {
            try {
              const disallowed = await auditNetLogFile({
                netLogPath,
                browserEngine: launchedBrowser.engine,
                allowedHost,
                allowedPort: fixturePort,
                expectedFixtureUrl
              })
              for (const url of disallowed) {
                if (!netLogDisallowedUrls.includes(url)) netLogDisallowedUrls.push(url)
              }
            } catch (error) {
              netLogErrors.push(error instanceof Error ? error : new Error(formatError(error)))
            }
          }
        })
      }

      await callback({
        context: browserSession.context,
        serviceWorker: browserSession.serviceWorker,
        extensionId: browserSession.extensionId,
        fixturePort,
        proxyPort,
        proxy,
        allowedHost,
        origin: `http://${allowedHost}:${fixturePort}`,
        runRoot,
        profileDir: browserSession.profileDir,
        extensionDir,
        browser: browserSession.browser || browser,
        recordExternalRequest,
        setExpectedFixtureUrl: (url) => {
          expectedFixtureUrl = url
        }
      })
    } catch (error) {
      hasPrimaryError = true
      primaryError = error
    } finally {
      if (browserSession) {
        try {
          await browserSession.close()
        } catch (error) {
          cleanupErrors.push(
            new Error(`Browser session close failed: ${formatError(error)}`, { cause: error })
          )
        }
      }

      if (proxy) {
        try {
          await proxy.close()
        } catch (error) {
          cleanupErrors.push(
            new Error(`Audit proxy close failed: ${formatError(error)}`, { cause: error })
          )
        }
      }

      if (fixtureServer) {
        try {
          if (fixtureServer.listening) {
            fixtureServer.closeAllConnections?.()
            await new Promise((resolve, reject) => {
              fixtureServer.close((error) => (error ? reject(error) : resolve()))
            })
          }
        } catch (error) {
          cleanupErrors.push(
            new Error(`Fixture server close failed: ${formatError(error)}`, { cause: error })
          )
        }
      }

      if (ownsRunRoot && runRoot) {
        try {
          if (removeDir) {
            await removeDir(runRoot)
          } else {
            await cleanupIsolatedRunDir(runRoot)
          }
        } catch (error) {
          cleanupErrors.push(
            new Error(`Run dir cleanup failed (${runRoot}): ${formatError(error)}`, { cause: error })
          )
        }
      }
    }

    const auditErrors = [...netLogErrors]
    if (proxy?.socketErrors?.length) {
      auditErrors.push(new Error(`Unexpected proxy socket error(s): ${proxy.socketErrors.join('; ')}`))
    }
    try {
      assertZeroExternalNetworkRequests(
        proxy ? proxy.blockedRequests : [],
        [...netLogDisallowedUrls, ...observedExternalRequests]
      )
    } catch (error) {
      auditErrors.push(error)
    }

    const allErrors = [
      ...(hasPrimaryError ? [primaryError] : []),
      ...auditErrors,
      ...cleanupErrors
    ]
    if (allErrors.length > 1) {
      throw new AggregateError(
        allErrors,
        `Isolated session failed with ${allErrors.length} error(s): ${allErrors.map(formatError).join(' | ')}`
      )
    }
    if (allErrors.length === 1) {
      throw allErrors[0]
    }

    return {
      blockedRequests: proxy ? [...proxy.blockedRequests] : [],
      allowedRequests: proxy ? [...proxy.allowedRequests] : [],
      netLogDisallowedUrls,
      browserEngine: browserSession?.browser?.engine || browser?.engine || 'custom',
      runRoot
    }
  }
}
