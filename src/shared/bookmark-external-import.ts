import { isBareWebAddress } from './text.js'

export type ExternalBookmarkImportFormat = 'netscape-html' | 'raindrop-csv' | 'markdown'

export interface ExternalBookmarkImportItem {
  title: string
  url: string
  folderPath: string[]
  tags: string[]
  notes: string
  dateAdded?: number
}

export interface ExternalBookmarkImportResult {
  format: ExternalBookmarkImportFormat
  items: ExternalBookmarkImportItem[]
  skippedCount: number
}

interface HtmlToken {
  kind: 'tag' | 'text'
  name: string
  closing: boolean
  rawAttributes: string
  text: string
}

interface MarkdownLinkMatch {
  title: string
  url: string
  remainder: string
}

const NAMED_HTML_ENTITIES: Record<string, string> = Object.assign(Object.create(null), {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' '
})

const MAX_EXTERNAL_IMPORT_ITEMS = 20_000
const MAX_EXTERNAL_IMPORT_FOLDER_DEPTH = 32
const FORMAT_DETECT_HEAD_LENGTH = 8192
const UNSAFE_URL_CONTROL_OR_SPACE_PATTERN = /[\u0000-\u001F\u007F\s]/
const SAFE_HTTP_PREFIX_PATTERN = /^https?:\/\/[^/]/i

const CSV_URL_HEADERS = new Set([
  'url',
  'link',
  'href',
  'uri',
  'website',
  'bookmarkurl',
  '网址',
  '链接'
])

const CSV_TITLE_HEADERS = new Set([
  'title',
  'name',
  'bookmarktitle',
  '标题',
  '名称'
])

const CSV_FOLDER_HEADERS = new Set([
  'folder',
  'collection',
  'path',
  'category',
  'group',
  '文件夹',
  '目录',
  '分组'
])

const CSV_TAGS_HEADERS = new Set([
  'tags',
  'tag',
  'keywords',
  'labels',
  '标签'
])

const CSV_PRIMARY_NOTE_HEADERS = new Set([
  'note',
  'notes',
  'comment',
  'memo',
  '笔记',
  '备注'
])

const CSV_SECONDARY_NOTE_HEADERS = new Set([
  'excerpt',
  '摘录'
])

const CSV_TERTIARY_NOTE_HEADERS = new Set([
  'description',
  'summary',
  '描述'
])

const CSV_DATE_HEADERS = new Set([
  'created',
  'date',
  'added',
  'dateadded',
  'createdat',
  'timestamp',
  '创建时间',
  '添加时间'
])

const NOTE_BOUNDARY_TAGS = new Set([
  'dt',
  'dl',
  'dd',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'a',
  'hr',
  'p',
  'body',
  'html'
])

const CURATOR_MARKDOWN_EXPORT_HEADER = 'Curator 书签导出'

export function detectExternalBookmarkFormat(
  content: string,
  fileName?: string
): ExternalBookmarkImportFormat {
  const cleanedContent = stripBom(content)
  const trimmedHead = cleanedContent.slice(0, FORMAT_DETECT_HEAD_LENGTH)

  if (
    /<!DOCTYPE\s+NETSCAPE-Bookmark-file-1/i.test(trimmedHead) ||
    /(?:<DL\b|<DT\b)[\s\S]*?<A\b[^>]*\bHREF\s*=/i.test(trimmedHead)
  ) {
    return 'netscape-html'
  }

  const normalizedFileName = String(fileName ?? '').trim().toLowerCase()
  if (normalizedFileName.endsWith('.html') || normalizedFileName.endsWith('.htm')) {
    return 'netscape-html'
  }
  if (normalizedFileName.endsWith('.csv')) {
    return 'raindrop-csv'
  }
  if (normalizedFileName.endsWith('.md') || normalizedFileName.endsWith('.markdown')) {
    return 'markdown'
  }

  if (looksLikeBookmarkCsvHeader(cleanedContent)) {
    return 'raindrop-csv'
  }

  if (/<A\b[^>]*\bHREF\s*=/i.test(trimmedHead)) {
    return 'netscape-html'
  }

  return 'markdown'
}

export function parseExternalBookmarksFile(
  content: string,
  fileName?: string
): ExternalBookmarkImportResult {
  const rawContent = typeof content === 'string' ? content : String(content ?? '')
  const format = detectExternalBookmarkFormat(rawContent, fileName)
  if (format === 'netscape-html') {
    return parseNetscapeBookmarksHtml(rawContent)
  }
  if (format === 'raindrop-csv') {
    return parseRaindropBookmarksCsv(rawContent)
  }
  return parseMarkdownBookmarks(rawContent)
}

export function parseNetscapeBookmarksHtml(content: string): ExternalBookmarkImportResult {
  const cleanedContent = stripBom(content)
  const tokens = tokenizeHtml(cleanedContent)
  const items: ExternalBookmarkImportItem[] = []
  let skippedCount = 0

  const folderStack: string[] = []
  const dlStack: Array<{ pushedFolder: boolean }> = []
  let pendingFolderName: string | null = null

  let collectingHeading = false
  let headingBuffer = ''

  let collectingAnchor = false
  let anchorAttributes: Record<string, string> = {}
  let anchorBuffer = ''

  let collectingNote = false
  let noteBuffer = ''

  let lastTarget: 'bookmark' | 'folder' | 'skipped' | null = null
  let lastItem: ExternalBookmarkImportItem | null = null

  const finalizeNote = () => {
    if (!collectingNote) {
      return
    }
    collectingNote = false
    const decodedNote = normalizeNotesText(unescapeHtml(noteBuffer))
    noteBuffer = ''
    if (decodedNote && lastTarget === 'bookmark' && lastItem) {
      lastItem.notes = lastItem.notes ? `${lastItem.notes}\n${decodedNote}` : decodedNote
    }
  }

  for (const token of tokens) {
    if (token.kind === 'text') {
      if (collectingHeading) {
        headingBuffer += token.text
      } else if (collectingAnchor) {
        anchorBuffer += token.text
      } else if (collectingNote) {
        noteBuffer += token.text
      }
      continue
    }

    const tagName = token.name
    if (collectingNote) {
      if (tagName === 'br' && !token.closing) {
        noteBuffer += '\n'
        continue
      }
      if (tagName === 'dd' && token.closing) {
        finalizeNote()
        continue
      }
      if (NOTE_BOUNDARY_TAGS.has(tagName)) {
        finalizeNote()
      } else {
        continue
      }
    }

    if (collectingHeading) {
      if (tagName === 'h3' && token.closing) {
        collectingHeading = false
        const folderName = collapseSingleLine(unescapeHtml(headingBuffer))
        headingBuffer = ''
        pendingFolderName = folderName
        lastTarget = 'folder'
        lastItem = null
        continue
      }
      if (NOTE_BOUNDARY_TAGS.has(tagName)) {
        collectingHeading = false
        headingBuffer = ''
      } else {
        continue
      }
    }

    if (collectingAnchor) {
      if (tagName === 'a' && token.closing) {
        collectingAnchor = false
        const rawHref = unescapeHtml(anchorAttributes.href || '').trim()
        const rawTitle = collapseSingleLine(unescapeHtml(anchorBuffer))
        const rawTags = unescapeHtml(anchorAttributes.tags || anchorAttributes.tag || '')
        const dateAdded = parseTimestampValue(anchorAttributes.add_date)
        anchorAttributes = {}
        anchorBuffer = ''

        const validUrl = normalizeHttpUrl(rawHref)
        if (!validUrl) {
          skippedCount += 1
          lastTarget = 'skipped'
          lastItem = null
          continue
        }

        if (items.length >= MAX_EXTERNAL_IMPORT_ITEMS) {
          skippedCount += 1
        } else {
          const entry: ExternalBookmarkImportItem = {
            title: rawTitle || validUrl,
            url: validUrl,
            folderPath: [...folderStack],
            tags: splitNormalizedTags(rawTags),
            notes: '',
            ...(dateAdded !== undefined ? { dateAdded } : {})
          }
          items.push(entry)
          lastTarget = 'bookmark'
          lastItem = entry
        }
        continue
      }
      if (NOTE_BOUNDARY_TAGS.has(tagName) && tagName !== 'a') {
        collectingAnchor = false
        anchorAttributes = {}
        anchorBuffer = ''
      } else {
        continue
      }
    }

    if (!token.closing && tagName === 'h3') {
      pendingFolderName = null
      collectingHeading = true
      headingBuffer = ''
      continue
    }

    if (!token.closing && tagName === 'dl') {
      if (pendingFolderName !== null) {
        const canPushFolder =
          Boolean(pendingFolderName) && folderStack.length < MAX_EXTERNAL_IMPORT_FOLDER_DEPTH
        if (canPushFolder) {
          folderStack.push(pendingFolderName)
        }
        dlStack.push({ pushedFolder: canPushFolder })
        pendingFolderName = null
      } else {
        dlStack.push({ pushedFolder: false })
      }
      lastTarget = null
      lastItem = null
      continue
    }

    if (token.closing && tagName === 'dl') {
      pendingFolderName = null
      const popped = dlStack.pop()
      if (popped?.pushedFolder) {
        folderStack.pop()
      }
      lastTarget = null
      lastItem = null
      continue
    }

    if (!token.closing && tagName === 'a') {
      pendingFolderName = null
      collectingAnchor = true
      anchorAttributes = parseHtmlAttributes(token.rawAttributes)
      anchorBuffer = ''
      continue
    }

    if (!token.closing && tagName === 'dd') {
      if (lastTarget === 'bookmark' && lastItem) {
        collectingNote = true
        noteBuffer = ''
      }
    }
  }

  finalizeNote()
  return {
    format: 'netscape-html',
    items,
    skippedCount
  }
}

export function parseRaindropBookmarksCsv(content: string): ExternalBookmarkImportResult {
  const cleanedContent = stripBom(content)
  const rows = parseCsvRows(cleanedContent)
  const nonEmptyRows = rows.filter(row => row.some(cell => cell.trim().length > 0))
  if (nonEmptyRows.length < 2) {
    return {
      format: 'raindrop-csv',
      items: [],
      skippedCount: 0
    }
  }

  const headerRow = nonEmptyRows[0]
  const normalizedHeaders = headerRow.map(normalizeCsvHeaderName)
  const urlIndex = findFirstHeaderIndex(normalizedHeaders, CSV_URL_HEADERS)
  if (urlIndex < 0) {
    return {
      format: 'raindrop-csv',
      items: [],
      skippedCount: 0
    }
  }

  const titleIndex = findFirstHeaderIndex(normalizedHeaders, CSV_TITLE_HEADERS)
  const folderIndex = findFirstHeaderIndex(normalizedHeaders, CSV_FOLDER_HEADERS)
  const tagsIndex = findFirstHeaderIndex(normalizedHeaders, CSV_TAGS_HEADERS)
  const dateIndex = findFirstHeaderIndex(normalizedHeaders, CSV_DATE_HEADERS)
  const noteIndices = collectOrderedNoteHeaderIndices(normalizedHeaders)

  const items: ExternalBookmarkImportItem[] = []
  let skippedCount = 0

  for (let rowIndex = 1; rowIndex < nonEmptyRows.length; rowIndex += 1) {
    const row = nonEmptyRows[rowIndex]
    const rawUrl = (row[urlIndex] ?? '').trim()
    const validUrl = normalizeHttpUrl(rawUrl)
    if (!validUrl) {
      skippedCount += 1
      continue
    }

    const rawTitle = titleIndex >= 0 ? collapseSingleLine(row[titleIndex] ?? '') : ''
    const rawFolder = folderIndex >= 0 ? (row[folderIndex] ?? '') : ''
    const rawTags = tagsIndex >= 0 ? (row[tagsIndex] ?? '') : ''
    const rawDate = dateIndex >= 0 ? (row[dateIndex] ?? '') : ''
    const dateAdded = parseTimestampValue(rawDate)

    let notes = ''
    for (const noteIndex of noteIndices) {
      const candidate = normalizeNotesText(row[noteIndex] ?? '')
      if (candidate) {
        notes = candidate
        break
      }
    }

    if (items.length >= MAX_EXTERNAL_IMPORT_ITEMS) {
      skippedCount += 1
      continue
    }
    items.push({
      title: rawTitle || validUrl,
      url: validUrl,
      folderPath: splitFolderPath(rawFolder),
      tags: splitNormalizedTags(rawTags),
      notes,
      ...(dateAdded !== undefined ? { dateAdded } : {})
    })
  }

  return {
    format: 'raindrop-csv',
    items,
    skippedCount
  }
}

export interface PastedBookmark {
  title: string
  url: string
}

/** Parse only the links the user can review. Never visit a pasted page for a title. */
export function parsePastedBookmarks(text: string) {
  const items = new Map<string, PastedBookmark>()
  let repeats = 0
  let skipped = 0
  let fence = ''

  function add(rawUrl: string, label = '') {
    const url = normalizeHttpUrl(rawUrl)
    const parsed = url ? new URL(url) : null
    if (!parsed || parsed.username || parsed.password) {
      skipped++
      return
    }
    const title = collapseSingleLine(unescapeMarkdownAngleEntities(label))
    const previous = items.get(parsed.href)
    if (previous) {
      repeats++
      if (!previous.title) previous.title = title
      return
    }
    items.set(parsed.href, { title, url: parsed.href })
  }

  for (const line of text.split(/\r\n?|\n/)) {
    const value = line.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, '')
    if (/^(?:```|~~~)/.test(value)) {
      if (!fence) fence = value[0]
      else if (value[0] === fence) fence = ''
      continue
    }
    if (fence || !value || /^#{1,6}\s|^>/.test(value)) continue
    let link = value.includes('](') ? extractMarkdownLink(value) : null
    if (link) {
      while (link) {
        add(link.url, link.title)
        link = extractMarkdownLink(link.remainder)
      }
      continue
    }
    const address = value.replace(/^<([^<>]+)>$/, '$1')
    add(isBareWebAddress(address) ? `https://${address}` : address)
  }
  for (const item of items.values()) {
    if (item.title) continue
    const url = new URL(item.url)
    const host = url.host.replace(/^www\./i, '')
    let page = url.pathname.split('/').filter(Boolean).at(-1) || ''
    try { page = decodeURIComponent(page) } catch { /* Keep malformed escapes as typed. */ }
    page = collapseSingleLine(page.replace(/[-_]+/g, ' '))
    item.title = page ? `${page} · ${host}` : host
  }
  return { items: [...items.values()], repeats, skipped }
}

export function parseMarkdownBookmarks(content: string): ExternalBookmarkImportResult {
  const cleanedContent = stripBom(content).replace(/\r\n?/g, '\n')
  const lines = cleanedContent.split('\n')
  const items: ExternalBookmarkImportItem[] = []
  let skippedCount = 0

  const headingStack: Array<{ level: number; title: string }> = []
  let activeFence: string | null = null
  let lastItem: ExternalBookmarkImportItem | null = null
  let pendingQuoteLines: string[] = []
  let inNoteQuoteBlock = false

  const flushPendingQuotes = () => {
    inNoteQuoteBlock = false
    if (!lastItem || pendingQuoteLines.length === 0) {
      pendingQuoteLines = []
      return
    }
    const joinedQuotes = normalizeNotesText(pendingQuoteLines.join('\n'))
    pendingQuoteLines = []
    if (joinedQuotes) {
      lastItem.notes = lastItem.notes ? `${lastItem.notes}\n${joinedQuotes}` : joinedQuotes
    }
  }

  for (const rawLine of lines) {
    const trimmedLine = rawLine.trim()
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmedLine)
    if (fenceMatch) {
      const marker = fenceMatch[1][0]
      if (!activeFence) {
        activeFence = marker
      } else if (activeFence === marker) {
        activeFence = null
      }
      flushPendingQuotes()
      lastItem = null
      continue
    }
    if (activeFence) {
      continue
    }

    if (!trimmedLine) {
      flushPendingQuotes()
      lastItem = null
      continue
    }

    const headingMatch = /^(#{1,6})\s+(.+?)(?:\s+#+\s*)?$/.exec(trimmedLine)
    if (headingMatch) {
      flushPendingQuotes()
      const level = headingMatch[1].length
      const headingTitle = collapseSingleLine(unescapeMarkdownHeadingText(headingMatch[2]))
      while (headingStack.length && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop()
      }
      if (headingTitle && !(level === 1 && headingTitle === CURATOR_MARKDOWN_EXPORT_HEADER)) {
        headingStack.push({ level, title: headingTitle })
      }
      lastItem = null
      continue
    }

    const blockquoteMatch = /^\s*>\s?(.*)$/.exec(rawLine)
    if (blockquoteMatch) {
      if (lastItem) {
        const rawQuoteBody = blockquoteMatch[1]
        if (!inNoteQuoteBlock) {
          if (/^\s*AI\s*摘要[:：]/i.test(rawQuoteBody)) {
            continue
          }
          inNoteQuoteBlock = true
          const strippedQuoteBody = rawQuoteBody.replace(/^(?:笔记|备注)[:：]\s*/, '')
          const normalizedQuoteLine = unescapeMarkdownNoteLine(
            strippedQuoteBody.replace(/[ \t]+/g, ' ').trim()
          )
          if (normalizedQuoteLine || pendingQuoteLines.length > 0) {
            pendingQuoteLines.push(normalizedQuoteLine)
          }
        } else {
          const normalizedQuoteLine = unescapeMarkdownNoteLine(
            rawQuoteBody.replace(/[ \t]+/g, ' ').trim()
          )
          pendingQuoteLines.push(normalizedQuoteLine)
        }
      }
      continue
    }

    const linkMatch = extractMarkdownLink(trimmedLine)
    if (!linkMatch) {
      flushPendingQuotes()
      lastItem = null
      continue
    }

    const validUrl = normalizeHttpUrl(linkMatch.url)
    if (!validUrl) {
      skippedCount += 1
      flushPendingQuotes()
      lastItem = null
      continue
    }

    flushPendingQuotes()
    const { tags, notes } = parseMarkdownLinkRemainder(linkMatch.remainder)
    const entry: ExternalBookmarkImportItem = {
      title: collapseSingleLine(unescapeMarkdownAngleEntities(linkMatch.title)) || validUrl,
      url: validUrl,
      folderPath: headingStack.map(heading => heading.title),
      tags,
      notes
    }
    if (items.length >= MAX_EXTERNAL_IMPORT_ITEMS) {
      skippedCount += 1
    } else {
      items.push(entry)
      lastItem = entry
    }
  }

  flushPendingQuotes()
  return {
    format: 'markdown',
    items,
    skippedCount
  }
}

function stripBom(content: string): string {
  return content.charCodeAt(0) === 0xFEFF ? content.slice(1) : content
}

function unescapeMarkdownAngleEntities(text: string): string {
  if (!text || (!text.includes('&lt;') && !text.includes('&gt;') && !text.includes('&amp;'))) {
    return text
  }
  return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

function unescapeMarkdownHeadingText(text: string): string {
  return unescapeMarkdownAngleEntities(text.replace(/(\s)\\(\\*#+)$/, '$1$2'))
}

function unescapeMarkdownNoteLine(line: string): string {
  return unescapeMarkdownAngleEntities(line.replace(/^\\(\\*\[)/, '$1'))
}

function normalizeHttpUrl(rawUrl: string): string | null {
  const trimmedUrl = String(rawUrl ?? '').trim()
  if (
    !trimmedUrl ||
    UNSAFE_URL_CONTROL_OR_SPACE_PATTERN.test(trimmedUrl) ||
    !SAFE_HTTP_PREFIX_PATTERN.test(trimmedUrl)
  ) {
    return null
  }
  try {
    const parsedUrl = new URL(trimmedUrl)
    if (
      (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') ||
      !parsedUrl.hostname
    ) {
      return null
    }
    return trimmedUrl
  } catch {
    return null
  }
}

function collapseSingleLine(value: string): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001F\u007F\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeNotesText(value: string): string {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function splitFolderPath(rawPath: string): string[] {
  const trimmedPath = String(rawPath ?? '').trim()
  if (!trimmedPath) {
    return []
  }
  return trimmedPath
    .split('/')
    .map(segment => collapseSingleLine(segment))
    .filter(Boolean)
    .slice(0, MAX_EXTERNAL_IMPORT_FOLDER_DEPTH)
}

function splitNormalizedTags(rawTags: string): string[] {
  const trimmedTags = String(rawTags ?? '').trim()
  if (!trimmedTags) {
    return []
  }
  return deduplicateTags(trimmedTags.split(/[,;，；]+/))
}

function deduplicateTags(rawList: readonly string[]): string[] {
  const seenKeys = new Set<string>()
  const uniqueTags: string[] = []
  for (const rawEntry of rawList) {
    const cleaned = collapseSingleLine(rawEntry)
      .replace(/^`+|`+$/g, '')
      .replace(/^#+/, '')
      .trim()
    if (!cleaned) {
      continue
    }
    const dedupeKey = cleaned.toLowerCase()
    if (seenKeys.has(dedupeKey)) {
      continue
    }
    seenKeys.add(dedupeKey)
    uniqueTags.push(cleaned)
  }
  return uniqueTags
}

function parseTimestampValue(rawValue?: string): number | undefined {
  const trimmed = String(rawValue ?? '').trim()
  if (!trimmed) {
    return undefined
  }
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const numeric = Number(trimmed)
    if (!Number.isFinite(numeric) || numeric <= 0) {
      return undefined
    }
    return numeric < 1e11 ? Math.floor(numeric * 1000) : Math.floor(numeric)
  }
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

function unescapeHtml(value: string): string {
  if (!value || !value.includes('&')) {
    return value
  }
  return value.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z]+));/g, (match, hexCode, decimalCode, named) => {
    if (hexCode) {
      const codePoint = Number.parseInt(hexCode, 16)
      return codePoint > 0 && codePoint <= 0x10FFFF ? String.fromCodePoint(codePoint) : match
    }
    if (decimalCode) {
      const codePoint = Number.parseInt(decimalCode, 10)
      return codePoint > 0 && codePoint <= 0x10FFFF ? String.fromCodePoint(codePoint) : match
    }
    if (named) {
      const key = named.toLowerCase()
      const resolved = Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, key)
        ? NAMED_HTML_ENTITIES[key]
        : undefined
      return resolved !== undefined ? resolved : match
    }
    return match
  })
}

function tokenizeHtml(source: string): HtmlToken[] {
  const tokens: HtmlToken[] = []
  const length = source.length
  let cursor = 0

  while (cursor < length) {
    const tagStart = source.indexOf('<', cursor)
    if (tagStart < 0) {
      tokens.push({
        kind: 'text',
        name: '',
        closing: false,
        rawAttributes: '',
        text: source.slice(cursor)
      })
      break
    }

    if (tagStart > cursor) {
      tokens.push({
        kind: 'text',
        name: '',
        closing: false,
        rawAttributes: '',
        text: source.slice(cursor, tagStart)
      })
    }

    if (source.startsWith('<!--', tagStart)) {
      const commentEnd = source.indexOf('-->', tagStart + 4)
      cursor = commentEnd < 0 ? length : commentEnd + 3
      continue
    }

    const nextChar = source[tagStart + 1]
    if (!nextChar || !/[a-zA-Z/!]/.test(nextChar)) {
      tokens.push({
        kind: 'text',
        name: '',
        closing: false,
        rawAttributes: '',
        text: '<'
      })
      cursor = tagStart + 1
      continue
    }

    let scanIndex = tagStart + 1
    let activeQuote = ''
    while (scanIndex < length) {
      const character = source[scanIndex]
      if (activeQuote) {
        if (character === activeQuote) {
          activeQuote = ''
        }
      } else if (character === '"' || character === "'") {
        activeQuote = character
      } else if (character === '>') {
        break
      }
      scanIndex += 1
    }

    if (scanIndex >= length) {
      tokens.push({
        kind: 'text',
        name: '',
        closing: false,
        rawAttributes: '',
        text: source.slice(tagStart)
      })
      break
    }

    const insideTag = source.slice(tagStart + 1, scanIndex).trim()
    cursor = scanIndex + 1

    if (!insideTag || insideTag.startsWith('!')) {
      continue
    }

    const closing = insideTag.startsWith('/')
    const body = closing ? insideTag.slice(1).trim() : insideTag
    const nameMatch = /^([a-zA-Z][a-zA-Z0-9:-]*)/.exec(body)
    if (!nameMatch) {
      continue
    }

    const name = nameMatch[1].toLowerCase()
    const rawAttributes = body.slice(nameMatch[1].length).replace(/\/$/, '').trim()
    tokens.push({
      kind: 'tag',
      name,
      closing,
      rawAttributes,
      text: ''
    })
  }

  return tokens
}

function parseHtmlAttributes(rawAttributes: string): Record<string, string> {
  const attributes: Record<string, string> = Object.create(null)
  const length = rawAttributes.length
  let cursor = 0

  while (cursor < length) {
    while (cursor < length && /\s/.test(rawAttributes[cursor])) {
      cursor += 1
    }
    if (cursor >= length) {
      break
    }

    const nameStart = cursor
    while (cursor < length && !/[\s=/>]/.test(rawAttributes[cursor])) {
      cursor += 1
    }
    const attributeName = rawAttributes.slice(nameStart, cursor).toLowerCase()
    if (!attributeName) {
      cursor += 1
      continue
    }

    while (cursor < length && /\s/.test(rawAttributes[cursor])) {
      cursor += 1
    }

    if (rawAttributes[cursor] !== '=') {
      attributes[attributeName] = ''
      continue
    }
    cursor += 1

    while (cursor < length && /\s/.test(rawAttributes[cursor])) {
      cursor += 1
    }

    let attributeValue = ''
    const quoteChar = rawAttributes[cursor]
    if (quoteChar === '"' || quoteChar === "'") {
      cursor += 1
      const valueStart = cursor
      while (cursor < length && rawAttributes[cursor] !== quoteChar) {
        cursor += 1
      }
      attributeValue = rawAttributes.slice(valueStart, cursor)
      if (cursor < length && rawAttributes[cursor] === quoteChar) {
        cursor += 1
      }
    } else {
      const valueStart = cursor
      while (cursor < length && !/\s/.test(rawAttributes[cursor])) {
        cursor += 1
      }
      attributeValue = rawAttributes.slice(valueStart, cursor)
    }

    attributes[attributeName] = attributeValue
  }

  return attributes
}

function looksLikeBookmarkCsvHeader(content: string): boolean {
  const firstLineBreak = content.search(/\r?\n/)
  const firstLine = (firstLineBreak < 0 ? content : content.slice(0, firstLineBreak)).trim()
  if (!firstLine || !firstLine.includes(',')) {
    return false
  }
  const parsedFirst = parseCsvRows(firstLine)
  if (!parsedFirst.length || parsedFirst[0].length < 2) {
    return false
  }
  const normalizedHeaders = parsedFirst[0].map(normalizeCsvHeaderName)
  return findFirstHeaderIndex(normalizedHeaders, CSV_URL_HEADERS) >= 0
}

function normalizeCsvHeaderName(header: string): string {
  return String(header ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '')
}

function findFirstHeaderIndex(headers: readonly string[], allowedNames: ReadonlySet<string>): number {
  for (let index = 0; index < headers.length; index += 1) {
    if (allowedNames.has(headers[index])) {
      return index
    }
  }
  return -1
}

function collectOrderedNoteHeaderIndices(headers: readonly string[]): number[] {
  const ordered: number[] = []
  for (const headerSet of [CSV_PRIMARY_NOTE_HEADERS, CSV_SECONDARY_NOTE_HEADERS, CSV_TERTIARY_NOTE_HEADERS]) {
    for (let index = 0; index < headers.length; index += 1) {
      if (headerSet.has(headers[index]) && !ordered.includes(index)) {
        ordered.push(index)
      }
    }
  }
  return ordered
}

function parseCsvRows(input: string): string[][] {
  const rows: string[][] = []
  let currentRow: string[] = []
  let currentField = ''
  let insideQuotes = false
  const length = input.length

  for (let cursor = 0; cursor < length; cursor += 1) {
    const character = input[cursor]
    if (insideQuotes) {
      if (character === '"') {
        if (input[cursor + 1] === '"') {
          currentField += '"'
          cursor += 1
        } else {
          insideQuotes = false
        }
      } else {
        currentField += character
      }
      continue
    }

    if (character === '"' && currentField.length === 0) {
      insideQuotes = true
      continue
    }

    if (character === ',') {
      currentRow.push(currentField)
      currentField = ''
      continue
    }

    if (character === '\r' || character === '\n') {
      if (character === '\r' && input[cursor + 1] === '\n') {
        cursor += 1
      }
      currentRow.push(currentField)
      rows.push(currentRow)
      currentRow = []
      currentField = ''
      continue
    }

    currentField += character
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField)
    rows.push(currentRow)
  }

  return rows
}

function extractMarkdownLink(line: string): MarkdownLinkMatch | null {
  const strippedListPrefix = line
    .replace(/^(?:[-*+]|\d+[.)])\s+/, '')
    .replace(/^\[[ xX]\]\s+/, '')

  const length = strippedListPrefix.length
  for (let cursor = 0; cursor < length; cursor += 1) {
    if (strippedListPrefix[cursor] !== '[') {
      continue
    }
    if (cursor > 0 && strippedListPrefix[cursor - 1] === '!') {
      continue
    }

    let titleEnd = cursor + 1
    let titleChars = ''
    let closedTitle = false
    while (titleEnd < length) {
      const character = strippedListPrefix[titleEnd]
      if (character === '\\' && titleEnd + 1 < length) {
        titleChars += strippedListPrefix[titleEnd + 1]
        titleEnd += 2
        continue
      }
      if (character === ']') {
        closedTitle = true
        break
      }
      titleChars += character
      titleEnd += 1
    }

    if (!closedTitle) {
      break
    }
    if (strippedListPrefix[titleEnd + 1] !== '(') {
      continue
    }

    let urlIndex = titleEnd + 2
    while (urlIndex < length && /\s/.test(strippedListPrefix[urlIndex])) {
      urlIndex += 1
    }

    let urlChars = ''
    let parenDepth = 0
    let closedUrl = false

    if (strippedListPrefix[urlIndex] === '<') {
      urlIndex += 1
      while (urlIndex < length && strippedListPrefix[urlIndex] !== '>') {
        urlChars += strippedListPrefix[urlIndex]
        urlIndex += 1
      }
      if (strippedListPrefix[urlIndex] === '>') {
        urlIndex += 1
        while (urlIndex < length && /\s/.test(strippedListPrefix[urlIndex])) {
          urlIndex += 1
        }
        if (
          urlIndex < length &&
          (strippedListPrefix[urlIndex] === '"' || strippedListPrefix[urlIndex] === "'")
        ) {
          const quoteChar = strippedListPrefix[urlIndex]
          urlIndex += 1
          while (urlIndex < length && strippedListPrefix[urlIndex] !== quoteChar) {
            if (strippedListPrefix[urlIndex] === '\\' && urlIndex + 1 < length) {
              urlIndex += 2
              continue
            }
            urlIndex += 1
          }
          if (strippedListPrefix[urlIndex] === quoteChar) {
            urlIndex += 1
          }
          while (urlIndex < length && /\s/.test(strippedListPrefix[urlIndex])) {
            urlIndex += 1
          }
        }
        if (strippedListPrefix[urlIndex] === ')') {
          closedUrl = true
        }
      }
    } else {
      while (urlIndex < length) {
        const character = strippedListPrefix[urlIndex]
        if (character === '\\' && urlIndex + 1 < length) {
          urlChars += strippedListPrefix[urlIndex + 1]
          urlIndex += 2
          continue
        }
        if (character === '(') {
          parenDepth += 1
          urlChars += character
          urlIndex += 1
          continue
        }
        if (character === ')') {
          if (parenDepth === 0) {
            closedUrl = true
            break
          }
          parenDepth -= 1
          urlChars += character
          urlIndex += 1
          continue
        }
        if (/\s/.test(character) && urlChars.length > 0) {
          const closeSearch = strippedListPrefix.indexOf(')', urlIndex)
          if (closeSearch >= 0) {
            urlIndex = closeSearch
            closedUrl = true
            break
          }
          return null
        }
        urlChars += character
        urlIndex += 1
      }
    }

    if (!closedUrl) {
      continue
    }

    const decodedUrl = urlChars.trim()
    if (!decodedUrl) {
      continue
    }

    return {
      title: titleChars.trim(),
      url: decodedUrl,
      remainder: strippedListPrefix.slice(urlIndex + 1).trim()
    }
  }

  return null
}

function parseMarkdownLinkRemainder(remainder: string): { tags: string[]; notes: string } {
  const trimmedRemainder = String(remainder ?? '').trim()
  if (!trimmedRemainder) {
    return { tags: [], notes: '' }
  }

  const extractedTags: string[] = []
  let cursor = 0
  const length = trimmedRemainder.length

  while (cursor < length) {
    while (cursor < length && /[\s,;]/.test(trimmedRemainder[cursor])) {
      cursor += 1
    }
    if (cursor >= length) {
      break
    }

    if (trimmedRemainder[cursor] === '`' && trimmedRemainder[cursor + 1] === '#') {
      const closingTickIndex = trimmedRemainder.indexOf('`', cursor + 2)
      if (closingTickIndex > cursor + 2) {
        const rawTag = trimmedRemainder.slice(cursor + 2, closingTickIndex)
        if (rawTag.trim()) {
          extractedTags.push(rawTag)
        }
        cursor = closingTickIndex + 1
        continue
      }
    }

    if (trimmedRemainder[cursor] === '#') {
      let tokenEnd = cursor + 1
      while (tokenEnd < length && !/[\s#,;`—–]/.test(trimmedRemainder[tokenEnd])) {
        tokenEnd += 1
      }
      if (tokenEnd > cursor + 1) {
        extractedTags.push(trimmedRemainder.slice(cursor + 1, tokenEnd))
        cursor = tokenEnd
        continue
      }
    }

    break
  }

  const trailingText = trimmedRemainder.slice(cursor).trim()
  let notes = ''
  if (trailingText) {
    const separatorMatch = /^(?:—|–|-)\s+(.+)$/.exec(trailingText)
    if (separatorMatch) {
      notes = normalizeNotesText(separatorMatch[1])
    } else {
      const fallbackMatch = /^(.*?)(?:^|\s)(?:—|–|-)\s+(.+)$/.exec(trailingText)
      const fallbackTagSource = fallbackMatch ? fallbackMatch[1].trim() : trailingText
      if (fallbackMatch) {
        notes = normalizeNotesText(fallbackMatch[2])
      }
      const tagPattern = /`#([^`]+)`|(?:^|\s)#([^\s#,;`—–]+)/g
      let tagMatch = tagPattern.exec(fallbackTagSource)
      while (tagMatch) {
        const rawTag = tagMatch[1] || tagMatch[2] || ''
        if (rawTag) {
          extractedTags.push(rawTag)
        }
        tagMatch = tagPattern.exec(fallbackTagSource)
      }
    }
  }

  return {
    tags: deduplicateTags(extractedTags),
    notes
  }
}
