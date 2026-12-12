import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSmartFolderChoices } from './smart-folder-choices.js'
import { buildProfiledAiFolderCandidates, createAiFolderProfileIndex, folderQuery, restoreFolderIndex } from '../shared/ai-folder-profiles.js'
import { lookupAiFolders } from '../shared/ai-folder-index-store.js'
import { extractBookmarkData } from '../shared/bookmark-tree.js'
import { toAiFolderCandidatePayload } from '../shared/ai-runtime.js'

const folders = [
  { id: '1', title: '书签栏', path: '书签栏', depth: 1 },
  { id: 'net', title: '网络', path: '书签栏 / 工具 / 网络', depth: 3 },
  { id: 'social', title: '社交平台', path: '书签栏 / 社交平台', depth: 2 },
  { id: 'news', title: '新闻', path: '书签栏 / 新闻', depth: 2 }
]
const live = new Map(folders.map(folder => [folder.id, folder]))
const index = createAiFolderProfileIndex([{ id: 'ip', parentId: 'net', title: '首页', url: 'https://reader.example/ip', topics: ['DNS'], excerpt: '公网 IP 和 DNS 检测' }])
const home = { title: 'X 首页', url: 'https://x.example/', mainText: '在社交平台关注好友动态' }
const propose = (folderPath = '书签栏 / 社交媒体 / X') => ({ folderPath, confidence: 0.93, reason: '社交信息流' })
const rate = (folderId: string, confidence: number) => ({ folderId, confidence, reason: '页面用途接近', folderPath: '' })
const candidates = (target = home) => buildProfiledAiFolderCandidates(folders, index, target, folderQuery(target), true)

test('a new-only answer still offers two real folders with sourced matching scores, then new; weak choices do not preselect', () => {
  const { choices, selectedId } = buildSmartFolderChoices({ existingFolders: [], newFolder: propose(), alternatives: candidates() }, live)
  assert.deepEqual(choices.map(row => row.kind), ['existing', 'existing', 'new'])
  assert.equal(new Set(choices.map(row => row.id)).size, 3)
  assert.equal(choices[0].folderId, 'social')
  assert.ok(choices[0].confidence > 0 && choices[0].confidence < 0.65)
  assert.equal(choices[0].scoreLabel, '本地匹配度'); assert.equal(choices[1].confidence, 0)
  assert.equal(choices[2].confidence, 0.93); assert.equal(selectedId, '')
})

test('existing first even with a 93% new path; only a supported confident existing match can be preselected', () => {
  const alternatives = candidates({ title: 'IP 检测', url: 'https://check.example/', mainText: '公网 IP 和 DNS 检测' })
  const strong = buildSmartFolderChoices({ existingFolders: [rate('net', 0.81)], newFolder: propose(), alternatives }, live)
  assert.deepEqual(strong.choices.map(row => row.kind), ['existing', 'existing', 'new'])
  assert.equal(strong.selectedId, 'folder:net'); assert.equal(strong.choices[0].confidence, 0.81)
  const tied = buildSmartFolderChoices({ existingFolders: [rate('net', 1), rate('news', 0.98)], newFolder: propose(), alternatives }, live)
  assert.equal(tied.selectedId, '')
  const preparing = buildSmartFolderChoices({ existingFolders: [rate('net', 1)], newFolder: propose(), alternatives, supportedFolderId: '' }, live)
  assert.equal(preparing.selectedId, '')
  const wrong = buildSmartFolderChoices({ existingFolders: [rate('net', 1)], newFolder: propose(), alternatives: candidates() }, live)
  assert.equal(wrong.selectedId, '')
  const weak = buildSmartFolderChoices({ existingFolders: [rate('net', 0.28)], newFolder: propose(), alternatives }, live)
  assert.equal(weak.selectedId, '')
  const noText = buildSmartFolderChoices({ existingFolders: [rate('social', 0.92)], newFolder: propose(), alternatives }, live)
  assert.equal(noText.selectedId, '')
  assert.match(noText.choices[0].reason, /名称/)
})

test('a strong local match stays visible when the model ignores it and proposes a new folder', () => {
  const alternatives = candidates({ title: 'IP 检测', url: 'https://check.example/', mainText: '公网 IP 和 DNS 检测' })
  const result = buildSmartFolderChoices({ existingFolders: [rate('social', 1), rate('news', 0.99)], newFolder: propose(), alternatives }, live)
  assert.ok(result.choices.some(row => row.folderId === 'net'))
  assert.equal(result.selectedId, '')
})

test('one available folder puts new second; no writable folders, duplicate paths and stale IDs never become a default new folder', () => {
  const alternatives = candidates(), one = new Map([['net', live.get('net')!]])
  const ai = { existingFolders: [rate('gone', 1)], newFolder: propose(), alternatives }
  assert.deepEqual(buildSmartFolderChoices(ai, one).choices.map(row => row.id), ['folder:net', 'new-folder'])
  assert.deepEqual(buildSmartFolderChoices(ai, new Map()).choices, [])
  for (const path of ['书签栏 > 工具 > 网络', '工具 / 网络']) {
    const result = buildSmartFolderChoices({ ...ai, newFolder: propose(path) }, live)
    assert.equal(result.choices[0].folderId, 'net'); assert.equal(result.choices.length, 3)
    assert.ok(result.choices.every(choice => choice.kind === 'existing')); assert.equal(result.selectedId, '')
  }
  assert.equal(buildSmartFolderChoices({ ...ai, newFolder: propose('') }, live).choices.length, 3)
})

test('managed branches and roots cannot serve as real or backup save positions', () => {
  const node = { id: '0', title: '', children: [{ id: 'policy', title: '只读', unmodifiable: 'managed', children: [{ id: 'child', title: '只读子目录' }] }, { id: 'owner', title: '用户目录' }] }
  const data = extractBookmarkData(node as chrome.bookmarks.BookmarkTreeNode)
  assert.deepEqual(buildProfiledAiFolderCandidates(data.folders, index, home, folderQuery(home), true).map(row => row.folderId), ['owner'])
  assert.equal(data.folderMap.get('child')?.unmodifiable, 'managed')
})

test('without a readable index manual alternatives stay local, while automatic classification still abstains', async () => {
  const original = globalThis.chrome
  Object.assign(globalThis, { chrome: { runtime: {}, storage: { local: { get: async () => ({}) } } } })
  try {
    const failed = async () => { throw Error('storage unavailable') }
    const manual = await lookupAiFolders(folders, home, failed, 'compare')
    assert.equal(manual.candidates.length, 0); assert.ok(manual.alternatives.length >= 2)
    assert.equal(manual.status, 'unavailable')
    assert.equal((await lookupAiFolders(folders, home, failed)).alternatives.length, 0)
    for (const candidate of manual.alternatives) assert.ok(!('localFit' in toAiFolderCandidatePayload(candidate)))
  } finally { Object.assign(globalThis, { chrome: original }) }
})

test('model input budget does not turn the second real folder into a new-folder suggestion', async () => {
  const original = globalThis.chrome
  Object.assign(globalThis, { chrome: { runtime: {}, storage: { local: { get: async () => ({}) } } } })
  const large = ['a', 'b'].map(id => ({ id, title: id.repeat(4700), path: '书签栏 / ' + id.repeat(4700), depth: 2 }))
  const read = async () => ({ ...restoreFolderIndex([], [], []), query: folderQuery(home), folderIds: new Set<string>(), building: true, missingOrigins: [] })
  try {
    const { candidates: sent, alternatives } = await lookupAiFolders(large, home, read, 'compare')
    assert.equal(sent.length, 1, 'keep the request bounded')
    const { choices, selectedId } = buildSmartFolderChoices({ existingFolders: [], newFolder: propose(), alternatives }, new Map(large.map(folder => [folder.id, folder])))
    assert.deepEqual(choices.map(item => item.kind), ['existing', 'existing', 'new'])
    assert.equal(selectedId, '')
  } finally { Object.assign(globalThis, { chrome: original }) }
})
