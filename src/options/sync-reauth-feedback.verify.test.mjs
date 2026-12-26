import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { buildSyncEngine } from '../vendor/floccus/curator/build.mjs'
import {
  installLocalOAuthWorkerHarness,
  isExpectedClosingDisconnectError,
  runSyncReauthFeedbackTest
} from './sync-reauth-feedback.verify.browser.test.mjs'

const editorInputBundle = await build({
  stdin: {
    contents: "export { buildSyncProfileInput } from './src/ui/sync/SyncProfileEditor.tsx'",
    resolveDir: process.cwd(),
    loader: 'ts'
  },
  bundle: true,
  treeShaking: true,
  write: false,
  format: 'esm',
  platform: 'node',
  jsx: 'automatic',
  plugins: [{
    name: 'ignore-css',
    setup(buildApi) {
      buildApi.onLoad({ filter: /\.css$/ }, () => ({ contents: '', loader: 'js' }))
    }
  }]
})
const { buildSyncProfileInput } = await import(
  `data:text/javascript;base64,${Buffer.from(editorInputBundle.outputFiles[0].text).toString('base64')}`
)

test('existing OAuth profile save excludes auth-managed fields while new OAuth and WebDAV keep them', async () => {
  for (const adapterType of ['google-drive', 'dropbox']) {
    const existingInput = buildSyncProfileInput({
      draft: {
        type: adapterType,
        label: 'Window A Renamed',
        localRoot: '2',
        bookmark_file: 'bookmarks.xbel',
        username: 'Window A Stale User',
        dropboxAccountId: 'dbid:stale',
        enabled: true
      },
      type: adapterType,
      isExistingProfile: true,
      password: '',
      passphrase: '',
      removePassphrase: false,
      refreshToken: 'window-a-stale-token'
    })
    assert.equal(Object.hasOwn(existingInput, 'refreshToken'), false)
    assert.equal(Object.hasOwn(existingInput, 'username'), false)
    assert.equal(Object.hasOwn(existingInput, 'dropboxAccountId'), false)
    assert.equal(existingInput.label, 'Window A Renamed')

    const newInput = buildSyncProfileInput({
      draft: {
        type: adapterType,
        label: 'Brand New',
        localRoot: '2',
        bookmark_file: 'bookmarks.xbel',
        username: 'New OAuth User',
        ...(adapterType === 'dropbox' ? { dropboxAccountId: 'dbid:new' } : {}),
        enabled: true
      },
      type: adapterType,
      isExistingProfile: false,
      password: '',
      passphrase: '',
      removePassphrase: false,
      refreshToken: 'new-oauth-token'
    })
    assert.equal(newInput.refreshToken, 'new-oauth-token')
    assert.equal(newInput.username, 'New OAuth User')
    if (adapterType === 'dropbox') assert.equal(newInput.dropboxAccountId, 'dbid:new')
  }

  const webdavInput = buildSyncProfileInput({
    draft: {
      type: 'webdav',
      url: 'https://dav.example.invalid/',
      localRoot: '2',
      username: 'alice',
      bookmark_file: 'bookmarks.xbel'
    },
    type: 'webdav',
    isExistingProfile: true,
    password: 'secret-password',
    passphrase: '',
    removePassphrase: false,
    refreshToken: null
  })
  assert.equal(webdavInput.username, 'alice')
  assert.equal(webdavInput.password, 'secret-password')
})

test('two-window re-auth then stale window label-only save preserves newer token and username', async () => {
  const { code } = await buildSyncEngine({
    oauth: {
      extensionId: 'qa-extension',
      clients: {
        'google-drive': { clientId: 'publisher-google', clientSecret: 'publisher-secret' },
        dropbox: { clientId: 'publisher-dropbox' }
      }
    }
  })
  const load = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).default
  const originalChrome = globalThis.chrome
  const originalFetch = globalThis.fetch
  const originalTimeout = globalThis.setTimeout
  const timers = []
  const stored = {}
  const redirect = 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/'
  const state = { refreshToken: 'token-a', user: 'Window A User' }
  const nodes = [
    { id: '0', title: '' },
    { id: '1', parentId: '0', title: 'Bookmarks Bar' },
    { id: '2', parentId: '1', title: 'QA' }
  ]
  globalThis.setTimeout = (...args) => {
    const timer = originalTimeout(...args)
    timers.push(timer)
    return timer
  }
  globalThis.chrome = {
    runtime: { id: 'qa-extension' },
    bookmarks: {
      async getTree() {
        return [{ ...nodes[0], children: [{ ...nodes[1], children: [{ ...nodes[2], children: [] }] }] }]
      },
      async get(id) {
        return [nodes.find((node) => node.id === id)]
      }
    },
    notifications: { clear: async () => true },
    identity: {
      getRedirectURL: () => redirect,
      async launchWebAuthFlow({ url }) {
        const auth = new URL(url)
        return `${redirect}?code=code&state=${auth.searchParams.get('state')}`
      }
    },
    storage: {
      local: {
        async get(keys) {
          if (typeof keys === 'string') return { [keys]: stored[keys] }
          if (Array.isArray(keys)) return Object.fromEntries(keys.map((key) => [key, stored[key]]))
          return Object.fromEntries(Object.entries(keys).map(([key, fallback]) => [key, stored[key] ?? fallback]))
        },
        async set(values) { Object.assign(stored, structuredClone(values)) },
        async remove(keys) { for (const key of Array.isArray(keys) ? keys : [keys]) delete stored[key] }
      }
    }
  }
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/token')) {
      return Response.json({ access_token: 'fixture-access', refresh_token: state.refreshToken })
    }
    return Response.json({ user: { displayName: state.user } })
  }
  try {
    const engine = load()
    await engine.start({ onLocalBookmarkCreate() {}, beforeLocalOverwrite: async () => {}, notificationIcon: 'fixture.png' })
    const id = await engine.createProfile({
      type: 'google-drive',
      localRoot: '2',
      bookmark_file: 'bookmarks.xbel',
      username: 'Initial User',
      refreshToken: 'initial-token',
      oauthClientId: 'publisher-google',
      enabled: false,
      syncIntervalEnabled: false,
      syncOnStartupEnabled: false
    })
    // Window A re-authenticates first and keeps its editor open.
    const authA = await engine.authorize('google-drive', undefined, id)
    // Window B re-authenticates the same profile with newer credentials.
    state.refreshToken = 'token-b'
    state.user = 'Window B User'
    await engine.authorize('google-drive', undefined, id)

    // Window A only renames the profile and clicks Save using buildSyncProfileInput.
    const windowAPayload = buildSyncProfileInput({
      draft: {
        type: 'google-drive',
        label: 'Window A Label',
        localRoot: '2',
        bookmark_file: 'bookmarks.xbel',
        username: authA.username
      },
      type: 'google-drive',
      isExistingProfile: true,
      password: '',
      passphrase: '',
      removePassphrase: false,
      refreshToken: authA.refreshToken
    })
    await engine.updateProfile(id, windowAPayload)
    const saved = JSON.parse(stored['curatorSync:accounts'])[id]
    assert.equal(saved.label, 'Window A Label')
    assert.equal(saved.refreshToken, 'token-b')
    assert.equal(saved.username, 'Window B User')
  } finally {
    for (const timer of timers) clearTimeout(timer)
    globalThis.setTimeout = originalTimeout
    globalThis.fetch = originalFetch
    globalThis.chrome = originalChrome
  }
})

test('runSyncReauthFeedbackTest closes proxy on fixture startup failure and preserves cleanup errors via AggregateError', async () => {
  let proxyCloseCount = 0
  await assert.rejects(
    () => runSyncReauthFeedbackTest({
      startProxy: async () => ({
        url: 'http://127.0.0.1:41001',
        async close() { proxyCloseCount++ }
      }),
      startOAuthServer: async () => {
        throw new Error('fixture bind failed')
      }
    }),
    /fixture bind failed/
  )
  assert.equal(proxyCloseCount, 1, 'proxy must be closed when fixture server startup fails')

  let secondProxyClosed = 0
  await assert.rejects(
    () => runSyncReauthFeedbackTest({
      startProxy: async () => ({
        url: 'http://127.0.0.1:41002',
        async close() {
          secondProxyClosed++
          throw new Error('proxy close boom')
        }
      }),
      startOAuthServer: async () => {
        throw new Error('fixture bind boom')
      }
    }),
    (error) => {
      assert.ok(error instanceof AggregateError, 'must preserve both primary and cleanup errors via AggregateError')
      const messages = error.errors.map((item) => item.message).join('\n')
      assert.match(messages, /fixture bind boom/)
      assert.match(messages, /proxy close boom/)
      return true
    }
  )
  assert.equal(secondProxyClosed, 1)
})

test('closing exception filter rejects non-closing disconnects, Route is already handled, and delayed closing route failures', async () => {
  assert.equal(isExpectedClosingDisconnectError(new Error('Target closed'), false), false)
  assert.equal(isExpectedClosingDisconnectError(new Error('Permission denied'), true), false)
  assert.equal(isExpectedClosingDisconnectError(new Error('Route is already handled!'), true), false)
  assert.equal(isExpectedClosingDisconnectError(new Error('Target closed'), true), true)

  // Non-disconnect rejection during close-phase harness install must be awaited and surfaced as failure.
  let harnessResolvedAfterClose = false
  await assert.rejects(
    () => runSyncReauthFeedbackTest({
      startProxy: async () => ({ url: 'http://127.0.0.1:41003', async close() {} }),
      startOAuthServer: async () => ({ baseUrl: 'http://127.0.0.1:41004', state: { requests: [] }, async close() {} }),
      createSwMonitor: () => ({
        attachWorker() {},
        async attachBrowserCdp() {},
        async waitForPendingInstalls() {},
        async collect() {}
      }),
      launchContext: async ({ onContextCreated }) => {
        const listeners = new Map()
        const context = {
          setDefaultTimeout() {},
          async addInitScript() {},
          pages: () => [],
          serviceWorkers: () => [],
          on(event, handler) {
            const list = listeners.get(event) ?? []
            list.push(handler)
            listeners.set(event, list)
          },
          async route() {},
          async newPage() {
            throw new Error('stop after startup')
          }
        }
        await onContextCreated(context)
        const fakeWorker = { url: () => 'chrome-extension://fake/sw.js', async evaluate() {} }
        return {
          context,
          serviceWorker: fakeWorker,
          extensionBaseUrl: 'chrome-extension://fake',
          async close() {
            const lateWorker = {
              url: () => 'chrome-extension://fake/late-sw.js',
              evaluate: () => new Promise((_, reject) => {
                setTimeout(() => {
                  harnessResolvedAfterClose = true
                  reject(new Error('non-disconnect harness failure during close'))
                }, 15)
              })
            }
            for (const handler of listeners.get('serviceworker') ?? []) handler(lateWorker)
          }
        }
      }
    }),
    (error) => {
      assert.equal(harnessResolvedAfterClose, true, 'must await pendingHarnessInstalls before settling')
      assert.match(error.message, /non-disconnect harness failure during close/)
      return true
    }
  )

  // Non-closing Target closed on harness install must NOT be ignored.
  await assert.rejects(
    () => runSyncReauthFeedbackTest({
      startProxy: async () => ({ url: 'http://127.0.0.1:41005', async close() {} }),
      startOAuthServer: async () => ({ baseUrl: 'http://127.0.0.1:41006', state: { requests: [] }, async close() {} }),
      createSwMonitor: () => ({
        attachWorker() {},
        async attachBrowserCdp() {},
        async waitForPendingInstalls() {},
        async collect() {}
      }),
      launchContext: async ({ onContextCreated }) => {
        const activeWorker = {
          url: () => 'chrome-extension://fake/sw.js',
          evaluate: async () => { throw new Error('Target closed') }
        }
        const context = {
          setDefaultTimeout() {},
          async addInitScript() {},
          pages: () => [],
          serviceWorkers: () => [activeWorker],
          on() {},
          async route() {},
          async newPage() { throw new Error('abort test') }
        }
        await onContextCreated(context)
        return {
          context,
          serviceWorker: activeWorker,
          extensionBaseUrl: 'chrome-extension://fake',
          async close() {}
        }
      }
    }),
    (error) => {
      assert.match(error.message, /oauth harness install .*Target closed/)
      return true
    }
  )

  // Closing-phase delayed async route failure (close returns before continue rejects) and Route is already handled must fail.
  let lateRouteSettled = false
  await assert.rejects(
    () => runSyncReauthFeedbackTest({
      startProxy: async () => ({ url: 'http://127.0.0.1:41007', async close() {} }),
      startOAuthServer: async () => ({ baseUrl: 'http://127.0.0.1:41008', state: { requests: [] }, async close() {} }),
      createSwMonitor: () => ({
        attachWorker() {},
        async attachBrowserCdp() {},
        async waitForPendingInstalls() {},
        async collect() {}
      }),
      launchContext: async ({ onContextCreated }) => {
        let routeHandler = null
        const activeWorker = { url: () => 'chrome-extension://fake/sw.js', async evaluate() {} }
        const context = {
          setDefaultTimeout() {},
          async addInitScript() {},
          pages: () => [],
          serviceWorkers: () => [activeWorker],
          on() {},
          async route(_pattern, handler) { routeHandler = handler },
          async newPage() { throw new Error('stop before scenarios') }
        }
        await onContextCreated(context)
        return {
          context,
          serviceWorker: activeWorker,
          extensionBaseUrl: 'chrome-extension://fake',
          async close() {
            // Fire route handler without awaiting it so close() returns before continue() rejects asynchronously.
            void routeHandler({
              request: () => ({ url: () => 'http://127.0.0.1:41008/oauth/delayed' }),
              continue: () => new Promise((_, reject) => {
                setTimeout(() => {
                  lateRouteSettled = true
                  reject(new Error('late async route rejection during close'))
                }, 15)
              })
            })
            void routeHandler({
              request: () => ({ url: () => 'http://127.0.0.1:41008/oauth/duplicate' }),
              continue: async () => { throw new Error('Route is already handled!') }
            })
          }
        }
      }
    }),
    (error) => {
      assert.equal(lateRouteSettled, true, 'must await in-flight route handlers before settling')
      assert.match(error.message, /route\.continue failed .*late async route rejection during close/)
      assert.match(error.message, /route\.continue failed .*Route is already handled!/)
      return true
    }
  )
})

test('injected SW fetch wrapper only rewrites exact HTTPS OAuth endpoints and HTTP methods', async () => {
  const originalFetch = globalThis.fetch
  const originalChrome = globalThis.chrome
  const originalInstalled = globalThis.__curatorReauthOAuthStubInstalled
  const originalMode = globalThis.__curatorReauthOAuthMode
  const seenUrls = []
  globalThis.fetch = async (input) => {
    const seen = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    seenUrls.push(seen)
    return new Response('{}', { status: 200 })
  }
  globalThis.chrome = {}
  delete globalThis.__curatorReauthOAuthStubInstalled
  delete globalThis.__curatorReauthOAuthMode
  try {
    const base = 'http://127.0.0.1:50000'
    installLocalOAuthWorkerHarness({ baseUrl: base, mode: 'success' })

    const invoke = async (input, init) => {
      seenUrls.length = 0
      await globalThis.fetch(input, init)
      return seenUrls[0]
    }

    assert.equal(
      await invoke('https://oauth2.googleapis.com/token', { method: 'POST' }),
      `${base}/oauth/oauth2.googleapis.com/token`
    )
    assert.equal(
      await invoke(new URL('https://www.googleapis.com/drive/v3/about?fields=user/displayName')),
      `${base}/oauth/www.googleapis.com/drive/v3/about?fields=user/displayName`
    )
    assert.equal(
      await invoke(new Request('https://www.dropbox.com/oauth2/token', { method: 'POST' })),
      `${base}/oauth/www.dropbox.com/oauth2/token`
    )
    assert.equal(
      await invoke('https://api.dropboxapi.com/2/users/get_current_account', { method: 'POST' }),
      `${base}/oauth/api.dropboxapi.com/2/users/get_current_account`
    )

    // Disallowed protocol, port, HTTP method, path, or spoofed host must pass through untouched.
    assert.equal(
      await invoke('http://oauth2.googleapis.com/token', { method: 'POST' }),
      'http://oauth2.googleapis.com/token'
    )
    assert.equal(
      await invoke('https://oauth2.googleapis.com:8443/token', { method: 'POST' }),
      'https://oauth2.googleapis.com:8443/token'
    )
    assert.equal(
      await invoke('https://oauth2.googleapis.com/token', { method: 'GET' }),
      'https://oauth2.googleapis.com/token'
    )
    assert.equal(
      await invoke(new Request('https://oauth2.googleapis.com/token', { method: 'GET' })),
      'https://oauth2.googleapis.com/token'
    )
    assert.equal(
      await invoke('https://www.googleapis.com/drive/v3/about', { method: 'POST' }),
      'https://www.googleapis.com/drive/v3/about'
    )
    assert.equal(
      await invoke('https://www.googleapis.com/drive/v3/files', { method: 'GET' }),
      'https://www.googleapis.com/drive/v3/files'
    )
    assert.equal(
      await invoke('https://evil.googleapis.com/token', { method: 'POST' }),
      'https://evil.googleapis.com/token'
    )
    assert.equal(
      await invoke('https://oauth2.googleapis.com.evil.test/token', { method: 'POST' }),
      'https://oauth2.googleapis.com.evil.test/token'
    )
  } finally {
    globalThis.fetch = originalFetch
    globalThis.chrome = originalChrome
    if (originalInstalled === undefined) delete globalThis.__curatorReauthOAuthStubInstalled
    else globalThis.__curatorReauthOAuthStubInstalled = originalInstalled
    if (originalMode === undefined) delete globalThis.__curatorReauthOAuthMode
    else globalThis.__curatorReauthOAuthMode = originalMode
  }
})
