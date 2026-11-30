import assert from 'node:assert/strict'
import test from 'node:test'
import {
  MAX_BULK_EXTRACTED_LINKS,
  MAX_BULK_EXTRACT_INPUT_CHARS,
  cleanExistingBulkImportUrls,
  collectNormalizedExistingUrls,
  extractBulkLinksFromText,
  normalizeBulkImportUrl
} from './bulk-link-extractor.js'

test('normalizeBulkImportUrl accepts only http/https with valid hostnames and normalizes host casing', () => {
  assert.equal(
    normalizeBulkImportUrl('HTTPS://Example.COM:443/docs/Guide?tab=1'),
    'https://example.com/docs/Guide?tab=1'
  )
  assert.equal(
    normalizeBulkImportUrl('http://LOCALHOST:3000/dashboard'),
    'http://localhost:3000/dashboard'
  )
  assert.equal(normalizeBulkImportUrl('javascript:alert(1)'), null)
  assert.equal(normalizeBulkImportUrl('data:text/html,<script>alert(1)</script>'), null)
  assert.equal(normalizeBulkImportUrl('file:///etc/passwd'), null)
  assert.equal(normalizeBulkImportUrl('chrome://bookmarks'), null)
  assert.equal(normalizeBulkImportUrl('vbscript:msgbox(1)'), null)
  assert.equal(normalizeBulkImportUrl('not a url'), null)
  assert.equal(normalizeBulkImportUrl(''), null)
})

test('extractBulkLinksFromText parses Markdown links including balanced parentheses and nested brackets', () => {
  const input = [
    '- [TypeScript Wiki](https://en.wikipedia.org/wiki/TypeScript_(programming_language))',
    'Check [[2026] Architecture Notes](https://docs.example.com/spec_(v2)/overview "Spec") and [MDN](<https://developer.mozilla.org/en-US/docs/Web/API/URL_(ref)>).'
  ].join('\n')

  const result = extractBulkLinksFromText(input)

  assert.equal(result.items.length, 3)
  assert.equal(result.items[0]?.title, 'TypeScript Wiki')
  assert.equal(
    result.items[0]?.url,
    'https://en.wikipedia.org/wiki/TypeScript_(programming_language)'
  )
  assert.equal(result.items[0]?.sourceFormat, 'markdown')

  assert.equal(result.items[1]?.title, '[2026] Architecture Notes')
  assert.equal(result.items[1]?.url, 'https://docs.example.com/spec_(v2)/overview')

  assert.equal(result.items[2]?.title, 'MDN')
  assert.equal(
    result.items[2]?.url,
    'https://developer.mozilla.org/en-US/docs/Web/API/URL_(ref)'
  )
})

test('extractBulkLinksFromText parses HTML anchors, strips inner tags, and decodes HTML entities', () => {
  const input = [
    '<a href="https://news.example.com/post?id=42&amp;lang=zh" target="_blank"><span>React</span> &amp; <b>TypeScript</b> &lt;Guide&gt;</a>',
    "<A HREF='https://quotes.example.com/article'>It&#39;s &quot;Clean&quot;</A>"
  ].join('\n')

  const result = extractBulkLinksFromText(input)

  assert.equal(result.items.length, 2)
  assert.equal(result.items[0]?.url, 'https://news.example.com/post?id=42&lang=zh')
  assert.equal(result.items[0]?.title, 'React & TypeScript <Guide>')
  assert.equal(result.items[0]?.sourceFormat, 'html')

  assert.equal(result.items[1]?.url, 'https://quotes.example.com/article')
  assert.equal(result.items[1]?.title, 'It\'s "Clean"')
  assert.equal(result.items[1]?.sourceFormat, 'html')
})

test('extractBulkLinksFromText parses OneTab and title-first delimited lines while stripping list markers', () => {
  const input = [
    'https://onetab.example.com/a | OneTab Pipe Title',
    '- https://onetab.example.com/b - OneTab Dash Title',
    '- Frontend Guide | https://titlefirst.example.com/pipe',
    '1. Design Tokens - https://titlefirst.example.com/dash',
    '• API Reference: https://titlefirst.example.com/colon',
    '* 中文文档：https://titlefirst.example.com/zh-colon'
  ].join('\n')

  const result = extractBulkLinksFromText(input)

  assert.equal(result.items.length, 6)
  assert.deepEqual(
    result.items.map((item) => ({
      title: item.title,
      url: item.url,
      sourceFormat: item.sourceFormat
    })),
    [
      { title: 'OneTab Pipe Title', url: 'https://onetab.example.com/a', sourceFormat: 'delimited' },
      { title: 'OneTab Dash Title', url: 'https://onetab.example.com/b', sourceFormat: 'delimited' },
      { title: 'Frontend Guide', url: 'https://titlefirst.example.com/pipe', sourceFormat: 'delimited' },
      { title: 'Design Tokens', url: 'https://titlefirst.example.com/dash', sourceFormat: 'delimited' },
      { title: 'API Reference', url: 'https://titlefirst.example.com/colon', sourceFormat: 'delimited' },
      { title: '中文文档', url: 'https://titlefirst.example.com/zh-colon', sourceFormat: 'delimited' }
    ]
  )
})

test('extractBulkLinksFromText handles messy chat logs with Chinese punctuation and balanced bare URL parens', () => {
  const input = [
    '看这个：https://example.com/a，还有https://example.com/b！',
    '推荐阅读（https://en.wikipedia.org/wiki/Rust_(programming_language)）以及(https://example.com/notes_(1)).',
    '带中文路径 https://zh.wikipedia.org/wiki/%E4%B9%A6%E7%AD%BE；真好用！'
  ].join('\n')

  const result = extractBulkLinksFromText(input)

  assert.equal(result.items.length, 5)
  assert.deepEqual(
    result.items.map((item) => item.url),
    [
      'https://example.com/a',
      'https://example.com/b',
      'https://en.wikipedia.org/wiki/Rust_(programming_language)',
      'https://example.com/notes_(1)',
      'https://zh.wikipedia.org/wiki/%E4%B9%A6%E7%AD%BE'
    ]
  )
  assert.equal(result.items[0]?.title, 'example.com/a')
  assert.equal(result.items[4]?.title, 'zh.wikipedia.org/wiki/书签')
})

test('extractBulkLinksFromText rejects unsafe schemes across Markdown, HTML, and bare text', () => {
  const input = [
    '[XSS](javascript:alert(1))',
    '<a href="data:text/html,&lt;script&gt;alert(1)&lt;/script&gt;">Data URI</a>',
    'file:///Users/dev/secrets.txt',
    'chrome://settings/passwords',
    'vbscript:msgbox(1)',
    'javascript:void(0)',
    'https://safe.example.com/ok'
  ].join('\n')

  const result = extractBulkLinksFromText(input)

  assert.equal(result.items.length, 1)
  assert.equal(result.items[0]?.url, 'https://safe.example.com/ok')
  assert.equal(result.rejectedUnsafeCount, 6)
})

test('extractBulkLinksFromText cleans tracking parameters by default and supports disabling cleaning', () => {
  const input = [
    '[Article](https://blog.example.com/post?id=7&utm_source=wechat&fbclid=xyz)',
    'https://www.bilibili.com/video/BV1xx411c7mD?p=2&spm_id_from=333.999.0.0&vd_source=abc123'
  ].join('\n')

  const cleanedResult = extractBulkLinksFromText(input)
  assert.equal(cleanedResult.items.length, 2)
  assert.equal(cleanedResult.trackingCleanedCount, 2)
  assert.equal(cleanedResult.items[0]?.url, 'https://blog.example.com/post?id=7')
  assert.equal(cleanedResult.items[0]?.trackingCleaned, true)
  assert.equal(cleanedResult.items[0]?.removedParamsCount, 2)
  assert.equal(cleanedResult.items[1]?.url, 'https://www.bilibili.com/video/BV1xx411c7mD?p=2')
  assert.equal(cleanedResult.items[1]?.trackingCleaned, true)
  assert.equal(cleanedResult.items[1]?.removedParamsCount, 2)

  const uncleanedResult = extractBulkLinksFromText(input, { cleanTrackingParams: false })
  assert.equal(uncleanedResult.trackingCleanedCount, 0)
  assert.equal(
    uncleanedResult.items[0]?.url,
    'https://blog.example.com/post?id=7&utm_source=wechat&fbclid=xyz'
  )
  assert.equal(uncleanedResult.items[0]?.trackingCleaned, false)
  assert.equal(uncleanedResult.items[0]?.removedParamsCount, 0)
})

test('extractBulkLinksFromText deduplicates case-insensitively and upgrades title from later duplicate', () => {
  const input = [
    'https://EXAMPLE.COM/guide?utm_source=share',
    'https://example.com/guide?utm_medium=email',
    '[Complete Guide](https://example.com/guide)',
    'https://example.com/guide | Should Not Overwrite Earlier Explicit Title'
  ].join('\n')

  const result = extractBulkLinksFromText(input)

  assert.equal(result.items.length, 1)
  assert.equal(result.duplicateInInputCount, 3)
  assert.equal(result.items[0]?.title, 'Complete Guide')
  assert.equal(result.items[0]?.hasExplicitTitle, true)
})

test('collectNormalizedExistingUrls and extractBulkLinksFromText detect existing bookmarks accurately', () => {
  const bookmarkTree = [
    {
      id: '0',
      title: '',
      children: [
        {
          id: '1',
          title: '书签栏',
          children: [
            { id: '10', title: 'Existing Docs', url: 'https://DOCS.EXAMPLE.COM/start' },
            { id: '11', title: 'Unsafe Bookmark', url: 'javascript:alert(1)' },
            {
              id: '12',
              title: '阅读',
              children: [
                { id: '13', title: 'Root Home', url: 'https://existing-root.example.com' }
              ]
            }
          ]
        }
      ]
    }
  ]

  const existingUrls = collectNormalizedExistingUrls(bookmarkTree)
  assert.equal(existingUrls.size, 2)
  assert.equal(existingUrls.has('https://docs.example.com/start'), true)
  assert.equal(existingUrls.has('https://existing-root.example.com/'), true)

  const result = extractBulkLinksFromText(
    [
      'https://docs.example.com/start?utm_source=feed',
      'https://existing-root.example.com/',
      'https://brand-new.example.com/page'
    ].join('\n'),
    { existingUrls }
  )

  assert.equal(result.totalFoundCount, 3)
  assert.equal(result.existingInLibraryCount, 2)
  assert.equal(result.newCount, 1)
  assert.equal(result.items[0]?.existsInBookmarks, true)
  assert.equal(result.items[1]?.existsInBookmarks, true)
  assert.equal(result.items[2]?.existsInBookmarks, false)
})

test('tracking cleanup compares the same keys on both sides without changing the stored URL', () => {
  const stored = 'https://docs.example.com/start?id=7&utm_source=feed'
  const otherSource = stored.replace('feed', 'mail')
  const input = [stored, otherSource, stored.replace('id=7', 'id=8'), stored + '#chapter'].join('\n')
  const originalUrls = collectNormalizedExistingUrls([{ url: stored }])
  const cleaned = extractBulkLinksFromText(input, { existingUrls: cleanExistingBulkImportUrls(originalUrls) })
  assert.deepEqual([cleaned.duplicateInInputCount, cleaned.existingInLibraryCount, cleaned.newCount], [1, 1, 2])
  assert.deepEqual(cleaned.items.map(item => [item.url, item.existsInBookmarks]), [
    ['https://docs.example.com/start?id=7', true],
    ['https://docs.example.com/start?id=8', false],
    ['https://docs.example.com/start?id=7#chapter', false]
  ])
  const raw = extractBulkLinksFromText(input, { cleanTrackingParams: false, existingUrls: originalUrls })
  assert.deepEqual([raw.duplicateInInputCount, raw.existingInLibraryCount, raw.newCount], [0, 1, 3])
  assert.deepEqual(raw.items.slice(0, 2).map(item => [item.url, item.existsInBookmarks]), [
    [stored, true], [otherSource, false]
  ])
  assert.deepEqual([...originalUrls], [stored])
})

test('extractBulkLinksFromText handles empty input and enforces MAX_BULK_EXTRACTED_LINKS cap', () => {
  const emptyResult = extractBulkLinksFromText('   \n\t  ')
  assert.deepEqual(emptyResult, {
    items: [],
    totalFoundCount: 0,
    newCount: 0,
    existingInLibraryCount: 0,
    duplicateInInputCount: 0,
    trackingCleanedCount: 0,
    rejectedUnsafeCount: 0,
    truncatedCount: 0
  })

  const totalGenerated = MAX_BULK_EXTRACTED_LINKS + 25
  const largeLines: string[] = []
  for (let lineIndex = 1; lineIndex <= totalGenerated; lineIndex += 1) {
    largeLines.push(`https://bulk.example.com/item/${lineIndex}`)
  }
  largeLines.push(`https://bulk.example.com/item/${totalGenerated}`)

  const cappedResult = extractBulkLinksFromText(largeLines.join('\n'))
  assert.equal(cappedResult.items.length, MAX_BULK_EXTRACTED_LINKS)
  assert.equal(cappedResult.totalFoundCount, MAX_BULK_EXTRACTED_LINKS)
  assert.equal(cappedResult.truncatedCount, 25)
  assert.equal(cappedResult.duplicateInInputCount, 1)
})

test('extractBulkLinksFromText preserves mixed-format document order even with emoji characters', () => {
  const input = [
    '🚀 [First Markdown](https://order.example.com/1)',
    '📌 https://order.example.com/2 | Second OneTab',
    '✨ <a href="https://order.example.com/3">Third HTML</a>',
    '🔥 看看这个：https://order.example.com/4！'
  ].join('\n')

  const result = extractBulkLinksFromText(input)

  assert.deepEqual(
    result.items.map((item) => item.url),
    [
      'https://order.example.com/1',
      'https://order.example.com/2',
      'https://order.example.com/3',
      'https://order.example.com/4'
    ]
  )
})

test('normalizeBulkImportUrl rejects malformed hostnames and credential URLs while accepting valid hosts', () => {
  const rejectedUrls = [
    'https://.',
    'https://..',
    'https://-bad/test',
    'https://-bad.example.com/test',
    'https://bad-.example.com/test',
    'https://_/path',
    'https://a_b.example.com/path',
    'https://example..com/a',
    'https://example.com./a',
    'https://intranet/path',
    'https://admin:secret@internal.example.com/',
    'https://user@example.com/private',
    'https://:pass@example.com/private'
  ]

  for (const invalidUrl of rejectedUrls) {
    assert.equal(normalizeBulkImportUrl(invalidUrl), null, `should reject: ${invalidUrl}`)
  }

  assert.equal(normalizeBulkImportUrl('http://localhost:8080/app'), 'http://localhost:8080/app')
  assert.equal(normalizeBulkImportUrl('http://127.0.0.1:3000/api'), 'http://127.0.0.1:3000/api')
  assert.equal(normalizeBulkImportUrl('http://192.168.0.1/status'), 'http://192.168.0.1/status')
  assert.equal(normalizeBulkImportUrl('http://[::1]:8080/test'), 'http://[::1]:8080/test')
  assert.equal(normalizeBulkImportUrl('https://[2001:db8::1]/docs'), 'https://[2001:db8::1]/docs')
  assert.equal(
    normalizeBulkImportUrl('https://例子.测试/文档'),
    'https://xn--fsqu00a.xn--0zwm56d/%E6%96%87%E6%A1%A3'
  )
  assert.equal(
    normalizeBulkImportUrl('https://sub-domain.example.co.uk/guide'),
    'https://sub-domain.example.co.uk/guide'
  )
})

test('extractBulkLinksFromText stays linear on pathological space padding, unclosed brackets, and unclosed anchors', () => {
  const spacePaddedLine = `Title${' '.repeat(40_000)}https://space-pad.example.com/page`
  const unclosedBracketFlood = `${'[\n'.repeat(25_000)}[Recovered](https://bracket.example.com/ok)`
  const unclosedAnchorFlood = `${'<a href="https://unclosed.example.com">'.repeat(2_000)}<a href="https://anchor.example.com/ok">Anchor OK</a>`
  const unclosedAnchorWithoutClosingTag = '<a href="https://never-closed.example.com">'.repeat(2_000)

  const startedAt = performance.now()
  const spaceResult = extractBulkLinksFromText(spacePaddedLine)
  const bracketResult = extractBulkLinksFromText(unclosedBracketFlood)
  const anchorResult = extractBulkLinksFromText(unclosedAnchorFlood)
  const anchorNoCloseResult = extractBulkLinksFromText(unclosedAnchorWithoutClosingTag)
  const elapsedMs = performance.now() - startedAt

  assert.ok(elapsedMs < 200, `expected pathological inputs to complete in <200ms, got ${elapsedMs.toFixed(1)}ms`)
  assert.equal(spaceResult.items.length, 1)
  assert.equal(spaceResult.items[0]?.url, 'https://space-pad.example.com/page')
  assert.equal(bracketResult.items.length, 1)
  assert.equal(bracketResult.items[0]?.url, 'https://bracket.example.com/ok')
  assert.equal(bracketResult.items[0]?.title, 'Recovered')
  const recoveredAnchor = anchorResult.items.find(
    (item) => item.url === 'https://anchor.example.com/ok'
  )
  assert.ok(recoveredAnchor)
  assert.equal(recoveredAnchor.title, 'Anchor OK')
  assert.equal(recoveredAnchor.sourceFormat, 'html')
  assert.equal(anchorNoCloseResult.items.length, 1)
  assert.equal(anchorNoCloseResult.items[0]?.url, 'https://never-closed.example.com')
})

test('extractBulkLinksFromText enforces MAX_BULK_EXTRACT_INPUT_CHARS cap and sets inputTruncated', () => {
  const paddingLine = 'padding text without any link '.repeat(5)
  const oversizedLines: string[] = ['https://first.example.com/ok']
  let totalChars = oversizedLines[0].length
  while (totalChars <= MAX_BULK_EXTRACT_INPUT_CHARS + 5_000) {
    oversizedLines.push(paddingLine)
    totalChars += paddingLine.length + 1
  }
  oversizedLines.push('https://after-cap.example.com/ignored')
  const oversizedText = oversizedLines.join('\n')

  const startedAt = performance.now()
  const result = extractBulkLinksFromText(oversizedText)
  const elapsedMs = performance.now() - startedAt

  assert.ok(elapsedMs < 200, `expected capped extraction to complete quickly, got ${elapsedMs.toFixed(1)}ms`)
  assert.equal(result.inputTruncated, true)
  assert.deepEqual(
    result.items.map((item) => item.url),
    ['https://first.example.com/ok']
  )
})
