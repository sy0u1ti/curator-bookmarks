import assert from 'node:assert/strict'
import test from 'node:test'
import {
  addRssFeedSubscription,
  applyRssFeedDiscoveredMetadata,
  createDefaultRssFeedsState,
  decodeXmlEntities,
  discoverRssFeedUrlsFromHtml,
  fetchAndParseRssFeed,
  markRssItemRead,
  markRssItemsReadBatch,
  MAX_RSS_FEEDS,
  normalizeRssCacheState,
  normalizeRssFeedsState,
  parseRssOrAtomFeed,
  parseRssRetryAfterMs,
  removeRssFeedSubscription,
  RSS_CACHE_STORAGE_KEY,
  RSS_FEEDS_STORAGE_KEY,
  saveRssFeedCacheEntry,
  validateRssFeedUrl
} from './rss-feed.js'

test('validateRssFeedUrl accepts public feeds and rejects private/credentialed/non-http URLs', () => {
  const ok = validateRssFeedUrl('ruanyifeng.com/blog/atom.xml#top')
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.equal(ok.normalizedUrl, 'https://ruanyifeng.com/blog/atom.xml')
    assert.equal(ok.originPattern, 'https://ruanyifeng.com/*')
  }

  const blocked = [
    '',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'https://user:pass@example.com/feed.xml',
    'http://localhost:8080/rss.xml',
    'http://192.168.1.5/feed.xml',
    'http://100.64.0.9/atom.xml',
    'https://nas.local/feed'
  ]
  for (const badUrl of blocked) {
    const check = validateRssFeedUrl(badUrl)
    assert.equal(check.ok, false, `Expected ${badUrl} to be rejected`)
  }
})

test('parseRssOrAtomFeed parses RSS 2.0 with CDATA, HTML stripping, and unsafe-link filtering', () => {
  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0">
    <channel>
      <title><![CDATA[Tech &amp; Design Weekly]]></title>
      <link>https://example.com/</link>
      <item>
        <title><![CDATA[Rust 1.90 &amp; WebAssembly]]></title>
        <link>https://example.com/posts/rust-wasm</link>
        <description><![CDATA[<p>Hello <b>World</b><script>alert(1)</script> &mdash; fast!</p>]]></description>
        <pubDate>Mon, 20 Nov 2026 10:00:00 GMT</pubDate>
        <guid>post-1</guid>
      </item>
      <item>
        <title>Malicious Link</title>
        <link>javascript:alert(1)</link>
        <description>Should be dropped</description>
      </item>
      <item>
        <title>Relative Article</title>
        <link>/posts/relative</link>
        <pubDate>Tue, 21 Nov 2026 12:00:00 GMT</pubDate>
      </item>
    </channel>
  </rss>`

  const parsed = parseRssOrAtomFeed(rssXml, 'https://example.com/rss.xml')
  assert.ok(parsed)
  assert.equal(parsed.format, 'rss')
  assert.equal(parsed.title, 'Tech & Design Weekly')
  assert.equal(parsed.items.length, 2)
  assert.equal(parsed.items[0].title, 'Relative Article')
  assert.equal(parsed.items[0].url, 'https://example.com/posts/relative')
  assert.equal(parsed.items[1].title, 'Rust 1.90 & WebAssembly')
  assert.equal(parsed.items[1].summary, 'Hello World — fast!')
})

test('parseRssOrAtomFeed parses Atom 1.0 preferring alternate links over self links', () => {
  const atomXml = `<?xml version="1.0" encoding="utf-8"?>
  <feed xmlns="http://www.w3.org/2005/Atom">
    <title>Atom Feed &#x2728;</title>
    <link href="https://blog.example.org/atom.xml" rel="self"/>
    <link href="https://blog.example.org/" rel="alternate"/>
    <entry>
      <id>tag:blog.example.org,2026:1</id>
      <title>Building Local-First Extensions</title>
      <link rel="replies" href="https://blog.example.org/comments/1"/>
      <link rel="alternate" href="https://blog.example.org/articles/local-first"/>
      <summary type="html">&lt;p&gt;Zero server required.&lt;/p&gt;</summary>
      <updated>2026-11-22T08:00:00Z</updated>
    </entry>
  </feed>`

  const parsed = parseRssOrAtomFeed(atomXml, 'https://blog.example.org/atom.xml')
  assert.ok(parsed)
  assert.equal(parsed.format, 'atom')
  assert.equal(parsed.title, 'Atom Feed ✨')
  assert.equal(parsed.siteUrl, 'https://blog.example.org/')
  assert.equal(parsed.items.length, 1)
  assert.equal(parsed.items[0].url, 'https://blog.example.org/articles/local-first')
  assert.equal(parsed.items[0].summary, 'Zero server required.')
})

test('parseRssOrAtomFeed parses JSON Feed 1.1 cleanly', () => {
  const jsonFeed = JSON.stringify({
    version: 'https://jsonfeed.org/version/1.1',
    title: 'JSON Tech News',
    home_page_url: 'https://json.example.com/',
    items: [
      {
        id: 'jf-1',
        url: 'https://json.example.com/1',
        title: 'First JSON Post',
        summary: 'Clean structured feed.',
        date_published: '2026-11-23T00:00:00Z'
      }
    ]
  })
  const parsed = parseRssOrAtomFeed(jsonFeed, 'https://json.example.com/feed.json')
  assert.ok(parsed)
  assert.equal(parsed.format, 'json')
  assert.equal(parsed.items.length, 1)
  assert.equal(parsed.items[0].title, 'First JSON Post')
})

test('decodeXmlEntities safely ignores out-of-range numeric entities', () => {
  assert.equal(decodeXmlEntities('&#x110000;&#xD800;&#65;'), 'A')
})

test('RSS subscription CRUD, monotonic updatedAt, read-state tracking, and feed cap', () => {
  let state = createDefaultRssFeedsState(1000)
  const added = addRssFeedSubscription(state, { url: 'https://hnrss.org/frontpage', title: 'HN' }, 1000)
  assert.equal(added.ok, true)
  if (!added.ok) return
  assert.equal(added.duplicate, false)
  assert.equal(added.state.updatedAt, 1001)
  state = added.state

  const dup = addRssFeedSubscription(state, { url: 'https://hnrss.org/frontpage', title: 'Hacker News' }, 1000)
  assert.equal(dup.ok, true)
  if (!dup.ok) return
  assert.equal(dup.duplicate, true)
  assert.equal(dup.feed.title, 'Hacker News')
  state = dup.state

  const readState = markRssItemRead(state, `${added.feed.id}:abc`, true, 1000)
  assert.deepEqual(readState.readItemIds, [`${added.feed.id}:abc`])
  const batchRead = markRssItemsReadBatch(readState, [`${added.feed.id}:abc`, `${added.feed.id}:def`], 1000)
  assert.equal(batchRead.readItemIds.length, 2)

  const removed = removeRssFeedSubscription(batchRead, added.feed.id, 2000)
  assert.equal(removed.feeds.length, 0)
  assert.equal(removed.readItemIds.length, 0)

  let capped = createDefaultRssFeedsState(1)
  for (let index = 0; index < MAX_RSS_FEEDS; index += 1) {
    const res = addRssFeedSubscription(capped, { url: `https://feed${index}.example.com/rss.xml` }, 10 + index)
    assert.equal(res.ok, true)
    if (res.ok) capped = res.state
  }
  const overflow = addRssFeedSubscription(capped, { url: 'https://extra.example.com/rss.xml' }, 999)
  assert.equal(overflow.ok, false)
  assert.equal(normalizeRssFeedsState(capped).feeds.length, MAX_RSS_FEEDS)
})

test('fetchAndParseRssFeed rejects redirects to private network targets', async () => {
  const fakeFetch: typeof fetch = async () => {
    const response = new Response('<rss><channel><title>Local</title></channel></rss>', { status: 200 })
    Object.defineProperty(response, 'url', { value: 'http://127.0.0.1/secret.xml' })
    return response
  }
  const result = await fetchAndParseRssFeed('https://example.com/feed.xml', { fetchImpl: fakeFetch })
  assert.equal(result.ok, false)
})

test('fetchAndParseRssFeed blocks 302 redirect SSRF before issuing a request to loopback', async () => {
  const visitedUrls: string[] = []
  let seenRedirectMode: RequestRedirect | undefined
  const fakeFetch: typeof fetch = async (input, init) => {
    visitedUrls.push(String(input))
    seenRedirectMode = init?.redirect
    return new Response('', {
      status: 302,
      headers: { location: 'http://127.0.0.1:8080/admin/reset' }
    })
  }
  const result = await fetchAndParseRssFeed('https://blog.example.com/feed.xml', { fetchImpl: fakeFetch })
  assert.equal(result.ok, false)
  assert.equal(seenRedirectMode, 'manual')
  assert.deepEqual(visitedUrls, ['https://blog.example.com/feed.xml'])
})

test('fetchAndParseRssFeed follows safe permitted public redirects and blocks unpermitted cross-origin hops', async () => {
  const visited: string[] = []
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input)
    visited.push(url)
    if (url === 'https://blog.example.com/rss') {
      return new Response('', {
        status: 301,
        headers: { location: 'https://cdn.example.com/feed.xml' }
      })
    }
    return new Response(
      '<rss><channel><title>CDN Feed</title><item><title>Hello</title><link>/post-1</link></item></channel></rss>',
      { status: 200 }
    )
  }

  const blocked = await fetchAndParseRssFeed('https://blog.example.com/rss', {
    fetchImpl: fakeFetch,
    checkOriginPermission: async () => false
  })
  assert.equal(blocked.ok, false)
  assert.deepEqual(visited, ['https://blog.example.com/rss'])

  visited.length = 0
  const allowed = await fetchAndParseRssFeed('https://blog.example.com/rss', {
    fetchImpl: fakeFetch,
    checkOriginPermission: async () => true
  })
  assert.equal(allowed.ok, true)
  if (allowed.ok) {
    assert.equal(allowed.document.items[0].url, 'https://cdn.example.com/post-1')
  }
  assert.deepEqual(visited, ['https://blog.example.com/rss', 'https://cdn.example.com/feed.xml'])
})

test('saveRssFeedCacheEntry refuses to resurrect deleted feeds and prunes orphaned cache entries', async () => {
  const storage: Record<string, unknown> = {
    [RSS_FEEDS_STORAGE_KEY]: {
      version: 1,
      feeds: [
        {
          id: 'rss_live',
          url: 'https://live.example.com/rss.xml',
          siteUrl: 'https://live.example.com/',
          title: 'Live',
          addedAt: 10
        }
      ],
      readItemIds: [],
      refreshMinutes: 60,
      updatedAt: 20
    },
    [RSS_CACHE_STORAGE_KEY]: {
      version: 1,
      entries: {
        rss_orphan: {
          feedId: 'rss_orphan',
          feedTitle: 'Orphan',
          siteUrl: 'https://orphan.example.com/',
          fetchedAt: 5,
          items: [],
          error: ''
        }
      }
    }
  }

  const previousChrome = (globalThis as { chrome?: unknown }).chrome
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    writable: true,
    value: {
      storage: {
        local: {
          get: (keys: string[], cb: (items: Record<string, unknown>) => void) => {
            const out: Record<string, unknown> = {}
            for (const key of keys) {
              if (key in storage) out[key] = storage[key]
            }
            cb(out)
          },
          set: (items: Record<string, unknown>, cb: () => void) => {
            Object.assign(storage, items)
            cb()
          }
        }
      },
      runtime: {}
    }
  })

  try {
    const next = await saveRssFeedCacheEntry({
      feedId: 'rss_deleted',
      feedTitle: 'Deleted',
      siteUrl: 'https://deleted.example.com/',
      fetchedAt: 99,
      items: [],
      error: ''
    })
    assert.equal('rss_deleted' in next.entries, false)
    assert.equal('rss_orphan' in next.entries, false)
  } finally {
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      writable: true,
      value: previousChrome
    })
  }
})

test('parseRssOrAtomFeed ignores self-closing atom:link and namespaced media:title in RSS 2.0', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <channel>
        <media:title>Wrong Media Title</media:title>
        <title>The GitHub Blog</title>
        <atom:link href="https://github.blog/feed/" rel="self" type="application/rss+xml" />
        <link></link>
        <link>https://github.blog/</link>
        <item>
          <media:title>Cover Image Caption</media:title>
          <title>Shipping Faster Safely</title>
          <atom:link href="https://github.blog/rel/self" rel="self" />
          <link>/engineering/shipping-faster-safely/</link>
          <content:encoded><![CDATA[<p>Practical engineering notes.</p>]]></content:encoded>
          <dc:date>2026-11-20T09:00:00Z</dc:date>
        </item>
      </channel>
    </rss>`
  const parsed = parseRssOrAtomFeed(xml, 'https://github.blog/feed/')
  assert.ok(parsed)
  assert.equal(parsed.format, 'rss')
  assert.equal(parsed.title, 'The GitHub Blog')
  assert.equal(parsed.siteUrl, 'https://github.blog/')
  assert.equal(parsed.items.length, 1)
  assert.equal(parsed.items[0].title, 'Shipping Faster Safely')
  assert.equal(parsed.items[0].url, 'https://github.blog/engineering/shipping-faster-safely/')
  assert.equal(parsed.items[0].summary, 'Practical engineering notes.')
  assert.ok(parsed.items[0].publishedAt > 0)
})

test('parseRssOrAtomFeed skips same-name self-closing tags with attributes before real title and link', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0">
      <channel>
        <title xml:lang="en" />
        <title>Engineering Feed</title>
        <link rel="self" href="https://engineering.example.com/rss.xml" />
        <link>https://engineering.example.com/</link>
        <item rdf:about="https://engineering.example.com/empty" />
        <item>
          <title xml:lang="en" />
          <title>Clean Parser Fix</title>
          <link rel="self" href="https://engineering.example.com/self" />
          <link>https://engineering.example.com/posts/clean-parser-fix</link>
          <description>Attribute-bearing self-closing tags must not swallow subsequent tags.</description>
        </item>
      </channel>
    </rss>`
  const parsed = parseRssOrAtomFeed(xml, 'https://engineering.example.com/rss.xml')
  assert.ok(parsed)
  assert.equal(parsed.format, 'rss')
  assert.equal(parsed.title, 'Engineering Feed')
  assert.equal(parsed.siteUrl, 'https://engineering.example.com/')
  assert.equal(parsed.items.length, 1)
  assert.equal(parsed.items[0].title, 'Clean Parser Fix')
  assert.equal(parsed.items[0].url, 'https://engineering.example.com/posts/clean-parser-fix')
})

test('applyRssFeedDiscoveredMetadata updates auto-named feeds while preserving explicit custom titles', () => {
  const initial = createDefaultRssFeedsState(100)
  const addedAuto = addRssFeedSubscription(initial, { url: 'https://jvns.ca/atom.xml' }, 200)
  assert.equal(addedAuto.ok, true)
  if (!addedAuto.ok) return
  assert.equal(addedAuto.feed.title, 'jvns.ca')
  assert.equal(addedAuto.feed.hasCustomTitle, false)

  const discovered = applyRssFeedDiscoveredMetadata(
    addedAuto.state,
    addedAuto.feed.id,
    { title: 'Julia Evans', siteUrl: 'https://jvns.ca/blog/' },
    300
  )
  assert.equal(discovered.changed, true)
  assert.equal(discovered.feed?.title, 'Julia Evans')
  assert.equal(discovered.feed?.siteUrl, 'https://jvns.ca/blog/')

  const addedCustom = addRssFeedSubscription(
    discovered.state,
    { url: 'https://web.dev/feed.xml', title: '我的前端精读' },
    400
  )
  assert.equal(addedCustom.ok, true)
  if (!addedCustom.ok) return
  assert.equal(addedCustom.feed.hasCustomTitle, true)

  const customAfterFetch = applyRssFeedDiscoveredMetadata(
    addedCustom.state,
    addedCustom.feed.id,
    { title: 'web.dev Official', siteUrl: 'https://web.dev/' },
    500
  )
  assert.equal(customAfterFetch.feed?.title, '我的前端精读')
})

test('fetchAndParseRssFeed supports HTTP 304 conditional GET, Retry-After backoff, and HTML feed auto-discovery', async () => {
  let receivedHeaders: Record<string, string> = {}
  const conditionalFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    receivedHeaders = (init?.headers as Record<string, string>) || {}
    return new Response(null, {
      status: 304,
      headers: { ETag: '"v2"', 'Last-Modified': 'Mon, 01 Dec 2026 00:00:00 GMT' }
    })
  }) as typeof fetch

  const notModified = await fetchAndParseRssFeed('https://example.org/feed.xml', {
    fetchImpl: conditionalFetch,
    etag: '"v1"',
    lastModified: 'Sun, 30 Nov 2026 00:00:00 GMT'
  })
  assert.equal(receivedHeaders['If-None-Match'], '"v1"')
  assert.equal(receivedHeaders['If-Modified-Since'], 'Sun, 30 Nov 2026 00:00:00 GMT')
  assert.equal(notModified.ok, true)
  if (notModified.ok) {
    assert.equal(notModified.notModified, true)
    assert.equal(notModified.etag, '"v2"')
    assert.equal(notModified.lastModified, 'Mon, 01 Dec 2026 00:00:00 GMT')
  }

  // Retry-After on HTTP 429
  assert.equal(parseRssRetryAfterMs('120'), 120_000)
  assert.equal(parseRssRetryAfterMs('Mon, 21 Dec 2026 05:00:00 GMT', Date.parse('Mon, 21 Dec 2026 04:55:00 GMT')), 300_000)
  const rateLimited = await fetchAndParseRssFeed('https://example.org/feed.xml', {
    fetchImpl: (async () => new Response('slow down', { status: 429, headers: { 'Retry-After': '90' } })) as typeof fetch
  })
  assert.equal(rateLimited.ok, false)
  if (!rateLimited.ok) {
    assert.equal(rateLimited.status, 429)
    assert.equal(rateLimited.retryAfterMs, 90_000)
  }

  // HTML <link rel="alternate"> feed auto-discovery (blocks private SSRF targets)
  const discovered = discoverRssFeedUrlsFromHtml(
    `<html><head>
      <link rel="alternate" type="application/rss+xml" title="Local Bad" href="http://127.0.0.1/feed.xml" />
      <link rel="alternate" type="application/atom+xml" title="Main Atom" href="/blog/atom.xml" />
    </head></html>`,
    'https://docs.example.org/blog/'
  )
  assert.deepEqual(discovered, [
    { url: 'https://docs.example.org/blog/atom.xml', title: 'Main Atom', type: 'application/atom+xml' }
  ])

  const autoDiscovered = await fetchAndParseRssFeed('https://docs.example.org/blog/', {
    discoverFromHtml: true,
    fetchImpl: (async (url: string | URL | Request) => {
      if (String(url).endsWith('/blog/')) {
        return new Response('<html><head><link rel="alternate" type="application/rss+xml" href="/blog/rss.xml"></head></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' }
        })
      }
      return new Response('<rss version="2.0"><channel><title>Discovered Blog</title><link>https://docs.example.org/blog/</link><item><title>Hello</title><link>https://docs.example.org/blog/hello</link></item></channel></rss>', {
        status: 200,
        headers: { ETag: '"rss-1"' }
      })
    }) as typeof fetch
  })
  assert.equal(autoDiscovered.ok, true)
  if (autoDiscovered.ok && autoDiscovered.document) {
    assert.equal(autoDiscovered.discoveredFeedUrl, 'https://docs.example.org/blog/rss.xml')
    assert.equal(autoDiscovered.document.title, 'Discovered Blog')
    assert.equal(autoDiscovered.etag, '"rss-1"')
  }

  // Cache normalization keeps etag / lastModified / retryAfterAt
  const normalizedCache = normalizeRssCacheState({
    version: 1,
    entries: {
      f1: {
        feedId: 'f1',
        feedTitle: 'Blog',
        siteUrl: 'https://example.org',
        fetchedAt: 1000,
        items: [],
        error: '',
        etag: '"abc"',
        lastModified: 'Mon, 01 Dec 2026 00:00:00 GMT',
        retryAfterAt: 2000
      }
    }
  })
  assert.equal(normalizedCache.entries.f1?.etag, '"abc"')
  assert.equal(normalizedCache.entries.f1?.lastModified, 'Mon, 01 Dec 2026 00:00:00 GMT')
  assert.equal(normalizedCache.entries.f1?.retryAfterAt, 2000)
})
