import { normalizeBookmarkTagUrl } from '../shared/bookmark-tags.js'
import { buildDuplicateKey } from '../shared/text.js'
import { cleanTrackingUrl } from '../shared/url-cleaner.js'
import { normalizeUrlForBookmarkMatch } from './tab-bookmark-badge.js'

export const CURATOR_CONTEXT_MENU_SAVE_PAGE = 'curator-context-save-page'
export const CURATOR_CONTEXT_MENU_SAVE_LINK = 'curator-context-save-link'
export const CURATOR_CONTEXT_MENU_READ_LATER_PAGE = 'curator-context-read-later-page'
export const CURATOR_CONTEXT_MENU_READ_LATER_LINK = 'curator-context-read-later-link'
export const CURATOR_CONTEXT_MENU_CLIP_SELECTION = 'curator-context-clip-selection'
export const CURATOR_CONTEXT_MENU_ARCHIVE_PAGE = 'curator-context-archive-page'
export const CURATOR_CONTEXT_MENU_OPEN_SIDEPANEL = 'curator-context-open-sidepanel'

export interface ContextMenuClickDeps {
  captureUrlToInbox: (payload: { url: string; title: string; tabId?: number }) => Promise<void>
  addUrlToReadLater?: (payload: { url: string; title: string; tabId?: number }) => Promise<void>
  clipSelectionToBookmark?: (payload: {
    url: string
    title: string
    selectionText: string
    fragmentUrl: string
    tabId?: number
  }) => Promise<void>
  archivePageTab?: (payload: { tabId: number; url: string; title: string }) => Promise<void>
  notifyInvalidArchivePage?: (reason: string, rawUrl: string) => Promise<void>
  openSidePanel: (windowId: number) => Promise<void>
}

export type ContextMenuClickInfo = Pick<
  chrome.contextMenus.OnClickData,
  'menuItemId' | 'linkUrl' | 'pageUrl' | 'frameUrl' | 'frameId' | 'selectionText'
>

export type ContextMenuClickTab = Pick<chrome.tabs.Tab, 'id' | 'url' | 'title' | 'windowId'>

export interface ContextMenuClickResult {
  handled: boolean
  action?:
    | 'save-page'
    | 'save-link'
    | 'read-later-page'
    | 'read-later-link'
    | 'clip-selection'
    | 'archive-page'
    | 'open-sidepanel'
  reason?: string
}

const MAX_DERIVED_TITLE_LENGTH = 80
const MAX_ENCODED_TEXT_FRAGMENT_LENGTH = 160
const MAX_ENCODED_TEXT_FRAGMENT_SIDE_LENGTH = 72
const MAX_QUOTE_CODE_POINTS = 260
const MIN_READABLE_QUOTE_CODE_POINTS = 4

export interface AppendHighlightClipResult {
  appended: boolean
  notes: string
  reason?: 'notes-full' | 'empty-selection'
  truncatedFragment?: boolean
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

function cleanSingleLineText(value: string | undefined): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
}

function encodeTextFragmentComponent(value: string): string {
  return encodeURIComponent(value).replaceAll('-', '%2D')
}

function takeEncodedPrefix(codePoints: readonly string[], maxEncodedLength: number): { text: string; count: number } {
  let accumulated = ''
  let count = 0
  for (let index = 0; index < codePoints.length; index += 1) {
    const nextCandidate = accumulated + codePoints[index]
    if (encodeTextFragmentComponent(nextCandidate).length > maxEncodedLength) {
      break
    }
    accumulated = nextCandidate
    count = index + 1
  }
  return { text: accumulated.trimEnd(), count }
}

function takeEncodedSuffix(codePoints: readonly string[], maxEncodedLength: number): { text: string; count: number } {
  let accumulated = ''
  let count = 0
  for (let index = codePoints.length - 1; index >= 0; index -= 1) {
    const nextCandidate = codePoints[index] + accumulated
    if (encodeTextFragmentComponent(nextCandidate).length > maxEncodedLength) {
      break
    }
    accumulated = nextCandidate
    count = codePoints.length - index
  }
  return { text: accumulated.trimStart(), count }
}

const FRAGMENT_DIRECTIVE_DELIMITER = ':~:'

function stripFragmentDirective(rawHash: string): string {
  const hash = String(rawHash ?? '')
  if (!hash.startsWith('#')) {
    return ''
  }
  const directiveIndex = hash.indexOf(FRAGMENT_DIRECTIVE_DELIMITER)
  if (directiveIndex >= 0) {
    return hash.slice(0, directiveIndex)
  }
  return hash
}

function splitUrlAtHash(rawUrl: string): { beforeHash: string; hash: string } {
  const trimmed = String(rawUrl ?? '').trim()
  const hashIndex = trimmed.indexOf('#')
  if (hashIndex < 0) {
    return { beforeHash: trimmed, hash: '' }
  }
  return {
    beforeHash: trimmed.slice(0, hashIndex),
    hash: trimmed.slice(hashIndex)
  }
}

export function extractContentHashRoute(rawUrl: string): string {
  const parsedUrl = parseSafeHttpUrl(rawUrl)
  if (!parsedUrl) {
    return ''
  }
  const cleanHash = stripFragmentDirective(parsedUrl.hash)
  if (cleanHash.startsWith('#/') || cleanHash.startsWith('#!/')) {
    return cleanHash
  }
  return ''
}

export function stripTextFragmentDirectiveFromUrl(rawUrl: string): string {
  const trimmed = String(rawUrl ?? '').trim()
  const parsedUrl = parseSafeHttpUrl(trimmed)
  if (!parsedUrl) {
    return trimmed
  }
  const { beforeHash, hash } = splitUrlAtHash(trimmed)
  if (!hash || !hash.includes(FRAGMENT_DIRECTIVE_DELIMITER)) {
    return trimmed
  }
  const cleanHash = stripFragmentDirective(hash)
  return cleanHash && cleanHash !== '#' ? `${beforeHash}${cleanHash}` : beforeHash
}

const STRICT_UTM_PARAM_NAME_PATTERN = /^utm_[a-z0-9][a-z0-9_]*$/i

function decodeQueryParamNameStrict(rawKey: string): string | null {
  if (!rawKey) {
    return null
  }
  try {
    return decodeURIComponent(rawKey.replace(/\+/g, '%20'))
  } catch {
    return null
  }
}

function isUtmAnalyticsParam(rawSegment: string): boolean {
  if (!rawSegment) {
    return false
  }
  const equalsIndex = rawSegment.indexOf('=')
  const rawKey = equalsIndex >= 0 ? rawSegment.slice(0, equalsIndex) : rawSegment
  const decodedKey = decodeQueryParamNameStrict(rawKey)
  if (!decodedKey) {
    return false
  }
  return STRICT_UTM_PARAM_NAME_PATTERN.test(decodedKey)
}

function stripUtmParamsFromQuerySegment(baseAndQuery: string): { result: string; changed: boolean } {
  const queryIndex = baseAndQuery.indexOf('?')
  if (queryIndex < 0) {
    return { result: baseAndQuery, changed: false }
  }
  const basePart = baseAndQuery.slice(0, queryIndex)
  const rawQuery = baseAndQuery.slice(queryIndex + 1)
  if (!rawQuery) {
    // Explicit empty '?' has no UTM params and stays distinct
    return { result: baseAndQuery, changed: false }
  }
  const segments = rawQuery.split('&')
  const kept: string[] = []
  let removedAny = false
  for (const segment of segments) {
    if (isUtmAnalyticsParam(segment)) {
      removedAny = true
      continue
    }
    kept.push(segment)
  }
  if (!removedAny) {
    return { result: baseAndQuery, changed: false }
  }
  const nextResult = kept.length > 0 ? `${basePart}?${kept.join('&')}` : basePart
  return { result: nextResult, changed: nextResult !== baseAndQuery }
}

function stripUtmParamsFromContentHash(routeHash: string): { result: string; changed: boolean } {
  // Split at the first literal '#' after the '#/' or '#!/' prefix; preserve opaque sub-fragment untouched
  const prefixLength = routeHash.startsWith('#!/') ? 3 : 2
  const subHashIndex = routeHash.indexOf('#', prefixLength)
  const routePart = subHashIndex >= 0 ? routeHash.slice(0, subHashIndex) : routeHash
  const subHash = subHashIndex >= 0 ? routeHash.slice(subHashIndex) : ''

  const cleanedRoute = stripUtmParamsFromQuerySegment(routePart)
  if (!cleanedRoute.changed) {
    return { result: routeHash, changed: false }
  }
  return {
    result: `${cleanedRoute.result}${subHash}`,
    changed: true
  }
}

export function cleanClipHashRouteUrl(rawUrl: string): string {
  const stripped = stripTextFragmentDirectiveFromUrl(rawUrl)
  const routeHash = extractContentHashRoute(stripped)
  if (!routeHash) {
    return stripped
  }
  const { beforeHash } = splitUrlAtHash(stripped)
  const cleanedOuter = stripUtmParamsFromQuerySegment(beforeHash)
  const cleanedHash = stripUtmParamsFromContentHash(routeHash)
  if (!cleanedOuter.changed && !cleanedHash.changed) {
    return stripped
  }
  return `${cleanedOuter.result}${cleanedHash.result}`
}

function hasUrlCredentials(rawUrl: string): boolean {
  const parsedUrl = parseSafeHttpUrl(rawUrl)
  return Boolean(parsedUrl && (parsedUrl.username || parsedUrl.password))
}

function buildUrlWithoutHashPreservingFormat(rawUrl: string): string {
  const { beforeHash } = splitUrlAtHash(rawUrl)
  return beforeHash
}

export function buildBookmarkSearchCandidatesForClip(rawUrl: string): string[] {
  const candidates: string[] = []
  const seenUrls = new Set<string>()
  const pushCandidate = (candidateUrl: string) => {
    const trimmed = candidateUrl.trim()
    if (!trimmed || seenUrls.has(trimmed)) {
      return
    }
    seenUrls.add(trimmed)
    candidates.push(trimmed)
  }

  const trimmedRaw = String(rawUrl ?? '').trim()
  const routeHash = extractContentHashRoute(trimmedRaw)

  if (routeHash) {
    const withoutDirective = stripTextFragmentDirectiveFromUrl(trimmedRaw)
    pushCandidate(withoutDirective)
    const exactKey = buildDuplicateKey(withoutDirective)
    if (exactKey) {
      pushCandidate(exactKey)
    }
    const cleanedRouteUrl = cleanClipHashRouteUrl(withoutDirective)
    pushCandidate(cleanedRouteUrl)
    const cleanedKey = buildDuplicateKey(cleanedRouteUrl)
    if (cleanedKey) {
      pushCandidate(cleanedKey)
    }
    return candidates
  }

  // Plain page / section anchor: exact baseline candidate sequence
  pushCandidate(trimmedRaw)
  try {
    const parsedUrl = new URL(trimmedRaw)
    parsedUrl.hash = ''
    pushCandidate(parsedUrl.href)
    const normalizedMatch = normalizeUrlForBookmarkMatch(trimmedRaw)
    if (normalizedMatch) {
      pushCandidate(normalizedMatch)
    }
    const cleanedUrlResult = cleanTrackingUrl(trimmedRaw)
    if (cleanedUrlResult.changed && cleanedUrlResult.cleanedUrl) {
      pushCandidate(cleanedUrlResult.cleanedUrl)
      const normalizedCleaned = normalizeUrlForBookmarkMatch(cleanedUrlResult.cleanedUrl)
      if (normalizedCleaned) {
        pushCandidate(normalizedCleaned)
      }
    }
  } catch {
    return candidates
  }
  return candidates
}

export interface ClipBookmarkUrlMatchers {
  isContentHashRoute: boolean
  matchesExact: (candidateUrl: string | undefined) => boolean
  matchesUtmEquivalent: (candidateUrl: string | undefined) => boolean
}

export function createClipBookmarkUrlMatchers(rawUrl: string): ClipBookmarkUrlMatchers {
  const trimmedRaw = String(rawUrl ?? '').trim()
  const routeHash = extractContentHashRoute(trimmedRaw)

  if (routeHash) {
    const withoutDirective = stripTextFragmentDirectiveFromUrl(trimmedRaw)
    const exactKey = buildDuplicateKey(withoutDirective)
    const utmCleanedTarget = cleanClipHashRouteUrl(withoutDirective)
    const utmCleanedKey = buildDuplicateKey(utmCleanedTarget)

    const matchesExact = (candidateUrl: string | undefined): boolean => {
      if (typeof candidateUrl !== 'string') {
        return false
      }
      if (!extractContentHashRoute(candidateUrl)) {
        return false
      }
      const candidateStripped = stripTextFragmentDirectiveFromUrl(candidateUrl)
      const candidateKey = buildDuplicateKey(candidateStripped)
      return Boolean(exactKey && candidateKey === exactKey)
    }

    const matchesUtmEquivalent = (candidateUrl: string | undefined): boolean => {
      if (typeof candidateUrl !== 'string') {
        return false
      }
      if (!extractContentHashRoute(candidateUrl)) {
        return false
      }
      const candidateCleaned = cleanClipHashRouteUrl(candidateUrl)
      const candidateCleanedKey = buildDuplicateKey(candidateCleaned)
      return Boolean(utmCleanedKey && candidateCleanedKey === utmCleanedKey)
    }

    return {
      isContentHashRoute: true,
      matchesExact,
      matchesUtmEquivalent
    }
  }

  const targetUrlKey = normalizeBookmarkTagUrl(trimmedRaw)
  const acceptedKeys = new Set<string>(targetUrlKey ? [targetUrlKey] : [])
  const cleanedUrlResult = cleanTrackingUrl(trimmedRaw)
  if (cleanedUrlResult.changed && cleanedUrlResult.cleanedUrl) {
    const cleanedKey = normalizeBookmarkTagUrl(cleanedUrlResult.cleanedUrl)
    if (cleanedKey) {
      acceptedKeys.add(cleanedKey)
    }
  }

  const matchesPlain = (candidateUrl: string | undefined): boolean => {
    if (typeof candidateUrl !== 'string') {
      return false
    }
    if (extractContentHashRoute(candidateUrl)) {
      return false
    }
    const directKey = normalizeBookmarkTagUrl(candidateUrl)
    if (directKey && acceptedKeys.has(directKey)) {
      return true
    }
    const cleanedCandidate = cleanTrackingUrl(candidateUrl)
    if (cleanedCandidate.changed && cleanedCandidate.cleanedUrl) {
      const cleanedCandidateKey = normalizeBookmarkTagUrl(cleanedCandidate.cleanedUrl)
      if (cleanedCandidateKey && acceptedKeys.has(cleanedCandidateKey)) {
        return true
      }
    }
    return false
  }

  return {
    isContentHashRoute: false,
    matchesExact: matchesPlain,
    matchesUtmEquivalent: matchesPlain
  }
}

export function createClipBookmarkUrlMatcher(rawUrl: string): (candidateUrl: string | undefined) => boolean {
  const matchers = createClipBookmarkUrlMatchers(rawUrl)
  return (candidateUrl: string | undefined): boolean =>
    matchers.matchesExact(candidateUrl) || matchers.matchesUtmEquivalent(candidateUrl)
}

export function selectBestClipBookmarkCandidate<T extends { id?: string; url?: string }>(
  rawUrl: string,
  candidates: readonly T[]
): T | null {
  const matchers = createClipBookmarkUrlMatchers(rawUrl)
  const exactMatch = candidates.find((node) => matchers.matchesExact(node.url))
  if (exactMatch) {
    return exactMatch
  }
  if (!matchers.isContentHashRoute) {
    return null
  }
  const uniqueUtmMatches: T[] = []
  const seenIds = new Set<string>()
  for (const candidate of candidates) {
    if (!matchers.matchesUtmEquivalent(candidate.url)) {
      continue
    }
    const candidateId = candidate.id !== undefined ? String(candidate.id) : ''
    if (candidateId && seenIds.has(candidateId)) {
      continue
    }
    if (candidateId) {
      seenIds.add(candidateId)
    }
    uniqueUtmMatches.push(candidate)
    if (uniqueUtmMatches.length > 1) {
      // Multiple distinct bookmarks tie on UTM-cleaned identity: do not guess.
      return null
    }
  }
  return uniqueUtmMatches[0] ?? null
}

export interface PreservedClipBookmarkGuard {
  beginPreservedCreate: () => void
  completePreservedCreate: (createdId: string | undefined) => void
  endPreservedCreate: () => void
  consumeOnCreated: (bookmarkId: string, suppressedNow: boolean) => boolean
  releaseRemovedIds: (removedIds: readonly string[]) => void
  getPendingCount: () => number
  getEarlySuppressedCount: () => number
}

export function createPreservedClipBookmarkGuard(): PreservedClipBookmarkGuard {
  const pendingIds = new Set<string>()
  const earlySuppressedIds = new Set<string>()
  let activePreservedCreates = 0

  return {
    beginPreservedCreate() {
      activePreservedCreates += 1
    },
    completePreservedCreate(createdId: string | undefined) {
      if (!createdId) {
        return
      }
      const id = String(createdId)
      if (!earlySuppressedIds.delete(id)) {
        pendingIds.add(id)
      }
    },
    endPreservedCreate() {
      activePreservedCreates = Math.max(0, activePreservedCreates - 1)
      if (activePreservedCreates === 0) {
        earlySuppressedIds.clear()
      }
    },
    consumeOnCreated(bookmarkId: string, suppressedNow: boolean): boolean {
      const id = String(bookmarkId)
      const hadPending = pendingIds.delete(id)
      if (suppressedNow && !hadPending && activePreservedCreates > 0) {
        earlySuppressedIds.add(id)
      }
      return hadPending
    },
    releaseRemovedIds(removedIds: readonly string[]) {
      for (const rawId of removedIds) {
        const id = String(rawId)
        pendingIds.delete(id)
        earlySuppressedIds.delete(id)
      }
    },
    getPendingCount() {
      return pendingIds.size
    },
    getEarlySuppressedCount() {
      return earlySuppressedIds.size
    }
  }
}

export function buildTextFragmentUrl(rawPageUrl: string, rawSelection: string): string {
  const parsedUrl = parseSafeHttpUrl(rawPageUrl)
  if (!parsedUrl || parsedUrl.username || parsedUrl.password) {
    return ''
  }
  const baseUrl = buildUrlWithoutHashPreservingFormat(stripTextFragmentDirectiveFromUrl(rawPageUrl))
  const contentHashRoute = extractContentHashRoute(rawPageUrl)
  const fallbackPageUrl = contentHashRoute ? `${baseUrl}${contentHashRoute}` : baseUrl
  const directivePrefix = contentHashRoute ? `${fallbackPageUrl}:~:text=` : `${baseUrl}#:~:text=`

  const cleaned = cleanSingleLineText(rawSelection)
  if (!cleaned) {
    return fallbackPageUrl
  }

  const codePoints = Array.from(cleaned)
  const encodedFull = encodeTextFragmentComponent(cleaned)
  if (codePoints.length <= 80 && encodedFull.length <= MAX_ENCODED_TEXT_FRAGMENT_LENGTH) {
    return `${directivePrefix}${encodedFull}`
  }

  const words = cleaned.split(/\s+/).filter(Boolean)
  if (words.length >= 8) {
    for (let wordCount = 4; wordCount >= 1; wordCount -= 1) {
      const startText = words.slice(0, wordCount).join(' ')
      const endText = words.slice(-wordCount).join(' ')
      const encodedStart = encodeTextFragmentComponent(startText)
      const encodedEnd = encodeTextFragmentComponent(endText)
      if (
        encodedStart &&
        encodedEnd &&
        encodedStart.length <= MAX_ENCODED_TEXT_FRAGMENT_SIDE_LENGTH &&
        encodedEnd.length <= MAX_ENCODED_TEXT_FRAGMENT_SIDE_LENGTH
      ) {
        return `${directivePrefix}${encodedStart},${encodedEnd}`
      }
    }
  }

  const startToken = takeEncodedPrefix(codePoints, MAX_ENCODED_TEXT_FRAGMENT_SIDE_LENGTH)
  const endToken = takeEncodedSuffix(codePoints, MAX_ENCODED_TEXT_FRAGMENT_SIDE_LENGTH)
  if (
    startToken.text &&
    endToken.text &&
    startToken.text !== endToken.text &&
    startToken.count + endToken.count < codePoints.length
  ) {
    return `${directivePrefix}${encodeTextFragmentComponent(startToken.text)},${encodeTextFragmentComponent(endToken.text)}`
  }

  const compactSingle = takeEncodedPrefix(
    codePoints.slice(0, 80),
    MAX_ENCODED_TEXT_FRAGMENT_LENGTH
  )
  if (compactSingle.text) {
    return `${directivePrefix}${encodeTextFragmentComponent(compactSingle.text)}`
  }
  return fallbackPageUrl
}

function fitQuoteLineWithinBudget(selection: string, budget: number): string | null {
  if (budget <= 2) {
    return null
  }
  const codePoints = Array.from(selection)
  const idealQuote = codePoints.length > MAX_QUOTE_CODE_POINTS
    ? `${codePoints.slice(0, MAX_QUOTE_CODE_POINTS - 1).join('').trimEnd()}…`
    : selection
  const idealLine = `> ${idealQuote}`
  if (idealLine.length <= budget) {
    return idealLine
  }

  const minRequiredCodePoints = Math.min(codePoints.length, MIN_READABLE_QUOTE_CODE_POINTS)
  const maxPrefixCount = Math.min(codePoints.length - 1, MAX_QUOTE_CODE_POINTS - 1)
  let fitted = ''
  for (let count = 1; count <= maxPrefixCount; count += 1) {
    const candidateBody = codePoints.slice(0, count).join('').trimEnd()
    const candidateLine = `> ${candidateBody}…`
    if (candidateLine.length > budget) {
      break
    }
    if (Array.from(candidateBody).length >= minRequiredCodePoints) {
      fitted = candidateLine
    }
  }

  return fitted || null
}

export function tryAppendHighlightClipToNotes(
  existingNotes: string,
  rawSelection: string,
  fragmentUrl: string,
  maxLength = 1000
): AppendHighlightClipResult {
  const trimmedExisting = String(existingNotes || '').trim()
  const selection = cleanSingleLineText(rawSelection)
  if (!selection) {
    return {
      appended: false,
      notes: trimmedExisting,
      reason: 'empty-selection'
    }
  }

  const separator = trimmedExisting ? '\n\n' : ''
  const remainingBudget = maxLength - trimmedExisting.length - separator.length
  const normalizedUrl = String(fragmentUrl || '').trim()

  if (normalizedUrl) {
    const quoteBudgetWithUrl = remainingBudget - normalizedUrl.length - 1
    const quoteLineWithUrl = fitQuoteLineWithinBudget(selection, quoteBudgetWithUrl)
    if (quoteLineWithUrl) {
      return {
        appended: true,
        notes: `${trimmedExisting}${separator}${quoteLineWithUrl}\n${normalizedUrl}`,
        truncatedFragment: false
      }
    }

    const strippedPageUrl = stripTextFragmentDirectiveFromUrl(normalizedUrl)
    if (
      strippedPageUrl &&
      strippedPageUrl !== normalizedUrl &&
      strippedPageUrl.length < normalizedUrl.length &&
      parseSafeHttpUrl(strippedPageUrl) &&
      !hasUrlCredentials(strippedPageUrl)
    ) {
      const quoteBudgetWithPageUrl = remainingBudget - strippedPageUrl.length - 1
      const quoteLineWithPageUrl = fitQuoteLineWithinBudget(selection, quoteBudgetWithPageUrl)
      if (quoteLineWithPageUrl) {
        return {
          appended: true,
          notes: `${trimmedExisting}${separator}${quoteLineWithPageUrl}\n${strippedPageUrl}`,
          truncatedFragment: true
        }
      }
    }
  }

  const quoteOnlyLine = fitQuoteLineWithinBudget(selection, remainingBudget)
  if (quoteOnlyLine) {
    return {
      appended: true,
      notes: `${trimmedExisting}${separator}${quoteOnlyLine}`,
      truncatedFragment: Boolean(normalizedUrl)
    }
  }

  return {
    appended: false,
    notes: trimmedExisting,
    reason: 'notes-full'
  }
}

export function appendSelectionHighlightToNotes(
  existingNotes: string,
  rawSelection: string,
  fragmentUrl: string,
  maxLength = 1000
): string {
  return tryAppendHighlightClipToNotes(existingNotes, rawSelection, fragmentUrl, maxLength).notes
}

export const appendHighlightClipToNotes = appendSelectionHighlightToNotes

function deriveTitleFromUrl(parsedUrl: URL): string {
  const host = parsedUrl.hostname.replace(/^www\./i, '')
  const rawPath = parsedUrl.pathname.replace(/\/+$/g, '')
  if (!rawPath || rawPath === '/') {
    return host || parsedUrl.href
  }
  let decodedPath = rawPath
  try {
    decodedPath = decodeURIComponent(rawPath)
  } catch {
    decodedPath = rawPath
  }
  const combined = cleanSingleLineText(`${host}${decodedPath}`)
  const codePoints = Array.from(combined)
  if (codePoints.length <= MAX_DERIVED_TITLE_LENGTH) {
    return combined
  }
  return `${codePoints.slice(0, MAX_DERIVED_TITLE_LENGTH - 1).join('').trimEnd()}…`
}

async function removeAllContextMenusSafely(api: typeof chrome.contextMenus): Promise<void> {
  if (typeof api.removeAll !== 'function') {
    return
  }
  await new Promise<void>(resolve => {
    let settled = false
    const finish = () => {
      if (settled) {
        return
      }
      settled = true
      void globalThis.chrome?.runtime?.lastError
      resolve()
    }
    try {
      if (api.removeAll.length >= 1) {
        const maybePromise = api.removeAll(finish) as unknown as Promise<unknown> | undefined
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(finish, finish)
        }
        return
      }
      const maybePromise = api.removeAll()
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(finish, finish)
        return
      }
      finish()
    } catch {
      finish()
    }
  })
}

export function getCuratorContextMenuDefinitions(): chrome.contextMenus.CreateProperties[] {
  return [
    {
      id: CURATOR_CONTEXT_MENU_SAVE_PAGE,
      title: '收藏此页面到待整理',
      contexts: ['page'],
      documentUrlPatterns: ['http://*/*', 'https://*/*']
    },
    {
      id: CURATOR_CONTEXT_MENU_SAVE_LINK,
      title: '收藏此链接到待整理',
      contexts: ['link'],
      targetUrlPatterns: ['http://*/*', 'https://*/*']
    },
    {
      id: CURATOR_CONTEXT_MENU_READ_LATER_PAGE,
      title: '加入稍后阅读',
      contexts: ['page'],
      documentUrlPatterns: ['http://*/*', 'https://*/*']
    },
    {
      id: CURATOR_CONTEXT_MENU_READ_LATER_LINK,
      title: '将此链接加入稍后阅读',
      contexts: ['link'],
      targetUrlPatterns: ['http://*/*', 'https://*/*']
    },
    {
      id: CURATOR_CONTEXT_MENU_CLIP_SELECTION,
      title: '摘录选中文字到 Curator',
      contexts: ['selection'],
      documentUrlPatterns: ['http://*/*', 'https://*/*']
    },
    {
      id: CURATOR_CONTEXT_MENU_ARCHIVE_PAGE,
      title: '存档当前网页（离线 MHTML）',
      contexts: ['page'],
      documentUrlPatterns: ['http://*/*', 'https://*/*']
    },
    {
      id: CURATOR_CONTEXT_MENU_OPEN_SIDEPANEL,
      title: '打开 Curator 书签侧栏',
      contexts: ['page', 'link', 'selection']
    }
  ]
}

export async function syncCuratorContextMenus(
  contextMenusApi?: typeof chrome.contextMenus
): Promise<void> {
  const api = contextMenusApi ?? globalThis.chrome?.contextMenus
  if (!api) {
    return
  }

  await removeAllContextMenusSafely(api)

  if (typeof api.create !== 'function') {
    return
  }

  for (const definition of getCuratorContextMenuDefinitions()) {
    try {
      api.create(definition, () => {
        void globalThis.chrome?.runtime?.lastError
      })
    } catch {
      continue
    }
  }
}

export async function handleCuratorContextMenuClick(
  info: ContextMenuClickInfo,
  tab: ContextMenuClickTab | undefined,
  deps: ContextMenuClickDeps
): Promise<ContextMenuClickResult> {
  if (info.menuItemId === CURATOR_CONTEXT_MENU_SAVE_PAGE) {
    const rawUrl = String(info.pageUrl || tab?.url || '').trim()
    const parsedUrl = parseSafeHttpUrl(rawUrl)
    if (!parsedUrl) {
      return { handled: false, action: 'save-page', reason: 'invalid-url' }
    }
    const title = cleanSingleLineText(tab?.title) || rawUrl
    await deps.captureUrlToInbox({
      url: rawUrl,
      title,
      ...(typeof tab?.id === 'number' ? { tabId: tab.id } : {})
    })
    return { handled: true, action: 'save-page' }
  }

  if (info.menuItemId === CURATOR_CONTEXT_MENU_SAVE_LINK) {
    const rawUrl = String(info.linkUrl || '').trim()
    const parsedUrl = parseSafeHttpUrl(rawUrl)
    if (!parsedUrl) {
      return { handled: false, action: 'save-link', reason: 'invalid-url' }
    }
    const title = cleanSingleLineText(info.selectionText) || deriveTitleFromUrl(parsedUrl)
    await deps.captureUrlToInbox({
      url: rawUrl,
      title,
      ...(typeof tab?.id === 'number' ? { tabId: tab.id } : {})
    })
    return { handled: true, action: 'save-link' }
  }

  if (info.menuItemId === CURATOR_CONTEXT_MENU_READ_LATER_PAGE) {
    const rawUrl = String(info.pageUrl || tab?.url || '').trim()
    const parsedUrl = parseSafeHttpUrl(rawUrl)
    if (!parsedUrl) {
      return { handled: false, action: 'read-later-page', reason: 'invalid-url' }
    }
    if (typeof deps.addUrlToReadLater !== 'function') {
      return { handled: false, action: 'read-later-page', reason: 'not-configured' }
    }
    const title = cleanSingleLineText(tab?.title) || deriveTitleFromUrl(parsedUrl)
    await deps.addUrlToReadLater({
      url: rawUrl,
      title,
      ...(typeof tab?.id === 'number' ? { tabId: tab.id } : {})
    })
    return { handled: true, action: 'read-later-page' }
  }

  if (info.menuItemId === CURATOR_CONTEXT_MENU_READ_LATER_LINK) {
    const rawUrl = String(info.linkUrl || '').trim()
    const parsedUrl = parseSafeHttpUrl(rawUrl)
    if (!parsedUrl) {
      return { handled: false, action: 'read-later-link', reason: 'invalid-url' }
    }
    if (typeof deps.addUrlToReadLater !== 'function') {
      return { handled: false, action: 'read-later-link', reason: 'not-configured' }
    }
    const title = cleanSingleLineText(info.selectionText) || deriveTitleFromUrl(parsedUrl)
    await deps.addUrlToReadLater({
      url: rawUrl,
      title,
      ...(typeof tab?.id === 'number' ? { tabId: tab.id } : {})
    })
    return { handled: true, action: 'read-later-link' }
  }

  if (info.menuItemId === CURATOR_CONTEXT_MENU_CLIP_SELECTION) {
    const rawFrameUrl = String(info.frameUrl || '').trim()
    const hasSubframeHttpUrl = Boolean(rawFrameUrl && parseSafeHttpUrl(rawFrameUrl))
    const rawUrl = hasSubframeHttpUrl ? rawFrameUrl : String(info.pageUrl || tab?.url || '').trim()
    const parsedUrl = parseSafeHttpUrl(rawUrl)
    const selectionText = cleanSingleLineText(info.selectionText)
    if (!parsedUrl || !selectionText) {
      return { handled: false, action: 'clip-selection', reason: !parsedUrl ? 'invalid-url' : 'empty-selection' }
    }
    if (hasUrlCredentials(rawUrl)) {
      console.warn('[Curator] 划词摘录不支持包含账户凭据的网址')
      return { handled: false, action: 'clip-selection', reason: 'credentialed-url' }
    }
    const useTabTitle = !hasSubframeHttpUrl || rawFrameUrl === String(info.pageUrl || tab?.url || '').trim()
    const title = (useTabTitle ? cleanSingleLineText(tab?.title) : '') || deriveTitleFromUrl(parsedUrl)
    const fragmentUrl = buildTextFragmentUrl(rawUrl, selectionText)
    const clipPageUrl = extractContentHashRoute(rawUrl)
      ? stripTextFragmentDirectiveFromUrl(rawUrl)
      : rawUrl
    if (typeof deps.clipSelectionToBookmark === 'function') {
      await deps.clipSelectionToBookmark({
        url: clipPageUrl,
        title,
        selectionText,
        fragmentUrl,
        ...(typeof tab?.id === 'number' ? { tabId: tab.id } : {})
      })
    } else {
      await deps.captureUrlToInbox({
        url: fragmentUrl || rawUrl,
        title,
        ...(typeof tab?.id === 'number' ? { tabId: tab.id } : {})
      })
    }
    return { handled: true, action: 'clip-selection' }
  }

  if (info.menuItemId === CURATOR_CONTEXT_MENU_ARCHIVE_PAGE) {
    const rawUrl = String(info.pageUrl || tab?.url || '').trim()
    const parsedUrl = parseSafeHttpUrl(rawUrl)
    const tabId = typeof tab?.id === 'number' && Number.isSafeInteger(tab.id) && tab.id >= 0 && tab.id <= 2147483647
      ? tab.id
      : null
    if (!parsedUrl || tabId === null) {
      const reason = !parsedUrl ? 'invalid-url' : 'missing-tab-id'
      console.warn('[Curator] 当前页面不支持离线存档', { reason, url: rawUrl, tabId: tab?.id })
      if (typeof deps.notifyInvalidArchivePage === 'function') {
        await deps.notifyInvalidArchivePage(reason, rawUrl)
      }
      return { handled: false, action: 'archive-page', reason }
    }
    if (typeof deps.archivePageTab !== 'function') {
      return { handled: false, action: 'archive-page', reason: 'not-configured' }
    }
    const title = cleanSingleLineText(tab?.title) || deriveTitleFromUrl(parsedUrl)
    await deps.archivePageTab({ tabId, url: rawUrl, title })
    return { handled: true, action: 'archive-page' }
  }

  if (info.menuItemId === CURATOR_CONTEXT_MENU_OPEN_SIDEPANEL) {
    if (typeof tab?.windowId !== 'number' || !Number.isFinite(tab.windowId) || tab.windowId < 0) {
      return { handled: false, action: 'open-sidepanel', reason: 'missing-window-id' }
    }
    await deps.openSidePanel(tab.windowId)
    return { handled: true, action: 'open-sidepanel' }
  }

  return { handled: false, reason: 'unknown-menu-item' }
}
