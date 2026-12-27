import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { lstat, mkdir, readdir, readFile, rmdir, symlink, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ISOLATED_RUN_PREFIX,
  cleanupIsolatedRunDir,
  createExclusiveIsolatedDir
} from '../src/testing/isolated-browser.mjs'
import { REAL_RUN_PREFIX } from './verify-real-run.mjs'
import { assertIsolatedBuildManifest, resolveNpmCommand } from './verify.mjs'

const BROWSER_TEMP_PREFIXES = [
  `${REAL_RUN_PREFIX}-`,
  `${ISOLATED_RUN_PREFIX}-`,
  'ws-',
  'sf-',
  'ob-',
  'ca-',
  'cb-',
  'st-',
  'rd-',
  'wk-',
  'sd-',
  'sb-',
  'su-',
  'ex-',
  'sl-',
  'cl-',
  'cg-'
]

function formatError(error) {
  return error instanceof Error ? error.message : String(error)
}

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

async function resolveSharedNodeModules(repoRoot, gitRunner) {
  const direct = path.join(repoRoot, 'node_modules')
  if (existsSync(direct)) return direct

  const gitCommonDirRaw = await gitRunner(['rev-parse', '--git-common-dir'], repoRoot)
  const gitCommonDir = path.resolve(repoRoot, gitCommonDirRaw)
  const commonParentModules = path.resolve(gitCommonDir, '..', 'node_modules')
  if (existsSync(commonParentModules)) return commonParentModules

  throw new Error(
    `Could not locate shared node_modules (checked "${direct}" and "${commonParentModules}")`
  )
}

async function assertPathMissingViaLstat(targetPath) {
  try {
    await lstat(targetPath)
    throw new Error(`Expected path to be absent after unlink, but lstat still found "${targetPath}"`)
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return
    throw error
  }
}

async function safelyRemoveNodeModulesLink(linkPath) {
  let stats = null
  try {
    stats = await lstat(linkPath)
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return
    throw error
  }
  if (!stats.isSymbolicLink()) {
    throw new Error(`Refusing to unlink non-symlink node_modules at "${linkPath}"`)
  }
  if (process.platform === 'win32') {
    await rmdir(linkPath)
  } else {
    await unlink(linkPath)
  }
  await assertPathMissingViaLstat(linkPath)
}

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
 * Creates two detached worktrees at HEAD, runs npm run verify:isolated concurrently in both, and cleans up.
 */
export async function runConcurrentWorktreesVerify({
  repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
  runId = `verify-concurrency-${randomUUID().replace(/-/g, '').slice(0, 6)}`,
  env = process.env,
  log = console.log,
  runProcess = runCaptured,
  gitRunner = runGit,
  unlinkNodeModules = safelyRemoveNodeModulesLink
} = {}) {
  const sourceNodeModules = await resolveSharedNodeModules(repoRoot, gitRunner)
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'

  let concurrencyRoot = null
  let ownsConcurrencyRoot = false
  const worktrees = []
  let primaryError = null
  let successResult = null
  const cleanupErrors = []

  try {
    concurrencyRoot = await createExclusiveIsolatedDir(repoRoot, runId)
    ownsConcurrencyRoot = true

    for (const [label, subdir] of [
      ['wt-a', 'a'],
      ['wt-b', 'b']
    ]) {
      const dir = path.join(concurrencyRoot, subdir)
      const sentinelName = `concurrency-sentinel-${label}-${randomUUID().slice(0, 8)}.txt`
      worktrees.push({
        label,
        dir,
        nodeModulesLinkPath: path.join(dir, 'node_modules'),
        sentinelName,
        sentinelPath: path.join(dir, '.tmp-test', sentinelName),
        sentinelContent: `sentinel:${runId}:${label}:${randomUUID()}`,
        worktreeAdded: false,
        nodeModulesLinked: false
      })
    }

    log(`[verify-concurrency] creating 2 detached worktrees under ${concurrencyRoot}`)
    for (const wt of worktrees) {
      await gitRunner(['worktree', 'add', '--detach', wt.dir, 'HEAD'], repoRoot)
      wt.worktreeAdded = true
      await symlink(sourceNodeModules, wt.nodeModulesLinkPath, linkType)
      wt.nodeModulesLinked = true
      await mkdir(path.dirname(wt.sentinelPath), { recursive: true })
      await writeFile(wt.sentinelPath, wt.sentinelContent, 'utf8')
    }

    log('[verify-concurrency] starting concurrent npm run verify:isolated in wt-a and wt-b')
    const invocation = resolveNpmCommand(['run', 'verify:isolated'], env)
    const settled = await Promise.allSettled(
      worktrees.map(async (wt) => {
        const startedAt = Date.now()
        const run = await runProcess(invocation.command, invocation.args, {
          cwd: wt.dir,
          env,
          shell: invocation.shell
        })
        return {
          wt,
          ...run,
          durationMs: Date.now() - startedAt
        }
      })
    )

    const runFailures = []
    const results = []
    for (let index = 0; index < settled.length; index += 1) {
      const outcome = settled[index]
      const wt = worktrees[index]
      if (outcome.status === 'rejected') {
        runFailures.push(`[${wt.label}] spawn/run failed: ${formatError(outcome.reason)}`)
        continue
      }
      const value = outcome.value
      if (value.code !== 0) {
        const detail = [value.stdout.trim(), value.stderr.trim()].filter(Boolean).join('\n')
        runFailures.push(`[${wt.label}] npm run verify:isolated failed (exit ${value.code}):\n${detail}`)
        continue
      }
      results.push(value)
    }
    if (runFailures.length > 0) {
      throw new Error(runFailures.join('\n'))
    }

    const verifiedArtifacts = []
    for (const result of results) {
      const { wt } = result
      log(`[verify-concurrency] ${wt.label} passed in ${(result.durationMs / 1000).toFixed(1)}s`)
      let actualSentinel = null
      try {
        actualSentinel = await readFile(wt.sentinelPath, 'utf8')
      } catch (error) {
        throw new Error(
          `[${wt.label}] concurrency sentinel missing or unreadable at "${wt.sentinelPath}": ${formatError(error)}`,
          { cause: error }
        )
      }
      assert.equal(
        actualSentinel,
        wt.sentinelContent,
        `[${wt.label}] concurrency sentinel content was modified`
      )

      await assertIsolatedBuildManifest(wt.dir)
      const distDir = path.join(wt.dir, 'dist')
      const manifestPath = path.join(distDir, 'manifest.json')
      const buildInfoPath = path.join(distDir, 'build-info.json')
      const buildInfo = JSON.parse(await readFile(buildInfoPath, 'utf8'))
      assert.equal(
        typeof buildInfo.buildId === 'string' && buildInfo.buildId.length > 0,
        true,
        `[${wt.label}] dist/build-info.json must contain a non-empty buildId`
      )

      const residue = await findBrowserTempResidue(wt.dir)
      assert.deepEqual(
        residue,
        [],
        `[${wt.label}] left isolated browser temp residue: ${residue.join(', ')}`
      )

      verifiedArtifacts.push({
        label: wt.label,
        sentinelName: wt.sentinelName,
        tmpDir: path.join(wt.dir, '.tmp-test'),
        distRealpath: normalizeComparablePath(distDir),
        manifestRealpath: normalizeComparablePath(manifestPath),
        buildId: buildInfo.buildId
      })
    }

    const [artifactA, artifactB] = verifiedArtifacts
    assert.notEqual(
      artifactA.distRealpath,
      artifactB.distRealpath,
      'Concurrent worktrees must produce independent dist realpaths'
    )
    assert.notEqual(
      artifactA.manifestRealpath,
      artifactB.manifestRealpath,
      'Concurrent worktrees must produce independent dist/manifest.json realpaths'
    )
    assert.notEqual(
      artifactA.buildId,
      artifactB.buildId,
      'Concurrent worktrees must produce distinct dist/build-info.json buildId values'
    )
    assert.equal(
      existsSync(path.join(artifactA.tmpDir, artifactB.sentinelName)),
      false,
      'Worktree B sentinel must not appear inside worktree A'
    )
    assert.equal(
      existsSync(path.join(artifactB.tmpDir, artifactA.sentinelName)),
      false,
      'Worktree A sentinel must not appear inside worktree B'
    )

    log(
      `[verify-concurrency] both worktrees passed with intact sentinels, independent dist realpaths, distinct buildIds (${artifactA.buildId} vs ${artifactB.buildId}), and zero key leakage`
    )
    successResult = { ok: true, runId, results, artifacts: verifiedArtifacts }
  } catch (error) {
    primaryError = error
  } finally {
    let unsafeToRemoveRoot = false
    const skippedWorktrees = new Set()

    for (const wt of worktrees) {
      if (!wt.worktreeAdded && !wt.nodeModulesLinked) continue
      let linkConfirmedGone = false
      try {
        await unlinkNodeModules(wt.nodeModulesLinkPath)
        await assertPathMissingViaLstat(wt.nodeModulesLinkPath)
        linkConfirmedGone = true
      } catch (error) {
        unsafeToRemoveRoot = true
        skippedWorktrees.add(normalizeComparablePath(wt.dir))
        cleanupErrors.push(
          `unlink ${wt.nodeModulesLinkPath} failed (${formatError(error)}); skipped git worktree remove --force for ${wt.label} and skipped recursive deletion of ${concurrencyRoot} to protect shared node_modules`
        )
      }

      if (!linkConfirmedGone) continue
      if (wt.worktreeAdded) {
        try {
          await gitRunner(['worktree', 'remove', '--force', wt.dir], repoRoot)
        } catch (error) {
          unsafeToRemoveRoot = true
          cleanupErrors.push(`worktree remove ${wt.label}: ${formatError(error)}`)
        }
      }
    }

    if (ownsConcurrencyRoot && concurrencyRoot && !unsafeToRemoveRoot) {
      try {
        await cleanupIsolatedRunDir(concurrencyRoot)
      } catch (error) {
        cleanupErrors.push(`remove ${concurrencyRoot}: ${formatError(error)}`)
      }
    }

    const addedWorktrees = worktrees.filter((wt) => wt.worktreeAdded)
    if (addedWorktrees.length > 0) {
      try {
        const listOutput = await gitRunner(['worktree', 'list', '--porcelain'], repoRoot)
        const registeredPaths = listOutput
          .split(/\r?\n/)
          .filter((line) => line.startsWith('worktree '))
          .map((line) => normalizeComparablePath(line.slice('worktree '.length).trim()))
        for (const wt of addedWorktrees) {
          const normalizedWt = normalizeComparablePath(wt.dir)
          if (skippedWorktrees.has(normalizedWt)) continue
          if (registeredPaths.includes(normalizedWt)) {
            cleanupErrors.push(`worktree still listed after removal: ${wt.dir}`)
          }
        }
      } catch (error) {
        cleanupErrors.push(`worktree list check: ${formatError(error)}`)
      }
    }
  }

  if (primaryError && cleanupErrors.length > 0) {
    throw new Error(
      `${formatError(primaryError)}\nverify-concurrency cleanup also failed: ${cleanupErrors.join('; ')}`,
      { cause: primaryError }
    )
  }
  if (primaryError) throw primaryError
  if (cleanupErrors.length > 0) {
    throw new Error(`verify-concurrency cleanup failed: ${cleanupErrors.join('; ')}`)
  }
  return successResult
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
    console.error('[verify-concurrency] failed:', formatError(error))
    process.exitCode = 1
  })
}
