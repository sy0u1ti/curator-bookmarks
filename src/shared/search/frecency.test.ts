import test from 'node:test'
import assert from 'node:assert/strict'
import {
  FRECENCY_HALF_LIFE_DAYS,
  MAX_FRECENCY_BOOST,
  compareByFrecency,
  computeBookmarkFrecencyBoost,
  computeOmniboxFrecencyBoost,
  formatOpenCountBadge
} from './frecency.js'
import { parseSearchQuery } from '../search-query.js'
import {
  applyBookmarkActivityFrecency,
  indexBookmarkForSearch,
  searchBookmarks,
  searchBookmarksTopK,
  warmSearchAcceleration,
  type PopupSearchBookmark
} from '../../popup/search.js'
import {
  prepareOmniboxCandidates,
  registerOmniboxHandlers,
  searchBookmarksForOmnibox,
  selectBestOmniboxCandidateForUrl,
  type OmniboxBookmarkCandidate
} from '../../service-worker/omnibox.js'
import type { BookmarkRecord } from '../types.js'

const DAY_MS = 24 * 60 * 60 * 1000

function makeBookmark(id: string, title: string, url: string, dateAdded = 1_700_000_000_000): BookmarkRecord {
  const host = new URL(url).hostname.replace(/^www\./, '')
  return {
    id,
    title,
    url,
    displayUrl: host + new URL(url).pathname,
    domain: host,
    path: '书签栏 / 研发',
    parentId: '1',
    ancestorIds: ['1'],
    index: Number(id) || 0,
    dateAdded,
    normalizedTitle: title.toLowerCase(),
    normalizedUrl: url.toLowerCase(),
    duplicateKey: url.toLowerCase()
  }
}

test('computeBookmarkFrecencyBoost applies log2 frequency, 14-day half-life decay, and strict 180 cap', () => {
  const now = 1_800_000_000_000
  assert.equal(computeBookmarkFrecencyBoost(null, now), 0)
  assert.equal(computeBookmarkFrecencyBoost({ openCount: 0, lastOpenedAt: now }, now), 0)

  const onceNow = computeBookmarkFrecencyBoost({ openCount: 1, lastOpenedAt: now }, now)
  const sevenNow = computeBookmarkFrecencyBoost({ openCount: 7, lastOpenedAt: now }, now)
  const extremeNow = computeBookmarkFrecencyBoost({ openCount: 9999, lastOpenedAt: now }, now)
  assert.ok(onceNow > 0 && sevenNow > onceNow)
  assert.equal(extremeNow, MAX_FRECENCY_BOOST)

  const halfLifeAgo = computeBookmarkFrecencyBoost({ openCount: 7, lastOpenedAt: now - FRECENCY_HALF_LIFE_DAYS * DAY_MS }, now)
  assert.ok(Math.abs(halfLifeAgo - sevenNow / 2) <= 1, `expected half-life decay ~${sevenNow / 2}, got ${halfLifeAgo}`)

  const twoHalfLivesAgo = computeBookmarkFrecencyBoost({ openCount: 7, lastOpenedAt: now - 2 * FRECENCY_HALF_LIFE_DAYS * DAY_MS }, now)
  assert.ok(Math.abs(twoHalfLivesAgo - sevenNow / 4) <= 1)

  assert.equal(formatOpenCountBadge(0), '')
  assert.equal(formatOpenCountBadge(2), '')
  assert.equal(formatOpenCountBadge(3), '×3')
  assert.equal(formatOpenCountBadge(18), '×18')
})

test('search-query parses sort:frequent and Chinese aliases with frequent sort chip', () => {
  for (const query of ['sort:frequent', 'sort:常用', '排序:高频', 'sort:top']) {
    const parsed = parseSearchQuery(query)
    assert.equal(parsed.sort, 'frequent', `Expected sort:frequent for ${query}`)
    assert.ok(parsed.chips.some((chip) => chip.kind === 'sort' && chip.label === '排序：常用' && chip.value === 'frequent'))
  }
})

test('frecency promotes same-tier bookmarks without breaking exact-title tier and supports sort:frequent', () => {
  const now = 1_800_000_000_000
  const bExact = indexBookmarkForSearch(makeBookmark('1', 'React', 'https://react.dev/', now - 10 * DAY_MS))
  const bSubHeavy = indexBookmarkForSearch(makeBookmark('2', 'Guide to React Performance', 'https://blog.example.com/react-perf', now - 2 * DAY_MS))
  const bPrefixLow = indexBookmarkForSearch(makeBookmark('3', 'React Docs Archive', 'https://archive.example.com/react', now))
  const bPrefixHigh = indexBookmarkForSearch(makeBookmark('4', 'React Router Docs', 'https://router.example.com/react', now - 5 * DAY_MS))
  const list: PopupSearchBookmark[] = [bExact, bSubHeavy, bPrefixLow, bPrefixHigh]

  applyBookmarkActivityFrecency(list, {
    '2': { openCount: 50, lastOpenedAt: now },
    '4': { openCount: 15, lastOpenedAt: now }
  }, now)

  const relResults = searchBookmarks('react', list)
  assert.equal(relResults[0].id, '1', 'Exact title must still beat high-frecency substring')
  assert.equal(relResults[1].id, '4', 'High-frecency prefix must beat unopened newer prefix')
  assert.equal(relResults[2].id, '3')

  const freqOnly = searchBookmarks('sort:frequent', list)
  assert.deepEqual(freqOnly.slice(0, 2).map((item) => item.id), ['2', '4'])
  assert.ok(freqOnly[0].matchReasons.includes('排序：常用优先'))

  const freqText = searchBookmarks('react sort:frequent', list)
  assert.deepEqual(freqText.slice(0, 2).map((item) => item.id), ['2', '4'])
  assert.equal(freqText[2].id, '1', 'Unopened ties in sort:frequent still fall back to text relevance')
})

test('indexed TopK search matches linear scan 100% across 1000 bookmarks with frecency boosts', () => {
  const now = 1_800_000_000_000
  const list: PopupSearchBookmark[] = []
  const activity: Record<string, { openCount: number; lastOpenedAt: number }> = {}
  for (let i = 1; i <= 1000; i++) {
    const id = String(i)
    const title = i <= 60 ? `Alpha Tool ${i}` : i <= 120 ? `Guide Alpha ${i}` : `Resource ${i}`
    const url = `https://site${i % 35}.example.com/item/${i}`
    list.push(indexBookmarkForSearch(makeBookmark(id, title, url, now - i * 1000)))
    if (i % 17 === 0) {
      activity[id] = { openCount: (i % 40) + 1, lastOpenedAt: now - (i % 25) * DAY_MS }
    }
  }
  applyBookmarkActivityFrecency(list, activity, now)
  warmSearchAcceleration(list)

  for (const query of ['alpha', 'alpha tool', 'sort:frequent', 'alpha sort:frequent', 'alhpa']) {
    const expected = searchBookmarks(query, list).slice(0, 20).map((item) => item.id)
    const actual = searchBookmarksTopK(query, list, 20).map((item) => item.id)
    assert.deepEqual(actual, expected, `TopK diverged from scan for query: ${query}`)
  }
})

test('omnibox ranks by frecency within tiers and invokes recordBookmarkOpen on bookmark entry only', async () => {
  const now = Date.now()
  const candidates: OmniboxBookmarkCandidate[] = [
    { id: '1', title: 'React', url: 'https://react.dev/', dateAdded: 100 },
    { id: '2', title: 'React Hooks Notes', url: 'https://a.example.com/hooks', dateAdded: 300, openCount: 1, lastOpenedAt: now - 30 * DAY_MS },
    { id: '3', title: 'React Query Guide', url: 'https://b.example.com/query', dateAdded: 200, openCount: 24, lastOpenedAt: now },
    { id: '4', title: 'Other Page', url: 'https://c.example.com/other', folderPath: 'React', dateAdded: 400, openCount: 99, lastOpenedAt: now }
  ]

  assert.ok(computeOmniboxFrecencyBoost({ openCount: 99, lastOpenedAt: now }, now) <= 15)
  const emptyResults = searchBookmarksForOmnibox('', candidates)
  assert.deepEqual(emptyResults.slice(0, 2).map((item) => item.bookmarkId), ['4', '3'])

  const queryResults = searchBookmarksForOmnibox('react', candidates)
  assert.equal(queryResults[0].bookmarkId, '1', 'Exact title stays #1 in omnibox')
  assert.equal(queryResults[1].bookmarkId, '3', 'High-frecency prefix beats low-frecency newer prefix')
  assert.equal(queryResults[2].bookmarkId, '2')
  assert.equal(queryResults[3].bookmarkId, '4', 'Folder match cannot leapfrog prefix title match')

  const recorded: string[] = []
  const opened: string[] = []
  let enteredHandler: ((text: string, disposition: string) => void) | null = null
  const prevChrome = (globalThis as { chrome?: unknown }).chrome
  ;(globalThis as { chrome?: unknown }).chrome = {
    omnibox: {
      setDefaultSuggestion() {},
      onInputStarted: { addListener() {} },
      onInputCancelled: { addListener() {} },
      onInputChanged: { addListener() {} },
      onInputEntered: { addListener(fn: (text: string, disposition: string) => void) { enteredHandler = fn } }
    }
  }
  try {
    registerOmniboxHandlers({
      loadCandidates: async () => candidates,
      openUrl: async (url) => { opened.push(url) },
      recordBookmarkOpen: async (url) => { recorded.push(url) },
      getOptionsPageUrl: () => 'chrome-extension://abc/src/options/options.html'
    })
    assert.ok(enteredHandler)
    enteredHandler!('https://b.example.com/query', 'currentTab')
    enteredHandler!('react docs', 'currentTab')
    await Promise.resolve()
    assert.deepEqual(recorded, ['https://b.example.com/query'])
    assert.equal(opened.length, 2)
  } finally {
    if (prevChrome === undefined) delete (globalThis as { chrome?: unknown }).chrome
    else (globalThis as { chrome?: unknown }).chrome = prevChrome
  }
  assert.ok(compareByFrecency({ openCount: 5, lastOpenedAt: now }, { openCount: 1, lastOpenedAt: now }, now) < 0)
})

test('filtered sub-array warmed at zero activity invalidates titlePrefixTop shortcut after parent frecency mutation', () => {
  const now = 1_800_000_000_000
  const parent: PopupSearchBookmark[] = []
  for (let i = 1; i <= 300; i++) {
    const id = String(i)
    parent.push(indexBookmarkForSearch(makeBookmark(id, `React Guide ${i}`, `https://example.com/r/${i}`, now + i * 1000)))
  }
  const filteredSubArray = parent.filter((item) => Number(item.id) <= 240)
  // Warm sub-array index while all bookmarks have zero activity (initialMaxFrecencyBoost === 0)
  warmSearchAcceleration(filteredSubArray)
  assert.equal(searchBookmarksTopK('react', filteredSubArray, 20)[0].id, '240')

  // Mutate shared bookmark objects via parent array only (simulating folder filter cache)
  applyBookmarkActivityFrecency(parent, {
    '1': { openCount: 35, lastOpenedAt: now }
  }, now)

  const expected = searchBookmarks('react', filteredSubArray).slice(0, 20).map((item) => item.id)
  const actual = searchBookmarksTopK('react', filteredSubArray, 20).map((item) => item.id)
  assert.equal(actual[0], '1', 'High-frecency oldest item in filtered sub-array must beat static titlePrefixTop')
  assert.deepEqual(actual, expected)
})

test('omnibox breaks capped score ties by compareByFrecency and attributes duplicate URL opens to winning bookmark', async () => {
  const now = Date.now()
  const cappedCandidates: OmniboxBookmarkCandidate[] = [
    { id: 'newer-40', title: 'React Docs', url: 'https://a.example.com/1', dateAdded: 900, openCount: 40, lastOpenedAt: now },
    { id: 'older-200', title: 'React Notes', url: 'https://b.example.com/2', dateAdded: 100, openCount: 200, lastOpenedAt: now }
  ]
  assert.equal(searchBookmarksForOmnibox('', cappedCandidates)[0].bookmarkId, 'older-200')
  assert.equal(searchBookmarksForOmnibox('react', cappedCandidates)[0].bookmarkId, 'older-200')

  const dupCandidates: OmniboxBookmarkCandidate[] = [
    { id: 'tree-first-cold', title: 'Portal', url: 'https://dup.example.com/home', dateAdded: 900, openCount: 0 },
    { id: 'tree-second-hot', title: 'Portal', url: 'https://dup.example.com/home', dateAdded: 100, openCount: 15, lastOpenedAt: now }
  ]
  const prepared = prepareOmniboxCandidates(dupCandidates)
  assert.equal(selectBestOmniboxCandidateForUrl('https://dup.example.com/home', prepared)?.candidate.id, 'tree-second-hot')
  assert.equal(selectBestOmniboxCandidateForUrl('https://dup.example.com/home', prepared, 'tree-first-cold')?.candidate.id, 'tree-first-cold')

  const recorded: Array<{ url: string; bookmarkId?: string }> = []
  let changedHandler: ((text: string, suggest: (results: unknown[]) => void) => void) | null = null
  let enteredHandler: ((text: string, disposition: string) => void) | null = null
  const prevChrome = (globalThis as { chrome?: unknown }).chrome
  ;(globalThis as { chrome?: unknown }).chrome = {
    omnibox: {
      setDefaultSuggestion() {},
      onInputStarted: { addListener() {} },
      onInputCancelled: { addListener() {} },
      onInputChanged: { addListener(fn: (text: string, suggest: (results: unknown[]) => void) => void) { changedHandler = fn } },
      onInputEntered: { addListener(fn: (text: string, disposition: string) => void) { enteredHandler = fn } }
    }
  }
  try {
    registerOmniboxHandlers({
      loadCandidates: async () => prepared,
      openUrl: async () => {},
      recordBookmarkOpen: async (url, bookmarkId) => { recorded.push({ url, bookmarkId }) },
      getOptionsPageUrl: () => 'chrome-extension://abc/src/options/options.html'
    })
    changedHandler!('portal', () => {})
    await new Promise((resolve) => setTimeout(resolve, 10))
    enteredHandler!('https://dup.example.com/home', 'currentTab')
    await Promise.resolve()
    assert.deepEqual(recorded, [{ url: 'https://dup.example.com/home', bookmarkId: 'tree-second-hot' }])
  } finally {
    if (prevChrome === undefined) delete (globalThis as { chrome?: unknown }).chrome
    else (globalThis as { chrome?: unknown }).chrome = prevChrome
  }
})
