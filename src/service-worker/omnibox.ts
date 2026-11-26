import { buildBookmarkManagerHash } from '../shared/extension-surfaces.js'
import { findPinyinMatchIndex } from '../shared/search/pinyin-match.js'
import { buildPinyinTokensSync, getPinyinHighlightTerms, type PinyinTokens } from '../shared/search/pinyin.js'
import { normalizeSearchTextCompact } from '../shared/text.js'
import { compareByFrecency, computeOmniboxFrecencyBoost, resolveBookmarkFrecencyBoost } from '../shared/search/frecency.js'

export interface OmniboxBookmarkCandidate {
  id: string
  title: string
  url: string
  folderPath?: string
  tags?: string[]
  aliases?: string[]
  summary?: string
  notes?: string
  dateAdded?: number
  openCount?: number
  lastOpenedAt?: number
  frecencyBoost?: number
}

export interface OmniboxSuggestionResult {
  content: string
  description: string
  bookmarkId: string
  score: number
}

export interface PreparedOmniboxCandidate {
  readonly prepared: true
  candidate: OmniboxBookmarkCandidate
  content: string
  dedupeKey: string
  dateAdded: number
  titleText: string
  titleLower: string
  folderText: string
  folderLower: string
  urlLower: string
  domainLower: string
  tagValues: string[]
  tagLowerValues: string[]
  summaryText: string
  summaryLower: string
  notesText: string
  notesLower: string
  titlePinyin: PinyinTokens | null
  tagPinyin: PinyinTokens | null
  folderPinyin: PinyinTokens | null
  summaryPinyin: PinyinTokens | null
  notesPinyin: PinyinTokens | null
}

export interface OmniboxSearchWithCountResult {
  matches: OmniboxSuggestionResult[]
  totalMatches: number
}

export interface OmniboxHandlerDependencies {
  loadCandidates: () => Promise<ReadonlyArray<OmniboxBookmarkCandidate | PreparedOmniboxCandidate>>
  openUrl: (url: string, disposition: chrome.omnibox.OnInputEnteredDisposition) => Promise<void>
  getOptionsPageUrl: () => string
  recordBookmarkOpen?: (url: string, bookmarkId?: string) => Promise<void> | void
}

type PinyinMatchQuality = 'exact' | 'prefix' | 'substring' | null

interface HighlightRange {
  start: number
  end: number
}

interface ScoredOmniboxCandidate {
  candidate: OmniboxBookmarkCandidate
  content: string
  dedupeKey: string
  score: number
  dateAdded: number
}

const DEFAULT_OMNIBOX_LIMIT = 6
const MAX_TITLE_LENGTH = 80
const MAX_FOLDER_LENGTH = 40
const MAX_URL_LENGTH = 90
const MAX_DEFAULT_QUERY_LENGTH = 60
const MAX_SECONDARY_FIELD_BONUS = 4

function sanitizeOmniboxText(value: string): string {
  return String(value ?? '')
    .replace(/\s*[\r\n\t\u2028\u2029]+\s*/g, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFE\uFFFF]/g, '')
}

function truncateOmniboxText(value: string, maxLength: number): string {
  const cleaned = sanitizeOmniboxText(value).trim()
  const codePoints = Array.from(cleaned)
  if (codePoints.length <= maxLength) {
    return cleaned
  }
  if (maxLength <= 1) {
    return codePoints.slice(0, maxLength).join('')
  }
  return `${codePoints.slice(0, maxLength - 1).join('').trimEnd()}…`
}

function parseSafeHttpUrl(rawUrl: string): URL | null {
  const trimmed = String(rawUrl ?? '').trim()
  if (!/^https?:\/\//i.test(trimmed)) {
    return null
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

function buildLowerIndexMap(text: string): { lowerText: string; charStarts: number[]; charEnds: number[] } {
  let lowerText = ''
  const charStarts: number[] = []
  const charEnds: number[] = []
  for (let index = 0; index < text.length; index += 1) {
    const lowerChar = text[index].toLowerCase()
    for (let offset = 0; offset < lowerChar.length; offset += 1) {
      charStarts.push(index)
      charEnds.push(index + 1)
    }
    lowerText += lowerChar
  }
  return { lowerText, charStarts, charEnds }
}

function isPinyinQueryTerm(compactTerm: string): boolean {
  return /^[a-z]{2,}$/.test(compactTerm)
}

function matchPinyinTokens(tokens: PinyinTokens, compactTerm: string): PinyinMatchQuality {
  if (!isPinyinQueryTerm(compactTerm)) {
    return null
  }
  let best: PinyinMatchQuality = null
  for (const run of tokens.runs || []) {
    const fullIndex = findPinyinMatchIndex(run.full, compactTerm, run.syllableStarts)
    if (fullIndex >= 0) {
      if (run.full === compactTerm) {
        return 'exact'
      }
      if (fullIndex === 0) {
        best = 'prefix'
      } else if (!best) {
        best = 'substring'
      }
    }
    const initialsIndex = findPinyinMatchIndex(run.initials, compactTerm, null)
    if (initialsIndex >= 0) {
      if (run.initials === compactTerm) {
        return 'exact'
      }
      if (initialsIndex === 0) {
        best = 'prefix'
      } else if (!best) {
        best = 'substring'
      }
    }
  }
  return best
}

function isWordBoundaryMatch(text: string, matchIndex: number): boolean {
  if (matchIndex <= 0) {
    return true
  }
  return /[\s\-_/:.|,()[\]{}]/.test(text[matchIndex - 1])
}

function scoreListLiteralMatch(values: string[], termLower: string): number {
  let bestScore = 0
  for (const entry of values) {
    if (entry === termLower) {
      return 55
    }
    if (entry.startsWith(termLower)) {
      bestScore = Math.max(bestScore, 50)
    } else if (entry.includes(termLower)) {
      bestScore = Math.max(bestScore, 46)
    }
  }
  return bestScore
}

function isPreparedOmniboxCandidate(
  entry: OmniboxBookmarkCandidate | PreparedOmniboxCandidate
): entry is PreparedOmniboxCandidate {
  return Boolean(entry && typeof entry === 'object' && 'prepared' in entry && entry.prepared === true)
}

export function prepareOmniboxCandidate(
  candidate: OmniboxBookmarkCandidate,
  options: { precomputePinyin?: boolean } = {}
): PreparedOmniboxCandidate | null {
  const content = String(candidate.url ?? '').trim()
  const parsedUrl = parseSafeHttpUrl(content)
  if (!parsedUrl) {
    return null
  }

  const titleText = sanitizeOmniboxText(candidate.title || '').trim()
  const folderText = sanitizeOmniboxText(candidate.folderPath || '').trim()
  const tagValues = [...(candidate.tags || []), ...(candidate.aliases || [])]
    .map(entry => sanitizeOmniboxText(entry).trim())
    .filter(Boolean)
  const summaryText = sanitizeOmniboxText(candidate.summary || '').trim()
  const notesText = sanitizeOmniboxText(candidate.notes || '').trim()
  const shouldPrecomputePinyin = Boolean(options.precomputePinyin)

  return {
    prepared: true,
    candidate,
    content,
    dedupeKey: parsedUrl.href,
    dateAdded: Number.isFinite(candidate.dateAdded) ? Number(candidate.dateAdded) : 0,
    titleText,
    titleLower: titleText.toLowerCase(),
    folderText,
    folderLower: folderText.toLowerCase(),
    urlLower: content.toLowerCase(),
    domainLower: parsedUrl.hostname.replace(/^www\./i, '').toLowerCase(),
    tagValues,
    tagLowerValues: tagValues.map(entry => entry.toLowerCase()),
    summaryText,
    summaryLower: summaryText.toLowerCase(),
    notesText,
    notesLower: notesText.toLowerCase(),
    titlePinyin: shouldPrecomputePinyin ? buildPinyinTokensSync([titleText]) : null,
    tagPinyin: shouldPrecomputePinyin ? buildPinyinTokensSync(tagValues) : null,
    folderPinyin: shouldPrecomputePinyin ? buildPinyinTokensSync([folderText]) : null,
    summaryPinyin: shouldPrecomputePinyin ? buildPinyinTokensSync([summaryText]) : null,
    notesPinyin: shouldPrecomputePinyin ? buildPinyinTokensSync([notesText]) : null
  }
}

export function prepareOmniboxCandidates(
  candidates: readonly OmniboxBookmarkCandidate[],
  options: { precomputePinyin?: boolean } = {}
): PreparedOmniboxCandidate[] {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return []
  }
  const preparedList: PreparedOmniboxCandidate[] = []
  for (const candidate of candidates) {
    const prepared = prepareOmniboxCandidate(candidate, options)
    if (prepared) {
      preparedList.push(prepared)
    }
  }
  return preparedList
}

function scorePreparedCandidateForTerms(
  prepared: PreparedOmniboxCandidate,
  rawTerms: string[],
  fullQueryLower: string
): number {
  const {
    titleText,
    titleLower,
    folderText,
    folderLower,
    urlLower,
    domainLower,
    tagValues,
    tagLowerValues,
    summaryText,
    summaryLower,
    notesText,
    notesLower
  } = prepared

  const getTitlePinyin = (): PinyinTokens => {
    if (!prepared.titlePinyin) {
      prepared.titlePinyin = buildPinyinTokensSync([titleText])
    }
    return prepared.titlePinyin
  }
  const getTagPinyin = (): PinyinTokens => {
    if (!prepared.tagPinyin) {
      prepared.tagPinyin = buildPinyinTokensSync(tagValues)
    }
    return prepared.tagPinyin
  }
  const getFolderPinyin = (): PinyinTokens => {
    if (!prepared.folderPinyin) {
      prepared.folderPinyin = buildPinyinTokensSync([folderText])
    }
    return prepared.folderPinyin
  }
  const getSummaryPinyin = (): PinyinTokens => {
    if (!prepared.summaryPinyin) {
      prepared.summaryPinyin = buildPinyinTokensSync([summaryText])
    }
    return prepared.summaryPinyin
  }
  const getNotesPinyin = (): PinyinTokens => {
    if (!prepared.notesPinyin) {
      prepared.notesPinyin = buildPinyinTokensSync([notesText])
    }
    return prepared.notesPinyin
  }

  let totalScore = 0

  for (const rawTerm of rawTerms) {
    const termLower = rawTerm.toLowerCase()
    const compactTerm = normalizeSearchTextCompact(rawTerm)
    const pinyinEligible = isPinyinQueryTerm(compactTerm)

    let bestTermScore = 0
    let matchedFieldCount = 0

    let titleScore = 0
    if (titleLower) {
      const titleIndex = titleLower.indexOf(termLower)
      if (titleLower === termLower) {
        titleScore = 120
      } else if (titleLower.startsWith(termLower)) {
        titleScore = 100
      } else if (titleIndex >= 0) {
        titleScore = isWordBoundaryMatch(titleLower, titleIndex) ? 84 : 80
      } else if (pinyinEligible) {
        const pinyinQuality = matchPinyinTokens(getTitlePinyin(), compactTerm)
        if (pinyinQuality === 'exact') {
          titleScore = 75
        } else if (pinyinQuality === 'prefix') {
          titleScore = 70
        } else if (pinyinQuality === 'substring') {
          titleScore = 65
        }
      }
    }
    if (titleScore > 0) {
      matchedFieldCount += 1
      bestTermScore = Math.max(bestTermScore, titleScore)
    }

    let tagScore = scoreListLiteralMatch(tagLowerValues, termLower)
    if (tagScore === 0 && pinyinEligible && tagValues.length > 0) {
      const tagPinyinQuality = matchPinyinTokens(getTagPinyin(), compactTerm)
      if (tagPinyinQuality) {
        tagScore = tagPinyinQuality === 'exact' ? 44 : 42
      }
    }
    if (tagScore > 0) {
      matchedFieldCount += 1
      bestTermScore = Math.max(bestTermScore, tagScore)
    }

    let urlScore = 0
    if (domainLower === termLower || domainLower.startsWith(termLower)) {
      urlScore = 34
    } else if (urlLower.includes(termLower)) {
      urlScore = 28
    }
    if (urlScore > 0) {
      matchedFieldCount += 1
      bestTermScore = Math.max(bestTermScore, urlScore)
    }

    let folderScore = 0
    if (folderLower) {
      const folderIndex = folderLower.indexOf(termLower)
      if (folderLower === termLower || folderLower.startsWith(termLower)) {
        folderScore = 30
      } else if (folderIndex >= 0) {
        folderScore = isWordBoundaryMatch(folderLower, folderIndex) ? 28 : 26
      } else if (pinyinEligible) {
        const folderPinyinQuality = matchPinyinTokens(getFolderPinyin(), compactTerm)
        if (folderPinyinQuality) {
          folderScore = 22
        }
      }
    }
    if (folderScore > 0) {
      matchedFieldCount += 1
      bestTermScore = Math.max(bestTermScore, folderScore)
    }

    let summaryScore = 0
    if (summaryLower) {
      if (summaryLower.includes(termLower)) {
        summaryScore = 16
      } else if (pinyinEligible && matchPinyinTokens(getSummaryPinyin(), compactTerm)) {
        summaryScore = 12
      }
    }
    if (summaryScore > 0) {
      matchedFieldCount += 1
      bestTermScore = Math.max(bestTermScore, summaryScore)
    }

    let notesScore = 0
    if (notesLower) {
      if (notesLower.includes(termLower)) {
        notesScore = 24
      } else if (pinyinEligible && matchPinyinTokens(getNotesPinyin(), compactTerm)) {
        notesScore = 18
      }
    }
    if (notesScore > 0) {
      matchedFieldCount += 1
      bestTermScore = Math.max(bestTermScore, notesScore)
    }

    if (bestTermScore === 0) {
      return 0
    }

    const secondaryBonus = Math.min(MAX_SECONDARY_FIELD_BONUS, Math.max(0, matchedFieldCount - 1))
    totalScore += bestTermScore + secondaryBonus
  }

  if (fullQueryLower && titleLower) {
    if (titleLower === fullQueryLower) {
      totalScore += 40
    } else if (titleLower.startsWith(fullQueryLower)) {
      totalScore += 25
    }
  }

  return totalScore
}

function buildTitleHighlightTerms(title: string, rawTerms: string[]): string[] {
  const collected = new Set<string>()
  for (const rawTerm of rawTerms) {
    if (rawTerm) {
      collected.add(rawTerm)
    }
    const compactTerm = normalizeSearchTextCompact(rawTerm)
    if (isPinyinQueryTerm(compactTerm)) {
      for (const hanziMatch of getPinyinHighlightTerms(title, rawTerm)) {
        if (hanziMatch) {
          collected.add(hanziMatch)
        }
      }
    }
  }
  return [...collected]
}

function formatSuggestionDescription(
  candidate: OmniboxBookmarkCandidate,
  content: string,
  rawTerms: string[]
): string {
  const displayTitle = truncateOmniboxText(candidate.title || content, MAX_TITLE_LENGTH)
  const titleTerms = rawTerms.length > 0 ? buildTitleHighlightTerms(displayTitle, rawTerms) : []
  const highlightedTitle = formatOmniboxHighlightedText(displayTitle, titleTerms)

  const truncatedFolder = candidate.folderPath
    ? truncateOmniboxText(candidate.folderPath, MAX_FOLDER_LENGTH)
    : ''
  const folderPart = truncatedFolder ? `<dim> · ${escapeOmniboxXml(truncatedFolder)}</dim>` : ''

  const truncatedUrl = truncateOmniboxText(content, MAX_URL_LENGTH)
  const highlightedUrl = formatOmniboxHighlightedText(truncatedUrl, rawTerms)

  return `${highlightedTitle}${folderPart} — <url>${highlightedUrl}</url>`
}

function setDefaultSuggestionSafely(
  omniboxApi: typeof chrome.omnibox,
  suggestion: { description: string }
): void {
  if (typeof omniboxApi.setDefaultSuggestion !== 'function') {
    return
  }
  try {
    const maybePromise = omniboxApi.setDefaultSuggestion(suggestion)
    if (maybePromise && typeof maybePromise.catch === 'function') {
      maybePromise.catch(() => {})
    }
  } catch {
    return
  }
}

export function escapeOmniboxXml(value: string): string {
  return sanitizeOmniboxText(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function formatOmniboxHighlightedText(text: string, terms: string[]): string {
  const sanitizedText = sanitizeOmniboxText(text)
  if (!sanitizedText) {
    return ''
  }

  const needles = [
    ...new Set(
      (terms || [])
        .map(term => sanitizeOmniboxText(term).trim().toLowerCase())
        .filter(Boolean)
    )
  ]
  if (needles.length === 0) {
    return escapeOmniboxXml(sanitizedText)
  }

  const { lowerText, charStarts, charEnds } = buildLowerIndexMap(sanitizedText)
  const ranges: HighlightRange[] = []

  for (const needle of needles) {
    let searchFrom = 0
    while (searchFrom < lowerText.length) {
      const matchIndex = lowerText.indexOf(needle, searchFrom)
      if (matchIndex < 0) {
        break
      }
      const rangeStart = charStarts[matchIndex]
      const rangeEnd = charEnds[matchIndex + needle.length - 1]
      if (rangeStart !== undefined && rangeEnd !== undefined && rangeEnd > rangeStart) {
        ranges.push({ start: rangeStart, end: rangeEnd })
      }
      searchFrom = matchIndex + Math.max(1, needle.length)
    }
  }

  if (ranges.length === 0) {
    return escapeOmniboxXml(sanitizedText)
  }

  ranges.sort((left, right) => left.start - right.start || right.end - left.end)

  const mergedRanges: HighlightRange[] = []
  for (const range of ranges) {
    const previous = mergedRanges[mergedRanges.length - 1]
    if (!previous || range.start > previous.end) {
      mergedRanges.push({ start: range.start, end: range.end })
    } else if (range.end > previous.end) {
      previous.end = range.end
    }
  }

  let output = ''
  let cursor = 0
  for (const range of mergedRanges) {
    if (range.start > cursor) {
      output += escapeOmniboxXml(sanitizedText.slice(cursor, range.start))
    }
    output += `<match>${escapeOmniboxXml(sanitizedText.slice(range.start, range.end))}</match>`
    cursor = range.end
  }
  if (cursor < sanitizedText.length) {
    output += escapeOmniboxXml(sanitizedText.slice(cursor))
  }
  return output
}

export function searchBookmarksForOmniboxWithCount(
  query: string,
  candidates: ReadonlyArray<OmniboxBookmarkCandidate | PreparedOmniboxCandidate>,
  limit = DEFAULT_OMNIBOX_LIMIT
): OmniboxSearchWithCountResult {
  const normalizedLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : DEFAULT_OMNIBOX_LIMIT
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return { matches: [], totalMatches: 0 }
  }

  const cleanedQuery = sanitizeOmniboxText(query).trim()
  const rawTerms = cleanedQuery ? cleanedQuery.split(/\s+/).filter(Boolean) : []
  const fullQueryLower = cleanedQuery.toLowerCase()

  const scoredCandidates: ScoredOmniboxCandidate[] = []

  for (const rawEntry of candidates) {
    const prepared = isPreparedOmniboxCandidate(rawEntry)
      ? rawEntry
      : prepareOmniboxCandidate(rawEntry)
    if (!prepared) {
      continue
    }

    if (rawTerms.length === 0) {
      scoredCandidates.push({
        candidate: prepared.candidate,
        content: prepared.content,
        dedupeKey: prepared.dedupeKey,
        score: resolveBookmarkFrecencyBoost(prepared.candidate),
        dateAdded: prepared.dateAdded
      })
      continue
    }

    const baseScore = scorePreparedCandidateForTerms(prepared, rawTerms, fullQueryLower)
    if (baseScore > 0) {
      scoredCandidates.push({
        candidate: prepared.candidate,
        content: prepared.content,
        dedupeKey: prepared.dedupeKey,
        score: baseScore + computeOmniboxFrecencyBoost(prepared.candidate),
        dateAdded: prepared.dateAdded
      })
    }
  }

  scoredCandidates.sort((left, right) => {
    if (right.score !== left.score) {
      return right.score - left.score
    }
    const frecencyDelta = compareByFrecency(left.candidate, right.candidate)
    if (frecencyDelta !== 0) {
      return frecencyDelta
    }
    if (right.dateAdded !== left.dateAdded) {
      return right.dateAdded - left.dateAdded
    }
    return String(left.candidate.id).localeCompare(String(right.candidate.id))
  })

  const results: OmniboxSuggestionResult[] = []
  const seenKeys = new Set<string>()
  const seenContents = new Set<string>()
  let totalMatches = 0

  for (const entry of scoredCandidates) {
    if (seenKeys.has(entry.dedupeKey) || seenContents.has(entry.content)) {
      continue
    }
    seenKeys.add(entry.dedupeKey)
    seenContents.add(entry.content)
    totalMatches += 1
    if (results.length < normalizedLimit) {
      results.push({
        content: entry.content,
        description: formatSuggestionDescription(entry.candidate, entry.content, rawTerms),
        bookmarkId: entry.candidate.id,
        score: entry.score
      })
    }
  }

  return { matches: results, totalMatches }
}

export function searchBookmarksForOmnibox(
  query: string,
  candidates: ReadonlyArray<OmniboxBookmarkCandidate | PreparedOmniboxCandidate>,
  limit = DEFAULT_OMNIBOX_LIMIT
): OmniboxSuggestionResult[] {
  return searchBookmarksForOmniboxWithCount(query, candidates, limit).matches
}

export function buildOmniboxDefaultSuggestion(query: string, matchCount: number): { description: string } {
  const cleanedQuery = truncateOmniboxText(query, MAX_DEFAULT_QUERY_LENGTH)
  if (!cleanedQuery) {
    return {
      description: '输入关键词搜索 Curator 书签（支持拼音、目录和标签）'
    }
  }
  const escapedQuery = escapeOmniboxXml(cleanedQuery)
  const safeMatchCount = Number.isFinite(matchCount) ? Math.max(0, Math.floor(matchCount)) : 0
  if (safeMatchCount > 0) {
    return {
      description: `按回车在 Curator 中搜索 <match>${escapedQuery}</match>（找到 ${safeMatchCount} 条匹配）`
    }
  }
  return {
    description: `在 Curator 书签管理中搜索 <match>${escapedQuery}</match>`
  }
}

export function resolveOmniboxEnteredTarget(
  text: string,
  optionsPageUrl: string
): { kind: 'bookmark' | 'manager-search'; url: string } {
  const trimmed = String(text ?? '').trim()
  if (trimmed && !/\s/.test(trimmed) && parseSafeHttpUrl(trimmed)) {
    return {
      kind: 'bookmark',
      url: trimmed
    }
  }
  const baseOptionsUrl = String(optionsPageUrl ?? '').replace(/#.*$/, '')
  const targetHash = trimmed
    ? buildBookmarkManagerHash({ query: trimmed })
    : buildBookmarkManagerHash()
  return {
    kind: 'manager-search',
    url: `${baseOptionsUrl}${targetHash}`
  }
}

export function selectBestOmniboxCandidateForUrl(
  url: string,
  candidates: ReadonlyArray<PreparedOmniboxCandidate>,
  preferredBookmarkId?: string
): PreparedOmniboxCandidate | null {
  const trimmedUrl = String(url || '').trim()
  if (!trimmedUrl) return null
  const matching = candidates.filter(
    (entry) => entry.content === trimmedUrl || entry.candidate.url === trimmedUrl
  )
  if (!matching.length) return null
  const normalizedPreferredId = String(preferredBookmarkId || '').trim()
  if (normalizedPreferredId) {
    const exact = matching.find((entry) => String(entry.candidate.id) === normalizedPreferredId)
    if (exact) return exact
  }
  matching.sort((left, right) => {
    const frecencyDelta = compareByFrecency(left.candidate, right.candidate)
    if (frecencyDelta !== 0) return frecencyDelta
    if (right.dateAdded !== left.dateAdded) return right.dateAdded - left.dateAdded
    return String(left.candidate.id).localeCompare(String(right.candidate.id))
  })
  return matching[0]
}

export function registerOmniboxHandlers(deps: OmniboxHandlerDependencies): void {
  const omniboxApi = globalThis.chrome?.omnibox
  if (!omniboxApi) {
    return
  }

  let latestRequestSequence = 0
  let lastSuggestedBookmarkIds = new Map<string, string>()

  setDefaultSuggestionSafely(omniboxApi, buildOmniboxDefaultSuggestion('', 0))

  omniboxApi.onInputStarted?.addListener(() => {
    latestRequestSequence += 1
    lastSuggestedBookmarkIds.clear()
    setDefaultSuggestionSafely(omniboxApi, buildOmniboxDefaultSuggestion('', 0))
  })

  omniboxApi.onInputCancelled?.addListener(() => {
    latestRequestSequence += 1
    lastSuggestedBookmarkIds.clear()
  })

  omniboxApi.onInputChanged?.addListener((text, suggest) => {
    latestRequestSequence += 1
    const requestSequence = latestRequestSequence

    void Promise.resolve()
      .then(() => deps.loadCandidates())
      .then(candidates => {
        if (requestSequence !== latestRequestSequence) {
          return
        }
        const { matches, totalMatches } = searchBookmarksForOmniboxWithCount(text, candidates)
        lastSuggestedBookmarkIds = new Map(matches.map((item) => [item.content, item.bookmarkId]))
        setDefaultSuggestionSafely(omniboxApi, buildOmniboxDefaultSuggestion(text, totalMatches))
        suggest(
          matches.map(item => ({
            content: item.content,
            description: item.description
          }))
        )
      })
      .catch(() => {
        if (requestSequence !== latestRequestSequence) {
          return
        }
        setDefaultSuggestionSafely(omniboxApi, buildOmniboxDefaultSuggestion(text, 0))
        suggest([])
      })
  })

  omniboxApi.onInputEntered?.addListener((text, disposition) => {
    latestRequestSequence += 1
    const target = resolveOmniboxEnteredTarget(text, deps.getOptionsPageUrl())
    const suggestedBookmarkId = lastSuggestedBookmarkIds.get(target.url)
    lastSuggestedBookmarkIds.clear()
    if (target.kind === 'bookmark' && deps.recordBookmarkOpen) {
      void Promise.resolve(deps.recordBookmarkOpen(target.url, suggestedBookmarkId)).catch((error) => {
        console.warn('[omnibox] recordBookmarkOpen failed', error)
      })
    }
    void Promise.resolve(
      deps.openUrl(target.url, disposition as chrome.omnibox.OnInputEnteredDisposition)
    ).catch((error) => {
      console.warn('[omnibox] openUrl failed', error)
    })
  })
}
