import { withSuppressedAutoBookmarkMutations } from '../shared/auto-mutation-suppression.js'
import type { PastedBookmark } from '../shared/bookmark-external-import.js'
import { extractBookmarkData } from '../shared/bookmark-tree.js'
import { createBookmark, getFreshBookmarkTree } from '../shared/bookmarks-api.js'
import type { BatchRecycleBookmarkInput } from '../shared/recycle-bin.js'
import type { ExtractedBookmarkData } from '../shared/types.js'

export function bookmarkPasteLibrary(data: ExtractedBookmarkData) {
  const folders = data.folders.filter(folder => !folder.unmodifiable).map(folder => ({
    value: folder.id,
    label: folder.path || folder.title
  }))
  const saved = new Map<string, string>()
  for (const bookmark of data.bookmarks) {
    if (!saved.has(bookmark.duplicateKey)) saved.set(bookmark.duplicateKey, bookmark.path || '书签栏')
  }
  return { folders, saved }
}

export function savePastedBookmarks(
  folderId: string,
  items: PastedBookmark[],
  signal: AbortSignal,
  onProgress: (completed: number) => void
) {
  // Two new tabs can preview the same URLs before either has saved them.
  return navigator.locks.request('curator:paste-bookmarks', { signal }, async () => {
    const [root] = await getFreshBookmarkTree()
    const library = bookmarkPasteLibrary(extractBookmarkData(root))
    const folder = library.folders.find(option => option.value === folderId)
    const created: BatchRecycleBookmarkInput[] = []
    let error = ''
    if (!folder) {
      return { library, created, error: '原文件夹已不可用，请重新选择保存位置。' }
    }

    let lastProgressTime = performance.now()
    await withSuppressedAutoBookmarkMutations(async () => {
      for (const [index, { title, url }] of items.entries()) {
        // Let an in-flight write finish so its id is included in the undo receipt.
        if (signal.aborted) {
          error = '已停止，可继续保存剩余链接。'
          break
        }
        const now = performance.now()
        if (now - lastProgressTime >= 150) {
          onProgress(index)
          lastProgressTime = now
        }
        if (library.saved.has(url)) continue
        try {
          const bookmark = await createBookmark({ parentId: folderId, title, url })
          created.push({
            bookmarkId: bookmark.id,
            parentId: bookmark.parentId || folderId,
            url: bookmark.url || url,
            title: bookmark.title,
            index: bookmark.index ?? 0,
            path: folder.label
          })
          library.saved.set(url, folder.label)
        } catch (cause) {
          // Keep completed rows visible and leave the rest selected for retry.
          error = cause instanceof Error ? cause.message : '写入书签失败，请重试。'
          break
        }
      }
    }, { reason: 'paste-bookmarks' })
    return { library, created, error }
  })
}
