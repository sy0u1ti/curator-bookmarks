import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { cleanupIsolatedRunDir } from '../src/testing/isolated-browser.mjs'
import { runConcurrentWorktreesVerify } from './verify-concurrent-worktrees.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TMP_TEST_ROOT = path.join(REPO_ROOT, '.tmp-test')

function runGitCaptured(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`git ${args.join(' ')} failed (${code}): ${(stderr || stdout).trim()}`))
        return
      }
      resolve(stdout.trim())
    })
  })
}

async function withTempGitRepo(fn) {
  await mkdir(TMP_TEST_ROOT, { recursive: true })
  const tempRepo = await mkdtemp(path.join(TMP_TEST_ROOT, 'cg-'))
  try {
    await runGitCaptured(['init'], tempRepo)
    await runGitCaptured(['config', 'user.email', 'verify@example.invalid'], tempRepo)
    await runGitCaptured(['config', 'user.name', 'Verify'], tempRepo)
    await writeFile(path.join(tempRepo, 'README.md'), 'temp repo\n', 'utf8')
    await mkdir(path.join(tempRepo, 'node_modules', 'marker-pkg'), { recursive: true })
    await writeFile(
      path.join(tempRepo, 'node_modules', 'marker-pkg', 'index.js'),
      'export const intact = true\n',
      'utf8'
    )
    await runGitCaptured(['add', 'README.md'], tempRepo)
    await runGitCaptured(['commit', '-m', 'init'], tempRepo)
    return await fn(tempRepo)
  } finally {
    await cleanupIsolatedRunDir(tempRepo)
  }
}

async function writeFakeBuildOutputs(worktreeDir, buildId) {
  const distDir = path.join(worktreeDir, 'dist')
  await mkdir(distDir, { recursive: true })
  await writeFile(
    path.join(distDir, 'manifest.json'),
    JSON.stringify({ manifest_version: 3, name: 'Curator', version: '1.0.0' }),
    'utf8'
  )
  await writeFile(
    path.join(distDir, 'build-info.json'),
    JSON.stringify({ buildId }),
    'utf8'
  )
}

async function unlinkIfPresent(linkPath) {
  try {
    const stats = await lstat(linkPath)
    if (!stats.isSymbolicLink()) return
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return
    throw error
  }
  if (process.platform === 'win32') {
    await rmdir(linkPath)
  } else {
    await unlink(linkPath)
  }
}

test('runConcurrentWorktreesVerify refuses existing concurrencyRoot without deleting it', async () => {
  await withTempGitRepo(async (tempRepo) => {
    const existingId = `vc-ex-${randomUUID().slice(0, 6)}`
    const existingRoot = path.join(tempRepo, '.tmp-test', existingId)
    const keepFile = path.join(existingRoot, 'keep.txt')
    await mkdir(existingRoot, { recursive: true })
    await writeFile(keepFile, 'do-not-delete', 'utf8')

    await assert.rejects(
      () =>
        runConcurrentWorktreesVerify({
          repoRoot: tempRepo,
          runId: existingId,
          log: () => {}
        }),
      /Refusing to reuse existing isolated directory/
    )

    assert.equal(await readFile(keepFile, 'utf8'), 'do-not-delete')
  })
})

test('runConcurrentWorktreesVerify skips worktree/root deletion when node_modules unlink fails and never runs git worktree prune', async () => {
  await withTempGitRepo(async (tempRepo) => {
    const gitCalls = []
    const runId = `vc-ul-${randomUUID().slice(0, 6)}`
    const concurrencyRoot = path.join(tempRepo, '.tmp-test', runId)
    const worktreeADir = path.join(concurrencyRoot, 'a')
    const worktreeBDir = path.join(concurrencyRoot, 'b')
    const sharedMarker = path.join(tempRepo, 'node_modules', 'marker-pkg', 'index.js')

    await assert.rejects(
      () =>
        runConcurrentWorktreesVerify({
          repoRoot: tempRepo,
          runId,
          log: () => {},
          gitRunner: async (args, cwd) => {
            gitCalls.push(args)
            return runGitCaptured(args, cwd)
          },
          runProcess: async (_command, _args, { cwd }) => {
            await writeFakeBuildOutputs(cwd, randomUUID())
            return { code: 0, signal: null, stdout: 'ok', stderr: '' }
          },
          unlinkNodeModules: async (linkPath) => {
            if (path.resolve(linkPath) === path.resolve(worktreeADir, 'node_modules')) {
              throw new Error('simulated-unlink-denied')
            }
            await unlinkIfPresent(linkPath)
          }
        }),
      (error) => {
        assert.match(error.message, /simulated-unlink-denied/)
        assert.match(error.message, /skipped/i)
        return true
      }
    )

    // Must never call repo-wide git worktree prune, and must skip removing worktree A and root.
    assert.equal(
      gitCalls.some((args) => args[0] === 'worktree' && args[1] === 'prune'),
      false,
      'Must never invoke repo-wide git worktree prune'
    )
    assert.equal(
      gitCalls.some(
        (args) =>
          args[0] === 'worktree' &&
          args[1] === 'remove' &&
          path.resolve(args[args.length - 1]) === path.resolve(worktreeADir)
      ),
      false,
      'Must skip git worktree remove --force when node_modules link could not be removed'
    )
    assert.equal(existsSync(worktreeADir), true)
    assert.equal(existsSync(worktreeBDir), false)
    assert.equal(await readFile(sharedMarker, 'utf8'), 'export const intact = true\n')

    // Clean up worktree A manually now that we verified safety.
    await unlinkIfPresent(path.join(worktreeADir, 'node_modules'))
    await runGitCaptured(['worktree', 'remove', '--force', worktreeADir], tempRepo)
    await cleanupIsolatedRunDir(concurrencyRoot)
  })
})

test('runConcurrentWorktreesVerify waits for all spawned children via Promise.allSettled before cleanup', async () => {
  await withTempGitRepo(async (tempRepo) => {
    const timeline = []
    const runId = `vc-sp-${randomUUID().slice(0, 6)}`
    let releaseB = null
    let bStarted = null
    const bStartedPromise = new Promise((resolve) => {
      bStarted = resolve
    })

    const verifyPromise = runConcurrentWorktreesVerify({
      repoRoot: tempRepo,
      runId,
      log: () => {},
      gitRunner: async (args, cwd) => {
        if (args[0] === 'worktree' && args[1] === 'remove') {
          timeline.push(`cleanup:remove:${path.basename(args[args.length - 1])}`)
        }
        return runGitCaptured(args, cwd)
      },
      runProcess: async (_command, _args, { cwd }) => {
        const side = path.basename(cwd)
        if (side === 'a') {
          timeline.push('a:spawn-error')
          throw new Error('simulated-spawn-enoent')
        }
        timeline.push('b:started')
        bStarted()
        await new Promise((resolve) => {
          releaseB = resolve
        })
        timeline.push('b:exited')
        return { code: 0, signal: null, stdout: 'ok', stderr: '' }
      }
    })

    await Promise.race([
      bStartedPromise,
      verifyPromise.then(
        () => {
          throw new Error('Expected verifyPromise to wait for side b and reject on side a spawn error')
        },
        (error) => {
          throw error
        }
      )
    ])
    // Yield a microtask + macrotask turn; cleanup must NOT have started while b is still running.
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(
      timeline.some((entry) => entry.startsWith('cleanup:')),
      false,
      `Cleanup started before side b exited: ${timeline.join(', ')}`
    )
    releaseB()

    await assert.rejects(() => verifyPromise, /simulated-spawn-enoent/)
    const bExitIndex = timeline.indexOf('b:exited')
    const firstCleanupIndex = timeline.findIndex((entry) => entry.startsWith('cleanup:'))
    assert.ok(bExitIndex >= 0, `Expected b:exited in timeline: ${timeline.join(', ')}`)
    assert.ok(firstCleanupIndex > bExitIndex, `Expected cleanup after b:exited: ${timeline.join(', ')}`)
    assert.equal(existsSync(path.join(tempRepo, '.tmp-test', runId)), false)
  })
})

test('runConcurrentWorktreesVerify validates per-worktree sentinels, independent dist realpaths, and distinct buildIds', async () => {
  await withTempGitRepo(async (tempRepo) => {
    const gitCalls = []
    // 1. Happy path: both sides preserve sentinels and produce distinct buildIds.
    const okRun = await runConcurrentWorktreesVerify({
      repoRoot: tempRepo,
      runId: `vc-ok-${randomUUID().slice(0, 6)}`,
      log: () => {},
      gitRunner: async (args, cwd) => {
        gitCalls.push(args)
        return runGitCaptured(args, cwd)
      },
      runProcess: async (_command, _args, { cwd }) => {
        await writeFakeBuildOutputs(cwd, `build-${path.basename(cwd)}-${randomUUID()}`)
        return { code: 0, signal: null, stdout: 'ok', stderr: '' }
      }
    })
    assert.equal(okRun.ok, true)
    assert.equal(
      gitCalls.some((args) => args[0] === 'worktree' && args[1] === 'prune'),
      false
    )

    // 2. Identical buildId across both worktrees must fail.
    await assert.rejects(
      () =>
        runConcurrentWorktreesVerify({
          repoRoot: tempRepo,
          runId: `vc-id-${randomUUID().slice(0, 6)}`,
          log: () => {},
          runProcess: async (_command, _args, { cwd }) => {
            await writeFakeBuildOutputs(cwd, 'identical-build-id')
            return { code: 0, signal: null, stdout: 'ok', stderr: '' }
          }
        }),
      /buildId/i
    )

    // 3. Corrupted or deleted .tmp-test sentinel in one worktree must fail.
    await assert.rejects(
      () =>
        runConcurrentWorktreesVerify({
          repoRoot: tempRepo,
          runId: `vc-sn-${randomUUID().slice(0, 6)}`,
          log: () => {},
          runProcess: async (_command, _args, { cwd }) => {
            await writeFakeBuildOutputs(cwd, `build-${randomUUID()}`)
            const tmpDir = path.join(cwd, '.tmp-test')
            const entries = await readdir(tmpDir)
            const sentinel = entries.find((name) => name.startsWith('concurrency-sentinel-'))
            assert.ok(sentinel, 'Expected concurrency sentinel file to exist in worktree .tmp-test/')
            await unlink(path.join(tmpDir, sentinel))
            return { code: 0, signal: null, stdout: 'ok', stderr: '' }
          }
        }),
      /sentinel/i
    )
  })
})
