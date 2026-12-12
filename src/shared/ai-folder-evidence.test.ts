import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { type TestContext } from 'node:test'
import { load as loadHtml } from 'cheerio'
import type { AiFolderMember } from './ai-folder-evidence.js'
import type { ContentSnapshotRecord } from './content-snapshots.js'

if (import.meta.url.endsWith('.ts')) {
  const source = new URL('../', import.meta.url).href
  registerHooks({ resolve(specifier, context, next) {
    return next(context.parentURL?.startsWith(source) && specifier.startsWith('.') && specifier.endsWith('.js')
      ? specifier.slice(0, -3) + '.ts' : specifier, context)
  } })
}

const { loadAiFolderEvidence, assertAiFolderUploadAllowed } = await import('./ai-folder-evidence.js')
const { STORAGE_KEYS: keys } = await import('./constants.js')
const { buildContentSnapshotRecord, setContentFullTextOperationsForTest } = await import('./content-snapshots.js')
const { normalizeBookmarkTagRecord } = await import('./bookmark-tags.js')
const NativeRequest = globalThis.Request

function member(id: string, url = 'https://pages.example.org/read/' + id, title = 'Bookmark ' + id): AiFolderMember {
  return { id, parentId: 'folder-' + id, url, title }
}

function replaceGlobal(context: TestContext, name: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  context.after(() => previous ? Object.defineProperty(globalThis, name, previous) : Reflect.deleteProperty(globalThis, name))
}

function event<T extends unknown[]>() {
  const listeners = new Set<(...args: T) => void>()
  return {
    addListener: (listener: (...args: T) => void) => listeners.add(listener),
    removeListener: (listener: (...args: T) => void) => listeners.delete(listener),
    emit: (...args: T) => listeners.forEach(listener => listener(...args))
  }
}

const popupDocument = { createElement() {
  return { content: {}, set innerHTML(raw: string) {
    const dom = loadHtml(raw)
    const wrap = (nodes: ReturnType<typeof dom>) => ({
      get textContent() { return nodes.text() },
      getAttribute: (name: string) => nodes.attr(name),
      remove: () => nodes.remove(),
      querySelector(selector: string) {
        const match = nodes.find(selector).first()
        return match.length ? wrap(match) : null
      },
      querySelectorAll: (selector: string) => nodes.find(selector).toArray().map(node => wrap(dom(node)))
    })
    this.content = wrap(dom.root())
  } }
} }

function fixture(context: TestContext, popup = false) {
  const local: Record<string, any> = {}
  const gets: string[][] = []
  const writes: string[][] = []
  const checks: string[] = []
  const asked: unknown[] = []
  const requests: Request[] = []
  const changed = event<[Record<string, unknown>, string]>()
  const added = event<[]>()
  const removed = event<[]>()
  const ports = {
    get: (fields: string[]): unknown => Object.fromEntries(fields.filter(key => Object.hasOwn(local, key)).map(key => [key, structuredClone(local[key])])),
    permit: async (_origin: string) => true,
    fetch: async (_request: Request) => new Response('Useful public article content.', { headers: { 'content-type': 'text/plain' } })
  }
  replaceGlobal(context, 'chrome', { runtime: {}, storage: { onChanged: changed, local: {
    get: async (fields: string[]) => { gets.push(fields); return ports.get(fields) },
    set: async (fields: Record<string, unknown>) => { writes.push(Object.keys(fields)); Object.assign(local, structuredClone(fields)) }
  } }, permissions: { onAdded: added, onRemoved: removed,
    contains: ({ origins }: { origins: string[] }) => { checks.push(...origins); return ports.permit(origins[0]) },
    request: (query: unknown) => { asked.push(query); return false }
  } })
  replaceGlobal(context, 'document', popup ? popupDocument : undefined)
  replaceGlobal(context, 'Request', class extends NativeRequest {
    readonly targetAddressSpace?: string
    constructor(input: RequestInfo | URL, init?: RequestInit & { targetAddressSpace?: string }) {
      super(input, init)
      this.targetAddressSpace = init?.targetAddressSpace
    }
  })
  replaceGlobal(context, 'fetch', (request: Request) => { requests.push(request); return ports.fetch(request) })
  const snapshot = (bookmark: AiFolderMember, changes: Partial<ContentSnapshotRecord>) => {
    const index = local[keys.contentSnapshotIndex] ??= { version: 1, updatedAt: 1, records: {} }
    const base = buildContentSnapshotRecord({ bookmark, now: 10, context: { source: 'html', extractionStatus: 'ok' } }).record
    return index.records[bookmark.id] = { ...base, ...changes }
  }
  const tag = (bookmark: AiFolderMember, changes: Record<string, unknown>) => {
    const index = local[keys.bookmarkTagIndex] ??= { version: 1, updatedAt: 1, records: {} }
    index.records[bookmark.id] = normalizeBookmarkTagRecord({ ...bookmark, bookmarkId: bookmark.id, ...changes })
  }
  return { local, gets, writes, checks, asked, requests, changed, added, removed, ports, snapshot, tag }
}

test('the indexer leaves a queued snapshot to its owner and still reads unrelated pages', async context => {
  const env = fixture(context)
  const captured = member('queued'), changed = member('changed'), other = member('other')
  env.local[keys.autoAnalyzeQueue] = { entries: [
    { bookmarkId: captured.id, url: captured.url }, { bookmarkId: changed.id, url: captured.url }
  ] }
  const options = { readMissing: true, backgroundHtml: () => null }
  const evidence = await loadAiFolderEvidence([captured, changed, other], options)
  assert.equal(evidence[0].excerpt, '')
  assert.deepEqual(env.requests.map(request => request.url).sort(), [changed.url, other.url])
  env.snapshot(captured, { summary: 'The saved summary is ready.' })
  const [warm] = await loadAiFolderEvidence([captured], options)
  assert.equal(warm.excerpt, 'The saved summary is ready.')
  assert.equal(env.requests.length, 2)
})

test('cache-only in a worker: actual bodies win over metadata and stay with their own bookmark', async context => {
  const env = fixture(context)
  env.local[keys.contentSnapshotSettings] = { saveFullText: false }
  const article = { ...member('article'), notes: 'SECRET SOURCE NOTE' }
  const idb = member('idb', article.url)
  const tagged = member('tagged')
  const empty = member('empty')
  const body = 'IP diagnostics and DNS leaks. https://example.org/secret?share=private '
  env.snapshot(article, { summary: '欢迎使用', fullTextStorage: 'local', hasFullText: true, fullText: body.repeat(15) + 'PRIVATE TAIL' })
  env.snapshot(idb, { summary: 'A general overview.', hasFullText: true, fullTextStorage: 'idb', fullTextRef: 'body-idb' })
  const reads: string[] = []
  context.after(setContentFullTextOperationsForTest({ get: async ref => { reads.push(ref); return 'Botany and plant taxonomy.' } }))
  env.tag(article, { topics: ['Networking'], tags: ['DNS'], manualTags: ['Reference'], notes: 'SECRET TAG NOTE' })
  env.tag(tagged, { summary: 'A strong saved summary of documentary film.', topics: ['Film'] })
  const progress: number[][] = []
  const missing: string[][] = []
  const result = await loadAiFolderEvidence([article, idb, tagged, empty], {
    onProgress: (...value) => progress.push(value), onMissingOrigins: origins => missing.push(origins)
  })
  assert.deepEqual(result.map(row => [row.id, row.parentId]), [article, idb, tagged, empty].map(row => [row.id, row.parentId]))
  assert.match(result[0].excerpt, /IP diagnostics/)
  assert.ok(result[0].excerpt.length <= 320)
  assert.doesNotMatch(result[0].excerpt, /https:|example\.org|secret|PRIVATE TAIL|SECRET/)
  assert.deepEqual(new Set(result[0].topics), new Set(['Networking', 'DNS', 'Reference']))
  assert.deepEqual(Object.keys(result[0]).sort(), ['id', 'parentId', 'url', 'title', 'excerpt', 'topics'].sort())
  assert.match(result[1].excerpt, /plant taxonomy/)
  assert.doesNotMatch(result[1].excerpt, /DNS/)
  assert.equal(result[2].excerpt, 'A strong saved summary of documentary film.')
  assert.deepEqual(result[3], { ...empty, excerpt: '', topics: [] })
  assert.deepEqual(reads, ['body-idb'])
  assert.deepEqual(progress, [[0, 4], [1, 4], [2, 4], [3, 4], [4, 4]])
  assert.deepEqual([env.checks, env.requests, missing], [[], [], []])
})

test('a cold body survives a warm run without full-text storage; a title-only page never becomes a body', async context => {
  const env = fixture(context, true)
  env.local[keys.contentSnapshotSettings] = { saveFullText: false }
  const article = member('net', undefined, 'IP tools')
  const titleOnly = member('empty', undefined, 'Title only')
  const cached = member('warm')
  env.snapshot(cached, { summary: 'Existing watercolor techniques.' })
  env.snapshot(titleOnly, { summary: titleOnly.title })
  const html = '<head><title>Welcome</title><meta name="description" content="欢迎使用"></head><body><nav>MENU SECRET</nav><main><p>检查公网 IP、运营商与 DNS 泄漏。</p><p>Read https://other.example/path?x=private</p></main><script>SCRIPT SECRET</script><img src="https://other.example/pixel"></body>'
  env.ports.fetch = async request => new Response(request.url === article.url ? html : '<title>Title only</title><h1>Title only</h1>', { headers: { 'content-type': 'text/html' } })
  const cold = await loadAiFolderEvidence([cached, article, titleOnly], { readMissing: true })
  assert.equal(cold[0].excerpt, 'Existing watercolor techniques.')
  assert.match(cold[1].excerpt, /公网 IP、运营商与 DNS 泄漏/)
  assert.doesNotMatch(cold[1].excerpt, /欢迎使用|SECRET|https?:|other\.example|private/)
  assert.equal(cold[2].excerpt, '')
  assert.deepEqual(env.requests.map(request => request.url).sort(), [article.url, titleOnly.url].sort())
  for (const request of env.requests) {
    assert.deepEqual([request.method, request.credentials, request.redirect, request.referrerPolicy, request.body], ['GET', 'omit', 'error', 'no-referrer', null])
    assert.equal(request.headers.has('authorization'), false)
  }
  const saved = env.local[keys.contentSnapshotIndex].records[article.id]
  assert.deepEqual([saved.hasFullText, saved.fullText, saved.fullTextRef], [false, undefined, undefined])
  assert.equal(saved.summary, cold[1].excerpt)
  assert.equal(env.local[keys.contentSnapshotIndex].records[titleOnly.id].extractedAt, 10)
  assert.deepEqual((await loadAiFolderEvidence([article], { readMissing: true }))[0], cold[1])
  assert.equal(env.requests.length, 2)
  assert.equal(env.checks.length, 1)
  assert.deepEqual(env.asked, [])
})

test('an absent setting uses install defaults; a denied, corrupt or unreadable policy never authorizes exposure', async context => {
  const env = fixture(context, true)
  await assertAiFolderUploadAllowed()
  const article = member('local')
  env.snapshot(article, { summary: 'Private saved text.' })
  const missing: string[][] = []
  const tryRead = () => loadAiFolderEvidence([article], { readMissing: true, onMissingOrigins: origins => missing.push(origins) })
  for (const raw of [{ localOnlyNoAiUpload: true }, { localOnlyNoAiUpload: 'false' }, null, [], 'corrupt']) {
    env.local[keys.contentSnapshotSettings] = raw
    await assert.rejects(assertAiFolderUploadAllowed, /仅本地|隐私设置/)
    await assert.rejects(tryRead, /仅本地|隐私设置/)
  }
  env.ports.get = () => undefined
  await assert.rejects(tryRead, /隐私设置/)
  env.ports.get = () => { throw new Error('unavailable') }
  await assert.rejects(assertAiFolderUploadAllowed, /隐私设置/)
  await assert.rejects(tryRead, /隐私设置/)
  assert.ok(env.gets.every(fields => fields.length === 1 && fields[0] === keys.contentSnapshotSettings))
  assert.deepEqual([env.checks, env.requests, env.asked, missing], [[], [], [], []])
})

test('only confirmed denials for cold public pages are reported as unique scoped permission patterns', async context => {
  const env = fixture(context, true)
  const first = member('first', 'https://denied.example/articles/first')
  const second = member('second', 'https://denied.example/articles/second')
  const error = member('unknown', 'https://error.example/article')
  const cached = member('cached', 'https://warm.example/article')
  const excluded = member('excluded', 'https://excluded.example/article')
  const privateSnapshot = member('private-snapshot')
  env.snapshot(cached, { summary: 'Historical maps of the coast.' })
  env.snapshot(privateSnapshot, { finalUrl: 'https://ordinary.example/account', summary: 'SECRET' })
  env.tag(privateSnapshot, { summary: 'SECRET', manualTags: ['SECRET'] })
  const blocked = ['chrome://settings', 'http://intranet/private', 'http://10.0.0.4', 'https://corp.internal/team',
    'https://accounts.example.org/', 'https://example.org/#/account', 'https://example.org/login.php',
    'https://docs.google.com/document/1', 'https://example.org/post?token=secret', 'https://user:pass@example.org/post']
  const members = [first, second, error, cached, excluded, privateSnapshot, ...blocked.map((url, index) => member('s' + index, url))]
  env.ports.permit = async origin => { if (origin.includes('error.')) throw new Error('permission API unavailable'); return false }
  const missing: string[][] = []
  const progress: number[][] = []
  const result = await loadAiFolderEvidence(members, { readMissing: true, excludeUrl: excluded.url,
    onMissingOrigins: origins => missing.push(origins), onProgress: (...value) => progress.push(value) })
  assert.deepEqual(result.map(row => row.id), [first.id, second.id, error.id, cached.id])
  assert.deepEqual(result.slice(0, 3).map(row => row.excerpt), ['', '', ''])
  assert.deepEqual(env.checks.sort(), ['https://denied.example/*', 'https://error.example/*'])
  assert.deepEqual(missing, [['https://denied.example/*']])
  assert.deepEqual(progress, Array.from({ length: members.length + 1 }, (_, index) => [index, members.length]))
  assert.deepEqual([env.asked, env.requests], [[], []])
  await loadAiFolderEvidence([first], { onMissingOrigins: origins => missing.push(origins) })
  assert.equal(missing.length, 1)
})

test('a changed query or fragment, or the wrong cache ID, never lends a page its previous content', async context => {
  const env = fixture(context, true)
  const article = member('edited', 'https://pages.example.org/item?id=2#new')
  const wrongId = member('wrong-id')
  env.snapshot(article, { url: article.url.replace('#new', '#old'), summary: 'SECRET old article', hasFullText: true, fullTextStorage: 'idb', fullTextRef: 'old-body' })
  env.tag(article, { url: article.url.replace('id=2', 'id=1'), summary: 'SECRET tag summary', topics: ['SECRET'] })
  env.snapshot(wrongId, { bookmarkId: 'another-id', summary: 'SECRET other record' })
  const reads: string[] = []
  context.after(setContentFullTextOperationsForTest({ get: async ref => { reads.push(ref); return 'SECRET previous body' }, deleteMany: async () => {} }))
  const warm = await loadAiFolderEvidence([article, wrongId])
  assert.deepEqual(warm.map(row => [row.excerpt, row.topics]), [['', []], ['', []]])
  env.ports.fetch = async request => new Response(request.url.includes('?id=2') ? 'Current astronomy guide.' : 'Independent algebra guide.')
  const fresh = await loadAiFolderEvidence([article, wrongId], { readMissing: true })
  assert.deepEqual(fresh.map(row => row.excerpt), ['Current astronomy guide.', 'Independent algebra guide.'])
  assert.deepEqual(reads, [])
  assert.equal(env.local[keys.contentSnapshotIndex].records[article.id].url, article.url)
  assert.doesNotMatch(JSON.stringify(fresh), /SECRET/)
})

test('failures and concurrent richer snapshots are never replaced; unreadable IDB does not stop neighbors', async context => {
  const env = fixture(context, true)
  const idb = member('unreadable')
  const raced = member('raced')
  const denied = member('403')
  const redirect = member('redirect')
  const login = member('gate')
  const canonical = member('canonical')
  const pdf = member('pdf')
  const old = env.snapshot(idb, { summary: '', hasFullText: true, fullTextStorage: 'idb', fullTextRef: 'keep-ref' })
  context.after(setContentFullTextOperationsForTest({ get: async () => { throw new Error('IDB read error') } }))
  env.ports.fetch = async request => {
    if (request.url === raced.url) {
      env.snapshot(raced, { snapshotId: 'concurrent-capture', summary: 'Detailed newer capture.', fullTextStorage: 'local', hasFullText: true, fullText: 'Richer complete body.' })
      return new Response('Anonymous public version.')
    }
    if (request.url === denied.url) return new Response('SECRET', { status: 403 })
    if (request.url === redirect.url) throw new TypeError('redirect blocked')
    if (request.url === login.url) return new Response('<input type="password"><p>SECRET form</p>', { headers: { 'content-type': 'text/html' } })
    if (request.url === canonical.url) return new Response('<link rel="canonical" href="/login"><p>SECRET</p>', { headers: { 'content-type': 'text/html' } })
    if (request.url === pdf.url) return new Response('SECRET unsupported content', { headers: { 'content-type': 'application/pdf' } })
    return new Response('Recovered public page text.')
  }
  const result = await loadAiFolderEvidence([idb, raced, denied, redirect, login, canonical, pdf], { readMissing: true })
  assert.deepEqual(result.map(row => [row.id, row.excerpt]), [[idb.id, 'Recovered public page text.'], [raced.id, 'Anonymous public version.'], [denied.id, ''], [redirect.id, ''], [pdf.id, '']])
  assert.deepEqual(env.local[keys.contentSnapshotIndex].records[idb.id], old)
  assert.equal(env.local[keys.contentSnapshotIndex].records[raced.id].snapshotId, 'concurrent-capture')
  assert.deepEqual(Object.keys(env.local[keys.contentSnapshotIndex].records).sort(), [raced.id, idb.id].sort())
})

test('enforces header and stream byte limits and finishes a stalled response on its deadline', async context => {
  const env = fixture(context, true)
  const huge = member('declared')
  const chunks = member('streamed')
  const stalled = member('hanging')
  const oversized = new Uint8Array(300 * 1024).fill(65)
  let reads = 0
  let cancelled = 0
  let started!: () => void
  const pending = new Promise<void>(resolve => { started = resolve })
  env.ports.fetch = async request => {
    if (request.url === huge.url) return new Response('Never use this body', { headers: { 'content-length': String(1024 * 1024), 'content-type': 'text/plain' } })
    const stream = new ReadableStream<Uint8Array>({ pull(controller) {
      if (request.url === stalled.url) { started(); return }
      reads++
      controller.enqueue(oversized)
    }, cancel() { cancelled++ } })
    return new Response(stream, { headers: { 'content-type': 'text/plain' } })
  }
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const scan = loadAiFolderEvidence([huge, chunks, stalled], { readMissing: true })
  await pending
  await new Promise<void>(resolve => setImmediate(resolve))
  context.mock.timers.tick(6100)
  assert.deepEqual((await scan).map(row => row.excerpt), ['', '', ''])
  assert.ok(reads <= 3)
  assert.equal(cancelled, 2)
  assert.deepEqual(env.writes, [])
})

test('aborting a scan cancels its stream, does not publish permission hints, and starts no queued work', async context => {
  const env = fixture(context, true)
  const members = Array.from({ length: 60 }, (_, index) => member('cancel-' + index))
  const controller = new AbortController()
  const missing: string[][] = []
  let cancelled = 0
  let started!: () => void
  const active = new Promise<void>(resolve => { started = resolve })
  env.ports.fetch = async () => new Response(new ReadableStream({ pull() { started() }, cancel() { cancelled++ } }), { headers: { 'content-type': 'text/plain' } })
  const options = { readMissing: true, signal: controller.signal, onMissingOrigins: (origins: string[]) => missing.push(origins) }
  const scan = loadAiFolderEvidence(members, options)
  await active
  controller.abort()
  await assert.rejects(scan, { name: 'AbortError' })
  await assert.rejects(() => loadAiFolderEvidence(members, options), { name: 'AbortError' })
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.ok(env.requests.length > 0 && env.requests.length <= 4)
  assert.ok(env.requests.every(request => request.signal.aborted))
  assert.ok(cancelled > 0)
  assert.deepEqual([env.writes, missing], [[], []])
})

test('checks every member with bounded parallelism, saves before the scan ends, and reuses the whole cache', async context => {
  const env = fixture(context, true)
  const members = Array.from({ length: 55 }, (_, index) => member('page-' + index))
  let active = 0
  let peak = 0
  let savedBeforeLast = false
  env.ports.fetch = async request => {
    peak = Math.max(peak, ++active)
    await new Promise<void>(resolve => setImmediate(resolve))
    active--
    if (request.url === members.at(-1)!.url) savedBeforeLast = Boolean(env.local[keys.contentSnapshotIndex]?.records[members[0].id])
    return new Response('Public article about ' + new URL(request.url).pathname.split('/').at(-1))
  }
  const result = await loadAiFolderEvidence(members, { readMissing: true })
  assert.deepEqual(result.map(row => [row.id, row.parentId, row.excerpt]), members.map(row => [row.id, row.parentId, 'Public article about ' + row.id]))
  assert.ok(peak > 1 && peak <= 4)
  assert.equal(env.checks.length, 1)
  assert.equal(savedBeforeLast, true)
  assert.ok(env.gets.filter(fields => fields.includes(keys.contentSnapshotIndex)).length <= 4)
  assert.equal(env.gets.filter(fields => fields.includes(keys.bookmarkTagIndex)).length, 1)
  assert.equal(env.writes.length, 3)
  assert.deepEqual(await loadAiFolderEvidence(members, { readMissing: true }), result)
  assert.equal(env.requests.length, members.length)
  assert.equal(env.writes.length, 3)
})

test('large successful bodies use existing IDB storage; only a short body excerpt leaves the reader', async context => {
  const env = fixture(context, true)
  const article = member('large')
  const text = 'Network measurements and IP diagnostics. '.repeat(640) + 'never expose this tail'
  const bodies = new Map<string, { bookmarkId: string; text: string }>()
  const reads: string[] = []
  context.after(setContentFullTextOperationsForTest({
    putMany: async rows => { for (const row of rows) bodies.set(row.snapshotId, row) },
    get: async ref => { reads.push(ref); return bodies.get(ref)?.text || '' }
  }))
  env.ports.fetch = async () => new Response(text)
  const [cold] = await loadAiFolderEvidence([article], { readMissing: true })
  const saved = env.local[keys.contentSnapshotIndex].records[article.id]
  assert.equal(saved.fullTextStorage, 'idb')
  assert.equal(bodies.get(saved.fullTextRef)?.text, text)
  assert.equal(bodies.get(saved.fullTextRef)?.bookmarkId, article.id)
  saved.summary = '欢迎使用'
  const [warm] = await loadAiFolderEvidence([article], { readMissing: true })
  assert.equal(warm.excerpt, cold.excerpt)
  assert.ok(warm.excerpt.length <= 320)
  assert.match(warm.excerpt, /IP diagnostics/)
  assert.doesNotMatch(JSON.stringify(warm), /never expose this tail/)
  assert.deepEqual(reads, [saved.fullTextRef])
  assert.equal(env.requests.length, 1)
})

test('disabling persistence still allows an explicit transient read, never a worker fetch or a write', async context => {
  const env = fixture(context, true)
  const article = member('transient')
  env.local[keys.contentSnapshotSettings] = { enabled: false }
  assert.equal((await loadAiFolderEvidence([article]))[0].excerpt, '')
  assert.deepEqual(env.requests, [])
  assert.match((await loadAiFolderEvidence([article], { readMissing: true }))[0].excerpt, /public article/)
  replaceGlobal(context, 'document', undefined)
  const missing: string[][] = []
  assert.equal((await loadAiFolderEvidence([article], { readMissing: true, onMissingOrigins: origins => missing.push(origins) }))[0].excerpt, '')
  assert.equal(env.requests.length, 1)
  assert.equal(env.checks.length, 1)
  assert.deepEqual([env.writes, missing], [[], []])
})

test('unverified hostnames fail closed on platforms without address-space enforcement', async context => {
  const env = fixture(context, true)
  replaceGlobal(context, 'Request', NativeRequest)
  const hostname = member('hostname')
  const literal = member('literal', 'https://8.8.8.8/article')
  const privateIp = member('private', 'http://127.0.0.1/index')
  const missing: string[][] = []
  const result = await loadAiFolderEvidence([hostname, literal, privateIp], { readMissing: true, onMissingOrigins: origins => missing.push(origins) })
  assert.deepEqual(result.map(row => [row.id, row.excerpt]), [[hostname.id, ''], [literal.id, 'Useful public article content.']])
  assert.deepEqual(env.requests.map(request => request.url), [literal.url])
  assert.deepEqual(env.checks, ['https://8.8.8.8/*'])
  assert.deepEqual(missing, [])
})

test('a privacy change stops active requests; a late policy read also catches missed change notifications', async context => {
  const env = fixture(context, true)
  const article = member('policy-change')
  const missing: string[][] = []
  const options = { readMissing: true, onMissingOrigins: (origins: string[]) => missing.push(origins) }
  let started!: () => void
  const reading = new Promise<void>(resolve => { started = resolve })
  env.ports.fetch = async () => new Response(new ReadableStream({ pull() { started() } }), { headers: { 'content-type': 'text/plain' } })
  const scan = loadAiFolderEvidence([article], options)
  await reading
  env.local[keys.contentSnapshotSettings] = { localOnlyNoAiUpload: true }
  env.changed.emit({ [keys.contentSnapshotSettings]: { newValue: env.local[keys.contentSnapshotSettings] } }, 'local')
  await assert.rejects(scan, /隐私设置/)
  assert.equal(env.requests[0].signal.aborted, true)
  env.local[keys.contentSnapshotSettings] = { localOnlyNoAiUpload: false }
  env.ports.permit = async () => false
  await assert.rejects(() => loadAiFolderEvidence([article], { ...options, onProgress: checked => {
    if (checked) env.local[keys.contentSnapshotSettings] = { localOnlyNoAiUpload: true }
  } }), /仅本地/)
  assert.deepEqual([env.writes, missing], [[], []])
})

test('origin grants changing during the scan invalidate cached checks and stale permission hints', async context => {
  const env = fixture(context, true)
  const members = Array.from({ length: 30 }, (_, index) => member('permission-' + index))
  let granted = false
  env.ports.permit = async () => granted
  const missing: string[][] = []
  const evidence = await loadAiFolderEvidence(members, { readMissing: true, onMissingOrigins: origins => missing.push(origins),
    onProgress: checked => { if (checked === 12) { granted = true; env.added.emit() } } })
  assert.equal(evidence[0].excerpt, '')
  assert.match(evidence.at(-1)!.excerpt, /public article/)
  assert.deepEqual(missing, [])
  assert.equal(env.checks.length, 2)
})

test('a verified title-only legacy body is filled once; a body referenced by a different bookmark is never read', async context => {
  const env = fixture(context, true)
  const titleOnly = member('legacy')
  const aliased = member('alias')
  const privateOwner = member('private-owner', 'https://example.org/account')
  env.snapshot(titleOnly, { extractionStatus: 'fallback', fullTextStorage: 'local', hasFullText: true, fullText: titleOnly.title })
  env.snapshot(privateOwner, { snapshotId: 'private-body', fullTextRef: 'private-body', hasFullText: true, fullTextStorage: 'idb' })
  env.snapshot(aliased, { fullTextRef: 'private-body', hasFullText: true, fullTextStorage: 'idb' })
  const reads: string[] = []
  context.after(setContentFullTextOperationsForTest({ get: async ref => { reads.push(ref); return 'SECRET other page body' } }))
  assert.deepEqual((await loadAiFolderEvidence([titleOnly, aliased, privateOwner])).map(row => row.excerpt), ['', ''])
  assert.deepEqual(reads, [])
  const first = await loadAiFolderEvidence([titleOnly], { readMissing: true })
  assert.equal(first[0].excerpt, 'Useful public article content.')
  assert.deepEqual(await loadAiFolderEvidence([titleOnly], { readMissing: true }), first)
  assert.equal(env.requests.length, 1)
  assert.equal(env.local[keys.contentSnapshotIndex].records[titleOnly.id].fullText, 'Useful public article content.')
})
