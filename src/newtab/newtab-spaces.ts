import {
  getLocalStorage,
  setLocalStorage,
  withLocalStorageTransaction
} from '../shared/storage.js'

export const NEWTAB_SPACES_STORAGE_KEY = 'curatorNewtabSpaces'
export const MAX_NEWTAB_SPACES = 6
export const MAX_NEWTAB_SPACE_ITEMS = 16
export const MAX_NEWTAB_SPACE_NAME_LENGTH = 24
export const MAX_NEWTAB_SPACE_ITEM_TITLE_LENGTH = 120

export interface NewtabSpaceItem {
  id: string
  title: string
  url: string
  addedAt: number
}

export interface NewtabSpace {
  id: string
  name: string
  items: NewtabSpaceItem[]
  createdAt: number
  updatedAt: number
}

export interface NewtabSpacesState {
  activeSpaceId: string
  spaces: NewtabSpace[]
}

export interface NewtabSpaceItemInput {
  id?: string
  title?: string
  url: string
  addedAt?: number
}

let spaceIdCounter = 0
let spaceItemIdCounter = 0

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasChromeLocalStorage(): boolean {
  return (
    typeof globalThis.chrome !== 'undefined' &&
    typeof globalThis.chrome?.storage?.local?.get === 'function' &&
    typeof globalThis.chrome?.storage?.local?.set === 'function'
  )
}

function resolveTimestamp(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : fallback
}

export function normalizeNewtabSpaceUrl(rawUrl: unknown): string {
  const trimmed = String(rawUrl ?? '').trim()
  if (!trimmed) {
    return ''
  }
  try {
    const parsed = new URL(trimmed)
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
      return ''
    }
    return parsed.href
  } catch {
    return ''
  }
}

export function extractNewtabSpaceHostname(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    return parsed.hostname.replace(/^www\./i, '') || parsed.hostname
  } catch {
    return ''
  }
}

function createSpaceId(timestamp: number): string {
  spaceIdCounter += 1
  const suffix =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : String(spaceIdCounter)
  return `space-${timestamp}-${spaceIdCounter}-${suffix}`
}

function createSpaceItemId(timestamp: number): string {
  spaceItemIdCounter += 1
  const suffix =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : String(spaceItemIdCounter)
  return `space-item-${timestamp}-${spaceItemIdCounter}-${suffix}`
}

export function createDefaultNewtabSpacesState(now = 0): NewtabSpacesState {
  const timestamp = resolveTimestamp(now, 0)
  return {
    activeSpaceId: 'work',
    spaces: [
      {
        id: 'work',
        name: '工作',
        items: [],
        createdAt: timestamp,
        updatedAt: timestamp
      },
      {
        id: 'daily',
        name: '日常',
        items: [],
        createdAt: timestamp,
        updatedAt: timestamp
      }
    ]
  }
}

export const DEFAULT_NEWTAB_SPACES_STATE: NewtabSpacesState = createDefaultNewtabSpacesState(0)

function normalizeSpaceItems(rawItems: unknown): NewtabSpaceItem[] {
  if (!Array.isArray(rawItems)) {
    return []
  }

  const normalizedItems: NewtabSpaceItem[] = []
  const seenUrls = new Set<string>()
  const seenIds = new Set<string>()

  for (let itemIndex = 0; itemIndex < rawItems.length; itemIndex += 1) {
    if (normalizedItems.length >= MAX_NEWTAB_SPACE_ITEMS) {
      break
    }
    const rawItem = rawItems[itemIndex]
    if (!isPlainRecord(rawItem)) {
      continue
    }
    const normalizedUrl = normalizeNewtabSpaceUrl(rawItem.url)
    if (!normalizedUrl || seenUrls.has(normalizedUrl)) {
      continue
    }
    seenUrls.add(normalizedUrl)

    const addedAt = resolveTimestamp(rawItem.addedAt, 0)
    const rawId = typeof rawItem.id === 'string' ? rawItem.id.trim() : ''
    const resolvedId = rawId && !seenIds.has(rawId) ? rawId : createSpaceItemId(addedAt || itemIndex)
    seenIds.add(resolvedId)

    const trimmedTitle =
      typeof rawItem.title === 'string'
        ? rawItem.title.trim().slice(0, MAX_NEWTAB_SPACE_ITEM_TITLE_LENGTH)
        : ''
    const title = trimmedTitle || extractNewtabSpaceHostname(normalizedUrl) || normalizedUrl

    normalizedItems.push({
      id: resolvedId,
      title,
      url: normalizedUrl,
      addedAt
    })
  }

  return normalizedItems
}

export function normalizeNewtabSpacesState(raw: unknown): NewtabSpacesState {
  if (!isPlainRecord(raw) || !Array.isArray(raw.spaces)) {
    return createDefaultNewtabSpacesState(0)
  }

  const normalizedSpaces: NewtabSpace[] = []
  const seenSpaceIds = new Set<string>()

  for (let spaceIndex = 0; spaceIndex < raw.spaces.length; spaceIndex += 1) {
    if (normalizedSpaces.length >= MAX_NEWTAB_SPACES) {
      break
    }
    const rawSpace = raw.spaces[spaceIndex]
    if (!isPlainRecord(rawSpace)) {
      continue
    }

    const createdAt = resolveTimestamp(rawSpace.createdAt, 0)
    const updatedAt = resolveTimestamp(rawSpace.updatedAt, createdAt)
    const rawId = typeof rawSpace.id === 'string' ? rawSpace.id.trim() : ''
    const resolvedId =
      rawId && !seenSpaceIds.has(rawId) ? rawId : createSpaceId(createdAt || spaceIndex)
    seenSpaceIds.add(resolvedId)

    const trimmedName =
      typeof rawSpace.name === 'string'
        ? rawSpace.name.trim().slice(0, MAX_NEWTAB_SPACE_NAME_LENGTH)
        : ''
    const name = trimmedName || `场景 ${normalizedSpaces.length + 1}`

    normalizedSpaces.push({
      id: resolvedId,
      name,
      items: normalizeSpaceItems(rawSpace.items),
      createdAt,
      updatedAt
    })
  }

  if (normalizedSpaces.length === 0) {
    return createDefaultNewtabSpacesState(0)
  }

  const requestedActiveId = typeof raw.activeSpaceId === 'string' ? raw.activeSpaceId.trim() : ''
  const hasRequestedActive = normalizedSpaces.some((space) => space.id === requestedActiveId)

  return {
    activeSpaceId: hasRequestedActive ? requestedActiveId : normalizedSpaces[0].id,
    spaces: normalizedSpaces
  }
}

export function createNewtabSpace(
  state: NewtabSpacesState,
  name: string,
  now = Date.now()
): NewtabSpacesState {
  if (state.spaces.length >= MAX_NEWTAB_SPACES) {
    return state
  }
  const trimmedName = typeof name === 'string' ? name.trim().slice(0, MAX_NEWTAB_SPACE_NAME_LENGTH) : ''
  if (!trimmedName) {
    return state
  }

  const timestamp = resolveTimestamp(now, Date.now())
  const existingIds = new Set(state.spaces.map((space) => space.id))
  let spaceId = createSpaceId(timestamp)
  while (existingIds.has(spaceId)) {
    spaceId = createSpaceId(timestamp)
  }

  const newSpace: NewtabSpace = {
    id: spaceId,
    name: trimmedName,
    items: [],
    createdAt: timestamp,
    updatedAt: timestamp
  }

  return {
    activeSpaceId: newSpace.id,
    spaces: [...state.spaces, newSpace]
  }
}

export function renameNewtabSpace(
  state: NewtabSpacesState,
  spaceId: string,
  nextName: string,
  now = Date.now()
): NewtabSpacesState {
  const trimmedName =
    typeof nextName === 'string' ? nextName.trim().slice(0, MAX_NEWTAB_SPACE_NAME_LENGTH) : ''
  if (!trimmedName) {
    return state
  }

  let updated = false
  const timestamp = resolveTimestamp(now, Date.now())
  const nextSpaces = state.spaces.map((space) => {
    if (space.id !== spaceId || space.name === trimmedName) {
      return space
    }
    updated = true
    return {
      ...space,
      name: trimmedName,
      updatedAt: timestamp
    }
  })

  if (!updated) {
    return state
  }

  return {
    ...state,
    spaces: nextSpaces
  }
}

export function deleteNewtabSpace(state: NewtabSpacesState, spaceId: string): NewtabSpacesState {
  if (state.spaces.length <= 1) {
    return state
  }
  const targetIndex = state.spaces.findIndex((space) => space.id === spaceId)
  if (targetIndex < 0) {
    return state
  }

  const nextSpaces = state.spaces.filter((space) => space.id !== spaceId)
  let nextActiveSpaceId = state.activeSpaceId
  if (state.activeSpaceId === spaceId) {
    const fallbackIndex = Math.min(targetIndex, nextSpaces.length - 1)
    nextActiveSpaceId = nextSpaces[fallbackIndex].id
  }

  return {
    activeSpaceId: nextActiveSpaceId,
    spaces: nextSpaces
  }
}

export function restoreNewtabSpace(
  state: NewtabSpacesState,
  space: NewtabSpace,
  insertIndex?: number,
  activate = true
): NewtabSpacesState {
  if (state.spaces.length >= MAX_NEWTAB_SPACES) {
    return state
  }
  if (!space || typeof space.id !== 'string' || !space.id.trim()) {
    return state
  }
  if (state.spaces.some((existing) => existing.id === space.id)) {
    return state
  }

  const normalizedName =
    typeof space.name === 'string'
      ? space.name.trim().slice(0, MAX_NEWTAB_SPACE_NAME_LENGTH)
      : ''
  const restoredSpace: NewtabSpace = {
    id: space.id.trim(),
    name: normalizedName || `场景 ${state.spaces.length + 1}`,
    items: normalizeSpaceItems(space.items),
    createdAt: resolveTimestamp(space.createdAt, 0),
    updatedAt: resolveTimestamp(space.updatedAt, resolveTimestamp(space.createdAt, 0))
  }

  const boundedIndex =
    typeof insertIndex === 'number' && Number.isFinite(insertIndex)
      ? Math.max(0, Math.min(state.spaces.length, Math.floor(insertIndex)))
      : state.spaces.length
  const nextSpaces = [...state.spaces]
  nextSpaces.splice(boundedIndex, 0, restoredSpace)

  return {
    activeSpaceId: activate ? restoredSpace.id : state.activeSpaceId,
    spaces: nextSpaces
  }
}

export function setActiveNewtabSpace(state: NewtabSpacesState, spaceId: string): NewtabSpacesState {
  if (state.activeSpaceId === spaceId) {
    return state
  }
  const exists = state.spaces.some((space) => space.id === spaceId)
  if (!exists) {
    return state
  }
  return {
    ...state,
    activeSpaceId: spaceId
  }
}

export function addItemsToNewtabSpace(
  state: NewtabSpacesState,
  spaceId: string,
  items: readonly NewtabSpaceItemInput[],
  now = Date.now()
): NewtabSpacesState {
  if (!Array.isArray(items) || items.length === 0) {
    return state
  }

  const targetIndex = state.spaces.findIndex((space) => space.id === spaceId)
  if (targetIndex < 0) {
    return state
  }

  const targetSpace = state.spaces[targetIndex]
  if (targetSpace.items.length >= MAX_NEWTAB_SPACE_ITEMS) {
    return state
  }

  const timestamp = resolveTimestamp(now, Date.now())
  const seenUrls = new Set<string>()
  const seenIds = new Set<string>()
  for (const existingItem of targetSpace.items) {
    const normalizedExistingUrl = normalizeNewtabSpaceUrl(existingItem.url) || existingItem.url
    seenUrls.add(normalizedExistingUrl)
    seenIds.add(existingItem.id)
  }

  const additions: NewtabSpaceItem[] = []
  for (const incomingItem of items) {
    if (targetSpace.items.length + additions.length >= MAX_NEWTAB_SPACE_ITEMS) {
      break
    }
    if (!incomingItem) {
      continue
    }
    const normalizedUrl = normalizeNewtabSpaceUrl(incomingItem.url)
    if (!normalizedUrl || seenUrls.has(normalizedUrl)) {
      continue
    }
    seenUrls.add(normalizedUrl)

    const itemAddedAt = resolveTimestamp(incomingItem.addedAt, timestamp)
    const rawId = typeof incomingItem.id === 'string' ? incomingItem.id.trim() : ''
    let resolvedId = rawId && !seenIds.has(rawId) ? rawId : createSpaceItemId(itemAddedAt)
    while (seenIds.has(resolvedId)) {
      resolvedId = createSpaceItemId(itemAddedAt)
    }
    seenIds.add(resolvedId)

    const trimmedTitle =
      typeof incomingItem.title === 'string'
        ? incomingItem.title.trim().slice(0, MAX_NEWTAB_SPACE_ITEM_TITLE_LENGTH)
        : ''
    const title = trimmedTitle || extractNewtabSpaceHostname(normalizedUrl) || normalizedUrl

    additions.push({
      id: resolvedId,
      title,
      url: normalizedUrl,
      addedAt: itemAddedAt
    })
  }

  if (additions.length === 0) {
    return state
  }

  const nextSpaces = state.spaces.map((space, index) =>
    index === targetIndex
      ? {
          ...space,
          items: [...space.items, ...additions],
          updatedAt: timestamp
        }
      : space
  )

  return {
    ...state,
    spaces: nextSpaces
  }
}

export function addItemToNewtabSpace(
  state: NewtabSpacesState,
  spaceId: string,
  item: NewtabSpaceItemInput,
  now = Date.now()
): NewtabSpacesState {
  return addItemsToNewtabSpace(state, spaceId, [item], now)
}

export function removeItemFromNewtabSpace(
  state: NewtabSpacesState,
  spaceId: string,
  itemId: string,
  now = Date.now()
): NewtabSpacesState {
  const targetIndex = state.spaces.findIndex((space) => space.id === spaceId)
  if (targetIndex < 0) {
    return state
  }

  const targetSpace = state.spaces[targetIndex]
  const nextItems = targetSpace.items.filter((item) => item.id !== itemId)
  if (nextItems.length === targetSpace.items.length) {
    return state
  }

  const timestamp = resolveTimestamp(now, Date.now())
  const nextSpaces = state.spaces.map((space, index) =>
    index === targetIndex
      ? {
          ...space,
          items: nextItems,
          updatedAt: timestamp
        }
      : space
  )

  return {
    ...state,
    spaces: nextSpaces
  }
}

export interface LoadNewtabSpacesResult {
  ok: boolean
  state: NewtabSpacesState
  error?: string
}

export async function loadNewtabSpacesDetailed(): Promise<LoadNewtabSpacesResult> {
  if (!hasChromeLocalStorage()) {
    return {
      ok: true,
      state: createDefaultNewtabSpacesState(0)
    }
  }

  try {
    const stored = await getLocalStorage<Record<string, unknown>>(NEWTAB_SPACES_STORAGE_KEY)
    return {
      ok: true,
      state: normalizeNewtabSpacesState(stored[NEWTAB_SPACES_STORAGE_KEY])
    }
  } catch (error) {
    return {
      ok: false,
      state: createDefaultNewtabSpacesState(0),
      error: error instanceof Error && error.message.trim()
        ? error.message.trim()
        : '读取场景工作区失败，请重试。'
    }
  }
}

export async function loadNewtabSpaces(): Promise<NewtabSpacesState> {
  const result = await loadNewtabSpacesDetailed()
  return result.state
}

export async function saveNewtabSpaces(nextState: NewtabSpacesState): Promise<NewtabSpacesState> {
  const normalized = normalizeNewtabSpacesState(nextState)
  if (!hasChromeLocalStorage()) {
    return normalized
  }

  await setLocalStorage({ [NEWTAB_SPACES_STORAGE_KEY]: normalized })
  return normalized
}

export async function mutateNewtabSpaces(
  mutator: (current: NewtabSpacesState) => NewtabSpacesState,
  fallbackState: NewtabSpacesState = createDefaultNewtabSpacesState(0)
): Promise<NewtabSpacesState> {
  if (!hasChromeLocalStorage()) {
    return normalizeNewtabSpacesState(mutator(normalizeNewtabSpacesState(fallbackState)))
  }

  return withLocalStorageTransaction(async (transaction) => {
    const stored = await getLocalStorage<Record<string, unknown>>(NEWTAB_SPACES_STORAGE_KEY)
    const current = normalizeNewtabSpacesState(stored[NEWTAB_SPACES_STORAGE_KEY])
    const candidate = mutator(current)
    if (candidate === current) {
      return current
    }
    const next = normalizeNewtabSpacesState(candidate)
    await setLocalStorage({ [NEWTAB_SPACES_STORAGE_KEY]: next }, { transaction })
    return next
  })
}
