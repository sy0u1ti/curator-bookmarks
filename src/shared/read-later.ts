import { getLocalStorage, setLocalStorage, withLocalStorageTransaction } from './storage.js'

export const READ_LATER_STORAGE_KEY = 'curatorBookmarkReadLaterQueue'
export const MAX_READ_LATER_ITEMS = 200
const MAX_READ_LATER_SCAN_ITEMS = 600
export const MAX_READ_LATER_TITLE_LENGTH = 160
export const MAX_READ_LATER_URL_LENGTH = 2048

export interface ReadLaterItem {
  id: string
  url: string
  title: string
  host: string
  addedAt: number
  readAt: number | null
  bookmarkId?: string
}

export interface ReadLaterState {
  version: 1
  items: ReadLaterItem[]
  updatedAt: number
}

export interface ReadLaterLoadResult {
  state: ReadLaterState
  ok: boolean
  error: string
}

export interface NormalizedReadLaterUrl {
  url: string
  canonicalKey: string
  host: string
}

export interface AddReadLaterItemInput {
  id?: string
  url: string
  title?: string
  bookmarkId?: string
}

export interface AddReadLaterItemResult {
  state: ReadLaterState
  item: ReadLaterItem | null
  duplicate: boolean
  error?: string
}

export interface ClearCompletedReadLaterResult {
  state: ReadLaterState
  removedCount: number
}

export interface ReadLaterMutationOutcome<T = undefined> {
  nextState: ReadLaterState
  value?: T
  shouldPersist?: boolean
}

export interface ReadLaterTransactionResult<T = undefined> {
  ok: boolean
  state: ReadLaterState
  changed: boolean
  value?: T
  error: string
}

export interface EnqueueReadLaterItemResult {
  ok: boolean
  state: ReadLaterState
  item: ReadLaterItem | null
  duplicate: boolean
  error: string
}

export interface ReadLaterCounts {
  unreadCount: number
  completedCount: number
  totalCount: number
}

export const DEFAULT_READ_LATER_STATE: ReadLaterState = {
  version: 1,
  items: [],
  updatedAt: 0
}

const INVALID_URL_ERROR = '请输入有效的 http:// 或 https:// 网址'

const TRACKING_PARAM_EXACT_NAMES: ReadonlySet<string> = new Set([
  'fbclid',
  'gclid',
  'dclid',
  'gbraid',
  'wbraid',
  'msclkid',
  'twclid',
  'ttclid',
  'yclid',
  'igshid',
  'mc_cid',
  'mc_eid',
  'mkt_tok',
  '_hsenc',
  '_hsmi',
  'hsctatracking',
  'oly_anon_id',
  'oly_enc_id',
  'vero_id',
  'wickedid',
  'ref_src',
  'ref_url',
  'spm_id_from',
  'vd_source'
])

const TRACKING_PARAM_PREFIXES = ['utm_', 'hsa_', 'pk_', 'mtm_'] as const

let readLaterIdCounter = 0

function createEmptyReadLaterState(): ReadLaterState {
  return {
    version: 1,
    items: [],
    updatedAt: 0
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeTimestamp(rawValue: unknown): number {
  if (typeof rawValue !== 'number' || !Number.isFinite(rawValue) || rawValue < 0) {
    return 0
  }
  return Math.floor(rawValue)
}

function resolveNowMs(nowMs?: number): number {
  if (typeof nowMs === 'number' && Number.isFinite(nowMs) && nowMs >= 0) {
    return Math.floor(nowMs)
  }
  return Date.now()
}

function isTrackingParamName(rawName: string): boolean {
  const lowered = rawName.toLowerCase()
  if (TRACKING_PARAM_EXACT_NAMES.has(lowered)) {
    return true
  }
  return TRACKING_PARAM_PREFIXES.some((prefix) => lowered.startsWith(prefix))
}

function normalizeExplicitTitle(rawTitle: unknown): string {
  if (typeof rawTitle !== 'string') {
    return ''
  }
  return rawTitle
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_READ_LATER_TITLE_LENGTH)
}

function normalizeReadLaterTitle(rawTitle: unknown, fallbackHost: string): string {
  const cleaned = normalizeExplicitTitle(rawTitle)
  if (cleaned) {
    return cleaned
  }
  return fallbackHost.slice(0, MAX_READ_LATER_TITLE_LENGTH)
}

function normalizeBookmarkId(rawBookmarkId: unknown): string | undefined {
  if (typeof rawBookmarkId !== 'string') {
    return undefined
  }
  const trimmed = rawBookmarkId
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]+/g, '')
    .trim()
    .slice(0, 128)
  return trimmed ? trimmed : undefined
}

function createReadLaterId(nowMs: number, existingIds: ReadonlySet<string>): string {
  let candidate = ''
  do {
    readLaterIdCounter += 1
    const randomPart = Math.random().toString(36).slice(2, 6)
    const suffix = `${readLaterIdCounter.toString(36)}${randomPart}`
    candidate = `rl-${nowMs}-${suffix}`
  } while (existingIds.has(candidate))
  return candidate
}

function capReadLaterItems(items: ReadLaterItem[]): ReadLaterItem[] {
  if (items.length <= MAX_READ_LATER_ITEMS) {
    return items
  }

  let overflow = items.length - MAX_READ_LATER_ITEMS
  const evictedIndices = new Set<number>()

  const completedEntries = items
    .map((item, index) => ({ item, index }))
    .filter((entry) => entry.item.readAt !== null)
    .sort((left, right) => {
      const readDiff = (left.item.readAt ?? 0) - (right.item.readAt ?? 0)
      if (readDiff !== 0) {
        return readDiff
      }
      const addedDiff = left.item.addedAt - right.item.addedAt
      if (addedDiff !== 0) {
        return addedDiff
      }
      return right.index - left.index
    })

  for (const entry of completedEntries) {
    if (overflow <= 0) {
      break
    }
    evictedIndices.add(entry.index)
    overflow -= 1
  }

  if (overflow > 0) {
    const unreadEntries = items
      .map((item, index) => ({ item, index }))
      .filter((entry) => entry.item.readAt === null)
      .sort((left, right) => {
        const addedDiff = left.item.addedAt - right.item.addedAt
        if (addedDiff !== 0) {
          return addedDiff
        }
        return right.index - left.index
      })

    for (const entry of unreadEntries) {
      if (overflow <= 0) {
        break
      }
      evictedIndices.add(entry.index)
      overflow -= 1
    }
  }

  return items.filter((_, index) => !evictedIndices.has(index))
}

function hasChromeLocalStorageGet(): boolean {
  return (
    typeof globalThis.chrome !== 'undefined' &&
    typeof globalThis.chrome?.storage?.local?.get === 'function'
  )
}

function hasChromeLocalStorageSet(): boolean {
  return (
    typeof globalThis.chrome !== 'undefined' &&
    typeof globalThis.chrome?.storage?.local?.set === 'function'
  )
}

function getBrowserLocalStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage !== 'undefined' && globalThis.localStorage !== null) {
      return globalThis.localStorage
    }
  } catch {
    return null
  }
  return null
}

function readFallbackStorageValue(): unknown {
  const storage = getBrowserLocalStorage()
  if (!storage) {
    return undefined
  }
  const raw = storage.getItem(READ_LATER_STORAGE_KEY)
  return raw ? JSON.parse(raw) : undefined
}

function writeFallbackStorageValue(state: ReadLaterState): void {
  const storage = getBrowserLocalStorage()
  if (!storage) {
    return
  }
  storage.setItem(READ_LATER_STORAGE_KEY, JSON.stringify(state))
}

export function normalizeReadLaterUrl(rawUrl: unknown): NormalizedReadLaterUrl | null {
  if (typeof rawUrl !== 'string') {
    return null
  }
  const trimmed = rawUrl.trim()
  if (
    !trimmed ||
    trimmed.length > MAX_READ_LATER_URL_LENGTH ||
    /[\u0000-\u001F\u007F\s]/.test(trimmed) ||
    !/^https?:\/\/[^/]/i.test(trimmed)
  ) {
    return null
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }

  const protocol = parsed.protocol.toLowerCase()
  if (protocol !== 'http:' && protocol !== 'https:') {
    return null
  }
  if (parsed.username || parsed.password) {
    return null
  }

  const rawHostname = parsed.hostname.toLowerCase()
  if (!rawHostname) {
    return null
  }

  const normalizedHref = parsed.href
  if (normalizedHref.length > MAX_READ_LATER_URL_LENGTH) {
    return null
  }

  const host =
    rawHostname.startsWith('www.') && rawHostname.length > 4
      ? rawHostname.slice(4)
      : rawHostname

  const portSuffix = parsed.port ? `:${parsed.port}` : ''
  let normalizedPathname = parsed.pathname || '/'
  if (normalizedPathname.length > 1) {
    normalizedPathname = normalizedPathname.replace(/\/+$/, '') || '/'
  }

  const keptPairs: Array<[string, string]> = []
  parsed.searchParams.forEach((paramValue, paramKey) => {
    if (!isTrackingParamName(paramKey)) {
      keptPairs.push([paramKey, paramValue])
    }
  })
  keptPairs.sort((left, right) => {
    const keyDiff = left[0].localeCompare(right[0])
    if (keyDiff !== 0) {
      return keyDiff
    }
    return left[1].localeCompare(right[1])
  })

  const filteredParams = new URLSearchParams()
  for (const [paramKey, paramValue] of keptPairs) {
    filteredParams.append(paramKey, paramValue)
  }
  const serializedQuery = filteredParams.toString()
  const searchSuffix = serializedQuery ? `?${serializedQuery}` : ''
  let spaHashSuffix = ''
  if (parsed.hash.startsWith('#/') || parsed.hash.startsWith('#!')) {
    spaHashSuffix = parsed.hash.length > 2 ? parsed.hash.replace(/\/+$/, '') : parsed.hash
  }

  return {
    url: normalizedHref,
    canonicalKey: `${protocol}//${host}${portSuffix}${normalizedPathname}${searchSuffix}${spaHashSuffix}`,
    host
  }
}

export function normalizeReadLaterState(raw: unknown): ReadLaterState {
  if (!isPlainRecord(raw)) {
    return createEmptyReadLaterState()
  }

  const rawItems = Array.isArray(raw.items) ? raw.items.slice(0, MAX_READ_LATER_SCAN_ITEMS) : []
  const dedupedByKey = new Map<string, { item: ReadLaterItem; order: number }>()

  rawItems.forEach((entry, index) => {
    if (!isPlainRecord(entry)) {
      return
    }
    const normalizedUrl = normalizeReadLaterUrl(entry.url)
    if (!normalizedUrl) {
      return
    }

    const addedAt = normalizeTimestamp(entry.addedAt)
    const readAt =
      typeof entry.readAt === 'number' && Number.isFinite(entry.readAt) && entry.readAt >= 0
        ? Math.floor(entry.readAt)
        : null
    const rawId =
      typeof entry.id === 'string'
        ? entry.id
            .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]+/g, '')
            .trim()
            .slice(0, 96)
        : ''
    const title = normalizeReadLaterTitle(entry.title, normalizedUrl.host)
    const bookmarkId = normalizeBookmarkId(entry.bookmarkId)

    const candidateItem: ReadLaterItem = {
      id: rawId,
      url: normalizedUrl.url,
      title,
      host: normalizedUrl.host,
      addedAt,
      readAt,
      ...(bookmarkId ? { bookmarkId } : {})
    }

    const existing = dedupedByKey.get(normalizedUrl.canonicalKey)
    if (!existing) {
      dedupedByKey.set(normalizedUrl.canonicalKey, {
        item: candidateItem,
        order: index
      })
      return
    }

    if (candidateItem.addedAt > existing.item.addedAt) {
      dedupedByKey.set(normalizedUrl.canonicalKey, {
        item: {
          ...candidateItem,
          bookmarkId: candidateItem.bookmarkId ?? existing.item.bookmarkId
        },
        order: existing.order
      })
    } else if (!existing.item.bookmarkId && candidateItem.bookmarkId) {
      dedupedByKey.set(normalizedUrl.canonicalKey, {
        item: {
          ...existing.item,
          bookmarkId: candidateItem.bookmarkId
        },
        order: existing.order
      })
    }
  })

  const orderedItems = Array.from(dedupedByKey.values())
    .sort((left, right) => left.order - right.order)
    .map((entry) => entry.item)

  const seenIds = new Set<string>()
  const uniqueIdItems: ReadLaterItem[] = orderedItems.map((item, index) => {
    let resolvedId = item.id
    if (!resolvedId || seenIds.has(resolvedId)) {
      let fallbackNumber = index + 1
      resolvedId = `rl-item-${fallbackNumber}`
      while (seenIds.has(resolvedId)) {
        fallbackNumber += 1
        resolvedId = `rl-item-${fallbackNumber}`
      }
    }
    seenIds.add(resolvedId)
    return {
      ...item,
      id: resolvedId
    }
  })

  const cappedItems = capReadLaterItems(uniqueIdItems)
  const updatedAt = normalizeTimestamp(raw.updatedAt)

  return {
    version: 1,
    items: cappedItems,
    updatedAt
  }
}

export function addReadLaterItem(
  state: ReadLaterState,
  input: AddReadLaterItemInput,
  nowMs?: number
): AddReadLaterItemResult {
  const normalizedUrl = normalizeReadLaterUrl(input?.url)
  if (!normalizedUrl) {
    return {
      state,
      item: null,
      duplicate: false,
      error: INVALID_URL_ERROR
    }
  }

  const timestamp = resolveNowMs(nowMs)
  const explicitTitle = normalizeExplicitTitle(input?.title)
  const explicitBookmarkId = normalizeBookmarkId(input?.bookmarkId)

  const existingIndex = state.items.findIndex((item) => {
    const existingUrl = normalizeReadLaterUrl(item.url)
    return existingUrl?.canonicalKey === normalizedUrl.canonicalKey
  })

  if (existingIndex >= 0) {
    const existingItem = state.items[existingIndex]
    const remainingItems = state.items.filter((_, index) => index !== existingIndex)
    const wasCompleted = existingItem.readAt !== null

    let nextTitle = existingItem.title || normalizedUrl.host
    if (explicitTitle) {
      if (wasCompleted) {
        nextTitle = explicitTitle
      } else {
        const existingIsBareHost =
          !existingItem.title.trim() ||
          existingItem.title.trim().toLowerCase() === existingItem.host.toLowerCase() ||
          existingItem.title.trim().toLowerCase() === normalizedUrl.host.toLowerCase()
        const explicitIsBareHost =
          explicitTitle.toLowerCase() === normalizedUrl.host.toLowerCase()
        if (existingIsBareHost || !explicitIsBareHost) {
          nextTitle = explicitTitle
        }
      }
    }

    const resolvedBookmarkId = explicitBookmarkId ?? existingItem.bookmarkId
    const updatedItem: ReadLaterItem = {
      id: existingItem.id,
      url: normalizedUrl.url,
      title: nextTitle,
      host: normalizedUrl.host,
      addedAt: wasCompleted ? timestamp : existingItem.addedAt,
      readAt: null,
      ...(resolvedBookmarkId ? { bookmarkId: resolvedBookmarkId } : {})
    }

    const nextItems = capReadLaterItems([updatedItem, ...remainingItems])
    return {
      state: {
        version: 1,
        items: nextItems,
        updatedAt: timestamp
      },
      item: updatedItem,
      duplicate: true
    }
  }

  const existingIds = new Set(state.items.map((item) => item.id))
  const explicitId = normalizeBookmarkId(input?.id)
  const resolvedId =
    explicitId && !existingIds.has(explicitId)
      ? explicitId
      : createReadLaterId(timestamp, existingIds)
  const newItem: ReadLaterItem = {
    id: resolvedId,
    url: normalizedUrl.url,
    title: explicitTitle || normalizedUrl.host,
    host: normalizedUrl.host,
    addedAt: timestamp,
    readAt: null,
    ...(explicitBookmarkId ? { bookmarkId: explicitBookmarkId } : {})
  }

  const nextItems = capReadLaterItems([newItem, ...state.items])
  return {
    state: {
      version: 1,
      items: nextItems,
      updatedAt: timestamp
    },
    item: newItem,
    duplicate: false
  }
}

export function toggleReadLaterItemDone(
  state: ReadLaterState,
  itemId: string,
  nowMs?: number
): ReadLaterState {
  const targetId = typeof itemId === 'string' ? itemId.trim() : ''
  if (!targetId) {
    return state
  }

  const targetIndex = state.items.findIndex((item) => item.id === targetId)
  if (targetIndex < 0) {
    return state
  }

  const timestamp = resolveNowMs(nowMs)
  const nextItems = state.items.map((item, index) => {
    if (index !== targetIndex) {
      return item
    }
    return {
      ...item,
      readAt: item.readAt === null ? timestamp : null
    }
  })

  return {
    version: 1,
    items: nextItems,
    updatedAt: timestamp
  }
}

export function markReadLaterItemUnread(
  state: ReadLaterState,
  itemId: string,
  nowMs?: number
): ReadLaterState {
  const targetId = typeof itemId === 'string' ? itemId.trim() : ''
  if (!targetId) {
    return state
  }

  const targetIndex = state.items.findIndex((item) => item.id === targetId)
  if (targetIndex < 0 || state.items[targetIndex].readAt === null) {
    return state
  }

  const timestamp = resolveNowMs(nowMs)
  const nextItems = state.items.map((item, index) => {
    if (index !== targetIndex) {
      return item
    }
    return {
      ...item,
      readAt: null
    }
  })

  return {
    version: 1,
    items: nextItems,
    updatedAt: timestamp
  }
}

export function clearReadLaterItemBookmarkId(
  state: ReadLaterState,
  itemId: string,
  nowMs?: number
): ReadLaterState {
  const targetId = typeof itemId === 'string' ? itemId.trim() : ''
  if (!targetId) {
    return state
  }

  const targetIndex = state.items.findIndex((item) => item.id === targetId)
  if (targetIndex < 0 || !state.items[targetIndex].bookmarkId) {
    return state
  }

  const timestamp = resolveNowMs(nowMs)
  const nextItems = state.items.map((item, index) => {
    if (index !== targetIndex) {
      return item
    }
    const { bookmarkId: _removedBookmarkId, ...rest } = item
    return rest
  })

  return {
    version: 1,
    items: nextItems,
    updatedAt: timestamp
  }
}

export function markReadLaterItemDone(
  state: ReadLaterState,
  itemId: string,
  nowMs?: number
): ReadLaterState {
  const targetId = typeof itemId === 'string' ? itemId.trim() : ''
  if (!targetId) {
    return state
  }

  const targetIndex = state.items.findIndex((item) => item.id === targetId)
  if (targetIndex < 0 || state.items[targetIndex].readAt !== null) {
    return state
  }

  const timestamp = resolveNowMs(nowMs)
  const nextItems = state.items.map((item, index) => {
    if (index !== targetIndex) {
      return item
    }
    return {
      ...item,
      readAt: timestamp
    }
  })

  return {
    version: 1,
    items: nextItems,
    updatedAt: timestamp
  }
}

export function setReadLaterItemBookmarkId(
  state: ReadLaterState,
  itemId: string,
  bookmarkId: string,
  nowMs?: number
): ReadLaterState {
  const targetId = typeof itemId === 'string' ? itemId.trim() : ''
  const resolvedBookmarkId = normalizeBookmarkId(bookmarkId)
  if (!targetId || !resolvedBookmarkId) {
    return state
  }

  const targetIndex = state.items.findIndex((item) => item.id === targetId)
  if (targetIndex < 0 || state.items[targetIndex].bookmarkId === resolvedBookmarkId) {
    return state
  }

  const timestamp = resolveNowMs(nowMs)
  const nextItems = state.items.map((item, index) => {
    if (index !== targetIndex) {
      return item
    }
    return {
      ...item,
      bookmarkId: resolvedBookmarkId
    }
  })

  return {
    version: 1,
    items: nextItems,
    updatedAt: timestamp
  }
}

export function removeReadLaterItem(
  state: ReadLaterState,
  itemId: string,
  nowMs?: number
): ReadLaterState {
  const targetId = typeof itemId === 'string' ? itemId.trim() : ''
  if (!targetId) {
    return state
  }

  const nextItems = state.items.filter((item) => item.id !== targetId)
  if (nextItems.length === state.items.length) {
    return state
  }

  const timestamp = resolveNowMs(nowMs)
  return {
    version: 1,
    items: nextItems,
    updatedAt: timestamp
  }
}

export function clearCompletedReadLaterItems(
  state: ReadLaterState,
  nowMs?: number
): ClearCompletedReadLaterResult {
  const remainingItems = state.items.filter((item) => item.readAt === null)
  const removedCount = state.items.length - remainingItems.length
  if (removedCount === 0) {
    return {
      state,
      removedCount: 0
    }
  }

  const timestamp = resolveNowMs(nowMs)
  return {
    state: {
      version: 1,
      items: remainingItems,
      updatedAt: timestamp
    },
    removedCount
  }
}

export function countReadLaterItems(state: ReadLaterState): ReadLaterCounts {
  let unreadCount = 0
  let completedCount = 0
  for (const item of state.items) {
    if (item.readAt === null) {
      unreadCount += 1
    } else {
      completedCount += 1
    }
  }
  return {
    unreadCount,
    completedCount,
    totalCount: state.items.length
  }
}

export async function loadReadLaterStateDetailed(): Promise<ReadLaterLoadResult> {
  try {
    if (!hasChromeLocalStorageGet()) {
      return {
        state: normalizeReadLaterState(readFallbackStorageValue()),
        ok: true,
        error: ''
      }
    }
    const stored = await getLocalStorage([READ_LATER_STORAGE_KEY])
    return {
      state: normalizeReadLaterState(stored[READ_LATER_STORAGE_KEY]),
      ok: true,
      error: ''
    }
  } catch (error) {
    const message =
      error instanceof Error && error.message.trim()
        ? error.message.trim()
        : '读取稍后阅读清单失败，请重试'
    return {
      state: createEmptyReadLaterState(),
      ok: false,
      error: message
    }
  }
}

export async function saveReadLaterState(state: ReadLaterState): Promise<ReadLaterState> {
  const normalized = normalizeReadLaterState(state)
  if (!hasChromeLocalStorageSet()) {
    writeFallbackStorageValue(normalized)
    return normalized
  }
  await setLocalStorage({ [READ_LATER_STORAGE_KEY]: normalized })
  return normalized
}

export async function mutateReadLaterState<T = undefined>(
  mutator: (currentState: ReadLaterState) => ReadLaterMutationOutcome<T>
): Promise<ReadLaterTransactionResult<T>> {
  return withLocalStorageTransaction(async (transaction) => {
    let currentState = createEmptyReadLaterState()
    try {
      if (!hasChromeLocalStorageGet()) {
        currentState = normalizeReadLaterState(readFallbackStorageValue())
      } else {
        const stored = await getLocalStorage([READ_LATER_STORAGE_KEY])
        currentState = normalizeReadLaterState(stored[READ_LATER_STORAGE_KEY])
      }
    } catch (error) {
      const message =
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : '读取稍后阅读清单失败，请重试'
      return {
        ok: false,
        state: currentState,
        changed: false,
        error: message
      }
    }

    const outcome = mutator(currentState)
    if (outcome.shouldPersist === false || outcome.nextState === currentState) {
      return {
        ok: true,
        state: currentState,
        changed: false,
        value: outcome.value,
        error: ''
      }
    }

    const normalizedNext = normalizeReadLaterState(outcome.nextState)
    const monotonicUpdatedAt =
      currentState.updatedAt > 0 && normalizedNext.updatedAt <= currentState.updatedAt
        ? currentState.updatedAt + 1
        : normalizedNext.updatedAt
    const persistedState: ReadLaterState =
      monotonicUpdatedAt === normalizedNext.updatedAt
        ? normalizedNext
        : {
            ...normalizedNext,
            updatedAt: monotonicUpdatedAt
          }

    try {
      if (!hasChromeLocalStorageSet()) {
        writeFallbackStorageValue(persistedState)
      } else {
        await setLocalStorage({ [READ_LATER_STORAGE_KEY]: persistedState }, { transaction })
      }
      return {
        ok: true,
        state: persistedState,
        changed: true,
        value: outcome.value,
        error: ''
      }
    } catch (error) {
      const message =
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : '保存稍后阅读清单失败，请重试'
      return {
        ok: false,
        state: currentState,
        changed: false,
        value: outcome.value,
        error: message
      }
    }
  })
}

export async function enqueueReadLaterItem(
  input: AddReadLaterItemInput,
  nowMs?: number
): Promise<EnqueueReadLaterItemResult> {
  const txResult = await mutateReadLaterState((currentState) => {
    const added = addReadLaterItem(currentState, input, nowMs)
    return {
      nextState: added.state,
      value: added,
      shouldPersist: Boolean(added.item)
    }
  })

  if (!txResult.ok) {
    return {
      ok: false,
      state: txResult.state,
      item: null,
      duplicate: false,
      error: txResult.error || '保存稍后阅读清单失败，请重试'
    }
  }

  const added = txResult.value
  if (!added?.item) {
    return {
      ok: false,
      state: txResult.state,
      item: null,
      duplicate: false,
      error: added?.error || '仅支持 http 或 https 链接'
    }
  }

  return {
    ok: true,
    state: txResult.state,
    item: added.item,
    duplicate: added.duplicate,
    error: ''
  }
}
