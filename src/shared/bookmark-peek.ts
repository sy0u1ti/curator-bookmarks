import {
  getEffectiveBookmarkTags,
  loadBookmarkTagIndex,
  normalizeBookmarkTagUrl,
  type BookmarkTagIndex,
  type BookmarkTagRecord
} from './bookmark-tags.js'
import { parseBookmarkNotesBlocks } from './bookmark-highlights.js'
import {
  buildReminderUrlMatchKey,
  formatReminderRelativeLabel,
  loadBookmarkRemindersState,
  type BookmarkRemindersState
} from './bookmark-reminders.js'
import {
  loadContentSnapshotIndex,
  type ContentSnapshotIndex
} from './content-snapshot-search.js'
import {
  extractBookmarkBrokenDetail,
  type BookmarkBrokenDetail
} from './bookmark-broken-rescue.js'
import { STORAGE_KEYS } from './constants.js'
import { getLocalStorage, setLocalStorage } from './storage.js'
import { readAvailabilityEvidence } from './bookmark-availability-read.js'
import { extractDomain } from './text.js'
import {
  pointInMenuBounds,
  pointInMenuTriangle,
  type MenuBounds,
  type MenuPoint
} from '../ui/base/menu-intent.js'

export const BOOKMARK_PEEK_HOVER_OPEN_MS = 700
export const BOOKMARK_PEEK_HOVER_CLOSE_MS = 300
export const BOOKMARK_PEEK_HOVER_WARM_SWAP_MS = 120
export const BOOKMARK_PEEK_FAST_POINTER_SPEED_PX_PER_MS = 0.12
export const BOOKMARK_PEEK_SCROLL_COOLDOWN_MS = 160

export interface PointerTrailSample {
  x: number
  y: number
  t: number
}
export const BOOKMARK_PEEK_ENABLED_STORAGE_KEY = 'curatorBookmarkPeekEnabled'
const MAX_PEEK_TAGS = 6

export function resolveBookmarkPeekEnabled(value: unknown): boolean {
  return value !== false
}

export async function loadBookmarkPeekEnabled(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return true
  }
  const stored = await getLocalStorage([BOOKMARK_PEEK_ENABLED_STORAGE_KEY])
  return resolveBookmarkPeekEnabled(stored[BOOKMARK_PEEK_ENABLED_STORAGE_KEY])
}

export async function saveBookmarkPeekEnabled(enabled: boolean): Promise<boolean> {
  const normalized = Boolean(enabled)
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return normalized
  }
  await setLocalStorage({ [BOOKMARK_PEEK_ENABLED_STORAGE_KEY]: normalized })
  return normalized
}

export interface BookmarkPeekInput {
  bookmarkId: string
  title: string
  url: string
  folderPath?: string
}

export interface BookmarkPeekHighlightPreview {
  count: number
  firstQuote: string
  firstFragmentUrl: string
}

export interface BookmarkPeekReminderPreview {
  id: string
  remindAt: number
  relativeLabel: string
  note: string
}

export interface BookmarkPeekSnapshot {
  bookmarkId: string
  title: string
  url: string
  domain: string
  folderPath: string
  tags: string[]
  notes: string
  plainNotes: string
  highlights: BookmarkPeekHighlightPreview
  snapshotSummary: string
  hasSnapshot: boolean
  nextReminder: BookmarkPeekReminderPreview | null
  brokenDetail: BookmarkBrokenDetail | null
}

export interface BookmarkPeekSuppressionState {
  enabled?: boolean
  scrolling: boolean
  dragging: boolean
  selectionMode: boolean
  contextMenuOpen: boolean
  modalOpen: boolean
  quicklinkOpen: boolean
  privacyMode: boolean
}

function findTagRecordForBookmark(
  tagIndex: BookmarkTagIndex | null | undefined,
  bookmarkId: string,
  url: string
): BookmarkTagRecord | null {
  const records = tagIndex?.records
  if (!records) {
    return null
  }
  if (bookmarkId && records[bookmarkId]) {
    return records[bookmarkId]
  }
  const normalizedUrl = normalizeBookmarkTagUrl(url)
  if (!normalizedUrl) {
    return null
  }
  for (const record of Object.values(records)) {
    if (record && normalizeBookmarkTagUrl(record.url) === normalizedUrl) {
      return record
    }
  }
  return null
}

function findNextPendingReminder(
  remindersState: BookmarkRemindersState | null | undefined,
  bookmarkId: string,
  url: string,
  nowDate: Date
): BookmarkPeekReminderPreview | null {
  const items = remindersState?.items
  if (!Array.isArray(items) || !items.length) {
    return null
  }
  const urlKey = buildReminderUrlMatchKey(url)
  let earliest: { id: string; remindAt: number; note: string } | null = null
  for (const item of items) {
    if (!item || item.status !== 'pending' || !Number.isFinite(item.remindAt)) {
      continue
    }
    const idMatch = Boolean(bookmarkId && item.bookmarkId && item.bookmarkId === bookmarkId)
    const urlMatch = Boolean(urlKey && buildReminderUrlMatchKey(item.url) === urlKey)
    if (!idMatch && !urlMatch) {
      continue
    }
    if (!earliest || item.remindAt < earliest.remindAt) {
      earliest = { id: item.id, remindAt: item.remindAt, note: String(item.note || '').trim() }
    }
  }
  if (!earliest) {
    return null
  }
  return {
    id: earliest.id,
    remindAt: earliest.remindAt,
    relativeLabel: formatReminderRelativeLabel(earliest.remindAt, nowDate),
    note: earliest.note
  }
}

export function buildBookmarkPeekSnapshot({
  bookmark,
  tagIndex,
  snapshotIndex,
  remindersState,
  detectionHistory,
  pendingAvailabilityResults,
  now = new Date()
}: {
  bookmark: BookmarkPeekInput
  tagIndex?: BookmarkTagIndex | null
  snapshotIndex?: ContentSnapshotIndex | null
  remindersState?: BookmarkRemindersState | null
  detectionHistory?: unknown
  pendingAvailabilityResults?: unknown
  now?: Date
}): BookmarkPeekSnapshot {
  const bookmarkId = String(bookmark.bookmarkId || '').trim()
  const url = String(bookmark.url || '').trim()
  const title = String(bookmark.title || '').trim() || url || '未命名书签'
  const folderPath = String(bookmark.folderPath || '').trim()
  const domain = extractDomain(url)

  const tagRecord = findTagRecordForBookmark(tagIndex, bookmarkId, url)
  const tags = getEffectiveBookmarkTags(tagRecord).slice(0, MAX_PEEK_TAGS)
  const notes = String(tagRecord?.notes || '')
  const parsedNotes = parseBookmarkNotesBlocks(notes)
  const firstClip = parsedNotes.clips[0]

  const snapshotRecord = bookmarkId ? snapshotIndex?.records?.[bookmarkId] : undefined
  const snapshotSummary = String(snapshotRecord?.summary || '').trim()
  const hasSnapshot = Boolean(
    snapshotRecord &&
      (snapshotRecord.hasFullText ||
        snapshotRecord.fullTextBytes > 0 ||
        Boolean(snapshotSummary) ||
        snapshotRecord.headings.length > 0)
  )

  const nextReminder = findNextPendingReminder(remindersState, bookmarkId, url, now)
  const brokenDetail = extractBookmarkBrokenDetail({
    bookmarkId,
    url,
    detectionHistory,
    pendingAvailabilityResults
  })

  return {
    bookmarkId,
    title,
    url,
    domain,
    folderPath,
    tags,
    notes,
    plainNotes: parsedNotes.plainNotes,
    highlights: {
      count: parsedNotes.clips.length,
      firstQuote: firstClip?.quote || '',
      firstFragmentUrl: firstClip?.fragmentUrl || ''
    },
    snapshotSummary,
    hasSnapshot,
    nextReminder,
    brokenDetail
  }
}

export async function loadBookmarkPeekSnapshot(
  bookmark: BookmarkPeekInput
): Promise<BookmarkPeekSnapshot> {
  try {
    const [tagIndex, snapshotIndex, remindersState, availabilityStored] = await Promise.all([
      loadBookmarkTagIndex(),
      loadContentSnapshotIndex(),
      loadBookmarkRemindersState(),
      typeof chrome !== 'undefined' && chrome.storage?.local
        ? readAvailabilityEvidence()
        : Promise.resolve({} as Record<string, unknown>)
    ])
    return buildBookmarkPeekSnapshot({
      bookmark,
      tagIndex,
      snapshotIndex,
      remindersState,
      detectionHistory: availabilityStored[STORAGE_KEYS.detectionHistory],
      pendingAvailabilityResults: availabilityStored[STORAGE_KEYS.pendingAvailabilityResults]
    })
  } catch (error) {
    console.warn('读取书签速览元数据失败。', error)
    throw error
  }
}

export function shouldSuppressBookmarkPeek(state: BookmarkPeekSuppressionState): boolean {
  return Boolean(
    state.enabled === false ||
      state.scrolling ||
      state.dragging ||
      state.selectionMode ||
      state.contextMenuOpen ||
      state.modalOpen ||
      state.quicklinkOpen ||
      state.privacyMode
  )
}

export function isPointerHeadingToPeekPopover(
  previous: MenuPoint | null,
  current: MenuPoint | null,
  popoverBounds: MenuBounds | null
): boolean {
  if (!previous || !current || !popoverBounds) {
    return false
  }
  if (pointInMenuBounds(current, popoverBounds)) {
    return true
  }
  const pad = 10
  const left = popoverBounds.left - pad
  const right = popoverBounds.right + pad
  const top = popoverBounds.top - pad
  const bottom = popoverBounds.bottom + pad

  if (previous.x < left && current.x > previous.x) {
    return pointInMenuTriangle(current, previous, { x: left, y: top }, { x: left, y: bottom })
  }
  if (previous.x > right && current.x < previous.x) {
    return pointInMenuTriangle(current, previous, { x: right, y: top }, { x: right, y: bottom })
  }
  if (previous.y < top && current.y > previous.y) {
    return pointInMenuTriangle(current, previous, { x: left, y: top }, { x: right, y: top })
  }
  if (previous.y > bottom && current.y < previous.y) {
    return pointInMenuTriangle(current, previous, { x: left, y: bottom }, { x: right, y: bottom })
  }
  return false
}

export function isPointerSweepingFast(
  samples: readonly PointerTrailSample[],
  now: number,
  windowMs = 90,
  thresholdPxPerMs = BOOKMARK_PEEK_FAST_POINTER_SPEED_PX_PER_MS
): boolean {
  if (samples.length < 2) return false
  const latest = samples[samples.length - 1]
  if (!latest || now - latest.t > windowMs) return false
  const cutoff = latest.t - windowMs
  let anchor = samples[0]
  for (let i = samples.length - 2; i >= 0; i--) {
    anchor = samples[i]
    if (anchor.t <= cutoff) break
  }
  const dt = latest.t - anchor.t
  if (dt < 8) return false
  const dist = Math.hypot(latest.x - anchor.x, latest.y - anchor.y)
  return dist / dt > thresholdPxPerMs
}
