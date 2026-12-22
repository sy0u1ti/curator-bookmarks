import type { PageContentContext } from '../options/sections/content-extraction.js'
import { isSafeSnapshotExternalUrl } from './content-snapshot-reader.js'
import { extractUrlIdentity } from './text.js'
import { cleanTrackingUrl } from './url-cleaner.js'

export interface MatchingOpenTab {
  tabId: number
  url: string
  title: string
  active: boolean
  windowId?: number
  originPattern: string
  hasOriginPermission: boolean
}

export interface LiveTabExtractedDocument {
  finalUrl: string
  title: string
  description: string
  ogTitle: string
  ogDescription: string
  canonicalUrl: string
  lang: string
  author: string
  publishedTime: string
  headings: string[]
  mainText: string
  markdownBody: string
  standaloneHtml?: string
  contentLength: number
  warnings: string[]
}

export interface LiveTabDomExtractionOptions {
  maxTextChars?: number
  maxHeadings?: number
  includeStandaloneHtml?: boolean
  includeImagesInStandaloneHtml?: boolean
  maxStandaloneHtmlChars?: number
  maxInlineImageBytes?: number
  maxTotalInlineImageBytes?: number
}

export interface LiveTabTabsApi {
  query: (queryInfo: chrome.tabs.QueryInfo) => Promise<chrome.tabs.Tab[]>
}

export interface LiveTabScriptingApi {
  executeScript: <TResult>(injection: {
    target: { tabId: number }
    func: (options: LiveTabDomExtractionOptions) => TResult | Promise<TResult>
    args: [LiveTabDomExtractionOptions]
  }) => Promise<Array<{ result?: TResult }>>
}

export interface LiveTabPermissionsApi {
  contains?: (query: { origins: string[] }) => Promise<boolean> | boolean
  request: (query: { origins: string[] }) => Promise<boolean> | boolean
}

export interface ExtractLiveTabDocumentInput {
  tabId: number
  url: string
  title?: string
  requireOriginPermission?: boolean
  includeStandaloneHtml?: boolean
  includeImagesInStandaloneHtml?: boolean
  permissionsApi?: LiveTabPermissionsApi
  scriptingApi?: LiveTabScriptingApi
}

const DEFAULT_MAX_TEXT_CHARS = 36_000
const DEFAULT_MAX_HEADINGS = 32
const DEFAULT_MAX_STANDALONE_HTML_CHARS = 3_500_000
const DEFAULT_MAX_INLINE_IMAGE_BYTES = 350_000
const DEFAULT_MAX_TOTAL_INLINE_IMAGE_BYTES = 2_500_000

export function buildOriginPatternForLiveTab(rawUrl: string): string {
  if (!isSafeSnapshotExternalUrl(rawUrl)) {
    return ''
  }
  try {
    const parsed = new URL(rawUrl.trim())
    // Chrome extension match patterns do not allow port numbers.
    return `${parsed.protocol}//${parsed.hostname}/*`
  } catch {
    return ''
  }
}

export function buildLiveTabCanonicalKey(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim()
  if (!isSafeSnapshotExternalUrl(trimmed)) {
    return ''
  }
  const cleaned = cleanTrackingUrl(trimmed).cleanedUrl
  return extractUrlIdentity(cleaned).duplicateKey
}

function queryChromeTabs(queryInfo: chrome.tabs.QueryInfo, tabsApi?: LiveTabTabsApi): Promise<chrome.tabs.Tab[]> {
  if (tabsApi) {
    return tabsApi.query(queryInfo)
  }
  if (typeof chrome === 'undefined' || typeof chrome.tabs?.query !== 'function') {
    return Promise.resolve([])
  }
  return new Promise((resolve) => {
    try {
      chrome.tabs.query(queryInfo, (tabs) => {
        if (chrome.runtime?.lastError || !Array.isArray(tabs)) {
          resolve([])
          return
        }
        resolve(tabs)
      })
    } catch {
      resolve([])
    }
  })
}

export async function checkLiveTabOriginPermission(
  rawUrl: string,
  permissionsApi?: Pick<LiveTabPermissionsApi, 'contains'>
): Promise<boolean> {
  const originPattern = buildOriginPatternForLiveTab(rawUrl)
  if (!originPattern) {
    return false
  }
  if (permissionsApi?.contains) {
    try {
      return Boolean(await permissionsApi.contains({ origins: [originPattern] }))
    } catch {
      return false
    }
  }
  if (typeof chrome === 'undefined' || typeof chrome.permissions?.contains !== 'function') {
    return false
  }
  return new Promise((resolve) => {
    try {
      chrome.permissions.contains({ origins: [originPattern] }, (has) => {
        resolve(Boolean(!chrome.runtime?.lastError && has))
      })
    } catch {
      resolve(false)
    }
  })
}

function requestLiveTabOriginPermissionInGesture(
  originPattern: string,
  permissionsApi?: LiveTabPermissionsApi
): Promise<boolean> {
  if (!originPattern) {
    return Promise.resolve(false)
  }
  if (permissionsApi) {
    return Promise.resolve(permissionsApi.request({ origins: [originPattern] })).then(Boolean)
  }
  if (typeof chrome === 'undefined' || typeof chrome.permissions?.request !== 'function') {
    return Promise.resolve(true)
  }
  return new Promise((resolve, reject) => {
    try {
      let settled = false
      const finish = (granted: boolean, errorMessage?: string) => {
        if (settled) return
        settled = true
        if (errorMessage) {
          reject(new Error(errorMessage))
          return
        }
        resolve(granted)
      }
      const maybePromise = chrome.permissions.request({ origins: [originPattern] }, (granted) => {
        const error = chrome.runtime?.lastError
        finish(Boolean(granted), error?.message)
      }) as unknown as Promise<boolean> | undefined
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(
          (granted) => finish(Boolean(granted)),
          (error) => finish(false, error instanceof Error ? error.message : String(error || '权限申请失败'))
        )
      }
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error || '权限申请失败')))
    }
  })
}

/**
 * Finds an already-open HTTP/HTTPS browser tab matching the target URL.
 * Prefers the active tab in the current window, then other open tabs.
 */
export async function findMatchingOpenTabForUrl(
  rawUrl: string,
  options: {
    tabsApi?: LiveTabTabsApi
    permissionsApi?: Pick<LiveTabPermissionsApi, 'contains'>
  } = {}
): Promise<MatchingOpenTab | null> {
  const targetUrl = String(rawUrl || '').trim()
  if (!isSafeSnapshotExternalUrl(targetUrl)) {
    return null
  }
  const exactKey = extractUrlIdentity(targetUrl).duplicateKey
  const canonicalKey = buildLiveTabCanonicalKey(targetUrl)
  if (!exactKey && !canonicalKey) {
    return null
  }

  const [activeTabs, allTabs] = await Promise.all([
    queryChromeTabs({ active: true, currentWindow: true }, options.tabsApi),
    queryChromeTabs({}, options.tabsApi)
  ])

  const seenTabIds = new Set<number>()
  const orderedTabs: chrome.tabs.Tab[] = []
  for (const tab of [...activeTabs, ...allTabs]) {
    if (!Number.isInteger(tab?.id) || typeof tab.id !== 'number') continue
    if (seenTabIds.has(tab.id)) continue
    seenTabIds.add(tab.id)
    orderedTabs.push(tab)
  }

  let bestMatch: { tab: chrome.tabs.Tab; score: number } | null = null
  for (const tab of orderedTabs) {
    const tabUrl = String(tab.url || '').trim()
    if (!isSafeSnapshotExternalUrl(tabUrl)) continue
    const tabExactKey = extractUrlIdentity(tabUrl).duplicateKey
    const tabCanonicalKey = buildLiveTabCanonicalKey(tabUrl)
    let score = 0
    if (exactKey && tabExactKey === exactKey) {
      score = 100
    } else if (canonicalKey && tabCanonicalKey === canonicalKey) {
      score = 80
    } else {
      continue
    }
    if (tab.active) score += 20
    if (!bestMatch || score > bestMatch.score) {
      bestMatch = { tab, score }
    }
  }

  if (!bestMatch || typeof bestMatch.tab.id !== 'number') {
    return null
  }

  const matchedUrl = String(bestMatch.tab.url || targetUrl).trim()
  const originPattern = buildOriginPatternForLiveTab(matchedUrl)
  const hasOriginPermission = originPattern
    ? await checkLiveTabOriginPermission(matchedUrl, options.permissionsApi)
    : false

  return {
    tabId: bestMatch.tab.id,
    url: matchedUrl,
    title: String(bestMatch.tab.title || '').trim(),
    active: Boolean(bestMatch.tab.active),
    windowId: bestMatch.tab.windowId,
    originPattern,
    hasOriginPermission
  }
}

/**
 * Self-contained DOM extractor designed to run inside the target tab via
 * `chrome.scripting.executeScript`. Must not reference any outer module symbols!
 */
export async function collectLiveTabDomContent(
  options: LiveTabDomExtractionOptions = {}
): Promise<LiveTabExtractedDocument> {
  const maxTextChars = Math.max(2000, Number(options.maxTextChars) || 36_000)
  const maxHeadings = Math.max(4, Number(options.maxHeadings) || 32)
  const includeStandaloneHtml = options.includeStandaloneHtml === true
  const includeImagesInStandaloneHtml = options.includeImagesInStandaloneHtml !== false
  const maxStandaloneHtmlChars = Math.max(200_000, Number(options.maxStandaloneHtmlChars) || 3_500_000)
  const maxInlineImageBytes = Math.max(20_000, Number(options.maxInlineImageBytes) || 350_000)
  const maxTotalInlineImageBytes = Math.max(100_000, Number(options.maxTotalInlineImageBytes) || 2_500_000)

  const cleanInline = (value: unknown): string =>
    String(value ?? '')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .replace(/\s+/g, ' ')
      .trim()

  const cleanMultiline = (value: unknown): string =>
    String(value ?? '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .split('\n')
      .map((line) => line.replace(/[ \t]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()

  const queryMeta = (selector: string): string =>
    cleanInline(document.querySelector(selector)?.getAttribute('content') || '')

  const resolveAbsoluteUrl = (raw: string | null | undefined): string => {
    const trimmed = String(raw || '').trim()
    if (!trimmed || /^javascript:/i.test(trimmed) || /^data:/i.test(trimmed)) return ''
    try {
      const resolved = new URL(trimmed, location.href)
      return resolved.protocol === 'http:' || resolved.protocol === 'https:' ? resolved.href : ''
    } catch {
      return ''
    }
  }

  const isVisibleElement = (el: Element): boolean => {
    if (el.hasAttribute('hidden')) return false
    if (el.getAttribute('aria-hidden') === 'true') return false
    try {
      const style = window.getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        return false
      }
    } catch {
      // Ignore computed style failure in detached or synthetic DOMs.
    }
    return true
  }

  const NOISE_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'CANVAS', 'IFRAME',
    'NAV', 'FOOTER', 'ASIDE', 'FORM', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'DIALOG'
  ])

  const NOISE_CLASS_RE = /(?:^|[\s_-])(?:sidebar|nav|navbar|footer|header-bar|breadcrumb|comment-form|cookie-banner|advertisement|ad-slot|share-buttons|social-share|related-posts|toc-sidebar|modal|drawer|toast)(?:$|[\s_-])/i

  const isNoiseElement = (el: Element): boolean => {
    if (NOISE_TAGS.has(el.tagName)) return true
    const role = (el.getAttribute('role') || '').toLowerCase()
    if (role === 'navigation' || role === 'banner' || role === 'contentinfo' || role === 'complementary' || role === 'dialog') {
      return true
    }
    if (el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('hidden')) return true
    if (el.tagName !== 'BODY' && el.tagName !== 'MAIN' && el.tagName !== 'ARTICLE') {
      const idAndClass = `${el.id || ''} ${typeof el.className === 'string' ? el.className : ''}`
      if (idAndClass.length < 240 && NOISE_CLASS_RE.test(idAndClass)) {
        const textLen = (el.textContent || '').trim().length
        if (textLen < 600) return true
      }
    }
    return false
  }

  const pickContentRoots = (): Element[] => {
    // Special handling for X / Twitter threads where multiple tweets are primary content.
    const tweets = Array.from(document.querySelectorAll('article[data-testid="tweet"]')).filter(isVisibleElement)
    if (tweets.length > 0) {
      return tweets.slice(0, 12)
    }

    const candidateSelectors = [
      'article',
      'main',
      '[role="main"]',
      '.markdown-body',
      '.notion-page-content',
      '.ProseMirror',
      '.post-content',
      '.entry-content',
      '.article-content',
      '.article-body',
      '.rich_media_content',
      '#js_content',
      '.docs-content',
      '.documentation',
      '.main-content',
      '#content',
      '.content'
    ]

    let bestElement: Element | null = null
    let bestScore = 0
    for (const selector of candidateSelectors) {
      const nodes = Array.from(document.querySelectorAll(selector))
      for (const node of nodes) {
        if (!isVisibleElement(node)) continue
        const textLen = cleanInline(node.textContent || '').length
        if (textLen < 80) continue
        const paragraphs = node.querySelectorAll('p, li, pre, blockquote, h1, h2, h3').length
        const linkTextLen = Array.from(node.querySelectorAll('a'))
          .reduce((sum, anchor) => sum + cleanInline(anchor.textContent || '').length, 0)
        const linkRatio = textLen > 0 ? linkTextLen / textLen : 1
        const score = textLen * (1 - Math.min(0.65, linkRatio * 0.7)) + paragraphs * 35
        if (score > bestScore) {
          bestScore = score
          bestElement = node
        }
      }
    }

    if (bestElement) {
      return [bestElement]
    }
    return document.body ? [document.body] : []
  }

  const serializeInlineMarkdown = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      return (node.textContent || '').replace(/\s+/g, ' ')
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return ''
    const el = node as Element
    if (isNoiseElement(el) || !isVisibleElement(el)) return ''
    const tag = el.tagName

    if (tag === 'BR') return '\n'
    if (tag === 'CODE') {
      const codeText = (el.textContent || '').replace(/\s+/g, ' ').trim()
      if (!codeText) return ''
      return codeText.includes('`') ? `\`\` ${codeText} \`\`` : `\`${codeText}\``
    }
    if (tag === 'STRONG' || tag === 'B') {
      const inner = Array.from(el.childNodes).map(serializeInlineMarkdown).join('').trim()
      return inner ? `**${inner}**` : ''
    }
    if (tag === 'EM' || tag === 'I') {
      const inner = Array.from(el.childNodes).map(serializeInlineMarkdown).join('').trim()
      return inner ? `*${inner}*` : ''
    }
    if (tag === 'A') {
      const label = cleanInline(Array.from(el.childNodes).map(serializeInlineMarkdown).join(''))
      const href = resolveAbsoluteUrl(el.getAttribute('href'))
      if (!label) return ''
      return href && href !== label ? `[${label}](${href})` : label
    }
    if (tag === 'IMG') {
      const alt = cleanInline(el.getAttribute('alt') || '')
      const src = resolveAbsoluteUrl(el.getAttribute('src'))
      if (!src) return alt
      return alt ? `![${alt}](${src})` : ''
    }
    return Array.from(el.childNodes).map(serializeInlineMarkdown).join('')
  }

  const headings: string[] = []
  const seenHeadings = new Set<string>()
  const plainBlocks: string[] = []
  const markdownBlocks: string[] = []
  const seenPlainBlocks = new Set<string>()
  let totalPlainChars = 0

  const pushHeading = (level: number, text: string) => {
    const cleaned = cleanInline(text)
    if (!cleaned || cleaned.length < 2) return
    const key = cleaned.toLowerCase()
    if (!seenHeadings.has(key) && headings.length < maxHeadings) {
      seenHeadings.add(key)
      headings.push(cleaned.slice(0, 140))
    }
    const hashes = '#'.repeat(Math.min(4, Math.max(1, level)))
    markdownBlocks.push(`${hashes} ${cleaned}`)
    if (!seenPlainBlocks.has(key) && totalPlainChars < maxTextChars) {
      seenPlainBlocks.add(key)
      plainBlocks.push(cleaned)
      totalPlainChars += cleaned.length + 2
    }
  }

  const pushPlainBlock = (text: string) => {
    const cleaned = cleanMultiline(text)
    if (!cleaned || cleaned.length < 2) return
    const key = cleaned.slice(0, 240).toLowerCase()
    if (seenPlainBlocks.has(key)) return
    seenPlainBlocks.add(key)
    if (totalPlainChars < maxTextChars) {
      const remaining = maxTextChars - totalPlainChars
      const sliced = cleaned.length > remaining ? cleaned.slice(0, remaining).trim() : cleaned
      if (sliced) {
        plainBlocks.push(sliced)
        totalPlainChars += sliced.length + 2
      }
    }
  }

  const walkBlock = (el: Element) => {
    if (totalPlainChars >= maxTextChars) return
    if (isNoiseElement(el) || !isVisibleElement(el)) return
    const tag = el.tagName

    if (/^H[1-6]$/.test(tag)) {
      const level = Number(tag[1]) || 2
      pushHeading(level, el.textContent || '')
      return
    }

    if (tag === 'PRE') {
      const codeEl = el.querySelector('code') || el
      const rawCode = String(codeEl.textContent || '').replace(/\r\n?/g, '\n').trim()
      if (!rawCode) return
      const langClass = String(codeEl.className || '').match(/(?:language-|lang-)([a-z0-9_+-]+)/i)
      const langTag = langClass ? langClass[1] : ''
      const trimmedCode = rawCode.slice(0, 6000)
      markdownBlocks.push(`\`\`\`${langTag}\n${trimmedCode}\n\`\`\``)
      pushPlainBlock(trimmedCode)
      return
    }

    if (tag === 'BLOCKQUOTE') {
      const quoteMd = cleanMultiline(Array.from(el.childNodes).map(serializeInlineMarkdown).join(''))
      const quotePlain = cleanMultiline(el.textContent || '')
      if (quoteMd) {
        markdownBlocks.push(quoteMd.split('\n').map((line) => `> ${line}`).join('\n'))
      }
      if (quotePlain) {
        pushPlainBlock(quotePlain)
      }
      return
    }

    if (tag === 'UL' || tag === 'OL') {
      const items = Array.from(el.children).filter((child) => child.tagName === 'LI' && isVisibleElement(child))
      if (!items.length) return
      const mdLines: string[] = []
      const plainLines: string[] = []
      items.forEach((item, index) => {
        const mdText = cleanInline(Array.from(item.childNodes).map(serializeInlineMarkdown).join(''))
        const plainText = cleanInline(item.textContent || '')
        if (!plainText) return
        const prefix = tag === 'OL' ? `${index + 1}. ` : '- '
        mdLines.push(`${prefix}${mdText || plainText}`)
        plainLines.push(`${prefix}${plainText}`)
      })
      if (mdLines.length) {
        markdownBlocks.push(mdLines.join('\n'))
        pushPlainBlock(plainLines.join('\n'))
      }
      return
    }

    if (tag === 'TABLE') {
      const rows = Array.from(el.querySelectorAll('tr')).filter(isVisibleElement).slice(0, 40)
      const matrix = rows
        .map((row) =>
          Array.from(row.querySelectorAll('th, td'))
            .map((cell) => cleanInline(cell.textContent || '').replace(/\|/g, '\\|'))
        )
        .filter((cells) => cells.some(Boolean))
      if (matrix.length > 0) {
        const colCount = Math.max(...matrix.map((row) => row.length))
        const normalizedRows = matrix.map((row) => {
          const padded = [...row]
          while (padded.length < colCount) padded.push('')
          return padded
        })
        const header = normalizedRows[0]
        const mdTable = [
          `| ${header.join(' | ')} |`,
          `| ${header.map(() => '---').join(' | ')} |`,
          ...normalizedRows.slice(1).map((row) => `| ${row.join(' | ')} |`)
        ].join('\n')
        markdownBlocks.push(mdTable)
        pushPlainBlock(normalizedRows.map((row) => row.filter(Boolean).join(' · ')).join('\n'))
      }
      return
    }

    if (tag === 'P' || tag === 'FIGCAPTION' || tag === 'DT' || tag === 'DD') {
      const md = cleanMultiline(Array.from(el.childNodes).map(serializeInlineMarkdown).join(''))
      const plain = cleanMultiline(el.textContent || '')
      if (md) markdownBlocks.push(md)
      if (plain) pushPlainBlock(plain)
      return
    }

    // Tweet text container on X / Twitter
    if (el.getAttribute('data-testid') === 'tweetText') {
      const md = cleanMultiline(Array.from(el.childNodes).map(serializeInlineMarkdown).join(''))
      const plain = cleanMultiline(el.textContent || '')
      if (md) markdownBlocks.push(md)
      if (plain) pushPlainBlock(plain)
      return
    }

    const childElements = Array.from(el.children)
    const hasBlockDescendant = childElements.some((child) =>
      /^(ARTICLE|SECTION|MAIN|DIV|P|UL|OL|PRE|BLOCKQUOTE|TABLE|H[1-6]|FIGURE|DL)$/.test(child.tagName)
    )
    if (!hasBlockDescendant) {
      const md = cleanMultiline(Array.from(el.childNodes).map(serializeInlineMarkdown).join(''))
      const plain = cleanMultiline(el.textContent || '')
      if (plain.length >= 20) {
        if (md) markdownBlocks.push(md)
        pushPlainBlock(plain)
      }
      return
    }

    for (const child of childElements) {
      if (totalPlainChars >= maxTextChars) break
      walkBlock(child)
    }
  }

  const roots = pickContentRoots()
  for (const root of roots) {
    if (root.getAttribute('data-testid') === 'tweet') {
      const authorText = cleanInline(root.querySelector('[data-testid="User-Name"]')?.textContent || '')
      if (authorText) {
        markdownBlocks.push(`### ${authorText}`)
        pushPlainBlock(authorText)
      }
    }
    walkBlock(root)
  }

  // Fallback to innerText when a complex SPA doesn't use semantic block elements.
  if (plainBlocks.length === 0 && roots.length > 0) {
    for (const root of roots) {
      const fallbackText = cleanMultiline((root as HTMLElement).innerText || root.textContent || '')
      if (fallbackText) {
        for (const chunk of fallbackText.split(/\n{2,}/)) {
          if (totalPlainChars >= maxTextChars) break
          if (chunk.length >= 10) {
            markdownBlocks.push(chunk)
            pushPlainBlock(chunk)
          }
        }
      }
    }
  }

  const title = cleanInline(
    document.title ||
      queryMeta('meta[property="og:title"]') ||
      headings[0] ||
      ''
  )
  const ogTitle = queryMeta('meta[property="og:title"]')
  const ogDescription = queryMeta('meta[property="og:description"]')
  const description = queryMeta('meta[name="description"]') || ogDescription
  const canonicalUrl = resolveAbsoluteUrl(
    document.querySelector('link[rel~="canonical"]')?.getAttribute('href') || ''
  )
  const lang = cleanInline(
    document.documentElement?.getAttribute('lang') ||
      queryMeta('meta[http-equiv="content-language"]')
  )
  const author = cleanInline(
    queryMeta('meta[name="author"]') ||
      queryMeta('meta[property="article:author"]') ||
      document.querySelector('[rel="author"]')?.textContent ||
      ''
  )
  const publishedTime = cleanInline(
    queryMeta('meta[property="article:published_time"]') ||
      queryMeta('meta[name="publish_date"]') ||
      document.querySelector('time[datetime]')?.getAttribute('datetime') ||
      ''
  )

  const mainText = plainBlocks.join('\n\n').slice(0, maxTextChars).trim()
  const markdownBody = markdownBlocks.join('\n\n').slice(0, maxTextChars + 12_000).trim()
  const warnings: string[] = []
  if (mainText.length < 200) {
    warnings.push('当前页面提取到的正文较短，可能是交互型应用或图片页。')
  }

  let standaloneHtml: string | undefined
  if (includeStandaloneHtml) {
    const clone = document.documentElement.cloneNode(true) as HTMLElement
    // Remove scripts, iframes, and extension overlays for safe offline viewing.
    clone.querySelectorAll('script, noscript, iframe, object, embed, link[rel="preload"], link[rel="modulepreload"]').forEach((node) => {
      node.remove()
    })
    clone.querySelectorAll('*').forEach((node) => {
      for (const attr of Array.from(node.attributes)) {
        const lower = attr.name.toLowerCase()
        if (lower.startsWith('on')) {
          node.removeAttribute(attr.name)
        } else if ((lower === 'href' || lower === 'src') && /^\s*javascript:/i.test(attr.value)) {
          node.removeAttribute(attr.name)
        }
      }
      if (node.tagName === 'A') {
        const resolved = resolveAbsoluteUrl(node.getAttribute('href'))
        if (resolved) node.setAttribute('href', resolved)
      }
    })

    // Collect accessible CSS rules into a single inline <style> block.
    const cssChunks: string[] = []
    for (const sheet of Array.from(document.styleSheets || [])) {
      try {
        const rules = sheet.cssRules
        if (!rules) continue
        for (const rule of Array.from(rules)) {
          cssChunks.push(rule.cssText)
        }
      } catch {
        // Cross-origin stylesheet: keep external <link> resolved to absolute URL below.
      }
    }

    const head = clone.querySelector('head') || clone.insertBefore(document.createElement('head'), clone.firstChild)
    clone.querySelectorAll('link[rel~="stylesheet"]').forEach((linkEl) => {
      const href = resolveAbsoluteUrl(linkEl.getAttribute('href'))
      if (href) {
        linkEl.setAttribute('href', href)
      } else {
        linkEl.remove()
      }
    })

    if (!head.querySelector('meta[charset]')) {
      const charset = document.createElement('meta')
      charset.setAttribute('charset', 'utf-8')
      head.insertBefore(charset, head.firstChild)
    }

    const savedMeta = document.createElement('meta')
    savedMeta.setAttribute('name', 'curator-archived-url')
    savedMeta.setAttribute('content', location.href)
    head.appendChild(savedMeta)

    if (cssChunks.length > 0) {
      const styleEl = document.createElement('style')
      styleEl.setAttribute('data-curator-inlined-css', 'true')
      styleEl.textContent = cssChunks.join('\n').slice(0, 750_000)
      head.appendChild(styleEl)
    }

    // Inline rendered images via canvas or same-origin fetch up to budget.
    let inlinedImageBytes = 0
    const liveImages = Array.from(document.querySelectorAll('img'))
    const clonedImages = Array.from(clone.querySelectorAll('img'))
    for (let i = 0; i < clonedImages.length; i += 1) {
      const clonedImg = clonedImages[i]
      const liveImg = liveImages[i]
      clonedImg.removeAttribute('srcset')
      const resolvedSrc = resolveAbsoluteUrl(liveImg?.currentSrc || clonedImg.getAttribute('src'))
      if (resolvedSrc) {
        clonedImg.setAttribute('src', resolvedSrc)
      }
      if (!includeImagesInStandaloneHtml || !liveImg || inlinedImageBytes >= maxTotalInlineImageBytes) {
        continue
      }
      if (liveImg.complete && liveImg.naturalWidth > 0 && liveImg.naturalHeight > 0 && liveImg.naturalWidth <= 2400 && liveImg.naturalHeight <= 2400) {
        try {
          const canvas = document.createElement('canvas')
          canvas.width = liveImg.naturalWidth
          canvas.height = liveImg.naturalHeight
          const ctx = canvas.getContext('2d')
          if (ctx) {
            ctx.drawImage(liveImg, 0, 0)
            const dataUrl = canvas.toDataURL('image/webp', 0.82)
            if (dataUrl.startsWith('data:image/') && dataUrl.length <= maxInlineImageBytes && inlinedImageBytes + dataUrl.length <= maxTotalInlineImageBytes) {
              clonedImg.setAttribute('src', dataUrl)
              inlinedImageBytes += dataUrl.length
            }
          }
        } catch {
          // Tainted cross-origin image; keep resolved HTTPS URL.
        }
      }
    }

    const serialized = `<!doctype html>\n<!-- Saved locally by Curator from ${location.href.replace(/-->/g, '')} -->\n${clone.outerHTML}`
    standaloneHtml = serialized.length <= maxStandaloneHtmlChars
      ? serialized
      : serialized.slice(0, maxStandaloneHtmlChars)
  }

  return {
    finalUrl: location.href,
    title,
    description,
    ogTitle,
    ogDescription,
    canonicalUrl,
    lang,
    author,
    publishedTime,
    headings,
    mainText,
    markdownBody,
    ...(standaloneHtml ? { standaloneHtml } : null),
    contentLength: mainText.length,
    warnings
  }
}

export function buildPageContentContextFromLiveDocument(
  liveDoc: LiveTabExtractedDocument,
  fallbackTitle = ''
): PageContentContext {
  const title = String(liveDoc.title || fallbackTitle || liveDoc.finalUrl || '').trim()
  const description = String(liveDoc.description || liveDoc.ogDescription || '').trim()
  const mainText = String(liveDoc.mainText || '').trim()
  const headings = Array.isArray(liveDoc.headings) ? liveDoc.headings.filter(Boolean) : []
  const warnings = Array.isArray(liveDoc.warnings) ? liveDoc.warnings.filter(Boolean) : []

  return {
    finalUrl: String(liveDoc.finalUrl || '').trim(),
    title,
    description,
    ogTitle: String(liveDoc.ogTitle || '').trim(),
    ogDescription: String(liveDoc.ogDescription || '').trim(),
    ogType: '',
    canonicalUrl: String(liveDoc.canonicalUrl || '').trim(),
    lang: String(liveDoc.lang || '').trim(),
    headings,
    mainText,
    linkContext: [],
    contentType: 'text/html',
    source: 'live-tab',
    extractionStatus: mainText ? 'ok' : 'limited',
    contentLength: mainText.length,
    warnings,
    sourceContexts: [
      {
        label: '当前打开标签页',
        title,
        description,
        headings,
        mainText,
        contentType: 'text/html',
        source: 'live-tab',
        extractionStatus: mainText ? 'ok' : 'limited',
        contentLength: mainText.length,
        warnings
      }
    ]
  }
}

function executeLiveTabScript(
  tabId: number,
  options: LiveTabDomExtractionOptions,
  scriptingApi?: LiveTabScriptingApi
): Promise<Array<{ result?: LiveTabExtractedDocument }>> {
  if (scriptingApi) {
    return scriptingApi.executeScript({
      target: { tabId },
      func: collectLiveTabDomContent,
      args: [options]
    })
  }
  if (typeof chrome === 'undefined' || typeof chrome.scripting?.executeScript !== 'function') {
    return Promise.reject(new Error('当前扩展环境尚未启用页面读取权限，请重新加载 Curator 扩展后重试。'))
  }
  return chrome.scripting.executeScript({
    target: { tabId },
    func: collectLiveTabDomContent,
    args: [options]
  }) as unknown as Promise<Array<{ result?: LiveTabExtractedDocument }>>
}

export async function extractLiveTabDocument({
  tabId,
  url,
  requireOriginPermission = false,
  includeStandaloneHtml = false,
  includeImagesInStandaloneHtml = true,
  permissionsApi,
  scriptingApi
}: ExtractLiveTabDocumentInput): Promise<LiveTabExtractedDocument> {
  if (!Number.isInteger(tabId) || tabId < 0) {
    throw new Error('找不到对应的已打开标签页，请确认该网页仍在打开状态。')
  }
  const normalizedUrl = String(url || '').trim()
  if (!isSafeSnapshotExternalUrl(normalizedUrl)) {
    throw new Error('仅支持抓取普通 HTTP/HTTPS 网页内容。')
  }

  const originPattern = buildOriginPatternForLiveTab(normalizedUrl)
  if (requireOriginPermission && originPattern) {
    const granted = await requestLiveTabOriginPermissionInGesture(originPattern, permissionsApi)
    if (!granted) {
      const originLabel = originPattern.replace(/\/\*$/, '')
      throw new Error(`未授予读取 ${originLabel} 页面的权限，已取消抓取。`)
    }
  }

  const extractionOptions: LiveTabDomExtractionOptions = {
    maxTextChars: DEFAULT_MAX_TEXT_CHARS,
    maxHeadings: DEFAULT_MAX_HEADINGS,
    includeStandaloneHtml,
    includeImagesInStandaloneHtml,
    maxStandaloneHtmlChars: DEFAULT_MAX_STANDALONE_HTML_CHARS,
    maxInlineImageBytes: DEFAULT_MAX_INLINE_IMAGE_BYTES,
    maxTotalInlineImageBytes: DEFAULT_MAX_TOTAL_INLINE_IMAGE_BYTES
  }

  let results: Array<{ result?: LiveTabExtractedDocument }>
  try {
    results = await executeLiveTabScript(tabId, extractionOptions, scriptingApi)
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error || '')
    if (/Cannot access|Missing host permission|cannot be scripted/i.test(rawMessage)) {
      throw new Error('未能读取该标签页内容（可能尚未授予站点权限，或该页面受浏览器安全策略限制）。')
    }
    throw new Error(rawMessage || '读取当前标签页正文失败，请刷新原网页后重试。')
  }

  const extracted = results?.[0]?.result
  if (!extracted || typeof extracted !== 'object') {
    throw new Error('未能从当前打开的页面读取到内容，请确认页面已加载完成。')
  }
  return extracted
}
