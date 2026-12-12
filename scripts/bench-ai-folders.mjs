import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import 'fake-indexeddb/auto'

const directory = path.resolve('.tmp-test/folder-index-audit')
await mkdir(directory, { recursive: true })
const bundle = path.join(directory, 'current-bench.mjs')
await build({ stdin: { contents: ["export * from './src/popup/smart-classifier.ts'", "export * from './src/shared/ai-folder-index-store.ts'",
  "export * from './src/service-worker/folder-indexer.ts'", "export { loadContentSnapshotIndex } from './src/shared/content-snapshot-search.ts'"].join(';'), resolveDir: process.cwd() },
  outfile: bundle, platform: 'node', bundle: true, format: 'esm' })
const current = await import(pathToFileURL(bundle))
const before = process.argv.find(arg => arg.startsWith('--baseline='))?.slice(11)
const modules = before ? { previous: await import(pathToFileURL(path.resolve(before))), current } : { current }
const count = 428, folderCount = 16, samples = []
const folders = Array.from({ length: folderCount }, (_, index) => ({ id: 'f' + index, title: '资料' + index, path: '工具 / 资料' + index, depth: 2 }))
const records = {}, sourceKey = 'curatorBookmarkContentSnapshotIndex'
let visits = 0, sourceReads = 0, modelCalls = 0, providerAt = 0
const rows = Array.from({ length: count }, (_, index) => {
  const id = String(index + 10), url = 'https://item' + index + '.example/article'
  records[id] = { bookmarkId: id, snapshotId: 's' + id, url, title: '首页', summary: index % 2 ? 'public IP and DNS diagnostics' : 'follow posts and events', extractionStatus: 'ok' }
  return { id, url, title: '首页', get parentId() { visits++; return 'f' + index % folderCount } }
})
const local = { [sourceKey]: { version: 1, updatedAt: 1, records } }
globalThis.chrome = { runtime: {}, storage: { local: {
  get: async keys => {
    const list = typeof keys === 'string' ? [keys] : keys
    if (list.includes(sourceKey) || list.includes('curatorBookmarkTagIndex')) sourceReads++
    return Object.fromEntries(list.filter(key => Object.hasOwn(local, key)).map(key => [key, structuredClone(local[key])]))
  }, set: async values => Object.assign(local, structuredClone(values))
} } }
globalThis.fetch = async (url, options) => {
  providerAt = performance.now(); modelCalls++
  assert.equal(url, 'https://fixture.example/v1/chat/completions')
  const message = JSON.parse(options.body).messages.find(row => row.role === 'user').content
  const prompt = JSON.parse(message.slice(message.indexOf('{'), message.lastIndexOf('}') + 1))
  assert.equal(prompt.existing_folders.reduce((sum, folder) => sum + folder.member_profile.bookmark_count, 0), count)
  const first = prompt.existing_folders[0]
  assert.match(first.member_profile.examples[0].excerpt, /DNS/)
  const value = { title: 'IP lookup', confidence: 0.9, existing_folders: [{ folder_id: first.folder_id, confidence: 0.9 }] }
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }] })
}
await current.loadContentSnapshotIndex()
await current.changeFolderMembers({ replaceMembers: rows })
while (await current.runFolderIndexSlice(false, new AbortController().signal)) {}
const args = { settings: { apiStyle: 'chat_completions', baseUrl: 'https://fixture.example/v1', apiKey: 'synthetic', model: 'fixture-text', timeoutMs: 5000 },
  currentTitle: 'IP lookup', currentUrl: 'https://lookup.example/', pageContext: { mainText: 'check public IP DNS', extractionStatus: 'ok' }, allFolders: folders, allBookmarks: rows }
for (let run = -1; run < 5; run++) {
  const entries = Object.entries(modules)
  for (const [label, module] of run % 2 === 0 ? entries : entries.reverse()) {
    visits = sourceReads = modelCalls = 0
    const start = performance.now()
    const result = await module.requestSmartClassification(args)
    const preProviderMs = +(providerAt - start).toFixed(2)
    assert.equal(modelCalls, 1)
    assert.ok(Number(result.existingFolders[0].folderId.slice(1)) % 2)
    if (label === 'current') { assert.equal(visits, 0); assert.equal(sourceReads, 0) }
    if (run >= 0) samples.push({ run, label, visits, sourceReads, modelCalls, preProviderMs })
  }
}
const report = { bookmarks: count, folders: folderCount, node: process.version, scope: 'warm local preparation to mocked provider; in-memory IndexedDB, no network or model latency', samples }
await writeFile(path.join(directory, 'benchmark.json'), JSON.stringify(report, null, 2))
for (const label of Object.keys(modules)) {
  const rows = samples.filter(sample => sample.label === label).sort((left, right) => left.preProviderMs - right.preProviderMs)
  console.log(label, { median: rows[2], rangeMs: [rows[0].preProviderMs, rows[4].preProviderMs] })
}
