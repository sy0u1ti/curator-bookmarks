import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeBookmarkTagRecord } from './bookmark-tags.js'
import { matchesParsedSearchQuery, parseSearchQuery } from './search-query.js'
import { findSearchRecovery } from './search-recovery.js'
import { buildDuplicateKey, extractDomain, normalizeText } from './text.js'
import type { BookmarkRecord } from './types.js'
import { buildLocalNaturalSearchPlan } from '../popup/natural-search.js'
import {
  indexBookmarkForSearch,
  searchBookmarksTopK,
  warmSearchAcceleration,
  type PopupSearchBookmark
} from '../popup/search.js'

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000

function createBookmarkRecord(
  id: string,
  title: string,
  url: string,
  dateAdded: number,
  path = '书签栏 / 资料'
): BookmarkRecord {
  return {
    id,
    title,
    url,
    displayUrl: url.replace(/^https?:\/\//, ''),
    normalizedTitle: normalizeText(title),
    normalizedUrl: normalizeText(url),
    duplicateKey: buildDuplicateKey(url),
    domain: extractDomain(url),
    path,
    ancestorIds: ['1'],
    parentId: '1',
    index: 0,
    dateAdded
  }
}

function createIndexedBookmark(options: {
  id: string
  title: string
  url: string
  dateAdded: number
  manualTags?: string[]
  notes?: string
  path?: string
}): PopupSearchBookmark {
  const record = createBookmarkRecord(
    options.id,
    options.title,
    options.url,
    options.dateAdded,
    options.path
  )
  const tagRecord =
    options.manualTags?.length || options.notes
      ? normalizeBookmarkTagRecord({
          bookmarkId: record.id,
          url: record.url,
          title: record.title,
          path: record.path,
          manualTags: options.manualTags || [],
          notes: options.notes || '',
          source: 'manual',
          updatedAt: options.dateAdded
        })
      : null
  return indexBookmarkForSearch(record, tagRecord)
}

test('empty search offers one verified edit and keeps quotes, exclusions, and ordering', async () => {
  const bookmarks = [
    createIndexedBookmark({ id: 'a', title: 'React Guide', url: 'https://docs.example.com', dateAdded: 1 }),
    createIndexedBookmark({ id: 'b', title: 'React Guide Video', url: 'https://clips.example.com', dateAdded: 2 })
  ]
  const query = 'site:wrong.test "React Guide" -video sort:new'
  const search = async (value: string) => searchBookmarksTopK(parseSearchQuery(value), bookmarks, 6)
  const options = { query, limit: 6, isCurrent: () => true, search }
  const recovery = await findSearchRecovery(options)
  assert.equal(recovery?.query, '"React Guide" -video sort:new')
  assert.equal(recovery.clearFolder, false)
  assert.match(recovery.description, /wrong\.test.*1 条/)
  assert.deepEqual((await search(recovery.query)).map(item => item.id), ['a'])
  assert.equal(await findSearchRecovery({ ...options, query: 'site:wrong.test -video sort:new' }), null)
  assert.equal(await findSearchRecovery({ ...options, query: 'site:wrong.test no-such-title' }), null)
  const elsewhere = await findSearchRecovery({ ...options, query: 'React -video', inFolder: true })
  assert.equal(elsewhere?.clearFolder, true)
  assert.equal(elsewhere.query, 'React -video')
})

test('a superseded search drops its pending recovery and skips further probes', async () => {
  let current = true
  let calls = 0
  const suggestion = await findSearchRecovery({
    query: 'site:wrong.test folder:docs React',
    limit: 6,
    isCurrent: () => current,
    search: async () => {
      calls++
      current = false
      return [{ id: 'superseded' }]
    }
  })
  assert.equal(suggestion, null)
  assert.equal(calls, 1)
})

test('tag and 标签 operators parse filters, emit tag chips, and match case-insensitively', () => {
  const englishParsed = parseSearchQuery('tag:Frontend')
  assert.deepEqual(englishParsed.tagFilters, ['frontend'])
  assert.deepEqual(englishParsed.textTerms, [])
  assert.deepEqual(englishParsed.chips, [
    { kind: 'tag', label: '标签：frontend', value: 'frontend' }
  ])

  const chineseParsed = parseSearchQuery('标签:"前端 工具"')
  assert.deepEqual(chineseParsed.tagFilters, ['前端 工具'])
  assert.deepEqual(chineseParsed.chips, [
    { kind: 'tag', label: '标签：前端 工具', value: '前端 工具' }
  ])

  assert.equal(
    matchesParsedSearchQuery(englishParsed, {
      searchText: 'example',
      tags: ['Frontend', 'UI']
    }),
    true
  )
  assert.equal(
    matchesParsedSearchQuery(englishParsed, {
      searchText: 'example',
      tags: ['frontend-kit']
    }),
    true
  )
  assert.equal(
    matchesParsedSearchQuery(englishParsed, {
      searchText: 'frontend in body only',
      tags: ['backend']
    }),
    false
  )
  assert.equal(
    matchesParsedSearchQuery(englishParsed, {
      searchText: 'no tags provided'
    }),
    false
  )
})

test('has and 包含 operators support notes, tags, and untagged aliases with chips and matching', () => {
  for (const raw of ['has:notes', 'has:note', 'has:笔记', 'has:备注', '包含:笔记', '包含:备注']) {
    const parsed = parseSearchQuery(raw)
    assert.deepEqual(parsed.hasFilters, ['notes'], raw)
    assert.deepEqual(parsed.textTerms, [], raw)
    assert.deepEqual(parsed.chips, [{ kind: 'has', label: '有笔记', value: 'notes' }], raw)
  }

  for (const raw of ['has:tags', 'has:tag', 'has:标签', '包含:标签']) {
    const parsed = parseSearchQuery(raw)
    assert.deepEqual(parsed.hasFilters, ['tags'], raw)
    assert.deepEqual(parsed.chips, [{ kind: 'has', label: '有标签', value: 'tags' }], raw)
  }

  for (const raw of ['has:untagged', 'has:notag', 'has:notags', 'has:无标签', 'has:未打标签', '包含:未打标签']) {
    const parsed = parseSearchQuery(raw)
    assert.deepEqual(parsed.hasFilters, ['untagged'], raw)
    assert.deepEqual(parsed.chips, [{ kind: 'has', label: '未打标签', value: 'untagged' }], raw)
  }

  const unknownHas = parseSearchQuery('has:unknown')
  assert.deepEqual(unknownHas.hasFilters, [])
  assert.deepEqual(unknownHas.textTerms, ['has:unknown'])

  const notesQuery = parseSearchQuery('has:notes')
  assert.equal(matchesParsedSearchQuery(notesQuery, { searchText: '', notes: '重点参考' }), true)
  assert.equal(matchesParsedSearchQuery(notesQuery, { searchText: '', notes: '   ' }), false)
  assert.equal(matchesParsedSearchQuery(notesQuery, { searchText: '' }), false)

  const tagsQuery = parseSearchQuery('has:tags')
  assert.equal(matchesParsedSearchQuery(tagsQuery, { searchText: '', tags: ['前端'] }), true)
  assert.equal(matchesParsedSearchQuery(tagsQuery, { searchText: '', tags: ['  '] }), false)
  assert.equal(matchesParsedSearchQuery(tagsQuery, { searchText: '', tags: [] }), false)

  const untaggedQuery = parseSearchQuery('has:untagged')
  assert.equal(matchesParsedSearchQuery(untaggedQuery, { searchText: '', tags: [] }), true)
  assert.equal(matchesParsedSearchQuery(untaggedQuery, { searchText: '' }), true)
  assert.equal(matchesParsedSearchQuery(untaggedQuery, { searchText: '', tags: ['前端'] }), false)
})

test('after, since, before, and until support relative durations and calendar dates', () => {
  const now = new Date(2026, 8, 10, 12, 0, 0).getTime()

  const after7d = parseSearchQuery('after:7d', now)
  assert.ok(after7d.dateRange)
  assert.equal(after7d.dateRange.from, now - 7 * DAY_MS)
  assert.equal(after7d.dateRange.to, Number.POSITIVE_INFINITY)
  assert.equal(matchesParsedSearchQuery(after7d, { searchText: '', dateAdded: now - 2 * DAY_MS }), true)
  assert.equal(matchesParsedSearchQuery(after7d, { searchText: '', dateAdded: now - 8 * DAY_MS }), false)
  assert.equal(after7d.chips[0]?.kind, 'time')

  const since24h = parseSearchQuery('since:24h', now)
  assert.ok(since24h.dateRange)
  assert.equal(since24h.dateRange.from, now - 24 * HOUR_MS)
  assert.equal(matchesParsedSearchQuery(since24h, { searchText: '', dateAdded: now - 6 * HOUR_MS }), true)
  assert.equal(matchesParsedSearchQuery(since24h, { searchText: '', dateAdded: now - 30 * HOUR_MS }), false)

  const after2w = parseSearchQuery('after:2w', now)
  assert.equal(after2w.dateRange?.from, now - 14 * DAY_MS)

  const after3m = parseSearchQuery('after:3m', now)
  assert.equal(after3m.dateRange?.from, new Date(2026, 5, 10, 12, 0, 0).getTime())

  const after1y = parseSearchQuery('after:1y', now)
  assert.equal(after1y.dateRange?.from, new Date(2025, 8, 10, 12, 0, 0).getTime())

  const afterDate = parseSearchQuery('after:2026-01-01', now)
  assert.equal(afterDate.dateRange?.from, new Date(2026, 0, 1).getTime())
  assert.equal(afterDate.dateRange?.to, Number.POSITIVE_INFINITY)
  assert.equal(
    matchesParsedSearchQuery(afterDate, { searchText: '', dateAdded: new Date(2026, 0, 1, 9).getTime() }),
    true
  )
  assert.equal(
    matchesParsedSearchQuery(afterDate, { searchText: '', dateAdded: new Date(2025, 11, 31, 23).getTime() }),
    false
  )

  const before30d = parseSearchQuery('before:30d', now)
  assert.equal(before30d.dateRange?.from, 0)
  assert.equal(before30d.dateRange?.to, now - 30 * DAY_MS)
  assert.equal(matchesParsedSearchQuery(before30d, { searchText: '', dateAdded: now - 45 * DAY_MS }), true)
  assert.equal(matchesParsedSearchQuery(before30d, { searchText: '', dateAdded: now - 10 * DAY_MS }), false)

  const until6m = parseSearchQuery('until:6m', now)
  assert.equal(until6m.dateRange?.from, 0)
  assert.equal(until6m.dateRange?.to, new Date(2026, 2, 10, 12, 0, 0).getTime())

  const boundedRange = parseSearchQuery('after:2026-01-01 before:2026-02-01', now)
  assert.equal(boundedRange.dateRange?.from, new Date(2026, 0, 1).getTime())
  assert.equal(boundedRange.dateRange?.to, new Date(2026, 1, 1).getTime())
  assert.equal(
    matchesParsedSearchQuery(boundedRange, { searchText: '', dateAdded: new Date(2026, 0, 15).getTime() }),
    true
  )
  assert.equal(
    matchesParsedSearchQuery(boundedRange, { searchText: '', dateAdded: new Date(2026, 1, 1).getTime() }),
    false
  )
})

test('uppercase OR builds termGroups disjunction while preserving non-OR queries', () => {
  const disjunctive = parseSearchQuery('docs OR 文档 OR guide')
  assert.deepEqual(disjunctive.termGroups, [
    { term: 'docs', alternatives: ['docs', '文档', 'guide'], literal: false }
  ])
  assert.deepEqual(disjunctive.textTerms, ['docs'])

  const mixed = parseSearchQuery('react docs OR guide')
  assert.deepEqual(mixed.termGroups, [
    { term: 'react', alternatives: ['react'], literal: false },
    { term: 'docs', alternatives: ['docs', 'guide'], literal: false }
  ])
  assert.deepEqual(mixed.textTerms, ['react', 'docs'])

  const lowercaseOr = parseSearchQuery('docs or guide')
  assert.equal(lowercaseOr.termGroups, undefined)
  assert.deepEqual(lowercaseOr.textTerms, ['docs', 'or', 'guide'])

  const quotedOr = parseSearchQuery('"OR" docs')
  assert.equal(quotedOr.termGroups, undefined)
  assert.deepEqual(quotedOr.textTerms, ['or', 'docs'])
  assert.deepEqual(quotedOr.literalTerms, ['or'])

  const trailingOr = parseSearchQuery('docs OR')
  assert.equal(trailingOr.termGroups, undefined)
  assert.deepEqual(trailingOr.textTerms, ['docs', 'or'])

  const naturalPlan = buildLocalNaturalSearchPlan('docs OR 文档 OR guide')
  assert.equal(naturalPlan.query.termGroups?.length, 1)
  assert.ok(naturalPlan.query.termGroups?.[0]?.alternatives.includes('docs'))
  assert.ok(naturalPlan.query.termGroups?.[0]?.alternatives.includes('文档'))
  assert.ok(naturalPlan.query.termGroups?.[0]?.alternatives.includes('guide'))
})

test('popup search handles tag, has, date bounds, OR presets, and structured-only queries on scan and indexed paths', () => {
  const now = new Date(2026, 8, 10, 12, 0, 0).getTime()
  const coreBookmarks: PopupSearchBookmark[] = [
    createIndexedBookmark({
      id: 'recent-tagged-note',
      title: 'React Docs Portal',
      url: 'https://react.dev/docs',
      dateAdded: now - 2 * DAY_MS,
      manualTags: ['前端', 'React'],
      notes: '核心框架官方参考'
    }),
    createIndexedBookmark({
      id: 'github-untagged',
      title: 'Curator Repository',
      url: 'https://github.com/example/curator',
      dateAdded: now - 5 * DAY_MS
    }),
    createIndexedBookmark({
      id: 'old-cn-docs',
      title: 'TypeScript 中文文档',
      url: 'https://ts.example.com/handbook',
      dateAdded: now - 45 * DAY_MS,
      manualTags: ['前端'],
      notes: ''
    }),
    createIndexedBookmark({
      id: 'old-guide-note',
      title: 'CSS Layout Guide',
      url: 'https://css.example.com/guide',
      dateAdded: now - 60 * DAY_MS,
      notes: '网格布局速查笔记'
    })
  ]

  const largeCorpus: PopupSearchBookmark[] = [
    ...coreBookmarks,
    ...Array.from({ length: 70 }, (_unused, index) =>
      createIndexedBookmark({
        id: `filler-${index}`,
        title: `Archive Entry ${index}`,
        url: `https://archive.example.org/item/${index}`,
        dateAdded: now - 90 * DAY_MS,
        manualTags: ['归档']
      })
    )
  ]
  warmSearchAcceleration(largeCorpus)

  const runOnBoth = (query: string) => {
    const parsed = parseSearchQuery(query, now)
    const smallIds = searchBookmarksTopK(parsed, coreBookmarks, 20).map((item) => item.id).sort()
    const indexedIds = searchBookmarksTopK(parsed, largeCorpus, 20)
      .map((item) => item.id)
      .filter((id) => !id.startsWith('filler-'))
      .sort()
    assert.deepEqual(indexedIds, smallIds, `indexed search must match direct scan for: ${query}`)
    return smallIds
  }

  assert.deepEqual(runOnBoth('tag:前端'), ['old-cn-docs', 'recent-tagged-note'])
  assert.deepEqual(runOnBoth('标签:react'), ['recent-tagged-note'])
  assert.deepEqual(runOnBoth('has:notes'), ['old-guide-note', 'recent-tagged-note'])
  assert.deepEqual(runOnBoth('has:tags'), ['old-cn-docs', 'recent-tagged-note'])
  assert.deepEqual(runOnBoth('has:untagged'), ['github-untagged', 'old-guide-note'])
  assert.deepEqual(runOnBoth('after:7d'), ['github-untagged', 'recent-tagged-note'])
  assert.deepEqual(runOnBoth('before:30d'), ['old-cn-docs', 'old-guide-note'])
  assert.deepEqual(runOnBoth('docs OR 文档 OR guide'), [
    'old-cn-docs',
    'old-guide-note',
    'recent-tagged-note'
  ])
  assert.deepEqual(runOnBoth('tag:前端 docs OR 文档'), ['old-cn-docs', 'recent-tagged-note'])
  assert.deepEqual(runOnBoth('has:notes docs OR guide'), ['old-guide-note', 'recent-tagged-note'])

  assert.deepEqual(runOnBoth('site:github.com'), ['github-untagged'])
})

test('diacritic folding matches accented Latin titles while preserving Japanese kana voicing marks', () => {
  const accentedBookmarks = [
    createIndexedBookmark({
      id: 'cafe-resume',
      title: 'Pokémon Café & Résumé — Straße',
      url: 'https://cafe.example.test/menu',
      dateAdded: 100
    }),
    createIndexedBookmark({
      id: 'jp-kana',
      title: '学校ガイド',
      url: 'https://jp.example.test/school',
      dateAdded: 200
    })
  ]

  assert.deepEqual(
    searchBookmarksTopK(parseSearchQuery('pokemon cafe resume'), accentedBookmarks, 10).map((item) => item.id),
    ['cafe-resume']
  )
  assert.deepEqual(
    searchBookmarksTopK(parseSearchQuery('strasse'), accentedBookmarks, 10).map((item) => item.id),
    ['cafe-resume']
  )
  // Japanese voiced kana ガ must not collapse into unvoiced カ
  assert.deepEqual(
    searchBookmarksTopK(parseSearchQuery('カイド'), accentedBookmarks, 10).map((item) => item.id),
    []
  )
  assert.deepEqual(
    searchBookmarksTopK(parseSearchQuery('ガイド'), accentedBookmarks, 10).map((item) => item.id),
    ['jp-kana']
  )
})

test('bilingual relative date expressions and quarters parse cleanly without false positives', () => {
  const fixedNow = new Date(2026, 4, 15, 12, 0, 0).getTime() // 2026-05-15 (Q2)

  const last7Days = parseSearchQuery('last 7 days react', fixedNow)
  assert.deepEqual(last7Days.textTerms, ['react'])
  assert.equal(last7Days.dateRange?.label, '最近 7 天')

  const within3DaysZh = parseSearchQuery('3天内 react', fixedNow)
  assert.deepEqual(within3DaysZh.textTerms, ['react'])
  assert.equal(within3DaysZh.dateRange?.label, '最近 3 天')

  const past2Weeks = parseSearchQuery('past 2 weeks docs', fixedNow)
  assert.deepEqual(past2Weeks.textTerms, ['docs'])
  assert.equal(past2Weeks.dateRange?.label, '最近 2 周')

  const thisQuarter = parseSearchQuery('本季度 react', fixedNow)
  assert.equal(thisQuarter.dateRange?.from, new Date(2026, 3, 1).getTime())
  assert.equal(thisQuarter.dateRange?.label, '本季度')

  const lastQuarter = parseSearchQuery('last quarter react', fixedNow)
  assert.equal(lastQuarter.dateRange?.from, new Date(2026, 0, 1).getTime())
  assert.equal(lastQuarter.dateRange?.to, new Date(2026, 3, 1).getTime())

  const threeDaysAgo = parseSearchQuery('3 days ago react', fixedNow)
  assert.equal(threeDaysAgo.dateRange?.from, new Date(2026, 4, 12).getTime())
  assert.equal(threeDaysAgo.dateRange?.to, new Date(2026, 4, 13).getTime())
})

test('zero-result recovery relaxes standalone quotes and trailing extra keywords', async () => {
  const bookmarks = [
    createIndexedBookmark({
      id: 'react-docs',
      title: 'React Server Components Architecture Guide',
      url: 'https://react.dev/rsc',
      dateAdded: 10
    })
  ]
  const search = async (value: string) => searchBookmarksTopK(parseSearchQuery(value), bookmarks, 6)

  // Standalone quoted phrase fails exact match -> relaxes quotes and finds the bookmark
  const quoteRelax = await findSearchRecovery({
    query: '"React Guide"',
    limit: 6,
    isCurrent: () => true,
    search
  })
  assert.equal(quoteRelax?.query, 'React Guide')
  assert.equal(quoteRelax?.actionLabel, '放宽精确短语')

  // Multi-word query with one extra unmatched trailing word -> drops that single term
  const termRelax = await findSearchRecovery({
    query: 'React Architecture nonexistentword',
    limit: 6,
    isCurrent: () => true,
    search
  })
  assert.equal(termRelax?.query, 'React Architecture')
  assert.equal(termRelax?.actionLabel, '放宽关键词并查看')
  assert.match(termRelax?.description || '', /nonexistentword/)
})
