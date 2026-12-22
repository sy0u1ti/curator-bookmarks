import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, realpathSync } from 'node:fs'
import { mkdir, readdir, rmdir, symlink, unlink } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ISOLATED_RUN_PREFIX, cleanupIsolatedRunDir } from '../src/testing/isolated-browser.mjs'
import { REAL_RUN_PREFIX } from './verify-real-run.mjs'
import { assertIsolatedBuildManifest, resolveNpmCommand } from './verify.mjs'

function runCaptured(command, args, { cwd, env = process.env, shell = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, shell, stdio: ['ignore', 'pipe', 'pipe'] })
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
      resolve({ code: signal ? 1 : (code ?? 1), signal, stdout, stderr })
    })
  })
}

async function runGit(args, cwd) {
  const result = await runCaptured('git', args, { cwd })
  if (result.code !== 0) {
    throw new Error(
      `git ${args.join(' ')} failed (exit ${result.code}): ${(result.stderr || result.stdout).trim()}`
    )
  }
  return result.stdout.trim()
}

async function resolveSharedNodeModules(repoRoot) {
  const direct = path.join(repoRoot, 'node_modules')
  if (existsSync(direct)) return direct

  const gitCommonDirRaw = await runGit(['rev-parse', '--git-common-dir'], repoRoot)
  const gitCommonDir = path.resolve(repoRoot, gitCommonDirRaw)
  const commonParentModules = path.resolve(gitCommonDir, '..', 'node_modules')
  if (existsSync(commonParentModules)) return commonParentModules

  throw new Error(
    `Could not locate shared node_modules (checked "${direct}" and "${commonParentModules}")`
  )
}

async function removeNodeModulesLink(linkPath) {
  if (!existsSync(linkPath)) return
  const stats = lstatSync(linkPath)
  if (!stats.isSymbolicLink()) {
    throw new Error(`Refusing to unlink non-symlink node_modules at "${linkPath}"`)
  }
  if (process.platform === 'win32') {
    await rmdir(linkPath)
  } else {
    await unlink(linkPath)
  }
}

const BROWSER_TEMP_PREFIXES = [`${REAL_RUN_PREFIX}-`, `${ISOLATED_RUN_PREFIX}-`, 'ws-', 'sf-', 'ob-', 'ca-', 'cb-', 'st-']

async function findBrowserTempResidue(worktreeDir) {
  const tmpDir = path.join(worktreeDir, '.tmp-test')
  if (!existsSync(tmpDir)) return []
  const entries = await readdir(tmpDir)
  return entries.filter((name) => BROWSER_TEMP_PREFIXES.some((prefix) => name.startsWith(prefix)))
}

function normalizeComparablePath(targetPath) {
  const resolved = existsSync(targetPath) ? realpathSync.native(targetPath) : path.resolve(targetPath)
  const posix = resolved.split(path.sep).join(path.posix.sep)
  return process.platform === 'win32' ? posix.toLowerCase() : posix
}

/**
 * Creates two detached worktrees at HEAD, runs npm run verify concurrently in both, and cleans up.
 */
export async function runConcurrentWorktreesVerify({
  repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  env = process.env,
  log = console.log
} = {}) {
  const runId = `verify-concurrency-${randomUUID().replace(/-/g, '').slice(0, 6)}`
  const concurrencyRoot = path.join(repoRoot, '.tmp-test', runId)
  const worktrees = [
    { label: 'wt-a', dir: path.join(concurrencyRoot, 'a') },
    { label: 'wt-b', dir: path.join(concurrencyRoot, 'b') }
  ]
  const createdWorktrees = []
  const linkedNodeModules = []

  const sourceNodeModules = await resolveSharedNodeModules(repoRoot)
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  await mkdir(concurrencyRoot, { recursive: true })

  let primaryError = null
  try {
    log(`[verify-concurrency] creating 2 detached worktrees under ${concurrencyRoot}`)
    for (const wt of worktrees) {
      await runGit(['worktree', 'add', '--detach', wt.dir, 'HEAD'], repoRoot)
      createdWorktrees.push(wt)
      const targetNodeModules = path.join(wt.dir, 'node_modules')
      await symlink(sourceNodeModules, targetNodeModules, linkType)
      linkedNodeModules.push(targetNodeModules)
    }

    log('[verify-concurrency] starting concurrent npm run verify in wt-a and wt-b')
    const invocation = resolveNpmCommand(['run', 'verify'], env)
    const results = await Promise.all(
      worktrees.map(async (wt) => {
        const startedAt = Date.now()
        const run = await runCaptured(invocation.command, invocation.args, {
          cwd: wt.dir,
          env,
          shell: invocation.shell
        })
        return {
          ...wt,
          ...run,
          durationMs: Date.now() - startedAt
        }
      })
    )

    for (const result of results) {
      if (result.code !== 0) {
        const detail = [result.stdout.trim(), result.stderr.trim()].filter(Boolean).join('\n')
        throw new Error(
          `[${result.label}] npm run verify failed (exit ${result.code}):\n${detail}`
        )
      }
      log(`[verify-concurrency] ${result.label} passed in ${(result.durationMs / 1000).toFixed(1)}s`)
      await assertIsolatedBuildManifest(result.dir)
      const residue = await findBrowserTempResidue(result.dir)
      assert.deepEqual(
        residue,
        [],
        `[${result.label}] left isolated browser temp residue: ${residue.join(', ')}`
      )
    }

    log('[verify-concurrency] both worktrees passed with independent dist/manifest.json and zero key leakage')
    return { ok: true, runId, results }
  } catch (error) {
    primaryError = error
    throw error
  } finally {
    const cleanupErrors = []
    for (const linkPath of linkedNodeModules) {
      try {
        await removeNodeModulesLink(linkPath)
      } catch (error) {
        cleanupErrors.push(`unlink ${linkPath}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    for (const wt of createdWorktrees) {
      try {
        await runGit(['worktree', 'remove', '--force', wt.dir], repoRoot)
      } catch (error) {
        cleanupErrors.push(`worktree remove ${wt.label}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    try {
      await cleanupIsolatedRunDir(concurrencyRoot)
    } catch (error) {
      cleanupErrors.push(`remove ${concurrencyRoot}: ${error instanceof Error ? error.message : String(error)}`)
    }
    try {
      await runGit(['worktree', 'prune'], repoRoot)
    } catch (error) {
      cleanupErrors.push(`worktree prune: ${error instanceof Error ? error.message : String(error)}`)
    }

    try {
      const listOutput = await runGit(['worktree', 'list', '--porcelain'], repoRoot)
      const registeredPaths = listOutput
        .split(/\r?\n/)
        .filter((line) => line.startsWith('worktree '))
        .map((line) => normalizeComparablePath(line.slice('worktree '.length).trim()))
      for (const wt of worktrees) {
        const normalizedWt = normalizeComparablePath(wt.dir)
        if (registeredPaths.includes(normalizedWt)) {
          cleanupErrors.push(`worktree still listed after prune: ${wt.dir}`)
        }
      }
    } catch (error) {
      cleanupErrors.push(`worktree list check: ${error instanceof Error ? error.message : String(error)}`)
    }

    if (cleanupErrors.length > 0) {
      const detail = `verify-concurrency cleanup failed: ${cleanupErrors.join('; ')}`
      if (!primaryError) throw new Error(detail)
      log(`[verify-concurrency] ${detail}`)
    }
  }
}

function isMainModule() {
  if (!process.argv[1]) return false
  const selfPath = fileURLToPath(import.meta.url)
  const entryPath = path.resolve(process.argv[1])
  if (!existsSync(entryPath)) return false
  return realpathSync.native(selfPath) === realpathSync.native(entryPath)
}

if (isMainModule()) {
  runConcurrentWorktreesVerify().catch((error) => {
    console.error('[verify-concurrency] failed:', error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
