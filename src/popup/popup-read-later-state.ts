import { useEffect, useMemo } from 'react'
import { createBookmark, getBookmarkTree } from '../shared/bookmarks-api.js'
import {
  READ_LATER_STORAGE_KEY,
  clearCompletedReadLaterItems,
  countReadLaterItems,
  loadReadLaterStateDetailed,
  mutateReadLaterState,
  normalizeReadLaterState,
  normalizeReadLaterUrl,
  removeReadLaterItem,
  setReadLaterItemBookmarkId,
  toggleReadLaterItemDone,
  type ReadLaterItem
} from '../shared/read-later.js'
import { createUiViewStoreSlice, useUiViewStoreSlice } from '../shared/ui-view-store.js'
import { isSafeHttpUrl } from '../shared/safe-url.js'
import { closePopupAiContextPack } from './popup-ai-context-store.js'
import { setPopupInboxOpen } from './popup-inbox-state.js'
import type { PopupLiveBookmarkLike, PopupLiveBookmarksSnapshot } from './popup-live-bookmarks-store.js'
import { setPopupOpenTabsOpen } from './popup-open-tabs-state.js'

export type PopupReadLaterFilterMode = 'unread' | 'all'

export interface PopupReadLaterStoreState {
  items: ReadLaterItem[]
  loaded: boolean
  loadError: string
}

export interface SaveReadLaterBookmarkResult {
  bookmarkId: string
  alreadyExisted: boolean
  items: ReadLaterItem[]
}

const BOOKMARKS_BAR_PARENT_ID = '1'

const popupReadLaterOpenStore = createUiViewStoreSlice<boolean>('popup', 'read-later-open', false)
const popupReadLaterDataStore = createUiViewStoreSlice<PopupReadLaterStoreState>(
  'popup',
  'read-later-data',
  {
    items: [],
    loaded: false,
    loadError: ''
  }
)

const openExclusiveHooks = new Set<() => void>()
let subscriptionCount = 0
let refreshVersion = 0
let stopListeners: (() => void) | null = null

function extractErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim()
  }
  if (typeof error === 'string' && error.trim()) {
    return error.trim()
  }
  return fallback
}

export function registerPopupReadLaterOpenHook(hook: () => void): () => void {
  openExclusiveHooks.add(hook)
  return () => {
    openExclusiveHooks.delete(hook)
  }
}

export function isPopupReadLaterOpen(): boolean {
  return popupReadLaterOpenStore.getState()
}

export function setPopupReadLaterOpen(open: boolean): void {
  if (open) {
    setPopupInboxOpen(false)
    setPopupOpenTabsOpen(false)
    closePopupAiContextPack()
    for (const hook of openExclusiveHooks) {
      hook()
    }
  }
  if (popupReadLaterOpenStore.getState() !== open) {
    popupReadLaterOpenStore.setState(open)
  }
}

export function usePopupReadLaterOpen(): boolean {
  return useUiViewStoreSlice(popupReadLaterOpenStore, (open) => open)
}

export function restorePopupReadLaterFocus(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return
  }
  window.requestAnimationFrame(() => {
    const toggle = document.getElementById('popup-read-later-toggle')
    const rect = toggle?.getBoundingClientRect()
    const visible = Boolean(
      toggle &&
        toggle.isConnected &&
        !toggle.closest('[hidden]') &&
        rect &&
        rect.width > 0 &&
        rect.height > 0 &&
        toggle.getClientRects().length > 0
    )
    const target = visible ? toggle : document.getElementById('search-input')
    target?.focus({ preventScroll: true })
  })
}

export function getPopupReadLaterStoreSnapshot(): PopupReadLaterStoreState {
  return popupReadLaterDataStore.getState()
}

export function resetPopupReadLaterStoreForTest(): void {
  refreshVersion += 1
  popupReadLaterOpenStore.setState(false)
  popupReadLaterDataStore.setState({ items: [], loaded: false, loadError: '' })
}

export async function refreshPopupReadLaterStore(): Promise<boolean> {
  const requestVersion = ++refreshVersion
  try {
    const result = await loadReadLaterStateDetailed()
    if (requestVersion !== refreshVersion) {
      return result.ok
    }
    if (!result.ok) {
      const message = result.error || '读取稍后阅读列表失败，请重试。'
      console.warn('[Curator] 读取稍后阅读列表失败', message)
      popupReadLaterDataStore.setState((current) => ({
        ...current,
        loaded: true,
        loadError: message
      }))
      return false
    }
    popupReadLaterDataStore.setState({
      items: result.state.items,
      loaded: true,
      loadError: ''
    })
    return true
  } catch (error) {
    if (requestVersion !== refreshVersion) {
      return false
    }
    const message = extractErrorMessage(error, '读取稍后阅读列表失败，请重试。')
    console.warn('[Curator] 读取稍后阅读列表失败', error)
    popupReadLaterDataStore.setState((current) => ({
      ...current,
      loaded: true,
      loadError: message
    }))
    return false
  }
}

export function retainPopupReadLaterSubscription(): () => void {
  subscriptionCount += 1
  if (subscriptionCount === 1) {
    void refreshPopupReadLaterStore()
    const cleanups: Array<() => void> = []
    const storageOnChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    if (storageOnChanged) {
      const listener = (
        changes: Record<string, chrome.storage.StorageChange>,
        areaName: string
      ) => {
        if (areaName !== 'local' || !(READ_LATER_STORAGE_KEY in changes)) {
          return
        }
        refreshVersion += 1
        const normalized = normalizeReadLaterState(changes[READ_LATER_STORAGE_KEY]?.newValue)
        popupReadLaterDataStore.setState({
          items: normalized.items,
          loaded: true,
          loadError: ''
        })
      }
      storageOnChanged.addListener(listener)
      cleanups.push(() => storageOnChanged.removeListener(listener))
    }
    stopListeners = () => {
      for (const cleanup of cleanups) {
        cleanup()
      }
    }
  }
  return () => {
    subscriptionCount = Math.max(0, subscriptionCount - 1)
    if (subscriptionCount === 0 && stopListeners) {
      refreshVersion += 1
      stopListeners()
      stopListeners = null
    }
  }
}

export function usePopupReadLaterStore(): PopupReadLaterStoreState {
  useEffect(() => retainPopupReadLaterSubscription(), [])
  return useUiViewStoreSlice(popupReadLaterDataStore, (state) => state)
}

export function usePopupReadLaterUnreadCount(): number {
  useEffect(() => retainPopupReadLaterSubscription(), [])
  const items = useUiViewStoreSlice(popupReadLaterDataStore, (state) => state.items)
  return useMemo(() => countReadLaterItems({ version: 1, items, updatedAt: 0 }).unreadCount, [items])
}

export function filterPopupReadLaterItems(
  items: readonly ReadLaterItem[],
  filterMode: PopupReadLaterFilterMode
): ReadLaterItem[] {
  if (filterMode === 'all') {
    return [...items]
  }
  return items.filter((item) => item.readAt === null)
}

export function buildLiveBookmarkCanonicalMap(
  bookmarks: readonly PopupLiveBookmarkLike[]
): { ids: Set<string>; idByCanonicalKey: Map<string, string> } {
  const ids = new Set<string>()
  const idByCanonicalKey = new Map<string, string>()
  for (const bookmark of bookmarks) {
    const id = String(bookmark?.id || '').trim()
    if (!id) continue
    ids.add(id)
    if (typeof bookmark.url === 'string' && bookmark.url.trim()) {
      const normalized = normalizeReadLaterUrl(bookmark.url)
      if (normalized && !idByCanonicalKey.has(normalized.canonicalKey)) {
        idByCanonicalKey.set(normalized.canonicalKey, id)
      }
    }
  }
  return { ids, idByCanonicalKey }
}

export function resolveReadLaterLiveBookmarkId(
  item: ReadLaterItem,
  lookup: { ready: boolean; ids: ReadonlySet<string>; idByCanonicalKey: ReadonlyMap<string, string> }
): string | null {
  if (!lookup.ready) {
    return item.bookmarkId ?? null
  }
  if (item.bookmarkId && lookup.ids.has(item.bookmarkId)) {
    return item.bookmarkId
  }
  const normalized = normalizeReadLaterUrl(item.url)
  if (normalized) {
    const matchedId = lookup.idByCanonicalKey.get(normalized.canonicalKey)
    if (matchedId) {
      return matchedId
    }
  }
  return null
}

function collectBookmarksFromTree(nodes: readonly chrome.bookmarks.BookmarkTreeNode[]): PopupLiveBookmarkLike[] {
  const collected: PopupLiveBookmarkLike[] = []
  const stack: chrome.bookmarks.BookmarkTreeNode[] = [...nodes]
  while (stack.length > 0) {
    const node = stack.pop()
    if (!node) continue
    if (typeof node.url === 'string' && node.url.trim() && node.id) {
      collected.push({ id: node.id, url: node.url })
    }
    if (Array.isArray(node.children) && node.children.length > 0) {
      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        stack.push(node.children[index])
      }
    }
  }
  return collected
}

async function createBookmarkWithFallback(title: string, url: string): Promise<chrome.bookmarks.BookmarkTreeNode> {
  if (typeof chrome === 'undefined' || typeof chrome.bookmarks?.create !== 'function') {
    throw new Error('当前环境不支持创建书签')
  }
  try {
    return await createBookmark({ parentId: BOOKMARKS_BAR_PARENT_ID, title, url })
  } catch {
    return await createBookmark({ title, url })
  }
}

export async function togglePopupReadLaterItemDone(itemId: string): Promise<ReadLaterItem[]> {
  const result = await mutateReadLaterState((currentState) => ({
    nextState: toggleReadLaterItemDone(currentState, itemId)
  }))
  if (!result.ok) {
    const message = result.error || '更新稍后阅读状态失败，请重试。'
    console.warn('[Curator] 更新稍后阅读状态失败', message)
    throw new Error(message)
  }
  refreshVersion += 1
  popupReadLaterDataStore.setState({ items: result.state.items, loaded: true, loadError: '' })
  return result.state.items
}

export async function removePopupReadLaterItem(itemId: string): Promise<ReadLaterItem[]> {
  const result = await mutateReadLaterState((currentState) => ({
    nextState: removeReadLaterItem(currentState, itemId)
  }))
  if (!result.ok) {
    const message = result.error || '移出稍后阅读失败，请重试。'
    console.warn('[Curator] 移出稍后阅读失败', message)
    throw new Error(message)
  }
  refreshVersion += 1
  popupReadLaterDataStore.setState({ items: result.state.items, loaded: true, loadError: '' })
  return result.state.items
}

export async function clearCompletedPopupReadLaterItems(): Promise<{ removedCount: number; items: ReadLaterItem[] }> {
  const result = await mutateReadLaterState((currentState) => {
    const cleared = clearCompletedReadLaterItems(currentState)
    return {
      nextState: cleared.state,
      value: cleared.removedCount,
      shouldPersist: cleared.removedCount > 0
    }
  })
  if (!result.ok) {
    const message = result.error || '清空已读条目失败，请重试。'
    console.warn('[Curator] 清空已读条目失败', message)
    throw new Error(message)
  }
  refreshVersion += 1
  popupReadLaterDataStore.setState({ items: result.state.items, loaded: true, loadError: '' })
  return { removedCount: result.value ?? 0, items: result.state.items }
}

export async function savePopupReadLaterItemAsBookmark(
  item: ReadLaterItem,
  liveSnapshot?: Pick<PopupLiveBookmarksSnapshot, 'ready' | 'bookmarks'>
): Promise<SaveReadLaterBookmarkResult> {
  if (!isSafeHttpUrl(item.url)) {
    const message = '仅支持保存 http 或 https 链接为书签'
    console.warn('[Curator] 稍后阅读转存书签被拒绝', message)
    throw new Error(message)
  }

  let bookmarksForLookup: readonly PopupLiveBookmarkLike[]
  if (liveSnapshot?.ready) {
    bookmarksForLookup = liveSnapshot.bookmarks
  } else {
    if (typeof chrome === 'undefined' || typeof chrome.bookmarks?.getTree !== 'function') {
      const message = '当前环境无法读取书签库，已中止保存以避免重复'
      console.warn('[Curator] 稍后阅读转存查重失败', message)
      throw new Error(message)
    }
    try {
      const tree = await getBookmarkTree()
      bookmarksForLookup = collectBookmarksFromTree(tree)
    } catch (error) {
      const message = extractErrorMessage(error, '读取现有书签失败，已中止保存，请重试。')
      console.warn('[Curator] 稍后阅读转存查重失败', error)
      throw new Error(message)
    }
  }

  const lookupMap = buildLiveBookmarkCanonicalMap(bookmarksForLookup)
  let resolvedBookmarkId = resolveReadLaterLiveBookmarkId(item, {
    ready: true,
    ids: lookupMap.ids,
    idByCanonicalKey: lookupMap.idByCanonicalKey
  })
  let alreadyExisted = Boolean(resolvedBookmarkId)

  if (!resolvedBookmarkId) {
    try {
      const created = await createBookmarkWithFallback(item.title || item.host, item.url)
      resolvedBookmarkId = String(created?.id || '').trim()
    } catch (error) {
      const message = extractErrorMessage(error, '保存为书签失败，请重试。')
      console.warn('[Curator] 稍后阅读创建书签失败', error)
      throw new Error(message)
    }
  }

  if (!resolvedBookmarkId) {
    const message = '保存为书签失败：未返回书签 ID。'
    console.warn('[Curator] 稍后阅读创建书签缺少 ID')
    throw new Error(message)
  }

  const bindResult = await mutateReadLaterState((currentState) => ({
    nextState: setReadLaterItemBookmarkId(currentState, item.id, resolvedBookmarkId)
  }))
  if (!bindResult.ok) {
    const message = bindResult.error || '关联书签状态写回失败，请重试。'
    console.warn('[Curator] 稍后阅读写回书签关联失败', message)
    throw new Error(message)
  }

  refreshVersion += 1
  popupReadLaterDataStore.setState({ items: bindResult.state.items, loaded: true, loadError: '' })
  return {
    bookmarkId: resolvedBookmarkId,
    alreadyExisted,
    items: bindResult.state.items
  }
}
