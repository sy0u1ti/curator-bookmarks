import assert from 'node:assert/strict'
import test from 'node:test'
import {
  assessWaybackEligibility,
  buildWaybackAvailabilityApiUrl,
  canAppendWaybackRecoveryNote,
  formatWaybackRecoveryNote,
  formatWaybackTimestampDate,
  hasWaybackRecoveryNoteForUrl,
  lookupWaybackSnapshot,
  normalizeWaybackSnapshotUrl,
  parseWaybackAvailabilityPayload
} from './wayback-recovery.js'

test('assessWaybackEligibility allows public http/https URLs and strips fragments', () => {
  const result = assessWaybackEligibility('https://example.com/posts/legacy-guide?lang=zh#section-2')
  assert.equal(result.eligible, true)
  if (result.eligible) {
    assert.equal(result.normalizedUrl, 'https://example.com/posts/legacy-guide?lang=zh')
    assert.equal(
      result.calendarUrl,
      'https://web.archive.org/web/*/https://example.com/posts/legacy-guide?lang=zh'
    )
  }
})

test('assessWaybackEligibility blocks private networks, credentials, tokens, sensitive pages, and archive.org URLs', () => {
  const blockedUrls = [
    'http://localhost:3000/docs',
    'http://192.168.1.10/admin',
    'http://100.64.0.12/internal',
    'https://router.local/status',
    'https://alice:secret@example.com/article',
    'https://example.com/invite?access_token=abc123',
    'https://mail.google.com/mail/u/0/',
    'https://web.archive.org/web/20230514120000/https://example.com/old',
    'chrome://extensions/',
    'javascript:alert(1)'
  ]
  for (const url of blockedUrls) {
    const decision = assessWaybackEligibility(url)
    assert.equal(decision.eligible, false, `Expected ${url} to be blocked`)
  }
})

test('buildWaybackAvailabilityApiUrl safely encodes query parameters', () => {
  const apiUrl = buildWaybackAvailabilityApiUrl('https://example.com/a?b=1&c=2')
  const parsed = new URL(apiUrl)
  assert.equal(parsed.origin, 'https://archive.org')
  assert.equal(parsed.pathname, '/wayback/available')
  assert.equal(parsed.searchParams.get('url'), 'https://example.com/a?b=1&c=2')
})

test('normalizeWaybackSnapshotUrl enforces web.archive.org HTTPS and rejects spoofed hosts', () => {
  assert.equal(
    normalizeWaybackSnapshotUrl('http://web.archive.org/web/20230815123456/https://example.com/doc'),
    'https://web.archive.org/web/20230815123456/https://example.com/doc'
  )
  assert.equal(normalizeWaybackSnapshotUrl('https://evil.example/web/20230815/https://example.com'), '')
  assert.equal(normalizeWaybackSnapshotUrl('https://web.archive.org.evil.com/web/20230815/x'), '')
  assert.equal(normalizeWaybackSnapshotUrl('https://user:pass@web.archive.org/web/20230815/x'), '')
  assert.equal(normalizeWaybackSnapshotUrl('https://web.archive.org/details/something'), '')
})

test('formatWaybackTimestampDate validates calendar dates strictly', () => {
  assert.equal(formatWaybackTimestampDate('20240229102030'), '2024-02-29')
  assert.equal(formatWaybackTimestampDate('20230229102030'), '')
  assert.equal(formatWaybackTimestampDate('19900101000000'), '')
  assert.equal(formatWaybackTimestampDate('abc'), '')
})

test('parseWaybackAvailabilityPayload parses valid 200 snapshot and rejects 404 or missing snapshots', () => {
  const valid = parseWaybackAvailabilityPayload({
    archived_snapshots: {
      closest: {
        available: true,
        url: 'http://web.archive.org/web/20230514120000/https://example.com/post',
        timestamp: '20230514120000',
        status: '200'
      }
    }
  })
  assert.equal(valid.found, true)
  if (valid.found) {
    assert.equal(valid.snapshot.url, 'https://web.archive.org/web/20230514120000/https://example.com/post')
    assert.equal(valid.snapshot.formattedDate, '2023-05-14')
  }

  const badStatus = parseWaybackAvailabilityPayload({
    archived_snapshots: {
      closest: {
        available: true,
        url: 'https://web.archive.org/web/20230514120000/https://example.com/post',
        timestamp: '20230514120000',
        status: '404'
      }
    }
  })
  assert.equal(badStatus.found, false)

  const empty = parseWaybackAvailabilityPayload({ archived_snapshots: {} })
  assert.equal(empty.found, false)
})

test('lookupWaybackSnapshot calls archive.org with credentials omit and returns structured result', async () => {
  let seenUrl = ''
  let seenInit: RequestInit | undefined
  const fakeFetch: typeof fetch = async (input, init) => {
    seenUrl = String(input)
    seenInit = init
    return new Response(
      JSON.stringify({
        archived_snapshots: {
          closest: {
            available: true,
            url: 'http://web.archive.org/web/20221103083000/https://example.com/old-article',
            timestamp: '20221103083000',
            status: '200'
          }
        }
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  }

  const result = await lookupWaybackSnapshot('https://example.com/old-article#top', { fetchImpl: fakeFetch })
  assert.equal(seenInit?.credentials, 'omit')
  assert.equal(seenInit?.referrerPolicy, 'no-referrer')
  assert.ok(seenUrl.includes('https%3A%2F%2Fexample.com%2Fold-article'))
  assert.ok(!seenUrl.includes('%23top'))
  assert.equal(result.ok, true)
  if (result.ok && result.found) {
    assert.equal(result.snapshot.formattedDate, '2022-11-03')
    assert.equal(
      result.snapshot.url,
      'https://web.archive.org/web/20221103083000/https://example.com/old-article'
    )
  }
})

test('formatWaybackRecoveryNote and hasWaybackRecoveryNoteForUrl preserve original URL cleanly', () => {
  const note = formatWaybackRecoveryNote('https://example.com/old', '2023-05-14')
  assert.equal(note, '原失效链接（已通过时光机 2023-05-14 存档恢复）：https://example.com/old')
  assert.equal(hasWaybackRecoveryNoteForUrl(note, 'https://example.com/old'), true)
  assert.equal(hasWaybackRecoveryNoteForUrl('其他笔记', 'https://example.com/old'), false)
  assert.equal(
    hasWaybackRecoveryNoteForUrl(
      formatWaybackRecoveryNote('https://example.com/post/10', '2023-05-14'),
      'https://example.com/post/1'
    ),
    false
  )
  assert.equal(
    hasWaybackRecoveryNoteForUrl('参考链接：https://example.com/old', 'https://example.com/old'),
    false
  )
  assert.equal(canAppendWaybackRecoveryNote('短备注', note, 1000), true)
  assert.equal(canAppendWaybackRecoveryNote('备'.repeat(980), note, 1000), false)
})

test('normalizeWaybackSnapshotUrl rejects non-standard ports and side-effecting /web/save paths', () => {
  assert.equal(
    normalizeWaybackSnapshotUrl('https://web.archive.org:8443/web/20231001120000/https://example.com'),
    ''
  )
  assert.equal(
    normalizeWaybackSnapshotUrl('https://web.archive.org/web/save/https://example.com'),
    ''
  )
  assert.equal(
    normalizeWaybackSnapshotUrl('https://web.archive.org/web/20231001120000id_/https://example.com/doc'),
    'https://web.archive.org/web/20231001120000id_/https://example.com/doc'
  )
  assert.equal(
    normalizeWaybackSnapshotUrl('http://web.archive.org:80/web/*/https://example.com/doc'),
    'https://web.archive.org/web/*/https://example.com/doc'
  )
})

test('lookupWaybackSnapshot falls back to tracking-stripped URL when verbatim lookup misses and retries transient 503', async () => {
  const seenUrls: string[] = []
  let callIndex = 0
  const fakeFetch: typeof fetch = async (input) => {
    const reqUrl = String(input)
    seenUrls.push(reqUrl)
    callIndex += 1
    // First call: transient 503 on dirty URL -> retry succeeds with empty snapshot -> fallback to cleaned URL succeeds
    if (callIndex === 1) {
      return new Response('Service Unavailable', { status: 503, headers: { 'Retry-After': '0' } })
    }
    const targetParam = new URL(reqUrl).searchParams.get('url') || ''
    if (targetParam.includes('utm_source')) {
      return new Response(JSON.stringify({ archived_snapshots: {} }), { status: 200 })
    }
    return new Response(
      JSON.stringify({
        archived_snapshots: {
          closest: {
            available: true,
            url: 'http://web.archive.org/web/20230912101500/https://example.com/post',
            timestamp: '20230912101500',
            status: '200'
          }
        }
      }),
      { status: 200 }
    )
  }

  const result = await lookupWaybackSnapshot('https://example.com/post?utm_source=twitter&fbclid=abc', {
    fetchImpl: fakeFetch,
    retryBaseDelayMs: 1
  })
  assert.equal(seenUrls.length, 3)
  assert.equal(result.ok, true)
  if (result.ok && result.found) {
    assert.equal(result.snapshot.formattedDate, '2023-09-12')
    assert.equal(result.snapshot.url, 'https://web.archive.org/web/20230912101500/https://example.com/post')
    assert.equal(result.calendarUrl, 'https://web.archive.org/web/*/https://example.com/post')
  }
})
