import assert from 'node:assert/strict'
import { existsSync, symlinkSync } from 'node:fs'
import { mkdir, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import {
  REPO_ROOT,
  buildIsolatedTestEnv,
  commitAll,
  initGitRepo,
  makeLines,
  runCli,
  runGit,
  withIsolatedWorkspace,
  writeBudget,
  writeFixtureFile
} from './check-file-lines.fixture.mjs'
import {
  BUDGET_RELATIVE_PATH,
  LINE_LIMIT,
  checkFileLines,
  countSourceLines,
  isScopedSourceFile
} from './check-file-lines.mjs'
import { runVerify } from './verify.mjs'

test('countSourceLines handles empty, LF, CRLF, no trailing newline, and 1000/1001 boundary', () => {
  assert.equal(LINE_LIMIT, 1000)
  assert.equal(BUDGET_RELATIVE_PATH, 'scripts/file-line-budget.json')
  assert.equal(countSourceLines(''), 0)
  assert.equal(countSourceLines('\n'), 1)
  assert.equal(countSourceLines('\r\n'), 1)
  assert.equal(countSourceLines('\n\n'), 2)
  assert.equal(countSourceLines('one'), 1)
  assert.equal(countSourceLines('one\n'), 1)
  assert.equal(countSourceLines('one\r\ntwo\r\n'), 2)
  assert.equal(countSourceLines('one\ntwo'), 2)
  assert.equal(countSourceLines(makeLines(1000, '\n')), 1000)
  assert.equal(countSourceLines(makeLines(1000, '\r\n')), 1000)
  assert.equal(countSourceLines(makeLines(1001, '\n')), 1001)
})

test('isScopedSourceFile includes src/scripts source files and excludes tests, fixtures, vendor, and skipped dirs', () => {
  for (const included of [
    'src/app.ts',
    'src/view.tsx',
    'src/util.js',
    'src/view.jsx',
    'src/helper.mjs',
    'src/legacy.cjs',
    'src/styles/main.css',
    'scripts/verify.mjs'
  ]) {
    assert.equal(isScopedSourceFile(included), true, `must include ${included}`)
  }

  for (const excluded of [
    'src/app.test.ts',
    'src/app.spec.tsx',
    'src/app.fixture.tsx',
    'src/app.verify.test.mjs',
    'src/app.verify.browser.test.mjs',
    'scripts/check-file-lines.verify.test.mjs',
    'src/vendor/third-party.js',
    '.cindy-worktrees/other/src/big.ts',
    'src/.cindy-worktrees/big.ts',
    'src/node_modules/pkg/index.js',
    'dist/bundle.js',
    '.tmp-test/scratch.ts',
    'src/readme.md',
    '../outside.ts',
    'src\\windows.ts'
  ]) {
    assert.equal(isScopedSourceFile(excluded), false, `must exclude ${excluded}`)
  }
})

test('unbudgeted file passes at 1000 lines and fails non-zero at 1001 lines', async () => {
  await withIsolatedWorkspace(async (rootDir) => {
    await writeBudget(rootDir, { limit: 1000, budgets: {} })
    await writeFixtureFile(rootDir, ['src', 'exact-limit.ts'], makeLines(1000))

    const passResult = checkFileLines({ rootDir })
    assert.equal(passResult.ok, true, passResult.errors.join('\n'))

    await writeFixtureFile(rootDir, ['src', 'over-limit.ts'], makeLines(1001))
    const failResult = checkFileLines({ rootDir })
    assert.equal(failResult.ok, false)
    assert.ok(failResult.errors.some((line) => line.includes('src/over-limit.ts') && line.includes('1001')))

    const cli = await runCli(['--root', rootDir])
    assert.notEqual(cli.code, 0)
    assert.match(cli.stderr, /src\/over-limit\.ts/)
  })
})

test('budgeted file passes at exact budget and fails when growing by 1 line', async () => {
  await withIsolatedWorkspace(async (rootDir) => {
    await writeBudget(rootDir, { limit: 1000, budgets: { 'src/legacy.ts': 1050 } })
    await writeFixtureFile(rootDir, ['src', 'legacy.ts'], makeLines(1050))

    const passResult = checkFileLines({ rootDir })
    assert.equal(passResult.ok, true, passResult.errors.join('\n'))

    await writeFixtureFile(rootDir, ['src', 'legacy.ts'], makeLines(1051))
    const failResult = checkFileLines({ rootDir })
    assert.equal(failResult.ok, false)
    assert.ok(failResult.errors.some((line) => line.includes('src/legacy.ts') && line.includes('1051') && line.includes('1050')))
  })
})

test('budgeted file fails when shrunk without tightening and fails when <= 1000 lines remains budgeted', async () => {
  await withIsolatedWorkspace(async (rootDir) => {
    await writeBudget(rootDir, { limit: 1000, budgets: { 'src/legacy.ts': 1050 } })
    await writeFixtureFile(rootDir, ['src', 'legacy.ts'], makeLines(1020))

    const untightened = checkFileLines({ rootDir })
    assert.equal(untightened.ok, false)
    assert.ok(untightened.errors.some((line) => line.includes('src/legacy.ts') && line.includes('1020') && line.includes('1050')))

    await writeFixtureFile(rootDir, ['src', 'legacy.ts'], makeLines(1000))
    const staleExemption = checkFileLines({ rootDir })
    assert.equal(staleExemption.ok, false)
    assert.ok(staleExemption.errors.some((line) => line.includes('src/legacy.ts') && line.includes('1000')))
  })
})

test('budgeted file fails when deleted or moved out of scope (zombie entry)', async () => {
  await withIsolatedWorkspace(async (rootDir) => {
    await writeBudget(rootDir, { limit: 1000, budgets: { 'src/deleted-legacy.ts': 1050 } })
    await writeFixtureFile(rootDir, ['src', 'clean.ts'], makeLines(10))

    const result = checkFileLines({ rootDir })
    assert.equal(result.ok, false)
    assert.ok(result.errors.some((line) => line.includes('src/deleted-legacy.ts')))
  })
})

test('invalid budget JSON fails on budget <= 1000, ../ traversal, duplicate keys, and test/vendor entries', async () => {
  const invalidCases = [
    {
      name: 'budget equal to 1000',
      payload: { limit: 1000, budgets: { 'src/a.ts': 1000 } },
      pattern: /1000/
    },
    {
      name: 'budget below 1000',
      payload: { limit: 1000, budgets: { 'src/a.ts': 999 } },
      pattern: /999|1000/
    },
    {
      name: 'path traversal ../',
      payload: { limit: 1000, budgets: { '../escape.ts': 1050 } },
      pattern: /\.\.\/escape\.ts/
    },
    {
      name: 'windows separator',
      payload: { limit: 1000, budgets: { 'src\\win.ts': 1050 } },
      pattern: /src\\win\.ts/
    },
    {
      name: 'test file in budget',
      payload: { limit: 1000, budgets: { 'src/a.test.ts': 1050 } },
      pattern: /src\/a\.test\.ts/
    },
    {
      name: 'vendor file in budget',
      payload: { limit: 1000, budgets: { 'src/vendor/lib.js': 1050 } },
      pattern: /src\/vendor\/lib\.js/
    },
    {
      name: 'duplicate JSON keys',
      payload: '{\n  "limit": 1000,\n  "budgets": {\n    "src/a.ts": 1050,\n    "src/a.ts": 1060\n  }\n}\n',
      pattern: /重复|duplicate/i
    }
  ]

  for (const invalidCase of invalidCases) {
    await withIsolatedWorkspace(async (rootDir) => {
      await writeFixtureFile(rootDir, ['src', 'a.ts'], makeLines(1050))
      await writeBudget(rootDir, invalidCase.payload)
      const result = checkFileLines({ rootDir })
      assert.equal(result.ok, false, `expected failure for ${invalidCase.name}`)
      assert.ok(
        result.errors.some((line) => invalidCase.pattern.test(line)),
        `unexpected error for ${invalidCase.name}: ${result.errors.join(' | ')}`
      )
    })
  }
})

test('--base-ref in real git repo allows tightening/deletion and rejects new exemption, raised budget, raised limit, and invalid ref', async () => {
  await withIsolatedWorkspace(async (repoDir) => {
    initGitRepo(repoDir)

    await writeFixtureFile(repoDir, ['src', 'legacy-a.ts'], makeLines(1050))
    await writeFixtureFile(repoDir, ['src', 'legacy-b.ts'], makeLines(1030))
    await writeBudget(repoDir, {
      limit: 1000,
      budgets: { 'src/legacy-a.ts': 1050, 'src/legacy-b.ts': 1030 }
    })
    commitAll(repoDir, 'base line budget')

    // Tighten legacy-a and drop legacy-b under 1000 -> must pass --base-ref main
    await writeFixtureFile(repoDir, ['src', 'legacy-a.ts'], makeLines(1020))
    await writeFixtureFile(repoDir, ['src', 'legacy-b.ts'], makeLines(950))
    await writeBudget(repoDir, { limit: 1000, budgets: { 'src/legacy-a.ts': 1020 } })
    const passCli = await runCli(['--root', repoDir, '--base-ref', 'main'])
    assert.equal(passCli.code, 0, `expected tightened budget to pass:\n${passCli.stderr}`)

    // Adding a new exemption entry must fail non-zero
    await writeFixtureFile(repoDir, ['src', 'new-big.ts'], makeLines(1025))
    await writeBudget(repoDir, {
      limit: 1000,
      budgets: { 'src/legacy-a.ts': 1020, 'src/new-big.ts': 1025 }
    })
    const addEntryCli = await runCli(['--root', repoDir, '--base-ref', 'main'])
    assert.notEqual(addEntryCli.code, 0)
    assert.match(addEntryCli.stderr, /src\/new-big\.ts/)

    // Raising an existing entry budget must fail non-zero
    await rm(path.join(repoDir, 'src', 'new-big.ts'))
    await writeFixtureFile(repoDir, ['src', 'legacy-a.ts'], makeLines(1080))
    await writeBudget(repoDir, { limit: 1000, budgets: { 'src/legacy-a.ts': 1080 } })
    const raiseBudgetCli = await runCli(['--root', repoDir, '--base-ref', 'main'])
    assert.notEqual(raiseBudgetCli.code, 0)
    assert.match(raiseBudgetCli.stderr, /src\/legacy-a\.ts/)

    // Raising limit must fail non-zero
    await writeFixtureFile(repoDir, ['src', 'legacy-a.ts'], makeLines(1020))
    await writeBudget(repoDir, { limit: 1200, budgets: { 'src/legacy-a.ts': 1020 } })
    const raiseLimitCli = await runCli(['--root', repoDir, '--base-ref', 'main'])
    assert.notEqual(raiseLimitCli.code, 0)
    assert.match(raiseLimitCli.stderr, /limit|1200/i)

    // Invalid ref and option-like ref/flag must fail non-zero
    await writeBudget(repoDir, { limit: 1000, budgets: { 'src/legacy-a.ts': 1020 } })
    const badRefCli = await runCli(['--root', repoDir, '--base-ref', 'nonexistent-ref-xyz'])
    assert.notEqual(badRefCli.code, 0)
    assert.match(badRefCli.stderr, /nonexistent-ref-xyz/)

    assert.notEqual((await runCli(['--root', repoDir, '--base-ref=--all'])).code, 0)
    assert.notEqual((await runCli(['--root', repoDir, '--unknown-flag'])).code, 0)
    const duplicateBaseRefCli = await runCli(['--root', repoDir, '--base-ref', 'bad-ref', '--base-ref', 'main'])
    assert.notEqual(duplicateBaseRefCli.code, 0)
    assert.match(duplicateBaseRefCli.stderr, /重复|--base-ref/)
  })
})

test('isolated git env prevents outer GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE pollution', async () => {
  await withIsolatedWorkspace(async (sandboxDir) => {
    const outerRepo = path.join(sandboxDir, 'outer-fake-repo')
    const innerRepo = path.join(sandboxDir, 'inner-temp-repo')
    await mkdir(outerRepo, { recursive: true })
    await mkdir(innerRepo, { recursive: true })

    initGitRepo(outerRepo, { email: 'outer@sentinel.local', name: 'Outer Sentinel' })
    await writeFixtureFile(outerRepo, ['sentinel.txt'], 'outer-only\n')
    commitAll(outerRepo, 'outer sentinel commit')

    const outerHeadBefore = runGit(outerRepo, ['rev-parse', 'HEAD']).trim()
    const poisonedEnv = buildIsolatedTestEnv({
      GIT_DIR: path.join(outerRepo, '.git'),
      GIT_WORK_TREE: outerRepo,
      GIT_INDEX_FILE: path.join(outerRepo, '.git', 'index'),
      GIT_COMMON_DIR: path.join(outerRepo, '.git'),
      GIT_OBJECT_DIRECTORY: path.join(outerRepo, '.git', 'objects')
    })

    initGitRepo(innerRepo, { email: 'inner@temp.local', name: 'Inner Temp', baseEnv: poisonedEnv })
    await writeFixtureFile(innerRepo, ['src', 'legacy.ts'], makeLines(1020))
    await writeBudget(innerRepo, { limit: 1000, budgets: { 'src/legacy.ts': 1020 } })
    commitAll(innerRepo, 'inner base', poisonedEnv)

    assert.equal(runGit(outerRepo, ['config', '--local', 'user.name']).trim(), 'Outer Sentinel')
    assert.equal(runGit(outerRepo, ['rev-parse', 'HEAD']).trim(), outerHeadBefore)
    assert.equal(runGit(outerRepo, ['status', '--porcelain']).trim(), '')

    // CLI under poisoned GIT_* env must still compare innerRepo, not outerRepo
    await writeFixtureFile(innerRepo, ['src', 'legacy.ts'], makeLines(1021))
    await writeBudget(innerRepo, { limit: 1000, budgets: { 'src/legacy.ts': 1021 } })
    const cli = await runCli(['--root', innerRepo, '--verify-base'], innerRepo, poisonedEnv)
    assert.notEqual(cli.code, 0)
    assert.match(cli.stderr, /src\/legacy\.ts/)
  })
})

test('runVerify stage 6 blocks synchronized source+budget growth in working tree, feature branch, and new exemptions', async () => {
  await withIsolatedWorkspace(async (repoDir) => {
    initGitRepo(repoDir)
    await writeFixtureFile(repoDir, ['src', 'legacy.ts'], makeLines(1050))
    await writeBudget(repoDir, { limit: 1000, budgets: { 'src/legacy.ts': 1050 } })
    commitAll(repoDir, 'main baseline')

    const runVerifyWithRealLineCheck = async () => {
      const seenLineArgs = []
      const res = await runVerify({
        rootDir: repoDir,
        env: buildIsolatedTestEnv(),
        log: () => {},
        exec: async (command, args, options) => {
          if (args.at(-1) === 'build') {
            await writeFixtureFile(
              repoDir,
              ['dist', 'manifest.json'],
              JSON.stringify({ manifest_version: 3, name: 'Curator', version: '1.0.0' })
            )
            return { code: 0, signal: null }
          }
          if (command === process.execPath && path.basename(args[0] ?? '') === 'check-file-lines.mjs') {
            seenLineArgs.push(args.slice(1))
            const cli = await runCli([...args.slice(1), '--root', repoDir], repoDir, options.env)
            return { code: cli.code, signal: cli.signal }
          }
          return { code: 0, signal: null }
        }
      })
      return { res, seenLineArgs }
    }

    // 1) Uncommitted source + budget +1 line growth must fail stage 6
    await writeFixtureFile(repoDir, ['src', 'legacy.ts'], makeLines(1051))
    await writeBudget(repoDir, { limit: 1000, budgets: { 'src/legacy.ts': 1051 } })
    const uncommitted = await runVerifyWithRealLineCheck()
    assert.deepEqual(uncommitted.seenLineArgs, [['--verify-base']])
    assert.equal(uncommitted.res.ok, false)
    assert.equal(uncommitted.res.failedStage, 'mechanical-rules')

    // 2) Feature branch commit raising source + budget must fail stage 6 via merge-base(main, HEAD)
    runGit(repoDir, ['checkout', '-b', 'feat/bloat'])
    commitAll(repoDir, 'raise legacy budget')
    const branchGrowth = await runVerifyWithRealLineCheck()
    assert.equal(branchGrowth.res.ok, false)
    assert.equal(branchGrowth.res.failedStage, 'mechanical-rules')

    // 3) Feature branch commit adding a brand-new exemption must fail stage 6
    runGit(repoDir, ['checkout', 'main'])
    runGit(repoDir, ['checkout', '-b', 'feat/new-exemption'])
    await writeFixtureFile(repoDir, ['src', 'brand-new.ts'], makeLines(1010))
    await writeBudget(repoDir, { limit: 1000, budgets: { 'src/brand-new.ts': 1010, 'src/legacy.ts': 1050 } })
    commitAll(repoDir, 'add brand-new exemption')
    const branchNewExemption = await runVerifyWithRealLineCheck()
    assert.equal(branchNewExemption.res.ok, false)
    assert.equal(branchNewExemption.res.failedStage, 'mechanical-rules')

    // 4) Feature branch tightening budget passes stage 6
    runGit(repoDir, ['checkout', 'main'])
    runGit(repoDir, ['checkout', '-b', 'feat/tighten'])
    await writeFixtureFile(repoDir, ['src', 'legacy.ts'], makeLines(1040))
    await writeBudget(repoDir, { limit: 1000, budgets: { 'src/legacy.ts': 1040 } })
    commitAll(repoDir, 'tighten legacy budget')
    assert.equal((await runVerifyWithRealLineCheck()).res.ok, true)

    // 5) Direct commit on main raising source + budget must fail stage 6 via HEAD~1
    runGit(repoDir, ['checkout', 'main'])
    await writeFixtureFile(repoDir, ['src', 'legacy.ts'], makeLines(1055))
    await writeBudget(repoDir, { limit: 1000, budgets: { 'src/legacy.ts': 1055 } })
    commitAll(repoDir, 'direct main bloat')
    const directMainBloat = await runVerifyWithRealLineCheck()
    assert.equal(directMainBloat.res.ok, false)
    assert.equal(directMainBloat.res.failedStage, 'mechanical-rules')

    // 6) Explicit CURATOR_FILE_LINE_BASE_REF overrides auto discovery and rejects bad ref
    const envOverrideCli = await runCli(
      ['--root', repoDir, '--verify-base'],
      repoDir,
      buildIsolatedTestEnv({ CURATOR_FILE_LINE_BASE_REF: 'nonexistent-override-ref' })
    )
    assert.notEqual(envOverrideCli.code, 0)
    assert.match(envOverrideCli.stderr, /nonexistent-override-ref/)
  })
})

test('--verify-base skips only genuine first-introduction history and never swallows corrupt base JSON', async () => {
  await withIsolatedWorkspace(async (repoDir) => {
    const cleanEnv = buildIsolatedTestEnv()
    initGitRepo(repoDir)
    await writeFixtureFile(repoDir, ['src', 'legacy.ts'], makeLines(1020))
    commitAll(repoDir, 'predates line budget')

    // First introduction: HEAD has no file-line-budget.json yet -> passes with notice
    await writeBudget(repoDir, { limit: 1000, budgets: { 'src/legacy.ts': 1020 } })
    const firstIntro = checkFileLines({ rootDir: repoDir, verifyBase: true, env: cleanEnv })
    assert.equal(firstIntro.ok, true, firstIntro.errors.join('\n'))
    assert.match(firstIntro.notice ?? '', /首次引入/)

    // Corrupt JSON committed at HEAD must never be swallowed
    await writeBudget(repoDir, '{ corrupt json')
    commitAll(repoDir, 'corrupt historical budget')
    await writeBudget(repoDir, { limit: 1000, budgets: { 'src/legacy.ts': 1020 } })
    const corruptBase = checkFileLines({ rootDir: repoDir, verifyBase: true, env: cleanEnv })
    assert.equal(corruptBase.ok, false)
    assert.ok(corruptBase.errors.some((line) => /JSON 解析失败/.test(line)))
  })
})

test('symlink/junction redirection on src, scripts, budget file, and .tmp-test is rejected without outside writes', async () => {
  await withIsolatedWorkspace(async (sandboxDir) => {
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'

    // 1) src pointing into .cindy-worktrees must fail
    const srcRedirectRepo = path.join(sandboxDir, 'src-redirect')
    await writeBudget(srcRedirectRepo, { limit: 1000, budgets: {} })
    const worktreeTarget = path.join(srcRedirectRepo, '.cindy-worktrees', 'other', 'src')
    await writeFixtureFile(worktreeTarget, ['a.ts'], makeLines(10))
    symlinkSync(worktreeTarget, path.join(srcRedirectRepo, 'src'), linkType)
    const srcRes = checkFileLines({ rootDir: srcRedirectRepo })
    assert.equal(srcRes.ok, false)
    assert.ok(srcRes.errors.some((msg) => /符号链接|symlink|junction|越界/i.test(msg)))

    // 2) scripts pointing to a sibling directory outside rootDir must fail
    const scriptsRedirectRepo = path.join(sandboxDir, 'scripts-redirect')
    const siblingScripts = path.join(sandboxDir, 'sibling-scripts')
    await mkdir(scriptsRedirectRepo, { recursive: true })
    await writeFixtureFile(siblingScripts, ['file-line-budget.json'], '{"limit":1000,"budgets":{}}\n')
    symlinkSync(siblingScripts, path.join(scriptsRedirectRepo, 'scripts'), linkType)
    const scriptsRes = checkFileLines({ rootDir: scriptsRedirectRepo })
    assert.equal(scriptsRes.ok, false)
    assert.ok(scriptsRes.errors.some((msg) => /符号链接|symlink|junction|越界/i.test(msg)))

    // 3) .tmp-test junction pointing to sibling directory must be rejected before any write
    const fakeRepo = path.join(sandboxDir, 'fake-repo')
    const outsideSibling = path.join(sandboxDir, 'outside-sibling')
    await mkdir(fakeRepo, { recursive: true })
    await mkdir(outsideSibling, { recursive: true })
    symlinkSync(outsideSibling, path.join(fakeRepo, '.tmp-test'), linkType)
    await assert.rejects(
      () => withIsolatedWorkspace(async (ws) => writeFixtureFile(ws, ['leak.txt'], 'no'), { repoRoot: fakeRepo }),
      /符号链接|symlink|junction|escapes/i
    )
    assert.equal(existsSync(path.join(outsideSibling, 'leak.txt')), false)

    // 4) Joined segments, normalized '..' traversal, and linked-parent rootDir must all be rejected before mkdir/write
    const normRepo = path.join(sandboxDir, 'norm-repo')
    const normOutside = path.join(sandboxDir, 'norm-outside')
    await mkdir(normRepo, { recursive: true })
    await mkdir(normOutside, { recursive: true })
    symlinkSync(normOutside, path.join(normRepo, 'src'), linkType)
    await assert.rejects(
      () => writeFixtureFile(normRepo, ['src/joined.txt'], 'no'),
      /symlink|junction|escapes/i
    )
    await assert.rejects(
      () => writeFixtureFile(normRepo, ['missing', '..', 'src', 'normalised.txt'], 'no'),
      /symlink|junction|escapes/i
    )
    assert.equal(existsSync(path.join(normOutside, 'joined.txt')), false)
    assert.equal(existsSync(path.join(normOutside, 'normalised.txt')), false)

    const linkedParent = path.join(sandboxDir, 'linked-parent')
    const parentOutside = path.join(sandboxDir, 'parent-outside')
    await mkdir(parentOutside, { recursive: true })
    symlinkSync(parentOutside, linkedParent, linkType)
    await assert.rejects(
      () => writeFixtureFile(path.join(linkedParent, 'subroot'), ['escaped.txt'], 'no'),
      /symlink|junction|escapes/i
    )
    assert.equal(existsSync(path.join(parentOutside, 'subroot')), false)
  })
})

test('--verify-base rejects git merge-base failures (corrupt intermediate object and unrelated history) without falling back to HEAD~1', async () => {
  await withIsolatedWorkspace(async (sandboxDir) => {
    // 1) Corrupt intermediate commit object triggers a real git merge-base failure
    const corruptRepo = path.join(sandboxDir, 'corrupt-merge-base')
    await mkdir(corruptRepo, { recursive: true })
    initGitRepo(corruptRepo)
    await writeFixtureFile(corruptRepo, ['src', 'legacy.ts'], makeLines(1050))
    await writeBudget(corruptRepo, { limit: 1000, budgets: { 'src/legacy.ts': 1050 } })
    commitAll(corruptRepo, 'main base')

    runGit(corruptRepo, ['checkout', '-b', 'feat/corrupt'])
    await writeFixtureFile(corruptRepo, ['src', 'legacy.ts'], makeLines(1055))
    await writeBudget(corruptRepo, { limit: 1000, budgets: { 'src/legacy.ts': 1055 } })
    commitAll(corruptRepo, 'bloat intermediate commit')
    const midSha = runGit(corruptRepo, ['rev-parse', 'HEAD']).trim()

    await writeFixtureFile(corruptRepo, ['src', 'note.ts'], makeLines(5))
    commitAll(corruptRepo, 'tip commit')

    // Remove loose commit object of midSha so merge-base fails while main & HEAD refs stay valid
    await rm(path.join(corruptRepo, '.git', 'objects', midSha.slice(0, 2), midSha.slice(2)), { force: true })
    const corruptRes = checkFileLines({ rootDir: corruptRepo, verifyBase: true, env: buildIsolatedTestEnv() })
    assert.equal(corruptRes.ok, false, 'corrupt merge-base must fail instead of falling back')
    assert.ok(corruptRes.errors.some((line) => /merge-base/i.test(line)))

    // 2) Unrelated orphan branch history has no common ancestor (merge-base exit 1) -> must fail
    const orphanRepo = path.join(sandboxDir, 'orphan-merge-base')
    await mkdir(orphanRepo, { recursive: true })
    initGitRepo(orphanRepo)
    await writeFixtureFile(orphanRepo, ['src', 'legacy.ts'], makeLines(1050))
    await writeBudget(orphanRepo, { limit: 1000, budgets: { 'src/legacy.ts': 1050 } })
    commitAll(orphanRepo, 'main base')

    runGit(orphanRepo, ['checkout', '--orphan', 'feat/orphan'])
    await writeFixtureFile(orphanRepo, ['src', 'legacy.ts'], makeLines(1055))
    await writeBudget(orphanRepo, { limit: 1000, budgets: { 'src/legacy.ts': 1055 } })
    commitAll(orphanRepo, 'orphan bloat')
    const orphanRes = checkFileLines({ rootDir: orphanRepo, verifyBase: true, env: buildIsolatedTestEnv() })
    assert.equal(orphanRes.ok, false, 'unrelated history merge-base failure must not degrade')
    assert.ok(orphanRes.errors.some((line) => /merge-base/i.test(line)))
  })
})

test('--verify-base fails when an existing base ref is damaged and only skips refs that truly do not exist', async () => {
  const missingObject = '1'.repeat(40)
  const damages = [
    ['tip commit object missing', async (repoDir, tipSha) => {
      await rm(path.join(repoDir, '.git', 'objects', tipSha.slice(0, 2), tipSha.slice(2)), { force: true })
    }],
    ['ref points at an unknown object', (repoDir, _tipSha, refPath) => writeFixtureFile(repoDir, refPath, `${missingObject}\n`)],
    ['ref points at a blob', (repoDir, _tipSha, refPath) => {
      const blob = runGit(repoDir, ['rev-parse', 'HEAD:src/legacy.ts'])
      return writeFixtureFile(repoDir, refPath, blob)
    }],
    ['ref file is empty', (repoDir, _tipSha, refPath) => writeFixtureFile(repoDir, refPath, '')],
    ['ref is a dangling symref', (repoDir, _tipSha, refPath) => writeFixtureFile(repoDir, refPath, 'ref: refs/heads/gone\n')]
  ]
  for (const baseRef of ['main', 'origin/main']) {
    const refPath = ['.git', 'refs', ...(baseRef === 'main' ? ['heads', 'main'] : ['remotes', 'origin', 'main'])]
    for (const [damageName, damage] of damages) {
      await withIsolatedWorkspace(async (repoDir) => {
        const label = `${baseRef}: ${damageName}`
        initGitRepo(repoDir)
        await writeFixtureFile(repoDir, ['src', 'legacy.ts'], makeLines(1050))
        await writeBudget(repoDir, { limit: 1000, budgets: { 'src/legacy.ts': 1050 } })
        commitAll(repoDir, 'base 1050')
        const tipSha = runGit(repoDir, ['rev-parse', 'HEAD']).trim()
        runGit(repoDir, ['checkout', '-b', 'feat/bloat'])
        if (baseRef === 'origin/main') {
          runGit(repoDir, ['update-ref', 'refs/remotes/origin/main', tipSha])
          runGit(repoDir, ['branch', '-D', 'main'])
        }
        await writeFixtureFile(repoDir, ['src', 'legacy.ts'], makeLines(1051))
        await writeBudget(repoDir, { limit: 1000, budgets: { 'src/legacy.ts': 1051 } })
        commitAll(repoDir, 'bloat 1051')
        await writeFixtureFile(repoDir, ['src', 'note.ts'], makeLines(5))
        commitAll(repoDir, 'ordinary follow-up')

        const intact = await runCli(['--root', repoDir, '--verify-base'], repoDir)
        assert.equal(intact.code, 1, `${label}: intact base must expose the growth`)
        assert.match(intact.stderr, /1050 -> 1051/, label)

        await damage(repoDir, tipSha, refPath)
        const damaged = await runCli(['--root', repoDir, '--verify-base'], repoDir)
        assert.equal(damaged.code, 1, `${label}: damaged base must fail:\n${damaged.stdout}`)
        assert.ok(damaged.stderr.includes(`解析 ${baseRef} 失败`), `${label}: ${damaged.stderr}`)

        // A ref that truly does not exist is still skipped, leaving HEAD and HEAD~1 as references.
        await rm(path.join(repoDir, ...refPath), { force: true })
        const absent = await runCli(['--root', repoDir, '--verify-base'], repoDir)
        assert.equal(absent.code, 0, `${label}: ${absent.stderr}`)
        assert.match(absent.stdout, /compared=\[HEAD, HEAD~1\]/, label)
      })
    }
  }
})

test('--verify-base rejects shallow clones and non-git directories instead of self-comparing or skipping', async () => {
  await withIsolatedWorkspace(async (sandboxDir) => {
    const cleanEnv = buildIsolatedTestEnv()
    // 1) Real depth=1 shallow clone containing committed 1050 -> 1051 bloat must fail --verify-base
    const originRepo = path.join(sandboxDir, 'origin-repo')
    const shallowRepo = path.join(sandboxDir, 'shallow-clone')
    await mkdir(originRepo, { recursive: true })
    initGitRepo(originRepo)
    await writeFixtureFile(originRepo, ['src', 'legacy.ts'], makeLines(1050))
    await writeBudget(originRepo, { limit: 1000, budgets: { 'src/legacy.ts': 1050 } })
    commitAll(originRepo, 'base 1050')

    await writeFixtureFile(originRepo, ['src', 'legacy.ts'], makeLines(1051))
    await writeBudget(originRepo, { limit: 1000, budgets: { 'src/legacy.ts': 1051 } })
    commitAll(originRepo, 'bloat 1051')

    runGit(sandboxDir, ['clone', '--depth=1', '--no-local', originRepo, shallowRepo])
    const shallowRes = checkFileLines({ rootDir: shallowRepo, verifyBase: true, env: cleanEnv })
    assert.equal(shallowRes.ok, false, 'shallow clone must be rejected under --verify-base')
    assert.ok(
      shallowRes.errors.some((line) => /浅克隆|shallow|fetch-depth|CURATOR_FILE_LINE_BASE_REF/i.test(line)),
      `unexpected shallow error: ${shallowRes.errors.join(' | ')}`
    )

    // 2) Non-git directory under --verify-base must fail instead of silently skipping
    const plainDir = path.join(sandboxDir, 'non-git-dir')
    await writeFixtureFile(plainDir, ['src', 'ok.ts'], makeLines(10))
    await writeBudget(plainDir, { limit: 1000, budgets: {} })
    const nonGitRes = checkFileLines({ rootDir: plainDir, verifyBase: true, env: cleanEnv })
    assert.equal(nonGitRes.ok, false, 'non-git directory must fail under --verify-base')
    assert.ok(nonGitRes.errors.some((line) => /Git/i.test(line)))
  })
})

test('fake-repo tests stay isolated when outer CURATOR_FILE_LINE_BASE_REF and GITHUB_BASE_REF are set', async () => {
  await withIsolatedWorkspace(async (repoDir) => {
    initGitRepo(repoDir)
    await writeFixtureFile(repoDir, ['src', 'legacy.ts'], makeLines(1050))
    await writeBudget(repoDir, { limit: 1000, budgets: { 'src/legacy.ts': 1050 } })
    commitAll(repoDir, 'base 1050')

    runGit(repoDir, ['checkout', '-b', 'feat/tighten'])
    await writeFixtureFile(repoDir, ['src', 'legacy.ts'], makeLines(1040))
    await writeBudget(repoDir, { limit: 1000, budgets: { 'src/legacy.ts': 1040 } })
    commitAll(repoDir, 'tighten 1040')

    const realHeadSha = runGit(REPO_ROOT, ['rev-parse', 'HEAD']).trim()
    const prevBaseRef = process.env.CURATOR_FILE_LINE_BASE_REF
    const prevGithubRef = process.env.GITHUB_BASE_REF
    process.env.CURATOR_FILE_LINE_BASE_REF = realHeadSha
    process.env.GITHUB_BASE_REF = 'nonexistent-outer-branch'
    try {
      const cli = await runCli(['--root', repoDir, '--verify-base'], repoDir)
      assert.equal(cli.code, 0, `fake-repo CLI must ignore outer CURATOR_FILE_LINE_BASE_REF:\n${cli.stderr}`)

      const direct = checkFileLines({ rootDir: repoDir, verifyBase: true, env: buildIsolatedTestEnv() })
      assert.equal(direct.ok, true, direct.errors.join('\n'))

      // Real runVerify still forwards outer CURATOR_FILE_LINE_BASE_REF to stage 6 check-file-lines.mjs
      let forwardedBaseRef = null
      await runVerify({
        rootDir: repoDir,
        log: () => {},
        exec: async (command, args, options) => {
          if (args.at(-1) === 'build') {
            await writeFixtureFile(
              repoDir,
              ['dist', 'manifest.json'],
              JSON.stringify({ manifest_version: 3, name: 'Curator', version: '1.0.0' })
            )
            return { code: 0, signal: null }
          }
          if (command === process.execPath && path.basename(args[0] ?? '') === 'check-file-lines.mjs') {
            forwardedBaseRef = options.env?.CURATOR_FILE_LINE_BASE_REF ?? null
          }
          return { code: 0, signal: null }
        }
      })
      assert.equal(forwardedBaseRef, realHeadSha)
    } finally {
      if (prevBaseRef === undefined) delete process.env.CURATOR_FILE_LINE_BASE_REF
      else process.env.CURATOR_FILE_LINE_BASE_REF = prevBaseRef
      if (prevGithubRef === undefined) delete process.env.GITHUB_BASE_REF
      else process.env.GITHUB_BASE_REF = prevGithubRef
    }
  })
})

test('fake-repo env strips base-ref variables regardless of key case while the real CLI still honors them', async () => {
  const baseKeys = ['CURATOR_FILE_LINE_BASE_REF', 'GITHUB_BASE_REF']
  const previous = baseKeys.map((key) => [key, process.env[key]])
  const outerRef = 'outer-lowercase-ref'
  await withIsolatedWorkspace(async (repoDir) => {
    initGitRepo(repoDir)
    await writeFixtureFile(repoDir, ['src', 'legacy.ts'], makeLines(1050))
    await writeBudget(repoDir, { limit: 1000, budgets: { 'src/legacy.ts': 1050 } })
    commitAll(repoDir, 'base 1050')
    try {
      for (const key of baseKeys) {
        for (const spelling of [key, key.toLowerCase()]) {
          for (const other of baseKeys) {
            delete process.env[other]
            delete process.env[other.toLowerCase()]
          }
          process.env[spelling] = outerRef
          assert.ok(Object.keys(process.env).includes(spelling), `${spelling} must keep its spelling`)

          assert.deepEqual(Object.keys(buildIsolatedTestEnv()).filter((name) => baseKeys.includes(name.toUpperCase())), [])
          const isolated = await runCli(['--root', repoDir, '--verify-base'], repoDir)
          assert.equal(isolated.code, 0, `${spelling} leaked into fake repo:\n${isolated.stderr}`)

          // Only Windows resolves environment names case-insensitively.
          if (spelling === key || process.platform === 'win32') {
            const real = await runCli(['--root', repoDir, '--verify-base'], repoDir, { ...process.env })
            assert.equal(real.code, 1, `${spelling} must reach the real CLI`)
            assert.match(real.stderr, new RegExp(outerRef))
          }
        }
      }
    } finally {
      for (const [key, value] of previous) {
        delete process.env[key]
        delete process.env[key.toLowerCase()]
        if (value !== undefined) process.env[key] = value
      }
    }
  })
})

test('withIsolatedWorkspace preserves falsy thrown errors (throw 0) alone and alongside cleanup errors', async () => {
  let caughtSingle
  let singleRejected = false
  try {
    await withIsolatedWorkspace(async () => {
      throw 0
    })
  } catch (error) {
    singleRejected = true
    caughtSingle = error
  }
  assert.equal(singleRejected, true, 'falsy throw 0 must reject instead of resolving')
  assert.equal(Object.is(caughtSingle, 0), true)

  let realCreatedDir = null
  let caughtCombined
  let combinedRejected = false
  try {
    await withIsolatedWorkspace(
      async (ws) => {
        realCreatedDir = ws
        throw 0
      },
      {
        removeDir: async () => {
          throw new Error('forced cleanup failure')
        }
      }
    )
  } catch (error) {
    combinedRejected = true
    caughtCombined = error
  } finally {
    if (realCreatedDir) await rm(realCreatedDir, { recursive: true, force: true })
  }
  assert.equal(combinedRejected, true)
  assert.ok(caughtCombined instanceof AggregateError)
  assert.equal(caughtCombined.errors.length, 2)
  assert.equal(Object.is(caughtCombined.errors[0], 0), true)
  assert.match(caughtCombined.errors[1].message, /forced cleanup failure/)
})

test('unsupported line endings (lone CR, U+2028, U+2029) are explicitly rejected', async () => {
  for (const sample of ['a\rb', 'a\u2028b', 'a\u2029b']) {
    assert.throws(() => countSourceLines(sample), /行尾|CR|2028|2029/i)
  }
  await withIsolatedWorkspace(async (rootDir) => {
    await writeBudget(rootDir, { limit: 1000, budgets: {} })
    await writeFixtureFile(rootDir, ['src', 'lone-cr.ts'], 'const a = 1\rconst b = 2\r')
    await writeFixtureFile(rootDir, ['src', 'ls-sep.ts'], 'const a = 1\u2028const b = 2\n')
    const result = checkFileLines({ rootDir })
    assert.equal(result.ok, false)
    assert.ok(result.errors.some((line) => line.includes('src/lone-cr.ts')))
    assert.ok(result.errors.some((line) => line.includes('src/ls-sep.ts')))
  })
})

test('case-variant excluded directories (src/.CINDY-WORKTREES and src/Vendor) are ignored and rejected in budget', async () => {
  assert.equal(isScopedSourceFile('src/.CINDY-WORKTREES/big.ts'), false)
  assert.equal(isScopedSourceFile('src/Vendor/lib.js'), false)

  await withIsolatedWorkspace(async (rootDir) => {
    await writeBudget(rootDir, { limit: 1000, budgets: {} })
    await writeFixtureFile(rootDir, ['src', 'ok.ts'], makeLines(10))
    await writeFixtureFile(rootDir, ['src', '.CINDY-WORKTREES', 'big.ts'], makeLines(1500))
    await writeFixtureFile(rootDir, ['src', 'Vendor', 'lib.js'], makeLines(1500))
    const passRes = checkFileLines({ rootDir })
    assert.equal(passRes.ok, true, passRes.errors.join('\n'))
    assert.equal(passRes.scannedCount, 1)

    await writeBudget(rootDir, { limit: 1000, budgets: { 'src/Vendor/lib.js': 1500 } })
    const badBudget = checkFileLines({ rootDir })
    assert.equal(badBudget.ok, false)
    assert.ok(badBudget.errors.some((line) => line.includes('src/Vendor/lib.js')))
  })
})

test('.cindy-worktrees 1500-line sentinel and excluded vendor/test/fixture files are ignored', async () => {
  await withIsolatedWorkspace(async (rootDir) => {
    await writeBudget(rootDir, { limit: 1000, budgets: {} })
    await writeFixtureFile(rootDir, ['src', 'ok.ts'], makeLines(50))
    await writeFixtureFile(rootDir, ['.cindy-worktrees', 'other-wt', 'src', 'huge.ts'], makeLines(1500))
    await writeFixtureFile(rootDir, ['src', '.cindy-worktrees', 'nested.ts'], makeLines(1500))
    await writeFixtureFile(rootDir, ['src', 'vendor', 'bundle.js'], makeLines(1500))
    await writeFixtureFile(rootDir, ['src', 'sample.test.ts'], makeLines(1500))
    await writeFixtureFile(rootDir, ['src', 'sample.spec.ts'], makeLines(1500))
    await writeFixtureFile(rootDir, ['src', 'sample.verify.test.mjs'], makeLines(1500))
    await writeFixtureFile(rootDir, ['src', 'sample.verify.browser.test.mjs'], makeLines(1500))
    await writeFixtureFile(rootDir, ['src', 'sample.fixture.tsx'], makeLines(1500))

    const result = checkFileLines({ rootDir })
    assert.equal(result.ok, true, result.errors.join('\n'))
    assert.equal(result.scannedCount, 1)
  })
})

test('verify mechanical-rules runs check-file-lines.mjs and fails non-zero on over-limit file', async () => {
  await withIsolatedWorkspace(async (rootDir) => {
    await writeBudget(rootDir, { limit: 1000, budgets: {} })
    await writeFixtureFile(rootDir, ['src', 'too-long.ts'], makeLines(1001))

    let lineCheckInvocations = 0
    let postLineCheckInvocations = 0
    const result = await runVerify({
      rootDir,
      log: () => {},
      exec: async (command, args) => {
        if (args.at(-1) === 'build') {
          await writeFixtureFile(
            rootDir,
            ['dist', 'manifest.json'],
            JSON.stringify({ manifest_version: 3, name: 'Curator', version: '1.0.0' })
          )
          return { code: 0, signal: null }
        }
        if (command === process.execPath && path.basename(args[0] ?? '') === 'check-file-lines.mjs') {
          lineCheckInvocations += 1
          const cli = await runCli(['--root', rootDir])
          return { code: cli.code, signal: cli.signal }
        }
        if (
          command === process.execPath &&
          (args.includes('--noUnusedLocals') || path.basename(args[0] ?? '') === 'knip.js')
        ) {
          postLineCheckInvocations += 1
        }
        return { code: 0, signal: null }
      }
    })

    assert.equal(lineCheckInvocations, 1)
    assert.equal(postLineCheckInvocations, 0)
    assert.equal(result.ok, false)
    assert.notEqual(result.exitCode, 0)
    assert.equal(result.failedStage, 'mechanical-rules')
  })
})

test('real repository passes check-file-lines.mjs with sorted pure-LF budget JSON', async () => {
  const rawBudget = await readFile(path.join(REPO_ROOT, BUDGET_RELATIVE_PATH), 'utf8')
  assert.equal(rawBudget.includes('\r\n'), false, 'file-line-budget.json must use pure LF')
  const parsed = JSON.parse(rawBudget)
  const keys = Object.keys(parsed.budgets)
  const sortedKeys = [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  assert.deepEqual(keys, sortedKeys, 'file-line-budget.json budgets keys must be sorted')
  assert.equal(rawBudget, `${JSON.stringify(parsed, null, 2)}\n`, 'budget JSON must use 2-space indent')

  const cli = await runCli([])
  assert.equal(cli.code, 0, `check-file-lines.mjs failed on real repo:\n${cli.stderr}`)
})
