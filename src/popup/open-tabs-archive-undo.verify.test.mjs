import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'
import { importTestBundle } from '../testing/import-test-bundle.mjs'

const EXPECTED_T18A_COPY = {
  T18A_PREVIEW_TITLE: '确认归档 {count} 个标签页',
  T18A_PREVIEW_TARGET_ROW: '目标位置：{target}',
  T18A_PREVIEW_STRUCT_GROUPED: '将在「{target}」下新建文件夹「{folderName}」，并按浏览器标签页组创建 {groupCount} 个子文件夹（共 {count} 条书签）。',
  T18A_PREVIEW_STRUCT_NEW_FOLDER: '将在「{target}」下新建文件夹「{folderName}」，直接保存 {count} 条书签。',
  T18A_PREVIEW_STRUCT_EXISTING_FOLDER: '将直接把 {count} 条书签存入「{target}」，不额外新建子文件夹。',
  T18A_PREVIEW_SKIPPED_NOTE: '已自动跳过 {skippedCount} 个重复网址或非网页标签页。',
  T18A_PREVIEW_CLOSE_TOGGLE_LABEL: '归档后关闭原标签页',
  T18A_PREVIEW_CLOSE_CHECKED: '已勾选：归档完成后将自动关闭这 {count} 个原标签页。',
  T18A_PREVIEW_CLOSE_UNCHECKED: '未勾选：归档后将保留当前窗口中的所有原标签页不关闭。',
  T18A_PREVIEW_CONFIRM_IDLE: '确认归档',
  T18A_PREVIEW_CONFIRM_BUSY: '归档中…',
  T18A_PREVIEW_CANCEL: '取消',
  T18A_DONE_SAVED_ONLY: '已归档 {savedCount} 个标签页到「{target}」',
  T18A_DONE_SAVED_AND_CLOSED: '已归档 {savedCount} 个标签页到「{target}」，并关闭 {closedCount} 个原标签页',
  T18A_DONE_CLOSE_PARTIAL_FAIL: '已归档 {savedCount} 个标签页到「{target}」，但有 {failedCloseCount} 个原标签页未能关闭，请手动处理。',
  T18A_ACTION_VIEW_RESULT: '查看结果',
  T18A_ACTION_VIEW_RESULT_ARIA: '在书签列表中定位并查看「{target}」',
  T18A_ACTION_UNDO_IDLE: '撤销归档',
  T18A_ACTION_UNDO_BUSY: '撤销中…',
  T18A_ACTION_UNDO_ARIA: '撤销本次标签页归档（仅移除本次新建的书签与空文件夹）',
  T18A_UNDO_SAFETY_NOTE: '撤销只会移除本次新建的书签和仍为空的新建文件夹，绝不删除你后续新增或修改的内容；已关闭的标签页可在浏览器的“最近关闭的标签页”中重新打开。',
  T18A_UNDO_DONE_WITH_FOLDERS: '已撤销本次归档，移除了 {removedBookmarkCount} 条新建书签与 {removedFolderCount} 个空文件夹。',
  T18A_UNDO_DONE_BOOKMARKS_ONLY: '已撤销本次归档，移除了 {removedBookmarkCount} 条新建书签，原有目标文件夹保持不变。',
  T18A_UNDO_CONFLICT_PROTECTED: '已安全撤销 {removedBookmarkCount} 条新建书签；另有 {keptBookmarkCount} 条书签已被手动修改或移动、{keptFolderCount} 个文件夹包含其他内容，为防误删已自动保留。',
  T18A_UNDO_NOTHING_TO_REMOVE: '本次归档的书签已被手动修改、移动或删除，没有可自动移除的新建条目。',
  T18A_UNDO_FAIL: '撤销归档失败，未继续删除其余条目，请前往「全部书签」手动核对。',
  T18A_PREVIEW_TARGET_CHANGED_HINT: '目标文件夹名称或路径已更新为「{target}」，已刷新预览，请确认无误后再次点击「确认归档」。',
  T18A_PREVIEW_TARGET_MISSING_ERROR: '所选目标文件夹已被删除，未能开始归档；请重新选择目标文件夹后再试。',
  T18A_ARCHIVE_PARTIAL_FAIL_ROLLBACK: '归档写入中途失败，已自动回滚本次新建的书签与空文件夹，且未关闭任何原标签页；请稍后重试。',
  T18A_ARCHIVE_PARTIAL_FAIL_RETAINED: '归档写入中途失败，已保留本次新建的 {createdCount} 条书签且未关闭原标签页；可点击「撤销归档」清理或点「查看结果」核对。',
  T18A_ARCHIVE_WRITE_FAIL: '归档写入失败，未新建任何书签且未关闭原标签页；请检查目标文件夹状态后重试。',
  T18A_TAB_GROUP_QUERY_WARN: '暂时无法读取浏览器标签页组信息，本次将改为直接保存所有已选标签页，不影响归档内容。',
  T18A_FEEDBACK_DISMISS_ARIA: '关闭归档结果提示',
  T18A_ARCHIVE_PARTIAL_FAIL_RETAINED_FOLDERS: '归档写入中途失败，新建书签已清理且未关闭原标签页，但仍有 {folderCount} 个本次新建的文件夹未能自动删除；可点击「撤销归档」清理或点「查看结果」核对。',
  T18A_UNDO_DONE_FOLDERS_ONLY: '已撤销本次归档，移除了 {removedFolderCount} 个新建空文件夹。'
}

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
    if (!node.url) {
      childrenMap.set(node.id, [])
    }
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
    return {
      ...node,
      children: childIds.map((childId) => buildTreeNode(childId)).filter(Boolean)
    }
  }

  return {
    nodes,
    childrenMap,
    addExistingFolder(parentId, title) {
      const id = String(++seq)
      return addNode({ id, parentId, title })
    },
    addExistingBookmark(parentId, title, url) {
      const id = String(++seq)
      return addNode({ id, parentId, title, url })
    },
    renameNode(id, title) {
      const node = nodes.get(id)
      if (!node) throw new Error(`Node ${id} not found`)
      node.title = title
    },
    updateUrl(id, url) {
      const node = nodes.get(id)
      if (!node) throw new Error(`Node ${id} not found`)
      node.url = url
    },
    moveNode(id, newParentId) {
      const node = nodes.get(id)
      if (!node) throw new Error(`Node ${id} not found`)
      const oldSiblings = childrenMap.get(node.parentId)
      if (oldSiblings) {
        const idx = oldSiblings.indexOf(id)
        if (idx >= 0) oldSiblings.splice(idx, 1)
      }
      const nextSiblings = childrenMap.get(newParentId)
      if (!nextSiblings) throw new Error(`Target parent ${newParentId} not found`)
      nextSiblings.push(id)
      node.parentId = newParentId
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
      const removedOrder = []
      return {
        removedOrder,
        createBookmark: async (details) => {
          const id = String(++seq)
          const parentId = details.parentId || '2'
          const created = addNode({
            id,
            parentId,
            title: details.title,
            ...(details.url ? { url: details.url } : {})
          })
          return { ...created }
        },
        getBookmarkTree: async () => [buildTreeNode('0')],
        getBookmarkById: async (id) => {
          const node = nodes.get(id)
          return node ? { ...node } : null
        },
        getChildren: async (folderId) => {
          const node = nodes.get(folderId)
          if (!node || node.url) return null
          const childIds = childrenMap.get(folderId) ?? []
          return childIds.map((childId) => ({ ...nodes.get(childId) }))
        },
        removeBookmark: async (id) => {
          const node = nodes.get(id)
          if (!node) throw new Error(`Cannot remove missing node ${id}`)
          if (!node.url && (childrenMap.get(id)?.length ?? 0) > 0) {
            throw new Error(`Cannot remove non-empty folder ${id}`)
          }
          removedOrder.push(id)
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

function makeTab(id, title, url, groupId) {
  let domain = ''
  try {
    domain = new URL(url).hostname
  } catch {
    domain = ''
  }
  return {
    tabId: id,
    windowId: 1,
    title,
    url,
    domain,
    favIconUrl: '',
    active: false,
    pinned: false,
    ...(typeof groupId === 'number' ? { groupId } : {}),
    bookmarked: false
  }
}

test('T18a: all 35 approved Chinese copy strings match verbatim and formatT18aCopy resists $&/$1 tokens', async () => {
  const mod = await loadModules()
  assert.equal(Object.keys(mod.T18A_COPY).length, 35)
  for (const [key, expected] of Object.entries(EXPECTED_T18A_COPY)) {
    assert.equal(mod.T18A_COPY[key], expected, `Copy mismatch for ${key}`)
  }
  assert.equal(
    mod.formatT18aCopy(mod.T18A_COPY.T18A_PREVIEW_TARGET_ROW, { target: 'Price $1 & $&' }),
    '目标位置：Price $1 & $&'
  )
})

test('T18a: buildOpenTabsArchivePreview covers grouped, new-folder, existing-folder, skipped tabs, and close hints', async () => {
  const mod = await loadModules()
  const fixedDate = new Date(2026, 3, 18, 14, 30, 0)

  const grouped = mod.buildOpenTabsArchivePreview({
    tabs: [
      makeTab(1, 'Alpha', 'https://alpha.example.test', 10),
      makeTab(2, 'Alpha Dup', 'https://alpha.example.test', 10),
      makeTab(3, 'Beta', 'https://beta.example.test', 20),
      makeTab(4, 'Gamma', 'https://gamma.example.test'),
      makeTab(5, 'Settings', 'chrome://settings')
    ],
    targetFolderTitle: '标签页快照',
    createSubfolder: true,
    date: fixedDate,
    tabGroups: [
      { id: 10, title: '研究' },
      { id: 20, title: '参考' }
    ]
  })
  assert.equal(grouped.structureMode, 'grouped')
  assert.equal(grouped.saveableCount, 3)
  assert.equal(grouped.skippedCount, 2)
  assert.equal(grouped.groupCount, 2)
  assert.equal(grouped.title, '确认归档 3 个标签页')
  assert.equal(grouped.targetRow, '目标位置：标签页快照')
  assert.equal(
    grouped.structureSummary,
    '将在「标签页快照」下新建文件夹「标签页快照 2026-04-18 14:30」，并按浏览器标签页组创建 2 个子文件夹（共 3 条书签）。'
  )
  assert.equal(grouped.skippedNote, '已自动跳过 2 个重复网址或非网页标签页。')
  assert.equal(grouped.closeCheckedHint, '已勾选：归档完成后将自动关闭这 3 个原标签页。')
  assert.equal(grouped.closeUncheckedHint, '未勾选：归档后将保留当前窗口中的所有原标签页不关闭。')

  const flatNew = mod.buildOpenTabsArchivePreview({
    tabs: [makeTab(1, 'Docs', 'https://docs.example.test')],
    targetFolderTitle: '标签页快照',
    createSubfolder: true,
    folderTitle: '自定义快照',
    date: fixedDate
  })
  assert.equal(flatNew.structureMode, 'new-folder')
  assert.equal(
    flatNew.structureSummary,
    '将在「标签页快照」下新建文件夹「自定义快照」，直接保存 1 条书签。'
  )
  assert.equal(flatNew.skippedNote, '')

  const existing = mod.buildOpenTabsArchivePreview({
    tabs: [makeTab(1, 'Docs', 'https://docs.example.test'), makeTab(2, 'API', 'https://api.example.test')],
    parentId: 'folder-7',
    targetFolderTitle: '技术文档',
    createSubfolder: false
  })
  assert.equal(existing.structureMode, 'existing-folder')
  assert.equal(existing.structureSummary, '将直接把 2 条书签存入「技术文档」，不额外新建子文件夹。')
})

test('T18a: archiveSelectedOpenTabs accurately records createdBookmarks and createdFolderIds across all 3 modes and close outcomes', async () => {
  const mod = await loadModules()

  // 1. New flat snapshot folder (even when 标签页快照 root is freshly created, root must NOT be in createdFolderIds)
  const storeFlat = createMemoryBookmarkStore()
  const depsFlat = storeFlat.deps()
  const flatResult = await mod.archiveSelectedOpenTabs(
    {
      tabs: [
        makeTab(11, 'One', 'https://one.example.test'),
        makeTab(12, 'Two', 'https://two.example.test')
      ],
      folderTitle: '快照 A',
      createSubfolder: true,
      closeArchivedTabs: false
    },
    depsFlat
  )
  assert.equal(flatResult.savedCount, 2)
  assert.equal(flatResult.failedCloseCount, 0)
  assert.deepEqual(flatResult.createdFolderIds, [flatResult.folderId])
  assert.equal(flatResult.createdBookmarks.length, 2)
  assert.deepEqual(
    flatResult.createdBookmarks.map((b) => ({ parentId: b.parentId, title: b.title, url: b.url })),
    [
      { parentId: flatResult.folderId, title: 'One', url: 'https://one.example.test/' },
      { parentId: flatResult.folderId, title: 'Two', url: 'https://two.example.test/' }
    ]
  )
  assert.equal(mod.formatOpenTabsArchiveDoneMessage(flatResult), '已归档 2 个标签页到「快照 A」')

  // 2. New snapshot folder with tab groups -> hierarchical order [sessionFolderId, group1Id, group2Id]
  const storeGrouped = createMemoryBookmarkStore()
  const depsGrouped = storeGrouped.deps()
  const groupedResult = await mod.archiveSelectedOpenTabs(
    {
      tabs: [
        makeTab(21, 'Solo', 'https://solo.example.test'),
        makeTab(22, 'G1', 'https://g1.example.test', 1),
        makeTab(23, 'G2', 'https://g2.example.test', 2)
      ],
      folderTitle: '分组快照',
      createSubfolder: true,
      closeArchivedTabs: true,
      tabGroups: [
        { id: 1, title: '前端' },
        { id: 2, title: '后端' }
      ]
    },
    {
      ...depsGrouped,
      removeTabs: async () => {}
    }
  )
  assert.equal(groupedResult.createdFolderIds.length, 3)
  assert.equal(groupedResult.createdFolderIds[0], groupedResult.folderId)
  assert.equal(groupedResult.createdBookmarks.length, 3)
  assert.equal(groupedResult.createdBookmarks[0].parentId, groupedResult.folderId)
  assert.equal(groupedResult.createdBookmarks[1].parentId, groupedResult.createdFolderIds[1])
  assert.equal(groupedResult.createdBookmarks[2].parentId, groupedResult.createdFolderIds[2])
  assert.equal(
    mod.formatOpenTabsArchiveDoneMessage(groupedResult),
    '已归档 3 个标签页到「分组快照」，并关闭 3 个原标签页'
  )

  // 3. Save into existing folder -> createdFolderIds strictly empty, partial close failure reported accurately
  const storeExisting = createMemoryBookmarkStore()
  const existingFolder = storeExisting.addExistingFolder('1', '现有目录')
  const depsExisting = storeExisting.deps()
  const existingResult = await mod.archiveSelectedOpenTabs(
    {
      tabs: [
        makeTab(31, 'A', 'https://a.example.test'),
        makeTab(32, 'B', 'https://b.example.test')
      ],
      parentId: existingFolder.id,
      folderTitle: existingFolder.title,
      createSubfolder: false,
      closeArchivedTabs: true
    },
    {
      ...depsExisting,
      removeTabs: async () => {
        throw new Error('window locked')
      }
    }
  )
  assert.deepEqual(existingResult.createdFolderIds, [])
  assert.equal(existingResult.createdBookmarks.length, 2)
  assert.equal(existingResult.failedCloseCount, 2)
  assert.equal(
    mod.formatOpenTabsArchiveDoneMessage(existingResult),
    '已归档 2 个标签页到「现有目录」，但有 2 个原标签页未能关闭，请手动处理。'
  )
})

test('T18a: undoOpenTabsArchive covers all 6 safety scenarios (full, existing-folder, non-empty folder, modified/moved bookmark, nothing-to-remove, abort-on-error)', async () => {
  const mod = await loadModules()

  // Scenario 1: Complete clean undo with group subfolders removed bottom-up
  const store1 = createMemoryBookmarkStore()
  const deps1 = store1.deps()
  const archived1 = await mod.archiveSelectedOpenTabs(
    {
      tabs: [
        makeTab(1, 'Ungrouped', 'https://u.example.test'),
        makeTab(2, 'G1 Item', 'https://g1.example.test', 10),
        makeTab(3, 'G2 Item', 'https://g2.example.test', 20)
      ],
      folderTitle: '完整撤销夹',
      createSubfolder: true,
      tabGroups: [
        { id: 10, title: '组一' },
        { id: 20, title: '组二' }
      ]
    },
    deps1
  )
  const undo1 = await mod.undoOpenTabsArchive(archived1, deps1)
  assert.equal(undo1.status, 'done-with-folders')
  assert.equal(undo1.removedBookmarkCount, 3)
  assert.equal(undo1.removedFolderCount, 3)
  assert.equal(undo1.keptBookmarkCount, 0)
  assert.equal(undo1.keptFolderCount, 0)
  assert.equal(undo1.message, '已撤销本次归档，移除了 3 条新建书签与 3 个空文件夹。')
  assert.deepEqual(
    deps1.removedOrder.slice(-3),
    [archived1.createdFolderIds[2], archived1.createdFolderIds[1], archived1.createdFolderIds[0]]
  )

  // Scenario 2: Save into existing folder -> removes only newly created bookmarks, preserves existing folder & pre-existing bookmark
  const store2 = createMemoryBookmarkStore()
  const existing2 = store2.addExistingFolder('1', '研究收藏')
  const preExistingBm = store2.addExistingBookmark(existing2.id, '老书签', 'https://old.example.test/')
  const deps2 = store2.deps()
  const archived2 = await mod.archiveSelectedOpenTabs(
    {
      tabs: [makeTab(1, 'New1', 'https://new1.example.test'), makeTab(2, 'New2', 'https://new2.example.test')],
      parentId: existing2.id,
      folderTitle: existing2.title,
      createSubfolder: false
    },
    deps2
  )
  const undo2 = await mod.undoOpenTabsArchive(archived2, deps2)
  assert.equal(undo2.status, 'done-bookmarks-only')
  assert.equal(undo2.removedBookmarkCount, 2)
  assert.equal(undo2.removedFolderCount, 0)
  assert.equal(undo2.message, '已撤销本次归档，移除了 2 条新建书签，原有目标文件夹保持不变。')
  assert.ok(store2.nodes.has(existing2.id))
  assert.ok(store2.nodes.has(preExistingBm.id))

  // Scenario 3: User added a new bookmark inside newly created folder -> non-empty folder & user bookmark preserved
  const store3 = createMemoryBookmarkStore()
  const deps3 = store3.deps()
  const archived3 = await mod.archiveSelectedOpenTabs(
    {
      tabs: [makeTab(1, 'Item A', 'https://a.example.test'), makeTab(2, 'Item B', 'https://b.example.test')],
      folderTitle: '新增内容夹',
      createSubfolder: true
    },
    deps3
  )
  const userAdded = store3.addExistingBookmark(archived3.folderId, '用户手工新增', 'https://user.example.test/')
  const undo3 = await mod.undoOpenTabsArchive(archived3, deps3)
  assert.equal(undo3.status, 'conflict-protected')
  assert.equal(undo3.removedBookmarkCount, 2)
  assert.equal(undo3.removedFolderCount, 0)
  assert.equal(undo3.keptBookmarkCount, 0)
  assert.equal(undo3.keptFolderCount, 1)
  assert.equal(
    undo3.message,
    '已安全撤销 2 条新建书签；另有 0 条书签已被手动修改或移动、1 个文件夹包含其他内容，为防误删已自动保留。'
  )
  assert.ok(store3.nodes.has(archived3.folderId))
  assert.ok(store3.nodes.has(userAdded.id))

  // Scenario 4: User renamed 1 bookmark & moved 1 bookmark -> both skipped, untouched removed, folder kept
  const store4 = createMemoryBookmarkStore()
  const otherFolder = store4.addExistingFolder('1', '其他目标')
  const deps4 = store4.deps()
  const archived4 = await mod.archiveSelectedOpenTabs(
    {
      tabs: [
        makeTab(1, 'Keep Renamed', 'https://r.example.test'),
        makeTab(2, 'Keep Moved', 'https://m.example.test'),
        makeTab(3, 'Remove Clean', 'https://c.example.test')
      ],
      folderTitle: '修改保护夹',
      createSubfolder: true
    },
    deps4
  )
  store4.renameNode(archived4.createdBookmarks[0].id, '用户重命名后的标题')
  store4.moveNode(archived4.createdBookmarks[1].id, otherFolder.id)
  const undo4 = await mod.undoOpenTabsArchive(archived4, deps4)
  assert.equal(undo4.status, 'conflict-protected')
  assert.equal(undo4.removedBookmarkCount, 1)
  assert.equal(undo4.removedFolderCount, 0)
  assert.equal(undo4.keptBookmarkCount, 2)
  assert.equal(undo4.keptFolderCount, 1)
  assert.equal(
    undo4.message,
    '已安全撤销 1 条新建书签；另有 2 条书签已被手动修改或移动、1 个文件夹包含其他内容，为防误删已自动保留。'
  )
  assert.ok(store4.nodes.has(archived4.createdBookmarks[0].id))
  assert.ok(store4.nodes.has(archived4.createdBookmarks[1].id))
  assert.equal(store4.nodes.has(archived4.createdBookmarks[2].id), false)
  assert.ok(store4.nodes.has(archived4.folderId))

  // Scenario 5: All archived bookmarks already modified/moved/deleted -> nothing-to-remove
  const store5 = createMemoryBookmarkStore()
  const existing5 = store5.addExistingFolder('1', '已有目录')
  const deps5 = store5.deps()
  const archived5 = await mod.archiveSelectedOpenTabs(
    {
      tabs: [makeTab(1, 'One', 'https://one.example.test'), makeTab(2, 'Two', 'https://two.example.test')],
      parentId: existing5.id,
      folderTitle: existing5.title,
      createSubfolder: false
    },
    deps5
  )
  store5.updateUrl(archived5.createdBookmarks[0].id, 'https://changed.example.test/')
  store5.deleteNode(archived5.createdBookmarks[1].id)
  const undo5 = await mod.undoOpenTabsArchive(archived5, deps5)
  assert.equal(undo5.status, 'nothing-to-remove')
  assert.equal(undo5.removedBookmarkCount, 0)
  assert.equal(undo5.removedFolderCount, 0)
  assert.equal(
    undo5.message,
    '本次归档的书签已被手动修改、移动或删除，没有可自动移除的新建条目。'
  )

  // Scenario 6a: Error mid-removal stops immediately and does not touch subsequent items
  const store6 = createMemoryBookmarkStore()
  const deps6 = store6.deps()
  const archived6 = await mod.archiveSelectedOpenTabs(
    {
      tabs: [makeTab(1, 'First', 'https://first.example.test'), makeTab(2, 'Second', 'https://second.example.test')],
      folderTitle: '报错中止夹',
      createSubfolder: true
    },
    deps6
  )
  const attemptedRemovals = []
  const undo6 = await mod.undoOpenTabsArchive(archived6, {
    ...deps6,
    removeBookmark: async (id) => {
      attemptedRemovals.push(id)
      throw new Error('bookmark locked')
    }
  })
  assert.equal(undo6.status, 'failed')
  assert.equal(undo6.message, '撤销归档失败，未继续删除其余条目，请前往「全部书签」手动核对。')
  assert.deepEqual(attemptedRemovals, [archived6.createdBookmarks[0].id])
  assert.ok(store6.nodes.has(archived6.createdBookmarks[1].id))
  assert.ok(store6.nodes.has(archived6.folderId))

  // Scenario 6b: Real read error during verification must surface as failed, never silently treated as deleted
  const undo6ReadErr = await mod.undoOpenTabsArchive(archived6, {
    ...deps6,
    getBookmarkById: async () => {
      throw new Error('storage read error')
    }
  })
  assert.equal(undo6ReadErr.status, 'failed')
  assert.equal(undo6ReadErr.message, EXPECTED_T18A_COPY.T18A_UNDO_FAIL)
})

test('T18a property check: safe undo never deletes modified/moved/user-added items or non-empty folders across randomized mutations', async () => {
  const mod = await loadModules()
  let seed = 0x51a9c3
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 0x100000000
  }

  for (let trial = 0; trial < 24; trial += 1) {
    const store = createMemoryBookmarkStore()
    const externalFolder = store.addExistingFolder('1', `External-${trial}`)
    const deps = store.deps()
    const useGroups = trial % 2 === 0
    const archived = await mod.archiveSelectedOpenTabs(
      {
        tabs: [
          makeTab(1, 'T1', 'https://t1.example.test', useGroups ? 1 : undefined),
          makeTab(2, 'T2', 'https://t2.example.test', useGroups ? 1 : undefined),
          makeTab(3, 'T3', 'https://t3.example.test', useGroups ? 2 : undefined),
          makeTab(4, 'T4', 'https://t4.example.test')
        ],
        folderTitle: `Trial-${trial}`,
        createSubfolder: true,
        tabGroups: useGroups ? [{ id: 1, title: 'G1' }, { id: 2, title: 'G2' }] : undefined
      },
      deps
    )

    const protectedBookmarkIds = new Set()
    const expectedRemovedBookmarkIds = new Set()
    for (const bm of archived.createdBookmarks) {
      const roll = nextRand()
      if (roll < 0.25) {
        store.renameNode(bm.id, `${bm.title}-edited`)
        protectedBookmarkIds.add(bm.id)
      } else if (roll < 0.45) {
        store.moveNode(bm.id, externalFolder.id)
        protectedBookmarkIds.add(bm.id)
      } else if (roll < 0.6) {
        store.deleteNode(bm.id)
      } else {
        expectedRemovedBookmarkIds.add(bm.id)
      }
    }

    const userAddedIds = []
    for (const folderId of archived.createdFolderIds) {
      if (nextRand() < 0.35) {
        const added = store.addExistingBookmark(folderId, `User-${folderId}`, `https://user-${folderId}.example.test/`)
        userAddedIds.push(added.id)
      }
    }

    const result = await mod.undoOpenTabsArchive(archived, deps)
    assert.notEqual(result.status, 'failed')
    assert.equal(result.removedBookmarkCount, expectedRemovedBookmarkIds.size)
    assert.equal(result.keptBookmarkCount, protectedBookmarkIds.size)
    for (const id of expectedRemovedBookmarkIds) {
      assert.equal(store.nodes.has(id), false, `Untouched bookmark ${id} must be removed`)
    }
    for (const id of protectedBookmarkIds) {
      assert.equal(store.nodes.has(id), true, `Modified/moved bookmark ${id} must survive`)
    }
    for (const id of userAddedIds) {
      assert.equal(store.nodes.has(id), true, `User-added bookmark ${id} must survive`)
    }
    assert.equal(store.nodes.has(externalFolder.id), true, 'External folder must survive')
  }
})

test('T18a Blocker #1: default Chrome adapter aborts immediately on READ_ERROR or non-array getChildren without fallback deletes', async () => {
  const mod = await loadModules()
  const prevChrome = globalThis.chrome
  try {
    // Case A: chrome.bookmarks.get('18') throws READ_ERROR -> must NOT read '19', must NOT fall back to getTree, 0 deletes
    const getCalls = []
    let treeCalls = 0
    const removeCalls = []
    globalThis.chrome = {
      runtime: {},
      bookmarks: {
        get: (id, cb) => {
          getCalls.push(id)
          if (id === '18') throw new Error('READ_ERROR')
          cb?.([{ id, parentId: 'f1', title: 'B2', url: 'https://b2.test/' }])
        },
        getTree: (cb) => {
          treeCalls += 1
          cb?.([{ id: '0', title: '', children: [] }])
        },
        getChildren: (_id, cb) => cb?.([]),
        remove: (id, cb) => {
          removeCalls.push(id)
          cb?.()
        }
      }
    }
    const resReadErr = await mod.undoOpenTabsArchive({
      folderId: 'f1',
      folderTitle: 'Snap',
      createdBookmarks: [
        { id: '18', parentId: 'f1', title: 'B1', url: 'https://b1.test/' },
        { id: '19', parentId: 'f1', title: 'B2', url: 'https://b2.test/' }
      ],
      createdFolderIds: ['f1']
    })
    assert.equal(resReadErr.status, 'failed')
    assert.equal(resReadErr.message, EXPECTED_T18A_COPY.T18A_UNDO_FAIL)
    assert.deepEqual(getCalls, ['18'])
    assert.equal(treeCalls, 0)
    assert.deepEqual(removeCalls, [])

    // Case B: chrome.bookmarks.getChildren returns undefined -> must NOT treat as empty folder, 0 deletes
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
    assert.equal(resUndefinedChildren.message, EXPECTED_T18A_COPY.T18A_UNDO_FAIL)
    assert.deepEqual(folderRemoveCalls, [])

    // Case C: Confirmed missing ("Can't find bookmark for id.") skips missing item and safely removes remaining untouched item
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
    const resMissing = await mod.undoOpenTabsArchive({
      folderId: 'f1',
      folderTitle: 'Snap',
      createdBookmarks: [
        { id: '18', parentId: 'f1', title: 'B1', url: 'https://b1.test/' },
        { id: '19', parentId: 'f1', title: 'B2', url: 'https://b2.test/' }
      ],
      createdFolderIds: ['f1']
    })
    assert.equal(resMissing.status, 'done-with-folders')
    assert.deepEqual(removedConfirmed, ['19', 'f1'])
  } finally {
    globalThis.chrome = prevChrome
  }
})

test('T18a Blocker #2: shared archive store mutex prevents duplicate undo and rejects stale operation commits', async () => {
  const mod = await loadModules()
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
  assert.equal(mod.tryAcquireOpenTabsArchiveOperation('archive'), null)
  // Stale operation ID cannot commit
  mod.commitOpenTabsUndoResult(undoOp + 99, op1, {
    status: 'done-bookmarks-only',
    message: 'stale',
    removedBookmarkCount: 1,
    removedFolderCount: 0,
    keptBookmarkCount: 0,
    keptFolderCount: 0
  })
  assert.equal(mod.getPopupOpenTabsArchiveStoreState().busyOperation, 'undo')
  assert.equal(mod.getPopupOpenTabsArchiveStoreState().current?.undoResult, null)

  mod.commitOpenTabsUndoResult(undoOp, op1, {
    status: 'done-bookmarks-only',
    message: 'real undo',
    removedBookmarkCount: 1,
    removedFolderCount: 0,
    keptBookmarkCount: 0,
    keptFolderCount: 0
  })
  assert.equal(mod.getPopupOpenTabsArchiveStoreState().busyOperation, null)
  assert.equal(mod.getPopupOpenTabsArchiveStoreState().current?.undoResult?.message, 'real undo')
})

test('T18a Blockers #3 & #4: per-tab close counts exact success/fail and skips tabs whose URL or windowId drifted during write', async () => {
  const mod = await loadModules()
  // Blocker #3: 1st tab closes cleanly, 2nd tab throws -> closedCount=1, failedCloseCount=1, each closed at most once
  const store3 = createMemoryBookmarkStore()
  const existing3 = store3.addExistingFolder('1', '目录A')
  const closeCalls3 = []
  const res3 = await mod.archiveSelectedOpenTabs(
    {
      tabs: [makeTab(11, 'A', 'https://a.example.test'), makeTab(12, 'B', 'https://b.example.test')],
      parentId: existing3.id,
      folderTitle: existing3.title,
      createSubfolder: false,
      closeArchivedTabs: true
    },
    {
      ...store3.deps(),
      getTab: async (tabId) => ({
        id: tabId,
        windowId: 1,
        url: tabId === 11 ? 'https://a.example.test/' : 'https://b.example.test/'
      }),
      removeTabs: async (ids) => {
        closeCalls3.push([...ids])
        if (ids.includes(12)) throw new Error('tab 12 locked')
      }
    }
  )
  assert.deepEqual(closeCalls3, [[11], [12]])
  assert.equal(res3.closedCount, 1)
  assert.equal(res3.failedCloseCount, 1)
  assert.equal(
    mod.formatOpenTabsArchiveDoneMessage(res3),
    '已归档 2 个标签页到「目录A」，但有 1 个原标签页未能关闭，请手动处理。'
  )

  // Blocker #4: tab 21 navigates to a new URL during write, tab 22 moves window, tab 23 stays identical -> only tab 23 closed
  const store4 = createMemoryBookmarkStore()
  const existing4 = store4.addExistingFolder('1', '目录B')
  const liveTabs = new Map([
    [21, { id: 21, windowId: 1, url: 'https://a.example.test/' }],
    [22, { id: 22, windowId: 1, url: 'https://b.example.test/' }],
    [23, { id: 23, windowId: 1, url: 'https://c.example.test/' }]
  ])
  const baseDeps4 = store4.deps()
  const closed4 = []
  const res4 = await mod.archiveSelectedOpenTabs(
    {
      tabs: [
        makeTab(21, 'A', 'https://a.example.test'),
        makeTab(22, 'B', 'https://b.example.test'),
        makeTab(23, 'C', 'https://c.example.test')
      ],
      parentId: existing4.id,
      folderTitle: existing4.title,
      createSubfolder: false,
      closeArchivedTabs: true
    },
    {
      ...baseDeps4,
      createBookmark: async (details) => {
        const created = await baseDeps4.createBookmark(details)
        liveTabs.set(21, { id: 21, windowId: 1, url: 'https://navigated.example.test/new-doc' })
        liveTabs.set(22, { id: 22, windowId: 99, url: 'https://b.example.test/' })
        return created
      },
      getTab: async (tabId) => liveTabs.get(tabId) ?? null,
      removeTabs: async (ids) => {
        closed4.push(...ids)
      }
    }
  )
  assert.deepEqual(closed4, [23])
  assert.equal(res4.closedCount, 1)
  assert.equal(res4.failedCloseCount, 2)
})
