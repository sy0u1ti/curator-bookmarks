import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { withIsolatedTempDir } from '../options/availability-rerun-harness.mjs'
import { FIXTURE_HOST, isAllowedArchiveUrl, readNetLogRequests, startArchiveFixture } from './archive-single-page-browser-harness.mjs'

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
