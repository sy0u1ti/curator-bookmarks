export type TitleCleanRuleTag =
  | 'unread-prefix'
  | 'site-suffix'
  | 'custom-suffix'
  | 'whitespace'

export interface TitleCleanOptions {
  stripUnreadPrefix: boolean
  stripSiteSuffix: boolean
  normalizeWhitespace: boolean
  customSuffixes: string[]
}

export interface CleanTitleResult {
  originalTitle: string
  cleanedTitle: string
  changed: boolean
  appliedRules: TitleCleanRuleTag[]
}

export interface TitleCleanerItem {
  bookmarkId: string
  parentId: string
  folderPath: string
  url: string
  originalTitle: string
  cleanedTitle: string
  appliedRules: TitleCleanRuleTag[]
}

export type TitleCleanerRuleCounts = Record<TitleCleanRuleTag, number>

export interface TitleCleanerScanResult {
  items: TitleCleanerItem[]
  totalScanned: number
  ruleCounts: TitleCleanerRuleCounts
  folders: string[]
}

export const MIN_CLEANED_TITLE_CHARS = 2

export const DEFAULT_TITLE_CLEAN_OPTIONS: TitleCleanOptions = {
  stripUnreadPrefix: true,
  stripSiteSuffix: true,
  normalizeWhitespace: true,
  customSuffixes: []
}

const BOOKMARK_ROOT_ID = '0'
const MAX_STRIP_ITERATIONS = 12

const INVISIBLE_CONTROL_CHARS_PATTERN = /[\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]+/g
const WHITESPACE_NORMALIZE_PATTERN = /[\r\n\t\v\f\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+/g
const COLLAPSE_SPACES_PATTERN = / {2,}/g

const UNREAD_BADGE_INNER =
  '(?:\\d+\\+?\\s*(?:条\\s*(?:新\\s*)?(?:未读|消息|通知|私信|提醒|回复|动态)|未读(?:消息|通知)?|新消息|消息|通知|unread(?:\\s+(?:messages?|notifications?))?|new\\s+(?:messages?|notifications?)|messages?|notifications?)|\\d{1,3}\\+?|\\d{4,}\\+)'

const LEADING_UNREAD_PREFIX_PATTERN = new RegExp(
  `^(?:\\(\\s*${UNREAD_BADGE_INNER}\\s*\\)|（\\s*${UNREAD_BADGE_INNER}\\s*）|\\[\\s*${UNREAD_BADGE_INNER}\\s*\\]|【\\s*${UNREAD_BADGE_INNER}\\s*】)\\s*`,
  'i'
)

const CJK_SITE_SUFFIXES: readonly string[] = [
  '知乎 - 有问题，就会有答案',
  '维基百科，自由的百科全书',
  '腾讯云开发者社区-腾讯云',
  '阿里云开发者社区-阿里云',
  '哔哩哔哩_bilibili',
  'SegmentFault 思否',
  '腾讯云开发者社区',
  '阿里云开发者社区',
  '有问题，就会有答案',
  '微信公众平台',
  '飞书云文档',
  'CSDN博客',
  '哔哩哔哩',
  '稀土掘金',
  '开源中国',
  '维基百科',
  '百度百科',
  '百度文库',
  '博客园',
  '小红书',
  '少数派',
  '知乎',
  '掘金',
  '简书',
  '思否',
  '豆瓣',
  '语雀'
]

const SPACED_ENGLISH_SITE_SUFFIXES: readonly string[] = [
  'Stack Overflow',
  'MDN Web Docs',
  'Hacker News',
  'Wikipedia',
  'bilibili',
  'YouTube',
  'OSCHINA',
  'Twitter',
  'Medium',
  'Notion',
  'Reddit',
  'InfoQ',
  'CSDN',
  'V2EX',
  'MDN'
]

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

interface BuiltinSiteSuffixRule {
  suffixLength: number
  pattern: RegExp
  separators: ReadonlySet<string>
  requireSurroundingSpaces: boolean
}

interface CompiledCustomSuffixRule {
  suffixLength: number
  pattern: RegExp
}

const COMMON_SEPARATORS: ReadonlySet<string> = new Set(['-', '|', '_', '—', '–', '·'])
const UNDERSCORE_SEPARATOR: ReadonlySet<string> = new Set(['_'])
const GITHUB_SEPARATORS: ReadonlySet<string> = new Set(['-', '·'])
const SLASH_SEPARATOR: ReadonlySet<string> = new Set(['/'])

function createAnchoredSuffixPattern(suffix: string, caseSensitive = false): RegExp {
  return new RegExp(`${escapeRegExp(suffix)}$`, caseSensitive ? '' : 'i')
}

function createBuiltinSiteSuffixRule(
  suffix: string,
  separators: ReadonlySet<string>,
  requireSurroundingSpaces: boolean,
  caseSensitive = false
): BuiltinSiteSuffixRule {
  return {
    suffixLength: suffix.length,
    pattern: createAnchoredSuffixPattern(suffix, caseSensitive),
    separators,
    requireSurroundingSpaces
  }
}

const BUILTIN_SITE_SUFFIX_RULES: readonly BuiltinSiteSuffixRule[] = [
  ...CJK_SITE_SUFFIXES.map((suffix) =>
    createBuiltinSiteSuffixRule(suffix, COMMON_SEPARATORS, false)
  ),
  createBuiltinSiteSuffixRule('bilibili', UNDERSCORE_SEPARATOR, false),
  ...SPACED_ENGLISH_SITE_SUFFIXES.map((suffix) =>
    createBuiltinSiteSuffixRule(suffix, COMMON_SEPARATORS, true)
  ),
  createBuiltinSiteSuffixRule('GitHub', GITHUB_SEPARATORS, true),
  createBuiltinSiteSuffixRule('X', SLASH_SEPARATOR, true, true),
  createBuiltinSiteSuffixRule('Twitter', SLASH_SEPARATOR, true)
]

function isWhitespaceCode(charCode: number): boolean {
  return (
    charCode === 0x20 ||
    (charCode >= 0x09 && charCode <= 0x0d) ||
    charCode === 0xa0 ||
    charCode === 0x1680 ||
    (charCode >= 0x2000 && charCode <= 0x200a) ||
    charCode === 0x2028 ||
    charCode === 0x2029 ||
    charCode === 0x202f ||
    charCode === 0x205f ||
    charCode === 0x3000 ||
    charCode === 0xfeff
  )
}

function scanBackWhitespace(text: string, fromIndex: number): number {
  let cursor = fromIndex
  while (cursor > 0 && isWhitespaceCode(text.charCodeAt(cursor - 1))) {
    cursor -= 1
  }
  return cursor
}

function trimEndLinear(text: string): string {
  const endIndex = scanBackWhitespace(text, text.length)
  return endIndex === text.length ? text : text.slice(0, endIndex)
}

function matchTrailingSuffixIndex(
  trimmedEnd: string,
  suffixLength: number,
  pattern: RegExp
): number {
  if (suffixLength === 0 || trimmedEnd.length < suffixLength) {
    return -1
  }
  const tailStart = trimmedEnd.length - suffixLength
  const tailMatch = pattern.exec(trimmedEnd.slice(tailStart))
  if (!tailMatch) {
    return -1
  }
  return tailStart + tailMatch.index
}

function compileCustomSuffixRules(customSuffixes: readonly string[]): CompiledCustomSuffixRule[] {
  return customSuffixes
    .slice()
    .sort((leftSuffix, rightSuffix) => rightSuffix.length - leftSuffix.length)
    .map((suffix) => ({
      suffixLength: suffix.length,
      pattern: createAnchoredSuffixPattern(suffix)
    }))
}

function countNonWhitespaceChars(text: string): number {
  return Array.from(text.replace(/\s+/g, '')).length
}

function normalizeWhitespaceText(text: string): string {
  return text
    .replace(INVISIBLE_CONTROL_CHARS_PATTERN, '')
    .replace(WHITESPACE_NORMALIZE_PATTERN, ' ')
    .replace(COLLAPSE_SPACES_PATTERN, ' ')
    .trim()
}

function normalizeOptions(options?: Partial<TitleCleanOptions>): TitleCleanOptions {
  const customSuffixes = Array.isArray(options?.customSuffixes)
    ? deduplicateSuffixes(options.customSuffixes)
    : DEFAULT_TITLE_CLEAN_OPTIONS.customSuffixes

  return {
    stripUnreadPrefix:
      options?.stripUnreadPrefix ?? DEFAULT_TITLE_CLEAN_OPTIONS.stripUnreadPrefix,
    stripSiteSuffix:
      options?.stripSiteSuffix ?? DEFAULT_TITLE_CLEAN_OPTIONS.stripSiteSuffix,
    normalizeWhitespace:
      options?.normalizeWhitespace ?? DEFAULT_TITLE_CLEAN_OPTIONS.normalizeWhitespace,
    customSuffixes
  }
}

function deduplicateSuffixes(entries: readonly string[]): string[] {
  const seen = new Set<string>()
  const normalized: string[] = []
  for (const entry of entries) {
    if (typeof entry !== 'string') {
      continue
    }
    const trimmed = entry.trim()
    if (!trimmed) {
      continue
    }
    const lowered = trimmed.toLowerCase()
    if (seen.has(lowered)) {
      continue
    }
    seen.add(lowered)
    normalized.push(trimmed)
  }
  return normalized
}

export function parseCustomSuffixLines(raw: string): string[] {
  if (typeof raw !== 'string' || !raw.trim()) {
    return []
  }
  return deduplicateSuffixes(raw.split(/[\r\n,，]+/))
}

function stripOneBuiltinSiteSuffix(candidate: string): string | null {
  const trimmedEnd = trimEndLinear(candidate)
  if (!trimmedEnd) {
    return null
  }
  for (const rule of BUILTIN_SITE_SUFFIX_RULES) {
    const suffixStart = matchTrailingSuffixIndex(trimmedEnd, rule.suffixLength, rule.pattern)
    if (suffixStart < 0) {
      continue
    }
    const afterSeparatorEnd = scanBackWhitespace(trimmedEnd, suffixStart)
    if (rule.requireSurroundingSpaces && afterSeparatorEnd === suffixStart) {
      continue
    }
    if (afterSeparatorEnd === 0) {
      continue
    }
    const separatorChar = trimmedEnd[afterSeparatorEnd - 1]
    if (!rule.separators.has(separatorChar)) {
      continue
    }
    const beforeSeparatorEnd = scanBackWhitespace(trimmedEnd, afterSeparatorEnd - 1)
    if (rule.requireSurroundingSpaces && beforeSeparatorEnd === afterSeparatorEnd - 1) {
      continue
    }
    const nextCandidate = trimmedEnd.slice(0, beforeSeparatorEnd)
    if (countNonWhitespaceChars(nextCandidate) >= MIN_CLEANED_TITLE_CHARS) {
      return nextCandidate
    }
  }
  return null
}

function stripOneCustomSuffix(
  candidate: string,
  compiledCustomSuffixes: readonly CompiledCustomSuffixRule[]
): string | null {
  const trimmedEnd = trimEndLinear(candidate)
  if (!trimmedEnd) {
    return null
  }
  for (const rule of compiledCustomSuffixes) {
    const suffixStart = matchTrailingSuffixIndex(trimmedEnd, rule.suffixLength, rule.pattern)
    if (suffixStart < 0) {
      continue
    }
    const afterSeparatorEnd = scanBackWhitespace(trimmedEnd, suffixStart)
    let prefixEnd = afterSeparatorEnd
    if (prefixEnd > 0 && COMMON_SEPARATORS.has(trimmedEnd[prefixEnd - 1])) {
      prefixEnd = scanBackWhitespace(trimmedEnd, prefixEnd - 1)
    }
    const nextCandidate = trimmedEnd.slice(0, prefixEnd)
    if (
      nextCandidate !== candidate &&
      countNonWhitespaceChars(nextCandidate) >= MIN_CLEANED_TITLE_CHARS
    ) {
      return nextCandidate
    }
  }
  return null
}

export function cleanBookmarkTitle(
  title: string,
  options?: Partial<TitleCleanOptions>
): CleanTitleResult {
  const resolvedOptions = normalizeOptions(options)
  const compiledCustomSuffixes = compileCustomSuffixRules(resolvedOptions.customSuffixes)
  return cleanBookmarkTitleWithCompiled(title, resolvedOptions, compiledCustomSuffixes)
}

function cleanBookmarkTitleWithCompiled(
  title: string,
  resolvedOptions: TitleCleanOptions,
  compiledCustomSuffixes: readonly CompiledCustomSuffixRule[]
): CleanTitleResult {
  const originalTitle = typeof title === 'string' ? title : ''
  if (!originalTitle) {
    return {
      originalTitle,
      cleanedTitle: originalTitle,
      changed: false,
      appliedRules: []
    }
  }

  const appliedRuleSet = new Set<TitleCleanRuleTag>()
  let workingTitle = originalTitle

  if (resolvedOptions.normalizeWhitespace) {
    const normalizedTitle = normalizeWhitespaceText(workingTitle)
    if (normalizedTitle !== workingTitle) {
      workingTitle = normalizedTitle
      appliedRuleSet.add('whitespace')
    }
  }

  if (resolvedOptions.stripUnreadPrefix) {
    let unreadCandidate = workingTitle
    let strippedUnread = false
    for (let iteration = 0; iteration < MAX_STRIP_ITERATIONS; iteration += 1) {
      const match = LEADING_UNREAD_PREFIX_PATTERN.exec(unreadCandidate)
      if (!match || match[0].length === 0) {
        break
      }
      unreadCandidate = unreadCandidate.slice(match[0].length)
      strippedUnread = true
    }

    if (strippedUnread) {
      if (countNonWhitespaceChars(unreadCandidate) < MIN_CLEANED_TITLE_CHARS) {
        return {
          originalTitle,
          cleanedTitle: originalTitle,
          changed: false,
          appliedRules: []
        }
      }
      workingTitle = unreadCandidate
      appliedRuleSet.add('unread-prefix')
    }
  }

  if (resolvedOptions.stripSiteSuffix || compiledCustomSuffixes.length > 0) {
    for (let iteration = 0; iteration < MAX_STRIP_ITERATIONS; iteration += 1) {
      let matchedInPass = false

      if (resolvedOptions.stripSiteSuffix) {
        const afterSiteSuffix = stripOneBuiltinSiteSuffix(workingTitle)
        if (afterSiteSuffix !== null && afterSiteSuffix !== workingTitle) {
          workingTitle = afterSiteSuffix
          appliedRuleSet.add('site-suffix')
          matchedInPass = true
        }
      }

      if (!matchedInPass && compiledCustomSuffixes.length > 0) {
        const afterCustomSuffix = stripOneCustomSuffix(workingTitle, compiledCustomSuffixes)
        if (afterCustomSuffix !== null && afterCustomSuffix !== workingTitle) {
          workingTitle = afterCustomSuffix
          appliedRuleSet.add('custom-suffix')
          matchedInPass = true
        }
      }

      if (!matchedInPass) {
        break
      }
    }
  }

  if (resolvedOptions.normalizeWhitespace) {
    const postNormalizedTitle = normalizeWhitespaceText(workingTitle)
    if (postNormalizedTitle !== workingTitle) {
      workingTitle = postNormalizedTitle
      appliedRuleSet.add('whitespace')
    }
  }

  if (
    workingTitle === originalTitle ||
    countNonWhitespaceChars(workingTitle) < MIN_CLEANED_TITLE_CHARS
  ) {
    return {
      originalTitle,
      cleanedTitle: originalTitle,
      changed: false,
      appliedRules: []
    }
  }

  return {
    originalTitle,
    cleanedTitle: workingTitle,
    changed: true,
    appliedRules: Array.from(appliedRuleSet)
  }
}

export function scanBookmarksForNoisyTitles(
  tree: chrome.bookmarks.BookmarkTreeNode[],
  options?: Partial<TitleCleanOptions>
): TitleCleanerScanResult {
  const resolvedOptions = normalizeOptions(options)
  const compiledCustomSuffixes = compileCustomSuffixRules(resolvedOptions.customSuffixes)
  const items: TitleCleanerItem[] = []
  const folderSet = new Set<string>()
  const ruleCounts: TitleCleanerRuleCounts = {
    'unread-prefix': 0,
    'site-suffix': 0,
    'custom-suffix': 0,
    whitespace: 0
  }
  let totalScanned = 0

  function walkNodes(
    nodes: readonly chrome.bookmarks.BookmarkTreeNode[] | undefined,
    currentFolderPath: string,
    currentParentId: string
  ): void {
    if (!Array.isArray(nodes) || nodes.length === 0) {
      return
    }

    for (const node of nodes) {
      if (!node) {
        continue
      }
      const nodeId = String(node.id ?? '')
      const nodeUrl = typeof node.url === 'string' ? node.url.trim() : ''

      if (nodeUrl) {
        totalScanned += 1
        const rawTitle = typeof node.title === 'string' ? node.title : ''
        const cleanResult = cleanBookmarkTitleWithCompiled(
          rawTitle,
          resolvedOptions,
          compiledCustomSuffixes
        )
        if (cleanResult.changed) {
          items.push({
            bookmarkId: nodeId,
            parentId: String(node.parentId ?? currentParentId),
            folderPath: currentFolderPath,
            url: node.url as string,
            originalTitle: cleanResult.originalTitle,
            cleanedTitle: cleanResult.cleanedTitle,
            appliedRules: cleanResult.appliedRules
          })
          if (currentFolderPath) {
            folderSet.add(currentFolderPath)
          }
          for (const ruleTag of cleanResult.appliedRules) {
            ruleCounts[ruleTag] += 1
          }
        }
        continue
      }

      const isRoot = nodeId === BOOKMARK_ROOT_ID
      const folderTitle = typeof node.title === 'string' ? node.title.trim() : ''
      const nextFolderPath =
        !isRoot && folderTitle
          ? currentFolderPath
            ? `${currentFolderPath} / ${folderTitle}`
            : folderTitle
          : currentFolderPath

      walkNodes(node.children, nextFolderPath, nodeId)
    }
  }

  walkNodes(tree, '', BOOKMARK_ROOT_ID)

  const folders = Array.from(folderSet).sort((leftPath, rightPath) =>
    leftPath.localeCompare(rightPath, 'zh-Hans-CN')
  )

  return {
    items,
    totalScanned,
    ruleCounts,
    folders
  }
}
