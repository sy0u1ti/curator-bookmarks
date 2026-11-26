import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { formatParameterizedUrlPreview } from './parameterized-bookmark.js'
import { MAX_BULK_URL_REGEX_URL_LENGTH, scanBookmarksForBulkUrlReplace } from './url-bulk-replace.js'
import {
  buildParameterizedUrlSegments,
  computeStringDiffSegments,
  evaluateInlineRegexSample
} from './url-diff-segments.js'

test('computeStringDiffSegments isolates localized URL replacements and dual-ended title noise stripping', () => {
  const urlDiff = computeStringDiffSegments('http://old.example.com/docs/guide?id=7', 'https://new.example.com/docs/guide?id=7')
  assert.equal(urlDiff.changed, true)
  assert.deepEqual(urlDiff.before, [
    { kind: 'unchanged', text: 'http://' },
    { kind: 'removed', text: 'old' },
    { kind: 'unchanged', text: '.example.com/docs/guide?id=7' }
  ])
  assert.deepEqual(urlDiff.after, [
    { kind: 'unchanged', text: 'http' },
    { kind: 'added', text: 's' },
    { kind: 'unchanged', text: '://' },
    { kind: 'added', text: 'new' },
    { kind: 'unchanged', text: '.example.com/docs/guide?id=7' }
  ])

  const titleDiff = computeStringDiffSegments('(3) React Compiler Guide - Medium', 'React Compiler Guide')
  assert.equal(titleDiff.changed, true)
  assert.deepEqual(titleDiff.before, [
    { kind: 'removed', text: '(3) ' },
    { kind: 'unchanged', text: 'React Compiler Guide' },
    { kind: 'removed', text: ' - Medium' }
  ])
  assert.deepEqual(titleDiff.after, [{ kind: 'unchanged', text: 'React Compiler Guide' }])

  const same = computeStringDiffSegments('https://same.example/', 'https://same.example/')
  assert.equal(same.changed, false)
  assert.deepEqual(same.before, [{ kind: 'unchanged', text: 'https://same.example/' }])
})

test('separate edits leave the host, path and shared Unicode characters neutral', () => {
  const diff = computeStringDiffSegments('http://docs.example.com/v1/guide', 'https://docs.example.com/v2/guide')
  assert.deepEqual(diff.before.filter(part => part.kind === 'removed').map(part => part.text), ['1'])
  assert.deepEqual(diff.after.filter(part => part.kind === 'added').map(part => part.text), ['s', '2'])
  assert.ok(diff.after.some(part => part.kind === 'unchanged' && part.text === '://docs.example.com/v'))
  const unicode = computeStringDiffSegments('🫐旧版🦊中文🪴尾部', '🚀新版🦊中文🌼尾部')
  assert.deepEqual(unicode.before.filter(part => part.kind === 'unchanged').map(part => part.text), ['版🦊中文', '尾部'])
  assert.equal(unicode.after.map(part => part.text).join(''), '🚀新版🦊中文🌼尾部')
})

test('buildParameterizedUrlSegments separates static text, unfilled placeholders, and live encoded values matching formatParameterizedUrlPreview', () => {
  const raw = 'https://github.com/{org}/{repo}/issues?q=%s'
  const partial = buildParameterizedUrlSegments(raw, { org: 'openai', s: 'dark mode' })
  assert.deepEqual(
    partial.map((s) => ({ kind: s.kind, text: s.text })),
    [
      { kind: 'static', text: 'https://github.com/' },
      { kind: 'value', text: 'openai' },
      { kind: 'static', text: '/' },
      { kind: 'placeholder', text: '{repo}' },
      { kind: 'static', text: '/issues?q=' },
      { kind: 'value', text: 'dark%20mode' }
    ]
  )
  assert.equal(partial.map((s) => s.text).join(''), formatParameterizedUrlPreview(raw, { org: 'openai', s: 'dark mode' }))
})

test('evaluateInlineRegexSample highlights matches, expands $1 capture groups, and reports syntax or ReDoS errors', () => {
  const matched = evaluateInlineRegexSample({
    sampleUrl: 'http://old.example.com/docs/v1/guide',
    pattern: '^http://old\\.example\\.com/(.+)$',
    replacement: 'https://new.example.org/$1',
    caseSensitive: false
  })
  assert.equal(matched.status, 'matched')
  assert.equal(matched.matchCount, 1)
  assert.deepEqual(matched.matches[0]?.groups, ['docs/v1/guide'])
  assert.equal(matched.replacedText, 'https://new.example.org/docs/v1/guide')
  assert.ok(matched.diff.after.some((s) => s.kind === 'unchanged' && s.text.includes('/docs/v1/guide')))
  assert.ok(matched.diff.after.some((s) => s.kind === 'added'))

  const invalidSyntax = evaluateInlineRegexSample({
    sampleUrl: 'https://example.com',
    pattern: '([unclosed',
    replacement: '$1'
  })
  assert.equal(invalidSyntax.status, 'invalid')
  assert.match(invalidSyntax.error || '', /语法无效/)

  const unsafeReDoS = evaluateInlineRegexSample({
    sampleUrl: 'https://example.com',
    pattern: '(a+)+$',
    replacement: 'x'
  })
  assert.equal(unsafeReDoS.status, 'invalid')
  assert.match(unsafeReDoS.error || '', /嵌套量词/)
})

test('inline regex reports the full match count and respects the bulk scan URL length limit', () => {
  const pattern = '(a)', replacement = 'b', host = 'https://x.test/'
  for (const length of [host.length + 65, MAX_BULK_URL_REGEX_URL_LENGTH, MAX_BULK_URL_REGEX_URL_LENGTH + 1]) {
    const sampleUrl = host + 'a'.repeat(length - host.length)
    const sample = evaluateInlineRegexSample({ sampleUrl, pattern, replacement })
    const scan = scanBookmarksForBulkUrlReplace([{ id: 'sample', title: 'Sample', url: sampleUrl }], { find: pattern, replace: replacement, useRegex: true })
    if (length > MAX_BULK_URL_REGEX_URL_LENGTH) {
      assert.equal(sample.status, 'invalid')
      assert.match(sample.error ?? '', /4096.*跳过/)
      assert.equal(scan.skippedTooLongCount, 1)
    } else {
      assert.equal(sample.status, 'matched')
      assert.equal(sample.matchCount, length - host.length)
      assert.equal(sample.matches.length, 64)
      assert.equal(sample.highlightSegments.filter(part => part.matched).length, 64)
      assert.equal(sample.replacedText, scan.matches[0].nextUrl)
    }
  }
  const insertions = evaluateInlineRegexSample({ sampleUrl: host + 'a'.repeat(80), pattern: '(?=a)', replacement: 'x' })
  assert.equal(insertions.matchCount, 80)
  assert.equal(insertions.replacedText, host + 'xa'.repeat(80))
})

test('R3-4 static contracts: url-diff-segments <= 220 lines, 4px grid in UrlBulkReplacePanel, overlay exit transitions wired', () => {
  const diffSrc = readFileSync('src/shared/url-diff-segments.ts', 'utf8')
  assert.ok(diffSrc.split(/\r?\n/).length <= 220, 'url-diff-segments.ts must be <= 220 lines')

  const replaceSrc = readFileSync('src/options/components/UrlBulkReplacePanel.tsx', 'utf8')
  assert.doesNotMatch(
    replaceSrc,
    /(?:gap|gap-x|gap-y|p|px|py|pt|pb|pl|pr|m|mx|my|mt|mb|ml|mr|space-x|space-y)-\d+\.5/,
    'UrlBulkReplacePanel must not contain non-4px .5 spacing utilities'
  )
  assert.ok(replaceSrc.includes('data-inline-regex-tester="true"'))
  assert.ok(replaceSrc.includes('computeStringDiffSegments('))

  const titleSrc = readFileSync('src/options/components/TitleCleanerPanel.tsx', 'utf8')
  assert.ok(titleSrc.includes('computeStringDiffSegments('))

  const popupSrc = readFileSync('src/popup/components/PopupQuicklinkBar.tsx', 'utf8')
  assert.ok(popupSrc.includes('buildParameterizedUrlSegments('))
  assert.ok(popupSrc.includes('duration-[var(--duration-quick)]'))
  assert.ok(popupSrc.includes('motion-reduce:duration-[80ms] motion-reduce:ease-linear'))

  const newtabSrc = readFileSync('src/newtab/components/NewtabQuicklinkPopover.tsx', 'utf8')
  assert.ok(newtabSrc.includes('buildParameterizedUrlSegments('))
  assert.ok(newtabSrc.includes('MotionPanel variant="popover"'))
  assert.ok(newtabSrc.includes('onOpenChangeComplete'))
})
