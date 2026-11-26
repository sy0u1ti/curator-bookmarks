import {
  BOOKMARK_REMINDERS_STORAGE_KEY, buildReminderUrlMatchKey,
  normalizeBookmarkRemindersState, normalizeSafeReminderUrl
} from './bookmark-reminders.js'
import {
  BOOKMARK_TAG_INDEX_VERSION, buildBookmarkTagDuplicateKey, normalizeBookmarkTagRecord,
  normalizeBookmarkTagUrl, type BookmarkTagIndex, type BookmarkTagRecord
} from './bookmark-tags.js'
import { normalizeContentSnapshotIndex, type ContentSnapshotRecord } from './content-snapshot-search.js'
import {
  READ_LATER_STORAGE_KEY, normalizeReadLaterState, normalizeReadLaterUrl, type ReadLaterItem
} from './read-later.js'
import { updateContentSnapshotIndexInRepository } from './repositories/snapshot-repository.js'
import { updateBookmarkTagIndexInRepository } from './repositories/tag-repository.js'
import { getLocalStorage, setLocalStorage, withLocalStorageTransaction, type LocalStorageTransaction } from './storage.js'
import { isSearchContentForBookmark } from './search/content-identity.js'
import { buildDuplicateKey } from './text.js'
import { cleanTrackingUrl } from './url-cleaner.js'

export type BookmarkUrlSyncMode = 'preserve-snapshot' | 'manual-edit'

export interface BookmarkUrlChangeEntry {
  bookmarkId: string
  previousUrl?: string
  nextUrl: string
  title?: string
  path?: string
}

export interface BookmarkUrlSyncOptions { mode?: BookmarkUrlSyncMode; now?: number; skipTagSync?: boolean }
export interface BookmarkUrlSyncTagRollback { bookmarkId: string; url: string; normalizedUrl: string; duplicateKey: string; title: string; path: string }
export interface BookmarkUrlSyncSnapshotRollback { bookmarkId: string; url: string }
export interface BookmarkUrlSyncReminderRollback { id: string; sourceBookmarkId: string; url: string }
export interface BookmarkUrlSyncReadLaterRollback { id: string; sourceBookmarkId: string; previousItem: ReadLaterItem }

export interface BookmarkUrlSyncRollback {
  tags: BookmarkUrlSyncTagRollback[]
  snapshots: BookmarkUrlSyncSnapshotRollback[]
  reminders: BookmarkUrlSyncReminderRollback[]
  readLater: BookmarkUrlSyncReadLaterRollback[]
}

export interface BookmarkUrlSyncResult {
  updatedTags: number
  updatedSnapshots: number
  updatedReminders: number
  updatedReadLater: number
  rollback: BookmarkUrlSyncRollback
  tagIndex?: BookmarkTagIndex
}

export interface BookmarkUrlSyncRollbackOptions { bookmarkIds?: Iterable<string>; now?: number; skipTagSync?: boolean }
interface NormalizedUrlChange { bookmarkId: string; previousUrl: string; nextUrl: string; title: string; path: string }

const emptyRollback = (): BookmarkUrlSyncRollback => ({ tags: [], snapshots: [], reminders: [], readLater: [] })
const emptySyncResult = (): BookmarkUrlSyncResult => ({
  updatedTags: 0, updatedSnapshots: 0, updatedReminders: 0, updatedReadLater: 0, rollback: emptyRollback()
})
const hasLocalStorageSupport = () =>
  typeof chrome !== 'undefined' &&
  typeof chrome.storage?.local?.get === 'function' &&
  typeof chrome.storage?.local?.set === 'function'

function normalizeUrlComparisonIdentity(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(cleanTrackingUrl(trimmed).cleanedUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '')
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/'
    const sortedParams = [...parsed.searchParams.entries()]
      .sort(([lKey, lVal], [rKey, rVal]) => lKey.localeCompare(rKey) || lVal.localeCompare(rVal))
      .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
      .join('&')
    return `${host}:${parsed.port || ''}${pathname}?${sortedParams}`
  } catch {
    return ''
  }
}

export function isSameSitePathAfterTrackingCleanup(previousUrl: string, nextUrl: string): boolean {
  const prevId = normalizeUrlComparisonIdentity(previousUrl)
  const nextId = normalizeUrlComparisonIdentity(nextUrl)
  return Boolean(prevId && nextId && prevId === nextId)
}

export function hasBookmarkUrlSyncRollback(rollback: BookmarkUrlSyncRollback | null | undefined): boolean {
  return Boolean(rollback && (rollback.tags.length || rollback.snapshots.length || rollback.reminders.length || rollback.readLater.length))
}

export function formatBookmarkUrlSyncWarning(error: unknown, fallback = '关联存储同步失败'): string {
  const detail = error instanceof Error && error.message.trim() ? error.message.trim() : ''
  return detail ? `${fallback}：${detail}` : fallback
}

function normalizeUrlChangeEntries(entries: readonly BookmarkUrlChangeEntry[]): NormalizedUrlChange[] {
  const deduped = new Map<string, NormalizedUrlChange>()
  for (const raw of Array.isArray(entries) ? entries : []) {
    const bookmarkId = String(raw?.bookmarkId ?? '').trim()
    const nextUrl = String(raw?.nextUrl ?? '').trim()
    if (!bookmarkId || !nextUrl) continue
    const previousUrl = String(raw?.previousUrl ?? '').trim()
    if (previousUrl && previousUrl === nextUrl) continue
    deduped.set(bookmarkId, {
      bookmarkId, previousUrl, nextUrl,
      title: String(raw?.title ?? '').trim(),
      path: String(raw?.path ?? '').trim()
    })
  }
  return Array.from(deduped.values())
}

async function applyTagRecordUrlPatches(
  patches: ReadonlyArray<{ bookmarkId: string; url: string; normalizedUrl?: string; duplicateKey?: string; title?: string; path?: string }>,
  now: number,
  transaction: LocalStorageTransaction
): Promise<{ tagIndex: BookmarkTagIndex; rollback: BookmarkUrlSyncTagRollback[] }> {
  let localRollback: BookmarkUrlSyncTagRollback[] = []
  const tagIndex = await updateBookmarkTagIndexInRepository((current) => {
    const nextUpdatedAt = Math.max(now, (Number(current.updatedAt) || 0) + 1)
    const nextRecords: Record<string, BookmarkTagRecord> = { ...current.records }
    const changedRollback: BookmarkUrlSyncTagRollback[] = []
    for (const patch of patches) {
      const existing = current.records[patch.bookmarkId]
      if (!existing) continue
      const nextNormalizedUrl = patch.normalizedUrl ?? normalizeBookmarkTagUrl(patch.url)
      const nextDuplicateKey = patch.duplicateKey ?? buildBookmarkTagDuplicateKey(patch.url)
      const nextTitle = patch.title || existing.title
      const nextPath = patch.path || existing.path
      if (
        existing.url === patch.url && existing.normalizedUrl === nextNormalizedUrl &&
        existing.duplicateKey === nextDuplicateKey && existing.title === nextTitle && existing.path === nextPath
      ) continue
      const normalized = normalizeBookmarkTagRecord({
        ...existing, url: patch.url, normalizedUrl: nextNormalizedUrl,
        duplicateKey: nextDuplicateKey, title: nextTitle, path: nextPath, updatedAt: nextUpdatedAt
      })
      if (!normalized) continue
      changedRollback.push({
        bookmarkId: patch.bookmarkId, url: existing.url, normalizedUrl: existing.normalizedUrl,
        duplicateKey: existing.duplicateKey, title: existing.title, path: existing.path
      })
      nextRecords[patch.bookmarkId] = normalized
    }
    if (!changedRollback.length) return current
    localRollback = changedRollback
    return { version: BOOKMARK_TAG_INDEX_VERSION, updatedAt: nextUpdatedAt, records: nextRecords }
  }, transaction)
  return { tagIndex, rollback: localRollback }
}

async function applySnapshotUrlPatches(
  patches: ReadonlyArray<{ bookmarkId: string; url: string; previousUrl?: string }>,
  mode: BookmarkUrlSyncMode,
  now: number,
  transaction: LocalStorageTransaction
): Promise<BookmarkUrlSyncSnapshotRollback[]> {
  let localRollback: BookmarkUrlSyncSnapshotRollback[] = []
  await updateContentSnapshotIndexInRepository((current) => {
    const normalizedCurrent = normalizeContentSnapshotIndex(current)
    const nextRecords: Record<string, ContentSnapshotRecord> = { ...normalizedCurrent.records }
    const changedRollback: BookmarkUrlSyncSnapshotRollback[] = []
    for (const patch of patches) {
      const existing = normalizedCurrent.records[patch.bookmarkId]
      if (!existing || existing.url === patch.url) continue
      if (mode === 'manual-edit') {
        if (!isSameSitePathAfterTrackingCleanup(existing.url, patch.url)) continue
      } else if (patch.previousUrl && existing.url && !isSearchContentForBookmark({ url: patch.previousUrl }, existing)) {
        continue
      }
      changedRollback.push({ bookmarkId: patch.bookmarkId, url: existing.url })
      nextRecords[patch.bookmarkId] = { ...existing, url: patch.url }
    }
    if (!changedRollback.length) return normalizedCurrent
    localRollback = changedRollback
    return { version: 1, updatedAt: Math.max(now, (Number(normalizedCurrent.updatedAt) || 0) + 1), records: nextRecords }
  }, transaction)
  return localRollback
}

function patchRemindersAndReadLater(
  stored: Record<string, unknown>,
  now: number,
  resolveReminderUrl: (item: { id: string; url: string; bookmarkId?: string }) => { nextUrl: string; sourceBookmarkId: string } | null,
  resolveReadLaterUpdate: (item: ReadLaterItem) => { url: string; host: string; sourceBookmarkId: string } | null,
  missingReadLaterItems: readonly ReadLaterItem[] = []
): {
  patch: Record<string, unknown>
  reminderRollback: BookmarkUrlSyncReminderRollback[]
  readLaterRollback: BookmarkUrlSyncReadLaterRollback[]
  updatedReminders: number
  updatedReadLater: number
} {
  const patch: Record<string, unknown> = {}
  const reminderRollback: BookmarkUrlSyncReminderRollback[] = []
  const readLaterRollback: BookmarkUrlSyncReadLaterRollback[] = []
  let updatedReminders = 0
  let updatedReadLater = 0

  if (stored[BOOKMARK_REMINDERS_STORAGE_KEY] !== undefined) {
    const current = normalizeBookmarkRemindersState(stored[BOOKMARK_REMINDERS_STORAGE_KEY])
    let changed = false
    const nextItems = current.items.map((item) => {
      const target = resolveReminderUrl(item)
      if (!target) return item
      const safeUrl = normalizeSafeReminderUrl(target.nextUrl)
      if (!safeUrl || item.url === safeUrl) return item
      reminderRollback.push({ id: item.id, sourceBookmarkId: target.sourceBookmarkId, url: item.url })
      updatedReminders += 1
      changed = true
      return { ...item, url: safeUrl, updatedAt: now }
    })
    if (changed) {
      patch[BOOKMARK_REMINDERS_STORAGE_KEY] = normalizeBookmarkRemindersState({
        version: 1, updatedAt: Math.max(now, current.updatedAt + 1), items: nextItems
      })
    }
  }

  if (stored[READ_LATER_STORAGE_KEY] !== undefined) {
    const current = normalizeReadLaterState(stored[READ_LATER_STORAGE_KEY])
    const seenIds = new Set<string>()
    let changed = false
    const nextItems = current.items.map((item) => {
      seenIds.add(item.id)
      const target = resolveReadLaterUpdate(item)
      if (!target || (item.url === target.url && item.host === target.host)) return item
      readLaterRollback.push({ id: item.id, sourceBookmarkId: target.sourceBookmarkId, previousItem: { ...item } })
      updatedReadLater += 1
      changed = true
      return { ...item, url: target.url, host: target.host }
    })
    for (const missing of missingReadLaterItems) {
      if (seenIds.has(missing.id)) continue
      nextItems.push({ ...missing })
      updatedReadLater += 1
      changed = true
    }
    if (changed) {
      patch[READ_LATER_STORAGE_KEY] = normalizeReadLaterState({
        version: 1, updatedAt: Math.max(now, current.updatedAt + 1), items: nextItems
      })
    }
  }

  return { patch, reminderRollback, readLaterRollback, updatedReminders, updatedReadLater }
}

export async function syncBookmarkUrlChanges(
  entries: readonly BookmarkUrlChangeEntry[],
  options: BookmarkUrlSyncOptions = {}
): Promise<BookmarkUrlSyncResult> {
  const normalizedEntries = normalizeUrlChangeEntries(entries)
  if (!normalizedEntries.length || !hasLocalStorageSupport()) return emptySyncResult()

  const mode: BookmarkUrlSyncMode = options.mode ?? 'preserve-snapshot'
  const now = Number.isFinite(options.now) ? Math.floor(Number(options.now)) : Date.now()
  const entryById = new Map<string, NormalizedUrlChange>()
  const entryByPrevDup = new Map<string, NormalizedUrlChange>()
  const entryByPrevRem = new Map<string, NormalizedUrlChange>()
  const entryByPrevRl = new Map<string, NormalizedUrlChange>()

  for (const entry of normalizedEntries) {
    entryById.set(entry.bookmarkId, entry)
    if (!entry.previousUrl) continue
    const dupKey = buildDuplicateKey(entry.previousUrl)
    if (dupKey && !entryByPrevDup.has(dupKey)) entryByPrevDup.set(dupKey, entry)
    const remKey = buildReminderUrlMatchKey(entry.previousUrl)
    if (remKey && !entryByPrevRem.has(remKey)) entryByPrevRem.set(remKey, entry)
    const rlKey = normalizeReadLaterUrl(entry.previousUrl)?.canonicalKey || ''
    if (rlKey && !entryByPrevRl.has(rlKey)) entryByPrevRl.set(rlKey, entry)
  }

  return withLocalStorageTransaction(async (transaction) => {
    const rollback = emptyRollback()
    let savedTagIndex: BookmarkTagIndex | undefined

    if (!options.skipTagSync) {
      const tagRes = await applyTagRecordUrlPatches(
        normalizedEntries.map((entry) => ({
          bookmarkId: entry.bookmarkId, url: entry.nextUrl, title: entry.title, path: entry.path
        })),
        now, transaction
      )
      savedTagIndex = tagRes.tagIndex
      rollback.tags = tagRes.rollback
    }

    rollback.snapshots = await applySnapshotUrlPatches(
      normalizedEntries.map((entry) => ({
        bookmarkId: entry.bookmarkId, url: entry.nextUrl, previousUrl: entry.previousUrl
      })),
      mode, now, transaction
    )

    const stored = await getLocalStorage([BOOKMARK_REMINDERS_STORAGE_KEY, READ_LATER_STORAGE_KEY])
    const auxRes = patchRemindersAndReadLater(
      stored, now,
      (item) => {
        const matched = item.bookmarkId
          ? entryById.get(item.bookmarkId)
          : (entryByPrevRem.get(buildReminderUrlMatchKey(item.url)) ?? entryByPrevDup.get(buildDuplicateKey(item.url)))
        return matched ? { nextUrl: matched.nextUrl, sourceBookmarkId: matched.bookmarkId } : null
      },
      (item) => {
        const matched = item.bookmarkId
          ? entryById.get(item.bookmarkId)
          : (entryByPrevRl.get(normalizeReadLaterUrl(item.url)?.canonicalKey || '') ?? entryByPrevDup.get(buildDuplicateKey(item.url)))
        if (!matched) return null
        const normalizedNext = normalizeReadLaterUrl(matched.nextUrl)
        return normalizedNext ? { url: normalizedNext.url, host: normalizedNext.host, sourceBookmarkId: matched.bookmarkId } : null
      }
    )
    rollback.reminders = auxRes.reminderRollback
    rollback.readLater = auxRes.readLaterRollback
    if (Object.keys(auxRes.patch).length > 0) await setLocalStorage(auxRes.patch, { transaction })

    return {
      updatedTags: rollback.tags.length,
      updatedSnapshots: rollback.snapshots.length,
      updatedReminders: auxRes.updatedReminders,
      updatedReadLater: auxRes.updatedReadLater,
      rollback,
      tagIndex: savedTagIndex
    }
  })
}

export async function rollbackBookmarkUrlSync(
  rollback: BookmarkUrlSyncRollback | null | undefined,
  options: BookmarkUrlSyncRollbackOptions = {}
): Promise<BookmarkUrlSyncResult> {
  if (!hasBookmarkUrlSyncRollback(rollback) || !hasLocalStorageSupport()) return emptySyncResult()

  const allowedIds = options.bookmarkIds
    ? new Set(Array.from(options.bookmarkIds, (id) => String(id).trim()).filter(Boolean))
    : null
  const isAllowed = (bookmarkId: string) => !allowedIds || allowedIds.has(bookmarkId)
  const tagEntries = options.skipTagSync ? [] : rollback!.tags.filter((entry) => isAllowed(entry.bookmarkId))
  const snapshotEntries = rollback!.snapshots.filter((entry) => isAllowed(entry.bookmarkId))
  const reminderEntries = rollback!.reminders.filter((entry) => isAllowed(entry.sourceBookmarkId))
  const readLaterEntries = rollback!.readLater.filter((entry) => isAllowed(entry.sourceBookmarkId))
  if (!tagEntries.length && !snapshotEntries.length && !reminderEntries.length && !readLaterEntries.length) {
    return emptySyncResult()
  }

  const now = Number.isFinite(options.now) ? Math.floor(Number(options.now)) : Date.now()
  return withLocalStorageTransaction(async (transaction) => {
    let updatedTags = 0
    let updatedSnapshots = 0
    let restoredTagIndex: BookmarkTagIndex | undefined

    if (tagEntries.length > 0) {
      const tagRes = await applyTagRecordUrlPatches(tagEntries, now, transaction)
      restoredTagIndex = tagRes.tagIndex
      updatedTags = tagRes.rollback.length
    }
    if (snapshotEntries.length > 0) {
      updatedSnapshots = (await applySnapshotUrlPatches(snapshotEntries, 'preserve-snapshot', now, transaction)).length
    }

    let updatedReminders = 0
    let updatedReadLater = 0
    if (reminderEntries.length > 0 || readLaterEntries.length > 0) {
      const remById = new Map(reminderEntries.map((entry) => [entry.id, entry]))
      const rlById = new Map(readLaterEntries.map((entry) => [entry.id, entry]))
      const stored = await getLocalStorage([BOOKMARK_REMINDERS_STORAGE_KEY, READ_LATER_STORAGE_KEY])
      const auxRes = patchRemindersAndReadLater(
        stored, now,
        (item) => {
          const entry = remById.get(item.id)
          return entry ? { nextUrl: entry.url, sourceBookmarkId: entry.sourceBookmarkId } : null
        },
        (item) => {
          const entry = rlById.get(item.id)
          return entry ? { url: entry.previousItem.url, host: entry.previousItem.host, sourceBookmarkId: entry.sourceBookmarkId } : null
        },
        readLaterEntries.map((entry) => entry.previousItem)
      )
      updatedReminders = auxRes.updatedReminders
      updatedReadLater = auxRes.updatedReadLater
      if (Object.keys(auxRes.patch).length > 0) await setLocalStorage(auxRes.patch, { transaction })
    }

    return {
      updatedTags, updatedSnapshots, updatedReminders, updatedReadLater,
      rollback: emptyRollback(),
      tagIndex: restoredTagIndex
    }
  })
}
