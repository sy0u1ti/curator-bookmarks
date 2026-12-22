import { assessSensitiveExternalUrl } from '../../shared/sensitive-url.js'

export type PageExtractionStatus = 'ok' | 'limited' | 'fallback' | 'remote' | 'combined' | 'failed'

export type DirectPageFetchDecisionReason =
  | 'allowed'
  | 'invalid-url'
  | 'unsupported-scheme'
  | 'sensitive-url'
  | 'missing-origin-permission'

export interface DirectPageFetchDecision {
  allowed: boolean
  originPattern: string
  reason: DirectPageFetchDecisionReason
  warning: string
}

export interface PageContentSourceContext {
  label: string
  title: string
  description: string
  headings: string[]
  mainText: string
  contentType: string
  source: string
  extractionStatus: PageExtractionStatus
  contentLength: number
  warnings: string[]
}

export interface PageContentContext {
  finalUrl: string
  title: string
  description: string
  ogTitle: string
  ogDescription: string
  ogType: string
  canonicalUrl: string
  lang: string
  headings: string[]
  mainText: string
  linkContext: string[]
  contentType: string
  source: string
  extractionStatus: PageExtractionStatus
  contentLength: number
  warnings: string[]
  sourceContexts: PageContentSourceContext[]
}

interface ExtractHtmlOptions {
  url?: unknown
  currentTitle?: unknown
  contentType?: unknown
}

interface FallbackOptions {
  currentTitle?: unknown
  contentType?: unknown
  error?: unknown
}

const MAIN_TEXT_LIMIT = 6000
const MAIN_TEXT_SHORT_LIMIT = 3600
const MAX_HEADINGS = 28
const MAX_LINK_CONTEXT = 18
const MAX_LIST_TEXT_LENGTH = 120
const MIN_USEFUL_MAIN_TEXT_LENGTH = 420
const JINA_READER_PREFIX = 'https://r.jina.ai/'
const MAX_JSON_LD_BLOCKS = 12
const MAX_JSON_LD_BLOCK_CHARS = 256 * 1024

const CONTENT_SELECTORS = [
  'article',
  'main',
  '[role="main"]',
  '.markdown-body',
  '.post-content',
  '.entry-content',
  '.article-content',
  '.article-body',
  '.rich_media_content',
  '.Post-RichTextContainer',
  '.prose',
  '.content',
  '#content',
  '.docs-content',
  '.documentation',
  '.main-content'
]

const NOISE_SELECTOR = [
  'script',
  'style',
  'noscript',
  'template',
  'svg',
  'canvas',
  'iframe',
  'form',
  'input',
  'button',
  'select',
  'textarea',
  'nav',
  'header',
  'footer',
  'aside',
  '[hidden]',
  '[role="navigation"]',
  '[role="banner"]',
  '[role="contentinfo"]',
  '[role="complementary"]',
  '[role="dialog"]',
  '[aria-hidden="true"]'
].join(',')

// Readability / Defuddle inspired class & id heuristics for container scoring and boilerplate pruning.
const POSITIVE_CONTENT_PATTERN = /\b(article|body|blog|content|doc|docs|documentation|entry|main|markdown|post|prose|readme|rich[_-]?media|story|text)\b/i
const NEGATIVE_CONTENT_PATTERN = /\b(ad|ads|advert|advertisement|author[-_]?bio|banner|breadcrumb|breadcrumbs|combx|comment|comments|community|consent|cookie|copyright|disqus|extra|foot|footer|gdpr|header|masthead|menu|meta|modal|nav|navbar|navigation|newsletter|pager|pagination|popup|promo|recommend|recommended|related|remark|rss|share|sharing|shoutbox|sidebar|side[-_]?bar|signup|skip[-_]?link|social|sponsor|sponsored|subscribe|subscription|table[-_]?of[-_]?contents|toc|toolbar|widget)\b/i
const UNLIKELY_BOILERPLATE_PATTERN = /\b(ad[-_]?slot|advert|advertisement|author[-_]?bio|breadcrumb|breadcrumbs|comment[-_]?list|comments|consent|cookie[-_]?banner|disqus|gdpr|newsletter|pager|pagination|popup|promo|recommend|recommended|related[-_]?(?:articles|links|posts|reads)?|share[-_]?(?:bar|buttons|links)?|sidebar|side[-_]?bar|social[-_]?(?:bar|links|share)?|sponsor|subscribe|table[-_]?of[-_]?contents|toc)\b/i
const POSITIVE_PROTECT_PATTERN = /\b(article|body|content|docs|documentation|entry|main|markdown|post|prose|readme|rich[_-]?media|story)\b/i
const READABLE_BLOCK_SELECTOR = 'p, li, blockquote, pre, h1, h2, h3, h4, dd'
const NESTED_BLOCK_SELECTOR = 'p, li, blockquote, pre, h1, h2, h3, h4, dd'
const SENTENCE_PUNCTUATION_PATTERN = /[,，。！？；;、]/g
const JSON_LD_SCRIPT_PATTERN = /<script\b[^>]*\btype\s*=\s*(?:"application\/ld\+json[^"]*"|'application\/ld\+json[^']*'|application\/ld\+json\b)[^>]*>([\s\S]*?)<\/script\s*>/gi

export interface ExtractedJsonLdMetadata {
  title: string
  description: string
  ogType: string
  lang: string
  articleBody: string
}

export function extractJsonLdMetadata(html: unknown): ExtractedJsonLdMetadata {
  const source = String(html || '')
  const result: ExtractedJsonLdMetadata = {
    title: '',
    description: '',
    ogType: '',
    lang: '',
    articleBody: ''
  }
  if (!source || !/ld\+json/i.test(source)) {
    return result
  }

  let match: RegExpExecArray | null
  let blockCount = 0
  JSON_LD_SCRIPT_PATTERN.lastIndex = 0
  while ((match = JSON_LD_SCRIPT_PATTERN.exec(source)) !== null && blockCount < MAX_JSON_LD_BLOCKS) {
    blockCount += 1
    const rawJson = (match[1] || '').trim()
    if (!rawJson || rawJson.length > MAX_JSON_LD_BLOCK_CHARS) {
      continue
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(rawJson)
    } catch {
      continue
    }
    for (const node of flattenJsonLdNodes(parsed)) {
      const nodeTypes = readJsonLdTypes(node['@type'])
      const isPrimaryContentNode = nodeTypes.some((type) =>
        /article|blogposting|newsarticle|techarticle|scholarlyarticle|webpage|videoobject|product|softwareapplication|qapage|discussionforumposting/i.test(type)
      )
      if (!result.ogType && nodeTypes.length) {
        const mappedType = mapJsonLdTypeToHint(nodeTypes)
        if (mappedType) {
          result.ogType = mappedType
        }
      }
      if (!result.title && (isPrimaryContentNode || !nodeTypes.length)) {
        const candidateTitle = readJsonLdString(node.headline) || readJsonLdString(node.name)
        if (candidateTitle) {
          result.title = truncateCleanText(candidateTitle, 280)
        }
      }
      if (!result.description && (isPrimaryContentNode || !nodeTypes.length)) {
        const candidateDescription = readJsonLdString(node.description) || readJsonLdString(node.abstract)
        if (candidateDescription) {
          result.description = truncateCleanText(candidateDescription, 420)
        }
      }
      if (!result.lang) {
        const candidateLang = readJsonLdString(node.inLanguage)
        if (candidateLang) {
          result.lang = truncateCleanText(candidateLang, 40)
        }
      }
      if (!result.articleBody) {
        const candidateBody = readJsonLdString(node.articleBody)
        if (candidateBody && candidateBody.length >= 120) {
          result.articleBody = cleanText(candidateBody)
        }
      }
    }
  }
  return result
}

export function extractPageContentFromHtml(html: string, options: ExtractHtmlOptions = {}): PageContentContext {
  const finalUrl = String(options.url || '').trim()
  const jsonLd = extractJsonLdMetadata(html)
  const documentNode = new DOMParser().parseFromString(sanitizeHtmlForInertParsing(html), 'text/html')
  const title = cleanText(
    documentNode.querySelector('title')?.textContent ||
      queryMeta(documentNode, 'meta[property="og:title"]') ||
      jsonLd.title ||
      options.currentTitle ||
      ''
  )
  const description =
    queryMeta(documentNode, 'meta[name="description"]') ||
    queryMeta(documentNode, 'meta[property="og:description"]') ||
    jsonLd.description
  const ogTitle = queryMeta(documentNode, 'meta[property="og:title"]') || jsonLd.title
  const ogDescription = queryMeta(documentNode, 'meta[property="og:description"]') || jsonLd.description
  const ogType = queryMeta(documentNode, 'meta[property="og:type"]') || jsonLd.ogType
  const lang = cleanText(
    documentNode.documentElement.getAttribute('lang') ||
      queryMeta(documentNode, 'meta[http-equiv="content-language"]') ||
      jsonLd.lang
  )
  const canonicalUrl = resolveUrl(
    documentNode.querySelector('link[rel~="canonical"]')?.getAttribute('href') || '',
    finalUrl
  )
  const headings = collectHeadings(documentNode)
  const linkContext = collectLinkContext(documentNode, finalUrl)
  const domMainText = extractMainText(documentNode)
  const mainText = domMainText.length >= MIN_USEFUL_MAIN_TEXT_LENGTH || domMainText.length >= jsonLd.articleBody.length
    ? domMainText
    : jsonLd.articleBody
  const warnings: string[] = []

  if (!mainText || mainText.length < MIN_USEFUL_MAIN_TEXT_LENGTH) {
    warnings.push('正文抽取内容较少，结果置信度可能偏低。')
  }

  const context = normalizePageContentContext({
    finalUrl,
    title,
    description,
    ogTitle,
    ogDescription,
    ogType,
    canonicalUrl,
    lang,
    headings,
    mainText,
    linkContext,
    contentType: '',
    source: 'html',
    extractionStatus: mainText.length >= MIN_USEFUL_MAIN_TEXT_LENGTH ? 'ok' : 'limited',
    contentLength: mainText.length,
    warnings
  })

  return {
    ...context,
    contentType: detectContentType(context, options.contentType)
  }
}

export function sanitizeHtmlForInertParsing(html: unknown): string {
  let sanitized = String(html || '')
  if (!sanitized) {
    return ''
  }

  sanitized = stripHtmlElementWithContent(sanitized, 'script')
  sanitized = stripHtmlElementWithContent(sanitized, 'style')
  sanitized = stripHtmlElementWithContent(sanitized, 'noscript')
  sanitized = stripHtmlElementWithContent(sanitized, 'iframe')
  sanitized = stripHtmlElementWithContent(sanitized, 'object')
  sanitized = stripHtmlElementWithContent(sanitized, 'embed')
  sanitized = stripHtmlElementWithContent(sanitized, 'svg')
  sanitized = stripHtmlElementWithContent(sanitized, 'canvas')
  sanitized = stripHtmlElementWithContent(sanitized, 'picture')
  sanitized = stripHtmlElementWithContent(sanitized, 'audio')
  sanitized = stripHtmlElementWithContent(sanitized, 'video')

  return sanitized
    .replace(/<script\b[^>]*(?:\/?>)?/gi, '')
    .replace(/<link\b(?![^>]*\brel\s*=\s*(?:"[^"]*\bcanonical\b[^"]*"|'[^']*\bcanonical\b[^']*'|[^\s>]*\bcanonical\b[^\s>]*))[^>]*>/gi, '')
    .replace(/<meta\b(?=[^>]*\bhttp-equiv\s*=\s*(?:"(?:refresh|content-security-policy)"|'(?:refresh|content-security-policy)'|(?:refresh|content-security-policy)\b))[^>]*>/gi, '')
    .replace(/<base\b[^>]*>/gi, '')
    .replace(/<(?:img|source|track)\b[^>]*>/gi, '')
    .replace(/\s(?:src|srcset|poster|data|background)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*"[^"]*"/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*'[^']*'/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*[^\s"'=<>`]+/gi, '')
    .replace(/\s+(href|src)\s*=\s*"javascript:[^"]*"/gi, '')
    .replace(/\s+(href|src)\s*=\s*'javascript:[^']*'/gi, '')
    .replace(/\s+(href|src)\s*=\s*javascript:[^\s"'=<>`]+/gi, '')
}

function decodePathnameSegmentSafely(segment: string): string {
  if (!segment) {
    return ''
  }
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

export function buildFallbackPageContentFromUrl(
  url: unknown,
  options: FallbackOptions = {}
): PageContentContext {
  const finalUrl = String(url || '').trim()
  const parsedUrl = parseUrlSafely(finalUrl)
  const hostname = parsedUrl?.hostname.replace(/^www\./i, '') || ''
  const pathname = parsedUrl?.pathname || ''
  const filename = decodePathnameSegmentSafely(pathname.split('/').filter(Boolean).at(-1) || '')
  const readableFilename = cleanText(
    filename
      .replace(/\.[a-z0-9]{1,8}$/i, '')
      .replace(/[-_]+/g, ' ')
  )
  const lowerContentType = String(options.contentType || '').toLowerCase()
  let title = cleanText(options.currentTitle) || readableFilename || hostname || finalUrl
  let description = ''
  let source = lowerContentType ? 'non-html' : 'fallback'
  const warnings = [
    options.error
      ? `网页内容抓取失败：${getErrorMessage(options.error)}`
      : lowerContentType
        ? `非 HTML 页面：${lowerContentType}`
        : '未能抽取网页正文，已基于 URL 生成有限上下文。'
  ]

  if (lowerContentType.includes('pdf') || /\.pdf($|[?#])/i.test(finalUrl)) {
    title = readableFilename || title || 'PDF 文档'
    description = '该书签指向 PDF 文档，当前版本未抽取 PDF 正文。'
    source = 'pdf'
  } else if (hostname === 'github.com') {
    const segments = pathname.split('/').filter(Boolean)
    if (segments.length >= 2) {
      title = `${segments[0]} / ${segments[1]}`
      const githubPath = segments.slice(2).join(' / ')
      description = segments.some((segment) => /^readme(\.md)?$/i.test(segment))
        ? 'GitHub README 页面，当前使用页面元信息或 URL 生成轻量快照。'
        : githubPath
          ? `GitHub 页面：${githubPath}`
          : 'GitHub 仓库页面，当前使用页面元信息或 URL 生成轻量快照。'
    }
    source = 'github'
  } else if (hostname === 'www.npmjs.com' || hostname === 'npmjs.com') {
    const packageName = pathname.replace(/^\/package\//, '').split('/').filter(Boolean).join('/')
    title = packageName || title || 'npm package'
    description = 'npm package page'
    source = 'npm'
  } else if (hostname === 'youtu.be' || hostname.endsWith('youtube.com')) {
    title = title || 'YouTube 视频'
    description = 'YouTube 视频或频道页面，当前保存标题、描述元信息与轻量 fallback。'
    source = 'youtube'
  } else if (isDocumentationHost(hostname)) {
    title = readableFilename || title || hostname
    description = '文档页，当前基于页面元信息或 URL 路径生成轻量快照。'
    source = 'docs'
  }

  const context = normalizePageContentContext({
    finalUrl,
    title,
    description,
    ogTitle: '',
    ogDescription: '',
    ogType: '',
    canonicalUrl: '',
    lang: '',
    headings: [],
    mainText: '',
    linkContext: [],
    contentType: '',
    source,
    extractionStatus: options.error ? 'failed' : 'fallback',
    contentLength: 0,
    warnings
  })

  return {
    ...context,
    contentType: detectContentType(context, lowerContentType)
  }
}

export function buildRemotePageContentFromText(
  text: unknown,
  { url = '', currentTitle = '' }: { url?: unknown; currentTitle?: unknown } = {}
): PageContentContext {
  const rawText = String(text || '')
  const title =
    matchLine(rawText, /^Title:\s*(.+)$/im) ||
    matchLine(rawText, /^#\s+(.+)$/m) ||
    cleanText(currentTitle)
  const description = matchLine(rawText, /^Description:\s*(.+)$/im)
  const contentStart = rawText.search(/^Markdown Content:\s*$/im)
  const content = cleanMarkdownText(
    contentStart >= 0
      ? rawText.slice(contentStart).replace(/^Markdown Content:\s*/im, '')
      : rawText
  )
  const headings = collectMarkdownHeadings(rawText)
  const warnings = content.length < MIN_USEFUL_MAIN_TEXT_LENGTH
    ? ['远程解析返回内容较少，结果置信度可能偏低。']
    : []
  const context = normalizePageContentContext({
    finalUrl: String(url || '').trim(),
    title,
    description,
    ogTitle: '',
    ogDescription: '',
    ogType: '',
    canonicalUrl: '',
    lang: '',
    headings,
    mainText: content,
    linkContext: [],
    contentType: '',
    source: 'jina-reader',
    extractionStatus: content ? 'remote' : 'limited',
    contentLength: content.length,
    warnings
  })

  return {
    ...context,
    contentType: detectContentType(context)
  }
}

export function normalizePageContentContext(context: Partial<PageContentContext>): PageContentContext {
  const mainText = cleanText(context.mainText || '')
  return {
    finalUrl: String(context.finalUrl || '').trim(),
    title: truncateCleanText(context.title, 280),
    description: truncateCleanText(context.description, 420),
    ogTitle: truncateCleanText(context.ogTitle, 280),
    ogDescription: truncateCleanText(context.ogDescription, 420),
    ogType: truncateCleanText(context.ogType, 80),
    canonicalUrl: String(context.canonicalUrl || '').trim(),
    lang: truncateCleanText(context.lang, 40),
    headings: normalizeTextList(context.headings, MAX_HEADINGS, MAX_LIST_TEXT_LENGTH),
    mainText,
    linkContext: normalizeTextList(context.linkContext, MAX_LINK_CONTEXT, 160),
    contentType: truncateCleanText(context.contentType, 80),
    source: truncateCleanText(context.source, 80),
    extractionStatus: normalizeExtractionStatus(context.extractionStatus),
    contentLength: Number(context.contentLength) || mainText.length,
    warnings: normalizeTextList(context.warnings, 8, 160),
    sourceContexts: normalizeSourceContexts(context.sourceContexts)
  }
}

export function buildPageContextForAi(
  context: PageContentContext,
  { mainTextLimit = MAIN_TEXT_LIMIT } = {}
): Record<string, unknown> {
  const normalized = normalizePageContentContext(context)
  return {
    title: normalized.title,
    description: normalized.description,
    og_title: normalized.ogTitle,
    og_description: normalized.ogDescription,
    og_type: normalized.ogType,
    canonical_url: normalized.canonicalUrl,
    lang: normalized.lang,
    headings: normalized.headings,
    main_text_excerpt: buildMainTextExcerpt(normalized.mainText, mainTextLimit),
    main_text_length: normalized.contentLength || normalized.mainText.length,
    link_context: normalized.linkContext,
    content_type: normalized.contentType,
    extraction: {
      status: normalized.extractionStatus,
      source: normalized.source,
      warnings: normalized.warnings
    },
    source_contexts: normalized.sourceContexts.map((sourceContext) => ({
      label: sourceContext.label,
      title: sourceContext.title,
      description: sourceContext.description,
      headings: sourceContext.headings,
      main_text_excerpt: buildMainTextExcerpt(
        sourceContext.mainText,
        Math.max(1200, Math.round(mainTextLimit / Math.max(normalized.sourceContexts.length, 1)))
      ),
      main_text_length: sourceContext.contentLength || sourceContext.mainText.length,
      content_type: sourceContext.contentType,
      extraction: {
        status: sourceContext.extractionStatus,
        source: sourceContext.source,
        warnings: sourceContext.warnings
      }
    }))
  }
}

export function combinePageContentContexts(
  localContext: Partial<PageContentContext>,
  remoteContext: Partial<PageContentContext>
): PageContentContext {
  const local = normalizePageContentContext(localContext)
  const remote = normalizePageContentContext(remoteContext)
  const mainText = cleanText([
    local.mainText ? `本地抽取正文：\n${local.mainText}` : '',
    remote.mainText ? `Jina Reader 正文：\n${remote.mainText}` : ''
  ].filter(Boolean).join('\n\n'))
  const context = normalizePageContentContext({
    finalUrl: remote.finalUrl || local.finalUrl,
    title: local.title || remote.title,
    description: local.description || remote.description,
    ogTitle: local.ogTitle || remote.ogTitle,
    ogDescription: local.ogDescription || remote.ogDescription,
    ogType: local.ogType || remote.ogType,
    canonicalUrl: local.canonicalUrl || remote.canonicalUrl,
    lang: local.lang || remote.lang,
    headings: normalizeTextList([...local.headings, ...remote.headings], MAX_HEADINGS, MAX_LIST_TEXT_LENGTH),
    mainText,
    linkContext: normalizeTextList([...local.linkContext, ...remote.linkContext], MAX_LINK_CONTEXT, 160),
    contentType: chooseCombinedContentType(local.contentType, remote.contentType),
    source: 'html+jina-reader',
    extractionStatus: 'combined',
    contentLength: (local.contentLength || local.mainText.length) + (remote.contentLength || remote.mainText.length),
    warnings: normalizeTextList([
      ...local.warnings,
      ...remote.warnings
    ], 8, 160),
    sourceContexts: [
      buildSourceContext('本地抽取', local),
      buildSourceContext('Jina Reader', remote)
    ].filter((sourceContext) => Boolean(
      sourceContext.title ||
      sourceContext.description ||
      sourceContext.mainText ||
      sourceContext.headings.length
    ))
  })

  return {
    ...context,
    contentType: chooseCombinedContentType(context.contentType, detectContentType(context))
  }
}

export function getDirectPageFetchOriginPattern(url: unknown): string {
  const parsedUrl = parseUrlSafely(url)
  if (!parsedUrl) {
    return ''
  }
  if (!/^https?:$/i.test(parsedUrl.protocol)) {
    return ''
  }
  // Chrome extension match patterns forbid port numbers.
  return `${parsedUrl.protocol}//${parsedUrl.hostname}/*`
}

export function decideDirectPageFetch(
  url: unknown,
  hasOriginPermission: boolean
): DirectPageFetchDecision {
  const normalizedUrl = String(url || '').trim()
  const parsedUrl = parseUrlSafely(normalizedUrl)

  if (!parsedUrl) {
    return {
      allowed: false,
      originPattern: '',
      reason: 'invalid-url',
      warning: '网页地址无效，已跳过直接抓取。'
    }
  }

  if (!/^https?:$/i.test(parsedUrl.protocol)) {
    return {
      allowed: false,
      originPattern: '',
      reason: 'unsupported-scheme',
      warning: '该链接类型不支持直接抓取，已使用有限上下文。'
    }
  }

  const originPattern = `${parsedUrl.origin}/*`
  const sensitiveDecision = assessSensitiveExternalUrl(normalizedUrl)
  if (sensitiveDecision.sensitive) {
    return {
      allowed: false,
      originPattern,
      reason: 'sensitive-url',
      warning: sensitiveDecision.warning.replace('外部请求', '直接抓取')
    }
  }

  if (!hasOriginPermission) {
    return {
      allowed: false,
      originPattern,
      reason: 'missing-origin-permission',
      warning: `未授权访问 ${parsedUrl.origin}，已跳过直接抓取并使用后备上下文。`
    }
  }

  return {
    allowed: true,
    originPattern,
    reason: 'allowed',
    warning: ''
  }
}

export function appendPageContentWarnings(
  context: Partial<PageContentContext>,
  warnings: unknown[]
): PageContentContext {
  return normalizePageContentContext({
    ...context,
    warnings: [
      ...(Array.isArray(context.warnings) ? context.warnings : []),
      ...warnings.flatMap(warning => { const mappedResult = String(warning || ''); return mappedResult ? [mappedResult] : [] })
    ]
  })
}

export function isCorsLikeFetchFailure(error: unknown): boolean {
  if (error instanceof TypeError) {
    return true
  }

  const message = getErrorMessage(error).toLowerCase()
  return (
    message.includes('failed to fetch') ||
    message.includes('cors') ||
    message.includes('access-control-allow-origin') ||
    message.includes('load failed') ||
    message.includes('networkerror')
  )
}

export function getDirectPageFetchFailureWarning(error: unknown): string {
  if (isCorsLikeFetchFailure(error)) {
    return '直接抓取网页被浏览器或站点策略拦截，已使用后备上下文。'
  }

  return `直接抓取网页失败：${getErrorMessage(error)}`
}

export function buildJinaReaderUrl(url: unknown): string {
  const normalized = String(url || '').trim()
  if (!normalized) {
    return ''
  }

  const parsedUrl = parseUrlSafely(normalized)
  if (!parsedUrl || !/^https?:$/i.test(parsedUrl.protocol)) {
    return ''
  }

  return `${JINA_READER_PREFIX}${parsedUrl.href}`
}

export function detectContentType(
  context: Partial<PageContentContext>,
  rawContentType: unknown = ''
): string {
  const url = String(context.finalUrl || '').toLowerCase()
  const hostname = parseUrlSafely(context.finalUrl)?.hostname.replace(/^www\./i, '') || ''
  const text = [
    context.title,
    context.description,
    context.ogTitle,
    context.ogDescription,
    context.ogType,
    ...(Array.isArray(context.headings) ? context.headings : [])
  ].join(' ').toLowerCase()
  const contentType = String(rawContentType || '').toLowerCase()

  if (contentType.includes('pdf') || /\.pdf($|[?#])/i.test(url)) {
    return 'pdf'
  }

  if (hostname === 'github.com' && /^\/[^/]+\/[^/]+\/?$/.test(parseUrlSafely(context.finalUrl)?.pathname || '')) {
    return 'github_repo'
  }

  if (hostname === 'youtu.be' || hostname.endsWith('youtube.com')) {
    return 'video'
  }

  if (hostname.includes('reddit.com') || hostname.includes('stackoverflow.com') || /forum|discussion|thread/.test(text)) {
    return 'forum'
  }

  if (hostname === 'www.npmjs.com' || hostname === 'npmjs.com') {
    return 'package'
  }

  if (isDocumentationHost(hostname) || /docs|documentation|api reference|guide|教程|文档/.test(text)) {
    return 'documentation'
  }

  if (/product|price|pricing|cart|sku|商品|价格|购买/.test(text)) {
    return 'product'
  }

  if (/paper|abstract|arxiv|doi|论文|摘要/.test(text) || hostname.includes('arxiv.org')) {
    return 'paper'
  }

  if (/blog|article|post|news|博客|文章|新闻/.test(text)) {
    return 'article'
  }

  if (!context.mainText || String(context.mainText || '').length < MIN_USEFUL_MAIN_TEXT_LENGTH) {
    return 'limited_page'
  }

  return 'web_page'
}

function queryMeta(documentNode: Document, selector: string): string {
  return truncateCleanText(documentNode.querySelector(selector)?.getAttribute('content') || '', 420)
}

function stripHtmlElementWithContent(html: string, tagName: string): string {
  return html.replace(new RegExp(`<${tagName}\\b[^>]*>[\\s\\S]*?<\\/${tagName}\\s*>`, 'gi'), '')
}

function collectHeadings(documentNode: Document): string[] {
  return normalizeTextList(
    Array.from(documentNode.querySelectorAll('h1, h2, h3')).map((node) => node.textContent || ''),
    MAX_HEADINGS,
    MAX_LIST_TEXT_LENGTH
  )
}

function collectLinkContext(documentNode: Document, baseUrl: string): string[] {
  const links = Array.from(documentNode.querySelectorAll('a[href]')).flatMap((flatMapValue, flatMapIndex, flatMapArray) => { const mappedResult = ((node) => {
      const text = truncateCleanText(node.textContent || '', 72)
      const href = resolveUrl(node.getAttribute('href') || '', baseUrl)
      if (!text || text.length < 3 || !href) {
        return ''
      }

      const parsedHref = parseUrlSafely(href)
      const urlLabel = parsedHref
        ? `${parsedHref.hostname.replace(/^www\./i, '')}${parsedHref.pathname}`.replace(/\/+$/, '')
        : href
      return `${text} -> ${truncateCleanText(urlLabel, 80)}`
    })(flatMapValue); return mappedResult ? [mappedResult] : [] })

  return normalizeTextList(links, MAX_LINK_CONTEXT, 160)
}

function extractMainText(documentNode: Document): string {
  const body = documentNode.body
  if (!body) {
    return ''
  }

  const workingRoot = body.cloneNode(true) as Element
  pruneBoilerplateSubtrees(workingRoot)

  const winner = selectBestContentContainer(workingRoot)
  const primaryText = extractReadableText(winner, { alreadyPruned: true })
  if (primaryText.length >= 120) {
    return primaryText
  }

  // Fallback for unconventional wrappers where boilerplate heuristics pruned too aggressively.
  return extractReadableText(body, { alreadyPruned: false })
}

export function getElementSemanticWeight(tagName: string, classAndId: string): number {
  let weight = 0
  const tag = String(tagName || '').toLowerCase()
  if (tag === 'article' || tag === 'main') weight += 30
  else if (tag === 'section' || tag === 'div') weight += 5
  else if (tag === 'pre' || tag === 'td' || tag === 'blockquote') weight += 3
  else if (tag === 'aside' || tag === 'nav' || tag === 'footer' || tag === 'header' || tag === 'form') weight -= 30

  if (classAndId) {
    if (POSITIVE_CONTENT_PATTERN.test(classAndId)) weight += 25
    if (NEGATIVE_CONTENT_PATTERN.test(classAndId)) weight -= 25
  }
  return weight
}

function getElementClassAndId(element: Element): string {
  const id = element.getAttribute?.('id') || ''
  const className = element.getAttribute?.('class') || ''
  return `${className} ${id}`.trim()
}

function isHiddenByInlineStyle(element: Element): boolean {
  const style = element.getAttribute?.('style')
  if (!style) return false
  return /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(style)
}

function pruneBoilerplateSubtrees(root: Element): void {
  root.querySelectorAll(NOISE_SELECTOR).forEach((node) => node.remove())
  const descendants = Array.from(root.querySelectorAll('*'))
  for (const element of descendants) {
    if (element === root || (element.parentNode !== undefined && !element.parentNode)) {
      continue
    }
    const tag = String(element.tagName || '').toLowerCase()
    if (tag === 'body' || tag === 'main' || tag === 'article') {
      continue
    }
    if (isHiddenByInlineStyle(element)) {
      element.remove()
      continue
    }
    const signature = getElementClassAndId(element)
    if (!signature) {
      continue
    }
    if (UNLIKELY_BOILERPLATE_PATTERN.test(signature) && !POSITIVE_PROTECT_PATTERN.test(signature)) {
      element.remove()
    }
  }
}

function getLinkDensity(element: Element, totalTextLength: number): number {
  if (totalTextLength <= 0) return 1
  let linkLength = 0
  for (const anchor of Array.from(element.querySelectorAll('a'))) {
    linkLength += cleanText(anchor.textContent || '').length
  }
  return Math.min(1, linkLength / totalTextLength)
}

function selectBestContentContainer(root: Element): Element {
  const scores = new Map<Element, number>()

  // 1) Readability-style ancestor bubbling from prose paragraphs and code/quote blocks.
  const proseNodes = Array.from(root.querySelectorAll('p, pre, blockquote, td'))
  for (const node of proseNodes) {
    const text = cleanText(node.textContent || '')
    if (text.length < 25) {
      continue
    }
    const punctuationCount = text.match(SENTENCE_PUNCTUATION_PATTERN)?.length ?? 0
    const contentScore = 1 + punctuationCount + Math.min(3, Math.floor(text.length / 100))

    let ancestor: Element | null = node.parentElement ?? null
    let level = 0
    while (ancestor && level < 3) {
      if (String(ancestor.tagName || '').toLowerCase() === 'html') break
      const existing = scores.get(ancestor) ?? getElementSemanticWeight(String(ancestor.tagName || ''), getElementClassAndId(ancestor))
      const divider = level === 0 ? 1 : level === 1 ? 2 : 3
      scores.set(ancestor, existing + contentScore / divider)
      if (ancestor === root) break
      ancestor = ancestor.parentElement ?? null
      level += 1
    }
  }

  // 2) Explicitly evaluate known semantic content containers too (e.g. short docs or div-only posts).
  for (const selector of CONTENT_SELECTORS) {
    for (const element of Array.from(root.querySelectorAll(selector))) {
      if (!scores.has(element)) {
        scores.set(element, getElementSemanticWeight(String(element.tagName || ''), getElementClassAndId(element)))
      }
    }
  }

  let bestElement: Element = root
  let bestScore = -Infinity

  for (const [element, rawScore] of scores) {
    const text = cleanText(element.textContent || '')
    if (text.length < 40) {
      continue
    }
    const linkDensity = getLinkDensity(element, text.length)
    const lengthBonus = Math.min(60, text.length / 60)
    const finalScore = (rawScore + lengthBonus) * (1 - linkDensity * 0.85)
    if (finalScore > bestScore) {
      bestScore = finalScore
      bestElement = element
    }
  }

  return bestElement
}

function extractReadableText(
  element: Element | null | undefined,
  options: { alreadyPruned?: boolean } = {}
): string {
  if (!element) {
    return ''
  }

  const working = options.alreadyPruned ? element : (element.cloneNode(true) as Element)
  if (!options.alreadyPruned) {
    working.querySelectorAll(NOISE_SELECTOR).forEach((node) => node.remove())
  }

  const rawBlocks = Array.from(working.querySelectorAll(READABLE_BLOCK_SELECTOR))
  const collected: string[] = []
  let previousBlock = ''

  for (const node of rawBlocks) {
    // Avoid duplicating nested blocks like <blockquote><p>...</p></blockquote> or <li><p>...</p></li>.
    const tag = String(node.tagName || '').toLowerCase()
    if ((tag === 'li' || tag === 'blockquote' || tag === 'dd') && node.querySelector(NESTED_BLOCK_SELECTOR)) {
      continue
    }
    const text = cleanText(node.textContent || '')
    const isHeading = tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4'
    const minLength = isHeading ? 4 : 18
    if (text.length < minLength || text === previousBlock) {
      continue
    }
    collected.push(text)
    previousBlock = text
  }

  return collected.length >= 3
    ? collected.join('\n\n')
    : cleanText(working.textContent || '')
}

function flattenJsonLdNodes(input: unknown, depth = 0): Array<Record<string, unknown>> {
  if (!input || depth > 5) return []
  if (Array.isArray(input)) {
    return input.flatMap((entry) => flattenJsonLdNodes(entry, depth + 1))
  }
  if (typeof input !== 'object') return []
  const record = input as Record<string, unknown>
  const nodes: Array<Record<string, unknown>> = [record]
  if (Array.isArray(record['@graph'])) {
    for (const child of record['@graph']) {
      nodes.push(...flattenJsonLdNodes(child, depth + 1))
    }
  }
  return nodes
}

function readJsonLdTypes(rawType: unknown): string[] {
  if (typeof rawType === 'string') return [rawType.trim()]
  if (Array.isArray(rawType)) {
    return rawType.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
  }
  return []
}

function readJsonLdString(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value)) {
    const first = value.find((item) => typeof item === 'string' && item.trim().length > 0)
    return typeof first === 'string' ? first.trim() : ''
  }
  if (value && typeof value === 'object' && typeof (value as Record<string, unknown>).name === 'string') {
    return String((value as Record<string, unknown>).name).trim()
  }
  return ''
}

function mapJsonLdTypeToHint(types: readonly string[]): string {
  const joined = types.join(' ').toLowerCase()
  if (/scholarlyarticle/.test(joined)) return 'paper'
  if (/techarticle|apidocumentation/.test(joined)) return 'documentation'
  if (/videoobject/.test(joined)) return 'video'
  if (/product/.test(joined)) return 'product'
  if (/discussionforumposting|qapage/.test(joined)) return 'forum'
  if (/article|blogposting|newsarticle/.test(joined)) return 'article'
  return ''
}

function buildMainTextExcerpt(text: string, limit: number): string {
  const normalized = cleanText(text)
  const effectiveLimit = Math.max(1200, Math.min(Number(limit) || MAIN_TEXT_LIMIT, 10000))
  if (normalized.length <= Math.min(effectiveLimit, MAIN_TEXT_SHORT_LIMIT)) {
    return normalized
  }

  const paragraphs = normalized
    .split(/\n{2,}|(?<=[。！？.!?])\s+/g)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length >= 40)
  if (paragraphs.length >= 8) {
    const budget = effectiveLimit
    const head = takeParagraphs(paragraphs.slice(0, 6), Math.round(budget * 0.45))
    const middleStart = Math.max(0, Math.floor(paragraphs.length / 2) - 2)
    const middle = takeParagraphs(paragraphs.slice(middleStart, middleStart + 5), Math.round(budget * 0.25))
    const tail = takeParagraphs(paragraphs.slice(-5), Math.round(budget * 0.25))
    return truncateCleanText(
      [head, middle ? `[中段摘录]\n${middle}` : '', tail ? `[结尾摘录]\n${tail}` : '']
        .filter(Boolean)
        .join('\n\n'),
      budget
    )
  }

  const headLength = Math.round(effectiveLimit * 0.5)
  const middleLength = Math.round(effectiveLimit * 0.25)
  const tailLength = Math.round(effectiveLimit * 0.2)
  const middleStart = Math.max(0, Math.floor(normalized.length / 2) - Math.floor(middleLength / 2))
  return [
    normalized.slice(0, headLength),
    `[中段摘录]\n${normalized.slice(middleStart, middleStart + middleLength)}`,
    `[结尾摘录]\n${normalized.slice(Math.max(0, normalized.length - tailLength))}`
  ].join('\n\n')
}

function takeParagraphs(paragraphs: string[], limit: number): string {
  const chunks = []
  let length = 0
  for (const paragraph of paragraphs) {
    if (length + paragraph.length > limit && chunks.length) {
      break
    }
    chunks.push(paragraph)
    length += paragraph.length
  }

  return chunks.join('\n\n')
}

function cleanMarkdownText(text: string): string {
  return cleanText(
    text
      .replace(/^URL Source:.*$/gim, '')
      .replace(/^Markdown Content:\s*$/gim, '')
      .replace(/!\[[^\]]*]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/`{1,3}/g, '')
  )
}

function collectMarkdownHeadings(text: string): string[] {
  return normalizeTextList(
    String(text || '')
      .split('\n').flatMap(line => { const mappedResult = line.match(/^#{1,3}\s+(.+)$/)?.[1] || ''; return mappedResult ? [mappedResult] : [] }),
    MAX_HEADINGS,
    MAX_LIST_TEXT_LENGTH
  )
}

function matchLine(text: string, pattern: RegExp): string {
  return truncateCleanText(String(text || '').match(pattern)?.[1] || '', 280)
}

function normalizeTextList(values: unknown, limit: number, itemLimit: number): string[] {
  const source = Array.isArray(values) ? values : []
  const seen = new Set<string>()
  return source.flatMap((combineValue, combineIndex, combineArray) => { const combinedFlatValue = (value => { const mappedResult = truncateCleanText(value, itemLimit); return mappedResult ? [mappedResult] : [] })(combineValue); const combinedFlatItems = Array.isArray(combinedFlatValue) ? combinedFlatValue : [combinedFlatValue]; return combinedFlatItems.flatMap((combinedFlatItem) => ((value) => {
      const key = value.toLowerCase()
      if (seen.has(key)) {
        return false
      }
      seen.add(key)
      return true
    })(combinedFlatItem) ? [combinedFlatItem] : []) })
    .slice(0, limit)
}

function normalizeSourceContexts(values: unknown): PageContentSourceContext[] {
  const source = Array.isArray(values) ? values : []
  return source.flatMap((combineValue, combineIndex, combineArray) => { const combinedResult = ((value) => {
      const item = value && typeof value === 'object'
        ? value as Partial<PageContentSourceContext>
        : {}
      const mainText = cleanText(item.mainText || '')
      return {
        label: truncateCleanText(item.label, 48),
        title: truncateCleanText(item.title, 280),
        description: truncateCleanText(item.description, 420),
        headings: normalizeTextList(item.headings, MAX_HEADINGS, MAX_LIST_TEXT_LENGTH),
        mainText,
        contentType: truncateCleanText(item.contentType, 80),
        source: truncateCleanText(item.source, 80),
        extractionStatus: normalizeExtractionStatus(item.extractionStatus),
        contentLength: Number(item.contentLength) || mainText.length,
        warnings: normalizeTextList(item.warnings, 6, 160)
      }
    })(combineValue); return ((item) => Boolean(item.title || item.description || item.mainText || item.headings.length))(combinedResult) ? [combinedResult] : [] })
    .slice(0, 4)
}

function buildSourceContext(label: string, context: PageContentContext): PageContentSourceContext {
  const normalized = normalizePageContentContext(context)
  return {
    label,
    title: normalized.title,
    description: normalized.description,
    headings: normalized.headings,
    mainText: normalized.mainText,
    contentType: normalized.contentType,
    source: normalized.source,
    extractionStatus: normalized.extractionStatus,
    contentLength: normalized.contentLength || normalized.mainText.length,
    warnings: normalized.warnings
  }
}

function chooseCombinedContentType(primary: unknown, fallback: unknown): string {
  const primaryType = truncateCleanText(primary, 80)
  const fallbackType = truncateCleanText(fallback, 80)
  if (primaryType && primaryType !== 'limited_page') {
    return primaryType
  }
  return fallbackType || primaryType
}

function normalizeExtractionStatus(value: unknown): PageExtractionStatus {
  const normalized = String(value || '').trim()
  if (['ok', 'limited', 'fallback', 'remote', 'combined', 'failed'].includes(normalized)) {
    return normalized as PageExtractionStatus
  }
  return 'fallback'
}

function resolveUrl(value: string, baseUrl: string): string {
  try {
    return new URL(value, baseUrl || undefined).href
  } catch {
    return String(value || '').trim()
  }
}

function parseUrlSafely(url: unknown): URL | null {
  try {
    return new URL(String(url || ''))
  } catch {
    return null
  }
}

function isDocumentationHost(hostname: string): boolean {
  return (
    hostname.includes('docs.') ||
    hostname.includes('developer.') ||
    hostname.endsWith('.readthedocs.io') ||
    hostname === 'developer.mozilla.org' ||
    hostname === 'docs.github.com' ||
    hostname === 'learn.microsoft.com'
  )
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '未知错误'
}

function truncateCleanText(value: unknown, limit = 280): string {
  const text = cleanText(value)
  if (text.length <= limit) {
    return text
  }

  return `${text.slice(0, Math.max(0, limit - 1)).trim()}…`
}

function cleanText(value: unknown): string {
  return String(value || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/\n\s+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
