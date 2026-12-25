import assert from 'node:assert/strict'
import { buildBookmarkPathSegments, formatFolderPath } from './bookmark-path.js'

/**
 * bookmark-path 的父文件夹解析原本是 O(N²)：每找一层父级都要遍历整个
 * folderMap，并对每个候选跑一次正则归一化。popup 的侧边栏对每个文件夹递归
 * 调用它，于是每敲一个字符都要付一次全量代价。
 *
 * 这里锁两件事：
 *   1. 等价性——改写后的结果必须和朴素实现逐条一致（含同名路径的自排除）。
 *   2. 复杂度——规模翻倍时扫描与读取次数不应该按平方增长，只数次数，不看耗时。
 */

function normalizePathString(value) {
  return String(value || '')
    .replace(/\s*(?:\/|>|›|»|\\)\s*/g, ' / ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 朴素参考实现：直接照搬修改前的语义，作为对拍基准。 */
function referenceFindParent(folder, folderMap) {
  const childPath = normalizePathString(folder.path || folder.title)
  if (!childPath) return null
  let parent = null
  for (const candidate of folderMap.values()) {
    if (String(candidate.id || '') === String(folder.id || '')) continue
    const candidatePath = normalizePathString(candidate.path || candidate.title)
    if (!candidatePath || candidatePath.length >= childPath.length) continue
    if (
      childPath.startsWith(`${candidatePath} / `) &&
      (!parent || candidatePath.length > normalizePathString(parent.path || parent.title).length)
    ) {
      parent = candidate
    }
  }
  return parent
}

function referenceChain(folder, folderMap) {
  const chain = []
  const seen = new Set()
  let current = folder
  while (current && !seen.has(String(current.id || ''))) {
    chain.unshift(current)
    seen.add(String(current.id || ''))
    current = referenceFindParent(current, folderMap)
  }
  return chain
}

function referenceFormatFolderPath(folder, folderMap, separator = ' > ') {
  if (!folder) return ''
  const chain = referenceChain(folder, folderMap)
  if (chain.length > 1) {
    return chain.map((item) => String(item.title || item.path || '未命名文件夹')).join(separator)
  }
  // 单段时 buildBookmarkPathSegments 会退回按 path 字面切分，交给被测实现自己覆盖。
  return null
}

function buildTree({ breadth, depth, prefix = 'F' }) {
  const folderMap = new Map()
  let id = 0
  const walk = (parentPath, level) => {
    if (level > depth) return
    for (let i = 0; i < breadth; i += 1) {
      id += 1
      const title = `${prefix}${level}-${i}`
      const path = parentPath ? `${parentPath} / ${title}` : title
      folderMap.set(String(id), { id: String(id), title, path })
      walk(path, level + 1)
    }
  }
  walk('', 1)
  return folderMap
}

// --- 1. 等价性：多种树形下逐条对拍 ---
for (const shape of [
  { breadth: 2, depth: 4 },
  { breadth: 3, depth: 3 },
  { breadth: 5, depth: 2 }
]) {
  const folderMap = buildTree(shape)
  for (const folder of folderMap.values()) {
    const expected = referenceFormatFolderPath(folder, folderMap)
    if (expected === null) continue
    assert.equal(
      formatFolderPath(folder, folderMap),
      expected,
      `folder ${folder.path} must resolve to the same ancestor chain`
    )
  }
}

// --- 2. 不在 folderMap 里的文件夹（草稿态）也要能解析出父级 ---
{
  const folderMap = buildTree({ breadth: 2, depth: 3 })
  const parent = [...folderMap.values()].find((f) => f.path.split(' / ').length === 2)
  const draft = { id: 'draft-not-in-map', title: '新建文件夹', path: `${parent.path} / 新建文件夹` }
  assert.equal(
    formatFolderPath(draft, folderMap),
    referenceFormatFolderPath(draft, folderMap),
    'a folder outside folderMap must still resolve its ancestors'
  )
}

// --- 3. 同名路径时必须排除自身，选到另一条记录 ---
{
  const folderMap = new Map([
    ['1', { id: '1', title: '根', path: '根' }],
    ['2', { id: '2', title: '子', path: '根 / 子' }],
    ['3', { id: '3', title: '子', path: '根 / 子' }]
  ])
  const target = folderMap.get('3')
  assert.equal(
    formatFolderPath(target, folderMap),
    referenceFormatFolderPath(target, folderMap),
    'duplicate paths must exclude self and match reference ordering'
  )
}

// --- 4. 段结构正确 ---
{
  const folderMap = buildTree({ breadth: 2, depth: 3 })
  const deepest = [...folderMap.values()].find((f) => f.path.split(' / ').length === 3)
  const segments = buildBookmarkPathSegments(deepest, folderMap)
  assert.equal(segments.length, 3, 'deepest folder must expose three segments')
  assert.equal(segments.at(-1).current, true, 'last segment must be marked current')
  assert.equal(segments.at(-1).id, deepest.id, 'last segment must be the folder itself')
}

// --- 5. 复杂度：全量遍历的扫描与读取次数必须随规模线性增长 ---
/** 统计所有 Map（含被测模块内部的索引）的遍历次数、产出项数与按键查找次数，结束后恢复原方法。 */
function withCountedMaps(counts, run) {
  const names = ['values', 'entries', 'keys', 'forEach', 'get', 'has', Symbol.iterator] as const
  const originals = names.map((name) => [name, Object.getOwnPropertyDescriptor(Map.prototype, name)] as const)
  const { values, entries, keys, get, has } = Map.prototype
  function* counted(items) {
    counts.scans += 1
    for (const item of items) {
      counts.visits += 1
      yield item
    }
  }
  try {
    Object.assign(Map.prototype, {
      values() { return counted(values.call(this)) },
      entries() { return counted(entries.call(this)) },
      keys() { return counted(keys.call(this)) },
      [Symbol.iterator]() { return counted(entries.call(this)) },
      forEach(visit, self) { for (const [key, value] of counted(entries.call(this))) visit.call(self, value, key, this) },
      get(key) { counts.lookups += 1; return get.call(this, key) },
      has(key) { counts.lookups += 1; return has.call(this, key) }
    })
    run()
  } finally {
    for (const [name, descriptor] of originals) Object.defineProperty(Map.prototype, name, descriptor)
  }
}

function countFullSidebarPass({ breadth, depth }) {
  const counts = { scans: 0, visits: 0, lookups: 0, pathReads: 0 }
  const folders = [...buildTree({ breadth, depth }).values()].map(({ id, title, path }) => ({
    id,
    title,
    get path() {
      counts.pathReads += 1
      return path
    }
  }))
  const folderMap = new Map(folders.map((folder) => [folder.id, folder]))
  withCountedMaps(counts, () => {
    for (const folder of folders) formatFolderPath(folder, folderMap)
  })
  return { size: folders.length, ...counts }
}

{
  const breadth = 2
  const [small, large] = [7, 8].map((depth) => {
    const work = countFullSidebarPass({ breadth, depth })
    const label = `${work.size} folders: ${JSON.stringify(work)}`
    assert.ok(work.scans >= 1 && work.visits >= work.size, `the counters must observe the index build (${label})`)
    // 建索引扫一次，每个根文件夹按路径回查最多再扫一次。
    assert.ok(work.scans <= 1 + breadth, `maps may only be scanned a constant number of times (${label})`)
    assert.ok(work.visits <= work.size * (1 + breadth), `visited candidates must stay O(N) (${label})`)
    assert.ok(work.pathReads <= work.size * (depth + 1 + breadth), `path reads must stay O(N * depth) (${label})`)
    assert.ok(work.lookups <= work.size * (depth + 1), `index lookups must stay O(N * depth) (${label})`)
    return work
  })
  assert.equal(small.size, 254)
  assert.equal(large.size, 510)
  assert.equal(large.scans, small.scans, 'doubling the folder count must not add map scans')
  for (const key of ['visits', 'lookups', 'pathReads']) {
    const growth = large[key] / Math.max(small[key], 1)
    assert.ok(growth < 3, `doubling the folder count must not scale ${key} quadratically (growth ${growth.toFixed(2)}x)`)
  }
}

console.log('Bookmark path resolution tests passed.')
