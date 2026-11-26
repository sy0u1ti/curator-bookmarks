import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildBookmarkMarkdownExport,
  collectFolderBookmarkEntries,
  escapeMarkdownLinkText,
  escapeMarkdownLinkUrl,
  formatBookmarkAsMarkdown,
  formatBookmarksAsMarkdownList,
  type MarkdownBookmarkEntry
} from './bookmark-markdown.js'

function createBookmarkNode(
  node: Omit<chrome.bookmarks.BookmarkTreeNode, 'syncing'>
): chrome.bookmarks.BookmarkTreeNode {
  return {
    syncing: false,
    ...node
  }
}

test('escapeMarkdownLinkText escapes brackets and collapses newlines and control characters', () => {
  assert.equal(escapeMarkdownLinkText('Docs [v2]'), 'Docs \\[v2\\]')
  assert.equal(escapeMarkdownLinkText('Line 1\r\n\tLine 2\u0000\u001FEnd'), 'Line 1 Line 2 End')
  assert.equal(escapeMarkdownLinkText('  spaced   out  '), 'spaced out')
  assert.equal(escapeMarkdownLinkText('trailing\\'), 'trailing\\\\')
  assert.equal(escapeMarkdownLinkText('   \n\t  '), '')
})

test('escapeMarkdownLinkUrl wraps parenthesized URLs in angle brackets without mutating parentheses or double-encoding percent escapes', () => {
  assert.equal(
    escapeMarkdownLinkUrl('https://en.wikipedia.org/wiki/Rust_(programming_language)'),
    '<https://en.wikipedia.org/wiki/Rust_(programming_language)>'
  )
  assert.equal(
    escapeMarkdownLinkUrl('  https://example.test/my file (1).pdf  '),
    '<https://example.test/my%20file%20(1).pdf>'
  )
  assert.equal(
    escapeMarkdownLinkUrl('https://example.test/path/foo)bar#sec(1)'),
    '<https://example.test/path/foo)bar#sec(1)>'
  )
  assert.equal(
    escapeMarkdownLinkUrl('https://example.test/already%20encoded?q=<tag>'),
    'https://example.test/already%20encoded?q=%3Ctag%3E'
  )
  assert.equal(escapeMarkdownLinkUrl('https://example.test/a\nb\tc'), 'https://example.test/abc')
  assert.equal(escapeMarkdownLinkUrl('   '), '')
})

test('formatBookmarkAsMarkdown handles missing titles, special characters, and empty URLs', () => {
  assert.equal(
    formatBookmarkAsMarkdown({
      title: 'Guide [Alpha]\nNotes',
      url: 'https://example.test/docs (alpha)'
    }),
    '[Guide \\[Alpha\\] Notes](<https://example.test/docs%20(alpha)>)'
  )
  assert.equal(
    formatBookmarkAsMarkdown({ title: '   ', url: 'https://example.test/fallback' }),
    '[https://example.test/fallback](https://example.test/fallback)'
  )
  assert.equal(
    formatBookmarkAsMarkdown({ url: 'http://[::1]:8080/health' }),
    '[http://\\[::1\\]:8080/health](http://[::1]:8080/health)'
  )
  assert.equal(formatBookmarkAsMarkdown({ title: 'No URL', url: '   ' }), '')
  assert.equal(formatBookmarkAsMarkdown({ title: 'Missing URL' }), '')
})

test('formatBookmarksAsMarkdownList formats valid entries and ignores empty URLs', () => {
  const entries: MarkdownBookmarkEntry[] = [
    { title: 'First', url: 'https://first.example.test' },
    { title: 'Invalid', url: '   ' },
    { title: '', url: 'https://second.example.test/a (b)' }
  ]
  assert.equal(
    formatBookmarksAsMarkdownList(entries),
    [
      '- [First](https://first.example.test)',
      '- [https://second.example.test/a (b)](<https://second.example.test/a%20(b)>)'
    ].join('\n')
  )
  assert.equal(formatBookmarksAsMarkdownList([]), '')
})

test('collectFolderBookmarkEntries respects recursive flag and filters non-bookmark or invalid entries', () => {
  const folderNode = createBookmarkNode({
    id: '10',
    title: '工作区',
    children: [
      createBookmarkNode({ id: '11', title: 'Direct One', url: 'https://example.test/one' }),
      createBookmarkNode({ id: '12', title: 'Empty URL', url: '   ' }),
      createBookmarkNode({ id: '13', title: 'Malformed URL', url: 'not-a-valid-url' }),
      createBookmarkNode({
        id: '14',
        title: 'Nested Folder',
        children: [
          createBookmarkNode({ id: '15', title: '', url: 'http://nested.example.test/item' }),
          createBookmarkNode({
            id: '16',
            title: 'Deep Folder',
            children: [
              createBookmarkNode({ id: '17', title: 'Deep Item', url: 'https://deep.example.test' })
            ]
          })
        ]
      }),
      createBookmarkNode({ id: '18', title: 'Direct Two', url: 'https://example.test/two' })
    ]
  })

  const recursiveEntries = collectFolderBookmarkEntries(folderNode)
  assert.deepEqual(recursiveEntries, [
    { id: '11', title: 'Direct One', url: 'https://example.test/one' },
    { id: '15', title: 'http://nested.example.test/item', url: 'http://nested.example.test/item' },
    { id: '17', title: 'Deep Item', url: 'https://deep.example.test' },
    { id: '18', title: 'Direct Two', url: 'https://example.test/two' }
  ])

  const shallowEntries = collectFolderBookmarkEntries(folderNode, { recursive: false })
  assert.deepEqual(shallowEntries, [
    { id: '11', title: 'Direct One', url: 'https://example.test/one' },
    { id: '18', title: 'Direct Two', url: 'https://example.test/two' }
  ])
})

test('buildBookmarkMarkdownExport renders nested headings, deduplicated tags, summaries, and respects includeMetadata', () => {
  const tree: chrome.bookmarks.BookmarkTreeNode[] = [
    createBookmarkNode({
      id: '0',
      title: '',
      children: [
        createBookmarkNode({
          id: '1',
          title: '书签栏',
          children: [
            createBookmarkNode({
              id: '2',
              title: 'React [Docs]',
              url: 'https://react.dev/learn (v19)'
            }),
            createBookmarkNode({
              id: '3',
              title: '开发',
              children: [
                createBookmarkNode({
                  id: '4',
                  title: 'Level 4',
                  children: [
                    createBookmarkNode({
                      id: '5',
                      title: 'Level 5',
                      children: [
                        createBookmarkNode({
                          id: '6',
                          title: 'Level 6',
                          children: [
                            createBookmarkNode({
                              id: '7',
                              title: 'Level 7 Clamped',
                              children: [
                                createBookmarkNode({
                                  id: '8',
                                  title: 'Deep Link',
                                  url: 'https://deep.example.test'
                                })
                              ]
                            })
                          ]
                        })
                      ]
                    })
                  ]
                })
              ]
            }),
            createBookmarkNode({
              id: '9',
              title: '',
              url: 'https://fallback.example.test'
            })
          ]
        })
      ]
    })
  ]

  const snapshotBefore = structuredClone(tree)
  const exportedAt = new Date(2026, 10, 24, 16, 55)
  const tagsByBookmarkId = {
    '2': {
      manualTags: ['React', ' #前端 '],
      tags: ['react', '文档', '前端'],
      summary: '官方教程\n与组件参考',
      notes: '重点看 Hooks\n与 Concurrent 章节'
    }
  }

  const markdown = buildBookmarkMarkdownExport(tree, {
    exportedAt,
    tagsByBookmarkId
  })

  assert.deepEqual(tree, snapshotBefore)
  assert.ok(markdown.endsWith('\n'))
  assert.equal(markdown.endsWith('\n\n'), false)
  assert.match(markdown, /^# Curator 书签导出\n\n> 导出时间：2026-11-24 16:55 · 共 3 条书签/)
  assert.ok(markdown.includes('\n\n## 书签栏\n\n'))
  assert.ok(markdown.includes('- [React \\[Docs\\]](<https://react.dev/learn%20(v19)>) `#React` `#前端` `#文档`\n  > AI 摘要：官方教程 与组件参考'))
  assert.ok(markdown.includes('- [React \\[Docs\\]](<https://react.dev/learn%20(v19)>) `#React` `#前端` `#文档`\n  > AI 摘要：官方教程 与组件参考\n  > 笔记：重点看 Hooks\n  > 与 Concurrent 章节'))
  assert.ok(markdown.includes('- [https://fallback.example.test](https://fallback.example.test)'))
  assert.ok(markdown.indexOf('https://fallback.example.test') < markdown.indexOf('### 开发'))
  assert.ok(markdown.includes('\n\n### 开发\n\n#### Level 4\n\n##### Level 5\n\n###### Level 6\n\n###### Level 7 Clamped\n\n- [Deep Link](https://deep.example.test)\n'))

  const withoutMetadata = buildBookmarkMarkdownExport(tree, {
    exportedAt,
    tagsByBookmarkId,
    includeMetadata: false
  })
  assert.equal(withoutMetadata.includes('`#React`'), false)
  assert.equal(withoutMetadata.includes('官方教程 与组件参考'), false)
  assert.equal(withoutMetadata.includes('重点看 Hooks'), false)
  assert.ok(withoutMetadata.includes('- [React \\[Docs\\]](<https://react.dev/learn%20(v19)>)'))
})

test('buildBookmarkMarkdownExport renders personal notes even without an AI summary and omits blank notes', () => {
  const tree: chrome.bookmarks.BookmarkTreeNode[] = [
    createBookmarkNode({
      id: '1',
      title: '书签栏',
      children: [
        createBookmarkNode({
          id: '10',
          title: 'Personal Note Bookmark',
          url: 'https://notes.example.test'
        }),
        createBookmarkNode({
          id: '11',
          title: 'Blank Note Bookmark',
          url: 'https://blank.example.test'
        })
      ]
    })
  ]

  const markdown = buildBookmarkMarkdownExport(tree, {
    exportedAt: new Date(2026, 10, 24, 17, 0),
    tagsByBookmarkId: {
      '10': {
        manualTags: ['工作'],
        notes: '周五演示要用'
      },
      '11': {
        notes: '   \n\t  '
      }
    }
  })

  assert.ok(markdown.includes('- [Personal Note Bookmark](https://notes.example.test) `#工作`\n  > 笔记：周五演示要用'))
  assert.equal(markdown.includes('Blank Note Bookmark)\n  > 笔记：'), false)
})

test('buildBookmarkMarkdownExport handles empty trees and deeply nested folders iteratively', () => {
  const exportedAt = new Date(2026, 0, 5, 8, 3)
  const emptyExport = buildBookmarkMarkdownExport([], { exportedAt })
  assert.equal(
    emptyExport,
    '# Curator 书签导出\n\n> 导出时间：2026-01-05 08:03 · 共 0 条书签\n'
  )

  let nestedNode = createBookmarkNode({
    id: 'leaf',
    title: 'Leaf Bookmark',
    url: 'https://leaf.example.test'
  })
  for (let index = 0; index < 3000; index += 1) {
    nestedNode = createBookmarkNode({
      id: `folder-${index}`,
      title: `Folder ${index}`,
      children: [nestedNode]
    })
  }

  const deepExport = buildBookmarkMarkdownExport([nestedNode], { exportedAt })
  assert.match(deepExport, /共 1 条书签/)
  assert.ok(deepExport.includes('###### Folder 0'))
  assert.ok(deepExport.includes('- [Leaf Bookmark](https://leaf.example.test)'))
})

test('markdown export and formatting block non-http(s) URLs, escape trailing backslashes, HTML tags, and reference definitions', () => {
  assert.equal(
    formatBookmarkAsMarkdown({ title: 'Bookmarklet', url: 'javascript:alert(1)' }),
    ''
  )
  assert.equal(
    formatBookmarkAsMarkdown({ title: 'Data URI', url: 'data:text/html,<script>alert(1)</script>' }),
    ''
  )
  assert.equal(
    escapeMarkdownLinkUrl('https://example.test/path\\'),
    'https://example.test/path%5C'
  )
  assert.equal(
    formatBookmarkAsMarkdown({ title: '<img src=x onerror=alert(1)>', url: 'https://example.test/path\\' }),
    '[&lt;img src=x onerror=alert(1)&gt;](https://example.test/path%5C)'
  )

  const unsafeTree: chrome.bookmarks.BookmarkTreeNode[] = [
    createBookmarkNode({
      id: '1',
      title: 'Folder <script>alert(1)</script>',
      children: [
        createBookmarkNode({ id: '2', title: 'Evil JS', url: 'javascript:alert(1)' }),
        createBookmarkNode({ id: '3', title: 'Evil Data', url: 'data:text/html,hi' }),
        createBookmarkNode({
          id: '4',
          title: 'Safe <Link>',
          url: 'https://safe.example.test/end\\'
        })
      ]
    })
  ]

  const exported = buildBookmarkMarkdownExport(unsafeTree, {
    exportedAt: new Date(2026, 10, 24, 18, 0),
    tagsByBookmarkId: {
      '4': {
        summary: 'Summary <script>x</script>',
        notes: '[ref]: https://phish.example.test\n<img src=x>'
      }
    }
  })

  assert.equal(exported.includes('Evil JS'), false)
  assert.equal(exported.includes('Evil Data'), false)
  assert.equal(exported.includes('](javascript:'), false)
  assert.equal(exported.includes('](data:'), false)
  assert.equal(exported.includes('<script>'), false)
  assert.equal(exported.includes('<img'), false)
  assert.ok(exported.includes('## Folder &lt;script&gt;alert(1)&lt;/script&gt;'))
  assert.ok(exported.includes('- [Safe &lt;Link&gt;](https://safe.example.test/end%5C)'))
  assert.ok(exported.includes('  > AI 摘要：Summary &lt;script&gt;x&lt;/script&gt;'))
  assert.ok(exported.includes('  > 笔记：\\[ref]: https://phish.example.test'))
  assert.ok(exported.includes('  > &lt;img src=x&gt;'))
})

test('buildBookmarkMarkdownExport preserves unnamed user folders with a fallback heading while skipping synthetic root 0', () => {
  const tree: chrome.bookmarks.BookmarkTreeNode[] = [
    createBookmarkNode({
      id: '0',
      title: '',
      children: [
        createBookmarkNode({
          id: '1',
          parentId: '0',
          title: '书签栏',
          children: [
            createBookmarkNode({
              id: '10',
              parentId: '1',
              title: 'Root Bookmark',
              url: 'https://root.example.test'
            }),
            createBookmarkNode({
              id: '20',
              parentId: '1',
              title: '',
              children: [
                createBookmarkNode({
                  id: '21',
                  parentId: '20',
                  title: 'Inside Unnamed',
                  url: 'https://unnamed.example.test'
                })
              ]
            })
          ]
        })
      ]
    })
  ]

  const exported = buildBookmarkMarkdownExport(tree, {
    exportedAt: new Date(2026, 10, 24, 19, 0)
  })

  assert.equal(/^## 未命名文件夹$/m.test(exported), false)
  assert.ok(exported.includes('## 书签栏\n\n- [Root Bookmark](https://root.example.test)\n\n### 未命名文件夹\n\n- [Inside Unnamed](https://unnamed.example.test)'))
})
