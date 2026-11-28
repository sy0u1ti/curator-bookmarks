import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import { STORAGE_KEYS } from './constants.js'
import { parseBookmarkNotesBlocks } from './bookmark-highlights.js'
import {
  BOOKMARK_TAG_NOTES_LIMIT,
  __resetBookmarkTagRepositoryForTest,
  loadBookmarkTagIndex,
  removeBookmarkTagRecords,
  saveBookmarkTagIndex,
  type BookmarkTagRecord
} from './bookmark-tags.js'
import {
  __resetContentSnapshotRepositoryForTest,
  loadContentSnapshotIndex,
  readContentSnapshotFullText,
  removeContentSnapshotsForBookmarks,
  saveContentSnapshotFromContext
} from './content-snapshots.js'
import { cleanupAuxiliaryStoresOnBookmarkRemoved } from './backup-restore-sync.js'
import {
  formatDuplicateMetadataMergeNotice,
  mergeBookmarkNotesWithDedupe
} from './duplicate-metadata-merge.js'
import { extractBookmarkData } from './bookmark-tree.js'

interface FakeBookmarkNode {
  id: string
  parentId?: string
  index?: number
  title: string
  url?: string
  dateAdded?: number
  syncing: boolean
  children?: FakeBookmarkNode[]
}

let store: Record<string, unknown> = {}
let bookmarkRoot: FakeBookmarkNode
let nextBookmarkId = 500
let failSetPredicate: ((payload: Record<string, unknown>) => string | null) | null = null
let removedBookmarkIds: string[] = []
let simulateServiceWorkerCleanup = true
let runtimeLastError: { message: string } | undefined

const lockTails = new Map<string, Promise<unknown>>()
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    locks: {
      request(name: string, _opts: LockOptions, callback: (lock: Lock) => Promise<unknown>) {
        const previous = lockTails.get(name) || Promise.resolve()
        const task = previous.catch(() => {}).then(() => callback({ name, mode: 'exclusive' } as Lock))
        lockTails.set(name, task.then(() => undefined, () => undefined))
        return task
      }
    }
  } as Navigator
})

function findNodeWithParent(
  node: FakeBookmarkNode,
  targetId: string,
  parent: FakeBookmarkNode | null = null
): { node: FakeBookmarkNode; parent: FakeBookmarkNode | null } | null {
  if (node.id === targetId) return { node, parent }
  for (const child of node.children || []) {
    const found = findNodeWithParent(child, targetId, node)
    if (found) return found
  }
  return null
}

Object.defineProperty(globalThis, 'chrome', {
  configurable: true,
  value: {
    runtime: {
      get lastError() { return runtimeLastError }
    },
    storage: {
      local: {
        get(keys: string | string[] | null, cb: (items: Record<string, unknown>) => void) {
          runtimeLastError = undefined
          const out: Record<string, unknown> = {}
          const list = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(store)
          for (const key of list) {
            if (key in store) out[key] = structuredClone(store[key])
          }
          cb(out)
        },
        set(payload: Record<string, unknown>, cb: () => void) {
          const errorMessage = failSetPredicate?.(payload) ?? null
          if (errorMessage) {
            runtimeLastError = { message: errorMessage }
            cb()
            runtimeLastError = undefined
            return
          }
          for (const [key, value] of Object.entries(payload)) {
            store[key] = structuredClone(value)
          }
          runtimeLastError = undefined
          cb()
        },
        remove(keys: string | string[], cb: () => void) {
          const list = Array.isArray(keys) ? keys : [keys]
          for (const key of list) delete store[key]
          runtimeLastError = undefined
          cb()
        }
      }
    },
    bookmarks: {
      get(id: string, cb: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) {
        runtimeLastError = undefined
        const found = findNodeWithParent(bookmarkRoot, id)
        cb(found ? [structuredClone(found.node)] : [])
      },
      getTree(cb: (tree: chrome.bookmarks.BookmarkTreeNode[]) => void) {
        runtimeLastError = undefined
        cb([structuredClone(bookmarkRoot)])
      },
      create(details: chrome.bookmarks.CreateDetails, cb: (node: chrome.bookmarks.BookmarkTreeNode) => void) {
        runtimeLastError = undefined
        const parentId = details.parentId || '1'
        const parentFound = findNodeWithParent(bookmarkRoot, parentId)
        const targetParent = parentFound?.node || bookmarkRoot.children![0]
        targetParent.children = targetParent.children || []
        const insertIndex = typeof details.index === 'number'
          ? Math.max(0, Math.min(details.index, targetParent.children.length))
          : targetParent.children.length
        const created: FakeBookmarkNode = {
          id: String(++nextBookmarkId),
          parentId: targetParent.id,
          index: insertIndex,
          title: details.title || '',
          url: details.url,
          dateAdded: Date.now(),
          syncing: false
        }
        targetParent.children.splice(insertIndex, 0, created)
        targetParent.children.forEach((child, idx) => { child.index = idx })
        cb(structuredClone(created))
      },
      remove(id: string, cb: () => void) {
        runtimeLastError = undefined
        const found = findNodeWithParent(bookmarkRoot, id)
        if (!found || !found.parent) {
          runtimeLastError = { message: 'Bookmark not found' }
          cb()
          runtimeLastError = undefined
          return
        }
        found.parent.children = (found.parent.children || []).filter((child) => child.id !== id)
        found.parent.children.forEach((child, idx) => { child.index = idx })
        removedBookmarkIds.push(id)
        if (simulateServiceWorkerCleanup) {
          void Promise.all([
            removeBookmarkTagRecords([id]),
            removeContentSnapshotsForBookmarks([id]),
            cleanupAuxiliaryStoresOnBookmarkRemoved([id])
          ]).catch(() => {})
        }
        cb()
      }
    }
  }
})

const { availabilityState, aiNamingState, contentSnapshotState, managerState } = await import('../options/shared-options/state.js')
const {
  applyDuplicateStrategy,
  buildDuplicateGroups,
  deleteSelectedDuplicates
} = await import('../options/sections/duplicates.js')
const {
  dismissOptionsUndoToast,
  dispatchOptionsUndo
} = await import('../options/components/options-undo-toast-store.js')
const { createUiViewStoreSlice } = await import('./ui-view-store.js')

function buildCallbacks() {
  return {
    renderAvailabilitySection() {},
    recycleCallbacks: {
      claimAvailabilityMutationLock: async () => () => {},
      renderAvailabilitySection() {},
      removeDeletedResultsFromState() {},
      saveRedirectCache: async () => {},
      hydrateAvailabilityCatalog: async () => {
        const extracted = extractBookmarkData(bookmarkRoot as chrome.bookmarks.BookmarkTreeNode)
        availabilityState.allBookmarks = extracted.bookmarks
        availabilityState.allFolders = extracted.folders
        availabilityState.bookmarkMap = extracted.bookmarkMap
        availabilityState.folderMap = extracted.folderMap
        managerState.duplicateGroups = buildDuplicateGroups(extracted.bookmarks)
      }
    }
  }
}

function makeTagRecord(bookmarkId: string, url: string, overrides: Partial<BookmarkTagRecord> = {}): BookmarkTagRecord {
  return {
    schemaVersion: 1,
    bookmarkId,
    url,
    normalizedUrl: url,
    duplicateKey: url,
    title: 'Design Guide',
    path: '书签栏',
    summary: '',
    contentType: '文章',
    topics: [],
    tags: [],
    aliases: [],
    confidence: 0.9,
    source: 'auto_analyze',
    model: 'gpt-test',
    extraction: { status: 'ok', source: 'dom', warnings: [] },
    generatedAt: 1000,
    updatedAt: 1000,
    ...overrides
  }
}

beforeEach(() => {
  store = {}
  failSetPredicate = null
  removedBookmarkIds = []
  simulateServiceWorkerCleanup = true
  runtimeLastError = undefined
  nextBookmarkId = 500
  lockTails.clear()
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    writable: true,
    value: new IDBFactory()
  })
  __resetBookmarkTagRepositoryForTest()
  __resetContentSnapshotRepositoryForTest()
  dismissOptionsUndoToast()
  availabilityState.deleting = false
  availabilityState.runSessionActive = false
  availabilityState.retestingSelection = false
  availabilityState.settingsSaving = false
  availabilityState.stopRequested = false
  availabilityState.lastError = ''
  managerState.recycleBin = []
  managerState.selectedRecycleIds = new Set()
  managerState.selectedDuplicateIds = new Set()
  managerState.duplicateGroups = []
  managerState.duplicateStrategyStatus = ''
  aiNamingState.tagIndex = { version: 1, updatedAt: 0, records: {} }
  contentSnapshotState.index = { version: 1, updatedAt: 0, records: {} }
  bookmarkRoot = {
    id: '0',
    title: '',
    syncing: false,
    children: [
      {
        id: '1',
        parentId: '0',
        index: 0,
        title: '书签栏',
        syncing: false,
        children: [
          {
            id: 'old-1',
            parentId: '1',
            index: 0,
            title: 'Design Guide Old',
            url: 'https://example.com/guide',
            dateAdded: 1000,
            syncing: false
          },
          {
            id: 'new-2',
            parentId: '1',
            index: 1,
            title: 'Design Guide New',
            url: 'https://example.com/guide',
            dateAdded: 2000,
            syncing: false
          }
        ]
      }
    ]
  }
})

test('mergeBookmarkNotesWithDedupe deduplicates clips/notes and reports exact truncation count', () => {
  const existing = '> 重点摘录\n\n原有笔记'
  const source1 = '> 重点摘录\nhttps://example.com/guide#:~:text=%E9%87%8D%E7%82%B9\n\n原有笔记\n\n新增笔记'
  const merged = mergeBookmarkNotesWithDedupe(existing, [source1])
  assert.equal(merged.changed, true)
  assert.equal(merged.truncatedCount, 0)
  const parsed = parseBookmarkNotesBlocks(merged.notes)
  assert.equal(parsed.clips.length, 1)
  assert.equal(parsed.clips[0].fragmentUrl, 'https://example.com/guide#:~:text=%E9%87%8D%E7%82%B9')
  assert.equal(parsed.plainNotes, '原有笔记\n\n新增笔记')

  const longExisting = '甲'.repeat(780)
  const overflowSource = ['> ' + '乙'.repeat(180), '丙'.repeat(240), '丁'.repeat(260)].join('\n\n')
  const overflowResult = mergeBookmarkNotesWithDedupe(longExisting, [overflowSource], BOOKMARK_TAG_NOTES_LIMIT)
  assert.ok(overflowResult.notes.length <= BOOKMARK_TAG_NOTES_LIMIT)
  assert.equal(overflowResult.truncatedCount, 2)
  const notice = formatDuplicateMetadataMergeNotice({
    mergedGroupCount: 1,
    mergedTagGroupCount: 0,
    mergedNotesGroupCount: 1,
    migratedSnapshotCount: 0,
    migratedIconCount: 0,
    truncatedNotesCount: overflowResult.truncatedCount,
    truncatedGroupCount: 1
  })
  assert.match(notice, /超出 1000 字上限，2 条笔记\/摘录未能合入/)
})

test('duplicate cleanup with keep-newest merges tags, clips, IDB snapshot and custom icon, then undo restores both copies cleanly', async () => {
  const url = 'https://example.com/guide'
  const oldNotes = '> 核心结论摘录\nhttps://example.com/guide#:~:text=core\n\n历史调研备注'
  const oldTagRecord = makeTagRecord('old-1', url, {
    manualTags: ['设计', '精选'],
    tags: ['交互', '文档'],
    summary: '旧副本摘要',
    notes: oldNotes
  })
  await saveBookmarkTagIndex({
    version: 1,
    updatedAt: 1000,
    records: { 'old-1': oldTagRecord }
  })

  const longBody = '完整离线的长正文内容。'.repeat(900)
  const savedOldSnapshot = await saveContentSnapshotFromContext({
    bookmark: { id: 'old-1', url, title: 'Design Guide Old' },
    context: {
      title: 'Design Guide Old',
      description: '旧副本快照摘要',
      headings: ['简介', '实践'],
      mainText: longBody,
      source: 'tab'
    },
    settings: {
      version: 1,
      enabled: true,
      autoCaptureOnBookmarkCreate: true,
      saveFullText: true,
      fullTextSearchEnabled: true,
      localOnlyNoAiUpload: false
    },
    now: 1500
  })
  assert.ok(savedOldSnapshot)
  assert.equal(savedOldSnapshot.fullTextStorage, 'idb')

  const customIconRef = 'curator-icon:v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
  store[STORAGE_KEYS.newTabCustomIcons] = { 'old-1': customIconRef }

  const callbacks = buildCallbacks()
  aiNamingState.tagIndex = await loadBookmarkTagIndex()
  contentSnapshotState.index = await loadContentSnapshotIndex()
  await callbacks.recycleCallbacks.hydrateAvailabilityCatalog()

  applyDuplicateStrategy('newest', callbacks)
  assert.equal(managerState.selectedDuplicateIds.has('old-1'), true)
  assert.equal(managerState.selectedDuplicateIds.has('new-2'), false)

  await deleteSelectedDuplicates(callbacks)
  // Allow async simulated service-worker onRemoved cleanup to drain
  await new Promise((resolve) => setTimeout(resolve, 25))

  assert.deepEqual(removedBookmarkIds, ['old-1'])
  assert.equal(availabilityState.lastError, '')

  const mergedTagIndex = await loadBookmarkTagIndex()
  const keptTags = mergedTagIndex.records['new-2']
  assert.ok(keptTags, 'retained newest bookmark should inherit tag record')
  assert.deepEqual(keptTags.manualTags, ['设计', '精选'])
  assert.deepEqual(keptTags.tags, ['交互', '文档'])
  assert.equal(keptTags.summary, '旧副本摘要')
  const keptNotes = parseBookmarkNotesBlocks(keptTags.notes || '')
  assert.equal(keptNotes.clips.length, 1)
  assert.equal(keptNotes.clips[0].quote, '核心结论摘录')
  assert.equal(keptNotes.clips[0].fragmentUrl, 'https://example.com/guide#:~:text=core')
  assert.equal(keptNotes.plainNotes, '历史调研备注')

  const mergedSnapshots = await loadContentSnapshotIndex()
  const keptSnapshot = mergedSnapshots.records['new-2']
  assert.ok(keptSnapshot, 'retained newest bookmark should inherit local content snapshot')
  assert.notEqual(keptSnapshot.snapshotId, savedOldSnapshot.snapshotId)
  assert.equal(keptSnapshot.fullTextStorage, 'idb')
  assert.ok(keptSnapshot.fullTextRef)
  const migratedFullText = await readContentSnapshotFullText(keptSnapshot.fullTextRef)
  assert.equal(migratedFullText, longBody)
  const migratedRefBeforeUndo = keptSnapshot.fullTextRef

  const mergedIcons = store[STORAGE_KEYS.newTabCustomIcons] as Record<string, string>
  assert.equal(mergedIcons['new-2'], customIconRef)
  assert.equal(mergedTagIndex.records['old-1'], undefined)
  assert.equal(mergedSnapshots.records['old-1'], undefined)

  const toastSlice = createUiViewStoreSlice('options', 'undo-toast', null) as { getState(): { id: string; detail: string; undoable: boolean } | null }
  const toastView = toastSlice.getState()
  assert.ok(toastView?.undoable)
  assert.match(toastView!.detail, /标签、笔记\/摘录、本地快照、自定义图标/)

  await dispatchOptionsUndo('different-toast')
  assert.equal(toastSlice.getState()?.id, toastView.id)
  await dispatchOptionsUndo(toastView.id)
  assert.equal(availabilityState.lastError, '')

  const barChildren = bookmarkRoot.children![0].children || []
  assert.equal(barChildren.length, 2)
  const restoredOldBookmark = barChildren.find((item) => item.id !== 'new-2')
  assert.ok(restoredOldBookmark)

  const afterUndoTags = await loadBookmarkTagIndex()
  assert.equal(afterUndoTags.records['new-2'], undefined, 'originally empty retained bookmark must revert to empty tags')
  const restoredOldTags = afterUndoTags.records[restoredOldBookmark.id]
  assert.ok(restoredOldTags)
  assert.deepEqual(restoredOldTags.manualTags, ['设计', '精选'])
  assert.deepEqual(restoredOldTags.tags, ['交互', '文档'])
  assert.equal(parseBookmarkNotesBlocks(restoredOldTags.notes || '').clips.length, 1)

  const afterUndoSnapshots = await loadContentSnapshotIndex()
  assert.equal(afterUndoSnapshots.records['new-2'], undefined, 'originally empty retained bookmark must revert to no snapshot')
  const restoredOldSnapshot = afterUndoSnapshots.records[restoredOldBookmark.id]
  assert.ok(restoredOldSnapshot, 'restored deleted copy should regain its content snapshot')
  assert.ok(restoredOldSnapshot.fullTextRef)
  assert.equal(await readContentSnapshotFullText(restoredOldSnapshot.fullTextRef), longBody)
  assert.equal(await readContentSnapshotFullText(migratedRefBeforeUndo), '', 'temporary migrated IDB fullText should be cleaned up on undo')

  const afterUndoIcons = store[STORAGE_KEYS.newTabCustomIcons] as Record<string, string>
  assert.equal(afterUndoIcons['new-2'], undefined, 'originally empty retained bookmark must revert to no custom icon')
  assert.equal(afterUndoIcons[restoredOldBookmark.id], customIconRef)
})

test('preserves existing keep metadata on merge and rolls back only merged diff on undo', async () => {
  const url = 'https://example.com/guide'
  await saveBookmarkTagIndex({
    version: 1,
    updatedAt: 1000,
    records: {
      'old-1': makeTagRecord('old-1', url, { manualTags: ['旧标'], tags: ['AI旧'], notes: '旧备注' }),
      'new-2': makeTagRecord('new-2', url, { manualTags: ['新标'], tags: ['AI新'], notes: '新备注' })
    }
  })
  const keepSnapshot = await saveContentSnapshotFromContext({
    bookmark: { id: 'new-2', url, title: 'Design Guide New' },
    context: { title: 'Design Guide New', description: '保留项自带快照', mainText: '保留项正文', source: 'tab' },
    now: 2100
  })
  await saveContentSnapshotFromContext({
    bookmark: { id: 'old-1', url, title: 'Design Guide Old' },
    context: { title: 'Design Guide Old', description: '旧副本快照', mainText: '旧副本正文', source: 'tab' },
    now: 1100
  })
  const keepIcon = 'curator-icon:v1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  const oldIcon = 'curator-icon:v1:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  store[STORAGE_KEYS.newTabCustomIcons] = { 'new-2': keepIcon, 'old-1': oldIcon }

  const callbacks = buildCallbacks()
  await callbacks.recycleCallbacks.hydrateAvailabilityCatalog()
  applyDuplicateStrategy('newest', callbacks)
  await deleteSelectedDuplicates(callbacks)
  await new Promise((resolve) => setTimeout(resolve, 25))

  const mergedTags = await loadBookmarkTagIndex()
  assert.deepEqual(mergedTags.records['new-2'].manualTags, ['新标', '旧标'])
  assert.deepEqual(mergedTags.records['new-2'].tags, ['AI新', 'AI旧'])
  assert.equal(mergedTags.records['new-2'].notes, '新备注\n\n旧备注')
  const mergedSnapshots = await loadContentSnapshotIndex()
  assert.equal(mergedSnapshots.records['new-2'].snapshotId, keepSnapshot!.snapshotId)
  assert.equal((store[STORAGE_KEYS.newTabCustomIcons] as Record<string, string>)['new-2'], keepIcon)

  const activeToast = createUiViewStoreSlice<{ id: string } | null>('options', 'undo-toast', null).getState()
  assert.ok(activeToast)
  await dispatchOptionsUndo(activeToast.id)
  const revertedTags = await loadBookmarkTagIndex()
  assert.deepEqual(revertedTags.records['new-2'].manualTags, ['新标'])
  assert.deepEqual(revertedTags.records['new-2'].tags, ['AI新'])
  assert.equal(revertedTags.records['new-2'].notes, '新备注')
  const revertedSnapshots = await loadContentSnapshotIndex()
  assert.equal(revertedSnapshots.records['new-2'].snapshotId, keepSnapshot!.snapshotId)
  assert.equal((store[STORAGE_KEYS.newTabCustomIcons] as Record<string, string>)['new-2'], keepIcon)
})

test('aborts duplicate deletion without removing bookmarks and logs warning when pre-merge persistence fails', async () => {
  const url = 'https://example.com/guide'
  await saveBookmarkTagIndex({
    version: 1,
    updatedAt: 1000,
    records: {
      'old-1': makeTagRecord('old-1', url, { manualTags: ['待合并'], notes: '重要备注' })
    }
  })
  const customIconRef = 'curator-icon:v1:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc'
  store[STORAGE_KEYS.newTabCustomIcons] = { 'old-1': customIconRef }

  const callbacks = buildCallbacks()
  await callbacks.recycleCallbacks.hydrateAvailabilityCatalog()
  applyDuplicateStrategy('newest', callbacks)

  failSetPredicate = (payload) => (STORAGE_KEYS.newTabCustomIcons in payload ? 'disk full during icon merge' : null)

  const warnings: unknown[][] = []
  const originalWarn = console.warn
  console.warn = (...args: unknown[]) => { warnings.push(args) }
  try {
    await deleteSelectedDuplicates(callbacks)
  } finally {
    console.warn = originalWarn
  }

  assert.deepEqual(removedBookmarkIds, [], 'must not delete any bookmark when pre-merge fails')
  assert.equal((bookmarkRoot.children![0].children || []).length, 2)
  assert.match(availabilityState.lastError, /重复书签元数据合并失败/)
  assert.match(availabilityState.lastError, /disk full during icon merge/)
  assert.equal(managerState.selectedDuplicateIds.has('old-1'), true, 'selection should remain intact on abort')
  assert.ok(
    warnings.some((entry) => String(entry[0] || '').includes('[Curator] 重复书签元数据合并失败')),
    'should log [Curator] warning on merge failure'
  )

  const tagIndexAfterAbort = await loadBookmarkTagIndex()
  assert.equal(tagIndexAfterAbort.records['new-2'], undefined, 'partial tag writes before icon error must be rolled back')
  assert.ok(tagIndexAfterAbort.records['old-1'])
})

test('surfaces notes truncation count in completion toast when merged notes exceed BOOKMARK_TAG_NOTES_LIMIT', async () => {
  const url = 'https://example.com/guide'
  await saveBookmarkTagIndex({
    version: 1,
    updatedAt: 1000,
    records: {
      'new-2': makeTagRecord('new-2', url, { notes: '留'.repeat(760) }),
      'old-1': makeTagRecord('old-1', url, { notes: ['> ' + '摘'.repeat(180), '补'.repeat(300)].join('\n\n') })
    }
  })

  const callbacks = buildCallbacks()
  await callbacks.recycleCallbacks.hydrateAvailabilityCatalog()
  applyDuplicateStrategy('newest', callbacks)
  await deleteSelectedDuplicates(callbacks)
  await new Promise((resolve) => setTimeout(resolve, 25))

  const toastSlice = createUiViewStoreSlice('options', 'undo-toast', null) as { getState(): { detail: string } | null }
  const toastView = toastSlice.getState()
  assert.ok(toastView)
  assert.match(toastView!.detail, /超出 1000 字上限，1 条笔记\/摘录未能合入/)
})
