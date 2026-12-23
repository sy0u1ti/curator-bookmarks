import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, lstat, mkdir, mkdtemp, readFile, rmdir, symlink, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createConnection } from 'node:net'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import {
  CHROMIUM_FALLBACK_ENV_KEY,
  EGO_LITE_ENV_KEY,
  cleanupIsolatedRunDir,
  getStandardEgoLiteCandidates,
  launchIsolatedExtensionContext,
  resolveIsolatedBrowserLaunch
} from '../src/testing/isolated-browser.mjs'
import {
  isAllowedRealRunUrl,
  parseNetLogOutboundRequests,
  runVerifyRealRun,
  startLocalOutboundBlockingProxy
} from './verify-real-run.mjs'
import { toPosixRelative } from './verify.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TMP_TEST_ROOT = path.join(REPO_ROOT, '.tmp-test')

function runNodeCaptured(args, { cwd, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', reject)
    child.on('close', (code, signal) => {
      resolve({ code: signal ? 1 : (code ?? 1), stdout, stderr })
    })
  })
}

function extractFixtureUrl(logs) {
  for (const line of logs) {
    const match = line.match(/fixture=(http:\/\/127\.0\.0\.1:\d+\/\S+)/)
    if (match) return match[1]
  }
  return null
}

async function removeDirectoryLinkStrict(linkPath) {
  let stats = null
  try {
    stats = await lstat(linkPath)
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return
    throw error
  }
  if (!stats.isSymbolicLink()) {
    throw new Error(`Refusing to unlink non-symlink directory link: ${linkPath}`)
  }
  if (process.platform === 'win32') {
    await rmdir(linkPath)
  } else {
    await unlink(linkPath)
  }
  try {
    await lstat(linkPath)
    throw new Error(`Directory link still exists after unlink: ${linkPath}`)
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return
    throw error
  }
}

async function startForbiddenTargetServer() {
  const sockets = new Set()
  const stats = { httpHits: 0, wsHits: 0, urls: [] }
  const server = createServer((req, res) => {
    stats.httpHits += 1
    stats.urls.push(req.url ?? '')
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('forbidden target reached')
  })
  server.on('upgrade', (req, socket) => {
    stats.wsHits += 1
    stats.urls.push(req.url ?? '')
    socket.destroy()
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
    throw new Error('Failed to bind forbidden target server')
  }
  return {
    port: address.port,
    stats,
    async close() {
      for (const socket of sockets) socket.destroy()
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    }
  }
}

function createTrackingChromiumLauncher() {
  const state = { contextClosed: false, closeEvents: 0 }
  return {
    state,
    launcher: {
      async launchPersistentContext(userDataDir, options) {
        const context = await chromium.launchPersistentContext(userDataDir, options)
        context.on('close', () => {
          state.contextClosed = true
          state.closeEvents += 1
        })
        return context
      }
    }
  }
}

function createFakeWorker({ url, onEvaluate } = {}) {
  const listeners = new Map()
  return {
    url: () => url ?? 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/service-worker-loader.js',
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event).add(handler)
    },
    emit(event, payload) {
      for (const handler of listeners.get(event) ?? []) handler(payload)
    },
    async evaluate(fn, arg) {
      if (onEvaluate) return onEvaluate(fn, arg)
      return []
    }
  }
}

test('resolveIsolatedBrowserLaunch enforces Ego-Lite-first, explicit empty rejection, and CI-only fallback', () => {
  const winCandidates = getStandardEgoLiteCandidates({
    platform: 'win32',
    env: {
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
      LOCALAPPDATA: 'C:\\Users\\Dev\\AppData\\Local'
    }
  })
  assert.ok(winCandidates.includes('C:\\Program Files\\Citro Labs\\ego lite\\Application\\ego.exe'))
  assert.ok(winCandidates.includes('C:\\Program Files (x86)\\Citro Labs\\ego lite\\Application\\ego.exe'))
  assert.ok(winCandidates.includes('C:\\Users\\Dev\\AppData\\Local\\Citro Labs\\ego lite\\Application\\ego.exe'))

  const macCandidates = getStandardEgoLiteCandidates({
    platform: 'darwin',
    env: { HOME: '/Users/dev', PATH: '/usr/local/bin' }
  })
  assert.equal(macCandidates[0], '/Applications/Ego Lite.app/Contents/MacOS/Ego Lite')
  assert.equal(macCandidates[1], '/Users/dev/Applications/Ego Lite.app/Contents/MacOS/Ego Lite')

  const linuxCandidates = getStandardEgoLiteCandidates({
    platform: 'linux',
    env: { HOME: '/home/dev', PATH: '/custom/bin:/usr/bin' }
  })
  assert.ok(linuxCandidates.includes('/custom/bin/ego-lite'))
  assert.ok(linuxCandidates.includes('/custom/bin/ego'))

  // Missing Ego Lite without CI + opt-in must fail loudly.
  const noEgo = () => false
  const linuxEnv = { HOME: '/home/dev', PATH: '/custom/bin' }
  assert.throws(
    () => resolveIsolatedBrowserLaunch({ platform: 'linux', env: linuxEnv, fileExists: noEgo }),
    /Ego Lite executable not found.*GITHUB_ACTIONS=true.*CURATOR_ALLOW_CHROMIUM_FALLBACK=1/
  )
  assert.throws(
    () =>
      resolveIsolatedBrowserLaunch({
        platform: 'linux',
        env: { ...linuxEnv, [CHROMIUM_FALLBACK_ENV_KEY]: '1' },
        fileExists: noEgo
      }),
    /GITHUB_ACTIONS=true/
  )
  assert.throws(
    () =>
      resolveIsolatedBrowserLaunch({
        platform: 'linux',
        env: { ...linuxEnv, GITHUB_ACTIONS: 'true' },
        fileExists: noEgo
      }),
    /CURATOR_ALLOW_CHROMIUM_FALLBACK=1/
  )

  // Explicit empty, whitespace, or invalid EGO_LITE_EXECUTABLE must throw even in GitHub Actions with fallback enabled.
  for (const invalidValue of ['', '   ', 'C:\\nonexistent\\ego.exe']) {
    assert.throws(
      () =>
        resolveIsolatedBrowserLaunch({
          platform: 'win32',
          env: { [EGO_LITE_ENV_KEY]: invalidValue, GITHUB_ACTIONS: 'true', [CHROMIUM_FALLBACK_ENV_KEY]: '1' },
          fileExists: noEgo
        }),
      /Invalid EGO_LITE_EXECUTABLE.*fallback is disabled/
    )
  }

  // Valid EGO_LITE_EXECUTABLE takes precedence over probed paths.
  const explicit = resolveIsolatedBrowserLaunch({
    platform: 'linux',
    env: { [EGO_LITE_ENV_KEY]: '/opt/custom/ego-lite' },
    fileExists: (candidate) => candidate === '/opt/custom/ego-lite'
  })
  assert.equal(explicit.engine, 'ego-lite')
  assert.equal(explicit.executablePath, '/opt/custom/ego-lite')
  assert.equal(explicit.fallbackUsed, false)
  assert.deepEqual(explicit.launchOptions, { executablePath: '/opt/custom/ego-lite' })

  // Standard path probe resolves Ego Lite directly when present.
  const probed = resolveIsolatedBrowserLaunch({
    platform: 'darwin',
    env: { HOME: '/Users/dev' },
    fileExists: (candidate) => candidate === '/Users/dev/Applications/Ego Lite.app/Contents/MacOS/Ego Lite'
  })
  assert.equal(probed.engine, 'ego-lite')
  assert.equal(probed.executablePath, '/Users/dev/Applications/Ego Lite.app/Contents/MacOS/Ego Lite')
  assert.equal(probed.fallbackUsed, false)

  // GitHub Actions + CURATOR_ALLOW_CHROMIUM_FALLBACK=1 + unset EGO_LITE_EXECUTABLE allows fallback.
  const fallbackLogs = []
  const fallback = resolveIsolatedBrowserLaunch({
    platform: 'linux',
    env: { ...linuxEnv, GITHUB_ACTIONS: 'true', [CHROMIUM_FALLBACK_ENV_KEY]: '1' },
    fileExists: noEgo,
    log: (line) => fallbackLogs.push(line)
  })
  assert.equal(fallback.engine, 'chromium-fallback')
  assert.equal(fallback.executablePath, null)
  assert.equal(fallback.fallbackUsed, true)
  assert.match(fallback.fallbackReason, /GITHUB_ACTIONS=true/)
  assert.match(fallback.fallbackReason, /CURATOR_ALLOW_CHROMIUM_FALLBACK=1/)
  assert.deepEqual(fallback.launchOptions, { channel: 'chromium' })
  assert.equal(fallbackLogs.length, 1)
  assert.match(fallbackLogs[0], /\/custom\/bin\/ego-lite/)

  // Verify outbound allowlist classifies local and external URLs accurately.
  for (const allowedUrl of [
    'http://127.0.0.1:4321/fixture/abc',
    'http://localhost:4321/',
    'ws://127.0.0.1:4321/local',
    'chrome-extension://abcdefghijklmnopabcdefghijklmnop/src/popup/popup.html',
    'data:text/plain,ok',
    'blob:chrome-extension://id/123',
    'about:blank'
  ]) {
    assert.equal(isAllowedRealRunUrl(allowedUrl), true)
  }
  for (const blockedUrl of [
    'https://example.com/leak',
    'http://192.168.1.1/leak',
    'http://blocked.localhost:4321/leak',
    'ws://blocked.localhost:4321/ws',
    'wss://example.com/ws',
    'http://[::1]:4321/leak',
    'http://127.0.0.2:4321/leak'
  ]) {
    assert.equal(isAllowedRealRunUrl(blockedUrl), false)
  }

  // NetLog parser validates structure, checks exact origin (rejects :9443), and enforces expected local URL.
  const sampleNetLog = {
    constants: { logEventTypes: { URL_REQUEST_START_JOB: 136, CORS_REQUEST: 607 } },
    events: [
      { source: { id: 1 }, type: 607, phase: 1, params: { url: 'https://update.citrolabs.ai/service/update2?cup2key=1', request_headers: { headers: ['X-Goog-Update-Updater: activity_reporter-0.6.5.39'] } } },
      { source: { id: 1 }, type: 136, phase: 1, params: { url: 'https://update.citrolabs.ai/service/update2?cup2key=1', initiator: 'not an origin', method: 'POST' } },
      { source: { id: 2 }, type: 136, phase: 1, params: { url: 'https://update.citrolabs.ai/service/update2', initiator: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', method: 'POST' } },
      { source: { id: 3 }, type: 607, phase: 1, params: { url: 'https://update.citrolabs.ai:9443/service/update2', request_headers: { headers: ['X-Goog-Update-Updater: activity_reporter-0.6.5.39'] } } },
      { source: { id: 3 }, type: 136, phase: 1, params: { url: 'https://update.citrolabs.ai:9443/service/update2', initiator: 'not an origin', method: 'POST' } },
      { source: { id: 4 }, type: 136, phase: 1, params: { url: 'http://127.0.0.1:4321/fixture/ok', initiator: 'http://127.0.0.1:4321', method: 'GET' } }
    ]
  }
  assert.deepEqual(
    parseNetLogOutboundRequests(sampleNetLog, {
      allowEgoLiteBuiltInUpdateProbe: true,
      expectedLocalUrl: 'http://127.0.0.1:4321/fixture/ok'
    }),
    ['https://update.citrolabs.ai/service/update2', 'https://update.citrolabs.ai:9443/service/update2']
  )
  assert.equal(parseNetLogOutboundRequests(sampleNetLog, { allowEgoLiteBuiltInUpdateProbe: false }).length, 3)
  assert.throws(() => parseNetLogOutboundRequests({}), /Invalid Chromium netlog/)
  assert.throws(() => parseNetLogOutboundRequests({ events: [] }), /URL_REQUEST_START_JOB/)
  assert.throws(() => parseNetLogOutboundRequests({ constants: { logEventTypes: { URL_REQUEST_START_JOB: 136 } } }), /events/)
  assert.throws(
    () =>
      parseNetLogOutboundRequests(
        { constants: { logEventTypes: { URL_REQUEST_START_JOB: 136 } }, events: [] },
        { expectedLocalUrl: 'http://127.0.0.1:4321/fixture/missing' }
      ),
    /fixture\/missing/
  )
})

test('launchIsolatedExtensionContext enforces atomic exclusive runDir creation and surfaces cleanup errors', async () => {
  await mkdir(TMP_TEST_ROOT, { recursive: true })
  const fixtureRoot = await mkdtemp(path.join(TMP_TEST_ROOT, 'ex-'))
  const fixtureTmpRoot = path.join(fixtureRoot, '.tmp-test')
  const existingRunId = `dir-${randomUUID().slice(0, 6)}`
  const existingDir = path.join(fixtureTmpRoot, existingRunId)
  const keepFile = path.join(existingDir, 'keep.txt')
  const symlinkRunId = `lnk-${randomUUID().slice(0, 6)}`
  const symlinkPath = path.join(fixtureTmpRoot, symlinkRunId)
  let symlinkCreated = false
  let primaryError = null

  const mustNotLaunch = {
    async launchPersistentContext() {
      throw new Error('Browser must not launch when isolated runDir already exists')
    }
  }

  try {
    await mkdir(fixtureTmpRoot, { recursive: true })
    await mkdir(existingDir)
    await writeFile(keepFile, 'must-stay-intact', 'utf8')
    await symlink(existingDir, symlinkPath, process.platform === 'win32' ? 'junction' : 'dir')
    symlinkCreated = true

    for (const runId of [existingRunId, symlinkRunId]) {
      await assert.rejects(
        () =>
          launchIsolatedExtensionContext({
            rootDir: fixtureRoot,
            distDir: path.join(REPO_ROOT, 'dist'),
            runId,
            chromiumLauncher: mustNotLaunch
          }),
        /Refusing to reuse existing isolated directory/
      )
    }
    assert.equal((await lstat(symlinkPath)).isSymbolicLink(), true)
    assert.equal(await readFile(keepFile, 'utf8'), 'must-stay-intact')
  } catch (error) {
    primaryError = error
  } finally {
    const cleanupErrors = []
    if (symlinkCreated) {
      await removeDirectoryLinkStrict(symlinkPath).catch((e) => cleanupErrors.push(e instanceof Error ? e.message : String(e)))
    }
    await cleanupIsolatedRunDir(fixtureRoot).catch((e) => cleanupErrors.push(e instanceof Error ? e.message : String(e)))
    if (primaryError && cleanupErrors.length > 0) {
      throw new Error(
        `${primaryError instanceof Error ? primaryError.message : String(primaryError)} (cleanup also failed: ${cleanupErrors.join('; ')})`,
        { cause: primaryError }
      )
    }
    if (primaryError) throw primaryError
    if (cleanupErrors.length > 0) throw new Error(cleanupErrors.join('; '))
  }

  // Primary launch/setup error and context close error must both surface instead of being swallowed.
  const failedRunId = `cl-${randomUUID().slice(0, 6)}`
  const failedRunDir = path.join(TMP_TEST_ROOT, failedRunId)
  await assert.rejects(
    () =>
      launchIsolatedExtensionContext({
        rootDir: REPO_ROOT,
        runId: failedRunId,
        chromiumLauncher: {
          async launchPersistentContext() {
            return {
              browser: () => null,
              pages: () => [],
              serviceWorkers: () => [],
              waitForEvent: async () => { throw new Error('primary-sw-timeout') },
              close: async () => { throw new Error('secondary-close-boom') }
            }
          }
        }
      }),
    (error) => {
      assert.match(error.message, /primary-sw-timeout/)
      assert.match(error.message, /secondary-close-boom/)
      return true
    }
  )
  assert.equal(existsSync(failedRunDir), false)

  // cleanupIsolatedRunDir must not keep a retry/sleep loop.
  const launcherSource = await readFile(path.join(REPO_ROOT, 'src', 'testing', 'isolated-browser.mjs'), 'utf8')
  assert.equal(launcherSource.includes('maxRetries'), false)
  assert.equal(launcherSource.includes('retryDelay'), false)
})

test('runVerifyRealRun cleans up browser (emitting close), server, and .tmp-test dir on step failure and outbound leak', async () => {
  const stepFailRunId = `sf-${process.pid.toString(36)}-${randomUUID().slice(0, 6)}`
  const stepFailDir = path.join(TMP_TEST_ROOT, stepFailRunId)
  const stepFailLogs = []
  const stepFailTracker = createTrackingChromiumLauncher()

  await assert.rejects(
    () =>
      runVerifyRealRun({
        rootDir: REPO_ROOT,
        runId: stepFailRunId,
        headless: true,
        chromiumLauncher: stepFailTracker.launcher,
        log: (line) => stepFailLogs.push(line),
        fixtureHtml: '<!doctype html><meta charset="utf-8"><title>Wrong Title</title><p>missing marker</p>'
      }),
    /Fixture title mismatch/
  )

  assert.equal(stepFailTracker.state.contextClosed, true, 'Browser context must emit close on step failure')
  assert.equal(existsSync(stepFailDir), false, 'Step failure must leave zero .tmp-test/<run-id>/ residue')
  const stepFailFixtureUrl = extractFixtureUrl(stepFailLogs)
  assert.ok(stepFailFixtureUrl, 'Expected fixture URL to be logged before step failure')
  await assert.rejects(() => fetch(stepFailFixtureUrl), 'Fixture HTTP server must be closed after step failure')

  const outboundRunId = `ob-${process.pid.toString(36)}-${randomUUID().slice(0, 6)}`
  const outboundDir = path.join(TMP_TEST_ROOT, outboundRunId)
  const outboundLogs = []
  const outboundTracker = createTrackingChromiumLauncher()
  const outboundUrl = 'https://outbound-sentinel.invalid/verify-leak.png'

  await assert.rejects(
    () =>
      runVerifyRealRun({
        rootDir: REPO_ROOT,
        runId: outboundRunId,
        headless: true,
        chromiumLauncher: outboundTracker.launcher,
        log: (line) => outboundLogs.push(line),
        fixtureHtml: ({ title, marker }) =>
          `<!doctype html><meta charset="utf-8"><title>${title}</title><link rel="icon" href="/favicon.ico"><h1>${title}</h1><p>${marker}</p><img src="${outboundUrl}">`
      }),
    (error) => {
      assert.match(error.message, /Unexpected outbound network request/)
      assert.ok(error.message.includes(outboundUrl), `Expected error to report full URL: ${error.message}`)
      return true
    }
  )

  assert.equal(outboundTracker.state.contextClosed, true, 'Browser context must emit close on outbound failure')
  assert.equal(existsSync(outboundDir), false, 'Outbound failure must leave zero .tmp-test/<run-id>/ residue')
  const outboundFixtureUrl = extractFixtureUrl(outboundLogs)
  assert.ok(outboundFixtureUrl, 'Expected fixture URL to be logged before outbound failure')
  await assert.rejects(() => fetch(outboundFixtureUrl), 'Fixture HTTP server must be closed after outbound failure')
})

test('runVerifyRealRun blocks 302 cross-host redirects and outbound WebSockets with zero delivery', async () => {
  const forbidden = await startForbiddenTargetServer()
  try {
    const redirectRunId = `rd-${randomUUID().slice(0, 6)}`
    const redirectTarget = `http://blocked.localhost:${forbidden.port}/redirect-secret`
    await assert.rejects(
      () =>
        runVerifyRealRun({
          rootDir: REPO_ROOT,
          runId: redirectRunId,
          headless: true,
          log: () => {},
          onFixtureRequest(req, res) {
            if ((req.url ?? '').split('?')[0] === '/redirect-outbound') {
              res.writeHead(302, { location: redirectTarget })
              res.end()
              return true
            }
            return false
          },
          fixtureHtml: ({ title, marker }) =>
            `<!doctype html><meta charset="utf-8"><title>${title}</title><link rel="icon" href="/favicon.ico"><h1>${title}</h1><p>${marker}</p><script>fetch('/redirect-outbound').catch(() => {})</script>`
        }),
      (error) => {
        assert.match(error.message, /Unexpected outbound network request/)
        assert.match(error.message, /blocked\.localhost/)
        return true
      }
    )
    assert.equal(forbidden.stats.httpHits, 0, '302 redirect target must never be reached')
    assert.equal(existsSync(path.join(TMP_TEST_ROOT, redirectRunId)), false)

    const wsRunId = `wk-${randomUUID().slice(0, 6)}`
    const wsTarget = `ws://blocked.localhost:${forbidden.port}/ws-secret`
    await assert.rejects(
      () =>
        runVerifyRealRun({
          rootDir: REPO_ROOT,
          runId: wsRunId,
          headless: true,
          log: () => {},
          fixtureHtml: ({ title, marker }) =>
            `<!doctype html><meta charset="utf-8"><title>${title}</title><link rel="icon" href="/favicon.ico"><h1>${title}</h1><p>${marker}</p><script>try { new WebSocket(${JSON.stringify(wsTarget)}); } catch {}</script>`
        }),
      (error) => {
        assert.match(error.message, /Unexpected outbound network request/)
        assert.match(error.message, /blocked\.localhost/)
        return true
      }
    )
    assert.equal(forbidden.stats.wsHits, 0, 'Outbound WebSocket target must never be reached')
    assert.equal(existsSync(path.join(TMP_TEST_ROOT, wsRunId)), false)
  } finally {
    await forbidden.close()
  }
})

test('runVerifyRealRun captures startup-phase and shutdown-phase outbound leaks and errors', async () => {
  // Shutdown-phase leak and console error emitted during pagehide when browser closes after step 4.
  const shutdownRunId = `sd-${randomUUID().slice(0, 6)}`
  await assert.rejects(
    () =>
      runVerifyRealRun({
        rootDir: REPO_ROOT,
        runId: shutdownRunId,
        headless: true,
        log: () => {},
        fixtureHtml: ({ title, marker }) =>
          `<!doctype html><meta charset="utf-8"><title>${title}</title><link rel="icon" href="/favicon.ico"><h1>${title}</h1><p>${marker}</p><script>window.addEventListener('pagehide', () => { console.error('shutdown-pagehide-error'); navigator.sendBeacon('https://shutdown-leak.invalid/bye', '1'); });</script>`
      }),
    (error) => {
      assert.match(error.message, /shutdown-leak\.invalid/)
      assert.match(error.message, /shutdown-pagehide-error/)
      return true
    }
  )
  assert.equal(existsSync(path.join(TMP_TEST_ROOT, shutdownRunId)), false)

  // Let the extension SW settle before returning context; close context on failure to prevent leaks.
  const delayedReturnLauncher = {
    async launchPersistentContext(userDataDir, options) {
      const context = await chromium.launchPersistentContext(userDataDir, options)
      try {
        const sw =
          context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 15_000 }))
        await sw.evaluate(() => true)
        return context
      } catch (error) {
        try {
          await context.close()
        } catch (closeError) {
          throw new Error(
            `${error instanceof Error ? error.message : String(error)} (context close failed: ${closeError instanceof Error ? closeError.message : String(closeError)})`,
            { cause: error }
          )
        }
        throw error
      }
    }
  }

  const runWithPatchedSwLoader = async (prefix, runPrefix, injectedLine, expectedError) => {
    await mkdir(TMP_TEST_ROOT, { recursive: true })
    const workDir = await mkdtemp(path.join(TMP_TEST_ROOT, prefix))
    try {
      const patchedDist = path.join(workDir, 'dist')
      await cp(path.join(REPO_ROOT, 'dist'), patchedDist, { recursive: true })
      const loaderPath = path.join(patchedDist, 'service-worker-loader.js')
      await writeFile(loaderPath, `${injectedLine}\n${await readFile(loaderPath, 'utf8')}`, 'utf8')
      const runId = `${runPrefix}-${randomUUID().slice(0, 6)}`
      await assert.rejects(
        () =>
          runVerifyRealRun({
            rootDir: REPO_ROOT,
            distDir: patchedDist,
            runId,
            headless: true,
            chromiumLauncher: delayedReturnLauncher,
            log: () => {}
          }),
        expectedError
      )
      assert.equal(existsSync(path.join(TMP_TEST_ROOT, runId)), false)
    } finally {
      await cleanupIsolatedRunDir(workDir)
    }
  }

  // Startup-window-only SW console.error fired before launchPersistentContext returns (0 runtime errors later).
  await runWithPatchedSwLoader(
    'se-',
    'sw',
    "console.error('startup-window-only-sw-error');",
    /startup-window-only-sw-error/
  )

  // Startup-window outbound request to update.citrolabs.ai must be audited and rejected (no bypass blind spot).
  await runWithPatchedSwLoader(
    'sc-',
    'ci',
    "fetch('https://update.citrolabs.ai/ext-startup-audit-leak').catch(() => {});",
    (error) => {
      assert.match(error.message, /Unexpected outbound network request/)
      assert.match(error.message, /update\.citrolabs\.ai\/ext-startup-audit-leak/)
      return true
    }
  )

  // Missing Chromium netlog file must fail the run rather than silently passing as 0 outbound requests.
  const missingNetLogRunId = `nl-${randomUUID().slice(0, 6)}`
  await assert.rejects(
    () =>
      runVerifyRealRun({
        rootDir: REPO_ROOT,
        runId: missingNetLogRunId,
        headless: true,
        log: () => {},
        chromiumLauncher: {
          launchPersistentContext(userDataDir, options) {
            return chromium.launchPersistentContext(userDataDir, {
              ...options,
              args: options.args.filter((arg) => !arg.startsWith('--log-net-log='))
            })
          }
        }
      }),
    /Chromium netlog missing/
  )
  assert.equal(existsSync(path.join(TMP_TEST_ROOT, missingNetLogRunId)), false)
})

test('runVerifyRealRun awaits close-phase new service worker installs before final judgment', async () => {
  const closeSwRunId = `cs-${randomUUID().slice(0, 6)}`
  let rejectEvaluate = null
  let fixtureCloseHooked = false
  const closePhaseInjector = {
    async launchPersistentContext(userDataDir, options) {
      const context = await chromium.launchPersistentContext(userDataDir, options)
      const swListeners = []
      const origOn = context.on.bind(context)
      context.on = (event, handler) => {
        if (event === 'serviceworker') swListeners.push(handler)
        return origOn(event, handler)
      }
      const origClose = context.close.bind(context)
      context.close = async () => {
        const lateWorker = createFakeWorker({
          url: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/close-phase-late-sw.js',
          onEvaluate: () =>
            new Promise((_, reject) => {
              rejectEvaluate = reject
            })
        })
        for (const listener of swListeners) listener(lateWorker)
        return origClose()
      }
      return context
    }
  }

  await assert.rejects(
    () =>
      runVerifyRealRun({
        rootDir: REPO_ROOT,
        runId: closeSwRunId,
        headless: true,
        chromiumLauncher: closePhaseInjector,
        onFixtureRequest(req) {
          if (!fixtureCloseHooked && req.socket?.server) {
            fixtureCloseHooked = true
            req.socket.server.once('close', () => {
              setImmediate(() => rejectEvaluate?.(new Error('close-phase-late-sw-install-failed')))
            })
          }
          return false
        },
        log: () => {}
      }),
    /close-phase-late-sw-install-failed/
  )
  assert.equal(existsSync(path.join(TMP_TEST_ROOT, closeSwRunId)), false)
})

test('startLocalOutboundBlockingProxy reports unexpected socket errors without crashing via uncaughtException', async () => {
  const proxyErrors = []
  const proxy = await startLocalOutboundBlockingProxy({
    onError: (detail) => proxyErrors.push(detail)
  })
  let serverSocket = null
  let allowExpectedClientDisconnect = false
  let client = null
  const serverSocketReady = new Promise((resolve, reject) => {
    proxy.server.once('connection', (socket) => {
      serverSocket = socket
      resolve(socket)
    })
    client = createConnection({ host: '127.0.0.1', port: proxy.port })
    client.on('error', (error) => {
      if (allowExpectedClientDisconnect) return
      reject(error)
    })
  })

  try {
    const socket = await serverSocketReady
    allowExpectedClientDisconnect = true
    const simulatedError = Object.assign(new Error('simulated-proxy-socket-failure'), {
      code: 'ETIMEDOUT'
    })
    socket.emit('error', simulatedError)
    assert.equal(socket.destroyed, true, 'Unexpected socket error must destroy the proxy socket')
    assert.ok(
      proxyErrors.some((msg) => msg.includes('simulated-proxy-socket-failure')),
      `Expected onError to capture unexpected socket error, got: ${JSON.stringify(proxyErrors)}`
    )
  } finally {
    allowExpectedClientDisconnect = true
    client?.destroy()
    serverSocket?.destroy()
    await proxy.close()
  }
})

test('service worker error monitor surfaces install, late-SW install, collection failures and exited-SW errors', async () => {
  const { createServiceWorkerErrorMonitor } = await import('./verify-real-run.mjs')

  // 1. Initial SW install failure must be recorded, never swallowed.
  const installErrors = []
  const installMonitor = createServiceWorkerErrorMonitor(installErrors)
  const failingInitSw = createFakeWorker({
    onEvaluate: async () => {
      throw new Error('sw-install-denied')
    }
  })
  installMonitor.attachWorker(failingInitSw)
  await installMonitor.collect({ serviceWorkers: () => [failingInitSw] })
  assert.ok(installErrors.some((msg) => msg.includes('sw-install-denied')))

  // 2. Late/restarted SW install failure and collection failure must both be recorded.
  const lateErrors = []
  const lateMonitor = createServiceWorkerErrorMonitor(lateErrors)
  let evalCalls = 0
  const failingCollectSw = createFakeWorker({
    onEvaluate: async () => {
      evalCalls += 1
      if (evalCalls === 1) return undefined
      throw new Error('sw-collect-crashed')
    }
  })
  const failingLateSw = createFakeWorker({
    url: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/restarted.js',
    onEvaluate: async () => {
      throw new Error('late-sw-install-boom')
    }
  })
  lateMonitor.attachWorker(failingCollectSw)
  lateMonitor.attachWorker(failingLateSw)
  await lateMonitor.collect({ serviceWorkers: () => [failingCollectSw] })
  assert.ok(lateErrors.some((msg) => msg.includes('sw-collect-crashed')))
  assert.ok(lateErrors.some((msg) => msg.includes('late-sw-install-boom')))

  // 3. Error emitted by an SW that exits before collect() must still be captured live via console.
  const exitedErrors = []
  const exitedMonitor = createServiceWorkerErrorMonitor(exitedErrors)
  const exitedSw = createFakeWorker({
    onEvaluate: async (fn, arg) => {
      if (typeof arg === 'string') return undefined
      return { installed: true, errors: [] }
    }
  })
  exitedMonitor.attachWorker(exitedSw)
  exitedSw.emit('console', {
    type: () => 'error',
    text: () => '__CURATOR_VERIFY_SW_ERROR__:1:service-worker unhandledrejection: exited-before-collect'
  })
  exitedSw.emit('close')
  await exitedMonitor.collect({ serviceWorkers: () => [] })
  assert.deepEqual(exitedErrors, ['service-worker unhandledrejection: exited-before-collect'])

  // 4. Independent SW detach/destroy, malformed CDP JSON, and silent hang must all fail promptly without hanging.
  const cdpErrors = []
  const cdpMonitor = createServiceWorkerErrorMonitor(cdpErrors, { cdpCommandTimeoutMs: 120 })
  const cdpListeners = new Map()
  const fakeCdp = {
    on(event, handler) {
      if (!cdpListeners.has(event)) cdpListeners.set(event, new Set())
      cdpListeners.get(event).add(handler)
    },
    emit(event, payload) {
      for (const handler of cdpListeners.get(event) ?? []) handler(payload)
    },
    async send(method, params) {
      if (method === 'Target.setDiscoverTargets') return {}
      if (method === 'Target.getTargets') {
        return {
          targetInfos: [
            { targetId: 'sw-detach', type: 'service_worker', url: 'chrome-extension://id/detach.js' },
            { targetId: 'sw-badjson', type: 'service_worker', url: 'chrome-extension://id/bad.js' },
            { targetId: 'sw-timeout', type: 'service_worker', url: 'chrome-extension://id/hang.js' }
          ]
        }
      }
      if (method === 'Target.attachToTarget') return { sessionId: `sess-${params.targetId}` }
      if (method === 'Target.sendMessageToTarget') {
        if (params.sessionId === 'sess-sw-detach') {
          setImmediate(() => {
            fakeCdp.emit('Target.detachedFromTarget', { sessionId: 'sess-sw-detach', targetId: 'sw-detach' })
            fakeCdp.emit('Target.targetDestroyed', { targetId: 'sw-detach' })
          })
        } else if (params.sessionId === 'sess-sw-badjson') {
          setImmediate(() => {
            fakeCdp.emit('Target.receivedMessageFromTarget', { sessionId: 'sess-sw-badjson', message: '{invalid-json' })
          })
        }
        return {}
      }
      return {}
    }
  }
  const fakeContext = { browser: () => ({ once: () => {}, newBrowserCDPSession: async () => fakeCdp }) }
  const attachOutcome = await Promise.race([
    cdpMonitor.attachBrowserCdp(fakeContext, { isClosing: () => false }).then(() => 'settled'),
    new Promise((resolve) => setTimeout(() => resolve('hung'), 1000))
  ])
  assert.equal(attachOutcome, 'settled', 'CDP attach must not hang when SW target detaches, emits bad JSON, or stalls')
  assert.ok(cdpErrors.some((msg) => msg.includes('Target detached') || msg.includes('Target destroyed')))
  assert.ok(cdpErrors.some((msg) => msg.includes('protocol parse failed')))
  assert.ok(cdpErrors.some((msg) => msg.includes('timed out')))
})

test('verify-real-run CLI exits non-zero on failure in a real child process', async () => {
  const cliScript = path.join(REPO_ROOT, 'scripts', 'verify-real-run.mjs')
  const invalidPathResult = await runNodeCaptured([cliScript], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      [EGO_LITE_ENV_KEY]: path.join(TMP_TEST_ROOT, 'missing-ego-cli.exe')
    }
  })
  assert.notEqual(invalidPathResult.code, 0)
  assert.match(invalidPathResult.stderr, /\[verify-real-run\] failed:/)
  assert.match(invalidPathResult.stderr, /Invalid EGO_LITE_EXECUTABLE/)

  const emptyPathResult = await runNodeCaptured([cliScript], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      [EGO_LITE_ENV_KEY]: ''
    }
  })
  assert.notEqual(emptyPathResult.code, 0)
  assert.match(emptyPathResult.stderr, /Invalid EGO_LITE_EXECUTABLE/)
})

test('runVerifyRealRun supports concurrent runs against the same read-only dist/ with zero interference', async () => {
  const runIdA = `ca-${process.pid.toString(36)}-${randomUUID().slice(0, 6)}`
  const runIdB = `cb-${process.pid.toString(36)}-${randomUUID().slice(0, 6)}`

  const [resultA, resultB] = await Promise.all([
    runVerifyRealRun({ rootDir: REPO_ROOT, runId: runIdA, headless: true, log: () => {} }),
    runVerifyRealRun({ rootDir: REPO_ROOT, runId: runIdB, headless: true, log: () => {} })
  ])

  assert.equal(resultA.ok, true)
  assert.equal(resultB.ok, true)
  assert.notEqual(resultA.runDir, resultB.runDir)
  assert.notEqual(resultA.fixturePort, resultB.fixturePort)
  assert.notEqual(resultA.marker, resultB.marker)
  assert.deepEqual(resultA.outboundRequests, [])
  assert.deepEqual(resultB.outboundRequests, [])
  assert.deepEqual(resultA.runtimeErrors, [])
  assert.deepEqual(resultB.runtimeErrors, [])
  assert.equal(existsSync(resultA.runDir), false)
  assert.equal(existsSync(resultB.runDir), false)
})

test('runVerifyRealRun never scans or reads .cindy-worktrees/ sentinel files', async () => {
  await mkdir(TMP_TEST_ROOT, { recursive: true })
  const fixtureRoot = await mkdtemp(path.join(TMP_TEST_ROOT, 'ws-'))
  const linkedDist = path.join(fixtureRoot, 'dist')
  const sentinelDir = path.join(fixtureRoot, '.cindy-worktrees', '_real-run-sentinel')
  const sentinelFile = path.join(sentinelDir, 'poison.verify.test.mjs')
  const probeScript = path.join(fixtureRoot, 'probe.mjs')
  const reportFile = path.join(fixtureRoot, 'report.json')
  const sentinelRunId = `st-${randomUUID().slice(0, 6)}`
  let primaryError = null

  try {
    await mkdir(sentinelDir, { recursive: true })
    await writeFile(sentinelFile, "throw new Error('sentinel must never be read')\n", 'utf8')
    await symlink(
      path.join(REPO_ROOT, 'dist'),
      linkedDist,
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    const realRunModuleUrl = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'verify-real-run.mjs')).href
    await writeFile(
      probeScript,
      [
        "import fs from 'node:fs'",
        "import fsPromises from 'node:fs/promises'",
        "import { syncBuiltinESMExports } from 'node:module'",
        "import path from 'node:path'",
        `const fixtureRoot = ${JSON.stringify(fixtureRoot)}`,
        'let totalFsCalls = 0',
        'const touchedSentinelPaths = []',
        'const recordIfSentinel = (target) => {',
        '  totalFsCalls += 1',
        "  if (typeof target !== 'string') return",
        '  const rel = path.relative(fixtureRoot, path.resolve(target)).split(path.sep).join("/")',
        "  if (rel.startsWith('.cindy-worktrees/') || rel === '.cindy-worktrees') {",
        '    touchedSentinelPaths.push(rel)',
        '  }',
        '}',
        'for (const name of ["readFileSync", "readdirSync", "statSync", "lstatSync", "existsSync"]) {',
        '  const original = fs[name]',
        '  fs[name] = function wrapped(target, ...rest) {',
        '    recordIfSentinel(target)',
        '    return original.call(this, target, ...rest)',
        '  }',
        '}',
        'for (const name of ["readFile", "readdir", "stat", "lstat", "open"]) {',
        '  const original = fsPromises[name]',
        '  fsPromises[name] = function wrapped(target, ...rest) {',
        '    recordIfSentinel(target)',
        '    return original.call(this, target, ...rest)',
        '  }',
        '}',
        'syncBuiltinESMExports()',
        `const { runVerifyRealRun } = await import(${JSON.stringify(realRunModuleUrl)})`,
        `const result = await runVerifyRealRun({ rootDir: fixtureRoot, runId: ${JSON.stringify(sentinelRunId)}, headless: true, log: () => {} })`,
        `await fsPromises.writeFile(${JSON.stringify(reportFile)}, JSON.stringify({`,
        '  ok: result.ok,',
        '  runDirExists: fs.existsSync(result.runDir),',
        '  totalFsCalls,',
        '  touchedSentinelPaths',
        '}), "utf8")'
      ].join('\n'),
      'utf8'
    )

    const child = await runNodeCaptured([probeScript], {
      cwd: fixtureRoot,
      env: process.env
    })
    assert.equal(
      child.code,
      0,
      `Sentinel-instrumented verify-real-run child must exit 0:\n${child.stdout}\n${child.stderr}`
    )

    const report = JSON.parse(await readFile(reportFile, 'utf8'))
    assert.equal(report.ok, true)
    assert.equal(report.runDirExists, false)
    assert.ok(report.totalFsCalls > 0, 'Expected fs instrumentation to observe real-run file checks')
    assert.deepEqual(report.touchedSentinelPaths, [])
    assert.equal(
      toPosixRelative(fixtureRoot, sentinelFile),
      '.cindy-worktrees/_real-run-sentinel/poison.verify.test.mjs'
    )
  } catch (error) {
    primaryError = error
    throw error
  } finally {
    const cleanupErrors = []
    let linkRemoved = false
    try {
      await removeDirectoryLinkStrict(linkedDist)
      linkRemoved = true
    } catch (error) {
      cleanupErrors.push(`unlink ${linkedDist}: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (linkRemoved) {
      try {
        await cleanupIsolatedRunDir(fixtureRoot)
      } catch (error) {
        cleanupErrors.push(`remove ${fixtureRoot}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (cleanupErrors.length > 0) {
      const detail = cleanupErrors.join('; ')
      if (!primaryError) throw new Error(`Sentinel test cleanup failed: ${detail}`)
      throw new Error(
        `${primaryError instanceof Error ? primaryError.message : String(primaryError)} (cleanup also failed: ${detail})`,
        { cause: primaryError }
      )
    }
  }
})
