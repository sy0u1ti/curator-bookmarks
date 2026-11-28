import { BOOKMARKS_BAR_ID, STORAGE_KEYS } from './constants.js'
import { confirmedRecycleView, recycleReplacementIds } from './dormant-recycle-journal.js'
import { getBookmarkTree } from './bookmarks-api.js'
import { extractBookmarkData } from './bookmark-tree.js'
import {
  loadBookmarkTagIndexReadOnly,
  mergeBookmarkTagImport,
  type BookmarkTagIndex,
  type BookmarkTagRestoreScope
} from './bookmark-tags.js'
import { classifyBookmarkTagErrorReason } from './repositories/tag-repository.js'
import { getLocalStorage } from './storage.js'
import { buildDuplicateKey } from './text.js'
import {
  buildBackupReferences,
  NEWTAB_BACKUP_FIELDS,
  normalizeNewTabBackup,
  remapNewTabBackup
} from './backup-newtab.js'
import { BACKUP_PREFERENCE_FIELDS, buildBackupPreferencesPayload } from './backup-preferences.js'
import { remapRecentTargetFolderIds } from './backup-restore-sync.js'
import { remapRecoveryCollections } from './recovery-references.js'
import { normalizeRssCacheState, normalizeRssFeedsState, RSS_CACHE_STORAGE_KEY } from './rss-feed.js'
import type { BackupRestoreMode, CuratorBackupFileV1 } from './backup.js'

export interface BackupRestoreModeSummary {
  expectedRecycleIds?: string[]
  mode: BackupRestoreMode; label: string; description: string; willReplace: string; willPreserve: string
}

export interface LocalRestoreBaseline {
  expectedRecycleIds?: string[]
  recycleEntries: number; ignoreRules: number; redirectEntries: number; aiRejectedEntries: number
  hasPopupPreferences: boolean; routingRules: number; recentTargetFolderCount: number
  generalOpenBookmarksInNewTab: boolean; hasCustomGeneralVisual: boolean; hasCustomFolderVisual: boolean; hasCustomClockVisual: boolean
  privacyMode: boolean; selectedFolderCount: number; frequentHiddenHostsCount: number; frequentViewMode: 'top' | 'unbookmarked'
  clockWorldClocksCount: number; weatherEnabled: boolean; hasWeatherCity: boolean; searchEnabled: boolean
  customIconCount: number; customBangsCount: number; calculatorHistoryCount: number; customQuotesCount: number
  wallpaperFavoritesCount: number; worldClockCitiesCount: number; hasNotes: boolean
  rssFeedsCount: number; rssCacheFeedIds: string[]; reminderCount: number; readLaterCount: number
  spacesCount: number; workspaceListCount: number; workspacePinnedCount: number; hasActiveWorkspaceId: boolean; snippetsCount: number
  focusCount: number; focusMinutes: number; breakMinutes: number; focusTimerRunning: boolean
  countdownCount: number; countdownShowProgressBars: boolean; habitsCount: number
  activityPinnedCount: number; activityRecordCount: number
  tagIndex: BookmarkTagIndex | null; tagIndexErrorReason: string | null
}

interface AutoTagRestoreImpact {
  fallbackToAllCurrent: boolean; verified: boolean; clearedRecordCount: number
  clearedNotesCount: number; unverifiedReason: string | null
}

const DEFAULT_FOCUS_MINUTES = 25
const DEFAULT_BREAK_MINUTES = 5
const TAG_READ_FAILURE_LABELS: Record<string, string> = {
  'tag-repository:read-indexeddb': '标签主库读取失败',
  'tag-repository:indexeddb-unavailable': '标签主库不可用',
  'tag-repository:indexeddb-missing-metadata': '标签主库缺少已迁移记录',
  'tag-repository:indexeddb-incomplete': '标签主库记录不完整',
  'tag-repository:marker-conflict': '标签主库与本地标记不一致',
  'tag-repository:local-corrupt': '本地标签副本校验失败',
  'tag-repository:read-local-fallback': '本地标签状态读取失败'
}

const PURE_NEWTAB_VISUAL_FIELDS = [
  'backgroundSettings', 'wallpaperDaily', 'glassSettings', 'iconSettings', 'moduleSettings'
] as const
const GENERAL_VISUAL_KEYS = [
  'hideSettingsTrigger', 'showQuickAccess', 'showSourceNavigation',
  'showFrequentBookmarks', 'showRecentBookmarks', 'density'
] as const
const CLOCK_VISUAL_KEYS = ['use24Hour', 'showSeconds', 'showGreeting', 'showLunar', 'greetingName'] as const
const FOLDER_VISUAL_KEYS = ['hideFolderNames', 'browseMode'] as const
const SIMULATED_RESTORE_ROOT_TITLE = '__curator_preview_unconfirmed_restore_root__'

const ALL_NEWTAB_FIELD_COUNT = Object.keys(NEWTAB_BACKUP_FIELDS).length
const ALL_PREFERENCE_FIELD_COUNT = Object.keys(BACKUP_PREFERENCE_FIELDS).length

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const hasOwnKey = (obj: unknown, key: string): boolean =>
  Boolean(obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key))
const countObjectItems = (value: unknown, key: string): number => asArray(asObject(value)[key]).length
const countRedirectEntries = (raw: unknown): number => asArray(asObject(raw).results).length
const countIgnoreRules = (raw: unknown): number => {
  const src = asObject(raw)
  return asArray(src.bookmarks).length + asArray(src.domains).length + asArray(src.folders).length
}
const countWorkspacePinnedItems = (value: unknown): number =>
  asArray(asObject(value).workspaces).reduce<number>((sum, item) => sum + asArray(asObject(item).pinnedIds).length, 0)
const countActivityRecords = (value: unknown): number => {
  const raw = asObject(value)
  const inline = Object.keys(asObject(raw.records)).length
  return raw.migratedTo === 'indexedDB' ? Math.max(inline, Number(raw.recordCount || 0)) : inline
}
const buildChildFolderPath = (parentPath: string, title: unknown): string => {
  const seg = String(title || '').trim()
  return seg ? (parentPath ? `${parentPath} / ${seg}` : seg) : parentPath
}
const buildBookmarkInstanceKey = (url: string, path: string): string =>
  `${buildDuplicateKey(url)}\n${String(path || '').replace(/\s*\/\s*/g, ' / ').replace(/\s+/g, ' ').trim()}`

function extractBackupBookmarkNodes(tree: chrome.bookmarks.BookmarkTreeNode[] | undefined): chrome.bookmarks.BookmarkTreeNode[] {
  if (!Array.isArray(tree)) return []
  const output: chrome.bookmarks.BookmarkTreeNode[] = []
  const visit = (node: chrome.bookmarks.BookmarkTreeNode) => {
    output.push(node)
    for (const child of node.children || []) visit(child)
  }
  tree.forEach(visit)
  return output
}

function nodeHasMissingBookmark(
  node: chrome.bookmarks.BookmarkTreeNode,
  knownInstances: Set<string>,
  folderPath: string
): boolean {
  if (node.url) return !knownInstances.has(buildBookmarkInstanceKey(node.url, folderPath))
  const nextFolderPath = buildChildFolderPath(folderPath, node.title)
  return (node.children || []).some((child) => nodeHasMissingBookmark(child, knownInstances, nextFolderPath))
}

function cloneTreeWithRestoreFolder(
  currentTree: chrome.bookmarks.BookmarkTreeNode[],
  restoreChildren: chrome.bookmarks.BookmarkTreeNode[]
): chrome.bookmarks.BookmarkTreeNode[] {
  // Unmatchable placeholder title ensures path-based fallbacks match real journaled restore behavior.
  const restoreFolder: chrome.bookmarks.BookmarkTreeNode = {
    id: '__sim_restore_root',
    parentId: BOOKMARKS_BAR_ID,
    title: SIMULATED_RESTORE_ROOT_TITLE,
    syncing: false,
    children: restoreChildren
  }
  let attached = false
  const cloneNode = (node: chrome.bookmarks.BookmarkTreeNode): chrome.bookmarks.BookmarkTreeNode => {
    const children = node.children ? node.children.map(cloneNode) : undefined
    if (String(node.id) === BOOKMARKS_BAR_ID) {
      attached = true
      return { ...node, children: [...(children || []), restoreFolder] }
    }
    return children ? { ...node, children } : { ...node }
  }
  const cloned = currentTree.map(cloneNode)
  if (!attached && cloned[0]) {
    cloned[0] = { ...cloned[0], children: [...(cloned[0].children || []), restoreFolder] }
  }
  return cloned
}

function simulateMissingBookmarkCopies(
  backupTree: chrome.bookmarks.BookmarkTreeNode[],
  currentTree: chrome.bookmarks.BookmarkTreeNode[]
): { copiedCount: number; copiedIds: Map<string, string>; postCopyTree: chrome.bookmarks.BookmarkTreeNode[] } {
  const currentData = extractBookmarkData(currentTree[0])
  const knownInstances = new Set(
    currentData.bookmarks.map((bookmark) => buildBookmarkInstanceKey(bookmark.url, bookmark.path || ''))
  )
  const copiedIds = new Map<string, string>()
  let copiedCount = 0
  let folderSeq = 0

  const visitNodes = (
    nodes: chrome.bookmarks.BookmarkTreeNode[],
    parentId: string,
    folderPath: string
  ): chrome.bookmarks.BookmarkTreeNode[] => {
    const created: chrome.bookmarks.BookmarkTreeNode[] = []
    for (const node of nodes) {
      if (node.url) {
        const instanceKey = buildBookmarkInstanceKey(node.url, folderPath)
        if (knownInstances.has(instanceKey)) continue
        knownInstances.add(instanceKey)
        copiedCount += 1
        const simId = `__sim_bm_${copiedCount}`
        copiedIds.set(String(node.id), simId)
        created.push({ id: simId, parentId, title: node.title || node.url, url: node.url, syncing: false })
        continue
      }
      const nextFolderPath = buildChildFolderPath(folderPath, node.title)
      const children = node.children || []
      if (!children.some((child) => nodeHasMissingBookmark(child, knownInstances, nextFolderPath))) continue
      folderSeq += 1
      const simFolderId = `__sim_folder_${folderSeq}`
      copiedIds.set(String(node.id), simFolderId)
      const folderChildren = visitNodes(children, simFolderId, nextFolderPath)
      created.push({ id: simFolderId, parentId, title: node.title || '未命名文件夹', syncing: false, children: folderChildren })
    }
    return created
  }

  const rootChildren = backupTree.flatMap((node) => node.children || [])
  const simulatedChildren = visitNodes(rootChildren, '__sim_restore_root', '')
  const postCopyTree = copiedCount > 0 ? cloneTreeWithRestoreFolder(currentTree, simulatedChildren) : currentTree
  return { copiedCount, copiedIds, postCopyTree }
}

const clampPositiveInt = (value: unknown, fallback: number, min: number, max: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value))) : fallback

function formatSafeTagReadFailureReason(error: unknown): string {
  const code = classifyBookmarkTagErrorReason(error)
  const label = TAG_READ_FAILURE_LABELS[code] || '本地标签状态不可读'
  const rawDetail = error && typeof error === 'object' && typeof (error as { detailReason?: unknown }).detailReason === 'string'
    ? (error as { detailReason: string }).detailReason.trim()
    : ''
  const safeDetail = rawDetail ? classifyBookmarkTagErrorReason({ name: rawDetail }, { fallback: '' }) : ''
  return safeDetail ? `${label}（${safeDetail}）` : label
}

function simulateAutoTagRestoreImpact(
  backup: CuratorBackupFileV1,
  targetTree: chrome.bookmarks.BookmarkTreeNode[],
  copiedIds: Map<string, string>,
  localTagIndex: BookmarkTagIndex | null,
  unverifiedReason: string | null = null
): AutoTagRestoreImpact {
  const targetData = extractBookmarkData(targetTree[0])
  const backupBookmarks = extractBackupBookmarkNodes(backup.chromeBookmarks?.tree)
    .filter((node) => typeof node.url === 'string' && node.url.trim().length > 0)
  const fallbackToAllCurrent = backupBookmarks.length === 0
  const bookmarkIds = new Set<string>()
  const duplicateKeys = new Set<string>()
  if (!fallbackToAllCurrent) {
    for (const node of backupBookmarks) {
      const nodeId = String(node.id || '').trim()
      if (nodeId) {
        bookmarkIds.add(nodeId)
        const copiedId = copiedIds.get(nodeId)
        if (copiedId) bookmarkIds.add(copiedId)
      }
      const dupKey = buildDuplicateKey(node.url)
      if (dupKey) duplicateKeys.add(dupKey)
    }
  } else {
    for (const bookmark of targetData.bookmarks) {
      const id = String(bookmark.id || '').trim()
      if (id) bookmarkIds.add(id)
      const dupKey = buildDuplicateKey(bookmark.url)
      if (dupKey) duplicateKeys.add(dupKey)
    }
  }
  if (!localTagIndex) {
    return { fallbackToAllCurrent, verified: false, clearedRecordCount: 0, clearedNotesCount: 0, unverifiedReason: unverifiedReason || '无法读取本地标签状态' }
  }
  const restoreScope: BookmarkTagRestoreScope = { bookmarkIds, duplicateKeys }
  const rawRecords = Object.values(backup.storage.bookmarkTagIndex.records).map((record) => {
    const restoredId = copiedIds.get(record.bookmarkId)
    const restoredBookmark = restoredId ? targetData.bookmarkMap.get(restoredId) : null
    if (!restoredBookmark || buildDuplicateKey(restoredBookmark.url) !== buildDuplicateKey(record.url)) return record
    return { ...record, bookmarkId: restoredBookmark.id, path: restoredBookmark.path || '' }
  })
  const simulated = mergeBookmarkTagImport(localTagIndex, { records: rawRecords }, targetData.bookmarks, {
    strategy: 'restore',
    restoreScope
  })
  let clearedRecordCount = 0
  let clearedNotesCount = 0
  for (const [id, existing] of Object.entries(localTagIndex.records)) {
    const next = simulated.index.records[id]
    if (!next) {
      if ((existing.tags?.length || 0) > 0 || (existing.manualTags?.length || 0) > 0 || Boolean(existing.notes)) {
        clearedRecordCount += 1
      }
    } else if (existing.notes && !next.notes) {
      clearedNotesCount += 1
    }
  }
  return { fallbackToAllCurrent, verified: true, clearedRecordCount, clearedNotesCount, unverifiedReason: null }
}

export async function readLocalRestoreBaseline(
  options: { includeTagIndex?: boolean; recycleScope?: 'confirm' | 'preserve' } = {}
): Promise<LocalRestoreBaseline> {
  const keys = [
    ...(options.recycleScope === 'preserve' ? [] : [STORAGE_KEYS.recycleBin, STORAGE_KEYS.dormantRecycleJournal]),
    STORAGE_KEYS.ignoreRules, STORAGE_KEYS.redirectCache,
    STORAGE_KEYS.aiRejectedSuggestions, STORAGE_KEYS.popupPreferences,
    BACKUP_PREFERENCE_FIELDS.routingRules, BACKUP_PREFERENCE_FIELDS.recentTargetFolderIds,
    NEWTAB_BACKUP_FIELDS.generalSettings,
    NEWTAB_BACKUP_FIELDS.privacyMode, NEWTAB_BACKUP_FIELDS.folderSettings,
    NEWTAB_BACKUP_FIELDS.frequentSitesPrefs, NEWTAB_BACKUP_FIELDS.clockPrefs,
    NEWTAB_BACKUP_FIELDS.weatherPrefs, NEWTAB_BACKUP_FIELDS.searchSettings,
    NEWTAB_BACKUP_FIELDS.customIcons, NEWTAB_BACKUP_FIELDS.customBangs,
    NEWTAB_BACKUP_FIELDS.calculatorState, NEWTAB_BACKUP_FIELDS.quoteState,
    NEWTAB_BACKUP_FIELDS.wallpaperFavorites, NEWTAB_BACKUP_FIELDS.worldClock,
    NEWTAB_BACKUP_FIELDS.notes, NEWTAB_BACKUP_FIELDS.rssFeeds, RSS_CACHE_STORAGE_KEY,
    NEWTAB_BACKUP_FIELDS.bookmarkReminders, NEWTAB_BACKUP_FIELDS.readLaterQueue,
    NEWTAB_BACKUP_FIELDS.spaces, NEWTAB_BACKUP_FIELDS.workspaceSettings,
    NEWTAB_BACKUP_FIELDS.snippetsState, NEWTAB_BACKUP_FIELDS.focus,
    NEWTAB_BACKUP_FIELDS.countdown, NEWTAB_BACKUP_FIELDS.habits,
    NEWTAB_BACKUP_FIELDS.activity
  ]
  const stored = await getLocalStorage(keys, { requireSnapshot: true })
  let tagIndex: BookmarkTagIndex | null = null
  let tagIndexErrorReason: string | null = null
  if (options.includeTagIndex) {
    try {
      tagIndex = await loadBookmarkTagIndexReadOnly()
    } catch (error) {
      tagIndexErrorReason = formatSafeTagReadFailureReason(error)
      const errorCode = error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : ''
      if (!errorCode.startsWith('tag-repository:')) {
        console.warn('[Curator] 恢复预览读取本地标签状态失败', {
          stage: 'backup-restore-summary:read-local-tags',
          reason: classifyBookmarkTagErrorReason(error)
        })
      }
    }
  }
  const localGeneral = asObject(stored[NEWTAB_BACKUP_FIELDS.generalSettings])
  const localFolder = asObject(stored[NEWTAB_BACKUP_FIELDS.folderSettings])
  const localClock = asObject(stored[NEWTAB_BACKUP_FIELDS.clockPrefs])
  const localFrequent = asObject(stored[NEWTAB_BACKUP_FIELDS.frequentSitesPrefs])
  const localWorkspace = asObject(stored[NEWTAB_BACKUP_FIELDS.workspaceSettings])
  const localNotes = asObject(stored[NEWTAB_BACKUP_FIELDS.notes])
  const localWeather = asObject(stored[NEWTAB_BACKUP_FIELDS.weatherPrefs])
  const localSearch = asObject(stored[NEWTAB_BACKUP_FIELDS.searchSettings])
  const localFocus = asObject(stored[NEWTAB_BACKUP_FIELDS.focus])
  const localCountdown = asObject(stored[NEWTAB_BACKUP_FIELDS.countdown])
  const localRssCache = normalizeRssCacheState(stored[RSS_CACHE_STORAGE_KEY])
  const expectedRecycleIds = options.recycleScope === 'confirm' ? recycleReplacementIds(stored) : undefined
  return {
    recycleEntries: expectedRecycleIds?.length ?? confirmedRecycleView(stored).entries.length,
    ...(expectedRecycleIds ? { expectedRecycleIds } : {}),
    ignoreRules: countIgnoreRules(stored[STORAGE_KEYS.ignoreRules]),
    redirectEntries: countRedirectEntries(stored[STORAGE_KEYS.redirectCache]),
    aiRejectedEntries: asArray(stored[STORAGE_KEYS.aiRejectedSuggestions]).length,
    hasPopupPreferences: Object.keys(asObject(stored[STORAGE_KEYS.popupPreferences])).length > 0,
    routingRules: asArray(stored[BACKUP_PREFERENCE_FIELDS.routingRules]).length,
    recentTargetFolderCount: asArray(stored[BACKUP_PREFERENCE_FIELDS.recentTargetFolderIds]).length,
    generalOpenBookmarksInNewTab: localGeneral.openBookmarksInNewTab === true,
    hasCustomGeneralVisual: localGeneral.hideSettingsTrigger === true || localGeneral.showQuickAccess === false
      || localGeneral.showFrequentBookmarks === false || localGeneral.showRecentBookmarks === false
      || (typeof localGeneral.density === 'string' && localGeneral.density.trim().length > 0),
    hasCustomFolderVisual: localFolder.hideFolderNames === true || localFolder.browseMode === 'navigation',
    hasCustomClockVisual: localClock.use24Hour === false || localClock.showSeconds === true
      || localClock.showGreeting === false || localClock.showLunar === true
      || localClock.showTodayFocus === false || (typeof localClock.greetingName === 'string' && localClock.greetingName.trim().length > 0),
    privacyMode: stored[NEWTAB_BACKUP_FIELDS.privacyMode] === true,
    selectedFolderCount: countObjectItems(localFolder, 'selectedFolderIds'),
    frequentHiddenHostsCount: countObjectItems(localFrequent, 'hiddenHosts'),
    frequentViewMode: localFrequent.viewMode === 'unbookmarked' ? 'unbookmarked' : 'top',
    clockWorldClocksCount: countObjectItems(localClock, 'worldClocks'),
    weatherEnabled: localWeather.enabled === true,
    hasWeatherCity: Boolean((typeof localWeather.city === 'string' && localWeather.city.trim()) || localWeather.location),
    searchEnabled: localSearch.enabled === true,
    customIconCount: Object.keys(asObject(stored[NEWTAB_BACKUP_FIELDS.customIcons])).length,
    customBangsCount: asArray(stored[NEWTAB_BACKUP_FIELDS.customBangs]).length,
    calculatorHistoryCount: countObjectItems(stored[NEWTAB_BACKUP_FIELDS.calculatorState], 'history'),
    customQuotesCount: countObjectItems(stored[NEWTAB_BACKUP_FIELDS.quoteState], 'customQuotes'),
    wallpaperFavoritesCount: asArray(stored[NEWTAB_BACKUP_FIELDS.wallpaperFavorites]).length,
    worldClockCitiesCount: countObjectItems(stored[NEWTAB_BACKUP_FIELDS.worldClock], 'cities'),
    hasNotes: typeof localNotes.content === 'string' && localNotes.content.trim().length > 0,
    rssFeedsCount: countObjectItems(stored[NEWTAB_BACKUP_FIELDS.rssFeeds], 'feeds'),
    rssCacheFeedIds: Object.keys(localRssCache.entries),
    reminderCount: countObjectItems(stored[NEWTAB_BACKUP_FIELDS.bookmarkReminders], 'items'),
    readLaterCount: countObjectItems(stored[NEWTAB_BACKUP_FIELDS.readLaterQueue], 'items'),
    spacesCount: countObjectItems(stored[NEWTAB_BACKUP_FIELDS.spaces], 'spaces'),
    workspaceListCount: countObjectItems(localWorkspace, 'workspaces'),
    workspacePinnedCount: countWorkspacePinnedItems(localWorkspace),
    hasActiveWorkspaceId: typeof localWorkspace.activeWorkspaceId === 'string' && localWorkspace.activeWorkspaceId.trim().length > 0,
    snippetsCount: countObjectItems(stored[NEWTAB_BACKUP_FIELDS.snippetsState], 'items'),
    focusCount: countObjectItems(localFocus, 'items'),
    focusMinutes: clampPositiveInt(localFocus.focusMinutes, DEFAULT_FOCUS_MINUTES, 1, 180),
    breakMinutes: clampPositiveInt(localFocus.breakMinutes, DEFAULT_BREAK_MINUTES, 1, 60),
    focusTimerRunning: asObject(localFocus.timer).running === true,
    countdownCount: countObjectItems(localCountdown, 'items'),
    countdownShowProgressBars: localCountdown.showProgressBars !== false,
    habitsCount: countObjectItems(stored[NEWTAB_BACKUP_FIELDS.habits], 'items'),
    activityPinnedCount: asArray(asObject(stored[NEWTAB_BACKUP_FIELDS.activity]).pinnedIds).length,
    activityRecordCount: countActivityRecords(stored[NEWTAB_BACKUP_FIELDS.activity]),
    tagIndex, tagIndexErrorReason
  }
}

function joinReplaceClause(directItems: string[], emptyItems: string[]): string {
  const emptyClause = emptyItems.length > 0 ? `空的${emptyItems.join('、')}` : ''
  if (directItems.length > 0 && emptyClause) return `${directItems.join('、')}，以及${emptyClause}`
  return directItems.length > 0 ? directItems.join('、') : emptyClause
}

function classifyMappedCollection(
  label: string,
  mappedCount: number,
  rawCount: number,
  localCount: number,
  unit = '条'
): { direct?: string; empty?: string; wipesLocal: boolean; reason: '备份为空' | '映射后为空' | null } {
  if (mappedCount > 0) return { direct: label, wipesLocal: false, reason: null }
  const reason: '备份为空' | '映射后为空' = rawCount > 0 ? '映射后为空' : '备份为空'
  if (localCount > 0) {
    return { direct: `${label}（${reason}，将清空当前 ${localCount} ${unit}）`, wipesLocal: true, reason }
  }
  if (rawCount > 0) return { direct: `${label}（映射后为空）`, wipesLocal: false, reason }
  return { empty: label, wipesLocal: false, reason }
}

function describeNewTabWrites(
  rawNormalizedNewTab: Record<string, unknown>,
  remappedNewTab: Record<string, unknown>,
  local: LocalRestoreBaseline
): {
  directItems: string[]
  emptyItems: string[]
  emptyWipeLabels: string[]
  disableWarnings: string[]
  rssCachePrunedCount: number
  hasOmittedFields: boolean
} {
  const hasOwn = (field: string) => hasOwnKey(remappedNewTab, field)
  const directItems: string[] = []
  const emptyItems: string[] = []
  const emptyWipeLabels: string[] = []
  const disableWarnings: string[] = []
  let rssCachePrunedCount = 0

  const generalObj = asObject(remappedNewTab.generalSettings)
  const folderObj = asObject(remappedNewTab.folderSettings)
  const clockObj = asObject(remappedNewTab.clockPrefs)
  const hasPureVisualWrite = PURE_NEWTAB_VISUAL_FIELDS.some(hasOwn)
    || (hasOwn('generalSettings') && (GENERAL_VISUAL_KEYS.some((k) => hasOwnKey(generalObj, k)) || local.hasCustomGeneralVisual))
    || (hasOwn('folderSettings') && (FOLDER_VISUAL_KEYS.some((k) => hasOwnKey(folderObj, k)) || local.hasCustomFolderVisual))
    || (hasOwn('clockPrefs') && (CLOCK_VISUAL_KEYS.some((k) => hasOwnKey(clockObj, k)) || local.hasCustomClockVisual))
  if (hasPureVisualWrite) directItems.push('新标签页外观与布局')

  if (hasOwn('generalSettings')) {
    const explicitOpen = hasOwnKey(generalObj, 'openBookmarksInNewTab')
    const effectiveOpen = generalObj.openBookmarksInNewTab === true
    if (explicitOpen) {
      directItems.push(effectiveOpen ? '书签打开方式（改为新标签页打开）' : '书签打开方式（改为当前标签页打开）')
    } else if (effectiveOpen !== local.generalOpenBookmarksInNewTab) {
      directItems.push('书签打开方式（将重置为当前标签页打开）')
    }
  }

  const pushClassified = (
    label: string,
    mappedCount: number,
    rawCount: number,
    localCount: number,
    unit = '条'
  ) => {
    const entry = classifyMappedCollection(label, mappedCount, rawCount, localCount, unit)
    if (entry.direct) directItems.push(entry.direct)
    if (entry.empty) emptyItems.push(entry.empty)
    if (entry.wipesLocal) emptyWipeLabels.push(`${label}（当前 ${localCount} ${unit}）`)
  }

  if (hasOwn('privacyMode')) {
    if (remappedNewTab.privacyMode === true) {
      directItems.push('演示隐私护盾（开启）')
    } else if (local.privacyMode) {
      directItems.push('演示隐私护盾（将关闭当前护盾）')
      disableWarnings.push('恢复新标签页设置将关闭当前已开启的演示隐私护盾。')
    } else {
      directItems.push('演示隐私护盾（关闭）')
    }
  }

  if (hasOwn('folderSettings')) {
    const mappedCount = countObjectItems(remappedNewTab.folderSettings, 'selectedFolderIds')
    const rawCount = countObjectItems(rawNormalizedNewTab.folderSettings, 'selectedFolderIds')
    const rawExplicit = hasOwnKey(rawNormalizedNewTab.folderSettings, 'selectedFolderIds')
    if (mappedCount > 0) directItems.push('书签来源文件夹')
    else if (local.selectedFolderCount > 0) {
      const reason = rawCount > 0 ? '映射后为空' : '备份为空'
      directItems.push(`书签来源文件夹（${reason}，将清空当前 ${local.selectedFolderCount} 个）`)
      emptyWipeLabels.push(`书签来源文件夹（当前 ${local.selectedFolderCount} 个）`)
    } else if (rawCount > 0) directItems.push('书签来源文件夹（映射后为空）')
    else if (rawExplicit) emptyItems.push('书签来源文件夹')
  }

  if (hasOwn('frequentSitesPrefs')) {
    const frequentObj = asObject(remappedNewTab.frequentSitesPrefs)
    const hiddenCount = countObjectItems(frequentObj, 'hiddenHosts')
    pushClassified('常访站隐藏列表', hiddenCount, hiddenCount, local.frequentHiddenHostsCount, '个')
    const nextViewMode = frequentObj.viewMode === 'unbookmarked' ? 'unbookmarked' : 'top'
    if (nextViewMode !== local.frequentViewMode) {
      directItems.push(nextViewMode === 'unbookmarked' ? '常访站显示模式（改为仅未收藏）' : '常访站显示模式（将重置为全部常访）')
    }
  }

  if (hasOwn('clockPrefs')) {
    const clocksCount = countObjectItems(remappedNewTab.clockPrefs, 'worldClocks')
    const hasClocksKey = hasOwnKey(remappedNewTab.clockPrefs, 'worldClocks')
    if (clocksCount > 0) directItems.push('时钟时区')
    else if (local.clockWorldClocksCount > 0) {
      directItems.push(`时钟时区（备份为空，将清空当前 ${local.clockWorldClocksCount} 个）`)
      emptyWipeLabels.push(`时钟时区（当前 ${local.clockWorldClocksCount} 个）`)
    } else if (hasClocksKey) emptyItems.push('时钟时区')
  }

  if (hasOwn('weatherPrefs')) {
    const weather = asObject(remappedNewTab.weatherPrefs)
    const backupHasCity = Boolean((typeof weather.city === 'string' && weather.city.trim()) || weather.location)
    const wipesCity = !backupHasCity && local.hasWeatherCity
    const disables = weather.enabled === false && local.weatherEnabled
    if (wipesCity && disables) {
      directItems.push('天气设置（将关闭天气并清空已设城市）')
      emptyWipeLabels.push('天气城市')
      disableWarnings.push('恢复天气设置将关闭当前天气组件并清空已设城市。')
    } else if (wipesCity) {
      directItems.push('天气设置（将清空已设城市）')
      emptyWipeLabels.push('天气城市')
    } else if (disables) {
      directItems.push('天气设置（将关闭当前天气组件）')
      disableWarnings.push('恢复天气设置将关闭当前已开启的天气组件。')
    } else {
      directItems.push(weather.enabled === false ? '天气设置（关闭）' : '天气设置')
    }
  }

  if (hasOwn('searchSettings')) {
    const search = asObject(remappedNewTab.searchSettings)
    if (search.enabled === false && local.searchEnabled) {
      directItems.push('搜索栏与引擎设置（将关闭搜索栏）')
      disableWarnings.push('恢复搜索设置将关闭当前已开启的搜索栏。')
    } else {
      directItems.push(search.enabled === false ? '搜索栏与引擎设置（关闭）' : '搜索栏与引擎设置')
    }
  }

  if (hasOwn('ambientSoundPrefs')) directItems.push('白噪音设置')

  if (hasOwn('customIcons')) {
    pushClassified(
      '自定义图标',
      Object.keys(asObject(remappedNewTab.customIcons)).length,
      Object.keys(asObject(rawNormalizedNewTab.customIcons)).length,
      local.customIconCount,
      '个'
    )
  }
  for (const [field, label, countKey, localCount, unit] of [
    ['customBangs', '自定义搜索指令', '', local.customBangsCount, '条'],
    ['calculatorState', '计算器历史', 'history', local.calculatorHistoryCount, '条'],
    ['wallpaperFavorites', '收藏壁纸', '', local.wallpaperFavoritesCount, '张'],
    ['worldClock', '世界时钟城市', 'cities', local.worldClockCitiesCount, '个']
  ] as const) {
    if (!hasOwn(field)) continue
    const count = countKey ? countObjectItems(remappedNewTab[field], countKey) : asArray(remappedNewTab[field]).length
    pushClassified(label, count, count, localCount, unit)
  }
  if (hasOwn('quoteState')) {
    const count = countObjectItems(remappedNewTab.quoteState, 'customQuotes')
    if (count > 0) directItems.push('自定义语录与语录设置')
    else if (local.customQuotesCount > 0) {
      directItems.push(`自定义语录（备份为空，将清空当前 ${local.customQuotesCount} 条）`)
      emptyWipeLabels.push(`自定义语录（当前 ${local.customQuotesCount} 条）`)
    } else directItems.push('语录设置')
  }
  if (hasOwn('notes')) {
    const content = asObject(remappedNewTab.notes).content
    if (typeof content === 'string' && content.trim().length > 0) directItems.push('便签')
    else if (local.hasNotes) {
      directItems.push('便签（备份为空，将清空本地便签）')
      emptyWipeLabels.push('便签')
    } else emptyItems.push('便签')
  }
  if (hasOwn('rssFeeds')) {
    const restoredFeeds = normalizeRssFeedsState(remappedNewTab.rssFeeds)
    const validIds = new Set(restoredFeeds.feeds.map((feed) => feed.id))
    rssCachePrunedCount = local.rssCacheFeedIds.filter((feedId) => !validIds.has(feedId)).length
    const feedCount = restoredFeeds.feeds.length
    if (feedCount > 0) {
      directItems.push(rssCachePrunedCount > 0 ? `订阅（并清除 ${rssCachePrunedCount} 个旧源的缓存文章）` : '订阅')
    } else if (local.rssFeedsCount > 0) {
      const cachePart = rssCachePrunedCount > 0 ? `并清除 ${rssCachePrunedCount} 个旧源的缓存文章` : ''
      directItems.push(`订阅（备份为空，将清空当前 ${local.rssFeedsCount} 条${cachePart}）`)
      emptyWipeLabels.push(`订阅（当前 ${local.rssFeedsCount} 条）`)
    } else if (rssCachePrunedCount > 0) {
      directItems.push(`订阅（备份为空，将清除 ${rssCachePrunedCount} 个旧源的缓存文章）`)
    } else emptyItems.push('订阅')
  }
  for (const [field, label, key, localCount, unit] of [
    ['bookmarkReminders', '提醒', 'items', local.reminderCount, '条'],
    ['readLaterQueue', '稍后读', 'items', local.readLaterCount, '条'],
    ['spaces', '工作区空间', 'spaces', local.spacesCount, '个']
  ] as const) {
    if (hasOwn(field)) {
      const count = countObjectItems(remappedNewTab[field], key)
      pushClassified(label, count, count, localCount, unit)
    }
  }
  if (hasOwn('workspaceSettings')) {
    const ws = asObject(remappedNewTab.workspaceSettings)
    const wsCount = countObjectItems(ws, 'workspaces')
    const hasActiveId = typeof ws.activeWorkspaceId === 'string' && ws.activeWorkspaceId.trim().length > 0
    const resetsActive = !hasActiveId && local.hasActiveWorkspaceId
    if (wsCount > 0) {
      directItems.push(hasActiveId ? '工作区列表与当前选择' : resetsActive ? '工作区列表（将重置当前工作区选择）' : '工作区列表')
    } else if (local.workspaceListCount > 0) {
      const label = hasActiveId || resetsActive ? '工作区列表与当前选择' : '工作区列表'
      directItems.push(`${label}（备份为空，将清空当前 ${local.workspaceListCount} 个工作区）`)
      emptyWipeLabels.push(`工作区列表（当前 ${local.workspaceListCount} 个）`)
    } else {
      if (hasActiveId) directItems.push('当前工作区选择')
      else if (resetsActive) directItems.push('当前工作区选择（将重置为默认）')
      emptyItems.push('工作区列表')
    }
    const mappedPins = countWorkspacePinnedItems(remappedNewTab.workspaceSettings)
    const rawPins = countWorkspacePinnedItems(rawNormalizedNewTab.workspaceSettings)
    if (mappedPins > 0) {
      directItems.push('工作区固定项')
    } else if (local.workspacePinnedCount > 0) {
      const reason = rawPins > 0 ? '映射后为空' : '备份为空'
      directItems.push(`工作区固定项（${reason}，将清空当前 ${local.workspacePinnedCount} 项）`)
      emptyWipeLabels.push(`工作区固定项（当前 ${local.workspacePinnedCount} 项）`)
    } else if (rawPins > 0) {
      directItems.push('工作区固定项（映射后为空）')
    } else if (wsCount > 0) {
      emptyItems.push('工作区固定项')
    }
  }
  if (hasOwn('snippetsState')) { const n = countObjectItems(remappedNewTab.snippetsState, 'items'); pushClassified('代码片段', n, n, local.snippetsCount) }
  if (hasOwn('focus')) {
    const focusObj = asObject(remappedNewTab.focus)
    const hasFocusMin = typeof focusObj.focusMinutes === 'number'
    const hasBreakMin = typeof focusObj.breakMinutes === 'number'
    const effectiveFocusMin = hasFocusMin ? (focusObj.focusMinutes as number) : DEFAULT_FOCUS_MINUTES
    const effectiveBreakMin = hasBreakMin ? (focusObj.breakMinutes as number) : DEFAULT_BREAK_MINUTES
    const focusMinResets = !hasFocusMin && local.focusMinutes !== effectiveFocusMin
    const breakMinResets = !hasBreakMin && local.breakMinutes !== effectiveBreakMin
    const hasTimer = hasOwnKey(focusObj, 'timer')
    const backupRunning = asObject(focusObj.timer).running === true
    const stopsRunning = local.focusTimerRunning && !backupRunning
    const durationParts: string[] = []
    if (hasFocusMin) durationParts.push(`专注 ${effectiveFocusMin} 分钟`)
    else if (focusMinResets) durationParts.push(`专注重置为 ${effectiveFocusMin} 分钟`)
    if (hasBreakMin) durationParts.push(`休息 ${effectiveBreakMin} 分钟`)
    else if (breakMinResets) durationParts.push(`休息重置为 ${effectiveBreakMin} 分钟`)
    const hasDurationChange = durationParts.length > 0
    const durationText = durationParts.join('／')
    if (stopsRunning) {
      directItems.push(hasDurationChange ? `番茄钟状态与时长（将停止当前计时，${durationText}）` : '番茄钟状态（将停止当前计时）')
      disableWarnings.push('恢复专注设置将停止当前正在运行的番茄钟计时。')
    } else if (hasTimer && hasDurationChange) {
      directItems.push(`番茄钟状态与时长（${durationText}）`)
    } else if (hasDurationChange) {
      directItems.push(`番茄钟时长（${durationText}）`)
    } else if (hasTimer) {
      directItems.push('番茄钟状态')
    }
    const itemsCount = countObjectItems(focusObj, 'items')
    if (itemsCount > 0 || local.focusCount > 0 || hasOwnKey(focusObj, 'items')) {
      pushClassified('专注清单', itemsCount, itemsCount, local.focusCount)
    }
  }
  if (hasOwn('countdown')) {
    const cdObj = asObject(remappedNewTab.countdown)
    const count = countObjectItems(cdObj, 'items')
    const effectiveProgress = cdObj.showProgressBars !== false
    const resetsProgress = !hasOwnKey(cdObj, 'showProgressBars') && effectiveProgress !== local.countdownShowProgressBars
    if (count > 0 || local.countdownCount > 0 || hasOwnKey(cdObj, 'items')) {
      pushClassified('倒计时', count, count, local.countdownCount)
      if (resetsProgress) directItems.push('倒计时进度条设置（将重置为显示）')
    } else {
      directItems.push('倒计时显示设置')
    }
  }
  if (hasOwn('habits')) { const n = countObjectItems(remappedNewTab.habits, 'items'); pushClassified('习惯打卡', n, n, local.habitsCount) }
  if (hasOwn('activity')) {
    const mappedPins = asArray(asObject(remappedNewTab.activity).pinnedIds).length
    const rawPins = asArray(asObject(rawNormalizedNewTab.activity).pinnedIds).length
    const mappedRecords = countActivityRecords(remappedNewTab.activity)
    const rawRecords = countActivityRecords(rawNormalizedNewTab.activity)
    if (mappedPins === 0 && mappedRecords === 0) {
      if (local.activityPinnedCount > 0 || local.activityRecordCount > 0) {
        const reason = rawPins > 0 || rawRecords > 0 ? '映射后为空' : '备份为空'
        directItems.push(`访问与固定记录（${reason}，将清空本地记录）`)
        emptyWipeLabels.push('访问与固定记录')
      } else if (rawPins > 0 || rawRecords > 0) directItems.push('访问与固定记录（映射后为空）')
      else emptyItems.push('访问与固定记录')
    } else if (mappedPins === 0 && local.activityPinnedCount > 0) {
      const reason = rawPins > 0 ? '映射后为空' : '备份为空'
      directItems.push(`访问记录与快捷固定项（固定项${reason}，将清空当前 ${local.activityPinnedCount} 项）`)
      emptyWipeLabels.push(`快捷固定项（当前 ${local.activityPinnedCount} 项）`)
    } else if (mappedRecords === 0 && local.activityRecordCount > 0) {
      const reason = rawRecords > 0 ? '映射后为空' : '备份为空'
      directItems.push(`快捷固定项与访问记录（访问记录${reason}，将清空本地访问记录）`)
      emptyWipeLabels.push('访问记录')
    } else {
      directItems.push('访问与固定记录')
    }
  }
  return {
    directItems,
    emptyItems,
    emptyWipeLabels,
    disableWarnings,
    rssCachePrunedCount,
    hasOmittedFields: Object.keys(remappedNewTab).length < ALL_NEWTAB_FIELD_COUNT
  }
}

function hasRestorableAiProviderFields(backupSettings: unknown): boolean {
  const source = asObject(backupSettings)
  const {
    apiKey: _apiKey, api_key: _apiKeySnake, key: _key, token: _token, apiKeyRedacted: _redacted, ...rest
  } = source
  return Object.keys(rest).length > 0
}

function describeAutoTagImpact(
  tagCount: number,
  impact: AutoTagRestoreImpact
): string {
  if (!impact.verified) {
    const reasonSuffix = impact.unverifiedReason ? `：${impact.unverifiedReason}` : ''
    if (impact.fallbackToAllCurrent) {
      return tagCount > 0
        ? `当前全部书签的标签与笔记（当前无法核实标签／备注影响${reasonSuffix}；恢复点不含书签树，按当前书签集还原，未命中项及后续新增备注可能被清除）`
        : `当前全部书签的标签与笔记（当前无法核实标签／备注影响${reasonSuffix}；恢复点不含书签和标签，将清空当前全部书签的标签与笔记）`
    }
    return `恢复点范围内书签的标签与笔记（当前无法核实标签／备注影响${reasonSuffix}；范围内无备份记录的标签及快照后新增的备注均可能被清除）`
  }
  const detailParts: string[] = []
  if (impact.clearedRecordCount > 0) detailParts.push(`${impact.clearedRecordCount} 条本地标签/笔记记录`)
  if (impact.clearedNotesCount > 0) detailParts.push(`${impact.clearedNotesCount} 条后续新增备注`)
  const concreteClear = detailParts.length > 0 ? `，本次将清除 ${detailParts.join('及 ')}` : ''
  if (impact.fallbackToAllCurrent) {
    return tagCount > 0
      ? `当前全部书签的标签与笔记（恢复点不含书签树，按当前书签集还原，未命中项会清除现有标签与笔记${concreteClear}）`
      : `当前全部书签的标签与笔记（恢复点不含书签和标签，将清空当前全部书签的标签与笔记${concreteClear}）`
  }
  return `恢复点范围内书签的标签与笔记（范围内无备份标签记录的书签会清除现有标签与笔记${concreteClear}）`
}

export function buildBackupRestoreModeSummaries(
  backup: CuratorBackupFileV1,
  options: { currentTree: chrome.bookmarks.BookmarkTreeNode[]; local: LocalRestoreBaseline }
): { modes: BackupRestoreModeSummary[]; warnings: string[]; copiedBookmarkCount: number } {
  const { currentTree, local } = options
  const tagCount = Object.values(backup.storage.bookmarkTagIndex.records).length
  const isAuto = backup.source === 'auto'
  const simulated = simulateMissingBookmarkCopies(backup.chromeBookmarks.tree, currentTree)
  const copiedCount = simulated.copiedCount
  const rawNormalizedNewTab = normalizeNewTabBackup(backup.storage.newTab)

  const newTabOnlyRefs = buildBackupReferences(backup.chromeBookmarks.tree, currentTree, new Map(), buildDuplicateKey)
  const newTabOnlySummary = describeNewTabWrites(
    rawNormalizedNewTab,
    remapNewTabBackup(backup.storage.newTab, newTabOnlyRefs),
    local
  )

  const fullRefs = buildBackupReferences(backup.chromeBookmarks.tree, currentTree, simulated.copiedIds, buildDuplicateKey)
  const fullNewTabSummary = describeNewTabWrites(
    rawNormalizedNewTab,
    remapNewTabBackup(backup.storage.newTab, fullRefs),
    local
  )
  // Only ID-confirmed folder rules may reference simulated copied folders; path-only fallbacks match only real currentTree.
  const idMappedFolderRules = backup.storage.ignoreRules.folders.filter(
    (rule) => (fullRefs.folders.get(String(asObject(rule).folderId || '')) || []).length > 0
  )
  const pathFallbackFolderRules = backup.storage.ignoreRules.folders.filter(
    (rule) => (fullRefs.folders.get(String(asObject(rule).folderId || '')) || []).length === 0
  )
  const mappedPrimaryCollections = remapRecoveryCollections(
    backup.storage.recycleBin,
    {
      bookmarks: backup.storage.ignoreRules.bookmarks,
      domains: backup.storage.ignoreRules.domains,
      folders: idMappedFolderRules
    },
    fullRefs,
    simulated.postCopyTree
  )
  const mappedFallbackFolders = pathFallbackFolderRules.length > 0
    ? remapRecoveryCollections(
      [],
      { bookmarks: [], domains: [], folders: pathFallbackFolderRules },
      { bookmarks: new Map(), folders: new Map() },
      currentTree
    ).ignoreRules.folders
    : []
  const fullCollections = {
    recycleBin: mappedPrimaryCollections.recycleBin,
    ignoreRules: {
      bookmarks: mappedPrimaryCollections.ignoreRules.bookmarks,
      domains: mappedPrimaryCollections.ignoreRules.domains,
      folders: [...mappedPrimaryCollections.ignoreRules.folders, ...mappedFallbackFolders]
    }
  }

  const autoTagImpactNoCopy = isAuto
    ? simulateAutoTagRestoreImpact(backup, currentTree, new Map(), local.tagIndex, local.tagIndexErrorReason)
    : null
  const autoTagImpactWithCopy = isAuto
    ? simulateAutoTagRestoreImpact(backup, simulated.postCopyTree, simulated.copiedIds, local.tagIndex, local.tagIndexErrorReason)
    : null

  const preferencesPayload = buildBackupPreferencesPayload(backup.storage.preferences)
  const prefKeys = Object.keys(preferencesPayload)
  const hasOmittedPreferences = prefKeys.length < ALL_PREFERENCE_FIELD_COUNT
  const warnings: string[] = []

  if (isAuto && autoTagImpactWithCopy) {
    if (!autoTagImpactWithCopy.verified) {
      const reasonSuffix = autoTagImpactWithCopy.unverifiedReason ? `（${autoTagImpactWithCopy.unverifiedReason}）` : ''
      warnings.push(
        autoTagImpactWithCopy.fallbackToAllCurrent
          ? `当前无法核实标签／备注影响${reasonSuffix}；该自动恢复点不含书签树，恢复标签时会按当前全部书签范围还原，未命中项及后续新增备注可能被清除。`
          : `当前无法核实标签／备注影响${reasonSuffix}；自动恢复点按快照还原时，范围内无备份记录的标签及快照后新增的备注均可能被清除。`
      )
    } else if (autoTagImpactWithCopy.fallbackToAllCurrent) {
      warnings.push(
        tagCount > 0
          ? '该自动恢复点不含书签树，恢复标签时会按当前全部书签范围还原，未命中的现有标签与笔记会被清除。'
          : '该自动恢复点不含书签和标签，恢复标签时会按当前全部书签范围清空现有标签与笔记。'
      )
    } else {
      const formatCounts = (impact: { clearedRecordCount: number; clearedNotesCount: number }) => {
        const parts: string[] = []
        if (impact.clearedRecordCount > 0) parts.push(`${impact.clearedRecordCount} 条范围内无备份记录的本地标签/笔记`)
        if (impact.clearedNotesCount > 0) parts.push(`${impact.clearedNotesCount} 条快照后新增的本地备注`)
        return parts.join('及 ')
      }
      const withCopyText = formatCounts(autoTagImpactWithCopy)
      const noCopyText = autoTagImpactNoCopy ? formatCounts(autoTagImpactNoCopy) : ''
      if (withCopyText && withCopyText === noCopyText) {
        warnings.push(`该自动恢复点按快照还原标签，会清除当前 ${withCopyText}。`)
      } else {
        if (withCopyText) warnings.push(`完整恢复或「书签与标签」按快照还原标签时，会清除当前 ${withCopyText}。`)
        if (noCopyText) warnings.push(`「仅标签数据」按快照还原标签时，会清除当前 ${noCopyText}。`)
      }
    }
  }

  const bookmarksReplace = isAuto && autoTagImpactWithCopy
    ? `会替换：${describeAutoTagImpact(tagCount, autoTagImpactWithCopy)}${copiedCount ? `，并向新恢复文件夹补回 ${copiedCount} 条缺失书签` : '（当前无缺失书签）'}。`
    : (tagCount > 0
      ? `会替换：备份中较新的匹配书签标签与笔记${copiedCount ? `，并向新恢复文件夹补回 ${copiedCount} 条缺失书签` : '（当前无缺失书签）'}。`
      : copiedCount > 0
        ? `会替换：仅向新恢复文件夹补回 ${copiedCount} 条缺失书签（本备份不含标签数据）。`
        : '会替换：无（本备份无缺失书签或标签数据）。')
  const bookmarksPreserve = '会保留：现有 Chrome 书签树、回收站、忽略规则与其他清理记录、新标签页数据、功能偏好与 API Key；恢复前会自动创建本地恢复点。'

  const tagsReplace = isAuto && autoTagImpactNoCopy
    ? `会替换：${describeAutoTagImpact(tagCount, autoTagImpactNoCopy)}。`
    : (tagCount > 0 ? '会替换：备份中较新的匹配书签标签与笔记。' : '会替换：无（本备份不含标签数据）。')
  const tagsPreserve = '会保留：现有 Chrome 书签树（不新增书签）、回收站、忽略规则与其他清理记录、新标签页数据、功能偏好与 API Key；恢复前会自动创建本地恢复点。'

  const hasNewTabOnlyWrites = newTabOnlySummary.directItems.length > 0 || newTabOnlySummary.emptyItems.length > 0
  const newTabReplace = hasNewTabOnlyWrites
    ? `会替换：${joinReplaceClause(newTabOnlySummary.directItems, newTabOnlySummary.emptyItems)}。`
    : '会替换：无（本备份不包含可写入的新标签页字段）。'
  const newTabPreserveParts = ['现有 Chrome 书签树', '标签与笔记', '回收站与清理记录', '功能偏好']
  if (!hasNewTabOnlyWrites) newTabPreserveParts.push('当前新标签页数据')
  else if (newTabOnlySummary.hasOmittedFields) newTabPreserveParts.push('本备份未包含的新标签页项')
  newTabPreserveParts.push('背景媒体缓存', 'API Key')
  const newTabPreserve = `会保留：${newTabPreserveParts.join('、')}；恢复前会自动创建本地恢复点。`

  const fullDirectParts: string[] = []
  const fullEmptyParts: string[] = []
  const pushCollection = (entry: { direct?: string; empty?: string }) => {
    if (entry.direct) fullDirectParts.push(entry.direct)
    if (entry.empty) fullEmptyParts.push(entry.empty)
  }
  if (isAuto && autoTagImpactWithCopy) fullDirectParts.push(describeAutoTagImpact(tagCount, autoTagImpactWithCopy))
  else if (tagCount > 0) fullDirectParts.push('较新的匹配书签标签与笔记')

  const recycleEntry = classifyMappedCollection(
    '回收站', fullCollections.recycleBin.length, backup.storage.recycleBin.length, local.recycleEntries
  )
  pushCollection(recycleEntry)
  if (recycleEntry.wipesLocal) {
    warnings.push(`完整恢复会用备份中的空回收站清空本地现有的 ${local.recycleEntries} 条回收站记录。`)
  }

  const ignoreEntry = classifyMappedCollection(
    '忽略规则', countIgnoreRules(fullCollections.ignoreRules), countIgnoreRules(backup.storage.ignoreRules), local.ignoreRules
  )
  pushCollection(ignoreEntry)
  if (ignoreEntry.wipesLocal) {
    warnings.push(
      ignoreEntry.reason === '映射后为空'
        ? `完整恢复后忽略规则映射结果为空，将清空本地现有的 ${local.ignoreRules} 条忽略规则。`
        : `完整恢复会用备份中的空忽略规则清空本地现有的 ${local.ignoreRules} 条忽略规则。`
    )
  }

  const redirectCount = countRedirectEntries(backup.storage.redirectCache)
  const redirectEntry = classifyMappedCollection('重定向缓存', redirectCount, redirectCount, local.redirectEntries)
  pushCollection(redirectEntry)
  if (redirectEntry.wipesLocal) {
    warnings.push(`完整恢复会用备份中的空重定向缓存清空本地现有的 ${local.redirectEntries} 条记录。`)
  }

  const backupHasPopupPrefs = Object.keys(asObject(backup.storage.popupPreferences)).length > 0
  if (!backupHasPopupPrefs) {
    if (local.hasPopupPreferences) {
      fullDirectParts.push('弹窗偏好（备份为空，将清空本地偏好）')
      warnings.push('完整恢复会用备份中的空弹窗偏好清空本地当前弹窗偏好。')
    } else fullEmptyParts.push('弹窗偏好')
  } else fullDirectParts.push('弹窗偏好')

  const aiRejectedCount = asArray(backup.storage.aiRejectedSuggestions).length
  const aiRejectedEntry = classifyMappedCollection('AI 拒绝建议', aiRejectedCount, aiRejectedCount, local.aiRejectedEntries)
  pushCollection(aiRejectedEntry)
  if (aiRejectedEntry.wipesLocal) {
    warnings.push(`完整恢复会用备份中的空记录清空本地现有的 ${local.aiRejectedEntries} 条 AI 拒绝建议。`)
  }

  if (hasRestorableAiProviderFields(backup.storage.aiProviderSettings)) fullDirectParts.push('AI 服务非密钥设置')

  if (prefKeys.length > 0) {
    let handledPrefKeys = 0
    if (hasOwnKey(preferencesPayload, BACKUP_PREFERENCE_FIELDS.routingRules)) {
      const routingCount = asArray(preferencesPayload[BACKUP_PREFERENCE_FIELDS.routingRules]).length
      if (routingCount === 0) {
        handledPrefKeys += 1
        const routingEntry = classifyMappedCollection('分流规则', 0, 0, local.routingRules)
        pushCollection(routingEntry)
        if (routingEntry.wipesLocal) warnings.push(`完整恢复会用备份中的空分流规则清空本地现有的 ${local.routingRules} 条分流规则。`)
      }
    }
    if (hasOwnKey(preferencesPayload, STORAGE_KEYS.recentTargetFolderIds)) {
      const rawRecent = asArray(preferencesPayload[STORAGE_KEYS.recentTargetFolderIds])
      const mappedRecent = remapRecentTargetFolderIds(rawRecent, fullRefs.folders)
      if (mappedRecent.length === 0) {
        handledPrefKeys += 1
        const recentEntry = classifyMappedCollection('最近使用文件夹', 0, rawRecent.length, local.recentTargetFolderCount, '个')
        pushCollection(recentEntry)
        if (recentEntry.wipesLocal) {
          warnings.push(`完整恢复中最近使用文件夹${recentEntry.reason}，将清空本地现有的 ${local.recentTargetFolderCount} 个常用文件夹记录。`)
        }
      }
    }
    const remainingPrefs = prefKeys.length - handledPrefKeys
    if (remainingPrefs > 0) {
      fullDirectParts.push(handledPrefKeys > 0 ? `其余 ${remainingPrefs} 项功能偏好` : `${remainingPrefs} 类功能偏好`)
    }
  }

  fullDirectParts.push(...fullNewTabSummary.directItems)
  fullEmptyParts.push(...fullNewTabSummary.emptyItems)
  if (fullNewTabSummary.emptyWipeLabels.length > 0) {
    warnings.push(`备份的新标签页数据（${fullNewTabSummary.emptyWipeLabels.join('、')}）待写结果为空，完整恢复或「仅新标签页设置」会清空对应本地内容。`)
  }
  const newTabOnlyExtraWipes = newTabOnlySummary.emptyWipeLabels.filter(
    (label) => !fullNewTabSummary.emptyWipeLabels.includes(label)
  )
  if (newTabOnlyExtraWipes.length > 0) {
    warnings.push(`若选择「仅新标签页设置」，因不补回缺失书签，对应数据（${newTabOnlyExtraWipes.join('、')}）映射后为空将被清空。`)
  }
  for (const w of [...fullNewTabSummary.disableWarnings, ...newTabOnlySummary.disableWarnings]) {
    if (!warnings.includes(w)) warnings.push(w)
  }
  if (fullNewTabSummary.rssCachePrunedCount > 0) {
    warnings.push(`恢复订阅会同时清除 ${fullNewTabSummary.rssCachePrunedCount} 个旧订阅源的本地缓存文章。`)
  }

  const missingSuffix = copiedCount > 0 ? `；并向新恢复文件夹补回 ${copiedCount} 条缺失书签` : ''
  const fullReplace = `会替换：${joinReplaceClause(fullDirectParts, fullEmptyParts)}${missingSuffix}。`
  const fullPreserveParts = ['现有 Chrome 书签树（不会替换整个 Chrome 书签树）']
  if (!isAuto && tagCount === 0) fullPreserveParts.push('现有标签与笔记')
  fullPreserveParts.push('API Key', '背景媒体缓存')
  if (hasOmittedPreferences) fullPreserveParts.push('本备份未包含的功能偏好')
  const hasFullNewTabWrites = fullNewTabSummary.directItems.length > 0 || fullNewTabSummary.emptyItems.length > 0
  if (!hasFullNewTabWrites) fullPreserveParts.push('当前新标签页数据')
  else if (fullNewTabSummary.hasOmittedFields) fullPreserveParts.push('本备份未包含的新标签页项')
  const fullPreserve = `会保留：${fullPreserveParts.join('、')}；恢复前会自动创建本地恢复点。`

  const makeMode = (mode: BackupRestoreMode, label: string, willReplace: string, willPreserve: string): BackupRestoreModeSummary => ({
    mode, label, willReplace, willPreserve, description: `${willReplace}\n${willPreserve}`
  })
  return {
    modes: [
      makeMode('bookmarksOnly', '恢复书签与标签', bookmarksReplace, bookmarksPreserve),
      makeMode('tagsOnly', '只恢复标签数据', tagsReplace, tagsPreserve),
      makeMode('newTabOnly', '只恢复新标签页设置', newTabReplace, newTabPreserve),
      makeMode('safeFull', '恢复全部可安全恢复的数据', fullReplace, fullPreserve)
    ],
    warnings,
    copiedBookmarkCount: copiedCount
  }
}

export async function describeBackupRestoreMode(
  backup: CuratorBackupFileV1,
  mode: BackupRestoreMode
): Promise<BackupRestoreModeSummary> {
  const [currentTree, local] = await Promise.all([
    getBookmarkTree(),
    readLocalRestoreBaseline({ includeTagIndex: backup.source === 'auto' && mode !== 'newTabOnly', recycleScope: mode === 'safeFull' ? 'confirm' : 'preserve' })
  ])
  const { modes } = buildBackupRestoreModeSummaries(backup, { currentTree, local })
  const summary = modes.find((entry) => entry.mode === mode) || modes[modes.length - 1]
  return mode === 'safeFull' ? { ...summary, expectedRecycleIds: local.expectedRecycleIds } : summary
}
