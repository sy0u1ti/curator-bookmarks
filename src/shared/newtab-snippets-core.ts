import { findTitleAbbreviation, getTitleWords } from './search/fuzzy-title.js'
import { foldSearchDiacritics, parseSimpleFilterQuery } from './text.js'

export const NEWTAB_SNIPPETS_STORAGE_KEY = 'curatorNewtabSnippetsState'

export const SNIPPET_CATEGORIES = ['all', 'command', 'template', 'prompt', 'other'] as const

export type SnippetCategoryFilter = (typeof SNIPPET_CATEGORIES)[number]
export type SnippetCategory = 'command' | 'template' | 'prompt' | 'other'

export const EDITABLE_SNIPPET_CATEGORIES: readonly SnippetCategory[] = [
  'command',
  'template',
  'prompt',
  'other'
]

export const SNIPPET_CATEGORY_LABELS: Readonly<Record<SnippetCategoryFilter, string>> = {
  all: '全部',
  command: '指令',
  template: '模板',
  prompt: '提示词',
  other: '其他'
}

export const MAX_SNIPPETS = 60
export const MAX_SNIPPET_TITLE_LENGTH = 80
export const MAX_SNIPPET_CONTENT_LENGTH = 2000
export const MAX_SNIPPET_ID_LENGTH = 64

const MAX_RAW_SNIPPETS_SCAN = 180
const NON_WHITESPACE_CONTROL_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g
const ALL_CONTROL_AND_SPACE_PATTERN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF\s]+/g

export interface NewtabSnippetItem {
  id: string
  title: string
  content: string
  category: SnippetCategory
  pinned: boolean
  copyCount: number
  createdAt: number
  updatedAt: number
  lastCopiedAt: number | null
}

export interface NewtabSnippetsState {
  version: 1
  updatedAt: number
  items: NewtabSnippetItem[]
}

function normalizeNonNegativeInt(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    return 0
  }
  return Math.min(Number.MAX_SAFE_INTEGER, Math.floor(raw))
}

function normalizeNullableTimestamp(raw: unknown): number | null {
  if (raw === null || raw === undefined) {
    return null
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    return null
  }
  return Math.min(Number.MAX_SAFE_INTEGER, Math.floor(raw))
}

export function isSnippetCategory(value: unknown): value is SnippetCategory {
  return (
    value === 'command' ||
    value === 'template' ||
    value === 'prompt' ||
    value === 'other'
  )
}

export function isSnippetCategoryFilter(value: unknown): value is SnippetCategoryFilter {
  return value === 'all' || isSnippetCategory(value)
}

export function cleanSnippetTitle(raw: unknown): string {
  if (typeof raw !== 'string') {
    return ''
  }
  return raw
    .replace(NON_WHITESPACE_CONTROL_PATTERN, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SNIPPET_TITLE_LENGTH)
    .trim()
}

export function cleanSnippetContent(raw: unknown): string {
  if (typeof raw !== 'string') {
    return ''
  }
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(NON_WHITESPACE_CONTROL_PATTERN, '')
    .trim()
    .slice(0, MAX_SNIPPET_CONTENT_LENGTH)
    .trim()
}

export function cleanSnippetId(raw: unknown): string {
  if (typeof raw !== 'string') {
    return ''
  }
  return raw
    .replace(ALL_CONTROL_AND_SPACE_PATTERN, '')
    .slice(0, MAX_SNIPPET_ID_LENGTH)
}

export function createDefaultNewtabSnippetsState(updatedAt = 0): NewtabSnippetsState {
  return {
    version: 1,
    updatedAt: normalizeNonNegativeInt(updatedAt),
    items: []
  }
}

export function normalizeNewtabSnippetsState(raw: unknown): NewtabSnippetsState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createDefaultNewtabSnippetsState(0)
  }
  const candidate = raw as Partial<NewtabSnippetsState>
  const updatedAt = normalizeNonNegativeInt(candidate.updatedAt)
  const items: NewtabSnippetItem[] = []
  const seenIds = new Set<string>()
  let fallbackCounter = 1

  if (Array.isArray(candidate.items)) {
    for (const rawItem of candidate.items.slice(0, MAX_RAW_SNIPPETS_SCAN)) {
      if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
        continue
      }
      const record = rawItem as Partial<NewtabSnippetItem>
      const title = cleanSnippetTitle(record.title)
      const content = cleanSnippetContent(record.content)
      if (!title || !content) {
        continue
      }

      const rawId = cleanSnippetId(record.id)
      let entryId = rawId
      if (entryId) {
        if (seenIds.has(entryId)) {
          continue
        }
      } else {
        while (seenIds.has(`snippet-${fallbackCounter}`)) {
          fallbackCounter += 1
        }
        entryId = `snippet-${fallbackCounter}`
        fallbackCounter += 1
      }
      seenIds.add(entryId)

      const category: SnippetCategory = isSnippetCategory(record.category)
        ? record.category
        : 'other'
      const pinned = record.pinned === true
      const copyCount = normalizeNonNegativeInt(record.copyCount)
      const createdAt = normalizeNonNegativeInt(record.createdAt)
      const normalizedItemUpdatedAt = normalizeNonNegativeInt(record.updatedAt)
      const itemUpdatedAt =
        normalizedItemUpdatedAt >= createdAt ? normalizedItemUpdatedAt : createdAt
      const lastCopiedAt = normalizeNullableTimestamp(record.lastCopiedAt)

      items.push({
        id: entryId,
        title,
        content,
        category,
        pinned,
        copyCount,
        createdAt,
        updatedAt: itemUpdatedAt,
        lastCopiedAt
      })

      if (items.length >= MAX_SNIPPETS) {
        break
      }
    }
  }

  return {
    version: 1,
    updatedAt,
    items
  }
}

export function sortSnippets(items: readonly NewtabSnippetItem[]): NewtabSnippetItem[] {
  return [...items].sort((left, right) => {
    if (left.pinned !== right.pinned) {
      return right.pinned ? 1 : -1
    }
    if (left.copyCount !== right.copyCount) {
      return right.copyCount - left.copyCount
    }
    const leftLastCopied = left.lastCopiedAt ?? -1
    const rightLastCopied = right.lastCopiedAt ?? -1
    if (leftLastCopied !== rightLastCopied) {
      return rightLastCopied - leftLastCopied
    }
    if (left.updatedAt !== right.updatedAt) {
      return right.updatedAt - left.updatedAt
    }
    if (left.createdAt !== right.createdAt) {
      return right.createdAt - left.createdAt
    }
    if (left.id < right.id) {
      return -1
    }
    if (left.id > right.id) {
      return 1
    }
    return 0
  })
}

const SNIPPET_ACRONYM_TERM_RE = /^[a-z][a-z0-9]{1,23}$/

export function filterSnippets(
  items: readonly NewtabSnippetItem[],
  category: 'all' | SnippetCategory,
  query: string
): NewtabSnippetItem[] {
  const activeCategory: SnippetCategoryFilter = isSnippetCategoryFilter(category)
    ? category
    : 'all'
  const { include, exclude } = parseSimpleFilterQuery(cleanSnippetTitle(query))
  const hasQuery = include.length > 0 || exclude.length > 0

  const matched: Array<{ item: NewtabSnippetItem; score: number; index: number }> = []
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (activeCategory !== 'all' && item.category !== activeCategory) {
      continue
    }
    if (!hasQuery) {
      matched.push({ item, score: 0, index })
      continue
    }
    const titleFolded = foldSearchDiacritics(item.title).toLowerCase()
    const contentFolded = foldSearchDiacritics(item.content).toLowerCase()
    const categoryFolded = `${SNIPPET_CATEGORY_LABELS[item.category]} ${item.category}`.toLowerCase()
    const haystack = `${titleFolded}\n${contentFolded}\n${categoryFolded}`
    if (exclude.some((term) => haystack.includes(term))) {
      continue
    }
    let score = 0
    let titleWords: string[] | null = null
    let titleInitials = ''
    let ok = true
    for (const term of include) {
      if (titleFolded === term) {
        score += 120
      } else if (titleFolded.startsWith(term)) {
        score += 90
      } else if (titleFolded.includes(term)) {
        score += 60
      } else if (categoryFolded.includes(term)) {
        score += 45
      } else if (contentFolded.includes(term)) {
        score += 25
      } else if (SNIPPET_ACRONYM_TERM_RE.test(term)) {
        if (!titleWords) {
          titleWords = getTitleWords(item.title)
          titleInitials = titleWords.length >= 2 ? titleWords.map((word) => word[0]).join('') : ''
        }
        if (titleInitials && titleInitials === term) {
          score += 40
        } else if (titleInitials && titleInitials.startsWith(term)) {
          score += 32
        } else {
          const abbr = term.length >= 3 ? findTitleAbbreviation(titleWords, term) : null
          if (abbr) {
            score += Math.max(15, 36 - abbr.cost * 4)
          } else {
            ok = false
            break
          }
        }
      } else {
        ok = false
        break
      }
    }
    if (ok) {
      matched.push({ item, score, index })
    }
  }

  if (include.length > 0) {
    matched.sort((left, right) => right.score - left.score || left.index - right.index)
  }
  return matched.map((entry) => entry.item)
}
