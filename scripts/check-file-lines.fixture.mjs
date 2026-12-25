import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { lstatSync, realpathSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildIsolatedGitEnv } from './check-file-lines.mjs'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PHYSICAL_REPO_ROOT = realpathSync.native(REPO_ROOT)
const CHECK_SCRIPT_PATH = path.join(REPO_ROOT, 'scripts', 'check-file-lines.mjs')

const BASE_REF_ENV_KEYS = new Set(['CURATOR_FILE_LINE_BASE_REF', 'GITHUB_BASE_REF'])

export function buildIsolatedTestEnv(extraEnv = {}) {
  const cleanEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || BASE_REF_ENV_KEYS.has(key.toUpperCase())) continue
    cleanEnv[key] = value
  }
  return { ...cleanEnv, ...extraEnv }
}

export function makeLines(count, lineEnding = '\n') {
  if (count === 0) return ''
  return `${Array.from({ length: count }, (_, index) => `export const line_${index + 1} = ${index + 1}`).join(lineEnding)}${lineEnding}`
}

function isWithinPhysicalRoot(physicalRoot, physicalCandidate) {
  const rel = path.relative(physicalRoot, physicalCandidate)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
}

function tryLstat(targetPath) {
  try {
    return lstatSync(targetPath)
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return null
    throw error
  }
}

function assertSafeRootDir(rootDir) {
  const resolvedRoot = path.resolve(rootDir)
  const relFromRepo = path.relative(REPO_ROOT, resolvedRoot)
  const insideRepo =
    relFromRepo === '' ||
    (relFromRepo !== '..' && !relFromRepo.startsWith(`..${path.sep}`) && !path.isAbsolute(relFromRepo))
  if (insideRepo) {
    let current = REPO_ROOT
    const segments = relFromRepo ? relFromRepo.split(path.sep).filter(Boolean) : []
    for (const segment of segments) {
      current = path.join(current, segment)
      const stat = tryLstat(current)
      if (!stat) break
      if (stat.isSymbolicLink()) {
        throw new Error(`Fixture root crosses symlink/junction: ${current}`)
      }
      const physicalCurrent = realpathSync.native(current)
      if (!isWithinPhysicalRoot(PHYSICAL_REPO_ROOT, physicalCurrent)) {
        throw new Error(`Fixture root escapes physical repo root: ${current}`)
      }
    }
    return resolvedRoot
  }
  const stat = tryLstat(resolvedRoot)
  if (stat?.isSymbolicLink()) {
    throw new Error(`Fixture root cannot be a symlink/junction: ${resolvedRoot}`)
  }
  return resolvedRoot
}

function assertSafeExistingAncestors(baseDir, normalizedSegments) {
  const resolvedBase = assertSafeRootDir(baseDir)
  const baseStat = tryLstat(resolvedBase)
  if (!baseStat) return
  if (baseStat.isSymbolicLink()) {
    throw new Error(`Base directory cannot be a symlink/junction: ${resolvedBase}`)
  }
  const physicalBase = realpathSync.native(resolvedBase)
  let current = resolvedBase
  for (const segment of normalizedSegments) {
    current = path.join(current, segment)
    const stat = tryLstat(current)
    if (!stat) break
    if (stat.isSymbolicLink()) {
      throw new Error(`Fixture path crosses symlink/junction: ${current}`)
    }
    const physicalCurrent = realpathSync.native(current)
    if (!isWithinPhysicalRoot(physicalBase, physicalCurrent)) {
      throw new Error(`Fixture path escapes physical root: ${current}`)
    }
  }
}

function resolveSafeFixturePath(rootDir, segments) {
  const resolvedRoot = assertSafeRootDir(rootDir)
  const resolvedTarget = path.resolve(resolvedRoot, ...segments)
  const relative = path.relative(resolvedRoot, resolvedTarget)
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(`Fixture path escapes fixture root: ${segments.join('/')}`)
  }
  const normalizedSegments = relative.split(path.sep).filter(Boolean)
  assertSafeExistingAncestors(resolvedRoot, normalizedSegments)
  return { target: resolvedTarget, normalizedSegments }
}

async function ensureSafeTmpRoot(repoRoot, tmpDirName = '.tmp-test') {
  const resolvedRepo = assertSafeRootDir(repoRoot)
  const { target: tmpRoot, normalizedSegments } = resolveSafeFixturePath(resolvedRepo, [tmpDirName])
  await mkdir(tmpRoot, { recursive: true })
  assertSafeExistingAncestors(resolvedRepo, normalizedSegments)
  return tmpRoot
}

export async function withIsolatedWorkspace(callback, { repoRoot = REPO_ROOT, removeDir } = {}) {
  const tmpRoot = await ensureSafeTmpRoot(repoRoot)
  const workspaceRoot = await mkdtemp(path.join(tmpRoot, 'check-file-lines-'))
  let hasPrimaryError = false
  let primaryError
  let hasCleanupError = false
  let cleanupError
  let outcome
  try {
    outcome = await callback(workspaceRoot)
  } catch (error) {
    hasPrimaryError = true
    primaryError = error
  } finally {
    try {
      if (removeDir) await removeDir(workspaceRoot)
      else await rm(workspaceRoot, { recursive: true, force: true })
    } catch (error) {
      hasCleanupError = true
      cleanupError = error
    }
  }
  if (hasPrimaryError && hasCleanupError) {
    throw new AggregateError([primaryError, cleanupError], 'Workspace test and cleanup both failed')
  }
  if (hasPrimaryError) throw primaryError
  if (hasCleanupError) throw cleanupError
  return outcome
}

export async function writeFixtureFile(rootDir, segments, content) {
  const resolvedRoot = assertSafeRootDir(rootDir)
  const { target, normalizedSegments } = resolveSafeFixturePath(resolvedRoot, segments)
  await mkdir(resolvedRoot, { recursive: true })
  assertSafeRootDir(resolvedRoot)
  assertSafeExistingAncestors(resolvedRoot, normalizedSegments)
  await mkdir(path.dirname(target), { recursive: true })
  assertSafeExistingAncestors(resolvedRoot, normalizedSegments)
  await writeFile(target, content, 'utf8')
  return target
}

export async function writeBudget(rootDir, budget) {
  const payload = typeof budget === 'string' ? budget : `${JSON.stringify(budget, null, 2)}\n`
  return writeFixtureFile(rootDir, ['scripts', 'file-line-budget.json'], payload)
}

export function runCli(args, cwd = REPO_ROOT, env = buildIsolatedTestEnv()) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CHECK_SCRIPT_PATH, ...args], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.on('error', reject)
    child.on('close', (code, signal) => {
      resolve({ code: signal ? 1 : (code ?? 1), signal: signal ?? null, stdout, stderr })
    })
  })
}

function assertGitRepoOwnership(cwd, env) {
  const physicalCwd = realpathSync.native(path.resolve(cwd))
  const toplevel = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false
  }).trim()
  assert.equal(realpathSync.native(toplevel), physicalCwd, 'git toplevel must equal temp repo')

  const gitDirRaw = execFileSync('git', ['rev-parse', '--git-dir'], {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false
  }).trim()
  const physicalGitDir = realpathSync.native(path.resolve(cwd, gitDirRaw))
  assert.equal(
    isWithinPhysicalRoot(physicalCwd, physicalGitDir),
    true,
    `git-dir must live strictly inside temp repo: ${physicalGitDir}`
  )
}

export function runGit(cwd, args, baseEnv = process.env) {
  const isolatedEnv = buildIsolatedGitEnv(cwd, baseEnv)
  const subcommand = args[0]
  if (subcommand === 'config' || subcommand === 'add' || subcommand === 'commit') {
    assertGitRepoOwnership(cwd, isolatedEnv)
  }
  return execFileSync('git', args, {
    cwd,
    env: isolatedEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false
  })
}

export function initGitRepo(cwd, { email = 'verify@curator.local', name = 'Curator Verify', baseEnv = process.env } = {}) {
  runGit(cwd, ['init', '-b', 'main'], baseEnv)
  runGit(cwd, ['config', 'user.email', email], baseEnv)
  runGit(cwd, ['config', 'user.name', name], baseEnv)
}

export function commitAll(cwd, message, baseEnv = process.env) {
  runGit(cwd, ['add', '-A'], baseEnv)
  runGit(cwd, ['commit', '-m', message], baseEnv)
}
