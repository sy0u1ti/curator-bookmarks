import assert from 'node:assert/strict'
import test from 'node:test'
import { extractUrlIdentity } from '../shared/text.js'
import {
  buildCanonicalBookmarkDuplicateKeyMap,
  buildCanonicalBookmarkMatchKey,
  countSameDomainBookmarks,
  findActiveReadLaterMatch,
  findCurrentPageBookmarkMatch,
  isSiteFilterActiveInQuery,
  resolveCleanHttpUrl,
  toggleSiteDomainFilterQuery
} from './current-page-context.js'

test('canonical dedup matches tracking-stripped URLs without conflating distinct business params', () => {
  const saved = [
    {
      id: 'b1',
      url: 'https://docs.example.test/post?id=1',
      duplicateKey: extractUrlIdentity('https://docs.example.test/post?id=1').duplicateKey,
      domain: 'docs.example.test'
    },
    {
      id: 'b2',
      url: 'https://www.bilibili.com/video/BV1test?vd_source=abc123&p=2',
      duplicateKey: extractUrlIdentity('https://www.bilibili.com/video/BV1test?vd_source=abc123&p=2').duplicateKey,
      domain: 'bilibili.com'
    }
  ]
  const exactMap = new Map(saved.map((item) => [item.duplicateKey, item]))
  const canonicalMap = buildCanonicalBookmarkDuplicateKeyMap(saved)

  // Exact match
  const exact = findCurrentPageBookmarkMatch('https://docs.example.test/post?id=1', exactMap, canonicalMap)
  assert.equal(exact?.bookmark.id, 'b1')
  assert.equal(exact?.matchedViaTrackingClean, false)

  // Tracking params on current page match clean saved bookmark
  const tracked = findCurrentPageBookmarkMatch(
    'https://docs.example.test/post?id=1&utm_source=twitter&fbclid=xyz999',
    exactMap,
    canonicalMap
  )
  assert.equal(tracked?.bookmark.id, 'b1')
  assert.equal(tracked?.matchedViaTrackingClean, true)

  // Clean current page matches previously tracked saved bookmark
  const cleanAgainstTracked = findCurrentPageBookmarkMatch(
    'https://www.bilibili.com/video/BV1test?p=2',
    exactMap,
    canonicalMap
  )
  assert.equal(cleanAgainstTracked?.bookmark.id, 'b2')
  assert.equal(cleanAgainstTracked?.matchedViaTrackingClean, true)

  // Distinct business query param must NOT match
  const differentBusinessParam = findCurrentPageBookmarkMatch(
    'https://docs.example.test/post?id=2&utm_source=twitter',
    exactMap,
    canonicalMap
  )
  assert.equal(differentBusinessParam, null)
  assert.notEqual(
    buildCanonicalBookmarkMatchKey('https://docs.example.test/post?id=1'),
    buildCanonicalBookmarkMatchKey('https://docs.example.test/post?id=2')
  )
})

test('countSameDomainBookmarks counts site-filter matches and ignores non-http schemes', () => {
  const bookmarks = [
    { url: 'https://github.com/org/repo-a', domain: 'github.com' },
    { url: 'https://gist.github.com/user/123', domain: 'gist.github.com' },
    { url: 'https://docs.python.org/3/', domain: 'docs.python.org' }
  ]
  assert.deepEqual(countSameDomainBookmarks('https://www.github.com/org/repo-b', bookmarks), {
    domain: 'github.com',
    count: 2
  })
  assert.deepEqual(countSameDomainBookmarks('chrome://extensions/', bookmarks), {
    domain: '',
    count: 0
  })
})

test('toggleSiteDomainFilterQuery toggles site:<domain> cleanly while preserving other terms', () => {
  const added = toggleSiteDomainFilterQuery('react hooks', 'github.com')
  assert.deepEqual(added, { nextQuery: 'site:github.com react hooks', active: true })
  assert.equal(isSiteFilterActiveInQuery(added.nextQuery, 'github.com'), true)

  const removed = toggleSiteDomainFilterQuery(added.nextQuery, 'github.com')
  assert.deepEqual(removed, { nextQuery: 'react hooks', active: false })
  assert.equal(isSiteFilterActiveInQuery(removed.nextQuery, 'github.com'), false)

  const onlySite = toggleSiteDomainFilterQuery('', 'github.com')
  assert.deepEqual(onlySite, { nextQuery: 'site:github.com', active: true })
  assert.deepEqual(toggleSiteDomainFilterQuery(onlySite.nextQuery, 'github.com'), {
    nextQuery: '',
    active: false
  })
})

test('findActiveReadLaterMatch matches de-tracked unread entries and ignores completed items', () => {
  const items = [
    {
      id: 'rl-done',
      url: 'https://done.example.test/a',
      title: 'Done',
      host: 'done.example.test',
      addedAt: 1,
      readAt: 2
    },
    {
      id: 'rl-live',
      url: 'https://blog.example.test/article?slug=hello',
      title: 'Hello',
      host: 'blog.example.test',
      addedAt: 3,
      readAt: null
    }
  ]
  assert.equal(findActiveReadLaterMatch('https://done.example.test/a', items), null)
  const matched = findActiveReadLaterMatch(
    'https://blog.example.test/article?slug=hello&utm_medium=social&gclid=abc',
    items
  )
  assert.equal(matched?.id, 'rl-live')
  assert.equal(
    resolveCleanHttpUrl('https://blog.example.test/article?slug=hello&utm_medium=social'),
    'https://blog.example.test/article?slug=hello'
  )
})
