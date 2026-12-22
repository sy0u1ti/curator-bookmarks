import { parseSearchQuery, removeSearchChipFromQuery } from './search-query.js'

export interface SearchRecovery {
  query: string
  clearFolder: boolean
  actionLabel: string
  description: string
}

interface RecoveryOptions {
  query: string
  inFolder?: boolean
  limit: number
  isCurrent: () => boolean
  search: (query: string, clearFolder: boolean) => Promise<readonly unknown[]>
}

// Only check a few single edits after typing pauses. Keep phrases, exclusions
// and sorting intact, and never run an empty search to manufacture a match.
export const SEARCH_RECOVERY_DELAY_MS = 160
const MAX_FILTER_CHECKS = 3
const MAX_TERM_RELAX_CHECKS = 3

function truncateRecoveryLabel(raw: string): string {
  const chars = [...raw]
  return chars.length > 36
    ? `${chars.slice(0, 22).join('')}…${chars.slice(-12).join('')}`
    : raw
}

/**
 * Removes quote wrappers around standalone literal phrases while preserving
 * operator-quoted values (like `folder:"My Docs"` or `-"no code"`).
 */
function stripStandaloneLiteralQuotes(rawQuery: string): string {
  let out = ''
  let index = 0
  while (index < rawQuery.length) {
    const ch = rawQuery[index]
    const prev = index > 0 ? rawQuery[index - 1] : ''
    const isStandaloneQuote =
      (ch === '"' || ch === "'" || ch === '“' || ch === '‘') &&
      (!prev || /\s/.test(prev))
    if (isStandaloneQuote) {
      const closing = ch === '“' ? '”' : ch === '‘' ? '’' : ch
      const end = rawQuery.indexOf(closing, index + 1)
      if (end > index + 1) {
        out += rawQuery.slice(index + 1, end)
        index = end + 1
        continue
      }
    }
    out += ch
    index += 1
  }
  return out.replace(/\s+/g, ' ').trim()
}

interface RelaxableTokenSpan {
  text: string
  start: number
  end: number
}

/**
 * Finds plain unquoted query tokens eligible for Algolia-style single-term
 * relaxation (never touches operators, exclusions, OR clauses, or quoted spans).
 */
function collectRelaxablePlainTokens(rawQuery: string): RelaxableTokenSpan[] {
  const spans: RelaxableTokenSpan[] = []
  let index = 0
  while (index < rawQuery.length) {
    while (index < rawQuery.length && /\s/.test(rawQuery[index])) index += 1
    if (index >= rawQuery.length) break
    const start = index
    let quote = ''
    let hasQuote = false
    while (index < rawQuery.length) {
      const ch = rawQuery[index]
      if (quote) {
        if (ch === quote) quote = ''
        index += 1
        continue
      }
      if (/\s/.test(ch)) break
      if (ch === '"' || ch === "'" || ch === '“' || ch === '‘') {
        quote = ch === '“' ? '”' : ch === '‘' ? '’' : ch
        hasQuote = true
      }
      index += 1
    }
    const text = rawQuery.slice(start, index)
    if (
      !hasQuote &&
      text.length > 0 &&
      text !== 'OR' &&
      !text.startsWith('-') &&
      !text.startsWith('#') &&
      !/[:：]/.test(text)
    ) {
      spans.push({ text, start, end: index })
    }
  }
  return spans
}

export async function findSearchRecovery({
  query, inFolder, limit, isCurrent, search
}: RecoveryOptions): Promise<SearchRecovery | null> {
  function countLabel(count: number) {
    return `${count >= limit ? '至少 ' : ''}${count} 条`
  }

  if (!isCurrent()) return null
  if (inFolder) {
    const matches = await search(query, true)
    if (!isCurrent()) return null
    if (matches.length) {
      return {
        query,
        clearFolder: true,
        actionLabel: '在全部书签中查看',
        description: `其他文件夹有 ${countLabel(matches.length)}匹配的书签。`
      }
    }
  }

  const now = Date.now()
  const parsedOriginal = parseSearchQuery(query, now)
  const { chips } = parsedOriginal
  let checked = 0
  for (const [index, chip] of chips.entries()) {
    if (chip.kind === 'sort' || chip.kind === 'exclude') continue
    if (checked >= MAX_FILTER_CHECKS) break
    const next = removeSearchChipFromQuery(query, index, now)
    if (!next || next === query) continue
    const parsed = parseSearchQuery(next, now)
    if (!parsed.textTerms.length && !parsed.literalTerms.length &&
        !parsed.chips.some(item => item.kind !== 'sort' && item.kind !== 'exclude')) continue
    checked++
    const matches = await search(next, false)
    if (!isCurrent()) return null
    if (matches.length) {
      return {
        query: next,
        clearFolder: false,
        actionLabel: '移除筛选并查看',
        description: `移除「${truncateRecoveryLabel(chip.label)}」后可找到 ${countLabel(matches.length)}书签。`
      }
    }
  }

  // Algolia / Google style relaxation: if standalone quoted phrase matching
  // yielded zero results, test the unquoted terms while keeping filters/sort.
  if (parsedOriginal.literalTerms.length > 0) {
    const unquoted = stripStandaloneLiteralQuotes(query)
    if (unquoted && unquoted !== query.trim()) {
      const parsedUnquoted = parseSearchQuery(unquoted, now)
      if (parsedUnquoted.textTerms.length > 0) {
        const matches = await search(unquoted, false)
        if (!isCurrent()) return null
        if (matches.length) {
          return {
            query: unquoted,
            clearFolder: false,
            actionLabel: '放宽精确短语',
            description: `放宽精确短语匹配后可找到 ${countLabel(matches.length)}书签。`
          }
        }
      }
    }
  }

  // Algolia removeWordsIfNoResults style single-term relaxation: when the user
  // enters multiple plain keywords and one extra word causes zero results,
  // probe dropping one trailing term at a time (never leaving an empty query).
  if (parsedOriginal.textTerms.length >= 2 && !parsedOriginal.termGroups?.length) {
    const relaxableSpans = collectRelaxablePlainTokens(query)
    if (relaxableSpans.length >= 2) {
      let relaxedChecks = 0
      for (let idx = relaxableSpans.length - 1; idx >= 0 && relaxedChecks < MAX_TERM_RELAX_CHECKS; idx -= 1) {
        const span = relaxableSpans[idx]
        const candidate = `${query.slice(0, span.start)} ${query.slice(span.end)}`.replace(/\s+/g, ' ').trim()
        if (!candidate || candidate === query.trim()) continue
        const parsedCandidate = parseSearchQuery(candidate, now)
        if (
          parsedCandidate.textTerms.length === 0 ||
          parsedCandidate.textTerms.length >= parsedOriginal.textTerms.length
        ) {
          continue
        }
        relaxedChecks += 1
        const matches = await search(candidate, false)
        if (!isCurrent()) return null
        if (matches.length) {
          return {
            query: candidate,
            clearFolder: false,
            actionLabel: '放宽关键词并查看',
            description: `移除关键词「${truncateRecoveryLabel(span.text)}」后可找到 ${countLabel(matches.length)}书签。`
          }
        }
      }
    }
  }

  return null
}
