import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildBookmarkHighlightEntries,
  collectHighlightTags,
  exportHighlightsToMarkdown,
  filterBookmarkHighlightEntries,
  parseBookmarkNotesBlocks,
  removeHighlightClipFromNotes,
  replaceBookmarkPlainNotesPreservingClips,
  resolveHighlightEntryStoredNotes,
  type BookmarkHighlightEntry
} from './bookmark-highlights.js'
import type { BookmarkTagIndex, BookmarkTagRecord } from './bookmark-tags.js'
import type { BookmarkRecord } from './types.js'

function makeBookmark(overrides: Partial<BookmarkRecord> & { id: string; url: string }): BookmarkRecord {
  return {
    id: overrides.id,
    title: overrides.title ?? 'Sample Page',
    url: overrides.url,
    displayUrl: overrides.displayUrl ?? overrides.url,
    normalizedTitle: overrides.normalizedTitle ?? (overrides.title ?? 'sample page').toLowerCase(),
    normalizedUrl: overrides.normalizedUrl ?? overrides.url.toLowerCase(),
    duplicateKey: overrides.duplicateKey ?? overrides.url.toLowerCase(),
    domain: overrides.domain ?? '',
    path: overrides.path ?? '书签栏 / 技术',
    ancestorIds: overrides.ancestorIds ?? ['1'],
    parentId: overrides.parentId ?? '1',
    index: overrides.index ?? 0,
    dateAdded: overrides.dateAdded ?? 1_700_000_000_000
  }
}

function makeTagRecord(
  overrides: Partial<BookmarkTagRecord> & { bookmarkId: string; url: string }
): BookmarkTagRecord {
  return {
    schemaVersion: 1,
    bookmarkId: overrides.bookmarkId,
    url: overrides.url,
    normalizedUrl: overrides.normalizedUrl ?? overrides.url,
    duplicateKey: overrides.duplicateKey ?? overrides.url,
    title: overrides.title ?? 'Tagged Page',
    path: overrides.path ?? '书签栏',
    summary: overrides.summary ?? '',
    contentType: overrides.contentType ?? '',
    topics: overrides.topics ?? [],
    tags: overrides.tags ?? [],
    manualTags: overrides.manualTags,
    manualUpdatedAt: overrides.manualUpdatedAt,
    notes: overrides.notes,
    notesUpdatedAt: overrides.notesUpdatedAt,
    aliases: overrides.aliases ?? [],
    confidence: overrides.confidence ?? 0,
    source: overrides.source ?? 'manual',
    model: overrides.model ?? '',
    extraction: overrides.extraction ?? { status: 'ok', source: 'manual', warnings: [] },
    generatedAt: overrides.generatedAt ?? 1_700_000_000_000,
    updatedAt: overrides.updatedAt ?? 1_700_000_000_000
  }
}

test('parseBookmarkNotesBlocks parses single and multi-clip highlights with text fragments', () => {
  const rawNotes = [
    '> Local-first software keeps user data on device.',
    'https://docs.example.com/guide#:~:text=Local%2Dfirst%20software',
    '',
    '> First line of quote',
    '> Second line of quote',
    'https://docs.example.com/guide#:~:text=First,quote',
    '',
    '> Quote without deep link'
  ].join('\n')

  const parsed = parseBookmarkNotesBlocks(rawNotes)
  assert.equal(parsed.clips.length, 3)
  assert.deepEqual(parsed.clips[0], {
    quote: 'Local-first software keeps user data on device.',
    fragmentUrl: 'https://docs.example.com/guide#:~:text=Local%2Dfirst%20software',
    blockIndex: 0
  })
  assert.deepEqual(parsed.clips[1], {
    quote: 'First line of quote\nSecond line of quote',
    fragmentUrl: 'https://docs.example.com/guide#:~:text=First,quote',
    blockIndex: 1
  })
  assert.deepEqual(parsed.clips[2], {
    quote: 'Quote without deep link',
    fragmentUrl: '',
    blockIndex: 2
  })
  assert.equal(parsed.plainNotes, '')
})

test('parseBookmarkNotesBlocks separates mixed plain notes and preserves extra non-URL lines', () => {
  const rawNotes = [
    '阅读前的思考：重点看架构取舍。',
    '',
    '> Simplicity scales better than hidden magic.',
    'https://blog.example.com/post',
    '附注：这段值得在周会分享。',
    '',
    '总结：下周落地到扩展设置页。'
  ].join('\n')

  const parsed = parseBookmarkNotesBlocks(rawNotes)
  assert.equal(parsed.clips.length, 1)
  assert.deepEqual(parsed.clips[0], {
    quote: 'Simplicity scales better than hidden magic.',
    fragmentUrl: 'https://blog.example.com/post',
    blockIndex: 1
  })
  assert.equal(
    parsed.plainNotes,
    '阅读前的思考：重点看架构取舍。\n\n附注：这段值得在周会分享。\n\n总结：下周落地到扩展设置页。'
  )
})

test('parseBookmarkNotesBlocks rejects unsafe protocols in clip URLs', () => {
  const rawNotes = [
    '> Javascript link attempt',
    'javascript:alert(1)',
    '',
    '> Data URI attempt',
    'data:text/html,<script>alert(1)</script>',
    '',
    '> Chrome internal URL attempt',
    'chrome://settings/passwords',
    '',
    '> File protocol attempt',
    'file:///etc/passwd'
  ].join('\n')

  const parsed = parseBookmarkNotesBlocks(rawNotes)
  assert.equal(parsed.clips.length, 4)
  for (const clip of parsed.clips) {
    assert.equal(clip.fragmentUrl, '')
  }
})

test('removeHighlightClipFromNotes deletes only the targeted clip without corrupting peers', () => {
  const rawNotes = [
    '开头笔记',
    '',
    '> 第一条摘录',
    'https://example.com/a#:~:text=1',
    '',
    '> 第二条摘录',
    'https://example.com/a#:~:text=2',
    '',
    '结尾总结'
  ].join('\n')

  const afterRemovingFirstClip = removeHighlightClipFromNotes(rawNotes, 1)
  assert.equal(
    afterRemovingFirstClip,
    ['开头笔记', '', '> 第二条摘录', 'https://example.com/a#:~:text=2', '', '结尾总结'].join('\n')
  )

  const afterRemovingPlainBlock = removeHighlightClipFromNotes(rawNotes, 0)
  assert.equal(afterRemovingPlainBlock, rawNotes)

  const afterOutOfRange = removeHighlightClipFromNotes(rawNotes, 99)
  assert.equal(afterOutOfRange, rawNotes)

  const singleClip = '> 唯一摘录\nhttps://example.com/only#:~:text=only'
  assert.equal(removeHighlightClipFromNotes(singleClip, 0), '')

  const clipWithExtraNote = '> 摘录句子\nhttps://example.com/x\n顺手写的一句想法'
  assert.equal(removeHighlightClipFromNotes(clipWithExtraNote, 0), '顺手写的一句想法')
})

test('buildBookmarkHighlightEntries joins live bookmarks, URL fallbacks, and safe orphans', () => {
  const bookmarks: BookmarkRecord[] = [
    makeBookmark({
      id: 'bm-1',
      title: 'React Compiler Guide',
      url: 'https://www.react.dev/learn/react-compiler',
      path: '书签栏 / 前端'
    }),
    makeBookmark({
      id: 'bm-2',
      title: 'Migrated Article',
      url: 'https://engineering.example.com/article?utm_source=newsletter',
      normalizedUrl: 'https://engineering.example.com/article',
      path: '书签栏 / 工程'
    }),
    makeBookmark({
      id: 'bm-empty',
      title: 'No Notes Bookmark',
      url: 'https://empty.example.com/'
    })
  ]

  const tagIndex: BookmarkTagIndex = {
    version: 1,
    updatedAt: 5000,
    records: {
      'bm-1': makeTagRecord({
        bookmarkId: 'bm-1',
        url: 'https://www.react.dev/learn/react-compiler',
        tags: ['AI标签'],
        manualTags: ['前端', 'React'],
        notes: '> Automatic memoization\nhttps://www.react.dev/learn/react-compiler#:~:text=Automatic',
        manualUpdatedAt: 2000,
        notesUpdatedAt: 3500,
        updatedAt: 3500
      }),
      'bm-2': makeTagRecord({
        bookmarkId: 'bm-2',
        url: 'https://engineering.example.com/article',
        manualTags: ['架构'],
        notes: ''
      }),
      'old-bm-2': makeTagRecord({
        bookmarkId: 'old-bm-2',
        url: 'https://engineering.example.com/article',
        normalizedUrl: 'https://engineering.example.com/article',
        tags: ['旧标签'],
        notes: '通过 URL 回退找回的笔记内容',
        manualUpdatedAt: 4200,
        updatedAt: 4000
      }),
      'orphan-safe': makeTagRecord({
        bookmarkId: 'orphan-safe',
        title: 'Deleted Bookmark With Notes',
        url: 'https://www.archive.example.org/essay',
        path: '旧目录',
        tags: ['归档'],
        notes: '> Valuable insight from archived page',
        updatedAt: 2500
      }),
      'orphan-unsafe': makeTagRecord({
        bookmarkId: 'orphan-unsafe',
        title: 'Unsafe Orphan',
        url: 'javascript:alert(1)',
        notes: 'Should never appear'
      }),
      'bm-empty': makeTagRecord({
        bookmarkId: 'bm-empty',
        url: 'https://empty.example.com/',
        manualTags: ['空白'],
        notes: '   '
      })
    }
  }

  const entries = buildBookmarkHighlightEntries(bookmarks, tagIndex)
  assert.equal(entries.length, 3)

  assert.equal(entries[0].bookmarkId, 'bm-2')
  assert.equal(entries[0].domain, 'engineering.example.com')
  assert.deepEqual(entries[0].tags, ['架构'])
  assert.equal(entries[0].plainNotes, '通过 URL 回退找回的笔记内容')
  assert.equal(entries[0].updatedAt, 4200)
  assert.equal(entries[0].existsInBookmarks, true)

  assert.equal(entries[1].bookmarkId, 'bm-1')
  assert.equal(entries[1].domain, 'react.dev')
  assert.deepEqual(entries[1].tags, ['前端', 'React'])
  assert.equal(entries[1].clips.length, 1)
  assert.equal(entries[1].updatedAt, 3500)
  assert.equal(entries[1].existsInBookmarks, true)

  assert.equal(entries[2].bookmarkId, 'orphan-safe')
  assert.equal(entries[2].domain, 'archive.example.org')
  assert.deepEqual(entries[2].tags, ['归档'])
  assert.equal(entries[2].existsInBookmarks, false)
})

test('filterBookmarkHighlightEntries filters by mode, tag, query, and sorts stably', () => {
  const entries: BookmarkHighlightEntry[] = [
    {
      bookmarkId: 'entry-a',
      sourceRecordId: 'entry-a',
      fallbackOrphanIds: [],
      title: 'Beta Design System',
      url: 'https://design.example.com/tokens',
      domain: 'design.example.com',
      path: '书签栏 / 设计',
      tags: ['设计', 'UI'],
      notes: '> Tokenized radius scale\nhttps://design.example.com/tokens#:~:text=Tokenized',
      clips: [
        {
          quote: 'Tokenized radius scale',
          fragmentUrl: 'https://design.example.com/tokens#:~:text=Tokenized',
          blockIndex: 0
        }
      ],
      plainNotes: '',
      updatedAt: 3000,
      existsInBookmarks: true
    },
    {
      bookmarkId: 'entry-b',
      sourceRecordId: 'entry-b',
      fallbackOrphanIds: [],
      title: 'Alpha TypeScript Notes',
      url: 'https://ts.example.com/handbook',
      domain: 'ts.example.com',
      path: '书签栏 / 前端',
      tags: ['前端', 'UI'],
      notes: '纯手写备注：重点掌握条件类型',
      clips: [],
      plainNotes: '纯手写备注：重点掌握条件类型',
      updatedAt: 5000,
      existsInBookmarks: true
    },
    {
      bookmarkId: 'entry-c',
      sourceRecordId: 'entry-c',
      fallbackOrphanIds: [],
      title: 'Gamma Performance Deep Dive',
      url: 'https://perf.example.com/rendering',
      domain: 'perf.example.com',
      path: '书签栏 / 性能',
      tags: ['前端'],
      notes: '> Clip one\n\n> Clip two\n\n附带性能分析备注',
      clips: [
        { quote: 'Clip one', fragmentUrl: '', blockIndex: 0 },
        { quote: 'Clip two', fragmentUrl: '', blockIndex: 1 }
      ],
      plainNotes: '附带性能分析备注',
      updatedAt: 4000,
      existsInBookmarks: true
    }
  ]

  const clipsOnly = filterBookmarkHighlightEntries(entries, {
    mode: 'clips-only',
    query: '',
    tag: '',
    sort: 'clips-desc'
  })
  assert.deepEqual(clipsOnly.map((entry) => entry.bookmarkId), ['entry-c', 'entry-a'])

  const notesOnly = filterBookmarkHighlightEntries(entries, {
    mode: 'notes-only',
    query: '',
    tag: '',
    sort: 'updated-desc'
  })
  assert.deepEqual(notesOnly.map((entry) => entry.bookmarkId), ['entry-b'])

  const byTag = filterBookmarkHighlightEntries(entries, {
    mode: 'all',
    query: '',
    tag: 'UI',
    sort: 'title-asc'
  })
  assert.deepEqual(byTag.map((entry) => entry.bookmarkId), ['entry-b', 'entry-a'])

  const byQueryDomain = filterBookmarkHighlightEntries(entries, {
    mode: 'all',
    query: 'PERF.EXAMPLE.COM',
    tag: '',
    sort: 'updated-desc'
  })
  assert.deepEqual(byQueryDomain.map((entry) => entry.bookmarkId), ['entry-c'])

  const byQueryNote = filterBookmarkHighlightEntries(entries, {
    mode: 'all',
    query: '条件类型',
    tag: '',
    sort: 'updated-desc'
  })
  assert.deepEqual(byQueryNote.map((entry) => entry.bookmarkId), ['entry-b'])

  // Cross-field multi-term query: title word + clip quote word
  const byCrossField = filterBookmarkHighlightEntries(entries, {
    mode: 'all',
    query: 'beta tokenized',
    tag: '',
    sort: 'updated-desc'
  })
  assert.deepEqual(byCrossField.map((entry) => entry.bookmarkId), ['entry-a'])

  // Quoted exact phrase + negative exclusion
  const byQuotedAndExcluded = filterBookmarkHighlightEntries(entries, {
    mode: 'all',
    query: '"Clip one" -Alpha',
    tag: '',
    sort: 'updated-desc'
  })
  assert.deepEqual(byQuotedAndExcluded.map((entry) => entry.bookmarkId), ['entry-c'])

  const byTagWithExclusion = filterBookmarkHighlightEntries(entries, {
    mode: 'all',
    query: '前端 -性能',
    tag: '',
    sort: 'updated-desc'
  })
  assert.deepEqual(byTagWithExclusion.map((entry) => entry.bookmarkId), ['entry-b'])

  // Diacritic folding across title and notes
  const diacriticEntries: BookmarkHighlightEntry[] = [
    ...entries,
    {
      bookmarkId: 'entry-d',
      sourceRecordId: 'entry-d',
      fallbackOrphanIds: [],
      title: 'Café Architecture Résumé',
      url: 'https://coffee.example.com/arch',
      domain: 'coffee.example.com',
      path: '书签栏 / 笔记',
      tags: ['架构'],
      notes: 'Éclair pattern notes',
      clips: [],
      plainNotes: 'Éclair pattern notes',
      updatedAt: 2000,
      existsInBookmarks: true
    }
  ]
  const byDiacritic = filterBookmarkHighlightEntries(diacriticEntries, {
    mode: 'all',
    query: 'cafe eclair',
    tag: '',
    sort: 'updated-desc'
  })
  assert.deepEqual(byDiacritic.map((entry) => entry.bookmarkId), ['entry-d'])

  const tagCounts = collectHighlightTags(entries)
  assert.deepEqual(tagCounts, [
    { tag: '前端', count: 2 },
    { tag: 'UI', count: 2 },
    { tag: '设计', count: 1 }
  ])
})

test('buildBookmarkHighlightEntries does not duplicate live bookmark notes onto duplicate URLs', () => {
  const bookmarks: BookmarkRecord[] = [
    makeBookmark({ id: 'live-1', title: 'Primary Copy', url: 'https://dup.example.com/page' }),
    makeBookmark({ id: 'live-2', title: 'Second Copy', url: 'https://dup.example.com/page' })
  ]
  const tagIndex: BookmarkTagIndex = {
    version: 1,
    updatedAt: 2000,
    records: {
      'live-1': makeTagRecord({
        bookmarkId: 'live-1',
        url: 'https://dup.example.com/page',
        notes: '> Owned by live-1',
        notesUpdatedAt: 2000
      })
    }
  }

  const entries = buildBookmarkHighlightEntries(bookmarks, tagIndex)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].bookmarkId, 'live-1')
})

test('parseBookmarkNotesBlocks handles blank input and lone quote marker safely', () => {
  assert.deepEqual(parseBookmarkNotesBlocks(''), { clips: [], plainNotes: '' })
  assert.deepEqual(parseBookmarkNotesBlocks('   \n\n  '), { clips: [], plainNotes: '' })
  assert.deepEqual(parseBookmarkNotesBlocks('>'), { clips: [], plainNotes: '>' })
})

test('exportHighlightsToMarkdown escapes link metacharacters and blocks unsafe URLs', () => {
  const entries: BookmarkHighlightEntry[] = [
    {
      bookmarkId: 'md-1',
      sourceRecordId: 'md-1',
      fallbackOrphanIds: [],
      title: 'Rust [Edition 2024] (Draft)',
      url: 'https://en.wikipedia.org/wiki/Rust_(language)?section=[1]',
      domain: 'en.wikipedia.org',
      path: '书签栏 / Rust',
      tags: ['Rust', 'Systems Programming'],
      notes: '',
      clips: [
        {
          quote: 'Fearless concurrency\nZero-cost abstractions',
          fragmentUrl: 'https://en.wikipedia.org/wiki/Rust_(language)#:~:text=Fearless(1)',
          blockIndex: 0
        },
        {
          quote: 'Unsafe fragment skipped',
          fragmentUrl: 'javascript:alert(1)',
          blockIndex: 1
        }
      ],
      plainNotes: '准备周末精读所有权章节。',
      updatedAt: 1_700_000_000_000,
      existsInBookmarks: true
    },
    {
      bookmarkId: 'md-2',
      sourceRecordId: 'md-2',
      fallbackOrphanIds: [],
      title: 'Bookmarklet [Unsafe]',
      url: 'javascript:void(0)',
      domain: '',
      path: '',
      tags: [],
      notes: '手写说明',
      clips: [],
      plainNotes: '手写说明',
      updatedAt: 1_700_000_000_000,
      existsInBookmarks: true
    }
  ]

  const markdown = exportHighlightsToMarkdown(entries, Date.UTC(2026, 10, 24, 10, 30))
  assert.ok(markdown.startsWith('# Curator 书签摘录与笔记\n'))
  assert.ok(markdown.includes('共 2 条书签笔记 · 2 条网页摘录'))
  assert.ok(
    markdown.includes(
      '## [Rust \\[Edition 2024\\] \\(Draft\\)](https://en.wikipedia.org/wiki/Rust_%28language%29?section=%5B1%5D)'
    )
  )
  assert.ok(markdown.includes('#Rust #Systems-Programming'))
  assert.ok(markdown.includes('> Fearless concurrency\n> Zero-cost abstractions'))
  assert.ok(
    markdown.includes(
      '[定位原文高亮](https://en.wikipedia.org/wiki/Rust_%28language%29#:~:text=Fearless%281%29)'
    )
  )
  assert.ok(markdown.includes('准备周末精读所有权章节。'))
  assert.ok(markdown.includes('## Bookmarklet \\[Unsafe\\]'))
  assert.equal(markdown.includes('javascript:'), false)
})

test('buildBookmarkHighlightEntries and resolveHighlightEntryStoredNotes pick newest orphan and avoid duplicate claims', () => {
  const bookmarks: BookmarkRecord[] = [
    makeBookmark({ id: 'live-1', title: 'Docs A', url: 'https://docs.example.com/guide' }),
    makeBookmark({ id: 'live-2', title: 'Docs Copy', url: 'https://docs.example.com/guide' })
  ]
  const tagIndex: BookmarkTagIndex = {
    version: 1,
    updatedAt: 5000,
    records: {
      'orphan-old': makeTagRecord({
        bookmarkId: 'orphan-old',
        url: 'https://docs.example.com/guide',
        normalizedUrl: 'https://docs.example.com/guide',
        title: 'Old Docs',
        path: '',
        notes: '> Old quote',
        notesUpdatedAt: 1000,
        updatedAt: 1000
      }),
      'orphan-new': makeTagRecord({
        bookmarkId: 'orphan-new',
        url: 'https://docs.example.com/guide',
        normalizedUrl: 'https://docs.example.com/guide',
        title: 'New Docs',
        path: '',
        notes: '> New quote',
        notesUpdatedAt: 4000,
        updatedAt: 4000
      })
    }
  }

  const entries = buildBookmarkHighlightEntries(bookmarks, tagIndex)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].bookmarkId, 'live-1')
  assert.equal(entries[0].sourceRecordId, 'orphan-new')
  assert.equal(entries[0].notes, '> New quote')
  assert.deepEqual(entries[0].fallbackOrphanIds, ['orphan-new', 'orphan-old'])

  const resolved = resolveHighlightEntryStoredNotes(
    entries[0],
    tagIndex,
    new Set(['live-1', 'live-2'])
  )
  assert.equal(resolved.sourceRecordId, 'orphan-new')
  assert.equal(resolved.notes, entries[0].notes)
  assert.deepEqual(resolved.orphanRecordIds, ['orphan-new', 'orphan-old'])
})

test('replaceBookmarkPlainNotesPreservingClips preserves multiple clips when editing or clearing plain notes and rejects over-limit writes', () => {
  const raw = [
    '> First highlighted sentence.',
    'https://docs.example.com/a#:~:text=First',
    '',
    'Old plain note paragraph',
    '',
    '> Second quote line 1',
    '> Second quote line 2',
    'https://docs.example.com/a#:~:text=Second'
  ].join('\n')

  const edited = replaceBookmarkPlainNotesPreservingClips(raw, 'Updated plain note')
  assert.equal(edited.ok, true)
  if (edited.ok) {
    assert.equal(edited.preservedClipCount, 2)
    const reparsed = parseBookmarkNotesBlocks(edited.notes)
    assert.equal(reparsed.clips.length, 2)
    assert.equal(reparsed.clips[0].quote, 'First highlighted sentence.')
    assert.equal(reparsed.clips[0].fragmentUrl, 'https://docs.example.com/a#:~:text=First')
    assert.equal(reparsed.clips[1].quote, 'Second quote line 1\nSecond quote line 2')
    assert.equal(reparsed.plainNotes, 'Updated plain note')
  }

  const cleared = replaceBookmarkPlainNotesPreservingClips(raw, '   ')
  assert.equal(cleared.ok, true)
  if (cleared.ok) {
    const reparsed = parseBookmarkNotesBlocks(cleared.notes)
    assert.equal(reparsed.clips.length, 2)
    assert.equal(reparsed.plainNotes, '')
  }

  const overflow = replaceBookmarkPlainNotesPreservingClips(raw, 'x'.repeat(980), 220)
  assert.equal(overflow.ok, false)
  if ('error' in overflow) {
    assert.match(overflow.error, /未保存以防截断摘录/)
  }
})
