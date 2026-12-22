import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rmdir, symlink, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  CHROMIUM_FALLBACK_ENV_KEY,
  EGO_LITE_ENV_KEY,
  cleanupIsolatedRunDir,
  getStandardEgoLiteCandidates,
  resolveIsolatedBrowserLaunch
} from '../src/testing/isolated-browser.mjs'
import { isAllowedRealRunUrl, runVerifyRealRun } from './verify-real-run.mjs'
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

async function removeDirectoryLink(linkPath) {
  if (!existsSync(linkPath)) return
  if (process.platform === 'win32') {
    await rmdir(linkPath)
  } else {
    await unlink(linkPath)
  }
}

test('resolveIsolatedBrowserLaunch enforces Ego-Lite-first selection and explicit fallback rules', () => {
  const winCandidates = getStandardEgoLiteCandidates({
    platform: 'win32',
    env: {
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
      LOCALAPPDATA: 'C:\\Users\\Dev\\AppData\\Local'
    }
  })
  assert.ok(winCandidates.includes('C:\\Program Files\\Citro Labs\\ego lite\\Application\\ego.exe'))
  assert.ok(
    winCandidates.includes('C:\\Program Files (x86)\\Citro Labs\\ego lite\\Application\\ego.exe')
  )
  assert.ok(
    winCandidates.includes(
      'C:\\Users\\Dev\\AppData\\Local\\Citro Labs\\ego lite\\Application\\ego.exe'
    )
  )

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

  // Missing Ego Lite without opt-in must fail loudly with probed paths.
  assert.throws(
    () =>
      resolveIsolatedBrowserLaunch({
        platform: 'linux',
        env: { HOME: '/home/dev', PATH: '/custom/bin' },
        fileExists: () => false
      }),
    /Ego Lite executable not found.*CURATOR_ALLOW_CHROMIUM_FALLBACK=1/
  )

  // Invalid EGO_LITE_EXECUTABLE must throw immediately even when fallback is enabled.
  assert.throws(
    () =>
      resolveIsolatedBrowserLaunch({
        platform: 'win32',
        env: {
          [EGO_LITE_ENV_KEY]: 'C:\\nonexistent\\ego.exe',
          [CHROMIUM_FALLBACK_ENV_KEY]: '1'
        },
        fileExists: () => false
      }),
    /Invalid EGO_LITE_EXECUTABLE.*fallback is disabled/
  )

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
    fileExists: (candidate) =>
      candidate === '/Users/dev/Applications/Ego Lite.app/Contents/MacOS/Ego Lite'
  })
  assert.equal(probed.engine, 'ego-lite')
  assert.equal(
    probed.executablePath,
    '/Users/dev/Applications/Ego Lite.app/Contents/MacOS/Ego Lite'
  )
  assert.equal(probed.fallbackUsed, false)

  // Explicit CURATOR_ALLOW_CHROMIUM_FALLBACK=1 resolves Chromium and logs reason + probed paths.
  const fallbackLogs = []
  const fallback = resolveIsolatedBrowserLaunch({
    platform: 'linux',
    env: {
      HOME: '/home/dev',
      PATH: '/custom/bin',
      [CHROMIUM_FALLBACK_ENV_KEY]: '1'
    },
    fileExists: () => false,
    log: (line) => fallbackLogs.push(line)
  })
  assert.equal(fallback.engine, 'chromium-fallback')
  assert.equal(fallback.executablePath, null)
  assert.equal(fallback.fallbackUsed, true)
  assert.match(fallback.fallbackReason, /CURATOR_ALLOW_CHROMIUM_FALLBACK=1/)
  assert.deepEqual(fallback.launchOptions, { channel: 'chromium' })
  assert.equal(fallbackLogs.length, 1)
  assert.match(fallbackLogs[0], /CURATOR_ALLOW_CHROMIUM_FALLBACK=1/)
  assert.match(fallbackLogs[0], /\/custom\/bin\/ego-lite/)

  // Verify outbound allowlist classifies local and external URLs accurately.
  assert.equal(isAllowedRealRunUrl('http://127.0.0.1:4321/fixture/abc'), true)
  assert.equal(isAllowedRealRunUrl('http://localhost:4321/'), true)
  assert.equal(isAllowedRealRunUrl('chrome-extension://abcdefghijklmnopabcdefghijklmnop/src/popup/popup.html'), true)
  assert.equal(isAllowedRealRunUrl('data:text/plain,ok'), true)
  assert.equal(isAllowedRealRunUrl('blob:chrome-extension://id/123'), true)
  assert.equal(isAllowedRealRunUrl('about:blank'), true)
  assert.equal(isAllowedRealRunUrl('https://example.com/leak'), false)
  assert.equal(isAllowedRealRunUrl('http://192.168.1.1/leak'), false)
})

test('runVerifyRealRun cleans up browser, server, and .tmp-test dir on step failure and outbound leak', async () => {
  const stepFailRunId = `sf-${process.pid.toString(36)}-${randomUUID().slice(0, 6)}`
  const stepFailDir = path.join(TMP_TEST_ROOT, stepFailRunId)
  const stepFailLogs = []

  await assert.rejects(
    () =>
      runVerifyRealRun({
        rootDir: REPO_ROOT,
        runId: stepFailRunId,
        headless: true,
        log: (line) => stepFailLogs.push(line),
        fixtureHtml: '<!doctype html><meta charset="utf-8"><title>Wrong Title</title><p>missing marker</p>'
      }),
    /Fixture title mismatch/
  )

  assert.equal(existsSync(stepFailDir), false, 'Step failure must leave zero .tmp-test/<run-id>/ residue')
  const stepFailFixtureUrl = extractFixtureUrl(stepFailLogs)
  assert.ok(stepFailFixtureUrl, 'Expected fixture URL to be logged before step failure')
  await assert.rejects(() => fetch(stepFailFixtureUrl), 'Fixture HTTP server must be closed after step failure')

  const outboundRunId = `ob-${process.pid.toString(36)}-${randomUUID().slice(0, 6)}`
  const outboundDir = path.join(TMP_TEST_ROOT, outboundRunId)
  const outboundLogs = []
  const outboundUrl = 'https://outbound-sentinel.invalid/verify-leak.png'

  await assert.rejects(
    () =>
      runVerifyRealRun({
        rootDir: REPO_ROOT,
        runId: outboundRunId,
        headless: true,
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

  assert.equal(existsSync(outboundDir), false, 'Outbound failure must leave zero .tmp-test/<run-id>/ residue')
  const outboundFixtureUrl = extractFixtureUrl(outboundLogs)
  assert.ok(outboundFixtureUrl, 'Expected fixture URL to be logged before outbound failure')
  await assert.rejects(() => fetch(outboundFixtureUrl), 'Fixture HTTP server must be closed after outbound failure')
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
  } finally {
    await removeDirectoryLink(linkedDist).catch(() => {})
    await cleanupIsolatedRunDir(fixtureRoot)
  }
})
