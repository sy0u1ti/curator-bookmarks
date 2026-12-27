import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { withIsolatedTempDir } from '../options/availability-rerun-harness.mjs'
import { CHROMIUM_FALLBACK_ENV_KEY, EGO_LITE_ENV_KEY, launchIsolatedExtensionContext } from '../testing/isolated-browser.mjs'
import { chromiumLauncher, FIXTURE_HOST, isAllowedArchiveUrl, readNetLogRequests, startArchiveFixture } from './archive-single-page-browser-harness.mjs'

const fixtureOrigin = `http://${FIXTURE_HOST}:45123`
const savedFile = 'file:///C:/saved/page.html'
const isAllowed = (url) => isAllowedArchiveUrl(url, { fixtureOrigin, allowedFileUrls: new Set([savedFile]) })
const FORBIDDEN = [
  'http://127.0.0.1:9999/secret', 'https://localhost:4343/test', 'http://127.0.0.1:1/ListAccounts', 'http://127.0.0.1:45123/article',
  `http://${FIXTURE_HOST}:9999/article`, `https://${FIXTURE_HOST}:45123/article`, `ws://${FIXTURE_HOST}:45123/socket`,
  'https://external.example.invalid/ping', 'wss://external.example.invalid/socket', 'file:///C:/other.html'
]

test('T09a audit: only the exact fixture origin, saved files and browser-internal addresses are allowed', () => {
  for (const url of [`${fixtureOrigin}/article`, savedFile, 'chrome-extension://abc/src/archive/archive.html', 'blob:chrome-extension://abc/1', 'data:,', 'about:blank']) {
    assert.equal(isAllowed(url), true, url)
  }
  for (const url of FORBIDDEN) assert.equal(isAllowed(url), false, url)
})

test('T09a fixture: the browser account probe is not mistaken for page traffic, and everything else is counted', async () => {
  const fixture = await startArchiveFixture()
  try {
    const local = `http://127.0.0.1:${new URL(fixture.origin).port}`
    const requests = ['/ListAccounts?gpsia=1&source=ChromiumBrowser', '/article', '/fixture.css', '/ListAccounts/other', '/missing?next=/ListAccounts']
    for (const request of requests) await (await fetch(local + request)).arrayBuffer()
    assert.deepEqual(fixture.hits, requests.slice(1))
  } finally {
    await fixture.close()
  }
})

test('T09a audit: NetLog reports other local ports, and a missing or damaged log is an error', () => withIsolatedTempDir('t09a-netlog', async (directory) => {
  const file = path.join(directory, 'netlog.json')
  const expectedLocalUrl = `${fixtureOrigin}/worker-probe`
  const read = () => readNetLogRequests(file, { browserEngine: 'ego-lite', expectedLocalUrl, isAllowed })
  const writeLog = (urls) => writeFile(file, JSON.stringify({
    constants: { logEventTypes: { URL_REQUEST_START_JOB: 1 } },
    events: urls.map((url, id) => ({ source: { id }, type: 1, phase: 1, params: { url } }))
  }))
  await assert.rejects(read, /ENOENT/)
  await writeFile(file, '{not valid json')
  await assert.rejects(read, SyntaxError)
  await writeLog(['http://127.0.0.1:9999/secret'])
  await assert.rejects(read, /expected local fixture request/)
  await writeLog([expectedLocalUrl, savedFile])
  assert.deepEqual(await read(), [])
  const forbidden = [...FORBIDDEN, 'https://update.citrolabs.ai/service/update2']
  await writeLog([expectedLocalUrl, ...forbidden])
  assert.deepEqual((await read()).sort(), forbidden.sort())
}))

test('T09a audit: port 1 stays forbidden whoever asks, and the report names sources without repeating an address', () => withIsolatedTempDir('t09a-sources', async (directory) => {
  const file = path.join(directory, 'netlog.json')
  const eligibility = 'http://127.0.0.1:1/async/folae?token=SECRET'
  const root = 'http://127.0.0.1:1/?cup2key=SECRET'
  const read = async (requests, netError = { ERR_UNSAFE_PORT: -312, 'SECRET name': -9 }) => {
    const reports = []
    await writeFile(file, JSON.stringify({
      constants: { logEventTypes: { URL_REQUEST_START_JOB: 1, FAILED: 2 }, netError },
      events: requests.flatMap(([url, initiator, method, code], id) => [
        { source: { id }, type: 1, phase: 1, params: { url, initiator, method } },
        { source: { id }, type: 2, phase: 0, params: { net_error: code } }
      ])
    }))
    const urls = await readNetLogRequests(file, { browserEngine: 'chromium-fallback', expectedLocalUrl: null, isAllowed, report: (text) => reports.push(text) })
    return { urls, report: reports.join() }
  }
  for (const [initiator, name] of [
    ['chrome-extension://SECRETid', 'extension'], ['https://SECRET.example', 'web'], ['null', 'opaque'],
    ['not an origin', 'none'], ['chrome://SECRET', 'other'], [undefined, 'unknown']
  ]) {
    const { urls, report } = await read([[eligibility, initiator, 'GET', -312], [root, initiator, 'POST', -312]])
    assert.deepEqual(urls, [eligibility, root], name)
    assert.equal(report, `#1 initiator=${name} method=GET error=ERR_UNSAFE_PORT annotation=unknown; #2 initiator=${name} method=POST error=ERR_UNSAFE_PORT annotation=unknown`)
  }
  const mixed = await read([[root, 'https://SECRET.example', 'GET', -312], [root, 'chrome-extension://SECRETid', undefined, undefined], [root, 'not an origin', 'SECRET method', -9]])
  assert.deepEqual(mixed.urls, [root])
  assert.equal(mixed.report, '#1 initiator=web method=GET error=ERR_UNSAFE_PORT annotation=unknown, initiator=extension method=unknown error=unknown annotation=unknown, initiator=none method=unknown error=-9 annotation=unknown')
  assert.deepEqual(await read([[eligibility, 'null', 'GET', -312]], null), { urls: [eligibility], report: 'unknown' }, 'a failed description must keep the finding')
  assert.deepEqual(await read([[`${fixtureOrigin}/article`, 'null', 'GET', 0]]), { urls: [], report: '' })
}))

test('T09a audit: the annotation only names a verified sender of that very request and never excuses it', () => withIsolatedTempDir('t09a-annotations', async (directory) => {
  const file = path.join(directory, 'netlog.json')
  const root = 'http://127.0.0.1:1/?cup2key=SECRET'
  // Calculated separately with Chromium's published hash, so the harness cannot confirm its own mistake.
  const [updateClient, blinkLoader, extensionManifest] = [54845618, 101845102, 5151071]
  const begin = (value, id = 7) => ({ source: { id }, type: 3, phase: 1, params: { traffic_annotation: value } })
  const classify = async (alive, { version = '156.0.8078.4', constants = {} } = {}) => {
    let report = ''
    await writeFile(file, JSON.stringify({
      constants: { logEventTypes: { URL_REQUEST_START_JOB: 1, REQUEST_ALIVE: 3 }, netError: {}, clientInfo: { version }, ...constants },
      events: [...alive, { source: { id: 7 }, type: 1, phase: 1, params: { url: root, initiator: 'not an origin', method: 'POST' } }]
    }))
    const urls = await readNetLogRequests(file, { browserEngine: 'chromium-fallback', expectedLocalUrl: null, isAllowed, report: (text) => { report = text } })
    assert.deepEqual(urls, [root], 'the request stays forbidden whatever its annotation says')
    assert.doesNotMatch(report, /SECRET|cup2key|127\.0|\d{4}/)
    assert.match(report, /^#1 initiator=none method=POST error=unknown annotation=/, 'the other clues must survive')
    return report.split('annotation=')[1]
  }
  assert.equal(await classify([begin(updateClient)]), 'update-client')
  assert.equal(await classify([begin(updateClient), begin(updateClient), begin(blinkLoader, 8)]), 'update-client')
  for (const value of [blinkLoader, extensionManifest]) assert.equal(await classify([begin(value)]), 'other')
  for (const [label, alive, options] of [
    ['missing event', []],
    ['only another source', [begin(updateClient, 8)]],
    ['conflict', [begin(updateClient), begin(blinkLoader)]],
    ['one of two missing', [begin(updateClient), begin(undefined)]],
    ['text', [begin(String(updateClient))]],
    ['fraction', [begin(updateClient + 0.5)]],
    ['null', [begin(null)]],
    ['unlisted number', [begin(1)]],
    ['end event', [{ ...begin(updateClient), phase: 2 }]],
    ['no parameters', [{ ...begin(updateClient), params: undefined }]],
    ['other version', [begin(updateClient)], { version: '157.0.1.1' }],
    ['no version', [begin(updateClient)], { constants: { clientInfo: undefined } }],
    ['no event type', [begin(updateClient), { ...begin(updateClient), type: undefined }], { constants: { logEventTypes: { URL_REQUEST_START_JOB: 1 } } }]
  ]) assert.equal(await classify(alive, options), 'unknown', label)
}))

test('T09a audit: a request without a usable source number is kept, but is never linked to anything', () => withIsolatedTempDir('t09a-numbers', async (directory) => {
  const file = path.join(directory, 'netlog.json')
  const read = async (source, url) => {
    let report = ''
    await writeFile(file, JSON.stringify({
      constants: { logEventTypes: { URL_REQUEST_START_JOB: 1, FAILED: 2, REQUEST_ALIVE: 3 }, netError: { ERR_UNSAFE_PORT: -312 }, clientInfo: { version: '156.0.8078.4' } },
      events: [
        { source, type: 3, phase: 1, params: { traffic_annotation: 54845618 } },
        { source, type: 1, phase: 1, params: { url, initiator: 'not an origin', method: 'POST' } },
        { source, type: 2, phase: 0, params: { net_error: -312 } }
      ]
    }))
    const urls = await readNetLogRequests(file, { browserEngine: 'chromium-fallback', expectedLocalUrl: null, isAllowed, report: (text) => { report = text } })
    return { urls, report }
  }
  for (const url of ['http://127.0.0.1:1/', 'https://external.example.invalid/ping']) {
    for (const source of [{}, { id: null }, { id: '7' }, { id: 1.5 }, { id: -1 }, { id: 2 ** 32 - 1 }, undefined, null]) {
      assert.deepEqual(await read(source, url), { urls: [url], report: '#1 initiator=none method=POST error=unknown annotation=unknown' }, `${JSON.stringify(source)} ${url}`)
    }
    assert.deepEqual(await read({ id: 7 }, url), { urls: [url], report: '#1 initiator=none method=POST error=ERR_UNSAFE_PORT annotation=update-client' })
  }
  const allowed = await read({}, `${fixtureOrigin}/article`)
  assert.deepEqual(allowed, { urls: [], report: '' })
}))

/** Node stands in for the browser and exits on the first Chromium switch, so this reads the real command line without starting one. */
async function readCommandLine(launch) {
  let message = ''
  await assert.rejects(launch({
    launchPersistentContext: (profileDir, options) => chromiumLauncher.launchPersistentContext(profileDir, { ...options, channel: undefined, executablePath: process.execPath })
  }), (error) => { message = error.message; return true })
  return message.split('\n').find((line) => line.includes('<launching>')) ?? assert.fail(message)
}

test('T09a launch: the feature list that Chromium obeys also keeps AimEnabled off, and nothing else changes', () => withIsolatedTempDir('t09a-args', async (directory) => {
  await writeFile(path.join(directory, 'manifest.json'), '{}')
  const environments = {
    'ego-lite': { env: { [EGO_LITE_ENV_KEY]: process.execPath } },
    'chromium-fallback': { env: { GITHUB_ACTIONS: 'true', [CHROMIUM_FALLBACK_ENV_KEY]: '1' }, fileExists: () => false, log: () => {} }
  }
  for (const [engine, environment] of Object.entries(environments)) {
    let shared = null
    const line = await readCommandLine((launcher) => launchIsolatedExtensionContext({
      ...environment, distDir: directory, extraArgs: ['--gaia-url=http://fixture.test'],
      chromiumLauncher: { launchPersistentContext: (profileDir, options) => { shared = options.args; return launcher.launchPersistentContext(profileDir, options) } }
    }))
    const lists = shared.filter((arg) => arg.startsWith('--disable-features='))
    assert.equal(lists.length, 1, engine)
    const complete = lists[0].includes(',AimEnabled') ? lists[0] : `${lists[0]},AimEnabled`
    const expected = shared.map((arg) => (arg === lists[0] ? complete : arg))
    assert.ok(line.includes(` ${expected.join(' ')} `), `${engine}: every shared argument must stay in place`)
    assert.equal(line.match(/--disable-features=\S+/g).at(-1), complete)
  }
  for (const [args, expected = args] of [
    [['--first', '--second']],
    [['--disable-features=One,AimEnabled,Two', '--second']],
    [['--disable-features=One', '--second', '--disable-features=Two'], ['--disable-features=One', '--second', '--disable-features=Two,AimEnabled']]
  ]) {
    const line = await readCommandLine((launcher) => launcher.launchPersistentContext(path.join(directory, 'profile'), { args }))
    assert.ok(line.includes(` ${expected.join(' ')} `), `only an incomplete last list may change: ${args.join(' ')}`)
  }
}))
