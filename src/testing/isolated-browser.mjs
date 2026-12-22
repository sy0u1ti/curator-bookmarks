import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'

export const EGO_LITE_ENV_KEY = 'EGO_LITE_EXECUTABLE'
export const CHROMIUM_FALLBACK_ENV_KEY = 'CURATOR_ALLOW_CHROMIUM_FALLBACK'
export const HEADLESS_ENV_KEY = 'CURATOR_HEADLESS'
export const ISOLATED_RUN_PREFIX = 'ib'

const DEFAULT_VIEWPORT = Object.freeze({ width: 1280, height: 800 })
const DEFAULT_SERVICE_WORKER_TIMEOUT_MS = 20_000
const DEFAULT_CLEANUP_RETRIES = 25
const DEFAULT_CLEANUP_RETRY_DELAY_MS = 150

function isExistingFile(filePath) {
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

function getPathApi(platform) {
  if (platform === process.platform) return path
  return platform === 'win32' ? path.win32 : path.posix
}

function addUniquePath(list, seen, candidate) {
  if (!candidate || seen.has(candidate)) return
  seen.add(candidate)
  list.push(candidate)
}

function addPathBinaryCandidates(list, seen, pathApi, pathEnv, binaryNames) {
  if (typeof pathEnv !== 'string' || !pathEnv.trim()) return
  for (const rawDir of pathEnv.split(pathApi.delimiter)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, '$1')
    if (!dir) continue
    for (const binaryName of binaryNames) {
      addUniquePath(list, seen, pathApi.join(dir, binaryName))
    }
  }
}

/**
 * Returns deduplicated standard Ego Lite executable candidates for a platform.
 */
export function getStandardEgoLiteCandidates({
  platform = process.platform,
  env = process.env,
  homeDir = os.homedir()
} = {}) {
  const pathApi = getPathApi(platform)
  const candidates = []
  const seen = new Set()

  if (platform === 'win32') {
    const segments = ['Citro Labs', 'ego lite', 'Application', 'ego.exe']
    addUniquePath(candidates, seen, pathApi.join('C:', pathApi.sep, 'Program Files', ...segments))
    const programFiles = env.ProgramFiles || env.PROGRAMFILES
    if (programFiles) addUniquePath(candidates, seen, pathApi.join(programFiles, ...segments))
    const programFilesX86 = env['ProgramFiles(x86)'] || env['PROGRAMFILES(X86)']
    if (programFilesX86) addUniquePath(candidates, seen, pathApi.join(programFilesX86, ...segments))
    if (env.LOCALAPPDATA) {
      addUniquePath(candidates, seen, pathApi.join(env.LOCALAPPDATA, ...segments))
      addUniquePath(candidates, seen, pathApi.join(env.LOCALAPPDATA, 'Programs', ...segments))
    }
    return candidates
  }

  const resolvedHome = env.HOME || homeDir
  if (platform === 'darwin') {
    const appSegments = ['Applications', 'Ego Lite.app', 'Contents', 'MacOS', 'Ego Lite']
    addUniquePath(candidates, seen, pathApi.join(pathApi.sep, ...appSegments))
    if (resolvedHome) addUniquePath(candidates, seen, pathApi.join(resolvedHome, ...appSegments))
    addPathBinaryCandidates(candidates, seen, pathApi, env.PATH, ['ego-lite'])
    return candidates
  }

  addUniquePath(candidates, seen, pathApi.join(pathApi.sep, 'usr', 'local', 'bin', 'ego-lite'))
  addUniquePath(candidates, seen, pathApi.join(pathApi.sep, 'usr', 'bin', 'ego-lite'))
  addUniquePath(candidates, seen, pathApi.join(pathApi.sep, 'opt', 'ego-lite', 'ego-lite'))
  addUniquePath(candidates, seen, pathApi.join(pathApi.sep, 'opt', 'ego-lite', 'ego'))
  addUniquePath(candidates, seen, pathApi.join(pathApi.sep, 'opt', 'Citro Labs', 'ego-lite', 'ego'))
  if (resolvedHome) {
    addUniquePath(candidates, seen, pathApi.join(resolvedHome, '.local', 'bin', 'ego-lite'))
  }
  addPathBinaryCandidates(candidates, seen, pathApi, env.PATH, ['ego-lite', 'ego'])
  return candidates
}

/**
 * Resolves the isolated browser engine following strict Ego-Lite-first rules.
 */
export function resolveIsolatedBrowserLaunch({
  env = process.env,
  platform = process.platform,
  homeDir = os.homedir(),
  fileExists = isExistingFile,
  log = console.warn
} = {}) {
  const rawExplicit = env[EGO_LITE_ENV_KEY]
  if (typeof rawExplicit === 'string' && rawExplicit.length > 0) {
    const explicitPath = rawExplicit.trim()
    if (!explicitPath || !fileExists(explicitPath)) {
      throw new Error(
        `Invalid ${EGO_LITE_ENV_KEY}: executable file not found at "${rawExplicit}". ` +
          `Fix or unset ${EGO_LITE_ENV_KEY} (fallback is disabled when an explicit executable path is invalid).`
      )
    }
    return {
      engine: 'ego-lite',
      executablePath: explicitPath,
      source: 'env',
      fallbackUsed: false,
      fallbackReason: null,
      probedPaths: [explicitPath],
      launchOptions: { executablePath: explicitPath }
    }
  }

  const probedPaths = getStandardEgoLiteCandidates({ platform, env, homeDir })
  const foundPath = probedPaths.find((candidate) => fileExists(candidate))
  if (foundPath) {
    return {
      engine: 'ego-lite',
      executablePath: foundPath,
      source: 'probed',
      fallbackUsed: false,
      fallbackReason: null,
      probedPaths,
      launchOptions: { executablePath: foundPath }
    }
  }

  const probedSummary = probedPaths.length > 0 ? probedPaths.join(', ') : '(none)'
  if (env[CHROMIUM_FALLBACK_ENV_KEY] === '1') {
    const fallbackReason =
      `Ego Lite executable not found in standard paths; falling back to Playwright bundled Chromium because ${CHROMIUM_FALLBACK_ENV_KEY}=1.`
    log(`[isolated-browser] ${fallbackReason} Probed paths: ${probedSummary}`)
    return {
      engine: 'chromium-fallback',
      executablePath: null,
      source: 'fallback',
      fallbackUsed: true,
      fallbackReason,
      probedPaths,
      launchOptions: { channel: 'chromium' }
    }
  }

  throw new Error(
    `Ego Lite executable not found. Probed paths: ${probedSummary}. ` +
      `Install Ego Lite, set ${EGO_LITE_ENV_KEY}, or explicitly set ${CHROMIUM_FALLBACK_ENV_KEY}=1 to use Playwright bundled Chromium.`
  )
}

export function createIsolatedRunId(prefix = ISOLATED_RUN_PREFIX) {
  const pidPart = process.pid.toString(36)
  const timePart = Date.now().toString(36).slice(-4)
  const randPart = randomUUID().replace(/-/g, '').slice(0, 6)
  return `${prefix}-${pidPart}-${timePart}-${randPart}`
}

export function resolveIsolatedRunDir(rootDir, runId) {
  if (!runId || typeof runId !== 'string') {
    throw new Error('Isolated browser runId must be a non-empty string')
  }
  const tmpRoot = path.resolve(rootDir, '.tmp-test')
  const runDir = path.resolve(tmpRoot, runId)
  const rel = path.relative(tmpRoot, runDir)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Isolated run directory must stay under ${tmpRoot}: ${runId}`)
  }
  return runDir
}

/**
 * Removes an isolated run directory with bounded retry handling for Windows file handles.
 */
export async function cleanupIsolatedRunDir(
  runDir,
  { maxRetries = DEFAULT_CLEANUP_RETRIES, retryDelay = DEFAULT_CLEANUP_RETRY_DELAY_MS } = {}
) {
  if (!runDir) return
  await rm(runDir, { recursive: true, force: true, maxRetries, retryDelay })
  if (existsSync(runDir)) {
    throw new Error(`Failed to remove isolated run directory: ${runDir}`)
  }
}

/**
 * Launches an isolated persistent browser context with the unpacked extension in dist/.
 */
export async function launchIsolatedExtensionContext({
  rootDir = process.cwd(),
  distDir = path.join(rootDir, 'dist'),
  runPrefix = ISOLATED_RUN_PREFIX,
  runId = createIsolatedRunId(runPrefix),
  env = process.env,
  platform = process.platform,
  homeDir = os.homedir(),
  headless,
  viewport = DEFAULT_VIEWPORT,
  serviceWorkerTimeoutMs = DEFAULT_SERVICE_WORKER_TIMEOUT_MS,
  extraArgs = [],
  log = console.warn,
  fileExists = isExistingFile,
  chromiumLauncher = chromium
} = {}) {
  const resolvedDistDir = path.resolve(distDir)
  const manifestPath = path.join(resolvedDistDir, 'manifest.json')
  if (!isExistingFile(manifestPath)) {
    throw new Error(`Extension build manifest not found at "${manifestPath}". Run build first.`)
  }

  const browser = resolveIsolatedBrowserLaunch({ env, platform, homeDir, fileExists, log })
  const effectiveHeadless = env[HEADLESS_ENV_KEY] === '1' ? true : (headless ?? true)
  const runDir = resolveIsolatedRunDir(rootDir, runId)
  const profileDir = path.join(runDir, 'profile')

  await mkdir(profileDir, { recursive: true })

  let context = null
  try {
    context = await chromiumLauncher.launchPersistentContext(profileDir, {
      ...browser.launchOptions,
      headless: effectiveHeadless,
      viewport,
      args: [
        `--disable-extensions-except=${resolvedDistDir}`,
        `--load-extension=${resolvedDistDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--no-proxy-server',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-sync',
        '--disable-default-apps',
        ...extraArgs
      ]
    })

    const serviceWorker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent('serviceworker', { timeout: serviceWorkerTimeoutMs }))
    const extensionId = new URL(serviceWorker.url()).host
    if (!extensionId) {
      throw new Error(`Could not resolve extension ID from service worker URL: ${serviceWorker.url()}`)
    }

    let closed = false
    const close = async () => {
      if (closed) return
      closed = true
      let closeError = null
      try {
        await context.close()
      } catch (error) {
        closeError = error
      }
      try {
        await cleanupIsolatedRunDir(runDir)
      } catch (cleanupError) {
        if (!closeError) throw cleanupError
        const detail = cleanupError instanceof Error ? cleanupError.message : String(cleanupError)
        throw new Error(`${closeError instanceof Error ? closeError.message : String(closeError)} (cleanup also failed: ${detail})`)
      }
      if (closeError) throw closeError
    }

    return {
      context,
      serviceWorker,
      extensionId,
      extensionBaseUrl: `chrome-extension://${extensionId}`,
      runId,
      runDir,
      profileDir,
      distDir: resolvedDistDir,
      headless: effectiveHeadless,
      browser,
      close
    }
  } catch (error) {
    if (context) await context.close().catch(() => {})
    await cleanupIsolatedRunDir(runDir).catch(() => {})
    throw error
  }
}
