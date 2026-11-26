import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizeBookmarkTagRecord, type BookmarkTagIndex } from './bookmark-tags.js'
import { matchesParsedSearchQuery, parseSearchQuery, removeSearchChipFromQuery } from './search-query.js'
import {
  applySearchAutocompleteItem,
  buildSearchAutocompleteSource,
  EMPTY_SEARCH_AUTOCOMPLETE_SOURCE,
  getSearchAutocompleteSuggestions,
  parseActiveSearchSyntaxToken
} from './search-autocomplete.js'

function createSampleSource() {
  const r1 = normalizeBookmarkTagRecord({
    bookmarkId: 'b1',
    url: 'https://react.dev/learn',
    title: 'React Docs',
    path: '书签栏 / 前端 开发',
    manualTags: ['React', '前端 工具'],
    tags: ['frontend'],
    notes: '核心文档\n> 摘录：React 19 hooks',
    source: 'manual',
    updatedAt: 100
  })
  const r2 = normalizeBookmarkTagRecord({
    bookmarkId: 'b2',
    url: 'https://github.com/facebook/react',
    title: 'React GitHub',
    path: '书签栏 / 开源项目',
    manualTags: ['React'],
    tags: ['github'],
    notes: '',
    source: 'manual',
    updatedAt: 200
  })
  const tagIndex: BookmarkTagIndex = {
    version: 1,
    updatedAt: 200,
    records: {
      ...(r1 ? { [r1.duplicateKey]: r1 } : {}),
      ...(r2 ? { [r2.duplicateKey]: r2 } : {})
    }
  }
  return buildSearchAutocompleteSource({
    bookmarks: [
      { id: 'b1', url: 'https://react.dev/learn', parentId: 'f1' },
      { id: 'b2', url: 'https://github.com/facebook/react', parentId: 'f2' },
      { id: 'b3', url: 'https://github.com/vercel/next.js', parentId: 'f2' }
    ],
    folders: [
      { id: 'all', title: '全部书签', path: '全部书签', count: 3 },
      { id: 'f1', title: '前端 开发', path: '书签栏 / 前端 开发', count: 1 },
      { id: 'f2', title: '开源项目', path: '书签栏 / 开源项目', count: 2 }
    ],
    tagIndex
  })
}

test('parseActiveSearchSyntaxToken parses all syntax prefixes, negation, quotes, and mid-string cursor', () => {
  const hash = parseActiveSearchSyntaxToken('#re')
  assert.equal(hash?.kind, 'tag')
  assert.equal(hash?.prefix, '#')
  assert.equal(hash?.query, 're')

  const negTag = parseActiveSearchSyntaxToken('-tag:fr')
  assert.equal(negTag?.kind, 'tag')
  assert.equal(negTag?.negated, true)
  assert.equal(negTag?.prefix, '-tag:')
  assert.equal(negTag?.query, 'fr')

  const negFolder = parseActiveSearchSyntaxToken('-in:"前端 ')
  assert.equal(negFolder?.kind, 'folder')
  assert.equal(negFolder?.negated, true)
  assert.equal(negFolder?.prefix, '-in:')
  assert.equal(negFolder?.query, '前端 ')

  assert.equal(parseActiveSearchSyntaxToken('-sort:recent'), null)
  assert.equal(parseActiveSearchSyntaxToken('tag:react '), null)
  assert.equal(parseActiveSearchSyntaxToken('plain text'), null)

  const mid = parseActiveSearchSyntaxToken('site:github.com tag:re react', 22)
  assert.equal(mid?.kind, 'tag')
  assert.equal(mid?.start, 16)
  assert.equal(mid?.end, 22)
  assert.equal(mid?.query, 're')
})

test('getSearchAutocompleteSuggestions limits to 6, works with empty source for static enums, and quotes spaces', () => {
  const staticOnly = getSearchAutocompleteSuggestions('has:', 4, EMPTY_SEARCH_AUTOCOMPLETE_SOURCE)
  assert.equal(staticOnly.items.length, 6)
  assert.equal(staticOnly.items[0].label, 'has:notes')
  assert.equal(staticOnly.items[0].alias, '有笔记')

  const sortOnly = getSearchAutocompleteSuggestions('sort:常', 6, EMPTY_SEARCH_AUTOCOMPLETE_SOURCE)
  assert.equal(sortOnly.items[0]?.insertValue, 'frequent')

  const source = createSampleSource()
  assert.equal(source.folders.some((folder) => folder.id === 'all'), false)
  assert.equal(source.domains[0]?.domain, 'github.com')
  assert.equal(source.domains[0]?.count, 2)
  assert.equal(source.hasCounts.untagged, 1)

  const folderRes = getSearchAutocompleteSuggestions('in:前端', 5, source)
  assert.equal(folderRes.items[0]?.insertValue, '前端 开发')
  const appliedFolder = applySearchAutocompleteItem('in:前端', folderRes.active!, folderRes.items[0])
  assert.equal(appliedFolder.nextQuery, 'in:"前端 开发" ')
  assert.equal(appliedFolder.nextCursor, appliedFolder.nextQuery.length)

  const hashSpaceRes = getSearchAutocompleteSuggestions('#前端', 3, source)
  assert.equal(hashSpaceRes.items[0]?.insertPrefix, 'tag:')
  const appliedHash = applySearchAutocompleteItem('#前端', hashSpaceRes.active!, hashSpaceRes.items[0])
  assert.equal(appliedHash.nextQuery, 'tag:"前端 工具" ')

  const midQuery = 'site:github.com -tag:re react'
  const midRes = getSearchAutocompleteSuggestions(midQuery, 23, source)
  assert.equal(midRes.items[0]?.insertValue, 'React')
  const appliedMid = applySearchAutocompleteItem(midQuery, midRes.active!, midRes.items[0])
  assert.equal(appliedMid.nextQuery, 'site:github.com -tag:React react')
  assert.equal(appliedMid.nextCursor, 'site:github.com -tag:React '.length)

  assert.deepEqual(getSearchAutocompleteSuggestions('has:notes', 9, source).items, [])
  assert.deepEqual(getSearchAutocompleteSuggestions('site:github.com', 15, source).items, [])
  assert.deepEqual(getSearchAutocompleteSuggestions('in:"前端 开发"', 10, source).items, [])
  assert.equal(getSearchAutocompleteSuggestions('in:"前端 开发', 9, source).items[0]?.insertValue, '前端 开发')
  assert.equal(getSearchAutocompleteSuggestions('has:有笔记', 7, source).items[0]?.insertValue, 'notes')
  const multiSource = { ...source, tags: [{ tag: 'React', count: 3 }, { tag: 'React Native', count: 1 }] }
  assert.equal(getSearchAutocompleteSuggestions('tag:react', 9, multiSource).items.length, 2)
})

test('parseSearchQuery supports #tag, -#tag, in:, and -in:/-folder: filters', () => {
  const parsed = parseSearchQuery('#前端 -in:"归档 目录" in:开发')
  assert.deepEqual(parsed.tagFilters, ['前端'])
  assert.deepEqual(parsed.folderFilters, ['开发'])
  assert.deepEqual(parsed.excludedFolderFilters, ['归档 目录'])
  assert.equal(
    matchesParsedSearchQuery(parsed, { searchText: '', path: '书签栏 / 开发', tags: ['前端'] }),
    true
  )
  assert.equal(
    matchesParsedSearchQuery(parsed, { searchText: '', path: '书签栏 / 开发 / 归档 目录', tags: ['前端'] }),
    false
  )
})

test('removeSearchChipFromQuery removes individual filters cleanly across spaces, quotes, comma tags, and OR', () => {
  assert.equal(
    removeSearchChipFromQuery('site:github.com tag:react has:notes react', 1),
    'site:github.com has:notes react'
  )
  assert.equal(
    removeSearchChipFromQuery('in:"前端 开发" docs OR guide', 0),
    'docs OR guide'
  )
  assert.equal(
    removeSearchChipFromQuery('tag:react,vue docs', 0),
    'tag:vue docs'
  )
  assert.equal(
    removeSearchChipFromQuery('#react site:react.dev', 1),
    'site:react.dev'
  )
  assert.equal(
    removeSearchChipFromQuery('-in:归档 O\'Reilly   notes', 0),
    "O'Reilly notes"
  )
  assert.equal(
    removeSearchChipFromQuery('sort:frequent has:notes', 1),
    'has:notes'
  )
  assert.equal(
    removeSearchChipFromQuery('site:github.com tag:"design   system" "two   spaces"', 0),
    'tag:"design   system" "two   spaces"'
  )
  assert.equal(
    removeSearchChipFromQuery('-tag:react,vue has:notes', 0),
    '-tag:react,vue'
  )
  assert.equal(
    removeSearchChipFromQuery('-tag:react,vue has:notes', 1),
    '-tag:vue has:notes'
  )
})

test('buildSearchAutocompleteSource ignores orphan records, overridden AI tags, and stale AI tags after URL change', () => {
  const orphan = normalizeBookmarkTagRecord({
    bookmarkId: 'orphan',
    url: 'https://orphan.example/',
    title: 'Orphan',
    manualTags: ['幽灵标签'],
    tags: ['旧标签'],
    notes: '不应泄露',
    source: 'manual',
    updatedAt: 1
  })!
  const emptySource = buildSearchAutocompleteSource({
    bookmarks: [],
    folders: [],
    tagIndex: {
      version: 1,
      updatedAt: 1,
      records: { [orphan.bookmarkId]: orphan }
    }
  })
  assert.deepEqual(emptySource.tags, [])
  assert.deepEqual(emptySource.hasCounts, { notes: 0, tags: 0, highlights: 0, untagged: 0 })

  const manualOverride = normalizeBookmarkTagRecord({
    bookmarkId: '1',
    url: 'https://override.example/doc',
    title: 'Manual Override',
    manualTags: ['手动标签'],
    tags: ['被覆盖AI标签'],
    source: 'manual',
    updatedAt: 1
  })!
  const staleAi = normalizeBookmarkTagRecord({
    bookmarkId: '2',
    url: 'https://old.example/path',
    title: 'Stale AI',
    tags: ['过期AI标签'],
    source: 'ai',
    updatedAt: 1
  })!
  const freshAi = normalizeBookmarkTagRecord({
    bookmarkId: '3',
    url: 'https://same.example/doc',
    title: 'Fresh AI',
    tags: ['有效AI标签'],
    source: 'ai',
    updatedAt: 1
  })!
  const source = buildSearchAutocompleteSource({
    bookmarks: [
      { id: '1', url: 'https://override.example/doc', domain: 'override.example', parentId: 'f1' },
      { id: '2', url: 'https://new.example/path', domain: 'new.example', parentId: 'f1' },
      { id: '3', url: 'https://same.example/doc', domain: 'same.example', parentId: 'f1' }
    ],
    folders: [{ id: 'f1', title: '开发', path: '开发', count: 3 }],
    tagIndex: {
      version: 1,
      updatedAt: 1,
      records: {
        [manualOverride.bookmarkId]: manualOverride,
        [staleAi.bookmarkId]: staleAi,
        [freshAi.bookmarkId]: freshAi
      }
    }
  })
  assert.deepEqual(
    source.tags.map((entry) => entry.tag).sort(),
    ['手动标签', '有效AI标签'].sort()
  )
  assert.equal(source.hasCounts.tags, 2)
  assert.equal(source.hasCounts.untagged, 1)
})

test('search autocomplete suggests read-later for has:, -has:, and Chinese 状态:待读 prefixes', () => {
  const source = createSampleSource()
  const hasRead = getSearchAutocompleteSuggestions('has:read', 8, source)
  assert.equal(hasRead.items[0]?.label, 'has:read-later')
  assert.equal(hasRead.items[0]?.alias, '稍后阅读')

  const negRead = getSearchAutocompleteSuggestions('-has:read', 9, source)
  assert.equal(negRead.items[0]?.label, '-has:read-later')

  const zhWait = getSearchAutocompleteSuggestions('状态:待', 4, source)
  assert.equal(zhWait.items[0]?.label, '状态:read-later')
  assert.equal(zhWait.items[0]?.insertValue, 'read-later')

  const applied = applySearchAutocompleteItem('状态:待', zhWait.active!, zhWait.items[0]!)
  assert.equal(applied.nextQuery, '状态:read-later ')
})
