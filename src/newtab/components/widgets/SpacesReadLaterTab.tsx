import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import {
  DEFAULT_READ_LATER_STATE,
  READ_LATER_STORAGE_KEY,
  addReadLaterItem,
  clearCompletedReadLaterItems,
  countReadLaterItems,
  loadReadLaterStateDetailed,
  markReadLaterItemDone,
  markReadLaterItemUnread,
  mutateReadLaterState,
  normalizeReadLaterState,
  removeReadLaterItem,
  setReadLaterItemBookmarkId,
  type ReadLaterItem,
  type ReadLaterMutationOutcome,
  type ReadLaterState
} from '../../../shared/read-later'
import {
  openBookmarksInChromeTabGroup,
  openBookmarksInTabGroup
} from '../../../shared/tab-session-bookmarks'
import { formatActionError } from '../../../shared/error-utils'
import { isSafeHttpUrl } from '../../../shared/safe-url'
import { Button } from '../../../ui/base/Button'
import { cx } from '../../../ui/base/utils'
import { Icon } from '../../../ui/icons/Icon'
import { RollingNumber } from '../../../ui/motion/RollingNumber'
import { useSlidingPillIndicator } from '../../../ui/motion/useSlidingPillIndicator'
import { useTabSlideDirection } from '../../../ui/motion/useTabSlideDirection'
import {
  dispatchNewtabBookmarkReminderTarget,
  dispatchNewtabBookmarkSnapshotTarget
} from '../../newtab-bookmark-menu-store'
import {
  EMPTY_BOOKMARK_LOOKUP,
  buildLiveBookmarkLookupFromList,
  createPermanentBookmark,
  fetchLiveBookmarkLookup,
  prepareQuickAddUrl,
  resolveLiveBookmarkIdForItem,
  type LiveBookmarkLookup
} from './read-later-bookmark-lookup'
import { ReadLaterItemsList } from './ReadLaterRow'
import {
  createChromeTab,
  type NewTabBookmarkItem,
  type NewTabRecordOpenHandler
} from './types'

export type ReadLaterFilterMode = 'unread' | 'all'

export interface ReadLaterDoneUndoSnapshot {
  itemId: string
  title: string
}

type ReadLaterStateMutator = (currentState: ReadLaterState) => ReadLaterMutationOutcome<unknown>

const MAX_PENDING_FAILED_MUTATORS = 32
const STATUS_NOTICE_MS = 3500
const UNDO_NOTICE_MS = 8000
const SKELETON_ROWS = [0, 1, 2] as const

function serializeReadLaterState(state: ReadLaterState): string {
  return JSON.stringify(state)
}

export function useSpacesReadLaterState(bookmarks?: readonly NewTabBookmarkItem[]) {
  const [readLaterState, setReadLaterState] = useState<ReadLaterState>(DEFAULT_READ_LATER_STATE)
  const [hydrated, setHydrated] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [filterMode, setFilterMode] = useState<ReadLaterFilterMode>('unread')
  const [composerOpen, setComposerOpen] = useState(false)
  const [draftUrl, setDraftUrl] = useState('')
  const [draftTitle, setDraftTitle] = useState('')
  const [statusNotice, setStatusNotice] = useState('')
  const [doneUndo, setDoneUndo] = useState<ReadLaterDoneUndoSnapshot | null>(null)
  const [promotingIds, setPromotingIds] = useState<string[]>([])
  const [openingGroup, setOpeningGroup] = useState(false)
  const [fallbackBookmarkLookup, setFallbackBookmarkLookup] =
    useState<LiveBookmarkLookup>(EMPTY_BOOKMARK_LOOKUP)

  const sharedBookmarkLookup = useMemo(
    () => (bookmarks === undefined ? null : buildLiveBookmarkLookupFromList(bookmarks)),
    [bookmarks]
  )
  const bookmarkLookup = sharedBookmarkLookup ?? fallbackBookmarkLookup
  const sharedBookmarkLookupRef = useRef<LiveBookmarkLookup | null>(sharedBookmarkLookup)
  sharedBookmarkLookupRef.current = sharedBookmarkLookup
  const hasSharedBookmarks = bookmarks !== undefined

  const readLaterStateRef = useRef<ReadLaterState>(DEFAULT_READ_LATER_STATE)
  const hydratedRef = useRef(false)
  const loadErrorRef = useRef('')
  const mountedRef = useRef(true)
  const loadRequestIdRef = useRef(0)
  const bookmarkLookupRequestIdRef = useRef(0)
  const saveRequestIdRef = useRef(0)
  const pendingWritesRef = useRef(0)
  const missedExternalChangeRef = useRef(false)
  const failedMutatorsRef = useRef<ReadLaterStateMutator[]>([])
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve())
  const promotingIdSetRef = useRef<Set<string>>(new Set())
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const urlInputRef = useRef<HTMLInputElement | null>(null)
  const addToggleRef = useRef<HTMLButtonElement | null>(null)

  const clearDoneUndo = useCallback(() => {
    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current)
      undoTimerRef.current = null
    }
    setDoneUndo(null)
  }, [])

  const showTransientNotice = useCallback((message: string) => {
    if (noticeTimerRef.current) {
      clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = null
    }
    setStatusNotice(message)
    if (message) {
      noticeTimerRef.current = setTimeout(() => {
        noticeTimerRef.current = null
        if (mountedRef.current) {
          setStatusNotice('')
        }
      }, STATUS_NOTICE_MS)
    }
  }, [])

  const refreshBookmarkLookup = useCallback(async () => {
    if (sharedBookmarkLookupRef.current !== null) {
      return
    }
    if (typeof chrome === 'undefined' || typeof chrome.bookmarks?.getTree !== 'function') {
      return
    }
    const requestId = bookmarkLookupRequestIdRef.current + 1
    bookmarkLookupRequestIdRef.current = requestId
    try {
      const lookup = await fetchLiveBookmarkLookup()
      if (!mountedRef.current || bookmarkLookupRequestIdRef.current !== requestId) {
        return
      }
      setFallbackBookmarkLookup(lookup)
    } catch (error) {
      console.warn('[Curator] 读取稍后阅读书签查重索引失败', error)
    }
  }, [])

  const reloadReadLater = useCallback(async () => {
    const requestId = loadRequestIdRef.current + 1
    loadRequestIdRef.current = requestId
    loadErrorRef.current = ''
    setLoadError('')

    const result = await loadReadLaterStateDetailed()
    if (!mountedRef.current || loadRequestIdRef.current !== requestId) {
      return
    }

    if (result.ok) {
      hydratedRef.current = true
      loadErrorRef.current = ''
      readLaterStateRef.current = result.state
      failedMutatorsRef.current = []
      setHydrated(true)
      setLoadError('')
      setSaveError('')
      setReadLaterState(result.state)
      return
    }

    const message = result.error || '读取稍后阅读清单失败，请重试'
    console.warn('[Curator] 读取稍后阅读清单失败', message)
    hydratedRef.current = false
    loadErrorRef.current = message
    setHydrated(false)
    setLoadError(message)
  }, [])

  const enqueueReadLaterMutation = useCallback(
    (mutator: ReadLaterStateMutator, optimisticNextState?: ReadLaterState) => {
      if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
        return
      }
      loadRequestIdRef.current += 1
      const requestId = saveRequestIdRef.current + 1
      saveRequestIdRef.current = requestId
      pendingWritesRef.current += 1
      if (optimisticNextState) {
        readLaterStateRef.current = optimisticNextState
        setReadLaterState(optimisticNextState)
      }
      setSaveError('')

      const queuedWrite = writeQueueRef.current
        .catch((error) => {
          console.warn('[Curator] 稍后阅读写入队列前序任务异常', error)
        })
        .then(async () => {
          const batchMutators =
            failedMutatorsRef.current.length > 0
              ? [...failedMutatorsRef.current.splice(0), mutator]
              : [mutator]
          const txResult = await mutateReadLaterState((currentState) => {
            let workingState = currentState
            let shouldPersist = false
            for (const stepMutator of batchMutators) {
              const outcome = stepMutator(workingState)
              if (outcome.shouldPersist !== false && outcome.nextState !== workingState) {
                workingState = outcome.nextState
                shouldPersist = true
              }
            }
            return { nextState: workingState, shouldPersist }
          })
          pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1)
          if (!txResult.ok) {
            console.warn('[Curator] 保存稍后阅读清单失败', txResult.error)
            for (const failedStep of batchMutators) {
              if (failedMutatorsRef.current.length < MAX_PENDING_FAILED_MUTATORS) {
                failedMutatorsRef.current.push(failedStep)
              }
            }
            if (mountedRef.current && saveRequestIdRef.current === requestId) {
              setSaveError(txResult.error || '保存稍后阅读清单失败，请重试')
            }
          } else if (mountedRef.current) {
            if (pendingWritesRef.current === 0) {
              readLaterStateRef.current = txResult.state
              setReadLaterState(txResult.state)
            }
            if (saveRequestIdRef.current === requestId) {
              setSaveError('')
            }
          }
          if (
            mountedRef.current &&
            pendingWritesRef.current === 0 &&
            missedExternalChangeRef.current
          ) {
            missedExternalChangeRef.current = false
            if (failedMutatorsRef.current.length === 0) {
              void reloadReadLater()
            }
          }
        })

      writeQueueRef.current = queuedWrite
    },
    [reloadReadLater]
  )

  const handleRetrySave = useCallback(() => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
      return
    }
    const pendingMutators = failedMutatorsRef.current.slice()
    failedMutatorsRef.current = []
    if (pendingMutators.length === 0) {
      void reloadReadLater()
      return
    }
    enqueueReadLaterMutation((currentState) => {
      let workingState = currentState
      let shouldPersist = false
      for (const pendingMutator of pendingMutators) {
        const outcome = pendingMutator(workingState)
        if (outcome.shouldPersist !== false && outcome.nextState !== workingState) {
          workingState = outcome.nextState
          shouldPersist = true
        }
      }
      return { nextState: workingState, shouldPersist }
    })
  }, [enqueueReadLaterMutation, reloadReadLater])

  useEffect(() => {
    mountedRef.current = true
    void reloadReadLater()

    const storageOnChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined
    const handleStorageChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string
    ) => {
      if (areaName !== 'local' || !(READ_LATER_STORAGE_KEY in changes) || !mountedRef.current) {
        return
      }
      if (pendingWritesRef.current > 0) {
        missedExternalChangeRef.current = true
        return
      }
      const normalized = normalizeReadLaterState(changes[READ_LATER_STORAGE_KEY]?.newValue)
      if (failedMutatorsRef.current.length > 0) {
        let merged = normalized
        for (const pendingMutator of failedMutatorsRef.current) {
          merged = pendingMutator(merged).nextState
        }
        readLaterStateRef.current = merged
        setReadLaterState(merged)
        return
      }
      if (
        hydratedRef.current &&
        !loadErrorRef.current &&
        serializeReadLaterState(normalized) === serializeReadLaterState(readLaterStateRef.current)
      ) {
        return
      }
      loadRequestIdRef.current += 1
      hydratedRef.current = true
      loadErrorRef.current = ''
      failedMutatorsRef.current = []
      readLaterStateRef.current = normalized
      setHydrated(true)
      setLoadError('')
      setSaveError('')
      setReadLaterState(normalized)
    }

    storageOnChanged?.addListener(handleStorageChanged)
    return () => {
      mountedRef.current = false
      if (noticeTimerRef.current) {
        clearTimeout(noticeTimerRef.current)
        noticeTimerRef.current = null
      }
      if (undoTimerRef.current) {
        clearTimeout(undoTimerRef.current)
        undoTimerRef.current = null
      }
      storageOnChanged?.removeListener(handleStorageChanged)
    }
  }, [reloadReadLater])

  useEffect(() => {
    if (hasSharedBookmarks) {
      return
    }
    void refreshBookmarkLookup()
    const bookmarksApi = typeof chrome !== 'undefined' ? chrome.bookmarks : undefined
    const handleBookmarksChanged = () => {
      if (mountedRef.current) {
        void refreshBookmarkLookup()
      }
    }
    bookmarksApi?.onCreated?.addListener(handleBookmarksChanged)
    bookmarksApi?.onRemoved?.addListener(handleBookmarksChanged)
    bookmarksApi?.onChanged?.addListener(handleBookmarksChanged)
    bookmarksApi?.onImportEnded?.addListener(handleBookmarksChanged)
    return () => {
      bookmarksApi?.onCreated?.removeListener(handleBookmarksChanged)
      bookmarksApi?.onRemoved?.removeListener(handleBookmarksChanged)
      bookmarksApi?.onChanged?.removeListener(handleBookmarksChanged)
      bookmarksApi?.onImportEnded?.removeListener(handleBookmarksChanged)
    }
  }, [hasSharedBookmarks, refreshBookmarkLookup])

  useEffect(() => {
    if (composerOpen) {
      urlInputRef.current?.focus()
    }
  }, [composerOpen])

  const counts = useMemo(() => countReadLaterItems(readLaterState), [readLaterState])
  const unreadItems = useMemo(
    () => readLaterState.items.filter((item) => item.readAt === null),
    [readLaterState.items]
  )
  const visibleItems = useMemo(() => {
    if (filterMode === 'unread') {
      return unreadItems
    }
    const completedItems = readLaterState.items
      .filter((item) => item.readAt !== null)
      .sort((left, right) => (right.readAt ?? 0) - (left.readAt ?? 0))
    return [...unreadItems, ...completedItems]
  }, [filterMode, readLaterState.items, unreadItems])

  const canMutate = hydrated && !loadError

  const closeComposer = useCallback(() => {
    setComposerOpen(false)
    setDraftUrl('')
    setDraftTitle('')
  }, [])

  const handleComposerKeyDown = useCallback((event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeComposer()
      addToggleRef.current?.focus()
    }
  }, [closeComposer])

  const handleAddItem = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
        return
      }
      const candidateUrl = prepareQuickAddUrl(draftUrl)
      const trimmedTitle = draftTitle
      const nowMs = Date.now()
      const result = addReadLaterItem(
        readLaterStateRef.current,
        { url: candidateUrl, title: trimmedTitle },
        nowMs
      )
      if (!result.item) {
        if (result.error) {
          showTransientNotice(result.error)
        }
        urlInputRef.current?.focus()
        return
      }
      const persistedItemId = result.item.id
      clearDoneUndo()
      enqueueReadLaterMutation(
        (currentState) => {
          const added = addReadLaterItem(
            currentState,
            { id: persistedItemId, url: candidateUrl, title: trimmedTitle },
            nowMs
          )
          return { nextState: added.state, shouldPersist: Boolean(added.item) }
        },
        result.state
      )
      setFilterMode('unread')
      closeComposer()
      showTransientNotice(result.duplicate ? '已在待读顶部更新' : '已加入稍后阅读')
      addToggleRef.current?.focus()
    },
    [clearDoneUndo, closeComposer, draftTitle, draftUrl, enqueueReadLaterMutation, showTransientNotice]
  )

  const handleToggleItemDone = useCallback(
    (item: ReadLaterItem) => {
      if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
        return
      }
      const isCurrentlyDone = item.readAt !== null
      if (!isCurrentlyDone) {
        const nextState = markReadLaterItemDone(readLaterStateRef.current, item.id)
        if (nextState === readLaterStateRef.current) {
          return
        }
        enqueueReadLaterMutation(
          (currentState) => ({ nextState: markReadLaterItemDone(currentState, item.id) }),
          nextState
        )
        if (undoTimerRef.current) {
          clearTimeout(undoTimerRef.current)
        }
        setStatusNotice('')
        setDoneUndo({ itemId: item.id, title: item.title })
        undoTimerRef.current = setTimeout(() => {
          undoTimerRef.current = null
          if (mountedRef.current) {
            setDoneUndo(null)
          }
        }, UNDO_NOTICE_MS)
        return
      }

      const nextState = markReadLaterItemUnread(readLaterStateRef.current, item.id)
      if (nextState === readLaterStateRef.current) {
        return
      }
      clearDoneUndo()
      enqueueReadLaterMutation(
        (currentState) => ({ nextState: markReadLaterItemUnread(currentState, item.id) }),
        nextState
      )
      showTransientNotice('已移回待读')
    },
    [clearDoneUndo, enqueueReadLaterMutation, showTransientNotice]
  )

  const handleUndoMarkDone = useCallback(() => {
    if (!doneUndo || !hydratedRef.current || Boolean(loadErrorRef.current)) {
      return
    }
    const targetItem = readLaterStateRef.current.items.find((entry) => entry.id === doneUndo.itemId)
    clearDoneUndo()
    if (!targetItem || targetItem.readAt === null) {
      return
    }
    const nextState = markReadLaterItemUnread(readLaterStateRef.current, targetItem.id)
    enqueueReadLaterMutation(
      (currentState) => ({ nextState: markReadLaterItemUnread(currentState, targetItem.id) }),
      nextState
    )
    showTransientNotice('已移回待读')
  }, [clearDoneUndo, doneUndo, enqueueReadLaterMutation, showTransientNotice])

  const handlePromoteBookmark = useCallback(
    async (item: ReadLaterItem): Promise<string | null> => {
      const latestItem = readLaterStateRef.current.items.find((entry) => entry.id === item.id)
      if (
        !hydratedRef.current ||
        Boolean(loadErrorRef.current) ||
        !latestItem ||
        promotingIdSetRef.current.has(item.id)
      ) {
        return null
      }
      if (!isSafeHttpUrl(latestItem.url)) {
        showTransientNotice('仅支持转存 http 或 https 链接')
        return null
      }

      promotingIdSetRef.current.add(item.id)
      setPromotingIds(Array.from(promotingIdSetRef.current))

      try {
        let resolvedBookmarkId = ''
        let alreadyExisted = false
        if (sharedBookmarkLookupRef.current !== null) {
          const existingId = resolveLiveBookmarkIdForItem(
            latestItem,
            sharedBookmarkLookupRef.current
          )
          if (existingId) {
            resolvedBookmarkId = existingId
            alreadyExisted = true
          }
        } else {
          let freshLookup: LiveBookmarkLookup
          try {
            freshLookup = await fetchLiveBookmarkLookup()
          } catch (error) {
            console.warn('[Curator] 稍后阅读转存前书签查重失败', error)
            if (mountedRef.current) {
              showTransientNotice(
                formatActionError('读取书签库查重失败，已取消转存', error, '读取书签库查重失败，请重试')
              )
            }
            return null
          }
          if (!freshLookup.ready) {
            console.warn('[Curator] 稍后阅读转存前书签查重不可用', { itemId: latestItem.id })
            if (mountedRef.current) {
              showTransientNotice('读取书签库查重失败，请重试')
            }
            return null
          }
          if (mountedRef.current) {
            setFallbackBookmarkLookup(freshLookup)
          }
          const existingId = resolveLiveBookmarkIdForItem(latestItem, freshLookup)
          if (existingId) {
            resolvedBookmarkId = existingId
            alreadyExisted = true
          }
        }

        if (!resolvedBookmarkId) {
          const createdNode = await createPermanentBookmark(
            latestItem.title || latestItem.host,
            latestItem.url
          )
          resolvedBookmarkId = String(createdNode?.id || '').trim()
        }

        if (!mountedRef.current) {
          if (resolvedBookmarkId) {
            void mutateReadLaterState((currentState) => ({
              nextState: setReadLaterItemBookmarkId(currentState, item.id, resolvedBookmarkId)
            })).catch((error) => {
              console.warn('[Curator] 稍后阅读转存后回写书签关联失败', error)
            })
          }
          return resolvedBookmarkId || null
        }
        if (!resolvedBookmarkId) {
          showTransientNotice('转存书签失败，请重试')
          return null
        }
        if (sharedBookmarkLookupRef.current === null) {
          void refreshBookmarkLookup()
        }
        const nextState = setReadLaterItemBookmarkId(
          readLaterStateRef.current,
          item.id,
          resolvedBookmarkId
        )
        clearDoneUndo()
        enqueueReadLaterMutation(
          (currentState) => ({
            nextState: setReadLaterItemBookmarkId(currentState, item.id, resolvedBookmarkId)
          }),
          nextState
        )
        showTransientNotice(alreadyExisted ? '书签库中已存在，已关联' : '已转存为书签')
        return resolvedBookmarkId
      } catch (error) {
        console.warn('[Curator] 稍后阅读转存书签失败', error)
        if (!mountedRef.current) {
          return null
        }
        showTransientNotice(formatActionError('转存书签失败', error, '转存书签失败，请重试'))
        return null
      } finally {
        promotingIdSetRef.current.delete(item.id)
        if (mountedRef.current) {
          setPromotingIds(Array.from(promotingIdSetRef.current))
        }
      }
    },
    [clearDoneUndo, enqueueReadLaterMutation, refreshBookmarkLookup, showTransientNotice]
  )

  const handleRemoveItem = useCallback(
    (item: ReadLaterItem) => {
      if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
        return
      }
      const nextState = removeReadLaterItem(readLaterStateRef.current, item.id)
      if (nextState === readLaterStateRef.current) {
        return
      }
      if (doneUndo?.itemId === item.id) {
        clearDoneUndo()
      }
      enqueueReadLaterMutation(
        (currentState) => ({ nextState: removeReadLaterItem(currentState, item.id) }),
        nextState
      )
      showTransientNotice('已从清单移除')
    },
    [clearDoneUndo, doneUndo, enqueueReadLaterMutation, showTransientNotice]
  )

  const handleClearCompleted = useCallback(() => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current)) {
      return
    }
    const result = clearCompletedReadLaterItems(readLaterStateRef.current)
    if (result.removedCount === 0) {
      return
    }
    clearDoneUndo()
    enqueueReadLaterMutation(
      (currentState) => {
        const cleared = clearCompletedReadLaterItems(currentState)
        return { nextState: cleared.state, shouldPersist: cleared.removedCount > 0 }
      },
      result.state
    )
    showTransientNotice(`已清空 ${result.removedCount} 条已读记录`)
  }, [clearDoneUndo, enqueueReadLaterMutation, showTransientNotice])

  const handleOpenUnreadInTabGroup = useCallback(async () => {
    if (!hydratedRef.current || Boolean(loadErrorRef.current) || openingGroup) {
      return
    }
    const openableItems = unreadItems
      .filter((item) => isSafeHttpUrl(item.url))
      .map((item) => ({ title: item.title || item.host, url: item.url }))
    if (openableItems.length === 0) {
      showTransientNotice('暂无可打开的未读链接')
      return
    }
    setOpeningGroup(true)
    try {
      const openOptions = {
        bookmarks: openableItems,
        groupTitle: '稍后阅读'
      }
      const result =
        typeof chrome !== 'undefined' && typeof chrome.tabs?.create === 'function'
          ? await openBookmarksInChromeTabGroup(openOptions, createChromeTab)
          : await openBookmarksInTabGroup(openOptions, {
              createTab: async (tabOptions) => (await createChromeTab(tabOptions)) || {}
            })
      if (!mountedRef.current) {
        return
      }
      if (result.openedCount <= 0) {
        showTransientNotice('未打开任何链接，请重试')
      } else if (result.grouped) {
        showTransientNotice(`已在标签页组「稍后阅读」中打开 ${result.openedCount} 篇待读`)
      } else {
        showTransientNotice(`已打开 ${result.openedCount} 篇待读`)
      }
    } catch (error) {
      console.warn('[Curator] 稍后阅读以标签页组打开失败', error)
      if (mountedRef.current) {
        showTransientNotice(
          formatActionError('以标签页组打开失败', error, '以标签页组打开失败，请重试')
        )
      }
    } finally {
      if (mountedRef.current) {
        setOpeningGroup(false)
      }
    }
  }, [openingGroup, showTransientNotice, unreadItems])

  const handleOpenSnapshot = useCallback(
    (item: ReadLaterItem, liveBookmarkId: string, triggerElement: HTMLElement | null) => {
      dispatchNewtabBookmarkSnapshotTarget({
        bookmarkId: liveBookmarkId,
        title: item.title.trim() || item.host || '未命名文章',
        url: item.url,
        returnFocusElement: triggerElement,
        onPromoteBookmark: liveBookmarkId ? undefined : () => handlePromoteBookmark(item)
      })
    },
    [handlePromoteBookmark]
  )

  const handleOpenReminder = useCallback(
    (item: ReadLaterItem, liveBookmarkId: string, triggerElement: HTMLElement | null) => {
      dispatchNewtabBookmarkReminderTarget({
        bookmarkId: liveBookmarkId || undefined,
        title: item.title.trim() || item.host || '未命名文章',
        url: item.url,
        returnFocusElement: triggerElement,
        onScheduled: (scheduledTitle, updatedExisting) => {
          showTransientNotice(
            updatedExisting
              ? '已更新「' + scheduledTitle + '」的回看提醒'
              : '已为「' + scheduledTitle + '」设定回看提醒'
          )
        }
      })
    },
    [showTransientNotice]
  )

  return {
    readLaterState,
    hydrated,
    loadError,
    saveError,
    filterMode,
    setFilterMode,
    composerOpen,
    setComposerOpen,
    draftUrl,
    setDraftUrl,
    draftTitle,
    setDraftTitle,
    statusNotice,
    setStatusNotice,
    doneUndo,
    clearDoneUndo,
    promotingIds,
    openingGroup,
    bookmarkLookup,
    counts,
    visibleItems,
    canMutate,
    urlInputRef,
    addToggleRef,
    reloadReadLater,
    closeComposer,
    handleComposerKeyDown,
    handleAddItem,
    handleToggleItemDone,
    handleUndoMarkDone,
    handlePromoteBookmark,
    handleOpenSnapshot,
    handleOpenReminder,
    handleRemoveItem,
    handleClearCompleted,
    handleRetrySave,
    handleOpenUnreadInTabGroup,
    showTransientNotice
  }
}

export type SpacesReadLaterController = ReturnType<typeof useSpacesReadLaterState>

const READ_LATER_FILTER_ORDER: readonly ReadLaterFilterMode[] = ['unread', 'all']

export function SpacesReadLaterTab({
  controller,
  openInNewTab,
  onRecordOpen
}: {
  controller: SpacesReadLaterController
  openInNewTab: boolean
  onRecordOpen?: NewTabRecordOpenHandler
}) {
  const {
    hydrated,
    loadError,
    filterMode,
    setFilterMode,
    counts,
    readLaterState,
    visibleItems,
    bookmarkLookup,
    promotingIds,
    canMutate,
    reloadReadLater,
    handleToggleItemDone,
    handlePromoteBookmark,
    handleOpenSnapshot,
    handleOpenReminder,
    handleRemoveItem,
    handleClearCompleted,
    showTransientNotice
  } = controller

  const totalCount = readLaterState.items.length
  const filterGroupRef = useRef<HTMLDivElement | null>(null)
  const filterPill = useSlidingPillIndicator(filterGroupRef, filterMode, {
    activeSelector: '[aria-pressed="true"]',
    layoutKey: `${counts.unreadCount}:${totalCount}`
  })
  const filterSlide = useTabSlideDirection(filterMode, READ_LATER_FILTER_ORDER)

  return (
    <div className="flex min-h-0 flex-col gap-2">
      <div className="flex shrink-0 items-center justify-between gap-2">
        <div
          ref={filterGroupRef}
          role="group"
          aria-label="稍后阅读筛选"
          className="relative isolate inline-flex h-6 items-center gap-0.5 rounded-ds-sm border border-ds-border-subtle bg-ds-surface-1 p-0.5"
        >
          {filterPill.visible ? (
            <span
              ref={filterPill.pillRef}
              aria-hidden="true"
              data-read-later-filter-pill="true"
              className="pointer-events-none absolute top-0 left-0 z-0 rounded-ds-xs bg-ds-accent-soft"
              style={filterPill.pillStyle}
            />
          ) : null}
          <Button
            type="button"
            unstyled
            aria-pressed={filterMode === 'unread'}
            onClick={() => setFilterMode('unread')}
            className={cx(
              'relative z-[1] inline-flex h-5 cursor-pointer items-center gap-1 rounded-ds-xs px-2 text-xs font-medium tabular-nums leading-none transition-colors duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]',
              filterMode === 'unread'
                ? cx('text-ds-accent-text', !filterPill.visible && 'bg-ds-accent-soft')
                : 'text-ds-text-secondary hover:bg-ds-hover hover:text-ds-text-primary'
            )}
          >
            <span>待读</span>
            <span className="inline-block min-w-[2ch] text-center tabular-nums"><RollingNumber text={counts.unreadCount} /></span>
          </Button>
          <Button
            type="button"
            unstyled
            aria-pressed={filterMode === 'all'}
            onClick={() => setFilterMode('all')}
            className={cx(
              'relative z-[1] inline-flex h-5 cursor-pointer items-center gap-1 rounded-ds-xs px-2 text-xs font-medium tabular-nums leading-none transition-colors duration-ds-fast ease-ds-standard focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]',
              filterMode === 'all'
                ? cx('text-ds-accent-text', !filterPill.visible && 'bg-ds-accent-soft')
                : 'text-ds-text-secondary hover:bg-ds-hover hover:text-ds-text-primary'
            )}
          >
            <span>全部</span>
            <span className="inline-block min-w-[2ch] text-center tabular-nums"><RollingNumber text={totalCount} /></span>
          </Button>
        </div>

        {counts.completedCount > 0 && canMutate ? (
          <Button
            id="newtab-read-later-clear-completed"
            type="button"
            unstyled
            onClick={handleClearCompleted}
            className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-ds-xs px-2 text-xs font-medium tabular-nums leading-none text-ds-text-secondary transition-colors duration-ds-fast hover:bg-ds-hover hover:text-ds-text-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
          >
            <Icon name="Trash2" size={11} aria-hidden="true" />
            <span className="tabular-nums">清理已读 (<RollingNumber text={counts.completedCount} />)</span>
          </Button>
        ) : null}
      </div>

      <div
        key={filterSlide.key}
        data-tab-direction={filterSlide.direction}
        className="curator-tab-content-directional flex min-h-0 flex-1 flex-col"
      >
        {!hydrated && !loadError ? (
          <div
            role="status"
            aria-live="polite"
            aria-label="正在读取稍后阅读清单"
            className="flex flex-col gap-1.5"
          >
            {SKELETON_ROWS.map((rowKey) => (
              <div
                key={rowKey}
                aria-hidden="true"
                className="flex h-[50px] items-center gap-2.5 rounded-ds-sm px-2 opacity-60"
              >
                <span className="h-4 w-4 shrink-0 rounded-full bg-ds-hover" />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="h-3 w-3/4 rounded-ds-xs bg-ds-hover" />
                  <div className="h-2.5 w-1/2 rounded-ds-xs bg-ds-hover" />
                </div>
              </div>
            ))}
          </div>
        ) : loadError ? (
          <div
            role="alert"
            className="flex h-full min-h-[76px] flex-col items-center justify-center gap-2 rounded-ds-md border border-ds-border-subtle bg-ds-surface-1 px-4 py-4 text-center"
          >
            <span className="text-xs leading-relaxed text-ds-danger-text">{loadError}</span>
            <Button
              type="button"
              unstyled
              onClick={() => void reloadReadLater()}
              className="inline-flex h-7 cursor-pointer items-center rounded-ds-sm border border-ds-accent-line bg-ds-accent-soft px-2.5 text-xs font-medium leading-none text-ds-accent-text transition-colors duration-ds-fast ease-ds-standard hover:bg-ds-active focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ds-accent)]"
            >
              重试
            </Button>
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="flex h-full min-h-[76px] items-center justify-center px-4 py-4 text-center text-xs leading-relaxed text-ds-text-secondary">
            {filterMode === 'unread'
              ? '待读清单已清空，点右上角 + 暂存长文。'
              : '稍后阅读清单为空，点右上角 + 暂存想稍后看的网页。'}
          </div>
        ) : (
          <ReadLaterItemsList
            items={visibleItems}
            bookmarkLookup={bookmarkLookup}
            openInNewTab={openInNewTab}
            promotingIds={promotingIds}
            onToggleDone={handleToggleItemDone}
            onOpenSnapshot={handleOpenSnapshot}
            onOpenReminder={handleOpenReminder}
            onPromoteBookmark={(target) => { void handlePromoteBookmark(target) }}
            onRemoveItem={handleRemoveItem}
            onRecordOpen={onRecordOpen}
            onOpenError={showTransientNotice}
          />
        )}
      </div>
    </div>
  )
}
