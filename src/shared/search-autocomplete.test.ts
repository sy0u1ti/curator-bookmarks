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

test('same-name folders keep their own context and complete to the matching branch', () => {
  const folders = [
    { id: '411', title: '归档', path: '书签栏 / 工作 / 归档' },
    { id: '421', title: '归档', path: '书签栏 / 个人 / 归档' },
    { id: '431', title: '文档', path: '书签栏 / 工作 / 文档' }
  ]
  const source = buildSearchAutocompleteSource({ folders })
  const bookmarks = [{ id: '4101', path: folders[0].path }, { id: '4201', path: folders[1].path }]
  const results = (query: string) => bookmarks.filter(item => matchesParsedSearchQuery(parseSearchQuery(query), { ...item, searchText: '' })).map(item => item.id)
  assert.deepEqual(results('in:归档'), ['4101', '4201'])
  for (const [index, alias] of ['工作', '个人'].entries()) {
    const query = 'in:归档'
    const { active, items } = getSearchAutocompleteSuggestions(query, query.length, source)
    const item = items.find(entry => entry.alias === alias)!
    assert.ok(item, 'Missing visible folder context: ' + alias)
    assert.equal(item.label, query)
    const selected = applySearchAutocompleteItem(query, active!, item)
    assert.deepEqual(results(selected.nextQuery), [bookmarks[index].id])
    assert.deepEqual(parseSearchQuery(selected.nextQuery).folderFilters, [folders[index].path])
    assert.equal(selected.nextCursor, selected.nextQuery.length)
  }
  const short = getSearchAutocompleteSuggestions('in:文', 4, source).items[0]
  assert.equal(short.insertValue, '文档')
  assert.equal(short.alias, undefined)
  const mid = 'site:example.test -folder:个人 keep'
  const cursor = mid.indexOf(' keep')
  const subset = getSearchAutocompleteSuggestions(mid, cursor, source, 1)
  const replacement = applySearchAutocompleteItem(mid, subset.active!, subset.items[0])
  assert.equal(replacement.nextQuery, 'site:example.test -folder:"书签栏 / 个人 / 归档" keep')
  assert.equal(replacement.nextCursor, replacement.nextQuery.indexOf('keep'))
  assert.deepEqual(results('-in:"书签栏 / 个人 / 归档"'), ['4101'])
})

test('folder context uses the whole source, not the visible matches or an identical text path', () => {
  const stem = '合作研究与资料收集阶段内部长期共用的项目名称'
  const parents = ['工作 计划', '个人 计划', '甲', '乙', '丙', '丁', '戊', '己']
  const folders = parents.map((parent, index) => ({ id: String(index), title: '归档', path: `书签栏 / ${stem} / ${parent} / 年度 / 归档` }))
  const source = buildSearchAutocompleteSource({ folders: [...folders, { ...folders[0], id: 'same-text' }] })
  const partial = '文件夹:个人'
  const filtered = getSearchAutocompleteSuggestions(partial, partial.length, source, 1)
  assert.equal(filtered.items[0].alias?.includes('个人 计划'), true)
  assert.equal(filtered.items[0].alias?.includes(stem), false)
  assert.deepEqual(parseSearchQuery(applySearchAutocompleteItem(partial, filtered.active!, filtered.items[0]).nextQuery).folderFilters, [folders[1].path])
  const limited = getSearchAutocompleteSuggestions('in:归档', 5, source, 1).items[0]
  assert.ok(limited.alias?.includes('工作 计划'))
  assert.equal(limited.insertValue, folders[0].path)
  const same = buildSearchAutocompleteSource({ folders: [folders[0], { ...folders[0], id: 'other' }] })
  assert.deepEqual(getSearchAutocompleteSuggestions('in:归档', 5, same).items.map(item => [item.alias, item.insertValue]), [[undefined, '归档'], [undefined, '归档']])
  const long = buildSearchAutocompleteSource({ folders: ['工作', '个人'].map((branch, index) => ({ id: String(index), title: '归档', path: `书签栏 / ${stem}${branch} / 归档` })) })
  const options = getSearchAutocompleteSuggestions('in:归档', 5, long).items
  for (const [index, branch] of ['工作', '个人'].entries()) {
    assert.ok(options[index].alias?.includes(branch))
    assert.ok(!options[index].alias?.includes(stem))
    assert.equal(options[index].insertValue, `书签栏 / ${stem}${branch} / 归档`)
  }
})

test('a qualified folder with punctuation keeps the actual path, not the display abbreviation', () => {
  const parents = ['很长的跨区研究访问材料共同前缀😀 "项目"', '很长的跨区研究访问材料共同前缀😁 "项目"']
  const folders = parents.map((parent, index) => ({ id: String(index), title: '资料', path: `书签栏 / ${parent} / 资料` }))
  const source = buildSearchAutocompleteSource({ folders })
  const { active, items } = getSearchAutocompleteSuggestions('-folder:资料', undefined, source)
  for (const [index, item] of items.entries()) {
    assert.ok(item.alias?.includes(index === 0 ? '😀' : '😁'))
    const query = applySearchAutocompleteItem('-folder:资料', active!, item).nextQuery
    assert.deepEqual(parseSearchQuery(query).excludedFolderFilters, [folders[index].path])
  }
})

test('multiple shared runs do not push the distinguishing letters to the end of a long folder hint', () => {
  const project = '大型联合项目资料归档', stage = '阶段项目共享文件资料'
  const parents = [project + '甲' + stage + '工作', project + '甲' + stage + '个人', project + '乙']
  const folders = parents.map((parent, index) => ({ id: String(index), title: '归档', path: '书签栏 / ' + parent + ' / 归档' }))
  const source = buildSearchAutocompleteSource({ folders })
  const { items } = getSearchAutocompleteSuggestions('in:归档', undefined, source)
  for (const [index, word] of ['工作', '个人', '乙'].entries()) {
    const hint = items[index].alias || ''
    assert.ok([...hint].slice(0, 12).join('').includes(word), 'Hidden distinguishing text: ' + hint)
    assert.equal(items[index].insertValue, folders[index].path)
  }
})

test('crowded folder names keep distinct visible excerpts even when more than six share the same ending', () => {
  const count = 24, ending = '共同尾部'.repeat(5)
  const parents = ['甲'.repeat(count) + ending, ...Array.from({ length: count }, (_, index) => '甲'.repeat(index) + '乙' + '甲'.repeat(count - index - 1) + ending)]
  const folders = parents.map((parent, index) => ({ id: String(index), title: '归档', path: '书签栏 / ' + parent + ' / 归档' }))
  const source = buildSearchAutocompleteSource({ folders })
  const hints = getSearchAutocompleteSuggestions('in:归档', undefined, source, folders.length).items.map(item => item.alias!)
  assert.equal(new Set(hints.map(hint => [...hint].slice(0, 12).join(''))).size, parents.length)
  assert.ok(hints.every(hint => [...hint].length <= 12))
  assert.ok(hints.slice(1).every(hint => hint.includes('乙')))
})

test('an unquotable ancestor does not discard a representable, branch-specific folder suffix', () => {
  const root = '书签栏 / 共用资料"\'”’'
  const folders = ['工作', '个人'].map((branch, index) => ({ id: ['4101', '4201'][index], title: '归档', path: root + ' / ' + branch + ' / 归档' }))
  const source = buildSearchAutocompleteSource({ folders })
  for (const prefix of ['in:', '-folder:']) {
    const query = prefix + '归档'
    const { active, items } = getSearchAutocompleteSuggestions(query, undefined, source)
    for (const [index, branch] of ['工作', '个人'].entries()) {
      const item = items[index]
      assert.equal(item.insertValue, branch + ' / 归档')
      assert.equal(item.alias, branch)
      const applied = applySearchAutocompleteItem(query, active!, item)
      assert.equal(applied.nextQuery, prefix + '"' + branch + ' / 归档" ')
      const parsed = parseSearchQuery(applied.nextQuery)
      assert.deepEqual(folders.filter(folder => matchesParsedSearchQuery(parsed, { searchText: '', path: folder.path })).map(folder => folder.id),
        [folders[prefix.startsWith('-') ? 1 - index : index].id])
    }
  }
})

test('a fallback path cannot leak matches outside the branch, including differently named folders', () => {
  const root = '库 / 共用"\'”’', work = root + ' / 工作 / 归档', personal = root + ' / 个人 / 归档'
  const folders = [
    { id: 'work', title: '归档', path: work }, { id: 'personal', title: '归档', path: personal },
    { id: 'outside', title: '归档备查', path: '库 / 旧工作 / 归档备查' },
    { id: 'inside', title: '子目录', path: work + ' / 子目录' }
  ]
  const { active, items } = getSearchAutocompleteSuggestions('in:归档', undefined, buildSearchAutocompleteSource({ folders }))
  const selected = items.find(item => item.id === 'folder:work')!
  const filter = parseSearchQuery(applySearchAutocompleteItem('in:归档', active!, selected).nextQuery)
  assert.deepEqual(folders.filter(folder => matchesParsedSearchQuery(filter, { searchText: '', path: folder.path })).map(folder => folder.id), ['work', 'inside'])
})

test('folder quoting preserves a literal word after spaces and does not claim an ambiguous suffix', () => {
  const quotes = '"\'”’', title = '收藏' + quotes
  const folders = ['工作', '个人'].map((parent, index) => ({ id: String(index), title, path: '库 / ' + parent + ' / ' + title }))
  const query = 'folder:收藏', source = buildSearchAutocompleteSource({ folders })
  const result = getSearchAutocompleteSuggestions(query, undefined, source)
  for (const [index, item] of result.items.entries()) {
    assert.equal(item.insertValue, folders[index].path)
    assert.deepEqual(parseSearchQuery(applySearchAutocompleteItem(query, result.active!, item).nextQuery).folderFilters, [folders[index].path])
  }
  const ambiguous = buildSearchAutocompleteSource({ folders: ['甲', '乙'].map((parent, index) => ({
    id: String(index), title: '归档', path: parent + ' / ' + quotes + ' / 共同 / 归档'
  })) })
  assert.ok(getSearchAutocompleteSuggestions('in:归档', undefined, ambiguous).items.every(item => !item.alias && item.insertValue === '归档'))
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

test('search autocomplete supports pinyin initials/full, diacritic folding, and multi-word acronyms', () => {
  const source = buildSearchAutocompleteSource({
    bookmarks: [
      { id: 'b1', url: 'https://react.dev/learn', parentId: 'f1' },
      { id: 'b2', url: 'https://github.com/facebook/react', parentId: 'f2' }
    ],
    folders: [
      { id: 'f1', title: '前端 开发', path: '书签栏 / 前端 开发', count: 1 },
      { id: 'f2', title: '开源项目', path: '书签栏 / 开源项目', count: 2 },
      { id: 'f3', title: 'Café Résumé', path: '书签栏 / Café Résumé', count: 1 }
    ],
    tagIndex: {
      version: 1,
      updatedAt: 1,
      records: {
        b1: normalizeBookmarkTagRecord({
          bookmarkId: 'b1',
          url: 'https://react.dev/learn',
          title: 'React',
          path: '书签栏 / 前端 开发',
          manualTags: ['前端工具', 'café', 'React Native'],
          tags: [],
          source: 'manual',
          updatedAt: 1
        })!
      }
    }
  })

  // Pinyin initials & full pinyin for tags
  const tagInitials = getSearchAutocompleteSuggestions('#qdgj', 5, source)
  assert.equal(tagInitials.items[0]?.insertValue, '前端工具')
  assert.equal(tagInitials.items[0]?.highlightTerm, '前端工具')

  // Diacritic folding for tags and folders
  const tagCafe = getSearchAutocompleteSuggestions('#cafe', 5, source)
  assert.equal(tagCafe.items[0]?.insertValue, 'café')
  const folderResume = getSearchAutocompleteSuggestions('in:resume', 9, source)
  assert.equal(folderResume.items[0]?.insertValue, 'Café Résumé')

  // Pinyin initials for folders
  const folderPinyin = getSearchAutocompleteSuggestions('in:kyxm', 7, source)
  assert.equal(folderPinyin.items[0]?.insertValue, '开源项目')
  assert.equal(folderPinyin.items[0]?.highlightTerm, '开源项目')

  // Pinyin initials for Chinese enum aliases
  const hasPinyin = getSearchAutocompleteSuggestions('has:shyd', 8, source)
  assert.equal(hasPinyin.items[0]?.insertValue, 'read-later')
  assert.equal(hasPinyin.items[0]?.highlightTerm, '稍后阅读')

  // Multi-word acronym matching (rn -> React Native, rl -> read-later)
  const tagAcronym = getSearchAutocompleteSuggestions('#rn', 3, source)
  assert.equal(tagAcronym.items[0]?.insertValue, 'React Native')
  const hasAcronym = getSearchAutocompleteSuggestions('has:rl', 6, source)
  assert.equal(hasAcronym.items[0]?.insertValue, 'read-later')
})
