import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'
import { importTestBundle } from '../testing/import-test-bundle.mjs'

async function loadModules() {
  const { outputFiles } = await build({
    stdin: {
      contents: `
        export * from './src/shared/open-tabs-archive-undo';
        export * from './src/shared/open-tabs-workspace';
        export * from './src/popup/popup-open-tabs-state';
      `,
      loader: 'ts',
      resolveDir: process.cwd()
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm'
  })
  return importTestBundle(outputFiles[0].text, import.meta.url)
}

function createMemoryBookmarkStore() {
  const nodes = new Map()
  const childrenMap = new Map()
  let seq = 100

  function addNode(node) {
    nodes.set(node.id, { ...node })
    if (!node.url) childrenMap.set(node.id, [])
    if (node.parentId) {
      const siblings = childrenMap.get(node.parentId)
      if (!siblings) throw new Error(`Missing parent ${node.parentId}`)
      siblings.push(node.id)
    }
    return node
  }

  addNode({ id: '0', title: '' })
  addNode({ id: '1', parentId: '0', title: '书签栏' })
  addNode({ id: '2', parentId: '0', title: '其他书签' })

  function buildTreeNode(id) {
    const node = nodes.get(id)
    if (!node) return null
    if (node.url) return { ...node }
    const childIds = childrenMap.get(id) ?? []
    return { ...node, children: childIds.map((childId) => buildTreeNode(childId)).filter(Boolean) }
  }

  return {
    nodes,
    childrenMap,
    addExistingFolder(parentId, title) {
      const id = String(++seq)
      return addNode({ id, parentId, title })
    },
    renameNode(id, title) {
      const node = nodes.get(id)
      if (!node) throw new Error(`Node ${id} not found`)
      node.title = title
    },
    deleteNode(id) {
      const node = nodes.get(id)
      if (!node) return
      const siblings = childrenMap.get(node.parentId)
      if (siblings) {
        const idx = siblings.indexOf(id)
        if (idx >= 0) siblings.splice(idx, 1)
      }
      nodes.delete(id)
      childrenMap.delete(id)
    },
    deps() {
      return {
        createBookmark: async (details) => {
          const id = String(++seq)
          const parentId = details.parentId || '2'
          return { ...addNode({ id, parentId, title: details.title, ...(details.url ? { url: details.url } : {}) }) }
        },
        getBookmarkTree: async () => [buildTreeNode('0')],
        getBookmarkById: async (id) => {
          const node = nodes.get(id)
          return node ? { ...node } : null
        },
        getChildren: async (folderId) => {
          const node = nodes.get(folderId)
          if (!node || node.url) return null
          return (childrenMap.get(folderId) ?? []).map((childId) => ({ ...nodes.get(childId) }))
        },
        removeBookmark: async (id) => {
          const node = nodes.get(id)
          if (!node) throw new Error(`Cannot remove missing node ${id}`)
          if (!node.url && (childrenMap.get(id)?.length ?? 0) > 0) {
            throw new Error(`Cannot remove non-empty folder ${id}`)
          }
          const siblings = childrenMap.get(node.parentId)
          if (siblings) {
            const idx = siblings.indexOf(id)
            if (idx >= 0) siblings.splice(idx, 1)
          }
          nodes.delete(id)
          childrenMap.delete(id)
        }
      }
    }
  }
}

function makeTab(id, title, url, opts = {}) {
  let domain = ''
  try {
    domain = new URL(url).hostname
  } catch {
    domain = ''
  }
  return {
    tabId: id,
    windowId: opts.windowId ?? 1,
    title,
    url,
    domain,
    favIconUrl: '',
    active: false,
    pinned: false,
    ...(typeof opts.groupId === 'number' ? { groupId: opts.groupId } : {}),
    bookmarked: false
  }
}

test('T18a R2 Blocker #1: default Chrome adapter rejects malformed nodes and compound missing-substring errors without reading next item or deleting', async () => {
  const mod = await loadModules()
  const prevChrome = globalThis.chrome
  const record = {
    folderId: 'f1',
    folderTitle: 'Snap',
    createdBookmarks: [
      { id: '18', parentId: 'f1', title: 'B1', url: 'https://b1.test/' },
      { id: '19', parentId: 'f1', title: 'B2', url: 'https://b2.test/' }
    ],
    createdFolderIds: ['f1']
  }

  try {
    const malformedCases = [
      [{ id: '18' }],
      [{ id: '18', parentId: 'f1', title: 123, url: 'https://b1.test/' }],
      [{ id: '18', parentId: 'f1', title: 'B1' }],
      [{ id: '18', title: 'B1', url: 'https://b1.test/' }]
    ]
    for (const payload of malformedCases) {
      const getCalls = []
      const removeCalls = []
      globalThis.chrome = {
        runtime: {},
        bookmarks: {
          get: (id, cb) => {
            getCalls.push(id)
            cb?.(id === '18' ? payload : [{ id: '19', parentId: 'f1', title: 'B2', url: 'https://b2.test/' }])
          },
          getChildren: (_id, cb) => cb?.([]),
          remove: (id, cb) => {
            removeCalls.push(id)
            cb?.()
          }
        }
      }
      const res = await mod.undoOpenTabsArchive(record)
      assert.equal(res.status, 'failed')
      assert.equal(res.message, mod.T18A_COPY.T18A_UNDO_FAIL)
      assert.deepEqual(getCalls, ['18'])
      assert.deepEqual(removeCalls, [])
    }

    // Compound error containing unanchored "no bookmark found" substring MUST abort, NOT treat as missing
    const compoundGetCalls = []
    const compoundRemoveCalls = []
    globalThis.chrome = {
      runtime: {},
      bookmarks: {
        get: (id, cb) => {
          compoundGetCalls.push(id)
          if (id === '18') throw new Error('READ_ERROR: no bookmark found in cache while disk inaccessible')
          cb?.([{ id: '19', parentId: 'f1', title: 'B2', url: 'https://b2.test/' }])
        },
        getTree: () => {
          throw new Error('must never fall back to getTree')
        },
        getChildren: (_id, cb) => cb?.([]),
        remove: (id, cb) => {
          compoundRemoveCalls.push(id)
          cb?.()
        }
      }
    }
    const resCompound = await mod.undoOpenTabsArchive(record)
    assert.equal(resCompound.status, 'failed')
    assert.equal(resCompound.message, mod.T18A_COPY.T18A_UNDO_FAIL)
    assert.deepEqual(compoundGetCalls, ['18'])
    assert.deepEqual(compoundRemoveCalls, [])

    // Non-array getChildren must abort with 0 deletes
    const folderRemoveCalls = []
    globalThis.chrome = {
      runtime: {},
      bookmarks: {
        get: (_id, cb) => cb?.([]),
        getChildren: (_id, cb) => cb?.(undefined),
        remove: (id, cb) => {
          folderRemoveCalls.push(id)
          cb?.()
        }
      }
    }
    const resUndefinedChildren = await mod.undoOpenTabsArchive({
      folderId: 'f1',
      folderTitle: 'Snap',
      createdBookmarks: [],
      createdFolderIds: ['f1']
    })
    assert.equal(resUndefinedChildren.status, 'failed')
    assert.deepEqual(folderRemoveCalls, [])

    // Exact anchored missing receipt ("Can't find bookmark for id.") skips '18' and removes '19' + 'f1'
    const removedConfirmed = []
    globalThis.chrome = {
      runtime: {},
      bookmarks: {
        get: (id, cb) => {
          if (id === '18') {
            globalThis.chrome.runtime.lastError = { message: "Can't find bookmark for id." }
            cb?.(undefined)
            globalThis.chrome.runtime.lastError = undefined
            return
          }
          cb?.([{ id: '19', parentId: 'f1', title: 'B2', url: 'https://b2.test/' }])
        },
        getChildren: (_id, cb) => cb?.([]),
        remove: (id, cb) => {
          removedConfirmed.push(id)
          cb?.()
        }
      }
    }
    const resMissing = await mod.undoOpenTabsArchive(record)
    assert.equal(resMissing.status, 'done-with-folders')
    assert.deepEqual(removedConfirmed, ['19', 'f1'])
  } finally {
    globalThis.chrome = prevChrome
  }
})

test('T18a R2 Blocker #2 & R1 #2/#3: shared mutex, per-tab close counts, and strict liveTab id/windowId/url/pendingUrl verification', async () => {
  const mod = await loadModules()

  // Shared mutex & stale operationId rejection
  const op1 = mod.tryAcquireOpenTabsArchiveOperation('archive')
  assert.ok(typeof op1 === 'number')
  assert.equal(mod.tryAcquireOpenTabsArchiveOperation('archive'), null)
  assert.equal(mod.tryAcquireOpenTabsArchiveOperation('undo'), null)
  mod.commitOpenTabsArchiveSuccess(op1, {
    result: { folderId: 'f1', folderTitle: 'Dir1', savedCount: 1, skippedCount: 0, closedCount: 0, failedCloseCount: 0, closeError: '', createdBookmarks: [], createdFolderIds: [] },
    summaryMessage: '已归档 1 个标签页到「Dir1」',
    tone: 'success'
  })
  const undoOp = mod.tryAcquireOpenTabsArchiveOperation('undo', op1)
  assert.ok(typeof undoOp === 'number')
  assert.equal(mod.tryAcquireOpenTabsArchiveOperation('undo', op1), null)
  mod.commitOpenTabsUndoResult(undoOp + 99, op1, {
    status: 'done-bookmarks-only',
    message: 'stale',
    removedBookmarkCount: 1,
    removedFolderCount: 0,
    keptBookmarkCount: 0,
    keptFolderCount: 0,
    retainedBookmarks: [],
    retainedFolderIds: []
  })
  assert.equal(mod.getPopupOpenTabsArchiveStoreState().busyOperation, 'undo')
  mod.commitOpenTabsUndoResult(undoOp, op1, {
    status: 'done-bookmarks-only',
    message: 'real undo',
    removedBookmarkCount: 1,
    removedFolderCount: 0,
    keptBookmarkCount: 0,
    keptFolderCount: 0,
    retainedBookmarks: [],
    retainedFolderIds: []
  })
  assert.equal(mod.getPopupOpenTabsArchiveStoreState().busyOperation, null)

  // Per-tab close + pendingUrl navigating + mismatched tab.id + unknown windowId (-1) MUST skip close
  const store = createMemoryBookmarkStore()
  const existing = store.addExistingFolder('1', '目录B')
  const liveTabs = new Map([
    [31, { id: 31, windowId: 1, url: 'https://p1.example.test/', pendingUrl: 'https://next-page.example.test/draft' }],
    [32, { id: 999, windowId: 1, url: 'https://p2.example.test/' }],
    [33, { id: 33, windowId: 1, url: 'https://p3.example.test/' }],
    [34, { id: 34, windowId: 1, url: 'https://p4.example.test/', pendingUrl: 'https://p4.example.test/' }],
    [35, { id: 35, windowId: 1, url: 'https://p5.example.test/' }]
  ])
  const closeCalls = []
  const res = await mod.archiveSelectedOpenTabs(
    {
      tabs: [
        makeTab(31, 'PendingNav', 'https://p1.example.test', { windowId: 1 }),
        makeTab(32, 'WrongId', 'https://p2.example.test', { windowId: 1 }),
        makeTab(33, 'UnknownWin', 'https://p3.example.test', { windowId: -1 }),
        makeTab(34, 'SamePending', 'https://p4.example.test', { windowId: 1 }),
        makeTab(35, 'RemoveThrows', 'https://p5.example.test', { windowId: 1 })
      ],
      parentId: existing.id,
      folderTitle: existing.title,
      createSubfolder: false,
      closeArchivedTabs: true
    },
    {
      ...store.deps(),
      getTab: async (tabId) => liveTabs.get(tabId) ?? null,
      removeTabs: async (ids) => {
        closeCalls.push([...ids])
        if (ids.includes(35)) throw new Error('tab 35 locked')
      }
    }
  )
  assert.deepEqual(closeCalls, [[34], [35]])
  assert.equal(res.closedCount, 1)
  assert.equal(res.failedCloseCount, 4)
})

test('T18a R2 Blocker #3: folder-only rollback failure retains folder undo receipt and subsequent undo reports T18A_UNDO_DONE_FOLDERS_ONLY', async () => {
  const mod = await loadModules()

  // Case 3A: 2nd bookmark fails, 1st bookmark rolls back cleanly, snapshot folder remove throws FOLDER_REMOVE_ERROR
  const storeA = createMemoryBookmarkStore()
  const baseDepsA = storeA.deps()
  let bmCreatesA = 0
  let blockFolderRemoveA = true
  let caughtA = null
  try {
    await mod.archiveSelectedOpenTabs(
      {
        tabs: [makeTab(1, 'First', 'https://first.example.test'), makeTab(2, 'Second', 'https://second.example.test')],
        folderTitle: '目录残留测试A',
        createSubfolder: true,
        closeArchivedTabs: true
      },
      {
        ...baseDepsA,
        createBookmark: async (details) => {
          if (details.url) {
            bmCreatesA += 1
            if (bmCreatesA === 2) throw new Error('TEST_INTERNAL_WRITE_FAILED')
          }
          return baseDepsA.createBookmark(details)
        },
        removeBookmark: async (id) => {
          const node = storeA.nodes.get(id)
          if (blockFolderRemoveA && node && !node.url) throw new Error('FOLDER_REMOVE_ERROR')
          return baseDepsA.removeBookmark(id)
        }
      }
    )
  } catch (err) {
    caughtA = err
  }
  assert.ok(caughtA && caughtA.archiveFailure)
  assert.equal(caughtA.archiveFailure.kind, 'retained-folders')
  assert.equal(caughtA.archiveFailure.createdCount, 0)
  assert.equal(caughtA.archiveFailure.retainedFolderCount, 1)
  assert.deepEqual(caughtA.archiveFailure.retainedResult.createdBookmarks, [])
  assert.equal(caughtA.archiveFailure.retainedResult.createdFolderIds.length, 1)

  // Later undo removes that residual empty folder cleanly with T18A_UNDO_DONE_FOLDERS_ONLY
  blockFolderRemoveA = false
  const undoFolderOnly = await mod.undoOpenTabsArchive(caughtA.archiveFailure.retainedResult, baseDepsA)
  assert.equal(undoFolderOnly.status, 'done-folders-only')
  assert.equal(undoFolderOnly.removedBookmarkCount, 0)
  assert.equal(undoFolderOnly.removedFolderCount, 1)
  assert.equal(undoFolderOnly.message, '已撤销本次归档，移除了 1 个新建空文件夹。')
  assert.equal(storeA.nodes.has(caughtA.archiveFailure.retainedResult.folderId), false)

  // Case 3B: 1st bookmark fails (0 bookmarks created) AND snapshot folder remove throws -> MUST retain folder (excluding shared root)
  const storeB = createMemoryBookmarkStore()
  const baseDepsB = storeB.deps()
  let caughtB = null
  try {
    await mod.archiveSelectedOpenTabs(
      {
        tabs: [makeTab(1, 'First', 'https://first.example.test')],
        folderTitle: '首条失败目录残留B',
        createSubfolder: true,
        closeArchivedTabs: true
      },
      {
        ...baseDepsB,
        createBookmark: async (details) => {
          if (details.url) throw new Error('TEST_INTERNAL_WRITE_FAILED')
          return baseDepsB.createBookmark(details)
        },
        removeBookmark: async () => {
          throw new Error('FOLDER_REMOVE_ERROR')
        }
      }
    )
  } catch (err) {
    caughtB = err
  }
  assert.ok(caughtB && caughtB.archiveFailure)
  assert.equal(caughtB.archiveFailure.kind, 'retained-folders')
  assert.equal(caughtB.archiveFailure.retainedFolderCount, 1)
  assert.equal(caughtB.archiveFailure.retainedResult.createdFolderIds.length, 1)
  const retainedFolderNodeB = storeB.nodes.get(caughtB.archiveFailure.retainedResult.createdFolderIds[0])
  assert.equal(retainedFolderNodeB?.title, '首条失败目录残留B')
})

test('T18a R2 Blocker #4: rollback distinguishes already-deleted/inner-cleaned items vs retained items vs verification failures', async () => {
  const mod = await loadModules()

  // Case 4A: 1st tab ungrouped + 2nd tab grouped fails -> inner cleans empty group folder, outer cleans rest -> strictly rolled-back
  const storeA = createMemoryBookmarkStore()
  const baseDepsA = storeA.deps()
  let bmCreatesA = 0
  let caughtA = null
  try {
    await mod.archiveSelectedOpenTabs(
      {
        tabs: [
          makeTab(1, 'Ungrouped', 'https://u.example.test'),
          makeTab(2, 'Grouped', 'https://g.example.test', { groupId: 77 })
        ],
        folderTitle: '分组半途回滚',
        createSubfolder: true,
        closeArchivedTabs: true,
        tabGroups: [{ id: 77, title: '回滚分组' }]
      },
      {
        ...baseDepsA,
        createBookmark: async (details) => {
          if (details.url) {
            bmCreatesA += 1
            if (bmCreatesA === 2) throw new Error('TEST_INTERNAL_WRITE_FAILED')
          }
          return baseDepsA.createBookmark(details)
        }
      }
    )
  } catch (err) {
    caughtA = err
  }
  assert.ok(caughtA && caughtA.archiveFailure)
  assert.equal(caughtA.archiveFailure.kind, 'rolled-back')
  assert.equal([...storeA.nodes.values()].filter((n) => n.url).length, 0)
  assert.equal([...storeA.nodes.values()].filter((n) => n.title === '分组半途回滚' || n.title === '回滚分组').length, 0)

  // Case 4B: 1st bookmark already manually deleted before rollback runs -> MUST NOT be falsely counted as retained
  const storeB = createMemoryBookmarkStore()
  const existingB = storeB.addExistingFolder('1', '现有目录')
  const baseDepsB = storeB.deps()
  let firstBmId = ''
  let bmCreatesB = 0
  let caughtB = null
  try {
    await mod.archiveSelectedOpenTabs(
      {
        tabs: [makeTab(1, 'First', 'https://first.example.test'), makeTab(2, 'Second', 'https://second.example.test')],
        parentId: existingB.id,
        folderTitle: '书签栏 > 现有目录',
        createSubfolder: false,
        closeArchivedTabs: true
      },
      {
        ...baseDepsB,
        createBookmark: async (details) => {
          if (details.url) {
            bmCreatesB += 1
            if (bmCreatesB === 1) {
              const created = await baseDepsB.createBookmark(details)
              firstBmId = created.id
              return created
            }
            // Simulate user manually deleting 1st bookmark right before 2nd write fails
            storeB.deleteNode(firstBmId)
            throw new Error('TEST_INTERNAL_WRITE_FAILED')
          }
          return baseDepsB.createBookmark(details)
        }
      }
    )
  } catch (err) {
    caughtB = err
  }
  assert.ok(caughtB && caughtB.archiveFailure)
  assert.equal(caughtB.archiveFailure.kind, 'rolled-back')

  // Case 4C: Verification read fails during rollback -> MUST remain retained (never falsely rolled-back)
  const storeC = createMemoryBookmarkStore()
  const existingC = storeC.addExistingFolder('1', '核验失败目录')
  const baseDepsC = storeC.deps()
  let bmCreatesC = 0
  let caughtC = null
  try {
    await mod.archiveSelectedOpenTabs(
      {
        tabs: [makeTab(1, 'First', 'https://first.example.test'), makeTab(2, 'Second', 'https://second.example.test')],
        parentId: existingC.id,
        folderTitle: '书签栏 > 核验失败目录',
        createSubfolder: false,
        closeArchivedTabs: true
      },
      {
        ...baseDepsC,
        createBookmark: async (details) => {
          if (details.url) {
            bmCreatesC += 1
            if (bmCreatesC === 2) throw new Error('TEST_INTERNAL_WRITE_FAILED')
          }
          return baseDepsC.createBookmark(details)
        },
        getBookmarkById: async () => {
          throw new Error('READ_ERROR')
        }
      }
    )
  } catch (err) {
    caughtC = err
  }
  assert.ok(caughtC && caughtC.archiveFailure)
  assert.equal(caughtC.archiveFailure.kind, 'retained')
  assert.equal(caughtC.archiveFailure.createdCount, 1)
})

test('T18a R2 To-Fix #1 & R1 To-Fix #1: lossless raw segment target identity detects slash-to-angle rename and tabGroups degrades cleanly', async () => {
  const mod = await loadModules()

  // Folder named 「研究/资料」 renamed to 「研究 > 资料」 MUST be caught as changed and preserve title boundaries in display
  const store = createMemoryBookmarkStore()
  const slashFolder = store.addExistingFolder('1', '研究/资料')
  const deps = store.deps()

  const initialIdentity = await mod.resolveLiveArchiveTargetIdentity(slashFolder.id, deps.getBookmarkTree)
  assert.deepEqual(initialIdentity, {
    title: '研究/资料',
    ancestorTitles: ['书签栏'],
    displayPath: '书签栏 > 研究/资料'
  })

  const checkOk = await mod.verifyLiveArchiveTargetFolder(slashFolder.id, initialIdentity, deps.getBookmarkTree)
  assert.equal(checkOk.status, 'ok')
  assert.equal(checkOk.path, '书签栏 > 研究/资料')

  store.renameNode(slashFolder.id, '研究 > 资料')
  const checkChanged = await mod.verifyLiveArchiveTargetFolder(slashFolder.id, initialIdentity, deps.getBookmarkTree)
  assert.equal(checkChanged.status, 'changed')
  assert.equal(checkChanged.identity.title, '研究 > 资料')
  assert.deepEqual(checkChanged.identity.ancestorTitles, ['书签栏'])
  assert.equal(checkChanged.path, '书签栏 > 『研究 > 资料』')
  assert.equal(
    checkChanged.hint,
    '目标文件夹名称或路径已更新为「书签栏 > 『研究 > 资料』」，已刷新预览，请确认无误后再次点击「确认归档」。'
  )

  store.deleteNode(slashFolder.id)
  const checkMissing = await mod.verifyLiveArchiveTargetFolder(slashFolder.id, checkChanged.identity, deps.getBookmarkTree)
  assert.deepEqual(checkMissing, {
    status: 'missing',
    error: mod.T18A_COPY.T18A_PREVIEW_TARGET_MISSING_ERROR
  })

  // tabGroups ungranted vs query failure degradation
  const prevChrome = globalThis.chrome
  try {
    globalThis.chrome = {
      runtime: {},
      permissions: { contains: (_p, cb) => cb?.(false) },
      tabGroups: { query: (_q, cb) => cb?.([]) }
    }
    const ungranted = await mod.queryCurrentWindowTabGroupsSafely()
    assert.equal(ungranted.status, 'ungranted')
    assert.equal(ungranted.warningMessage, undefined)

    globalThis.chrome = {
      runtime: {},
      permissions: { contains: (_p, cb) => cb?.(true) },
      tabGroups: { query: () => Promise.reject(new Error('TAB_GROUPS_IPC_FAIL')) }
    }
    const failedGroups = await mod.queryCurrentWindowTabGroupsSafely()
    assert.equal(failedGroups.status, 'failed')
    assert.equal(failedGroups.warningMessage, mod.T18A_COPY.T18A_TAB_GROUP_QUERY_WARN)

    const degradedPreview = mod.buildOpenTabsArchivePreview({
      tabs: [makeTab(1, 'Grouped Tab', 'https://g.example.test', { groupId: 77 })],
      targetFolderTitle: '标签页快照',
      folderTitle: '快照 X',
      createSubfolder: true,
      tabGroupWarning: failedGroups.warningMessage
    })
    assert.equal(degradedPreview.structureMode, 'new-folder')
    assert.equal(degradedPreview.groups.length, 0)
    assert.equal(degradedPreview.tabGroupWarning, mod.T18A_COPY.T18A_TAB_GROUP_QUERY_WARN)
  } finally {
    globalThis.chrome = prevChrome
  }
})

test('T18a Blocker #5 & #6 & To-Fix #1: live target check, partial write rollback/retained receipt, and tabGroups fault degradation', async () => {
  const mod = await loadModules()

  // Blocker #5: verifyLiveArchiveTargetFolder distinguishes unchanged, renamed/moved, and deleted target paths
  const store5 = createMemoryBookmarkStore()
  const deptA = store5.addExistingFolder('1', '研究部')
  const deptB = store5.addExistingFolder('1', '产品部')
  const techA = store5.addExistingFolder(deptA.id, '技术研究')
  store5.addExistingFolder(deptB.id, '技术研究')
  const initialIdentity5 = await mod.resolveLiveArchiveTargetIdentity(techA.id, store5.deps().getBookmarkTree)
  const checkOk = await mod.verifyLiveArchiveTargetFolder(techA.id, initialIdentity5, store5.deps().getBookmarkTree)
  assert.deepEqual(checkOk, { status: 'ok', path: '书签栏 > 研究部 > 技术研究', identity: initialIdentity5 })

  store5.renameNode(techA.id, '架构研究')
  const checkChanged = await mod.verifyLiveArchiveTargetFolder(techA.id, initialIdentity5, store5.deps().getBookmarkTree)
  assert.equal(checkChanged.status, 'changed')
  assert.equal(checkChanged.path, '书签栏 > 研究部 > 架构研究')
  assert.equal(
    checkChanged.hint,
    '目标文件夹名称或路径已更新为「书签栏 > 研究部 > 架构研究」，已刷新预览，请确认无误后再次点击「确认归档」。'
  )

  store5.deleteNode(techA.id)
  const checkMissing = await mod.verifyLiveArchiveTargetFolder(techA.id, checkChanged.identity, store5.deps().getBookmarkTree)
  assert.deepEqual(checkMissing, {
    status: 'missing',
    error: mod.T18A_COPY.T18A_PREVIEW_TARGET_MISSING_ERROR
  })

  // Blocker #6a: 2nd bookmark fails -> auto-rolls back 1st bookmark & empty snapshot folder, 0 tabs closed
  const store6a = createMemoryBookmarkStore()
  const baseDeps6a = store6a.deps()
  let bmCount6a = 0
  let closed6a = 0
  let caught6a = null
  try {
    await mod.archiveSelectedOpenTabs(
      {
        tabs: [makeTab(1, 'First', 'https://first.example.test'), makeTab(2, 'Second', 'https://second.example.test')],
        folderTitle: '回滚快照',
        createSubfolder: true,
        closeArchivedTabs: true
      },
      {
        ...baseDeps6a,
        createBookmark: async (details) => {
          if (details.url) {
            bmCount6a += 1
            if (bmCount6a === 2) throw new Error('TEST_INTERNAL_WRITE_FAILED')
          }
          return baseDeps6a.createBookmark(details)
        },
        removeTabs: async () => {
          closed6a += 1
        }
      }
    )
  } catch (err) {
    caught6a = err
  }
  assert.ok(caught6a && caught6a.archiveFailure)
  assert.equal(caught6a.archiveFailure.kind, 'rolled-back')
  assert.equal(closed6a, 0)
  assert.equal([...store6a.nodes.values()].filter((n) => n.url).length, 0)

  // Blocker #6b: 2nd bookmark fails & rollback removeBookmark fails -> retained partial receipt, 0 tabs closed
  const store6b = createMemoryBookmarkStore()
  const existing6b = store6b.addExistingFolder('1', '现有目录')
  const baseDeps6b = store6b.deps()
  let bmCount6b = 0
  let caught6b = null
  try {
    await mod.archiveSelectedOpenTabs(
      {
        tabs: [makeTab(1, 'First', 'https://first.example.test'), makeTab(2, 'Second', 'https://second.example.test')],
        parentId: existing6b.id,
        folderTitle: '书签栏 > 现有目录',
        createSubfolder: false,
        closeArchivedTabs: true
      },
      {
        ...baseDeps6b,
        createBookmark: async (details) => {
          if (details.url) {
            bmCount6b += 1
            if (bmCount6b === 2) throw new Error('TEST_INTERNAL_WRITE_FAILED')
          }
          return baseDeps6b.createBookmark(details)
        },
        removeBookmark: async () => {
          throw new Error('ROLLBACK_BLOCKED')
        }
      }
    )
  } catch (err) {
    caught6b = err
  }
  assert.ok(caught6b && caught6b.archiveFailure)
  assert.equal(caught6b.archiveFailure.kind, 'retained')
  assert.equal(caught6b.archiveFailure.createdCount, 1)
  assert.equal(caught6b.archiveFailure.retainedResult.createdBookmarks.length, 1)
  const [retainedNode6b] = [...store6b.nodes.values()].filter((node) => node.url)
  assert.deepEqual(caught6b.archiveFailure.retainedResult.createdBookmarks, [
    { id: retainedNode6b.id, parentId: existing6b.id, title: 'First', url: 'https://first.example.test/' }
  ])
  assert.deepEqual(caught6b.archiveFailure.retainedResult.createdFolderIds, [])

  // To-Fix #1: queryCurrentWindowTabGroupsSafely distinguishes ungranted vs query failure, and preview flattens on warning
  const prevChrome = globalThis.chrome
  try {
    globalThis.chrome = {
      runtime: {},
      permissions: { contains: (_p, cb) => cb?.(false) },
      tabGroups: { query: (_q, cb) => cb?.([]) }
    }
    const ungranted = await mod.queryCurrentWindowTabGroupsSafely()
    assert.equal(ungranted.status, 'ungranted')
    assert.equal(ungranted.warningMessage, undefined)

    globalThis.chrome = {
      runtime: {},
      permissions: { contains: (_p, cb) => cb?.(true) },
      tabGroups: {
        query: () => Promise.reject(new Error('TAB_GROUPS_IPC_FAIL'))
      }
    }
    const failedGroups = await mod.queryCurrentWindowTabGroupsSafely()
    assert.equal(failedGroups.status, 'failed')
    assert.equal(failedGroups.warningMessage, mod.T18A_COPY.T18A_TAB_GROUP_QUERY_WARN)

    const degradedPreview = mod.buildOpenTabsArchivePreview({
      tabs: [makeTab(1, 'Grouped Tab', 'https://g.example.test', { groupId: 77 })],
      targetFolderTitle: '标签页快照',
      folderTitle: '快照 X',
      createSubfolder: true,
      tabGroupWarning: failedGroups.warningMessage
    })
    assert.equal(degradedPreview.structureMode, 'new-folder')
    assert.equal(degradedPreview.groups.length, 0)
    assert.equal(degradedPreview.tabGroupWarning, mod.T18A_COPY.T18A_TAB_GROUP_QUERY_WARN)
  } finally {
    globalThis.chrome = prevChrome
  }
})

test('T18a R4: a snapshot named like the shared root never puts that root into the undo receipt', async () => {
  const mod = await loadModules()
  for (const folderTitle of ['标签页快照', '　标签页快照', '普通快照']) {
    for (const rootExists of [false, true]) {
      for (const failAt of [1, 2]) {
        for (const groupId of [undefined, 77]) {
          const label = JSON.stringify({ folderTitle, rootExists, failAt, groupId })
          const store = createMemoryBookmarkStore()
          const existingRoot = rootExists ? store.addExistingFolder('2', '标签页快照') : null
          const deps = store.deps()
          let creates = 0
          let failure = null
          try {
            await mod.archiveSelectedOpenTabs(
              {
                tabs: [
                  makeTab(1, 'First', 'https://first.example.test', { groupId }),
                  makeTab(2, 'Second', 'https://second.example.test', { groupId })
                ],
                folderTitle,
                createSubfolder: true,
                tabGroups: [{ id: 77, title: '标签页快照' }]
              },
              {
                ...deps,
                createBookmark: async (details) => {
                  if (details.url && ++creates === failAt) throw new Error('TEST_INTERNAL_WRITE_FAILED')
                  return deps.createBookmark(details)
                },
                removeBookmark: async (id) => {
                  if (!store.nodes.get(id)?.url) throw new Error('FOLDER_REMOVE_ERROR')
                  return deps.removeBookmark(id)
                }
              }
            )
          } catch (error) {
            failure = error.archiveFailure
          }
          assert.equal(failure?.kind, 'retained-folders', label)
          const root = existingRoot ?? [...store.nodes.values()].find((node) => !node.url && node.parentId === '2')
          const session = [...store.nodes.values()].find((node) => !node.url && node.parentId === root.id)
          assert.equal(failure.retainedResult.createdFolderIds.includes(root.id), false, label)
          assert.equal(failure.retainedResult.createdFolderIds[0], session.id, label)
          assert.equal(failure.retainedResult.folderId, session.id, label)
          const undo = await mod.undoOpenTabsArchive(failure.retainedResult, deps)
          assert.equal(undo.status, 'done-folders-only', label)
          assert.equal(store.nodes.has(root.id), true, label)
          assert.equal(store.nodes.has(session.id), false, label)
        }
      }
    }
  }
})

test('T18a R4: any malformed folder child stops the undo before another folder is read or removed', async () => {
  const mod = await loadModules()
  const malformed = [
    { id: 'x', parentId: 'g2', title: 123 },
    { id: 'x', parentId: 'g2' },
    { id: '', parentId: 'g2', title: 'X' },
    { id: 7, parentId: 'g2', title: 'X' },
    { id: 'x', parentId: 'other', title: 'X' },
    { id: 'x', parentId: 5, title: 'X' },
    { id: 'x', parentId: 'g2', title: 'X', url: '' },
    { id: 'x', parentId: 'g2', title: 'X', url: 9 },
    { id: 'x', parentId: 'g2', title: 'X', url: 'not a url' },
    { id: 'x', parentId: 'g2', title: 'X', children: {} },
    null,
    'x'
  ]
  const fine = { id: 'ok', parentId: 'g2', title: 'Fine' }
  const receipts = [
    ...malformed.flatMap((child) => [[child], [fine, child]]),
    new Array(1),
    Object.assign(new Array(3), { 0: fine, 2: fine })
  ]
  const record = { folderId: 's', folderTitle: 'Snap', createdBookmarks: [], createdFolderIds: ['s', 'g1', 'g2'] }
  const prevChrome = globalThis.chrome
  try {
    for (const receipt of receipts) {
      for (const mode of ['chrome', 'injected']) {
        const reads = []
        const removed = []
        const childrenOf = (id) => {
          reads.push(id)
          return id === 'g2' ? receipt : id === 's' ? [{ id: 'g2', parentId: 's', title: 'G2' }] : []
        }
        globalThis.chrome = {
          runtime: {},
          bookmarks: {
            getChildren: (id, cb) => cb(childrenOf(id)),
            remove: (id, cb) => { removed.push(id); cb() }
          }
        }
        const deps = mode === 'injected'
          ? { getChildren: async (id) => childrenOf(id), removeBookmark: async (id) => { removed.push(id) } }
          : undefined
        const result = await mod.undoOpenTabsArchive(record, deps)
        const label = `${mode} ${JSON.stringify(receipt)}`
        assert.equal(result.status, 'failed', label)
        assert.equal(result.message, mod.T18A_COPY.T18A_UNDO_FAIL, label)
        assert.deepEqual(reads, ['g2'], label)
        assert.deepEqual(removed, [], label)
        assert.deepEqual(result.retainedFolderIds, ['s', 'g1', 'g2'], label)
      }
    }
  } finally {
    globalThis.chrome = prevChrome
  }
  const valid = await mod.undoOpenTabsArchive(record, {
    getChildren: async (id) => id === 'g2' ? [{ id: 'b', title: 'B', url: 'https://b.test/' }, { id: 'f', parentId: 'g2', title: '', children: [] }] : [],
    removeBookmark: async () => {}
  })
  assert.equal(valid.status, 'conflict-protected')
  assert.deepEqual(valid.retainedFolderIds, ['g2'])
  for (const url of ['chrome://extensions/', 'file:///C:/a.html', 'about:blank', 'javascript:void(0)', 'data:text/plain,a', 'ftp://a.test/']) {
    const kept = await mod.undoOpenTabsArchive(record, {
      getChildren: async (id) => id === 'g2' ? [{ id: 'b', parentId: 'g2', title: 'B', url }] : [],
      removeBookmark: async () => {}
    })
    assert.equal(kept.status, 'conflict-protected', url)
    assert.deepEqual(kept.retainedFolderIds, ['g2'], url)
  }
})

test('T18a R3: undo validates bookmark urls on Chrome 116, which has no URL.canParse', async () => {
  const mod = await loadModules()
  const record = { folderId: 's', folderTitle: 'Snap', createdBookmarks: [], createdFolderIds: ['s', 'g1', 'g2'] }
  const cases = [
    ...['https://example.org/', 'chrome://extensions/', 'file:///C:/a.html', 'about:blank', 'javascript:void(0)', 'data:text/plain,a', 'ftp://a.test/']
      .map((url) => ({ url, status: 'conflict-protected', reads: ['g2', 'g1', 's'], removed: ['g1'], retained: ['s', 'g2'] })),
    { url: 'not a url', status: 'failed', reads: ['g2'], removed: [], retained: ['s', 'g1', 'g2'] }
  ]
  const prevChrome = globalThis.chrome
  const canParse = Object.getOwnPropertyDescriptor(URL, 'canParse')
  try {
    Object.defineProperty(URL, 'canParse', { ...canParse, value: undefined })
    for (const expected of cases) {
      for (const mode of ['chrome', 'injected']) {
        const reads = []
        const removed = []
        const childrenOf = (id) => {
          reads.push(id)
          if (id === 'g2') return [{ id: 'b', parentId: 'g2', title: 'B', url: expected.url }]
          return id === 's' ? [{ id: 'g2', parentId: 's', title: 'G2' }] : []
        }
        globalThis.chrome = {
          runtime: {},
          bookmarks: {
            getChildren: (id, cb) => cb(childrenOf(id)),
            remove: (id, cb) => { removed.push(id); cb() }
          }
        }
        const deps = mode === 'injected'
          ? { getChildren: async (id) => childrenOf(id), removeBookmark: async (id) => { removed.push(id) } }
          : undefined
        const result = await mod.undoOpenTabsArchive(record, deps)
        const label = `${mode} ${expected.url}`
        assert.equal(result.status, expected.status, label)
        if (expected.status === 'failed') assert.equal(result.message, mod.T18A_COPY.T18A_UNDO_FAIL, label)
        assert.deepEqual(reads, expected.reads, label)
        assert.deepEqual(removed, expected.removed, label)
        assert.deepEqual(result.retainedFolderIds, expected.retained, label)
      }
    }
  } finally {
    Object.defineProperty(URL, 'canParse', canParse)
    globalThis.chrome = prevChrome
  }
  assert.deepEqual(Object.getOwnPropertyDescriptor(URL, 'canParse'), canParse)
})

test('T18a R4: a folder-only receipt reports later user content as protected, not as edited archive bookmarks', async () => {
  const mod = await loadModules()
  const kept = [{ id: 'mine', parentId: 'f1', title: '用户新增', url: 'https://mine.test/' }]
  const undo = (createdBookmarks) => mod.undoOpenTabsArchive(
    { folderId: 'f1', folderTitle: 'Snap', createdBookmarks, createdFolderIds: ['f1'] },
    {
      getBookmarkById: async () => null,
      getChildren: async () => kept,
      removeBookmark: async () => { throw new Error('nothing may be removed') }
    }
  )
  const folderOnly = await undo([])
  assert.equal(folderOnly.status, 'conflict-protected')
  assert.equal(
    folderOnly.message,
    '已安全撤销 0 条新建书签；另有 0 条书签已被手动修改或移动、1 个文件夹包含其他内容，为防误删已自动保留。'
  )
  assert.deepEqual(folderOnly.retainedFolderIds, ['f1'])
  const bookmarksGone = await undo([{ id: 'b1', parentId: 'f1', title: 'B1', url: 'https://b1.test/' }])
  assert.equal(bookmarksGone.status, 'nothing-to-remove')
  assert.equal(bookmarksGone.message, mod.T18A_COPY.T18A_UNDO_NOTHING_TO_REMOVE)
})
