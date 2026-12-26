import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import {
  CHROMIUM_FALLBACK_ENV_KEY,
  cleanupIsolatedRunDir,
  createExclusiveIsolatedDir,
  createIsolatedRunId,
  EGO_LITE_ENV_KEY,
  launchIsolatedExtensionContext
} from './isolated-browser.mjs'

const SWITCH = '--disable-posthog'
const EGO = { env: { [EGO_LITE_ENV_KEY]: '/fake/ego-lite' }, fileExists: () => true }
const CI_FALLBACK = { env: { GITHUB_ACTIONS: 'true', [CHROMIUM_FALLBACK_ENV_KEY]: '1' }, platform: 'linux', fileExists: () => false }

/** Runs the real launcher up to an in-memory browser and returns the engine and arguments it would have started. */
async function launchArgs(environment, options = {}) {
  const distDir = await createExclusiveIsolatedDir(process.cwd(), createIsolatedRunId('ego-telemetry'))
  try {
    await writeFile(path.join(distDir, 'manifest.json'), '{}')
    let args = null
    const session = await launchIsolatedExtensionContext({
      ...environment,
      ...options,
      distDir,
      log: () => {},
      chromiumLauncher: {
        async launchPersistentContext(_profileDir, launchOptions) {
          args = launchOptions.args
          return { serviceWorkers: () => [{ url: () => 'chrome-extension://memory/worker.js' }], async close() {} }
        }
      }
    })
    await session.close()
    return { engine: session.browser.engine, args }
  } finally {
    await cleanupIsolatedRunDir(distDir)
  }
}

const withoutSwitch = (args) => args.filter((arg) => arg !== SWITCH)

test('an isolated Ego Lite starts with its telemetry off exactly once, however often a caller asks for it', async () => {
  for (const extraArgs of [undefined, [], [SWITCH], ['--first', SWITCH, '--second', SWITCH, '--first']]) {
    const { engine, args } = await launchArgs(EGO, { extraArgs })
    assert.equal(engine, 'ego-lite')
    assert.equal(args.filter((arg) => arg === SWITCH).length, 1, JSON.stringify(extraArgs))
    const custom = withoutSwitch(extraArgs ?? [])
    assert.deepEqual(withoutSwitch(args).slice(-custom.length || Infinity), custom, 'custom arguments keep their order and repetitions')
  }
})

test('the switch changes nothing else: proxy, resolver rules and network log arguments stay in place', async () => {
  const options = { proxyServer: 'http://127.0.0.1:9', hostResolverRules: 'MAP * ~NOTFOUND', enableNetLog: true, extraArgs: ['--custom=1'] }
  const names = ({ args }) => withoutSwitch(args).map((arg) => arg.split('=')[0])
  const ego = await launchArgs(EGO, options)
  assert.deepEqual(names(ego), names(await launchArgs(CI_FALLBACK, options)))
  for (const expected of ['--proxy-server=http://127.0.0.1:9', '--host-resolver-rules=MAP * ~NOTFOUND', '--custom=1']) {
    assert.ok(ego.args.includes(expected), expected)
  }
  assert.equal(names(ego).filter((name) => name === '--log-net-log').length, 1)
})

test('the Chromium fallback never receives the switch by itself and passes custom arguments through untouched', async () => {
  const plain = await launchArgs(CI_FALLBACK)
  assert.equal(plain.engine, 'chromium-fallback')
  assert.equal(plain.args.includes(SWITCH), false)

  const extraArgs = ['--first', SWITCH, '--second', SWITCH, '--first']
  assert.deepEqual((await launchArgs(CI_FALLBACK, { extraArgs })).args.slice(-extraArgs.length), extraArgs)
})
