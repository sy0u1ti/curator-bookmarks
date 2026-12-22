import assert from 'node:assert/strict'
import test from 'node:test'
import {
  detectExternalBookmarkFormat,
  parseExternalBookmarksFile
} from './bookmark-external-import.js'
import { previewExternalBookmarkFileImport } from '../options/external-bookmark-import.js'

test('Pocket CSV and HTML exports are auto-detected and preserve unread/archive folders, tags, and dates', () => {
  const pocketCsv = [
    'title,url,time_added,tags,status',
    '"Local-First Essay",https://inkandswitch.com/local-first/,1734400000,"architecture|local-first",unread',
    '"Archived Tool",https://example.org/tool,1734401000,"tools|productivity",archive',
    '"Invalid",javascript:alert(1),1734402000,"bad",unread'
  ].join('\n')

  assert.equal(detectExternalBookmarkFormat(pocketCsv, 'part_000000.csv'), 'pocket-csv')
  const csvResult = parseExternalBookmarksFile(pocketCsv, 'part_000000.csv')
  assert.equal(csvResult.format, 'pocket-csv')
  assert.equal(csvResult.items.length, 2)
  assert.equal(csvResult.skippedCount, 1)
  assert.deepEqual(csvResult.items[0].folderPath, ['Pocket', '未读'])
  assert.deepEqual(csvResult.items[0].tags, ['architecture', 'local-first'])
  assert.equal(csvResult.items[0].dateAdded, 1734400000 * 1000)
  assert.deepEqual(csvResult.items[1].folderPath, ['Pocket', '已归档'])

  const pocketHtml = `<!DOCTYPE html>
  <html><head><title>Pocket Export</title></head><body>
    <h1>Unread</h1>
    <ul><li><a href="https://example.org/unread" time_added="1734400000" tags="ai,reading">Unread Article</a></li></ul>
    <h1>Read Archive</h1>
    <ul><li><a href="https://example.org/done" time_added="1734405000" tags="done">Done Article</a></li></ul>
  </body></html>`

  assert.equal(detectExternalBookmarkFormat(pocketHtml, 'ril_export.html'), 'pocket-html')
  const htmlResult = parseExternalBookmarksFile(pocketHtml, 'ril_export.html')
  assert.equal(htmlResult.format, 'pocket-html')
  assert.equal(htmlResult.items.length, 2)
  assert.deepEqual(htmlResult.items[0].folderPath, ['Pocket', '未读'])
  assert.deepEqual(htmlResult.items[0].tags, ['ai', 'reading'])
  assert.deepEqual(htmlResult.items[1].folderPath, ['Pocket', '已归档'])
})

test('Karakeep / Hoarder JSON export preserves lists, tags, summaries, notes, and highlights', () => {
  const karakeepJson = JSON.stringify({
    lists: [
      { id: 'list-1', name: '前端架构', bookmarks: ['bm-1'] }
    ],
    bookmarks: [
      {
        id: 'bm-1',
        createdAt: '2026-12-15T10:00:00.000Z',
        title: 'React Compiler Deep Dive',
        favourited: true,
        archived: false,
        note: '项目升级前必看',
        summary: '详解 React 编译期自动记忆化原理',
        tags: [{ id: 't1', name: 'React' }, { id: 't2', name: '性能优化' }],
        highlights: [
          { text: '细粒度缓存不再需要手写 useMemo', note: '核心收益' }
        ],
        content: {
          type: 'link',
          url: 'https://react.dev/learn/react-compiler',
          title: 'React Compiler'
        }
      },
      {
        id: 'bm-note-only',
        content: { type: 'text', text: '纯文本备忘没有网址' }
      }
    ]
  })

  assert.equal(detectExternalBookmarkFormat(karakeepJson, 'karakeep-export.json'), 'karakeep-json')
  const parsed = parseExternalBookmarksFile(karakeepJson, 'karakeep-export.json')
  assert.equal(parsed.format, 'karakeep-json')
  assert.equal(parsed.items.length, 1)
  assert.equal(parsed.skippedCount, 1)
  assert.deepEqual(parsed.items[0].folderPath, ['Karakeep', '前端架构'])
  assert.deepEqual(parsed.items[0].tags, ['React', '性能优化', '收藏'])
  assert.match(parsed.items[0].notes, /项目升级前必看/)
  assert.match(parsed.items[0].notes, /> 细粒度缓存不再需要手写 useMemo/)
})

test('Omnivore JSON export preserves labels, folder, highlights, and preview detects duplicates accurately', async () => {
  const omnivoreJson = JSON.stringify([
    {
      title: 'Building Local-First Apps',
      url: 'https://example.org/local-first',
      savedAt: '2026-11-20T09:00:00Z',
      state: 'ARCHIVED',
      labels: [{ name: 'LocalFirst' }, { name: 'Database' }],
      highlights: [
        { quote: 'Offline support should be default', annotation: '关键设计原则' }
      ],
      note: '可参考同步模型'
    },
    {
      title: 'Duplicate Existing Link',
      url: 'https://existing.example.org/page',
      savedAt: '2026-11-21T09:00:00Z',
      labels: ['ExistingTag']
    }
  ])

  assert.equal(detectExternalBookmarkFormat(omnivoreJson, 'metadata_0.json'), 'omnivore-json')
  const parsed = parseExternalBookmarksFile(omnivoreJson, 'metadata_0.json')
  assert.equal(parsed.format, 'omnivore-json')
  assert.equal(parsed.items.length, 2)
  assert.deepEqual(parsed.items[0].folderPath, ['Omnivore', '已归档'])
  assert.deepEqual(parsed.items[0].tags, ['LocalFirst', 'Database'])
  assert.match(parsed.items[0].notes, /> Offline support should be default/)
  assert.match(parsed.items[0].notes, /关键设计原则/)

  const preview = await previewExternalBookmarkFileImport(omnivoreJson, 'metadata_0.json', {
    getBookmarkTree: async () => [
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
                id: 'ex-1',
                parentId: '1',
                title: 'Old',
                url: 'https://existing.example.org/page',
                syncing: false
              }
            ]
          }
        ]
      }
    ]
  })

  assert.equal(preview.formatLabel, 'Omnivore JSON')
  assert.equal(preview.totalCount, 2)
  assert.equal(preview.newCount, 1)
  assert.equal(preview.duplicateCount, 1)
  assert.equal(preview.withTagsCount, 2)
  assert.equal(preview.withNotesCount, 1)
})
