import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { ISOLATED_BUILD_ENV } from './verify.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WORKER_ENTRY = 'src/service-worker/service-worker.ts'
const BUNDLER_RUNTIME = '\0rolldown/runtime.js'

const toRelative = (id) => id.replaceAll('\\', '/').replace(`${REPO_ROOT.replaceAll('\\', '/')}/`, '')

function collectReachable(start, next) {
  const reached = new Set([start])
  for (const item of reached) for (const dependency of next(item)) reached.add(dependency)
  return reached
}

/** Builds in memory with the real config and returns the bundler's own chunk and module graphs. */
async function buildGraphs(t) {
  for (const [key, value] of Object.entries(ISOLATED_BUILD_ENV)) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
  }
  const importsByModule = new Map()
  const chunks = new Map()
  await build({
    root: REPO_ROOT,
    configFile: path.join(REPO_ROOT, 'vite.config.ts'),
    logLevel: 'error',
    build: { write: false },
    plugins: [{
      name: 'capture-static-graph',
      enforce: 'post',
      generateBundle(_options, bundle) {
        for (const id of this.getModuleIds()) importsByModule.set(toRelative(id), this.getModuleInfo(id).importedIds.map(toRelative))
        for (const output of Object.values(bundle)) if (output.type === 'chunk') chunks.set(output.fileName, output)
      }
    }]
  })
  return { importsByModule, chunks }
}

test('the worker statically loads only modules that the service worker itself imports', { timeout: 300_000 }, async (t) => {
  const { importsByModule, chunks } = await buildGraphs(t)
  const needed = collectReachable(WORKER_ENTRY, (id) => importsByModule.get(id) ?? [])
  assert.ok(needed.size > 1, `${WORKER_ENTRY} must be part of the build`)

  const workerChunk = [...chunks.values()].find((chunk) => chunk.moduleIds.map(toRelative).includes(WORKER_ENTRY))
  assert.ok(workerChunk, 'the service worker chunk must exist')
  const surplus = [...collectReachable(workerChunk.fileName, (file) => chunks.get(file)?.imports ?? [])].flatMap((file) =>
    (chunks.get(file)?.moduleIds ?? [])
      .map(toRelative)
      .filter((id) => id !== BUNDLER_RUNTIME && !needed.has(id))
      .map((id) => `${chunks.get(file).name}: ${id}`)
  )
  assert.deepEqual(surplus, [], 'page-only modules must not share a chunk with the worker')
})
