let inFlightBookmarkTreePromise: Promise<chrome.bookmarks.BookmarkTreeNode[]> | null = null

function invalidateInFlightBookmarkTree(): void {
  inFlightBookmarkTreePromise = null
}

export function getFreshBookmarkTree(): Promise<chrome.bookmarks.BookmarkTreeNode[]> {
  return new Promise<chrome.bookmarks.BookmarkTreeNode[]>((resolve, reject) => {
    let settled = false
    const onResult = (tree: chrome.bookmarks.BookmarkTreeNode[]) => {
      if (settled) return
      settled = true
      const error = typeof chrome !== 'undefined' ? chrome.runtime?.lastError : undefined
      if (error) {
        reject(new Error(error.message))
        return
      }
      const root = Array.isArray(tree) && tree.length === 1 ? tree[0] : null
      if (!root || typeof root.id !== 'string' || !root.id.trim() || typeof root.title !== 'string' ||
          root.parentId !== undefined || root.url !== undefined || !Array.isArray(root.children)) {
        reject(new Error('书签树数据无效，请重新读取。'))
        return
      }
      resolve(tree)
    }
    const onError = (err: unknown) => {
      if (settled) return
      settled = true
      reject(err instanceof Error ? err : new Error(String(err || '读取书签目录失败')))
    }
    try {
      const maybePromise = chrome.bookmarks.getTree(onResult) as unknown as Promise<chrome.bookmarks.BookmarkTreeNode[]> | undefined
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(onResult, onError)
      }
    } catch (syncError) {
      onError(syncError)
    }
  })
}

export function getBookmarkTree(): Promise<chrome.bookmarks.BookmarkTreeNode[]> {
  if (inFlightBookmarkTreePromise) {
    return inFlightBookmarkTreePromise
  }

  const requestPromise = getFreshBookmarkTree().finally(() => {
    if (inFlightBookmarkTreePromise === requestPromise) {
      inFlightBookmarkTreePromise = null
    }
  })

  inFlightBookmarkTreePromise = requestPromise
  return requestPromise
}

export async function getFreshBookmarkSubtree(folderId: string): Promise<chrome.bookmarks.BookmarkTreeNode | null> {
  if (!chrome.bookmarks.getSubTree) {
    return findBookmarkNodeById(await getFreshBookmarkTree(), folderId)
  }
  const [folder] = await chrome.bookmarks.getSubTree(folderId)
  return folder?.id === folderId ? folder : null
}

export function checkBookmarkRevision(
  node: chrome.bookmarks.BookmarkTreeNode | null,
  expected: { title?: string; url?: string; parentId?: string }
): asserts node is chrome.bookmarks.BookmarkTreeNode {
  if (!node) throw new Error('要修改的书签或文件夹已不存在。')
  if ((expected.title !== undefined && node.title !== expected.title) ||
      (expected.url !== undefined && node.url !== expected.url) ||
      (expected.parentId !== undefined && node.parentId !== expected.parentId)) {
    throw new Error('内容或位置已在别处更改，已保留最新版本。')
  }
}

export async function getFolderForSortUndo(folderId: string, sortedIds: readonly string[]) {
  const folder = await getFreshBookmarkSubtree(folderId)
  if (!folder || folder.url) throw new Error('目标文件夹已不存在。')
  const bookmarks = folder.children?.filter(node => node.url) || []
  if (bookmarks.length !== sortedIds.length || bookmarks.some((node, index) => node.id !== sortedIds[index])) {
    throw new Error('文件夹内容或顺序已变化，已保留最新顺序。')
  }
  return folder
}

export function getBookmarkById(
  bookmarkId: string
): Promise<chrome.bookmarks.BookmarkTreeNode | null> {
  const normalizedBookmarkId = String(bookmarkId || '').trim()
  if (!normalizedBookmarkId) {
    return Promise.resolve(null)
  }

  return new Promise<chrome.bookmarks.BookmarkTreeNode | null>((resolve, reject) => {
    chrome.bookmarks.get(normalizedBookmarkId, (nodes) => {
      const error = chrome.runtime.lastError
      if (error) {
        reject(new Error(error.message))
        return
      }

      if (!Array.isArray(nodes) || nodes.length !== 1 || nodes[0]?.id !== normalizedBookmarkId) {
        reject(new Error('未收到对应书签的查询回执。'))
        return
      }
      resolve(nodes[0])
    })
  }).catch(async (lookupError) => {
    try {
      const tree = await getFreshBookmarkTree()
      return findBookmarkNodeById(tree, normalizedBookmarkId)
    } catch (treeError) {
      const lookupMessage = lookupError instanceof Error
        ? lookupError.message
        : '书签查询失败'
      const treeMessage = treeError instanceof Error
        ? treeError.message
        : '书签树查询失败'
      throw new Error(`无法确认书签是否存在：${lookupMessage}；${treeMessage}`)
    }
  })
}

function findBookmarkNodeById(
  roots: chrome.bookmarks.BookmarkTreeNode[],
  bookmarkId: string
): chrome.bookmarks.BookmarkTreeNode | null {
  const pending = [...roots]
  while (pending.length) {
    const node = pending.pop()
    if (!node) {
      continue
    }
    if (String(node.id) === bookmarkId) {
      return node
    }
    if (node.children?.length) {
      pending.push(...node.children)
    }
  }
  return null
}

export type BookmarkMoveDelivery = { kind: 'returned'; node?: chrome.bookmarks.BookmarkTreeNode | void } |
  { kind: 'rejected' | 'unknown' }

export function moveBookmark(
  bookmarkId: string,
  parentId: string | undefined,
  index?: number,
  onDelivery?: (delivery: BookmarkMoveDelivery) => void
): Promise<chrome.bookmarks.BookmarkTreeNode> {
  invalidateInFlightBookmarkTree()
  return new Promise((resolve, reject) => {
    const destination: chrome.bookmarks.MoveDestination = parentId === undefined ? {} : { parentId }
    if (Number.isFinite(index)) {
      destination.index = index
    }

    if (typeof chrome === 'undefined' || typeof chrome.bookmarks?.move !== 'function') {
      onDelivery?.({ kind: 'rejected' })
      reject(new Error('浏览器未提供书签移动接口。'))
      return
    }
    let settled = false
    try {
      chrome.bookmarks.move(bookmarkId, destination, node => {
        if (settled) return
        settled = true
        const error = chrome.runtime.lastError
        if (error) {
          onDelivery?.({ kind: 'rejected' })
          reject(new Error(error.message))
        } else {
          onDelivery?.({ kind: 'returned', node })
          resolve(node)
        }
      })
    } catch (error) {
      if (!settled) { settled = true; onDelivery?.({ kind: 'unknown' }) }
      reject(error)
    }
  })
}

export function updateBookmark(
  bookmarkId: string,
  changes: chrome.bookmarks.UpdateChanges
): Promise<chrome.bookmarks.BookmarkTreeNode> {
  invalidateInFlightBookmarkTree()
  return new Promise((resolve, reject) => {
    chrome.bookmarks.update(bookmarkId, changes, (node) => {
      const error = chrome.runtime.lastError
      if (error) {
        reject(new Error(error.message))
        return
      }

      resolve(node)
    })
  })
}

export function removeBookmark(bookmarkId: string): Promise<void> {
  invalidateInFlightBookmarkTree()
  return new Promise((resolve, reject) => {
    chrome.bookmarks.remove(bookmarkId, () => {
      const error = chrome.runtime.lastError
      if (error) {
        reject(new Error(error.message))
        return
      }

      resolve()
    })
  })
}

export function removeBookmarkTree(bookmarkId: string): Promise<void> {
  invalidateInFlightBookmarkTree()
  return new Promise((resolve, reject) => {
    chrome.bookmarks.removeTree(bookmarkId, () => {
      const error = chrome.runtime.lastError
      if (error) {
        reject(new Error(error.message))
        return
      }

      resolve()
    })
  })
}

interface CreateBookmarkPayload extends chrome.bookmarks.CreateDetails {
  recycleId?: string
}

export function createBookmark(
  payload: CreateBookmarkPayload
): Promise<chrome.bookmarks.BookmarkTreeNode> {
  invalidateInFlightBookmarkTree()
  return new Promise((resolve, reject) => {
    const { recycleId: _recycleId, ...rest } = payload || ({} as CreateBookmarkPayload)
    const normalizedPayload: chrome.bookmarks.CreateDetails = { ...rest }

    if (!Number.isFinite(normalizedPayload.index)) {
      delete normalizedPayload.index
    }

    chrome.bookmarks.create(normalizedPayload, (node) => {
      const error = chrome.runtime.lastError
      if (error) {
        reject(new Error(error.message))
        return
      }

      resolve(node)
    })
  })
}

export function createTab(properties: chrome.tabs.CreateProperties): Promise<chrome.tabs.Tab | undefined> {
  return new Promise((resolve, reject) => {
    chrome.tabs.create(properties, (tab) => {
      const error = chrome.runtime.lastError
      if (error) {
        reject(new Error(error.message))
        return
      }

      resolve(tab)
    })
  })
}
