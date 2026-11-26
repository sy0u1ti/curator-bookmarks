import {
  BOOKMARK_REMINDER_ALARM_NAME, BOOKMARK_REMINDERS_STORAGE_KEY, MAX_REMINDER_TITLE_LENGTH,
  buildReminderUrlMatchKey, cleanReminderText, computeNextReminderAlarmAt,
  normalizeBookmarkRemindersState, normalizeSafeReminderUrl,
  type BookmarkReminderItem, type BookmarkRemindersState
} from './bookmark-reminders.js'
import { STORAGE_KEYS } from './constants.js'
import {
  DEFAULT_NEW_TAB_WORKSPACE_ID, MAX_WORKSPACE_PINNED_BOOKMARKS, normalizeNewTabWorkspaceSettings,
  type NewTabWorkspace, type NewTabWorkspaceSettings
} from './newtab-workspace-settings.js'
import { READ_LATER_STORAGE_KEY, normalizeReadLaterState, setReadLaterItemBookmarkId } from './read-later.js'
import {
  getLocalStorage, removeLocalStorage, setLocalStorage, withLocalStorageTransaction,
  type LocalStorageTransaction
} from './storage.js'

export interface RecycleWorkspacePinSlot { workspaceId: string; index: number; beforeIds?: string[]; afterIds?: string[] }
export interface RecycleAuxiliarySnapshot { reminders?: BookmarkReminderItem[]; workspacePinSlots?: RecycleWorkspacePinSlot[]; readLaterItemIds?: string[] }
interface KeyRollbackEntry { existed: boolean; rawValue: unknown }
export interface RecycleAuxiliaryRollbackSnapshot {
  reminders?: KeyRollbackEntry; workspaceSettings?: KeyRollbackEntry; readLater?: KeyRollbackEntry
  restoredIdMapping?: { oldBookmarkId: string; newBookmarkId: string }
}

const MAX_RECENT_RESTORED_ID_MAP = 256
const recentRestoredBookmarkIdMap = new Map<string, string>()

function recordRestoredBookmarkId(oldId: string, newId: string): void {
  if (!oldId || !newId || oldId === newId) return
  recentRestoredBookmarkIdMap.delete(oldId)
  recentRestoredBookmarkIdMap.set(oldId, newId)
  while (recentRestoredBookmarkIdMap.size > MAX_RECENT_RESTORED_ID_MAP) {
    const oldest = recentRestoredBookmarkIdMap.keys().next().value
    if (oldest === undefined) break
    recentRestoredBookmarkIdMap.delete(oldest)
  }
}

const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function normalizeIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const entry of raw) {
    const id = String(entry || '').trim()
    if (id && !seen.has(id)) { seen.add(id); out.push(id) }
  }
  return out
}

function pushGrouped<T>(map: Map<string, T[]>, key: string, value: T): void {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

function readRawWorkspaces(rawSettings: unknown): NewTabWorkspace[] {
  if (!isPlainRecord(rawSettings) || !Array.isArray(rawSettings.workspaces)) return []
  const result: NewTabWorkspace[] = []
  const seenIds = new Set<string>()
  for (const candidate of rawSettings.workspaces) {
    if (!isPlainRecord(candidate)) continue
    const id = String(candidate.id || '').trim()
    if (!id || seenIds.has(id)) continue
    seenIds.add(id)
    result.push({
      id, name: String(candidate.name || id), pinnedIds: normalizeIdList(candidate.pinnedIds),
      createdAt: Number(candidate.createdAt) || 0, updatedAt: Number(candidate.updatedAt) || 0
    })
  }
  return result
}

function captureKeyRollback(stored: Record<string, unknown>, key: string): KeyRollbackEntry {
  const existed = Object.prototype.hasOwnProperty.call(stored, key)
  return { existed, rawValue: existed ? structuredClone(stored[key]) : undefined }
}

export function normalizeRecycleAuxiliarySnapshot(raw: unknown): RecycleAuxiliarySnapshot | null {
  if (!isPlainRecord(raw)) return null
  const reminders = Array.isArray(raw.reminders)
    ? normalizeBookmarkRemindersState({ version: 1, updatedAt: 1, items: raw.reminders }).items
    : []
  const workspacePinSlots: RecycleWorkspacePinSlot[] = []
  const seenWorkspaces = new Set<string>()
  if (Array.isArray(raw.workspacePinSlots)) {
    for (const slot of raw.workspacePinSlots) {
      if (!isPlainRecord(slot)) continue
      const workspaceId = String(slot.workspaceId || '').trim()
      const index = Number(slot.index)
      if (!workspaceId || seenWorkspaces.has(workspaceId) || !Number.isFinite(index) || index < 0) continue
      seenWorkspaces.add(workspaceId)
      const beforeIds = normalizeIdList(slot.beforeIds)
      const afterIds = normalizeIdList(slot.afterIds)
      workspacePinSlots.push({
        workspaceId, index: Math.trunc(index),
        ...(beforeIds.length ? { beforeIds } : {}), ...(afterIds.length ? { afterIds } : {})
      })
    }
  }
  const readLaterItemIds = normalizeIdList(raw.readLaterItemIds)
  if (!reminders.length && !workspacePinSlots.length && !readLaterItemIds.length) return null
  return {
    ...(reminders.length ? { reminders } : {}),
    ...(workspacePinSlots.length ? { workspacePinSlots } : {}),
    ...(readLaterItemIds.length ? { readLaterItemIds } : {})
  }
}

export async function collectRecycleAuxiliarySnapshots(
  bookmarkIds: readonly string[]
): Promise<Map<string, RecycleAuxiliarySnapshot>> {
  const targetIds = new Set(bookmarkIds.map((id) => String(id || '').trim()).filter(Boolean))
  const snapshots = new Map<string, RecycleAuxiliarySnapshot>()
  if (!targetIds.size) return snapshots

  const stored = await getLocalStorage<Record<string, unknown>>([
    BOOKMARK_REMINDERS_STORAGE_KEY, STORAGE_KEYS.newTabWorkspaceSettings, READ_LATER_STORAGE_KEY
  ])
  const remindersByBookmark = new Map<string, BookmarkReminderItem[]>()
  for (const item of normalizeBookmarkRemindersState(stored[BOOKMARK_REMINDERS_STORAGE_KEY]).items) {
    if (item.bookmarkId && targetIds.has(item.bookmarkId)) pushGrouped(remindersByBookmark, item.bookmarkId, { ...item })
  }
  const pinSlotsByBookmark = new Map<string, RecycleWorkspacePinSlot[]>()
  for (const workspace of readRawWorkspaces(stored[STORAGE_KEYS.newTabWorkspaceSettings])) {
    workspace.pinnedIds.forEach((pinnedId, index) => {
      if (!targetIds.has(pinnedId)) return
      const beforeIds = workspace.pinnedIds.slice(0, index)
      const afterIds = workspace.pinnedIds.slice(index + 1)
      pushGrouped(pinSlotsByBookmark, pinnedId, {
        workspaceId: workspace.id, index,
        ...(beforeIds.length ? { beforeIds } : {}), ...(afterIds.length ? { afterIds } : {})
      })
    })
  }
  const readLaterByBookmark = new Map<string, string[]>()
  for (const item of normalizeReadLaterState(stored[READ_LATER_STORAGE_KEY]).items) {
    if (item.bookmarkId && targetIds.has(item.bookmarkId)) pushGrouped(readLaterByBookmark, item.bookmarkId, item.id)
  }
  for (const bookmarkId of targetIds) {
    const reminders = remindersByBookmark.get(bookmarkId)
    const workspacePinSlots = pinSlotsByBookmark.get(bookmarkId)
    const readLaterItemIds = readLaterByBookmark.get(bookmarkId)
    if (!reminders?.length && !workspacePinSlots?.length && !readLaterItemIds?.length) continue
    snapshots.set(bookmarkId, {
      ...(reminders?.length ? { reminders } : {}),
      ...(workspacePinSlots?.length ? { workspacePinSlots } : {}),
      ...(readLaterItemIds?.length ? { readLaterItemIds } : {})
    })
  }
  return snapshots
}

async function syncReminderAlarm(state: BookmarkRemindersState, now: number): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.alarms) return
  const nextWhen = computeNextReminderAlarmAt(state, now)
  if (nextWhen === null) {
    if (typeof chrome.alarms.clear === 'function') await chrome.alarms.clear(BOOKMARK_REMINDER_ALARM_NAME)
    return
  }
  if (typeof chrome.alarms.create === 'function') await chrome.alarms.create(BOOKMARK_REMINDER_ALARM_NAME, { when: nextWhen })
}

const buildReminderDedupKey = (item: Pick<BookmarkReminderItem, 'bookmarkId' | 'status' | 'remindAt' | 'url'>): string =>
  `${item.bookmarkId || ''}\u0000${item.status}\u0000${item.remindAt}\u0000${buildReminderUrlMatchKey(item.url)}`

function mergeRestoredReminders(
  currentState: BookmarkRemindersState,
  snapshotReminders: readonly BookmarkReminderItem[],
  newBookmarkId: string,
  newTitle: string,
  newUrl: string,
  now: number
): { nextState: BookmarkRemindersState; changed: boolean } {
  const safeUrl = normalizeSafeReminderUrl(newUrl)
  const cleanTitle = cleanReminderText(newTitle, MAX_REMINDER_TITLE_LENGTH)
  const nextItems = currentState.items.map((item) => ({ ...item }))
  const restoredItems: BookmarkReminderItem[] = []
  const indexById = new Map(nextItems.map((item, idx) => [item.id, idx]))
  const seenRestoredIds = new Set<string>()
  const existingKeys = new Set(nextItems.map(buildReminderDedupKey))
  let changed = false

  for (const rawReminder of snapshotReminders) {
    const reboundUrl = safeUrl || normalizeSafeReminderUrl(rawReminder.url)
    if (!reboundUrl) continue
    const reboundItem: BookmarkReminderItem = {
      ...rawReminder, bookmarkId: newBookmarkId, title: cleanTitle || rawReminder.title,
      url: reboundUrl, updatedAt: Math.max(now, rawReminder.updatedAt)
    }
    const existingIndex = indexById.get(reboundItem.id)
    if (existingIndex !== undefined) {
      if (nextItems[existingIndex].bookmarkId !== newBookmarkId) {
        nextItems[existingIndex] = { ...nextItems[existingIndex], bookmarkId: newBookmarkId, updatedAt: now }
        changed = true
      }
      continue
    }
    const dedupKey = buildReminderDedupKey(reboundItem)
    if (seenRestoredIds.has(reboundItem.id) || existingKeys.has(dedupKey)) continue
    seenRestoredIds.add(reboundItem.id)
    existingKeys.add(dedupKey)
    restoredItems.push(reboundItem)
    changed = true
  }
  if (!changed) return { nextState: currentState, changed: false }
  return {
    nextState: normalizeBookmarkRemindersState({
      version: 1, updatedAt: Math.max(now, currentState.updatedAt + 1), items: [...restoredItems, ...nextItems]
    }),
    changed: true
  }
}

function resolveRestoredPinInsertIndex(withoutNew: readonly string[], slot: RecycleWorkspacePinSlot): number {
  const mapAnchor = (id: string) => recentRestoredBookmarkIdMap.get(id) ?? id
  const afterSet = new Set((slot.afterIds || []).map(mapAnchor))
  const beforeSet = new Set((slot.beforeIds || []).map(mapAnchor))
  const firstAfterIdx = afterSet.size ? withoutNew.findIndex((id) => afterSet.has(id)) : -1
  let lastBeforeIdx = -1
  if (beforeSet.size) {
    for (let idx = withoutNew.length - 1; idx >= 0; idx -= 1) {
      if (beforeSet.has(withoutNew[idx])) { lastBeforeIdx = idx; break }
    }
  }
  if (firstAfterIdx >= 0) {
    return lastBeforeIdx >= 0 && lastBeforeIdx < firstAfterIdx
      ? Math.min(Math.max(slot.index, lastBeforeIdx + 1), firstAfterIdx)
      : firstAfterIdx
  }
  if (lastBeforeIdx >= 0) return lastBeforeIdx + 1
  return Math.max(0, Math.min(slot.index, withoutNew.length))
}

function mergeRestoredWorkspacePins(
  rawSettings: unknown,
  slots: readonly RecycleWorkspacePinSlot[],
  newBookmarkId: string,
  now: number
): { nextSettings: NewTabWorkspaceSettings; changed: boolean } {
  const rawWorkspaces = readRawWorkspaces(rawSettings)
  const hasExistingRaw = isPlainRecord(rawSettings) && rawWorkspaces.length > 0
  const baseSettings: NewTabWorkspaceSettings = hasExistingRaw
    ? { activeWorkspaceId: String(rawSettings.activeWorkspaceId || rawWorkspaces[0].id), workspaces: rawWorkspaces }
    : normalizeNewTabWorkspaceSettings(null, { now })
  const workspaceIds = new Set(baseSettings.workspaces.map((ws) => ws.id))
  const isCollapsedDefault =
    baseSettings.workspaces.length === 1 && baseSettings.workspaces[0].id === DEFAULT_NEW_TAB_WORKSPACE_ID

  let changed = false
  const nextWorkspaces = baseSettings.workspaces.map((workspace) => {
    const matchedSlot =
      slots.find((slot) => slot.workspaceId === workspace.id) ??
      (isCollapsedDefault && workspace.id === DEFAULT_NEW_TAB_WORKSPACE_ID
        ? slots.find((slot) => !workspaceIds.has(slot.workspaceId))
        : undefined)
    if (!matchedSlot) return workspace
    const withoutNew = workspace.pinnedIds.filter((id) => id !== newBookmarkId)
    const nextPinnedIds = [...withoutNew]
    nextPinnedIds.splice(resolveRestoredPinInsertIndex(withoutNew, matchedSlot), 0, newBookmarkId)
    const bounded = nextPinnedIds.slice(0, MAX_WORKSPACE_PINNED_BOOKMARKS)
    if (bounded.length === workspace.pinnedIds.length && bounded.every((id, idx) => id === workspace.pinnedIds[idx])) {
      return workspace
    }
    changed = true
    return { ...workspace, pinnedIds: bounded, updatedAt: now }
  })
  return { nextSettings: changed ? { ...baseSettings, workspaces: nextWorkspaces } : baseSettings, changed }
}

export interface RestoreRecycleAuxiliaryOptions {
  snapshot: unknown; oldBookmarkId?: string; newBookmarkId: string; newTitle: string; newUrl: string
  transaction: LocalStorageTransaction; now?: number; onRollbackStateReady?: (rollback: RecycleAuxiliaryRollbackSnapshot) => void
}
export async function restoreRecycleAuxiliarySnapshot({
  snapshot, oldBookmarkId = '', newBookmarkId, newTitle, newUrl, transaction, now = Date.now(), onRollbackStateReady
}: RestoreRecycleAuxiliaryOptions): Promise<RecycleAuxiliaryRollbackSnapshot | null> {
  const normalized = normalizeRecycleAuxiliarySnapshot(snapshot)
  const targetBookmarkId = String(newBookmarkId || '').trim()
  const sourceBookmarkId = String(oldBookmarkId || '').trim()
  if (!normalized || !targetBookmarkId) return null

  const keysToRead: string[] = []
  if (normalized.reminders?.length) keysToRead.push(BOOKMARK_REMINDERS_STORAGE_KEY)
  if (normalized.workspacePinSlots?.length) keysToRead.push(STORAGE_KEYS.newTabWorkspaceSettings)
  if (normalized.readLaterItemIds?.length) keysToRead.push(READ_LATER_STORAGE_KEY)

  const rollback: RecycleAuxiliaryRollbackSnapshot = {}
  const publishRollback = () => onRollbackStateReady?.({ ...rollback })

  try {
    const stored = await getLocalStorage<Record<string, unknown>>(keysToRead)
    if (normalized.reminders?.length) {
      const currentReminders = normalizeBookmarkRemindersState(stored[BOOKMARK_REMINDERS_STORAGE_KEY])
      const { nextState, changed } = mergeRestoredReminders(
        currentReminders, normalized.reminders, targetBookmarkId, newTitle, newUrl, now
      )
      if (changed) {
        const prevEntry = captureKeyRollback(stored, BOOKMARK_REMINDERS_STORAGE_KEY)
        await setLocalStorage({ [BOOKMARK_REMINDERS_STORAGE_KEY]: nextState }, { transaction })
        rollback.reminders = prevEntry
        publishRollback()
        await syncReminderAlarm(nextState, now)
      }
    }
    if (normalized.workspacePinSlots?.length) {
      const { nextSettings, changed } = mergeRestoredWorkspacePins(
        stored[STORAGE_KEYS.newTabWorkspaceSettings], normalized.workspacePinSlots, targetBookmarkId, now
      )
      if (changed) {
        const prevEntry = captureKeyRollback(stored, STORAGE_KEYS.newTabWorkspaceSettings)
        await setLocalStorage({ [STORAGE_KEYS.newTabWorkspaceSettings]: nextSettings }, { transaction })
        rollback.workspaceSettings = prevEntry
        if (sourceBookmarkId && sourceBookmarkId !== targetBookmarkId) {
          recordRestoredBookmarkId(sourceBookmarkId, targetBookmarkId)
          rollback.restoredIdMapping = { oldBookmarkId: sourceBookmarkId, newBookmarkId: targetBookmarkId }
        }
        publishRollback()
      }
    }
    if (normalized.readLaterItemIds?.length) {
      const currentReadLater = normalizeReadLaterState(stored[READ_LATER_STORAGE_KEY])
      let nextReadLater = currentReadLater
      for (const itemId of normalized.readLaterItemIds) {
        nextReadLater = setReadLaterItemBookmarkId(nextReadLater, itemId, targetBookmarkId, now)
      }
      if (nextReadLater !== currentReadLater) {
        const updatedAt = currentReadLater.updatedAt > 0 && nextReadLater.updatedAt <= currentReadLater.updatedAt
          ? currentReadLater.updatedAt + 1 : nextReadLater.updatedAt
        const persisted = updatedAt === nextReadLater.updatedAt ? nextReadLater : { ...nextReadLater, updatedAt }
        const prevEntry = captureKeyRollback(stored, READ_LATER_STORAGE_KEY)
        await setLocalStorage({ [READ_LATER_STORAGE_KEY]: persisted }, { transaction })
        rollback.readLater = prevEntry
        publishRollback()
      }
    }
  } catch (error) {
    console.warn('[Curator] 恢复回收站辅助数据失败', error)
    throw error
  }
  return Object.keys(rollback).length ? rollback : null
}

export async function rollbackRecycleAuxiliarySnapshot(
  rollback: RecycleAuxiliaryRollbackSnapshot | null,
  now = Date.now()
): Promise<void> {
  if (!rollback || !Object.keys(rollback).length) return
  if (rollback.restoredIdMapping) {
    const { oldBookmarkId, newBookmarkId } = rollback.restoredIdMapping
    if (recentRestoredBookmarkIdMap.get(oldBookmarkId) === newBookmarkId) {
      recentRestoredBookmarkIdMap.delete(oldBookmarkId)
    }
  }
  await withLocalStorageTransaction(async (transaction) => {
    const errors: string[] = []
    for (const [key, snapshot] of [
      [BOOKMARK_REMINDERS_STORAGE_KEY, rollback.reminders],
      [STORAGE_KEYS.newTabWorkspaceSettings, rollback.workspaceSettings],
      [READ_LATER_STORAGE_KEY, rollback.readLater]
    ] as const) {
      if (!snapshot) continue
      try {
        if (snapshot.existed) await setLocalStorage({ [key]: snapshot.rawValue }, { transaction })
        else if (typeof chrome !== 'undefined' && typeof chrome.storage?.local?.remove === 'function') {
          await removeLocalStorage(key, { transaction })
        } else await setLocalStorage({ [key]: undefined }, { transaction })
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error))
      }
    }
    if (rollback.reminders) {
      try {
        const prevState = normalizeBookmarkRemindersState(rollback.reminders.existed ? rollback.reminders.rawValue : undefined)
        await syncReminderAlarm(prevState, now)
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error))
      }
    }
    if (errors.length) throw new Error(errors.join('；'))
  })
}
