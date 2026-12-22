import { parseBookmarkNotesBlocks } from '../shared/bookmark-highlights.js'

export type SinglePageArchiveFormat = 'mhtml' | 'html' | 'markdown'
export type BundleArchiveFormat = 'bundle-html' | 'bundle-markdown'

export interface ArchiveChapterInput {
  id: string
  title: string
  url: string
  author?: string
  publishedTime?: string
  folderPath?: string
  tags?: string[]
  summary?: string
  notes?: string
  highlights?: string[]
  markdownBody?: string
  mainText?: string
  archivedAt?: Date
}

function formatIsoDate(date: Date): string {
  const y = String(date.getFullYear())
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function formatDateTime(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${formatIsoDate(date)} ${hh}:${mm}`
}

function sanitizeFilenameStem(title: string, fallback: string): string {
  return (
    String(title || fallback)
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
      .replace(/[. ]+$/, '')
      .trim()
      .slice(0, 90) || fallback
  )
}

export function getArchiveFilenameForFormat(
  title: string,
  format: SinglePageArchiveFormat | BundleArchiveFormat,
  now = new Date()
): string {
  const stem = sanitizeFilenameStem(
    title,
    format.startsWith('bundle-') ? '网页归档合集' : '网页存档'
  )
  const datePart = formatIsoDate(now)
  if (format === 'mhtml') return `${stem}-${datePart}.mhtml`
  if (format === 'html' || format === 'bundle-html') return `${stem}-${datePart}.html`
  return `${stem}-${datePart}.md`
}

function escapeYamlScalar(value: string): string {
  const cleaned = String(value || '').replace(/[\r\n]+/g, ' ').trim()
  if (!cleaned) return '""'
  if (/[:#[\]{}&*!|>'"%@`,-]|^\s|\s$/.test(cleaned)) {
    return JSON.stringify(cleaned)
  }
  return cleaned
}

function extractHighlightsAndNotes(input: ArchiveChapterInput): {
  highlights: string[]
  plainNotes: string
} {
  const explicitHighlights = Array.isArray(input.highlights)
    ? input.highlights.map((q) => String(q || '').trim()).filter(Boolean)
    : []
  const parsed = input.notes ? parseBookmarkNotesBlocks(input.notes) : { clips: [], plainNotes: '' }
  const merged = Array.from(
    new Set([
      ...explicitHighlights,
      ...parsed.clips.map((clip) => clip.quote.trim()).filter(Boolean)
    ])
  )
  return {
    highlights: merged,
    plainNotes: parsed.plainNotes.trim()
  }
}

export function buildSinglePageMarkdownArchive(input: ArchiveChapterInput): string {
  const archivedAt = input.archivedAt ?? new Date()
  const title = String(input.title || input.url || '网页存档').replace(/\s+/g, ' ').trim()
  const url = String(input.url || '').trim()
  const tags = Array.isArray(input.tags) ? input.tags.map((t) => t.trim()).filter(Boolean) : []
  const { highlights, plainNotes } = extractHighlightsAndNotes(input)
  const body = String(input.markdownBody || input.mainText || input.summary || '').trim()

  const lines: string[] = ['---']
  lines.push(`title: ${escapeYamlScalar(title)}`)
  if (url) lines.push(`source: ${escapeYamlScalar(url)}`)
  lines.push(`archived_at: ${escapeYamlScalar(archivedAt.toISOString())}`)
  if (input.author) lines.push(`author: ${escapeYamlScalar(input.author)}`)
  if (input.publishedTime) lines.push(`published: ${escapeYamlScalar(input.publishedTime)}`)
  if (input.folderPath) lines.push(`folder: ${escapeYamlScalar(input.folderPath)}`)
  if (tags.length > 0) {
    lines.push('tags:')
    for (const tag of tags) {
      lines.push(`  - ${escapeYamlScalar(tag)}`)
    }
  }
  lines.push('---', '')
  lines.push(`# ${title}`, '')

  if (url) {
    lines.push(`> 原文链接：[${url}](${url}) · 存档于 ${formatDateTime(archivedAt)}`, '')
  }
  if (input.summary && input.summary.trim() && !body.startsWith(input.summary.trim())) {
    lines.push(`**摘要**：${input.summary.trim()}`, '')
  }
  if (highlights.length > 0) {
    lines.push('## 划线摘录', '')
    for (const quote of highlights) {
      lines.push(`> ${quote}`, '')
    }
  }
  if (plainNotes) {
    lines.push('## 个人笔记', '', plainNotes, '')
  }
  if (body) {
    lines.push('## 正文内容', '', body)
  }

  return `${lines.join('\n').trim()}\n`
}

export function escapeHtmlText(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function isSafeLinkHref(url: string): boolean {
  return /^https?:\/\//i.test(url.trim())
}

function renderInlineMarkdownToHtml(raw: string): string {
  // Escape HTML first so user/page content can never inject executable markup.
  let html = escapeHtmlText(raw)
  // Protect inline code spans with placeholders (Markdown-it / Marked strategy)
  // so bold, italic, strikethrough, and link regexes never corrupt literal code.
  const codeSpans: string[] = []
  html = html.replace(/`([^`]+)`/g, (_match, code: string) => {
    const token = `\u0000CODE${codeSpans.length}\u0000`
    codeSpans.push(`<code>${code}</code>`)
    return token
  })
  // Links [label](url)
  html = html.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label: string, href: string) => {
    const safeHref = isSafeLinkHref(href) ? href : '#'
    return `<a href="${safeHref}" target="_blank" rel="noopener noreferrer">${label}</a>`
  })
  // Bold (**text**)
  html = html.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  // Strikethrough (~~text~~)
  html = html.replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
  // Italic (*text*, avoiding empty/space-bounded asterisks)
  html = html.replace(/(^|[^*])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?!\*)/g, '$1<em>$2</em>')
  // Restore protected inline code spans
  if (codeSpans.length > 0) {
    html = html.replace(/\u0000CODE(\d+)\u0000/g, (_match, index: string) => codeSpans[Number(index)] ?? '')
  }
  return html
}

const HORIZONTAL_RULE_PATTERN = /^(?:[-*_]\s*){3,}$/

function renderListItemHtml(itemText: string): string {
  const taskMatch = /^\[([ xX])\]\s+(.+)$/.exec(itemText)
  if (taskMatch) {
    const checked = taskMatch[1].toLowerCase() === 'x'
    return `<li class="task-item"><input type="checkbox"${checked ? ' checked' : ''} disabled aria-label="${checked ? '已完成' : '未完成'}"><span>${renderInlineMarkdownToHtml(taskMatch[2])}</span></li>`
  }
  return `<li>${renderInlineMarkdownToHtml(itemText)}</li>`
}

export function renderMarkdownBodyToSafeHtml(markdown: string): string {
  const source = String(markdown || '').replace(/\r\n?/g, '\n').trim()
  if (!source) {
    return '<p class="empty-note">（该条目暂无本地正文，可点击原链接查看）</p>'
  }

  const lines = source.split('\n')
  const out: string[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    if (!trimmed) {
      i += 1
      continue
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim().replace(/[^a-zA-Z0-9_+-]/g, '')
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1
      out.push(`<pre><code${lang ? ` class="language-${lang}"` : ''}>${escapeHtmlText(codeLines.join('\n'))}</code></pre>`)
      continue
    }

    // Headings
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/)
    if (headingMatch) {
      const level = Math.min(4, Math.max(2, headingMatch[1].length + 1))
      out.push(`<h${level}>${renderInlineMarkdownToHtml(headingMatch[2])}</h${level}>`)
      i += 1
      continue
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''))
        i += 1
      }
      out.push(`<blockquote>${quoteLines.map((q) => `<p>${renderInlineMarkdownToHtml(q)}</p>`).join('')}</blockquote>`)
      continue
    }

    // Horizontal rule
    if (HORIZONTAL_RULE_PATTERN.test(trimmed)) {
      out.push('<hr>')
      i += 1
      continue
    }

    // Unordered list (including GFM task checkboxes)
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(renderListItemHtml(lines[i].trim().replace(/^[-*+]\s+/, '')))
        i += 1
      }
      out.push(`<ul>${items.join('')}</ul>`)
      continue
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${renderInlineMarkdownToHtml(lines[i].trim().replace(/^\d+\.\s+/, ''))}</li>`)
        i += 1
      }
      out.push(`<ol>${items.join('')}</ol>`)
      continue
    }

    // Markdown table
    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\|[\s:|-]+\|?$/.test(lines[i + 1].trim())) {
      const parseRow = (rowLine: string) =>
        rowLine.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => cell.trim())
      const headerCells = parseRow(trimmed)
      i += 2
      const bodyRows: string[][] = []
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        bodyRows.push(parseRow(lines[i]))
        i += 1
      }
      const thead = `<thead><tr>${headerCells.map((c) => `<th>${renderInlineMarkdownToHtml(c)}</th>`).join('')}</tr></thead>`
      const tbody = `<tbody>${bodyRows.map((row) => `<tr>${row.map((c) => `<td>${renderInlineMarkdownToHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody>`
      out.push(`<div class="table-wrap"><table>${thead}${tbody}</table></div>`)
      continue
    }

    // Paragraph
    const paraLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('```') &&
      !lines[i].trim().startsWith('>') &&
      !HORIZONTAL_RULE_PATTERN.test(lines[i].trim()) &&
      !/^#{1,4}\s+/.test(lines[i].trim()) &&
      !/^[-*+]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim())
      i += 1
    }
    out.push(`<p>${renderInlineMarkdownToHtml(paraLines.join(' '))}</p>`)
  }

  return out.join('\n')
}

export function buildMultiPageMarkdownBundle(
  bundleTitle: string,
  chapters: readonly ArchiveChapterInput[],
  now = new Date()
): string {
  const safeTitle = String(bundleTitle || '网页归档合集').replace(/\s+/g, ' ').trim() || '网页归档合集'
  const lines: string[] = [
    '---',
    `title: ${escapeYamlScalar(safeTitle)}`,
    `archived_at: ${escapeYamlScalar(now.toISOString())}`,
    `page_count: ${chapters.length}`,
    'generator: Curator Archive Studio',
    '---',
    '',
    `# ${safeTitle}`,
    '',
    `> 共收录 **${chapters.length}** 篇离线页面 · 打包于 ${formatDateTime(now)}`,
    '',
    '## 目录',
    ''
  ]

  chapters.forEach((chapter, idx) => {
    const num = idx + 1
    const chTitle = String(chapter.title || chapter.url || `第 ${num} 篇`).replace(/\s+/g, ' ').trim()
    lines.push(`${num}. [${chTitle}](#chapter-${num})`)
  })

  chapters.forEach((chapter, idx) => {
    const num = idx + 1
    const chTitle = String(chapter.title || chapter.url || `第 ${num} 篇`).replace(/\s+/g, ' ').trim()
    const url = String(chapter.url || '').trim()
    const tags = Array.isArray(chapter.tags) ? chapter.tags.map((t) => t.trim()).filter(Boolean) : []
    const { highlights, plainNotes } = extractHighlightsAndNotes(chapter)
    const body = String(chapter.markdownBody || chapter.mainText || chapter.summary || '').trim()

    lines.push('', '---', '', `<a id="chapter-${num}"></a>`, `## ${num}. ${chTitle}`, '')
    if (url) lines.push(`- **原链接**：[${url}](${url})`)
    if (chapter.folderPath) lines.push(`- **所属目录**：${chapter.folderPath}`)
    if (tags.length) lines.push(`- **标签**：${tags.map((t) => `\`#${t}\``).join(' ')}`)
    if (chapter.summary && chapter.summary.trim() && !body.startsWith(chapter.summary.trim())) {
      lines.push('', `**摘要**：${chapter.summary.trim()}`)
    }
    if (highlights.length) {
      lines.push('', '### 划线摘录', '')
      for (const quote of highlights) {
        lines.push(`> ${quote}`, '')
      }
    }
    if (plainNotes) {
      lines.push('', '### 个人笔记', '', plainNotes)
    }
    if (body) {
      lines.push('', body)
    }
  })

  return `${lines.join('\n').trim()}\n`
}

const SHARED_READER_CSS = `
:root {
  color-scheme: light dark;
  --bg: #fafafa;
  --surface: #ffffff;
  --surface-2: #f3f4f6;
  --text: #18181b;
  --muted: #52525b;
  --border: #e4e4e7;
  --accent: #2563eb;
  --accent-soft: rgba(37, 99, 235, 0.1);
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #111113;
    --surface: #18181b;
    --surface-2: #222227;
    --text: #f4f4f5;
    --muted: #a1a1aa;
    --border: #2c2c32;
    --accent: #60a5fa;
    --accent-soft: rgba(96, 165, 250, 0.14);
  }
}
* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
  line-height: 1.75;
}
.layout {
  display: grid;
  grid-template-columns: 270px minmax(0, 1fr);
  max-width: 1180px;
  margin: 0 auto;
  min-height: 100vh;
}
.toc {
  position: sticky;
  top: 0;
  height: 100vh;
  overflow-y: auto;
  padding: 28px 20px;
  border-right: 1px solid var(--border);
  background: var(--surface);
}
.toc-brand { font-size: 12px; color: var(--muted); margin: 0 0 6px; letter-spacing: 0.03em; }
.toc-title { font-size: 16px; font-weight: 700; margin: 0 0 4px; line-height: 1.35; }
.toc-meta { font-size: 12px; color: var(--muted); margin: 0 0 18px; }
.toc-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 4px; }
.toc-list a {
  display: flex;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 8px;
  color: var(--muted);
  text-decoration: none;
  font-size: 13px;
  line-height: 1.4;
}
.toc-list a:hover { background: var(--accent-soft); color: var(--text); }
.toc-num { font-variant-numeric: tabular-nums; color: var(--accent); font-weight: 600; flex: none; }
.content { padding: 36px 40px 80px; min-width: 0; }
.chapter {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 28px 32px;
  margin-bottom: 28px;
  scroll-margin-top: 24px;
}
.chapter-header { border-bottom: 1px solid var(--border); padding-bottom: 16px; margin-bottom: 20px; }
.chapter-kicker { font-size: 12px; color: var(--accent); font-weight: 600; margin: 0 0 6px; }
.chapter-title { margin: 0 0 8px; font-size: 22px; line-height: 1.35; }
.chapter-meta { font-size: 12px; color: var(--muted); display: flex; flex-wrap: wrap; gap: 8px 14px; }
.chapter-meta a { color: var(--accent); word-break: break-all; }
.tag-list { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.tag { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: var(--surface-2); color: var(--muted); }
.callout { background: var(--surface-2); border-left: 3px solid var(--accent); padding: 12px 16px; border-radius: 0 8px 8px 0; margin: 16px 0; }
.chapter-body h2, .chapter-body h3, .chapter-body h4 { margin: 1.4em 0 0.5em; line-height: 1.35; }
.chapter-body p { margin: 0 0 1em; }
.chapter-body a { color: var(--accent); }
.chapter-body blockquote { margin: 1em 0; padding: 8px 16px; border-left: 3px solid var(--border); color: var(--muted); background: var(--surface-2); border-radius: 0 8px 8px 0; }
.chapter-body pre { overflow-x: auto; padding: 14px 16px; border-radius: 10px; background: var(--surface-2); border: 1px solid var(--border); font-size: 13px; line-height: 1.55; }
.chapter-body code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.9em; background: var(--surface-2); padding: 1px 5px; border-radius: 4px; }
.chapter-body pre code { background: transparent; padding: 0; }
.chapter-body hr { border: 0; border-top: 1px solid var(--border); margin: 20px 0; }
.chapter-body del { color: var(--muted); }
.chapter-body li.task-item { list-style: none; display: flex; align-items: baseline; gap: 8px; margin-left: -1.1em; }
.chapter-body li.task-item input[type="checkbox"] { accent-color: var(--accent); margin: 0; }
.table-wrap { overflow-x: auto; margin: 16px 0; }
table { border-collapse: collapse; width: 100%; font-size: 14px; }
th, td { border: 1px solid var(--border); padding: 8px 10px; text-align: left; }
th { background: var(--surface-2); }
.empty-note { color: var(--muted); font-style: italic; }
@media (prefers-reduced-motion: reduce) {
  html { scroll-behavior: auto; }
}
@media (max-width: 820px) {
  .layout { grid-template-columns: 1fr; }
  .toc { position: static; height: auto; border-right: 0; border-bottom: 1px solid var(--border); }
  .content { padding: 20px 16px 48px; }
  .chapter { padding: 20px 18px; }
}
@media print {
  body { background: #ffffff; color: #111111; }
  .layout { display: block; max-width: none; }
  .toc { display: none; }
  .content { padding: 0; }
  .chapter { border: 0; border-radius: 0; padding: 0 0 24px; margin-bottom: 24px; page-break-after: auto; }
  .chapter-body pre, .chapter-body blockquote, .callout, .table-wrap { break-inside: avoid; }
}
`.trim()

export function buildMultiPageHtmlBundle(
  bundleTitle: string,
  chapters: readonly ArchiveChapterInput[],
  now = new Date()
): string {
  const safeTitle = String(bundleTitle || '网页归档合集').replace(/\s+/g, ' ').trim() || '网页归档合集'
  const tocHtml = chapters
    .map((chapter, idx) => {
      const num = idx + 1
      const chTitle = String(chapter.title || chapter.url || `第 ${num} 篇`).replace(/\s+/g, ' ').trim()
      return `<li><a href="#chapter-${num}"><span class="toc-num">${String(num).padStart(2, '0')}</span><span>${escapeHtmlText(chTitle)}</span></a></li>`
    })
    .join('\n')

  const chaptersHtml = chapters
    .map((chapter, idx) => {
      const num = idx + 1
      const chTitle = String(chapter.title || chapter.url || `第 ${num} 篇`).replace(/\s+/g, ' ').trim()
      const url = String(chapter.url || '').trim()
      const tags = Array.isArray(chapter.tags) ? chapter.tags.map((t) => t.trim()).filter(Boolean) : []
      const { highlights, plainNotes } = extractHighlightsAndNotes(chapter)
      const bodySource = String(chapter.markdownBody || chapter.mainText || '').trim()

      const metaParts: string[] = []
      if (url && isSafeLinkHref(url)) {
        metaParts.push(`<a href="${escapeHtmlText(url)}" target="_blank" rel="noopener noreferrer">${escapeHtmlText(url)}</a>`)
      }
      if (chapter.folderPath) {
        metaParts.push(`<span>目录：${escapeHtmlText(chapter.folderPath)}</span>`)
      }
      if (chapter.author) {
        metaParts.push(`<span>作者：${escapeHtmlText(chapter.author)}</span>`)
      }

      const tagsHtml = tags.length
        ? `<div class="tag-list">${tags.map((tag) => `<span class="tag">#${escapeHtmlText(tag)}</span>`).join('')}</div>`
        : ''

      const summaryHtml = chapter.summary && chapter.summary.trim()
        ? `<div class="callout"><strong>摘要：</strong>${escapeHtmlText(chapter.summary.trim())}</div>`
        : ''

      const highlightsHtml = highlights.length
        ? `<section class="callout"><strong>划线摘录</strong>${highlights.map((q) => `<p>「${escapeHtmlText(q)}」</p>`).join('')}</section>`
        : ''

      const notesHtml = plainNotes
        ? `<section class="callout"><strong>个人笔记</strong><p>${escapeHtmlText(plainNotes).replace(/\n/g, '<br>')}</p></section>`
        : ''

      const bodyHtml = renderMarkdownBodyToSafeHtml(bodySource)

      return `
      <article class="chapter" id="chapter-${num}">
        <header class="chapter-header">
          <p class="chapter-kicker">第 ${num} / ${chapters.length} 篇</p>
          <h2 class="chapter-title">${escapeHtmlText(chTitle)}</h2>
          <div class="chapter-meta">${metaParts.join('')}</div>
          ${tagsHtml}
        </header>
        ${summaryHtml}
        ${highlightsHtml}
        ${notesHtml}
        <div class="chapter-body">
          ${bodyHtml}
        </div>
      </article>`
    })
    .join('\n')

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="generator" content="Curator Archive Studio">
  <title>${escapeHtmlText(safeTitle)}</title>
  <style>${SHARED_READER_CSS}</style>
</head>
<body>
  <div class="layout">
    <aside class="toc" aria-label="合集目录">
      <p class="toc-brand">Curator 离线归档合集</p>
      <h1 class="toc-title">${escapeHtmlText(safeTitle)}</h1>
      <p class="toc-meta">共 ${chapters.length} 篇 · ${escapeHtmlText(formatDateTime(now))}</p>
      <ol class="toc-list">
        ${tocHtml}
      </ol>
    </aside>
    <main class="content">
      ${chaptersHtml}
    </main>
  </div>
</body>
</html>
`
}

export function buildSinglePageReaderHtmlArchive(input: ArchiveChapterInput): string {
  const title = String(input.title || input.url || '网页存档').replace(/\s+/g, ' ').trim()
  return buildMultiPageHtmlBundle(title, [input], input.archivedAt ?? new Date())
}
