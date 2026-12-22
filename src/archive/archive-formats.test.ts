import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildMultiPageHtmlBundle,
  buildMultiPageMarkdownBundle,
  buildSinglePageMarkdownArchive,
  getArchiveFilenameForFormat,
  renderMarkdownBodyToSafeHtml
} from './archive-formats.js'

test('getArchiveFilenameForFormat produces clean filenames for single and bundle formats', () => {
  const fixed = new Date('2026-12-17T08:00:00Z')
  assert.equal(getArchiveFilenameForFormat('设计 / 规范: v2', 'mhtml', fixed), '设计 _ 规范_ v2-2026-12-17.mhtml')
  assert.equal(getArchiveFilenameForFormat('设计 / 规范: v2', 'html', fixed), '设计 _ 规范_ v2-2026-12-17.html')
  assert.equal(getArchiveFilenameForFormat('设计 / 规范: v2', 'markdown', fixed), '设计 _ 规范_ v2-2026-12-17.md')
  assert.equal(getArchiveFilenameForFormat('架构合集', 'bundle-html', fixed), '架构合集-2026-12-17.html')
  assert.equal(getArchiveFilenameForFormat('架构合集', 'bundle-markdown', fixed), '架构合集-2026-12-17.md')
})

test('buildSinglePageMarkdownArchive emits YAML frontmatter, highlights, notes, and body', () => {
  const md = buildSinglePageMarkdownArchive({
    id: 'p1',
    title: 'Local-First: Principles',
    url: 'https://example.org/local-first',
    author: 'Martin',
    folderPath: '书签栏 / 架构',
    tags: ['架构', '本地优先'],
    summary: '本地优先软件的七大核心原则。',
    notes: '> 离线可用是第一公民。\nhttps://example.org/local-first#:~:text=offline\n\n值得反复重读。',
    markdownBody: '## 第一原则\n\n无需等待网络即可读写数据。',
    archivedAt: new Date('2026-12-17T08:00:00Z')
  })

  assert.match(md, /^---\n/)
  assert.match(md, /title: "Local-First: Principles"/)
  assert.match(md, /tags:\n  - 架构\n  - 本地优先/)
  assert.match(md, /## 划线摘录\n\n> 离线可用是第一公民。/)
  assert.match(md, /## 个人笔记\n\n值得反复重读。/)
  assert.match(md, /## 第一原则/)
})

test('buildMultiPageMarkdownBundle and buildMultiPageHtmlBundle generate TOC and escape untrusted HTML', () => {
  const fixed = new Date('2026-12-17T08:00:00Z')
  const chapters = [
    {
      id: 'c1',
      title: '第一篇 <script>alert(1)</script>',
      url: 'https://example.org/one',
      tags: ['研究'],
      markdownBody: '## 小节\n\n- 要点一\n- 要点二\n\n```ts\nconst x = 1 < 2\n```'
    },
    {
      id: 'c2',
      title: '第二篇 实战笔记',
      url: 'https://example.org/two',
      summary: '总结工程落地步骤。',
      markdownBody: '> 保持简单\n\n查看 [官方文档](https://example.org/docs)。'
    }
  ]

  const md = buildMultiPageMarkdownBundle('双篇研究合集', chapters, fixed)
  assert.match(md, /## 目录/)
  assert.match(md, /1\. \[第一篇 <script>alert\(1\)<\/script>\]\(#chapter-1\)/)
  assert.match(md, /2\. \[第二篇 实战笔记\]\(#chapter-2\)/)
  assert.match(md, /<a id="chapter-2"><\/a>/)

  const html = buildMultiPageHtmlBundle('双篇研究合集', chapters, fixed)
  assert.match(html, /aria-label="合集目录"/)
  assert.match(html, /href="#chapter-1"/)
  assert.match(html, /href="#chapter-2"/)
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/)
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.match(html, /<ul><li>要点一<\/li><li>要点二<\/li><\/ul>/)
  assert.match(html, /<a href="https:\/\/example\.org\/docs"/)
  assert.match(renderMarkdownBodyToSafeHtml('| A | B |\n| --- | --- |\n| 1 | 2 |'), /<table><thead>/)
  assert.match(html, /@media print/)
  assert.match(html, /prefers-reduced-motion: reduce/)
})

test('renderMarkdownBodyToSafeHtml protects inline code spans and renders italic, strike, hr, and task lists', () => {
  const rendered = renderMarkdownBodyToSafeHtml([
    '使用 `**raw** *code* [x](https://a.test)` 与 **粗体** *斜体* ~~删除~~。',
    '',
    '---',
    '',
    '- [x] 已完成任务',
    '- [ ] 待办任务'
  ].join('\n'))

  assert.match(rendered, /<code>\*\*raw\*\* \*code\* \[x\]\(https:\/\/a\.test\)<\/code>/)
  assert.match(rendered, /<strong>粗体<\/strong>/)
  assert.match(rendered, /<em>斜体<\/em>/)
  assert.match(rendered, /<del>删除<\/del>/)
  assert.match(rendered, /<hr>/)
  assert.match(rendered, /class="task-item"><input type="checkbox" checked disabled/)
  assert.match(rendered, /class="task-item"><input type="checkbox" disabled/)
})
