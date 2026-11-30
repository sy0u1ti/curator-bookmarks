import { cleanTrackingUrl } from './url-cleaner.js'

export const MAX_BULK_EXTRACTED_LINKS = 500
export const MAX_BULK_EXTRACT_INPUT_CHARS = 200_000

export type BulkLinkSourceFormat = 'markdown' | 'html' | 'delimited' | 'bare'

export interface BookmarkTreeUrlNode {
  url?: string
  children?: readonly BookmarkTreeUrlNode[]
}

export interface ExtractedBulkLink {
  id: string
  url: string
  originalUrl: string
  normalizedUrl: string
  title: string
  hasExplicitTitle: boolean
  sourceFormat: BulkLinkSourceFormat
  trackingCleaned: boolean
  removedParamsCount: number
  removedParams: string[]
  existsInBookmarks: boolean
}

export interface ExtractBulkLinksOptions {
  cleanTrackingParams?: boolean
  existingUrls?: ReadonlySet<string>
  maxLinks?: number
  maxInputChars?: number
}

export interface ExtractBulkLinksResult {
  items: ExtractedBulkLink[]
  totalFoundCount: number
  newCount: number
  existingInLibraryCount: number
  duplicateInInputCount: number
  trackingCleanedCount: number
  rejectedUnsafeCount: number
  truncatedCount: number
  inputTruncated?: boolean
}

interface RawLinkCandidate {
  position: number
  rawUrl: string
  rawTitle: string
  sourceFormat: BulkLinkSourceFormat
}

interface BareUrlSpan {
  rawUrl: string
  start: number
  end: number
}

interface TextRange {
  start: number
  end: number
}

interface ClosingAnchorMatch {
  contentEnd: number
  tagEnd: number
}

const UNSAFE_SCHEME_PATTERN = /^(?:javascript|data|file|chrome|vbscript|about|blob|filesystem):/i
const STANDALONE_UNSAFE_URI_PATTERN =
  /(?:^|[^A-Za-z0-9_.-])(?:(?:javascript|vbscript):[^\s<>"'`]+|data:[a-z0-9.+-]+\/[a-z0-9.+-]+[^\s<>"'`]*|data:[^\s<>"'`]*,|file:\/\/[^\s<>"'`]*|chrome:\/\/[^\s<>"'`]*)/gi
const BARE_HTTP_START_PATTERN = /https?:\/\//gi
const HAS_CLOSING_ANCHOR_PATTERN = /<\/a/i
const HTML_HREF_ATTR_PATTERN = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i
const HTML_TAG_STRIP_PATTERN = /<[^>]*>/g
const DOMAIN_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
const IPV4_PATTERN = /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/
const BRACKETED_IPV6_PATTERN = /^\[[0-9a-f:.]+\]$/i
const URL_STOP_CHAR_PATTERN = /[\s<>"'`\\|，。；！？：、（）【】《》「」『』“”‘’]/
const ALWAYS_TRIM_TRAILING_CHARS = new Set([
  '.',
  ',',
  ';',
  ':',
  '!',
  '?',
  '>',
  '》',
  '）',
  '】',
  '。',
  '，',
  '；',
  '！',
  '？',
  '、',
  '」',
  '』',
  '”',
  '’',
  "'",
  '"'
])
const TRAILING_PUNCTUATION_ONLY_PATTERN = /^[.,;:!?)\]} >》）】。，；！？、」』”’'"]*$/
const LIST_MARKER_ONLY_PATTERN =
  /^(?:>\s*)*(?:(?:[-*+•·‣▪▫]|\d+[.)、])(?:\s+|$))?(?:\[[ xX]\](?:\s+|$))?$/
const FALLBACK_PATH_MAX_LENGTH = 48
const MAX_HTML_ANCHOR_SPAN_CHARS = 4096
const MAX_HTML_CLOSE_TAG_EXTRA_SPACES = 16
const MAX_MARKDOWN_TITLE_SCAN_CHARS = 500
const MAX_MARKDOWN_URL_SCAN_CHARS = 4096
const TRUNCATION_BOUNDARY_LOOKBACK = 2048

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' '
}

export function normalizeBulkImportUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') {
    return null
  }
  const trimmedUrl = rawUrl.trim()
  if (!trimmedUrl || /[\u0000-\u001F\u007F]/.test(trimmedUrl)) {
    return null
  }
  let parsedUrl: URL
  try {
    parsedUrl = new URL(trimmedUrl)
  } catch {
    return null
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return null
  }
  if (parsedUrl.username || parsedUrl.password) {
    return null
  }
  if (!isValidBulkImportHostname(parsedUrl.hostname)) {
    return null
  }
  return parsedUrl.href
}

function isValidBulkImportHostname(hostname: string): boolean {
  if (!hostname || hostname.length > 253) {
    return false
  }
  if (hostname === 'localhost') {
    return true
  }
  if (BRACKETED_IPV6_PATTERN.test(hostname)) {
    return hostname.includes(':')
  }
  if (hostname.startsWith('.') || hostname.endsWith('.') || hostname.includes('..')) {
    return false
  }
  if (IPV4_PATTERN.test(hostname)) {
    return hostname.split('.').every((octet) => Number(octet) <= 255)
  }
  if (!hostname.includes('.')) {
    return false
  }
  return hostname.split('.').every((label) => DOMAIN_LABEL_PATTERN.test(label))
}

export function collectNormalizedExistingUrls(
  tree: readonly BookmarkTreeUrlNode[] | BookmarkTreeUrlNode | null | undefined
): Set<string> {
  const existingUrls = new Set<string>()
  if (!tree) {
    return existingUrls
  }
  const stack: BookmarkTreeUrlNode[] = Array.isArray(tree) ? [...tree] : [tree]
  while (stack.length > 0) {
    const currentNode = stack.pop()
    if (!currentNode) {
      continue
    }
    if (typeof currentNode.url === 'string' && currentNode.url.trim()) {
      const normalized = normalizeBulkImportUrl(currentNode.url)
      if (normalized) {
        existingUrls.add(normalized)
      }
    }
    if (Array.isArray(currentNode.children) && currentNode.children.length > 0) {
      for (const childNode of currentNode.children) {
        stack.push(childNode)
      }
    }
  }
  return existingUrls
}

export function cleanExistingBulkImportUrls(normalizedUrls: ReadonlySet<string>): Set<string> {
  const cleanedUrls = new Set<string>()
  for (const url of normalizedUrls) {
    cleanedUrls.add(cleanTrackingUrl(url).cleanedUrl)
  }
  return cleanedUrls
}

export function extractBulkLinksFromText(
  rawText: string,
  options: ExtractBulkLinksOptions = {}
): ExtractBulkLinksResult {
  const cleanTrackingParams = options.cleanTrackingParams ?? true
  const existingUrls = options.existingUrls
  const resolvedMaxLinks =
    typeof options.maxLinks === 'number' && Number.isFinite(options.maxLinks) && options.maxLinks > 0
      ? Math.floor(options.maxLinks)
      : MAX_BULK_EXTRACTED_LINKS
  const resolvedMaxInputChars =
    typeof options.maxInputChars === 'number' &&
    Number.isFinite(options.maxInputChars) &&
    options.maxInputChars > 0
      ? Math.floor(options.maxInputChars)
      : MAX_BULK_EXTRACT_INPUT_CHARS

  if (typeof rawText !== 'string') {
    return {
      items: [],
      totalFoundCount: 0,
      newCount: 0,
      existingInLibraryCount: 0,
      duplicateInInputCount: 0,
      trackingCleanedCount: 0,
      rejectedUnsafeCount: 0,
      truncatedCount: 0
    }
  }

  const truncatedInput = truncateOversizedInput(rawText, resolvedMaxInputChars)
  const inputTruncated = truncatedInput.truncated
  if (!truncatedInput.text.trim()) {
    return {
      items: [],
      totalFoundCount: 0,
      newCount: 0,
      existingInLibraryCount: 0,
      duplicateInInputCount: 0,
      trackingCleanedCount: 0,
      rejectedUnsafeCount: 0,
      truncatedCount: 0,
      ...(inputTruncated ? { inputTruncated: true } : {})
    }
  }

  const normalizedInput = truncatedInput.text.replace(/\r\n?/g, '\n')
  const rawCandidates: RawLinkCandidate[] = []
  const htmlMaskedRanges: TextRange[] = []
  let rejectedUnsafeCount = 0

  extractHtmlAnchors(normalizedInput, htmlMaskedRanges, rawCandidates)
  const afterHtmlText = maskTextRanges(normalizedInput, htmlMaskedRanges)
  const markdownMaskedRanges: TextRange[] = []
  extractMarkdownLinks(afterHtmlText, markdownMaskedRanges, rawCandidates)
  const afterStructuredText = maskTextRanges(afterHtmlText, markdownMaskedRanges)
  rejectedUnsafeCount += extractLineLinksAndCountUnsafe(afterStructuredText, rawCandidates)

  rawCandidates.sort((leftCandidate, rightCandidate) => leftCandidate.position - rightCandidate.position)

  const items: ExtractedBulkLink[] = []
  const itemsByNormalizedUrl = new Map<string, ExtractedBulkLink>()
  const overflowNormalizedUrls = new Set<string>()
  let duplicateInInputCount = 0
  let truncatedCount = 0

  for (const candidate of rawCandidates) {
    const trimmedCandidateUrl = candidate.rawUrl.trim()
    if (!trimmedCandidateUrl) {
      continue
    }

    const validatedOriginalUrl = normalizeBulkImportUrl(trimmedCandidateUrl)
    if (!validatedOriginalUrl) {
      if (isUnsafeSchemeUrl(trimmedCandidateUrl)) {
        rejectedUnsafeCount += 1
      }
      continue
    }

    const cleanedResult = cleanTrackingParams
      ? cleanTrackingUrl(trimmedCandidateUrl)
      : {
          originalUrl: trimmedCandidateUrl,
          cleanedUrl: trimmedCandidateUrl,
          changed: false,
          removedParams: [] as string[]
        }

    const finalUrl = cleanedResult.cleanedUrl
    const normalizedUrl = normalizeBulkImportUrl(finalUrl)
    if (!normalizedUrl) {
      continue
    }

    const candidateTitleInfo = resolveExplicitTitle(candidate.rawTitle, trimmedCandidateUrl, finalUrl)
    const existingItem = itemsByNormalizedUrl.get(normalizedUrl)
    if (existingItem) {
      duplicateInInputCount += 1
      if (!existingItem.hasExplicitTitle && candidateTitleInfo.hasExplicitTitle) {
        existingItem.title = candidateTitleInfo.title
        existingItem.hasExplicitTitle = true
      }
      continue
    }

    if (overflowNormalizedUrls.has(normalizedUrl)) {
      duplicateInInputCount += 1
      continue
    }

    if (items.length >= resolvedMaxLinks) {
      overflowNormalizedUrls.add(normalizedUrl)
      truncatedCount += 1
      continue
    }

    const fallbackTitle = buildFallbackTitle(finalUrl)
    const finalTitle = candidateTitleInfo.hasExplicitTitle ? candidateTitleInfo.title : fallbackTitle
    const existsInBookmarks = Boolean(existingUrls?.has(normalizedUrl))

    const extractedItem: ExtractedBulkLink = {
      id: `bulk-link-${items.length + 1}`,
      url: finalUrl,
      originalUrl: trimmedCandidateUrl,
      normalizedUrl,
      title: finalTitle,
      hasExplicitTitle: candidateTitleInfo.hasExplicitTitle,
      sourceFormat: candidate.sourceFormat,
      trackingCleaned: cleanedResult.changed,
      removedParamsCount: cleanedResult.removedParams.length,
      removedParams: cleanedResult.removedParams,
      existsInBookmarks
    }

    items.push(extractedItem)
    itemsByNormalizedUrl.set(normalizedUrl, extractedItem)
  }

  let existingInLibraryCount = 0
  let trackingCleanedCount = 0
  for (const item of items) {
    if (item.existsInBookmarks) {
      existingInLibraryCount += 1
    }
    if (item.trackingCleaned) {
      trackingCleanedCount += 1
    }
  }

  return {
    items,
    totalFoundCount: items.length,
    newCount: items.length - existingInLibraryCount,
    existingInLibraryCount,
    duplicateInInputCount,
    trackingCleanedCount,
    rejectedUnsafeCount,
    truncatedCount,
    ...(inputTruncated ? { inputTruncated: true } : {})
  }
}

function truncateOversizedInput(
  rawText: string,
  maxChars: number
): { text: string; truncated: boolean } {
  if (rawText.length <= maxChars) {
    return { text: rawText, truncated: false }
  }
  let cutIndex = maxChars
  const boundaryChar = rawText[cutIndex]
  if (
    boundaryChar !== '\n' &&
    boundaryChar !== '\r' &&
    boundaryChar !== ' ' &&
    boundaryChar !== '\t'
  ) {
    const lookbackStart = Math.max(1, cutIndex - Math.min(TRUNCATION_BOUNDARY_LOOKBACK, maxChars - 1))
    let newlineCut = -1
    let spaceCut = -1
    for (let scanIndex = cutIndex - 1; scanIndex >= lookbackStart; scanIndex -= 1) {
      const scanChar = rawText[scanIndex]
      if (scanChar === '\n' || scanChar === '\r') {
        newlineCut = scanIndex
        break
      }
      if (spaceCut < 0 && (scanChar === ' ' || scanChar === '\t')) {
        spaceCut = scanIndex
      }
    }
    if (newlineCut > 0) {
      cutIndex = newlineCut
    } else if (spaceCut > 0) {
      cutIndex = spaceCut
    }
  }
  if (cutIndex > 0 && cutIndex < rawText.length) {
    const previousCode = rawText.charCodeAt(cutIndex - 1)
    const nextCode = rawText.charCodeAt(cutIndex)
    if (
      previousCode >= 0xd800 &&
      previousCode <= 0xdbff &&
      nextCode >= 0xdc00 &&
      nextCode <= 0xdfff
    ) {
      cutIndex -= 1
    }
  }
  return { text: rawText.slice(0, cutIndex), truncated: true }
}

function buildMaskedPlaceholder(segment: string): string {
  if (!segment.includes('\n')) {
    return ' '.repeat(segment.length)
  }
  const lines = segment.split('\n')
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    lines[lineIndex] = ' '.repeat(lines[lineIndex].length)
  }
  return lines.join('\n')
}

function maskTextRanges(sourceText: string, ranges: readonly TextRange[]): string {
  if (ranges.length === 0) {
    return sourceText
  }
  const parts: string[] = []
  let lastIndex = 0
  for (const range of ranges) {
    if (range.start > lastIndex) {
      parts.push(sourceText.slice(lastIndex, range.start))
    }
    const clampedStart = Math.max(range.start, lastIndex)
    if (range.end > clampedStart) {
      parts.push(buildMaskedPlaceholder(sourceText.slice(clampedStart, range.end)))
      lastIndex = range.end
    }
  }
  if (lastIndex < sourceText.length) {
    parts.push(sourceText.slice(lastIndex))
  }
  return parts.join('')
}

function isAsciiWordChar(charCode: number): boolean {
  return (
    (charCode >= 48 && charCode <= 57) ||
    (charCode >= 65 && charCode <= 90) ||
    (charCode >= 97 && charCode <= 122) ||
    charCode === 95
  )
}

function isAnchorOpenTagStart(sourceText: string, openIndex: number): boolean {
  if (openIndex + 2 >= sourceText.length) {
    return false
  }
  const tagChar = sourceText[openIndex + 1]
  if (tagChar !== 'a' && tagChar !== 'A') {
    return false
  }
  return !isAsciiWordChar(sourceText.charCodeAt(openIndex + 2))
}

function findNextAnchorOpenTag(
  sourceText: string,
  startIndex: number,
  endLimit: number
): number {
  let searchCursor = startIndex
  while (searchCursor < endLimit) {
    const tagIndex = sourceText.indexOf('<', searchCursor)
    if (tagIndex < 0 || tagIndex >= endLimit) {
      return -1
    }
    if (isAnchorOpenTagStart(sourceText, tagIndex)) {
      return tagIndex
    }
    searchCursor = tagIndex + 1
  }
  return -1
}

function findNextClosingAnchor(sourceText: string, startIndex: number): ClosingAnchorMatch | null {
  const textLength = sourceText.length
  let searchCursor = startIndex
  while (searchCursor < textLength) {
    const closeStart = sourceText.indexOf('</', searchCursor)
    if (closeStart < 0 || closeStart + 3 >= textLength) {
      return null
    }
    const tagChar = sourceText[closeStart + 2]
    if (tagChar === 'a' || tagChar === 'A') {
      let closeEndCursor = closeStart + 3
      const spaceLimit = Math.min(textLength, closeEndCursor + MAX_HTML_CLOSE_TAG_EXTRA_SPACES)
      while (
        closeEndCursor < spaceLimit &&
        (sourceText[closeEndCursor] === ' ' ||
          sourceText[closeEndCursor] === '\t' ||
          sourceText[closeEndCursor] === '\n')
      ) {
        closeEndCursor += 1
      }
      if (closeEndCursor < textLength && sourceText[closeEndCursor] === '>') {
        return {
          contentEnd: closeStart,
          tagEnd: closeEndCursor + 1
        }
      }
    }
    searchCursor = closeStart + 2
  }
  return null
}

function extractHtmlAnchors(
  sourceText: string,
  maskedRanges: TextRange[],
  rawCandidates: RawLinkCandidate[]
): void {
  if (!HAS_CLOSING_ANCHOR_PATTERN.test(sourceText)) {
    return
  }
  const textLength = sourceText.length
  let cursor = 0
  let nextClose = findNextClosingAnchor(sourceText, 0)

  while (cursor < textLength && nextClose !== null) {
    const openStart = sourceText.indexOf('<', cursor)
    if (openStart < 0) {
      break
    }
    if (!isAnchorOpenTagStart(sourceText, openStart)) {
      cursor = openStart + 1
      continue
    }
    if (nextClose.contentEnd <= openStart + 2) {
      nextClose = findNextClosingAnchor(sourceText, openStart + 2)
      if (nextClose === null) {
        break
      }
    }
    if (nextClose.tagEnd - openStart > MAX_HTML_ANCHOR_SPAN_CHARS) {
      cursor = Math.max(openStart + 2, nextClose.contentEnd - MAX_HTML_ANCHOR_SPAN_CHARS)
      continue
    }
    const openTagEnd = sourceText.indexOf('>', openStart + 2)
    if (openTagEnd < 0 || openTagEnd >= nextClose.contentEnd) {
      cursor = openStart + 2
      continue
    }
    const nestedOpenStart = findNextAnchorOpenTag(sourceText, openTagEnd + 1, nextClose.contentEnd)
    if (nestedOpenStart >= 0) {
      cursor = nestedOpenStart
      continue
    }
    const rawAttributes = sourceText.slice(openStart + 2, openTagEnd)
    const hrefMatch = HTML_HREF_ATTR_PATTERN.exec(rawAttributes)
    if (hrefMatch) {
      const rawInnerHtml = sourceText.slice(openTagEnd + 1, nextClose.contentEnd)
      const encodedHref = hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? ''
      const decodedHref = decodeHtmlEntities(encodedHref).trim()
      const strippedInnerText = rawInnerHtml.replace(HTML_TAG_STRIP_PATTERN, ' ')
      const decodedTitle = collapseSingleLine(decodeHtmlEntities(strippedInnerText))
      if (decodedHref) {
        rawCandidates.push({
          position: openStart,
          rawUrl: decodedHref,
          rawTitle: decodedTitle,
          sourceFormat: 'html'
        })
      }
      maskedRanges.push({ start: openStart, end: nextClose.tagEnd })
      cursor = nextClose.tagEnd
      nextClose = findNextClosingAnchor(sourceText, cursor)
      continue
    }
    cursor = openTagEnd + 1
  }
}

function unescapeBackslashSequences(rawSlice: string): string {
  let unescaped = ''
  let scanIndex = 0
  while (scanIndex < rawSlice.length) {
    if (rawSlice[scanIndex] === '\\' && scanIndex + 1 < rawSlice.length) {
      unescaped += rawSlice[scanIndex + 1]
      scanIndex += 2
      continue
    }
    unescaped += rawSlice[scanIndex]
    scanIndex += 1
  }
  return unescaped
}

function extractMarkdownLinks(
  sourceText: string,
  maskedRanges: TextRange[],
  rawCandidates: RawLinkCandidate[]
): void {
  const textLength = sourceText.length
  let nextCloseOpen = sourceText.indexOf('](')
  if (nextCloseOpen < 0) {
    return
  }
  let cursor = 0

  while (cursor < textLength) {
    if (nextCloseOpen < cursor) {
      nextCloseOpen = sourceText.indexOf('](', cursor)
      if (nextCloseOpen < 0) {
        break
      }
    }
    if (nextCloseOpen - cursor > MAX_MARKDOWN_TITLE_SCAN_CHARS) {
      cursor = nextCloseOpen - MAX_MARKDOWN_TITLE_SCAN_CHARS
    }

    const openBracketIndex = sourceText.indexOf('[', cursor)
    if (openBracketIndex < 0) {
      break
    }
    if (openBracketIndex >= nextCloseOpen) {
      cursor = openBracketIndex
      nextCloseOpen = sourceText.indexOf('](', openBracketIndex + 1)
      if (nextCloseOpen < 0) {
        break
      }
      continue
    }
    cursor = openBracketIndex

    if (cursor > 0 && (sourceText[cursor - 1] === '!' || sourceText[cursor - 1] === '\\')) {
      cursor += 1
      continue
    }

    const titleStart = cursor + 1
    const titleLimit = Math.min(textLength, titleStart + MAX_MARKDOWN_TITLE_SCAN_CHARS)
    let titleCursor = titleStart
    let bracketDepth = 1
    let hasTitleEscape = false
    let closedTitle = false

    while (titleCursor < titleLimit) {
      const currentChar = sourceText[titleCursor]
      if (currentChar === '\n') {
        break
      }
      if (currentChar === '\\' && titleCursor + 1 < titleLimit) {
        hasTitleEscape = true
        titleCursor += 2
        continue
      }
      if (currentChar === '[') {
        bracketDepth += 1
        titleCursor += 1
        continue
      }
      if (currentChar === ']') {
        bracketDepth -= 1
        if (bracketDepth === 0) {
          closedTitle = true
          break
        }
        titleCursor += 1
        continue
      }
      titleCursor += 1
    }

    if (!closedTitle || sourceText[titleCursor + 1] !== '(') {
      cursor += 1
      continue
    }

    let urlCursor = titleCursor + 2
    const urlLimit = Math.min(textLength, urlCursor + MAX_MARKDOWN_URL_SCAN_CHARS)
    while (urlCursor < urlLimit && (sourceText[urlCursor] === ' ' || sourceText[urlCursor] === '\t')) {
      urlCursor += 1
    }

    let urlStart = urlCursor
    let urlEnd = urlCursor
    let hasUrlEscape = false
    let parenDepth = 0
    let closedUrl = false

    if (sourceText[urlCursor] === '<') {
      urlCursor += 1
      urlStart = urlCursor
      while (urlCursor < urlLimit && sourceText[urlCursor] !== '>' && sourceText[urlCursor] !== '\n') {
        urlCursor += 1
      }
      urlEnd = urlCursor
      if (urlCursor < urlLimit && sourceText[urlCursor] === '>') {
        urlCursor += 1
        while (urlCursor < urlLimit && sourceText[urlCursor] !== ')' && sourceText[urlCursor] !== '\n') {
          urlCursor += 1
        }
        if (urlCursor < urlLimit && sourceText[urlCursor] === ')') {
          closedUrl = true
        }
      }
    } else {
      while (urlCursor < urlLimit) {
        const currentChar = sourceText[urlCursor]
        if (currentChar === '\n') {
          break
        }
        if (currentChar === '\\' && urlCursor + 1 < urlLimit) {
          hasUrlEscape = true
          urlCursor += 2
          continue
        }
        if (currentChar === '(') {
          parenDepth += 1
          urlCursor += 1
          continue
        }
        if (currentChar === ')') {
          if (parenDepth === 0) {
            urlEnd = urlCursor
            closedUrl = true
            break
          }
          parenDepth -= 1
          urlCursor += 1
          continue
        }
        if ((currentChar === ' ' || currentChar === '\t') && urlCursor > urlStart) {
          urlEnd = urlCursor
          const closingParenIndex = findOptionalMarkdownTitleClose(sourceText, urlCursor, urlLimit)
          if (closingParenIndex >= 0) {
            urlCursor = closingParenIndex
            closedUrl = true
          }
          break
        }
        urlCursor += 1
      }
    }

    if (!closedUrl) {
      cursor += 1
      continue
    }

    const rawUrlSlice = sourceText.slice(urlStart, urlEnd)
    const rawTitleSlice = sourceText.slice(titleStart, titleCursor)
    const rawUrl = (hasUrlEscape ? unescapeBackslashSequences(rawUrlSlice) : rawUrlSlice).trim()
    const rawTitle = collapseSingleLine(
      hasTitleEscape ? unescapeBackslashSequences(rawTitleSlice) : rawTitleSlice
    )
    if (rawUrl) {
      rawCandidates.push({
        position: cursor,
        rawUrl,
        rawTitle,
        sourceFormat: 'markdown'
      })
      maskedRanges.push({ start: cursor, end: urlCursor + 1 })
      cursor = urlCursor + 1
      continue
    }

    cursor += 1
  }
}

function findOptionalMarkdownTitleClose(
  sourceText: string,
  startIndex: number,
  scanLimit: number
): number {
  let scanCursor = startIndex
  while (scanCursor < scanLimit && (sourceText[scanCursor] === ' ' || sourceText[scanCursor] === '\t')) {
    scanCursor += 1
  }
  if (scanCursor >= scanLimit) {
    return -1
  }
  if (sourceText[scanCursor] === ')') {
    return scanCursor
  }
  const quoteChar = sourceText[scanCursor]
  if (quoteChar !== '"' && quoteChar !== "'") {
    return -1
  }
  scanCursor += 1
  while (scanCursor < scanLimit && sourceText[scanCursor] !== '\n') {
    if (sourceText[scanCursor] === '\\' && scanCursor + 1 < scanLimit) {
      scanCursor += 2
      continue
    }
    if (sourceText[scanCursor] === quoteChar) {
      scanCursor += 1
      while (scanCursor < scanLimit && (sourceText[scanCursor] === ' ' || sourceText[scanCursor] === '\t')) {
        scanCursor += 1
      }
      return scanCursor < scanLimit && sourceText[scanCursor] === ')' ? scanCursor : -1
    }
    scanCursor += 1
  }
  return -1
}

function extractLineLinksAndCountUnsafe(
  sourceText: string,
  rawCandidates: RawLinkCandidate[]
): number {
  const lines = sourceText.split('\n')
  let lineOffset = 0
  let rejectedUnsafeInLines = 0

  for (const line of lines) {
    const bareSpans = findBareUrlsInLine(line)
    rejectedUnsafeInLines += countUnsafeUrisOutsideSpans(line, bareSpans)

    if (bareSpans.length === 1) {
      const singleSpan = bareSpans[0]
      const delimitedTitle = extractDelimitedLineTitle(line, singleSpan)
      rawCandidates.push({
        position: lineOffset + singleSpan.start,
        rawUrl: singleSpan.rawUrl,
        rawTitle: delimitedTitle ?? '',
        sourceFormat: delimitedTitle ? 'delimited' : 'bare'
      })
    } else if (bareSpans.length > 1) {
      for (const bareSpan of bareSpans) {
        rawCandidates.push({
          position: lineOffset + bareSpan.start,
          rawUrl: bareSpan.rawUrl,
          rawTitle: '',
          sourceFormat: 'bare'
        })
      }
    }

    lineOffset += line.length + 1
  }

  return rejectedUnsafeInLines
}

function findBareUrlsInLine(line: string): BareUrlSpan[] {
  const spans: BareUrlSpan[] = []
  BARE_HTTP_START_PATTERN.lastIndex = 0
  let searchOffset = 0

  while (searchOffset < line.length) {
    BARE_HTTP_START_PATTERN.lastIndex = searchOffset
    const protocolMatch = BARE_HTTP_START_PATTERN.exec(line)
    if (!protocolMatch) {
      break
    }

    const matchStart = protocolMatch.index
    if (matchStart > 0 && /[A-Za-z0-9_-]/.test(line[matchStart - 1])) {
      searchOffset = matchStart + protocolMatch[0].length
      continue
    }

    let scanEnd = matchStart + protocolMatch[0].length
    while (scanEnd < line.length && !URL_STOP_CHAR_PATTERN.test(line[scanEnd])) {
      scanEnd += 1
    }

    const rawSlice = line.slice(matchStart, scanEnd)
    const trimmedUrl = trimTrailingUrlPunctuation(rawSlice)
    if (trimmedUrl.length > protocolMatch[0].length) {
      spans.push({
        rawUrl: trimmedUrl,
        start: matchStart,
        end: matchStart + trimmedUrl.length
      })
      searchOffset = matchStart + trimmedUrl.length
    } else {
      searchOffset = scanEnd
    }
  }

  return spans
}

function countUnsafeUrisOutsideSpans(line: string, safeSpans: readonly BareUrlSpan[]): number {
  let count = 0
  STANDALONE_UNSAFE_URI_PATTERN.lastIndex = 0
  let unsafeMatch = STANDALONE_UNSAFE_URI_PATTERN.exec(line)

  while (unsafeMatch) {
    const matchText = unsafeMatch[0]
    const leadingBoundaryLength = /^[A-Za-z]/.test(matchText) ? 0 : 1
    const tokenStart = unsafeMatch.index + leadingBoundaryLength
    const insideSafeSpan = safeSpans.some(
      (span) => tokenStart >= span.start && tokenStart < span.end
    )
    if (!insideSafeSpan) {
      count += 1
    }
    unsafeMatch = STANDALONE_UNSAFE_URI_PATTERN.exec(line)
  }

  return count
}

function trimTrailingUrlPunctuation(rawCandidate: string): string {
  let trimmed = rawCandidate
  while (trimmed.length > 0) {
    const lastChar = trimmed[trimmed.length - 1]
    if (ALWAYS_TRIM_TRAILING_CHARS.has(lastChar)) {
      trimmed = trimmed.slice(0, -1)
      continue
    }
    if (lastChar === ')' && countCharOccurrences(trimmed, ')') > countCharOccurrences(trimmed, '(')) {
      trimmed = trimmed.slice(0, -1)
      continue
    }
    if (lastChar === ']' && countCharOccurrences(trimmed, ']') > countCharOccurrences(trimmed, '[')) {
      trimmed = trimmed.slice(0, -1)
      continue
    }
    if (lastChar === '}' && countCharOccurrences(trimmed, '}') > countCharOccurrences(trimmed, '{')) {
      trimmed = trimmed.slice(0, -1)
      continue
    }
    break
  }
  return trimmed
}

function countCharOccurrences(text: string, targetChar: string): number {
  let occurrences = 0
  for (let charIndex = 0; charIndex < text.length; charIndex += 1) {
    if (text[charIndex] === targetChar) {
      occurrences += 1
    }
  }
  return occurrences
}

function extractDelimitedLineTitle(line: string, singleSpan: BareUrlSpan): string | null {
  const beforeUrl = line.slice(0, singleSpan.start)
  const afterUrl = line.slice(singleSpan.end)

  if (isOnlyListMarkerPrefix(beforeUrl)) {
    const extractedAfterTitle = extractTitleAfterDelimiter(afterUrl)
    if (extractedAfterTitle) {
      const cleanedAfterTitle = collapseSingleLine(extractedAfterTitle)
      if (cleanedAfterTitle) {
        return cleanedAfterTitle
      }
    }
  }

  if (TRAILING_PUNCTUATION_ONLY_PATTERN.test(afterUrl)) {
    const extractedBeforeTitle = extractTitleBeforeDelimiter(beforeUrl)
    if (extractedBeforeTitle) {
      const cleanedBeforeTitle = stripLeadingListMarkers(extractedBeforeTitle)
      if (cleanedBeforeTitle && !isOnlyListMarkerPrefix(cleanedBeforeTitle)) {
        return cleanedBeforeTitle
      }
    }
  }

  return null
}

function extractTitleAfterDelimiter(afterUrl: string): string | null {
  const trimmedStart = afterUrl.trimStart()
  if (!trimmedStart) {
    return null
  }
  const leadingWhitespaceLength = afterUrl.length - trimmedStart.length
  const firstChar = trimmedStart[0]

  if (firstChar === '|') {
    const candidateTitle = trimmedStart.slice(1).trimStart()
    return candidateTitle || null
  }

  if (
    (firstChar === '-' || firstChar === '–' || firstChar === '—') &&
    leadingWhitespaceLength > 0
  ) {
    const afterDash = trimmedStart.slice(1)
    const trimmedAfterDash = afterDash.trimStart()
    if (trimmedAfterDash && trimmedAfterDash.length < afterDash.length) {
      return trimmedAfterDash
    }
  }

  if (afterUrl[0] === '\t') {
    return trimmedStart
  }

  return null
}

function extractTitleBeforeDelimiter(beforeUrl: string): string | null {
  const trimmedEnd = beforeUrl.trimEnd()
  if (!trimmedEnd) {
    return null
  }
  const trailingWhitespace = beforeUrl.slice(trimmedEnd.length)
  const lastChar = trimmedEnd[trimmedEnd.length - 1]

  if (lastChar === '|' || lastChar === ':' || lastChar === '：') {
    const candidateTitle = trimmedEnd.slice(0, -1).trimEnd()
    return candidateTitle || null
  }

  if (
    (lastChar === '-' || lastChar === '–' || lastChar === '—') &&
    trailingWhitespace.length > 0
  ) {
    const beforeDash = trimmedEnd.slice(0, -1)
    const trimmedBeforeDash = beforeDash.trimEnd()
    if (trimmedBeforeDash && trimmedBeforeDash.length < beforeDash.length) {
      return trimmedBeforeDash
    }
  }

  if (trailingWhitespace.includes('\t')) {
    return trimmedEnd
  }

  return null
}

function isOnlyListMarkerPrefix(rawPrefix: string): boolean {
  const trimmedPrefix = rawPrefix.replace(/[\u0000-\u001F\u007F\u2028\u2029]+/g, ' ').trim()
  if (!trimmedPrefix) {
    return true
  }
  return LIST_MARKER_ONLY_PATTERN.test(trimmedPrefix)
}

function stripLeadingListMarkers(rawText: string): string {
  let cleaned = collapseSingleLine(rawText)
  let previous = ''
  while (cleaned !== previous) {
    previous = cleaned
    cleaned = cleaned
      .replace(/^(?:>\s*)+/, '')
      .replace(/^(?:[-*+•·‣▪▫]|\d+[.)、])\s+/, '')
      .replace(/^\[[ xX]\]\s+/, '')
      .trim()
  }
  return cleaned
}

function decodeHtmlEntities(rawText: string): string {
  return rawText.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));/g, (fullMatch, decCode, hexCode, namedCode) => {
    if (decCode) {
      const codePoint = Number.parseInt(decCode, 10)
      return isValidUnicodeCodePoint(codePoint) ? String.fromCodePoint(codePoint) : fullMatch
    }
    if (hexCode) {
      const codePoint = Number.parseInt(hexCode, 16)
      return isValidUnicodeCodePoint(codePoint) ? String.fromCodePoint(codePoint) : fullMatch
    }
    if (namedCode) {
      const mapped = NAMED_HTML_ENTITIES[namedCode.toLowerCase()]
      if (mapped !== undefined) {
        return mapped
      }
    }
    return fullMatch
  })
}

function isValidUnicodeCodePoint(codePoint: number): boolean {
  return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
}

function isUnsafeSchemeUrl(rawUrl: string): boolean {
  return UNSAFE_SCHEME_PATTERN.test(rawUrl.trim())
}

function collapseSingleLine(rawText: string): string {
  return String(rawText ?? '')
    .replace(/[\u0000-\u001F\u007F\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function resolveExplicitTitle(
  rawTitle: string,
  originalUrl: string,
  finalUrl: string
): { title: string; hasExplicitTitle: boolean } {
  const cleanedTitle = collapseSingleLine(rawTitle)
  if (!cleanedTitle) {
    return { title: '', hasExplicitTitle: false }
  }
  const normalizedTitleAsUrl = normalizeBulkImportUrl(cleanedTitle)
  if (
    normalizedTitleAsUrl &&
    (normalizedTitleAsUrl === normalizeBulkImportUrl(originalUrl) ||
      normalizedTitleAsUrl === normalizeBulkImportUrl(finalUrl))
  ) {
    return { title: '', hasExplicitTitle: false }
  }
  return { title: cleanedTitle, hasExplicitTitle: true }
}

function buildFallbackTitle(finalUrl: string): string {
  try {
    const parsedUrl = new URL(finalUrl)
    const readableHost = parsedUrl.hostname.replace(/^www\./i, '')
    const rawPath = parsedUrl.pathname.replace(/\/+$/, '')
    if (!rawPath || rawPath === '/') {
      return readableHost || finalUrl
    }
    const decodedPath = safeDecodePath(rawPath)
    const shortPath =
      decodedPath.length > FALLBACK_PATH_MAX_LENGTH
        ? `${decodedPath.slice(0, FALLBACK_PATH_MAX_LENGTH - 1)}…`
        : decodedPath
    return `${readableHost}${shortPath}`
  } catch {
    return finalUrl
  }
}

function safeDecodePath(pathname: string): string {
  try {
    return decodeURIComponent(pathname)
  } catch {
    return pathname
  }
}
