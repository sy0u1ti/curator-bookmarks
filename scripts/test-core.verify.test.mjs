import assert from 'node:assert/strict'
import { glob, mkdir, mkdtempDisposable, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { runCoreTests } from './test-core.mjs'

async function withWorkspace(run) {
  await mkdir('.tmp-test', { recursive: true })
  await using workspace = await mkdtempDisposable(path.resolve('.tmp-test/core-check-'))
  const temp = path.join(workspace.path, '.tmp-test')
  await mkdir(temp)
  await writeFile(path.join(temp, 'keep'), 'sentinel')
  await run(workspace.path)
  assert.deepEqual(await readdir(temp), ['keep'])
}

test('core compiles once per module mode and runs every TypeScript test once', () =>
  withWorkspace(async (rootDir) => {
    const commands = []
    const code = await runCoreTests({ rootDir, exec: async (command, args, options) => {
      assert.equal(options.cwd, rootDir)
      assert.equal(command, process.execPath)
      commands.push(args)
      return { code: 0 }
    } })
    assert.equal(code, 0)
    assert.equal(commands.length, 3)
    const outputs = commands.slice(0, 2).map((args) => args[args.indexOf('--outDir') + 1])
    assert.notEqual(outputs[0], outputs[1])
    const tests = commands.at(-1).filter((value) => value.endsWith('.test.js') || value.endsWith('.test.mjs'))
    assert.equal(commands.at(-1)[0], '--test')
    assert.equal(new Set(tests).size, tests.length)
    const expected = []
    for await (const file of glob('src/**/*.test.ts', { exclude: ['src/vendor/**', '**/.cindy-worktrees/**'] })) {
      expected.push(path.relative('src', file).replace(/.ts$/, '.js'))
    }
    const actual = tests.filter((file) => file.endsWith('.test.js')).map((file) => {
      const output = outputs.find((directory) => file.startsWith(directory + path.sep))
      assert.ok(output, file)
      return path.relative(output, file)
    })
    assert.deepEqual(actual.sort(), expected.sort())
  }))

test('core propagates compilation and test failures and cleans only its own work directory', () =>
  withWorkspace(async (rootDir) => {
    for (const failAt of [1, 2]) {
      let calls = 0
      const result = await runCoreTests({ rootDir, names: ['performance'], exec: async () => ({
        code: ++calls === failAt ? 7 : 0
      }) })
      assert.equal(result, 7)
      assert.equal(calls, failAt)
    }
    await assert.rejects(runCoreTests({ rootDir, names: ['typo'] }), /Unknown test suite/)
    await assert.rejects(runCoreTests({ rootDir, exec: async () => { throw new Error('launch failed') } }), /launch failed/)
  }))
