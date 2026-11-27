import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { IDBFactory } from 'fake-indexeddb'
import { createBookmark, getBookmarkTree } from '../shared/bookmarks-api.js'
import { executeExternalBookmarkFileImport } from './external-bookmark-import.js'
import { listAutoBackupPoints, readAutoBackupPoint, reconcileAutoBackupSettlements, stageAutoBackupBeforeDangerousOperation, type AutoBackupIndexEntry } from '../shared/backup.js'
import { __resetBookmarkTagRepositoryForTest, backfillMissingBookmarkMetadata, loadBookmarkTagIndex } from '../shared/bookmark-tags.js'
import { STORAGE_KEYS } from '../shared/constants.js'
import { __resetAutoBackupSettlementFallbackForTest } from '../shared/auto-backup-index.js'
import { resetCuratorDataDbForTest } from '../shared/repositories/curator-data-db.js'

let storageState: Record<string, unknown> = {}
let bookmarkTree: chrome.bookmarks.BookmarkTreeNode[] = []
let nextBookmarkId = 100

function findNode(nodes: chrome.bookmarks.BookmarkTreeNode[], id: string): chrome.bookmarks.BookmarkTreeNode | null {
  for (const node of nodes) {
    if (node.id === id) return node
    if (node.children?.length) {
      const found = findNode(node.children, id)
      if (found) return found
    }
  }
  return null
}

function removeNodeFromTree(nodes: chrome.bookmarks.BookmarkTreeNode[], id: string): boolean {
  const idx = nodes.findIndex((n) => n.id === id)
  if (idx !== -1) {
    nodes.splice(idx, 1)
    return true
  }
  for (const node of nodes) {
    if (node.children?.length && removeNodeFromTree(node.children, id)) {
      return true
    }
  }
  return false
}

function installMockChromeEnv(initialBookmarks: chrome.bookmarks.BookmarkTreeNode[] = []) {
  storageState = {}
  nextBookmarkId = 100
  bookmarkTree = [{
    id: '0',
    title: '',
    syncing: false,
    children: [
      { id: '1', parentId: '0', title: '书签栏', syncing: false, children: structuredClone(initialBookmarks) },
      { id: '2', parentId: '0', title: '其他书签', syncing: false, children: [] }
    ]
  }]
  ;(globalThis as unknown as { indexedDB: IDBFactory }).indexedDB = new IDBFactory()
  resetCuratorDataDbForTest()
  __resetAutoBackupSettlementFallbackForTest()
  __resetBookmarkTagRepositoryForTest()
  ;(globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {
      lastError: undefined,
      getManifest: () => ({ version: '1.6.1' })
    },
    storage: {
      local: {
        get(keys: string | string[] | null, cb: (items: Record<string, unknown>) => void) {
          const out: Record<string, unknown> = {}
          const list = Array.isArray(keys) ? keys : keys === null ? Object.keys(storageState) : [keys]
          for (const key of list) {
            if (Object.prototype.hasOwnProperty.call(storageState, key)) {
              out[key] = structuredClone(storageState[key])
            }
          }
          cb(out)
        },
        set(items: Record<string, unknown>, cb: () => void) {
          Object.assign(storageState, structuredClone(items))
          cb()
        },
        remove(keys: string | string[], cb: () => void) {
          for (const key of Array.isArray(keys) ? keys : [keys]) {
            delete storageState[key]
          }
          cb()
        }
      }
    },
    bookmarks: {
      getTree(cb: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) {
        cb(structuredClone(bookmarkTree))
      },
      create(details: chrome.bookmarks.CreateDetails, cb: (node: chrome.bookmarks.BookmarkTreeNode) => void) {
        const parent = findNode(bookmarkTree, details.parentId || '2')
        const created: chrome.bookmarks.BookmarkTreeNode = {
          id: String(nextBookmarkId++),
          parentId: details.parentId || '2',
          title: details.title || '',
          syncing: false,
          ...(details.url ? { url: details.url } : { children: [] })
        }
        parent?.children?.push(created)
        cb(structuredClone(created))
      },
      remove(id: string, cb: () => void) {
        removeNodeFromTree(bookmarkTree, id)
        cb()
      }
    }
  }
}

beforeEach(() => {
  installMockChromeEnv()
})

test('partial import failure discloses both imported count and uncleaned nested empty folder path', async () => {
  let commitCalls = 0
  let discardCalls = 0
  let qbFolderId = ''

  const csv = [
    'Title,URL,Folder,Tags,Note',
    'First OK,https://first.example/page,,tag1,',
    'Second Fail,https://second.example/page,Q-A / Q-B,,'
  ].join('\n')

  const result = await executeExternalBookmarkFileImport({
    rawText: csv,
    fileName: 'partial.csv',
    deps: {
      now: () => Date.UTC(2026, 4, 10),
      withSuppressedAutoBookmarkMutations: async (fn) => fn(),
      createBookmark: async (details) => {
        if (details.url === 'https://second.example/page') {
          throw new Error('bookmark-write-denied')
        }
        const parent = findNode(bookmarkTree, details.parentId || '2')
        const created: chrome.bookmarks.BookmarkTreeNode = {
          id: String(nextBookmarkId++),
          parentId: details.parentId || '2',
          title: details.title || '',
          syncing: false,
          ...(details.url ? { url: details.url } : { children: [] })
        }
        if (!details.url && details.title === 'Q-B') {
          qbFolderId = created.id
        }
        parent?.children?.push(created)
        return structuredClone(created)
      },
      removeBookmark: async (id) => {
        if (id === qbFolderId) {
          throw new Error('folder-remove-locked')
        }
        removeNodeFromTree(bookmarkTree, id)
      },
      stageAutoBackupBeforeDangerousOperation: async () => ({
        result: { backupId: 'auto-1-stub01', fileName: 'stub.json', createdAt: 1, skipped: false, sizeBytes: 10 },
        async markWriteStarted() {},
        async commit() { commitCalls += 1 },
        async discard() { discardCalls += 1 }
      })
    }
  })

  assert.equal(result.statusTone, 'error')
  assert.equal(result.importedCount, 1)
  assert.deepEqual(result.failedEmptyFolderLabels, ['Q-A / Q-B'])
  assert.match(result.status, /已导入 1 条/)
  assert.ok(result.status.includes('以下空目录未能自动清理：「Q-A / Q-B」'))
  assert.match(result.status, /bookmark-write-denied/)
  assert.equal(commitCalls, 1)
  assert.equal(discardCalls, 0)
})

test('when all writes succeed and only stagedBackup.commit fails, status states data is saved with no re-import needed', async () => {
  installMockChromeEnv([
    { id: '10', parentId: '1', title: 'Existing', syncing: false, url: 'https://existing.example/doc' }
  ])

  const backfillCsv = [
    'Title,URL,Folder,Tags,Note',
    'Existing,https://existing.example/doc,,alpha,saved note'
  ].join('\n')

  const backfillResult = await executeExternalBookmarkFileImport({
    rawText: backfillCsv,
    fileName: 'backfill.csv',
    deps: {
      stageAutoBackupBeforeDangerousOperation: async () => ({
        result: { backupId: 'auto-2-stub02', fileName: 'stub.json', createdAt: 2, skipped: false, sizeBytes: 10 },
        async markWriteStarted() {},
        async commit() { throw new Error('idb-prune-failed') },
        async discard() {}
      })
    }
  })

  assert.equal(backfillResult.statusTone, 'error')
  assert.equal(backfillResult.backfilledMetadataCount, 1)
  assert.ok(backfillResult.status.includes('已补全 1 条标签/笔记'))
  assert.match(backfillResult.status, /数据已保存，无需重复导入文件/)
  assert.match(backfillResult.status, /自动恢复点确认未完成：idb-prune-failed/)
  assert.doesNotMatch(backfillResult.status, /请重新选择同一文件重试/)

  const importCsv = [
    'Title,URL,Folder,Tags,Note',
    'Brand New,https://brandnew.example/item,,beta,new note'
  ].join('\n')

  const importResult = await executeExternalBookmarkFileImport({
    rawText: importCsv,
    fileName: 'new.csv',
    deps: {
      withSuppressedAutoBookmarkMutations: async (fn) => fn(),
      stageAutoBackupBeforeDangerousOperation: async () => ({
        result: { backupId: 'auto-3-stub03', fileName: 'stub.json', createdAt: 3, skipped: false, sizeBytes: 10 },
        async markWriteStarted() {},
        async commit() { throw new Error('commit-index-failed') },
        async discard() {}
      })
    }
  })

  assert.equal(importResult.statusTone, 'error')
  assert.equal(importResult.importedCount, 1)
  assert.match(importResult.status, /已导入 1 条书签/)
  assert.match(importResult.status, /数据已保存，无需重复导入文件/)
  assert.match(importResult.status, /自动恢复点确认未完成：commit-index-failed/)
})

test('zero-write concurrent fill discards staged backup and surfaces discard failures', async () => {
  installMockChromeEnv([
    { id: '10', parentId: '1', title: 'Existing', syncing: false, url: 'https://existing.example/doc' }
  ])
  const csv = [
    'Title,URL,Folder,Tags,Note',
    'Existing,https://existing.example/doc,,,concurrent note'
  ].join('\n')

  let commitCalls = 0
  let discardCalls = 0
  const okDiscard = await executeExternalBookmarkFileImport({
    rawText: csv,
    fileName: 'concurrent.csv',
    deps: {
      backfillMissingBookmarkMetadata: async () => ({
        index: await loadBookmarkTagIndex(),
        updatedBookmarkIds: []
      }),
      stageAutoBackupBeforeDangerousOperation: async () => ({
        result: { backupId: 'auto-4-stub04', fileName: 'stub.json', createdAt: 4, skipped: false, sizeBytes: 10 },
        async markWriteStarted() {},
        async commit() { commitCalls += 1 },
        async discard() { discardCalls += 1 }
      })
    }
  })
  assert.equal(okDiscard.statusTone, 'neutral')
  assert.equal(commitCalls, 0)
  assert.equal(discardCalls, 1)

  const failDiscard = await executeExternalBookmarkFileImport({
    rawText: csv,
    fileName: 'concurrent.csv',
    deps: {
      backfillMissingBookmarkMetadata: async () => ({
        index: await loadBookmarkTagIndex(),
        updatedBookmarkIds: []
      }),
      stageAutoBackupBeforeDangerousOperation: async () => ({
        result: { backupId: 'auto-5-stub05', fileName: 'stub.json', createdAt: 5, skipped: false, sizeBytes: 10 },
        async markWriteStarted() {},
        async commit() {},
        async discard() { throw new Error('discard-io-error') }
      })
    }
  })
  assert.equal(failDiscard.statusTone, 'error')
  assert.match(failDiscard.status, /自动恢复点撤回未完成：discard-io-error/)
})

test('end-to-end note-only backfill retains its own recovery point when 5 existing points have future timestamps', async () => {
  installMockChromeEnv([
    { id: '10', parentId: '1', title: 'Existing', syncing: false, url: 'https://existing.example/doc' }
  ])
  const futureBase = Date.now() + 86_400_000
  const futureEntries: AutoBackupIndexEntry[] = [1, 2, 3, 4, 5].map((i) => ({
    backupId: `auto-${futureBase + i * 1000}-fut00${i}`,
    fileName: `future-${i}.json`,
    createdAt: futureBase + i * 1000,
    skipped: false,
    sizeBytes: 100,
    kind: 'external-import',
    source: 'options',
    operationReason: `future ${i}`
  }))
  storageState[STORAGE_KEYS.autoBackupIndex] = futureEntries

  const csv = [
    'Title,URL,Folder,Tags,Note',
    'Existing,https://existing.example/doc,,,clock rollback note'
  ].join('\n')

  const result = await executeExternalBookmarkFileImport({
    rawText: csv,
    fileName: 'note-only.csv'
  })

  assert.equal(result.statusTone, 'success')
  assert.equal(result.backfilledMetadataCount, 1)
  const points = await listAutoBackupPoints()
  assert.equal(points.length, 5)
  assert.equal(points[0]?.operationReason, '外部书签补全 1 条标签/笔记')
  assert.equal(points.some((p) => p.backupId === futureEntries[0].backupId), false)
  const tagIndex = await loadBookmarkTagIndex()
  assert.equal(tagIndex.records['10']?.notes, 'clock rollback note')
})

async function readAutoBackupIdbKeys(): Promise<string[]> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('curatorBookmarkHeavyUserData', 2)
    req.onupgradeneeded = () => {
      const target = req.result
      if (!target.objectStoreNames.contains('autoBackups')) {
        target.createObjectStore('autoBackups', { keyPath: 'backupId' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  try {
    return await new Promise<string[]>((resolve, reject) => {
      const tx = db.transaction('autoBackups', 'readonly')
      const req = tx.objectStore('autoBackups').getAllKeys()
      tx.oncomplete = () => resolve((req.result || []).map(String))
      tx.onerror = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

test('commit index write failure heals via listAutoBackupPoints and via re-importing same file with zero ledger residue', async () => {
  installMockChromeEnv([
    { id: '10', parentId: '1', title: 'Doc 1', syncing: false, url: 'https://heal.example/1' },
    { id: '11', parentId: '1', title: 'Doc 2', syncing: false, url: 'https://heal.example/2' }
  ])

  const localStorage = (chrome.storage.local as unknown as {
    set: (items: Record<string, unknown>, cb: () => void) => void
  })
  const origSet = localStorage.set
  let blockAutoBackupPromote = false
  localStorage.set = (items, cb) => {
    if (blockAutoBackupPromote && Object.prototype.hasOwnProperty.call(items, STORAGE_KEYS.autoBackupIndex)) {
      const entries = Array.isArray(items[STORAGE_KEYS.autoBackupIndex]) ? items[STORAGE_KEYS.autoBackupIndex] as AutoBackupIndexEntry[] : []
      const prevEntries = Array.isArray(storageState[STORAGE_KEYS.autoBackupIndex]) ? storageState[STORAGE_KEYS.autoBackupIndex] as AutoBackupIndexEntry[] : []
      const prevCommitted = prevEntries.filter((e) => e.staged !== true && e.settlement !== 'discard').length
      const nextCommitted = entries.filter((e) => e.staged !== true && e.settlement !== 'discard').length
      if (nextCommitted > prevCommitted) {
        ;(chrome.runtime as unknown as { lastError?: { message: string } }).lastError = { message: 'simulated-promote-fail' }
        cb()
        ;(chrome.runtime as unknown as { lastError?: { message: string } }).lastError = undefined
        return
      }
    }
    origSet(items, cb)
  }

  try {
    // Subcase 1: heal via listAutoBackupPoints + readAutoBackupPoint
    blockAutoBackupPromote = true
    const csv1 = ['Title,URL,Folder,Tags,Note', 'Doc 1,https://heal.example/1,,,saved-note-1'].join('\n')
    const r1 = await executeExternalBookmarkFileImport({ rawText: csv1, fileName: 'heal1.csv' })
    assert.equal(r1.statusTone, 'error')
    assert.equal(r1.backfilledMetadataCount, 1)
    assert.match(r1.status, /数据已保存，无需重复导入文件/)
    assert.equal((await loadBookmarkTagIndex()).records['10']?.notes, 'saved-note-1')
    assert.deepEqual(await listAutoBackupPoints(), [])

    // Fault clears: listAutoBackupPoints automatically promotes & clears IDB settlement ledger key
    blockAutoBackupPromote = false
    const points1 = await listAutoBackupPoints()
    assert.equal(points1.length, 1)
    const opened1 = await readAutoBackupPoint(points1[0].backupId)
    assert.equal(opened1.backup.storage.bookmarkTagIndex.records['10'], undefined)
    assert.deepEqual(await readAutoBackupIdbKeys(), [points1[0].backupId])

    // Subcase 2: heal when user re-selects the exact same file (0 new writes -> skipped, yet pending commit heals!)
    blockAutoBackupPromote = true
    const csv2 = ['Title,URL,Folder,Tags,Note', 'Doc 2,https://heal.example/2,,,saved-note-2'].join('\n')
    const r2 = await executeExternalBookmarkFileImport({ rawText: csv2, fileName: 'heal2.csv' })
    assert.equal(r2.statusTone, 'error')
    assert.equal(r2.backfilledMetadataCount, 1)
    assert.equal((await listAutoBackupPoints()).length, 1)

    blockAutoBackupPromote = false
    const replay = await executeExternalBookmarkFileImport({ rawText: csv2, fileName: 'heal2.csv' })
    assert.equal(replay.statusTone, 'neutral')
    assert.equal(replay.backfilledMetadataCount, 0)
    const points2 = await listAutoBackupPoints()
    assert.equal(points2.length, 2)
    assert.ok(await readAutoBackupPoint(points2[0].backupId))
    assert.deepEqual((await readAutoBackupIdbKeys()).sort(), points2.map((p) => p.backupId).sort())
  } finally {
    localStorage.set = origSet
  }
})

test('zero-write discard IDB delete failure leaves durable marker and reconcile cleans orphan payload', async () => {
  installMockChromeEnv([
    { id: '10', parentId: '1', title: 'Existing', syncing: false, url: 'https://orphan.example/1' }
  ])
  const csv = ['Title,URL,Folder,Tags,Note', 'Existing,https://orphan.example/1,,,concurrently-filled'].join('\n')

  const origOpen = indexedDB.open.bind(indexedDB)
  let failDeleteOnce = true
  ;(indexedDB as unknown as { open: typeof indexedDB.open }).open = (name: string, version?: number) => {
    const req = origOpen(name, version)
    req.addEventListener('success', () => {
      if (name !== 'curatorBookmarkHeavyUserData') return
      const db = req.result
      const origTx = db.transaction.bind(db)
      db.transaction = ((storeNames: string | Iterable<string>, mode?: IDBTransactionMode, options?: IDBTransactionOptions) => {
        const tx = origTx(storeNames, mode, options)
        const origObjectStore = tx.objectStore.bind(tx)
        tx.objectStore = (storeName: string) => {
          const store = origObjectStore(storeName)
          if (storeName === 'autoBackups' && mode === 'readwrite') {
            const origDel = store.delete.bind(store)
            store.delete = (key: IDBValidKey | IDBKeyRange) => {
              if (failDeleteOnce) {
                failDeleteOnce = false
                throw new Error('simulated-idb-delete-fail')
              }
              return origDel(key)
            }
          }
          return store
        }
        return tx
      }) as typeof db.transaction
    })
    return req
  }

  try {
    const res = await executeExternalBookmarkFileImport({
      rawText: csv,
      fileName: 'zero-write.csv',
      deps: {
        backfillMissingBookmarkMetadata: async () => ({
          index: await loadBookmarkTagIndex(),
          updatedBookmarkIds: []
        })
      }
    })
    assert.equal(res.statusTone, 'error')
    assert.match(res.status, /自动恢复点撤回未完成：simulated-idb-delete-fail/)
    assert.equal((await readAutoBackupIdbKeys()).length, 1)

    await reconcileAutoBackupSettlements()
    assert.deepEqual(await listAutoBackupPoints(), [])
    assert.deepEqual(await readAutoBackupIdbKeys(), [])
    assert.deepEqual(storageState[STORAGE_KEYS.autoBackupIndex], [])
  } finally {
    ;(indexedDB as unknown as { open: typeof indexedDB.open }).open = origOpen
  }
})

test('101-item backfill promotes recovery point immediately after batch 1 even while batch 2 hangs', async () => {
  const bookmarks: chrome.bookmarks.BookmarkTreeNode[] = []
  const rows = ['Title,URL,Folder,Tags,Note']
  for (let i = 1; i <= 101; i += 1) {
    bookmarks.push({ id: String(200 + i), parentId: '1', title: `B${i}`, syncing: false, url: `https://batch.example/${i}` })
    rows.push(`B${i},https://batch.example/${i},,,note-${i}`)
  }
  installMockChromeEnv(bookmarks)

  let callCount = 0
  let batch2StartedResolve: () => void = () => {}
  const batch2Started = new Promise<void>((resolve) => { batch2StartedResolve = resolve })
  let releaseBatch2: () => void = () => {}
  const batch2Gate = new Promise<void>((resolve) => { releaseBatch2 = resolve })

  const importPromise = executeExternalBookmarkFileImport({
    rawText: rows.join('\n'),
    fileName: 'batch-101.csv',
    deps: {
      backfillMissingBookmarkMetadata: async (entries, now, opts) => {
        callCount += 1
        if (callCount === 2) {
          batch2StartedResolve?.()
          await batch2Gate
        }
        return backfillMissingBookmarkMetadata(entries, now, opts)
      }
    }
  })

  await batch2Started
  // While batch 2 is still hanging, another context already sees and can open the recovery point!
  const visibleWhileHanging = await listAutoBackupPoints()
  assert.equal(visibleWhileHanging.length, 1)
  const opened = await readAutoBackupPoint(visibleWhileHanging[0].backupId)
  assert.equal(Object.keys(opened.backup.storage.bookmarkTagIndex.records).length, 0)
  assert.equal(Object.keys((await loadBookmarkTagIndex()).records).length, 100)

  releaseBatch2?.()
  const finished = await importPromise
  assert.equal(finished.statusTone, 'success')
  assert.equal(finished.backfilledMetadataCount, 101)
  assert.equal((await listAutoBackupPoints()).length, 1)
})

test('17th concurrent import is rejected before any writes without deleting active #1', async () => {
  installMockChromeEnv([
    { id: '10', parentId: '1', title: 'First', syncing: false, url: 'https://cap.example/1' },
    { id: '11', parentId: '1', title: 'Seventeenth', syncing: false, url: 'https://cap.example/17' }
  ])
  const csv1 = ['Title,URL,Folder,Tags,Note', 'First,https://cap.example/1,,,note-first'].join('\n')
  const csv17 = ['Title,URL,Folder,Tags,Note', 'Seventeenth,https://cap.example/17,,,note-17'].join('\n')

  let firstAtBackfillResolve: () => void = () => {}
  const firstAtBackfill = new Promise<void>((resolve) => { firstAtBackfillResolve = resolve })
  let releaseFirst: () => void = () => {}
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })

  const firstImport = executeExternalBookmarkFileImport({
    rawText: csv1,
    fileName: 'first.csv',
    deps: {
      backfillMissingBookmarkMetadata: async (entries, now, opts) => {
        firstAtBackfillResolve?.()
        await firstGate
        return backfillMissingBookmarkMetadata(entries, now, opts)
      }
    }
  })

  await firstAtBackfill
  const extraStaged = []
  for (let i = 2; i <= 16; i += 1) {
    extraStaged.push(await stageAutoBackupBeforeDangerousOperation({
      kind: 'external-import',
      source: 'options',
      reason: `slot-${i}`,
      now: 2000 + i
    }))
  }

  // 17th import must be rejected BEFORE any tag writes
  const seventeenth = await executeExternalBookmarkFileImport({ rawText: csv17, fileName: '17th.csv' })
  assert.equal(seventeenth.statusTone, 'error')
  assert.equal(seventeenth.backfilledMetadataCount, 0)
  assert.match(seventeenth.status, /暂存已达上限/)
  assert.equal((await loadBookmarkTagIndex()).records['11'], undefined)

  // Release 1st import -> writes note and commits its recovery point cleanly!
  releaseFirst?.()
  const firstResult = await firstImport
  assert.equal(firstResult.statusTone, 'success')
  assert.equal(firstResult.backfilledMetadataCount, 1)
  assert.equal((await loadBookmarkTagIndex()).records['10']?.notes, 'note-first')
  const points = await listAutoBackupPoints()
  assert.equal(points.length, 1)
  assert.ok(await readAutoBackupPoint(points[0].backupId))

  for (const handle of extraStaged) {
    await handle.discard()
  }
})

test('onTagIndexUpdated callback error never zeroes committed counts or discards recovery point', async () => {
  installMockChromeEnv([
    { id: '10', parentId: '1', title: 'Existing', syncing: false, url: 'https://cb.example/1' }
  ])
  const backfillCsv = ['Title,URL,Folder,Tags,Note', 'Existing,https://cb.example/1,,,saved-despite-ui-error'].join('\n')
  const backfillResult = await executeExternalBookmarkFileImport({
    rawText: backfillCsv,
    fileName: 'cb-backfill.csv',
    onTagIndexUpdated() {
      throw new Error('ui-view-crash')
    }
  })
  assert.equal(backfillResult.statusTone, 'success')
  assert.equal(backfillResult.backfilledMetadataCount, 1)
  assert.equal(backfillResult.latestTagIndex?.records['10']?.notes, 'saved-despite-ui-error')
  assert.equal((await loadBookmarkTagIndex()).records['10']?.notes, 'saved-despite-ui-error')
  assert.equal((await listAutoBackupPoints()).length, 1)

  const newCsv = ['Title,URL,Folder,Tags,Note', 'New One,https://cb.example/new,,tagA,new-note'].join('\n')
  const newResult = await executeExternalBookmarkFileImport({
    rawText: newCsv,
    fileName: 'cb-new.csv',
    onTagIndexUpdated() {
      throw new Error('ui-view-crash-2')
    },
    deps: {
      withSuppressedAutoBookmarkMutations: async (fn) => fn()
    }
  })
  assert.equal(newResult.statusTone, 'success')
  assert.equal(newResult.importedCount, 1)
  assert.equal(newResult.persistedMetadataCount, 1)
  assert.equal((await listAutoBackupPoints()).length, 2)
})

test('recovers pre-write snapshot when first note write commits to storage but callback never reaches old page (both same-context and new-context)', async () => {
  installMockChromeEnv([
    { id: '10', parentId: '1', title: 'Alpha', syncing: false, url: 'https://r5-1a.example/a' }
  ])
  const csv = ['Title,URL,Folder,Tags,Note', 'Alpha,https://r5-1a.example/a,,,persisted-note'].join('\n')

  // Simulate write landing in repository while old page callback never resolves
  const hungImport = executeExternalBookmarkFileImport({
    rawText: csv,
    fileName: 'hung-note.csv',
    deps: {
      backfillMissingBookmarkMetadata: async (entries, now, opts) => {
        await backfillMissingBookmarkMetadata(entries, now, opts)
        return await new Promise(() => {})
      }
    }
  })

  // Wait until note is actually persisted in the tag repository
  for (let i = 0; i < 40; i += 1) {
    if ((await loadBookmarkTagIndex()).records['10']?.notes === 'persisted-note') break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.equal((await loadBookmarkTagIndex()).records['10']?.notes, 'persisted-note')

  // Same-context hung callback: hasPostStageMutation detects persisted note and promotes immediately
  const samePagePoints = await listAutoBackupPoints()
  assert.equal(samePagePoints.length, 1)
  const opened = await readAutoBackupPoint(samePagePoints[0].backupId)
  assert.equal(Object.keys(opened.backup.storage.bookmarkTagIndex.records).length, 0)

  // Re-importing same CSV skips cleanly without losing the promoted point
  const secondRun = await executeExternalBookmarkFileImport({ rawText: csv, fileName: 'hung-note.csv' })
  assert.equal(secondRun.statusTone, 'neutral')
  assert.equal((await listAutoBackupPoints()).length, 1)
  void hungImport
})

test('recovers pre-write snapshot when first bookmark creation lands in Chrome tree before callback returns', async () => {
  installMockChromeEnv([])
  const csv = ['Title,URL,Folder,Tags,Note', 'Fresh,https://r5-1a-bm.example/new,,,'].join('\n')
  const hungBookmarkImport = executeExternalBookmarkFileImport({
    rawText: csv,
    fileName: 'hung-bm.csv',
    deps: {
      createBookmark: async (details) => {
        const created = await createBookmark(details)
        if (details.url) {
          return await new Promise(() => {})
        }
        return created
      }
    }
  })
  for (let i = 0; i < 40; i += 1) {
    const tree = await getBookmarkTree()
    const hasFresh = JSON.stringify(tree).includes('https://r5-1a-bm.example/new')
    if (hasFresh) break
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  const points = await listAutoBackupPoints()
  assert.equal(points.length, 1)
  const opened = await readAutoBackupPoint(points[0].backupId)
  assert.equal(JSON.stringify(opened.backup.chromeBookmarks.tree).includes('https://r5-1a-bm.example/new'), false)
  void hungBookmarkImport
})

test('clears 16 interrupted pre-write staged contexts so 17th import succeeds with 1 recovery point', async () => {
  installMockChromeEnv([
    { id: '10', parentId: '1', title: 'Live17', syncing: false, url: 'https://r5-1b.example/17' }
  ])
  const csv = ['Title,URL,Folder,Tags,Note', 'Live17,https://r5-1b.example/17,,,note-17'].join('\n')

  const controllers: AbortController[] = []
  const liveHandles = []
  for (let i = 1; i <= 16; i += 1) {
    const controller = new AbortController()
    controllers.push(controller)
    liveHandles.push(await stageAutoBackupBeforeDangerousOperation({
      kind: 'external-import',
      source: 'options',
      reason: `aborted-pre-${i}`,
      now: 1000 + i,
      signal: controller.signal
    }))
  }
  assert.equal((await readAutoBackupIdbKeys()).length, 16)
  for (const controller of controllers) controller.abort()
  liveHandles.length = 0
  assert.equal((await readAutoBackupIdbKeys()).length, 16)

  await reconcileAutoBackupSettlements()
  assert.deepEqual(await listAutoBackupPoints(), [])
  assert.deepEqual(await readAutoBackupIdbKeys(), [])
  assert.deepEqual(storageState[STORAGE_KEYS.autoBackupIndex], [])

  const res = await executeExternalBookmarkFileImport({ rawText: csv, fileName: 'after-16-dead.csv' })
  assert.equal(res.statusTone, 'success')
  assert.equal(res.backfilledMetadataCount, 1)
  assert.equal((await listAutoBackupPoints()).length, 1)
})

test('normal listAutoBackupPoints and no-op import heal standalone IDB discard ledger and strict reconcile propagates ledger delete failure', async () => {
  installMockChromeEnv([
    { id: '10', parentId: '1', title: 'Done', syncing: false, url: 'https://r5-3.example/done' }
  ])
  const noOpCsv = ['Title,URL,Folder,Tags,Note', 'Done,https://r5-3.example/done,,,'].join('\n')

  // Induce index-write fail + orphan delete fail so only IDB settlement ledger has discard intent
  const origSet = chrome.storage.local.set.bind(chrome.storage.local)
  const origOpen = indexedDB.open.bind(indexedDB)
  let failDeletePayload = true
  let failDeleteLedger = false
  chrome.storage.local.set = ((payload: Record<string, unknown>, cb?: () => void) => {
    if (Object.prototype.hasOwnProperty.call(payload, STORAGE_KEYS.autoBackupIndex)) {
      (chrome.runtime as { lastError?: { message: string } }).lastError = { message: 'simulated-stage-index-fail' }
      cb?.()
;(chrome.runtime as { lastError?: { message: string } }).lastError = undefined
      return
    }
    return origSet(payload, cb as never)
  }) as typeof chrome.storage.local.set
  ;(indexedDB as unknown as { open: typeof indexedDB.open }).open = (name: string, version?: number) => {
    const req = origOpen(name, version)
    req.addEventListener('success', () => {
      if (name !== 'curatorBookmarkHeavyUserData') return
      const db = req.result
      const origTx = db.transaction.bind(db)
      db.transaction = ((storeNames: string | Iterable<string>, mode?: IDBTransactionMode, options?: IDBTransactionOptions) => {
        const tx = origTx(storeNames, mode, options)
        const origObjectStore = tx.objectStore.bind(tx)
        tx.objectStore = (storeName: string) => {
          const store = origObjectStore(storeName)
          if (storeName === 'autoBackups' && mode === 'readwrite') {
            const origDel = store.delete.bind(store)
            store.delete = (key: IDBValidKey | IDBKeyRange) => {
              if (key === 'settlement-ledger:active' && failDeleteLedger) {
                throw new Error('simulated-ledger-delete-fail')
              }
              if (key !== 'settlement-ledger:active' && failDeletePayload) {
                throw new Error('simulated-orphan-delete-fail')
              }
              return origDel(key)
            }
          }
          return store
        }
        return tx
      }) as typeof db.transaction
    })
    return req
  }

  try {
    await assert.rejects(
      () => stageAutoBackupBeforeDangerousOperation({ kind: 'external-import', source: 'options', reason: 'orphan-r5-3', now: 7000 }),
      /simulated-stage-index-fail/
    )
    chrome.storage.local.set = origSet
    failDeletePayload = false
    __resetAutoBackupSettlementFallbackForTest()
    assert.deepEqual(storageState[STORAGE_KEYS.autoBackupIndex] ?? [], [])
    assert.equal((await readAutoBackupIdbKeys()).length, 2)

    // Strict reconcile must throw when ledger delete fails
    failDeleteLedger = true
    await assert.rejects(() => reconcileAutoBackupSettlements(), /simulated-ledger-delete-fail/)
    failDeleteLedger = false

    // Normal no-op import heals standalone ledger cleanly
    const res = await executeExternalBookmarkFileImport({ rawText: noOpCsv, fileName: 'noop.csv' })
    assert.equal(res.statusTone, 'neutral')
    assert.deepEqual(await readAutoBackupIdbKeys(), [])
  } finally {
    chrome.storage.local.set = origSet
    ;(indexedDB as unknown as { open: typeof indexedDB.open }).open = origOpen
  }
})

test('same-page memory fallback promotes recovery point even while IDB ledger read fails, and dropped-page writing entry recovers too', async () => {
  installMockChromeEnv([
    { id: '10', parentId: '1', title: 'Alpha', syncing: false, url: 'https://r5-4.example/a' }
  ])
  const csv = ['Title,URL,Folder,Tags,Note', 'Alpha,https://r5-4.example/a,,,r5-4-note'].join('\n')
  const origSet = chrome.storage.local.set.bind(chrome.storage.local)
  const origOpen = indexedDB.open.bind(indexedDB)
  let failPromote = true
  let failLedgerWrite = true
  let failLedgerRead = false

  chrome.storage.local.set = ((payload: Record<string, unknown>, cb?: () => void) => {
    if (failPromote && Object.prototype.hasOwnProperty.call(payload, STORAGE_KEYS.autoBackupIndex)) {
      const prev = Array.isArray(storageState[STORAGE_KEYS.autoBackupIndex]) ? storageState[STORAGE_KEYS.autoBackupIndex] as AutoBackupIndexEntry[] : []
      const next = Array.isArray(payload[STORAGE_KEYS.autoBackupIndex]) ? payload[STORAGE_KEYS.autoBackupIndex] as AutoBackupIndexEntry[] : []
      const prevCommitted = prev.filter((e) => e.staged !== true && e.settlement !== 'discard').length
      const nextCommitted = next.filter((e) => e.staged !== true && e.settlement !== 'discard').length
      if (nextCommitted > prevCommitted) {
        (chrome.runtime as { lastError?: { message: string } }).lastError = { message: 'simulated-promote-down' }
        cb?.()
;(chrome.runtime as { lastError?: { message: string } }).lastError = undefined
        return
      }
    }
    return origSet(payload, cb as never)
  }) as typeof chrome.storage.local.set
  ;(indexedDB as unknown as { open: typeof indexedDB.open }).open = (name: string, version?: number) => {
    const req = origOpen(name, version)
    req.addEventListener('success', () => {
      if (name !== 'curatorBookmarkHeavyUserData') return
      const db = req.result
      const origTx = db.transaction.bind(db)
      db.transaction = ((storeNames: string | Iterable<string>, mode?: IDBTransactionMode, options?: IDBTransactionOptions) => {
        const tx = origTx(storeNames, mode, options)
        const origObjectStore = tx.objectStore.bind(tx)
        tx.objectStore = (storeName: string) => {
          const store = origObjectStore(storeName)
          if (storeName === 'autoBackups') {
            const origGet = store.get.bind(store)
            const origPut = store.put.bind(store)
            store.get = (key: IDBValidKey | IDBKeyRange) => {
              if (key === 'settlement-ledger:active' && failLedgerRead) {
                throw new Error('simulated-ledger-read-down')
              }
              return origGet(key)
            }
            store.put = (val: unknown, key?: IDBValidKey) => {
              if ((val as { backupId?: string })?.backupId === 'settlement-ledger:active' && failLedgerWrite) {
                throw new Error('simulated-ledger-write-down')
              }
              return origPut(val, key)
            }
          }
          return store
        }
        return tx
      }) as typeof db.transaction
    })
    return req
  }

  try {
    const res = await executeExternalBookmarkFileImport({ rawText: csv, fileName: 'r5-4.csv' })
    assert.equal(res.statusTone, 'error')
    assert.equal(res.backfilledMetadataCount, 1)

    // Local storage recovers while IDB ledger read stays down -> same-page memory fallback promotes!
    failPromote = false
    failLedgerWrite = false
    failLedgerRead = true
    const points = await listAutoBackupPoints()
    assert.equal(points.length, 1)
    assert.equal(points[0]?.operationReason, '外部书签补全 1 条标签/笔记')

    // Also verify dropped-page case: clear memory fallback while another writing entry failed both promote and ledger write
    failPromote = true
    failLedgerWrite = true
    failLedgerRead = false
    const csv2 = ['Title,URL,Folder,Tags,Note', 'Alpha,https://r5-4.example/a,,extra-tag,'].join('\n')
    const res2 = await executeExternalBookmarkFileImport({ rawText: csv2, fileName: 'r5-4b.csv' })
    assert.equal(res2.statusTone, 'error')
    // Simulate original page closed (memory fallback lost) before storage and IDB recover
    __resetAutoBackupSettlementFallbackForTest()
    failPromote = false
    failLedgerWrite = false
    await reconcileAutoBackupSettlements()
    const recoveredPoints = await listAutoBackupPoints()
    assert.equal(recoveredPoints.length, 2)
    assert.equal(recoveredPoints[0]?.operationReason, '外部书签补全 1 条标签/笔记')
  } finally {
    chrome.storage.local.set = origSet
    ;(indexedDB as unknown as { open: typeof indexedDB.open }).open = origOpen
  }
})
