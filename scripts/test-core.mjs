import { mkdir, mkdtempDisposable } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import { suites, uiSuites } from './test-suites.mjs'
import { resolveTscScriptPath, runCommand } from './verify.mjs'

export async function runCoreTests({
  rootDir = process.cwd(),
  names = Object.keys(suites),
  exec = runCommand
} = {}) {
  const inputs = { node: [], ui: [] }
  const tests = []
  for (const name of names) {
    if (!Object.hasOwn(suites, name)) throw new Error('Unknown test suite: ' + name)
    for (const file of suites[name]) {
      if (file.endsWith('.mjs')) tests.push(file)
      else inputs[uiSuites.has(name) ? 'ui' : 'node'].push(file)
    }
  }

  const temp = path.join(rootDir, '.tmp-test')
  await mkdir(temp, { recursive: true })
  await using work = await mkdtempDisposable(path.join(temp, 'unit-'))
  for (const [mode, files] of Object.entries(inputs)) {
    if (!files.length) continue
    const output = path.join(work.path, mode)
    const options = mode === 'node'
      ? ['--module', 'NodeNext', '--moduleResolution', 'NodeNext']
      : ['--module', 'ESNext', '--moduleResolution', 'bundler', '--jsx', 'react-jsx']
    const result = await exec(process.execPath, [
      resolveTscScriptPath(rootDir), '--ignoreConfig', '--strict', 'false', '--types', 'node,chrome',
      '--target', 'ES2022', ...options, '--skipLibCheck', '--noEmitOnError',
      '--rootDir', 'src', '--outDir', output, ...files
    ], { cwd: rootDir })
    if (result.code !== 0) return result.code
    for (const file of files) {
      if (file.endsWith('.test.ts')) {
        tests.push(path.join(output, path.relative('src', file).replace(/.ts$/, '.js')))
      }
    }
  }

  const workers = Math.min(4, availableParallelism())
  console.log('[test:core] ' + tests.length + ' files, ' + workers + ' workers')
  const result = await exec(process.execPath, ['--test', '--test-concurrency=' + workers, ...tests], { cwd: rootDir })
  return result.code
}

if (import.meta.main) {
  const names = process.argv.slice(2)
  process.exitCode = await runCoreTests({ names: names.length ? names : undefined })
}
