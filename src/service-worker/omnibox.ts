import { buildBookmarkManagerHash } from '../shared/extension-surfaces.js'
import {
  isParameterizedBookmarkUrl,
  resolveFastPathQuicklinkMatch,
  type FastPathQuicklinkMatch
} from '../shared/parameterized-bookmark.js'
import { matchesSearchSiteFilter, parseSearchQuery, type ParsedSearchQuery } from '../shared/search-query.js'
import { findChineseTitleFragment, findTitleAbbreviation, getTitleWords } from '../shared/search/fuzzy-title.js'
import { findPinyinMatchIndex } from '../shared/search/pinyin-match.js'
import { buildPinyinTokensSync, getPinyinHighlightTerms, type PinyinTokens } from '../shared/search/pinyin.js'
import { foldSearchDiacritics, normalizeSearchTextCompact } from '../shared/text.js'
import { compareByFrecency, computeOmniboxFrecencyBoost, resolveBookmarkFrecencyBoost } from '../shared/search/frecency.js'

export interface OmniboxBookmarkCandidate {
  id: string
  title: string
  url: string
  folderPath?: string
  tags?: string[]
  aliases?: string[]
  summary?: string
  headings?: string[]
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
  isFastPath?: boolean
  isParameterizedTemplate?: boolean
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
  isParameterized: boolean
  tagValues: string[]
  tagLowerValues: string[]
  strictTagValues: string[]
  strictTagLowerValues: string[]
  summaryText: string
  summaryLower: string
  headingsText: string
  headingsLower: string
  notesText: string
  notesLower: string
  titleWords: string[] | null
  titlePinyin: PinyinTokens | null
  tagPinyin: PinyinTokens | null
  strictTagPinyin: PinyinTokens | null
  folderPinyin: PinyinTokens | null
  summaryPinyin: PinyinTokens | null
  headingsPinyin: PinyinTokens | null
  notesPinyin: PinyinTokens | null
}

export interface OmniboxSearchWithCountResult {
  matches: OmniboxSuggestionResult[]
  totalMatches: number
  fastPathMatch?: FastPathQuicklinkMatch | null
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
  isParameterized: boolean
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

const PARAM_PROBE_RE = /%s|(?:%7[bB]|\{)[^{}\s/?#&=:]{1,72}?(?:%7[dD]|\})/g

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

function parseCandidateHttpUrl(rawUrl: string): { parsedUrl: URL; isParameterized: boolean } | null {
  const isParameterized = isParameterizedBookmarkUrl(rawUrl)
  const direct = parseSafeHttpUrl(rawUrl)
  if (direct) return { parsedUrl: direct, isParameterized }
  if (!isParameterized) return null
  const probed = parseSafeHttpUrl(String(rawUrl ?? '').replace(PARAM_PROBE_RE, 'placeholder'))
  return probed ? { parsedUrl: probed, isParameterized: true } : null
}

function buildLowerIndexMap(text: string): { lowerText: string; charStarts: number[]; charEnds: number[] } {
  let lowerText = ''
  const charStarts: number[] = []
  const charEnds: number[] = []
  for (let index = 0; index < text.length; index += 1) {
    const foldedChar = foldSearchDiacritics(text[index]).toLowerCase()
    if (foldedChar.length === 0) {
      for (let back = charEnds.length - 1; back >= 0 && charEnds[back] === index; back -= 1) {
        charEnds[back] = index + 1
      }
      continue
    }
    for (let offset = 0; offset < foldedChar.length; offset += 1) {
      charStarts.push(index)
      charEnds.push(index + 1)
    }
    lowerText += foldedChar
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
  const parsedMeta = parseCandidateHttpUrl(content)
  if (!parsedMeta) {
    return null
  }
  const { parsedUrl, isParameterized } = parsedMeta

  const titleText = sanitizeOmniboxText(candidate.title || '').trim()
  const folderText = sanitizeOmniboxText(candidate.folderPath || '').trim()
  const strictTagValues = (candidate.tags || [])
    .map(entry => sanitizeOmniboxText(entry).replace(/^#+/, '').trim())
    .filter(Boolean)
  const tagValues = [...(candidate.tags || []), ...(candidate.aliases || [])]
    .map(entry => sanitizeOmniboxText(entry).trim())
    .filter(Boolean)
  const summaryText = sanitizeOmniboxText(candidate.summary || '').trim()
  const headingsText = (candidate.headings || [])
    .map(entry => sanitizeOmniboxText(entry).trim())
    .filter(Boolean)
    .join(' ')
  const notesText = sanitizeOmniboxText(candidate.notes || '').trim()
  const shouldPrecomputePinyin = Boolean(options.precomputePinyin)

  return {
    prepared: true,
    candidate,
    content,
    dedupeKey: isParameterized ? `param:${candidate.id}:${parsedUrl.href}` : parsedUrl.href,
    dateAdded: Number.isFinite(candidate.dateAdded) ? Number(candidate.dateAdded) : 0,
    isParameterized,
    titleText,
    titleLower: foldSearchDiacritics(titleText).toLowerCase(),
    folderText,
    folderLower: foldSearchDiacritics(folderText).toLowerCase(),
    urlLower: content.toLowerCase(),
    domainLower: parsedUrl.hostname.replace(/^www\./i, '').toLowerCase(),
    tagValues,
    tagLowerValues: tagValues.map(entry => foldSearchDiacritics(entry).toLowerCase()),
    strictTagValues,
    strictTagLowerValues: strictTagValues.map(entry => foldSearchDiacritics(entry).toLowerCase()),
    summaryText,
    summaryLower: foldSearchDiacritics(summaryText).toLowerCase(),
    headingsText,
    headingsLower: foldSearchDiacritics(headingsText).toLowerCase(),
    notesText,
    notesLower: foldSearchDiacritics(notesText).toLowerCase(),
    titleWords: null,
    titlePinyin: shouldPrecomputePinyin ? buildPinyinTokensSync([titleText]) : null,
    tagPinyin: shouldPrecomputePinyin ? buildPinyinTokensSync(tagValues) : null,
    strictTagPinyin: shouldPrecomputePinyin ? buildPinyinTokensSync(strictTagValues) : null,
    folderPinyin: shouldPrecomputePinyin ? buildPinyinTokensSync([folderText]) : null,
    summaryPinyin: shouldPrecomputePinyin ? buildPinyinTokensSync([summaryText]) : null,
    headingsPinyin: shouldPrecomputePinyin ? buildPinyinTokensSync([headingsText]) : null,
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
    headingsText,
    headingsLower,
    notesText,
    notesLower
  } = prepared

  const getTitleWordsLazy = () => (prepared.titleWords ??= getTitleWords(titleText))
  const getTitlePinyin = () => (prepared.titlePinyin ??= buildPinyinTokensSync([titleText]))
  const getTagPinyin = () => (prepared.tagPinyin ??= buildPinyinTokensSync(tagValues))
  const getFolderPinyin = () => (prepared.folderPinyin ??= buildPinyinTokensSync([folderText]))
  const getSummaryPinyin = () => (prepared.summaryPinyin ??= buildPinyinTokensSync([summaryText]))
  const getHeadingsPinyin = () => (prepared.headingsPinyin ??= buildPinyinTokensSync([headingsText]))
  const getNotesPinyin = () => (prepared.notesPinyin ??= buildPinyinTokensSync([notesText]))

  let totalScore = 0

  for (const rawTerm of rawTerms) {
    const termLower = foldSearchDiacritics(rawTerm).toLowerCase()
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
      } else {
        if (pinyinEligible) {
          const pinyinQuality = matchPinyinTokens(getTitlePinyin(), compactTerm)
          if (pinyinQuality === 'exact') {
            titleScore = 75
          } else if (pinyinQuality === 'prefix') {
            titleScore = 70
          } else if (pinyinQuality === 'substring') {
            titleScore = 65
          }
        }
        if (titleScore === 0 && compactTerm.length >= 3) {
          const abbr = findTitleAbbreviation(getTitleWordsLazy(), compactTerm)
          if (abbr) {
            titleScore = Math.max(56, Math.round(64 - Math.min(8, Math.max(0, abbr.cost - 2) * 3)))
          } else {
            const cnFrag = findChineseTitleFragment(titleLower, compactTerm)
            if (cnFrag) {
              titleScore = Math.max(56, Math.round(63 - Math.min(7, Math.max(0, cnFrag.cost - 1) * 3)))
            }
          }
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

    let headingsScore = 0
    if (headingsLower) {
      if (headingsLower.includes(termLower)) {
        headingsScore = 22
      } else if (pinyinEligible && matchPinyinTokens(getHeadingsPinyin(), compactTerm)) {
        headingsScore = 16
      }
    }
    if (headingsScore > 0) {
      matchedFieldCount += 1
      bestTermScore = Math.max(bestTermScore, headingsScore)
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
  const foldedTitleLower = foldSearchDiacritics(title).toLowerCase()
  let cachedWords: string[] | null = null
  for (const rawTerm of rawTerms) {
    if (rawTerm) {
      collected.add(rawTerm)
    }
    const foldedTermLower = foldSearchDiacritics(rawTerm).toLowerCase()
    const compactTerm = normalizeSearchTextCompact(rawTerm)
    let matchedPinyin = false
    if (isPinyinQueryTerm(compactTerm)) {
      for (const hanziMatch of getPinyinHighlightTerms(title, rawTerm)) {
        if (hanziMatch) {
          collected.add(hanziMatch)
          matchedPinyin = true
        }
      }
    }
    if (!matchedPinyin && foldedTermLower && !foldedTitleLower.includes(foldedTermLower) && compactTerm.length >= 3) {
      cachedWords ??= getTitleWords(title)
      const abbr = findTitleAbbreviation(cachedWords, compactTerm)
      if (abbr) {
        for (const word of abbr.terms) collected.add(word)
      } else {
        const cnFrag = findChineseTitleFragment(foldedTitleLower, compactTerm)
        if (cnFrag) {
          for (const chunk of cnFrag.terms) collected.add(chunk)
        }
      }
    }
  }
  return [...collected]
}

function formatSuggestionDescription(
  candidate: OmniboxBookmarkCandidate,
  displayUrl: string,
  rawTerms: string[],
  isParameterizedTemplate = false
): string {
  const displayTitle = truncateOmniboxText(candidate.title || displayUrl, MAX_TITLE_LENGTH)
  const titleTerms = rawTerms.length > 0 ? buildTitleHighlightTerms(displayTitle, rawTerms) : []
  const highlightedTitle = formatOmniboxHighlightedText(displayTitle, titleTerms)
  const paramBadge = isParameterizedTemplate ? '<dim> · 动态参数（回车填写）</dim>' : ''

  const truncatedFolder = candidate.folderPath
    ? truncateOmniboxText(candidate.folderPath, MAX_FOLDER_LENGTH)
    : ''
  const folderPart = truncatedFolder ? `<dim> · ${escapeOmniboxXml(truncatedFolder)}</dim>` : ''

  const truncatedUrl = truncateOmniboxText(displayUrl, MAX_URL_LENGTH)
  const highlightedUrl = formatOmniboxHighlightedText(truncatedUrl, rawTerms)

  return `${highlightedTitle}${paramBadge}${folderPart} — <url>${highlightedUrl}</url>`
}

function formatFastPathSuggestionDescription(
  match: FastPathQuicklinkMatch,
  folderPath?: string
): string {
  const displayTitle = truncateOmniboxText(match.title || match.expandedUrl, MAX_TITLE_LENGTH)
  const displayArg = truncateOmniboxText(match.argument, 48)
  const truncatedFolder = folderPath ? truncateOmniboxText(folderPath, MAX_FOLDER_LENGTH) : ''
  const folderPart = truncatedFolder ? `<dim> · ${escapeOmniboxXml(truncatedFolder)}</dim>` : ''
  const truncatedUrl = truncateOmniboxText(match.expandedUrl, MAX_URL_LENGTH)
  const encodedArg = encodeURIComponent(match.argument)
  const highlightedUrl = formatOmniboxHighlightedText(
    truncatedUrl,
    encodedArg && encodedArg !== match.argument ? [match.argument, encodedArg] : [match.argument]
  )
  return `${escapeOmniboxXml(displayTitle)}：<match>${escapeOmniboxXml(displayArg)}</match>${folderPart} — <url>${highlightedUrl}</url>`
}

function hasOmniboxStructuredFilters(parsed: ParsedSearchQuery): boolean {
  return Boolean(
    parsed.tagFilters.length || parsed.siteFilters.length || parsed.folderFilters.length ||
    parsed.excludedTagFilters?.length || parsed.excludedSiteFilters?.length ||
    parsed.excludedFolderFilters?.length || parsed.excludedTerms.length
  )
}

function scoreOmniboxStructuredFilters(prepared: PreparedOmniboxCandidate, parsed: ParsedSearchQuery): number {
  let filterScore = 0
  if (parsed.siteFilters.length > 0) {
    if (!parsed.siteFilters.some((f) => matchesSearchSiteFilter(f, prepared.domainLower, prepared.urlLower))) return 0
    filterScore += 60
  }
  if (parsed.excludedSiteFilters?.some((f) => matchesSearchSiteFilter(f, prepared.domainLower, prepared.urlLower))) return 0
  if (parsed.folderFilters.length > 0) {
    const folderPinyin = () => (prepared.folderPinyin ??= buildPinyinTokensSync([prepared.folderText]))
    const matched = parsed.folderFilters.some((f) => {
      const folded = foldSearchDiacritics(f)
      if (prepared.folderLower.includes(folded)) return true
      const compact = normalizeSearchTextCompact(f)
      return isPinyinQueryTerm(compact) && Boolean(matchPinyinTokens(folderPinyin(), compact))
    })
    if (!matched) return 0
    filterScore += 60
  }
  if (parsed.excludedFolderFilters?.some((f) => prepared.folderLower.includes(foldSearchDiacritics(f)))) return 0
  if (parsed.tagFilters.length > 0) {
    const tagPinyin = () => (prepared.strictTagPinyin ??= buildPinyinTokensSync(prepared.strictTagValues))
    const allMatched = parsed.tagFilters.every((f) => {
      const folded = foldSearchDiacritics(f)
      if (prepared.strictTagLowerValues.some((tag) => tag.includes(folded))) return true
      const compact = normalizeSearchTextCompact(f)
      return isPinyinQueryTerm(compact) && Boolean(matchPinyinTokens(tagPinyin(), compact))
    })
    if (!allMatched) return 0
    filterScore += 60 + (parsed.tagFilters.some((f) => prepared.strictTagLowerValues.includes(foldSearchDiacritics(f))) ? 10 : 0)
  }
  if (parsed.excludedTagFilters?.some((f) => prepared.strictTagLowerValues.some((tag) => tag.includes(foldSearchDiacritics(f))))) return 0
  if (parsed.excludedTerms.length > 0) {
    const combined = [prepared.titleLower, prepared.urlLower, prepared.folderLower, prepared.tagLowerValues.join(' '), prepared.summaryLower, prepared.headingsLower, prepared.notesLower].join(' ')
    if (parsed.excludedTerms.some((term) => combined.includes(foldSearchDiacritics(term)))) return 0
  }
  return filterScore > 0 ? filterScore : 40
}

function setDefaultSuggestionSafely(omniboxApi: typeof chrome.omnibox, suggestion: { description: string }): void {
  if (typeof omniboxApi.setDefaultSuggestion !== 'function') return
  try {
    const maybePromise = omniboxApi.setDefaultSuggestion(suggestion)
    if (maybePromise && typeof maybePromise.catch === 'function') {
      maybePromise.catch((error) => console.warn('[Curator] Omnibox 设置默认建议失败', error))
    }
  } catch (error) {
    console.warn('[Curator] Omnibox 设置默认建议失败', error)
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
  if (!sanitizedText) return ''
  const needles = [...new Set((terms || []).map(term => foldSearchDiacritics(sanitizeOmniboxText(term).trim()).toLowerCase()).filter(Boolean))]
  if (needles.length === 0) return escapeOmniboxXml(sanitizedText)
  const { lowerText, charStarts, charEnds } = buildLowerIndexMap(sanitizedText)
  const ranges: HighlightRange[] = []
  for (const needle of needles) {
    let searchFrom = 0
    while (searchFrom < lowerText.length) {
      const matchIndex = lowerText.indexOf(needle, searchFrom)
      if (matchIndex < 0) break
      const rangeStart = charStarts[matchIndex]
      const rangeEnd = charEnds[matchIndex + needle.length - 1]
      if (rangeStart !== undefined && rangeEnd !== undefined && rangeEnd > rangeStart) {
        ranges.push({ start: rangeStart, end: rangeEnd })
      }
      searchFrom = matchIndex + Math.max(1, needle.length)
    }
  }
  if (ranges.length === 0) return escapeOmniboxXml(sanitizedText)
  ranges.sort((left, right) => left.start - right.start || right.end - left.end)
  const mergedRanges: HighlightRange[] = []
  for (const range of ranges) {
    const previous = mergedRanges[mergedRanges.length - 1]
    if (!previous || range.start > previous.end) mergedRanges.push({ start: range.start, end: range.end })
    else if (range.end > previous.end) previous.end = range.end
  }
  let output = ''
  let cursor = 0
  for (const range of mergedRanges) {
    if (range.start > cursor) output += escapeOmniboxXml(sanitizedText.slice(cursor, range.start))
    output += `<match>${escapeOmniboxXml(sanitizedText.slice(range.start, range.end))}</match>`
    cursor = range.end
  }
  if (cursor < sanitizedText.length) output += escapeOmniboxXml(sanitizedText.slice(cursor))
  return output
}

export function searchBookmarksForOmniboxWithCount(
  query: string,
  candidates: ReadonlyArray<OmniboxBookmarkCandidate | PreparedOmniboxCandidate>,
  limit = DEFAULT_OMNIBOX_LIMIT
): OmniboxSearchWithCountResult {
  const normalizedLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : DEFAULT_OMNIBOX_LIMIT
  if (!Array.isArray(candidates) || candidates.length === 0) return { matches: [], totalMatches: 0, fastPathMatch: null }

  const cleanedQuery = sanitizeOmniboxText(query).trim()
  const parsedQuery = cleanedQuery ? parseSearchQuery(cleanedQuery) : null
  const hasStructuredFilters = Boolean(parsedQuery && hasOmniboxStructuredFilters(parsedQuery))
  const rawTerms = !cleanedQuery ? [] : hasStructuredFilters ? parsedQuery!.textTerms.filter(Boolean) : cleanedQuery.split(/\s+/).filter(Boolean)
  const fullQueryLower = foldSearchDiacritics(hasStructuredFilters ? rawTerms.join(' ') : cleanedQuery).toLowerCase()
  const highlightTerms = hasStructuredFilters ? [...rawTerms, ...parsedQuery!.siteFilters, ...parsedQuery!.folderFilters] : rawTerms

  const preparedList: PreparedOmniboxCandidate[] = []
  for (const rawEntry of candidates) {
    const prepared = isPreparedOmniboxCandidate(rawEntry) ? rawEntry : prepareOmniboxCandidate(rawEntry)
    if (prepared) preparedList.push(prepared)
  }

  let fastPathMatch: FastPathQuicklinkMatch | null = null
  let fastPathPrepared: PreparedOmniboxCandidate | null = null
  if (cleanedQuery && !hasStructuredFilters && !cleanedQuery.startsWith('#')) {
    const hit = resolveFastPathQuicklinkMatch(cleanedQuery, preparedList.map((entry) => entry.candidate))
    if (hit && parseSafeHttpUrl(hit.expandedUrl)) {
      fastPathMatch = hit
      fastPathPrepared = preparedList.find((entry) => entry.candidate.id === hit.bookmarkId) || null
    }
  }

  const scoredCandidates: ScoredOmniboxCandidate[] = []
  for (const prepared of preparedList) {
    let score = 0
    if (hasStructuredFilters) {
      const filterScore = scoreOmniboxStructuredFilters(prepared, parsedQuery!)
      if (filterScore === 0) continue
      if (rawTerms.length === 0) score = filterScore + computeOmniboxFrecencyBoost(prepared.candidate)
      else {
        const termScore = scorePreparedCandidateForTerms(prepared, rawTerms, fullQueryLower)
        if (termScore === 0) continue
        score = filterScore + termScore + computeOmniboxFrecencyBoost(prepared.candidate)
      }
    } else if (rawTerms.length === 0) {
      score = resolveBookmarkFrecencyBoost(prepared.candidate)
    } else {
      const baseScore = scorePreparedCandidateForTerms(prepared, rawTerms, fullQueryLower)
      if (baseScore === 0) continue
      score = baseScore + computeOmniboxFrecencyBoost(prepared.candidate)
    }
    scoredCandidates.push({
      candidate: prepared.candidate,
      content: prepared.content,
      dedupeKey: prepared.dedupeKey,
      score,
      dateAdded: prepared.dateAdded,
      isParameterized: prepared.isParameterized
    })
  }

  scoredCandidates.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score
    const frecencyDelta = compareByFrecency(left.candidate, right.candidate)
    if (frecencyDelta !== 0) return frecencyDelta
    if (right.dateAdded !== left.dateAdded) return right.dateAdded - left.dateAdded
    return String(left.candidate.id).localeCompare(String(right.candidate.id))
  })

  const results: OmniboxSuggestionResult[] = []
  const seenKeys = new Set<string>()
  const seenContents = new Set<string>()
  let totalMatches = 0

  if (fastPathMatch) {
    totalMatches += 1
    seenContents.add(fastPathMatch.expandedUrl)
    if (fastPathPrepared) seenKeys.add(fastPathPrepared.dedupeKey)
    if (results.length < normalizedLimit) {
      results.push({
        content: fastPathMatch.expandedUrl,
        description: formatFastPathSuggestionDescription(fastPathMatch, fastPathPrepared?.candidate.folderPath),
        bookmarkId: fastPathMatch.bookmarkId,
        score: 1_000_000,
        isFastPath: true
      })
    }
  }

  for (const entry of scoredCandidates) {
    const suggestionContent = entry.isParameterized
      ? buildBookmarkManagerHash({ bookmarkId: entry.candidate.id, query: entry.candidate.title || entry.content })
      : entry.content
    if (seenKeys.has(entry.dedupeKey) || seenContents.has(suggestionContent)) continue
    seenKeys.add(entry.dedupeKey)
    seenContents.add(suggestionContent)
    totalMatches += 1
    if (results.length < normalizedLimit) {
      results.push({
        content: suggestionContent,
        description: formatSuggestionDescription(entry.candidate, entry.content, highlightTerms, entry.isParameterized),
        bookmarkId: entry.candidate.id,
        score: entry.score,
        ...(entry.isParameterized ? { isParameterizedTemplate: true } : {})
      })
    }
  }

  return { matches: results, totalMatches, fastPathMatch }
}

export function searchBookmarksForOmnibox(
  query: string,
  candidates: ReadonlyArray<OmniboxBookmarkCandidate | PreparedOmniboxCandidate>,
  limit = DEFAULT_OMNIBOX_LIMIT
): OmniboxSuggestionResult[] {
  return searchBookmarksForOmniboxWithCount(query, candidates, limit).matches
}

export function buildOmniboxDefaultSuggestion(
  query: string,
  matchCount: number,
  fastPathMatch?: FastPathQuicklinkMatch | null
): { description: string } {
  if (fastPathMatch && parseSafeHttpUrl(fastPathMatch.expandedUrl)) {
    const displayTitle = truncateOmniboxText(fastPathMatch.title || fastPathMatch.expandedUrl, 40)
    const displayArg = truncateOmniboxText(fastPathMatch.argument, 36)
    const displayUrl = truncateOmniboxText(fastPathMatch.expandedUrl, MAX_URL_LENGTH)
    return {
      description: `按回车直达 ${escapeOmniboxXml(displayTitle)}：<match>${escapeOmniboxXml(displayArg)}</match> — <url>${escapeOmniboxXml(displayUrl)}</url>`
    }
  }
  const cleanedQuery = truncateOmniboxText(query, MAX_DEFAULT_QUERY_LENGTH)
  if (!cleanedQuery) {
    return {
      description: '输入关键词搜索 Curator 书签（支持拼音、目录、#标签、site: 与动态书签）'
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

export interface ResolveOmniboxTargetContext {
  bookmarkId?: string
  isFastPathExpanded?: boolean
  query?: string
}

export function resolveOmniboxEnteredTarget(
  text: string,
  optionsPageUrl: string,
  context: ResolveOmniboxTargetContext = {}
): { kind: 'bookmark' | 'manager-search'; url: string } {
  const trimmed = String(text ?? '').trim()
  const baseOptionsUrl = String(optionsPageUrl ?? '').replace(/#.*$/, '')
  if (/^#bookmarks(?:$|:)/.test(trimmed)) {
    return {
      kind: 'manager-search',
      url: `${baseOptionsUrl}${trimmed}`
    }
  }
  if (trimmed && isParameterizedBookmarkUrl(trimmed) && !context.isFastPathExpanded) {
    const targetHash = buildBookmarkManagerHash({
      ...(context.bookmarkId ? { bookmarkId: context.bookmarkId } : {}),
      query: context.query || trimmed
    })
    return { kind: 'manager-search', url: `${baseOptionsUrl}${targetHash}` }
  }
  if (trimmed && !/\s/.test(trimmed) && parseSafeHttpUrl(trimmed)) {
    return { kind: 'bookmark', url: trimmed }
  }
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
  const normalizedPreferredId = String(preferredBookmarkId || '').trim()
  const matching = candidates.filter(
    (entry) => entry.content === trimmedUrl || entry.candidate.url === trimmedUrl
  )
  if (matching.length) {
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
  if (normalizedPreferredId) {
    return candidates.find((entry) => String(entry.candidate.id) === normalizedPreferredId) || null
  }
  return null
}

export function registerOmniboxHandlers(deps: OmniboxHandlerDependencies): void {
  const omniboxApi = globalThis.chrome?.omnibox
  if (!omniboxApi) {
    return
  }

  let latestRequestSequence = 0
  let lastSuggestedTargets = new Map<string, { bookmarkId: string; isFastPath: boolean }>()
  let lastFastPathQueryTarget: { query: string; url: string; bookmarkId: string } | null = null

  setDefaultSuggestionSafely(omniboxApi, buildOmniboxDefaultSuggestion('', 0))

  omniboxApi.onInputStarted?.addListener(() => {
    latestRequestSequence += 1
    lastSuggestedTargets.clear()
    lastFastPathQueryTarget = null
    setDefaultSuggestionSafely(omniboxApi, buildOmniboxDefaultSuggestion('', 0))
  })

  omniboxApi.onInputCancelled?.addListener(() => {
    latestRequestSequence += 1
    lastSuggestedTargets.clear()
    lastFastPathQueryTarget = null
  })

  omniboxApi.onInputChanged?.addListener((text, suggest) => {
    latestRequestSequence += 1
    const requestSequence = latestRequestSequence
    const normalizedInput = sanitizeOmniboxText(text).trim()

    void Promise.resolve()
      .then(() => deps.loadCandidates())
      .then(candidates => {
        if (requestSequence !== latestRequestSequence) {
          return
        }
        const { matches, totalMatches, fastPathMatch } = searchBookmarksForOmniboxWithCount(text, candidates)
        lastSuggestedTargets = new Map(
          matches.map((item) => [item.content, { bookmarkId: item.bookmarkId, isFastPath: Boolean(item.isFastPath) }])
        )
        lastFastPathQueryTarget = fastPathMatch && normalizedInput
          ? { query: normalizedInput, url: fastPathMatch.expandedUrl, bookmarkId: fastPathMatch.bookmarkId }
          : null
        setDefaultSuggestionSafely(omniboxApi, buildOmniboxDefaultSuggestion(text, totalMatches, fastPathMatch))
        suggest(
          matches.map(item => ({
            content: item.content,
            description: item.description
          }))
        )
      })
      .catch((error) => {
        console.warn('[Curator] Omnibox 检索失败', error)
        if (requestSequence !== latestRequestSequence) {
          return
        }
        lastSuggestedTargets.clear()
        lastFastPathQueryTarget = null
        setDefaultSuggestionSafely(omniboxApi, buildOmniboxDefaultSuggestion(text, 0))
        suggest([])
      })
  })

  const dispatchEnteredTarget = (
    target: { kind: 'bookmark' | 'manager-search'; url: string },
    targetBookmarkId: string | undefined,
    disposition: chrome.omnibox.OnInputEnteredDisposition
  ) => {
    if (target.kind === 'bookmark' && deps.recordBookmarkOpen) {
      void Promise.resolve(deps.recordBookmarkOpen(target.url, targetBookmarkId)).catch((error) => {
        console.warn('[Curator] Omnibox 记录访问频次失败', error)
      })
    }
    void Promise.resolve(deps.openUrl(target.url, disposition)).catch((error) => {
      console.warn('[Curator] Omnibox 打开目标链接失败', error)
    })
  }

  omniboxApi.onInputEntered?.addListener((text, disposition) => {
    latestRequestSequence += 1
    const typedDisposition = disposition as chrome.omnibox.OnInputEnteredDisposition
    const optionsUrl = deps.getOptionsPageUrl()
    const trimmed = sanitizeOmniboxText(text).trim()
    const matchedFastPathQuery =
      lastFastPathQueryTarget && trimmed && trimmed === lastFastPathQueryTarget.query
        ? lastFastPathQueryTarget
        : null
    const suggestedMeta = lastSuggestedTargets.get(trimmed)
    lastSuggestedTargets.clear()
    lastFastPathQueryTarget = null

    if (matchedFastPathQuery) {
      dispatchEnteredTarget({ kind: 'bookmark', url: matchedFastPathQuery.url }, matchedFastPathQuery.bookmarkId, typedDisposition)
      return
    }
    if (suggestedMeta) {
      const target = resolveOmniboxEnteredTarget(text, optionsUrl, {
        bookmarkId: suggestedMeta.bookmarkId,
        isFastPathExpanded: suggestedMeta.isFastPath
      })
      dispatchEnteredTarget(target, suggestedMeta.bookmarkId, typedDisposition)
      return
    }
    const isRawTemplateUrl = Boolean(trimmed && isParameterizedBookmarkUrl(trimmed))
    const maybeFastPath = Boolean(
      trimmed && !trimmed.startsWith('#') && !/^#bookmarks(?:$|:)/.test(trimmed) &&
      /^[^\s:!-]+\s+\S/.test(trimmed) && !hasOmniboxStructuredFilters(parseSearchQuery(trimmed))
    )
    if (!isRawTemplateUrl && !maybeFastPath) {
      dispatchEnteredTarget(resolveOmniboxEnteredTarget(text, optionsUrl), undefined, typedDisposition)
      return
    }
    const resolveWithCandidates = (rawCandidates: ReadonlyArray<OmniboxBookmarkCandidate | PreparedOmniboxCandidate>) => {
      const prepared = rawCandidates
        .map((entry) => (isPreparedOmniboxCandidate(entry) ? entry : prepareOmniboxCandidate(entry)))
        .filter((entry): entry is PreparedOmniboxCandidate => entry !== null)
      if (isRawTemplateUrl) {
        const matched = selectBestOmniboxCandidateForUrl(trimmed, prepared)
        dispatchEnteredTarget(
          resolveOmniboxEnteredTarget(trimmed, optionsUrl, {
            bookmarkId: matched?.candidate.id,
            query: matched?.candidate.title || trimmed
          }),
          matched?.candidate.id,
          typedDisposition
        )
        return
      }
      const hit = resolveFastPathQuicklinkMatch(trimmed, prepared.map((entry) => entry.candidate))
      if (hit && parseSafeHttpUrl(hit.expandedUrl)) {
        dispatchEnteredTarget({ kind: 'bookmark', url: hit.expandedUrl }, hit.bookmarkId, typedDisposition)
        return
      }
      dispatchEnteredTarget(resolveOmniboxEnteredTarget(text, optionsUrl), undefined, typedDisposition)
    }
    try {
      void deps.loadCandidates().then(resolveWithCandidates, (error) => {
        console.warn('[Curator] Omnibox 检索失败', error)
        dispatchEnteredTarget(resolveOmniboxEnteredTarget(text, optionsUrl), undefined, typedDisposition)
      })
    } catch (error) {
      console.warn('[Curator] Omnibox 检索失败', error)
      dispatchEnteredTarget(resolveOmniboxEnteredTarget(text, optionsUrl), undefined, typedDisposition)
    }
  })
}
