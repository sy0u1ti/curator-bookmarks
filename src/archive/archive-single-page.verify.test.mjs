import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import nodeTest, { afterEach } from 'node:test'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const ROUTE_A = 'https://site.test/app#/a'
const ROUTE_B = 'https://site.test/app#/b'
const ROUTE_PAIRS = [
  [ROUTE_A, ROUTE_B],
  ['https://site.test/app#orders?id=1', 'https://site.test/app#orders?id=2'],
  ['https://site.test/app#!order=1', 'https://site.test/app#!order=2'],
  ['https://site.test/app#view=order&id=1', 'https://site.test/app#view=order&id=2']
]

async function loadTsModule(name) {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT_DIR, 'src/archive', name)],
    bundle: true, format: 'esm', platform: 'browser', write: false
  })
  return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`)
}

const controllerModule = await loadTsModule('archive-single-controller.ts')
const downloadModule = await loadTsModule('archive-single-download.ts')
const sourceModule = await loadTsModule('archive-single-source.ts')
const copyModule = await loadTsModule('archive-single-copy.ts')
const libraryModule = await loadTsModule('page-archive.ts')
await esbuild.stop()
const { T09A_COPY } = copyModule

const originalWarn = console.warn
// A promise that never settles must fail its own test instead of hanging the file.
const test = (name, run) => nodeTest(name, { timeout: 5_000 }, run)
afterEach(() => {
  delete globalThis.chrome
  delete globalThis.document
  console.warn = originalWarn
})

function deferred() {
  let resolve, reject
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

const library = (url, overrides = {}) => ({
  available: true, bookmarked: true, bookmarkId: 'bm-1', bookmarkTitle: 'A', bookmarkUrl: url,
  folderPath: 'Bookmarks bar / 研究', hasSnapshot: true, snapshotExtractedAt: 1, snapshotHasFullText: true, ...overrides
})

const liveDocument = (url) => ({
  finalUrl: url, title: '标题', description: '', author: '', publishedTime: '', headings: [],
  mainText: '正文', markdownBody: '正文', standaloneHtml: `<!doctype html><p>${url}</p>`, warnings: []
})

const mhtml = (url, { top = '', eol = '\r\n', root = url } = {}) => new Blob([[
  'From: <Saved by Blink>', `Snapshot-Content-Location: ${url}`, ...(top ? [top] : []), 'MIME-Version: 1.0',
  'Content-Type: multipart/related;', '\ttype="text/html";', '\tboundary="----b"', '', '',
  '------b', 'Content-Type: text/html', `Content-Location: ${root}`, '', '<p>ok</p>', '------b--', ''
].join(eol)])

async function openController(url = 'https://site.test/a', overrides = {}) {
  console.warn = () => {}
  const world = {
    tab: { id: 7, windowId: 1, url, title: '标题' },
    calls: { permissions: [], downloads: [], syncs: [], captures: 0 },
    emitDownload: null
  }
  const controller = controllerModule.createArchiveSingleController(7, {
    getSourceTab: async () => ({ ...world.tab }),
    requestPermission: async (...args) => { world.calls.permissions.push(args); return { denied: null, originPermission: null } },
    requestSitePermission: async () => true,
    captureMhtml: async () => { world.calls.captures += 1; return mhtml(url) },
    extractDocument: async () => { world.calls.captures += 1; return liveDocument(world.tab.url) },
    loadTagIndex: async () => ({ version: 1, updatedAt: 0, records: {} }),
    inspectLibrary: async (rawUrl) => library(rawUrl),
    syncLibrary: async (input) => {
      world.calls.syncs.push(input)
      return { ok: true, stage: 'done', bookmarkId: 'bm-1', bookmarkCreated: false, folderPath: '', snapshotRecord: null, error: '' }
    },
    startDownload: async (fileName, blob, onState) => {
      world.calls.downloads.push({ fileName, blob })
      world.emitDownload = (status, reason = '') => onState({ status, fileName, size: blob.size, reason })
      world.emitDownload('started')
      return true
    },
    ...overrides
  })
  await controller.loadSource()
  await settle()
  return { controller, world }
}

const failedSync = (overrides = {}) => ({
  ok: false, stage: 'snapshot', bookmarkId: 'bm-1', bookmarkCreated: false, folderPath: '', snapshotRecord: null,
  error: 'Raw English failure', ...overrides
})

function installDownloads(overrides = {}) {
  const listeners = new Set()
  const revoked = []
  const world = { listeners, revoked, start: null, search: null, request: null }
  const downloads = {
    onChanged: { addListener: (fn) => listeners.add(fn), removeListener: (fn) => listeners.delete(fn) },
    download: (request, callback) => { world.request = request; world.start = callback },
    search: (_query, callback) => { world.search = callback },
    ...overrides
  }
  world.runtime = {}
  globalThis.chrome = { runtime: world.runtime, downloads }
  world.emit = (delta) => { for (const fn of [...listeners]) fn(delta) }
  return world
}

function trackRevocations(t) {
  const revoked = []
  const original = URL.revokeObjectURL
  URL.revokeObjectURL = (url) => { revoked.push(url); original.call(URL, url) }
  t.after(() => { URL.revokeObjectURL = original })
  return revoked
}

test('approved copy: all 31 entries are present verbatim', async () => {
  const expected = JSON.parse(await readFile(path.join(ROOT_DIR, 'src/archive/archive-single-copy.fixture.json'), 'utf8'))
  assert.equal(Object.keys(expected).length, 31)
  assert.deepEqual({ ...T09A_COPY }, expected)
})

test('permission copy: MHTML discloses all-sites access and the other formats name only the source site', () => {
  const describe = copyModule.describeArchivePermission
  assert.equal(describe('mhtml', ROUTE_A), T09A_COPY.T09A_PERM_DESC_MHTML)
  assert.match(describe('html', 'https://site.test:8443/x'), /访问 https:\/\/site\.test（不会申请全站权限）/)
  assert.match(describe('markdown', ROUTE_A), /访问 https:\/\/site\.test（不会申请全站权限）/)
  assert.equal(describe('html', undefined), T09A_COPY.T09A_PERM_DESC_HTML_GENERIC)
  assert.equal(describe('markdown', undefined), T09A_COPY.T09A_PERM_DESC_MARKDOWN_GENERIC)
})

test('permission requests stay minimal, start synchronously and separate denial from API failure', async () => {
  const requests = []
  let answer = true
  let held = false
  const runtime = {}
  globalThis.chrome = {
    runtime,
    permissions: {
      request: (query, callback) => { requests.push(query); callback(answer) },
      contains: (_query, callback) => callback(held)
    }
  }
  const request = libraryModule.requestSinglePageArchivePermission
  const pending = request('html', 'https://site.test/x', true)
  assert.deepEqual(requests, [{ origins: ['https://site.test/*'] }], 'must run inside the click')
  assert.equal((await pending).denied, null)
  await request('markdown', 'https://site.test/x', false)
  await request('mhtml', 'https://site.test/x', false)
  await request('mhtml', 'https://site.test/x', true)
  assert.deepEqual(requests.slice(1), [
    { origins: ['https://site.test/*'] },
    { permissions: ['pageCapture'] },
    { permissions: ['pageCapture'], origins: ['https://site.test/*'] }
  ])
  answer = false
  assert.equal((await request('html', 'https://site.test/x', false)).denied, 'site')
  assert.equal((await request('mhtml', 'https://site.test/x', true)).denied, 'mhtml')
  held = true
  assert.equal((await request('mhtml', 'https://site.test/x', true)).denied, 'site')
  runtime.lastError = { message: 'Raw English failure' }
  await assert.rejects(request('html', 'https://site.test/x', false))
  await assert.rejects(request('mhtml', 'https://site.test/x', true))
  delete globalThis.chrome.permissions
  await assert.rejects(request('html', 'https://site.test/x', false), 'a missing API must never count as granted')
})

test('MHTML source check accepts one valid address and tolerates an omitted fragment', async () => {
  const inspect = sourceModule.inspectMhtmlSource
  assert.equal(await inspect(mhtml(ROUTE_A), ROUTE_A), 'same')
  assert.equal(await inspect(mhtml('https://site.test/app'), ROUTE_A), 'same')
  assert.equal(await inspect(mhtml('https://site.test/app', { top: 'Subject: =?utf-8?Q?a?=\r\n =?utf-8?Q?b?=' }), 'https://site.test/app'), 'same')
})

test('MHTML source check rejects conflicting fragments, duplicate headers and broken folding', async () => {
  const inspect = sourceModule.inspectMhtmlSource
  for (const [a, b] of ROUTE_PAIRS) {
    assert.equal(await inspect(mhtml(b), a), 'changed', b)
    assert.equal(await inspect(mhtml(a, { root: b }), a), 'changed', `root part ${b}`)
  }
  assert.equal(await inspect(mhtml(ROUTE_B), 'https://site.test/app'), 'changed')
  assert.equal(await inspect(mhtml('https://other.test/app'), ROUTE_A), 'changed')
  for (const top of [
    `Snapshot-Content-Location: ${ROUTE_B}`,
    `snapshot-content-location: ${ROUTE_A}`,
    'Content-Location: https://site.test/1\r\nContent-Location: https://site.test/2',
    ROUTE_B,
    'not a header',
    'X-Bare: a\nX-Injected: b',
    'X-Bare: a\rX-Injected: b'
  ]) assert.equal(await inspect(mhtml(ROUTE_A, { top }), ROUTE_A), 'invalid', JSON.stringify(top))
  assert.equal(await inspect(mhtml(`\r\n${ROUTE_A}`), ROUTE_A), 'invalid', 'an unindented fold is not a value')
  assert.equal(await inspect(mhtml(''), ROUTE_A), 'invalid')
  assert.equal(await inspect(mhtml(ROUTE_A, { root: `${ROUTE_A}\r\nContent-Location: ${ROUTE_B}` }), ROUTE_A), 'invalid')
  assert.equal(await inspect(mhtml(ROUTE_A, { eol: '\n' }), ROUTE_A), 'invalid')
  assert.equal(await inspect(new Blob(['no headers']), ROUTE_A), 'invalid')
})

function libraryDeps(bookmarkUrl, saved) {
  const node = { id: 'bm-a', parentId: '1', title: 'A', url: bookmarkUrl, syncing: false }
  const children = [node]
  return {
    getTree: async () => [{ id: '0', title: '', children: [{ id: '1', parentId: '0', title: 'Bookmarks bar', children }] }],
    getBookmark: async (id) => children.find((item) => item.id === id) || null,
    loadSnapshots: async () => ({ version: 1, updatedAt: 0, records: {} }),
    loadInboxConfig: async () => ({ enabled: false }),
    loadAutoCleanEnabled: async () => false,
    withSuppressedMutations: (operation) => operation(),
    createNewBookmark: async (details) => {
      const created = { id: 'bm-new', parentId: '1', title: details.title, url: details.url, syncing: false }
      children.push(created)
      return created
    },
    captureSnapshot: async (input) => { saved.push(['fetch', input.bookmarkId, input.url]); return { record: {}, context: {} } },
    captureLiveTabSnapshot: async (input) => { saved.push(['live', input.bookmarkId, input.url]); return { record: {}, context: {}, liveDocument: {} } }
  }
}

test('library matching: a different hash route never reuses the bookmark or snapshot of its sibling', async () => {
  for (const [a, b] of ROUTE_PAIRS) {
    const saved = []
    const deps = libraryDeps(a, saved)
    assert.equal((await libraryModule.inspectArchiveSourceLibraryState(a, deps)).bookmarkId, 'bm-a')
    assert.equal((await libraryModule.inspectArchiveSourceLibraryState(b, deps)).bookmarked, false, b)
    const synced = await libraryModule.syncArchiveSourceToLibrary({ url: b, title: 'B', tabId: 7, existingBookmarkId: 'bm-a' }, deps)
    assert.equal(synced.bookmarkId, 'bm-new')
    assert.deepEqual(saved, [['live', 'bm-new', b]])
  }
  const tracked = libraryDeps('https://site.test/post', [])
  assert.equal((await libraryModule.inspectArchiveSourceLibraryState('https://site.test/post?utm_source=x', tracked)).bookmarkId, 'bm-a')
  assert.equal((await libraryModule.inspectArchiveSourceLibraryState('https://site.test/post#section', tracked)).bookmarkId, 'bm-a')
})

test('library sync: a bookmark returned for another route is refused before any snapshot is written', async () => {
  console.warn = () => {}
  const saved = []
  const deps = {
    ...libraryDeps('https://site.test/other', saved),
    loadInboxConfig: async () => ({ enabled: true, folderTitle: 'Inbox' }),
    captureToInbox: async () => ({ id: 'bm-a', title: 'A', url: ROUTE_A })
  }
  const synced = await libraryModule.syncArchiveSourceToLibrary({ url: ROUTE_B, tabId: 7 }, deps)
  assert.equal(synced.ok, false)
  assert.deepEqual(saved, [])
})

test('library sync: live text of another route is refused at the write and never replaced by the server shell', async () => {
  console.warn = () => {}
  const saved = []
  const deps = libraryDeps(ROUTE_A, saved)
  deps.captureLiveTabSnapshot = async (input) => {
    await input.saveSnapshot({ context: { finalUrl: ROUTE_B } })
    return { record: {}, context: {}, liveDocument: {} }
  }
  const synced = await libraryModule.syncArchiveSourceToLibrary({ url: ROUTE_A, tabId: 7 }, deps)
  assert.equal(synced.ok, false)
  assert.equal(synced.stage, 'snapshot')
  deps.captureLiveTabSnapshot = async () => { throw new Error('unreadable') }
  assert.equal((await libraryModule.syncArchiveSourceToLibrary({ url: ROUTE_A, tabId: 7 }, deps)).ok, false)
  assert.deepEqual(saved, [])
  const plain = libraryDeps('https://site.test/post', saved)
  plain.captureLiveTabSnapshot = deps.captureLiveTabSnapshot
  assert.equal((await libraryModule.syncArchiveSourceToLibrary({ url: 'https://site.test/post', tabId: 7 }, plain)).ok, true)
  assert.deepEqual(saved, [['fetch', 'bm-a', 'https://site.test/post']])
})

test('download: reports started, completed, cancelled and mapped failures, then releases the blob URL once', async (t) => {
  const revoked = trackRevocations(t)
  const cases = [
    [{ state: { current: 'complete' } }, 'completed', ''],
    [{ state: { current: 'interrupted' }, error: { current: 'USER_CANCELED' } }, 'cancelled', ''],
    [{ state: { current: 'interrupted' }, error: { current: 'FILE_NO_SPACE' } }, 'failed', T09A_COPY.T09A_DOWNLOAD_REASON_FILE_NO_SPACE],
    [{ state: { current: 'interrupted' }, error: { current: 'FILE_ACCESS_DENIED' } }, 'failed', T09A_COPY.T09A_DOWNLOAD_REASON_FILE_ACCESS_DENIED],
    [{ state: { current: 'interrupted' }, error: { current: 'FILE_TOO_LARGE' } }, 'failed', T09A_COPY.T09A_DOWNLOAD_REASON_FILE_FAILED],
    [{ state: { current: 'interrupted' }, error: { current: 'NETWORK_TIMEOUT' } }, 'failed', T09A_COPY.T09A_DOWNLOAD_REASON_NETWORK_FAILED],
    [{ state: { current: 'interrupted' }, error: { current: 'CRASH' } }, 'failed', T09A_COPY.T09A_DOWNLOAD_REASON_USER_SHUTDOWN],
    [{ state: { current: 'interrupted' }, error: { current: 'toString' } }, 'failed', T09A_COPY.T09A_DOWNLOAD_FAILED_DEFAULT_REASON]
  ]
  for (const [index, [delta, status, reason]] of cases.entries()) {
    const world = installDownloads()
    const states = []
    const started = downloadModule.startArchiveDownload('a.md', new Blob(['x']), (state) => states.push(state))
    world.emit({ id: 99, state: { current: 'complete' } })
    world.start(5)
    assert.equal(await started, true)
    assert.equal(revoked.length, index)
    world.emit({ id: 5, ...delta })
    world.emit({ id: 5, state: { current: 'complete' } })
    assert.deepEqual(states.map((state) => [state.status, state.reason]), [['started', ''], [status, reason]])
    assert.equal(world.listeners.size, 0)
    assert.equal(revoked.length, index + 1)
    assert.equal(revoked.at(-1), world.request.url)
  }
})

test('download copy: every state uses its approved sentence with the file, size and mapped reason', () => {
  const describe = (status, reason = '') => copyModule.describeDownload({ status, fileName: 'a.md', size: 2048, reason })
  const size = describe('started').match(/（(.+?)）/)[1]
  const expected = (key, reason = '') => T09A_COPY[key].replace('{fileName}', 'a.md').replace('{size}', size).replace('{reason}', reason)
  assert.match(size, /^2(\.0+)? KB$/)
  assert.equal(describe('started'), expected('T09A_DOWNLOAD_STARTED'))
  assert.equal(describe('completed'), expected('T09A_DOWNLOAD_COMPLETED'))
  assert.equal(describe('cancelled'), expected('T09A_DOWNLOAD_CANCELLED'))
  assert.equal(describe('tracking-error'), expected('T09A_DOWNLOAD_TRACKING_ERROR'))
  assert.equal(describe('failed', T09A_COPY.T09A_DOWNLOAD_REASON_FILE_NO_SPACE), '下载失败：a.md 未能保存（磁盘空间不足），请检查磁盘空间或下载目录权限后重试。')
})

test('download: a finish that arrives before the id, or only through search, is still reported', async () => {
  let world = installDownloads()
  let states = []
  let started = downloadModule.startArchiveDownload('a.md', new Blob(['x']), (state) => states.push(state.status))
  world.emit({ id: 5, state: { current: 'complete' } })
  world.start(5)
  assert.equal(await started, true)
  assert.deepEqual(states, ['started', 'completed'])
  world = installDownloads()
  states = []
  started = downloadModule.startArchiveDownload('a.md', new Blob(['x']), (state) => states.push(state.status))
  world.start(6)
  world.search([{ id: 6, state: 'interrupted', error: 'USER_CANCELED' }])
  await started
  assert.deepEqual(states, ['started', 'cancelled'])
})

test('download: a throwing search property still settles, keeps listening and never fakes a failure', async (t) => {
  console.warn = () => {}
  const revoked = trackRevocations(t)
  const world = installDownloads()
  Object.defineProperty(globalThis.chrome.downloads, 'search', { get() { throw new Error('Permission revoked') } })
  const states = []
  const started = downloadModule.startArchiveDownload('a.md', new Blob(['x']), (state) => states.push(state.status))
  assert.doesNotThrow(() => world.start(5))
  assert.equal(await started, true)
  assert.deepEqual(states, ['started', 'tracking-error'])
  assert.equal(revoked.length, 0)
  world.emit({ id: 5, state: { current: 'complete' } })
  assert.deepEqual(states, ['started', 'tracking-error', 'completed'])
  assert.equal(revoked.length, 1)
})

test('download: refused starts settle as not started without raw errors', async (t) => {
  console.warn = () => {}
  const revoked = trackRevocations(t)
  const refused = installDownloads()
  const states = []
  const first = downloadModule.startArchiveDownload('a.md', new Blob(['x']), (state) => states.push(state))
  refused.runtime.lastError = { message: 'Raw English failure' }
  refused.start(undefined)
  assert.equal(await first, false)
  installDownloads({ download: () => { throw new Error('Raw English failure') } })
  assert.equal(await downloadModule.startArchiveDownload('a.md', new Blob(['x']), (state) => states.push(state)), false)
  globalThis.chrome = {}
  globalThis.document = { createElement: () => ({ click: () => { throw new Error('Raw English failure') } }) }
  assert.equal(await downloadModule.startArchiveDownload('a.md', new Blob(['x']), (state) => states.push(state)), false)
  assert.deepEqual(states.map((state) => [state.status, state.reason]), Array(3).fill(['failed', T09A_COPY.T09A_DOWNLOAD_FAILED_DEFAULT_REASON]))
  assert.equal(revoked.length, 3)
})

test('download: without the downloads API only a started download is claimed', async () => {
  let clicked = 0
  globalThis.chrome = { runtime: {} }
  globalThis.document = { createElement: () => ({ click: () => { clicked += 1 } }) }
  const states = []
  assert.equal(await downloadModule.startArchiveDownload('a.md', new Blob(['x']), (state) => states.push(state.status)), true)
  assert.equal(clicked, 1)
  assert.deepEqual(states, ['started'])
})

test('controller: a denied permission writes nothing and switching format only asks for confirmation', async () => {
  const denials = [['mhtml', 'mhtml', T09A_COPY.T09A_PERM_DENIED_MHTML], ['html', 'site', null], ['markdown', 'site', null]]
  for (const [format, denied, message] of denials) {
    const { controller, world } = await openController('https://site.test/a', {
      requestPermission: async () => ({ denied, originPermission: null })
    })
    if (format !== 'mhtml') controller.selectFormat(format)
    controller.setSyncToLibrary(true)
    await controller.save()
    const state = controller.getState()
    assert.equal(state.error, message ?? T09A_COPY.T09A_PERM_DENIED_SITE.replace('{origin}', 'https://site.test'))
    assert.equal(state.denied, true)
    assert.equal(state.saving, false)
    assert.deepEqual([world.calls.captures, world.calls.downloads.length, world.calls.syncs.length, state.result], [0, 0, 0, null])
    const next = format === 'markdown' ? 'html' : 'markdown'
    controller.selectFormat(next, true)
    assert.equal(controller.getState().format, next)
    assert.equal(controller.getState().error, '')
    assert.equal(controller.getState().denied, false)
    assert.match(controller.getState().notice, /^已切换为「.+」，请确认上方权限说明后点击「保存离线文件」。$/)
    assert.equal(world.calls.downloads.length, 0)
  }
})

test('controller: permission API failure is not reported as a denial', async () => {
  const { controller, world } = await openController('https://site.test/a', {
    requestPermission: async () => { throw new Error('Raw English failure') }
  })
  await controller.save()
  assert.equal(controller.getState().error, T09A_COPY.T09A_PERM_API_ERROR)
  assert.equal(controller.getState().denied, false)
  assert.equal(world.calls.captures, 0)
})

test('controller: a source that moves before, during or after capture is never written', async () => {
  for (const [a, b] of ROUTE_PAIRS) {
    for (const moment of ['permission', 'capture', 'document', 'tags']) {
      let world
      const opened = await openController(a, {
        requestPermission: async () => { if (moment === 'permission') world.tab.url = b; return { denied: null, originPermission: null } },
        extractDocument: async () => {
          if (moment === 'capture') { world.tab.url = b; throw new Error('Raw English failure') }
          return liveDocument(moment === 'document' ? b : a)
        },
        loadTagIndex: async () => { if (moment === 'tags') world.tab.url = b; return { records: {} } }
      })
      world = opened.world
      opened.controller.selectFormat('html')
      opened.controller.setSyncToLibrary(true)
      await opened.controller.save()
      const state = opened.controller.getState()
      assert.equal(state.error, T09A_COPY.T09A_SOURCE_CHANGED_ABORT, `${moment} ${b}`)
      assert.deepEqual([world.calls.downloads.length, world.calls.syncs.length, state.result, state.saving], [0, 0, null, false])
      assert.equal(state.source.url, world.tab.url)
    }
  }
  const { controller, world } = await openController(ROUTE_A, { captureMhtml: async () => mhtml(ROUTE_B) })
  await controller.save()
  assert.equal(controller.getState().error, T09A_COPY.T09A_SOURCE_CHANGED_ABORT)
  assert.equal(world.calls.downloads.length, 0)
  world.tab = { id: 7, windowId: 1 }
  await controller.save()
  assert.equal(controller.getState().error, T09A_COPY.T09A_SOURCE_CHANGED_ABORT, 'a missing address must abort too')
})

test('controller: capture failure on an unchanged page shows safe copy', async () => {
  for (const captureMhtml of [async () => { throw new Error('Raw English failure') }, async () => new Blob(['broken'])]) {
    const { controller, world } = await openController('https://site.test/a', { captureMhtml })
    await controller.save()
    assert.equal(controller.getState().error, T09A_COPY.T09A_CAPTURE_FAILED)
    assert.equal(world.calls.downloads.length, 0)
  }
})

test('controller: reloading the same URL keeps the real bookmark state and queries it again', async () => {
  let pending = null
  let inspections = 0
  const { controller } = await openController('https://site.test/a', {
    inspectLibrary: async (url) => { inspections += 1; return pending ? pending.promise : library(url) }
  })
  assert.equal(controller.getState().library.hasSnapshot, true)
  pending = deferred()
  await controller.loadSource()
  assert.equal(inspections, 2)
  assert.equal(controller.getState().library.bookmarkId, 'bm-1')
  assert.equal(controller.getState().library.hasSnapshot, true)
  assert.equal(controller.getState().bookmarkId, 'bm-1')
  pending.resolve(library('https://site.test/a', { bookmarkId: 'bm-2' }))
  await settle()
  assert.equal(controller.getState().bookmarkId, 'bm-2')
})

test('controller: a new page clears the old library state and late or failed answers never return it', async () => {
  const answers = { [ROUTE_A]: deferred(), [ROUTE_B]: deferred() }
  const { controller, world } = await openController(ROUTE_A, { inspectLibrary: (url) => answers[url].promise })
  world.tab.url = ROUTE_B
  await controller.loadSource()
  answers[ROUTE_A].resolve(library(ROUTE_A))
  await settle()
  assert.equal(controller.getState().library.bookmarked, false)
  controller.selectFormat('markdown')
  await controller.save()
  const text = await world.calls.downloads[0].blob.text()
  assert.ok(text.includes('正文') && !text.includes('研究'))
  answers[ROUTE_B].reject(new Error('Raw English failure'))
  await settle()
  assert.doesNotMatch(controller.getState().libraryError, /English/)
  assert.equal(controller.getState().bookmarkId, '')
})

test('controller: Markdown carries tags and folder of the exact route only', async () => {
  const record = (bookmarkId, url, tag) => ({ bookmarkId, url, tags: [tag], manualTags: [tag], summary: `摘要${tag}`, notes: `笔记${tag}` })
  const { controller, world } = await openController(ROUTE_B, {
    inspectLibrary: async () => library(ROUTE_B),
    loadTagIndex: async () => ({ records: { 'bm-a': record('bm-a', ROUTE_A, 'only-a'), 'bm-1': record('bm-1', ROUTE_B, 'only-b') } })
  })
  controller.selectFormat('markdown')
  await controller.save()
  const text = await world.calls.downloads[0].blob.text()
  assert.match(text, /only-b/)
  assert.match(text, /笔记only-b/)
  assert.match(text, /研究/)
  assert.doesNotMatch(text, /only-a/)
})

test('controller: save is locked before the first await and a refused download is never synced', async () => {
  const gate = deferred()
  const { controller, world } = await openController('https://site.test/a', {
    requestPermission: () => { world.calls.permissions.push(1); return gate.promise },
    startDownload: async (fileName, blob, onState) => { onState({ status: 'cancelled', fileName, size: blob.size, reason: '' }); return false }
  })
  controller.setSyncToLibrary(true)
  const first = controller.save()
  const second = controller.save()
  controller.selectFormat('markdown')
  assert.equal(controller.getState().format, 'mhtml', 'the format is fixed while saving')
  gate.resolve({ denied: null, originPermission: null })
  await Promise.all([first, second])
  assert.equal(world.calls.permissions.length, 1)
  assert.equal(world.calls.syncs.length, 0)
  assert.equal(controller.getState().download.status, 'cancelled')
  assert.equal(controller.getState().saving, false)
})

test('controller: sync failure copy follows the real file and bookmark state', async () => {
  const describe = (controller) => copyModule.describeSyncFailure(controller.getState())
  const { controller, world } = await openController('https://site.test/a', {
    syncLibrary: async () => failedSync({ bookmarkCreated: true, folderPath: 'Bookmarks bar / Inbox' })
  })
  controller.setSyncToLibrary(true)
  await controller.save()
  assert.equal(describe(controller), T09A_COPY.T09A_SYNC_FAILED_FILE_UNCONFIRMED)
  world.emitDownload('completed')
  assert.equal(describe(controller), T09A_COPY.T09A_SYNC_SNAPSHOT_FAILED_BOOKMARK_SAVED.replace('{folderPath}', 'Bookmarks bar / Inbox'))
  const plain = await openController('https://site.test/a', { syncLibrary: async () => failedSync() })
  plain.controller.setSyncToLibrary(true)
  await plain.controller.save()
  plain.world.emitDownload('completed')
  assert.equal(describe(plain.controller), T09A_COPY.T09A_SYNC_FAILED_FILE_CONFIRMED)
  plain.world.emitDownload('failed')
  assert.equal(describe(plain.controller), T09A_COPY.T09A_SYNC_FAILED_FILE_UNCONFIRMED)
})

async function openFailedSync(requestSitePermission) {
  let failing = true
  const opened = await openController('https://site.test/a', {
    requestSitePermission,
    syncLibrary: async (input) => {
      opened.world.calls.syncs.push(input)
      return failing ? failedSync() : failedSync({ ok: true, stage: 'done' })
    }
  })
  opened.controller.setSyncToLibrary(true)
  await opened.controller.save()
  assert.ok(opened.controller.getState().syncFailure)
  failing = false
  opened.world.calls.syncs.length = 0
  return opened
}

test('controller: retry locks before its first await and denial or API failure writes nothing', async () => {
  const gate = deferred()
  let requests = 0
  const { controller, world } = await openFailedSync(() => { requests += 1; return gate.promise })
  const retries = [controller.retrySync(), controller.retrySync(), controller.save()]
  assert.equal(controller.getState().syncing, true)
  gate.resolve(false)
  await Promise.all(retries)
  assert.equal(requests, 1)
  assert.equal(world.calls.syncs.length, 0)
  assert.equal(world.calls.downloads.length, 1)
  assert.equal(copyModule.describeSyncFailure(controller.getState()), T09A_COPY.T09A_SYNC_FAILED_FILE_UNCONFIRMED)
  const broken = await openFailedSync(async () => { throw new Error('Raw English failure') })
  await broken.controller.retrySync()
  assert.equal(broken.world.calls.syncs.length, 0)
  assert.ok(broken.controller.getState().syncFailure)
  const granted = await openFailedSync(async () => true)
  await granted.controller.retrySync()
  assert.equal(granted.world.calls.syncs.length, 1)
  assert.equal(granted.controller.getState().syncFailure, null)
  assert.ok(granted.controller.getState().syncMessage)
})

test('controller: an expired retry or download never writes back into a newly chosen format', async () => {
  const gate = deferred()
  const { controller, world } = await openFailedSync(() => gate.promise)
  const retry = controller.retrySync()
  controller.selectFormat('markdown')
  gate.resolve(true)
  await retry
  world.emitDownload('failed', 'old')
  const state = controller.getState()
  assert.equal(world.calls.syncs.length, 0)
  assert.deepEqual([state.syncFailure, state.syncMessage, state.download, state.error, state.syncing], [null, '', null, '', false])
  const late = deferred()
  const syncStarted = deferred()
  const opened = await openController('https://site.test/a', { syncLibrary: () => { syncStarted.resolve(); return late.promise } })
  opened.controller.setSyncToLibrary(true)
  const saving = opened.controller.save()
  await syncStarted.promise
  assert.equal(opened.controller.getState().syncing, true)
  opened.controller.selectFormat('html')
  late.reject(new Error('Raw English failure'))
  await saving
  assert.equal(opened.controller.getState().syncFailure, null)
  assert.equal(opened.controller.getState().syncing, false)
})

test('controller: retry after the source moved aborts, refreshes and writes nothing', async () => {
  const { controller, world } = await openFailedSync(async () => true)
  world.tab.url = 'https://site.test/b'
  await controller.retrySync()
  assert.equal(world.calls.syncs.length, 0)
  assert.equal(controller.getState().error, T09A_COPY.T09A_SOURCE_CHANGED_ABORT)
  assert.equal(controller.getState().source.url, 'https://site.test/b')
})
