import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { build } from 'esbuild'
import { IDBFactory } from 'fake-indexeddb'

async function loadTestModules(instanceTag = 'primary') {
  const result = await build({
    stdin: {
      contents: [
        `// test-instance: ${instanceTag}`,
        "export * from './src/options/external-bookmark-import.ts'",
        "export { listAutoBackupPoints, stageAutoBackupBeforeDangerousOperation } from './src/shared/backup.ts'",
        "export { __resetAutoBackupSettlementFallbackForTest } from './src/shared/auto-backup-index.ts'",
        "export { __resetBookmarkTagRepositoryForTest, loadBookmarkTagIndex } from './src/shared/bookmark-tags.ts'",
        "export { resetCuratorDataDbForTest } from './src/shared/repositories/curator-data-db.ts'"
      ].join('\n'),
      resolveDir: process.cwd(),
      loader: 'ts'
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm'
  })
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`)
}

const mods = await loadTestModules('primary')
const modsSecondPage = await loadTestModules('secondary')
const importMod = mods
const backupMod = mods
const autoBackupIndexMod = mods
const tagMod = mods
const dbMod = mods

let storageState = {}
let sessionStorageState = {}
let bookmarkTree = []
let nextBookmarkId = 500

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

function removeNode(nodes, id) {
  const idx = nodes.findIndex((item) => item.id === id)
  if (idx !== -1) {
    nodes.splice(idx, 1)
    return true
  }
  for (const node of nodes) {
    if (node.children?.length && removeNode(node.children, id)) return true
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

async function readAutoBackupIdbKeys() {
  const db = await new Promise((resolve, reject) => {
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
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('autoBackups', 'readonly')
      const req = tx.objectStore('autoBackups').getAllKeys()
      tx.oncomplete = () => resolve((req.result || []).map(String))
      tx.onerror = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

function installMockChromeEnv(
  initialBarChildren = [],
  initialOtherChildren = [],
  { barTitle = '书签栏', otherTitle = '其他书签', extraRoots = [] } = {}
) {
  storageState = {}
  sessionStorageState = {}
  nextBookmarkId = 500
  bookmarkTree = [{
    id: '0',
    title: '',
    syncing: false,
    children: [
      { id: '1', parentId: '0', title: barTitle, syncing: false, children: structuredClone(initialBarChildren) },
      { id: '2', parentId: '0', title: otherTitle, syncing: false, children: structuredClone(initialOtherChildren) },
      ...structuredClone(extraRoots)
    ]
  }]
  globalThis.indexedDB = new IDBFactory()
  for (const instance of [mods, modsSecondPage]) {
    instance.resetCuratorDataDbForTest()
    instance.__resetAutoBackupSettlementFallbackForTest()
    instance.__resetBookmarkTagRepositoryForTest()
  }
  const makeStorageArea = (backing) => ({
    get(keys, cb) {
      const out = {}
      const list = Array.isArray(keys) ? keys : keys === null ? Object.keys(backing) : [keys]
      for (const key of list) {
        if (Object.prototype.hasOwnProperty.call(backing, key)) {
          out[key] = structuredClone(backing[key])
        }
      }
      cb?.(out)
      return Promise.resolve(out)
    },
    set(items, cb) {
      Object.assign(backing, structuredClone(items))
      cb?.()
      return Promise.resolve()
    },
    remove(keys, cb) {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        delete backing[key]
      }
      cb?.()
      return Promise.resolve()
    }
  })
  const heldLocks = new Set()
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      locks: {
        async request(name, optionsOrCb, maybeCb) {
          const options = typeof optionsOrCb === 'function' ? {} : (optionsOrCb || {})
          const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb
          if (options.ifAvailable && heldLocks.has(name)) return await cb(null)
          heldLocks.add(name)
          try {
            return await cb({ name, mode: options.mode || 'exclusive' })
          } finally {
            heldLocks.delete(name)
          }
        }
      }
    },
    configurable: true,
    writable: true
  })
  globalThis.chrome = {
    runtime: {
      lastError: undefined,
      getManifest: () => ({ version: '1.6.3' })
    },
    storage: {
      local: makeStorageArea(storageState),
      session: makeStorageArea(sessionStorageState)
    },
    bookmarks: {
      getTree(cb) {
        cb(structuredClone(bookmarkTree))
      },
      create(details, cb) {
        const parent = findNode(bookmarkTree, details.parentId || '2')
        if (!parent || typeof parent.url === 'string') {
          globalThis.chrome.runtime.lastError = { message: `Invalid parentId ${details.parentId}` }
          cb(undefined)
          globalThis.chrome.runtime.lastError = undefined
          return
        }
        const created = {
          id: String(nextBookmarkId++),
          parentId: parent.id,
          title: details.title || '',
          syncing: false,
          ...(details.url ? { url: details.url } : { children: [] })
        }
        parent.children.push(created)
        cb(structuredClone(created))
      },
      remove(id, cb) {
        removeNode(bookmarkTree, id)
        cb()
      }
    }
  }
}

beforeEach(() => {
  installMockChromeEnv()
})

test('previewExternalBookmarkFileImport reports accurate total, new, and duplicate counts for mixed and pure-new Markdown files', async () => {
  installMockChromeEnv([
    { id: '10', parentId: '1', title: 'Existing One', syncing: false, url: 'https://dup.example/page' }
  ])

  const mixedMarkdown = [
    '# External Bookmarks',
    '- [Existing One](https://dup.example/page)',
    '- [Fresh Alpha](https://alpha.example/doc)',
    '- [Fresh Beta](https://beta.example/doc)'
  ].join('\n')

  const mixedPreview = await importMod.previewExternalBookmarkFileImport(mixedMarkdown, 'mixed.md')
  assert.equal(mixedPreview.totalCount, 3)
  assert.equal(mixedPreview.newCount, 2)
  assert.equal(mixedPreview.duplicateCount, 1)

  const pureNewMarkdown = [
    '# Fresh Only',
    '- [New One](https://fresh-1.example/a)',
    '- [New Two](https://fresh-2.example/b)'
  ].join('\n')

  const purePreview = await importMod.previewExternalBookmarkFileImport(pureNewMarkdown, 'fresh.md')
  assert.equal(purePreview.totalCount, 2)
  assert.equal(purePreview.newCount, 2)
  assert.equal(purePreview.duplicateCount, 0)
})

test('buildExternalImportTargetFolderOptions lists writable folders with full paths and defaults to 其他书签', () => {
  assert.equal(typeof importMod.buildExternalImportTargetFolderOptions, 'function')
  assert.equal(typeof importMod.formatExternalImportTargetDisplay, 'function')

  installMockChromeEnv([
    {
      id: '30',
      parentId: '1',
      title: '工作',
      syncing: false,
      children: [
        { id: '31', parentId: '30', title: '测试导入目标', syncing: false, children: [] },
        { id: '32', parentId: '30', title: '页面书签', syncing: false, url: 'https://leaf.example/' }
      ]
    },
    { id: '33', parentId: '1', title: '策略受管目录', syncing: false, unmodifiable: 'managed', children: [] }
  ])

  const { options, defaultFolderId } = importMod.buildExternalImportTargetFolderOptions(bookmarkTree)
  assert.equal(defaultFolderId, '2')
  assert.deepEqual(
    options.map((item) => ({ id: item.id, path: item.path })),
    [
      { id: '1', path: '书签栏' },
      { id: '30', path: '书签栏 / 工作' },
      { id: '31', path: '书签栏 / 工作 / 测试导入目标' },
      { id: '2', path: '其他书签' }
    ]
  )

  const fixedNow = new Date(2026, 3, 18, 10, 0, 0).getTime()
  assert.equal(
    importMod.formatExternalImportTargetDisplay('书签栏 / 工作 / 测试导入目标', fixedNow),
    '书签栏 / 工作 / 测试导入目标 / 外部导入 2026-04-18'
  )
})

test('executeExternalBookmarkFileImport writes new bookmarks into chosen targetParentId, skips duplicates, and commits an auto recovery point', async () => {
  installMockChromeEnv([
    { id: '10', parentId: '1', title: '已存在书签', syncing: false, url: 'https://dup.example/keep' },
    { id: '40', parentId: '1', title: '测试导入目标', syncing: false, children: [] }
  ])

  const markdown = [
    '# External',
    '- [已存在书签](https://dup.example/keep)',
    '- [新书签 A](https://new-a.example/1)',
    '- [新书签 B](https://new-b.example/2)'
  ].join('\n')

  const fixedNow = new Date(2026, 3, 18, 12, 0, 0).getTime()
  const result = await importMod.executeExternalBookmarkFileImport({
    rawText: markdown,
    fileName: 'custom-target.md',
    targetParentId: '40',
    deps: {
      now: () => fixedNow,
      withSuppressedAutoBookmarkMutations: async (fn) => fn()
    }
  })

  assert.equal(result.statusTone, 'success')
  assert.equal(result.importedCount, 2)
  assert.equal(result.duplicateSkippedCount, 1)
  assert.match(result.status, /书签栏 \/ 测试导入目标 \/ 外部导入 2026-04-18/)

  const targetFolder = findNode(bookmarkTree, '40')
  assert.equal(targetFolder.children.length, 1)
  const importRoot = targetFolder.children[0]
  assert.equal(importRoot.title, '外部导入 2026-04-18')
  assert.equal(importRoot.children.length, 1)
  const headingFolder = importRoot.children[0]
  assert.equal(headingFolder.title, 'External')
  assert.deepEqual(
    headingFolder.children.map((item) => item.url),
    ['https://new-a.example/1', 'https://new-b.example/2']
  )

  const otherFolder = findNode(bookmarkTree, '2')
  assert.equal(otherFolder.children.length, 0, 'must not write to default folder when targetParentId is specified')

  const points = await backupMod.listAutoBackupPoints()
  assert.equal(points.length, 1)
  assert.equal(points[0].operationReason, '外部书签导入 2 条')
})

test('executeExternalBookmarkFileImport aborts with 0 writes and 0 recovery points when targetParentId was deleted or points to a bookmark URL node', async () => {
  installMockChromeEnv([
    { id: '10', parentId: '1', title: 'Existing Link', syncing: false, url: 'https://existing.example/item' }
  ])

  const markdown = '- [Brand New](https://fresh.example/item)\n'
  const beforeBookmarkCount = countAllBookmarks(bookmarkTree)

  const deletedTargetResult = await importMod.executeExternalBookmarkFileImport({
    rawText: markdown,
    fileName: 'deleted-target.md',
    targetParentId: '99999',
    deps: {
      withSuppressedAutoBookmarkMutations: async (fn) => fn()
    }
  })

  assert.equal(deletedTargetResult.statusTone, 'error')
  assert.equal(deletedTargetResult.importedCount, 0)
  assert.match(deletedTargetResult.status, /目标文件夹/)
  assert.equal(countAllBookmarks(bookmarkTree), beforeBookmarkCount)
  assert.equal(findNode(bookmarkTree, '2').children.length, 0)
  assert.equal((await backupMod.listAutoBackupPoints()).length, 0)

  const urlTargetResult = await importMod.executeExternalBookmarkFileImport({
    rawText: markdown,
    fileName: 'url-target.md',
    targetParentId: '10',
    deps: {
      withSuppressedAutoBookmarkMutations: async (fn) => fn()
    }
  })

  assert.equal(urlTargetResult.statusTone, 'error')
  assert.equal(urlTargetResult.importedCount, 0)
  assert.match(urlTargetResult.status, /目标文件夹/)
  assert.equal(countAllBookmarks(bookmarkTree), beforeBookmarkCount)
  assert.equal(findNode(bookmarkTree, '2').children.length, 0)
  assert.equal((await backupMod.listAutoBackupPoints()).length, 0)

  const rootTargetResult = await importMod.executeExternalBookmarkFileImport({
    rawText: markdown,
    fileName: 'root-target.md',
    targetParentId: '0',
    deps: {
      withSuppressedAutoBookmarkMutations: async (fn) => fn()
    }
  })

  assert.equal(rootTargetResult.statusTone, 'error')
  assert.equal(rootTargetResult.importedCount, 0)
  assert.match(rootTargetResult.status, /目标文件夹/)
  assert.equal(countAllBookmarks(bookmarkTree), beforeBookmarkCount)
  assert.equal((await backupMod.listAutoBackupPoints()).length, 0)

  installMockChromeEnv([
    { id: '12', parentId: '1', title: '受管目录', syncing: false, unmodifiable: 'managed', children: [] }
  ])
  const managedTargetResult = await importMod.executeExternalBookmarkFileImport({
    rawText: markdown,
    fileName: 'managed-target.md',
    targetParentId: '12',
    deps: {
      withSuppressedAutoBookmarkMutations: async (fn) => fn()
    }
  })

  assert.equal(managedTargetResult.statusTone, 'error')
  assert.equal(managedTargetResult.importedCount, 0)
  assert.match(managedTargetResult.status, /目标文件夹/)
  assert.equal(findNode(bookmarkTree, '12').children.length, 0)
  assert.equal((await backupMod.listAutoBackupPoints()).length, 0)
})

test('T10b copy constants and summary/confirm formatters match verified copy verbatim', () => {
  assert.equal(importMod.T10B_IMPORT_PREVIEW_TITLE, '确认导入外部书签')
  assert.equal(
    importMod.T10B_IMPORT_PREVIEW_RECOVERY_NOTE,
    '正式写入前会自动创建本地恢复点；重复链接不会覆盖原书签，仅补全缺失的标签与笔记。'
  )
  assert.equal(importMod.T10B_IMPORT_PREVIEW_METRIC_COUNT, '识别条目')
  assert.equal(importMod.T10B_IMPORT_PREVIEW_METRIC_TARGET, '目标文件夹')
  assert.equal(importMod.T10B_IMPORT_PREVIEW_METRIC_DUPLICATE, '重复项（跳过）')
  assert.equal(importMod.T10B_IMPORT_PREVIEW_CONFIRM_BUSY, '正在导入…')
  assert.equal(importMod.T10B_IMPORT_PREVIEW_CANCEL, '取消')

  assert.equal(
    importMod.formatExternalImportPreviewSummary(3, 1, '书签栏 / 测试导入目标 / 外部导入 2026-04-18'),
    '共识别 3 条书签，将导入到「书签栏 / 测试导入目标 / 外部导入 2026-04-18」（其中 1 条与现有书签重复，默认跳过不覆盖，仅补全缺失的标签或笔记）。正式写入前会自动创建一个本地恢复点，随时可回退。'
  )
  assert.equal(
    importMod.formatExternalImportPreviewSummary(2, 0, '其他书签 / 外部导入 2026-04-18'),
    '共识别 2 条新书签，将导入到「其他书签 / 外部导入 2026-04-18」（未发现重复项）。正式写入前会自动创建一个本地恢复点，随时可回退。'
  )
  assert.equal(importMod.formatExternalImportConfirmLabel(3), '确认导入（3 条）')
})

test('executeExternalBookmarkFileImport preserves default target folder when targetParentId is omitted', async () => {
  const markdown = '- [Default Target Link](https://default.example/item)\n'
  const fixedNow = new Date(2026, 3, 18, 9, 0, 0).getTime()

  const result = await importMod.executeExternalBookmarkFileImport({
    rawText: markdown,
    fileName: 'default-target.md',
    deps: {
      now: () => fixedNow,
      withSuppressedAutoBookmarkMutations: async (fn) => fn()
    }
  })

  assert.equal(result.statusTone, 'success')
  assert.equal(result.importedCount, 1)
  const otherFolder = findNode(bookmarkTree, '2')
  assert.equal(otherFolder.children.length, 1)
  assert.equal(otherFolder.children[0].title, '外部导入 2026-04-18')
  assert.equal(otherFolder.children[0].children[0].url, 'https://default.example/item')
})

test('Blocker #1: managed roots (unmodifiable and folderType) and their descendant folders are excluded from options and rejected on submit', async () => {
  installMockChromeEnv(
    [
      {
        id: '70',
        parentId: '1',
        title: '策略目录',
        syncing: false,
        unmodifiable: 'managed',
        children: [{ id: '71', parentId: '70', title: '策略子目录', syncing: false, children: [] }]
      }
    ],
    [],
    {
      extraRoots: [
        {
          id: '80',
          parentId: '0',
          title: '受管书签',
          folderType: 'managed',
          syncing: false,
          children: [{ id: '81', parentId: '80', title: '企业内网', syncing: false, children: [] }]
        }
      ]
    }
  )

  const { options } = importMod.buildExternalImportTargetFolderOptions(bookmarkTree)
  const ids = options.map((item) => item.id)
  assert.equal(ids.includes('70'), false)
  assert.equal(ids.includes('71'), false)
  assert.equal(ids.includes('80'), false)
  assert.equal(ids.includes('81'), false)

  const markdown = '- [Should Not Write](https://managed-reject.example/item)\n'
  for (const managedId of ['70', '71', '80', '81']) {
    const res = await importMod.executeExternalBookmarkFileImport({
      rawText: markdown,
      fileName: 'managed.md',
      targetParentId: managedId,
      deps: { withSuppressedAutoBookmarkMutations: async (fn) => fn() }
    })
    assert.equal(res.statusTone, 'error')
    assert.equal(res.errorCode, 'target-invalid')
    assert.equal(res.status, importMod.T10B_IMPORT_PREVIEW_TARGET_INVALID)
    assert.equal(res.userFacingStatus, importMod.T10B_IMPORT_PREVIEW_TARGET_INVALID)
    assert.equal(res.importedCount, 0)
  }
  assert.equal(countAllBookmarks(bookmarkTree), 0)
  assert.deepEqual(storageState.curatorBookmarkAutoBackupIndex ?? [], [])
  assert.deepEqual(await readAutoBackupIdbKeys(), [])
})

test('Blocker #2: explicit empty/whitespace targetParentId aborts with 0 writes and refresh helper never auto-reselects after deletion', async () => {
  const markdown = '- [No Fallback](https://no-fallback.example/a)\n'
  for (const blankId of ['', '   ', '\t']) {
    const res = await importMod.executeExternalBookmarkFileImport({
      rawText: markdown,
      fileName: 'blank-target.md',
      targetParentId: blankId,
      deps: { withSuppressedAutoBookmarkMutations: async (fn) => fn() }
    })
    assert.equal(res.statusTone, 'error')
    assert.equal(res.errorCode, 'target-invalid')
    assert.equal(res.status, importMod.T10B_IMPORT_PREVIEW_TARGET_INVALID)
    assert.equal(res.importedCount, 0)
  }
  assert.equal(countAllBookmarks(bookmarkTree), 0)
  assert.equal(findNode(bookmarkTree, '2').children.length, 0)
  assert.deepEqual(storageState.curatorBookmarkAutoBackupIndex ?? [], [])

  const refreshedOptions = [
    { id: '1', title: '书签栏', path: '书签栏' },
    { id: '2', title: '其他书签', path: '其他书签' }
  ]
  assert.equal(importMod.resolveRefreshedTargetFolderId({ mode: 'initial', currentId: '', options: refreshedOptions, defaultFolderId: '2' }), '2')
  assert.equal(importMod.resolveRefreshedTargetFolderId({ mode: 'preserve', currentId: '999-deleted', options: refreshedOptions, defaultFolderId: '2' }), '')
  assert.equal(importMod.resolveRefreshedTargetFolderId({ mode: 'preserve', currentId: '', options: refreshedOptions, defaultFolderId: '2' }), '')
  assert.equal(importMod.resolveRefreshedTargetFolderId({ mode: 'preserve', currentId: '1', options: refreshedOptions, defaultFolderId: '2' }), '1')
})

test('Blocker #3: target deleted during stageAutoBackup aborts both new-bookmark and pure-backfill imports and discards staged backup', async () => {
  installMockChromeEnv([
    { id: '40', parentId: '1', title: '临时目录', syncing: false, children: [] }
  ])
  const newRes = await importMod.executeExternalBookmarkFileImport({
    rawText: '- [Never Created](https://mid-stage-new.example/1)\n',
    fileName: 'mid-stage-new.md',
    targetParentId: '40',
    deps: {
      withSuppressedAutoBookmarkMutations: async (fn) => fn(),
      stageAutoBackupBeforeDangerousOperation: async (opts) => {
        const handle = await backupMod.stageAutoBackupBeforeDangerousOperation(opts)
        removeNode(bookmarkTree, '40')
        return handle
      }
    }
  })
  assert.equal(newRes.statusTone, 'error')
  assert.equal(newRes.errorCode, 'target-invalid')
  assert.equal(newRes.userFacingStatus, importMod.T10B_IMPORT_PREVIEW_TARGET_INVALID)
  assert.equal(newRes.importedCount, 0)
  assert.equal(countAllBookmarks(bookmarkTree), 0)
  assert.deepEqual(storageState.curatorBookmarkAutoBackupIndex ?? [], [])
  assert.deepEqual(await readAutoBackupIdbKeys(), [])

  installMockChromeEnv([
    { id: '10', parentId: '1', title: 'Existing', syncing: false, url: 'https://mid-stage-dup.example/1' },
    { id: '41', parentId: '1', title: '纯补全目标', syncing: false, children: [] }
  ])
  const dupCsv = [
    'Title,URL,Folder,Tags,Note',
    'Existing,https://mid-stage-dup.example/1,,alpha,must-not-write'
  ].join('\n')
  const dupRes = await importMod.executeExternalBookmarkFileImport({
    rawText: dupCsv,
    fileName: 'mid-stage-dup.csv',
    targetParentId: '41',
    deps: {
      withSuppressedAutoBookmarkMutations: async (fn) => fn(),
      stageAutoBackupBeforeDangerousOperation: async (opts) => {
        const handle = await backupMod.stageAutoBackupBeforeDangerousOperation(opts)
        removeNode(bookmarkTree, '41')
        return handle
      }
    }
  })
  assert.equal(dupRes.statusTone, 'error')
  assert.equal(dupRes.errorCode, 'target-invalid')
  assert.equal(dupRes.userFacingStatus, importMod.T10B_IMPORT_PREVIEW_TARGET_INVALID)
  assert.equal(dupRes.backfilledMetadataCount, 0)
  assert.equal((await tagMod.loadBookmarkTagIndex()).records['10'], undefined)
  assert.deepEqual(storageState.curatorBookmarkAutoBackupIndex ?? [], [])
  assert.deepEqual(await readAutoBackupIdbKeys(), [])
})

test('Blocker #4: two independent page instances share cross-page mutex, reject concurrent duplicate import, and re-read latest tree after unlock', async () => {
  installMockChromeEnv([
    { id: '40', parentId: '1', title: '并发目录', syncing: false, children: [] }
  ])
  const markdown = '- [Concurrent Bookmark](https://concurrent-lock.example/item)\n'
  let releasePageA
  let markPageAStarted
  const pageAStarted = new Promise((resolve) => { markPageAStarted = resolve })
  const pageAGate = new Promise((resolve) => { releasePageA = resolve })

  const pageAPromise = mods.executeExternalBookmarkFileImport({
    rawText: markdown,
    fileName: 'same.md',
    targetParentId: '40',
    exclusiveLock: true,
    deps: {
      withSuppressedAutoBookmarkMutations: async (fn) => fn(),
      createBookmark: async (details) => {
        if (!details.url) {
          markPageAStarted()
          await pageAGate
        }
        return new Promise((resolve, reject) => {
          globalThis.chrome.bookmarks.create(details, (node) => {
            if (globalThis.chrome.runtime.lastError) reject(new Error(globalThis.chrome.runtime.lastError.message))
            else resolve(node)
          })
        })
      }
    }
  })

  await pageAStarted

  // Unrelated read/preview remains non-blocked while import lock is held.
  const previewWhileLocked = await modsSecondPage.previewExternalBookmarkFileImport(markdown, 'same.md')
  assert.equal(previewWhileLocked.totalCount, 1)

  // Second independent controller attempting concurrent import is immediately rejected.
  const pageBConcurrent = await modsSecondPage.executeExternalBookmarkFileImport({
    rawText: markdown,
    fileName: 'same.md',
    targetParentId: '40',
    exclusiveLock: true,
    deps: { withSuppressedAutoBookmarkMutations: async (fn) => fn() }
  })
  assert.equal(pageBConcurrent.statusTone, 'error')
  assert.equal(pageBConcurrent.errorCode, 'busy-conflict')
  assert.equal(pageBConcurrent.userFacingStatus, importMod.T10B_IMPORT_PREVIEW_BUSY_CONFLICT)
  assert.equal(pageBConcurrent.importedCount, 0)

  releasePageA()
  const pageAResult = await pageAPromise
  assert.equal(pageAResult.statusTone, 'success')
  assert.equal(pageAResult.importedCount, 1)
  assert.equal(findNode(bookmarkTree, '40').children.length, 1)
  assert.equal(countAllBookmarks(bookmarkTree), 1)
  assert.equal((await backupMod.listAutoBackupPoints()).length, 1)

  // After Page A unlocks, Page B re-reads the latest tree inside the lock and deduplicates cleanly.
  const pageBAfter = await modsSecondPage.executeExternalBookmarkFileImport({
    rawText: markdown,
    fileName: 'same.md',
    targetParentId: '40',
    exclusiveLock: true,
    deps: { withSuppressedAutoBookmarkMutations: async (fn) => fn() }
  })
  assert.equal(pageBAfter.statusTone, 'neutral')
  assert.equal(pageBAfter.importedCount, 0)
  assert.equal(findNode(bookmarkTree, '40').children.length, 1)
  assert.equal(countAllBookmarks(bookmarkTree), 1)
  assert.equal((await backupMod.listAutoBackupPoints()).length, 1)

  // Verify strict fail-closed when navigator.locks is unavailable (never falls back to unsafe storage lock).
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true, writable: true })
  try {
    let workRuns = 0
    const denied = await importMod.withExternalBookmarkImportExclusiveLock(async () => {
      workRuns += 1
      return 'should-not-run'
    })
    assert.equal(denied.acquired, false)
    assert.equal(workRuns, 0)
  } finally {
    if (prevDescriptor) Object.defineProperty(globalThis, 'navigator', prevDescriptor)
    else delete globalThis.navigator
  }
})

test('Blocker #5: 20 MB file size cap rejects before file.text() is called and allows exact 20 MB boundary', async () => {
  const limit = 20 * 1024 * 1024
  let exactTextCalls = 0
  const exactText = await importMod.readExternalImportFileText({
    size: limit,
    text: async () => {
      exactTextCalls += 1
      return '- [OK](https://boundary.example/ok)\n'
    }
  })
  assert.equal(exactTextCalls, 1)
  assert.match(exactText, /boundary\.example/)

  let oversizedTextCalls = 0
  await assert.rejects(
    () => importMod.readExternalImportFileText({
      size: limit + 1,
      text: async () => {
        oversizedTextCalls += 1
        return 'should-never-read'
      }
    }),
    (err) => {
      assert.equal(err instanceof importMod.ExternalImportFileTooLargeError, true)
      assert.equal(err.message, '文件体积超过 20 MB 上限，请拆分后再导入。')
      return true
    }
  )
  assert.equal(oversizedTextCalls, 0)
})

test('Blocker #6: userFacingStatus maps read/write/partial failures to approved Chinese with zero raw English leaks', async () => {
  const warnLogs = []
  const origWarn = console.warn
  console.warn = (...args) => { warnLogs.push(args) }
  try {
    assert.equal(
      importMod.mapExternalImportReadError(new Error('NotReadableError: disk IO failed')),
      importMod.T10B_IMPORT_PREVIEW_READ_FILE_FAILED
    )
    assert.equal(
      importMod.mapExternalImportReadError(new importMod.ExternalImportFileTooLargeError()),
      '文件体积超过 20 MB 上限，请拆分后再导入。'
    )

    const zeroWriteFail = await importMod.executeExternalBookmarkFileImport({
      rawText: '- [One](https://fail0.example/1)\n',
      fileName: 'fail0.md',
      deps: {
        withSuppressedAutoBookmarkMutations: async (fn) => fn(),
        createBookmark: async () => {
          throw new Error('Invalid parent bookmark id. secret-token-123')
        }
      }
    })
    assert.equal(zeroWriteFail.statusTone, 'error')
    assert.equal(zeroWriteFail.userFacingStatus, importMod.T10B_IMPORT_PREVIEW_WRITE_FAILED)
    assert.doesNotMatch(zeroWriteFail.userFacingStatus, /Invalid parent bookmark id|secret-token-123/i)
    assert.ok(warnLogs.length > 0, 'failure must still emit sanitized warning log')
    assert.doesNotMatch(JSON.stringify(warnLogs), /Invalid parent bookmark id|secret-token-123/i)

  const partialSaved = await importMod.executeExternalBookmarkFileImport({
    rawText: '- [First](https://partial-saved.example/1)\n- [Second](https://partial-saved.example/2)\n',
    fileName: 'partial-saved.md',
    deps: {
      withSuppressedAutoBookmarkMutations: async (fn) => fn(),
      createBookmark: async (details) => {
        if (details.url === 'https://partial-saved.example/2') {
          throw new Error('Invalid parent bookmark id.')
        }
        return new Promise((resolve) => globalThis.chrome.bookmarks.create(details, resolve))
      }
    }
  })
  assert.equal(partialSaved.statusTone, 'error')
  assert.equal(partialSaved.importedCount, 1)
  assert.equal(
    partialSaved.userFacingStatus,
    '已写入 1 条书签，但后续写入中断；自动恢复点已保存，可随时回退。'
  )
  assert.doesNotMatch(partialSaved.userFacingStatus, /Invalid parent bookmark id/i)

  const partialUnconfirmed = await importMod.executeExternalBookmarkFileImport({
    rawText: '- [First](https://partial-unconf.example/1)\n- [Second](https://partial-unconf.example/2)\n',
    fileName: 'partial-unconf.md',
    deps: {
      withSuppressedAutoBookmarkMutations: async (fn) => fn(),
      createBookmark: async (details) => {
        if (details.url === 'https://partial-unconf.example/2') {
          throw new Error('QuotaExceededError: storage full')
        }
        return new Promise((resolve) => globalThis.chrome.bookmarks.create(details, resolve))
      },
      stageAutoBackupBeforeDangerousOperation: async () => ({
        result: { backupId: 'stub-unconf', fileName: 'stub.json', createdAt: 1, skipped: false, sizeBytes: 10 },
        async markWriteStarted() {},
        async commit() { throw new Error('idb-prune-failed') },
        async discard() {}
      })
    }
  })
  assert.equal(partialUnconfirmed.statusTone, 'error')
  assert.equal(partialUnconfirmed.importedCount, 1)
  assert.equal(
    partialUnconfirmed.userFacingStatus,
    '已写入 1 条书签，但后续写入中断；自动恢复点尚未确认完成，请先核对书签后再决定是否重新导入。'
  )
    assert.doesNotMatch(partialUnconfirmed.userFacingStatus, /QuotaExceededError|idb-prune-failed/i)
  } finally {
    console.warn = origWarn
  }
})

test('Blocker #7 & Todo #1/#2/#3: non-Chinese roots, 28 approved copy keys, file-vs-existing duplicates, special chars, and cross-midnight consistency', async () => {
  installMockChromeEnv(
    [{ id: '90', parentId: '1', title: 'Work $& {duplicateCount}', syncing: false, children: [] }],
    [],
    { barTitle: 'Bookmarks bar', otherTitle: 'Other bookmarks' }
  )
  const { options, defaultFolderId } = importMod.buildExternalImportTargetFolderOptions(bookmarkTree)
  assert.equal(defaultFolderId, '2')
  assert.equal(options.find((o) => o.id === '2')?.path, 'Other bookmarks')
  assert.equal(options.find((o) => o.id === '90')?.path, 'Bookmarks bar / Work $& {duplicateCount}')

  // File-only duplicate on empty library
  const fileDupOnly = await importMod.previewExternalBookmarkFileImport(
    '- [A](https://same-in-file.example/1)\n- [A copy](https://same-in-file.example/1)\n',
    'file-dup.md'
  )
  assert.equal(fileDupOnly.totalCount, 2)
  assert.equal(fileDupOnly.newCount, 1)
  assert.equal(fileDupOnly.existingDuplicateCount, 0)
  assert.equal(fileDupOnly.fileDuplicateCount, 1)
  assert.equal(fileDupOnly.duplicateCount, 1)

  const trickyTarget = 'Bookmarks bar / Work $& {duplicateCount} / 外部导入 2026-04-18'
  assert.equal(
    importMod.formatExternalImportPreviewSummary(2, { existingDuplicateCount: 0, fileDuplicateCount: 1 }, trickyTarget),
    `共识别 2 条书签，将导入到「${trickyTarget}」，其中 1 条为文件内重复链接，导入时自动去重；正式写入前自动创建本地恢复点，随时可回退。`
  )
  assert.equal(
    importMod.formatExternalImportPreviewSummary(3, { existingDuplicateCount: 1, fileDuplicateCount: 1 }, trickyTarget),
    `共识别 3 条书签，将导入到「${trickyTarget}」，其中 1 条与现有书签重复（默认跳过不覆盖，仅补全缺失的标签/笔记），1 条为文件内重复链接（导入时自动去重）；正式写入前自动创建本地恢复点，随时可回退。`
  )
  assert.equal(
    importMod.formatExternalImportPreviewSummary(3, { existingDuplicateCount: 1, fileDuplicateCount: 0 }, trickyTarget),
    `共识别 3 条书签，将导入到「${trickyTarget}」（其中 1 条与现有书签重复，默认跳过不覆盖，仅补全缺失的标签或笔记）。正式写入前会自动创建一个本地恢复点，随时可回退。`
  )

  // Both existing + file duplicate
  installMockChromeEnv([
    { id: '10', parentId: '1', title: 'Existing', syncing: false, url: 'https://exists-lib.example/1' }
  ])
  const bothDup = await importMod.previewExternalBookmarkFileImport(
    [
      '- [Existing](https://exists-lib.example/1)',
      '- [New](https://brand-new.example/2)',
      '- [New Again](https://brand-new.example/2)'
    ].join('\n'),
    'both-dup.md'
  )
  assert.equal(bothDup.totalCount, 3)
  assert.equal(bothDup.newCount, 1)
  assert.equal(bothDup.existingDuplicateCount, 1)
  assert.equal(bothDup.fileDuplicateCount, 1)
  assert.equal(bothDup.duplicateCount, 2)

  // Cross-midnight consistency: preview at 23:59:59, confirm at 00:00:05 next day
  const previewAt = new Date(2026, 3, 18, 23, 59, 59).getTime()
  const confirmAt = new Date(2026, 3, 19, 0, 0, 5).getTime()
  const crossMidnight = await importMod.executeExternalBookmarkFileImport({
    rawText: '- [Midnight](https://midnight.example/1)\n',
    fileName: 'midnight.md',
    targetParentId: '2',
    previewTimestampMs: previewAt,
    deps: {
      now: () => confirmAt,
      withSuppressedAutoBookmarkMutations: async (fn) => fn()
    }
  })
  assert.equal(crossMidnight.statusTone, 'success')
  assert.equal(findNode(bookmarkTree, '2').children[0].title, '外部导入 2026-04-18')

  // Verify all 18 newly approved T10b copy constants verbatim
  assert.equal(importMod.T10B_IMPORT_PREVIEW_CLOSE_ARIA, '关闭外部书签导入预览')
  assert.equal(
    importMod.T10B_IMPORT_PREVIEW_INTRO,
    '支持 Pocket、Omnivore、Karakeep、Raindrop、浏览器 HTML、CSV 与 Markdown 导出文件；确认前可核对条目数、重复项与导入目录。'
  )
  assert.equal(importMod.T10B_IMPORT_PREVIEW_PICK_PROMPT, '选择要导入的外部书签文件')
  assert.equal(importMod.T10B_IMPORT_PREVIEW_TARGET_PLACEHOLDER, '选择目标文件夹')
  assert.equal(importMod.T10B_IMPORT_PREVIEW_TARGET_SEARCH_PLACEHOLDER, '搜索目标文件夹…')
  assert.equal(importMod.T10B_IMPORT_PREVIEW_STATS_ARIA, '外部书签导入统计')
  assert.equal(
    importMod.T10B_IMPORT_PREVIEW_NO_WRITABLE_FOLDER,
    '未找到任何可写入的目标书签文件夹，请先在浏览器中保留至少一个普通书签文件夹后重试。'
  )
  assert.equal(
    importMod.T10B_IMPORT_PREVIEW_LOAD_FOLDERS_FAILED,
    '无法读取浏览器目标文件夹，请稍后重试或重新打开设置页。'
  )
  assert.equal(
    importMod.T10B_IMPORT_PREVIEW_READ_FILE_FAILED,
    '读取或解析外部书签文件失败，请确认文件完整且为受支持的导出格式后重试。'
  )
  assert.equal(importMod.T10B_IMPORT_PREVIEW_FILE_TOO_LARGE, '文件体积超过 {maxMb} MB 上限，请拆分后再导入。')
  assert.equal(
    importMod.T10B_IMPORT_PREVIEW_TARGET_INVALID,
    '所选目标文件夹已不存在、已被删除或受浏览器管理不可写入，未写入任何书签；请重新选择目标文件夹。'
  )
  assert.equal(
    importMod.T10B_IMPORT_PREVIEW_BUSY_CONFLICT,
    '当前已有其他备份或外部书签导入任务正在进行，未开始本次导入；请等待其完成后再试。'
  )
  assert.equal(
    importMod.T10B_IMPORT_PREVIEW_WRITE_FAILED,
    '外部书签导入失败，未写入任何书签或标签/笔记；请检查目标文件夹状态后重试。'
  )
  assert.equal(
    importMod.T10B_IMPORT_PREVIEW_PARTIAL_WRITE_FAILED,
    '已写入 {importedCount} 条书签，但后续写入中断；{recoveryNote}。'
  )
  assert.equal(importMod.T10B_IMPORT_PREVIEW_RECOVERY_POINT_SAVED, '自动恢复点已保存，可随时回退')
  assert.equal(
    importMod.T10B_IMPORT_PREVIEW_RECOVERY_POINT_UNCONFIRMED,
    '自动恢复点尚未确认完成，请先核对书签后再决定是否重新导入'
  )
})
