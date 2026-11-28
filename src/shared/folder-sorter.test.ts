import assert from 'node:assert/strict'
import { test } from 'node:test'
import { moveBookmark as moveThroughNativeBridge } from './bookmarks-api.js'
import {
  ALL_FOLDERS_TARGET_ID,
  BOOKMARK_ROOT_CONTAINER_ID,
  applyFolderSortPlan,
  extractNormalizedDomain,
  listSortableFolders,
  planFolderSort,
  reconcileFolderSortUndoSnapshot,
  releaseFolderSortUndoSnapshot,
  undoFolderSort
} from './folder-sorter.js'

function makeBookmark(
  id: string,
  title: string,
  url: string,
  dateAdded?: number
): chrome.bookmarks.BookmarkTreeNode {
  return {
    id,
    title,
    url,
    ...(dateAdded !== undefined ? { dateAdded } : {})
  } as chrome.bookmarks.BookmarkTreeNode
}

function makeFolder(
  id: string,
  title: string,
  children: chrome.bookmarks.BookmarkTreeNode[] = [],
  dateAdded?: number
): chrome.bookmarks.BookmarkTreeNode {
  return {
    id,
    title,
    children,
    ...(dateAdded !== undefined ? { dateAdded } : {})
  } as chrome.bookmarks.BookmarkTreeNode
}

function createSimulatedBookmarkStore(tree: chrome.bookmarks.BookmarkTreeNode[]) {
  const childrenByFolderId = new Map<string, chrome.bookmarks.BookmarkTreeNode[]>()
  const moveCalls: Array<{ bookmarkId: string; parentId: string; index: number | undefined }> = []

  const registerFolder = (folderNode: chrome.bookmarks.BookmarkTreeNode) => {
    if (!folderNode.url) {
      const clonedChildren = (folderNode.children || []).map((child) => ({ ...child }))
      childrenByFolderId.set(String(folderNode.id), clonedChildren)
      for (const childNode of folderNode.children || []) {
        if (!childNode.url) {
          registerFolder(childNode)
        }
      }
    }
  }

  for (const rootNode of tree) {
    registerFolder(rootNode)
  }

  const getChildren = async (folderId: string): Promise<chrome.bookmarks.BookmarkTreeNode[]> => {
    const list = childrenByFolderId.get(folderId)
    if (!list) {
      throw new Error(`Missing folder ${folderId}`)
    }
    return list.map((child) => ({ ...child }))
  }

  const moveBookmark = async (
    bookmarkId: string,
    parentId: string,
    index?: number
  ): Promise<chrome.bookmarks.BookmarkTreeNode> => {
    moveCalls.push({ bookmarkId, parentId, index })
    const list = childrenByFolderId.get(parentId)
    if (!list) {
      throw new Error(`Missing parent folder ${parentId}`)
    }
    const currentIndex = list.findIndex((child) => String(child.id) === bookmarkId)
    if (currentIndex < 0) {
      throw new Error(`Missing bookmark ${bookmarkId} in ${parentId}`)
    }
    const [removedNode] = list.splice(currentIndex, 1)
    const rawTargetIndex = index === undefined ? list.length : index
    const chromeAdjustedIndex =
      rawTargetIndex > currentIndex ? rawTargetIndex - 1 : rawTargetIndex
    const clampedIndex = Math.max(0, Math.min(list.length, chromeAdjustedIndex))
    list.splice(clampedIndex, 0, removedNode)
    return { ...removedNode, parentId, index: clampedIndex }
  }

  const deleteChild = (folderId: string, bookmarkId: string) => {
    const list = childrenByFolderId.get(folderId)
    if (!list) {
      return
    }
    const targetIndex = list.findIndex((child) => String(child.id) === bookmarkId)
    if (targetIndex >= 0) {
      list.splice(targetIndex, 1)
    }
  }

  const getOrderIds = (folderId: string): string[] => {
    return (childrenByFolderId.get(folderId) || []).map((child) => String(child.id))
  }

  return {
    getChildren,
    moveBookmark,
    deleteChild,
    insertChild(folderId: string, index: number, child: chrome.bookmarks.BookmarkTreeNode) {
      childrenByFolderId.get(folderId)!.splice(index, 0, { ...child })
    },
    getOrderIds,
    moveCalls
  }
}

async function sortedFixture(names: string[], order = ['C', 'A', 'B']) {
  const tree = [makeFolder('0', '', names.map(name => makeFolder(name, name, order.map(title =>
    makeBookmark(name + title, title, 'https://qa.invalid/' + name + title)))))]
  const store = createSimulatedBookmarkStore(tree)
  const deps = { getChildren: store.getChildren, moveBookmark: store.moveBookmark, suppressAutoMutations: false }
  const plan = planFolderSort(tree, 'all', { mode: 'title-asc', foldersFirst: true, recursive: true })
  const { undoSnapshot } = await applyFolderSortPlan(plan, deps)
  store.moveCalls.length = 0
  return { store, deps, undoSnapshot, plan }
}

test('undo preserves a later manual order without preventing restoration of the other folder', async () => {
  const { store, deps, undoSnapshot } = await sortedFixture(['left', 'right'])
  await store.moveBookmark('leftB', 'left', 0)
  store.moveCalls.length = 0
  const result = await undoFolderSort(undoSnapshot, deps)
  assert.deepEqual(store.getOrderIds('left'), ['leftB', 'leftA', 'leftC'])
  assert.deepEqual(store.getOrderIds('right'), ['rightC', 'rightA', 'rightB'])
  assert.ok(store.moveCalls.every(call => call.parentId === 'right'))
  assert.equal(result.preservedFolderCount, 1)
  assert.equal(result.restoredFolderCount, 1)
  assert.equal(result.failedCount, 0)
})

test('undo reuses the original sibling slots without moving newcomers or fetching back transferred items', async () => {
  const { store, deps, undoSnapshot } = await sortedFixture(['source', 'other'], ['D', 'C', 'A', 'B'])
  store.deleteChild('source', 'sourceC')
  store.insertChild('other', 1, makeBookmark('sourceC', 'C', 'https://qa.invalid/C'))
  store.insertChild('source', 1, makeBookmark('new', 'new', 'https://qa.invalid/new'))
  await undoFolderSort({ folders: undoSnapshot.folders.filter(record => record.folderId === 'source') }, deps)
  assert.deepEqual(store.getOrderIds('source'), ['sourceD', 'new', 'sourceA', 'sourceB'])
  assert.deepEqual(store.getOrderIds('other'), ['otherA', 'sourceC', 'otherB', 'otherC', 'otherD'])
  assert.ok(store.moveCalls.every(({ bookmarkId }) => bookmarkId !== 'new' && bookmarkId !== 'sourceC'))
})

test('partial sort records the order actually written, not the planned or subsequently observed order', async () => {
  const { store, deps, plan, undoSnapshot } = await sortedFixture(['one'], ['D', 'C', 'B', 'A'])
  await undoFolderSort(undoSnapshot, deps)
  const partial = await applyFolderSortPlan(plan, { ...deps, moveBookmark: async (id, parent, index) => {
    if (id === 'oneB') throw new Error('move denied')
    return store.moveBookmark(id, parent, index)
  } })
  assert.deepEqual(store.getOrderIds('one'), ['oneA', 'oneC', 'oneD', 'oneB'])
  assert.deepEqual(partial.undoSnapshot.folders[0].expectedOrderIds, store.getOrderIds('one'))
  assert.equal(partial.failedCount, 1)
  await undoFolderSort(partial.undoSnapshot, deps)
  assert.deepEqual(store.getOrderIds('one'), ['oneD', 'oneC', 'oneB', 'oneA'])
})

test('a retry finishes the interrupted sibling slots, even when original IDs are already in order', async () => {
  const { store, deps, undoSnapshot } = await sortedFixture(['partial', 'unread', 'done', 'manual'])
  store.insertChild('partial', 1, makeBookmark('new', 'New', 'https://qa.invalid/new'))
  await store.moveBookmark('manualB', 'manual', 0)
  const first = await undoFolderSort(undoSnapshot, { ...deps, getChildren: async id => {
    if (id === 'unread') throw new Error('read denied')
    return store.getChildren(id)
  }, moveBookmark: async (id, parent, index) => {
    if (id === 'partialA') throw new Error('move denied')
    return store.moveBookmark(id, parent, index)
  } })
  assert.equal(first.failedCount, 2)
  assert.equal(first.preservedFolderCount, 1)
  assert.equal(first.restoredFolderCount, 1)
  assert.deepEqual(first.failedFolders.map(item => item.folderId).sort(), ['partial', 'unread'])
  assert.deepEqual(store.getOrderIds('partial'), ['partialC', 'partialA', 'new', 'partialB'])
  const reads: string[] = []
  store.moveCalls.length = 0
  const retry = await undoFolderSort({ folders: first.failedFolders }, { ...deps, getChildren: id => {
    reads.push(id); return store.getChildren(id)
  } })
  assert.deepEqual([...new Set(reads)].sort(), ['partial', 'unread'])
  assert.ok(store.moveCalls.every(({ bookmarkId }) => bookmarkId !== 'new'))
  assert.deepEqual(store.getOrderIds('partial'), ['partialC', 'new', 'partialA', 'partialB'])
  assert.deepEqual(store.getOrderIds('unread'), ['unreadC', 'unreadA', 'unreadB'])
  assert.equal(retry.restoredFolderCount, 2)
  assert.deepEqual(retry.failedFolders, [])
})

test('undo stops before another sibling move if the user transfers a remaining item during undo', async () => {
  const { store, deps, undoSnapshot } = await sortedFixture(['one', 'other'], ['C', 'B', 'A'])
  const result = await undoFolderSort({ folders: undoSnapshot.folders.filter(record => record.folderId === 'one') }, {
    ...deps, moveBookmark: async (id, parent, index) => {
      const receipt = await store.moveBookmark(id, parent, index)
      if (id === 'oneC') {
        store.deleteChild('one', 'oneB')
        store.insertChild('other', 1, makeBookmark('oneB', 'B', 'https://qa.invalid/B'))
      }
      return receipt
    }
  })
  assert.deepEqual(store.moveCalls.map(call => call.bookmarkId), ['oneC'])
  assert.deepEqual(store.getOrderIds('other'), ['otherA', 'oneB', 'otherB', 'otherC'])
  assert.equal(result.preservedFolderCount, 0)
  assert.equal(result.restoredFolderCount, 1)
  assert.deepEqual(result.failedFolders, [])
})

test('an insertion between acknowledged undo moves stays in its new slot while remaining originals are restored', async () => {
  const { store, deps, undoSnapshot } = await sortedFixture(['one'], ['D', 'C', 'B', 'A'])
  const result = await undoFolderSort(undoSnapshot, { ...deps, moveBookmark: async (id, parent, index) => {
    const moved = await store.moveBookmark(id, parent, index)
    if (id === 'oneD') store.insertChild('one', 2, makeBookmark('new', 'new', 'https://qa.invalid/new'))
    return moved
  } })
  assert.equal(result.restoredFolderCount, 1)
  assert.equal(result.preservedFolderCount, 0)
  assert.deepEqual(store.getOrderIds('one'), ['oneD', 'oneC', 'new', 'oneB', 'oneA'])
  assert.ok(store.moveCalls.every(call => call.bookmarkId !== 'new'))
})

test('a user adjustment after a partial undo cancels the retry rather than authorizing another move', async () => {
  const { store, deps, undoSnapshot } = await sortedFixture(['one'], ['D', 'C', 'B', 'A'])
  const partial = await undoFolderSort(undoSnapshot, { ...deps, moveBookmark: async (id, parent, index) => {
    if (id === 'oneC') throw new Error('move rejected')
    return store.moveBookmark(id, parent, index)
  } })
  assert.deepEqual(partial.failedFolders[0].expectedOrderIds, ['oneD', 'oneA', 'oneB', 'oneC'])
  await store.moveBookmark('oneB', 'one', 1)
  store.moveCalls.length = 0
  const retried = await undoFolderSort({ folders: partial.failedFolders }, deps)
  assert.equal(retried.preservedFolderCount, 1)
  assert.deepEqual(store.getOrderIds('one'), ['oneD', 'oneB', 'oneA', 'oneC'])
  assert.deepEqual(store.moveCalls, [])
  assert.deepEqual(retried.failedFolders, [])
})

test('four original siblings can be restored around two new ones after any individual read or move rejection', async () => {
  function permutations(ids: string[]): string[][] {
    return ids.length ? ids.flatMap(id => permutations(ids.filter(other => other !== id)).map(rest => [id, ...rest])) : [[]]
  }
  const sorted = ['A', 'B', 'C', 'D']
  for (const original of permutations(sorted)) {
    for (let first = 0; first < 5; first++) for (let second = first + 1; second < 6; second++) {
      const withAdditions = (ids: string[]) => {
        const order = [...ids]
        order.splice(first, 0, 'new-one')
        order.splice(second, 0, 'new-two')
        return order
      }
      for (const failure of ['none', 'read', 'move']) for (let at = 1; at <= (failure === 'none' ? 1 : 4); at++) {
        const live = withAdditions(sorted)
        let reads = 0
        let moves = 0
        const deps = { suppressAutoMutations: false, getChildren: async () => {
          if (++reads === at && failure === 'read') throw new Error('read rejected')
          return live.map(id => makeBookmark(id, id, 'https://qa.invalid/' + id))
        }, moveBookmark: async (id: string, parentId: string, before = live.length) => {
          assert.ok(sorted.includes(id), 'new siblings must never receive a move')
          if (++moves === at && failure === 'move') throw new Error('move rejected')
          const previous = live.indexOf(id)
          live.splice(previous, 1)
          const index = before > previous ? before - 1 : before
          live.splice(index, 0, id)
          return { ...makeBookmark(id, id, 'https://qa.invalid/' + id), parentId, index }
        } }
        const attempt = await undoFolderSort({ folders: [{ folderId: 'dir', folderTitle: '目录', originalOrderIds: original, expectedOrderIds: sorted }] }, deps)
        if (attempt.failedFolders.length) {
          const retry = await undoFolderSort({ folders: attempt.failedFolders }, deps)
          assert.equal(retry.failedCount, 0)
        }
        assert.deepEqual(live, withAdditions(original))
      }
    }
  }
})

function nativeSortFixture(initial: string[]) {
  const previousChrome = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
  const folders: Record<string, string[]> = { dir: [...initial], other: ['P', 'Q'] }
  const attempted: string[] = []
  const applied: string[] = []
  type ReorderListener = (folder: string, info?: { childIds: string[] }) => void
  const reorderListeners = new Set<ReorderListener>()
  type MoveListener = (id: string, info: { parentId: string; oldParentId: string; index: number; oldIndex: number }) => void
  const moveListeners = new Set<MoveListener>()
  const notifyMove = (id: string, oldIndex: number, index: number, oldParentId = 'dir', parentId = 'dir') => {
    for (const listener of moveListeners) listener(id, { parentId, oldParentId, oldIndex, index })
  }
  type Node = chrome.bookmarks.BookmarkTreeNode
  const runtime: { lastError?: { message: string } } = {}
  const probe = { apply: true, skipId: '', rejectId: '', read: (_folder: string, deliver: () => void) => deliver(),
    beforeCallback: (_id: string, deliver: () => void) => deliver(),
    reply: (node: Node): Node | undefined => node, afterCallback: (_id: string) => {} }
  const lookup = (id: string) => {
    const parentId = Object.keys(folders).find(parent => folders[parent].includes(id))!
    return { id, title: id, parentId, index: folders[parentId].indexOf(id) } as Node
  }
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: { runtime, bookmarks: {
    onMoved: { addListener: (fn: MoveListener) => moveListeners.add(fn), removeListener: (fn: MoveListener) => moveListeners.delete(fn) },
    onChildrenReordered: { addListener: (fn: ReorderListener) => reorderListeners.add(fn),
      removeListener: (fn: ReorderListener) => reorderListeners.delete(fn) },
    getChildren(id: string, cb: (nodes: Node[]) => void) {
      const captured = folders[id].map(lookup)
      probe.read(id, () => cb(captured))
    },
    get(id: string, cb: (nodes: Node[]) => void) { cb([lookup(id)]) },
    move(id: string, to: chrome.bookmarks.MoveDestination, cb: (node?: Node) => void) {
      attempted.push(id)
      const rejected = probe.rejectId === id
      if (probe.apply && !rejected && probe.skipId !== id) {
        const from = lookup(id)
        const parent = to.parentId ?? from.parentId!
        const before = to.index ?? folders[parent].length
        folders[from.parentId!].splice(from.index!, 1)
        folders[parent].splice(before - Number(from.parentId === parent && from.index! < before), 0, id)
        applied.push(id)
      }
      const reply = probe.reply(lookup(id))
      probe.beforeCallback(id, () => {
        if (rejected) runtime.lastError = { message: 'QA: Chrome rejected this move' }
        try { cb(rejected ? undefined : reply) } finally { delete runtime.lastError }
        probe.afterCallback(id)
      })
    }
  } } })
  return { folders, probe, attempted, applied, reorderListeners, moveListeners, notifyMove, dispose() {
    if (previousChrome) Object.defineProperty(globalThis, 'chrome', previousChrome)
    else Reflect.deleteProperty(globalThis, 'chrome')
  } }
}

const sortReceipt = (original = ['C', 'A', 'B']) => ({ folders: [{ folderId: 'dir', folderTitle: '目录',
  originalOrderIds: original, expectedOrderIds: [...original].sort() }] })
const withoutSuppression = { suppressAutoMutations: false }

test('late first children reply cannot undo a manual order, move in a different folder, or displace an insertion', async () => {
  for (const change of ['reorder', 'transfer', 'insert']) {
    const fixture = nativeSortFixture(['A', 'B', 'C'])
    try {
      let release!: () => void
      let entered!: () => void
      const captured = new Promise<void>(resolve => { entered = resolve })
      fixture.probe.read = (_folder, deliver) => {
        fixture.probe.read = (_id, next) => next()
        release = deliver; entered()
      }
      const pending = undoFolderSort(sortReceipt(), withoutSuppression)
      await captured
      if (change === 'reorder') fixture.folders.dir = ['B', 'A', 'C']
      if (change === 'transfer') { fixture.folders.dir.pop(); fixture.folders.other.splice(1, 0, 'C') }
      if (change === 'insert') fixture.folders.dir.splice(1, 0, 'X')
      release()
      const result = await pending
      assert.deepEqual(fixture.folders.dir, change === 'reorder' ? ['B', 'A', 'C'] : change === 'transfer' ? ['A', 'B'] : ['C', 'X', 'A', 'B'])
      assert.deepEqual(fixture.folders.other, change === 'transfer' ? ['P', 'C', 'Q'] : ['P', 'Q'])
      if (change !== 'insert') assert.deepEqual(fixture.attempted, [])
      assert.equal(result.restoredFolderCount, Number(change === 'insert'))
      assert.equal(result.preservedFolderCount, Number(change === 'reorder'))
    } finally { fixture.dispose() }
  }
})

test('missing and wrong-ID native move receipts require observed before/after evidence for apply and undo', async () => {
  const original = ['C', 'A', 'B']
  const plan = planFolderSort([makeFolder('0', '', [makeFolder('dir', '目录', original.map(id => makeBookmark(id, id, 'https://qa.invalid/' + id)))])],
    'dir', { mode: 'title-asc', foldersFirst: true, recursive: false })
  for (const kind of ['absent', 'wrong']) for (const performed of [false, true]) for (const phase of ['apply', 'undo']) {
    const fixture = nativeSortFixture(phase === 'apply' ? original : ['A', 'B', 'C'])
    try {
      fixture.probe.apply = performed
      fixture.probe.reply = node => kind === 'absent' ? undefined : { ...node, id: 'unrelated' }
      if (phase === 'apply') {
        const result = await applyFolderSortPlan(plan, withoutSuppression)
        assert.equal(result.changedFolderCount, Number(performed))
        assert.equal(result.movedCount, fixture.applied.length)
        assert.equal(result.undoSnapshot.folders.length, Number(performed))
        if (performed) assert.deepEqual(result.undoSnapshot.folders[0].expectedOrderIds, ['A', 'B', 'C'])
        assert.equal(result.failedCount > 0, !performed)
        assert.deepEqual(fixture.folders.dir, performed ? ['A', 'B', 'C'] : original)
      } else {
        const result = await undoFolderSort(sortReceipt(), withoutSuppression)
        assert.equal(result.restoredFolderCount, Number(performed))
        assert.equal(result.restoredCount, fixture.applied.length)
        assert.equal(result.failedFolders.length, Number(!performed))
        assert.deepEqual(fixture.folders.dir, performed ? original : ['A', 'B', 'C'])
        if (!performed) {
          fixture.probe.apply = true
          await undoFolderSort({ folders: result.failedFolders }, withoutSuppression)
          assert.deepEqual(fixture.folders.dir, original)
        }
      }
      assert.equal(new Set(fixture.applied).size, fixture.applied.length)
    } finally { fixture.dispose() }
  }
})

test('a folder reorder during the final preflight invalidates even a captured reply with the same target index', async () => {
  const fixture = nativeSortFixture(['A', 'B', 'C'])
  try {
    let reads = 0
    let release!: () => void
    let entered!: () => void
    const captured = new Promise<void>(resolve => { entered = resolve })
    fixture.probe.read = (_folder, deliver) => {
      if (++reads === 2) { release = deliver; entered() } else deliver()
    }
    const pending = undoFolderSort(sortReceipt(), withoutSuppression)
    await captured
    assert.equal(fixture.reorderListeners.size, 1)
    fixture.folders.dir = ['B', 'A', 'C']
    for (const listener of fixture.reorderListeners) listener('dir')
    release()
    const result = await pending
    assert.equal(result.preservedFolderCount, 1)
    assert.deepEqual(fixture.folders.dir, ['B', 'A', 'C'])
    assert.deepEqual(fixture.attempted, [])
    assert.equal(fixture.reorderListeners.size, 0)
  } finally { fixture.dispose() }
})

test('a verified last move followed by a further manual order is not reported as a restored directory', async () => {
  const fixture = nativeSortFixture(['A', 'B', 'C'])
  try {
    fixture.probe.reply = node => {
      fixture.probe.read = (_id, deliver) => {
        fixture.probe.read = (_folder, next) => next()
        fixture.folders.dir = ['B', 'A', 'C']
        deliver()
      }
      return node
    }
    const result = await undoFolderSort(sortReceipt(), withoutSuppression)
    assert.deepEqual(fixture.applied, ['C'])
    assert.deepEqual(fixture.folders.dir, ['B', 'A', 'C'])
    assert.equal(result.restoredFolderCount, 0)
    assert.equal(result.preservedFolderCount, 1)
  } finally { fixture.dispose() }
})

test('when a malformed reply and its readback both fail, retries verify the uncertain step before moving', async () => {
  const original = ['D', 'C', 'B', 'A']
  const sorted = ['A', 'B', 'C', 'D']
  const plan = planFolderSort([makeFolder('0', '', [makeFolder('dir', '目录', original.map(id => makeBookmark(id, id, 'https://qa.invalid/' + id)))])],
    'dir', { mode: 'title-asc', foldersFirst: true, recursive: false })
  for (const phase of ['apply', 'undo']) for (const performed of [false, true]) {
    const fixture = nativeSortFixture(phase === 'apply' ? original : sorted)
    try {
      fixture.probe.apply = performed
      fixture.probe.reply = () => {
        fixture.probe.reply = node => node
        fixture.probe.read = () => {
          fixture.probe.read = (_folder, deliver) => deliver()
          throw new Error('verification temporarily unavailable')
        }
        return undefined
      }
      if (phase === 'undo') {
        const first = await undoFolderSort(sortReceipt(original), withoutSuppression)
        assert.equal(first.restoredCount, 0)
        assert.equal(first.restoredFolderCount, 0)
        assert.equal(first.failedCount, 1)
        assert.deepEqual(first.failedFolders[0].expectedOrderIds, sorted)
        assert.deepEqual(first.failedFolders[0].unconfirmedOrderIds, ['D', 'A', 'B', 'C'])
        fixture.probe.apply = true
        const retry = await undoFolderSort({ folders: first.failedFolders }, withoutSuppression)
        assert.equal(retry.failedCount, 0)
        assert.deepEqual(fixture.applied, ['D', 'C', 'B'])
        assert.equal(fixture.attempted.filter(id => id === 'D').length, performed ? 1 : 2)
      } else {
        const first = await applyFolderSortPlan(plan, withoutSuppression)
        assert.equal(first.movedCount, 0)
        assert.equal(first.changedFolderCount, 0)
        assert.equal(first.failedCount, 1)
        assert.deepEqual(first.undoSnapshot.folders[0].expectedOrderIds, original)
        assert.deepEqual(first.undoSnapshot.folders[0].unconfirmedOrderIds, ['A', 'D', 'C', 'B'])
        fixture.probe.apply = true
        const undo = await undoFolderSort(first.undoSnapshot, withoutSuppression)
        assert.equal(undo.restoredFolderCount, Number(performed))
        if (!performed) assert.deepEqual(fixture.attempted, ['A'])
      }
      assert.deepEqual(fixture.folders.dir, original)
    } finally { fixture.dispose() }
  }
})

function interruptMove(fixture: ReturnType<typeof nativeSortFixture>, failedReads = 1) {
  fixture.probe.reply = () => {
    fixture.probe.reply = node => node
    fixture.probe.read = (_folder, deliver) => {
      if (failedReads-- > 0) throw new Error('unavailable verification')
      deliver()
    }
    return undefined
  }
}

function planNativeSort(ids: string[]) {
  return planFolderSort([makeFolder('0', '', [makeFolder('dir', '目录', ids.map(id => makeBookmark(id, id, 'https://qa.invalid/' + id)))])],
    'dir', { mode: 'title-asc', foldersFirst: true, recursive: false })
}

test('a manual move after a missed sort cannot become proof that the extension performed it', async () => {
  const fixture = nativeSortFixture(['C', 'A', 'B'])
  try {
    fixture.probe.apply = false
    interruptMove(fixture)
    const first = await applyFolderSortPlan(planNativeSort(['C', 'A', 'B']), withoutSuppression)
    assert.equal(first.movedCount, 0)
    assert.deepEqual(fixture.folders.dir, ['C', 'A', 'B'])
    fixture.folders.dir = ['A', 'C', 'B']
    fixture.notifyMove('A', 1, 0)
    fixture.probe.apply = true
    const retry = await undoFolderSort(first.undoSnapshot, withoutSuppression)
    assert.deepEqual(fixture.attempted, ['A'])
    assert.deepEqual(fixture.folders.dir, ['A', 'C', 'B'])
    assert.equal(retry.preservedFolderCount, 1)
    assert.equal(fixture.moveListeners.size, 0)
  } finally { fixture.dispose() }
})

test('an explicitly moved newcomer keeps its chosen slot without consuming the remaining undo', async () => {
  for (const sendEvent of [false, true]) {
    const fixture = nativeSortFixture(['A', 'B', 'C', 'D', 'X'])
    try {
      interruptMove(fixture)
      const first = await undoFolderSort(sortReceipt(['D', 'C', 'B', 'A']), withoutSuppression)
      assert.deepEqual(fixture.folders.dir, ['D', 'A', 'B', 'C', 'X'])
      fixture.folders.dir = ['X', 'D', 'A', 'B', 'C']
      if (sendEvent) fixture.notifyMove('X', 4, 0)
      const retry = await undoFolderSort({ folders: first.failedFolders }, withoutSuppression)
      assert.deepEqual(fixture.folders.dir, ['X', 'D', 'C', 'B', 'A'])
      assert.deepEqual(fixture.applied, ['D', 'C', 'B'])
      assert.equal(retry.restoredFolderCount, 1)
      assert.equal(fixture.moveListeners.size, 0)
    } finally { fixture.dispose() }
  }
})

test('identical histories with no in-operation evidence remain untouched for both real and manual moves', async () => {
  for (const performed of [true, false]) for (const sendEvent of [true, false]) {
    const fixture = nativeSortFixture(['C', 'A', 'B'])
    try {
      fixture.probe.apply = performed
      interruptMove(fixture, 2)
      const first = await applyFolderSortPlan(planNativeSort(['C', 'A', 'B']), withoutSuppression)
      fixture.probe.read = (_id, deliver) => deliver()
      fixture.probe.apply = true
      fixture.folders.dir = ['A', 'C', 'B']
      if (sendEvent) fixture.notifyMove('A', 1, 0)
      const retry = await undoFolderSort(first.undoSnapshot, withoutSuppression)
      assert.deepEqual(fixture.attempted, ['A'])
      assert.deepEqual(fixture.folders.dir, ['A', 'C', 'B'])
      assert.equal(retry.unattributedFolderCount, 1)
      assert.deepEqual(retry.failedFolders, [])
      assert.equal(fixture.moveListeners.size, 0)
    } finally { fixture.dispose() }
  }
})

test('only one late matching event can corroborate an independently evidenced move; later edits remain the user’s', async () => {
  for (const kind of ['once', 'twice', 'original-edited-back', 'transferred']) {
    const fixture = nativeSortFixture(['A', 'B', 'C', 'D', 'X'])
    try {
      interruptMove(fixture)
      const first = await undoFolderSort(sortReceipt(['D', 'C', 'B', 'A']), withoutSuppression)
      assert.equal(fixture.moveListeners.size, 1)
      fixture.notifyMove('D', 3, 0)
      if (kind === 'twice') fixture.notifyMove('D', 3, 0)
      if (kind === 'original-edited-back') { fixture.notifyMove('B', 2, 1); fixture.notifyMove('B', 1, 2) }
      if (kind === 'transferred') {
        fixture.folders.dir.splice(1, 1); fixture.folders.other.splice(1, 0, 'A')
        fixture.notifyMove('A', 1, 1, 'dir', 'other')
      }
      const result = await undoFolderSort({ folders: first.failedFolders }, withoutSuppression)
      if (kind === 'twice' || kind === 'original-edited-back') {
        assert.deepEqual(fixture.applied, ['D'])
        assert.deepEqual(fixture.folders.dir, ['D', 'A', 'B', 'C', 'X'])
        assert.equal(kind === 'twice' ? result.unattributedFolderCount : result.preservedFolderCount, 1)
      } else {
        assert.deepEqual(fixture.applied, kind === 'once' ? ['D', 'C', 'B'] : ['D', 'C'])
        assert.deepEqual(fixture.folders.dir, kind === 'once' ? ['D', 'C', 'B', 'A', 'X'] : ['D', 'C', 'B', 'X'])
        assert.equal(result.restoredFolderCount, 1)
      }
      assert.equal(fixture.moveListeners.size, 0)
      assert.equal(fixture.reorderListeners.size, 0)
    } finally { fixture.dispose() }
  }
})

test('only unfinished folders keep evidence; replacement, aborted delivery and stale event callbacks release it', async () => {
  const fixture = nativeSortFixture(['C', 'A', 'B'])
  try {
    const plan = planNativeSort(['C', 'A', 'B'])
    fixture.probe.apply = false
    interruptMove(fixture)
    const first = await applyFolderSortPlan(plan, withoutSuppression)
    const stale = [...fixture.moveListeners]
    assert.equal(stale.length, 1)
    interruptMove(fixture)
    const second = await applyFolderSortPlan(plan, withoutSuppression)
    assert.equal(fixture.moveListeners.size, 2)
    releaseFolderSortUndoSnapshot(first.undoSnapshot, second.undoSnapshot)
    assert.equal(fixture.moveListeners.size, 1)
    for (const notify of stale) notify('A', { oldParentId: 'dir', parentId: 'dir', oldIndex: 1, index: 0 })
    const pair = { folders: [...second.undoSnapshot.folders, { folderId: 'other', folderTitle: '其他', originalOrderIds: ['Q', 'P'], expectedOrderIds: ['P', 'Q'] }] }
    fixture.probe.read = (id, deliver) => { if (id === 'dir') throw new Error('temporarily unreadable'); deliver() }
    fixture.probe.apply = true
    const partial = await undoFolderSort(pair, withoutSuppression)
    assert.equal(partial.restoredFolderCount, 1)
    assert.deepEqual(partial.failedFolders.map(record => record.folderId), ['dir'])
    assert.equal(fixture.moveListeners.size, 1)
    fixture.probe.read = (_id, deliver) => deliver()
    const retry = await undoFolderSort({ folders: partial.failedFolders }, withoutSuppression)
    assert.equal(retry.unattributedFolderCount + retry.preservedFolderCount + retry.restoredFolderCount, 0)
    assert.equal(fixture.moveListeners.size, 0)
    releaseFolderSortUndoSnapshot(first.undoSnapshot)
    releaseFolderSortUndoSnapshot(second.undoSnapshot)
    let release!: () => void
    let entered!: () => void
    const waiting = new Promise<void>(resolve => { entered = resolve })
    const controller = new AbortController()
    fixture.probe.reply = () => {
      fixture.probe.read = (_id, deliver) => { release = deliver; entered() }
      return undefined
    }
    const pending = applyFolderSortPlan(plan, { ...withoutSuppression, signal: controller.signal })
    await waiting
    controller.abort()
    assert.equal(fixture.moveListeners.size, 0)
    release()
    const late = await pending
    releaseFolderSortUndoSnapshot(late.undoSnapshot)
    assert.equal(fixture.moveListeners.size, 0)
    assert.equal(fixture.reorderListeners.size, 0)
  } finally { fixture.dispose() }
})

test('a bulk sibling notice does not turn the indirect shift of a second newcomer into a new chosen slot', async () => {
  for (const compatible of [true, false]) {
    const fixture = nativeSortFixture(['A', 'X', 'Y', 'B', 'C'])
    try {
      interruptMove(fixture)
      const first = await undoFolderSort(sortReceipt(), withoutSuppression)
      assert.deepEqual(fixture.folders.dir, ['C', 'A', 'X', 'Y', 'B'])
      fixture.folders.dir = compatible ? ['C', 'A', 'Y', 'B', 'X'] : ['C', 'A', 'Y', 'X', 'B']
      if (compatible) fixture.notifyMove('X', 2, 4)
      else fixture.notifyMove('Y', 3, 2)
      for (const listener of fixture.reorderListeners) listener('dir', { childIds: [...fixture.folders.dir] })
      const retry = await undoFolderSort({ folders: first.failedFolders }, withoutSuppression)
      assert.deepEqual(fixture.folders.dir, compatible ? ['C', 'Y', 'A', 'B', 'X'] : ['C', 'A', 'Y', 'X', 'B'])
      assert.deepEqual(fixture.applied, compatible ? ['C', 'A'] : ['C'])
      assert.equal(retry.unattributedFolderCount, Number(!compatible))
      assert.equal(fixture.moveListeners.size, 0)
    } finally { fixture.dispose() }
  }
})

function holdPostMoveRead(fixture: ReturnType<typeof nativeSortFixture>, subject: string, window: 'first' | 'fallback' | 'third', valid = false) {
  let resume!: () => void
  let entered!: () => void
  const captured = new Promise<void>(resolve => { entered = resolve })
  fixture.probe.reply = node => {
    if (node.id !== subject) return node
    let reads = 0
    fixture.probe.read = (folder, deliver) => {
      reads++
      if (window === 'fallback' && reads === 1) throw new Error('temporary post-move read failure')
      if (window === 'third' && reads < 3) {
        for (const notify of fixture.reorderListeners) notify(folder, { childIds: [...fixture.folders[folder]] })
        deliver(); return
      }
      fixture.probe.read = (_folder, next) => next()
      resume = deliver; entered()
    }
    return valid ? node : undefined
  }
  return { captured, release: () => resume() }
}

test('a drag after native rejection or missing receipt cannot be credited by a later read of the predicted order', async () => {
  for (const kind of ['rejected', 'missing', 'real-but-late']) {
    for (const window of ['first', 'fallback', 'third'] as const) {
      const fixture = nativeSortFixture(['B', 'A'])
      try {
        if (kind === 'rejected') fixture.probe.rejectId = 'A'
        if (kind === 'missing') fixture.probe.skipId = 'A'
        const gate = holdPostMoveRead(fixture, 'A', window)
        const pending = applyFolderSortPlan(planNativeSort(['B', 'A']), withoutSuppression)
        await gate.captured
        if (kind !== 'real-but-late') fixture.folders.dir = ['A', 'B']
        fixture.notifyMove('A', 1, 0)
        gate.release()
        const result = await pending
        assert.equal(result.movedCount, 0, kind + '/' + window)
        assert.equal(result.changedFolderCount, 0)
        assert.equal(result.undoSnapshot.folders.length, 0)
        assert.ok(result.failedCount || result.unattributedFolderCount)
        await undoFolderSort(result.undoSnapshot, withoutSuppression)
        assert.deepEqual(fixture.attempted, ['A'])
        assert.deepEqual(fixture.folders.dir, ['A', 'B'])
        assert.equal(fixture.moveListeners.size, 0)
      } finally { fixture.dispose() }
    }
  }
})

test('the native callback closes the in-flight window before the Promise continuation runs', async () => {
  for (const kind of ['missing', 'negative-no-event']) {
    const fixture = nativeSortFixture(['B', 'A'])
    try {
      fixture.probe.apply = false
      if (kind === 'negative-no-event') fixture.probe.rejectId = 'A'
      fixture.probe.reply = () => undefined
      fixture.probe.afterCallback = id => {
        fixture.folders.dir = ['A', 'B']
        if (kind === 'missing') fixture.notifyMove(id, 1, 0)
      }
      const result = await applyFolderSortPlan(planNativeSort(['B', 'A']), withoutSuppression)
      assert.equal(result.movedCount, 0)
      assert.deepEqual(result.undoSnapshot.folders, [])
      assert.deepEqual(fixture.applied, [])
    } finally { fixture.dispose() }
  }
})

test('a rejected or unattributable later step never erases or extends the confirmed prefix', async () => {
  for (const phase of ['apply', 'undo']) for (const kind of ['rejected', 'missing']) {
    const fixture = nativeSortFixture(phase === 'apply' ? ['C', 'B', 'A'] : ['A', 'B', 'C', 'D'])
    try {
      const subject = phase === 'apply' ? 'B' : 'C'
      if (kind === 'rejected') fixture.probe.rejectId = subject; else fixture.probe.skipId = subject
      const gate = holdPostMoveRead(fixture, subject, 'first')
      if (phase === 'apply') {
        const pending = applyFolderSortPlan(planNativeSort(['C', 'B', 'A']), withoutSuppression)
        await gate.captured
        assert.deepEqual(fixture.folders.dir, ['A', 'C', 'B'])
        fixture.folders.dir = ['A', 'B', 'C']; fixture.notifyMove('B', 2, 1); gate.release()
        const partial = await pending
        assert.equal(partial.movedCount, 1)
        assert.deepEqual(partial.undoSnapshot.folders[0].expectedOrderIds, ['A', 'C', 'B'])
        await undoFolderSort(partial.undoSnapshot, withoutSuppression)
        assert.deepEqual(fixture.attempted, ['A', 'B'])
        assert.deepEqual(fixture.folders.dir, ['A', 'B', 'C'])
      } else {
        const pending = undoFolderSort(sortReceipt(['D', 'C', 'B', 'A']), withoutSuppression)
        await gate.captured
        assert.deepEqual(fixture.folders.dir, ['D', 'A', 'B', 'C'])
        fixture.folders.dir = ['D', 'C', 'A', 'B']; fixture.notifyMove('C', 3, 1); gate.release()
        const partial = await pending
        assert.equal(partial.restoredCount, 1)
        assert.equal(partial.restoredFolderCount, 0)
        assert.deepEqual(partial.failedFolders, [])
        assert.deepEqual(fixture.attempted, ['D', 'C'])
        assert.deepEqual(fixture.folders.dir, ['D', 'C', 'A', 'B'])
      }
      assert.equal(fixture.moveListeners.size, 0)
    } finally { fixture.dispose() }
  }
})

test('an unavailable change channel cannot certify a missing move receipt; a transport exception is not a native denial', async () => {
  for (const kind of ['coverage-gap', 'opaque-error', 'wrapped-boundary', 'valid-late']) {
    const fixture = nativeSortFixture(['B', 'A'])
    try {
      if (kind === 'coverage-gap') Reflect.deleteProperty(chrome.bookmarks, 'onMoved')
      if (kind === 'opaque-error') fixture.probe.reply = () => { throw new Error('reply transport unavailable after dispatch') }
      else if (kind !== 'valid-late') fixture.probe.reply = () => undefined
      if (kind === 'wrapped-boundary' || kind === 'valid-late') fixture.probe.afterCallback = id => fixture.notifyMove(id, 1, 0)
      const result = await applyFolderSortPlan(planNativeSort(['B', 'A']), kind === 'wrapped-boundary' ? {
        ...withoutSuppression, moveBookmark: (id, _parent, index) => new Promise(resolve => chrome.bookmarks.move(id, { index }, resolve))
      } : withoutSuppression)
      const evidenced = kind === 'opaque-error' || kind === 'valid-late'
      assert.equal(result.movedCount, Number(evidenced), kind)
      assert.equal(result.unattributedFolderCount, Number(!evidenced))
      assert.equal(result.undoSnapshot.folders.length, Number(evidenced))
      assert.deepEqual(fixture.applied, ['A'])
      releaseFolderSortUndoSnapshot(result.undoSnapshot)
    } finally { fixture.dispose() }
  }
})

test('the bridge distinguishes a known unsent call from a transport exception', async () => {
  const fixture = nativeSortFixture(['B', 'A'])
  try {
    const outcomes: string[] = []
    fixture.probe.reply = () => { throw new Error('transport failed after applying') }
    await assert.rejects(moveThroughNativeBridge('A', undefined, 0, receipt => outcomes.push(receipt.kind)))
    Reflect.deleteProperty(chrome.bookmarks, 'move')
    await assert.rejects(moveThroughNativeBridge('B', undefined, 0, receipt => outcomes.push(receipt.kind)))
    assert.deepEqual(outcomes, ['unknown', 'rejected'])
    assert.deepEqual(fixture.attempted, ['A'])
  } finally { fixture.dispose() }
})

function holdNativeReply(fixture: ReturnType<typeof nativeSortFixture>, id: string) {
  let resume!: () => void
  let entered!: () => void
  const captured = new Promise<void>(resolve => { entered = resolve })
  fixture.probe.beforeCallback = (subject, deliver) => {
    if (subject !== id) { deliver(); return }
    fixture.probe.beforeCallback = (_id, next) => next()
    resume = deliver; entered()
  }
  return { captured, release: () => resume() }
}

test('the same in-flight move notice followed by the same bad receipt cannot authorize either history', async () => {
  for (const performed of [false, true]) for (const kind of ['absent', 'wrong', 'valid']) {
    if (!performed && kind === 'valid') continue
    const fixture = nativeSortFixture(['B', 'A'])
    try {
      fixture.probe.apply = performed
      fixture.probe.reply = node => kind === 'valid' ? node : kind === 'absent' ? undefined : { id: 'wrong', title: 'A', parentId: 'dir', index: 0, syncing: false }
      const gate = holdNativeReply(fixture, 'A')
      const pending = applyFolderSortPlan(planNativeSort(['B', 'A']), withoutSuppression)
      await gate.captured
      assert.deepEqual(fixture.folders.dir, performed ? ['A', 'B'] : ['B', 'A'])
      if (!performed) fixture.folders.dir = ['A', 'B']
      fixture.notifyMove('A', 1, 0)
      gate.release()
      const result = await pending
      assert.equal(result.movedCount, Number(kind === 'valid'), kind)
      assert.equal(result.changedFolderCount, Number(kind === 'valid'))
      assert.equal(result.unattributedFolderCount, Number(kind !== 'valid'))
      assert.equal(result.undoSnapshot.folders.length, Number(kind === 'valid'))
      fixture.probe.reply = node => node
      fixture.probe.apply = true
      await undoFolderSort(result.undoSnapshot, withoutSuppression)
      assert.deepEqual(fixture.attempted, kind === 'valid' ? ['A', 'B'] : ['A'])
      assert.deepEqual(fixture.folders.dir, kind === 'valid' ? ['B', 'A'] : ['A', 'B'])
    } finally { fixture.dispose() }
  }
})

test('in-flight ambiguity affects only the current step, not a confirmed prefix or another folder', async () => {
  for (const phase of ['apply', 'undo']) for (const performed of [true, false]) {
    const fixture = nativeSortFixture(phase === 'apply' ? ['C', 'B', 'A'] : ['A', 'B', 'C', 'D'])
    try {
      const target = phase === 'apply' ? 'B' : 'C'
      fixture.probe.reply = node => node.id === target ? undefined : node
      if (!performed) fixture.probe.skipId = target
      const gate = holdNativeReply(fixture, target)
      if (phase === 'apply') {
        const pending = applyFolderSortPlan(planNativeSort(['C', 'B', 'A']), withoutSuppression)
        await gate.captured
        fixture.folders.dir = ['A', 'B', 'C']; fixture.notifyMove('B', 2, 1); gate.release()
        const result = await pending
        assert.equal(result.movedCount, 1)
        assert.equal(result.unattributedFolderCount, 1)
        assert.deepEqual(result.undoSnapshot.folders[0].expectedOrderIds, ['A', 'C', 'B'])
        await undoFolderSort(result.undoSnapshot, withoutSuppression)
        assert.deepEqual(fixture.attempted, ['A', 'B'])
        assert.deepEqual(fixture.folders.dir, ['A', 'B', 'C'])
      } else {
        const folders = [...sortReceipt(['D', 'C', 'B', 'A']).folders, { folderId: 'other', folderTitle: '另一目录',
          originalOrderIds: ['Q', 'P'], expectedOrderIds: ['P', 'Q'] }]
        const pending = undoFolderSort({ folders }, withoutSuppression)
        await gate.captured
        fixture.folders.dir = ['D', 'C', 'A', 'B']; fixture.notifyMove('C', 3, 1); gate.release()
        const result = await pending
        assert.equal(result.restoredCount, 2)
        assert.equal(result.restoredFolderCount, 1)
        assert.equal(result.unattributedFolderCount, 1)
        assert.deepEqual(result.failedFolders, [])
        assert.deepEqual(fixture.attempted, ['D', 'C', 'Q'])
        assert.deepEqual(fixture.folders.dir, ['D', 'C', 'A', 'B'])
        assert.deepEqual(fixture.folders.other, ['Q', 'P'])
      }
      assert.equal(fixture.moveListeners.size, 0)
    } finally { fixture.dispose() }
  }
})

test('directory takeover revokes the old receipt before a failed read without spending unrelated receipts', async () => {
  const fixture = nativeSortFixture(['B', 'A'])
  try {
    fixture.folders.other = ['Q', 'P']
    const plan = planFolderSort([makeFolder('0', '', Object.entries(fixture.folders).map(([folder, ids]) =>
      makeFolder(folder, folder, ids.map(id => makeBookmark(id, id, 'https://qa.invalid/' + id)))))], 'all',
    { mode: 'title-asc', foldersFirst: true, recursive: true })
    const one = (id: string) => ({ ...plan, folders: plan.folders.filter(folder => folder.folderId === id) })
    fixture.probe.apply = false
    interruptMove(fixture)
    const first = await applyFolderSortPlan(one('dir'), withoutSuppression)
    interruptMove(fixture)
    const second = await applyFolderSortPlan(one('other'), withoutSuppression)
    const old = reconcileFolderSortUndoSnapshot(first.undoSnapshot, new Set(['other']), second.undoSnapshot)!
    assert.equal(fixture.moveListeners.size, 2)
    const entered = new Set<string>()
    const options = { onApplyFolderStart: (id: string) => { entered.add(id) } }
    await assert.rejects(applyFolderSortPlan(plan, { ...options, runWithSuppression: async () => { throw new Error('not started') } }))
    assert.equal(reconcileFolderSortUndoSnapshot(old, entered, null), old)
    assert.equal(entered.size, 0)

    fixture.probe.read = folder => {
      assert.ok(entered.has(folder), 'admission must precede the very first read')
      throw new Error('directory read failed')
    }
    const failed = await applyFolderSortPlan(one('dir'), { ...options, ...withoutSuppression })
    assert.deepEqual([...entered], ['dir'])
    assert.equal(failed.failedCount, 1)
    const next = reconcileFolderSortUndoSnapshot(old, entered, failed.undoSnapshot)!
    releaseFolderSortUndoSnapshot(old, next)
    assert.deepEqual(next.folders, second.undoSnapshot.folders)
    assert.equal(next.folders[0], second.undoSnapshot.folders[0])
    assert.equal(fixture.moveListeners.size, 1)
    releaseFolderSortUndoSnapshot(next)
    assert.equal(fixture.moveListeners.size, 0)

    entered.clear()
    const controller = new AbortController()
    fixture.probe.read = (_folder, deliver) => { controller.abort(); deliver() }
    await applyFolderSortPlan(plan, { ...withoutSuppression, ...options, signal: controller.signal })
    assert.deepEqual([...entered], [plan.folders[0].folderId])
    assert.equal(fixture.reorderListeners.size, 0)
  } finally { fixture.dispose() }
})

test('reconciliation has one record per admitted directory and never re-enables a protected prefix', () => {
  const first = sortReceipt().folders[0]
  const untouched = { ...first, folderId: 'other' }
  const old = { folders: [first, untouched] }
  const fresh = { ...first, expectedOrderIds: ['A', 'C', 'B'] }
  const entered = new Set(['dir'])
  assert.deepEqual(reconcileFolderSortUndoSnapshot(old, entered, null)?.folders, [untouched])
  assert.deepEqual(reconcileFolderSortUndoSnapshot(old, entered, { folders: [fresh, fresh] })?.folders, [untouched, fresh])
  for (const protectedReason of ['preserved', 'unattributed'] as const) {
    assert.deepEqual(reconcileFolderSortUndoSnapshot(old, entered, { folders: [{ ...fresh, protectedReason }] })?.folders, [untouched])
  }
  assert.equal(reconcileFolderSortUndoSnapshot({ folders: [first] }, entered, null), null)
})

test('extractNormalizedDomain strips www, lowercases host, and returns empty for non-http', () => {
  assert.equal(extractNormalizedDomain('https://WWW.GitHub.com/openai'), 'github.com')
  assert.equal(extractNormalizedDomain('http://docs.example.org/guide'), 'docs.example.org')
  assert.equal(extractNormalizedDomain('chrome://extensions'), '')
  assert.equal(extractNormalizedDomain('javascript:void(0)'), '')
  assert.equal(extractNormalizedDomain('file:///tmp/test.html'), '')
  assert.equal(extractNormalizedDomain('not-a-url'), '')
  assert.equal(extractNormalizedDomain(undefined), '')
})

test('title-asc and title-desc sort Chinese Pinyin and natural numbers accurately', () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('b10', '第10章 架构', 'https://example.com/10'),
        makeBookmark('b-zhihu', '知乎', 'https://zhihu.com'),
        makeBookmark('b2', '第2章 基础', 'https://example.com/2'),
        makeBookmark('b-ali', '阿里', 'https://alibaba.com'),
        makeBookmark('b-baidu', '百度', 'https://baidu.com'),
        makeBookmark('b1', '第1章 引言', 'https://example.com/1')
      ])
    ])
  ]

  const ascPlan = planFolderSort(tree, '1', {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: false
  })
  assert.equal(ascPlan.changedFolderCount, 1)
  assert.deepEqual(ascPlan.folders[0].targetOrderIds, [
    'b-ali',
    'b-baidu',
    'b1',
    'b2',
    'b10',
    'b-zhihu'
  ])

  const descPlan = planFolderSort(tree, '1', {
    mode: 'title-desc',
    foldersFirst: true,
    recursive: false
  })
  assert.equal(descPlan.changedFolderCount, 1)
  assert.deepEqual(descPlan.folders[0].targetOrderIds, [
    'b-zhihu',
    'b10',
    'b2',
    'b1',
    'b-baidu',
    'b-ali'
  ])
})

test('domain-asc groups by normalized domain, tie-breaks by title, and handles foldersFirst', () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('bm-z-github', 'Zeta Repo', 'https://www.github.com/zeta'),
        makeFolder('sub-b', '文档'),
        makeBookmark('bm-chrome', '扩展管理', 'chrome://extensions'),
        makeBookmark('bm-a-github', 'Alpha Repo', 'https://GITHUB.com/alpha'),
        makeBookmark('bm-apple', 'Apple', 'https://www.apple.com'),
        makeFolder('sub-a', '工具')
      ])
    ])
  ]

  const foldersFirstPlan = planFolderSort(tree, '1', {
    mode: 'domain-asc',
    foldersFirst: true,
    recursive: false
  })
  assert.equal(foldersFirstPlan.changedFolderCount, 1)
  assert.deepEqual(foldersFirstPlan.folders[0].targetOrderIds, [
    'sub-a',
    'sub-b',
    'bm-apple',
    'bm-a-github',
    'bm-z-github',
    'bm-chrome'
  ])

  const mixedPlan = planFolderSort(tree, '1', {
    mode: 'domain-asc',
    foldersFirst: false,
    recursive: false
  })
  assert.equal(mixedPlan.changedFolderCount, 1)
  assert.deepEqual(mixedPlan.folders[0].targetOrderIds, [
    'bm-apple',
    'bm-a-github',
    'bm-z-github',
    'sub-a',
    'bm-chrome',
    'sub-b'
  ])
})

test('skips unmodifiable managed folders, sorts untitled bookmarks by URL, and returns failedFolders on undo failure', async () => {
  const managedFolder: chrome.bookmarks.BookmarkTreeNode = {
    id: '99',
    title: 'Managed Bookmarks',
    syncing: false,
    unmodifiable: 'managed',
    children: [
      makeBookmark('m-b', 'Zeta', 'https://z.example.com'),
      makeBookmark('m-a', 'Alpha', 'https://a.example.com')
    ]
  }
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('bm-z', '', 'https://zeta.example.com'),
        makeBookmark('bm-m', 'Middle', 'https://middle.example.com'),
        makeBookmark('bm-a', '', 'https://alpha.example.com')
      ]),
      managedFolder
    ])
  ]

  const listed = listSortableFolders(tree)
  assert.equal(listed.some((item) => item.folderId === '99'), false)

  const plan = planFolderSort(tree, 'all', {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: true
  })
  assert.equal(plan.folders.length, 1)
  assert.equal(plan.folders[0].folderId, '1')
  assert.deepEqual(plan.folders[0].targetOrderIds, ['bm-a', 'bm-z', 'bm-m'])

  const failedUndo = await undoFolderSort(
    {
      folders: [{ folderId: '1', folderTitle: '书签栏', originalOrderIds: ['bm-z', 'bm-m', 'bm-a'],
        expectedOrderIds: ['bm-a', 'bm-z', 'bm-m'] }]
    },
    {
      getChildren: async () => {
        throw new Error('temporary read failure')
      },
      suppressAutoMutations: false
    }
  )
  assert.equal(failedUndo.failedCount, 1)
  assert.equal(failedUndo.failedFolders?.length, 1)
  assert.equal(failedUndo.failedFolders?.[0].folderId, '1')
})

test('date-desc and date-asc compare dateAdded with title and original index tie-breaks', () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('bm-old', 'Beta Old', 'https://example.com/old', 1000),
        makeBookmark('bm-tie-b', 'Same Date B', 'https://example.com/tb', 2000),
        makeBookmark('bm-missing', 'No Date', 'https://example.com/nodate'),
        makeBookmark('bm-new', 'Newest', 'https://example.com/new', 3000),
        makeBookmark('bm-tie-a', 'Same Date A', 'https://example.com/ta', 2000),
        makeFolder('sub-mid', 'Subfolder', [], 2500)
      ])
    ])
  ]

  const descFoldersFirst = planFolderSort(tree, '1', {
    mode: 'date-desc',
    foldersFirst: true,
    recursive: false
  })
  assert.deepEqual(descFoldersFirst.folders[0].targetOrderIds, [
    'sub-mid',
    'bm-new',
    'bm-tie-a',
    'bm-tie-b',
    'bm-old',
    'bm-missing'
  ])

  const descMixed = planFolderSort(tree, '1', {
    mode: 'date-desc',
    foldersFirst: false,
    recursive: false
  })
  assert.deepEqual(descMixed.folders[0].targetOrderIds, [
    'bm-new',
    'sub-mid',
    'bm-tie-a',
    'bm-tie-b',
    'bm-old',
    'bm-missing'
  ])

  const ascMixed = planFolderSort(tree, '1', {
    mode: 'date-asc',
    foldersFirst: false,
    recursive: false
  })
  assert.deepEqual(ascMixed.folders[0].targetOrderIds, [
    'bm-missing',
    'bm-old',
    'bm-tie-a',
    'bm-tie-b',
    'sub-mid',
    'bm-new'
  ])
})

test('foldersFirst true vs false works properly for title sorting', () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('bm-a', 'AAA Bookmark', 'https://a.example.com'),
        makeFolder('sub-z', 'ZZZ Folder'),
        makeBookmark('bm-m', 'MMM Bookmark', 'https://m.example.com'),
        makeFolder('sub-b', 'BBB Folder')
      ])
    ])
  ]

  const withFoldersFirst = planFolderSort(tree, '1', {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: false
  })
  assert.deepEqual(withFoldersFirst.folders[0].targetOrderIds, [
    'sub-b',
    'sub-z',
    'bm-a',
    'bm-m'
  ])

  const withoutFoldersFirst = planFolderSort(tree, '1', {
    mode: 'title-asc',
    foldersFirst: false,
    recursive: false
  })
  assert.deepEqual(withoutFoldersFirst.folders[0].targetOrderIds, [
    'bm-a',
    'sub-b',
    'bm-m',
    'sub-z'
  ])
})

test('recursive flag and targetFolderId all scan correctly while never sorting root 0', () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('b-bar-2', 'Zeta', 'https://z.example.com'),
        makeBookmark('b-bar-1', 'Alpha', 'https://a.example.com'),
        makeFolder('10', '技术', [
          makeBookmark('b-sub-2', 'Rust', 'https://rust-lang.org'),
          makeBookmark('b-sub-1', 'Go', 'https://go.dev')
        ])
      ]),
      makeFolder('2', '其他书签', [
        makeBookmark('b-other-2', 'Youtube', 'https://youtube.com'),
        makeBookmark('b-other-1', 'Bilibili', 'https://bilibili.com')
      ]),
      makeFolder('3', '移动设备书签', [
        makeBookmark('b-mob-1', 'Alpha', 'https://alpha.example.com'),
        makeBookmark('b-mob-2', 'Beta', 'https://beta.example.com')
      ])
    ])
  ]

  const rootContainerPlan = planFolderSort(tree, BOOKMARK_ROOT_CONTAINER_ID, {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: true
  })
  assert.equal(rootContainerPlan.totalFoldersScanned, 0)
  assert.equal(rootContainerPlan.changedFolderCount, 0)

  const allNonRecursive = planFolderSort(tree, ALL_FOLDERS_TARGET_ID, {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: false
  })
  assert.equal(allNonRecursive.totalFoldersScanned, 3)
  assert.equal(allNonRecursive.changedFolderCount, 2)
  assert.deepEqual(
    allNonRecursive.folders.map((folderPlan) => folderPlan.folderId),
    ['1', '2']
  )

  const allRecursive = planFolderSort(tree, ALL_FOLDERS_TARGET_ID, {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: true
  })
  assert.equal(allRecursive.totalFoldersScanned, 4)
  assert.equal(allRecursive.changedFolderCount, 3)
  assert.deepEqual(
    allRecursive.folders.map((folderPlan) => folderPlan.folderId),
    ['1', '10', '2']
  )
  assert.equal(allRecursive.folders[1].folderPath, '书签栏 / 技术')

  const singleNonRecursive = planFolderSort(tree, '1', {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: false
  })
  assert.equal(singleNonRecursive.totalFoldersScanned, 1)
  assert.deepEqual(
    singleNonRecursive.folders.map((folderPlan) => folderPlan.folderId),
    ['1']
  )

  const singleRecursive = planFolderSort(tree, '1', {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: true
  })
  assert.equal(singleRecursive.totalFoldersScanned, 2)
  assert.deepEqual(
    singleRecursive.folders.map((folderPlan) => folderPlan.folderId),
    ['1', '10']
  )
})

test('already-sorted folder produces no-op plan with changedFolderCount 0', () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeFolder('sub-1', '开发'),
        makeBookmark('b1', 'Alpha', 'https://a.example.com'),
        makeBookmark('b2', 'Beta', 'https://b.example.com'),
        makeBookmark('b3', 'Gamma', 'https://g.example.com')
      ])
    ])
  ]

  const plan = planFolderSort(tree, '1', {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: true
  })
  assert.equal(plan.totalFoldersScanned, 2)
  assert.equal(plan.changedFolderCount, 0)
  assert.equal(plan.movedItemCount, 0)
  assert.deepEqual(plan.folders, [])
})

test('planFolderSort and listSortableFolders guard against cycles and deep trees', () => {
  const folderA = makeFolder('cycle-a', 'Folder A', [
    makeBookmark('ca-2', 'Zeta', 'https://z.example.com'),
    makeBookmark('ca-1', 'Alpha', 'https://a.example.com')
  ])
  const folderB = makeFolder('cycle-b', 'Folder B', [folderA])
  folderA.children?.push(folderB)

  const cyclicTree = [makeFolder('0', '', [folderA])]
  const listedFolders = listSortableFolders(cyclicTree)
  assert.deepEqual(
    listedFolders.map((item) => item.folderId),
    ['cycle-a', 'cycle-b']
  )

  const cyclePlan = planFolderSort(cyclicTree, ALL_FOLDERS_TARGET_ID, {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: true
  })
  assert.equal(cyclePlan.totalFoldersScanned, 2)
  assert.equal(cyclePlan.changedFolderCount, 1)

  let deepestNode = makeFolder('deep-80', 'Deep 80', [
    makeBookmark('d2', 'Zeta', 'https://z.example.com'),
    makeBookmark('d1', 'Alpha', 'https://a.example.com')
  ])
  for (let depthIndex = 79; depthIndex >= 1; depthIndex -= 1) {
    deepestNode = makeFolder(`deep-${depthIndex}`, `Deep ${depthIndex}`, [deepestNode])
  }
  const deepTree = [makeFolder('0', '', [deepestNode])]
  const deepPlan = planFolderSort(deepTree, ALL_FOLDERS_TARGET_ID, {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: true
  })
  assert.ok(deepPlan.totalFoldersScanned <= 65)
})

test('applyFolderSortPlan achieves exact Chrome move order and undoFolderSort restores even after deletion', async () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '书签栏', [
        makeBookmark('id-d', 'Delta', 'https://delta.example.com'),
        makeBookmark('id-b', 'Beta', 'https://beta.example.com'),
        makeBookmark('id-e', 'Echo', 'https://echo.example.com'),
        makeBookmark('id-a', 'Alpha', 'https://alpha.example.com'),
        makeBookmark('id-c', 'Charlie', 'https://charlie.example.com')
      ]),
      makeFolder('2', '其他书签', [
        makeBookmark('id-1', 'Alpha', 'https://alpha.example.com'),
        makeBookmark('id-2', 'Beta', 'https://beta.example.com')
      ])
    ])
  ]

  const store = createSimulatedBookmarkStore(tree)
  const plan = planFolderSort(tree, ALL_FOLDERS_TARGET_ID, {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: true
  })
  assert.equal(plan.changedFolderCount, 1)
  assert.deepEqual(plan.folders[0].targetOrderIds, ['id-a', 'id-b', 'id-c', 'id-d', 'id-e'])

  const suppressionReasons: string[] = []
  const applyResult = await applyFolderSortPlan(plan, {
    getChildren: store.getChildren,
    moveBookmark: store.moveBookmark,
    runWithSuppression: async (operation, reason) => {
      suppressionReasons.push(reason)
      return await operation()
    }
  })

  assert.deepEqual(suppressionReasons, ['folder-sort-apply'])
  assert.equal(applyResult.failedCount, 0)
  assert.equal(applyResult.changedFolderCount, 1)
  assert.ok(applyResult.movedCount > 0)
  assert.deepEqual(store.getOrderIds('1'), ['id-a', 'id-b', 'id-c', 'id-d', 'id-e'])
  assert.deepEqual(store.getOrderIds('2'), ['id-1', 'id-2'])
  assert.equal(applyResult.undoSnapshot.folders.length, 1)
  assert.deepEqual(applyResult.undoSnapshot.folders[0].originalOrderIds, [
    'id-d',
    'id-b',
    'id-e',
    'id-a',
    'id-c'
  ])

  store.deleteChild('1', 'id-e')
  assert.deepEqual(store.getOrderIds('1'), ['id-a', 'id-b', 'id-c', 'id-d'])

  const undoResult = await undoFolderSort(applyResult.undoSnapshot, {
    getChildren: store.getChildren,
    moveBookmark: store.moveBookmark,
    suppressAutoMutations: false
  })

  assert.equal(undoResult.failedCount, 0)
  assert.ok(undoResult.restoredCount > 0)
  assert.deepEqual(store.getOrderIds('1'), ['id-d', 'id-b', 'id-a', 'id-c'])
})

test('applyFolderSortPlan only records actually modified folders and handles move failures', async () => {
  const tree = [
    makeFolder('0', '', [
      makeFolder('1', '正常目录', [
        makeBookmark('f1-b', 'Beta', 'https://b.example.com'),
        makeBookmark('f1-a', 'Alpha', 'https://a.example.com')
      ]),
      makeFolder('2', '失败目录', [
        makeBookmark('f2-b', 'Beta', 'https://b.example.com'),
        makeBookmark('f2-a', 'Alpha', 'https://a.example.com')
      ])
    ])
  ]

  const store = createSimulatedBookmarkStore(tree)
  const plan = planFolderSort(tree, ALL_FOLDERS_TARGET_ID, {
    mode: 'title-asc',
    foldersFirst: true,
    recursive: false
  })
  assert.equal(plan.changedFolderCount, 2)

  const applyResult = await applyFolderSortPlan(plan, {
    getChildren: store.getChildren,
    moveBookmark: async (bookmarkId, parentId, index) => {
      if (parentId === '2') {
        throw new Error('Permission denied')
      }
      return await store.moveBookmark(bookmarkId, parentId, index)
    },
    suppressAutoMutations: false
  })

  assert.equal(applyResult.changedFolderCount, 1)
  assert.equal(applyResult.movedCount, 1)
  assert.equal(applyResult.failedCount, 1)
  assert.deepEqual(store.getOrderIds('1'), ['f1-a', 'f1-b'])
  assert.deepEqual(store.getOrderIds('2'), ['f2-b', 'f2-a'])
  assert.deepEqual(
    applyResult.undoSnapshot.folders.map((record) => record.folderId),
    ['1']
  )
})
