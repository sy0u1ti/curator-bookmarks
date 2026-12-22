import assert from 'node:assert/strict'
import test from 'node:test'
import {
  expandParameterizedBookmarkUrl,
  formatParameterizedUrlPreview,
  isParameterizedBookmarkUrl,
  parseParameterizedBookmarkUrl,
  resolveFastPathQuicklinkMatch
} from './parameterized-bookmark.js'

test('parses %s, {q}, named placeholders, and Chrome percent-encoded braces', () => {
  const s = parseParameterizedBookmarkUrl('https://google.com/search?q=%s')
  assert.deepEqual(s?.placeholders, [{ key: 's', label: '关键词', token: '%s' }])

  const q = parseParameterizedBookmarkUrl('https://github.com/search?q={q}&ref={q}')
  assert.deepEqual(q?.placeholders, [{ key: 'q', label: '关键词', token: '{q}' }])

  const encoded = parseParameterizedBookmarkUrl('https://linear.app/issue/%7Bticket%7D?team=%7B%E5%9B%A2%E9%98%9F%7D')
  assert.deepEqual(encoded?.placeholders, [
    { key: 'ticket', label: 'ticket', token: '{ticket}' },
    { key: '团队', label: '团队', token: '{团队}' }
  ])

  const sameSegment = parseParameterizedBookmarkUrl('https://jira.example.com/browse/%7Bproj%7D-%7Bnum%7D')
  assert.deepEqual(sameSegment?.placeholders, [
    { key: 'proj', label: 'proj', token: '{proj}' },
    { key: 'num', label: 'num', token: '{num}' }
  ])
  assert.deepEqual(expandParameterizedBookmarkUrl('https://jira.example.com/browse/%7Bproj%7D-%7Bnum%7D', { proj: 'ENG', num: '402' }), {
    ok: true,
    url: 'https://jira.example.com/browse/ENG-402'
  })

  const dotted = parseParameterizedBookmarkUrl('https://cdn.example.com/%7Bname%7D.%7Bext%7D')
  assert.deepEqual(dotted?.placeholders, [
    { key: 'name', label: 'name', token: '{name}' },
    { key: 'ext', label: 'ext', token: '{ext}' }
  ])

  assert.equal(isParameterizedBookmarkUrl('https://example.com/path?a=1&b=%20'), false)
  assert.equal(isParameterizedBookmarkUrl('javascript:alert(%s)'), false)
  assert.equal(isParameterizedBookmarkUrl('chrome://settings/{q}'), false)
})

test('expands parameterized URLs with URI encoding and rejects empty or malformed values', () => {
  const expanded = expandParameterizedBookmarkUrl('https://linear.app/issue/%7Bticket%7D', 'ENG-402 / fix')
  assert.deepEqual(expanded, {
    ok: true,
    url: 'https://linear.app/issue/ENG-402%20%2F%20fix'
  })

  const multi = expandParameterizedBookmarkUrl('https://github.com/{org}/{repo}/issues?q=%s', {
    org: 'openai',
    repo: 'codex',
    s: 'drag drop'
  })
  assert.deepEqual(multi, {
    ok: true,
    url: 'https://github.com/openai/codex/issues?q=drag%20drop'
  })

  const missing = expandParameterizedBookmarkUrl('https://linear.app/issue/{ticket}', '   ')
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.missingKey, 'ticket')
    assert.match(missing.error, /ticket/)
  }

  const invalidHost = expandParameterizedBookmarkUrl('https://{env}.example.com/app', 'bad host!')
  assert.equal(invalidHost.ok, false)

  const preview = formatParameterizedUrlPreview('https://linear.app/issue/%7Bticket%7D', {})
  assert.equal(preview, 'https://linear.app/issue/{ticket}')
})

test('resolves fast-path prefix + argument quicklinks while ignoring bangs and search operators', () => {
  const bookmarks = [
    { id: '1', title: 'Linear', url: 'https://linear.app/issue/%7Bticket%7D' },
    { id: '2', title: 'GitHub Code Search', url: 'https://github.com/search?q=%s' },
    { id: '3', title: 'Multi Param', url: 'https://example.com/{a}/{b}' },
    { id: '4', title: 'Static Docs', url: 'https://docs.example.com/' }
  ]

  const hit = resolveFastPathQuicklinkMatch('linear ENG-402', bookmarks)
  assert.equal(hit?.bookmarkId, '1')
  assert.equal(hit?.argument, 'ENG-402')
  assert.equal(hit?.expandedUrl, 'https://linear.app/issue/ENG-402')

  const ghHit = resolveFastPathQuicklinkMatch('github react hooks', bookmarks)
  assert.equal(ghHit?.bookmarkId, '2')
  assert.equal(ghHit?.expandedUrl, 'https://github.com/search?q=react%20hooks')

  assert.equal(resolveFastPathQuicklinkMatch('!gh react', bookmarks), null)
  assert.equal(resolveFastPathQuicklinkMatch('site:github.com react', bookmarks), null)
  assert.equal(resolveFastPathQuicklinkMatch('multi one', bookmarks), null)
  assert.equal(resolveFastPathQuicklinkMatch('linear', bookmarks), null)

  // Acronym, CamelCase initials, abbreviation, diacritic folding, and 2-letter stopword guard
  const extendedBookmarks = [
    ...bookmarks,
    { id: '5', title: 'Stack Overflow', url: 'https://stackoverflow.com/search?q=%s' },
    { id: '6', title: 'Google Docs', url: 'https://docs.google.com/search?q=%s' },
    { id: '7', title: 'Café Search', url: 'https://coffee.example/search?q=%s' },
    { id: '8', title: 'TypeScript Official', url: 'https://typescriptlang.org/search?q=%s' }
  ]

  assert.equal(resolveFastPathQuicklinkMatch('gcs react hooks', extendedBookmarks)?.bookmarkId, '2')
  assert.equal(resolveFastPathQuicklinkMatch('ghcs react hooks', extendedBookmarks)?.bookmarkId, '2')
  assert.equal(resolveFastPathQuicklinkMatch('so array map', extendedBookmarks)?.bookmarkId, '5')
  assert.equal(resolveFastPathQuicklinkMatch('gdoc quarterly plan', extendedBookmarks)?.bookmarkId, '6')
  assert.equal(resolveFastPathQuicklinkMatch('cafe espresso', extendedBookmarks)?.bookmarkId, '7')
  // Common 2-letter words like "to" must not hijack normal queries via acronym matching
  assert.equal(resolveFastPathQuicklinkMatch('to do list', extendedBookmarks), null)
})

test('PopupQuicklinkBar and NewtabQuicklinkPopover obey container-query and file-size contracts', async () => {
  const { readFileSync } = await import('node:fs')
  const popupBar = readFileSync('src/popup/components/PopupQuicklinkBar.tsx', 'utf8')
  const newtabPop = readFileSync('src/newtab/components/NewtabQuicklinkPopover.tsx', 'utf8')
  const coreSrc = readFileSync('src/shared/parameterized-bookmark.ts', 'utf8')

  assert.doesNotMatch(popupBar, /(?:^|[\s'"])(?:sm|md|lg|xl|2xl):/)
  assert.ok(popupBar.includes('@max-[420px]/popup:'))
  assert.ok(popupBar.split(/\r?\n/).length <= 1000)
  assert.ok(newtabPop.split(/\r?\n/).length <= 1000)
  assert.ok(coreSrc.split(/\r?\n/).length <= 1000)
})
