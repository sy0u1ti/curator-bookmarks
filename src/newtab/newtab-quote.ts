import { getLocalStorage, setLocalStorage, withLocalStorageTransaction } from '../shared/storage.js'
import {
  CURATED_NEWTAB_QUOTES,
  MAX_CUSTOM_NEWTAB_QUOTES,
  MAX_QUOTE_AUTHOR_LENGTH,
  MAX_QUOTE_TEXT_LENGTH,
  NEWTAB_QUOTE_CATEGORIES,
  NEWTAB_QUOTE_STORAGE_KEY,
  cleanNewtabQuoteText,
  createDefaultNewtabQuoteState,
  isValidNewtabQuoteCategory,
  normalizeNewtabQuoteState,
  type CustomNewtabQuoteRecord,
  type NewtabQuoteCategory,
  type NewtabQuoteEntry,
  type NewtabQuoteRotationMode,
  type NewtabQuoteState
} from '../shared/newtab-quote-core.js'

export {
  CURATED_NEWTAB_QUOTES,
  MAX_CUSTOM_NEWTAB_QUOTES,
  NEWTAB_QUOTE_CATEGORIES,
  NEWTAB_QUOTE_STORAGE_KEY,
  createDefaultNewtabQuoteState,
  normalizeNewtabQuoteState,
  type CustomNewtabQuoteRecord,
  type NewtabQuoteCategory,
  type NewtabQuoteEntry,
  type NewtabQuoteRotationMode,
  type NewtabQuoteState
}

const cleanText = cleanNewtabQuoteText
const isValidCategory = isValidNewtabQuoteCategory

function nextMonotonicTimestamp(previous: number, now = Date.now()): number {
  return Math.max(Math.round(now), Math.round(previous) + 1)
}

export function getAllAvailableNewtabQuotes(state: NewtabQuoteState): NewtabQuoteEntry[] {
  const customEntries: NewtabQuoteEntry[] = state.customQuotes.map((record) => ({
    id: record.id,
    text: record.text,
    author: record.author || '我的座右铭',
    category: 'custom',
    isCustom: true,
    createdAt: record.createdAt
  }))
  return [...customEntries, ...CURATED_NEWTAB_QUOTES]
}

export function getFilteredNewtabQuotes(state: NewtabQuoteState): NewtabQuoteEntry[] {
  const allQuotes = getAllAvailableNewtabQuotes(state)
  if (state.category === 'all') {
    return allQuotes
  }
  const matched = allQuotes.filter((quote) => quote.category === state.category)
  return matched.length > 0 ? matched : CURATED_NEWTAB_QUOTES.slice()
}

export function formatQuoteLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function hashDateKey(dateKey: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < dateKey.length; index += 1) {
    hash ^= dateKey.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

export function resolveActiveNewtabQuote(
  state: NewtabQuoteState,
  date: Date = new Date()
): { quote: NewtabQuoteEntry; isPinned: boolean; poolCount: number } {
  const allQuotes = getAllAvailableNewtabQuotes(state)
  if (state.pinnedQuoteId) {
    const pinned = allQuotes.find((entry) => entry.id === state.pinnedQuoteId)
    if (pinned) {
      return { quote: pinned, isPinned: true, poolCount: getFilteredNewtabQuotes(state).length }
    }
  }

  const pool = getFilteredNewtabQuotes(state)
  const localDateKey = formatQuoteLocalDateKey(date)
  if (state.manualQuoteId && state.manualDateKey === localDateKey) {
    const manual = pool.find((entry) => entry.id === state.manualQuoteId)
    if (manual) {
      return { quote: manual, isPinned: false, poolCount: pool.length }
    }
  }

  const dateKey = `${localDateKey}:${state.category}`
  const index = hashDateKey(dateKey) % pool.length
  return {
    quote: pool[index] ?? CURATED_NEWTAB_QUOTES[0],
    isPinned: false,
    poolCount: pool.length
  }
}

export function pickNextShuffledQuote(
  state: NewtabQuoteState,
  currentQuoteId: string,
  now = Date.now(),
  randomValue = Math.random()
): NewtabQuoteState {
  const pool = getFilteredNewtabQuotes(state)
  if (pool.length === 0) {
    return state
  }
  const candidates = pool.length > 1 ? pool.filter((entry) => entry.id !== currentQuoteId) : pool
  const safeRandom = Number.isFinite(randomValue) ? Math.max(0, Math.min(0.999999, randomValue)) : 0
  const chosen = candidates[Math.floor(safeRandom * candidates.length)] ?? candidates[0]
  return {
    ...state,
    updatedAt: nextMonotonicTimestamp(state.updatedAt, now),
    pinnedQuoteId: null,
    manualQuoteId: chosen.id,
    manualDateKey: formatQuoteLocalDateKey(new Date(now))
  }
}

export function addCustomNewtabQuote(
  state: NewtabQuoteState,
  input: { text: string; author?: string },
  now = Date.now()
):
  | { ok: true; state: NewtabQuoteState; record: CustomNewtabQuoteRecord }
  | { ok: false; error: string } {
  const text = cleanText(input.text, MAX_QUOTE_TEXT_LENGTH)
  if (!text) {
    return { ok: false, error: '请输入一句想要展示的座右铭或灵感语录。' }
  }
  if (state.customQuotes.length >= MAX_CUSTOM_NEWTAB_QUOTES) {
    return { ok: false, error: `最多保存 ${MAX_CUSTOM_NEWTAB_QUOTES} 条个人语录，请先清理旧条目。` }
  }
  const author = cleanText(input.author, MAX_QUOTE_AUTHOR_LENGTH)
  const timestamp = nextMonotonicTimestamp(state.updatedAt, now)
  let candidateId = `custom-${timestamp.toString(36)}`
  const existingIds = new Set(state.customQuotes.map((item) => item.id))
  let suffix = 1
  while (existingIds.has(candidateId)) {
    candidateId = `custom-${timestamp.toString(36)}-${suffix}`
    suffix += 1
  }
  const record: CustomNewtabQuoteRecord = {
    id: candidateId,
    text,
    author,
    createdAt: Math.round(now)
  }
  return {
    ok: true,
    record,
    state: {
      ...state,
      updatedAt: timestamp,
      pinnedQuoteId: record.id,
      manualQuoteId: null,
      manualDateKey: null,
      customQuotes: [record, ...state.customQuotes]
    }
  }
}

export function removeCustomNewtabQuote(
  state: NewtabQuoteState,
  quoteId: string,
  now = Date.now()
): NewtabQuoteState {
  const nextCustom = state.customQuotes.filter((entry) => entry.id !== quoteId)
  if (nextCustom.length === state.customQuotes.length) {
    return state
  }
  return {
    ...state,
    updatedAt: nextMonotonicTimestamp(state.updatedAt, now),
    pinnedQuoteId: state.pinnedQuoteId === quoteId ? null : state.pinnedQuoteId,
    manualQuoteId: state.manualQuoteId === quoteId ? null : state.manualQuoteId,
    manualDateKey: state.manualQuoteId === quoteId ? null : state.manualDateKey,
    customQuotes: nextCustom
  }
}

export function togglePinNewtabQuote(
  state: NewtabQuoteState,
  quoteId: string,
  now = Date.now()
): NewtabQuoteState {
  const valid = getAllAvailableNewtabQuotes(state).some((entry) => entry.id === quoteId)
  if (!valid) {
    return state
  }
  const nextPinned = state.pinnedQuoteId === quoteId ? null : quoteId
  return {
    ...state,
    updatedAt: nextMonotonicTimestamp(state.updatedAt, now),
    pinnedQuoteId: nextPinned,
    manualQuoteId: null,
    manualDateKey: null
  }
}

export function setNewtabQuoteCategory(
  state: NewtabQuoteState,
  category: NewtabQuoteCategory,
  now = Date.now()
): NewtabQuoteState {
  if (!isValidCategory(category) || state.category === category) {
    return state
  }
  return {
    ...state,
    updatedAt: nextMonotonicTimestamp(state.updatedAt, now),
    category,
    pinnedQuoteId: null,
    manualQuoteId: null,
    manualDateKey: null
  }
}

export async function loadNewtabQuoteState(): Promise<NewtabQuoteState> {
  const stored = await getLocalStorage([NEWTAB_QUOTE_STORAGE_KEY])
  return normalizeNewtabQuoteState(stored[NEWTAB_QUOTE_STORAGE_KEY])
}

export async function mutateNewtabQuoteState<TResult = NewtabQuoteState>(
  updater: (current: NewtabQuoteState) => { nextState: NewtabQuoteState; result: TResult; changed?: boolean }
): Promise<{ state: NewtabQuoteState; result: TResult }> {
  return withLocalStorageTransaction(async (transaction) => {
    const stored = await getLocalStorage([NEWTAB_QUOTE_STORAGE_KEY])
    const current = normalizeNewtabQuoteState(stored[NEWTAB_QUOTE_STORAGE_KEY])
    const outcome = updater(current)
    const normalized = normalizeNewtabQuoteState(outcome.nextState)
    if (outcome.changed !== false) {
      await setLocalStorage({ [NEWTAB_QUOTE_STORAGE_KEY]: normalized }, { transaction })
    }
    return { state: normalized, result: outcome.result }
  })
}
