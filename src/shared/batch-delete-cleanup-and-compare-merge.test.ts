import { IDBFactory } from 'fake-indexeddb'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { removeBookmarkRemindersForBookmarks } from '../service-worker/bookmark-reminders-service.js'
import {
  SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE,
  hasRemovalCleanupSuppression,
  mergeExternalSuppressionRecord,
  parseStoredExternalSuppressionRecord,
  serializeExternalSuppressionMap,
  withSuppressedAutoBookmarkMutations,
  type ExternalBookmarkSuppressionRecord,
  type SuppressAutoBookmarkMutationsMessage
} from './auto-mutation-suppression.js'
import {
  BOOKMARK_REMINDER_ALARM_NAME,
  BOOKMARK_REMINDERS_STORAGE_KEY,
  loadBookmarkRemindersState
} from './bookmark-reminders.js'
import {
  __resetBookmarkTagRepositoryForTest,
  loadBookmarkTagIndex,
  removeBookmarkTagRecords
} from './bookmark-tags.js'
import { STORAGE_KEYS } from './constants.js'
import { loadContentSnapshotIndex } from './content-snapshot-search.js'
import {
  readContentSnapshotFullText,
  removeContentSnapshotsForBookmarks,
  writeContentSnapshotFullTexts
} from './content-snapshots.js'
import { trashDormantBookmarks } from './dormant-bookmarks.js'
import {
  BOOKMARK_ROOT_CONTAINER_ID,
  compareBookmarkFolders,
  dedupeSharedBookmarksInB,
  undoFolderCompareOperation
} from './folder-compare.js'
import { READ_LATER_STORAGE_KEY, loadReadLaterStateDetailed } from './read-later.js'
import { cleanupAuxiliaryStoresOnBookmarkRemoved } from './backup-restore-sync.js'
import {
  deleteFolderTreeToRecycle,
  loadRecycleBinEntries,
  restoreBookmarkFromRecycleEntry,
  restoreFolderTreeFromUndo
} from './recycle-bin.js'

interface TreeNode {
  id: string
  parentId?: string
  index?: number
  title: string
  url?: string
  dateAdded?: number
  children?: TreeNode[]
}

function collectNodeBookmarkIds(node: TreeNode): string[] {
  if (node.url) return [node.id]
  const out: string[] = []
  for (const child of node.children || []) out.push(...collectNodeBookmarkIds(child))
  return out
}

function installFullMockEnv(initialFolders: TreeNode[]) {
  const prevChrome = (globalThis as { chrome?: unknown }).chrome
  const prevIndexedDb = (globalThis as { indexedDB?: unknown }).indexedDB
  ;(globalThis as { indexedDB?: unknown }).indexedDB = new IDBFactory()

  let nextId = 900
  const root: TreeNode = {
    id: BOOKMARK_ROOT_CONTAINER_ID,
    title: '',
    children: [
      { id: '1', parentId: '0', index: 0, title: '书签栏', children: initialFolders }
    ]
  }
  const store: Record<string, unknown> = {}
  const alarms = new Map<string, chrome.alarms.Alarm>()
  const suppressionTokens = new Map<string, ExternalBookmarkSuppressionRecord>()
  const sentSuppressionMessages: SuppressAutoBookmarkMutationsMessage[] = []
  const pendingCleanups: Promise<void>[] = []
  let internalCleanupSuppressionDepth = 0

  function findNode(id: string, current: TreeNode = root): TreeNode | null {
    if (current.id === id) return current
    for (const child of current.children || []) {
      const hit = findNode(id, child)
      if (hit) return hit
    }
    return null
  }

  function reindex(parent: TreeNode) {
    ;(parent.children || []).forEach((child, idx) => {
      child.parentId = parent.id
      child.index = idx
    })
  }

  function normalizeTree(node: TreeNode) {
    if (!node.children) return
    reindex(node)
    for (const child of node.children) normalizeTree(child)
  }
  normalizeTree(root)

  function triggerSimulatedSwOnRemoved(removedNode: TreeNode) {
    const removedIds = collectNodeBookmarkIds(removedNode)
    if (!removedIds.length) return
    if (hasRemovalCleanupSuppression(internalCleanupSuppressionDepth, suppressionTokens)) {
      return
    }
    pendingCleanups.push(
      Promise.all([
        removeBookmarkTagRecords(removedIds),
        removeContentSnapshotsForBookmarks(removedIds),
        removeBookmarkRemindersForBookmarks(removedIds),
        cleanupAuxiliaryStoresOnBookmarkRemoved(removedIds)
      ]).then(() => undefined)
    )
  }

  function cloneTree(node: TreeNode): chrome.bookmarks.BookmarkTreeNode {
    return {
      id: node.id,
      syncing: false,
      parentId: node.parentId,
      index: node.index,
      title: node.title,
      ...(node.url ? { url: node.url } : {}),
      ...(typeof node.dateAdded === 'number' ? { dateAdded: node.dateAdded } : {}),
      ...(node.children ? { children: node.children.map(cloneTree) } : {})
    }
  }

  ;(globalThis as { chrome?: unknown }).chrome = {
    runtime: {
      lastError: null,
      sendMessage: (msg: unknown, cb?: (res: unknown) => void) => {
        const candidate = msg as SuppressAutoBookmarkMutationsMessage | undefined
        if (candidate?.type === SUPPRESS_AUTO_BOOKMARK_MUTATIONS_MESSAGE) {
          sentSuppressionMessages.push({ ...candidate })
          if (candidate.action === 'begin') {
            suppressionTokens.set(candidate.token, {
              expiresAt: Date.now() + (candidate.ttlMs || 60_000),
              suppressRemovalCleanup: Boolean(candidate.suppressRemovalCleanup)
            })
          } else if (candidate.action === 'end') {
            suppressionTokens.delete(candidate.token)
          }
        }
        cb?.({ ok: true })
      }
    },
    alarms: {
      create: (name: string, info: chrome.alarms.AlarmCreateInfo) => {
        alarms.set(name, { name, scheduledTime: Number(info.when) || Date.now() } as chrome.alarms.Alarm)
      },
      clear: (name: string, cb?: (wasCleared: boolean) => void) => {
        const existed = alarms.delete(name)
        cb?.(existed)
        return Promise.resolve(existed)
      },
      get: (name: string, cb?: (alarm?: chrome.alarms.Alarm) => void) => {
        const alarm = alarms.get(name)
        cb?.(alarm)
        return Promise.resolve(alarm)
      }
    },
    storage: {
      local: {
        get: (keys: string | string[] | null, cb: (items: Record<string, unknown>) => void) => {
          if (!keys) return cb(structuredClone(store))
          const list = Array.isArray(keys) ? keys : [keys]
          const out: Record<string, unknown> = {}
          for (const key of list) {
            if (key in store) out[key] = structuredClone(store[key])
          }
          cb(out)
        },
        set: (patch: Record<string, unknown>, cb?: () => void) => {
          for (const [k, v] of Object.entries(patch)) store[k] = structuredClone(v)
          cb?.()
        },
        remove: (keys: string | string[], cb?: () => void) => {
          for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key]
          cb?.()
        }
      }
    },
    bookmarks: {
      getTree: (cb: (tree: chrome.bookmarks.BookmarkTreeNode[]) => void) => cb([cloneTree(root)]),
      get: (id: string, cb: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) => {
        const hit = findNode(id)
        cb(hit ? [cloneTree(hit)] : [])
      },
      getChildren: (id: string, cb: (nodes: chrome.bookmarks.BookmarkTreeNode[]) => void) => {
        const hit = findNode(id)
        cb((hit?.children || []).map(cloneTree))
      },
      create: (details: chrome.bookmarks.CreateDetails, cb: (node: chrome.bookmarks.BookmarkTreeNode) => void) => {
        const parent = findNode(String(details.parentId || '1'))
        if (!parent || !parent.children) throw new Error('Parent folder missing')
        const created: TreeNode = {
          id: 'bm-' + (++nextId),
          parentId: parent.id,
          title: String(details.title || ''),
          ...(details.url ? { url: details.url } : { children: [] })
        }
        const idx = typeof details.index === 'number' && Number.isFinite(details.index)
          ? Math.max(0, Math.min(details.index, parent.children.length))
          : parent.children.length
        parent.children.splice(idx, 0, created)
        reindex(parent)
        cb(cloneTree(created))
      },
      remove: (id: string, cb?: () => void) => {
        const node = findNode(id)
        if (!node || !node.parentId) { cb?.(); return }
        const parent = findNode(node.parentId)
        if (parent?.children) {
          parent.children = parent.children.filter((c) => c.id !== id)
          reindex(parent)
        }
        triggerSimulatedSwOnRemoved(node)
        cb?.()
      },
      removeTree: (id: string, cb?: () => void) => {
        const node = findNode(id)
        if (!node || !node.parentId) { cb?.(); return }
        const parent = findNode(node.parentId)
        if (parent?.children) {
          parent.children = parent.children.filter((c) => c.id !== id)
          reindex(parent)
        }
        triggerSimulatedSwOnRemoved(node)
        cb?.()
      }
    }
  }
  __resetBookmarkTagRepositoryForTest()

  return {
    root,
    store,
    alarms,
    sentSuppressionMessages,
    findNode,
    getTree: () => [cloneTree(root)],
    setInternalCleanupSuppressionDepth: (depth: number) => { internalCleanupSuppressionDepth = depth },
    flushCleanups: async () => {
      while (pendingCleanups.length > 0) {
        const batch = pendingCleanups.splice(0)
        await Promise.all(batch)
      }
    },
    seedRichBookmarkAssets: async (input: {
      bookmarkId: string
      url: string
      title: string
      manualTags: string[]
      notes: string
      fullText?: string
      customIcon?: string
      withReminder?: boolean
      withPin?: boolean
      withReadLater?: boolean
    }) => {
      const existingTags = (store[STORAGE_KEYS.bookmarkTagIndex] as { records?: Record<string, unknown> } | undefined)?.records || {}
      store[STORAGE_KEYS.bookmarkTagIndex] = {
        version: 1,
        updatedAt: 1000,
        records: {
          ...existingTags,
          [input.bookmarkId]: {
            bookmarkId: input.bookmarkId,
            url: input.url,
            normalizedUrl: input.url,
            title: input.title,
            path: '书签栏',
            tags: [],
            manualTags: input.manualTags,
            notes: input.notes,
            aliases: [],
            updatedAt: 1000
          }
        }
      }
      if (input.fullText) {
        const snapshotId = 'snap-' + input.bookmarkId
        const existingSnaps = (store[STORAGE_KEYS.contentSnapshotIndex] as { records?: Record<string, unknown> } | undefined)?.records || {}
        store[STORAGE_KEYS.contentSnapshotIndex] = {
          version: 1,
          updatedAt: 1000,
          records: {
            ...existingSnaps,
            [input.bookmarkId]: {
              snapshotId,
              bookmarkId: input.bookmarkId,
              url: input.url,
              title: input.title,
              summary: 'Summary for ' + input.bookmarkId,
              headings: ['Intro'],
              canonicalUrl: input.url,
              finalUrl: input.url,
              contentType: '文章',
              source: 'direct-fetch',
              extractionStatus: 'ok',
              extractedAt: 1000,
              hasFullText: true,
              fullTextBytes: input.fullText.length,
              fullTextStorage: 'idb',
              fullTextRef: snapshotId,
              warnings: []
            }
          }
        }
        await writeContentSnapshotFullTexts([
          { snapshotId, bookmarkId: input.bookmarkId, text: input.fullText, bytes: input.fullText.length, savedAt: 1000 }
        ])
      }
      if (input.customIcon) {
        const icons = (store[STORAGE_KEYS.newTabCustomIcons] as Record<string, string> | undefined) || {}
        store[STORAGE_KEYS.newTabCustomIcons] = { ...icons, [input.bookmarkId]: input.customIcon }
      }
      if (input.withReminder) {
        const remindAt = Date.now() + 86_400_000
        const existingRem = ((store[BOOKMARK_REMINDERS_STORAGE_KEY] as { items?: unknown[] } | undefined)?.items || [])
        store[BOOKMARK_REMINDERS_STORAGE_KEY] = {
          version: 1,
          updatedAt: 1000,
          items: [
            ...existingRem,
            {
              id: 'rem-' + input.bookmarkId,
              bookmarkId: input.bookmarkId,
              url: input.url,
              title: input.title,
              note: 'Follow up',
              remindAt,
              status: 'pending',
              notifiedAt: null,
              completedAt: null,
              createdAt: 1000,
              updatedAt: 1000
            }
          ]
        }
        alarms.set(BOOKMARK_REMINDER_ALARM_NAME, { name: BOOKMARK_REMINDER_ALARM_NAME, scheduledTime: remindAt } as chrome.alarms.Alarm)
      }
      if (input.withPin) {
        const ws = (store[STORAGE_KEYS.newTabWorkspaceSettings] as { workspaces?: Array<{ id: string; name: string; pinnedIds: string[]; createdAt: number; updatedAt: number }> } | undefined)
        const existingPinned = ws?.workspaces?.[0]?.pinnedIds || []
        store[STORAGE_KEYS.newTabWorkspaceSettings] = {
          version: 1,
          activeWorkspaceId: 'default',
          workspaces: [{ id: 'default', name: '默认工作区', pinnedIds: [...existingPinned, input.bookmarkId], createdAt: 1000, updatedAt: 1000 }]
        }
      }
      if (input.withReadLater) {
        const existingRl = ((store[READ_LATER_STORAGE_KEY] as { items?: unknown[] } | undefined)?.items || [])
        store[READ_LATER_STORAGE_KEY] = {
          version: 1,
          updatedAt: 1000,
          items: [
            ...existingRl,
            {
              id: 'rl-' + input.bookmarkId,
              bookmarkId: input.bookmarkId,
              url: input.url,
              title: input.title,
              host: new URL(input.url).hostname,
              addedAt: 1000,
              readAt: null
            }
          ]
        }
      }
    },
    restore: () => {
      ;(globalThis as { chrome?: unknown }).chrome = prevChrome
      ;(globalThis as { indexedDB?: unknown }).indexedDB = prevIndexedDb
      __resetBookmarkTagRepositoryForTest()
    }
  }
}

test('suppression token granularity preserves removal cleanup by default and suppresses only when suppressRemovalCleanup is true', async () => {
  const now = 10_000
  assert.deepEqual(parseStoredExternalSuppressionRecord(20_000, now), { expiresAt: 20_000, suppressRemovalCleanup: false })
  assert.deepEqual(parseStoredExternalSuppressionRecord({ expiresAt: 20_000, suppressRemovalCleanup: true }, now), {
    expiresAt: 20_000,
    suppressRemovalCleanup: true
  })
  assert.equal(parseStoredExternalSuppressionRecord(5_000, now), null)
  assert.deepEqual(
    mergeExternalSuppressionRecord(
      { expiresAt: 15_000, suppressRemovalCleanup: false },
      { expiresAt: 18_000, suppressRemovalCleanup: true }
    ),
    { expiresAt: 18_000, suppressRemovalCleanup: true }
  )

  const map = new Map<string, ExternalBookmarkSuppressionRecord>([
    ['tok-ui', { expiresAt: 20_000, suppressRemovalCleanup: false }]
  ])
  assert.equal(hasRemovalCleanupSuppression(0, map, now), false)
  assert.equal(hasRemovalCleanupSuppression(1, map, now), true)
  map.set('tok-restore', { expiresAt: 25_000, suppressRemovalCleanup: true })
  assert.equal(hasRemovalCleanupSuppression(0, map, now), true)
  const serialized = serializeExternalSuppressionMap(map, now)
  assert.equal(serialized['tok-ui'].suppressRemovalCleanup, false)
  assert.equal(serialized['tok-restore'].suppressRemovalCleanup, true)

  const env = installFullMockEnv([])
  try {
    await withSuppressedAutoBookmarkMutations(async () => {}, { reason: 'ui-batch-delete' })
    await withSuppressedAutoBookmarkMutations(async () => {}, { reason: 'backup-restore', suppressRemovalCleanup: true })
    const begins = env.sentSuppressionMessages.filter((m) => m.action === 'begin')
    assert.equal(begins.length, 2)
    assert.equal(Boolean(begins[0].suppressRemovalCleanup), false)
    assert.equal(begins[1].suppressRemovalCleanup, true)
  } finally {
    env.restore()
  }

  const swSrc = readFileSync('src/service-worker/service-worker.ts', 'utf8')
  assert.ok(swSrc.includes('executeJournaledCuratorBackupRestore(') && swSrc.includes('{ suppressRemovalCleanup: true }'))
  assert.ok(swSrc.includes('isBookmarkRemovalCleanupSuppressed()') && swSrc.includes('enqueueBookmarkRemoval(removedIds)'))
})

test('dormant trash clears alarms, workspace pins, read-later bindings, and orphan snapshots while preserving recycle bin snapshot', async () => {
  const url = 'https://dormant.example.org/old-doc'
  const env = installFullMockEnv([
    {
      id: 'f-dormant',
      title: '归档待查',
      children: [{ id: 'bm-dormant', title: 'Old Doc', url }]
    }
  ])

  try {
    await env.seedRichBookmarkAssets({
      bookmarkId: 'bm-dormant',
      url,
      title: 'Old Doc',
      manualTags: ['archive'],
      notes: 'Old note',
      fullText: 'Dormant full text body',
      withReminder: true,
      withPin: true,
      withReadLater: true
    })

    const trashRes = await trashDormantBookmarks([
      { id: 'bm-dormant', title: 'Old Doc', url, parentId: 'f-dormant', index: 0, folderPath: '书签栏 / 归档待查' }
    ])
    await env.flushCleanups()

    assert.equal(trashRes.deletedCount, 1)
    assert.equal((await loadBookmarkRemindersState()).items.length, 0)
    assert.equal(env.alarms.has(BOOKMARK_REMINDER_ALARM_NAME), false)
    const ws = env.store[STORAGE_KEYS.newTabWorkspaceSettings] as { workspaces: Array<{ pinnedIds: string[] }> }
    assert.deepEqual(ws.workspaces[0].pinnedIds, [])
    assert.equal((await loadReadLaterStateDetailed()).state.items[0]?.bookmarkId, undefined)
    assert.equal((await loadContentSnapshotIndex()).records['bm-dormant'], undefined)
    assert.equal(await readContentSnapshotFullText('snap-bm-dormant'), '')
    const recycleEntries = await loadRecycleBinEntries()
    assert.equal(recycleEntries.length, 1)
    assert.equal(recycleEntries[0].auxiliarySnapshot?.reminders?.length, 1)
    assert.equal(recycleEntries[0].auxiliarySnapshot?.workspacePinSlots?.length, 1)
  } finally {
    env.restore()
  }
})

test('tab-session folder delete enters recycle bin, clears active alarms/pins, and restores full hierarchy + metadata via undo or recycle bin', async () => {
  const url = 'https://session.example.com/spec'
  const env = installFullMockEnv([
    {
      id: 'f-snap-root',
      title: '标签页快照',
      children: [
        {
          id: 'f-session-1',
          title: '2026-11-26 工作窗口',
          children: [
            {
              id: 'f-group-1',
              title: '设计评审',
              children: [{ id: 'bm-tab-1', title: 'Design Spec', url }]
            }
          ]
        }
      ]
    }
  ])

  try {
    await env.seedRichBookmarkAssets({
      bookmarkId: 'bm-tab-1',
      url,
      title: 'Design Spec',
      manualTags: ['design'],
      notes: '> Key spec quote',
      fullText: 'Session tab offline snapshot',
      customIcon: 'curator-icon:v1:1111111111111111111111111111111111111111111111111111111111111111',
      withReminder: true,
      withPin: true,
      withReadLater: true
    })

    const sessionNode = env.findNode('f-session-1')!
    const deleteRes = await withSuppressedAutoBookmarkMutations(
      () =>
        deleteFolderTreeToRecycle(sessionNode as unknown as chrome.bookmarks.BookmarkTreeNode, {
          path: '标签页快照 / 2026-11-26 工作窗口',
          source: '删除标签页快照'
        }),
      { reason: 'tab-session-delete' }
    )
    await env.flushCleanups()

    assert.equal(deleteRes.bookmarkCount, 1)
    assert.equal(deleteRes.recycleIds.length, 1)
    assert.equal(env.findNode('f-session-1'), null)
    assert.equal((await loadBookmarkRemindersState()).items.length, 0)
    assert.equal(env.alarms.has(BOOKMARK_REMINDER_ALARM_NAME), false)
    assert.equal((await loadContentSnapshotIndex()).records['bm-tab-1'], undefined)
    const recycleEntries = await loadRecycleBinEntries()
    assert.equal(recycleEntries.length, 1)
    assert.equal(recycleEntries[0].source, '删除标签页快照')

    // 1. Undo via restoreFolderTreeFromUndo restores folder hierarchy + tags + reminder + workspace pin + custom icon
    const restoredFolder = await restoreFolderTreeFromUndo(deleteRes.blueprint)
    assert.equal(restoredFolder.title, '2026-11-26 工作窗口')
    assert.equal((await loadRecycleBinEntries()).length, 0)
    const restoredTree = env.findNode(restoredFolder.id)!
    const restoredGroup = restoredTree.children?.[0]
    assert.equal(restoredGroup?.title, '设计评审')
    const restoredBm = restoredGroup?.children?.[0]
    assert.ok(restoredBm?.id)
    assert.equal((await loadBookmarkTagIndex()).records[restoredBm!.id]?.manualTags[0], 'design')
    assert.equal((await loadBookmarkRemindersState()).items[0]?.bookmarkId, restoredBm!.id)
    const ws = env.store[STORAGE_KEYS.newTabWorkspaceSettings] as { workspaces: Array<{ pinnedIds: string[] }> }
    assert.deepEqual(ws.workspaces[0].pinnedIds, [restoredBm!.id])
    const icons = env.store[STORAGE_KEYS.newTabCustomIcons] as Record<string, string>
    assert.equal(icons[restoredBm!.id], 'curator-icon:v1:1111111111111111111111111111111111111111111111111111111111111111')

    // 2. Delete again and recover directly from Recycle Bin (no transient undo needed)
    const deleteRes2 = await withSuppressedAutoBookmarkMutations(
      () =>
        deleteFolderTreeToRecycle(restoredTree as unknown as chrome.bookmarks.BookmarkTreeNode, {
          path: '标签页快照 / 2026-11-26 工作窗口',
          source: '删除标签页快照'
        }),
      { reason: 'tab-session-delete' }
    )
    await env.flushCleanups()
    const recoveredFromRecycle = await restoreBookmarkFromRecycleEntry(deleteRes2.recycleIds[0])
    assert.equal(recoveredFromRecycle.url, url)
    assert.equal((await loadBookmarkTagIndex()).records[recoveredFromRecycle.id]?.manualTags[0], 'design')

    // Static check on TabSessionsCard.tsx
    const tabCardSrc = readFileSync('src/options/components/TabSessionsCard.tsx', 'utf8')
    assert.ok(tabCardSrc.includes('deleteFolderTreeToRecycle('))
    assert.ok(tabCardSrc.includes('restoreFolderTreeFromUndo('))
    assert.ok(!tabCardSrc.includes('.catch(() => {})'))
  } finally {
    env.restore()
  }
})

test('folder-compare dedupe merges tags, clips, IDB snapshot, and custom icon into folder A keep bookmark, rolls back bidirectionally on undo, and aborts on merge failure', async () => {
  const sharedUrl = 'https://shared.example.com/handbook'
  const env = installFullMockEnv([
    {
      id: 'f-a',
      title: '目录A',
      children: [{ id: 'a1', title: 'Handbook A', url: sharedUrl }]
    },
    {
      id: 'f-b',
      title: '目录B',
      children: [{ id: 'b1', title: 'Handbook B', url: sharedUrl }]
    }
  ])

  const warnings: unknown[][] = []
  const origWarn = console.warn
  console.warn = (...args: unknown[]) => warnings.push(args)

  try {
    await env.seedRichBookmarkAssets({
      bookmarkId: 'a1',
      url: sharedUrl,
      title: 'Handbook A',
      manualTags: ['keep-tag'],
      notes: 'Keep original note'
    })
    await env.seedRichBookmarkAssets({
      bookmarkId: 'b1',
      url: sharedUrl,
      title: 'Handbook B',
      manualTags: ['dup-tag'],
      notes: '> Important clip from B\nhttps://shared.example.com/handbook#:~:text=Important',
      fullText: 'Full offline handbook body from B',
      customIcon: 'curator-icon:v1:2222222222222222222222222222222222222222222222222222222222222222',
      withReminder: true,
      withPin: true,
      withReadLater: true
    })

    const compared = compareBookmarkFolders(env.getTree(), 'f-a', 'f-b', { recursive: false })
    assert.equal(compared.sharedTitleDiff.length, 1)
    const entryB = compared.sharedTitleDiff[0].entriesInB[0]

    // 1. Pre-merge failure aborts deletion cleanly
    const aborted = await dedupeSharedBookmarksInB(
      {
        targetFolderAId: 'f-a',
        targetFolderAPath: '书签栏 / 目录A',
        sourceFolderBId: 'f-b',
        sourceFolderBPath: '书签栏 / 目录B',
        entriesInB: [entryB],
        keepEntriesInA: compared.sharedTitleDiff[0].entriesInA
      },
      {
        mergeDuplicateBookmarksMetadata: async () => {
          throw new Error('MOCK_MERGE_WRITE_FAILED')
        }
      }
    )
    assert.equal(aborted.dedupedCount, 0)
    assert.match(aborted.metadataMergeError || '', /MOCK_MERGE_WRITE_FAILED/)
    assert.ok(env.findNode('b1'), 'b1 must remain untouched when pre-merge fails')
    assert.equal((await loadRecycleBinEntries()).length, 0)
    assert.ok(warnings.some((args) => String(args[0] || '').includes('[Curator]')))

    // 2. Real lossless dedupe (without passing keepEntriesInA to also exercise auto-discovery)
    const deduped = await dedupeSharedBookmarksInB({
      targetFolderAId: 'f-a',
      targetFolderAPath: '书签栏 / 目录A',
      sourceFolderBId: 'f-b',
      sourceFolderBPath: '书签栏 / 目录B',
      entriesInB: [entryB]
    })
    await env.flushCleanups()

    assert.equal(deduped.dedupedCount, 1)
    assert.equal(deduped.failedCount, 0)
    assert.ok(deduped.metadataMergeNotice)
    assert.ok(deduped.undoSnapshot?.metadataMergeRollback?.groups.length === 1)
    assert.equal(env.findNode('b1'), null)

    // Active alarms, pins, and orphan b1 snapshot cleared immediately
    assert.equal((await loadBookmarkRemindersState()).items.length, 0)
    assert.equal(env.alarms.has(BOOKMARK_REMINDER_ALARM_NAME), false)
    assert.equal((await loadContentSnapshotIndex()).records['b1'], undefined)

    // Folder A keep bookmark (a1) inherited tags, clip quote, IDB snapshot, and custom icon
    const aTagsAfter = (await loadBookmarkTagIndex()).records['a1']
    assert.deepEqual(aTagsAfter?.manualTags, ['keep-tag', 'dup-tag'])
    assert.match(aTagsAfter?.notes || '', /Keep original note/)
    assert.match(aTagsAfter?.notes || '', /> Important clip from B/)
    const aSnapAfter = (await loadContentSnapshotIndex()).records['a1']
    assert.ok(aSnapAfter?.fullTextRef)
    assert.equal(await readContentSnapshotFullText(aSnapAfter!.fullTextRef!), 'Full offline handbook body from B')
    assert.equal((env.store[STORAGE_KEYS.newTabCustomIcons] as Record<string, string>)['a1'], 'curator-icon:v1:2222222222222222222222222222222222222222222222222222222222222222')

    // 3. Bidirectional undo restores BOTH A's pre-merge state AND B's full bookmark + snapshot + metadata
    const undone = await undoFolderCompareOperation(deduped.undoSnapshot)
    assert.equal(undone.restoredDedupedCount, 1)
    assert.equal(undone.failedCount, 0)
    assert.equal(undone.remainingSnapshot, null)

    // A rolled back to exact original state
    const aTagsUndone = (await loadBookmarkTagIndex()).records['a1']
    assert.deepEqual(aTagsUndone?.manualTags, ['keep-tag'])
    assert.equal(aTagsUndone?.notes, 'Keep original note')
    assert.equal((await loadContentSnapshotIndex()).records['a1'], undefined)
    assert.equal(await readContentSnapshotFullText(aSnapAfter!.fullTextRef!), '')
    assert.equal((env.store[STORAGE_KEYS.newTabCustomIcons] as Record<string, string>)['a1'], undefined)

    // B restored in Folder B with tags, clips, IDB snapshot, reminder, workspace pin, and custom icon
    const folderB = env.findNode('f-b')!
    const restoredB = folderB.children?.[0]
    assert.ok(restoredB?.id)
    const bTagsRestored = (await loadBookmarkTagIndex()).records[restoredB!.id]
    assert.deepEqual(bTagsRestored?.manualTags, ['dup-tag'])
    assert.match(bTagsRestored?.notes || '', /> Important clip from B/)
    const bSnapRestored = (await loadContentSnapshotIndex()).records[restoredB!.id]
    assert.ok(bSnapRestored?.fullTextRef)
    assert.equal(await readContentSnapshotFullText(bSnapRestored!.fullTextRef!), 'Full offline handbook body from B')
    assert.equal((await loadBookmarkRemindersState()).items[0]?.bookmarkId, restoredB!.id)
    assert.equal((env.store[STORAGE_KEYS.newTabCustomIcons] as Record<string, string>)[restoredB!.id], 'curator-icon:v1:2222222222222222222222222222222222222222222222222222222222222222')

    // Static check on FolderComparePanel.tsx
    const panelSrc = readFileSync('src/options/components/FolderComparePanel.tsx', 'utf8')
    assert.match(panelSrc, /keepEntriesInA/)
    assert.ok(panelSrc.includes('dedupeResult.metadataMergeError'))
  } finally {
    console.warn = origWarn
    env.restore()
  }
})
