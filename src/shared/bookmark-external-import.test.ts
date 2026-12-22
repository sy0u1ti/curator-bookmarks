import assert from 'node:assert/strict'
import test from 'node:test'
import { buildBookmarkHtmlExport, type BookmarkHtmlNode } from './bookmark-html.js'
import { buildBookmarkMarkdownExport } from './bookmark-markdown.js'
import {
  detectExternalBookmarkFormat,
  parseExternalBookmarksFile,
  parsePastedBookmarks
} from './bookmark-external-import.js'
import { buildDuplicateKey } from './text.js'

test('paste review merges exact URLs, keeps distinct routes and prefers a supplied link title', () => {
  const result = parsePastedBookmarks([
    'https://EXAMPLE.org:443/Guide#intro',
    '- [阅读指南](https://example.org/Guide#intro) [第二章](https://example.org/Guide#two)',
    '1. www.example.org/docs/%E8%AE%BE%E8%AE%A1',
    '<https://example.org/Guide#intro>',
    '[API \\[v2\\]](https://example.org/api(v2)?q=A)',
    'https://example.org/api(v2)?q=a',
    'https://例子.测试/'
  ].join('\r\n'))
  assert.deepEqual(result.items.slice(0, 4), [
    { title: '阅读指南', url: 'https://example.org/Guide#intro' },
    { title: '第二章', url: 'https://example.org/Guide#two' },
    { title: '设计 · example.org', url: 'https://www.example.org/docs/%E8%AE%BE%E8%AE%A1' },
    { title: 'API [v2]', url: 'https://example.org/api(v2)?q=A' }
  ])
  assert.equal(result.items.length, 6)
  assert.equal(result.repeats, 2)
  assert.equal(result.skipped, 0)
})

test('paste review skips credentials, scripts, code, images, and malformed addresses', () => {
  const result = parsePastedBookmarks([
    '# Links', '```', 'https://example.org/code', '```',
    '> https://example.org/quote', '[bad](javascript:alert(1))', 'https://a:b@example.org',
    '![image](https://example.org/image.png)', 'http://no host/', 'plain text', 'example.org'
  ].join('\n'))
  assert.deepEqual(result.items, [{ title: 'example.org', url: 'https://example.org/' }])
  assert.equal(result.skipped, 5)
})

test('parses Netscape bookmark HTML with nested folders, TAGS, DD notes, entities, and skips non-http URLs', () => {
  const html = [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    '<TITLE>Bookmarks</TITLE>',
    '<H1>Bookmarks</H1>',
    '<DL><p>',
    '    <DT><H3 ADD_DATE="1700000000" PERSONAL_TOOLBAR_FOLDER="true">书签栏</H3>',
    '    <DL><p>',
    '        <DT><H3>Design &amp; Dev</H3>',
    '        <DL><p>',
    '            <DT><A HREF="https://react.dev/learn?a=1&amp;b=2" ADD_DATE="1700000001" TAGS="react, #frontend , docs">React &lt;Docs&gt; &#39;v19&#39;</A>',
    '            <DD>Official docs &amp; hooks &#x27;guide&#x27;',
    '            <DT><A HREF="javascript:alert(1)">Bookmarklet</A>',
    '            <DD>Should not attach to previous bookmark',
    '            <DT><H3>Empty Folder</H3>',
    '            <DL><p>',
    '            </DL><p>',
    '            <DT><A HREF="https://www.typescriptlang.org" TAGS="ts">TypeScript</A>',
    '        </DL><p>',
    '        <DT><A HREF="chrome://settings">Chrome Settings</A>',
    '        <DT><A HREF="https://example.test/sibling">Sibling Link</A>',
    '    </DL><p>',
    '    <DT><A HREF="https://root.example.test">Root Link</A>',
    '</DL><p>'
  ].join('\n')

  const result = parseExternalBookmarksFile(html, 'bookmarks.html')
  assert.equal(result.format, 'netscape-html')
  assert.equal(result.skippedCount, 2)
  assert.equal(result.items.length, 4)

  assert.deepEqual(result.items[0], {
    title: "React <Docs> 'v19'",
    url: 'https://react.dev/learn?a=1&b=2',
    folderPath: ['书签栏', 'Design & Dev'],
    tags: ['react', 'frontend', 'docs'],
    notes: "Official docs & hooks 'guide'",
    dateAdded: 1700000001000
  })

  assert.deepEqual(result.items[1], {
    title: 'TypeScript',
    url: 'https://www.typescriptlang.org',
    folderPath: ['书签栏', 'Design & Dev'],
    tags: ['ts'],
    notes: ''
  })

  assert.deepEqual(result.items[2], {
    title: 'Sibling Link',
    url: 'https://example.test/sibling',
    folderPath: ['书签栏'],
    tags: [],
    notes: ''
  })

  assert.deepEqual(result.items[3], {
    title: 'Root Link',
    url: 'https://root.example.test',
    folderPath: [],
    tags: [],
    notes: ''
  })
})

test('round-trips lossless Curator HTML export with tags and notes cleanly', () => {
  const tree: BookmarkHtmlNode[] = [{
    id: '0',
    children: [{
      id: '1',
      title: '书签栏',
      children: [{
        id: 'f1',
        title: '研究资料',
        children: [{
          id: 'b1',
          title: 'Curator & Notes',
          url: 'https://example.test/curator?tab=1&view=2',
          dateAdded: 1710000000000
        }]
      }]
    }]
  }]

  const exportedHtml = buildBookmarkHtmlExport(tree, {
    metadataByBookmarkId: {
      b1: {
        tags: ['效率工具', 'Bookmarks'],
        notes: '第一行摘要\n第二行补充\n\n> 摘录段落'
      }
    }
  })

  const imported = parseExternalBookmarksFile(exportedHtml)
  assert.equal(imported.format, 'netscape-html')
  assert.equal(imported.skippedCount, 0)
  assert.equal(imported.items.length, 1)
  assert.deepEqual(imported.items[0], {
    title: 'Curator & Notes',
    url: 'https://example.test/curator?tab=1&view=2',
    folderPath: ['书签栏', '研究资料'],
    tags: ['效率工具', 'Bookmarks'],
    notes: '第一行摘要\n第二行补充\n\n> 摘录段落',
    dateAdded: 1710000000000
  })
})

test('parses Raindrop.io and standard RFC 4180 CSV with BOM, quotes, escaped quotes, and multiline notes', () => {
  const csv = '\uFEFF' + [
    'ID,Title,Note,Excerpt,URL,Folder,Tags,Created',
    '1,"React ""19"", Docs","Line 1\nLine 2","Ignored excerpt",https://react.dev,"Tech / Frontend","react, docs; #UI",2026-01-15T08:30:00.000Z',
    '2,"Plain Excerpt Row","","Fallback excerpt text",https://mdn.example.test,"Reference","web;css",1700000000',
    '3,"Invalid Protocol","","",file:///etc/passwd,"Local","bad",2026-01-01',
    '4,"Missing URL","","","","Empty","",""'
  ].join('\r\n')

  const result = parseExternalBookmarksFile(csv, 'raindrop-export.csv')
  assert.equal(result.format, 'raindrop-csv')
  assert.equal(result.skippedCount, 2)
  assert.equal(result.items.length, 2)

  assert.deepEqual(result.items[0], {
    title: 'React "19", Docs',
    url: 'https://react.dev',
    folderPath: ['Tech', 'Frontend'],
    tags: ['react', 'docs', 'UI'],
    notes: 'Line 1\nLine 2',
    dateAdded: Date.parse('2026-01-15T08:30:00.000Z')
  })

  assert.deepEqual(result.items[1], {
    title: 'Plain Excerpt Row',
    url: 'https://mdn.example.test',
    folderPath: ['Reference'],
    tags: ['web', 'css'],
    notes: 'Fallback excerpt text',
    dateAdded: 1700000000000
  })
})

test('auto-detects standard CSV headers without filename', () => {
  const csv = [
    'Name,Link,Collection,Tag,Description,Added',
    'Vite,https://vite.dev,Build/Tools,bundler;frontend,Fast build tool,2026-02-01'
  ].join('\n')

  const result = parseExternalBookmarksFile(csv)
  assert.equal(result.format, 'raindrop-csv')
  assert.equal(result.items.length, 1)
  assert.deepEqual(result.items[0], {
    title: 'Vite',
    url: 'https://vite.dev',
    folderPath: ['Build', 'Tools'],
    tags: ['bundler', 'frontend'],
    notes: 'Fast build tool',
    dateAdded: Date.parse('2026-02-01')
  })
})

test('parses Markdown bookmark lists with nested headings, inline tags, dashes, blockquotes, and code fences', () => {
  const markdown = [
    '# Curator 书签导出',
    '> 导出时间：2026-11-24 10:00 · 共 3 条书签',
    '',
    '## 前端开发',
    '### 框架',
    '- [React \\[Official\\]](https://react.dev) `#react` `#ui` — 现代前端框架',
    '  > 备注：重点关注 Hooks 和 Concurrent 特性',
    '- [Wikipedia TypeScript](https://en.wikipedia.org/wiki/TypeScript_(programming_language)) #ts #docs - 语言概览',
    '- [Invalid Relative Link](./local.md)',
    '```md',
    '- [Code Block Link](https://ignored.example.test)',
    '```',
    '## 后端',
    '* [Node.js](https://nodejs.org) #runtime',
    '  > 官方运行时文档',
    '![Image Not Bookmark](https://example.test/cover.png)'
  ].join('\n')

  const result = parseExternalBookmarksFile(markdown, 'bookmarks.md')
  assert.equal(result.format, 'markdown')
  assert.equal(result.skippedCount, 1)
  assert.equal(result.items.length, 3)

  assert.deepEqual(result.items[0], {
    title: 'React [Official]',
    url: 'https://react.dev',
    folderPath: ['前端开发', '框架'],
    tags: ['react', 'ui'],
    notes: '现代前端框架\n重点关注 Hooks 和 Concurrent 特性'
  })

  assert.deepEqual(result.items[1], {
    title: 'Wikipedia TypeScript',
    url: 'https://en.wikipedia.org/wiki/TypeScript_(programming_language)',
    folderPath: ['前端开发', '框架'],
    tags: ['ts', 'docs'],
    notes: '语言概览'
  })

  assert.deepEqual(result.items[2], {
    title: 'Node.js',
    url: 'https://nodejs.org',
    folderPath: ['后端'],
    tags: ['runtime'],
    notes: '官方运行时文档'
  })
})

test('round-trips Curator Markdown export without spurious root folder or AI summary polluting user notes', () => {
  const tree: chrome.bookmarks.BookmarkTreeNode[] = [
    {
      id: '0',
      title: '',
      syncing: false,
      children: [
        {
          id: '1',
          title: '书签栏',
          syncing: false,
          children: [
            {
              id: '2',
              title: '技术阅读',
              syncing: false,
              children: [
                {
                  id: 'b-with-both',
                  title: 'Local-First Software',
                  url: 'https://inkandswitch.com/local-first/',
                  syncing: false
                },
                {
                  id: 'b-summary-only',
                  title: 'AI Summary Only',
                  url: 'https://example.test/summary-only',
                  syncing: false
                }
              ]
            }
          ]
        }
      ]
    }
  ]

  const multilineNotes = '> 核心论点：数据应归用户本地掌控\nhttps://inkandswitch.com/local-first/#:~:text=local\n\n待进一步验证 CRDT 同步细节'
  const exportedMarkdown = buildBookmarkMarkdownExport(tree, {
    exportedAt: new Date(2026, 10, 24, 18, 0),
    tagsByBookmarkId: {
      'b-with-both': {
        manualTags: ['LocalFirst', '架构'],
        summary: 'AI 自动生成的文章摘要',
        notes: multilineNotes
      },
      'b-summary-only': {
        tags: ['参考'],
        summary: '只有 AI 摘要没有个人笔记'
      }
    }
  })

  const imported = parseExternalBookmarksFile(exportedMarkdown, 'curator-export.md')
  assert.equal(imported.format, 'markdown')
  assert.equal(imported.skippedCount, 0)
  assert.equal(imported.items.length, 2)

  assert.deepEqual(imported.items[0], {
    title: 'Local-First Software',
    url: 'https://inkandswitch.com/local-first/',
    folderPath: ['书签栏', '技术阅读'],
    tags: ['LocalFirst', '架构'],
    notes: multilineNotes
  })

  assert.deepEqual(imported.items[1], {
    title: 'AI Summary Only',
    url: 'https://example.test/summary-only',
    folderPath: ['书签栏', '技术阅读'],
    tags: ['参考'],
    notes: ''
  })
})

test('auto-detection distinguishes HTML, CSV, and Markdown even without file extensions', () => {
  assert.equal(
    detectExternalBookmarkFormat('<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><DT><A HREF="https://a.test">A</A></DL>'),
    'netscape-html'
  )
  assert.equal(
    detectExternalBookmarkFormat('title,url,tags\nA,https://a.test,dev'),
    'raindrop-csv'
  )
  assert.equal(
    detectExternalBookmarkFormat('# Links\n- [A](https://a.test) #dev'),
    'markdown'
  )
})

test('HTML entity decoding ignores Object.prototype names and rejects malformed control/slashless URLs', () => {
  const html = [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<DL><p>',
    '  <DT><A HREF="https://safe.example/page" TAGS="&constructor;,&toString;,dev">&valueOf; Safe &amp; Sound</A>',
    '  <DT><A HREF="http:slashless.example">Slashless</A>',
    '  <DT><A HREF="ht\ttps://control.example">ControlChar</A>',
    '</DL><p>'
  ].join('\n')

  const parsed = parseExternalBookmarksFile(html, 'edge-cases.html')
  assert.equal(parsed.items.length, 1)
  assert.equal(parsed.skippedCount, 2)
  assert.equal(parsed.items[0].title, '&valueOf; Safe & Sound')
  assert.equal(parsed.items[0].url, 'https://safe.example/page')
  assert.deepEqual(parsed.items[0].tags, ['&constructor', '&toString', 'dev'])
  assert.ok(!parsed.items[0].tags.some((tag) => tag.includes('native code')))
})

test('Markdown export/import round-trips trailing-# folders, literal entities, escaped brackets, and multiline notes with AI/note prefixes', () => {
  const trickyNotes = [
    '第一行 &lt;div&gt; &amp; \\[todo]',
    'AI 摘要：这行是用户手写的笔记，不能被跳过',
    '笔记：这行前缀也不能被剥离',
    '[ref]: https://reference.example.test'
  ].join('\n')

  const tree: chrome.bookmarks.BookmarkTreeNode[] = [
    {
      id: '0',
      title: '',
      syncing: false,
      children: [
        {
          id: '1',
          title: '书签栏',
          syncing: false,
          children: [
            {
              id: '2',
              title: 'C#',
              syncing: false,
              children: [
                {
                  id: '3',
                  title: 'Test #',
                  syncing: false,
                  children: [
                    {
                      id: '4',
                      title: 'HTML &lt;div&gt; & C# Guide',
                      url: 'https://learn.example.test/csharp',
                      syncing: false
                    }
                  ]
                }
              ]
            }
          ]
        }
      ]
    }
  ]

  const exported = buildBookmarkMarkdownExport(tree, {
    exportedAt: new Date(2026, 10, 24, 18, 30),
    tagsByBookmarkId: {
      '4': {
        manualTags: ['CSharp'],
        tags: ['后端'],
        summary: 'AI 自动生成的摘要',
        notes: trickyNotes
      }
    }
  })

  const imported = parseExternalBookmarksFile(exported, 'tricky-roundtrip.md')
  assert.equal(imported.format, 'markdown')
  assert.equal(imported.skippedCount, 0)
  assert.equal(imported.items.length, 1)
  assert.deepEqual(imported.items[0], {
    title: 'HTML &lt;div&gt; & C# Guide',
    url: 'https://learn.example.test/csharp',
    folderPath: ['书签栏', 'C#', 'Test #'],
    tags: ['CSharp', '后端'],
    notes: trickyNotes
  })

  const standardClosingHashes = parseExternalBookmarksFile(
    '## CommonMark Heading ###\n- [Item](https://example.test/cm)',
    'cm.md'
  )
  assert.deepEqual(standardClosingHashes.items[0]?.folderPath, ['CommonMark Heading'])
})

test('Markdown export/import preserves parenthesized URLs for duplicate matching, spaced-dash backtick tags, and unnamed folders', () => {
  const wikiUrl = 'https://en.wikipedia.org/wiki/Rust_(programming_language)#History_(2015)'
  const tree: chrome.bookmarks.BookmarkTreeNode[] = [
    {
      id: '0',
      title: '',
      syncing: false,
      children: [
        {
          id: '1',
          parentId: '0',
          title: '书签栏',
          syncing: false,
          children: [
            {
              id: '10',
              parentId: '1',
              title: 'Rust Wiki',
              url: wikiUrl,
              syncing: false
            },
            {
              id: '20',
              parentId: '1',
              title: '',
              syncing: false,
              children: [
                {
                  id: '21',
                  parentId: '20',
                  title: 'Pipeline Guide',
                  url: 'https://example.test/pipeline',
                  syncing: false
                }
              ]
            }
          ]
        }
      ]
    }
  ]

  const exported = buildBookmarkMarkdownExport(tree, {
    exportedAt: new Date(2026, 10, 24, 19, 15),
    tagsByBookmarkId: {
      '10': {
        manualTags: ['ci - cd', 'rust']
      },
      '21': {
        manualTags: ['ops — prod', 'react'],
        notes: '保留目录结构'
      }
    }
  })

  assert.ok(exported.includes(`[Rust Wiki](<${wikiUrl}>)`))
  const imported = parseExternalBookmarksFile(exported, 'roundtrip-parens-tags.md')
  assert.equal(imported.format, 'markdown')
  assert.equal(imported.skippedCount, 0)
  assert.equal(imported.items.length, 2)

  assert.equal(imported.items[0].url, wikiUrl)
  assert.equal(buildDuplicateKey(imported.items[0].url), buildDuplicateKey(wikiUrl))
  assert.deepEqual(imported.items[0].tags, ['ci - cd', 'rust'])
  assert.equal(imported.items[0].notes, '')

  assert.deepEqual(imported.items[1], {
    title: 'Pipeline Guide',
    url: 'https://example.test/pipeline',
    folderPath: ['书签栏', '未命名文件夹'],
    tags: ['ops — prod', 'react'],
    notes: '保留目录结构'
  })

  const inlineNoteAfterSpacedDashTag = parseExternalBookmarksFile(
    '- [Docs](<https://example.test/a_(b)> "Title (v1)") `#ci - cd` `#react` - 持续集成说明 - v2',
    'inline-note.md'
  )
  assert.equal(inlineNoteAfterSpacedDashTag.items.length, 1)
  assert.deepEqual(inlineNoteAfterSpacedDashTag.items[0], {
    title: 'Docs',
    url: 'https://example.test/a_(b)',
    folderPath: [],
    tags: ['ci - cd', 'react'],
    notes: '持续集成说明 - v2'
  })
})

test('Netscape HTML import decodes HTML5 typographic entities, Windows-1252 C1 codes, and rejects lone surrogates', () => {
  const html = [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<DL><p>',
    '  <DT><A HREF="https://example.test/typography">Curator &mdash; Reader&rsquo;s Guide &hellip; &copy; 2026 &#151; &#146;ok&#146; &#xD800;</A>',
    '</DL><p>'
  ].join('\n')

  const parsed = parseExternalBookmarksFile(html, 'bookmarks.html')
  assert.equal(parsed.format, 'netscape-html')
  assert.equal(parsed.items.length, 1)
  assert.equal(
    parsed.items[0].title,
    'Curator \u2014 Reader\u2019s Guide \u2026 \u00A9 2026 \u2014 \u2019ok\u2019 \uFFFD'
  )
})
