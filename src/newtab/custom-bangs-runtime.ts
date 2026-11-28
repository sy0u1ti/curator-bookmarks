import type { NewtabSearchBang } from './search-instant.js'
import {
  areCustomSearchBangRecordsEqual,
  parseBangQueryInput,
  parseStoredCustomSearchBangs,
  toNewtabSearchBangs,
  type CustomBangMutationNotice,
  type CustomBangStorageObservation,
  type CustomSearchBangRecord,
  type LoadCustomSearchBangsResult
} from './custom-bangs.js'

export type CustomBangLoadState = 'loading' | 'ready' | 'error'

export interface CustomBangRuntimeSnapshot {
  trusted: boolean
  needsRevalidation: boolean
  status: CustomBangLoadState
  corrupted: boolean
  error: string
  revision: number
  bangs: NewtabSearchBang[]
  records: CustomSearchBangRecord[]
}

export interface CustomBangRuntimeRequest {
  sessionId: number
  requestId: number
  changeRevision: number
}

export interface CustomBangStorageChangeOutcome {
  changed: boolean
  needsRevalidation: boolean
}

export class CustomBangRuntimeStore {
  private sessionId = 0
  private sessionEpoch = 0
  private requestId = 0
  private changeRevision = 0
  private trusted = false
  private needsRevalidation = false
  private status: CustomBangLoadState = 'loading'
  private corrupted = false
  private error = ''
  private records: CustomSearchBangRecord[] = []
  private bangs: NewtabSearchBang[] = []

  startSession(sessionEpoch = 0): number {
    this.sessionId += 1
    this.sessionEpoch = sessionEpoch
    this.requestId += 1
    this.changeRevision += 1
    this.trusted = false
    this.needsRevalidation = false
    this.status = 'loading'
    this.corrupted = false
    this.error = ''
    this.records = []
    this.bangs = []
    return this.sessionId
  }

  stopSession(): void {
    this.sessionId += 1
    this.sessionEpoch = 0
    this.requestId += 1
    this.changeRevision += 1
    this.trusted = false
    this.needsRevalidation = false
    this.status = 'loading'
    this.corrupted = false
    this.error = ''
    this.records = []
    this.bangs = []
  }

  beginLoad(): CustomBangRuntimeRequest {
    this.requestId += 1
    if (!this.trusted || this.needsRevalidation) {
      this.status = 'loading'
      this.error = ''
    }
    return {
      sessionId: this.sessionId,
      requestId: this.requestId,
      changeRevision: this.changeRevision
    }
  }

  acceptLocalCommit(notice: CustomBangMutationNotice): CustomBangStorageChangeOutcome {
    this.changeRevision += 1
    this.requestId += 1
    if (this.sessionEpoch > 0 && notice.originEpoch !== this.sessionEpoch) {
      this.needsRevalidation = true
      this.status = 'loading'
      this.corrupted = false
      this.error = ''
      return { changed: true, needsRevalidation: true }
    }
    if (notice.kind === 'needs-revalidation') {
      this.needsRevalidation = true
      this.status = 'loading'
      this.corrupted = false
      this.error = ''
      return { changed: true, needsRevalidation: true }
    }
    if (notice.kind === 'post-write-unverified') {
      this.needsRevalidation = true
      this.status = 'error'
      this.corrupted = notice.corrupted
      this.error = notice.error || '已保存，生效规则待核对，请稍后重试。'
      return { changed: true, needsRevalidation: false }
    }
    const nextRecords = notice.records.map((item) => ({ ...item }))
    this.records = nextRecords
    this.bangs = toNewtabSearchBangs(nextRecords)
    this.trusted = true
    this.needsRevalidation = false
    this.status = 'ready'
    this.corrupted = false
    this.error = ''
    return { changed: true, needsRevalidation: false }
  }

  acceptStorageChange(
    rawValue: unknown,
    observation: CustomBangStorageObservation = 'external-change'
  ): CustomBangStorageChangeOutcome {
    if (observation === 'possible-active-write-echo') {
      return { changed: false, needsRevalidation: false }
    }
    this.changeRevision += 1
    this.requestId += 1
    const parsed = parseStoredCustomSearchBangs(rawValue)
    if (!parsed.ok) {
      this.needsRevalidation = true
      this.corrupted = true
      this.error = parsed.error || '自定义快捷搜索数据格式异常，请重试或检查备份。'
      this.status = 'error'
      return { changed: true, needsRevalidation: false }
    }
    if (
      this.trusted &&
      !this.needsRevalidation &&
      !this.corrupted &&
      this.status === 'ready' &&
      areCustomSearchBangRecordsEqual(parsed.records, this.records)
    ) {
      return { changed: false, needsRevalidation: false }
    }
    this.needsRevalidation = true
    this.status = 'loading'
    this.corrupted = false
    this.error = ''
    return { changed: true, needsRevalidation: true }
  }

  commitLoad(token: CustomBangRuntimeRequest, result: LoadCustomSearchBangsResult): boolean {
    if (
      token.sessionId !== this.sessionId ||
      token.requestId !== this.requestId ||
      token.changeRevision !== this.changeRevision
    ) {
      return false
    }
    if (result.ok) {
      this.records = result.records
      this.bangs = toNewtabSearchBangs(result.records)
      this.trusted = true
      this.needsRevalidation = false
      this.status = 'ready'
      this.corrupted = false
      this.error = ''
      return true
    }
    this.error = result.error || '读取自定义快捷搜索失败，请重试。'
    if (result.corrupted) {
      this.needsRevalidation = true
      this.corrupted = true
      this.status = 'error'
      return true
    }
    this.status = this.trusted && !this.needsRevalidation ? 'ready' : 'error'
    return true
  }

  getSnapshot(): CustomBangRuntimeSnapshot {
    return {
      trusted: this.trusted,
      needsRevalidation: this.needsRevalidation,
      status: this.status,
      corrupted: this.corrupted,
      error: this.error,
      revision: this.changeRevision,
      bangs: this.bangs,
      records: this.records
    }
  }
}

export type ManagedBangDecision =
  | { kind: 'not-bang' }
  | { kind: 'unmatched' }
  | { kind: 'navigate'; url: string; key: string; query: string }
  | { kind: 'blocked'; reason: 'loading' | 'error' | 'ambiguous' | 'module-error'; message: string; key: string; query: string }

export function resolveManagedBangSubmission(input: {
  rawQuery: string
  privacyMode: boolean
  snapshot: CustomBangRuntimeSnapshot
  resolveInstant?: (query: string, bangs: readonly NewtabSearchBang[]) => Array<{ kind: string; url?: string; bangKey?: string; query?: string }>
  moduleLoadFailed?: boolean
  forceNewTab?: boolean
 }): ManagedBangDecision {
  const parsed = parseBangQueryInput(input.rawQuery)
  if (!parsed) {
    return { kind: 'not-bang' }
  }
  if (!input.privacyMode && (!input.snapshot.trusted || input.snapshot.needsRevalidation)) {
    return input.snapshot.status === 'error'
      ? {
          kind: 'blocked',
          reason: 'error',
          message: input.snapshot.error || `未能核对自定义快捷搜索，无法安全执行 !${parsed.key}，请重试。`,
          key: parsed.key,
          query: parsed.query
        }
      : {
          kind: 'blocked',
          reason: 'loading',
          message: input.snapshot.needsRevalidation
            ? `正在核对最新的自定义快捷搜索，请稍后再按 Enter 执行 !${parsed.key}。`
            : `正在读取自定义快捷搜索，请稍后再按 Enter 执行 !${parsed.key}。`,
          key: parsed.key,
          query: parsed.query
        }
  }
  const activeBangs = input.privacyMode ? [] : input.snapshot.bangs
  const customMatch = activeBangs.find((bang) => bang.key.toLowerCase() === parsed.key)
  if (customMatch) {
    const url = customMatch.buildUrl(parsed.query)
    if (!url) {
      return {
        kind: 'blocked',
        reason: 'ambiguous',
        message: `请在设置中更新 !${customMatch.key} 的搜索模板，用 {q} 指定关键词位置。`,
        key: parsed.key,
        query: parsed.query
      }
    }
    return { kind: 'navigate', url, key: parsed.key, query: parsed.query }
  }
  if (!input.privacyMode && (input.snapshot.corrupted || input.snapshot.status === 'error')) {
    return {
      kind: 'blocked',
      reason: 'error',
      message: input.snapshot.error || `自定义快捷搜索数据异常，无法安全执行 !${parsed.key}，请重试。`,
      key: parsed.key,
      query: parsed.query
    }
  }
  if (input.moduleLoadFailed) {
    return {
      kind: 'blocked',
      reason: 'module-error',
      message: `快捷搜索模块暂时不可用，无法执行 !${parsed.key}，请重试。`,
      key: parsed.key,
      query: parsed.query
    }
  }
  if (!input.resolveInstant) {
    return {
      kind: 'blocked',
      reason: 'loading',
      message: `正在准备快捷搜索，请稍后再按 Enter 执行 !${parsed.key}。`,
      key: parsed.key,
      query: parsed.query
    }
  }
  const items = input.resolveInstant(input.rawQuery, activeBangs)
  const top = items[0]
  if (top?.kind === 'bang') {
    if (!top.url) {
      return {
        kind: 'blocked',
        reason: 'ambiguous',
        message: `请在设置中更新 !${parsed.key} 的搜索模板，用 {q} 指定关键词位置。`,
        key: parsed.key,
        query: parsed.query
      }
    }
    return { kind: 'navigate', url: top.url, key: parsed.key, query: parsed.query }
  }
  return { kind: 'unmatched' }
}

export type PendingCustomBangIntent =
  | {
      kind: 'upsert'
      key: string
      label: string
      urlTemplate: string
      overwritten: boolean
      mountToken: number
      actionToken: number
      sessionEpoch: number
      draftRevision: number
    }
  | {
      kind: 'delete'
      key: string
      mountToken: number
      actionToken: number
      sessionEpoch: number
      draftRevision: number
    }

export type CustomBangIntentOutcome =
  | { kind: 'success'; tone: 'success'; text: string; clearDraft: boolean; terminal: true }
  | { kind: 'superseded'; tone: 'error'; text: string; clearDraft: false; terminal: true }
  | { kind: 'verifying'; tone: 'neutral'; text: string; clearDraft: false; terminal: false }
  | { kind: 'read-error'; tone: 'error'; text: string; clearDraft: false; terminal: false }

export function evaluateCustomBangIntentOutcome(input: {
  intent: PendingCustomBangIntent
  records: readonly CustomSearchBangRecord[]
  loaded: boolean
  revalidating: boolean
  loadError: string
  unverified: boolean
  intentSuperseded?: boolean
  verificationError?: string
 }): CustomBangIntentOutcome {
  const { intent } = input
  if (input.intentSuperseded) {
    return {
      kind: 'superseded',
      tone: 'error',
      text: '写入已提交，但核对时该规则已变化，未按本次设置生效。',
      clearDraft: false,
      terminal: true
    }
  }
  if (input.revalidating || !input.loaded) {
    return {
      kind: 'verifying',
      tone: 'neutral',
      text: `写入已提交，正在核对 !${intent.key} 是否生效。`,
      clearDraft: false,
      terminal: false
    }
  }
  if (input.loadError) {
    return {
      kind: 'read-error',
      tone: 'error',
      text: `写入已提交，暂时无法核对 !${intent.key}；可重试读取。`,
      clearDraft: false,
      terminal: false
    }
  }
  if (input.unverified || input.verificationError) {
    return {
      kind: 'verifying',
      tone: 'neutral',
      text: `写入已提交，正在核对 !${intent.key} 是否生效。`,
      clearDraft: false,
      terminal: false
    }
  }
  if (intent.kind === 'upsert') {
    const live = input.records.find((item) => item.key === intent.key)
    const matched = Boolean(
      live && live.label === intent.label && live.urlTemplate === intent.urlTemplate
    )
    if (matched) {
      return {
        kind: 'success',
        tone: 'success',
        text: intent.overwritten
          ? `已更新 !${intent.key}（${intent.label}）。`
          : `已添加 !${intent.key}（${intent.label}）。`,
        clearDraft: true,
        terminal: true
      }
    }
    return {
      kind: 'superseded',
      tone: 'error',
      text: '写入已提交，但核对时该规则已变化，未按本次设置生效。',
      clearDraft: false,
      terminal: true
    }
  }
  const deleted = input.records.every((item) => item.key !== intent.key)
  if (deleted) {
    return {
      kind: 'success',
      tone: 'success',
      text: `已删除 !${intent.key}。`,
      clearDraft: false,
      terminal: true
    }
  }
  return {
    kind: 'superseded',
    tone: 'error',
    text: '写入已提交，但核对时该规则已变化，未按本次设置生效。',
    clearDraft: false,
    terminal: true
  }
}
