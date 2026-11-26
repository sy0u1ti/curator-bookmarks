import type { NewtabSearchBang } from './search-instant.js'

export const CUSTOM_BANGS_STORAGE_KEY = 'curatorNewtabCustomBangs'
export const MAX_CUSTOM_BANGS = 30

export interface CustomSearchBangRecord {
  key: string
  label: string
  urlTemplate: string
}

export interface CustomBangDraftInput {
  key: string
  label?: string
  urlTemplate: string
}

export type CustomBangUpsertResult =
  | {
      ok: true
      record: CustomSearchBangRecord
      overwritten: boolean
      previousLabel?: string
      records: CustomSearchBangRecord[]
    }
  | {
      ok: false
      field: 'key' | 'url' | 'limit'
      error: string
    }

const VALID_BANG_KEY_PATTERN = /^[a-z0-9]{1,12}$/

export function normalizeCustomBangKey(rawKey: unknown): string {
  return String(rawKey || '')
    .trim()
    .replace(/^!+/, '')
    .toLowerCase()
}

export function isValidCustomBangKey(rawKey: unknown): boolean {
  return VALID_BANG_KEY_PATTERN.test(normalizeCustomBangKey(rawKey))
}

export function normalizeCustomBangUrlTemplate(rawTemplate: unknown): string {
  const trimmed = String(rawTemplate || '').trim()
  if (!/^https?:\/\//i.test(trimmed)) {
    return ''
  }
  try {
    const probeUrl = trimmed.replaceAll('{q}', 'test')
    const parsed = new URL(probeUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return ''
    }
    return trimmed.includes('{q}') ? trimmed : `${trimmed}${trimmed.includes('?') ? '&' : '?'}q={q}`
  } catch {
    return ''
  }
}

export function normalizeCustomSearchBangRecords(raw: unknown): CustomSearchBangRecord[] {
  if (!Array.isArray(raw)) {
    return []
  }

  const normalized: CustomSearchBangRecord[] = []
  const seenKeys = new Set<string>()

  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const record = item as Record<string, unknown>
    const key = normalizeCustomBangKey(record.key)
    if (!VALID_BANG_KEY_PATTERN.test(key) || seenKeys.has(key)) {
      continue
    }
    const urlTemplate = normalizeCustomBangUrlTemplate(record.urlTemplate)
    if (!urlTemplate) {
      continue
    }
    const label = String(record.label || '').trim().slice(0, 32) || key.toUpperCase()
    seenKeys.add(key)
    normalized.push({ key, label, urlTemplate })
    if (normalized.length >= MAX_CUSTOM_BANGS) {
      break
    }
  }

  return normalized
}

export function upsertCustomSearchBangRecord(
  existingRecords: readonly CustomSearchBangRecord[],
  draft: CustomBangDraftInput,
  options: { allowOverwrite?: boolean } = {}
): CustomBangUpsertResult {
  const normalizedExisting = normalizeCustomSearchBangRecords(existingRecords)
  const key = normalizeCustomBangKey(draft.key)
  if (!VALID_BANG_KEY_PATTERN.test(key)) {
    return {
      ok: false,
      field: 'key',
      error: '触发词需为 1–12 位字母或数字（如 docs、jira）。'
    }
  }

  const urlTemplate = normalizeCustomBangUrlTemplate(draft.urlTemplate)
  if (!urlTemplate) {
    return {
      ok: false,
      field: 'url',
      error: '请输入有效的 http:// 或 https:// 搜索网址模板，未包含 {q} 会自动追加。'
    }
  }

  const label = String(draft.label || '').trim().slice(0, 32) || key.toUpperCase()
  const nextRecord: CustomSearchBangRecord = { key, label, urlTemplate }
  const existingIndex = normalizedExisting.findIndex((item) => item.key === key)

  if (existingIndex >= 0) {
    if (options.allowOverwrite === false) {
      return {
        ok: false,
        field: 'key',
        error: `触发词 !${key} 已存在，请更换触发词或先删除原规则。`
      }
    }
    const previousLabel = normalizedExisting[existingIndex]?.label
    const updatedRecords = normalizedExisting.map((item, index) =>
      index === existingIndex ? nextRecord : item
    )
    return {
      ok: true,
      record: nextRecord,
      overwritten: true,
      previousLabel,
      records: updatedRecords
    }
  }

  if (normalizedExisting.length >= MAX_CUSTOM_BANGS) {
    return {
      ok: false,
      field: 'limit',
      error: `最多可保存 ${MAX_CUSTOM_BANGS} 条自定义快捷搜索。`
    }
  }

  return {
    ok: true,
    record: nextRecord,
    overwritten: false,
    records: [...normalizedExisting, nextRecord]
  }
}

export function removeCustomSearchBangRecord(
  existingRecords: readonly CustomSearchBangRecord[],
  rawKey: string
): CustomSearchBangRecord[] {
  const normalizedKey = normalizeCustomBangKey(rawKey)
  if (!normalizedKey) {
    return normalizeCustomSearchBangRecords(existingRecords)
  }
  return normalizeCustomSearchBangRecords(existingRecords).filter(
    (item) => item.key !== normalizedKey
  )
}

export function toNewtabSearchBangs(records: readonly CustomSearchBangRecord[]): NewtabSearchBang[] {
  return records.map((record) => {
    let domain = ''
    try {
      domain = new URL(record.urlTemplate.replaceAll('{q}', 'query')).hostname.replace(/^www\./i, '')
    } catch {
      domain = ''
    }
    return {
      key: record.key,
      label: record.label,
      domain,
      buildUrl: (query: string) => record.urlTemplate.replaceAll('{q}', encodeURIComponent(query))
    }
  })
}

export interface LoadCustomSearchBangsResult {
  ok: boolean
  records: CustomSearchBangRecord[]
  error?: string
}

export async function loadCustomSearchBangsDetailed(): Promise<LoadCustomSearchBangsResult> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return { ok: true, records: [] }
  }
  try {
    const stored = await chrome.storage.local.get(CUSTOM_BANGS_STORAGE_KEY)
    return {
      ok: true,
      records: normalizeCustomSearchBangRecords(stored?.[CUSTOM_BANGS_STORAGE_KEY])
    }
  } catch (error) {
    return {
      ok: false,
      records: [],
      error: error instanceof Error && error.message.trim()
        ? error.message.trim()
        : '读取自定义快捷搜索失败，请重试。'
    }
  }
}

export async function loadCustomSearchBangs(): Promise<CustomSearchBangRecord[]> {
  const result = await loadCustomSearchBangsDetailed()
  return result.records
}

export async function saveCustomSearchBangs(
  records: readonly CustomSearchBangRecord[]
): Promise<CustomSearchBangRecord[]> {
  const normalized = normalizeCustomSearchBangRecords(records)
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    await chrome.storage.local.set({ [CUSTOM_BANGS_STORAGE_KEY]: normalized })
  }
  return normalized
}
