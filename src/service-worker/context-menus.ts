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
  'menuItemId' | 'linkUrl' | 'pageUrl' | 'selectionText'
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

export function buildTextFragmentUrl(rawPageUrl: string, rawSelection: string): string {
  const parsedUrl = parseSafeHttpUrl(rawPageUrl)
  if (!parsedUrl) {
    return ''
  }
  const baseUrl = `${parsedUrl.origin}${parsedUrl.pathname}${parsedUrl.search}`
  const cleaned = cleanSingleLineText(rawSelection)
  if (!cleaned) {
    return baseUrl
  }

  const codePoints = Array.from(cleaned)
  const encodedFull = encodeTextFragmentComponent(cleaned)
  if (codePoints.length <= 80 && encodedFull.length <= MAX_ENCODED_TEXT_FRAGMENT_LENGTH) {
    return `${baseUrl}#:~:text=${encodedFull}`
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
        return `${baseUrl}#:~:text=${encodedStart},${encodedEnd}`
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
    return `${baseUrl}#:~:text=${encodeTextFragmentComponent(startToken.text)},${encodeTextFragmentComponent(endToken.text)}`
  }

  const compactSingle = takeEncodedPrefix(
    codePoints.slice(0, 80),
    MAX_ENCODED_TEXT_FRAGMENT_LENGTH
  )
  if (compactSingle.text) {
    return `${baseUrl}#:~:text=${encodeTextFragmentComponent(compactSingle.text)}`
  }
  return baseUrl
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
    const rawUrl = String(info.pageUrl || tab?.url || '').trim()
    const parsedUrl = parseSafeHttpUrl(rawUrl)
    const selectionText = cleanSingleLineText(info.selectionText)
    if (!parsedUrl || !selectionText) {
      return { handled: false, action: 'clip-selection', reason: !parsedUrl ? 'invalid-url' : 'empty-selection' }
    }
    const title = cleanSingleLineText(tab?.title) || deriveTitleFromUrl(parsedUrl)
    const fragmentUrl = buildTextFragmentUrl(rawUrl, selectionText)
    if (typeof deps.clipSelectionToBookmark === 'function') {
      await deps.clipSelectionToBookmark({
        url: rawUrl,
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
