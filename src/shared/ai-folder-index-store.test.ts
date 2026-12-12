import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import 'fake-indexeddb/auto'
import { canIndexFolderMember, type AiFolderEvidence } from './ai-folder-evidence.js'
import { changeFolderMembers, clearFolderIndex, commitFolderJobs, folderIndexState, pendingFolderJobs, publishFolderProfiles, readPreparedFolderContext } from './ai-folder-index-store.js'
import { buildProfiledAiFolderCandidates } from './ai-folder-profiles.js'
import { changedSourceIds } from '../service-worker/folder-indexer.js'
import { readFolderHtml } from '../service-worker/folder-html.js'

beforeEach(clearFolderIndex)
const example = (id: string, parentId: string, excerpt: string): AiFolderEvidence => ({ id, parentId, title: '首页', url: 'https://reading.example/' + id, topics: [], excerpt })
const target = { title: 'IP diagnostics', url: 'https://fresh.example/', mainText: 'IP DNS ASN' }
async function seed(evidence: AiFolderEvidence[]) {
  await changeFolderMembers({ replaceMembers: evidence })
  const jobs = await pendingFolderJobs(evidence.length)
  await commitFolderJobs(jobs, evidence)
  await publishFolderProfiles(evidence.length)
}

test('cold lookup returns immediately without creating a scan; warm lookup uses postings and never visits the 428 bookmark records', async () => {
  const cold = await readPreparedFolderContext(target)
  assert.equal(cold.total, 0); assert.equal(cold.building, true)
  assert.deepEqual(await folderIndexState(), { initialized: false, pending: false })
  const evidence = Array.from({ length: 428 }, (_, pos) => example(String(pos), pos % 2 ? 'net' : 'social', pos % 2 ? '公网 IP 查询、DNS 解析' : '社交动态 关注好友'))
  evidence[427].excerpt += ' uniqueProtocolName'
  await seed(evidence)
  const { getAll: storeRead } = IDBObjectStore.prototype, { getAll: indexRead } = IDBIndex.prototype
  const scans: string[] = []
  IDBObjectStore.prototype.getAll = function (...args) { if (this.name === 'members') scans.push('members'); return storeRead.apply(this, args) }
  IDBIndex.prototype.getAll = function (...args) { if (this.objectStore.name === 'members' && this.name !== 'urlKey') scans.push(this.name); return indexRead.apply(this, args) }
  try {
    for (const [title, expected] of [['uniqueProtocolName', 'net'], ['DNS 解析', 'net'], ['关注好友', 'social']]) {
      const page = { ...target, title, mainText: '' }, context = await readPreparedFolderContext(page)
      assert.equal(context.total, 428); assert.equal(context.withContent, 428); assert.equal(context.building, false)
      const folders = ['social', 'net'].map(id => ({ id, path: '资料 / 网络', title: '网络' }))
      assert.equal(buildProfiledAiFolderCandidates(folders, context.index, page, context.query)[0].folderId, expected)
    }
    assert.deepEqual(scans, [])
  } finally { IDBObjectStore.prototype.getAll = storeRead; IDBIndex.prototype.getAll = indexRead }
})

test('current bookmark and exact-url copies cannot supply their own topics, examples or lookup score', async () => {
  const first = example('self', 'a', 'uniqueSelfEvidence'), copy = { ...first, parentId: 'b', id: 'copy' }
  await seed([first, copy, example('other', 'a', 'DNS operators')])
  const context = await readPreparedFolderContext({ title: 'uniqueSelfEvidence', url: copy.url, id: first.id })
  assert.equal(context.total, 1)
  assert.doesNotMatch(JSON.stringify(context.index.forTarget('a').profile), /uniqueSelfEvidence/i)
  assert.equal(context.index.forTarget('a').weights.get('uniqueselfevidence') || 0, 0)
  assert.equal(context.index.forTarget('b').profile.bookmark_count, 0)
})

test('moving a prepared bookmark reuses the text, and an obsolete job cannot restore edited, deleted or cleared evidence', async () => {
  const member = example('one', 'original', 'IP 检测'), other = example('two', 'spare', '社交消息')
  await seed([member, other]); await changeFolderMembers({ replaceMembers: [member, other] })
  assert.equal((await pendingFolderJobs(8)).length, 0)
  await changeFolderMembers({ upsert: [{ ...member, parentId: 'new' }] })
  assert.equal((await pendingFolderJobs(8)).length, 0)
  await publishFolderProfiles(4)
  let result = await readPreparedFolderContext(target)
  assert.deepEqual([...result.folderIds].sort(), ['new', 'spare']); assert.match(JSON.stringify(result.index.forTarget('new').profile), /IP 检测/)
  await changeFolderMembers({ refreshIds: [member.id] })
  const stale = await pendingFolderJobs(8)
  assert.deepEqual(stale.map(job => job.member.id), ['one'])
  await changeFolderMembers({ upsert: [{ ...member, parentId: 'new', url: 'https://changed.example/' }] })
  await commitFolderJobs(stale, [member]); await publishFolderProfiles(4)
  result = await readPreparedFolderContext(target)
  assert.deepEqual([...result.folderIds], ['spare']); assert.equal(result.building, true)
  const next = await pendingFolderJobs(8)
  await changeFolderMembers({ removeIds: ['one'] }); await commitFolderJobs(next, [member]); await publishFolderProfiles(5)
  assert.deepEqual(await folderIndexState(), { initialized: true, pending: false })
  await clearFolderIndex(); await commitFolderJobs(next, [member]); await publishFolderProfiles(5)
  assert.equal((await readPreparedFolderContext(target)).total, 0)
})

test('the worker extracts real article text without a DOM and rechecks only IDs changed in normal source deltas', () => {
  const url = new URL('https://guide.example/read')
  const page = readFolderHtml('<title>Guide</title><nav>ignore navigation</nav><main><p>查询公网 IP</p><script>secret</script></main>', url)
  assert.match(page!.mainText!, /查询公网 IP/); assert.doesNotMatch(page!.mainText!, /navigation|secret/)
  assert.equal(readFolderHtml('<main>private<input type="password"></main>', url), null)
  assert.equal(canIndexFolderMember('https://accounts.example/signin'), false)
  assert.deepEqual(changedSourceIds({ oldValue: { records: { unchanged: { title: 'same' } } }, newValue: { records: { unchanged: { title: 'same' }, extra: {} } } }), ['extra'])
  assert.deepEqual(changedSourceIds({ newValue: { migratedTo: 'indexedDB', changedBookmarkIds: ['one'] } }), ['one'])
  assert.equal(changedSourceIds({ newValue: { migratedTo: 'indexedDB' } }), null)
})
