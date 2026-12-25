/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 *
 * Bundles the sync engine into one module that does nothing until it is asked
 * for. A Manifest V3 service worker can neither `import()` nor `importScripts()`
 * a module on demand, and floccus loads its adapters and strategies that way;
 * esbuild keeps those imports lazy inside a single file. The whole bundle sits
 * in a function, so a worker that never syncs doesn't evaluate any of it.
 */
import { build } from 'esbuild'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const directory = path.dirname(fileURLToPath(import.meta.url))
const shim = name => path.join(directory, 'shims', name)

export const SYNC_ENGINE_ENTRY = path.join(directory, 'engine.ts')

export const hostPlugin = {
  name: 'curator-sync-engine-host',
  setup(builder) {
    // The mobile app's plugins and its half of the code base
    builder.onResolve({ filter: /^@capacitor(-community)?\// }, () => ({ path: shim('capacitor.ts') }))
    builder.onResolve({ filter: /^\.{1,2}\/(.*\/)?native\/[^/]+$/ }, args =>
      args.path.endsWith('/I18n') ? undefined : { path: args.path, namespace: 'floccus-native' })
    builder.onLoad({ filter: /.*/, namespace: 'floccus-native' }, args => ({
      contents: `export default new Proxy({}, { get() { throw new Error(${JSON.stringify(
        `${args.path} belongs to the floccus mobile app`
      )}) } })`,
    }))
    // Small libraries of which floccus uses a function or two
    builder.onResolve({ filter: /^(?:async-parallel|js-base64|p-queue)$/ }, args => ({ path: shim(args.path + '.ts') }))
    // Node's util, floccus' package.json and floccus' own OAuth clients
    builder.onResolve({ filter: /^to-buffer$/ }, args =>
      /[\\/]sha\.js[\\/]hash\.js$/.test(args.importer) ? { path: shim('to-buffer.ts') } : undefined)
    builder.onResolve({ filter: /^util$/ }, () => ({ path: shim('util.ts') }))
    builder.onResolve({ filter: /^\.\.\/\.\.\/package\.json$/ }, () => ({ path: shim('package.ts') }))
    builder.onResolve({ filter: /google-api\.credentials\.json$/ }, () => ({ path: shim('google-credentials.ts') }))
    builder.onResolve({ filter: /dropbox-api\.credentials\.json$/ }, () => ({ path: shim('dropbox-credentials.ts') }))
  },
}

const sharedWorkerModules = {
  name: 'curator-shared-worker-modules',
  setup(builder) {
    builder.onResolve({ filter: /^(?:htmlparser2|.*\/curator\/git-runtime)$/ }, args => ({
      path: args.path, namespace: 'curator-worker',
    }))
    // The engine only accepts real services; the in-memory servers are for the Node tests
    builder.onResolve({ filter: /\/adapters\/Fake(?:FileSnapshot|NcBookmarks)?$/ }, args => ({
      path: args.path, namespace: 'curator-test-adapter',
    }))
    builder.onLoad({ filter: /.*/, namespace: 'curator-test-adapter' }, () => ({
      contents: 'throw new Error("Test adapters are not part of the worker"); export default undefined',
    }))
    builder.onLoad({ filter: /.*/, namespace: 'curator-worker' }, args => ({
      contents: args.path === 'htmlparser2'
        ? 'export const Parser = curatorXmlParser'
        : 'module.exports = loadGitRuntime()',
    }))
  },
}

function lazyModule(loader, bundle, result) {
  return [
    'let cached',
    'export default function ' + loader + '() {',
    '  if (!cached) {',
    '    const module = { exports: {} }',
    '    ;(function (module, exports) {',
    bundle,
    '    })(module, module.exports)',
    '    cached = ' + result,
    '  }',
    '  return cached',
    '}',
    '',
  ].join('\n')
}

export const SYNC_GIT_MODULE = 'virtual:curator-sync-git'

export async function buildGitRuntime({ minify = true, metafile = false } = {}) {
  const result = await build({
    entryPoints: [path.join(directory, 'git-runtime.ts')],
    bundle: true, format: 'cjs', platform: 'browser', target: 'es2022', write: false,
    minify, metafile, logLevel: 'silent',
    inject: [shim('buffer.ts'), shim('process.ts')],
    plugins: [hostPlugin],
  })
  const code = lazyModule('loadGitRuntime', result.outputFiles[0].text, 'module.exports')
  return { code, metafile: result.metafile }
}

/**
 * @param {{ minify?: boolean, metafile?: boolean, shared?: boolean, buildId?: string, oauth?: { extensionId: string, clients: Record<string, { clientId: string, clientSecret?: string }> } }} [options]
 * @returns {Promise<{ code: string, metafile?: import('esbuild').Metafile }>} an ES module whose default
 *   export is a function that evaluates the engine on its first call and returns it
 */
export async function buildSyncEngine({ minify = true, metafile = false, shared = false, buildId = 'development', oauth = { extensionId: '', clients: {} } } = {}) {
  const result = await build({
    entryPoints: [SYNC_ENGINE_ENTRY],
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    write: false,
    minify,
    metafile,
    logLevel: 'silent',
    // floccus' webpack build defines these and provides Buffer to isomorphic-git
    define: {
      IS_BROWSER: 'true', DEBUG: 'false',
      __CURATOR_BUILD_ID__: JSON.stringify(buildId),
      __CURATOR_SYNC_OAUTH_CONFIG__: JSON.stringify(oauth),
    },
    inject: shared ? [shim('process.ts')] : [shim('buffer.ts'), shim('process.ts')],
    // floccus compiles for ES6, where a class field without a value declares
    // nothing. Curator's own tsconfig would turn each into `field = undefined`,
    // which clears what a base constructor has just set.
    tsconfigRaw: { compilerOptions: { useDefineForClassFields: false } },
    plugins: shared ? [hostPlugin, sharedWorkerModules] : [hostPlugin],
  })
  const imports = shared ? [
    "import { Parser as curatorXmlParser } from 'htmlparser2'",
    "import loadGitRuntime from '" + SYNC_GIT_MODULE + "'",
    '',
  ].join('\n') : ''
  const code = imports + lazyModule('loadSyncEngine', result.outputFiles[0].text, 'module.exports.default')
  return { code, metafile: result.metafile }
}
