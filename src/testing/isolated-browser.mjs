import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright'

export const EGO_LITE_ENV_KEY = 'EGO_LITE_EXECUTABLE'
export const CHROMIUM_FALLBACK_ENV_KEY = 'CURATOR_ALLOW_CHROMIUM_FALLBACK'
const GITHUB_ACTIONS_ENV_KEY = 'GITHUB_ACTIONS'
const HEADLESS_ENV_KEY = 'CURATOR_HEADLESS'
export const ISOLATED_RUN_PREFIX = 'ib'

const DEFAULT_VIEWPORT = Object.freeze({ width: 1280, height: 800 })
const DEFAULT_SERVICE_WORKER_TIMEOUT_MS = 20_000
const DEFAULT_PROXY_BYPASS_LIST = '<-loopback>;127.0.0.1;localhost'
const EGO_LITE_PROXY_BYPASS_LIST = '<-loopback>;127.0.0.1;localhost;update.citrolabs.ai'
/** Ego uploads its own usage statistics once a session is about a minute old. */
const EGO_TELEMETRY_OFF_ARG = '--disable-posthog'
const DISABLED_BROWSER_FEATURES = [
  'SearchEnginePreconnector',
  'PreconnectToSearch',
  'PreconnectToSearchWithPrivacyModeEnabled',
  'OptimizationHints',
  'OptimizationGuideModelDownloading',
  'OptimizationHintsFetching',
  'OptimizationTargetPrediction',
  'AutofillServerCommunication',
  'NetworkTimeServiceQuerying',
  'ChromeWhatsNewUI',
  'Translate',
  'MediaRouter',
  'DialMediaRouteProvider',
  'CertificateTransparencyComponentUpdater'
].join(',')

const PAGE_ALREADY_CLOSED_RE =
  /Target page, context or browser has been closed|Target closed|Session closed|Connection closed/i

function formatError(error) {
  return error instanceof Error ? error.message : String(error)
}

function combineErrors(primaryError, secondaryMessages) {
  if (!primaryError && secondaryMessages.length === 0) return null
  if (!primaryError) return new Error(secondaryMessages.join('; '))
  if (secondaryMessages.length === 0) return primaryError
  return new Error(
    `${formatError(primaryError)} (cleanup also failed: ${secondaryMessages.join('; ')})`,
    { cause: primaryError }
  )
}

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
 * Resolves the isolated browser engine following strict Ego-Lite-first and CI-only fallback rules.
 */
export function resolveIsolatedBrowserLaunch({
  env = process.env,
  platform = process.platform,
  homeDir = os.homedir(),
  fileExists = isExistingFile,
  log = console.warn
} = {}) {
  const hasExplicitEnv = Object.hasOwn(env, EGO_LITE_ENV_KEY) && env[EGO_LITE_ENV_KEY] !== undefined
  if (hasExplicitEnv) {
    const rawExplicit = env[EGO_LITE_ENV_KEY]
    const explicitPath = typeof rawExplicit === 'string' ? rawExplicit.trim() : ''
    if (!explicitPath || !fileExists(explicitPath)) {
      throw new Error(
        `Invalid ${EGO_LITE_ENV_KEY}: executable file not found at "${String(rawExplicit)}". ` +
          `Fix or unset ${EGO_LITE_ENV_KEY} (fallback is disabled when ${EGO_LITE_ENV_KEY} is set).`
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
  const inGitHubActions = env[GITHUB_ACTIONS_ENV_KEY] === 'true'
  const fallbackRequested = env[CHROMIUM_FALLBACK_ENV_KEY] === '1'
  if (inGitHubActions && fallbackRequested) {
    const fallbackReason =
      `Ego Lite executable not found in standard paths; falling back to Playwright bundled Chromium in GitHub Actions (${GITHUB_ACTIONS_ENV_KEY}=true and ${CHROMIUM_FALLBACK_ENV_KEY}=1).`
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

  if (fallbackRequested && !inGitHubActions) {
    throw new Error(
      `Ego Lite executable not found. Probed paths: ${probedSummary}. ` +
        `${CHROMIUM_FALLBACK_ENV_KEY}=1 is only permitted in GitHub Actions (${GITHUB_ACTIONS_ENV_KEY}=true). ` +
        `Install Ego Lite or set ${EGO_LITE_ENV_KEY}.`
    )
  }

  throw new Error(
    `Ego Lite executable not found. Probed paths: ${probedSummary}. ` +
      `Install Ego Lite or set ${EGO_LITE_ENV_KEY} ` +
      `(Playwright Chromium fallback is only permitted in GitHub Actions with ${GITHUB_ACTIONS_ENV_KEY}=true and ${CHROMIUM_FALLBACK_ENV_KEY}=1).`
  )
}

export function createIsolatedRunId(prefix = ISOLATED_RUN_PREFIX) {
  const pidPart = process.pid.toString(36)
  const timePart = Date.now().toString(36).slice(-4)
  const randPart = randomUUID().replace(/-/g, '').slice(0, 6)
  return `${prefix}-${pidPart}-${timePart}-${randPart}`
}

function resolveIsolatedRunDir(rootDir, runId) {
  if (
    !runId ||
    typeof runId !== 'string' ||
    runId === '.' ||
    runId === '..' ||
    runId.includes('/') ||
    runId.includes('\\')
  ) {
    throw new Error(`Isolated browser runId must be a single path segment: ${String(runId)}`)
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
 * Atomically creates an exclusive directory under .tmp-test; refuses existing paths or symlinks.
 */
export async function createExclusiveIsolatedDir(rootDir, dirName) {
  const targetDir = resolveIsolatedRunDir(rootDir, dirName)
  await mkdir(path.dirname(targetDir), { recursive: true })
  try {
    await mkdir(targetDir)
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'EEXIST') {
      throw new Error(
        `Refusing to reuse existing isolated directory "${targetDir}" (expected atomic exclusive creation).`,
        { cause: error }
      )
    }
    throw error
  }
  return targetDir
}

/**
 * Removes an isolated run directory directly without retry sleeps.
 */
export async function cleanupIsolatedRunDir(runDir) {
  if (!runDir) return
  await rm(runDir, { recursive: true, force: true })
  if (existsSync(runDir)) {
    throw new Error(`Failed to remove isolated run directory: ${runDir}`)
  }
}

/** page.close({ runBeforeUnload: true }) returns before the page is gone, so wait for the close event as well. */
async function closePageAndWait(page) {
  await Promise.all([page.waitForEvent('close'), page.close({ runBeforeUnload: true })])
}

async function closeContextAndWaitForExit(context, beforeContextClose = null) {
  const browser = typeof context.browser === 'function' ? context.browser() : null
  const waitForDisconnect =
    browser && typeof browser.isConnected === 'function' && browser.isConnected()
      ? new Promise((resolve) => {
          browser.once('disconnected', resolve)
          if (!browser.isConnected()) resolve()
        })
      : Promise.resolve()

  const closeErrors = []
  const attempted = new Set()
  const isPageClosed = (page) => typeof page.isClosed === 'function' && page.isClosed()
  const nextOpenPage = () =>
    typeof context.pages === 'function'
      ? context.pages().find((page) => !attempted.has(page) && !isPageClosed(page))
      : undefined
  // Closing a page may open another one, so look again after each close and never retry a page.
  for (let page = nextOpenPage(); page; page = nextOpenPage()) {
    attempted.add(page)
    try {
      await (beforeContextClose ? closePageAndWait(page) : page.close({ runBeforeUnload: true }))
    } catch (error) {
      if (isPageClosed(page) && PAGE_ALREADY_CLOSED_RE.test(formatError(error))) continue
      closeErrors.push(`page close: ${formatError(error)}`)
    }
  }

  if (beforeContextClose) {
    try {
      await beforeContextClose()
    } catch (error) {
      closeErrors.push(`before context close: ${formatError(error)}`)
    }
    const latePage = nextOpenPage()
    if (latePage) closeErrors.push(`page opened after the audited page closing: ${latePage.url()}`)
  }

  let contextCloseSucceeded = false
  try {
    await context.close()
    contextCloseSucceeded = true
  } catch (error) {
    closeErrors.push(`context close: ${formatError(error)}`)
  }

  if (contextCloseSucceeded) {
    await waitForDisconnect
  }
  if (closeErrors.length > 0) {
    throw new Error(closeErrors.join('; '))
  }
}

/**
 * Launches an isolated persistent browser context with the unpacked extension in dist/.
 * beforeContextClose runs on every exit path, after the pages were closed and before the browser is.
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
  proxyServer = null,
  proxyBypassList,
  hostResolverRules = null,
  enableNetLog = false,
  extraArgs = [],
  onContextCreated = null,
  beforeContextClose = null,
  onBeforeCleanup = null,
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
  const effectiveProxyBypassList =
    proxyBypassList !== undefined
      ? proxyBypassList
      : browser.engine === 'ego-lite'
        ? EGO_LITE_PROXY_BYPASS_LIST
        : DEFAULT_PROXY_BYPASS_LIST
  const hasExplicitProxyArg =
    Boolean(proxyServer) || extraArgs.some((arg) => arg.startsWith('--proxy-server='))

  let runDir = null
  let netLogPath = null
  let ownsRunDir = false
  let context = null
  try {
    runDir = await createExclusiveIsolatedDir(rootDir, runId)
    ownsRunDir = true
    const profileDir = path.join(runDir, 'profile')
    await mkdir(profileDir)
    if (enableNetLog) {
      netLogPath = path.join(runDir, 'netlog.json')
    }

    const launchArgs = [
      `--disable-extensions-except=${resolvedDistDir}`,
      `--load-extension=${resolvedDistDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--disable-default-apps',
      '--disable-domain-reliability',
      '--disable-client-side-phishing-detection',
      '--no-pings',
      '--metrics-recording-only',
      '--disable-breakpad',
      '--disable-crash-reporter',
      '--gaia-url=http://127.0.0.1:1',
      '--google-base-url=http://127.0.0.1:1',
      '--component-updater=url-source=http://127.0.0.1:1',
      `--disable-features=${DISABLED_BROWSER_FEATURES}`
    ]

    if (proxyServer) {
      launchArgs.push(`--proxy-server=${proxyServer}`)
      if (effectiveProxyBypassList) launchArgs.push(`--proxy-bypass-list=${effectiveProxyBypassList}`)
    } else if (!hasExplicitProxyArg) {
      launchArgs.push('--no-proxy-server')
    }
    if (hostResolverRules) {
      launchArgs.push(`--host-resolver-rules=${hostResolverRules}`)
    }
    if (netLogPath) {
      launchArgs.push(`--log-net-log=${netLogPath}`)
    }
    if (browser.engine === 'ego-lite') {
      launchArgs.push(EGO_TELEMETRY_OFF_ARG, ...extraArgs.filter((arg) => arg !== EGO_TELEMETRY_OFF_ARG))
    } else {
      launchArgs.push(...extraArgs)
    }

    context = await chromiumLauncher.launchPersistentContext(profileDir, {
      ...browser.launchOptions,
      headless: effectiveHeadless,
      viewport,
      args: launchArgs
    })

    if (onContextCreated) {
      await onContextCreated(context)
    }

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
      const closeErrors = []
      try {
        await closeContextAndWaitForExit(context, beforeContextClose)
      } catch (error) {
        closeErrors.push(formatError(error))
      }
      if (onBeforeCleanup) {
        try {
          await onBeforeCleanup({ runDir, netLogPath, browser })
        } catch (hookError) {
          closeErrors.push(`before-cleanup audit: ${formatError(hookError)}`)
        }
      }
      if (ownsRunDir) {
        try {
          await cleanupIsolatedRunDir(runDir)
        } catch (cleanupError) {
          closeErrors.push(`runDir cleanup: ${formatError(cleanupError)}`)
        }
      }
      if (closeErrors.length > 0) {
        throw new Error(closeErrors.join('; '))
      }
    }

    return {
      context,
      serviceWorker,
      extensionId,
      extensionBaseUrl: `chrome-extension://${extensionId}`,
      runId,
      runDir,
      netLogPath,
      profileDir,
      distDir: resolvedDistDir,
      headless: effectiveHeadless,
      browser,
      close
    }
  } catch (error) {
    const cleanupErrors = []
    if (context) {
      try {
        await closeContextAndWaitForExit(context, beforeContextClose)
      } catch (closeError) {
        cleanupErrors.push(`context close: ${formatError(closeError)}`)
      }
      if (onBeforeCleanup) {
        try {
          await onBeforeCleanup({ runDir, netLogPath, browser })
        } catch (hookError) {
          cleanupErrors.push(`before-cleanup audit: ${formatError(hookError)}`)
        }
      }
    }
    if (ownsRunDir && runDir) {
      try {
        await cleanupIsolatedRunDir(runDir)
      } catch (cleanupError) {
        cleanupErrors.push(`runDir cleanup: ${formatError(cleanupError)}`)
      }
    }
    throw combineErrors(error, cleanupErrors)
  }
}
