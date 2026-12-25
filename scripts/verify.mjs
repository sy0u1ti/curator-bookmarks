import { spawn } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SKIP_DIRS = new Set([
  '.cindy-worktrees',
  'node_modules',
  'dist',
  '.git',
  '.tmp-test',
  'vendor'
])

export const ISOLATED_BUILD_ENV = Object.freeze({
  CURATOR_IGNORE_LOCAL_ENV: '1',
  CURATOR_EXTENSION_PUBLIC_KEY: '',
  CURATOR_DEVELOPMENT_EXTENSION_ID: '',
  CURATOR_GOOGLE_CLIENT_ID: '',
  CURATOR_GOOGLE_CLIENT_SECRET: '',
  CURATOR_DROPBOX_CLIENT_ID: ''
})

const UNIT_VERIFY_SUFFIX = '.verify.test.mjs'
const BROWSER_VERIFY_SUFFIX = '.verify.browser.test.mjs'

const STYLE_CONTRACT_SEGMENTS = [
  ['src', 'styles', 'corners.test.mjs'],
  ['src', 'styles', 'design-contracts.test.mjs'],
  ['src', 'ui', 'motion', 'continuity-contracts.test.mjs']
]

const REPO_TSC_SCRIPT = path.join(
  path.dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
  'bin',
  'tsc'
)

const REPO_KNIP_SCRIPT = path.resolve(
  path.dirname(createRequire(import.meta.url).resolve('knip')),
  '..',
  'bin',
  'knip.js'
)

function resolveTscScriptPath(rootDir) {
  const localTsc = path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc')
  return existsSync(localTsc) ? localTsc : REPO_TSC_SCRIPT
}

function resolveKnipScriptPath(rootDir) {
  const localKnip = path.join(rootDir, 'node_modules', 'knip', 'bin', 'knip.js')
  return existsSync(localKnip) ? localKnip : REPO_KNIP_SCRIPT
}

const compareLex = (left, right) => (left < right ? -1 : left > right ? 1 : 0)

export function toPosixRelative(rootDir, targetPath) {
  return path.relative(rootDir, targetPath).split(path.sep).join(path.posix.sep)
}

export async function discoverScriptVerifyTests(scriptsDir, rootDir = scriptsDir) {
  if (!existsSync(scriptsDir)) return []
  const entries = await readdir(scriptsDir, { withFileTypes: true })
  const matches = []
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue
    if (!entry.isFile()) continue
    if (entry.name.endsWith(UNIT_VERIFY_SUFFIX) && entry.name.length > UNIT_VERIFY_SUFFIX.length) {
      const fullPath = path.join(scriptsDir, entry.name)
      matches.push({ fullPath, rel: toPosixRelative(rootDir, fullPath) })
    }
  }
  matches.sort((left, right) => compareLex(left.rel, right.rel))
  return matches.map((item) => item.fullPath)
}

export async function discoverVerifyTests(scanDir, rootDir = scanDir) {
  const unitEntries = []
  const browserEntries = []

  async function walk(directory) {
    const entries = await readdir(directory, { withFileTypes: true })
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue
      const fullPath = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        await walk(fullPath)
      } else if (entry.isFile()) {
        if (entry.name.endsWith(UNIT_VERIFY_SUFFIX) && entry.name.length > UNIT_VERIFY_SUFFIX.length) {
          unitEntries.push({ fullPath, rel: toPosixRelative(rootDir, fullPath) })
        } else if (
          entry.name.endsWith(BROWSER_VERIFY_SUFFIX) &&
          entry.name.length > BROWSER_VERIFY_SUFFIX.length
        ) {
          browserEntries.push({ fullPath, rel: toPosixRelative(rootDir, fullPath) })
        }
      }
    }
  }

  await walk(scanDir)
  unitEntries.sort((left, right) => compareLex(left.rel, right.rel))
  browserEntries.sort((left, right) => compareLex(left.rel, right.rel))

  return {
    unitTests: unitEntries.map((item) => item.fullPath),
    browserTests: browserEntries.map((item) => item.fullPath)
  }
}

export async function assertIsolatedBuildManifest(rootDir) {
  const manifestPath = path.join(rootDir, 'dist', 'manifest.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  if (Object.hasOwn(manifest, 'key')) {
    throw new Error('dist/manifest.json must not contain "key" under isolated verify build')
  }
}

export function resolveNpmCommand(
  npmArgs,
  env = process.env,
  platform = process.platform,
  execPath = process.execPath
) {
  const envNpmExecPath = env.npm_execpath
  if (
    envNpmExecPath &&
    /^npm.*\.(?:c|m)?js$/i.test(path.basename(envNpmExecPath)) &&
    existsSync(envNpmExecPath)
  ) {
    return { command: execPath, args: [envNpmExecPath, ...npmArgs], shell: false }
  }

  const execDir = path.dirname(execPath)
  const bundledCandidates = [
    path.join(execDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(execDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  ]
  for (const candidate of bundledCandidates) {
    if (existsSync(candidate)) {
      return { command: execPath, args: [candidate, ...npmArgs], shell: false }
    }
  }

  if (platform === 'win32') {
    return { command: 'npm.cmd', args: npmArgs, shell: true }
  }
  return { command: 'npm', args: npmArgs, shell: false }
}

export function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: options.stdio ?? 'inherit',
      shell: options.shell ?? false
    })
    child.on('error', reject)
    child.on('close', (code, signal) => {
      if (signal) {
        resolve({ code: 1, signal })
        return
      }
      resolve({ code: code ?? 1, signal: null })
    })
  })
}

export async function runStages(stages, { log = console.log } = {}) {
  const executedStages = []
  for (let index = 0; index < stages.length; index += 1) {
    const stage = stages[index]
    log(`[verify] stage ${index + 1}/${stages.length}: ${stage.name}`)
    executedStages.push(stage.name)
    const exitCode = await stage.run()
    if (exitCode !== 0) {
      log(`[verify] failed at stage ${stage.name} (exit code ${exitCode})`)
      return { ok: false, exitCode, failedStage: stage.name, executedStages }
    }
  }
  log(`[verify] all ${stages.length} stages passed`)
  return { ok: true, exitCode: 0, failedStage: null, executedStages }
}

function createVerifyStages({
  rootDir = process.cwd(),
  env = process.env,
  exec = runCommand,
  log = console.log
} = {}) {
  const runNodeScript = async (scriptPath, scriptEnv = env) => {
    log(`[verify] run: node ${toPosixRelative(rootDir, scriptPath)}`)
    const result = await exec(process.execPath, [scriptPath], {
      cwd: rootDir,
      env: scriptEnv,
      shell: false
    })
    return result.code
  }

  const runNpmScript = async (npmArgs, scriptEnv = env) => {
    log(`[verify] run: npm ${npmArgs.join(' ')}`)
    const invocation = resolveNpmCommand(npmArgs, scriptEnv)
    const result = await exec(invocation.command, invocation.args, {
      cwd: rootDir,
      env: scriptEnv,
      shell: invocation.shell
    })
    return result.code
  }

  return [
    {
      name: 'format-and-lint',
      async run() {
        log('[verify] format: skipped (N/A — no formatter configured; LF enforced via .gitattributes)')
        for (const segments of STYLE_CONTRACT_SEGMENTS) {
          const code = await runNodeScript(path.join(rootDir, ...segments))
          if (code !== 0) return code
        }
        return 0
      }
    },
    {
      name: 'typecheck',
      run: () => runNpmScript(['run', 'typecheck'])
    },
    {
      name: 'build',
      async run() {
        const buildEnv = { ...env, ...ISOLATED_BUILD_ENV }
        const buildCode = await runNpmScript(['run', 'build'], buildEnv)
        if (buildCode !== 0) return buildCode
        try {
          await assertIsolatedBuildManifest(rootDir)
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error)
          log(`[verify] isolated build manifest check failed: ${detail}`)
          return 1
        }
        return 0
      }
    },
    {
      name: 'test',
      async run() {
        const testCode = await runNpmScript(['test'])
        if (testCode !== 0) return testCode

        const searchCode = await runNpmScript(['run', 'test:search'])
        if (searchCode !== 0) return searchCode

        const scriptTests = await discoverScriptVerifyTests(
          path.join(rootDir, 'scripts'),
          rootDir
        )
        const { unitTests, browserTests } = await discoverVerifyTests(
          path.join(rootDir, 'src'),
          rootDir
        )
        log(
          `[verify] discovered ${scriptTests.length} scripts/*${UNIT_VERIFY_SUFFIX}, ${unitTests.length} src/**/*${UNIT_VERIFY_SUFFIX}, ${browserTests.length} src/**/*${BROWSER_VERIFY_SUFFIX}`
        )

        for (const testFile of [...scriptTests, ...unitTests]) {
          const code = await runNodeScript(testFile, env)
          if (code !== 0) return code
        }

        const browserEnv = { ...env, CURATOR_HEADLESS: '1' }
        for (const testFile of browserTests) {
          const code = await runNodeScript(testFile, browserEnv)
          if (code !== 0) return code
        }

        return 0
      }
    },
    {
      name: 'real-run',
      run: () =>
        runNodeScript(path.join(rootDir, 'scripts', 'verify-real-run.mjs'), {
          ...env,
          CURATOR_HEADLESS: '1'
        })
    },
    {
      name: 'mechanical-rules',
      async run() {
        const sizeCode = await runNodeScript(path.join(rootDir, 'scripts', 'check-worker-size.mjs'))
        if (sizeCode !== 0) return sizeCode
        const lineBudgetScript = path.join(rootDir, 'scripts', 'check-file-lines.mjs')
        log(`[verify] run: node ${toPosixRelative(rootDir, lineBudgetScript)} --verify-base`)
        const lineBudgetResult = await exec(process.execPath, [lineBudgetScript, '--verify-base'], {
          cwd: rootDir,
          env,
          shell: false
        })
        if (lineBudgetResult.code !== 0) return lineBudgetResult.code
        const tscScript = resolveTscScriptPath(rootDir)
        const tsconfigPath = path.join(rootDir, 'tsconfig.json')
        log('[verify] run: tsc --noEmit --noUnusedLocals --noUnusedParameters')
        const tscResult = await exec(
          process.execPath,
          [tscScript, '--noEmit', '--noUnusedLocals', '--noUnusedParameters', '-p', tsconfigPath],
          { cwd: rootDir, env, shell: false }
        )
        if (tscResult.code !== 0) return tscResult.code
        const knipScript = resolveKnipScriptPath(rootDir)
        log('[verify] run: knip')
        const knipResult = await exec(process.execPath, [knipScript], {
          cwd: rootDir,
          env,
          shell: false
        })
        return knipResult.code
      }
    }
  ]
}

export async function runVerify(options = {}) {
  const stages = createVerifyStages(options)
  return runStages(stages, { log: options.log ?? console.log })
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
  runVerify({ rootDir: repoRoot })
    .then((result) => {
      if (!result.ok) process.exitCode = result.exitCode
    })
    .catch((error) => {
      console.error('[verify] unexpected error:', error)
      process.exitCode = 1
    })
}
