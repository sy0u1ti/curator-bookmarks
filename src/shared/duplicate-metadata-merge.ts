import { STORAGE_KEYS } from './constants.js'
import {
  BOOKMARK_TAG_ALIASES_LIMIT, BOOKMARK_TAG_FIELD_LIMIT, BOOKMARK_TAG_INDEX_VERSION,
  BOOKMARK_TAG_NOTES_LIMIT, BOOKMARK_TAG_SCHEMA_VERSION, BOOKMARK_TAG_TOPICS_LIMIT,
  buildBookmarkTagDuplicateKey, hasUsefulBookmarkTagData, loadBookmarkTagIndex,
  normalizeBookmarkNotes, normalizeBookmarkTagRecord, normalizeBookmarkTags,
  normalizeBookmarkTagUrl, normalizeTagTextList, saveBookmarkTagIndex,
  type BookmarkTagIndex, type BookmarkTagRecord
} from './bookmark-tags.js'
import { parseBookmarkNotesBlocks, type BookmarkHighlightClip } from './bookmark-highlights.js'
import {
  deleteContentSnapshotFullTexts, estimateTextBytes, readContentSnapshotFullText,
  writeContentSnapshotFullTexts, type ContentFullTextRecord,
  type ContentSnapshotIndex, type ContentSnapshotRecord
} from './content-snapshots.js'
import { applyContentSnapshotRecordsDeltaInRepository, loadContentSnapshotIndexFromRepository } from './repositories/snapshot-repository.js'
import { normalizeCustomIconEntries, prepareCustomIconReferences } from './repositories/custom-icon-repository.js'
import { getLocalStorage, setLocalStorage, withLocalStorageTransaction, type LocalStorageTransaction } from './storage.js'

export interface DuplicateMetadataMergeBookmark { id: string; url: string; title?: string; path?: string }
export interface DuplicateMetadataMergeGroup { keep: DuplicateMetadataMergeBookmark; sources: DuplicateMetadataMergeBookmark[] }
export interface DuplicateMetadataMergeNotesResult { notes: string; changed: boolean; truncatedCount: number }
export interface DuplicateMetadataMergeTagResult { record: BookmarkTagRecord | null; changed: boolean; tagsChanged: boolean; notesChanged: boolean; truncatedNotesCount: number }
export interface DuplicateSourceSnapshotBackup { sourceId: string; record: ContentSnapshotRecord; fullText: string | null }
export interface DuplicateMetadataMergeGroupRollback { keepId: string; sourceIds: string[]; tagChanged: boolean; previousTagRecord: BookmarkTagRecord | null; snapshotChanged: boolean; previousSnapshotRecord: ContentSnapshotRecord | null; previousSnapshotFullText: string | null; migratedSnapshotFullTextRef: string | null; iconChanged: boolean; previousCustomIcon: string | null; sourceSnapshots: DuplicateSourceSnapshotBackup[] }
export interface DuplicateMetadataMergeRollback { groups: DuplicateMetadataMergeGroupRollback[] }
export interface DuplicateMetadataMergeSummary { mergedGroupCount: number; mergedTagGroupCount: number; mergedNotesGroupCount: number; migratedSnapshotCount: number; migratedIconCount: number; truncatedNotesCount: number; truncatedGroupCount: number }
export interface DuplicateMetadataMergeResult { summary: DuplicateMetadataMergeSummary; rollback: DuplicateMetadataMergeRollback; tagIndex: BookmarkTagIndex; snapshotIndex: ContentSnapshotIndex }
export interface RestoredDuplicateSourceMapping { oldBookmarkId: string; newBookmarkId: string; title?: string; url?: string }
export interface RollbackDuplicateMetadataMergeOptions { keepIds?: Iterable<string>; restoredSources?: readonly RestoredDuplicateSourceMapping[]; now?: number }
export interface RollbackDuplicateMetadataMergeResult { tagIndex: BookmarkTagIndex; snapshotIndex: ContentSnapshotIndex; restoredKeepCount: number; restoredSourceSnapshotCount: number }

let snapshotIdSequence = 0
const nextMigratedSnapshotId = (bookmarkId: string, now: number) => `snapshot-${bookmarkId}-${now}-${++snapshotIdSequence}`
const normalizeDedupKey = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase()
const formatClipBlock = (clip: Pick<BookmarkHighlightClip, 'quote' | 'fragmentUrl'>) => {
  const quoted = clip.quote.split('\n').map((line) => `> ${line}`).join('\n')
  return clip.fragmentUrl ? `${quoted}\n${clip.fragmentUrl}` : quoted
}
const splitPlainNoteBlocks = (plainNotes: string) => {
  const cleaned = String(plainNotes ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\t/g, ' ').trim()
  return cleaned ? cleaned.split(/\n[ \t]*\n+/).map((block) => block.trim()).filter(Boolean) : []
}
const areStringArraysEqual = (left?: readonly string[], right?: readonly string[]) => {
  const first = left || []
  const second = right || []
  return first.length === second.length && first.every((value, index) => value === second[index])
}
const loadMetadataStores = (transaction: LocalStorageTransaction) => Promise.all([
  loadBookmarkTagIndex({ transaction }), loadContentSnapshotIndexFromRepository(transaction), getLocalStorage(STORAGE_KEYS.newTabCustomIcons)
])
const readOptionalFullText = (record: ContentSnapshotRecord | null) =>
  record?.fullTextStorage === 'idb' && record.fullTextRef ? readContentSnapshotFullText(record.fullTextRef) : Promise.resolve(null)

export function mergeBookmarkNotesWithDedupe(
  existingNotes: string,
  sourceNotesList: readonly string[],
  limit = BOOKMARK_TAG_NOTES_LIMIT
): DuplicateMetadataMergeNotesResult {
  const baseline = normalizeBookmarkNotes(existingNotes, limit)
  const existingParsed = parseBookmarkNotesBlocks(existingNotes)
  const clips: Array<{ quote: string; fragmentUrl: string; fallbackFragmentUrl: string; fromExisting: boolean }> = []
  const plainBlocks: Array<{ text: string; fromExisting: boolean }> = []
  const plainSeen = new Set<string>()
  const addClip = (clip: BookmarkHighlightClip, fromExisting: boolean) => {
    const quoteKey = normalizeDedupKey(clip.quote)
    if (!quoteKey) return
    const fragmentUrl = String(clip.fragmentUrl || '').trim()
    if (clips.some((entry) => normalizeDedupKey(entry.quote) === quoteKey && entry.fragmentUrl === fragmentUrl)) return
    if (!fragmentUrl && clips.some((entry) => normalizeDedupKey(entry.quote) === quoteKey)) return
    if (fragmentUrl) {
      const upgradeTarget = clips.find((entry) => normalizeDedupKey(entry.quote) === quoteKey && !entry.fragmentUrl)
      if (upgradeTarget) { upgradeTarget.fragmentUrl = fragmentUrl; return }
    }
    clips.push({ quote: clip.quote.trim(), fragmentUrl, fallbackFragmentUrl: fromExisting ? fragmentUrl : '', fromExisting })
  }
  const addPlainBlock = (block: string, fromExisting: boolean) => {
    const key = normalizeDedupKey(block)
    if (!key || plainSeen.has(key)) return
    plainSeen.add(key)
    plainBlocks.push({ text: block, fromExisting })
  }
  for (const clip of existingParsed.clips) addClip(clip, true)
  for (const block of splitPlainNoteBlocks(existingParsed.plainNotes)) addPlainBlock(block, true)
  for (const rawNotes of sourceNotesList) {
    if (!String(rawNotes || '').trim()) continue
    const parsed = parseBookmarkNotesBlocks(rawNotes)
    for (const clip of parsed.clips) addClip(clip, false)
    for (const block of splitPlainNoteBlocks(parsed.plainNotes)) addPlainBlock(block, false)
  }
  const orderedItems: Array<{ text: string; fallback?: string }> = [
    ...clips.filter((clip) => clip.fromExisting).map((clip) => ({
      text: formatClipBlock(clip),
      fallback: clip.fragmentUrl !== clip.fallbackFragmentUrl ? formatClipBlock({ quote: clip.quote, fragmentUrl: clip.fallbackFragmentUrl }) : undefined
    })),
    ...plainBlocks.filter((block) => block.fromExisting).map((block) => ({ text: block.text })),
    ...clips.filter((clip) => !clip.fromExisting).map((clip) => ({ text: formatClipBlock(clip) })),
    ...plainBlocks.filter((block) => !block.fromExisting).map((block) => ({ text: block.text }))
  ].filter((item) => Boolean(item.text))

  let assembled = '', truncatedCount = 0
  for (const item of orderedItems) {
    const candidate = assembled ? `${assembled}\n\n${item.text}` : item.text
    if (candidate.length <= limit) {
      assembled = candidate
    } else if (item.fallback) {
      const fallbackCandidate = assembled ? `${assembled}\n\n${item.fallback}` : item.fallback
      if (fallbackCandidate.length <= limit) assembled = fallbackCandidate
      else if (!assembled) assembled = normalizeBookmarkNotes(item.fallback, limit)
      truncatedCount += 1
    } else {
      if (!assembled) assembled = normalizeBookmarkNotes(item.text, limit)
      truncatedCount += 1
    }
  }
  return { notes: assembled, changed: assembled !== baseline, truncatedCount }
}

export function mergeBookmarkTagRecords(
  keep: DuplicateMetadataMergeBookmark,
  keepRecord: BookmarkTagRecord | null,
  sourceRecords: readonly BookmarkTagRecord[],
  now = Date.now()
): DuplicateMetadataMergeTagResult {
  if (!sourceRecords.length) return { record: keepRecord, changed: false, tagsChanged: false, notesChanged: false, truncatedNotesCount: 0 }
  const keepManualTags = normalizeBookmarkTags(keepRecord?.manualTags)
  const mergedManualTags = normalizeBookmarkTags([...keepManualTags, ...sourceRecords.flatMap((record) => record.manualTags || [])])
  const keepAiTags = normalizeBookmarkTags(keepRecord?.tags)
  const mergedAiTags = normalizeBookmarkTags([...keepAiTags, ...sourceRecords.flatMap((record) => record.tags || [])])
  const mergedTopics = normalizeTagTextList([...(keepRecord?.topics || []), ...sourceRecords.flatMap((record) => record.topics || [])], BOOKMARK_TAG_TOPICS_LIMIT, BOOKMARK_TAG_FIELD_LIMIT)
  const mergedAliases = normalizeTagTextList([...(keepRecord?.aliases || []), ...sourceRecords.flatMap((record) => record.aliases || [])], BOOKMARK_TAG_ALIASES_LIMIT, BOOKMARK_TAG_FIELD_LIMIT)
  const notesMerge = mergeBookmarkNotesWithDedupe(keepRecord?.notes || '', sourceRecords.map((record) => record.notes || ''))
  const aiFallback = sourceRecords.find((record) => record.source !== 'manual' || record.summary || record.tags.length) || sourceRecords[0]
  const mergedSummary = String(keepRecord?.summary || '').trim() || String(sourceRecords.find((record) => String(record.summary || '').trim())?.summary || '').trim()
  const mergedContentType = String(keepRecord?.contentType || '').trim() || String(sourceRecords.find((record) => String(record.contentType || '').trim())?.contentType || '').trim()
  const url = String(keep.url || keepRecord?.url || aiFallback?.url || '').trim()
  const manualTagsChanged = !areStringArraysEqual(keepManualTags, mergedManualTags)
  const tagsChanged = manualTagsChanged || !areStringArraysEqual(keepAiTags, mergedAiTags)
  const otherChanged = !areStringArraysEqual(keepRecord?.topics, mergedTopics) || !areStringArraysEqual(keepRecord?.aliases, mergedAliases)
    || mergedSummary !== String(keepRecord?.summary || '').trim() || mergedContentType !== String(keepRecord?.contentType || '').trim()
  if (!tagsChanged && !notesMerge.changed && !otherChanged) {
    return { record: keepRecord, changed: false, tagsChanged: false, notesChanged: false, truncatedNotesCount: notesMerge.truncatedCount }
  }
  const draft: Record<string, unknown> = {
    schemaVersion: BOOKMARK_TAG_SCHEMA_VERSION, bookmarkId: keep.id, url,
    normalizedUrl: normalizeBookmarkTagUrl(url), duplicateKey: buildBookmarkTagDuplicateKey(url),
    title: keep.title || keepRecord?.title || aiFallback?.title || '', path: keep.path || keepRecord?.path || aiFallback?.path || '',
    summary: mergedSummary, contentType: mergedContentType, topics: mergedTopics, tags: mergedAiTags, aliases: mergedAliases,
    confidence: keepRecord?.confidence || aiFallback?.confidence || 0,
    source: keepRecord?.source && keepRecord.source !== 'manual' ? keepRecord.source : (aiFallback?.source || keepRecord?.source || 'manual'),
    model: keepRecord?.model || aiFallback?.model || '',
    extraction: keepRecord?.extraction?.status ? keepRecord.extraction : (aiFallback?.extraction || { status: '', source: '', warnings: [] }),
    generatedAt: keepRecord?.generatedAt || aiFallback?.generatedAt || now, updatedAt: now
  }
  if (mergedManualTags.length) { draft.manualTags = mergedManualTags; draft.manualUpdatedAt = manualTagsChanged ? now : (keepRecord?.manualUpdatedAt || now) }
  if (notesMerge.notes) { draft.notes = notesMerge.notes; draft.notesUpdatedAt = notesMerge.changed ? now : (keepRecord?.notesUpdatedAt || now) }
  const normalized = normalizeBookmarkTagRecord(draft)
  if (!hasUsefulBookmarkTagData(normalized)) return { record: keepRecord, changed: false, tagsChanged: false, notesChanged: false, truncatedNotesCount: notesMerge.truncatedCount }
  return { record: normalized, changed: true, tagsChanged, notesChanged: notesMerge.changed, truncatedNotesCount: notesMerge.truncatedCount }
}

export function isValidContentSnapshotRecord(record: ContentSnapshotRecord | null | undefined): record is ContentSnapshotRecord {
  if (!record || !record.snapshotId || !record.bookmarkId) return false
  const hasLocalBody = record.hasFullText && record.fullTextStorage === 'local' && Boolean(String(record.fullText || '').trim())
  const hasIdbBody = record.hasFullText && record.fullTextStorage === 'idb' && Boolean(String(record.fullTextRef || '').trim())
  return Boolean(String(record.summary || '').trim() || hasLocalBody || hasIdbBody || (Array.isArray(record.headings) && record.headings.length > 0))
}

function buildReboundSnapshot(
  sourceRecord: ContentSnapshotRecord,
  target: { id: string; url?: string; title?: string },
  sourceFullText: string | null,
  now: number
): { record: ContentSnapshotRecord; fullTextRecord: ContentFullTextRecord | null } {
  const newSnapshotId = nextMigratedSnapshotId(target.id, now)
  const base: ContentSnapshotRecord = { ...structuredClone(sourceRecord), snapshotId: newSnapshotId, bookmarkId: target.id, url: target.url || sourceRecord.url, title: target.title || sourceRecord.title }
  if (sourceRecord.fullTextStorage !== 'idb') return { record: base, fullTextRecord: null }
  const text = String(sourceFullText || '').trim()
  if (!text) return { record: { ...base, hasFullText: false, fullTextBytes: 0, fullTextStorage: 'none', fullText: undefined, fullTextRef: undefined }, fullTextRecord: null }
  const bytes = estimateTextBytes(text)
  return {
    record: { ...base, hasFullText: true, fullTextBytes: bytes, fullTextStorage: 'idb', fullText: undefined, fullTextRef: newSnapshotId },
    fullTextRecord: { snapshotId: newSnapshotId, bookmarkId: target.id, text, bytes, savedAt: now }
  }
}

export function formatDuplicateMetadataMergeNotice(summary: DuplicateMetadataMergeSummary): string {
  const parts: string[] = []
  if (summary.mergedGroupCount > 0) {
    const assets = [
      summary.mergedTagGroupCount > 0 ? '标签' : '', summary.mergedNotesGroupCount > 0 ? '笔记/摘录' : '',
      summary.migratedSnapshotCount > 0 ? '本地快照' : '', summary.migratedIconCount > 0 ? '自定义图标' : ''
    ].filter(Boolean)
    if (assets.length) parts.push(`已将${assets.join('、')}合并至保留书签。`)
  }
  if (summary.truncatedNotesCount > 0) {
    parts.push(`因超出 ${BOOKMARK_TAG_NOTES_LIMIT} 字上限，${summary.truncatedNotesCount} 条笔记/摘录未能合入，可撤销后手动整理。`)
  }
  return parts.join('')
}

function normalizeMergeGroups(groups: readonly DuplicateMetadataMergeGroup[]): DuplicateMetadataMergeGroup[] {
  const mergedByKeepId = new Map<string, DuplicateMetadataMergeGroup>()
  for (const group of groups || []) {
    const keepId = String(group?.keep?.id || '').trim()
    if (!keepId) continue
    const sources = (group.sources || [])
      .map((item) => ({ id: String(item?.id || '').trim(), url: String(item?.url || '').trim(), title: String(item?.title || ''), path: String(item?.path || '') }))
      .filter((item) => item.id && item.id !== keepId)
    if (!sources.length) continue
    const existing = mergedByKeepId.get(keepId)
    if (!existing) {
      mergedByKeepId.set(keepId, { keep: { id: keepId, url: String(group.keep.url || '').trim(), title: String(group.keep.title || ''), path: String(group.keep.path || '') }, sources })
    } else {
      const seen = new Set(existing.sources.map((item) => item.id))
      for (const source of sources) if (!seen.has(source.id)) { seen.add(source.id); existing.sources.push(source) }
    }
  }
  return [...mergedByKeepId.values()]
}

export async function mergeDuplicateBookmarksMetadata(
  groups: readonly DuplicateMetadataMergeGroup[],
  { now = Date.now() }: { now?: number } = {}
): Promise<DuplicateMetadataMergeResult> {
  const normalizedGroups = normalizeMergeGroups(groups)
  const summary: DuplicateMetadataMergeSummary = { mergedGroupCount: 0, mergedTagGroupCount: 0, mergedNotesGroupCount: 0, migratedSnapshotCount: 0, migratedIconCount: 0, truncatedNotesCount: 0, truncatedGroupCount: 0 }
  return withLocalStorageTransaction(async (transaction) => {
    const [currentTagIndex, currentSnapshotIndex, storedIcons] = await loadMetadataStores(transaction)
    if (!normalizedGroups.length) return { summary, rollback: { groups: [] }, tagIndex: currentTagIndex, snapshotIndex: currentSnapshotIndex }
    const currentIcons = normalizeCustomIconEntries(storedIcons[STORAGE_KEYS.newTabCustomIcons])
    const nextTagRecords: Record<string, BookmarkTagRecord> = { ...currentTagIndex.records }
    const snapshotUpserts: ContentSnapshotRecord[] = []
    const newFullTextRecords: ContentFullTextRecord[] = []
    const pendingIcons: Record<string, string> = {}
    const rollbackGroups: DuplicateMetadataMergeGroupRollback[] = []
    let anyTagChanged = false

    for (const group of normalizedGroups) {
      const keepId = group.keep.id
      const sourceIds = group.sources.map((item) => item.id)
      const keepTagRecord = currentTagIndex.records[keepId] || null
      const sourceTagRecords = sourceIds.map((id) => currentTagIndex.records[id]).filter((record): record is BookmarkTagRecord => Boolean(record))
      const tagMerge = mergeBookmarkTagRecords(group.keep, keepTagRecord, sourceTagRecords, now)
      if (tagMerge.changed && tagMerge.record) { nextTagRecords[keepId] = tagMerge.record; anyTagChanged = true }
      if (tagMerge.truncatedNotesCount > 0) { summary.truncatedNotesCount += tagMerge.truncatedNotesCount; summary.truncatedGroupCount += 1 }

      const keepSnapshot = currentSnapshotIndex.records[keepId] || null
      const keepSnapshotFullText = await readOptionalFullText(keepSnapshot)
      const sourceSnapshots: DuplicateSourceSnapshotBackup[] = []
      for (const sourceId of sourceIds) {
        const sourceRecord = currentSnapshotIndex.records[sourceId] || null
        if (isValidContentSnapshotRecord(sourceRecord)) {
          sourceSnapshots.push({ sourceId, record: structuredClone(sourceRecord), fullText: await readOptionalFullText(sourceRecord) })
        }
      }
      let snapshotChanged = false, migratedSnapshotFullTextRef: string | null = null
      if (!isValidContentSnapshotRecord(keepSnapshot) && sourceSnapshots.length) {
        const bestSource = [...sourceSnapshots].sort((left, right) =>
          Number(right.record.hasFullText) - Number(left.record.hasFullText) || (Number(right.record.fullTextBytes) || 0) - (Number(left.record.fullTextBytes) || 0) || (Number(right.record.extractedAt) || 0) - (Number(left.record.extractedAt) || 0)
        )[0]
        const rebound = buildReboundSnapshot(bestSource.record, group.keep, bestSource.fullText, now)
        if (isValidContentSnapshotRecord(rebound.record)) {
          snapshotUpserts.push(rebound.record)
          if (rebound.fullTextRecord) { newFullTextRecords.push(rebound.fullTextRecord); migratedSnapshotFullTextRef = rebound.fullTextRecord.snapshotId }
          snapshotChanged = true
        }
      }
      const previousCustomIcon = currentIcons[keepId] || null
      const sourceIcon = previousCustomIcon ? undefined : sourceIds.map((id) => currentIcons[id]).find((icon): icon is string => Boolean(icon))
      const iconChanged = Boolean(sourceIcon)
      if (sourceIcon) pendingIcons[keepId] = sourceIcon
      if (tagMerge.changed || snapshotChanged || iconChanged) summary.mergedGroupCount += 1
      if (tagMerge.tagsChanged) summary.mergedTagGroupCount += 1
      if (tagMerge.notesChanged) summary.mergedNotesGroupCount += 1
      if (snapshotChanged) summary.migratedSnapshotCount += 1
      if (iconChanged) summary.migratedIconCount += 1
      if (tagMerge.changed || snapshotChanged || iconChanged || sourceSnapshots.length) {
        rollbackGroups.push({
          keepId, sourceIds, tagChanged: tagMerge.changed, previousTagRecord: keepTagRecord ? structuredClone(keepTagRecord) : null,
          snapshotChanged, previousSnapshotRecord: keepSnapshot ? structuredClone(keepSnapshot) : null,
          previousSnapshotFullText: keepSnapshotFullText, migratedSnapshotFullTextRef, iconChanged, previousCustomIcon, sourceSnapshots
        })
      }
    }

    const preparedIcons = Object.keys(pendingIcons).length ? await prepareCustomIconReferences(pendingIcons) : {}
    const anyIconChanged = Object.keys(preparedIcons).length > 0
    const nextIcons = anyIconChanged ? { ...currentIcons, ...preparedIcons } : currentIcons
    let committedTagIndex = currentTagIndex, committedSnapshotIndex = currentSnapshotIndex, writtenFullTextRefs: string[] = []
    let tagsCommitted = false, snapshotsCommitted = false, iconsCommitted = false
    try {
      if (newFullTextRecords.length) { await writeContentSnapshotFullTexts(newFullTextRecords); writtenFullTextRefs = newFullTextRecords.map((record) => record.snapshotId) }
      if (anyTagChanged) { committedTagIndex = await saveBookmarkTagIndex({ version: BOOKMARK_TAG_INDEX_VERSION, updatedAt: now, records: nextTagRecords }, { transaction, updatedAt: now }); tagsCommitted = true }
      if (snapshotUpserts.length) { committedSnapshotIndex = await applyContentSnapshotRecordsDeltaInRepository(currentSnapshotIndex, { upserts: snapshotUpserts, updatedAt: now }, transaction); snapshotsCommitted = true }
      if (anyIconChanged) { await setLocalStorage({ [STORAGE_KEYS.newTabCustomIcons]: nextIcons }, { transaction }); iconsCommitted = true }
    } catch (error) {
      if (iconsCommitted) await setLocalStorage({ [STORAGE_KEYS.newTabCustomIcons]: currentIcons }, { transaction }).catch((err) => console.warn('[Curator] 重复书签自定义图标合并回滚失败', err))
      if (snapshotsCommitted) {
        const revertUpserts = rollbackGroups.flatMap((group) => (group.snapshotChanged && group.previousSnapshotRecord ? [group.previousSnapshotRecord] : []))
        const revertDeletedIds = rollbackGroups.flatMap((group) => (group.snapshotChanged && !group.previousSnapshotRecord ? [group.keepId] : []))
        await applyContentSnapshotRecordsDeltaInRepository(committedSnapshotIndex, { upserts: revertUpserts, deletedIds: revertDeletedIds, updatedAt: now }, transaction).catch((err) => console.warn('[Curator] 重复书签快照合并回滚失败', err))
      }
      if (tagsCommitted) await saveBookmarkTagIndex(currentTagIndex, { transaction, updatedAt: currentTagIndex.updatedAt || now }).catch((err) => console.warn('[Curator] 重复书签标签合并回滚失败', err))
      if (writtenFullTextRefs.length) await deleteContentSnapshotFullTexts(writtenFullTextRefs).catch((err) => console.warn('[Curator] 重复书签快照正文清理失败', err))
      throw error
    }
    return { summary, rollback: { groups: rollbackGroups }, tagIndex: committedTagIndex, snapshotIndex: committedSnapshotIndex }
  })
}

export async function rollbackDuplicateMetadataMerge(
  rollback: DuplicateMetadataMergeRollback | null | undefined,
  options: RollbackDuplicateMetadataMergeOptions = {}
): Promise<RollbackDuplicateMetadataMergeResult> {
  const now = options.now ?? Date.now()
  const keepIdFilter = options.keepIds ? new Set(Array.from(options.keepIds, (id) => String(id || '').trim()).filter(Boolean)) : null
  const restoredSourceMap = new Map<string, RestoredDuplicateSourceMapping>()
  for (const mapping of options.restoredSources || []) {
    const oldId = String(mapping?.oldBookmarkId || '').trim()
    const newId = String(mapping?.newBookmarkId || '').trim()
    if (oldId && newId) restoredSourceMap.set(oldId, { ...mapping, oldBookmarkId: oldId, newBookmarkId: newId })
  }
  return withLocalStorageTransaction(async (transaction) => {
    const [currentTagIndex, currentSnapshotIndex, storedIcons] = await loadMetadataStores(transaction)
    const allGroups = Array.isArray(rollback?.groups) ? rollback.groups : []
    if (!allGroups.length) return { tagIndex: currentTagIndex, snapshotIndex: currentSnapshotIndex, restoredKeepCount: 0, restoredSourceSnapshotCount: 0 }
    const nextTagRecords: Record<string, BookmarkTagRecord> = { ...currentTagIndex.records }
    const nextIcons = normalizeCustomIconEntries(storedIcons[STORAGE_KEYS.newTabCustomIcons])
    const snapshotUpserts: ContentSnapshotRecord[] = []
    const snapshotDeletedIds: string[] = []
    const fullTextUpserts: ContentFullTextRecord[] = []
    const obsoleteFullTextRefs: string[] = []
    const pendingIcons: Record<string, string> = {}
    let anyTagChanged = false, anyIconChanged = false, restoredKeepCount = 0, restoredSourceSnapshotCount = 0

    for (const group of allGroups) {
      if (!keepIdFilter || keepIdFilter.has(group.keepId)) {
        let keepTouched = false
        if (group.tagChanged) {
          if (group.previousTagRecord) nextTagRecords[group.keepId] = structuredClone(group.previousTagRecord)
          else delete nextTagRecords[group.keepId]
          anyTagChanged = true; keepTouched = true
        }
        if (group.snapshotChanged) {
          if (group.previousSnapshotRecord) {
            const restoredKeepSnapshot = structuredClone(group.previousSnapshotRecord)
            snapshotUpserts.push(restoredKeepSnapshot)
            if (restoredKeepSnapshot.fullTextStorage === 'idb' && restoredKeepSnapshot.fullTextRef && group.previousSnapshotFullText) {
              fullTextUpserts.push({ snapshotId: restoredKeepSnapshot.fullTextRef, bookmarkId: group.keepId, text: group.previousSnapshotFullText, bytes: estimateTextBytes(group.previousSnapshotFullText), savedAt: now })
            }
          } else snapshotDeletedIds.push(group.keepId)
          if (group.migratedSnapshotFullTextRef) obsoleteFullTextRefs.push(group.migratedSnapshotFullTextRef)
          keepTouched = true
        }
        if (group.iconChanged) {
          if (group.previousCustomIcon) pendingIcons[group.keepId] = group.previousCustomIcon
          else delete nextIcons[group.keepId]
          anyIconChanged = true; keepTouched = true
        }
        if (keepTouched) restoredKeepCount += 1
      }
      for (const sourceSnapshot of group.sourceSnapshots || []) {
        const restoredMapping = restoredSourceMap.get(sourceSnapshot.sourceId)
        if (!restoredMapping) continue
        const rebound = buildReboundSnapshot(sourceSnapshot.record, { id: restoredMapping.newBookmarkId, url: restoredMapping.url || sourceSnapshot.record.url, title: restoredMapping.title || sourceSnapshot.record.title }, sourceSnapshot.fullText, now)
        if (isValidContentSnapshotRecord(rebound.record)) {
          snapshotUpserts.push(rebound.record)
          if (rebound.fullTextRecord) fullTextUpserts.push(rebound.fullTextRecord)
          restoredSourceSnapshotCount += 1
        }
      }
    }
    if (Object.keys(pendingIcons).length) Object.assign(nextIcons, await prepareCustomIconReferences(pendingIcons))
    let committedTagIndex = currentTagIndex, committedSnapshotIndex = currentSnapshotIndex
    if (fullTextUpserts.length) await writeContentSnapshotFullTexts(fullTextUpserts)
    if (anyTagChanged) committedTagIndex = await saveBookmarkTagIndex({ version: BOOKMARK_TAG_INDEX_VERSION, updatedAt: now, records: nextTagRecords }, { transaction, updatedAt: now })
    if (snapshotUpserts.length || snapshotDeletedIds.length) committedSnapshotIndex = await applyContentSnapshotRecordsDeltaInRepository(currentSnapshotIndex, { upserts: snapshotUpserts, deletedIds: snapshotDeletedIds, updatedAt: now }, transaction)
    if (anyIconChanged) await setLocalStorage({ [STORAGE_KEYS.newTabCustomIcons]: nextIcons }, { transaction })
    if (obsoleteFullTextRefs.length) {
      const retainedRefs = new Set(Object.values(committedSnapshotIndex.records).flatMap((record) => (record.fullTextStorage === 'idb' && record.fullTextRef ? [record.fullTextRef] : [])))
      const removableRefs = obsoleteFullTextRefs.filter((ref) => !retainedRefs.has(ref))
      if (removableRefs.length) await deleteContentSnapshotFullTexts(removableRefs).catch((err) => console.warn('[Curator] 重复书签回滚后旧快照正文清理失败', err))
    }
    return { tagIndex: committedTagIndex, snapshotIndex: committedSnapshotIndex, restoredKeepCount, restoredSourceSnapshotCount }
  })
}
