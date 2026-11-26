import assert from 'node:assert/strict'
import { matchesParsedSearchQuery, parseSearchQuery } from './search-query.js'

for (const query of ['"not found"', "'not found'", '“not found”', '‘not found’', '"not found']) {
  const parsed = parseSearchQuery(query)
  assert.deepEqual(parsed.textTerms, ['not found'], `${query} must retain its literal text`)
  assert.deepEqual(parsed.literalTerms, ['not found'])
  assert.deepEqual(parsed.excludedTerms, [], 'exclusion words inside quotes are ordinary text')
}

for (const value of ['我爱我家', '昨天', '最近3天', 'site:github.com', '-youtube', 'new']) {
  const parsed = parseSearchQuery(`"${value}"`)
  assert.deepEqual(parsed.textTerms, [value], `quoted ${value} must remain searchable text`)
  assert.deepEqual(parsed.literalTerms, [value])
  assert.deepEqual(parsed.chips, [], 'literal text must not silently become a filter')
  assert.equal(parsed.dateRange, null)
}

const combined = parseSearchQuery('folder:"我的资料" "not found" -"no code"')
assert.deepEqual(combined.folderFilters, ['我的资料'])
assert.deepEqual(combined.textTerms, ['not found'])
assert.deepEqual(combined.excludedTerms, ['no code'])
assert.deepEqual(combined.chips.map((chip) => chip.kind), ['folder', 'exclude'])

const nestedOperator = parseSearchQuery('"read site:github.com docs"')
assert.deepEqual(nestedOperator.textTerms, ['read site:github.com docs'])
assert.deepEqual(nestedOperator.siteFilters, [])

const naturalQuery = parseSearchQuery('帮我找一下 最近3天 react 不要 vue', new Date(2026, 8, 10, 12).getTime())
assert.deepEqual(naturalQuery.textTerms, ['react'])
assert.deepEqual(naturalQuery.excludedTerms, ['vue'])
assert.ok(naturalQuery.dateRange, 'unquoted local natural-language rules must still work')
for (const title of ['我爱我家', '我的世界', '搜索引擎', '书签管理', '收藏夹', '资料库', '请柬设计']) {
  assert.deepEqual(parseSearchQuery(title).textTerms, [title], 'keyword search must not delete characters inside a title')
  assert.deepEqual(parseSearchQuery(`帮我找一下 ${title}`).textTerms, [title], 'request prefix cleanup must preserve the requested title')
}

const siteQuery = parseSearchQuery('site:github.com')
const matchesSite = (url: string, domain = new URL(url).hostname) => matchesParsedSearchQuery(siteQuery, {
  searchText: url,
  domain,
  url
})

for (const url of ['https://github.com/openai', 'https://docs.github.com/en', 'https://www.github.com/openai']) {
  assert.equal(matchesSite(url), true, `${url} is within the requested site`)
}
for (const url of [
  'https://notgithub.com/openai',
  'https://github.com.example.org/openai',
  'https://example.org/github.com/docs',
  'https://example.org/?source=github.com'
]) {
  assert.equal(matchesSite(url), false, `${url} is a different site`)
}
assert.equal(matchesSite('https://github.com/openai', ''), true, 'URL-only callers should still resolve the hostname')

for (const filter of ['www.github.com', 'https://www.github.com/', 'github.com.', 'github.com:443']) {
  const parsed = parseSearchQuery(`site:${filter}`)
  assert.equal(matchesParsedSearchQuery(parsed, {
    searchText: '', domain: 'github.com', url: 'https://github.com/'
  }), true, 'equivalent hostname spellings must use the same filtering semantics')
  assert.equal(matchesParsedSearchQuery(parsed, {
    searchText: '', domain: 'notgithub.com', url: 'https://notgithub.com/'
  }), false, 'hostname normalization must retain label boundaries')
}

for (const operator of ['domain', '站点', '域名']) {
  const parsed = parseSearchQuery(`${operator}:github.com`)
  assert.equal(matchesParsedSearchQuery(parsed, {
    searchText: 'github.com',
    domain: 'notgithub.com',
    url: 'https://notgithub.com'
  }), false, `${operator} should share site-boundary semantics`)
}

const urlQuery = parseSearchQuery('url:github.com')
assert.deepEqual(urlQuery.siteFilters, [])
assert.deepEqual(urlQuery.urlFilters, ['github.com'])
assert.equal(matchesParsedSearchQuery(urlQuery, {
  searchText: '',
  url: 'https://example.org/?source=github.com'
}), true, 'the explicit URL operator should retain substring search')
assert.equal(matchesParsedSearchQuery(parseSearchQuery('site:github.com url:/issues'), {
  searchText: '', domain: 'github.com', url: 'github.com/openai/docs'
}), false, 'site and URL filters should both apply when combined')

const tagCommaQuery = parseSearchQuery('tags:#React,docs')
assert.deepEqual(tagCommaQuery.tagFilters, ['react', 'docs'])
assert.deepEqual(tagCommaQuery.chips, [
  { kind: 'tag', label: '标签：react', value: 'react' },
  { kind: 'tag', label: '标签：docs', value: 'docs' }
])
assert.equal(matchesParsedSearchQuery(tagCommaQuery, {
  searchText: '',
  tags: ['React', 'API Docs']
}), true, 'all tag filters must match when bookmark carries every required tag')
assert.equal(matchesParsedSearchQuery(tagCommaQuery, {
  searchText: '',
  tags: ['React']
}), false, 'missing one of multiple required tag filters must not match')
assert.equal(matchesParsedSearchQuery(tagCommaQuery, {
  searchText: 'react docs'
}), false, 'undefined tags must not match when tagFilters are required')

const repeatedTagQuery = parseSearchQuery('tag:#frontend 标签:工具')
assert.deepEqual(repeatedTagQuery.tagFilters, ['frontend', '工具'])
assert.equal(matchesParsedSearchQuery(repeatedTagQuery, {
  searchText: '',
  tags: ['frontend-kit', '开发工具']
}), true)

for (const raw of ['has:tags', 'has:tag', 'has:tagged', 'has:标签', '状态:已标记', '包含:有标签']) {
  const parsed = parseSearchQuery(raw)
  assert.deepEqual(parsed.hasFilters, ['tags'], raw)
  assert.equal(parsed.chips[0]?.kind, 'has', raw)
  assert.equal(parsed.chips[0]?.value, 'tags', raw)
  assert.equal(matchesParsedSearchQuery(parsed, { searchText: '', tags: ['react'] }), true, raw)
  assert.equal(matchesParsedSearchQuery(parsed, { searchText: '', tags: [] }), false, raw)
  assert.equal(matchesParsedSearchQuery(parsed, { searchText: '' }), false, raw)
}

for (const raw of ['has:untagged', 'has:notag', 'has:notags', 'has:无标签', '状态:未标记', '包含:未打标签']) {
  const parsed = parseSearchQuery(raw)
  assert.deepEqual(parsed.hasFilters, ['untagged'], raw)
  assert.equal(parsed.chips[0]?.kind, 'has', raw)
  assert.equal(parsed.chips[0]?.value, 'untagged', raw)
  assert.equal(matchesParsedSearchQuery(parsed, { searchText: '', tags: [] }), true, raw)
  assert.equal(matchesParsedSearchQuery(parsed, { searchText: '' }), true, raw)
  assert.equal(matchesParsedSearchQuery(parsed, { searchText: '', tags: ['react'] }), false, raw)
}

for (const raw of ['has:notes', 'has:note', 'has:笔记', '状态:备注', '包含:笔记']) {
  const parsed = parseSearchQuery(raw)
  assert.deepEqual(parsed.hasFilters, ['notes'], raw)
  assert.equal(parsed.chips[0]?.kind, 'has', raw)
  assert.equal(parsed.chips[0]?.value, 'notes', raw)
  assert.equal(matchesParsedSearchQuery(parsed, { searchText: '', notes: '关键参考' }), true, raw)
  assert.equal(matchesParsedSearchQuery(parsed, { searchText: '', notes: '   ' }), false, raw)
  assert.equal(matchesParsedSearchQuery(parsed, { searchText: '' }), false, raw)
}

for (const raw of ['has:highlights', 'has:摘录', '包含:摘录']) {
  const parsed = parseSearchQuery(raw)
  assert.deepEqual(parsed.hasFilters, ['highlights'], raw)
  assert.equal(parsed.chips[0]?.kind, 'has', raw)
  assert.equal(parsed.chips[0]?.value, 'highlights', raw)
  assert.equal(matchesParsedSearchQuery(parsed, { searchText: '', notes: '> 关键划词原文' }), true, raw)
  assert.equal(matchesParsedSearchQuery(parsed, { searchText: '', notes: '普通手写笔记' }), false, raw)
}

const fixedNow = new Date(2026, 4, 20, 12, 0, 0).getTime()
const hourMs = 60 * 60 * 1000
const dayMs = 24 * hourMs

const after7d = parseSearchQuery('after:7d', fixedNow)
assert.equal(after7d.dateRange?.from, fixedNow - 7 * dayMs)
assert.equal(after7d.dateRange?.to, Number.POSITIVE_INFINITY)
assert.equal(after7d.dateRange?.label, '近 7 天')
assert.equal(matchesParsedSearchQuery(after7d, { searchText: '', dateAdded: fixedNow - 3 * dayMs }), true)
assert.equal(matchesParsedSearchQuery(after7d, { searchText: '', dateAdded: fixedNow - 9 * dayMs }), false)

const after24h = parseSearchQuery('之后:24h', fixedNow)
assert.equal(after24h.dateRange?.from, fixedNow - 24 * hourMs)
assert.equal(matchesParsedSearchQuery(after24h, { searchText: '', dateAdded: fixedNow - 6 * hourMs }), true)
assert.equal(matchesParsedSearchQuery(after24h, { searchText: '', dateAdded: fixedNow - 30 * hourMs }), false)

const afterCalendar = parseSearchQuery('晚于:2026-05-01', fixedNow)
assert.equal(afterCalendar.dateRange?.from, new Date(2026, 4, 1).getTime())
assert.equal(afterCalendar.dateRange?.label, '2026-05-01 之后')
assert.equal(matchesParsedSearchQuery(afterCalendar, { searchText: '', dateAdded: new Date(2026, 4, 2).getTime() }), true)
assert.equal(matchesParsedSearchQuery(afterCalendar, { searchText: '', dateAdded: new Date(2026, 3, 30).getTime() }), false)

const afterMonth = parseSearchQuery('after:2026-01', fixedNow)
assert.equal(afterMonth.dateRange?.from, new Date(2026, 0, 1).getTime())
assert.equal(afterMonth.dateRange?.label, '2026-01 之后')
assert.equal(matchesParsedSearchQuery(afterMonth, { searchText: '', dateAdded: new Date(2026, 0, 15).getTime() }), true)
assert.equal(matchesParsedSearchQuery(afterMonth, { searchText: '', dateAdded: new Date(2025, 11, 31).getTime() }), false)

const before30d = parseSearchQuery('before:30d', fixedNow)
assert.equal(before30d.dateRange?.from, 0)
assert.equal(before30d.dateRange?.to, fixedNow - 30 * dayMs)
assert.equal(matchesParsedSearchQuery(before30d, { searchText: '', dateAdded: fixedNow - 40 * dayMs }), true)
assert.equal(matchesParsedSearchQuery(before30d, { searchText: '', dateAdded: fixedNow - 10 * dayMs }), false)

const beforeCalendar = parseSearchQuery('早于:2026-05-01', fixedNow)
assert.equal(beforeCalendar.dateRange?.from, 0)
assert.equal(beforeCalendar.dateRange?.to, new Date(2026, 4, 1).getTime())
assert.equal(beforeCalendar.dateRange?.label, '2026-05-01 之前')
assert.equal(matchesParsedSearchQuery(beforeCalendar, { searchText: '', dateAdded: new Date(2026, 3, 25).getTime() }), true)
assert.equal(matchesParsedSearchQuery(beforeCalendar, { searchText: '', dateAdded: new Date(2026, 4, 1).getTime() }), false)

const beforeMonth = parseSearchQuery('之前:2026-05', fixedNow)
assert.equal(beforeMonth.dateRange?.from, 0)
assert.equal(beforeMonth.dateRange?.to, new Date(2026, 4, 1).getTime())
assert.equal(beforeMonth.dateRange?.label, '2026-05 之前')

const combinedPowerQuery = parseSearchQuery(
  'site:github.com tag:#react,docs has:notes after:2026-01-01 before:2026-06-01 -legacy',
  fixedNow
)
assert.deepEqual(combinedPowerQuery.siteFilters, ['github.com'])
assert.deepEqual(combinedPowerQuery.tagFilters, ['react', 'docs'])
assert.deepEqual(combinedPowerQuery.hasFilters, ['notes'])
assert.deepEqual(combinedPowerQuery.excludedTerms, ['legacy'])
assert.equal(combinedPowerQuery.dateRange?.from, new Date(2026, 0, 1).getTime())
assert.equal(combinedPowerQuery.dateRange?.to, new Date(2026, 5, 1).getTime())
assert.equal(matchesParsedSearchQuery(combinedPowerQuery, {
  searchText: 'react docs guide',
  domain: 'github.com',
  url: 'https://github.com/facebook/react',
  tags: ['React', 'Docs'],
  notes: '核心源码参考',
  dateAdded: new Date(2026, 2, 15).getTime()
}), true)
assert.equal(matchesParsedSearchQuery(combinedPowerQuery, {
  searchText: 'react docs legacy',
  domain: 'github.com',
  url: 'https://github.com/facebook/react',
  tags: ['React', 'Docs'],
  notes: '核心源码参考',
  dateAdded: new Date(2026, 2, 15).getTime()
}), false)
assert.equal(matchesParsedSearchQuery(combinedPowerQuery, {
  searchText: 'react docs guide',
  domain: 'github.com',
  url: 'https://github.com/facebook/react',
  tags: ['React'],
  notes: '核心源码参考',
  dateAdded: new Date(2026, 2, 15).getTime()
}), false)
assert.equal(matchesParsedSearchQuery(combinedPowerQuery, {
  searchText: 'react docs guide',
  domain: 'github.com',
  url: 'https://github.com/facebook/react',
  tags: ['React', 'Docs'],
  notes: '',
  dateAdded: new Date(2026, 2, 15).getTime()
}), false)

const negatedStructured = parseSearchQuery('docs -site:github.com -tag:#legacy,archive -has:notes')
assert.deepEqual(negatedStructured.textTerms, ['docs'])
assert.deepEqual(negatedStructured.excludedTerms, [])
assert.deepEqual(negatedStructured.excludedSiteFilters, ['github.com'])
assert.deepEqual(negatedStructured.excludedTagFilters, ['legacy', 'archive'])
assert.deepEqual(negatedStructured.excludedHasFilters, ['notes'])
assert.equal(matchesParsedSearchQuery(negatedStructured, {
  searchText: 'docs react',
  domain: 'react.dev',
  url: 'https://react.dev/docs',
  tags: ['react'],
  notes: ''
}), true)
assert.equal(matchesParsedSearchQuery(negatedStructured, {
  searchText: 'docs react',
  domain: 'docs.github.com',
  url: 'https://docs.github.com/en',
  tags: ['react'],
  notes: ''
}), false)
assert.equal(matchesParsedSearchQuery(negatedStructured, {
  searchText: 'docs react',
  domain: 'notgithub.com',
  url: 'https://notgithub.com/docs',
  tags: ['react'],
  notes: ''
}), true)
assert.equal(matchesParsedSearchQuery(negatedStructured, {
  searchText: 'docs react',
  domain: 'react.dev',
  url: 'https://react.dev/docs',
  tags: ['Legacy-UI'],
  notes: ''
}), false)
assert.equal(matchesParsedSearchQuery(negatedStructured, {
  searchText: 'docs react',
  domain: 'react.dev',
  url: 'https://react.dev/docs',
  tags: ['react'],
  notes: '已有笔记'
}), false)

const negatedUntagged = parseSearchQuery('-has:untagged')
assert.deepEqual(negatedUntagged.excludedHasFilters, ['untagged'])
assert.equal(matchesParsedSearchQuery(negatedUntagged, { searchText: '', tags: ['dev'] }), true)
assert.equal(matchesParsedSearchQuery(negatedUntagged, { searchText: '', tags: [] }), false)

console.log('Search query semantics tests passed.')
