import type { NewtabSearchBang } from './search-instant.js'
import { parseCustomBangTemplate } from '../shared/custom-bang-template.js'
import { getLocalStorage, setLocalStorage, withLocalStorageTransaction } from '../shared/storage.js'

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
      intentSuperseded?: boolean
      verificationError?: string
    }
  | {
      ok: false
      field: 'key' | 'url' | 'limit'
      error: string
    }

export interface CustomBangDeleteResult {
  records: CustomSearchBangRecord[]
  intentSuperseded?: boolean
  verificationError?: string
}

const VALID_BANG_KEY_PATTERN = /^[a-z0-9]{1,12}$/
const BANG_QUERY_INPUT_PATTERN = /^!([a-z0-9]{1,12})\s+([\s\S]+)$/i

export interface ParsedBangQueryInput {
  key: string
  query: string
}

export function parseBangQueryInput(rawInput: unknown): ParsedBangQueryInput | null {
  if (typeof rawInput !== 'string') {
    return null
  }
  const trimmed = rawInput.trim()
  if (!trimmed.startsWith('!')) {
    return null
  }
  const match = BANG_QUERY_INPUT_PATTERN.exec(trimmed)
  if (!match) {
    return null
  }
  const key = match[1].toLowerCase()
  const query = match[2].trim()
  if (!query) {
    return null
  }
  return { key, query }
}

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
  const parsed = parseCustomBangTemplate(rawTemplate)
  return parsed && !parsed.needsPosition ? parsed.template : ''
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
    const urlTemplate = parseCustomBangTemplate(record.urlTemplate)?.template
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

  const parsed = parseCustomBangTemplate(draft.urlTemplate)
  if (!parsed || parsed.needsPosition) {
    return {
      ok: false,
      field: 'url',
      error: parsed ? '已有 q 值或多个 q，请用 {q} 指定位置。' : '请输入有效的 http:// 或 https:// 搜索网址模板。'
    }
  }

  const label = String(draft.label || '').trim().slice(0, 32) || key.toUpperCase()
  const nextRecord: CustomSearchBangRecord = { key, label, urlTemplate: parsed.template }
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
    const parsed = parseCustomBangTemplate(record.urlTemplate)
    const domain = parsed?.hostname.replace(/^www\./i, '') ?? ''
    const template = parsed && !parsed.needsPosition ? parsed.template : ''
    return {
      key: record.key,
      label: record.label,
      domain,
      buildUrl: (query: string) => template ? template.replaceAll('{q}', encodeURIComponent(query)) : ''
    }
  })
}

export interface LoadCustomSearchBangsResult {
  ok: boolean
  records: CustomSearchBangRecord[]
  error?: string
  corrupted?: boolean
}

export function parseStoredCustomSearchBangs(rawValue: unknown): LoadCustomSearchBangsResult {
  if (rawValue === undefined) {
    return { ok: true, records: [] }
  }
  if (!Array.isArray(rawValue)) {
    return {
      ok: false,
      records: [],
      error: '自定义快捷搜索数据格式异常，请重试或检查备份。',
      corrupted: true
    }
  }
  return {
    ok: true,
    records: normalizeCustomSearchBangRecords(rawValue)
  }
}

export type CustomBangMutationNotice =
  | { kind: 'verified'; records: CustomSearchBangRecord[]; originEpoch: number }
  | { kind: 'needs-revalidation'; originEpoch: number }
  | { kind: 'post-write-unverified'; error: string; corrupted: boolean; originEpoch: number }

export type CustomBangStorageObservation = 'possible-active-write-echo' | 'external-change'

export function areCustomSearchBangRecordsEqual(
  left: readonly CustomSearchBangRecord[],
  right: readonly CustomSearchBangRecord[]
): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]
    const b = right[index]
    if (a.key !== b.key || a.label !== b.label || a.urlTemplate !== b.urlTemplate) {
      return false
    }
  }
  return true
}

type CustomBangCommitListener = (notice: CustomBangMutationNotice) => void
const customBangCommitListeners = new Set<CustomBangCommitListener>()
let customBangMutationQueue: Promise<unknown> = Promise.resolve()
let customBangSessionEpoch = 0
let externalNoticeSeq = 0
let activeWriteTicket: {
  expected: CustomSearchBangRecord[]
  sawMatchingEcho: boolean
  sawOtherNotice: boolean
} | null = null

export function bumpCustomBangSessionEpoch(): number {
  customBangSessionEpoch += 1
  return customBangSessionEpoch
}

export function getCustomBangSessionEpoch(): number {
  return customBangSessionEpoch
}

export function isPossibleActiveCustomBangWriteEcho(rawValue: unknown): boolean {
  if (!activeWriteTicket || activeWriteTicket.sawOtherNotice) {
    return false
  }
  const parsed = parseStoredCustomSearchBangs(rawValue)
  return parsed.ok && areCustomSearchBangRecordsEqual(parsed.records, activeWriteTicket.expected)
}

export function observeCustomBangsStorageChange(rawValue: unknown): CustomBangStorageObservation {
  externalNoticeSeq += 1
  if (!activeWriteTicket) {
    return 'external-change'
  }
  const parsed = parseStoredCustomSearchBangs(rawValue)
  if (!activeWriteTicket.sawOtherNotice && parsed.ok && areCustomSearchBangRecordsEqual(parsed.records, activeWriteTicket.expected)) {
    activeWriteTicket.sawMatchingEcho = true
    return 'possible-active-write-echo'
  }
  activeWriteTicket.sawOtherNotice = true
  return 'external-change'
}

export function subscribeCustomSearchBangCommits(listener: CustomBangCommitListener): () => void {
  customBangCommitListeners.add(listener)
  return () => {
    customBangCommitListeners.delete(listener)
  }
}

function emitCustomSearchBangCommit(notice: CustomBangMutationNotice): void {
  for (const listener of [...customBangCommitListeners]) {
    if (notice.kind === 'verified') {
      listener({
        kind: 'verified',
        records: notice.records.map((item) => ({ ...item })),
        originEpoch: notice.originEpoch
      })
    } else {
      listener({ ...notice })
    }
  }
}

function runSerializedCustomBangWrite<T>(task: () => Promise<T>): Promise<T> {
  const next = customBangMutationQueue.catch(() => {}).then(task)
  customBangMutationQueue = next.then(() => undefined, () => undefined)
  return next
}

function requireStorageLocalApi(): typeof chrome.storage.local {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    throw new Error('无法访问扩展本地存储，未能保存或读取自定义快捷搜索。')
  }
  return chrome.storage.local
}

async function readStoredCustomSearchBangsStrict(): Promise<LoadCustomSearchBangsResult> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return {
      ok: false,
      records: [],
      error: '无法访问扩展本地存储，未能读取自定义快捷搜索。'
    }
  }
  try {
    const stored = await getLocalStorage([CUSTOM_BANGS_STORAGE_KEY], { requireSnapshot: true })
    if (!Object.prototype.hasOwnProperty.call(stored, CUSTOM_BANGS_STORAGE_KEY)) {
      return { ok: true, records: [] }
    }
    return parseStoredCustomSearchBangs(stored[CUSTOM_BANGS_STORAGE_KEY])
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

export async function loadCustomSearchBangsDetailed(): Promise<LoadCustomSearchBangsResult> {
  return readStoredCustomSearchBangsStrict()
}

const MAX_BASELINE_READ_ATTEMPTS = 3
const SUPERSEDED_WRITE_MESSAGE = '写入已提交，但该规则随后已变化，未按本次设置生效。'
const STALE_SESSION_WRITE_MESSAGE = '页面会话已切换，已取消未提交的保存操作。'
const CONCURRENT_BASELINE_ABORT_MESSAGE = '自定义快捷搜索正在并发更新，未执行写入，请重试。'

async function executeCommittedBangWrite<T>(
  planWrite: (currentRecords: CustomSearchBangRecord[]) =>
    | { write: false; result: T }
    | {
        write: true
        nextRecords: CustomSearchBangRecord[]
        isIntentSatisfied: (finalRecords: readonly CustomSearchBangRecord[]) => boolean
        buildResult: (
          finalRecords: CustomSearchBangRecord[],
          options?: { verificationError?: string; intentSuperseded?: boolean }
        ) => T
      }
): Promise<T> {
  requireStorageLocalApi()
  const originEpoch = customBangSessionEpoch
  return runSerializedCustomBangWrite(async () => {
    if (originEpoch !== customBangSessionEpoch) {
      throw new Error(STALE_SESSION_WRITE_MESSAGE)
    }
    let sawTemporaryListenerNotice = false
    const storageOnChanged = chrome.storage?.onChanged
    const temporaryListener = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName !== 'local' || !Object.prototype.hasOwnProperty.call(changes, CUSTOM_BANGS_STORAGE_KEY)) {
        return
      }
      const rawValue = changes[CUSTOM_BANGS_STORAGE_KEY]?.newValue
      if (observeCustomBangsStorageChange(rawValue) === 'external-change') {
        sawTemporaryListenerNotice = true
      }
    }
    storageOnChanged?.addListener?.(temporaryListener)
    let ticket: NonNullable<typeof activeWriteTicket> | null = null
    let handoffEmitted = false
    const handoffOnce = (notice: CustomBangMutationNotice) => {
      if (handoffEmitted) return
      handoffEmitted = true
      emitCustomSearchBangCommit(notice)
    }
    try {
      let outcome!: T
      await withLocalStorageTransaction(async (transaction) => {
        let selectedPlan: Extract<ReturnType<typeof planWrite>, { write: true }> | null = null
        let stableBaselineSeq = 0
        for (let attempt = 0; attempt < MAX_BASELINE_READ_ATTEMPTS; attempt += 1) {
          if (originEpoch !== customBangSessionEpoch) {
            throw new Error(STALE_SESSION_WRITE_MESSAGE)
          }
          const seqBeforeRead = externalNoticeSeq
          const current = await readStoredCustomSearchBangsStrict()
          if (originEpoch !== customBangSessionEpoch) {
            throw new Error(STALE_SESSION_WRITE_MESSAGE)
          }
          if (!current.ok) {
            throw new Error(current.error || '读取自定义快捷搜索失败，请重试。')
          }
          if (externalNoticeSeq !== seqBeforeRead) {
            continue
          }
          const plan = planWrite(current.records)
          if (plan.write === false) {
            outcome = plan.result
            return
          }
          if (originEpoch !== customBangSessionEpoch) {
            throw new Error(STALE_SESSION_WRITE_MESSAGE)
          }
          if (externalNoticeSeq !== seqBeforeRead) {
            continue
          }
          selectedPlan = plan
          stableBaselineSeq = seqBeforeRead
          break
        }
        if (!selectedPlan) {
          throw new Error(CONCURRENT_BASELINE_ABORT_MESSAGE)
        }

        const normalizedNext = selectedPlan.nextRecords.map((item) => ({ ...item }))
        ticket = {
          expected: normalizedNext,
          sawMatchingEcho: false,
          sawOtherNotice: false
        }
        activeWriteTicket = ticket
        try {
          await setLocalStorage({ [CUSTOM_BANGS_STORAGE_KEY]: normalizedNext }, { transaction })
        } catch (writeError) {
          if (ticket.sawMatchingEcho || ticket.sawOtherNotice || sawTemporaryListenerNotice) {
            handoffOnce({ kind: 'needs-revalidation', originEpoch })
          }
          throw writeError
        } finally {
          if (activeWriteTicket === ticket) {
            activeWriteTicket = null
          }
        }

        if (originEpoch !== customBangSessionEpoch) {
          handoffOnce({ kind: 'needs-revalidation', originEpoch })
          outcome = selectedPlan.buildResult(normalizedNext, {
            verificationError: '已保存，生效规则待核对，请稍后重试。'
          })
          return
        }

        const needsPostWriteVerification = ticket.sawMatchingEcho || ticket.sawOtherNotice || externalNoticeSeq !== stableBaselineSeq
        if (!needsPostWriteVerification) {
          handoffOnce({ kind: 'verified', records: normalizedNext, originEpoch })
          outcome = selectedPlan.buildResult(normalizedNext)
          return
        }

        const seqBeforePostRead = externalNoticeSeq
        const verified = await readStoredCustomSearchBangsStrict()
        if (originEpoch !== customBangSessionEpoch) {
          handoffOnce({ kind: 'needs-revalidation', originEpoch })
          outcome = selectedPlan.buildResult(normalizedNext, {
            verificationError: '已保存，生效规则待核对，请稍后重试。'
          })
          return
        }
        if (!verified.ok) {
          const verificationError = '已保存，生效规则待核对，请稍后重试。'
          handoffOnce({
            kind: 'post-write-unverified',
            error: verified.error || verificationError,
            corrupted: Boolean(verified.corrupted),
            originEpoch
          })
          outcome = selectedPlan.buildResult(normalizedNext, { verificationError })
          return
        }
        if (externalNoticeSeq !== seqBeforePostRead) {
          const verificationError = '已保存，检测到并发修改，正在重新核对生效规则。'
          handoffOnce({ kind: 'needs-revalidation', originEpoch })
          outcome = selectedPlan.buildResult(verified.records, { verificationError })
          return
        }
        handoffOnce({ kind: 'verified', records: verified.records, originEpoch })
        if (!selectedPlan.isIntentSatisfied(verified.records)) {
          outcome = selectedPlan.buildResult(verified.records, {
            intentSuperseded: true,
            verificationError: SUPERSEDED_WRITE_MESSAGE
          })
          return
        }
        outcome = selectedPlan.buildResult(verified.records)
      })
      return outcome
    } catch (error) {
      const observedTicket = ticket as NonNullable<typeof activeWriteTicket> | null
      if (!handoffEmitted && observedTicket && (observedTicket.sawMatchingEcho || observedTicket.sawOtherNotice || sawTemporaryListenerNotice)) {
        handoffOnce({ kind: 'needs-revalidation', originEpoch })
      }
      throw error
    } finally {
      if (activeWriteTicket === ticket) {
        activeWriteTicket = null
      }
      storageOnChanged?.removeListener?.(temporaryListener)
    }
  })
}

export async function commitCustomSearchBangUpsert(
  draft: CustomBangDraftInput,
  options: { allowOverwrite?: boolean } = {}
): Promise<CustomBangUpsertResult> {
  return executeCommittedBangWrite<CustomBangUpsertResult>((currentRecords) => {
    const computed = upsertCustomSearchBangRecord(currentRecords, draft, options)
    if ('error' in computed) {
      return { write: false, result: computed }
    }
    return {
      write: true,
      nextRecords: computed.records,
      isIntentSatisfied: (finalRecords) => {
        const live = finalRecords.find((item) => item.key === computed.record.key)
        return Boolean(
          live &&
            live.label === computed.record.label &&
            live.urlTemplate === computed.record.urlTemplate
        )
      },
      buildResult: (finalRecords, options) => ({
        ...computed,
        records: finalRecords,
        ...(options?.intentSuperseded ? { intentSuperseded: true } : {}),
        ...(options?.verificationError ? { verificationError: options.verificationError } : {})
      })
    }
  })
}

export async function commitCustomSearchBangDelete(
  rawKey: string
): Promise<CustomBangDeleteResult> {
  const normalizedKey = normalizeCustomBangKey(rawKey)
  return executeCommittedBangWrite<CustomBangDeleteResult>((currentRecords) => {
    const nextRecords = removeCustomSearchBangRecord(currentRecords, rawKey)
    return {
      write: true,
      nextRecords,
      isIntentSatisfied: (finalRecords) =>
        !normalizedKey || finalRecords.every((item) => item.key !== normalizedKey),
      buildResult: (finalRecords, options) => ({
        records: finalRecords,
        ...(options?.intentSuperseded ? { intentSuperseded: true } : {}),
        ...(options?.verificationError ? { verificationError: options.verificationError } : {})
      })
    }
  })
}
