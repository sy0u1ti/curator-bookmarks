import {
  assertBookmarkTagIndexWithinQuota,
  BOOKMARK_TAG_FIELD_LIMIT,
  BOOKMARK_TAG_INDEX_VERSION,
  BOOKMARK_TAG_TAGS_LIMIT,
  BOOKMARK_TAG_TAG_TEXT_LIMIT,
  BOOKMARK_TAG_TOPICS_LIMIT,
  buildBookmarkTagDuplicateKey,
  createEmptyBookmarkTagIndex,
  getEffectiveBookmarkTags,
  hasUsefulBookmarkTagData,
  normalizeBookmarkTagIndex,
  normalizeBookmarkTagRecord,
  normalizeBookmarkTags,
  normalizeBookmarkTagUrl,
  normalizeTagTextList,
  saveBookmarkTagIndex,
  type BookmarkTagIndex,
  type BookmarkTagRecord
} from './bookmark-tags.js'
import { updateBookmarkTagIndexInRepository } from './repositories/tag-repository.js'

const COMPOUND_TAG_DELIMITER_PATTERN = /[/|,，、;；\r\n]/
const ASCII_TEXT_PATTERN = /^[\x00-\x7F\s]+$/
const MAX_ASCII_TAG_WORDS = 3
const TAG_SEARCH_QUOTE_PATTERN = /[\s，。！？；、"'“‘]/
const TAG_SEARCH_QUOTE_DELIMITERS: ReadonlyArray<{ open: string; close: string }> = [
  { open: '"', close: '"' },
  { open: "'", close: "'" },
  { open: '“', close: '”' },
  { open: '‘', close: '’' }
]

export interface ManagedTagValidationResult {
  valid: boolean
  normalizedTag: string
  error: string | null
}

export interface TagInventoryItem {
  tag: string
  totalCount: number
  manualCount: number
  aiCount: number
  bookmarkIds: string[]
}

export interface TagMutationUndoEntry {
  before: BookmarkTagRecord | null
  afterUpdatedAt: number
}

export interface TagMutationUndoPatch {
  records: Record<string, TagMutationUndoEntry>
}

export interface TagMutationUndoResult {
  index: BookmarkTagIndex
  restoredCount: number
  skippedCount: number
  restoredBookmarkIds: string[]
}

export interface BookmarkTagUrlSyncInput {
  bookmarkId: string
  url: string
}

export interface BookmarkTagUrlSyncResult {
  index: BookmarkTagIndex
  updatedCount: number
  updatedBookmarkIds: string[]
}

export interface TagRenamePlan {
  nextIndex: BookmarkTagIndex
  affectedBookmarkIds: string[]
  mergedIntoExisting: boolean
  normalizedSource: string
  normalizedTarget: string
}

export interface TagMergePlan {
  nextIndex: BookmarkTagIndex
  affectedBookmarkIds: string[]
  mergedIntoExisting: boolean
  normalizedSources: string[]
  normalizedTarget: string
}

export interface TagDeletePlan {
  nextIndex: BookmarkTagIndex
  affectedBookmarkIds: string[]
  normalizedTag: string
}

export interface TagMutationExecutionResult {
  previousIndex: BookmarkTagIndex
  nextIndex: BookmarkTagIndex
  affectedCount: number
  affectedBookmarkIds: string[]
  undoPatch: TagMutationUndoPatch
}

export interface TagRenameExecutionResult extends TagMutationExecutionResult {
  mergedIntoExisting: boolean
  normalizedSource: string
  normalizedTarget: string
}

export interface TagMergeExecutionResult extends TagMutationExecutionResult {
  mergedIntoExisting: boolean
  normalizedSources: string[]
  normalizedTarget: string
}

export interface TagDeleteExecutionResult extends TagMutationExecutionResult {
  normalizedTag: string
}

export interface TagMutationOptions {
  now?: number
}

interface InventoryAccumulator {
  tag: string
  hasManualLabel: boolean
  manualCount: number
  aiCount: number
  bookmarkIds: Set<string>
}

export function validateManagedTargetTag(rawTag: unknown): ManagedTagValidationResult {
  const rawText = typeof rawTag === 'string' ? rawTag : String(rawTag ?? '')
  if (!rawText.trim()) {
    return {
      valid: false,
      normalizedTag: '',
      error: '请输入有效的目标标签名称。'
    }
  }

  if (COMPOUND_TAG_DELIMITER_PATTERN.test(rawText)) {
    return {
      valid: false,
      normalizedTag: '',
      error: '目标标签不能包含分隔符（/、|、,、，、；、换行），请输入单个标签名。'
    }
  }

  const collapsed = rawText
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^#+/, '')
    .trim()
  if (!collapsed) {
    return {
      valid: false,
      normalizedTag: '',
      error: '请输入有效的目标标签名称。'
    }
  }

  if (collapsed.length > BOOKMARK_TAG_TAG_TEXT_LIMIT) {
    return {
      valid: false,
      normalizedTag: '',
      error: `目标标签长度不能超过 ${BOOKMARK_TAG_TAG_TEXT_LIMIT} 个字符。`
    }
  }

  const asciiWords = collapsed.split(/\s+/).filter(Boolean)
  if (ASCII_TEXT_PATTERN.test(collapsed) && asciiWords.length > MAX_ASCII_TAG_WORDS) {
    return {
      valid: false,
      normalizedTag: '',
      error: `英文标签最多支持 ${MAX_ASCII_TAG_WORDS} 个词，请简化后再试。`
    }
  }

  const normalizedList = normalizeBookmarkTags([collapsed], 2)
  if (normalizedList.length === 0) {
    return {
      valid: false,
      normalizedTag: '',
      error: '标签名称无效（不能使用“未分类”“网页”等泛称或长句描述）。'
    }
  }
  if (normalizedList.length > 1) {
    return {
      valid: false,
      normalizedTag: '',
      error: '目标标签会被拆分为多个标签，请输入单个简洁的标签名。'
    }
  }

  return {
    valid: true,
    normalizedTag: normalizedList[0],
    error: null
  }
}

export function normalizeManagedTag(rawTag: unknown): string {
  return validateManagedTargetTag(rawTag).normalizedTag
}

export function buildTagSearchQuery(tag: string): string {
  const trimmedTag = String(tag ?? '').trim()
  if (!trimmedTag) {
    return ''
  }
  if (!TAG_SEARCH_QUOTE_PATTERN.test(trimmedTag)) {
    return `tag:${trimmedTag}`
  }
  for (const delimiter of TAG_SEARCH_QUOTE_DELIMITERS) {
    if (!trimmedTag.includes(delimiter.close)) {
      return `tag:${delimiter.open}${trimmedTag}${delimiter.close}`
    }
  }
  return `tag:"${trimmedTag.replace(/"/g, '')}"`
}

export function cloneBookmarkTagIndex(index: BookmarkTagIndex | null | undefined): BookmarkTagIndex {
  const normalized = normalizeBookmarkTagIndex(index)
  const clonedRecords: Record<string, BookmarkTagRecord> = {}
  for (const [recordKey, record] of Object.entries(normalized.records)) {
    clonedRecords[recordKey] = cloneBookmarkTagRecord(record)
  }
  return {
    version: BOOKMARK_TAG_INDEX_VERSION,
    updatedAt: normalized.updatedAt,
    records: clonedRecords
  }
}

export function buildTagInventory(
  index: BookmarkTagIndex | null | undefined,
  existingBookmarkIds?: Set<string>
): TagInventoryItem[] {
  if (!index?.records) {
    return []
  }

  const statsByKey = new Map<string, InventoryAccumulator>()

  for (const [recordKey, record] of Object.entries(index.records)) {
    if (!record) {
      continue
    }
    const bookmarkId = String(record.bookmarkId || recordKey).trim()
    if (!bookmarkId) {
      continue
    }
    if (existingBookmarkIds && !existingBookmarkIds.has(bookmarkId)) {
      continue
    }

    const manualTags = normalizeBookmarkTags(record.manualTags)
    const isManualEffective = manualTags.length > 0
    const effectiveTags = isManualEffective ? manualTags : getEffectiveBookmarkTags(record)

    const seenTagKeys = new Set<string>()
    for (const cleanedTag of effectiveTags) {
      const lowerKey = cleanedTag.toLowerCase()
      if (!cleanedTag || seenTagKeys.has(lowerKey)) {
        continue
      }
      seenTagKeys.add(lowerKey)
      const existing = statsByKey.get(lowerKey)
      if (existing) {
        if (isManualEffective) {
          if (!existing.hasManualLabel) {
            existing.tag = cleanedTag
            existing.hasManualLabel = true
          }
          existing.manualCount += 1
        } else {
          existing.aiCount += 1
        }
        existing.bookmarkIds.add(bookmarkId)
      } else {
        statsByKey.set(lowerKey, {
          tag: cleanedTag,
          hasManualLabel: isManualEffective,
          manualCount: isManualEffective ? 1 : 0,
          aiCount: isManualEffective ? 0 : 1,
          bookmarkIds: new Set([bookmarkId])
        })
      }
    }
  }

  return [...statsByKey.values()]
    .map((entry) => ({
      tag: entry.tag,
      totalCount: entry.bookmarkIds.size,
      manualCount: entry.manualCount,
      aiCount: entry.aiCount,
      bookmarkIds: [...entry.bookmarkIds].sort((leftId, rightId) => leftId.localeCompare(rightId))
    }))
    .sort((leftItem, rightItem) => {
      if (rightItem.totalCount !== leftItem.totalCount) {
        return rightItem.totalCount - leftItem.totalCount
      }
      return leftItem.tag.localeCompare(rightItem.tag, 'zh-Hans-CN')
    })
}

export function planTagRename(
  index: BookmarkTagIndex,
  sourceTag: string,
  targetTag: string,
  now = Date.now()
): TagRenamePlan {
  const normalizedSource = resolveSourceTagInIndex(index, sourceTag)
  const normalizedTarget = normalizeManagedTag(targetTag)

  if (!normalizedSource || !normalizedTarget || normalizedSource === normalizedTarget) {
    return {
      nextIndex: cloneBookmarkTagIndex(index),
      affectedBookmarkIds: [],
      mergedIntoExisting: false,
      normalizedSource,
      normalizedTarget
    }
  }

  const sourceKey = normalizedSource.toLowerCase()
  const targetKey = normalizedTarget.toLowerCase()
  const targetAlreadyExists = sourceKey !== targetKey && hasTagKeyInIndex(index, targetKey)
  const applied = applyTagReplacementPlan(index, new Set([sourceKey]), normalizedTarget, now)

  return {
    nextIndex: applied.nextIndex,
    affectedBookmarkIds: applied.affectedBookmarkIds,
    mergedIntoExisting: applied.affectedBookmarkIds.length > 0 && targetAlreadyExists,
    normalizedSource,
    normalizedTarget
  }
}

export function planTagMerge(
  index: BookmarkTagIndex,
  sourceTags: string[],
  targetTag: string,
  now = Date.now()
): TagMergePlan {
  const normalizedTarget = normalizeManagedTag(targetTag)
  const seenSourceKeys = new Set<string>()
  const normalizedSources: string[] = []

  for (const rawSource of Array.isArray(sourceTags) ? sourceTags : []) {
    const resolvedSource = resolveSourceTagInIndex(index, rawSource)
    if (!resolvedSource || resolvedSource === normalizedTarget) {
      continue
    }
    const lowerKey = resolvedSource.toLowerCase()
    if (seenSourceKeys.has(lowerKey)) {
      continue
    }
    seenSourceKeys.add(lowerKey)
    normalizedSources.push(resolvedSource)
  }

  if (!normalizedTarget || normalizedSources.length === 0) {
    return {
      nextIndex: cloneBookmarkTagIndex(index),
      affectedBookmarkIds: [],
      mergedIntoExisting: false,
      normalizedSources,
      normalizedTarget
    }
  }

  const targetKey = normalizedTarget.toLowerCase()
  const targetAlreadyExists = hasTagKeyInIndex(index, targetKey)
  const applied = applyTagReplacementPlan(index, seenSourceKeys, normalizedTarget, now)

  return {
    nextIndex: applied.nextIndex,
    affectedBookmarkIds: applied.affectedBookmarkIds,
    mergedIntoExisting: applied.affectedBookmarkIds.length > 0 && targetAlreadyExists,
    normalizedSources,
    normalizedTarget
  }
}

export function planTagDelete(
  index: BookmarkTagIndex,
  tagToDelete: string,
  now = Date.now()
): TagDeletePlan {
  const normalizedTag = resolveSourceTagInIndex(index, tagToDelete)
  if (!normalizedTag) {
    return {
      nextIndex: cloneBookmarkTagIndex(index),
      affectedBookmarkIds: [],
      normalizedTag: ''
    }
  }

  const deleteKey = normalizedTag.toLowerCase()
  const nextRecords: Record<string, BookmarkTagRecord> = {}
  const affectedBookmarkIds: string[] = []

  for (const [recordKey, record] of Object.entries(index.records || {})) {
    if (!record) {
      continue
    }

    const originalManualTags = Array.isArray(record.manualTags) ? record.manualTags : undefined
    const nextManualTags = originalManualTags
      ? originalManualTags.filter((tag) => tag.toLowerCase() !== deleteKey)
      : undefined
    const manualChanged = Boolean(
      originalManualTags && nextManualTags && nextManualTags.length !== originalManualTags.length
    )

    const originalTags = Array.isArray(record.tags) ? record.tags : []
    const nextTags = originalTags.filter((tag) => tag.toLowerCase() !== deleteKey)
    const tagsChanged = nextTags.length !== originalTags.length

    const originalTopics = Array.isArray(record.topics) ? record.topics : []
    const nextTopics = originalTopics.filter((topic) => topic.toLowerCase() !== deleteKey)
    const topicsChanged = nextTopics.length !== originalTopics.length

    if (!manualChanged && !tagsChanged && !topicsChanged) {
      nextRecords[recordKey] = cloneBookmarkTagRecord(record)
      continue
    }

    const draftRecord: Record<string, unknown> = {
      ...cloneBookmarkTagRecord(record),
      tags: nextTags,
      topics: nextTopics,
      updatedAt: now
    }

    if (originalManualTags !== undefined) {
      if (nextManualTags && nextManualTags.length > 0) {
        draftRecord.manualTags = nextManualTags
        draftRecord.manualUpdatedAt = manualChanged ? now : record.manualUpdatedAt
      } else {
        delete draftRecord.manualTags
        delete draftRecord.manualUpdatedAt
      }
    }

    const normalizedRecord = normalizeBookmarkTagRecord(draftRecord)
    affectedBookmarkIds.push(record.bookmarkId || recordKey)
    if (hasUsefulBookmarkTagData(normalizedRecord)) {
      nextRecords[recordKey] = normalizedRecord
    }
  }

  return {
    nextIndex: {
      version: BOOKMARK_TAG_INDEX_VERSION,
      updatedAt: affectedBookmarkIds.length > 0 ? now : index.updatedAt,
      records: nextRecords
    },
    affectedBookmarkIds,
    normalizedTag
  }
}

export async function applyTagIndexMutation(
  nextIndex: BookmarkTagIndex,
  options: TagMutationOptions = {}
): Promise<BookmarkTagIndex> {
  const updatedAt = options.now ?? (nextIndex.updatedAt || Date.now())
  return saveBookmarkTagIndex(nextIndex, { updatedAt })
}

export async function restoreTagIndexMutation(
  previousIndex: BookmarkTagIndex,
  options: TagMutationOptions = {}
): Promise<BookmarkTagIndex> {
  const snapshot = cloneBookmarkTagIndex(previousIndex)
  return updateBookmarkTagIndexInRepository((current) => {
    const nextUpdatedAt = computeMonotonicTagUpdatedAt(current, options.now)
    const restoredRecords: Record<string, BookmarkTagRecord> = {}
    for (const [recordKey, record] of Object.entries(snapshot.records)) {
      const normalizedRecord = normalizeBookmarkTagRecord({
        ...cloneBookmarkTagRecord(record),
        updatedAt: nextUpdatedAt
      })
      if (normalizedRecord) {
        restoredRecords[recordKey] = normalizedRecord
      }
    }
    const nextIndex: BookmarkTagIndex = {
      version: BOOKMARK_TAG_INDEX_VERSION,
      updatedAt: nextUpdatedAt,
      records: restoredRecords
    }
    assertBookmarkTagIndexWithinQuota(nextIndex)
    return nextIndex
  })
}

export async function undoTagMutationPatch(
  patch: TagMutationUndoPatch,
  options: TagMutationOptions = {}
): Promise<TagMutationUndoResult> {
  const patchEntries = Object.entries(patch?.records || {})
  let skippedCount = 0
  let restoredBookmarkIds: string[] = []

  const savedIndex = await updateBookmarkTagIndexInRepository((current) => {
    skippedCount = 0
    restoredBookmarkIds = []
    if (patchEntries.length === 0) {
      return current
    }

    const nextUpdatedAt = computeMonotonicTagUpdatedAt(current, options.now)
    const nextRecords: Record<string, BookmarkTagRecord> = {}
    for (const [recordKey, record] of Object.entries(current.records || {})) {
      nextRecords[recordKey] = cloneBookmarkTagRecord(record)
    }

    for (const [bookmarkId, entry] of patchEntries) {
      const liveRecord = current.records[bookmarkId]
      const liveUpdatedAt = liveRecord ? Number(liveRecord.updatedAt) || 0 : 0
      if (liveUpdatedAt !== entry.afterUpdatedAt) {
        skippedCount += 1
        continue
      }

      if (entry.before === null) {
        delete nextRecords[bookmarkId]
        restoredBookmarkIds.push(bookmarkId)
        continue
      }

      const restoredRecord = normalizeBookmarkTagRecord({
        ...cloneBookmarkTagRecord(entry.before),
        updatedAt: nextUpdatedAt
      })
      if (!restoredRecord) {
        skippedCount += 1
        continue
      }
      nextRecords[bookmarkId] = restoredRecord
      restoredBookmarkIds.push(bookmarkId)
    }

    if (restoredBookmarkIds.length === 0) {
      return current
    }

    const nextIndex: BookmarkTagIndex = {
      version: BOOKMARK_TAG_INDEX_VERSION,
      updatedAt: nextUpdatedAt,
      records: nextRecords
    }
    assertBookmarkTagIndexWithinQuota(nextIndex)
    return nextIndex
  })

  return {
    index: savedIndex,
    restoredCount: restoredBookmarkIds.length,
    skippedCount,
    restoredBookmarkIds
  }
}

export async function syncBookmarkTagRecordUrls(
  updates: ReadonlyArray<BookmarkTagUrlSyncInput>,
  options: TagMutationOptions = {}
): Promise<BookmarkTagUrlSyncResult> {
  const urlByBookmarkId = new Map<string, string>()
  for (const item of Array.isArray(updates) ? updates : []) {
    const bookmarkId = String(item?.bookmarkId ?? '').trim()
    const nextUrl = String(item?.url ?? '').trim()
    if (!bookmarkId || !nextUrl) {
      continue
    }
    urlByBookmarkId.set(bookmarkId, nextUrl)
  }

  if (urlByBookmarkId.size === 0 || !hasTagStorageSupport()) {
    return {
      index: createEmptyBookmarkTagIndex(0),
      updatedCount: 0,
      updatedBookmarkIds: []
    }
  }

  let updatedBookmarkIds: string[] = []

  const savedIndex = await updateBookmarkTagIndexInRepository((current) => {
    updatedBookmarkIds = []
    const nextUpdatedAt = computeMonotonicTagUpdatedAt(current, options.now)
    const nextRecords: Record<string, BookmarkTagRecord> = {}
    for (const [recordKey, record] of Object.entries(current.records || {})) {
      nextRecords[recordKey] = cloneBookmarkTagRecord(record)
    }

    for (const [bookmarkId, nextUrl] of urlByBookmarkId.entries()) {
      const existingRecord = current.records[bookmarkId]
      if (!existingRecord) {
        continue
      }
      const nextNormalizedUrl = normalizeBookmarkTagUrl(nextUrl)
      const nextDuplicateKey = buildBookmarkTagDuplicateKey(nextUrl)
      if (
        existingRecord.url === nextUrl &&
        existingRecord.normalizedUrl === nextNormalizedUrl &&
        existingRecord.duplicateKey === nextDuplicateKey
      ) {
        continue
      }
      const updatedRecord = normalizeBookmarkTagRecord({
        ...cloneBookmarkTagRecord(existingRecord),
        url: nextUrl,
        normalizedUrl: nextNormalizedUrl,
        duplicateKey: nextDuplicateKey,
        updatedAt: nextUpdatedAt
      })
      if (!updatedRecord) {
        continue
      }
      nextRecords[bookmarkId] = updatedRecord
      updatedBookmarkIds.push(bookmarkId)
    }

    if (updatedBookmarkIds.length === 0) {
      return current
    }

    const nextIndex: BookmarkTagIndex = {
      version: BOOKMARK_TAG_INDEX_VERSION,
      updatedAt: nextUpdatedAt,
      records: nextRecords
    }
    assertBookmarkTagIndexWithinQuota(nextIndex)
    return nextIndex
  })

  return {
    index: savedIndex,
    updatedCount: updatedBookmarkIds.length,
    updatedBookmarkIds
  }
}

export async function renameTagAcrossLibrary(
  sourceTag: string,
  targetTag: string,
  options: TagMutationOptions = {}
): Promise<TagRenameExecutionResult> {
  const targetValidation = validateManagedTargetTag(targetTag)
  if (!targetValidation.valid) {
    throw new Error(targetValidation.error ?? '目标标签名称无效。')
  }

  let capturedPreviousIndex = createEmptyBookmarkTagIndex(0)
  let capturedPlan: TagRenamePlan | null = null
  let capturedUndoPatch: TagMutationUndoPatch = { records: {} }

  const savedIndex = await updateBookmarkTagIndexInRepository((current) => {
    const nextUpdatedAt = computeMonotonicTagUpdatedAt(current, options.now)
    capturedPreviousIndex = cloneBookmarkTagIndex(current)
    const plan = planTagRename(current, sourceTag, targetValidation.normalizedTag, nextUpdatedAt)
    capturedPlan = plan

    if (plan.affectedBookmarkIds.length === 0) {
      capturedUndoPatch = { records: {} }
      return current
    }

    assertBookmarkTagIndexWithinQuota(plan.nextIndex)
    capturedUndoPatch = buildScopedUndoPatch(current, plan.nextIndex, plan.affectedBookmarkIds)
    return plan.nextIndex
  })

  const resolvedPlan = capturedPlan ?? {
    nextIndex: savedIndex,
    affectedBookmarkIds: [],
    mergedIntoExisting: false,
    normalizedSource: '',
    normalizedTarget: targetValidation.normalizedTag
  }

  return {
    previousIndex: capturedPreviousIndex,
    nextIndex: savedIndex,
    affectedCount: resolvedPlan.affectedBookmarkIds.length,
    affectedBookmarkIds: resolvedPlan.affectedBookmarkIds,
    undoPatch: capturedUndoPatch,
    mergedIntoExisting: resolvedPlan.mergedIntoExisting,
    normalizedSource: resolvedPlan.normalizedSource,
    normalizedTarget: resolvedPlan.normalizedTarget
  }
}

export async function mergeTagsAcrossLibrary(
  sourceTags: string[],
  targetTag: string,
  options: TagMutationOptions = {}
): Promise<TagMergeExecutionResult> {
  const targetValidation = validateManagedTargetTag(targetTag)
  if (!targetValidation.valid) {
    throw new Error(targetValidation.error ?? '目标标签名称无效。')
  }

  let capturedPreviousIndex = createEmptyBookmarkTagIndex(0)
  let capturedPlan: TagMergePlan | null = null
  let capturedUndoPatch: TagMutationUndoPatch = { records: {} }

  const savedIndex = await updateBookmarkTagIndexInRepository((current) => {
    const nextUpdatedAt = computeMonotonicTagUpdatedAt(current, options.now)
    capturedPreviousIndex = cloneBookmarkTagIndex(current)
    const plan = planTagMerge(current, sourceTags, targetValidation.normalizedTag, nextUpdatedAt)
    capturedPlan = plan

    if (plan.affectedBookmarkIds.length === 0) {
      capturedUndoPatch = { records: {} }
      return current
    }

    assertBookmarkTagIndexWithinQuota(plan.nextIndex)
    capturedUndoPatch = buildScopedUndoPatch(current, plan.nextIndex, plan.affectedBookmarkIds)
    return plan.nextIndex
  })

  const resolvedPlan = capturedPlan ?? {
    nextIndex: savedIndex,
    affectedBookmarkIds: [],
    mergedIntoExisting: false,
    normalizedSources: [],
    normalizedTarget: targetValidation.normalizedTag
  }

  return {
    previousIndex: capturedPreviousIndex,
    nextIndex: savedIndex,
    affectedCount: resolvedPlan.affectedBookmarkIds.length,
    affectedBookmarkIds: resolvedPlan.affectedBookmarkIds,
    undoPatch: capturedUndoPatch,
    mergedIntoExisting: resolvedPlan.mergedIntoExisting,
    normalizedSources: resolvedPlan.normalizedSources,
    normalizedTarget: resolvedPlan.normalizedTarget
  }
}

export async function deleteTagAcrossLibrary(
  tagToDelete: string,
  options: TagMutationOptions = {}
): Promise<TagDeleteExecutionResult> {
  let capturedPreviousIndex = createEmptyBookmarkTagIndex(0)
  let capturedPlan: TagDeletePlan | null = null
  let capturedUndoPatch: TagMutationUndoPatch = { records: {} }

  const savedIndex = await updateBookmarkTagIndexInRepository((current) => {
    const nextUpdatedAt = computeMonotonicTagUpdatedAt(current, options.now)
    capturedPreviousIndex = cloneBookmarkTagIndex(current)
    const plan = planTagDelete(current, tagToDelete, nextUpdatedAt)
    capturedPlan = plan

    if (plan.affectedBookmarkIds.length === 0) {
      capturedUndoPatch = { records: {} }
      return current
    }

    assertBookmarkTagIndexWithinQuota(plan.nextIndex)
    capturedUndoPatch = buildScopedUndoPatch(current, plan.nextIndex, plan.affectedBookmarkIds)
    return plan.nextIndex
  })

  const resolvedPlan = capturedPlan ?? {
    nextIndex: savedIndex,
    affectedBookmarkIds: [],
    normalizedTag: ''
  }

  return {
    previousIndex: capturedPreviousIndex,
    nextIndex: savedIndex,
    affectedCount: resolvedPlan.affectedBookmarkIds.length,
    affectedBookmarkIds: resolvedPlan.affectedBookmarkIds,
    undoPatch: capturedUndoPatch,
    normalizedTag: resolvedPlan.normalizedTag
  }
}

function computeMonotonicTagUpdatedAt(
  index: BookmarkTagIndex,
  requestedNow?: number
): number {
  let highestTimestamp = Number(index.updatedAt) || 0
  for (const record of Object.values(index.records || {})) {
    const recordUpdatedAt = Number(record?.updatedAt) || 0
    if (recordUpdatedAt > highestTimestamp) {
      highestTimestamp = recordUpdatedAt
    }
  }
  const candidateNow =
    typeof requestedNow === 'number' && Number.isFinite(requestedNow)
      ? requestedNow
      : Date.now()
  return Math.max(candidateNow, highestTimestamp + 1)
}

function buildScopedUndoPatch(
  beforeIndex: BookmarkTagIndex,
  afterIndex: BookmarkTagIndex,
  affectedBookmarkIds: readonly string[]
): TagMutationUndoPatch {
  const records: Record<string, TagMutationUndoEntry> = {}
  for (const bookmarkId of affectedBookmarkIds) {
    const beforeRecord = beforeIndex.records[bookmarkId]
    const afterRecord = afterIndex.records[bookmarkId]
    records[bookmarkId] = {
      before: beforeRecord ? cloneBookmarkTagRecord(beforeRecord) : null,
      afterUpdatedAt: afterRecord ? Number(afterRecord.updatedAt) || 0 : 0
    }
  }
  return { records }
}

function hasTagStorageSupport(): boolean {
  const globalRecord = globalThis as {
    chrome?: { storage?: { local?: { get?: unknown; set?: unknown } } }
    indexedDB?: unknown
  }
  const hasLocalStorage = Boolean(
    typeof globalRecord.chrome?.storage?.local?.get === 'function' &&
      typeof globalRecord.chrome?.storage?.local?.set === 'function'
  )
  return hasLocalStorage || typeof globalRecord.indexedDB !== 'undefined'
}

function applyTagReplacementPlan(
  index: BookmarkTagIndex,
  sourceKeySet: ReadonlySet<string>,
  normalizedTarget: string,
  now: number
): { nextIndex: BookmarkTagIndex; affectedBookmarkIds: string[] } {
  const nextRecords: Record<string, BookmarkTagRecord> = {}
  const affectedBookmarkIds: string[] = []

  for (const [recordKey, record] of Object.entries(index.records || {})) {
    if (!record) {
      continue
    }

    const originalManualTags = Array.isArray(record.manualTags) ? record.manualTags : undefined
    const manualResult = originalManualTags
      ? replaceInTagList(originalManualTags, sourceKeySet, normalizedTarget, 'tag')
      : { nextList: undefined, changed: false }

    const tagsResult = replaceInTagList(
      Array.isArray(record.tags) ? record.tags : [],
      sourceKeySet,
      normalizedTarget,
      'tag'
    )

    const topicsResult = replaceInTagList(
      Array.isArray(record.topics) ? record.topics : [],
      sourceKeySet,
      normalizedTarget,
      'topic'
    )

    if (!manualResult.changed && !tagsResult.changed && !topicsResult.changed) {
      nextRecords[recordKey] = cloneBookmarkTagRecord(record)
      continue
    }

    const draftRecord: Record<string, unknown> = {
      ...cloneBookmarkTagRecord(record),
      tags: tagsResult.nextList,
      topics: topicsResult.nextList,
      updatedAt: now
    }

    if (originalManualTags !== undefined && manualResult.nextList) {
      draftRecord.manualTags = manualResult.nextList
      draftRecord.manualUpdatedAt = manualResult.changed ? now : record.manualUpdatedAt
    }

    const normalizedRecord = normalizeBookmarkTagRecord(draftRecord)
    if (normalizedRecord) {
      nextRecords[recordKey] = normalizedRecord
      affectedBookmarkIds.push(record.bookmarkId || recordKey)
    }
  }

  return {
    nextIndex: {
      version: BOOKMARK_TAG_INDEX_VERSION,
      updatedAt: affectedBookmarkIds.length > 0 ? now : index.updatedAt,
      records: nextRecords
    },
    affectedBookmarkIds
  }
}

function replaceInTagList(
  list: readonly string[],
  sourceKeySet: ReadonlySet<string>,
  normalizedTarget: string,
  kind: 'tag' | 'topic'
): { nextList: string[]; changed: boolean } {
  let matchedAny = false
  const mapped: string[] = []
  const targetKey = normalizedTarget.toLowerCase()

  for (const item of list) {
    const lowerItem = item.toLowerCase()
    if (sourceKeySet.has(lowerItem)) {
      matchedAny = true
      mapped.push(normalizedTarget)
    } else {
      mapped.push(item)
    }
  }

  if (!matchedAny) {
    return { nextList: [...list], changed: false }
  }

  const deduped = dedupeReplacingTargetCasing(mapped, normalizedTarget, targetKey)
  const normalizedList =
    kind === 'tag'
      ? normalizeBookmarkTags(deduped, BOOKMARK_TAG_TAGS_LIMIT)
      : normalizeTagTextList(deduped, BOOKMARK_TAG_TOPICS_LIMIT, BOOKMARK_TAG_FIELD_LIMIT)

  return {
    nextList: normalizedList,
    changed: !areListsEqual(list, normalizedList)
  }
}

function dedupeReplacingTargetCasing(
  items: readonly string[],
  normalizedTarget: string,
  targetKey: string
): string[] {
  const seenKeys = new Set<string>()
  const output: string[] = []

  for (const item of items) {
    const lowerKey = item.toLowerCase()
    if (seenKeys.has(lowerKey)) {
      continue
    }
    seenKeys.add(lowerKey)
    output.push(lowerKey === targetKey ? normalizedTarget : item)
  }

  return output
}

function resolveSourceTagInIndex(index: BookmarkTagIndex, rawSource: string): string {
  const trimmedSource = String(rawSource ?? '').trim().replace(/\s+/g, ' ')
  if (trimmedSource && hasTagKeyInIndex(index, trimmedSource.toLowerCase())) {
    return trimmedSource
  }
  return normalizeManagedTag(rawSource)
}

function hasTagKeyInIndex(index: BookmarkTagIndex, targetKey: string): boolean {
  if (!targetKey || !index?.records) {
    return false
  }
  for (const record of Object.values(index.records)) {
    if (!record) {
      continue
    }
    if (record.manualTags?.some((tag) => tag.toLowerCase() === targetKey)) {
      return true
    }
    if (record.tags?.some((tag) => tag.toLowerCase() === targetKey)) {
      return true
    }
    if (record.topics?.some((topic) => topic.toLowerCase() === targetKey)) {
      return true
    }
  }
  return false
}

function cloneBookmarkTagRecord(record: BookmarkTagRecord): BookmarkTagRecord {
  return {
    ...record,
    topics: [...(record.topics || [])],
    tags: [...(record.tags || [])],
    aliases: [...(record.aliases || [])],
    ...(record.manualTags ? { manualTags: [...record.manualTags] } : {}),
    extraction: {
      status: record.extraction?.status ?? '',
      source: record.extraction?.source ?? '',
      warnings: [...(record.extraction?.warnings || [])]
    }
  }
}

function areListsEqual(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false
    }
  }
  return true
}
