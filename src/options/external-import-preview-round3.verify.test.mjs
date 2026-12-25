import assert from 'node:assert/strict'
import path from 'node:path'
import { beforeEach, test } from 'node:test'
import vm from 'node:vm'
import { build } from 'esbuild'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'

const WORKSPACE_ROOT = process.cwd()

const bundleResult = await build({
  stdin: {
    contents: [
      `export * as importMod from './src/options/external-bookmark-import.ts'`,
      `export * as bookmarksApi from './src/shared/bookmarks-api.ts'`,
      `export * as backupMod from './src/shared/backup.ts'`,
      `export * as autoBackupIndexMod from './src/shared/auto-backup-index.ts'`,
      `export * as tagsMod from './src/shared/bookmark-tags.ts'`,
      `export * as dbMod from './src/shared/repositories/curator-data-db.ts'`
    ].join('\n'),
    resolveDir: WORKSPACE_ROOT,
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  write: false
})

const bundleCode = bundleResult.outputFiles[0].text
const bundleDataUrl = `data:text/javascript;base64,${Buffer.from(bundleCode, 'utf8').toString('base64')}`
const { importMod, bookmarksApi, backupMod, autoBackupIndexMod, tagsMod, dbMod } = await import(bundleDataUrl)

const helpersBundleResult = await build({
  entryPoints: [path.join(WORKSPACE_ROOT, 'src/options/external-import-preview-helpers.ts')],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node22',
  write: false
})
const helpersCjsCode = helpersBundleResult.outputFiles[0].text

function loadHelpersInIsolatedRealm(realmGlobals = {}) {
  const exportsObj = {}
  const moduleObj = { exports: exportsObj }
  const context = vm.createContext({
    console,
    Date,
    Math,
    Promise,
    Error,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Symbol,
    setTimeout,
    clearTimeout,
    module: moduleObj,
    exports: exportsObj,
    ...realmGlobals
  })
  vm.runInContext(helpersCjsCode, context)
  return context.module.exports
}

function createMockWebLocks() {
  const held = new Set()
  return {
    async request(name, optionsOrCb, maybeCb) {
      const options = typeof optionsOrCb === 'function' ? {} : (optionsOrCb || {})
      const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb
      if (options.ifAvailable && held.has(name)) {
        return await cb(null)
      }
      held.add(name)
      try {
        return await cb({ name, mode: options.mode || 'exclusive' })
      } finally {
        held.delete(name)
      }
    }
  }
}

let bookmarkTree = []
let storageLocal = {}
let nextId = 200
let beforeStorageSet = null
let onGetTreeHook = null

function clone(value) {
  return structuredClone(value)
}

function findNode(nodes, id) {
  for (const node of nodes) {
    if (node.id === id) return node
    if (node.children?.length) {
      const found = findNode(node.children, id)
      if (found) return found
    }
  }
  return null
}

function removeNodeById(nodes, id) {
  for (let i = 0; i < nodes.length; i += 1) {
    if (nodes[i].id === id) {
      nodes.splice(i, 1)
      return true
    }
    if (nodes[i].children?.length && removeNodeById(nodes[i].children, id)) {
      return true
    }
  }
  return false
}

function countAllBookmarks(nodes) {
  let count = 0
  for (const node of nodes) {
    if (typeof node.url === 'string') count += 1
    if (node.children?.length) count += countAllBookmarks(node.children)
  }
  return count
}

function installMockChromeEnv(barChildren = [], otherChildren = []) {
  storageLocal = {}
  nextId = 200
  beforeStorageSet = null
  onGetTreeHook = null
  bookmarkTree = [
    {
      id: '0',
      title: '',
      syncing: false,
      children: [
        { id: '1', parentId: '0', title: '书签栏', syncing: false, children: clone(barChildren) },
        { id: '2', parentId: '0', title: '其他书签', syncing: false, children: clone(otherChildren) }
      ]
    }
  ]

  globalThis.indexedDB = new IDBFactory()
  globalThis.IDBKeyRange = IDBKeyRange
  dbMod.resetCuratorDataDbForTest()
  tagsMod.__resetBookmarkTagRepositoryForTest()
  autoBackupIndexMod.__resetAutoBackupSettlementFallbackForTest()
  Object.defineProperty(globalThis, 'navigator', {
    value: { locks: createMockWebLocks() },
    configurable: true,
    writable: true
  })

  globalThis.chrome = {
    runtime: { lastError: undefined },
    storage: {
      local: {
        get(keys, cb) {
          const out = {}
          if (keys == null) Object.assign(out, clone(storageLocal))
          else if (typeof keys === 'string') {
            if (keys in storageLocal) out[keys] = clone(storageLocal[keys])
          } else if (Array.isArray(keys)) {
            for (const key of keys) {
              if (key in storageLocal) out[key] = clone(storageLocal[key])
            }
          } else {
            for (const [key, fallback] of Object.entries(keys)) {
              out[key] = key in storageLocal ? clone(storageLocal[key]) : clone(fallback)
            }
          }
          if (cb) { cb(out); return }
          return Promise.resolve(out)
        },
        set(items, cb) {
          if (beforeStorageSet) beforeStorageSet(items)
          Object.assign(storageLocal, clone(items))
          if (cb) { cb(); return }
          return Promise.resolve()
        },
        remove(keys, cb) {
          const list = Array.isArray(keys) ? keys : [keys]
          for (const key of list) delete storageLocal[key]
          if (cb) { cb(); return }
          return Promise.resolve()
        }
      }
    },
    bookmarks: {
      getTree(cb) {
        if (onGetTreeHook) {
          return onGetTreeHook(cb, () => clone(bookmarkTree))
        }
        const snap = clone(bookmarkTree)
        if (cb) { cb(snap); return }
        return Promise.resolve(snap)
      },
      create(details, cb) {
        const parent = findNode(bookmarkTree, details.parentId || '2')
        if (!parent || typeof parent.url === 'string') {
          const err = new Error('Invalid parent bookmark id.')
          if (cb) {
            globalThis.chrome.runtime.lastError = { message: err.message }
            cb(undefined)
            globalThis.chrome.runtime.lastError = undefined
            return
          }
          return Promise.reject(err)
        }
        const created = {
          id: String(nextId++),
          parentId: parent.id,
          title: details.title || '',
          syncing: false,
          ...(details.url ? { url: details.url } : { children: [] })
        }
        parent.children = parent.children || []
        parent.children.push(created)
        const copy = clone(created)
        if (cb) { cb(copy); return }
        return Promise.resolve(copy)
      },
      remove(id, cb) {
        removeNodeById(bookmarkTree, id)
        if (cb) { cb(); return }
        return Promise.resolve()
      }
    }
  }
}

beforeEach(() => {
  installMockChromeEnv()
})

test('R3 Blocker #1: inside Web Lock, dedup reads getFreshBookmarkTree instead of reusing a stale pre-lock in-flight getBookmarkTree', async () => {
  installMockChromeEnv([
    { id: '30', parentId: '1', title: 'Target', syncing: false, children: [] }
  ])

  let resolveStaleTree
  const staleTreeSnapshot = clone(bookmarkTree)
  let getTreeCallCount = 0
  onGetTreeHook = (cb, getCurrent) => {
    getTreeCallCount += 1
    if (getTreeCallCount === 1) {
      // Pre-lock in-flight getBookmarkTree call that hangs until after another page writes!
      const delayed = new Promise((resolve) => { resolveStaleTree = () => resolve(clone(staleTreeSnapshot)) })
      if (cb) { delayed.then(cb); return }
      return delayed
    }
    const fresh = getCurrent()
    if (cb) { cb(fresh); return }
    return Promise.resolve(fresh)
  }

  // 1. Pre-lock caller kicks off getBookmarkTree() which stays pending with the stale empty snapshot.
  const staleInFlight = bookmarksApi.getBookmarkTree()
  assert.equal(getTreeCallCount, 1)

  // 2. Another page writes the same URL to the live bookmark tree before we acquire the lock.
  findNode(bookmarkTree, '1').children.push({
    id: '99',
    parentId: '1',
    title: 'Already Imported',
    syncing: false,
    url: 'https://fresh-race.example/item'
  })

  // 3. Acquire Web Lock and run import with default tree reader (must call getFreshBookmarkTree, NOT reuse staleInFlight!). Release the stale in-flight tree only after reconcile finishes and import enters its tree read.
  const importPromise = importMod.executeExternalBookmarkFileImport({
    rawText: '- [Race Item](https://fresh-race.example/item)\n',
    fileName: 'race.md',
    targetParentId: '30',
    exclusiveLock: true,
    deps: {
      reconcileAutoBackupSettlements: async () => {
        queueMicrotask(() => queueMicrotask(() => resolveStaleTree()))
      },
      withSuppressedAutoBookmarkMutations: async (fn) => fn()
    }
  })

  const result = await importPromise
  await staleInFlight

  assert.equal(getTreeCallCount, 2, 'import inside lock must issue a fresh chrome.bookmarks.getTree call')
  assert.equal(result.statusTone, 'neutral', 'must see fresh live bookmark and skip duplicate')
  assert.equal(result.importedCount, 0)
  assert.equal(countAllBookmarks(bookmarkTree), 1, 'final tree must contain only 1 copy of URL')
})

test('R3 Blocker #2a: pure-backfill aborts inside transaction when target is deleted upon markWriteStarted completion', async () => {
  installMockChromeEnv([
    { id: '10', parentId: '1', title: 'Existing', syncing: false, url: 'https://backfill-gap.example/1' },
    { id: '40', parentId: '1', title: 'Vanishing Target', syncing: false, children: [] }
  ])

  const result = await importMod.executeExternalBookmarkFileImport({
    rawText: 'url,title,tags,note\nhttps://backfill-gap.example/1,Existing,"tag1","note after markWriteStarted"\n',
    fileName: 'backfill-gap.csv',
    targetParentId: '40',
    deps: {
      withSuppressedAutoBookmarkMutations: async (fn) => fn(),
      stageAutoBackupBeforeDangerousOperation: async (opts) => {
        const realHandle = await backupMod.stageAutoBackupBeforeDangerousOperation(opts)
        return {
          result: realHandle.result,
          async markWriteStarted() {
            await realHandle.markWriteStarted()
            // Target deleted right as markWriteStarted completes, before applyBackfill transaction reads live tree!
            removeNodeById(bookmarkTree, '40')
          },
          commit: () => realHandle.commit(),
          discard: () => realHandle.discard()
        }
      }
    }
  })

  assert.equal(result.statusTone, 'error')
  assert.equal(result.errorCode, 'target-invalid')
  assert.equal(result.userFacingStatus, importMod.T10B_IMPORT_PREVIEW_TARGET_INVALID)
  assert.equal(result.recoveryPointState, 'none')
  assert.equal(result.backfilledMetadataCount, 0)
  const tagIndex = await tagsMod.loadBookmarkTagIndex()
  assert.equal(tagIndex.records['10'], undefined, 'must write 0 notes/tags when target vanished at markWriteStarted')
  assert.equal((await backupMod.listAutoBackupPoints()).length, 0)
  assert.equal((storageLocal.curatorBookmarkAutoBackupIndex || []).length, 0)
})

test('R3 Blocker #2b: new-bookmark import aborts as target-invalid with 0 createBookmark calls when target is deleted during suppression startup', async () => {
  installMockChromeEnv([
    { id: '41', parentId: '1', title: 'Vanishing New Target', syncing: false, children: [] }
  ])

  let createCalls = 0
  const result = await importMod.executeExternalBookmarkFileImport({
    rawText: '- [Never Create](https://suppress-gap.example/1)\n',
    fileName: 'suppress-gap.md',
    targetParentId: '41',
    deps: {
      withSuppressedAutoBookmarkMutations: async (fn) => {
        // Target deleted while starting auto-mutation suppression, before callback runs!
        removeNodeById(bookmarkTree, '41')
        return await fn()
      },
      createBookmark: async (details) => {
        createCalls += 1
        return new Promise((resolve) => globalThis.chrome.bookmarks.create(details, resolve))
      }
    }
  })

  assert.equal(createCalls, 0, 'must re-validate inside runSuppressed before first createBookmark call')
  assert.equal(result.statusTone, 'error')
  assert.equal(result.errorCode, 'target-invalid', 'must report target-invalid instead of write-failed')
  assert.equal(result.userFacingStatus, importMod.T10B_IMPORT_PREVIEW_TARGET_INVALID)
  assert.equal(result.recoveryPointState, 'none')
  assert.equal(result.importedCount, 0)
  assert.equal((await backupMod.listAutoBackupPoints()).length, 0)
  assert.equal((storageLocal.curatorBookmarkAutoBackupIndex || []).length, 0)
})

test('R3 Blocker #3: cross-page lock uses Web Locks across independent VM realms and strictly fails closed without unsafe session fallback', async () => {
  // 1. Two independent VM realms (no shared globalThis/Symbol) sharing one Web Lock manager.
  const sharedLocks = createMockWebLocks()
  const realmA = loadHelpersInIsolatedRealm({ navigator: { locks: sharedLocks } })
  const realmB = loadHelpersInIsolatedRealm({ navigator: { locks: sharedLocks } })

  let active = 0
  let peak = 0
  let releaseA
  let startedA
  const startedPromiseA = new Promise((r) => { startedA = r })
  const holdA = new Promise((r) => { releaseA = r })

  const runA = realmA.withExternalBookmarkImportExclusiveLock(async () => {
    active += 1
    peak = Math.max(peak, active)
    startedA()
    await holdA
    active -= 1
    return 'from-A'
  })
  await startedPromiseA

  const runB = await realmB.withExternalBookmarkImportExclusiveLock(async () => {
    active += 1
    peak = Math.max(peak, active)
    active -= 1
    return 'from-B'
  })
  assert.equal(runB.acquired, false)
  assert.equal(peak, 1)

  releaseA()
  const doneA = await runA
  assert.equal(doneA.acquired, true)
  assert.equal(doneA.value, 'from-A')

  // 2. Missing navigator.locks MUST fail closed even if chrome.storage.session is present!
  const sessionStore = {}
  const fakeChromeWithSession = {
    runtime: {},
    storage: {
      session: {
        get: async () => ({ ...sessionStore }),
        set: async (items) => Object.assign(sessionStore, items),
        remove: async (keys) => { for (const k of keys) delete sessionStore[k] }
      }
    }
  }
  const noLocksRealm = loadHelpersInIsolatedRealm({
    navigator: {},
    chrome: fakeChromeWithSession
  })
  let workRanNoLocks = 0
  const noLocksRes = await noLocksRealm.withExternalBookmarkImportExclusiveLock(async () => {
    workRanNoLocks += 1
    return 'should-never-run'
  })
  assert.equal(noLocksRes.acquired, false)
  assert.equal(workRanNoLocks, 0, 'missing Web Locks must strictly fail closed without running work')

  // 3. Throwing / rejecting navigator.locks.request MUST fail closed without running work!
  const throwingLocksRealm = loadHelpersInIsolatedRealm({
    navigator: {
      locks: {
        request() { throw new Error('SecurityError: locks denied') }
      }
    }
  })
  let workRanThrow = 0
  const throwRes = await throwingLocksRealm.withExternalBookmarkImportExclusiveLock(async () => {
    workRanThrow += 1
    return 'should-never-run'
  })
  assert.equal(throwRes.acquired, false)
  assert.equal(workRanThrow, 0)

  const rejectingLocksRealm = loadHelpersInIsolatedRealm({
    navigator: {
      locks: {
        request: () => Promise.reject(new Error('NotSupportedError'))
      }
    }
  })
  let workRanReject = 0
  const rejectRes = await rejectingLocksRealm.withExternalBookmarkImportExclusiveLock(async () => {
    workRanReject += 1
    return 'should-never-run'
  })
  assert.equal(rejectRes.acquired, false)
  assert.equal(workRanReject, 0)

  // 4. executeExternalBookmarkFileImport({ exclusiveLock: true }) with missing locks aborts with 0 writes.
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true, writable: true })
  const failClosedImport = await importMod.executeExternalBookmarkFileImport({
    rawText: '- [Blocked](https://no-locks.example/1)\n',
    fileName: 'no-locks.md',
    exclusiveLock: true,
    deps: { withSuppressedAutoBookmarkMutations: async (fn) => fn() }
  })
  assert.equal(failClosedImport.statusTone, 'error')
  assert.equal(failClosedImport.importedCount, 0)
  assert.equal(countAllBookmarks(bookmarkTree), 0)
  assert.equal((await backupMod.listAutoBackupPoints()).length, 0)
})

test('R3 Blocker #4: target invalidation reports honest unconfirmed state when staged recovery discard fails', async () => {
  installMockChromeEnv([
    { id: '50', parentId: '1', title: 'Target Discard Fail', syncing: false, children: [] }
  ])

  const result = await importMod.executeExternalBookmarkFileImport({
    rawText: '- [Aborted](https://discard-fail.example/1)\n',
    fileName: 'discard-fail.md',
    targetParentId: '50',
    deps: {
      withSuppressedAutoBookmarkMutations: async (fn) => fn(),
      stageAutoBackupBeforeDangerousOperation: async (opts) => {
        const realHandle = await backupMod.stageAutoBackupBeforeDangerousOperation(opts)
        removeNodeById(bookmarkTree, '50')
        beforeStorageSet = (items) => {
          if (Object.prototype.hasOwnProperty.call(items, 'curatorBookmarkAutoBackupIndex')) {
            throw new Error('storage write locked during discard')
          }
        }
        return realHandle
      }
    }
  })

  assert.equal(result.statusTone, 'error')
  assert.equal(result.errorCode, 'target-invalid', 'must preserve target-invalid so dialog keeps confirm disabled')
  assert.equal(result.recoveryPointState, 'unconfirmed', 'must honestly report unconfirmed when discard failed')
  assert.equal(
    result.userFacingStatus,
    '所选目标文件夹已不存在、已被删除或受浏览器管理不可写入，已中止导入且未写入任何书签；但撤回暂存的自动恢复点尚未确认完成，请重新选择目标文件夹，并可在恢复点列表中核对。'
  )
  assert.equal(result.importedCount, 0)
  assert.equal(countAllBookmarks(bookmarkTree), 0)
})

test('R3 Blocker #5: recovery point final state uses explicit boolean ok (catch commit recovery -> saved; Error("") -> unconfirmed)', async () => {
  // Case A: first commit fails, second bookmark fails, final catch commit succeeds -> recoveryPointState='saved'
  let commitAttempts = 0
  const partialRecovered = await importMod.executeExternalBookmarkFileImport({
    rawText: '- [One](https://b5-a.example/1)\n- [Two](https://b5-a.example/2)\n',
    fileName: 'b5-a.md',
    deps: {
      withSuppressedAutoBookmarkMutations: async (fn) => fn(),
      createBookmark: async (details) => {
        if (details.url === 'https://b5-a.example/2') throw new Error('second-item-failed')
        return new Promise((resolve) => globalThis.chrome.bookmarks.create(details, resolve))
      },
      stageAutoBackupBeforeDangerousOperation: async (opts) => {
        const realHandle = await backupMod.stageAutoBackupBeforeDangerousOperation(opts)
        return {
          result: realHandle.result,
          markWriteStarted: () => realHandle.markWriteStarted(),
          discard: () => realHandle.discard(),
          async commit() {
            commitAttempts += 1
            if (commitAttempts === 1) throw new Error('transient-commit-failure')
            return await realHandle.commit()
          }
        }
      }
    }
  })
  assert.equal(commitAttempts, 2)
  assert.equal(partialRecovered.statusTone, 'error')
  assert.equal(partialRecovered.importedCount, 1)
  assert.equal(partialRecovered.recoveryPointState, 'saved', 'catch commit succeeded so recovery point MUST be saved')
  assert.equal(
    partialRecovered.userFacingStatus,
    '已写入 1 条书签，但后续写入中断；自动恢复点已保存，可随时回退。'
  )
  assert.equal((await backupMod.listAutoBackupPoints()).length, 1)

  // Case B: commit persistently throws new Error('') -> must NEVER report success or saved!
  installMockChromeEnv()
  const emptyErrFull = await importMod.executeExternalBookmarkFileImport({
    rawText: '- [One](https://b5-b.example/1)\n',
    fileName: 'b5-b.md',
    deps: {
      withSuppressedAutoBookmarkMutations: async (fn) => fn(),
      stageAutoBackupBeforeDangerousOperation: async (opts) => {
        const realHandle = await backupMod.stageAutoBackupBeforeDangerousOperation(opts)
        return {
          result: realHandle.result,
          markWriteStarted: () => realHandle.markWriteStarted(),
          discard: () => realHandle.discard(),
          async commit() { throw new Error('') }
        }
      }
    }
  })
  assert.equal(emptyErrFull.statusTone, 'error', 'Error("") commit failure must NEVER return success')
  assert.equal(emptyErrFull.errorCode, 'recovery-commit-failed')
  assert.equal(emptyErrFull.recoveryPointState, 'unconfirmed')
  assert.match(emptyErrFull.userFacingStatus, /自动恢复点尚未确认完成/)
  assert.equal(storageLocal.curatorBookmarkAutoBackupIndex?.[0]?.staged, true, 'raw index entry remains staged until reconciled')

  // Case C: partial write failure + commit persistently throws new Error('') -> recoveryPointState='unconfirmed'
  installMockChromeEnv()
  const emptyErrPartial = await importMod.executeExternalBookmarkFileImport({
    rawText: '- [One](https://b5-c.example/1)\n- [Two](https://b5-c.example/2)\n',
    fileName: 'b5-c.md',
    deps: {
      withSuppressedAutoBookmarkMutations: async (fn) => fn(),
      createBookmark: async (details) => {
        if (details.url === 'https://b5-c.example/2') throw new Error('second-failed')
        return new Promise((resolve) => globalThis.chrome.bookmarks.create(details, resolve))
      },
      stageAutoBackupBeforeDangerousOperation: async (opts) => {
        const realHandle = await backupMod.stageAutoBackupBeforeDangerousOperation(opts)
        return {
          result: realHandle.result,
          markWriteStarted: () => realHandle.markWriteStarted(),
          discard: () => realHandle.discard(),
          async commit() { throw new Error('') }
        }
      }
    }
  })
  assert.equal(emptyErrPartial.statusTone, 'error')
  assert.equal(emptyErrPartial.errorCode, 'partial-write-failed')
  assert.equal(emptyErrPartial.recoveryPointState, 'unconfirmed')
  assert.equal(
    emptyErrPartial.userFacingStatus,
    '已写入 1 条书签，但后续写入中断；自动恢复点尚未确认完成，请先核对书签后再决定是否重新导入。'
  )
})

test('R3 Blocker #6: partial failure distinguishes pure-backfill (101 existing) and mixed (1 new + 101 existing) counts', async () => {
  // 1. Pure backfill: 101 existing bookmarks, batch 1 backfills 100, batch 2 throws.
  const existing101 = Array.from({ length: 101 }, (_, i) => ({
    id: String(1000 + i),
    parentId: '1',
    title: `Existing ${i}`,
    syncing: false,
    url: `https://b6-pure.example/${i}`
  }))
  installMockChromeEnv(existing101)
  const csv101 = ['url,title,tags,note', ...existing101.map((b, i) => `${b.url},${b.title},"t${i}","note ${i}"`)].join('\n')

  let backfillBatchCalls = 0
  const pureBackfillFail = await importMod.executeExternalBookmarkFileImport({
    rawText: csv101,
    fileName: 'pure-101.csv',
    deps: {
      withSuppressedAutoBookmarkMutations: async (fn) => fn(),
      backfillMissingBookmarkMetadata: async (entries, now, opts) => {
        backfillBatchCalls += 1
        if (backfillBatchCalls === 2) throw new Error('batch-2-storage-failure')
        return await tagsMod.backfillMissingBookmarkMetadata(entries, now, opts)
      }
    }
  })
  assert.equal(pureBackfillFail.statusTone, 'error')
  assert.equal(pureBackfillFail.importedCount, 0)
  assert.equal(pureBackfillFail.backfilledMetadataCount, 100)
  assert.equal(pureBackfillFail.recoveryPointState, 'saved')
  assert.equal(
    pureBackfillFail.userFacingStatus,
    '未新增书签，仅已补全 100 条已有书签的标签或笔记，但后续写入中断；自动恢复点已保存，可随时回退。'
  )

  // 2. Mixed: 1 new bookmark + 101 existing bookmarks, new bookmark succeeds, batch 1 backfills 100, batch 2 throws.
  installMockChromeEnv(existing101)
  const mixedCsv = [
    'url,title,tags,note',
    'https://b6-new.example/brand-new,Brand New,"fresh","new note"',
    ...existing101.map((b, i) => `${b.url},${b.title},"t${i}","note ${i}"`)
  ].join('\n')

  let mixedBackfillCalls = 0
  const mixedFail = await importMod.executeExternalBookmarkFileImport({
    rawText: mixedCsv,
    fileName: 'mixed-102.csv',
    deps: {
      withSuppressedAutoBookmarkMutations: async (fn) => fn(),
      backfillMissingBookmarkMetadata: async (entries, now, opts) => {
        mixedBackfillCalls += 1
        // Call 1 = flushPendingNewMetadata (1 new item); Call 2 = existing batch 1 (100 items); Call 3 = existing batch 2 (1 item -> fail!)
        if (mixedBackfillCalls === 3) throw new Error('mixed-batch-2-failure')
        return await tagsMod.backfillMissingBookmarkMetadata(entries, now, opts)
      }
    }
  })
  assert.equal(mixedFail.statusTone, 'error')
  assert.equal(mixedFail.importedCount, 1)
  assert.equal(mixedFail.backfilledMetadataCount, 100)
  assert.equal(mixedFail.recoveryPointState, 'saved')
  assert.equal(
    mixedFail.userFacingStatus,
    '已新增 1 条书签并补全 100 条已有书签的标签或笔记，但后续写入中断；自动恢复点已保存，可随时回退。'
  )

  // Verify the 3 newly added Round 3 copy constants verbatim.
  assert.equal(
    importMod.T10B_IMPORT_PREVIEW_TARGET_INVALID_DISCARD_UNCONFIRMED,
    '所选目标文件夹已不存在、已被删除或受浏览器管理不可写入，已中止导入且未写入任何书签；但撤回暂存的自动恢复点尚未确认完成，请重新选择目标文件夹，并可在恢复点列表中核对。'
  )
  assert.equal(
    importMod.T10B_IMPORT_PREVIEW_PARTIAL_BACKFILL_FAILED,
    '未新增书签，仅已补全 {enrichedCount} 条已有书签的标签或笔记，但后续写入中断；{recoveryNote}。'
  )
  assert.equal(
    importMod.T10B_IMPORT_PREVIEW_PARTIAL_MIXED_FAILED,
    '已新增 {importedCount} 条书签并补全 {enrichedCount} 条已有书签的标签或笔记，但后续写入中断；{recoveryNote}。'
  )
})

test('R3 Todo #1 & #2: separate target-invalid error from file error, and map valid-file getTree failure to LOAD_FOLDERS_FAILED', async () => {
  // Todo #2: valid file + getTree failure -> ExternalImportTreeLoadError -> LOAD_FOLDERS_FAILED (never READ_FILE_FAILED).
  let caught = null
  try {
    await importMod.previewExternalBookmarkFileImport(
      '- [Valid](https://valid-tree-fail.example/1)\n',
      'valid.md',
      {
        getBookmarkTree: async () => {
          throw new Error('Bookmarks API temporarily unavailable')
        }
      }
    )
  } catch (err) {
    caught = err
  }
  assert.ok(caught, 'preview must reject when getTree fails on a valid file')
  assert.equal(caught instanceof importMod.ExternalImportTreeLoadError, true)
  const classifiedTreeErr = importMod.classifyExternalImportPreviewError(caught)
  assert.equal(classifiedTreeErr.kind, 'folder-load')
  assert.equal(classifiedTreeErr.message, importMod.T10B_IMPORT_PREVIEW_LOAD_FOLDERS_FAILED)
  assert.equal(importMod.mapExternalImportReadError(caught), importMod.T10B_IMPORT_PREVIEW_LOAD_FOLDERS_FAILED)

  // Todo #1: dialog error-state transition keeps targetError sticky across file replacement until explicit folder pick or reset.
  let state = importMod.createEmptyExternalImportDialogErrors()
  state = importMod.reduceExternalImportDialogErrors(state, {
    type: 'submit-failed',
    errorCode: 'target-invalid',
    message: importMod.T10B_IMPORT_PREVIEW_TARGET_INVALID
  })
  assert.equal(importMod.getExternalImportDialogDisplayError(state), importMod.T10B_IMPORT_PREVIEW_TARGET_INVALID)

  // Replacing file clears only fileError/submitError — MUST NOT clear targetError!
  state = importMod.reduceExternalImportDialogErrors(state, { type: 'pick-file-start' })
  assert.equal(
    importMod.getExternalImportDialogDisplayError(state),
    importMod.T10B_IMPORT_PREVIEW_TARGET_INVALID,
    'swapping files after target invalidation must keep target-invalid guidance visible'
  )

  // Folder refresh after target invalidation also preserves targetError!
  state = importMod.reduceExternalImportDialogErrors(state, { type: 'folder-refresh-ok' })
  assert.equal(importMod.getExternalImportDialogDisplayError(state), importMod.T10B_IMPORT_PREVIEW_TARGET_INVALID)

  // Explicit folder selection clears targetError and folderLoadError!
  state = importMod.reduceExternalImportDialogErrors(state, { type: 'select-target-folder' })
  assert.equal(importMod.getExternalImportDialogDisplayError(state), '')

  // Folder load failure on valid file sets folderLoadError without polluting fileError.
  state = importMod.reduceExternalImportDialogErrors(state, {
    type: 'preview-failed',
    kind: 'folder-load',
    message: importMod.T10B_IMPORT_PREVIEW_LOAD_FOLDERS_FAILED
  })
  assert.equal(importMod.getExternalImportDialogDisplayError(state), importMod.T10B_IMPORT_PREVIEW_LOAD_FOLDERS_FAILED)
})

test('R4: pure backfill re-checks the target inside every batch until something has really been written', async () => {
  for (const { firstBatchGone, expected } of [
    { firstBatchGone: true, expected: 'target-invalid' },
    { firstBatchGone: false, expected: undefined }
  ]) {
    const existing = Array.from({ length: 101 }, (_, i) => ({
      id: String(1000 + i), parentId: '1', title: `Existing ${i}`, syncing: false, url: `https://late-target.example/${i}`
    }))
    installMockChromeEnv([...existing, { id: '60', parentId: '1', title: 'Late Target', syncing: false, children: [] }])
    let writeStarts = 0
    const result = await importMod.executeExternalBookmarkFileImport({
      rawText: ['url,title,tags,note', ...existing.map((b, i) => `${b.url},${b.title},"t${i}","note ${i}"`)].join('\n'),
      fileName: 'late-target.csv',
      targetParentId: '60',
      deps: {
        withSuppressedAutoBookmarkMutations: async (fn) => fn(),
        stageAutoBackupBeforeDangerousOperation: async (opts) => {
          const realHandle = await backupMod.stageAutoBackupBeforeDangerousOperation(opts)
          return {
            result: realHandle.result,
            async markWriteStarted() {
              await realHandle.markWriteStarted()
              writeStarts += 1
              if (writeStarts === 1 && firstBatchGone) for (const b of existing.slice(0, 100)) removeNodeById(bookmarkTree, b.id)
              if (writeStarts === 2) removeNodeById(bookmarkTree, '60')
            },
            commit: () => realHandle.commit(),
            discard: () => realHandle.discard()
          }
        }
      }
    })
    const tagIndex = await tagsMod.loadBookmarkTagIndex()
    const points = await backupMod.listAutoBackupPoints()
    assert.equal(result.errorCode, expected)
    if (firstBatchGone) {
      assert.equal(writeStarts, 2)
      assert.equal(result.statusTone, 'error')
      assert.equal(result.userFacingStatus, importMod.T10B_IMPORT_PREVIEW_TARGET_INVALID)
      assert.equal(result.recoveryPointState, 'none')
      assert.equal(result.backfilledMetadataCount, 0)
      assert.deepEqual(Object.keys(tagIndex.records), [])
      assert.equal(points.length, 0)
      assert.equal((storageLocal.curatorBookmarkAutoBackupIndex || []).length, 0)
    } else {
      assert.equal(result.statusTone, 'success')
      assert.equal(result.backfilledMetadataCount, 101)
      assert.equal(result.recoveryPointState, 'saved')
      assert.equal(points.length, 1)
    }
  }
})

test('R4: an unavailable lock is reported as unavailable, only a held lock is reported as busy', async () => {
  const unavailable = '当前浏览器环境暂时无法启用并发写入保护，已中止导入且未写入任何书签；请刷新或重新打开设置页后重试。'
  const throwingGetter = {}
  Object.defineProperty(throwingGetter, 'locks', { get() { throw new Error('SecurityError: locks denied') } })
  const heldLock = { locks: { request: async (_name, _options, callback) => callback(null) } }
  for (const [navigatorValue, errorCode, message] of [
    [throwingGetter, 'lock-unavailable', unavailable],
    [{}, 'lock-unavailable', unavailable],
    [{ locks: { request: () => Promise.reject(new Error('NotSupportedError')) } }, 'lock-unavailable', unavailable],
    [{ locks: { request() { throw new Error('SecurityError') } } }, 'lock-unavailable', unavailable],
    [heldLock, 'busy-conflict', importMod.T10B_IMPORT_PREVIEW_BUSY_CONFLICT]
  ]) {
    installMockChromeEnv()
    Object.defineProperty(globalThis, 'navigator', { value: navigatorValue, configurable: true, writable: true })
    const result = await importMod.executeExternalBookmarkFileImport({
      rawText: '- [Blocked](https://lock-reason.example/1)\n',
      fileName: 'lock-reason.md',
      exclusiveLock: true,
      deps: { withSuppressedAutoBookmarkMutations: async (fn) => fn() }
    })
    assert.equal(result.errorCode, errorCode)
    assert.equal(result.userFacingStatus, message)
    assert.equal(result.status, message)
    assert.equal(result.statusTone, 'error')
    assert.equal(result.recoveryPointState, 'none')
    assert.equal(countAllBookmarks(bookmarkTree), 0)
  }
})

test('R4: folder list and preview failures are tracked apart in both completion orders', () => {
  const failed = importMod.T10B_IMPORT_PREVIEW_LOAD_FOLDERS_FAILED
  const show = (actions) => importMod.getExternalImportDialogDisplayError(
    actions.reduce(importMod.reduceExternalImportDialogErrors, importMod.createEmptyExternalImportDialogErrors())
  )
  const start = [{ type: 'folder-refresh-start', mode: 'initial' }, { type: 'pick-file-start' }]
  const previewFailed = { type: 'preview-failed', kind: 'folder-load', message: failed }
  const listFailed = { type: 'folder-refresh-failed', message: failed }
  const listOk = { type: 'folder-refresh-ok' }
  assert.equal(show([...start, previewFailed, listOk]), failed)
  assert.equal(show([...start, listOk, previewFailed]), failed)
  assert.equal(show([...start, previewFailed, listOk, { type: 'select-target-folder' }]), failed)
  assert.equal(show([...start, previewFailed, listOk, { type: 'pick-file-start' }]), '')
  assert.equal(show([...start, listFailed, { type: 'pick-file-start' }]), failed)
  assert.equal(show([...start, listFailed, previewFailed, { type: 'folder-refresh-start', mode: 'preserve' }, listOk]), failed)
  assert.equal(show([...start, listFailed, previewFailed, { type: 'reset' }]), '')
})
