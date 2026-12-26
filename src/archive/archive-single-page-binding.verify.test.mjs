import assert from 'node:assert/strict'
import path from 'node:path'
import nodeTest, { afterEach } from 'node:test'
import { fileURLToPath } from 'node:url'
import { load } from 'cheerio'
import esbuild from 'esbuild'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const test = (name, run) => nodeTest(name, { timeout: 5_000 }, run)

async function loadTsModule(name) {
  const built = await esbuild.build({
    entryPoints: [path.join(ROOT_DIR, 'src/archive', name)],
    bundle: true, format: 'esm', platform: 'browser', write: false
  })
  return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`)
}

const { createArchiveSingleController } = await loadTsModule('archive-single-controller.ts')
const { inspectMhtmlSource } = await loadTsModule('archive-single-source.ts')
const { startArchiveDownload } = await loadTsModule('archive-single-download.ts')
const { syncArchiveSourceToLibrary } = await loadTsModule('page-archive.ts')
const { T09A_COPY } = await loadTsModule('archive-single-copy.ts')
await esbuild.stop()

class CheerioDomParser {
  parseFromString(html) {
    const $ = load(html)
    const wrap = (node) => ({
      get textContent() { return node.text() },
      getAttribute: (name) => node.attr(name) ?? null,
      querySelector: (selector) => { const found = node.find(selector).first(); return found.length ? wrap(found) : null },
      querySelectorAll: (selector) => node.find(selector).toArray().map((item) => wrap($(item))),
      cloneNode: () => wrap(node.clone()),
      remove: () => node.remove()
    })
    return Object.assign(wrap($.root()), { documentElement: wrap($('html')), body: wrap($('body')) })
  }
}
globalThis.DOMParser = CheerioDomParser

const originalWarn = console.warn
const originalFetch = globalThis.fetch
console.warn = () => {}
afterEach(() => {
  delete globalThis.chrome
  delete globalThis.document
  globalThis.fetch = originalFetch
})
process.on('exit', () => { console.warn = originalWarn })

const ARTICLE_TEXT = '这是一段足够长的正文，用来确认只有属于当前网页的内容才会写进对应书签的本地快照。'
const page = (finalUrl, text = ARTICLE_TEXT) => ({
  finalUrl, title: '标题', description: '', ogTitle: '', ogDescription: '', canonicalUrl: '', lang: 'zh', author: '',
  publishedTime: '', headings: [], mainText: text, markdownBody: text, standaloneHtml: `<!doctype html><p>${text}</p>`,
  contentLength: text.length, warnings: []
})
const mhtml = (top, root = top) => new Blob([[
  `Snapshot-Content-Location: ${top}`, 'Content-Type: multipart/related;', '\tboundary="b"', '', '',
  '--b', 'Content-Type: text/html', `Content-Location: ${root}`, '', 'x', '--b--', ''
].join('\r\n')])

// None of these is the page the user just allowed, even where the looser bundle match would call them equal.
const MOVED = [
  ['protocol upgrade', 'http://site.test/post', 'https://site.test/post'],
  ['trailing slash added', 'https://site.test/post', 'https://site.test/post/'],
  ['trailing slash removed', 'https://site.test/post/', 'https://site.test/post'],
  ['other explicit fragment', 'https://site.test/post#first', 'https://site.test/post#second'],
  ['route appears', 'https://site.test/app', 'https://site.test/app#/b'],
  ['other port', 'https://site.test/post', 'https://site.test:8443/post'],
  ['plain other path', 'https://site.test/a', 'https://site.test/b'],
  ['redirector target', 'https://www.google.com/url?q=https%3A%2F%2Fsite.test%2Fpost', 'https://site.test/post']
]
const UNCHANGED = [
  ['tracking added', 'https://site.test/post?id=1', 'https://site.test/post?id=1&utm_source=x'],
  ['tracking removed', 'https://site.test/post?id=1&utm_source=x', 'https://site.test/post?id=1'],
  ['anchor added', 'https://site.test/post', 'https://site.test/post#first'],
  ['anchor removed', 'https://site.test/post#first', 'https://site.test/post']
]

async function openProductionController(url, world) {
  world.tab = { id: 7, windowId: 1, url, title: '标题' }
  world.clicks = 0
  world.requests = []
  world.mhtmlUrl = url
  globalThis.document = { createElement: () => ({ click: () => { world.clicks += 1 } }) }
  globalThis.chrome = {
    runtime: {},
    tabs: { get: (_id, callback) => callback({ ...world.tab }) },
    permissions: { request: (query, callback) => { world.requests.push(query); world.onRequest?.(); callback(true) } },
    pageCapture: { saveAsMHTML: (_options, callback) => { world.onCapture?.(); callback(mhtml(world.mhtmlUrl)) } }
  }
  const controller = createArchiveSingleController(7, {
    extractDocument: async () => { world.onCapture?.(); return page(world.documentUrl || world.tab.url) },
    loadTagIndex: async () => { world.onTags?.(); return { records: {} } },
    syncLibrary: async () => { world.synced = true; return { ok: true, folderPath: '', bookmarkId: '', bookmarkCreated: false } }
  })
  await controller.loadSource()
  return controller
}

for (const [label, from, to] of MOVED) {
  test(`source: ${label} between the grant and the write never saves`, async () => {
    for (const format of ['mhtml', 'html', 'markdown']) {
      for (const moment of ['onRequest', 'onCapture', 'onTags', 'capturedOnly']) {
        if (format === 'mhtml' && moment === 'onTags') continue
        const world = {}
        const controller = await openProductionController(from, world)
        if (moment === 'capturedOnly') Object.assign(world, { documentUrl: to, mhtmlUrl: to })
        else world[moment] = () => { world.tab.url = to }
        controller.selectFormat(format)
        controller.setSyncToLibrary(true)
        await controller.save()
        const state = controller.getState()
        const where = `${format} ${moment}`
        assert.deepEqual([world.clicks, Boolean(world.synced), state.result, state.saving], [0, false, null, false], where)
        assert.equal(state.error, T09A_COPY.T09A_SOURCE_CHANGED_ABORT, where)
        assert.equal(state.source.url, moment === 'capturedOnly' ? from : to, where)
      }
    }
    assert.equal(await inspectMhtmlSource(mhtml(to), from), 'changed')
    assert.equal(await inspectMhtmlSource(mhtml(from, to), from), 'changed')
    assert.equal(await inspectMhtmlSource(mhtml(to, from), from), 'changed')
  })
}

test('source: tracking parameters, plain anchors and an omitted MHTML fragment stay valid', async () => {
  for (const [label, from, to] of UNCHANGED) {
    for (const format of ['mhtml', 'html', 'markdown']) {
      const world = {}
      const controller = await openProductionController(from, world)
      world.onRequest = () => { world.tab.url = to }
      controller.selectFormat(format)
      await controller.save()
      assert.deepEqual([controller.getState().error, world.clicks], ['', 1], `${label} ${format}`)
      assert.equal(controller.getState().download.status, 'started')
    }
  }
  assert.equal(await inspectMhtmlSource(mhtml('https://site.test/app'), 'https://site.test/app#/a'), 'same')
})

function installLibrary({ bookmarkUrl, liveUrl, fetchUrl, change }) {
  const stored = {}
  const node = { id: 'bm-a', parentId: '1', title: 'A', url: bookmarkUrl, syncing: false }
  const children = [node]
  const world = { stored, children, node, fetches: 0, writes: 0, requested: [] }
  const pick = (keys) => Object.fromEntries((typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys || stored))
    .filter((key) => key in stored).map((key) => [key, structuredClone(stored[key])]))
  globalThis.chrome = {
    runtime: {},
    storage: {
      local: {
        get: (keys, callback) => callback(pick(keys)),
        set: (values, callback) => { world.writes += 1; Object.assign(stored, structuredClone(values)); callback() },
        remove: (keys, callback) => { [keys].flat().forEach((key) => delete stored[key]); callback() }
      }
    },
    scripting: {
      executeScript: async () => {
        if (!liveUrl) throw new Error('Cannot access contents of the page')
        change?.(world)
        return [{ result: page(liveUrl, `${ARTICLE_TEXT}来自 ${liveUrl}`) }]
      }
    }
  }
  globalThis.fetch = async (url) => {
    world.fetches += 1
    world.requested.push(url)
    change?.(world)
    const response = new Response(`<html><head><title>标题</title></head><body><article><p>${ARTICLE_TEXT}来自 ${fetchUrl || url}</p></article></body></html>`, { headers: { 'content-type': 'text/html' } })
    Object.defineProperty(response, 'url', { value: fetchUrl || url })
    return response
  }
  world.sync = (url) => syncArchiveSourceToLibrary({
    url, title: 'A', tabId: 7, existingBookmarkId: 'bm-a', originPermission: { originPattern: `${new URL(url).origin}/*`, granted: true }
  }, {
    getTree: async () => [{ id: '0', title: '', children: [{ id: '1', parentId: '0', title: 'Bookmarks bar', children }] }],
    getBookmark: async (id) => children.find((item) => item.id === id) || null,
    loadSnapshots: async () => ({ version: 1, updatedAt: 0, records: {} })
  })
  return world
}

/** Checks what was really stored first, so neither an exception nor a request count can pass for a refused write. */
async function assertRefused(world, sourceUrl, error, fetches) {
  const result = await world.sync(sourceUrl)
  const snapshots = Object.values(world.stored).flatMap((value) => Object.values(value?.records || {}))
    .map(({ bookmarkId, url, fullText }) => ({ bookmarkId, url, fullText }))
  assert.deepEqual(snapshots, [], 'a refused page must not be stored as a snapshot')
  assert.deepEqual([world.stored, world.writes], [{}, 0], 'a refused page must not touch storage')
  assert.equal(result.ok, false)
  assert.match(result.error, error)
  assert.equal(world.fetches, fetches, 'only an unreadable tab may lead to a fetch, never a refusal')
}

const OTHER_TEXT = /^Snapshot text belongs to another page$/
const OTHER_BOOKMARK = /^Bookmark bm-a no longer belongs to the source page$/
const PAGE_A = 'https://example.test/a'
const PAGE_B = 'https://example.test/b'
const ROUTE_A = 'https://example.test/app#/a'
const ROUTE_B = 'https://example.test/app#/b'
const BOOKMARK_CHANGES = {
  'edited to another page': (url) => (world) => { world.node.url = url },
  deleted: () => (world) => { world.children.length = 0 }
}

const READS = [
  ['live routed text', ROUTE_A, ROUTE_B, ROUTE_A, 0],
  ['live text', PAGE_A, PAGE_B, PAGE_A, 0],
  ['fetched text', PAGE_A, PAGE_B, '', 1]
]

for (const [label, makeChange] of Object.entries(BOOKMARK_CHANGES)) {
  for (const [read, bookmarkUrl, otherUrl, liveUrl, fetches] of READS) {
    test(`library: a bookmark ${label} while ${read} is read receives no snapshot`, async () => {
      const world = installLibrary({ bookmarkUrl, liveUrl, change: makeChange(otherUrl) })
      await assertRefused(world, bookmarkUrl, OTHER_BOOKMARK, fetches)
    })
  }
}

test('library: fetched text that was redirected to another path is refused', async () => {
  await assertRefused(installLibrary({ bookmarkUrl: PAGE_A, fetchUrl: PAGE_B }), PAGE_A, OTHER_TEXT, 1)
})

for (const [label, from, to] of MOVED) {
  test(`library: live text after ${label} is never written`, async () => {
    await assertRefused(installLibrary({ bookmarkUrl: from, liveUrl: to }), from, OTHER_TEXT, 0)
  })

  test(`library: fetched text after ${label} is never written`, async () => {
    await assertRefused(installLibrary({ bookmarkUrl: from, fetchUrl: to }), from, OTHER_TEXT, 1)
  })
}

// The bookmark may be written differently, but the request and the text must both be the allowed page itself.
const CORRESPONDING = [
  ['the same address', PAGE_A, PAGE_A],
  ['an http bookmark', PAGE_A, 'http://example.test/a'],
  ['a trailing slash bookmark', PAGE_A, `${PAGE_A}/`],
  ['an anchored bookmark', PAGE_A, `${PAGE_A}#first`],
  ['a bookmark without tracking', `${PAGE_A}?utm_source=x`, PAGE_A],
  ['a bookmark with tracking', PAGE_A, `${PAGE_A}?utm_source=x`],
  ['a redirector that stays put', MOVED.at(-1)[1], MOVED.at(-1)[1]]
]
for (const [label, sourceUrl, bookmarkUrl] of CORRESPONDING) {
  test(`library: ${label} receives the allowed page's text on both paths`, async () => {
    for (const liveUrl of [sourceUrl, '']) {
      const world = installLibrary({ bookmarkUrl, liveUrl })
      const result = await world.sync(sourceUrl)
      assert.equal(result.ok, true, result.error)
      assert.deepEqual([result.snapshotRecord.bookmarkId, result.snapshotRecord.url], ['bm-a', bookmarkUrl])
      assert.match(JSON.stringify(world.stored), /属于当前网页的内容/)
      assert.equal(world.fetches, liveUrl ? 0 : 1)
      for (const requested of world.requested) {
        assert.equal(new URL(requested).origin + new URL(requested).pathname, new URL(sourceUrl).origin + new URL(sourceUrl).pathname)
      }
    }
  })
}

test('library: a corresponding bookmark never makes its own address an allowed source', async () => {
  for (const bookmarkUrl of ['http://example.test/a', `${PAGE_A}/`]) {
    for (const path of ['liveUrl', 'fetchUrl']) {
      const world = installLibrary({ bookmarkUrl, [path]: bookmarkUrl })
      await assertRefused(world, PAGE_A, OTHER_TEXT, path === 'liveUrl' ? 0 : 1)
    }
  }
})

test('library: the exact bookmark receives its own text on both paths, including a cleaned tracking URL', async () => {
  for (const liveUrl of [`${PAGE_A}?utm_source=x`, '']) {
    const world = installLibrary({ bookmarkUrl: PAGE_A, liveUrl })
    const result = await world.sync(`${PAGE_A}?utm_source=x`)
    assert.equal(result.ok, true, result.error)
    assert.equal(result.snapshotRecord.url, PAGE_A)
    assert.equal(result.snapshotRecord.bookmarkId, 'bm-a')
    assert.match(JSON.stringify(world.stored), /属于当前网页的内容/)
    assert.equal(world.fetches, liveUrl ? 0 : 1)
  }
})

test('download: failing cleanup is contained, the failure settles once and the page is released', async (t) => {
  const revoke = URL.revokeObjectURL
  t.after(() => { URL.revokeObjectURL = revoke })
  for (const brokenRevoke of [false, true]) {
    let revoked = 0
    URL.revokeObjectURL = () => { revoked += 1; if (brokenRevoke) throw new Error('revoke rejected') }
    const downloads = {
      onChanged: { addListener() {}, removeListener() { throw new Error('cleanup rejected') } },
      download() { throw new Error('Raw English failure') }
    }
    globalThis.chrome = { runtime: {}, downloads }
    const states = []
    assert.equal(await startArchiveDownload('a.md', new Blob(['x']), (state) => states.push(state)), false)
    assert.deepEqual(states.map((state) => [state.status, state.reason]), [['failed', T09A_COPY.T09A_DOWNLOAD_FAILED_DEFAULT_REASON]])
    assert.equal(revoked, 1)
    for (const format of ['html', 'mhtml']) {
      const controller = await openProductionController(PAGE_A, {})
      globalThis.chrome.downloads = downloads
      controller.selectFormat(format)
      await controller.save()
      assert.equal(controller.getState().download.status, 'failed')
      assert.equal(controller.getState().saving, false)
    }
  }
})

test('download: failing cleanup does not hide a real completion', async (t) => {
  const revoke = URL.revokeObjectURL
  t.after(() => { URL.revokeObjectURL = revoke })
  URL.revokeObjectURL = () => { throw new Error('revoke rejected') }
  let changed
  globalThis.chrome = {
    runtime: {},
    downloads: {
      onChanged: { addListener: (listener) => { changed = listener }, removeListener() { throw new Error('cleanup rejected') } },
      download: (_request, callback) => callback(5),
      search: (_query, callback) => callback([])
    }
  }
  const states = []
  assert.equal(await startArchiveDownload('a.md', new Blob(['x']), (state) => states.push(state.status)), true)
  changed({ id: 5, state: { current: 'complete' } })
  assert.deepEqual(states, ['started', 'completed'])
})
