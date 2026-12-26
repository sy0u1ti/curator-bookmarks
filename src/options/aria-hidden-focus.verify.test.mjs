import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, request as httpRequest } from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { build } from 'esbuild'
import {
  cleanupIsolatedRunDir,
  createExclusiveIsolatedDir,
  createIsolatedRunId
} from '../testing/isolated-browser.mjs'
import {
  assertZeroExternalNetworkRequests,
  createBlockingAuditProxy,
  createIsolatedRunSession,
  isRegularFile,
  resolveBrowserLaunchOptions,
  resolveDistDir,
  STRICT_HOST_RESOLVER_RULES
} from './aria-hidden-focus-harness.mjs'

const REPO_ROOT = process.cwd()

const a11yBundle = await build({
  entryPoints: ['src/options/components/folder-picker-a11y.ts'],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node'
})
const a11y = await import(
  `data:text/javascript;base64,${Buffer.from(a11yBundle.outputFiles[0].text).toString('base64')}`
)

async function closeServerChecked(server) {
  if (!server || !server.listening) return
  server.closeAllConnections?.()
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()))
  })
}

async function withExclusiveScratchDir(prefix, fn, { cleanup = cleanupIsolatedRunDir } = {}) {
  const scratchDir = await createExclusiveIsolatedDir(REPO_ROOT, createIsolatedRunId(prefix))
  const errors = []
  let result
  try {
    result = await fn(scratchDir)
  } catch (error) {
    errors.push(error)
  } finally {
    try {
      await cleanup(scratchDir)
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length > 1) throw new AggregateError(errors, errors.map((error) => (error instanceof Error ? error.message : String(error))).join(' | '))
  if (errors.length === 1) throw errors[0]
  return result
}

test('withExclusiveScratchDir surfaces cleanup failures after success and after failure', async () => {
  const eacces = Object.assign(new Error('simulated EACCES cleanup'), { code: 'EACCES' })
  const failingCleanup = async (dir) => {
    await cleanupIsolatedRunDir(dir)
    throw eacces
  }

  assert.equal(await withExclusiveScratchDir('ahf-scratch-ok', async () => 'value'), 'value')
  await assert.rejects(
    () => withExclusiveScratchDir('ahf-scratch-clean', async () => 'value', { cleanup: failingCleanup }),
    (error) => error === eacces
  )

  const primary = new Error('simulated body failure')
  await assert.rejects(
    () => withExclusiveScratchDir('ahf-scratch-body', async () => { throw primary }),
    (error) => error === primary
  )
  await assert.rejects(
    () => withExclusiveScratchDir('ahf-scratch-both', async () => { throw primary }, { cleanup: failingCleanup }),
    (error) => error instanceof AggregateError && error.errors[0] === primary && error.errors[1] === eacces
  )
})

test('countDirectFolderPickerMatches counts only direct matches and excludes ancestor-only path carriers', () => {
  const options = [
    { id: '', title: '全部书签', path: '不限制来源文件夹', folder: { id: '', title: '全部书签', path: '不限制来源文件夹' } },
    { id: '1', title: 'Bar', path: 'Bar', folder: { id: '1', title: 'Bar', path: 'Bar' } },
    { id: '2', title: 'Group', path: 'Bar / Group', folder: { id: '2', title: 'Group', path: 'Bar / Group' } },
    { id: '3', title: 'Needle', path: 'Bar / Group / Needle', folder: { id: '3', title: 'Needle', path: 'Bar / Group / Needle' } }
  ]

  assert.equal(a11y.countDirectFolderPickerMatches(options, 'needle'), 1)
  assert.equal(a11y.countDirectFolderPickerMatches(options, '  NEEDLE  '), 1)
  assert.equal(a11y.countDirectFolderPickerMatches(options, 'group'), 2)
  assert.equal(a11y.countDirectFolderPickerMatches(options, ''), 0)
  assert.equal(a11y.formatPickerSrFilterResults(1), '找到 1 个匹配的文件夹')
  assert.equal(
    a11y.formatPickerOptionDisabledAria('Bar / Needle', a11y.T06_PICKER_OPTION_DISABLED_REASON_BUSY),
    'Bar / Needle（不可选：检测或移动操作正在进行）'
  )
})

test('resolveBrowserLaunchOptions rejects empty, whitespace, missing, and directory paths as non-files even with CI fallback toggles', async () => {
  const probed = []
  const pathExists = (target) => {
    probed.push(target)
    return false
  }

  for (const invalidValue of ['', '   ', '\t\n']) {
    probed.length = 0
    assert.throws(
      () => resolveBrowserLaunchOptions({
        env: {
          EGO_LITE_EXECUTABLE: invalidValue,
          GITHUB_ACTIONS: 'true',
          CURATOR_ALLOW_CHROMIUM_FALLBACK: '1'
        },
        pathExists
      }),
      /Invalid EGO_LITE_EXECUTABLE/
    )
    assert.deepEqual(probed, [], 'empty/whitespace explicit env must fail before probing any path')
  }

  probed.length = 0
  assert.throws(
    () => resolveBrowserLaunchOptions({
      env: {
        EGO_LITE_EXECUTABLE: '/definitely/missing/ego-lite',
        GITHUB_ACTIONS: 'true',
        CURATOR_ALLOW_CHROMIUM_FALLBACK: '1'
      },
      pathExists
    }),
    /Invalid EGO_LITE_EXECUTABLE/
  )
  assert.deepEqual(probed, ['/definitely/missing/ego-lite'])

  // Directory paths must fail regular-file check even with both CI toggles enabled.
  assert.equal(isRegularFile('.'), false)
  assert.equal(isRegularFile(REPO_ROOT), false)
  for (const dirCandidate of ['.', REPO_ROOT]) {
    assert.throws(
      () => resolveBrowserLaunchOptions({
        env: {
          EGO_LITE_EXECUTABLE: dirCandidate,
          GITHUB_ACTIONS: 'true',
          CURATOR_ALLOW_CHROMIUM_FALLBACK: '1'
        }
      }),
      /Invalid EGO_LITE_EXECUTABLE/
    )
  }

  // A directory at a standard location is rejected on every platform; the fake file system never reads the host.
  for (const { platform, env, homeDir, pathApi } of [
    { platform: 'win32', env: { LOCALAPPDATA: 'C:\\fixture' }, homeDir: 'C:\\fixture', pathApi: path.win32 },
    { platform: 'linux', env: { PATH: '/fixture/bin', HOME: '/fixture' }, homeDir: '/fixture', pathApi: path.posix },
    { platform: 'darwin', env: { PATH: '/fixture/bin', HOME: '/fixture' }, homeDir: '/fixture', pathApi: path.posix }
  ]) {
    const candidate = platform === 'win32'
      ? pathApi.join('C:\\fixture', 'Citro Labs', 'ego lite', 'Application', 'ego.exe')
      : pathApi.join('/fixture', 'bin', 'ego-lite')
    const entries = new Map([[candidate, 'directory']])
    const seen = []
    const readEntry = (target) => {
      seen.push(target)
      return entries.get(target) === 'file'
    }
    assert.throws(
      () => resolveBrowserLaunchOptions({ env, platform, homeDir, pathExists: readEntry }),
      /Ego Lite executable not found/
    )
    assert.ok(seen.includes(candidate), `${platform}: the directory candidate must be probed`)
    entries.set(candidate, 'file')
    assert.equal(
      resolveBrowserLaunchOptions({ env, platform, homeDir, pathExists: readEntry }).executablePath,
      candidate
    )
  }

  // The same rule against a real directory: only fixture paths touch the disk, so an installed Ego Lite cannot leak in.
  await withExclusiveScratchDir('ahf-probe-dir', async (scratchDir) => {
    const fakeDirAsExe = process.platform === 'win32'
      ? path.join(scratchDir, 'Citro Labs', 'ego lite', 'Application', 'ego.exe')
      : path.join(scratchDir, 'bin', 'ego-lite')
    const env = process.platform === 'win32'
      ? { LOCALAPPDATA: scratchDir }
      : { PATH: path.join(scratchDir, 'bin'), HOME: scratchDir }
    await mkdir(fakeDirAsExe, { recursive: true })
    assert.equal(isRegularFile(fakeDirAsExe), false)

    const fixtureProbes = []
    const probeFixtureOnly = (target) => {
      if (!target.startsWith(scratchDir + path.sep)) return false
      fixtureProbes.push(target)
      return isRegularFile(target)
    }
    const resolveFixture = () => resolveBrowserLaunchOptions({ env, homeDir: scratchDir, pathExists: probeFixtureOnly })
    assert.throws(resolveFixture, /Ego Lite executable not found/)
    assert.ok(fixtureProbes.includes(fakeDirAsExe), 'the real directory candidate must be probed')

    await rm(fakeDirAsExe, { recursive: true })
    await writeFile(fakeDirAsExe, '')
    assert.equal(resolveFixture().executablePath, fakeDirAsExe)

    // Directory explicit path must fail BEFORE creating any temp directory inside session root.
    const dirFailSession = createIsolatedRunSession({
      repoRoot: scratchDir,
      prefix: 'never-created-dir-exe',
      env: {
        EGO_LITE_EXECUTABLE: '.',
        GITHUB_ACTIONS: 'true',
        CURATOR_ALLOW_CHROMIUM_FALLBACK: '1'
      },
      createFixtureServer: () => {
        throw new Error('should not create fixture server for directory executable')
      }
    })
    await assert.rejects(() => dirFailSession(async () => {}), /Invalid EGO_LITE_EXECUTABLE/)
    assert.equal(existsSync(path.join(scratchDir, '.tmp-test')), false)
  })
})

test('resolveBrowserLaunchOptions probes standard paths only when unset and gates Chromium fallback strictly on CI flags', () => {
  const logs = []
  const ciFallback = resolveBrowserLaunchOptions({
    env: {
      GITHUB_ACTIONS: 'true',
      CURATOR_ALLOW_CHROMIUM_FALLBACK: '1'
    },
    platform: 'linux',
    pathExists: () => false,
    logger: (message) => logs.push(message)
  })
  assert.equal(ciFallback.launchOptions.channel, 'chromium')
  assert.equal(ciFallback.engine, 'chromium-fallback')
  assert.equal(logs.length, 1)
  assert.match(logs[0], /Chromium/)
  assert.match(logs[0], /ego-lite/)

  assert.throws(
    () => resolveBrowserLaunchOptions({
      env: { GITHUB_ACTIONS: 'true' },
      platform: 'linux',
      pathExists: () => false
    }),
    /Ego Lite executable not found/
  )

  assert.throws(
    () => resolveBrowserLaunchOptions({
      env: { CURATOR_ALLOW_CHROMIUM_FALLBACK: '1' },
      platform: 'linux',
      pathExists: () => false
    }),
    /Ego Lite executable not found/
  )

  const winStandard = resolveBrowserLaunchOptions({
    env: {
      ProgramFiles: 'C:\\Program Files',
      LOCALAPPDATA: 'C:\\Users\\Test\\AppData\\Local'
    },
    platform: 'win32',
    pathExists: (candidate) => candidate.includes('Program Files')
  })
  assert.equal(winStandard.engine, 'ego-lite')
  assert.equal(winStandard.source, 'probed')
  assert.ok(winStandard.executablePath.endsWith(path.win32.join('Citro Labs', 'ego lite', 'Application', 'ego.exe')))
})

test('withExclusiveScratchDir keeps falsy thrown values as the primary error', async () => {
  const eacces = Object.assign(new Error('simulated EACCES cleanup'), { code: 'EACCES' })
  const failingCleanup = async (dir) => {
    await cleanupIsolatedRunDir(dir)
    throw eacces
  }
  for (const value of [null, undefined, false, 0, '']) {
    await assert.rejects(
      () => withExclusiveScratchDir('ahf-falsy', async () => { throw value }),
      (error) => Object.is(error, value)
    )
  }
  for (const value of [null, undefined]) {
    await assert.rejects(
      () => withExclusiveScratchDir('ahf-falsy-both', async () => { throw value }, { cleanup: failingCleanup }),
      (error) => error instanceof AggregateError && error.errors.length === 2 &&
        Object.is(error.errors[0], value) && error.errors[1] === eacces
    )
  }
})

test('createIsolatedRunSession fails with falsy values thrown before the browser starts', async () => {
  await withExclusiveScratchDir('ahf-falsy-session', async (scratchRoot) => {
    for (const value of [null, undefined, false, 0, '']) {
      const session = createIsolatedRunSession({
        repoRoot: scratchRoot,
        prefix: 'falsy',
        resolveBrowser: () => ({ engine: 'ego-lite', executablePath: '/mock/ego', launchOptions: { executablePath: '/mock/ego' } }),
        prepareExtensionDir: async () => { throw value },
        launchBrowser: async () => { throw new Error('must not launch') }
      })
      await assert.rejects(() => session(async () => {}), (error) => Object.is(error, value))
    }
    assert.deepEqual(readdirSync(path.join(scratchRoot, '.tmp-test')), [])
  })
})

test('resolveDistDir honours CURATOR_DIST_DIR and defaults to dist', () => {
  assert.equal(resolveDistDir(REPO_ROOT, {}), path.join(REPO_ROOT, 'dist'))
  assert.equal(resolveDistDir(REPO_ROOT, { CURATOR_DIST_DIR: 'other-dist' }), path.join(REPO_ROOT, 'other-dist'))
})

test('sessions stay headless by default when CURATOR_HEADLESS is unset', async () => {
  await withExclusiveScratchDir('ahf-headless', async (scratchRoot) => {
    const launches = []
    const session = createIsolatedRunSession({
      repoRoot: scratchRoot,
      prefix: 'headless-default',
      env: { EGO_LITE_EXECUTABLE: process.execPath },
      prepareExtensionDir: async ({ extensionDir }) => {
        await mkdir(extensionDir, { recursive: true })
        await writeFile(path.join(extensionDir, 'manifest.json'), '{}')
      },
      chromiumLauncher: {
        launchPersistentContext: async (_profileDir, options) => {
          launches.push(options.headless)
          throw new Error('memory launcher stops here')
        }
      }
    })
    await assert.rejects(() => session(async () => {}), /memory launcher stops here/)
    assert.deepEqual(launches, [true])
  })
})

test('blocking audit proxy allows only fixture port, attaches socket error handlers before writes, reports ETIMEDOUT, and has zero teardown exemptions', async () => {
  let fixture = null
  let proxy = null
  let primaryError = null
  const cleanupErrors = []
  const loggedErrors = []
  const reportedErrors = []

  try {
    fixture = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(`fixture:${req.url}`)
    })
    await new Promise((resolve, reject) => {
      fixture.once('error', reject)
      fixture.listen(0, '127.0.0.1', () => {
        fixture.off('error', reject)
        resolve()
      })
    })
    const fixturePort = fixture.address().port
    proxy = createBlockingAuditProxy({
      allowedHost: 'options-focus.example.net',
      allowedPort: fixturePort,
      onError: (detail) => reportedErrors.push(detail),
      logger: (detail) => loggedErrors.push(detail)
    })
    const proxyPort = await proxy.listen()

    assert.equal(
      STRICT_HOST_RESOLVER_RULES,
      'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'
    )

    const sendViaProxy = (targetUrl) =>
      new Promise((resolve, reject) => {
        const req = httpRequest(
          {
            host: '127.0.0.1',
            port: proxyPort,
            method: 'GET',
            path: targetUrl,
            headers: { host: new URL(targetUrl).host }
          },
          (res) => {
            let body = ''
            res.setEncoding('utf8')
            res.on('data', (chunk) => { body += chunk })
            res.on('end', () => resolve({ status: res.statusCode, body }))
          }
        )
        req.on('error', reject)
        req.end()
      })

    const allowedRes = await sendViaProxy(`http://options-focus.example.net:${fixturePort}/ok`)
    assert.equal(allowedRes.status, 200)
    assert.equal(allowedRes.body, 'fixture:/ok')
    assert.equal(proxy.blockedRequests.length, 0)
    assertZeroExternalNetworkRequests(proxy.blockedRequests)

    const externalHttpRes = await sendViaProxy('http://external.example.org/leak')
    assert.equal(externalHttpRes.status, 403)

    const wrongPortRes = await sendViaProxy(`http://127.0.0.1:${fixturePort + 1}/wrong-port`)
    assert.equal(wrongPortRes.status, 403)

    // Verify rejected CONNECT and UPGRADE sockets attach an error listener BEFORE any response write.
    const writeListenerChecks = []
    for (const eventName of ['connect', 'upgrade']) {
      proxy.server.prependListener(eventName, (_req, socket) => {
        const originalWrite = socket.write.bind(socket)
        const originalEnd = socket.end.bind(socket)
        socket.write = (...args) => {
          writeListenerChecks.push({ eventName, listenersBeforeWrite: socket.listenerCount('error') })
          return originalWrite(...args)
        }
        socket.end = (...args) => {
          writeListenerChecks.push({ eventName, listenersBeforeWrite: socket.listenerCount('error') })
          return originalEnd(...args)
        }
      })
    }

    const connectStatus = await new Promise((resolve, reject) => {
      const socket = net.connect(proxyPort, '127.0.0.1', () => {
        socket.write('CONNECT models.dev:443 HTTP/1.1\r\nHost: models.dev:443\r\n\r\n')
      })
      let data = ''
      socket.setEncoding('utf8')
      socket.on('data', (chunk) => { data += chunk })
      socket.on('end', () => resolve(data))
      socket.on('error', reject)
    })
    assert.match(connectStatus, /^HTTP\/1\.1 403 Forbidden/)

    const upgradeStatus = await new Promise((resolve, reject) => {
      const socket = net.connect(proxyPort, '127.0.0.1', () => {
        socket.write(
          'GET http://external.example.org/ws HTTP/1.1\r\n' +
          'Host: external.example.org\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
          'Sec-WebSocket-Version: 13\r\n\r\n'
        )
      })
      let data = ''
      socket.setEncoding('utf8')
      socket.on('data', (chunk) => { data += chunk })
      socket.on('end', () => resolve(data))
      socket.on('error', reject)
    })
    assert.match(upgradeStatus, /^HTTP\/1\.1 403 Forbidden/)

    assert.ok(writeListenerChecks.length >= 2, 'must observe writes on rejected CONNECT and UPGRADE sockets')
    for (const check of writeListenerChecks) {
      assert.ok(
        check.listenersBeforeWrite >= 1,
        `${check.eventName} socket must attach error listener before writing response`
      )
    }

    assert.equal(proxy.blockedRequests.length, 4)
    assert.throws(
      () => assertZeroExternalNetworkRequests(proxy.blockedRequests),
      /Zero external network requests allowed, detected 4/
    )

    // No teardown hostname exemption may ever exist: CONNECT update.citrolabs.ai:443 MUST always fail.
    const updateConnectEntry = [{ method: 'CONNECT', target: 'update.citrolabs.ai:443', protocol: 'connect' }]
    assert.throws(
      () => assertZeroExternalNetworkRequests(updateConnectEntry),
      /Zero external network requests allowed, detected 1/
    )

    // ETIMEDOUT on rejected CONNECT socket: destroy socket, log, and record in proxy.socketErrors without crashing.
    let capturedServerSocket = null
    let allowClientAbort = false
    let rawClient = null
    const serverSocketReady = new Promise((resolve, reject) => {
      proxy.server.once('connection', (socket) => {
        capturedServerSocket = socket
        resolve(socket)
      })
      rawClient = net.connect(proxyPort, '127.0.0.1')
      rawClient.on('error', (error) => {
        if (!allowClientAbort) reject(error)
      })
    })
    try {
      const serverSocket = await serverSocketReady
      allowClientAbort = true
      const timeoutError = Object.assign(new Error('simulated-proxy-etimedout'), { code: 'ETIMEDOUT' })
      serverSocket.emit('error', timeoutError)
      assert.equal(serverSocket.destroyed, true, 'ETIMEDOUT must destroy proxy socket')
      assert.ok(
        proxy.socketErrors.some((msg) => msg.includes('simulated-proxy-etimedout')),
        `proxy.socketErrors must record ETIMEDOUT: ${JSON.stringify(proxy.socketErrors)}`
      )
      assert.ok(
        reportedErrors.some((msg) => msg.includes('simulated-proxy-etimedout')),
        `onError must receive ETIMEDOUT: ${JSON.stringify(reportedErrors)}`
      )
      assert.ok(
        loggedErrors.some((msg) => msg.includes('simulated-proxy-etimedout')),
        `logger must log ETIMEDOUT: ${JSON.stringify(loggedErrors)}`
      )
    } finally {
      allowClientAbort = true
      rawClient?.destroy()
      capturedServerSocket?.destroy()
    }
  } catch (error) {
    primaryError = error
  } finally {
    if (proxy) {
      try {
        await proxy.close()
      } catch (error) {
        cleanupErrors.push(error)
      }
    }
    if (fixture) {
      try {
        await closeServerChecked(fixture)
      } catch (error) {
        cleanupErrors.push(error)
      }
    }
  }

  if (primaryError && cleanupErrors.length > 0) {
    throw new AggregateError([primaryError, ...cleanupErrors], primaryError.message)
  }
  if (primaryError) throw primaryError
  if (cleanupErrors.length > 0) {
    throw new AggregateError(cleanupErrors, 'Proxy self-test cleanup failed')
  }
})

test('createIsolatedRunSession enforces exclusive dir ownership, preserves pre-existing sentinel dirs, and aggregates primary + socket + cleanup errors', async () => {
  await withExclusiveScratchDir('ahf-session-unit', async (scratchRoot) => {
    // 1. Pre-existing same-name run directory and sentinel file must NEVER be deleted on collision.
    const collidingRunId = 'colliding-sentinel-dir'
    const existingDir = path.join(scratchRoot, '.tmp-test', collidingRunId)
    const sentinelFile = path.join(existingDir, 'sentinel.txt')
    await mkdir(existingDir, { recursive: true })
    await writeFile(sentinelFile, 'keep-me-intact', 'utf8')

    const collidingSession = createIsolatedRunSession({
      repoRoot: scratchRoot,
      runId: collidingRunId,
      resolveBrowser: () => ({ engine: 'ego-lite', executablePath: '/mock/ego', launchOptions: { executablePath: '/mock/ego' } }),
      createFixtureServer: () => createServer((_, res) => res.end('ok')),
      launchBrowser: async () => {
        throw new Error('should not launch on directory collision')
      }
    })
    await assert.rejects(() => collidingSession(async () => {}), /Refusing to reuse existing isolated directory|EEXIST/)
    assert.equal(existsSync(existingDir), true, 'pre-existing directory must remain untouched')
    assert.equal(await readFile(sentinelFile, 'utf8'), 'keep-me-intact', 'sentinel file must remain intact')
    await rm(existingDir, { recursive: true, force: true })

    // 2. Failure after launch runs close + stop-server + rm independently and aggregates errors without swallowing.
    let capturedRunRoot = ''
    let serverClosed = false
    let contextCloseAttempted = false
    let dirRemoved = false

    const failingSession = createIsolatedRunSession({
      repoRoot: scratchRoot,
      prefix: 'cleanup-check',
      resolveBrowser: () => ({ engine: 'ego-lite', executablePath: '/mock/ego', launchOptions: { executablePath: '/mock/ego' } }),
      prepareExtensionDir: async ({ extensionDir }) => {
        await mkdir(extensionDir, { recursive: true })
      },
      createFixtureServer: () => {
        const srv = createServer((_, res) => res.end('ok'))
        srv.on('close', () => { serverClosed = true })
        return srv
      },
      launchBrowser: async () => ({
        context: {},
        async close() {
          contextCloseAttempted = true
          throw new Error('simulated close error')
        }
      }),
      removeDir: async (target) => {
        await rm(target, { recursive: true, force: true })
        dirRemoved = true
      }
    })

    let caughtError = null
    try {
      await failingSession(async ({ runRoot }) => {
        capturedRunRoot = runRoot
        assert.equal(existsSync(runRoot), true)
        throw new Error('simulated primary test failure')
      })
    } catch (error) {
      caughtError = error
    }

    assert.ok(caughtError instanceof AggregateError, 'must surface both primary and cleanup errors via AggregateError')
    assert.equal(caughtError.errors.length, 2)
    assert.match(caughtError.errors[0].message, /simulated primary test failure/)
    assert.match(caughtError.errors[1].message, /simulated close error/)
    assert.equal(contextCloseAttempted, true)
    assert.equal(serverClosed, true)
    assert.equal(dirRemoved, true)
    assert.equal(existsSync(capturedRunRoot), false)

    // 3. Unexpected proxy ETIMEDOUT socket error must be surfaced after session cleanup.
    const socketErrSession = createIsolatedRunSession({
      repoRoot: scratchRoot,
      prefix: 'socket-err',
      logger: () => {},
      resolveBrowser: () => ({ engine: 'ego-lite', executablePath: '/mock/ego', launchOptions: { executablePath: '/mock/ego' } }),
      prepareExtensionDir: async ({ extensionDir }) => {
        await mkdir(extensionDir, { recursive: true })
      },
      createFixtureServer: () => createServer((_, res) => res.end('ok')),
      launchBrowser: async () => ({ context: {}, async close() {} })
    })
    await assert.rejects(
      () => socketErrSession(async ({ proxy, proxyPort }) => {
        let client = null
        let allowAbort = false
        const socketReady = new Promise((resolve, reject) => {
          proxy.server.once('connection', resolve)
          client = net.connect(proxyPort, '127.0.0.1')
          client.on('error', (error) => { if (!allowAbort) reject(error) })
        })
        try {
          const sock = await socketReady
          allowAbort = true
          sock.emit('error', Object.assign(new Error('session-etimedout-boom'), { code: 'ETIMEDOUT' }))
        } finally {
          allowAbort = true
          client?.destroy()
        }
      }),
      /session-etimedout-boom/
    )

    // 4. Fixture server listen failure must route to finally and clean up created runRoot.
    const listenFailSession = createIsolatedRunSession({
      repoRoot: scratchRoot,
      prefix: 'listen-fail',
      resolveBrowser: () => ({ engine: 'ego-lite', executablePath: '/mock/ego', launchOptions: { executablePath: '/mock/ego' } }),
      prepareExtensionDir: async ({ extensionDir }) => {
        await mkdir(extensionDir, { recursive: true })
      },
      createFixtureServer: () => ({
        listening: false,
        once(event, handler) {
          if (event === 'error') this._onError = handler
        },
        off() {},
        listen() {
          queueMicrotask(() => this._onError?.(new Error('EADDRINUSE simulated')))
        }
      }),
      launchBrowser: async () => {
        throw new Error('should not launch browser after listen failure')
      }
    })
    await assert.rejects(() => listenFailSession(async () => {}), /EADDRINUSE simulated/)
    const leftoverDirs = readdirSync(path.join(scratchRoot, '.tmp-test'))
    assert.deepEqual(leftoverDirs, [], 'listen failure must remove created temp dir cleanly')
  })
})

test('real browser isolation blocks and fails on startup, teardown update.citrolabs.ai, SW, 302 redirect, and WebSocket outbound leaks', async () => {
  const buildPatchedExtension = (swSnippet = '') => async ({ repoRoot, extensionDir }) => {
    await cp(resolveDistDir(repoRoot), extensionDir, { recursive: true })
    const manifestPath = path.join(extensionDir, 'manifest.json')
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    manifest.host_permissions = [
      ...(manifest.host_permissions || []),
      'http://options-focus.example.net/*',
      'https://options-focus.example.net/*',
      'http://127.0.0.1/*'
    ]
    await writeFile(manifestPath, JSON.stringify(manifest))
    if (swSnippet) {
      const swPath = path.join(extensionDir, manifest.background.service_worker)
      const originalSw = await readFile(swPath, 'utf8')
      await writeFile(swPath, `${swSnippet}\n${originalSw}`, 'utf8')
    }
  }

  const createRedirectFixture = () => createServer((req, res) => {
    if (req.url === '/redirect-out') {
      res.writeHead(302, { Location: 'http://external.example.org/redirect-leak' })
      res.end()
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><title>Fixture</title><p>ok</p>')
  })

  // 1. Startup leak targeting update.citrolabs.ai from extension service worker MUST fail gate.
  const startupRunId = createIsolatedRunId('ahf-leak-start')
  await assert.rejects(
    () => createIsolatedRunSession({
      repoRoot: REPO_ROOT,
      runId: startupRunId,
      prepareExtensionDir: buildPatchedExtension(
        "globalThis.__startupLeakDone = fetch('https://update.citrolabs.ai/ext-startup-leak').catch(() => 'blocked');"
      ),
      createFixtureServer: createRedirectFixture
    })(async ({ context, serviceWorker, origin }) => {
      await serviceWorker.evaluate(() => globalThis.__startupLeakDone)
      const page = await context.newPage()
      await page.goto(`${origin}/ok`, { waitUntil: 'domcontentloaded' })
    }),
    /update\.citrolabs\.ai\/ext-startup-leak/
  )
  assert.equal(existsSync(path.join(REPO_ROOT, '.tmp-test', startupRunId)), false)

  // 2. Teardown leak targeting https://update.citrolabs.ai/service/update2 from page pagehide MUST NOT be exempted.
  const teardownRunId = createIsolatedRunId('ahf-leak-teardown')
  await assert.rejects(
    () => createIsolatedRunSession({
      repoRoot: REPO_ROOT,
      runId: teardownRunId,
      prepareExtensionDir: buildPatchedExtension(),
      createFixtureServer: createRedirectFixture
    })(async ({ context, origin }) => {
      const page = await context.newPage()
      await page.goto(`${origin}/ok`, { waitUntil: 'domcontentloaded' })
      await page.evaluate(() => {
        window.addEventListener('pagehide', () => {
          fetch('https://update.citrolabs.ai/service/update2', {
            method: 'POST',
            keepalive: true,
            body: 'teardown-leak'
          }).catch(() => {})
        })
      })
    }),
    /update\.citrolabs\.ai\/service\/update2/
  )
  assert.equal(existsSync(path.join(REPO_ROOT, '.tmp-test', teardownRunId)), false)

  // 3. Active Service Worker outbound fetch MUST fail gate.
  const swRunId = createIsolatedRunId('ahf-leak-sw')
  await assert.rejects(
    () => createIsolatedRunSession({
      repoRoot: REPO_ROOT,
      runId: swRunId,
      prepareExtensionDir: buildPatchedExtension(),
      createFixtureServer: createRedirectFixture
    })(async ({ context, serviceWorker, origin }) => {
      const page = await context.newPage()
      await page.goto(`${origin}/ok`, { waitUntil: 'domcontentloaded' })
      await serviceWorker.evaluate(() => fetch('https://external.example.org/sw-leak').catch(() => 'blocked'))
    }),
    /external\.example\.org/
  )
  assert.equal(existsSync(path.join(REPO_ROOT, '.tmp-test', swRunId)), false)

  // 4. 302 redirect to external host MUST fail gate.
  const redirectRunId = createIsolatedRunId('ahf-leak-302')
  await assert.rejects(
    () => createIsolatedRunSession({
      repoRoot: REPO_ROOT,
      runId: redirectRunId,
      prepareExtensionDir: buildPatchedExtension(),
      createFixtureServer: createRedirectFixture
    })(async ({ context, origin }) => {
      const page = await context.newPage()
      await page.goto(`${origin}/redirect-out`, { waitUntil: 'domcontentloaded' }).catch(() => {})
    }),
    /external\.example\.org\/redirect-leak/
  )
  assert.equal(existsSync(path.join(REPO_ROOT, '.tmp-test', redirectRunId)), false)

  // 5. WebSocket to external host MUST fail gate.
  const wsRunId = createIsolatedRunId('ahf-leak-ws')
  await assert.rejects(
    () => createIsolatedRunSession({
      repoRoot: REPO_ROOT,
      runId: wsRunId,
      prepareExtensionDir: buildPatchedExtension(),
      createFixtureServer: createRedirectFixture
    })(async ({ context, origin }) => {
      const page = await context.newPage()
      await page.goto(`${origin}/ok`, { waitUntil: 'domcontentloaded' })
      await page.evaluate(() => new Promise((resolve) => {
        const ws = new WebSocket('ws://external.example.org/ws-leak')
        ws.addEventListener('error', () => resolve('errored'))
        ws.addEventListener('close', () => resolve('closed'))
      }))
    }),
    /external\.example\.org\/ws-leak/
  )
  assert.equal(existsSync(path.join(REPO_ROOT, '.tmp-test', wsRunId)), false)
})
