export const NEWTAB_CALCULATOR_STORAGE_KEY = 'curatorNewtabCalculatorState'
export const MAX_CALCULATOR_HISTORY = 15
export const DEFAULT_CALCULATOR_BASE_FONT_SIZE_PX = 16
export const MIN_CALCULATOR_BASE_FONT_SIZE_PX = 8
export const MAX_CALCULATOR_BASE_FONT_SIZE_PX = 32
export const MAX_CALCULATOR_EXPRESSION_LENGTH = 240
export const MAX_CALCULATOR_RESULT_LENGTH = 160
export const MAX_CALCULATOR_ID_LENGTH = 64

const MAX_RAW_HISTORY_SCAN = 64
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g

export type CalculatorCategory = 'math' | 'unit' | 'color' | 'timestamp' | 'base'

export interface CalculatorHistoryEntry {
  id: string
  expression: string
  result: string
  category: CalculatorCategory
  createdAt: number
}

export interface NewtabCalculatorState {
  version: 1
  updatedAt: number
  baseFontSizePx: number
  history: CalculatorHistoryEntry[]
}

export function cleanCalculatorText(raw: unknown, maxLength: number): string {
  return String(raw ?? '')
    .replace(CONTROL_CHAR_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
}

export function isValidCalculatorCategory(value: unknown): value is CalculatorCategory {
  return (
    value === 'math' ||
    value === 'unit' ||
    value === 'color' ||
    value === 'timestamp' ||
    value === 'base'
  )
}

export function normalizeCalculatorBaseFontSize(raw: unknown): number {
  if (typeof raw !== 'number' && (typeof raw !== 'string' || raw.trim() === '')) {
    return DEFAULT_CALCULATOR_BASE_FONT_SIZE_PX
  }
  const numeric = Number(raw)
  if (!Number.isFinite(numeric)) {
    return DEFAULT_CALCULATOR_BASE_FONT_SIZE_PX
  }
  const rounded = Math.round(numeric)
  if (rounded < MIN_CALCULATOR_BASE_FONT_SIZE_PX) {
    return MIN_CALCULATOR_BASE_FONT_SIZE_PX
  }
  if (rounded > MAX_CALCULATOR_BASE_FONT_SIZE_PX) {
    return MAX_CALCULATOR_BASE_FONT_SIZE_PX
  }
  return rounded
}

export function createDefaultNewtabCalculatorState(updatedAt = 0): NewtabCalculatorState {
  const safeUpdatedAt =
    typeof updatedAt === 'number' && Number.isFinite(updatedAt) && updatedAt > 0
      ? Math.round(updatedAt)
      : 0
  return {
    version: 1,
    updatedAt: safeUpdatedAt,
    baseFontSizePx: DEFAULT_CALCULATOR_BASE_FONT_SIZE_PX,
    history: []
  }
}

export function normalizeNewtabCalculatorState(raw: unknown): NewtabCalculatorState {
  if (!raw || typeof raw !== 'object') {
    return createDefaultNewtabCalculatorState(0)
  }
  const candidate = raw as Partial<NewtabCalculatorState>
  const rawUpdatedAt = Number(candidate.updatedAt)
  const updatedAt =
    Number.isFinite(rawUpdatedAt) && rawUpdatedAt > 0 ? Math.round(rawUpdatedAt) : 0
  const baseFontSizePx = normalizeCalculatorBaseFontSize(candidate.baseFontSizePx)

  const history: CalculatorHistoryEntry[] = []
  const seenIds = new Set<string>()
  const seenSignatures = new Set<string>()

  if (Array.isArray(candidate.history)) {
    for (const rawItem of candidate.history.slice(0, MAX_RAW_HISTORY_SCAN)) {
      if (!rawItem || typeof rawItem !== 'object') {
        continue
      }
      const record = rawItem as Partial<CalculatorHistoryEntry>
      const expression = cleanCalculatorText(record.expression, MAX_CALCULATOR_EXPRESSION_LENGTH)
      const result = cleanCalculatorText(record.result, MAX_CALCULATOR_RESULT_LENGTH)
      if (!expression || !result) {
        continue
      }
      const category: CalculatorCategory = isValidCalculatorCategory(record.category)
        ? record.category
        : 'math'
      const rawId = cleanCalculatorText(record.id, MAX_CALCULATOR_ID_LENGTH)
      const entryId = rawId || `calc-${history.length + 1}`
      const signature = `${category}\u0000${expression.toLowerCase()}\u0000${result}`
      if (seenIds.has(entryId) || seenSignatures.has(signature)) {
        continue
      }
      seenIds.add(entryId)
      seenSignatures.add(signature)
      const rawCreatedAt = Number(record.createdAt)
      const createdAt =
        Number.isFinite(rawCreatedAt) && rawCreatedAt > 0 ? Math.round(rawCreatedAt) : 0
      history.push({
        id: entryId,
        expression,
        result,
        category,
        createdAt
      })
      if (history.length >= MAX_CALCULATOR_HISTORY) {
        break
      }
    }
  }

  return {
    version: 1,
    updatedAt,
    baseFontSizePx,
    history
  }
}
