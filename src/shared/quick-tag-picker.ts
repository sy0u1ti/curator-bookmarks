import {
  BOOKMARK_TAG_TAG_TEXT_LIMIT,
  BOOKMARK_TAG_TAGS_LIMIT,
  normalizeBookmarkTags,
  type BookmarkTagIndex,
  type BookmarkTagRecord
} from './bookmark-tags.js'
import { findPinyinMatchIndex } from './search/pinyin-match.js'
import { buildPinyinTokensSync } from './search/pinyin.js'
import { foldSearchDiacritics, normalizeSearchTextCompact } from './text.js'

export interface QuickTagOption {
  tag: string
  checked: boolean
  aiSuggested: boolean
  count: number
}

export interface QuickTagCreateCandidate {
  tag: string
  normalizedTags: string[]
  canCreate: boolean
  error: string
}

export interface TagInputCandidate {
  tag: string
  aiSuggested: boolean
  count: number
}

export interface TagInputCandidatesResult {
  candidates: TagInputCandidate[]
  createCandidate: QuickTagCreateCandidate | null
  alreadyAddedTag: string
  limitReached: boolean
}

export type QuickTagToggleResult =
  | {
      ok: true
      action: 'added' | 'removed'
      nextTags: string[]
    }
  | {
      ok: false
      error: string
    }

const TAG_TOKEN_PATTERN = /(^|\s)(tag|tags|标签):(?:"([^"]+)"|'([^']+)'|([^\s]+))/gi

function stripHashPrefix(raw: unknown): string {
  return String(raw || '').trim().replace(/^#+/, '').trim()
}

function matchesQuickTagPinyin(label: string, compactQuery: string): boolean {
  if (!/^[a-z]{2,}$/.test(compactQuery)) return false
  const tokens = buildPinyinTokensSync([label])
  for (const run of tokens.runs || []) {
    if (findPinyinMatchIndex(run.full, compactQuery, run.syllableStarts) >= 0) return true
    if (findPinyinMatchIndex(run.initials, compactQuery, null) >= 0) return true
  }
  return false
}

function matchesQuickTagInitials(label: string, compactQuery: string): boolean {
  if (!/^[a-z0-9]{2,12}$/.test(compactQuery)) return false
  const words = foldSearchDiacritics(label)
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .match(/[a-z0-9]+/g)
  if (!words || words.length < 2) return false
  const initials = words.map((word) => word[0]).join('')
  return initials.startsWith(compactQuery) || initials.includes(compactQuery)
}

export function collectQuickTagOptions(
  index: BookmarkTagIndex | null | undefined,
  record: BookmarkTagRecord | null | undefined,
  currentManualTags: readonly string[],
  rawQuery = '',
  limit = 40
): QuickTagOption[] {
  const query = foldSearchDiacritics(stripHashPrefix(rawQuery)).toLowerCase()
  const compactQuery = normalizeSearchTextCompact(stripHashPrefix(rawQuery))
  const pinyinEligible = /^[a-z]{2,}$/.test(compactQuery)
  const initialsEligible = /^[a-z0-9]{2,12}$/.test(compactQuery)
  const checkedKeys = new Set<string>()
  const normalizedManual = normalizeBookmarkTags(currentManualTags, BOOKMARK_TAG_TAGS_LIMIT)
  for (const tag of normalizedManual) {
    checkedKeys.add(tag.toLowerCase())
  }

  const aiKeys = new Set<string>()
  const aiTags = normalizeBookmarkTags(record?.tags, BOOKMARK_TAG_TAGS_LIMIT)
  for (const tag of aiTags) {
    aiKeys.add(tag.toLowerCase())
  }

  const stats = new Map<string, { label: string; count: number; manualCount: number }>()
  if (index?.records) {
    for (const entry of Object.values(index.records)) {
      const seenForRecord = new Set<string>()
      const manualList = Array.isArray(entry.manualTags) ? entry.manualTags : []
      const aiList = Array.isArray(entry.tags) ? entry.tags : []
      for (const tag of manualList) {
        const key = tag.toLowerCase()
        if (seenForRecord.has(key)) continue
        seenForRecord.add(key)
        const prev = stats.get(key)
        if (prev) {
          prev.count += 1
          prev.manualCount += 1
          if (prev.manualCount === 1) prev.label = tag
        } else {
          stats.set(key, { label: tag, count: 1, manualCount: 1 })
        }
      }
      for (const tag of aiList) {
        const key = tag.toLowerCase()
        if (seenForRecord.has(key)) continue
        seenForRecord.add(key)
        const prev = stats.get(key)
        if (prev) {
          prev.count += 1
        } else {
          stats.set(key, { label: tag, count: 1, manualCount: 0 })
        }
      }
    }
  }

  for (const tag of normalizedManual) {
    const key = tag.toLowerCase()
    if (!stats.has(key)) {
      stats.set(key, { label: tag, count: 1, manualCount: 1 })
    }
  }
  for (const tag of aiTags) {
    const key = tag.toLowerCase()
    if (!stats.has(key)) {
      stats.set(key, { label: tag, count: 1, manualCount: 0 })
    }
  }

  const options: Array<QuickTagOption & { manualCount: number; matchRank: number }> = []
  for (const [key, entry] of stats.entries()) {
    const lower = foldSearchDiacritics(entry.label).toLowerCase()
    let matchRank = 0
    if (query) {
      if (lower === query) matchRank = 4
      else if (lower.startsWith(query)) matchRank = 3
      else if (lower.includes(query)) matchRank = 2
      else if (pinyinEligible && matchesQuickTagPinyin(entry.label, compactQuery)) matchRank = 1
      else if (initialsEligible && matchesQuickTagInitials(entry.label, compactQuery)) matchRank = 1
      else continue
    }
    const checked = checkedKeys.has(key)
    const aiSuggested = !checked && aiKeys.has(key)
    options.push({
      tag: entry.label,
      checked,
      aiSuggested,
      count: entry.count,
      manualCount: entry.manualCount,
      matchRank
    })
  }

  options.sort((left, right) => {
    if (query && right.matchRank !== left.matchRank) {
      return right.matchRank - left.matchRank
    }
    if (left.checked !== right.checked) {
      return left.checked ? -1 : 1
    }
    if (left.aiSuggested !== right.aiSuggested) {
      return left.aiSuggested ? -1 : 1
    }
    if (right.manualCount !== left.manualCount) {
      return right.manualCount - left.manualCount
    }
    if (right.count !== left.count) {
      return right.count - left.count
    }
    return left.tag.localeCompare(right.tag, 'zh-Hans-CN')
  })

  return options.slice(0, Math.max(0, limit)).map(({ tag, checked, aiSuggested, count }) => ({
    tag,
    checked,
    aiSuggested,
    count
  }))
}

export function resolveQuickTagCreateCandidate(
  rawQuery: string,
  existingOptions: readonly QuickTagOption[],
  currentManualTags: readonly string[]
): QuickTagCreateCandidate | null {
  const cleaned = stripHashPrefix(rawQuery)
  if (!cleaned) {
    return null
  }

  const existingKeys = new Set(existingOptions.map((item) => item.tag.toLowerCase()))
  const currentKeys = new Set(currentManualTags.map((tag) => tag.toLowerCase()))
  if (existingKeys.has(cleaned.toLowerCase())) {
    return null
  }

  if (cleaned.length > BOOKMARK_TAG_TAG_TEXT_LIMIT) {
    return {
      tag: cleaned,
      normalizedTags: [],
      canCreate: false,
      error: `单个标签最多 ${BOOKMARK_TAG_TAG_TEXT_LIMIT} 个字符。`
    }
  }

  const normalized = normalizeBookmarkTags([cleaned], BOOKMARK_TAG_TAGS_LIMIT)
  if (!normalized.length) {
    return {
      tag: cleaned,
      normalizedTags: [],
      canCreate: false,
      error: '请输入更具体的标签名称。'
    }
  }

  const novelTags = normalized.filter((tag) => !existingKeys.has(tag.toLowerCase()))
  if (!novelTags.length) {
    return null
  }

  const addedCount = normalized.filter((tag) => !currentKeys.has(tag.toLowerCase())).length
  if (currentManualTags.length + addedCount > BOOKMARK_TAG_TAGS_LIMIT) {
    return {
      tag: novelTags.join('、'),
      normalizedTags: normalized,
      canCreate: false,
      error: `单条书签最多 ${BOOKMARK_TAG_TAGS_LIMIT} 个标签。`
    }
  }

  return {
    tag: novelTags.join('、'),
    normalizedTags: normalized,
    canCreate: true,
    error: ''
  }
}

export function collectTagInputCandidates(
  index: BookmarkTagIndex | null | undefined,
  record: BookmarkTagRecord | null | undefined,
  currentManualTags: readonly string[],
  rawQuery = '',
  limit = 40
): TagInputCandidatesResult {
  const normalizedManual = normalizeBookmarkTags(currentManualTags, BOOKMARK_TAG_TAGS_LIMIT)
  const limitReached = normalizedManual.length >= BOOKMARK_TAG_TAGS_LIMIT
  const cleaned = stripHashPrefix(rawQuery)
  const cleanedLower = cleaned.toLowerCase()
  const alreadyAddedTag = cleaned
    ? normalizedManual.find((tag) => tag.toLowerCase() === cleanedLower) ?? ''
    : ''

  const allMatched = collectQuickTagOptions(
    index,
    record,
    normalizedManual,
    rawQuery,
    Math.max(limit + normalizedManual.length, 60)
  )

  const candidates: TagInputCandidate[] = []
  for (const option of allMatched) {
    if (option.checked) continue
    candidates.push({
      tag: option.tag,
      aiSuggested: option.aiSuggested,
      count: option.count
    })
    if (candidates.length >= limit) break
  }

  const createCandidate = alreadyAddedTag
    ? null
    : resolveQuickTagCreateCandidate(rawQuery, allMatched, normalizedManual)

  return {
    candidates,
    createCandidate,
    alreadyAddedTag,
    limitReached
  }
}

export function toggleQuickTagValue(
  currentManualTags: readonly string[],
  rawTag: string
): QuickTagToggleResult {
  const cleaned = stripHashPrefix(rawTag)
  if (!cleaned) {
    return { ok: false, error: '标签不能为空。' }
  }

  const normalizedCurrent = normalizeBookmarkTags(currentManualTags, BOOKMARK_TAG_TAGS_LIMIT)
  const targetLower = cleaned.toLowerCase()
  const existingIndex = normalizedCurrent.findIndex((tag) => tag.toLowerCase() === targetLower)
  if (existingIndex >= 0) {
    return {
      ok: true,
      action: 'removed',
      nextTags: normalizedCurrent.filter((_, index) => index !== existingIndex)
    }
  }

  if (cleaned.length > BOOKMARK_TAG_TAG_TEXT_LIMIT) {
    return { ok: false, error: `单个标签最多 ${BOOKMARK_TAG_TAG_TEXT_LIMIT} 个字符。` }
  }

  const normalizedInput = normalizeBookmarkTags([cleaned], BOOKMARK_TAG_TAGS_LIMIT)
  if (!normalizedInput.length) {
    return { ok: false, error: '请输入更具体的标签名称。' }
  }

  const currentKeys = new Set(normalizedCurrent.map((tag) => tag.toLowerCase()))
  const toAdd = normalizedInput.filter((tag) => !currentKeys.has(tag.toLowerCase()))
  if (!toAdd.length) {
    const removalKeys = new Set(normalizedInput.map((tag) => tag.toLowerCase()))
    return {
      ok: true,
      action: 'removed',
      nextTags: normalizedCurrent.filter((tag) => !removalKeys.has(tag.toLowerCase()))
    }
  }

  if (normalizedCurrent.length + toAdd.length > BOOKMARK_TAG_TAGS_LIMIT) {
    return { ok: false, error: `单条书签最多 ${BOOKMARK_TAG_TAGS_LIMIT} 个标签。` }
  }

  return {
    ok: true,
    action: 'added',
    nextTags: [...normalizedCurrent, ...toAdd]
  }
}

export function formatTagSearchToken(rawTag: string): string {
  const cleaned = stripHashPrefix(rawTag).replace(/"/g, '').trim()
  if (!cleaned) return ''
  return /\s/.test(cleaned) ? `tag:"${cleaned}"` : `tag:${cleaned}`
}

function normalizeTagFilterValue(value: string): string {
  return stripHashPrefix(value).toLowerCase()
}

export function isTagFilterActiveInQuery(rawQuery: string, rawTag: string): boolean {
  const target = normalizeTagFilterValue(rawTag)
  if (!target) return false
  const query = String(rawQuery || '')
  TAG_TOKEN_PATTERN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = TAG_TOKEN_PATTERN.exec(query)) !== null) {
    const value = match[3] ?? match[4] ?? match[5] ?? ''
    if (normalizeTagFilterValue(value) === target) {
      return true
    }
  }
  return false
}

export function toggleTagSearchFilterQuery(
  rawQuery: string,
  rawTag: string
): { active: boolean; nextQuery: string } {
  const token = formatTagSearchToken(rawTag)
  const target = normalizeTagFilterValue(rawTag)
  const source = String(rawQuery || '')
  if (!token || !target) {
    return { active: false, nextQuery: source.trim() }
  }

  let removed = false
  TAG_TOKEN_PATTERN.lastIndex = 0
  const stripped = source.replace(
    TAG_TOKEN_PATTERN,
    (full, leading: string, _op: string, dq?: string, sq?: string, bare?: string) => {
      const value = dq ?? sq ?? bare ?? ''
      if (normalizeTagFilterValue(value) === target) {
        removed = true
        return leading ? ' ' : ''
      }
      return full
    }
  )

  if (removed) {
    return {
      active: false,
      nextQuery: stripped.replace(/\s{2,}/g, ' ').trim()
    }
  }

  const trimmed = source.trim()
  return {
    active: true,
    nextQuery: trimmed ? `${trimmed} ${token}` : token
  }
}
