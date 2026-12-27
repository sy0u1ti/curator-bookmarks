/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
import { build } from 'esbuild'
import { importTestBundle } from '../../../testing/import-test-bundle.mjs'
import { hostPlugin } from './build.mjs'

// The engine runs in a worker, where these always exist
globalThis.self ??= globalThis
globalThis.location ??= new URL('chrome-extension://engine-test/worker.js')

/** Bundles engine modules with the engine's own build settings; log lines go to `globalThis.__engineLogs`. */
export async function loadEngineModules(contents) {
  const result = await build({
    stdin: { contents, resolveDir: import.meta.dirname, loader: 'ts' },
    bundle: true, platform: 'browser', format: 'esm', write: false, logLevel: 'silent',
    define: { IS_BROWSER: 'true', DEBUG: 'false' },
    tsconfigRaw: { compilerOptions: { useDefineForClassFields: false } },
    plugins: [{
      name: 'recorded-logger',
      setup(builder) {
        builder.onResolve({ filter: /\/Logger$/ }, () => ({ path: 'logger', namespace: 'engine-test' }))
        builder.onLoad({ filter: /.*/, namespace: 'engine-test' }, () => ({
          contents: `export default { log(...parts) { (globalThis.__engineLogs ||= []).push(parts) }, logLines() {}, async persist() {} }
            export const LOG_RETENTION = {}
            export const truncateLogLine = line => line`,
        }))
      },
    }, hostPlugin],
  })
  return importTestBundle(result.outputFiles[0].text, import.meta.url)
}

export function createChromeStorage(stored = {}) {
  return {
    local: {
      async get(keys) {
        if (typeof keys === 'string') return keys in stored ? { [keys]: structuredClone(stored[keys]) } : {}
        if (Array.isArray(keys)) return structuredClone(Object.fromEntries(keys.filter(key => key in stored).map(key => [key, stored[key]])))
        return structuredClone(Object.fromEntries(Object.entries(keys).map(([key, fallback]) => [key, stored[key] ?? fallback])))
      },
      async set(values) { Object.assign(stored, structuredClone(values)) },
      async remove(keys) { for (const key of [].concat(keys)) delete stored[key] },
    },
  }
}

/** Runs with replaced globals and restores them afterwards. */
export async function withGlobals(values, run) {
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  }
  try {
    return await run()
  } finally {
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  }
}
