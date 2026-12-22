import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { createSearchBenchmarkRecords, SEARCH_BENCHMARK_QUERIES } from './search-benchmark-fixture.mjs'

const source = await readFile(new URL('./search.ts', import.meta.url), 'utf8')
const bundle = await build({
  stdin: {
    contents: `${source}
export function exhaustiveSearch(query, bookmarks, limit = 20) {
  return searchCandidatesWithLimit(bookmarks, parsePopupSearchQuery(query), limit);
}
export { buildPinyinTokensSync, enrichPinyinTokensCooperatively, getPinyinHighlightTerms } from '../shared/search/pinyin.js';
export { buildPopupSearchRowPresentation } from './popup-row-presentation.js';
export { enrichLightPopupSearchIndexWithPinyin } from './search-index.js';
export function recoveredCacheStats(bookmarks) {
  const index = accelerationIndexes.get(bookmarks);
  return { entries: index.recoveredTermCache.size, postings: index.recoveredPostingCount };
}
`,
    resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'ts'
  },
  bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent'
})
const engine = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`)
const ids = results => results.map(result => result.id)
const rows = results => results.map(({ id, score }) => ({ id, score }))
const record = (id, title, url = `https://example.invalid/${id}`, path = 'Library') => ({
  ...createSearchBenchmarkRecords(1)[0], id, title, normalizedTitle: title.toLowerCase(),
  url, normalizedUrl: url.replace(/^https?:\/\//, '').toLowerCase(),
  domain: new URL(url).hostname, path, dateAdded: 1700000000000
})
const index = records => records.map(bookmark => engine.indexBookmarkForSearch(bookmark))
let assertions = 0
function equal(actual, expected, message) {
  assertions++
  assert.deepEqual(actual, expected, message)
}

// Compare index retrieval and its pruning to an exhaustive scorer. This catches
// candidate loss independently of the ranking implementation.
const large = index(createSearchBenchmarkRecords(10000))
engine.warmSearchAcceleration(large)
for (const query of [...SEARCH_BENCHMARK_QUERIES, 'react api -前端', 'recent rust', 'folder:python api', 'site:react.example.org', 'recent']) {
  equal(rows(engine.searchBookmarks(query, large)), rows(engine.exhaustiveSearch(query, large)), `indexed/exhaustive: ${query}`)
  equal(rows(await engine.searchBookmarksCooperatively(query, large, { isActive: () => true })),
    rows(engine.searchBookmarks(query, large)), `cooperative: ${query}`)
  const batch = engine.searchBookmarksFirstBatch(query, large)
  equal(batch.complete, true, `prepared first batch is final: ${query}`)
  equal(rows(batch.results), rows(engine.searchBookmarks(query, large)), `first batch: ${query}`)
}

const tail = index(Array.from({ length: 12000 }, (_, position) =>
  record(`tail-${position}`, position === 11999 ? 'Reference Manual' : `Reference Manual supplemental ${position}`)))
engine.warmSearchAcceleration(tail)
equal(engine.searchBookmarks('reference manual', tail)[0]?.id, 'tail-11999', 'best match after 8000 must survive')
equal(rows(engine.searchBookmarksTopK('reference manual', tail, 12, 18)),
  rows(engine.exhaustiveSearch('reference manual', tail, 30)).slice(18, 30), 'pagination must use the same complete ranking')

const cases = index([
  record('exact', 'React'),
  record('prefix', 'React documentation'),
  record('substring', 'Preact resources'),
  record('punctuation', 'React.js reference'),
  record('compact', 'ReactJS reference'),
  record('typo', 'TypeScript Handbook', 'https://typescriptlang.org/'),
  record('cjk', '前端开发工具'),
  record('unicode', 'Résumé café 日本語 검색'),
  record('site', 'React guides', 'https://docs.github.com/en'),
  record('bad-host', 'React guides', 'https://notgithub.com/en'),
  record('url-only', 'React guides', 'https://example.invalid/?source=github.com'),
  record('grams-only', 'abc xxx bcd xxx cde xxx def'),
  ...createSearchBenchmarkRecords(200).map(item => ({ ...item, id: `filler-${item.id}` }))
])
engine.warmSearchAcceleration(cases)
equal(engine.searchBookmarks('react', cases)[0]?.id, 'exact', 'exact title beats prefix, substring and metadata')
equal(engine.searchBookmarks('Ｒｅａｃｔ', cases)[0]?.id, 'exact', 'fullwidth Latin input')
equal(ids(engine.searchBookmarks('"react.js"', cases)), ['punctuation'], 'quoted punctuation stays literal')
equal(ids(engine.searchBookmarks('site:github.com react', cases)), ['site'], 'hostname boundary filtering')
assert.ok(ids(engine.searchBookmarks('url:github.com react', cases)).includes('url-only'))
equal(ids(engine.searchBookmarks('abcdef', cases)), [], 'gram co-occurrence is not a substring match')
equal(ids(engine.searchBookmarks('résumé', cases)), ['unicode'], 'accented Latin')
equal(ids(engine.searchBookmarks('검색', cases)), ['unicode'], 'Unicode beyond the original compact character range')
for (const query of ['typscript', 'ytpescript']) {
  equal(engine.searchBookmarks(query, cases)[0]?.normalizedTitle.includes('typescript'), true, `spelling recovery: ${query}`)
}
for (const query of ['typescript handbook', 'typscript handbook']) {
  equal(engine.searchBookmarks(query, cases)[0]?.id, 'typo', `spelling and term coverage: ${query}`)
}
equal(ids(engine.searchBookmarks('"typscript"', cases)), [], 'quoted misspellings must not expand')
equal(ids(engine.searchBookmarks('typescript zqxvnonexistent', cases)), [], 'all requested terms are required')
equal(ids(engine.searchBookmarks('site:github.com typscript', cases)), [], 'typo recovery cannot escape filters')
assert.ok(!ids(engine.searchBookmarks('typscript -handbook', cases)).includes('typo'), 'typo recovery preserves exclusions')

// A real navigation query: corroborating title + hostname evidence must count,
// even when a title-only discussion was saved more recently.
const relevanceRecords = [
  { ...record('any-discussion', 'Any牌路由器使用指南!', 'https://linux.do/t/topic/1779614'), dateAdded: 1800000000000 },
  record('any-home', 'Any Router', 'https://anyrouter.top/'),
  { ...record('any-url-path', 'Any Router', 'https://reference.invalid/any/any'), dateAdded: 1800000000001 },
  { ...record('any-host-infix', 'Any Router', 'https://manytools.invalid/'), dateAdded: 1800000000002 },
  record('any-host-label', 'Any Router', 'https://docs.anyrouter.top/'),
  record('any-word', 'Any handbook'),
  { ...record('any-word-prefix', 'Anything handbook'), dateAdded: 1800000000003 },
  record('identity-split', 'Router dashboard', 'https://anyrouter.top/'),
  { ...record('context-split', 'Router dashboard', 'https://dashboard.invalid/', 'Library / Any'), dateAdded: 1800000000004 },
  ...createSearchBenchmarkRecords(1300).map(item => ({ ...item, id: `relevance-filler-${item.id}` }))
]
const relevanceCorpus = index(relevanceRecords)
for (const warm of [false, true]) {
  if (warm) engine.warmSearchAcceleration(relevanceCorpus)
  for (const query of ['any', 'ANY', 'ａｎｙ', 'any router', 'router any', 'any any', 'site:anyrouter.top any', '"any"']) {
    const results = engine.searchBookmarks(query, relevanceCorpus)
    equal(results[0]?.id, 'any-home', `title + hostname corroboration: ${query}, warm=${warm}`)
    equal(rows(results), rows(engine.exhaustiveSearch(query, relevanceCorpus)), `corroboration exhaustive: ${query}`)
    equal(rows(await engine.searchBookmarksCooperatively(query, relevanceCorpus, {
      isActive: () => true, yieldWork: () => Promise.resolve()
    })), rows(results), `corroboration cooperative: ${query}`)
    const batch = engine.searchBookmarksFirstBatch(query, relevanceCorpus)
    if (batch.complete) equal(rows(batch.results), rows(results), `corroboration complete first batch: ${query}`)
  }
  const resultIds = ids(engine.searchBookmarks('any', relevanceCorpus))
  assert.ok(resultIds.indexOf('any-host-label') < resultIds.indexOf('any-host-infix'), 'hostname labels beat accidental infixes')
  assert.ok(resultIds.indexOf('any-word') < resultIds.indexOf('any-word-prefix'), 'whole-word prefixes beat partial words, independent of recency')
  const splitIds = ids(engine.searchBookmarks('any router dashboard', relevanceCorpus))
  assert.ok(splitIds.indexOf('identity-split') >= 0 && splitIds.indexOf('identity-split') < splitIds.indexOf('context-split'),
    'all terms covered by title and host beat title + incidental folder coverage')
  equal(ids(engine.searchBookmarks('any router qzxvnonexistent', relevanceCorpus)), [], 'corroboration cannot waive a missing term')
}
equal(rows(engine.searchBookmarks('any any', relevanceCorpus)), rows(engine.searchBookmarks('any', relevanceCorpus)),
  'repeating a query term must not multiply its evidence')
const brandReasons = engine.searchBookmarks('any', relevanceCorpus)[0].matchReasons
assert.equal(brandReasons.filter(reason => reason.startsWith('命中：标题 ')).length, 1, 'title explanations must not repeat')
assert.ok(brandReasons.some(reason => reason.startsWith('命中：站点 ')), 'the corroborating hostname must be explained')
const pathReasons = engine.searchBookmarks('any', relevanceCorpus).find(result => result.id === 'any-url-path').matchReasons
assert.ok(!pathReasons.some(reason => reason.startsWith('命中：站点 ')), 'a URL path is not hostname evidence')

const exactAndRepeated = [
  engine.indexBookmarkForSearch(record('any-exact', 'Any')),
  engine.indexBookmarkForSearch(record('any-dual', 'Any Router', 'https://anyrouter.top/')),
  engine.indexBookmarkForSearch(record('any-tags', 'Any Router'), {
    aliases: ['any', 'any', 'Any'], tags: Array(80).fill('any'), topics: Array(80).fill('any')
  }),
  engine.indexBookmarkForSearch(record('any-plain', 'Any Router')),
  engine.indexBookmarkForSearch(record('any-copy', 'Any Router', 'https://anyrouter.top/', 'Second folder'))
]
equal(engine.searchBookmarks('any', exactAndRepeated)[0]?.id, 'any-exact', 'corroboration is bounded below an exact title')
const repeatedResults = engine.searchBookmarks('any', exactAndRepeated)
equal(repeatedResults.find(result => result.id === 'any-tags').score, repeatedResults.find(result => result.id === 'any-plain').score,
  'repeated tags do not manufacture independent evidence')
equal(new Set(ids(repeatedResults)).size, repeatedResults.length, 'one result per bookmark, not per matching field')
assert.ok(ids(repeatedResults).includes('any-dual') && ids(repeatedResults).includes('any-copy'),
  'separately saved bookmarks retain their folder identities, even at the same URL')

const corroboratedTail = index([
  ...Array.from({ length: 9000 }, (_, position) => ({
    ...record(`any-early-${position}`, `Any Router guide ${position}`, `https://discussion.invalid/${position}`),
    dateAdded: 1800000000000 + position
  })),
  record('any-late-host', 'Any Router', 'https://anyrouter.top/')
])
equal(engine.searchBookmarks('any', corroboratedTail)[0]?.id, 'any-late-host', 'cold ranking finds older corroborated tail candidates')
engine.warmSearchAcceleration(corroboratedTail)
for (const query of ['any', 'any r', 'router any', '"any"', 'any -impossible']) {
  const expected = engine.exhaustiveSearch(query, corroboratedTail, 45)
  equal(engine.searchBookmarks(query, corroboratedTail)[0]?.id, 'any-late-host', `prefix cache retains corroboration: ${query}`)
  equal(rows(engine.searchBookmarksTopK(query, corroboratedTail, 25, 20)), rows(expected).slice(20, 45),
    `corroboration pagination: ${query}`)
  equal(rows(engine.searchBookmarks(query, corroboratedTail)), rows(expected).slice(0, 20), `corroboration tail pruning: ${query}`)
}

const ordinaryNames = index([
  record('new-title', 'New'), record('new-york', 'New York'), record('york-only', 'York'),
  record('new-tab', 'New Tab'), record('tab-only', 'Tab')
])
for (const [query, expected] of [['new', 'new-title'], ['new york', 'new-york'], ['new tab', 'new-tab']]) {
  equal(engine.searchBookmarks(query, ordinaryNames)[0]?.id, expected, `ordinary name is not a sort directive: ${query}`)
}

const occurrenceQuality = index([
  record('best-occurrence', 'Company any reference'),
  { ...record('later-occurrence', 'Resource any reference'), dateAdded: 1800000000000 }
])
equal(engine.searchBookmarks('any', occurrenceQuality)[0]?.id, 'best-occurrence',
  'a weak earlier substring cannot hide a better whole-word occurrence')
const literalFieldQuality = index([
  record('literal-title', 'React.js reference'),
  { ...record('literal-url-compact-title', 'ReactJS', 'https://reference.invalid/react.js'), dateAdded: 1800000000000 }
])
equal(engine.searchBookmarks('"react.js"', literalFieldQuality)[0]?.id, 'literal-title',
  'a literal URL match cannot manufacture an exact compact-title match')
const urlQuality = index([
  record('url-home', 'Portal', 'https://anyrouter.top/'),
  { ...record('url-child', 'Guide', 'https://anyrouter.top/guide'), dateAdded: 1800000000000 },
  record('url-compact', 'Example resource', 'https://reference.invalid/react.js')
])
for (const query of ['https://anyrouter.top/', 'anyrouter.top/']) {
  equal(engine.searchBookmarks(query, urlQuality)[0]?.id, 'url-home', 'a pasted URL prefers that page, not newer pages on the host')
}
const compactUrlResult = engine.searchBookmarks('reactjs', urlQuality)[0]
equal(compactUrlResult?.id, 'url-compact', 'compact URL recall is retained')
assert.ok(compactUrlResult.matchReasons.some(reason => reason.startsWith('命中：网址 ')), 'compact URL matches are not mislabeled as page content')
assert.ok(!engine.searchBookmarks('/any', urlQuality).some(result =>
  result.matchReasons.some(reason => reason.startsWith('命中：站点 '))), 'a URL path fragment cannot masquerade as hostname evidence')

await engine.enrichLightPopupSearchIndexWithPinyin(cases, { yieldWork: () => Promise.resolve() })
engine.warmSearchAcceleration(cases)
equal(engine.searchBookmarks('qianduankaifagongju', cases)[0]?.id, 'cjk', 'full pinyin')
assert.ok(ids(engine.searchBookmarks('qdkf', cases)).includes('cjk'), 'pinyin initials')

const literalPinyin = index([
  record('literal-card', '卡网'), record('literal-letters', 'kawang manual'),
  record('literal-any', 'Any Router', 'https://anyrouter.top/', 'Library / 卡网'),
  record('incidental-initials', '爱你呀'),
  ...createSearchBenchmarkRecords(100).map(item => ({ ...item, id: `literal-filler-${item.id}` }))
])
const literalBefore = rows(engine.searchBookmarks('"kawang"', literalPinyin))
const exclusionBefore = rows(engine.searchBookmarks('"any" -kw', literalPinyin))
await engine.enrichLightPopupSearchIndexWithPinyin(literalPinyin, { yieldWork: () => Promise.resolve() })
for (const warm of [false, true]) {
  if (warm) engine.warmSearchAcceleration(literalPinyin)
  equal(rows(engine.searchBookmarks('"kawang"', literalPinyin)), literalBefore, 'quoted original text never expands to generated pinyin')
  equal(ids(engine.searchBookmarks('"kw"', literalPinyin)), [], 'quoted text never matches generated initials')
  equal(rows(engine.searchBookmarks('"any" -kw', literalPinyin)), exclusionBefore, 'hidden pinyin cannot make literal exclusions remove bookmarks')
  equal(engine.searchBookmarks('any', literalPinyin)[0]?.id, 'literal-any', 'literal title + host beats incidental exact initials')
  equal(engine.searchBookmarks('ainiya', literalPinyin)[0]?.id, 'incidental-initials', 'full pinyin remains a strong title match')
}

const replacement = engine.indexBookmarkForSearch(record('cjk', 'Changed nebula title'))
Object.assign(cases.find(bookmark => bookmark.id === 'cjk'), replacement)
engine.invalidateSearchAccelerationForBookmarks(cases)
engine.warmSearchAcceleration(cases)
equal(ids(engine.searchBookmarks('"前端开发工具"', cases)), [], 'mutated title removes old postings')
equal(ids(engine.exhaustiveSearch('"前端开发工具"', cases)), [], 'renaming also discards the pre-pinyin literal text in a cold scan')
equal(engine.searchBookmarks('nebula', cases)[0]?.id, 'cjk', 'mutated title gains new postings')

// Pinyin is syllable-aware evidence, not an arbitrary substring of Latin text.
// Check recall and presentation: hiding a bad mark alone would still let 素材
// occupy the limited result slots for "ai".
const pinyinBoundaries = [
  engine.indexBookmarkForSearch(record('ai-sdk', 'AI SDK', 'https://ai-sdk.dev/', '书签栏 / 素材')),
  engine.indexBookmarkForSearch(record('ai-love', '爱', 'https://love.invalid/', '书签栏 / 阅读')),
  engine.indexBookmarkForSearch(record('ai-folder', '文档', 'https://docs.invalid/', '书签栏 / 爱好')),
  engine.indexBookmarkForSearch(record('ai-meta', '工具', 'https://tools.invalid/'), { manualTags: ['爱好'] }),
  engine.indexBookmarkForSearch(record('bad-title', '素材', 'https://assets.invalid/', '书签栏 / 图片')),
  engine.indexBookmarkForSearch(record('bad-folder', '文档', 'https://docs.invalid/2', '书签栏 / 素材')),
  engine.indexBookmarkForSearch(record('bad-tag', '文档', 'https://docs.invalid/3'), { manualTags: ['素材'] }),
  engine.indexBookmarkForSearch(record('bad-alias', '文档', 'https://docs.invalid/4'), { aliases: ['开源'] }),
  engine.indexBookmarkForSearch(record('valid-infix', '常用卡网收藏', 'https://cards.invalid/')),
  ...index(Array.from({ length: 1300 }, (_, n) => record(`boundary-fill-${n}`, `参考 ${n}`, `https://neutral.invalid/${n}`, '资料')))
]
await engine.enrichLightPopupSearchIndexWithPinyin(pinyinBoundaries, { yieldWork: () => Promise.resolve() })
for (const warm of [false, true]) {
  if (warm) engine.warmSearchAcceleration(pinyinBoundaries)
  for (const query of ['ai', 'AI', 'ai sdk', 'folder:素材 ai', '"ai"', 'ai -sdk', 'cai', 'sucai', 'kaw', 'kw', 'wang', 'sc']) {
    const results = engine.searchBookmarks(query, pinyinBoundaries)
    equal(rows(results), rows(engine.exhaustiveSearch(query, pinyinBoundaries)), `syllable boundary index/scan: ${query}, warm=${warm}`)
    equal(rows(await engine.searchBookmarksCooperatively(query, pinyinBoundaries, { isActive: () => true })), rows(results), `syllable boundary cooperative: ${query}`)
    const batch = engine.searchBookmarksFirstBatch(query, pinyinBoundaries)
    assert.ok(!batch.results.some(result => query.toLowerCase() === 'ai' && result.id.startsWith('bad-')), 'provisional batches also reject syllable tails')
    if (batch.complete) equal(rows(batch.results), rows(results), `syllable boundary first batch: ${query}`)
  }
  equal(ids(engine.searchBookmarks('ai', pinyinBoundaries)).sort(), ['ai-sdk', 'ai-love', 'ai-folder', 'ai-meta'].sort(), 'ai matches AI or 爱, not the suffix of cai/kai')
  equal(ids(engine.searchBookmarks('"ai"', pinyinBoundaries)), ['ai-sdk'], 'quoted ai remains literal')
  for (const query of ['kaw', 'kw', 'wang']) assert.ok(ids(engine.searchBookmarks(query, pinyinBoundaries)).includes('valid-infix'), `${query}: a later complete syllable boundary is searchable`)
  assert.ok(ids(engine.searchBookmarks('cai', pinyinBoundaries)).includes('bad-title'), 'cai still finds 材 at the second syllable')
}
for (const [text, query, expected] of [
  ['素材', 'ai', []], ['开源', 'ai', []], ['素材', 'cai', ['材']], ['素材', 'sc', ['素材']],
  ['爱好', 'ai', ['爱']], ['常用卡网', 'kaw', ['卡网']], ['卡网', 'wang', ['网']],
  ['卡㐀网', 'kaw', []], ['卡㐀网', 'kw', []], ['素材', 'a', []]
]) equal(engine.getPinyinHighlightTerms(text, query), expected, `${query}: highlights obey the same boundaries in ${text}`)

const sdkMatch = engine.searchBookmarks('ai', pinyinBoundaries).find(result => result.id === 'ai-sdk')
const sdkPresentation = engine.buildPopupSearchRowPresentation({ ...sdkMatch, query: 'ai' })
equal(sdkPresentation.titleTerms, ['ai'], 'highlight the literal AI title')
equal(sdkPresentation.folderTerms, [], 'the 素材 folder is not matching evidence for AI SDK')
equal(sdkPresentation.reasonTokens, [], 'no replacement badge for a non-matching folder')
const explicitTitle = engine.buildPopupSearchRowPresentation({
  ...sdkMatch, path: '书签栏 / 爱好', query: 'ai', matchReasons: ['命中：标题 ai', '命中：站点 ai-sdk.dev'], matchEvidence: undefined
})
equal(explicitTitle.folderTerms, [], 'do not invent pinyin evidence for a field the scorer did not use')
const quotedTitle = engine.buildPopupSearchRowPresentation({
  ...sdkMatch, title: 'AI 爱好', path: '书签栏 / 爱好', query: 'ai', literalTerms: ['ai'], matchReasons: ['命中：标题 ai'], matchEvidence: undefined
})
equal(quotedTitle.titleTerms, ['ai'], 'quoted queries do not add pinyin highlights alongside literal title text')
const multiTerm = engine.indexBookmarkForSearch(record('multi-term', 'AI SDK', 'https://ai-sdk.dev/', '素材 / 爱好'))
await engine.enrichPinyinTokensCooperatively([multiTerm])
const multiTermResult = engine.searchBookmarks('ai hao', [multiTerm])[0]
assert.ok(multiTermResult.matchEvidence.some(item => item.field === '文件夹拼音' && item.term === 'hao'))
const multiTermView = engine.buildPopupSearchRowPresentation({ ...multiTermResult, query: 'ai hao' })
equal(multiTermView.folderTerms, ['好'], 'a folder-pinyin match for hao must not turn literal ai into an extra 爱 highlight')
const twoPinyinTerms = engine.indexBookmarkForSearch(record('two-pinyin', '卡网素材', 'https://cards.invalid/'))
await engine.enrichPinyinTokensCooperatively([twoPinyinTerms])
const twoPinyinResult = engine.searchBookmarks('kaw cai', [twoPinyinTerms])[0]
equal(twoPinyinResult.matchEvidence.filter(item => item.field === '标题拼音').map(item => item.term), ['kaw', 'cai'], 'keep all field/term evidence before human-readable reason deduplication')
equal(engine.buildPopupSearchRowPresentation({ ...twoPinyinResult, query: 'kaw cai' }).titleTerms, ['卡网', '材'], 'each real pinyin term is highlighted even if explanations share a label')

// The title match must beat newer siblings whose only match is the folder.
const cardBookmarks = index([
  ...Array.from({ length: 1300 }, (_, position) => ({
    ...record(`card-shop-${position}`, `小铺 ${position}`, `https://shop.invalid/${position}`, '书签栏 / 市场 / 卡网'),
    dateAdded: 1800000000000 + position
  })),
  record('card-price', '卡网订阅比价 | PriceAI', 'https://priceai.cc/channels', '书签栏 / 市场 / 卡网'),
  record('card-title-only', '卡网大全', 'https://catalog.invalid/', '书签栏 / 资源'),
  record('card-exact', '卡网', 'https://cards.invalid/', '书签栏 / 资源'),
  record('card-infix', '常用卡网收藏', 'https://collected.invalid/', '书签栏 / 市场 / 卡网')
])
await engine.enrichLightPopupSearchIndexWithPinyin(cardBookmarks, { yieldWork: () => Promise.resolve() })
for (const warm of [false, true]) {
  if (warm) engine.warmSearchAcceleration(cardBookmarks)
  for (const query of ['kawang', 'kaw', 'kw']) {
    const results = engine.searchBookmarks(query, cardBookmarks)
    equal(results[0]?.id, 'card-exact', `exact pinyin title first (${query}, warm=${warm})`)
    assert.ok(ids(results).indexOf('card-price') > 0 && ids(results).indexOf('card-price') < 3,
      `PriceAI title must precede folder-only matches (${query}, warm=${warm})`)
    equal(results[3]?.id, 'card-infix', 'title infix pinyin also beats an exact folder pinyin match')
    equal(rows(results), rows(engine.exhaustiveSearch(query, cardBookmarks)), `pinyin source ranking/exhaustive: ${query}`)
    equal(rows(await engine.searchBookmarksCooperatively(query, cardBookmarks, { isActive: () => true })),
      rows(results), `pinyin source cooperative: ${query}`)
  }
  const scoped = engine.searchBookmarks('folder:卡网 kawang', cardBookmarks)
  equal(scoped[0]?.id, 'card-price', 'folder filters keep the title match above its siblings')
}
const cardResults = engine.searchBookmarks('kawang', cardBookmarks)
assert.ok(cardResults.find(row => row.id === 'card-price').matchReasons.some(reason => reason.startsWith('命中：标题拼音')))
assert.ok(cardResults.find(row => row.id.startsWith('card-shop-')).matchReasons.some(reason => reason.startsWith('命中：文件夹拼音')))
assert.ok(!cardResults.find(row => row.id.startsWith('card-shop-')).matchReasons.some(reason => reason.startsWith('命中：标题拼音')))

// The raw-title prefix shortcut must still consider a Chinese exact title.
const mixedTitleScripts = index([
  ...Array.from({ length: 1300 }, (_, position) => ({
    ...record(`latin-prefix-${position}`, `kawang store ${position}`), dateAdded: 1800000000000 + position
  })),
  record('han-title', '卡网')
])
await engine.enrichLightPopupSearchIndexWithPinyin(mixedTitleScripts, { yieldWork: () => Promise.resolve() })
engine.warmSearchAcceleration(mixedTitleScripts)
equal(engine.searchBookmarks('kawang', mixedTitleScripts)[0]?.id, 'han-title', 'Chinese exact title survives Latin-prefix shortcut')
equal(rows(engine.searchBookmarks('kawang', mixedTitleScripts)), rows(engine.exhaustiveSearch('kawang', mixedTitleScripts)), 'mixed-script shortcut is lossless')

const fuzzyRecords = [
  record('cards', '卡网订阅比价 | PriceAI', 'https://priceai.cc/channels', '书签栏 / 市场 / 卡网'),
  record('editor', 'Visual Studio Code', 'https://code.visualstudio.com/', 'Tools'),
  record('typescript', 'TypeScript Handbook', 'https://typescriptlang.org/docs/'),
  record('react-guide', 'React Documentation', 'https://react.dev/learn'),
  record('docker-guide', 'Docker installation', 'https://docs.docker.com/'),
  record('frontend', '前端开发性能优化指南'),
  record('home', '我爱我家'),
  record('search-engine', '搜索引擎使用指南'),
  record('weak-path', 'Unrelated store', 'https://store.invalid/', '卡网比价 / kawagn / vscode / typscript'),
  ...createSearchBenchmarkRecords(1300).map(item => ({ ...item, id: `fuzzy-filler-${item.id}` }))
]
const fuzzyCorpus = index(fuzzyRecords)
await engine.enrichLightPopupSearchIndexWithPinyin(fuzzyCorpus, { yieldWork: () => Promise.resolve() })
const fuzzyCases = [
  ['卡网比价', 'cards'], ['比价卡网', 'cards'], ['卡网价', 'cards'],
  ['kawagn', 'cards'], ['kw 订阅', 'cards'], ['kw bj', 'cards'], ['价 卡网', 'cards'],
  ['vscode', 'editor'], ['vsc', 'editor'], ['studio visual', 'editor'],
  ['typscript handbook', 'typescript'], ['typsc handbook', 'typescript'],
  ['raect doc', 'react-guide'], ['dokcer insta', 'docker-guide'],
  ['前端优化', 'frontend'], ['优化前端', 'frontend'], ['前端性能指南', 'frontend'],
  ['我爱我家', 'home'], ['帮我找一下 我爱我家', 'home'], ['搜索引擎', 'search-engine'],
  ['site:priceai.cc 卡网比价', 'cards']
]
for (const warm of [false, true]) {
  if (warm) engine.warmSearchAcceleration(fuzzyCorpus)
  for (const [query, target] of fuzzyCases) {
    const results = engine.searchBookmarks(query, fuzzyCorpus)
    equal(results[0]?.id, target, `fuzzy intent: ${query}, warm=${warm}`)
    equal(rows(results), rows(engine.exhaustiveSearch(query, fuzzyCorpus)), `fuzzy exhaustive: ${query}`)
    equal(rows(await engine.searchBookmarksCooperatively(query, fuzzyCorpus, {
      isActive: () => true, yieldWork: () => Promise.resolve()
    })), rows(results), `fuzzy cooperative: ${query}`)
    const batch = engine.searchBookmarksFirstBatch(query, fuzzyCorpus)
    if (batch.complete) equal(rows(batch.results), rows(results), `complete fuzzy first batch: ${query}`)
  }
  for (const query of ['"卡网比价"', '"vscode"', '卡网比价 -priceai', 'site:other.invalid 卡网比价', 'react qzxvnonexistent', 'abcdqzxv', '卡猫比花', 'rct']) {
    const results = engine.searchBookmarks(query, fuzzyCorpus)
    if (query === '"vscode"') assert.ok(!ids(results).includes('editor'), 'quotes must not expand abbreviations')
    else if (query === '"卡网比价"') assert.ok(!ids(results).includes('cards'), 'quotes must not expand title fragments')
    else if (query === '卡网比价 -priceai') assert.ok(!ids(results).includes('cards'), 'fuzzy recovery must preserve exclusions')
    else equal(ids(results), [], `negative precision guard: ${query}`)
  }
}
for (const [query, label] of [['卡网比价', '标题片段'], ['vscode', '标题缩写'], ['raect doc', '标题近似']]) {
  assert.ok(engine.searchBookmarks(query, fuzzyCorpus)[0]?.matchReasons.some(reason => reason.startsWith(`命中：${label}`)), `${query} explains fuzzy matching`)
}

// Reuse term expansions without reusing a previous query's filters or results.
for (const query of [
  'site:priceai.cc kawagn', 'site:other.invalid kawagn', '"kawagn"',
  'folder:市场 卡网比价', 'folder:tools 卡网比价', '卡网比价 -priceai',
  'typsc handbook', 'typsc api', 'typsc qzxvnonexistent', 'vscode -studio'
]) {
  equal(rows(engine.searchBookmarks(query, fuzzyCorpus)), rows(engine.exhaustiveSearch(query, fuzzyCorpus)), `cached term scope: ${query}`)
}
Object.assign(fuzzyCorpus.find(bookmark => bookmark.id === 'cards'),
  engine.indexBookmarkForSearch(record('cards', '星河订阅比价 | PriceAI', 'https://priceai.cc/channels', '书签栏 / 市场 / 卡网')))
engine.invalidateSearchAccelerationForBookmarks(fuzzyCorpus)
engine.warmSearchAcceleration(fuzzyCorpus)
assert.ok(!ids(engine.searchBookmarks('卡网比价', fuzzyCorpus)).includes('cards'), 'renaming invalidates cached title fragments')
equal(engine.searchBookmarks('星河比价', fuzzyCorpus)[0]?.id, 'cards', 'renaming creates new title fragment candidates')

// Broad abbreviation candidates must not grow the retained posting cache
// without bounds, even when every query is different and returns no result.
const cacheCorpus = index(Array.from({ length: 1200 }, (_, position) =>
  record(`cache-${position}`, 'abcdefghijklmnopqrstuvwxyz')))
engine.warmSearchAcceleration(cacheCorpus)
for (let position = 0; position < 260; position++) {
  const suffix = String.fromCharCode(97 + Math.floor(position / 26), 97 + position % 26)
  equal(ids(engine.searchBookmarks(`zqxv${suffix}`, cacheCorpus)), [], 'shared letters are not a title abbreviation')
}
assert.ok(engine.recoveredCacheStats(cacheCorpus).postings <= 250_000, 'expanded terms respect their retained ID budget')
equal(rows(engine.searchBookmarks('zqxvaa', cacheCorpus)), rows(engine.exhaustiveSearch('zqxvaa', cacheCorpus)), 'evicted expansions rebuild losslessly')
for (let position = 0; position < 270; position++) engine.searchBookmarks(`zqxv${position}`, cacheCorpus)
assert.ok(engine.recoveredCacheStats(cacheCorpus).entries <= 256, 'empty expansions also respect the cache entry limit')

// Deterministic varied records exercise title shortcuts, filters, compact
// matching and score ties; expected results come from a full corpus scan.
let seed = 84739
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32 }
const words = ['react', 'rust', 'guide', 'api', '前端', '设计', 'c++', 'react.js']
const varied = Array.from({ length: 1600 }, (_, position) => {
  const title = Array.from({ length: 1 + Math.floor(random() * 5) }, () => words[Math.floor(random() * words.length)]).join(' ')
  const bookmark = record(`varied-${position}`, title, `https://${position % 3 ? 'docs.example.org' : 'other.invalid'}/${position}`, `Folder ${position % 9}`)
  bookmark.dateAdded += position * 1000
  return engine.indexBookmarkForSearch(bookmark, { tags: [words[position % words.length]], aliases: ['manual'] })
})
engine.warmSearchAcceleration(varied)
for (const word of words) {
  for (const query of [word, `${word} api`, `site:docs.example.org ${word}`, `"${word}" -rust`]) {
    equal(rows(engine.searchBookmarks(query, varied)), rows(engine.exhaustiveSearch(query, varied)), `varied exhaustive: ${query}`)
  }
}
await engine.enrichLightPopupSearchIndexWithPinyin(varied, { yieldWork: () => Promise.resolve() })
engine.warmSearchAcceleration(varied)
for (const query of ['qianduan', 'sheji', 'qd', 'sj', 'qianduan api', 'react sheji', 'folder:3 qianduan']) {
  equal(rows(engine.searchBookmarks(query, varied)), rows(engine.exhaustiveSearch(query, varied)), `varied pinyin source exhaustive: ${query}`)
}

// Vary independent fields rather than only title text, to exercise the score
// ceilings and ranked prefix caches when stronger evidence is not the newest.
const identityWords = ['any', 'react', 'router', 'api', 'kawang']
const mixedFields = Array.from({ length: 2400 }, (_, position) => {
  const word = identityWords[Math.floor(random() * identityWords.length)]
  const other = identityWords[Math.floor(random() * identityWords.length)]
  const title = [
    `${word} ${other}`, `${word}tools ${other}`, `Reference ${word} ${other}`,
    `${word}.${other}`, `${word} ${other} 卡网`, '爱你呀'
  ][position % 6]
  const hostname = [
    `${word}.example.org`, `docs.${word}tools.example.org`,
    `not${word}.example.org`, `${other}.example.org`, 'unrelated.invalid'
  ][position % 5]
  const bookmark = record(`identity-${position}`, title, `https://${hostname}/${other}/${position}`, `Library / ${word}`)
  bookmark.dateAdded += position * 1000
  return engine.indexBookmarkForSearch(bookmark, { tags: [other], aliases: [word, word] })
})
await engine.enrichLightPopupSearchIndexWithPinyin(mixedFields, { yieldWork: () => Promise.resolve() })
engine.warmSearchAcceleration(mixedFields)
for (const word of [...identityWords, 'a', 'r', 'ａｎｙ', '卡网', 'kw']) {
  for (const query of [
    word, `"${word}"`, `${word} api`, `api ${word}`, `${word} router api`,
    `"${word}" api`, `${word} -unrelated`, `recent ${word}`, `site:any.example.org ${word}`
  ]) {
    const expected = engine.exhaustiveSearch(query, mixedFields, 27)
    equal(rows(engine.searchBookmarks(query, mixedFields)), rows(expected).slice(0, 20), `mixed-field pruning: ${query}`)
    equal(rows(engine.searchBookmarksTopK(query, mixedFields, 15, 12)), rows(expected).slice(12, 27), `mixed-field pagination: ${query}`)
  }
}

// Cross-word abbreviation scoring & versioned title tokens (VS Code / fzf style)
const abbrevBookmarks = index([
  record('vsc-exact', 'Visual Studio Code', 'https://code.visualstudio.com'),
  record('vsc-gapped', 'Visual New Studio Code', 'https://example.org/vnsc'),
  record('rsc-gapped', 'React Server Data Components', 'https://react.dev/rsc'),
  record('next-15', 'Next.js 15 Release Notes', 'https://nextjs.org/blog/next-15'),
  record('gpt-4o', 'OpenAI GPT-4o Developer Guide', 'https://platform.openai.com/docs/gpt4o')
])
const vscIds = rows(engine.searchBookmarks('vscode', abbrevBookmarks)).map(item => item.id)
equal(vscIds[0], 'vsc-exact', 'contiguous title abbreviation must rank ahead of gapped abbreviation')
equal(vscIds.includes('vsc-gapped'), true, 'abbreviation with a single intervening word should still recover')
equal(rows(engine.searchBookmarks('rsc', abbrevBookmarks))[0]?.id, 'rsc-gapped', 'cross-word abbreviation should recover across one intervening word')
equal(rows(engine.searchBookmarks('next15', abbrevBookmarks))[0]?.id, 'next-15', 'alphanumeric version abbreviation next15 should match Next.js 15')
equal(rows(engine.searchBookmarks('gpt4', abbrevBookmarks))[0]?.id, 'gpt-4o', 'alphanumeric version abbreviation gpt4 should match GPT-4o')

let active = true
await assert.rejects(engine.searchBookmarksCooperatively('react', index(createSearchBenchmarkRecords(1300)), {
  isActive: () => active,
  yieldWork: async () => { active = false }
}), /search-cancelled/)
const idleCallbacks = []
const originalIdle = globalThis.requestIdleCallback
try {
  globalThis.requestIdleCallback = callback => { idleCallbacks.push(callback); return idleCallbacks.length }
  const deferredIndex = index(createSearchBenchmarkRecords(1400))
  let reads = 0
  const firstDate = deferredIndex[0].dateAdded
  Object.defineProperty(deferredIndex[0], 'dateAdded', { get: () => { reads++; return firstDate } })
  engine.scheduleSearchAccelerationWarmup(deferredIndex)
  equal(reads, 0, 'scheduling must not sort or construct the index in the input task')
  engine.invalidateSearchAccelerationForBookmarks(deferredIndex)
  Object.assign(deferredIndex[1399], engine.indexBookmarkForSearch(record('replacement', 'Orbital Atlas')))
  engine.scheduleSearchAccelerationWarmup(deferredIndex)
  while (idleCallbacks.length) idleCallbacks.shift()()
  equal(engine.searchBookmarksFirstBatch('orbital atlas', deferredIndex).complete, true, 'idle warmup finishes the current generation')
  equal(engine.searchBookmarks('orbital atlas', deferredIndex)[0]?.id, 'replacement', 'cancelled idle work must not publish an old index')
} finally {
  if (originalIdle) globalThis.requestIdleCallback = originalIdle
  else delete globalThis.requestIdleCallback
}
console.log(`Search accuracy passed: ${assertions} assertions plus pinyin, URL and cancellation checks.`)
