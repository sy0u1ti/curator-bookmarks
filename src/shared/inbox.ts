import { findWritableBookmarksBar, isManagedFolder } from './bookmark-tree.js'
import {
  DEFAULT_INBOX_FOLDER_TITLE,
  INBOX_AUTO_MOVE_MIN_CONFIDENCE,
  LEGACY_INBOX_FOLDER_TITLES,
  STORAGE_KEYS
} from './constants.js'
import { getLocalStorage, setLocalStorage, withLocalStorageTransaction, type LocalStorageTransaction } from './storage.js'

const INBOX_UNDO_MOVE_WINDOW_MS = 10 * 60 * 1000
export { DEFAULT_INBOX_FOLDER_TITLE } from './constants.js'

export interface InboxSettings {
  version: 1
  enabled: boolean
  autoAnalyzeEnabled: boolean
  folderTitle: string
  autoMoveToRecommendedFolder: boolean
  tagOnlyNoAutoMove: boolean
  minAutoMoveConfidence: number
  notifyOnClassified: boolean
}

export type InboxItemStatus =
  | 'captured'
  | 'analyzing'
  | 'tagged'
  | 'moved'
  | 'needs-review'
  | 'failed'
  | 'undone'
  | 'kept'

export type InboxAnalysisStage =
  | 'queued'
  | 'reading-page'
  | 'requesting-ai'
  | 'analyzing'

export interface InboxItemUpdateGuard {
  captureId?: string
  expectedAnalysisVersion?: number
  requireAnalyzing?: boolean
}

export interface InboxItem {
  captureId: string
  bookmarkId: string
  url: string
  title: string
  inboxFolderId: string
  originalParentId: string
  recommendedFolderId?: string
  recommendedFolderPath?: string
  recommendationReason?: string
  confidence?: number
  status: InboxItemStatus
  analysisStage?: InboxAnalysisStage
  analysisVersion?: number
  createdAt: number
  updatedAt: number
  lastError?: string
}

export interface InboxUndoMove {
  moveId?: string
  bookmarkId: string
  fromFolderId: string
  toFolderId: string
  movedAt: number
  expiresAt: number
}

export class InboxUndoUnavailableError extends Error {}

export interface InboxState {
  version: 1
  folderId: string
  items: InboxItem[]
  lastUndoMove?: InboxUndoMove
}


export function getDefaultInboxSettings(): InboxSettings {
  return {
    version: 1,
    enabled: true,
    autoAnalyzeEnabled: true,
    folderTitle: DEFAULT_INBOX_FOLDER_TITLE,
    autoMoveToRecommendedFolder: true,
    tagOnlyNoAutoMove: false,
    minAutoMoveConfidence: INBOX_AUTO_MOVE_MIN_CONFIDENCE,
    notifyOnClassified: true
  }
}

export function normalizeInboxSettings(rawSettings: unknown): InboxSettings {
  const defaults = getDefaultInboxSettings()
  const source = rawSettings && typeof rawSettings === 'object'
    ? rawSettings as Record<string, unknown>
    : {}
  const folderTitle = cleanInboxText(source.folderTitle) || defaults.folderTitle
  const tagOnlyNoAutoMove = Boolean(source.tagOnlyNoAutoMove)

  return {
    version: 1,
    enabled: typeof source.enabled === 'boolean' ? source.enabled : defaults.enabled,
    autoAnalyzeEnabled: source.autoAnalyzeEnabled !== false,
    folderTitle,
    autoMoveToRecommendedFolder: tagOnlyNoAutoMove
      ? false
      : typeof source.autoMoveToRecommendedFolder === 'boolean'
        ? source.autoMoveToRecommendedFolder
        : defaults.autoMoveToRecommendedFolder,
    tagOnlyNoAutoMove,
    minAutoMoveConfidence: clampInboxConfidence(source.minAutoMoveConfidence, defaults.minAutoMoveConfidence),
    notifyOnClassified: typeof source.notifyOnClassified === 'boolean'
      ? source.notifyOnClassified
      : defaults.notifyOnClassified
  }
}

export async function loadInboxSettings(): Promise<InboxSettings> {
  const stored = await getLocalStorage([STORAGE_KEYS.inboxSettings])
  return normalizeInboxSettings(stored[STORAGE_KEYS.inboxSettings])
}

export async function saveInboxSettings(settings: Partial<InboxSettings>): Promise<InboxSettings> {
  return withLocalStorageTransaction(async transaction => {
    const current = await loadInboxSettings()
    const nextSettings = normalizeInboxSettings({ ...current, ...settings })
    await setLocalStorage({ [STORAGE_KEYS.inboxSettings]: nextSettings }, { transaction })
    return nextSettings
  })
}

export function normalizeInboxState(rawState: unknown): InboxState {
  const source = rawState && typeof rawState === 'object'
    ? rawState as Record<string, unknown>
    : {}
  const items = Array.isArray(source.items) ? source.items : []
  const lastUndoMove = normalizeInboxUndoMove(source.lastUndoMove)

  return {
    version: 1,
    folderId: String(source.folderId || '').trim(),
    items: retainInboxItems(items),
    ...(lastUndoMove ? { lastUndoMove } : {})
  }
}

export function isInboxItemPending(item: InboxItem): boolean {
  return !['moved', 'kept', 'tagged'].includes(item.status)
}

function retainInboxItems(items: unknown[]): InboxItem[] {
  let completedCount = 0
  return items.map(normalizeInboxItem)
    .filter((item): item is InboxItem => item !== null)
    .sort((left, right) => right.createdAt - left.createdAt)
    .filter(item => isInboxItemPending(item) || ++completedCount <= 200)
}

export function settleRemovedInboxItems(bookmarkIds: string[]): Promise<InboxState> {
  const removed = new Set(bookmarkIds)
  return updateInboxState(state => {
    let changed = false
    const items = state.items.map(item => {
      if (!removed.has(item.bookmarkId) || !isInboxItemPending(item)) return item
      changed = true
      return { ...item, status: 'kept' as const, updatedAt: Date.now(), lastError: '原书签已删除，待整理事项已结清。' }
    })
    return changed ? { ...state, items } : null
  })
}

export async function loadInboxState(): Promise<InboxState> {
  const stored = await getLocalStorage([STORAGE_KEYS.inboxState])
  return normalizeInboxState(stored[STORAGE_KEYS.inboxState])
}

async function saveInboxState(state: InboxState, transaction?: LocalStorageTransaction): Promise<InboxState> {
  const normalized = normalizeInboxState(state)
  await setLocalStorage({
    [STORAGE_KEYS.inboxState]: normalized
  }, { transaction })
  return normalized
}

let ensureInboxFolderInFlight: Promise<string> | null = null

export async function ensureInboxFolder(settings = getDefaultInboxSettings()): Promise<string> {
  // Two concurrent callers used to both see "no folder yet" and create two
  // Inbox folders; sharing one in-flight promise keeps it to a single create.
  ensureInboxFolderInFlight ||= resolveInboxFolder(settings).finally(() => {
    ensureInboxFolderInFlight = null
  })
  return ensureInboxFolderInFlight
}

async function resolveInboxFolder(settings: InboxSettings): Promise<string> {
  const title = cleanInboxText(settings.folderTitle) || DEFAULT_INBOX_FOLDER_TITLE
  const storedState = await loadInboxState()

  if (storedState.folderId && await folderExists(storedState.folderId)) {
    return storedState.folderId
  }

  const tree = await getBookmarkTree()
  const rootNode = Array.isArray(tree) ? tree[0] : tree
  const rootFolder = findWritableBookmarksBar(rootNode?.children || [])
  if (!rootFolder) throw new Error('未找到可写入的书签根目录。')
  const existing = findInboxFolder(rootFolder, title)
  const folderId = existing
    ? String(existing.id)
    : String((await createBookmarkFolder({ parentId: String(rootFolder.id), title })).id)

  const updateFolderId = (state: InboxState) => ({
    ...state,
    folderId
  })
  await updateInboxState(updateFolderId)
  return folderId
}

export async function upsertInboxItem(item: InboxItem): Promise<InboxState> {
  const nextItem = normalizeInboxItem(item)
  if (!nextItem) {
    return updateInboxState(() => null)
  }
  const upsertItem = (state: InboxState) => {
    return {
      ...state,
      folderId: nextItem.inboxFolderId || state.folderId,
      items: [
        nextItem,
        ...state.items.filter((entry) => entry.captureId !== nextItem.captureId && entry.bookmarkId !== nextItem.bookmarkId)
      ]
    }
  }
  return updateInboxState(upsertItem)
}

export async function updateInboxItem(
  bookmarkId: string,
  patch: Partial<Omit<InboxItem, 'bookmarkId' | 'captureId' | 'createdAt'>>,
  guardOrCaptureId?: string | InboxItemUpdateGuard
): Promise<InboxItem | null> {
  const guard: InboxItemUpdateGuard | undefined = typeof guardOrCaptureId === 'string'
    ? { captureId: guardOrCaptureId }
    : guardOrCaptureId
  let updatedItem: InboxItem | null = null
  await updateInboxState(state => {
    const index = state.items.findIndex(item => item.bookmarkId === bookmarkId)
    const current = state.items[index]
    if (!current) return null
    if (guard?.captureId !== undefined && (guard.captureId !== current.captureId || !isInboxItemPending(current))) return null
    if (guard?.expectedAnalysisVersion !== undefined && (current.analysisVersion ?? 0) !== guard.expectedAnalysisVersion) return null
    if (guard?.requireAnalyzing && current.status !== 'analyzing') return null
    if (['kept', 'moved'].includes(current.status) && patch.status && !['kept', 'moved', 'undone'].includes(patch.status)) return null
    if (!isInboxItemPending(current) && patch.analysisStage) return null
    const nextStatus = patch.status ?? current.status
    const nextStage = nextStatus === 'analyzing'
      ? (Object.prototype.hasOwnProperty.call(patch, 'analysisStage') ? patch.analysisStage : current.analysisStage)
      : undefined
    updatedItem = normalizeInboxItem({
      ...current,
      ...patch,
      analysisStage: nextStage,
      bookmarkId,
      captureId: current.captureId,
      createdAt: current.createdAt,
      updatedAt: Date.now()
    })
    if (!updatedItem) return null
    const items = state.items.slice()
    items[index] = updatedItem
    return { ...state, items }
  })
  return updatedItem
}

export async function findInboxItemByBookmarkId(bookmarkId: string): Promise<InboxItem | null> {
  const state = await loadInboxState()
  return state.items.find((item) => item.bookmarkId === bookmarkId) || null
}

export async function recordInboxUndoMove(move: Omit<InboxUndoMove, 'expiresAt' | 'moveId'>): Promise<string> {
  const moveId = crypto.randomUUID()
  const movedAt = Number(move.movedAt) || Date.now()
  const recordUndoMove = (state: InboxState) => {
    return {
      ...state,
      lastUndoMove: {
        moveId,
        bookmarkId: String(move.bookmarkId || '').trim(),
        fromFolderId: String(move.fromFolderId || '').trim(),
        toFolderId: String(move.toFolderId || '').trim(),
        movedAt,
        expiresAt: movedAt + INBOX_UNDO_MOVE_WINDOW_MS
      }
    }
  }
  const saved = await updateInboxState(recordUndoMove)
  if (saved.lastUndoMove?.moveId !== moveId) throw new Error('移动回执未保存。')
  return moveId
}

export async function clearInboxUndoMove(expected: InboxUndoMove): Promise<boolean> {
  let consumed = false
  const clearUndoMove = (state: InboxState) => {
    const current = state.lastUndoMove
    if (!current || current.bookmarkId !== expected.bookmarkId || current.moveId !== expected.moveId ||
        current.movedAt !== expected.movedAt || current.expiresAt !== expected.expiresAt ||
        current.fromFolderId !== expected.fromFolderId || current.toFolderId !== expected.toFolderId) {
      return null
    }
    const { lastUndoMove: _lastUndoMove, ...nextState } = state
    consumed = true
    return nextState
  }
  await updateInboxState(clearUndoMove)
  return consumed
}

export async function restoreInboxUndoMove(move: InboxUndoMove): Promise<boolean> {
  let restored = false
  const saved = await updateInboxState(state => {
    if (state.lastUndoMove || move.expiresAt <= Date.now()) return null
    restored = true
    return { ...state, lastUndoMove: move }
  })
  return restored && Boolean(saved.lastUndoMove)
}

function updateInboxState(
  updater: (state: InboxState) => InboxState | null
): Promise<InboxState> {
  return withLocalStorageTransaction(async transaction => {
    const currentState = await loadInboxState()
    const nextState = updater(currentState)
    return nextState ? saveInboxState(nextState, transaction) : currentState
  })
}

function normalizeInboxItem(rawItem: unknown): InboxItem | null {
  if (!rawItem || typeof rawItem !== 'object') {
    return null
  }

  const source = rawItem as Record<string, unknown>
  const bookmarkId = String(source.bookmarkId || '').trim()
  const url = String(source.url || '').trim()
  const createdAt = Number(source.createdAt) || 0
  if (!bookmarkId || !url || !createdAt) {
    return null
  }

  const analysisStage = normalizeInboxAnalysisStage(source.analysisStage)
  const analysisVersion = normalizeInboxAnalysisVersion(source.analysisVersion)

  return {
    captureId: String(source.captureId || `inbox-${createdAt}-${bookmarkId}`).trim(),
    bookmarkId,
    url,
    title: cleanInboxText(source.title) || '未命名网页',
    inboxFolderId: String(source.inboxFolderId || '').trim(),
    originalParentId: String(source.originalParentId || source.inboxFolderId || '').trim(),
    recommendedFolderId: String(source.recommendedFolderId || '').trim() || undefined,
    recommendedFolderPath: cleanInboxText(source.recommendedFolderPath) || undefined,
    recommendationReason: cleanInboxText(source.recommendationReason) || undefined,
    confidence: clampInboxConfidence(source.confidence, 0),
    status: normalizeInboxItemStatus(source.status),
    ...(analysisStage ? { analysisStage } : {}),
    ...(analysisVersion !== undefined ? { analysisVersion } : {}),
    createdAt,
    updatedAt: Number(source.updatedAt) || createdAt,
    lastError: normalizeInboxNote(source.lastError)
  }
}

function normalizeInboxAnalysisStage(stage: unknown): InboxAnalysisStage | undefined {
  const value = String(stage || '').trim()
  if (value === 'queued' || value === 'reading-page' || value === 'requesting-ai' || value === 'analyzing') {
    return value
  }
  return undefined
}

function normalizeInboxAnalysisVersion(version: unknown): number | undefined {
  const numeric = Number(version)
  if (!Number.isInteger(numeric) || numeric <= 0) return undefined
  return numeric
}

// Earlier versions stored state narration that the review list now expresses through its layout.
const OBSOLETE_INBOX_NOTES = new Set(['已生成建议，等待你决定是否移动。', '已保存到待整理，等待手动整理。'])

function normalizeInboxNote(value: unknown): string | undefined {
  const note = cleanInboxText(value)
  return note && !OBSOLETE_INBOX_NOTES.has(note) ? note : undefined
}

function normalizeInboxUndoMove(rawMove: unknown): InboxUndoMove | undefined {
  if (!rawMove || typeof rawMove !== 'object') {
    return undefined
  }

  const source = rawMove as Record<string, unknown>
  const bookmarkId = String(source.bookmarkId || '').trim()
  const fromFolderId = String(source.fromFolderId || '').trim()
  const toFolderId = String(source.toFolderId || '').trim()
  const movedAt = Number(source.movedAt) || 0
  const expiresAt = Number(source.expiresAt) || 0
  if (!bookmarkId || !fromFolderId || !toFolderId || !movedAt || expiresAt <= Date.now()) {
    return undefined
  }

  return {
    ...(typeof source.moveId === 'string' && source.moveId.trim() ? { moveId: source.moveId } : {}),
    bookmarkId,
    fromFolderId,
    toFolderId,
    movedAt,
    expiresAt
  }
}

function normalizeInboxItemStatus(status: unknown): InboxItemStatus {
  const value = String(status || '').trim()
  if (['captured', 'analyzing', 'tagged', 'moved', 'needs-review', 'failed', 'undone', 'kept'].includes(value)) {
    return value as InboxItemStatus
  }
  return 'captured'
}

function clampInboxConfidence(value: unknown, fallback: number): number {
  const numericValue = Number(value)
  if (!Number.isFinite(numericValue)) {
    return fallback
  }
  return Math.max(0, Math.min(1, numericValue))
}

function cleanInboxText(value: unknown): string {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
}

function getBookmarkTree(): Promise<chrome.bookmarks.BookmarkTreeNode[]> {
  return new Promise((resolve, reject) => {
    chrome.bookmarks.getTree((tree) => {
      const error = chrome.runtime.lastError
      if (error) {
        reject(new Error(error.message))
        return
      }
      resolve(tree)
    })
  })
}

function findInboxFolder(root: chrome.bookmarks.BookmarkTreeNode, title: string): chrome.bookmarks.BookmarkTreeNode | null {
  const primary = normalizeInboxTitle(title)
  const legacy = title === DEFAULT_INBOX_FOLDER_TITLE ? LEGACY_INBOX_FOLDER_TITLES.map(normalizeInboxTitle) : []
  const matches = new Map<string, chrome.bookmarks.BookmarkTreeNode>()
  const folders = [root]
  for (const folder of folders) {
    const name = normalizeInboxTitle(folder.title)
    if (name === primary) return folder
    if (legacy.includes(name) && !matches.has(name)) matches.set(name, folder)
    for (const child of folder.children || []) {
      if (!child.url && !isManagedFolder(child)) folders.push(child)
    }
  }
  for (const name of legacy) {
    const match = matches.get(name)
    if (match) return match
  }
  return null
}

async function folderExists(folderId: string): Promise<boolean> {
  return new Promise((resolve) => {
    chrome.bookmarks.get(folderId, (nodes) => {
      const error = chrome.runtime.lastError
      if (error) {
        resolve(false)
        return
      }
      resolve(Boolean(nodes?.[0] && !nodes[0].url && !isManagedFolder(nodes[0])))
    })
  })
}

function createBookmarkFolder(payload: chrome.bookmarks.CreateDetails): Promise<chrome.bookmarks.BookmarkTreeNode> {
  return new Promise((resolve, reject) => {
    chrome.bookmarks.create(payload, (node) => {
      const error = chrome.runtime.lastError
      if (error) {
        reject(new Error(error.message))
        return
      }
      resolve(node)
    })
  })
}

function normalizeInboxTitle(value: unknown): string {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}
