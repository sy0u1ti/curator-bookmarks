import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import 'fake-indexeddb/auto'
import { installFolderIndexer } from '../service-worker/folder-indexer.js'
import { STORAGE_KEYS } from './constants.js'
import type { AiFolderEvidence } from './ai-folder-evidence.js'
import { changeFolderMembers, clearFolderIndex, commitFolderJobs, FOLDER_INDEX_DB, FOLDER_INDEX_STATUS_CHANNEL, pendingFolderJobs, publishFolderProfiles, readFolderIndexSettingsStatus, readFolderIndexStatus, setFolderIndexPolicy, type GlobalFolderIndexStatus } from './ai-folder-index-store.js'
import { folderIndexStatusNote, observeFolderIndexStatus, type FolderIndexRecovery } from '../ui/ai/folder-index-status-state.js'

const active = { mode: 'active', autoCapture: true } as const
const member = (id: string, excerpt = ''): AiFolderEvidence => ({ id, title: 'Bookmark ' + id, parentId: 'folder', url: 'https://reading.example/' + id, topics: [], excerpt })

async function writeFixture(stores: string[], seed: (tx: IDBTransaction) => void) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(FOLDER_INDEX_DB, 1)
    open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error)
  })
  try {
    const tx = db.transaction(stores, 'readwrite')
    seed(tx)
    await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error) })
  } finally { db.close() }
}

function replaceGlobal(t: TestContext, key: 'document' | 'chrome', value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { configurable: true, value })
  t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key) })
}

function settingsView(waitForRecovery = false) {
  type View = { status: GlobalFolderIndexStatus; recovery: FolderIndexRecovery | null }
  let latest: View, deliver: (value: View) => void
  const next = (requireSites = false) => new Promise<View>(resolve => { deliver = value => { if (!requireSites || value.recovery) resolve(value) } })
  const initial = next(waitForRecovery), stop = observeFolderIndexStatus((status, recovery) => { latest = { status, recovery }; deliver(latest) }, true)
  return { initial, next, stop, get latest() { return latest } }
}

const deniedMember = (id: string, origin = 'https://reading.example', parentId = 'folder') =>
  ({ ...member(id), parentId, url: origin + '/article/' + id, missingOrigin: origin + '/*' })

async function prepareDenied(...rows: AiFolderEvidence[]) {
  await clearFolderIndex(); await setFolderIndexPolicy(active)
  await changeFolderMembers({ replaceMembers: rows })
  await commitFolderJobs(await pendingFolderJobs(rows.length), rows); await publishFolderProfiles(rows.length)
}

function permissionFixture(t: TestContext) {
  replaceGlobal(t, 'document', Object.assign(new EventTarget(), { hidden: false }))
  const key = STORAGE_KEYS.contentSnapshotSettings, granted = new Set<string>()
  const settings = { enabled: true, autoCaptureOnBookmarkCreate: true, localOnlyNoAiUpload: false }
  const extension = { inIncognitoContext: false }
  let notify: (changes: Record<string, unknown>, area: string) => void
  const contains = t.mock.fn(async ({ origins }: { origins: string[] }) => granted.has(origins[0]))
  const request = t.mock.fn(async (_scope: { origins: string[] }) => false)
  replaceGlobal(t, 'chrome', { extension, permissions: { contains, request }, storage: {
    local: { get: async (keys: string[]) => { assert.deepEqual(keys, [key]); return { [key]: settings } } },
    onChanged: { addListener(listener: typeof notify) { notify = listener }, removeListener() {} }
  } })
  return { granted, settings, extension, contains, request, changed: () => notify({ [key]: {} }, 'local') }
}

test('global coverage counts eligible members, completed attempts and real text independently of published folders', async () => {
  await clearFolderIndex()
  await setFolderIndexPolicy(active)
  assert.equal((await readFolderIndexStatus()).counts, null)
  const article = member('article', 'A saved article body.'), denied = { ...member('denied'), missingOrigin: 'https://reading.example/*' }
  const failed = member('failed'), tags = { ...member('tags', '   '), topics: ['books'] }
  await changeFolderMembers({ replaceMembers: [article, denied, failed, tags, { ...member('private'), url: 'http://localhost/private' }] })
  const expect = async (state: string, total: number, processed: number, withContent: number, missingPermission: number) => {
    const status = await readFolderIndexStatus()
    assert.equal(status.state, state)
    assert.deepEqual(status.counts, { total, processed, pending: total - processed, withContent, missingPermission })
  }
  await expect('preparing', 4, 0, 0, 0)
  const first = await pendingFolderJobs(8)
  await commitFolderJobs(first, [article, denied, tags])
  await expect('preparing', 4, 4, 1, 1)
  await publishFolderProfiles(8)
  await expect('ready', 4, 4, 1, 1)
  await changeFolderMembers({ upsert: [{ ...article, parentId: 'moved' }] })
  await expect('preparing', 4, 4, 1, 1)
  await changeFolderMembers({ refreshOrigins: ['https://reading.example'] })
  await expect('preparing', 4, 0, 0, 0)
  const stale = await pendingFolderJobs(8)
  await changeFolderMembers({ upsert: [{ ...article, title: 'Updated title' }], removeIds: [denied.id] })
  await commitFolderJobs(stale, [article, denied])
  await expect('preparing', 3, 2, 0, 0)
  const next = await pendingFolderJobs(8)
  await commitFolderJobs(next, [article]); await commitFolderJobs(next, [article])
  await expect('preparing', 3, 3, 1, 0)
  await changeFolderMembers({ removeFolderIds: ['folder'] }); await publishFolderProfiles(8)
  await expect('empty', 0, 0, 0, 0)
})

test('a v1 index without coverage reports unknown text until the worker counts it, even if already fully prepared', async () => {
  await clearFolderIndex()
  await writeFixture(['members', 'meta'], tx => {
    const meta = tx.objectStore('meta')
    meta.clear(); meta.put(true, 'initialized')
    for (const row of [member('one', 'Legacy summary'), { ...member('two'), missingOrigin: 'https://reading.example/*' }, member('three')]) {
      const data = row.id === 'three' ? { topics: [] } : { excerpt: row.excerpt, topics: row.topics, missingOrigin: row.missingOrigin }
      tx.objectStore('members').put({ ...row, pending: 0, token: row.id, origin: 'https://reading.example', data })
    }
  })
  const legacy = await readFolderIndexStatus()
  assert.deepEqual(legacy.counts, { total: 3, pending: 0, processed: 3, withContent: null, missingPermission: null })
  assert.equal(legacy.state, 'awaiting-sync')
  assert.equal(folderIndexStatusNote(legacy), '')
  assert.deepEqual((await readFolderIndexSettingsStatus(true)).missingOrigins, [])
  await setFolderIndexPolicy(active)
  assert.equal((await readFolderIndexStatus()).state, 'ready')
  assert.deepEqual((await readFolderIndexStatus()).counts, { total: 3, pending: 0, processed: 3, withContent: 1, missingPermission: 1 })
  await changeFolderMembers({ removeIds: ['one', 'two'] }); await setFolderIndexPolicy(active)
  assert.deepEqual((await readFolderIndexStatus()).counts, { total: 1, pending: 0, processed: 1, withContent: 0, missingPermission: 0 })
})

test('privacy, missing setup, auto-capture and denied permissions have distinct explanations without disclosing sites', async () => {
  await clearFolderIndex()
  assert.equal((await readFolderIndexStatus()).state, 'awaiting-sync')
  for (const [mode, state, explanation] of [['local-only', 'paused', '仅本地保存'], ['unconfigured', 'unconfigured', '配置 AI 服务'], ['disabled', 'disabled', '保存网页内容索引']] as const) {
    await setFolderIndexPolicy({ mode, autoCapture: true })
    const status = await readFolderIndexStatus()
    assert.equal(status.state, state); assert.equal(status.counts, null)
    assert.ok(folderIndexStatusNote(status).includes(explanation))
  }
  await setFolderIndexPolicy(active)
  const row = member('denied')
  await changeFolderMembers({ replaceMembers: [row] })
  await commitFolderJobs(await pendingFolderJobs(1), [{ ...row, missingOrigin: 'https://reading.example/*' }])
  await publishFolderProfiles(1)
  const denied = await readFolderIndexStatus()
  assert.equal(denied.state, 'ready'); assert.match(folderIndexStatusNote(denied), /1 条书签缺少站点访问权限/)
  assert.doesNotMatch(JSON.stringify(denied), /reading\.example|Bookmark denied/)
  await setFolderIndexPolicy({ mode: 'retry' })
  const paused = await readFolderIndexStatus()
  assert.equal(paused.state, 'paused'); assert.deepEqual(paused.counts, denied.counts); assert.match(folderIndexStatusNote(paused), /重试/)
  assert.deepEqual((await readFolderIndexSettingsStatus(true)).missingOrigins, [])
  await setFolderIndexPolicy({ mode: 'active', autoCapture: false })
  assert.deepEqual((await readFolderIndexSettingsStatus(true)).missingOrigins, [])
  await changeFolderMembers({ refreshIds: [row.id] })
  await commitFolderJobs(await pendingFolderJobs(1), [row]); await publishFolderProfiles(1)
  const cachedOnly = await readFolderIndexStatus()
  assert.equal(cachedOnly.counts?.withContent, 0); assert.match(folderIndexStatusNote(cachedOnly), /自动补读已关闭/)
  assert.doesNotMatch(folderIndexStatusNote(cachedOnly), /缺少站点访问权限/)
  await setFolderIndexPolicy(active)
  assert.match(folderIndexStatusNote(await readFolderIndexStatus()), /标题和标签不计入/)
  await setFolderIndexPolicy({ mode: 'local-only', autoCapture: true }); await setFolderIndexPolicy(active)
  assert.equal((await readFolderIndexStatus()).counts, null)
})

test('a status read touches no member values, emits nothing and cannot start work', async t => {
  await clearFolderIndex(); await setFolderIndexPolicy(active)
  const row = member('one', 'Summary')
  await changeFolderMembers({ replaceMembers: [row] })
  await commitFolderJobs(await pendingFolderJobs(1), [row]); await publishFolderProfiles(1)
  const posts = t.mock.method(BroadcastChannel.prototype, 'postMessage')
  for (const method of ['get', 'getAll', 'getAllKeys', 'openCursor', 'openKeyCursor'] as const) {
    const storeRead = IDBObjectStore.prototype[method], indexRead = IDBIndex.prototype[method]
    t.mock.method(IDBObjectStore.prototype, method, function (this: IDBObjectStore, ...args: unknown[]) {
      assert.ok(this.name !== 'members' && this.name !== 'folders'); return Reflect.apply(storeRead, this, args)
    })
    t.mock.method(IDBIndex.prototype, method, function (this: IDBIndex, ...args: unknown[]) {
      assert.notEqual(this.objectStore.name, 'members'); return Reflect.apply(indexRead, this, args)
    })
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal((await readFolderIndexStatus()).state, 'ready')
    assert.deepEqual((await readFolderIndexSettingsStatus(true)).missingOrigins, [])
    await setFolderIndexPolicy(active)
  }
  assert.equal(posts.mock.callCount(), 0)
})

test('Settings counts all completed attempts but offers only exact public sites from currently published folders', async t => {
  const first = deniedMember('one', 'https://reading.example', 'first'), duplicate = { ...first, id: 'two', parentId: 'second' }
  const article = deniedMember('three', 'http://other.example', 'building')
  await prepareDenied(first, duplicate, article)
  const pending = { ...member('unfinished', 'Synthetic article text'), parentId: 'building' }
  await changeFolderMembers({ upsert: [pending] })
  await writeFixture(['folders'], tx => tx.objectStore('folders').put({ folderId: 'legacy', missingOrigins: [
    '<all_urls>', '*://reading.example/*', 'https://*.reading.example/*', 'https://reading.example/article/*',
    'http://127.0.0.1/*', 'https://accounts.example/*', 'https://name@reading.example/*', 'file:///*', null
  ] }))
  const storeReads = t.mock.method(IDBObjectStore.prototype, 'getAll'), indexReads = t.mock.method(IDBIndex.prototype, 'getAll')
  const partial = await readFolderIndexSettingsStatus(true)
  assert.equal(partial.status.state, 'preparing')
  assert.deepEqual(partial.status.counts, { total: 4, pending: 1, processed: 3, withContent: 0, missingPermission: 3 })
  assert.deepEqual(partial.missingOrigins, [first.missingOrigin])
  assert.deepEqual((await readFolderIndexSettingsStatus(false)).missingOrigins, [])
  assert.ok(storeReads.mock.calls.every(call => (call.this as IDBObjectStore).name !== 'members'))
  assert.ok(indexReads.mock.calls.every(call => (call.this as IDBIndex).objectStore.name !== 'members'))
  await commitFolderJobs(await pendingFolderJobs(1), [pending]); await publishFolderProfiles(1)
  const ready = await readFolderIndexSettingsStatus(true)
  assert.equal(ready.status.state, 'ready'); assert.deepEqual(ready.missingOrigins.sort(), [article.missingOrigin, first.missingOrigin])
  assert.doesNotMatch(JSON.stringify(ready), /Synthetic article text|Bookmark one|article[/]one/)
})

test('opening Settings never prompts; a click requests the verified sites synchronously and retries only on another click', { timeout: 5000 }, async t => {
  const wanted = deniedMember('wanted'), held = deniedMember('held', 'https://held.example'), unknown = deniedMember('unknown', 'https://unknown.example')
  await prepareDenied(wanted, held, unknown)
  const permissions = permissionFixture(t)
  permissions.granted.add(held.missingOrigin)
  permissions.contains.mock.mockImplementation(async ({ origins }) => {
    if (origins[0] === unknown.missingOrigin) throw new Error('Unconfirmed permission')
    return permissions.granted.has(origins[0])
  })
  const view = settingsView(true)
  try {
    const initial = await view.initial, action = initial.recovery
    assert.equal(action?.siteCount, 1); assert.doesNotMatch(JSON.stringify(initial), /example|wanted|Bookmark/)
    assert.equal(permissions.request.mock.callCount(), 0)
    const denied = action!.request()
    assert.deepEqual(permissions.request.mock.calls.map(call => call.arguments), [[{ origins: [wanted.missingOrigin] }]])
    assert.equal(await denied, 'denied')
    permissions.request.mock.mockImplementationOnce(async () => { throw new Error('Synthetic error with private details') })
    assert.equal(await action!.request(), 'failed')
    permissions.request.mock.mockImplementationOnce(async ({ origins }) => { origins.forEach(origin => permissions.granted.add(origin)); return true })
    const afterGrant = view.next()
    assert.equal(await action!.request(), 'granted'); assert.equal((await afterGrant).recovery, null)
    assert.equal(await action!.request(), 'changed')
    assert.deepEqual(permissions.request.mock.calls.map(call => call.arguments[0].origins), Array(3).fill([wanted.missingOrigin]))
  } finally { view.stop() }
})

test('live privacy and capture settings invalidate the old click before the worker updates its index policy', { timeout: 5000 }, async t => {
  await prepareDenied(deniedMember('one'))
  const permissions = permissionFixture(t), view = settingsView(true)
  try {
    const action = (await view.initial).recovery
    assert.equal(action?.siteCount, 1)
    for (const block of [{ enabled: false }, { autoCaptureOnBookmarkCreate: false }, { localOnlyNoAiUpload: true }, { inIncognitoContext: true }]) {
      Object.assign(permissions.settings, { enabled: true, autoCaptureOnBookmarkCreate: true, localOnlyNoAiUpload: false }, block)
      permissions.extension.inIncognitoContext = 'inIncognitoContext' in block
      const update = view.next(); permissions.changed()
      assert.equal(await action!.request(), 'changed'); assert.equal((await update).recovery, null)
    }
    assert.equal(permissions.contains.mock.callCount(), 1); assert.equal(permissions.request.mock.callCount(), 0)
  } finally { view.stop() }
})

test('waiting for a site permission check never blocks counts or keeps a removed folder eligible', { timeout: 3000 }, async t => {
  const row = deniedMember('one')
  await prepareDenied(row)
  const permissions = permissionFixture(t)
  let finish: (granted: boolean) => void, started: () => void
  const blocked = new Promise<boolean>(resolve => { finish = resolve })
  const checking = new Promise<void>(resolve => { started = resolve })
  permissions.contains.mock.mockImplementation(() => { started(); return blocked })
  const view = settingsView()
  try {
    const first = await view.initial
    assert.equal(first.status.counts?.processed, 1); assert.equal(first.recovery, null)
    await checking
    const removed = view.next()
    await changeFolderMembers({ removeIds: [row.id] })
    assert.equal((await removed).status.counts?.total, 0)
    finish(false); await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal(view.latest.status.state, 'empty'); assert.equal(view.latest.recovery, null)
  } finally { finish(false); view.stop() }
  assert.equal(permissions.request.mock.callCount(), 0)
})

test('an unreadable database has no counts or recovery and is not presented as a legacy index waiting for sync', async t => {
  await clearFolderIndex()
  replaceGlobal(t, 'document', Object.assign(new EventTarget(), { hidden: false }))
  t.mock.method(IDBDatabase.prototype, 'transaction', () => { throw new DOMException('Synthetic offline database', 'InvalidStateError') })
  const view = settingsView()
  try {
    const { status, recovery } = await view.initial
    assert.equal(status.state, 'unavailable'); assert.equal(status.counts, null); assert.equal(recovery, null)
    assert.match(folderIndexStatusNote(status), /读不到本地索引/)
  } finally { view.stop() }
})

test('a failed member transaction rolls back coverage and emits nothing; a successful retry emits once', async t => {
  await clearFolderIndex(); await setFolderIndexPolicy(active)
  const rows = [member('one', 'Summary'), member('two', 'Body')]
  await changeFolderMembers({ replaceMembers: rows })
  const jobs = await pendingFolderJobs(2), before = await readFolderIndexStatus()
  const posts = t.mock.method(BroadcastChannel.prototype, 'postMessage'), original = IDBObjectStore.prototype.put
  const writes = t.mock.method(IDBObjectStore.prototype, 'put', function (this: IDBObjectStore, value, key) {
    if (this.name === 'members' && value.id === 'two') throw new DOMException('Synthetic failure', 'QuotaExceededError')
    return original.call(this, value, key)
  })
  await assert.rejects(commitFolderJobs(jobs, rows), { name: 'QuotaExceededError' })
  writes.mock.restore()
  assert.deepEqual(await readFolderIndexStatus(), before); assert.equal(posts.mock.callCount(), 0)
  await commitFolderJobs(jobs, rows); await commitFolderJobs(jobs, rows)
  assert.equal((await readFolderIndexStatus()).counts?.withContent, 2)
  assert.deepEqual(posts.mock.calls.map(call => call.arguments), [[null]])
})

test('the open view follows commits, skips hidden reads, refreshes on return and detaches on disposal', { timeout: 5000 }, async t => {
  await clearFolderIndex(); await setFolderIndexPolicy(active); await changeFolderMembers({ replaceMembers: [] })
  const visibility = Object.assign(new EventTarget(), { hidden: false })
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: visibility })
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'document', previous); else Reflect.deleteProperty(globalThis, 'document') })
  const transactions = t.mock.method(IDBDatabase.prototype, 'transaction')
  const reads = () => transactions.mock.calls.filter(call => call.arguments[1] === 'readonly').length
  const channel = new BroadcastChannel(FOLDER_INDEX_STATUS_CHANNEL)
  t.after(() => channel.close())
  const commitSignal = () => new Promise<void>(resolve => channel.addEventListener('message', () => resolve(), { once: true }))
  let deliver: (status: GlobalFolderIndexStatus) => void
  const next = () => new Promise<GlobalFolderIndexStatus>(resolve => { deliver = resolve })
  const initial = next(), stop = observeFolderIndexStatus(status => deliver(status))
  t.after(stop)
  assert.equal((await initial).state, 'empty')
  const update = next(), row = member('article', 'Article body')
  await changeFolderMembers({ upsert: [row] })
  assert.equal((await update).counts?.pending, 1)
  visibility.hidden = true; visibility.dispatchEvent(new Event('visibilitychange'))
  const jobs = await pendingFolderJobs(1), hiddenReads = reads(), signal = commitSignal()
  await commitFolderJobs(jobs, [row]); await signal
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(reads(), hiddenReads)
  const shown = next()
  visibility.hidden = false; visibility.dispatchEvent(new Event('visibilitychange'))
  assert.equal((await shown).counts?.withContent, 1)
  stop()
  await new Promise<void>(resolve => setImmediate(resolve))
  const stoppedReads = reads(), finalSignal = commitSignal()
  visibility.dispatchEvent(new Event('visibilitychange'))
  await changeFolderMembers({ removeIds: [row.id] }); await finalSignal
  assert.equal(reads(), stoppedReads)
})

test('the worker reports its settings before classification and does not read bookmarks while blocked', { timeout: 5000 }, async t => {
  await clearFolderIndex()
  const key = STORAGE_KEYS.contentSnapshotSettings
  const settings = { enabled: true, localOnlyNoAiUpload: false, autoCaptureOnBookmarkCreate: false }
  const event = { addListener() {} }, getTree = t.mock.fn(async () => [])
  let configured = false, changed: (changes: object, area: string) => void
  const fakeChrome = {
    storage: { local: { get: async () => ({ [key]: settings }) }, onChanged: { addListener(fn: typeof changed) { changed = fn } } },
    bookmarks: { getTree, onCreated: event, onChanged: event, onMoved: event, onRemoved: event },
    alarms: { onAlarm: event, clear: async () => true }, runtime: { onStartup: event, onInstalled: event }
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: fakeChrome })
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'chrome', previous); else Reflect.deleteProperty(globalThis, 'chrome') })
  const channel = new BroadcastChannel(FOLDER_INDEX_STATUS_CHANNEL)
  t.after(() => channel.close())
  const waitFor = (state: GlobalFolderIndexStatus['state'], action: () => void) => new Promise<GlobalFolderIndexStatus>((resolve, reject) => {
    channel.onmessage = () => { void readFolderIndexStatus().then(value => { if (value.state === state) resolve(value) }, reject) }
    action()
  })
  const save = () => changed({ [key]: { newValue: settings } }, 'local')
  await waitFor('unconfigured', () => installFolderIndexer(async () => configured))
  configured = true; settings.localOnlyNoAiUpload = true
  await waitFor('paused', save)
  settings.enabled = false
  await waitFor('disabled', save)
  assert.equal(getTree.mock.callCount(), 0)
  settings.enabled = true; settings.localOnlyNoAiUpload = false
  const empty = await waitFor('empty', save)
  assert.equal(empty.autoCapture, false); assert.equal(empty.counts?.total, 0)
  assert.equal(getTree.mock.callCount(), 1)
})
