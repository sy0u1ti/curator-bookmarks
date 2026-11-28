import assert from 'node:assert/strict'
import test from 'node:test'
import { getBookmarkTree, getFreshBookmarkTree } from './bookmarks-api.js'
import type { BookmarkTagIndex, BookmarkTagRecord } from './bookmark-tags.js'
import {
  buildStartpageExportModel,
  escapeStartpageHtml,
  formatStartpageSuggestedFilename,
  generateStartpageHtml,
  parseSafeStartpageUrl,
  serializeStartpageJson,
  type StartpageExportPayload
} from './bookmark-startpage-export.js'

function createBookmarkNode(
  node: Partial<chrome.bookmarks.BookmarkTreeNode> & {
    id: string
    title: string
  }
): chrome.bookmarks.BookmarkTreeNode {
  return {
    syncing: false,
    ...node
  }
}

function createTagRecord(
  overrides: Partial<BookmarkTagRecord> & { bookmarkId: string }
): BookmarkTagRecord {
  return {
    schemaVersion: 1,
    bookmarkId: overrides.bookmarkId,
    url: overrides.url ?? 'https://example.com',
    normalizedUrl: overrides.normalizedUrl ?? 'https://example.com',
    duplicateKey: overrides.duplicateKey ?? 'example.com',
    title: overrides.title ?? 'Example',
    path: overrides.path ?? '书签栏',
    summary: overrides.summary ?? '',
    contentType: overrides.contentType ?? '',
    topics: overrides.topics ?? [],
    tags: overrides.tags ?? [],
    manualTags: overrides.manualTags,
    notes: overrides.notes,
    aliases: overrides.aliases ?? [],
    confidence: overrides.confidence ?? 0.9,
    source: overrides.source ?? 'manual',
    model: overrides.model ?? '',
    extraction: overrides.extraction ?? { status: '', source: '', warnings: [] },
    generatedAt: overrides.generatedAt ?? 1_700_000_000_000,
    updatedAt: overrides.updatedAt ?? 1_700_000_000_000
  }
}

function createTagIndex(records: readonly BookmarkTagRecord[]): BookmarkTagIndex {
  const recordMap: Record<string, BookmarkTagRecord> = {}
  for (const record of records) {
    recordMap[record.bookmarkId] = record
  }
  return {
    version: 1,
    updatedAt: 1_700_000_000_000,
    records: recordMap
  }
}

function extractEmbeddedPayload(html: string): {
  rawScriptJson: string
  payload: StartpageExportPayload
} {
  const match = html.match(
    /<script id="curator-startpage-data" type="application\/json">([\s\S]*?)<\/script>/
  )
  assert.ok(match && match[1], 'expected embedded JSON script tag')
  return {
    rawScriptJson: match[1],
    payload: JSON.parse(match[1]) as StartpageExportPayload
  }
}

function createSampleTree(): chrome.bookmarks.BookmarkTreeNode[] {
  return [
    createBookmarkNode({
      id: '0',
      title: '',
      children: [
        createBookmarkNode({
          id: '1',
          title: '书签栏',
          children: [
            createBookmarkNode({
              id: 'b1',
              title: 'GitHub',
              url: 'https://github.com/openai',
              dateAdded: 1_700_000_001_000
            }),
            createBookmarkNode({
              id: 'f-dev',
              title: '研发资料',
              children: [
                createBookmarkNode({
                  id: 'b2',
                  title: 'MDN Web Docs',
                  url: 'https://developer.mozilla.org/zh-CN/',
                  dateAdded: 1_700_000_002_000
                }),
                createBookmarkNode({
                  id: 'f-sub',
                  title: '工具集',
                  children: [
                    createBookmarkNode({
                      id: 'b3',
                      title: 'TypeScript',
                      url: 'http://www.typescriptlang.org/docs/',
                      dateAdded: 1_700_000_003_000
                    })
                  ]
                })
              ]
            })
          ]
        }),
        createBookmarkNode({
          id: '2',
          title: '其他书签',
          children: [
            createBookmarkNode({
              id: 'b4',
              title: '设计灵感',
              url: 'https://example.org/design'
            })
          ]
        }),
        createBookmarkNode({
          id: '3',
          title: '空目录',
          children: []
        })
      ]
    })
  ]
}

test('full library export and scopeFolderId subtree export', () => {
  const tree = createSampleTree()
  const tagIndex = createTagIndex([
    createTagRecord({
      bookmarkId: 'b1',
      tags: ['ai-tag'],
      manualTags: ['代码托管', '开源'],
      notes: '常用仓库入口'
    }),
    createTagRecord({
      bookmarkId: 'b2',
      tags: ['文档', '前端'],
      notes: '权威 Web API 参考'
    })
  ])

  const fullModel = buildStartpageExportModel(tree, tagIndex, {
    title: 'Curator 离线导航',
    exportedAt: new Date(2026, 4, 9, 10, 30, 0)
  })

  assert.equal(fullModel.summary.scopeTitle, '全部书签')
  assert.equal(fullModel.summary.bookmarkCount, 4)
  assert.equal(fullModel.summary.folderCount, 4)
  assert.equal(fullModel.summary.skippedUnsafeCount, 0)
  assert.equal(fullModel.summary.taggedCount, 2)
  assert.equal(fullModel.summary.notedCount, 2)
  assert.deepEqual(
    fullModel.payload.bookmarks.find((item) => item.id === 'b1')?.tags,
    ['代码托管', '开源']
  )
  assert.equal(
    fullModel.payload.folders.find((folder) => folder.id === 'f-dev')?.totalBookmarkCount,
    2
  )
  assert.equal(
    fullModel.payload.folders.some((folder) => folder.id === '3'),
    false
  )

  const scopedModel = buildStartpageExportModel(tree, tagIndex, {
    scopeFolderId: 'f-dev'
  })
  assert.equal(scopedModel.summary.scopeTitle, '研发资料')
  assert.equal(scopedModel.summary.bookmarkCount, 2)
  assert.equal(scopedModel.summary.folderCount, 2)
  assert.deepEqual(
    scopedModel.payload.bookmarks.map((item) => item.id),
    ['b2', 'b3']
  )
  assert.equal(scopedModel.payload.folders[0]?.id, 'f-dev')
  assert.equal(scopedModel.payload.folders[0]?.depth, 0)
  assert.equal(scopedModel.payload.folders[1]?.id, 'f-sub')
  assert.equal(scopedModel.payload.folders[1]?.depth, 1)

  assert.deepEqual(extractEmbeddedPayload(generateStartpageHtml(tree, tagIndex, { scopeFolderId: 'f-dev' }).html).payload.bookmarks.map(item => item.id), ['b2', 'b3'])
})

test('API reads reject missing tree receipts, not a valid empty bookmark root', async context => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
  context.after(() => {
    if (previous) Object.defineProperty(globalThis, 'chrome', previous)
    else Reflect.deleteProperty(globalThis, 'chrome')
  })
  let reply: unknown
  const emptyRoot = [createBookmarkNode({ id: '0', title: '', children: [] })]
  for (const delivery of ['callback', 'promise']) {
    Object.defineProperty(globalThis, 'chrome', { configurable: true, value: { runtime: {}, bookmarks: {
      getTree(callback: (tree: unknown) => void) {
        if (delivery === 'promise') return Promise.resolve(reply)
        callback(reply)
      }
    } } })
    for (const readTree of [getFreshBookmarkTree, getBookmarkTree]) {
      for (reply of [undefined, null, {}, [], [null], [{ id: '0', title: '' }], [{ ...emptyRoot[0], parentId: '1' }]]) {
        await assert.rejects(readTree(), /书签树数据无效/)
      }
      reply = emptyRoot
      assert.deepEqual(await readTree(), emptyRoot)
    }
  }
})

test('a missing or invalid explicit scope cannot generate a preview model or an HTML file', () => {
  const tree = createSampleTree()
  const folder = tree[0].children[0].children.find(node => node.id === 'f-dev')
  assert.ok(folder)
  folder.id = 'replacement-with-the-same-name'
  for (const scopeFolderId of ['f-dev', 'b1', '', '  ']) {
    assert.throws(() => buildStartpageExportModel(tree, null, { scopeFolderId }), /目录已不可用/)
    assert.throws(() => generateStartpageHtml(tree, null, { scopeFolderId }), /目录已不可用/)
  }
  assert.equal(buildStartpageExportModel(tree, null, { scopeFolderId: folder.id }).summary.bookmarkCount, 2)
  assert.equal(buildStartpageExportModel(tree, null, { scopeFolderId: '0' }).summary.bookmarkCount, 4)
  assert.throws(() => generateStartpageHtml([folder], null, { scopeFolderId: '0' }), /目录已不可用/)
  assert.deepEqual(buildStartpageExportModel(tree, null, { scopeFolderId: '3' }).payload.bookmarks, [])
})

test('strictly filters unsafe schemes and malformed URLs and tracks skippedUnsafeCount', () => {
  const tree: chrome.bookmarks.BookmarkTreeNode[] = [
    createBookmarkNode({
      id: '0',
      title: '',
      children: [
        createBookmarkNode({
          id: '1',
          title: '混合书签',
          children: [
            createBookmarkNode({ id: 'safe-https', title: 'HTTPS 站点', url: 'https://safe.example.com/path?a=1' }),
            createBookmarkNode({ id: 'safe-http', title: 'HTTP 站点', url: 'http://intranet.local:8080/home' }),
            createBookmarkNode({ id: 'bad-js', title: 'Bookmarklet', url: 'javascript:alert(1)' }),
            createBookmarkNode({ id: 'bad-data', title: 'Data URL', url: 'data:text/html,<script>alert(1)</script>' }),
            createBookmarkNode({ id: 'bad-chrome', title: 'Chrome Internal', url: 'chrome://settings/passwords' }),
            createBookmarkNode({ id: 'bad-file', title: 'Local File', url: 'file:///etc/passwd' }),
            createBookmarkNode({ id: 'bad-vb', title: 'VBScript', url: 'vbscript:msgbox(1)' }),
            createBookmarkNode({ id: 'bad-malformed', title: 'Malformed', url: 'not a valid url :::' }),
            createBookmarkNode({ id: 'bad-empty', title: 'Empty', url: '   ' })
          ]
        }),
        createBookmarkNode({
          id: '2',
          title: '全不安全目录',
          children: [
            createBookmarkNode({ id: 'only-bad', title: 'Only JS', url: 'javascript:void(0)' })
          ]
        })
      ]
    })
  ]

  const { html, summary } = generateStartpageHtml(tree)
  const { payload } = extractEmbeddedPayload(html)

  assert.equal(summary.bookmarkCount, 2)
  assert.equal(summary.folderCount, 1)
  assert.equal(summary.skippedUnsafeCount, 8)
  assert.deepEqual(
    payload.bookmarks.map((item) => item.id),
    ['safe-https', 'safe-http']
  )
  assert.equal(html.includes('javascript:alert(1)'), false)
  assert.equal(html.includes('data:text/html'), false)
  assert.equal(html.includes('chrome://settings'), false)
  assert.equal(html.includes('file:///etc/passwd'), false)
  assert.equal(html.includes('vbscript:msgbox'), false)
})

test('escapes XSS payloads in titles, folders, tags, notes, and JSON script payload', () => {
  const xssPayload = '</script><img src=x onerror=alert(1)> <!-- "quote" \'single\' & \u2028\u2029'
  const tree: chrome.bookmarks.BookmarkTreeNode[] = [
    createBookmarkNode({
      id: '0',
      title: '',
      children: [
        createBookmarkNode({
          id: 'f-xss',
          title: `Folder ${xssPayload}`,
          children: [
            createBookmarkNode({
              id: 'b-xss',
              title: `Bookmark ${xssPayload}`,
              url: 'https://security.example.com/?q=1&b=2'
            })
          ]
        })
      ]
    })
  ]

  const tagIndex = createTagIndex([
    createTagRecord({
      bookmarkId: 'b-xss',
      manualTags: [`tag-${xssPayload}`],
      notes: `line1\u2028line2\u2029${xssPayload}`
    })
  ])

  const { html } = generateStartpageHtml(tree, tagIndex, {
    title: `Title ${xssPayload}`,
    subtitle: `Sub ${xssPayload}`,
    scopeFolderId: 'f-xss',
    includeTags: true,
    includeNotes: true
  })

  assert.equal(html.includes('</script><img'), false)
  assert.equal(html.includes('<img src=x onerror=alert(1)>'), false)
  assert.equal(html.includes('<!--'), false)
  assert.equal(html.includes('\u2028'), false)
  assert.equal(html.includes('\u2029'), false)
  assert.equal(html.includes('innerHTML'), false)
  assert.match(html, /rel\s*=\s*['"]noopener noreferrer['"]/)
  assert.match(html, /target\s*=\s*['"]_blank['"]/)

  const { rawScriptJson, payload } = extractEmbeddedPayload(html)
  assert.equal(rawScriptJson.includes('<'), false)
  assert.equal(rawScriptJson.includes('>'), false)
  assert.equal(rawScriptJson.includes('&'), false)
  assert.equal(rawScriptJson.includes('\u2028'), false)
  assert.equal(rawScriptJson.includes('\u2029'), false)
  assert.equal(payload.bookmarks[0]?.notes?.includes('\u2028'), true)
  assert.equal(payload.bookmarks[0]?.notes?.includes('\u2029'), true)
  assert.equal(payload.bookmarks[0]?.tags?.[0]?.includes('</script>'), true)

  assert.equal(
    escapeStartpageHtml(`<script>"'&`),
    '&lt;script&gt;&quot;&#39;&amp;'
  )
  const serialized = serializeStartpageJson({ text: '</script><!--&\u2028\u2029' })
  assert.equal(serialized.includes('<'), false)
  assert.equal(serialized.includes('>'), false)
  assert.equal(serialized.includes('&'), false)
  assert.equal(serialized.includes('\u2028'), false)
  assert.equal(serialized.includes('\u2029'), false)
  assert.deepEqual(JSON.parse(serialized), { text: '</script><!--&\u2028\u2029' })
})

test('omits tags and notes from embedded JSON when includeTags or includeNotes is false', () => {
  const tree = createSampleTree()
  const tagIndex = createTagIndex([
    createTagRecord({
      bookmarkId: 'b1',
      manualTags: ['机密标签A'],
      notes: '私人敏感笔记内容'
    })
  ])

  const withoutBoth = generateStartpageHtml(tree, tagIndex, {
    includeTags: false,
    includeNotes: false
  })
  const parsedWithoutBoth = extractEmbeddedPayload(withoutBoth.html).payload

  assert.equal(withoutBoth.summary.taggedCount, 0)
  assert.equal(withoutBoth.summary.notedCount, 0)
  assert.equal(parsedWithoutBoth.includeTags, false)
  assert.equal(parsedWithoutBoth.includeNotes, false)
  assert.deepEqual(parsedWithoutBoth.tags, [])
  assert.equal(withoutBoth.html.includes('机密标签A'), false)
  assert.equal(withoutBoth.html.includes('私人敏感笔记内容'), false)
  assert.equal('tags' in (parsedWithoutBoth.bookmarks[0] ?? {}), false)
  assert.equal('notes' in (parsedWithoutBoth.bookmarks[0] ?? {}), false)

  const tagsOnly = generateStartpageHtml(tree, tagIndex, {
    includeTags: true,
    includeNotes: false
  })
  const parsedTagsOnly = extractEmbeddedPayload(tagsOnly.html).payload
  assert.equal(tagsOnly.summary.taggedCount, 1)
  assert.equal(tagsOnly.summary.notedCount, 0)
  assert.equal(tagsOnly.html.includes('机密标签A'), true)
  assert.equal(tagsOnly.html.includes('私人敏感笔记内容'), false)
  assert.equal('notes' in (parsedTagsOnly.bookmarks[0] ?? {}), false)

  const notesOnly = generateStartpageHtml(tree, tagIndex, {
    includeTags: false,
    includeNotes: true
  })
  const parsedNotesOnly = extractEmbeddedPayload(notesOnly.html).payload
  assert.equal(notesOnly.summary.taggedCount, 0)
  assert.equal(notesOnly.summary.notedCount, 1)
  assert.equal(notesOnly.html.includes('机密标签A'), false)
  assert.equal(notesOnly.html.includes('私人敏感笔记内容'), true)
  assert.equal('tags' in (parsedNotesOnly.bookmarks[0] ?? {}), false)
})

test('supports dark, light, and system defaultTheme and local suggestedFilename', () => {
  const tree = createSampleTree()
  const localDate = new Date(2026, 10, 5, 8, 15, 0)

  assert.equal(
    formatStartpageSuggestedFilename(localDate),
    'curator-startpage-2026-11-05.html'
  )

  for (const theme of ['dark', 'light', 'system'] as const) {
    const result = generateStartpageHtml(tree, null, {
      defaultTheme: theme,
      exportedAt: localDate
    })
    assert.equal(result.suggestedFilename, 'curator-startpage-2026-11-05.html')
    assert.match(
      result.html,
      new RegExp(`<html lang="zh-CN" data-theme="${theme}" data-default-theme="${theme}">`)
    )
    const { payload } = extractEmbeddedPayload(result.html)
    assert.equal(payload.defaultTheme, theme)
    assert.equal(payload.exportedDateLabel, '2026-11-05')
  }
})

test('empty library generates valid offline HTML with zero bookmarks', () => {
  const emptyResult = generateStartpageHtml([], null, {
    title: '空白导航页'
  })
  assert.equal(emptyResult.summary.bookmarkCount, 0)
  assert.equal(emptyResult.summary.folderCount, 0)
  assert.equal(emptyResult.summary.skippedUnsafeCount, 0)
  assert.equal(emptyResult.summary.scopeTitle, '全部书签')
  assert.match(emptyResult.html, /^<!DOCTYPE html>/)
  assert.match(emptyResult.html, /<title>空白导航页<\/title>/)
  assert.match(emptyResult.html, /当前导航页暂无书签/)

  const { payload } = extractEmbeddedPayload(emptyResult.html)
  assert.deepEqual(payload.bookmarks, [])
  assert.deepEqual(payload.folders, [])
  assert.deepEqual(payload.tags, [])

  const chromeEmptyTree: chrome.bookmarks.BookmarkTreeNode[] = [
    createBookmarkNode({
      id: '0',
      title: '',
      children: [
        createBookmarkNode({ id: '1', title: '书签栏', children: [] }),
        createBookmarkNode({ id: '2', title: '其他书签', children: [] })
      ]
    })
  ]
  const chromeEmptyResult = generateStartpageHtml(chromeEmptyTree)
  assert.equal(chromeEmptyResult.summary.bookmarkCount, 0)
  assert.equal(chromeEmptyResult.summary.folderCount, 0)
})

test('parseSafeStartpageUrl rejects credential URLs and exported script includes IME guard and pagination', () => {
  assert.equal(parseSafeStartpageUrl('https://alice:secret@internal.example.com/admin'), null)
  assert.equal(parseSafeStartpageUrl('https://tokenonly@internal.example.com/dashboard'), null)
  assert.ok(parseSafeStartpageUrl('https://docs.example.com/guide'))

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
              id: 'b1',
              title: 'Secret Link',
              url: 'https://user:pass@private.example.com/secret'
            }),
            createBookmarkNode({
              id: 'b2',
              title: 'Safe Guide',
              url: 'https://docs.example.com/safe'
            })
          ]
        })
      ]
    })
  ]

  const exported = generateStartpageHtml(tree)
  assert.equal(exported.summary.bookmarkCount, 1)
  assert.equal(exported.summary.skippedUnsafeCount, 1)
  assert.ok(!exported.html.includes('user:pass@private.example.com'))
  assert.match(exported.html, /keyboardEvent\.isComposing/)
  assert.match(exported.html, /PAGE_SIZE/)
  assert.match(
    exported.html,
    /state\.selectedTag\.toLowerCase\(\) === String\(tagValue \|\| ''\)\.toLowerCase\(\);[\s\S]*state\.selectedTag = sameTag \? '' : tagValue;\s*state\.visibleLimit = PAGE_SIZE;/
  )
  assert.match(exported.html, /cardTagButton\.setAttribute\('aria-pressed', isCardTagSelected \? 'true' : 'false'\)/)
  assert.match(exported.html, /\.card-tag\.is-active/)
})
