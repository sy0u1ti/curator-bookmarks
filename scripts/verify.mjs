import { spawn } from 'node:child_process'
import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { getEgoExecutable, parseEgoSpaceArg } from '../src/testing/ego-qa-extension.mjs'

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

export function resolveTscScriptPath(rootDir) {
  const localTsc = path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc')
  if (existsSync(localTsc)) return localTsc
  const manifest = createRequire(import.meta.url).resolve('typescript/package.json')
  return path.join(path.dirname(manifest), 'bin', 'tsc')
}

function resolveKnipScriptPath(rootDir) {
  const localKnip = path.join(rootDir, 'node_modules', 'knip', 'bin', 'knip.js')
  if (existsSync(localKnip)) return localKnip
  return path.resolve(path.dirname(createRequire(import.meta.url).resolve('knip')), '..', 'bin', 'knip.js')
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

async function timeStep(log, label, run) {
  const start = performance.now()
  let code
  try {
    code = await run()
    return code
  } finally {
    const status = code === 0 ? 'passed' : 'failed'
    log(`[verify] ${label} ${Math.round(performance.now() - start)}ms ${status}`)
  }
}

export async function runStages(stages, { log = console.log } = {}) {
  const start = performance.now()
  const executedStages = []
  try {
    for (const [index, stage] of stages.entries()) {
      log(`[verify] stage ${index + 1}/${stages.length}: ${stage.name}`)
      executedStages.push(stage.name)
      const exitCode = await timeStep(log, `stage time: ${stage.name}`, () => stage.run())
      if (exitCode !== 0) {
        log(`[verify] failed at stage ${stage.name} (exit code ${exitCode})`)
        return { ok: false, exitCode, failedStage: stage.name, executedStages }
      }
    }
    log(`[verify] all ${stages.length} stages passed`)
    return { ok: true, exitCode: 0, failedStage: null, executedStages }
  } finally {
    log(`[verify] total time: ${Math.round(performance.now() - start)}ms`)
  }
}

async function runTestGroups(groups, workers) {
  if (!Number.isInteger(workers) || workers < 1) throw new RangeError('Expected a positive worker count')
  const pending = groups.values()
  const errors = []
  let exitCode = 0
  async function worker() {
    while (exitCode === 0) {
      const { value, done } = pending.next()
      if (done) return
      try {
        for (const run of value) {
          if (exitCode !== 0) return
          const code = await run()
          if (code !== 0 && exitCode === 0) exitCode = code
        }
      } catch (error) {
        errors.push(error)
        exitCode ||= 1
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(workers, groups.length) }, worker))
  if (errors.length === 1) throw errors[0]
  if (errors.length > 1) throw new AggregateError(errors, 'Test workers failed')
  return exitCode
}

function createVerifyStages({
  rootDir = process.cwd(),
  env = process.env,
  exec = runCommand,
  testWorkers = Math.min(4, Math.ceil(availableParallelism() / 2)),
  browserWorkers = availableParallelism() >= 4 ? 2 : 1,
  log = console.log
} = {}, space = null) {
  const runStep = (label, command, args, stepEnv = env, shell = false) => {
    log(`[verify] run: ${label}`)
    return timeStep(log, `command time: ${label}`, async () => {
      const result = await exec(command, args, { cwd: rootDir, env: stepEnv, shell })
      return result.code
    })
  }

  const runNodeScript = (scriptPath, scriptEnv = env) =>
    runStep(`node ${toPosixRelative(rootDir, scriptPath)}`, process.execPath, [scriptPath], scriptEnv)

  const runNpmScript = (npmArgs, scriptEnv = env) => {
    const { command, args, shell } = resolveNpmCommand(npmArgs, scriptEnv)
    return runStep(`npm ${npmArgs.join(' ')}`, command, args, scriptEnv, shell)
  }

  const checkSpace = () => runStep('check Ego TaskSpace ' + space, getEgoExecutable(), [
    'nodejs', '-e',
    `const current = (await listTaskSpaces()).find(item => item.id === ${space}); ` +
    `if (current?.ownership !== 'agent') throw new Error('Ego TaskSpace ${space} missing or not agent-owned')`
  ])

  return [
    {
      name: 'format-and-lint',
      async run() {
        if (space) {
          const code = await checkSpace()
          if (code !== 0) return code
        }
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

        const isolatedScript = path.join(rootDir, 'scripts', 'verify-real-run.verify.test.mjs')
        const sharedScripts = scriptTests.filter((file) => file !== isolatedScript)
        const groups = [
          [() => runNpmScript(['run', 'test:core'])],
          [() => runNpmScript(['run', 'test:search'])],
          ...sharedScripts.map((file) => [() => runNodeScript(file)]),
          unitTests.map((file) => () => runNodeScript(file))
        ]
        const code = await runTestGroups(groups, testWorkers)
        if (code !== 0) return code

        if (space) {
          log(`[verify] Optional verify:isolated (not run): verify-real-run.verify.test.mjs, ${browserTests.length} isolated browser files, verify-real-run.mjs`)
          return 0
        }
        const browserEnv = { ...env, CURATOR_HEADLESS: '1' }
        if (scriptTests.includes(isolatedScript)) {
          const isolatedCode = await runNodeScript(isolatedScript, browserEnv)
          if (isolatedCode !== 0) return isolatedCode
        }
        log(`[verify] browser workers: ${browserWorkers}`)
        const browserGroups = browserTests.map((file) => [() => runNodeScript(file, browserEnv)])
        return runTestGroups(browserGroups, Math.min(2, browserWorkers))
      }
    },
    {
      name: space ? 'ego-task-space' : 'real-run',
      async run() {
        if (space) {
          const code = await checkSpace()
          if (code !== 0) return code
          const script = path.join(rootDir, 'src', 'extension-bookmark-management-browser.test.mjs')
          return runStep('Curator QA --space ' + space, process.execPath, [script, '--space', String(space), '--temporary-output'])
        }
        return runNodeScript(path.join(rootDir, 'scripts', 'verify-real-run.mjs'), {
          ...env,
          CURATOR_HEADLESS: '1'
        })
      }
    },
    {
      name: 'mechanical-rules',
      async run() {
        const sizeCode = await runNodeScript(path.join(rootDir, 'scripts', 'check-worker-size.mjs'))
        if (sizeCode !== 0) return sizeCode
        const lineBudgetScript = path.join(rootDir, 'scripts', 'check-file-lines.mjs')
        const lineBudgetCode = await runStep(
          `node ${toPosixRelative(rootDir, lineBudgetScript)} --verify-base`,
          process.execPath,
          [lineBudgetScript, '--verify-base']
        )
        if (lineBudgetCode !== 0) return lineBudgetCode
        const tscScript = resolveTscScriptPath(rootDir)
        const tsconfigPath = path.join(rootDir, 'tsconfig.json')
        const tscCode = await runStep(
          'tsc --noEmit --noUnusedLocals --noUnusedParameters',
          process.execPath,
          [tscScript, '--noEmit', '--noUnusedLocals', '--noUnusedParameters', '-p', tsconfigPath]
        )
        if (tscCode !== 0) return tscCode
        return runStep('knip', process.execPath, [resolveKnipScriptPath(rootDir)])
      }
    }
  ]
}

export async function runVerify(options = {}) {
  const stages = createVerifyStages(options)
  return runStages(stages, { log: options.log ?? console.log })
}

export async function runLocalVerify({ space, log = console.log, ...options } = {}) {
  if (!Number.isSafeInteger(space) || space < 1) throw new Error('Expected --space <Ego TaskSpace id>')
  const localLog = (line) => log(line.replace('[verify]', '[verify:local]'))
  localLog('[verify] Curator QA in Ego TaskSpace ' + space + ' (local gate, not full verify:isolated)')
  return runStages(createVerifyStages({ ...options, log: localLog }, space), { log: localLog })
}

function isMainModule() {
  if (!process.argv[1]) return false
  const selfPath = fileURLToPath(import.meta.url)
  const entryPath = path.resolve(process.argv[1])
  if (!existsSync(entryPath)) return false
  return realpathSync.native(selfPath) === realpathSync.native(entryPath)
}

async function main(args) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const local = args[0] === '--local' && args.length === 3 && args[1] === '--space'
  if (!local && !(args.length === 1 && args[0] === '--isolated')) {
    throw new Error('Use npm run verify -- --space <Ego TaskSpace id>')
  }
  const space = local ? parseEgoSpaceArg(args) : null
  const dist = path.join(repoRoot, 'dist')
  if (existsSync(dist) && (lstatSync(dist).isSymbolicLink() || !lstatSync(path.join(repoRoot, '.git')).isFile())) {
    throw new Error('Refusing to overwrite dist. Run in a separate Git worktree.')
  }
  if (!existsSync(path.join(repoRoot, 'node_modules', 'typescript', 'bin', 'tsc'))) {
    throw new Error('Missing worktree dependencies. Run npm ci --prefer-offline first.')
  }
  return local ? runLocalVerify({ rootDir: repoRoot, space }) : runVerify({ rootDir: repoRoot })
}

if (isMainModule()) {
  main(process.argv.slice(2))
    .then((result) => {
      if (!result.ok) process.exitCode = result.exitCode
    })
    .catch((error) => {
      console.error('[verify] unexpected error:', error)
      process.exitCode = 1
    })
}
