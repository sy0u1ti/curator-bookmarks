import { parseBookmarkNotesBlocks } from './bookmark-highlights.js'
import { splitBookmarkPath } from './bookmark-path.js'
import { getEffectiveBookmarkTags, normalizeBookmarkTags, type BookmarkTagIndex } from './bookmark-tags.js'
import { isSearchContentForBookmark } from './search/content-identity.js'
import { findPinyinMatchIndex } from './search/pinyin-match.js'
import { buildPinyinTokensSync, getPinyinHighlightTerms } from './search/pinyin.js'
import type { SearchHasFilter } from './search-query.js'
import {
  extractDomain,
  foldSearchDiacritics,
  normalizeSearchTextCompact,
  normalizeText,
  stripCommonUrlPrefix
} from './text.js'

export const SEARCH_AUTOCOMPLETE_LIMIT = 6
export const SEARCH_AUTOCOMPLETE_DOMAIN_LIMIT = 30

export type SearchAutocompleteKind = 'tag' | 'folder' | 'site' | 'has' | 'is' | 'sort'
export type SearchAutocompleteIconName = 'Tag' | 'Folder' | 'Globe' | 'Sparkles'

export interface ActiveSearchSyntaxToken {
  kind: SearchAutocompleteKind
  negated: boolean
  prefix: string
  query: string
  rawToken: string
  start: number
  end: number
  key: string
}

export interface SearchAutocompleteItem {
  id: string
  kind: SearchAutocompleteKind
  icon: SearchAutocompleteIconName
  label: string
  alias?: string
  highlightTerm: string
  insertPrefix: string
  insertValue: string
  count?: number
}

export interface SearchAutocompleteSource {
  tags: Array<{ tag: string; count: number }>
  folders: Array<{ id: string; title: string; path: string; count: number; qualifier?: { label: string; path: string } }>
  domains: Array<{ domain: string; count: number }>
  hasCounts: Partial<Record<SearchHasFilter, number>>
}

export interface SearchAutocompleteResult {
  active: ActiveSearchSyntaxToken | null
  items: SearchAutocompleteItem[]
}

export const EMPTY_SEARCH_AUTOCOMPLETE_SOURCE: SearchAutocompleteSource = {
  tags: [],
  folders: [],
  domains: [],
  hasCounts: {}
}

const OPERATOR_KIND_MAP: Record<string, SearchAutocompleteKind> = {
  tag: 'tag',
  tags: 'tag',
  标签: 'tag',
  in: 'folder',
  folder: 'folder',
  path: 'folder',
  文件夹: 'folder',
  目录: 'folder',
  路径: 'folder',
  site: 'site',
  domain: 'site',
  站点: 'site',
  域名: 'site',
  has: 'has',
  包含: 'has',
  is: 'is',
  状态: 'is',
  sort: 'sort',
  排序: 'sort'
}

const HAS_ENUM_ITEMS: ReadonlyArray<{ value: SearchHasFilter; alias: string; keywords?: readonly string[] }> = [
  { value: 'notes', alias: '有笔记' },
  { value: 'tags', alias: '有标签' },
  { value: 'untagged', alias: '未打标签' },
  { value: 'snapshot', alias: '有快照' },
  { value: 'highlights', alias: '有摘录' },
  { value: 'reminder', alias: '有提醒' },
  { value: 'read-later', alias: '稍后阅读', keywords: ['待读', 'readlater', 'reading'] },
  { value: 'open', alias: '已打开' },
  { value: 'duplicate', alias: '重复项' },
  { value: 'broken', alias: '失效链接' }
]

const IS_ENUM_ITEMS: ReadonlyArray<{ value: SearchHasFilter; alias: string; keywords?: readonly string[] }> = [
  { value: 'open', alias: '已打开' },
  { value: 'read-later', alias: '稍后阅读', keywords: ['待读', 'readlater', 'reading'] },
  { value: 'duplicate', alias: '重复项' },
  { value: 'broken', alias: '失效链接' },
  { value: 'untagged', alias: '未打标签' },
  { value: 'snapshot', alias: '有快照' },
  { value: 'highlights', alias: '有摘录' },
  { value: 'reminder', alias: '有提醒' },
  { value: 'notes', alias: '有笔记' }
]

const SORT_ENUM_ITEMS: ReadonlyArray<{ value: 'recent' | 'frequent' | 'relevance'; alias: string }> = [
  { value: 'recent', alias: '最近收藏' },
  { value: 'frequent', alias: '高频常用' },
  { value: 'relevance', alias: '相关性排序' }
]

const folderQuotes = ['""', "''", '“”', '‘’']
const folderHintBudget = 12

function folderPathToken(path: string): string | null {
  for (const [open, close] of folderQuotes) {
    if (!path.includes(close)) return open + path + close
  }
  const tail = path.search(/[^\s，。！？；、]*$/u)
  const head = path.slice(0, Math.max(1, tail))
  for (const [open, close] of folderQuotes) {
    if (!head.includes(close)) return open + head + close + path.slice(head.length)
  }
  return null
}

function distinctFolderSuffix(path: string, paths: readonly string[]): string | undefined {
  const branch = normalizeText(path), head = path.replace(/[^\s，。！？；、]*$/u, '')
  const start = 1 + Math.min(...folderQuotes.map(([, close]) => head.lastIndexOf(close)))
  const longest = path.slice(start).trimStart()
  const boundary = path.indexOf(' / ', start)
  const candidates = boundary < 0 ? [longest] : [path.slice(boundary + 3), path.slice(boundary + 1), longest]
  return candidates.find(candidate => {
    const filter = normalizeText(stripCommonUrlPrefix(candidate))
    return filter && branch.includes(filter) && folderPathToken(candidate) !== null && !paths.some(other =>
      other !== branch && !other.startsWith(branch + ' / ') && other.includes(filter))
  })
}

function qualifyFolderNames(folders: SearchAutocompleteSource['folders']): void {
  const byName = new Map<string, typeof folders>()
  let paths: string[] | undefined
  for (const folder of folders) {
    const name = normalizeText(folder.title)
    const peers = byName.get(name)
    if (peers) peers.push(folder)
    else byName.set(name, [folder])
  }

  for (const peers of byName.values()) {
    if (peers.length < 2) continue
    const parentsByPath = new Map<string, string[]>()
    for (const { path, title } of peers) {
      const key = normalizeText(path)
      if (parentsByPath.has(key)) continue
      const leaf = ' / ' + title
      parentsByPath.set(key, path === title ? [] : path.endsWith(leaf)
        ? path.slice(0, -leaf.length).split(' / ')
        : splitBookmarkPath(path).slice(0, -1))
    }
    if (parentsByPath.size < 2) continue

    const suffixCounts = new Map<string, number>()
    for (const parents of parentsByPath.values()) {
      for (let start = parents.length - 1; start >= 0; start--) {
        const suffix = normalizeText(parents.slice(start).join(' / '))
        suffixCounts.set(suffix, (suffixCounts.get(suffix) || 0) + 1)
      }
    }
    const contextByPath = new Map<string, string>()
    for (const [path, parents] of parentsByPath) {
      for (let start = parents.length - 1; start >= 0; start--) {
        const suffix = parents.slice(start).join(' / ')
        if (start === 0 || suffixCounts.get(normalizeText(suffix)) === 1) {
          contextByPath.set(path, suffix)
          break
        }
      }
    }
    const contexts = [...new Set(contextByPath.values())].sort()
    const compact = new Map<string, string>()
    const usedHints = new Set(contexts.map(normalizeText))
    const tails = new Map<string, number>()
    for (const context of contexts) {
      const tail = Array.from(context).slice(1 - folderHintBudget).join('')
      tails.set(tail, (tails.get(tail) || 0) + 1)
    }
    function keepHint(label: string, forks: string, remainder: string): void {
      const glyphs = Array.from(label)
      if (glyphs.length <= folderHintBudget) return
      const save = (hint: string) => {
        const key = normalizeText(hint)
        if (Array.from(hint).length > folderHintBudget || usedHints.has(key)) return false
        usedHints.add(key)
        compact.set(label, hint)
        return true
      }
      if (save(forks + remainder)) return
      const tail = glyphs.slice(1 - folderHintBudget).join('')
      if (tails.get(tail) === 1 && save('…' + tail)) return
      const rest = Array.from(remainder), room = folderHintBudget - Array.from(forks).length
      if (room > 0 && save(forks + rest.slice(0, room - 1).join('') + '…')) return
      const pivot = Math.max(0, glyphs.length - rest.length - 1)
      for (let span = folderHintBudget - 2; span > 0; span--) {
        for (let start = Math.min(pivot, glyphs.length - span); start >= Math.max(0, pivot - span + 1); start--) {
          const end = start + span
          if (save((start ? '…' : '') + glyphs.slice(start, end).join('') + (end < glyphs.length ? '…' : ''))) return
        }
      }
      const omitted = '…' + pivot + '字…'
      const excerpt = omitted + glyphs.slice(pivot, pivot + Math.max(1, folderHintBudget - Array.from(omitted).length - 1)).join('')
      compact.set(label, excerpt + '…')
      usedHints.add(normalizeText(excerpt + '…'))
    }
    function shortenSharedStarts(labels: string[], offset: number, prefix: string): void {
      if (labels.length === 1) {
        keepHint(labels[0], prefix, labels[0].slice(offset))
        return
      }
      const first = labels[0], last = labels[labels.length - 1]
      let end = offset
      while (end < first.length && first.codePointAt(end) === last.codePointAt(end)) {
        end += String.fromCodePoint(first.codePointAt(end)!).length
      }
      const stem = prefix + (end > offset ? '…' : '')
      let start = 0
      while (start < labels.length) {
        const point = labels[start].codePointAt(end)
        const next = point === undefined ? '' : String.fromCodePoint(point)
        let stop = start + 1
        while (stop < labels.length && labels[stop].codePointAt(end) === point) stop++
        if (next) shortenSharedStarts(labels.slice(start, stop), end + next.length, stem + next)
        else keepHint(labels[start], stem === '…' ? '…' + Array.from(labels[start]).slice(-4).join('') : stem, '')
        start = stop
      }
    }
    if (contexts.some(label => label.length > folderHintBudget)) shortenSharedStarts(contexts, 0, '')
    for (const folder of peers) {
      const label = contextByPath.get(normalizeText(folder.path))
      if (!label) continue
      const path = folderPathToken(folder.path) ? folder.path : distinctFolderSuffix(folder.path, paths ??= folders.map(item => normalizeText(item.path)))
      if (path) folder.qualifier = { label: compact.get(label) || label, path }
    }
  }
}

export function buildSearchAutocompleteSource({
  bookmarks,
  folders = [],
  tagIndex = null
}: {
  bookmarks?: ReadonlyArray<{ id?: string; url?: string; domain?: string; parentId?: string; ancestorIds?: readonly string[] }>
  folders?: ReadonlyArray<{ id: string; title?: string; path?: string; count?: number; bookmarkCount?: number }>
  tagIndex?: BookmarkTagIndex | null
}): SearchAutocompleteSource {
  const tagMap = new Map<string, { tag: string; count: number }>()
  let notesCount = 0
  let taggedCount = 0
  let highlightsCount = 0
  const taggedIds = new Set<string>()

  const hasBookmarksList = Array.isArray(bookmarks)
  const bookmarkList = hasBookmarksList ? bookmarks : []
  const liveBookmarksById = hasBookmarksList
    ? new Map<string, { id?: string; url?: string; domain?: string; parentId?: string; ancestorIds?: readonly string[] }>()
    : null
  if (liveBookmarksById) {
    for (const bookmark of bookmarkList) {
      const id = String(bookmark.id || '')
      if (id) liveBookmarksById.set(id, bookmark)
    }
  }

  if (tagIndex?.records) {
    for (const [entryKey, record] of Object.entries(tagIndex.records)) {
      if (!record) continue
      const recordBookmarkId = String(record.bookmarkId || entryKey || '')
      let matchedBookmark: { id?: string; url?: string } | undefined
      if (liveBookmarksById) {
        if (!recordBookmarkId || !liveBookmarksById.has(recordBookmarkId)) continue
        matchedBookmark = liveBookmarksById.get(recordBookmarkId)
      }
      const notes = String(record.notes || '').trim()
      if (notes) {
        notesCount++
        if (parseBookmarkNotesBlocks(notes).clips.length > 0) {
          highlightsCount++
        }
      }
      const useContentTags =
        !matchedBookmark ||
        !matchedBookmark.url ||
        isSearchContentForBookmark({ url: matchedBookmark.url }, record)
      const effectiveTags = useContentTags
        ? getEffectiveBookmarkTags(record)
        : normalizeBookmarkTags(record.manualTags)
      const uniqueTags = new Set<string>()
      for (const rawTag of effectiveTags) {
        const display = String(rawTag || '').replace(/^#+/, '').trim()
        const key = normalizeText(display)
        if (!key || uniqueTags.has(key)) continue
        uniqueTags.add(key)
        const existing = tagMap.get(key)
        if (existing) existing.count++
        else tagMap.set(key, { tag: display, count: 1 })
      }
      if (uniqueTags.size > 0) {
        if (recordBookmarkId) taggedIds.add(recordBookmarkId)
        taggedCount++
      }
    }
  }

  const domainMap = new Map<string, number>()
  const folderDirectCounts = new Map<string, number>()
  for (const bookmark of bookmarkList) {
    const domain = String(bookmark.domain || '').trim().toLowerCase() || (bookmark.url ? extractDomain(bookmark.url) : '')
    if (domain) {
      domainMap.set(domain, (domainMap.get(domain) || 0) + 1)
    }
    const ancestors = bookmark.ancestorIds?.length ? bookmark.ancestorIds : (bookmark.parentId ? [bookmark.parentId] : [])
    for (const folderId of ancestors) {
      folderDirectCounts.set(folderId, (folderDirectCounts.get(folderId) || 0) + 1)
    }
  }

  const normalizedFolders: SearchAutocompleteSource['folders'] = []
  const seenFolderIds = new Set<string>()
  for (const folder of folders) {
    const id = String(folder.id || '').trim()
    const title = String(folder.title || '').trim()
    if (!id || id === 'all' || !title || seenFolderIds.has(id)) continue
    seenFolderIds.add(id)
    const count =
      typeof folder.count === 'number'
        ? folder.count
        : typeof folder.bookmarkCount === 'number'
          ? folder.bookmarkCount
          : (folderDirectCounts.get(id) || 0)
    normalizedFolders.push({
      id,
      title,
      path: String(folder.path || title).trim() || title,
      count
    })
  }

  qualifyFolderNames(normalizedFolders)
  const tags = [...tagMap.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-CN'))
  normalizedFolders.sort((a, b) => b.count - a.count || a.title.localeCompare(b.title, 'zh-CN'))
  const domains = [...domainMap.entries()]
    .map(([domain, count]) => ({ domain, count }))
    .sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain))
    .slice(0, SEARCH_AUTOCOMPLETE_DOMAIN_LIMIT)

  const hasCounts: Partial<Record<SearchHasFilter, number>> = {}
  if (tagIndex) {
    hasCounts.notes = notesCount
    hasCounts.tags = taggedCount
    hasCounts.highlights = highlightsCount
    if (hasBookmarksList) {
      let untagged = 0
      for (const bookmark of bookmarkList) {
        if (!bookmark.id || !taggedIds.has(String(bookmark.id))) untagged++
      }
      hasCounts.untagged = untagged
    }
  }

  return { tags, folders: normalizedFolders, domains, hasCounts }
}

interface RawSpanToken {
  start: number
  end: number
}

function scanQueryTokenSpans(source: string): RawSpanToken[] {
  const spans: RawSpanToken[] = []
  let start = -1
  let quote = ''
  let current = ''
  const flush = (end: number) => {
    if (start >= 0 && end > start) spans.push({ start, end })
    start = -1
    current = ''
  }
  for (let index = 0; index < source.length; index++) {
    const char = source[index]
    if (quote) {
      current += char
      if (char === quote) quote = ''
      continue
    }
    if (/["'“‘]/.test(char) && (!current || current === '-' || /^-?[^:：]+[:：]$/.test(current))) {
      if (start < 0) start = index
      current += char
      quote = char === '“' ? '”' : char === '‘' ? '’' : char
      continue
    }
    if (/[\s，。！？；、]/.test(char)) {
      flush(index)
    } else {
      if (start < 0) start = index
      current += char
    }
  }
  flush(source.length)
  return spans
}

function stripOuterQuotes(value: string): string {
  let trimmed = value
  if (/^["'“‘]/.test(trimmed)) trimmed = trimmed.slice(1)
  if (/["'”’]$/.test(trimmed)) trimmed = trimmed.slice(0, -1)
  return trimmed
}

export function parseActiveSearchSyntaxToken(query: string, cursor?: number): ActiveSearchSyntaxToken | null {
  const source = String(query || '')
  if (!source) return null
  const pos = typeof cursor === 'number' && Number.isFinite(cursor)
    ? Math.max(0, Math.min(Math.trunc(cursor), source.length))
    : source.length
  const spans = scanQueryTokenSpans(source)
  const activeSpan = spans.find((span) => span.start < pos && pos <= span.end)
  if (!activeSpan) return null

  const rawToken = source.slice(activeSpan.start, activeSpan.end)
  const beforeCursor = source.slice(activeSpan.start, pos)

  const hashMatch = /^(-?#)([^#\s:：]*)$/.exec(beforeCursor)
  if (hashMatch) {
    const prefix = hashMatch[1]
    const partial = stripOuterQuotes(hashMatch[2])
    return {
      kind: 'tag',
      negated: prefix.startsWith('-'),
      prefix,
      query: partial,
      rawToken,
      start: activeSpan.start,
      end: activeSpan.end,
      key: `${activeSpan.start}:${beforeCursor}`
    }
  }

  const operatorMatch = /^(-?)([a-zA-Z\u3400-\u9fff]+)[:：](.*)$/.exec(beforeCursor)
  if (!operatorMatch) return null
  const negated = operatorMatch[1] === '-'
  const opName = operatorMatch[2]
  const kind = OPERATOR_KIND_MAP[opName.toLowerCase()]
  if (!kind) return null
  if (negated && kind === 'sort') return null

  const prefix = `${negated ? '-' : ''}${opName}:`
  const partial = stripOuterQuotes(operatorMatch[3])
  return {
    kind,
    negated,
    prefix,
    query: partial,
    rawToken,
    start: activeSpan.start,
    end: activeSpan.end,
    key: `${activeSpan.start}:${beforeCursor}`
  }
}

function matchesPinyinCandidate(text: string, compactNeedle: string): 'exact' | 'prefix' | 'substring' | null {
  if (!text || !/^[a-z]{2,}$/.test(compactNeedle)) return null
  const tokens = buildPinyinTokensSync([text])
  let best: 'exact' | 'prefix' | 'substring' | null = null
  for (const run of tokens.runs || []) {
    const fullIndex = findPinyinMatchIndex(run.full, compactNeedle, run.syllableStarts)
    if (fullIndex >= 0) {
      if (run.full === compactNeedle) return 'exact'
      if (fullIndex === 0) best = 'prefix'
      else if (!best) best = 'substring'
    }
    const initialsIndex = findPinyinMatchIndex(run.initials, compactNeedle, null)
    if (initialsIndex >= 0) {
      if (run.initials === compactNeedle) return 'exact'
      if (initialsIndex === 0) best = 'prefix'
      else if (!best) best = 'substring'
    }
  }
  return best
}

function matchesAcronymInitials(text: string, compactNeedle: string): boolean {
  if (!text || !/^[a-z0-9]{2,12}$/.test(compactNeedle)) return false
  const words = foldSearchDiacritics(text)
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .match(/[a-z0-9]+/g)
  if (!words || words.length < 2) return false
  const initials = words.map((word) => word[0]).join('')
  return initials.startsWith(compactNeedle) || initials.includes(compactNeedle)
}

function rankMatchCandidate(
  needle: string,
  rawQuery: string,
  primary: string,
  secondary = '',
  extras: readonly string[] = []
): { score: number; highlightTerm: string } {
  if (!needle) return { score: 6, highlightTerm: rawQuery }
  const foldedNeedle = foldSearchDiacritics(needle).toLowerCase()
  const p = foldSearchDiacritics(primary).toLowerCase()
  const s = foldSearchDiacritics(secondary).toLowerCase()
  if (p.startsWith(foldedNeedle)) return { score: 6, highlightTerm: rawQuery }
  if (s && s.startsWith(foldedNeedle)) return { score: 5, highlightTerm: rawQuery }
  for (const extra of extras) {
    if (foldSearchDiacritics(extra).toLowerCase().startsWith(foldedNeedle)) {
      return { score: 5, highlightTerm: rawQuery }
    }
  }
  if (p.includes(foldedNeedle) || (s && s.includes(foldedNeedle))) {
    return { score: 4, highlightTerm: rawQuery }
  }
  for (const extra of extras) {
    if (foldSearchDiacritics(extra).toLowerCase().includes(foldedNeedle)) {
      return { score: 4, highlightTerm: rawQuery }
    }
  }

  const compactNeedle = normalizeSearchTextCompact(rawQuery)
  if (/^[a-z]{2,}$/.test(compactNeedle)) {
    const primaryPinyin = matchesPinyinCandidate(primary, compactNeedle)
    if (primaryPinyin) {
      const hanziTerm = getPinyinHighlightTerms(primary, rawQuery)[0] || rawQuery
      return { score: primaryPinyin === 'substring' ? 2 : 3, highlightTerm: hanziTerm }
    }
    if (secondary) {
      const secondaryPinyin = matchesPinyinCandidate(secondary, compactNeedle)
      if (secondaryPinyin) {
        const hanziTerm = getPinyinHighlightTerms(secondary, rawQuery)[0] || rawQuery
        return { score: 2, highlightTerm: hanziTerm }
      }
    }
    for (const extra of extras) {
      if (matchesPinyinCandidate(extra, compactNeedle)) {
        return { score: 2, highlightTerm: rawQuery }
      }
    }
  }

  if (matchesAcronymInitials(primary, compactNeedle) || (secondary && matchesAcronymInitials(secondary, compactNeedle))) {
    return { score: 1, highlightTerm: rawQuery }
  }

  return { score: 0, highlightTerm: rawQuery }
}

export function getSearchAutocompleteSuggestions(
  query: string,
  cursor: number | undefined,
  source: SearchAutocompleteSource = EMPTY_SEARCH_AUTOCOMPLETE_SOURCE,
  limit = SEARCH_AUTOCOMPLETE_LIMIT
): SearchAutocompleteResult {
  const active = parseActiveSearchSyntaxToken(query, cursor)
  if (!active || limit <= 0) return { active: null, items: [] }

  const needle = normalizeText(active.query)
  const scored: Array<{ score: number; order: number; item: SearchAutocompleteItem }> = []

  if (active.kind === 'tag') {
    source.tags.forEach((entry, index) => {
      const match = rankMatchCandidate(needle, active.query, entry.tag)
      if (!match.score) return
      const needsTagPrefix = (active.prefix === '#' || active.prefix === '-#') && /\s/.test(entry.tag)
      const insertPrefix = needsTagPrefix ? (active.negated ? '-tag:' : 'tag:') : active.prefix
      scored.push({
        score: match.score,
        order: index,
        item: {
          id: `tag:${entry.tag}`,
          kind: 'tag',
          icon: 'Tag',
          label: `${insertPrefix}${entry.tag}`,
          highlightTerm: match.highlightTerm,
          insertPrefix,
          insertValue: entry.tag,
          count: entry.count
        }
      })
    })
  } else if (active.kind === 'folder') {
    source.folders.forEach((entry, index) => {
      const match = rankMatchCandidate(needle, active.query, entry.title, entry.path)
      if (!match.score) return
      scored.push({
        score: match.score,
        order: index,
        item: {
          id: `folder:${entry.id}`,
          kind: 'folder',
          icon: 'Folder',
          label: `${active.prefix}${entry.title}`,
          alias: entry.qualifier?.label,
          highlightTerm: match.highlightTerm,
          insertPrefix: active.prefix,
          insertValue: entry.qualifier?.path ?? entry.title,
          count: entry.count
        }
      })
    })
  } else if (active.kind === 'site') {
    source.domains.forEach((entry, index) => {
      const match = rankMatchCandidate(needle, active.query, entry.domain)
      if (!match.score) return
      scored.push({
        score: match.score,
        order: index,
        item: {
          id: `site:${entry.domain}`,
          kind: 'site',
          icon: 'Globe',
          label: `${active.prefix}${entry.domain}`,
          highlightTerm: match.highlightTerm,
          insertPrefix: active.prefix,
          insertValue: entry.domain,
          count: entry.count
        }
      })
    })
  } else if (active.kind === 'has' || active.kind === 'is') {
    const dictionary = active.kind === 'is' ? IS_ENUM_ITEMS : HAS_ENUM_ITEMS
    dictionary.forEach((entry, index) => {
      const match = rankMatchCandidate(needle, active.query, entry.value, entry.alias, entry.keywords)
      if (!match.score) return
      const count = source.hasCounts[entry.value]
      scored.push({
        score: match.score,
        order: index,
        item: {
          id: `${active.kind}:${entry.value}`,
          kind: active.kind,
          icon: 'Sparkles',
          label: `${active.prefix}${entry.value}`,
          alias: entry.alias,
          highlightTerm: match.highlightTerm,
          insertPrefix: active.prefix,
          insertValue: entry.value,
          count: typeof count === 'number' ? count : undefined
        }
      })
    })
  } else if (active.kind === 'sort') {
    SORT_ENUM_ITEMS.forEach((entry, index) => {
      const match = rankMatchCandidate(needle, active.query, entry.value, entry.alias)
      if (!match.score) return
      scored.push({
        score: match.score,
        order: index,
        item: {
          id: `sort:${entry.value}`,
          kind: 'sort',
          icon: 'Sparkles',
          label: `${active.prefix}${entry.value}`,
          alias: entry.alias,
          highlightTerm: match.highlightTerm,
          insertPrefix: active.prefix,
          insertValue: entry.value
        }
      })
    })
  }

  scored.sort((a, b) => b.score - a.score || a.order - b.order)
  if (scored.length === 1 && needle.length > 0) {
    const only = scored[0].item
    const samePrefix = only.insertPrefix.toLowerCase() === active.prefix.toLowerCase()
    const exactValue = normalizeText(only.insertValue) === needle
    const quoteComplete = !/\s/.test(only.insertValue) || /["'”’]$/.test(active.rawToken)
    if (samePrefix && exactValue && quoteComplete) {
      return { active: null, items: [] }
    }
  }
  return {
    active,
    items: scored.slice(0, limit).map((entry) => entry.item)
  }
}

export function applySearchAutocompleteItem(
  query: string,
  activeToken: ActiveSearchSyntaxToken,
  item: SearchAutocompleteItem
): { nextQuery: string; nextCursor: number } {
  const source = String(query || '')
  const formattedValue = item.kind === 'folder' && item.alias ? folderPathToken(item.insertValue) : /\s/.test(item.insertValue)
    ? `"${item.insertValue.replace(/"/g, '')}"`
    : item.insertValue
  if (formattedValue === null) throw new Error('无法用当前搜索语法表示此文件夹路径')
  const replacement = `${item.insertPrefix}${formattedValue}`
  const before = source.slice(0, activeToken.start)
  const after = source.slice(activeToken.end)
  if (after.length > 0 && /^\s/.test(after)) {
    const nextQuery = `${before}${replacement}${after}`
    return { nextQuery, nextCursor: before.length + replacement.length + 1 }
  }
  const nextQuery = `${before}${replacement} ${after}`
  return { nextQuery, nextCursor: before.length + replacement.length + 1 }
}
