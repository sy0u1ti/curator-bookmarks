import { parseBookmarkNotesBlocks } from './bookmark-highlights.js'
import { normalizeText, stripCommonUrlPrefix } from './text.js'
import {
  parseSearchCalendarDate,
  parseSearchDateExpression,
  searchDateBucket,
  type SearchDateRange
} from './search/date.js'

export type { SearchDateRange } from './search/date.js'
export type SearchChipKind = 'site' | 'url' | 'folder' | 'type' | 'tag' | 'has' | 'time' | 'exclude' | 'sort'
export type SearchHasFilter =
  | 'notes'
  | 'tags'
  | 'untagged'
  | 'open'
  | 'snapshot'
  | 'highlights'
  | 'reminder'
  | 'read-later'
  | 'duplicate'
  | 'broken'
export interface SearchTermGroup {
  /** The original concept; alternatives never replace another required group. */
  term: string
  alternatives: string[]
  literal: boolean
}

export interface ParsedSearchQuery {
  rawQuery: string
  textTerms: string[]
  literalTerms: string[]
  siteFilters: string[]
  urlFilters: string[]
  folderFilters: string[]
  typeFilters: string[]
  tagFilters: string[]
  hasFilters: SearchHasFilter[]
  excludedTerms: string[]
  excludedSiteFilters?: string[]
  excludedFolderFilters?: string[]
  excludedTagFilters?: string[]
  excludedHasFilters?: SearchHasFilter[]
  dateRange: SearchDateRange | null
  sort: 'relevance' | 'recent' | 'frequent'
  recencyHint: boolean
  termGroups?: SearchTermGroup[]
  chips: Array<{ kind: SearchChipKind; label: string; value: string }>
}

interface SearchQueryToken { value: string; rawValue: string; literal: boolean; start: number; end: number }
interface ChipSpanEdit { start: number; end: number; replacement: string }
type SearchOperatorKind = 'site' | 'url' | 'folder' | 'type' | 'tag' | 'has' | 'after' | 'before' | 'exclude' | 'sort'
const OPERATORS: Record<string, SearchOperatorKind> = {
  site: 'site', domain: 'site', 站点: 'site', 域名: 'site', url: 'url',
  in: 'folder', folder: 'folder', path: 'folder', 文件夹: 'folder', 目录: 'folder', 路径: 'folder',
  type: 'type', kind: 'type', 类型: 'type', 类别: 'type',
  tag: 'tag', tags: 'tag', 标签: 'tag',
  has: 'has', is: 'has', 包含: 'has', 状态: 'has',
  after: 'after', since: 'after', 晚于: 'after', 之后: 'after',
  before: 'before', until: 'before', 早于: 'before', 之前: 'before',
  exclude: 'exclude', 排除: 'exclude', sort: 'sort', 排序: 'sort'
}
const HAS_FILTER_ALIASES: Record<string, SearchHasFilter> = {
  notes: 'notes',
  note: 'notes',
  笔记: 'notes',
  备注: 'notes',
  tags: 'tags',
  tag: 'tags',
  tagged: 'tags',
  标签: 'tags',
  已标记: 'tags',
  有标签: 'tags',
  untagged: 'untagged',
  notag: 'untagged',
  notags: 'untagged',
  无标签: 'untagged',
  未标记: 'untagged',
  未打标签: 'untagged',
  open: 'open',
  opened: 'open',
  已打开: 'open',
  打开: 'open',
  snapshot: 'snapshot',
  snapshots: 'snapshot',
  copy: 'snapshot',
  permanent: 'snapshot',
  快照: 'snapshot',
  离线快照: 'snapshot',
  有快照: 'snapshot',
  highlights: 'highlights',
  highlight: 'highlights',
  clips: 'highlights',
  clip: 'highlights',
  摘录: 'highlights',
  划词: 'highlights',
  划词摘录: 'highlights',
  有摘录: 'highlights',
  金句: 'highlights',
  reminder: 'reminder',
  reminders: 'reminder',
  remind: 'reminder',
  提醒: 'reminder',
  定时提醒: 'reminder',
  有提醒: 'reminder',
  duplicate: 'duplicate',
  duplicates: 'duplicate',
  dup: 'duplicate',
  dups: 'duplicate',
  重复: 'duplicate',
  重复项: 'duplicate',
  重复书签: 'duplicate',
  'read-later': 'read-later',
  readlater: 'read-later',
  reading: 'read-later',
  稍后阅读: 'read-later',
  待读: 'read-later',
  broken: 'broken',
  dead: 'broken',
  invalid: 'broken',
  failed: 'broken',
  失效: 'broken',
  死链: 'broken',
  失效链接: 'broken',
  坏链: 'broken'
}
const HAS_FILTER_LABELS: Record<SearchHasFilter, string> = {
  notes: '有笔记',
  tags: '有标签',
  untagged: '未打标签',
  open: '已打开',
  snapshot: '有快照',
  highlights: '有摘录',
  reminder: '有提醒',
  'read-later': '稍后阅读',
  duplicate: '重复项',
  broken: '失效链接'
}
const RELATIVE_TIME_UNIT_LABELS: Record<'h' | 'd' | 'w' | 'm' | 'y', string> = {
  h: '小时',
  d: '天',
  w: '周',
  m: '个月',
  y: '年'
}
const EXCLUDE_COMMANDS = new Set(['排除', '不要', '过滤掉', '剔除', '去掉', 'exclude', 'excluding'])
const RECENT_TERMS = new Set(['recent', 'newest', 'latest', '最近', '新近', '最近优先'])
const REQUEST_PREFIX = /^(?:(?:(?:请|麻烦)\s*(?:帮我|帮忙)?|帮我|帮忙)\s*(?:找一下|找找|查一下|查找|搜索|看看|找)\s*|(?:找一下|找找|查一下)\s*|(?:搜索|查找)\s+|please\s+(?:find|search|show)\s+(?:me\s+)?|(?:find|show)\s+me\s+)/i

function parseSearchQueryCore(
  query: unknown,
  now: number,
  preserveOriginalSpans: boolean
): { parsed: ParsedSearchQuery; chipEdits: Map<string, ChipSpanEdit[]> } {
  const rawString = typeof query === 'string' ? query : String(query || '')
  const rawQuery = normalizeText(stripCommonUrlPrefix(query))
  const source = preserveOriginalSpans ? rawString : stripCommonUrlPrefix(query).replace(/\s+/g, ' ').trim()
  let startOffset = 0
  let request = false
  if (preserveOriginalSpans) {
    const leading = /^\s*/.exec(source)?.[0].length ?? 0
    const trimmed = source.slice(leading)
    const reqMatch = REQUEST_PREFIX.exec(trimmed)
    if (reqMatch) {
      request = true
      startOffset = leading + reqMatch[0].length
    } else if (/^找(?=上周|本周|昨天|今天|去年)/.test(trimmed)) {
      request = true
      startOffset = leading + 1
    } else {
      startOffset = leading
    }
  } else {
    const stripped = source.replace(REQUEST_PREFIX, '')
    request = stripped !== source || /^找(?=上周|本周|昨天|今天|去年)/.test(stripped)
    startOffset = source.length - stripped.length + (request && stripped.startsWith('找') ? 1 : 0)
  }
  const tokens = tokenizeSearchQuery(source, startOffset)
  const parsed: ParsedSearchQuery = {
    rawQuery, textTerms: [], literalTerms: [], siteFilters: [], urlFilters: [], folderFilters: [],
    typeFilters: [], tagFilters: [], hasFilters: [], excludedTerms: [],
    excludedSiteFilters: [], excludedFolderFilters: [], excludedTagFilters: [], excludedHasFilters: [], dateRange: null,
    sort: 'relevance', recencyHint: false, chips: []
  }
  const chipEdits = new Map<string, ChipSpanEdit[]>()
  const recordChipEdit = (key: string, start: number, end: number, replacement = '') => {
    if (!preserveOriginalSpans) return
    const list = chipEdits.get(key) || []
    list.push({ start, end, replacement })
    chipEdits.set(key, list)
  }
  const recordTagEdits = (prefixKey: 'tag' | 'exclude:tag', start: number, end: number, opPrefix: string, tags: string[]) => {
    if (!preserveOriginalSpans) return
    const uniqueTags = [...new Set(tags)]
    if (uniqueTags.length <= 1) {
      if (uniqueTags[0]) recordChipEdit(`${prefixKey}:${uniqueTags[0]}`, start, end)
      return
    }
    for (const tag of uniqueTags) {
      const rest = uniqueTags.filter(item => item !== tag)
      const replacement = rest.length ? `${opPrefix}${rest.map(v => /\s/.test(v) ? `"${v}"` : v).join(',')}` : ''
      recordChipEdit(`${prefixKey}:${tag}`, start, end, replacement)
    }
  }
  const dates: SearchDateRange[] = []
  const groups: SearchTermGroup[] = []
  let previousWasTerm = false
  let pendingOr = false
  let usedOr = false
  const flushPendingOr = () => {
    if (!pendingOr) return
    pendingOr = false
    groups.push({ term: 'or', alternatives: ['or'], literal: false })
  }
  const pushTermEntry = (values: string[], literal: boolean) => {
    if (!values.length) return
    if (pendingOr && groups.length > 0) {
      const previous = groups[groups.length - 1]
      const alternative = literal ? values[0] : values.join(' ')
      if (alternative && !previous.alternatives.includes(alternative)) {
        previous.alternatives.push(alternative)
      }
      previous.literal = previous.literal && literal
      pendingOr = false
      previousWasTerm = true
      usedOr = true
      return
    }
    for (const value of values) {
      groups.push({ term: value, alternatives: [value], literal })
    }
    previousWasTerm = true
  }
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    if (token.literal) {
      pushTermEntry([token.value], true)
      continue
    }
    if (token.rawValue === 'OR' && previousWasTerm && !pendingOr) {
      pendingOr = true
      previousWasTerm = false
      continue
    }
    if (token.value.startsWith('#') && token.value.length > 1) {
      const hashTag = normalizeFilterValue(token.value.replace(/^#+/, ''))
      if (hashTag && !/[:：]/.test(hashTag)) {
        flushPendingOr()
        parsed.tagFilters.push(hashTag)
        recordChipEdit(`tag:${hashTag}`, token.start, token.end)
        previousWasTerm = false
        continue
      }
    }
    const operator = /^([^:：]+)[:：](.*)$/.exec(token.value)
    const kind = operator && Object.hasOwn(OPERATORS, operator[1]) ? OPERATORS[operator[1]] : undefined
    if (kind) {
      let value = operator![2]
      let consumedNext = false
      if (!value && tokens[index + 1] && !/^\w+[:：]/.test(tokens[index + 1].value)) {
        value = tokens[index + 1].value
        consumedNext = true
      }
      value = normalizeFilterValue(value)
      const spanEnd = consumedNext ? tokens[index + 1].end : token.end
      if (value && applyOperator(parsed, dates, kind, value, now)) {
        if (kind === 'tag') {
          const tags = value.split(/[,，]+/).map(entry => normalizeFilterValue(entry.replace(/^#+/, ''))).filter(Boolean)
          recordTagEdits('tag', token.start, spanEnd, `${operator![1]}:`, tags)
        } else if (kind === 'has') {
          const normalized = HAS_FILTER_ALIASES[value.replace(/\s+/g, '')]
          if (normalized) recordChipEdit(`has:${normalized}`, token.start, spanEnd)
        } else if (kind === 'after' || kind === 'before') {
          recordChipEdit('time:__date__', token.start, spanEnd)
        } else if (kind === 'sort') {
          recordChipEdit('sort:__sort__', token.start, spanEnd)
        } else if (kind === 'exclude') {
          recordChipEdit(`exclude:${value}`, token.start, spanEnd)
        } else {
          recordChipEdit(`${kind}:${value}`, token.start, spanEnd)
        }
        flushPendingOr()
        if (consumedNext) index++
        previousWasTerm = false
        continue
      }
    }
    if (token.value.startsWith('-') && token.value.length > 1) {
      if (token.value.startsWith('-#') && token.value.length > 2) {
        const negHashTag = normalizeFilterValue(token.value.slice(2).replace(/^#+/, ''))
        if (negHashTag && !/[:：]/.test(negHashTag)) {
          flushPendingOr()
          parsed.excludedTagFilters = parsed.excludedTagFilters || []
          parsed.excludedTagFilters.push(negHashTag)
          recordChipEdit(`exclude:tag:${negHashTag}`, token.start, token.end)
          previousWasTerm = false
          continue
        }
      }
      const negatedOperator = /^-([^:：]+)[:：](.*)$/.exec(token.value)
      const negatedKind =
        negatedOperator && Object.hasOwn(OPERATORS, negatedOperator[1])
          ? OPERATORS[negatedOperator[1]]
          : undefined
      if (negatedKind === 'site' || negatedKind === 'folder' || negatedKind === 'tag' || negatedKind === 'has') {
        let negatedValue = negatedOperator![2]
        let consumedNext = false
        if (!negatedValue && tokens[index + 1] && !/^-?\w+[:：]/.test(tokens[index + 1].value)) {
          negatedValue = tokens[index + 1].value
          consumedNext = true
        }
        negatedValue = normalizeFilterValue(negatedValue)
        const spanEnd = consumedNext ? tokens[index + 1].end : token.end
        if (negatedValue && applyNegatedOperator(parsed, negatedKind, negatedValue)) {
          if (negatedKind === 'tag') {
            const tags = negatedValue.split(/[,，]+/).map(entry => normalizeFilterValue(entry.replace(/^#+/, ''))).filter(Boolean)
            recordTagEdits('exclude:tag', token.start, spanEnd, `-${negatedOperator![1]}:`, tags)
          } else if (negatedKind === 'has') {
            const normalized = HAS_FILTER_ALIASES[negatedValue.replace(/\s+/g, '')]
            if (normalized) recordChipEdit(`exclude:has:${normalized}`, token.start, spanEnd)
          } else {
            recordChipEdit(`exclude:${negatedKind}:${negatedValue}`, token.start, spanEnd)
          }
          flushPendingOr()
          if (consumedNext) index++
          previousWasTerm = false
          continue
        }
      }
      flushPendingOr()
      const excludedTerm = normalizeFilterValue(token.value.slice(1))
      parsed.excludedTerms.push(excludedTerm)
      recordChipEdit(`exclude:${excludedTerm}`, token.start, token.end)
      previousWasTerm = false
      continue
    }
    // Standalone commands are explicit. Never infer negation from no-code,
    // not found, 过滤器 or 排除法, nor from a substring inside a product name.
    if (EXCLUDE_COMMANDS.has(token.value) && tokens[index + 1]) {
      flushPendingOr()
      const nextTok = tokens[++index]
      const excludedTerm = normalizeFilterValue(nextTok.value)
      parsed.excludedTerms.push(excludedTerm)
      recordChipEdit(`exclude:${excludedTerm}`, token.start, nextTok.end)
      previousWasTerm = false
      continue
    }
    if (request && /^(?:不要|过滤掉)(.+)$/.test(token.value)) {
      flushPendingOr()
      const excludedTerm = normalizeFilterValue(token.value.replace(/^(?:不要|过滤掉)/, ''))
      parsed.excludedTerms.push(excludedTerm)
      recordChipEdit(`exclude:${excludedTerm}`, token.start, token.end)
      previousWasTerm = false
      continue
    }
    let matchedTime = false
    for (let count = Math.min(3, tokens.length - index); count >= 1; count--) {
      const parts = tokens.slice(index, index + count)
      if (parts.some(part => part.literal || /[:：]/.test(part.value))) continue
      let value = parts.map(part => part.value).join(' ')
      // Request scaffolding is only stripped beside a complete time expression.
      if (request) value = value.replace(/(?:收藏|保存|添加)?的?(?:那个|这个)?$/, '')
      const range = parseSearchDateExpression(value, now)
      if (!range) continue
      flushPendingOr()
      dates.push(range)
      recordChipEdit('time:__date__', parts[0].start, parts[parts.length - 1].end)
      index += count - 1
      matchedTime = true
      previousWasTerm = false
      break
    }
    if (matchedTime) continue
    if (RECENT_TERMS.has(token.value)) {
      flushPendingOr()
      parsed.recencyHint = true
      recordChipEdit('sort:recent-preference', token.start, token.end)
      previousWasTerm = false
      continue
    }
    if (request && /^(?:收藏的|保存的|添加的|那个|这个|一些|一个|书签|链接|saved|bookmarks?)$/.test(token.value)) {
      flushPendingOr()
      previousWasTerm = false
      continue
    }
    const splitValues = token.value.normalize('NFKC')
      .replace(/([a-z0-9])([\u3400-\u9fff])/gi, '$1 $2')
      .replace(/([\u3400-\u9fff])([a-z0-9])/gi, '$1 $2')
      .split(/\s+/).filter(Boolean)
    pushTermEntry(splitValues, false)
  }
  flushPendingOr()
  const normalizedGroups = groups
    .map((group) => ({
      term: group.term,
      alternatives: [...new Set(group.alternatives.filter(Boolean))],
      literal: group.literal
    }))
    .filter((group) => group.term && group.alternatives.length > 0)
  for (const group of normalizedGroups) {
    parsed.textTerms.push(group.term)
    if (group.literal && group.alternatives.length === 1) {
      parsed.literalTerms.push(group.term)
    }
  }
  if (usedOr && normalizedGroups.some((group) => group.alternatives.length > 1)) {
    parsed.termGroups = normalizedGroups
  }
  for (const key of ['textTerms', 'literalTerms', 'siteFilters', 'urlFilters', 'folderFilters', 'typeFilters', 'tagFilters', 'excludedTerms'] as const) {
    parsed[key] = [...new Set(parsed[key].filter(Boolean))]
  }
  parsed.hasFilters = [...new Set(parsed.hasFilters)]
  parsed.excludedSiteFilters = [...new Set((parsed.excludedSiteFilters || []).filter(Boolean))]
  parsed.excludedFolderFilters = [...new Set((parsed.excludedFolderFilters || []).filter(Boolean))]
  parsed.excludedTagFilters = [...new Set((parsed.excludedTagFilters || []).filter(Boolean))]
  parsed.excludedHasFilters = [...new Set(parsed.excludedHasFilters || [])]
  if (dates.length) {
    parsed.dateRange = {
      from: Math.max(...dates.map(date => date.from)), to: Math.min(...dates.map(date => date.to)),
      label: [...new Set(dates.map(date => date.label))].join(' ∩ ')
    }
  }
  parsed.chips = buildSearchQueryChips(parsed)
  return { parsed, chipEdits }
}

/** One grammar is shared by local search, semantic plans, chips and pinyin readiness. */
export function parseSearchQuery(query: unknown, now = Date.now()): ParsedSearchQuery {
  return parseSearchQueryCore(query, now, false).parsed
}

export function removeSearchChipFromQuery(query: string, chipIndex: number, now = Date.now()): string {
  const rawString = String(query || '')
  if (!rawString.trim() || !Number.isInteger(chipIndex) || chipIndex < 0) return rawString
  const { parsed, chipEdits } = parseSearchQueryCore(rawString, now, true)
  const targetChip = parsed.chips[chipIndex]
  if (!targetChip) return rawString
  const key =
    targetChip.kind === 'time'
      ? 'time:__date__'
      : targetChip.kind === 'sort' && targetChip.value !== 'recent-preference'
        ? 'sort:__sort__'
        : `${targetChip.kind}:${targetChip.value}`
  const edits = chipEdits.get(key)
  if (!edits || edits.length === 0) return rawString
  let next = rawString
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    if (edit.start < 0 || edit.end > next.length || edit.start > edit.end) continue
    next = next.slice(0, edit.start) + edit.replacement + next.slice(edit.end)
  }
  return collapseQueryWhitespaceOutsideQuotes(next)
}

function collapseQueryWhitespaceOutsideQuotes(source: string): string {
  let out = ''
  let quote = ''
  let pendingSpace = false
  for (const char of source) {
    if (quote) {
      out += char
      if (char === quote) quote = ''
      continue
    }
    if (/\s/.test(char)) {
      if (out.length > 0) pendingSpace = true
      continue
    }
    if (pendingSpace) {
      out += ' '
      pendingSpace = false
    }
    const prev = out[out.length - 1] || ''
    if (/["'“‘]/.test(char) && (!prev || /[\s\-:：]/.test(prev))) quote = char === '“' ? '”' : char === '‘' ? '’' : char
    out += char
  }
  return out.trim()
}

function applyOperator(
  parsed: ParsedSearchQuery,
  dates: SearchDateRange[],
  kind: SearchOperatorKind,
  value: string,
  now: number
): boolean {
  if (kind === 'sort') {
    if (/^(new|recent|latest|newest|最近|最新)$/.test(value)) parsed.sort = 'recent'
    else if (/^(frequent|frecency|popular|often|top|常用|高频|最常用)$/.test(value)) parsed.sort = 'frequent'
    else if (/^(relevance|相关性)$/.test(value)) parsed.sort = 'relevance'
    else return false
  } else if (kind === 'has') {
    const normalized = HAS_FILTER_ALIASES[value.replace(/\s+/g, '')]
    if (!normalized) return false
    parsed.hasFilters.push(normalized)
  } else if (kind === 'tag') {
    const tagValues = value
      .split(/[,，]+/)
      .map(entry => normalizeFilterValue(entry.replace(/^#+/, '')))
      .filter(Boolean)
    if (!tagValues.length) return false
    parsed.tagFilters.push(...tagValues)
  } else if (kind === 'after' || kind === 'before') {
    const range = parseBoundaryDateExpression(kind, value, now)
    if (!range) return false
    dates.push(range)
  } else {
    const key = kind === 'exclude' ? 'excludedTerms' : `${kind}Filters` as const
    parsed[key].push(value)
  }
  return true
}

function applyNegatedOperator(
  parsed: ParsedSearchQuery,
  kind: 'site' | 'folder' | 'tag' | 'has',
  value: string
): boolean {
  if (kind === 'site') {
    parsed.excludedSiteFilters = parsed.excludedSiteFilters || []
    parsed.excludedSiteFilters.push(value)
    return true
  }
  if (kind === 'folder') {
    parsed.excludedFolderFilters = parsed.excludedFolderFilters || []
    parsed.excludedFolderFilters.push(value)
    return true
  }
  if (kind === 'tag') {
    const tagValues = value
      .split(/[,，]+/)
      .map(entry => normalizeFilterValue(entry.replace(/^#+/, '')))
      .filter(Boolean)
    if (!tagValues.length) return false
    parsed.excludedTagFilters = parsed.excludedTagFilters || []
    parsed.excludedTagFilters.push(...tagValues)
    return true
  }
  const normalized = HAS_FILTER_ALIASES[value.replace(/\s+/g, '')]
  if (!normalized) return false
  parsed.excludedHasFilters = parsed.excludedHasFilters || []
  parsed.excludedHasFilters.push(normalized)
  return true
}

function subtractCalendarMonths(now: number, months: number): number {
  const current = new Date(now)
  const firstDay = new Date(current.getFullYear(), current.getMonth() - months, 1)
  const lastDayOfMonth = new Date(firstDay.getFullYear(), firstDay.getMonth() + 1, 0).getDate()
  return new Date(
    firstDay.getFullYear(),
    firstDay.getMonth(),
    Math.min(current.getDate(), lastDayOfMonth),
    current.getHours(),
    current.getMinutes(),
    current.getSeconds(),
    current.getMilliseconds()
  ).getTime()
}

function parseBoundaryDateExpression(kind: 'after' | 'before', value: string, now: number): SearchDateRange | null {
  const compact = value.toLowerCase().replace(/\s+/g, '')
  const relativeMatch = /^(\d+)(h|d|w|m|y)$/.exec(compact)
  if (relativeMatch) {
    const count = Number(relativeMatch[1])
    if (!Number.isSafeInteger(count) || count <= 0 || count > 3650) return null
    const unit = relativeMatch[2] as 'h' | 'd' | 'w' | 'm' | 'y'
    let cutoff = now
    if (unit === 'h') cutoff = now - count * 60 * 60 * 1000
    else if (unit === 'd') cutoff = now - count * 24 * 60 * 60 * 1000
    else if (unit === 'w') cutoff = now - count * 7 * 24 * 60 * 60 * 1000
    else if (unit === 'm') cutoff = subtractCalendarMonths(now, count)
    else cutoff = subtractCalendarMonths(now, count * 12)
    const unitLabel = RELATIVE_TIME_UNIT_LABELS[unit]
    return kind === 'after'
      ? { from: cutoff, to: Number.POSITIVE_INFINITY, label: `近 ${count} ${unitLabel}` }
      : { from: 0, to: cutoff, label: `${count} ${unitLabel}前` }
  }
  const dateText = compact.replace(/年|月/g, '-').replace(/日|号/g, '').replace(/-$/, '')
  const calendarDate = parseSearchCalendarDate(dateText)
  if (calendarDate !== null) {
    const bucket = searchDateBucket(calendarDate)
    return kind === 'after'
      ? { from: calendarDate, to: Number.POSITIVE_INFINITY, label: `${bucket} 之后` }
      : { from: 0, to: calendarDate, label: `${bucket} 之前` }
  }
  const monthMatch = /^(\d{4})[-/.](\d{1,2})$/.exec(dateText)
  if (monthMatch) {
    const year = Number(monthMatch[1])
    const month = Number(monthMatch[2])
    if (year >= 1970 && month >= 1 && month <= 12) {
      const monthStart = new Date(year, month - 1, 1).getTime()
      const monthLabel = `${year}-${String(month).padStart(2, '0')}`
      return kind === 'after'
        ? { from: monthStart, to: Number.POSITIVE_INFINITY, label: `${monthLabel} 之后` }
        : { from: 0, to: monthStart, label: `${monthLabel} 之前` }
    }
  }
  return null
}

export function buildSearchQueryChips(parsed: ParsedSearchQuery): ParsedSearchQuery['chips'] {
  const chips: ParsedSearchQuery['chips'] = []
  for (const [kind, label, values] of [
    ['site', '站点', parsed.siteFilters], ['url', '网址', parsed.urlFilters],
    ['folder', '文件夹', parsed.folderFilters], ['type', '类型', parsed.typeFilters],
    ['tag', '标签', parsed.tagFilters || []], ['exclude', '排除', parsed.excludedTerms]
  ] as const) {
    for (const value of values) chips.push({ kind, label: `${label}：${value}`, value })
  }
  for (const hasFilter of parsed.hasFilters || []) {
    chips.push({ kind: 'has', label: HAS_FILTER_LABELS[hasFilter], value: hasFilter })
  }
  for (const excludedSite of parsed.excludedSiteFilters || []) {
    chips.push({ kind: 'exclude', label: `排除站点：${excludedSite}`, value: `site:${excludedSite}` })
  }
  for (const excludedFolder of parsed.excludedFolderFilters || []) {
    chips.push({ kind: 'exclude', label: `排除文件夹：${excludedFolder}`, value: `folder:${excludedFolder}` })
  }
  for (const excludedTag of parsed.excludedTagFilters || []) {
    chips.push({ kind: 'exclude', label: `排除标签：${excludedTag}`, value: `tag:${excludedTag}` })
  }
  for (const excludedHas of parsed.excludedHasFilters || []) {
    chips.push({ kind: 'exclude', label: `排除：${HAS_FILTER_LABELS[excludedHas]}`, value: `has:${excludedHas}` })
  }
  if (parsed.dateRange) chips.push({ kind: 'time', label: `时间：${parsed.dateRange.label}`, value: parsed.dateRange.label })
  if (parsed.sort === 'recent') chips.push({ kind: 'sort', label: '排序：最近添加', value: 'recent' })
  else if (parsed.sort === 'frequent') chips.push({ kind: 'sort', label: '排序：常用', value: 'frequent' })
  else if (parsed.recencyHint) chips.push({ kind: 'sort', label: '排序：相关性，偏向最近', value: 'recent-preference' })
  return chips
}

export function buildSearchTextQuery(parsed: ParsedSearchQuery): string {
  return parsed.textTerms.join(' ')
}

export function matchesParsedSearchQuery(parsed: ParsedSearchQuery, target: {
  searchText: string
  domain?: string
  url?: string
  path?: string
  type?: string
  tags?: readonly string[]
  notes?: string
  open?: boolean
  hasSnapshot?: boolean
  hasHighlights?: boolean
  hasReminder?: boolean
  inReadLater?: boolean
  isDuplicate?: boolean
  isBroken?: boolean
  dateAdded?: number
}): boolean {
  const url = normalizeText(stripCommonUrlPrefix(target.url))
  if (parsed.siteFilters.length && !parsed.siteFilters.some(filter => matchesSearchSiteFilter(filter, target.domain || '', url))) return false
  const excludedSiteFilters = parsed.excludedSiteFilters || []
  if (excludedSiteFilters.length && excludedSiteFilters.some(filter => matchesSearchSiteFilter(filter, target.domain || '', url))) return false
  if (parsed.urlFilters.length && !parsed.urlFilters.some(filter => url.includes(filter))) return false
  const normalizedPath = normalizeText(target.path)
  if (parsed.folderFilters.length && !parsed.folderFilters.some(filter => normalizedPath.includes(filter))) return false
  const excludedFolderFilters = parsed.excludedFolderFilters || []
  if (excludedFolderFilters.length && excludedFolderFilters.some(filter => normalizedPath.includes(filter))) return false
  if (parsed.typeFilters.length && !parsed.typeFilters.some(filter => normalizeText(target.type).includes(filter))) return false
  const tagFilters = parsed.tagFilters || []
  const hasFilters = parsed.hasFilters || []
  const excludedTagFilters = parsed.excludedTagFilters || []
  const excludedHasFilters = parsed.excludedHasFilters || []
  if (
    tagFilters.length ||
    excludedTagFilters.length ||
    hasFilters.includes('tags') ||
    hasFilters.includes('untagged') ||
    excludedHasFilters.includes('tags') ||
    excludedHasFilters.includes('untagged')
  ) {
    const effectiveTags = Array.isArray(target.tags)
      ? target.tags.map(tag => normalizeText(tag).replace(/^#+/, '').trim()).filter(Boolean)
      : []
    if (tagFilters.length && !tagFilters.every(filter => effectiveTags.some(tag => tag.includes(filter)))) return false
    if (excludedTagFilters.length && excludedTagFilters.some(filter => effectiveTags.some(tag => tag.includes(filter)))) return false
    if (hasFilters.includes('tags') && effectiveTags.length === 0) return false
    if (hasFilters.includes('untagged') && effectiveTags.length > 0) return false
    if (excludedHasFilters.includes('tags') && effectiveTags.length > 0) return false
    if (excludedHasFilters.includes('untagged') && effectiveTags.length === 0) return false
  }
  if (hasFilters.includes('notes') && !String(target.notes || '').trim()) return false
  if (excludedHasFilters.includes('notes') && Boolean(String(target.notes || '').trim())) return false
  if (hasFilters.includes('open') && !target.open) return false
  if (excludedHasFilters.includes('open') && Boolean(target.open)) return false
  if (hasFilters.includes('snapshot') && !target.hasSnapshot) return false
  if (excludedHasFilters.includes('snapshot') && Boolean(target.hasSnapshot)) return false
  if (hasFilters.includes('highlights') || excludedHasFilters.includes('highlights')) {
    const hasHighlights =
      typeof target.hasHighlights === 'boolean'
        ? target.hasHighlights
        : parseBookmarkNotesBlocks(String(target.notes || '')).clips.length > 0
    if (hasFilters.includes('highlights') && !hasHighlights) return false
    if (excludedHasFilters.includes('highlights') && hasHighlights) return false
  }
  if (hasFilters.includes('reminder') && !target.hasReminder) return false
  if (excludedHasFilters.includes('reminder') && Boolean(target.hasReminder)) return false
  if (hasFilters.includes('read-later') && !target.inReadLater) return false
  if (excludedHasFilters.includes('read-later') && Boolean(target.inReadLater)) return false
  if (hasFilters.includes('duplicate') && !target.isDuplicate) return false
  if (excludedHasFilters.includes('duplicate') && Boolean(target.isDuplicate)) return false
  if (hasFilters.includes('broken') && !target.isBroken) return false
  if (excludedHasFilters.includes('broken') && Boolean(target.isBroken)) return false
  if (parsed.excludedTerms.some(term => normalizeText(target.searchText).includes(term))) return false
  if (parsed.dateRange) {
    const date = Number(target.dateAdded)
    if (!Number.isFinite(date) || date < parsed.dateRange.from || date >= parsed.dateRange.to) return false
  }
  return true
}

export function matchesSearchSiteFilter(filter: string, domain: string, url = ''): boolean {
  const hostname = normalizeSearchHostname(domain || url)
  const requested = normalizeSearchHostname(filter)
  return Boolean(hostname && requested && (hostname === requested || hostname.endsWith(`.${requested}`)))
}

function normalizeSearchHostname(value: string): string {
  const normalized = normalizeFilterValue(value).replace(/\.$/, '')
  if (/^(?:[a-z0-9_-]+\.)*[a-z0-9_-]+$/.test(normalized)) return normalized
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(normalized) ? normalized : `https://${normalized}`)
      .hostname.replace(/^www\./, '').replace(/\.$/, '')
  } catch { return '' }
}

function normalizeFilterValue(value: unknown): string {
  return normalizeText(stripCommonUrlPrefix(value))
}

function tokenizeSearchQuery(source: string, startOffset = 0): SearchQueryToken[] {
  const tokens: SearchQueryToken[] = []
  let current = ''
  let quote = ''
  let literal = false
  let tokenStart = -1
  const push = (endIndex: number) => {
    const rawValue = current.trim()
    if (rawValue && tokenStart >= 0) {
      tokens.push({ value: rawValue.toLowerCase(), rawValue, literal, start: tokenStart, end: endIndex })
    }
    current = ''; literal = false; tokenStart = -1
  }
  for (let index = startOffset; index < source.length; index++) {
    const char = source[index]
    if (quote) {
      if (char === quote) quote = ''
      else current += char
      continue
    }
    // A quote starts a phrase, an excluded phrase or an operator value. The
    // apostrophe in O'Reilly is ordinary text, not an unterminated phrase.
    if (/["'“‘]/.test(char) && (!current || current === '-' || /^[^:：]+[:：]$/.test(current))) {
      if (tokenStart < 0) tokenStart = index
      literal = !current
      quote = char === '“' ? '”' : char === '‘' ? '’' : char
      continue
    }
    if (/[\s，。！？；、]/.test(char)) push(index)
    else {
      if (tokenStart < 0) tokenStart = index
      current += char
    }
  }
  push(source.length)
  return tokens
}
