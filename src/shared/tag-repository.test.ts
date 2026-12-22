import assert from 'node:assert/strict'
import test from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import {
  __resetBookmarkTagRepositoryForTest,
  buildBookmarkTagRecord,
  loadBookmarkTagIndex,
  removeBookmarkTagRecord,
  removeBookmarkTagRecords,
  restoreBookmarkTagIndexSnapshot,
  saveBookmarkTagIndex,
  saveManualBookmarkTags,
  setBookmarkNotes,
  upsertBookmarkTagsFromAnalysis,
  type BookmarkTagRecord,
  type BookmarkTagIndex
} from './bookmark-tags.js'
import { createCuratorBackupFile } from './backup.js'
import { buildBookmarkHtmlExport } from './bookmark-html.js'
import { buildBookmarkMarkdownExport } from './bookmark-markdown.js'
import { STORAGE_KEYS } from './constants.js'
import {
  __resetContentSnapshotRepositoryForTest,
  CONTENT_FULL_TEXT_STORE,
  HEAVY_USER_DB_NAME,
  HEAVY_USER_DB_VERSION,
  compactContentFullTextStorage,
  getContentFullTextStorageUsage,
  loadContentSnapshotIndex,
  normalizeContentSnapshotIndex,
  readContentSnapshotFullText,
  removeContentSnapshotForBookmark,
  removeContentSnapshotsForBookmarks,
  saveContentSnapshotFromContext,
  saveContentSnapshotsFromContexts,
  setContentFullTextOperationsForTest,
  type ContentFullTextRecord
} from './content-snapshots.js'
import {
  CURATOR_DATA_DB_NAME,
  CURATOR_DATA_DB_VERSION,
  CURATOR_DATA_STORES,
  readCuratorDataStore,
  readCuratorDataStoreMeta,
  resetCuratorDataDbForTest,
  setCuratorDataDbFailureForTest
} from './repositories/curator-data-db.js'
import { applyBookmarkTagRecordsDeltaInRepository } from './repositories/tag-repository.js'
import { classifyBookmarkTagErrorReason } from './repositories/tag-repository.js'
import { createBookmarkRemovalQueue } from '../service-worker/bookmark-removal-queue.js'

class NonReentrantTestLockManager {
  requestCount = 0
  private queue = Promise.resolve()

  request<T>(
    name: string,
    _options: LockOptions,
    callback: (lock: Lock | null) => T | PromiseLike<T>
  ): Promise<T> {
    this.requestCount += 1
    const result = this.queue.then(() => callback({
      name,
      mode: 'exclusive'
    } as Lock))
    this.queue = result.then(() => undefined, () => undefined)
    return result
  }
}

const lockManager = new NonReentrantTestLockManager()
let storageState: Record<string, unknown> = {}
let runtimeError = ''
let failStorageSet = false
let failStorageGetError = ''

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    locks: lockManager
  }
})

Object.defineProperty(globalThis, 'indexedDB', {
  configurable: true,
  writable: true,
  value: new IDBFactory()
})

Object.defineProperty(globalThis, 'chrome', {
  configurable: true,
  value: {
    bookmarks: {
      getTree(callback: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) {
        callback([
          {
            id: '0',
            syncing: false,
            title: '',
            children: [
              {
                id: '1',
                parentId: '0',
                syncing: false,
                title: 'Bookmarks bar',
                children: [
                  {
                    id: 'bm-export',
                    parentId: '1',
                    syncing: false,
                    title: 'Export Target',
                    url: 'https://export.example/guide'
                  }
                ]
              }
            ]
          }
        ])
      }
    },
    runtime: {
      getManifest: () => ({ version: '1.6.1' }),
      get lastError() {
        return runtimeError
          ? { message: runtimeError }
          : undefined
      }
    },
    storage: {
      local: {
        get(keys: string[] | string, callback: (items: Record<string, unknown>) => void) {
          const requestedKeys = Array.isArray(keys) ? keys : [keys]
          if (failStorageGetError && requestedKeys.includes(STORAGE_KEYS.bookmarkTagIndex)) {
            runtimeError = failStorageGetError
            callback({})
            runtimeError = ''
            return
          }
          const result: Record<string, unknown> = {}
          for (const key of requestedKeys) {
            if (Object.prototype.hasOwnProperty.call(storageState, key)) {
              result[key] = structuredClone(storageState[key])
            }
          }
          callback(result)
        },
        set(payload: Record<string, unknown>, callback: () => void) {
          if (failStorageSet) {
            runtimeError = 'simulated tag compaction failure'
            callback()
            runtimeError = ''
            return
          }
          for (const [key, value] of Object.entries(payload)) {
            storageState[key] = structuredClone(value)
          }
          callback()
        },
        remove(keys: string[] | string, callback: () => void) {
          for (const key of Array.isArray(keys) ? keys : [keys]) {
            delete storageState[key]
          }
          callback()
        }
      }
    }
  } as unknown as typeof chrome
})

test('migrates legacy tag records under one non-reentrant storage lock', async () => {
  __resetBookmarkTagRepositoryForTest()
  globalThis.indexedDB = new IDBFactory()
  lockManager.requestCount = 0
  runtimeError = ''
  failStorageSet = false
  storageState = {
    [STORAGE_KEYS.bookmarkTagIndex]: {
      version: 1,
      updatedAt: 10,
      records: {
        legacy: {
          schemaVersion: 1,
          bookmarkId: 'legacy',
          url: 'https://legacy.example/',
          normalizedUrl: 'https://legacy.example/',
          duplicateKey: 'legacy.example',
          title: 'Legacy',
          path: 'Bookmarks',
          summary: '',
          contentType: '',
          topics: [],
          tags: ['legacy'],
          aliases: [],
          confidence: 1,
          source: 'imported',
          model: '',
          extraction: {
            status: '',
            source: '',
            warnings: []
          },
          generatedAt: 10,
          updatedAt: 10
        }
      }
    }
  }

  let deadlockTimer: ReturnType<typeof setTimeout> | undefined
  const loaded = await Promise.race([
    loadBookmarkTagIndex(),
    new Promise<never>((_resolve, reject) => {
      deadlockTimer = setTimeout(
        () => reject(new Error('legacy tag migration deadlocked')),
        500
      )
    })
  ]).finally(() => {
    if (deadlockTimer) {
      clearTimeout(deadlockTimer)
    }
  })

  assert.equal(loaded.records.legacy?.bookmarkId, 'legacy')
  assert.deepEqual(
    (storageState[STORAGE_KEYS.bookmarkTagIndex] as { records?: unknown }).records,
    {},
    'successful migration must compact the legacy local records'
  )
  assert.equal(
    lockManager.requestCount,
    1,
    'migration must reuse the active transaction instead of requesting the same lock again'
  )
})

test('strict tag snapshot restore rejects a failed local compaction and remains retryable', async () => {
  __resetBookmarkTagRepositoryForTest()
  globalThis.indexedDB = new IDBFactory()
  lockManager.requestCount = 0
  runtimeError = ''
  failStorageSet = false
  storageState = {}

  const snapshot = {
    version: 1,
    updatedAt: 20,
    records: {
      restored: {
        schemaVersion: 1,
        bookmarkId: 'restored',
        url: 'https://restored.example/',
        normalizedUrl: 'https://restored.example/',
        duplicateKey: 'restored.example',
        title: 'Restored',
        path: 'Bookmarks',
        summary: '',
        contentType: '',
        topics: [],
        tags: ['restored'],
        aliases: [],
        confidence: 1,
        source: 'manual',
        model: '',
        extraction: {
          status: '',
          source: '',
          warnings: []
        },
        generatedAt: 20,
        updatedAt: 20
      }
    }
  } satisfies BookmarkTagIndex

  failStorageSet = true
  await assert.rejects(
    restoreBookmarkTagIndexSnapshot(snapshot),
    /simulated tag compaction failure/
  )

  failStorageSet = false
  await restoreBookmarkTagIndexSnapshot(snapshot)

  const restored = await loadBookmarkTagIndex()
  assert.deepEqual(restored.records.restored?.tags, ['restored'])
  assert.deepEqual(
    (storageState[STORAGE_KEYS.bookmarkTagIndex] as { records?: unknown }).records,
    {},
    'successful retry must leave the local compatibility record compacted'
  )
})

test('batch tag analysis commits multiple records under one storage lock', async () => {
  resetTestStorage()

  const records = await upsertBookmarkTagsFromAnalysis([
    createTagAnalysisInput('batch-a', ['alpha']),
    createTagAnalysisInput('batch-b', ['beta'])
  ])

  assert.equal(records.length, 2)
  assert.equal(lockManager.requestCount, 1)
  const loaded = await loadBookmarkTagIndex()
  assert.deepEqual(loaded.records['batch-a']?.tags, ['alpha'])
  assert.deepEqual(loaded.records['batch-b']?.tags, ['beta'])
  const meta = await readCuratorDataStoreMeta('bookmarkTags')
  assert.equal(meta?.recordCount, 2)
})

test('record-level tag delta preserves records committed by another context', async () => {
  resetTestStorage()
  await upsertBookmarkTagsFromAnalysis([
    createTagAnalysisInput('delta-a', ['alpha']),
    createTagAnalysisInput('delta-b', ['beta'])
  ])
  const current = await loadBookmarkTagIndex()
  const staleIndex: BookmarkTagIndex = {
    ...current,
    records: {
      'delta-a': current.records['delta-a']
    }
  }
  const record = buildBookmarkTagRecord(createTagAnalysisInput('delta-c', ['gamma']))
  assert.ok(record)

  await applyBookmarkTagRecordsDeltaInRepository(staleIndex, {
    upserts: [record as BookmarkTagRecord],
    updatedAt: Date.now()
  })

  const loaded = await loadBookmarkTagIndex()
  assert.deepEqual(Object.keys(loaded.records).sort(), ['delta-a', 'delta-b', 'delta-c'])
  const meta = await readCuratorDataStoreMeta('bookmarkTags')
  assert.equal(meta?.recordCount, 3)
})

test('batch snapshots use one blob batch and one index transaction', async () => {
  resetTestStorage({ snapshots: true })
  const blobs = new Map<string, ContentFullTextRecord>()
  let putManyCalls = 0
  const restoreOperations = setContentFullTextOperationsForTest({
    putMany: async (records) => {
      putManyCalls += 1
      for (const record of records) {
        blobs.set(record.snapshotId, structuredClone(record))
      }
    },
    deleteMany: async (snapshotIds) => {
      for (const snapshotId of snapshotIds) {
        blobs.delete(snapshotId)
      }
    }
  })

  try {
    const records = await saveContentSnapshotsFromContexts([
      createSnapshotInput('snapshot-a', 100),
      createSnapshotInput('snapshot-b', 101)
    ])

    assert.equal(records.length, 2)
    assert.equal(putManyCalls, 1)
    assert.equal(blobs.size, 2)
    assert.equal(lockManager.requestCount, 1)
    const loaded = await loadContentSnapshotIndex()
    assert.deepEqual(Object.keys(loaded.records).sort(), ['snapshot-a', 'snapshot-b'])
    const meta = await readCuratorDataStoreMeta('contentSnapshots')
    assert.equal(meta?.recordCount, 2)
  } finally {
    restoreOperations()
  }
})

test('failed snapshot index commit removes the new blob and preserves the previous blob', async () => {
  resetTestStorage({ snapshots: true })
  const blobs = new Map<string, ContentFullTextRecord>()
  const deletedSnapshotIds: string[] = []
  const restoreOperations = setContentFullTextOperationsForTest({
    putMany: async (records) => {
      for (const record of records) {
        blobs.set(record.snapshotId, structuredClone(record))
      }
    },
    deleteMany: async (snapshotIds) => {
      deletedSnapshotIds.push(...snapshotIds)
      for (const snapshotId of snapshotIds) {
        blobs.delete(snapshotId)
      }
    }
  })

  try {
    const previous = await saveContentSnapshotFromContext(
      createSnapshotInput('snapshot-replace', 200)
    )
    assert.ok(previous?.fullTextRef)
    const previousFullTextRef = previous?.fullTextRef || ''

    failStorageSet = true
    setCuratorDataDbFailureForTest((operation) => (
      operation === 'apply-delta-with-meta'
        ? new Error('simulated snapshot index failure')
        : null
    ))
    await assert.rejects(
      saveContentSnapshotFromContext(createSnapshotInput('snapshot-replace', 201)),
      /simulated tag compaction failure/
    )

    failStorageSet = false
    setCuratorDataDbFailureForTest(null)
    const afterFailure = await loadContentSnapshotIndex()
    assert.equal(afterFailure.records['snapshot-replace']?.fullTextRef, previousFullTextRef)
    assert.equal(blobs.has(previousFullTextRef), true)
    assert.equal(blobs.has('snapshot-snapshot-replace-201'), false)
    assert.equal(deletedSnapshotIds.includes(previousFullTextRef), false)

    const saved = await saveContentSnapshotFromContext(
      createSnapshotInput('snapshot-replace', 202)
    )
    assert.equal(saved?.fullTextRef, 'snapshot-snapshot-replace-202')
    assert.equal(blobs.has(previousFullTextRef), false)
    assert.equal(blobs.has('snapshot-snapshot-replace-202'), true)
  } finally {
    failStorageSet = false
    setCuratorDataDbFailureForTest(null)
    restoreOperations()
  }
})

test('a bookmark removal burst shares two index transactions and keeps surviving records and blobs', async () => {
  resetTestStorage({ snapshots: true })
  const blobs = new Map<string, ContentFullTextRecord>()
  const deletedBatches: string[][] = []
  const restoreOperations = setContentFullTextOperationsForTest({
    putMany: async (records) => {
      for (const record of records) blobs.set(record.snapshotId, record)
    },
    deleteMany: async (snapshotIds) => {
      deletedBatches.push(snapshotIds)
      for (const snapshotId of snapshotIds) blobs.delete(snapshotId)
    }
  })

  try {
    const bookmarkIds = ['cleanup-a', 'cleanup-b', 'cleanup-c', 'cleanup-keep']
    await upsertBookmarkTagsFromAnalysis(bookmarkIds.map((id) => createTagAnalysisInput(id, ['tag'])))
    await saveContentSnapshotsFromContexts(bookmarkIds.map((id, index) => createSnapshotInput(id, 500 + index)))
    const beforeTags = await loadBookmarkTagIndex()
    const beforeSnapshots = await loadContentSnapshotIndex()
    const batches: string[][] = []
    const enqueue = createBookmarkRemovalQueue(async (ids) => {
      batches.push(ids)
      await Promise.all([
        removeBookmarkTagRecords(ids),
        removeContentSnapshotsForBookmarks(ids, 600)
      ])
    })

    lockManager.requestCount = 0
    await Promise.all(['cleanup-a', 'cleanup-b', 'cleanup-c', 'cleanup-b', 'missing'].map(enqueue))
    assert.equal(lockManager.requestCount, 2, 'a burst should acquire each index write lock once')
    assert.deepEqual(batches, [['cleanup-a', 'cleanup-b', 'cleanup-c', 'missing']])
    assert.equal(deletedBatches.length, 1)
    assert.equal(deletedBatches[0]?.length, 3)
    const afterTags = await loadBookmarkTagIndex()
    const afterSnapshots = await loadContentSnapshotIndex()
    assert.deepEqual(Object.keys(afterTags.records), ['cleanup-keep'])
    assert.deepEqual(Object.keys(afterSnapshots.records), ['cleanup-keep'])
    assert.deepEqual(afterTags.records['cleanup-keep'], beforeTags.records['cleanup-keep'])
    assert.deepEqual(afterSnapshots.records['cleanup-keep'], beforeSnapshots.records['cleanup-keep'])
    assert.deepEqual([...blobs.keys()], [beforeSnapshots.records['cleanup-keep'].fullTextRef])
    assert.equal((await readCuratorDataStoreMeta('bookmarkTags'))?.recordCount, 1)
    assert.equal((await readCuratorDataStoreMeta('contentSnapshots'))?.recordCount, 1)

    assert.equal(await removeContentSnapshotForBookmark('missing'), false)
    assert.equal(await removeContentSnapshotForBookmark('cleanup-keep'), true)
    const emptyTags = await removeBookmarkTagRecord('cleanup-keep')
    assert.deepEqual(emptyTags.records, {})
  } finally {
    restoreOperations()
  }
})

test('removal events arriving during a failed batch are drained and later batches remain usable', async () => {
  const batches: string[][] = []
  let finishFirst: (() => void) | undefined
  const firstBatchWait = new Promise<void>((resolve) => { finishFirst = resolve })
  const enqueue = createBookmarkRemovalQueue(async (ids) => {
    batches.push(ids)
    if (batches.length === 1) {
      await firstBatchWait
      throw new Error('failed first cleanup')
    }
  })
  const first = enqueue('first')
  await Promise.resolve()
  const second = enqueue('second')
  enqueue('second')
  const third = enqueue('third')
  const rejected = assert.rejects(Promise.all([first, second, third]), /failed first cleanup/)
  finishFirst?.()
  await rejected
  assert.deepEqual(batches, [['first'], ['second', 'third']])
  await enqueue('later')
  assert.deepEqual(batches, [['first'], ['second', 'third'], ['later']])
})

test('a failed bulk snapshot removal leaves its full text available until a successful retry', async () => {
  resetTestStorage({ snapshots: true })
  const deletedIds: string[] = []
  const restoreOperations = setContentFullTextOperationsForTest({
    putMany: async () => {},
    deleteMany: async (ids) => { deletedIds.push(...ids) }
  })
  try {
    const saved = await saveContentSnapshotsFromContexts([
      createSnapshotInput('retry-a', 700),
      createSnapshotInput('retry-b', 701)
    ])
    failStorageSet = true
    setCuratorDataDbFailureForTest((operation) => operation === 'apply-delta-with-meta'
      ? new Error('simulated cleanup index failure')
      : null)
    await assert.rejects(removeContentSnapshotsForBookmarks(['retry-a', 'retry-b']), /simulated tag compaction failure/)
    assert.deepEqual(deletedIds, [], 'the index must commit before its full text is discarded')
    failStorageSet = false
    setCuratorDataDbFailureForTest(null)
    const afterFailure = await loadContentSnapshotIndex()
    assert.equal(Object.keys(afterFailure.records).length, 2)
    assert.equal(await removeContentSnapshotsForBookmarks(['retry-a', 'retry-b']), 2)
    assert.deepEqual(deletedIds.sort(), saved.map((record) => record.fullTextRef).sort())
  } finally {
    failStorageSet = false
    setCuratorDataDbFailureForTest(null)
    restoreOperations()
  }
})

test('bulk tag removal remains ordered with queued upserts', async () => {
  resetTestStorage()
  await upsertBookmarkTagsFromAnalysis([
    createTagAnalysisInput('ordered-remove', ['old']),
    createTagAnalysisInput('ordered-keep', ['keep'])
  ])
  await Promise.all([
    removeBookmarkTagRecords(['ordered-remove']),
    upsertBookmarkTagsFromAnalysis([createTagAnalysisInput('ordered-new', ['new'])])
  ])
  assert.deepEqual(Object.keys((await loadBookmarkTagIndex()).records).sort(), ['ordered-keep', 'ordered-new'])
})

test('an empty tag fallback remains authoritative after the last record is deleted', async (t) => {
  resetTestStorage()
  await upsertBookmarkTagsFromAnalysis([createTagAnalysisInput('last-tag', ['private'])])
  const before = await loadBookmarkTagIndex()
  t.mock.method(Date, 'now', () => before.updatedAt)
  setCuratorDataDbFailureForTest(operation => operation === 'apply-delta-with-meta'
    ? new Error('simulated IndexedDB write failure') : null)
  try {
    await removeBookmarkTagRecord('last-tag')
    assert.deepEqual((storageState[STORAGE_KEYS.bookmarkTagIndex] as BookmarkTagIndex).records, {})
    setCuratorDataDbFailureForTest(null)
    __resetBookmarkTagRepositoryForTest()
    assert.deepEqual((await loadBookmarkTagIndex()).records, {}, 'deleted tags must not reappear from the older IndexedDB copy')
    assert.equal((await readCuratorDataStoreMeta('bookmarkTags'))?.recordCount, 0)
  } finally {
    setCuratorDataDbFailureForTest(null)
  }
})

test('an empty snapshot fallback does not resurrect a record after its full text was removed', async () => {
  resetTestStorage({ snapshots: true })
  const blobs = new Map<string, ContentFullTextRecord>()
  const restoreOperations = setContentFullTextOperationsForTest({
    putMany: async records => { for (const record of records) blobs.set(record.snapshotId, record) },
    deleteMany: async ids => { for (const id of ids) blobs.delete(id) }
  })
  try {
    await saveContentSnapshotFromContext(createSnapshotInput('last-snapshot', 800))
    const before = await loadContentSnapshotIndex()
    setCuratorDataDbFailureForTest(operation => operation === 'apply-delta-with-meta'
      ? new Error('simulated IndexedDB write failure') : null)
    assert.equal(await removeContentSnapshotForBookmark('last-snapshot', before.updatedAt), true)
    assert.equal(blobs.size, 0)
    setCuratorDataDbFailureForTest(null)
    __resetContentSnapshotRepositoryForTest()
    assert.deepEqual((await loadContentSnapshotIndex()).records, {}, 'deleted snapshots must stay deleted on reload')
    assert.equal((await readCuratorDataStoreMeta('contentSnapshots'))?.recordCount, 0)
  } finally {
    setCuratorDataDbFailureForTest(null)
    restoreOperations()
  }
})

test('compacted local metadata is never mistaken for an intentional empty tag index', async () => {
  resetTestStorage()
  await upsertBookmarkTagsFromAnalysis([createTagAnalysisInput('keep-tag', ['keep'])])
  const before = await loadBookmarkTagIndex()
  storageState[STORAGE_KEYS.bookmarkTagIndex] = {
    ...(storageState[STORAGE_KEYS.bookmarkTagIndex] as object), updatedAt: before.updatedAt + 1
  }
  assert.deepEqual((await loadBookmarkTagIndex()).records, before.records)
})

test('allows empty library and valid legacy copy while rejecting unreadable migrated or incomplete primary store', async (t) => {
  resetTestStorage()
  const warnings: unknown[][] = []
  t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args) })

  const emptyIndex = await loadBookmarkTagIndex()
  assert.deepEqual(emptyIndex.records, {})
  const emptyBackup = await createCuratorBackupFile('manual', 1000)
  assert.deepEqual(emptyBackup.storage.bookmarkTagIndex.records, {})

  const legacyNotes = '第一行旧副本备注\n第二行旧副本备注'
  const legacyRecord = buildBookmarkTagRecord({
    bookmark: { id: 'bm-export', title: 'Export Target', url: 'https://export.example/guide', path: 'Bookmarks bar' },
    analysis: { tags: ['legacy-tag'], summary: '', confidence: 1 },
    source: 'manual',
    now: 1200
  })
  assert.ok(legacyRecord)
  storageState[STORAGE_KEYS.bookmarkTagIndex] = {
    version: 1,
    updatedAt: 1200,
    records: {
      'bm-export': { ...legacyRecord, manualTags: ['legacy-tag'], notes: legacyNotes }
    }
  }
  const workingIdb = globalThis.indexedDB
  const failingOpenIdb = createFailingOpenIndexedDb('simulated IDB open failure')
  __resetBookmarkTagRepositoryForTest()
  globalThis.indexedDB = failingOpenIdb
  try {
    const fallbackIndex = await loadBookmarkTagIndex()
    assert.deepEqual(fallbackIndex.records['bm-export']?.manualTags, ['legacy-tag'])
    assert.equal(fallbackIndex.records['bm-export']?.notes, legacyNotes)
  } finally {
    globalThis.indexedDB = workingIdb
    __resetBookmarkTagRepositoryForTest()
  }
  const migratedIndex = await loadBookmarkTagIndex()
  assert.equal(migratedIndex.records['bm-export']?.notes, legacyNotes)
  assert.equal((storageState[STORAGE_KEYS.bookmarkTagIndex] as { migratedTo?: string; recordCount?: number }).migratedTo, 'indexedDB')
  assert.equal((storageState[STORAGE_KEYS.bookmarkTagIndex] as { recordCount?: number }).recordCount, 1)

  const secretNote = '多行秘密备注首行\n多行秘密备注次行'
  await saveManualBookmarkTags(
    { id: 'bm-export', title: 'Export Target', url: 'https://export.example/guide', path: 'Bookmarks bar' },
    ['verified-tag'],
    2000
  )
  await setBookmarkNotes(
    { id: 'bm-export', title: 'Export Target', url: 'https://export.example/guide', path: 'Bookmarks bar' },
    secretNote,
    2100
  )
  assert.equal((storageState[STORAGE_KEYS.bookmarkTagIndex] as { migratedTo?: string; recordCount?: number }).recordCount, 1)

  warnings.length = 0
  storageState[STORAGE_KEYS.newTabActivity] = { pinnedIds: [], records: {} }
  __resetBookmarkTagRepositoryForTest()
  globalThis.indexedDB = failingOpenIdb
  await assert.rejects(() => loadBookmarkTagIndex(), /无法读取标签与备注数据/)
  await assert.rejects(() => createCuratorBackupFile('manual', 2200), /无法读取标签与备注数据/)
  assert.ok(warnings.length >= 2)
  const loggedText = JSON.stringify(warnings)
  assert.match(loggedText, /tag-repository:read-indexeddb/)
  assert.doesNotMatch(loggedText, /多行秘密备注|verified-tag|export\.example/)

  __resetBookmarkTagRepositoryForTest()
  globalThis.indexedDB = {
    open() { throw new Error('sync open denied for https://secret-leak.example/item 机密首行\n机密次行') }
  } as unknown as IDBFactory
  warnings.length = 0
  await assert.rejects(() => loadBookmarkTagIndex(), /无法读取标签与备注数据/)
  assert.doesNotMatch(JSON.stringify(warnings), /secret-leak\.example|机密首行|机密次行/)

  globalThis.indexedDB = workingIdb
  const recovered = await loadBookmarkTagIndex()
  assert.deepEqual(recovered.records['bm-export']?.manualTags, ['verified-tag'])
  assert.equal(recovered.records['bm-export']?.notes, secretNote)
  const fullBackup = await createCuratorBackupFile('manual', 2300)
  assert.equal(fullBackup.storage.bookmarkTagIndex.records['bm-export']?.notes, secretNote)
  const tree = await new Promise<chrome.bookmarks.BookmarkTreeNode[]>((resolve) => chrome.bookmarks.getTree(resolve))
  const markdown = buildBookmarkMarkdownExport(tree, { tagsByBookmarkId: recovered.records })
  assert.match(markdown, /`#verified-tag`/)
  assert.match(markdown, /> 笔记：多行秘密备注首行\n  > 多行秘密备注次行/)
  const html = buildBookmarkHtmlExport(tree, {
    metadataByBookmarkId: {
      'bm-export': { tags: recovered.records['bm-export']?.manualTags, notes: recovered.records['bm-export']?.notes }
    }
  })
  assert.match(html, /TAGS="verified-tag"/)
  assert.match(html, /<DD>多行秘密备注首行&#10;多行秘密备注次行/)

  __resetBookmarkTagRepositoryForTest()
  globalThis.indexedDB = new IDBFactory()
  await assert.rejects(() => loadBookmarkTagIndex(), /缺少已迁移记录/)
  __resetBookmarkTagRepositoryForTest()
  globalThis.indexedDB = undefined as unknown as IDBFactory
  await assert.rejects(() => loadBookmarkTagIndex(), /主库当前不可用/)

  globalThis.indexedDB = workingIdb
  __resetBookmarkTagRepositoryForTest()
  await bumpIndexedDbMetaRecordCount(3)
  await assert.rejects(() => loadBookmarkTagIndex(), /记录不完整/)
  await bumpIndexedDbMetaRecordCount(1)

  await removeBookmarkTagRecord('bm-export')
  assert.deepEqual((await loadBookmarkTagIndex()).records, {})
  assert.equal((await readCuratorDataStoreMeta('bookmarkTags'))?.recordCount, 0)
})

test('fallback write after IDB read failure does not resurrect a deleted last record', async () => {
  resetTestStorage()
  await upsertBookmarkTagsFromAnalysis([createTagAnalysisInput('rec-a', ['alpha'])])
  setCuratorDataDbFailureForTest(op => op === 'apply-delta-with-meta' ? new Error('write failed') : null)
  try {
    await removeBookmarkTagRecord('rec-a')
  } finally {
    setCuratorDataDbFailureForTest(null)
  }
  assert.deepEqual((storageState[STORAGE_KEYS.bookmarkTagIndex] as BookmarkTagIndex).records, {})
  const workingIdb = globalThis.indexedDB
  let failReads = true
  const readFailingIdb = {
    open(name: string, version?: number) {
      const req = workingIdb.open(name, version)
      const origAdd = req.addEventListener.bind(req)
      req.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject) => {
        if (type !== 'success') return origAdd(type, listener)
        return origAdd(type, () => {
          const db = req.result
          const origTx = db.transaction.bind(db)
          db.transaction = ((storeNames: string | string[], mode?: IDBTransactionMode) => {
            if (failReads && mode === 'readonly') {
              failReads = false
              throw new DOMException('read failed https://secret-leak.example 机密备注', 'UnknownError')
            }
            return origTx(storeNames, mode)
          }) as typeof db.transaction
          if (typeof listener === 'function') listener.call(req, new Event('success'))
          else listener.handleEvent(new Event('success'))
        })
      }) as typeof req.addEventListener
      return req
    }
  } as unknown as IDBFactory
  __resetBookmarkTagRepositoryForTest()
  globalThis.indexedDB = readFailingIdb
  try {
    await upsertBookmarkTagsFromAnalysis([createTagAnalysisInput('rec-b', ['beta'])])
  } finally {
    globalThis.indexedDB = workingIdb
    __resetBookmarkTagRepositoryForTest()
  }
  const loaded = await loadBookmarkTagIndex()
  assert.deepEqual(Object.keys(loaded.records), ['rec-b'])
  const backup = await createCuratorBackupFile('manual', 3000)
  assert.deepEqual(Object.keys(backup.storage.bookmarkTagIndex.records), ['rec-b'])
})

test('rejects corrupt local records, orphan IDB rows, marker conflicts, and unreadable local fallback without leaking error text', async (t) => {
  resetTestStorage()
  const warnings: unknown[][] = []
  t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args) })
  storageState[STORAGE_KEYS.newTabActivity] = { pinnedIds: [], records: {} }

  await saveManualBookmarkTags(
    { id: 'bm-export', title: 'Export Target', url: 'https://export.example/guide', path: 'Bookmarks bar' },
    ['keep-tag'],
    1000
  )
  await setBookmarkNotes(
    { id: 'bm-export', title: 'Export Target', url: 'https://export.example/guide', path: 'Bookmarks bar' },
    '初始备注',
    1100
  )
  const validIndex = await loadBookmarkTagIndex()

  storageState[STORAGE_KEYS.bookmarkTagIndex] = {
    version: 1,
    updatedAt: validIndex.updatedAt + 100,
    records: {
      'bm-export': { bookmarkId: 'bm-export', tags: ['corrupt-tag'], notes: '缺网址记录' }
    }
  }
  await assert.rejects(() => loadBookmarkTagIndex(), /本地标签与备注副本已损坏/)
  await assert.rejects(() => createCuratorBackupFile('manual', 2000), /本地标签与备注副本已损坏/)
  assert.equal((await readCuratorDataStoreMeta('bookmarkTags'))?.recordCount, 1)

  storageState[STORAGE_KEYS.bookmarkTagIndex] = {
    version: 1,
    updatedAt: validIndex.updatedAt + 200,
    records: null
  }
  await assert.rejects(() => loadBookmarkTagIndex(), /本地标签与备注副本已损坏/)
  assert.equal((await readCuratorDataStoreMeta('bookmarkTags'))?.recordCount, 1)

  delete storageState[STORAGE_KEYS.bookmarkTagIndex]
  await deleteIndexedDbMetadataKey('bookmarkTags')
  await assert.rejects(() => loadBookmarkTagIndex(), /记录不完整/)
  await assert.rejects(() => createCuratorBackupFile('manual', 2100), /记录不完整/)

  resetTestStorage()
  storageState[STORAGE_KEYS.newTabActivity] = { pinnedIds: [], records: {} }
  await upsertBookmarkTagsFromAnalysis([createTagAnalysisInput('bm-export', ['v1'])])
  await removeBookmarkTagRecord('bm-export')
  const zeroMeta = await readCuratorDataStoreMeta('bookmarkTags')
  assert.ok(zeroMeta)
  storageState[STORAGE_KEYS.bookmarkTagIndex] = {
    version: 1,
    updatedAt: zeroMeta.updatedAt + 10,
    records: {},
    migratedTo: 'indexedDB',
    repository: 'bookmarkTags',
    recordCount: 1
  }
  await assert.rejects(() => loadBookmarkTagIndex(), /与本地迁移标记不一致/)

  storageState[STORAGE_KEYS.bookmarkTagIndex] = {
    version: 1,
    updatedAt: zeroMeta.updatedAt - 1,
    records: {},
    migratedTo: 'indexedDB',
    repository: 'bookmarkTags',
    recordCount: 1
  }
  assert.deepEqual((await loadBookmarkTagIndex()).records, {})

  resetTestStorage()
  storageState[STORAGE_KEYS.newTabActivity] = { pinnedIds: [], records: {} }
  await setBookmarkNotes(
    { id: 'bm-export', title: 'Export Target', url: 'https://export.example/guide', path: 'Bookmarks bar' },
    '旧备注',
    1000
  )
  setCuratorDataDbFailureForTest(op => op === 'apply-delta-with-meta' ? new Error('idb write fail') : null)
  try {
    await setBookmarkNotes(
      { id: 'bm-export', title: 'Export Target', url: 'https://export.example/guide', path: 'Bookmarks bar' },
      '唯一最新备注\n第二行',
      1100
    )
  } finally {
    setCuratorDataDbFailureForTest(null)
  }
  warnings.length = 0
  failStorageGetError = 'local read failed https://export.example/guide 唯一最新备注\n第二行'
  try {
    await assert.rejects(() => loadBookmarkTagIndex(), /无法读取本地标签与备注状态/)
    await assert.rejects(() => createCuratorBackupFile('manual', 2500), /无法读取本地标签与备注状态/)
  } finally {
    failStorageGetError = ''
  }
  assert.doesNotMatch(JSON.stringify(warnings), /export\.example|唯一最新备注|第二行/)
  const afterRecover = await loadBookmarkTagIndex()
  assert.equal(afterRecover.records['bm-export']?.notes, '唯一最新备注\n第二行')
})

test('enforces strict local/IDB integrity, bidirectional markers, orphan reconciliation, and finite log whitelist', async (t) => {
  resetTestStorage()
  const warnings: unknown[][] = []
  t.mock.method(console, 'warn', (...args: unknown[]) => { warnings.push(args) })
  storageState[STORAGE_KEYS.newTabActivity] = { pinnedIds: [], records: {} }

  const bmA = { id: 'bm-export', title: 'Export Target', url: 'https://export.example/guide', path: 'Bookmarks bar' }
  const bmB = { id: 'bm-second', title: 'Second Target', url: 'https://second.example/doc', path: 'Bookmarks bar' }
  await saveManualBookmarkTags(bmA, ['tag-a'], 1000)
  await setBookmarkNotes(bmA, '备注A首行\n备注A次行', 1050)
  await saveManualBookmarkTags(bmB, ['tag-b'], 1100)
  await setBookmarkNotes(bmB, '备注B首行\n备注B次行', 1150)
  const twoRecordIndex = await loadBookmarkTagIndex()
  assert.equal(Object.keys(twoRecordIndex.records).length, 2)

  storageState[STORAGE_KEYS.bookmarkTagIndex] = {
    version: 1,
    updatedAt: twoRecordIndex.updatedAt + 50,
    migratedTo: 'indexedDB',
    recordCount: 2,
    records: { 'bm-export': twoRecordIndex.records['bm-export'] }
  }
  await assert.rejects(() => loadBookmarkTagIndex(), /本地标签与备注副本已损坏/)
  assert.equal((await readCuratorDataStoreMeta('bookmarkTags'))?.recordCount, 2)

  storageState[STORAGE_KEYS.bookmarkTagIndex] = {
    version: 1,
    updatedAt: twoRecordIndex.updatedAt + 60,
    records: {
      'bm-export': {
        ...twoRecordIndex.records['bm-export'],
        manualTags: { broken: true },
        notes: { broken: true }
      }
    }
  }
  await assert.rejects(() => loadBookmarkTagIndex(), /本地标签与备注副本已损坏/)
  assert.equal((await readCuratorDataStoreMeta('bookmarkTags'))?.recordCount, 2)

  storageState[STORAGE_KEYS.bookmarkTagIndex] = {
    version: 1,
    records: {
      'bm-export': { bookmarkId: 'bm-export', url: 'https://export.example/guide', tags: ['stale-only'] }
    }
  }
  const preserved = await loadBookmarkTagIndex()
  assert.deepEqual(Object.keys(preserved.records).sort(), ['bm-export', 'bm-second'])
  assert.equal(preserved.records['bm-second']?.notes, '备注B首行\n备注B次行')

  storageState[STORAGE_KEYS.bookmarkTagIndex] = {
    version: 1,
    updatedAt: twoRecordIndex.updatedAt + 100,
    migratedTo: 'indexedDB',
    repository: 'bookmarkTags',
    recordCount: 1,
    records: {}
  }
  await assert.rejects(() => loadBookmarkTagIndex(), /与本地迁移标记不一致/)

  const workingIdb = globalThis.indexedDB
  __resetBookmarkTagRepositoryForTest()
  globalThis.indexedDB = undefined as unknown as IDBFactory
  storageState[STORAGE_KEYS.bookmarkTagIndex] = {
    version: 1,
    updatedAt: twoRecordIndex.updatedAt + 120,
    migratedTo: 'indexedDB',
    repository: 'bookmarkTags',
    recordCount: 'not-a-count',
    records: {}
  }
  await assert.rejects(() => loadBookmarkTagIndex(), /本地标签与备注副本已损坏/)
  globalThis.indexedDB = workingIdb
  __resetBookmarkTagRepositoryForTest()

  delete storageState[STORAGE_KEYS.bookmarkTagIndex]
  await putRawIndexedDbTagRow({ bookmarkId: 'bm-corrupt', notes: '不应丢失的孤立备注' })
  await bumpIndexedDbMetaRecordCount(2)
  await assert.rejects(() => loadBookmarkTagIndex(), /记录不完整/)
  await deleteRawIndexedDbTagRow('bm-corrupt')

  await deleteIndexedDbMetadataKey('bookmarkTags')
  storageState[STORAGE_KEYS.bookmarkTagIndex] = {
    version: 1,
    updatedAt: twoRecordIndex.updatedAt,
    records: {
      'bm-export': { ...twoRecordIndex.records['bm-export'], notes: '不一致备注' },
      'bm-second': twoRecordIndex.records['bm-second']
    }
  }
  await assert.rejects(() => loadBookmarkTagIndex(), /记录不完整/)
  assert.equal(await readCuratorDataStoreMeta('bookmarkTags'), null)

  storageState[STORAGE_KEYS.bookmarkTagIndex] = {
    version: 1,
    updatedAt: twoRecordIndex.updatedAt,
    records: twoRecordIndex.records
  }
  const reconciled = await loadBookmarkTagIndex()
  assert.equal(reconciled.records['bm-export']?.notes, '备注A首行\n备注A次行')
  assert.equal(reconciled.records['bm-second']?.notes, '备注B首行\n备注B次行')
  assert.equal((await readCuratorDataStoreMeta('bookmarkTags'))?.recordCount, 2)

  const secretCodeError = Object.assign(new Error('secret'), { code: 'tag-repository:patient-consent-note' })
  assert.equal(classifyBookmarkTagErrorReason(secretCodeError), 'storage-read-error')
  assert.equal(
    classifyBookmarkTagErrorReason(secretCodeError, { allowGenericErrorNames: true, fallback: 'unknown-error' }),
    'unknown-error'
  )
  assert.equal(
    classifyBookmarkTagErrorReason(Object.assign(new Error('secret'), { code: 'tag-repository:read-indexeddb' }), {
      allowGenericErrorNames: true,
      fallback: 'unknown-error'
    }),
    'tag-repository:read-indexeddb'
  )
  warnings.length = 0
  __resetBookmarkTagRepositoryForTest()
  globalThis.indexedDB = {
    open() { throw secretCodeError }
  } as unknown as IDBFactory
  try {
    await assert.rejects(() => loadBookmarkTagIndex(), /无法读取标签与备注数据/)
  } finally {
    globalThis.indexedDB = workingIdb
    __resetBookmarkTagRepositoryForTest()
  }
  assert.doesNotMatch(JSON.stringify(warnings), /patient-consent-note|secret/)
})

test('respects container updatedAt, rejects same-count stale IDB against revision marker, and reconciles valid local copies', async (t) => {
  resetTestStorage()
  t.mock.method(console, 'warn', () => {})
  storageState[STORAGE_KEYS.newTabActivity] = { pinnedIds: [], records: {} }

  const workingIdb = globalThis.indexedDB
  const containerTime = Date.now()
  const futureRowTime = containerTime + 60_000
  const fastClockRecord = buildBookmarkTagRecord({
    bookmark: { id: 'bm-fast', title: 'Fast Clock', url: 'https://fast.example/item', path: 'Bookmarks bar' },
    analysis: { tags: ['fast'], summary: '', confidence: 1 },
    source: 'manual',
    now: futureRowTime
  })
  assert.ok(fastClockRecord)
  fastClockRecord.notes = '不应复活的备注'
  fastClockRecord.notesUpdatedAt = futureRowTime

  __resetBookmarkTagRepositoryForTest()
  globalThis.indexedDB = undefined as unknown as IDBFactory
  await saveBookmarkTagIndex({
    version: 1,
    updatedAt: containerTime,
    records: { 'bm-fast': fastClockRecord }
  })
  globalThis.indexedDB = workingIdb
  __resetBookmarkTagRepositoryForTest()
  failStorageSet = true
  try {
    assert.equal(Object.keys((await loadBookmarkTagIndex()).records).length, 1)
    await removeBookmarkTagRecord('bm-fast')
    const afterDelete = await loadBookmarkTagIndex()
    assert.deepEqual(afterDelete.records, {})
    assert.equal((await readCuratorDataStoreMeta('bookmarkTags'))?.recordCount, 0)
    const backup = await createCuratorBackupFile('manual', futureRowTime + 1000)
    assert.deepEqual(backup.storage.bookmarkTagIndex.records, {})
  } finally {
    failStorageSet = false
  }

  resetTestStorage()
  storageState[STORAGE_KEYS.newTabActivity] = { pinnedIds: [], records: {} }
  const bmEdit = { id: 'bm-edit', title: 'Editable', url: 'https://edit.example/doc', path: 'Bookmarks bar' }
  await saveManualBookmarkTags(bmEdit, ['edit-tag'], 1000)
  await setBookmarkNotes(bmEdit, '旧单行备注', 1050)
  const beforeEditIndex = await loadBookmarkTagIndex()
  const beforeEditMeta = await readCuratorDataStoreMeta('bookmarkTags')
  assert.ok(beforeEditMeta?.revision)
  await setBookmarkNotes(bmEdit, '新首行备注\n新次行备注', 1200)
  const afterEditMarker = structuredClone(storageState[STORAGE_KEYS.bookmarkTagIndex])
  const afterEditIndex = await loadBookmarkTagIndex()
  const afterEditMeta = await readCuratorDataStoreMeta('bookmarkTags')
  assert.ok(afterEditMeta?.revision && afterEditMeta.revision !== beforeEditMeta.revision)

  await putRawIndexedDbTagRow(beforeEditIndex.records['bm-edit'] as unknown as Record<string, unknown>)
  await putRawIndexedDbMetadata(beforeEditMeta as unknown as Record<string, unknown>)
  storageState[STORAGE_KEYS.bookmarkTagIndex] = afterEditMarker
  await assert.rejects(() => loadBookmarkTagIndex(), /与本地迁移标记不一致/)
  await assert.rejects(() => createCuratorBackupFile('manual', 1300), /与本地迁移标记不一致/)

  await putRawIndexedDbTagRow(afterEditIndex.records['bm-edit'] as unknown as Record<string, unknown>)
  await putRawIndexedDbMetadata(afterEditMeta as unknown as Record<string, unknown>)
  assert.equal((await loadBookmarkTagIndex()).records['bm-edit']?.notes, '新首行备注\n新次行备注')

  await bumpIndexedDbMetaRecordCount(-1)
  storageState[STORAGE_KEYS.bookmarkTagIndex] = {
    version: 1,
    updatedAt: afterEditIndex.updatedAt,
    records: {
      'bm-edit': { ...afterEditIndex.records['bm-edit'], notes: '篡改备注' }
    }
  }
  await assert.rejects(() => loadBookmarkTagIndex(), /记录不完整/)

  storageState[STORAGE_KEYS.bookmarkTagIndex] = {
    version: 1,
    updatedAt: afterEditIndex.updatedAt - 10,
    records: {
      'bm-edit': afterEditIndex.records['bm-edit'],
      'bm-fast': fastClockRecord
    }
  }
  await assert.rejects(() => loadBookmarkTagIndex(), /记录不完整/)

  storageState[STORAGE_KEYS.bookmarkTagIndex] = {
    version: 1,
    updatedAt: afterEditIndex.updatedAt,
    records: {
      'bm-edit': afterEditIndex.records['bm-edit'],
      'bm-fast': fastClockRecord
    }
  }
  await assert.rejects(() => loadBookmarkTagIndex(), /记录不完整/)

  await putRawIndexedDbMetadata({
    ...afterEditMeta,
    prevRevisions: [123]
  } as Record<string, unknown>)
  storageState[STORAGE_KEYS.bookmarkTagIndex] = {
    version: 1,
    updatedAt: afterEditIndex.updatedAt,
    records: {
      'bm-edit': afterEditIndex.records['bm-edit'],
      'bm-fast': fastClockRecord
    }
  }
  await assert.rejects(() => loadBookmarkTagIndex(), /记录不完整/)

  await bumpIndexedDbMetaRecordCount(-1)
  storageState[STORAGE_KEYS.bookmarkTagIndex] = {
    version: 1,
    updatedAt: afterEditIndex.updatedAt,
    records: { 'bm-edit': afterEditIndex.records['bm-edit'] }
  }
  const reconciledBadMeta = await loadBookmarkTagIndex()
  assert.equal(reconciledBadMeta.records['bm-edit']?.notes, '新首行备注\n新次行备注')
  assert.equal((await readCuratorDataStoreMeta('bookmarkTags'))?.recordCount, 1)

  setCuratorDataDbFailureForTest(op => op === 'apply-delta-with-meta' ? new Error('write failed') : null)
  try {
    await removeBookmarkTagRecord('bm-edit')
  } finally {
    setCuratorDataDbFailureForTest(null)
  }
  const newerEmptyLocal = structuredClone(storageState[STORAGE_KEYS.bookmarkTagIndex]) as BookmarkTagIndex
  assert.deepEqual(newerEmptyLocal.records, {})
  await deleteRawIndexedDbTagRow('bm-edit')
  assert.equal((await readCuratorDataStoreMeta('bookmarkTags'))?.recordCount, 1)

  storageState[STORAGE_KEYS.bookmarkTagIndex] = { version: 1, updatedAt: 1, records: {} }
  await assert.rejects(() => loadBookmarkTagIndex(), /记录不完整/)

  storageState[STORAGE_KEYS.bookmarkTagIndex] = newerEmptyLocal
  const deletedEmpty = await loadBookmarkTagIndex()
  assert.deepEqual(deletedEmpty.records, {})
  assert.equal((await readCuratorDataStoreMeta('bookmarkTags'))?.recordCount, 0)
})

test('blocks extra local records on orphan IDB and tracks commitSeq across same-ms writes and clock rollback', async (t) => {
  resetTestStorage()
  t.mock.method(console, 'warn', () => {})
  storageState[STORAGE_KEYS.newTabActivity] = { pinnedIds: [], records: {} }

  const workingIdb = globalThis.indexedDB
  const recA = buildBookmarkTagRecord({
    bookmark: { id: 'bm-a', title: 'A', url: 'https://a.example/', path: 'Bookmarks bar' },
    analysis: { tags: ['alpha'], summary: '', confidence: 1 },
    source: 'manual',
    now: 5000
  })
  const recB = buildBookmarkTagRecord({
    bookmark: { id: 'bm-b', title: 'B', url: 'https://b.example/', path: 'Bookmarks bar' },
    analysis: { tags: ['beta'], summary: '', confidence: 1 },
    source: 'manual',
    now: 5000
  })
  assert.ok(recA && recB)
  recA.notes = '保留备注A'
  recB.notes = '已删备注B'

  __resetBookmarkTagRepositoryForTest()
  globalThis.indexedDB = undefined as unknown as IDBFactory
  await saveBookmarkTagIndex({ version: 1, updatedAt: 5000, records: { 'bm-a': recA, 'bm-b': recB } }, { updatedAt: 5000 })
  globalThis.indexedDB = workingIdb
  __resetBookmarkTagRepositoryForTest()
  failStorageSet = true
  try {
    assert.equal(Object.keys((await loadBookmarkTagIndex()).records).length, 2)
    await removeBookmarkTagRecord('bm-b')
  } finally {
    failStorageSet = false
  }
  assert.deepEqual(Object.keys((storageState[STORAGE_KEYS.bookmarkTagIndex] as BookmarkTagIndex).records).sort(), ['bm-a', 'bm-b'])
  await deleteIndexedDbMetadataKey('bookmarkTags')
  await assert.rejects(() => loadBookmarkTagIndex(), /记录不完整/)
  await assert.rejects(() => createCuratorBackupFile('manual', 5100), /记录不完整/)
  const orphanCountAfterReject = await new Promise<number>((resolve, reject) => {
    const req = globalThis.indexedDB.open(CURATOR_DATA_DB_NAME, CURATOR_DATA_DB_VERSION)
    req.addEventListener('success', () => {
      const db = req.result
      const tx = db.transaction(CURATOR_DATA_STORES.bookmarkTags, 'readonly')
      const countReq = tx.objectStore(CURATOR_DATA_STORES.bookmarkTags).count()
      tx.addEventListener('complete', () => { db.close(); resolve(countReq.result) })
      tx.addEventListener('error', () => { db.close(); reject(tx.error) })
    })
    req.addEventListener('error', () => reject(req.error))
  })
  assert.equal(orphanCountAfterReject, 1)

  resetTestStorage()
  storageState[STORAGE_KEYS.newTabActivity] = { pinnedIds: [], records: {} }
  const sameMsTime = 200_000
  const recFirst = { ...recA, notes: '同毫秒旧备注', updatedAt: sameMsTime, notesUpdatedAt: sameMsTime }
  const recSecond = { ...recA, notes: '同毫秒新首行\n同毫秒新次行', updatedAt: sameMsTime, notesUpdatedAt: sameMsTime }
  await saveBookmarkTagIndex({ version: 1, updatedAt: sameMsTime, records: { 'bm-a': recFirst } }, { updatedAt: sameMsTime })
  failStorageSet = true
  try {
    await saveBookmarkTagIndex({ version: 1, updatedAt: sameMsTime, records: { 'bm-a': recSecond } }, { updatedAt: sameMsTime })
  } finally {
    failStorageSet = false
  }
  const firstRetry = await loadBookmarkTagIndex()
  assert.equal(firstRetry.records['bm-a']?.notes, '同毫秒新首行\n同毫秒新次行')
  const repairedMarker = storageState[STORAGE_KEYS.bookmarkTagIndex] as { commitSeq?: number; revision?: string }
  const latestMeta = await readCuratorDataStoreMeta('bookmarkTags')
  assert.equal(repairedMarker.commitSeq, latestMeta?.commitSeq)
  assert.equal(repairedMarker.revision, latestMeta?.revision)
  const secondRetryBackup = await createCuratorBackupFile('manual', sameMsTime)
  assert.equal(secondRetryBackup.storage.bookmarkTagIndex.records['bm-a']?.notes, '同毫秒新首行\n同毫秒新次行')

  resetTestStorage()
  storageState[STORAGE_KEYS.newTabActivity] = { pinnedIds: [], records: {} }
  const baseTime = 300_000
  const beforeRollback = { ...recA, notes: '回拨前旧备注', updatedAt: baseTime, notesUpdatedAt: baseTime }
  const afterRollback = { ...recA, notes: '回拨后新首行\n回拨后新次行', updatedAt: baseTime - 60_000, notesUpdatedAt: baseTime - 60_000 }
  await saveBookmarkTagIndex({ version: 1, updatedAt: baseTime, records: { 'bm-a': beforeRollback } }, { updatedAt: baseTime })
  const preRollbackMeta = await readCuratorDataStoreMeta('bookmarkTags')
  assert.ok(preRollbackMeta?.commitSeq === 1)
  await saveBookmarkTagIndex({ version: 1, updatedAt: baseTime - 60_000, records: { 'bm-a': afterRollback } }, { updatedAt: baseTime - 60_000 })
  const postRollbackMarker = structuredClone(storageState[STORAGE_KEYS.bookmarkTagIndex]) as { commitSeq?: number; updatedAt?: number }
  assert.equal(postRollbackMarker.commitSeq, 2)
  assert.equal(postRollbackMarker.updatedAt, baseTime - 60_000)

  await putRawIndexedDbTagRow(beforeRollback as unknown as Record<string, unknown>)
  await putRawIndexedDbMetadata(preRollbackMeta as unknown as Record<string, unknown>)
  storageState[STORAGE_KEYS.bookmarkTagIndex] = postRollbackMarker
  await assert.rejects(() => loadBookmarkTagIndex(), /与本地迁移标记不一致/)
  await assert.rejects(() => createCuratorBackupFile('manual', baseTime), /与本地迁移标记不一致/)

  await putRawIndexedDbMetadata({
    ...preRollbackMeta,
    commitSeq: 5,
    revision: 'forked-rev-5',
    prevRevisions: ['unrelated-1', 'unrelated-2', 'unrelated-3', 'unrelated-4']
  } as Record<string, unknown>)
  await assert.rejects(() => loadBookmarkTagIndex(), /与本地迁移标记不一致/)

  resetTestStorage()
  storageState[STORAGE_KEYS.newTabActivity] = { pinnedIds: [], records: {} }
  await saveBookmarkTagIndex({ version: 1, updatedAt: baseTime, records: { 'bm-a': beforeRollback } }, { updatedAt: baseTime })
  failStorageSet = true
  try {
    await saveBookmarkTagIndex({ version: 1, updatedAt: baseTime - 60_000, records: { 'bm-a': afterRollback } }, { updatedAt: baseTime - 60_000 })
  } finally {
    failStorageSet = false
  }
  const recoveredRollback = await loadBookmarkTagIndex()
  assert.equal(recoveredRollback.records['bm-a']?.notes, '回拨后新首行\n回拨后新次行')
  assert.equal((storageState[STORAGE_KEYS.bookmarkTagIndex] as { commitSeq?: number }).commitSeq, 2)
})

async function putRawIndexedDbMetadata(meta: Record<string, unknown>): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = globalThis.indexedDB.open(CURATOR_DATA_DB_NAME, CURATOR_DATA_DB_VERSION)
    request.addEventListener('success', () => resolve(request.result))
    request.addEventListener('error', () => reject(request.error))
  })
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(CURATOR_DATA_STORES.metadata, 'readwrite')
      transaction.objectStore(CURATOR_DATA_STORES.metadata).put(meta)
      transaction.addEventListener('complete', () => resolve())
      transaction.addEventListener('error', () => reject(transaction.error))
    })
  } finally {
    db.close()
  }
}

async function putRawIndexedDbTagRow(row: Record<string, unknown>): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = globalThis.indexedDB.open(CURATOR_DATA_DB_NAME, CURATOR_DATA_DB_VERSION)
    request.addEventListener('success', () => resolve(request.result))
    request.addEventListener('error', () => reject(request.error))
  })
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(CURATOR_DATA_STORES.bookmarkTags, 'readwrite')
      transaction.objectStore(CURATOR_DATA_STORES.bookmarkTags).put(row)
      transaction.addEventListener('complete', () => resolve())
      transaction.addEventListener('error', () => reject(transaction.error))
    })
  } finally {
    db.close()
  }
}

async function deleteRawIndexedDbTagRow(bookmarkId: string): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = globalThis.indexedDB.open(CURATOR_DATA_DB_NAME, CURATOR_DATA_DB_VERSION)
    request.addEventListener('success', () => resolve(request.result))
    request.addEventListener('error', () => reject(request.error))
  })
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(CURATOR_DATA_STORES.bookmarkTags, 'readwrite')
      transaction.objectStore(CURATOR_DATA_STORES.bookmarkTags).delete(bookmarkId)
      transaction.addEventListener('complete', () => resolve())
      transaction.addEventListener('error', () => reject(transaction.error))
    })
  } finally {
    db.close()
  }
}

async function deleteIndexedDbMetadataKey(key: string): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = globalThis.indexedDB.open(CURATOR_DATA_DB_NAME, CURATOR_DATA_DB_VERSION)
    request.addEventListener('success', () => resolve(request.result))
    request.addEventListener('error', () => reject(request.error))
  })
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(CURATOR_DATA_STORES.metadata, 'readwrite')
      transaction.objectStore(CURATOR_DATA_STORES.metadata).delete(key)
      transaction.addEventListener('complete', () => resolve())
      transaction.addEventListener('error', () => reject(transaction.error))
    })
  } finally {
    db.close()
  }
}

function createFailingOpenIndexedDb(message: string): IDBFactory {
  return {
    open() {
      const listeners = new Map<string, Array<() => void>>()
      const request = {
        error: new Error(message),
        addEventListener(type: string, callback: () => void) {
          const list = listeners.get(type) || []
          list.push(callback)
          listeners.set(type, list)
        }
      }
      queueMicrotask(() => {
        for (const callback of listeners.get('error') || []) callback()
      })
      return request as unknown as IDBOpenDBRequest
    }
  } as unknown as IDBFactory
}

async function bumpIndexedDbMetaRecordCount(recordCount: number): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = globalThis.indexedDB.open(CURATOR_DATA_DB_NAME, CURATOR_DATA_DB_VERSION)
    request.addEventListener('success', () => resolve(request.result))
    request.addEventListener('error', () => reject(request.error))
  })
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(CURATOR_DATA_STORES.metadata, 'readwrite')
      const store = transaction.objectStore(CURATOR_DATA_STORES.metadata)
      const getRequest = store.get('bookmarkTags')
      getRequest.addEventListener('success', () => {
        store.put({ ...(getRequest.result as object), recordCount })
      })
      transaction.addEventListener('complete', () => resolve())
      transaction.addEventListener('error', () => reject(transaction.error))
    })
  } finally {
    db.close()
  }
}

function resetTestStorage({ snapshots = false }: { snapshots?: boolean } = {}): void {
  __resetBookmarkTagRepositoryForTest()
  if (snapshots) {
    __resetContentSnapshotRepositoryForTest()
  }
  globalThis.indexedDB = new IDBFactory()
  lockManager.requestCount = 0
  runtimeError = ''
  failStorageSet = false
  failStorageGetError = ''
  storageState = {}
}

function createTagAnalysisInput(bookmarkId: string, tags: string[]) {
  return {
    bookmark: {
      id: bookmarkId,
      title: bookmarkId,
      url: `https://${bookmarkId}.example/`,
      path: 'Bookmarks'
    },
    analysis: {
      tags,
      summary: `${bookmarkId} summary`,
      confidence: 0.9
    },
    source: 'ai_naming' as const,
    model: 'test-model',
    now: 100
  }
}

function createSnapshotInput(bookmarkId: string, now: number) {
  return {
    bookmark: {
      id: bookmarkId,
      title: bookmarkId,
      url: `https://${bookmarkId}.example/`
    },
    context: {
      title: bookmarkId,
      mainText: `${bookmarkId} `.repeat(3_000),
      extractionStatus: 'success',
      source: 'page'
    },
    settings: {
      version: 1 as const,
      enabled: true,
      autoCaptureOnBookmarkCreate: true,
      saveFullText: true,
      fullTextSearchEnabled: true,
      localOnlyNoAiUpload: false
    },
    now
  }
}

test('compactContentFullTextStorage prunes orphan full-text blobs, compresses legacy uncompressed blobs, and guards prototype keys', async () => {
  resetTestStorage({ snapshots: true })
  const saved = await saveContentSnapshotFromContext(createSnapshotInput('bm-live', 500))
  assert.ok(saved?.fullTextRef)

  // Inject an orphan blob and overwrite the live blob with a legacy uncompressed record.
  const legacyText = 'Curator snapshot full text legacy uncompressed payload. '.repeat(600)
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = globalThis.indexedDB.open(HEAVY_USER_DB_NAME, HEAVY_USER_DB_VERSION)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(CONTENT_FULL_TEXT_STORE, 'readwrite')
      const store = tx.objectStore(CONTENT_FULL_TEXT_STORE)
      store.put({
        snapshotId: saved.fullTextRef,
        bookmarkId: 'bm-live',
        text: legacyText,
        bytes: legacyText.length,
        savedAt: 500
      })
      store.put({
        snapshotId: 'snapshot-orphan-999',
        bookmarkId: 'bm-deleted',
        text: 'orphan data '.repeat(400),
        bytes: 4800,
        savedAt: 400
      })
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  } finally {
    db.close()
  }

  const beforeUsage = await getContentFullTextStorageUsage()
  assert.equal(beforeUsage.count, 2)

  const report = await compactContentFullTextStorage()
  assert.equal(report.prunedOrphans, 1)
  assert.equal(report.compactedRecords, 1)
  assert.ok(report.reclaimedBytes > 10_000, `expected >10KB reclaimed, got ${report.reclaimedBytes}`)

  const afterUsage = await getContentFullTextStorageUsage()
  assert.equal(afterUsage.count, 1)
  assert.ok(afterUsage.bytes < beforeUsage.bytes * 0.1, `expected >90% storage reduction, got ${afterUsage.bytes}/${beforeUsage.bytes}`)

  const roundTrip = await readContentSnapshotFullText(saved.fullTextRef)
  assert.equal(roundTrip, legacyText.trim())

  const polluted = normalizeContentSnapshotIndex(
    JSON.parse('{"version":1,"updatedAt":1,"records":{"__proto__":{"snapshotId":"x","bookmarkId":"__proto__"},"constructor":{"snapshotId":"y","bookmarkId":"constructor"}}}')
  )
  assert.equal(Object.keys(polluted.records).length, 0)
  assert.equal(({} as { snapshotId?: string }).snapshotId, undefined)
})

test('curator-data-db transparently reconnects once when a cached IDBDatabase throws InvalidStateError on closing', async () => {
  resetCuratorDataDbForTest()
  const baseFactory = new IDBFactory()
  let openCalls = 0
  let simulatedStaleOnce = false
  const originalIndexedDb = globalThis.indexedDB

  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    value: {
      open: (name: string, version?: number) => {
        openCalls += 1
        const request = baseFactory.open(name, version)
        if (openCalls === 1) {
          request.addEventListener('success', () => {
            const db = request.result
            const originalTransaction = db.transaction.bind(db)
            db.transaction = ((storeNames: string | string[], mode?: IDBTransactionMode) => {
              if (!simulatedStaleOnce) {
                simulatedStaleOnce = true
                throw new DOMException('Failed to execute transaction: The database connection is closing.', 'InvalidStateError')
              }
              return originalTransaction(storeNames, mode)
            }) as typeof db.transaction
          })
        }
        return request
      }
    }
  })

  try {
    const records = await readCuratorDataStore(CURATOR_DATA_STORES.bookmarkTags)
    assert.deepEqual(records, [])
    assert.equal(simulatedStaleOnce, true, 'stale closing error should have been triggered once')
    assert.equal(openCalls, 2, 'curator-data-db should invalidate the stale handle and reopen cleanly')
  } finally {
    resetCuratorDataDbForTest()
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: originalIndexedDb
    })
  }
})
